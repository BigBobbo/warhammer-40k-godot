// End-to-end: the Board planner's operations as a @w40k/board PlannerSession will drive them (one board S5,
// boardview.mjs plannerHooks; the board's own gestures call the same functions). In the real page: the units on the
// board, select, a unit moved past its Move (Advanced automatically, saved, the map redrawn there), one base moved on its
// own (kept clear of the other bases), undo / redo, each unit's reach. Then the same move by a real drag still works.
// Phone (Pixel 7), then a desktop.
//
// Run: cd web && npm run test:e2e:calc:planner   (screenshots to $CALC_SHOTS, default web/test-results/screenshots/)
import { mkdtempSync, readFileSync } from 'fs';
import { tmpdir } from 'os';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';
import { createRequire } from 'module';
import { startRelay, launchOptions, shotDir, WEB_SHOT_DIR } from '../../../tools/e2e/harness.mjs';

const require = createRequire(import.meta.url);
let pw;
try { pw = await import('playwright'); } catch { pw = require('playwright'); }
const { chromium, devices } = pw;

const here = dirname(fileURLToPath(import.meta.url));
const dbDir = mkdtempSync(join(tmpdir(), 'w40k-calc-planner-'));
const SHOTS = shotDir('CALC_SHOTS', { fallback: WEB_SHOT_DIR });
const ORKS = readFileSync(join(here, '..', 'fixtures', 'gw-orks-1000.txt'), 'utf8');

let failures = 0;
function check(label, cond, detail = '') {
  if (cond) console.log(`  ok   ${label}`);
  else { failures++; console.error(`  FAIL ${label}${detail ? ' — ' + detail : ''}`); }
}

const server = await startRelay({ dbPath: join(dbDir, 'e2e.db') });
const BASE = server.base;

