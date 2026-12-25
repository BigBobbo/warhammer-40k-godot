// End-to-end (one board P0, the planner -> BoardUI move): every gesture of the calc's Board, by real pointer events,
// recorded as a path-independent trace (board inches, selections, modes) and compared with a golden trace. The golden
// is the calc's own board's (fixtures/board-gestures.golden.json; CALC_BOARD=legacy: /calc/?board=legacy, kept for one
// release); the Board on BoardUI (the default since one board P5: /calc/?board=ui) must reproduce it, gesture by
// gesture, before the old board code can go. A gesture a path cannot do yet
// is reported as PENDING with the reason (the map rotation on the BoardUI path, parked for the user), never skipped
// silently. Phone (Pixel 7: taps, pinch), then a desktop (mouse: wheel).
//
//   cd web && npm run test:e2e:calc:gestures                 (the Board on BoardUI, compared with the golden)
//   CALC_BOARD=legacy npm run test:e2e:calc:gestures         (the calc's own board)
//   CALC_BOARD=legacy node apps/calc/e2e/e2e-calc-board-gestures.mjs --update  (rewrite the golden from the calc's board)
import { mkdtempSync, readFileSync, writeFileSync, existsSync } from 'fs';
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
const dbDir = mkdtempSync(join(tmpdir(), 'w40k-calc-gestures-'));
const SHOTS = shotDir('CALC_SHOTS', { fallback: WEB_SHOT_DIR });
const fx = (n) => readFileSync(join(here, '..', 'fixtures', n), 'utf8');
// (the URL names the board either way: ?board=legacy is the calc's own board, ?board=ui the Board on BoardUI)
const PATH = process.env.CALC_BOARD === 'legacy' ? 'calc' : 'ui';
// CALC_ROT=90: every gesture on the map turned a quarter (the 🔄 button first), against its own golden
const ROT = Number(process.env.CALC_ROT ?? 0);
const GOLDEN = join(here, '..', 'fixtures', ROT ? `board-gestures-${ROT}.golden.json` : 'board-gestures.golden.json');
const UPDATE = process.argv.includes('--update');
if (UPDATE && PATH !== 'calc') throw new Error('--update writes the golden from the calc\'s own board (CALC_BOARD=legacy)');

// What the BoardUI path cannot do yet, with the reason (each is listed as PENDING, not compared). The map rotation is
// BoardUI's view rotation since the user's P3 decision (nothing pending there).
const PENDING = {};

let failures = 0, pending = 0;
function check(label, cond, detail = '') {
  if (cond) console.log(`  ok   ${label}`);
  else { failures++; console.error(`  FAIL ${label}${detail ? ' — ' + detail : ''}`); }
}
const r1 = (v) => (v == null ? v : Math.round(v * 10) / 10);

const server = await startRelay({ dbPath: join(dbDir, 'e2e.db') });
const BASE = server.base;

