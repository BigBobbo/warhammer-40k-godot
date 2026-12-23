// Shared codex helpers (checklist 3.1; stratagems-abilities §2.7-2.11, §6 R7):
// the merge of OrkCodexCommon.gd (214 lines), CustodesCommon.gd (484) and the
// generic part of SWCommon.gd (842). Godot reached GameState / RulesEngine /
// Measurement through late-bound autoloads; here every helper takes the state
// (or a unit dict) explicitly and never touches a global.
//
// Where the Godot copies differ, both behaviours are kept under their own
// names and the per-codex adaptors at the bottom pick the right one:
//   is_on_battlefield   Ork: alive, not in reserves / undeployed, not embarked.
//                       Custodes/SW: the same AND an alive model with a position.
//   unit_distance_inches  Ork takes unit ids, Custodes/SW take unit dicts (same maths).
//   dice                Ork `_d6`/`_d3` (OrkAbilities11e.gd:353-361: D3 = ceil(d6 / 2));
//                       Custodes/SW `roll_dice(n, sides)` (ceil(d6 * sides / 6)).
//                       Both are one d6 draw per die (rules/dice.ts conventions).
//
// GODOT DEFECT U1 (not copyable: the engine's only possible behaviour, see
// .llm/godot-defects-copied.md): every Godot codex dice helper falls back to
// the unseeded global `randi_range` when RulesEngine.make_rng() is missing
// (OrkAbilities11e.gd:354-356, CustodesCommon.gd:364, SWCommon.gd:368;
// port-inventory §6 N3). The engine always injects an RNG; a null RNG throws.
//
// In-place writes: Godot's phase-transition expiry (`on_phase_transition`,
// `_apply_permanent_states`) mutates GameState in place, each step seeing the
// previous one's writes. `inPlaceDiffs` runs such code on a deep copy and
// returns the net writes as diffs, so a hook can return them (hooks.ts) with
// the same final state.

import type { HookEnv, HookName, HookSpec } from './hooks.ts';
import { HOOK_SPECS } from './hooks.ts';
import { applyChanges, cloneValue, owned } from '../core/diff.ts';
import { boardShare, boardSource } from '../core/board-share.ts';
import { godotIsValidInt, godotToInt, isDict as isPlainDict, splitPath } from '../core/paths.ts';
import { jsonTextEqual } from '../core/json-text-equal.ts';
import type { Change } from '../core/diff.ts';
import { attachedUnitTargetId, isAttachedCharacter } from '../rules/attached.ts';
import { rollDiceCodex } from '../rules/dice.ts';
import type { DiceRng } from '../rules/dice.ts';
import { pxModelFromState } from '../rules/state-geometry.ts';
import { modelDistancePxPrepared } from '../geometry/measure.ts';
import type { PxModel } from '../geometry/bases.ts';
import { UnitStatus } from '../state/schema.ts';

export type Dict = { [key: string]: any };

export const PX_PER_INCH = 40.0;

/** GameStateData.Phase ints the codex files mirror locally (PH_COMMAND … PH_FIGHT). */
export const PH = Object.freeze({ COMMAND: 6, MOVEMENT: 7, SHOOTING: 8, CHARGE: 9, FIGHT: 10 });

const isDict = (v: unknown): v is Dict => v !== null && typeof v === 'object' && !Array.isArray(v);
const dictOr = (v: unknown): Dict => (isDict(v) ? v : {});
const has = (o: Dict, k: string): boolean => Object.prototype.hasOwnProperty.call(o, k);
/** Godot `str()` of a state scalar. */
export const gstr = (v: unknown): string => (v === null || v === undefined ? (v === null ? '<null>' : '') : String(v));
/** Godot `int()` of a state scalar (bool -> 0/1, float -> truncated, string -> to_int). */
export function gint(v: unknown, d = 0): number {
  if (v === undefined || v === null) return d;
  if (typeof v === 'boolean') return v ? 1 : 0;
  const n = typeof v === 'number' ? v : parseInt(String(v), 10);
  return Number.isFinite(n) ? Math.trunc(n) : d;
}
/** Godot `bool()` truthiness of a state value. */
export function gbool(v: unknown): boolean {
  if (v === null || v === undefined || v === false || v === 0 || v === '') return false;
  if (Array.isArray(v)) return v.length > 0;
  if (isDict(v)) return Object.keys(v).length > 0;
  return true;
}

