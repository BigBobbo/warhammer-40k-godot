// 12.02-12.03 PILE IN and 12.07-12.08 CONSOLIDATION move types (11e):
// scripts/rules/movetypes/PileInMove.gd (168) and ConsolidationMove.gd (318).
//
// Objective geometry is MissionManager's (terrain-aware, src/missions), measured
// against the live TerrainManager features (env.state.board.terrain_features).
// Codex call sites: any_consolidation_mode (CustodesDetachments :67),
// consolidation_objective_override (CustodesCodex11e :83).

import { str } from '../../compat/format.ts';
import { truthy } from '../../core/queries.ts';
import { godotSortCustom } from '../../compat/sort.ts';
import { modelDistanceToObjectivePx, modelEdgeToPointPx, modelInObjectiveRange, modelWithinInchesOfObjective, objectivePosPx } from '../../missions/objectiveRange.ts';
import { stateTerrainPieces } from '../../missions/util.ts';
import { BaseMoveType, baseAfterMovingConditions, gdArrayStr } from './basic.ts';
import { alive, anyAlive, distPx, flag, get, inArr, isEmpty, modelsOf, ownerOf, positioned, unitOf, unitsOf, withPosition, PX_PER_INCH } from './common.ts';
import type { Dict, EndConditions, Eligibility, ModeSelection, MoveEnv, MoveRng } from './common.ts';
import { checkUnitCoherency, oneGroup } from '../coherency.ts';
import { godotDefect } from '../../engine/defects.ts';
import { outlineDistancePx } from '../state-geometry.ts';
import { attachedUnitModels, attachedUnitTargetId } from '../attached.ts';
import { cannotBeMoved } from '../immobile.ts';

export const PILE_IN_TARGET_SELECT_RANGE_INCHES = 5.0;
export const CONSOLIDATION_ENGAGING_RANGE_INCHES = 3.0;
/** 3" + 20 mm marker radius: the open-ground END condition fallback (MissionManager absent). */
export const CONSOLIDATION_OBJECTIVE_RANGE_INCHES = 3.78740157;
/** 12.08 BEFORE eligibility: within 3" of the objective (area). */
export const CONSOLIDATION_OBJECTIVE_WITHIN_INCHES = 3.0;

export interface MoveAllowed {
  allowed: boolean;
  reason: string;
}

/** PileInMove._engaged_enemy_ids: enemy units (board order) with an alive model, in engagement range. */
export function engagedEnemyIds(env: MoveEnv, unitId: string, board: Dict): string[] {
  const unit = unitOf(board, unitId);
  const owner = ownerOf(unit);
  const out: string[] = [];
  const units = unitsOf(board);
  for (const otherId of Object.keys(units)) {
    const other = units[otherId];
    if (ownerOf(other) === owner) continue;
    if (!anyAlive(other)) continue;
    if (env.eng.checkUnitsInEngagementRange(unit, other, board)) out.push(otherId);
  }
  return out;
}

/** PileInMove._enemies_within: enemy units whose closest alive model is within `range` inches (unit's own models only). */
export function enemiesWithin(unitId: string, board: Dict, rangeInches: number, measure: (a: Dict, b: Dict) => number = distPx): string[] {
  const unit = unitOf(board, unitId);
  const owner = ownerOf(unit);
  const out: string[] = [];
  const units = unitsOf(board);
  for (const otherId of Object.keys(units)) {
    const other = units[otherId];
    if (ownerOf(other) === owner || !anyAlive(other)) continue;
    let best = Infinity;
    for (const m of modelsOf(unit)) {
      if (!alive(m) || !positioned(m)) continue;
      for (const em of modelsOf(other)) {
        if (!alive(em) || !positioned(em)) continue;
        best = Math.min(best, measure(m, em) / PX_PER_INCH);
      }
    }
    if (best <= rangeInches) out.push(otherId);
  }
  return out;
}

/**
 * The enemy units within 3" that decide the consolidation mode. GODOT DEFECT CONSOLIDATE-OTHERWISE: Godot's measure reads
 * up to 0.14" long between bases that are not round, so a unit 2.96" from an enemy was let off to an objective.
 */
function consolidationEnemies(env: MoveEnv, unitId: string, board: Dict): string[] {
  return enemiesWithin(unitId, board, CONSOLIDATION_ENGAGING_RANGE_INCHES, godotDefect(env.ctx, 'CONSOLIDATE-OTHERWISE') ? distPx : outlineDistancePx); // GODOT DEFECT CONSOLIDATE-OTHERWISE fixed
}

