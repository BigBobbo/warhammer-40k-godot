// Game app settings, persisted in localStorage (Godot: SettingsService user://settings.cfg
// + MainMenu's remembered picks). One versioned JSON record; unknown / bad fields fall back
// to the defaults field by field, so an old or hand-edited record never breaks the menu.

export const SETTINGS_KEY = 'w40k-game:settings';

export interface Settings {
  v: 1;
  /** Shown to the opponent in the lobby. */
  playerName: string;
  /** The relay's WebSocket URL ('' = the page's own origin, which is where relay-server.js serves the app). */
  relayUrl: string;
  /** Online turn timer in seconds (0 = off; Godot's TURN_TIMEOUT 90 s). */
  turnTimerS: number;
  /** Hot-seat: cover the board between seats ("pass the device"). */
  hotseatHandoff: boolean;
  /** Show the sync hash / seq strip (debugging). */
  showNetDebug: boolean;
  /** Godot SettingsService.show_terrain_cover_labels (Settings > Visual > Terrain Cover Labels): the board's cover shields. */
  coverLabels: boolean;
  /** The last version whose What's New was shown. */
  lastSeenVersion: string;
  /** The last new-game picks. */
  newGame: {
    armies: { 1: string; 2: string };
    dispositions: { 1: string; 2: string };
    deployment: string;
    terrain: string;
    seed: number;
    mode: GameMode;
  };
}

export type GameMode = 'hotseat' | 'vs_ai' | 'host' | 'join';
export const GAME_MODES: readonly GameMode[] = ['hotseat', 'vs_ai', 'host', 'join'];

export const DEFAULT_SETTINGS: Settings = {
  v: 1,
  playerName: 'Commander',
  relayUrl: '',
  turnTimerS: 90,
  hotseatHandoff: true,
  showNetDebug: false,
  coverLabels: false,
  lastSeenVersion: '',
  newGame: {
    armies: { 1: 'adeptus_custodes', 2: 'orks' },
    dispositions: { 1: 'take_and_hold', 2: 'disruption' },
    deployment: 'hammer_anvil',
    terrain: '',
    seed: 4242,
    mode: 'hotseat',
  },
};

export interface KvRead {
  getItem(key: string): string | null;
}
export interface KvWrite {
  setItem(key: string, value: string): void;
}

const str = (v: unknown, d: string, max = 200): string => (typeof v === 'string' ? v.slice(0, max) : d);
const int = (v: unknown, d: number, lo: number, hi: number): number => (typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, Math.trunc(v))) : d);
const bool = (v: unknown, d: boolean): boolean => (typeof v === 'boolean' ? v : d);
const obj = (v: unknown): { [k: string]: unknown } => (v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as { [k: string]: unknown }) : {});

/** A settings record from anything (a stored JSON value, possibly old or damaged). */
export function normalizeSettings(raw: unknown): Settings {
  const r = obj(raw);
  const d = DEFAULT_SETTINGS;
  const ng = obj(r.newGame);
  const ar = obj(ng.armies);
  const di = obj(ng.dispositions);
  const mode = GAME_MODES.includes(ng.mode as GameMode) ? (ng.mode as GameMode) : d.newGame.mode;
  return {
    v: 1,
    playerName: str(r.playerName, d.playerName, 40).trim() || d.playerName,
    relayUrl: /^(wss?:\/\/\S+)?$/.test(str(r.relayUrl, '')) ? str(r.relayUrl, '') : d.relayUrl,
    turnTimerS: int(r.turnTimerS, d.turnTimerS, 0, 3600),
    hotseatHandoff: bool(r.hotseatHandoff, d.hotseatHandoff),
    showNetDebug: bool(r.showNetDebug, d.showNetDebug),
    coverLabels: bool(r.coverLabels, d.coverLabels),
    lastSeenVersion: str(r.lastSeenVersion, d.lastSeenVersion, 40),
    newGame: {
      armies: { 1: str(ar[1], d.newGame.armies[1]), 2: str(ar[2], d.newGame.armies[2]) },
      dispositions: { 1: str(di[1], d.newGame.dispositions[1]), 2: str(di[2], d.newGame.dispositions[2]) },
      deployment: str(ng.deployment, d.newGame.deployment),
      terrain: str(ng.terrain, d.newGame.terrain),
      seed: int(ng.seed, d.newGame.seed, 0, 2 ** 31 - 1),
      mode,
    },
  };
}

export function loadSettings(kv: KvRead): Settings {
  const raw = kv.getItem(SETTINGS_KEY);
  if (raw === null) return structuredClone(DEFAULT_SETTINGS);
  try {
    return normalizeSettings(JSON.parse(raw));
  } catch {
    return structuredClone(DEFAULT_SETTINGS);
  }
}

export function saveSettings(kv: KvWrite, s: Settings): void {
  kv.setItem(SETTINGS_KEY, JSON.stringify(normalizeSettings(s)));
}

/** The relay URL to use: the setting, else the page's origin as ws(s) (relay-server.js serves both). */
export function relayUrlFor(s: Settings, location: { protocol: string; host: string }): string {
  if (s.relayUrl !== '') return s.relayUrl;
  return `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}`;
}