// ---------------------------------------------------------------------------
// State access (OrkCodexCommon.gd:52-150, CustodesCommon.gd:62-201)
// ---------------------------------------------------------------------------

export function units(state: Dict): Dict {
  return dictOr(state?.units);
}

export function unit(state: Dict, unitId: string): Dict {
  if (unitId === '') return {};
  return dictOr(units(state)[unitId]);
}

export function unitName(state: Dict, unitId: string): string {
  const u = unit(state, unitId);
  if (Object.keys(u).length === 0) return unitId;
  const meta = dictOr(u.meta);
  return gstr(has(meta, 'display_name') ? meta.display_name : has(meta, 'name') ? meta.name : unitId);
}

export function activePlayer(state: Dict): number {
  return gint(dictOr(state?.meta).active_player, 1);
}

/** GameState.get_battle_round() (CustodesCommon.battle_round; OrkAbilities11e._round). */
export function battleRound(state: Dict): number {
  return gint(dictOr(state?.meta).battle_round, 1);
}

export function currentPhase(state: Dict): number {
  return gint(dictOr(state?.meta).phase, -1);
}

export function playerCp(state: Dict, player: number): number {
  return gint(dictOr(dictOr(state?.players)[String(player)]).cp, 0);
}

/** "round:active_player" (OrkAbilities11e._turn_key, OrkEnhancements11e._turn_key). */
export function turnKey(state: Dict): string {
  return `${battleRound(state)}:${activePlayer(state)}`;
}

/** "round:active_player:phase" (OrkAbilities11e._phase_key). */
export function phaseKey(state: Dict): string {
  return `${battleRound(state)}:${activePlayer(state)}:${currentPhase(state)}`;
}

/** CustodesCommon.norm_name: curly apostrophes straightened, stripped, lower case. */
export function normName(n: string): string {
  // Memoized: a pure string function on the few names a game has (perf: every ability test normalizes).
  let v = NORM_NAMES.get(n);
  if (v === undefined) {
    v = n.replace(/\u2019/g, "'").replace(/\u2018/g, "'").trim().toLowerCase();
    if (NORM_NAMES.size >= 8192) NORM_NAMES.clear();
    NORM_NAMES.set(n, v);
  }
  return v;
}
const NORM_NAMES = new Map<string, string>();

/** Case-insensitive keyword test (to_upper on both sides). */
export function hasKeyword(u: Dict, keyword: string): boolean {
  const kws = dictOr(u?.meta).keywords;
  if (!Array.isArray(kws)) {
    const want = keyword.toUpperCase();
    for (const kw of kws ?? []) if (gstr(kw).toUpperCase() === want) return true;
    return false;
  }
  return upperKeywords(kws).has(upperOf(keyword));
}

/**
 * The upper-cased keyword set of a unit's keyword list (perf: hasKeyword runs per unit per query).
 * Cached per array and re-checked element by element (identity) on every use, so a list edited in
 * place (a keyword grant on a working copy) is re-read: the answer is always the list's current one.
 */
function upperKeywords(kws: unknown[]): Set<string> {
  const hit = KEYWORD_SETS.get(kws);
  if (hit !== undefined && hit.items.length === kws.length && hit.items.every((k, i) => k === kws[i])) return hit.set;
  const set = new Set<string>();
  for (const kw of kws) set.add(gstr(kw).toUpperCase());
  KEYWORD_SETS.set(kws, { items: kws.slice(), set });
  return set;
}
const KEYWORD_SETS = new WeakMap<unknown[], { items: unknown[]; set: Set<string> }>();