/** PileInMove._model_in_base_contact_with_enemy: within 0.05" of an alive, positioned enemy model. */
export function modelInBaseContactWithEnemy(unitId: string, model: Dict, board: Dict): boolean {
  const owner = ownerOf(unitOf(board, unitId));
  const units = unitsOf(board);
  for (const otherId of Object.keys(units)) {
    const other = units[otherId];
    if (ownerOf(other) === owner || !anyAlive(other)) continue;
    for (const em of modelsOf(other)) {
      if (!alive(em) || !positioned(em)) continue;
      if (distPx(model, em) <= 0.05 * PX_PER_INCH) return true;
    }
  }
  return false;
}

/** PileInMove._distance_to_closest_target (px; INF when none). */
export function distanceToClosestTarget(model: Dict, board: Dict, targetIds: readonly unknown[]): number {
  let best = Infinity;
  for (const tid of targetIds) {
    const target = (get(unitsOf(board), tid as string, {}) ?? {}) as Dict;
    for (const em of modelsOf(target)) {
      if (!alive(em) || !positioned(em)) continue;
      best = Math.min(best, distPx(model, em));
    }
  }
  return best;
}

/**
 * 12.03 / 12.08 WHILE MOVING "must end its move closer to the closest pile-in target / selected enemy unit". GODOT DEFECT
 * FIGHT-CLOSEST: Godot asks only that the distance to the nearest of all targets shrinks, so a model may end farther from
 * the one it was closest to. Fixed: closer to that unit (an Attached unit is one); equally close, the player picks (01.04.02).
 */
function closerToClosest(env: MoveEnv, model: Dict, newPos: unknown, board: Dict, targetIds: readonly unknown[]): boolean {
  const moved = withPosition(structuredClone(model), newPos);
  if (godotDefect(env.ctx, 'FIGHT-CLOSEST')) return distanceToClosestTarget(moved, board, targetIds) < distanceToClosestTarget(model, board, targetIds); // GODOT DEFECT FIGHT-CLOSEST
  const units = new Map<string, Dict[]>();
  for (const tid of targetIds) {
    const head = attachedUnitTargetId(str(tid), board);
    if (!units.has(head)) units.set(head, (attachedUnitModels(head, board) as Dict[]).filter((m) => alive(m) && positioned(m)));
  }
  const to = (m: Dict, foes: Dict[]): number => Math.min(...foes.map((e) => distPx(m, e)));
  const groups = [...units.values()].filter((foes) => foes.length > 0).map((foes) => ({ foes, before: to(model, foes) }));
  // between bases that are not round the measure is up to 0.14" out
  const round = (m: Dict): boolean => String(get(m, 'base_type', 'circular')) === 'circular';
  const blur = (round(model) && groups.every((g) => g.foes.every(round)) ? 0.005 : 0.15) * PX_PER_INCH;
  const least = Math.min(...groups.map((g) => g.before));
  return groups.some((g) => g.before <= least + blur && to(moved, g.foes) < g.before);
}

/** 12.02-12.03 PILE IN. */
export class PileInMove extends BaseMoveType {
  readonly id: string = 'pile_in';
  readonly displayName: string = 'Pile In';

  override maxDistanceInches(): number {
    return 3.0;
  }

  override eligible(env: MoveEnv, unitId: string, board: Dict): Eligibility {
    const unit = unitOf(board, unitId);
    if (isEmpty(unit)) return { eligible: false, reasons: ['unit not found'] };
    if (cannotBeMoved(env.ctx, unit)) return { eligible: false, reasons: ['Move "-": this unit cannot be moved (02.02)'] };
    if (env.eng.isUnitEngaged(unitId, board)) return { eligible: true, reasons: [] };
    if (truthy(flag(unit, 'charged_this_turn', false))) return { eligible: true, reasons: [] };
    if (truthy(flag(unit, 'selected_for_overrun_fight', false))) return { eligible: true, reasons: [] };
    return { eligible: false, reasons: ['not engaged, did not charge, and not making an overrun fight (12.03)'] };
  }

