// 11.02 / 11.04 CHARGE move type (11e): scripts/rules/movetypes/ChargeMove11e.gd (201).
//
// Codex call sites: blocks_charge (CustodesAbilities, :48); the advance /
// fall-back-and-charge overrides come from src/effects (EffectPrimitives).
// FactionAbilityManager.unit_has_adrenaline_junkies is a 10e rule: it returns
// false at edition 11, so it is not consulted here.

import type { Change } from '../../core/diff.ts';
import { truthy } from '../../core/queries.ts';
import { godotDefect } from '../../engine/defects.ts';
import { str } from '../../compat/format.ts';
import { hasEffectAdvanceAndCharge, hasEffectFallBackAndCharge } from '../../effects/query.ts';
import { BaseMoveType, baseAfterMovingConditions } from './basic.ts';
import { alive, distPx, flag, get, groupIds, isEmpty, modelsOf, onBattlefield, ownerOf, positioned, setFlag, unitOf, unitsOf, PX_PER_INCH } from './common.ts';
import type { Dict, EndConditions, Eligibility, MoveEnv, MoveRng } from './common.ts';
import { cannotBeMoved } from '../immobile.ts';

/** ChargeMove11e.WITHIN_TOLERANCE_INCHES (= ChargePhase.MOVEMENT_CAP_EPSILON). */
export const CHARGE_WITHIN_TOLERANCE_INCHES = 0.02;

/** ChargeMove11e.selectable_distance_ceiling(roll): min(12, roll) (11.04; engagement range does not extend it). */
export function selectableDistanceCeiling(roll: number): number {
  return Math.min(12.0, roll);
}

/** ChargeMove11e._unit_group_models: every model of the Attached unit headed by unit_id. */
export function chargeGroupModels(unitId: string, board: Dict): Dict[] {
  const out: Dict[] = [];
  for (const gid of groupIds(unitId, board)) out.push(...modelsOf(unitOf(board, gid)));
  return out;
}

/** ChargeMove11e._closest_enemy_inches (INF when none). */
export function closestEnemyInches(unitId: string, board: Dict): number {
  const unit = unitOf(board, unitId);
  const owner = ownerOf(unit);
  const group = chargeGroupModels(unitId, board);
  let best = Infinity;
  const units = unitsOf(board);
  for (const otherId of Object.keys(units)) {
    const other = units[otherId];
    if (ownerOf(other) === owner) continue;
    for (const um of group) {
      if (!alive(um) || !positioned(um)) continue;
      for (const em of modelsOf(other)) {
        if (!alive(em) || !positioned(em)) continue;
        best = Math.min(best, distPx(um, em) / PX_PER_INCH);
      }
    }
  }
  return best;
}

/** ChargeMove11e._targets_within(unit_id, board, max_inches): enemy unit ids (board order) within max + 0.02". */
export function chargeTargetsWithin(unitId: string, board: Dict, maxInches: number): string[] {
  const unit = unitOf(board, unitId);
  const owner = ownerOf(unit);
  const group = chargeGroupModels(unitId, board);
  const out: string[] = [];
  const units = unitsOf(board);
  for (const otherId of Object.keys(units)) {
    const other = units[otherId];
    if (ownerOf(other) === owner) continue;
    let found = false;
    for (const um of group) {
      if (found || !alive(um) || !positioned(um)) continue;
      for (const em of modelsOf(other)) {
        if (!alive(em) || !positioned(em)) continue;
        if (distPx(um, em) / PX_PER_INCH <= maxInches + CHARGE_WITHIN_TOLERANCE_INCHES) {
          out.push(otherId);
          found = true;
          break;
        }
      }
    }
  }
  return out;
}

export class ChargeMove extends BaseMoveType {
  readonly id = 'charge';
  readonly displayName = 'Charge';