function upperOf(keyword: string): string {
  let v = UPPER.get(keyword);
  if (v === undefined) {
    v = keyword.toUpperCase();
    if (UPPER.size >= 4096) UPPER.clear();
    UPPER.set(keyword, v);
  }
  return v;
}
const UPPER = new Map<string, string>();

export function hasAnyKeyword(u: Dict, keywords: readonly string[]): boolean {
  return keywords.some((k) => hasKeyword(u, k));
}

/** CustodesCommon.has_ability: a datasheet ability with this name (String or {name}); apostrophe/case-insensitive. */
export function hasAbility(u: Dict, abilityName: string): boolean {
  const want = normName(abilityName);
  for (const a of dictOr(u?.meta).abilities ?? []) {
    const n = typeof a === 'string' ? a : isDict(a) ? gstr(a.name ?? '') : '';
    if (normName(n) === want) return true;
  }
  return false;
}

export function isMonsterOrVehicle(u: Dict): boolean {
  return hasAnyKeyword(u, ['MONSTER', 'VEHICLE']);
}

export function isAlive(u: Dict): boolean {
  for (const m of u?.models ?? []) if (gbool(dictOr(m).alive ?? true)) return true;
  return false;
}

/** `u.embarked_in != null and str(u.embarked_in) != ""`. */
export function isEmbarked(u: Dict): boolean {
  const e = u?.embarked_in;
  return e !== null && e !== undefined && gstr(e) !== '';
}

/** OrkCodexCommon.is_on_battlefield: alive, deployed (not reserves/undeployed), not embarked. GODOT DEFECT U2 (latent): no placed model needed, unlike Custodes/SW. */
export function isOnBattlefield(u: Dict): boolean {
  if (!isDict(u) || Object.keys(u).length === 0 || !isAlive(u)) return false;
  const status = gint(has(u, 'status') ? u.status : UnitStatus.DEPLOYED);
  if (status === UnitStatus.IN_RESERVES || status === UnitStatus.UNDEPLOYED) return false;
  return !isEmbarked(u);
}

/** CustodesCommon / SWCommon.is_on_battlefield: the Ork test AND an alive model with a position. */
export function isOnBattlefieldPlaced(u: Dict): boolean {
  if (!isOnBattlefield(u)) return false;
  for (const m of u.models ?? []) {
    const md = dictOr(m);
    if (gbool(md.alive ?? true) && md.position !== null && md.position !== undefined) return true;
  }
  return false;
}

/** The 11e Waaagh! state: army-wide `waaagh_active` OR a codex `ork11e_riled_up` flag. */
export function isRiledUp(u: Dict): boolean {
  const f = dictOr(u?.flags);
  return gbool(f.waaagh_active ?? false) || gbool(f.ork11e_riled_up ?? false);
}

export function isBattleShocked(u: Dict): boolean {
  return gbool(dictOr(u?.flags).battle_shocked ?? false);
}

export function points(u: Dict): number {
  return gint(dictOr(u?.meta).points, 0);
}

/** RulesEngine.attached_unit_target_id: the bodyguard heading `unitId`'s Attached unit. */
export function headId(state: Dict, unitId: string): string {
  return attachedUnitTargetId(unitId, state);
}

export function isAttachedCharacterId(state: Dict, unitId: string): boolean {
  return isAttachedCharacter(unitId, state);
}

/** The unit plus every component of its Attached unit (19.03): head first, then its characters, then unitId. */
export function attachedGroupIds(state: Dict, unitId: string): string[] {
  const all = units(state);
  const head = headId(state, unitId);
  const out = [head];
  for (const c of dictOr(dictOr(all[head]).attachment_data).attached_characters ?? []) {
    const cid = gstr(c);
    if (cid !== '' && !out.includes(cid) && has(all, cid)) out.push(cid);
  }
  if (!out.includes(unitId)) out.push(unitId);
  return out;
}

