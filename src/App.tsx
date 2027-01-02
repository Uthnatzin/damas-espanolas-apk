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

export interface PlayerStats {
  wins: number;
  losses: number;
  draws: number;
  games: number;
  rating: number;
}

export interface ArchivedMatch {
  id: string;
  title: string;
  roomCode: string | null;
  mode: 'solo' | 'online';
  winner: PlayerColor | 'DRAW' | null;
  history: MoveRecord[];
  startingTurn: PlayerColor;
  savedAt: number;
}

const SOLO_SAVE_KEY = 'damas_solo_practice_v1';
const PLAYER_NAME_KEY = 'damas_player_name_v1';
const PLAYER_AVATAR_KEY = 'damas_player_avatar_v1';
const PLAYER_STATS_KEY = 'damas_player_stats_v1';
const MATCH_ARCHIVE_KEY = 'damas_match_archives_v1';
const TUTORIAL_SEEN_KEY = 'damas_tutorial_seen_v1';
const DAILY_REWARD_KEY = 'damas_daily_reward_v1';
const CHALLENGE_TIMEOUT_SEC = 30;

const QUICK_REPLIES = [
  'မင်္ဂလာပါ',
  'ကောင်းလိုက်တာ',
  'နောက်တစ်ပွဲ',
  'ကျေးဇူးပါ',
  'ရှုံးပြီ',
  'သရေ',
  'အားရှိပါတယ်',
  'ဒီတစ်ခါ ငါအနိုင်ရမယ်',
];

const GETTING_STARTED_STEPS = [
  {
    title: '၁။ Solo လေ့ကျင့်ခန်း (အခမဲ့)',
    body: 'ပထမဆုံးအကြိမ် ကစားသူများအတွက် Solo mode မှာ လွတ်လပ်စွာ လေ့ကျင့်နိုင်ပါသည်။ အကောင်ကို နှိပ်ပြီး ရွှေ့လို့ရတဲ့ ကွက်ကို နှိပ်ပါ။',
  },
  {
    title: '၂။ အွန်လိုင်း ကစားဖော်ရှာခြင်း',
    body: 'အပေါ်ဘားက "စုရပ် (ကစားဖော်ရှာခန်း)" ကို နှိပ်ပါ။ အားနေသူတစ်ဦးကို "စိန်ခေါ်မယ်" နှိပ်ပြီး ပွဲစနိုင်ပါသည်။',
  },
  {
    title: '၃။ အကူအညီ လိုရင်',
    body: 'စုရပ်ထဲက Viber Group လင့်ခ်မှာ ဝင်ပြီး မေးမြန်းနိုင်ပါသည်။ "စည်းမျဉ်း ?" ခလုတ်ကိုလည်း နှိပ်ကြည့်ပါ။',
  },
];

// === VIBER GROUP CONFIG ===
const VIBER_GROUP_URL =
  'https://invite.viber.com/?g2=AQAWLl1CKmswvlet5J04jbkhXALe5x%2F7EPvK4Z%2FS4QIczSNEw6HgdqU%2FVnthPW2W';
const VIBER_INVITE_TEXT =
  'ကျားကွက်၃၂ (Damas Espanolas) ကစားသမားများ စုစည်းရာ Viber Group သို့ ဝင်ရောက်ရန် ဖိတ်ခေါ်အပ်ပါသည်။';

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

function loadSavedAvatar(): string {
  if (typeof window === 'undefined') return '';
  try {
    return localStorage.getItem(PLAYER_AVATAR_KEY) || '';
  } catch {
    return '';
  }
}

function saveAvatar(dataUrl: string): void {
  if (typeof window === 'undefined') return;
  try {
    if (dataUrl) {
      localStorage.setItem(PLAYER_AVATAR_KEY, dataUrl);
    } else {
      localStorage.removeItem(PLAYER_AVATAR_KEY);
    }
  } catch {
    // Ignore storage quota errors
  }
}

function loadPlayerStats(): PlayerStats {
  const fallback: PlayerStats = { wins: 0, losses: 0, draws: 0, games: 0, rating: 1000 };
  if (typeof window === 'undefined') return fallback;
  try {
    const raw = localStorage.getItem(PLAYER_STATS_KEY);
    if (!raw) return fallback;
    const p = JSON.parse(raw) as Partial<PlayerStats>;
    return {
      wins: Number(p.wins) || 0,
      losses: Number(p.losses) || 0,
      draws: Number(p.draws) || 0,
      games: Number(p.games) || 0,
      rating: Number(p.rating) || 1000,
    };
  } catch {
    return fallback;
  }
}

function savePlayerStats(stats: PlayerStats): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(PLAYER_STATS_KEY, JSON.stringify(stats));
  } catch {
    // Ignore storage quota errors
  }
}

function loadArchivedMatches(): ArchivedMatch[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = localStorage.getItem(MATCH_ARCHIVE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (m) => m && typeof m.id === 'string' && Array.isArray(m.history) && m.history.length > 0
    );
  } catch {
    return [];
  }
}

function saveArchivedMatches(matches: ArchivedMatch[]): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(MATCH_ARCHIVE_KEY, JSON.stringify(matches));
  } catch {
    // 5MB ပြည့်ရင် ignore
  }
}

function buildArchivePayload(match: ArchivedMatch) {
  return {
    app: 'damas-espanolas',
    version: 1,
    exportedAt: new Date().toISOString(),
    match,
  };
}

function downloadJsonFile(filename: string, data: unknown): void {
  if (typeof window === 'undefined') return;
  try {
    const blob = new Blob([JSON.stringify(data, null, 2)], {
      type: 'application/json',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  } catch {
    // ignore
  }
}

function saveMatchAsJson(match: ArchivedMatch): void {
  const stamp = new Date(match.savedAt).toISOString().slice(0, 16).replace(/[:T]/g, '-');
  const safeTitle = match.title.replace(/[^a-zA-Z0-9-_]/g, '_').slice(0, 40);
  downloadJsonFile(`damas-match-${stamp}-${safeTitle}.json`, buildArchivePayload(match));
}

async function readMatchFromJsonFile(file: File): Promise<ArchivedMatch> {
  if (file.size > 5 * 1024 * 1024) {
    throw new Error('ဖိုင်ဆိုဒ် 5MB အောက်သာ ခွင့်ပြုပါသည်။');
  }
  const text = await file.text();
  const parsed = JSON.parse(text) as unknown;
  const obj =
    parsed && typeof parsed === 'object'
      ? (parsed as { match?: unknown; history?: unknown })
      : null;
  const rawMatch =
    obj && obj.match && typeof obj.match === 'object'
      ? (obj.match as Partial<ArchivedMatch>)
      : (obj as Partial<ArchivedMatch> | null);
  if (!rawMatch || !Array.isArray(rawMatch.history) || rawMatch.history.length === 0) {
    throw new Error('ဖိုင်ထဲမှာ မှတ်တမ်း မတွေ့ပါ။');
  }
  return {
    id: typeof rawMatch.id === 'string' ? rawMatch.id : `imported-${Date.now()}`,
    title: typeof rawMatch.title === 'string' ? rawMatch.title : 'Imported Match',
    roomCode: typeof rawMatch.roomCode === 'string' ? rawMatch.roomCode : null,
    mode: rawMatch.mode === 'online' ? 'online' : 'solo',
    winner:
      rawMatch.winner === 'W' || rawMatch.winner === 'B' || rawMatch.winner === 'DRAW'
        ? rawMatch.winner
        : null,
    history: rawMatch.history,
    startingTurn: rawMatch.startingTurn === 'B' ? 'B' : 'W',
    savedAt: typeof rawMatch.savedAt === 'number' ? rawMatch.savedAt : Date.now(),
  };
}

function getRankInfo(rating: number): { label: string; color: string } {
  if (rating >= 1600) return { label: 'ဆရာကြီး', color: 'text-purple-400' };
  if (rating >= 1400) return { label: 'အဆင့်မြင့်', color: 'text-amber-400' };
  if (rating >= 1200) return { label: 'ကျွမ်းကျင်', color: 'text-emerald-400' };
  if (rating >= 1000) return { label: 'အလယ်အလတ်', color: 'text-sky-400' };
  return { label: 'အစပြု', color: 'text-slate-400' };
}

function isTutorialSeen(): boolean {
  if (typeof window === 'undefined') return true;
  try {
    return Boolean(localStorage.getItem(TUTORIAL_SEEN_KEY));
  } catch {
    return true;
  }
}

function markTutorialSeen(): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(TUTORIAL_SEEN_KEY, '1');
  } catch {
    // ignore
  }
}

function claimDailyRewardIfAny(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    const today = new Date().toISOString().slice(0, 10);
    const last = localStorage.getItem(DAILY_REWARD_KEY) || '';
    if (last === today) return false;
    localStorage.setItem(DAILY_REWARD_KEY, today);
    return true;
  } catch {
    return false;
  }
}

function clearRoomQueryParam(): void {
  if (typeof window === 'undefined') return;
  const url = new URL(window.location.href);
  url.searchParams.delete('room');
  window.history.replaceState({}, '', url.toString());
}

async function autoCropAvatar(file: File, size = 256, quality = 0.85): Promise<string> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    const url = URL.createObjectURL(file);

    img.onload = () => {
      try {
        const side = Math.min(img.width, img.height);
        const sx = (img.width - side) / 2;
        const sy = (img.height - side) / 2;

        const canvas = document.createElement('canvas');
        canvas.width = size;
        canvas.height = size;
        const ctx = canvas.getContext('2d');
        if (!ctx) throw new Error('Canvas not supported');

        ctx.drawImage(img, sx, sy, side, side, 0, 0, size, size);
        const dataUrl = canvas.toDataURL('image/jpeg', quality);
        URL.revokeObjectURL(url);
        resolve(dataUrl);
      } catch (err) {
        URL.revokeObjectURL(url);
        reject(err);
      }
    };

    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('Image load failed'));
    };

    img.src = url;
  });
}

