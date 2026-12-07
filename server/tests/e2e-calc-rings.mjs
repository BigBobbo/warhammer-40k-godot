// End-to-end: range rings while deploying (boardview.mjs ringsHtml / quickRingsHtml / dockHtml / screenSvg).
// Phone v Orks: the dock's Move, Advance and 🛡 8" rings on the Deploy step, and the army-wide 8" screen bar.
// Tablet in practice (no opponent): the quick ring row in the unit's panel (not folded away) and the
// "🛡 8" screen" chip in the army's column.
//
// Run: cd server && npm run test:e2e:calc:rings   (screenshots to $CALC_SHOTS, default tests/screenshots/)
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
const dbDir = mkdtempSync(join(tmpdir(), 'w40k-calc-rings-'));
const SHOTS = process.env.CALC_SHOTS ?? join(here, 'screenshots');
mkdirSync(SHOTS, { recursive: true });
const CUST = readFileSync(join(here, 'fixtures', 'gw-custodes-nbhyphen.txt'), 'utf8');
const ORKS = readFileSync(join(here, 'fixtures', 'gw-orks-1000.txt'), 'utf8');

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

/** The rings drawn on the map: kind, radius, measured from, and the first circle's radius (ring + base). */
const ringsOn = (page) => page.$$eval('#board-svg [data-ring]', els => els.map(e => ({ k: e.dataset.ring, r: Number(e.dataset.r), from: e.dataset.from, c0: Number(e.querySelector('circle')?.getAttribute('r')) })));

