// phases/MovementPhase.gd as a PhaseHandler (checklist 2.12), wrapped by the
// stratagem-window framework (BasePhase.gd's window parts, src/engine/windows).
//
// Lifecycle: enter resets phase_state.movement (a fresh Godot Node), takes the
// engagement snapshot (OA-8), runs UnitAbilityManager.on_movement_phase_start
// and clear_scatter_turn_tracking, completes the phase when no unit can move
// (_initialize_movement), else opens movement_phase_start for both players.
// exit runs UnitAbilityManager.on_movement_phase_end, StratagemManager.on_phase_end.
//
// Deferred work (port-inventory §6 N14): MissionManager.call_deferred(
// "check_all_objectives", false) after a confirmed move / set-up runs at the
// start of the next action of the phase (Godot: the idle frame after the
// action, after its replay hash point), or as the phase is left.
//
// Codex rules reach the phase through ctx.codex hook sites only; the Ork /
// Custodes / SM follow-ups whose bodies are Phase 3 (Z1-Z5) raise
// UnportedRuleError naming their owner.

import { assaultDisembarkGate, processSkipAssaultDisembark, validateSkipAssaultDisembark } from './assault-disembark.ts';
import type { Change } from '../../core/diff.ts';
import type { Action, EngineContext, PhaseHandler, ProcessResult, State, Validation } from '../../core/registry.ts';
import { Tx } from '../../core/tx.ts';
import { godotDefect } from '../../engine/defects.ts';
import { cloneValue } from '../../core/diff.ts';
import { SILENT_LOGGER } from '../../engine/context.ts';
import { str as gdStr } from '../../compat/format.ts';
import { Phase, UnitStatus } from '../../state/schema.ts';
import { withStratagemWindows } from '../../engine/windows/handler.ts';
import { openStratagemWindowBothPlayers } from '../../engine/windows/queue.ts';
import { getPendingStratagemWindowDecider } from '../../engine/windows/state.ts';
import { REACTIVE_MOVE_ACTIONS, reactiveMoveGate } from './reactive-normal.ts';
import { checkAllObjectives } from '../../missions/control.ts';
import { clearScatterTurnTracking, onMovementPhaseEnd, onMovementPhaseStart } from '../../abilities/unit.ts';
import { onPhaseEnd as strategemPhaseEnd } from '../../stratagems/effects.ts';
import { canUseStratagem } from '../../stratagems/validate.ts';
import { useStratagem } from '../../stratagems/use.ts';
import { currentPlayer, isUnitDestroyedCheck, unitsForPlayer } from '../base.ts';
import { setupPhaseHandler } from '../base.ts';
import { unported } from '../unported.ts';
import { logPhase, mctx, result } from './context.ts';
import type { MCtx } from './context.ts';
import { alive, effectiveEr, ifPosFaithful, inErShapeAware, modelPos, unplaced } from './geometry.ts';
import { pxModelCache } from '../../rules/state-geometry.ts';
import { ml, movementDefaults, setMl, SECTION } from './local.ts';
import type { Dict } from './local.ts';
import * as Mv from './moves.ts';
import * as Adv from './advance.ts';
import * as End from './end.ts';
import * as Res from './reserves.ts';
import * as Tr from './transports.ts';
import * as Re from './reactive.ts';
import { MOVEMENT_WINDOW_SPEC } from './spec.ts';
import { movementAvailableActions } from './available.ts';

export const MOVEMENT_ACTIONS: readonly string[] = [
  'BEGIN_NORMAL_MOVE',
  'BEGIN_ADVANCE',
  'BEGIN_FALL_BACK',
  'SET_MODEL_DEST',
  'STAGE_MODEL_MOVE',
  'BEGIN_MODEL_DRAG',
  'UNDO_LAST_MODEL_MOVE',
  'RESET_UNIT_MOVE',
  'CONFIRM_UNIT_MOVE',
  'REMAIN_STATIONARY',
  'LOCK_MOVEMENT_MODE',
  'SET_TAKE_TO_SKIES',
  'SET_ADVANCE_BONUS',
  'END_MOVEMENT',
  'DISEMBARK_UNIT',
  'CONFIRM_DISEMBARK',
  'EMBARK_UNIT',
  'PLACE_REINFORCEMENT',
  'CUS11E_SELECT_INGRESS_UNIT',
  'USE_STRATAGEM',
  'USE_COMMAND_REROLL',
  'DECLINE_COMMAND_REROLL',
  'USE_FIRE_OVERWATCH',
  'DECLINE_FIRE_OVERWATCH',
  'APPLY_SAVES',
  'ALLOCATE_SAVES',
  'USE_RAPID_INGRESS',
  'DECLINE_RAPID_INGRESS',
  'PLACE_RAPID_INGRESS_REINFORCEMENT',
  'USE_KRUMP_AND_RUN',
  'DECLINE_KRUMP_AND_RUN',
  'APPLY_PIVOT_COST',
  'BEGIN_SURGE_MOVE',
  'USE_SCATTER',
  'DECLINE_SCATTER',
  'SKIP_ASSAULT_DISEMBARK',
  'END_COMMAND',
];

