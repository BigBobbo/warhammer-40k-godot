// MovementPhase.gd reactive prompts after a move (lines 1735-1810, 5158-5641):
//   * FIRE OVERWATCH per move / set-up (P2-88): 10e only — at 11e (15.08)
//     it is offered once, in the movement_phase_end window (end.ts). The
//     check only logs, as Godot.
//   * KRUMP AND RUN / ON TO DA NEXT (OA-8) and MORE GITZ OVER 'ERE! /
//     CONNIVING RUNTS (OA-42): 10e Ork faction rows — the gates are ported;
//     when one can trigger, the reaction is UnportedRuleError (no 11e list).
//   * SCATTER! (OA-42, the Grot Tanks ability; Godot has no edition gate):
//     ported — the offer, USE / DECLINE_SCATTER and the reactive 6" move.

import type { Change } from '../../core/diff.ts';
import type { ProcessResult } from '../../core/registry.ts';
import { str as gdStr } from '../../compat/format.ts';
import { findFactionStratagemByName, getStratagem } from '../../stratagems/registry.ts';
import { canUseStratagem } from '../../stratagems/validate.ts';
import { hasScatter, isScatterUsedThisTurn, markScatterUsedThisTurn } from '../../abilities/unit.ts';
import { UnitStatus } from '../../state/schema.ts';
import { pivotValueForUnit } from '../../rules/movement.ts';
import { cloneStructured } from '../../core/structured-clone.ts';
import { currentPlayer, getUnit, isUnitDestroyedCheck } from '../base.ts';
import { unported } from '../unported.ts';
import { logPhase, result } from './context.ts';
import type { MCtx } from './context.ts';
import { ml, putMove, setMl } from './local.ts';
import type { Dict } from './local.ts';
import { isUnitEngagedForPlayer, modelPos, posDict } from './geometry.ts';
import { unitCenter } from './reactive-normal.ts';
import { requestDeferredObjectiveCheck, restoreMovePositions, stageMovePositions, withEnemyEndedMove } from './moves.ts';

const truthy = (v: unknown): boolean => v !== undefined && v !== null && v !== false && v !== 0 && v !== '';
/** Measurement.px_to_inches. */
const pxToInches = (px: number): number => px / 40.0;

const CODEX = '3 Codex: Orks (Z1/Z2)';

/** MovementPhase._check_fire_overwatch_opportunity: no per-move offer at 11e (15.08). Returns triggered. */
export function checkFireOverwatchOpportunity(m: MCtx, unitId: string, trigger: string): boolean {
  const name = gdStr(getUnit(m.state, unitId).meta?.name ?? unitId);
  logPhase(m, () => `[11e 15.08] no per-move Fire Overwatch offer (${name}, ${trigger}) — it is offered at the end of the opponent's Movement phase`);
  return false;
}

/** MovementPhase._check_krump_and_run_opportunity: the faction row lookup; a usable row is codex. */
export function checkKrumpAndRunOpportunity(m: MCtx, fellBackUnitId: string, _changes: readonly Change[]): boolean {
  const defender = currentPlayer(m.state) === 1 ? 2 : 1;
  for (const candidate of ['Krump and Run', 'On to da Next', "Where D'ya Fink You're Going?"]) {
    const id = findFactionStratagemByName(m.ctx, m.state, defender, candidate);
    if (id === '') continue;
    if (m.ctx.codex.any('handles', { ctx: m.ctx, state: m.state }, getStratagem(m.ctx, m.state, id))) continue;
    if (!canUseStratagem(m.ctx, m.state, defender, id).can_use) return false;
    return unported(CODEX, `MovementPhase._check_krump_and_run_opportunity (${candidate})`, `P${defender} after ${fellBackUnitId} fell back`);
  }
  return false;
}

/**
 * MovementPhase._check_scatter_opportunity(trigger_unit_id, temp_snapshot) (MovementPhase.gd:5386, OA-42, no edition gate):
 * after an enemy unit ends a Normal / Advance / Fall Back move, a defending unit with the Scatter! ability (Grot Tanks;
 * free, once per turn per unit), deployed, not destroyed, not engaged, not battle-shocked and whose centre is within 9"
 * of the moved unit's centre (the post-move positions) is offered a reactive 6" Normal move. The MORE GITZ OVER 'ERE! /
 * CONNIVING RUNTS stratagem routes are 10e detachment rows (no 11e list carries them): still unported when usable.
 * Opens the decision (phase locals _awaiting_scatter / _scatter_player / _scatter_eligible_units /
 * _scatter_trigger_unit_id, MovementPhase.scatter_opportunity -> decision_required 'scatter'); returns the result
 * extras (trigger_scatter ...) or null when nothing is eligible.
 */
