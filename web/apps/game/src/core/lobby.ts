// Online lobby records: the games this browser hosts or joined, kept for "Resume"
// (Godot: LobbyUI + GameCodeManager; the relay's 6-character codes). A host keeps
// its Room in localStorage (KvRoomStore) under its room id; a guest keeps the code,
// its seat token and the room id. Both survive a reload / a crashed tab.

export const LOBBY_KEY = 'w40k-game:online-games';
/** relay-server.js CODE_CHARS (no 0/O/1/I/L). */
export const CODE_CHARS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
export const CODE_LENGTH = 6;
/** Finished or abandoned records older than this are dropped. */
export const LOBBY_TTL_MS = 7 * 24 * 3600 * 1000;

export interface OnlineGame {
  /** The Room's id (stable for the game; the relay code can change when the host re-opens). */
  roomId: string;
  role: 'host' | 'guest';
  /** The seat this browser plays. */
  seat: number;
  /** This seat's token (the host also keeps the guest's: it hands it over in the invite). */
  token: string;
  guestToken?: string;
  /** The relay code last used (what the guest types). */
  code: string;
  /** "Custodes vs Orks · Hammer and Anvil" */
  label: string;
  createdAt: number;
  updatedAt: number;
  /** The last result this browser applied (a guest resumes with catch-up from here). */
  lastSeq: number;
  ended?: { winner: number; reason: string };
}

export interface Kv {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

/** A code as typed ("abc-def", " a b c d e f ") -> "ABCDEF", or null when it cannot be one. */
export function normalizeCode(raw: string): string | null {
  const c = raw.toUpperCase().replace(/[\s-]/g, '');
  if (c.length !== CODE_LENGTH) return null;
  for (const ch of c) if (!CODE_CHARS.includes(ch)) return null;
  return c;
}

/** "ABCDEF" -> "ABC-DEF" (display). */
export function formatCode(code: string): string {
  return code.length === CODE_LENGTH ? `${code.slice(0, 3)}-${code.slice(3)}` : code;
}

/**
 * An invite: what the guest needs besides the relay code — the room id and its seat token.
 * Carried in the link's hash (never sent to the relay as a query) and pasteable as text.
 */
export interface Invite {
  code: string;
  roomId: string;
  token: string;
}

export function inviteToHash(i: Invite): string {
  return `#join=${encodeURIComponent(i.code)}.${encodeURIComponent(i.roomId)}.${encodeURIComponent(i.token)}`;
}

/** An invite from a link's hash or a pasted "CODE.room.token" / link (null: not one). */
export function parseInvite(text: string): Invite | null {
  const t = text.trim();
  const m = /(?:#join=)?([A-Za-z0-9-]+)\.([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]+)\s*$/.exec(t.includes('#join=') ? t.slice(t.indexOf('#join=')) : t);
  if (m === null) return null;
  const code = normalizeCode(decodeURIComponent(m[1]));
  if (code === null) return null;
  return { code, roomId: decodeURIComponent(m[2]), token: decodeURIComponent(m[3]) };
}

/** A random id / token (base64url of `bytes` random bytes). */
export function randomToken(bytes = 16, rnd: (buf: Uint8Array) => Uint8Array = (b) => crypto.getRandomValues(b)): string {
  const b = rnd(new Uint8Array(bytes));
  let s = '';
  for (const x of b) s += String.fromCharCode(x);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function loadGames(kv: Kv, now = Date.now()): OnlineGame[] {
  let list: unknown;
  try {
    list = JSON.parse(kv.getItem(LOBBY_KEY) ?? '[]');
  } catch {
    list = [];
  }
  if (!Array.isArray(list)) return [];
  return (list as OnlineGame[])
    .filter((g) => g !== null && typeof g === 'object' && typeof g.roomId === 'string' && (g.role === 'host' || g.role === 'guest'))
    .filter((g) => !(g.ended !== undefined && now - Number(g.updatedAt ?? 0) > LOBBY_TTL_MS))
    .sort((a, b) => Number(b.updatedAt) - Number(a.updatedAt));
}

/** Insert or update (by roomId + role). */
export function saveGame(kv: Kv, g: OnlineGame): OnlineGame[] {
  const list = loadGames(kv).filter((x) => !(x.roomId === g.roomId && x.role === g.role));
  list.unshift(g);
  kv.setItem(LOBBY_KEY, JSON.stringify(list.slice(0, 20)));
  return list;
}

export function forgetGame(kv: Kv, roomId: string, role: OnlineGame['role']): OnlineGame[] {
  const list = loadGames(kv).filter((x) => !(x.roomId === roomId && x.role === role));
  kv.setItem(LOBBY_KEY, JSON.stringify(list));
  return list;
}

/** Games that can be resumed (not ended), newest first. */
export function resumable(kv: Kv): OnlineGame[] {
  return loadGames(kv).filter((g) => g.ended === undefined);
}