const valid = (): Validation => ({ valid: true, errors: [] });
const invalid = (...errors: string[]): Validation => ({ valid: false, errors });

/** MovementPhase._compute_engagement_snapshot: unit_id -> [enemy unit ids] for every engaged deployed unit. */
export function computeEngagementSnapshot(state: State): Dict {
  const out: Dict = {};
  const units = (state.units ?? {}) as Dict;
  const px = pxModelCache();
  const y31 = ifPosFaithful(state);
  for (const uid of Object.keys(units)) {
    const u = units[uid] as Dict;
    if (isUnitDestroyedCheck(u)) continue;
    if ((u.status ?? 0) != UnitStatus.DEPLOYED) continue;
    const owner = Math.trunc(Number(u.owner ?? 0));
    const engaged: string[] = [];
    for (const mo of (u.models ?? []) as Dict[]) {
      if (!alive(mo)) continue;
      if (unplaced(y31, mo, modelPos(mo))) continue;
      for (const eid of Object.keys(units)) {
        if (eid === uid || engaged.includes(eid)) continue;
        const eu = units[eid] as Dict;
        if (Math.trunc(Number(eu.owner ?? 0)) === owner) continue;
        if (isUnitDestroyedCheck(eu)) continue;
        if ((eu.status ?? 0) != UnitStatus.DEPLOYED) continue;
        let found = false;
        for (const em of (eu.models ?? []) as Dict[]) {
          if (!alive(em)) continue;
          if (unplaced(y31, em, modelPos(em))) continue;
          if (inErShapeAware(mo, em, effectiveEr(), px)) {
            engaged.push(eid);
            found = true;
            break;
          }
        }
        if (found) break;
      }
    }
    if (engaged.length > 0) out[uid] = engaged;
  }
  return out;
}

/** MovementPhase._initialize_movement: can the active player move anything (or bring in reserves)? */
function canMoveAnything(m: MCtx): boolean {
  const player = currentPlayer(m.state);
  for (const [, u] of unitsForPlayer(m.state, player)) {
    if ((u.status ?? 0) == UnitStatus.DEPLOYED) return true;
    if (u.embarked_in !== null && u.embarked_in !== undefined) return true;
  }
  const round = Number(m.state.meta?.battle_round ?? 1);
  const ld = lightningDescentReserves(m, player);
  if (round >= 2 || ld.length > 0) {
    const reserves = round >= 2 ? reservesForPlayer(m.state, player) : ld;
    if (reserves.length > 0) {
      logPhase(m, () => `No deployed units can move, but ${reserves.length} reserve units available for reinforcement`);
      return true;
    }
  }
  return false;
}

/** GameState.get_reserves_for_player. */
export function reservesForPlayer(state: State, player: number): string[] {
  const out: string[] = [];
  const units = (state.units ?? {}) as Dict;
  for (const id of Object.keys(units)) if (units[id].owner == player && units[id].status == UnitStatus.IN_RESERVES) out.push(id);
  return out;
}

/** MovementPhase._cus11e_lightning_descent_reserves: reserve units that may arrive in battle round 1 (codex hooks). */
export function lightningDescentReserves(m: MCtx, player: number): string[] {
  const env = { ctx: m.ctx, state: m.state };
  const out: string[] = [];
  for (const rid of reservesForPlayer(m.state, player)) if (m.ctx.codex.any('can_ingress_first_round', env, m.state.units[rid])) out.push(rid);
  for (const hk of m.ctx.codex.concat('high_king_first_round_units', env, player) as unknown[]) if (!out.includes(gdStr(hk))) out.push(gdStr(hk));
  return out;
}

/**
 * A Rapid Ingress pick still waiting for its set-up when the game was saved: the RAPID INGRESS use of this
 * battle round, made in THIS Movement phase (the record's active player is the phase's), on a unit still in
 * reserves. Only a load re-enters the phase that holds such a record: in play the pick is set up (or the phase
 * holds, Y3-5) before the phase ends, and the next Movement phase has the other active player. '' when none.
 */
