// Twin of Godot's ork11e_ctrl_a_select_all_no_pan (40k/tests/scenarios/sp/, live LIVE-13) in the game app, real input.
// Godot: MovementController._select_all_unit_models (KeybindingManager select_all = Ctrl+A) selects every model of the
// unit being moved (and its attached characters); A is also camera_pan_left (Main._process polls it), and holding Ctrl+A
// must not pan the camera under the models the player is about to drag. Control: a bare A held still pans.
// Scenario: e2e/ctrl-a-scenarios/ork11e_ctrl_a_select_all_no_pan.json (fixture ork11e_orks_active, Movement, P1 Orks;
// TEST SETUP = Godot step 3: the 10 Kommandos in two rows near the P1 corner), loaded through ?scenario=<id>.
//   desktop: click the Kommandos (their Found 'Em! window declined, as Godot's step 7), Normal Move, zoom in (+), Ctrl
//     down, Ctrl+A held 0.6 s -> all 10 selected, the camera (svg viewBox) still; Ctrl up, a bare A held 0.3 s -> the
//     camera pans. (The web board pans sideways only when zoomed in: at the fit view there is nothing to pan to, so the
//     run zooms in first — Godot's camera pans at any zoom.)
//   phone (Pixel 7, no keyboard): the same unit, the board panel's "Select all" (MovementController's select-all button
//     for touch) -> all 10 selected; the camera does not move.
// Screenshots: web/test-results/game-ctrl-a/<device>/NN-*.png.
//   Run (from web/): node apps/game/e2e/ctrl-a-select-all.ts [--device desktop|phone] (SKIP_BUILD=1 reuses the build)
/* eslint-disable @typescript-eslint/no-explicit-any -- Playwright page callbacks and in-page state are untyped JSON */
import { pinned } from '@w40k/ui-kit/testing';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

type Page = any;
const here = fileURLToPath(new URL('.', import.meta.url));
const app = resolve(here, '..');
const web = resolve(app, '../..');
const repo = resolve(web, '..');
const SCEN = join(here, 'ctrl-a-scenarios');
const ID = 'ork11e_ctrl_a_select_all_no_pan';
const UNIT = 'U_KOMMANDOS_A';
const OUT = join(web, 'test-results', 'game-ctrl-a');
mkdirSync(OUT, { recursive: true });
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

// ---- server: the app build, previewed with the fixture / scenario / engine-data mounts (as e2e/shooting.ts)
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
const outDir = join(web, '.build', 'game-e2e-ctrl-a');
const configFile = join(app, 'vite.config.mjs');
process.env.VITE_W40K_TEST_HOOK = '1'; // a test build: main.ts installs window.__game, which ?scenario= needs (AI4 be38c4e7b)
if (process.env.SKIP_BUILD !== '1') await build({ configFile, logLevel: 'warn', build: { outDir, emptyOutDir: true } });
const plugin = { name: 'ctrl-a-e2e-mounts', configurePreviewServer(server: { middlewares: { use(fn: typeof mount): void } }) { server.middlewares.use(mount); } };
const srv = await preview({ configFile, logLevel: 'warn', plugins: [plugin], build: { outDir }, preview: { port: 0, host: '127.0.0.1', strictPort: false } });
const u0 = srv.resolvedUrls.local[0];
const base = u0.endsWith('/game/') ? u0 : `${u0.replace(/\/$/, '')}/game/`;
say(`app ${base}`);
const { chromium, devices } = (await import('playwright')) as unknown as { chromium: { launch(o?: unknown): Promise<any> }; devices: { [k: string]: any } };
const exe = process.env.PW_CHROMIUM ?? (existsSync('/opt/pw-browsers/chromium') ? '/opt/pw-browsers/chromium' : undefined);
const browser = await chromium.launch(exe ? { executablePath: exe } : {});

/** The board camera: the svg viewBox (x y w h) and the board's zoom. */
const cam = (page: Page): Promise<{ vb: number[]; zoom: number }> =>
  page.evaluate(() => {
    const host = document.getElementById('board-host')!;
    const b = (host.querySelector('[data-zoom]') ?? host) as HTMLElement;
    return { vb: (host.querySelector('svg')!.getAttribute('viewBox') ?? '').split(/\s+/).map(Number), zoom: Number(b.dataset.zoom ?? 1) };
  });
