// End-to-end: practise a deployment with no opponent, and take saved deployments both ways between practice and
// a real game (deploylib.mjs, app.js practice side). Custodes only: "No opponent: practise", save on Layout B and C,
// find Layout B again under "Saved on other layouts". Then v Orks on that layout: the practice deployment loads.
// On the live table the deployment as played is saved, and back in practice it loads.
//
// Run: cd server && npm run test:e2e:calc:practice   (screenshots to $CALC_SHOTS, default tests/screenshots/)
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
const dbDir = mkdtempSync(join(tmpdir(), 'w40k-calc-practice-'));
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
  page.on('console', m => { if (m.type() === 'error') errs.push(m.text()); if (/\[(board|calc)\] (library|practice)/.test(m.text())) logs.push(m.text()); });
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
  const toScreen = (x, y) => page.evaluate(([bx, by]) => { const svg = document.getElementById('board-svg'); const pt = svg.createSVGPoint(); pt.x = bx; pt.y = by; const q = pt.matrixTransform(svg.getScreenCTM()); return { x: q.x, y: q.y }; }, [x, y]);
  async function drag(t, dx, dy) {
    await page.locator('#board-host').scrollIntoViewIfNeeded();
    const p0 = await toScreen(t.x, t.y), p1 = await toScreen(t.x + dx, t.y + dy);
    await page.mouse.move(p0.x, p0.y); await page.mouse.down();
    for (let i = 1; i <= 6; i++) await page.mouse.move(p0.x + (p1.x - p0.x) * i / 6, p0.y + (p1.y - p0.y) * i / 6);
    await page.mouse.up();
  }

  const tabs = ['game', 'armies', 'setup', 'board', 'forecast', 'play'];
  const shot = (n) => page.screenshot({ path: join(SHOTS, n) });

  await page.goto(`${BASE}/calc/`);
  await page.waitForSelector('textarea[data-side="A"]', { timeout: 30000 });

  // --- 1. my list only: practise with no opponent
  await loadList('A', CUST);
  check('one list loaded: "No opponent: practise" is offered for the empty side', await page.isVisible('#practice-start-B'));
  await page.tap('#practice-start-B');
  await page.waitForSelector('#board-svg');
  check('the Board opens with my army only, the practice note on the library card', await page.isVisible('#board-practice') && (await page.locator('button[data-action="board-place"][data-side="B"]').count()) === 0 && (await page.locator('button[data-action="board-place"][data-side="A"]').count()) > 3);
  // the opponent's Force Disposition and Layout B
  await page.selectOption('select[data-input="board-disp"][data-side="B"]', 'purge-the-foe');
  await page.tap('button[data-action="board-variant"][data-value="2"]');
  const layoutB = (await board()).layout;
  const names = await page.$$eval('button[data-action="board-place"][data-side="A"]', els => els.map(e => e.textContent.replace('＋', '').trim()));
  for (const n of names.slice(0, 3)) await page.locator('button[data-action="board-place"][data-side="A"]', { hasText: n }).first().tap();
  const dep1 = mine((await board()).tokens);
  check('three of my units placed in practice', dep1.length === 3, JSON.stringify(dep1));
  answers.push('B – Castle');
  await page.tap('#board-lib-save');
  let L = await lib();
  check('saved in practice: my faction, this layout, my disposition', L.length === 1 && L[0].layout === layoutB && L[0].faction === 'Adeptus Custodes' && !!L[0].disp && Object.keys(L[0].steps[0].tokens).length === 3, JSON.stringify(L));
  await page.locator('#board-lib').scrollIntoViewIfNeeded();
  await shot('calc_practice_1_saved.png');

  // --- 2. another layout; the first one is found under "Saved on other layouts" and opened from there
  await page.tap('button[data-action="board-variant"][data-value="3"]');
  const layoutC = (await board()).layout;
  for (const n of names.slice(0, 2)) await page.locator('button[data-action="board-place"][data-side="A"]', { hasText: n }).first().tap();
  answers.push('C – Spread');
  await page.tap('#board-lib-save');
  check('a second layout saved', (await lib()).length === 2 && layoutC !== layoutB);
  check('the other layout is listed with its saved deployment', (await page.locator(`#board-lib-all .lib-other[data-layout="${layoutB}"]`).count()) === 1 && /B – Castle/.test(await page.textContent('#board-lib-all')));
  await page.locator('#board-lib-all summary').tap();
  await page.locator('#board-lib-all').scrollIntoViewIfNeeded();
  await shot('calc_practice_2_other_layouts.png');
  await page.tap(`#board-lib-all button.cov-open[data-layout="${layoutB}"]`);
  const atB = await board();
  check('🗺 Coverage (1.212.0): a tap on a planned layout goes there with its plan on the board (the plan it was saved from: no second copy)',
    atB.layout === layoutB && (await page.evaluate(() => window.__calc.board().plan.lib)) === (await lib()).find(e => e.name === 'B – Castle')?.id && (await page.evaluate(() => Object.values(window.__calc.state.board.plans).flatMap(r => r.variants ?? []).filter(v => /^B – Castle/.test(v.name)).length)) === 0 && dep1.every(t => mine(atB.tokens).some(u => u.tk === t.tk && Math.abs(u.x - t.x) < 0.01 && Math.abs(u.y - t.y) < 0.01)) && (await page.locator('#board-lib .lib-row').count()) === 1
    && await page.evaluate(() => { const r = document.getElementById('board-host').getBoundingClientRect(); return r.top < innerHeight && r.bottom > 0; }), JSON.stringify({ l: atB.layout, p: atB.plan, n: atB.tokens.length }));
  // 🗺 Coverage (1.211.0): "Plan it" on a layout with no plan yet opens that layout (and its mission) to plan it
  check('the coverage list stays open after opening a layout from it', await page.$eval('#board-lib-all', d => d.open));
  const gapId = await page.$eval('#board-lib-all .cov-row.gap[data-planned="0"]', el => el.dataset.layout);
  await page.locator('#board-lib-all').scrollIntoViewIfNeeded();
  await page.tap(`#board-lib-all button.cov-open[data-layout="${gapId}"]`);
  const covNow = await page.evaluate(() => { const d = document.getElementById('board-lib-all'); return { planned: d?.dataset.planned, total: d?.dataset.total, here: d?.querySelector('.cov-row.here')?.dataset.layout }; });
  check('🗺 Coverage in practice: "2 of 15" planned; a tap on a layout with no plan yet opens it, marked on screen', (await board()).layout === gapId && covNow.here === gapId && covNow.planned === '2' && covNow.total === '15' && (await page.locator('#board-lib .lib-row').count()) === 0, JSON.stringify({ gapId, covNow, l: (await board()).layout }));
  await page.locator('#board-lib-all').scrollIntoViewIfNeeded();
  await page.tap(`#board-lib-all button.cov-open[data-layout="${layoutB}"]`);

  // --- 3. every step opens without an error in practice; it is not a saved game
  for (const t of tabs) { await page.tap(`#tab-${t}`); await page.waitForTimeout(150); }
  await page.tap('#tab-game');
  check('Game: says practice, no Save as a game', /Practice deployment/.test(await page.textContent('#game-current-status')) && (await page.locator('#game-cur-save').count()) === 0);
  check('no errors on any step in practice', errs.length === 0, errs.join(' | '));

  // --- 4. a real opponent: the practice deployment loads in the game
  await page.tap('#tab-armies');
  await page.tap('#practice-end-B');
  await loadList('B', ORKS);
  await page.tap('#tab-board');
  await page.waitForSelector('#board-svg');
  await page.selectOption('select[data-input="board-disp"][data-side="B"]', 'purge-the-foe');
  const dA = await page.evaluate(() => document.querySelector('select[data-input="board-disp"][data-side="A"]').value);
  if (dA !== L[0].disp) await page.selectOption('select[data-input="board-disp"][data-side="A"]', L[0].disp);
  await page.tap('button[data-action="board-variant"][data-value="2"]');
  check('game v Orks on the same layout: no practice note, the practice deployment offered', (await board()).layout === layoutB && !(await page.isVisible('#board-practice')) && (await page.locator('#board-lib .lib-row').count()) === 1);
  const castle = (await lib()).find(e => e.name === 'B – Castle');
  await page.tap(`#board-lib button[data-action="board-lib-load"][data-id="${castle.id}"]`);
  const bg = await board();
  const same = (a, b) => Math.abs(a.x - b.x) < 0.01 && Math.abs(a.y - b.y) < 0.01;
  check('loaded in the game: my units where the practice had them', dep1.every(t => mine(bg.tokens).some(u => u.tk === t.tk && same(u, t))), JSON.stringify(mine(bg.tokens)));
  await page.locator('button[data-action="board-place"][data-side="B"]').first().tap();
  await page.locator('#board-host').scrollIntoViewIfNeeded();
  await shot('calc_practice_3_loaded_in_game.png');

  // --- 5. in the game, on the live table: move a unit, save it as a deployment
  await page.tap('#board-live');
  await page.waitForSelector('#board-live-bar');
  await page.tap('button[data-action="board-step"][data-i="0"]');
  await page.waitForSelector('#board-lib-save-live');
  const live0 = mine((await board()).tokens)[0];
  await drag(live0, 0, -3);
  const moved = (await board()).tokens.find(t => t.tk === live0.tk);
  answers.push('B – As played');
  await page.tap('#board-lib-save-live');
  L = await lib();
  const played = L.find(e => e.name === 'B – As played');
  check('saved from the live table: the deployment as played, no turns', !!played && played.steps.length === 1 && played.layout === layoutB && Math.abs(Object.values(played.steps[0].tokens).find(p => same(p, moved))?.y - moved.y) < 0.01, JSON.stringify(played));
  check('the live card says it was saved', /Saved “B – As played”/.test(await page.textContent('#board-lib-note')));
  await page.locator('#board-lib').scrollIntoViewIfNeeded();
  await shot('calc_practice_4_live_saved.png');

  // --- 6. back to practice: the deployment from the game is there to practise
  await page.tap('#tab-armies');
  await page.tap('button[data-action="clear"][data-side="B"]');
  await page.tap('#practice-start-B');
  await page.waitForSelector('#board-svg');
  if ((await board()).layout !== layoutB) { await page.locator('#board-lib-all').scrollIntoViewIfNeeded(); await page.tap(`#board-lib-all button.cov-open[data-layout="${layoutB}"]`); }
  check('practice again on that layout: both deployments offered', (await board()).layout === layoutB && (await page.locator('#board-lib .lib-row').count()) === 2);
  await page.tap(`#board-lib button[data-action="board-lib-load"][data-id="${played.id}"]`);
  const bp = await board();
  check('the deployment from the game loads in practice', mine(bp.tokens).some(u => same(u, moved)) && bp.tokens.every(t => t.tk.startsWith('A:')), JSON.stringify(bp.tokens));
  await page.reload();
  await page.waitForSelector('#board-svg');
  check('practice survives a reload', await page.isVisible('#board-practice'));
  await page.locator('#board-lib').scrollIntoViewIfNeeded();
  await shot('calc_practice_5_back_in_practice.png');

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
