// Messages between a pool and its workers (structured-clone safe: plain JSON
// plus the state object).

import type { State } from '@w40k/engine/core';
import type { JsonValue } from './json.ts';
import type { Choice, PlayoutOptions, PlayoutResult } from './run.ts';
import type { ScenarioRef } from './scenario.ts';

export type WorkerRequest =
  /** Everything a run's shards share; sent once per worker per run. */
  | { t: 'load'; runId: number; scenario: ScenarioRef; policy?: JsonValue; state: State; choices: Array<Choice | null>; seeds: number[]; opts: PlayoutOptions }
  | { t: 'shard'; runId: number; shardId: number; option: number; start: number; end: number }
  | { t: 'drop'; runId: number };

export type WorkerReply =
  | { t: 'done'; runId: number; shardId: number; option: number; results: PlayoutResult[]; ms?: ShardTiming }
  | { t: 'fail'; runId: number; shardId: number; message: string };

/** Worker-side timing of one shard (ms): waiting for the run's scenario (first shard: module import + data), and computing the play-outs. */
export interface ShardTiming {
  wait: number;
  compute: number;
}
