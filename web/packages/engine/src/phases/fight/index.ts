// The Fight phase (checklist 2.15): FightPhase.gd at edition 11 as a
// PhaseHandler, wrapped with the stratagem-window framework (BasePhase).
//
//   flow.ts      entry, selection (FightSequencer), Pile In step, attacks,
//                activation end, Consolidate step, END_FIGHT, end-of-phase
//                triggers, Counter-Offensive, Epic Challenge, Sweeping Advance,
//                Acrobatic Escape
//   staged.ts    staged / interactive melee, APPLY_MELEE_SAVES (ALLOCATE_SAVES),
//                Command Re-roll, BATCH_FIGHT_ACTIONS
//   kill.ts      kill scan (after the action's hash point), Fight On Death sites
//   validate.ts  the validators
//   helpers.ts   19.03 folding, move keys, engagement, flag stamps
//   runtime.ts   the FightPhase members (phase_state.fight) per entry point
//   actions.ts   get_available_actions
//
// Codex parts are ctx.codex hook sites (Ork Fight On Death / Wurrband,
// Custodes step windows and fight-move caps, SM / SW fought windows). Fight On
// Death and the embark / strategic_reserves follow-ups run Z1's bodies
// (codex/orks/phases/fight.ts); the Space Marines WIND-SWIFT EVASION move
// (ORK11E_REACTIVE_MOVE_* actions, sm11e_fight_move follow-up) calls the
// fight_move_* hooks with FightPhase as `phase` (codex-sites.ts) and stops with
// UnportedRuleError while no module registers them.

import { godotDefect } from '../../engine/defects.ts';
import type { Change } from '../../core/diff.ts';
import type { Action, EngineContext, PhaseHandler, ProcessResult, State, Validation } from '../../core/registry.ts';
import type { Tx } from '../../core/tx.ts';
import { withStratagemWindows } from '../../engine/windows/handler.ts';
import { getPendingStratagemWindowDecider, windowCtx } from '../../engine/windows/state.ts';
import type { WindowCtx, WindowPhaseSpec } from '../../engine/windows/state.ts';
import { windowEventsFlush } from '../../engine/windows/events.ts';
import { executeGenericWindowFollowup } from '../../engine/windows/followups.ts';
import { WINDOW_ACTION_TYPES, windowError } from '../../engine/windows/queue.ts';
import { executeFightFollowup, fightMoveAction, fightMoveGate } from './codex-sites.ts';
import { onPhaseEnd as uamPhaseEnd } from '../../abilities/unit.ts';
import { onPhaseEnd as stratPhaseEnd } from '../../stratagems/effects.ts';
import { useStratagem } from '../../stratagems/use.ts';
import { applyObjectiveCheck } from '../../missions/hooks.ts';
import { FIGHT_DEFAULT } from '../state.generated.ts';
import { baseEnter, baseExit, baseValidate } from '../base.ts';
import { unported } from '../unported.ts';
import { FightRt, FIGHT, SECTION, STEP_ACTIVE, flagsOf, get, isEmpty } from './runtime.ts';
import type { Dict } from './runtime.ts';
import * as F from './flow.ts';
import * as S from './staged.ts';
import * as V from './validate.ts';
import { clearEngagementFlags, clearFightEligibilityStamps } from './helpers.ts';
import { checkKillDiffs, fodIntercept, fodRemoveAll, resolveDeadlyDemiseIfApplicable } from './kill.ts';
import { fightAvailableActions } from './actions.ts';
import { fightAfkPlayer, fightSeatGate, fightTimeoutAction } from './preview.ts';