function vibrate(pattern: number | number[]): void {
  if (typeof window === 'undefined') return;
  try {
    if (typeof navigator.vibrate === 'function') {
      navigator.vibrate(pattern);
    }
  } catch {
    // ignore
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
  const [playerAvatar, setPlayerAvatar] = useState<string>(() => loadSavedAvatar());
  const [playerStats, setPlayerStats] = useState<PlayerStats>(() => loadPlayerStats());
  const [editingName, setEditingName] = useState<boolean>(false);

  const [archivedMatches, setArchivedMatches] = useState<ArchivedMatch[]>(() =>
    loadArchivedMatches()
  );
  const [archivesOpen, setArchivesOpen] = useState(false);

  const [lobbyOpen, setLobbyOpen] = useState<boolean>(false);
  const [lobbyPlayers, setLobbyPlayers] = useState<LobbyPlayerItem[]>([]);
  const [onlineCount, setOnlineCount] = useState(0);
  const [playingCount, setPlayingCount] = useState(0);
  const [idleCount, setIdleCount] = useState(0);

  const [mySocketId, setMySocketId] = useState<string | null>(null);
  const [outgoingChallengeTo, setOutgoingChallengeTo] = useState<string | null>(null);
  const [incomingChallenge, setIncomingChallenge] = useState<IncomingChallengePayload | null>(null);
  const [challengeSecondsLeft, setChallengeSecondsLeft] = useState<number>(0);
  const [opponentName, setOpponentName] = useState<string | null>(null);
  const [seatNames, setSeatNames] = useState<{ B: string | null; W: string | null }>({
    B: null,
    W: null,
  });
  const [seatAvatars, setSeatAvatars] = useState<{ B: string | null; W: string | null }>({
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

  const [tutorialOpen, setTutorialOpen] = useState<boolean>(() => !isTutorialSeen());
  const [tutorialStep, setTutorialStep] = useState(0);
  const [gettingStartedOpen, setGettingStartedOpen] = useState(false);
  const [rulesOpen, setRulesOpen] = useState(false);
  const [hintMovesLeft, setHintMovesLeft] = useState<number>(() =>
    getInitialRoomFromUrl() ? 3 : 999
  );
  const [hintTarget, setHintTarget] = useState<{ from: number; to: number } | null>(null);
  const [resultModalOpen, setResultModalOpen] = useState(false);
  const [lastRatingDelta, setLastRatingDelta] = useState<number>(0);
  const [connectionLost, setConnectionLost] = useState(false);

  const socketRef = useRef<Socket | null>(null);
  const activeRoomRef = useRef<string | null>(null);
  const preferredRoleRef = useRef<PlayerColor | null>(null);
  const playerNameRef = useRef(playerName);
  const playerAvatarRef = useRef(playerAvatar);
  const startingTurnRef = useRef<PlayerColor>('W');
  const versionRef = useRef(0);
  const animSeqRef = useRef(0);
  const mutedRef = useRef(muted);
  const chatOpenRef = useRef(chatOpen);
  const noteTimerRef = useRef<number | null>(null);
  const prevWatchersRef = useRef(0);
  const hasJoinedOnceRef = useRef(false);
  const chatEndRef = useRef<HTMLDivElement | null>(null);
  const statsRecordedRoomRef = useRef<string | null>(null);
  const archivedRoomRef = useRef<string | null>(null);
  const flippedRoomRef = useRef<string | null>(null);

  mutedRef.current = muted;
  activeRoomRef.current = activeRoomCode;
  chatOpenRef.current = chatOpen;
  playerNameRef.current = playerName;
  playerAvatarRef.current = playerAvatar;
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

  useEffect(() => {
    if (claimDailyRewardIfAny()) {
      setPlayerStats((prev) => {
        const next = { ...prev, rating: prev.rating + 2 };
        savePlayerStats(next);
        return next;
      });
      flashNote('နေ့စဉ်ဆု — Rating +2');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (winner && isLive) {
      setResultModalOpen(true);
    } else {
      setResultModalOpen(false);
    }
  }, [winner, isLive]);

  // ❌ အလှည့်အလိုက် ဘုတ်လှန်တဲ့ useEffect ကို ဖျက်ထားတယ်
  //    (အခန်းဝင်တဲ့အခါ တစ်ခါပဲ Flip သတ်မှတ်တယ်)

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

  const archiveAndDownloadMatch = useCallback(
    (opts?: { roomCode?: string | null; mode?: 'solo' | 'online' }) => {
      if (history.length === 0) return;
      const mode = opts?.mode ?? playMode;
      const roomCode = opts?.roomCode ?? activeRoomCode;
      const archived: ArchivedMatch = {
        id: `match-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        title: `${mode === 'online' ? `Room #${roomCode || '?'}` : 'Solo'} — ${
          history.length
        } ရွှေ့မှု`,
        roomCode,
        mode,
        winner,
        history: [...history],
        startingTurn,
        savedAt: Date.now(),
      };
      saveMatchAsJson(archived);
      setArchivedMatches((prev) => {
        const next = [archived, ...prev];
        saveArchivedMatches(next);
        return next;
      });
      flashNote('မှတ်တမ်း JSON ဖိုင် သိမ်းလိုက်ပါပြီ။');
    },
    [activeRoomCode, flashNote, history, playMode, startingTurn, winner]
  );

  const openArchivedMatchFromFile = useCallback(
    async (file: File | null | undefined) => {
      if (!file) return;
      try {
        const match = await readMatchFromJsonFile(file);
        const snap = createInitialSnapshot();
        const lastRec = match.history[match.history.length - 1];
        setBaseSnapshot({ ...snap, turn: match.startingTurn });
        setBoard(lastRec?.boardAfter ?? snap.board);
        setTurn(lastRec ? opponentOf(lastRec.player) : match.startingTurn);
        setStartingTurn(match.startingTurn);
        startingTurnRef.current = match.startingTurn;
        setHistory(match.history);
        setReplayIndex(match.history.length);
        setWinner(match.winner);
        setLastMove(null);
        setStudyMode(true);
        setIsPlayingReplay(false);
        setActiveRoomCode(null);
        setIsLive(false);
        setPlayMode('solo');
        clearSelection();
        flashNote(`မှတ်တမ်း ပြန်ကြည့်နေသည် (${match.history.length} ရွှေ့မှု)`);
      } catch (err) {
        flashNote(err instanceof Error ? err.message : 'ဖိုင်ဖတ်၍ မရပါ။');
      }
    },
    [clearSelection, flashNote]
  );

  const openArchivedMatch = useCallback(
    (match: ArchivedMatch) => {
      setArchivesOpen(false);
      const snap = createInitialSnapshot();
      const lastRec = match.history[match.history.length - 1];
      setBaseSnapshot({ ...snap, turn: match.startingTurn });
      setBoard(lastRec?.boardAfter ?? snap.board);
      setTurn(lastRec ? opponentOf(lastRec.player) : match.startingTurn);
      setStartingTurn(match.startingTurn);
      startingTurnRef.current = match.startingTurn;
      setHistory(match.history);
      setReplayIndex(match.history.length);
      setWinner(match.winner);
      setLastMove(null);
      setStudyMode(true);
      setIsPlayingReplay(false);
      setActiveRoomCode(null);
      setIsLive(false);
      setPlayMode('solo');
      clearSelection();
      flashNote(`မှတ်တမ်း ပြန်ကြည့်နေသည် (${match.history.length} ရွှေ့မှု)`);
    },
    [clearSelection, flashNote]
  );

  const deleteArchivedMatch = useCallback((id: string) => {
    setArchivedMatches((prev) => {
      const next = prev.filter((m) => m.id !== id);
      saveArchivedMatches(next);
      return next;
    });
  }, []);

  const openViberGroup = useCallback(() => {
    if (!VIBER_GROUP_URL || VIBER_GROUP_URL.includes('YOUR_VIBER_GROUP_LINK_HERE')) {
      flashNote('Viber Group Link ကို မသတ်မှတ်ရသေးပါ။');
      return;
    }
    try {
      window.open(VIBER_GROUP_URL, '_blank', 'noopener,noreferrer');
    } catch {
      window.location.href = VIBER_GROUP_URL;
    }
  }, [flashNote]);

  const copyViberLink = useCallback(async () => {
    try {
      await navigator.clipboard.writeText(VIBER_GROUP_URL);
      flashNote('Viber Group Link ကို ကူးယူပြီးပါပြီ။');
    } catch {
      flashNote('Link ကူးယူ၍ မရပါ။');
    }
  }, [flashNote]);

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

  useEffect(() => {
    if (!winner || !isLive || !activeRoomCode) return;
    if (role !== 'W' && role !== 'B') return;
    if (statsRecordedRoomRef.current === activeRoomCode) return;
    statsRecordedRoomRef.current = activeRoomCode;

    setPlayerStats((prev) => {
      const next: PlayerStats = { ...prev, games: prev.games + 1 };
      let delta = 0;
      if (winner === 'DRAW') {
        next.draws += 1;
        next.rating = Math.max(100, next.rating + 5);
        delta = 5;
      } else if (winner === role) {
        next.wins += 1;
        next.rating += 25;
        delta = 25;
        vibrate([60, 40, 60]);
      } else {
        next.losses += 1;
        next.rating = Math.max(100, next.rating - 20);
        delta = -20;
      }
      setLastRatingDelta(delta);
      savePlayerStats(next);
      return next;
    });

    if (archivedRoomRef.current !== activeRoomCode) {
      archivedRoomRef.current = activeRoomCode;
      archiveAndDownloadMatch({ roomCode: activeRoomCode, mode: 'online' });
    }
  }, [winner, isLive, activeRoomCode, role, archiveAndDownloadMatch]);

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
      setPlayersOnline(payload.players ?? { B: false, W: false });
      setSeatNames({
        B: payload.names?.B ?? null,
        W: payload.names?.W ?? null,
      });
      setSeatAvatars({
        B: payload.avatars?.B ?? null,
        W: payload.avatars?.W ?? null,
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

      // ✅ အခန်းအသစ်ဝင်တဲ့အခါ တစ်ခါပဲ Flip သတ်မှတ်
      //    (အလှည့်တိုင်း / တစ်ဖက်ရွှေ့တိုင်း Flip မပြောင်းဘူး)
      if (flippedRoomRef.current !== payload.roomCode) {
        flippedRoomRef.current = payload.roomCode;
        if (payload.yourRole === 'B') setFlipped(true);
        else setFlipped(false);
      }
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
        avatar: playerAvatarRef.current || undefined,
      });
    };

    const handleConnect = () => {
      setMySocketId(socket.id ?? null);
      setConnectionLost(false);
      emitLobbyJoinIfNeeded();
      const target = activeRoomRef.current;
      if (target) {
        socket.emit('join-room', {
          roomCode: target,
          sessionId: getSessionId(),
          name: playerNameRef.current || undefined,
          avatar: playerAvatarRef.current || undefined,
          preferredRole: preferredRoleRef.current || undefined,
        });
      }
    };

    const handleDisconnect = () => {
      setMySocketId(null);
      setIsLive(false);
      setIsConnecting(false);
      setConnectionLost(true);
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
      setConnectionLost(true);
      setPlayersOnline({ B: false, W: false });
      setPlayMode('solo');
      flashNote('Server မရပါ။ Offline Solo mode ဖြင့် ဆက်လက်လေ့ကျင့်နိုင်ပါသည်။');
    };

    const handleLobbyJoined = (payload?: {
      socketId?: string;
      players?: LobbyPlayerItem[];
      onlineCount?: number;
      playingCount?: number;
      idleCount?: number;
    }) => {
      if (payload?.socketId) setMySocketId(payload.socketId);
      if (Array.isArray(payload?.players)) setLobbyPlayers(payload.players);
      if (typeof payload?.onlineCount === 'number') setOnlineCount(payload.onlineCount);
      if (typeof payload?.playingCount === 'number') setPlayingCount(payload.playingCount);
      if (typeof payload?.idleCount === 'number') setIdleCount(payload.idleCount);
    };

    const handleLobbyUpdate = (payload?: {
      players?: LobbyPlayerItem[];
      onlineCount?: number;
      playingCount?: number;
      idleCount?: number;
    }) => {
      if (Array.isArray(payload?.players)) {
        setLobbyPlayers(payload.players);
      }
      if (typeof payload?.onlineCount === 'number') setOnlineCount(payload.onlineCount);
      if (typeof payload?.playingCount === 'number') setPlayingCount(payload.playingCount);
      if (typeof payload?.idleCount === 'number') setIdleCount(payload.idleCount);
    };

    const handleLobbyPlayerLeft = (payload?: { name?: string }) => {
      if (payload?.name) {
        flashNote(`${payload.name} အော့ဖ်လိုင်းသွားပါပြီ။`);
      }
    };

    const handleChallengeReceived = (payload?: IncomingChallengePayload) => {
      if (!payload?.challengerSocketId) return;
      setIncomingChallenge({
        challengerSocketId: payload.challengerSocketId,
        challengerName: payload.challengerName || 'ကစားသမား',
      });
      playAlertCue('challenge');
      vibrate([140, 80, 140]);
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
      statsRecordedRoomRef.current = null;
      setHintMovesLeft(3);

      const url = new URL(window.location.href);
      url.searchParams.set('room', code);
      window.history.replaceState({}, '', url.toString());

      flashNote(`${payload?.opponentName || 'ပြိုင်ဘက်'} နဲ့ ချိတ်ဆက်နေပါပြီ...`);
      socket.emit('join-room', {
        roomCode: code,
        sessionId: getSessionId(),
        name: playerNameRef.current || undefined,
        avatar: playerAvatarRef.current || undefined,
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
      setHintTarget(null);
      if (payload.lastMove) {
        playMoveSound(payload.lastMove);
        triggerMoveAnimation(payload.lastMove, payload.board);
        vibrate(payload.lastMove.captures.length > 0 ? 30 : 15);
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
          avatar: playerAvatarRef.current || undefined,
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
    socket.on('lobby-player-left', handleLobbyPlayerLeft);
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
        avatar: loadSavedAvatar() || undefined,
      });
    }

    return () => {
      socket.off('connect', handleConnect);
      socket.off('disconnect', handleDisconnect);
      socket.off('connect_error', handleConnectError);
      socket.off('lobby-joined', handleLobbyJoined);
      socket.off('lobby-update', handleLobbyUpdate);
      socket.off('lobby-player-left', handleLobbyPlayerLeft);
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
      statsRecordedRoomRef.current = null;
      setHintMovesLeft(3);
      flippedRoomRef.current = null;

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
        avatar: playerAvatarRef.current || undefined,
        preferredRole,
      });
    },
    [roomInput]
  );

  const leaveRoom = useCallback(() => {
    if (history.length > 0 && isLive) {
      archiveAndDownloadMatch();
    }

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
    flippedRoomRef.current = null;
    setActiveRoomCode(null);
    setOpponentName(null);
    setSeatNames({ B: null, W: null });
    setSeatAvatars({ B: null, W: null });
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
    setResultModalOpen(false);
    clearRoomQueryParam();
    clearSelection();
    flashNote('Offline Solo mode သို့ ပြန်ထွက်လိုက်ပါပြီ။');
  }, [archiveAndDownloadMatch, clearSelection, flashNote, history.length, isLive]);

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
        socket.emit('lobby-join', {
          name: clean,
          sessionId: getSessionId(),
          avatar: playerAvatarRef.current || undefined,
        });
        socket.emit('lobby-set-name', { name: clean });
      }
      flashNote(`နာမည် "${clean}" ကို သိမ်းဆည်းပြီးပါပြီ။`);
    },
    [flashNote, nameInput]
  );

  const handleAvatarFileChange = useCallback(
    async (file: File | null | undefined) => {
      if (!file) return;
      if (!file.type.startsWith('image/')) {
        flashNote('ပုံဖိုင်သာ ရွေးပါ။');
        return;
      }
      if (file.size > 10 * 1024 * 1024) {
        flashNote('ပုံဆိုဒ် 10MB အောက်သာ ခွင့်ပြုပါသည်။');
        return;
      }
      try {
        const cropped = await autoCropAvatar(file, 256, 0.85);
        setPlayerAvatar(cropped);
        playerAvatarRef.current = cropped;
        saveAvatar(cropped);

        const socket = socketRef.current;
        if (socket) {
          if (!socket.connected) socket.connect();
          const cleanName = (playerNameRef.current || loadSavedPlayerName() || 'ကစားသမား').trim();
          socket.emit('lobby-join', {
            name: cleanName,
            sessionId: getSessionId(),
            avatar: cropped,
          });
          socket.emit('lobby-set-avatar', { avatar: cropped });
        }
        flashNote('ပုံကို အလိုအလျောက် ဖြတ်ပြီး သိမ်းဆည်းပြီးပါပြီ။');
      } catch {
        flashNote('ပုံကို ဖတ်၍ မရပါ။');
      }
    },
    [flashNote]
  );

  const handleOpenLobby = useCallback(() => {
    setLobbyOpen(true);
    const socket = socketRef.current;
    const savedName = (playerNameRef.current || loadSavedPlayerName() || '').trim();
    if (socket) {
      if (!socket.connected) socket.connect();
      if (savedName) {
        socket.emit('lobby-join', {
          name: savedName,
          sessionId: getSessionId(),
          avatar: playerAvatarRef.current || undefined,
        });
      }
    }
  }, []);

  const handleChallengePlayer = useCallback(
    (targetSocketId: string) => {
      const cleanName = (playerNameRef.current || loadSavedPlayerName() || '').trim();
      if (!cleanName) {
        setEditingName(true);
        flashNote('စိန်ခေါ်ရန် နာမည်အရင်ထည့်ပါ။');
        return;
      }
      const socket = socketRef.current;
      if (!socket) return;
      if (!socket.connected) socket.connect();
      socket.emit('lobby-join', {
        name: cleanName,
        sessionId: getSessionId(),
        avatar: playerAvatarRef.current || undefined,
      });
      socket.emit('challenge-player', { targetSocketId });
      setOutgoingChallengeTo(targetSocketId);
      flashNote('စိန်ခေါ်မှု ပို့လိုက်ပါပြီ...');
    },
    [flashNote]
  );

  const handleCancelChallenge = useCallback(() => {
    if (outgoingChallengeTo && socketRef.current?.connected) {
      socketRef.current.emit('cancel-challenge', { targetSocketId: outgoingChallengeTo });
    }
    setOutgoingChallengeTo(null);
  }, [outgoingChallengeTo]);

  const handleRespondChallenge = useCallback(
    (accept: boolean) => {
      if (!incomingChallenge) return;
      const socket = socketRef.current;
      if (socket?.connected) {
        socket.emit('respond-challenge', {
          challengerSocketId: incomingChallenge.challengerSocketId,
          accept,
        });
      }
      setIncomingChallenge(null);
      if (!accept) {
        flashNote('စိန်ခေါ်မှုကို ငြင်းပယ်လိုက်ပါပြီ။');
      }
    },
    [flashNote, incomingChallenge]
  );

  const handleCopyLink = useCallback(async () => {
    const code = normalizeRoomCode(activeRoomCode || roomInput) || generateRoomCode();
    const res = await shareRoom(code);
    if (res.ok) {
      setCopiedLink(true);
      flashNote(res.method === 'clipboard' ? 'ဖိတ်လင့်ခ် ကူးယူပြီးပါပြီ။' : 'ဖိတ်လင့်ခ် မျှဝေပြီးပါပြီ။');
      window.setTimeout(() => setCopiedLink(false), 1800);
    } else {
      flashNote('လင့်ခ် ကူးယူ၍ မရပါ။');
    }
  }, [activeRoomCode, flashNote, roomInput]);

  const handlePasteRoomCode = useCallback(async () => {
    try {
      const text = await navigator.clipboard.readText();
      const cleaned = normalizeRoomCode(text);
      if (!cleaned) {
        flashNote('Clipboard ထဲတွင် Room code မတွေ့ပါ။');
        return;
      }
      setRoomInput(cleaned);
      flashNote(`Room code ${cleaned} ထည့်ပြီးပါပြီ။`);
    } catch {
      flashNote('Clipboard ဖတ်ခွင့် မရပါ။');
    }
  }, [flashNote]);

  const displayedBoard = useMemo(() => {
    if (!studyMode) return board;
    if (replayIndex <= 0) return baseSnapshot.board;
    const rec = history[replayIndex - 1];
    return rec?.boardAfter ?? board;
  }, [baseSnapshot.board, board, history, replayIndex, studyMode]);

  const displayedTurn = useMemo(() => {
    if (!studyMode) return turn;
    if (replayIndex <= 0) return baseSnapshot.turn;
    const rec = history[replayIndex - 1];
    return rec ? opponentOf(rec.player) : turn;
  }, [baseSnapshot.turn, history, replayIndex, studyMode, turn]);

  const legalMoves = useMemo(() => {
    if (studyMode || winner) return [];
    return getLegalMoves(board, turn);
  }, [board, studyMode, turn, winner]);

  const hasMandatoryCapture = useMemo(
    () => legalMoves.some((m) => m.captures.length > 0),
    [legalMoves]
  );

  const canInteract = useMemo(() => {
    if (studyMode || winner || activeAnimation) return false;
    if (!isLive) return true;
    return role === 'W' || role === 'B';
  }, [activeAnimation, isLive, role, studyMode, winner]);

  const handleSquareClick = useCallback(
    (sq: number) => {
      if (!canInteract) {
        flashNote('အခုအလှည့်မှာ ရွှေ့လို့မရပါ။');
        return;
      }
      const piece = board[sq];

      if (selectedSquare === null) {
        if (!piece || pieceOwner(piece) !== turn) return;
        if (isLive && role !== turn) {
          flashNote(`ယခုအလှည့်မှာ ${turn === 'W' ? 'အဖြူ (W)' : 'အနက် (B)'} ဖြစ်ပါသည်။`);
          return;
        }
        const movesFromSq = legalMoves.filter((m) => m.from === sq);
        if (movesFromSq.length === 0) {
          flashNote(
            hasMandatoryCapture
              ? 'အတင်းစားရမယ့် အကောင်ကို အရင်ရွှေ့ပါ။'
              : 'ဒီအကောင်က ရွှေ့လို့ မရပါ။'
          );
          return;
        }
        setSelectedSquare(sq);
        setPendingPath([sq]);
        return;
      }

      if (sq === selectedSquare) {
        clearSelection();
        return;
      }

      const nextPath = pendingPath.length > 0 ? [...pendingPath, sq] : [selectedSquare, sq];
      const exactMove = legalMoves.find(
        (m) =>
          m.from === selectedSquare &&
          m.to === sq &&
          (nextPath.length <= 2 ||
            (m.path.length === nextPath.length &&
              m.path.every((p, i) => p === nextPath[i])))
      );

      if (exactMove) {
        vibrate(exactMove.captures.length > 0 ? 30 : 15);
        if (isLive && activeRoomRef.current && socketRef.current?.connected) {
          socketRef.current.emit('make-move', {
            roomCode: activeRoomRef.current,
            move: exactMove,
            expectedVersion: versionRef.current,
          });
          clearSelection();
          setHintTarget(null);
          return;
        }

        const nextBoard = applyMove(board, exactMove);
        const nextTurn = opponentOf(turn);
        const nextWinner = evaluateWinner(nextBoard, nextTurn);
        const record: MoveRecord = {
          ply: history.length + 1,
          player: turn,
          move: exactMove,
          notation: `${exactMove.from}-${exactMove.to}`,
          boardAfter: cloneBoard(nextBoard),
          timestamp: Date.now(),
        };

        setBoard(nextBoard);
        setTurn(nextTurn);
        setWinner(nextWinner);
        setLastMove(exactMove);
        setHistory((prev) => [...prev, record]);
        setReplayIndex(history.length + 1);
        clearSelection();
        setHintTarget(null);
        playMoveSound(exactMove);
        triggerMoveAnimation(exactMove, nextBoard);
        return;
      }

      const prefixMatches = legalMoves.some(
        (m) =>
          m.from === selectedSquare &&
          m.path.length > nextPath.length &&
          nextPath.every((p, i) => m.path[i] === p)
      );
      if (prefixMatches) {
        setPendingPath(nextPath);
        return;
      }

      if (piece && pieceOwner(piece) === turn) {
        const movesFromSq = legalMoves.filter((m) => m.from === sq);
        if (movesFromSq.length > 0) {
          setSelectedSquare(sq);
          setPendingPath([sq]);
          return;
        }
        flashNote(
          hasMandatoryCapture
            ? 'အတင်းစားရမယ့် အကောင်ကို အရင်ရွှေ့ပါ။'
            : 'ဒီအကောင်က ရွှေ့လို့ မရပါ။'
        );
        return;
      }

      const matched = findMatchingLegalMove(board, turn, { from: selectedSquare, to: sq });
      if (matched && !isLive) {
        const nextBoard = applyMove(board, matched);
        const nextTurn = opponentOf(turn);
        const nextWinner = evaluateWinner(nextBoard, nextTurn);
        const record: MoveRecord = {
          ply: history.length + 1,
          player: turn,
          move: matched,
          notation: `${matched.from}-${matched.to}`,
          boardAfter: cloneBoard(nextBoard),
          timestamp: Date.now(),
        };
        setBoard(nextBoard);
        setTurn(nextTurn);
        setWinner(nextWinner);
        setLastMove(matched);
        setHistory((prev) => [...prev, record]);
        setReplayIndex(history.length + 1);
        clearSelection();
        setHintTarget(null);
        playMoveSound(matched);
        triggerMoveAnimation(matched, nextBoard);
      } else {
        flashNote('ရွှေ့မှု မမှန်ကန်ပါ။ ထပ်စမ်းကြည့်ပါ။');
        clearSelection();
      }
    },
    [
      board,
      canInteract,
      clearSelection,
      flashNote,
      hasMandatoryCapture,
      history.length,
      isLive,
      legalMoves,
      pendingPath,
      playMoveSound,
      role,
      selectedSquare,
      triggerMoveAnimation,
      turn,
    ]
  );

  const handleHint = useCallback(() => {
    if (studyMode || winner) return;
    if (hintMovesLeft <= 0) {
      flashNote('အကြံပြုချက် ကုန်သွားပါပြီ။');
      return;
    }
    if (legalMoves.length === 0) {
      flashNote('ရွှေ့လို့ရတဲ့ အကောင် မရှိပါ။');
      return;
    }
    const capture = legalMoves.find((m) => m.captures.length > 0);
    const chosen = capture || legalMoves[0];
    setHintTarget({ from: chosen.from, to: chosen.to });
    if (isLive) {
      setHintMovesLeft((n) => Math.max(0, n - 1));
    }
    flashNote(
      `အကြံပြုချက်: ${chosen.from} → ${chosen.to}${chosen.captures.length > 0 ? ' (စားမယ်)' : ''}`
    );
  }, [flashNote, hintMovesLeft, isLive, legalMoves, studyMode, winner]);

  const handleReset = useCallback(() => {
    if (history.length > 0 && !isLive) {
      archiveAndDownloadMatch({ mode: 'solo', roomCode: null });
    }

    if (isLive && activeRoomRef.current && socketRef.current?.connected) {
      socketRef.current.emit('reset-room', { roomCode: activeRoomRef.current });
      return;
    }
    const nextStarter: PlayerColor = startingTurnRef.current === 'W' ? 'B' : 'W';
    const snap = createInitialSnapshot();
    setStartingTurn(nextStarter);
    startingTurnRef.current = nextStarter;
    setBaseSnapshot({ ...snap, turn: nextStarter });
    setBoard(snap.board);
    setTurn(nextStarter);
    setWinner(null);
    setLastMove(null);
    setHistory([]);
    setReplayIndex(0);
    setIsPlayingReplay(false);
    setStudyMode(false);
    setHintTarget(null);
    clearSelection();
    try {
      localStorage.removeItem(SOLO_SAVE_KEY);
    } catch {
      // Ignore storage errors
    }
  }, [archiveAndDownloadMatch, clearSelection, history.length, isLive]);

  const handleRematch = useCallback(() => {
    if (history.length > 0) {
      archiveAndDownloadMatch({ roomCode: activeRoomCode, mode: 'online' });
    }
    if (isLive && socketRef.current?.connected) {
      socketRef.current.emit('rematch');
      setResultModalOpen(false);
      statsRecordedRoomRef.current = null;
      flashNote('Rematch တောင်းဆိုလိုက်ပါပြီ။');
    } else {
      handleReset();
      setResultModalOpen(false);
    }
  }, [activeRoomCode, archiveAndDownloadMatch, flashNote, handleReset, history.length, isLive]);

  useEffect(() => {
    if (!isPlayingReplay || history.length === 0) return;
    const timer = window.setInterval(() => {
      setReplayIndex((prev) => {
        if (prev >= history.length) {
          setIsPlayingReplay(false);
          return prev;
        }
        return prev + 1;
      });
    }, 650);
    return () => window.clearInterval(timer);
  }, [history.length, isPlayingReplay]);

  const handleSendChat = useCallback((text: string) => {
    const code = activeRoomRef.current;
    const socket = socketRef.current;
    if (!code || !socket?.connected) return;
    const clean = text.trim().slice(0, 300);
    if (!clean) return;
    socket.emit('chat-message', {
      id: `msg-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      roomCode: code,
      text: clean,
    });
  }, []);

  const canReset = useMemo(() => {
    if (isLive) return role === 'W' || role === 'B';
    return history.length > 0 || winner !== null;
  }, [history.length, isLive, role, winner]);

  const outgoingTargetName = useMemo(
    () => lobbyPlayers.find((p) => p.socketId === outgoingChallengeTo)?.name || 'ကစားသမား',
    [lobbyPlayers, outgoingChallengeTo]
  );

  const myAvatarForSeat = useMemo(() => {
    if (role === 'B') return seatAvatars.B || playerAvatar;
    if (role === 'W') return seatAvatars.W || playerAvatar;
    return null;
  }, [playerAvatar, role, seatAvatars]);

  const rankInfo = useMemo(() => getRankInfo(playerStats.rating), [playerStats.rating]);

  const isMyTurnIndicator = useMemo(() => {
    if (!isLive) return true;
    return displayedTurn === role;
  }, [displayedTurn, isLive, role]);

  return (
    <div
      lang="my"
      className="damas-safe-shell mm-unicode min-h-dvh bg-[#140c07] text-[#f8eedf] selection:bg-amber-400/30"
    >
      <div className="mx-auto flex w-full max-w-[1160px] flex-col gap-3">
        <RoomBar
          roomInput={roomInput}
          onRoomInputChange={setRoomInput}
          onJoinRoom={() => joinRoom()}
          onLeaveRoom={leaveRoom}
          onOpenLobby={handleOpenLobby}
          onCopyLink={() => void handleCopyLink()}
          onPasteRoomCode={() => void handlePasteRoomCode()}
          onSelectRecentRoom={(code) => joinRoom(code)}
          recentRooms={recentRooms}
          copiedLink={copiedLink}
          isLive={isLive}
          isConnecting={isConnecting}
          role={role}
          turn={displayedTurn}
          watchers={watchers}
          activeRoomCode={activeRoomCode}
          unreadChatCount={unreadChatCount}
          onToggleChat={() => {
            setChatOpen((o) => !o);
            setUnreadChatCount(0);
          }}
          whiteOnline={playersOnline.W}
          blackOnline={playersOnline.B}
          whiteName={seatNames.W}
          blackName={seatNames.B}
          onlineCount={onlineCount}
        />

        {connectionLost && (
          <div className="mx-auto w-full max-w-[680px] rounded-lg border border-rose-400/40 bg-rose-950/60 px-3 py-1.5 text-center text-[11px] text-rose-200">
            ချိတ်ဆက်မှု ပြတ်တောက်နေသည် — ပြန်ချိတ်နေသည်...
          </div>
        )}

        <div className="mx-auto flex w-full max-w-[680px] items-center justify-between gap-2">
          <div
            className={`rounded-full border px-3 py-1 text-[11px] font-semibold ${
              winner
                ? 'border-amber-400/40 bg-amber-950/50 text-amber-200'
                : isMyTurnIndicator
                  ? 'border-emerald-400/40 bg-emerald-950/50 text-emerald-200'
                  : 'border-rose-400/40 bg-rose-950/50 text-rose-200'
            }`}
          >
            {winner
              ? winner === 'DRAW'
                ? 'သရေပွဲ'
                : `${winner === 'W' ? 'အဖြူ (W)' : 'အနက် (B)'} အနိုင်ရ`
              : isLive
                ? isMyTurnIndicator
                  ? 'သင့်အလှည့်!'
                  : 'ပြိုင်ဘက်အလှည့်...'
                : `အလှည့်: ${displayedTurn === 'W' ? 'အဖြူ (W)' : 'အနက် (B)'}`}
          </div>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={handleHint}
              disabled={studyMode || Boolean(winner)}
              className="rounded-lg border border-amber-400/40 bg-[#24160e] px-2.5 py-1 text-[11px] font-semibold text-amber-200 hover:bg-[#342116] disabled:opacity-40 cursor-pointer"
            >
              အကြံပေးပါ {isLive ? `(${hintMovesLeft})` : ''}
            </button>
            <button
              type="button"
              onClick={() => setRulesOpen(true)}
              className="rounded-lg border border-[#d9a758]/30 bg-[#24160e] px-2.5 py-1 text-[11px] font-semibold text-[#e9d7bc] hover:bg-[#342116] cursor-pointer"
            >
              စည်းမျဉ်း ?
            </button>
          </div>
        </div>

        {isLive && (seatNames.B || seatNames.W || seatAvatars.B || seatAvatars.W || myAvatarForSeat) && (
          <div className="mx-auto flex w-full max-w-[680px] items-center justify-between gap-2 rounded-xl border border-[#d9a758]/25 bg-[#1a100a] px-3 py-2">
            <div className="flex min-w-0 items-center gap-2">
              <div
                className={`flex h-10 w-10 shrink-0 items-center justify-center overflow-hidden rounded-full border-2 ${
                  displayedTurn === 'B' ? 'border-amber-400 shadow-[0_0_12px_rgba(251,191,36,0.6)]' : 'border-[#d9a758]/30'
                } bg-[#24160e]`}
              >
                {seatAvatars.B || (role === 'B' && playerAvatar) ? (
                  <img
                    src={seatAvatars.B || playerAvatar}
                    alt="B"
                    className="h-full w-full object-cover"
                  />
                ) : (
                  <span className="text-sm font-bold text-amber-300">B</span>
                )}
              </div>
              <div className="min-w-0">
                <div className="text-[10px] text-[#cbb9a2]">အနက် (B)</div>
                <div className="truncate text-xs font-semibold text-[#f8eedf]">
                  {seatNames.B || (role === 'B' ? playerName || 'သင်' : 'စောင့်နေသည်...')}
                </div>
                {role === 'B' && (
                  <div className={`truncate text-[10px] font-medium ${rankInfo.color}`}>
                    {rankInfo.label} · {playerStats.rating}
                  </div>
                )}
              </div>
            </div>

            <div className="shrink-0 text-center">
              <span className="bg-gradient-to-b from-amber-300 to-amber-600 bg-clip-text text-lg font-extrabold italic text-transparent drop-shadow">
                VS
              </span>
            </div>

            <div className="flex min-w-0 items-center justify-end gap-2">
              <div className="min-w-0 text-right">
                <div className="text-[10px] text-[#cbb9a2]">အဖြူ (W)</div>
                <div className="truncate text-xs font-semibold text-[#f8eedf]">
                  {seatNames.W || (role === 'W' ? playerName || 'သင်' : 'စောင့်နေသည်...')}
                </div>
                {role === 'W' && (
                  <div className={`truncate text-[10px] font-medium ${rankInfo.color}`}>
                    {rankInfo.label} · {playerStats.rating}
                  </div>
                )}
              </div>
              <div
                className={`flex h-10 w-10 shrink-0 items-center justify-center overflow-hidden rounded-full border-2 ${
                  displayedTurn === 'W' ? 'border-amber-400 shadow-[0_0_12px_rgba(251,191,36,0.6)]' : 'border-[#d9a758]/30'
                } bg-[#24160e]`}
              >
                {seatAvatars.W || (role === 'W' && playerAvatar) ? (
                  <img
                    src={seatAvatars.W || playerAvatar}
                    alt="W"
                    className="h-full w-full object-cover"
                  />
                ) : (
                  <span className="text-sm font-bold text-amber-300">W</span>
                )}
              </div>
            </div>
          </div>
        )}

        {activeGolpeLabel && (
          <div className="rounded-lg border border-amber-400/30 bg-[#2b1c12] px-3 py-1.5 text-xs text-amber-200">
            လေ့ကျင့်ခန်း: {activeGolpeLabel}
          </div>
        )}

        <main className="grid w-full grid-cols-1 items-start gap-3 lg:grid-cols-[minmax(0,1fr)_340px]">
          <div className="relative flex w-full items-center justify-center">
            <Board
              board={displayedBoard}
              flipped={flipped}
              canInteract={canInteract}
              selectedSquare={selectedSquare}
              pendingPath={pendingPath}
              legalMoves={legalMoves}
              lastMove={lastMove}
              hasMandatoryCapture={hasMandatoryCapture}
              activeAnimation={activeAnimation}
              onAnimationEnd={handleAnimationEnd}
              onSquareClick={handleSquareClick}
            />
          </div>

          <SidePanel
            board={displayedBoard}
            turn={displayedTurn}
            winner={winner}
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
            onToggleFlip={() => {
              if (isLive) return; // Online မှာ Flip ခလုတ် အလုပ်မလုပ်
              setFlipped((f) => !f);
            }}
            onToggleMute={() => setMuted((m) => !m)}
            onReset={handleReset}
            onToggleStudyMode={() => {
              setIsPlayingReplay(false);
              setStudyMode((s) => {
                const next = !s;
                if (next) setReplayIndex(history.length);
                return next;
              });
            }}
            onSelectReplayIndex={(idx) => {
              setIsPlayingReplay(false);
              setStudyMode(true);
              setReplayIndex(idx);
            }}
            onTogglePlayReplay={() => {
              setStudyMode(true);
              setIsPlayingReplay((p) => {
                if (!p && replayIndex >= history.length) {
                  setReplayIndex(0);
                }
                return !p;
              });
            }}
            onOpenChat={() => {
              setChatOpen(true);
              setUnreadChatCount(0);
            }}
            onCloseChat={() => setChatOpen(false)}
            onSendChat={handleSendChat}
            statusNote={
              statusNote || (opponentName && isLive ? `ပြိုင်ဘက်: ${opponentName}` : null)
            }
          />
        </main>
      </div>

      {tutorialOpen && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/80 p-4">
          <div className="teak-panel w-full max-w-md rounded-2xl border border-amber-400/40 p-4 shadow-2xl">
            <h2 className="text-base font-bold text-amber-300">ကျားကွက်၃၂ သို့ ကြိုဆိုပါသည်</h2>
            <p className="mt-1 text-[11px] text-[#cbb9a2]">
              အသစ်စသူများအတွက် သင်ခန်းစာ ({tutorialStep + 1}/4)
            </p>

            {tutorialStep === 0 && (
              <div className="mt-3 text-sm text-[#f8eedf]">
                <p>၁။ သင့်အကောင်ကို နှိပ်ပြီး ရွှေ့လို့ရတဲ့ ကွက်ကို နှိပ်ပါ။</p>
                <p className="mt-2 text-xs text-[#cbb9a2]">
                  အစိမ်းရောင်အစက်က ရွှေ့လို့ရတဲ့ကွက်၊ အနီရောင်အစက်က စားလို့ရတဲ့ကွက် ဖြစ်သည်။
                </p>
              </div>
            )}
            {tutorialStep === 1 && (
              <div className="mt-3 text-sm text-[#f8eedf]">
                <p>၂။ အတင်းစားရမယ့် အကောင်ကို အနီရောင်နဲ့ ပြထားတယ်။</p>
                <p className="mt-2 text-xs text-[#cbb9a2]">
                  စားလို့ရတဲ့ အကောင်ရှိရင် မဖြစ်မနေ စားရမည်။
                </p>
              </div>
            )}
            {tutorialStep === 2 && (
              <div className="mt-3 text-sm text-[#f8eedf]">
                <p>၃။ နောက်ဆုံးတန်းရောက်ရင် ဘုရင်ဖြစ်ပြီး နှစ်ဖက်လုံးရွှေ့နိုင်တယ်။</p>
                <p className="mt-2 text-xs text-[#cbb9a2]">
                  အားလုံးပါပြီ — ကစားရန် အဆင်သင့်ဖြစ်ပါပြီ!
                </p>
              </div>
            )}
            {tutorialStep === 3 && (
              <div className="mt-3 text-sm text-[#f8eedf]">
                <p>၄။ အွန်လိုင်းမှာ ကစားချင်ရင် "စုရပ်" ကို နှိပ်ပြီး ကစားဖော်ရှာပါ။</p>
                <p className="mt-2 text-xs text-[#cbb9a2]">
                  အကူအညီလိုရင် Viber Group မှာ မေးနိုင်ပါတယ်။
                </p>
              </div>
            )}

            <div className="mt-4 flex items-center justify-between gap-2">
              <button
                type="button"
                onClick={() => {
                  markTutorialSeen();
                  setTutorialOpen(false);
                }}
                className="text-[11px] text-[#cbb9a2] underline-offset-2 hover:underline cursor-pointer"
              >
                ကျော်မယ်
              </button>
              <button
                type="button"
                onClick={() => {
                  if (tutorialStep >= 3) {
                    markTutorialSeen();
                    setTutorialOpen(false);
                  } else {
                    setTutorialStep((s) => s + 1);
                  }
                }}
                className="rounded-lg bg-gradient-to-b from-amber-500 to-amber-600 px-4 py-1.5 text-xs font-semibold text-[#23150b] hover:from-amber-400 hover:to-amber-500 cursor-pointer"
              >
                {tutorialStep >= 3 ? 'စတင်ကစားမယ်' : 'နောက်တစ်ဆင့်'}
              </button>
            </div>
          </div>
        </div>
      )}

      {gettingStartedOpen && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/80 p-4">
          <div className="teak-panel max-h-[88dvh] w-full max-w-md overflow-y-auto rounded-2xl border border-[#d9a758]/40 p-4 shadow-2xl">
            <div className="flex items-center justify-between">
              <h2 className="text-base font-bold text-amber-300">App စတင်အသုံးပြုပုံ</h2>
              <button
                type="button"
                onClick={() => setGettingStartedOpen(false)}
                className="rounded-lg border border-[#d9a758]/30 bg-[#24160e] px-2.5 py-1 text-xs text-[#e9d7bc] cursor-pointer"
              >
                ပိတ်မယ်
              </button>
            </div>
            <div className="mt-3 space-y-2.5">
              {GETTING_STARTED_STEPS.map((step, idx) => (
                <div
                  key={idx}
                  className="rounded-xl border border-[#d9a758]/20 bg-[#1a100a] p-3"
                >
                  <div className="text-xs font-semibold text-amber-300">{step.title}</div>
                  <p className="mt-1 text-[11px] leading-relaxed text-[#cbb9a2]">{step.body}</p>
                </div>
              ))}
            </div>
            <div className="mt-4 flex items-center justify-between gap-2">
              <button
                type="button"
                onClick={() => {
                  setGettingStartedOpen(false);
                  setRulesOpen(true);
                }}
                className="text-[11px] text-amber-300 underline-offset-2 hover:underline cursor-pointer"
              >
                စည်းမျဉ်းများ ကြည့်မယ်
              </button>
              <button
                type="button"
                onClick={() => setGettingStartedOpen(false)}
                className="rounded-lg bg-gradient-to-b from-amber-500 to-amber-600 px-4 py-1.5 text-xs font-semibold text-[#23150b] hover:from-amber-400 hover:to-amber-500 cursor-pointer"
              >
                နားလည်ပါပြီ
              </button>
            </div>
          </div>
        </div>
      )}

      {rulesOpen && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/80 p-4">
          <div className="teak-panel max-h-[88dvh] w-full max-w-md overflow-y-auto rounded-2xl border border-[#d9a758]/40 p-4 shadow-2xl">
            <div className="flex items-center justify-between">
              <h2 className="text-base font-bold text-amber-300">ကျားကွက်၃၂ စည်းမျဉ်းများ</h2>
              <button
                type="button"
                onClick={() => setRulesOpen(false)}
                className="rounded-lg border border-[#d9a758]/30 bg-[#24160e] px-2.5 py-1 text-xs text-[#e9d7bc] cursor-pointer"
              >
                ပိတ်မယ်
              </button>
            </div>
            <ul className="mt-3 space-y-2 text-xs text-[#f8eedf]">
              <li>• အကောင်များသည် ထောင့်ဖြတ်အတိုင်း ရွှေ့ရသည်။</li>
              <li>• စားလို့ရတဲ့ အကောင်ရှိရင် မဖြစ်မနေ စားရမည် (အတင်းစားရမယ်)။</li>
              <li>• နောက်ဆုံးတန်းရောက်ရင် ဘုရင်ဖြစ်ပြီး နှစ်ဖက်လုံးရွှေ့နိုင်သည်။</li>
              <li>• ပြိုင်ဘက်အကောင်အားလုံး ကုန်သွားရင် အနိုင်ရသည်။</li>
              <li>• ရွှေ့လို့မရတဲ့အခြေအနေ ရောက်ရင် ရှုံးသည်။</li>
            </ul>
          </div>
        </div>
      )}

      {resultModalOpen && winner && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/80 p-4">
          <div className="teak-panel w-full max-w-sm rounded-2xl border border-amber-400/45 p-4 text-center shadow-2xl">
            <h2 className="text-lg font-bold text-amber-300">
              {winner === 'DRAW'
                ? '🤝 သရေပွဲ'
                : winner === role
                  ? '🎉 သင်အနိုင်ရပါပြီ!'
                  : '😢 ရှုံးသွားပါပြီ'}
            </h2>
            <p className="mt-2 text-xs text-[#f8eedf]">
              Rating ပြောင်းလဲမှု: {lastRatingDelta >= 0 ? `+${lastRatingDelta}` : lastRatingDelta}
            </p>
            <div className="mt-4 flex flex-col gap-2">
              <button
                type="button"
                onClick={() => archiveAndDownloadMatch()}
                className="w-full rounded-lg bg-gradient-to-b from-emerald-500 to-emerald-700 py-2 text-xs font-semibold text-white hover:from-emerald-400 hover:to-emerald-600 cursor-pointer"
              >
                💾 မှတ်တမ်း သိမ်းမယ် (JSON)
              </button>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setResultModalOpen(false);
                    leaveRoom();
                  }}
                  className="flex-1 rounded-lg border border-[#d9a758]/30 bg-[#24160e] py-2 text-xs font-semibold text-[#e9d7bc] hover:bg-[#342116] cursor-pointer"
                >
                  ထွက်မယ်
                </button>
                <button
                  type="button"
                  onClick={handleRematch}
                  className="flex-1 rounded-lg bg-gradient-to-b from-amber-500 to-amber-600 py-2 text-xs font-semibold text-[#23150b] hover:from-amber-400 hover:to-amber-500 cursor-pointer"
                >
                  ပြန်ကစားမယ်
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {lobbyOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-2 backdrop-blur-xs sm:p-3">
          <div className="teak-panel flex h-[92dvh] max-h-[92dvh] w-full max-w-md flex-col gap-2 overflow-hidden rounded-2xl border border-[#d9a758]/35 p-3 shadow-2xl sm:gap-3 sm:p-4">
            <div className="flex shrink-0 items-center justify-between border-b border-[#d9a758]/20 pb-2">
              <div>
                <h2 className="text-sm font-bold text-[#f8eedf]">ကစားဖော်ရှာခန်း (စုရပ်)</h2>
                <p className="text-[10px] text-[#cbb9a2] sm:text-[11px]">
                  လိုင်းပေါ် {onlineCount} ဦး · ကစားနေ {playingCount} · အားနေ {idleCount}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setLobbyOpen(false)}
                className="rounded-lg border border-[#d9a758]/25 bg-[#24160e] px-2.5 py-1 text-xs text-[#e9d7bc] hover:bg-[#342116] cursor-pointer"
              >
                ပိတ်မယ်
              </button>
            </div>

            <button
              type="button"
              onClick={() => setGettingStartedOpen(true)}
              className="w-full shrink-0 rounded-lg border border-amber-400/40 bg-[#2b1c12] px-2.5 py-1.5 text-left text-[11px] font-semibold text-amber-200 hover:bg-[#3d281b] cursor-pointer"
            >
              📖 App စတင်အသုံးပြုပုံ
            </button>

            <div className="flex shrink-0 items-center gap-1.5">
              <label className="flex-1 cursor-pointer rounded-lg border border-sky-400/40 bg-[#1a2430] px-2.5 py-1.5 text-center text-[11px] font-semibold text-sky-200 hover:bg-[#243040]">
                📥 မှတ်တမ်း ဖိုင်တင်မယ်
                <input
                  type="file"
                  accept="application/json,.json"
                  className="hidden"
                  onChange={(e) => {
                    void openArchivedMatchFromFile(e.target.files?.[0]);
                    e.currentTarget.value = '';
                  }}
                />
              </label>
              <button
                type="button"
                onClick={() => setArchivesOpen(true)}
                className="flex-1 rounded-lg border border-amber-400/40 bg-[#2b1c12] px-2.5 py-1.5 text-[11px] font-semibold text-amber-200 hover:bg-[#3d281b] cursor-pointer"
              >
                📂 မှတ်တမ်းများ ({archivedMatches.length})
              </button>
            </div>

            <button
              type="button"
              onClick={() => archiveAndDownloadMatch()}
              disabled={history.length === 0}
              className="w-full shrink-0 rounded-lg bg-gradient-to-b from-emerald-500 to-emerald-700 px-2.5 py-1.5 text-center text-[11px] font-semibold text-white hover:from-emerald-400 hover:to-emerald-600 disabled:cursor-not-allowed disabled:opacity-40 cursor-pointer"
            >
              💾 မှတ်တမ်း သိမ်းမယ် (JSON){history.length > 0 ? ` — ${history.length} ရွှေ့မှု` : ''}
            </button>

            <div className="shrink-0 rounded-xl border border-[#d9a758]/20 bg-[#1a100a] p-2.5">
              <div className="flex items-center gap-2.5">
                <label className="relative flex h-11 w-11 shrink-0 cursor-pointer items-center justify-center overflow-hidden rounded-full border-2 border-[#d9a758]/40 bg-[#24160e] hover:border-amber-400">
                  {playerAvatar ? (
                    <img src={playerAvatar} alt="avatar" className="h-full w-full object-cover" />
                  ) : (
                    <span className="text-[9px] text-[#cbb9a2]">ပုံတင်</span>
                  )}
                  <input
                    type="file"
                    accept="image/*"
                    className="absolute inset-0 cursor-pointer opacity-0"
                    onChange={(e) => {
                      void handleAvatarFileChange(e.target.files?.[0]);
                      e.currentTarget.value = '';
                    }}
                  />
                </label>
                <div className="min-w-0 flex-1">
                  {!editingName && playerName ? (
                    <div className="flex items-center justify-between gap-2">
                      <div className="min-w-0 text-xs">
                        <span className="text-[#cbb9a2]">နာမည်: </span>
                        <span className="font-semibold text-amber-300">{playerName}</span>
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          setNameInput(playerName);
                          setEditingName(true);
                        }}
                        className="rounded-lg border border-[#d9a758]/30 bg-[#2b1c12] px-2 py-0.5 text-[11px] font-medium text-[#f3dfb8] hover:bg-[#3d281b] cursor-pointer"
                      >
                        ပြင်မယ်
                      </button>
                    </div>
                  ) : (
                    <form
                      onSubmit={(e) => {
                        e.preventDefault();
                        handleSavePlayerName(nameInput);
                      }}
                      className="flex items-center gap-1.5"
                    >
                      <input
                        type="text"
                        value={nameInput}
                        onChange={(e) => setNameInput(e.target.value)}
                        placeholder="သင့်နာမည်..."
                        maxLength={24}
                        className="h-8 min-w-0 flex-1 rounded-lg border border-[#d9a758]/30 bg-[#140c07] px-2.5 text-xs text-[#f8eedf] placeholder:text-[#8f7962] focus:border-amber-400 focus:outline-none"
                      />
                      <button
                        type="submit"
                        className="h-8 shrink-0 rounded-lg bg-gradient-to-b from-amber-500 to-amber-600 px-2.5 text-[11px] font-semibold text-[#23150b] hover:from-amber-400 hover:to-amber-500 cursor-pointer"
                      >
                        သိမ်း
                      </button>
                    </form>
                  )}
                  <p className="mt-0.5 text-[9px] text-[#9e8973]">
                    ပုံတင်ရင် 256×256 အလိုအလျောက် ဖြတ်မယ်
                  </p>
                </div>
              </div>
            </div>

            <div className="shrink-0 rounded-xl border border-amber-400/25 bg-[#1a100a] p-2.5">
              <div className="flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <div className="text-[11px] font-semibold text-[#f8eedf]">
                    သင့်စွမ်းရည် ({rankInfo.label})
                  </div>
                  <div className={`text-[10px] font-bold ${rankInfo.color}`}>
                    Rating: {playerStats.rating} pts
                  </div>
                </div>
                <div className="flex shrink-0 gap-1.5 text-[9px]">
                  <span className="rounded-md border border-emerald-400/30 bg-emerald-950/50 px-1.5 py-0.5 text-emerald-300">
                    နိုင် {playerStats.wins}
                  </span>
                  <span className="rounded-md border border-rose-400/30 bg-rose-950/50 px-1.5 py-0.5 text-rose-300">
                    ရှုံး {playerStats.losses}
                  </span>
                  <span className="rounded-md border border-amber-400/30 bg-amber-950/50 px-1.5 py-0.5 text-amber-300">
                    သရေ {playerStats.draws}
                  </span>
                </div>
              </div>
            </div>

            <div className="shrink-0 rounded-xl border border-purple-400/30 bg-[#1c1324] p-2.5">
              <div className="flex items-center justify-between gap-2">
                <div className="flex min-w-0 items-center gap-1.5">
                  <span className="inline-block h-2 w-2 shrink-0 rounded-full bg-purple-500" />
                  <span className="truncate text-[11px] font-semibold text-[#f8eedf]">
                    Viber Group ဖိတ်ခေါ်ချက်
                  </span>
                </div>
                <div className="flex shrink-0 items-center gap-1">
                  <button
                    type="button"
                    onClick={() => void copyViberLink()}
                    className="rounded-md border border-purple-400/40 bg-[#24160e] px-2 py-0.5 text-[10px] font-semibold text-purple-200 hover:bg-[#342116] cursor-pointer"
                  >
                    ကူးမယ်
                  </button>
                  <button
                    type="button"
                    onClick={openViberGroup}
                    className="rounded-md bg-gradient-to-b from-purple-500 to-purple-700 px-2 py-0.5 text-[10px] font-semibold text-white hover:from-purple-400 hover:to-purple-600 cursor-pointer"
                  >
                    ဝင်မယ်
                  </button>
                </div>
              </div>
            </div>

            {outgoingChallengeTo && (
              <div className="flex shrink-0 items-center justify-between gap-2 rounded-xl border border-amber-400/40 bg-[#362213] px-2.5 py-1.5 text-[11px] text-amber-200">
                <span className="truncate">
                  {outgoingTargetName} ကို စိန်ခေါ်နေသည်... ({challengeSecondsLeft}s)
                </span>
                <button
                  type="button"
                  onClick={handleCancelChallenge}
                  className="shrink-0 rounded-md bg-[#23150b] px-2 py-0.5 text-[10px] font-semibold text-amber-300 hover:bg-[#140c07] cursor-pointer"
                >
                  ဖျက်မယ်
                </button>
              </div>
            )}

            <div className="damas-scroll min-h-[180px] flex-1 overflow-y-auto rounded-xl border border-[#d9a758]/20 bg-[#1a100a] p-2">
              <div className="mb-1.5 flex items-center justify-between px-0.5">
                <span className="text-[11px] font-semibold text-amber-300">
                  ကစားသမားစာရင်း ({lobbyPlayers.length})
                </span>
                <span className="text-[9px] text-[#9e8973]">အားနေသူကို စိန်ခေါ်နိုင်သည်</span>
              </div>

              {lobbyPlayers.length === 0 ? (
                <div className="flex h-full min-h-[140px] items-center justify-center text-center text-xs text-[#9e8973]">
                  လက်ရှိ စုရပ်ထဲ ကစားသမား မရှိသေးပါ။
                </div>
              ) : (
                <div className="flex flex-col gap-1.5">
                  {lobbyPlayers.map((p) => {
                    const isMe = p.socketId === mySocketId;
                    const canChallenge = !isMe && p.status === 'idle' && !outgoingChallengeTo;
                    const pAvatar =
                      (p as unknown as { avatar?: string | null }).avatar ||
                      (isMe ? playerAvatar : '');
                    return (
                      <div
                        key={p.socketId}
                        className="flex items-center justify-between gap-2 rounded-lg border border-[#d9a758]/15 bg-[#24160e] px-2.5 py-2 text-xs"
                      >
                        <div className="flex min-w-0 items-center gap-2">
                          <div className="flex h-9 w-9 shrink-0 items-center justify-center overflow-hidden rounded-full border border-[#d9a758]/30 bg-[#140c07]">
                            {pAvatar ? (
                              <img src={pAvatar} alt={p.name} className="h-full w-full object-cover" />
                            ) : (
                              <span className="text-[10px] font-bold text-amber-300">
                                {(p.name || '?').slice(0, 1).toUpperCase()}
                              </span>
                            )}
                          </div>
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5">
                              <span
                                className={`h-2 w-2 rounded-full ${
                                  p.status === 'idle' ? 'bg-emerald-400' : 'bg-amber-400'
                                }`}
                              />
                              <span className="truncate font-semibold text-[#f8eedf]">
                                {p.name}
                                {isMe ? ' (သင်)' : ''}
                              </span>
                            </div>
                            <p className="mt-0.5 text-[10px] text-[#cbb9a2]">
                              {p.status === 'idle'
                                ? 'အားနေသည် (စိန်ခေါ်နိုင်)'
                                : `ကစားနေသည်${p.roomCode ? ` · #${p.roomCode}` : ''}`}
                            </p>
                          </div>
                        </div>

                        {!isMe && (
                          <button
                            type="button"
                            disabled={!canChallenge}
                            onClick={() => handleChallengePlayer(p.socketId)}
                            className="shrink-0 rounded-lg bg-gradient-to-b from-amber-500 to-amber-600 px-3 py-1.5 text-[11px] font-semibold text-[#23150b] transition-opacity disabled:cursor-not-allowed disabled:opacity-40 cursor-pointer"
                          >
                            {p.status === 'idle' ? 'စိန်ခေါ်မယ်' : 'ကစားနေ'}
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {archivesOpen && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/80 p-4">
          <div className="teak-panel max-h-[88dvh] w-full max-w-md overflow-y-auto rounded-2xl border border-amber-400/40 p-4 shadow-2xl">
            <div className="flex items-center justify-between">
              <h2 className="text-base font-bold text-amber-300">မှတ်တမ်းများ (Backup)</h2>
              <button
                type="button"
                onClick={() => setArchivesOpen(false)}
                className="rounded-lg border border-[#d9a758]/30 bg-[#24160e] px-2.5 py-1 text-xs text-[#e9d7bc] cursor-pointer"
              >
                ပိတ်မယ်
              </button>
            </div>

            {archivedMatches.length === 0 ? (
              <div className="mt-4 rounded-xl border border-[#d9a758]/20 bg-[#1a100a] p-4 text-center text-xs text-[#9e8973]">
                သိမ်းထားတဲ့ မှတ်တမ်း မရှိသေးပါ။
              </div>
            ) : (
              <div className="mt-3 flex flex-col gap-2">
                {archivedMatches.map((m) => (
                  <div
                    key={m.id}
                    className="rounded-xl border border-[#d9a758]/20 bg-[#1a100a] p-3"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="min-w-0">
                        <div className="truncate text-xs font-semibold text-[#f8eedf]">
                          {m.title}
                        </div>
                        <div className="mt-0.5 text-[10px] text-[#cbb9a2]">
                          {m.mode === 'online' ? 'Online' : 'Solo'} ·{' '}
                          {m.winner === 'DRAW'
                            ? 'သရေ'
                            : m.winner
                              ? `${m.winner === 'W' ? 'အဖြူ' : 'အနက်'} အနိုင်`
                              : 'မပြီးဆုံး'}{' '}
                          · {new Date(m.savedAt).toLocaleString()}
                        </div>
                      </div>
                      <div className="flex shrink-0 items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => openArchivedMatch(m)}
                          className="rounded-lg bg-gradient-to-b from-sky-500 to-sky-700 px-2.5 py-1 text-[11px] font-semibold text-white hover:from-sky-400 hover:to-sky-600 cursor-pointer"
                        >
                          ကြည့်မယ်
                        </button>
                        <button
                          type="button"
                          onClick={() => saveMatchAsJson(m)}
                          className="rounded-lg border border-emerald-400/40 bg-emerald-950/50 px-2 py-1 text-[11px] font-semibold text-emerald-200 hover:bg-emerald-900/60 cursor-pointer"
                        >
                          📤
                        </button>
                        <button
                          type="button"
                          onClick={() => deleteArchivedMatch(m.id)}
                          className="rounded-lg border border-rose-400/40 bg-rose-950/50 px-2 py-1 text-[11px] font-semibold text-rose-200 hover:bg-rose-900/60 cursor-pointer"
                        >
                          🗑️
                        </button>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {chatOpen && (
        <div
          className="fixed inset-x-0 bottom-0 z-40 mx-auto w-full max-w-[460px] px-2.5 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:inset-x-auto sm:bottom-4 sm:right-4 sm:w-[360px] sm:px-0 sm:pb-0"
          role="dialog"
          aria-label="Room chat"
        >
          <div className="teak-panel flex flex-col gap-2.5 rounded-2xl border border-[#d9a758]/40 p-3 shadow-2xl">
            <div className="flex items-center justify-between border-b border-[#d9a758]/20 pb-2">
              <div className="min-w-0">
                <h3 className="text-xs font-bold text-[#f8eedf]">အခန်းတွင်း စကားပြော</h3>
                <p className="text-[10px] text-[#cbb9a2]">
                  {isLive && activeRoomCode ? `Room #${activeRoomCode}` : 'အော့ဖ်လိုင်း'}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setChatOpen(false)}
                className="rounded-lg border border-[#d9a758]/25 bg-[#24160e] px-2.5 py-1 text-xs text-[#e9d7bc] hover:bg-[#342116] cursor-pointer"
              >
                ပိတ်မယ်
              </button>
            </div>

            <div className="rounded-lg border border-purple-400/30 bg-[#231726] px-2.5 py-1.5 text-[10px] text-purple-200">
              <div className="flex items-center justify-between gap-2">
                <span className="truncate">Viber Group ထဲ ဝင်ပြီး ကစားဖော်ရှာပါ</span>
                <div className="flex shrink-0 items-center gap-1">
                  <button
                    type="button"
                    onClick={() => void copyViberLink()}
                    className="rounded bg-purple-900/70 px-2 py-0.5 text-[10px] font-semibold text-purple-100 hover:bg-purple-800 cursor-pointer"
                  >
                    ကူးမယ်
                  </button>
                  <button
                    type="button"
                    onClick={openViberGroup}
                    className="rounded bg-purple-600 px-2 py-0.5 text-[10px] font-semibold text-white hover:bg-purple-500 cursor-pointer"
                  >
                    ဝင်မယ်
                  </button>
                </div>
              </div>
            </div>

            {!isLive ? (
              <div className="flex h-44 flex-col items-center justify-center gap-1 rounded-xl border border-[#d9a758]/20 bg-[#1a100a] px-4 text-center text-xs text-[#9e8973]">
                <p className="font-medium text-[#f3dfb8]">Live room မချိတ်ရသေးပါ။</p>
                <p>စုရပ် သို့မဟုတ် အခန်းကုဒ်နဲ့ ဝင်ပြီးမှ စာတိုပို့လို့ ရပါမည်။</p>
              </div>
            ) : (
              <>
                <div className="flex flex-wrap gap-1.5">
                  {QUICK_REPLIES.map((q) => (
                    <button
                      key={q}
                      type="button"
                      onClick={() => handleSendChat(q)}
                      className="rounded-md border border-[#d9a758]/25 bg-[#24160e] px-2.5 py-1 text-[11px] font-medium text-[#e9d7bc] hover:border-amber-400/50 hover:bg-[#342116] cursor-pointer"
                    >
                      {q}
                    </button>
                  ))}
                  <button
                    type="button"
                    onClick={() => handleSendChat(`Viber Group: ${VIBER_GROUP_URL}`)}
                    className="rounded-md border border-purple-400/40 bg-[#231726] px-2.5 py-1 text-[11px] font-medium text-purple-200 hover:bg-[#342116] cursor-pointer"
                  >
                    Viber Link ပို့မယ်
                  </button>
                </div>

                <div className="damas-scroll flex h-48 flex-col gap-2 overflow-y-auto rounded-xl border border-[#d9a758]/20 bg-[#1a100a] p-2.5">
                  {chatMessages.length === 0 ? (
                    <div className="flex h-full items-center justify-center text-xs text-[#9e8973]">
                      စာတို မရှိသေးပါ။
                    </div>
                  ) : (
                    chatMessages.map((msg) => {
                      const isSys =
                        Boolean(msg.isSystem) || (msg.senderRole as string) === 'System';
                      if (isSys) {
                        return (
                          <div
                            key={msg.id}
                            className="mx-auto rounded-full border border-amber-400/30 bg-[#362213] px-3 py-0.5 text-[10px] text-amber-200"
                          >
                            {msg.text}
                          </div>
                        );
                      }
                      return (
                        <div
                          key={msg.id}
                          className="rounded-lg border border-[#d9a758]/15 bg-[#26180f] px-2.5 py-1.5 text-xs"
                        >
                          <div className="mb-0.5 flex items-center justify-between gap-2 text-[10px] text-[#b59f87]">
                            <span className="truncate font-semibold text-amber-300">
                              {msg.senderName
                                ? `${msg.senderName} · ${msg.senderRole}`
                                : msg.senderRole}
                            </span>
                            <span className="font-mono tabular-nums">
                              {new Date(msg.timestamp).toLocaleTimeString([], {
                                hour: '2-digit',
                                minute: '2-digit',
                              })}
                            </span>
                          </div>
                          <p className="break-words text-[#f8eedf]">{msg.text}</p>
                        </div>
                      );
                    })
                  )}
                  <div ref={chatEndRef} />
                </div>

                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (!chatDraft.trim()) return;
                    handleSendChat(chatDraft);
                    setChatDraft('');
                  }}
                  className="flex items-center gap-1.5"
                >
                  <input
                    type="text"
                    value={chatDraft}
                    onChange={(e) => setChatDraft(e.target.value)}
                    placeholder="စာတိုရိုက်ပါ..."
                    maxLength={300}
                    className="h-10 min-w-0 flex-1 rounded-lg border border-[#d9a758]/30 bg-[#1a100a] px-3 text-[16px] text-[#f8eedf] placeholder:text-[#8f7962] focus:border-amber-400 focus:outline-none sm:text-xs"
                  />
                  <button
                    type="submit"
                    disabled={!chatDraft.trim()}
                    className="h-10 shrink-0 rounded-lg bg-gradient-to-b from-amber-500 to-amber-600 px-3.5 text-xs font-semibold text-[#23150b] hover:from-amber-400 hover:to-amber-500 disabled:cursor-not-allowed disabled:opacity-45 cursor-pointer"
                  >
                    ပို့မယ်
                  </button>
                </form>
              </>
            )}
          </div>
        </div>
      )}

      {incomingChallenge && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-xs">
          <div className="teak-panel flex w-full max-w-sm flex-col gap-3 rounded-2xl border border-amber-400/45 p-4 text-center shadow-2xl">
            <h3 className="text-sm font-bold text-amber-300">စိန်ခေါ်မှု ဝင်လာပါပြီ</h3>
            <p className="text-xs text-[#f8eedf]">
              <span className="font-semibold text-amber-200">
                {incomingChallenge.challengerName}
              </span>{' '}
              က သင့်ကို ကျားထိုးရန် စိန်ခေါ်နေပါသည်။ ({challengeSecondsLeft}s)
            </p>
            <div className="flex items-center gap-2 pt-1">
              <button
                type="button"
                onClick={() => handleRespondChallenge(false)}
                className="flex-1 rounded-lg border border-[#d9a758]/30 bg-[#24160e] py-2 text-xs font-semibold text-[#e9d7bc] hover:bg-[#342116] cursor-pointer"
              >
                ငြင်းပယ်မယ်
              </button>
              <button
                type="button"
                onClick={() => handleRespondChallenge(true)}
                className="flex-1 rounded-lg bg-gradient-to-b from-amber-500 to-amber-600 py-2 text-xs font-semibold text-[#23150b] hover:from-amber-400 hover:to-amber-500 cursor-pointer"
              >
                လက်ခံမယ်
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
