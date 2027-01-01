// 09.04-09.07 move types (11e): RemainStationaryMove.gd (24), NormalMove.gd (32),
// AdvanceMove.gd (44), FallBackMove.gd (136), and the MoveType.gd base (103).
//
// Codex call sites (FallBackMove.gd) go through ctx.codex:
//   select_mode    where_dya_fink_forces_desperate_escape (OrkCodexMovement :64),
//                  forces_desperate_escape (OrkEnhancements11e :65),
//                  corner_the_quarry_source (CustodesAbilities :66),
//                  savage_frenzy_source (SWAbilities11e :67)
//   before_moving  corner_the_quarry_hazard_modifier (:87),
//                  savage_frenzy_hazard_modifier (:88),
//                  desperate_escape_hazard_modifier (OrkEnhancements11e :91),
//                  where_dya_fink_extra_hazard (OrkCodexMovement :100)

import type { Change } from '../../core/diff.ts';
import { truthy } from '../../core/queries.ts';
import { str } from '../../compat/format.ts';
import { checkUnitCoherency, oneGroup } from '../coherency.ts';
import { hazardRolls } from '../battleshock.ts';
import { flag, get, isEmpty, modelsOf, alive, onBattlefield, setFlag, unitOf } from './common.ts';
import type { Dict, EndConditions, Eligibility, ModeSelection, MoveEnv, MoveRng, MoveType } from './common.ts';
import { cannotBeMoved } from '../immobile.ts';

/** MoveType.after_moving_conditions: the universal 03.01 end condition (coherency). */
export function baseAfterMovingConditions(board: Dict, unitId: string): EndConditions {
  const coh = checkUnitCoherency(unitOf(board, unitId), oneGroup(board));
  if (!coh.coherent) return { ok: false, violations: [`unit not in coherency: ${gdArrayStr(coh.offenders)}`] };
  return { ok: true, violations: [] };
}

/** str(Array[String]) as GDScript prints it: ["a", "b"]. */
export function gdArrayStr(a: readonly string[]): string {
  return `[${a.map((s) => `"${s}"`).join(', ')}]`;
}

/** MoveType.take_to_skies_modifier (21.03 / 24.17): -2" for FLY, 0" for FLY HOVER or non-FLY. */
export function takeToSkiesModifier(unit: Dict): number {
  const kw = (get(get(unit, 'meta', {}), 'keywords', []) ?? []) as unknown[];
  if (!kw.includes('FLY')) return 0.0;
  if (kw.includes('HOVER')) return 0.0;
  return -2.0;
}

/** `float(unit.meta.stats.move)` (missing -> 0). */
export function statMove(unit: Dict): number {
  return Number(get(get(get(unit, 'meta', {}), 'stats', {}), 'move', 0));
}

/** Defaults every move type inherits from MoveType.gd. */
export abstract class BaseMoveType implements MoveType {
  abstract readonly id: string;
  abstract readonly displayName: string;
  eligible(_env: MoveEnv, _unitId: string, _board: Dict): Eligibility {
    return { eligible: false, reasons: ['not implemented'] };
  }
  maxDistanceInches(_env: MoveEnv, _unit: Dict, _context: Dict): number {
    return 0.0;
  }
  modeIds(): string[] {
    return [];
  }
  selectMode(_env: MoveEnv, _unitId: string, _board: Dict, _context: Dict = {}): ModeSelection {
    return { mode: '', mandatory: false, available: [] };
  }
  beforeMoving(_env: MoveEnv, _unitId: string, _board: Dict, _rng: MoveRng | null, _context: Dict): Dict {
    return {};
  }
  afterMovingConditions(_env: MoveEnv, unitId: string, board: Dict, _context: Dict): EndConditions {
    return baseAfterMovingConditions(board, unitId);
  }
  afterMovingEffects(_env: MoveEnv, _unitId: string, _context: Dict): Change[] {
    return [];
  }
}

