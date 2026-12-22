// One play-out: copy the root state, apply the option's actions, then let the
// policies play until the game ends (or the horizon / a guard stops it), and
// measure. Synchronous and pure given (scenario, root state, choice, seed,
// options): the same inputs give the same result, bit for bit, in any thread.

import { dispatch, queries, startPhase, undo } from '@w40k/engine/core';
import type { Action, EngineContext, State } from '@w40k/engine/core';
import { computeStateHash } from '@w40k/engine/state';
import type { GodotRng } from '@w40k/engine/rng';
import { forceCount, victoryPoints, vpLeader } from './metrics.ts';
import type { DecisionView, Policy } from './policy.ts';
import type { Scenario } from './scenario.ts';
import { ENTRY_ORDINAL, KeyedSeedSource, aiSeed, policyRng } from './seeds.ts';
import type { StreamKey } from './seeds.ts';

/** One option of a branch: engine actions applied to the root state before the play-out. */
export interface Choice {
  id: string;
  label?: string;
  /** Dispatched in order, as the active player(s) recorded in each action (or the active player). */
  actions: Action[];
}

export interface PlayoutOptions {
  /** Stop once meta.battle_round exceeds this (the play-out then ends "horizon", winner = VP leader). */
  untilRound?: number;
  /** Guard against non-terminating policies (default 20000 successful actions). */
  maxActions?: number;
  /** Consecutive rejected actions before the play-out stops as "stuck" (default 3). */
  maxRejections?: number;
  /** Enter meta.phase first (a new game that has not started; a loaded save or a live state has). */
  startPhase?: boolean;
  /** Keep every dispatched action in the result ("play this branch myself", debugging). */
  trace?: boolean;
  /** Include the final state hash (reproducibility checks). */
  hash?: boolean;
}

export type StopReason = 'game_end' | 'horizon' | 'max_actions' | 'stuck' | 'choice_failed' | 'error';

/** Stops whose result is a real outcome (counted in the summaries). */
export const VALID_STOPS: ReadonlySet<StopReason> = new Set(['game_end', 'horizon']);

export interface TraceEntry {
  player: number;
  phase: number;
  round: number;
  action: Action;
  choice?: true;
  /** The handler result's `dice` (Godot's dice log entries), when it had any. */
  dice?: unknown;
}

export interface PlayoutResult {
  /** Index in the seed set. */
  index: number;
  seed: number;
  stop: StopReason;
  /** meta.game_ended was reached. */
  ended: boolean;
  /** meta.winner at game end, else the VP leader; 0 = draw. */
  winner: 0 | 1 | 2;
  vp: [number, number];
  /** Enemy units destroyed during the play-out, per side. */
  kills: [number, number];
  /** Own units destroyed during the play-out, per side. */
  losses: [number, number];
  /** Own models destroyed during the play-out, per side. */
  modelsLost: [number, number];
  /** meta.points of own units destroyed during the play-out, per side. */
  pointsLost: [number, number];
  /** Ids of the units destroyed during the play-out (alive at the root, destroyed at the end). */
  destroyed: string[];
  /** meta.battle_round at the end. */
  round: number;
  /** Successful dispatches (choice actions included). */
  actions: number;
  /** Rejected dispatches (undone). */
  rejected: number;
  error?: string;
  hash?: number;
  trace?: TraceEntry[];
}

function cursorOf(state: State, ordinal: number): number[] {
  return [queries.battleRound(state), queries.activePlayer(state), queries.currentPhase(state), ordinal];
}

function slotOf(state: State): string {
  return `${queries.battleRound(state)}|${queries.activePlayer(state)}|${queries.currentPhase(state)}`;
}

function ended(state: State): boolean {
  return queries.truthy(state.meta?.game_ended ?? false) || queries.gameEndHandled(state);
}

/** Route phase-transition draws to the new phase's entry stream (before the phase's enter() runs). */
function keyTransitions(ctx: EngineContext, seeds: KeyedSeedSource): void {
  const hooks = ctx.hooks;
  const inner = hooks.onPhaseTransition;
  ctx.hooks = {
    ...hooks,
    onPhaseTransition(c, s, from, to, tx) {
      seeds.setCursor([queries.battleRound(s), queries.activePlayer(s), to, ENTRY_ORDINAL]);
      return inner?.(c, s, from, to, tx);
    },
  };
}

