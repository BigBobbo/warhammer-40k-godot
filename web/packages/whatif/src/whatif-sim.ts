// The what-if's sim worker (whatif-sim.ts; not "worker.ts": the calc ships exactly one assets/worker-*.js) for an app that mounts it (the Combat Calc, calc-embed.ts): answers the
// pool for two scenarios. options.dataUrl may name the bundled engine data ('bundled:',
// engine-data-bundled.ts), which this worker loads from its own chunks.
//   w40k  the 40k scenario, random legal play (w40k-scenario.ts; options.dataUrl)
//   ai    the same game played by AI4's AiDriver, both seats (@w40k/sim/ai-game-browser;
//         options.dataUrl + options.aiDataUrl)
import { registerScenario, startBrowserWorker } from '@w40k/sim/browser-worker';
import { createAiGameScenarioBrowser } from '@w40k/sim/ai-game-browser';
import type { AiGameBrowserOptions } from '@w40k/sim/ai-game-browser';
import { createScenario as create40k } from './w40k-scenario.ts';
import { bundledFetch } from './engine-data-bundled.ts';

registerScenario('w40k', (o) => create40k(o, bundledFetch));
registerScenario('ai', (o) => createAiGameScenarioBrowser(o as unknown as AiGameBrowserOptions, bundledFetch));
startBrowserWorker();
