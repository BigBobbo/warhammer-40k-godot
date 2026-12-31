// phases/ChargePhase.gd (checklist 2.14) as a PhaseHandler wrapped with the
// stratagem-window framework (withStratagemWindows). 11th edition only (plan
// §10.1): the 10e branches (per-charge Heroic Intervention, Charge-phase Fire
// Overwatch, 10e roll verdicts) are not ported; their entry points refuse or
// throw UnportedRuleError where Godot would reach them.
//
// Godot members -> state.phase_state.charge (same names, ChargeLocal). A
// process function works on a copy (`Run.l`) and commits the changed fields as
// diffs before anything that re-reads the section (window opening, a phase
// completion) and at the end of the action.
//
// Differences from Godot, on purpose:
//   * pending_charges[uid].declared_at: Godot's wall-clock stamp (used only as
//     part of the Combat Embarkation dedupe key, ChargePhase.gd:600) is the
//     declaration counter phase_state.charge._declaration_seq. The failure
//     records' `timestamp` takes the same counter (no wall clock in the engine).
//   * GODOT DEFECT Y5-3 (copied): MissionManager.call_deferred("check_all_objectives",
//     false) after a charge move (ChargePhase.gd:1498) runs at the start of the next action the phase
//     processes (Godot: the next idle frame, i.e. after the move's hash point and
//     before the next action), flag phase_state.charge._deferred_objective_check.
//   * GODOT DEFECT Y5-1 (not copied): _validate_apply_charge_move writes the 11e
//     post-roll target selection into pending_charges during VALIDATION
//     (ChargePhase.gd:457); here validation is read-only and process re-applies
//     the same selection first.
//   * Signals -> engine events (dice_rolled, charge_resolved, decision_required,
//     phase_signal); GameEventLog lines -> logger.info.
//   * Window diffs of synchronous (AI) decisions are applied once, when the use
//     happens (src/engine/windows); they are not repeated in the result.
//
// Codex sites (83 Godot lines) go through ctx.codex: charge_roll_bonus,
// fervour_bonus, roll_bonus, charge_roll_modifier, charge_reroll_source,
// blocks_charge, on_charge_move_ended; the Custodes charge_phase_start /
// charge_phase_end windows are opened as Godot does (their offers come from the
// stratagem layer); SELFLESS SERVICE's follow-up throws UnportedRuleError (Z3/Z4).

import type { Change } from '../../core/diff.ts';
import { owned } from '../../core/diff.ts';
import { gameLog } from '../../core/game-log.ts';
import { completePhase } from '../../core/phase-machine.ts';
import type { Action, EngineContext, PhaseHandler, ProcessResult, State, Validation } from '../../core/registry.ts';
import type { Tx } from '../../core/tx.ts';
import { gdFormat, str } from '../../compat/format.ts';
import { Phase } from '../../state/schema.ts';
import { CHARGE_DEFAULT } from '../state.generated.ts';
import type { ChargeLocal } from '../state.generated.ts';
import { SeedSource } from '../../rng/seeds.ts';
import { clone, currentPlayer, getUnit, isEmpty, local, payloadRngSeed, setLocal, setupPhaseHandler, unitsForPlayer } from '../base.ts';
import type { Dict } from '../base.ts';
import { unported } from '../unported.ts';
import { godotDefect } from '../../engine/defects.ts';
import { consumeWindowDiffs, finishWindowFollowup, openStratagemWindow, windowCtx, windowError, withStratagemWindows } from '../../engine/windows/index.ts';
import type { WindowCtx, WindowPhaseSpec } from '../../engine/windows/index.ts';
import { onPhaseEnd as stratagemsOnPhaseEnd } from '../../stratagems/effects.ts';
import { onPhaseEnd as uamOnPhaseEnd, onPhaseStart as uamOnPhaseStart } from '../../abilities/unit.ts';
import { useStratagem } from '../../stratagems/use.ts';
import { canUseStratagem } from '../../stratagems/validate.ts';
import { isAttachedUnitEngaged, stratagemRules } from '../../stratagems/deps.ts';
import { executeCommandReroll, isCommandRerollAvailable } from '../../stratagems/core/shooting-command.ts';
import { executeTankShock, heroicInterventionEligibleUnits11e, isHeroicInterventionAvailable, isTankShockAvailable, tankShockEligibleTargets } from '../../stratagems/core/charge-fight.ts';
import { isAttachedCharacter } from '../../rules/attached.ts';
import { ChargeMove, chargeTargetsWithin, selectableDistanceCeiling } from '../../rules/movetypes/charge-move.ts';
import { chargeBodyguardDelta, chargeModelIndex, chargeModelPos, pathEnd, resolveChargePathRef, validateChargeMovementConstraints, FAIL, MOVEMENT_CAP_EPSILON } from '../../rules/charge.ts';
import type { ChargeMoveValidation, PathPoint } from '../../rules/charge.ts';
import { attachedCharacterIds } from '../../rules/attached.ts';
import { checkAllObjectives } from '../../missions/control.ts';
import { applyMortalWounds } from '../../damage/mortal-wounds.ts';
import { rideAlong } from '../../rules/ride-along.ts';
import { nearestFreeSpot } from '../../geometry/measure.ts';
import { toIn, toPx } from '../../compat/f32.ts';
import { geomModel } from '../setup/placement.ts';
import {
  boardingRampsChargeBonus,
  canUnitCharge,
  chargeEnv,
  chargeRerollAbilityName,
  chargeRollNeedText,
  closestHiTarget11e,
  eligibleTargetsForUnit,
  withChargeQueryScope,
  getEffectPlusCharge,
  hasAbilityChargeReroll,
  isChargeRollSufficient,
  isHeroicInterventionRollSufficient,
  isTargetWithinChargeRange,
  minDistanceToAnyTarget,
  perTargetChargeRequirements,
  targetNames,
  unitHasSpikedRam,
  unitName,
} from './queries.ts';

const S = 'charge';
const PHASE = Phase.CHARGE;

/** The Charge phase's phase_state section: ChargeLocal plus the counters this port adds. */
export interface ChargeSection extends ChargeLocal {
  /** Declarations (and failure records) so far this phase: replaces Godot's wall-clock declared_at / timestamp. */
  _declaration_seq?: number;
  /** MissionManager.call_deferred("check_all_objectives", false) pending (ChargePhase.gd:1498). */
  _deferred_objective_check?: boolean;
}

export const CHARGE_ACTIONS = [
  'SELECT_CHARGE_UNIT',
  'DECLARE_CHARGE',
  'CHARGE_ROLL',
  'APPLY_CHARGE_MOVE',
  'COMPLETE_UNIT_CHARGE',
  'SKIP_CHARGE',
  'END_CHARGE',
  'USE_ABILITY_REROLL',
  'DECLINE_ABILITY_REROLL',
  'USE_COMMAND_REROLL',
  'DECLINE_COMMAND_REROLL',
  'USE_FIRE_OVERWATCH',
  'DECLINE_FIRE_OVERWATCH',
  'USE_HEROIC_INTERVENTION',
  'DECLINE_HEROIC_INTERVENTION',
  'HEROIC_INTERVENTION_CHARGE_ROLL',
  'APPLY_HEROIC_INTERVENTION_MOVE',
  'ABORT_HEROIC_INTERVENTION_MOVE',
  'USE_TANK_SHOCK',
  'DECLINE_TANK_SHOCK',
  'USE_STRATAGEM',
  'END_SHOOTING',
] as const;

export const chargeLocal = (state: State): ChargeSection => ({ ...CHARGE_DEFAULT, ...local<ChargeSection>(state, S) });

const hasOwn = (o: unknown, k: string): boolean => o !== null && typeof o === 'object' && Object.prototype.hasOwnProperty.call(o, k);
const payloadOf = (a: Action): Dict => (a.payload !== null && typeof a.payload === 'object' && !Array.isArray(a.payload) ? (a.payload as Dict) : {});
const ownerOf = (u: Dict, dflt = 0): number => Math.trunc(Number(u.owner ?? dflt));
const ptX = (p: PathPoint): number => (Array.isArray(p) ? Number(p[0]) : Number(p.x));
const ptY = (p: PathPoint): number => (Array.isArray(p) ? Number(p[1]) : Number(p.y));

// ── the per-action run ────────────────────────────────────────────────

interface Run {
  ctx: EngineContext;
  state: State;
  tx: Tx;
  w: WindowCtx;
  l: ChargeSection;
  committed: { [field: string]: string };
  /** The phase completed inside this action: the section is gone, nothing more is written. */
  closed: boolean;
}

function begin(ctx: EngineContext, state: State, tx: Tx, w?: WindowCtx): Run {
  const l = clone(chargeLocal(state)) as ChargeSection;
  const committed: { [field: string]: string } = {};
  for (const k of Object.keys(l)) committed[k] = JSON.stringify((l as Dict)[k]);
  return { ctx, state, tx, w: w ?? windowCtx(ctx, state, tx, CHARGE_WINDOW_SPEC), l, committed, closed: false };
}

/** Write every field of the working copy that changed since the last commit. */
function commit(r: Run): void {
  if (r.closed || !hasOwn(r.state.phase_state, S)) return;
  const changes: Change[] = [];
  for (const k of Object.keys(r.l)) {
    const j = JSON.stringify((r.l as Dict)[k]);
    if (j === undefined) continue;
    if (r.committed[k] !== j) {
      changes.push(setLocal(S, k, owned(JSON.parse(j))));
      r.committed[k] = j;
    }
  }
  if (changes.length > 0) r.tx.apply('phase_local', changes);
}

function logPhase(r: Run | { ctx: EngineContext }, message: string, level = 'INFO'): void {
  r.ctx.logger.info(() => `[${PHASE}][${level}] ${message}`);
}

function info(r: Run, message: string): void {
  r.ctx.logger.info(message);
}

/** GameEventLog.add_player_entry(player, text): the player-facing Game Log line (core gameLog: a game_log event), logged as before. */
function eventLog(r: Run, player: number, text: string): void {
  gameLog(r.ctx, player, text, () => `GameEventLog P${player}: ${text}`);
}

/** ChargePhase.create_result(success, changes, error, additional_data). */
function result(success: boolean, changes: Change[] = [], error = '', extra: Dict = {}): ProcessResult {
  if (!success) return { success: false, error, phase: PHASE };
  return { success: true, changes, phase: PHASE, ...extra };
}

/** emit_signal("phase_completed") inside process_action: commit, then the core completes the phase now. */
function emitPhaseCompleted(r: Run): void {
  commit(r);
  r.closed = true;
  completePhase(r.ctx, r.state, r.tx);
}

function openWindow(r: Run, player: number, windowId: string, wctx: Dict, resume: string): boolean {
  commit(r);
  const opened = openStratagemWindow(r.w, player, windowId, wctx, resume);
  // The window may have written nothing to phase_state.charge; re-read nothing.
  return opened;
}

/** The pending deferred objective check (Godot's next idle frame) runs now. */
function runDeferred(r: Run): void {
  if (!r.l._deferred_objective_check) return;
  r.l._deferred_objective_check = false;
  commit(r);
  const res = checkAllObjectives(r.state, r.ctx, { phaseEnd: false });
  r.tx.apply('deferred', res.changes);
  for (const e of res.events) r.tx.emit(e);
}

const env = (r: Run): ReturnType<typeof chargeEnv> => chargeEnv(r.ctx, r.state);

// ── validation ─────────────────────────────────────────────────────────

const ok = (): Validation => ({ valid: true, errors: [] });
const bad = (...errors: string[]): Validation => ({ valid: false, errors });

