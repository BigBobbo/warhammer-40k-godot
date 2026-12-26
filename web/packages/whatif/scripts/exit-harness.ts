// Phase 4 exit harness (.llm/web-migration-plan.md §4 Phase 4 exit: "from a
// mid-game state you enter, the app compares at least 3 options × 200
// play-outs each in under a minute on a laptop, reproducible by seed").
//
// Roots: the Combat Calc live tables in test/fixtures (built by the calc
// itself, scripts/gen-calc-fixtures.ts) as engine states. For each: 3 options
// × N play-outs with common random numbers, in Node worker_threads and/or in
// Chromium Web Workers, then the outcome table, where every play-out stopped
// (today: unported rules / phases), the furthest point reached and the
// throughput. Runs as far as the merged engine goes.
//
//   node scripts/exit-harness.ts [--n 200] [--policy legal|ai] [--workers 4] [--horizon default|full|N] [--profile faithful|fixed] [--node] [--browser] [--out DIR]
// --profile: the roots' rules profile (engine/defects.ts). faithful (default) = Godot's copied defects, as every
// earlier run; fixed = the defects this build fixes (FIXED_DEFECT_IDS), what a new game plays.
// Roots: the calc tables (the exit gate) and the tracked roots (g20-reserves: a recording mid-game with
// reserves pending, reported, not gated; --no-tracked leaves them out).
// Default: both runners, n 200, policy legal, horizon default (the end of the root's round, as the
// what-if UI's default). Output: web/test-results/exit/.

import { availableParallelism } from 'node:os';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { performance } from 'node:perf_hooks';
import { DeploymentZones, TerrainLayouts } from '@w40k/engine/data';
import type { RunStats } from '@w40k/sim';
import { branch } from '@w40k/sim';
import { createNodePool } from '@w40k/sim/node';
import type { CalcLiveTable } from '../src/calc-table.ts';
import { EXIT_FIXTURES, TRACKED_ROOTS, exitRoot, trackedRoot } from './exit/roots.ts';
import type { TrackedRootId } from './exit/roots.ts';
import { bundleStateAt, bundleTimeline } from '../src/bundle.ts';
import type { ExitRoot, RootProfile } from './exit/roots.ts';
import { createScenario } from './exit/scenario.ts';
import { effectiveHorizon } from '../src/render.ts';
import { DEFAULT_HORIZON } from '../src/session.ts';
import { furthest, markdown } from './exit/report.ts';
import type { RootRun } from './exit/report.ts';

const here = fileURLToPath(new URL('.', import.meta.url));
const web = resolve(here, '../../..');
const arg = (name: string, def: string): string => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && i + 1 < process.argv.length ? process.argv[i + 1] : def;
};
const has = (f: string): boolean => process.argv.includes(`--${f}`);
const n = Number(arg('n', '200'));
const policy = arg('policy', 'legal') as 'legal' | 'ai';
const profile = arg('profile', 'faithful') as RootProfile;
if (profile !== 'faithful' && profile !== 'fixed') throw new Error('--profile must be faithful or fixed');
const workers = Number(arg('workers', String(Math.max(1, availableParallelism()))));
const runNode = has('node') || !has('browser');
const runBrowser = has('browser') || !has('node');
const out = resolve(arg('out', join(web, 'test-results', 'exit')));
mkdirSync(out, { recursive: true });

const generated = fileURLToPath(new URL('./generated/', import.meta.resolve('@w40k/engine/data')));
const gen = (f: string) => JSON.parse(readFileSync(join(generated, f), 'utf8'));
const deps = { zones: new DeploymentZones(gen('zones-deployment.json')), layouts: new TerrainLayouts(gen('terrain-layouts.json')) };
const fixture = (name: string): CalcLiveTable => JSON.parse(new TextDecoder().decode(gunzipSync(readFileSync(join(here, '..', 'test', 'fixtures', `calc-live-${name}.json.gz`)))));