  /** BEFORE MOVING: engaged -> every engaged enemy; otherwise the chosen (or all) enemies within 5". */
  override beforeMoving(env: MoveEnv, unitId: string, board: Dict, _rng: MoveRng | null, context: Dict): Dict {
    let targets: string[] = [];
    if (env.eng.isUnitEngaged(unitId, board)) {
      targets = engagedEnemyIds(env, unitId, board);
    } else {
      const candidates = enemiesWithin(unitId, board, PILE_IN_TARGET_SELECT_RANGE_INCHES);
      const chosen = (get(context, 'chosen_targets', []) ?? []) as unknown[];
      if (chosen.length === 0) targets = candidates;
      else for (const t of chosen) if (inArr(candidates, t)) targets.push(t as string);
      if (targets.length === 0) return { error: 'no pile-in targets within 5" (12.03)', candidates };
    }
    return { pile_in_targets: targets, started_engaged_with: engagedEnemyIds(env, unitId, board) };
  }

  /** WHILE MOVING: base-contact models are locked; a moved model must end closer to the closest target. */
  modelMoveAllowed(env: MoveEnv, unitId: string, model: Dict, newPos: unknown, board: Dict, context: Dict): MoveAllowed {
    if (modelInBaseContactWithEnemy(unitId, model, board)) return { allowed: false, reason: 'models in base-contact with enemy models cannot be moved (12.03)' };
    const targets = (get(context, 'pile_in_targets', []) ?? []) as unknown[];
    if (!closerToClosest(env, model, newPos, board, targets)) return { allowed: false, reason: 'each moved model must end closer to the closest pile-in target (12.03)' };
    return { allowed: true, reason: '' };
  }

  override afterMovingConditions(env: MoveEnv, unitId: string, board: Dict, context: Dict): EndConditions {
    const violations = [...baseAfterMovingConditions(board, unitId).violations];
    if (!env.eng.isUnitEngaged(unitId, board)) violations.push('unit must be engaged after a pile-in move (12.03)');
    const unit = unitOf(board, unitId);
    for (const enemyId of (get(context, 'started_engaged_with', []) ?? []) as unknown[]) {
      const enemy = (get(unitsOf(board), enemyId as string, {}) ?? {}) as Dict;
      if (isEmpty(enemy) || !anyAlive(enemy)) continue;
      if (!env.eng.checkUnitsInEngagementRange(unit, enemy, board)) violations.push(`models that started engaged with ${str(enemyId)} must still be engaged with it (12.03)`);
    }
    return { ok: violations.length === 0, violations };
  }
}

export interface ScoredObjective {
  id: string;
  distance_px: number;
}

/** 12.07-12.08 CONSOLIDATION (modes ongoing / engaging / objective). */
export class ConsolidationMove extends PileInMove {
  override readonly id: string = 'consolidation';
  override readonly displayName: string = 'Consolidate';

  override eligible(env: MoveEnv, unitId: string, board: Dict): Eligibility {
    const unit = unitOf(board, unitId);
    if (isEmpty(unit)) return { eligible: false, reasons: ['unit not found'] };
    if (cannotBeMoved(env.ctx, unit)) return { eligible: false, reasons: ['Move "-": this unit cannot be moved (02.02)'] };
    if (truthy(flag(unit, 'was_eligible_to_fight', false))) return { eligible: true, reasons: [] };
    return { eligible: false, reasons: ['unit was not eligible to fight this phase (12.08)'] };
  }

  override modeIds(): string[] {
    return ['ongoing', 'engaging', 'objective'];
  }

  override selectMode(env: MoveEnv, unitId: string, board: Dict, context: Dict = {}): ModeSelection {
    let freeSource = '';
    if (truthy(get(context, 'any_mode', false))) freeSource = str(get(context, 'any_mode_source', 'rule'));
    else if (env.ctx.codex.any('any_consolidation_mode', env, unitId)) freeSource = 'Unstoppable Destroyer';
    if (freeSource !== '') {
      const applicable: string[] = [];
      if (env.eng.isUnitEngaged(unitId, board)) applicable.push('ongoing');
      if (consolidationEnemies(env, unitId, board).length > 0) applicable.push('engaging');
      if (this.objectivesWithin(env, unitId, board, CONSOLIDATION_OBJECTIVE_WITHIN_INCHES).length > 0) applicable.push('objective');
      if (applicable.length === 0) return { mode: '', mandatory: false, available: [] };
      const chosen = str(get(context, 'chosen_mode', ''));
      const pick = applicable.includes(chosen) ? chosen : applicable[0];
      return { mode: pick, mandatory: applicable.length === 1, available: applicable, free_choice_source: freeSource };
    }
    if (env.ctx.codex.any('consolidation_objective_override', env, unitId) && this.objectivesWithin(env, unitId, board, CONSOLIDATION_OBJECTIVE_WITHIN_INCHES).length > 0) {
      return { mode: 'objective', mandatory: false, available: ['objective'] };
    }
    if (env.eng.isUnitEngaged(unitId, board)) return { mode: 'ongoing', mandatory: true, available: ['ongoing'] };
    if (consolidationEnemies(env, unitId, board).length > 0) return { mode: 'engaging', mandatory: true, available: ['engaging'] };
    if (this.objectivesWithin(env, unitId, board, CONSOLIDATION_OBJECTIVE_WITHIN_INCHES).length > 0) return { mode: 'objective', mandatory: true, available: ['objective'] };
    return { mode: '', mandatory: false, available: [] };
  }

