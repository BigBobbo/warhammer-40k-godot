// The action pipeline: validate -> process -> apply -> action_taken ->
// completion cascade, as one synchronous call that returns everything that
// happened (BasePhase.execute_action + PhaseManager/TurnManager listeners;
// web migration plan §2.3 rules 2, 5, 6).
//
// dispatch() MUTATES `state` in place (like Godot's GameState.state) and
// returns the applied batches, the reverse ops (undo) and the events. Copy the
// state first (cloneValue) for a non-destructive what-if.
//
// Differences from Godot, on purpose:
//   * No phase-local Node state: whatever a handler keeps between actions lives
//     in state.phase_state, written by diffs (plan rule 2.3.1).
//   * Failed actions are not rolled back, as in Godot: a handler that applied
//     mid-action batches and then failed leaves them applied (they are in the
//     result's batches/reverse, so a caller can undo them).
//   * The tutorial gate and the stratagem-window gate of BasePhase are phase
//     handler concerns (validate()).

import { enterPipeline, exitPipeline, trackState } from './epoch.ts';
import type { Change, DiffIssue, ReverseOp } from './diff.ts';
import { applyReverse, cloneValue } from './diff.ts';
import type { EngineEvent } from './events.ts';
import { addActionToPhaseLog } from './history.ts';
import { completePhase, enterPhase, runDeferredCompletions } from './phase-machine.ts';
import { activePlayer, gameEndHandled } from './queries.ts';
import type { Action, EngineContext, ProcessResult, State } from './registry.ts';
import { onActionTaken } from './turn-order.ts';
import { Tx } from './tx.ts';
import { withGameLogSink } from './game-log.ts';
import { unitNeedsLoadoutStamp } from '../data/loadout/view.ts';
import type { AppliedBatch, TxObserver } from './tx.ts';

export type DispatchFailure =
  /** No handler is registered for meta.phase. */
  | 'no_handler'
  /** The phase handler has not ported this action type. */
  | 'unported_action'
  /** validate() rejected it. */
  | 'invalid'
  /** process() returned success: false. */
  | 'failed';

export interface DispatchResult {
  success: boolean;
  failure?: DispatchFailure;
  error?: string;
  errors?: string[];
  /** meta.phase when the action was dispatched. */
  phase: number;
  /** The action as Godot records it (player filled in, _log_text attached). Only on success. */
  action?: Action;
  /** The phase handler's own result (dice, prompts, ...), minus `changes`. */
  result?: Omit<ProcessResult, 'changes'>;
  /** Every batch applied, in order, with its source. */
  batches: AppliedBatch[];
  /** All applied changes, flattened. */
  changes: Change[];
  /** Undo for everything this dispatch applied (see undo()). */
  reverse: ReverseOp[];
  events: EngineEvent[];
  /** Diffs Godot would have rejected with push_error. */
  issues: Array<DiffIssue & { source: string }>;
}

/** Read-only taps for tools (replayer, recorders). They must not modify state. */
export type DispatchObserver = TxObserver;

export interface DispatchOptions {
  observer?: DispatchObserver;
}

/**
 * The units a run may stamp a loadout into (RulesEngine._ensure_loadout_resolved: a query writes the unit's
 * _loadout_version / _loadout_checked and its models' loadouts in place, as Godot does, and Godot's hashes include
 * them). Read when a run starts; recordLoadoutStamps then records the ones stamped during the run as a batch.
 */
function unstampedUnits(state: State): string[] {
  const units = state.units;
  if (units === null || typeof units !== 'object') return [];
  const out: string[] = [];
  for (const id of Object.keys(units)) if (unitNeedsLoadoutStamp(units[id])) out.push(id);
  return out;
}

/** The loadout stamps made during the run (in place, by queries), recorded as one 'loadout_stamp' batch (not re-applied). */
function recordLoadoutStamps(tx: Tx, state: State, ids: readonly string[]): void {
  if (ids.length === 0) return;
  const changes: Change[] = [];
  for (const id of ids) {
    const u = state.units?.[id];
    if (u === undefined || u === null || unitNeedsLoadoutStamp(u)) continue;
    changes.push({ op: 'set', path: `units.${id}._loadout_version`, value: u._loadout_version });
    if (Object.prototype.hasOwnProperty.call(u, '_loadout_checked')) changes.push({ op: 'set', path: `units.${id}._loadout_checked`, value: cloneValue(u._loadout_checked) });
    changes.push({ op: 'set', path: `units.${id}.models`, value: cloneValue(u.models) });
  }
  tx.recordApplied('loadout_stamp', changes);
}

function finish(tx: Tx, base: Omit<DispatchResult, 'batches' | 'changes' | 'reverse' | 'events' | 'issues'>): DispatchResult {
  return { ...base, batches: tx.batches, changes: tx.allChanges(), reverse: tx.reverse, events: tx.events, issues: tx.issues };
}

/** Run one action through the current phase (BasePhase.execute_action and everything it triggers). */
export function dispatch(ctx: EngineContext, state: State, action: Action, opts: DispatchOptions = {}): DispatchResult {
  enterPipeline(state);
  try {
    return dispatchRun(ctx, state, action, opts);
  } finally {
    exitPipeline(state);
  }
}

