import {
  ChevronLeft,
  ChevronRight,
  ChevronsLeft,
  ChevronsRight,
  MessageSquare,
  Pause,
  Play,
  RefreshCw,
  RotateCcw,
  Send,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { ChatMessage } from '../App';
import type { RoomRole } from '../lib/socket';
import {
  ANNOTATION_LABELS,
  BOOK_ANNOTATIONS,
  countPieces,
  formatRecordWithAnnotations,
  type BoardMap,
  type BookAnnotation,
  type MoveRecord,
  type PlayerColor,
} from '../lib/damas';

interface SidePanelProps {
  board: BoardMap;
  turn: PlayerColor;
  winner: PlayerColor | 'DRAW' | null;
  hasMandatoryCapture?: boolean;
  history: MoveRecord[];
  replayIndex: number;
  isPlayingReplay: boolean;
  studyMode: boolean;
  flipped: boolean;
  muted: boolean;
  isLive: boolean;
  canReset: boolean;
  chatOpen: boolean;
  chatMessages: ChatMessage[];
  unreadChatCount?: number;
  role?: RoomRole;
  onToggleFlip: () => void;
  onToggleMute: () => void;
  onReset: () => void;
  onToggleStudyMode: () => void;
  onSelectReplayIndex: (idx: number) => void;
  onTogglePlayReplay: () => void;
  onOpenChat: () => void;
  onCloseChat: () => void;
  onSendChat: (text: string) => void;
  statusNote?: string | null;
}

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

function formatTime(ts: number): string {
  try {
    return new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  } catch {
    return '';
  }
}

export function SidePanel({
  board,
  turn,
  winner,
  hasMandatoryCapture = false,
  history,
  replayIndex,
  isPlayingReplay,
  studyMode,
  flipped,
  muted,
  isLive,
  canReset,
  chatOpen,
  chatMessages,
  unreadChatCount = 0,
  role,
  onToggleFlip,
  onToggleMute,
  onReset,
  onToggleStudyMode,
  onSelectReplayIndex,
  onTogglePlayReplay,
  onOpenChat,
  onCloseChat,
  onSendChat,
  statusNote,
}: SidePanelProps) {
  const [activeTab, setActiveTab] = useState<'moves' | 'chat'>(chatOpen ? 'chat' : 'moves');
  const [showLegend, setShowLegend] = useState(false);
  const [draft, setDraft] = useState('');
  const chatEndRef = useRef<HTMLDivElement | null>(null);

  const counts = countPieces(board);
  const wTotal = counts.whiteMen + counts.whiteKings;
  const bTotal = counts.blackMen + counts.blackKings;
  const activeMove =
    replayIndex > 0 && replayIndex <= history.length ? history[replayIndex - 1] : null;

  useEffect(() => {
    if (chatOpen) {
      setActiveTab('chat');
    }
  }, [chatOpen]);

  useEffect(() => {
    if (!isLive) {
      setDraft('');
    }
  }, [isLive]);

  useEffect(() => {
    if (activeTab === 'chat') {
      chatEndRef.current?.scrollIntoView({ behavior: 'smooth' });
    }
  }, [activeTab, chatMessages.length]);

  const annotationColor = (ann: BookAnnotation, active: boolean): string => {
    if (active) {
      if (ann === '??' || ann === '?') return 'text-rose-900';
      if (ann === '!!' || ann === '!' || ann === 'GB') return 'text-emerald-950';
      return 'text-[#23150b]';
    }
    if (ann === '??' || ann === '?') return 'text-rose-400';
    if (ann === '!!' || ann === '!' || ann === 'GB') return 'text-emerald-300';
    if (ann === 'GN' || ann === '+N') return 'text-amber-200';
    return 'text-[#e8c37a]';
  };

  const submitDraft = (raw: string) => {
    const clean = raw.trim().slice(0, 300);
    if (!clean || !isLive) return;
    onSendChat(clean);
    setDraft('');
  };

  return (
    <aside
      lang="my"
      className="teak-panel mm-unicode flex w-full min-w-0 flex-col gap-3 overflow-hidden rounded-xl p-3 sm:p-4"
    >
      {/* Primary actions row */}
      <div className="flex flex-wrap items-center gap-1.5 sm:gap-2">
        <button
          type="button"
          onClick={onToggleStudyMode}
          className={`h-10 min-w-[120px] flex-1 whitespace-nowrap rounded-lg px-3 text-xs font-semibold transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 cursor-pointer sm:h-9 ${
            studyMode
              ? 'bg-gradient-to-b from-amber-400 to-amber-500 text-[#23150b] shadow-sm'
              : 'border border-[#d9a758]/25 bg-[#24160e] text-[#f3dfb8] hover:border-amber-400/45 hover:bg-[#332014]'
          }`}
        >
          လေ့လာ / ပြန်ကြည့်{studyMode ? ' (ဖွင့်ထား)' : ''}
        </button>

        <button
          type="button"
          onClick={onToggleFlip}
          title={
            flipped
              ? 'အစီအစဉ်: 01–04 အပေါ်၊ 29–32 အောက်'
              : 'အစီအစဉ်: 32–29 အပေါ်၊ 04–01 အောက်'
          }
          className="inline-flex h-10 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-[#d9a758]/25 bg-[#24160e] px-2.5 text-xs font-medium text-[#e9d7bc] transition-colors hover:border-amber-400/45 hover:bg-[#332014] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 cursor-pointer sm:h-9 sm:px-3"
        >
          <RefreshCw className="h-3.5 w-3.5 text-amber-300" />
          ဘုတ်လှန်မယ်
        </button>

        <button
          type="button"
          onClick={onReset}
          disabled={!canReset}
          className="inline-flex h-10 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-[#d9a758]/25 bg-[#24160e] px-2.5 text-xs font-medium text-[#e9d7bc] transition-colors hover:border-amber-400/45 hover:bg-[#332014] disabled:cursor-not-allowed disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 cursor-pointer sm:h-9 sm:px-3"
        >
          <RotateCcw className="h-3.5 w-3.5 text-amber-300" />
          အစပြန်စမယ်
        </button>

        <button
          type="button"
          onClick={onToggleMute}
          aria-label={muted ? 'အသံပြန်ဖွင့်' : 'အသံပိတ်'}
          title={muted ? 'အသံပြန်ဖွင့်' : 'အသံပိတ်'}
          className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-[#d9a758]/25 bg-[#24160e] text-[#e9d7bc] transition-colors hover:border-amber-400/45 hover:bg-[#332014] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 cursor-pointer sm:h-9 sm:w-9"
        >
          {muted ? <VolumeX className="h-4 w-4" /> : <Volume2 className="h-4 w-4 text-amber-300" />}
        </button>
      </div>

      {/* Material & rule summary */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-y border-[#d9a758]/20 py-2 text-xs text-[#cbb9a2]">
        <div className="font-mono tabular-nums">
          <span className="text-[#f8eedf]">အဖြူ: {wTotal}</span>
          {counts.whiteKings > 0 && <span className="text-amber-300"> ({counts.whiteKings} ဘုရင်)</span>}
          <span aria-hidden="true"> · </span>
          <span className="text-[#f8eedf]">အနက်: {bTotal}</span>
          {counts.blackKings > 0 && <span className="text-amber-300"> ({counts.blackKings} ဘုရင်)</span>}
        </div>
        <div className="font-medium text-[#f3dfb8]">
          {winner
            ? winner === 'DRAW'
              ? 'သရေပွဲ'
              : `${winner === 'W' ? 'အဖြူ (W)' : 'အနက် (B)'} အနိုင်ရ`
            : hasMandatoryCapture
              ? `အတင်းစားရန် (${turn})`
              : isLive
                ? `တိုက်ရိုက် · ${turn === 'W' ? 'အဖြူ (W)' : 'အနက် (B)'} အလှည့်${role ? ` (${role})` : ''}`
                : `${flipped ? '29–32 အောက်ခြေ' : '04–01 အောက်ခြေ'}`}
        </div>
      </div>

      {activeMove && activeMove.annotations && activeMove.annotations.length > 0 && (
        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 border-b border-[#d9a758]/20 pb-2 font-mono text-[11px] text-[#e4d2b8]">
          <span className="font-semibold text-amber-300">
            {formatRecordWithAnnotations(activeMove)}
          </span>
          <span aria-hidden="true">·</span>
          <span className="font-sans text-[#cbb9a2]">
            {activeMove.annotations.map((a) => ANNOTATION_LABELS[a]).join(', ')}
          </span>
        </div>
      )}

      {statusNote && (
        <p
          className="rounded-lg border border-amber-400/30 bg-[#362213] px-2.5 py-1.5 text-xs text-amber-200"
          role="status"
        >
          {statusNote}
        </p>
      )}

      {/* Segmented switcher: Moves | Chat */}
      <div className="flex items-center gap-1 rounded-lg border border-[#d9a758]/20 bg-[#1a100a] p-1">
        <button
          type="button"
          onClick={() => {
            setActiveTab('moves');
            onCloseChat();
          }}
          className={`flex-1 whitespace-nowrap rounded-md py-2 text-xs font-semibold transition-colors cursor-pointer sm:py-1.5 ${
            activeTab === 'moves'
              ? 'bg-[#d9a758] text-[#23150b] shadow-xs'
              : 'text-[#cbb9a2] hover:text-[#f8eedf]'
          }`}
        >
          ရွှေ့မှတ်တမ်း ({history.length})
        </button>
        <button
          type="button"
          onClick={() => {
            setActiveTab('chat');
            onOpenChat();
          }}
          className={`inline-flex flex-1 items-center justify-center gap-1.5 whitespace-nowrap rounded-md py-2 text-xs font-semibold transition-colors cursor-pointer sm:py-1.5 ${
            activeTab === 'chat'
              ? 'bg-[#d9a758] text-[#23150b] shadow-xs'
              : 'text-[#cbb9a2] hover:text-[#f8eedf]'
          }`}
        >
          <MessageSquare className="h-3.5 w-3.5" />
          <span>စကားပြော</span>
          {unreadChatCount > 0 && (
            <span className="rounded-full bg-amber-500 px-1.5 py-0.5 font-mono text-[10px] font-bold leading-none text-[#23150b]">
              {unreadChatCount > 99 ? '99+' : unreadChatCount}
            </span>
          )}
        </button>
      </div>

      {activeTab === 'moves' ? (
        <div className="flex flex-col gap-3">
          {/* Replay scrubber */}
          <div className="flex flex-wrap items-center justify-between gap-1.5 rounded-lg border border-[#d9a758]/20 bg-[#1d120c] px-1.5 py-1 sm:flex-nowrap sm:px-2 sm:py-1.5">
            <div className="flex items-center gap-0.5">
              <button
                type="button"
                onClick={() => onSelectReplayIndex(0)}
                disabled={history.length === 0 || replayIndex === 0}
                aria-label="ပထမဆုံးအခြေအနေ"
                className="inline-flex h-9 w-8 items-center justify-center rounded text-[#e9d7bc] hover:bg-[#332014] active:bg-[#3e281b] disabled:opacity-30 cursor-pointer disabled:cursor-default sm:h-7 sm:w-7"
              >
                <ChevronsLeft className="h-4 w-4" />
              </button>
              <button
                type="button"
                onClick={() => onSelectReplayIndex(Math.max(0, replayIndex - 1))}
                disabled={history.length === 0 || replayIndex === 0}
                aria-label="ယခင်ရွှေ့မှု"
                className="inline-flex h-9 w-8 items-center justify-center rounded text-[#e9d7bc] hover:bg-[#332014] active:bg-[#3e281b] disabled:opacity-30 cursor-pointer disabled:cursor-default sm:h-7 sm:w-7"
              >
                <ChevronLeft className="h-4 w-4" />
              </button>
              <button
                type="button"
                onClick={onTogglePlayReplay}
                disabled={history.length === 0}
                aria-label={isPlayingReplay ? 'ပြန်ကြည့်မှု ခေတ္တရပ်' : 'ပြန်ကြည့်မှု စတင်'}
                className="inline-flex h-9 w-8 items-center justify-center rounded text-amber-300 hover:bg-[#332014] active:bg-[#3e281b] disabled:opacity-30 cursor-pointer disabled:cursor-default sm:h-7 sm:w-7"
              >
                {isPlayingReplay ? (
                  <Pause className="h-4 w-4 sm:h-3.5 sm:w-3.5" />
                ) : (
                  <Play className="h-4 w-4 sm:h-3.5 sm:w-3.5" />
                )}
              </button>
              <button
                type="button"
                onClick={() => onSelectReplayIndex(Math.min(history.length, replayIndex + 1))}
                disabled={history.length === 0 || replayIndex >= history.length}
                aria-label="နောက်ရွှေ့မှု"
                className="inline-flex h-9 w-8 items-center justify-center rounded text-[#e9d7bc] hover:bg-[#332014] active:bg-[#3e281b] disabled:opacity-30 cursor-pointer disabled:cursor-default sm:h-7 sm:w-7"
              >
                <ChevronRight className="h-4 w-4" />
              </button>
              <button
                type="button"
                onClick={() => onSelectReplayIndex(history.length)}
                disabled={history.length === 0 || replayIndex >= history.length}
                aria-label="နောက်ဆုံးရွှေ့မှု"
                className="inline-flex h-9 w-8 items-center justify-center rounded text-[#e9d7bc] hover:bg-[#332014] active:bg-[#3e281b] disabled:opacity-30 cursor-pointer disabled:cursor-default sm:h-7 sm:w-7"
              >
                <ChevronsRight className="h-4 w-4" />
              </button>
            </div>
            <div className="flex min-w-0 shrink-0 items-center gap-2 pr-1 sm:pr-0">
              <button
                type="button"
                onClick={() => setShowLegend((s) => !s)}
                className="whitespace-nowrap py-1 text-[11px] font-medium text-amber-300/90 underline-offset-2 hover:text-amber-200 hover:underline cursor-pointer sm:py-0"
              >
                {showLegend ? 'သင်္ကေတဖျောက်' : 'သင်္ကေတများ'}
              </button>
              <span className="whitespace-nowrap font-mono text-[11px] tabular-nums text-[#cbb9a2]">
                အလှည့် {replayIndex}/{history.length}
              </span>
            </div>
          </div>

          {showLegend && (
            <div className="grid grid-cols-2 gap-x-3 gap-y-1 rounded-lg border border-[#d9a758]/20 bg-[#1a100a] px-2.5 py-2 text-[10px] text-[#cbb9a2]">
              {BOOK_ANNOTATIONS.map((sym) => (
                <div key={sym} className="flex items-baseline gap-1.5 truncate">
                  <span className="shrink-0 font-mono font-semibold text-amber-300">{sym}</span>
                  <span className="truncate text-[#cbb9a2]">{ANNOTATION_LABELS[sym]}</span>
                </div>
              ))}
            </div>
          )}

          {/* Scrollable move notation log */}
          <div className="damas-scroll h-[220px] overflow-y-auto rounded-lg border border-[#d9a758]/20 bg-[#1a100a] p-2 sm:h-[260px]">
            {history.length === 0 ? (
              <div className="flex h-full flex-col items-center justify-center gap-1 text-center text-xs text-[#9e8973]">
                <p>ရွှေ့မှတ်တမ်း မရှိသေးပါ။</p>
                <p>
                  {isLive
                    ? 'ပထမဆုံးရွှေ့မှုကို စောင့်နေသည်။'
                    : 'လေ့လာ/ပြန်ကြည့်ရန် ခွေးတစ်ကောင်ကို နှိပ်ပါ။'}
                </p>
              </div>
            ) : (
              <div className="grid grid-cols-2 gap-1.5 sm:gap-1">
                {history.map((rec, i) => {
                  const ply = i + 1;
                  const active = replayIndex === ply;
                  const anns = rec.annotations ?? [];
                  return (
                    <button
                      key={`${ply}-${rec.notation}`}
                      type="button"
                      onClick={() => onSelectReplayIndex(ply)}
                      title={
                        anns.length > 0
                          ? `${rec.notation} — ${anns.map((a) => `${a}: ${ANNOTATION_LABELS[a]}`).join('; ')}`
                          : rec.notation
                      }
                      className={`flex min-h-[36px] items-center justify-between gap-1 rounded px-2 py-1.5 text-left font-mono text-[11px] tabular-nums transition-colors cursor-pointer sm:min-h-0 sm:py-1 ${
                        active
                          ? 'bg-[#d9a758] text-[#23150b] shadow-xs'
                          : 'text-[#e8d8c2] hover:bg-[#2c1c12]'
                      }`}
                    >
                      <span
                        className={
                          active ? 'shrink-0 font-bold text-[#23150b]' : 'shrink-0 text-[#9e8973]'
                        }
                      >
                        {ply}.{rec.player}
                      </span>
                      <span className="truncate font-medium">
                        {rec.notation}
                        {anns.map((ann, idx) => (
                          <span
                            key={`${ann}-${idx}`}
                            className={`ml-0.5 font-semibold ${annotationColor(ann, active)}`}
                          >
                            {['!', '!!', '?', '??', '?!', '!?', '**'].includes(ann) ? ann : ` ${ann}`}
                          </span>
                        ))}
                      </span>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      ) : (
        <div className="flex flex-col gap-2.5">
          {!isLive ? (
            <div className="flex h-[260px] flex-col items-center justify-center gap-1 rounded-lg border border-[#d9a758]/20 bg-[#1a100a] px-4 text-center text-xs text-[#9e8973]">
              <p className="font-medium text-[#f3dfb8]">တိုက်ရိုက်အခန်း မချိတ်ရသေးပါ။</p>
              <p>စုရပ် (Lobby) သို့မဟုတ် အခန်းကုဒ်နဲ့ ချိတ်ဆက်မှ စာတိုပို့လို့ ရပါမည်။</p>
            </div>
          ) : (
            <>
              {/* Quick reply chips */}
              <div className="flex flex-wrap gap-1.5">
                {QUICK_REPLIES.map((q) => (
                  <button
                    key={q}
                    type="button"
                    onClick={() => submitDraft(q)}
                    className="rounded-md border border-[#d9a758]/25 bg-[#24160e] px-2.5 py-1.5 text-[11px] font-medium text-[#e9d7bc] transition-colors hover:border-amber-400/50 hover:bg-[#342116] cursor-pointer"
                  >
                    {q}
                  </button>
                ))}
              </div>

              {/* Message list */}
              <div className="damas-scroll h-[200px] overflow-y-auto rounded-lg border border-[#d9a758]/20 bg-[#1a100a] p-2.5 sm:h-[220px]">
                {chatMessages.length === 0 ? (
                  <div className="flex h-full items-center justify-center text-center text-xs text-[#9e8973]">
                    စာတို မရှိသေးပါ။
                  </div>
                ) : (
                  <div className="flex flex-col gap-2">
                    {chatMessages.map((msg) => {
                      const isSys =
                        Boolean(msg.isSystem) || (msg.senderRole as string) === 'System';
                      if (isSys) {
                        return (
                          <div
                            key={msg.id}
                            className="mx-auto my-0.5 rounded-full border border-amber-400/30 bg-[#362213] px-3 py-1 text-center text-[11px] font-medium text-amber-200"
                          >
                            {msg.text}
                          </div>
                        );
                      }
                      const senderLabel = msg.senderName
                        ? `${msg.senderName} · ${msg.senderRole}`
                        : msg.senderRole;
                      return (
                        <div
                          key={msg.id}
                          className="rounded-lg border border-[#d9a758]/15 bg-[#26180f] px-2.5 py-1.5 text-xs"
                        >
                          <div className="mb-0.5 flex items-center justify-between gap-2 text-[10px] text-[#b59f87]">
                            <span className="truncate font-semibold text-amber-300">
                              {senderLabel}
                            </span>
                            <span className="shrink-0 font-mono tabular-nums">
                              {formatTime(msg.timestamp)}
                            </span>
                          </div>
                          <p className="break-words text-[#f8eedf]">{msg.text}</p>
                        </div>
                      );
                    })}
                    <div ref={chatEndRef} />
                  </div>
                )}
              </div>

              {/* Message input */}
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  submitDraft(draft);
                }}
                className="flex items-center gap-1.5"
              >
                <input
                  type="text"
                  value={draft}
                  onChange={(e) => setDraft(e.target.value)}
                  placeholder="စာတိုရိုက်ပါ..."
                  maxLength={300}
                  className="h-10 min-w-0 flex-1 rounded-lg border border-[#d9a758]/30 bg-[#1a100a] px-3 text-[16px] text-[#f8eedf] placeholder:text-[#8f7962] focus:border-amber-400 focus:outline-none focus:ring-2 focus:ring-amber-400/20 sm:text-xs"
                />
                <button
                  type="submit"
                  disabled={!draft.trim()}
                  className="inline-flex h-10 shrink-0 items-center gap-1.5 rounded-lg bg-gradient-to-b from-amber-500 to-amber-600 px-3 text-xs font-semibold text-[#23150b] transition-transform hover:from-amber-400 hover:to-amber-500 active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-45 cursor-pointer"
                >
                  <Send className="h-3.5 w-3.5" />
                  ပို့မယ်
                </button>
              </form>
            </>
          )}
        </div>
      )}
    </aside>
  );
}
