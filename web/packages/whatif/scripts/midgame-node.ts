// The what-if mid-game run of scripts/e2e-midgame.ts replayed in Node (worker_threads), to see
// where a mid-game play-out's time goes and whether Node and the browser play the same games.
//
//   node scripts/midgame-node.ts [--session web/test-results/whatif/whatif-midgame-session-r2.json] [--workers 4] [--out FILE]
//
// Reads the session the e2e saved (bundle, start point, options with their actions, seed base,
// horizon, the browser's report and pool stats), rebuilds the start from the bundle, runs the SAME
// options x seeds with branch() on a Node pool (the exit scenario, AI policy), and prints:
//  - wall time, play-outs/s, the pool split (compute / scenario load / idle) for Node and the browser;
//  - whether every play-out matches the browser's (seed, stop, round, phase, VP, actions);
//  - the paired win / score differences against the baseline (the "Win" column's test).

import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { performance } from 'node:perf_hooks';
import { branch } from '@w40k/sim';
import type { BranchReport, Choice, PlayoutResult, RunStats } from '@w40k/sim';
import { createNodePool } from '@w40k/sim/node';
import { bundleStateAt, bundleTimeline } from '../src/bundle.ts';
import { effectiveHorizon } from '../src/render.ts';

const here = fileURLToPath(new URL('.', import.meta.url));
const web = resolve(here, '../../..');
const arg = (name: string, def: string): string => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && i + 1 < process.argv.length ? process.argv[i + 1] : def;
};
const sessionFile = resolve(arg('session', join(web, 'test-results', 'whatif', 'whatif-midgame-session-r2.json')));
const workers = Number(arg('workers', '4'));
const S = JSON.parse(readFileSync(sessionFile, 'utf8')) as {
  bundle: string; point: string; seconds: number;
  options: Choice[]; baseline: string; run: { n: number; seedBase: number | null; untilRound: number | null };
  report: BranchReport; stats: RunStats | null;
};
const b = JSON.parse(gunzipSync(readFileSync(resolve(web, '..', S.bundle)) /* absolute, or relative to the repo root */).toString());
const pt = bundleTimeline(b).find((p) => p.label.startsWith(S.point));
if (!pt) throw new Error(`no timeline point "${S.point}"`);
const root = bundleStateAt(b, pt.index);
// As the UI: a horizon before the start's round means the start's round (the default horizon is 1).
const untilRound = effectiveHorizon(S.run.untilRound, Number(root.meta.battle_round)) ?? undefined;
const n = S.report.meta.seeds.length;

const scenarioRef = { module: new URL('./exit/scenario.ts', import.meta.url).href, options: { policy: 'ai' } };
const pool = createNodePool({ size: workers });
let rep: BranchReport;
let stats: RunStats | null;
const t0 = performance.now();
try {
  rep = await branch(root, S.options, { scenario: scenarioRef, n, seeds: S.report.meta.seeds, baseline: S.baseline, untilRound, executor: pool });
  stats = pool.lastRunStats?.() ?? null;
} finally {
  await pool.close();
}
const wall = (performance.now() - t0) / 1000;

const split = (st: RunStats | null, wallS: number): string => {
  if (!st) return 'n/a';
  const c = st.perWorker.reduce((a, w) => a + w.compute, 0) / 1000;
  const w = st.perWorker.reduce((a, x) => a + x.wait, 0) / 1000;
  const total = (st.workers * st.wall) / 1000;
  return `pool ${(st.wall / 1000).toFixed(1)} s; worker time ${total.toFixed(1)} s = compute ${c.toFixed(1)} s (${((100 * c) / total).toFixed(0)}%) + scenario load ${w.toFixed(1)} s (${((100 * w) / total).toFixed(0)}%) + idle/messaging ${(total - c - w).toFixed(1)} s (${((100 * (total - c - w)) / total).toFixed(0)}%); ${st.shards} shards; per play-out compute ${((1000 * c) / (S.options.length * n)).toFixed(0)} ms; wall ${wallS.toFixed(1)} s`;
};
const total = S.options.length * n;
console.log(`start: ${S.bundle.split('/').pop()} @ ${pt.label}; ${S.options.length} options x ${n}; horizon ${untilRound ?? 'full'}; seeds ${S.report.meta.seeds.slice(0, 3).join(',')}…`);
console.log(`node    (${workers} worker_threads): ${(total / wall).toFixed(2)} play-outs/s; ${split(stats, wall)}`);
console.log(`browser (${S.stats?.workers ?? '?'} Web Workers): ${(total / S.seconds).toFixed(2)} play-outs/s; ${split(S.stats, S.seconds)}`);

