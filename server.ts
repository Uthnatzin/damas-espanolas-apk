import dotenv from 'dotenv';
import express from 'express';
import http from 'http';
import fs from 'fs';
import path from 'path';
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

type RoomRole = PlayerColor | 'Watch';

interface ChatMessagePayload {
  id: string;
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
  seatB: string | null; // socket.id
  seatW: string | null; // socket.id
  sessionB: string | null;
  sessionW: string | null;
  watchers: Set<string>; // socket.id
  updatedAt: number;
}

const rooms = new Map<string, RoomState>();
const socketMeta = new Map<string, { roomCode: string; role: RoomRole; sessionId: string }>();
const chatRateLimit = new Map<string, number>();

function sanitizeRoomCode(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return raw
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9_-]/g, '')
    .slice(0, 20);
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
    watchers: room.watchers.size,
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

  if (!room) return;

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

  if (!room.seatB && !room.seatW && room.watchers.size === 0) {
    if (room.history.length === 0) {
      rooms.delete(room.code);
      return;
    }
  }

  broadcastRoomState(io, room);
}

// Garbage collect abandoned empty rooms every 10 minutes
setInterval(() => {
  const cutoff = Date.now() - 1000 * 60 * 30;
  for (const [code, room] of rooms.entries()) {
    if (!room.seatB && !room.seatW && room.watchers.size === 0 && room.updatedAt < cutoff) {
      rooms.delete(code);
    }
  }
}, 1000 * 60 * 10);

async function bootstrap() {
  const app = express();
  app.use(express.json());

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, rooms: rooms.size });
  });

  const distCandidates = [
    path.resolve(process.cwd(), 'dist'),
    path.resolve(__dirname, 'dist'),
    path.resolve(__dirname, '..', 'dist'),
  ];
  const distDir = distCandidates.find((dir) => fs.existsSync(path.join(dir, 'index.html')));
  console.log('cwd:', process.cwd(), 'candidates:', distCandidates, 'distDir:', distDir);
  if (!IS_PROD) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else if (distDir) {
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
      origin: '*',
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

    socket.on('join-room', (payload: unknown) => {
      const data = typeof payload === 'object' && payload !== null ? (payload as Record<string, unknown>) : {};
      const roomCode = sanitizeRoomCode(data.roomCode ?? payload);
      if (!roomCode) {
        socket.emit('move-rejected', { reason: 'Enter a valid room code.' });
        return;
      }
      const sessionId =
        typeof data.sessionId === 'string' && data.sessionId.trim()
          ? data.sessionId.trim().slice(0, 64)
          : socket.id;

      // Leave previous room if switching
      const existingMeta = socketMeta.get(socket.id);
      if (existingMeta && existingMeta.roomCode !== roomCode) {
        leaveCurrentRoom(io, socket);
      }

      const room = getOrCreateRoom(roomCode);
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
      broadcastRoomState(io, room);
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

      const data = typeof payload === 'object' && payload !== null ? (payload as Record<string, unknown>) : {};
      let movePath: number[] = [];
      if (Array.isArray(data.path)) {
        movePath = data.path.filter((n): n is number => Number.isInteger(n) && n >= 1 && n <= 32);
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

      // Emit opponent-move to all other sockets in the room
      socket.to(room.code).emit('opponent-move', {
        roomCode: room.code,
        move: record,
        board: room.board,
        turn: room.turn,
        winner: room.winner,
        player: movingPlayer,
        version: room.version,
      });

      // Emit authoritative room-state to everyone so state/history stay synced
      broadcastRoomState(io, room);
    });

    socket.on('chat-message', (payload: unknown) => {
      const meta = socketMeta.get(socket.id);
      if (!meta) return;

      const data = typeof payload === 'object' && payload !== null ? (payload as Record<string, unknown>) : {};
      const requestedCode = sanitizeRoomCode(data.roomCode);
      const roomCode = requestedCode || meta.roomCode;
      if (roomCode !== meta.roomCode) return;

      const room = rooms.get(roomCode);
      if (!room) return;

      const text = typeof data.text === 'string' ? data.text.trim().slice(0, 300) : '';
      if (!text) return;

      // Simple per-socket rate limit (1 message per 650ms)
      const now = Date.now();
      const prevAt = chatRateLimit.get(socket.id) ?? 0;
      if (now - prevAt < 650) return;
      chatRateLimit.set(socket.id, now);

      const senderRole = roleForSocket(room, socket.id);
      const msg: ChatMessagePayload = {
        id: `${now}-${Math.random().toString(36).slice(2, 8)}`,
        senderRole,
        text,
        timestamp: now,
      };

      room.updatedAt = now;
      io.to(room.code).emit('chat-message', msg);
    });

    // Support both reset-room (client) and reset-game (legacy)
    socket.on('reset-room', handleResetRoom);
    socket.on('reset-game', handleResetRoom);

    socket.on('disconnect', () => {
      chatRateLimit.delete(socket.id);
      leaveCurrentRoom(io, socket);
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
