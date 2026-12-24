// AISuggestionTestCases (40k/scripts/AISuggestionTestCases.gd): turn a reviewed AI suggestion into a regression case.
//
// While reviewing the K breakdown card, the player marks the suggestion "Good call" or "Bad call" (with an optional
// note). That saves:
//   <id>.w40ksave — the exact game state (SaveLoadManager format: StateSerializer.serialize_game_state)
//   <id>.meta     — SaveLoadManager._save_metadata's sidecar (_create_save_metadata)
//   <id>.json     — format "wh40k_ai_test_case": the verdict, the note, and the SIGNATURE of what the AI suggested
// into ai_test_cases/. Godot writes user://ai_test_cases/; the web writes the same three files into the browser's
// IndexedDB (storage.ts aiCaseWrite, .llm/web-deviations.md) and the card offers them as downloads, to copy into
// res://tests/ai_cases/ like a desktop case.
//
// Re-checking (tests/run_ai_test_cases.sh, checkCase here):
//   verdict "good" → PASS while the AI still makes the same choice
//   verdict "bad"  → PASS once the AI makes a DIFFERENT choice (fixed); FAIL while it repeats the bad one
//
// A signature is the action type + the unit/target ids it acts on + which option the first decision record chose
// (its key, else its board position, else its description).
//
// Pure: no DOM, no clock (the caller passes `now`), no storage. The board's card writes the files (interact.ts).
import { bytesToBase64, CURRENT_VERSION, COMPRESSION_SIZE_THRESHOLD, serializeGameState, stringifyGodotJson } from '@w40k/engine/state';

type Dict = { [k: string]: any }; // eslint-disable-line @typescript-eslint/no-explicit-any

export const FORMAT = 'wh40k_ai_test_case';
/** USER_DIR (user://ai_test_cases/): the IndexedDB folder the web keeps the files under. */
export const CASE_DIR = 'ai_test_cases/';
export const ID_FIELDS: readonly string[] = ['unit_id', 'actor_unit_id', 'target_unit_id', 'character_id', 'bodyguard_id', 'weapon_id', 'stratagem_id'];
/** Side decisions weighed on the way to the real one (a stratagem the AI held, a free rule card): not what a case is about. */
export const SIDE_RECORD_TYPES: readonly string[] = ['proactive_stratagem', 'window_rule', 'rule_based', 'disembark_check'];

/** Godot str() of a JSON-ish value (ids are strings; ints print bare). */
function str(v: unknown): string {
  if (v === undefined || v === null) return v === null ? '<null>' : '';
  return String(v);
}

/** Godot roundi: half away from zero. */
function roundi(x: number): number {
  return Math.sign(x) * Math.round(Math.abs(x));
}

export function signature(decision: Dict): Dict {
  const sig: Dict = { type: str(decision.type ?? '') };
  for (const f of ID_FIELDS) if (f in decision && str(decision[f]) !== '') sig[f] = str(decision[f]);
  const payload = decision.payload;
  if (payload && typeof payload === 'object' && Array.isArray(payload.target_unit_ids) && payload.target_unit_ids.length > 0) {
    // Array.sort() on Godot strings: lexicographic by code point
    const t = (payload.target_unit_ids as unknown[]).map(str).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    sig.targets = t.join(',');
  }
  const records = mainRecords(decision);
  if (records.length > 0) {
    const rec = records[0];
    const cands = (rec.candidates ?? []) as Dict[];
    const ci = Math.trunc(Number(rec.chosen_index ?? -1));
    if (ci >= 0 && ci < cands.length) {
      sig.decision = str(rec.decision_type ?? '');
      sig.choice = choiceId(cands[ci]);
    }
  }
  return sig;
}

export function mainRecords(decision: Dict): Dict[] {
  return ((decision._ai_decision_records ?? []) as Dict[]).filter((r) => !SIDE_RECORD_TYPES.includes(str(r.decision_type ?? '')));
}

export function choiceId(cand: Dict): string {
  if (str(cand.key ?? '') !== '') return `key:${str(cand.key)}`;
  const pos = cand.pos;
  if (Array.isArray(pos) && pos.length === 2) return `pos:${roundi(Number(pos[0]))},${roundi(Number(pos[1]))}`;
  return `desc:${str(cand.description ?? '')}`;
}

