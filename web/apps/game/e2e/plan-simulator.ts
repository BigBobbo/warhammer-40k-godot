// The Battle Simulator in the game app (plan tools step 4: PlanSimulator.gd + PlanSimulatorUI.gd), end to end in
// Chromium on desktop and on an iPhone 13, against the production build:
//   1 main menu > Battle Simulator: two armies (Recon Stomps), a plan per seat (P1 None, P2 the shipped Grip), Hammer
//     and Anvil, take_and_hold_mirror_1, 2 games; Run -> the games play headless in @w40k/sim Web Workers, a row per
//     game (Game, Seed, Result, VP, Round, Plan hits P1/P2, Seconds), the summary headline (build_summary)
//   2 the plan hits: P1 0 (no plan), P2 > 0 (deployed from the Grip, seat-2 mirrored) in every game
//   3 Download results: the {summary, games} file
//   4 "Watch game 2": the seed re-run with recording on gives the frame-exact recording. (a) Without the viewer it is
//     downloaded (w40k-web-replay, mode plan_sim, plan_sim_seed1001.w40k-replay.json) and replayed in the test with
//     applyBatches to the row's VP and round; (b) with R1's viewer (App.watchReplay) it opens there, its last step the
//     file's step count and the sim's final hash; Esc back to the simulator
//   4b "Play again live": the same setup, seed and plans as a live AI-vs-AI watch game (AI4's startWatch); leaving it
//     returns to the simulator with its results
//   5 Cancel run keeps the games already played (one worker, 3 games, cancelled after the first)
//   6 phone (iPhone 13): the form and a 1-game run's row and summary
// Screenshots: web/test-results/game-plans/sim-*.png.
import { topbarClick, pinned } from '@w40k/ui-kit/testing';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { BrowserContext, ConsoleMessage, Page } from 'playwright';

/* eslint-disable @typescript-eslint/no-explicit-any */
const here = fileURLToPath(new URL('.', import.meta.url));
const app = resolve(here, '..');
const web = resolve(app, '../..');
const out = join(web, 'test-results', 'game-plans');
mkdirSync(out, { recursive: true });
const t0 = Date.now();
const say = (s: string): void => void process.stdout.write(`[${((Date.now() - t0) / 1000).toFixed(1)}s] ${s}\n`);
const results: Array<{ ok: boolean; what: string }> = [];
const check = (ok: boolean, what: string): void => {
  results.push({ ok, what });
  say(`${ok ? 'PASS' : 'FAIL'} ${what}`);
};
const GRIP = 'res://data/ai_plans/orks_free_grab_grip_hammer_anvil.json';
const GAME_TIMEOUT = Number(process.env.SIM_GAME_TIMEOUT_MS ?? 600000);

const { build, preview } = (await import('vite')) as unknown as { build(c: unknown): Promise<unknown>; preview(c: unknown): Promise<{ resolvedUrls: { local: string[] }; close(): Promise<void> }> };
const outDir = join(web, '.build', 'game-e2e-plans');
const configFile = join(app, 'vite.config.mjs');
process.env.VITE_W40K_TEST_HOOK = '1'; // window.__game is installed only in dev or with this flag (AI4 be38c4e7b)
if (process.env.SKIP_BUILD !== '1') await build({ configFile, logLevel: 'warn', build: { outDir, emptyOutDir: true } });
const srv = await preview({ configFile, logLevel: 'warn', build: { outDir }, preview: { port: 0, host: '127.0.0.1', strictPort: false } });
const base = srv.resolvedUrls.local[0].replace(/\/$/, '') + (srv.resolvedUrls.local[0].endsWith('/game/') ? '' : '/game');
say(`app ${base}/`);

