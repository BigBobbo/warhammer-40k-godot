// Charge rules (11e 11.02-11.04; checklist 2.7): RulesEngine.gd:12045-12921 —
// eligible_to_charge, charge_targets_within_12, charge_target_ineligibility_reason,
// validate_charge_paths and its validators (engagement range, direction,
// coherency, the 11.04 close-distance obligation), charge_unit_models, the
// 12" range / distance helpers. The 2D6 roll and target selection after it are
// the charge move type (movetypes/charge-move.ts, ChargeMove11e.gd).
//
// Engagement range: _get_effective_engagement_range_rules returns 2" through a
// barricade and the edition default otherwise; at 11e both are 2", so the
// barricade lookup (TerrainManager.get_engagement_range_for_positions, the
// state has no top-level `terrain_features`) cannot change a verdict and is not
// repeated here.
//
// Terrain: _calculate_charge_terrain_penalty_rules finds no top-level
// `board.terrain_features` in a game state and delegates every segment to
// TerrainManager.calculate_charge_terrain_penalty over TerrainManager's
// features — the live state's `board.terrain_features` (src/geometry
// chargeTerrainPenalty). Measurement.model_overlaps_any_wall likewise reads
// TerrainManager (env.state).
//
// Path points: [x, y] arrays or {x, y} dicts (px). GODOT DEFECT R2
// (.llm/godot-defects-copied.md): Measurement.distance_polyline_px sums only
// Vector2 points, so validate_charge_paths' distance check measures 0" for a
// path of arrays (every network / AI / replay payload). Here an {x, y} dict
// stands for a Vector2 and an [x, y] array for an Array, copied as-is in the
// Godot-faithful profile; the fixed profile measures both (chargePathInches).
// The live Charge phase validator (ChargePhase._validate_charge_movement_constraints,
// item 2.14) lives here too, below validateChargePaths: it resolves composite
// path keys ("<char_unit>:<model>" for attached characters), checks overlaps,
// wall endpoints and the 13.06 solid-terrain sweep, and shares
// validate_base_to_base_possible_rules with RulesEngine. Its distance check
// calls the same Measurement.distance_polyline_inches, so GODOT DEFECT R2
// applies to it as well (AI / network payloads are [x, y] arrays: 0").

import { truthy } from '../core/queries.ts';
import { gdFormat, str } from '../compat/format.ts';
import { add, dist, length, mulS, normalized, sub, vec } from '../compat/f32.ts';
import type { V } from '../compat/f32.ts';
import { hasEffectAdvanceAndCharge, hasEffectFallBackAndCharge } from '../effects/query.ts';
import { chargeTerrainPenalty } from '../geometry/terrain.ts';
import { shapesOverlapPx } from '../geometry/bases.ts';
import { pxToPoint } from '../phases/setup/placement.ts';
// Perf (not in Godot): the state's converted terrain reused while it cannot have changed (rules/wall-overlap.ts).
import { modelOverlapsAnyWallMemo, terrainFeaturesMemo } from './wall-overlap.ts';
import { checkUnitCoherency, oneGroup } from './coherency.ts';
import { canMoveThrough11e } from '../geometry/terrain.ts';
import { geomModel, modelsOverlapPx } from '../phases/setup/placement.ts';
import { unitSkipsCollision } from '../phases/setup/queries.ts';
import { attachedCharacterIds } from './attached.ts';
import { attachedApart, attachedGroupOf } from './engagement.ts';
import { pxModelFromState } from './state-geometry.ts';
import { modelDistancePxPrepared } from '../geometry/measure.ts';
import type { PxModel, Shape } from '../geometry/bases.ts';
import { UnitStatus } from '../state/schema.ts';
import { alive, distIn, get, groupIds, inEngagementRange, isEmpty, keywordsOf, modelsOf, unitsOf, verticalIn, ENGAGEMENT_RANGE_INCHES, PX_PER_INCH } from './movetypes/common.ts';
import type { Dict, MoveEnv } from './movetypes/common.ts';
import { godotDefect } from '../engine/defects.ts';
import { cannotBeMoved } from './immobile.ts';

/** RulesEngine CHARGE_RANGE_INCHES */
export const CHARGE_RANGE_INCHES = 12.0;

const unitAt = (board: Dict, id: string): Dict => (get(unitsOf(board), id, {}) ?? {}) as Dict;
/** `unit.get("owner", 0)` compared as Variants (ints in every state). */
const ownerRaw = (u: Dict): unknown => get(u, 'owner', 0);

/** RulesEngine._get_model_position_rules: Vector2 / {x, y} -> float32 vector; null / other -> ZERO. */
function posOf(m: Dict): V {
  const p = get(m, 'position', null);
  if (p === null || typeof p !== 'object') return vec(0, 0);
  return vec(Number(get(p, 'x', 0)), Number(get(p, 'y', 0)));
}

/** A path point: Vector2 ({x, y}) or Array ([x, y]); `point[i]` indexing works on both. */
export type PathPoint = number[] | { x: number; y: number };

const ptX = (p: PathPoint): number => (Array.isArray(p) ? Number(p[0]) : Number(p.x));
const ptY = (p: PathPoint): number => (Array.isArray(p) ? Number(p[1]) : Number(p.y));
/** `Vector2(path[i][0], path[i][1])` */
const ptVec = (p: PathPoint): V => vec(ptX(p), ptY(p));
const isVector2 = (p: unknown): p is { x: number; y: number } => p !== null && typeof p === 'object' && !Array.isArray(p);

/** Measurement.distance_polyline_inches: sums consecutive Vector2 pairs only (R2). */
export function polylineInchesGodot(points: readonly PathPoint[]): number {
  if (points.length < 2) return 0.0;
  let total = 0.0;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1];
    const b = points[i];
    if (isVector2(a) && isVector2(b)) total += dist(vec(a.x, a.y), vec(b.x, b.y));
  }
  return total / PX_PER_INCH;
}

/**
 * The charge path's length for the distance gate. GODOT DEFECT R2: faithful = Measurement.distance_polyline_inches
 * (only Vector2 / {x, y} points are summed: an [x, y] array path measures 0", so AI / network / replay moves are never
 * held to the roll); fixed = every point, {x, y} or [x, y], is summed (11.02 / 11.04: the 2D6 roll is the maximum).
 */
export function chargePathInches(env: Pick<MoveEnv, 'ctx'>, path: readonly PathPoint[]): number {
  if (godotDefect(env.ctx, 'R2')) return polylineInchesGodot(path);
  if (path.length < 2) return 0.0;
  let total = 0.0;
  for (let i = 1; i < path.length; i++) total += dist(ptVec(path[i - 1]), ptVec(path[i]));
  return total / PX_PER_INCH;
}

