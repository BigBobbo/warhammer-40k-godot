// Phase state machine (PhaseManager.gd) as functions over (ctx, state, tx).
//
// Godot runs one synchronous cascade inside a single execute_action call
// (port-inventory core-state R8): apply -> action_taken -> completion ->
// phase_completed -> history commit -> transition (exit, hooks, set phase,
// enter) -> phase_changed listeners. These functions reproduce that order;
// every state write is a diff applied through the Tx, every signal an event.
//
// Godot member state replaced by state reads:
//   * PhaseManager.game_ended -> state.phase_state.core.game_end_handled (set by
//     handleGameEnd; see queries.gameEndHandled for why it is not meta.game_ended).
//   * PhaseManager._last_round_started (gates battle_round_started) -> the
//     event fires when COMMAND is entered by the round's first-turn player.
//     Same as Godot in a continuous game; after a mid-round load Godot (member
//     reset to -1) also fires it for the second player's turn. Event only.
//   * current_phase_instance -> state.meta.phase plus the registry handler.

import { Phase } from '../state/schema.ts';
import type { Change } from './diff.ts';
import { commitPhaseLogToHistory } from './history.ts';
import { activePlayer, battleRound, firstTurnPlayer, gameEndHandled, isGameComplete, isPlanEditorSession, truthy } from './queries.ts';
import type { EngineContext, PhaseStepResult, State } from './registry.ts';
import { onPhaseChanged, onPhaseCompleted } from './turn-order.ts';
import type { Tx } from './tx.ts';

/** PhaseManager._get_next_phase (the canonical table; GameManager's disagrees on MORALE and is not used). */
export function nextPhase(current: number): number {
  switch (current) {
    case Phase.FORMATIONS:
      return Phase.ROLL_OFF;
    case Phase.ROLL_OFF:
      return Phase.DEPLOYMENT;
    case Phase.DEPLOYMENT:
      return Phase.REDEPLOYMENT;
    case Phase.REDEPLOYMENT:
      return Phase.FIRST_TURN_ROLLOFF;
    case Phase.FIRST_TURN_ROLLOFF:
      return Phase.SCOUT;
    case Phase.SCOUT:
    case Phase.SCOUT_MOVES:
      return Phase.COMMAND;
    case Phase.COMMAND:
      return Phase.MOVEMENT;
    case Phase.MOVEMENT:
      return Phase.SHOOTING;
    case Phase.SHOOTING:
      return Phase.CHARGE;
    case Phase.CHARGE:
      return Phase.FIGHT;
    case Phase.FIGHT:
      return Phase.SCORING;
    case Phase.SCORING:
    case Phase.MORALE:
      return Phase.COMMAND;
    default:
      return Phase.DEPLOYMENT;
  }
}

/** "This phase" unit flags that no phase owns (PhaseManager.PHASE_SCOPED_UNIT_FLAGS). */
export const PHASE_SCOPED_UNIT_FLAGS: readonly string[] = ['embarked_this_phase'];

function clearPhaseScopedUnitFlags(state: State, tx: Tx): void {
  const changes: Change[] = [];
  const units = state.units ?? {};
  for (const id of Object.keys(units)) {
    const flags = units[id]?.flags ?? {};
    for (const f of PHASE_SCOPED_UNIT_FLAGS) {
      if (Object.prototype.hasOwnProperty.call(flags, f)) changes.push({ op: 'remove', path: `units.${id}.flags.${f}` });
    }
  }
  tx.apply('phase_exit', changes);
}

export interface TransitionOptions {
  /**
   * Whether a phase is currently "instantiated". False only when a game is
   * started or a save is loaded (Godot: current_phase_instance == null), which
   * skips the exit step.
   */
  hasCurrent: boolean;
}

/** PhaseManager.transition_to_phase. */
export function transitionToPhase(ctx: EngineContext, state: State, tx: Tx, requested: number, opts: TransitionOptions = { hasCurrent: true }): void {
  // ISS-034: deprecated phase slots remap to COMMAND.
  const newPhase = requested === Phase.SCOUT_MOVES || requested === Phase.MORALE ? Phase.COMMAND : requested;
  const from = Number(state.meta.phase);

  if (opts.hasCurrent) {
    const outgoing = ctx.registry.get(from);
    applyStep(tx, 'phase_exit', outgoing?.exit?.(ctx, state, tx));
    tx.apply('phase_exit', ctx.hooks.onPhaseExit?.(ctx, state, from, newPhase, tx) || null);
    clearPhaseScopedUnitFlags(state, tx);
  }

  tx.apply('phase_transition', ctx.hooks.onPhaseTransition?.(ctx, state, from, newPhase, tx) || null);
  tx.apply('phase_transition', [{ op: 'set', path: 'meta.phase', value: newPhase }]);

  const handler = ctx.registry.get(newPhase);
  if (handler === undefined) {
    // Godot: push_error("No implementation found for phase"); no instance, no phase_changed.
    tx.emit({ type: 'phase_signal', name: 'no_phase_handler', data: { phase: newPhase } });
    return;
  }
  const entered = handler.enter?.(ctx, state, tx);
  applyStep(tx, 'phase_enter', entered);
  if (entered && entered.complete === 'now') completePhase(ctx, state, tx);
  else if (entered && entered.complete === 'deferred') tx.deferredCompletions.push(newPhase);

  if (newPhase === Phase.COMMAND) {
    if (activePlayer(state) === firstTurnPlayer(state)) tx.emit({ type: 'battle_round_started', battleRound: battleRound(state) });
    tx.emit({ type: 'turn_started', player: activePlayer(state) });
  }
  tx.emit({ type: 'phase_changed', phase: newPhase, from });
  onPhaseChanged(ctx, state, tx, newPhase);
  tx.observer.phaseChanged?.(state, newPhase);
}

