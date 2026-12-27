import { Check, Copy, LogOut, MessageSquare } from 'lucide-react';
import type { FormEvent } from 'react';
import type { RoomRole } from '../lib/socket';
import type { PlayerColor } from '../lib/damas';

interface RoomBarProps {
  roomInput: string;
  onRoomInputChange: (val: string) => void;
  onJoinRoom: () => void;
  onLeaveRoom?: () => void;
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
}

export function RoomBar({
  roomInput,
  onRoomInputChange,
  onJoinRoom,
  onLeaveRoom,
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
      {/* Compact room bar (safe on narrow mobile screens) */}
      <form
        onSubmit={handleSubmit}
        className="flex w-full min-w-0 flex-nowrap items-center gap-1.5 overflow-x-auto rounded-lg border border-[#d6cdc0] bg-[#faf7f2] px-2 py-1.5 sm:gap-2 sm:overflow-visible sm:px-2.5 sm:py-2"
      >
        <input
          type="text"
          value={roomInput}
          onChange={(e) =>
            onRoomInputChange(e.target.value.toUpperCase().replace(/[^A-Z0-9_-]/g, ''))
          }
          placeholder="Room"
          aria-label="Room Code"
          maxLength={20}
          autoCapitalize="characters"
          autoCorrect="off"
          spellCheck={false}
          className="h-10 min-w-[76px] flex-1 rounded-md border border-[#d6cdc0] bg-white px-2 font-mono text-[16px] font-medium tracking-wide text-[#231c16] uppercase placeholder:normal-case placeholder:tracking-normal placeholder:text-[#8c7e70] focus:border-[#6e4f34] focus:outline-none focus:ring-2 focus:ring-[#6e4f34]/20 sm:h-8 sm:min-w-[90px] sm:px-2.5 sm:text-xs"
        />

        <button
          type="submit"
          disabled={isConnecting}
          className="h-10 shrink-0 whitespace-nowrap rounded-md bg-[#342419] px-2.5 text-xs font-semibold text-[#faf7f2] transition-colors active:bg-[#23170f] hover:bg-[#4b3628] disabled:cursor-not-allowed disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500 cursor-pointer sm:h-8 sm:px-3"
        >
          {isConnecting ? 'Joining…' : 'Create/Join'}
        </button>

        {(isLive || isConnecting) && onLeaveRoom && (
          <button
            type="button"
            onClick={onLeaveRoom}
            aria-label="Leave room and return to offline solo"
            title="Leave room (Solo)"
            className="inline-flex h-10 min-w-[38px] shrink-0 items-center justify-center gap-1 whitespace-nowrap rounded-md border border-amber-300 bg-amber-50 px-2 text-xs font-medium text-amber-900 transition-colors hover:bg-amber-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500 cursor-pointer sm:h-8 sm:px-2"
          >
            <LogOut className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">Solo</span>
          </button>
        )}

        <button
          type="button"
          onClick={onCopyLink}
          aria-label={copiedLink ? 'Link copied' : 'Copy invite link'}
          className="inline-flex h-10 min-w-[40px] shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-md border border-[#d6cdc0] bg-white px-2 text-xs font-medium text-[#3b2e24] transition-colors active:bg-[#e7dfd3] hover:bg-[#f0ebe2] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500 cursor-pointer sm:h-8 sm:min-w-0 sm:px-2.5"
          title={
            activeRoomCode
              ? `Copy invite link for ?room=${activeRoomCode}`
              : 'Copy invite link (?room=CODE)'
          }
        >
          {copiedLink ? (
            <Check className="h-4 w-4 text-emerald-700 sm:h-3.5 sm:w-3.5" />
          ) : (
            <Copy className="h-4 w-4 sm:h-3.5 sm:w-3.5" />
          )}
          <span className="hidden sm:inline">{copiedLink ? 'Copied' : 'Copy Link'}</span>
        </button>

        {/* Chat toggle button with unread badge */}
        <button
          type="button"
          onClick={onToggleChat}
          aria-label={`Open room chat${unreadChatCount > 0 ? `, ${unreadChatCount} unread` : ''}`}
          title="Room chat"
          className="relative inline-flex h-10 min-w-[40px] shrink-0 items-center justify-center gap-1 whitespace-nowrap rounded-md border border-[#d6cdc0] bg-white px-2 text-xs font-medium text-[#3b2e24] transition-colors active:bg-[#e7dfd3] hover:bg-[#f0ebe2] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500 cursor-pointer sm:h-8 sm:min-w-0 sm:px-2.5"
        >
          <MessageSquare className="h-4 w-4 sm:h-3.5 sm:w-3.5" />
          <span className="hidden sm:inline">Chat</span>
          {unreadChatCount > 0 && (
            <span className="absolute -right-1 -top-1 flex h-4 min-w-[16px] items-center justify-center rounded-full bg-[#b45309] px-1 font-mono text-[10px] font-bold leading-none text-white sm:static sm:ml-0.5">
              {unreadChatCount > 99 ? '99+' : unreadChatCount}
            </span>
          )}
        </button>

        {/* Single status pill: Joining / Live / Offline */}
        <span
          className={`inline-flex h-10 shrink-0 items-center gap-1 whitespace-nowrap rounded-full border px-2 text-[11px] font-semibold sm:h-8 sm:gap-1.5 sm:px-2.5 sm:text-xs ${
            isConnecting
              ? 'border-amber-300 bg-amber-50 text-amber-800'
              : isLive
                ? 'border-emerald-300 bg-emerald-50 text-emerald-800'
                : 'border-[#d6cdc0] bg-[#ece6dc] text-[#5c4f42]'
          }`}
          role="status"
          aria-live="polite"
        >
          <span
            className={`h-1.5 w-1.5 rounded-full ${
              isConnecting ? 'bg-amber-500' : isLive ? 'bg-emerald-600' : 'bg-[#8c7e70]'
            }`}
            aria-hidden="true"
          />
          {isConnecting ? 'Joining…' : isLive ? 'Live' : 'Offline'}
        </span>
      </form>

      {/* Status & presence row */}
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-x-2 gap-y-1 px-1 font-mono text-[11px] tabular-nums text-[#5a4c3f] sm:text-xs">
        <p className="min-w-0 truncate">
          <span>You: </span>
          <span className="font-semibold text-[#231c16]">{role}</span>
          <span aria-hidden="true"> · </span>
          <span>Turn: </span>
          <span className="font-semibold text-[#231c16]">{turn}</span>
          <span aria-hidden="true"> · </span>
          <span>Watchers: </span>
          <span className="font-semibold text-[#231c16]">{watchers}</span>
        </p>

        <div className="flex shrink-0 items-center gap-2">
          {isLive && hasPresence && (
            <span className="inline-flex items-center gap-1.5 text-[10px] sm:text-[11px]">
              <span
                className={
                  resolvedWhiteOnline ? 'font-semibold text-emerald-700' : 'text-[#8c7e70]'
                }
              >
                W:{resolvedWhiteOnline ? '●' : '○'}
              </span>
              <span
                className={
                  resolvedBlackOnline ? 'font-semibold text-emerald-700' : 'text-[#8c7e70]'
                }
              >
                B:{resolvedBlackOnline ? '●' : '○'}
              </span>
              <span
                className={bothConnected ? 'font-semibold text-emerald-700' : 'text-amber-700'}
              >
                {bothConnected ? 'Matched' : 'Waiting'}
              </span>
            </span>
          )}
          {activeRoomCode && isLive && (
            <span className="text-[11px] text-[#7a6b5c]">#{activeRoomCode}</span>
          )}
        </div>
      </div>

      {/* Paste Code & Recent rooms */}
      <div className="flex flex-wrap items-center gap-1.5 px-1">
        <button
          type="button"
          onClick={onPasteRoomCode}
          className="rounded-md bg-[#4b5563] px-2.5 py-1 text-[11px] font-semibold text-white transition-colors hover:bg-[#374151] cursor-pointer"
        >
          Paste Code
        </button>
        {recentRooms.length > 0 && (
          <>
            <span className="text-[11px] text-[#7a6b5c]">Recent:</span>
            {recentRooms.map((code) => (
              <button
                key={code}
                type="button"
                disabled={isConnecting}
                onClick={() => onSelectRecentRoom(code)}
                className={`rounded-md px-2 py-1 font-mono text-[11px] font-semibold transition-colors disabled:opacity-60 cursor-pointer ${
                  activeRoomCode === code
                    ? 'bg-[#342419] text-[#faf7f2]'
                    : 'bg-[#475569] text-white hover:bg-[#334155]'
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