/** RulesEngine._get_model_in_unit_rules: the model with `id == model_id`, else {}. */
export function modelInUnit(unit: Dict, modelId: string): Dict {
  for (const m of modelsOf(unit)) if (get(m, 'id', '') === modelId) return m;
  return {};
}

// ── Exact pruning for the all-pairs base-to-base loops (perf, SIM tree 6) ──
// Measurement.model_to_model_distance_px (modelDistancePxPrepared) returns the distance between two
// points closestEdgePointPx put on the bases' outlines, and every such point lies within the base's
// circumradius of its centre (circle: radius; oval: max(a, b); rectangle: half its diagonal). So
// |centre_a - centre_b| - r_a - r_b is a lower bound on the measured distance: a pair whose bound is
// already past what the loop needs (the running minimum, the 2" engagement range) cannot change the
// answer and is not measured. PRUNE_MARGIN_PX keeps the f32 rounding of the measured distance out of
// the comparison, so every result is bit-identical to measuring all pairs.
const PRUNE_MARGIN_PX = 0.05;

/** A state model's px geometry, prepared once per loop, with its base's circumradius. */
export interface BoundedPx {
  px: PxModel;
  r: number;
}

function circumradiusPx(s: Shape): number {
  switch (s.type) {
    case 'circular':
      return s.radius;
    case 'oval':
      return Math.max(s.a, s.b);
    default:
      return Math.hypot(s.length / 2, s.width / 2);
  }
}

export function boundedPx(m: Dict): BoundedPx {
  const px = pxModelFromState(m);
  return { px, r: circumradiusPx(px.shape) };
}

/** True when modelDistancePxPrepared(a.px, b.px) is certainly greater than `thresholdPx` (no measuring). */
export function surelyFartherPx(a: BoundedPx, b: BoundedPx, thresholdPx: number): boolean {
  return Math.hypot(a.px.pos.x - b.px.pos.x, a.px.pos.y - b.px.pos.y) - a.r - b.r > thresholdPx + PRUNE_MARGIN_PX;
}

/**
 * Measurement.is_in_engagement_range_shape_aware(model, em, 2") with prepared models: the same test as
 * inEngagementRange (edge distance <= er, then vertical <= 5"), with the exact far-pair skip.
 */
export function inEngagementRangeBounded(model: Dict, a: BoundedPx, em: Dict, b: BoundedPx, erIn = ENGAGEMENT_RANGE_INCHES): boolean {
  const erPx = erIn * PX_PER_INCH;
  if (surelyFartherPx(a, b, erPx)) return false;
  if (modelDistancePxPrepared(a.px, b.px) > erPx) return false;
  return verticalIn(model, em) <= 5.0;
}

/** RulesEngine._is_unit_in_engagement_range_charge: any alive model within 2" of an alive enemy model (null positions measure at (0,0)). */
export function unitInEngagementRangeForCharge(unit: Dict, board: Dict): boolean {
  // GODOT DEFECT ATTACHED-ENGAGED (rules/engagement.ts): fixed, the whole Attached unit counts (19.01)
  if (attachedApart(board)) return partInEngagementRangeForCharge(unit, board);
  return attachedGroupOf(unit, board).some((u) => partInEngagementRangeForCharge(u, board));
}

function partInEngagementRangeForCharge(unit: Dict, board: Dict): boolean {
  const owner = ownerRaw(unit);
  const all = unitsOf(board);
  const enemies: Array<[Dict, BoundedPx]> = [];
  for (const enemyId of Object.keys(all)) {
    const enemy = all[enemyId];
    if (ownerRaw(enemy) === owner) continue;
    for (const em of modelsOf(enemy)) if (alive(em)) enemies.push([em, boundedPx(em)]);
  }
  for (const model of modelsOf(unit)) {
    if (!alive(model)) continue;
    const a = boundedPx(model);
    for (const [em, b] of enemies) if (inEngagementRangeBounded(model, a, em, b)) return true;
  }
  return false;
}

/** RulesEngine.eligible_to_charge (the ChargeController's list; the 11e declaration uses movetypes ChargeMove.eligible). */
export function eligibleToCharge(env: MoveEnv, unitId: string, board: Dict): boolean {
  const unit = unitAt(board, unitId);
  if (isEmpty(unit)) return false;
  const status = get(unit, 'status', 0);
  if (!(status === UnitStatus.DEPLOYED || status === UnitStatus.MOVED || status === UnitStatus.SHOT)) return false;
  const flags = get(unit, 'flags', {});
  if (truthy(get(flags, 'ork11e_grab_it_no_charge', false))) return false;
  // CustodesAbilities (MOBILE HUNTER) and SMAbilitiesC (PURGATION RUN): one `any` hook.
  if (env.ctx.codex.any('blocks_charge', env, unit)) return false;
  if (truthy(get(flags, 'cannot_charge', false))) {
    let canOverride = false;
    if (truthy(get(flags, 'advanced', false)) && hasEffectAdvanceAndCharge(unit, env)) canOverride = true;
    if (truthy(get(flags, 'fell_back', false)) && hasEffectFallBackAndCharge(unit, env)) canOverride = true;
    if (!canOverride) return false;
  }
  if (truthy(get(flags, 'advanced', false)) && !hasEffectAdvanceAndCharge(unit, env)) return false;
  if (truthy(get(flags, 'fell_back', false)) && !hasEffectFallBackAndCharge(unit, env)) return false;
  if (truthy(get(flags, 'charged_this_turn', false))) return false;
  if (keywordsOf(unit).includes('AIRCRAFT')) return false;
  if (cannotBeMoved(env.ctx, unit)) return false;
  if (unitInEngagementRangeForCharge(unit, board)) return false;
  for (const m of modelsOf(unit)) if (alive(m)) return true;
  return false;
}

/** RulesEngine.charge_unit_models (11e): every model of the Attached unit headed by unit_id. */
export function chargeUnitModels(unitId: string, board: Dict): Dict[] {
  const out: Dict[] = [];
  for (const gid of groupIds(unitId, board)) out.push(...modelsOf(unitAt(board, gid)));
  return out;
}

/** RulesEngine._charge_min_distance_to_target_rules (INF when nothing to measure). */
export function chargeMinDistanceToTarget(unitId: string, targetId: string, board: Dict): number {
  const target = unitAt(board, targetId);
  const tms: BoundedPx[] = [];
  for (const tm of modelsOf(target)) if (alive(tm)) tms.push(boundedPx(tm));
  const ums: BoundedPx[] = [];
  for (const model of chargeUnitModels(unitId, board)) if (alive(model)) ums.push(boundedPx(model));
  return chargeMinDistancePrepared(ums, tms);
}

