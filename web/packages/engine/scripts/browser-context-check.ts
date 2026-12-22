// Real-browser check of the browser-safe engine context (@w40k/engine/engine-context):
// Vite bundles a page that imports createEngineContext + engineDataFromJson and
// the generated data JSON (as an app would), fetches a recorded codex-free game,
// replays it in engine mode with token stamping in headless Chromium, and
// compares the report with the same replay run in Node through engineContextFor.
// Exit 1 on any difference or page error. Same pattern as the simulator's
// Web Worker check (packages/sim/scripts/browser-check.ts).
//
//   npm run test:browser -w @w40k/engine [-- --screenshot <png>]
//
// Output goes to web/.build/engine-browser-check/ (git-ignored).

import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { ENGINE_DATA_FILES, fromBundle, replay } from '../src/replay/context.ts';
import { engineContextFor } from '../src/replay/engine-context.ts';
import { applyTokenLoadoutStamping } from '../src/replay/godot-ui-effects.ts';
import { GENERATED_DIR } from '../src/data/build.ts';

const BUNDLE = 'cf_g01_cvo_disruption_vs_disruption_1_4001';
const here = fileURLToPath(new URL('.', import.meta.url));
const web = resolve(here, '../../..');
const root = join(web, '.build', 'engine-browser-check');
const src = join(root, 'src');
const pub = join(src, 'public');
mkdirSync(pub, { recursive: true });

const raw = gunzipSync(readFileSync(new URL(`../test/fixtures/replay/${BUNDLE}.json.gz`, import.meta.url)));
writeFileSync(join(pub, 'bundle.json'), raw);
for (const f of ENGINE_DATA_FILES) copyFileSync(GENERATED_DIR + f, join(src, f));

const imports = ENGINE_DATA_FILES.map((f, i) => `import d${i} from './${f}';`).join('\n');
const files = `{ ${ENGINE_DATA_FILES.map((f, i) => `${JSON.stringify(f)}: d${i}`).join(', ')} }`;
writeFileSync(join(src, 'main.ts'), `import { createEngineContext, engineDataFromJson, fromBundle, replay, stampTokenLoadouts } from '@w40k/engine/engine-context';
${imports}
const data = engineDataFromJson(${files});
const bundle = await (await fetch('./bundle.json')).json();
const source = fromBundle(bundle, ${JSON.stringify(BUNDLE)});
const report = replay(source, { mode: 'engine', ctx: createEngineContext(data, source), beforeAction: (s) => void stampTokenLoadouts(s, data.loadout) });
document.body.insertAdjacentHTML('beforeend', '<pre>' + JSON.stringify(report, null, 1).replace(/</g, '&lt;') + '</pre>');
(window as unknown as { __done: unknown }).__done = JSON.stringify(report);
`);
writeFileSync(join(src, 'index.html'), `<!doctype html><meta charset="utf-8"><title>engine browser check</title><body style="font-family:sans-serif"><h2>@w40k/engine/engine-context — ${BUNDLE} replayed in the browser</h2><script type="module" src="./main.ts"></script></body>`);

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
  const page = await browser.newPage({ viewport: { width: 1000, height: 700 }, deviceScaleFactor: 1 });
  page.on('pageerror', (e) => { failed = true; process.stdout.write(`[browser error] ${String(e)}\n`); });
  await page.goto(url);
  await page.waitForFunction('window.__done !== undefined', undefined, { timeout: 180000 });
  const inBrowser = await page.evaluate<string>('window.__done');
  const source = fromBundle(JSON.parse(raw.toString('utf8')), BUNDLE);
  const inNode = JSON.stringify(replay(source, { mode: 'engine', ctx: engineContextFor(source), beforeAction: (s) => void applyTokenLoadoutStamping(s) }));
  const same = inBrowser === inNode;
  const r = JSON.parse(inBrowser);
  process.stdout.write(`browser: ${r.actionsReplayed}/${r.totalActions} actions, ${r.phaseChangesMatched} phase changes, stop ${r.stop?.reason ?? 'none'}; report ${same ? 'IDENTICAL to' : 'DIFFERS from'} the Node engineContextFor report\n`);
  if (!same) failed = true;
  const si = process.argv.indexOf('--screenshot');
  if (si >= 0) await page.screenshot({ path: process.argv[si + 1], fullPage: false });
} finally {
  await browser.close();
  await server.close();
}
if (failed) process.exitCode = 1;