export const FIGHT_ACTIONS: readonly string[] = [
  'SELECT_FIGHTER', 'CANCEL_FIGHTER_SELECTION', 'SELECT_MELEE_WEAPON', 'PILE_IN', 'ASSIGN_ATTACKS', 'CONFIRM_AND_RESOLVE_ATTACKS', 'ROLL_DICE', 'CONSOLIDATE',
  'SKIP_UNIT', 'HEROIC_INTERVENTION', 'USE_EPIC_CHALLENGE', 'DECLINE_EPIC_CHALLENGE', 'USE_COUNTER_OFFENSIVE', 'DECLINE_COUNTER_OFFENSIVE', 'END_FIGHT',
  'END_CONSOLIDATION', 'END_PILE_IN', 'CUS11E_SELECT_PILE_IN_UNIT', 'CUS11E_SELECT_CONSOLIDATION_UNIT', 'SWEEPING_ADVANCE', 'DECLINE_SWEEPING_ADVANCE',
  'ACROBATIC_ESCAPE', 'DECLINE_ACROBATIC_ESCAPE', 'BATCH_FIGHT_ACTIONS', 'APPLY_MELEE_SAVES', 'ALLOCATE_SAVES', 'CONTINUE_TO_WOUNDS', 'CONTINUE_TO_SAVES',
  'USE_FIGHT_REROLL', 'USE_STRATAGEM', 'END_CHARGE',
  // Codex: Space Marines (11e) WIND-SWIFT EVASION move (SMCodexAMovement.fight_move_action)
  'ORK11E_REACTIVE_MOVE_STAGE', 'ORK11E_REACTIVE_MOVE_AUTO', 'ORK11E_REACTIVE_MOVE_RESET', 'ORK11E_REACTIVE_MOVE_CONFIRM', 'ORK11E_REACTIVE_MOVE_SKIP',
];

/** The action's changes, kept for the kill scan that runs after its hash point (FightPhase.execute_action). */
const pendingKillScan = new WeakMap<Tx, Change[]>();

// ── window spec (BasePhase virtuals + resume methods) ──────────────────

function rtOf(w: WindowCtx): FightRt {
  return new FightRt(w.ctx, w.state, w.tx, SPEC);
}

function resumed(w: WindowCtx, f: (rt: FightRt) => ProcessResult): ProcessResult {
  const rt = rtOf(w);
  const r = f(rt);
  rt.flush();
  return r;
}

export const SPEC: WindowPhaseSpec = {
  phaseType: FIGHT,
  attackingUnitId: (w: WindowCtx) => String(w.state.phase_state?.[SECTION]?.active_fighter_id ?? ''),
  resolvesDeadlyDemise: true,
  // FightPhase._resolve_deadly_demise_if_applicable (after a held unit_destroyed window closed).
  resolveDeadlyDemise: (w: WindowCtx, unitId: string) => {
    const rt = rtOf(w);
    resolveDeadlyDemiseIfApplicable(rt, unitId);
    rt.flush();
  },
  /** FightPhase._execute_window_followup: embark / sm11e_fight_move / strategic_reserves, else BasePhase's. */
  executeFollowup: (w: WindowCtx, player: number, windowId: string, followup: Dict, ctx: Dict) => {
    const rt = rtOf(w);
    const own = executeFightFollowup(rt, w, player, windowId, followup);
    rt.flush();
    if (own !== null) return own;
    // BasePhase._execute_window_followup: the generic follow-ups apply their own diffs.
    if (executeGenericWindowFollowup(w, player, windowId, followup, ctx).handled) return false;
    windowError(w, `unsupported followup '${String(get(followup, 'type', '?'))}' from window ${windowId} (P${player}) in phase ${FIGHT} — no executor; effect skipped`);
    return false;
  },
  resume: {
    _ork11e_resume_after_fight_start: (w) => resumed(w, (rt) => F.ork11eResumeAfterFightStart(rt)),
    _resume_after_fight_phase_start_window: (w) => resumed(w, (rt) => F.resumeAfterFightPhaseStartWindow(rt)),
    _resume_after_selected_to_fight_window: (w, ctx) => resumed(w, (rt) => F.resumeAfterSelectedToFightWindow(rt, ctx)),
    _resume_after_enemy_targets_fight_window: (w) => resumed(w, (rt) => S.resumeAfterEnemyTargetsFightWindow(rt, validateFightAction, processFightAction)),
    _cus11e_resume_after_enemy_has_fought: (w, ctx) => resumed(w, (rt) => F.resumeAfterEnemyHasFought(rt, ctx)),
    _resume_after_fight_phase_end_window: (w) => resumed(w, (rt) => F.resumeAfterFightPhaseEndWindow(rt)),
    _cus11e_resume_after_step_unit_window: (w, ctx) => resumed(w, (rt) => cusStepUnitReady(rt, String(get(ctx, 'step_kind', 'pile_in')), String(get(ctx, 'unit_id', '')))),
  },
};