/**
 * chargeMinDistanceToTarget over prepared lists: `ums` the charger group's alive models, `tms` the
 * target's alive models, both boundedPx (a caller enumerating many pairs prepares each list once).
 */
export function chargeMinDistancePrepared(ums: readonly BoundedPx[], tms: readonly BoundedPx[]): number {
  // distIn(model, tm) = modelDistancePxPrepared / PX_PER_INCH. The minimum is order-free, so the pair with
  // the smallest lower bound is measured first; then every pair surely past the running minimum is skipped.
  let best = -1;
  let bestLb = Infinity;
  for (let i = 0; i < ums.length; i++) {
    for (let j = 0; j < tms.length; j++) {
      const lb = Math.hypot(ums[i].px.pos.x - tms[j].px.pos.x, ums[i].px.pos.y - tms[j].px.pos.y) - ums[i].r - tms[j].r;
      if (lb < bestLb) {
        bestLb = lb;
        best = i * tms.length + j;
      }
    }
  }
  if (ums.length === 0 || tms.length === 0) return Infinity;
  if (best < 0) best = 0; // NaN bounds (no comparison held): measure from the first pair, as before
  const bi = Math.floor(best / tms.length);
  const bj = best % tms.length;
  let min = modelDistancePxPrepared(ums[bi].px, tms[bj].px) / PX_PER_INCH;
  for (let i = 0; i < ums.length; i++) {
    for (let j = 0; j < tms.length; j++) {
      if ((i === bi && j === bj) || surelyFartherPx(ums[i], tms[j], min * PX_PER_INCH)) continue;
      min = Math.min(min, modelDistancePxPrepared(ums[i].px, tms[j].px) / PX_PER_INCH);
    }
  }
  return min;
}

/** RulesEngine._is_target_within_charge_range_rules: the Attached unit within 12" (edge to edge) of the target. */
export function targetWithinChargeRange(unitId: string, targetId: string, board: Dict): boolean {
  const unit = unitAt(board, unitId);
  const target = unitAt(board, targetId);
  if (isEmpty(unit) || isEmpty(target)) return false;
  return chargeMinDistanceToTarget(unitId, targetId, board) <= CHARGE_RANGE_INCHES;
}

/** RulesEngine._get_min_distance_to_target_rules: the unit's own models only (shooting reads it too). */
export function minDistanceToTarget(unitId: string, targetId: string, board: Dict): number {
  const unit = unitAt(board, unitId);
  const target = unitAt(board, targetId);
  let min = Infinity;
  for (const model of modelsOf(unit)) {
    if (!alive(model)) continue;
    for (const tm of modelsOf(target)) {
      if (!alive(tm)) continue;
      min = Math.min(min, distIn(model, tm));
    }
  }
  return min;
}

const hasAliveModel = (u: Dict): boolean => modelsOf(u).some(alive);

export interface ChargeTargetInfo {
  name: unknown;
  distance: number;
}

/** RulesEngine.charge_targets_within_12: enemy units (board order) with an alive model within 12"; AIRCRAFT only for FLY chargers. */
export function chargeTargetsWithin12(unitId: string, board: Dict): { [targetId: string]: ChargeTargetInfo } {
  const eligible: { [targetId: string]: ChargeTargetInfo } = {};
  const units = unitsOf(board);
  const unit = unitAt(board, unitId);
  if (isEmpty(unit)) return eligible;
  const owner = ownerRaw(unit);
  const chargerFly = keywordsOf(unit).includes('FLY');
  for (const targetId of Object.keys(units)) {
    const t = units[targetId];
    if (ownerRaw(t) === owner) continue;
    if (!hasAliveModel(t)) continue;
    if (keywordsOf(t).includes('AIRCRAFT') && !chargerFly) continue;
    if (targetWithinChargeRange(unitId, targetId, board)) {
      eligible[targetId] = { name: get(get(t, 'meta', {}), 'name', targetId), distance: chargeMinDistanceToTarget(unitId, targetId, board) };
    }
  }
  return eligible;
}

/** RulesEngine.charge_target_ineligibility_reason: why `target` is not in chargeTargetsWithin12 ("" when it is). */
export function chargeTargetIneligibilityReason(unitId: string, targetUnitId: string, board: Dict): string {
  const unit = unitAt(board, unitId);
  const target = unitAt(board, targetUnitId);
  if (isEmpty(unit)) return 'No charging unit selected';
  if (isEmpty(target)) return 'Invalid charge target';
  const meta = get(target, 'meta', {});
  const name = str(get(meta, 'display_name', get(meta, 'name', targetUnitId)));
  if (ownerRaw(target) === ownerRaw(unit)) return 'Cannot charge a friendly unit';
  if (!hasAliveModel(target)) return `${name} is destroyed`;
  if (keywordsOf(target).includes('AIRCRAFT') && !keywordsOf(unit).includes('FLY')) return `${name} is an AIRCRAFT — only units with FLY can charge it`;
  if (!targetWithinChargeRange(unitId, targetUnitId, board)) {
    const d = chargeMinDistanceToTarget(unitId, targetUnitId, board);
    if (d === Infinity) return `${name} is not on the battlefield`;
    return gdFormat('%s is %.1f" away — charge targets must be within 12"', [name, d]);
  }
  return '';
}

export interface Validation {
  valid: boolean;
  errors: string[];
}

/** RulesEngine._calculate_charge_terrain_penalty_rules over TerrainManager's features (inches). */
export function chargePathTerrainPenalty(env: MoveEnv, path: readonly PathPoint[], hasFly: boolean, keywords: readonly unknown[]): number {
  // GODOT DEFECT TERRAIN-FLAT-COST: no flat cost for crossing terrain on the ground (13.06, 11.02); solid dense pieces are refused separately
  if (!godotDefect(env.ctx, 'TERRAIN-FLAT-COST')) return 0.0;
  const features = terrainFeaturesMemo(env.state as never);
  let total = 0.0;
  for (let i = 1; i < path.length; i++) {
    total += chargeTerrainPenalty(pxToPoint(ptVec(path[i - 1])), pxToPoint(ptVec(path[i])), hasFly, keywords.map(String), features, 11);
  }
  return total;
}

