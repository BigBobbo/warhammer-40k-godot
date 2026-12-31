// Charge preview queries (checklist 2.14, port-inventory leaked-ui-rules §2.3):
// the rules that leaked into scripts/ChargeController.gd become engine queries,
// so the UI and the AI never compute a charge rule themselves.
//
// Delete-on-port (not ported as UI code):
//   * ChargeController._is_charge_successful — a local success fallback; the
//     CHARGE_ROLL result carries `charge_failed` (and `failure_record`).
//   * ChargeController._validate_charge_position — a copy of the charge-move
//     validator; chargeModelDrop asks the engine's own validator
//     (rules/charge.ts validateChargeMovementConstraints) about one model.
//   * ChargeController._infer_11e_targets_from_moves — the payload deciding the
//     11e targets; chargeTargetsFromMoves is that rule as an engine query.

import type { EngineContext, State } from '../core/registry.ts';
import { str } from '../compat/format.ts';
import { chargeModelPos, resolveChargePathRef, validateChargeMovementConstraints, FAIL } from '../rules/charge.ts';
import type { CategorizedError, PathPoint } from '../rules/charge.ts';
import { alive, get, inEngagementRange, modelsOf, positioned, unitsOf, ENGAGEMENT_RANGE_INCHES } from '../rules/movetypes/common.ts';
import type { Dict } from '../rules/movetypes/common.ts';
import { modelOutsideBoard } from '../phases/setup/placement.ts';
import { chargeEnv, minDistanceToAnyTarget } from '../phases/charge/queries.ts';
import { chargeLocal } from '../phases/charge/phase.ts';

/** The pending charge of `unitId` in the live Charge phase ({} when none). */
export function pendingCharge(state: State, unitId: string): Dict {
  return (chargeLocal(state).pending_charges[unitId] ?? {}) as Dict;
}

/**
 * ChargeController._update_charge_requirement_hint: the roll a charge against
 * `targetIds` needs. 11e (11.04): the raw edge-to-edge distance to the nearest
 * target model, measured from the whole Attached unit (INF when none).
 */
export function chargeRequirement(state: State, unitId: string, targetIds: readonly string[]): number {
  return minDistanceToAnyTarget(state, unitId, targetIds);
}

/**
 * ChargeController._infer_11e_targets_from_moves as an engine query (11.02):
 * the enemy units the unit would end engaged with (2"), from the final
 * positions of the moved models, filtered by the phase's selectable list
 * (enemies within 12" and the roll) when there is one.
 */
export function chargeTargetsFromMoves(state: State, unitId: string, perModelPaths: Dict): string[] {
  const unit = get(unitsOf(state), unitId, {}) as Dict;
  if (Object.keys(unit).length === 0) return [];
  const finals: Dict[] = [];
  for (const key of Object.keys(perModelPaths)) {
    const path = perModelPaths[key] as PathPoint[];
    if (!(Array.isArray(path) && path.length > 0)) continue;
    const ref = resolveChargePathRef(state, unitId, key);
    if (ref === null) continue;
    const p = path[path.length - 1];
    finals.push({ ...ref.model, position: Array.isArray(p) ? { x: Number(p[0]), y: Number(p[1]) } : { x: Number(p.x), y: Number(p.y) } });
  }
  if (finals.length === 0) return [];
  const selectable = (pendingCharge(state, unitId).selectable_targets ?? []) as string[];
  const owner = Math.trunc(Number(get(unit, 'owner', 0)));
  const out: string[] = [];
  const units = unitsOf(state);
  for (const enemyId of Object.keys(units)) {
    const enemy = units[enemyId] as Dict;
    if (Math.trunc(Number(get(enemy, 'owner', 0))) === owner) continue;
    if (selectable.length > 0 && !selectable.includes(enemyId)) continue;
    let engaged = false;
    for (const fm of finals) {
      for (const em of modelsOf(enemy)) {
        if (!alive(em) || !positioned(em)) continue;
        if (inEngagementRange(fm, em, ENGAGEMENT_RANGE_INCHES)) {
          engaged = true;
          break;
        }
      }
      if (engaged) break;
    }
    if (engaged) out.push(enemyId);
  }
  return out;
}

/** The per-model categories of the charge-move validator (the unit-level ones are judged on the whole move). */
const PER_MODEL = new Set<string>([FAIL.DISTANCE, FAIL.OVERLAP, FAIL.WALL, FAIL.TERRAIN, FAIL.DIRECTION, FAIL.MUST_END_CLOSER, 'UNKNOWN']);

export interface ModelDropCheck {
  ok: boolean;
  errors: CategorizedError[];
}

/**
 * One model dropped during a charge drag (ChargeController._validate_charge_position):
 * the engine's charge-move validator over this model's path alone (`path`
 * from its pre-charge origin to the drop point; give the points as {x, y} —
 * GODOT DEFECT R2 measures [x, y] arrays as 0"), keeping the per-model
 * failures, plus the board edge (issue #87). `targets` default to the pending
 * charge's targets, else its selectable list.
 */
export function chargeModelDrop(ctx: EngineContext, state: State, unitId: string, pathKey: string, path: readonly PathPoint[], targets?: readonly string[]): ModelDropCheck {
  const pend = pendingCharge(state, unitId);
  const tgt = targets ?? (((pend.targets ?? []) as string[]).length > 0 ? (pend.targets as string[]) : ((pend.selectable_targets ?? []) as string[]));
  const v = validateChargeMovementConstraints(chargeEnv(ctx, state), unitId, { [pathKey]: path }, { distance: Number(pend.distance ?? 0), targets: [...tgt] }, Math.trunc(Number(state.meta?.active_player ?? 0)));
  const errors = v.categorized_errors.filter((e) => PER_MODEL.has(e.category));
  const ref = resolveChargePathRef(state, unitId, pathKey);
  if (ref !== null && path.length > 0) {
    const end = path[path.length - 1];
    const pos = chargeModelPos({ position: Array.isArray(end) ? { x: end[0], y: end[1] } : end });
    if (modelOutsideBoard(pos, ref.model, state)) errors.push({ category: 'BOARD', detail: `Model ${str(pathKey)} would end off the battlefield` });
  }
  return { ok: errors.length === 0, errors };
}