export function sameChoice(a: Dict, b: Dict): boolean {
  for (const k of Object.keys(a)) if (str(a[k]) !== str(b[k] ?? '')) return false;
  for (const k of Object.keys(b)) if (!(k in a)) return false;
  return true;
}

/** Time.get_datetime_string_from_system(false, true): local "YYYY-MM-DD HH:MM:SS". */
export function godotDatetime(now: Date): string {
  const p = (n: number): string => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())} ${p(now.getHours())}:${p(now.getMinutes())}:${p(now.getSeconds())}`;
}

/** The case id: "<stamp>_<phase>_p<player>_<verdict>" (stamp YYYYMMDD_HHMMSS, local time). */
export function caseId(meta: Dict, verdict: string, now: Date): string {
  const stamp = godotDatetime(now).replace(/:/g, '').replace(/ /g, '_').replace(/-/g, '');
  return `${stamp}_${str(meta.phase_name ?? 'phase').toLowerCase()}_p${str(meta.player ?? 0)}_${verdict}`;
}

/** ArmyDetachments11e.names_from_faction: the primary detachment, then the rest, deduped by det_key. */
function detachmentNames(faction: Dict): string[] {
  const key = (n: string): string => n.replace(/\u00a0/g, ' ').replace(/[’‘]/g, "'").trim().toLowerCase();
  const primary = str(faction.detachment ?? '').trim();
  const raw: unknown[] = [primary];
  const fd = faction.detachments;
  if (Array.isArray(fd) && fd.length > 0) {
    const rest = [...fd];
    if (primary !== '' && key(str(rest[0])) !== key(primary)) rest.splice(0, 1);
    raw.push(...rest);
  }
  const out: string[] = [];
  const seen = new Set<string>();
  for (const n of raw) {
    const nm = str(n).trim();
    if (nm === '' || seen.has(key(nm))) continue;
    seen.add(key(nm));
    out.push(nm);
  }
  return out;
}

/** SaveLoadManager._build_preview_data (SAVE-11). */
function previewData(state: Dict): Dict {
  const preview: Dict = { players: {}, battle_round: state.meta?.battle_round ?? 1 };
  for (const pid of ['1', '2']) {
    const pn = Number(pid);
    const faction = (state.factions?.[pid] ?? {}) as Dict;
    const player = (state.players?.[pid] ?? {}) as Dict;
    let totalUnits = 0;
    let aliveUnits = 0;
    let totalModels = 0;
    let aliveModels = 0;
    const names: unknown[] = [];
    for (const [uid, u] of Object.entries((state.units ?? {}) as Dict)) {
      if (Math.trunc(Number(u.owner ?? 0)) !== pn) continue;
      totalUnits++;
      let alive = false;
      for (const m of (u.models ?? []) as Dict[]) {
        totalModels++;
        if (m.alive ?? true) {
          aliveModels++;
          alive = true;
        }
      }
      if (alive) aliveUnits++;
      names.push(u.meta?.name ?? uid);
    }
    preview.players[pid] = {
      faction: faction.name ?? 'Unknown',
      detachment: detachmentNames(faction).join(' + '),
      points: faction.points ?? 0,
      vp: player.vp ?? 0,
      primary_vp: player.primary_vp ?? 0,
      secondary_vp: player.secondary_vp ?? 0,
      cp: player.cp ?? 0,
      total_units: totalUnits,
      alive_units: aliveUnits,
      total_models: totalModels,
      alive_models: aliveModels,
      unit_names: names,
    };
  }
  return preview;
}

/** SaveLoadManager._create_save_metadata(custom): the .meta sidecar. */
export function saveMetadata(state: Dict, custom: Dict, now: Date): Dict {
  const meta = (state.meta ?? {}) as Dict;
  const cfg = (meta.game_config ?? {}) as Dict;
  const out: Dict = {
    version: CURRENT_VERSION,
    created_at: now.getTime() / 1000,
    game_state: {
      turn: meta.battle_round ?? 1,
      battle_round: meta.battle_round ?? 1,
      turn_number: meta.turn_number ?? 1,
      phase: meta.phase ?? 0,
      active_player: meta.active_player ?? 1,
      game_id: meta.game_id ?? '',
      player1_type: cfg.player1_type ?? 'HUMAN',
      player2_type: cfg.player2_type ?? 'HUMAN',
      is_multiplayer: Boolean(meta.from_multiplayer_lobby ?? false) || Boolean(meta.from_web_lobby ?? false),
    },
    save_info: { save_type: custom.type ?? 'manual', description: custom.description ?? '', tags: custom.tags ?? [] },
    preview: previewData(state),
  };
  for (const k of Object.keys(custom)) if (!(k in out)) out[k] = custom[k];
  return out;
}

export interface CaseFile {
  name: string;
  text: string;
}

export interface BuiltCase {
  id: string;
  case: Dict;
  /** <id>.w40ksave, <id>.meta, <id>.json (in Godot's write order). */
  files: CaseFile[];
}

/**
 * AISuggestionTestCases.save_case, minus the writes: the three files of a case for the card's `decision` / `meta`
 * over `state` (the live engine state: GameState.create_snapshot). `gzip` compresses a save of 50 KB+ the way
 * StateSerializer does (base64 of the gzip bytes); without it the save stays plain JSON (still loadable).
 */
export async function buildCase(
  state: Dict,
  decision: Dict,
  meta: Dict,
  verdict: string,
  note: string,
  o: { now: Date; gameVersion: string; gzip?: (bytes: Uint8Array) => Promise<Uint8Array> },
): Promise<BuiltCase> {
  if (Object.keys(decision).length === 0) throw new Error('no suggestion to save');
  const id = caseId(meta, verdict, o.now);
  let save = serializeGameState(state, { timestamp: Math.floor(o.now.getTime() / 1000), compression: false });
  if (o.gzip && [...save].length >= COMPRESSION_SIZE_THRESHOLD) save = bytesToBase64(await o.gzip(new TextEncoder().encode(save)));
  const sidecar = saveMetadata(state, { description: `AI test case ${id}`, type: 'ai_test_case' }, o.now);
  let chosenDesc = '';
  const records = mainRecords(decision);
  if (records.length > 0) {
    const rec = records[0];
    const ci = Math.trunc(Number(rec.chosen_index ?? -1));
    const cands = (rec.candidates ?? []) as Dict[];
    if (ci >= 0 && ci < cands.length) chosenDesc = str(cands[ci].description ?? '');
  }
  const c: Dict = {
    format: FORMAT,
    version: 1,
    id,
    created: godotDatetime(o.now),
    game_version: o.gameVersion,
    verdict,
    note,
    player: meta.player ?? 0,
    phase_name: meta.phase_name ?? '',
    round: meta.round ?? 0,
    // saved while cycling the card to another unit: re-ask about that unit
    focus_unit_id: str(meta.focus_unit_id ?? ''),
    suggestion: str(decision._ai_description ?? decision.type ?? ''),
    chosen_option: chosenDesc,
    signature: signature(decision),
    save_file: `${id}.w40ksave`,
  };
  return {
    id,
    case: c,
    files: [
      { name: `${id}.w40ksave`, text: save },
      { name: `${id}.meta`, text: stringifyGodotJson(sidecar, '\t') },
      { name: `${id}.json`, text: stringifyGodotJson(c, '  ') },
    ],
  };
}

/**
 * AISuggestionTestCases.check_case: judge the AI's decision in the case's (loaded) position against the case.
 * `decision` is what request_suggestion(case.focus_unit_id) returns now.
 */
export function checkCase(c: Dict, decision: Dict): { pass: boolean; verdict: string; same: boolean; detail: string; saved_signature: Dict; current_signature: Dict } {
  if (str(c?.format ?? '') !== FORMAT) return { pass: false, verdict: '', same: false, detail: `not a ${FORMAT} file`, saved_signature: {}, current_signature: {} };
  const now = signature(decision);
  const was = (c.signature ?? {}) as Dict;
  const same = sameChoice(was, now);
  const verdict = str(c.verdict ?? 'good');
  const pass = verdict === 'good' ? same : !same;
  let detail = `${verdict.toUpperCase()} case ${str(c.id ?? '')}: AI ${same ? 'still chooses the same' : 'now chooses differently'} — saved: ${str(c.suggestion ?? '')} | now: ${str(decision._ai_description ?? decision.type ?? '(nothing)')}`;
  if (str(c.note ?? '') !== '') detail += ` | note: ${str(c.note)}`;
  console.info(`AISuggestionTestCases: ${pass ? 'PASS' : 'FAIL'} ${detail}`);
  return { pass, verdict, same, detail, saved_signature: was, current_signature: now };
}
