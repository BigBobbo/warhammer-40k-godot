// End-to-end: the what-if opened from the calc's live table (Play › Table › "🔀 What if…", whatif.mjs over
// @w40k/whatif calc-embed). Orks v Custodes, both armies set up with "Place the rest", the game started; the
// what-if opens on the table as it stands (the start of this turn), and three options are compared: the AI
// baseline, "Straight to movement" (the Command phase ended at once) and a 4" board move, N play-outs each,
// the AI playing both seats in Web Workers. Checks: the start (round, side), the default horizon (Round N,
// fastest), every play-out valid, a comparison verdict per option; "Play this branch" on the board move opens the
// game app (new tab) at that exact state (hot-seat; the Room's state hash = the branch's with both seats HUMAN, no
// action taken); no page errors; closing it returns to the table. Screenshots: calc_whatif_1_open.png,
// calc_whatif_2_compare.png, calc_whatif_3_game_start.png, calc_whatif_4_game_playing.png.
//
// Run: cd web && npm run test:e2e:calc:whatif   [--n 40]  (screenshots to $CALC_SHOTS, default web/test-results/screenshots)
import { mkdtempSync, readFileSync } from 'fs';
import { tmpdir } from 'os';
import { join, dirname, delimiter } from 'path';
import { fileURLToPath } from 'url';
import { createRequire } from 'module';
import { startRelay, launchOptions, shotDir, WEB_SHOT_DIR } from '../../../tools/e2e/harness.mjs';
import { boardAction, boardDrag } from '@w40k/whatif/testing/board-drive';

const require = createRequire(import.meta.url);
let pw;
try { pw = await import('playwright'); } catch { pw = require('playwright'); }
const { chromium } = pw;

const here = dirname(fileURLToPath(import.meta.url));
const dbDir = mkdtempSync(join(tmpdir(), 'w40k-calc-whatif-'));
const SHOTS = shotDir('CALC_SHOTS', { fallback: WEB_SHOT_DIR });
const ORKS = readFileSync(join(here, '..', 'fixtures', 'gw-orks-1000.txt'), 'utf8');
const CUST = readFileSync(join(here, '..', 'fixtures', 'nr-custodes-1995.txt'), 'utf8');
const argN = process.argv.indexOf('--n');
const N = argN > 0 ? Number(process.argv[argN + 1]) : 40;
const WORKERS = 4;

// As apps/game/e2e/end-phase.ts pressEndPhase (an app may not import another app's files, tools/check-boundaries.mjs
// rule 4): press ui-kit's phase bar End, then the End-Phase gate's primary option when one asks ("Go Back" when off).
const END_PHASE_GATES = ['PhaseEndConfirm', 'BattleShockConfirmationDialog', 'ChargeConfirmFirstDialog', 'DeploymentSummaryDialog', 'EndFightConfirmationDialog', 'ShootingPhaseSummaryDialog'];
async function pressEndPhase(page) {
  const end = page.locator('.uk-phase-bar .uk-end:not([disabled])').first();
  if (!(await end.count())) return '';
  const label = String((await end.textContent()) ?? '').trim() || 'End phase';
  await end.click({ timeout: 3000 }).catch(() => undefined);
  const gate = page.locator(END_PHASE_GATES.map(d => `.uk-hud-prompt [data-uk-dialog="${d}"]`).join(', ')).first();
  await gate.waitFor({ state: 'visible', timeout: 1500 }).catch(() => undefined);
  if (!(await gate.count())) return label;
  const yes = gate.locator('.uk-primary[data-uk-action]:not([disabled])').first();
  if (await yes.count()) { await yes.click({ timeout: 3000 }).catch(() => undefined); return label; }
  await gate.locator('.uk-prompt-foot [data-uk-action]').first().click({ timeout: 3000 }).catch(() => undefined);
  return '';
}

let failures = 0;
function check(label, cond, detail = '') {
  if (cond) console.log(`  ok   ${label}`);
  else { failures++; console.error(`  FAIL ${label}${detail ? ' — ' + detail : ''}`); }
}

