import { Check, Copy } from 'lucide-react';
import type { FormEvent } from 'react';
import type { RoomRole } from '../lib/socket';
import type { PlayerColor } from '../lib/damas';

interface RoomBarProps {
  roomInput: string;
  onRoomInputChange: (val: string) => void;
  onJoinRoom: () => void;
  onCopyLink: () => void;
  copiedLink: boolean;
  isLive: boolean;
  isConnecting: boolean;
  role: RoomRole;
  turn: PlayerColor;
  watchers: number;
  activeRoomCode: string | null;
}

export function RoomBar({
  roomInput,
  onRoomInputChange,
  onJoinRoom,
  onCopyLink,
  copiedLink,
  isLive,
  isConnecting,
  role,
  turn,
  watchers,
  activeRoomCode,
}: RoomBarProps) {
  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    onJoinRoom();
  };

  return (
    <div className="flex w-full min-w-0 flex-col gap-1.5">
      {/* Compact single-row room bar */}
      <form
        onSubmit={handleSubmit}
        className="flex w-full min-w-0 flex-nowrap items-center gap-1.5 rounded-lg border border-[#d6cdc0] bg-[#faf7f2] px-2 py-1.5 sm:gap-2 sm:px-2.5 sm:py-2"
      >
        <input
          type="text"
          value={roomInput}
          onChange={(e) => onRoomInputChange(e.target.value.toUpperCase().replace(/[^A-Z0-9_-]/g, ''))}
          placeholder="Room"
          aria-label="Room Code"
          maxLength={20}
          autoCapitalize="characters"
          autoCorrect="off"
          spellCheck={false}
          className="h-10 min-w-[68px] flex-1 rounded-md border border-[#d6cdc0] bg-white px-2 font-mono text-[16px] font-medium tracking-wide text-[#231c16] uppercase placeholder:normal-case placeholder:tracking-normal placeholder:text-[#8c7e70] focus:border-[#6e4f34] focus:outline-none focus:ring-2 focus:ring-[#6e4f34]/20 sm:h-8 sm:px-2.5 sm:text-xs"
        />

        <button
          type="submit"
          className="h-10 shrink-0 whitespace-nowrap rounded-md bg-[#342419] px-2.5 text-xs font-semibold text-[#faf7f2] transition-colors active:bg-[#23170f] hover:bg-[#4b3628] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500 cursor-pointer sm:h-8 sm:px-3"
        >
          {isConnecting ? 'Joining…' : 'Create/Join'}
        </button>

        <button
          type="button"
          onClick={onCopyLink}
          aria-label={copiedLink ? 'Link copied' : 'Copy invite link'}
          className="inline-flex h-10 min-w-[40px] shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-md border border-[#d6cdc0] bg-white px-2 text-xs font-medium text-[#3b2e24] transition-colors active:bg-[#e7dfd3] hover:bg-[#f0ebe2] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500 cursor-pointer sm:h-8 sm:min-w-0 sm:px-2.5"
          title={activeRoomCode ? `Copy invite link for ?room=${activeRoomCode}` : 'Copy invite link (?room=CODE)'}
        >
          {copiedLink ? <Check className="h-4 w-4 text-emerald-700 sm:h-3.5 sm:w-3.5" /> : <Copy className="h-4 w-4 sm:h-3.5 sm:w-3.5" />}
          <span className="hidden sm:inline">{copiedLink ? 'Copied' : 'Copy Link'}</span>
        </button>

        {/* Requested single status pill: Offline / Live */}
        <span
          className={`inline-flex h-10 shrink-0 items-center gap-1 whitespace-nowrap rounded-full border px-2 text-[11px] font-semibold sm:h-8 sm:gap-1.5 sm:px-2.5 sm:text-xs ${
            isLive
              ? 'border-emerald-300 bg-emerald-50 text-emerald-800'
              : 'border-[#d6cdc0] bg-[#ece6dc] text-[#5c4f42]'
          }`}
          role="status"
          aria-live="polite"
        >
          <span
            className={`h-1.5 w-1.5 rounded-full ${isLive ? 'bg-emerald-600' : 'bg-[#8c7e70]'}`}
            aria-hidden="true"
          />
          {isLive ? 'Live' : 'Offline'}
        </span>
      </form>

      {/* Single short status line: You: B/W/Watch · Turn: B/W · Watchers: N */}
      <div className="flex min-w-0 items-center justify-between gap-2 px-1 font-mono text-[11px] tabular-nums text-[#5a4c3f] sm:text-xs">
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
        {activeRoomCode && isLive && (
          <span className="shrink-0 text-[11px] text-[#7a6b5c]">#{activeRoomCode}</span>
        )}
      </div>
    </div>
  );
}
