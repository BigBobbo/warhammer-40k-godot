// Real-browser check of the Web Worker executor: bundles a page whose module
// workers run @w40k/sim/browser-worker (Vite, as an app would), runs a branch
// in headless Chromium with 1 and 3 workers, and compares the report with the
// same branch run in-process in Node. Exit 1 on any difference.
//
//   npm run test:browser -w @w40k/sim [-- --screenshot <png>]
//
// Output goes to web/.build/sim-browser-check/ (git-ignored).

import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { branch, serializeReport } from '../src/index.ts';
import { createMiniScenario, miniState } from '../src/testing/mini.ts';

const here = fileURLToPath(new URL('.', import.meta.url));
const web = resolve(here, '../../..');
const root = join(web, '.build', 'sim-browser-check');
const src = join(root, 'src');
mkdirSync(src, { recursive: true });

const OPTIONS = `[
  { id: 'cover', label: 'Everyone to cover', actions: [{ type: 'MINI_MOVE', unit_id: 'U1_0', to: 'cover' }, { type: 'END_MOVEMENT' }] },
  { id: 'objective', label: 'Everyone to the objective', actions: ['U1_0', 'U1_1', 'U1_2'].map((unit_id) => ({ type: 'MINI_MOVE', unit_id, to: 'objective' })).concat([{ type: 'END_MOVEMENT' }]) },
  { id: 'open', label: 'U1_0 into the open', actions: [{ type: 'MINI_MOVE', unit_id: 'U1_0', to: 'open' }, { type: 'END_MOVEMENT' }] },
]`;
const RUN = { n: 60, seeds: { base: 31 }, policy: 'random', hash: true };

writeFileSync(join(src, 'sim.worker.ts'), `import { registerScenario, startBrowserWorker } from '@w40k/sim/browser-worker';
import { createScenario } from '@w40k/sim/testing/mini-scenario';
registerScenario('mini', createScenario);
startBrowserWorker();
`);
writeFileSync(join(src, 'main.ts'), `import { branch, serializeReport } from '@w40k/sim';
import { createBrowserPool } from '@w40k/sim/browser';
import { miniState } from '@w40k/sim/testing/mini';
const options = ${OPTIONS};
const out: Record<string, unknown> = {};
for (const size of [1, 3]) {
  const pool = createBrowserPool({ size, createWorker: () => new Worker(new URL('./sim.worker.ts', import.meta.url), { type: 'module' }) });
  const rep = await branch(miniState({ start: 'movement' }), options, { scenario: { id: 'mini' }, executor: pool, ...${JSON.stringify(RUN)} });
  await pool.close();
  out['w' + size] = serializeReport(rep);
  const rows = rep.options.map((o) => '<tr><td>' + o.label + '</td><td>' + (o.view.win.p * 100).toFixed(1) + '% [' + (o.view.win.ci95[0] * 100).toFixed(0) + '–' + (o.view.win.ci95[1] * 100).toFixed(0) + ']</td><td>' + o.view.vpFor.mean.toFixed(2) + ' – ' + o.view.vpAgainst.mean.toFixed(2) + '</td><td>' + o.view.kills.mean.toFixed(2) + ' / ' + o.view.losses.mean.toFixed(2) + '</td><td>' + (o.vsBaseline ? o.vsBaseline.vpMargin.diff.mean.toFixed(2) + ' [' + o.vsBaseline.vpMargin.diff.ci95.map((x) => x.toFixed(2)).join(', ') + ']' : 'baseline') + '</td></tr>').join('');
  document.body.insertAdjacentHTML('beforeend', '<h3>' + size + ' Web Worker(s), ' + rep.options.length + ' options × ' + rep.meta.seeds.length + ' play-outs</h3><table border=1 cellpadding=4><tr><th>option</th><th>win (95% CI)</th><th>VP for – against</th><th>kills / losses</th><th>VP margin vs baseline (paired)</th></tr>' + rows + '</table>');
}
(window as unknown as { __simDone: unknown }).__simDone = out;
`);
writeFileSync(join(src, 'index.html'), `<!doctype html><meta charset="utf-8"><title>sim browser check</title><body style="font-family:sans-serif"><h2>@w40k/sim — Web Worker pool</h2><script type="module" src="./main.ts"></script></body>`);

const { build, preview } = (await import('vite')) as unknown as {
  build(c: unknown): Promise<unknown>;
  preview(c: unknown): Promise<{ resolvedUrls: { local: string[] }; close(): Promise<void> }>;
};
const config = { root: src, logLevel: 'warn', configFile: false, build: { outDir: join(root, 'dist'), emptyOutDir: true, target: 'es2022', minify: false }, worker: { format: 'es' } };
await build(config);
const server = await preview({ ...config, preview: { port: 0, strictPort: false } });
const url = server.resolvedUrls.local[0];

const { chromium } = (await import('playwright')) as unknown as {
  chromium: { launch(o?: unknown): Promise<{ newPage(o?: unknown): Promise<Page>; close(): Promise<void> }> };
};
interface Page {
  goto(u: string): Promise<unknown>;
  waitForFunction(f: string, a?: unknown, o?: unknown): Promise<unknown>;
  evaluate<T>(f: string): Promise<T>;
  on(e: string, f: (x: { text(): string }) => void): void;
  screenshot(o: unknown): Promise<unknown>;
}
// Same browser choice as tools/e2e/harness.mjs: PW_CHROMIUM, else the container's preinstalled Chromium when present.
const exe = process.env.PW_CHROMIUM ?? (existsSync('/opt/pw-browsers/chromium') ? '/opt/pw-browsers/chromium' : undefined);
const browser = await chromium.launch(exe ? { executablePath: exe } : {});
let failed = false;
try {
  const page = await browser.newPage({ viewport: { width: 1100, height: 520 }, deviceScaleFactor: 1 });
  page.on('console', (m) => process.stdout.write(`[browser] ${m.text()}\n`));
  page.on('pageerror', (e) => { failed = true; process.stdout.write(`[browser error] ${String(e)}\n`); });
  await page.goto(url);
  await page.waitForFunction('window.__simDone !== undefined', undefined, { timeout: 120000 });
  const out = await page.evaluate<Record<string, string>>('window.__simDone');

  const options = new Function(`return ${OPTIONS}`)() as Parameters<typeof branch>[1];
  const node = serializeReport(await branch(miniState({ start: 'movement' }), options, { scenario: createMiniScenario(), ...RUN, policy: 'random' }));
  // The Node run names its scenario by object; the browser by ref. Compare everything else.
  const norm = (t: string) => {
    const r = JSON.parse(t);
    delete r.meta.scenario;
    return JSON.stringify(r);
  };
  for (const k of Object.keys(out)) {
    const same = norm(out[k]) === norm(node);
    process.stdout.write(`${k}: browser report ${same ? 'IDENTICAL to' : 'DIFFERS from'} the Node in-process report (${out[k].length} bytes)\n`);
    if (!same) failed = true;
  }
  const si = process.argv.indexOf('--screenshot');
  if (si >= 0) await page.screenshot({ path: process.argv[si + 1], fullPage: true });
} finally {
  await browser.close();
  await server.close();
}
if (failed) process.exitCode = 1;