// ---------------------------------------------------------------------------
// Distances (edge-to-edge, inches; Measurement.model_to_model_distance_inches)
// ---------------------------------------------------------------------------

/** Closest edge-to-edge distance between any two alive, placed models (Infinity when none). */
export function unitDistanceInches(a: Dict, b: Dict): number {
  if (!isDict(a) || !isDict(b) || Object.keys(a).length === 0 || Object.keys(b).length === 0) return Infinity;
  // Perf (not in Godot): each alive, placed model's px geometry is prepared once (not per pair), and a
  // pair whose lower bound is already past the running best is not measured (rules/charge.ts boundedPx
  // proof, Y5: every closestEdgePointPx point lies within its base's circumradius, so centre distance
  // minus both circumradii never exceeds the measured distance; a 0.05 px margin keeps f32 rounding out).
  // `d < best` keeps the smallest value whatever the pair order, so the result is bit-identical.
  const as: CodexBoundedPx[] = [];
  for (const ma of a.models ?? []) if (gbool(ma.alive ?? true) && ma.position !== null && ma.position !== undefined) as.push(codexBoundedPx(ma));
  if (as.length === 0) return Infinity;
  const bs: CodexBoundedPx[] = [];
  for (const mb of b.models ?? []) if (gbool(mb.alive ?? true) && mb.position !== null && mb.position !== undefined) bs.push(codexBoundedPx(mb));
  let best = Infinity;
  for (const pa of as) {
    for (const pb of bs) {
      if (Math.hypot(pa.px.pos.x - pb.px.pos.x, pa.px.pos.y - pb.px.pos.y) - pa.r - pb.r > best * PX_PER_INCH + CODEX_PRUNE_MARGIN_PX) continue;
      const d = modelDistancePxPrepared(pa.px, pb.px) / PX_PER_INCH;
      if (d < best) best = d;
    }
  }
  return best;
}

/** A state model's prepared px geometry and its base's circumradius (rules/charge.ts boundedPx, local copy). */
interface CodexBoundedPx { px: PxModel; r: number }
const CODEX_PRUNE_MARGIN_PX = 0.05;
function codexBoundedPx(m: Dict): CodexBoundedPx {
  const px = pxModelFromState(m);
  const s = px.shape;
  const r = s.type === 'circular' ? s.radius : s.type === 'oval' ? Math.max(s.a, s.b) : Math.hypot(s.length / 2, s.width / 2);
  return { px, r };
}

/** OrkCodexCommon.unit_distance_inches(a_id, b_id). */
export function unitDistanceInchesById(state: Dict, aId: string, bId: string): number {
  return unitDistanceInches(unit(state, aId), unit(state, bId));
}

/** OrkCodexCommon.within_inches: distance <= inches + 0.001. */
export function withinInches(state: Dict, aId: string, bId: string, inches: number): boolean {
  return unitDistanceInchesById(state, aId, bId) <= inches + 0.001;
}

// ---------------------------------------------------------------------------
// Flag diffs (OrkCodexCommon.gd:189-214, CustodesCommon.gd:443-484)
// ---------------------------------------------------------------------------

export function flagPath(unitId: string, flag: string): string {
  return `units.${unitId}.flags.${flag}`;
}

export function setFlagDiffs(unitIds: readonly string[], flag: string, value: unknown): Change[] {
  return unitIds.map((uid) => ({ op: 'set', path: flagPath(uid, flag), value }) as Change);
}

/** Remove diffs for every unit in `unitIds` that currently carries `flag`. */
export function removeFlagDiffs(state: Dict, unitIds: readonly string[], flag: string): Change[] {
  const all = units(state);
  const out: Change[] = [];
  for (const uid of unitIds) if (has(dictOr(dictOr(all[uid]).flags), flag)) out.push({ op: 'remove', path: flagPath(uid, flag) } as Change);
  return out;
}

/** Standard window-offer target entry (OrkCodexCommon.target_entry: label = unit name). */
export function targetEntry(state: Dict, unitId: string, extra: Dict = {}): Dict {
  return { unit_id: unitId, label: unitId !== '' ? unitName(state, unitId) : 'Use', ...extra };
}