/** Run one play-out. Never throws for game errors: they end the play-out with stop "error". */
export function runPlayout(scenario: Scenario, root: State, choice: Choice | null, seed: number, index: number, policySpec: unknown, opts: PlayoutOptions = {}): PlayoutResult {
  const state = structuredClone(root) as State;
  const before = forceCount(state);
  const maxActions = opts.maxActions ?? 20000;
  const maxRejections = opts.maxRejections ?? 3;
  const trace: TraceEntry[] | undefined = opts.trace ? [] : undefined;
  let stop: StopReason = 'game_end';
  let error: string | undefined;
  let actions = 0;
  let rejected = 0;
  const ordinals = new Map<string, number>();

  const seeds = new KeyedSeedSource(seed);
  try {
    const ctx = scenario.createContext(seeds, state);
    if (ctx.seeds !== seeds) throw new Error(`scenario ${scenario.id}: createContext must use the given seeds as ctx.seeds`);
    keyTransitions(ctx, seeds);
    const policies = scenario.createPolicies(policySpec as never, { seed, aiSeed: (p) => aiSeed(seed, p) });

    // The dice key of the next dispatch: [round, active player, phase, n-th dispatch at that position].
    const nextKey = (): number[] => cursorOf(state, ordinals.get(slotOf(state)) ?? 0);
    // Returns true when the action went through.
    const step = (action: Action, key: number[], player: number, isChoice: boolean, policy: Policy | null): boolean => {
      const round = queries.battleRound(state);
      const phase = queries.currentPhase(state);
      const slot = slotOf(state);
      seeds.setCursor(key);
      const r = dispatch(ctx, state, action);
      if (!r.success) {
        undo(state, r);
        rejected += 1;
        policy?.feedback?.(action, { success: false, error: r.error });
        return false;
      }
      ordinals.set(slot, (ordinals.get(slot) ?? 0) + 1);
      actions += 1;
      policy?.feedback?.(action, { success: true });
      if (trace) {
        const entry: TraceEntry = { player, phase, round, action: structuredClone(action) };
        if (isChoice) entry.choice = true;
        const dice = r.result?.dice;
        if (dice !== undefined) entry.dice = structuredClone(dice);
        trace.push(entry);
      }
      return true;
    };

    if (opts.startPhase) {
      seeds.setCursor(cursorOf(state, ENTRY_ORDINAL));
      startPhase(ctx, state);
    }

    if (choice) {
      for (const a of choice.actions) {
        const action = structuredClone(a) as Action;
        const player = action.player !== undefined ? Number(action.player) : queries.activePlayer(state);
        if (!step(action, nextKey(), player, true, null)) {
          stop = 'choice_failed';
          error = `choice ${choice.id}: ${String(a.type)} rejected`;
          break;
        }
      }
    }

    let streak = 0;
    let attempt = 0;
    while (stop === 'game_end' && !ended(state)) {
      if (opts.untilRound !== undefined && queries.battleRound(state) > opts.untilRound) { stop = 'horizon'; break; }
      if (actions >= maxActions) { stop = 'max_actions'; break; }
      const player = scenario.actor ? scenario.actor(ctx, state) : queries.activePlayer(state);
      const policy = policies[player];
      if (policy === undefined) throw new Error(`no policy for player ${player}`);
      const key = nextKey();
      let rng: GodotRng | null = null;
      let legal: readonly Action[] | null = null;
      const view: DecisionView = {
        ctx,
        state,
        player,
        key: key as StreamKey,
        step: actions,
        rng: () => (rng ??= policyRng(seed, [...key, attempt])),
        legal: () => (legal ??= scenario.legalActions ? scenario.legalActions(ctx, state, player) : []),
      };
      const action = policy.decide(view);
      if (action === null) { stop = 'stuck'; error = `player ${player} (${policy.id}) had no action in phase ${queries.currentPhase(state)}`; break; }
      if (step(action, key, player, false, policy)) { streak = 0; attempt = 0; }
      else {
        streak += 1;
        attempt += 1;
        if (streak >= maxRejections) { stop = 'stuck'; error = `player ${player} (${policy.id}): ${streak} rejected actions in a row (last ${String(action.type)})`; break; }
      }
    }
  } catch (e) {
    stop = 'error';
    error = e instanceof Error ? `${e.name}: ${e.message}` : String(e);
  }

  const after = forceCount(state);
  const afterAlive = new Set(after.alive);
  const losses: [number, number] = [before.units[0] - after.units[0], before.units[1] - after.units[1]];
  const isEnded = ended(state);
  const w = isEnded ? Number(state.meta?.winner ?? 0) : vpLeader(state);
  const result: PlayoutResult = {
    index,
    seed,
    stop,
    ended: isEnded,
    winner: (w === 1 || w === 2 ? w : 0) as 0 | 1 | 2,
    vp: [victoryPoints(state, 1), victoryPoints(state, 2)],
    kills: [losses[1], losses[0]],
    losses,
    modelsLost: [before.models[0] - after.models[0], before.models[1] - after.models[1]],
    pointsLost: [before.points[0] - after.points[0], before.points[1] - after.points[1]],
    destroyed: before.alive.filter((id) => !afterAlive.has(id)),
    round: queries.battleRound(state),
    actions,
    rejected,
  };
  if (error !== undefined) result.error = error;
  if (opts.hash) result.hash = computeStateHash(state);
  if (trace) result.trace = trace;
  return result;
}