/** The board path's geometry, in the page: board inches <-> screen, the board's element, the visible region. */
const geo = {
  calc: {
    svg: '#board-svg',
    // the turned map group (#board-rot) carries the inches -> screen transform
    toScreen: (page, x, y) => page.evaluate(([bx, by]) => { const svg = document.getElementById('board-svg'); const g = svg.querySelector('#board-rot') ?? svg; const pt = svg.createSVGPoint(); pt.x = bx; pt.y = by; const q = pt.matrixTransform(g.getScreenCTM()); return { x: q.x, y: q.y }; }, [x, y]),
    region: (page) => page.evaluate(() => {
      const svg = document.getElementById('board-svg'), g = svg.querySelector('#board-rot') ?? svg, r = svg.getBoundingClientRect(), m = g.getScreenCTM().inverse();
      const at = (cx, cy) => { const pt = svg.createSVGPoint(); pt.x = cx; pt.y = cy; const q = pt.matrixTransform(m); return [q.x, q.y]; };
      const pts = [at(r.left, r.top), at(r.right, r.top), at(r.left, r.bottom), at(r.right, r.bottom)];
      const xs = pts.map(p => p[0]), ys = pts.map(p => p[1]);
      return { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) };
    }),
  },
  // one board P1: BoardUI over PlannerSession (boardui.mjs) draws in board px (40 / inch), camera = the viewBox
  ui: {
    svg: '#board-ui svg.w40k-board',
    toScreen: async (page, x, y) => (await page.waitForSelector('#board-ui svg.w40k-board'), page.evaluate(([bx, by]) => { const svg = document.querySelector('#board-ui svg.w40k-board'); const g = svg.querySelector('g.w40k-rot') ?? svg; const pt = svg.createSVGPoint(); pt.x = bx * 40; pt.y = by * 40; const q = pt.matrixTransform(g.getScreenCTM()); return { x: q.x, y: q.y }; }, [x, y])),
    region: (page) => page.evaluate(() => {
      const svg = document.querySelector('#board-ui svg.w40k-board'), r = svg.getBoundingClientRect(), m = (svg.querySelector('g.w40k-rot') ?? svg).getScreenCTM().inverse();
      const at = (cx, cy) => { const pt = svg.createSVGPoint(); pt.x = cx; pt.y = cy; const q = pt.matrixTransform(m); return [q.x / 40, q.y / 40]; };
      const pts = [at(r.left, r.top), at(r.right, r.top), at(r.left, r.bottom), at(r.right, r.bottom)];
      const xs = pts.map(p => p[0]), ys = pts.map(p => p[1]);
      return { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) };
    }),
  },
};