const moved = (a: number[], b: number[]): number => Math.hypot((a[0] ?? 0) - (b[0] ?? 0), (a[1] ?? 0) - (b[1] ?? 0));
/** The multi-selection the board panel shows (#group-select data-count) and the board's own count. */
const groupCount = (page: Page): Promise<{ panel: number; ui: number }> =>
  page.evaluate(() => ({
    panel: Number((document.querySelector('#group-select') as HTMLElement | null)?.dataset.count ?? -1),
    ui: Number((window as any).__game?.play?.mounted?.ui?.group?.size ?? -1),
  }));
/** Screen point of a unit's first model (board px -> client via the svg CTM), scrolled into view. */
async function modelPoint(page: Page, unitId: string): Promise<{ x: number; y: number } | null> {
  return page.evaluate((u: string) => {
    const st = (window as any).__game.getState();
    const m = (st.units?.[u]?.models ?? []).find((q: any) => q.alive !== false && q.position);
    const svg = document.querySelector('#board-host svg') as SVGSVGElement | null;
    if (!m || !svg) return null;
    const p = new DOMPoint(Number(m.position.x), Number(m.position.y)).matrixTransform(svg.getScreenCTM()!);
    if (p.y < 0 || p.y > window.innerHeight) {
      window.scrollBy(0, p.y - window.innerHeight / 2);
      const q = new DOMPoint(Number(m.position.x), Number(m.position.y)).matrixTransform(svg.getScreenCTM()!);
      return { x: q.x, y: q.y };
    }
    return { x: p.x, y: p.y };
  }, unitId);
}
/** Decline a stratagem window the selection opened (Godot step 7: Found 'Em! is not under test). */
async function declineWindow(page: Page): Promise<string> {
  const no = page.locator('.uk-prompt:visible button', { hasText: /^No stratagem$/ }).first();
  if (await no.count()) {
    const title = String(await page.locator('.uk-prompt:visible').first().textContent().catch(() => '')).replace(/\s+/g, ' ').trim().slice(0, 80);
    await no.click();
    await page.waitForTimeout(500);
    return title;
  }
  return '';
}