function dispatchRun(ctx: EngineContext, state: State, action: Action, opts: DispatchOptions = {}): DispatchResult {
  trackState(state);
  const tx = new Tx(state, opts.observer);
  const unstamped = unstampedUnits(state);
  return withGameLogSink(tx, () => {
    const phase = Number(state.meta.phase);
    const type = String(action.type ?? '');
    const handler = ctx.registry.get(phase);
    if (handler === undefined) {
      return finish(tx, { success: false, failure: 'no_handler', phase, error: `no handler for phase ${phase}` });
    }
    if (!handler.actionTypes.has(type)) {
      return finish(tx, { success: false, failure: 'unported_action', phase, error: `action ${type} is not ported for phase ${phase}` });
    }
    const validation = handler.validate(ctx, state, action);
    if (!validation.valid) {
      const errors = validation.errors ?? [];
      return finish(tx, { success: false, failure: 'invalid', phase, error: errors.length > 0 ? errors.join(', ') : validation.reason ?? 'Action not allowed', errors });
    }

    const result = handler.process(ctx, state, action, tx);
    const { changes, ...rest } = result;
    if (!result.success) {
      return finish(tx, { success: false, failure: 'failed', phase, error: result.error, errors: result.errors, result: rest });
    }
    // A handler that emitted phase_completed inside process_action (END_DEPLOYMENT,
    // END_SCOUT_PHASE, ...) already ran the transition: Godot disconnected the
    // outgoing phase's action_taken on exit, so the action is applied but never
    // recorded (no phase_log entry, no TurnManager, no bundle hash point).
    const leftPhase = Number(state.meta.phase) !== phase;
    tx.apply('result', changes);
    tx.apply('action_hook', ctx.hooks.onActionApplied?.(ctx, state, phase, tx) || null);

    const recorded: Action = { ...action };
    if (typeof result.log_text === 'string' && result.log_text !== '') recorded._log_text = result.log_text;
    if (!Object.prototype.hasOwnProperty.call(recorded, 'player')) recorded.player = activePlayer(state);

    // action_taken -> PhaseManager._on_phase_action_taken (skipped once the core ran the game end)
    if (!gameEndHandled(state) && !leftPhase) {
      addActionToPhaseLog(state, tx, recorded);
      tx.emit({ type: 'action_taken', actionType: type, player: Number(recorded.player), phase });
      onActionTaken(ctx, state, tx, recorded);
      tx.observer.actionTaken?.(state, recorded);
    } else {
      // BasePhase still emits action_taken; only an observer on the phase instance hears it.
      tx.observer.unroutedActionTaken?.(state, recorded);
    }

    // A handler may ask for its after-action work before the completion check (shooting's kill scan, Y4-4 fixed).
    const afterFirst = handler.afterActionBeforeCompletion?.(ctx, state) === true;
    if (afterFirst) handler.afterAction?.(ctx, state, action, tx);
    // Completion check, only if the action did not already move the game to another phase.
    if (Number(state.meta.phase) === phase && handler.shouldComplete?.(ctx, state)) completePhase(ctx, state, tx);
    // The phase's execute_action override, after BasePhase.execute_action returned (kill scan).
    if (!afterFirst) handler.afterAction?.(ctx, state, action, tx);
    runDeferredCompletions(ctx, state, tx);
    recordLoadoutStamps(tx, state, unstamped);

    return finish(tx, { success: true, phase, action: recorded, result: rest });
  });
}

/**
 * The end of the frame after an action (Godot's call_deferred point): the
 * current phase's deferred work (PhaseHandler.endOfFrame). Never part of
 * dispatch — Godot records an action's hash before its deferred work runs,
 * and the phases also run it at the start of their next action — so only a
 * host with frames calls this (the scenario harness after every step).
 */
export function endOfFrame(ctx: EngineContext, state: State, opts: DispatchOptions = {}): DispatchResult {
  enterPipeline(state);
  try {
    return endOfFrameRun(ctx, state, opts);
  } finally {
    exitPipeline(state);
  }
}

function endOfFrameRun(ctx: EngineContext, state: State, opts: DispatchOptions = {}): DispatchResult {
  const tx = new Tx(state, opts.observer);
  const unstamped = unstampedUnits(state);
  return withGameLogSink(tx, () => {
    const phase = Number(state.meta.phase);
    ctx.registry.get(phase)?.endOfFrame?.(ctx, state, tx);
    runDeferredCompletions(ctx, state, tx);
    recordLoadoutStamps(tx, state, unstamped);
    return finish(tx, { success: true, phase });
  });
}

/** Start play in meta.phase (new game, or a loaded save): the phase is entered without an exit step. */
export function startPhase(ctx: EngineContext, state: State, opts: DispatchOptions = {}): DispatchResult {
  enterPipeline(state);
  try {
    return startPhaseRun(ctx, state, opts);
  } finally {
    exitPipeline(state);
  }
}

function startPhaseRun(ctx: EngineContext, state: State, opts: DispatchOptions = {}): DispatchResult {
  trackState(state);
  const tx = new Tx(state, opts.observer);
  const unstamped = unstampedUnits(state);
  return withGameLogSink(tx, () => {
    const phase = Number(state.meta.phase);
    enterPhase(ctx, state, tx, phase);
    runDeferredCompletions(ctx, state, tx);
    recordLoadoutStamps(tx, state, unstamped);
    return finish(tx, { success: true, phase });
  });
}

/** Undo one dispatch (its reverse ops, back to front). Undo several by undoing the newest first. */
export function undo(state: State, result: Pick<DispatchResult, 'reverse'>): void {
  applyReverse(state, result.reverse);
}