function validate(ctx: EngineContext, state: State, action: Action): Validation {
  const l = chargeLocal(state);
  const type = str(action.type ?? '');
  const unitId = str(action.actor_unit_id ?? '');
  const cp = currentPlayer(state);
  const e = chargeEnv(ctx, state);
  switch (type) {
    case 'SELECT_CHARGE_UNIT': {
      if (unitId === '') return bad('Missing actor_unit_id');
      const unit = getUnit(state, unitId);
      if (isEmpty(unit)) return bad('Unit not found');
      if ((unit.owner ?? 0) != cp) return bad('Unit does not belong to active player');
      if (!canUnitCharge(e, unit, cp)) return bad('Unit cannot charge');
      if (l.completed_charges.includes(unitId)) return bad('Unit has already charged this phase');
      return ok();
    }
    case 'DECLARE_CHARGE':
      return validateDeclare(ctx, state, action);
    case 'CHARGE_ROLL': {
      if (unitId === '') return bad('Missing actor_unit_id');
      if (!hasOwn(l.pending_charges, unitId)) return bad('No charge declared for unit');
      if (l.awaiting_ability_reroll || l.awaiting_reroll_decision) return bad('Awaiting re-roll decision');
      if (l.awaiting_fire_overwatch) return bad('Awaiting Fire Overwatch decision');
      if (hasOwn(l.pending_charges[unitId], 'distance')) return bad('Charge roll already made for this unit');
      return ok();
    }
    case 'APPLY_CHARGE_MOVE':
      return validateApplyChargeMove(ctx, state, action);
    case 'COMPLETE_UNIT_CHARGE':
      if (unitId === '') return bad('Missing actor_unit_id');
      if (unitId !== l.current_charging_unit) return bad('Unit is not currently charging');
      return ok();
    case 'SKIP_CHARGE': {
      if (unitId === '') return bad('Missing actor_unit_id');
      if (isEmpty(getUnit(state, unitId))) return bad('Unit not found');
      if (l.completed_charges.includes(unitId)) return bad('Unit has already acted this phase');
      return ok();
    }
    case 'END_CHARGE':
      return ok();
    case 'USE_ABILITY_REROLL':
    case 'DECLINE_ABILITY_REROLL':
      return l.awaiting_ability_reroll ? ok() : bad('Not awaiting an ability reroll decision');
    case 'USE_COMMAND_REROLL':
    case 'DECLINE_COMMAND_REROLL':
      return l.awaiting_reroll_decision ? ok() : bad('Not awaiting a Command Re-roll decision');
    case 'USE_FIRE_OVERWATCH':
      return validateUseFireOverwatch(ctx, state, action);
    case 'DECLINE_FIRE_OVERWATCH':
      return l.awaiting_fire_overwatch ? ok() : bad('Not awaiting Fire Overwatch decision');
    case 'USE_HEROIC_INTERVENTION':
      return validateUseHeroicIntervention(ctx, state, action);
    case 'DECLINE_HEROIC_INTERVENTION':
      return l.awaiting_heroic_intervention ? ok() : bad('Not awaiting Heroic Intervention decision');
    case 'HEROIC_INTERVENTION_CHARGE_ROLL':
      if (unitId === '') return bad('Missing actor_unit_id');
      if (l.heroic_intervention_unit_id === '') return bad('No unit selected for Heroic Intervention charge');
      if (unitId !== l.heroic_intervention_unit_id) return bad('Unit does not match Heroic Intervention selection');
      if (isEmpty(l.heroic_intervention_pending_charge)) return bad('No Heroic Intervention charge pending');
      return ok();
    case 'APPLY_HEROIC_INTERVENTION_MOVE':
      return validateApplyHeroicInterventionMove(ctx, state, action);
    case 'ABORT_HEROIC_INTERVENTION_MOVE':
      if (l.heroic_intervention_unit_id === '') return bad('No Heroic Intervention is pending');
      if (isEmpty(l.heroic_intervention_pending_charge)) return bad('No Heroic Intervention charge data');
      return ok();
    case 'USE_TANK_SHOCK':
      if (!l.awaiting_tank_shock) return bad('Not awaiting a Tank Shock decision');
      if (str(payloadOf(action).target_unit_id ?? '') === '') return bad('Missing target_unit_id for Tank Shock');
      return ok();
    case 'DECLINE_TANK_SHOCK':
      return l.awaiting_tank_shock ? ok() : bad('Not awaiting a Tank Shock decision');
    case 'USE_STRATAGEM': {
      const sid = str(action.stratagem_id ?? '');
      if (sid === '') return bad('Missing stratagem_id');
      const v = canUseStratagem(ctx, state, cp, sid, str(action.target_unit_id ?? ''));
      if (!v.can_use) return bad(v.reason);
      return ok();
    }
    case 'END_SHOOTING':
      // Idempotent no-op: the previous phase auto-advanced before END_SHOOTING was dispatched.
      return { valid: true };
    default:
      return bad('Unknown action type: ' + type);
  }
}

function validateDeclare(ctx: EngineContext, state: State, action: Action): Validation {
  const l = chargeLocal(state);
  const unitId = str(action.actor_unit_id ?? '');
  const targetIds = (payloadOf(action).target_unit_ids ?? []) as unknown[];
  if (unitId === '') return bad('Missing actor_unit_id');
  // ISS-049 step 2 (11e 11.02): an empty target list is legal (targets come with the roll).
  const unit = getUnit(state, unitId);
  if (isEmpty(unit)) return bad('Unit not found');
  const cp = currentPlayer(state);
  if ((unit.owner ?? 0) != cp) return bad('Unit does not belong to active player');
  const e = chargeEnv(ctx, state);
  const el = new ChargeMove().eligible(e, unitId, state);
  if (!el.eligible) return bad(...el.reasons);
  if (l.completed_charges.includes(unitId)) return bad('Unit has already charged this phase');
  if (hasOwn(l.pending_charges, unitId) && hasOwn(l.pending_charges[unitId], 'distance')) return bad('Charge roll already made — complete the charge move or skip the unit');
  if (l.awaiting_fire_overwatch) return bad('Awaiting Fire Overwatch decision');
  const chargerFly = ((unit.meta?.keywords ?? []) as unknown[]).includes('FLY');
  for (const tidRaw of targetIds) {
    const tid = str(tidRaw);
    const target = getUnit(state, tid);
    if (isEmpty(target)) return bad('Target unit not found: ' + tid);
    if ((target.owner ?? 0) == cp) return bad('Cannot charge own units');
    if (((target.meta?.keywords ?? []) as unknown[]).includes('AIRCRAFT') && !chargerFly) return bad('Only units with FLY can charge AIRCRAFT: ' + tid);
    if (!isTargetWithinChargeRange(e, unitId, tid)) return bad('Target beyond 12" charge range: ' + tid);
  }
  return ok();
}

/** The 11e post-roll selection _validate_apply_charge_move records (null: an error). */
function selectionFor(charge: Dict, payload: Dict): { targets: unknown[] } | { error: string } {
  const sel = (payload.target_unit_ids ?? []) as unknown[];
  let targets = (charge.targets ?? []) as unknown[];
  if (sel.length > 0) {
    const selectable = (charge.selectable_targets ?? []) as unknown[];
    for (const tid of sel) if (!selectable.includes(tid)) return { error: gdFormat('Target %s is not selectable (must be within 12" and within the charge roll, 11.02)', [tid]) };
    targets = sel;
  }
  if (targets.length === 0) return { error: 'No charge targets selected (11e: select targets after the roll)' };
  return { targets };
}

function validateApplyChargeMove(ctx: EngineContext, state: State, action: Action): Validation {
  const l = chargeLocal(state);
  const unitId = str(action.actor_unit_id ?? '');
  const payload = payloadOf(action);
  const paths = (payload.per_model_paths ?? {}) as Dict;
  if (unitId === '') return bad('Missing actor_unit_id');
  if (isEmpty(paths)) return bad('Missing per_model_paths');
  if (unitId === l.heroic_intervention_unit_id && !isEmpty(l.heroic_intervention_pending_charge)) return validateApplyHeroicInterventionMove(ctx, state, action);
  if (!hasOwn(l.pending_charges, unitId)) return bad('No charge roll made for unit');
  // GODOT DEFECT Y5-2: Godot has no check of a pending Command / ability re-roll decision here (copied when the
  // defect is on). Fixed: 15.02 COMMAND RE-ROLL is used "just after" the charge roll, so the move waits for the
  // decision, as CHARGE_ROLL's own guard does.
  if (!godotDefect(ctx, 'Y5-2') && (l.awaiting_reroll_decision || l.awaiting_ability_reroll)) return bad('Awaiting re-roll decision');
  const charge = clone(l.pending_charges[unitId]);
  if (!hasOwn(charge, 'distance')) return bad('No charge distance available');
  const sel = selectionFor(charge, payload);
  if ('error' in sel) return bad(sel.error);
  charge.targets = sel.targets;
  return toValidation(validateChargeMovementConstraints(chargeEnv(ctx, state), unitId, paths, charge, currentPlayer(state)));
}

function toValidation(v: ChargeMoveValidation): Validation & Dict {
  return { valid: v.valid, errors: v.errors, categorized_errors: v.categorized_errors };
}

function validateUseFireOverwatch(ctx: EngineContext, state: State, action: Action): Validation {
  const l = chargeLocal(state);
  const unitId = str(action.unit_id ?? action.actor_unit_id ?? '');
  const player = Math.trunc(Number(action.player ?? l.fire_overwatch_player));
  if (!l.awaiting_fire_overwatch) return bad('Not awaiting Fire Overwatch decision');
  // Unreachable at 11e: awaiting_fire_overwatch is only set by the 10e declaration branch.
  void ctx;
  if (unitId === '') return bad('No unit specified for Fire Overwatch');
  void player;
  return unported('10e only (plan §10.1)', 'ChargePhase._validate_use_fire_overwatch (10e Charge-phase FIRE OVERWATCH)');
}

function validateUseHeroicIntervention(ctx: EngineContext, state: State, action: Action): Validation {
  const l = chargeLocal(state);
  const unitId = str(action.unit_id ?? '');
  const player = Math.trunc(Number(action.player ?? l.heroic_intervention_player));
  if (!l.awaiting_heroic_intervention) return bad('Not awaiting Heroic Intervention decision');
  if (unitId === '') return bad('No unit specified for Heroic Intervention');
  const check = isHeroicInterventionAvailable(ctx, state, player);
  if (!check.available) return bad(check.reason);
  const unit = getUnit(state, unitId);
  if (isEmpty(unit)) return bad('Unit not found: ' + unitId);
  if (ownerOf(unit) !== player) return bad(`Unit does not belong to player ${player}`);
  if (isAttachedCharacter(unitId, state)) return bad('Attached CHARACTERs counter-charge with their unit, not on their own');
  if (isAttachedUnitEngaged(stratagemRules(ctx), unitId, state)) return bad('Unit is already in Engagement Range of an enemy unit');
  if (unit.flags?.battle_shocked) return bad('Battle-shocked units cannot use Stratagems');
  let vehicle = false;
  let walker = false;
  for (const kw of (unit.meta?.keywords ?? []) as unknown[]) {
    const k = str(kw).toUpperCase();
    if (k === 'VEHICLE') vehicle = true;
    if (k === 'WALKER') walker = true;
  }
  if (vehicle && !walker) return bad('VEHICLE units cannot use Heroic Intervention unless they have the WALKER keyword');
  return ok();
}

function validateApplyHeroicInterventionMove(ctx: EngineContext, state: State, action: Action): Validation {
  const l = chargeLocal(state);
  const unitId = str(action.actor_unit_id ?? '');
  const paths = (payloadOf(action).per_model_paths ?? {}) as Dict;
  if (unitId === '') return bad('Missing actor_unit_id');
  if (isEmpty(paths)) return bad('Missing per_model_paths');
  if (unitId !== l.heroic_intervention_unit_id) return bad('Unit does not match Heroic Intervention selection');
  if (isEmpty(l.heroic_intervention_pending_charge)) return bad('No Heroic Intervention charge data');
  const charge = l.heroic_intervention_pending_charge;
  if (!hasOwn(charge, 'distance')) return bad('No charge distance rolled yet');
  return toValidation(validateChargeMovementConstraints(chargeEnv(ctx, state), unitId, paths, charge, currentPlayer(state)));
}

// ── process ────────────────────────────────────────────────────────────

function process(ctx: EngineContext, state: State, action: Action, tx: Tx): ProcessResult {
  const r = begin(ctx, state, tx);
  runDeferred(r);
  const out = dispatchAction(r, action);
  commit(r);
  return out;
}

function dispatchAction(r: Run, action: Action): ProcessResult {
  switch (str(action.type ?? '')) {
    case 'SELECT_CHARGE_UNIT':
      return processSelectChargeUnit(r, action);
    case 'DECLARE_CHARGE':
      return processDeclareCharge(r, action);
    case 'CHARGE_ROLL':
      return processChargeRoll(r, action);
    case 'APPLY_CHARGE_MOVE':
      return processApplyChargeMove(r, action);
    case 'COMPLETE_UNIT_CHARGE':
      return processCompleteUnitCharge(r, action);
    case 'SKIP_CHARGE':
      return processSkipCharge(r, action);
    case 'END_CHARGE':
      return processEndCharge(r);
    case 'USE_ABILITY_REROLL':
      return processUseAbilityReroll(r, action);
    case 'DECLINE_ABILITY_REROLL':
      return processDeclineAbilityReroll(r);
    case 'USE_COMMAND_REROLL':
      return processUseCommandReroll(r, action);
    case 'DECLINE_COMMAND_REROLL':
      return processDeclineCommandReroll(r);
    case 'USE_FIRE_OVERWATCH':
      return unported('10e only (plan §10.1)', 'ChargePhase._process_use_fire_overwatch (10e Charge-phase FIRE OVERWATCH: RulesEngine.resolve_shoot with overwatch)');
    case 'DECLINE_FIRE_OVERWATCH':
      return processDeclineFireOverwatch(r, action);
    case 'USE_HEROIC_INTERVENTION':
      return processUseHeroicIntervention(r, action);
    case 'DECLINE_HEROIC_INTERVENTION':
      return processDeclineHeroicIntervention(r, action);
    case 'HEROIC_INTERVENTION_CHARGE_ROLL':
      return result(true, []);
    case 'APPLY_HEROIC_INTERVENTION_MOVE':
      return processApplyHeroicInterventionMove(r, action);
    case 'ABORT_HEROIC_INTERVENTION_MOVE':
      return processAbortHeroicInterventionMove(r, action);
    case 'USE_TANK_SHOCK':
      return processUseTankShock(r, action);
    case 'DECLINE_TANK_SHOCK':
      return processDeclineTankShock(r);
    case 'USE_STRATAGEM':
      return processUseStratagem(r, action);
    case 'END_SHOOTING':
      return result(true, [], '');
    default:
      return result(false, [], 'Unknown action type: ' + str(action.type ?? ''));
  }
}

function processSelectChargeUnit(r: Run, action: Action): ProcessResult {
  const unitId = str(action.actor_unit_id ?? '');
  r.l.current_charging_unit = unitId;
  logPhase(r, `Selected ${unitName(r.state, unitId)} for charging`);
  r.tx.emit({ type: 'phase_signal', name: 'unit_selected_for_charge', data: { unit_id: unitId } });
  return result(true, []);
}