export function checkScatterOpportunity(m: MCtx, triggerUnitId: string, changes: readonly Change[]): Dict | null {
  const defender = currentPlayer(m.state) === 1 ? 2 : 1;
  for (const candidate of ["More Gitz Over 'Ere!", 'Conniving Runts']) {
    const id = findFactionStratagemByName(m.ctx, m.state, defender, candidate);
    if (id !== '' && canUseStratagem(m.ctx, m.state, defender, id).can_use) return unported(CODEX, `MovementPhase._check_scatter_opportunity (${candidate})`, `after ${triggerUnitId} moved`);
  }
  // Godot reads the post-move snapshot (temp_snapshot): the move's changes staged on the state while checking
  const staged = stageMovePositions(m.state, changes);
  const eligible: Dict[] = [];
  let triggerName = triggerUnitId;
  try {
    const trigger = getUnit(m.state, triggerUnitId);
    triggerName = gdStr(trigger.meta?.name ?? triggerUnitId);
    const triggerPos = unitCenter(trigger);
    if (triggerPos === null) return null;
    const units = (m.state.units ?? {}) as Dict;
    for (const uid of Object.keys(units)) {
      const u = units[uid] as Dict;
      if (Math.trunc(Number(u.owner ?? 0)) !== defender || isUnitDestroyedCheck(u) || (u.status ?? 0) != UnitStatus.DEPLOYED) continue;
      // Route A: the Scatter! ability (free, once per turn per unit)
      if (!(hasScatter(m.state, uid) && !isScatterUsedThisTurn(m.state, uid))) continue;
      if (isUnitEngagedForPlayer(m.state, uid, defender)) continue;
      if (truthy(u.flags?.battle_shocked) || truthy(u.status_effects?.battle_shocked)) continue;
      const unitPos = unitCenter(u);
      if (unitPos === null) continue;
      const distInches = pxToInches(Math.hypot(unitPos.x - triggerPos.x, unitPos.y - triggerPos.y));
      if (distInches > 9.0) continue;
      const unitName = gdStr(u.meta?.name ?? uid);
      eligible.push({ unit_id: uid, unit_name: unitName, via_stratagem: false, strat_id: '', strat_name: '' });
      m.ctx.logger.info(() => `MovementPhase: OA-42 Scatter! — ${unitName} is eligible (${distInches.toFixed(1)}" from trigger unit)`);
    }
  } finally {
    restoreMovePositions(staged);
  }
  if (eligible.length === 0) return null;
  setMl(m.tx, '_awaiting_scatter', true);
  setMl(m.tx, '_scatter_player', defender);
  setMl(m.tx, '_scatter_eligible_units', cloneStructured(eligible) as unknown[]);
  setMl(m.tx, '_scatter_trigger_unit_id', triggerUnitId);
  logPhase(m, () => `SCATTER! available for Player ${defender} (${eligible.length} eligible units) after ${triggerName} moved within 9"`);
  m.ctx.logger.info(() => `MovementPhase: OA-42 Scatter! opportunity — Player ${defender} has ${eligible.length} eligible units`);
  m.tx.emit({ type: 'decision_required', kind: 'scatter', player: defender, data: { eligible_units: cloneStructured(eligible), trigger_unit_id: triggerUnitId } });
  return { trigger_scatter: true, awaiting_scatter: true, scatter_player: defender, scatter_eligible_units: cloneStructured(eligible), scatter_trigger_unit_id: triggerUnitId };
}

/** MovementPhase._validate_use_scatter (MovementPhase.gd:5491). */
export function validateUseScatter(m: MCtx, action: Dict): { valid: boolean; errors: string[] } {
  const l = ml(m.state);
  if (!l._awaiting_scatter) return { valid: false, errors: ['Not awaiting Scatter! decision'] };
  const unitId = gdStr((action.payload as Dict | undefined)?.unit_id ?? '');
  if (unitId === '') return { valid: false, errors: ['No unit specified for Scatter!'] };
  if (!((l._scatter_eligible_units ?? []) as Dict[]).some((e) => gdStr(e.unit_id) === unitId)) return { valid: false, errors: [`Unit ${unitId} is not eligible for Scatter!`] };
  return { valid: true, errors: [] };
}

/**
 * MovementPhase._process_use_scatter (MovementPhase.gd:5516): the Scatter! ability is marked used this turn and the
 * unit gets a reactive Normal move of up to 6" (its active move: mode NORMAL, locked, is_reactive_move,
 * reactive_source 'scatter'); _reactive_move_owner is the defender while it moves. (The MORE GITZ / CONNIVING RUNTS
 * entries — via_stratagem — are 10e rows: none is ever eligible here, see checkScatterOpportunity.)
 */
