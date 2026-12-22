// The engine context a recorded game replays with in engine mode: the real
// phase registry, the real core listeners (mission objective control at phase
// end / turn end), the recorded seats, Godot's test-seed RNG scheme when the
// recording used it (plan §2.3 rule 3; the counter starts where Godot's did),
// and every ported codex module registered on ctx.codex (Godot calls all its
// codex modules for every game; each one guards on its own faction), and the
// full ctx.data table set Godot has loaded (node-data.ts; parts.data overrides
// individual tables).

import { registerCodexModules } from '../codex/register.ts';
import { createContext, seatsFromState } from '../core/registry.ts';
import type { EngineContext } from '../core/registry.ts';
import { missionCoreHooks } from '../missions/hooks.ts';
import { CORE_TURN_ENDING_HOOKS } from '../phases/scoring/turn-end.ts';
import { SeedSource } from '../rng/seeds.ts';
import { nodeEngineData } from './node-data.ts';
import { engineRegistry } from './registry.ts';
import type { ReplaySource } from './source.ts';

export function engineContextFor(source: ReplaySource, parts: Partial<Parameters<typeof createContext>[0]> = {}): EngineContext {
  const seeds = source.rng ? new SeedSource({ testModeSeed: source.rng.testModeSeed, counter: source.rng.counter }) : new SeedSource();
  const { hooks, data, ...rest } = parts;
  return createContext({ registry: engineRegistry(), seats: seatsFromState(source.initialState), seeds, codex: registerCodexModules(), turnEndingHooks: CORE_TURN_ENDING_HOOKS, hooks: { ...missionCoreHooks(), ...(hooks ?? {}) }, data: { ...nodeEngineData(), ...(data ?? {}) }, ...rest });
}
