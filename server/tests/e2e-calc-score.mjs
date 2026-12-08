// End-to-end: practice (no opponent) - the whole game planned, with its running score (boardview.mjs scoreCardHtml /
// practiceScore, forecast.mjs plannedPrimary). Tablet: the card is in the opponent's column; each battle round in the order
// it is scored (start of your turn / Command phase, end of your turn, end of your opponent's turn) and the end of the
// battle, each with its own boxes; R1 ＋ plans battle round 1; a unit moved onto an objective raises the objectives held
// at the end of R1 and at the start of R2; the boxes and Battle Ready change the running total; kept after a reload and
// in a saved game plan. Then the phone: the card under the map.
//
// Run: cd server && npm run test:e2e:calc:score   (screenshots to $CALC_SHOTS, default tests/screenshots/)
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
const dbDir = mkdtempSync(join(tmpdir(), 'w40k-calc-score-'));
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
  page.on('console', m => { if (m.type() === 'error') errs.push(m.text()); if (/\[board\] (score|library)/.test(m.text())) logs.push(m.text()); });
  page.on('pageerror', e => errs.push(String(e)));
  const answers = [];
  page.on('dialog', async (d) => { const a = answers.shift(); await d.accept(typeof a === 'string' ? a : undefined); });
  await page.goto(`${BASE}/calc/`);
  await page.waitForSelector('textarea[data-side="A"]', { timeout: 30000 });
  await page.fill('textarea[data-side="A"]', CUST); await page.tap('button[data-action="parse"][data-side="A"]');
  await page.tap('#practice-start-B');
  await page.waitForSelector('#board-svg');
  const dbg = () => page.evaluate(() => window.__calc.board());
  const card = page.locator('#board-score');
  check(`${tag}: the score card is there on Deploy`, (await card.count()) === 1);
  if (tag === 'tablet') {
    const inCol = await page.evaluate(() => { const c = document.getElementById('board-score'); const col = c?.closest('[class*="tri"]'); return !!col && /No opponent/.test(col.textContent) && !/Units ·/.test(col.textContent); });
    check('tablet: in the opponent\'s column (instead of its unit list)', inCol);
  }
  // place my army, then plan battle round 1
  await page.locator('button[data-action="board-place-all"][data-side="A"]').first().tap();
  const d0 = await dbg();
  check(`${tag}: five rounds; nothing planned yet: R1 ＋ offered`, d0.score?.rows.length === 5 && (await card.locator('button[data-action="board-score-add"][data-r="1"]').count()) === 1, JSON.stringify(d0.score?.rows?.map(r => r.planned)));
  await card.locator('button[data-action="board-score-add"][data-r="1"]').tap();
  let d = await dbg();
  check(`${tag}: R1 ＋ adds Turn 1 and shows it`, d.cur === 1 && d.score.rows[0].planned && (await card.locator('button[data-action="board-score-add"][data-r="2"]').count()) === 1);
  check(`${tag}: only the round on screen (R1) is highlighted`, (await card.locator('tbody.cur').count()) === 1 && (await card.locator('tbody.cur').getAttribute('data-round')) === '1');
  const whens = await card.locator('tbody[data-round="2"] tr[data-when]').evaluateAll(els => els.map(e => e.dataset.when + ':' + e.querySelector('.sc-when').textContent.trim()));
  check(`${tag}: each round says when: start of your turn (Command phase), end of your turn, end of opponent's turn`, whens.length === 3 && /^command:Start of your turn · Command phase/.test(whens[0]) && /^end:End of your turn/.test(whens[1]) && /^opp:End of opponent's turn/.test(whens[2]), JSON.stringify(whens));
  check(`${tag}: an end-of-battle row with its own boxes`, (await card.locator('tbody[data-round="end"] input[data-k="endP"]').count()) === 1 && (await card.locator('tbody[data-round="end"] input[data-k="endS"]').count()) === 1);
  // the objectives held in R1 = the objectives the map shows as A's on Turn 1
  const onMap = () => page.locator('#board-svg #obj-control [data-control="A"]').count();
  check(`${tag}: R1 objectives held = those the map shows as mine`, d.score.rows[0].held === await onMap(), `${d.score.rows[0].held} v ${await onMap()}`);
  // move a unit onto an objective nobody holds: R1 holds one more
  const free = d.objectives.find(o => !d.units.some(u => Math.hypot(u.x - o.x, u.y - o.y) < 6) && Math.abs(o.y - d.units[0].y) < 40);
  const before = d.score.rows[0].held;
  const u = d.units[0];
  await page.locator('#board-host').scrollIntoViewIfNeeded();
  const toScreen = (x, y) => page.evaluate(([bx, by]) => { const svg = document.getElementById('board-svg'); const g = document.getElementById('board-rot') ?? svg; const pt = svg.createSVGPoint(); pt.x = bx; pt.y = by; const q = pt.matrixTransform(g.getScreenCTM()); return { x: q.x, y: q.y }; }, [x, y]);
  const p0 = await toScreen(u.x, u.y), p1 = await toScreen(free.x, free.y);
  await page.mouse.move(p0.x, p0.y); await page.mouse.down();
  for (let i = 1; i <= 10; i++) await page.mouse.move(p0.x + (p1.x - p0.x) * i / 10, p0.y + (p1.y - p0.y) * i / 10);
  await page.mouse.up();
  d = await dbg();
  check(`${tag}: a unit moved onto a free objective in Turn 1: R1 holds one more`, d.score.rows[0].held === before + 1 && d.score.rows[0].held === await onMap(), `${before} -> ${d.score.rows[0].held}`);
  // R2 is not planned: it carries Turn 1's positions (and pays its Command-phase VP)
  check(`${tag}: R2 (not planned) holds what Turn 1 left, marked *; its Command phase counts what the end of R1 left`, d.score.rows[1].held === d.score.rows[0].held && d.score.rows[1].heldC === d.score.rows[0].held && !d.score.rows[1].planned && /\*/.test(await card.locator('tbody[data-round="2"]').textContent()));
  // what I add, each when it is scored: 3 primary at the end of R1 (a kill), 5 secondary at the end of my R2,
  // 2 secondary at the end of the opponent's R3, 4 secondary at the end of the battle
  const prim0 = d.score.primTotal, sec0 = d.score.secTotal;
  const type = async (k, r, v) => { const i = card.locator(`input[data-k="${k}"][data-r="${r}"]`); await i.fill(v); await i.press('Tab'); };
  await type('e', 1, '3');
  await type('s', 2, '5');
  await type('o', 3, '2');
  await type('endS', 0, '4');
  d = await dbg();
  check(`${tag}: each box counts: +3 primary, 5 + 2 + 4 secondary; Battle Ready +10`, d.score.secTotal === sec0 + 11 && d.score.primTotal === Math.min(45, prim0 + 3) && d.score.total === d.score.primTotal + d.score.secTotal + 10, JSON.stringify({ prim0, sec0, s: d.score }));
  check(`${tag}: in their rounds: R1 end of turn 3, R2 end of turn 5, R3 opponent's turn 2`, d.score.rows[0].e === 3 && d.score.rows[1].sOwn === 5 && d.score.rows[2].sOpp === 2 && d.score.endSec === 4);
  check(`${tag}: the running total adds up`, d.score.rows[4].run + d.score.end + d.score.endSec === d.score.primTotal + d.score.secTotal && Number(await card.getAttribute('data-total')) === d.score.total);
  const total1 = d.score.total;
  await page.tap('#board-score-ready');
  d = await dbg();
  check(`${tag}: Battle Ready off: 10 less`, d.score.total === total1 - 10 && !d.score.ready);
  await page.tap('#board-score-ready');
  await card.locator('details summary').tap();
  check(`${tag}: "When is each part scored?" explains the timing`, /Command phase/.test(await page.textContent('#board-score-when')) && /End of your opponent's turn/.test(await page.textContent('#board-score-when')));
  await card.locator('details summary').tap();
  await card.scrollIntoViewIfNeeded();
  await page.screenshot({ path: join(SHOTS, `calc_score_1_${tag}.png`) });
  if (tag === 'tablet') {
    // kept after a reload
    await page.reload();
    await page.waitForSelector('#board-score');
    d = await dbg();
    check('tablet: after a reload: the sheet is as it was', d.score?.total === total1 && (await page.inputValue('#board-score input[data-k="s"][data-r="2"]')) === '5', JSON.stringify(d.score?.total));
    // saved with the turns: the score goes with it
    await page.tap('button[data-action="board-step"][data-i="0"]');
    answers.push('A – Full game');
    await page.tap('#board-lib-save-turns');
    const lib = await page.evaluate(() => window.__calc.state.board.lib);
    const e = lib.find(x => x.name === 'A – Full game');
    check('tablet: "Save with 1 turn" keeps the score sheet', !!e && e.score?.s?.[2] === 5 && e.score?.e?.[1] === 3 && e.score?.o?.[3] === 2 && e.score?.endS === 4, JSON.stringify(e?.score));
  }
  console.log(logs.join('\n'));
  check(`${tag}: no console errors`, errs.length === 0, errs.join(' | '));
  await ctx.close();
}

try {
  await waitForServer();
  const browser = await chromium.launch(existsSync(PREINSTALLED) ? { executablePath: PREINSTALLED } : {});
  await run(browser, 'iPad Pro 11 landscape', 'tablet');
  await run(browser, 'Pixel 7', 'phone');
  await browser.close();
} catch (err) {
  failures++;
  console.error(err);
} finally {
  server.kill();
}
console.log(failures ? `\n${failures} FAILED` : '\nall passed');
process.exit(failures ? 1 : 0);
