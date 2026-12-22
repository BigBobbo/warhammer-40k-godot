// Browser executor: a pool of Web Workers. The app owns the worker script
// (bundlers must see it), which registers its scenarios and starts the
// handler:
//
//   // sim.worker.ts (in the app)
//   import { registerScenario, startBrowserWorker } from '@w40k/sim/browser-worker';
//   import { createGameScenario } from './scenario.ts';
//   registerScenario('w40k', createGameScenario);
//   startBrowserWorker();
//
//   // main thread
//   import { createBrowserPool } from '@w40k/sim/browser';
//   const pool = createBrowserPool({
//     createWorker: () => new Worker(new URL('./sim.worker.ts', import.meta.url), { type: 'module' }),
//   });
//   const report = await branch(state, options, { scenario: { id: 'w40k' }, n: 200, seeds: { base: 1 }, executor: pool });

import type { Executor } from './executor.ts';
import { createPool } from './pool.ts';
import type { WorkerReply } from './protocol.ts';

export interface BrowserPoolOptions {
  createWorker: (index: number) => Worker;
  /** Default: navigator.hardwareConcurrency - 1 (leave a core for the UI), at least 1. */
  size?: number;
  chunk?: number;
}

export function defaultBrowserWorkerCount(): number {
  const hc = typeof navigator !== 'undefined' && typeof navigator.hardwareConcurrency === 'number' ? navigator.hardwareConcurrency : 2;
  return Math.max(1, hc - 1);
}

export function createBrowserPool(opts: BrowserPoolOptions): Executor {
  return createPool({
    size: opts.size ?? defaultBrowserWorkerCount(),
    chunk: opts.chunk,
    spawn(i) {
      const w = opts.createWorker(i);
      return {
        post: (msg) => w.postMessage(msg),
        listen(onMessage, onError) {
          w.onmessage = (e: MessageEvent) => onMessage(e.data as WorkerReply);
          w.onerror = (e: ErrorEvent) => onError(new Error(`sim worker error: ${e.message}`));
          w.onmessageerror = () => onError(new Error('sim worker: message could not be deserialised'));
        },
        terminate: () => w.terminate(),
      };
    },
  });
}
