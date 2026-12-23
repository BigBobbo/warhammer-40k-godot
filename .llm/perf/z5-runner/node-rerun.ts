// SCRATCH: re-run the what-if page's last branch (captured by the e2e) in Node worker_threads.
import { readFileSync, writeFileSync } from 'node:fs';
import { performance } from 'node:perf_hooks';
import { branch } from '@w40k/sim';
import { createNodePool } from '@w40k/sim/node';
const b = JSON.parse(readFileSync(process.argv[2], 'utf8'));
const workers = Number(process.argv[3] ?? '4');
const pool = createNodePool({ size: workers });
const scenario = { module: new URL('./exit/scenario.ts', import.meta.url).href, options: { policy: 'ai' } };
const t0 = performance.now();
const rep = await branch(b.state, b.choices, { startPhase: b.startPhase, scenario, policy: b.policy, n: b.n, seeds: { base: b.seedBase }, untilRound: b.untilRound, baseline: b.baseline, executor: pool });
const s = (performance.now() - t0) / 1000;
await pool.close();
const rows = rep.options.map((o: any) => ({ id: o.id, valid: String(o.summary.valid), win: Number(o.summary.winRate ?? o.summary.win ?? NaN).toFixed(4), margin: Number(o.summary.meanMargin ?? o.summary.margin ?? NaN).toFixed(4) }));
console.log(`node rerun: ${b.choices.length} x ${b.n} in ${s.toFixed(1)} s with ${workers} workers`);
console.log(JSON.stringify(rows));
writeFileSync(process.argv[4] ?? '/dev/null', JSON.stringify(rep.options.map((o: any) => o.results ?? null)));