// ── validate / process ─────────────────────────────────────────────────

/** FightPhase.validate_action */
export function validateFightAction(rt: FightRt, action: Dict): Validation {
  const t = String(get(action, 'type', ''));
  // Codex: Space Marines (11e) WIND-SWIFT EVASION move: its own actions, and nothing else while it is in progress.
  const smGate = fightMoveGate(rt, action);
  if (!isEmpty(smGate)) return smGate as unknown as Validation;
  switch (t) {
    case 'SELECT_FIGHTER': return V.validateSelectFighter(rt, action);
    case 'CANCEL_FIGHTER_SELECTION': return V.validateCancelFighterSelection(rt, action);
    case 'SELECT_MELEE_WEAPON': return V.validateSelectMeleeWeapon(rt, action);
    case 'PILE_IN': return V.validatePileIn(rt, action);
    case 'ASSIGN_ATTACKS': return V.validateAssignAttacks(rt, action);
    case 'CONFIRM_AND_RESOLVE_ATTACKS': return V.validateConfirm(rt);
    case 'ROLL_DICE': return V.validateRollDice(rt);
    case 'CONSOLIDATE': return V.validateConsolidate(rt, action);
    case 'SKIP_UNIT': return V.validateSkipUnit(rt, action);
    case 'HEROIC_INTERVENTION': return { valid: false, errors: ['Heroic Intervention is now handled during the Charge phase (use USE_HEROIC_INTERVENTION during Charge phase)'] };
    case 'USE_EPIC_CHALLENGE': return V.validateUseEpicChallenge(rt, action);
    case 'DECLINE_EPIC_CHALLENGE': return { valid: true };
    case 'USE_COUNTER_OFFENSIVE': return V.validateUseCounterOffensive(rt, action);
    case 'DECLINE_COUNTER_OFFENSIVE': return { valid: true };
    case 'END_FIGHT': return V.validateEndFight(rt, action);
    case 'END_CONSOLIDATION': return V.validateEndConsolidation(rt, action);
    case 'END_PILE_IN': return V.validateEndPileIn(rt, action);
    case 'CUS11E_SELECT_PILE_IN_UNIT':
    case 'CUS11E_SELECT_CONSOLIDATION_UNIT': return V.validateCusStepUnit(rt, action);
    case 'SWEEPING_ADVANCE': return V.validateSweepingAdvance(rt, action);
    case 'DECLINE_SWEEPING_ADVANCE': return { valid: true };
    case 'ACROBATIC_ESCAPE': return V.validateAcrobaticEscape(rt, action);
    case 'DECLINE_ACROBATIC_ESCAPE': return { valid: true };
    case 'BATCH_FIGHT_ACTIONS': return V.validateBatch(rt, action, validateFightAction);
    case 'APPLY_MELEE_SAVES':
    case 'ALLOCATE_SAVES': return V.validateApplyMeleeSaves(rt);
    case 'CONTINUE_TO_WOUNDS':
    case 'CONTINUE_TO_SAVES':
    case 'USE_FIGHT_REROLL': return V.validateStagedContinue(rt, action);
    case 'USE_STRATAGEM': return V.validateUseStratagem(rt, action);
    case 'END_CHARGE': return { valid: true };
    default: return { valid: false, errors: ['Unknown action type: ' + t] };
  }
}

/** FightPhase.process_action: _process_fight_action, then the Fight On Death intercept on its changes. */
export function processFightAction(rt: FightRt, action: Dict): F.Result {
  const r = processFightActionInner(rt, action);
  if (r.success && Array.isArray(r.changes)) fodIntercept(rt, r.changes as Change[]);
  return r;
}

