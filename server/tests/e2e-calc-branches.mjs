// End-to-end (1.225.0): "would a different decision have mattered?" - a board plan with a decision (Go left / Go right)
// and, on the left path, a chance split "their charge destroys the Grey Hunters" (boardview splitChance, plantree
// chanceFates). Checks, against the running app on a phone:
//  - the "destroyed" branch's forecast loses the Grey Hunters from that battle round on (every simulated game), the
//    "survives" branch does not (the fix: a unit taken off the board used to stay in the forecast's army);
//  - the branch map lists each path's win chance, average VP margin and the points each side loses, with the
//    difference from the main path, the same numbers as the forecast results (missionview branchStats);
//  - the path on the board: the range of the losses and the units most likely destroyed; the branches panel's lines.
//
// Run: cd server && npm run test:e2e:calc:branches   (screenshots to $CALC_SHOTS, default tests/screenshots/)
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
const dbDir = mkdtempSync(join(tmpdir(), 'w40k-calc-branches-'));
const SHOTS = process.env.CALC_SHOTS ?? join(here, 'screenshots');
mkdirSync(SHOTS, { recursive: true });
const SW_LIST = readFileSync(join(here, 'fixtures', 'gw-space-wolves-2000.txt'), 'utf8');
const ORK_LIST = readFileSync(join(here, 'fixtures', 'gw-orks-1000.txt'), 'utf8');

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
async function intoView(loc) {
  for (let i = 0; ; i++) {
    try { await loc.scrollIntoViewIfNeeded({ timeout: 5000 }); return; }
    catch (e) { if (i >= 5 || !/not attached|not stable|Timeout/i.test(String(e?.message ?? e))) throw e; await new Promise(r => setTimeout(r, 300)); }
  }
}

