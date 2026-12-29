// Engagement predicates (checklist 2.2; the real EngagementDeps implementation).
// Godot: RulesEngine.gd _check_units_in_engagement_range (:11225),
// check_units_in_engagement_range (:17705), _is_target_within_engagement_range
// (:7471), _is_target_in_friendly_engagement (:11250),
// _get_effective_engagement_range_rules (:12467), is_unit_engaged /
// is_unit_unengaged / is_attached_unit_engaged (:18477-18509),
// is_target_within_range_inches (:10134); Measurement.is_in_engagement_range_shape_aware.
//
// 11th edition only: GameConstants.engagement_range_inches() = 2", the
// barricade range is also 2", so the barricade scan cannot change a verdict at
// 11e. It is ported (effectiveEngagementRangePx) and the hot path skips it only
// because both ranges are equal (ER_SCAN_NEEDED).
//
// Performance (.llm/ai-speed-baseline.md: ~3.85M model-pair ER checks per AI
// game): checkUnitsInEngagementRange is a pure function of the two unit dicts
// and the board's terrain, so a per-state cache can wrap it (see
// createEngagementCache). Each pair is pre-filtered with an exact-safe bound:
// Godot's edge distance is between two base-boundary points, so it is at least
// centre distance - both circumscribed radii (+1 px float slack); pairs farther
// than that can never be in range and skip the iterative edge search.

import { isTrackedState, stateEpoch } from '../core/epoch.ts';
import { dist, vec, isZero } from '../compat/f32.ts';
import type { V } from '../compat/f32.ts';
import { segmentIntersectsSegmentPx } from '../geometry/godot2d.ts';
import { baseExtentPx, pxToInches } from '../geometry/bases.ts';
import type { PxModel } from '../geometry/bases.ts';
import { modelDistancePxPrepared, BARRICADE_ENGAGEMENT_RANGE_INCHES, ENGAGEMENT_RANGE_VERTICAL_INCHES, engagementRangeInches } from '../geometry/measure.ts';
import { godotDefectOn } from '../engine/defects.ts';
import { attachedUnitComponentIds, attachedUnitTargetId } from './attached.ts';
import { pxModelFromState } from './state-geometry.ts';
import { modelPosPx, boardTerrain } from './targeting-geometry.ts';
import { get, truthy, vInt } from '../effects/variant.ts';
import type { Dict } from '../effects/variant.ts';
import { str } from '../compat/format.ts';

export type RulesLog = (line: string) => void;

/** GameConstants.engagement_range_inches() at edition 11. */
export const ER_INCHES = engagementRangeInches(11);
/** True only if a barricade could change the engagement range (never at 11e: 2" == 2"). */
export const ER_SCAN_NEEDED = BARRICADE_ENGAGEMENT_RANGE_INCHES !== ER_INCHES;

function polyPx(poly: unknown): V[] {
  if (!Array.isArray(poly)) return [];
  return poly.map((p) => vec(Number(get(p, 'x', 0)), Number(get(p, 'y', 0))));
}

/**
 * RulesEngine._get_effective_engagement_range_rules: 2" (barricade) when the
 * centre line crosses a barricade polygon edge, else the edition range. An
 * empty terrain list falls back to TerrainManager.get_engagement_range_for_positions,
 * which at 11e also answers 2" (both branches: 2.0).
 */
export function effectiveEngagementRangePx(pos1: V, pos2: V, board: Dict, log?: RulesLog): number {
  const terrain = boardTerrain(board);
  if (terrain.length === 0) return ER_INCHES; // TerrainManager fallback: barricade 2.0 / default 2.0 at 11e
  for (const t of terrain) {
    if (str(get(t, 'type', '')) !== 'barricade') continue;
    const poly = polyPx(get(t, 'polygon', []));
    if (poly.length === 0) continue;
    for (let i = 0; i < poly.length; i++) {
      if (segmentIntersectsSegmentPx(pos1, pos2, poly[i], poly[(i + 1) % poly.length]) !== null) {
        log?.(`[RulesEngine] T3-9: Barricade '${str(get(t, 'id', 'unknown'))}' between models — engagement range is 2"`);
        return BARRICADE_ENGAGEMENT_RANGE_INCHES;
      }
    }
  }
  return ER_INCHES;
}

