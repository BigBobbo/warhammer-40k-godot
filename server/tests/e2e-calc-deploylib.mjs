// End-to-end: the Board's saved plans library (deploylib.mjs) on an emulated phone, through real taps.
// Custodes (A) vs Orks: place three units, plan two turns, save "A – Aggressive" (with turns) and
// "A – Defensive" (deployment only). A new opponent on the same layout: both are offered, loading puts my units
// back. With the zones swapped a saved plan loads turned round. Off plan on Turn 1: "✂ Drop later turns" leaves
// no planned turn after it, and the next turn starts from where the units are now.
//
// Run: cd server && npm run test:e2e:calc:deploylib   (screenshots to $CALC_SHOTS, default tests/screenshots/)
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
const dbDir = mkdtempSync(join(tmpdir(), 'w40k-calc-lib-'));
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
  page.on('console', m => { if (m.type() === 'error') errs.push(m.text()); if (/\[board\] (library|off plan)/.test(m.text())) logs.push(m.text()); });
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

  await page.goto(`${BASE}/calc/`);
  await page.waitForSelector('textarea[data-side="A"]', { timeout: 30000 });
  await loadList('A', CUST);
  await loadList('B', ORKS);
  await page.tap('button[data-action="view"][data-value="board"]');
  await page.waitForSelector('#board-svg');
  await page.tap('button[data-action="board-variant"][data-value="1"]');
  check('the library card is on the Deploy step, saving off until a unit of mine is placed', (await page.isVisible('#board-lib')) && (await page.isDisabled('#board-lib-save')));

  // --- plan: three Custodes units, Turn 1 and Turn 2
  const names = await page.$$eval('button[data-action="board-place"][data-side="A"]', els => els.map(e => e.textContent.replace('＋', '').trim()));
  for (const n of names.slice(0, 3)) await page.locator('button[data-action="board-place"][data-side="A"]', { hasText: n }).first().tap();
  await page.locator('button[data-action="board-place"][data-side="B"]').first().tap();
  let b0 = await board();
  const deployA = mine(b0.tokens);
  check('three of my units and one of theirs placed', deployA.length === 3 && b0.tokens.length === 4, JSON.stringify(b0.tokens));
  const layout0 = b0.layout;
  const now = async (tk) => (await board()).tokens.find(t => t.tk === tk);
  await page.tap('button[data-action="board-step-add"]');
  await drag(await now(deployA[0].tk), 0, 8);
  await page.tap('button[data-action="board-step-add"]');
  await drag(await now(deployA[0].tk), 0, 8);
  const b2 = await board();
  check('the plan has Deploy, Turn 1, Turn 2 and the first unit moves on each turn', b2.steps.join() === 'Deploy,Turn 1,Turn 2' && Math.abs(b2.all[1][deployA[0].tk].y - deployA[0].y - 8) < 0.6 && Math.abs(b2.all[2][deployA[0].tk].y - deployA[0].y - 16) < 0.6, JSON.stringify(b2.all.map(t => t[deployA[0].tk])));
  await page.tap('button[data-action="board-step"][data-i="0"]');
  await page.waitForSelector('#board-lib-save-turns');

  // --- save: with turns, then the deployment only
  answers.push('A – Aggressive');
  await page.tap('#board-lib-save-turns');
  answers.push('A – Defensive');
  await page.tap('#board-lib-save');
  let L = await lib();
  check('two plans saved for this layout: Aggressive with 2 turns, Defensive the deployment only',
    L.length === 2 && L.find(e => e.name === 'A – Aggressive')?.steps.length === 3 && L.find(e => e.name === 'A – Defensive')?.steps.length === 1 && L.every(e => e.layout === layout0 && e.faction === 'Adeptus Custodes' && Object.keys(e.steps[0].tokens).length === 3),
    JSON.stringify(L.map(e => [e.name, e.layout, e.faction, e.steps.length])));
  check('only my side is saved', L.every(e => e.steps.every(s => Object.keys(s.tokens).every(k => /^u\d+$/.test(k)))));
  check('the card lists both', (await page.locator('#board-lib .lib-row').count()) === 2 && /Saved “A – Defensive”/.test(await page.textContent('#board-lib-note')));
  // a same name: replaced after asking
  answers.push('A – Defensive', true);
  await page.tap('#board-lib-save');
  check('saving under a name already used replaces that one (asked first)', (await lib()).length === 2 && /replaced/.test(await page.textContent('#board-lib-note')));
  // survives a reload
  await page.reload();
  await page.waitForSelector('#board-svg');
  check('the library survives a reload', (await lib()).length === 2 && (await page.locator('#board-lib .lib-row').count()) === 2);

  // --- a new opponent on the same layout
  await loadList('B', SW);
  await page.tap('button[data-action="view"][data-value="board"]');
  await page.waitForSelector('#board-svg');
  const dispOrks = await page.evaluate(() => window.__calc.state.armies.B && document.querySelector('select[data-input="board-disp"][data-side="B"]')?.value);
  let bn = await board();
  if (bn.layout !== layout0) {
    // the Space Wolves list names another Force Disposition: the round is still on the Orks' layout
    await page.selectOption('select[data-input="board-disp"][data-side="B"]', layout0.includes(dispOrks) ? dispOrks : await page.evaluate((l) => [...document.querySelectorAll('select[data-input="board-disp"][data-side="B"] option')].map(o => o.value).find(v => l.includes(v.replaceAll('-', '_'))), layout0));
    bn = await board();
  }
  check('new opponent, same layout: an empty plan and both saved plans offered', bn.layout === layout0 && mine(bn.tokens).length === 0 && (await page.locator('#board-lib .lib-row').count()) === 2, JSON.stringify({ l: bn.layout, layout0 }));
  await page.locator('#board-lib').scrollIntoViewIfNeeded();
  await page.screenshot({ path: join(SHOTS, 'calc_lib_1_saved_plans.png') });
  const aggr = (await lib()).find(e => e.name === 'A – Aggressive');
  await page.tap(`#board-lib button[data-action="board-lib-load"][data-id="${aggr.id}"][data-turns="1"]`);
  const bl = await board();
  const same = (a, b) => Math.abs(a.x - b.x) < 0.01 && Math.abs(a.y - b.y) < 0.01;
  check('"＋ with 2 turns" loads the deployment and both planned turns into the empty plan, named after it',
    bl.plan === 'A – Aggressive' && bl.steps.join() === 'Deploy,Turn 1,Turn 2' && deployA.every(t => mine(bl.tokens).some(u => u.tk === t.tk && same(u, t))) && Math.abs(bl.all[2][deployA[0].tk].y - b2.all[2][deployA[0].tk].y) < 0.01,
    JSON.stringify({ plan: bl.plan, steps: bl.steps }));
  check('the note says what was loaded', /Loaded “A – Aggressive”: 3 of your units placed, 2 planned turns/.test(await page.textContent('#board-lib-note')), await page.textContent('#board-lib-note'));
  await page.locator('#board-host').scrollIntoViewIfNeeded();
  await page.screenshot({ path: join(SHOTS, 'calc_lib_2_loaded.png') });

  // --- off plan on Turn 1: drop Turn 2
  await page.tap('button[data-action="board-step"][data-i="1"]');
  check('"✂ Drop later turns" is offered on Turn 1 (Turn 2 is planned after it)', await page.isVisible('#board-plan-cut'));
  const t1 = mine((await board()).tokens).find(t => t.tk === deployA[1].tk);
  await drag(t1, 6, 6);          // the game went another way: this unit is somewhere else now
  answers.push(true);
  await page.tap('#board-plan-cut');
  const bc = await board();
  check('dropped: no planned turn after Turn 1, still on Turn 1', bc.steps.join() === 'Deploy,Turn 1' && bc.cur === 1 && (await page.locator('#board-plan-cut').count()) === 0, JSON.stringify(bc.steps));
  await page.tap('button[data-action="board-step-add"]');
  const bt2 = await board();
  check('＋ Next turn now starts from where the units are on Turn 1, not the old plan', bt2.steps.join() === 'Deploy,Turn 1,Turn 2' && Object.entries(bt2.all[1]).filter(([k]) => k.startsWith('A:')).every(([k, p]) => same(bt2.all[2][k], p)), JSON.stringify(bt2.all[2]));
  // undo puts the dropped turn back
  await page.tap('button[data-action="board-undo"]');
  await page.tap('button[data-action="board-undo"]');
  check('undo brings the dropped turn back', (await board()).steps.join() === 'Deploy,Turn 1,Turn 2' && Math.abs((await board()).all[2][deployA[0].tk].y - b2.all[2][deployA[0].tk].y) < 0.01);
  await page.tap('button[data-action="board-redo"]');

  // --- the other zone: the saved deployment turned round
  await page.tap('button[data-action="board-step"][data-i="0"]');
  await page.tap('button[data-action="board-swap-zones"]');
  await page.waitForSelector('#board-lib .lib-row[data-mirror="1"]');
  const def = (await lib()).find(e => e.name === 'A – Defensive');
  await page.tap(`#board-lib button[data-action="board-lib-load"][data-id="${def.id}"]:not([data-turns])`);
  const bm = await board();
  check('from the other zone it loads turned round (44 − x, 60 − y), as a plan of its own; the loaded game plan stays',
    bm.plan === 'A – Defensive' && bm.steps.length === 1 && deployA.every(t => mine(bm.tokens).some(u => u.tk === t.tk && Math.abs(u.x - (44 - t.x)) < 0.02 && Math.abs(u.y - (60 - t.y)) < 0.02))
      && (await page.evaluate(() => window.__calc.state.board.plans)) && /turned round/.test(await page.textContent('#board-lib-note')),
    JSON.stringify(mine(bm.tokens)));
  check('every unit of mine is in my deployment zone after turning round', mine(bm.tokens).every(t => t.y > 30), JSON.stringify(mine(bm.tokens).map(t => t.y)));
  await page.locator('#board-lib').scrollIntoViewIfNeeded();
  await page.screenshot({ path: join(SHOTS, 'calc_lib_3_mirrored.png') });
  await page.locator('#board-host').scrollIntoViewIfNeeded();
  await page.screenshot({ path: join(SHOTS, 'calc_lib_4_mirrored_map.png') });

  // --- rename, delete
  answers.push('A – Castle');
  await page.tap(`#board-lib button[data-action="board-lib-rename"][data-id="${def.id}"]`);
  answers.push(true);
  await page.tap(`#board-lib button[data-action="board-lib-delete"][data-id="${aggr.id}"]`);
  L = await lib();
  check('rename and delete', L.length === 1 && L[0].name === 'A – Castle' && (await page.locator('#board-lib .lib-row').count()) === 1, JSON.stringify(L.map(e => e.name)));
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