/** RulesEngine._validate_engagement_range_constraints_rules. */
export function validateEngagementRangeConstraints(unitId: string, paths: Dict, targetIds: readonly unknown[], board: Dict): Validation {
  const errors: string[] = [];
  const units = unitsOf(board);
  const unit = unitAt(board, unitId);
  const owner = ownerRaw(unit);
  const finalOf = (modelId: string): Dict | null => {
    const path = paths[modelId];
    if (!(Array.isArray(path) && path.length > 0)) return null;
    return { ...modelInUnit(unit, modelId), position: ptVec(path[path.length - 1]) };
  };
  for (const tid of targetIds) {
    const target = unitAt(board, tid as string);
    if (isEmpty(target)) continue;
    let inEr = false;
    for (const modelId of Object.keys(paths)) {
      const m = finalOf(modelId);
      if (m === null) continue;
      for (const tm of modelsOf(target)) {
        if (!alive(tm)) continue;
        if (inEngagementRange(m, tm, ENGAGEMENT_RANGE_INCHES)) {
          inEr = true;
          break;
        }
      }
      if (inEr) break;
    }
    if (!inEr) errors.push('Must end within engagement range of all targets: ' + str(get(get(target, 'meta', {}), 'name', tid)));
  }
  for (const enemyId of Object.keys(units)) {
    const enemy = units[enemyId];
    if (ownerRaw(enemy) === owner) continue;
    if (targetIds.includes(enemyId)) continue;
    for (const modelId of Object.keys(paths)) {
      const m = finalOf(modelId);
      if (m === null) continue;
      for (const em of modelsOf(enemy)) {
        if (!alive(em)) continue;
        if (inEngagementRange(m, em, ENGAGEMENT_RANGE_INCHES)) {
          errors.push('Cannot end within engagement range of non-target unit: ' + str(get(get(enemy, 'meta', {}), 'name', enemyId)));
          break;
        }
      }
    }
  }
  return { valid: errors.length === 0, errors };
}

/**
 * RulesEngine._validate_charge_direction_constraint_rules (T3-8): each moved
 * model must end closer (centre to centre) to at least one alive target model.
 * Models at (0, 0) and unknown ids are skipped.
 */
export function validateChargeDirectionConstraint(env: MoveEnv | null, unitId: string, paths: Dict, targetIds: readonly unknown[], board: Dict): Validation {
  const errors: string[] = [];
  const unit = unitAt(board, unitId);
  if (isEmpty(unit)) return { valid: true, errors: [] };
  for (const modelId of Object.keys(paths)) {
    const path = paths[modelId];
    if (!(Array.isArray(path) && path.length > 0)) continue;
    const model = modelInUnit(unit, modelId);
    if (isEmpty(model)) continue;
    const start = posOf(model);
    if (start.x === 0 && start.y === 0) continue;
    const fin = ptVec(path[path.length - 1]);
    let closer = false;
    for (const tid of targetIds) {
      const target = unitAt(board, tid as string);
      if (isEmpty(target)) continue;
      for (const tm of modelsOf(target)) {
        if (!alive(tm)) continue;
        const tp = posOf(tm);
        if (dist(fin, tp) < dist(start, tp)) {
          closer = true;
          break;
        }
      }
      if (closer) break;
    }
    if (!closer) {
      const err = `Model ${modelId} must end its charge move closer to at least one charge target`;
      errors.push(err);
      env?.ctx.logger.info(() => `RulesEngine: Direction constraint - ${err}`);
    }
  }
  return { valid: errors.length === 0, errors };
}

/** RulesEngine._validate_unit_coherency_for_charge_rules: moved models at their ends + unmoved alive models, 03.03. */
export function validateUnitCoherencyForCharge(unitId: string, paths: Dict, board: Dict): Validation {
  const unit = unitAt(board, unitId);
  const finals: Dict[] = [];
  const moved = new Set<string>();
  for (const modelId of Object.keys(paths)) {
    const path = paths[modelId];
    if (Array.isArray(path) && path.length > 0) {
      moved.add(modelId);
      finals.push({ ...modelInUnit(unit, modelId), position: ptVec(path[path.length - 1]) });
    }
  }
  for (const m of modelsOf(unit)) {
    if (!alive(m)) continue;
    if (get(m, 'position', null) === null) continue;
    if (moved.has(get(m, 'id', '') as string)) continue;
    finals.push(m);
  }
  if (finals.length < 2) return { valid: true, errors: [] };
  const res = checkUnitCoherency({ models: finals }, oneGroup(board));
  if (res.coherent) return { valid: true, errors: [] };
  return {
    valid: false,
    errors: [`Unit coherency broken: ${res.offenders.length} model(s) out of coherency — every model must be within 2" of a mate AND within 9" of every other model in the unit`],
  };
}

const overlapPx = (a: Dict, b: Dict): boolean => {
  const pa = pxModelFromState(a);
  const pb = pxModelFromState(b);
  return shapesOverlapPx(pa.shape, pa.pos, pa.rot, pb.shape, pb.pos, pb.rot);
};

/**
 * RulesEngine.validate_base_to_base_possible_rules (11.04 WHILE MOVING): a
 * model not ending within 2.05" of a target is flagged when a straight move
 * toward one target model would have reached 2" within the roll, terrain
 * penalty included, off walls, coherent with another moved model, clear of
 * non-target engagement and of every other base, and still engaging every
 * target. The ChargePhase calls this too (ChargePhase.gd:2523).
 */
