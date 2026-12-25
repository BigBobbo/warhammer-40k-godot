// A worker pool over any message endpoint (worker_threads Worker, Web Worker,
// or an in-thread fake for tests). Scheduling is dynamic (an idle worker
// takes the next shard) but results are placed by (option, seed index), so
// the output does not depend on the worker count or on timing.

import { defaultChunk, emptyResults, planGuidedShards, planShards } from './executor.ts';
import type { Executor, Progress, RunSpec, RunStats, Shard } from './executor.ts';
import type { WorkerReply, WorkerRequest } from './protocol.ts';
import type { PlayoutResult } from './run.ts';
import { isScenarioRef } from './scenario.ts';

/** One worker as the pool sees it. */
export interface Endpoint {
  post(msg: WorkerRequest): void;
  listen(onMessage: (msg: WorkerReply) => void, onError: (err: Error) => void): void;
  terminate(): Promise<unknown> | void;
}

export interface PoolOptions {
  size: number;
  spawn(index: number): Endpoint;
  /** Play-outs per shard (default: defaultChunk). */
  chunk?: number;
}

interface Slot {
  ep: Endpoint;
  loaded: number;
  busy: Shard | null;
  index: number;
}

const now = (): number => (globalThis as { performance?: { now(): number } }).performance?.now() ?? Date.now();

export function createPool(opts: PoolOptions): Executor {
  if (!Number.isInteger(opts.size) || opts.size < 1) throw new Error(`pool size must be a positive integer, got ${opts.size}`);
  let slots: Slot[] | null = null;
  let nextRunId = 1;
  let chain: Promise<unknown> = Promise.resolve();
  // The run in flight (one at a time; later runs queue on `chain`).
  let onReply: ((slot: Slot, msg: WorkerReply) => void) | null = null;
  let onFail: ((err: Error) => void) | null = null;
  let closed = false;
  let lastStats: RunStats | null = null;

  const ensure = (): Slot[] => {
    if (slots) return slots;
    slots = [];
    for (let i = 0; i < opts.size; i++) {
      const slot: Slot = { ep: opts.spawn(i), loaded: 0, busy: null, index: i };
      slot.ep.listen(
        (msg) => onReply?.(slot, msg),
        (err) => onFail?.(err),
      );
      slots.push(slot);
    }
    return slots;
  };

  const runOne = (spec: RunSpec, progress?: Progress): Promise<PlayoutResult[][]> =>
    new Promise<PlayoutResult[][]>((resolve, reject) => {
      if (closed) throw new Error('pool is closed');
      if (!isScenarioRef(spec.scenario)) throw new Error('a worker pool needs spec.scenario to be a ScenarioRef ({id} or {module}), not a Scenario object');
      const scenario = spec.scenario;
      const all = ensure();
      const runId = nextRunId++;
      const n = spec.seeds.length;
      const options = spec.choices.length;
      // An explicit chunk keeps fixed-size shards; the default plan is guided (shrinking shards: no idle tail).
      const shards = opts.chunk !== undefined ? planShards(options, n, opts.chunk) : planGuidedShards(options, n, defaultChunk(n * options, all.length), all.length);
      const results = emptyResults(options, n);
      let next = 0;
      let done = 0;
      let failed = false;
      const t0 = now();
      const stats: RunStats = { workers: all.length, shards: shards.length, wall: 0, main: 0, perWorker: all.map(() => ({ shards: 0, compute: 0, wait: 0 })) };

      const finish = (err: Error | null): void => {
        stats.wall = now() - t0;
        if (!err) lastStats = stats;
        onReply = null;
        onFail = null;
        for (const s of all) {
          if (s.loaded === runId) s.ep.post({ t: 'drop', runId });
          s.busy = null;
        }
        if (err) reject(err);
        else resolve(results);
      };
      const feed = (slot: Slot): void => {
        if (failed || next >= shards.length) return;
        const sh = shards[next++];
        if (slot.loaded !== runId) {
          slot.ep.post({ t: 'load', runId, scenario, policy: spec.policy, state: spec.state, choices: spec.choices.slice(), seeds: spec.seeds.slice(), opts: spec.opts });
          slot.loaded = runId;
        }
        slot.busy = sh;
        slot.ep.post({ t: 'shard', runId, shardId: sh.id, option: sh.option, start: sh.start, end: sh.end });
      };

      onReply = (slot, msg) => {
        if (msg.runId !== runId || failed) return;
        if (msg.t === 'fail') {
          failed = true;
          finish(new Error(`worker failed on shard ${msg.shardId}: ${msg.message}`));
          return;
        }
        const m0 = now();
        for (const r of msg.results) results[msg.option][r.index] = r;
        const w = stats.perWorker[slot.index];
        w.shards += 1;
        if (msg.ms) {
          w.compute += msg.ms.compute;
          w.wait += msg.ms.wait;
        }
        slot.busy = null;
        done += 1;
        progress?.(done, shards.length, results);
        stats.main += now() - m0;
        if (done === shards.length) finish(null);
        else feed(slot);
      };
      onFail = (err) => {
        if (failed) return;
        failed = true;
        finish(err);
      };

      if (shards.length === 0) {
        finish(null);
        return;
      }
      for (const s of all) feed(s);
    });

  return {
    size: opts.size,
    run(spec, progress) {
      const p = chain.then(() => runOne(spec, progress));
      chain = p.catch(() => {});
      return p;
    },
    lastRunStats: () => lastStats,
    async close() {
      closed = true;
      await chain;
      if (slots) await Promise.all(slots.map((s) => s.ep.terminate()));
      slots = null;
    },
  };
}