interface ErModel {
  pm: PxModel;
  ext: number;
  elev: number;
}

function erModels(unit: Dict): ErModel[] {
  const out: ErModel[] = [];
  for (const m of get(unit, 'models', []) as Dict[]) {
    if (!truthy(get(m, 'alive', true))) continue;
    if (isZero(modelPosPx(m))) continue;
    out.push(erModelOf(m));
  }
  return out;
}

/** A unit's ER models and the box holding every base (position +/- circumscribed radius), in double. */
interface ErSet { ms: ErModel[]; minX: number; maxX: number; minY: number; maxY: number }
/**
 * Perf (not in Godot): a unit's ErSet kept per TRACKED board and its epoch (core/epoch.ts), keyed on
 * the unit dict (only the board's own units[id] dict), and handed out shared (ErSets never leave this module and are never written).
 * It is read and filled only where isTrackedState(board) holds: outside the pipeline, or inside a
 * declared read-only region (withEpochCaches), where every write bumps the epoch and the epoch
 * audit checks that nothing else changes the state. Elsewhere every call builds it afresh.
 */
const erSetMemo = new WeakMap<object, { epoch: number; byUnit: WeakMap<object, ErSet> }>();
function erSetOn(board: Dict, unit: Dict): ErSet {
  if (unit === null || typeof unit !== 'object' || !isTrackedState(board)) return erSet(unit);
  // Only the board's own unit dicts (writes to a scratch or copied unit would not move the epoch).
  const units = get(board, 'units', null);
  if (units === null || typeof units !== 'object' || units[String(unit.id ?? '')] !== unit) return erSet(unit);
  const epoch = stateEpoch(board);
  let m = erSetMemo.get(board);
  if (m === undefined || m.epoch !== epoch) {
    m = { epoch, byUnit: new WeakMap() };
    erSetMemo.set(board, m);
  }
  let e = m.byUnit.get(unit);
  if (e === undefined) m.byUnit.set(unit, (e = erSet(unit)));
  return e;
}

function erSet(unit: Dict): ErSet {
  const ms = erModels(unit);
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const m of ms) {
    minX = Math.min(minX, m.pm.pos.x - m.ext);
    maxX = Math.max(maxX, m.pm.pos.x + m.ext);
    minY = Math.min(minY, m.pm.pos.y - m.ext);
    maxY = Math.max(maxY, m.pm.pos.y + m.ext);
  }
  return { ms, minX, maxX, minY, maxY };
}

/**
 * Perf (not in Godot): a model's prepared ErModel, kept per model dict and re-made whenever any
 * field it is built from differs (position x / y, rotation, base type / size / dimensions,
 * elevation; compared with Object.is). ErModels never leave this module and are never written.
 */
interface ErModelMemo {
  pNull: boolean; px: unknown; py: unknown; hasRot: boolean; rot: unknown;
  bt: unknown; bmm: unknown; dNull: boolean; dl: unknown; dw: unknown; elev: unknown; em: ErModel;
}
const erModelMemo = new WeakMap<object, ErModelMemo>();
function erModelOf(m: Dict): ErModel {
  const p = Object.hasOwn(m, 'position') ? m.position : null;
  const pNull = p === null || p === undefined;
  const d = m.base_dimensions;
  const dNull = d === null || d === undefined;
  const hasRot = Object.hasOwn(m, 'rotation');
  const elev = get(m, 'elevation', 0.0);
  const h = erModelMemo.get(m);
  if (
    h !== undefined && h.pNull === pNull && Object.is(h.px, p?.x) && Object.is(h.py, p?.y) && h.hasRot === hasRot
    && Object.is(h.rot, m.rotation) && Object.is(h.bt, m.base_type) && Object.is(h.bmm, m.base_mm) && h.dNull === dNull
    && Object.is(h.dl, d?.length) && Object.is(h.dw, d?.width) && Object.is(h.elev, elev)
  ) return h.em;
  const pm = pxModelFromState(m);
  const em = { pm, ext: baseExtentPx(pm.shape), elev: Number(elev) };
  erModelMemo.set(m, { pNull, px: p?.x, py: p?.y, hasRot, rot: m.rotation, bt: m.base_type, bmm: m.base_mm, dNull, dl: d?.length, dw: d?.width, elev, em });
  return em;
}

