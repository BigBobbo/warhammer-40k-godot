// The browser 40k scenario in real headless Chromium: Vite bundles a page that
// imports the Combat Calc live-table adapter (calcTableToState) and the
// browser-safe engine context (@w40k/engine/engine-context) with the generated
// data JSON, as an app would; the page runs runCalcEngineScenario
// (src/testing/calc-engine-scenario.ts: enter COMMAND, end each phase through
// the real pipeline) on both calc fixtures, and the result is compared with the
// same code run in Node. Exit 1 on any difference or page error.
//
//   npm run test:browser-engine -w @w40k/whatif [-- --screenshot <png>]
//
// Output goes to web/.build/whatif-engine-browser/ (git-ignored).

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { ENGINE_DATA_FILES } from '@w40k/engine/engine-context';
import type { EngineDataFile } from '@w40k/engine/engine-context';
import { runCalcEngineScenario } from '../src/testing/calc-engine-scenario.ts';

const FIXTURES = ['orks-vs-custodes', 'ironhands-vs-wolves'];
const here = fileURLToPath(new URL('.', import.meta.url));
const web = resolve(here, '../../..');
const root = join(web, '.build', 'whatif-engine-browser');
const src = join(root, 'src');
const pub = join(src, 'public');
mkdirSync(pub, { recursive: true });

const GEN = fileURLToPath(new URL('./generated/', import.meta.resolve('@w40k/engine/data')));
const files = {} as { [F in EngineDataFile]: unknown };
for (const f of ENGINE_DATA_FILES) {
  const text = readFileSync(GEN + f, 'utf8');
  writeFileSync(join(src, f), text);
  files[f] = JSON.parse(text);
}
const tables: Record<string, unknown> = {};
for (const n of FIXTURES) {
  const raw = gunzipSync(readFileSync(fileURLToPath(new URL(`../test/fixtures/calc-live-${n}.json.gz`, import.meta.url))));
  writeFileSync(join(pub, `${n}.json`), raw);
  tables[n] = JSON.parse(new TextDecoder().decode(raw));
}

const imports = ENGINE_DATA_FILES.map((f, i) => `import d${i} from './${f}';`).join('\n');
const fileObj = `{ ${ENGINE_DATA_FILES.map((f, i) => `${JSON.stringify(f)}: d${i}`).join(', ')} }`;
writeFileSync(join(src, 'main.ts'), `import { runCalcEngineScenario } from '@w40k/whatif/testing/calc-engine-scenario';
${imports}
const files = ${fileObj};
const out: Record<string, unknown> = {};
for (const n of ${JSON.stringify(FIXTURES)}) {
  const table = await (await fetch('./' + n + '.json')).json();
  const run = runCalcEngineScenario(table, files);
  out[n] = run;
  const rows = run.steps.map((s) => '<tr><td>' + s.action + '</td><td>' + (s.success ? 'ok' : 'refused: ' + s.error) + '</td><td>' + s.phase + '</td><td>P' + s.activePlayer + '</td><td>' + s.hash + '</td></tr>').join('');
  document.body.insertAdjacentHTML('beforeend', '<h3>' + n + ' — ' + run.units + ' engine units, root hash ' + run.rootHash + '</h3><table border=1 cellpadding=4><tr><th>action</th><th>result</th><th>phase</th><th>active</th><th>state hash</th></tr>' + rows + '</table>');
}
(window as unknown as { __done: unknown }).__done = JSON.stringify(out);
`);
writeFileSync(join(src, 'index.html'), `<!doctype html><meta charset="utf-8"><title>what-if engine browser scenario</title><body style="font-family:sans-serif"><h2>Calc live table → engine (createEngineContext) in the browser</h2><script type="module" src="./main.ts"></script></body>`);

const { build, preview } = (await import('vite')) as unknown as {
  build(c: unknown): Promise<unknown>;
  preview(c: unknown): Promise<{ resolvedUrls: { local: string[] }; close(): Promise<void> }>;
};
const config = { root: src, publicDir: pub, logLevel: 'warn', configFile: false, build: { outDir: join(root, 'dist'), emptyOutDir: true, target: 'es2022', minify: false } };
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
  const page = await browser.newPage({ viewport: { width: 1000, height: 640 }, deviceScaleFactor: 1 });
  page.on('pageerror', (e) => { failed = true; process.stdout.write(`[browser error] ${String(e)}\n`); });
  await page.goto(url);
  await page.waitForFunction('window.__done !== undefined', undefined, { timeout: 180000 });
  const inBrowser = JSON.parse(await page.evaluate<string>('window.__done'));
  for (const n of FIXTURES) {
    const node = runCalcEngineScenario(tables[n] as never, files);
    const same = JSON.stringify(inBrowser[n]) === JSON.stringify(node);
    const last = node.steps.at(-1)!;
    process.stdout.write(`${n}: ${node.units} units, ${node.steps.filter((s) => s.success).length}/${node.steps.length} steps ok (stop: ${last.success ? 'none' : last.error}); browser ${same ? 'IDENTICAL to' : 'DIFFERS from'} Node\n`);
    if (!same || node.steps.filter((s) => s.success).length < 3) failed = true;
  }
  const si = process.argv.indexOf('--screenshot');
  if (si >= 0) await page.screenshot({ path: process.argv[si + 1], fullPage: true });
} finally {
  await browser.close();
  await server.close();
}
if (failed) process.exitCode = 1;