// The branch opens the game app, whose window.__game exists only in dev or with VITE_W40K_TEST_HOOK=1 (AI4 be38c4e7b):
// a test build of apps/game is served in front of web/dist (the relay's STATIC_DIRS, first root wins), so the
// release dist itself stays free of the test hook (check-dist).
const WEB = join(here, '..', '..', '..');
const GAME_ROOT = join(WEB, '.build', 'calc-whatif-static');
process.env.VITE_W40K_TEST_HOOK = '1';
if (process.env.SKIP_BUILD !== '1') {
  const { build } = await import('vite');
  await build({ configFile: join(WEB, 'apps', 'game', 'vite.config.mjs'), logLevel: 'warn', build: { outDir: join(GAME_ROOT, 'game'), emptyOutDir: true } });
}
const server = await startRelay({ dbPath: join(dbDir, 'e2e.db'), env: { STATIC_DIRS: [GAME_ROOT, join(WEB, 'dist')].join(delimiter) } });
const BASE = server.base;

try {
  const browser = await chromium.launch(launchOptions());
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 1300 }, deviceScaleFactor: 2 });
  const page = await ctx.newPage();
  const errs = [], logs = [];
  page.on('console', m => { if (m.type() === 'error') errs.push(m.text()); if (/\[(calc|board|whatif)\] (what-if|mounted|warm)/.test(m.text())) logs.push(m.text()); });
  page.on('pageerror', e => errs.push(String(e)));
  // the what-if is a fixed sheet over the calc: a viewport screenshot shows what the player sees
  const shot = (n) => page.screenshot({ path: join(SHOTS, n) });

  await page.goto(`${BASE}/calc/`);
  await page.waitForSelector('textarea[data-side="A"]', { timeout: 30000 });
  for (const [side, text] of [['A', ORKS], ['B', CUST]]) {
    await page.click('button[data-action="view"][data-value="armies"]');
    await page.fill(`textarea[data-side="${side}"]`, text);
    await page.click(`button[data-action="parse"][data-side="${side}"]`);
  }
  await page.click('#tab-board');
  await page.waitForSelector('#board-svg');
  for (const X of ['A', 'B']) if (await page.locator(`#board-place-all-${X}`).count()) await page.click(`#board-place-all-${X}`);
  await page.click('#board-live');
  await page.waitForSelector('#board-live-bar');
  await page.waitForSelector('#board-whatif-open', { timeout: 30000 });
  check('Play › Table offers "What if…" on the live table', await page.isVisible('#board-whatif-open'));

  // --- open it: the live table as the start, the default horizon
  await page.click('#board-whatif-open');
  await page.waitForSelector('#calc-whatif #whatif-options', { timeout: 120000 });
  const start = (await page.textContent('#calc-whatif-start')) ?? '';
  check('the what-if opens over the calc on the live table', /Calc live table · .* vs .* · round 1, .* to move/.test(start), start);
  const where = (await page.textContent('#calc-whatif #whatif-source-where').catch(() => '')) || (await page.textContent('#calc-whatif .wi-src').catch(() => '')) || '';
  console.log(`  start: ${start} | ${where.trim().slice(0, 120)}`);
  const problems = await page.locator('#calc-whatif-problems').count() ? await page.textContent('#calc-whatif-problems') : '';
  const warnings = await page.locator('#calc-whatif-warnings').count() ? await page.textContent('#calc-whatif-warnings') : '';
  console.log(`  problems: ${problems || 'none'} | adapter warnings: ${warnings || 'none'}`);
  const horizon = await page.evaluate(() => document.querySelector('#whatif-horizon').selectedOptions[0].textContent);
  check('default horizon: the end of the start\'s round', horizon === 'Round 1 (fastest)', horizon);
  await shot('calc_whatif_1_open.png');

  // --- three options: the AI baseline, straight to movement, a 4" board move
  // The option builder is the @w40k/board BoardUI board (C1 x SIM: the mini board and its END_/DECLINE_ chips are
  // gone): the phase ends from the board panel's buttons, a move is a drag on the board (whatif/scripts/board-drive.ts).
  const decline = '#whatif-board-panel button[data-ui="decline-window"]';
  const panelActions = () => page.$$eval('#whatif-board-panel button[data-action-type], #whatif-board-panel button[data-ui="decline-window"]', els => els.map(b => b.dataset.actionType ?? b.dataset.ui ?? ''));
  async function endPhase() {
    await page.waitForSelector('#whatif-board svg', { timeout: 60000 });
    for (let i = 0; i < 4; i++) {
      if (await boardAction(page, 'END_COMMAND')) return;
      if ((await page.locator(decline).count()) === 0) break;
      await page.locator(decline).first().click();
    }
    throw new Error(`no End Command on the board panel among ${JSON.stringify(await panelActions())}`);
  }
  // the unit dragged once the engine accepted and confirmed its move ('' when none could)
  const boardMove = () => boardDrag(page, 4);
  await page.click('#whatif-add');
  await endPhase();
  await page.fill('#whatif-label', 'Straight to movement');
  await page.click('#whatif-save-option');
  await page.click('#whatif-add');
  await endPhase();
  const note = await boardMove();
  check('a 4" board drag the engine accepts for the third option (BoardUI)', note !== '', note);
  await page.fill('#whatif-label', 'Push one unit 4"');
  await page.click('#whatif-save-option');
  check('3 options: the AI baseline and two of mine', (await page.locator('#whatif-options .wi-opt').count()) === 3);
  const acts = await page.$$eval('#whatif-options .wi-acts', els => els.map(e => e.textContent.trim()));
  // The builder board (C1) plays every seat as a human, so the stratagem windows the move opens are answered on the
  // board and recorded in the option (the engine's legal list gives those answers no description); the board's own
  // steps are named from the legal list ("End Command Phase", "Move <unit>"), the move's steps as one line.
  const MOVE_LINE = 'End Command Phase → (Move [^→]+ → )?(DECLINE_WINDOW_STRATAGEM window_id=\\w+ → )*[^→]+: normal move \\d+\\.\\d"( → DECLINE_WINDOW_STRATAGEM window_id=\\w+)*';
  check('the options read as the game log would (descriptions; a move is one line "<unit>: normal move N\"")', acts[1] === 'End Command Phase' && new RegExp(`^${MOVE_LINE}$`).test(acts[2]) && !acts.some(t => /STAGE_MODEL_MOVE|CONFIRM_UNIT_MOVE|actor_unit_id|END_COMMAND/.test(t)), JSON.stringify(acts));

  // --- run N play-outs each
  await page.fill('#whatif-n', String(N));
  await page.press('#whatif-n', 'Tab');
  await page.click('#whatif-run');
  await page.waitForSelector('#whatif-progress', { timeout: 30000 });
  await page.waitForSelector('#whatif-time', { timeout: 20 * 60 * 1000 });
  const ms = Number(await page.getAttribute('#whatif-time', 'data-ms'));
  const rows = await page.$$eval('#whatif-stats tbody tr', trs => trs.map(r => ({ id: r.dataset.option, valid: Number(r.dataset.valid), win: r.dataset.win, margin: r.dataset.margin })));
  const stops = await page.$$eval('#whatif-errors li', lis => lis.map(li => li.textContent));
  const paired = await page.$$eval('#whatif-stats tbody td.wi-pv', tds => tds.map(td => ({ kind: td.dataset.paired, text: td.dataset.text })));
  check(`3 options x ${N} AI play-outs from the live table, every play-out valid (${(ms / 1000).toFixed(1)} s, ${WORKERS}-worker default pool)`, rows.length === 3 && rows.every(r => r.valid === N), JSON.stringify(rows) + ' ' + JSON.stringify(stops));
  check('a verdict against the baseline for each option', paired.length === 3 && paired[0].kind === 'baseline' && paired.slice(1).every(p => /^(better|worse|mixed|within the dice)/.test(p.text ?? '')), JSON.stringify(paired));
  const verdict = (await page.locator('#whatif-verdict').count()) ? (await page.textContent('#whatif-verdict')).trim() : '';
  console.log(`  verdict: ${verdict.slice(0, 200)}`);
  // the options and the comparison in view (the sheet scrolls, its bar stays on top)
  await page.evaluate(() => { const el = document.getElementById('calc-whatif'), o = document.querySelector('#calc-whatif #whatif-options'); el.scrollTop = Math.max(0, o.getBoundingClientRect().top + el.scrollTop - 70); });
  await shot('calc_whatif_2_compare.png');

  // --- Play this branch -> the game app opens at that exact state (core/handoff.ts; Y1's midGame start)
  await page.evaluate(() => {
    const set = Storage.prototype.setItem;
    window.__handoff = null;
    Storage.prototype.setItem = function (k, v) { if (String(k).startsWith('w40k_whatif_handoff_')) window.__handoff = v; return set.call(this, k, v); };
  });
  const branchId = rows[2].id;
  const [game] = await Promise.all([ctx.waitForEvent('page'), page.click(`[data-wi="play"][data-id="${branchId}"]`)]);
  const handed = JSON.parse(await page.evaluate(() => window.__handoff));
  const gerrs = [];
  game.on('pageerror', e => gerrs.push(String(e)));
  game.on('console', m => { if (m.type() === 'error') gerrs.push(m.text()); });
  await game.waitForSelector('#whatif-where', { timeout: 60000 });
  const { computeStateHash } = await import('@w40k/engine/state');
  // a root built from the calc table is a new game: it plays the rules fixes this build has (rulesProfileChange)
  const profileFixed = handed.state?.meta?.rules_profile?.fixed ?? [];
  check('the what-if root from the calc table carries the fixed rules profile (meta.rules_profile.fixed, SIM-1 among them)', Array.isArray(profileFixed) && profileFixed.length > 0 && profileFixed.includes('SIM-1'), JSON.stringify(handed.state?.meta?.rules_profile ?? null).slice(0, 160));
  check('the record the what-if handed over: v1, its stateHash is the state\'s hash', handed?.v === 1 && String(computeStateHash(handed.state)) === handed.stateHash, JSON.stringify({ v: handed?.v, hash: handed?.stateHash }));
  check('"Play this branch" opens the game app on the branch (the hash cleared, the record used up)', /\/game\/$/.test(new URL(game.url()).pathname) && !new URL(game.url()).hash && (await game.getAttribute('#whatif-where', 'data-hash')) === handed.stateHash && (await game.evaluate(() => Object.keys(localStorage).filter(k => k.startsWith('w40k_whatif_handoff_')).length)) === 0, `${game.url()} ${await game.textContent('#whatif-where')}`);
  console.log(`  game: ${(await game.textContent('#whatif-label')).trim()} | ${(await game.textContent('#whatif-where')).trim()}`);
  await game.setViewportSize({ width: 1280, height: 900 });
  await game.screenshot({ path: join(SHOTS, 'calc_whatif_3_game_start.png') });
  check('hot-seat (the default): no vs-AI note or side choice; versus the AI: both show', !(await game.isVisible('#whatif-vs-ai-note')) && !(await game.isVisible('#whatif-side')) && await (async () => { await game.selectOption('#whatif-mode', 'vs_ai'); const v = await game.isVisible('#whatif-vs-ai-note') && await game.isVisible('#whatif-side'); await game.selectOption('#whatif-mode', 'hotseat'); return v; })());
  await game.selectOption('#whatif-mode', 'hotseat');
  await game.click('#btn-whatif-start');
  await game.waitForFunction(() => !!window.__game?.play?.local?.room?.state, null, { timeout: 120000 });
  const room = await game.evaluate(() => { const r = window.__game.play.local.room; return { state: r.state, log: (r.log ?? []).length }; });
  // the game's seats: hot-seat = both HUMAN in meta.game_config (withSeats), everything else as handed over
  const expected = structuredClone(handed.state);
  expected.meta.game_config = { ...(expected.meta.game_config ?? {}), player1_type: 'HUMAN', player2_type: 'HUMAN' };
  const gameHash = String(computeStateHash(room.state)), expHash = String(computeStateHash(expected));
  check('"Play this branch" keeps the rules profile in the game (the room plays the branch\'s fixes)', JSON.stringify(room.state.meta.rules_profile ?? null) === JSON.stringify(handed.state.meta.rules_profile ?? null) && (room.state.meta.rules_profile?.fixed ?? []).includes('SIM-1'), JSON.stringify(room.state.meta.rules_profile ?? null).slice(0, 120));
  check(`the game starts at that exact state: Room hash ${gameHash} = the branch's (seats HUMAN) ${expHash}, no action taken (log ${room.log})`, gameHash === expHash && room.log === 0);
  const strip = { ...room.state.meta, game_config: undefined }, strip2 = { ...handed.state.meta, game_config: undefined };
  check('the same round, player and phase as the branch', JSON.stringify([strip.battle_round, strip.active_player, strip.phase]) === JSON.stringify([strip2.battle_round, strip2.active_player, strip2.phase]), JSON.stringify([strip.battle_round, strip.active_player, strip.phase]));
  await game.waitForTimeout(1500);
  await game.screenshot({ path: join(SHOTS, 'calc_whatif_4_game_playing.png') });
  await game.click('[data-uk-hud-tab="log"]');
  await game.waitForSelector('.uk-log-entry[data-uk-cat="note"]', { timeout: 10000 }).catch(() => null);
  const logNote = (await game.locator('.uk-log-entry[data-uk-cat="note"]').count()) ? (await game.textContent('.uk-log-entry[data-uk-cat="note"]')).trim() : '';
  check('the game log starts with where the game came from ("Started from what-if: <option> — <its steps>")', new RegExp(`^Note Started from what-if: Push one unit 4" · .* — ${MOVE_LINE}$`).test(logNote), logNote);
  await game.screenshot({ path: join(SHOTS, 'calc_whatif_5_game_log.png') });
  check('no page errors in the game', gerrs.length === 0, gerrs.join(' | '));
  await game.close();

  // --- the same branch versus the AI, you Player 1 (the default here: the side to move), the AI Player 2: the AI seat acts
  const [game2] = await Promise.all([ctx.waitForEvent('page'), page.click(`[data-wi="play"][data-id="${branchId}"]`)]);
  const g2errs = [];
  game2.on('pageerror', e => g2errs.push(String(e)));
  game2.on('console', m => { if (m.type() === 'error') g2errs.push(m.text()); });
  await game2.waitForSelector('#whatif-where', { timeout: 60000 });
  await game2.selectOption('#whatif-mode', 'vs_ai');
  const mover = Number((await game2.textContent('#whatif-where')).match(/Player (\d)/)?.[1]);
  check(`versus the AI: "You play" shows, default the side to move (Player ${mover}); the AI the other side`, await game2.isVisible('#whatif-vs-ai-note') && await game2.isVisible('#whatif-side') && Number(await game2.inputValue('#whatif-side')) === mover, `${await game2.inputValue('#whatif-side')} vs ${mover}`);
  await game2.selectOption('#whatif-side', '1');
  await game2.click('#btn-whatif-start');
  await game2.waitForFunction(() => !!window.__game?.play?.local?.room?.state, null, { timeout: 120000 });
  const types = await game2.evaluate(() => { const gc = window.__game.play.local.room.state.meta.game_config; return [gc.player1_type, gc.player2_type]; });
  check('the vs-AI game types the seats Player 1 HUMAN, Player 2 AI', types[0] === 'HUMAN' && types[1] === 'AI', JSON.stringify(types));
  // Player 1 (you) ends the Movement phase etc. until it is the AI's turn; the AI must then act (a log entry by player 2)
  let aiActed = false;
  for (let i = 0; i < 240 && !aiActed; i++) {
    aiActed = await game2.evaluate(() => (window.__game.play.local.room.log ?? []).some(r => r.by === 2));
    if (aiActed) break;
    // the game app's own e2e advance() (apps/game/e2e/custodes.ts): the phase ends from @w40k/ui-kit's phase bar End
    // and its End-Phase gate (apps/game/e2e/end-phase.ts pressEndPhase: the board under the game's HUD lists no END_*
    // button any more), then a room decision, a window to decline, a confirm
    if (await pressEndPhase(game2)) { await game2.waitForTimeout(250); continue; }
    for (const sel of ['.decision.room button[data-ui="room-decide"]', '#decline-window', 'button[data-action-type^="CONFIRM_"]:not([disabled])', 'button[data-action-type^="DECLINE_"]:not([disabled])',
      // a decision the HUD's prompt panel puts to you (ui-kit prompt.ts, e.g. A Tempting Target in the AI's Command phase:
      // you pick its objective, the AI waits for it): decline where offered, else the first answer
      '.uk-hud-prompt .uk-prompt:not(.uk-theirs) .uk-prompt-foot button[data-uk-action]:not([disabled])', '.uk-hud-prompt .uk-prompt:not(.uk-theirs) button[data-uk-action]:not([disabled])']) {
      const b = game2.locator(sel).first();
      if (await b.count()) { await b.click({ timeout: 3000 }).catch(() => {}); break; }
    }
    await game2.waitForTimeout(250);
  }
  const roomLog = await game2.evaluate(() => (window.__game.play.local.room.log ?? []).map(r => `P${r.by} ${r.action?.type}`));
  check('the AI seat (Player 2) acts in the handed-over game', aiActed, JSON.stringify(roomLog.slice(-12)));
  console.log(`  vs AI: ${roomLog.length} actions, last ${JSON.stringify(roomLog.slice(-6))}`);
  await game2.screenshot({ path: join(SHOTS, 'calc_whatif_6_vs_ai.png') });
  check('no page errors in the vs-AI game', g2errs.length === 0, g2errs.join(' | '));
  await game2.close();

  // --- the same branch with you as Player 2: the AI is Player 1, so when Player 1 is to move it acts first, untouched
  const [game3] = await Promise.all([ctx.waitForEvent('page'), page.click(`[data-wi="play"][data-id="${branchId}"]`)]);
  const g3errs = [];
  game3.on('pageerror', e => g3errs.push(String(e)));
  game3.on('console', m => { if (m.type() === 'error') g3errs.push(m.text()); });
  await game3.waitForSelector('#whatif-where', { timeout: 60000 });
  await game3.selectOption('#whatif-mode', 'vs_ai');
  await game3.selectOption('#whatif-side', '2');
  await game3.click('#btn-whatif-start');
  await game3.waitForFunction(() => !!window.__game?.play?.local?.room?.state, null, { timeout: 120000 });
  const types3 = await game3.evaluate(() => { const gc = window.__game.play.local.room.state.meta.game_config; return [gc.player1_type, gc.player2_type]; });
  check('you as Player 2: the game types the seats Player 1 AI, Player 2 HUMAN', types3[0] === 'AI' && types3[1] === 'HUMAN', JSON.stringify(types3));
  // no clicks at all: Player 1 (the AI) is to move on this branch, so it must act by itself
  await game3.waitForFunction(() => (window.__game.play.local.room.log ?? []).length > 0, null, { timeout: 120000 }).catch(() => {});
  await game3.waitForTimeout(3000);
  const log3 = await game3.evaluate(() => (window.__game.play.local.room.log ?? []).map(r => ({ by: r.by, type: r.action?.type })));
  const firstHuman = log3.findIndex(r => r.by !== 1);
  check(`you as Player 2: the AI (Player 1, to move) acts first with no input from you (${log3.length} actions, all by P1 until it hands over)`, mover === 1 && log3.length > 0 && log3[0].by === 1 && (firstHuman === -1 || firstHuman > 0), JSON.stringify(log3.slice(0, 12)));
  console.log(`  you P2: ${log3.length} actions, first ${JSON.stringify(log3.slice(0, 6))}`);
  await game3.screenshot({ path: join(SHOTS, 'calc_whatif_7_vs_ai_you_p2.png') });
  check('no page errors in the you-as-Player-2 game', g3errs.length === 0, g3errs.join(' | '));
  await game3.close();

  // --- close: back to the table
  await page.click('#calc-whatif-close');
  check('closing the what-if returns to the live table', (await page.locator('#calc-whatif').count()) === 0 && await page.isVisible('#board-live-bar'));
  check('no page errors', errs.length === 0, errs.join(' | '));
  console.log(logs.join('\n'));
  await browser.close();
} catch (err) {
  failures++;
  console.error(err);
} finally {
  server.kill();
}
console.log(failures ? `\n${failures} check(s) FAILED` : `\nall checks passed; screenshots in ${SHOTS}`);
process.exit(failures ? 1 : 0);
