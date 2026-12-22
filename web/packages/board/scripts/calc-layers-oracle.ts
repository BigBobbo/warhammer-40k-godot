/* eslint-disable @typescript-eslint/no-explicit-any -- the calc page's untyped debug globals (window.__calc) and module objects */
// One board S4 gate: @w40k/board layer producers (src/layers.ts) draw the Combat Calc's overlays
// element for element. Runs the real calc (relay server) in Chromium, turns each overlay on, reads
// the calc's own geometry (window.__calc.board()) and compares the calc's DOM with the producer's
// markup parsed by the same browser (outerHTML, element by element).
//
// Run: node packages/board/scripts/calc-layers-oracle.ts [--out dir]   (after the app move: node tools/e2e/ensure-built.mjs first; needs server/node_modules)
import { existsSync, mkdtempSync, mkdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { arriveLayer, CALC_COLORS, dangerLayer, detectRingLayer, rangeRingsLayer, screenLayer, startOutlineLayer, trailsLayer } from '../src/layers.ts';
import type { TrailRecord } from '../src/layers.ts';
import type { LayerModel } from '../src/layers.ts';

const here = fileURLToPath(new URL('.', import.meta.url));
const repo = resolve(here, '../../../..');
const i = process.argv.indexOf('--out');
const out = i > 0 ? resolve(process.argv[i + 1]) : join(repo, 'web', 'test-results', 'board-calc-layers');
mkdirSync(out, { recursive: true });
const { startRelay, launchOptions } = (await import(join(repo, 'web/tools/e2e/harness.mjs'))) as any;
const { chromium, devices } = (await import('playwright')) as any;

let fails = 0;
const check = (ok: boolean, what: string, detail = ''): void => {
  console.log(`${ok ? '  ok  ' : '  FAIL'} ${what}${ok || !detail ? '' : ` — ${detail}`}`);
  if (!ok) fails++;
};
// The calc's list fixtures: web/apps/calc/fixtures after the Phase 0 app move, server/tests/fixtures before it.
const FIX = [join(repo, 'web/apps/calc/fixtures'), join(repo, 'server/tests/fixtures')].find((d) => existsSync(join(d, 'gw-orks-1000.txt')))!;
const fx = (n: string): string => readFileSync(join(FIX, n), 'utf8');

const server = await startRelay({ dbPath: join(mkdtempSync(join(tmpdir(), 'w40k-layers-')), 'e2e.db') });
const browser = await chromium.launch(launchOptions());
try {
  const ctx = await browser.newContext({ ...devices['Pixel 7'] });
  const page = await ctx.newPage();
  const errs: string[] = [];
  page.on('pageerror', (e: unknown) => errs.push(String(e)));
  await page.goto(`${server.base}/calc/`);
  await page.waitForSelector('textarea[data-side="A"]', { timeout: 30000 });
  await page.fill('textarea[data-side="A"]', fx('gw-custodes-nbhyphen.txt'));
  await page.tap('button[data-action="parse"][data-side="A"]');
  await page.fill('textarea[data-side="B"]', fx('gw-orks-1000.txt'));
  await page.tap('button[data-action="parse"][data-side="B"]');
  await page.tap('button[data-action="view"][data-value="board"]');
  await page.waitForSelector('#board-svg');
  for (let k = 0; k < 3; k++) await page.locator('button[data-action="board-place"][data-side="B"]').first().tap();
  await page.locator('button[data-action="board-place"][data-side="A"]').first().tap();
  await page.locator('button[data-action="board-place"][data-side="A"]').first().tap();

  /** The calc's units on the board: models in absolute inches. */
  const board = async (): Promise<any> => page.evaluate(() => (window as any).__calc.board());
  const abs = (u: any): LayerModel[] => u.models.map((m: any) => ({ x: u.x + m.dx, y: u.y + m.dy, fp: m.fp }));
  /** outerHTML of the calc's elements matching `sel` vs the same selector over `ours` parsed in the page. */
  const same = async (sel: string, ours: string): Promise<{ ok: boolean; calc: string[]; mine: string[] }> =>
    page.evaluate(([s, m]: [string, string]) => {
      const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      svg.innerHTML = m;
      const calc = [...document.querySelectorAll(`#board-svg ${s}`)].map((e) => e.outerHTML);
      const mine = [...svg.querySelectorAll(s)].map((e) => e.outerHTML);
      return { ok: calc.length > 0 && JSON.stringify(calc) === JSON.stringify(mine), calc, mine };
    }, [sel, ours]);
  const report = async (what: string, sel: string, ours: string): Promise<void> => {
    const r = await same(sel, ours);
    const n = (r.calc.join('').match(/<circle/g) ?? []).length;
    check(r.ok, `${what}: ${r.calc.length} element(s) identical (${n} circles, ${r.calc.join('').length} chars)`, `calc ${r.calc[0]?.slice(0, 300)}\n        mine ${r.mine[0]?.slice(0, 300)}`);
  };

  // 1. the selected unit's rings (move from where it stands on Deploy, 🛡 8", detect when offered)
  const st0 = await board();
  check(!!st0.sel, 'a unit is selected', JSON.stringify(st0.sel));
  const dock = page.locator('#board-dock');
  for (const k of ['move', 'screen', 'charge', 'detect']) {
    const b = dock.locator(`button[data-action="board-ring"][data-k="${k}"]`);
    if (await b.count()) await b.first().tap();
  }
  const st = await board();
  const sel = st.units.find((u: { tk: string }) => u.tk === st.sel);
  const rings: Array<{ k: string; r: number; from?: string }> = await page.$$eval('#board-svg [data-ring]', (els: Element[]) => els.map((e) => ({ k: (e as HTMLElement).dataset.ring!, r: Number((e as HTMLElement).dataset.r), from: (e as HTMLElement).dataset.from })));
  check(rings.length >= 2, `rings drawn: ${rings.map((r) => r.k).join(', ')}`);
  const side = String(st.sel).split(':')[0] as 'A' | 'B';
  for (const r of rings) {
    if (r.k === 'detect') {
      const ours = detectRingLayer({ radius: r.r, models: abs(sel), enemyColor: CALC_COLORS[side === 'A' ? 'B' : 'A'] }).svg as string;
      await report('detect ring', '[data-ring="detect"]', ours);
      continue;
    }
    if (r.from === 'start') { check(true, `${r.k} ring measured from the turn start: skipped (Deploy step only here)`); continue; }
    const ours = rangeRingsLayer({ kind: r.k, radius: r.r, models: abs(sel), color: CALC_COLORS[side], from: 'here' }).svg as string;
    await report(`${r.k} ring`, `[data-ring="${r.k}"]`, ours);
  }

  // 2. the army-wide 8" screen (A)
  await page.tap('#board-screen-bar button[data-action="board-screen"][data-value="A"]');
  await page.waitForSelector('#board-svg #screen-layer');
  {
    const b = await board();
    const models = b.units.filter((u: { tk: string }) => u.tk.startsWith('A:')).flatMap(abs);
    await report('8" screen (A)', '#screen-layer', screenLayer({ side: 'A', models, color: CALC_COLORS.A }).svg as string);
  }
  await page.tap('#board-screen-bar button[data-action="board-screen"][data-value="off"]');

  // 3. reserves arrival, for each side (the calc's arrivalZones geometry as input)
  for (const X of ['A', 'B'] as const) {
    const btn = page.locator(`button[data-action="board-arrive"][data-value="${X}"]`);
    if (!(await btn.count())) { check(false, `arrive ${X}: no "Reserves can arrive" control on this layout`); continue; }
    await btn.first().tap();
    await page.waitForSelector(`#board-svg #arrive-layer[data-for="${X}"]`);
    const b = await board();
    const ds = (await page.locator('#arrive-layer [data-arr="deep-strike"]').count()) > 0; // dsAny: the army's Deep Strike flags (input)
    const ours = arriveLayer({ side: X, color: CALC_COLORS[X], zones: b.arrive.zones, zone: b.arrive.zone, deepStrike: ds }).svg as string;
    for (const s of ['#arr-hatch', '#arr-any', '#arr-edge', '#arrive-layer']) await report(`arrive ${X} ${s}`, s, ours);
    if (X === 'A') await page.locator('#board-svg').screenshot({ path: join(out, 'calc-arrive-A.png') });
  }
  await page.locator('button[data-action="board-arrive"][data-value="off"]').first().tap();

  // 4. danger next turn, from each army: shooting squares (sight.shotReachCells over the layout's pieces,
  // computed here in the page as the calc's own e2e does) and charge reach (sight.chargeReach, p 0.8 / 0.4)
  for (const X of ['B', 'A'] as const) {
    await page.tap(`button[data-action="board-danger"][data-value="${X}"]`);
    await page.waitForSelector(`#board-svg #danger-layer[data-from="${X}"]`);
    const geo = await page.evaluate(async (side: string) => {
      const w = window as any;
      const S = await w.__calc.mod('sight');
      const { LAYOUTS } = await w.__calc.mod('terrain-11e');
      const d = w.__calc.board();
      const pieces = LAYOUTS.find((l: any) => l.id === d.layout).pieces;
      const mine = d.units.filter((u: any) => u.tk.startsWith(`${side}:`));
      const acc = new Array(44 * 60).fill(0), adv = new Array(44 * 60).fill(0);
      const shooters = mine.filter((u: any) => u.ranges.length);
      for (const u of shooters) { const v = S.shotReachCells(u, pieces, { move: u.move, range: Math.max(...u.ranges) }); for (let k = 0; k < v.cells.length; k++) if (v.cells[k]) acc[k] = 1; }
      for (const u of shooters.filter((x: any) => x.assaultRanges?.length)) { const v = S.shotReachCells(u, pieces, { move: u.move + S.advanceMax(u.advance), range: Math.max(...u.assaultRanges) }); for (let k = 0; k < v.cells.length; k++) if (v.cells[k] && !acc[k]) adv[k] = 1; }
      const charges = mine.map((u: any) => ({ models: u.models.map((m: any) => ({ x: u.x + m.dx, y: u.y + m.dy, fp: m.fp })), likely: S.chargeReach(u.move, 0.8), possible: S.chargeReach(u.move, 0.4) }));
      return { shoot: shooters.length ? acc : null, adv, charges, units: mine.length };
    }, X);
    const grid = (cells: number[] | null) => (cells ? { cols: 44, rows: 60, step: 1, cells } : null);
    const ours = dangerLayer({ side: X, color: CALC_COLORS[X], shoot: grid(geo.shoot), shootAdvance: grid(geo.adv), charges: geo.charges }).svg as string;
    for (const s of ['#dz-blur', '#dz-board', '#dz-hatch', '#dz-hatch-adv', '#danger-layer']) await report(`danger from ${X} ${s} (${geo.units} units)`, s, ours);
    if (X === 'B') await page.locator('#board-svg').screenshot({ path: join(out, 'calc-danger-B.png') });
  }
  await page.tap('button[data-action="board-danger"][data-value="off"]').catch(() => undefined);

  // 5. a turn step: the selected unit moved 4" — its move trail and where it started (dashed, with the move ring)
  await page.tap('button[data-action="board-step-add"]');
  const sel5 = (await board()).sel as string;
  const toScreen = (x: number, y: number) => page.evaluate(([bx, by]: [number, number]) => { const svg = document.getElementById('board-svg') as unknown as SVGSVGElement; const g = (document.getElementById('board-rot') ?? svg) as unknown as SVGGraphicsElement; const pt = svg.createSVGPoint(); pt.x = bx; pt.y = by; const q = pt.matrixTransform(g.getScreenCTM()!); return { x: q.x, y: q.y }; }, [x, y]);
  {
    const t = (await board()).units.find((u: { tk: string }) => u.tk === sel5);
    await page.locator('#board-host').scrollIntoViewIfNeeded();
    const p0 = await toScreen(t.x, t.y), p1 = await toScreen(t.x, t.y + 4);
    await page.mouse.move(p0.x, p0.y); await page.mouse.down();
    for (let k = 1; k <= 8; k++) await page.mouse.move(p0.x + (p1.x - p0.x) * k / 8, p0.y + (p1.y - p0.y) * k / 8);
    await page.mouse.up();
  }
  await page.locator('#board-trails-chip').tap();
  await page.waitForSelector('#board-svg #board-trails');
  {
    const b = await board();
    const trails = b.trailList as TrailRecord[];
    check(trails.length >= 1, `${trails.length} trail(s): ${trails.map((r) => `${r.tk} ${r.dist.toFixed(1)}"`).join(', ')}`);
    // the label scale follows the calc's zoom (fontK): read from its first label (font-size = 0.85 x fontK)
    const fs = Number(await page.locator('#board-svg #board-trails text').first().getAttribute('font-size'));
    const fontK = Math.round((fs / 0.85) * 1e6) / 1e6;
    await report(`move trails (fontK ${fontK})`, '#board-trails', trailsLayer({ trails, fontK }).svg as string);
    const u = b.units.find((x: { tk: string }) => x.tk === sel5);
    const tr = trails.find((r) => r.tk === sel5);
    if ((await page.locator(`#board-svg [data-start="${sel5}"]`).count()) && u && tr) {
      await report('turn-start outline (dashed bases)', `[data-start="${sel5}"]`, startOutlineLayer({ unit: sel5, at: tr.from, models: u.models, color: CALC_COLORS[sel5.split(':')[0] as 'A' | 'B'] }).svg as string);
    } else check(false, `no turn-start outline drawn for ${sel5} (sel ${b.sel})`);
    await page.locator('#board-svg').screenshot({ path: join(out, 'calc-trails.png') });
  }
  check(errs.length === 0, 'no page errors', errs.join(' | '));
} finally {
  await browser.close();
  await server.close?.();
}
console.log(fails ? `${fails} FAILED` : 'all identical');
process.exit(fails ? 1 : 0);
