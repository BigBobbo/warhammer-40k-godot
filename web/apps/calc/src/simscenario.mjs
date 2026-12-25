// The AI game scenario (AI4's driver on both seats) for the calc's what-if (one board, S6): the same game as
// @w40k/sim/ai-game-browser, built here from the engine / AI data at the calc's own asset URLs (enginedata.mjs).
// (Not ai-game-browser itself: its optional Godot loadout stamping imports @w40k/engine/replay, whose Node data
// paths do not belong in the calc's bundle.) Used by the page (whatiftab.mjs) and the sim worker (sim.worker.mjs).
import { aiDataFrom } from '@w40k/ai/data';
import { AiDriver } from '@w40k/ai/driver/loop';
import { installAi } from '@w40k/ai/driver/install';
import { AiDecider } from '@w40k/ai/reactive/decider';
import { AiWindowDecider } from '@w40k/ai/reactive/window-decider';
import { createAiGameScenarioFrom } from '@w40k/sim/ai-game-core';
import { loadEngineData } from '@w40k/sim/game';
import { dataFetch } from './enginedata.mjs';

const DRIVER = { AiDriver, AiWindowDecider, AiDecider, installAi };

/** The AI game scenario on the calc's data (options: @w40k/sim AiGameOptions, e.g. maxSteps). */
export async function calcAiScenario(options = {}) {
  const [data, aiJson] = await Promise.all([
    loadEngineData('', dataFetch),
    dataFetch('ai-data').then(async (r) => {
      if (!r.ok) throw new Error(`ai data: ${r.status}`);
      return r.json();
    }),
  ]);
  return createAiGameScenarioFrom({ ...options, id: options.id ?? 'calc-ai', data, aiData: aiDataFrom(aiJson), driver: DRIVER, stamp: null });
}
