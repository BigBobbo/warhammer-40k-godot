// W12 game-app player features, by real clicks on desktop and iPhone 13 (production build):
//   1 MainMenu's first-run tutorial nudge (TM4, TutorialNudgePanel): shown once on a fresh profile; Not now retires it;
//     "Show me the ropes" starts the full course (lesson 1); a real game started from the menu retires it too
//     (note_real_game_started). The app offers it to an automated browser only with ?nudge.
//   2 MainMenu._create_data_attribution_credit: "Powered by 40kdc-data — 40kdc.alpacasoft.dev" (licence requirement)
//   3 New game: Human / AI per seat (MainMenu playerN_type) kept in step with the Mode; an AI Plan picker under each AI
//     seat (watch: both); P1 / P2 name fields. A human plays P2 against an AI P1 (the board is P2's, the AI seat is P1,
//     game_config player1_plan); the hot-seat "Pass the device" cover shows "<name> (Player N) — <faction>".
//   4 The board's view toggles: B the left roster strip (LeftRosterStrip), Z the deployment zones outside Deployment,
//     N the unit labels; the player-turn border (PlayerTurnBorder) flashes in the new player's colour on a turn swap.
//   node apps/game/e2e/z3-w12-player.ts   (screenshots: web/test-results/game/w12-*.png)
import { existsSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Browser, Page } from 'playwright';

type Dict = { [k: string]: unknown };
const here = fileURLToPath(new URL('.', import.meta.url));
const web = resolve(here, '../../..');
const out = join(web, 'test-results', 'game');
mkdirSync(out, { recursive: true });
const t0 = Date.now();
const say = (s: string): void => void process.stdout.write(`[${((Date.now() - t0) / 1000).toFixed(1)}s] ${s}\n`);
const results: Array<{ ok: boolean; what: string }> = [];
const check = (ok: boolean, what: string): void => {
  results.push({ ok, what });
  say(`${ok ? 'PASS' : 'FAIL'} ${what}`);
};

const hostServer = new URL('../../../packages/game-test/scripts/host-server.ts', import.meta.url).href;
const { startAppServer } = (await import(hostServer)) as { startAppServer(): Promise<{ url: string; close(): Promise<void> }> };
const srv = await startAppServer();
const { chromium, devices } = await import('playwright');
const exe = process.env.PW_CHROMIUM ?? (existsSync('/opt/pw-browsers/chromium') ? '/opt/pw-browsers/chromium' : undefined);
const browser: Browser = await chromium.launch(exe ? { executablePath: exe } : {});

const ready = (page: Page) => page.waitForSelector('#app[data-ready="true"]', { timeout: 120000 });
const progress = (page: Page): Promise<Dict> => page.evaluate(() => JSON.parse(localStorage.getItem('w40k.tutorial.progress') ?? '{}'));

async function fresh(ctxOpts: Dict): Promise<{ page: Page; close(): Promise<void>; errors: string[] }> {
  const ctx = await browser.newContext(ctxOpts);
  const page = await ctx.newPage();
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => {
    if (m.type() === 'error' && !/WebSocket|favicon|Failed to load resource/.test(m.text())) errors.push(m.text());
  });
  return { page, errors, close: () => ctx.close() };
}