function processFightActionInner(rt: FightRt, action: Dict): F.Result {
  const t = String(get(action, 'type', ''));
  // Codex: Space Marines (11e) WIND-SWIFT EVASION move: the reactive-move panel's actions.
  if (t.startsWith('ORK11E_REACTIVE_MOVE_')) return fightMoveAction(rt, action) as F.Result;
  switch (t) {
    case 'SELECT_FIGHTER': return F.processSelectFighter(rt, action);
    case 'CANCEL_FIGHTER_SELECTION': return F.processCancelFighterSelection(rt, action);
    case 'SELECT_MELEE_WEAPON': return F.processSelectMeleeWeapon(rt, action);
    case 'PILE_IN': return F.processPileIn(rt, action);
    case 'ASSIGN_ATTACKS': return F.processAssignAttacks(rt, action);
    case 'CONFIRM_AND_RESOLVE_ATTACKS': return F.processConfirmAndResolveAttacks(rt);
    case 'ROLL_DICE': return F.processRollDice(rt, action);
    case 'CONSOLIDATE': return F.processConsolidate(rt, action);
    case 'SKIP_UNIT': return F.processSkipUnit(rt, action);
    case 'HEROIC_INTERVENTION': return F.createResult(false, [], 'Heroic Intervention is handled during the Charge phase (after an enemy unit ends a Charge move)');
    case 'USE_EPIC_CHALLENGE': return F.processUseEpicChallenge(rt, action);
    case 'DECLINE_EPIC_CHALLENGE': return F.processDeclineEpicChallenge(rt, action);
    case 'USE_COUNTER_OFFENSIVE': return F.processUseCounterOffensive(rt, action);
    case 'DECLINE_COUNTER_OFFENSIVE': return F.processDeclineCounterOffensive(rt, action);
    case 'END_FIGHT': return F.processEndFight(rt, action);
    case 'END_CONSOLIDATION': return F.processEndConsolidation(rt);
    case 'END_PILE_IN': return F.processEndPileIn(rt);
    case 'CUS11E_SELECT_PILE_IN_UNIT':
    case 'CUS11E_SELECT_CONSOLIDATION_UNIT': return cusProcessStepUnit(rt, action);
    case 'SWEEPING_ADVANCE': return F.processSweepingAdvance(rt, action);
    case 'DECLINE_SWEEPING_ADVANCE': return F.processDeclineSweepingAdvance(rt, action);
    case 'ACROBATIC_ESCAPE': return F.processAcrobaticEscape(rt, action);
    case 'DECLINE_ACROBATIC_ESCAPE': return F.processDeclineAcrobaticEscape(rt, action);
    case 'BATCH_FIGHT_ACTIONS': return S.processBatchFightActions(rt, action, validateFightAction, processFightAction);
    case 'APPLY_MELEE_SAVES':
    case 'ALLOCATE_SAVES': return S.processApplyMeleeSaves(rt, action);
    case 'CONTINUE_TO_WOUNDS': return S.stagedContinueToWounds(rt);
    case 'CONTINUE_TO_SAVES': return S.stagedContinueToSaves(rt);
    case 'USE_FIGHT_REROLL': return S.processUseFightReroll(rt, action);
    case 'USE_STRATAGEM': return processUseStratagem(rt, action);
    case 'END_CHARGE': return F.createResult(true, []);
    default: return F.createResult(false, [], 'Unknown action type: ' + t);
  }
}

/**
 * USE_STRATAGEM (fight-phase active stratagems; for the submitting player, SOAK-2). Two Godot paths reach the use:
 * - the AI's USE_STRATAGEM through FightPhase._process_use_stratagem (FightPhase.gd:6329), which calls
 *   StratagemManager.use_stratagem(player, id, target) WITHOUT the action's context (GODOT DEFECT Y6-12: an AI
 *   choice such as FIGHT PROPPA's chosen_ability is dropped);
 * - a human's Stratagem-panel use (Main._on_stratagem_panel_use_requested and its prompts, e.g. _prompt_fight_proppa /
 *   _prompt_push_it_stratagem), which calls use_stratagem(player, id, target, context) itself, outside the phase.
 * The web's panel sends that use as this action, so the context is forwarded for a human seat and dropped for an AI
 * seat, as in Godot. (No recorded Godot USE_STRATAGEM carries a context: 453 actions over 216 bundles.)
 */
