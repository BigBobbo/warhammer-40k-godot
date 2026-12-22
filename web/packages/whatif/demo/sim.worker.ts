// The demo's sim worker: registers the scenarios the page runs, then answers the pool.
import { registerScenario, startBrowserWorker } from '@w40k/sim/browser-worker';
import { createScenario } from '@w40k/sim/testing/mini-scenario';

registerScenario('mini', createScenario);
startBrowserWorker();
