// The public entry points: playOut (one state, N seeds) and branch (several
// options from one state, the same N seeds each: common random numbers).

import type { State } from '@w40k/engine/core';
import { computeStateHash } from '@w40k/engine/state';
import { inProcessExecutor } from './executor.ts';
import type { Executor, Progress } from './executor.ts';
import type { JsonValue } from './json.ts';
import type { Choice, PlayoutOptions, PlayoutResult } from './run.ts';
import type { Scenario, ScenarioRef } from './scenario.ts';
import { isScenarioRef } from './scenario.ts';
import { resolveSeeds } from './seeds.ts';
import type { SeedSpec } from './seeds.ts';
import { paired, sideView, summarize } from './stats.ts';
import type { PairedDiff, PairedMetric, SideView, Summary } from './stats.ts';

export const REPORT_FORMAT = 'w40k-sim/1';

export interface RunOptions extends PlayoutOptions {
  scenario: Scenario | ScenarioRef;
  /** Scenario-defined policy spec (JSON), e.g. {"1": "ai", "2": "random"}. */
  policy?: JsonValue;
  /** Explicit seeds, or {base} (+ n) to derive them. Default {base: 0}. */
  seeds?: SeedSpec;
  n?: number;
  /** Default: in-process. */
  executor?: Executor;
  progress?: Progress;
  /** Keep every PlayoutResult in the report (default true; false keeps only summaries). */
  keepResults?: boolean;
}

/** What produced a report: enough to run it again and get the same numbers. */
export interface RunMeta {
  scenario: ScenarioRef | { object: string };
  policy?: JsonValue;
  seeds: number[];
  opts: PlayoutOptions;
  /** computeStateHash of the root state. */
  rootHash: number;
}

export interface PlayOutReport {
  format: typeof REPORT_FORMAT;
  kind: 'playout';
  meta: RunMeta;
  summary: Summary;
  results?: PlayoutResult[];
}

export interface OptionReport {
  id: string;
  label?: string;
  summary: Summary;
  /** The summary from `perspective`'s side. */
  view: SideView;
  /** Paired differences against the baseline option (absent on the baseline itself). */
  vsBaseline?: Record<PairedMetric, PairedDiff>;
  results?: PlayoutResult[];
}

export interface BranchReport {
  format: typeof REPORT_FORMAT;
  kind: 'branch';
  meta: RunMeta & { perspective: 1 | 2; baseline: string };
  options: OptionReport[];
}

function playoutOpts(o: RunOptions): PlayoutOptions {
  const out: PlayoutOptions = {};
  if (o.untilRound !== undefined) out.untilRound = o.untilRound;
  if (o.maxActions !== undefined) out.maxActions = o.maxActions;
  if (o.maxRejections !== undefined) out.maxRejections = o.maxRejections;
  if (o.startPhase !== undefined) out.startPhase = o.startPhase;
  if (o.trace !== undefined) out.trace = o.trace;
  if (o.hash !== undefined) out.hash = o.hash;
  // onAction is in-process only and never part of a run's options.
  return out;
}

function metaOf(state: State, o: RunOptions, seeds: number[], rootHash = computeStateHash(state)): RunMeta {
  const meta: RunMeta = {
    scenario: isScenarioRef(o.scenario) ? o.scenario : { object: o.scenario.id },
    seeds,
    opts: playoutOpts(o),
    rootHash,
  };
  if (o.policy !== undefined) meta.policy = o.policy;
  return meta;
}

/** The results that have run so far, in index order. */
function ran(rs: ReadonlyArray<PlayoutResult | undefined>): PlayoutResult[] {
  return rs.filter((r): r is PlayoutResult => r !== undefined);
}

