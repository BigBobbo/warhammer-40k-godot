// The AI-played real game in a browser Web Worker (or any host without a
// file system): the engine's ctx.data tables and the AI data are fetched
// from URLs, AI4's driver is imported statically (a bundler cannot follow the
// run-time specifiers of ai-game.ts). Register it in the worker:
//   registerScenario('ai', (o) => createScenario(o))   // o: { dataUrl, aiDataUrl, ...AiGameOptions }
// The page's scenarioRef: { id: 'ai', options: { dataUrl: '/engine-data/', aiDataUrl: '/ai-data/ai-data.json' } }.

import { aiDataFrom } from '@w40k/ai/data';
import { AiDriver } from '@w40k/ai/driver/loop';
import { installAi } from '@w40k/ai/driver/install';
import { AiDecider } from '@w40k/ai/reactive/decider';
import { AiWindowDecider } from '@w40k/ai/reactive/window-decider';
import { createAiGameScenarioFrom } from './ai-game-core.ts';
import type { AiGameOptions, DriverModules } from './ai-game-core.ts';
import { loadEngineData } from './game.ts';
import type { Scenario } from './scenario.ts';

export interface AiGameBrowserOptions extends AiGameOptions {
  /** URL prefix serving the engine's generated data files (loadEngineData). */
  dataUrl: string;
  /** URL of @w40k/ai's generated ai-data.json. */
  aiDataUrl: string;
}

export const DRIVER: DriverModules = { AiDriver, AiWindowDecider, AiDecider, installAi } as unknown as DriverModules;

export async function createAiGameScenarioBrowser(o: AiGameBrowserOptions, fetchFn: (url: string) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }> = (u) => fetch(u)): Promise<Scenario> {
  const [data, aiJson] = await Promise.all([
    loadEngineData(o.dataUrl, fetchFn),
    fetchFn(o.aiDataUrl).then(async (r) => {
      if (!r.ok) throw new Error(`ai data: ${o.aiDataUrl} -> ${r.status}`);
      return r.json();
    }),
  ]);
  const stamp = o.stampLoadout ? ((await import('@w40k/engine/replay')) as { applyTokenLoadoutStamping(s: unknown): unknown }).applyTokenLoadoutStamping : null;
  return createAiGameScenarioFrom({ ...o, data, aiData: aiDataFrom(aiJson as never), driver: DRIVER, stamp });
}

/** ScenarioRef target (options: AiGameBrowserOptions). */
export function createScenario(options?: unknown): Promise<Scenario> {
  return createAiGameScenarioBrowser((options ?? {}) as AiGameBrowserOptions);
}
