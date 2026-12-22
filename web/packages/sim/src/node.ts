// Node executor: a pool of worker_threads running src/node-worker.ts.

import { availableParallelism } from 'node:os';
import { Worker } from 'node:worker_threads';
import type { Executor } from './executor.ts';
import { createPool } from './pool.ts';
import type { Endpoint } from './pool.ts';
import type { WorkerReply } from './protocol.ts';

export interface NodePoolOptions {
  /** Worker count (default: available parallelism). */
  size?: number;
  /** Play-outs per shard. */
  chunk?: number;
  /**
   * Module URLs every worker imports before its first request: they register
   * scenario factories (registerScenario) for ScenarioRefs given by id.
   */
  setup?: string[];
}

export function defaultWorkerCount(): number {
  return Math.max(1, availableParallelism());
}

function nodeEndpoint(setup: string[]): Endpoint {
  const w = new Worker(new URL('./node-worker.ts', import.meta.url), { workerData: { setup } });
  return {
    post: (msg) => w.postMessage(msg),
    listen(onMessage, onError) {
      w.on('message', (m) => onMessage(m as WorkerReply));
      w.on('error', onError);
      w.on('exit', (code) => {
        if (code !== 0) onError(new Error(`sim worker exited with code ${code}`));
      });
    },
    terminate: () => w.terminate(),
  };
}

export function createNodePool(opts: NodePoolOptions = {}): Executor {
  const setup = opts.setup ?? [];
  return createPool({ size: opts.size ?? defaultWorkerCount(), chunk: opts.chunk, spawn: () => nodeEndpoint(setup) });
}
