// Phase registry and engine context (web migration plan §2.3 rule 5: context
// is injected, no global singletons).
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
  completionHold?(ctx: EngineContext, state: State): string | null;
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
 * Codex / rules hook sites that sit inside the core pipeline in Godot. All
 * no-op by default (port-inventory 1.4, R11); Phase 2/3 fill them in.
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
}

export interface EngineOptions {
  /** GameState._max_history_entries (200 desktop, 40 web). The engine is not platform-dependent: default 200. */
  maxHistoryEntries: number;
}

export interface EngineContext {
  registry: PhaseRegistry;
  hooks: CoreHooks;
  turnEndingHooks: readonly TurnEndingHook[];
  seats: SeatConfig;
  options: EngineOptions;
}

export const DEFAULT_OPTIONS: EngineOptions = Object.freeze({ maxHistoryEntries: 200 });

/** Seats read from meta.game_config (player1_type / player2_type == "AI"), as AIPlayer configures itself. */
export function seatsFromState(state: State): SeatConfig {
  const cfg = (state?.meta?.game_config ?? {}) as { [k: string]: unknown };
  const isAi = (p: number): boolean => String(cfg[`player${p}_type`] ?? '').toUpperCase() === 'AI';
  return { isAi, networked: false };
}

export function createContext(parts: Partial<EngineContext> & { registry: PhaseRegistry }): EngineContext {
  return {
    registry: parts.registry,
    hooks: parts.hooks ?? {},
    turnEndingHooks: parts.turnEndingHooks ?? [],
    seats: parts.seats ?? { isAi: () => false, networked: false },
    options: { ...DEFAULT_OPTIONS, ...(parts.options ?? {}) },
  };
}
