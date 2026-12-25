// A Scenario is everything a play-out needs besides the state, the choice and
// the seed: how to build an engine context, the policies, and (optionally)
// the legal-action set and who acts. It is code, so it cannot cross a worker
// boundary: workers receive a ScenarioRef (JSON) and rebuild the scenario
// from a registered factory or a module.

import type { Action, DispatchObserver, DispatchResult, EngineContext, State } from '@w40k/engine/core';
import type { JsonValue } from './json.ts';
import type { SeatPolicies } from './policy.ts';
import type { KeyedSeedSource } from './seeds.ts';

/** Per-play-out random streams handed to createPolicies. */
export interface PolicyStreams {
  /** The play-out's seed. */
  readonly seed: number;
  /** A seat's long-lived AI noise seed (seeds.aiSeed). */
  aiSeed(player: number): number;
}

export interface Scenario {
  readonly id: string;
  /**
   * A fresh engine context for ONE play-out (per-context caches never leak
   * between play-outs). It must use `seeds` as ctx.seeds: that is what makes
   * play-outs reproducible and options comparable.
   */
  createContext(seeds: KeyedSeedSource, state: State): EngineContext;
  /** Fresh policies for one play-out (fresh memory). `spec` is the run's policy option, scenario-defined JSON. Required unless `drive` is given. */
  createPolicies?(spec: JsonValue | undefined, streams: PolicyStreams): SeatPolicies;
  /**
   * Driver mode (instead of policies): a driver that owns the game loop and
   * dispatch, as the AI4 AiDriver does (one step may submit several actions:
   * move chains, fallbacks, reactive answers). It must submit EVERY action
   * through env.dispatch (keyed dice, counting, trace, horizon). Return when
   * the game is over or the driver has nothing to do (e.g. "idle"); the
   * play-out then ends "game_end", or "stuck" with the returned value in the
   * error. env.dispatch throws to unwind the driver at the horizon or the
   * action budget: let it propagate.
   */
  drive?(env: DriveEnv): string | void;
  /** Legal actions for `player` (exposed to policies as view.legal()). */
  legalActions?(ctx: EngineContext, state: State, player: number): Action[];
  /** Who must act now. Default: meta.active_player. */
  actor?(ctx: EngineContext, state: State): number;
  /**
   * How a play-out enters the game when opts.startPhase is set (default: core
   * startPhase, entering meta.phase with no exit step). A root rebuilt just
   * before a Godot phase change completes the running phase instead
   * (@w40k/engine/replay completeCurrentPhase), as Godot did.
   */
  start?(ctx: EngineContext, state: State, observer?: DispatchObserver): void;
  /**
   * An option's actions are the user's own decisions, checked by the what-if builder with every seat
   * human (the legal-actions scenario). While the run enters the phase and applies them, `held` is
   * true: a scenario with AI seats plays them as human then, so no AI decider answers a stratagem
   * window or a decision the option answers itself (else the option's first action is refused:
   * "No stratagem window is waiting for a decision"). Called with false once they are applied; the
   * AI plays on from there. Not called for a play-out without an option (the baseline).
   */
  holdAi?(ctx: EngineContext, held: boolean): void;
  /** Called with the live state right before every dispatch (Godot's UI writes, e.g. token-loadout stamping). */
  beforeDispatch?(state: State): void;
  /** Prepare the root state once per run before play-outs (e.g. migrate a save). Must be deterministic. */
  prepare?(state: State): State;
}

/** What a driver-mode scenario gets for one play-out. */
export interface DriveEnv {
  readonly ctx: EngineContext;
  /** The live play-out state (the driver plays on it). */
  readonly state: State;
  readonly seed: number;
  /** The run's policy spec (scenario-defined JSON), e.g. per-seat AI profiles. */
  readonly policy: JsonValue | undefined;
  /** A seat's AI noise seed (setAiSeed). */
  aiSeed(player: number): number;
  /** The engine dispatch to use for every action (rejections are NOT undone: engine / Godot semantics). */
  dispatch(action: Action): DispatchResult;
  /** True once the play-out is over (game end, horizon, budget): a driver loop may check it between steps. */
  stopped(): boolean;
  /**
   * The run asked for startPhase (a game that has not started): the driver must
   * enter meta.phase itself (AiDriver.start()). Entry draws are keyed to the
   * entry stream of the current position.
   */
  readonly startPhase: boolean;
}

/** Builds a scenario from JSON options. */
export type ScenarioFactory = (options: JsonValue | undefined) => Scenario | Promise<Scenario>;

/**
 * A serialisable reference to a scenario: a registered factory id (see
 * registerScenario; the browser worker needs this: bundlers cannot follow a
 * runtime import()), or a module URL whose `export` (default
 * "createScenario") is a ScenarioFactory.
 */
export interface ScenarioRef {
  id?: string;
  module?: string;
  export?: string;
  options?: JsonValue;
}

const factories = new Map<string, ScenarioFactory>();

/** Register a scenario factory under an id (in the main thread for in-process runs, and in every worker). */
export function registerScenario(id: string, factory: ScenarioFactory): void {
  factories.set(id, factory);
}

export function isScenarioRef(x: unknown): x is ScenarioRef {
  return typeof x === 'object' && x !== null && !('createContext' in x) && ('id' in x || 'module' in x);
}

const cache = new Map<string, Promise<Scenario>>();

/** Resolve a ref to a Scenario (cached per ref). */
export function resolveScenario(ref: ScenarioRef): Promise<Scenario> {
  const key = JSON.stringify([ref.id ?? null, ref.module ?? null, ref.export ?? null, ref.options ?? null]);
  let p = cache.get(key);
  if (p === undefined) {
    p = load(ref);
    cache.set(key, p);
    p.catch(() => cache.delete(key));
  }
  return p;
}

async function load(ref: ScenarioRef): Promise<Scenario> {
  if (ref.id !== undefined && factories.has(ref.id)) return (factories.get(ref.id) as ScenarioFactory)(ref.options);
  if (ref.module !== undefined) {
    const mod = (await import(/* @vite-ignore */ ref.module)) as Record<string, unknown>;
    const name = ref.export ?? 'createScenario';
    const f = mod[name];
    if (typeof f !== 'function') throw new Error(`scenario module ${ref.module} has no function export "${name}"`);
    return (f as ScenarioFactory)(ref.options);
  }
  throw new Error(`scenario ${ref.id ?? '?'} is not registered and the ref has no module`);
}
