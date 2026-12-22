// Codex: Space Marines (11e) shared layer (checklist 3.5): the Astartes part of
// SWCommon.gd (842 lines) that every Space Marines and Space Wolves module
// reads. The generic helpers SWCommon copied from CustodesCommon are in
// ../common.ts (ASTARTES_COMMON); this file holds what SWCommon adds:
//   - the Attached-unit group helpers (SWCommon.gd:172-345: engaged enemies,
//     group keywords, group distances, friendly / enemy heads, group labels),
//   - objectives (:351-443), the WP-S3 group helpers (:529-602),
//   - is_sw_army / is_sm_army (:500-516, :617-640),
//   - the COMBAT DOCTRINES state read API (:518-568),
//   - LIBRARIUS (:642-825) and the Strategic Acumen ledger (:827-842).
//
// Godot reached GameState / RulesEngine / MissionManager / Measurement
// through late-bound autoloads; here every helper takes the state, and the
// two that need injected data (the weapon loadout) take the HookEnv.
// GameConstants.edition is always 11 in the JS engine (plan §10.1), so the
// `edition < 11` guards are gone.
//
// Godot's debug prints are kept as logger calls where a HookEnv is at hand.

import { cloneValue } from '../../core/diff.ts';
import { isTrackedState, stateEpoch } from '../../core/epoch.ts';
import type { Change } from '../../core/diff.ts';
import type { LoadoutContext } from '../../data/loadout/stamping.ts';
import { getUnitWeapons } from '../../data/loadout/stamping.ts';
import { baseExtentPx, makeShape } from '../../geometry/bases.ts';
import type { GeomModel } from '../../geometry/bases.ts';
import { modelInObjectiveRange } from '../../missions/objectiveRange.ts';
import { isObjectiveSecured } from '../../missions/secured.ts';
import { stateTerrainPieces } from '../../missions/util.ts';
import { unported } from '../../phases/unported.ts';
import { checkUnitsInEngagementRange, isUnitEngaged } from '../../rules/engagement.ts';
import { getUnitMeleeWeapons } from '../../weapons/catalog.ts';
import type { HookEnv } from '../hooks.ts';
import {
  PX_PER_INCH,
  activePlayer,
  attachedGroupIds,
  battleRound,
  currentPhase,
  gbool,
  gint,
  gstr,
  hasAbility,
  hasKeyword,
  headId,
  isAlive,
  isAttachedCharacterId,
  isBattleShocked,
  isOnBattlefieldPlaced,
  normName,
  unit,
  unitDistanceInches,
  unitName,
  units,
} from '../common.ts';
import type { Dict } from '../common.ts';

export type { Dict };

const isDict = (v: unknown): v is Dict => v !== null && typeof v === 'object' && !Array.isArray(v);
const dictOr = (v: unknown): Dict => (isDict(v) ? v : {});

/** SWCommon.is_on_battlefield (= CustodesCommon: alive, deployed, not embarked, a placed model). */
export const isOnBattlefield = isOnBattlefieldPlaced;

/** The injected weapon loadout (ctx.data.loadout: RulesEngine.get_unit_weapons' resolver). */
export function loadoutOf(env: HookEnv): LoadoutContext {
  const l = (env.ctx.data as Dict).loadout as LoadoutContext | undefined;
  if (l === undefined || l === null) unported('3.5 Astartes', 'SWCommon weapon queries', 'ctx.data.loadout (LoadoutContext) is not injected');
  return l;
}

/** SWCommon.log_info (print + DebugLogger.info). */
export function logInfo(env: HookEnv | null | undefined, msg: string): void {
  env?.ctx.logger.info(msg);
}

// ---------------------------------------------------------------------------
// Attached-unit helpers (SWCommon.gd:172-345)
// ---------------------------------------------------------------------------

/** SWCommon.is_engaged (RulesEngine.is_unit_engaged). */
export function isEngaged(state: Dict, unitId: string): boolean {
  return isUnitEngaged(unitId, state);
}

