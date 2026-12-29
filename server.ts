import dotenv from 'dotenv';
import express from 'express';
import http from 'http';
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { fileURLToPath } from 'url';
import { Server as SocketIOServer, type Socket } from 'socket.io';
import {
  applyMove,
  createInitialSnapshot,
  evaluateWinner,
  findMatchingLegalMove,
  opponentOf,
  type BoardMap,
  type DamasMove,
  type MoveRecord,
  type PlayerColor,
} from './src/lib/damas.ts';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number.parseInt(process.env.PORT || '3000', 10);
const IS_PROD = process.env.NODE_ENV === 'production';
const CORS_ORIGIN = (process.env.CORS_ORIGIN || '*').trim() || '*';

type RoomRole = PlayerColor | 'Watch';
type LobbyStatus = 'idle' | 'playing';

interface LobbyUser {
  socketId: string;
  sessionId: string;
  name: string;
  status: LobbyStatus;
  roomCode: string | null;
  updatedAt: number;
}

interface PendingChallenge {
  challengerSocketId: string;
  targetSocketId: string;
  createdAt: number;
}

interface ChatMessagePayload {
  id: string;
  roomCode: string;
  senderRole: RoomRole;
  text: string;
  timestamp: number;
}

interface RoomState {
  code: string;
  board: BoardMap;
  turn: PlayerColor;
  winner: PlayerColor | 'DRAW' | null;
  lastMove: DamasMove | null;
  history: MoveRecord[];
  version: number;
  seatB: string | null;
  seatW: string | null;
  sessionB: string | null;
  sessionW: string | null;
  watchers: Set<string>;
  updatedAt: number;
}

const rooms = new Map<string, RoomState>();
const socketMeta = new Map<string, { roomCode: string; role: RoomRole; sessionId: string }>();
const lobbyUsers = new Map<string, LobbyUser>();
const pendingChallenges = new Map<string, PendingChallenge>(); // key: `${challengerId}->${targetId}`
const chatRateLimit = new Map<string, number>();

function sanitizeRoomCode(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return raw
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9_-]/g, '')
    .slice(0, 20);
}

function sanitizePlayerName(raw: unknown): string {
  if (typeof raw !== 'string') return 'Player';
  const cleaned = raw.replace(/\s+/g, ' ').trim().slice(0, 24);
  return cleaned || 'Player';
}

function sanitizeMessageId(raw: unknown, fallback: string): string {
  if (typeof raw !== 'string') return fallback;
  const cleaned = raw.trim().replace(/[^A-Za-z0-9_-]/g, '').slice(0, 64);
  return cleaned || fallback;
}

function createAutoRoomCode(): string {
  const suffix = crypto.randomBytes(3).toString('hex').toUpperCase();
  return `L${suffix}`;
}

function serializeLobby() {
  return Array.from(lobbyUsers.values())
    .sort((a, b) => {
      if (a.status !== b.status) return a.status === 'idle' ? -1 : 1;
      return a.name.localeCompare(b.name);
    })
    .map((u) => ({
      socketId: u.socketId,
      name: u.name,
      status: u.status,
      roomCode: u.roomCode,
    }));
}

function broadcastLobby(io: SocketIOServer): void {
  io.emit('lobby-update', { players: serializeLobby() });
}

function clearChallengesForSocket(socketId: string): void {
  for (const [key, ch] of pendingChallenges.entries()) {
    if (ch.challengerSocketId === socketId || ch.targetSocketId === socketId) {
      pendingChallenges.delete(key);
    }
  }
}

function syncLobbyStatus(io: SocketIOServer, socketId: string, status: LobbyStatus, roomCode: string | null): void {
  const existing = lobbyUsers.get(socketId);
  if (!existing) return;
  existing.status = status;
  existing.roomCode = roomCode;
  existing.updatedAt = Date.now();
  broadcastLobby(io);
}

function getOrCreateRoom(code: string): RoomState {
  let room = rooms.get(code);
  if (!room) {
    const snap = createInitialSnapshot();
    room = {
      code,
      board: snap.board,
      turn: snap.turn,
      winner: snap.winner,
      lastMove: snap.lastMove,
      history: [],
      version: 1,
      seatB: null,
      seatW: null,
      sessionB: null,
      sessionW: null,
      watchers: new Set<string>(),
      updatedAt: Date.now(),
    };
    rooms.set(code, room);
  }
  return room;
}

