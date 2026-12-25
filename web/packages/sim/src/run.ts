// One play-out: copy the root state, apply the option's actions, then let the
// policies play until the game ends (or the horizon / a guard stops it), and
// measure. Synchronous and pure given (scenario, root state, choice, seed,
// options): the same inputs give the same result, bit for bit, in any thread.

import { dispatch, queries, startPhase, undo } from '@w40k/engine/core';
import type { DispatchObserver, DispatchResult } from '@w40k/engine/core';
import type { Action, EngineContext, State } from '@w40k/engine/core';
import { computeStateHash } from '@w40k/engine/state';
import type { GodotRng } from '@w40k/engine/rng';
import { forceCount, victoryPoints, vpLeader } from './metrics.ts';
import type { DecisionView, Policy } from './policy.ts';
import type { JsonValue } from './json.ts';
import type { DriveEnv, Scenario } from './scenario.ts';
import { ENTRY_ORDINAL, KeyedSeedSource, aiSeed, policyRng } from './seeds.ts';
import { decidingPlayer } from './actor.ts';
import type { StreamKey } from './seeds.ts';

/** One option of a branch: engine actions applied to the root state before the play-out. */
export interface Choice {
  id: string;
  label?: string;
  /** Dispatched in order, as the active player(s) recorded in each action (or the active player). */
  actions: Action[];
  /**
   * Dice seed for THIS option's own actions (default: the play-out seed).
   * Dice are keyed by game position, so the seed a recorded game was played
   * with reproduces that game's exact rolls for these actions ("as played,
   * actual dice"); the continuation still uses each play-out's seed. Used by
   * luck vs decisions.
   */
  diceSeed?: number;
  /**
   * Godot's counter-scheme dice for this option's own actions AND the phase
   * entry (opts.startPhase): a Godot recording's seed and its RulesEngine
   * test-seed counter at the root. Replays a recorded turn with the rolls
   * Godot made (where the engine's ported phases match Godot's). Takes
   * precedence over diceSeed.
   */
  diceCounter?: { testModeSeed: number; counter: number };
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
  /** IN-PROCESS ONLY: read-only taps passed to every dispatch (and the scenario's start). Replay checks hash at observer.actionTaken. */
  observer?: DispatchObserver;
  /**
   * IN-PROCESS ONLY (a function does not cross a worker boundary): called
   * after every successful dispatch with the live state (read-only) and the
   * number of actions so far. The what-if turn picker walks a game with it.
   */
  onAction?: (state: State, actions: number) => void;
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
  /** The game log's line for the action (the engine's recorded `_log_text`), when it has one. */
  logText?: string;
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
  /** meta.phase at the end (where an unfinished play-out stopped). */
  phase: number;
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

/** Thrown through a driver to stop it at the horizon or the action budget. */
class StopSignal extends Error {
  constructor() {
    super('sim: play-out stopped (horizon or action budget)');
    this.name = 'StopSignal';
  }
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
  return runPlayoutState(scenario, root, choice, seed, index, policySpec, opts).result;
}

/**
 * runPlayout that also returns the final state (in-process only: the UI's
 * turn picker and "play this branch" use it). E.g. the state right after an
 * option: { maxActions: choice.actions.length } stops before the first policy
 * action (stop "max_actions"); "choice_failed" means an action was rejected.
 */
export function runPlayoutState(scenario: Scenario, root: State, choice: Choice | null, seed: number, index: number, policySpec: unknown, opts: PlayoutOptions = {}): { result: PlayoutResult; state: State } {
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
    if (!scenario.drive && !scenario.createPolicies) throw new Error(`scenario ${scenario.id} has neither createPolicies nor drive`);
    const policies = scenario.drive ? {} : (scenario.createPolicies as NonNullable<Scenario['createPolicies']>)(policySpec as never, { seed, aiSeed: (p) => aiSeed(seed, p) });

    // The dice key of the next dispatch: [round, active player, phase, n-th dispatch at that position].
    const nextKey = (): number[] => cursorOf(state, ordinals.get(slotOf(state)) ?? 0);
    // One keyed, counted, traced dispatch (no undo: callers decide).
    const send = (action: Action, isChoice: boolean): DispatchResult => {
      const round = queries.battleRound(state);
      const phase = queries.currentPhase(state);
      const slot = slotOf(state);
      const player = action.player !== undefined ? Number(action.player) : queries.activePlayer(state);
      seeds.setCursor(cursorOf(state, ordinals.get(slot) ?? 0));
      scenario.beforeDispatch?.(state);
      const r = dispatch(ctx, state, action, opts.observer ? { observer: opts.observer } : {});
      if (!r.success) {
        rejected += 1;
        return r;
      }
      ordinals.set(slot, (ordinals.get(slot) ?? 0) + 1);
      actions += 1;
      opts.onAction?.(state, actions);
      if (trace) {
        const entry: TraceEntry = { player, phase, round, action: structuredClone(action) };
        if (isChoice) entry.choice = true;
        const dice = r.result?.dice;
        if (dice !== undefined) entry.dice = structuredClone(dice);
        const logText = (r.action as { _log_text?: unknown } | undefined)?._log_text;
        if (typeof logText === 'string' && logText !== '') entry.logText = logText;
        trace.push(entry);
      }
      return r;
    };
    // Policy mode: a rejected action is undone. Returns true when the action went through.
    let lastRejection = '';
    const step = (action: Action, isChoice: boolean, policy: Policy | null): boolean => {
      const r = send(action, isChoice);
      if (!r.success) {
        lastRejection = String(r.error ?? r.failure ?? '');
        undo(state, r);
        policy?.feedback?.(action, { success: false, error: r.error });
        return false;
      }
      policy?.feedback?.(action, { success: true });
      return true;
    };

    // Driver mode: the driver enters the phase itself (env.startPhase), so it sees the entry events.
    // An option with no actions and no dice of its own is the plain play-out.
    if (choice && choice.actions.length === 0 && choice.diceSeed === undefined && choice.diceCounter === undefined) choice = null;
    // Driver mode: the driver enters the phase itself (env.startPhase), so it sees the entry events —
    // unless an option's actions come first: then the sim enters the phase (scenario.start / startPhase).
    const driverStarts = opts.startPhase === true && scenario.drive !== undefined && choice === null;
    seeds.setCursor(cursorOf(state, ENTRY_ORDINAL));
    if (choice?.diceCounter) seeds.useGodotScheme(choice.diceCounter.testModeSeed, choice.diceCounter.counter);
    // The option's actions (and the phase entry before them) under the seats the builder checked them with.
    if (choice) scenario.holdAi?.(ctx, true);
    if (opts.startPhase && !driverStarts) {
      if (scenario.start) scenario.start(ctx, state, opts.observer);
      else startPhase(ctx, state, opts.observer ? { observer: opts.observer } : {});
    }

    if (choice) {
      if (choice.diceSeed !== undefined && !choice.diceCounter) seeds.setBase(choice.diceSeed);
      // An option recorded on a board where every seat answers its own stratagem windows (the what-if builder's
      // @w40k/board BoardUI) carries those answers (USE_ / DECLINE_WINDOW_STRATAGEM). Replay it the same way: while
      // its actions run no seat is an AI, so each window waits for the recorded answer instead of the AI deciding it
      // (WindowQueue: ctx.seats.isAi(player) decides at once). The play-out's AI seats come back after it.
      const answersWindows = choice.actions.some((a) => /^(USE|DECLINE)_WINDOW_STRATAGEM$/.test(String(a.type)));
      const seats = (ctx as { seats?: { isAi?: (p: number) => boolean } }).seats;
      const aiSeat = answersWindows && seats && typeof seats.isAi === 'function' ? seats.isAi : null;
      // the option's own player: the one active when it starts (its actor)
      const actor = Number((state.meta as { active_player?: unknown } | undefined)?.active_player ?? 0);
      if (aiSeat && seats) seats.isAi = () => false;
      try {
        for (const a of choice.actions) {
          const action = structuredClone(a) as Action;
          if (!step(action, true, null)) {
            stop = 'choice_failed';
            error = `choice ${choice.id}: ${String(a.type)} rejected: ${lastRejection}`;
            break;
          }
        }
      } finally {
        if (aiSeat && seats) seats.isAi = aiSeat;
      }
      // a window of the option's own player that its last action opened and left unanswered (the player stopped
      // there): the play-out passes it (DECLINE_WINDOW_STRATAGEM, the "no" a human gives by moving on). Another seat's
      // window is that seat's AI to decide, so it is left alone (SIM review of c7e4b77ee).
      for (let i = 0; aiSeat && stop !== 'choice_failed' && i < 8; i++) {
        const pend = ((state.phase_state as { base?: { _window_pending?: { window_id?: unknown; player?: unknown } } } | undefined)?.base?._window_pending) ?? null;
        if (!pend || !pend.window_id || Number(pend.player ?? 0) !== actor) break;
        if (!step({ type: 'DECLINE_WINDOW_STRATAGEM', player: Number(pend.player ?? 0), window_id: String(pend.window_id) } as Action, true, null)) break;
      }
      seeds.setBase(seed);
      scenario.holdAi?.(ctx, false);
    }
    seeds.useKeyed();

    if (stop === 'game_end' && scenario.drive) {
      // Driver mode: the scenario's driver (the AI4 AiDriver) owns dispatch and submits through env.dispatch.
      const signal = new StopSignal();
      const overBudget = (): boolean => {
        if (ended(state)) return false;
        if (opts.untilRound !== undefined && queries.battleRound(state) > opts.untilRound) { stop = 'horizon'; return true; }
        if (actions >= maxActions) { stop = 'max_actions'; return true; }
        return false;
      };
      const env: DriveEnv = {
        ctx,
        state,
        seed,
        policy: policySpec as JsonValue | undefined,
        aiSeed: (p) => aiSeed(seed, p),
        dispatch(action) {
          if (stop !== 'game_end' || overBudget()) throw signal;
          const r = send(action, false);
          if (overBudget()) throw signal;
          return r;
        },
        stopped: () => stop !== 'game_end' || ended(state),
        startPhase: driverStarts,
      };
      try {
        if (!overBudget()) {
          const out = scenario.drive(env);
          if (!ended(state) && stop === 'game_end') { stop = 'stuck'; error = `driver ${scenario.id} returned ${out === undefined ? 'without finishing the game' : `"${out}"`} in phase ${queries.currentPhase(state)}`; }
        }
      } catch (e) {
        if (e !== signal) throw e;
      }
    }

    let streak = 0;
    let attempt = 0;
    while (!scenario.drive && stop === 'game_end' && !ended(state)) {
      if (opts.untilRound !== undefined && queries.battleRound(state) > opts.untilRound) { stop = 'horizon'; break; }
      if (actions >= maxActions) { stop = 'max_actions'; break; }
      // Who must act: the scenario's own rule, else decidingPlayer (a pending window's owner, a phase
      // paused on another player's decision, else the active player).
      const player = scenario.actor ? scenario.actor(ctx, state) : decidingPlayer(state);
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
      if (action === null) { stop = 'stuck'; error = `player ${player} (${policy.id}) had no action in phase ${queries.currentPhase(state)}${streak > 0 ? ` (every legal action rejected; last: ${lastRejection})` : ''}`; break; }
      if (step(action, false, policy)) { streak = 0; attempt = 0; }
      else {
        streak += 1;
        attempt += 1;
        if (streak >= maxRejections) { stop = 'stuck'; error = `player ${player} (${policy.id}): ${streak} rejected actions in a row (last ${String(action.type)}: ${lastRejection})`; break; }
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
    phase: queries.currentPhase(state),
    actions,
    rejected,
  };
  if (error !== undefined) result.error = error;
  if (opts.hash) result.hash = computeStateHash(state);
  if (trace) result.trace = trace;
  return { result, state };
}