function processCompleteUnitCharge(r: Run, action: Action): ProcessResult {
  const unitId = str(action.actor_unit_id ?? '');
  r.l.completed_charges.push(unitId);
  r.l.current_charging_unit = null;
  logPhase(r, `Completed charge sequence for ${unitName(r.state, unitId)}`);
  r.tx.emit({ type: 'phase_signal', name: 'charge_unit_completed', data: { unit_id: unitId } });
  return result(true, []);
}

function processSkipCharge(r: Run, action: Action): ProcessResult {
  const unitId = str(action.actor_unit_id ?? '');
  r.l.units_that_charged.push(unitId);
  r.l.completed_charges.push(unitId);
  r.l.current_charging_unit = null;
  if (hasOwn(r.l.pending_charges, unitId)) delete r.l.pending_charges[unitId];
  logPhase(r, `Skipped charge for ${unitName(r.state, unitId)}`);
  r.tx.emit({ type: 'phase_signal', name: 'charge_unit_skipped', data: { unit_id: unitId } });
  return result(true, []);
}

function nextSeq(r: Run): number {
  r.l._declaration_seq = Number(r.l._declaration_seq ?? 0) + 1;
  return r.l._declaration_seq;
}

function processDeclareCharge(r: Run, action: Action): ProcessResult {
  const unitId = str(action.actor_unit_id ?? '');
  const targetIds = ((payloadOf(action).target_unit_ids ?? []) as unknown[]).slice();
  r.l.pending_charges[unitId] = { targets: targetIds.slice(), declared_targets: targetIds.slice(), declared_at: nextSeq(r) };
  r.l.current_charging_unit = unitId;
  const unit = getUnit(r.state, unitId);
  const name = unitName(r.state, unitId);
  const names = targetIds.map((t) => unitName(r.state, str(t)));
  r.tx.emit({ type: 'phase_signal', name: 'targets_declared', data: { unit_id: unitId, target_ids: targetIds } });
  logPhase(r, `${name} declared charge against ${names.join(', ')}`);
  eventLog(r, ownerOf(unit), `${name} declares charge against ${names.join(', ')}`);
  // Stratagem window unit_declares_charge: the charging player's stratagems come first.
  const owner = Math.trunc(Number(unit.owner ?? currentPlayer(r.state)));
  if (openWindow(r, owner, 'unit_declares_charge', { phase: 'charge', unit_id: unitId, target_unit_ids: targetIds.slice() }, '_resume_after_declares_charge_window')) {
    logPhase(r, `Waiting for Player ${owner}'s unit_declares_charge stratagem decision for ${unitId}`);
    consumeWindowDiffs(r.w);
    return result(true, []);
  }
  consumeWindowDiffs(r.w);
  return afterDeclaresChargeWindows(r, unitId);
}

/** ChargePhase._after_declares_charge_windows: Combat Embarkation's enemy_declares_charge window; no Charge-phase overwatch at 11e. */
function afterDeclaresChargeWindows(r: Run, unitId: string): ProcessResult {
  const unit = getUnit(r.state, unitId);
  const name = unitName(r.state, unitId);
  const pend = (r.l.pending_charges[unitId] ?? {}) as Dict;
  const ceKey = `${unitId}@${str(pend.declared_at ?? '')}`;
  if (!hasOwn(r.l._sm11e_ce_opened, ceKey)) {
    r.l._sm11e_ce_opened[ceKey] = true;
    const ceTargets = (pend.targets ?? []) as unknown[];
    if (ceTargets.length > 0) {
      const def = Math.trunc(Number(unit.owner ?? currentPlayer(r.state))) === 1 ? 2 : 1;
      if (openWindow(r, def, 'enemy_declares_charge', { phase: 'charge', unit_id: unitId, enemy_unit_id: unitId, target_unit_ids: ceTargets.slice() }, '_resume_after_declares_charge_window')) {
        logPhase(r, `Waiting for Player ${def}'s enemy_declares_charge decision (Combat Embarkation) for ${unitId}`);
        consumeWindowDiffs(r.w);
        return result(true, []);
      }
    }
  }
  logPhase(r, `[11e 15.08] no Fire Overwatch against charging ${name} (it is used at the end of the opponent's Movement phase)`);
  return result(true, []);
}

function rollContext(r: Run, unitId: string, extra: Dict = {}): Dict {
  const c = r.l.pending_charges[unitId] as Dict;
  const minDistance = minDistanceToAnyTarget(r.state, unitId, (c.targets ?? []) as unknown[]);
  return { roll_type: 'charge_roll', original_rolls: c.dice_rolls, total: c.distance, unit_id: unitId, unit_name: unitName(r.state, unitId), context_text: chargeRollNeedText(minDistance), min_distance: minDistance, ...extra };
}

function processChargeRoll(r: Run, action: Action): ProcessResult {
  const unitId = str(action.actor_unit_id ?? '');
  const charge = r.l.pending_charges[unitId] as Dict;
  const rng = r.ctx.seeds.newRng(payloadRngSeed(action));
  const rolls = rng.rollD6(2);
  const total = rolls[0] + rolls[1];
  charge.distance = total;
  charge.dice_rolls = rolls;
  // ISS-049 step 2: provisional selectable list (recomputed from the final total in _resolve_charge_roll).
  charge.selectable_targets = chargeTargetsWithin(unitId, r.state, selectableDistanceCeiling(total));
  const name = unitName(r.state, unitId);
  const targetIds = (charge.targets ?? []) as unknown[];
  logPhase(r, `Charge roll: 2D6 = ${total} (${rolls[0]} + ${rolls[1]})`);
  r.l.ability_reroll_used = false;
  const unit = getUnit(r.state, unitId);
  if (hasAbilityChargeReroll(r.ctx, r.state, unit)) {
    r.l.awaiting_ability_reroll = true;
    r.l.ability_reroll_unit_id = unitId;
    const abilityName = chargeRerollAbilityName(r.ctx, r.state, unitId);
    const ctxDict = rollContext(r, unitId, { ability_name: abilityName });
    info(r, `ChargePhase: Ability reroll (${abilityName}) available for ${name} — pausing for player decision`);
    r.tx.emit({ type: 'decision_required', kind: 'ability_reroll', player: currentPlayer(r.state), data: { unit_id: unitId, roll_context: ctxDict } });
    return result(true, [], '', { dice: [{ context: 'charge_roll', unit_id: unitId, unit_name: name, rolls, total, targets: targetIds }], awaiting_ability_reroll: true });
  }
  return checkCommandRerollOrResolve(r, unitId);
}

/** ChargePhase._check_command_reroll_or_resolve */
function checkCommandRerollOrResolve(r: Run, unitId: string): ProcessResult {
  const charge = r.l.pending_charges[unitId] as Dict;
  const name = unitName(r.state, unitId);
  if (r.l.ability_reroll_used) {
    info(r, `ChargePhase: Ability reroll already used for ${name} — cannot Command Re-roll (dice re-rolled once rule)`);
    return resolveChargeRoll(r, unitId);
  }
  const player = currentPlayer(r.state);
  if (isCommandRerollAvailable(r.ctx, r.state, player, unitId).available) {
    r.l.awaiting_reroll_decision = true;
    r.l.reroll_pending_unit_id = unitId;
    const ctxDict = rollContext(r, unitId);
    info(r, `ChargePhase: Command Re-roll available for ${name} — pausing for player decision`);
    r.tx.emit({ type: 'decision_required', kind: 'command_reroll', player, data: { unit_id: unitId, player, roll_context: ctxDict } });
    return result(true, [], '', { dice: [{ context: 'charge_roll', unit_id: unitId, unit_name: name, rolls: charge.dice_rolls, total: charge.distance, targets: charge.targets }], awaiting_reroll: true });
  }
  return resolveChargeRoll(r, unitId);
}

/** ChargePhase._resolve_charge_roll (11e). */
function resolveChargeRoll(r: Run, unitId: string): ProcessResult {
  const charge = r.l.pending_charges[unitId] as Dict;
  const rolls = charge.dice_rolls as number[];
  let total = Number(charge.distance);
  const name = unitName(r.state, unitId);
  let targetIds = (charge.targets ?? []) as unknown[];
  const unit = getUnit(r.state, unitId);
  const hookEnv = { ctx: r.ctx, state: r.state };
  // Issue #372 persistent +N; Boarding Ramps; codex bonuses (Auric Eagle, Encircling Jaws, Death Blow, Ork datasheet bonuses).
  let bonus = getEffectPlusCharge(unit);
  bonus += boardingRampsChargeBonus(r.state, unit);
  // charge_roll_bonus: CustodesDetachments, SWDetachments11e, SMDetachmentsB, OrkAbilities11e (one sum hook).
  const codexBonus = r.ctx.codex.sum('charge_roll_bonus', hookEnv, unit);
  if (codexBonus > 0) logPhase(r, `Charge roll +${codexBonus} (codex charge_roll_bonus)`);
  bonus += codexBonus;
  // WP-S4 FERVOUR OF THE ANCIENTS (SWAbilities11e).
  const fv = (r.ctx.codex.first('fervour_bonus', hookEnv, unitId) ?? { bonus: 0, source: '' }) as Dict;
  if (Math.trunc(Number(fv.bonus ?? 0)) > 0) {
    bonus += Math.trunc(Number(fv.bonus));
    logPhase(r, `Charge roll +${Math.trunc(Number(fv.bonus))} (${str(fv.source)})`);
  }
  // SPEAR OF CHOGORIS (SMAbilitiesC, ChargePhase.gd:837-841) then ANGEL'S WRATH (SMAbilitiesA, :842-846):
  // two Godot calls, two hooks (gen-codex-hooks SPLITS), both added.
  for (const hook of ['sm_ability_c_roll_bonus', 'sm_ability_a_roll_bonus'] as const) {
    const rb = (r.ctx.codex.first(hook, hookEnv, unitId) ?? { bonus: 0, source: '' }) as Dict;
    if (Math.trunc(Number(rb.bonus ?? 0)) > 0) {
      bonus += Math.trunc(Number(rb.bonus));
      logPhase(r, `Charge roll +${Math.trunc(Number(rb.bonus))} (${str(rb.source)})`);
    }
  }
  // CustodesCodex11e.charge_roll_modifier(unit, bonus) returns the new bonus (FURY OF THE EMPEROR, GRAVIMETRIC GRENADE).
  if (r.ctx.codex.has('charge_roll_modifier')) bonus = Math.trunc(r.ctx.codex.sum('charge_roll_modifier', hookEnv, unit, bonus));
  if (bonus > 0) {
    total += bonus;
    charge.distance = total;
    logPhase(r, `Charge modifier: +${bonus} → ${total} total`);
    info(r, `ChargePhase: PLUS_CHARGE active for ${name} — base ${rolls[0] + rolls[1]} + ${bonus} = ${total}`);
  } else if (bonus < 0) {
    total = Math.max(0, total + bonus);
    charge.distance = total;
    logPhase(r, `Charge modifier: ${bonus} → ${total} total`);
    info(r, `ChargePhase: charge-roll penalty for ${name} — base ${rolls[0] + rolls[1]} ${bonus} = ${total}`);
  }

  // ISS-049 step 2 (11.02 / 11.04): selectable from the FINAL total; declared targets re-filtered.
  const selectable = chargeTargetsWithin(unitId, r.state, selectableDistanceCeiling(total));
  charge.selectable_targets = selectable;
  const declared = (hasOwn(charge, 'declared_targets') ? charge.declared_targets : charge.targets) as unknown[];
  if (declared.length > 0) {
    const kept: unknown[] = [];
    for (const tid of declared) {
      if (selectable.includes(tid as string)) kept.push(tid);
      else logPhase(r, `[11e] Charge target ${str(tid)} beyond the roll (${total}") — dropped`);
    }
    charge.targets = kept;
    targetIds = kept;
  }
  logPhase(r, `[11e] Selectable charge targets after roll of ${total}: ${str(selectable)}`);
  const e = env(r);
  const declaredTargets = (hasOwn(charge, 'declared_targets') ? charge.declared_targets : targetIds) as unknown[];
  const perTarget = perTargetChargeRequirements(e, unitId, declaredTargets, total);
  const unreachable: unknown[] = [];
  for (const tid of declaredTargets) if (!(perTarget[str(tid)]?.reachable ?? false)) unreachable.push(tid);

  let sufficient = isChargeRollSufficient(e, unitId, total, (charge.targets ?? []) as unknown[]);
  let minDistance = minDistanceToAnyTarget(r.state, unitId, targetIds);
  if (targetIds.length === 0) {
    const sel11 = (charge.selectable_targets ?? []) as unknown[];
    sufficient = sel11.length > 0;
    let mdIds: unknown[] = sel11;
    if (mdIds.length === 0) mdIds = (charge.declared_targets ?? []) as unknown[];
    if (mdIds.length === 0) mdIds = Object.keys(eligibleTargetsForUnit(e, unitId, currentPlayer(r.state)));
    minDistance = minDistanceToAnyTarget(r.state, unitId, mdIds);
    logPhase(r, `[11e] No pre-declared targets — charge ${sufficient ? 'continues, select targets with the move' : 'FAILED (nothing reachable)'} (selectable: ${str(sel11)})`);
  }
  const dropped = declaredTargets.filter((t) => !targetIds.includes(t));
  if (sufficient && dropped.length > 0 && targetIds.length > 0) reportPartialCharge(r, unitId, targetIds, dropped, total, perTarget);

  const dice: Dict = { context: 'charge_roll', unit_id: unitId, unit_name: name, rolls, total, charge_bonus: bonus, targets: targetIds, charge_failed: !sufficient, min_distance: minDistance };
  if (hasOwn(charge, 'command_reroll_original')) {
    dice.command_reroll = true;
    dice.original_rolls = charge.command_reroll_original;
    delete charge.command_reroll_original;
  }
  r.l.dice_log.push(clone(dice));
  const owner = ownerOf(getUnit(r.state, unitId));
  if (sufficient) eventLog(r, owner, gdFormat('%s charge roll: [%d, %d] = %d" vs %.1f" needed - SUCCESS', [name, rolls[0], rolls[1], total, minDistance]));
  else eventLog(r, owner, gdFormat('%s charge roll: [%d, %d] = %d" vs %.1f" needed - FAILED', [name, rolls[0], rolls[1], total, minDistance]));

  if (!sufficient) {
    info(r, gdFormat('ChargePhase: Charge roll INSUFFICIENT for %s (rolled %d, min dist %.1f")', [name, total, minDistance]));
    const record = insufficientRollFailure(r, unitId, total, rolls, targetIds, minDistance);
    r.l.units_that_charged.push(unitId);
    r.l.completed_charges.push(unitId);
    delete r.l.pending_charges[unitId];
    r.l.current_charging_unit = null;
    r.tx.emit({ type: 'dice_rolled', phase: PHASE, dice: clone(dice) });
    r.tx.emit({ type: 'charge_resolved', unitId, success: false, result: { reason: record.errors.length > 0 ? record.errors[0] : 'Insufficient roll', failure_record: clone(record) } });
    return result(true, [], '', { dice: [dice], charge_failed: true, failure_record: clone(record), min_distance: minDistance });
  }
  info(r, `ChargePhase: Charge roll SUFFICIENT for ${name} (rolled ${total})`);
  r.tx.emit({ type: 'dice_rolled', phase: PHASE, dice: clone(dice) });
  r.tx.emit({ type: 'phase_signal', name: 'charge_path_tools_enabled', data: { unit_id: unitId, rolled_distance: total } });
  return result(true, [], '', { dice: [dice], charge_failed: false, selectable_targets: clone((charge.selectable_targets ?? []) as unknown[]) });
}

