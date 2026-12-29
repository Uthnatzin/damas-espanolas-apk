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
  type MoveRejectedPayload,
  type OpponentMovePayload,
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

interface PeerEventPayload {
  roomCode?: string;
  role?: RoomRole;
  players?: { B: boolean; W: boolean };
  watchers?: number;
  label?: string;
}

interface LobbyPlayerItem {
  socketId: string;
  name: string;
  status: 'idle' | 'playing';
  roomCode: string | null;
}

interface IncomingChallenge {
  challengerSocketId: string;
  challengerName: string;
}

const SOLO_SAVE_KEY = 'damas_solo_practice_v1';
const PLAYER_NAME_KEY = 'damas_player_name_v1';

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

export default function App() {
  const [flipped, setFlipped] = useState(false);
  const [muted, setMuted] = useState(false);
  const [playMode, setPlayMode] = useState<'solo' | 'online'>(() =>
    getInitialRoomFromUrl() ? 'online' : 'solo'
  );

  const [baseSnapshot, setBaseSnapshot] = useState(() => createInitialSnapshot());
  const [board, setBoard] = useState<BoardMap>(() => baseSnapshot.board);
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
  const [activeGolpeLabel, setActiveGolpeLabel] = useState<string | null>(null);

  const [playerName, setPlayerName] = useState<string>(() => loadSavedPlayerName());
  const [nameInput, setNameInput] = useState<string>(() => loadSavedPlayerName());
  const [lobbyOpen, setLobbyOpen] = useState<boolean>(() => !getInitialRoomFromUrl());
  const [lobbyPlayers, setLobbyPlayers] = useState<LobbyPlayerItem[]>([]);
  const [mySocketId, setMySocketId] = useState<string | null>(null);
  const [outgoingChallengeTo, setOutgoingChallengeTo] = useState<string | null>(null);
  const [incomingChallenge, setIncomingChallenge] = useState<IncomingChallenge | null>(null);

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
  const playerNameRef = useRef(playerName);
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

  const playConnectionChime = useCallback((kind: 'join' | 'leave') => {
    if (mutedRef.current || typeof window === 'undefined') return;
    try {
      const win = window as unknown as { webkitAudioContext?: typeof AudioContext };
      const AudioCtx = window.AudioContext || win.webkitAudioContext;
      if (!AudioCtx) return;
      const ctx = new AudioCtx();
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      const now = ctx.currentTime;
      if (kind === 'join') {
        osc.frequency.setValueAtTime(587.33, now);
        osc.frequency.setValueAtTime(880, now + 0.09);
      } else {
        osc.frequency.setValueAtTime(523.25, now);
        osc.frequency.setValueAtTime(392, now + 0.09);
      }
      gain.gain.setValueAtTime(0.001, now);
      gain.gain.exponentialRampToValueAtTime(0.08, now + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.24);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now);
      osc.stop(now + 0.25);
      window.setTimeout(() => void ctx.close(), 350);
    } catch {
      // Ignore autoplay / audio context errors
    }
  }, []);

  const pushSystemChat = useCallback((text: string) => {
    const msg: ChatMessage = {
      id: `sys-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      senderRole: 'Watch',
      text: `[System] ${text}`,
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
    if (getInitialRoomFromUrl()) return;
    try {
      const raw = localStorage.getItem(SOLO_SAVE_KEY);
      if (!raw) return;
      const saved = JSON.parse(raw) as {
        board?: BoardMap;
        turn?: PlayerColor;
        winner?: PlayerColor | 'DRAW' | null;
        history?: MoveRecord[];
        activeGolpeLabel?: string | null;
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
        setBoard(saved.board);
        setTurn(saved.turn === 'B' ? 'B' : 'W');
        setWinner(saved.winner ?? null);
        setHistory(safeHistory);
        setReplayIndex(safeHistory.length);
        setActiveGolpeLabel(saved.activeGolpeLabel ?? null);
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
          winner,
          history,
          activeGolpeLabel,
        })
      );
    } catch {
      // Ignore storage quota errors
    }
  }, [activeGolpeLabel, board, history, isLive, playMode, turn, winner]);

  const applyRoomState = useCallback(
    (payload: RoomStatePayload) => {
      versionRef.current = payload.version;
      setPlayMode('online');
      setLobbyOpen(false);
      setOutgoingChallengeTo(null);
      setIncomingChallenge(null);
      setActiveRoomCode(payload.roomCode);
      setRecentRooms(saveRecentRoom(payload.roomCode));
      setIsLive(true);
      setIsConnecting(false);
      setRole(payload.yourRole);
      setPlayersOnline(payload.players ?? { B: false, W: false });
      setWatchers(payload.watchers);
      setBaseSnapshot(createInitialSnapshot());
      setBoard(payload.board);
      setTurn(payload.turn);
      setWinner(payload.winner);
      setLastMove(payload.lastMove);
      setHistory(Array.isArray(payload.history) ? payload.history : []);
      setReplayIndex(Array.isArray(payload.history) ? payload.history.length : 0);
      setIsPlayingReplay(false);
      setStudyMode(false);
      setActiveGolpeLabel(null);
      setActiveAnimation(null);
      setChatMessages([]);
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
        playConnectionChime('leave');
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

    const handleChallengeReceived = (payload?: IncomingChallenge) => {
      if (!payload?.challengerSocketId) return;
      setIncomingChallenge({
        challengerSocketId: payload.challengerSocketId,
        challengerName: payload.challengerName || 'Player',
      });
      flashNote(`${payload.challengerName || 'Player'} က စိန်ခေါ်နေပါသည်။`);
    };

    const handleChallengeDeclined = (payload?: { byName?: string }) => {
      setOutgoingChallengeTo(null);
      flashNote(`${payload?.byName || 'Player'} က စိန်ခေါ်မှုကို ငြင်းပယ်လိုက်ပါသည်။`);
    };

    const handleChallengeError = (payload?: { reason?: string }) => {
      setOutgoingChallengeTo(null);
      flashNote(payload?.reason || 'စိန်ခေါ်မှု မအောင်မြင်ပါ။');
    };

    const handleChallengeMatched = (payload?: {
      roomCode?: string;
      opponentName?: string;
    }) => {
      setOutgoingChallengeTo(null);
      setIncomingChallenge(null);
      const code = normalizeRoomCode(payload?.roomCode || '');
      if (!code) return;
      setPlayMode('online');
      setLobbyOpen(false);
      setRoomInput(code);
      activeRoomRef.current = code;
      setActiveRoomCode(code);
      versionRef.current = 0;
      setIsConnecting(true);

      const url = new URL(window.location.href);
      url.searchParams.set('room', code);
      window.history.replaceState({}, '', url.toString());

      flashNote(`${payload?.opponentName || 'Opponent'} နဲ့ ချိတ်ဆက်နေပါပြီ...`);
      socket.emit('join-room', {
        roomCode: code,
        sessionId: getSessionId(),
        name: playerNameRef.current || undefined,
      });
    };

    const handleRoomState = (payload: RoomStatePayload) => {
      const hadPrev = hasJoinedOnceRef.current && activeRoomRef.current === payload.roomCode;
      const prevW = prevWatchersRef.current;

      applyRoomState(payload);
      hasJoinedOnceRef.current = true;
      prevWatchersRef.current = payload.watchers;

      if (!hadPrev) {
        pushSystemChat(`Room ${payload.roomCode} ချိတ်ဆက်ပြီးပါပြီ (Role: ${payload.yourRole})။`);
        if (payload.watchers > 1) {
          flashNote(`တစ်ဖက်ကစားသမား ရှိနေပါပြီ (${payload.watchers} ယောက်)။`);
          playConnectionChime('join');
        }
      } else if (payload.watchers > prevW) {
        flashNote(`ကစားသမားအသစ် ဝင်လာပါပြီ (${payload.watchers} ယောက်)။`);
        pushSystemChat('တစ်ဖက်ကစားသမား Room ထဲ ဝင်လာပါသည်။');
        playConnectionChime('join');
      } else if (payload.watchers < prevW) {
        flashNote(`တစ်ဖက်ကစားသမား ထွက်သွားပါပြီ (${payload.watchers} ယောက်)။`);
        pushSystemChat('တစ်ဖက်ကစားသမား Room မှ ထွက်သွားပါသည်။');
        playConnectionChime('leave');
      }
    };

    const handlePeerJoined = (payload?: PeerEventPayload) => {
      if (payload?.players) setPlayersOnline(payload.players);
      if (typeof payload?.watchers === 'number') {
        prevWatchersRef.current = payload.watchers;
        setWatchers(payload.watchers);
      }
      const who = payload?.label || payload?.role || 'ကစားသမား';
      flashNote(`${who} Online Room ထဲ ချိတ်ဆက်သွားပါပြီ။`);
      pushSystemChat(`${who} ချိတ်ဆက်ဝင်ရောက်လာပါသည်။`);
      playConnectionChime('join');
    };

    const handlePeerLeft = (payload?: PeerEventPayload) => {
      if (payload?.players) setPlayersOnline(payload.players);
      if (typeof payload?.watchers === 'number') {
        prevWatchersRef.current = payload.watchers;
        setWatchers(payload.watchers);
      }
      const who = payload?.label || payload?.role || 'ကစားသမား';
      flashNote(`${who} Room မှ ထွက်သွားပါပြီ။`);
      pushSystemChat(`${who} Room မှ ထွက်သွားပါသည်။`);
      playConnectionChime('leave');
    };

    const handleWatchersUpdate = (payload?: PeerEventPayload) => {
      if (payload?.players) setPlayersOnline(payload.players);
      if (typeof payload?.watchers !== 'number') return;
      const prev = prevWatchersRef.current;
      prevWatchersRef.current = payload.watchers;
      setWatchers(payload.watchers);
      if (payload.watchers > prev) {
        flashNote(`Online မှာ ချိတ်မိသူ တိုးလာပါပြီ (${payload.watchers} ယောက်)။`);
        pushSystemChat(`Room ထဲ ချိတ်ဆက်သူ ${payload.watchers} ယောက် ရှိပါသည်။`);
        playConnectionChime('join');
      } else if (payload.watchers < prev) {
        flashNote(`တစ်ဖက်မှ ထွက်သွားပါပြီ (${payload.watchers} ယောက်)။`);
        pushSystemChat(`Room ထဲ ကျန်ရှိသူ ${payload.watchers} ယောက် ဖြစ်ပါသည်။`);
        playConnectionChime('leave');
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
      flashNote(payload.reason || 'Move rejected.');
      clearSelection();
    };

    const handleChatMessage = (raw: Partial<ChatMessage> & { text?: string }) => {
      const text = (raw.text || '').trim().slice(0, 300);
      if (!text) return;
      const senderRole: RoomRole =
        raw.senderRole === 'B' || raw.senderRole === 'W' ? raw.senderRole : 'Watch';
      const msg: ChatMessage = {
        id: raw.id || `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        senderRole,
        text,
        timestamp: raw.timestamp || Date.now(),
        isSystem: Boolean(raw.isSystem),
      };
      setChatMessages((prev) => {
        if (prev.some((m) => m.id === msg.id)) return prev;
        return [...prev.slice(-99), msg];
      });
      if (!chatOpenRef.current && !msg.isSystem) {
        setUnreadChatCount((c) => c + 1);
        flashNote(`စာတိုအသစ်: ${text.slice(0, 40)}`);
      }
    };

    socket.on('connect', handleConnect);
    socket.on('disconnect', handleDisconnect);
    socket.on('connect_error', handleConnectError);
    socket.on('lobby-joined', handleLobbyJoined);
    socket.on('lobby-update', handleLobbyUpdate);
    socket.on('challenge-received', handleChallengeReceived);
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
    playConnectionChime,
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
        turn: baseSnapshot.turn,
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
  }, [baseSnapshot, board, history, lastMove, replayIndex, turn, winner]);

  const legalMoves = useMemo(
    () => getLegalMoves(displayedState.board, displayedState.turn),
    [displayedState.board, displayedState.turn]
  );

  const { hasMandatoryCapture } = useMemo(() => {
    let maxCap = 0;
    for (const m of legalMoves) {
      if (Array.isArray(m.captures) && m.captures.length > maxCap) {
        maxCap = m.captures.length;
      }
    }
    return { hasMandatoryCapture: maxCap > 0 };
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
          return;
        }
        const validated = findMatchingLegalMove(board, turn, move.path);
        if (!validated) {
          flashNote('Illegal move blocked by Damas Españolas rules.');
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
          flashNote('Watcher mode is read-only.');
        } else if (isLive && turn !== role) {
          flashNote(`Waiting for ${turn} to move.`);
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
            flashNote('Mandatory capture active — choose a highlighted piece.');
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
          flashNote('Mandatory capture active — choose a highlighted piece.');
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
    const cleanName = nameInput.replace(/\s+/g, ' ').trim().slice(0, 24) || 'Player';
    setPlayerName(cleanName);
    setNameInput(cleanName);
    playerNameRef.current = cleanName;
    try {
      localStorage.setItem(PLAYER_NAME_KEY, cleanName);
    } catch {
      // Ignore storage errors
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
  }, [nameInput]);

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

  const handleRespondChallenge = useCallback((accept: boolean) => {
    const socket = socketRef.current;
    const incoming = incomingChallenge;
    setIncomingChallenge(null);
    if (!socket?.connected || !incoming) return;
    socket.emit('respond-challenge', {
      challengerSocketId: incoming.challengerSocketId,
      accept,
    });
  }, [incomingChallenge]);

  const connectToRoomCode = useCallback((code: string) => {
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
    setPlayMode('solo');
    setLobbyOpen(false);
    setOutgoingChallengeTo(null);
    setIncomingChallenge(null);
    setIsConnecting(false);
    setIsPlayingReplay(false);
    hasJoinedOnceRef.current = false;
    activeRoomRef.current = null;
    setPlayersOnline({ B: false, W: false });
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
      flashNote(`Shared room ${code}`);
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
        flashNote('Clipboard does not contain a valid room code.');
        return;
      }
      setRoomInput(code);
      flashNote(`Pasted room ${code}`);
    } catch {
      flashNote('Clipboard permission denied.');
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
        flashNote('Watcher mode is read-only.');
        return;
      }
      const socket = socketRef.current;
      const code = activeRoomRef.current;
      if (socket?.connected && code) {
        socket.emit('reset-room', { roomCode: code });
      }
      return;
    }

    const fresh = createInitialSnapshot();
    setBaseSnapshot(fresh);
    setBoard(cloneBoard(fresh.board));
    setTurn(fresh.turn);
    setWinner(null);
    setLastMove(null);
    setHistory([]);
    setReplayIndex(0);
    setIsPlayingReplay(false);
    setStudyMode(false);
    setActiveGolpeLabel(null);
    setActiveAnimation(null);
    clearSelection();
  }, [clearSelection, flashNote, isLive, role]);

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

  return (
    <div lang="my" className="app-shell damas-safe-shell mm-unicode min-h-dvh w-full">
      <header className="app-header mx-auto mb-2 flex w-full max-w-[1040px] flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <h1 className="text-xl font-semibold">Damas Españolas</h1>
          {playerName && (
            <span className="rounded bg-[#efe6d6] px-2 py-0.5 text-xs font-medium text-[#3b281b]">
              {playerName}
            </span>
          )}
          {activeGolpeLabel && (
            <span className="rounded bg-[#e8dcc8] px-2 py-0.5 text-xs font-medium text-[#3b281b]">
              {activeGolpeLabel}
            </span>
          )}
        </div>
        <div className="flex items-center gap-3 text-sm">
          <button
            type="button"
            onClick={handleSwitchToSolo}
            className={playMode === 'solo' && !isLive && !lobbyOpen ? 'font-semibold underline' : 'opacity-75'}
          >
            Solo
          </button>
          <button
            type="button"
            onClick={handleEnterLobby}
            className={lobbyOpen || isLive ? 'font-semibold underline' : 'opacity-75'}
          >
            Lobby ({lobbyPlayers.length})
          </button>
        </div>
      </header>

      {statusNote && (
        <div className="mx-auto mb-2 w-full max-w-[1040px] rounded bg-[#fff7e6] px-3 py-1.5 text-sm text-[#5c3d1e]">
          {statusNote}
        </div>
      )}

      {incomingChallenge && (
        <div className="mx-auto mb-2 flex w-full max-w-[1040px] flex-wrap items-center justify-between gap-2 rounded border border-[#b88b4a] bg-[#fff4d6] px-3 py-2 text-sm text-[#3b281b]">
          <span>
            <strong>{incomingChallenge.challengerName}</strong> က စိန်ခေါ်နေပါသည်။
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => handleRespondChallenge(true)}
              className="rounded bg-[#2f6f4e] px-3 py-1 font-medium text-white"
            >
              Accept
            </button>
            <button
              type="button"
              onClick={() => handleRespondChallenge(false)}
              className="rounded bg-[#8c3b3b] px-3 py-1 font-medium text-white"
            >
              Decline
            </button>
          </div>
        </div>
      )}

      {lobbyOpen && !isLive ? (
        <section className="mx-auto mb-3 w-full max-w-[1040px] rounded-lg border border-[#d6c7b2] bg-[#faf5ec] p-4 text-[#2b1d12]">
          <h2 className="mb-2 text-base font-semibold">Online Lobby (Code မလိုပါ)</h2>
          <div className="mb-3 flex flex-wrap gap-2">
            <input
              type="text"
              value={nameInput}
              onChange={(e) => setNameInput(e.target.value)}
              placeholder="သင့်နာမည် ထည့်ပါ (ဥပမာ Ko Zaw)"
              className="min-w-[200px] flex-1 rounded border border-[#c7b398] bg-white px-3 py-1.5 text-sm"
            />
            <button
              type="button"
              onClick={handleEnterLobby}
              className="rounded bg-[#3b281b] px-4 py-1.5 text-sm font-medium text-white"
            >
              Enter Lobby
            </button>
          </div>

          <div className="space-y-2">
            {lobbyPlayers.filter((p) => p.socketId !== mySocketId).length === 0 ? (
              <p className="text-sm opacity-75">
                လိုင်းပေါ်မှာ အခြားသူ မရှိသေးပါ။ မိတ်ဆွေကို App ထဲ ဝင်ခိုင်းပါ။
              </p>
            ) : (
              lobbyPlayers
                .filter((p) => p.socketId !== mySocketId)
                .map((p) => (
                  <div
                    key={p.socketId}
                    className="flex flex-wrap items-center justify-between gap-2 rounded border border-[#e3d7c6] bg-white px-3 py-2 text-sm"
                  >
                    <div className="flex items-center gap-2">
                      <span>{p.status === 'idle' ? '🟢' : '🟡'}</span>
                      <span className="font-medium">{p.name}</span>
                      <span className="text-xs opacity-70">
                        {p.status === 'idle' ? 'အားနေသည်' : `ကစားနေသည် (${p.roomCode || ''})`}
                      </span>
                    </div>
                    {p.status === 'idle' ? (
                      <button
                        type="button"
                        disabled={outgoingChallengeTo === p.socketId}
                        onClick={() => handleChallengePlayer(p.socketId)}
                        className="rounded bg-[#d96b27] px-3 py-1 font-medium text-white disabled:opacity-60"
                      >
                        {outgoingChallengeTo === p.socketId ? 'Waiting...' : 'Challenge'}
                      </button>
                    ) : (
                      p.roomCode && (
                        <button
                          type="button"
                          onClick={() => connectToRoomCode(p.roomCode!)}
                          className="rounded border border-[#3b281b] px-3 py-1 font-medium text-[#3b281b]"
                        >
                          Watch
                        </button>
                      )
                    )}
                  </div>
                ))
            )}
          </div>
        </section>
      ) : null}

      <div className="mx-auto w-full max-w-[1040px]">
        <RoomBar
          roomInput={roomInput}
          onRoomInputChange={setRoomInput}
          onJoinRoom={handleJoinRoom}
          onLeaveRoom={handleSwitchToSolo}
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
        />

        <main className="mt-2 grid grid-cols-1 gap-3 lg:grid-cols-[minmax(0,1fr)_320px]">
          <Board
            board={displayedState.board}
            turn={displayedState.turn}
            winner={displayedState.winner}
            lastMove={displayedState.lastMove}
            selectedSquare={selectedSquare}
            pendingPath={pendingPath}
            legalMoves={legalMoves}
            flipped={flipped}
            canInteract={canInteract}
            activeAnimation={activeAnimation}
            onSquareClick={handleSquareClick}
            onAnimationEnd={handleAnimationEnd}
          />

          <SidePanel
            board={displayedState.board}
            turn={displayedState.turn}
            winner={displayedState.winner}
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
          />
        </main>
      </div>
    </div>
  );
}
