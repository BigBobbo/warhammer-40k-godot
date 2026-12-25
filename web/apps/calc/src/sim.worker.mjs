// The what-if's play-out worker in the calc (one board, S6): the AI game scenario (AI4's driver, both seats) with the
// engine / AI data from the calc's own asset URLs (enginedata.mjs). Started by whatiftab.mjs's browser pool.
import { registerScenario, startBrowserWorker } from '@w40k/sim/browser-worker';
import { calcAiScenario } from './simscenario.mjs';

registerScenario('calc-ai', (options) => calcAiScenario(options ?? {}));
startBrowserWorker();
