import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Socket } from 'socket.io-client';
import { Board, type ActiveMoveAnimation } from './components/Board';
import { RoomBar } from './components/RoomBar';
import { SidePanel } from './components/SidePanel';
import { playCaptureTap, playPromoteChime, playWoodTap } from './lib/audio';
import {
  applyMove,
  buildReplayHistory,
  cloneBoard,
  createInitialSnapshot,
  evaluateWinner,
  findMatchingLegalMove,
  formatRecordWithAnnotations,
  getLegalMoves,
  opponentOf,
  pieceOwner,
  validateGolpeJson,
  type BoardMap,
  type DamasMove,
  type GolpeRecord,
  type MoveRecord,
  type PlayerColor,
} from './lib/damas';
import { BUILTIN_GOLPES, loadSavedGolpes, saveCustomGolpes } from './lib/golpes';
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

function serializeGolpe(
  name: string,
  board: BoardMap,
  turn: PlayerColor,
  moves: string[],
  meta?: { description?: string; number?: number; side?: PlayerColor; evaluation?: string }
): string {
  return JSON.stringify(
    {
      ...(meta?.number !== undefined ? { number: meta.number } : {}),
      ...(meta?.side ? { side: meta.side } : {}),
      name,
      ...(meta?.description ? { description: meta.description } : {}),
      ...(meta?.evaluation ? { evaluation: meta.evaluation } : {}),
      turn,
      board,
      moves,
    },
    null,
    2
  );
}