/** Measurement.is_in_engagement_range_shape_aware on prepared models (er in inches). */
function pairInEr(a: ErModel, b: ErModel, erIn: number): boolean {
  if (modelDistancePxPrepared(a.pm, b.pm) > erIn * 40) return false;
  return Math.abs(a.elev - b.elev) <= ENGAGEMENT_RANGE_VERTICAL_INCHES;
}

/**
 * RulesEngine._check_units_in_engagement_range / check_units_in_engagement_range:
 * any alive, positioned model of unit1 within (barricade-aware) engagement
 * range of any alive, positioned model of unit2. Models at (0, 0) are skipped
 * (Godot's "invalid position"). Pure in (unit1, unit2, board terrain).
 */
export function checkUnitsInEngagementRange(unit1: Dict, unit2: Dict, board: Dict, log?: RulesLog): boolean {
  if (!attachedApart(board)) {
    const mine = attachedGroupOf(unit1, board);
    const theirs = attachedGroupOf(unit2, board);
    if (mine.length > 1 || theirs.length > 1) return mine.some((a) => theirs.some((b) => unitPairInRange(a, b, board, log)));
  }
  return unitPairInRange(unit1, unit2, board, log);
}

/**
 * GODOT DEFECT ATTACHED-ENGAGED: Godot measures engagement for a bodyguard unit and its attached characters one by one,
 * so a unit whose leader is engaged can move away, be shot at and charge as if it were not. 19.01: "An attached unit is
 * a single unit for all rules purposes", so with the fix any model of the Attached unit engages all of it.
 */
export function attachedApart(board: Dict): boolean {
  return godotDefectOn(board, 'ATTACHED-ENGAGED');
}

/** The units making up `unit`'s Attached unit on this board; `unit` itself as given (it may be a moved copy). */
export function attachedGroupOf(unit: Dict, board: Dict): Dict[] {
  const id = String(get(unit, 'id', ''));
  const units = unitsOf(board);
  if (id === '' || !Object.hasOwn(units, id)) return [unit];
  const ids = attachedUnitComponentIds(attachedUnitTargetId(id, board), board).map(String);
  if (ids.length < 2 || !ids.includes(id)) return [unit];
  return ids.map((c) => (c === id ? unit : (get(units, c, {}) as Dict)));
}

function unitPairInRange(unit1: Dict, unit2: Dict, board: Dict, log?: RulesLog): boolean {
  const as = erSetOn(board, unit1).ms;
  if (as.length === 0) return false;
  const bs = erSetOn(board, unit2).ms;
  if (bs.length === 0) return false;
  return erModelsInRange(as, bs, board, log);
}

/** checkUnitsInEngagementRange's pair loop on prepared models (both lists non-empty). */
function erModelsInRange(as: ErModel[], bs: ErModel[], board: Dict, log?: RulesLog): boolean {
  const maxErPx = MAX_ER_PX;
  for (const a of as) {
    for (const b of bs) {
      // exact-safe bound (see header): cannot be within any engagement range
      if (dist(a.pm.pos, b.pm.pos) - a.ext - b.ext > maxErPx + 1) continue;
      const er = ER_SCAN_NEEDED ? effectiveEngagementRangePx(a.pm.pos, b.pm.pos, board, log) : ER_INCHES;
      if (pairInEr(a, b, er)) return true;
    }
  }
  return false;
}

