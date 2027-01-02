import { Check, Copy, LogOut, MessageSquare, Users } from 'lucide-react';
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
  onlineCount?: number;
}

export function RoomBar({
  roomInput: _roomInput,
  onRoomInputChange: _onRoomInputChange,
  onJoinRoom: _onJoinRoom,
  onLeaveRoom,
  onOpenLobby,
  onCopyLink,
  onPasteRoomCode: _onPasteRoomCode,
  onSelectRecentRoom: _onSelectRecentRoom,
  recentRooms: _recentRooms,
  copiedLink,
  isLive,
  isConnecting,
  role,
  turn,
  watchers,
  activeRoomCode: _activeRoomCode,
  unreadChatCount,
  onToggleChat,
  whiteOnline,
  blackOnline,
  whiteName,
  blackName,
  onlineCount,
}: RoomBarProps) {
  const resolvedWhiteOnline = whiteOnline ?? (isLive && role === 'W');
  const resolvedBlackOnline = blackOnline ?? (isLive && role === 'B');
  const hasPresence = whiteOnline !== undefined || blackOnline !== undefined || isLive;
  const bothConnected = Boolean(resolvedWhiteOnline && resolvedBlackOnline);

  const turnLabel = turn === 'W' ? 'အဖြူ (W)' : 'အနက် (B)';
  const roleLabel =
    role === 'W' ? 'အဖြူ (W)' : role === 'B' ? 'အနက် (B)' : 'ကြည့်ရှုသူ (Watch)';

  return (
    <div lang="my" className="mm-unicode flex w-full min-w-0 flex-col gap-1.5">
      {/* Lobby-first top bar without room-code controls */}
      <div className="teak-panel flex w-full min-w-0 flex-wrap items-center gap-1.5 rounded-xl px-2.5 py-2 sm:flex-nowrap sm:gap-2">
        <span className="hidden shrink-0 rounded-lg border border-[#d9a758]/35 bg-[#24160e] px-2.5 py-1.5 text-xs font-bold tracking-wide text-amber-300 md:inline-flex">
          ကျားကွက်၃၂
        </span>

        {onOpenLobby && (
          <button
            type="button"
            onClick={onOpenLobby}
            className="inline-flex h-10 flex-1 shrink-0 items-center justify-center gap-2 whitespace-nowrap rounded-lg bg-gradient-to-b from-amber-500 to-amber-600 px-3.5 text-xs font-bold text-[#23150b] shadow-sm transition-all hover:from-amber-400 hover:to-amber-500 active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 cursor-pointer sm:h-9 sm:flex-initial"
          >
            <Users className="h-4 w-4 shrink-0" />
            <span>စုရပ် (ကစားဖော်ရှာခန်း)</span>
          </button>
        )}

        {isLive && (
          <button
            type="button"
            onClick={onCopyLink}
            aria-label={copiedLink ? 'Link copied' : 'Copy invite link'}
            title="ဖိတ်လင့်ခ် ကူးယူရန်"
            className="inline-flex h-10 min-w-[40px] shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-lg border border-[#d9a758]/25 bg-[#24160e] px-2.5 text-xs font-medium text-[#e9d7bc] transition-colors hover:border-amber-400/45 hover:bg-[#342116] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 cursor-pointer sm:h-9"
          >
            {copiedLink ? (
              <Check className="h-4 w-4 text-emerald-400" />
            ) : (
              <Copy className="h-4 w-4" />
            )}
            <span className="hidden sm:inline">{copiedLink ? 'ကူးပြီး' : 'လင့်ခ်ကူးမယ်'}</span>
          </button>
        )}

        <button
          type="button"
          onClick={onToggleChat}
          aria-label={`Open room chat${unreadChatCount > 0 ? `, ${unreadChatCount} unread` : ''}`}
          title="အခန်းတွင်း စကားပြော"
          className="relative inline-flex h-10 min-w-[40px] shrink-0 items-center justify-center gap-1 whitespace-nowrap rounded-lg border border-[#d9a758]/25 bg-[#24160e] px-2.5 text-xs font-medium text-[#e9d7bc] transition-colors hover:border-amber-400/45 hover:bg-[#342116] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 cursor-pointer sm:h-9"
        >
          <MessageSquare className="h-4 w-4" />
          <span className="hidden sm:inline">စကားပြော</span>
          {unreadChatCount > 0 && (
            <span className="absolute -right-1 -top-1 flex h-4 min-w-[16px] items-center justify-center rounded-full bg-amber-500 px-1 font-mono text-[10px] font-bold leading-none text-[#23150b] sm:static sm:ml-0.5">
              {unreadChatCount > 99 ? '99+' : unreadChatCount}
            </span>
          )}
        </button>

        {(isLive || isConnecting) && onLeaveRoom && (
          <button
            type="button"
            onClick={onLeaveRoom}
            aria-label="Leave room and return to offline solo"
            title="အခန်းမှ ထွက်မယ် (Solo)"
            className="inline-flex h-10 shrink-0 items-center justify-center gap-1 whitespace-nowrap rounded-lg border border-amber-400/35 bg-[#362213] px-2.5 text-xs font-medium text-amber-200 transition-colors hover:bg-[#492f1a] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 cursor-pointer sm:h-9"
          >
            <LogOut className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">ထွက်မယ်</span>
          </button>
        )}

        <span
          className={`inline-flex h-10 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border px-2.5 text-[11px] font-semibold sm:h-9 sm:text-xs ${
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
      </div>

      {/* Status & presence row */}
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-x-2 gap-y-1 px-1 font-mono text-[11px] tabular-nums text-[#cbb9a2] sm:text-xs">
        <p className="min-w-0 truncate">
          <span className="font-sans font-semibold text-amber-300/90 md:hidden">ကျားကွက်၃၂ · </span>
          <span>သင်: </span>
          <span className="font-semibold text-[#f8eedf]">{roleLabel}</span>
          <span aria-hidden="true"> · </span>
          <span>အလှည့်: </span>
          <span className="font-semibold text-[#f8eedf]">{turnLabel}</span>
          <span aria-hidden="true"> · </span>
          <span>ကြည့်ရှုသူ: </span>
          <span className="font-semibold text-[#f8eedf]">{watchers}</span>
        </p>

        <div className="flex shrink-0 items-center gap-1.5 text-[10px] sm:text-[11px]">
          {typeof onlineCount === 'number' && (
            <span className="rounded bg-[#2b1c12] px-1.5 py-0.5 font-mono text-[11px] font-semibold text-amber-300">
              {onlineCount} ဦး
            </span>
          )}

          {isLive && hasPresence && (
            <>
              <span
                title={whiteName ? `အဖြူ (W): ${whiteName}` : 'အဖြူ (W)'}
                aria-label={whiteName ? `White player ${whiteName}` : 'White player'}
                className={
                  resolvedWhiteOnline ? 'font-semibold text-emerald-300' : 'text-[#8f7962]'
                }
              >
                {whiteName ? `${whiteName}:` : 'W:'}
                {resolvedWhiteOnline ? '●' : '○'}
              </span>
              <span
                title={blackName ? `အနက် (B): ${blackName}` : 'အနက် (B)'}
                aria-label={blackName ? `Black player ${blackName}` : 'Black player'}
                className={
                  resolvedBlackOnline ? 'font-semibold text-emerald-300' : 'text-[#8f7962]'
                }
              >
                {blackName ? `${blackName}:` : 'B:'}
                {resolvedBlackOnline ? '●' : '○'}
              </span>
              <span
                className={bothConnected ? 'font-semibold text-emerald-300' : 'text-amber-300'}
              >
                {bothConnected ? 'တွဲပြီး' : 'စောင့်နေ'}
              </span>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
