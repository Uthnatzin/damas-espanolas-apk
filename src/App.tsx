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
                typeof m.move?.from === 'number' &&
                typeof m.move?.to === 'number' &&
                Array.isArray(m.move?.path) &&
                m.move.path.length >= 2 &&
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

  useEffect(() => {
    const socket = createDamasSocket();
    socketRef.current = socket;

    const emitLobbyJoinIfNeeded = () => {
      const savedName = (playerNameRef.current || loadSavedPlayerName() || '').trim();
      if (!savedName) return;
      socket.emit('lobby-join', {
        name: savedName,
        sessionId: getSessionId(),
      });
    };

    const handleConnect = () => {
      setMySocketId(socket.id ?? null);
      emitLobbyJoinIfNeeded();
      const target = activeRoomRef.current;
      if (target) {
        socket.emit('join-room', {
          roomCode: target,
          sessionId: getSessionId(),
          name: playerNameRef.current || undefined,
          preferredRole: preferredRoleRef.current || undefined,
        });
      }
    };

    const handleDisconnect = () => {
      setMySocketId(null);
      setIsLive(false);
      setIsConnecting(false);
      setOutgoingChallengeTo(null);
      setIncomingChallenge(null);
      setPlayersOnline({ B: false, W: false });
      if (hasJoinedOnceRef.current) {
        flashNote('Online ချိတ်ဆက်မှု ပြတ်တောက်သွားပါပြီ။');
        pushSystemChat('ချိတ်ဆက်မှု ပြတ်တောက်သွားပါသည်။');
        playAlertCue('leave');
      }
    };

    const handleConnectError = () => {
      setIsLive(false);
      setIsConnecting(false);
      setPlayersOnline({ B: false, W: false });
      setPlayMode('solo');
      flashNote('Server မရပါ။ Offline Solo mode ဖြင့် ဆက်လက်လေ့ကျင့်နိုင်ပါသည်။');
    };

    const handleLobbyJoined = (payload?: { socketId?: string }) => {
      if (payload?.socketId) setMySocketId(payload.socketId);
    };

    const handleLobbyUpdate = (payload?: { players?: LobbyPlayerItem[] }) => {
      if (Array.isArray(payload?.players)) {
        setLobbyPlayers(payload.players);
      }
    };

    const handleChallengeReceived = (payload?: IncomingChallengePayload) => {
      if (!payload?.challengerSocketId) return;
      setIncomingChallenge({
        challengerSocketId: payload.challengerSocketId,
        challengerName: payload.challengerName || 'ကစားသမား',
      });
      playAlertCue('challenge');
      flashNote(`${payload.challengerName || 'ကစားသမား'} က စိန်ခေါ်နေပါသည်။`);
    };

    const handleChallengeCancelled = () => {
      setOutgoingChallengeTo(null);
      setIncomingChallenge(null);
      flashNote('စိန်ခေါ်မှုကို ပယ်ဖျက်လိုက်ပါပြီ။');
    };

    const handleChallengeDeclined = (payload?: { byName?: string }) => {
      setOutgoingChallengeTo(null);
      flashNote(`${payload?.byName || 'ကစားသမား'} က စိန်ခေါ်မှုကို ငြင်းပယ်လိုက်ပါသည်။`);
    };

    const handleChallengeError = (payload?: { reason?: string }) => {
      setOutgoingChallengeTo(null);
      flashNote(payload?.reason || 'စိန်ခေါ်မှု မအောင်မြင်ပါ။');
    };

    const handleChallengeMatched = (payload?: ChallengeMatchedPayload) => {
      setOutgoingChallengeTo(null);
      setIncomingChallenge(null);
      const code = normalizeRoomCode(payload?.roomCode || '');
      if (!code) return;
      preferredRoleRef.current = payload?.preferredRole ?? null;
      setOpponentName(payload?.opponentName || null);
      setPlayMode('online');
      setLobbyOpen(false);
      setRoomInput(code);
      activeRoomRef.current = code;
      setActiveRoomCode(code);
      versionRef.current = 0;
      setChatMessages([]);
      setIsConnecting(true);

      const url = new URL(window.location.href);
      url.searchParams.set('room', code);
      window.history.replaceState({}, '', url.toString());

      flashNote(`${payload?.opponentName || 'ပြိုင်ဘက်'} နဲ့ ချိတ်ဆက်နေပါပြီ...`);
      socket.emit('join-room', {
        roomCode: code,
        sessionId: getSessionId(),
        name: playerNameRef.current || undefined,
        preferredRole: payload?.preferredRole,
      });
    };

    const handleRoomState = (payload: RoomStatePayload) => {
      const hadPrev = hasJoinedOnceRef.current && activeRoomRef.current === payload.roomCode;
      const prevW = prevWatchersRef.current;

      applyRoomState(payload);
      hasJoinedOnceRef.current = true;
      prevWatchersRef.current = payload.watchers;

      if (!hadPrev) {
        const starterText = payload.startingTurn === 'B' ? 'အနက် (B)' : 'အဖြူ (W)';
        pushSystemChat(
          `Room ${payload.roomCode} ချိတ်ဆက်ပြီးပါပြီ (Role: ${payload.yourRole})။ ယခုပွဲ ${starterText} အရင်တက်ပါမည်။`
        );
        if (payload.watchers > 1) {
          flashNote(`တစ်ဖက်ကစားသမား ရှိနေပါပြီ (${payload.watchers} ယောက်)။`);
          playAlertCue('join');
        }
      } else if (payload.watchers > prevW) {
        flashNote(`ကစားသမားအသစ် ဝင်လာပါပြီ (${payload.watchers} ယောက်)။`);
        pushSystemChat('တစ်ဖက်ကစားသမား Room ထဲ ဝင်လာပါသည်။');
        playAlertCue('join');
      } else if (payload.watchers < prevW) {
        flashNote(`တစ်ဖက်ကစားသမား ထွက်သွားပါပြီ (${payload.watchers} ယောက်)။`);
        pushSystemChat('တစ်ဖက်ကစားသမား Room မှ ထွက်သွားပါသည်။');
        playAlertCue('leave');
      }
    };

    const handlePeerJoined = (payload?: PeerPresencePayload) => {
      if (payload?.players) setPlayersOnline(payload.players);
      if (typeof payload?.watchers === 'number') {
        prevWatchersRef.current = payload.watchers;
        setWatchers(payload.watchers);
      }
      const who = payload?.label || payload?.role || 'ကစားသမား';
      flashNote(`${who} Online Room ထဲ ချိတ်ဆက်သွားပါပြီ။`);
      pushSystemChat(`${who} ချိတ်ဆက်ဝင်ရောက်လာပါသည်။`);
      playAlertCue('join');
    };

    const handlePeerLeft = (payload?: PeerPresencePayload) => {
      if (payload?.players) setPlayersOnline(payload.players);
      if (typeof payload?.watchers === 'number') {
        prevWatchersRef.current = payload.watchers;
        setWatchers(payload.watchers);
      }
      const who = payload?.label || payload?.role || 'ကစားသမား';
      flashNote(`${who} Room မှ ထွက်သွားပါပြီ။`);
      pushSystemChat(`${who} Room မှ ထွက်သွားပါသည်။`);
      playAlertCue('leave');
    };

    const handleWatchersUpdate = (payload?: PeerPresencePayload) => {
      if (payload?.players) setPlayersOnline(payload.players);
      if (typeof payload?.watchers !== 'number') return;
      const prev = prevWatchersRef.current;
      prevWatchersRef.current = payload.watchers;
      setWatchers(payload.watchers);
      if (payload.watchers > prev) {
        flashNote(`Online မှာ ချိတ်မိသူ တိုးလာပါပြီ (${payload.watchers} ယောက်)။`);
        pushSystemChat(`Room ထဲ ချိတ်ဆက်သူ ${payload.watchers} ယောက် ရှိပါသည်။`);
        playAlertCue('join');
      } else if (payload.watchers < prev) {
        flashNote(`တစ်ဖက်မှ ထွက်သွားပါပြီ (${payload.watchers} ယောက်)။`);
        pushSystemChat(`Room ထဲ ကျန်ရှိသူ ${payload.watchers} ယောက် ဖြစ်ပါသည်။`);
        playAlertCue('leave');
      }
    };

    const handleOpponentMove = (payload: OpponentMovePayload) => {
      if (payload.roomCode !== activeRoomRef.current) return;
      if (payload.version <= versionRef.current) return;

      versionRef.current = payload.version;
      setBoard(payload.board);
      setTurn(payload.turn);
      setWinner(payload.winner);
      setLastMove(payload.lastMove ?? null);
      if (Array.isArray(payload.history)) {
        setHistory(payload.history);
        setReplayIndex(payload.history.length);
      }
      clearSelection();
      if (payload.lastMove) {
        playMoveSound(payload.lastMove);
        triggerMoveAnimation(payload.lastMove, payload.board);
      }
    };

    const handleMoveRejected = (payload: MoveRejectedPayload) => {
      flashNote(payload?.reason || 'ရွှေ့ကွက် ပယ်ချခံရပါသည်။');
      clearSelection();
      const target = activeRoomRef.current;
      if (target) {
        socket.emit('join-room', {
          roomCode: target,
          sessionId: getSessionId(),
          name: playerNameRef.current || undefined,
          preferredRole: preferredRoleRef.current || undefined,
        });
      }
    };

    const handleChatMessage = (payload: RoomChatPayload) => {
      if (!payload || payload.roomCode !== activeRoomRef.current) return;
      const msg: ChatMessage = {
        id: payload.id,
        senderRole: payload.senderRole,
        senderName: payload.senderName,
        text: payload.text,
        timestamp: payload.timestamp,
      };
      setChatMessages((prev) => {
        if (prev.some((m) => m.id === msg.id)) return prev;
        return [...prev.slice(-99), msg];
      });
      if (!chatOpenRef.current) {
        setUnreadChatCount((c) => c + 1);
      }
    };

    const handleRoomError = (payload?: { reason?: string }) => {
      setIsConnecting(false);
      flashNote(payload?.reason || 'Room ချိတ်ဆက်မှု မအောင်မြင်ပါ။');
    };

    socket.on('connect', handleConnect);
    socket.on('disconnect', handleDisconnect);
    socket.on('connect_error', handleConnectError);
    socket.on('lobby-joined', handleLobbyJoined);
    socket.on('lobby-update', handleLobbyUpdate);
    socket.on('challenge-received', handleChallengeReceived);
    socket.on('challenge-cancelled', handleChallengeCancelled);
    socket.on('challenge-declined', handleChallengeDeclined);
    socket.on('challenge-error', handleChallengeError);
    socket.on('challenge-matched', handleChallengeMatched);
    socket.on('room-state', handleRoomState);
    socket.on('peer-joined', handlePeerJoined);
    socket.on('peer-left', handlePeerLeft);
    socket.on('watchers-update', handleWatchersUpdate);
    socket.on('opponent-move', handleOpponentMove);
    socket.on('move-rejected', handleMoveRejected);
    socket.on('chat-message', handleChatMessage);
    socket.on('room-error', handleRoomError);

    const initialRoom = getInitialRoomFromUrl();
    if (initialRoom) {
      setPlayMode('online');
      setLobbyOpen(false);
      setIsConnecting(true);
      socket.emit('join-room', {
        roomCode: initialRoom,
        sessionId: getSessionId(),
        name: loadSavedPlayerName() || undefined,
      });
    }

    return () => {
      socket.off('connect', handleConnect);
      socket.off('disconnect', handleDisconnect);
      socket.off('connect_error', handleConnectError);
      socket.off('lobby-joined', handleLobbyJoined);
      socket.off('lobby-update', handleLobbyUpdate);
      socket.off('challenge-received', handleChallengeReceived);
      socket.off('challenge-cancelled', handleChallengeCancelled);
      socket.off('challenge-declined', handleChallengeDeclined);
      socket.off('challenge-error', handleChallengeError);
      socket.off('challenge-matched', handleChallengeMatched);
      socket.off('room-state', handleRoomState);
      socket.off('peer-joined', handlePeerJoined);
      socket.off('peer-left', handlePeerLeft);
      socket.off('watchers-update', handleWatchersUpdate);
      socket.off('opponent-move', handleOpponentMove);
      socket.off('move-rejected', handleMoveRejected);
      socket.off('chat-message', handleChatMessage);
      socket.off('room-error', handleRoomError);
      socket.disconnect();
      socketRef.current = null;
    };
  }, [applyRoomState, clearSelection, flashNote, playAlertCue, playMoveSound, triggerMoveAnimation]);

  const joinRoom = useCallback(
    (rawCode?: string, preferredRole?: PlayerColor) => {
      const code = normalizeRoomCode(rawCode ?? roomInput) || generateRoomCode();
      const effectiveName = (playerNameRef.current || loadSavedPlayerName() || 'ကစားသမား').trim();
      if (!playerNameRef.current) {
        setPlayerName(effectiveName);
        setNameInput(effectiveName);
        savePlayerName(effectiveName);
      }

      preferredRoleRef.current = preferredRole ?? null;
      setPlayMode('online');
      setLobbyOpen(false);
      setRoomInput(code);
      activeRoomRef.current = code;
      setActiveRoomCode(code);
      versionRef.current = 0;
      setChatMessages([]);
      setUnreadChatCount(0);
      setIsConnecting(true);

      const url = new URL(window.location.href);
      url.searchParams.set('room', code);
      window.history.replaceState({}, '', url.toString());

      const socket = socketRef.current;
      if (!socket) return;
      if (!socket.connected) {
        socket.connect();
      }
      socket.emit('join-room', {
        roomCode: code,
        sessionId: getSessionId(),
        name: effectiveName,
        preferredRole,
      });
    },
    [roomInput]
  );

  const leaveRoom = useCallback(() => {
    const socket = socketRef.current;
    if (socket?.connected) {
      if (activeRoomRef.current) {
        socket.emit('leave-room', { roomCode: activeRoomRef.current });
      }
      socket.emit('lobby-leave');
    }
    hasJoinedOnceRef.current = false;
    prevWatchersRef.current = 0;
    preferredRoleRef.current = null;
    activeRoomRef.current = null;
    setActiveRoomCode(null);
    setOpponentName(null);
    setSeatNames({ B: null, W: null });
    setPlayersOnline({ B: false, W: false });
    setWatchers(0);
    setIsLive(false);
    setIsConnecting(false);
    setRole('Watch');
    setOutgoingChallengeTo(null);
    setIncomingChallenge(null);
    setChatOpen(false);
    setChatDraft('');
    setChatMessages([]);
    setUnreadChatCount(0);
    setPlayMode('solo');
    clearRoomQueryParam();
    clearSelection();
    flashNote('Offline Solo mode သို့ ပြန်ထွက်လိုက်ပါပြီ။');
  }, [clearSelection, flashNote]);

  const handleSavePlayerName = useCallback(
    (raw?: string) => {
      const clean = (raw ?? nameInput).replace(/\s+/g, ' ').trim().slice(0, 24);
      if (!clean) {
        flashNote('ကျေးဇူးပြု၍ နာမည်ထည့်ပါ။');
        return;
      }
      setPlayerName(clean);
      setNameInput(clean);
      playerNameRef.current = clean;
      savePlayerName(clean);
      setEditingName(false);

      const socket = socketRef.current;
      if (socket) {
        if (!socket.connected) socket.connect();
        socket.emit('lobby-join', { name: clean, sessionId: getSessionId() });
        socket.emit('lobby-set-name', { name: clean });
      }
      flashNote(`နာမည် "${clean}" ကို သိမ်းဆည်းပြီးပါပြီ။`);
    },
    [flashNote, nameInput]
  );

  const handleOpenLobby = useCallback(() => {
    setLobbyOpen(true);
    const socket = socketRef.current;
    const savedName = (playerNameRef.current || loadSavedPlayerName() || '').trim();
    if (socket) {
      if (!socket.connected) socket.connect();
      if (savedName) {
        socket.emit('lobby-join', { name: savedName, sessionId: getSessionId() });
      }
    }
  }, []);

  const handleChallengePlayer = useCallback(
    (targetSocketId: string) => {
      const cleanName = (playerNameRef.current || loadSavedPlayerName() || '').trim();
      if (!cleanName) {
        setEditingName(true);
        flashNote('စိန်ခ