export function processUseScatter(m: MCtx, action: Dict): ProcessResult {
  const l = ml(m.state);
  const unitId = gdStr((action.payload as Dict | undefined)?.unit_id ?? '');
  const player = Math.trunc(Number(l._scatter_player ?? 0));
  const unit = getUnit(m.state, unitId);
  const unitName = gdStr(unit.meta?.name ?? unitId);
  const entry = ((l._scatter_eligible_units ?? []) as Dict[]).find((e) => gdStr(e.unit_id) === unitId);
  if (entry && truthy(entry.via_stratagem)) return unported(CODEX, `MovementPhase._process_use_scatter (${gdStr(entry.strat_name)})`, `${unitId}`);
  markScatterUsedThisTurn(m.state, m.tx, unitId);
  const moveCap = 6.0;
  logPhase(m, () => `Player ${player} uses SCATTER! — ${unitName} can make a ${moveCap.toFixed(0)}" Normal move!`);
  m.ctx.logger.info(() => `MovementPhase: OA-42 Scatter! activated — ${unitName} (Player ${player}) gets ${moveCap.toFixed(0)}" Normal move`);
  setMl(m.tx, '_scatter_unit_id', unitId);
  setMl(m.tx, '_reactive_move_owner', player);
  const original: Dict = {};
  const rotations: Dict = {};
  for (const model of (unit.models ?? []) as Dict[]) {
    if (!(model.alive ?? true)) continue;
    const key = `${unitId}:${gdStr(model.id ?? '')}`;
    original[key] = model.position === null || model.position === undefined ? null : posDict(modelPos(model));
    rotations[key] = model.rotation ?? 0.0;
  }
  putMove(m.tx, unitId, {
    mode: 'NORMAL',
    mode_locked: true,
    completed: false,
    move_cap_inches: moveCap,
    advance_roll: 0,
    model_moves: [],
    staged_moves: [],
    original_positions: original,
    original_rotations: rotations,
    model_distances: {},
    dice_rolls: [],
    battle_shocked: false,
    pivot_value: pivotValueForUnit(unit),
    pivot_cost_applied: false,
    group_moves: [],
    group_selection: [],
    group_formation: {},
    is_reactive_move: true,
    reactive_source: 'scatter',
  });
  m.tx.emit({ type: 'phase_signal', name: 'unit_move_begun', data: { unit_id: unitId, mode: 'NORMAL' } });
  setMl(m.tx, '_awaiting_scatter', false);
  setMl(m.tx, '_scatter_eligible_units', []);
  setMl(m.tx, '_scatter_trigger_unit_id', '');
  return result(true, [], '', { scatter_used: true, scatter_unit_id: unitId, scatter_player: player, scatter_move_cap: moveCap });
}

/** MovementPhase._process_decline_scatter (MovementPhase.gd:5612): then the enemy_ended_move window. */
export function processDeclineScatter(m: MCtx): ProcessResult {
  const player = Math.trunc(Number(ml(m.state)._scatter_player ?? 0));
  logPhase(m, () => `Player ${player} declined SCATTER!`);
  m.ctx.logger.info(() => `MovementPhase: OA-42 Scatter! DECLINED by Player ${player}`);
  setMl(m.tx, '_awaiting_scatter', false);
  setMl(m.tx, '_scatter_player', 0);
  setMl(m.tx, '_scatter_eligible_units', []);
  setMl(m.tx, '_scatter_trigger_unit_id', '');
  setMl(m.tx, '_scatter_unit_id', '');
  return withEnemyEndedMove(m, result(true, []));
}

/**
 * MovementPhase._process_confirm_unit_move's Scatter! tail (MovementPhase.gd:3768-3784): the reactive state is
 * cleared, the unit is marked moved (a Normal move: it can still shoot and charge), then the enemy_ended_move window.
 */
export function confirmScatterMove(m: MCtx, unitId: string, md: Dict, changes: Change[]): ProcessResult {
  setMl(m.tx, '_reactive_move_owner', 0);
  setMl(m.tx, '_scatter_unit_id', '');
  changes.push({ op: 'set', path: `units.${unitId}.flags.moved`, value: true });
  logPhase(m, () => `OA-42: Scatter! reactive move completed for ${unitId}`);
  m.ctx.logger.info(() => `MovementPhase: OA-42 Scatter! move completed for ${unitId} — reactive state cleared`);
  md.completed = true;
  putMove(m.tx, unitId, md);
  m.tx.emit({ type: 'phase_signal', name: 'unit_move_confirmed', data: { unit_id: unitId, mode: 'NORMAL', models_moved: ((md.model_moves ?? []) as unknown[]).length } });
  requestDeferredObjectiveCheck(m);
  return withEnemyEndedMove(m, result(true, changes));
}