/** CustodesCommon.group_label: "Guard + Blade Champion" for an Attached unit. */
export function groupLabel(state: Dict, unitId: string): string {
  const head = headId(state, unitId);
  const chars: unknown[] = dictOr(unit(state, head).attachment_data).attached_characters ?? [];
  if (chars.length === 0) return unitName(state, head);
  return [unitName(state, head), ...chars.map((c) => unitName(state, gstr(c)))].join(' + ');
}

/** CustodesCommon.target_entry (label = group label). */
export function groupTargetEntry(state: Dict, unitId: string, extra: Dict = {}): Dict {
  return { unit_id: unitId, label: unitId !== '' ? groupLabel(state, unitId) : 'Use', ...extra };
}

// ---------------------------------------------------------------------------
// In-place emulation
// ---------------------------------------------------------------------------

/** Net writes between two JSON values at `path` as set/remove diffs (dicts are walked; anything else is set whole). */
export function diffValues(before: unknown, after: unknown, path: string, out: Change[]): void {
  if (isDict(before) && isDict(after)) {
    for (const k of Object.keys(before)) if (!has(after, k)) out.push({ op: 'remove', path: `${path}.${k}` } as Change);
    for (const k of Object.keys(after)) {
      if (!has(before, k)) out.push({ op: 'set', path: `${path}.${k}`, value: owned(cloneValue(after[k])) } as Change);
      else if (!diffsNothing(before[k], after[k])) diffValues(before[k], after[k], `${path}.${k}`, out);
    }
    return;
  }
  if (!jsonEqual(before, after)) out.push({ op: 'set', path, value: owned(cloneValue(after)) } as Change);
}
// The values diffValues / inPlaceDiffs emit are fresh copies nothing else holds: owned()
// lets the applier store them without a second copy (C1's M3; core/diff.ts).

/** diffValues(before, after, …) would emit no change (the same walk, without building paths; perf). */
function diffsNothing(before: unknown, after: unknown): boolean {
  // The same value (an untouched sub-dict or primitive): nothing to emit — as jsonEqual says, except NaN / ±Infinity (text "null").
  if (before === after && (typeof before !== 'number' || Number.isFinite(before))) return true;
  if (isDict(before) && isDict(after)) {
    const kb = Object.keys(before);
    if (kb.length !== Object.keys(after).length) return false;
    for (const k of kb) if (!has(after, k) || !diffsNothing(before[k], after[k])) return false;
    return true;
  }
  return jsonEqual(before, after);
}

/** `JSON.stringify(a) === JSON.stringify(b)` without building the strings: core/json-text-equal.ts (AI2's, fuzzed there). */
export const jsonEqual = jsonTextEqual;

/**
 * Run Godot code that mutates `state.units` in place on a deep copy, and
 * return its net writes as diffs (units.<id>.… paths). `work` is a state
 * whose `units` is the copy (everything else shared, read-only).
 */
export function inPlaceDiffs(state: Dict, mutate: (work: Dict) => void): Change[] {
  const before = units(state);
  const work: Dict = { ...state, units: cloneValue(before) };
  mutate(work);
  const out: Change[] = [];
  for (const uid of Object.keys(before)) if (!has(work.units, uid)) out.push({ op: 'remove', path: `units.${uid}` } as Change);
  for (const uid of Object.keys(work.units)) {
    if (!has(before, uid)) out.push({ op: 'set', path: `units.${uid}`, value: owned(cloneValue(work.units[uid])) } as Change);
    else if (!diffsNothing(before[uid], work.units[uid])) diffValues(before[uid], work.units[uid], `units.${uid}`, out);
  }
  return out;
}

/**
 * The state after `diffs`, for reading (Godot: GameState after
 * apply_state_changes, in place), without copying the whole state: only the
 * dicts / arrays on each diff's path are copied (one level each, once), so the
 * applier's writes land in the copies and everything else is shared with
 * `state`. Reads equal applyChanges(cloneValue(state), diffs); the caller must
 * only READ the result (a write outside the copied paths would reach `state`).
 */