/** ChargePhase._report_partial_charge (11e: declared targets beyond the roll were dropped). */
function reportPartialCharge(r: Run, unitId: string, kept: unknown[], dropped: unknown[], roll: number, perTarget: Dict): void {
  const desc: string[] = [];
  for (const tid of dropped) {
    const need = Math.max(Number(perTarget[str(tid)]?.cost ?? Infinity), minDistanceToAnyTarget(r.state, unitId, [tid]));
    const nm = unitName(r.state, str(tid));
    desc.push(need < Infinity ? gdFormat('%s (needs %.1f")', [nm, need]) : nm);
  }
  const msg = `${unitName(r.state, unitId)} charge reaches ${targetNames(r.state, kept).join(', ')}; beyond the ${roll}" roll: ${desc.join(', ')}`;
  logPhase(r, '[11e] ' + msg);
  eventLog(r, ownerOf(getUnit(r.state, unitId)), msg);
}

/** ChargePhase.record_insufficient_roll_failure (11e wording). */
function insufficientRollFailure(r: Run, unitId: string, rolled: number, dice: number[], targetIds: unknown[], minDistance: number): { errors: string[]; [k: string]: unknown } {
  const detail =
    minDistance > rolled + MOVEMENT_CAP_EPSILON
      ? gdFormat('Rolled %d" but the nearest charge target is %.1f" away — a charge target must be within the charge roll (11.04)', [rolled, minDistance])
      : gdFormat('Rolled %d": the nearest target (%.1f" away) is within the roll, but no model can reach %.0f" engagement range of it (terrain, 11.04)', [rolled, minDistance, 2.0]);
  const record = {
    unit_id: unitId,
    unit_name: unitName(r.state, unitId),
    target_ids: targetIds.slice(),
    roll: rolled,
    dice: dice.slice(),
    timestamp: nextSeq(r),
    primary_category: FAIL.INSUFFICIENT_ROLL,
    categorized_errors: [{ category: FAIL.INSUFFICIENT_ROLL, detail }],
    errors: [detail],
  };
  r.l.failed_charge_attempts.push(record);
  info(r, `ChargePhase: Recorded insufficient roll failure - [INSUFFICIENT_ROLL] ${detail}`);
  return record;
}

function processUseAbilityReroll(r: Run, action: Action): ProcessResult {
  const unitId = r.l.ability_reroll_unit_id;
  r.l.awaiting_ability_reroll = false;
  r.l.ability_reroll_unit_id = '';
  r.l.ability_reroll_used = true;
  if (!hasOwn(r.l.pending_charges, unitId)) return result(false, [], 'No pending charge for ability reroll');
  const charge = r.l.pending_charges[unitId] as Dict;
  const old = (charge.dice_rolls as number[]).slice();
  const rng = r.ctx.seeds.newRng(payloadRngSeed(action));
  const rolls = rng.rollD6(2);
  const total = rolls[0] + rolls[1];
  charge.distance = total;
  charge.dice_rolls = rolls;
  logPhase(r, `SWIFT ONSLAUGHT: Charge re-rolled from ${old[0] + old[1]} (${str(old)}) → ${total} (${rolls[0]} + ${rolls[1]})`);
  info(r, `ChargePhase: ABILITY REROLL (Swift Onslaught) — ${unitName(r.state, unitId)} charge re-rolled: ${str(old)} → ${str(rolls)} (total ${old[0] + old[1]} → ${total})`);
  return resolveChargeRoll(r, unitId);
}

function processDeclineAbilityReroll(r: Run): ProcessResult {
  const unitId = r.l.ability_reroll_unit_id;
  r.l.awaiting_ability_reroll = false;
  r.l.ability_reroll_unit_id = '';
  if (!hasOwn(r.l.pending_charges, unitId)) return result(false, [], 'No pending charge for ability reroll decline');
  info(r, `ChargePhase: Ability reroll DECLINED for ${unitId} — checking Command Re-roll`);
  return checkCommandRerollOrResolve(r, unitId);
}

function processUseCommandReroll(r: Run, action: Action): ProcessResult {
  const unitId = r.l.reroll_pending_unit_id;
  r.l.awaiting_reroll_decision = false;
  r.l.reroll_pending_unit_id = '';
  if (!hasOwn(r.l.pending_charges, unitId)) return result(false, [], 'No pending charge for reroll');
  const charge = r.l.pending_charges[unitId] as Dict;
  const old = (charge.dice_rolls as number[]).slice();
  const name = unitName(r.state, unitId);
  const player = currentPlayer(r.state);
  commit(r);
  const strat = executeCommandReroll(r.ctx, r.state, r.tx, player, unitId, { roll_type: 'charge_roll', original_rolls: old, unit_name: name });
  if (!strat.success) {
    info(r, `ChargePhase: Command Re-roll failed: ${str(strat.error ?? '')}`);
    return resolveChargeRoll(r, unitId);
  }
  const rng = r.ctx.seeds.newRng(payloadRngSeed(action));
  const rolls = rng.rollD6(2);
  const total = rolls[0] + rolls[1];
  charge.distance = total;
  charge.dice_rolls = rolls;
  charge.command_reroll_original = old;
  logPhase(r, `COMMAND RE-ROLL: Charge re-rolled from ${old[0] + old[1]} (${str(old)}) → ${total} (${rolls[0]} + ${rolls[1]})`);
  info(r, `ChargePhase: COMMAND RE-ROLL — ${name} charge re-rolled: ${str(old)} → ${str(rolls)} (total ${old[0] + old[1]} → ${total})`);
  return resolveChargeRoll(r, unitId);
}

function processDeclineCommandReroll(r: Run): ProcessResult {
  const unitId = r.l.reroll_pending_unit_id;
  r.l.awaiting_reroll_decision = false;
  r.l.reroll_pending_unit_id = '';
  if (!hasOwn(r.l.pending_charges, unitId)) return result(false, [], 'No pending charge for reroll decline');
  info(r, `ChargePhase: Command Re-roll DECLINED for ${unitId} — resolving with original roll`);
  return resolveChargeRoll(r, unitId);
}

// ── the charge move ────────────────────────────────────────────────────

/** ChargePhase._build_charge_occupancy: "unit:model" -> the model at its final charge position (live positions otherwise). */
function buildChargeOccupancy(state: State, bodyguardId: string, paths: Dict): Map<string, Dict> {
  const occ = new Map<string, Dict>();
  const units = (state.units ?? {}) as Dict;
  for (const uid of Object.keys(units)) {
    const models = (units[uid].models ?? []) as Dict[];
    for (let i = 0; i < models.length; i++) {
      const m = models[i];
      if ((m.alive ?? true) === false) continue;
      const mid = str(m.id ?? `m${i + 1}`);
      let pos: unknown = m.position ?? null;
      const key = uid === bodyguardId ? mid : `${uid}:${mid}`;
      if (hasOwn(paths, key)) {
        const p = paths[key];
        if (Array.isArray(p) && p.length > 0) pos = { x: ptX(p[p.length - 1]), y: ptY(p[p.length - 1]) };
      }
      if (pos === null) continue;
      occ.set(`${uid}:${mid}`, { ...clone(m), position: pos });
    }
  }
  return occ;
}

/** Who a riding character stands with, must stay clear of and must get closer to (19.01, 11.04). */
function rideCompany(state: State, bodyguardId: string, char: Dict, occ: ReadonlyMap<string, Dict>, key: string, charge: Dict): { keywords: string[]; mates: Dict[]; avoid: Dict[]; towards: Dict[] } {
  const targets = new Set(((charge.targets ?? []) as unknown[]).map(str));
  for (const t of [...targets]) for (const c of attachedCharacterIds(t, state)) targets.add(str(c));
  const mates: Dict[] = [];
  const avoid: Dict[] = [];
  const towards: Dict[] = [];
  for (const [k, v] of occ) {
    if (k === key) continue;
    const uid = k.slice(0, k.lastIndexOf(':'));
    if (uid === bodyguardId) mates.push(v);
    if (getUnit(state, uid).owner !== char.owner) (targets.has(uid) ? towards : avoid).push(v);
  }
  return { keywords: ((char.meta?.keywords ?? []) as unknown[]).map(str), mates, avoid, towards };
}

/** ChargePhase._charge_attached_character_changes: attached CHARACTERs ride the bodyguard's charge (nudged off overlaps) and get its flags. */
export function chargeAttachedCharacterChanges(ctx: EngineContext, state: State, bodyguardId: string, paths: Dict, grantFightsFirst = true, charge: Dict = {}): Change[] {
  const changes: Change[] = [];
  if (isEmpty(getUnit(state, bodyguardId))) return changes;
  const chars = attachedCharacterIds(bodyguardId, state);
  if (chars.length === 0) return changes;
  const delta = chargeBodyguardDelta(state, bodyguardId, paths);
  if (delta === null) ctx.logger.info(() => `ChargePhase: no bodyguard charge delta for ${bodyguardId} — attached characters keep their (possibly manually placed) positions`);
  const occ = buildChargeOccupancy(state, bodyguardId, paths);
  for (const charIdRaw of chars) {
    const charId = str(charIdRaw);
    const charUnit = getUnit(state, charId);
    if (isEmpty(charUnit)) continue;
    const models = (charUnit.models ?? []) as Dict[];
    let rode = false;
    for (let i = 0; i < models.length; i++) {
      const model = models[i];
      if ((model.alive ?? true) === false) continue;
      if (model.position === null || model.position === undefined) continue;
      const mid = str(model.id ?? `m${i + 1}`);
      if (hasOwn(paths, `${charId}:${mid}`)) {
        ctx.logger.info(() => `ChargePhase: attached character ${charId}.${mid} was dragged manually — skipping auto-ride`);
        continue;
      }
      if (delta === null) continue;
      const mp = chargeModelPos(model);
      const ideal = { x: Math.fround(mp.x + delta.x), y: Math.fround(mp.y + delta.y) };
      const key = `${charId}:${mid}`;
      const others: Dict[] = [];
      for (const [k, v] of occ) if (k !== key) others.push(v);
      // GODOT DEFECT ATTACHED-RIDE: Godot only looks at the other models, not at walls, the table edge, the roll or enemies
      const fixed = !godotDefect(ctx, 'ATTACHED-RIDE');
      const found = fixed ? rideAlong(ctx, state, { model, ideal, inches: Number(charge.distance ?? Infinity), others, ...rideCompany(state, bodyguardId, charUnit, occ, key, charge) }) : toPx(nearestFreeSpot(geomModel(model), toIn(ideal), others.map((o) => geomModel(o))));
      if (found.x !== ideal.x || found.y !== ideal.y) ctx.logger.info(() => `ChargePhase: attached character ${charId}.${mid} nudged off overlap: ideal (${ideal.x}, ${ideal.y}) -> (${found.x}, ${found.y})`);
      occ.set(key, { ...clone(model), position: { x: found.x, y: found.y } });
      changes.push({ op: 'set', path: `units.${charId}.models.${i}.position`, value: { x: found.x, y: found.y } });
      rode = true;
    }
    changes.push({ op: 'set', path: `units.${charId}.flags.charged_this_turn`, value: true });
    if (grantFightsFirst) changes.push({ op: 'set', path: `units.${charId}.flags.fights_first`, value: true });
    if (rode) ctx.logger.info(() => `ChargePhase: attached character ${str(charUnit.meta?.name ?? charId)} rode the charge of ${bodyguardId} (delta ${str(delta)})`);
  }
  return changes;
}

