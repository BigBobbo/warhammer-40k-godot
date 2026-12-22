// worker_threads entry (spawned by createNodePool).

import { parentPort, workerData } from 'node:worker_threads';
import type { WorkerRequest } from './protocol.ts';
import { createWorkerHandler } from './worker-core.ts';

const port = parentPort;
if (port === null) throw new Error('node-worker.ts must run in a worker thread');

const setup = ((workerData as { setup?: string[] } | null)?.setup ?? []).slice();
const ready = (async () => {
  for (const m of setup) await import(m);
})();

const handle = createWorkerHandler((reply) => port.postMessage(reply));
port.on('message', (msg) => {
  void ready.then(() => handle(msg as WorkerRequest));
});