/** SWCommon.engaged_enemy_ids: enemy unit ids engaged with any component of unitId's Attached unit. */
export function engagedEnemyIds(state: Dict, unitId: string): string[] {
  const out: string[] = [];
  const all = units(state);
  const owner = gint(unit(state, unitId).owner, 0);
  for (const gid of attachedGroupIds(state, unitId)) {
    const gu = dictOr(all[gid]);
    if (Object.keys(gu).length === 0 || !isAlive(gu)) continue;
    for (const eid of Object.keys(all)) {
      const eu = dictOr(all[eid]);
      if (gint(eu.owner, 0) === owner || !isOnBattlefield(eu) || out.includes(eid)) continue;
      if (checkUnitsInEngagementRange(gu, eu, state)) out.push(eid);
    }
  }
  return out;
}

/** SWCommon._pos (px). */
export function pos(m: Dict): { x: number; y: number } {
  const p = m?.position;
  if (isDict(p)) return { x: Number(p.x ?? 0), y: Number(p.y ?? 0) };
  return { x: 0, y: 0 };
}

/** SWCommon.nearest_enemy_inches: distance from u to the closest enemy unit on the battlefield (Infinity = none). */
export function nearestEnemyInches(state: Dict, u: Dict): number {
  const owner = gint(u?.owner, 0);
  let best = Infinity;
  const all = units(state);
  for (const eid of Object.keys(all)) {
    const eu = dictOr(all[eid]);
    if (gint(eu.owner, 0) === owner || !isOnBattlefield(eu)) continue;
    best = Math.min(best, unitDistanceInches(u, eu));
  }
  return best;
}

/** SWCommon.group_has_keyword: any component of the (Attached) unit has the keyword. */
export function groupHasKeyword(state: Dict, unitId: string, keyword: string): boolean {
  for (const gid of attachedGroupIds(state, unitId)) {
    const gu = unit(state, gid);
    if (Object.keys(gu).length > 0 && hasKeyword(gu, keyword)) return true;
  }
  return false;
}

/** SWCommon.group_union: the models of every component, merged (distances from an Attached unit). */
export function groupUnion(state: Dict, unitId: string): Dict {
  const models: Dict[] = [];
  const owner = gint(unit(state, unitId).owner, 0);
  for (const gid of attachedGroupIds(state, unitId)) for (const m of unit(state, gid).models ?? []) models.push(m);
  return { owner, models, id: headId(state, unitId) };
}

/** SWCommon.group_distance_inches. */
export function groupDistanceInches(state: Dict, aId: string, bId: string): number {
  return unitDistanceInches(groupUnion(state, aId), groupUnion(state, bId));
}

/** SWCommon.group_engaged_with: any component of a engaged with any component of b. */
export function groupEngagedWith(state: Dict, aId: string, bId: string): boolean {
  for (const ga of attachedGroupIds(state, aId)) {
    const ua = unit(state, ga);
    if (Object.keys(ua).length === 0 || !isAlive(ua)) continue;
    for (const gb of attachedGroupIds(state, bId)) {
      const ub = unit(state, gb);
      if (Object.keys(ub).length === 0 || !isAlive(ub)) continue;
      if (checkUnitsInEngagementRange(ua, ub, state)) return true;
    }
  }
  return false;
}

/** SWCommon.is_below_starting_strength: the (Attached) unit has lost a model. */
export function isBelowStartingStrength(state: Dict, unitId: string): boolean {
  for (const gid of attachedGroupIds(state, unitId)) for (const m of unit(state, gid).models ?? []) if (!gbool(dictOr(m).alive ?? true)) return true;
  return false;
}

export { isBattleShocked };

/** SWCommon.is_attached_character. */
export function isAttachedCharacter(state: Dict, unitId: string): boolean {
  return isAttachedCharacterId(state, unitId);
}