/** The per_model_paths apply loop shared by the charge and Heroic Intervention moves. */
function pathPositionChanges(r: Run, unitId: string, paths: Dict, rotations: Dict, verbose: boolean): Change[] {
  const changes: Change[] = [];
  for (const key of Object.keys(paths)) {
    const path = paths[key];
    if (!(Array.isArray(path) && path.length > 0)) {
      if (verbose) info(r, `WARNING: Invalid path for model ${key} - skipping`);
      continue;
    }
    const ref = resolveChargePathRef(r.state, unitId, key);
    if (ref === null) {
      if (verbose) info(r, `ERROR: Could not resolve charge path key ${key} - skipping`);
      continue;
    }
    const fin = path[path.length - 1] as PathPoint;
    const idx = chargeModelIndex(r.state, ref.unit_id, ref.model_id);
    if (idx < 0) {
      if (verbose) info(r, `ERROR: Invalid model_index for ${key} - model not found in unit`);
      continue;
    }
    changes.push({ op: 'set', path: `units.${ref.unit_id}.models.${idx}.position`, value: { x: ptX(fin), y: ptY(fin) } });
    if (hasOwn(rotations, key)) changes.push({ op: 'set', path: `units.${ref.unit_id}.models.${idx}.rotation`, value: rotations[key] });
  }
  return changes;
}

function processApplyChargeMove(r: Run, action: Action): ProcessResult {
  const unitId = str(action.actor_unit_id ?? '');
  const payload = payloadOf(action);
  const paths = (payload.per_model_paths ?? {}) as Dict;
  const rotations = (payload.per_model_rotations ?? {}) as Dict;
  if (isEmpty(paths)) {
    info(r, 'ERROR: No model paths provided for charge movement');
    return result(false, [], 'No model paths provided');
  }
  if (unitId === r.l.heroic_intervention_unit_id && !isEmpty(r.l.heroic_intervention_pending_charge)) return processApplyHeroicInterventionMove(r, action);
  if (!hasOwn(r.l.pending_charges, unitId)) {
    info(r, `ERROR: No pending charge data found for unit ${unitId}`);
    return result(false, [], 'No pending charge data found');
  }
  const charge = r.l.pending_charges[unitId] as Dict;
  // The 11e post-roll selection _validate_apply_charge_move recorded (validation passed).
  const sel = selectionFor(charge, payload);
  if (!('error' in sel)) charge.targets = sel.targets;

  const v = validateChargeMovementConstraints(env(r), unitId, paths, charge, currentPlayer(r.state));
  if (!v.valid) {
    const name = unitName(r.state, unitId);
    logPhase(r, `Charge failed for ${name}: ${v.errors[0]}`);
    const primary = v.categorized_errors.length > 0 ? v.categorized_errors[0].category : 'UNKNOWN';
    const record = {
      unit_id: unitId,
      unit_name: name,
      target_ids: clone(charge.targets ?? []),
      roll: charge.distance,
      dice: clone(charge.dice_rolls ?? []),
      timestamp: nextSeq(r),
      primary_category: primary,
      categorized_errors: clone(v.categorized_errors),
      errors: v.errors.slice(),
    };
    r.l.failed_charge_attempts.push(record);
    info(r, `ChargePhase: Recorded structured failure - [${primary}] ${v.errors[0]}`);
    r.l.units_that_charged.push(unitId);
    delete r.l.pending_charges[unitId];
    r.tx.emit({ type: 'charge_resolved', unitId, success: false, result: { reason: v.errors[0], failure_record: clone(record) } });
    return result(true, []);
  }

  const changes = pathPositionChanges(r, unitId, paths, rotations, true);
  changes.push({ op: 'set', path: `units.${unitId}.flags.charged_this_turn`, value: true });
  changes.push({ op: 'set', path: `units.${unitId}.flags.fights_first`, value: true });
  for (const tid of (charge.targets ?? []) as unknown[]) changes.push({ op: 'set', path: `units.${str(tid)}.flags.has_been_charged`, value: true });
  changes.push(...chargeAttachedCharacterChanges(r.ctx, r.state, unitId, paths, true, charge));
  r.l.units_that_charged.push(unitId);
  delete r.l.pending_charges[unitId];
  logPhase(r, `Successful charge: ${unitName(r.state, unitId)} moved into engagement range`);
  r.tx.emit({ type: 'charge_resolved', unitId, success: true, result: { distance: charge.distance } });
  // T7-39: MissionManager.call_deferred("check_all_objectives", false): see the header.
  r.l._deferred_objective_check = true;
  applySpikedRamIfApplicable(r, unitId, (charge.targets ?? []) as unknown[], changes, payloadRngSeed(action));
  // The move is applied first so the window sees the post-charge positions; the same set-diffs stay in the result.
  r.tx.apply('mid_action', changes);
  // WP-O6 MOBBED (OrkAbilities11e.on_charge_move_ended): diffs already applied by the hook's caller.
  const mobbed = r.ctx.codex.concat('on_charge_move_ended', { ctx: r.ctx, state: r.state }, unitId) as Change[];
  if (mobbed.length > 0) {
    r.tx.apply('mid_action', mobbed);
    changes.push(...mobbed);
  }
  const owner = Math.trunc(Number(getUnit(r.state, unitId).owner ?? currentPlayer(r.state)));
  if (openWindow(r, owner, 'unit_ended_charge_move', { phase: 'charge', unit_id: unitId }, '_resume_after_ended_charge_move_window')) {
    logPhase(r, `Waiting for Player ${owner}'s unit_ended_charge_move stratagem decision for ${unitId}`);
    consumeWindowDiffs(r.w);
    return result(true, changes);
  }
  consumeWindowDiffs(r.w);
  return afterEndedChargeMoveWindows(r, unitId, changes);
}

/** ChargePhase._apply_spiked_ram_if_applicable (OA-50): D6 vs the first charge target, D3 (ceil(d6/2)) or 3 mortal wounds. */
function applySpikedRamIfApplicable(r: Run, unitId: string, targets: unknown[], changes: Change[], seed: number): void {
  const unit = getUnit(r.state, unitId);
  if (!unitHasSpikedRam(unit) || targets.length === 0) return;
  const targetId = str(targets[0]);
  if (isEmpty(getUnit(r.state, targetId))) return;
  const name = unitName(r.state, unitId);
  const tname = unitName(r.state, targetId);
  const rng = r.ctx.seeds.newRng(seed);
  const roll = rng.rollD6(1)[0];
  let mw = 0;
  if (roll >= 6) mw = 3;
  else if (roll >= 2) mw = Math.ceil(rng.rollD6(1)[0] / 2.0);
  logPhase(r, `SPIKED RAM: ${name} rolled ${roll} → ${mw} mortal wound(s) on ${tname}`);
  info(r, `ChargePhase: SPIKED RAM — ${name} rolled ${roll} → ${mw} mortal wound(s) on ${tname}`);
  if (mw <= 0) {
    logPhase(r, `SPIKED RAM: ${name} rolled 1 — no mortal wounds`);
    return;
  }
  const res = applyMortalWounds({ ctx: r.ctx, state: r.state }, targetId, mw, r.state, rng);
  if (res.diffs.length > 0) {
    r.tx.apply('mid_action', res.diffs);
    changes.push(...res.diffs);
    info(r, `ChargePhase: SPIKED RAM applied ${mw} mortal wound(s) to ${targetId} (${res.casualties} casualties)`);
  }
}

/** ChargePhase._after_ended_charge_move_windows: CRUSHING IMPACT ("tank_shock") for a charging VEHICLE; HI is end-of-phase at 11e. */
function afterEndedChargeMoveWindows(r: Run, unitId: string, changes: Change[]): ProcessResult {
  const unit = getUnit(r.state, unitId);
  const owner = ownerOf(unit);
  if (isTankShockAvailable(r.ctx, r.state, owner).available) {
    const isVehicle = ((unit.meta?.keywords ?? []) as unknown[]).some((k) => str(k).toUpperCase() === 'VEHICLE');
    if (isVehicle) {
      // The move is already applied (mid-action), so the live state is Godot's temp snapshot.
      const targets = tankShockEligibleTargets(r.state, unitId);
      if (targets.length > 0) {
        r.l.awaiting_tank_shock = true;
        r.l.tank_shock_vehicle_unit_id = unitId;
        r.l.tank_shock_pending_changes = clone(changes) as unknown as unknown[];
        const vname = unitName(r.state, unitId);
        logPhase(r, `TANK SHOCK available for Player ${owner} — ${vname} (T${Math.trunc(Number(unit.meta?.stats?.toughness ?? 4))}, ${targets.length} eligible targets)`);
        info(r, `ChargePhase: Tank Shock opportunity — Player ${owner}, vehicle ${vname}, ${targets.length} eligible targets`);
        r.tx.emit({ type: 'decision_required', kind: 'tank_shock', player: owner, data: { vehicle_unit_id: unitId, eligible_targets: clone(targets) } });
        return result(true, changes, '', { trigger_tank_shock: true, awaiting_tank_shock: true, tank_shock_player: owner, tank_shock_vehicle_unit_id: unitId, tank_shock_eligible_targets: targets });
      }
    }
  }
  return result(true, changes);
}

function processUseTankShock(r: Run, action: Action): ProcessResult {
  const target = str(payloadOf(action).target_unit_id ?? '');
  const vehicle = r.l.tank_shock_vehicle_unit_id;
  r.l.awaiting_tank_shock = false;
  r.l.tank_shock_vehicle_unit_id = '';
  r.l.tank_shock_pending_changes = [];
  if (vehicle === '' || target === '') return result(false, [], 'Missing vehicle or target unit for Tank Shock');
  commit(r);
  const ts = executeTankShock(r.ctx, r.state, r.tx, currentPlayer(r.state), vehicle, target);
  if (!ts.success) {
    info(r, `ChargePhase: Tank Shock failed: ${str(ts.error ?? '')}`);
    return result(true, []);
  }
  logPhase(r, str(ts.message ?? 'Tank Shock executed'));
  r.tx.emit({ type: 'phase_signal', name: 'tank_shock_result', data: { vehicle_unit_id: vehicle, target_unit_id: target, result: clone(ts) } });
  // _check_heroic_intervention_after_tank_shock: HI is end-of-phase at 11e.
  return result(true, []);
}

function processDeclineTankShock(r: Run): ProcessResult {
  r.l.awaiting_tank_shock = false;
  r.l.tank_shock_vehicle_unit_id = '';
  r.l.tank_shock_pending_changes = [];
  info(r, 'ChargePhase: Tank Shock DECLINED');
  return result(true, []);
}

function processDeclineFireOverwatch(r: Run, action: Action): ProcessResult {
  const player = Math.trunc(Number(action.player ?? r.l.fire_overwatch_player));
  logPhase(r, `Player ${player} declined FIRE OVERWATCH`);
  info(r, `ChargePhase: Fire Overwatch DECLINED by Player ${player}`);
  r.l.awaiting_fire_overwatch = false;
  r.l.awaiting_overwatch_decision = false;
  r.l.overwatch_charging_unit_id = '';
  r.l.fire_overwatch_player = 0;
  r.l.fire_overwatch_enemy_unit_id = '';
  r.l.fire_overwatch_eligible_units = [];
  return result(true, []);
}

// ── END_CHARGE and the 11e Heroic Intervention window ──────────────────

function processEndCharge(r: Run): ProcessResult {
  if (!r.l._cus11e_charge_end_done) {
    r.l._cus11e_charge_end_done = true;
    const decider = currentPlayer(r.state) === 1 ? 2 : 1;
    if (openWindow(r, decider, 'charge_phase_end', { phase: 'charge' }, '_cus11e_resume_after_charge_phase_end')) {
      logPhase(r, `End of the Charge phase waits for Player ${decider}'s charge_phase_end stratagem decision`);
      consumeWindowDiffs(r.w);
      return result(true, []);
    }
    // Godot re-enters _process_end_charge to merge the synchronous window diffs; here they are applied already.
    consumeWindowDiffs(r.w);
  }
  if (!r.l._hi_end_phase_offered) {
    r.l._hi_end_phase_offered = true;
    const defender = currentPlayer(r.state) === 1 ? 2 : 1;
    const check = isHeroicInterventionAvailable(r.ctx, r.state, defender);
    if (check.available) {
      const eligible = heroicInterventionEligibleUnits11e(r.ctx, r.state, defender);
      if (eligible.length > 0) {
        r.l.awaiting_heroic_intervention = true;
        r.l.heroic_intervention_player = defender;
        r.l.heroic_intervention_charging_unit_id = '';
        r.l._hi_pending_phase_complete = true;
        logPhase(r, `[11e 15.11] HEROIC INTERVENTION window at end of Charge phase — Player ${defender} (${eligible.length} eligible units)`);
        r.tx.emit({ type: 'decision_required', kind: 'heroic_intervention', player: defender, data: { eligible_units: clone(eligible), charging_unit_id: '' } });
        return result(true, [], '', { trigger_heroic_intervention: true, awaiting_heroic_intervention: true, heroic_intervention_player: defender, heroic_intervention_eligible_units: eligible, heroic_intervention_charging_unit_id: '' });
      }
      logPhase(r, `[11e 15.11] HI window skipped: Player ${defender} has no eligible units (no unit with an actionable LEAP/FRAY target)`);
    } else {
      logPhase(r, `[11e 15.11] HI window skipped: ${check.reason}`);
    }
  }
  logPhase(r, 'Ending Charge Phase');
  emitPhaseCompleted(r);
  return result(true, []);
}