function processUseStratagem(rt: FightRt, action: Dict): F.Result {
  const sid = String(get(action, 'stratagem_id', ''));
  const player = Math.trunc(Number(get(action, 'player', rt.currentPlayer())));
  const raw = get(action, 'context', null);
  // GODOT DEFECT Y6-12 fixed: the context is forwarded for every seat, an AI's choice included
  const seatKeeps = !rt.ctx.seats.isAi(player) || !godotDefect(rt.ctx, 'Y6-12'); // GODOT DEFECT Y6-12 fixed
  const context = seatKeeps && raw !== null && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Dict) : {};
  const r = useStratagem(rt.ctx, rt.state, rt.tx, player, sid, String(get(action, 'target_unit_id', '')), context);
  if (!r.success) return F.createResult(false, [], String(get(r, 'error', 'Stratagem use failed')));
  rt.debug(() => `FightPhase: Stratagem ${String(get(r, 'stratagem_name', sid))} used (target=${String(get(action, 'target_unit_id', ''))})`);
  return F.createResult(true, (r.diffs ?? []) as Change[], '', { log_text: `Used ${String(get(r, 'stratagem_name', sid))}` });
}

// ── Custodes step windows (CustodesCodex11e: unit_selected_to_pile_in / _consolidate) ──

function cusProcessStepUnit(rt: FightRt, action: Dict): F.Result {
  const uid = String(get(action, 'unit_id', ''));
  const pile = String(get(action, 'type', '')) === 'CUS11E_SELECT_PILE_IN_UNIT';
  const windowId = pile ? 'unit_selected_to_pile_in' : 'unit_selected_to_consolidate';
  const owner = Math.trunc(Number(get(rt.unit(uid), 'owner', 0)));
  const kind = pile ? 'pile_in' : 'consolidate';
  const ctx = { phase: 'fight', unit_id: uid, step_kind: kind };
  const key = `${kind}:${uid}`;
  if (rt.L._cus11e_step_asked[key]) return cusStepUnitReady(rt, kind, uid);
  rt.L._cus11e_step_asked[key] = true;
  rt.flush();
  const paused = openStratagemWindowWith(rt, owner, windowId, ctx, '_cus11e_resume_after_step_unit_window');
  if (paused.opened) return F.createResult(true, paused.diffs);
  const res = cusStepUnitReady(rt, kind, uid);
  if (paused.diffs.length > 0) res.changes = paused.diffs;
  return res;
}

import { consumeWindowDiffs, openStratagemWindow } from '../../engine/windows/queue.ts';
import { owned } from '../../core/diff.ts';
import { cloneForState } from '../../core/structured-clone.ts';
function openStratagemWindowWith(rt: FightRt, player: number, windowId: string, ctx: Dict, resume: string): { opened: boolean; diffs: Change[] } {
  const opened = openStratagemWindow(rt.w, player, windowId, ctx, resume);
  rt.reload();
  return { opened, diffs: consumeWindowDiffs(rt.w) };
}

/** _cus11e_step_unit_ready */
function cusStepUnitReady(rt: FightRt, kind: string, uid: string): F.Result {
  const inches = kind === 'pile_in' ? Math.max(3.0, Number(rt.ctx.codex.sum('pile_in_inches', rt.env, uid))) : 3.0;
  rt.log(() => `${uid} is ready to ${kind === 'pile_in' ? 'pile in' : 'consolidate'} (up to ${inches.toFixed(0)}")`);
  rt.tx.emit({ type: 'decision_required', kind: 'codex_reactive_move', player: Math.trunc(Number(get(rt.unit(uid), 'owner', 0))), data: { kind, unit_id: uid, max_inches: inches } });
  return F.createResult(true, [], '', { cus11e_step_unit_ready: { kind, unit_id: uid, max_inches: inches } });
}

// ── entry / exit ───────────────────────────────────────────────────────