function pendingRapidIngressPick(state: State): { unit: string; player: number } | null {
  const history = ((state as Dict).stratagem_manager?.usage_history ?? {}) as Dict;
  const turn = Number(state.meta?.battle_round ?? 0);
  const active = currentPlayer(state);
  for (const p of Object.keys(history)) {
    const recs = (history[p] ?? []) as Dict[];
    for (let i = recs.length - 1; i >= 0; i--) {
      const r = recs[i];
      if (!/rapid_ingress/.test(gdStr(r.stratagem_id ?? '')) || Number(r.phase) !== Phase.MOVEMENT || Number(r.turn) !== turn || Number(r.active_player) !== active) continue;
      const uid = gdStr(r.target_unit_id ?? '');
      if (uid !== '' && Number(state.units?.[uid]?.status) === UnitStatus.IN_RESERVES) return { unit: uid, player: Number(r.player ?? p) };
    }
  }
  return null;
}

function onEnter(ctx: EngineContext, state: State, tx: Tx) {
  const m = mctx(ctx, state, tx);
  logPhase(m, 'Entering Movement Phase');
  // GODOT DEFECT Z3-7 (.llm/godot-defects-copied.md): a load re-enters the saved phase (Main._refresh_after_load ->
  // PhaseManager.transition_to_phase) and MovementPhase._on_phase_enter clears the Rapid Ingress pick
  // (MovementPhase.gd:286-289), while the stratagem's use and its CP stay spent: the unit can no longer be set up
  // ("No Rapid Ingress unit selected") and Rapid Ingress is not offered again. Fixed: the pick is kept.
  if (!godotDefect(ctx, 'Z3-7')) {
    const pick = pendingRapidIngressPick(state);
    if (pick !== null) {
      setMl(tx, '_rapid_ingress_unit_id', pick.unit);
      setMl(tx, '_rapid_ingress_player', pick.player);
      // the set-up is that player's open decision again (a room opens decisions from events only; the pick's own
      // decision was opened by the USE that the saved game no longer carries)
      tx.emit({ type: 'decision_required', kind: 'rapid_ingress', player: pick.player, data: { eligible_units: [], unit_id: pick.unit } });
      logPhase(m, () => `Rapid Ingress: P${pick.player}'s pick ${pick.unit} kept across the load (Z3-7 fixed)`);
    }
  }
  setMl(tx, '_engagement_at_phase_start', computeEngagementSnapshot(state));
  const n = Object.keys(ml(state)._engagement_at_phase_start).length;
  if (n > 0) ctx.logger.info(() => `MovementPhase: OA-8 engagement snapshot — ${n} units in engagement at phase start`);
  onMovementPhaseStart(ctx, state, tx);
  clearScatterTurnTracking(state, tx);
  if (!canMoveAnything(m)) {
    logPhase(m, 'No units available for movement, completing phase');
    return { complete: 'now' as const };
  }
  if (openStratagemWindowBothPlayers(m.w, 'movement_phase_start', { phase: 'movement' }, '_resume_after_movement_phase_start')) {
    logPhase(m, () => `Waiting for Player ${getPendingStratagemWindowDecider(state)}'s movement_phase_start stratagem decision`);
  }
  return undefined;
}

function onExit(ctx: EngineContext, state: State, tx: Tx): void {
  flushDeferred(ctx, state, tx);
  logPhase(ctx, 'Exiting Movement Phase');
  onMovementPhaseEnd(ctx, state, tx);
  strategemPhaseEnd(ctx, state, tx, Phase.MOVEMENT);
}

/** MissionManager.check_all_objectives(false) requested by call_deferred during an earlier action. */
export function flushDeferred(ctx: EngineContext, state: State, tx: Tx): void {
  if (ml(state)._deferred_objective_check) {
    setMl(tx, '_deferred_objective_check', false);
    const r = checkAllObjectives(state, ctx, { phaseEnd: false });
    tx.apply('deferred', r.changes);
    for (const e of r.events) tx.emit(e);
  }
  const init = (ml(state)._deferred_disembark_init ?? []) as string[];
  if (init.length > 0) {
    setMl(tx, '_deferred_disembark_init', []);
    const m = mctx(ctx, state, tx);
    for (const id of init) Tr.initializeMovementForDisembarkedUnit(m, id);
  }
}