async function run(name: string, ctxOpts: Dict): Promise<void> {
  // ── 1a a fresh profile: the nudge and the credit ──
  {
    const { page, close, errors } = await fresh(ctxOpts);
    await page.goto(`${srv.url}?nudge`);
    await ready(page);
    const nudge = page.locator('#tutorial-nudge');
    await nudge.waitFor({ state: 'visible', timeout: 10000 }).catch(() => undefined);
    const text = (await nudge.innerText().catch(() => '')).replace(/\s+/g, ' ');
    const credit = page.locator('#data-attribution');
    const creditText = String(await credit.textContent().catch(() => '')).trim();
    const href = await credit.getAttribute('href').catch(() => '');
    await page.screenshot({ path: join(out, `w12-${name}-1-nudge.png`) });
    check(/First time here\?/.test(text) && /Basic Training/.test(text) && (await page.locator('#nudge-start').innerText()) === 'Show me the ropes' && (await page.locator('#nudge-dismiss').innerText()) === 'Not now', `${name}: a fresh profile is offered the tutorial ("${text.slice(0, 80)}…")`);
    check(creditText === 'Powered by 40kdc-data — 40kdc.alpacasoft.dev' && href === 'https://40kdc.alpacasoft.dev' && (await credit.isVisible()), `${name}: the menu shows the 40kdc-data credit linking to ${String(href)}`);
    await page.click('#nudge-dismiss');
    const gone = (await nudge.count()) === 0;
    await page.reload();
    await ready(page);
    await page.waitForTimeout(500);
    check(gone && (await nudge.count()) === 0 && (await progress(page)).nudgeShown === true, `${name}: Not now retires it for good (not shown after a reload; nudgeShown stored)`);
    check(errors.length === 0, `${name}: no page errors (nudge)${errors.length ? `: ${errors.slice(0, 2).join(' | ')}` : ''}`);
    await close();
  }
  // ── 1b "Show me the ropes" starts lesson 1 of the course ──
  {
    const { page, close } = await fresh(ctxOpts);
    await page.goto(`${srv.url}?nudge`);
    await ready(page);
    await page.locator('#nudge-start').click({ timeout: 10000 });
    await page.waitForSelector('#game #board-host svg', { timeout: 60000 }).catch(() => undefined);
    const label = String(await page.locator('#game-label').textContent().catch(() => ''));
    await page.screenshot({ path: join(out, `w12-${name}-1b-ropes.png`) });
    const p = await progress(page);
    check(/^Tutorial — /.test(label) && p.nudgeShown === true && Object.keys((p.started as Dict | undefined) ?? {}).length === 1, `${name}: Show me the ropes starts the first lesson ("${label}", started ${JSON.stringify(p.started)})`);
    await close();
  }
  // ── 1c a real game from the menu retires the nudge (note_real_game_started) ──
  {
    const { page, close } = await fresh(ctxOpts);
    await page.goto(srv.url);
    await ready(page);
    await page.click('#btn-new');
    await page.waitForSelector('#btn-start', { timeout: 60000 });
    await page.selectOption('#mode', 'hotseat');
    await page.click('#btn-start');
    await page.waitForSelector('#game #board-host svg', { timeout: 60000 });
    const p = await progress(page);
    await page.goto(`${srv.url}?nudge`);
    await ready(page);
    await page.waitForTimeout(500);
    check(Number(p.realGamesStarted) === 1 && (await page.locator('#tutorial-nudge').count()) === 0, `${name}: after a real game from the menu (realGamesStarted ${String(p.realGamesStarted)}) the nudge is not offered`);
    await close();
  }
  // ── 3 New game: seats, plans, names ──
  {
    const { page, close, errors } = await fresh(ctxOpts);
    await page.goto(srv.url);
    await ready(page);
    await page.click('#btn-new');
    await page.waitForSelector('#btn-start', { timeout: 60000 });
    const shown = (id: string): Promise<boolean> => page.locator(`#${id}`).isVisible();
    const form = async (): Promise<string> => `mode ${await page.inputValue('#mode')} P1 ${await page.inputValue('#p1-type')} P2 ${await page.inputValue('#p2-type')} plans ${(await shown('p1-plan-row')) ? 'P1' : '-'}${(await shown('p2-plan-row')) ? 'P2' : '-'}`;
    await page.selectOption('#mode', 'hotseat');
    const hot = await form();
    await page.selectOption('#mode', 'watch');
    const watch = await form();
    await page.selectOption('#mode', 'vs_ai');
    const vsAi = await form();
    await page.selectOption('#p1-type', 'ai');
    await page.selectOption('#p2-type', 'human');
    const p1Ai = await form();
    check(hot === 'mode hotseat P1 human P2 human plans --' && watch === 'mode watch P1 ai P2 ai plans P1P2' && vsAi === 'mode vs_ai P1 human P2 ai plans -P2' && p1Ai === 'mode vs_ai P1 ai P2 human plans P1-',
      `${name}: the seats follow the Mode and the Mode follows the seats; an AI Plan under each AI seat (${hot} | ${watch} | ${vsAi} | ${p1Ai})`);
    await page.waitForFunction(() => (document.querySelector('#p1-plan') as HTMLSelectElement | null)?.options.length ? !/loading/.test((document.querySelector('#p1-plan') as HTMLSelectElement).options[0].text) : false, undefined, { timeout: 30000 }).catch(() => undefined);
    const p1Plans = await page.locator('#p1-plan option').allTextContents();
    await page.fill('#p2-name', 'Bob');
    await page.screenshot({ path: join(out, `w12-${name}-3-seats-form.png`), fullPage: true });
    await page.click('#btn-start');
    await page.waitForSelector('#game #board-host svg', { timeout: 90000 });
    await page.waitForTimeout(800);
    const g = await page.evaluate(() => {
      const w = window as unknown as { __game: { play: { cfg: Dict; mounted: { ui: { session: { state: Dict } } } } } };
      const st = w.__game.play.mounted.ui.session.state as { meta: { game_config: Dict } };
      return { cfg: w.__game.play.cfg, gc: st.meta.game_config, turn: document.querySelector('#turn-info')?.textContent ?? '' };
    });
    await page.screenshot({ path: join(out, `w12-${name}-3b-human-p2-vs-ai-p1.png`) });
    check(g.cfg.mode === 'vs_ai' && g.cfg.aiSeat === 1 && /You: P2/.test(String(g.turn)) && g.gc.player1_type === 'AI' && g.gc.player2_type === 'HUMAN' && typeof g.gc.player1_plan === 'string' && g.gc.player2_name === 'Bob',
      `${name}: a human plays P2 against an AI P1 (aiSeat ${String(g.cfg.aiSeat)}, "${String(g.turn).trim()}", P1 ${String(g.gc.player1_type)} plan '${String(g.gc.player1_plan)}', P2 named ${String(g.gc.player2_name)}; ${p1Plans.length} P1 plan options)`);
    check(errors.length === 0, `${name}: no page errors (seats)${errors.length ? `: ${errors.slice(0, 2).join(' | ')}` : ''}`);
    await close();
  }
  // ── 3b hot-seat names on the "Pass the device" cover ──
  {
    const { page, close } = await fresh(ctxOpts);
    await page.goto(srv.url);
    await ready(page);
    await page.click('#btn-new');
    await page.waitForSelector('#btn-start', { timeout: 60000 });
    await page.selectOption('#mode', 'hotseat');
    await page.fill('#p1-name', 'Alice');
    await page.fill('#p2-name', 'Bob');
    await page.click('#btn-start');
    await page.waitForSelector('#game #board-host svg', { timeout: 60000 });
    // P1 confirms Battle Formations: the device goes to P2 (HandoffManager: the secret formation picks)
    await page.locator('.uk-hud-prompt [data-uk-submit="assign"]').click({ timeout: 20000 });
    const seat = page.locator('#handoff .handoff-seat');
    await seat.waitFor({ state: 'visible', timeout: 15000 }).catch(() => undefined);
    const line = String(await seat.textContent().catch(() => ''));
    const move = String(await page.locator('#handoff p').nth(1).textContent().catch(() => ''));
    await page.screenshot({ path: join(out, `w12-${name}-3c-handoff-names.png`) });
    check(/^Bob \(Player 2\) — .+/.test(line) && move === "Bob's move.", `${name}: the hot-seat cover names the seat ("${line}" / "${move}")`);
    const stored = await page.evaluate(() => JSON.parse(localStorage.getItem('w40k-game:settings') ?? '{}').newGame?.names);
    check(JSON.stringify(stored) === JSON.stringify({ 1: 'Alice', 2: 'Bob' }), `${name}: the names are remembered for the next game (${JSON.stringify(stored)})`);
    // PlayerTurnBorder: the swap to P2 flashed the border in P2's colour (flash_turn_swap)
    const tb = await page.evaluate(() => { const el = document.getElementById('turn-border'); return el ? { player: el.dataset.player ?? '', flash: el.dataset.flash ?? '', color: el.dataset.color ?? '', anim: getComputedStyle(el).animationName } : null; });
    await page.click('#handoff button');
    const tb2 = await page.evaluate(() => document.getElementById('turn-border')?.dataset.player ?? '');
    check(tb !== null && tb.player === '2' && tb.flash === '1' && tb.color !== '' && tb2 === '2', `${name}: the turn border flashes in P2's colour on the swap to P2 (${JSON.stringify(tb)})`);
    await close();
  }
  // ── 4 B / Z / N on the board (a game in P1's Movement phase) ──
  {
    const { page, close, errors } = await fresh(ctxOpts);
    await page.goto(`${srv.url}?scenario=movement_lock_mode`);
    await ready(page);
    await page.waitForSelector('#game #board-host svg', { timeout: 60000 });
    if (await page.locator('#handoff button').count()) await page.click('#handoff button');
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    const view = (): Promise<{ strip: number; rows: number; zoneOpacity: string; labels: number }> => page.evaluate(() => ({
      strip: document.querySelectorAll('#roster-strip').length,
      rows: document.querySelectorAll('#roster-strip [data-unit]').length,
      zoneOpacity: [...document.querySelectorAll('#board-host svg polygon.zone')].map((z) => z.getAttribute('fill-opacity') ?? '').join(','),
      labels: document.querySelectorAll('#board-host svg g.labels > *').length,
    }));
    const v0 = await view();
    await page.keyboard.press('b');
    const vB = await view();
    await page.screenshot({ path: join(out, `w12-${name}-4-roster-strip.png`) });
    await page.keyboard.press('b');
    const vB2 = await view();
    check(v0.strip === 0 && vB.strip === 1 && vB.rows > 0 && vB2.strip === 0, `${name}: B opens the left roster strip (${vB.rows} unit rows) and B again closes it`);
    await page.keyboard.press('z');
    const vZ = await view();
    await page.screenshot({ path: join(out, `w12-${name}-4-zones.png`) });
    await page.keyboard.press('z');
    const vZ2 = await view();
    check(vZ.zoneOpacity !== v0.zoneOpacity && vZ.zoneOpacity.split(',').every((o) => o === '0.2') && vZ2.zoneOpacity === v0.zoneOpacity, `${name}: Z shows the deployment zones outside Deployment and Z again hides them (fill-opacity ${v0.zoneOpacity} > ${vZ.zoneOpacity} > ${vZ2.zoneOpacity})`);
    await page.keyboard.press('n');
    const vN = await view();
    await page.keyboard.press('n');
    const vN2 = await view();
    check(v0.labels > 0 && vN.labels < v0.labels && vN2.labels === v0.labels, `${name}: N hides the unit labels and N again shows them (${v0.labels} > ${vN.labels} > ${vN2.labels} name plates)`);
    check(errors.length === 0, `${name}: no page errors (view toggles)${errors.length ? `: ${errors.slice(0, 2).join(' | ')}` : ''}`);
    await close();
  }
}

try {
  await run('desktop', { viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 });
  await run('phone', { ...devices['iPhone 13'] });
} catch (e) {
  check(false, `crashed: ${e instanceof Error ? e.stack ?? e.message : String(e)}`);
} finally {
  await browser.close();
  await srv.close();
}
const failed = results.filter((r) => !r.ok).length;
say(`${results.length - failed}/${results.length} passed; screenshots in ${out}`);
process.exit(failed === 0 ? 0 : 1);