async function run(browser, dev, tag) {
  const G = geo[PATH];
  if (!G) throw new Error(`the ${PATH} board path is not built yet (one board P1)`);
  const ctx = await browser.newContext(dev ? { ...devices[dev] } : { viewport: { width: 1440, height: 1000 } });
  const page = await ctx.newPage();
  const errs = [];
  page.on('console', m => { if (m.type() === 'error') errs.push(m.text()); });
  page.on('pageerror', e => errs.push(String(e)));
  const touch = !!dev;
  const tapAt = async (p) => (touch ? page.touchscreen.tap(p.x, p.y) : page.mouse.click(p.x, p.y));
  // a double-tap as the player makes it: two taps 60 ms apart by their input times (CDP event timestamps), however
  // long the page takes over the first (Playwright's taps wait for it, so under load they came out further apart)
  const doubleTapAt = async (p) => {
    const cdp = await ctx.newCDPSession(page), t0 = Date.now() / 1000;
    const steps = [['down', 0], ['up', 0.01], ['down', 0.06], ['up', 0.07]];
    if (touch) {
      for (const [k, dt] of steps) await cdp.send('Input.dispatchTouchEvent', { type: k === 'down' ? 'touchStart' : 'touchEnd', touchPoints: k === 'down' ? [{ x: p.x, y: p.y, id: 1 }] : [], timestamp: t0 + dt });
    } else {
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: p.x, y: p.y, timestamp: t0 - 0.01 });
      for (const [k, dt] of steps) await cdp.send('Input.dispatchMouseEvent', { type: k === 'down' ? 'mousePressed' : 'mouseReleased', x: p.x, y: p.y, button: 'left', buttons: k === 'down' ? 1 : 0, clickCount: dt < 0.05 ? 1 : 2, timestamp: t0 + dt });
    }
    await cdp.detach();
  };
  // board points on screen, scrolled into view first (as a player scrolls to them): centred on their midpoint
  const inView = async (pts) => {
    const vh = page.viewportSize().height;
    const scr = await Promise.all(pts.map(([x, y]) => G.toScreen(page, x, y)));
    const lo = Math.min(...scr.map(q => q.y)), hi = Math.max(...scr.map(q => q.y));
    if (lo < 60 || hi > vh - 60) await page.evaluate((dy) => window.scrollBy(0, dy), (lo + hi) / 2 - vh / 2);
    return Promise.all(pts.map(([x, y]) => G.toScreen(page, x, y)));
  };
  const tapIn = async (x, y) => tapAt((await inView([[x, y]]))[0]);
  const tapSel = (sel) => (touch ? page.locator(sel).first().tap() : page.locator(sel).first().click());
  // the board's own buttons (tool modes, undo / redo, sight, turn): pressed directly, wherever the layout puts them
  // (they are not the gestures under test; a folded panel on a phone may hide them)
  const press = (sel) => page.locator(sel).first().evaluate(el => el.click());
  const dragIn = async (a, b, steps = 8) => {
    const [p, q] = await inView([a, b]);
    await page.mouse.move(p.x, p.y); await page.mouse.down();
    for (let i = 1; i <= steps; i++) await page.mouse.move(p.x + (q.x - p.x) * i / steps, p.y + (q.y - p.y) * i / steps);
    await page.mouse.up();
  };
  // a base the player can tap: the map's unit is what is under that point (not a button or a panel over the map)
  const reachable = async (x, y) => { const q = await G.toScreen(page, x, y); return page.evaluate(([cx, cy]) => !!document.elementFromPoint(cx, cy)?.closest('[data-tok], #board-ui g.unit'), [q.x, q.y]); };
  const dbg = () => page.evaluate(() => { const d = window.__calc.board(); return { g: d.gestures, tokens: d.tokens, units: d.units.map(u => ({ tk: u.tk, x: u.x, y: u.y, models: u.models.map(m => ({ dx: m.dx, dy: m.dy })) })), st: d.stepTokens }; });
  const out = {};

  await page.goto(`${BASE}/calc/${PATH === 'ui' ? '?board=ui' : '?board=legacy'}`);
  await page.waitForSelector('textarea[data-side="A"]', { timeout: 30000 });
  await page.fill('textarea[data-side="A"]', fx('gw-space-wolves-2000.txt'));
  await tapSel('button[data-action="parse"][data-side="A"]');
  await page.fill('textarea[data-side="B"]', fx('gw-orks-1000.txt'));
  await tapSel('button[data-action="parse"][data-side="B"]');
  await tapSel('button[data-action="view"][data-value="board"]');
  await page.waitForSelector(G.svg);
  for (const X of ['A', 'B']) if (await page.locator(`button[data-action="board-place-all"][data-side="${X}"]`).count()) await tapSel(`button[data-action="board-place-all"][data-side="${X}"]`);
  // a turned map: 🔄 once per quarter, then every gesture as on that map
  for (let q = 0; q < ROT / 90; q++) { await press('#board-turn-map'); await page.waitForTimeout(250); }
  if (ROT) {
    await page.waitForSelector(G.svg);
    const rot = (await page.evaluate(() => window.__calc.board().gestures.rot));
    const viewRot = PATH === 'ui' ? await page.evaluate(() => Number(document.querySelector('#board-ui svg.w40k-board')?.getAttribute('data-rot') ?? 0)) : rot;
    check(`${tag}: the map is turned ${ROT}° (the calc: ${rot}°, the board's view: ${viewRot}°)`, rot === ROT && viewRot === ROT);
  }
  await page.locator(G.svg).scrollIntoViewIfNeeded();

  // scout ghost (Deploy step): select a unit with Scouts, ▶ its Scout move (a dashed ghost), drag the ghost 1" on:
  // the ghost moves, the unit stays where it deployed
  out.scout = null;
  for (const u of (await dbg()).units.filter(x => x.tk.startsWith('A:'))) {
    if (!(await reachable(u.x + u.models[0].dx, u.y + u.models[0].dy))) continue;
    await tapIn(u.x + u.models[0].dx, u.y + u.models[0].dy);
    await page.waitForTimeout(450);
    if ((await dbg()).g.sel !== u.tk) continue;
    if (await page.locator('button[data-action="board-scout"]').count()) {
      // (the button may sit in a folded panel on a phone: it is not the gesture under test, so it is pressed directly)
      await page.locator('button[data-action="board-scout"]').first().evaluate(el => el.click());
      const d0 = await dbg();
      const sc0 = d0.st[u.tk]?.scout, u0 = d0.tokens.find(t => t.tk === u.tk);
      if (sc0) {
        // 1" back toward the unit (inside its Scout distance), grabbed by a base of the ghost the pointer reaches
        // (another unit may cover the ghost's centre)
        const vx = u0.x - sc0.x, vy = u0.y - sc0.y, n = Math.hypot(vx, vy) || 1;
        await inView([[sc0.x, sc0.y]]);
        let grab = await page.evaluate((tk) => {
          for (const el of document.querySelectorAll(`[data-scout="${tk}"] *`)) {
            const r = el.getBoundingClientRect(); if (!r.width) continue;
            const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
            if (document.elementFromPoint(cx, cy)?.closest(`[data-scout="${tk}"]`)) return { x: cx, y: cy };
          }
          return null;
        }, u.tk);
        // (the BoardUI path draws the ghost in a layer that takes no pointer hits: a ghost base with no unit over it)
        if (!grab) {
          for (const m of u.models) {
            const q = await G.toScreen(page, sc0.x + m.dx, sc0.y + m.dy);
            if (await page.evaluate(([cx, cy]) => { const el = document.elementFromPoint(cx, cy); return !!el && !el.closest('[data-tok], g.unit, button, a'); }, [q.x, q.y])) { grab = q; break; }
          }
        }
        if (grab) {
          const o = await G.toScreen(page, 0, 0), e = await G.toScreen(page, vx / n, vy / n);
          await page.mouse.move(grab.x, grab.y); await page.mouse.down();
          for (let k = 1; k <= 8; k++) await page.mouse.move(grab.x + (e.x - o.x) * k / 8, grab.y + (e.y - o.y) * k / 8);
          await page.mouse.up();
        }
        const d1 = await dbg();
        const sc1 = d1.st[u.tk]?.scout, u1 = d1.tokens.find(t => t.tk === u.tk);
        out.scout = { moved: r1(Math.hypot(sc1.x - sc0.x, sc1.y - sc0.y)), unit: [r1(u1.x - u0.x), r1(u1.y - u0.y)] };
      }
      break;
    }
  }
  // let go of the selection
  { const sel = (await dbg()).g.sel; if (sel) { const u = (await dbg()).units.find(x => x.tk === sel); await tapIn(u.x + u.models[0].dx, u.y + u.models[0].dy); await page.waitForTimeout(450); } }

  // a turn step: moves are planned from here
  await tapSel('button[data-action="board-step-add"]');
  await page.waitForTimeout(200);
  let d = await dbg();
  const pick = async (pred) => { for (const u of d.units.filter(pred)) if (await reachable(u.x + u.models[0].dx, u.y + u.models[0].dy)) return u; return null; };
  const unitA = await pick(u => u.tk.startsWith('A:') && u.models.length >= 3), unitB = await pick(u => u.tk.startsWith('B:'));
  if (!unitA || !unitB) throw new Error('no unit of each army that a tap can reach');
  const baseOf = (u, i = 0) => [u.x + u.models[i].dx, u.y + u.models[i].dy];

  // tap: select mine, pick theirs as the target, tap mine again to let go
  await tapIn(...baseOf(unitA));
  await page.waitForTimeout(450);   // (not a double-tap)
  const s1 = (await dbg()).g;
  await tapIn(...baseOf(unitB));
  await page.waitForTimeout(450);
  const s2 = (await dbg()).g;
  out.select = { mine: s1.sel === unitA.tk, target: s2.sel === unitA.tk && s2.sel2 === unitB.tk };

  // drag a unit as a block: 2" right, 3" down
  d = await dbg();
  const a0 = d.tokens.find(t => t.tk === unitA.tk);
  await dragIn(baseOf(unitA), [baseOf(unitA)[0] + 2, baseOf(unitA)[1] + 3]);
  await page.waitForTimeout(450);
  d = await dbg();
  const a1 = d.tokens.find(t => t.tk === unitA.tk);
  out.drag = [r1(a1.x - a0.x), r1(a1.y - a0.y)];
  // undo / redo (the board's Undo / Redo buttons)
  await press('#board-undo');
  const a2 = (await dbg()).tokens.find(t => t.tk === unitA.tk);
  await press('#board-redo');
  const a3 = (await dbg()).tokens.find(t => t.tk === unitA.tk);
  out.undo = { back: [r1(a2.x - a0.x), r1(a2.y - a0.y)], again: [r1(a3.x - a0.x), r1(a3.y - a0.y)] };

  // one base on its own (models mode: a double-tap on the unit), 1" left
  d = await dbg();
  const uA = d.units.find(u => u.tk === unitA.tk);
  const [pA] = await inView([baseOf(uA)]);
  await doubleTapAt(pA);
  await page.waitForTimeout(300);
  const mOn = (await dbg()).g.modelsOf;
  // the base farthest from the unit's centre, 1" further out (clear of the other bases)
  let i = 0, far = -1;
  uA.models.forEach((m, j) => { const dd = Math.hypot(m.dx, m.dy); if (dd > far) { far = dd; i = j; } });
  const b0 = baseOf(uA, i), out1 = [uA.models[i].dx / (far || 1), uA.models[i].dy / (far || 1)];
  await dragIn(b0, [b0[0] + out1[0], b0[1] + out1[1]]);
  d = await dbg();
  const uA2 = d.units.find(u => u.tk === unitA.tk);
  const b1 = baseOf(uA2, i);
  out.model = { on: mOn === unitA.tk, moved: r1(Math.hypot(b1[0] - b0[0], b1[1] - b0[1])), unitStays: [r1(uA2.x - uA.x), r1(uA2.y - uA.y)] };
  if ((await dbg()).g.modelsOf) await press('button[data-action="board-models"]').catch(() => {});

  // the ruler: 12" straight down from an empty spot
  await press('button[data-action="board-mode"][data-value="ruler"]');
  await dragIn([4, 20], [4, 32]);
  const ru = (await dbg()).g.ruler;
  out.ruler = ru ? r1(Math.hypot(ru.x2 - ru.x1, ru.y2 - ru.y1)) : null;
  // base to base (📐 Bases): drag from my unit's base to theirs
  await press('button[data-action="board-mode"][data-value="meas"]');
  // (a tap puts one end, a second tap the other)
  d = await dbg();
  await tapIn(...baseOf(d.units.find(u => u.tk === unitA.tk)));
  await page.waitForTimeout(450);
  await tapIn(...baseOf(d.units.find(u => u.tk === unitB.tk)));
  await page.waitForTimeout(200);
  const me = (await dbg()).g.meas;
  out.meas = me ? { edge: r1(me.edge), centre: r1(me.centre) } : null;
  await press('button[data-action="board-mode"][data-value="move"]');

  // 👁 Sight: the tool, then a model
  if (await page.locator('#board-sight-chip').count()) {
    await press('#board-sight-chip');
    d = await dbg();
    const uB = d.units.find(u => u.tk === unitB.tk);
    await tapIn(...baseOf(uB, 0));
    await page.waitForTimeout(200);
    const sg = (await dbg()).g.sight;
    out.sight = sg ? { tk: sg.tk === unitB.tk, i: sg.i } : null;
    await press('#board-sight-chip');
  } else out.sight = 'no sight tool on screen';

  // the camera: zoom in (wheel on a desktop, pinch on a phone), then pan by a drag on an empty spot
  const reg0 = await G.region(page);
  const box = await page.locator(G.svg).boundingBox();
  const vp = page.viewportSize();
  // a spot on the visible map with the map itself under it (not a unit, a marker, a button or a panel over the map)
  // and room for two fingers 120 px either side
  const onMap = (spread) => page.evaluate(([b, h, sp, sel]) => {
    const free = (x, y) => { const el = document.elementFromPoint(x, y); return !!el && !!el.closest(sel) && !el.closest('[data-tok],[data-scout],[data-meas],[data-model],g.unit,a,button'); };
    const top = Math.max(b.y, 0) + 20, bottom = Math.min(b.y + b.height, h) - 20;
    for (let y = top; y < bottom; y += 15) for (let x = b.x + 15 + sp; x < b.x + b.width - 15 - sp; x += 15) {
      if (free(x, y) && (!sp || (free(x - sp, y) && free(x + sp, y)))) return { x, y };
    }
    return null;
  }, [box, vp.height, spread, G.svg]);
  const mid = (await onMap(touch ? 120 : 0)) ?? { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  if (touch) {
    const cdp = await ctx.newCDPSession(page);
    const pts = (k) => [{ x: mid.x - 40 - k, y: mid.y, id: 1 }, { x: mid.x + 40 + k, y: mid.y, id: 2 }];
    // (one finger, then the second: as a hand does)
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: pts(0).slice(0, 1) });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: pts(0) });
    for (let k = 10; k <= 80; k += 10) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: pts(k) });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  } else {
    await page.mouse.move(mid.x, mid.y);
    await page.mouse.wheel(0, -100);
  }
  await page.waitForTimeout(200);
  const pageZoom = await page.evaluate(() => visualViewport.scale);
  const reg1 = await G.region(page);
  out.zoom = { [touch ? 'pinch' : 'wheel']: r1((reg1.x1 - reg1.x0) / (reg0.x1 - reg0.x0)), page: r1(pageZoom) };
  // pan: an empty spot inside the visible part of the map, dragged 100 px right
  const empty = await onMap(0);
  if (!empty) throw new Error(`no empty spot on the visible map to pan from: box ${JSON.stringify(box)}`);
  if (touch) {
    const cdp = await ctx.newCDPSession(page);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: empty.x, y: empty.y, id: 1 }] });
    for (let k = 1; k <= 8; k++) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: empty.x + 100 * k / 8, y: empty.y, id: 1 }] });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  } else {
    await page.mouse.move(empty.x, empty.y); await page.mouse.down();
    for (let k = 1; k <= 8; k++) await page.mouse.move(empty.x + 100 * k / 8, empty.y);
    await page.mouse.up();
  }
  const reg2 = await G.region(page);
  // screen px per board inch now (any turn: two board points an inch apart)
  const inch0 = await G.toScreen(page, 10, 10), inch1 = await G.toScreen(page, 11, 10);
  const pxPerIn = Math.hypot(inch1.x - inch0.x, inch1.y - inch0.y);
  out.pan = { dx: r1((reg1.x0 - reg2.x0) * pxPerIn / 100), dy: r1((reg1.y0 - reg2.y0) * pxPerIn / 100) };   // map moved with the finger: 1.0 = exactly

  // the ＋ / ⤢ buttons: zoom in, then fit the whole board again
  await press('button[data-action="board-zoom"][data-z="0"]');
  await page.waitForTimeout(150);
  const regF = await G.region(page);
  await press('button[data-action="board-zoom"][data-z="0.7"]');
  await page.waitForTimeout(150);
  const regI = await G.region(page);
  await press('button[data-action="board-zoom"][data-z="0"]');
  await page.waitForTimeout(150);
  const regF2 = await G.region(page);
  out.buttons = { in: r1((regI.x1 - regI.x0) / (regF.x1 - regF.x0)), fit: r1((regF2.x1 - regF2.x0) / (regF.x1 - regF.x0)) };

  // the map's quarter turn
  if (PENDING.rotate) out.rotate = 'PENDING';
  else if (await page.locator('#board-turn-map').count()) {
    await press('#board-turn-map');
    out.rotate = (await dbg()).g.rot;
    await press('#board-turn-map'); await press('#board-turn-map'); await press('#board-turn-map');   // back to 0
  } else out.rotate = 'no turn-map button';

  await page.screenshot({ path: join(SHOTS, `calc_gestures_${PATH}${ROT ? `_rot${ROT}` : ''}_${tag}.png`) });
  check(`${tag}: no console errors`, errs.length === 0, errs.join(' | '));
  await ctx.close();
  return out;
}