const MAX_ER_PX = Math.max(ER_INCHES, BARRICADE_ENGAGEMENT_RANGE_INCHES) * 40;

/** Box within +/-1e6 px: there the float32 rounding of a pair distance stays far below 1 px. */
const boardSized = (e: ErSet): boolean => Math.abs(e.minX) <= 1e6 && Math.abs(e.maxX) <= 1e6 && Math.abs(e.minY) <= 1e6 && Math.abs(e.maxY) <= 1e6;

/**
 * checkUnitsInEngagementRange for two prepared sets (perf, not in Godot). When the sets' boxes are
 * farther apart on an axis than the largest ER + 1 px (+ 1 px for the float32 rounding of the
 * per-pair distance), every pair fails the per-pair bound above, so the pair loop is skipped.
 */
function erSetsInRange(a: ErSet, b: ErSet, board: Dict): boolean {
  if (a.ms.length === 0 || b.ms.length === 0) return false;
  const reach = MAX_ER_PX + 2;
  if (boardSized(a) && boardSized(b) && (b.minX - a.maxX > reach || a.minX - b.maxX > reach || b.minY - a.maxY > reach || a.minY - b.maxY > reach)) return false;
  return erModelsInRange(a.ms, b.ms, board);
}

/** The same predicate with Godot's statement order and no pre-filter (reference for tests and benchmarks). */
export function checkUnitsInEngagementRangeReference(unit1: Dict, unit2: Dict, board: Dict): boolean {
  for (const m1 of get(unit1, 'models', []) as Dict[]) {
    if (!truthy(get(m1, 'alive', true))) continue;
    const p1 = modelPosPx(m1);
    if (isZero(p1)) continue;
    for (const m2 of get(unit2, 'models', []) as Dict[]) {
      if (!truthy(get(m2, 'alive', true))) continue;
      const p2 = modelPosPx(m2);
      if (isZero(p2)) continue;
      const er = effectiveEngagementRangePx(p1, p2, board);
      const a = pxModelFromState(m1);
      const b = pxModelFromState(m2);
      if (modelDistancePxPrepared(a, b) > er * 40) continue;
      if (Math.abs(Number(get(m1, 'elevation', 0.0)) - Number(get(m2, 'elevation', 0.0))) <= ENGAGEMENT_RANGE_VERTICAL_INCHES) return true;
    }
  }
  return false;
}

function unitsOf(board: Dict): Dict {
  return get(board, 'units', {}) as Dict;
}

function isEmptyDict(d: unknown): boolean {
  return d === null || typeof d !== 'object' || Object.keys(d as Dict).length === 0;
}

/** RulesEngine._is_target_within_engagement_range(actor_unit_id, target_unit_id, board). */
export function isTargetWithinEngagementRange(actorUnitId: string, targetUnitId: string, board: Dict): boolean {
  const units = unitsOf(board);
  const a = get(units, actorUnitId, {}) as Dict;
  const t = get(units, targetUnitId, {}) as Dict;
  if (isEmptyDict(a) || isEmptyDict(t)) return false;
  return checkUnitsInEngagementRange(a, t, board);
}

function hasAlive(unit: Dict): boolean {
  for (const m of get(unit, 'models', []) as Dict[]) if (truthy(get(m, 'alive', true))) return true;
  return false;
}

/**
 * RulesEngine._is_target_in_friendly_engagement: is the target within
 * engagement range of any living unit of `actorOwner` other than the actor?
 */
export function isTargetInFriendlyEngagement(targetUnitId: string, actorUnitId: string, actorOwner: unknown, units: Dict, board: Dict): boolean {
  const target = get(units, targetUnitId, {}) as Dict;
  if (isEmptyDict(target)) return false;
  if (!attachedApart(board)) {
    // the fix of ATTACHED-ENGAGED: the target and every other friendly unit with its attached characters
    const own = attachedGroupOf(get(units, actorUnitId, {}) as Dict, board);
    return Object.values(units as { [id: string]: Dict }).some((u) => get(u, 'owner', 0) === actorOwner && !own.includes(u) && hasAlive(u) && checkUnitsInEngagementRange(u, target, board));
  }
  let targetSet: ErSet | null = null;
  for (const uid of Object.keys(units)) {
    const u = units[uid] as Dict;
    if (get(u, 'owner', 0) !== actorOwner) continue;
    if (uid === actorUnitId) continue;
    if (!hasAlive(u)) continue;
    targetSet ??= erSetOn(board, target); // the target's prepared models once, not per friendly unit
    if (erSetsInRange(erSetOn(board, u), targetSet, board)) return true;
  }
  return false;
}