/** BasePhase/MovementPhase.validate_action. */
function validate(ctx: EngineContext, state: State, action: Action): Validation {
  // validate never writes: a throwaway Tx-less view (window ctx is only read here).
  const m = { ctx, state, tx: null as unknown as Tx, w: null as never } as MCtx;
  const type = gdStr(action.type ?? '');
  const snap = ml(state)._snap_saves ?? {};
  if (Object.keys(snap).length > 0) {
    if (type === 'APPLY_SAVES') return End.validateSnapApplySaves(m, action) as Validation;
    if (type === 'ALLOCATE_SAVES') return End.validateSnapAllocateSaves(m, action) as Validation;
    if (!type.startsWith('DEBUG_')) return invalid(`Waiting for Player ${Math.trunc(Number(snap.defender ?? 0))} to allocate the FIRE OVERWATCH wounds (05.03)`);
  }
  const l = ml(state);
  // MovementPhase._ork11e_followup_gate: a human follow-up owns the phase.
  if (!type.startsWith('DEBUG_')) {
    const rmGate = reactiveMoveGate(state, action);
    if (rmGate !== null && !rmGate.valid) return rmGate;
    // The READIED BRAWLERS half (./assault-disembark.ts).
    const adGate = rmGate === null ? assaultDisembarkGate(state, action) : null;
    if (adGate !== null && !adGate.valid) return adGate;
  }
  // GODOT DEFECT Y3-4: validate_action gates only USE / DECLINE_COMMAND_REROLL on _awaiting_reroll_decision, so a second
  // BEGIN_ADVANCE re-rolls the Advance for free. Fixed (15.02: the re-roll is the player's one decision on that roll):
  // while it waits, no move begins, no unit remains stationary and the phase does not end.
  if (l._awaiting_reroll_decision && (type.startsWith('BEGIN_') || type === 'REMAIN_STATIONARY' || type === 'END_MOVEMENT') && !godotDefect(ctx, 'Y3-4')) {
    return invalid(`Decide the Command Re-roll for ${gdStr(l._reroll_pending_unit_id ?? '')}'s Advance roll first (15.02)`);
  }
  switch (type) {
    case 'BEGIN_NORMAL_MOVE':
    case 'BEGIN_ADVANCE':
      return Mv.validateBeginNormalMove(m, action) as Validation;
    case 'BEGIN_FALL_BACK':
      return Mv.validateBeginFallBack(m, action) as Validation;
    case 'SET_MODEL_DEST':
      return Mv.validateSetModelDest(m, action) as Validation;
    case 'STAGE_MODEL_MOVE':
      return Mv.validateStageModelMove(m, action) as Validation;
    case 'BEGIN_MODEL_DRAG':
      return Mv.validateBeginModelDrag(m, action) as Validation;
    case 'UNDO_LAST_MODEL_MOVE':
      return Mv.validateUndoLastModelMove(m, action) as Validation;
    case 'RESET_UNIT_MOVE':
      return Mv.validateResetUnitMove(m, action) as Validation;
    case 'CONFIRM_UNIT_MOVE':
      return Mv.validateConfirmUnitMove(m, action) as Validation;
    case 'REMAIN_STATIONARY':
      return Mv.validateRemainStationary(m, action) as Validation;
    case 'LOCK_MOVEMENT_MODE':
      return Mv.validateLockMovementMode(m, action) as Validation;
    case 'SET_TAKE_TO_SKIES':
      return Mv.validateSetTakeToSkies(m, action) as Validation;
    case 'SET_ADVANCE_BONUS':
      return Mv.validateSetAdvanceBonus(m, action) as Validation;
    case 'END_MOVEMENT':
      return End.validateEndMovement(m, action) as Validation;
    case 'DISEMBARK_UNIT':
      return Tr.validateDisembarkUnit(m, action) as Validation;
    case 'CONFIRM_DISEMBARK':
      return Tr.validateConfirmDisembark(m, action) as Validation;
    case 'EMBARK_UNIT':
      return Tr.validateEmbarkUnit(m, action) as Validation;
    case 'PLACE_REINFORCEMENT':
      return Res.validatePlaceReinforcement(m, action) as Validation;
    case 'CUS11E_SELECT_INGRESS_UNIT':
      return Res.validateSelectIngress(m, action) as Validation;
    case 'USE_STRATAGEM': {
      const sid = gdStr(action.stratagem_id ?? '');
      if (sid === '') return invalid('Missing stratagem_id');
      const v = canUseStratagem(ctx, state, currentPlayer(state), sid, gdStr(action.target_unit_id ?? ''));
      return v.can_use ? valid() : invalid(v.reason);
    }
    case 'USE_COMMAND_REROLL':
    case 'DECLINE_COMMAND_REROLL':
      return Adv.validateRerollDecision(m) as Validation;
    case 'USE_FIRE_OVERWATCH':
    case 'DECLINE_FIRE_OVERWATCH':
      // 10e per-move overwatch (P2-88): never offered at 11e (15.08 is the movement_phase_end window).
      if (!l._awaiting_fire_overwatch && !l._awaiting_overwatch_decision) return invalid('Not awaiting Fire Overwatch decision');
      return unported('10e', `MovementPhase._validate_${type.toLowerCase()} (10e P2-88 per-move overwatch)`);
    case 'USE_RAPID_INGRESS':
      return End.validateUseRapidIngress(m, action) as Validation;
    case 'DECLINE_RAPID_INGRESS':
      return End.validateDeclineRapidIngress(m) as Validation;
    case 'PLACE_RAPID_INGRESS_REINFORCEMENT':
      return Res.validatePlaceRapidIngressReinforcement(m, action) as Validation;
    case 'USE_KRUMP_AND_RUN':
    case 'DECLINE_KRUMP_AND_RUN':
      if (!l._awaiting_krump_and_run) return invalid(type === 'DECLINE_KRUMP_AND_RUN' ? 'Not awaiting Krump and Run decision' : 'Not awaiting Krump and Run decision');
      return unported(Mv.CODEX_ORKS, `MovementPhase ${type}`);
    case 'APPLY_PIVOT_COST':
      return Mv.validateApplyPivotCost(m, action) as Validation;
    case 'BEGIN_SURGE_MOVE':
      return Tr.validateBeginSurgeMove(m, action) as Validation;
    case 'USE_SCATTER':
      return Re.validateUseScatter(m, action as Dict) as Validation;
    case 'DECLINE_SCATTER':
      if (!l._awaiting_scatter) return invalid('Not awaiting Scatter! decision');
      return { valid: true };
    case 'SKIP_ASSAULT_DISEMBARK':
      return validateSkipAssaultDisembark(state, action);
    case 'END_COMMAND':
      return { valid: true };
  }
  return invalid('Unknown action type: ' + type);
}