function roleForSocket(room: RoomState, socketId: string): RoomRole {
  if (room.seatB === socketId) return 'B';
  if (room.seatW === socketId) return 'W';
  return 'Watch';
}

function totalParticipants(room: RoomState): number {
  let count = room.watchers.size;
  if (room.seatB) count += 1;
  if (room.seatW) count += 1;
  return count;
}

function serializeRoomState(room: RoomState, yourRole: RoomRole) {
  return {
    roomCode: room.code,
    board: room.board,
    turn: room.turn,
    winner: room.winner,
    lastMove: room.lastMove,
    history: room.history,
    yourRole,
    players: {
      B: room.seatB !== null,
      W: room.seatW !== null,
    },
    watchers: totalParticipants(room),
    version: room.version,
  };
}

function broadcastRoomState(io: SocketIOServer, room: RoomState): void {
  const socketIds = new Set<string>();
  if (room.seatB) socketIds.add(room.seatB);
  if (room.seatW) socketIds.add(room.seatW);
  for (const wId of room.watchers) socketIds.add(wId);

  for (const sid of socketIds) {
    const role = roleForSocket(room, sid);
    io.to(sid).emit('room-state', serializeRoomState(room, role));
  }
}

function leaveCurrentRoom(io: SocketIOServer, socket: Socket): void {
  const meta = socketMeta.get(socket.id);
  if (!meta) return;

  const room = rooms.get(meta.roomCode);
  socket.leave(meta.roomCode);
  socketMeta.delete(socket.id);
  syncLobbyStatus(io, socket.id, 'idle', null);

  if (!room) return;

  const leftRole = roleForSocket(room, socket.id);
  if (room.seatB === socket.id) {
    room.seatB = null;
    room.sessionB = null;
  } else if (room.seatW === socket.id) {
    room.seatW = null;
    room.sessionW = null;
  } else {
    room.watchers.delete(socket.id);
  }
  room.updatedAt = Date.now();

  const players = {
    B: room.seatB !== null,
    W: room.seatW !== null,
  };
  const remaining = totalParticipants(room);

  if (remaining === 0) {
    if (room.history.length === 0) {
      rooms.delete(room.code);
      return;
    }
  } else {
    const label = leftRole === 'Watch' ? 'Watcher' : `Player ${leftRole}`;
    socket.to(room.code).emit('peer-left', {
      roomCode: room.code,
      role: leftRole,
      label,
      players,
      watchers: remaining,
    });
    io.to(room.code).emit('watchers-update', {
      roomCode: room.code,
      watchers: remaining,
      players,
    });
  }

  broadcastRoomState(io, room);
}

// Garbage collect abandoned empty rooms, expired challenges & stale rate-limit entries
setInterval(() => {
  const now = Date.now();
  const roomCutoff = now - 1000 * 60 * 30;
  for (const [code, room] of rooms.entries()) {
    if (totalParticipants(room) === 0 && room.updatedAt < roomCutoff) {
      rooms.delete(code);
    }
  }

  const challengeCutoff = now - 1000 * 60 * 2;
  for (const [key, ch] of pendingChallenges.entries()) {
    if (ch.createdAt < challengeCutoff) {
      pendingChallenges.delete(key);
    }
  }

  const rateCutoff = now - 1000 * 60 * 15;
  for (const [socketId, lastAt] of chatRateLimit.entries()) {
    if (lastAt < rateCutoff) {
      chatRateLimit.delete(socketId);
    }
  }
}, 1000 * 60 * 10);

