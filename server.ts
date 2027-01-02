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
  cloneBoard,
  createInitialSnapshot,
  evaluateWinner,
  findMatchingLegalMove,
  opponentOf,
  type BoardMap,
  type DamasMove,
  type MoveRecord,
  type PlayerColor,
} from './src/lib/damas.js';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number.parseInt(process.env.PORT || '3000', 10);
const IS_PROD = process.env.NODE_ENV === 'production';
const CORS_ORIGIN = (process.env.CORS_ORIGIN || '*').trim() || '*';

type RoomRole = PlayerColor | 'Watch';
type LobbyStatus = 'idle' | 'playing';

interface PlayerStats {
  wins: number;
  losses: number;
  draws: number;
  games: number;
  rating: number;
}

interface RankInfo {
  label: string;
  color: string;
}

interface LobbyUser {
  socketId: string;
  sessionId: string;
  name: string;
  avatar: string | null;
  stats: PlayerStats;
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
  senderRole: RoomRole | 'System';
  senderName: string;
  text: string;
  timestamp: number;
}

interface SeatHold {
  role: PlayerColor;
  sessionId: string;
  name: string | null;
  avatar: string | null;
  stats: PlayerStats | null;
  expiresAt: number;
}

interface RoomState {
  code: string;
  board: BoardMap;
  turn: PlayerColor;
  startingTurn: PlayerColor;
  winner: PlayerColor | 'DRAW' | null;
  lastMove: DamasMove | null;
  history: MoveRecord[];
  version: number;
  seatB: string | null;
  seatW: string | null;
  sessionB: string | null;
  sessionW: string | null;
  nameB: string | null;
  nameW: string | null;
  avatarB: string | null;
  avatarW: string | null;
  statsB: PlayerStats | null;
  statsW: PlayerStats | null;
  seatHolds: Map<PlayerColor, SeatHold>;
  watchers: Set<string>;
  statsRecorded: boolean; // ပွဲပြီးဆုံးပြီး stats တွက်ပြီးပြီလား
  updatedAt: number;
}

const RECONCILE_GRACE_MS = 1000 * 60 * 2;
const MAX_AVATAR_BYTES = 100 * 1024; // ~100KB base64 limit
const STATS_FILE = path.resolve(process.cwd(), 'stats.json');

const rooms = new Map<string, RoomState>();
const socketMeta = new Map<string, { roomCode: string; role: RoomRole; sessionId: string }>();
const lobbyUsers = new Map<string, LobbyUser>();
const pendingChallenges = new Map<string, PendingChallenge>();
const chatRateLimit = new Map<string, number>();

// sessionId -> PlayerStats (Server restart ဖြစ်ရင် ပျက်မသွားအောင် ဖိုင်ထဲသိမ်း)
const statsBySession = new Map<string, PlayerStats>();

function loadStatsFromDisk(): void {
  try {
    if (!fs.existsSync(STATS_FILE)) return;
    const raw = fs.readFileSync(STATS_FILE, 'utf-8');
    const data = JSON.parse(raw) as Record<string, PlayerStats>;
    for (const [sessionId, st] of Object.entries(data)) {
      statsBySession.set(sessionId, {
        wins: Number(st.wins) || 0,
        losses: Number(st.losses) || 0,
        draws: Number(st.draws) || 0,
        games: Number(st.games) || 0,
        rating: Number(st.rating) || 1000,
      });
    }
  } catch {
    // ignore malformed stats file
  }
}

function persistStatsToDisk(): void {
  try {
    const obj: Record<string, PlayerStats> = {};
    for (const [sid, st] of statsBySession.entries()) {
      obj[sid] = st;
    }
    fs.writeFileSync(STATS_FILE, JSON.stringify(obj), 'utf-8');
  } catch {
    // ignore write errors
  }
}

loadStatsFromDisk();

function defaultStats(): PlayerStats {
  return { wins: 0, losses: 0, draws: 0, games: 0, rating: 1000 };
}

function getStatsForSession(sessionId: string): PlayerStats {
  const existing = statsBySession.get(sessionId);
  if (existing) return { ...existing };
  const fresh = defaultStats();
  statsBySession.set(sessionId, fresh);
  return { ...fresh };
}

function setStatsForSession(sessionId: string, stats: PlayerStats): void {
  statsBySession.set(sessionId, { ...stats });
  persistStatsToDisk();
}

