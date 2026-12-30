// Game app settings, persisted in localStorage (Godot: SettingsService user://settings.cfg
// + MainMenu's remembered picks). One versioned JSON record; unknown / bad fields fall back
// to the defaults field by field, so an old or hand-edited record never breaks the menu.
// `godot` holds SettingsService's values (ui-kit's SettingsMenu: audio, visual, gameplay, ...) and `bindings` the
// KeybindingManager table; hotseatHandoff / coverLabels stay the app's own fields and are mirrored into the menu as
// hotseat_handoff_enabled / show_terrain_cover_labels (settingsMenuValues / fromSettingsMenu).

import { HOTKEY_BINDINGS, SETTINGS_DEFAULTS } from '@w40k/ui-kit';
import type { HotkeyBinding, SecondaryChoices, SettingsValues } from '@w40k/ui-kit';
import { isNewAi } from './seats.ts';
import type { AiKind } from './seats.ts';

const kindOf = (k: unknown): '' | AiKind => (isNewAi(k) ? k : '');

export const SETTINGS_KEY = 'w40k-game:settings';

/**
 * The record's version. 2: the default armies became custodes_moritoi / multiple_orkasms. The whole record is saved on any
 * change (What's New's "Got it" too), so a version 1 record still on exactly the old defaults was never a choice: it takes the new ones.
 */
export const SETTINGS_VERSION = 2;

export interface Settings {
  v: typeof SETTINGS_VERSION;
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
  /** SettingsService's values (ui-kit SettingsMenu) other than the two mirrored above; missing keys = defaults. */
  godot: Partial<SettingsValues>;
  /** KeybindingManager's table as rebound in Settings > Controls (null = the defaults). */
  bindings: HotkeyBinding[] | null;
  /** The last new-game picks. */
  newGame: {
    armies: { 1: string; 2: string };
    dispositions: { 1: string; 2: string };
    deployment: string;
    terrain: string;
    seed: number;
    mode: GameMode;
    /** Secondary missions per player (MainMenu P2-85: Tactical / Fixed + the two Fixed picks). */
    secondaries: SecondaryChoices;
    /** vs AI: the AI's seat (MainMenu playerN_type: Human / AI per seat; default P2 = AI, as Godot's form). */
    aiSeat: 1 | 2;
    /** Which AI plays each AI seat (the menu's "AI" choice). */
    aiKinds: { 1: '' | AiKind; 2: '' | AiKind };
    /** MainMenu's play-and-pass seat names (game_config player<N>_name; '' = "Player N"). */
    names: { 1: string; 2: string };
  };
}

export type GameMode = 'hotseat' | 'vs_ai' | 'watch' | 'host' | 'join';
export const GAME_MODES: readonly GameMode[] = ['hotseat', 'vs_ai', 'watch', 'host', 'join'];