async function run(dname: string, dev: object): Promise<void> {
  device = dname;
  const dir = join(OUT, dname);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  let n = 0;
  const shot = async (page: Page, name: string): Promise<void> => {
    await page.screenshot({ path: join(dir, `${String(++n).padStart(2, '0')}-${name}.png`) });
  };
  const ctx = await pinned(browser.newContext(dev));
  const page = await ctx.newPage();
  const errors: string[] = [];
  page.on('pageerror', (e: Error) => errors.push(String(e)));
  page.on('console', (m: any) => { if (m.type() === 'error' && !/favicon|Failed to load resource/.test(m.text())) errors.push(`console: ${m.text()}`); });
  try {
    await page.goto(`${base}?scenario=${ID}`);
    await page.waitForSelector('#app[data-ready="true"], #boot-error', { timeout: 90000 });
    const st0 = await page.evaluate(() => (window as any).__game.getState());
    const ko = st0.units?.[UNIT];
    const inRows = (ko?.models ?? []).every((m: any, i: number) => Math.abs(Number(m.position?.x) - (2 + (i % 5) * 1.4) * 40) < 0.01 && Math.abs(Number(m.position?.y) - (49 - Math.floor(i / 5) * 1.4) * 40) < 0.01);
    check(Number(st0.meta?.phase) === 7 && Number(st0.meta?.active_player) === 1 && (ko?.models ?? []).length === 10 && inRows, `scenario loaded: Movement, P1 active, the 10 Kommandos in Godot's two rows (phase ${st0.meta?.phase}, P${st0.meta?.active_player}, ${(ko?.models ?? []).length} models)`);
    await shot(page, 'loaded');

    // click the Kommandos (a real click on a model), decline the window their selection opens, then Normal Move
    const p = await modelPoint(page, UNIT);
    if (p === null) throw new Error('no Kommandos model on the board');
    if (dname === 'phone') await page.touchscreen.tap(p.x, p.y);
    else await page.mouse.click(p.x, p.y);
    await page.waitForTimeout(600);
    const declined = await declineWindow(page);
    if (declined) say(`declined the window the selection opened: ${declined}`);
    const sel = await page.evaluate(() => (window as any).__game.selectedUnit());
    check(sel === UNIT, `the click selects the Kommandos (selected: ${sel})`);
    const nm = page.locator(`#board-host button[data-action-type="BEGIN_NORMAL_MOVE"]:not([disabled])`).first();
    if (await nm.count()) {
      await nm.click();
      await page.waitForTimeout(400);
      await declineWindow(page);
    }
    const panel = page.locator('#group-select');
    await panel.waitFor({ state: 'attached', timeout: 5000 }).catch(() => undefined);
    check((await panel.count()) === 1, 'the board panel shows the Models row (multi-select) for the unit being moved');

    if (dname === 'desktop') {
      // zoom in (+, Main zoom_in) so the camera can pan sideways, then hold Ctrl (a real Control press first) and Ctrl+A
      await page.locator('#board-host svg').hover();
      for (let i = 0; i < 2; i++) await page.keyboard.press('+');
      await page.waitForTimeout(300);
      const before = await cam(page);
      check(before.zoom > 1, `zoomed in with + (zoom ${before.zoom})`);
      const g0 = await groupCount(page);
      check(g0.ui === 0, `no model is multi-selected before Ctrl+A (board ${g0.ui})`);
      await page.keyboard.down('Control');
      await page.waitForTimeout(50);
      await page.keyboard.down('a');
      await page.waitForTimeout(600);
      await page.keyboard.up('a');
      const during = await cam(page);
      const g = await groupCount(page);
      check(g.ui === 10 && g.panel === 10, `Ctrl+A selected every Kommando (board ${g.ui}, panel "${g.panel} selected")`);
      check(moved(before.vb, during.vb) < 1, `the camera did not pan while Ctrl+A was held (viewBox ${before.vb.join(' ')} -> ${during.vb.join(' ')})`);
      await shot(page, 'ctrl-a-all-selected-board-still');
      await page.keyboard.up('Control');
      await page.waitForTimeout(100);
      // control: a bare A held still pans (camera_pan_left)
      const b1 = await cam(page);
      await page.keyboard.down('a');
      await page.waitForTimeout(300);
      await page.keyboard.up('a');
      await page.waitForTimeout(100);
      const a1 = await cam(page);
      check(moved(b1.vb, a1.vb) > 5 && a1.vb[0] < b1.vb[0], `control: a bare A held 0.3 s pans the camera left (viewBox x ${b1.vb[0]?.toFixed(1)} -> ${a1.vb[0]?.toFixed(1)})`);
      await shot(page, 'bare-a-panned');
    } else {
      // phone: no keyboard — the panel's Select all
      const before = await cam(page);
      const g0 = await groupCount(page);
      check(g0.ui === 0, `no model is multi-selected before Select all (board ${g0.ui})`);
      await page.locator('#group-select button[data-ui="group-all"]').tap();
      await page.waitForTimeout(400);
      const g = await groupCount(page);
      const after = await cam(page);
      check(g.ui === 10 && g.panel === 10, `"Select all" selected every Kommando (board ${g.ui}, panel "${g.panel} selected")`);
      check(moved(before.vb, after.vb) < 1, 'the camera did not move');
      await page.locator('#group-select').scrollIntoViewIfNeeded();
      await shot(page, 'select-all-all-selected');
    }
  } catch (e) {
    check(false, `threw: ${e instanceof Error ? e.stack ?? e.message : String(e)}`);
    await page.screenshot({ path: join(dir, 'threw.png') }).catch(() => undefined);
  } finally {
    check(errors.length === 0, `no page errors${errors.length ? `: ${errors.slice(0, 4).join(' | ')}` : ''}`);
    await ctx.close();
  }
}

try {
  const which = arg('device', 'both');
  if (which !== 'phone') await run('desktop', { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
  if (which !== 'desktop') await run('phone', { ...devices['Pixel 7'] });
} finally {
  await browser.close();
  await srv.close();
  writeFileSync(join(OUT, 'report.json'), JSON.stringify(results, null, 1));
  const failed = results.filter((r) => !r.ok);
  say(`${results.length - failed.length}/${results.length} passed; screenshots in ${OUT}`);
  process.exit(failed.length === 0 ? 0 : 1);
}