/** SWCommon.friendly_heads: player's (Attached) units on the battlefield, one head id each, board order. */
export function friendlyHeads(state: Dict, player: number): string[] {
  const out: string[] = [];
  for (const uid of Object.keys(units(state))) {
    const head = headId(state, uid);
    if (out.includes(head)) continue;
    const hu = unit(state, head);
    if (gint(hu.owner, 0) !== player || !isOnBattlefield(hu)) continue;
    out.push(head);
  }
  return out;
}

/** SWCommon.enemy_heads. */
export function enemyHeads(state: Dict, player: number): string[] {
  const out: string[] = [];
  for (const uid of Object.keys(units(state))) {
    const head = headId(state, uid);
    if (out.includes(head)) continue;
    const hu = unit(state, head);
    const o = gint(hu.owner, 0);
    if (o === player || o === 0 || !isOnBattlefield(hu)) continue;
    out.push(head);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Objectives (SWCommon.gd:351-443)
// ---------------------------------------------------------------------------

export function objectives(state: Dict): Dict[] {
  const o = dictOr(state?.board).objectives;
  return Array.isArray(o) ? o : [];
}

export function objectiveById(state: Dict, objId: string): Dict {
  for (const obj of objectives(state)) if (gstr(dictOr(obj).id ?? '') === objId) return obj;
  return {};
}

/** SWCommon.group_in_objective_range (MissionManager.model_in_objective_range per model; dead models when include_dead). */
export function groupInObjectiveRange(state: Dict, unitId: string, obj: Dict, includeDead = false): boolean {
  const features = stateTerrainPieces(state);
  for (const gid of attachedGroupIds(state, unitId)) {
    for (const m of unit(state, gid).models ?? []) {
      if (m.position === null || m.position === undefined) continue;
      const alive = gbool(m.alive ?? true);
      if (!includeDead && !alive) continue;
      const probe = alive ? m : { ...m, alive: true };
      if (modelInObjectiveRange(probe, obj, features)) return true;
    }
  }
  return false;
}

export function groupInRangeOfAnyObjective(state: Dict, unitId: string): boolean {
  for (const obj of objectives(state)) if (groupInObjectiveRange(state, unitId, obj)) return true;
  return false;
}

/** MissionManager.objective_control_state[obj_id] (0 = none). */
export function objectiveController(state: Dict, objId: string): number {
  return gint(dictOr(dictOr(state?.mission_manager).objective_control_state)[objId], 0);
}

export function objectiveSecuredBy(state: Dict, objId: string): number {
  const sec = isObjectiveSecured(state, objId);
  return sec.secured ? gint(sec.player, 0) : 0;
}

/** SWCommon.objective_label: "CENTER [NML] at 22\", 30\"". */
export function objectiveLabel(state: Dict, objId: string): string {
  const obj = objectiveById(state, objId);
  let label = objId.replace('obj_', '').toUpperCase().replaceAll('_', ' ');
  switch (gstr(obj.zone ?? '')) {
    case 'player1':
      label += ' [P1]';
      break;
    case 'player2':
      label += ' [P2]';
      break;
    case 'no_mans_land':
      label += ' [NML]';
      break;
  }
  const p = obj.position;
  // GDScript roundi: half away from zero.
  const roundi = (v: number): number => (v < 0 ? -Math.round(-v) : Math.round(v));
  if (isDict(p)) label += ` at ${roundi(Number(p.x ?? 0) / PX_PER_INCH)}", ${roundi(Number(p.y ?? 0) / PX_PER_INCH)}"`;
  return label;
}

/** SWCommon.erase_flags (in place on a working copy: use with ../common.ts inPlaceDiffs). */
export function eraseFlagsInPlace(work: Dict, unitIds: readonly string[], flagNames: readonly string[]): void {
  const all = units(work);
  for (const uid of unitIds) {
    const u = all[uid];
    if (!isDict(u) || !isDict(u.flags)) continue;
    for (const f of flagNames) delete u.flags[f];
  }
}

// ---------------------------------------------------------------------------
// Space Wolves / Space Marines army gates (SWCommon.gd:487-640)
// ---------------------------------------------------------------------------

export const DOCTRINES = ['assault', 'devastator', 'tactical'] as const;
export type Doctrine = (typeof DOCTRINES)[number];
export const DOCTRINE_LABELS: { readonly [d: string]: string } = { assault: 'Assault Doctrine', devastator: 'Devastator Doctrine', tactical: 'Tactical Doctrine' };

function factionOf(state: Dict, player: number): unknown {
  return dictOr(state?.factions)[String(player)];
}

/** SWCommon.is_sw_army: faction "Space Wolves" or any SPACE WOLVES unit of the player. */
export function isSwArmy(state: Dict, player: number): boolean {
  const fac = factionOf(state, player);
  if (isDict(fac) && normName(gstr(fac.name ?? '')) === 'space wolves') return true;
  const all = units(state);
  for (const uid of Object.keys(all)) {
    const u = dictOr(all[uid]);
    if (gint(u.owner, 0) === player && hasKeyword(u, 'SPACE WOLVES')) return true;
  }
  return false;
}

/**
 * cloneValue(state) for scratch work off the live state, sharing `history` and `board` by
 * reference (perf, not in Godot; as core/shared-snapshot.ts snapshotSharingStatic for
 * structuredClone): the codex scratch copies never write them, and cloneValue keeps no
 * aliasing, so cloning key by key equals cloneValue of the whole state.
 */
export function cloneSharingStatic(state: Dict): Dict {
  const out: Dict = {};
  for (const k of Object.keys(state)) out[k] = k === 'history' || k === 'board' ? state[k] : cloneValue(state[k]);
  return out;
}

type UnitEpochMemo = { epoch: number; byKey: Map<string, WeakMap<object, unknown>> };
const UNIT_EPOCH = new WeakMap<object, UnitEpochMemo>();

/**
 * `compute()` for (state, key, unit object), cached per (tracked state, epoch) (core/epoch.ts):
 * perf, not in Godot. For answers that are a pure function of the state, which on a tracked
 * state changes only through the appliers (the same assumption as rules/visibility.ts
 * pairScanFor); a unit replaced in place is a new key. Untracked states: computed every call.
 */
export function unitEpochMemo<T>(state: Dict, key: string, unit: object, compute: () => T): T {
  if (!isTrackedState(state)) return compute();
  const epoch = stateEpoch(state);
  let m = UNIT_EPOCH.get(state);
  if (m === undefined || m.epoch !== epoch) {
    m = { epoch, byKey: new Map() };
    UNIT_EPOCH.set(state, m);
  }
  let byUnit = m.byKey.get(key);
  if (byUnit === undefined) {
    byUnit = new WeakMap();
    m.byKey.set(key, byUnit);
  }
  if (byUnit.has(unit)) return byUnit.get(unit) as T;
  const v = compute();
  byUnit.set(unit, v);
  return v;
}

/** unitEpochMemo for a number-valued hook whose unit argument may be missing (a non-object is never cached). */
export function unitNumberMemo(state: Dict, key: string, unit: unknown, compute: () => number): number {
  return unit !== null && typeof unit === 'object' ? unitEpochMemo(state, key, unit, compute) : compute();
}

type HolderMemo = { epoch: number; units: object; count: number; lists: Map<string, string[]> };
const HOLDERS = new WeakMap<object, HolderMemo>();

/**
 * The ids of the units (units key order) for which `has` holds: perf, not in Godot. Cached under
 * `key` per (tracked state, epoch) (core/epoch.ts), and only while `units` is the same object
 * with the same number of units, so a unit added or dropped in place (outside the appliers) is
 * seen. `has` must read only datasheet / wargear / faction data (an ability's "has" test, not its
 * live conditions): those change only through the appliers. Untracked states (AI clones, scratch
 * copies): null — no cache can be trusted there, so the caller runs its own loop (cheap checks
 * such as the owner first, has() last).
 */
export function holderIds(state: Dict, key: string, has: (u: Dict) => boolean): string[] | null {
  if (!isTrackedState(state)) return null;
  const all = units(state);
  let count = 0;
  for (const uid in all) if (Object.hasOwn(all, uid)) count++;
  const epoch = stateEpoch(state);
  let memo = HOLDERS.get(state);
  if (memo === undefined || memo.epoch !== epoch || memo.units !== all || memo.count !== count) {
    memo = { epoch, units: all, count, lists: new Map() };
    HOLDERS.set(state, memo);
  }
  const hit = memo.lists.get(key);
  if (hit !== undefined) return hit;
  const out: string[] = [];
  for (const uid in all) if (Object.hasOwn(all, uid) && has(dictOr(all[uid]))) out.push(uid);
  memo.lists.set(key, out);
  return out;
}

/**
 * The units whose flags hold any of `keys` (+ with `noFlags`, the units without a flags
 * dictionary): perf, not in Godot. The touch set of an in-place hook that writes only the
 * units carrying one of its flags (../common.ts inPlaceDiffsOn).
 */
export function flagHolders(state: Dict, keys: readonly string[], noFlags = false, into: Set<string> = new Set()): Set<string> {
  const all = units(state);
  for (const uid in all) {
    if (!Object.hasOwn(all, uid)) continue;
    const flags = dictOr(all[uid]).flags;
    if (!isDict(flags)) {
      if (noFlags) into.add(uid);
      continue;
    }
    for (const k of keys) {
      if (Object.hasOwn(flags, k)) {
        into.add(uid);
        break;
      }
    }
  }
  return into;
}

/** `Object.keys(d).length === 0` without allocating the key array (own enumerable string keys, as Object.keys). */
export function noKeys(d: object): boolean {
  for (const k in d) if (Object.hasOwn(d, k)) return false;
  return true;
}

export const SM_ARMY_NAMES: readonly string[] = ['space marines', 'adeptus astartes', 'black templars', 'blood angels', 'crimson fists', 'dark angels', 'deathwatch', 'imperial fists', 'iron hands', 'raven guard', 'salamanders', 'space wolves', 'ultramarines', 'white scars'];

/**
 * SWCommon.is_sm_army: the faction is Space Marines / Adeptus Astartes or a
 * chapter, or (no faction name) the player has an ADEPTUS ASTARTES unit.
 */
export function isSmArmy(state: Dict, player: number): boolean {
  const fac = factionOf(state, player);
  const fname = isDict(fac) ? normName(gstr(fac.name ?? '')) : '';
  if (SM_ARMY_NAMES.includes(fname)) return true;
  if (fname !== '') return false;
  const all = units(state);
  for (const uid in all) {
    if (!Object.hasOwn(all, uid)) continue;
    const u = dictOr(all[uid]);
    if (gint(u.owner, 0) === player && hasKeyword(u, 'ADEPTUS ASTARTES')) return true;
  }
  return false;
}

/** SWCommon.has_combat_doctrines: the Combat Doctrines ability on a Space Marine army's unit. */
export function hasCombatDoctrines(state: Dict, u: Dict): boolean {
  return hasAbility(u, 'Combat Doctrines') && isSmArmy(state, gint(u?.owner, 0));
}

/**
 * SWCommon.active_doctrines: the unit's own doctrine (flags.sw11e_doctrine)
 * else the army's (factions[p].sw11e_doctrine), plus flags.sw11e_doctrine_extra.
 */
export function activeDoctrines(state: Dict, u: Dict): string[] {
  const out: string[] = [];
  if (!isDict(u) || Object.keys(u).length === 0 || !hasCombatDoctrines(state, u)) return out;
  const flags = dictOr(u.flags);
  const own = gstr(flags.sw11e_doctrine ?? '');
  if (own !== '') out.push(own);
  else {
    const fac = factionOf(state, gint(u.owner, 0));
    const army = isDict(fac) ? gstr(fac.sw11e_doctrine ?? '') : '';
    if (army !== '') out.push(army);
  }
  const extra = flags.sw11e_doctrine_extra;
  for (const d of Array.isArray(extra) ? extra : []) if (!out.includes(gstr(d))) out.push(gstr(d));
  return out;
}

export function doctrineActive(state: Dict, u: Dict, doctrine: string): boolean {
  return activeDoctrines(state, u).includes(doctrine.toLowerCase());
}

export function doctrineActiveId(state: Dict, unitId: string, doctrine: string): boolean {
  return doctrineActive(state, unit(state, unitId), doctrine);
}

// ---------------------------------------------------------------------------
// WP-S3 group helpers (SWCommon.gd:529-602)
// ---------------------------------------------------------------------------

export function groupHasAnyKeyword(state: Dict, unitId: string, keywords: readonly string[]): boolean {
  for (const kw of keywords) if (groupHasKeyword(state, unitId, kw)) return true;
  return false;
}

export function groupIsMonsterOrVehicle(state: Dict, unitId: string): boolean {
  return groupHasAnyKeyword(state, unitId, ['MONSTER', 'VEHICLE']);
}

/** SWCommon.group_has_melee_weapons (RulesEngine.get_unit_melee_weapons on each component). */
export function groupHasMeleeWeapons(env: HookEnv, state: Dict, unitId: string): boolean {
  const l = loadoutOf(env);
  for (const gid of attachedGroupIds(state, unitId)) if (Object.keys(getUnitMeleeWeapons(gid, state, l)).length > 0) return true;
  return false;
}

/** SWCommon.group_has_ranged_weapons (a weapon id not ending in "_melee"). */
export function groupHasRangedWeapons(env: HookEnv, state: Dict, unitId: string): boolean {
  const l = loadoutOf(env);
  for (const gid of attachedGroupIds(state, unitId)) {
    const w = getUnitWeapons(gid, state, l);
    for (const mid of Object.keys(w)) for (const wid of w[mid]) if (!gstr(wid).endsWith('_melee')) return true;
  }
  return false;
}

export function groupPoints(state: Dict, unitId: string): number {
  let pts = 0;
  for (const gid of attachedGroupIds(state, unitId)) pts += gint(dictOr(unit(state, gid).meta).points, 0);
  return pts;
}

/** SWCommon.group_edge_distance_inches: closest distance from any alive base of the (Attached) unit to a battlefield edge. */
export function groupEdgeDistanceInches(state: Dict, unitId: string): number {
  const size = dictOr(dictOr(state?.board).size);
  const wIn = Number(size.width ?? 44.0);
  const hIn = Number(size.height ?? 60.0);
  let best = Infinity;
  for (const gid of attachedGroupIds(state, unitId)) {
    for (const m of unit(state, gid).models ?? []) {
      if (!gbool(m.alive ?? true) || m.position === null || m.position === undefined) continue;
      const p = pos(m);
      const px = p.x / PX_PER_INCH;
      const py = p.y / PX_PER_INCH;
      const r = baseExtentPx(makeShape(m as GeomModel)) / PX_PER_INCH;
      const d = Math.min(Math.min(px - r, wIn - px - r), Math.min(py - r, hIn - py - r));
      best = Math.min(best, Math.max(d, 0.0));
    }
  }
  return best;
}

/** SWCommon.group_in: unitId (or another component of its Attached unit) is in ids. */
export function groupIn(state: Dict, unitId: string, ids: unknown): boolean {
  if (!Array.isArray(ids)) return false;
  for (const gid of attachedGroupIds(state, unitId)) if (ids.includes(gid)) return true;
  return false;
}

// ---------------------------------------------------------------------------
// LIBRARIUS (SWCommon.gd:642-825)
// ---------------------------------------------------------------------------

export const LIBRARIUS_F_ROUND = 'sw11e_psy_round';
export const LIBRARIUS_F_USED = 'sw11e_psy_used';
export const LIBRARIUS_F_PHASE = 'sw11e_psy_phase';
export const LIBRARIUS_F_PHASE_NAMES = 'sw11e_psy_phase_names';

export const LIBRARIUS_PSYKER_LEVELS: { readonly [k: string]: number } = { librarian: 1, 'chief librarian': 3, 'high rune priest': 3 };
export const LIBRARIUS_PSYCHIC_LEVELS: { readonly [k: string]: number } = {
  'might of heroes': 1,
  'thunderous force': 1,
  shrouding: 1,
  'soul sight': 1,
  prescience: 2,
  'telepathic assault': 1,
  'veil of time': 1,
  'force dome': 1,
  'murderous hurricane': 1,
  'storm caller': 1,
  "tempest's wrath": 1,
};

/** SWCommon._librarius_level_in_name: "(?i)<word>\s+level\s+(\d+)". */
function levelInName(n: string, word: string): number {
  const m = new RegExp(`${word}\\s+level\\s+(\\d+)`, 'i').exec(n);
  return m ? parseInt(m[1], 10) : 0;
}

/** SWCommon.librarius_power_key: lower case, straight apostrophes, "(…)" and underscores folded. */
export function librariusPowerKey(powerName: string): string {
  let k = normName(powerName.replaceAll('_', ' '));
  const p = k.indexOf('(');
  if (p > 0) k = k.slice(0, p).trim();
  return k;
}

export function librariusPsychicLevel(powerName: string): number {
  const lvl = levelInName(powerName, 'psychic');
  if (lvl > 0) return lvl;
  return LIBRARIUS_PSYCHIC_LEVELS[librariusPowerKey(powerName)] ?? 1;
}

function statedLevel(u: Dict): number {
  let level = 0;
  for (const a of dictOr(u?.meta).abilities ?? []) {
    const n = typeof a === 'string' ? a : isDict(a) ? gstr(a.name ?? '') : '';
    const inline = levelInName(n, 'psyker');
    if (inline > 0) {
      level = Math.max(level, inline);
      continue;
    }
    level = Math.max(level, LIBRARIUS_PSYKER_LEVELS[librariusPowerKey(n)] ?? 0);
  }
  return level;
}

/** SWCommon.librarius_psyker: an ADEPTUS ASTARTES PSYKER of a Space Marine army with Librarius or a stated psyker level. */
export function librariusPsyker(state: Dict, u: Dict): boolean {
  if (!isDict(u) || Object.keys(u).length === 0 || !hasKeyword(u, 'ADEPTUS ASTARTES') || !hasKeyword(u, 'PSYKER')) return false;
  if (!isSmArmy(state, gint(u.owner, 0))) return false;
  return hasAbility(u, 'Librarius') || statedLevel(u) > 0;
}

export function librariusPsykerLevel(state: Dict, u: Dict): number {
  if (!librariusPsyker(state, u)) return 0;
  return Math.max(1, statedLevel(u));
}

function librariusPhaseKey(state: Dict): string {
  return `${battleRound(state)}:${activePlayer(state)}:${currentPhase(state)}`;
}

export function librariusLevelsUsed(state: Dict, u: Dict): number {
  const flags = dictOr(u?.flags);
  if (gint(flags[LIBRARIUS_F_ROUND] ?? -1, -1) !== battleRound(state)) return 0;
  return gint(flags[LIBRARIUS_F_USED], 0);
}

export interface LibrariusCheck {
  ok: boolean;
  reason: string;
  level: number;
  used: number;
  cost: number;
}

/** SWCommon.librarius_can_use: {ok, reason, level, used, cost}; psychicLevel < 1 reads it from the name / table. */
export function librariusCanUse(state: Dict, unitId: string, powerName: string, psychicLevel = -1): LibrariusCheck {
  const u = unit(state, unitId);
  const cost = psychicLevel >= 1 ? psychicLevel : librariusPsychicLevel(powerName);
  if (!librariusPsyker(state, u)) {
    return { ok: false, reason: `${unitName(state, unitId)} is not an ADEPTUS ASTARTES PSYKER unit with a psyker level (Librarius)`, level: 0, used: 0, cost };
  }
  const level = librariusPsykerLevel(state, u);
  const used = librariusLevelsUsed(state, u);
  const key = librariusPowerKey(powerName);
  const flags = dictOr(u.flags);
  const names: string[] = [];
  if (gstr(flags[LIBRARIUS_F_PHASE] ?? '') === librariusPhaseKey(state)) for (const n of flags[LIBRARIUS_F_PHASE_NAMES] ?? []) names.push(librariusPowerKey(gstr(n)));
  if (names.includes(key)) return { ok: false, level, used, cost, reason: `${unitName(state, unitId)} has already used ${powerName} this phase` };
  if (used + cost > level) {
    return {
      ok: false,
      level,
      used,
      cost,
      reason: `Librarius: ${unitName(state, unitId)} (psyker level ${level}) has used ${used} psychic level${used === 1 ? '' : 's'} this battle round — ${powerName} (psychic level ${cost}) would exceed it`,
    };
  }
  return { ok: true, reason: '', level, used, cost };
}

/** SWCommon.librarius_use_diffs: record one use (budget + once per phase); diffs not applied. */
export function librariusUseDiffs(env: HookEnv | null, state: Dict, unitId: string, powerName: string, psychicLevel = -1): Change[] {
  const u = unit(state, unitId);
  if (Object.keys(u).length === 0) return [];
  const cost = psychicLevel >= 1 ? psychicLevel : librariusPsychicLevel(powerName);
  const used = librariusLevelsUsed(state, u) + cost;
  const flags = dictOr(u.flags);
  let names: string[] = [];
  if (gstr(flags[LIBRARIUS_F_PHASE] ?? '') === librariusPhaseKey(state)) names = [...(flags[LIBRARIUS_F_PHASE_NAMES] ?? [])];
  names.push(librariusPowerKey(powerName));
  logInfo(env, `[Librarius] ${unitId} used ${powerName} (psychic level ${cost}): ${used}/${librariusPsykerLevel(state, u)} psyker level spent this battle round`);
  return [
    { op: 'set', path: `units.${unitId}.flags.${LIBRARIUS_F_ROUND}`, value: battleRound(state) },
    { op: 'set', path: `units.${unitId}.flags.${LIBRARIUS_F_USED}`, value: used },
    { op: 'set', path: `units.${unitId}.flags.${LIBRARIUS_F_PHASE}`, value: librariusPhaseKey(state) },
    { op: 'set', path: `units.${unitId}.flags.${LIBRARIUS_F_PHASE_NAMES}`, value: names },
  ] as Change[];
}

// ---------------------------------------------------------------------------
// Strategic Acumen ledger (SWCommon.gd:827-842)
// ---------------------------------------------------------------------------

export const SM11E_LAST_ACUMEN = 'sm11e_last_strategic_acumen';

export function sm11eRecordStrategicAcumen(player: number, captainId: string, doctrine: string, phaseKey: string): Change {
  return { op: 'set', path: `players.${player}.${SM11E_LAST_ACUMEN}`, value: { captain: captainId, doctrine, phase_key: phaseKey } } as Change;
}

export function sm11eLastStrategicAcumen(state: Dict, player: number): Dict {
  const v = dictOr(dictOr(state?.players)[String(player)])[SM11E_LAST_ACUMEN];
  return isDict(v) ? v : {};
}