function getRankInfo(rating: number): RankInfo {
  if (rating >= 1600) return { label: 'ဆရာကြီး', color: 'text-purple-400' };
  if (rating >= 1400) return { label: 'အဆင့်မြင့်', color: 'text-amber-400' };
  if (rating >= 1200) return { label: 'ကျွမ်းကျင်', color: 'text-emerald-400' };
  if (rating >= 1000) return { label: 'အလယ်အလတ်', color: 'text-sky-400' };
  return { label: 'အစပြု', color: 'text-slate-400' };
}

function sanitizeRoomCode(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return raw
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9_-]/g, '')
    .slice(0, 20);
}

function sanitizePlayerName(raw: unknown): string {
  if (typeof raw !== 'string') return 'ကစားသမား';
  const cleaned = raw.replace(/\s+/g, ' ').trim().slice(0, 24);
  return cleaned || 'ကစားသမား';
}

function sanitizeAvatar(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (!trimmed.startsWith('data:image/')) return null;
  if (trimmed.length > MAX_AVATAR_BYTES) return null;
  return trimmed;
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
      return b.stats.rating - a.stats.rating; // Rating မြင့်တဲ့သူ အပေါ်က
    })
    .map((u) => ({
      socketId: u.socketId,
      name: u.name,
      avatar: u.avatar,
      stats: u.stats,
      rank: getRankInfo(u.stats.rating),
      status: u.status,
      roomCode: u.roomCode,
    }));
}

function buildLobbyPayload() {
  const players = serializeLobby();
  return {
    players,
    onlineCount: players.length,
    playingCount: players.filter((p) => p.status === 'playing').length,
    idleCount: players.filter((p) => p.status === 'idle').length,
  };
}

function broadcastLobby(io: SocketIOServer): void {
  io.emit('lobby-update', buildLobbyPayload());
}

function clearChallengesForSocket(socketId: string): void {
  for (const [key, ch] of pendingChallenges.entries()) {
    if (ch.challengerSocketId === socketId || ch.targetSocketId === socketId) {
      pendingChallenges.delete(key);
    }
  }
}

function syncLobbyStatus(
  io: SocketIOServer,
  socketId: string,
  status: LobbyStatus,
  roomCode: string | null
): void {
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
      turn: 'W',
      startingTurn: 'W',
      winner: snap.winner,
      lastMove: snap.lastMove,
      history: [],
      version: 1,
      seatB: null,
      seatW: null,
      sessionB: null,
      sessionW: null,
      nameB: null,
      nameW: null,
      avatarB: null,
      avatarW: null,
      statsB: null,
      statsW: null,
      seatHolds: new Map<PlayerColor, SeatHold>(),
      watchers: new Set<string>(),
      statsRecorded: false,
      updatedAt: Date.now(),
    };
    rooms.set(code, room);
  }
  return room;
}