/** ChargePhase._complete_phase_after_heroic_intervention_if_pending */
function completeAfterHeroicInterventionIfPending(r: Run): void {
  if (r.l._cus11e_selfless_pending) return;
  if (r.l._hi_pending_phase_complete) {
    r.l._hi_pending_phase_complete = false;
    logPhase(r, 'Ending Charge Phase (after Heroic Intervention window)');
    emitPhaseCompleted(r);
  }
}

/** ChargePhase._cus11e_hi_result: a SELFLESS SERVICE charge hands its result to the window follow-up. */
function cus11eHiResult(r: Run, res: ProcessResult): ProcessResult {
  if (!r.l._cus11e_selfless_pending) return res;
  r.l._cus11e_selfless_pending = false;
  const changes = (res.changes ?? []) as Change[];
  if (changes.length > 0) r.tx.apply('mid_action', changes);
  commit(r);
  return finishWindowFollowup(r.w, changes);
}

function clearHi(r: Run): void {
  r.l.heroic_intervention_unit_id = '';
  r.l.heroic_intervention_pending_charge = {};
  r.l.heroic_intervention_charging_unit_id = '';
  r.l.heroic_intervention_player = 0;
}

function hiRollLogText(name: string, rolls: number[], total: number, uncapped: number, success: boolean): string {
  const cap = uncapped !== total ? ` (${uncapped}, capped at 6 — Into the Fray)` : '';
  return `${name} Heroic Intervention charge roll: 2D6 [${rolls[0]}, ${rolls[1]}] = ${total}"${cap} — ${success ? 'SUCCESS, move into engagement range' : 'FAILED'}`;
}

function processUseHeroicIntervention(r: Run, action: Action): ProcessResult {
  const unitId = str(action.unit_id ?? '');
  const player = Math.trunc(Number(action.player ?? r.l.heroic_intervention_player));
  const name = unitName(r.state, unitId);
  const mode = str(action.mode ?? 'leap_to_defend');
  const maxRange = mode === 'into_the_fray' ? 6.0 : 12.0;
  const requireCharged = mode !== 'into_the_fray';
  const picked = closestHiTarget11e(r.state, unitId, player, maxRange, requireCharged);
  if (picked === '') {
    r.l.awaiting_heroic_intervention = true;
    r.tx.emit({ type: 'decision_required', kind: 'heroic_intervention', player, data: { eligible_units: heroicInterventionEligibleUnits11e(r.ctx, r.state, player), charging_unit_id: '' } });
    return result(false, [], `No eligible ${requireCharged ? 'charged enemy within 12"' : 'enemy within 6"'} target (${mode})`);
  }
  const targetIds = [picked];
  commit(r);
  const strat = useStratagem(r.ctx, r.state, r.tx, player, 'heroic_intervention', unitId);
  if (!strat.success) return result(false, [], `Failed to use Heroic Intervention: ${str(strat.error ?? 'unknown')}`);
  logPhase(r, `Player ${player} uses HEROIC INTERVENTION — ${name} will counter-charge!`);
  r.l.awaiting_heroic_intervention = false;
  r.l.heroic_intervention_unit_id = unitId;
  const pend: Dict = { targets: targetIds.slice(), mode, declared_at: nextSeq(r) };
  r.l.heroic_intervention_pending_charge = pend;
  const rng = r.ctx.seeds.newRng(payloadRngSeed(action));
  const rolls = rng.rollD6(2);
  let total = rolls[0] + rolls[1];
  const uncapped = total;
  if (mode === 'into_the_fray' && total > 6) {
    logPhase(r, `[11e 15.11] INTO THE FRAY — charge roll ${total} capped at 6`);
    total = 6;
  }
  pend.distance = total;
  pend.dice_rolls = rolls;
  logPhase(r, `HEROIC INTERVENTION charge roll: 2D6 = ${total} (${rolls[0]} + ${rolls[1]}) [mode: ${mode}]`);
  const sufficient = isHeroicInterventionRollSufficient(env(r), unitId, total, targetIds);
  const dice: Dict = { context: 'heroic_intervention_charge_roll', unit_id: unitId, unit_name: name, rolls, total, targets: targetIds, charge_failed: !sufficient, mode, uncapped_total: uncapped, capped: uncapped !== total };
  r.l.dice_log.push(clone(dice));
  r.tx.emit({ type: 'dice_rolled', phase: PHASE, dice: clone(dice) });
  if (!sufficient) {
    logPhase(r, `HEROIC INTERVENTION charge FAILED for ${name} (rolled ${total})`);
    info(r, `ChargePhase: Heroic Intervention charge roll INSUFFICIENT for ${name} (rolled ${total})`);
    clearHi(r);
    completeAfterHeroicInterventionIfPending(r);
    return result(true, [], '', { dice: [dice], log_text: hiRollLogText(name, rolls, total, uncapped, false), heroic_intervention_failed: true, heroic_intervention_unit_id: unitId });
  }
  info(r, `ChargePhase: Heroic Intervention charge roll SUFFICIENT for ${name} (rolled ${total})`);
  r.tx.emit({ type: 'phase_signal', name: 'charge_path_tools_enabled', data: { unit_id: unitId, rolled_distance: total } });
  return result(true, [], '', { dice: [dice], log_text: hiRollLogText(name, rolls, total, uncapped, true), heroic_intervention_roll_success: true, heroic_intervention_unit_id: unitId, heroic_intervention_distance: total });
}

function processDeclineHeroicIntervention(r: Run, action: Action): ProcessResult {
  const player = Math.trunc(Number(action.player ?? r.l.heroic_intervention_player));
  logPhase(r, `Player ${player} declined HEROIC INTERVENTION`);
  r.l.awaiting_heroic_intervention = false;
  clearHi(r);
  completeAfterHeroicInterventionIfPending(r);
  return result(true, []);
}

function processAbortHeroicInterventionMove(r: Run, action: Action): ProcessResult {
  const unitId = str(action.actor_unit_id ?? r.l.heroic_intervention_unit_id);
  const reason = str(payloadOf(action).reason ?? 'could not reach engagement range');
  logPhase(r, `Heroic Intervention failed for ${unitName(r.state, unitId)}: ${reason}`);
  clearHi(r);
  r.tx.emit({ type: 'charge_resolved', unitId, success: false, result: { reason, heroic_intervention: true } });
  completeAfterHeroicInterventionIfPending(r);
  return cus11eHiResult(r, result(true, []));
}

// GODOT DEFECT Y5-5 (copied, switchable; fix plan .llm/defect-fix-plan.md): the end-of-phase Heroic Intervention move is
// applied after FIGHT entry; the fixed profile applies it before completing the phase.
function processApplyHeroicInterventionMove(r: Run, action: Action): ProcessResult {
  const unitId = str(action.actor_unit_id ?? '');
  const payload = payloadOf(action);
  const paths = (payload.per_model_paths ?? {}) as Dict;
  const rotations = (payload.per_model_rotations ?? {}) as Dict;
  if (isEmpty(r.l.heroic_intervention_pending_charge)) return result(false, [], 'No Heroic Intervention charge data');
  const charge = r.l.heroic_intervention_pending_charge;
  const v = validateChargeMovementConstraints(env(r), unitId, paths, charge, currentPlayer(r.state));
  if (!v.valid) {
    logPhase(r, `Heroic Intervention charge failed for ${unitName(r.state, unitId)}: ${v.errors[0]}`);
    clearHi(r);
    r.tx.emit({ type: 'charge_resolved', unitId, success: false, result: { reason: v.errors[0], heroic_intervention: true } });
    completeAfterHeroicInterventionIfPending(r);
    return cus11eHiResult(r, result(true, []));
  }
  const changes = pathPositionChanges(r, unitId, paths, rotations, false);
  const selfless = str(charge.mode ?? '') === 'cus11e_selfless_service';
  changes.push({ op: 'set', path: `units.${unitId}.flags.charged_this_turn`, value: true });
  if (selfless) {
    changes.push({ op: 'set', path: `units.${unitId}.flags.fights_first`, value: true });
    for (const tid of (charge.targets ?? []) as unknown[]) changes.push({ op: 'set', path: `units.${str(tid)}.flags.has_been_charged`, value: true });
  } else {
    changes.push({ op: 'set', path: `units.${unitId}.flags.heroic_intervention`, value: true });
  }
  changes.push(...chargeAttachedCharacterChanges(r.ctx, r.state, unitId, paths, selfless, charge));
  const name = unitName(r.state, unitId);
  if (selfless) logPhase(r, `SELFLESS SERVICE successful: ${name} charged into engagement range`);
  else logPhase(r, `HEROIC INTERVENTION successful: ${name} counter-charged into engagement range`);
  r.tx.emit({ type: 'charge_resolved', unitId, success: true, result: { distance: charge.distance, heroic_intervention: true } });
  clearHi(r);
  // GODOT DEFECT Y5-5: Godot completes the phase (FIGHT entry) before its result's move diffs are applied, so the
  // Fight phase's entry never sees the counter-charged unit. Fixed: the move lands first (not for SELFLESS SERVICE:
  // its window follow-up applies the changes itself), then the phase completes.
  if (!godotDefect(r.ctx, 'Y5-5') && !r.l._cus11e_selfless_pending && r.l._hi_pending_phase_complete) {
    r.tx.apply('mid_action', changes);
    completeAfterHeroicInterventionIfPending(r);
    return result(true, []);
  }
  completeAfterHeroicInterventionIfPending(r);
  return cus11eHiResult(r, result(true, changes));
}

function processUseStratagem(r: Run, action: Action): ProcessResult {
  const sid = str(action.stratagem_id ?? '');
  const target = str(action.target_unit_id ?? '');
  commit(r);
  const res = useStratagem(r.ctx, r.state, r.tx, currentPlayer(r.state), sid, target);
  if (!res.success) return result(false, [], str(res.error ?? 'Stratagem use failed'));
  const name = str(res.stratagem_name ?? sid);
  info(r, `ChargePhase: Stratagem ${name} used (target=${target})`);
  // use_stratagem applied its diffs already (Godot re-applies the same set-diffs from the result).
  return result(true, [], 'Used ' + name);
}

// ── enter / exit / completion ──────────────────────────────────────────

function onEnter(ctx: EngineContext, state: State, tx: Tx): void {
  logPhase({ ctx }, 'Entering Charge Phase');
  uamOnPhaseStart(ctx, state, tx, PHASE);
  const r = begin(ctx, state, tx);
  const cp = currentPlayer(state);
  const e = env(r);
  if (!unitsForPlayer(state, cp).some(([, u]) => canUnitCharge(e, u, cp))) logPhase(r, 'No units available for charging, ready to end phase');
  r.l._cus11e_charge_end_done = false;
  r.l._cus11e_selfless_pending = false;
  // Codex: Adeptus Custodes GRAVIMETRIC GRENADE window (the non-active player decides).
  const decider = cp === 1 ? 2 : 1;
  if (openWindow(r, decider, 'charge_phase_start', { phase: 'charge' }, '_cus11e_resume_after_charge_phase_start')) logPhase(r, `Waiting for Player ${decider}'s charge_phase_start stratagem decision`);
  const startDiffs = consumeWindowDiffs(r.w);
  if (startDiffs.length > 0) logPhase(r, `charge_phase_start: ${startDiffs.length} stratagem diff(s) applied by an AI decision at phase entry`);
  commit(r);
}

function onExit(ctx: EngineContext, state: State, tx: Tx): void {
  const r = begin(ctx, state, tx);
  runDeferred(r);
  commit(r);
  logPhase({ ctx }, 'Exiting Charge Phase');
  uamOnPhaseEnd(ctx, state, tx, PHASE);
  stratagemsOnPhaseEnd(ctx, state, tx, PHASE);
}

/** ChargePhase._should_complete_phase (11e: never before the end-of-phase HI window). */
function shouldComplete(ctx: EngineContext, state: State): boolean {
  const l = chargeLocal(state);
  if (l.awaiting_heroic_intervention || l._hi_pending_phase_complete || !isEmpty(l.heroic_intervention_pending_charge)) return false;
  if (!l._hi_end_phase_offered) return false;
  const cp = currentPlayer(state);
  const e = chargeEnv(ctx, state);
  for (const [id, u] of unitsForPlayer(state, cp)) if (canUnitCharge(e, u, cp) && !l.completed_charges.includes(id)) return false;
  return true;
}

// ── window resume points and follow-ups ────────────────────────────────

function resumeRun(w: WindowCtx): Run {
  const r = begin(w.ctx, w.state, w.tx, w);
  runDeferred(r);
  return r;
}

function finish(r: Run, res: ProcessResult): ProcessResult {
  commit(r);
  return res;
}

