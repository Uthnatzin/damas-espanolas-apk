import { io, type Socket } from 'socket.io-client';
import type { BoardMap, DamasMove, MoveRecord, PlayerColor } from './damas';

export type RoomRole = PlayerColor | 'Watch';

function resolveServerUrl(): string {
  const envUrl = (import.meta.env.VITE_SERVER_URL as string | undefined)?.trim();
  if (envUrl) {
    return envUrl.replace(/\/+$/, '');
  }

  if (typeof window !== 'undefined' && window.location) {
    const { protocol, origin } = window.location;
    if (protocol === 'http:' || protocol === 'https:') {
      return origin;
    }
  }

  return '';
}

export const SERVER_URL: string = resolveServerUrl();

export interface SeatNames {
  B?: string | null;
  W?: string | null;
}

export interface SeatAvatars {
  B?: string | null;
  W?: string | null;
}

export interface RoomStatePayload {
  roomCode: string;
  board: BoardMap;
  startingTurn?: PlayerColor;
  turn: PlayerColor;
  winner: PlayerColor | 'DRAW' | null;
  lastMove: DamasMove | null;
  history: MoveRecord[];
  yourRole: RoomRole;
  players: { B: boolean; W: boolean };
  names?: SeatNames;
  avatars?: SeatAvatars;
  watchers: number;
  version: number;
}

export interface OpponentMovePayload {
  roomCode: string;
  move?: MoveRecord;
  lastMove?: DamasMove | null;
  board: BoardMap;
  turn: PlayerColor;
  winner: PlayerColor | 'DRAW' | null;
  player?: PlayerColor;
  history?: MoveRecord[];
  version: number;
}

export interface MoveRejectedPayload {
  reason: string;
}

export interface PeerPresencePayload {
  roomCode: string;
  role: RoomRole;
  players: { B: boolean; W: boolean };
  watchers: number;
  label?: string;
}

export interface WatchersUpdatePayload {
  roomCode: string;
  watchers: number;
  players?: { B: boolean; W: boolean };
}

export interface RoomChatPayload {
  id: string;
  roomCode: string;
  senderRole: RoomRole | 'System';
  senderName?: string;
  text: string;
  timestamp: number;
  isSystem?: boolean;
}

export interface LobbyPlayerItem {
  socketId: string;
  name: string;
  avatar?: string | null;
  status: 'idle' | 'playing';
  roomCode: string | null;
}

export interface LobbyUpdatePayload {
  players: LobbyPlayerItem[];
  onlineCount: number;
  playingCount: number;
  idleCount: number;
}

export interface LobbyJoinedPayload {
  socketId: string;
  name: string;
  players: LobbyPlayerItem[];
  onlineCount: number;
  playingCount: number;
  idleCount: number;
}

export interface LobbyPlayerLeftPayload {
  name: string;
}

export interface IncomingChallengePayload {
  challengerSocketId: string;
  challengerName: string;
  challengerAvatar?: string | null;
}

export interface ChallengeMatchedPayload {
  roomCode: string;
  preferredRole?: PlayerColor;
  opponentName?: string;
  opponentAvatar?: string | null;
}

export interface JoinRoomPayload {
  roomCode: string;
  sessionId: string;
  name?: string;
  avatar?: string;
  preferredRole?: PlayerColor;
}

export interface LobbyJoinPayload {
  name: string;
  sessionId: string;
  avatar?: string;
}

export interface LobbySetAvatarPayload {
  avatar: string | null;
}

const SESSION_KEY = 'damas_session_id_v1';

export function getSessionId(): string {
  if (typeof window === 'undefined') return 'ssr';
  try {
    const existing =
      window.sessionStorage.getItem(SESSION_KEY) ||
      window.localStorage.getItem(SESSION_KEY);
    if (existing) {
      return existing;
    }

    const id = `s_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
    try {
      window.sessionStorage.setItem(SESSION_KEY, id);
    } catch {
      // Ignore sessionStorage write errors in restricted WebViews
    }
    try {
      window.localStorage.setItem(SESSION_KEY, id);
    } catch {
      // Ignore localStorage write errors in restricted WebViews
    }
    return id;
  } catch {
    return `s_${Math.random().toString(36).slice(2, 10)}`;
  }
}

export function createDamasSocket(): Socket {
  return io(SERVER_URL || undefined, {
    autoConnect: false,
    transports: ['websocket', 'polling'],
    reconnection: true,
    reconnectionAttempts: 8,
    reconnectionDelay: 600,
    reconnectionDelayMax: 4000,
    timeout: 10000,
  });
}
