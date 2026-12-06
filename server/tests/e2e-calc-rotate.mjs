// End-to-end: the Board's map turned a quarter turn at a time (⟳ under the map, boardview.mjs b.settings.rot), so it
// can lie sideways on a landscape screen. Custodes v Orks on a phone: the map goes landscape, names stay upright above
// their units, a drag moves the unit the right way on the table, zoom keeps the shape, the turn survives a reload, and
// four taps come back upright. Then a tablet held sideways.
//
// Run: cd server && npm run test:e2e:calc:rotate   (screenshots to $CALC_SHOTS, default tests/screenshots/)
import { spawn } from 'child_process';
import { mkdtempSync, existsSync, readFileSync, mkdirSync } from 'fs';
import { tmpdir } from 'os';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';
import { createRequire } from 'module';

const require = createRequire(import.meta.url);
let pw;
try { pw = await import('playwright'); } catch { pw = require('playwright'); }
const { chromium, devices } = pw;

const here = dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.E2E_PORT) || 19900 + Math.floor(Math.random() * 90);
const BASE = `http://localhost:${PORT}`;
const dbDir = mkdtempSync(join(tmpdir(), 'w40k-calc-rotate-'));
const SHOTS = process.env.CALC_SHOTS ?? join(here, 'screenshots');
mkdirSync(SHOTS, { recursive: true });
const CUST = readFileSync(join(here, 'fixtures', 'gw-custodes-nbhyphen.txt'), 'utf8');
const ORKS = readFileSync(join(here, 'fixtures', 'gw-orks-1000.txt'), 'utf8');
const SW = readFileSync(join(here, 'fixtures', 'gw-space-wolves-2000.txt'), 'utf8');

let failures = 0;
function check(label, cond, detail = '') {
  if (cond) console.log(`  ok   ${label}`);
  else { failures++; console.error(`  FAIL ${label}${detail ? ' — ' + detail : ''}`); }
}

const server = spawn(process.execPath, [join(here, '..', 'relay-server.js')], { env: { ...process.env, PORT: String(PORT), DB_PATH: join(dbDir, 'e2e.db') }, stdio: ['ignore', 'pipe', 'pipe'] });
let serverLog = '';
server.stdout.on('data', (d) => { serverLog += d; });
server.stderr.on('data', (d) => { serverLog += d; });
async function waitForServer() {
  for (let i = 0; i < 50; i++) {
    try { if ((await fetch(`${BASE}/api/health`)).ok) return; } catch { /* not up */ }
    await new Promise(r => setTimeout(r, 200));
  }
  throw new Error('relay server did not come up:\n' + serverLog);
}