/**
 * ChargePhase._cus11e_begin_selfless_service (ChargePhase.gd:1921-1960, Z4):
 * SELFLESS SERVICE's charge through the Heroic Intervention machinery — 2D6
 * (CustodesCodex11e.roll_charge_dice: one make_rng) + the unit's charge-roll
 * modifier, capped at 6, the closest enemy unit within 6" as the target.
 * Returns true when the charge move pauses the phase (the drag / the AI's
 * APPLY_HEROIC_INTERVENTION_MOVE; its end continues via _cus11e_hi_result).
 */
function cus11eBeginSelflessService(r: Run, player: number, followup: Dict): boolean {
  const unitId = str(followup.unit_id ?? '');
  const unit = (r.state.units ?? {})[unitId] ?? {};
  const name = str(unit.meta?.name ?? unitId);
  const target = closestHiTarget11e(r.state, unitId, player, 6.0, false);
  if (isEmpty(unit) || target === '') {
    logPhase(r, `SELFLESS SERVICE: ${name} has no enemy unit within 6" — no charge`);
    return false;
  }
  const e = env(r);
  const rolls = (r.ctx.codex.concat('roll_charge_dice', e) as unknown[]).map((x) => Math.trunc(Number(x)));
  const raw = rolls[0] + rolls[1];
  let total = Math.max(0, raw + Math.trunc(r.ctx.codex.sum('charge_roll_modifier', e, unit, 0)));
  if (total > 6) {
    logPhase(r, `SELFLESS SERVICE: charge roll ${total} changed to 6`);
    total = 6;
  }
  r.l.heroic_intervention_unit_id = unitId;
  r.l.heroic_intervention_player = player;
  r.l.heroic_intervention_charging_unit_id = '';
  r.l.heroic_intervention_pending_charge = { targets: [target], mode: 'cus11e_selfless_service', declared_at: nextSeq(r), distance: total, dice_rolls: rolls };
  const sufficient = isHeroicInterventionRollSufficient(e, unitId, total, [target]);
  const targetName = str((r.state.units ?? {})[target]?.meta?.name ?? target);
  logPhase(r, `SELFLESS SERVICE charge roll: 2D6 = ${raw} (${rolls[0]} + ${rolls[1]}) → ${total}" vs ${targetName} — ${sufficient ? 'SUCCESS' : 'FAILED'}`);
  const dice: Dict = { context: 'charge_roll', unit_id: unitId, unit_name: name, rolls, total, targets: [target], charge_failed: !sufficient, source: 'SELFLESS SERVICE' };
  r.l.dice_log.push(clone(dice));
  r.tx.emit({ type: 'dice_rolled', phase: PHASE, dice: clone(dice) });
  if (!sufficient) {
    r.l.heroic_intervention_unit_id = '';
    r.l.heroic_intervention_pending_charge = {};
    r.l.heroic_intervention_player = 0;
    r.tx.emit({ type: 'charge_resolved', unitId, success: false, result: { reason: 'charge roll too low', heroic_intervention: true } });
    return false;
  }
  r.l._cus11e_selfless_pending = true;
  r.tx.emit({ type: 'phase_signal', name: 'charge_path_tools_enabled', data: { unit_id: unitId, rolled_distance: total } });
  // The move is this player's to make, often in the opponent's turn: the room waits on the seat of an open decision, and on
  // the active player when there is none (who can do nothing here, so the game stood still).
  if (!r.ctx.seats.isAi(player)) r.tx.emit({ type: 'decision_required', kind: 'heroic_intervention', player, data: { eligible_units: [], charging_unit_id: '', move_only: true } });
  return true;
}

export const CHARGE_WINDOW_SPEC: WindowPhaseSpec = {
  phaseType: PHASE,
  resume: {
    _resume_after_declares_charge_window: (w, rctx) => {
      const r = resumeRun(w);
      return finish(r, afterDeclaresChargeWindows(r, str(rctx.unit_id ?? '')));
    },
    _resume_after_ended_charge_move_window: (w, rctx) => {
      const r = resumeRun(w);
      return finish(r, afterEndedChargeMoveWindows(r, str(rctx.unit_id ?? ''), []));
    },
    _cus11e_resume_after_charge_phase_start: () => result(true, []),
    _cus11e_resume_after_charge_phase_end: (w) => {
      const r = resumeRun(w);
      logPhase(r, 'charge_phase_end answered — continuing the end of the Charge phase');
      return finish(r, processEndCharge(r));
    },
  },
  executeFollowup(w, player, windowId, followup) {
    if (str(followup.type ?? '') === 'cus11e_selfless_service') {
      const r = begin(w.ctx, w.state, w.tx, w);
      const paused = cus11eBeginSelflessService(r, player, followup);
      commit(r);
      return paused;
    }
    windowError(w, `unsupported followup '${str(followup.type ?? '?')}' from window ${windowId} (P${player}) in phase ${PHASE} — no executor; effect skipped`);
    return false;
  },
};

// ── failure tooltips (ChargePhase.FAIL_CATEGORY_TOOLTIPS / get_failure_category_tooltip) ──

const FAIL_CATEGORY_TOOLTIPS: { [category: string]: string } = {
  INSUFFICIENT_ROLL: 'The 2D6 charge roll was too low for any model to reach engagement range ({er}) of the declared targets. Try charging closer targets or units with fewer declared targets.',
  DISTANCE: "A model's movement path exceeded the rolled charge distance. Each model can move at most the rolled distance in inches during a charge move.",
  ENGAGEMENT: 'The charging unit must end its move with at least one model within engagement range ({er}) of EVERY declared target. If you declared multiple targets, you must reach all of them.',
  NON_TARGET_ER: 'No charging model may end within engagement range ({er}) of an enemy unit that was NOT declared as a charge target. Plan your movement to avoid non-target enemies.',
  COHERENCY: 'All models in the unit must maintain unit coherency (within 2" horizontally and 5" vertically of at least one other model) after the charge move completes.',
  OVERLAP: 'Models cannot end their charge movement overlapping with other models (friendly or enemy). Reposition to avoid base overlaps.',
  BASE_CONTACT: 'Charge Move 11.04: any charging model that CAN end its move within 1" of a charge target (while still satisfying every other charge condition) MUST do so. Drag that model in — it snaps to base contact, which always satisfies the 1" requirement.',
  DIRECTION: 'Each model making a charge move must end that move closer to at least one of the charge target units than it started. Reposition the model so it ends nearer to a declared target.',
  MUST_END_CLOSER: 'Each model making a charge move must end closer to at least one declared charge target than it started. Models cannot move laterally or away from all targets during a charge.',
  WALL: 'Models cannot end their charge movement overlapping a terrain wall. Models may move through walls during the charge (per their keywords), but the final position must be clear of every wall segment.',
  TERRAIN: 'A model\'s charge path passes through a solid terrain feature (such as a ruin wall) it cannot cross. Infantry-type units move through dense terrain freely and Fly units charge over it; other units must go around.',
};

const FAIL_INSUFFICIENT_ROLL_TOOLTIP_11E =
  '11.04: a charge target must be within 12" AND within the charge roll, measured base to base — the 2D6 result must be at least the distance to the target (engagement range does not add to it). No enemy was within the roll (or terrain stopped every model reaching engagement range, {er}), so the charge failed and the unit does not move. An unmodified roll of 2 never succeeds.';

/** ChargePhase.get_failure_category_tooltip (11e). */
export function chargeFailureTooltip(category: string): string {
  let text = FAIL_CATEGORY_TOOLTIPS[category] ?? 'Charge failed due to an unknown constraint.';
  if (category === FAIL.INSUFFICIENT_ROLL) text = FAIL_INSUFFICIENT_ROLL_TOOLTIP_11E;
  return text.replaceAll('{er}', '2"');
}

// ── get_available_actions ──────────────────────────────────────────────

/** ChargePhase.get_available_actions: the decisions pending first (they block), then declare / roll / move / complete / end. */
export function chargeAvailableActions(ctx: EngineContext, state: State): Dict[] {
  const l = chargeLocal(state);
  const actions: Dict[] = [];
  const cp = currentPlayer(state);
  if (l.awaiting_ability_reroll && l.ability_reroll_unit_id !== '') {
    const ab = chargeRerollAbilityName(ctx, state, l.ability_reroll_unit_id);
    actions.push({ type: 'USE_ABILITY_REROLL', actor_unit_id: l.ability_reroll_unit_id, description: `Use ${ab} — re-roll charge dice (free)` });
    actions.push({ type: 'DECLINE_ABILITY_REROLL', actor_unit_id: l.ability_reroll_unit_id, description: 'Keep original charge roll' });
    return actions;
  }
  if (l.awaiting_reroll_decision && l.reroll_pending_unit_id !== '') {
    actions.push({ type: 'USE_COMMAND_REROLL', actor_unit_id: l.reroll_pending_unit_id, description: 'Use Command Re-roll on charge dice' });
    actions.push({ type: 'DECLINE_COMMAND_REROLL', actor_unit_id: l.reroll_pending_unit_id, description: 'Decline Command Re-roll' });
    return actions;
  }
  if (l.awaiting_fire_overwatch) {
    for (const u of l.fire_overwatch_eligible_units) actions.push({ type: 'USE_FIRE_OVERWATCH', actor_unit_id: u, enemy_unit_id: l.fire_overwatch_enemy_unit_id, player: l.fire_overwatch_player, description: `Fire Overwatch with ${str(u)}` });
    actions.push({ type: 'DECLINE_FIRE_OVERWATCH', player: l.fire_overwatch_player, description: 'Decline Fire Overwatch' });
    return actions;
  }
  if (l.awaiting_heroic_intervention) {
    actions.push({ type: 'USE_HEROIC_INTERVENTION', player: l.heroic_intervention_player, charging_unit_id: l.heroic_intervention_charging_unit_id, description: 'Use Heroic Intervention' });
    actions.push({ type: 'DECLINE_HEROIC_INTERVENTION', player: l.heroic_intervention_player, description: 'Decline Heroic Intervention' });
    return actions;
  }
  if (l.awaiting_tank_shock && l.tank_shock_vehicle_unit_id !== '') {
    actions.push({ type: 'USE_TANK_SHOCK', actor_unit_id: l.tank_shock_vehicle_unit_id, description: 'Use Tank Shock' });
    actions.push({ type: 'DECLINE_TANK_SHOCK', actor_unit_id: l.tank_shock_vehicle_unit_id, description: 'Decline Tank Shock' });
    return actions;
  }
  const hiPend = l.heroic_intervention_pending_charge;
  if (l.heroic_intervention_unit_id !== '' && !isEmpty(hiPend) && hasOwn(hiPend, 'distance')) {
    actions.push({ type: 'APPLY_HEROIC_INTERVENTION_MOVE', actor_unit_id: l.heroic_intervention_unit_id, rolled_distance: hiPend.distance ?? 0, target_ids: hiPend.targets ?? [], player: l.heroic_intervention_player, description: `Apply Heroic Intervention movement for ${l.heroic_intervention_unit_id}` });
    actions.push({ type: 'ABORT_HEROIC_INTERVENTION_MOVE', actor_unit_id: l.heroic_intervention_unit_id, player: l.heroic_intervention_player, description: `Heroic Intervention fails — ${l.heroic_intervention_unit_id} cannot reach engagement range` });
    return actions;
  }
  const e = chargeEnv(ctx, state);
  const mine = unitsForPlayer(state, cp);
  // Read-only enumeration: the per-enumeration charge memo (queries.ts withChargeQueryScope).
  withChargeQueryScope(state, () => {
  for (const [unitId, unit] of mine) {
    if (!(canUnitCharge(e, unit, cp) && !l.completed_charges.includes(unitId))) continue;
    const nm = str(unit.meta?.name ?? unitId);
    if (!hasOwn(l.pending_charges, unitId)) {
      const eligible = eligibleTargetsForUnit(e, unitId, cp);
      ctx.logger.info(() => `[ChargePhase] get_available_actions: ${unitId} can_charge=true, eligible_targets=${Object.keys(eligible).length}`);
      for (const tid of Object.keys(eligible)) actions.push({ type: 'DECLARE_CHARGE', actor_unit_id: unitId, payload: { target_unit_ids: [tid] }, description: `Declare charge: ${nm} -> ${str(eligible[tid].name)}` });
      actions.push({ type: 'SKIP_CHARGE', actor_unit_id: unitId, description: 'Skip charge for ' + nm });
    } else if (!hasOwn(l.pending_charges[unitId], 'distance')) {
      actions.push({ type: 'CHARGE_ROLL', actor_unit_id: unitId, description: 'Roll 2D6 for charge distance' });
    } else {
      const c = l.pending_charges[unitId] as Dict;
      actions.push({ type: 'APPLY_CHARGE_MOVE', actor_unit_id: unitId, rolled_distance: c.distance, target_ids: c.targets ?? [], selectable_targets: c.selectable_targets ?? [], description: 'Apply charge movement for ' + nm });
      // GODOT DEFECT AI2-CHARGE-FAIL-LISTED: after the roll Godot lists only the move, yet its validator accepts
      // SKIP_CHARGE there and its AI sends it when no legal charge move exists (11e: the charge fails). Fixed: the
      // list offers that way out too, so a list-driven client (the board, the human-game runner) sees it.
      if (!godotDefect(ctx, 'AI2-CHARGE-FAIL-LISTED')) actions.push({ type: 'SKIP_CHARGE', actor_unit_id: unitId, description: `Charge fails — ${nm} does not make a charge move` });
    }
  }
  });
  const cur = l.current_charging_unit;
  if (cur !== null && l.units_that_charged.includes(cur) && !l.completed_charges.includes(cur)) {
    const u = mine.find(([id]) => id === cur)?.[1] ?? {};
    actions.push({ type: 'COMPLETE_UNIT_CHARGE', actor_unit_id: cur, description: 'Complete charge for ' + str(u.meta?.name ?? cur) });
  }
  actions.push({ type: 'END_CHARGE', description: 'End Charge Phase' });
  return actions;
}