/** FightPhase._on_phase_exit */
function onPhaseExit(rt: FightRt): void {
  rt.log('Exiting Fight Phase');
  const fod = fodRemoveAll(rt, 'the end of the Fight phase');
  if (fod.length > 0) {
    rt.apply(fod);
    checkKillDiffs(rt, fod);
  }
  if (rt.ctx.codex.has('on_phase_end')) rt.apply(rt.ctx.codex.each('on_phase_end', rt.env, 'fight'));
  rt.apply(clearTryDatFlags(rt, 'melee'));
  rt.apply(clearEngagementFlags(rt));
  rt.apply(clearFightEligibilityStamps(rt));
  uamPhaseEnd(rt.ctx, rt.state, rt.tx, FIGHT);
  stratPhaseEnd(rt.ctx, rt.state, rt.tx, FIGHT);
  // P3-103: MissionManager.check_all_objectives at the end of the Fight phase.
  applyObjectiveCheck(rt.ctx, rt.state, rt.tx, 'phase_exit');
}

/** FactionAbilityManager.clear_try_dat_flags(scope) */
function clearTryDatFlags(rt: FightRt, scope: string): Change[] {
  const out: Change[] = [];
  const units = rt.units();
  for (const uid of Object.keys(units)) {
    const f = flagsOf(units[uid]);
    if (!f.try_dat_rolled_this_phase) continue;
    for (const k of ['try_dat_rolled_this_phase', `effect_try_dat_sustained_${scope}`, `effect_try_dat_lethal_${scope}`, 'effect_try_dat_ap2']) {
      if (Object.prototype.hasOwnProperty.call(f, k)) out.push({ op: 'remove', path: `units.${uid}.flags.${k}` });
    }
  }
  return out;
}

/**
 * Replay (Godot oracle gap, GODOT DEFECT Y6-4): the action that completes FIGHT is never recorded.
 * During the Consolidate step (12.07) the last unit's AI CONSOLIDATE completes the phase: the
 * phase step then carries its model moves, and the action is rebuilt from them (movement keys as
 * the AI sends them: model index, "<attached unit>:<index>" for a leader). Otherwise — and when the
 * moves cannot be tied to one unit — the AI ended the step with END_FIGHT (END_CONSOLIDATION is the
 * same step end while consolidating).
 */
export function fightUnrecordedCompletion(_ctx: EngineContext, state: State, step: { phase: number; changes: readonly Change[] }): Action | null {
  const L = (state.phase_state?.[SECTION] ?? {}) as Dict;
  if (Number(L.consolidation_step_11e ?? 0) !== STEP_ACTIVE) return { type: 'END_FIGHT' };
  const moved: { [uid: string]: { [idx: string]: { x?: number; y?: number } } } = {};
  for (const c of step.changes) {
    const m = /^units\.([^.]+)\.models\.(\d+)\.position(?:\.(x|y))?$/.exec(String(c.path));
    // a null position is a unit leaving the battlefield (e.g. into strategic reserves), not a consolidation move
    if (m === null || c.op !== 'set' || c.value === null || c.value === undefined) continue;
    const at = ((moved[m[1]] ??= {})[m[2]] ??= {});
    if (m[3] === undefined) {
      const v = (c.value ?? {}) as Dict;
      at.x = Number(v.x);
      at.y = Number(v.y);
    } else at[m[3] as 'x' | 'y'] = Number(c.value);
  }
  const ids = Object.keys(moved);
  if (ids.length === 0) return { type: 'END_FIGHT' };
  const units = (state.units ?? {}) as Dict;
  const headOf = (uid: string): string => String(get(units[uid] ?? {}, 'attached_to', '') || uid);
  const head = headOf(ids[0]);
  if (!ids.every((u) => headOf(u) === head)) return { type: 'END_FIGHT' };
  const movements: Dict = {};
  for (const uid of ids) {
    for (const [idx, p] of Object.entries(moved[uid])) {
      const cur = (get(((units[uid] as Dict)?.models ?? [])[Number(idx)] ?? {}, 'position', {}) ?? {}) as Dict;
      movements[uid === head ? idx : `${uid}:${idx}`] = { x: p.x ?? Number(cur.x), y: p.y ?? Number(cur.y) };
    }
  }
  const action: Action = { type: 'CONSOLIDATE', unit_id: head, movements, player: Number(get(units[head] ?? {}, 'owner', 0)) };
  // An Objective Consolidation (12.08) carries the AI's chosen objective; it only steers validation and
  // the log line, so the first choice (none, then each objective on the board) the moves satisfy is taken.
  const view = new FightRt(_ctx, state, null as unknown as Tx, SPEC);
  view.dead = true;
  if (validateFightAction(view, action).valid) return action;
  for (const o of (((state.board ?? {}) as Dict).objectives ?? []) as Dict[]) {
    const withObj = { ...action, chosen_objective: String(get(o, 'id', '')) };
    if (validateFightAction(view, withObj).valid) return withObj;
  }
  return action;
}