/** MovementPhase.process_action. */
function process(ctx: EngineContext, state: State, action: Action, tx: Tx): ProcessResult {
  const m = mctx(ctx, state, tx);
  switch (gdStr(action.type ?? '')) {
    case 'BEGIN_NORMAL_MOVE':
      return Mv.processBeginNormalMove(m, action);
    case 'BEGIN_ADVANCE':
      return Adv.processBeginAdvance(m, action);
    case 'BEGIN_FALL_BACK':
      return Mv.processBeginFallBack(m, action);
    case 'SET_MODEL_DEST':
      return Mv.processSetModelDest(m, action);
    case 'STAGE_MODEL_MOVE':
      return Mv.processStageModelMove(m, action);
    case 'BEGIN_MODEL_DRAG':
      return Mv.processBeginModelDrag(m, action);
    case 'UNDO_LAST_MODEL_MOVE':
      return Mv.processUndoLastModelMove(m, action);
    case 'RESET_UNIT_MOVE':
      return Mv.processResetUnitMove(m, action);
    case 'CONFIRM_UNIT_MOVE':
      return Mv.processConfirmUnitMove(m, action);
    case 'REMAIN_STATIONARY':
      return Mv.processRemainStationary(m, action);
    case 'LOCK_MOVEMENT_MODE':
      return Mv.processLockMovementMode(m, action);
    case 'SET_TAKE_TO_SKIES':
      return Mv.processSetTakeToSkies(m, action);
    case 'SET_ADVANCE_BONUS':
      return Mv.processSetAdvanceBonus(m, action);
    case 'END_MOVEMENT':
      return End.processEndMovement(m, action);
    case 'DISEMBARK_UNIT':
      return Tr.processDisembarkUnit(m, action);
    case 'CONFIRM_DISEMBARK':
      return Tr.processConfirmDisembark(m, action);
    case 'EMBARK_UNIT':
      return Tr.processEmbarkUnit(m, action);
    case 'PLACE_REINFORCEMENT':
      return Res.processPlaceReinforcement(m, action);
    case 'CUS11E_SELECT_INGRESS_UNIT':
      return Res.processSelectIngress(m, action);
    case 'USE_STRATAGEM': {
      const sid = gdStr(action.stratagem_id ?? '');
      // Godot's S panel (Main._on_stratagem_panel_use_requested) calls StratagemManager.use_stratagem(player, sid, unit,
      // context) itself with the choice it prompted for (the enemy target, the ability, push it); the web panel sends it
      // as USE_STRATAGEM.context, so a HUMAN seat's is forwarded here (as the Fight phase does). An AI seat's use, or one
      // without a context, is _process_use_stratagem exactly ({}).
      const uctx = (action as Dict).context;
      const player = currentPlayer(state);
      const panelCtx = !(ctx.seats?.isAi?.(player) ?? false) && uctx !== null && typeof uctx === 'object' && !Array.isArray(uctx) ? (uctx as Dict) : {};
      const r = useStratagem(ctx, state, tx, player, sid, gdStr(action.target_unit_id ?? ''), panelCtx);
      if (!r.success) return result(false, [], gdStr(r.error ?? 'Stratagem use failed'));
      ctx.logger.info(() => `MovementPhase: Stratagem ${gdStr(r.stratagem_name ?? sid)} used (target=${gdStr(action.target_unit_id ?? '')})`);
      // StratagemManager.use_stratagem applied its diffs; Godot's result re-applies them (idempotent).
      return result(true, r.diffs);
    }
    case 'USE_COMMAND_REROLL':
      return Adv.processUseCommandReroll(m, action);
    case 'DECLINE_COMMAND_REROLL':
      return Adv.processDeclineCommandReroll(m, action);
    case 'APPLY_SAVES':
      return End.processSnapApplySaves(m, action);
    case 'ALLOCATE_SAVES':
      return End.processSnapAllocateSaves(m, action);
    case 'USE_RAPID_INGRESS':
      return End.processUseRapidIngress(m, action);
    case 'DECLINE_RAPID_INGRESS':
      return End.processDeclineRapidIngress(m, action);
    case 'PLACE_RAPID_INGRESS_REINFORCEMENT':
      return Res.processPlaceRapidIngressReinforcement(m, action);
    case 'APPLY_PIVOT_COST':
      return Mv.processApplyPivotCost(m, action);
    case 'BEGIN_SURGE_MOVE':
      return Tr.processBeginSurgeMove(m, action);
    case 'SKIP_ASSAULT_DISEMBARK':
      return processSkipAssaultDisembark(m, action);
    case 'USE_SCATTER':
      return Re.processUseScatter(m, action as Dict);
    case 'DECLINE_SCATTER':
      return Re.processDeclineScatter(m);
    case 'END_COMMAND':
      return result(true, []);
  }
  return result(false, [], 'Unknown action type: ' + gdStr(action.type ?? ''));
}

