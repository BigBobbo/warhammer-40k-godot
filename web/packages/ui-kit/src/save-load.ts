// Save & Load (session Z3): Godot's in-game SaveLoadDialog (40k/scripts/SaveLoadDialog.gd) and the parts of
// SaveLoadManager it drives (40k/autoloads/SaveLoadManager.gd), for the browser.
//   * a save is the engine's own .w40ksave text (StateSerializer.serialize_game_state: serializeGameState) with
//     SaveLoadManager._create_save_metadata's metadata beside it (version, created_at, game_state, save_info, preview);
//   * the saves live in the browser (IndexedDB; idbSaveStore), named; "quicksave" and "slot_1".."slot_5" as in Godot;
//   * the dialog: "SAVE & LOAD GAME" — Create New Save (name, or a timestamp), Save Slots 1..5 (Save / Load / X),
//     Existing Saves (filter, sort, list, preview), Load / Delete / Export / Import, Main Menu / Close, with Godot's
//     confirmation texts; the hotkeys: quick save "[", quick load "]", Alt+1..5 save to a slot (Godot: Ctrl+1..5, web-deviations #1), Shift+1..5 load one
//     (KeybindingManager defaults; Main._unhandled_input).
// The host (the game app) supplies the current state and what "load" means (a new game from the loaded state).

import { CURRENT_VERSION, base64ToBytes, computeStateHash, isCompressed, loadSave, serializeGameState } from '@w40k/engine/state';
import { esc } from './model.ts';
import { HOTKEY_BINDINGS, hotkeyActions } from './hotkeys.ts';
import type { HotkeyBinding } from './hotkeys.ts';
import type { Dict, State } from './model.ts';

// ------------------------------------------------------------------ metadata (SaveLoadManager)

/** GameState.Phase, in order (SaveLoadDialog._get_phase_name title-cases the enum key). */
const PHASE_KEYS = ['FORMATIONS', 'DEPLOYMENT', 'REDEPLOYMENT', 'ROLL_OFF', 'SCOUT', 'SCOUT_MOVES', 'COMMAND', 'MOVEMENT', 'SHOOTING', 'CHARGE', 'FIGHT', 'SCORING', 'MORALE', 'FIRST_TURN_ROLLOFF'];
/** SaveLoadManager.MAX_SAVE_SLOTS */
export const MAX_SAVE_SLOTS = 5;
export const QUICKSAVE_NAME = 'quicksave';
export const slotName = (slot: number): string => `slot_${slot}`;

export interface PlayerPreview {
  faction: string;
  detachment: string;
  points: number;
  vp: number;
  primary_vp: number;
  secondary_vp: number;
  cp: number;
  total_units: number;
  alive_units: number;
  total_models: number;
  alive_models: number;
  unit_names: string[];
}

export interface SaveMetadata {
  version: string;
  /** unix seconds */
  created_at: number;
  game_state: { turn: number; battle_round: number; turn_number: number; phase: number; active_player: number; game_id: string; player1_type: string; player2_type: string; is_multiplayer: boolean };
  save_info: { save_type: string; description: string; tags: string[] };
  preview: { players: { [p: string]: PlayerPreview }; battle_round: number };
  [k: string]: unknown;
}

const n = (v: unknown, d = 0): number => (typeof v === 'number' && Number.isFinite(v) ? v : Number(v ?? d) || d);

/** ArmyDetachments11e.det_key */
const detKey = (name: string): string => name.replace(/[\u2018\u2019]/g, "'").trim().toLowerCase();

/** ArmyDetachments11e.names_from_faction: the primary detachment first, then faction.detachments, deduped by det_key. */
export function detachmentNames(f: Dict): string[] {
  const primary = String(f.detachment ?? '').trim();
  const raw: unknown[] = [primary];
  const fd = f.detachments;
  if (Array.isArray(fd) && fd.length > 0) {
    const rest = fd.slice();
    if (primary !== '' && detKey(String(rest[0])) !== detKey(primary)) rest.shift();
    raw.push(...rest);
  }
  const out: string[] = [];
  const seen = new Set<string>();
  for (const x of raw) {
    const nm = String(x).trim();
    if (nm === '' || seen.has(detKey(nm))) continue;
    seen.add(detKey(nm));
    out.push(nm);
  }
  return out;
}

/** SaveLoadManager._build_preview_data (SAVE-11). */
export function buildPreview(state: State): SaveMetadata['preview'] {
  const st = state as Dict;
  const players: { [p: string]: PlayerPreview } = {};
  for (const pid of ['1', '2']) {
    const f = (st.factions?.[pid] ?? {}) as Dict;
    const pl = (st.players?.[pid] ?? {}) as Dict;
    let totalUnits = 0;
    let aliveUnits = 0;
    let totalModels = 0;
    let aliveModels = 0;
    const names: string[] = [];
    for (const [uid, u] of Object.entries((st.units ?? {}) as Dict)) {
      if (Math.trunc(n((u as Dict).owner)) !== Number(pid)) continue;
      totalUnits++;
      let alive = false;
      for (const m of ((u as Dict).models ?? []) as Dict[]) {
        totalModels++;
        if (m.alive ?? true) {
          aliveModels++;
          alive = true;
        }
      }
      if (alive) aliveUnits++;
      names.push(String((u as Dict).meta?.name ?? uid));
    }
    players[pid] = { faction: String(f.name ?? 'Unknown'), detachment: detachmentNames(f).join(' + '), points: n(f.points), vp: n(pl.vp), primary_vp: n(pl.primary_vp), secondary_vp: n(pl.secondary_vp), cp: n(pl.cp), total_units: totalUnits, alive_units: aliveUnits, total_models: totalModels, alive_models: aliveModels, unit_names: names };
  }
  return { players, battle_round: n(st.meta?.battle_round, 1) };
}

