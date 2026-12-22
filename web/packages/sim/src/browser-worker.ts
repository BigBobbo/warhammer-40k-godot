// Web Worker side (see browser.ts for how an app wires it).

import type { WorkerRequest } from './protocol.ts';
import { createWorkerHandler } from './worker-core.ts';

export { registerScenario } from './scenario.ts';

/** The global scope of a dedicated worker, as far as this module needs it. */
export interface WorkerScope {
  postMessage(msg: unknown): void;
  onmessage: ((e: MessageEvent) => void) | null;
}

/** Start answering pool requests in this worker (call after registerScenario). */
export function startBrowserWorker(scope: WorkerScope = self as unknown as WorkerScope): void {
  const handle = createWorkerHandler((reply) => scope.postMessage(reply));
  scope.onmessage = (e: MessageEvent) => {
    void handle(e.data as WorkerRequest);
  };
}