async function run(browser, dev, tag) {
  const ctx = await browser.newContext(dev ? { ...devices[dev] } : { viewport: { width: 1440, height: 1000 } });
  const page = await ctx.newPage();
  const errs = [];
  page.on('console', m => { if (m.type() === 'error') errs.push(m.text()); });
  page.on('pageerror', e => errs.push(String(e)));
  const tap = (sel) => (dev ? page.locator(sel).first().tap() : page.locator(sel).first().click());
  await page.goto(`${BASE}/calc/`);
  await page.waitForSelector('textarea[data-side="A"]', { timeout: 30000 });
  await page.fill('textarea[data-side="A"]', ORKS);
  await tap('button[data-action="parse"][data-side="A"]');
  await tap('#practice-start-B');
  await page.waitForSelector('#board-svg');
  // place a few units (each button sets one up), so one of them has several models
  if ((await page.locator('button[data-action="board-place-all"][data-side="A"]').count()) > 0) await tap('button[data-action="board-place-all"][data-side="A"]');
  else await tap('button[data-action="board-place"][data-side="A"]');
  await tap('button[data-action="board-step-add"]');
  check(`${tag}: Turn 1`, (await page.evaluate(() => window.__calc.board().cur)) === 1);

  // the planner, as a session sees it
  const P = (body, arg) => page.evaluate(([b, a]) => { const h = window.__calc.board().planner(); return new Function('h', 'a', b)(h, a); }, [body, arg]);
  const units = await P('return h.units()');
  check(`${tag}: units(): the placed units with their models (inches, footprint)`, units.length >= 2 && units.some(u => u.models.length >= 2) && units.every(u => /^A:/.test(u.tk) && u.models.length > 0 && u.models.every(m => m.fp && Number.isFinite(m.dx))), JSON.stringify(units.slice(0, 1)));
  check(`${tag}: board: 44 x 60`, JSON.stringify(await P('return h.board')) === '{"w":44,"h":60}');
  const u0 = units.find(u => u.models.length >= 2) ?? units[0], tk = u0.tk;
  const reach = await P('return h.reach(a)', tk);
  const M = (await page.evaluate(k => window.__calc.board().units.find(u => u.tk === k).move, tk));
  check(`${tag}: reach(): Move M, Advance M+6, Charge M+7 (the calc's rings)`, reach && reach.move === M && reach.advance === M + 6 && reach.charge === M + 7, JSON.stringify(reach));

  const was = await P('return h.selected()');
  await P('h.tapUnit(a)', tk);
  const now = await P('return h.selected()');
  check(`${tag}: tapUnit(): selects it, or lets it go when it was selected (as a tap on the map)`, was === tk ? now === null : now === tk, JSON.stringify({ was, now }));
  if (now !== tk) await P('h.tapUnit(a)', tk);
  const tappedAt = await page.evaluate(() => performance.now());
  check(`${tag}: tapUnit() again: selected`, (await P('return h.selected()')) === tk);

  // a unit moved past its Move: live position, then endMove -> Advanced (auto), saved, redrawn there
  const to = { x: u0.x, y: Math.min(58, u0.y + M + 2) };
  const live = await P('return h.moveUnit(a.tk, a.x, a.y)', { tk, ...to });
  check(`${tag}: moveUnit(): live position, clamped to the board`, live && Math.abs(live.x - to.x) < 1e-9 && Math.abs(live.y - to.y) < 1e-9, JSON.stringify(live));
  const off = await P('return h.moveUnit(a, -5, 999)', tk);
  check(`${tag}: moveUnit() off the board: clamped to its edge`, off.x === 0 && off.y === 60, JSON.stringify(off));
  await P('h.moveUnit(a.tk, a.x, a.y); h.endMove(a.tk)', { tk, ...to });
  const tr = await P('return h.trail(a)', tk);
  check(`${tag}: endMove(): moved ${M + 2}" > M${M}": Advanced automatically`, tr && tr.how === 'adv' && Math.abs(tr.dist - (to.y - u0.y)) < 0.05, JSON.stringify(tr));
  const drawn = await page.evaluate(k => document.querySelector(`#board-svg .tok[data-tok="${k}"]`)?.getAttribute('transform') ?? '', tk);
  check(`${tag}: the map is redrawn with the unit there`, drawn === `translate(${Math.round(to.x * 100) / 100},${Math.round(to.y * 100) / 100})`, drawn);
  check(`${tag}: ⏩ on its name on the map`, (await page.evaluate(k => document.querySelector(`#board-svg .tok[data-tok="${k}"] > text`)?.textContent ?? '', tk)).startsWith('⏩'));
  await page.locator('#board-host').scrollIntoViewIfNeeded();
  await page.screenshot({ path: join(SHOTS, `calc_planner_1_${tag}_moved.png`) });

  // undo / redo: the saved move goes back and comes again
  check(`${tag}: undo(): true`, await P('return h.undo()'));
  const back = (await P('return h.units()')).find(u => u.tk === tk);
  check(`${tag}: undo(): the unit is back where it was`, Math.abs(back.x - u0.x) < 1e-9 && Math.abs(back.y - u0.y) < 1e-9, JSON.stringify([back.x, back.y, u0.x, u0.y]));
  check(`${tag}: redo(): true, and it is moved again`, (await P('return h.redo()')) && Math.abs((await P('return h.units()')).find(u => u.tk === tk).y - to.y) < 1e-9);

  // one base on its own, pushed onto another base of its unit: it stays clear of it
  const u1 = (await P('return h.units()')).find(u => u.tk === tk);
  check(`${tag}: a unit with several models to move one base`, u1.models.length >= 2, String(u1.models.length));
  if (u1.models.length >= 2) {
    const a = u1.models[1], b = u1.models[0];
    const got = await P('const r = h.moveModel(a.tk, 1, a.x, a.y); h.endModelMove(a.tk); return r', { tk, x: u1.x + b.dx, y: u1.y + b.dy });
    const after = (await P('return h.units()')).find(u => u.tk === tk);
    const m1 = after.models[1], m0 = after.models[0];
    const gap = Math.hypot((after.x + m1.dx) - (after.x + m0.dx), (after.y + m1.dy) - (after.y + m0.dy));
    const r = (m) => m.fp.r ?? Math.max(m.fp.rx ?? 0, m.fp.hw ?? 0);
    check(`${tag}: moveModel() onto another base: pushed clear of it (centres ${gap.toFixed(2)}" apart, bases ${(r(m0) + r(m1)).toFixed(2)}")`, got && gap >= r(m0) + r(m1) - 0.02, JSON.stringify({ got, gap }));
    check(`${tag}: endModelMove(): saved (undo takes the base back)`, await P('return h.undo()'));
    await P('h.redo()');
  }

  // the board's own drag (the same operations) still moves the unit
  // (two taps on a unit within 400 ms are a double-tap, which moves its models one by one: a fast CI runner got here in
  // 310 ms and dragged one base instead of the unit)
  await page.waitForFunction(t => performance.now() - t > 450, tappedAt);
  await P('h.tapUnit(a)', tk); // let it go (selected above)
  check(`${tag}: tapUnit() later: let go, not a double-tap`, (await P('return h.selected()')) === null && !(await page.evaluate(() => window.__calc.board().modelsOf)));
  const t2 = (await P('return h.units()')).find(u => u.tk === tk);
  const toScreen = (x, y) => page.evaluate(([bx, by]) => { const svg = document.getElementById('board-svg'); const g = document.getElementById('board-rot') ?? svg; const pt = svg.createSVGPoint(); pt.x = bx; pt.y = by; const q = pt.matrixTransform(g.getScreenCTM()); return { x: q.x, y: q.y }; }, [x, y]);
  await page.locator('#board-host').scrollIntoViewIfNeeded();
  const p0 = await toScreen(t2.x, t2.y), p1 = await toScreen(t2.x, t2.y - 2);
  await page.mouse.move(p0.x, p0.y); await page.mouse.down();
  for (let i = 1; i <= 8; i++) await page.mouse.move(p0.x + (p1.x - p0.x) * i / 8, p0.y + (p1.y - p0.y) * i / 8);
  await page.mouse.up();
  const t3 = (await P('return h.units()')).find(u => u.tk === tk);
  check(`${tag}: a real drag still moves it (by about 2")`, Math.abs((t2.y - t3.y) - 2) < 0.3, JSON.stringify([t2.y, t3.y]));
  await page.screenshot({ path: join(SHOTS, `calc_planner_2_${tag}_dragged.png`) });
  check(`${tag}: no console errors`, errs.length === 0, errs.join(' | '));
  await ctx.close();
}

try {
  const browser = await chromium.launch(launchOptions());
  await run(browser, 'Pixel 7', 'phone');
  await run(browser, null, 'desktop');
  await browser.close();
} catch (err) {
  failures++;
  console.error(err);
} finally {
  server.kill();
}
console.log(failures ? `\n${failures} FAILED` : '\nall passed');
process.exit(failures ? 1 : 0);