export default function App() {
  // Exact reference orientation (flipped=false): 32-29 top (White 21-32), 04-01 bottom (Black 01-12)
  const [flipped, setFlipped] = useState(false);
  const [muted, setMuted] = useState(false);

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

  // Offline Study / Replay state
  const [studyMode, setStudyMode] = useState(false);
  const [replayIndex, setReplayIndex] = useState(0);
  const [isPlayingReplay, setIsPlayingReplay] = useState(false);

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
 
  // golpes JSON state
  const [customGolpes, setCustomGolpes] = useState<GolpeRecord[]>(() => loadSavedGolpes());
  const [golpeJsonText, setGolpeJsonText] = useState(() => {
    const g = BUILTIN_GOLPES[0];
    return serializeGolpe(g.name, g.board, g.turn, g.moves, {
      description: g.description,
      number: g.number,
      side: g.side,
      evaluation: g.evaluation,
    });
  });
  const [golpeFeedback, setGolpeFeedback] = useState<{ type: 'ok' | 'error'; message: string } | null>(null);

  const socketRef = useRef<Socket | null>(null);
  const activeRoomRef = useRef<string | null>(null);
  const versionRef = useRef(0);
  const animSeqRef = useRef(0);
  const mutedRef = useRef(muted);
  const noteTimerRef = useRef<number | null>(null);

  mutedRef.current = muted;
  activeRoomRef.current = activeRoomCode;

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

  const applyRoomState = useCallback(
    (payload: RoomStatePayload) => {
      versionRef.current = payload.version;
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
      setActiveAnimation(null);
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
      flashNote('Unable to reach server. Offline mode remains active.');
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

    socket.on('connect', handleConnect);
    socket.on('disconnect', handleDisconnect);
    socket.on('connect_error', handleConnectError);
    socket.on('room-state', handleRoomState);
    socket.on('opponent-move', handleOpponentMove);
    socket.on('move-rejected', handleMoveRejected);

    // Auto-join if ?room=CODE is in the URL
    const initialRoom = getInitialRoomFromUrl();
    if (initialRoom) {
      activeRoomRef.current = initialRoom;
      setActiveRoomCode(initialRoom);
      setRoomInput(initialRoom);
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
      socket.disconnect();
      socketRef.current = null;
      if (noteTimerRef.current !== null) {
        window.clearTimeout(noteTimerRef.current);
      }
    };
  }, [applyRoomState, clearSelection, flashNote, playMoveSound, triggerMoveAnimation]);

  // Displayed board reflects replayIndex whenever user scrubs or studies history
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

  const { hasMandatoryCapture, maxCaptureCount } = useMemo(() => {
    let maxCap = 0;
    for (const m of legalMoves) {
      if (m.captures.length > maxCap) maxCap = m.captures.length;
    }
    return {
      hasMandatoryCapture: maxCap > 0,
      maxCaptureCount: maxCap,
    };
  }, [legalMoves]);

  // Move permission enforcement:
  // - When connected (Live): strictly require !isViewingHistory, role !== 'Watch', turn === role, and no winner.
  // - When offline (disconnected): allow interactive local moves & Study / Replay freely.
  const canInteract = useMemo(() => {
    if (displayedState.winner !== null) return false;
    if (isLive) {
      if (studyMode || displayedState.isViewingHistory) return false;
      return role !== 'Watch' && displayedState.turn === role;
    }
    return true;
  }, [displayedState.isViewingHistory, displayedState.turn, displayedState.winner, isLive, role, studyMode]);

  const canReset = !isLive || role !== 'Watch';

  // Replay auto-play loop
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
        // Validate against exact Damas Españolas rules before emitting make-move
        const validated = findMatchingLegalMove(board, turn, move.path);
        if (!validated) {
          flashNote('Illegal move blocked by Damas Españolas rules.');
          clearSelection();
          return;
        }
        // Optimistic local update for snappy response; server validates and broadcasts room-state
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

      // Offline / Study local move execution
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

      // If already stepping through a capture path or a piece is selected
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

        // 1) Check exact next hop along any matching path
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

        // 2) Allow clicking directly on a unique final landing square
        const finalMatches = matchingMoves.filter((m) => m.to === sq);
        if (finalMatches.length === 1) {
          commitMove(finalMatches[0]);
          return;
        }

        // 3) Switching selection to another own piece (if not mid-chain)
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

      // No piece selected yet -> select own piece with legal move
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

  const handleJoinRoom = useCallback(() => {
    const code = roomInput.trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '') || generateRoomCode();
    setRoomInput(code);
    activeRoomRef.current = code;
    setActiveRoomCode(code);
    versionRef.current = 0;

    // Update browser URL cleanly without reload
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
  }, [roomInput]);

 const handleCopyLink = useCallback(async () => {
    const code =
      activeRoomCode ||
      normalizeRoomCode(roomInput) ||
      generateRoomCode();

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

  const handleReset = useCallback(() => {
    if (isLive) {
      if (role === 'Watch') {
        flashNote('Only players (B/W) can reset the room.');
        return;
      }
      socketRef.current?.emit('reset-game', { roomCode: activeRoomRef.current });
      return;
    }

    const snap = createInitialSnapshot();
    setBaseSnapshot(snap);
    setBoard(snap.board);
    setTurn(snap.turn);
    setWinner(null);
    setLastMove(null);
    setHistory([]);
    setReplayIndex(0);
    setIsPlayingReplay(false);
    setActiveAnimation(null);
    clearSelection();
  }, [clearSelection, flashNote, isLive, role]);

  const handleToggleStudyMode = useCallback(() => {
    setStudyMode((prev) => {
      const next = !prev;
      if (next && isLive) {
        flashNote('Study / Replay enabled (read-only while Live).');
      } else if (!next && isLive) {
        setReplayIndex(history.length);
        setIsPlayingReplay(false);
      }
      return next;
    });
    clearSelection();
  }, [clearSelection, flashNote, history.length, isLive]);

  const handleSetReplayIndex = useCallback(
    (idx: number) => {
      const clamped = Math.max(0, Math.min(history.length, idx));
      setIsPlayingReplay(false);
      if (clamped === replayIndex + 1 && history[clamped - 1]) {
        const rec = history[clamped - 1];
        playMoveSound(rec);
        triggerMoveAnimation(rec, rec.boardAfter);
      } else {
        setActiveAnimation(null);
      }
      setReplayIndex(clamped);
      clearSelection();
    },
    [clearSelection, history, playMoveSound, replayIndex, triggerMoveAnimation]
  );

  const loadGolpeIntoStudy = useCallback(
    (golpe: GolpeRecord) => {
      if (isLive) {
        setGolpeFeedback({
          type: 'error',
          message: 'Loaded preview requires Offline mode (disconnect or open a new tab).',
        });
        return;
      }

      const built = buildReplayHistory(golpe.board, golpe.turn, golpe.moves);
      if (built.error) {
        setGolpeFeedback({ type: 'error', message: built.error });
        return;
      }

      setBaseSnapshot({
        board: cloneBoard(golpe.board),
        turn: golpe.turn,
        winner: null,
        lastMove: null,
      });
      setBoard(cloneBoard(golpe.board));
      setTurn(golpe.turn);
      setWinner(evaluateWinner(golpe.board, golpe.turn));
      setLastMove(null);
      setHistory(built.records);
      setReplayIndex(0);
      setStudyMode(true);
      setIsPlayingReplay(false);
      setActiveAnimation(null);
      clearSelection();

      setGolpeJsonText(
        serializeGolpe(golpe.name, golpe.board, golpe.turn, golpe.moves, {
          description: golpe.description,
          number: golpe.number,
          side: golpe.side,
          evaluation: golpe.evaluation,
        })
      );
      setGolpeFeedback({
        type: 'ok',
        message: `Loaded "${golpe.name}" (${golpe.moves.length} move${golpe.moves.length === 1 ? '' : 's'}). Press Play or step through.`,
      });
    },
    [clearSelection, isLive]
  );

  const handleLoadGolpeJson = useCallback(() => {
    try {
      const parsed = JSON.parse(golpeJsonText);
      const { golpe, error } = validateGolpeJson(parsed);
      if (error || !golpe) {
        setGolpeFeedback({ type: 'error', message: error || 'Invalid golpes JSON.' });
        return;
      }
      loadGolpeIntoStudy(golpe);
    } catch {
      setGolpeFeedback({ type: 'error', message: 'Syntax error: invalid JSON.' });
    }
  }, [golpeJsonText, loadGolpeIntoStudy]);

  const handleSyncJsonFromBoard = useCallback(() => {
    const moveNotations = history.map((m) => formatRecordWithAnnotations(m));
    setGolpeJsonText(
      serializeGolpe(
        activeRoomCode ? `Room ${activeRoomCode}` : 'Current Position',
        baseSnapshot.board,
        baseSnapshot.turn,
        moveNotations
      )
    );
    setGolpeFeedback({ type: 'ok', message: 'Synced JSON from current board & moves.' });
  }, [activeRoomCode, baseSnapshot.board, baseSnapshot.turn, history]);

  const handleSaveCurrentGolpe = useCallback(() => {
    try {
      const parsed = JSON.parse(golpeJsonText);
      const { golpe, error } = validateGolpeJson(parsed);
      if (error || !golpe) {
        setGolpeFeedback({ type: 'error', message: error || 'Cannot save invalid golpe JSON.' });
        return;
      }
      const next = [golpe, ...customGolpes.filter((g) => g.id !== golpe.id)].slice(0, 12);
      setCustomGolpes(next);
      saveCustomGolpes(next);
      setGolpeFeedback({ type: 'ok', message: `Saved "${golpe.name}" locally.` });
    } catch {
      setGolpeFeedback({ type: 'error', message: 'Fix JSON syntax before saving.' });
    }
  }, [customGolpes, golpeJsonText]);

  const handleDeleteCustomGolpe = useCallback(
    (id: string) => {
      const next = customGolpes.filter((g) => g.id !== id);
      setCustomGolpes(next);
      saveCustomGolpes(next);
    },
    [customGolpes]
  );

  const handleDownloadJson = useCallback(() => {
    const blob = new Blob([golpeJsonText], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `damas-golpe-${Date.now()}.json`;
    a.click();
    URL.revokeObjectURL(url);
  }, [golpeJsonText]);

  return (
    <div className="min-h-[100dvh] w-full overflow-x-clip bg-[#f3efe8] text-[#231c16]">
      <div className="damas-safe-shell mx-auto flex w-full max-w-[1160px] flex-col gap-3 sm:gap-4">
        {/* Clean compact top bar: title + single-row RoomBar */}
        <header className="flex w-full min-w-0 flex-col gap-2 md:flex-row md:items-start md:justify-between md:gap-8">
          <h1
            className="shrink-0 whitespace-nowrap text-xl font-bold tracking-tight text-[#231c16] sm:text-[26px]"
            style={{ fontFamily: 'var(--font-display)' }}
          >
            Damas Españolas
          </h1>

          <div className="w-full min-w-0 md:max-w-[560px]">
            <RoomBar
              roomInput={roomInput}
              onRoomInputChange={setRoomInput}
              onJoinRoom={handleJoinRoom}
              onCopyLink={handleCopyLink}
              copiedLink={copiedLink}
              isLive={isLive}
              isConnecting={isConnecting}
              role={role}
              turn={displayedState.turn}
              watchers={watchers}
              activeRoomCode={activeRoomCode}
            />
          </div>
        </header>
{recentRooms.length > 0 && (
        <div className="mx-auto flex w-full max-w-6xl flex-wrap items-center justify-end gap-1.5 px-3 pt-2 sm:px-6">
          <button
            type="button"
            onClick={handlePasteRoomCode}
            className="rounded-md border border-slate-600 bg-slate-800/80 px-2.5 py-1 text-xs font-medium text-slate-200 hover:bg-slate-700"
          >
            Paste Code
          </button>
          <span className="text-xs text-slate-400">Recent:</span>
          {recentRooms.map((code) => (
            <button
              key={code}
              type="button"
              onClick={() => setRoomInput(code)}
              className="rounded-md border border-slate-700 bg-slate-900/80 px-2 py-0.5 text-xs font-mono text-amber-300 hover:border-amber-500 hover:bg-slate-800"
            >
              {code}
            </button>
          ))}
        </div>
      )}
        {/* Main responsive layout: vertical stack on <=768px (full-width square board), 2-column on desktop */}
        <main className="grid w-full min-w-0 grid-cols-1 items-start gap-3 sm:gap-6 lg:grid-cols-[minmax(0,1fr)_360px]">
          <section className="flex w-full min-w-0 flex-col items-center gap-2">
            <div className="w-full md:max-w-[min(92vw,calc(100vh-205px),620px)]">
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
            </div>

            {/* Compact bottom move pill strip */}
            <div className="flex w-full md:max-w-[min(92vw,calc(100vh-205px),620px)] items-center gap-1.5 rounded-lg border border-[#d6cdc0] bg-[#faf7f2] px-2.5 py-1.5">
              {hasMandatoryCapture && canInteract && (
                <span className="shrink-0 whitespace-nowrap font-mono text-[11px] font-semibold text-[#b45309]">
                  {maxCaptureCount >= 2 ? `Capture ${maxCaptureCount}` : 'Capture'}
                </span>
              )}
              {hasMandatoryCapture && canInteract && (
                <span className="text-[#c9bcaa]" aria-hidden="true">|</span>
              )}
              <div className="damas-scroll flex min-w-0 flex-1 items-center gap-1 overflow-x-auto">
                {history.length === 0 ? (
                  <span className="whitespace-nowrap font-mono text-[11px] text-[#8c7e70]">
                    {displayedState.turn === 'W' ? 'W (21–32) to move' : 'B (01–12) to move'}
                  </span>
                ) : (
                  history.map((rec, i) => {
                    const ply = i + 1;
                    const active = replayIndex === ply;
                    return (
                      <button
                        key={`strip-${ply}-${rec.notation}`}
                        type="button"
                        onClick={() => handleSetReplayIndex(ply)}
                        className={`shrink-0 whitespace-nowrap rounded-full px-2 py-0.5 font-mono text-[11px] tabular-nums transition-colors cursor-pointer ${
                          active
                            ? 'bg-[#342419] font-semibold text-[#faf7f2]'
                            : 'bg-[#ede6da] text-[#3a2d22] hover:bg-[#e1d7c7]'
                        }`}
                      >
                        {ply}.{rec.player} {rec.notation}
                      </button>
                    );
                  })
                )}
              </div>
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
            onSetReplayIndex={handleSetReplayIndex}
            isPlayingReplay={isPlayingReplay}
            onTogglePlayReplay={() => {
              if (replayIndex >= history.length) {
                setReplayIndex(0);
              }
              setIsPlayingReplay((p) => !p);
            }}
            presets={BUILTIN_GOLPES}
            customGolpes={customGolpes}
            golpeJsonText={golpeJsonText}
            onGolpeJsonTextChange={setGolpeJsonText}
            onLoadGolpeJson={handleLoadGolpeJson}
            onSelectGolpe={loadGolpeIntoStudy}
            onSaveCurrentGolpe={handleSaveCurrentGolpe}
            onDeleteCustomGolpe={handleDeleteCustomGolpe}
            onSyncJsonFromBoard={handleSyncJsonFromBoard}
            onDownloadJson={handleDownloadJson}
            golpeFeedback={golpeFeedback}
            statusNote={statusNote}
          />
        </main>
      </div>
    </div>
  );
}