function pruneExpiredSeatHolds(room: RoomState, now = Date.now()): void {
  for (const [role, hold] of room.seatHolds.entries()) {
    if (hold.expiresAt <= now) {
      room.seatHolds.delete(role);
      if (role === 'B') {
        room.sessionB = null;
        room.nameB = null;
        room.avatarB = null;
        room.statsB = null;
      } else {
        room.sessionW = null;
        room.nameW = null;
        room.avatarW = null;
        room.statsW = null;
      }
    }
  }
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
    startingTurn: room.startingTurn,
    winner: room.winner,
    lastMove: room.lastMove,
    history: room.history,
    yourRole,
    players: {
      B: room.seatB !== null,
      W: room.seatW !== null,
    },
    names: {
      B: room.nameB,
      W: room.nameW,
    },
    avatars: {
      B: room.avatarB,
      W: room.avatarW,
    },
    stats: {
      B: room.statsB,
      W: room.statsW,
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

/**
 * ပွဲပြီးဆုံးပြီး winner ပေါ်လာတိုင်း Stats ကို တစ်ကြိမ်ပဲ တွက်ချက်ပေးမယ့် function
 */
function recordMatchStats(io: SocketIOServer, room: RoomState): void {
  if (room.statsRecorded) return;
  if (!room.winner) return;
  if (!room.sessionB || !room.sessionW) return;
  if (room.winner === 'DRAW') {
    // နှစ်ဦးလုံး rating +5, draws+1
    const bStats = room.statsB ?? getStatsForSession(room.sessionB);
    const wStats = room.statsW ?? getStatsForSession(room.sessionW);
    bStats.games += 1;
    bStats.draws += 1;
    bStats.rating = Math.max(100, bStats.rating + 5);
    wStats.games += 1;
    wStats.draws += 1;
    wStats.rating = Math.max(100, wStats.rating + 5);
    setStatsForSession(room.sessionB, bStats);
    setStatsForSession(room.sessionW, wStats);
    room.statsB = bStats;
    room.statsW = wStats;
  } else {
    const winnerSession = room.winner === 'B' ? room.sessionB : room.sessionW;
    const loserSession = room.winner === 'B' ? room.sessionW : room.sessionB;
    const winnerStats = getStatsForSession(winnerSession);
    const loserStats = getStatsForSession(loserSession);
    winnerStats.games += 1;
    winnerStats.wins += 1;
    winnerStats.rating += 25;
    loserStats.games += 1;
    loserStats.losses += 1;
    loserStats.rating = Math.max(100, loserStats.rating - 20);
    setStatsForSession(winnerSession, winnerStats);
    setStatsForSession(loserSession, loserStats);
    if (room.winner === 'B') {
      room.statsB = winnerStats;
      room.statsW = loserStats;
    } else {
      room.statsB = loserStats;
      room.statsW = winnerStats;
    }
  }
  room.statsRecorded = true;

  // သက်ဆိုင်ရာ ကစားသမားများဆီ stats-updated ပို့
  const bSocket = room.seatB;
  const wSocket = room.seatW;
  if (bSocket && room.statsB) {
    io.to(bSocket).emit('stats-updated', {
      stats: room.statsB,
      rank: getRankInfo(room.statsB.rating),
    });
  }
  if (wSocket && room.statsW) {
    io.to(wSocket).emit('stats-updated', {
      stats: room.statsW,
      rank: getRankInfo(room.statsW.rating),
    });
  }
}

function leaveCurrentRoom(
  io: SocketIOServer,
  socket: Socket,
  options: { holdSeat?: boolean } = {}
): void {
  const meta = socketMeta.get(socket.id);
  if (!meta) return;

  const room = rooms.get(meta.roomCode);
  socket.leave(meta.roomCode);
  socketMeta.delete(socket.id);
  syncLobbyStatus(io, socket.id, 'idle', null);

  if (!room) return;

  const leftRole = roleForSocket(room, socket.id);
  const now = Date.now();

  if (room.seatB === socket.id) {
    if (options.holdSeat && room.history.length > 0 && !room.winner) {
      room.seatHolds.set('B', {
        role: 'B',
        sessionId: meta.sessionId,
        name: room.nameB,
        avatar: room.avatarB,
        stats: room.statsB,
        expiresAt: now + RECONCILE_GRACE_MS,
      });
    } else {
      room.sessionB = null;
      room.nameB = null;
      room.avatarB = null;
      room.statsB = null;
      room.seatHolds.delete('B');
    }
    room.seatB = null;
  } else if (room.seatW === socket.id) {
    if (options.holdSeat && room.history.length > 0 && !room.winner) {
      room.seatHolds.set('W', {
        role: 'W',
        sessionId: meta.sessionId,
        name: room.nameW,
        avatar: room.avatarW,
        stats: room.statsW,
        expiresAt: now + RECONCILE_GRACE_MS,
      });
    } else {
      room.sessionW = null;
      room.nameW = null;
      room.avatarW = null;
      room.statsW = null;
      room.seatHolds.delete('W');
    }
    room.seatW = null;
  } else {
    room.watchers.delete(socket.id);
  }
  room.updatedAt = now;

  const players = {
    B: room.seatB !== null,
    W: room.seatW !== null,
  };
  const remaining = totalParticipants(room);

  if (remaining === 0) {
    if (room.history.length === 0 && room.seatHolds.size === 0) {
      rooms.delete(room.code);
      return;
    }
  } else {
    const label = leftRole === 'Watch' ? 'ကြည့်ရှုသူ' : `ကစားသမား ${leftRole}`;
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

setInterval(() => {
  const now = Date.now();
  const roomCutoff = now - 1000 * 60 * 30;
  for (const [code, room] of rooms.entries()) {
    pruneExpiredSeatHolds(room, now);
    if (totalParticipants(room) === 0 && room.seatHolds.size === 0 && room.updatedAt < roomCutoff) {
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
  app.use(express.json({ limit: '1mb' }));

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, rooms: rooms.size, lobbyUsers: lobbyUsers.size });
  });

  app.get('/api/stats/:sessionId', (req, res) => {
    const sid = req.params.sessionId;
    if (!sid) {
      res.status(400).json({ error: 'sessionId required' });
      return;
    }
    const stats = getStatsForSession(sid);
    res.json({ stats, rank: getRankInfo(stats.rating) });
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
    maxHttpBufferSize: 1e6, // 1MB
  });

  io.on('connection', (socket) => {
    socket.emit('lobby-update', buildLobbyPayload());

    const handleResetRoom = () => {
      const meta = socketMeta.get(socket.id);
      if (!meta) return;
      const room = rooms.get(meta.roomCode);
      if (!room) return;

      const role = roleForSocket(room, socket.id);
      if (role === 'Watch') {
        socket.emit('move-rejected', { reason: 'ကြည့်ရှုသူ (Watch) များ ပွဲပြန်စ၍ မရပါ။' });
        return;
      }

      const nextStarter: PlayerColor = room.startingTurn === 'W' ? 'B' : 'W';
      const snap = createInitialSnapshot();
      room.startingTurn = nextStarter;
      room.board = snap.board;
      room.turn = nextStarter;
      room.winner = null;
      room.lastMove = null;
      room.history = [];
      room.seatHolds.clear();
      room.statsRecorded = false;
      room.version += 1;
      room.updatedAt = Date.now();

      io.to(room.code).emit('chat-message', {
        id: `sys-reset-${Date.now()}`,
        roomCode: room.code,
        senderRole: 'System',
        senderName: 'စနစ်',
        text: `[စနစ်] ပွဲအသစ် ပြန်စပါပြီ။ ယခုပွဲတွင် ${nextStarter === 'W' ? 'အဖြူ (W)' : 'အနက် (B)'} က အရင်တက်ပါမည်။`,
        timestamp: Date.now(),
      });

      broadcastRoomState(io, room);
    };

    const handleRematch = () => {
      const meta = socketMeta.get(socket.id);
      if (!meta) return;
      const room = rooms.get(meta.roomCode);
      if (!room) return;

      const role = roleForSocket(room, socket.id);
      if (role === 'Watch') {
        socket.emit('move-rejected', { reason: 'ကြည့်ရှုသူ (Watch) များ Rematch လုပ်၍ မရပါ။' });
        return;
      }

      const nextStarter: PlayerColor = room.startingTurn === 'W' ? 'B' : 'W';
      const prevB = room.seatB;
      const prevW = room.seatW;
      const prevSessionB = room.sessionB;
      const prevSessionW = room.sessionW;
      const prevNameB = room.nameB;
      const prevNameW = room.nameW;
      const prevAvatarB = room.avatarB;
      const prevAvatarW = room.avatarW;
      const prevStatsB = room.statsB;
      const prevStatsW = room.statsW;

      room.seatB = prevW;
      room.seatW = prevB;
      room.sessionB = prevSessionW;
      room.sessionW = prevSessionB;
      room.nameB = prevNameW;
      room.nameW = prevNameB;
      room.avatarB = prevAvatarW;
      room.avatarW = prevAvatarB;
      room.statsB = prevStatsW;
      room.statsW = prevStatsB;
      room.seatHolds.clear();

      const snap = createInitialSnapshot();
      room.startingTurn = nextStarter;
      room.board = snap.board;
      room.turn = nextStarter;
      room.winner = null;
      room.lastMove = null;
      room.history = [];
      room.statsRecorded = false;
      room.version += 1;
      room.updatedAt = Date.now();

      if (room.seatB) {
        const prevMeta = socketMeta.get(room.seatB);
        if (prevMeta) socketMeta.set(room.seatB, { ...prevMeta, role: 'B' });
      }
      if (room.seatW) {
        const prevMeta = socketMeta.get(room.seatW);
        if (prevMeta) socketMeta.set(room.seatW, { ...prevMeta, role: 'W' });
      }

      io.to(room.code).emit('chat-message', {
        id: `sys-rematch-${Date.now()}`,
        roomCode: room.code,
        senderRole: 'System',
        senderName: 'စနစ်',
        text: `[စနစ်] Rematch စပါပြီ။ အရောင်လဲထားပြီး ${nextStarter === 'W' ? 'အဖြူ (W)' : 'အနက် (B)'} အရင်တက်ပါမည်။`,
        timestamp: Date.now(),
      });

      broadcastRoomState(io, room);
    };

    // --- LOBBY EVENTS ---
    socket.on('lobby-join', (payload: unknown) => {
      const data =
        typeof payload === 'object' && payload !== null
          ? (payload as Record<string, unknown>)
          : {};
      const name = sanitizePlayerName(data.name);
      const avatar = sanitizeAvatar(data.avatar);
      const sessionId =
        typeof data.sessionId === 'string' && data.sessionId.trim()
          ? data.sessionId.trim().slice(0, 64)
          : socket.id;

      const meta = socketMeta.get(socket.id);
      const existing = lobbyUsers.get(socket.id);
      const stats = getStatsForSession(sessionId);
      lobbyUsers.set(socket.id, {
        socketId: socket.id,
        sessionId,
        name,
        avatar: avatar ?? existing?.avatar ?? null,
        stats,
        status: meta ? 'playing' : 'idle',
        roomCode: meta ? meta.roomCode : null,
        updatedAt: Date.now(),
      });

      socket.emit('lobby-joined', {
        socketId: socket.id,
        name,
        stats,
        rank: getRankInfo(stats.rating),
        ...buildLobbyPayload(),
      });
      broadcastLobby(io);
    });

    socket.on('lobby-set-name', (payload: unknown) => {
      const data =
        typeof payload === 'object' && payload !== null
          ? (payload as Record<string, unknown>)
          : {};
      const cleanName = sanitizePlayerName(data.name);
      const meta = socketMeta.get(socket.id);
      const existing = lobbyUsers.get(socket.id);

      if (existing) {
        existing.name = cleanName;
        existing.updatedAt = Date.now();
      } else {
        const sessionId = meta?.sessionId ?? socket.id;
        lobbyUsers.set(socket.id, {
          socketId: socket.id,
          sessionId,
          name: cleanName,
          avatar: null,
          stats: getStatsForSession(sessionId),
          status: meta ? 'playing' : 'idle',
          roomCode: meta ? meta.roomCode : null,
          updatedAt: Date.now(),
        });
      }

      if (meta) {
        const room = rooms.get(meta.roomCode);
        if (room) {
          if (room.seatB === socket.id) room.nameB = cleanName;
          if (room.seatW === socket.id) room.nameW = cleanName;
          room.updatedAt = Date.now();
          broadcastRoomState(io, room);
        }
      }

      broadcastLobby(io);
    });

    socket.on('lobby-set-avatar', (payload: unknown) => {
      const data =
        typeof payload === 'object' && payload !== null
          ? (payload as Record<string, unknown>)
          : {};
      const avatar = sanitizeAvatar(data.avatar);
      const meta = socketMeta.get(socket.id);
      const existing = lobbyUsers.get(socket.id);

      if (existing) {
        existing.avatar = avatar;
        existing.updatedAt = Date.now();
      } else {
        const sessionId = meta?.sessionId ?? socket.id;
        lobbyUsers.set(socket.id, {
          socketId: socket.id,
          sessionId,
          name: 'ကစားသမား',
          avatar,
          stats: getStatsForSession(sessionId),
          status: meta ? 'playing' : 'idle',
          roomCode: meta ? meta.roomCode : null,
          updatedAt: Date.now(),
        });
      }

      if (meta) {
        const room = rooms.get(meta.roomCode);
        if (room) {
          if (room.seatB === socket.id) room.avatarB = avatar;
          if (room.seatW === socket.id) room.avatarW = avatar;
          room.updatedAt = Date.now();
          broadcastRoomState(io, room);
        }
      }

      broadcastLobby(io);
    });

    socket.on('challenge-player', (payload: unknown) => {
      const data =
        typeof payload === 'object' && payload !== null
          ? (payload as Record<string, unknown>)
          : {};
      const targetSocketId = typeof data.targetSocketId === 'string' ? data.targetSocketId : '';
      if (!targetSocketId || targetSocketId === socket.id) {
        socket.emit('challenge-error', { reason: 'ကစားသမား ရွေးချယ်မှု မမှန်ကန်ပါ။' });
        return;
      }

      const challenger = lobbyUsers.get(socket.id);
      const target = lobbyUsers.get(targetSocketId);
      if (!challenger || !target) {
        socket.emit('challenge-error', { reason: 'ကစားသမား လိုင်းပေါ်မှာ မရှိတော့ပါ။' });
        return;
      }
      if (challenger.status !== 'idle') {
        socket.emit('challenge-error', { reason: 'လက်ရှိပွဲကို အရင်ပြီးဆုံး/ထွက်ခွာပါ။' });
        return;
      }
      if (target.status !== 'idle') {
        socket.emit('challenge-error', { reason: `${target.name} ကစားနေပါသည်။` });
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
        challengerAvatar: challenger.avatar,
      });
    });

    socket.on('cancel-challenge', (payload: unknown) => {
      const data =
        typeof payload === 'object' && payload !== null
          ? (payload as Record<string, unknown>)
          : {};
      const targetSocketId = typeof data.targetSocketId === 'string' ? data.targetSocketId : '';
      if (!targetSocketId) return;

      const key = `${socket.id}->${targetSocketId}`;
      pendingChallenges.delete(key);
      io.to(targetSocketId).emit('challenge-cancelled', {
        challengerSocketId: socket.id,
      });
      socket.emit('challenge-cancelled', { targetSocketId });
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
        socket.emit('challenge-error', { reason: 'စိန်ခေါ်မှု သက်တမ်းကုန်သွားပါပြီ။' });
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
        socket.emit('challenge-error', { reason: 'ကစားသမားတစ်ဦး ပွဲစနေပါပြီ။' });
        return;
      }

      let roomCode = createAutoRoomCode();
      while (rooms.has(roomCode)) {
        roomCode = createAutoRoomCode();
      }
      const room = getOrCreateRoom(roomCode);
      room.nameB = challenger.name;
      room.avatarB = challenger.avatar;
      room.statsB = challenger.stats;
      room.sessionB = challenger.sessionId;
      room.nameW = target.name;
      room.avatarW = target.avatar;
      room.statsW = target.stats;
      room.sessionW = target.sessionId;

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
      const leftUser = lobbyUsers.get(socket.id);
      if (leftUser) {
        io.emit('lobby-player-left', { name: leftUser.name });
      }
      clearChallengesForSocket(socket.id);
      lobbyUsers.delete(socket.id);
      broadcastLobby(io);
    });

    // --- ROOM EVENTS ---
    socket.on('join-room', (payload: unknown) => {
      const data =
        typeof payload === 'object' && payload !== null
          ? (payload as Record<string, unknown>)
          : {};
      const roomCode = sanitizeRoomCode(data.roomCode ?? payload);
      if (!roomCode) {
        socket.emit('room-error', { reason: 'မှန်ကန်သော Room Code ထည့်ပါ။' });
        return;
      }

      const sessionId =
        typeof data.sessionId === 'string' && data.sessionId.trim()
          ? data.sessionId.trim().slice(0, 64)
          : socket.id;
      const incomingName =
        typeof data.name === 'string' && data.name.trim()
          ? sanitizePlayerName(data.name)
          : null;
      const incomingAvatar = sanitizeAvatar(data.avatar);
      const preferredRole: PlayerColor | null =
        data.preferredRole === 'B' || data.preferredRole === 'W' ? data.preferredRole : null;

      const prevMeta = socketMeta.get(socket.id);
      if (prevMeta && prevMeta.roomCode !== roomCode) {
        leaveCurrentRoom(io, socket, { holdSeat: true });
      }

      const existingLobby = lobbyUsers.get(socket.id);
      const effectiveName = incomingName ?? existingLobby?.name ?? 'ကစားသမား';
      const effectiveAvatar = incomingAvatar ?? existingLobby?.avatar ?? null;
      const effectiveStats = getStatsForSession(sessionId);

      lobbyUsers.set(socket.id, {
        socketId: socket.id,
        sessionId,
        name: effectiveName,
        avatar: effectiveAvatar,
        stats: effectiveStats,
        status: 'playing',
        roomCode,
        updatedAt: Date.now(),
      });

      const room = getOrCreateRoom(roomCode);
      const now = Date.now();
      pruneExpiredSeatHolds(room, now);

      if (room.seatB === socket.id) room.seatB = null;
      if (room.seatW === socket.id) room.seatW = null;
      room.watchers.delete(socket.id);

      let assignedRole: RoomRole = 'Watch';

      const heldB = room.seatHolds.get('B');
      const heldW = room.seatHolds.get('W');

      if (heldB && heldB.sessionId === sessionId && !room.seatB) {
        assignedRole = 'B';
        room.seatB = socket.id;
        room.sessionB = sessionId;
        room.nameB = incomingName ?? heldB.name ?? effectiveName;
        room.avatarB = incomingAvatar ?? heldB.avatar ?? effectiveAvatar;
        room.statsB = effectiveStats;
        room.seatHolds.delete('B');
      } else if (heldW && heldW.sessionId === sessionId && !room.seatW) {
        assignedRole = 'W';
        room.seatW = socket.id;
        room.sessionW = sessionId;
        room.nameW = incomingName ?? heldW.name ?? effectiveName;
        room.avatarW = incomingAvatar ?? heldW.avatar ?? effectiveAvatar;
        room.statsW = effectiveStats;
        room.seatHolds.delete('W');
      } else if (room.sessionB === sessionId && !room.seatB) {
        assignedRole = 'B';
        room.seatB = socket.id;
        room.nameB = incomingName ?? room.nameB ?? effectiveName;
        room.avatarB = incomingAvatar ?? room.avatarB ?? effectiveAvatar;
        room.statsB = effectiveStats;
      } else if (room.sessionW === sessionId && !room.seatW) {
        assignedRole = 'W';
        room.seatW = socket.id;
        room.nameW = incomingName ?? room.nameW ?? effectiveName;
        room.avatarW = incomingAvatar ?? room.avatarW ?? effectiveAvatar;
        room.statsW = effectiveStats;
      } else if (preferredRole === 'B' && !room.seatB && !room.seatHolds.has('B')) {
        assignedRole = 'B';
        room.seatB = socket.id;
        room.sessionB = sessionId;
        room.nameB = effectiveName;
        room.avatarB = effectiveAvatar;
        room.statsB = effectiveStats;
      } else if (preferredRole === 'W' && !room.seatW && !room.seatHolds.has('W')) {
        assignedRole = 'W';
        room.seatW = socket.id;
        room.sessionW = sessionId;
        room.nameW = effectiveName;
        room.avatarW = effectiveAvatar;
        room.statsW = effectiveStats;
      } else if (!room.seatB && !room.seatHolds.has('B')) {
        assignedRole = 'B';
        room.seatB = socket.id;
        room.sessionB = sessionId;
        room.nameB = effectiveName;
        room.avatarB = effectiveAvatar;
        room.statsB = effectiveStats;
      } else if (!room.seatW && !room.seatHolds.has('W')) {
        assignedRole = 'W';
        room.seatW = socket.id;
        room.sessionW = sessionId;
        room.nameW = effectiveName;
        room.avatarW = effectiveAvatar;
        room.statsW = effectiveStats;
      } else {
        assignedRole = 'Watch';
        room.watchers.add(socket.id);
      }

      room.updatedAt = now;
      socket.join(roomCode);
      socketMeta.set(socket.id, { roomCode, role: assignedRole, sessionId });

      clearChallengesForSocket(socket.id);
      broadcastLobby(io);

      const statePayload = serializeRoomState(room, assignedRole);
      socket.emit('room-state', statePayload);

      const label = assignedRole === 'Watch' ? 'ကြည့်ရှုသူ' : `ကစားသမား ${assignedRole}`;
      socket.to(roomCode).emit('peer-joined', {
        roomCode,
        role: assignedRole,
        label,
        players: statePayload.players,
        watchers: statePayload.watchers,
      });
      broadcastRoomState(io, room);
    });

    socket.on('leave-room', () => {
      leaveCurrentRoom(io, socket, { holdSeat: false });
    });

    socket.on('make-move', (payload: unknown) => {
      const meta = socketMeta.get(socket.id);
      if (!meta) return;
      const room = rooms.get(meta.roomCode);
      if (!room) return;

      const role = roleForSocket(room, socket.id);
      if (role === 'Watch') {
        socket.emit('move-rejected', { reason: 'ကြည့်ရှုသူ (Watch) များ ရွှေ့ခွင့် မရှိပါ။' });
        return;
      }
      if (room.winner) {
        socket.emit('move-rejected', { reason: 'ဤပွဲ ပြီးဆုံးသွားပါပြီ။' });
        return;
      }
      if (room.turn !== role) {
        socket.emit('move-rejected', { reason: 'သင့်အလှည့် မဟုတ်သေးပါ။' });
        return;
      }

      const data =
        typeof payload === 'object' && payload !== null
          ? (payload as Record<string, unknown>)
          : {};
      const candidate = data.move as DamasMove | undefined;
      if (!candidate || typeof candidate.from !== 'number' || typeof candidate.to !== 'number') {
        socket.emit('move-rejected', { reason: 'ရွှေ့ကွက် ပုံစံ မမှန်ကန်ပါ။' });
        return;
      }

      const legalMove = findMatchingLegalMove(room.board, role, candidate);
      if (!legalMove) {
        socket.emit('move-rejected', { reason: 'တရားမဝင်သော ရွှေ့ကွက် ဖြစ်ပါသည်။' });
        return;
      }

      const nextBoard = applyMove(room.board, legalMove);
      const nextTurn = opponentOf(role);
      const winner = evaluateWinner(nextBoard, nextTurn);

      const record: MoveRecord = {
        ply: room.history.length + 1,
        player: role,
        move: legalMove,
        notation: `${legalMove.from}-${legalMove.to}`,
        boardAfter: cloneBoard(nextBoard),
        timestamp: Date.now(),
      };

      room.board = nextBoard;
      room.lastMove = legalMove;
      room.history.push(record);
      room.turn = nextTurn;
      room.winner = winner;
      room.version += 1;
      room.updatedAt = Date.now();

      socket.to(room.code).emit('opponent-move', {
        roomCode: room.code,
        board: room.board,
        turn: room.turn,
        winner: room.winner,
        lastMove: room.lastMove,
        history: room.history,
        version: room.version,
      });

      // winner ပေါ်လာရင် stats တွက်
      if (winner) {
        recordMatchStats(io, room);
        broadcastLobby(io);
      }

      broadcastRoomState(io, room);
    });

    socket.on('reset-room', handleResetRoom);
    socket.on('rematch', handleRematch);

    socket.on('chat-message', (payload: unknown) => {
      const meta = socketMeta.get(socket.id);
      if (!meta) return;
      const room = rooms.get(meta.roomCode);
      if (!room) return;

      const now = Date.now();
      const prevAt = chatRateLimit.get(socket.id) ?? 0;
      if (now - prevAt < 350) return;
      chatRateLimit.set(socket.id, now);

      const data =
        typeof payload === 'object' && payload !== null
          ? (payload as Record<string, unknown>)
          : {};
      const rawText = typeof data.text === 'string' ? data.text.trim() : '';
      if (!rawText) return;

      const role = roleForSocket(room, socket.id);
      const lobbyUser = lobbyUsers.get(socket.id);
      const senderName =
        lobbyUser?.name ||
        (role === 'B' ? room.nameB : role === 'W' ? room.nameW : null) ||
        (role === 'Watch' ? 'ကြည့်ရှုသူ' : `ကစားသမား ${role}`);

      const msg: ChatMessagePayload = {
        id: sanitizeMessageId(data.id, `msg-${now}-${crypto.randomBytes(2).toString('hex')}`),
        roomCode: room.code,
        senderRole: role,
        senderName,
        text: rawText.slice(0, 300),
        timestamp: now,
      };

      io.to(room.code).emit('chat-message', msg);
    });

    socket.on('disconnect', () => {
      const leftUser = lobbyUsers.get(socket.id);
      if (leftUser) {
        io.emit('lobby-player-left', { name: leftUser.name });
      }
      leaveCurrentRoom(io, socket, { holdSeat: true });
      clearChallengesForSocket(socket.id);
      lobbyUsers.delete(socket.id);
      chatRateLimit.delete(socket.id);
      broadcastLobby(io);
    });
  });

  httpServer.listen(PORT, () => {
    console.log(`Damas Españolas server listening on port ${PORT}`);
  });

  const shutdown = () => {
    io.close();
    httpServer.close(() => process.exit(0));
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

bootstrap().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
