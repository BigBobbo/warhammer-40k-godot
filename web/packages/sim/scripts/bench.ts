// Simulator bench (plan §4 Phase 4.2 exit: >= 3 options x 200 play-outs in
// under a minute on a laptop, reproducible by seed).
//
//   npm run bench -w @w40k/sim -- [--n 200] [--options 3] [--workers 1,2,4] [--policy random] [--from setup|movement] [--base 1] [--json]
//
// Until the battle phases (Y2-Y6) and the AI driver (AI4) land, the scenario
// is the synthetic mini game (src/testing/mini.ts) on the real engine
// pipeline: it measures the simulator's own overhead (state copies, dispatch,
// phase machine, keyed RNG, worker transport, aggregation), not 40k rules or
// AI cost. Every worker count must produce the identical report.

import { availableParallelism } from 'node:os';
import { performance } from 'node:perf_hooks';
import { branch, inProcessExecutor, serializeReport } from '../src/index.ts';
import type { BranchReport, Choice, Executor } from '../src/index.ts';
import { createNodePool } from '../src/node.ts';
import { miniState } from '../src/testing/mini.ts';

function arg(name: string, def: string): string {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && i + 1 < process.argv.length ? process.argv[i + 1] : def;
}

const n = Number(arg('n', '200'));
const nOptions = Number(arg('options', '3'));
const cores = availableParallelism();
const workerCounts = arg('workers', `0,1,2,${cores}`).split(',').map(Number).filter((w, i, a) => a.indexOf(w) === i);
const policy = arg('policy', 'random');
const from = arg('from', 'movement') as 'setup' | 'movement';
const base = Number(arg('base', '1'));
const json = process.argv.includes('--json');

const positions = ['cover', 'objective', 'open'];
const choices: Choice[] = Array.from({ length: nOptions }, (_, i) => {
  const to = positions[i % positions.length];
  const units = ['U1_0', 'U1_1', 'U1_2'].slice(0, 1 + Math.floor(i / positions.length));
  return { id: `opt${i}_${to}`, label: `${units.join('+')} -> ${to}`, actions: [...units.map((unit_id) => ({ type: 'MINI_MOVE', unit_id, to })), { type: 'END_MOVEMENT' }] };
});
// --from movement: a mid-game what-if (player 1's first movement; the options
// are engine actions). --from setup: whole games per play-out (setup phases +
// 5 rounds); a choice cannot precede the setup, so the options carry no
// actions and only the run size changes.
const root = from === 'movement' ? miniState({ start: 'movement' }) : miniState({ start: 'setup' });
const opts = from === 'movement' ? choices : choices.map((c) => ({ id: c.id, label: 'whole game', actions: [] }));
const scenario = { module: new URL('../src/testing/mini-scenario.ts', import.meta.url).href };

interface Row {
  workers: string;
  seconds: number;
  playouts: number;
  perSecond: number;
  perSecondPerWorker: number;
  identical: boolean;
}

let reference: string | null = null;
const rows: Row[] = [];
for (const w of workerCounts) {
  const executor: Executor = w === 0 ? inProcessExecutor() : createNodePool({ size: w });
  // Warm-up (module load, JIT) outside the timing.
  await branch(root, opts.slice(0, 1), { scenario, policy, n: Math.min(5, n), seeds: { base: base + 1 }, executor, startPhase: from === 'setup' });
  const t0 = performance.now();
  const rep: BranchReport = await branch(root, opts, { scenario, policy, n, seeds: { base }, executor, startPhase: from === 'setup', hash: true });
  const seconds = (performance.now() - t0) / 1000;
  await executor.close();
  const text = serializeReport(rep);
  if (reference === null) reference = text;
  const playouts = n * opts.length;
  const workers = Math.max(1, w);
  rows.push({ workers: w === 0 ? 'in-process' : String(w), seconds, playouts, perSecond: playouts / seconds, perSecondPerWorker: playouts / seconds / workers, identical: text === reference });
  if (w === workerCounts[0] && !json) {
    process.stdout.write(`\noptions (perspective P${rep.meta.perspective}, ${n} play-outs each, seeds base ${base}, policy ${policy}, from ${from}):\n`);
    for (const o of rep.options) {
      const v = o.view;
      const vs = o.vsBaseline ? `  vs baseline: VP margin ${o.vsBaseline.vpMargin.diff.mean.toFixed(2)} [${o.vsBaseline.vpMargin.diff.ci95.map((x) => x.toFixed(2)).join(', ')}]` : '';
      process.stdout.write(`  ${o.id.padEnd(16)} win ${(v.win.p * 100).toFixed(1)}% [${(v.win.ci95[0] * 100).toFixed(1)}-${(v.win.ci95[1] * 100).toFixed(1)}]  VP ${v.vpFor.mean.toFixed(2)}-${v.vpAgainst.mean.toFixed(2)}  kills ${v.kills.mean.toFixed(2)} losses ${v.losses.mean.toFixed(2)}  errors ${o.summary.n - o.summary.valid}${vs}\n`);
    }
  }
}

if (json) {
  process.stdout.write(JSON.stringify({ n, options: opts.length, policy, from, cores, rows }, null, 2) + '\n');
} else {
  process.stdout.write(`\n${cores} cores available. Mini game (synthetic phases on the real pipeline), not 40k rules / AI.\n\n`);
  process.stdout.write('| workers | play-outs | seconds | play-outs/s | per worker/s | identical report |\n|---|---|---|---|---|---|\n');
  for (const r of rows) process.stdout.write(`| ${r.workers} | ${r.playouts} | ${r.seconds.toFixed(2)} | ${r.perSecond.toFixed(0)} | ${r.perSecondPerWorker.toFixed(0)} | ${r.identical ? 'yes' : 'NO'} |\n`);
}
if (rows.some((r) => !r.identical)) {
  process.stdout.write('ERROR: reports differ between worker counts\n');
  process.exitCode = 1;
}
