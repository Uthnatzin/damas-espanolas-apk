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

const SOLO_SAVE_KEY = 'damas_solo_state_v1';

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

function buildBoardFromGolpe(preset: GolpePreset): { board: BoardMap; turn: PlayerColor } {
  const nextBoard: BoardMap = {};
  const blacks = Array.isArray(preset.pieces?.B) ? preset.pieces.B : [];
  const whites = Array.isArray(preset.pieces?.W) ? preset.pieces.W : [];
  for (const sq of blacks) {
    if (typeof sq === 'number' && sq >= 1 && sq <= 32) {
      nextBoard[sq] = 'B';
    }
  }
  for (const sq of whites) {
    if (typeof sq === 'number' && sq >= 1 && sq <= 32) {
      nextBoard[sq] = 'W';
    }
  }
  const turn: PlayerColor = preset.turn === 'B' ? 'B' : 'W';
  return { board: nextBoard, turn };
}

export default function App() {
  // Exact reference orientation (flipped=false): 32-29 top (White 21-32), 04-01 bottom (Black 01-12)
  const [flipped, setFlipped] = useState(false);
  const [muted, setMuted] = useState(false);
  const [playMode, setPlayMode] = useState<'solo' | 'online'>(() =>
    getInitialRoomFromUrl() ? 'online' : 'solo'
  );

  // Authoritative / active game state
  const [baseSnapshot, setBaseSnapshot] = useState(() => createInitialSnapshot());
  const [board, setBoard] = useState<BoardMap>(() => baseSnapshot.board);
  const [turn, setTurn] = useState<PlayerColor>('W');
  const [winner, setWinner] = useState<PlayerColor | 'DRAW' | null>(null);
  const [lastMove, setLastMove] = useState<DamasMove | null>(null);
  const [history, setHistory] = useState<MoveRecord[]>([]);

  // Selection & multi-capture stepping state
  const [selectedSquare, setSelectedSquare] = useState<number | null>(null);
  const [pendingPath, setPendingPath] = useState<number[]>([]);
  const [activeAnimation, setActiveAnimation] = useState<ActiveMoveAnimation | null>(null);

  // Offline Study / Replay & Golpe state
  const [studyMode, setStudyMode] = useState(false);
  const [replayIndex, setReplayIndex] = useState(0);
  const [isPlayingReplay, setIsPlayingReplay] = useState(false);
  const [activeGolpeLabel, setActiveGolpeLabel] = useState<string | null>(null);

  // Multiplayer room state
  const [roomInput, setRoomInput] = useState(() => getInitialRoomFromUrl());
  const [activeRoomCode, setActiveRoomCode] = useState<string | null>(null);
  const [isLive, setIsLive] = useState(false);
  const [isConnecting, setIsConnecting] = useState(false);
  const [role, setRole] = useState<RoomRole>('Watch');
  const [watchers, setWatchers] = useState(0);
  const [copiedLink, setCopiedLink] = useState(false);
  const [statusNote, setStatusNote] = useState<string | null>(null);
  const [recentRooms, setRecentRooms] = useState<string[]>(() => loadRecentRooms());

  // In-room chat state
  const [chatOpen, setChatOpen] = useState(false);
  const [chatMessages, setChatMessages] = useState<ChatMessage[]>([]);
  const [unreadChatCount, setUnreadChatCount] = useState(0);

  const socketRef = useRef<Socket | null>(null);
  const activeRoomRef = useRef<string | null>(null);
  const versionRef = useRef(0);
  const animSeqRef = useRef(0);
  const mutedRef = useRef(muted);
  const chatOpenRef = useRef(chatOpen);
  const noteTimerRef = useRef<number | null>(null);

  mutedRef.current = muted;
  activeRoomRef.current = activeRoomCode;
  chatOpenRef.current = chatOpen;

  const triggerMoveAnimation = useCallback((move: DamasMove, boardAfter: BoardMap) => {
    const piece = boardAfter[move.to];
    if (!piece || move.path.length < 2) return;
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
    }, 3200);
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

  const clearSelection = useCallback(() => {
    setSelectedSquare(null);
    setPendingPath([]);
  }, []);

  // Restore offline solo practice state on mount if not joining a room via URL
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
        setBoard(saved.board);
        setTurn(saved.turn === 'B' ? 'B' : 'W');
        setWinner(saved.winner ?? null);
        setHistory(Array.isArray(saved.history) ? saved.history : []);
        setReplayIndex(Array.isArray(saved.history) ? saved.history.length : 0);
        setActiveGolpeLabel(saved.activeGolpeLabel ?? null);
      }
    } catch {
      // Ignore malformed local cache
    }
  }, []);

  // Persist offline solo progress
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
      setActiveRoomCode(payload.roomCode);
      setRecentRooms(saveRecentRoom(payload.roomCode));
      setIsLive(true);
      setIsConnecting(false);
      setRole(payload.yourRole);
      setWatchers(payload.watchers);
      setBaseSnapshot(createInitialSnapshot());
      setBoard(payload.board);
      setTurn(payload.turn);
      setWinner(payload.winner);
      setLastMove(payload.lastMove);
      setHistory(payload.history);
      setReplayIndex(payload.history.length);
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

  // Initialize Socket.IO client once (connects only when joining a room or ?room=CODE is present)
  useEffect(() => {
    const socket = createDamasSocket();
    socketRef.current = socket;

    const handleConnect = () => {
      const target = activeRoomRef.current;
      if (target) {
        socket.emit('join-room', { roomCode: target, sessionId: getSessionId() });
      }
    };

    const handleDisconnect = () => {
      setIsLive(false);
      setIsConnecting(false);
    };

    const handleConnectError = () => {
      setIsLive(false);
      setIsConnecting(false);
      setPlayMode('solo');
      flashNote('Server မရပါ။ Offline Solo mode ဖြင့် ဆက်လက်လေ့ကျင့်နိုင်ပါသည်။');
    };

    const handleRoomState = (payload: RoomStatePayload) => {
      applyRoomState(payload);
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
      const msg: ChatMessage = {
        id: raw.id || `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        senderRole: raw.senderRole || 'Watch',
        text,
        timestamp: raw.timestamp || Date.now(),
      };
      setChatMessages((prev) => [...prev.slice(-99), msg]);
      if (!chatOpenRef.current) {
        setUnreadChatCount((c) => c + 1);
      }
    };

    socket.on('connect', handleConnect);
    socket.on('disconnect', handleDisconnect);
    socket.on('connect_error', handleConnectError);
    socket.on('room-state', handleRoomState);
    socket.on('opponent-move', handleOpponentMove);
    socket.on('move-rejected', handleMoveRejected);
    socket.on('chat-message', handleChatMessage);

    const initialRoom = getInitialRoomFromUrl();
    if (initialRoom) {
      activeRoomRef.current = initialRoom;
      setActiveRoomCode(initialRoom);
      setRoomInput(initialRoom);
      setPlayMode('online');
      setIsConnecting(true);
      socket.connect();
    }

    return () => {
      socket.off('connect', handleConnect);
      socket.off('disconnect', handleDisconnect);
      socket.off('connect_error', handleConnectError);
      socket.off('room-state', handleRoomState);
      socket.off('opponent-move', handleOpponentMove);
      socket.off('move-rejected', handleMoveRejected);
      socket.off('chat-message', handleChatMessage);
      socket.disconnect();
      socketRef.current = null;
      if (noteTimerRef.current !== null) {
        window.clearTimeout(noteTimerRef.current);
      }
    };
  }, [applyRoomState, clearSelection, flashNote, playMoveSound, triggerMoveAnimation]);

  const displayedState = useMemo(() => {
    const isViewingHistory = history.length > 0 && replayIndex < history.length;
    if (!isViewingHistory) {
      return {
        board,
        turn,
        winner,
        lastMove,
        isViewingHistory: false,
      };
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
      if (m.captures.length > maxCap) maxCap = m.captures.length;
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
  }, [displayedState.isViewingHistory, displayedState.turn, displayedState.winner, isLive, role, studyMode]);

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

  const connectToRoomCode = useCallback((code: string) => {
    setPlayMode('online');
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
      socket.emit('join-room', { roomCode: code, sessionId: getSessionId() });
    } else {
      socket.connect();
    }
  }, []);

  const handleSwitchToSolo = useCallback(() => {
    setPlayMode('solo');
    setIsConnecting(false);
    setIsPlayingReplay(false);
    activeRoomRef.current = null;
    if (socketRef.current?.connected) {
      socketRef.current.disconnect();
    }
    setIsLive(false);
    flashNote('Offline Solo mode သို့ ပြောင်းလိုက်ပါပြီ။');
  }, [flashNote]);

  const handleJoinRoom = useCallback(() => {
    const code = roomInput.trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '') || generateRoomCode();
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

  const handleUndoSolo = useCallback(() => {
    if (isLive || history.length === 0) return;
    const nextHistory = history.slice(0, -1);
    const prevRecord = nextHistory[nextHistory.length - 1];
    setHistory(nextHistory);
    setReplayIndex(nextHistory.length);
    setIsPlayingReplay(false);
    setWinner(null);
    if (prevRecord) {
      setBoard(cloneBoard(prevRecord.boardAfter));
      setTurn(opponentOf(prevRecord.player));
      setLastMove(prevRecord);
    } else {
      setBoard(cloneBoard(baseSnapshot.board));
      setTurn(baseSnapshot.turn);
      setLastMove(null);
    }
    clearSelection();
  }, [baseSnapshot, clearSelection, history, isLive]);

  const handleLoadGolpePreset = useCallback(
    (preset: GolpePreset) => {
      if (isLive) {
        handleSwitchToSolo();
      }
      const { board: presetBoard, turn: presetTurn } = buildBoardFromGolpe(preset);
      const snapshot = { board: cloneBoard(presetBoard), turn: presetTurn };
      setBaseSnapshot(snapshot);
      setBoard(cloneBoard(presetBoard));
      setTurn(presetTurn);
      setWinner(null);
      setLastMove(null);
      setHistory([]);
      setReplayIndex(0);
      setIsPlayingReplay(false);
      setStudyMode(true);
      setActiveGolpeLabel(preset.label || `Golpe #${preset.id ?? ''}`);
      setActiveAnimation(null);
      clearSelection();
      flashNote(`${preset.label || 'Golpe'} ကို Solo လေ့ကျင့်ရန် တင်လိုက်ပါပြီ။`);
    },
    [clearSelection, flashNote, handleSwitchToSolo, isLive]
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
      socket.emit('chat-message', { roomCode: code, text });
    },
    [flashNote]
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
    <div className="app-shell damas-safe-shell min-h-dvh w-full">
      <header className="app-header flex flex-wrap items-center justify-between gap-2 mb-2">
        <h1 className="text-xl font-semibold">Damas Españolas</h1>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={handleSwitchToSolo}
            className={playMode === 'solo' && !isLive ? 'font-semibold underline' : 'opacity-75'}
          >
            Solo (Offline)
          </button>
          <button
            type="button"
            onClick={handleJoinRoom}
            className={isLive || playMode === 'online' ? 'font-semibold underline' : 'opacity-75'}
          >
            Online Room
          </button>
        </div>
      </header>

      <RoomBar
        roomInput={roomInput}
        activeRoomCode={activeRoomCode}
        isLive={isLive}
        isConnecting={isConnecting}
        role={role}
        turn={displayedState.turn}
        watchers={watchers}
        copiedLink={copiedLink}
        recentRooms={recentRooms}
        unreadChatCount={unreadChatCount}
        onRoomInputChange={setRoomInput}
        onJoinRoom={handleJoinRoom}
        onCopyLink={handleCopyLink}
        onPasteRoomCode={handlePasteRoomCode}
        onSelectRecentRoom={connectToRoomCode}
        onToggleChat={handleToggleChat}
      />

      <main className="game-layout flex flex-col lg:flex-row gap-4 mt-3 items-start">
        <section className="board-column w-full lg:flex-1 flex flex-col items-center">
          <div className="board-box damas-board-wrap">
            <Board
              board={displayedState.board}
              turn={displayedState.turn}
              flipped={flipped}
              canInteract={canInteract}
              selectedSquare={selectedSquare}
              pendingPath={pendingPath}
              legalMoves={legalMoves}
              lastMove={displayedState.lastMove}
              activeAnimation={activeAnimation}
              onSquareClick={handleSquareClick}
              onAnimationEnd={handleAnimationEnd}
            />
          </div>

          <div className="status-strip w-full max-w-[600px] flex flex-wrap items-center justify-between gap-2 mt-2 text-sm">
            <span>
              {isLive ? 'Live' : 'Offline Solo'} · {displayedState.turn} to move
              {activeGolpeLabel ? ` · ${activeGolpeLabel}` : ''}
              {displayedState.winner ? ` · Winner: ${displayedState.winner}` : ''}
            </span>
            {statusNote && <span className="status-note text-amber-800">{statusNote}</span>}
          </div>

          <div className="toolbar w-full max-w-[600px] flex flex-wrap items-center gap-2 mt-2">
            <button type="button" onClick={handleToggleStudyMode}>
              {studyMode ? 'Exit Study' : 'Study / Replay'}
            </button>
            {!isLive && (
              <button type="button" onClick={handleUndoSolo} disabled={history.length === 0}>
                Undo
              </button>
            )}
            <button type="button" onClick={() => setFlipped((f) => !f)}>
              Flip
            </button>
            <button type="button" onClick={handleReset} disabled={!canReset}>
              Reset
            </button>
            <button type="button" onClick={() => setMuted((m) => !m)} aria-label="Toggle sound">
              {muted ? 'Muted' : 'Sound'}
            </button>
            <button type="button" onClick={handleToggleChat}>
              Chat{unreadChatCount > 0 ? ` (${unreadChatCount})` : ''}
            </button>
            <label className="cursor-pointer underline text-sm">
              Load JSON
              <input
                type="file"
                accept=".json,application/json"
                className="hidden"
                onChange={async (e) => {
                  const file = e.target.files?.[0];
                  e.target.value = '';
                  if (!file) return;
                  try {
                    const parsed = JSON.parse(await file.text()) as GolpePreset[] | { items?: GolpePreset[] };
                    const list = Array.isArray(parsed) ? parsed : parsed?.items;
                    if (Array.isArray(list) && list.length > 0) {
                      handleLoadGolpePreset(list[0]);
                    } else {
                      flashNote('JSON ထဲတွင် Golpe data မတွေ့ပါ။');
                    }
                  } catch {
                    flashNote('JSON ဖိုင်ဖတ်၍ မရပါ။');
                  }
                }}
              />
            </label>
          </div>
        </section>

        <SidePanel
          board={displayedState.board}
          turn={displayedState.turn}
          winner={displayedState.winner}
          hasMandatoryCapture={hasMandatoryCapture}
          isLive={isLive}
          studyMode={studyMode}
          onToggleStudyMode={handleToggleStudyMode}
          flipped={flipped}
          onFlip={() => setFlipped((f) => !f)}
          onReset={handleReset}
          canReset={canReset}
          muted={muted}
          onToggleMute={() => setMuted((m) => !m)}
          history={history}
          replayIndex={replayIndex}
          onSetReplayIndex={handleSelectReplayIndex}
          isPlayingReplay={isPlayingReplay}
          onTogglePlayReplay={handleTogglePlayReplay}
          chatOpen={chatOpen}
          chatMessages={chatMessages}
          unreadChatCount={unreadChatCount}
          onOpenChat={handleOpenChat}
          onCloseChat={handleCloseChat}
          onSendChat={handleSendChat}
          statusNote={statusNote}
        />
      </main>
    </div>
  );
}