const key = (r: PlayoutResult): string => JSON.stringify([r.index, r.seed, r.stop, r.round, r.phase, r.vp, r.actions, r.winner]);
let same = 0, diff = 0;
const firstDiffs: string[] = [];
for (let i = 0; i < rep.options.length; i++) {
  const a = rep.options[i].results ?? [];
  const bb = new Map((S.report.options[i].results ?? []).map((r) => [r.index, r]));
  for (const r of a) {
    const o = bb.get(r.index);
    if (o && key(o) === key(r)) same += 1;
    else {
      diff += 1;
      if (firstDiffs.length < 3) firstDiffs.push(`${rep.options[i].id}#${r.index}: node ${key(r)} vs browser ${o ? key(o) : 'missing'}`);
    }
  }
}
console.log(`node vs browser play-outs: ${same} identical, ${diff} differ${firstDiffs.length ? `\n  ${firstDiffs.join('\n  ')}` : ''}`);

// The "Win" column vs its paired test: win rate, draw rate, score (win 1 / draw ½) and the paired diffs.
const me = rep.meta.perspective;
const base = rep.options.find((o) => o.id === rep.meta.baseline)!;
const byIdx = new Map((base.results ?? []).map((r) => [r.index, r]));
for (const o of rep.options) {
  const rs = o.results ?? [];
  const win = rs.filter((r) => r.winner === me).length / rs.length;
  const draw = rs.filter((r) => r.winner === 0).length / rs.length;
  let dWin = 0, dScore = 0, k = 0;
  const wd: number[] = [];
  for (const r of rs) {
    const q = byIdx.get(r.index);
    if (!q) continue;
    const w = (x: PlayoutResult) => (x.winner === me ? 1 : 0);
    const sc = (x: PlayoutResult) => (x.winner === me ? 1 : x.winner === 0 ? 0.5 : 0);
    dWin += w(r) - w(q);
    dScore += sc(r) - sc(q);
    wd.push(w(r) - w(q));
    k += 1;
  }
  const m = dWin / k;
  const sd = Math.sqrt(wd.reduce((a, x) => a + (x - m) ** 2, 0) / (k - 1));
  const vs = o.vsBaseline?.score;
  console.log(`${(o.label ?? o.id).padEnd(36)} win ${(100 * win).toFixed(1)}%  draw ${(100 * draw).toFixed(1)}%  score ${(100 * (win + draw / 2)).toFixed(1)}%  paired Δwin ${(100 * m).toFixed(1)}% ±${((196 * sd) / Math.sqrt(k)).toFixed(1)}  Δscore ${((100 * dScore) / k).toFixed(1)}%${vs ? ` (report: score Δ ${(100 * vs.diff.mean).toFixed(1)}%, CI ${(100 * vs.diff.ci95[0]).toFixed(1)}…${(100 * vs.diff.ci95[1]).toFixed(1)})` : ''}`);
}
// <session>-node.json: the same session with this run's report: a baseline of its own (pass it as --session on
// another tree to compare Node with Node, e.g. a tree without the baseline's sim/whatif changes; --out FILE).
const outFile = process.argv.includes('--out') ? process.argv[process.argv.indexOf('--out') + 1] : sessionFile.replace(/\.json$/, '-node.json');
writeFileSync(outFile, JSON.stringify({ ...S, report: rep, seconds: wall, stats, source: 'node' }));
console.log(`written: ${outFile} (a baseline session for --session)`);
