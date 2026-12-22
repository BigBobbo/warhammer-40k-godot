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
  return out;
}

function metaOf(state: State, o: RunOptions, seeds: number[]): RunMeta {
  const meta: RunMeta = {
    scenario: isScenarioRef(o.scenario) ? o.scenario : { object: o.scenario.id },
    seeds,
    opts: playoutOpts(o),
    rootHash: computeStateHash(state),
  };
  if (o.policy !== undefined) meta.policy = o.policy;
  return meta;
}

async function execute(state: State, choices: Array<Choice | null>, o: RunOptions, seeds: number[]): Promise<PlayoutResult[][]> {
  const executor = o.executor ?? inProcessExecutor();
  try {
    return await executor.run({ scenario: o.scenario, policy: o.policy, state, choices, seeds, opts: playoutOpts(o) }, o.progress);
  } finally {
    if (o.executor === undefined) await executor.close();
  }
}

/** Play the state out n times (one per seed) and summarise. */
export async function playOut(state: State, o: RunOptions): Promise<PlayOutReport> {
  const seeds = resolveSeeds(o.seeds ?? { base: 0 }, o.n);
  const [results] = await execute(state, [null], o, seeds);
  const report: PlayOutReport = { format: REPORT_FORMAT, kind: 'playout', meta: metaOf(state, o, seeds), summary: summarize(results) };
  if (o.keepResults !== false) report.results = results;
  return report;
}

export interface BranchOptions extends RunOptions {
  /** Whose side the comparison is from (default: meta.active_player of the root state). */
  perspective?: 1 | 2;
  /** Option id the others are compared with (default: the first option). */
  baseline?: string;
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
  const all = await execute(state, choices.slice(), o, seeds);

  const metrics: PairedMetric[] = ['score', 'vpMargin', 'kills', 'losses', 'pointsMargin'];
  const options: OptionReport[] = choices.map((c, i) => {
    const summary = summarize(all[i]);
    const rep: OptionReport = { id: c.id, summary, view: sideView(summary, perspective) };
    if (c.label !== undefined) rep.label = c.label;
    if (i !== b) rep.vsBaseline = Object.fromEntries(metrics.map((m) => [m, paired(all[b], all[i], perspective, m)])) as Record<PairedMetric, PairedDiff>;
    if (o.keepResults !== false) rep.results = all[i];
    return rep;
  });
  return { format: REPORT_FORMAT, kind: 'branch', meta: { ...metaOf(state, o, seeds), perspective, baseline: baselineId }, options };
}