const { chromium, devices } = await import('playwright');
const exe = process.env.PW_CHROMIUM ?? (existsSync('/opt/pw-browsers/chromium') ? '/opt/pw-browsers/chromium' : undefined);
const browser = await chromium.launch(exe ? { executablePath: exe } : {});
const errors: string[] = [];
const pages: Page[] = [];
async function newPage(name: string, ctxOpts: Parameters<typeof browser.newContext>[0]): Promise<{ ctx: BrowserContext; page: Page }> {
  const ctx = await pinned(browser.newContext({ acceptDownloads: true, ...ctxOpts }));
  const page = await ctx.newPage();
  pages.push(page);
  page.on('pageerror', (e: Error) => errors.push(`${name}: ${String(e)}`));
  page.on('console', (m: ConsoleMessage) => {
    if (m.type() === 'error' && !/WebSocket|favicon|ERR_INTERNET_DISCONNECTED|Failed to load resource/.test(m.text())) errors.push(`${name} console: ${m.text()}`);
  });
  return { ctx, page };
}
const ready = (page: Page): Promise<unknown> => page.waitForSelector('body[data-ready="1"]', { timeout: 60000 });
const appLines = (page: Page): Promise<string[]> => page.evaluate(() => ((window as any).__game?.lines ?? []) as string[]);
const rowsOf = (page: Page): Promise<string[][]> => page.locator('#sim-results tbody tr').evaluateAll((trs) => trs.map((tr) => [...tr.querySelectorAll('td')].map((td) => (td.textContent ?? '').trim())));

/** Menu > Battle Simulator with Recon Stomps both sides, P1 None, P2 the Grip, Hammer and Anvil, `games` games. */
async function setup(page: Page, games: number): Promise<void> {
  await page.click('#btn-simulator');
  await page.waitForSelector('#btn-sim-run', { timeout: 60000 });
  await page.selectOption('#sim-army1', 'recon_stomps');
  await page.selectOption('#sim-army2', 'recon_stomps');
  await page.selectOption('#sim-zone', 'hammer_anvil');
  const layouts = await page.locator('#sim-layout option').evaluateAll((os) => os.map((o) => (o as HTMLOptionElement).value));
  if (layouts.includes('take_and_hold_mirror_1')) await page.selectOption('#sim-layout', 'take_and_hold_mirror_1');
  await page.selectOption('#sim-plan1', 'none');
  await page.selectOption('#sim-plan2', GRIP);
  await page.fill('#sim-games', String(games));
  await page.locator('#sim-games').dispatchEvent('change');
}
async function waitDone(page: Page, timeout: number): Promise<boolean> {
  return page.waitForFunction(() => /^(Finished|Cancelled after|The run failed)/.test(document.querySelector('#sim-progress')?.textContent ?? ''), undefined, { timeout, polling: 1000 }).then(() => true, () => false);
}