const PREINSTALLED = '/opt/pw-browsers/chromium';
let browser;
try {
  await waitForServer();
  browser = await chromium.launch(existsSync(PREINSTALLED) ? { executablePath: PREINSTALLED } : {});
  const ctx = await browser.newContext({ ...devices['Pixel 7'], deviceScaleFactor: 2 });
  const page = await ctx.newPage();
  const errs = [], logs = [];
  page.on('console', m => { if (m.type() === 'error') errs.push(m.text()); if (/\[calc\] forecast:/.test(m.text())) logs.push(m.text()); });
  page.on('pageerror', e => errs.push(String(e)));
  page.on('dialog', d => d.accept());
  await page.goto(`${BASE}/calc/`); await page.waitForSelector('textarea[data-side="A"]');
  await page.fill('textarea[data-side="A"]', SW_LIST); await page.tap('button[data-action="parse"][data-side="A"]');
  await page.fill('textarea[data-side="B"]', ORK_LIST); await page.tap('button[data-action="parse"][data-side="B"]');
  const set = (tk, x, y) => page.evaluate(([t, px, py]) => { const toks = window.__calc.board().stepTokens; toks[t] = { ...(toks[t] ?? {}), x: px, y: py }; document.querySelector('button[data-action="board-step"].on')?.click(); }, [tk, x, y]);
  await page.tap('button[data-action="view"][data-value="board"]');
  await page.waitForSelector('#board-svg');
  await page.locator('button[data-action="board-place"][data-side="A"]', { hasText: 'Grey Hunters' }).tap();
  await page.locator('button[data-action="board-place"][data-side="B"]', { hasText: 'Meganobz' }).tap();
  const toks = await page.evaluate(() => window.__calc.board().tokens.map(t => t.tk));
  const GH = toks.find(t => t.startsWith('A:')), MN = toks.find(t => t.startsWith('B:'));
  const ghName = await page.evaluate((tk) => window.__calc.state.armies.A.units.find(u => `A:${u.key}` === tk).name, GH);
  await set(GH, 22, 26); await set(MN, 22, 36);
  await page.locator('button[data-action="board-step-add"]').tap();                 // Turn 1
  // after Turn 1, my decision: go left (the main path) or go right
  await page.locator('#board-branch').tap();
  await page.waitForSelector('#board-treemap');
  const o1 = page.locator('#board-tree .tsplit').first().locator(':scope > .topt');
  await o1.nth(0).locator('input.tlabel').fill('Go left'); await o1.nth(0).locator('input.tlabel').blur();
  await o1.nth(1).locator('input.tlabel').fill('Go right'); await o1.nth(1).locator('input.tlabel').blur();
  await set(GH, 40, 28);                                                            // Go right, Turn 2: away from the Meganobz
  await page.locator('#board-tree .topt').first().locator('button[data-action="board-branch-view"]').tap();
  await set(MN, 22, 31);                                                            // Go left, Turn 2: the Meganobz close in
  // after Turn 2 on the left: a chance - the Meganobz charge and destroy the Grey Hunters (worked out by the calculator)
  await page.locator('#board-branch').tap();
  await page.waitForFunction(() => document.querySelectorAll('#board-tree .tsplit').length === 2);
  const in2 = () => page.locator('#board-tree .tsplit').nth(1);
  await in2().locator('button[data-action="board-split-kind"][data-value="chance"]').tap();
  await in2().locator('button[data-action="board-split-auto"][data-value="wipe"]').tap();
  await in2().locator('select[data-input="board-split-atk"]').selectOption(MN);
  await in2().locator('select[data-input="board-split-def"]').selectOption(GH);
  await in2().locator('button[data-action="board-split-how"][data-value="charge"]').tap();
  await page.waitForFunction(() => /From the calculator: \d+%/.test(document.querySelectorAll('#board-tree .tsplit')[1]?.textContent ?? ''), null, { timeout: 120000 });
  const plan = await page.evaluate(() => Object.values(window.__calc.state.board.plans)[0].variants.map((v, i) => ({ i, label: v.branch?.label ?? v.name, parent: v.parent ?? null })));
  const viOf = (re) => plan.find(p => re.test(p.label))?.i;
  const iRight = viOf(/^Go right$/), iDead = viOf(/destroyed$/), iMain = 0;
  check('the chance split names its branches after the unit', iDead != null && /^Grey Hunters/.test(plan[iDead].label), JSON.stringify(plan));

  // work every path out from the branch map
  await page.waitForSelector('#board-tree-forecast');
  await page.locator('#board-tree-forecast').tap();
  await page.waitForFunction(() => window.__calc.mission().pairsReady && !window.__calc.mission().busy && document.querySelectorAll('#board-tree-stats tbody tr[data-win]').length === 3, null, { timeout: 240000 });
  const res = await page.evaluate(() => Object.fromEntries(window.__calc.mission().compare.filter(c => /^plan\d+$/.test(c.key)).map(c => [c.key.slice(4), { pWinA: c.result.pWinA, margin: c.result.margin, A: c.result.A.lost, B: c.result.B.lost, trials: c.result.trials, fates: c.result.fates }])));
  const gh = (vi) => res[vi]?.A?.byUnit?.[ghName];
  // Step 1 (1.226.1: a condition on that attack): the split after Turn 2 is the Meganobz' charge in their turn of battle
  // round 2 - in the games where both units are still there then; there the "destroyed" branch loses the Grey Hunters
  const mnName = await page.evaluate((tk) => window.__calc.state.armies.B.units.find(u => `B:${u.key}` === tk).name, MN);
  const fD = res[iDead]?.fates?.find(f => f.name === ghName), fS = res[iMain]?.fates?.find(f => f.name === ghName);
  check('the branches carry the attack: the Meganobz on the Grey Hunters in battle round 2, applied in the same games in both', fD?.atk === mnName && fD.round === 2 && fD.dies === true && fS?.dies === false && fD.applied > 0.5 && fD.applied === fS.applied, JSON.stringify({ fD, fS }));
  check('the "destroyed" branch: the Grey Hunters are destroyed by the end of round 2 in every game the charge happened in', gh(iDead) && gh(iDead).byRound[1] >= fD.applied - 1e-9 && gh(iDead).byRound[0] < 0.5, JSON.stringify(gh(iDead)));
  check('… the "survives" branch keeps them (not destroyed in that turn every time)', gh(iMain) && gh(iMain).p < 1 && gh(iMain).byRound[1] < gh(iDead).byRound[1], JSON.stringify(gh(iMain)));
  check('… so that branch loses more points than the one where they survive', res[iDead].A.points.mean >= res[iMain].A.points.mean + 50, `${res[iDead].A.points.mean} vs ${res[iMain].A.points.mean}`);
  check('every branch is forecast with the same number of games', Object.values(res).every(r => r.trials === 1500), JSON.stringify(Object.values(res).map(r => r.trials)));

  // Step 2: the table on the branch map
  const rows = await page.$$eval('#board-tree-stats tbody tr[data-vi]', els => els.map(e => ({ vi: Number(e.dataset.vi), win: Number(e.dataset.win), margin: Number(e.dataset.margin), lostMe: Number(e.dataset.lostMe), lostThem: Number(e.dataset.lostThem), ref: e.classList.contains('ref'), on: e.classList.contains('on'),
    cells: [...e.querySelectorAll('td')].map(td => td.textContent.replace(/\s+/g, ' ').trim()), deltas: [...e.querySelectorAll('[data-d]')].map(d => `${d.dataset.d}:${d.textContent.trim()}`) })));
  check('the branch map lists every path with its win %, VP margin and the points each side loses', rows.length === 3 && rows.every(r => /^\d+%/.test(r.cells[1]) && /^[+−]?\d|^0/.test(r.cells[2]) && /^\d/.test(r.cells[3]) && /^\d/.test(r.cells[4])), JSON.stringify(rows.map(r => r.cells)));
  const same = rows.every(r => { const x = res[r.vi]; return x && Math.abs(r.win - x.pWinA) < 1e-3 && Math.abs(r.margin - x.margin.mean) < 0.01 && Math.abs(r.lostMe - x.A.points.mean) < 0.05 && Math.abs(r.lostThem - x.B.points.mean) < 0.05; });
  check('… the same numbers as the forecast of each path (I am A: my losses = A\'s, theirs = B\'s)', same, JSON.stringify({ rows: rows.map(r => [r.vi, r.win, r.margin, r.lostMe, r.lostThem]), res: Object.fromEntries(Object.entries(res).map(([k, x]) => [k, [x.pWinA, x.margin.mean, x.A.points.mean, x.B.points.mean]])) }));
  const ref = rows.find(r => r.ref);
  check('… nothing marked yet: the differences are from the main path (Go left ▸ survives), shown under every other path', ref?.vi === iMain && rows.filter(r => !r.ref).every(r => r.deltas.length === 4) && ref.deltas.length === 0, JSON.stringify(rows.map(r => [r.vi, r.ref, r.deltas])));
  const dead = rows.find(r => r.vi === iDead);
  const dWin = Math.round(dead.win * 100) - Math.round(ref.win * 100);
  check('… the difference reads off the two rows (win % and my points lost)', dead.deltas.some(d => d.startsWith('lostMe:+')) && Math.abs(Number(dead.deltas.find(d => d.startsWith('win:')).slice(4).replace('−', '-').replace('±', '')) - dWin) <= 1, JSON.stringify(dead.deltas));
  // the path on the board (the destroyed branch is on the board after the split was set up): ranges and the units at risk
  const risk = (await page.textContent('#board-tree-risk')).replace(/\s+/g, ' ').trim();
  check('the path on the board: the spread of each side\'s losses and the units most likely destroyed', /you lose ~[\d,]+ pts \(8 games in 10: [\d,]+–[\d,]+\), they lose ~[\d,]+ \([\d,]+–[\d,]+\)/.test(risk) && /Most likely destroyed: yours .*\d+%.* · theirs /.test(risk), risk);
  // the branches panel: each option's own line (a chance option weighted, the decision's value)
  const lines = await page.$$eval('#board-tree .tstat', els => els.map(e => e.textContent.replace(/\s+/g, ' ').trim()));
  check('the branches panel shows win, VP margin and both sides\' losses under each option', lines.length >= 4 && lines.every(l => /^win \d+% · VP [+−]?\d+ · you lose ~[\d,]+ pts · they lose ~[\d,]+ pts/.test(l)), JSON.stringify(lines));
  const head = (await page.textContent('#board-treemap .small')).replace(/\s+/g, ' ').trim();
  check('the map\'s headline still gives the plan\'s win chance and the best decision', /You win \d+%.*best now: (Go left|Go right)/.test(head), head);

  // the screenshot: the branch map with the new figures
  await page.locator('#board-tree .tsplit').nth(1).locator(':scope > .topt').nth(1).locator('button[data-action="board-branch-view"]').tap();
  await page.waitForSelector('#board-tree-stats tr.on');
  await intoView(page.locator('#board-tree-stats'));
  const shot = join(SHOTS, 'calc_225_branch_losses.png');
  await page.locator('#board-treemap').screenshot({ path: shot });
  console.log(`  screenshot: ${shot}`);
  // a decision marked as taken at the table: the differences are from that path
  await page.locator('#board-tree .tsplit').first().locator(':scope > .topt').nth(1).locator('button[data-action="board-branch-chosen"]').tap();
  await page.waitForFunction(() => document.querySelector('#board-tree-stats tr.ref') != null);
  const ref2 = await page.$eval('#board-tree-stats tr.ref', e => Number(e.dataset.vi));
  check('"Chosen" at the table: the differences are from the path that happened (Go right)', ref2 === iRight, String(ref2));
  console.log(`  forecast log: ${logs.at(-1) ?? '(none)'}`);
  check('no console errors', errs.length === 0, errs.join(' | '));
  await ctx.close();
} catch (e) {
  failures++;
  console.error(e);
} finally {
  await browser?.close();
  server.kill();
}
console.log(failures ? `\n${failures} check(s) FAILED` : '\nall checks passed');
process.exit(failures ? 1 : 0);