export function validateBaseToBasePossible(env: MoveEnv, unitId: string, paths: Dict, targetIds: readonly unknown[], board: Dict, rolledDistance = 0): Validation {
  const errors: string[] = [];
  const units = unitsOf(board);
  const unit = unitAt(board, unitId);
  const owner = ownerRaw(unit);
  if (isEmpty(unit)) return { valid: true, errors: [] };
  const finals = new Map<string, Dict>();
  for (const modelId of Object.keys(paths)) {
    const path = paths[modelId];
    if (Array.isArray(path) && path.length > 0) {
      const model = modelInUnit(unit, modelId);
      if (isEmpty(model)) continue;
      finals.set(modelId, { ...model, position: ptVec(path[path.length - 1]) });
    }
  }
  if (finals.size === 0) return { valid: true, errors: [] };
  const targetModels: Dict[] = [];
  for (const tid of targetIds) for (const tm of modelsOf(unitAt(board, tid as string))) if (alive(tm)) targetModels.push(tm);
  if (targetModels.length === 0) return { valid: true, errors: [] };
  if (rolledDistance <= 0) return { valid: true, errors: [] };
  const close = ENGAGEMENT_RANGE_INCHES;
  const bandTol = 0.05;
  const unitKw = keywordsOf(unit);
  for (const [modelId, fin] of finals) {
    let alreadyClose = false;
    for (const tm of targetModels) {
      if (distIn(fin, tm) <= close + bandTol) {
        alreadyClose = true;
        break;
      }
    }
    if (alreadyClose) continue;
    const path = paths[modelId];
    if (!(Array.isArray(path) && path.length > 0)) continue;
    const start = ptVec(path[0]);
    const model = modelInUnit(unit, modelId);
    if (isEmpty(model)) continue;
    const atStart = { ...model, position: start };
    for (const tm of targetModels) {
      const tp = posOf(tm);
      if (tp.x === 0 && tp.y === 0) continue;
      let toClose = distIn(atStart, tm) - close;
      if (toClose > rolledDistance) continue;
      toClose = Math.max(0.0, toClose);
      let dir = sub(tp, start);
      if (length(dir) < 0.001) continue;
      dir = normalized(dir);
      const b2bPos = add(start, mulS(dir, toClose * PX_PER_INCH));
      const b2b = { ...model, position: b2bPos };
      const penalty = chargePathTerrainPenalty(env, [start, b2bPos], unitKw.includes('FLY'), unitKw);
      if (toClose + penalty > rolledDistance) continue;
      if (modelOverlapsAnyWallMemo(env.ctx, env.state as never, b2b, b2bPos, Number(get(b2b, 'rotation', 0.0)), [])) continue;
      if (distIn(b2b, tm) > close + bandTol) continue;
      if (finals.size > 1) {
        let nearby = false;
        for (const [otherId, other] of finals) {
          if (otherId === modelId) continue;
          if (distIn(b2b, other) <= 2.0 + 0.05) {
            nearby = true;
            break;
          }
        }
        if (!nearby) continue;
      }
      let nonTargetOk = true;
      for (const enemyId of Object.keys(units)) {
        const enemy = units[enemyId];
        if (ownerRaw(enemy) === owner) continue;
        if (targetIds.includes(enemyId)) continue;
        for (const em of modelsOf(enemy)) {
          if (!alive(em)) continue;
          if (inEngagementRange(b2b, em, ENGAGEMENT_RANGE_INCHES)) {
            nonTargetOk = false;
            break;
          }
        }
        if (!nonTargetOk) break;
      }
      if (!nonTargetOk) continue;
      let noOverlap = true;
      for (const checkUnitId of Object.keys(units)) {
        for (const cm of modelsOf(units[checkUnitId])) {
          if (!alive(cm)) continue;
          const cmId = get(cm, 'id', '');
          if (checkUnitId === unitId && cmId === modelId) continue;
          const at = checkUnitId === unitId && finals.has(cmId as string) ? finals.get(cmId as string)! : cm;
          if (overlapPx(b2b, at)) {
            noOverlap = false;
            break;
          }
        }
        if (!noOverlap) break;
      }
      if (!noOverlap) continue;
      let allCovered = true;
      for (const ctid of targetIds) {
        const ct = unitAt(board, ctid as string);
        if (isEmpty(ct)) continue;
        let covered = false;
        for (const [otherId, other] of finals) {
          const charging = otherId === modelId ? b2b : other;
          for (const ctm of modelsOf(ct)) {
            if (!alive(ctm)) continue;
            if (inEngagementRange(charging, ctm, ENGAGEMENT_RANGE_INCHES)) {
              covered = true;
              break;
            }
          }
          if (covered) break;
        }
        if (!covered) {
          allCovered = false;
          break;
        }
      }
      if (!allCovered) continue;
      errors.push(`Model ${modelId} could end within 1" of a charge target and must do so (11.04)`);
      env.ctx.logger.info(() => `RulesEngine: charge close-distance enforcement - ${errors[errors.length - 1]}`);
      break;
    }
  }
  return { valid: errors.length === 0, errors };
}

export interface ChargePathsValidation {
  valid: boolean;
  reasons: string[];
  auto_fix_suggestions: string[];
}

/** RulesEngine.validate_charge_paths(unit_id, targets, roll, paths, board): distance (R2), direction, engagement, coherency, close distance. */
export function validateChargePaths(env: MoveEnv, unitId: string, targets: readonly unknown[], roll: number, paths: Dict, board: Dict): ChargePathsValidation {
  const errors: string[] = [];
  const fixes: string[] = [];
  const unit = unitAt(board, unitId);
  const kw = keywordsOf(unit);
  const hasFly = kw.includes('FLY');
  for (const modelId of Object.keys(paths)) {
    const path = paths[modelId];
    if (Array.isArray(path) && path.length >= 2) {
      // GODOT DEFECT R2: faithful measures [x, y] array points as 0" (chargePathInches)
      const pathDistance = chargePathInches(env, path);
      const penalty = chargePathTerrainPenalty(env, path, hasFly, kw);
      const effective = pathDistance + penalty;
      if (effective > roll) {
        if (penalty > 0.0) errors.push(gdFormat('Model %s path (%.1f") + terrain penalty (%.1f") = %.1f" exceeds charge distance %d"', [modelId, pathDistance, penalty, effective, roll]));
        else errors.push(gdFormat('Model %s path exceeds charge distance: %.1f" > %d"', [modelId, pathDistance, roll]));
        fixes.push(`Reduce path length for model ${modelId}`);
      }
    }
  }
  const direction = validateChargeDirectionConstraint(env, unitId, paths, targets, board);
  if (!direction.valid) {
    errors.push(...direction.errors);
    fixes.push('Move models closer to declared charge targets');
  }
  const engagement = validateEngagementRangeConstraints(unitId, paths, targets, board);
  if (!engagement.valid) {
    errors.push(...engagement.errors);
    fixes.push('Adjust final positions to reach all targets');
  }
  const coherency = validateUnitCoherencyForCharge(unitId, paths, board);
  if (!coherency.valid) {
    errors.push(...coherency.errors);
    fixes.push('Move models closer together to maintain coherency');
  }
  const b2b = validateBaseToBasePossible(env, unitId, paths, targets, board, roll);
  if (!b2b.valid) {
    errors.push(...b2b.errors);
    fixes.push('Move models to achieve base-to-base contact when possible');
  }
  return { valid: errors.length === 0, reasons: errors, auto_fix_suggestions: fixes };
}


// ── The live Charge-phase validator (ChargePhase.gd:2233-2767, 2971-3098) ──

/** ChargePhase.MOVEMENT_CAP_EPSILON: < 1 px tolerance on the distance cap. */
export const MOVEMENT_CAP_EPSILON = 0.02;