export function stateWithApplied(state: Dict, diffs: readonly Change[]): Dict {
  if (diffs.length === 0) return state;
  const root: Dict = { ...state };
  const fresh = new Set<object>([root]);
  for (const d of diffs) {
    const path = (d as { path?: unknown }).path;
    if (typeof path !== 'string') continue;
    const parts = splitPath(path);
    // set / remove-by-key write the container that holds the last segment; add / remove-at-index the array at the path.
    const n = d.op === 'add' || (d.op === 'remove' && has(d as unknown as Dict, 'index')) ? parts.length : parts.length - 1;
    let cur: Dict | unknown[] = root;
    for (let i = 0; i < n; i++) {
      const part = parts[i];
      let key: string | number;
      if (Array.isArray(cur)) {
        if (!godotIsValidInt(part)) break;
        key = godotToInt(part);
        if (key < 0 || key >= cur.length) break;
      } else {
        if (!has(cur, part)) break;
        key = part;
      }
      let child = (cur as Dict)[key as string];
      // Only the containers the applier walks into (core/diff.ts setValue: plain dicts, arrays).
      if (!(Array.isArray(child) && Object.getPrototypeOf(child) === Array.prototype) && !isPlainDict(child)) break;
      if (!fresh.has(child as object)) {
        child = Array.isArray(child) ? child.slice() : { ...(child as Dict) };
        fresh.add(child as object);
        (cur as Dict)[key as string] = child;
      }
      cur = child as Dict | unknown[];
    }
  }
  applyChanges(root, diffs);
  return root;
}

/** A faction for forFaction: its faction keyword and its army names (state.factions.<p>.name). */
export interface FactionId {
  keyword: string;
  names: readonly string[];
}

/**
 * inPlaceDiffs for a hook that can only write the units in `ids`: those are
 * deep-copied, every other unit is handed over as the live object (the hook
 * must only READ it), and only `ids` are diffed — plus any unit the hook
 * adds, removes or replaces. Same diffs as inPlaceDiffs when the hook writes
 * nothing outside `ids` (each caller's exactness test checks that, and that
 * the live state is left untouched).
 */
export function inPlaceDiffsOn(state: Dict, ids: ReadonlySet<string>, mutate: (work: Dict) => void): Change[] {
  const before = units(state);
  const wu: Dict = {};
  // Units outside `ids` are shared with the live state: read only (the freeze gate checks it, core/board-share.ts).
  for (const uid of Object.keys(before)) wu[uid] = ids.has(uid) ? cloneValue(before[uid]) : boardShare(before[uid]);
  mutate({ ...state, units: wu });
  const out: Change[] = [];
  for (const uid of Object.keys(before)) if (!has(wu, uid)) out.push({ op: 'remove', path: `units.${uid}` } as Change);
  for (const uid of Object.keys(wu)) {
    if (!has(before, uid)) out.push({ op: 'set', path: `units.${uid}`, value: owned(cloneValue(wu[uid])) } as Change);
    else if (ids.has(uid) || boardSource(wu[uid]) !== before[uid]) diffValues(before[uid], wu[uid], `units.${uid}`, out);
  }
  return out;
}

/**
 * True when the faction can be in the game: a player's army is that faction
 * (state.factions.<p>.name, units or not — list building runs before any unit
 * exists), or a unit of any status (destroyed included) carries its keyword,
 * or neither army is named (a bare test board: nothing to rule it out by).
 * Units without the faction keyword in that faction's army (Anathema Psykana
 * in a Custodes army) are covered by the army name.
 *
 * The keyword scan is cached per `state.units` object and its unit count
 * (hooks are called many times per action on the same units): a game's units
 * never change faction, and a unit added in place changes the count.
 */
