// Cloud armies (Godot: ArmyListManager cloud support + CloudStorage + MainMenu's cloud rows): the
// army lists the Army Builder saved to the relay (GET /api/armies, GET /api/armies/<name>), listed in
// the new-game army pickers as "<Formatted Name> (Cloud)" and downloaded when a game starts.
//
// The relay is the one the app plays through (Settings → relay URL; '' = the page's own origin, where
// relay-server.js serves the app and the builder). The relay's army GETs are shared across players;
// every request carries an X-Player-ID as Godot's CloudStorage and the builder's api.js do: the
// builder's own localStorage key (w40k_player_id), else the desktop game's (GET /api/game-player-id,
// the builder's dev assist), else a new one.

export const PLAYER_ID_KEY = 'w40k_player_id';

export interface Kv {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export type FetchFn = (url: string, init?: { method?: string; headers?: { [k: string]: string } }) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;

/** One entry of a new-game army picker (MainMenu.army_options). */
export interface ArmyOption {
  id: string;
  name: string;
  source: 'local' | 'cloud';
  /** ArmyListManager.get_army_date (YYYY-MM-DD; '' unknown, e.g. a cloud list). */
  date?: string;
}

export type ArmySortMode = 'alphabetical' | 'newest_first';

/**
 * MainMenu._sort_army_options ("Sort By:" Alphabetical / Newest First): by name, or by date newest first (a list with no
 * date last). A new array; ties keep their order.
 */
export function sortArmyOptions(options: readonly ArmyOption[], mode: ArmySortMode): ArmyOption[] {
  const cmp = mode === 'newest_first'
    ? (a: ArmyOption, b: ArmyOption): number => ((a.date ?? '') > (b.date ?? '') ? -1 : (a.date ?? '') < (b.date ?? '') ? 1 : 0)
    : (a: ArmyOption, b: ArmyOption): number => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
  return options.map((o, i) => ({ o, i })).sort((x, y) => cmp(x.o, y.o) || x.i - y.i).map((x) => x.o);
}

/** The relay's HTTP origin for its WebSocket URL (ws://h:p/… → http://h:p, wss → https). */
export function cloudBaseUrl(relayUrl: string): string {
  const u = new URL(relayUrl);
  const proto = u.protocol === 'wss:' || u.protocol === 'https:' ? 'https:' : 'http:';
  return `${proto}//${u.host}`;
}

/** MainMenu._format_army_name: "adeptus_custodes" → "Adeptus Custodes" (each word's first letter upper-cased, the rest kept). */
export function formatArmyName(armyId: string): string {
  return armyId
    .split('_')
    .filter((w) => w !== '')
    .map((w) => w[0].toUpperCase() + w.slice(1))
    .join(' ');
}

/** MainMenu._format_date_display: "2025-03-07" → "Mar 7, 2025" ('' stays ''; anything else is shown as is). */
export function formatDateDisplay(date: string): string {
  if (date === '') return '';
  const parts = date.split('-');
  if (parts.length !== 3) return date;
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const m = (parseInt(parts[1], 10) || 0) - 1;
  if (m < 0 || m >= 12) return date;
  return `${months[m]} ${parseInt(parts[2], 10) || 0}, ${parts[0]}`;
}

/**
 * MainMenu._on_cloud_armies_loaded's label: "<Formatted Name> (Cloud)", then " (<date>)" when the army has a
 * date. (Godot's get_army_date reads res:// / user:// files only, so a cloud army's date is always '' there.)
 */
export function cloudArmyLabel(armyId: string, date = ''): string {
  const base = `${formatArmyName(armyId)} (Cloud)`;
  const d = formatDateDisplay(date);
  return d === '' ? base : `${base} (${d})`;
}

/** ArmyListManager.is_army_selectable for a cloud name: tutorial_* lists are never offered. */
export function cloudArmySelectable(armyId: string): boolean {
  return !armyId.startsWith('tutorial_');
}

/** ArmyListManager._on_cloud_armies_list_received: the names in GET /api/armies' answer (entries are {army_name} or strings). */
export function cloudArmyNames(answer: unknown): string[] {
  const list = (answer !== null && typeof answer === 'object' && Array.isArray((answer as { armies?: unknown }).armies) ? (answer as { armies: unknown[] }).armies : []) as unknown[];
  const out: string[] = [];
  for (const e of list) {
    const name = typeof e === 'string' ? e : e !== null && typeof e === 'object' ? String((e as { army_name?: unknown }).army_name ?? '') : '';
    if (name !== '') out.push(name);
  }
  return out;
}

/**
 * MainMenu._on_cloud_armies_loaded: the cloud armies not already offered (a bundled list or an earlier
 * fetch of the same name keeps its entry), appended in the server's order. Returns the new entries.
 */
export function addCloudArmies(options: ArmyOption[], cloudNames: readonly string[]): ArmyOption[] {
  const existing = new Set(options.map((o) => o.id));
  const added: ArmyOption[] = [];
  for (const name of cloudNames) {
    if (existing.has(name) || !cloudArmySelectable(name)) continue;
    const o: ArmyOption = { id: name, name: cloudArmyLabel(name), source: 'cloud' };
    options.push(o);
    existing.add(name);
    added.push(o);
  }
  return added;
}

/** The relay's army store for one player id (CloudStorage list_armies / get_army + ArmyListManager's cache). */
export class CloudArmies {
  readonly base: string;
  private readonly kv: Kv;
  private readonly fetchFn: FetchFn;
  private readonly makeId: () => string;
  private id: string | null = null;
  private readonly cache = new Map<string, string>();