const PREINSTALLED = '/opt/pw-browsers/chromium';
try {
  await waitForServer();
  const browser = await chromium.launch(existsSync(PREINSTALLED) ? { executablePath: PREINSTALLED } : {});

  // --- 1. phone, v Orks: the dock's rings on the Deploy step
  {
    const ctx = await browser.newContext({ ...devices['Pixel 7'] });
    const page = await ctx.newPage();
    const errs = [];
    page.on('console', m => { if (m.type() === 'error') errs.push(m.text()); });
    page.on('pageerror', e => errs.push(String(e)));
    await page.goto(`${BASE}/calc/`);
    await page.waitForSelector('textarea[data-side="A"]', { timeout: 30000 });
    await page.fill('textarea[data-side="A"]', CUST); await page.tap('button[data-action="parse"][data-side="A"]');
    await page.fill('textarea[data-side="B"]', ORKS); await page.tap('button[data-action="parse"][data-side="B"]');
    await page.tap('button[data-action="view"][data-value="board"]');
    await page.waitForSelector('#board-svg');
    await page.locator('button[data-action="board-place"][data-side="A"]').first().tap();
    await page.locator('button[data-action="board-place"][data-side="A"]').first().tap();
    const st = await page.evaluate(() => ({ cur: window.__calc.board().cur, sel: window.__calc.board().sel }));
    check('phone: on the Deploy step with a unit selected', st.cur === 0 && !!st.sel, JSON.stringify(st));
    const dock = page.locator('#board-dock');
    check('phone: the dock offers Move, Advance and 🛡 8" rings', await dock.locator('button[data-action="board-ring"][data-k="move"]').isVisible()
      && await dock.locator('button[data-action="board-ring"][data-k="advance"]').isVisible() && await dock.locator('button[data-action="board-ring"][data-k="screen"]').isVisible());
    await dock.locator('button[data-action="board-ring"][data-k="move"]').tap();
    await dock.locator('button[data-action="board-ring"][data-k="screen"]').tap();
    let rings = await ringsOn(page);
    const mv = rings.find(r => r.k === 'move'), sc = rings.find(r => r.k === 'screen');
    check('phone: the Move ring is drawn from where it stands on Deploy', !!mv && mv.from === 'here' && mv.r > 0, JSON.stringify(rings));
    check('phone: the 8" screen ring is drawn (8" + its base)', !!sc && sc.r === 8 && sc.c0 > 8 && sc.c0 < 14, JSON.stringify(rings));
    // the army-wide screen: everything within 8" of A's models
    await page.tap('#board-screen-bar button[data-action="board-screen"][data-value="A"]');
    const layer = await page.$eval('#screen-layer', e => ({ x: e.dataset.screen, r: Number(e.dataset.r), n: Number(e.dataset.n), circles: e.querySelectorAll('circle').length })).catch(() => null);
    const models = await page.evaluate(() => document.querySelectorAll('#board-svg .tok[data-tok^="A:"]').length);
    check('phone: the 🛡 8" screen overlay covers A\'s models on the board', !!layer && layer.x === 'A' && layer.r === 8 && layer.n > 0 && layer.circles === layer.n * 2 && models === 2, JSON.stringify({ layer, models }));
    const note = await page.textContent('#board-screen-note');
    check('phone: the note says Deep Strike / Infiltrators can\'t be set up there, and who of B it keeps out', /more than 8" away/.test(note) && /(Deep Strike: |Infiltrators: |B has no Deep Strike)/.test(note), note);
    await page.locator('#board-host').scrollIntoViewIfNeeded();
    await page.screenshot({ path: join(SHOTS, 'calc_rings_1_phone_deploy.png') });
    await page.tap('#board-screen-bar button[data-action="board-screen"][data-value="off"]');
    check('phone: the overlay goes off', (await page.locator('#screen-layer').count()) === 0);
    check('phone: no console errors', errs.length === 0, errs.join(' | '));
    await ctx.close();
  }

  // --- 2. tablet, practice: the quick ring row is in view (not inside the folded "Show around it")
  {
    const ctx = await browser.newContext({ ...devices['iPad Pro 11 landscape'] });
    const page = await ctx.newPage();
    const errs = [];
    page.on('console', m => { if (m.type() === 'error') errs.push(m.text()); });
    page.on('pageerror', e => errs.push(String(e)));
    await page.goto(`${BASE}/calc/`);
    await page.waitForSelector('textarea[data-side="A"]', { timeout: 30000 });
    await page.fill('textarea[data-side="A"]', CUST); await page.tap('button[data-action="parse"][data-side="A"]');
    await page.tap('#practice-start-B');
    await page.waitForSelector('#board-svg');
    for (let i = 0; i < 3; i++) await page.locator('button[data-action="board-place"][data-side="A"]').first().tap();
    const quick = page.locator('#board-quick-rings');
    check('tablet: the quick ring row is shown in the unit\'s panel', await quick.isVisible());
    check('tablet: it is not inside a closed fold', await quick.evaluate(e => !e.closest('details:not([open])')));
    for (const k of ['move', 'advance', 'screen']) await quick.locator(`button[data-k="${k}"]`).tap();
    const rings = await ringsOn(page);
    check('tablet: Move, Advance and 8" rings drawn on Deploy', ['move', 'advance', 'screen'].every(k => rings.some(r => r.k === k)) && rings.find(r => r.k === 'screen').r === 8, JSON.stringify(rings));
    check('tablet: the quick chips show as on', (await quick.locator('button[aria-pressed="true"]').count()) === 3);
    await page.tap('#board-screen-A');
    const layer = await page.$eval('#screen-layer', e => ({ x: e.dataset.screen, n: Number(e.dataset.n) })).catch(() => null);
    check('tablet: "🛡 8" screen" in A\'s column turns the army overlay on', !!layer && layer.x === 'A' && layer.n > 0 && await page.isVisible('#board-screen-note'), JSON.stringify(layer));
    check('tablet: practice: no "who it keeps out" line (no opponent)', !/has no Deep Strike|Deep Strike: /.test(await page.textContent('#board-screen-note')));
    await page.screenshot({ path: join(SHOTS, 'calc_rings_2_tablet_practice.png') });
    await page.tap('#board-screen-A');
    check('tablet: tapped again, it goes off', (await page.locator('#screen-layer').count()) === 0);
    check('tablet: no console errors', errs.length === 0, errs.join(' | '));
    await ctx.close();
  }
  await browser.close();
} catch (err) {
  failures++;
  console.error(err);
} finally {
  server.kill();
}
console.log(failures ? `\n${failures} FAILED` : '\nall passed');
process.exit(failures ? 1 : 0);