export function factionInGame(state: Dict, f: FactionId): boolean {
  const factions = dictOr(state.factions);
  const n1 = gstr(dictOr(factions['1']).name ?? '');
  const n2 = gstr(dictOr(factions['2']).name ?? '');
  // Neither army named: not a game the faction can be ruled out of (unit-test boards without
  // state.factions; every game and recording names both armies).
  if (n1 === '' && n2 === '') return true;
  if (f.names.includes(n1) || f.names.includes(n2)) return true;
  const all = units(state);
  let byFaction = KEYWORD_SCAN.get(all);
  if (byFaction === undefined) KEYWORD_SCAN.set(all, (byFaction = new Map()));
  const n = Object.keys(all).length;
  const hit = byFaction.get(f.keyword);
  if (hit !== undefined && hit.n === n) return hit.v;
  let v = false;
  for (const uid of Object.keys(all)) if (hasKeyword(dictOr(all[uid]), f.keyword)) { v = true; break; }
  byFaction.set(f.keyword, { n, v });
  return v;
}

const KEYWORD_SCAN = new WeakMap<object, Map<string, { n: number; v: boolean }>>();

export const ORKS: FactionId = { keyword: 'ORKS', names: ['Orks'] };
export const ADEPTUS_CUSTODES: FactionId = { keyword: 'ADEPTUS CUSTODES', names: ['Adeptus Custodes'] };
export const ADEPTUS_ASTARTES: FactionId = { keyword: 'ADEPTUS ASTARTES', names: ['Space Marines', 'Space Wolves'] };
export const SPACE_WOLVES: FactionId = { keyword: 'SPACE WOLVES', names: ['Space Wolves'] };

/**
 * A codex module's phase-transition hook that only expires / re-asserts its
 * own state (its prefixed flags, its datasheets' abilities and enhancements):
 * with no unit of the faction in the game nothing of it can exist, so the hook
 * is skipped (no diffs) instead of copying and diffing every unit (perf).
 * Exactness is tested hook by hook (codex-faction-gate.test.ts: the hook run
 * ungated on every test board and phase pair gives no diffs where skipped).
 */
export function forFaction<A extends unknown[]>(f: FactionId, hook: (env: HookEnv, ...a: A) => Change[]): (env: HookEnv, ...a: A) => Change[] {
  const gated = (env: HookEnv, ...a: A): Change[] => (factionInGame(env.state, f) ? hook(env, ...a) : []);
  UNGATED.set(gated, hook as never);
  return gated;
}

/** forFaction's hook without the gate (the exactness test). */
export const UNGATED = new WeakMap<object, (env: HookEnv, ...a: never[]) => Change[]>();

/**
 * What a skipped implementation of hook `name` returns: the value its hook
 * kind's combination treats as "this implementation says nothing" (CodexHooks:
 * each / concat / accumulate add no items, any false, all true, fold hands its
 * argument on, sum / min_positive 0, first / pipe undefined = skipped).
 */
export function skippedValue(name: HookName, args: readonly unknown[]): unknown {
  const spec = HOOK_SPECS[name] as HookSpec;
  switch (spec.kind) {
    case 'each':
    case 'concat':
    case 'accumulate':
      return [];
    case 'any':
      return false;
    case 'all':
      return true;
    case 'fold':
      return args[spec.foldArg ?? 0];
    case 'sum':
    case 'min_positive':
      return 0;
    default:
      return undefined;
  }
}

/**
 * Any hook implementation of a faction's module, skipped (skippedValue) when
 * the faction cannot be in the game (factionInGame): registerCodexModules gates
 * every hook of the Orks, Adeptus Custodes and Space Marines / Space Wolves
 * modules this way (perf: their per-action hooks ran in every game). Exactness: codex-faction-gate.test.ts
 * replays every recorded game without the faction with each skipped call run
 * ungated, and its answer must equal the skipped value under the hook's kind.
 */