/** SaveLoadManager._create_save_metadata(custom): `now` in unix seconds. */
export function createSaveMetadata(state: State, now: number, custom: Dict = {}): SaveMetadata {
  const meta = ((state as Dict).meta ?? {}) as Dict;
  const gc = (meta.game_config ?? {}) as Dict;
  const md: SaveMetadata = {
    version: CURRENT_VERSION,
    created_at: now,
    game_state: {
      turn: n(meta.battle_round, 1),
      battle_round: n(meta.battle_round, 1),
      turn_number: n(meta.turn_number, 1),
      phase: n(meta.phase),
      active_player: n(meta.active_player, 1),
      game_id: String(meta.game_id ?? ''),
      player1_type: String(gc.player1_type ?? 'HUMAN'),
      player2_type: String(gc.player2_type ?? 'HUMAN'),
      is_multiplayer: Boolean(meta.from_multiplayer_lobby || meta.from_web_lobby),
    },
    save_info: { save_type: String(custom.type ?? 'manual'), description: String(custom.description ?? ''), tags: (custom.tags as string[]) ?? [] },
    preview: buildPreview(state),
  };
  for (const k of Object.keys(custom)) if (!(k in md)) md[k] = custom[k];
  return md;
}

/** StateSerializer.serialize_game_state: the .w40ksave text (uncompressed: the browser codec is async). */
export function saveText(state: State, now: number): string {
  return serializeGameState(state as never, { timestamp: Math.floor(now), compression: false });
}