/** ChargePhase failure categories (FAIL_*). */
export const FAIL = Object.freeze({
  INSUFFICIENT_ROLL: 'INSUFFICIENT_ROLL',
  DISTANCE: 'DISTANCE',
  ENGAGEMENT: 'ENGAGEMENT',
  NON_TARGET_ER: 'NON_TARGET_ER',
  COHERENCY: 'COHERENCY',
  OVERLAP: 'OVERLAP',
  BASE_CONTACT: 'BASE_CONTACT',
  DIRECTION: 'DIRECTION',
  MUST_END_CLOSER: 'MUST_END_CLOSER',
  WALL: 'WALL',
  TERRAIN: 'TERRAIN',
});

/** One resolved per_model_paths key: the model's own unit, its id and its dict. */
export interface ChargePathRef {
  unit_id: string;
  model_id: string;
  model: Dict;
}

/** ChargePhase._get_model_position: {x, y} / Vector2 -> float32 vector; null -> ZERO. */
export const chargeModelPos = posOf;

/** ChargePhase._get_model_index: the index of the model with `id == model_id` (-1). */
export function chargeModelIndex(board: Dict, unitId: string, modelId: string): number {
  const models = modelsOf(unitAt(board, unitId));
  for (let i = 0; i < models.length; i++) if (get(models[i], 'id', '') === modelId) return i;
  return -1;
}

/**
 * ChargePhase._resolve_charge_path_ref: a bare key is a model of the charging
 * unit; "<unit>:<model>" a model of one of its attached characters. null when
 * the key does not resolve (including a prefixed unit that is not attached).
 */
export function resolveChargePathRef(board: Dict, unitId: string, pathKey: string): ChargePathRef | null {
  const sep = pathKey.indexOf(':');
  if (sep === -1) {
    const model = modelInUnit(unitAt(board, unitId), pathKey);
    return isEmpty(model) ? null : { unit_id: unitId, model_id: pathKey, model };
  }
  const src = pathKey.substring(0, sep);
  const modelId = pathKey.substring(sep + 1);
  if (!attachedCharacterIds(unitId, board).some((cid) => str(cid) === src)) return null;
  const model = modelInUnit(unitAt(board, src), modelId);
  return isEmpty(model) ? null : { unit_id: src, model_id: modelId, model };
}

/** ChargePhase._charge_path_key_for: bare id for the charging unit, composite for an attached character. */
export function chargePathKeyFor(chargingUnitId: string, ownerUnitId: string, modelId: string): string {
  return ownerUnitId === chargingUnitId ? modelId : `${ownerUnitId}:${modelId}`;
}

const pathOk = (p: unknown, min = 1): p is PathPoint[] => Array.isArray(p) && p.length >= min;
/** `Vector2(path[-1][0], path[-1][1])` */
export const pathEnd = (p: readonly PathPoint[]): V => ptVec(p[p.length - 1]);
export const pathStart = (p: readonly PathPoint[]): V => ptVec(p[0]);

/**
 * ChargePhase._charge_bodyguard_delta: (end - start) of the first moved model
 * of the unit in model order (start = path[0] when the path has 2+ points,
 * else the model's position); null when no model has a usable path.
 */
export function chargeBodyguardDelta(board: Dict, unitId: string, paths: Dict): V | null {
  for (const model of modelsOf(unitAt(board, unitId))) {
    const mid = get(model, 'id', '');
    if (!Object.hasOwn(paths, mid)) continue;
    const path = paths[mid];
    if (!pathOk(path)) continue;
    const end = pathEnd(path);
    let start: V;
    if (path.length >= 2) start = pathStart(path);
    else {
      if (get(model, 'position', null) === null) return null;
      start = posOf(model);
    }
    return sub(end, start);
  }
  return null;
}

/** ChargePhase._charge_terrain_keywords: datasheet keywords + MOBILE under STOMPING JUGGERNAUT (flags.ork11e_mobile). */
export function chargeTerrainKeywords(board: Dict, unitId: string): unknown[] {
  const unit = unitAt(board, unitId);
  const kws = keywordsOf(unit);
  if (truthy(get(get(unit, 'flags', {}), 'ork11e_mobile', false)) && !kws.includes('MOBILE')) return [...kws, 'MOBILE'];
  return kws;
}

export interface CategorizedError {
  category: string;
  detail: string;
}

export interface ChargeMoveValidation {
  valid: boolean;
  errors: string[];
  categorized_errors: CategorizedError[];
}

/** The charge being validated: `charge_data.distance` (the roll) and `charge_data.targets`. */
export interface ChargeData {
  distance?: number;
  targets?: unknown[];
  [key: string]: unknown;
}

/** ChargePhase._validate_charge_direction_constraint (T3-8), with composite path keys. */
function phaseDirectionConstraint(env: MoveEnv, board: Dict, unitId: string, paths: Dict, targetIds: readonly unknown[]): Validation {
  const errors: string[] = [];
  for (const key of Object.keys(paths)) {
    const path = paths[key];
    if (!pathOk(path)) continue;
    const ref = resolveChargePathRef(board, unitId, key);
    if (ref === null) continue;
    const start = posOf(ref.model);
    if (start.x === 0 && start.y === 0) continue;
    const fin = pathEnd(path);
    let closer = false;
    for (const tid of targetIds) {
      const target = unitAt(board, str(tid));
      if (isEmpty(target)) continue;
      for (const tm of modelsOf(target)) {
        if (!alive(tm)) continue;
        const tp = posOf(tm);
        if (dist(fin, tp) < dist(start, tp)) {
          closer = true;
          break;
        }
      }
      if (closer) break;
    }
    if (!closer) {
      const err = `Model ${key} must end its charge move closer to at least one charge target`;
      errors.push(err);
      env.ctx.logger.info(() => `ChargePhase: Direction constraint - ${err}`);
    }
  }
  return { valid: errors.length === 0, errors };
}

/** ChargePhase._validate_no_model_overlaps: every path endpoint against every other alive model (moved group models at their endpoints). */
function phaseNoModelOverlaps(env: MoveEnv, board: Dict, unitId: string, paths: Dict): Validation {
  const errors: string[] = [];
  const units = unitsOf(board);
  for (const key of Object.keys(paths)) {
    const path = paths[key];
    if (!pathOk(path)) continue;
    const ref = resolveChargePathRef(board, unitId, key);
    if (ref === null) continue;
    const check = { ...ref.model, position: pathEnd(path) };
    if (unitSkipsCollision(env.ctx, board, ref.unit_id)) continue;
    for (const checkUnitId of Object.keys(units)) {
      if (unitSkipsCollision(env.ctx, board, checkUnitId)) continue;
      const models = modelsOf(units[checkUnitId]);
      for (let i = 0; i < models.length; i++) {
        const other = models[i];
        const otherId = str(get(other, 'id', `m${i + 1}`));
        if (checkUnitId === ref.unit_id && otherId === ref.model_id) continue;
        if (!alive(other)) continue;
        let otherPos = posOf(other);
        const otherKey = chargePathKeyFor(unitId, checkUnitId, otherId);
        if (Object.hasOwn(paths, otherKey)) {
          const op = paths[otherKey];
          if (pathOk(op)) otherPos = pathEnd(op);
        }
        if (modelsOverlapPx(check, { ...other, position: otherPos })) errors.push(`Model ${key} would overlap with ${checkUnitId}/${otherId}`);
      }
    }
  }
  return { valid: errors.length === 0, errors };
}

