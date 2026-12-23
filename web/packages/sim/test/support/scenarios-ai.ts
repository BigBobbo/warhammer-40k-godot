// The AIPlayer seats of a Godot scenario (40k/tests/scenarios), played by AI4's
// driver (@w40k/ai: AiDriver = AIPlayer._evaluate_and_act as a synchronous
// loop, AiWindowDecider = the AI's stratagem-window answers, AiDecider
// installed by the driver for in-action decisions), plugged into the engine's
// scenario harness (@w40k/engine/testing/scenarios). The harness gives the AI
// one evaluation per AIPlayer action delay of every wait step, so a scenario
// that waits for the AI to play sees the AI act as in Godot.
//
// Godot's AIDecisionMaker RNG is randomize()d in a scenario run (only replay
// bundles seed it); here it is seeded with the scenario's rng_seed (else 0)
// so the run is deterministic.

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AiDriver } from '@w40k/ai/driver/loop';
import { AiWindowDecider } from '@w40k/ai/reactive/window-decider';
import { aiDataFrom, configLayers } from '@w40k/ai/data';
import { createAiMemory } from '@w40k/ai/memory';
import type { AbilityEffectsTable } from '@w40k/ai/eval/abilities';
import { loadConfigOverrides } from '@w40k/ai/params';
import { setAiSeed } from '@w40k/ai/rng';
import { dispatch } from '@w40k/engine/core';
import type { Action, EngineContext, State } from '@w40k/engine/core';
import { nodeLoadoutContext } from '@w40k/engine/replay';
import type { ScenarioAi, ScenarioAiFactory, ScenarioAiHooks } from '@w40k/engine/testing/scenarios';

let cache: { data: ReturnType<typeof aiDataFrom>; abilityEffects: AbilityEffectsTable } | null = null;

function tables(): NonNullable<typeof cache> {
  if (cache === null) {
    const aiDir = dirname(fileURLToPath(import.meta.resolve('@w40k/ai/data')));
    const engineData = dirname(fileURLToPath(import.meta.resolve('@w40k/engine/data')));
    cache = {
      data: aiDataFrom(JSON.parse(readFileSync(join(aiDir, 'data', 'generated', 'ai-data.json'), 'utf8'))),
      abilityEffects: (JSON.parse(readFileSync(join(engineData, 'generated', 'abilities-tables.json'), 'utf8')) as { ABILITY_EFFECTS: AbilityEffectsTable }).ABILITY_EFFECTS,
    };
  }
  return cache;
}

export type SubmitTrace = (action: { [k: string]: unknown }, result: { success: boolean; error?: string }) => void;

/** An AIPlayer for the seats meta.game_config makes AI (ctx.seats), seeded with `seed`. */
export function aiSeats(seed: number, trace?: SubmitTrace): ScenarioAiFactory {
  return (ctx: EngineContext, state: State, hooks?: ScenarioAiHooks): ScenarioAi => {
    const { data, abilityEffects } = tables();
    const loadout = nodeLoadoutContext();
    const mem = createAiMemory();
    loadConfigOverrides(mem, configLayers(data));
    setAiSeed(mem, seed);
    ctx.windowDecider = new AiWindowDecider({ mem, data, abilityEffects, loadout, engine: ctx });
    // The harness's Game Log hears every AI dispatch (hooks.dispatched; Z1), as in game-test's ai-seats.ts.
    const driver = new AiDriver({
      engine: ctx, state, mem, data, abilityEffects, loadout,
      // AllocationGroupOverlay's auto mode rolls an AI defender's saves at Done (the harness's savesDone), not AIPlayer.
      uiRollsDefenderSaves: true,
      ...(trace ? { onSubmit: (a, r) => trace(a, r as never) } : {}),
      ...(hooks ? { dispatch: (a: Action) => { const r = dispatch(ctx, state, a); hooks.dispatched(r); return r; } } : {}),
    });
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
