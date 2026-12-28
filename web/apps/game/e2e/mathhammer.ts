// The in-game Mathhammer (Godot MathhammerUI, hotkey H): the HUD's Mathhammer tab (ui-kit mountHud opts.simulate,
// Y5's Unit Selection + the analysis panel with the gap controls) end to end in the game app,
// desktop + phone (Playwright, against the production build with the test hook, as e2e/shooting.ts):
//   hotkey H opens it on the shooting scenario shoot_orks_attack (Orks P1 in the Shooting phase); Waaagh! Active is
//   auto-checked for the Ork attacker; Run Simulation shows the Results Summary + Damage Distribution; Compare Weapons
//   lists every selected weapon; a second attacker joins (Attackers (select multiple)); Custom Defender Stats change
//   the defender; Select Multiple Defenders + Compare Targets lists both targets; H (desktop) / another tab (phone) leaves it.
// Screenshots: web/test-results/game-mathhammer/<device>/*.png.
//   Run (from web/): node apps/game/e2e/mathhammer.ts [--device desktop|phone] (SKIP_BUILD=1 reuses the build)
/* eslint-disable @typescript-eslint/no-explicit-any -- Playwright page callbacks and in-page state are untyped JSON */
import { pinned } from '@w40k/ui-kit/testing';
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

type Page = any;
const here = fileURLToPath(new URL('.', import.meta.url));
const app = resolve(here, '..');
const web = resolve(app, '../..');
const repo = resolve(web, '..');
const SCEN = join(here, 'shooting-scenarios');
const OUT = join(web, 'test-results', 'game-mathhammer');
const arg = (name: string, def: string): string => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && i + 1 < process.argv.length ? process.argv[i + 1] : def;
};
const t0 = Date.now();
const say = (s: string): void => void process.stdout.write(`[${((Date.now() - t0) / 1000).toFixed(1)}s] ${s}\n`);
const results: Array<{ ok: boolean; what: string; device: string }> = [];
let device = '';
const check = (ok: boolean, what: string): void => {
  results.push({ ok, what, device });
  say(`${ok ? 'PASS' : 'FAIL'} ${device}: ${what}`);
};

// ---- server: the app build previewed with the fixture / scenario / engine-data mounts (as e2e/shooting.ts)
const FIXTURE_DIRS = [join(repo, '40k/tests/saves'), join(repo, '40k/saves')];
const GENERATED = join(web, 'packages/engine/src/data/generated');
type Req = { url?: string };
type Res = { setHeader(k: string, v: string): void; end(b: string | Uint8Array): void; statusCode: number };
function mount(req: Req, res: Res, next: () => void): void {
  const url = decodeURIComponent((req.url ?? '').split('?')[0]);
  let file: string | null = null;
  let type = 'application/json';
  let m: RegExpExecArray | null;
  if ((m = /\/engine-data\/([\w.-]+\.json)$/.exec(url))) file = join(GENERATED, m[1]);
  else if ((m = /\/fixtures\/([^/]+)\.w40ksave$/.exec(url))) {
    file = FIXTURE_DIRS.map((d) => join(d, `${m![1]}.w40ksave`)).find((f) => existsSync(f)) ?? null;
    type = 'application/octet-stream';
  } else if ((m = /\/scenarios\/([\w.-]+)\.json$/.exec(url))) file = join(SCEN, `${m[1]}.json`);
  else return next();
  if (file === null || !existsSync(file)) {
    res.statusCode = 404;
    res.end('');
    return;
  }
  res.setHeader('content-type', type);
  res.end(readFileSync(file));
}
const { build, preview } = (await import('vite')) as unknown as { build(c: unknown): Promise<unknown>; preview(c: unknown): Promise<{ resolvedUrls: { local: string[] }; close(): Promise<void> }> };
process.env.VITE_W40K_TEST_HOOK = '1'; // a test build: main.ts installs window.__game
const outDir = join(web, '.build', 'game-e2e-mathhammer');
const configFile = join(app, 'vite.config.mjs');
if (process.env.SKIP_BUILD !== '1') await build({ configFile, logLevel: 'warn', build: { outDir, emptyOutDir: true } });
const plugin = { name: 'mathhammer-e2e-mounts', configurePreviewServer(server: { middlewares: { use(fn: typeof mount): void } }) { server.middlewares.use(mount); } };
const srv = await preview({ configFile, logLevel: 'warn', plugins: [plugin], build: { outDir }, preview: { port: 0, host: '127.0.0.1', strictPort: false } });
const u0 = srv.resolvedUrls.local[0];
const base = u0.endsWith('/game/') ? u0 : `${u0.replace(/\/$/, '')}/game/`;
say(`app ${base}`);
const { chromium, devices } = (await import('playwright')) as unknown as { chromium: { launch(o?: unknown): Promise<any> }; devices: { [k: string]: any } };
const exe = process.env.PW_CHROMIUM ?? (existsSync('/opt/pw-browsers/chromium') ? '/opt/pw-browsers/chromium' : undefined);
const browser = await chromium.launch(exe ? { executablePath: exe } : {});