// The random legal policy never repeats a rejected action (randomPolicy): allow it to work
// through a phase list's refusals; 'stuck' then means every listed action was rejected.
const MAX_REJECTIONS = 50;
const scenario = await createScenario({ policy });
// --horizon default|full|N: stop each play-out once battle round N is over (stop "horizon": VP and
// the VP leader at that point count as its outcome), clamped per root to the root's own round
// (effectiveHorizon, as the UI). Default: the what-if default, DEFAULT_HORIZON (the end of round 1 =
// the end of the root's own round). full: play to the game end. --until-round N is the old spelling of N.
const horizonArg = has('horizon') ? arg('horizon', '') : has('until-round') ? arg('until-round', '') : 'default';
const horizonRound: number | null = horizonArg === 'full' ? null : horizonArg === 'default' ? DEFAULT_HORIZON : Number(horizonArg);
if (horizonRound !== null && !(Number.isInteger(horizonRound) && horizonRound >= 1)) throw new Error('--horizon must be default, full or a round number >= 1');
// --root <id>: run one root only (default: every EXIT_FIXTURES root, then the tracked roots).
// --no-tracked: leave the tracked roots out (g20-reserves: a number to watch, not a gate).
const only = has('root') ? arg('root', '') : '';
const rootIds = [...EXIT_FIXTURES, ...Object.keys(TRACKED_ROOTS)];
if (only !== '' && !rootIds.includes(only)) throw new Error(`--root must be one of ${rootIds.join(', ')}`);
// The options are built as the what-if page builds them: on the legal-actions scenario (both seats
// human: a stratagem window or a decision at the turn start is the option's to answer). The AI
// play-outs replay them with the seats held human until the option's actions are applied (holdAi).
const builder = policy === 'legal' ? scenario : await createScenario({ policy: 'legal' });
const engineRoot = join(here, '..', '..', 'engine'); // web/packages/engine (its test fixtures)
const tracked = (Object.keys(TRACKED_ROOTS) as TrackedRootId[]).filter((id) => (only === '' && !has('no-tracked')) || only === id).map((id) => {
  const t = TRACKED_ROOTS[id];
  const b = JSON.parse(gunzipSync(readFileSync(join(engineRoot, t.bundle))).toString());
  const pt = bundleTimeline(b).find((p) => p.label.startsWith(t.point));
  if (!pt) throw new Error(`${id}: no timeline point "${t.point}" in ${t.bundle}`);
  return trackedRoot(id, bundleStateAt(b, pt.index), pt.label, builder, 1, profile);
});
const roots: ExitRoot[] = [...EXIT_FIXTURES.filter((f) => only === '' || f === only).map((f) => exitRoot(f, fixture(f), deps, builder, 1, profile)), ...tracked];
const startRound = (r: ExitRoot): number => Number((r.state as { meta?: { battle_round?: unknown } }).meta?.battle_round ?? 1) || 1;
/** Per root: the round its play-outs stop after (undefined = the game end). */
const untilOf = (r: ExitRoot): number | undefined => effectiveHorizon(horizonRound, startRound(r)) ?? undefined;
const untilByRoot = Object.fromEntries(roots.map((r) => [r.id, untilOf(r) ?? null]));
const scenarioRef = { module: new URL('./exit/scenario.ts', import.meta.url).href, options: { policy } };
const sections: string[] = [];
const horizonNote = horizonRound === null ? ', horizon: full game' : `, horizon: ${horizonArg === 'default' ? 'default, ' : ''}after round ${roots.map((r) => `${untilByRoot[r.id]} (${r.id})`).join(', ')}`;
const summary: Record<string, unknown> = { n, policy, profile, workers, cores: availableParallelism(), horizon: horizonArg, untilRound: untilByRoot };

interface Timing {
  root: string;
  /** branch() wall time (ms): the pool run + the main thread's report (summaries, paired comparisons). */
  wall: number;
  /** The pool run's wall (ms): worker start-up, loads, shards, results back. */
  pool: number;
  /** branch() minus the pool run: aggregation on the main thread (ms). */
  aggregate: number;
  /** Summed over workers (ms): play-out compute, waiting for the scenario (module import + data), and the rest of each worker's pool wall (idle: start-up, messaging, structured clone, tail imbalance). */
  compute: number;
  scenarioLoad: number;
  idle: number;
  /** The pool thread placing results (ms). */
  main: number;
  workers: number;
  shards: number;
}
const timings: Timing[] = [];
function timingBreakdown(root: string, wall: number, st: RunStats): Timing {
  const compute = st.perWorker.reduce((a, w) => a + w.compute, 0);
  const scenarioLoad = st.perWorker.reduce((a, w) => a + w.wait, 0);
  return { root, wall, pool: st.wall, aggregate: wall - st.wall, compute, scenarioLoad, idle: st.workers * st.wall - compute - scenarioLoad, main: st.main, workers: st.workers, shards: st.shards };
}
function timingMarkdown(ts: readonly Timing[]): string {
  const pct = (x: number, of: number) => `${((100 * x) / of).toFixed(1)}%`;
  const lines = ['### Where the wall time went', '', 'Worker time = workers x pool wall, split into play-out compute, scenario load (module import + engine data, first shard per worker) and idle (start-up, messaging, structured clone of root and results, end-of-run imbalance). Aggregation = branch() after the pool (summaries, paired comparisons).', '', '| root | wall s | pool s | aggregation s | worker time s | compute | scenario load | idle | shards |', '|---|---|---|---|---|---|---|---|---|'];
  for (const t of ts) {
    const wt = t.workers * t.pool;
    lines.push(`| ${t.root} | ${(t.wall / 1000).toFixed(2)} | ${(t.pool / 1000).toFixed(2)} | ${(t.aggregate / 1000).toFixed(3)} | ${(wt / 1000).toFixed(1)} | ${(t.compute / 1000).toFixed(1)} s (${pct(t.compute, wt)}) | ${(t.scenarioLoad / 1000).toFixed(2)} s (${pct(t.scenarioLoad, wt)}) | ${(t.idle / 1000).toFixed(2)} s (${pct(t.idle, wt)}) | ${t.shards} |`);
  }
  return lines.join('\n') + '\n';
}