  override beforeMoving(env: MoveEnv, unitId: string, board: Dict, _rng: MoveRng | null, context: Dict): Dict {
    const mode = str(has(context, 'mode') ? context.mode : this.selectMode(env, unitId, board).mode);
    const out: Dict = { mode, started_engaged_with: engagedEnemyIds(env, unitId, board) };
    switch (mode) {
      case 'ongoing':
        out.targets = engagedEnemyIds(env, unitId, board);
        break;
      case 'engaging': {
        const candidates = consolidationEnemies(env, unitId, board);
        const targets: string[] = [];
        for (const t of (get(context, 'chosen_targets', []) ?? []) as unknown[]) if (inArr(candidates, t)) targets.push(t as string);
        out.targets = targets.length > 0 ? targets : candidates;
        out.candidates = candidates;
        break;
      }
      case 'objective': {
        const scored = this.objectiveCandidatesScored(env, unitId, board);
        const objs = scored.map((e) => e.id);
        const chosen = str(get(context, 'chosen_objective', ''));
        out.objective_candidates = objs;
        out.objective_distances_px = scored;
        out.objective = objs.includes(chosen) ? chosen : objs.length > 0 ? objs[0] : '';
        break;
      }
      default:
        out.error = 'no consolidation mode applies — the unit cannot move (12.08)';
    }
    return out;
  }

  override modelMoveAllowed(env: MoveEnv, unitId: string, model: Dict, newPos: unknown, board: Dict, context: Dict): MoveAllowed {
    const mode = str(get(context, 'mode', ''));
    if (mode === 'ongoing' && modelInBaseContactWithEnemy(unitId, model, board)) return { allowed: false, reason: 'models in base-contact with enemy models cannot be moved (12.08)' };
    if (mode === 'ongoing' || mode === 'engaging') {
      const targets = (get(context, 'targets', []) ?? []) as unknown[];
      if (!closerToClosest(env, model, newPos, board, targets)) return { allowed: false, reason: 'each moved model must end closer to the closest selected enemy unit (12.08)' };
      return { allowed: true, reason: '' };
    }
    if (mode === 'objective') {
      const obj = objectiveById(board, str(get(context, 'objective', '')));
      if (isEmpty(obj)) return { allowed: false, reason: 'no objective selected' };
      const moved = withPosition(structuredClone(model), newPos);
      const features = stateTerrainPieces(env.state);
      if (modelInObjectiveRange(moved, obj, features)) return { allowed: true, reason: '' };
      const beforeD = modelToObjectivePx(model, obj);
      const afterD = modelToObjectivePx(moved, obj);
      if (afterD < beforeD) return { allowed: true, reason: 'closer (not yet in range)' };
      return { allowed: false, reason: 'must end within range of the objective if possible, or closer to it (12.08)' };
    }
    return { allowed: false, reason: 'no consolidation mode' };
  }

