// Policies: who decides the next action in a play-out.
//
// A Policy answers "player P must act in this state: which action?". The sim
// does not know the game's legal-action set (the engine has no generic
// available-actions query: each phase exports its own); a scenario may supply
// one (Scenario.legalActions), which the view exposes lazily as view.legal().
//
// Built-ins (for tests, benches and baselines): random, first-legal, scripted
// and by-phase composition. The real opponent is the @w40k/ai driver (AI4):
// policyFromDriver adapts it once it lands.

import type { GodotRng } from '@w40k/engine/rng';
import type { Action, EngineContext, State } from '@w40k/engine/core';
import type { StreamKey } from './seeds.ts';

/** What a policy sees when asked to act. `state` must be treated as read-only. */
export interface DecisionView {
  readonly ctx: EngineContext;
  readonly state: State;
  readonly player: number;
  /** [round, player, phase, ordinal] of this decision (the dice stream key of the action it returns). */
  readonly key: StreamKey;
  /** Actions taken so far in this play-out (choice actions included). */
  readonly step: number;
  /** This decision's own generator (policy stream, keyed by position; created on first use). */
  rng(): GodotRng;
  /** The scenario's legal actions for `player` (computed on first use); [] when the scenario has none. */
  legal(): readonly Action[];
}

/** What the runner tells a policy after its action was dispatched. */
export interface DispatchFeedback {
  success: boolean;
  error?: string;
}

export interface Policy {
  readonly id: string;
  /** The next action, or null when the policy has nothing to do (the play-out stops as "stuck"). */
  decide(view: DecisionView): Action | null;
  /** Optional: told whether its last action went through (a rejected action is not counted as a step). */
  feedback?(action: Action, result: DispatchFeedback): void;
}

/** The policies of one play-out, by seat. */
export type SeatPolicies = { readonly [player: number]: Policy };

/** Uniformly random legal action (policy stream). */
export function randomPolicy(id = 'random'): Policy {
  // Actions the engine rejected since the last accepted one (same state: a rejected action is
  // undone). They are not offered again, so a rejection makes the policy try something else
  // instead of re-rolling the same refusal; when every legal action has been rejected it has
  // nothing left (null: the play-out stops as "stuck", a real dead end).
  let rejected = new Set<string>();
  return {
    id,
    decide(view) {
      const all = view.legal();
      const legal = rejected.size === 0 ? all : all.filter((a) => !rejected.has(JSON.stringify(a)));
      if (legal.length === 0) return null;
      return legal.length === 1 ? legal[0] : legal[view.rng().randiRange(0, legal.length - 1)];
    },
    feedback(action, result) {
      if (result.success) rejected = new Set();
      else rejected.add(JSON.stringify(action));
    },
  };
}

/** Always the first legal action. Deterministic without any RNG. */
export function firstLegalPolicy(id = 'first'): Policy {
  return {
    id,
    decide(view) {
      const legal = view.legal();
      return legal.length > 0 ? legal[0] : null;
    },
  };
}

/**
 * Plays a fixed list of actions, in order, then defers to `then` (or stops).
 * Useful to replay a recorded branch or to script a test.
 */
export function scriptedPolicy(actions: readonly Action[], then: Policy | null = null, id = 'scripted'): Policy {
  let i = 0;
  return {
    id,
    decide(view) {
      if (i < actions.length) return structuredClone(actions[i++]) as Action;
      return then ? then.decide(view) : null;
    },
    feedback(action, result) {
      then?.feedback?.(action, result);
    },
  };
}

/** A different policy per phase (GameStateData.Phase int), with a fallback. */
export function byPhasePolicy(byPhase: { readonly [phase: number]: Policy }, fallback: Policy, id = 'by-phase'): Policy {
  let last: Policy = fallback;
  return {
    id,
    decide(view) {
      const p = byPhase[Number(view.state.meta.phase)] ?? fallback;
      last = p;
      return p.decide(view);
    },
    feedback(action, result) {
      last.feedback?.(action, result);
    },
  };
}

/**
 * The shape the @w40k/ai driver (AI4, "AIPlayer as a synchronous loop") is
 * expected to offer: given the engine context and state, the next action for
 * `player` (or null when it has nothing to do). Its memory and noise stream
 * belong to the driver instance (seed it with seeds.aiSeed(seed, player)).
 */
export interface ActionDriver {
  nextAction(ctx: EngineContext, state: State, player: number): Action | null;
  onDispatched?(action: Action, result: DispatchFeedback): void;
}

/** Adapt an ActionDriver (the AI) to a Policy. */
export function policyFromDriver(driver: ActionDriver, id = 'ai'): Policy {
  return {
    id,
    decide(view) {
      return driver.nextAction(view.ctx, view.state, view.player);
    },
    feedback(action, result) {
      driver.onDispatched?.(action, result);
    },
  };
}