async function gunzip(bytes: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([bytes as BlobPart]).stream().pipeThrough(new DecompressionStream('gzip'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/**
 * SaveLoadManager._load_game_from_path minus the file IO: the loaded state (the engine's plain JSON). A compressed
 * save (a Godot desktop save over 50 KB: base64 gzip) is inflated first with the browser's DecompressionStream, since
 * loadSave's codec is synchronous (as @w40k/game-test's loadSaveInBrowser).
 */
export async function loadText(text: string): Promise<{ ok: true; state: State } | { ok: false; error: string }> {
  let inflated: Uint8Array | null = null;
  try {
    if (isCompressed(text)) {
      const raw = base64ToBytes(text);
      if (raw === null) return { ok: false, error: 'compressed save: bad base64' };
      inflated = await gunzip(raw);
    }
    const codec = {
      gzip: (): Uint8Array => {
        throw new Error('load only');
      },
      gunzip: (): Uint8Array => {
        if (inflated === null) throw new Error('save was not compressed');
        return inflated;
      },
    };
    const r = loadSave(text, { codec }) as { ok: boolean; state?: unknown; error?: string; errors?: string[] };
    return r.ok && r.state ? { ok: true, state: r.state as State } : { ok: false, error: String(r.error ?? r.errors?.join('; ') ?? 'could not read the save') };
  } catch (e) {
    return { ok: false, error: String((e as Error)?.message ?? e) };
  }
}

/** computeStateHash of a state (the e2e's save -> load identity check). */
export const stateHash = (state: State): number => computeStateHash(state as never);

// ------------------------------------------------------------------ names, labels, sort (SaveLoadDialog)

/** _sanitize_save_name: trimmed, < > : " | ? * / \ -> _, at most 200 characters. */
export function sanitizeSaveName(input: string): string {
  let s = input.trim();
  for (const c of ['<', '>', ':', '"', '|', '?', '*', '/', '\\']) s = s.split(c).join('_');
  return s.length > 200 ? s.slice(0, 200) : s;
}

const p2 = (v: number): string => String(v).padStart(2, '0');

/** _generate_default_save_name: save_YYYY-MM-DD_HH-MM-SS (local time, Time.get_datetime_dict_from_system). */
export function defaultSaveName(now: Date): string {
  return `save_${now.getFullYear()}-${p2(now.getMonth() + 1)}-${p2(now.getDate())}_${p2(now.getHours())}-${p2(now.getMinutes())}-${p2(now.getSeconds())}`;
}

/** "%04d-%02d-%02d %02d:%02d" of Time.get_datetime_dict_from_unix_time (UTC). */
export function saveTimestampText(unixSeconds: number): string {
  const d = new Date(unixSeconds * 1000);
  return `${d.getUTCFullYear()}-${p2(d.getUTCMonth() + 1)}-${p2(d.getUTCDate())} ${p2(d.getUTCHours())}:${p2(d.getUTCMinutes())}`;
}

/** _get_phase_name: the GameState.Phase key title-cased ("FIRST_TURN_ROLLOFF" -> "First Turn Rolloff"). */
export function savePhaseName(phase: number): string {
  if (!(phase >= 0 && phase < PHASE_KEYS.length)) return 'Unknown';
  return PHASE_KEYS[Math.trunc(phase)].split('_').filter(Boolean).map((w) => w[0] + w.slice(1).toLowerCase()).join(' ');
}

/** _get_round_text: the preview's battle round, else game_state.battle_round / turn; "?" without. */
export function saveRoundText(md: Partial<SaveMetadata>): string {
  if (md.preview && 'battle_round' in md.preview) return String(Math.trunc(n(md.preview.battle_round)));
  const gs = (md.game_state ?? {}) as Dict;
  for (const k of ['battle_round', 'turn']) if (k in gs) return String(Math.trunc(n(gs[k])));
  return '?';
}

export interface SaveEntry {
  /** the save's name (Godot: the file name without .w40ksave) */
  name: string;
  metadata: Partial<SaveMetadata>;
}

/** _get_ai_seat_label: "P1 AI, P2 AI" for the AI-controlled seats. */
export function aiSeatLabel(md: Partial<SaveMetadata>): string {
  const gs = (md.game_state ?? {}) as Dict;
  return ['1', '2'].filter((p) => gs[`player${p}_type`] === 'AI').map((p) => `P${p} AI`).join(', ');
}

/** _format_save_display_name: "<description or name> - <timestamp>[  [P2 AI]]". */
export function saveDisplayName(e: SaveEntry): string {
  const desc = e.metadata.save_info?.description || e.name;
  const ts = e.metadata.created_at !== undefined ? saveTimestampText(n(e.metadata.created_at)) : '';
  const ai = aiSeatLabel(e.metadata);
  return ai ? `${desc} - ${ts}  [${ai}]` : `${desc} - ${ts}`;
}

/** _get_game_type: "vs AI" / "Multiplayer" / "PvP". */
export function saveGameType(md: Partial<SaveMetadata>): string {
  const gs = (md.game_state ?? {}) as Dict;
  if (gs.player1_type === 'AI' || gs.player2_type === 'AI') return 'vs AI';
  return gs.is_multiplayer ? 'Multiplayer' : 'PvP';
}

/** _get_faction_text: the factions and detachments of the preview (the filter searches it). */
export function saveFactionText(md: Partial<SaveMetadata>): string {
  const players = (md.preview?.players ?? {}) as { [p: string]: Partial<PlayerPreview> };
  const parts: string[] = [];
  for (const p of ['1', '2']) {
    const x = players[p] ?? {};
    if (x.faction !== undefined) parts.push(x.faction);
    if (x.detachment !== undefined) parts.push(x.detachment);
  }
  return parts.join(' ');
}

/** SortMode, in the OptionButton's order. */
export const SORT_MODES = [
  { id: 'date_newest', label: 'Date (Newest)' },
  { id: 'date_oldest', label: 'Date (Oldest)' },
  { id: 'name_az', label: 'Name (A-Z)' },
  { id: 'name_za', label: 'Name (Z-A)' },
  { id: 'game_type', label: 'Game Type' },
] as const;
export type SortMode = (typeof SORT_MODES)[number]['id'];

const created = (e: SaveEntry): number => n(e.metadata.created_at);
const sortName = (e: SaveEntry): string => (e.metadata.save_info?.description || e.name).toLowerCase();

/** _apply_sort_and_filter: filter by name / description / factions (case-insensitive), then sort. */
export function sortAndFilter(list: readonly SaveEntry[], mode: SortMode, filter: string): SaveEntry[] {
  const q = filter.trim().toLowerCase();
  const out = q === '' ? list.slice() : list.filter((e) => e.name.toLowerCase().includes(q) || String(e.metadata.save_info?.description ?? '').toLowerCase().includes(q) || saveFactionText(e.metadata).toLowerCase().includes(q));
  const cmp: { [m in SortMode]: (a: SaveEntry, b: SaveEntry) => number } = {
    date_newest: (a, b) => created(b) - created(a),
    date_oldest: (a, b) => created(a) - created(b),
    name_az: (a, b) => (sortName(a) < sortName(b) ? -1 : sortName(a) > sortName(b) ? 1 : 0),
    name_za: (a, b) => (sortName(a) > sortName(b) ? -1 : sortName(a) < sortName(b) ? 1 : 0),
    game_type: (a, b) => (saveGameType(a.metadata) !== saveGameType(b.metadata) ? (saveGameType(a.metadata) < saveGameType(b.metadata) ? -1 : 1) : created(b) - created(a)),
  };
  return out.sort(cmp[mode]);
}

/** _refresh_slot_info: "<P1 faction> vs <P2 faction>  Round N - <Phase>  <timestamp>", or "[Empty]". */
export function slotLabel(md: Partial<SaveMetadata> | null): string {
  if (!md) return '[Empty]';
  const phase = n((md.game_state as Dict | undefined)?.phase, -1);
  const players = (md.preview?.players ?? {}) as { [p: string]: Partial<PlayerPreview> };
  const f1 = players['1']?.faction ?? '';
  const f2 = players['2']?.faction ?? '';
  const ft = f1 && f2 ? `${f1} vs ${f2}  ` : '';
  const ts = n(md.created_at) > 0 ? saveTimestampText(n(md.created_at)) : '';
  return `${ft}Round ${saveRoundText(md)} - ${phase >= 0 ? savePhaseName(phase) : '?'}  ${ts}`;
}

/** _render_preview, as HTML (Godot draws BBCode in the same colours). */
export function previewHtml(md: Partial<SaveMetadata>): string {
  const gs = (md.game_state ?? {}) as Dict;
  const out: string[] = [`<div class="uk-sl-pv-head"><b style="color:#c9a84c">Round ${esc(saveRoundText(md))}</b>  <span style="color:#8a7a6a">${esc(savePhaseName(n(gs.phase, -1)))}</span></div>`];
  const players = (md.preview?.players ?? {}) as { [p: string]: Partial<PlayerPreview> };
  for (const pid of ['1', '2']) {
    const p = players[pid];
    if (!p || Object.keys(p).length === 0) continue;
    const label = gs[`player${pid}_type`] === 'AI' ? `Player ${pid} [AI]` : `Player ${pid}`;
    const lostU = n(p.total_units) - n(p.alive_units);
    const lostM = n(p.total_models) - n(p.alive_models);
    const counts = new Map<string, number>();
    for (const u of p.unit_names ?? []) counts.set(u, (counts.get(u) ?? 0) + 1);
    const comp = [...counts].map(([u, c]) => (c > 1 ? `${u} x${c}` : u)).join(', ');
    out.push(`<div class="uk-sl-pv-player" data-player="${pid}"><b style="color:#c9a84c">${esc(label)}</b><br><span style="color:#d4c4a0">${esc(p.faction ?? 'Unknown')}</span>${p.detachment ? ` <span style="color:#8a7a6a">(${esc(p.detachment)})</span>` : ''}${n(p.points) > 0 ? ` <span style="color:#8a7a6a">${Math.trunc(n(p.points))}pts</span>` : ''}<br><span style="color:#6aaa6a">VP: ${Math.trunc(n(p.vp))}</span>  <span style="color:#6a8aaa">CP: ${Math.trunc(n(p.cp))}</span><br><span style="color:#b8a88a">Units: ${n(p.alive_units)}/${n(p.total_units)}</span>${lostU > 0 ? `  <span style="color:#aa6a6a">(-${lostU})</span>` : ''}<br><span style="color:#b8a88a">Models: ${n(p.alive_models)}/${n(p.total_models)}</span>${lostM > 0 ? `  <span style="color:#aa6a6a">(-${lostM})</span>` : ''}${comp ? `<br><span style="color:#8a7a6a">${esc(comp)}</span>` : ''}</div>`);
  }
  return out.join('');
}

// ------------------------------------------------------------------ storage

export interface SaveRecord extends SaveEntry {
  /** the .w40ksave text */
  text: string;
}

/** Where the saves live: IndexedDB in the browser (idbSaveStore), a Map in tests (memorySaveStore). */
export interface SaveStore {
  list(): Promise<SaveEntry[]>;
  get(name: string): Promise<SaveRecord | null>;
  put(rec: SaveRecord): Promise<void>;
  remove(name: string): Promise<void>;
}

export function memorySaveStore(): SaveStore {
  const m = new Map<string, SaveRecord>();
  return {
    list: async () => [...m.values()].map(({ name, metadata }) => ({ name, metadata })),
    get: async (name) => m.get(name) ?? null,
    put: async (rec) => void m.set(rec.name, rec),
    remove: async (name) => void m.delete(name),
  };
}

/** The browser's saves: IndexedDB `dbName`, object store "saves" keyed by name (SaveLoadManager.save_directory). */
export function idbSaveStore(idb: IDBFactory, dbName = 'w40k-game-saves'): SaveStore {
  const open = (): Promise<IDBDatabase> =>
    new Promise((resolve, reject) => {
      const req = idb.open(dbName, 1);
      req.onupgradeneeded = () => {
        if (!req.result.objectStoreNames.contains('saves')) req.result.createObjectStore('saves', { keyPath: 'name' });
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  const run = <T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest): Promise<T> =>
    open().then(
      (db) =>
        new Promise<T>((resolve, reject) => {
          const t = db.transaction('saves', mode);
          const r = fn(t.objectStore('saves'));
          t.oncomplete = () => {
            db.close();
            resolve(r.result as T);
          };
          t.onerror = () => reject(t.error);
        }),
    );
  return {
    list: async () => ((await run<SaveRecord[]>('readonly', (s) => s.getAll())) ?? []).map(({ name, metadata }) => ({ name, metadata })),
    get: async (name) => (await run<SaveRecord | undefined>('readonly', (s) => s.get(name))) ?? null,
    put: async (rec) => void (await run('readwrite', (s) => s.put(rec))),
    remove: async (name) => void (await run('readwrite', (s) => s.delete(name))),
  };
}

/** SaveLoadManager.save_game(name, custom metadata): the state's save text + metadata into the store. */
export async function saveGameTo(store: SaveStore, name: string, state: State, nowMs: number, custom: Dict = {}): Promise<SaveRecord & { metadata: SaveMetadata }> {
  const rec = { name, metadata: createSaveMetadata(state, nowMs / 1000, custom), text: saveText(state, nowMs / 1000) };
  await store.put(rec);
  return rec;
}

// ------------------------------------------------------------------ the phase-start autosave (W12-B)

/** SaveLoadManager._on_phase_changed_named_autosave's target phases: the ones a player sees on the phase bar. */
export const AUTOSAVE_PHASES = ['DEPLOYMENT', 'COMMAND', 'MOVEMENT', 'SHOOTING', 'CHARGE', 'FIGHT', 'SCORING'] as const;

/**
 * SaveLoadManager._on_phase_changed_named_autosave (SaveLoadManager.gd:290-342), on entering `state`'s phase: the save
 * name _phase_start_save_name ("R<round> - <army 1> vs <army 2> - <Phase>", GameState.get_faction_name: the faction's
 * name, else "Player N") and its metadata; null outside the target phases. The host decides whether it applies
 * (autosave_on_phase_start; an online game: only the client whose turn it is).
 */
export function phaseStartAutosave(state: State): { name: string; custom: Dict } | null {
  const st = state as Dict;
  const meta = (st.meta ?? {}) as Dict;
  const phase = Math.trunc(Number(meta.phase));
  if (!(AUTOSAVE_PHASES as readonly string[]).includes(PHASE_KEYS[phase] ?? '')) return null;
  const army = (p: number): string => {
    const f = (st.factions ?? {})[String(p)];
    return f && typeof f === 'object' && 'name' in f ? String((f as Dict).name) : `Player ${p}`;
  };
  const round = n(meta.battle_round, 1);
  const phaseName = savePhaseName(phase);
  return {
    name: `R${round} - ${army(1)} vs ${army(2)} - ${phaseName}`,
    custom: { type: 'autosave', auto_generated: true, trigger: 'phase_start', phase: phaseName, active_player: n(meta.active_player, 1), battle_round: round },
  };
}

// ------------------------------------------------------------------ hotkeys (KeybindingManager defaults)

export type SaveLoadKey = { kind: 'quick_save' } | { kind: 'quick_load' } | { kind: 'save_slot'; slot: number } | { kind: 'load_slot'; slot: number };

/** The save / load bindings (HOTKEY_BINDINGS: quick_save "[", quick_load "]", save_slot_N Alt+N (Godot Ctrl+N: web-deviations #1), load_slot_N Shift+N). */
export function saveLoadHotkey(e: Pick<KeyboardEvent, 'key' | 'code' | 'ctrlKey' | 'metaKey' | 'shiftKey' | 'altKey'>, bindings: readonly HotkeyBinding[] = HOTKEY_BINDINGS): SaveLoadKey | null {
  for (const id of hotkeyActions(e, bindings)) {
    if (id === 'quick_save') return { kind: 'quick_save' };
    if (id === 'quick_load') return { kind: 'quick_load' };
    const m = /^(save|load)_slot_([1-5])$/.exec(id);
    if (m) return { kind: m[1] === 'save' ? 'save_slot' : 'load_slot', slot: Number(m[2]) };
  }
  return null;
}

// ------------------------------------------------------------------ the dialog

export interface SaveLoadHooks {
  store: SaveStore;
  /** the state to save now (null: no game, e.g. the main menu: the save buttons are off) */
  current(): State | null;
  /** extra metadata every save of this host carries (merged under Godot's keys) */
  customMetadata?: () => Dict;
  /** replace the current game with a loaded state (the host starts a new game from it) */
  load(state: State, rec: SaveRecord): Promise<void> | void;
  /** SAVE-8: a networked guest cannot load (the buttons hide) */
  canLoad?: () => boolean;
  /** the notice when a load is refused (default Godot's SAVE-8 text) */
  loadRefusedText?: string;
  mainMenu?: () => void;
  /** Main._show_save_notification */
  notify?: (text: string, tone: 'info' | 'ok' | 'error', o?: { quiet?: boolean }) => void; // quiet: an autosave, news nobody acts on
  /** ms since the epoch (tests pass a clock) */
  now?: () => number;
  /** download a save (Export); default: a Blob link click */
  download?: (fileName: string, text: string) => void;
}

/** UIConstants.UI_MODAL_Z: modal menus draw above the game log panel (Godot scenario save_load_dialog_above_log). */
export const UI_MODAL_Z = 2000;

/**
 * SaveLoadDialog: mount once, show() / hide(). Also the hotkey actions (quickSave / quickLoad / saveSlot / loadSlot), as
 * Main._perform_quick_save etc. do them without opening the dialog.
 */
export class SaveLoadDialog {
  readonly el: HTMLElement;
  /** what #render redraws; the file input stays outside it (a file picked during a redraw would land on a detached input) */
  #body: HTMLElement;
  #file: HTMLInputElement;
  #h: SaveLoadHooks;
  #all: SaveEntry[] = [];
  #shown: SaveEntry[] = [];
  #selected = -1;
  #sort: SortMode = 'date_newest';
  #filter = '';
  #confirm: { text: string; yes: () => void | Promise<void> } | null = null;
  #message = '';

  constructor(host: HTMLElement, hooks: SaveLoadHooks) {
    this.#h = hooks;
    const doc = host.ownerDocument;
    this.el = doc.createElement('section');
    this.el.className = 'uk-panel uk-save-load';
    this.el.id = 'save-load-dialog';
    this.el.setAttribute('role', 'dialog');
    this.el.setAttribute('aria-label', 'Save & Load Game');
    this.el.style.zIndex = String(UI_MODAL_Z);
    this.el.hidden = true;
    this.#body = doc.createElement('div');
    this.#file = doc.createElement('input');
    this.#file.id = 'sl-import-file';
    this.#file.type = 'file';
    this.#file.accept = '.w40ksave,application/json';
    this.#file.hidden = true;
    this.el.append(this.#body, this.#file);
    this.el.addEventListener('click', (e) => void this.#click(e));
    this.el.addEventListener('input', (e) => this.#input(e));
    this.el.addEventListener('change', (e) => this.#input(e));
    this.el.addEventListener('keydown', (e) => {
      if ((e as KeyboardEvent).key === 'Enter' && (e.target as HTMLElement).id === 'sl-name') void this.#saveNamed();
      if ((e as KeyboardEvent).key === 'Escape') {
        if (this.#confirm) this.#closeConfirm();
        else this.hide();
      }
      e.stopPropagation(); // the game's own keys (and the save / load hotkeys) stand down while the dialog is open
    });
    host.appendChild(this.el);
  }

  get visible(): boolean {
    return !this.el.hidden;
  }

  /** show_dialog: refresh the list and the slots, then open. */
  async show(): Promise<void> {
    this.#selected = -1;
    this.#message = '';
    this.el.hidden = false;
    this.#render(); // drawn at once (the last list known), then the store's list
    await this.refresh();
    (this.el.querySelector('#sl-name') as HTMLInputElement | null)?.focus();
  }

  hide(): void {
    this.#confirm = null;
    this.el.hidden = true;
  }

  async refresh(): Promise<void> {
    this.#all = await this.#h.store.list();
    this.#render();
  }

  #now(): number {
    return this.#h.now?.() ?? Date.now();
  }

  #notify(text: string, tone: 'info' | 'ok' | 'error', quiet = false): void {
    this.#message = text;
    this.#h.notify?.(text, tone, { quiet });
  }

  #canLoad(): boolean {
    return this.#h.canLoad?.() ?? true;
  }

  // ---------------------------------------------------------------- actions

  async save(name: string, custom: Dict = {}): Promise<void> {
    const state = this.#h.current();
    if (state === null) {
      this.#notify('No game in progress to save', 'error');
      return;
    }
    try {
      await saveGameTo(this.#h.store, name, state, this.#now(), { ...(this.#h.customMetadata?.() ?? {}), ...custom });
      // Main._on_autosave_completed: the subtle "Game autosaved" toast, never the "Game saved!" banner
      this.#notify(custom.type === 'slot' ? `Saved to slot ${custom.slot_number}!` : custom.type === 'quicksave' ? 'Game saved!' : custom.type === 'autosave' ? 'Game autosaved' : `Saved: ${name}`, 'ok', custom.type === 'autosave');
    } catch (e) {
      this.#notify(custom.type === 'slot' ? `Save to slot ${custom.slot_number} failed!` : 'Save failed!', 'error');
      throw e;
    }
    if (this.visible) await this.refresh();
  }

  async load(name: string, okText = 'Game loaded!'): Promise<boolean> {
    if (!this.#canLoad()) {
      this.#notify(this.#h.loadRefusedText ?? 'Only host can load games in multiplayer', 'error');
      return false;
    }
    const rec = await this.#h.store.get(name);
    if (!rec) {
      this.#notify(`No save named ${name}`, 'error');
      return false;
    }
    const r = await loadText(rec.text);
    if (!r.ok) {
      this.#notify(`Load failed: ${r.error}`, 'error');
      return false;
    }
    this.hide();
    await this.#h.load(r.state, rec);
    this.#notify(okText, 'ok');
    return true;
  }

  /** Main._perform_quick_save */
  quickSave(): Promise<void> {
    return this.save(QUICKSAVE_NAME, { type: 'quicksave' });
  }

  /** SaveLoadManager._on_phase_changed_named_autosave: the phase-start autosave of `state` (nothing outside its phases). */
  async phaseAutosave(state: State): Promise<string | null> {
    const a = phaseStartAutosave(state);
    if (a === null) return null;
    const name = sanitizeSaveName(a.name);
    await saveGameTo(this.#h.store, name, state, this.#now(), { ...(this.#h.customMetadata?.() ?? {}), ...a.custom });
    this.#notify('Game autosaved', 'ok', true);
    if (this.visible) await this.refresh();
    return name;
  }

  /** Main._perform_quick_load */
  quickLoad(): Promise<boolean> {
    return this.load(QUICKSAVE_NAME);
  }

  /** Main._perform_slot_save */
  saveSlot(slot: number): Promise<void> {
    return this.save(slotName(slot), { type: 'slot', slot_number: slot });
  }

  /** Main._perform_slot_load */
  async loadSlot(slot: number): Promise<boolean> {
    if (!this.#canLoad()) {
      this.#notify(this.#h.loadRefusedText ?? 'Only host can load games in multiplayer', 'error');
      return false;
    }
    if (!(await this.#h.store.get(slotName(slot)))) {
      this.#notify(`Slot ${slot} is empty!`, 'error');
      return false;
    }
    return this.load(slotName(slot), `Loaded slot ${slot}!`);
  }

  /** A hotkey (saveLoadHotkey) as Main._unhandled_input acts on it; nothing while the dialog is open. */
  async hotkey(k: SaveLoadKey): Promise<void> {
    if (this.visible) return;
    if (k.kind === 'quick_save') await this.quickSave();
    else if (k.kind === 'quick_load') await this.quickLoad();
    else if (k.kind === 'save_slot') await this.saveSlot(k.slot);
    else await this.loadSlot(k.slot);
  }

  async #saveNamed(): Promise<void> {
    const input = this.el.querySelector('#sl-name') as HTMLInputElement;
    const raw = input.value.trim();
    const name = raw === '' ? defaultSaveName(new Date(this.#now())) : sanitizeSaveName(raw);
    const go = async (): Promise<void> => {
      await this.save(name);
      // the field as drawn now (a redraw keeps what was typed: clear the live one)
      const live = this.el.querySelector('#sl-name') as HTMLInputElement | null;
      if (live) live.value = '';
    };
    if (this.#all.some((e) => e.name === name)) this.#ask(`A save file named '${name}' already exists.\nDo you want to overwrite it?`, go);
    else await go();
  }

  #ask(text: string, yes: () => void | Promise<void>): void {
    this.#confirm = { text, yes };
    this.#render();
  }

  #closeConfirm(): void {
    this.#confirm = null;
    this.#render();
  }

  async #click(e: Event): Promise<void> {
    const t = (e.target as HTMLElement).closest('[data-sl]') as HTMLElement | null;
    if (!t || (t as HTMLButtonElement).disabled) return;
    const act = t.dataset.sl;
    const slot = Number(t.dataset.slot);
    const sel = this.#shown[this.#selected];
    if (act === 'confirm-yes') {
      const c = this.#confirm;
      this.#confirm = null;
      this.#render();
      await c?.yes();
    } else if (act === 'confirm-no') this.#closeConfirm();
    else if (act === 'save') await this.#saveNamed();
    else if (act === 'select') {
      this.#selected = Number(t.dataset.index);
      this.#render();
    } else if (act === 'load' && sel) this.#ask(`Loading a save will replace your current game.\nAny unsaved progress will be lost.\n\nLoad '${sel.name}'?`, () => this.load(sel.name).then(() => undefined));
    else if (act === 'delete' && sel) this.#ask(`Are you sure you want to delete the save file '${sel.name}'?\nThis action cannot be undone.`, async () => {
      await this.#h.store.remove(sel.name);
      this.#selected = -1;
      await this.refresh();
    });
    else if (act === 'slot-save') {
      const has = this.#all.some((x) => x.name === slotName(slot));
      if (has) this.#ask(`Slot ${slot} already has a save.\nOverwrite it?`, () => this.saveSlot(slot));
      else await this.saveSlot(slot);
    } else if (act === 'slot-load') this.#ask(`Loading Slot ${slot} will replace your current game.\nAny unsaved progress will be lost.\n\nProceed?`, () => this.loadSlot(slot).then(() => undefined));
    else if (act === 'slot-delete') this.#ask(`Delete save in Slot ${slot}?\nThis cannot be undone.`, async () => {
      await this.#h.store.remove(slotName(slot));
      await this.refresh();
    });
    else if (act === 'export' && sel) {
      const rec = await this.#h.store.get(sel.name);
      if (rec) (this.#h.download ?? defaultDownload(this.el.ownerDocument))(`${rec.name}.w40ksave`, rec.text);
    } else if (act === 'import') this.#file.click();
    else if (act === 'refresh') await this.refresh();
    else if (act === 'menu') this.#ask('Return to the Main Menu?\nAny unsaved progress will be lost.', () => {
      this.hide();
      this.#h.mainMenu?.();
    });
    else if (act === 'close') this.hide();
  }

  #input(e: Event): void {
    const t = e.target as HTMLInputElement | HTMLSelectElement;
    if (t.id === 'sl-filter') {
      this.#filter = t.value;
      this.#selected = -1;
      this.#render(true);
    } else if (t.id === 'sl-sort') {
      this.#sort = t.value as SortMode;
      this.#selected = -1;
      this.#render();
    } else if (t.id === 'sl-import-file' && e.type === 'change') {
      const f = (t as HTMLInputElement).files?.[0];
      if (!f) return;
      void f.text().then((text) => {
        this.#file.value = ''; // the same file can be picked again
        this.#ask(`Importing a save will replace your current game.\nAny unsaved progress will be lost.\n\nImport from:\n${f.name}`, async () => {
          const r = await loadText(text);
          if (!r.ok) return this.#notify(`Import failed: ${r.error}`, 'error');
          const name = sanitizeSaveName(f.name.replace(/\.w40ksave$/, ''));
          const rec: SaveRecord = { name, metadata: createSaveMetadata(r.state, this.#now() / 1000, { type: 'import' }), text };
          await this.#h.store.put(rec);
          this.hide();
          await this.#h.load(r.state, rec);
          this.#notify('Game loaded!', 'ok');
        });
      });
    }
  }

  // ---------------------------------------------------------------- drawing

  #render(keepFilterFocus = false): void {
    const canLoad = this.#canLoad();
    const canSave = this.#h.current() !== null;
    const saveOff = canSave ? '' : ' disabled title="No game in progress"';
    this.#shown = sortAndFilter(this.#all, this.#sort, this.#filter);
    const sel = this.#shown[this.#selected];
    const bySlot = (s: number): SaveEntry | undefined => this.#all.find((e) => e.name === slotName(s));
    const slots = Array.from({ length: MAX_SAVE_SLOTS }, (_v, i) => {
      const s = i + 1;
      const e = bySlot(s);
      return `<div class="uk-sl-slot" data-slot="${s}" data-filled="${!!e}"><span class="uk-sl-slot-num">Slot ${s}:</span> <span class="uk-sl-slot-info">${esc(slotLabel(e?.metadata ?? null))}</span> <button data-sl="slot-save" data-slot="${s}"${saveOff}>Save</button>${canLoad ? ` <button data-sl="slot-load" data-slot="${s}"${e ? '' : ' disabled'}>Load</button>` : ''} <button data-sl="slot-delete" data-slot="${s}"${e ? '' : ' disabled'}>X</button></div>`;
    }).join('');
    const rows = this.#shown.length
      ? this.#shown.map((e, i) => `<button class="uk-sl-row${i === this.#selected ? ' on' : ''}" data-sl="select" data-index="${i}" data-name="${esc(e.name)}" aria-pressed="${i === this.#selected}" title="${esc(saveTooltip(e))}">${esc(saveDisplayName(e))}</button>`).join('')
      : `<div class="uk-sl-empty">${esc(this.#filter.trim() ? `No saves match "${this.#filter.trim()}".` : 'No saved games yet.')}</div>`;
    // the save name typed so far survives a redraw (show() draws at once, then again when the store's list arrives:
    // a name typed in between was lost; Godot's LineEdit is never rebuilt)
    const nameEl = this.el.querySelector('#sl-name') as HTMLInputElement | null;
    const typed = nameEl?.value ?? '';
    const typing = !!nameEl && nameEl.ownerDocument.activeElement === nameEl;
    const confirm = this.#confirm ? `<div class="uk-sl-confirm" role="alertdialog"><p>${esc(this.#confirm.text).replace(/\n/g, '<br>')}</p><button data-sl="confirm-yes" class="uk-sl-primary">OK</button> <button data-sl="confirm-no">Cancel</button></div>` : '';
    this.#body.innerHTML = `<h3 class="uk-sl-title">SAVE &amp; LOAD GAME</h3>
<div class="uk-h">Create New Save</div>
<div class="uk-sl-new"><input id="sl-name" type="text" placeholder="Enter save name (leave empty for timestamp)" maxlength="200"${canSave ? '' : ' disabled'}> <button data-sl="save" id="sl-save" class="uk-sl-primary"${saveOff}>Save</button></div>
<div class="uk-h">Save Slots (Alt+1..5 save, Shift+1..5 load)</div>
<div class="uk-sl-slots">${slots}</div>
<div class="uk-h">Existing Saves</div>
<div class="uk-sl-tools"><label>Filter: <input id="sl-filter" type="text" placeholder="Search by name..." value="${esc(this.#filter)}"></label> <label>Sort: <select id="sl-sort">${SORT_MODES.map((m) => `<option value="${m.id}"${m.id === this.#sort ? ' selected' : ''}>${esc(m.label)}</option>`).join('')}</select></label> <button data-sl="refresh" title="Reload the list of saved games">⟳ Refresh</button></div>
<div class="uk-sl-body"><div class="uk-sl-list" id="sl-list">${rows}</div><div class="uk-sl-preview" id="sl-preview">${sel ? previewHtml(sel.metadata) : '<div class="uk-sl-pv-none">Select a save file<br>to see preview</div>'}</div></div>
<div class="uk-sl-actions">${canLoad ? `<button data-sl="load" id="sl-load"${sel ? '' : ' disabled'}>Load</button> ` : ''}<button data-sl="delete" id="sl-delete"${sel ? '' : ' disabled'}>Delete</button> <button data-sl="export" id="sl-export"${sel ? '' : ' disabled'}>Export</button> <button data-sl="import" id="sl-import">Import</button></div>
<div class="uk-sl-actions">${this.#h.mainMenu ? '<button data-sl="menu" id="sl-menu">Main Menu</button> ' : ''}<button data-sl="close" id="sl-close">Close</button></div>
${this.#message ? `<div class="uk-sl-msg" role="status">${esc(this.#message)}</div>` : ''}${confirm}`;
    if (typed !== '') (this.el.querySelector('#sl-name') as HTMLInputElement).value = typed;
    if (typing && !keepFilterFocus) (this.el.querySelector('#sl-name') as HTMLInputElement | null)?.focus();
    if (keepFilterFocus) {
      const f = this.el.querySelector('#sl-filter') as HTMLInputElement | null;
      f?.focus();
      f?.setSelectionRange?.(f.value.length, f.value.length);
    }
  }
}

/** _create_save_tooltip */
export function saveTooltip(e: SaveEntry): string {
  const lines: string[] = [];
  const d = e.metadata.save_info?.description;
  if (d) lines.push(`Name: ${d}`);
  if (e.metadata.game_state) {
    const gs = e.metadata.game_state as Dict;
    lines.push(`Round: ${saveRoundText(e.metadata)}`);
    const ph = n(gs.phase, -1);
    lines.push(`Phase: ${ph >= 0 ? savePhaseName(ph) : 'Unknown'}`);
    lines.push(gs.active_player !== undefined ? `Active Player: ${Math.trunc(n(gs.active_player))}` : 'Active Player: Unknown');
  }
  lines.push(`File: ${e.name}`);
  return lines.join('\n');
}

function defaultDownload(doc: Document): (fileName: string, text: string) => void {
  return (fileName, text) => {
    const a = doc.createElement('a');
    a.href = URL.createObjectURL(new Blob([text], { type: 'application/octet-stream' }));
    a.download = fileName;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  };
}
