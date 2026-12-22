// The engine context a recorded game replays with in engine mode: the real
// phase registry, the real core listeners (mission objective control at phase
// end / turn end), the recorded seats, and Godot's test-seed RNG scheme when
// the recording used it (plan §2.3 rule 3; the counter starts where Godot's did).

import { createContext, seatsFromState } from '../core/registry.ts';
import type { EngineContext } from '../core/registry.ts';
import { missionCoreHooks } from '../missions/hooks.ts';
import { SeedSource } from '../rng/seeds.ts';
import { engineRegistry } from './registry.ts';
import type { ReplaySource } from './source.ts';

export function engineContextFor(source: ReplaySource, parts: Partial<Parameters<typeof createContext>[0]> = {}): EngineContext {
  const seeds = source.rng ? new SeedSource({ testModeSeed: source.rng.testModeSeed, counter: source.rng.counter }) : new SeedSource();
  const { hooks, ...rest } = parts;
  return createContext({ registry: engineRegistry(), seats: seatsFromState(source.initialState), seeds, hooks: { ...missionCoreHooks(), ...(hooks ?? {}) }, ...rest });
}