/** ChargePhase.get_eligible_charge_units */
export function eligibleChargeUnits(ctx: EngineContext, state: State): string[] {
  const l = chargeLocal(state);
  const cp = currentPlayer(state);
  const e = chargeEnv(ctx, state);
  return withChargeQueryScope(state, () =>
    unitsForPlayer(state, cp)
      .filter(([id, u]) => canUnitCharge(e, u, cp) && !l.completed_charges.includes(id))
      .map(([id]) => id),
  );
}

// ── the oracle gap: actions that complete the phase are never recorded ──

/**
 * The action Godot dispatched that completed the Charge phase inside
 * process_action, which a recorded game cannot contain (PhaseManager
 * disconnects the outgoing instance's action_taken before BasePhase emits
 * it). Inferred from the phase state: a pending Heroic Intervention move ->
 * APPLY (when Godot's step moved the unit) or ABORT; an open HI decision ->
 * DECLINE; otherwise END_CHARGE.
 */
/**
 * AIDecisionMaker._decide_heroic_intervention's 11e mode: LEAP TO DEFEND when a charged enemy is
 * in reach, else INTO THE FRAY when an enemy is within 6", else LEAP (its FIX_HI_CHARGE_ODDS
 * override is not reproduced; the RNG counter and the next hash point verify the outcome).
 */
function hiMode(state: State, unitId: string, player: number): string {
  if (closestHiTarget11e(state, unitId, player, 12.0, true) !== '') return 'leap_to_defend';
  return closestHiTarget11e(state, unitId, player, 6.0, false) !== '' ? 'into_the_fray' : 'leap_to_defend';
}

/**
 * A HEROIC INTERVENTION `player` used in this Charge phase whose move has not been made: the
 * last heroic_intervention row of usage_history (this battle round, Charge phase) whose unit has
 * no heroic_intervention flag yet ('' = none).
 */
function heroicInterventionUsedThisPhase(state: State, player: number): string {
  const rows = ((state.stratagem_manager?.usage_history?.[String(player)] ?? []) as Dict[]).filter((e) => str(e?.stratagem_id ?? '').startsWith('heroic_intervention'));
  const last = rows[rows.length - 1];
  if (last === undefined) return '';
  if (Math.trunc(Number(last.phase ?? -1)) !== PHASE || Math.trunc(Number(last.turn ?? -1)) !== Math.trunc(Number(state.meta?.battle_round ?? 0))) return '';
  if (Math.trunc(Number(last.active_player ?? 0)) !== Math.trunc(Number(state.meta?.active_player ?? 0))) return '';
  const uid = str(last.target_unit_id ?? '');
  const u = getUnit(state, uid);
  if (isEmpty(u) || u.flags?.heroic_intervention === true) return '';
  return uid;
}

/** The HI unit's model moves Godot wrote in `changes` ({model_id: [from, to]}), whole or per-component position sets. */
function hiMovedPaths(state: State, uid: string, changes: readonly Change[]): Dict {
  const models = (getUnit(state, uid).models ?? []) as Dict[];
  const to = new Map<number, { x: number; y: number }>();
  for (const c of changes) {
    if (c.op !== 'set') continue;
    const m = /^units\.([^.]+)\.models\.(\d+)\.position(?:\.(x|y))?$/.exec(String(c.path));
    if (m === null || m[1] !== uid) continue;
    const i = Number(m[2]);
    const cur = to.get(i) ?? { ...chargeModelPos(models[i] ?? {}) };
    if (m[3] === undefined) {
      const v = (c.value ?? {}) as Dict;
      cur.x = Number(v.x);
      cur.y = Number(v.y);
    } else cur[m[3] as 'x' | 'y'] = Number(c.value);
    to.set(i, cur);
  }
  const moved: Dict = {};
  for (const [i, p] of to) {
    const model = models[i] ?? {};
    const from = chargeModelPos(model);
    moved[str(model.id ?? '')] = [[from.x, from.y], [p.x, p.y]];
  }
  return moved;
}

/**
 * The unit a recorded step shows `player` spending HEROIC INTERVENTION on: a heroic_intervention
 * row of stratagem_manager.usage_history.<player> that the state does not have yet ('' = none).
 */
function recordedHeroicInterventionUse(state: State, player: number, changes: readonly Change[]): string {
  const isHi = (e: unknown): boolean => str((e as Dict)?.stratagem_id ?? '').startsWith('heroic_intervention');
  const have = ((state.stratagem_manager?.usage_history?.[String(player)] ?? []) as unknown[]).filter(isHi).length;
  let rows: unknown[] | null = null;
  for (const c of changes) {
    if (c.op === 'set' && String(c.path) === `stratagem_manager.usage_history.${player}` && Array.isArray(c.value)) rows = c.value as unknown[];
  }
  if (rows === null) return '';
  const hi = rows.filter(isHi);
  return hi.length > have ? str((hi[hi.length - 1] as Dict).target_unit_id ?? '') : '';
}

export function chargeUnrecordedCompletion(ctx: EngineContext, state: State, step: { changes: readonly Change[]; laterChanges?: readonly Change[] }): Action | null {
  const player = Math.trunc(Number(state.meta?.active_player ?? 0));
  // A cold start (segment replay from Godot's recorded state): ChargePhase's members are not in
  // the recorded state, so phase_state.charge is absent. Godot records END_CHARGE only when it did
  // NOT complete the phase, i.e. when it left the 11e end-of-phase Heroic Intervention offer open
  // (processEndCharge); an END_CHARGE that completes the phase is never recorded. So with an HI
  // offer for the defender here, END_CHARGE is behind us and the offer is what is pending: rebuild
  // the members END_CHARGE left and answer the offer. Without one, END_CHARGE itself is unrecorded.
  if (!hasOwn(state.phase_state, S)) {
    const defender = player === 1 ? 2 : 1;
    const hiUnit = heroicInterventionUsedThisPhase(state, defender);
    if (hiUnit !== '') {
      // USE_HEROIC_INTERVENTION is behind us too (recorded: its roll succeeded, so it did not
      // complete the phase) and its move is pending: rebuild the pending charge it left (target,
      // mode, 2D6) and replay the move Godot made (laterChanges).
      // The mode (AIDecisionMaker's, odds override included) picks the target deterministically
      // (_closest_hi_target_11e): keep the first mode, heuristic first, whose target makes the
      // move Godot made (laterChanges) valid.
      const first = hiMode(state, hiUnit, defender);
      // The 2D6: USE_HEROIC_INTERVENTION built the last test-mode generator (nothing draws between
      // it and the AI's move), i.e. the one at counter - 1 -> counter. Outside test mode: unknown,
      // the mode's maximum.
      const seeds = ctx.seeds;
      const rolls: number[] = seeds.testModeSeed !== null && seeds.counter > 0 ? new SeedSource({ testModeSeed: seeds.testModeSeed, counter: seeds.counter - 1 }).newRng().rollD6(2) : [];
      const pendingFor = (m: string): Dict => {
        const t = closestHiTarget11e(state, hiUnit, defender, m === 'into_the_fray' ? 6.0 : 12.0, m !== 'into_the_fray');
        const total = rolls.length === 2 ? rolls[0] + rolls[1] : 12;
        return { targets: t === '' ? [] : [t], mode: m, declared_at: 0, distance: m === 'into_the_fray' ? Math.min(total, 6) : total, dice_rolls: rolls, reconstructed: true };
      };
      const moves = hiMovedPaths(state, hiUnit, step.laterChanges ?? []);
      let pending = pendingFor(first);
      if (Object.keys(moves).length > 0) {
        for (const m of [first, first === 'into_the_fray' ? 'leap_to_defend' : 'into_the_fray']) {
          const cand = pendingFor(m);
          if (validateChargeMovementConstraints(chargeEnv(ctx, state), hiUnit, moves, cand, player).valid) {
            pending = cand;
            break;
          }
        }
      }
      const mode = str(pending.mode);
      const target = str((pending.targets as string[])[0] ?? '');
      state.phase_state = {
        ...(state.phase_state ?? {}),
        [S]: {
          ...clone(CHARGE_DEFAULT),
          _declaration_seq: 0,
          _deferred_objective_check: false,
          _cus11e_charge_end_done: true,
          _hi_end_phase_offered: true,
          awaiting_heroic_intervention: false,
          heroic_intervention_player: defender,
          heroic_intervention_unit_id: hiUnit,
          heroic_intervention_charging_unit_id: '',
          heroic_intervention_pending_charge: pending,
          _hi_pending_phase_complete: true,
        },
      };
      ctx.logger.info(() => `ChargePhase: cold start after a recorded USE_HEROIC_INTERVENTION — rebuilt ${hiUnit}'s pending Heroic Intervention move (${mode}, target ${target})`);
    }
  }
  if (!hasOwn(state.phase_state, S)) {
    const defender = player === 1 ? 2 : 1;
    const check = isHeroicInterventionAvailable(ctx, state, defender);
    const offered = check.available && heroicInterventionEligibleUnits11e(ctx, state, defender).length > 0;
    if (!offered) return { type: 'END_CHARGE', player };
    state.phase_state = {
      ...(state.phase_state ?? {}),
      [S]: {
        ...clone(CHARGE_DEFAULT),
        _declaration_seq: 0,
        _deferred_objective_check: false,
        _cus11e_charge_end_done: true,
        _hi_end_phase_offered: true,
        awaiting_heroic_intervention: true,
        heroic_intervention_player: defender,
        heroic_intervention_charging_unit_id: '',
        _hi_pending_phase_complete: true,
      },
    };
    ctx.logger.info(() => `ChargePhase: cold start after a recorded END_CHARGE — rebuilt the open end-of-phase Heroic Intervention offer for Player ${defender}`);
  }
  const l = chargeLocal(state);
  if (l.heroic_intervention_unit_id !== '' && !isEmpty(l.heroic_intervention_pending_charge)) {
    const uid = l.heroic_intervention_unit_id;
    // ChargePhase._process_apply_heroic_intervention_move completes the phase BEFORE its move
    // diffs are applied, so a completing move's positions are not in the phase step: they land
    // after the FIGHT entry, in the next action's unrecorded diffs (position or position.x/.y).
    let moved = hiMovedPaths(state, uid, step.changes);
    if (Object.keys(moved).length === 0) moved = hiMovedPaths(state, uid, step.laterChanges ?? []);
    if (Object.keys(moved).length > 0) return { type: 'APPLY_HEROIC_INTERVENTION_MOVE', actor_unit_id: uid, payload: { per_model_paths: moved }, player: l.heroic_intervention_player };
    return { type: 'ABORT_HEROIC_INTERVENTION_MOVE', actor_unit_id: uid, player: l.heroic_intervention_player };
  }
  if (l.awaiting_heroic_intervention) {
    const used = recordedHeroicInterventionUse(state, l.heroic_intervention_player, step.changes);
    if (used !== '') {
      // AIDecisionMaker._decide_heroic_intervention's mode (its FIX_HI_CHARGE_ODDS override is not
      // reproduced; the RNG counter and the next hash point verify the roll it led to).
      const hp = l.heroic_intervention_player;
      const mode = hiMode(state, used, hp);
      return { type: 'USE_HEROIC_INTERVENTION', player: hp, unit_id: used, mode };
    }
    return { type: 'DECLINE_HEROIC_INTERVENTION', player: l.heroic_intervention_player };
  }
  return { type: 'END_CHARGE', player };
}

// ── the handler ────────────────────────────────────────────────────────

const BASE_HANDLER: PhaseHandler = setupPhaseHandler({
  phase: PHASE,
  section: S,
  availableActions: chargeAvailableActions,
  defaults: () => ({ ...clone(CHARGE_DEFAULT), _declaration_seq: 0, _deferred_objective_check: false }),
  actionTypes: CHARGE_ACTIONS,
  onEnter,
  onExit,
  validate,
  process,
  shouldComplete,
});

/** Godot's end of frame: the deferred objective check a charge move queued (also run before the next action). */
function chargeEndOfFrame(ctx: EngineContext, state: State, tx: Tx): void {
  if (!hasOwn(state.phase_state, S) || !chargeLocal(state)._deferred_objective_check) return;
  const r = begin(ctx, state, tx);
  runDeferred(r);
  commit(r);
}

/** The Charge phase (11e) with the stratagem-window framework. */
export const CHARGE_PHASE_HANDLER: PhaseHandler & { unrecordedCompletion: typeof chargeUnrecordedCompletion; availableActions: typeof chargeAvailableActions } = {
  ...withStratagemWindows(BASE_HANDLER, CHARGE_WINDOW_SPEC),
  unrecordedCompletion: chargeUnrecordedCompletion,
  // ChargePhase.get_available_actions (the AI driver's duck-typed source of legal actions).
  availableActions: chargeAvailableActions,
  endOfFrame: chargeEndOfFrame,
};

// Re-exported for tests and the preview layer.
export { pathEnd };
