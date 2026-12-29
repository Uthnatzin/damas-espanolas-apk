import { Check, Copy, LogOut, MessageSquare, Users } from 'lucide-react';
import type { FormEvent } from 'react';
import type { RoomRole } from '../lib/socket';
import type { PlayerColor } from '../lib/damas';

interface RoomBarProps {
  roomInput: string;
  onRoomInputChange: (val: string) => void;
  onJoinRoom: () => void;
  onLeaveRoom?: () => void;
  onOpenLobby?: () => void;
  onCopyLink: () => void;
  onPasteRoomCode: () => void;
  onSelectRecentRoom: (code: string) => void;
  recentRooms: string[];
  copiedLink: boolean;
  isLive: boolean;
  isConnecting: boolean;
  role: RoomRole;
  turn: PlayerColor;
  watchers: number;
  activeRoomCode: string | null;
  unreadChatCount: number;
  onToggleChat: () => void;
  whiteOnline?: boolean;
  blackOnline?: boolean;
  whiteName?: string | null;
  blackName?: string | null;
}

export function RoomBar({
  roomInput,
  onRoomInputChange,
  onJoinRoom,
  onLeaveRoom,
  onOpenLobby,
  onCopyLink,
  onPasteRoomCode,
  onSelectRecentRoom,
  recentRooms,
  copiedLink,
  isLive,
  isConnecting,
  role,
  turn,
  watchers,
  activeRoomCode,
  unreadChatCount,
  onToggleChat,
  whiteOnline,
  blackOnline,
  whiteName,
  blackName,
}: RoomBarProps) {
  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (isConnecting) return;
    onJoinRoom();
  };

  const resolvedWhiteOnline = whiteOnline ?? (isLive && role === 'W');
  const resolvedBlackOnline = blackOnline ?? (isLive && role === 'B');
  const hasPresence = whiteOnline !== undefined || blackOnline !== undefined || isLive;
  const bothConnected = Boolean(resolvedWhiteOnline && resolvedBlackOnline);

  return (
    <div lang="my" className="mm-unicode flex w-full min-w-0 flex-col gap-1.5">
      {/* Compact room bar (Teak & Brass lounge surface) */}
      <form
        onSubmit={handleSubmit}
        className="teak-panel flex w-full min-w-0 flex-nowrap items-center gap-1.5 overflow-x-auto rounded-xl px-2 py-1.5 sm:gap-2 sm:overflow-visible sm:px-2.5 sm:py-2"
      >
        <span className="hidden shrink-0 rounded-lg border border-[#d9a758]/35 bg-[#24160e] px-2.5 py-1.5 text-xs font-bold tracking-wide text-amber-300 md:inline-flex">
          ကျားကွက်၃၂
        </span>

        <input
          type="text"
          value={roomInput}
          onChange={(e) =>
            onRoomInputChange(e.target.value.toUpperCase().replace(/[^A-Z0-9_-]/g, ''))
          }
          placeholder="အခန်းကုဒ်"
          aria-label="Room Code"
          maxLength={20}
          autoCapitalize="characters"
          autoCorrect="off"
          spellCheck={false}
          className="h-10 min-w-[76px] flex-1 rounded-lg border border-[#d9a758]/30 bg-[#1a100a] px-2 font-mono text-[16px] font-medium tracking-wide text-[#f8eedf] uppercase placeholder:normal-case placeholder:tracking-normal placeholder:text-[#8f7962] focus:border-amber-400 focus:outline-none focus:ring-2 focus:ring-amber-400/20 sm:h-8 sm:min-w-[90px] sm:px-2.5 sm:text-xs"
        />

        <button
          type="submit"
          disabled={isConnecting}
          className="h-10 shrink-0 whitespace-nowrap rounded-lg bg-gradient-to-b from-amber-500 to-amber-600 px-2.5 text-xs font-semibold text-[#23150b] shadow-sm transition-all hover:from-amber-400 hover:to-amber-500 active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 cursor-pointer sm:h-8 sm:px-3"
        >
          {isConnecting ? 'ဝင်နေ…' : 'ဝင်/ဖွင့်မယ်'}
        </button>

        {onOpenLobby && (
          <button
            type="button"
            onClick={onOpenLobby}
            aria-label="Open online lobby"
            title="ကစားဖော်ရှာခန်း"
            className="inline-flex h-10 min-w-[38px] shrink-0 items-center justify-center gap-1 whitespace-nowrap rounded-lg border border-[#d9a758]/30 bg-[#2b1c12] px-2 text-xs font-medium text-[#f3dfb8] transition-colors hover:bg-[#3d281b] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 cursor-pointer sm:h-8 sm:px-2.5"
          >
            <Users className="h-3.5 w-3.5 text-amber-300" />
            <span className="hidden sm:inline">စုရပ်</span>
          </button>
        )}

        {(isLive || isConnecting) && onLeaveRoom && (
          <button
            type="button"
            onClick={onLeaveRoom}
            aria-label="Leave room and return to offline solo"
            title="အခန်းမှ ထွက်မယ် (Solo)"
            className="inline-flex h-10 min-w-[38px] shrink-0 items-center justify-center gap-1 whitespace-nowrap rounded-lg border border-amber-400/35 bg-[#362213] px-2 text-xs font-medium text-amber-200 transition-colors hover:bg-[#492f1a] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 cursor-pointer sm:h-8 sm:px-2"
          >
            <LogOut className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">ထွက်မယ်</span>
          </button>
        )}

        <button
          type="button"
          onClick={onCopyLink}
          aria-label={copiedLink ? 'Link copied' : 'Copy invite link'}
          className="inline-flex h-10 min-w-[40px] shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-lg border border-[#d9a758]/25 bg-[#24160e] px-2 text-xs font-medium text-[#e9d7bc] transition-colors hover:border-amber-400/45 hover:bg-[#342116] active:bg-[#1a100a] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 cursor-pointer sm:h-8 sm:min-w-0 sm:px-2.5"
          title={
            activeRoomCode
              ? `ဖိတ်လင့်ခ် ကူးယူရန် (?room=${activeRoomCode})`
              : 'ဖိတ်လင့်ခ် ကူးယူရန် (?room=CODE)'
          }
        >
          {copiedLink ? (
            <Check className="h-4 w-4 text-emerald-400 sm:h-3.5 sm:w-3.5" />
          ) : (
            <Copy className="h-4 w-4 sm:h-3.5 sm:w-3.5" />
          )}
          <span className="hidden sm:inline">{copiedLink ? 'ကူးပြီး' : 'လင့်ခ်ကူးမယ်'}</span>
        </button>

        {/* Chat toggle button with unread badge */}
        <button
          type="button"
          onClick={onToggleChat}
          aria-label={`Open room chat${unreadChatCount > 0 ? `, ${unreadChatCount} unread` : ''}`}
          title="အခန်းတွင်း စကားပြော"
          className="relative inline-flex h-10 min-w-[40px] shrink-0 items-center justify-center gap-1 whitespace-nowrap rounded-lg border border-[#d9a758]/25 bg-[#24160e] px-2 text-xs font-medium text-[#e9d7bc] transition-colors hover:border-amber-400/45 hover:bg-[#342116] active:bg-[#1a100a] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 cursor-pointer sm:h-8 sm:min-w-0 sm:px-2.5"
        >
          <MessageSquare className="h-4 w-4 sm:h-3.5 sm:w-3.5" />
          <span className="hidden sm:inline">စကားပြော</span>
          {unreadChatCount > 0 && (
            <span className="absolute -right-1 -top-1 flex h-4 min-w-[16px] items-center justify-center rounded-full bg-amber-500 px-1 font-mono text-[10px] font-bold leading-none text-[#23150b] sm:static sm:ml-0.5">
              {unreadChatCount > 99 ? '99+' : unreadChatCount}
            </span>
          )}
        </button>

        {/* Single status pill: Joining / Live / Offline */}
        <span
          className={`inline-flex h-10 shrink-0 items-center gap-1 whitespace-nowrap rounded-full border px-2 text-[11px] font-semibold sm:h-8 sm:gap-1.5 sm:px-2.5 sm:text-xs ${
            isConnecting
              ? 'border-amber-400/45 bg-amber-950/70 text-amber-300'
              : isLive
                ? 'border-emerald-400/45 bg-emerald-950/70 text-emerald-300'
                : 'border-[#d9a758]/20 bg-[#1b110b] text-[#b59f87]'
          }`}
          role="status"
          aria-live="polite"
        >
          <span
            className={`h-1.5 w-1.5 rounded-full ${
              isConnecting ? 'bg-amber-400' : isLive ? 'bg-emerald-400' : 'bg-[#8f7962]'
            }`}
            aria-hidden="true"
          />
          {isConnecting ? 'ဝင်နေ…' : isLive ? 'တိုက်ရိုက်' : 'အော့ဖ်လိုင်း'}
        </span>
      </form>

      {/* Status & presence row */}
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-x-2 gap-y-1 px-1 font-mono text-[11px] tabular-nums text-[#cbb9a2] sm:text-xs">
        <p className="min-w-0 truncate">
          <span className="font-sans font-semibold text-amber-300/90 md:hidden">ကျားကွက်၃၂ · </span>
          <span>သင်: </span>
          <span className="font-semibold text-[#f8eedf]">{role}</span>
          <span aria-hidden="true"> · </span>
          <span>အလှည့်: </span>
          <span className="font-semibold text-[#f8eedf]">{turn}</span>
          <span aria-hidden="true"> · </span>
          <span>ကြည့်ရှုသူ: </span>
          <span className="font-semibold text-[#f8eedf]">{watchers}</span>
        </p>

        <div className="flex shrink-0 items-center gap-2">
          {isLive && hasPresence && (
            <span className="inline-flex items-center gap-1.5 text-[10px] sm:text-[11px]">
              <span
                title={whiteName ? `အဖြူ (W): ${whiteName}` : 'အဖြူ (W)'}
                aria-label={whiteName ? `White player ${whiteName}` : 'White player'}
                className={
                  resolvedWhiteOnline ? 'font-semibold text-emerald-300' : 'text-[#8f7962]'
                }
              >
                W:{resolvedWhiteOnline ? '●' : '○'}
              </span>
              <span
                title={blackName ? `အနက် (B): ${blackName}` : 'အနက် (B)'}
                aria-label={blackName ? `Black player ${blackName}` : 'Black player'}
                className={
                  resolvedBlackOnline ? 'font-semibold text-emerald-300' : 'text-[#8f7962]'
                }
              >
                B:{resolvedBlackOnline ? '●' : '○'}
              </span>
              <span
                className={bothConnected ? 'font-semibold text-emerald-300' : 'text-amber-300'}
              >
                {bothConnected ? 'တွဲပြီး' : 'စောင့်နေ'}
              </span>
            </span>
          )}
          {activeRoomCode && isLive && (
            <span className="rounded bg-[#2b1c12] px-1.5 py-0.5 text-[11px] text-[#e9d7bc]">
              #{activeRoomCode}
            </span>
          )}
        </div>
      </div>

      {/* Paste Code & Recent rooms */}
      <div className="flex flex-wrap items-center gap-1.5 px-1">
        <button
          type="button"
          onClick={onPasteRoomCode}
          className="rounded-md border border-[#d9a758]/25 bg-[#2a1a10] px-2.5 py-1 text-[11px] font-semibold text-[#e9d7bc] transition-colors hover:border-amber-400/45 hover:bg-[#3a2518] cursor-pointer"
        >
          ကုဒ်ထည့်
        </button>
        {recentRooms.length > 0 && (
          <>
            <span className="text-[11px] text-[#a6927b]">မကြာသေးမီ:</span>
            {recentRooms.map((code) => (
              <button
                key={code}
                type="button"
                disabled={isConnecting}
                onClick={() => onSelectRecentRoom(code)}
                className={`rounded-md px-2 py-1 font-mono text-[11px] font-semibold transition-colors disabled:opacity-60 cursor-pointer ${
                  activeRoomCode === code
                    ? 'bg-[#d9a758] text-[#23150b]'
                    : 'border border-[#d9a758]/20 bg-[#22150d] text-[#cbb9a2] hover:border-amber-400/40 hover:text-[#f8eedf]'
                }`}
              >
                {code}
              </button>
            ))}
          </>
        )}
      </div>
    </div>
  );
}