/** Keywords of a model's own unit, + MOBILE under STOMPING JUGGERNAUT (ChargePhase.gd:3058-3061, 3087-3089). */
function ownUnitKeywords(board: Dict, unitId: string, base: unknown[]): unknown[] {
  if (truthy(get(get(unitAt(board, unitId), 'flags', {}), 'ork11e_mobile', false))) return [...base, 'MOBILE'];
  return base;
}

/** ChargePhase._validate_no_wall_overlaps: no endpoint on a wall (keyword-aware, the model's own unit keywords). */
export function phaseNoWallOverlaps(env: MoveEnv, board: Dict, unitId: string, paths: Dict): Validation {
  const errors: string[] = [];
  for (const key of Object.keys(paths)) {
    const path = paths[key];
    if (!pathOk(path)) continue;
    const ref = resolveChargePathRef(board, unitId, key);
    if (ref === null) continue;
    const fin = pathEnd(path);
    const kws = ownUnitKeywords(board, ref.unit_id, keywordsOf(unitAt(board, ref.unit_id)));
    if (modelOverlapsAnyWallMemo(env.ctx, env.state as never, ref.model, fin, Number(get(ref.model, 'rotation', 0.0)), kws)) {
      errors.push(`Model ${key} would end its charge overlapping a wall`);
    }
  }
  return { valid: errors.length === 0, errors };
}

/** ChargePhase._validate_no_solid_terrain_on_paths (ISS-054, 13.06): each segment's base swept against solid dense features. */
function phaseNoSolidTerrainOnPaths(env: MoveEnv, board: Dict, unitId: string, paths: Dict, unitKeywords: unknown[]): Validation {
  const errors: string[] = [];
  const features = terrainFeaturesMemo(env.state as never);
  for (const key of Object.keys(paths)) {
    const path = paths[key];
    if (!pathOk(path, 2)) continue;
    const ref = resolveChargePathRef(board, unitId, key);
    if (ref === null) continue;
    const kws = ownUnitKeywords(board, ref.unit_id, ref.unit_id === unitId ? unitKeywords : keywordsOf(unitAt(board, ref.unit_id)));
    for (let i = 0; i < path.length - 1; i++) {
      const trav = canMoveThrough11e(kws.map(String), pxToPoint(ptVec(path[i])), pxToPoint(ptVec(path[i + 1])), features, [], geomModel(ref.model));
      if (!trav.allowed) {
        errors.push(`Model ${key} charge path is blocked by solid terrain (rule 13.06): ${trav.blockers.join(', ')}`);
        break;
      }
    }
  }
  return { valid: errors.length === 0, errors };
}

/**
 * ChargePhase._validate_engagement_range_constraints: some model ends within
 * 2" of every target; no model ends within 2" of a non-target enemy that is on
 * the board ("friendly" is relative to the CHARGING unit's owner, so a Heroic
 * Intervention by the defender works).
 */
function phaseEngagementRangeConstraints(board: Dict, unitId: string, paths: Dict, targetIds: readonly unknown[], activePlayer: number): Validation {
  const errors: string[] = [];
  const unit = unitAt(board, unitId);
  const chargingOwner = Math.trunc(Number(get(unit, 'owner', activePlayer)));
  const units = unitsOf(board);
  const finals: Dict[] = [];
  for (const key of Object.keys(paths)) {
    const path = paths[key];
    if (!pathOk(path)) continue;
    const ref = resolveChargePathRef(board, unitId, key);
    finals.push({ ...(ref?.model ?? {}), position: pathEnd(path) });
  }
  for (const tid of targetIds) {
    const target = get(units, str(tid), {}) as Dict;
    if (isEmpty(target)) continue;
    let inEr = false;
    for (const m of finals) {
      for (const tm of modelsOf(target)) {
        if (!alive(tm)) continue;
        if (inEngagementRange(m, tm, ENGAGEMENT_RANGE_INCHES)) {
          inEr = true;
          break;
        }
      }
      if (inEr) break;
    }
    if (!inEr) errors.push('Must end within engagement range of all targets: ' + str(get(get(target, 'meta', {}), 'name', tid)));
  }
  for (const enemyId of Object.keys(units)) {
    const enemy = units[enemyId];
    if (Math.trunc(Number(get(enemy, 'owner', 0))) === chargingOwner) continue;
    if (targetIds.includes(enemyId)) continue;
    if (!unitOnBoard(enemy)) continue;
    for (const m of finals) {
      for (const em of modelsOf(enemy)) {
        if (!alive(em)) continue;
        if (inEngagementRange(m, em, ENGAGEMENT_RANGE_INCHES)) {
          errors.push('Cannot end within engagement range of non-target unit: ' + str(get(get(enemy, 'meta', {}), 'name', enemyId)));
          break;
        }
      }
    }
  }
  return { valid: errors.length === 0, errors };
}

/** ChargePhase._is_unit_on_board (Issue #320): not in reserves / undeployed, first model positioned. */
export function unitOnBoard(unit: Dict): boolean {
  const status = get(unit, 'status', 0);
  if (status === UnitStatus.IN_RESERVES || status === UnitStatus.UNDEPLOYED) return false;
  const models = modelsOf(unit);
  if (models.length === 0) return false;
  return get(models[0], 'position', null) !== null;
}

/**
 * ChargePhase._validate_unit_coherency_for_charge: moved models at their
 * endpoints + every unmoved alive model of the Attached unit (attached
 * characters at their projected position: current + bodyguard delta), 03.03.
 */
