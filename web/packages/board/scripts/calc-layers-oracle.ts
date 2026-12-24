/* eslint-disable @typescript-eslint/no-explicit-any -- the calc page's untyped debug globals (window.__calc) and module objects */
// One board S4 gate: @w40k/board layer producers (src/layers.ts) draw the Combat Calc's overlays
// element for element. Runs the real calc (relay server) in Chromium, turns each overlay on, reads
// the calc's own geometry (window.__calc.board()) and compares the calc's DOM with the producer's
// markup parsed by the same browser (outerHTML, element by element).
//
// Run: node packages/board/scripts/calc-layers-oracle.ts [--out dir] [--desktop]   (--desktop: a 1440 x 1000 window, not a Pixel 7)   (after the app move: node tools/e2e/ensure-built.mjs first; needs server/node_modules)
import { existsSync, mkdtempSync, mkdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { arriveLayer, CALC_COLORS, dangerLayer, detectRingLayer, heatLayer, measureLayer, seeLayer, sightLinesLayer, rangeRingsLayer, screenLayer, startOutlineLayer, trailsLayer } from '../src/layers.ts';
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

// The layer producers as one browser script (vite library build, in memory): the shade's PNG is made by
// the page's own canvas, so the producer runs there and its data URL is compared byte for byte.
const { build } = (await import('vite')) as any;
const built = await build({ configFile: false, logLevel: 'warn', build: { write: false, minify: false, lib: { entry: fileURLToPath(new URL('../src/layers.ts', import.meta.url)), formats: ['iife'], name: 'W40kLayers', fileName: 'w40k-layers' } } });
const LAYERS_JS: string = (Array.isArray(built) ? built[0] : built).output[0].code;

const server = await startRelay({ dbPath: join(mkdtempSync(join(tmpdir(), 'w40k-layers-')), 'e2e.db') });
const browser = await chromium.launch(launchOptions());
try {
  const desktop = process.argv.includes('--desktop');
  const ctx = await browser.newContext(desktop ? { viewport: { width: 1440, height: 1000 }, hasTouch: true } : { ...devices['Pixel 7'] });
  console.log(`device: ${desktop ? 'desktop 1440 x 1000' : 'Pixel 7'}`);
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

  // 1b. 👁 what the selected unit can see (sight.visibleCells over the layout's pieces, in the page)
  {
    const b = page.locator('button[data-action="board-ring"][data-k="see"]');
    // the chip sits in the unit's panel (folded on a phone): the calc's delegated data-action handler takes a click
    const toggleSee = () => page.evaluate(() => (document.querySelector('button[data-action="board-ring"][data-k="see"]') as HTMLElement).click());
    if (await b.count()) {
      await toggleSee();
      await page.waitForSelector('#board-svg #see-layer', { timeout: 30000 });
      const geo = await page.evaluate(async (tk: string) => {
        const w = window as any;
        const S = await w.__calc.mod('sight');
        const { LAYOUTS } = await w.__calc.mod('terrain-11e');
        const d = w.__calc.board();
        const u = d.units.find((x: any) => x.tk === tk);
        const v = S.visibleCells({ tk: u.tk, x: u.x, y: u.y, models: u.models, keywords: u.keywords }, LAYOUTS.find((l: any) => l.id === d.layout).pieces);
        return { cols: v.cols, rows: v.rows, step: v.step, cells: Array.from(v.cells as ArrayLike<number>) };
      }, String(st.sel));
      await report(`👁 what it can see (${geo.cells.filter(Boolean).length} squares)`, '#see-layer', seeLayer({ cells: geo, color: CALC_COLORS[side] }).svg as string);
      await page.locator('#board-svg').screenshot({ path: join(out, 'calc-see.png') });
      await toggleSee();
    } else check(false, 'no 👁 ring offered for the selected unit');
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
  // 4b. danger's 🔥 heat map from B: per 1" square the threats that reach it (boardview threatsAt, recomputed
  // here from the calc's sight / engine modules: every unit counted as melee, as the Orks and Custodes are)
  {
    await page.tap('button[data-action="board-danger"][data-value="B"]');
    const chip = page.locator('#board-heat-chip');
    if (await chip.count()) {
      await chip.first().tap();
      await page.waitForSelector('#board-svg #heat-layer');
      const h = await page.evaluate(async (side: string) => {
        const w = window as any;
        const S = await w.__calc.mod('sight');
        const E = await w.__calc.mod('engine');
        const toks = w.__calc.board().units.filter((u: any) => u.tk.startsWith(`${side}:`));
        const cells: Array<{ x: number; y: number; s: number }> = [];
        let max = 0;
        for (let y = 0; y < 60; y++) for (let x = 0; x < 44; x++) {
          const px = x + 0.5, py = y + 0.5;
          let sc = 0;
          for (const t of toks) {
            const maxR = t.ranges.length ? Math.max(...t.ranges) : 0;
            let dmin = Infinity;
            for (const m of t.models) dmin = Math.min(dmin, Math.hypot(px - (t.x + m.dx), py - (t.y + m.dy)) - Math.max(m.fp.r ?? 0, m.fp.rx ?? 0, m.fp.hw ?? 0));
            const shoot = maxR > 0 && dmin <= t.move + maxR;
            const aR = t.assaultRanges?.length ? Math.max(...t.assaultRanges) : 0;
            const advance = !shoot && aR > 0 ? S.advanceOdds(dmin - t.move - aR, t.advance) : 0;
            const charge = E.chargeOdds(E.chargeRollNeeded(Math.max(0, dmin - t.move)));
            if (shoot || advance > 0.005 || charge > 0.005) sc += (shoot ? 1 : advance) + charge;
          }
          if (sc > 0) { cells.push({ x, y, s: sc }); max = Math.max(max, sc); }
        }
        return { cells, max };
      }, 'B');
      await report(`🔥 heat map from B (${h.cells.length} squares, max ${h.max.toFixed(2)})`, '#heat-layer', heatLayer({ side: 'B', cells: h.cells, max: h.max }).svg as string);
      await page.locator('#board-svg').screenshot({ path: join(out, 'calc-heat-B.png') });
      await chip.first().tap();
    } else check(false, 'no 🔥 heat map chip with danger on');
  }
  await page.tap('button[data-action="board-danger"][data-value="off"]').catch(() => undefined);

  // 6. table set-up measurements (the layout's terrain areas and objectives, from the calc's own module)
  {
    const chip = page.locator('#board-measure-chip');
    if (await chip.count()) {
      await chip.first().tap();
      await page.waitForSelector('#board-svg #board-measure');
      const lay = await page.evaluate(async () => {
        const w = window as any;
        const { LAYOUTS } = await w.__calc.mod('terrain-11e');
        const d = w.__calc.board();
        return { pieces: LAYOUTS.find((l: any) => l.id === d.layout).pieces, objectives: d.objectives };
      });
      const fs = Number(await page.locator('#board-svg #board-measure text').first().getAttribute('font-size'));
      const fontK = Math.round((fs / 0.85) * 1e6) / 1e6;
      await report(`set-up measurements (${lay.pieces.length} pieces, ${lay.objectives.length} objectives, fontK ${fontK})`, '#board-measure', measureLayer({ pieces: lay.pieces, objectives: lay.objectives, fontK }).svg as string);
      await page.locator('#board-svg').screenshot({ path: join(out, 'calc-measure.png') });
      await chip.first().tap();
    } else check(false, 'no "Table set-up measurements" chip on this view');
  }

  // 7. the 👁 Sight tool: one model picked; a line to each enemy model it sees, a ring on each it does not
  // (sight.modelSees with the calc's 8 points round each base, recomputed in the page)
  {
    // as the calc's own Sight e2e: the selected unit dragged into the open middle of the table first
    {
      const b0 = await board();
      const t0 = b0.units.find((u: { tk: string }) => u.tk === String(b0.sel));
      await page.locator('#board-host').scrollIntoViewIfNeeded();
      const sc = (bx: number, by: number) => page.evaluate(([x, y]: [number, number]) => { const svg = document.getElementById('board-svg') as unknown as SVGSVGElement; const g = (document.getElementById('board-rot') ?? svg) as unknown as SVGGraphicsElement; const pt = svg.createSVGPoint(); pt.x = x; pt.y = y; const q = pt.matrixTransform(g.getScreenCTM()!); return { x: q.x, y: q.y }; }, [bx, by] as [number, number]);
      const p0 = await sc(t0.x, t0.y), p1 = await sc(30, 32);
      await page.mouse.move(p0.x, p0.y); await page.mouse.down();
      for (let k = 1; k <= 8; k++) await page.mouse.move(p0.x + (p1.x - p0.x) * k / 8, p0.y + (p1.y - p0.y) * k / 8);
      await page.mouse.up();
    }
    const bd7 = await board();
    for (const tk of [String(bd7.sel), ...bd7.units.filter((u: { tk: string }) => u.tk[0] !== String(bd7.sel)[0]).slice(0, 2).map((u: { tk: string }) => u.tk)]) {
    await page.evaluate(() => (document.getElementById('board-sight-chip') as HTMLElement | null)?.click());
    const t = (await board()).units.find((u: { tk: string }) => u.tk === tk);
    const m0 = t.models[0];
    await page.locator('#board-host').scrollIntoViewIfNeeded();
    const p = await page.evaluate(([bx, by]: [number, number]) => { const svg = document.getElementById('board-svg') as unknown as SVGSVGElement; const g = (document.getElementById('board-rot') ?? svg) as unknown as SVGGraphicsElement; const pt = svg.createSVGPoint(); pt.x = bx; pt.y = by; const q = pt.matrixTransform(g.getScreenCTM()!); return { x: q.x, y: q.y }; }, [t.x + m0.dx, t.y + m0.dy] as [number, number]);
    await page.mouse.click(p.x, p.y);
    if (await page.locator('#board-svg #sight-layer').count()) {
      const pick = await page.evaluate(() => { const g = document.querySelector('#board-svg #sight-layer') as HTMLElement; return { tk: g.dataset.tk!, i: Number(g.dataset.i) }; });
      const geo = await page.evaluate(async (pk: { tk: string; i: number }) => {
        const w = window as any;
        const S = await w.__calc.mod('sight');
        const { LAYOUTS } = await w.__calc.mod('terrain-11e');
        const d = w.__calc.board();
        const u = d.units.find((x: any) => x.tk === pk.tk);
        const others = d.units.filter((x: any) => x.tk[0] !== pk.tk[0]);
        const sees = S.modelSees(u, pk.i, others, LAYOUTS.find((l: any) => l.id === d.layout).pieces, undefined, { rim: 8 });
        const m = u.models[pk.i];
        return {
          from: { x: u.x + m.dx, y: u.y + m.dy, fp: m.fp },
          targets: others.flatMap((o: any, k: number) => o.models.map((mm: any, j: number) => ({ x: o.x + mm.dx, y: o.y + mm.dy, fp: mm.fp, sees: sees[k][j] }))),
        };
      }, pick);
      await report(`👁 Sight lines from ${pick.tk} model ${pick.i + 1} (${geo.targets.filter((x: any) => x.sees.any).length} of ${geo.targets.length} enemy models seen)`, '#sight-layer', sightLinesLayer({ tk: pick.tk, i: pick.i, from: geo.from, targets: geo.targets, color: CALC_COLORS[pick.tk[0] as 'A' | 'B'] }).svg as string);
      // the shading under it: the 1/8" edge (visibleCellsFine) swapped in a moment after the 1" squares
      await page.waitForSelector('#board-svg #sight-shade[data-fine="1"]', { timeout: 30000 });
      const shade = await page.evaluate(async ([pk, js]: [{ tk: string; i: number }, string]) => {
        const w = window as any;
        if (!w.W40kLayers) (0, eval)(js);
        const S = await w.__calc.mod('sight');
        const { LAYOUTS } = await w.__calc.mod('terrain-11e');
        const d = w.__calc.board();
        const u = d.units.find((x: any) => x.tk === pk.tk);
        const one = { ...u, models: [u.models[pk.i]] };
        const fine = S.visibleCellsFine(one, LAYOUTS.find((l: any) => l.id === d.layout).pieces, { rim: 8, levels: 3 });
        const color = pk.tk[0] === 'A' ? '#2a78d6' : '#d95926';
        const mine = w.W40kLayers.sightShadeLayer({ cells: { cols: fine.cols, rows: fine.rows, step: fine.step, cells: fine.cells }, color, fine: true, canvas: () => document.createElement('canvas') }).svg;
        const host = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
        host.innerHTML = mine;
        return { calc: document.querySelector('#board-svg #sight-shade')!.outerHTML, mine: host.querySelector('#sight-shade')!.outerHTML, seen: Array.from(fine.cells as ArrayLike<number>).filter(Boolean).length, step: fine.step };
      }, [pick, LAYERS_JS] as [{ tk: string; i: number }, string]);
      check(shade.calc === shade.mine, `👁 Sight shade from ${pick.tk}: ${shade.seen} squares of ${shade.step}" — PNG data URL and attributes identical (${shade.calc.length} chars)`, `calc ${shade.calc.slice(0, 200)}\n        mine ${shade.mine.slice(0, 200)}`);
      await page.locator('#board-svg').screenshot({ path: join(out, `calc-sight-${tk.replace(':', '')}.png`) });
    } else check(false, `the 👁 Sight tool drew no lines after picking a model of ${tk}`);
    await page.evaluate(() => (document.getElementById('board-sight-chip') as HTMLElement | null)?.click());
    }
  }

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