if (runNode) {
  const runs: RootRun[] = [];
  const pool = createNodePool({ size: workers });
  try {
    for (const root of roots) {
      const t0 = performance.now();
      const report = await branch(root.state, root.options, { scenario: scenarioRef, n, seeds: { base: 1 }, startPhase: root.startPhase, executor: pool, maxRejections: MAX_REJECTIONS, untilRound: untilOf(root) });
      const seconds = (performance.now() - t0) / 1000;
      runs.push({ root: root.id, where: root.where, report, seconds, workers });
      const st = pool.lastRunStats?.();
      if (st) timings.push(timingBreakdown(root.id, seconds * 1000, st));
    }
  } finally {
    await pool.close();
  }
  sections.push(markdown(runs, `Node, ${workers} worker_threads, policy ${policy}${horizonNote}`));
  sections.push(timingMarkdown(timings));
  for (const t of timings) console.log(`timing ${t.root}: ${JSON.stringify(t)}`);
  summary.node = runs.map((r) => ({ root: r.root, seconds: r.seconds, furthest: furthest(r.report.options.flatMap((o) => o.results ?? [])) }));
  summary.nodeTiming = timings;
}

if (runBrowser) {
  const { build, preview } = (await import('vite')) as unknown as {
    build(c: unknown): Promise<unknown>;
    preview(c: unknown): Promise<{ resolvedUrls: { local: string[] }; close(): Promise<void> }>;
  };
  // The engine's generated data under /engine-data/ (the workers load it with loadEngineData).
  const serveGenerated = {
    name: 'serve-engine-generated',
    configurePreviewServer(server: { middlewares: { use(fn: (req: { url?: string }, res: { setHeader(k: string, v: string): void; end(b: string | Uint8Array): void; statusCode: number }, next: () => void) => void): void } }) {
      server.middlewares.use((req, res, next) => {
        const m = /^\/engine-data\/([^?]+)$/.exec(req.url ?? '');
        if (!m) return next();
        const file = join(generated, decodeURIComponent(m[1]));
        if (!file.startsWith(generated) || !existsSync(file)) {
          res.statusCode = 404;
          res.end('');
          return;
        }
        res.setHeader('content-type', 'application/json');
        res.end(readFileSync(file, 'utf8'));
      });
    },
  };
  const config = {
    root: resolve(here, 'exit', 'browser'),
    logLevel: 'error',
    configFile: false,
    plugins: [serveGenerated],
    worker: { format: 'es', plugins: () => [] },
    build: { outDir: join(web, '.build', 'exit-harness'), emptyOutDir: true, target: 'es2022', minify: false },
  };
  await build(config);
  const server = await preview({ ...config, preview: { port: 0, strictPort: false } });
  const { chromium } = (await import('playwright')) as unknown as {
    chromium: { launch(o?: unknown): Promise<{ newPage(): Promise<{ goto(u: string): Promise<unknown>; waitForFunction(f: string): Promise<unknown>; evaluate<T>(f: string | ((a: unknown) => unknown), a?: unknown): Promise<T>; on(e: string, f: (m: { text(): string }) => void): void }>; close(): Promise<void> }> };
  };
  const exe = process.env.PW_CHROMIUM ?? (existsSync('/opt/pw-browsers/chromium') ? '/opt/pw-browsers/chromium' : undefined);
  const browser = await chromium.launch(exe ? { executablePath: exe } : {});
  try {
    const page = await browser.newPage();
    page.on('pageerror', (e) => process.stdout.write(`[browser error] ${String(e)}\n`));
    await page.goto(server.resolvedUrls.local[0]);
    await page.waitForFunction('typeof window.__runExit === "function"');
    const runs = await page.evaluate<RootRun[]>((a) => (window as unknown as { __runExit(a: unknown): Promise<unknown> }).__runExit(a), {
      roots: roots.map((r) => ({ id: r.id, where: r.where, state: r.state, options: r.options, untilRound: untilOf(r), startPhase: r.startPhase })),
      n,
      workers,
      policy,
      dataUrl: '/engine-data/',
      maxRejections: MAX_REJECTIONS,
    });
    sections.push(markdown(runs, `Chromium, ${workers} Web Workers, policy ${policy}${horizonNote}`));
    summary.browser = runs.map((r) => ({ root: r.root, seconds: r.seconds, furthest: furthest(r.report.options.flatMap((o) => o.results ?? [])) }));
  } finally {
    await browser.close();
    await server.close();
  }
}

const md = `# Phase 4 exit harness\n\n${n} play-outs per option, 3 options per root, seeds base 1, ${summary.cores} cores.\n\n${sections.join('\n')}`;
writeFileSync(join(out, 'exit-report.md'), md);
writeFileSync(join(out, 'exit-summary.json'), JSON.stringify(summary, null, 2));
process.stdout.write(`${md}\nwritten: ${out}\n`);
