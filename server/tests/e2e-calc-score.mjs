// End-to-end: practice (no opponent) - the whole game planned, with its running score (boardview.mjs scoreCardHtml /
// practiceScore, forecast.mjs plannedPrimary). Tablet: the card is in the opponent's column; one row a battle round, its
// columns when each part is scored (primary: Command phase, end of your turn; secondary: end of your turn, end of your
// opponent's turn) and an End row for the end of the battle, each with its own box; R1 ＋ plans battle round 1; a unit moved onto an objective raises the objectives held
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
  check(`${tag}: only the round on screen (R1) is highlighted`, (await card.locator('tr.cur').count()) === 1 && (await card.locator('tr.cur').getAttribute('data-round')) === '1');
  const heads = await card.locator('thead th').allTextContents();
  check(`${tag}: the columns say when: Primary (Command phase, End of your turn), Secondary (End of your turn, End of opp's turn)`, ['Primary', 'Secondary', 'Cmd phase', 'End of turn', "Opp's turn"].every(h => heads.includes(h)), JSON.stringify(heads));
  check(`${tag}: one row a round (5) and an End row, a box for each moment`, (await card.locator('tbody tr[data-round]').count()) === 6 && (await card.locator('tr[data-round="3"] input[data-input="board-score"]').count()) === 4
    && (await card.locator('tr[data-round="end"] input[data-k="endP"]').count()) === 1 && (await card.locator('tr[data-round="end"] input[data-k="endS"]').count()) === 1);
  const boxH = (await card.locator('tr[data-round="3"]').boundingBox()).height;
  check(`${tag}: a round is one line (compact)`, boxH < 48, String(boxH));
  const fit = await card.evaluate(c => { const t = c.querySelector(".score-tbl"); return { t: Math.round(t.getBoundingClientRect().right), c: Math.round(c.getBoundingClientRect().right), cw: Math.round(c.clientWidth), cols: [...t.querySelectorAll("tr[data-round=\"3\"] td")].map(d => Math.round(d.getBoundingClientRect().width)), pad: getComputedStyle(c).paddingLeft }; });
  check(`${tag}: the table fits in the card (Total column not cut off)`, fit.t <= fit.c, JSON.stringify(fit));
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
  check(`${tag}: R2 (not planned) holds what Turn 1 left, marked *; its Command phase counts what the end of R1 left`, d.score.rows[1].held === d.score.rows[0].held && d.score.rows[1].heldC === d.score.rows[0].held && !d.score.rows[1].planned && /\*/.test(await card.locator('tr[data-round="2"]').textContent()));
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
  // a primary box shows the worked-out VP (grey); typing what I would score keeps the difference
  const c2 = card.locator('input[data-k="c"][data-r="2"]');
  const auto2 = Number(await c2.getAttribute('placeholder'));
  check(`${tag}: R2 Command phase box shows the worked-out primary (${auto2}) in grey`, auto2 === d.score.rows[1].autoC && (await c2.inputValue()) === '', JSON.stringify(d.score.rows[1]));
  await type('c', 2, String(auto2 + 2));
  d = await dbg();
  check(`${tag}: typing ${auto2 + 2} there adds 2 (kept as +2) and shows ${auto2 + 2}`, d.score.rows[1].c === 2 && d.score.rows[1].pC === Math.min(15, auto2 + 2) && (await card.locator('input[data-k="c"][data-r="2"]').inputValue()) === String(auto2 + 2), JSON.stringify(d.score.rows[1]));
  await type('c', 2, '');
  d = await dbg();
  check(`${tag}: emptying it goes back to the worked-out VP`, d.score.rows[1].c === 0 && d.score.rows[1].pC === auto2);
  check(`${tag}: the running total adds up`, d.score.rows[4].run + d.score.end + d.score.endSec === d.score.primTotal + d.score.secTotal && Number(await card.getAttribute('data-total')) === d.score.total);
  const total1 = d.score.total;
  await page.tap('#board-score-ready');
  d = await dbg();
  check(`${tag}: Battle Ready off: 10 less`, d.score.total === total1 - 10 && !d.score.ready);
  await page.tap('#board-score-ready');
  // my primary card, shown: when each part scores, from the card (Battlefield Dominance for A in this mirror)
  check(`${tag}: the old "When is each part scored?" text is gone`, (await card.locator('#board-score-when').count()) === 0 && !/When is each part scored/.test(await card.textContent()));
  const mine = card.locator('#board-score-card');
  const myWhens = await mine.locator('.pc-when').evaluateAll(els => els.map(e => e.querySelector('b').textContent + ' ' + (e.querySelector(':scope > .muted')?.textContent ?? '')));
  check(`${tag}: my primary card (${d.score.mission}) is shown, each part with when it scores`, await mine.isVisible() && /My primary: /.test(await card.locator('#board-score-card-head').textContent())
    && myWhens.some(w => /^End of your Command phase · from battle round 2/.test(w)) && myWhens.some(w => /^End of your turn/.test(w)), JSON.stringify(myWhens));
  if (d.score.mission === 'Battlefield Dominance') check(`${tag}: Battlefield Dominance reads 3 VP per objective (Command phase) and 2 VP for more (end of turn, R1–2)`, /3 VP per objective you control/.test(await mine.textContent()) && /battle rounds 1–2/.test(await mine.textContent()) && /2 VP if you control more objectives than your opponent/.test(await mine.textContent()));
  // the opponent's card: a drop-down, closed to start with
  const opp = card.locator('#board-score-opp');
  check(`${tag}: the opponent's card is there, closed`, (await opp.count()) === 1 && !(await opp.evaluate(e => e.open)) && !(await card.locator('#board-score-opp-card').isVisible()) && /Opponent's primary: /.test(await opp.locator(':scope > summary').textContent()));
  await opp.locator(':scope > summary').tap();
  check(`${tag}: opening it shows the opponent's card with its timing`, await card.locator('#board-score-opp-card').isVisible() && (await card.locator('#board-score-opp-card .pc-when').count()) > 0);
  if (tag === 'tablet') await card.locator('#board-score-card').scrollIntoViewIfNeeded();
  await page.screenshot({ path: join(SHOTS, `calc_score_2_card_${tag}.png`) });
  await opp.locator(':scope > summary').tap();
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