const inner: PhaseHandler = setupPhaseHandler({
  phase: Phase.MOVEMENT,
  section: SECTION,
  availableActions: (ctx, state) => movementAvailableActions(ctx, state),
  defaults: () => movementDefaults() as unknown as Dict,
  actionTypes: MOVEMENT_ACTIONS,
  onEnter,
  onExit,
  validate,
  process,
  shouldComplete: () => false,
});

const windowed = withStratagemWindows(inner, MOVEMENT_WINDOW_SPEC);

/**
 * The state the next action meets in Godot after a tactical disembark: call_deferred(
 * "_initialize_movement_for_disembarked_unit") ran in the idle frame after CONFIRM_DISEMBARK,
 * so the unit's NORMAL move is open when the next action is validated or offered (g71 action
 * 56 / g72 action 59: CONFIRM_UNIT_MOVE of the disembarked unit). Callers that do not run
 * endOfFrame (the replay, the AI driver) flush it only in process(), after validation: validate
 * and availableActions see a copy with it done. Only while one is pending (rare); the deferred
 * objective check does not change what is legal and stays with process / endOfFrame.
 */
function afterDeferredDisembark(ctx: EngineContext, state: State): State {
  const init = (ml(state)._deferred_disembark_init ?? []) as string[];
  if (init.length === 0) return state;
  const s = cloneValue(state);
  const tx = new Tx(s);
  setMl(tx, '_deferred_disembark_init', []);
  const m = mctx({ ...ctx, logger: SILENT_LOGGER }, s, tx);
  for (const id of init) Tr.initializeMovementForDisembarkedUnit(m, id);
  return s;
}

/**
 * MovementPhase.get_pending_stratagem_window_decider (MovementPhase.gd:5910): BasePhase's decider (the
 * pending window's owner), else the owner of a human-driven follow-up that holds the phase like a window —
 * the reactive normal move (_ork11e_reactive_move.player), the READIED BRAWLERS assault disembark
 * (_ork11e_assault_disembark.player), the snap-shooting saves (_snap_saves.defender). Optional
 * PhaseHandler hook (Y4's name, the Shooting phase's twin): the room / AI read the seat the game waits on.
 * Reads phase_state.movement between dispatches.
 */