const inner: PhaseHandler = {
  phase: FIGHT,
  actionTypes: new Set(FIGHT_ACTIONS),
  enter(ctx: EngineContext, state: State, tx: Tx) {
    tx.apply('phase_enter', [{ op: 'set', path: `phase_state.${SECTION}`, value: owned(cloneForState(FIGHT_DEFAULT)) }]);
    baseEnter(ctx, state, tx, FIGHT);
    const rt = new FightRt(ctx, state, tx, SPEC);
    F.onPhaseEnter(rt);
    rt.flush();
  },
  exit(ctx: EngineContext, state: State, tx: Tx) {
    const rt = new FightRt(ctx, state, tx, SPEC);
    onPhaseExit(rt);
    rt.flush();
    baseExit(ctx, state, tx, FIGHT);
    if (state.phase_state && Object.prototype.hasOwnProperty.call(state.phase_state, SECTION)) tx.apply('phase_exit', [{ op: 'remove', path: `phase_state.${SECTION}` }]);
  },
  validate(ctx: EngineContext, state: State, action: Action): Validation {
    const b = baseValidate(action);
    if (b !== null) return b;
    // Validation never writes: a throwaway working copy (Godot's _validate_select_fighter advances the
    // sequencer in place; processSelectFighter repeats that step).
    // GODOT DEFECT Y6-6: FightPhase.validate_action accepts out-of-order and other-seat actions (only the client's
    // modal dialogs / attack panel stop them; fightSeatGate). Fixed: the seat / order gate is a rule (12.04, 15.12).
    if (!godotDefect(ctx, 'Y6-6')) { // GODOT DEFECT Y6-6 fixed
      const why = fightSeatGate(ctx, state, action as Dict);
      if (why !== null) return { valid: false, errors: [why] };
    }
    const rt = new FightRt(ctx, state, null as unknown as Tx, SPEC);
    rt.dead = true;
    return validateFightAction(rt, action as Dict);
  },
  process(ctx: EngineContext, state: State, action: Action, tx: Tx): ProcessResult {
    const rt = new FightRt(ctx, state, tx, SPEC);
    const r = processFightAction(rt, action as Dict);
    rt.flush();
    if (r.success) pendingKillScan.set(tx, [...((r.changes ?? []) as Change[])]);
    return r;
  },
  /**
   * FightPhase.execute_action's tail, after super.execute_action returned (so
   * after action_taken, the bundle's hash point): the kill scan on the
   * action's changes, then the event windows it raised (outermost action).
   * GODOT DEFECT Y6-3: kill credits, secondary kill reports and Deadly Demise land after the
   * action was recorded, so a replay sees them in the NEXT step's hash.
   */
  afterAction(ctx: EngineContext, state: State, _action: Action, tx: Tx): void {
    const changes = pendingKillScan.get(tx);
    pendingKillScan.delete(tx);
    if (changes === undefined) return;
    const rt = new FightRt(ctx, state, tx, SPEC);
    if (Number(state.meta?.phase) !== FIGHT) rt.dead = true;
    checkKillDiffs(rt, changes);
    if (!rt.dead) {
      rt.flush();
      const w = windowCtx(ctx, state, tx, SPEC);
      if (w.run.evDepth === 0) windowEventsFlush(w, { success: true, changes: [] });
    }
  },
  shouldComplete: () => false,
  unrecordedCompletion: fightUnrecordedCompletion,
};

