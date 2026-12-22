// Board demo e2e (plan Phase 5.1): build the demo with Vite, open it in
// headless Chromium at a few actions of cf_g01, check the SVG is drawn from
// the state (units, ovals, objectives, terrain, the slider moves the board),
// screenshot it.
//   npm run test:e2e -w @w40k/board [-- --out DIR]
// Output: web/test-results/board/ (git-ignored) unless --out.
import { existsSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = fileURLToPath(new URL('.', import.meta.url));
const web = resolve(here, '../../..');
const arg = (name: string, def: string): string => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && i + 1 < process.argv.length ? process.argv[i + 1] : def;
};
const out = resolve(arg('out', join(web, 'test-results', 'board')));
mkdirSync(out, { recursive: true });

const { build, preview } = (await import('vite')) as unknown as {
  build(c: unknown): Promise<unknown>;
  preview(c: unknown): Promise<{ resolvedUrls: { local: string[] }; close(): Promise<void> }>;
};
const root = resolve(here, '../demo');
const config = { root, logLevel: 'warn', configFile: false, build: { outDir: join(web, '.build', 'board-demo'), emptyOutDir: true, target: 'es2022', minify: false, assetsInlineLimit: 0 } };
await build(config);
const server = await preview({ ...config, preview: { port: 0, strictPort: false } });
const url = server.resolvedUrls.local[0];

interface Loc {
  count(): Promise<number>;
  getAttribute(n: string): Promise<string | null>;
  textContent(): Promise<string | null>;
  click(): Promise<void>;
}
interface Page {
  goto(u: string): Promise<unknown>;
  locator(s: string): Loc;
  on(e: string, f: (x: { text(): string; type?(): string }) => void): void;
  screenshot(o: unknown): Promise<unknown>;
  waitForSelector(s: string, o?: unknown): Promise<unknown>;
}
const { chromium } = (await import('playwright')) as unknown as {
  chromium: { launch(o?: unknown): Promise<{ newContext(o?: unknown): Promise<{ newPage(): Promise<Page> }>; close(): Promise<void> }> };
};
const exe = process.env.PW_CHROMIUM ?? (existsSync('/opt/pw-browsers/chromium') ? '/opt/pw-browsers/chromium' : undefined);
const browser = await chromium.launch(exe ? { executablePath: exe } : {});

const failures: string[] = [];
const check = (ok: boolean, what: string): void => {
  process.stdout.write(`${ok ? 'PASS' : 'FAIL'} ${what}\n`);
  if (!ok) failures.push(what);
};

try {
  const ctx = await browser.newContext({ viewport: { width: 1000, height: 860 }, deviceScaleFactor: 2 });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => failures.push(`page error: ${String(e)}`));
  page.on('console', (m) => {
    if (m.type?.() === 'error') failures.push(`console error: ${m.text()}`);
  });

  await page.goto(`${url}?action=30`);
  await page.waitForSelector('body[data-ready="1"]', { timeout: 30000 });
  check((await page.locator('#board').getAttribute('data-action')) === '30', '?action=30 selects action 30');
  check(((await page.locator('#label').textContent()) ?? '').includes('CONFIRM_FIRST_TURN'), 'label names the action');
  const units = await page.locator('#board svg g.unit').count();
  const ovals = await page.locator('#board svg ellipse').count();
  check(units > 10, `units drawn (${units})`);
  check(ovals > 0, `oval bases drawn as ellipses (${ovals})`);
  check((await page.locator('#board svg circle.objective').count()) > 0, 'objectives drawn');
  check((await page.locator('#board svg polygon.terrain-piece').count()) > 0, 'terrain drawn');
  check((await page.locator('#board svg polygon.zone').count()) === 2, 'two deployment zones');
  check((await page.locator('#offboard li').count()) > 0, 'reserves listed off the board');
  await page.screenshot({ path: join(out, 'board-cf_g01-action30.png'), fullPage: true });

  await page.goto(`${url}?action=720`);
  await page.waitForSelector('body[data-ready="1"]', { timeout: 30000 });
  const before = await page.locator('#board svg g.model').count();
  check(((await page.locator('#label').textContent()) ?? '').includes('END_FIGHT'), 'action 720 is END_FIGHT');
  check(before > 0, `models at action 720 (${before})`);
  await page.screenshot({ path: join(out, 'board-cf_g01-action720.png'), fullPage: true });

  await page.locator('#next').click();
  check((await page.locator('#board').getAttribute('data-action')) === '721', 'the ▶ button steps one action');
} finally {
  await browser.close();
  await server.close();
}
process.stdout.write(`screenshots: ${out}\n`);
if (failures.length) {
  process.stdout.write(`FAILED:\n- ${failures.join('\n- ')}\n`);
  process.exitCode = 1;
}
