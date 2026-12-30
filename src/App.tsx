import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Socket } from 'socket.io-client';
import { Board, type ActiveMoveAnimation } from './components/Board';
import { RoomBar } from './components/RoomBar';
import { SidePanel } from './components/SidePanel';
import { playCaptureTap, playPromoteChime, playWoodTap } from './lib/audio';
import {
  applyMove,
  cloneBoard,
  createInitialSnapshot,
  evaluateWinner,
  findMatchingLegalMove,
  getLegalMoves,
  opponentOf,
  pieceOwner,
  type BoardMap,
  type DamasMove,
  type MoveRecord,
  type PlayerColor,
} from './lib/damas';
import {
  createDamasSocket,
  getSessionId,
  type ChallengeMatchedPayload,
  type IncomingChallengePayload,
  type LobbyPlayerItem,
  type MoveRejectedPayload,
  type OpponentMovePayload,
  type PeerPresencePayload,
  type RoomChatPayload,
  type RoomRole,
  type RoomStatePayload,
} from './lib/socket';
import {
  loadRecentRooms,
  normalizeRoomCode,
  saveRecentRoom,
  shareRoom,
} from './lib/roomStorage';

export type ChatSenderRole = RoomRole | 'System';

export interface ChatMessage {
  id: string;
  senderRole: ChatSenderRole;
  senderName?: string;
  text: string;
  timestamp: number;
  isSystem?: boolean;
}

export interface GolpePreset {
  id?: number;
  label?: string;
  note?: string;
  turn?: 'B' | 'W';
  pieces?: { B?: number[]; W?: number[] };
  moves?: Array<{
    from?: number;
    to?: number;
    captures?: number[];
    notation?: string;
    cleanNotation?: string;
    side?: 'B' | 'W';
    isBlunder?: boolean;
  }>;
}

const SOLO_SAVE_KEY = 'damas_solo_practice_v1';
const PLAYER_NAME_KEY = 'damas_player_name_v1';
const CHALLENGE_TIMEOUT_SEC = 30;
const QUICK_REPLIES = ['မင်္ဂလာပါ', 'ကောင်းလိုက်တာ', 'နောက်တစ်ပွဲ', 'ကျေးဇူးပါ'];

function generateRoomCode(): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let out = '';
  for (let i = 0; i < 6; i++) {
    out += chars[Math.floor(Math.random() * chars.length)];
  }
  return out;
}

function getInitialRoomFromUrl(): string {
  if (typeof window === 'undefined') return '';
  const params = new URLSearchParams(window.location.search);
  const raw = params.get('room') || '';
  return raw
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9_-]/g, '')
    .slice(0, 20);
}

function loadSavedPlayerName(): string {
  if (typeof window === 'undefined') return '';
  try {
    return (localStorage.getItem(PLAYER_NAME_KEY) || '').trim().slice(0, 24);
  } catch {
    return '';
  }
}

function savePlayerName(name: string): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(PLAYER_NAME_KEY, name);
  } catch {
    // Ignore storage quota errors
  }
}

function clearRoomQueryParam(): void {
  if (typeof window === 'undefined') return;
  const url = new URL(window.location.href);
  url.searchParams.delete('room');
  window.history.replaceState({}, '', url.toString());
}

