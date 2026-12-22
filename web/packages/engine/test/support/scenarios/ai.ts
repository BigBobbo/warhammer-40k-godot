// The AIPlayer seats of a Godot scenario, played by AI4's driver (@w40k/ai:
// AiDriver = AIPlayer._evaluate_and_act as a synchronous loop, AiWindowDecider
// = the AI's stratagem-window answers, AiDecider installed by the driver for
// in-action decisions). The harness (harness.ts) gives the AI one evaluation
// per AIPlayer action delay of every wait step, so a scenario that waits for
// the AI to play sees the AI act as it did in Godot.
//
// Godot's AIDecisionMaker RNG is randomize()d in a scenario run (only replay
// bundles seed it); here it is seeded with the scenario's rng_seed (else 0) so
// the run is deterministic.

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AiDriver } from '@w40k/ai/driver/loop';
import { AiWindowDecider } from '@w40k/ai/reactive/window-decider';
import { aiDataFrom, configLayers } from '@w40k/ai/data';
import { createAiMemory } from '@w40k/ai/memory';
import { loadConfigOverrides } from '@w40k/ai/params';
import { setAiSeed } from '@w40k/ai/rng';
import type { EngineContext, State } from '../../../src/core/index.ts';
import { GENERATED_DIR } from '../../../src/data/build.ts';
import { nodeLoadoutContext } from '../../../src/replay/godot-ui-effects.ts';
import type { ScenarioAi, ScenarioAiFactory } from './harness.ts';

let cache: { data: ReturnType<typeof aiDataFrom>; abilityEffects: any } | null = null;

function tables(): NonNullable<typeof cache> {
  if (cache === null) {
    const aiDir = dirname(fileURLToPath(import.meta.resolve('@w40k/ai/data')));
    cache = {
      data: aiDataFrom(JSON.parse(readFileSync(join(aiDir, 'data', 'generated', 'ai-data.json'), 'utf8'))),
      abilityEffects: JSON.parse(readFileSync(GENERATED_DIR + 'abilities-tables.json', 'utf8')).ABILITY_EFFECTS,
    };
  }
  return cache;
}

/** An AIPlayer for the seats meta.game_config makes AI (ctx.seats), seeded with `seed`. */
export function aiSeats(seed: number, trace?: (action: { [k: string]: any }, result: { success: boolean; error?: string }) => void): ScenarioAiFactory {
  return (ctx: EngineContext, state: State): ScenarioAi => {
    const { data, abilityEffects } = tables();
    const loadout = nodeLoadoutContext();
    const mem = createAiMemory();
    loadConfigOverrides(mem, configLayers(data));
    setAiSeed(mem, seed);
    ctx.windowDecider = new AiWindowDecider({ mem, data, abilityEffects, loadout, engine: ctx });
    const driver = new AiDriver({ engine: ctx, state, mem, data, abilityEffects, loadout, ...(trace ? { onSubmit: (a, r) => trace(a, r as never) } : {}) });
    return {
      tick(evaluations: number): void {
        for (let i = 0; i < evaluations; i++) {
          driver.drainDeferred();
          const o = driver.evaluateAndAct();
          if (o === 'game_over') return;
        }
        driver.drainDeferred();
      },
    };
  };
}