try {
  // ── desktop ────────────────────────────────────────────────────────────
  const desk = await newPage('desktop', { viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 });
  const d = desk.page;
  await d.goto(`${base}/`);
  await ready(d);
  await setup(d, 2);
  const plan2Labels = await d.locator('#sim-plan2 option').allTextContents();
  check(plan2Labels[0] === 'None (no plan)' && plan2Labels.includes('Orks — Da Free-Grab Grip'), `plan pickers: ${plan2Labels.join(' | ')}`);
  check(/Seeds 1000–1001/.test(String(await d.locator('.sim-seeds').textContent())), 'seeds 1000–1001 (seed_base + i)');
  await d.screenshot({ path: join(out, 'sim-desktop-1-form.png') });
  const tRun = Date.now();
  await d.click('#btn-sim-run');
  check(/^Running 2 game\(s\)…/.test(String(await d.locator('#sim-progress').textContent())) && /Time left is unknown/.test(String(await d.locator('#sim-eta').textContent())), 'Run: "Running 2 game(s)…" and the time-left note');
  const done = await waitDone(d, GAME_TIMEOUT * 2);
  say(`  2 games in ${((Date.now() - tRun) / 1000).toFixed(0)}s`);
  const progress = String(await d.locator('#sim-progress').textContent());
  check(done && progress === 'Finished 2 game(s).', `the run finishes (${progress})`);
  const rows = await rowsOf(d);
  check(rows.length === 2 && rows[0][1] === '1000' && rows[1][1] === '1001', `a row per game: ${rows.map((r) => r.slice(0, 7).join(' · ')).join(' || ')}`);
  check(rows.every((r) => /^(Player [12]|Draw)$/.test(r[2]) && /^\d+ - \d+$/.test(r[3]) && Number(r[4]) >= 1), 'each row: a completed result, VP and the round');
  check(rows.every((r) => /^0 \/ [1-9]\d*$/.test(r[5])), `plan hits: P1 0 (no plan), P2 > 0 (${rows.map((r) => r[5]).join(', ')})`);
  const headline = String(await d.locator('#sim-summary b').textContent());
  check(/^P1 \d - \d P2 \(\d draw\(s\)\) over 2 completed game\(s\), mean margin [+-]\d+\.\d ± \d+\.\d$/.test(headline), `summary: ${headline}`);
  check(/P1: \(no plan\) +· +P2: Orks — Da Free-Grab Grip/.test(String(await d.locator('#sim-summary').textContent())), 'summary names the plans');
  check(/^Measured \d+s per game\.$/.test(String(await d.locator('#sim-eta').textContent())), `measured time: ${await d.locator('#sim-eta').textContent()}`);
  await d.screenshot({ path: join(out, 'sim-desktop-2-results.png') });
  const [dl] = await Promise.all([d.waitForEvent('download'), d.click('#btn-sim-export')]);
  const file = JSON.parse(readFileSync(await dl.path(), 'utf8'));
  check(file.summary?.games_run === 2 && file.games?.length === 2 && file.summary?.plan2 === 'Orks — Da Free-Grab Grip' && file.games[0].seed === 1000, `results file ${dl.suggestedFilename()}: games_run ${file.summary?.games_run}, ${file.summary?.headline}`);
  // Watch game 2: that game, recorded (the seed re-run with recording on), the same game as the row.
  // (a) The download path (a build without App.watchReplay: the simulator gets no openReplay): the file is a
  //     w40k-web-replay of mode plan_sim, replayed HERE with @w40k/net applyBatches (outside the page) to the row's VP
  //     and round.
  const row2 = rows[1];
  const hadViewer = await d.evaluate(() => { const o = (window as any).__game.app.simulator.o; const f = o.openReplay; (window as any).__simOpenReplay = f; delete o.openReplay; return typeof f === 'function'; });
  const [rdl] = await Promise.all([d.waitForEvent('download', { timeout: GAME_TIMEOUT }), d.click('button[data-watch="2"]')]);
  const recPath = await rdl.path();
  const rec = JSON.parse(readFileSync(recPath, 'utf8'));
  const { applyBatches } = await import('@w40k/net');
  const last = structuredClone(rec.initial);
  delete last.__seq;
  for (const e of rec.entries) applyBatches(last, e.batches);
  const recVp = `${last.players['1'].vp} - ${last.players['2'].vp}`;
  check(rec.format === 'w40k-web-replay' && rec.entries.length > 100 && rec.meta.mode === 'plan_sim' && rdl.suggestedFilename() === 'plan_sim_seed1001.w40k-replay.json', `Watch game 2 without the viewer downloads the recording (${rdl.suggestedFilename()}: ${rec.format}, mode ${rec.meta?.mode}, ${rec.entries.length} results, ${rec.meta?.steps} steps)`);
  check(recVp === row2[3] && String(last.meta.battle_round) === row2[4], `the downloaded recording, replayed outside the page, ends at the row's VP and round (recording ${recVp} round ${last.meta.battle_round}, row ${row2[3]} round ${row2[4]})`);
  const lrDl = await d.evaluate(() => (window as any).__game.app.simulator.lastRecording);
  check(lrDl?.matchesRow === true && lrDl.game === 2 && lrDl.seed === 1001 && lrDl.steps === rec.meta.steps && lrDl.entries === rec.entries.length, `the page checked the same recording against its row (${JSON.stringify(lrDl)})`);
  check(/^Game 2 recorded \(\d+ steps\) and downloaded: open it from Replays › Open a recording file\.$/.test(String(await d.locator('#sim-progress').textContent())), `status: ${await d.locator('#sim-progress').textContent()}`);
  // (b) This build's path: R1's replay viewer (App.watchReplay) opens the re-recorded game; its last step is the
  //     downloaded recording's step count and the sim's final hash; Esc returns to the simulator
  await d.evaluate(() => { (window as any).__game.app.simulator.o.openReplay = (window as any).__simOpenReplay; });
  check(hadViewer, "this build passes the simulator R1's viewer (App.watchReplay)");
  await d.click('button[data-watch="2"]');
  const viewerUp = await d.waitForSelector('#replay-board svg', { timeout: GAME_TIMEOUT }).then(() => true, () => false);
  const lr = await d.evaluate(() => (window as any).__game.app.simulator.lastRecording);
  check(viewerUp && lr?.matchesRow === true && lr.game === 2 && lr.seed === 1001 && lr.steps === rec.meta.steps && lr.entries === rec.entries.length, `Watch game 2 records it again (deterministic: the downloaded file's size) and opens R1's replay viewer (${JSON.stringify(lr)})`);
  await d.keyboard.press('End');
  await d.waitForTimeout(500);
  const endHash = Number(await d.locator('#replay-board').getAttribute('data-hash'));
  const endStep = Number(await d.locator('#replay-board').getAttribute('data-step'));
  check(lr?.hash !== undefined && endHash === lr.hash && endStep === rec.meta.steps, `R1's viewer plays Watch game 2 to the sim's final state (step ${endStep}/${rec.meta.steps} of the downloaded recording, hash ${endHash} = ${lr?.hash})`);
  await d.screenshot({ path: join(out, 'sim-desktop-4-viewer-end.png') });
  await d.keyboard.press('Escape');
  const backFromViewer = await d.waitForSelector('#simulator #sim-results tbody tr', { timeout: 30_000 }).then(() => true, () => false);
  check(backFromViewer && (await d.locator('#sim-results tbody tr').count()) === 2 && String(await d.locator('#sim-progress').textContent()) === 'Watching game 2.', `Esc in the viewer returns to the simulator with its results (${await d.locator('#sim-progress').textContent()})`);
  const lines = await appLines(d);
  check(lines.some((l) => /PlanSimulator: Run finished: P1 \d - \d P2/.test(l)), 'the run is logged (PlanSimulator: Run finished …)');

  // "Play again live": game 2's setup, seed and plans as a live AI-vs-AI watch game on the board (AI4's startWatch)
  await d.click('button[data-live="2"]');
  await d.waitForSelector('#ai-controls', { timeout: 30_000 });
  const live = await d.evaluate(() => { const c = (window as any).__game.app.play?.cfg; return { mode: c?.mode, seed: c?.seed, p1: c?.plans?.[1]?.name ?? null, p2: c?.plans?.[2]?.name ?? null, label: c?.label }; });
  check(live.mode === 'watch' && live.seed === 1001 && live.p1 === null && live.p2 === 'Orks — Da Free-Grab Grip' && live.label === 'Simulator game 2 · seed 1001', `Play again live starts game 2's setup as a watch game (${JSON.stringify(live)})`);
  const planned = d.locator('.uk-log-entry', { hasText: "chose plan 'Orks — Da Free-Grab Grip'" }).first();
  const deployedLive = await planned.waitFor({ timeout: 90_000 }).then(() => true, () => false);
  check(deployedLive && (await d.locator('#btn-ai-pause').isVisible()), 'the live game plays: P2 deploys from the Grip plan (game log), the AI controls are on the topbar');
  const seatPlans = await d.evaluate(() => Object.fromEntries([...((window as any).__game.app.play?.ais ?? new Map()).entries()].map(([seat, a]: [number, any]) => [seat, a.status?.plan ?? '?'])));
  check(seatPlans[1] === '' && seatPlans[2] === 'Orks — Da Free-Grab Grip', `the live seats play the run's plans: P1 none, P2 the Grip (${JSON.stringify(seatPlans)})`);
  const liveCards: Array<{ player: number; text: string; plan: string }> = await d.evaluate(() => ((window as any).__game.play?.aiTurns?.cards ?? []).map((c: any) => ({ player: c.player, text: c.text, plan: (c.details as string[]).find((l) => l.startsWith('Plan: ')) ?? '' })));
  // AITurnSummaryPanel's plan line per seat (play.ts planOf: each seat's own AI, not the last one). 'auto-matched', not
  // 'assigned': startWatch sets no game_config.player<N>_plan (plan-tools-port.md §7; asked AI4 for WatchSetup.gameConfig).
  const p2Cards = liveCards.filter((c) => c.player === 2);
  check(p2Cards.length > 0 && p2Cards.every((c) => c.plan.startsWith('Plan: Orks — Da Free-Grab Grip')) && liveCards.filter((c) => c.player === 1).every((c) => c.plan === ''), `the live AI turn cards name each seat's own plan: ${liveCards.map((c) => `P${c.player} ${c.plan || '(no plan line)'}`).join(' | ')}`);
  await planned.scrollIntoViewIfNeeded().catch(() => undefined);
  await d.screenshot({ path: join(out, 'sim-desktop-4-play-again-live.png') });
  await topbarClick(d, '#btn-menu');
  await d.waitForSelector('#simulator #sim-results tbody tr', { timeout: 15_000 }).catch(() => undefined);
  const backRows = await d.locator('#sim-results tbody tr').count();
  check(backRows === 2 && (await d.evaluate(() => (window as any).__game.app.play)) === null, `leaving the live game returns to the simulator with its results (${backRows} rows)`);

  // Cancel run: one worker, 3 games, cancelled while the first plays
  await d.evaluate(() => { ((window as any).__game.app.simulator.o as { workers?: number }).workers = 1; });
  await d.fill('#sim-games', '3');
  await d.locator('#sim-games').dispatchEvent('change');
  await d.click('#btn-sim-run');
  await d.waitForTimeout(500);
  await d.click('#btn-sim-cancel');
  check(String(await d.locator('#sim-progress').textContent()) === 'Cancelling after this game…', 'Cancel run: "Cancelling after this game…"');
  await waitDone(d, GAME_TIMEOUT);
  const cp = String(await d.locator('#sim-progress').textContent());
  const crows = await rowsOf(d);
  check(cp === 'Cancelled after 1 game(s).' && crows.length === 1, `the game in flight finishes and the run stops (${cp}, ${crows.length} row(s))`);
  await d.screenshot({ path: join(out, 'sim-desktop-3-cancelled.png') });

  // ── phone (iPhone 13) ──────────────────────────────────────────────────
  const ph = await newPage('phone', { ...devices['iPhone 13'] });
  const p = ph.page;
  await p.goto(`${base}/`);
  await ready(p);
  await setup(p, 1);
  await p.screenshot({ path: join(out, 'sim-phone-1-form.png') });
  await p.click('#btn-sim-run');
  await waitDone(p, GAME_TIMEOUT);
  const prow = await rowsOf(p);
  check(String(await p.locator('#sim-progress').textContent()) === 'Finished 1 game(s).' && prow.length === 1 && /^0 \/ [1-9]/.test(prow[0][5]), `phone: 1 game run (${prow[0]?.slice(0, 7).join(' · ')})`);
  const fits = await p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
  check(fits, 'phone: the page does not scroll sideways (the table scrolls in its box)');
  await p.locator('#sim-summary').scrollIntoViewIfNeeded();
  await p.screenshot({ path: join(out, 'sim-phone-2-results.png') });
} catch (e) {
  check(false, `e2e threw: ${e instanceof Error ? e.stack ?? e.message : String(e)}`);
} finally {
  for (const pg of pages) say(`app log:\n${(await appLines(pg).catch(() => [] as string[])).filter((l) => /PlanSimulator|plan/i.test(l)).slice(-20).join('\n')}`);
  check(errors.length === 0, `no page errors${errors.length ? `: ${errors.slice(0, 5).join(' | ')}` : ''}`);
  await browser.close();
  await srv.close();
  const failed = results.filter((r) => !r.ok);
  say(`${results.length - failed.length}/${results.length} passed; screenshots in ${out}`);
  process.exit(failed.length === 0 ? 0 : 1);
}