async function bootstrap() {
  const app = express();
  app.use(express.json({ limit: '64kb' }));

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, rooms: rooms.size, lobbyUsers: lobbyUsers.size });
  });

  const distCandidates = [
    path.resolve(process.cwd(), 'dist'),
    path.resolve(__dirname, 'dist'),
    path.resolve(__dirname, '..', 'dist'),
  ];
  const distDir = distCandidates.find((dir) => fs.existsSync(path.join(dir, 'index.html')));

  if (!IS_PROD) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else if (distDir) {
    console.log('Serving static dist from:', distDir);
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  } else {
    app.get('*', (_req, res) => {
      res.status(200).send('Damas Españolas server is running.');
    });
  }

  const httpServer = http.createServer(app);
  const io = new SocketIOServer(httpServer, {
    cors: {
      origin: CORS_ORIGIN === '*' ? '*' : CORS_ORIGIN.split(',').map((s) => s.trim()),
      methods: ['GET', 'POST'],
    },
    transports: ['websocket', 'polling'],
  });

  io.on('connection', (socket) => {
    const handleResetRoom = () => {
      const meta = socketMeta.get(socket.id);
      if (!meta) return;
      const room = rooms.get(meta.roomCode);
      if (!room) return;

      const role = roleForSocket(room, socket.id);
      if (role === 'Watch') {
        socket.emit('move-rejected', { reason: 'Only players (B/W) can reset the room.' });
        return;
      }

      const snap = createInitialSnapshot();
      room.board = snap.board;
      room.turn = snap.turn;
      room.winner = snap.winner;
      room.lastMove = snap.lastMove;
      room.history = [];
      room.version += 1;
      room.updatedAt = Date.now();

      broadcastRoomState(io, room);
    };

    // --- LOBBY EVENTS ---
    socket.on('lobby-join', (payload: unknown) => {
      const data =
        typeof payload === 'object' && payload !== null
          ? (payload as Record<string, unknown>)
          : {};
      const name = sanitizePlayerName(data.name);
      const sessionId =
        typeof data.sessionId === 'string' && data.sessionId.trim()
          ? data.sessionId.trim().slice(0, 64)
          : socket.id;

      const meta = socketMeta.get(socket.id);
      lobbyUsers.set(socket.id, {
        socketId: socket.id,
        sessionId,
        name,
        status: meta ? 'playing' : 'idle',
        roomCode: meta ? meta.roomCode : null,
        updatedAt: Date.now(),
      });

      socket.emit('lobby-joined', { socketId: socket.id, name });
      broadcastLobby(io);
    });

    socket.on('lobby-set-name', (payload: unknown) => {
      const data =
        typeof payload === 'object' && payload !== null
          ? (payload as Record<string, unknown>)
          : {};
      const user = lobbyUsers.get(socket.id);
      if (!user) return;
      user.name = sanitizePlayerName(data.name);
      user.updatedAt = Date.now();
      broadcastLobby(io);
    });

    socket.on('challenge-player', (payload: unknown) => {
      const data =
        typeof payload === 'object' && payload !== null
          ? (payload as Record<string, unknown>)
          : {};
      const targetSocketId = typeof data.targetSocketId === 'string' ? data.targetSocketId : '';
      if (!targetSocketId || targetSocketId === socket.id) {
        socket.emit('challenge-error', { reason: 'Invalid player selection.' });
        return;
      }

      const challenger = lobbyUsers.get(socket.id);
      const target = lobbyUsers.get(targetSocketId);
      if (!challenger || !target) {
        socket.emit('challenge-error', { reason: 'Player is no longer online.' });
        return;
      }
      if (challenger.status !== 'idle') {
        socket.emit('challenge-error', { reason: 'Finish or leave your current game first.' });
        return;
      }
      if (target.status !== 'idle') {
        socket.emit('challenge-error', { reason: `${target.name} is currently playing.` });
        return;
      }

      const key = `${socket.id}->${targetSocketId}`;
      pendingChallenges.set(key, {
        challengerSocketId: socket.id,
        targetSocketId,
        createdAt: Date.now(),
      });

      io.to(targetSocketId).emit('challenge-received', {
        challengerSocketId: socket.id,
        challengerName: challenger.name,
      });
    });

    socket.on('respond-challenge', (payload: unknown) => {
      const data =
        typeof payload === 'object' && payload !== null
          ? (payload as Record<string, unknown>)
          : {};
      const challengerSocketId =
        typeof data.challengerSocketId === 'string' ? data.challengerSocketId : '';
      const accept = Boolean(data.accept);

      const key = `${challengerSocketId}->${socket.id}`;
      const challenge = pendingChallenges.get(key);
      pendingChallenges.delete(key);

      const challenger = lobbyUsers.get(challengerSocketId);
      const target = lobbyUsers.get(socket.id);

      if (!challenge || !challenger || !target) {
        socket.emit('challenge-error', { reason: 'Challenge expired.' });
        return;
      }

      if (!accept) {
        io.to(challengerSocketId).emit('challenge-declined', {
          bySocketId: socket.id,
          byName: target.name,
        });
        return;
      }

      if (challenger.status !== 'idle' || target.status !== 'idle') {
        socket.emit('challenge-error', { reason: 'One of the players is already in a game.' });
        return;
      }

      let roomCode = createAutoRoomCode();
      while (rooms.has(roomCode)) {
        roomCode = createAutoRoomCode();
      }
      getOrCreateRoom(roomCode);

      clearChallengesForSocket(challengerSocketId);
      clearChallengesForSocket(socket.id);

      challenger.status = 'playing';
      challenger.roomCode = roomCode;
      target.status = 'playing';
      target.roomCode = roomCode;
      broadcastLobby(io);

      io.to(challengerSocketId).emit('challenge-matched', {
        roomCode,
        preferredRole: 'B',
        opponentName: target.name,
      });
      io.to(socket.id).emit('challenge-matched', {
        roomCode,
        preferredRole: 'W',
        opponentName: challenger.name,
      });
    });

    socket.on('lobby-leave', () => {
      clearChallengesForSocket(socket.id);
      lobbyUsers.delete(socket.id);
      broadcastLobby(io);
    });

    // --- ROOM EVENTS (EXISTING + LOBBY SYNC) ---
    socket.on('join-room', (payload: unknown) => {
      const data =
        typeof payload === 'object' && payload !== null
          ? (payload as Record<string, unknown>)
          : {};
      const roomCode = sanitizeRoomCode(data.roomCode ?? payload);
      if (!roomCode) {
        socket.emit('move-rejected', { reason: 'Enter a valid room code.' });
        return;
      }
      const sessionId =
        typeof data.sessionId === 'string' && data.sessionId.trim()
          ? data.sessionId.trim().slice(0, 64)
          : socket.id;

      if (!lobbyUsers.has(socket.id)) {
        lobbyUsers.set(socket.id, {
          socketId: socket.id,
          sessionId,
          name: sanitizePlayerName(data.name),
          status: 'playing',
          roomCode,
          updatedAt: Date.now(),
        });
      }

      const existingMeta = socketMeta.get(socket.id);
      if (existingMeta && existingMeta.roomCode !== roomCode) {
        leaveCurrentRoom(io, socket);
      }

      const room = getOrCreateRoom(roomCode);
      const wasAlreadyInRoom =
        room.seatB === socket.id || room.seatW === socket.id || room.watchers.has(socket.id);

      socket.join(roomCode);

      let role: RoomRole = roleForSocket(room, socket.id);
      if (role === 'Watch') {
        room.watchers.delete(socket.id);

        if (room.sessionB === sessionId && (room.seatB === null || room.seatB === socket.id)) {
          room.seatB = socket.id;
          room.sessionB = sessionId;
          role = 'B';
        } else if (room.sessionW === sessionId && (room.seatW === null || room.seatW === socket.id)) {
          room.seatW = socket.id;
          room.sessionW = sessionId;
          role = 'W';
        } else if (room.seatB === null) {
          room.seatB = socket.id;
          room.sessionB = sessionId;
          role = 'B';
        } else if (room.seatW === null) {
          room.seatW = socket.id;
          room.sessionW = sessionId;
          role = 'W';
        } else {
          room.watchers.add(socket.id);
          role = 'Watch';
        }
      }

      room.updatedAt = Date.now();
      socketMeta.set(socket.id, { roomCode, role, sessionId });
      syncLobbyStatus(io, socket.id, 'playing', roomCode);

      const count = totalParticipants(room);
      const players = {
        B: room.seatB !== null,
        W: room.seatW !== null,
      };

      if (!wasAlreadyInRoom) {
        const label = role === 'Watch' ? 'Watcher' : `Player ${role}`;
        socket.to(room.code).emit('peer-joined', {
          roomCode: room.code,
          role,
          label,
          players,
          watchers: count,
        });
        io.to(room.code).emit('watchers-update', {
          roomCode: room.code,
          watchers: count,
          players,
        });
      }

      broadcastRoomState(io, room);
    });

    socket.on('leave-room', () => {
      leaveCurrentRoom(io, socket);
    });

    socket.on('make-move', (payload: unknown) => {
      const meta = socketMeta.get(socket.id);
      if (!meta) {
        socket.emit('move-rejected', { reason: 'Join a room before making a move.' });
        return;
      }
      const room = rooms.get(meta.roomCode);
      if (!room) {
        socket.emit('move-rejected', { reason: 'Room no longer exists.' });
        return;
      }

      const role = roleForSocket(room, socket.id);
      if (role === 'Watch') {
        socket.emit('move-rejected', { reason: 'Watchers are read-only.' });
        return;
      }
      if (room.winner) {
        socket.emit('move-rejected', { reason: 'Game is already finished.' });
        return;
      }
      if (room.turn !== role) {
        socket.emit('move-rejected', { reason: `Not your turn. Waiting for ${room.turn}.` });
        return;
      }

      const data =
        typeof payload === 'object' && payload !== null
          ? (payload as Record<string, unknown>)
          : {};
      let movePath: number[] = [];
      if (Array.isArray(data.path)) {
        movePath = data.path.filter(
          (n): n is number => Number.isInteger(n) && n >= 1 && n <= 32
        );
      } else if (Number.isInteger(data.from) && Number.isInteger(data.to)) {
        movePath = [data.from as number, data.to as number];
      }

      const legalMove = findMatchingLegalMove(room.board, room.turn, movePath);
      if (!legalMove) {
        socket.emit('move-rejected', { reason: 'Illegal move for Damas Españolas.' });
        socket.emit('room-state', serializeRoomState(room, role));
        return;
      }

      const movingPlayer = room.turn;
      const nextBoard = applyMove(room.board, legalMove);
      const nextTurn = opponentOf(movingPlayer);
      const winner = evaluateWinner(nextBoard, nextTurn);
      const record: MoveRecord = {
        ...legalMove,
        player: movingPlayer,
        ply: room.history.length + 1,
        boardAfter: nextBoard,
      };

      room.board = nextBoard;
      room.turn = nextTurn;
      room.winner = winner;
      room.lastMove = legalMove;
      room.history.push(record);
      room.version += 1;
      room.updatedAt = Date.now();

      socket.to(room.code).emit('opponent-move', {
        roomCode: room.code,
        move: record,
        board: room.board,
        turn: room.turn,
        winner: room.winner,
        player: movingPlayer,
        version: room.version,
      });

      broadcastRoomState(io, room);
    });

    socket.on('chat-message', (payload: unknown) => {
      const meta = socketMeta.get(socket.id);
      if (!meta) return;

      const data =
        typeof payload === 'object' && payload !== null
          ? (payload as Record<string, unknown>)
          : {};
      const requestedCode = sanitizeRoomCode(data.roomCode);
      const roomCode = requestedCode || meta.roomCode;
      if (roomCode !== meta.roomCode) return;

      const room = rooms.get(roomCode);
      if (!room) return;

      const text = typeof data.text === 'string' ? data.text.trim().slice(0, 300) : '';
      if (!text) return;

      const now = Date.now();
      const prevAt = chatRateLimit.get(socket.id) ?? 0;
      if (now - prevAt < 650) return;
      chatRateLimit.set(socket.id, now);

      const senderRole = roleForSocket(room, socket.id);
      const fallbackId = `${now}-${Math.random().toString(36).slice(2, 8)}`;
      const msg: ChatMessagePayload = {
        id: sanitizeMessageId(data.id, fallbackId),
        roomCode: room.code,
        senderRole,
        text,
        timestamp: now,
      };

      room.updatedAt = now;
      io.to(room.code).emit('chat-message', msg);
    });

    socket.on('reset-room', handleResetRoom);
    socket.on('reset-game', handleResetRoom);

    socket.on('disconnect', () => {
      chatRateLimit.delete(socket.id);
      clearChallengesForSocket(socket.id);
      leaveCurrentRoom(io, socket);
      lobbyUsers.delete(socket.id);
      broadcastLobby(io);
    });
  });

  httpServer.listen(PORT, '0.0.0.0', () => {
    console.log(`Damas Españolas server running on http://localhost:${PORT}`);
  });
}

bootstrap().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