export default function App() {
  const [flipped, setFlipped] = useState(false);
  const [muted, setMuted] = useState(false);
  const [playMode, setPlayMode] = useState<'solo' | 'online'>(() =>
    getInitialRoomFromUrl() ? 'online' : 'solo'
  );

  const [baseSnapshot, setBaseSnapshot] = useState(() => createInitialSnapshot());
  const [board, setBoard] = useState<BoardMap>(() => baseSnapshot.board);
  const [startingTurn, setStartingTurn] = useState<PlayerColor>('W');
  const [turn, setTurn] = useState<PlayerColor>('W');
  const [winner, setWinner] = useState<PlayerColor | 'DRAW' | null>(null);
  const [lastMove, setLastMove] = useState<DamasMove | null>(null);
  const [history, setHistory] = useState<MoveRecord[]>([]);

  const [selectedSquare, setSelectedSquare] = useState<number | null>(null);
  const [pendingPath, setPendingPath] = useState<number[]>([]);
  const [activeAnimation, setActiveAnimation] = useState<ActiveMoveAnimation | null>(null);

  const [studyMode, setStudyMode] = useState(false);
  const [replayIndex, setReplayIndex] = useState(0);
  const [isPlayingReplay, setIsPlayingReplay] = useState(false);
  const [activeGolpeLabel] = useState<string | null>(null);

  const [playerName, setPlayerName] = useState<string>(() => loadSavedPlayerName());
  const [nameInput, setNameInput] = useState<string>(() => loadSavedPlayerName());
  const [editingName, setEditingName] = useState<boolean>(false);
  const [lobbyOpen, setLobbyOpen] = useState<boolean>(false);
  const [lobbyPlayers, setLobbyPlayers] = useState<LobbyPlayerItem[]>([]);
  const [mySocketId, setMySocketId] = useState<string | null>(null);
  const [outgoingChallengeTo, setOutgoingChallengeTo] = useState<string | null>(null);
  const [incomingChallenge, setIncomingChallenge] = useState<IncomingChallengePayload | null>(null);
  const [challengeSecondsLeft, setChallengeSecondsLeft] = useState<number>(0);
  const [opponentName, setOpponentName] = useState<string | null>(null);
  const [seatNames, setSeatNames] = useState<{ B: string | null; W: string | null }>({
    B: null,
    W: null,
  });

  const [roomInput, setRoomInput] = useState(() => getInitialRoomFromUrl());
  const [activeRoomCode, setActiveRoomCode] = useState<string | null>(null);
  const [isLive, setIsLive] = useState(false);
  const [isConnecting, setIsConnecting] = useState(false);
  const [role, setRole] = useState<RoomRole>('Watch');
  const [playersOnline, setPlayersOnline] = useState<{ B: boolean; W: boolean }>({
    B: false,
    W: false,
  });
  const [watchers, setWatchers] = useState(0);
  const [copiedLink, setCopiedLink] = useState(false);
  const [statusNote, setStatusNote] = useState<string | null>(null);
  const [recentRooms, setRecentRooms] = useState<string[]>(() => loadRecentRooms());

  const [chatOpen, setChatOpen] = useState(false);
  const [chatDraft, setChatDraft] = useState('');
  const [chatMessages, setChatMessages] = useState<ChatMessage[]>([]);
  const [unreadChatCount, setUnreadChatCount] = useState(0);

  const socketRef = useRef<Socket | null>(null);
  const activeRoomRef = useRef<string | null>(null);
  const preferredRoleRef = useRef<PlayerColor | null>(null);
  const playerNameRef = useRef(playerName);
  const startingTurnRef = useRef<PlayerColor>('W');
  const versionRef = useRef(0);
  const animSeqRef = useRef(0);
  const mutedRef = useRef(muted);
  const chatOpenRef = useRef(chatOpen);
  const noteTimerRef = useRef<number | null>(null);
  const prevWatchersRef = useRef(0);
  const hasJoinedOnceRef = useRef(false);
  const chatEndRef = useRef<HTMLDivElement | null>(null);

  mutedRef.current = muted;
  activeRoomRef.current = activeRoomCode;
  chatOpenRef.current = chatOpen;
  playerNameRef.current = playerName;
  startingTurnRef.current = startingTurn;

  useEffect(() => {
    return () => {
      if (noteTimerRef.current !== null) {
        window.clearTimeout(noteTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (chatOpen) {
      chatEndRef.current?.scrollIntoView({ behavior: 'smooth' });
    }
  }, [chatOpen, chatMessages.length]);

  useEffect(() => {
    if (!isLive) {
      setChatDraft('');
    }
  }, [isLive]);

  const triggerMoveAnimation = useCallback((move: DamasMove, boardAfter: BoardMap) => {
    const piece = boardAfter[move.to];
    if (!piece || !Array.isArray(move.path) || move.path.length < 2) return;
    animSeqRef.current += 1;
    setActiveAnimation({
      id: animSeqRef.current,
      piece,
      path: move.path,
      to: move.to,
    });
  }, []);

  const handleAnimationEnd = useCallback((id: number) => {
    setActiveAnimation((prev) => (prev && prev.id === id ? null : prev));
  }, []);

  const flashNote = useCallback((msg: string) => {
    setStatusNote(msg);
    if (noteTimerRef.current !== null) {
      window.clearTimeout(noteTimerRef.current);
    }
    noteTimerRef.current = window.setTimeout(() => {
      setStatusNote(null);
    }, 3600);
  }, []);

  const playMoveSound = useCallback((move: DamasMove) => {
    if (move.promoted) {
      playPromoteChime(mutedRef.current);
    } else if (move.captures.length > 0) {
      playCaptureTap(mutedRef.current);
    } else {
      playWoodTap(mutedRef.current);
    }
  }, []);

  const playAlertCue = useCallback((kind: 'join' | 'leave' | 'challenge') => {
    if (mutedRef.current || typeof window === 'undefined') return;
    try {
      if (kind === 'challenge' && typeof navigator.vibrate === 'function') {
        navigator.vibrate([140, 80, 140]);
      }
      const win = window as unknown as { webkitAudioContext?: typeof AudioContext };
      const AudioCtx = window.AudioContext || win.webkitAudioContext;
      if (!AudioCtx) return;
      const ctx = new AudioCtx();
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = kind === 'challenge' ? 'triangle' : 'sine';
      const now = ctx.currentTime;
      if (kind === 'join') {
        osc.frequency.setValueAtTime(587.33, now);
        osc.frequency.setValueAtTime(880, now + 0.09);
      } else if (kind === 'challenge') {
        osc.frequency.setValueAtTime(660, now);
        osc.frequency.setValueAtTime(990, now + 0.11);
      } else {
        osc.frequency.setValueAtTime(523.25, now);
        osc.frequency.setValueAtTime(392, now + 0.09);
      }
      gain.gain.setValueAtTime(0.001, now);
      gain.gain.exponentialRampToValueAtTime(0.09, now + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.26);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now);
      osc.stop(now + 0.28);
      window.setTimeout(() => void ctx.close(), 360);
    } catch {
      // Ignore autoplay / audio context errors
    }
  }, []);

  const pushSystemChat = useCallback((text: string) => {
    const msg: ChatMessage = {
      id: `sys-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      senderRole: 'System',
      senderName: 'စနစ်',
      text: `[စနစ်] ${text}`,
      timestamp: Date.now(),
      isSystem: true,
    };
    setChatMessages((prev) => [...prev.slice(-99), msg]);
  }, []);

  const clearSelection = useCallback(() => {
    setSelectedSquare(null);
    setPendingPath([]);
  }, []);

  useEffect(() => {
    if (!outgoingChallengeTo && !incomingChallenge) {
      setChallengeSecondsLeft(0);
      return;
    }
    setChallengeSecondsLeft(CHALLENGE_TIMEOUT_SEC);
    const id = window.setInterval(() => {
      setChallengeSecondsLeft((prev) => {
        if (prev <= 1) {
          window.clearInterval(id);
          if (outgoingChallengeTo && socketRef.current?.connected) {
            socketRef.current.emit('cancel-challenge', { targetSocketId: outgoingChallengeTo });
          }
          setOutgoingChallengeTo(null);
          setIncomingChallenge(null);
          flashNote('စိန်ခေါ်မှု အချိန်ကုန်သွားပါပြီ။');
          return 0;
        }
        return prev - 1;
      });
    }, 1000);
    return () => window.clearInterval(id);
  }, [flashNote, incomingChallenge, outgoingChallengeTo]);

  useEffect(() => {
    if (getInitialRoomFromUrl()) return;
    try {
      const raw = localStorage.getItem(SOLO_SAVE_KEY);
      if (!raw) return;
      const saved = JSON.parse(raw) as {
        board?: BoardMap;
        turn?: PlayerColor;
        startingTurn?: PlayerColor;
        winner?: PlayerColor | 'DRAW' | null;
        history?: MoveRecord[];
      };
      if (saved.board && Object.keys(saved.board).length > 0) {
        const safeHistory = Array.isArray(saved.history)
          ? saved.history.filter(
              (m) =>
                m &&
                typeof m.from === 'number' &&
                typeof m.to === 'number' &&
                Array.isArray(m.path) &&
                m.path.length >= 2 &&
                m.boardAfter &&
                typeof m.boardAfter === 'object'
            )
          : [];
        const starter: PlayerColor = saved.startingTurn === 'B' ? 'B' : 'W';
        setStartingTurn(starter);
        startingTurnRef.current = starter;
        setBoard(saved.board);
        setTurn(saved.turn === 'B' ? 'B' : 'W');
        setWinner(saved.winner ?? null);
        setHistory(safeHistory);
        setReplayIndex(safeHistory.length);
      }
    } catch {
      // Ignore malformed cache
    }
  }, []);

  useEffect(() => {
    if (isLive || playMode !== 'solo') return;
    try {
      localStorage.setItem(
        SOLO_SAVE_KEY,
        JSON.stringify({
          board,
          turn,
          startingTurn,
          winner,
          history,
        })
      );
    } catch {
      // Ignore storage quota errors
    }
  }, [board, history, isLive, playMode, startingTurn, turn, winner]);

  const applyRoomState = useCallback(
    (payload: RoomStatePayload) => {
      versionRef.current = payload.version;
      const starter: PlayerColor = payload.startingTurn === 'B' ? 'B' : 'W';
      setStartingTurn(starter);
      startingTurnRef.current = starter;

      setPlayMode('online');
      setLobbyOpen(false);
      setOutgoingChallengeTo(null);
      setIncomingChallenge(null);
      setActiveRoomCode(payload.roomCode);
      setRecentRooms(saveRecentRoom(payload.roomCode));
      setIsLive(true);
      setIsConnecting(false);
      setRole(payload.yourRole);
      setFlipped(payload.yourRole === 'B');
      setPlayersOnline(payload.players ?? { B: false, W: false });
      setSeatNames({
        B: payload.names?.B ?? null,
        W: payload.names?.W ?? null,
      });
      setWatchers(payload.watchers);
      setBaseSnapshot({ ...createInitialSnapshot(), turn: starter });
      setBoard(payload.board);
      setTurn(payload.turn);
      setWinner(payload.winner);
      setLastMove(payload.lastMove ?? null);
      setHistory(Array.isArray(payload.history) ? payload.history : []);
      setReplayIndex(Array.isArray(payload.history) ? payload.history.length : 0);
      setIsPlayingReplay(false);
      setStudyMode(false);
      setActiveAnimation(null);
      setUnreadChatCount(0);
      clearSelection();
    },
    [clearSelection]
  );
