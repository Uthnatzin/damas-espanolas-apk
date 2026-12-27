import { Share } from '@capacitor/share';

const RECENT_KEY = 'damas_recent_rooms_v1';

export function normalizeRoomCode(raw: string): string {
  return raw
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9_-]/g, '')
    .slice(0, 20);
}

export function loadRecentRooms(): string[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(RECENT_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed)
      ? parsed.map((x) => normalizeRoomCode(String(x))).filter(Boolean)
      : [];
  } catch {
    return [];
  }
}

export function saveRecentRoom(code: string): string[] {
  const clean = normalizeRoomCode(code);
  if (!clean || typeof window === 'undefined') return loadRecentRooms();
  const next = [clean, ...loadRecentRooms().filter((c) => c !== clean)].slice(0, 6);
  window.localStorage.setItem(RECENT_KEY, JSON.stringify(next));
  return next;
}

export async function shareRoom(code: string, link: string): Promise<'shared' | 'copied' | 'cancelled'> {
  const text = `Damas Españolas Room: ${code}\n${link}`;
  try {
    await Share.share({
      title: 'Damas Españolas Invite',
      text,
      url: link,
      dialogTitle: 'Share Room Code',
    });
    return 'shared';
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message.toLowerCase() : '';
    if (msg.includes('cancel') || msg.includes('dismiss')) return 'cancelled';

    if (typeof navigator !== 'undefined' && navigator.share) {
      try {
        await navigator.share({ title: 'Damas Españolas Invite', text, url: link });
        return 'shared';
      } catch {
        return 'cancelled';
      }
    }

    if (typeof navigator !== 'undefined' && navigator.clipboard) {
      await navigator.clipboard.writeText(link);
      return 'copied';
    }
    return 'cancelled';
  }
}