const SCENARIO = 'shoot_orks_attack';

async function run(page: Page, dir: string): Promise<void> {
  let n = 0;
  const shot = async (what: string): Promise<void> => {
    await page.screenshot({ path: join(dir, `${String(n++).padStart(2, '0')}-${what}.png`) });
  };
  const pane = page.locator('[data-uk-tabpane="calc"]').first();
  const panel = pane;
  const change = async (sel: string, value?: string): Promise<void> => {
    const el = panel.locator(sel).first();
    if (value === undefined) await el.check();
    else await el.fill(value);
    await el.dispatchEvent('change');
  };
  await page.goto(`${base}?scenario=${SCENARIO}`);
  await page.waitForSelector('#app[data-ready="true"], #boot-error', { timeout: 90000 });
  await page.waitForFunction(() => Number((window as any).__game?.play?.mounted?.ui?.session?.state?.meta?.phase) === 8, undefined, { timeout: 30000 });
  const tab = page.locator('[data-uk-hud-tab="calc"]');
  check((await tab.count()) === 1 && (await tab.textContent()) === 'Mathhammer', 'the HUD has one Mathhammer tab');
  check((await page.locator('[data-gm-mh-toggle], [data-gm-mh-drawer]').count()) === 0, 'no second Mathhammer (the app drawer is gone)');
  await shot('toggle');
  // hotkey H (Godot "Toggle Mathhammer", bound by the HUD); on a touch device the tab
  if (device === 'desktop') {
    await page.locator('body').click({ position: { x: 2, y: 2 } }).catch(() => undefined);
    await page.keyboard.press('h');
  } else await tab.click();
  await pane.locator('.uk-mathhammer').waitFor({ state: 'visible', timeout: 15000 });
  check((await page.locator('#app .uk-hud').getAttribute('data-uk-tab-active')) === 'calc' || (await pane.isVisible()), `the Mathhammer tab opens (${device === 'desktop' ? 'hotkey H' : 'tab'})`);
  check((await pane.locator('[data-uk-mh-attacker]').count()) === 1 && (await pane.locator('[data-uk-mh-defender]').count()) === 1, 'one Unit Selection (one attacker select, one defender select)');
  // an attacker with two ranged weapons or more (Compare Weapons needs two)
  const options = await panel.locator('[data-uk-mh-attacker] option').evaluateAll((os: HTMLOptionElement[]) => os.map((o) => o.value));
  for (const id of options) {
    await panel.locator('[data-uk-mh-attacker]').selectOption(id);
    if (await panel.locator('[data-uk-mh-compare-weapons]:not([disabled])').count()) break;
  }
  const attacker = await panel.locator('[data-uk-mh-attacker]').inputValue();
  check((await panel.locator('[data-uk-mh-waaagh]').count()) === 1 && (await panel.locator('[data-uk-mh-waaagh]').isChecked()), `Waaagh! Active auto-checked for the Ork attacker (${attacker})`);
  await shot('panel-open');
  await panel.locator('[data-uk-mh-run]').click();
  const summary = String(await panel.locator('[data-uk-mh-results]').textContent());
  check(/Average wounds: \d+\.\d\d of \d+/.test(summary) && (await panel.locator('[data-uk-mh-bar]').count()) >= 1, `Run Simulation: ${summary.split('Average models')[0].trim()} + Damage Distribution`);
  await panel.locator('[data-uk-mh-run]').scrollIntoViewIfNeeded();
  await shot('run-simulation');
  await panel.locator('[data-uk-mh-compare-weapons]').click();
  const wRows = await panel.locator('[data-uk-mh-compare-row]').count();
  check(wRows >= 2, `Compare Weapons: ${wRows} weapons compared`);
  await panel.locator('[data-uk-mh-compare]').scrollIntoViewIfNeeded();
  await shot('compare-weapons');
  // Attackers (select multiple)
  await panel.locator('.uk-mh-multi summary').click();
  const other = panel.locator('[data-uk-mh-attackers]').first();
  await other.check();
  await other.dispatchEvent('change');
  const units = String(await panel.locator('.uk-mh-units').textContent());
  check(units.includes(' + '), `a second attacker joins: ${units.trim()}`);
  // Custom Defender Stats
  await change('[data-uk-mh-override]');
  await change('[data-uk-mh-ov="toughness"]', '3');
  await change('[data-uk-mh-ov="save"]', '6');
  await panel.locator('[data-uk-mh-run]').click();
  const live = String(await panel.locator('.uk-mh-live').textContent());
  check(/custom stats \(T 3, Sv 6\+/.test(live), 'Custom Defender Stats: the defender is T 3, Sv 6+');
  await shot('custom-defender');
  // Select Multiple Defenders + Compare Targets
  const ov = panel.locator('[data-uk-mh-override]');
  await ov.uncheck();
  await ov.dispatchEvent('change');
  await change('[data-uk-mh-multidef]');
  // a second defender (the selected one is ticked already), by its id: the panel repaints on every change
  const secondId = await panel.locator('[data-uk-mh-def]').evaluateAll((els: HTMLInputElement[]) => els.find((e) => !e.checked)?.getAttribute('data-uk-mh-def') ?? '');
  const second = panel.locator(`[data-uk-mh-def="${secondId}"]`);
  await second.check();
  await second.dispatchEvent('change');
  await panel.locator('[data-uk-mh-compare-targets]').click();
  const tRows = await panel.locator('[data-uk-mh-compare-row]').count();
  const title = String(await panel.locator('.uk-mh-head').filter({ hasText: 'Comparison' }).first().textContent());
  check(tRows === 2 && /Target Comparison/.test(title), `Compare Targets: ${tRows} defenders compared (${title.trim()})`);
  await panel.locator('[data-uk-mh-compare]').scrollIntoViewIfNeeded();
  await shot('compare-targets');
  if (device === 'desktop') {
    await page.locator('body').click({ position: { x: 2, y: 2 } }).catch(() => undefined);
    await page.keyboard.press('h');
  } else await page.locator('[data-uk-hud-tab="log"]').click();
  check(await pane.isHidden(), `${device === 'desktop' ? 'H again' : 'another tab'} leaves the Mathhammer tab`);
}

const which = arg('device', 'both');
const devs: Array<[string, unknown]> = [];
if (which !== 'phone') devs.push(['desktop', { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 }]);
if (which !== 'desktop') devs.push(['phone', { ...devices['Pixel 7'] }]);
try {
  for (const [name, dev] of devs) {
    device = name;
    const dir = join(OUT, name);
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(dir, { recursive: true });
    const ctx = await pinned(browser.newContext(dev));
    const page = await ctx.newPage();
    const errors: string[] = [];
    page.on('pageerror', (e: Error) => errors.push(String(e)));
    page.on('console', (m: any) => { if (m.type() === 'error' && !/favicon|Failed to load resource/.test(m.text())) errors.push(`console: ${m.text()}`); });
    try {
      await run(page, dir);
    } catch (e) {
      check(false, `threw: ${e instanceof Error ? e.stack ?? e.message : String(e)}`);
    } finally {
      check(errors.length === 0, `no page errors${errors.length ? `: ${errors.slice(0, 4).join(' | ')}` : ''}`);
      await ctx.close();
    }
  }
} finally {
  await browser.close();
  await srv.close();
}
const failed = results.filter((r) => !r.ok);
say(`${results.length - failed.length}/${results.length} passed; screenshots in ${OUT}`);
process.exit(failed.length ? 1 : 0);