/** RulesEngine.is_unit_engaged (ISS-039): any model within engagement range of an enemy model. */
export function isUnitEngaged(unitId: string, board: Dict): boolean {
  if (attachedApart(board)) return isPartEngaged(unitId, board);
  // the fix of ATTACHED-ENGAGED (above)
  const ids = attachedUnitComponentIds(attachedUnitTargetId(unitId, board), board).map(String);
  return ids.includes(unitId) ? ids.some((c) => isPartEngaged(c, board)) : isPartEngaged(unitId, board);
}

function isPartEngaged(unitId: string, board: Dict): boolean {
  const units = unitsOf(board);
  const unit = get(units, unitId, {}) as Dict;
  if (isEmptyDict(unit)) return false;
  const owner = vInt(get(unit, 'owner', 0));
  const mine = erSetOn(board, unit); // the unit's prepared models once, not per enemy unit
  if (mine.ms.length === 0) return false;
  for (const otherId of Object.keys(units)) {
    if (otherId === unitId) continue;
    const other = units[otherId] as Dict;
    if (vInt(get(other, 'owner', 0)) === owner) continue;
    if (erSetsInRange(mine, erSetOn(board, other), board)) return true;
  }
  return false;
}

export function isUnitUnengaged(unitId: string, board: Dict): boolean {
  return !isUnitEngaged(unitId, board);
}

/** RulesEngine.is_attached_unit_engaged (19.01): any component of the Attached unit engaged. */
export function isAttachedUnitEngaged(unitId: string, board: Dict): boolean {
  const head = attachedUnitTargetId(unitId, board);
  for (const cid of attachedUnitComponentIds(head, board)) {
    if (isUnitEngaged(str(cid), board)) return true;
  }
  return false;
}

/**
 * RulesEngine.is_target_within_range_inches: any alive model with a position
 * (null check only: (0, 0) counts) within `inches` edge-to-edge of the target.
 */
export function isTargetWithinRangeInches(actorUnit: Dict, targetUnit: Dict, inches: number): boolean {
  for (const am of get(actorUnit, 'models', []) as Dict[]) {
    if (!truthy(get(am, 'alive', true))) continue;
    if (get(am, 'position', null) === null) continue;
    const a = pxModelFromState(am);
    for (const tm of get(targetUnit, 'models', []) as Dict[]) {
      if (!truthy(get(tm, 'alive', true))) continue;
      if (get(tm, 'position', null) === null) continue;
      if (pxToInches(modelDistancePxPrepared(a, pxModelFromState(tm))) <= inches) return true;
    }
  }
  return false;
}

/**
 * A per-state engagement cache: wraps checkUnitsInEngagementRange keyed on the
 * two unit dicts' identity. Valid only while the board is not mutated in place
 * (one immutable state / snapshot). Not used by the ported rules yet; the AI
 * port can hold one per search node.
 */
export function createEngagementCache(): (unit1: Dict, unit2: Dict, board: Dict) => boolean {
  const memo = new WeakMap<Dict, WeakMap<Dict, boolean>>();
  return (unit1, unit2, board) => {
    let inner = memo.get(unit1);
    if (inner === undefined) {
      inner = new WeakMap();
      memo.set(unit1, inner);
    }
    const hit = inner.get(unit2);
    if (hit !== undefined) return hit;
    const v = checkUnitsInEngagementRange(unit1, unit2, board);
    inner.set(unit2, v);
    return v;
  };
}