function applyStep(tx: Tx, source: string, step: PhaseStepResult | void | undefined): void {
  if (step && step.changes) tx.apply(source, step.changes);
}

/** PhaseManager.advance_to_next_phase. */
export function advanceToNextPhase(ctx: EngineContext, state: State, tx: Tx): void {
  const current = Number(state.meta.phase);
  const next = nextPhase(current);
  if (next !== current) {
    transitionToPhase(ctx, state, tx, next);
  } else {
    // Unreachable with the table above (no phase maps to itself); kept as Godot has it.
    tx.apply('phase_transition', [{ op: 'set', path: 'meta.turn_number', value: Number(state.meta.turn_number) + 1 }]);
    transitionToPhase(ctx, state, tx, Phase.DEPLOYMENT);
  }
}

/** PhaseManager._on_phase_completed: the current phase is done. */
export function completePhase(ctx: EngineContext, state: State, tx: Tx): void {
  if (gameEndHandled(state)) return;
  const completed = Number(state.meta.phase);

  if (completed === Phase.DEPLOYMENT && isPlanEditorSession(state)) {
    tx.emit({ type: 'phase_completion_held', phase: completed, reason: 'plan_editor' });
    return;
  }
  if (completed === Phase.SCORING && isGameComplete(state)) {
    handleGameEnd(ctx, state, tx);
    return;
  }
  const hold = ctx.registry.get(completed)?.completionHold?.(ctx, state, tx) ?? null;
  if (hold !== null) {
    tx.emit({ type: 'phase_completion_held', phase: completed, reason: hold });
    return;
  }

  commitPhaseLogToHistory(ctx, state, tx);
  tx.emit({ type: 'phase_completed', phase: completed });
  // phase_completed listeners in Godot's connection order: TurnManager, then MissionManager.
  onPhaseCompleted(ctx, state, tx, completed);
  tx.apply('phase_completed', ctx.hooks.onPhaseCompleted?.(ctx, state, completed, tx) || null);
  advanceToNextPhase(ctx, state, tx);
}

/** PhaseManager._handle_game_end. */
export function handleGameEnd(ctx: EngineContext, state: State, tx: Tx): void {
  tx.apply('game_end', ctx.hooks.onGameEnd?.(ctx, state, tx) || null);
  const winner = (ctx.hooks.determineWinner ?? defaultWinner)(ctx, state);
  tx.apply('game_end', [{ op: 'set', path: 'phase_state.core.game_end_handled', value: true }]);
  if (!truthy(state.meta?.game_ended ?? false)) {
    tx.apply('game_end', [
      { op: 'set', path: 'meta.game_ended', value: true },
      { op: 'set', path: 'meta.winner', value: winner },
    ]);
  }
  commitPhaseLogToHistory(ctx, state, tx);
  tx.emit({ type: 'game_ended', winner });
  tx.emit({ type: 'phase_completed', phase: Phase.SCORING });
  // TurnManager only logs SCORING; MissionManager re-checks objective control.
  tx.apply('phase_completed', ctx.hooks.onPhaseCompleted?.(ctx, state, Phase.SCORING, tx) || null);
}

/**
 * Fallback for PhaseManager._determine_vp_winner when no mission hook is
 * registered: Godot reads MissionManager.get_vp_summary() totals; without the
 * mission port this compares players.*.vp.
 */
function defaultWinner(_ctx: EngineContext, state: State): number {
  const p1 = Math.trunc(Number(state.players?.['1']?.vp ?? 0));
  const p2 = Math.trunc(Number(state.players?.['2']?.vp ?? 0));
  return p1 > p2 ? 1 : p2 > p1 ? 2 : 0;
}

/** Enter a phase with no phase running (new game, or after loading a save): transition without the exit step. */
export function enterPhase(ctx: EngineContext, state: State, tx: Tx, phase: number): void {
  transitionToPhase(ctx, state, tx, phase, { hasCurrent: false });
}

/** Run completions that phases requested with call_deferred, once the current cascade is over. */
export function runDeferredCompletions(ctx: EngineContext, state: State, tx: Tx): void {
  while (tx.deferredCompletions.length > 0) {
    const phase = tx.deferredCompletions.shift() as number;
    // Godot disconnects an outgoing phase's signals, so a stale deferred
    // completion is dropped (PhaseManager.gd:116-127).
    if (Number(state.meta.phase) === phase) completePhase(ctx, state, tx);
  }
}
