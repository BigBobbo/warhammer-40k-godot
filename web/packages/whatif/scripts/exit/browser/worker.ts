import './shims/process.ts';
import { registerScenario, startBrowserWorker } from '@w40k/sim/browser-worker';
import { createScenario } from '../scenario.ts';

registerScenario('exit', createScenario);
startBrowserWorker();
