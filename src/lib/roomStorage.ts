const RECENT_KEY = 'damas_recent_rooms_v1';

export interface ShareRoomResult {
  ok: boolean;
  method?: 'share' | 'clipboard';
  cancelled?: boolean;
}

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
  try {
    window.localStorage.setItem(RECENT_KEY, JSON.stringify(next));
  } catch {
    // Ignore storage quota errors
  }
  return next;
}

function buildRoomLink(code: string, explicitLink?: string): string {
  if (explicitLink && explicitLink.trim()) return explicitLink.trim();
  if (typeof window === 'undefined') return code;
  const url = new URL(window.location.href);
  url.searchParams.set('room', code);
  return url.toString();
}

export async function shareRoom(code: string, link?: string): Promise<ShareRoomResult> {
  const cleanCode = normalizeRoomCode(code) || code.trim();
  const inviteUrl = buildRoomLink(cleanCode, link);
  const text = `ကျားကွက်၃၂ မှာ ကျားထိုးရအောင် — Room: ${cleanCode}\n${inviteUrl}`;

  if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
    try {
      await navigator.share({
        title: 'ကျားကွက်၃၂',
        text,
        url: inviteUrl,
      });
      return { ok: true, method: 'share' };
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message.toLowerCase() : '';
      if (msg.includes('cancel') || msg.includes('abort') || msg.includes('dismiss')) {
        return { ok: false, cancelled: true };
      }
    }
  }

  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(inviteUrl);
      return { ok: true, method: 'clipboard' };
    } catch {
      return { ok: false };
    }
  }

  return { ok: false };
}
