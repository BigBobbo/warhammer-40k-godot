// The demo's sim worker: registers the scenarios the page runs, then answers the pool.
//   mini  the synthetic mini game (@w40k/sim testing)
//   exit  the 40k scenario of the Phase 4 exit harness (engine phases + random legal play),
//         engine data fetched from /engine-data/ (demo-data-plugin)
import { registerScenario, startBrowserWorker } from '@w40k/sim/browser-worker';
import { createScenario } from '@w40k/sim/testing/mini-scenario';
import { createScenario as create40k } from '../scripts/exit/scenario.ts';

registerScenario('mini', createScenario);
registerScenario('exit', create40k);
startBrowserWorker();