export const DEFAULT_SETTINGS: Settings = {
  v: SETTINGS_VERSION,
  playerName: 'Commander',
  relayUrl: '',
  turnTimerS: 90,
  hotseatHandoff: true,
  showNetDebug: false,
  coverLabels: false,
  lastSeenVersion: '',
  godot: {},
  bindings: null,
  newGame: {
    // each with its list's own Force Disposition: the form keeps the remembered one when it opens
    armies: { 1: 'custodes_moritoi', 2: 'multiple_orkasms' },
    dispositions: { 1: 'take_and_hold', 2: 'purge_the_foe' },
    deployment: 'hammer_anvil',
    terrain: '',
    seed: 4242,
    mode: 'hotseat',
    secondaries: { 1: { mode: 'tactical', missions: [] }, 2: { mode: 'tactical', missions: [] } },
    aiSeat: 2,
    aiKinds: { 1: '', 2: '' },
    names: { 1: '', 2: '' },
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
  const untouched = isV1DefaultArmies(r, ng);
  const ar = untouched ? {} : obj(ng.armies);
  const di = untouched ? {} : obj(ng.dispositions);
  const mode = GAME_MODES.includes(ng.mode as GameMode) ? (ng.mode as GameMode) : d.newGame.mode;
  return {
    v: SETTINGS_VERSION,
    playerName: str(r.playerName, d.playerName, 40).trim() || d.playerName,
    relayUrl: /^(wss?:\/\/\S+)?$/.test(str(r.relayUrl, '')) ? str(r.relayUrl, '') : d.relayUrl,
    turnTimerS: int(r.turnTimerS, d.turnTimerS, 0, 3600),
    hotseatHandoff: bool(r.hotseatHandoff, d.hotseatHandoff),
    showNetDebug: bool(r.showNetDebug, d.showNetDebug),
    coverLabels: bool(r.coverLabels, d.coverLabels),
    lastSeenVersion: str(r.lastSeenVersion, d.lastSeenVersion, 40),
    godot: godotValues(r.godot),
    bindings: bindingsOf(r.bindings),
    newGame: {
      armies: { 1: str(ar[1], d.newGame.armies[1]), 2: str(ar[2], d.newGame.armies[2]) },
      dispositions: { 1: str(di[1], d.newGame.dispositions[1]), 2: str(di[2], d.newGame.dispositions[2]) },
      deployment: str(ng.deployment, d.newGame.deployment),
      terrain: str(ng.terrain, d.newGame.terrain),
      seed: int(ng.seed, d.newGame.seed, 0, 2 ** 31 - 1),
      mode,
      secondaries: secondariesOf(ng.secondaries),
      aiSeat: ng.aiSeat === 1 ? 1 : 2,
      aiKinds: { 1: kindOf(obj(ng.aiKinds)[1]), 2: kindOf(obj(ng.aiKinds)[2]) },
      // _create_seat_name_edit: max_length 20
      names: { 1: str(obj(ng.names)[1], '').trim().slice(0, 20), 2: str(obj(ng.names)[2], '').trim().slice(0, 20) },
    },
  };
}

/** A version 1 record whose armies are still that version's defaults (see SETTINGS_VERSION). */
function isV1DefaultArmies(r: { [k: string]: unknown }, ng: { [k: string]: unknown }): boolean {
  const ar = obj(ng.armies);
  return r.v === 1 && ar[1] === 'adeptus_custodes' && ar[2] === 'orks';
}

/** A stored Tactical / Fixed choice per player (anything else: Tactical; Fixed keeps at most two mission ids). */
function secondariesOf(raw: unknown): SecondaryChoices {
  const r = obj(raw);
  const one = (v: unknown): SecondaryChoices[1] => {
    const o = obj(v);
    const fixed = o.mode === 'fixed';
    return { mode: fixed ? 'fixed' : 'tactical', missions: fixed && Array.isArray(o.missions) ? o.missions.slice(0, 2).map((m) => str(m, '', 60)).filter((m) => m !== '') : [] };
  };
  return { 1: one(r[1]), 2: one(r[2]) };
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

/** Only SettingsService keys, each of its default's type (a stored record from another version keeps what still fits). */
function godotValues(raw: unknown): Partial<SettingsValues> {
  const out: { [k: string]: unknown } = {};
  for (const [k, v] of Object.entries(obj(raw))) {
    if (!(k in SETTINGS_DEFAULTS)) continue;
    const d = (SETTINGS_DEFAULTS as unknown as { [k: string]: unknown })[k];
    if (typeof v === typeof d && (typeof v !== 'number' || Number.isFinite(v))) out[k] = v;
  }
  return out as Partial<SettingsValues>;
}

/** A stored binding table, kept only when it lists the same actions as KeybindingManager's (else the defaults). */
function bindingsOf(raw: unknown): HotkeyBinding[] | null {
  if (!Array.isArray(raw)) return null;
  const ids = new Set(HOTKEY_BINDINGS.map((b) => b.id));
  const rows = raw.filter((b): b is HotkeyBinding => obj(b).id !== undefined && ids.has(String(obj(b).id)) && typeof obj(b).key === 'string');
  return rows.length === HOTKEY_BINDINGS.length ? rows.map((b) => migrateSlotSave({ ...b })) : null;
}

/**
 * A table saved before the web moved save_slot_1..5 from Godot's Ctrl+N to Alt+N (web-deviations #1): a slot save
 * still on exactly the old default (Ctrl+N, nothing else) takes the new one; a key the player chose stays.
 */
function migrateSlotSave(b: HotkeyBinding): HotkeyBinding {
  const m = /^save_slot_([1-5])$/.exec(b.id);
  if (m === null || b.key !== m[1] || (b.alt ?? '') !== '') return b;
  const mods = b.mods ?? {};
  if (!mods.ctrl || mods.shift || mods.alt || mods.meta) return b;
  return { ...b, mods: { alt: true } };
}

/** The SettingsMenu's values for these settings (the two app fields mirrored in). */
export function settingsMenuValues(s: Settings): SettingsValues {
  return { ...SETTINGS_DEFAULTS, ...s.godot, hotseat_handoff_enabled: s.hotseatHandoff, show_terrain_cover_labels: s.coverLabels };
}

/** These settings after a SettingsMenu change (SettingsService saves on every change, as here). */
export function fromSettingsMenu(s: Settings, v: SettingsValues): Settings {
  const { hotseat_handoff_enabled, show_terrain_cover_labels, ...rest } = v;
  const godot: { [k: string]: unknown } = {};
  for (const [k, val] of Object.entries(rest)) if ((SETTINGS_DEFAULTS as unknown as { [k: string]: unknown })[k] !== val) godot[k] = val;
  return { ...s, hotseatHandoff: hotseat_handoff_enabled, coverLabels: show_terrain_cover_labels, godot: godot as Partial<SettingsValues> };
}
