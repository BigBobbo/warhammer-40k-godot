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
// stands for a Vector2 and an [x, y] array for an Array, copied as-is.
// The live Charge phase validates with its own copy
// (ChargePhase._validate_charge_movement_constraints, item 2.14) and shares only
// validate_base_to_base_possible_rules with this file.

import { truthy } from '../core/queries.ts';
import { gdFormat, str } from '../compat/format.ts';
import { add, dist, length, mulS, normalized, sub, vec } from '../compat/f32.ts';
import type { V } from '../compat/f32.ts';
import { hasEffectAdvanceAndCharge, hasEffectFallBackAndCharge } from '../effects/query.ts';
import { chargeTerrainPenalty } from '../geometry/terrain.ts';
import { shapesOverlapPx } from '../geometry/bases.ts';
import { modelOverlapsAnyWall, pxToPoint, terrainFeatures } from '../phases/setup/placement.ts';
import { checkUnitCoherency } from './coherency.ts';
import { pxModelFromState } from './state-geometry.ts';
import { UnitStatus } from '../state/schema.ts';
import { alive, distIn, get, groupIds, inEngagementRange, isEmpty, keywordsOf, modelsOf, unitsOf, ENGAGEMENT_RANGE_INCHES, PX_PER_INCH } from './movetypes/common.ts';
import type { Dict, MoveEnv } from './movetypes/common.ts';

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

/** RulesEngine._get_model_in_unit_rules: the model with `id == model_id`, else {}. */
export function modelInUnit(unit: Dict, modelId: string): Dict {
  for (const m of modelsOf(unit)) if (get(m, 'id', '') === modelId) return m;
  return {};
}

/** RulesEngine._is_unit_in_engagement_range_charge: any alive model within 2" of an alive enemy model (null positions measure at (0,0)). */
export function unitInEngagementRangeForCharge(unit: Dict, board: Dict): boolean {
  const owner = ownerRaw(unit);
  const all = unitsOf(board);
  for (const model of modelsOf(unit)) {
    if (!alive(model)) continue;
    for (const enemyId of Object.keys(all)) {
      const enemy = all[enemyId];
      if (ownerRaw(enemy) === owner) continue;
      for (const em of modelsOf(enemy)) {
        if (!alive(em)) continue;
        if (inEngagementRange(model, em, ENGAGEMENT_RANGE_INCHES)) return true;
      }
    }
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
  let min = Infinity;
  for (const model of chargeUnitModels(unitId, board)) {
    if (!alive(model)) continue;
    for (const tm of modelsOf(target)) {
      if (!alive(tm)) continue;
      min = Math.min(min, distIn(model, tm));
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
  const features = terrainFeatures(env.state as never);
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
      env?.ctx.logger.info(`RulesEngine: Direction constraint - ${err}`);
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
  const res = checkUnitCoherency({ models: finals });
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
      if (modelOverlapsAnyWall(env.ctx, env.state as never, b2b, b2bPos, Number(get(b2b, 'rotation', 0.0)), [])) continue;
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
      env.ctx.logger.info(`RulesEngine: charge close-distance enforcement - ${errors[errors.length - 1]}`);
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
      const pathDistance = polylineInchesGodot(path);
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

