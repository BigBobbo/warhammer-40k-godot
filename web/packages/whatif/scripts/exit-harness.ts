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
//   node scripts/exit-harness.ts [--n 200] [--policy legal|ai] [--workers 4] [--node] [--browser] [--out DIR]
// Default: both runners, n 200, policy legal. Output: web/test-results/exit/.

import { availableParallelism } from 'node:os';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { performance } from 'node:perf_hooks';
import { DeploymentZones, TerrainLayouts } from '@w40k/engine/data';
import { branch } from '@w40k/sim';
import { createNodePool } from '@w40k/sim/node';
import type { CalcLiveTable } from '../src/calc-table.ts';
import { EXIT_FIXTURES, exitRoot } from './exit/roots.ts';
import type { ExitRoot } from './exit/roots.ts';
import { createScenario } from './exit/scenario.ts';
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
// --until-round N: horizon — stop each play-out once battle round N is over (stop "horizon":
// VP and the VP leader at that point count as its outcome). Default: play to the game end.
const untilRound = has('until-round') ? Number(arg('until-round', '')) : undefined;
if (untilRound !== undefined && !(Number.isInteger(untilRound) && untilRound >= 1)) throw new Error('--until-round must be a round number >= 1');
// --root <id>: run one root only (default: every EXIT_FIXTURES root).
const only = has('root') ? arg('root', '') : '';
if (only !== '' && !(EXIT_FIXTURES as readonly string[]).includes(only)) throw new Error(`--root must be one of ${EXIT_FIXTURES.join(', ')}`);
const roots: ExitRoot[] = EXIT_FIXTURES.filter((f) => only === '' || f === only).map((f) => exitRoot(f, fixture(f), deps, scenario));
const scenarioRef = { module: new URL('./exit/scenario.ts', import.meta.url).href, options: { policy } };
const sections: string[] = [];
const horizonNote = untilRound !== undefined ? `, horizon: after round ${untilRound}` : '';
const summary: Record<string, unknown> = { n, policy, workers, cores: availableParallelism(), untilRound: untilRound ?? null };

if (runNode) {
  const runs: RootRun[] = [];
  const pool = createNodePool({ size: workers });
  try {
    for (const root of roots) {
      const t0 = performance.now();
      const report = await branch(root.state, root.options, { scenario: scenarioRef, n, seeds: { base: 1 }, startPhase: true, executor: pool, maxRejections: MAX_REJECTIONS, untilRound });
      runs.push({ root: root.id, where: root.where, report, seconds: (performance.now() - t0) / 1000, workers });
    }
  } finally {
    await pool.close();
  }
  sections.push(markdown(runs, `Node, ${workers} worker_threads, policy ${policy}${horizonNote}`));
  summary.node = runs.map((r) => ({ root: r.root, seconds: r.seconds, furthest: furthest(r.report.options.flatMap((o) => o.results ?? [])) }));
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
      roots: roots.map((r) => ({ id: r.id, where: r.where, state: r.state, options: r.options })),
      n,
      workers,
      policy,
      dataUrl: '/engine-data/',
      maxRejections: MAX_REJECTIONS,
      untilRound,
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