const PREINSTALLED = '/opt/pw-browsers/chromium';
try {
  await waitForServer();
  const browser = await chromium.launch(existsSync(PREINSTALLED) ? { executablePath: PREINSTALLED } : {});
  const ctx = await browser.newContext({ ...devices['Pixel 7'] });
  const page = await ctx.newPage();
  const errs = [], logs = [];
  page.on('console', m => { if (m.type() === 'error') errs.push(m.text()); if (/\[board\] map turned/.test(m.text())) logs.push(m.text()); });
  page.on('pageerror', e => errs.push(String(e)));
  // the answers to the app's prompt / confirm dialogs, in order
  const answers = [];
  page.on('dialog', async (d) => { const a = answers.shift(); if (a === false) await d.dismiss(); else await d.accept(typeof a === 'string' ? a : undefined); });

  const board = () => page.evaluate(() => { const b = window.__calc.board(); return { layout: b.layout, cur: b.cur, steps: b.plan.steps.map(s => s?.name), plan: b.plan.name, tokens: b.tokens, all: b.plan.steps.map(s => s?.tokens ?? {}) }; });
  const lib = () => page.evaluate(() => window.__calc.state.board.lib);
  const mine = (toks) => toks.filter(t => t.tk.startsWith('A:'));
  const loadList = async (side, text) => {
    await page.tap('button[data-action="view"][data-value="armies"]');
    await page.fill(`textarea[data-side="${side}"]`, text);
    await page.tap(`button[data-action="parse"][data-side="${side}"]`);
  };
  const toScreen = (x, y) => page.evaluate(([bx, by]) => { const svg = document.getElementById('board-svg'); const g = svg.querySelector('#board-rot'); const pt = svg.createSVGPoint(); pt.x = bx; pt.y = by; const q = pt.matrixTransform(g.getScreenCTM()); return { x: q.x, y: q.y }; }, [x, y]);
  async function drag(t, dx, dy) {
    await page.locator('#board-host').scrollIntoViewIfNeeded();
    const p0 = await toScreen(t.x, t.y), p1 = await toScreen(t.x + dx, t.y + dy);
    await page.mouse.move(p0.x, p0.y); await page.mouse.down();
    for (let i = 1; i <= 6; i++) await page.mouse.move(p0.x + (p1.x - p0.x) * i / 6, p0.y + (p1.y - p0.y) * i / 6);
    await page.mouse.up();
  }

  const shot = (n) => page.screenshot({ path: join(SHOTS, n) });
  const svgInfo = () => page.evaluate(() => {
    const s = document.getElementById('board-svg'), r = s.getBoundingClientRect(), vb = s.viewBox.baseVal;
    return { rot: s.dataset.rot ?? null, vb: [vb.x, vb.y, vb.width, vb.height], w: r.width, h: r.height, btn: document.getElementById('board-turn-map')?.dataset.rot };
  });
  const nameBox = (tk) => page.evaluate((k) => { const s = document.getElementById('board-svg').getBoundingClientRect(), t = [...document.querySelectorAll(`#board-svg [data-tok="${k}"] > text`)].pop(); const r = t.getBoundingClientRect(); return { w: r.width, h: r.height, x: r.x + r.width / 2 - s.x, y: r.y + r.height / 2 - s.y }; }, tk);
  const tokBox = (tk) => page.evaluate((k) => { const s = document.getElementById('board-svg').getBoundingClientRect(), r = document.querySelector(`#board-svg [data-tok="${k}"] g`).getBoundingClientRect(); return { x: r.x + r.width / 2 - s.x, y: r.y + r.height / 2 - s.y }; }, tk);

  await page.goto(`${BASE}/calc/`);
  await page.waitForSelector('textarea[data-side="A"]', { timeout: 30000 });
  await loadList('A', CUST);
  await loadList('B', ORKS);
  await page.tap('button[data-action="view"][data-value="board"]');
  await page.waitForSelector('#board-svg');
  const names = await page.$$eval('button[data-action="board-place"][data-side="A"]', els => els.map(e => e.textContent.replace('＋', '').trim()));
  for (const n of names.slice(0, 2)) await page.locator('button[data-action="board-place"][data-side="A"]', { hasText: n }).first().tap();
  await page.locator('button[data-action="board-place"][data-side="B"]').first().tap();
  const s0 = await svgInfo();
  check('portrait to start: no turn, the map taller than wide', s0.rot === null && s0.h > s0.w && s0.btn === '0', JSON.stringify(s0));
  const t0 = mine((await board()).tokens)[0];
  const up0 = await nameBox(t0.tk);
  check('unit names read across (wider than tall)', up0.w > up0.h * 1.5, JSON.stringify(up0));

  // --- a quarter turn: landscape
  await page.tap('#board-turn-map');
  const s1 = await svgInfo();
  check('one tap: turned 90°, the map wider than tall, the viewBox 61 × 45', s1.rot === '90' && s1.w > s1.h * 1.2 && Math.abs(s1.vb[2] - 61) < 0.01 && Math.abs(s1.vb[3] - 45) < 0.01, JSON.stringify(s1));
  const nb = await nameBox(t0.tk), tb = await tokBox(t0.tk);
  check('turned: the unit name still reads across, and sits above its unit on screen', nb.w > nb.h * 1.5 && nb.y < tb.y, JSON.stringify({ nb, tb }));
  // on screen, the table's long edge now runs across: a drag to the right on screen is the table's y going down
  const before = (await board()).tokens.find(t => t.tk === t0.tk);
  await drag(before, 0, -6);   // 6" toward y = 0 on the table
  const after = (await board()).tokens.find(t => t.tk === t0.tk);
  check('a drag on the turned map moves the unit the right way on the table (6" along y, x unchanged)', Math.abs(after.y - (before.y - 6)) < 0.3 && Math.abs(after.x - before.x) < 0.3, JSON.stringify({ before, after }));
  const tb2 = await tokBox(t0.tk);
  check('…which is to the right on screen', tb2.x > tb.x + 20 && Math.abs(tb2.y - tb.y) < 10, JSON.stringify({ tb, tb2 }));
  await page.locator('#board-host').scrollIntoViewIfNeeded();
  await shot('calc_rotate_1_phone_90.png');
  // tap a unit and zoom in: the view centres on it (in the turned units)
  await page.tap('button[data-action="board-zoom"][data-z="0.7"]');
  const s2 = await svgInfo();
  check('zoom works on the turned map (narrower view, same landscape shape)', s2.vb[2] < 61 && Math.abs(s2.vb[2] / s2.vb[3] - 61 / 45) < 0.01, JSON.stringify(s2));
  await page.tap('button[data-action="board-zoom"][data-z="0"]');
  // the turn survives a reload
  await page.reload();
  await page.waitForSelector('#board-svg');
  check('the turn survives a reload', (await svgInfo()).rot === '90');
  // three more taps: 180, 270 and back upright
  await page.tap('#board-turn-map');
  check('180°: portrait again, upside down', (await svgInfo()).rot === '180' && (await svgInfo()).h > (await svgInfo()).w);
  await page.tap('#board-turn-map');
  const s3 = await svgInfo();
  const nb3 = await nameBox(t0.tk), tb3 = await tokBox(t0.tk);
  check('270°: landscape the other way, names still upright and above their units', s3.rot === '270' && s3.w > s3.h && nb3.w > nb3.h * 1.5 && nb3.y < tb3.y, JSON.stringify({ s3, nb3, tb3 }));
  await page.locator('#board-host').scrollIntoViewIfNeeded();
  await shot('calc_rotate_2_phone_270.png');
  await page.tap('#board-turn-map');
  check('a fourth tap: back upright', (await svgInfo()).rot === null);

  // --- a tablet held sideways: the turned map fills the middle column
  const tab = await browser.newContext({ ...devices['iPad Pro 11 landscape'] });
  const tp = await tab.newPage();
  tp.on('pageerror', e => errs.push(String(e)));
  tp.on('console', m => { if (m.type() === 'error') errs.push(m.text()); });
  await tp.goto(`${BASE}/calc/`);
  await tp.waitForSelector('textarea[data-side="A"]', { timeout: 30000 });
  for (const [X, T] of [['A', CUST], ['B', ORKS]]) { await tp.fill(`textarea[data-side="${X}"]`, T); await tp.tap(`button[data-action="parse"][data-side="${X}"]`); }
  await tp.tap('button[data-action="view"][data-value="board"]');
  await tp.waitForSelector('#board-svg');
  for (const X of ['A', 'B']) await tp.locator(`button[data-action="board-place-all"][data-side="${X}"]`).first().tap().catch(() => {});
  const p0 = await tp.evaluate(() => document.getElementById('board-svg').getBoundingClientRect().height);
  await tp.tap('#board-turn-map');
  const p1 = await tp.evaluate(() => { const r = document.getElementById('board-svg').getBoundingClientRect(); return { w: r.width, h: r.height }; });
  check('tablet, landscape: the turned map lies sideways in its column (wider than tall, less tall than upright)', p1.w > p1.h && p1.h < p0, JSON.stringify({ p0, p1 }));
  await tp.screenshot({ path: join(SHOTS, 'calc_rotate_3_tablet_90.png') });
  await tab.close();

  console.log(logs.join('\n'));
  check('no console errors', errs.length === 0, errs.join(' | '));
  await browser.close();
} catch (err) {
  failures++;
  console.error(err);
} finally {
  server.kill();
}
console.log(failures ? `\n${failures} FAILED` : '\nall passed');
process.exit(failures ? 1 : 0);
