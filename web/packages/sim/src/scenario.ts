// A Scenario is everything a play-out needs besides the state, the choice and
// the seed: how to build an engine context, the policies, and (optionally)
// the legal-action set and who acts. It is code, so it cannot cross a worker
// boundary: workers receive a ScenarioRef (JSON) and rebuild the scenario
// from a registered factory or a module.

import type { Action, EngineContext, State } from '@w40k/engine/core';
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
  /** Fresh policies for one play-out (fresh memory). `spec` is the run's policy option, scenario-defined JSON. */
  createPolicies(spec: JsonValue | undefined, streams: PolicyStreams): SeatPolicies;
  /** Legal actions for `player` (exposed to policies as view.legal()). */
  legalActions?(ctx: EngineContext, state: State, player: number): Action[];
  /** Who must act now. Default: meta.active_player. */
  actor?(ctx: EngineContext, state: State): number;
  /** Prepare the root state once per run before play-outs (e.g. migrate a save). Must be deterministic. */
  prepare?(state: State): State;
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