  override eligible(env: MoveEnv, unitId: string, board: Dict): Eligibility {
    const unit = unitOf(board, unitId);
    if (isEmpty(unit) || !onBattlefield(unit)) return { eligible: false, reasons: ['unit not on the battlefield'] };
    if (env.eng.isUnitEngaged(unitId, board)) return { eligible: false, reasons: ['engaged units cannot declare a charge'] };
    if (cannotBeMoved(env.ctx, unit)) return { eligible: false, reasons: ['Move "-": this unit cannot be moved (02.02)'] };
    if (truthy(flag(unit, 'turbo_boosted', false))) return { eligible: false, reasons: ['turbo boost locks charging this turn'] };
    if (truthy(flag(unit, 'ork11e_grab_it_no_charge', false))) return { eligible: false, reasons: ['GRAB IT: not eligible to declare a charge this turn'] };
    // GODOT DEFECT R5 (not copied): Godot asks CustodesAbilities only; the merged hook also
    // carries SMAbilitiesC PURGATION RUN, so an SM implementation would block here too.
    // GODOT DEFECT R5 kept per site: ChargeMove11e.gd:48 consults CustodesAbilities only (not SMAbilitiesC).
    if (env.ctx.codex.anyOf('blocks_charge', ['CustodesAbilities'], env, unit)) return { eligible: false, reasons: ['Mobile Hunter: not eligible to declare a charge this turn'] };
    // GODOT DEFECT R5 fixed (!godotDefect): every module's blocks_charge, as RulesEngine.eligible_to_charge / ChargePhase
    // ask (SM PURGATION RUN: "not eligible to declare a charge until the end of the turn").
    if (!godotDefect(env.ctx, 'R5') && env.ctx.codex.any('blocks_charge', env, unit)) return { eligible: false, reasons: ['PURGATION RUN: not eligible to declare a charge until the end of the turn'] };
    // Adrenaline Junkies: false at 11e (FactionAbilityManager.gd:965).
    const afterAdvance = hasEffectAdvanceAndCharge(unit, env);
    const afterFallBack = hasEffectFallBackAndCharge(unit, env);
    const advanced = truthy(flag(unit, 'advanced', false));
    const fellBack = truthy(flag(unit, 'fell_back', false));
    if (advanced && !afterAdvance) return { eligible: false, reasons: ['advanced or fell back this turn'] };
    if (fellBack && !afterFallBack) return { eligible: false, reasons: ['advanced or fell back this turn'] };
    if (truthy(flag(unit, 'cannot_charge', false))) {
      const overridden = (advanced && afterAdvance) || (fellBack && afterFallBack);
      if (!overridden) return { eligible: false, reasons: ['unit cannot charge (action/disembark lock, 16.01/18.04)'] };
    }
    if (closestEnemyInches(unitId, board) > 12.0) return { eligible: false, reasons: ['no enemy unit within 12"'] };
    return { eligible: true, reasons: [] };
  }

  /** BEFORE MOVING (11.02 step 2): 2D6, then the targets within min(12, roll). */
  override beforeMoving(_env: MoveEnv, unitId: string, board: Dict, rng: MoveRng | null): Dict {
    const dice = rng!.rollD6(2);
    const roll = dice[0] + dice[1];
    return { charge_roll: roll, dice: [{ context: 'charge_roll', rolls: dice }], selectable_targets: chargeTargetsWithin(unitId, board, selectableDistanceCeiling(roll)) };
  }

  override maxDistanceInches(_env: MoveEnv, _unit: Dict, context: Dict): number {
    return Number(get(context, 'charge_roll', 0));
  }

  /** AFTER MOVING (11.04): engaged with every target, with no non-target enemy; coherency. */
  override afterMovingConditions(env: MoveEnv, unitId: string, board: Dict, context: Dict): EndConditions {
    const base = baseAfterMovingConditions(board, unitId);
    if (!base.ok) return base;
    const targets = (get(context, 'charge_targets', []) ?? []) as unknown[];
    const unit = unitOf(board, unitId);
    const owner = ownerOf(unit);
    for (const tid of targets) {
      const t = unitOf(board, str(tid));
      if (isEmpty(t) || !env.eng.checkUnitsInEngagementRange(unit, t, board)) {
        return { ok: false, violations: [`charge move must end engaged with every charge target (${str(tid)})`] };
      }
    }
    const units = unitsOf(board);
    for (const otherId of Object.keys(units)) {
      if (otherId === unitId || targets.includes(otherId)) continue;
      const other = units[otherId];
      if (ownerOf(other) === owner) continue;
      if (env.eng.checkUnitsInEngagementRange(unit, other, board)) {
        return { ok: false, violations: [`charge move ended engaged with a non-target unit (${otherId})`] };
      }
    }
    return { ok: true, violations: [] };
  }

  override afterMovingEffects(_env: MoveEnv, unitId: string): Change[] {
    return [setFlag(unitId, 'charged_this_turn', true), setFlag(unitId, 'fights_first', true)];
  }
}
