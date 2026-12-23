// The AIPlayer seats of a Godot scenario, played by AI4's driver (@w40k/ai) and
// plugged into the engine scenario harness (ScenarioAiFactory): the same wiring
// as packages/sim/test/support/scenarios-ai.ts (AiDriver + AiWindowDecider, one
// evaluation per AIPlayer action delay of a wait step, seeded with the
// scenario's rng_seed). Used by scripts/run-all.ts for needs_ai scenarios. When
// AI4's @w40k/ai/seat (AiSeatHost / LocalGame) lands, the browser host plays
// its AI seats through that instead.

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AiDriver } from '@w40k/ai/driver/loop';
import { AiWindowDecider } from '@w40k/ai/reactive/window-decider';
import { aiDataFrom, configLayers } from '@w40k/ai/data';
import { createAiMemory } from '@w40k/ai/memory';
import { loadConfigOverrides } from '@w40k/ai/params';
import { setAiSeed } from '@w40k/ai/rng';
import type { EngineContext, State } from '@w40k/engine/core';
import { nodeLoadoutContext } from '@w40k/engine/replay';
import type { ScenarioAi, ScenarioAiFactory } from '@w40k/engine/testing/scenarios';

type Tables = { data: ReturnType<typeof aiDataFrom>; abilityEffects: unknown };
let cache: Tables | null = null;

function tables(): Tables {
  if (cache === null) {
    const aiDir = dirname(fileURLToPath(import.meta.resolve('@w40k/ai/data')));
    const engineData = dirname(fileURLToPath(import.meta.resolve('@w40k/engine/data')));
    cache = {
      data: aiDataFrom(JSON.parse(readFileSync(join(aiDir, 'data', 'generated', 'ai-data.json'), 'utf8'))),
      abilityEffects: JSON.parse(readFileSync(join(engineData, 'generated', 'abilities-tables.json'), 'utf8')).ABILITY_EFFECTS,
    };
  }
  return cache;
}

/** AIPlayer for the seats meta.game_config makes AI (ctx.seats), seeded with `seed`. */
export function aiSeats(seed: number): ScenarioAiFactory {
  return (ctx: EngineContext, state: State): ScenarioAi => {
    const { data, abilityEffects } = tables();
    const loadout = nodeLoadoutContext();
    const mem = createAiMemory();
    loadConfigOverrides(mem, configLayers(data));
    setAiSeed(mem, seed);
    ctx.windowDecider = new AiWindowDecider({ mem, data, abilityEffects: abilityEffects as never, loadout, engine: ctx });
    const driver = new AiDriver({ engine: ctx, state, mem, data, abilityEffects: abilityEffects as never, loadout });
    return {
      tick(evaluations: number): void {
        for (let i = 0; i < evaluations; i++) {
          driver.drainDeferred();
          if (driver.evaluateAndAct() === 'game_over') return;
        }
        driver.drainDeferred();
      },
    };
  };
}