export function movementPendingWindowDecider(_ctx: EngineContext, state: State): number {
  const decider = getPendingStratagemWindowDecider(state);
  if (decider > 0) return decider;
  const l = ml(state);
  const rm = (l._ork11e_reactive_move ?? {}) as Dict;
  if (Object.keys(rm).length > 0) return Math.trunc(Number(rm.player ?? 0));
  const ad = (l._ork11e_assault_disembark ?? {}) as Dict;
  if (Object.keys(ad).length > 0) return Math.trunc(Number(ad.player ?? 0));
  const snap = (l._snap_saves ?? {}) as Dict;
  if (Object.keys(snap).length > 0) return Math.trunc(Number(snap.defender ?? 0));
  return 0;
}

const RI_CROSS_TURN_ACTIONS: readonly string[] = ['USE_RAPID_INGRESS', 'DECLINE_RAPID_INGRESS', 'PLACE_RAPID_INGRESS_REINFORCEMENT'];

/**
 * MovementPhase.allows_cross_turn_action (MovementPhase.gd:5929): BasePhase's (the claimed player is the
 * decider above), else the non-active player answering / setting up its end-of-Movement RAPID INGRESS, else
 * the owner of a pre-existing reactive move (Krump and Run / Scatter! …) moving THAT unit with a
 * _REACTIVE_MOVE_ACTIONS action.
 */
export function movementAllowsCrossTurnAction(ctx: EngineContext, state0: State, action: Action): boolean {
  const state = afterDeferredDisembark(ctx, state0);
  const claimed = Math.trunc(Number((action as Dict).player ?? -1));
  if (claimed > 0 && movementPendingWindowDecider(ctx, state) === claimed) return true;
  const l = ml(state);
  const t = gdStr((action as Dict).type ?? '');
  if (claimed > 0 && claimed === Math.trunc(Number(l._rapid_ingress_player ?? 0)) && (!!l._awaiting_rapid_ingress || gdStr(l._rapid_ingress_unit_id ?? '') !== '') && RI_CROSS_TURN_ACTIONS.includes(t)) return true;
  const uid = gdStr((action as Dict).actor_unit_id ?? '');
  const md = ((l.active_moves ?? {}) as Dict)[uid] as Dict | undefined;
  const owner = Math.trunc(Number((state.units?.[uid] as Dict | undefined)?.owner ?? 0));
  return claimed > 0 && Math.trunc(Number(l._reactive_move_owner ?? 0)) === claimed && REACTIVE_MOVE_ACTIONS.includes(t) && !!md?.is_reactive_move && !md?.completed && owner === claimed;
}

/**
 * The Movement phase handler: the window framework around the phase, with the
 * call_deferred work (objective recompute, tactical-disembark move set-up)
 * run at the end of the frame (endOfFrame) or, at the latest, before the next
 * action, and the action Godot completed the phase with but never recorded
 * (replay).
 */
export const movementPhase: PhaseHandler & {
  availableActions(ctx: EngineContext, state: State): Dict[];
  pendingStratagemWindowDecider: typeof movementPendingWindowDecider;
  allowsCrossTurnAction: typeof movementAllowsCrossTurnAction;
} = {
  ...windowed,
  pendingStratagemWindowDecider: movementPendingWindowDecider,
  allowsCrossTurnAction: movementAllowsCrossTurnAction,
  /** MovementPhase.get_available_actions (the duck-typed PhaseHandler field the AI driver reads). */
  availableActions: (ctx: EngineContext, state: State): Dict[] => movementAvailableActions(ctx, afterDeferredDisembark(ctx, state)),
  validate: (ctx: EngineContext, state: State, action: Action): Validation => windowed.validate(ctx, afterDeferredDisembark(ctx, state), action),
  process(ctx: EngineContext, state: State, action: Action, tx: Tx): ProcessResult {
    flushDeferred(ctx, state, tx);
    return windowed.process(ctx, state, action, tx);
  },
  endOfFrame: flushDeferred,
  unrecordedCompletion(_ctx: EngineContext, state: State, step: { phase: number; changes: readonly Change[] }): Action | null {
    const recorded = step.changes;
    const l = ml(state);
    if (l._awaiting_rapid_ingress) return { type: 'DECLINE_RAPID_INGRESS', player: Number(l._rapid_ingress_player) };
    let ri = gdStr(l._rapid_ingress_unit_id ?? '');
    if (ri === '') ri = restoreRapidIngressMembers(state, recorded);
    if (ri !== '' && recorded.some((c) => c.path === `units.${ri}.status` && Number((c as Dict).value) === UnitStatus.DEPLOYED)) {
      // AIPlayer._execute_rapid_ingress_sequence step 2: the set-up the AI chose (its positions are Godot's writes).
      const { positions, rotations } = recordedPlacement(state, ri, recorded);
      const placed = positions.some((p) => p !== null);
      return { type: 'PLACE_RAPID_INGRESS_REINFORCEMENT', player: Number(ml(state)._rapid_ingress_player), unit_id: ri, model_positions: placed ? positions : [], ...(rotations !== null ? { model_rotations: rotations } : {}) };
    }
    return { type: 'END_MOVEMENT', player: currentPlayer(state) };
  },
};


