// End-to-end (1.226.0): review a game you played - "would a different decision have mattered?". Plays a short game
// through the app on a phone, the way it is played at the table (Plan: units placed, ▶ Start the game; Play: the
// tracker's scores, the models lost on the live table's "Update the table" card, Turn done to the end of the battle,
// a unit moved now and then), then:
//  - Game › Saved games: 📼 Review opens the game on the Board as "As played" - one step per battle round, the units
//    destroyed gone from the round they went in, the score after each player turn, who went first;
//  - ⑂ What if… at Turn 3 (my decision, the opponent went first): the alternative's forecast starts in battle round 3,
//    the second player turn, with the real score and the units destroyed before it (models lost later in the game do
//    not count yet), and is set against "As played" forecast from the same moment (same seed, same start);
//  - the comparison table: What happened from then on, the "As played" forecast, the alternative with its differences;
//  - the 📒 prediction record card on the live table offers the same review (and reopens it);
//  - ⚖ Luck vs decisions (1.227.0): the forecast before and after every player turn, the dice by side, the moves of
//    each round, the decisions tested (the Turn 3 alternative), expected against real losses turn by turn.
//
// Run: cd server && npm run test:e2e:calc:review   (screenshots to $CALC_SHOTS, default tests/screenshots/)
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
const dbDir = mkdtempSync(join(tmpdir(), 'w40k-calc-review-'));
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
  page.on('console', m => { if (m.type() === 'error') errs.push(m.text()); if (/\[board\] review|\[calc\] review|\[calc\] luck vs decisions/.test(m.text())) logs.push(m.text()); });
  page.on('pageerror', e => errs.push(String(e)));
  page.on('dialog', d => d.accept());
  await page.goto(`${BASE}/calc/`); await page.waitForSelector('textarea[data-side="A"]');
  await page.fill('textarea[data-side="A"]', SW_LIST); await page.tap('button[data-action="parse"][data-side="A"]');
  await page.fill('textarea[data-side="B"]', ORK_LIST); await page.tap('button[data-action="parse"][data-side="B"]');
  const txt = async (q) => (await page.textContent(q)).replace(/\s+/g, ' ').trim();
  // a unit moved on the board: its token in the step on screen (Plan: the plan; Play: the live table's round)
  const set = (tk, x, y) => page.evaluate(([t, px, py]) => { const toks = window.__calc.board().stepTokens; toks[t] = { ...(toks[t] ?? {}), x: px, y: py }; document.querySelector('button[data-action="board-step"].on')?.click(); }, [tk, x, y]);

  // ---- Plan: three units a side on the board, then ▶ Start the game
  await page.tap('button[data-action="view"][data-value="board"]');
  await page.waitForSelector('#board-svg');
  const PICK = { A: ['Grey Hunters', 'Scout Squad (1)', 'Thunderwolf Cavalry (1)'], B: ['Beastboss', 'Meganobz', 'Flash Gitz'] };
  for (const X of ['A', 'B']) for (const n of PICK[X]) await page.locator(`button[data-action="board-place"][data-side="${X}"]`, { hasText: n }).first().tap();
  const U = await page.evaluate((pick) => {
    const s = window.__calc.state, out = {};
    for (const X of ['A', 'B']) for (const n of pick[X]) { const cu = s.armies[X].units.find(u => u.name === n); out[n] = { tk: `${X}:${cu.key}`, points: cu.points ?? 0, side: X }; }
    return out;
  }, PICK);
  const tkOf = (n) => U[n].tk;
  // deployment: the Space Wolves (A) along one edge, the Orks (B) along the other
  const DEP = { 'Grey Hunters': [14, 10], 'Scout Squad (1)': [24, 10], 'Thunderwolf Cavalry (1)': [34, 10], Beastboss: [14, 50], Meganobz: [24, 50], 'Flash Gitz': [34, 50] };
  for (const [n, [x, y]] of Object.entries(DEP)) await set(tkOf(n), x, y);
  check('Plan: six units on the board for the deployment', (await page.evaluate(() => window.__calc.board().tokens.length)) === 6);
  await page.tap('#board-live');
  await page.waitForSelector('#board-live-bar');

  // ---- Play: the game, turn by turn (the Orks go first)
  const tracker = async (open) => {
    const isOpen = (await page.locator('#game-bar-tracker[aria-expanded="true"]').count()) > 0;
    if (open && !isOpen) await page.tap('#game-bar-tracker');
    if (!open && isOpen) { if (await page.locator('#tracker-close').count()) await page.tap('#tracker-close'); else await page.tap('#game-bar-tracker'); }
    if (open) await page.waitForSelector('#play-turn-done');
  };
  const score = async (X, vp) => { await tracker(true); for (let i = 0; i < vp / 5; i++) await page.tap(`button[data-action="mission-score-step"][data-side="${X}"][data-k="primary"][data-delta="5"]`); };
  // models lost, on the live table's "Update the table" card (☠ Models lost this turn: − takes one model off)
  const lose = async (n, models = Infinity) => {
    await tracker(false);
    await page.waitForSelector('#board-upd-loss');
    if ((await page.getAttribute('#board-upd-loss', 'aria-expanded')) !== 'true') { await intoView(page.locator('#board-upd-loss')); await page.tap('#board-upd-loss'); }
    const row = () => page.locator(`#board-upd-losses [data-loss="${tkOf(n)}"]`);
    const start = await row().count() ? Number(await row().locator('[data-left]').getAttribute('data-left')) : 0;
    const goal = Math.max(0, start - models);
    // (the card is drawn again as the turn's odds come in: a tap on a card being replaced is lost - look again, tap again)
    for (let tries = 0; tries < 40; tries++) {
      if (!(await row().count())) break;                               // destroyed: off the table, off the list
      const left = Number(await row().locator('[data-left]').getAttribute('data-left'));
      if (left <= goal) break;
      await intoView(row().locator('button[data-delta="-1"]'));
      await row().locator('button[data-delta="-1"]').tap();
      await page.waitForFunction(([tk, l]) => { const r = document.querySelector(`#board-upd-losses [data-loss="${tk}"] [data-left]`); return !r || Number(r.dataset.left) < l; }, [tkOf(n), left], { timeout: 5000 }).catch(() => {});
    }
    const end = await row().count() ? Number(await row().locator('[data-left]').getAttribute('data-left')) : 0;
    if (end !== goal) throw new Error(`${n}: ${end} models left, ${goal} wanted`);
  };
  const turnDone = async () => { await tracker(true); await intoView(page.locator('#play-turn-done')); await page.tap('#play-turn-done'); await page.waitForTimeout(120); };
  await tracker(true);
  await page.tap('#play-bar button[data-action="mission-next"][data-value="B"]');       // the Orks take the first turn
  // Round 1: both players move up, nothing scored
  await tracker(false); await set(tkOf('Meganobz'), 24, 40); await turnDone();
  await tracker(false); await set(tkOf('Grey Hunters'), 16, 22); await turnDone();
  // Round 2: the Orks score 5 and destroy the Grey Hunters; the Space Wolves score 5 and destroy the Beastboss
  await score('B', 5); await lose('Grey Hunters'); await turnDone();
  await tracker(false); await set(tkOf('Thunderwolf Cavalry (1)'), 30, 30); await score('A', 5); await lose('Beastboss'); await turnDone();
  // Round 3: the Orks score 10, two Thunderwolf Cavalry lost; the Space Wolves score 5 and destroy the Flash Gitz
  await score('B', 10); await lose('Thunderwolf Cavalry (1)', 2); await turnDone();
  await score('A', 5); await lose('Flash Gitz'); await turnDone();
  // Round 4: the Orks score 10 and destroy the Scout Squad; the Space Wolves score 10
  await score('B', 10); await lose('Scout Squad (1)'); await turnDone();
  await score('A', 10); await turnDone();
  // Round 5: 10 and 5, End the battle
  await score('B', 10); await turnDone();
  await score('A', 5); await turnDone();
  const g = await page.evaluate(() => { const m = window.__calc.state.mission, gg = m.game; return { over: !!gg.over, first: m.first, done: gg.turnsDone, A: gg.A.primary, B: gg.B.primary, destroyed: { A: gg.A.destroyed, B: gg.B.destroyed }, savedId: m.savedId ?? null, games: window.__calc.state.games.map(x => x.name) }; });
  check('the battle is over: the Orks went first, 10 player turns, 25–35 primary, and the game was saved when it ended', g.over && g.first === 'B' && g.done === 10 && g.A === 25 && g.B === 35 && g.savedId && g.games.length === 1, JSON.stringify(g));

  // ---- Game › Saved games: 📼 Review
  await page.tap('#tab-game');
  await page.waitForSelector('button[data-action="game-review"]');
  await page.locator('button[data-action="game-review"]').first().tap();
  await page.waitForSelector('#board-review');
  const rv = await page.evaluate(() => { const r = window.__calc.board().review; return r && { name: r.name, path: r.path, meta: { first: r.meta.first, me: r.meta.me, over: r.meta.over, rounds: r.meta.rounds, final: r.meta.final, turns: r.meta.turns.map(t => [t.round, t.turn, t.vp.A.primary, t.vp.B.primary, !!t.said]), dead: r.meta.dead, notes: r.meta.notes, log: !!r.meta.log }, steps: r.paths[r.ri].steps, plans: r.plans() }; });
  const view = await page.evaluate(() => window.__calc.state.view);
  check('📼 Review opens the Board on "As played": Deploy to Turn 5, Turn 1 on screen', view === 'board' && rv?.name === 'As played' && rv.path?.root && rv.steps.join() === 'Deploy,Turn 1,Turn 2,Turn 3,Turn 4,Turn 5' && (await page.evaluate(() => window.__calc.board().cur)) === 1, JSON.stringify({ view, name: rv?.name, steps: rv?.steps, path: rv?.path }));
  check('… its record: the Orks first, 10 player turns with the score after each, the final score with Battle Ready, the prediction record found', rv.meta.first === 'B' && rv.meta.me === 'A' && rv.meta.over && rv.meta.turns.length === 10 && JSON.stringify(rv.meta.turns.map(t => [t[0], t[1], t[2], t[3]])) === JSON.stringify([[1, 'B', 0, 0], [1, 'A', 0, 0], [2, 'B', 0, 5], [2, 'A', 5, 5], [3, 'B', 5, 15], [3, 'A', 10, 15], [4, 'B', 10, 25], [4, 'A', 20, 25], [5, 'B', 20, 35], [5, 'A', 25, 35]]) && rv.meta.final?.A === 35 && rv.meta.final?.B === 45 && rv.meta.log, JSON.stringify(rv.meta));
  const root = rv.plans.find(p => p.review.root);
  const has = (st, n) => [...st.A, ...st.B].includes(n);
  const alive = (n) => root.units.map(st => (has(st, n) ? 1 : 0)).join('');
  check('… the units as the game went: the Grey Hunters and the Beastboss gone from Turn 2, the Flash Gitz from Turn 3, the Scout Squad from Turn 4; the Thunderwolf Cavalry and Meganobz to the end',
    alive('Grey Hunters') === '110000' && alive('Beastboss') === '110000' && alive('Flash Gitz') === '111000' && alive('Scout Squad (1)') === '111100' && alive('Thunderwolf Cavalry (1)') === '111111' && alive('Meganobz') === '111111', JSON.stringify(root.units));
  const card = await page.evaluate(() => { const e = document.getElementById('board-review'); return { result: e.dataset.result, margin: Number(e.dataset.margin), lostMe: Number(e.dataset.lostMe), lostThem: Number(e.dataset.lostThem), text: e.textContent.replace(/\s+/g, ' ').trim() }; });
  const ptsA = U['Grey Hunters'].points + U['Scout Squad (1)'].points, ptsB = U.Beastboss.points + U['Flash Gitz'].points;
  check(`the review card: you lost 35–45, you lost ${ptsA} pts (2 units), they lost ${ptsB} (2 units)`, card.result === 'loss' && card.margin === -10 && card.lostMe === ptsA && card.lostThem === ptsB && /you lost 35–45 VP/.test(card.text) && /Orks went first/.test(card.text), JSON.stringify(card));
  await page.tap('#board-review-turns-btn');
  const turns = await page.$$eval('#board-review-turns tbody tr[data-n]', els => els.map(e => ({ round: Number(e.dataset.round), turn: e.dataset.turn, me: Number(e.dataset.vpMe), them: Number(e.dataset.vpThem), cells: [...e.querySelectorAll('td')].map(td => td.textContent.replace(/\s+/g, ' ').trim()) })));
  check('Turn by turn: the score after each player turn (Battle Ready in) and the units each turn destroyed', turns.length === 10 && turns[3].me === 15 && turns[3].them === 15 && /Beastboss/.test(turns[3].cells[3]) && /Grey Hunters/.test(turns[2].cells[3]) && /Flash Gitz/.test(turns[5].cells[3]) && /Scout Squad/.test(turns[6].cells[3]) && turns[9].me === 35 && turns[9].them === 45, JSON.stringify(turns.map(t => [t.round, t.turn, t.me, t.them, t.cells[3]])));
  await page.tap('#board-review-turns-btn');
  check('"As played" is the record: no ＋ Next turn and no ▶ Start the game on it', (await page.locator('button[data-action="board-step-add"]').count()) === 0 && (await page.locator('#board-live').count()) === 0 && (await page.locator('#board-branch').count()) === 0);

  // ---- ⑂ What if… at Turn 3: the Thunderwolf Cavalry go somewhere else
  await page.tap('button[data-action="board-step"][data-i="3"]');
  await page.waitForSelector('#board-review-branch');
  check('Turn 3 of "As played": ⑂ What if… (Turn 3)', /What if… \(Turn 3\)/.test(await txt('#board-review-branch')));
  await page.tap('#board-review-branch');
  await page.waitForSelector('#board-treemap');
  const alt = await page.evaluate(() => { const r = window.__calc.board().review; return { vi: r.vi, path: r.path, paths: r.paths.filter(p => p.review).map(p => [p.name, p.steps.length]), cur: window.__calc.board().cur }; });
  check('the alternative "Instead (Turn 3)": its own Turn 3, starting in battle round 3 in my turn (the second player turn: the Orks went first), my losses of round 3 in, theirs not yet',
    alt.path && !alt.path.root && alt.path.at === 2 && alt.path.side === 'A' && alt.path.startRound === 3 && alt.path.startTurn === 1 && alt.path.cap?.A === 3 && alt.path.cap?.B === 2 && alt.cur === 3 && alt.paths.some(([n, len]) => /Instead \(Turn 3\)/.test(n) && len === 4), JSON.stringify(alt));
  await set(tkOf('Thunderwolf Cavalry (1)'), 40, 44);                                // instead: the Thunderwolf Cavalry charge the Flash Gitz' flank
  await page.waitForSelector('#board-tree-forecast');
  await intoView(page.locator('#board-tree-forecast'));
  await page.tap('#board-tree-forecast');
  await page.waitForFunction(() => window.__calc.mission().pairsReady && !window.__calc.mission().busy && document.querySelector('#board-review-stats tr.ref[data-win]') && document.querySelector('#board-review-stats tr[data-vi][data-win]'), null, { timeout: 240000 });

  // the forecasts: where they start, and that "As played" is forecast from the same moment
  const P = await page.evaluate((vi) => ({ alt: window.__calc.mission().paramsOf(vi), refs: window.__calc.mission().refParams() }), alt.vi);
  const a = P.alt, r0 = P.refs[0]?.P;
  check('the alternative\'s forecast starts in battle round 3, second player turn, the Orks first, with the real score then (A 5, B 15 primary)', a.startRound === 3 && a.startTurn === 1 && a.first === 'B' && a.startDrawn === 0 && a.start.A.primary === 5 && a.start.B.primary === 15, JSON.stringify(a));
  check('… with the units destroyed before it (the Grey Hunters, the Beastboss), not the ones destroyed later in the game', JSON.stringify(a.start.A.destroyed) === '["Grey Hunters"]' && JSON.stringify(a.start.B.destroyed) === '["Beastboss"]', JSON.stringify({ A: a.start.A.destroyed, B: a.start.B.destroyed }));
  check('"As played" is forecast from the same moment, with the same start and as many turns of the real game as the alternative plans', P.refs.length === 1 && r0 && r0.startRound === 3 && r0.startTurn === 1 && r0.first === 'B' && JSON.stringify(r0.start) === JSON.stringify(a.start) && r0.stepsPlanned === 4 && a.stepsPlanned === 4, JSON.stringify(P.refs));
  const ap = (await page.evaluate(() => window.__calc.board().review.plans())).find(p => p.index === alt.vi), rf = (await page.evaluate(() => window.__calc.board().review.refs()))[0];
  check('… in both, the Flash Gitz and the Scout Squad are still on the table in Turn 3 (destroyed later: the forecast decides); the Grey Hunters are not',
    [ap.units[3], rf.units[3]].every(st => has(st, 'Flash Gitz') && has(st, 'Scout Squad (1)') && !has(st, 'Grey Hunters') && !has(st, 'Beastboss')), JSON.stringify({ alt: ap.units[3], ref: rf.units[3] }));

  // the table: what happened from Turn 3 on, "As played" forecast, the alternative with its differences
  const rows = await page.evaluate(() => [...document.querySelectorAll('#board-review-stats tbody tr')].map(e => ({ cls: e.className, vi: e.dataset.vi ?? null, ref: e.dataset.ref ?? null, happened: e.dataset.happened ?? null, refKey: e.dataset.refKey ?? null,
    win: e.dataset.win != null ? Number(e.dataset.win) : null, margin: e.dataset.margin != null ? Number(e.dataset.margin) : null, lostMe: e.dataset.lostMe != null ? Number(e.dataset.lostMe) : null, lostThem: e.dataset.lostThem != null ? Number(e.dataset.lostThem) : null,
    cells: [...e.querySelectorAll('td')].map(td => td.textContent.replace(/\s+/g, ' ').trim()), deltas: [...e.querySelectorAll('[data-d]')].map(d => [d.dataset.d, d.textContent.trim()]) })));
  const head = rows.find(x => /rv-head/.test(x.cls)), real = rows.find(x => x.happened), ref = rows.find(x => x.ref), mine = rows.find(x => x.vi === String(alt.vi));
  check('the table: "From Turn 3, your turn", then What happened, the "As played" forecast and the alternative', head && /From Turn 3, your turn/.test(head.cells[0]) && real && ref && mine && rows.indexOf(real) < rows.indexOf(ref) && rows.indexOf(ref) < rows.indexOf(mine) && mine.refKey === ref.ref, JSON.stringify(rows.map(x => [x.cls, x.cells[0]])));
  check(`What happened from Turn 3 on: lost by 10, you lost the Scout Squad (${U['Scout Squad (1)'].points} pts), they lost the Flash Gitz (${U['Flash Gitz'].points})`, real.margin === -10 && real.lostMe === U['Scout Squad (1)'].points && real.lostThem === U['Flash Gitz'].points && real.cells[1] === 'lost', JSON.stringify(real));
  const res = await page.evaluate(([vi, key]) => { const c = window.__calc.mission().compare; const pick = (k) => { const x = c.find(y => y.key === k)?.result; return x ? { pWinB: x.pWinB, pWinA: x.pWinA, margin: x.margin.mean, A: x.A.lost.points.mean, B: x.B.lost.points.mean, beforeA: x.A.lost.before.points, beforeB: x.B.lost.before.points, trials: x.trials } : null; }; return { alt: pick(`plan${vi}`), ref: pick(`ref:${key}`) }; }, [alt.vi, ref.ref]);
  const sameAs = (row, x) => x && Math.abs(row.win - x.pWinA) < 1e-3 && Math.abs(row.margin - x.margin) < 0.01 && Math.abs(row.lostMe - x.A) < 0.05 && Math.abs(row.lostThem - x.B) < 0.05;
  check('the "As played" forecast and the alternative are the forecast results (I am A), each over 1,500 games', sameAs(ref, res.ref) && sameAs(mine, res.alt) && res.ref.trials === 1500 && res.alt.trials === 1500, JSON.stringify({ ref, mine, res }));
  check('… both count the units lost before Turn 3 as gone before the start (not in the points lost from there)', res.ref.beforeA === U['Grey Hunters'].points && res.alt.beforeA === U['Grey Hunters'].points && res.ref.beforeB === U.Beastboss.points && res.alt.beforeB === U.Beastboss.points, JSON.stringify(res));
  const dWin = Math.round(mine.win * 100) - Math.round(ref.win * 100);
  const num = (sv) => Number(String(sv).replace('−', '-').replace('±', '').replace('+', '').replace(/,/g, ''));
  const dv = Object.fromEntries(mine.deltas.map(([k, v]) => [k, num(v)]));
  check('… the alternative shows its difference from "As played" (win %, VP margin, both sides\' losses); "As played" has none', mine.deltas.length === 4 && ref.deltas.length === 0 && Math.abs(dv.win - dWin) <= 1 && Math.abs(dv.margin - (mine.margin - ref.margin)) <= 1 && Math.abs(dv.lostMe - (mine.lostMe - ref.lostMe)) <= 1 && Math.abs(dv.lostThem - (mine.lostThem - ref.lostThem)) <= 1, JSON.stringify({ deltas: mine.deltas, mine, ref }));
  check('the branch map: "As played" shows the final score, the alternative its win chance', /35–45/.test(await txt('#board-treemap svg')) && new RegExp(`${Math.round(mine.win * 100)}%`).test(await txt('#board-treemap svg')));
  check('the alternative\'s plan goes on: ＋ Next turn is offered on it', (await page.locator('button[data-action="board-step-add"]').count()) === 1);

  // the screenshot: the review card, the branch map with "As played" and the alternative, and the table
  // (the page's sticky header would cover the top of a card taller than the screen: hidden for this picture only)
  await page.evaluate(() => { document.querySelector('header.top').style.visibility = 'hidden'; document.getElementById('board-review').scrollIntoView({ block: 'start' }); });
  await page.waitForTimeout(300);
  const shot = join(SHOTS, 'calc_226_review_game.png');
  await page.locator('#board-treemap-host').screenshot({ path: shot });
  await page.evaluate(() => { document.querySelector('header.top').style.visibility = ''; });
  console.log(`  screenshot: ${shot}`);

  // ---- ⚖ Luck vs decisions (1.227.0): on demand, ~15 forecasts of the game as played
  check('⚖ Luck vs decisions is on the review card, off until tapped', (await page.locator('#board-review-luck-btn').count()) === 1 && (await page.locator('#board-luck').count()) === 0);
  await intoView(page.locator('#board-review-luck-btn'));
  await page.tap('#board-review-luck-btn');
  await page.waitForSelector('#board-luck');
  await page.waitForFunction(() => !window.__calc.mission().busy && document.querySelector('#board-luck[data-state="done"]'), null, { timeout: 300000 });
  const LK = await page.evaluate(() => {
    const b = window.__calc.board().review, m = window.__calc.mission();
    const pick = (k) => { const x = (m.compare ?? []).find(c => c.key === k)?.result; return x ? { win: x.pWinA, margin: x.margin.mean, byA: x.A.lost.byTurn, byB: x.B.lost.byTurn, trials: x.trials } : null; };
    const L = b.luck(), keys = [...new Set([L.specs.D, ...L.specs.B, ...L.specs.A.filter(Boolean)])];
    const el = document.getElementById('board-luck'), d = el.dataset;
    const n = (v) => (v === '' || v == null ? null : Number(v));
    return {
      specs: L.specs, keys, res: Object.fromEntries(keys.map(k => [k, pick(k)])), luckKeys: (m.compare ?? []).filter(c => String(c.key).startsWith('luck:')).map(c => c.key),
      params: m.luckParams(), verdict: L.verdict, decisions: L.decisions,
      card: { start: n(d.start), end: n(d.end), startM: n(d.startMargin), endM: n(d.endMargin), luck: n(d.luckTotal), mine: n(d.luckMine), theirs: n(d.luckTheirs), moves: n(d.moves), luckM: n(d.luckTotalMargin), movesM: n(d.movesMargin) },
      rows: [...el.querySelectorAll('#board-luck-turns tr[data-n]')].map(e => ({ n: Number(e.dataset.n), mover: e.dataset.mover, mine: e.dataset.mine === '1', kb: e.dataset.keyBefore, ka: e.dataset.keyAfter, actual: e.dataset.actual === '1',
        before: n(e.dataset.before), after: n(e.dataset.after), bm: n(e.dataset.beforeMargin), am: n(e.dataset.afterMargin), luck: n(e.dataset.luck), expMe: n(e.dataset.expMe), actMe: n(e.dataset.actMe), expThem: n(e.dataset.expThem), actThem: n(e.dataset.actThem),
        cells: [...e.querySelectorAll('td')].map(td => td.textContent.replace(/\s+/g, ' ').trim()) })),
      moves: [...el.querySelectorAll('#board-luck-turns tr.lk-moves')].map(e => ({ round: Number(e.dataset.round), moves: n(e.dataset.moves), text: e.textContent.replace(/\s+/g, ' ').trim() })),
      totals: Object.fromEntries([...el.querySelectorAll('#board-luck-totals tbody tr')].map(e => [e.id, { win: n(e.dataset.win), cells: [...e.querySelectorAll('td')].map(td => td.textContent.replace(/\s+/g, ' ').trim()) }])),
      dec: (() => { const e = document.getElementById('board-luck-decision'); return { round: n(e.dataset.round), label: e.dataset.label, gain: n(e.dataset.gain), gainM: n(e.dataset.gainMargin), cost: n(e.dataset.cost), vi: n(e.dataset.vi), text: e.textContent.replace(/\s+/g, ' ').trim() }; })(),
      line: document.getElementById('board-luck-verdict')?.textContent.trim(), headline: document.getElementById('board-luck-headline')?.textContent.trim(),
    };
  });
  check('⚖: 15 forecasts of "As played" (the deployment, before each of the 10 player turns, after each second-half turn but the last), 1,500 games each', LK.luckKeys.length === 15 && LK.keys.length === 15 && LK.keys.every(k => LK.res[k]?.trials === 1500), JSON.stringify({ keys: LK.luckKeys, specs: LK.specs }));
  const prm = Object.fromEntries(LK.params.map(x => [x.key, x.P]));
  const pD = prm[LK.specs.D], pB5 = prm[LK.specs.B[5]], pA5 = prm[LK.specs.A[5]];
  check('… each from the real game at that moment: the deployment (round 1, first turn, the Deploy step only); before my turn of round 3 (the same start as the Turn 3 alternative\'s "As played" forecast); after it (round 4, its first turn, the positions to Turn 3 only)',
    pD?.startRound === 1 && pD.startTurn === 0 && pD.stepsPlanned === 1 && pD.start.A.primary === 0 && pB5 && JSON.stringify(pB5) === JSON.stringify(r0) && pA5?.startRound === 4 && pA5.startTurn === 0 && pA5.stepsPlanned === 4 && pA5.start.A.primary === 10 && pA5.start.B.primary === 15 && JSON.stringify(pA5.start.B.destroyed) === '["Beastboss","Flash Gitz"]',
    JSON.stringify({ pD, pB5, r0, pA5 }));
  check('… "before my turn of round 3" is the very forecast the Turn 3 alternative is compared with (same inputs, same numbers)', Math.abs(LK.res[LK.specs.B[5]].win - res.ref.pWinA) < 1e-12 && Math.abs(LK.res[LK.specs.B[5]].margin - res.ref.margin) < 1e-9, JSON.stringify({ b5: LK.res[LK.specs.B[5]], ref: res.ref }));
  check('the turns table: one row per player turn played (10), the Orks first, a "moves" row before the first turn of each battle round', LK.rows.length === 10 && LK.rows.map(r => r.mover).join('') === 'BABABABABA' && LK.rows.filter(r => r.mine).length === 5 && LK.moves.length === 5 && LK.moves.map(x => x.round).join() === '1,2,3,4,5', JSON.stringify(LK.rows.map(r => [r.n, r.mover])));
  const near = (a, b, eps = 6e-5) => a != null && b != null && Math.abs(a - b) <= eps;
  const rowOk = LK.rows.map(r => {
    const B = LK.res[r.kb], A = r.ka ? LK.res[r.ka] : null;
    return near(r.before, B?.win) && near(r.bm, B?.margin, 0.006) && (r.actual ? r.n === 9 && r.after === 0 && r.am === -10 : near(r.after, A?.win) && near(r.am, A?.margin, 0.006)) && near(r.luck, r.after - r.before, 2e-4);
  });
  check('… every before → after is the forecast result (my win chance, A; my VP margin), the last turn ends at the real result (a loss by 10)', rowOk.every(Boolean), JSON.stringify(LK.rows.map((r, i) => [r.n, rowOk[i], r.before, r.after, r.kb, r.ka, LK.res[r.kb]?.win, r.ka ? LK.res[r.ka]?.win : 'actual'])));
  check('… a first-half turn\'s "after" is the next turn\'s "before" (one forecast)', [0, 2, 4, 6, 8].every(n => LK.rows[n].ka === LK.rows[n + 1].kb && LK.rows[n].after === LK.rows[n + 1].before));
  const c = LK.card, sumLuck = LK.rows.reduce((a, r) => a + r.luck, 0), sumMoves = LK.moves.reduce((a, x) => a + x.moves, 0);
  check(`start + all the dice + all the moves = the end: ${c.start} + ${sumLuck.toFixed(4)} + ${sumMoves.toFixed(4)} = ${c.end}`, near(c.start + sumLuck + sumMoves, c.end, 2e-3) && near(c.start + c.luck + c.moves, c.end, 2e-4) && near(c.mine + c.theirs, c.luck, 2e-4) && near(c.startM + c.luckM + c.movesM, c.endM, 0.02) && c.end === 0 && c.endM === -10 && near(c.start, LK.res[LK.specs.D].win), JSON.stringify(c));
  const pctOf = (cell) => Number(String(cell).replace('−', '-').replace('%', '').replace('+', ''));
  const T = LK.totals, shown = ['board-luck-start', 'board-luck-dice-mine', 'board-luck-dice-theirs', 'board-luck-moves'].map(id => pctOf(T[id].cells[1]));
  check('… and in the totals table as shown (rounded): start + dice (yours, theirs) + moves = the result (lost: 0%), within rounding', T['board-luck-end'].cells[1] === 'lost' && Math.abs(shown.reduce((a, v) => a + v, 0)) <= 2 && shown[0] === Math.round(c.start * 100), JSON.stringify(T));
  const mineRow = rows.find(x => x.vi === String(alt.vi)), refRow = rows.find(x => x.ref);
  const tableDelta = num(mineRow.deltas.find(([k]) => k === 'win')[1]);
  const decShown = (() => { const m2 = /Turn 3: “Instead \(Turn 3\)” ([+−]?\d+)%/.exec(LK.dec.text); return m2 ? num(m2[1]) : null; })();
  check('the decisions line names the Turn 3 alternative, with the same gain as the comparison table\'s difference', LK.dec.round === 3 && LK.dec.label === 'Instead (Turn 3)' && LK.dec.vi === alt.vi && near(LK.dec.gain, mineRow.win - refRow.win, 2e-4) && near(LK.dec.gainM, mineRow.margin - refRow.margin, 0.02) && decShown === tableDelta && near(LK.dec.cost, Math.max(0, mineRow.win - refRow.win), 2e-4), JSON.stringify({ dec: LK.dec, tableDelta, mine: mineRow.win, ref: refRow.win }));
  check(`the verdict line: "${LK.line}" — headline "${LK.headline}"`, /^Dice: [−+]?\d+% \(your turns [−+]?\d+, theirs [−+]?\d+\) · moves vs standing still: [−+]?\d+% · decisions you tested: [−+]?\d+% \(Turn 3: “Instead \(Turn 3\)” [−+]?\d+%/.test(LK.line ?? '') && !!LK.headline && ['close', 'dice', 'decisions', 'both'].includes(LK.verdict.kind));
  // the losses: the record (a unit of X lost in battle round r: in the other player's turn of r; the Orks first) and byTurn
  const pts = (n) => U[n].points;
  const actMe = [0, 0, pts('Grey Hunters'), 0, 0, 0, pts('Scout Squad (1)'), 0, 0, 0], actThem = [0, 0, 0, pts('Beastboss'), 0, pts('Flash Gitz'), 0, 0, 0, 0];
  check('the real losses by turn are the record: the Grey Hunters in their turn of round 2, the Beastboss in mine, the Flash Gitz in my turn of round 3, the Scout Squad in their turn of round 4', JSON.stringify(LK.rows.map(r => r.actMe)) === JSON.stringify(actMe) && JSON.stringify(LK.rows.map(r => r.actThem)) === JSON.stringify(actThem), JSON.stringify(LK.rows.map(r => [r.actMe, r.actThem])));
  check('… the expected losses of each turn are the "before" forecast\'s byTurn for that turn (A mine, B theirs)', LK.rows.every(r => near(r.expMe, LK.res[r.kb].byA[r.n], 0.006) && near(r.expThem, LK.res[r.kb].byB[r.n], 0.006)) && LK.rows.some(r => r.expMe > 0) && LK.rows.some(r => r.expThem > 0), JSON.stringify(LK.rows.map(r => [r.expMe, r.expThem])));
  // the picture: the luck-vs-decisions section of the review card
  await page.evaluate(() => { document.querySelector('header.top').style.visibility = 'hidden'; document.getElementById('board-luck').scrollIntoView({ block: 'start' }); });
  await page.waitForTimeout(300);
  const luckShot = join(SHOTS, 'calc_227_luck_vs_decisions.png');
  await page.locator('#board-luck').screenshot({ path: luckShot });
  await page.evaluate(() => { document.querySelector('header.top').style.visibility = ''; });
  console.log(`  screenshot: ${luckShot}`);
  // the alternative changes: its old forecast is not shown as current; worked out again, the luck forecasts are reused
  await page.tap('button[data-action="board-step"][data-i="3"]');
  await set(tkOf('Thunderwolf Cavalry (1)'), 38, 40);
  await page.waitForSelector('#board-luck-dec-missing');
  const stale = await page.evaluate(() => { const e = document.getElementById('board-luck-decision'); return { gain: e.dataset.gain ?? null, tested: e.dataset.tested, state: document.getElementById('board-luck').dataset.state, text: e.textContent.replace(/\s+/g, ' ').trim() }; });
  check('the alternative moved: the decisions line says it is not worked out (no old gain shown), the dice and moves stay (they do not depend on it)', stale.gain == null && stale.tested === '1' && stale.state === 'done' && /1 alternative not worked out/.test(stale.text), JSON.stringify(stale));
  // (a run may already have started on its own: then there is no button, and it is waited for)
  if (await page.locator('#board-luck-run').count()) { await intoView(page.locator('#board-luck-run')); await page.tap('#board-luck-run'); }
  await page.waitForFunction(() => !window.__calc.mission().busy && document.querySelector('#board-luck-decision[data-gain]'), null, { timeout: 240000 });
  check('… ⚡ Work out: the alternative again, the 15 luck forecasts reused (not worked out again)', logs.some(l => /luck vs decisions: 0 forecast\(s\) to work out, 15 reused/.test(l)), logs.filter(l => /luck/.test(l)).join(' | '));

  // ---- the 📒 prediction record card (Play, the live table): Review this game reopens the same review
  await page.tap('button[data-action="view"][data-value="play"]');
  await page.waitForSelector('#board-live-bar');
  await tracker(false);
  await page.waitForSelector('#board-log');
  if ((await page.getAttribute('#board-log', 'data-open')) === '0') { await intoView(page.locator('[data-action="board-log-toggle"]')); await page.tap('[data-action="board-log-toggle"]'); }
  await page.waitForSelector('#board-log-review');
  await intoView(page.locator('#board-log-review'));
  await page.tap('#board-log-review');
  await page.waitForSelector('#board-review');
  const again = await page.evaluate(() => { const b = window.__calc.board(); return { view: window.__calc.state.view, name: b.review?.name, root: b.review?.path?.root, paths: b.review?.paths.filter(p => p.review).length }; });
  check('📒 Review this game: the same "As played" again (with its alternative), not a second copy', again.view === 'board' && again.name === 'As played' && again.root && again.paths === 2 && logs.some(l => /brought up to date/.test(l)), JSON.stringify({ again, logs }));
  // the Forecast step's "Your plans compared" lists the plans, not the review's forecasts (they are on the Board)
  await page.tap('button[data-action="view"][data-value="forecast"]');
  await page.waitForFunction(() => !window.__calc.mission().busy && document.querySelector('#fc-compare') && (window.__calc.mission().compare ?? []).some(c => String(c.key).startsWith('ref:')), null, { timeout: 240000 });
  const fc = await page.evaluate((vi) => ({ rows: [...document.querySelectorAll('#fc-compare tbody tr[data-plan]')].map(e => e.dataset.plan), keys: window.__calc.mission().compare.map(c => c.key), vi }), alt.vi);
  check('Forecast › Your plans compared: the plans only, not the review\'s alternative or its "As played" forecast', fc.rows.includes('grid') && !fc.rows.some(k => k.startsWith('ref:') || k === `plan${fc.vi}`) && fc.keys.some(k => k.startsWith('ref:')) && fc.keys.includes(`plan${fc.vi}`), JSON.stringify(fc));
  // ---- a New game, then 📼 Review of the saved game: loaded back (both lists, the board, the tracker), its review reopened
  await page.tap('#tab-game');
  await page.tap('#game-new-btn');
  await page.waitForFunction(() => !window.__calc.state.armies.A && !window.__calc.state.armies.B);
  await page.tap('#tab-game');                                                       // (New game opens Armies)
  await page.locator('button[data-action="game-review"]').first().tap();
  await page.waitForSelector('#board-review');
  const back = await page.evaluate(() => { const b = window.__calc.board(), s = window.__calc.state; return { view: s.view, armies: [s.armies.A?.faction, s.armies.B?.faction], saved: !!s.mission.savedId, over: !!s.mission.game.over, name: b.review?.name, paths: b.review?.paths.filter(p => p.review).map(p => p.name), turns: b.review?.meta.turns.length }; });
  check('after a New game: 📼 Review loads the saved game back (both lists, the finished game on the tracker) and reopens its review, the alternative with it',
    back.view === 'board' && back.armies.join() === 'Space Wolves,Orks' && back.saved && back.over && back.name === 'As played' && back.paths?.length === 2 && back.paths.some(n => /Instead \(Turn 3\)/.test(n)) && back.turns === 10, JSON.stringify(back));
  console.log(`  review log: ${logs.slice(0, 2).join(' | ')}`);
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