function phaseUnitCoherency(board: Dict, unitId: string, paths: Dict): Validation {
  const finals: Dict[] = [];
  const moved = new Set<string>();
  for (const key of Object.keys(paths)) {
    const path = paths[key];
    if (!pathOk(path)) continue;
    const ref = resolveChargePathRef(board, unitId, key);
    if (ref === null) continue;
    moved.add(key);
    finals.push({ ...ref.model, position: pathEnd(path) });
  }
  const delta = chargeBodyguardDelta(board, unitId, paths);
  for (const gid of groupIds(unitId, board)) {
    for (const model of modelsOf(unitAt(board, gid))) {
      if (!alive(model)) continue;
      if (get(model, 'position', null) === null) continue;
      if (moved.has(chargePathKeyFor(unitId, gid, str(get(model, 'id', ''))))) continue;
      let pos = posOf(model);
      if (gid !== unitId && delta !== null) pos = vec(pos.x + delta.x, pos.y + delta.y);
      finals.push({ ...model, position: pos });
    }
  }
  if (finals.length < 2) return { valid: true, errors: [] };
  const res = checkUnitCoherency({ models: finals }, oneGroup(board));
  if (res.coherent) return { valid: true, errors: [] };
  return {
    valid: false,
    errors: [`Unit coherency broken: ${res.offenders.length} model(s) out of coherency — every model must be within 2" of a mate AND within 9" of every other model in the unit`],
  };
}

/** ChargePhase._validate_must_end_closer: each moved (>= 0.5 px) model ends closer (edge to edge) to some declared target. */
function phaseMustEndCloser(env: MoveEnv, board: Dict, unitId: string, paths: Dict, targetIds: readonly unknown[]): Validation {
  const errors: string[] = [];
  const units = unitsOf(board);
  for (const key of Object.keys(paths)) {
    const path = paths[key];
    if (!pathOk(path, 2)) continue;
    const start = pathStart(path);
    const fin = pathEnd(path);
    if (dist(start, fin) < 0.5) continue;
    const ref = resolveChargePathRef(board, unitId, key);
    if (ref === null) continue;
    const atStart = { ...ref.model, position: start };
    const atEnd = { ...ref.model, position: fin };
    let closer = false;
    for (const tid of targetIds) {
      const target = get(units, str(tid), {}) as Dict;
      if (isEmpty(target)) continue;
      let minStart = Infinity;
      let minEnd = Infinity;
      for (const tm of modelsOf(target)) {
        if (!alive(tm)) continue;
        minStart = Math.min(minStart, distIn(atStart, tm));
        minEnd = Math.min(minEnd, distIn(atEnd, tm));
      }
      if (minEnd < minStart) {
        closer = true;
        break;
      }
    }
    if (!closer) {
      errors.push(`Model ${key} did not end closer to any declared charge target`);
      env.ctx.logger.info(() => `ChargePhase: Must-end-closer violation - model ${key} is not closer to any target after move`);
    }
  }
  return { valid: errors.length === 0, errors };
}

/**
 * ChargePhase._validate_charge_movement_constraints(unit_id, per_model_paths,
 * charge_data): the LIVE charge-move validator (APPLY_CHARGE_MOVE, Heroic
 * Intervention, SELFLESS SERVICE). Order and messages as Godot:
 * 0 path keys resolve; 1 distance + terrain penalty (GODOT DEFECT R2: array
 * points measure 0"); 2 direction; 3 overlaps; 3b walls; 3c solid terrain
 * (not FLY); 5 engagement; 6 coherency; 7 the 11.04 close obligation;
 * must end closer. `board` is the live state (BasePhase.game_state_snapshot).
 */
export function validateChargeMovementConstraints(env: MoveEnv, unitId: string, paths: Dict, chargeData: ChargeData, activePlayer: number): ChargeMoveValidation {
  const board = env.state as Dict;
  const errors: string[] = [];
  const cat: CategorizedError[] = [];
  const rolled = Number(chargeData.distance);
  const targetIds = (chargeData.targets ?? []) as unknown[];
  const unitKeywords = chargeTerrainKeywords(board, unitId);
  const hasFly = unitKeywords.includes('FLY');

  for (const key of Object.keys(paths)) {
    if (resolveChargePathRef(board, unitId, key) === null) {
      const err = `Charge path key ${key} does not resolve to a model of ${unitId} or its attached characters`;
      errors.push(err);
      cat.push({ category: 'UNKNOWN', detail: err });
    }
  }
  if (errors.length > 0) return { valid: false, errors, categorized_errors: cat };

  for (const key of Object.keys(paths)) {
    const path = paths[key];
    if (!pathOk(path, 2)) continue;
    // GODOT DEFECT R2: [x, y] array points are not summed (0") in the faithful profile; fixed sums them (chargePathInches)
    const pathDistance = chargePathInches(env, path);
    const penalty = chargePathTerrainPenalty(env, path, hasFly, unitKeywords);
    const effective = pathDistance + penalty;
    if (penalty > 0.0) env.ctx.logger.info(() => gdFormat('ChargePhase: Model %s terrain penalty: %.1f" (FLY=%s), effective distance: %.1f"', [key, penalty, str(hasFly), effective]));
    if (effective > rolled + MOVEMENT_CAP_EPSILON) {
      const err =
        penalty > 0.0
          ? gdFormat('Model %s path (%.1f") + terrain penalty (%.1f") = %.1f" exceeds charge distance %d"', [key, pathDistance, penalty, effective, rolled])
          : gdFormat('Model %s path exceeds charge distance: %.1f" > %d"', [key, pathDistance, rolled]);
      errors.push(err);
      cat.push({ category: FAIL.DISTANCE, detail: err });
    }
  }
  const add = (v: Validation, category: string): void => {
    if (v.valid) return;
    errors.push(...v.errors);
    for (const e of v.errors) cat.push({ category, detail: e });
  };
  add(phaseDirectionConstraint(env, board, unitId, paths, targetIds), FAIL.DIRECTION);
  add(phaseNoModelOverlaps(env, board, unitId, paths), FAIL.OVERLAP);
  add(phaseNoWallOverlaps(env, board, unitId, paths), FAIL.WALL);
  if (!hasFly) add(phaseNoSolidTerrainOnPaths(env, board, unitId, paths, unitKeywords), FAIL.TERRAIN);
  const er = phaseEngagementRangeConstraints(board, unitId, paths, targetIds, activePlayer);
  if (!er.valid) {
    errors.push(...er.errors);
    for (const e of er.errors) cat.push({ category: e.toLowerCase().includes('non-target') ? FAIL.NON_TARGET_ER : FAIL.ENGAGEMENT, detail: e });
  }
  add(phaseUnitCoherency(board, unitId, paths), FAIL.COHERENCY);
  add(validateBaseToBasePossible(env, unitId, paths, targetIds, board, rolled), FAIL.BASE_CONTACT);
  add(phaseMustEndCloser(env, board, unitId, paths, targetIds), FAIL.MUST_END_CLOSER);
  return { valid: errors.length === 0, errors, categorized_errors: cat };
}