/**
 * Segment replay only: the MovementPhase members USE_RAPID_INGRESS set
 * (_rapid_ingress_unit_id, _rapid_ingress_player; _awaiting_rapid_ingress
 * cleared), rebuilt from Godot's state when the phase's own stretch could not
 * be replayed to rebuild them (SegmentReport.leavingLocal 'unavailable'). The
 * evidence is all Godot's: a stratagem usage of this battle round is
 * rapid_ingress_11e on a unit still in reserves, and the next step's recorded
 * writes set that unit DEPLOYED. Returns the unit id, '' when there is none.
 * (phase_state is not in the hashed views: the write only gives the inferred
 * placement the members its validation reads.)
 */
function restoreRapidIngressMembers(state: State, recorded: readonly Change[]): string {
  const deployed = new Set<string>();
  for (const c of recorded) {
    const mm = /^units\.([^.]+)\.status$/.exec(String(c.path ?? ''));
    if (mm !== null && c.op === 'set' && Number((c as Dict).value) === UnitStatus.DEPLOYED && Number(state.units?.[mm[1]]?.status) === UnitStatus.IN_RESERVES) deployed.add(mm[1]);
  }
  if (deployed.size === 0) return '';
  const history = ((state as Dict).stratagem_manager?.usage_history ?? {}) as Dict;
  // StratagemManager usage records carry "turn": the battle round.
  const turn = Number(state.meta?.battle_round ?? 0);
  for (const p of Object.keys(history)) {
    const recs = (history[p] ?? []) as Dict[];
    for (let i = recs.length - 1; i >= 0; i--) {
      const r = recs[i];
      if (!/rapid_ingress/.test(gdStr(r.stratagem_id ?? '')) || Number(r.phase) !== Phase.MOVEMENT || Number(r.turn ?? turn) !== turn) continue;
      const uid = gdStr(r.target_unit_id ?? '');
      if (!deployed.has(uid)) continue;
      const ps = (state.phase_state ??= {}) as Dict;
      ps.movement = { ...movementDefaults(), ...(ps.movement ?? {}), _rapid_ingress_unit_id: uid, _rapid_ingress_player: Number(r.player ?? p), _awaiting_rapid_ingress: false, _rapid_ingress_eligible_units: [] };
      return uid;
    }
  }
  return '';
}

/**
 * The model positions / rotations Godot wrote for the arriving unit: whole
 * Vector2 sets (units.<id>.models.N.position) or per-coordinate ones
 * (...position.x / ...position.y). Unplaced models stay null; rotations null
 * when none was written.
 */
function recordedPlacement(state: State, unitId: string, recorded: readonly Change[]): { positions: Array<Dict | null>; rotations: unknown[] | null } {
  const n = ((state.units?.[unitId]?.models ?? []) as unknown[]).length;
  const positions: Array<Dict | null> = new Array(n).fill(null);
  const rotations: unknown[] = new Array(n).fill(null);
  let rotated = false;
  for (const c of recorded) {
    const mm = /^units\.([^.]+)\.models\.(\d+)\.(position|rotation)(?:\.([xy]))?$/.exec(String(c.path ?? ''));
    if (mm === null || mm[1] !== unitId || c.op !== 'set') continue;
    const i = Number(mm[2]);
    const v = (c as Dict).value;
    if (mm[3] === 'rotation') {
      if (mm[4] === undefined) { rotations[i] = v; rotated = true; }
      continue;
    }
    if (mm[4] === undefined) positions[i] = v === null ? null : { ...(v as Dict) };
    else positions[i] = { ...(positions[i] ?? { x: 0, y: 0 }), [mm[4]]: v };
  }
  return { positions, rotations: rotated ? rotations : null };
}

export { computeEngagementSnapshot as _computeEngagementSnapshot };
export { movementAvailableActions };
// AI3-PATH-ENEMY (AI planner): the phase's own Normal / Advance path test, so the AI plans paths the stage accepts.
export { enemyPathCrossTester, o6MovesThroughModels, pathCrossesEnemyBases, unitHasFly } from './geometry.ts';
// AI3-FALLBACK-GATES (AI fall-back planner): the phase's MONSTER / VEHICLE path test, so a fall back the stage refuses is not planned.
export { pathCrossesMonsterVehicleBases } from './geometry.ts';
export { activeMoves } from './local.ts';
