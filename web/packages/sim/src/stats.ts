// Aggregation of play-out results into distributions with ranges, and paired
// (common-random-numbers) comparisons between options.
//
// Every function folds its input in index order, so the floats are identical
// however the play-outs were scheduled (in-process, 1 worker or 16).

import type { PlayoutResult, StopReason } from './run.ts';
import { VALID_STOPS } from './run.ts';

/** z for a two-sided 95% interval. */
const Z95 = 1.959963984540054;

export interface Dist {
  n: number;
  mean: number;
  sd: number;
  /** Normal-approximation 95% interval of the MEAN. */
  ci95: [number, number];
  min: number;
  p10: number;
  p50: number;
  p90: number;
  max: number;
}

export interface Rate {
  k: number;
  n: number;
  p: number;
  /** Wilson 95% interval. */
  ci95: [number, number];
}

const EMPTY_DIST: Dist = Object.freeze({ n: 0, mean: 0, sd: 0, ci95: [0, 0] as [number, number], min: 0, p10: 0, p50: 0, p90: 0, max: 0 });

/** Linear-interpolated quantile of sorted values (type 7, as numpy / R default). */
function quantile(sorted: readonly number[], q: number): number {
  if (sorted.length === 1) return sorted[0];
  const h = (sorted.length - 1) * q;
  const lo = Math.floor(h);
  const hi = Math.min(lo + 1, sorted.length - 1);
  return sorted[lo] + (h - lo) * (sorted[hi] - sorted[lo]);
}

export function dist(values: readonly number[]): Dist {
  const n = values.length;
  if (n === 0) return { ...EMPTY_DIST, ci95: [0, 0] };
  let sum = 0;
  for (const v of values) sum += v;
  const mean = sum / n;
  let ss = 0;
  for (const v of values) ss += (v - mean) * (v - mean);
  const sd = n > 1 ? Math.sqrt(ss / (n - 1)) : 0;
  const half = n > 1 ? (Z95 * sd) / Math.sqrt(n) : 0;
  const sorted = values.slice().sort((a, b) => a - b);
  return { n, mean, sd, ci95: [mean - half, mean + half], min: sorted[0], p10: quantile(sorted, 0.1), p50: quantile(sorted, 0.5), p90: quantile(sorted, 0.9), max: sorted[n - 1] };
}

export function rate(k: number, n: number): Rate {
  if (n === 0) return { k, n, p: 0, ci95: [0, 0] };
  const p = k / n;
  const z2 = Z95 * Z95;
  const denom = 1 + z2 / n;
  const centre = (p + z2 / (2 * n)) / denom;
  const half = (Z95 * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n))) / denom;
  return { k, n, p, ci95: [Math.max(0, centre - half), Math.min(1, centre + half)] };
}

export interface Summary {
  /** Play-outs run. */
  n: number;
  /** Play-outs with a real outcome (stop game_end or horizon): the statistics below use only these. */
  valid: number;
  stops: Partial<Record<StopReason, number>>;
  /** Most frequent error messages (up to 5) with their counts. */
  errors: Array<{ message: string; count: number }>;
  win: { p1: Rate; p2: Rate; draw: Rate };
  vp: [Dist, Dist];
  /** VP of player 1 minus VP of player 2. */
  vpDiff: Dist;
  kills: [Dist, Dist];
  losses: [Dist, Dist];
  modelsLost: [Dist, Dist];
  pointsLost: [Dist, Dist];
  /** Per unit destroyed at least once: how often (fraction of valid play-outs), by unit id, ids sorted. */
  unitLoss: Record<string, number>;
  rounds: Dist;
  actions: Dist;
}

export function summarize(results: readonly PlayoutResult[]): Summary {
  const stops: Partial<Record<StopReason, number>> = {};
  const errs = new Map<string, number>();
  const ok: PlayoutResult[] = [];
  for (const r of results) {
    stops[r.stop] = (stops[r.stop] ?? 0) + 1;
    if (r.error !== undefined) errs.set(r.error, (errs.get(r.error) ?? 0) + 1);
    if (VALID_STOPS.has(r.stop)) ok.push(r);
  }
  const errors = [...errs.entries()]
    .map(([message, count]) => ({ message, count }))
    .sort((a, b) => b.count - a.count || (a.message < b.message ? -1 : a.message > b.message ? 1 : 0))
    .slice(0, 5);
  const n = ok.length;
  const count = (w: number): number => ok.reduce((c, r) => c + (r.winner === w ? 1 : 0), 0);
  const side = (f: (r: PlayoutResult) => [number, number]): [Dist, Dist] => [dist(ok.map((r) => f(r)[0])), dist(ok.map((r) => f(r)[1]))];
  return {
    n: results.length,
    valid: n,
    stops,
    errors,
    win: { p1: rate(count(1), n), p2: rate(count(2), n), draw: rate(count(0), n) },
    vp: side((r) => r.vp),
    vpDiff: dist(ok.map((r) => r.vp[0] - r.vp[1])),
    kills: side((r) => r.kills),
    losses: side((r) => r.losses),
    modelsLost: side((r) => r.modelsLost),
    pointsLost: side((r) => r.pointsLost),
    unitLoss: unitLoss(ok),
    rounds: dist(ok.map((r) => r.round)),
    actions: dist(ok.map((r) => r.actions)),
  };
}

