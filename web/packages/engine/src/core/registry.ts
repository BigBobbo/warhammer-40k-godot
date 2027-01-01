// Phase registry and the core pipeline's injection points (web migration plan
// §2.3 rule 5: context is injected, no global singletons). The context itself
// (EngineContext, createContext) lives in engine/context.ts and is re-exported
// here for the core's existing importers.
//
// Godot creates one phase Node per phase (PhaseManager.phase_classes) and
// calls validate_action / process_action / enter_phase / exit_phase on it.
// Here a phase is a PhaseHandler: a plain object with pure-ish functions over
// (ctx, state). Handlers never write state directly: they return changes, or
// call `tx.apply(...)` for the mid-action applies Godot phases do (79
// apply_state_changes calls inside phases, port-inventory §5) so the
// pipeline records every batch in order.

import type { Change } from './diff.ts';
import type { Tx } from './tx.ts';
import type { EngineContext } from '../engine/context.ts';

export type { EngineContext } from '../engine/context.ts';
export { createContext, DEFAULT_OPTIONS } from '../engine/context.ts';

export type State = { [key: string]: any };

/** An action as phases receive it (Godot action Dictionary). */
export interface Action {
  type: string;
  player?: number;
  [key: string]: unknown;
}

export interface Validation {
  valid: boolean;
  errors?: string[];
  reason?: string;
}

export interface ProcessResult {
  success: boolean;
  /** The phase result's diffs; the pipeline applies them (BasePhase.execute_action). */
  changes?: Change[];
  error?: string;
  errors?: string[];
  log_text?: string;
  /** Extra result fields Godot callers read (dice, prompts, ...). */
  [key: string]: unknown;
}

/** What entering / leaving a phase produced. */
export interface PhaseStepResult {
  changes?: Change[];
  /**
   * The phase completes as part of entering it (auto-skip). 'now' = Godot emits
   * phase_completed synchronously inside enter_phase (nested transition);
   * 'deferred' = Godot uses call_deferred, so it runs after the current
   * dispatch's cascade.
   */
  complete?: 'now' | 'deferred';
}

export interface PhaseHandler {
  /** GameStateData.Phase int. */
  readonly phase: number;
  /** Action types this handler has ported. Anything else stops a replay with "unported". */
  readonly actionTypes: ReadonlySet<string>;
  enter?(ctx: EngineContext, state: State, tx: Tx): PhaseStepResult | void;
  exit?(ctx: EngineContext, state: State, tx: Tx): PhaseStepResult | void;
  validate(ctx: EngineContext, state: State, action: Action): Validation;
  process(ctx: EngineContext, state: State, action: Action, tx: Tx): ProcessResult;
  /** BasePhase._should_complete_phase, checked after every successful action. */
  shouldComplete?(ctx: EngineContext, state: State): boolean;
  /**
   * BasePhase._window_blocks_phase_completion (and the Custodes phase-end
   * window, PhaseManager.gd:432-441): a reason to hold completion, or null.
   */
  completionHold?(ctx: EngineContext, state: State, tx?: Tx): string | null;
  /**
   * Replay only (Godot oracle gap): an action that completed the phase inside
   * process_action is never recorded — PhaseManager disconnects the outgoing
   * phase's action_taken before BasePhase emits it — so a bundle shows the
   * phase change after the PREVIOUS action. The replayer asks the handler for
   * that action (inferred from the phase state and Godot's recorded writes of
   * the phase step: `step.changes`, the source of an AI decision the action
   * carried, e.g. a set-up's positions; empty when the recording has no
   * diffs) and dispatches it. Null: none can be inferred. `laterChanges`: the recorded changes
   * (replay + unrecorded diffs) of the action step right after the phase change, where Godot's
   * writes made AFTER the transition inside the completing action land (e.g. ChargePhase's
   * APPLY_HEROIC_INTERVENTION_MOVE completes the phase before its move diffs are applied).
   */
  unrecordedCompletion?(ctx: EngineContext, state: State, step: { phase: number; changes: readonly Change[]; laterChanges?: readonly Change[] }): Action | null;
  /**
   * A phase's execute_action override that runs AFTER BasePhase.execute_action
   * returned, i.e. after action_taken and the completion check (Shooting /
   * Fight: the kill scan on the result's changes, ShootingPhase.gd:280). Called
   * on the handler that processed the action, even if the action completed the
   * phase (Godot runs the old instance's code). Not called on failure.
   */
  afterAction?(ctx: EngineContext, state: State, action: Action, tx: Tx): void;
  /**
   * True: run afterAction BEFORE the completion check instead of after it (a phase whose
   * after-action work belongs to the phase it happened in; shooting's kill scan, Y4-4 fixed).
   */
  afterActionBeforeCompletion?(ctx: EngineContext, state: State): boolean;
  /**
   * Replay only (segment entry at a recorded action's hash point): the part of
   * that action's dispatch that ran AFTER its action_taken hash point
   * (afterAction), re-run from Godot's state there. `step` is the recorded
   * action and its recorded changes (Shooting: the kill scan over them).
   */
  afterRecordedAction?(ctx: EngineContext, state: State, step: { action: Action; changes: readonly Change[] }, tx: Tx): void;
  /**
   * Godot's call_deferred point: the work the phase queued with call_deferred
   * during an action (e.g. MissionManager.check_all_objectives(false) after a
   * move), which Godot runs at the end of the frame — after the action's
   * recorded hash point. Handlers that have such work also run it at the start
   * of their next action (so replay stays exact: dispatch never calls this).
   * A host with frames — the scenario harness, a UI — calls it after each
   * dispatch through the pipeline's `endOfFrame`. Must be a no-op when nothing
   * is pending.
   */
  endOfFrame?(ctx: EngineContext, state: State, tx: Tx): void;
}

