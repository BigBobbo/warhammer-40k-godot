// Executors run a set of play-outs (options × seeds). Results are addressed by
// (option, seed index), never by arrival order, so the returned arrays are
// identical whatever the executor, the worker count or the scheduling:
// deterministic sharding.

import type { State } from '@w40k/engine/core';
import type { JsonValue } from './json.ts';
import { runPlayout } from './run.ts';
import type { Choice, PlayoutOptions, PlayoutResult } from './run.ts';
import { isScenarioRef, resolveScenario } from './scenario.ts';
import type { Scenario, ScenarioRef } from './scenario.ts';

export interface RunSpec {
  /** A Scenario object works in-process only; worker pools need a ScenarioRef. */
  scenario: Scenario | ScenarioRef;
  policy?: JsonValue;
  state: State;
  /** One entry per option; null = no choice (plain play-out of the root state). */
  choices: ReadonlyArray<Choice | null>;
  seeds: readonly number[];
  opts: PlayoutOptions;
}

/**
 * Called after each finished shard with the results so far
 * (results[option][seedIndex], undefined where a play-out has not run yet).
 */
export type Progress = (done: number, total: number, results: ReadonlyArray<ReadonlyArray<PlayoutResult | undefined>>) => void;

export interface Executor {
  /** Worker count (1 for in-process). */
  readonly size: number;
  /** results[option][seedIndex]. */
  run(spec: RunSpec, progress?: Progress): Promise<PlayoutResult[][]>;
  close(): Promise<void>;
  /** Timing of the last finished run (worker pools; null before the first run). */
  lastRunStats?(): RunStats | null;
}

/**
 * Where a pool run's wall time went (ms). Per worker: `compute` (inside runShard), `wait` (a
 * shard waiting for the run's scenario: module import + engine data on the worker's first run),
 * the rest of the worker's time is idle / messaging (the pool posting load + shards, structured
 * cloning of the root state and the results, the main thread placing them). `main`: time the
 * pool's thread spent handling replies (placing results, progress callbacks).
 */
export interface RunStats {
  workers: number;
  shards: number;
  wall: number;
  main: number;
  perWorker: Array<{ shards: number; compute: number; wait: number }>;
}

export interface Shard {
  id: number;
  option: number;
  /** Seed indices [start, end). */
  start: number;
  end: number;
}

/**
 * Split options × n seeds into shards of at most `chunk` play-outs. Shards go
 * round-robin over options (chunk 0 of every option, then chunk 1, ...) so a
 * partial run already covers every option evenly.
 */
export function planShards(options: number, n: number, chunk: number): Shard[] {
  const size = Math.max(1, Math.floor(chunk));
  const out: Shard[] = [];
  for (let start = 0; start < n; start += size) {
    for (let option = 0; option < options; option++) out.push({ id: out.length, option, start, end: Math.min(n, start + size) });
  }
  return out;
}

/**
 * planShards with GUIDED sizes (pools, when no chunk is given): each option's
 * seeds are cut into shards of min(chunk, ceil(remaining * options / (2 *
 * workers))) play-outs, at least 1, so they shrink as a run ends and the last
 * shards are single play-outs: the workers finish together instead of idling
 * behind one long shard (the scheduling tail). Same order as planShards (round
 * k of every option, then round k + 1); each option's sizes are the same, so
 * the rounds line up. Results are addressed by (option, seed index), so the
 * output does not depend on the plan.
 */
export function planGuidedShards(options: number, n: number, chunk: number, workers: number): Shard[] {
  const cap = Math.max(1, Math.floor(chunk));
  const sizes: number[] = [];
  for (let left = n; left > 0; ) {
    const s = Math.min(cap, left, Math.max(1, Math.ceil((left * options) / (2 * Math.max(1, workers)))));
    sizes.push(s);
    left -= s;
  }
  const out: Shard[] = [];
  let start = 0;
  for (const size of sizes) {
    for (let option = 0; option < options; option++) out.push({ id: out.length, option, start, end: start + size });
    start += size;
  }
  return out;
}

/** A default chunk: ~8 shards per worker for load balance, between 1 and 25 play-outs each. */
export function defaultChunk(total: number, workers: number): number {
  return Math.max(1, Math.min(25, Math.ceil(total / Math.max(1, workers * 8))));
}

/** Run one shard (used by the in-process executor and by every worker). */
export function runShard(scenario: Scenario, spec: Omit<RunSpec, 'scenario'>, shard: Pick<Shard, 'option' | 'start' | 'end'>): PlayoutResult[] {
  const choice = spec.choices[shard.option] ?? null;
  const out: PlayoutResult[] = [];
  for (let i = shard.start; i < shard.end; i++) out.push(runPlayout(scenario, spec.state, choice, spec.seeds[i], i, spec.policy, spec.opts));
  return out;
}

export function emptyResults(options: number, n: number): PlayoutResult[][] {
  return Array.from({ length: options }, () => new Array<PlayoutResult>(n));
}

/** Runs everything in the calling thread, shard by shard (blocks it: use a pool in a browser UI). */
export function inProcessExecutor(opts: { chunk?: number } = {}): Executor {
  return {
    size: 1,
    async run(spec, progress) {
      const scenario = isScenarioRef(spec.scenario) ? await resolveScenario(spec.scenario) : spec.scenario;
      const state = scenario.prepare ? scenario.prepare(spec.state) : spec.state;
      const n = spec.seeds.length;
      const shards = planShards(spec.choices.length, n, opts.chunk ?? defaultChunk(n * spec.choices.length, 1));
      const results = emptyResults(spec.choices.length, n);
      let done = 0;
      for (const sh of shards) {
        const rs = runShard(scenario, { ...spec, state }, sh);
        for (const r of rs) results[sh.option][r.index] = r;
        done += 1;
        progress?.(done, shards.length, results);
      }
      return results;
    },
    async close() {},
  };
}
