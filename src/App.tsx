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

export interface ChatMessage {
  id: string;
  senderRole: RoomRole;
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
const QUICK_CHATS = ['မင်္ဂလာပါ', 'ကောင်းလိုက်တာ', 'နောက်တစ်ပွဲ', 'ကျေးဇူးပါ'];
const CHALLENGE_TIMEOUT_SEC = 30;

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
  const [lobbyOpen, setLobbyOpen] = useState<boolean>(() => !getInitialRoomFromUrl());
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

  mutedRef.current = muted;
  activeRoomRef.current = activeRoomCode;
  chatOpenRef.current = chatOpen;
  playerNameRef.current = playerName;
  startingTurnRef.current = startingTurn;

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
      senderRole: 'Watch',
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
      setLastMove(payload.lastMove);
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
      if (payload.version <= versionRef.current) return;
      versionRef.current = payload.version;
      playMoveSound(payload.move);
      triggerMoveAnimation(payload.move, payload.board);
      setBoard(payload.board);
      setTurn(payload.turn);
      setWinner(payload.winner);
      setLastMove(payload.move);
      setHistory((prev) => {
        if (prev.some((m) => m.ply === payload.move.ply)) return prev;
        const next = [...prev, payload.move];
        setReplayIndex(next.length);
        return next;
      });
      clearSelection();
    };

    const handleMoveRejected = (payload: MoveRejectedPayload) => {
      flashNote(payload.reason || 'တရားမဝင်သော အကွက်ရွှေ့မှု ဖြစ်ပါသည်။');
      clearSelection();
    };

    const handleChatMessage = (raw: RoomChatPayload) => {
      const text = (raw.text || '').trim().slice(0, 300);
      if (!text) return;
      const senderRole: RoomRole =
        raw.senderRole === 'B' || raw.senderRole === 'W' ? raw.senderRole : 'Watch';
      const isSys = Boolean(raw.isSystem) || raw.senderRole === 'System';
      const msg: ChatMessage = {
        id: raw.id || `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        senderRole,
        senderName: raw.senderName || (isSys ? 'စနစ်' : undefined),
        text,
        timestamp: raw.timestamp || Date.now(),
        isSystem: isSys,
      };
      setChatMessages((prev) => {
        if (prev.some((m) => m.id === msg.id)) return prev;
        return [...prev.slice(-99), msg];
      });
      if (!chatOpenRef.current && !msg.isSystem) {
        setUnreadChatCount((c) => c + 1);
        flashNote(`စာတိုအသစ် (${raw.senderName || senderRole}): ${text.slice(0, 36)}`);
      }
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
    socket.on('player-joined', handlePeerJoined);
    socket.on('peer-left', handlePeerLeft);
    socket.on('player-left', handlePeerLeft);
    socket.on('watchers-update', handleWatchersUpdate);
    socket.on('opponent-move', handleOpponentMove);
    socket.on('move-rejected', handleMoveRejected);
    socket.on('chat-message', handleChatMessage);

    const initialRoom = getInitialRoomFromUrl();
    if (initialRoom) {
      activeRoomRef.current = initialRoom;
      setActiveRoomCode(initialRoom);
      setRoomInput(initialRoom);
      setPlayMode('online');
      setLobbyOpen(false);
      setIsConnecting(true);
      socket.connect();
    } else if (loadSavedPlayerName()) {
      socket.connect();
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
      socket.off('player-joined', handlePeerJoined);
      socket.off('peer-left', handlePeerLeft);
      socket.off('player-left', handlePeerLeft);
      socket.off('watchers-update', handleWatchersUpdate);
      socket.off('opponent-move', handleOpponentMove);
      socket.off('move-rejected', handleMoveRejected);
      socket.off('chat-message', handleChatMessage);
      socket.disconnect();
      socketRef.current = null;
      if (noteTimerRef.current !== null) {
        window.clearTimeout(noteTimerRef.current);
      }
    };
  }, [
    applyRoomState,
    clearSelection,
    flashNote,
    playAlertCue,
    playMoveSound,
    pushSystemChat,
    triggerMoveAnimation,
  ]);

  const displayedState = useMemo(() => {
    const isViewingHistory = history.length > 0 && replayIndex < history.length;
    if (!isViewingHistory) {
      return { board, turn, winner, lastMove, isViewingHistory: false };
    }
    if (replayIndex <= 0) {
      return {
        board: baseSnapshot.board,
        turn: startingTurn,
        winner: null,
        lastMove: null,
        isViewingHistory: true,
      };
    }
    const rec = history[replayIndex - 1];
    if (!rec || !rec.boardAfter) {
      return { board, turn, winner, lastMove, isViewingHistory: false };
    }
    const nextTurn = opponentOf(rec.player);
    return {
      board: rec.boardAfter,
      turn: nextTurn,
      winner: evaluateWinner(rec.boardAfter, nextTurn),
      lastMove: rec,
      isViewingHistory: true,
    };
  }, [baseSnapshot.board, board, history, lastMove, replayIndex, startingTurn, turn, winner]);

  const legalMoves = useMemo(
    () => getLegalMoves(displayedState.board, displayedState.turn),
    [displayedState.board, displayedState.turn]
  );

  const hasMandatoryCapture = useMemo(() => {
    for (const m of legalMoves) {
      if (Array.isArray(m.captures) && m.captures.length > 0) {
        return true;
      }
    }
    return false;
  }, [legalMoves]);

  const canInteract = useMemo(() => {
    if (displayedState.winner !== null) return false;
    if (isLive) {
      if (studyMode || displayedState.isViewingHistory) return false;
      return role !== 'Watch' && displayedState.turn === role;
    }
    return true;
  }, [
    displayedState.isViewingHistory,
    displayedState.turn,
    displayedState.winner,
    isLive,
    role,
    studyMode,
  ]);

  const canReset = !isLive || role !== 'Watch';

  useEffect(() => {
    if (!isPlayingReplay) return;
    if (history.length === 0 || replayIndex >= history.length) {
      setIsPlayingReplay(false);
      return;
    }
    const id = window.setInterval(() => {
      setReplayIndex((prev) => {
        if (prev >= history.length) {
          setIsPlayingReplay(false);
          return prev;
        }
        const next = prev + 1;
        const rec = history[next - 1];
        if (rec) {
          playMoveSound(rec);
          triggerMoveAnimation(rec, rec.boardAfter);
        }
        return next;
      });
    }, 850);
    return () => window.clearInterval(id);
  }, [history, isPlayingReplay, playMoveSound, replayIndex, triggerMoveAnimation]);

  const commitMove = useCallback(
    (move: DamasMove) => {
      if (isLive) {
        const socket = socketRef.current;
        const code = activeRoomRef.current;
        if (!socket || !socket.connected || !code || role === 'Watch' || turn !== role) {
          flashNote('သင့်အလှည့် မဟုတ်သေးပါ။');
          return;
        }
        const validated = findMatchingLegalMove(board, turn, move.path);
        if (!validated) {
          flashNote('Damas Españolas စည်းမျဉ်းအရ မရွှေ့နိုင်သော အကွက်ဖြစ်ပါသည်။');
          clearSelection();
          return;
        }
        const nextBoard = applyMove(board, validated);
        const nextTurn = opponentOf(turn);
        const nextWinner = evaluateWinner(nextBoard, nextTurn);
        const rec: MoveRecord = {
          ...validated,
          player: turn,
          ply: history.length + 1,
          boardAfter: nextBoard,
        };
        playMoveSound(validated);
        triggerMoveAnimation(validated, nextBoard);
        setBoard(nextBoard);
        setTurn(nextTurn);
        setWinner(nextWinner);
        setLastMove(validated);
        setHistory((prev) => {
          const next = [...prev, rec];
          setReplayIndex(next.length);
          return next;
        });
        clearSelection();
        socket.emit('make-move', {
          roomCode: code,
          from: validated.from,
          to: validated.to,
          path: validated.path,
        });
        return;
      }

      let activeBoard = board;
      let activeTurn = turn;
      let truncatedHistory = history;
      if (displayedState.isViewingHistory) {
        activeBoard = displayedState.board;
        activeTurn = displayedState.turn;
        truncatedHistory = history.slice(0, replayIndex);
      }

      const nextBoard = applyMove(activeBoard, move);
      const nextTurn = opponentOf(activeTurn);
      const nextWinner = evaluateWinner(nextBoard, nextTurn);
      const rec: MoveRecord = {
        ...move,
        player: activeTurn,
        ply: truncatedHistory.length + 1,
        boardAfter: nextBoard,
      };
      playMoveSound(move);
      triggerMoveAnimation(move, nextBoard);
      setBoard(nextBoard);
      setTurn(nextTurn);
      setWinner(nextWinner);
      setLastMove(move);
      const nextHistory = [...truncatedHistory, rec];
      setHistory(nextHistory);
      setReplayIndex(nextHistory.length);
      clearSelection();
    },
    [
      board,
      clearSelection,
      displayedState.board,
      displayedState.isViewingHistory,
      displayedState.turn,
      flashNote,
      history,
      isLive,
      playMoveSound,
      replayIndex,
      role,
      triggerMoveAnimation,
      turn,
    ]
  );

  const handleSquareClick = useCallback(
    (sq: number) => {
      if (!canInteract) {
        if (isLive && role === 'Watch') {
          flashNote('ကြည့်ရှုသူ (Watch) ဖြစ်သည့်အတွက် အကွက်ရွှေ့၍ မရပါ။');
        } else if (isLive && turn !== role) {
          flashNote(
            `${turn === 'W' ? 'အဖြူ (W)' : 'အနက် (B)'} အလှည့် ဖြစ်ပါသည်။ သင့်အလှည့်ကို စောင့်ပါ။`
          );
        }
        return;
      }

      const clickedPiece = displayedState.board[sq];

      if (selectedSquare !== null) {
        if (sq === selectedSquare && pendingPath.length === 0) {
          clearSelection();
          return;
        }

        const prefix = pendingPath.length > 0 ? pendingPath : [selectedSquare];
        const matchingMoves = legalMoves.filter((m) => {
          if (m.path.length < prefix.length) return false;
          for (let i = 0; i < prefix.length; i++) {
            if (m.path[i] !== prefix[i]) return false;
          }
          return true;
        });

        const stepMatches = matchingMoves.filter(
          (m) => m.path.length > prefix.length && m.path[prefix.length] === sq
        );
        if (stepMatches.length > 0) {
          const exactComplete = stepMatches.find((m) => m.path.length === prefix.length + 1);
          const longerPaths = stepMatches.filter((m) => m.path.length > prefix.length + 1);
          if (exactComplete && longerPaths.length === 0) {
            commitMove(exactComplete);
            return;
          }
          setPendingPath([...prefix, sq]);
          return;
        }

        const finalMatches = matchingMoves.filter((m) => m.to === sq);
        if (finalMatches.length === 1) {
          commitMove(finalMatches[0]);
          return;
        }

        if (clickedPiece && pieceOwner(clickedPiece) === displayedState.turn) {
          const hasMoveFromSq = legalMoves.some((m) => m.from === sq);
          if (hasMoveFromSq) {
            setSelectedSquare(sq);
            setPendingPath([]);
            return;
          }
          if (hasMandatoryCapture) {
            flashNote('အတင်းစားရမည့် အလှည့်ဖြစ်ပါသည်။ မီးလင်းနေသော အဖတ်ကို ရွေးပါ။');
          }
        }

        clearSelection();
        return;
      }

      if (clickedPiece && pieceOwner(clickedPiece) === displayedState.turn) {
        const hasMoveFromSq = legalMoves.some((m) => m.from === sq);
        if (hasMoveFromSq) {
          setSelectedSquare(sq);
          setPendingPath([]);
        } else if (hasMandatoryCapture) {
          flashNote('အတင်းစားရမည့် အလှည့်ဖြစ်ပါသည်။ မီးလင်းနေသော အဖတ်ကို ရွေးပါ။');
        }
      }
    },
    [
      canInteract,
      clearSelection,
      commitMove,
      displayedState.board,
      displayedState.turn,
      flashNote,
      hasMandatoryCapture,
      isLive,
      legalMoves,
      pendingPath,
      role,
      selectedSquare,
      turn,
    ]
  );

  const handleEnterLobby = useCallback(() => {
    const cleanName = nameInput.replace(/\s+/g, ' ').trim().slice(0, 24) || 'ကစားသမား';
    setPlayerName(cleanName);
    setNameInput(cleanName);
    setEditingName(false);
    playerNameRef.current = cleanName;
    try {
      localStorage.setItem(PLAYER_NAME_KEY, cleanName);
    } catch {
      // Ignore storage errors
    }

    if (isLive && socketRef.current?.connected) {
      socketRef.current.emit('leave-room');
      activeRoomRef.current = null;
      setActiveRoomCode(null);
      setIsLive(false);
      clearRoomQueryParam();
    }

    setPlayMode('online');
    setLobbyOpen(true);

    const socket = socketRef.current;
    if (!socket) return;
    if (socket.connected) {
      socket.emit('lobby-join', { name: cleanName, sessionId: getSessionId() });
    } else {
      socket.connect();
    }
  }, [isLive, nameInput]);

  const handleSaveEditedName = useCallback(() => {
    const cleanName = nameInput.replace(/\s+/g, ' ').trim().slice(0, 24) || 'ကစားသမား';
    setPlayerName(cleanName);
    setNameInput(cleanName);
    setEditingName(false);
    playerNameRef.current = cleanName;
    try {
      localStorage.setItem(PLAYER_NAME_KEY, cleanName);
    } catch {
      // Ignore storage errors
    }
    const socket = socketRef.current;
    if (socket?.connected) {
      socket.emit('lobby-set-name', { name: cleanName });
      flashNote(`နာမည်ကို "${cleanName}" သို့ ပြောင်းလဲလိုက်ပါပြီ။`);
    }
  }, [flashNote, nameInput]);

  const handleRefreshLobby = useCallback(() => {
    const socket = socketRef.current;
    if (!socket) return;
    if (socket.connected) {
      socket.emit('lobby-join', {
        name: playerNameRef.current || loadSavedPlayerName() || 'ကစားသမား',
        sessionId: getSessionId(),
      });
      flashNote('Online စာရင်းကို ပြန်လည်စစ်ဆေးနေပါသည်။');
    } else {
      socket.connect();
    }
  }, [flashNote]);

  const handleChallengePlayer = useCallback(
    (targetSocketId: string) => {
      const socket = socketRef.current;
      if (!socket?.connected) {
        flashNote('Lobby ထဲ အရင် ချိတ်ဆက်ပါ။');
        return;
      }
      setOutgoingChallengeTo(targetSocketId);
      socket.emit('challenge-player', { targetSocketId });
    },
    [flashNote]
  );

  const handleCancelChallenge = useCallback(() => {
    const targetSocketId = outgoingChallengeTo;
    setOutgoingChallengeTo(null);
    if (targetSocketId && socketRef.current?.connected) {
      socketRef.current.emit('cancel-challenge', { targetSocketId });
    }
  }, [outgoingChallengeTo]);

  const handleRespondChallenge = useCallback(
    (accept: boolean) => {
      const socket = socketRef.current;
      const incoming = incomingChallenge;
      setIncomingChallenge(null);
      if (!socket?.connected || !incoming) return;
      socket.emit('respond-challenge', {
        challengerSocketId: incoming.challengerSocketId,
        accept,
      });
    },
    [incomingChallenge]
  );

  const connectToRoomCode = useCallback((code: string) => {
    preferredRoleRef.current = null;
    setPlayMode('online');
    setLobbyOpen(false);
    setRoomInput(code);
    activeRoomRef.current = code;
    setActiveRoomCode(code);
    versionRef.current = 0;

    const url = new URL(window.location.href);
    url.searchParams.set('room', code);
    window.history.replaceState({}, '', url.toString());

    const socket = socketRef.current;
    if (!socket) return;

    setIsConnecting(true);
    if (socket.connected) {
      socket.emit('join-room', {
        roomCode: code,
        sessionId: getSessionId(),
        name: playerNameRef.current || undefined,
      });
    } else {
      socket.connect();
    }
  }, []);

  const handleSwitchToSolo = useCallback(() => {
    preferredRoleRef.current = null;
    setOpponentName(null);
    setPlayMode('solo');
    setLobbyOpen(false);
    setOutgoingChallengeTo(null);
    setIncomingChallenge(null);
    setIsConnecting(false);
    setIsPlayingReplay(false);
    hasJoinedOnceRef.current = false;
    activeRoomRef.current = null;
    setPlayersOnline({ B: false, W: false });
    clearRoomQueryParam();
    if (socketRef.current?.connected) {
      socketRef.current.emit('leave-room');
      socketRef.current.disconnect();
    }
    setIsLive(false);
    flashNote('Offline Solo mode သို့ ပြောင်းလိုက်ပါပြီ။');
  }, [flashNote]);

  const handleJoinRoom = useCallback(() => {
    const code =
      roomInput.trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '') || generateRoomCode();
    connectToRoomCode(code);
  }, [connectToRoomCode, roomInput]);

  const handleCopyLink = useCallback(async () => {
    const code = activeRoomCode || normalizeRoomCode(roomInput) || generateRoomCode();
    if (!roomInput) setRoomInput(code);

    const url = new URL(window.location.href);
    url.searchParams.set('room', code);
    const link = url.toString();

    const result = await shareRoom(code, link);
    if (result === 'shared') {
      flashNote(`Room ${code} ကို မျှဝေပြီးပါပြီ။`);
    } else if (result === 'copied') {
      setCopiedLink(true);
      window.setTimeout(() => setCopiedLink(false), 1800);
    }
  }, [activeRoomCode, flashNote, roomInput]);

  const handlePasteRoomCode = useCallback(async () => {
    try {
      const text = (await navigator.clipboard.readText()).trim();
      const match = text.match(/[?&]room=([A-Za-z0-9_-]+)/i);
      const code = normalizeRoomCode(match ? match[1] : text);
      if (!code) {
        flashNote('Clipboard ထဲတွင် မှန်ကန်သော Room Code မရှိပါ။');
        return;
      }
      setRoomInput(code);
      flashNote(`Room ${code} ကို ထည့်ပြီးပါပြီ။`);
    } catch {
      flashNote('Clipboard ခွင့်ပြုချက် မရပါ။');
    }
  }, [flashNote]);

  const handleSelectRecentRoom = useCallback(
    (code: string) => {
      const clean = normalizeRoomCode(code);
      if (!clean) return;
      connectToRoomCode(clean);
    },
    [connectToRoomCode]
  );

  const handleReset = useCallback(() => {
    if (isLive) {
      if (role === 'Watch') {
        flashNote('ကြည့်ရှုသူ (Watch) များ ပွဲပြန်စ၍ မရပါ။');
        return;
      }
      const socket = socketRef.current;
      const code = activeRoomRef.current;
      if (socket?.connected && code) {
        socket.emit('reset-room', { roomCode: code });
      }
      return;
    }

    const nextStarter: PlayerColor = startingTurnRef.current === 'W' ? 'B' : 'W';
    const fresh = createInitialSnapshot();
    setStartingTurn(nextStarter);
    startingTurnRef.current = nextStarter;
    setBaseSnapshot({ ...fresh, turn: nextStarter });
    setBoard(cloneBoard(fresh.board));
    setTurn(nextStarter);
    setWinner(null);
    setLastMove(null);
    setHistory([]);
    setReplayIndex(0);
    setIsPlayingReplay(false);
    setStudyMode(false);
    setActiveAnimation(null);
    clearSelection();
    flashNote(
      `ပွဲအသစ် ပြန်စပါပြီ — ယခုပွဲ ${nextStarter === 'W' ? 'အဖြူ (W)' : 'အနက် (B)'} အရင်တက်ပါမည်။`
    );
  }, [clearSelection, flashNote, isLive, role]);

  const handleRematch = useCallback(() => {
    if (!isLive) {
      handleReset();
      return;
    }
    const socket = socketRef.current;
    if (socket?.connected) {
      socket.emit('rematch');
      flashNote('Rematch တောင်းဆိုပြီးပါပြီ (အရောင်လဲပြီး အလှည့်ကျ စတက်ပါမည်)။');
    }
  }, [flashNote, handleReset, isLive]);

  const handleSendChat = useCallback(
    (rawText: string) => {
      const text = rawText.trim().slice(0, 300);
      if (!text) return;
      const socket = socketRef.current;
      const code = activeRoomRef.current;
      if (!socket?.connected || !code) {
        flashNote('Live room ထဲ ချိတ်ဆက်ပြီးမှ စာတိုပို့လို့ရပါမည်။');
        return;
      }
      const msgId = `local-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      socket.emit('chat-message', {
        roomCode: code,
        id: msgId,
        senderRole: role,
        senderName: playerNameRef.current || role,
        text,
        timestamp: Date.now(),
      });
    },
    [flashNote, role]
  );

  const handleToggleChat = useCallback(() => {
    setChatOpen((prev) => {
      const next = !prev;
      if (next) setUnreadChatCount(0);
      return next;
    });
  }, []);

  const handleOpenChat = useCallback(() => {
    setChatOpen(true);
    setUnreadChatCount(0);
  }, []);

  const handleCloseChat = useCallback(() => {
    setChatOpen(false);
  }, []);

  const handleToggleStudyMode = useCallback(() => {
    setIsPlayingReplay(false);
    setStudyMode((prev) => {
      const next = !prev;
      if (next && history.length > 0 && replayIndex >= history.length) {
        setReplayIndex(history.length);
      }
      return next;
    });
  }, [history.length, replayIndex]);

  const handleSelectReplayIndex = useCallback(
    (idx: number) => {
      setIsPlayingReplay(false);
      setReplayIndex(idx);
      clearSelection();
    },
    [clearSelection]
  );

  const handleTogglePlayReplay = useCallback(() => {
    if (history.length === 0) return;
    setIsPlayingReplay((prev) => {
      if (!prev && replayIndex >= history.length) {
        setReplayIndex(0);
      }
      return !prev;
    });
  }, [history.length, replayIndex]);

  const idleCount = lobbyPlayers.filter((p) => p.status === 'idle').length;
  const playingCount = lobbyPlayers.filter((p) => p.status === 'playing').length;
  const isLobbyFocus = lobbyOpen && !isLive;

  return (
    <div lang="my" className="app-shell damas-safe-shell mm-unicode min-h-dvh w-full">
      <header className="app-header mx-auto mb-3 flex w-full max-w-[1040px] flex-wrap items-center justify-between gap-2.5 rounded-xl border border-[#d9a758]/25 bg-[#2a1a10]/85 px-3.5 py-2.5 shadow-lg backdrop-blur-sm">
        <div className="flex flex-wrap items-center gap-2">
          <h1 className="font-display text-lg font-bold tracking-tight text-[#f8eedf] sm:text-xl">
            Damas Españolas
          </h1>
          <span
            className={`inline-block h-2.5 w-2.5 rounded-full ${
              isLive
                ? 'bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.75)]'
                : isConnecting
                  ? 'bg-amber-400 animate-pulse'
                  : 'bg-[#8d7660]'
            }`}
            title={isLive ? 'ချိတ်ဆက်ထားသည်' : isConnecting ? 'ချိတ်ဆက်နေသည်' : 'Offline'}
          />
          {playerName && (
            <button
              type="button"
              onClick={() => {
                setNameInput(playerName);
                setEditingName(true);
                setLobbyOpen(true);
              }}
              className="brass-pill rounded-full px-2.5 py-0.5 text-xs font-medium transition-colors hover:bg-[#d9a758]/20 cursor-pointer"
            >
              {playerName} (ပြင်ရန်)
            </button>
          )}
          {!isLobbyFocus && (
            <span className="rounded-full border border-[#d9a758]/20 bg-[#3a2518] px-2.5 py-0.5 text-[11px] font-medium text-[#e4d2b8]">
              စတက်: {startingTurn === 'W' ? 'အဖြူ (W)' : 'အနက် (B)'}
            </span>
          )}
          {opponentName && isLive && (
            <span className="rounded-full border border-[#d9a758]/20 bg-[#332116] px-2.5 py-0.5 text-[11px] font-medium text-[#f3dfb8]">
              ပြိုင်ဘက်: {opponentName}
            </span>
          )}
          {activeGolpeLabel && (
            <span className="rounded-full border border-[#d9a758]/20 bg-[#332116] px-2.5 py-0.5 text-[11px] font-medium text-[#f3dfb8]">
              {activeGolpeLabel}
            </span>
          )}
        </div>

        <div className="flex items-center gap-1.5 rounded-lg border border-[#d9a758]/20 bg-[#1e130c] p-1 text-xs">
          <button
            type="button"
            onClick={handleSwitchToSolo}
            className={`rounded-md px-3 py-1.5 font-semibold transition-all cursor-pointer ${
              playMode === 'solo' && !isLive && !lobbyOpen
                ? 'bg-[#d9a758] text-[#24170f] shadow-sm'
                : 'text-[#cbb9a2] hover:text-[#f5ece0]'
            }`}
          >
            Solo
          </button>
          <button
            type="button"
            onClick={handleEnterLobby}
            className={`rounded-md px-3 py-1.5 font-semibold transition-all cursor-pointer ${
              lobbyOpen || isLive
                ? 'bg-[#d9a758] text-[#24170f] shadow-sm'
                : 'text-[#cbb9a2] hover:text-[#f5ece0]'
            }`}
          >
            Lobby ({lobbyPlayers.length})
          </button>
        </div>
      </header>

      {statusNote && (
        <div
          className="mx-auto mb-3 w-full max-w-[1040px] rounded-lg border border-[#d9a758]/35 border-l-4 border-l-amber-400 bg-[#362317] px-3.5 py-2 text-xs font-medium text-[#f6e8cf] shadow-md sm:text-sm"
          role="status"
        >
          {statusNote}
        </div>
      )}

      {incomingChallenge && (
        <div className="mx-auto mb-3 flex w-full max-w-[1040px] flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-400/50 bg-gradient-to-r from-[#4a2e14] to-[#342010] px-4 py-3 text-sm text-[#fff3dd] shadow-[0_0_24px_rgba(245,158,11,0.22)]">
          <div className="flex items-center gap-2.5">
            <span className="inline-flex h-2.5 w-2.5 animate-ping rounded-full bg-amber-400" />
            <span>
              <strong className="text-amber-300">{incomingChallenge.challengerName}</strong> က
              သင့်ကို စိန်ခေါ်နေပါသည်။
            </span>
            {challengeSecondsLeft > 0 && (
              <span className="rounded-full border border-amber-400/40 bg-[#24150a] px-2 py-0.5 font-mono text-xs tabular-nums text-amber-300">
                {challengeSecondsLeft}s
              </span>
            )}
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => handleRespondChallenge(true)}
              className="h-9 rounded-lg bg-emerald-600 px-4 text-xs font-semibold text-white transition-transform hover:bg-emerald-500 active:scale-[0.98] cursor-pointer"
            >
              လက်ခံမယ်
            </button>
            <button
              type="button"
              onClick={() => handleRespondChallenge(false)}
              className="h-9 rounded-lg bg-rose-700/90 px-4 text-xs font-semibold text-white transition-transform hover:bg-rose-600 active:scale-[0.98] cursor-pointer"
            >
              ငြင်းမယ်
            </button>
          </div>
        </div>
      )}

      {displayedState.winner !== null && isLive && (
        <div className="teak-panel mx-auto mb-3 flex w-full max-w-[1040px] flex-wrap items-center justify-between gap-3 rounded-xl px-4 py-3.5 text-sm text-[#f7ecd9]">
          <div>
            <p className="text-xs font-medium uppercase tracking-wider text-amber-300">
              ပွဲပြီးဆုံးပါပြီ
            </p>
            <p className="mt-0.5 text-base font-semibold">
              {displayedState.winner === 'DRAW'
                ? 'သရေပွဲ (Draw)'
                : displayedState.winner === 'W'
                  ? `အဖြူ (W) ${seatNames.W ? `· ${seatNames.W}` : ''} အနိုင်ရသည်`
                  : `အနက် (B) ${seatNames.B ? `· ${seatNames.B}` : ''} အနိုင်ရသည်`}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={handleRematch}
              className="h-10 rounded-lg bg-emerald-600 px-4 text-xs font-semibold text-white transition-transform hover:bg-emerald-500 active:scale-[0.98] cursor-pointer"
            >
              Rematch (အရောင်လဲပြီး ထပ်ကစားမယ်)
            </button>
            <button
              type="button"
              onClick={handleEnterLobby}
              className="h-10 rounded-lg border border-[#d9a758]/40 bg-[#2b1c12] px-4 text-xs font-semibold text-[#f3dfb8] transition-colors hover:bg-[#3b271a] cursor-pointer"
            >
              Lobby သို့ ပြန်သွားမယ်
            </button>
          </div>
        </div>
      )}

      {isLobbyFocus ? (
        <section className="teak-panel mx-auto mt-2 w-full max-w-[680px] rounded-2xl p-4 sm:p-6">
          <div className="mb-4 flex flex-wrap items-center justify-between gap-2.5 border-b border-[#d9a758]/20 pb-3.5">
            <div>
              <h2 className="font-display text-lg font-bold text-[#f8eedf] sm:text-xl">
                Online Lounge
              </h2>
              <p className="mt-0.5 text-xs text-[#cbb9a2]">
                Code မလိုဘဲ လိုင်းပေါ်ရှိ ကစားသမားကို တိုက်ရိုက် စိန်ခေါ်နိုင်ပါသည်။
              </p>
            </div>
            <div className="flex items-center gap-2 text-xs">
              <span className="brass-pill rounded-full px-2.5 py-1 font-medium">
                အားနေသူ: {idleCount}
              </span>
              <span className="rounded-full border border-[#d9a758]/20 bg-[#24160e] px-2.5 py-1 text-[#cbb9a2]">
                ကစားနေသူ: {playingCount}
              </span>
              <button
                type="button"
                onClick={handleRefreshLobby}
                className="rounded-lg border border-[#d9a758]/30 bg-[#3a2518] px-2.5 py-1 font-medium text-[#f3dfb8] transition-colors hover:bg-[#493020] cursor-pointer"
              >
                Refresh
              </button>
            </div>
          </div>

          <div className="mb-4 flex flex-col gap-2 sm:flex-row">
            <input
              type="text"
              value={nameInput}
              onChange={(e) => setNameInput(e.target.value)}
              placeholder="သင့်နာမည် ထည့်ပါ (ဥပမာ ကိုဇော်)"
              className="h-11 min-w-0 flex-1 rounded-xl border border-[#d9a758]/30 bg-[#1b110b] px-3.5 text-sm text-[#f8eedf] placeholder:text-[#8f7962] focus:border-amber-400 focus:outline-none focus:ring-2 focus:ring-amber-400/20"
            />
            {editingName ? (
              <button
                type="button"
                onClick={handleSaveEditedName}
                className="h-11 shrink-0 rounded-xl bg-emerald-600 px-5 text-sm font-semibold text-white transition-transform hover:bg-emerald-500 active:scale-[0.98] cursor-pointer"
              >
                နာမည်သိမ်းမယ်
              </button>
            ) : (
              <button
                type="button"
                onClick={handleEnterLobby}
                className="h-11 shrink-0 rounded-xl bg-gradient-to-b from-amber-500 to-amber-600 px-5 text-sm font-semibold text-[#23150b] shadow-md transition-transform hover:from-amber-400 hover:to-amber-500 active:scale-[0.98] cursor-pointer"
              >
                Lobby ဝင်မယ်
              </button>
            )}
          </div>

          <div className="space-y-2.5">
            {lobbyPlayers.filter((p) => p.socketId !== mySocketId).length === 0 ? (
              <div className="rounded-xl border border-dashed border-[#d9a758]/25 bg-[#1e130c]/70 px-4 py-8 text-center">
                <p className="text-sm font-medium text-[#e8d8c2]">
                  လိုင်းပေါ်မှာ အခြားသူ မရှိသေးပါ။
                </p>
                <p className="mt-1 text-xs text-[#b59f87]">
                  မိတ်ဆွေကို App ထဲ ဝင်ခိုင်းပြီး နာမည်ထည့်ခိုင်းပါ။
                </p>
              </div>
            ) : (
              lobbyPlayers
                .filter((p) => p.socketId !== mySocketId)
                .map((p) => (
                  <div
                    key={p.socketId}
                    className="flex flex-col gap-2.5 rounded-xl border border-[#d9a758]/20 bg-[#23160e]/90 px-3.5 py-3 text-sm transition-colors hover:border-[#d9a758]/40 sm:flex-row sm:items-center sm:justify-between"
                  >
                    <div className="flex min-w-0 items-center gap-3">
                      <span
                        className={`h-2.5 w-2.5 shrink-0 rounded-full ${
                          p.status === 'idle'
                            ? 'bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.65)]'
                            : 'bg-amber-400'
                        }`}
                        aria-hidden="true"
                      />
                      <div className="min-w-0 flex-1">
                        <div className="truncate font-semibold text-[#f8eedf]">{p.name}</div>
                        <div className="truncate text-xs text-[#cbb9a2]">
                          {p.status === 'idle'
                            ? 'အားနေသည်'
                            : `ကစားနေသည်${p.roomCode ? ` · ${p.roomCode}` : ''}`}
                        </div>
                      </div>
                    </div>

                    <div className="flex shrink-0 flex-wrap items-center justify-end gap-2">
                      {p.status === 'idle' ? (
                        outgoingChallengeTo === p.socketId ? (
                          <>
                            <span className="font-mono text-xs font-medium tabular-nums text-amber-300">
                              စောင့်နေသည် ({challengeSecondsLeft}s)
                            </span>
                            <button
                              type="button"
                              onClick={handleCancelChallenge}
                              className="inline-flex h-9 shrink-0 items-center justify-center whitespace-nowrap rounded-lg bg-rose-700/90 px-3.5 text-xs font-semibold text-white transition-transform hover:bg-rose-600 active:scale-[0.98] cursor-pointer"
                            >
                              ပယ်ဖျက်မယ်
                            </button>
                          </>
                        ) : (
                          <button
                            type="button"
                            onClick={() => handleChallengePlayer(p.socketId)}
                            className="inline-flex h-9 shrink-0 items-center justify-center whitespace-nowrap rounded-lg bg-[#d96b27] px-4 text-xs font-semibold text-white transition-transform hover:bg-[#ea7a32] active:scale-[0.98] cursor-pointer"
                          >
                            စိန်ခေါ်မယ်
                          </button>
                        )
                      ) : (
                        p.roomCode && (
                          <button
                            type="button"
                            onClick={() => connectToRoomCode(p.roomCode!)}
                            className="inline-flex h-9 shrink-0 items-center justify-center whitespace-nowrap rounded-lg border border-[#d9a758]/40 bg-[#332116] px-4 text-xs font-semibold text-[#f3dfb8] transition-colors hover:bg-[#422c1e] cursor-pointer"
                          >
                            ကြည့်မယ်
                          </button>
                        )
                      )}
                    </div>
                  </div>
                ))
            )}
          </div>
        </section>
      ) : (
        <div className="mx-auto w-full max-w-[1040px]">
          <RoomBar
            roomInput={roomInput}
            onRoomInputChange={setRoomInput}
            onJoinRoom={handleJoinRoom}
            onLeaveRoom={handleSwitchToSolo}
            onOpenLobby={handleEnterLobby}
            onCopyLink={handleCopyLink}
            onPasteRoomCode={handlePasteRoomCode}
            onSelectRecentRoom={handleSelectRecentRoom}
            recentRooms={recentRooms}
            copiedLink={copiedLink}
            isLive={isLive}
            isConnecting={isConnecting}
            role={role}
            turn={displayedState.turn}
            watchers={watchers}
            activeRoomCode={activeRoomCode}
            unreadChatCount={unreadChatCount}
            onToggleChat={handleToggleChat}
            whiteOnline={playersOnline.W}
            blackOnline={playersOnline.B}
            whiteName={seatNames.W}
            blackName={seatNames.B}
          />

          {isLive && (
            <div className="teak-panel mt-2.5 flex flex-col gap-2.5 rounded-xl px-3.5 py-2.5 sm:flex-row sm:items-center sm:justify-between">
              <div className="flex items-center gap-2">
                <div
                  className={`flex min-w-0 flex-1 items-center gap-2 rounded-lg border px-2.5 py-1.5 text-xs transition-all sm:flex-initial ${
                    displayedState.turn === 'B' && displayedState.winner === null
                      ? 'border-amber-400/70 bg-[#3f2919] ring-1 ring-amber-400/40'
                      : 'border-[#d9a758]/15 bg-[#1e130c]/70 opacity-80'
                  }`}
                >
                  <span className="h-3 w-3 shrink-0 rounded-full border border-[#d9a758]/50 bg-[#1c120b]" />
                  <span className="truncate font-semibold text-[#f8eedf]">
                    {seatNames.B || (playersOnline.B ? 'အနက် (B)' : 'စောင့်နေ...')}
                  </span>
                </div>

                <span className="font-display text-xs font-bold text-amber-400/80">VS</span>

                <div
                  className={`flex min-w-0 flex-1 items-center gap-2 rounded-lg border px-2.5 py-1.5 text-xs transition-all sm:flex-initial ${
                    displayedState.turn === 'W' && displayedState.winner === null
                      ? 'border-amber-400/70 bg-[#3f2919] ring-1 ring-amber-400/40'
                      : 'border-[#d9a758]/15 bg-[#1e130c]/70 opacity-80'
                  }`}
                >
                  <span className="h-3 w-3 shrink-0 rounded-full border border-[#b59e7d] bg-[#f5ecdc]" />
                  <span className="truncate font-semibold text-[#f8eedf]">
                    {seatNames.W || (playersOnline.W ? 'အဖြူ (W)' : 'စောင့်နေ...')}
                  </span>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                {QUICK_CHATS.map((phrase) => (
                  <button
                    key={phrase}
                    type="button"
                    onClick={() => handleSendChat(phrase)}
                    className="rounded-md border border-[#d9a758]/25 bg-[#24160e] px-2 py-1 text-[11px] font-medium text-[#e9d7bc] transition-colors hover:border-amber-400/50 hover:bg-[#332014] cursor-pointer"
                  >
                    {phrase}
                  </button>
                ))}
              </div>
            </div>
          )}

          <main className="mt-2.5 grid grid-cols-1 gap-3 lg:grid-cols-[minmax(0,1fr)_320px]">
            <Board
              board={displayedState.board}
              flipped={flipped}
              canInteract={canInteract}
              selectedSquare={selectedSquare}
              pendingPath={pendingPath}
              legalMoves={legalMoves}
              lastMove={displayedState.lastMove}
              hasMandatoryCapture={hasMandatoryCapture}
              activeAnimation={activeAnimation}
              onAnimationEnd={handleAnimationEnd}
              onSquareClick={handleSquareClick}
            />

            <SidePanel
              board={displayedState.board}
              turn={displayedState.turn}
              winner={displayedState.winner}
              hasMandatoryCapture={hasMandatoryCapture}
              history={history}
              replayIndex={replayIndex}
              isPlayingReplay={isPlayingReplay}
              studyMode={studyMode}
              flipped={flipped}
              muted={muted}
              isLive={isLive}
              canReset={canReset}
              chatOpen={chatOpen}
              chatMessages={chatMessages}
              unreadChatCount={unreadChatCount}
              role={role}
              onToggleFlip={() => setFlipped((f) => !f)}
              onToggleMute={() => setMuted((m) => !m)}
              onReset={handleReset}
              onToggleStudyMode={handleToggleStudyMode}
              onSelectReplayIndex={handleSelectReplayIndex}
              onTogglePlayReplay={handleTogglePlayReplay}
              onOpenChat={handleOpenChat}
              onCloseChat={handleCloseChat}
              onSendChat={handleSendChat}
              statusNote={statusNote}
            />
          </main>
        </div>
      )}
    </div>
  );
}