function unitLoss(ok: readonly PlayoutResult[]): Record<string, number> {
  const counts = new Map<string, number>();
  for (const r of ok) for (const id of r.destroyed) counts.set(id, (counts.get(id) ?? 0) + 1);
  const out: Record<string, number> = {};
  for (const id of [...counts.keys()].sort()) out[id] = (counts.get(id) as number) / ok.length;
  return out;
}

/** A summary seen from one side (the player making the choice). */
export interface SideView {
  player: 1 | 2;
  win: Rate;
  draw: Rate;
  loss: Rate;
  vpFor: Dist;
  vpAgainst: Dist;
  /** VP for minus VP against. */
  vpMargin: Dist;
  kills: Dist;
  losses: Dist;
  pointsLostFor: Dist;
  pointsLostAgainst: Dist;
}

export function sideView(s: Summary, player: 1 | 2): SideView {
  const me = player - 1;
  const them = 1 - me;
  const sign = player === 1 ? 1 : -1;
  const m = s.vpDiff;
  const vpMargin: Dist = sign === 1 ? m : { n: m.n, mean: -m.mean, sd: m.sd, ci95: [-m.ci95[1], -m.ci95[0]], min: -m.max, p10: -m.p90, p50: -m.p50, p90: -m.p10, max: -m.min };
  return {
    player,
    win: player === 1 ? s.win.p1 : s.win.p2,
    draw: s.win.draw,
    loss: player === 1 ? s.win.p2 : s.win.p1,
    vpFor: s.vp[me],
    vpAgainst: s.vp[them],
    vpMargin,
    kills: s.kills[me],
    losses: s.losses[me],
    pointsLostFor: s.pointsLost[me],
    pointsLostAgainst: s.pointsLost[them],
  };
}

/** Per-seed outcome of one option from `player`'s side: 1 win, 0.5 draw, 0 loss. */
export function score(r: PlayoutResult, player: 1 | 2): number {
  return r.winner === player ? 1 : r.winner === 0 ? 0.5 : 0;
}

export type PairedMetric = 'win' | 'score' | 'vpMargin' | 'kills' | 'losses' | 'pointsMargin' | 'pointsLost' | 'pointsKilled';

const METRICS: Record<PairedMetric, (r: PlayoutResult, p: 1 | 2) => number> = {
  // A win for player p (1) or not (0): the paired form of the summary's win rate (a draw is not a win).
  win: (r, p) => (r.winner === p ? 1 : 0),
  score,
  vpMargin: (r, p) => (p === 1 ? r.vp[0] - r.vp[1] : r.vp[1] - r.vp[0]),
  kills: (r, p) => r.kills[p - 1],
  losses: (r, p) => r.losses[p - 1],
  /** Enemy points destroyed minus own points lost. */
  pointsMargin: (r, p) => (p === 1 ? r.pointsLost[1] - r.pointsLost[0] : r.pointsLost[0] - r.pointsLost[1]),
  /** Own points lost (lower is better). */
  pointsLost: (r, p) => r.pointsLost[p - 1],
  /** Enemy points destroyed. */
  pointsKilled: (r, p) => r.pointsLost[2 - p],
};

export interface PairedDiff {
  metric: PairedMetric;
  /** Seeds where both options produced a real outcome. */
  n: number;
  /** Mean of (option - baseline) over those seeds, with its 95% interval (paired). */
  diff: Dist;
  /** Fraction of seeds where the option did better / worse / the same. */
  better: number;
  worse: number;
  same: number;
}

/**
 * Paired comparison of `option` against `baseline` (same seed set, matched by
 * index). With common random numbers the per-seed difference removes most of
 * the dice variance both options share, so the interval is much tighter than
 * comparing two independent summaries.
 */
export function paired(baseline: readonly PlayoutResult[], option: readonly PlayoutResult[], player: 1 | 2, metric: PairedMetric): PairedDiff {
  const f = METRICS[metric];
  const byIndex = new Map<number, PlayoutResult>();
  for (const r of baseline) byIndex.set(r.index, r);
  const diffs: number[] = [];
  let better = 0, worse = 0, same = 0;
  for (const r of option) {
    const b = byIndex.get(r.index);
    if (b === undefined || !VALID_STOPS.has(r.stop) || !VALID_STOPS.has(b.stop)) continue;
    if (b.seed !== r.seed) throw new Error(`paired: index ${r.index} has different seeds (${b.seed} vs ${r.seed}); options must share the seed set`);
    const d = f(r, player) - f(b, player);
    diffs.push(d);
    // "Better" for losses means fewer.
    const good = metric === 'losses' || metric === 'pointsLost' ? -d : d;
    if (good > 0) better += 1;
    else if (good < 0) worse += 1;
    else same += 1;
  }
  const n = diffs.length;
  return { metric, n, diff: dist(diffs), better: n ? better / n : 0, worse: n ? worse / n : 0, same: n ? same / n : 0 };
}