try {
  const browser = await chromium.launch(launchOptions());
  const trace = { phone: await run(browser, 'Pixel 7', 'phone'), desktop: await run(browser, null, 'desktop') };
  await browser.close();
  console.log(`  trace (${PATH}): ${JSON.stringify(trace)}`);
  if (UPDATE) { writeFileSync(GOLDEN, JSON.stringify(trace, null, 1) + '\n'); console.log(`  golden written: ${GOLDEN}`); }
  if (!existsSync(GOLDEN)) throw new Error(`no golden trace (${GOLDEN}): run with --update on the calc's board first`);
  const golden = JSON.parse(readFileSync(GOLDEN, 'utf8'));
  for (const tag of Object.keys(golden)) {
    for (const [k, want] of Object.entries(golden[tag])) {
      const got = trace[tag]?.[k];
      if (got === 'PENDING') { pending++; console.log(`  PENDING ${tag}: ${k} — ${PENDING[k]}`); continue; }
      check(`${tag}: ${k} as on the calc's board (${JSON.stringify(want)})`, JSON.stringify(got) === JSON.stringify(want), `got ${JSON.stringify(got)}`);
    }
  }
  // sanity of the golden itself (what each gesture must do)
  for (const tag of Object.keys(trace)) {
    const t = trace[tag];
    check(`${tag}: a tap selects my unit, a tap on theirs makes it the target`, t.select.mine && t.select.target, JSON.stringify(t.select));
    check(`${tag}: a drag moves the unit 2" right, 3" down; Undo takes it back, Redo again`, JSON.stringify(t.drag) === '[2,3]' && JSON.stringify(t.undo.back) === '[0,0]' && JSON.stringify(t.undo.again) === '[2,3]', JSON.stringify([t.drag, t.undo]));
    check(`${tag}: models mode moves one base 1" out, the unit stays`, t.model.on && t.model.moved === 1 && JSON.stringify(t.model.unitStays) === '[0,0]', JSON.stringify(t.model));
    check(`${tag}: the Scout ghost moves 1", the unit stays where it deployed`, !!t.scout && t.scout.moved === 1 && JSON.stringify(t.scout.unit) === '[0,0]', JSON.stringify(t.scout));
    check(`${tag}: ＋ zooms in, ⤢ fits the board again`, t.buttons.in < 1 && t.buttons.fit === 1, JSON.stringify(t.buttons));
    check(`${tag}: the camera zooms in and pans with the finger / mouse`, Object.values(t.zoom)[0] < 1 && Math.hypot(t.pan.dx, t.pan.dy) > 0.5, JSON.stringify([t.zoom, t.pan]));
    check(`${tag}: the ruler measures 12"`, t.ruler === 12, String(t.ruler));
    check(`${tag}: 🔄 turns the map a further quarter (${(ROT + 90) % 360}°)`, t.rotate === (ROT + 90) % 360, String(t.rotate));
    check(`${tag}: base to base gives the gap between the two bases`, !!t.meas && t.meas.edge > 0 && t.meas.edge < t.meas.centre, JSON.stringify(t.meas));
  }
} catch (err) {
  failures++;
  console.error(err);
} finally {
  server.kill();
}
console.log(failures ? `\n${failures} FAILED${pending ? `, ${pending} pending` : ''}` : `\nall passed${pending ? ` (${pending} pending)` : ''}`);
process.exit(failures ? 1 : 0);