export function factionGated(name: HookName, f: FactionId, impl: (env: HookEnv, ...a: any[]) => unknown): (env: HookEnv, ...a: any[]) => unknown {
  // skippedValue, resolved once per hook (perf: per-model hooks such as model_oc).
  const spec = HOOK_SPECS[name] as HookSpec;
  const kind = spec.kind;
  const foldArg = spec.foldArg ?? 0;
  const list = kind === 'each' || kind === 'concat' || kind === 'accumulate';
  const constant = skippedValue(name, []);
  const gated = (env: HookEnv, ...a: any[]): unknown => {
    if (factionInGame(env.state, f)) return impl(env, ...a);
    return list ? [] : kind === 'fold' ? a[foldArg] : constant;
  };
  UNGATED.set(gated, impl as never);
  GATED_FACTION.set(gated, f);
  return gated;
}

/** factionGated's faction for each wrapped implementation (the exactness test). */
export const GATED_FACTION = new WeakMap<object, FactionId>();

/** `u["flags"]`, created when missing (Godot `if not u.has("flags"): u["flags"] = {}`). */
export function flagsOf(u: Dict): Dict {
  if (!isDict(u.flags)) u.flags = {};
  return u.flags;
}

// ---------------------------------------------------------------------------
// Dice adaptors (one d6 draw per die; the RNG is always injected)
// ---------------------------------------------------------------------------

function needRng(rng: DiceRng | null | undefined, where: string): DiceRng {
  // GODOT DEFECT U1 (N3): Godot rolls the unseeded global randi_range here. The engine never does.
  if (rng === null || rng === undefined) throw new Error(`${where}: no RNG injected (Godot's unseeded randi_range fallback is not reproduced)`);
  return rng;
}

/** OrkAbilities11e._d6 (also OrkCodexMovement / OrkDetachments11e). */
export function orkD6(rng: DiceRng | null | undefined): number {
  return needRng(rng, 'Ork _d6').rollD6(1)[0];
}

/** OrkAbilities11e._d3: int(ceil(_d6 / 2.0)). */
export function orkD3(rng: DiceRng | null | undefined): number {
  return Math.ceil(orkD6(rng) / 2.0);
}

/** CustodesCommon.roll_dice / SWCommon.roll_dice: `count` dice of `sides` (D3 = ceil(d6 * 3 / 6)). */
export function codexRollDice(rng: DiceRng | null | undefined, count: number, sides = 6): number[] {
  return rollDiceCodex(needRng(rng, 'codex roll_dice'), count, sides);
}

// ---------------------------------------------------------------------------
// Per-codex adaptors: the Godot `Common` of each codex, by name.
// ---------------------------------------------------------------------------

export interface CodexCommon {
  readonly codex: 'orks' | 'custodes' | 'astartes';
  isOnBattlefield(u: Dict): boolean;
  /** One d6 (Ork `_d6`; Custodes/SW `roll_dice(1)[0]`). */
  d6(rng: DiceRng | null | undefined): number;
  /** One D3 (all three are ceil(d6 / 2) from one draw). */
  d3(rng: DiceRng | null | undefined): number;
  targetEntry(state: Dict, unitId: string, extra?: Dict): Dict;
}

/** OrkCodexCommon + OrkAbilities11e dice. */
export const ORK_COMMON: CodexCommon = Object.freeze({
  codex: 'orks',
  isOnBattlefield,
  d6: orkD6,
  d3: orkD3,
  targetEntry,
});

/** CustodesCommon. */
export const CUSTODES_COMMON: CodexCommon = Object.freeze({
  codex: 'custodes',
  isOnBattlefield: isOnBattlefieldPlaced,
  d6: (rng: DiceRng | null | undefined) => codexRollDice(rng, 1, 6)[0],
  d3: (rng: DiceRng | null | undefined) => codexRollDice(rng, 1, 3)[0],
  targetEntry: groupTargetEntry,
});

/** The generic part of SWCommon (same shapes as CustodesCommon). */
export const ASTARTES_COMMON: CodexCommon = Object.freeze({ ...CUSTODES_COMMON, codex: 'astartes' });
