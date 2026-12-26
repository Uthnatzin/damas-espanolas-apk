import { io, type Socket } from 'socket.io-client';
import type { BoardMap, DamasMove, MoveRecord, PlayerColor } from './damas';

export type RoomRole = PlayerColor | 'Watch';

export const SERVER_URL: string =
  (import.meta.env.VITE_SERVER_URL as string | undefined)?.trim() ||
  (typeof window !== 'undefined' ? window.location.origin : '');

export interface RoomStatePayload {
  roomCode: string;
  board: BoardMap;
  turn: PlayerColor;
  winner: PlayerColor | 'DRAW' | null;
  lastMove: DamasMove | null;
  history: MoveRecord[];
  yourRole: RoomRole;
  players: { B: boolean; W: boolean };
  watchers: number;
  version: number;
}

export interface OpponentMovePayload {
  roomCode: string;
  move: MoveRecord;
  board: BoardMap;
  turn: PlayerColor;
  winner: PlayerColor | 'DRAW' | null;
  player: PlayerColor;
  version: number;
}

export interface MoveRejectedPayload {
  reason: string;
}

const SESSION_KEY = 'damas_session_id_v1';

export function getSessionId(): string {
  if (typeof window === 'undefined') return 'ssr';
  try {
    let id = window.sessionStorage.getItem(SESSION_KEY);
    if (!id) {
      id = `s_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
      window.sessionStorage.setItem(SESSION_KEY, id);
    }
    return id;
  } catch {
    return `s_${Math.random().toString(36).slice(2, 10)}`;
  }
}

export function createDamasSocket(): Socket {
  return io(SERVER_URL, {
    autoConnect: false,
    transports: ['websocket', 'polling'],
    reconnection: true,
    reconnectionAttempts: 8,
    reconnectionDelay: 600,
  });
}