export class PhaseRegistry {
  #handlers = new Map<number, PhaseHandler>();

  constructor(handlers: Iterable<PhaseHandler> = []) {
    for (const h of handlers) this.register(h);
  }

  register(handler: PhaseHandler): this {
    if (this.#handlers.has(handler.phase)) throw new Error(`phase ${handler.phase} already has a handler`);
    this.#handlers.set(handler.phase, handler);
    return this;
  }

  get(phase: number): PhaseHandler | undefined {
    return this.#handlers.get(phase);
  }

  phases(): number[] {
    return [...this.#handlers.keys()].sort((a, b) => a - b);
  }
}

/**
 * Codex / rules hook sites that sit inside the core pipeline in Godot.
 * createContext backs onPhaseExit / onPhaseTransition / onActionApplied with
 * the codex hook registry (engine/context.ts coreHooksFromCodex), which is a
 * no-op until Phase 3 registers implementations; anything given explicitly
 * overrides that per key.
 */
export interface CoreHooks {
  // Each hook may return changes (the caller applies them as one batch) or apply batches itself through `tx`.
  /** Before leaving a phase (Custodes SUPERIOR CREATION revival, PhaseManager.gd:141-152). */
  onPhaseExit?(ctx: EngineContext, state: State, from: number, to: number, tx: Tx): Change[] | void;
  /** The seven codex `on_phase_transition(from, to)` calls (PhaseManager.gd:160-170). */
  onPhaseTransition?(ctx: EngineContext, state: State, from: number, to: number, tx: Tx): Change[] | void;
  /** After an action's diffs (SM 11e MORTIS SNARES, BasePhase.gd:244-250). */
  onActionApplied?(ctx: EngineContext, state: State, phase: number, tx: Tx): Change[] | void;
  /** End-of-game scoring before meta.game_ended (MissionManager burn bonus / 11e primary EOG). */
  onGameEnd?(ctx: EngineContext, state: State, tx: Tx): Change[] | void;
  /** PhaseManager._determine_vp_winner (MissionManager VP summary). Default: compare players.*.vp. */
  determineWinner?(ctx: EngineContext, state: State): number;
  /**
   * The PhaseManager.phase_completed listeners that write game state, after
   * TurnManager's (autoload connection order = call order: TurnManager, then
   * MissionManager._on_phase_completed_11e -> check_all_objectives). Runs on
   * every completion, including the game-end SCORING emit (PhaseManager.gd:490).
   */
  onPhaseCompleted?(ctx: EngineContext, state: State, phase: number, tx: Tx): Change[] | void;
  /**
   * PhaseManager.turn_ending listeners (MissionManager._on_turn_ending_11e ->
   * check_all_objectives), emitted after the End-of-Turn hooks.
   */
  onTurnEnding?(ctx: EngineContext, state: State, player: number, tx: Tx): Change[] | void;
}

/** PhaseManager End-of-Turn hooks (ISS-038): non-mission rules first, then registration order. */
export interface TurnEndingHook {
  name: string;
  missionRule: boolean;
  run(ctx: EngineContext, state: State, player: number, tx: Tx): void;
}

export interface SeatConfig {
  /** AIPlayer.is_ai_player(p). Used by TurnManager to seat a human for roll-offs. */
  isAi(player: number): boolean;
  /** NetworkManager.is_networked(): roll-off seating is skipped online. */
  networked: boolean;
  /** One device, but each seat decides only for itself (a new-AI seat): what the game asks both players it asks each about its own units (03.03). */
  apart?: boolean;
}

export interface EngineOptions {
  /** GameState._max_history_entries (200 desktop, 40 web). The engine is not platform-dependent: default 200. */
  maxHistoryEntries: number;
}

/** Seats read from meta.game_config (player1_type / player2_type == "AI"), as AIPlayer configures itself. */
export function seatsFromState(state: State): SeatConfig {
  const cfg = (state?.meta?.game_config ?? {}) as { [k: string]: unknown };
  const isAi = (p: number): boolean => String(cfg[`player${p}_type`] ?? '').toUpperCase() === 'AI';
  return { isAi, networked: false };
}
