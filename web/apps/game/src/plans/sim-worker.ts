// The Battle Simulator's Web Worker (@w40k/sim's browser executor): the plan-sim scenario (sim-scenario.ts) over the
// game's own engine tables and AI data, with the player's plans (localStorage, which a worker cannot read) passed in
// the scenario options as AiData.userPlans.
import { registerScenario, startBrowserWorker } from '@w40k/sim/browser-worker';
import { DRIVER } from '@w40k/sim/ai-game-browser';
import { fetchAiData, loadEngineTables } from '../ui/engine-data.ts';
import { PLAN_SIM_SCENARIO, createPlanSimScenario } from './sim-scenario.ts';

registerScenario(PLAN_SIM_SCENARIO, async (options) => {
  const o = (options ?? {}) as { userPlans?: Record<string, unknown>; maxSteps?: number };
  const [tables, aiData] = await Promise.all([loadEngineTables(), fetchAiData()]);
  return createPlanSimScenario({ data: tables as never, aiData: { ...aiData, userPlans: o.userPlans ?? {} }, driver: DRIVER, ...(o.maxSteps !== undefined ? { maxSteps: o.maxSteps } : {}) });
});
startBrowserWorker();