/** On the battlefield and unengaged (Normal / Advance). */
function unengagedOnBattlefield(env: MoveEnv, unitId: string, board: Dict): Eligibility {
  const unit = unitOf(board, unitId);
  if (isEmpty(unit) || !onBattlefield(unit)) return { eligible: false, reasons: ['unit not on the battlefield'] };
  if (env.eng.isUnitEngaged(unitId, board)) return { eligible: false, reasons: ['unit is engaged'] };
  if (cannotBeMoved(env.ctx, unit)) return { eligible: false, reasons: ['Move "-": this unit cannot be moved (02.02)'] };
  return { eligible: true, reasons: [] };
}

/** 09.04 REMAIN STATIONARY. */
export class RemainStationaryMove extends BaseMoveType {
  readonly id = 'remain_stationary';
  readonly displayName = 'Remain Stationary';
  override eligible(_env: MoveEnv, unitId: string, board: Dict): Eligibility {
    if (isEmpty(unitOf(board, unitId))) return { eligible: false, reasons: ['unknown unit'] };
    return { eligible: true, reasons: [] };
  }
  override afterMovingConditions(): EndConditions {
    return { ok: true, violations: [] };
  }
  override afterMovingEffects(_env: MoveEnv, unitId: string): Change[] {
    return [setFlag(unitId, 'remained_stationary', true)];
  }
}

/** 09.05 NORMAL MOVE: max M; unengaged before and after. */
export class NormalMove extends BaseMoveType {
  readonly id = 'normal';
  readonly displayName = 'Normal Move';
  override eligible(env: MoveEnv, unitId: string, board: Dict): Eligibility {
    return unengagedOnBattlefield(env, unitId, board);
  }
  override maxDistanceInches(_env: MoveEnv, unit: Dict): number {
    return statMove(unit);
  }
  override afterMovingConditions(env: MoveEnv, unitId: string, board: Dict, _context: Dict): EndConditions {
    const base = baseAfterMovingConditions(board, unitId);
    if (!base.ok) return base;
    if (env.eng.isUnitEngaged(unitId, board)) return { ok: false, violations: ['unit must end a normal move unengaged'] };
    return { ok: true, violations: [] };
  }
  override afterMovingEffects(_env: MoveEnv, unitId: string): Change[] {
    return [setFlag(unitId, 'moved', true)];
  }
}

/** 09.06 ADVANCE: BEFORE D6; max M + roll; unengaged after; no charge / action afterwards. */
export class AdvanceMove extends BaseMoveType {
  readonly id = 'advance';
  readonly displayName = 'Advance';
  override eligible(env: MoveEnv, unitId: string, board: Dict): Eligibility {
    return unengagedOnBattlefield(env, unitId, board);
  }
  override beforeMoving(_env: MoveEnv, _unitId: string, _board: Dict, rng: MoveRng | null): Dict {
    const roll = rng!.rollD6(1)[0];
    return { advance_roll: roll, dice: [{ context: 'advance_roll', rolls: [roll] }] };
  }
  override maxDistanceInches(_env: MoveEnv, unit: Dict, context: Dict): number {
    return statMove(unit) + Number(get(context, 'advance_roll', 0));
  }
  override afterMovingConditions(env: MoveEnv, unitId: string, board: Dict, _context: Dict): EndConditions {
    const base = baseAfterMovingConditions(board, unitId);
    if (!base.ok) return base;
    if (env.eng.isUnitEngaged(unitId, board)) return { ok: false, violations: ['unit must end an advance unengaged'] };
    return { ok: true, violations: [] };
  }
  override afterMovingEffects(_env: MoveEnv, unitId: string): Change[] {
    return [setFlag(unitId, 'moved', true), setFlag(unitId, 'advanced', true), setFlag(unitId, 'cannot_start_action', true)];
  }
}