  override afterMovingConditions(env: MoveEnv, unitId: string, board: Dict, context: Dict): EndConditions {
    const coh = checkUnitCoherency(unitOf(board, unitId), oneGroup(board));
    const violations: string[] = [];
    if (!coh.coherent) violations.push(`unit not in coherency: ${gdArrayStr(coh.offenders)}`);
    const unit = unitOf(board, unitId);
    switch (str(get(context, 'mode', ''))) {
      case 'ongoing':
        for (const enemyId of (get(context, 'started_engaged_with', []) ?? []) as unknown[]) {
          const enemy = (get(unitsOf(board), enemyId as string, {}) ?? {}) as Dict;
          if (isEmpty(enemy) || !anyAlive(enemy)) continue;
          if (!env.eng.checkUnitsInEngagementRange(unit, enemy, board)) violations.push(`models that started engaged with ${str(enemyId)} must still be engaged with it (12.08)`);
        }
        break;
      case 'engaging':
        for (const t of (get(context, 'targets', []) ?? []) as unknown[]) {
          const enemy = (get(unitsOf(board), t as string, {}) ?? {}) as Dict;
          if (!env.eng.checkUnitsInEngagementRange(unit, enemy, board)) violations.push(`unit must be engaged with all selected units (12.08): not engaged with ${str(t)}`);
        }
        break;
      case 'objective': {
        // GODOT DEFECT R4: with no objective selected Godot raises a script error inside
        // MissionManager (objective.position on {}) and reads false; here: false, no error.
        const obj = objectiveById(board, str(get(context, 'objective', '')));
        const features = stateTerrainPieces(env.state);
        let inRange = false;
        for (const m of modelsOf(unit)) {
          if (alive(m) && positioned(m) && modelInObjectiveRange(m, obj, features)) {
            inRange = true;
            break;
          }
        }
        if (!inRange) violations.push('unit must be within range of the selected objective (12.08)');
        // GODOT DEFECT CONSOLIDATE-CHOICE fixed: "Your unit must be unengaged and within range of the selected objective."
        if (!godotDefect(env.ctx, 'CONSOLIDATE-CHOICE') && env.eng.isUnitEngaged(unitId, board)) violations.push('unit must be unengaged after an Objective Consolidation (12.08)'); // GODOT DEFECT CONSOLIDATE-CHOICE fixed
        break;
      }
    }
    return { ok: violations.length === 0, violations };
  }

  /** 12.08 AFTER (engaging): engaged enemy units that have not fought (`fought[id]` falsy). */
  forcedFightsAfterEngaging(env: MoveEnv, unitId: string, board: Dict, fought: Dict): string[] {
    return engagedEnemyIds(env, unitId, board).filter((id) => !truthy(get(fought, id, false)));
  }

  /** ConsolidationMove._objectives_within: objective ids (board order) a model is within `margin` inches of. */
  objectivesWithin(env: MoveEnv, unitId: string, board: Dict, marginInches: number): string[] {
    const unit = unitOf(board, unitId);
    const features = stateTerrainPieces(env.state);
    const out: string[] = [];
    for (const obj of objectivesOf(board)) {
      for (const m of modelsOf(unit)) {
        if (!alive(m) || !positioned(m)) continue;
        if (modelWithinInchesOfObjective(m, obj, marginInches, features)) {
          out.push(str(get(obj, 'id', '')));
          break;
        }
      }
    }
    return out;
  }

  /** ConsolidationMove.objective_candidates_scored: eligible objectives, closest first (id tie-break). */
  objectiveCandidatesScored(env: MoveEnv, unitId: string, board: Dict): ScoredObjective[] {
    const unit = unitOf(board, unitId);
    const features = stateTerrainPieces(env.state);
    const scored: ScoredObjective[] = [];
    for (const obj of objectivesOf(board)) {
      let best = Infinity;
      for (const m of modelsOf(unit)) {
        if (!alive(m) || !positioned(m)) continue;
        if (!modelWithinInchesOfObjective(m, obj, CONSOLIDATION_OBJECTIVE_WITHIN_INCHES, features)) continue;
        best = Math.min(best, modelDistanceToObjectivePx(m, obj, features));
      }
      if (best < Infinity) scored.push({ id: str(get(obj, 'id', '')), distance_px: best });
    }
    godotSortCustom(scored, (a, b) => (a.distance_px !== b.distance_px ? a.distance_px < b.distance_px : a.id < b.id));
    return scored;
  }

  /** ConsolidationMove.objective_candidates: ids only, closest first. */
  objectiveCandidates(env: MoveEnv, unitId: string, board: Dict): string[] {
    return this.objectiveCandidatesScored(env, unitId, board).map((e) => e.id);
  }
}

const has = (d: unknown, k: string): boolean => d !== null && typeof d === 'object' && Object.hasOwn(d as Dict, k);

function objectivesOf(board: Dict): Dict[] {
  return (get(get(board, 'board', {}), 'objectives', []) ?? []) as Dict[];
}

/** ConsolidationMove._objective_by_id ({} when absent). */
export function objectiveById(board: Dict, objId: string): Dict {
  for (const obj of objectivesOf(board)) if (str(get(obj, 'id', '')) === objId) return obj;
  return {};
}

/** ConsolidationMove._model_to_objective_px: base edge to the marker centre (Measurement.model_edge_to_point_distance_px). */
function modelToObjectivePx(model: Dict, obj: Dict): number {
  return modelEdgeToObjectiveCentrePx(model, obj);
}

function modelEdgeToObjectiveCentrePx(model: Dict, obj: Dict): number {
  return modelEdgeToPointPx(model, objectivePosPx(obj));
}
