// End-to-end: how a unit moved this turn (boardview.mjs howHtml / autoHow / trailsSvg): Normal, ⏩ Advanced or
// ↩ Fell Back. Dragged further than its Move on a turn step -> Advanced (automatically), ⏩ on its name on the map,
// "Adv" on its ⋯ Moves line with an arrow-like long dash; the Advance roll sets how far it may go; the player's choice
// sticks; a new turn starts with nothing marked. Phone (practice), then a tablet.
//
// Run: cd server && npm run test:e2e:calc:advance   (screenshots to $CALC_SHOTS, default tests/screenshots/)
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
const dbDir = mkdtempSync(join(tmpdir(), 'w40k-calc-advance-'));
const SHOTS = process.env.CALC_SHOTS ?? join(here, 'screenshots');
mkdirSync(SHOTS, { recursive: true });
const CUST = readFileSync(join(here, 'fixtures', 'gw-custodes-nbhyphen.txt'), 'utf8');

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

async function run(browser, dev, tag) {
  const ctx = await browser.newContext({ ...devices[dev] });
  const page = await ctx.newPage();
  const errs = [], logs = [];
  page.on('console', m => { if (m.type() === 'error') errs.push(m.text()); if (/\[board\] (move type|advance roll)/.test(m.text())) logs.push(m.text()); });
  page.on('pageerror', e => errs.push(String(e)));
  await page.goto(`${BASE}/calc/`);
  await page.waitForSelector('textarea[data-side="A"]', { timeout: 30000 });
  await page.fill('textarea[data-side="A"]', CUST); await page.tap('button[data-action="parse"][data-side="A"]');
  await page.tap('#practice-start-B');
  await page.waitForSelector('#board-svg');
  await page.locator('button[data-action="board-place"][data-side="A"]').first().tap();
  const dbg = () => page.evaluate(() => window.__calc.board());
  const u0 = (await dbg()).units[0];
  const tk = u0.tk, M = u0.move;
  check(`${tag}: Deploy step: no "How it moved" (nothing to move from)`, (await page.locator('#board-how').count()) === 0);
  await page.tap('button[data-action="board-step-add"]');
  check(`${tag}: Turn 1`, (await dbg()).cur === 1);
  // select it and turn on the ⋯ Moves lines
  const toScreen = (x, y) => page.evaluate(([bx, by]) => { const svg = document.getElementById('board-svg'); const g = document.getElementById('board-rot') ?? svg; const pt = svg.createSVGPoint(); pt.x = bx; pt.y = by; const q = pt.matrixTransform(g.getScreenCTM()); return { x: q.x, y: q.y }; }, [x, y]);
  const pos = async () => (await dbg()).units.find(u => u.tk === tk);
  async function drag(dy) {
    await page.locator('#board-host').scrollIntoViewIfNeeded();
    const t = await pos();
    const p0 = await toScreen(t.x, t.y), p1 = await toScreen(t.x, t.y + dy);
    await page.mouse.move(p0.x, p0.y); await page.mouse.down();
    for (let i = 1; i <= 8; i++) await page.mouse.move(p0.x + (p1.x - p0.x) * i / 8, p0.y + (p1.y - p0.y) * i / 8);
    await page.mouse.up();
  }
  await page.locator('#board-trails-chip').tap();
  const trail = () => page.evaluate((k) => { const g = document.querySelector(`#board-svg [data-trail="${k}"]`); return g ? { how: g.dataset.how, over: g.dataset.over, text: g.querySelector('text').textContent } : null; }, tk);
  const name = () => page.evaluate((k) => document.querySelector(`#board-svg .tok[data-tok="${k}"] > text`)?.textContent ?? '', tk);
  const raw = () => page.evaluate((k) => { const el = document.getElementById('board-how'); return { how: el?.dataset.how ?? null, note: document.getElementById('board-how-note')?.textContent ?? '' }; }, tk);

  // a short move: normal
  await drag(M - 2);
  if (!(await page.locator('#board-how').count())) await drag(0); // a tap selects it
  let r = await raw(), t = await trail();
  check(`${tag}: a ${M - 2}" move (M${M}"): Normal, no tag on the map`, r.how === 'move' && !!t && t.how === '' && t.over === '0' && !/[⏩↩]/.test(await name()), JSON.stringify({ r, t }));
  // further than its Move: Advanced, automatically
  await drag(4);
  r = await raw(); t = await trail();
  check(`${tag}: ${M + 2}" (past M): marked ⏩ Advanced automatically, said why`, r.how === 'adv' && /went further than its Move/.test(r.note) && /cannot charge/.test(r.note), JSON.stringify(r));
  check(`${tag}: the map: ⏩ before its name, the line reads Move + the Advance needed ("Adv ${M}"+2""), not red (within M + 6")`, (await name()).startsWith('⏩') && t?.how === 'adv' && t.text === `Adv ${M}"+2"` && t.over === '0', JSON.stringify({ n: await name(), t }));
  check(`${tag}: the panel: M${M}" + 2" of Advance, needs 2+ on the Advance roll, with the odds`, new RegExp(`= M${M}" \\+ 2" of Advance: needs 2\\+ on the Advance roll, \\d+%`).test(r.note), r.note);
  await page.locator('#board-host').scrollIntoViewIfNeeded();
  await page.screenshot({ path: join(SHOTS, `calc_advance_1_${tag}_auto.png`) });
  // the Advance roll: a 1 means it went too far
  await page.locator('#board-how button[data-action="board-how-roll"][data-value="1"]').tap();
  r = await raw(); t = await trail();
  check(`${tag}: Advance roll 1: limit M + 1, the line turns red "> ${M + 1}""`, t?.over === '1' && t.text.includes(`> ${M + 1}"`) && /too far/.test(r.note), JSON.stringify({ r, t }));
  await page.locator('#board-how button[data-action="board-how-roll"][data-value="5"]').tap();
  t = await trail();
  check(`${tag}: roll 5: within reach again`, t?.over === '0', JSON.stringify(t));
  // dragged back within its Move: an Advance the app set (not the player) is cleared
  await drag(-4);
  r = await raw();
  check(`${tag}: dragged back within its Move: the automatic Advance is cleared`, r.how === 'move' && !(await name()).startsWith('⏩'), JSON.stringify(r));
  // the player's choice sticks: Fell Back, then a drag does not change it
  await page.locator('#board-how button[data-action="board-how"][data-value="fb"]').tap();
  await drag(1);
  r = await raw(); t = await trail();
  check(`${tag}: ↩ Fell Back by hand: kept after a drag; ↩ on the map; "FB" on its line; cannot shoot or charge`, r.how === 'fb' && (await name()).startsWith('↩') && t?.how === 'fb' && /^FB /.test(t.text) && /cannot shoot or charge/.test(r.note), JSON.stringify({ r, t, n: await name() }));
  await page.locator('#board-how button[data-action="board-how"][data-value="adv"]').tap();
  await drag(4);
  r = await raw();
  check(`${tag}: Advanced by hand: no "set because" note, kept`, r.how === 'adv' && !/went further/.test(r.note), JSON.stringify(r));
  await page.locator('#board-how button[data-action="board-how-roll"][data-value="4"]').tap();
  const fit = await page.evaluate(() => { const h = document.getElementById('board-how'), box = h.parentElement.getBoundingClientRect(); return [...h.querySelectorAll('button')].every(e => e.getBoundingClientRect().right <= box.right + 1); });
  check(`${tag}: the move-type and roll buttons fit the unit's panel`, fit);
  await page.locator('#board-host').scrollIntoViewIfNeeded();
  await page.screenshot({ path: join(SHOTS, `calc_advance_2_${tag}_marked.png`) });
  // Turn 2: nothing marked yet
  await page.tap('button[data-action="board-step-add"]');
  if (!(await page.locator('#board-how').count())) await drag(0);
  r = await raw();
  check(`${tag}: Turn 2 starts with no move marked`, r.how === 'move' && !/[⏩↩]/.test(await name()), JSON.stringify(r));
  // back to Turn 1: still Advanced with its roll
  await page.tap('button[data-action="board-step"][data-i="1"]');
  if (!(await page.locator('#board-how').count())) await drag(0);
  r = await raw();
  check(`${tag}: back on Turn 1: still Advanced, roll 4 kept`, r.how === 'adv' && (await page.locator('#board-how button[data-action="board-how-roll"][data-value="4"].on').count()) === 1, JSON.stringify(r));
  if (tag === 'phone') {
    const dock = page.locator('#dock-how');
    check('phone: the bar under the map says ⏩ Advanced', (await dock.count()) === 1 && /Advanced/.test(await dock.textContent()));
    await dock.tap();
    check('phone: tapped: back to a normal move', (await raw()).how === 'move');
  }
  console.log(logs.join('\n'));
  check(`${tag}: no console errors`, errs.length === 0, errs.join(' | '));
  await ctx.close();
}

try {
  await waitForServer();
  const browser = await chromium.launch(existsSync(PREINSTALLED) ? { executablePath: PREINSTALLED } : {});
  await run(browser, 'Pixel 7', 'phone');
  await run(browser, 'iPad Pro 11 landscape', 'tablet');
  await browser.close();
} catch (err) {
  failures++;
  console.error(err);
} finally {
  server.kill();
}
console.log(failures ? `\n${failures} FAILED` : '\nall passed');
process.exit(failures ? 1 : 0);