  constructor(base: string, kv: Kv, fetchFn: FetchFn, makeId: () => string = randomPlayerId) {
    this.base = base;
    this.kv = kv;
    this.fetchFn = fetchFn;
    this.makeId = makeId;
  }

  /** builder-core api.js initPlayerId: the stored id, else the desktop game's (dev), else a new one (stored). */
  async playerId(): Promise<string> {
    if (this.id !== null) return this.id;
    let id = '';
    try {
      id = this.kv.getItem(PLAYER_ID_KEY) ?? '';
    } catch {
      /* storage blocked */
    }
    if (id.length <= 8) {
      id = '';
      try {
        const r = await this.fetchFn(`${this.base}/api/game-player-id`);
        if (r.ok) {
          const d = (await r.json()) as { player_id?: unknown };
          if (typeof d.player_id === 'string' && d.player_id.length > 8) id = d.player_id;
        }
      } catch {
        /* the relay may not expose it */
      }
      if (id === '') id = this.makeId();
      try {
        this.kv.setItem(PLAYER_ID_KEY, id);
      } catch {
        /* best effort */
      }
    }
    this.id = id;
    return id;
  }

  private async request(path: string): Promise<unknown> {
    const r = await this.fetchFn(`${this.base}${path}`, { method: 'GET', headers: { 'X-Player-ID': await this.playerId() } });
    let data: unknown = null;
    try {
      data = await r.json();
    } catch {
      /* non-JSON error body */
    }
    if (!r.ok) throw new Error(String((data as { error?: unknown } | null)?.error ?? `GET ${path} failed (${r.status})`));
    return data;
  }

  /** ArmyListManager.load_cloud_armies: the names of this player's cloud armies. */
  async list(): Promise<string[]> {
    return cloudArmyNames(await this.request('/api/armies'));
  }

  /** ArmyListManager.fetch_cloud_army: the army JSON text (cached after the first download). */
  async armyText(name: string): Promise<string> {
    const hit = this.cache.get(name);
    if (hit !== undefined) return hit;
    const d = (await this.request(`/api/armies/${encodeURIComponent(name)}`)) as { army_data?: unknown } | null;
    const raw = d?.army_data;
    if (raw === undefined || raw === null) throw new Error(`cloud army ${name} has no army_data`);
    const text = typeof raw === 'string' ? raw : JSON.stringify(raw);
    this.cache.set(name, text);
    return text;
  }
}

/** A version-4-shaped id (builder-core api.js uuid()). */
export function randomPlayerId(): string {
  const hex = '0123456789abcdef';
  let out = '';
  for (let i = 0; i < 32; i++) {
    if (i === 8 || i === 12 || i === 16 || i === 20) out += '-';
    out += hex[Math.floor(Math.random() * 16)];
  }
  return out;
}