/** 09.07 FALL BACK (11e modes ordered_retreat / desperate_escape). */
export class FallBackMove extends BaseMoveType {
  readonly id = 'fall_back';
  readonly displayName = 'Fall Back';
  override eligible(env: MoveEnv, unitId: string, board: Dict): Eligibility {
    const unit = unitOf(board, unitId);
    if (isEmpty(unit) || !onBattlefield(unit)) return { eligible: false, reasons: ['unit not on the battlefield'] };
    if (!env.eng.isUnitEngaged(unitId, board)) return { eligible: false, reasons: ['unit is not engaged'] };
    if (cannotBeMoved(env.ctx, unit)) return { eligible: false, reasons: ['Move "-": this unit cannot be moved (02.02)'] };
    return { eligible: true, reasons: [] };
  }
  override maxDistanceInches(_env: MoveEnv, unit: Dict): number {
    return statMove(unit);
  }
  override modeIds(): string[] {
    return ['ordered_retreat', 'desperate_escape'];
  }
  override selectMode(env: MoveEnv, unitId: string, board: Dict): ModeSelection {
    const unit = unitOf(board, unitId);
    const shocked = truthy(flag(unit, 'battle_shocked', false));
    const c = env.ctx.codex;
    if (
      shocked ||
      truthy(flag(unit, 'effect_cut_em_down', false)) ||
      c.any('where_dya_fink_forces_desperate_escape', env, unitId, board) ||
      c.any('forces_desperate_escape', env, unitId, board) ||
      str(c.first('corner_the_quarry_source', env, unitId, board) ?? '') !== '' ||
      str(c.first('savage_frenzy_source', env, unitId, board) ?? '') !== ''
    ) {
      return { mode: 'desperate_escape', mandatory: true, available: ['desperate_escape'] };
    }
    return { mode: 'ordered_retreat', mandatory: false, available: ['ordered_retreat', 'desperate_escape'] };
  }
  override beforeMoving(env: MoveEnv, unitId: string, board: Dict, rng: MoveRng | null, context: Dict): Dict {
    if (get(context, 'mode', '') !== 'desperate_escape') return {};
    const unit = unitOf(board, unitId);
    let aliveCount = 0;
    for (const m of modelsOf(unit)) if (alive(m)) aliveCount += 1;
    const c = env.ctx.codex;
    let cutMod = truthy(flag(unit, 'effect_cut_em_down_minus1', false)) ? -1 : 0;
    cutMod += c.sum('corner_the_quarry_hazard_modifier', env, unitId, board);
    cutMod += c.sum('savage_frenzy_hazard_modifier', env, unitId, board);
    const wkMod = Math.trunc(c.sum('desperate_escape_hazard_modifier', env, unitId, board));
    if (wkMod !== 0) env.ctx.logger.info(`FallBackMove: Wimp-kickaz — ${wkMod} to ${unitId}'s desperate escape hazard rolls (the Nobz are riled up)`);
    cutMod += wkMod;
    const hz: Dict = hazardRolls(unit, aliveCount, rng!, cutMod);
    const wdyf = (c.first('where_dya_fink_extra_hazard', env, unitId, board) ?? {}) as Dict;
    const extraCount = Math.trunc(Number(get(wdyf, 'count', 0)));
    if (extraCount > 0) {
      const extra = hazardRolls(unit, extraCount, rng!, Math.trunc(Number(wdyf.modifier)) + cutMod);
      hz.extra_rolls = extra.rolls;
      hz.extra_failures = extra.failures;
      hz.extra_modifier = Math.trunc(Number(wdyf.modifier));
      hz.rolls = [...hz.rolls, ...extra.rolls];
      hz.failures = Math.trunc(hz.failures) + Math.trunc(extra.failures);
      hz.mortal_wounds = Math.trunc(hz.mortal_wounds) + Math.trunc(extra.mortal_wounds);
    }
    return {
      hazard: hz,
      mortal_wounds: hz.mortal_wounds,
      can_move_through_enemies: true,
      dice: [{ context: 'desperate_escape_hazard', rolls: hz.rolls }],
    };
  }
  override afterMovingConditions(env: MoveEnv, unitId: string, board: Dict, _context: Dict): EndConditions {
    const base = baseAfterMovingConditions(board, unitId);
    if (!base.ok) return base;
    if (env.eng.isUnitEngaged(unitId, board)) return { ok: false, violations: ['unit must end a fall-back move unengaged'] };
    return { ok: true, violations: [] };
  }
  override afterMovingEffects(_env: MoveEnv, unitId: string, context: Dict): Change[] {
    const fx = [setFlag(unitId, 'moved', true), setFlag(unitId, 'fell_back', true), setFlag(unitId, 'cannot_start_action', true)];
    if (get(context, 'mode', '') === 'desperate_escape') fx.push(setFlag(unitId, 'pending_battleshock_roll', true));
    return fx;
  }
}