async function execute(state: State, choices: Array<Choice | null>, o: RunOptions, seeds: number[], partial?: Progress): Promise<PlayoutResult[][]> {
  const executor = o.executor ?? inProcessExecutor();
  const progress: Progress | undefined =
    o.progress || partial
      ? (done, total, results) => {
          o.progress?.(done, total, results);
          if (done < total) partial?.(done, total, results);
        }
      : undefined;
  try {
    return await executor.run({ scenario: o.scenario, policy: o.policy, state, choices, seeds, opts: playoutOpts(o) }, progress);
  } finally {
    if (o.executor === undefined) await executor.close();
  }
}

export interface PlayOutOptions extends RunOptions {
  /** Provisional report after each shard (results so far; summary.n < n until the end). Not called for the final report. */
  onPartial?: (report: PlayOutReport, done: number, total: number) => void;
}

/** Play the state out n times (one per seed) and summarise. */
export async function playOut(state: State, o: PlayOutOptions): Promise<PlayOutReport> {
  const seeds = resolveSeeds(o.seeds ?? { base: 0 }, o.n);
  const meta = metaOf(state, o, seeds);
  const build = (results: PlayoutResult[]): PlayOutReport => {
    const report: PlayOutReport = { format: REPORT_FORMAT, kind: 'playout', meta, summary: summarize(results) };
    if (o.keepResults !== false) report.results = results;
    return report;
  };
  const onPartial = o.onPartial;
  const [results] = await execute(state, [null], o, seeds, onPartial ? (d, t, rs) => onPartial(build(ran(rs[0])), d, t) : undefined);
  return build(results);
}

export interface BranchOptions extends RunOptions {
  /** Whose side the comparison is from (default: meta.active_player of the root state). */
  perspective?: 1 | 2;
  /** Option id the others are compared with (default: the first option). */
  baseline?: string;
  /** Provisional report after each shard (shards go round-robin over options, so every option advances evenly). */
  onPartial?: (report: BranchReport, done: number, total: number) => void;
}

/**
 * Compare options from one state. Every option runs the same seed set
 * (common random numbers, see seeds.ts), and each option is compared with
 * the baseline seed by seed.
 */
export async function branch(state: State, choices: readonly Choice[], o: BranchOptions): Promise<BranchReport> {
  if (choices.length === 0) throw new Error('branch: at least one option is required');
  const ids = new Set<string>();
  for (const c of choices) {
    if (ids.has(c.id)) throw new Error(`branch: duplicate option id "${c.id}"`);
    ids.add(c.id);
  }
  const baselineId = o.baseline ?? choices[0].id;
  const b = choices.findIndex((c) => c.id === baselineId);
  if (b < 0) throw new Error(`branch: baseline "${baselineId}" is not an option`);
  const ap = Number(state.meta?.active_player);
  const perspective: 1 | 2 = o.perspective ?? (ap === 2 ? 2 : 1);
  const seeds = resolveSeeds(o.seeds ?? { base: 0 }, o.n);
  const meta = { ...metaOf(state, o, seeds), perspective, baseline: baselineId };
  const metrics: PairedMetric[] = ['win', 'score', 'vpMargin', 'kills', 'losses', 'pointsMargin', 'pointsLost', 'pointsKilled'];
  const build = (all: PlayoutResult[][]): BranchReport => {
    const options: OptionReport[] = choices.map((c, i) => {
      const summary = summarize(all[i]);
      const rep: OptionReport = { id: c.id, summary, view: sideView(summary, perspective) };
      if (c.label !== undefined) rep.label = c.label;
      if (i !== b) rep.vsBaseline = Object.fromEntries(metrics.map((m) => [m, paired(all[b], all[i], perspective, m)])) as Record<PairedMetric, PairedDiff>;
      if (o.keepResults !== false) rep.results = all[i];
      return rep;
    });
    return { format: REPORT_FORMAT, kind: 'branch', meta, options };
  };
  const onPartial = o.onPartial;
  const all = await execute(state, choices.slice(), o, seeds, onPartial ? (d, t, rs) => onPartial(build(rs.map(ran)), d, t) : undefined);
  return build(all);
}