/**
 * The Fight phase handler (FightPhase + BasePhase windows); the kill-scan tail runs outside the window
 * wrapper. `availableActions` is FightPhase.get_available_actions (the AI driver's duck-type);
 * `afkPlayer` / `timeoutAction` are the turn timer's (NetworkManager).
 */
const windowed = withStratagemWindows(inner, SPEC);

/**
 * FightPhase.get_pending_stratagem_window_decider (FightPhase.gd:69): BasePhase's (the pending window's owner), else
 * the player of a WIND-SWIFT EVASION move in progress (sm11e_fight_move): the seat the game waits on. The same
 * duck-typed hooks as the Shooting phase's; without them the room waited on the other player and nobody could go on.
 */
export function fightPendingWindowDecider(_ctx: EngineContext, state: State): number {
  const decider = getPendingStratagemWindowDecider(state);
  if (decider > 0) return decider;
  const move = (state.phase_state?.[SECTION] as Dict | undefined)?.sm11e_fight_move as Dict | undefined;
  return Math.trunc(Number(move?.player ?? 0)) || 0;
}

/** BasePhase.allows_cross_turn_action (:498) with the Fight phase's decider: that player may send its moves out of turn. */
export function fightAllowsCrossTurnAction(ctx: EngineContext, state: State, action: Action): boolean {
  const claimed = Math.trunc(Number((action as { player?: unknown }).player ?? -1));
  return claimed > 0 && fightPendingWindowDecider(ctx, state) === claimed;
}

export const fightPhase: PhaseHandler & {
  availableActions: typeof fightAvailableActionsFor; afkPlayer: typeof fightAfkPlayer; timeoutAction: typeof fightTimeoutAction;
  pendingStratagemWindowDecider: typeof fightPendingWindowDecider; allowsCrossTurnAction: typeof fightAllowsCrossTurnAction;
} = {
  ...windowed,
  pendingStratagemWindowDecider: fightPendingWindowDecider,
  allowsCrossTurnAction: fightAllowsCrossTurnAction,
  /**
   * FightPhase.execute_action runs its kill scan on EVERY successful result (FightPhase.gd:377-381),
   * window answers included: a USE / DECLINE_WINDOW_STRATAGEM whose resumed attack destroys a unit gets
   * its Deadly Demise, kill credit and secondary reports like any fight action. The window wrapper
   * never calls inner.process for those, so the result's changes (BasePhase's window result: the USE's
   * diffs and the resumed flow's) are kept here for afterAction.
   */
  process(ctx: EngineContext, state: State, action: Action, tx: Tx): ProcessResult {
    const mark = tx.batches.length;
    const r = windowed.process(ctx, state, action, tx);
    if (r.success && WINDOW_ACTION_TYPES.includes(String(action.type ?? ''))) {
      pendingKillScan.set(tx, tx.batches.slice(mark).filter((b) => b.source === 'result').flatMap((b) => b.changes));
    }
    return r;
  },
  afterAction: inner.afterAction,
  availableActions: fightAvailableActionsFor,
  // @w40k/net TurnTimer duck-types (NetworkManager FIGHT branches): pure queries.
  afkPlayer: fightAfkPlayer,
  timeoutAction: fightTimeoutAction,
};

/** FightPhase.get_available_actions */
export function fightAvailableActionsFor(ctx: EngineContext, state: State): Dict[] {
  return fightAvailableActions(ctx, state, SPEC);
}

/**
 * FightPhase.get_available_actions exactly as Godot builds it: without the engine-only EPIC CHALLENGE /
 * COUNTER-OFFENSIVE offer answers (actions.ts FightAvailableOptions). The AI driver's view.
 */
export function fightGodotAvailableActions(ctx: EngineContext, state: State): Dict[] {
  return fightAvailableActions(ctx, state, SPEC, { offers: false });
}

export { FightRt, STEP_ACTIVE };
export { combatants, endFightStatus, unfoughtEligibleUnits, consolidationObjectiveLabel } from './flow.ts';
export * from './preview.ts';
