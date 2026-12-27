// The AI's turns in a vs-AI game (Z2 gap rows 97/98: Godot AITurnSummaryPanel T7-19 + AITurnReplayPanel T7-56), end to
// end in Chromium on desktop and on an iPhone 13, against the production build:
//   1 vs AI (Custodes vs Recon Stomps with the shipped Grip plan on the AI seat): the human declares formations and
//     deploys; every finished AI thinking sequence adds an "AI Turn Summary — Player 2 (Orks), Battle Round 1" card
//     to the game log (category AI) with its breakdown: "Plan: Orks — Da Free-Grab Grip (assigned)", "Deployment",
//     "  + Units deployed: N"
//   2 R opens the AI Turn Replay panel: "All Turns (N)" with "=== Battle Round 1 ===" and the AI's actions; > pages to
//     "Round 1 - P… (1/N)" with every action of that sequence; < back to All Turns; X (and R, Esc) close it
//   3 phone (iPhone 13): the topbar "AI turns" button opens the same panel
// Screenshots: web/test-results/game-plans/ai-turns-*.png.
import { topbarClick, pinned } from '@w40k/ui-kit/testing';
import { existsSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { BrowserContext, ConsoleMessage, Page } from 'playwright';
import { deployOne } from './plan-helpers.ts';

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
  const ctx = await pinned(browser.newContext(ctxOpts));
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
const cards = (page: Page): Promise<Array<{ text: string; details: string[]; player: number }>> => page.evaluate(() => ((window as any).__game?.play?.aiTurns?.cards ?? []).map((c: any) => ({ text: c.text, details: c.details, player: c.player })));

/** New game vs AI: Custodes (P1) vs Recon Stomps with the Grip (P2), Hammer and Anvil. */
async function startVsAi(page: Page): Promise<void> {
  await page.click('#btn-new');
  await page.waitForSelector('#btn-start', { timeout: 60000 });
  await page.selectOption('#mode', 'vs_ai');
  await page.selectOption('#p1-army', 'adeptus_custodes');
  await page.selectOption('#p2-army', 'recon_stomps');
  const layouts = await page.locator('#terrain option').evaluateAll((os) => os.map((o) => (o as HTMLOptionElement).value));
  if (layouts.includes('take_and_hold_mirror_1')) await page.selectOption('#terrain', 'take_and_hold_mirror_1');
  await page.selectOption('#deployment', 'hammer_anvil');
  await page.waitForSelector('#p2-plan option[value="none"]', { state: 'attached', timeout: 60000 });
  await page.selectOption('#p2-plan', GRIP);
  const fit = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth }));
  check(fit.sw <= fit.cw, `the new-game form with the AI Plan picked does not scroll sideways (${fit.sw} <= ${fit.cw})`);
  await page.click('#btn-start');
  await page.waitForSelector('#game #board-host svg', { timeout: 60000 });
}

/** The human's side until the AI has finished `n` sequences with deployments: formations form, roll-off, pointer deploys. */
async function playUntilCards(page: Page, n: number): Promise<void> {
  for (let i = 0; i < 300; i++) {
    const c = await cards(page);
    if (i % 10 === 0) say(`  play ${i}: phase ${await page.evaluate(() => (window as any).__game?.play?.local?.room?.state?.meta?.phase)}, ${c.length} card(s), turn ${(await page.locator('#turn-info').textContent().catch(() => ''))?.slice(0, 60)}`);
    if (c.filter((x) => x.details.some((l) => /Units deployed: \d/.test(l))).length >= n) return;
    const form = page.locator('.uk-hud-prompt [data-uk-submit="assign"]');
    if (await form.count()) {
      await form.click({ timeout: 5000 }).catch(() => undefined);
      await page.waitForTimeout(300);
      continue;
    }
    // a HUD decision prompt (e.g. the roll-off winner's deploy-first / second choice; on a phone it covers the board's
    // own button): answer it with its first option
    const promptBtn = page.locator('.uk-hud-prompt .uk-prompt button:not([disabled]):not([data-uk-submit])').first();
    if (await promptBtn.count() && await promptBtn.isVisible().catch(() => false)) {
      await promptBtn.click({ timeout: 3000 }).catch(() => undefined);
      await page.waitForTimeout(250);
      continue;
    }
    const roll = page.locator('#rolloff-ai button[data-act="rolloff-ai"], button[data-action-type^="ROLL_OFF"]:not([disabled]), button[data-action-type="CHOOSE_DEPLOYMENT"]:not([disabled])').first();
    if (await roll.count()) {
      await roll.click({ timeout: 3000 }).catch((e: unknown) => {
        if (i % 10 === 0) say(`  roll-off click failed: ${String(e).split('\n').slice(0, 12).join(' | ').slice(0, 900)}`);
      });
      await page.waitForTimeout(250);
      continue;
    }
    const dep = await page.evaluate(() => ((window as any).__game?.play?.mounted?.ui?.available?.().actions ?? []).find((a: any) => a.type === 'DEPLOY_UNIT')?.unit_id ?? '');
    if (dep) await deployOne(page, dep);
    else await page.waitForTimeout(300);
  }
}

try {
  // ── desktop ────────────────────────────────────────────────────────────
  const desk = await newPage('desktop', { viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 });
  const d = desk.page;
  await d.goto(`${base}/`);
  await ready(d);
  await startVsAi(d);
  check(await d.locator('#btn-ai-turns').isVisible(), 'vs AI: the topbar has the "AI turns" button');
  await playUntilCards(d, 2);
  const c = await cards(d);
  say(`  ${c.length} card(s): ${c.map((x) => `${x.text} [${x.details.join(' / ')}]`).join(' || ')}`);
  const dep = c.find((x) => x.details.some((l) => /^ {2}\+ Units deployed: \d+$/.test(l)));
  check(dep !== undefined && /^AI Turn Summary — Player [12] \(.+\), Battle Round 1$/.test(dep.text), `a summary card: ${dep?.text}`);
  check(dep?.details.includes('Deployment') === true && dep.details[0] === 'Plan: Orks — Da Free-Grab Grip (assigned)', `its breakdown: ${dep?.details.join(' / ')}`);
  const logged = await d.locator('.uk-log-entry', { hasText: 'AI Turn Summary — Player' }).count();
  check(logged >= 2, `the cards are in the game log (${logged})`);
  // ui-kit LogEntry.details (Y5 1fbef3b7a): GameLogPanel._make_ai_thinking_block_card — gold bold header, body open
  const card = d.locator('.uk-log-card', { has: d.locator('.uk-log-card-head', { hasText: dep?.text ?? 'AI Turn Summary — Player' }) }).first();
  const headColor = await card.locator('.uk-log-card-head').evaluate((el) => getComputedStyle(el).color).catch(() => '');
  const bodyLines = await card.locator('.uk-log-detail').allInnerTexts().catch(() => [] as string[]);
  check(headColor === 'rgb(212, 150, 74)' && (await card.getAttribute('data-uk-cat')) === 'ai', `the card's header is gold (${headColor}) in category AI`);
  check(bodyLines.length === (dep?.details.length ?? -1) && bodyLines.some((l) => /Units deployed: \d+/.test(l)) && (await card.locator('details.uk-log-details').getAttribute('open')) !== null, `the card body lists the breakdown, open: ${bodyLines.join(' / ')}`);
  await card.scrollIntoViewIfNeeded().catch(() => undefined);
  const headBox = await card.locator('.uk-log-card-head').boundingBox();
  const bodyBox = await card.locator('details.uk-log-details').boundingBox();
  check(headBox !== null && bodyBox !== null && bodyBox.y >= headBox.y + headBox.height - 1, `the card body sits under its header, as Godot's card (head bottom ${headBox ? Math.round(headBox.y + headBox.height) : '?'}, body top ${bodyBox ? Math.round(bodyBox.y) : '?'})`);
  await d.screenshot({ path: join(out, 'ai-turns-desktop-1-log-card.png') });
  await card.locator('summary').click();
  const closedText = (await card.locator('summary .uk-closed').innerText().catch(() => '')).trim();
  check((await card.locator('details.uk-log-details').getAttribute('open')) === null && closedText === `${bodyLines.length} details…` && !(await card.locator('.uk-log-detail').first().isVisible()), `clicking the toggle hides the body: "${closedText}"`);
  await d.screenshot({ path: join(out, 'ai-turns-desktop-1b-log-card-closed.png') });
  await card.locator('summary').click();

  // R: Main checks ruler_tool before toggle_replay_panel (both R), so R arms the RulerTool and the replay panel stays shut;
  // the topbar's "AI turns" button opens the panel
  await d.locator('#board-host svg').click({ position: { x: 5, y: 5 } }).catch(() => undefined);
  await d.keyboard.press('r');
  const rArms = await d.evaluate(() => { const r = (window as any).__game.play.mounted.ui.ruler; return r.active ? (r.private ? 'private' : 'public') : 'off'; });
  check(rArms === 'public' && (await d.locator('#ai-turn-replay').count()) === 0, `R arms the RulerTool (board ruler "${rArms}"), as Godot's input order does, and leaves the replay panel shut`);
  await d.keyboard.press('Escape');
  await topbarClick(d, '#btn-ai-turns');
  await d.waitForSelector('#ai-turn-replay', { timeout: 5000 });
  const allLabel = String(await d.locator('#atr-label').textContent());
  const turns = Number(/^All Turns \((\d+)\)$/.exec(allLabel)?.[1] ?? 0);
  check(turns >= 2, `the AI turns button opens the AI Turn Replay panel: ${allLabel}`);
  const allText = await d.locator('#ai-turn-replay .atr-log').innerText();
  check(/=== Battle Round 1 ===/.test(allText) && /Player [12] \(\d+ actions\)/.test(allText) && /-- Deployment --/.test(allText), 'All Turns: round header, per-turn header and phase headers');
  check(await d.locator('#ai-turn-replay button[data-act="prev"]').isDisabled(), '< is disabled on All Turns');
  await d.screenshot({ path: join(out, 'ai-turns-desktop-2-panel-all.png') });
  await d.click('#ai-turn-replay button[data-act="next"]');
  const one = String(await d.locator('#atr-label').textContent());
  check(new RegExp(`^Round 1 - P[12] \\(1/${turns}\\)$`).test(one) && /Player [12] Actions/.test(await d.locator('#ai-turn-replay .atr-log').innerText()), `> shows one turn: ${one}`);
  await d.screenshot({ path: join(out, 'ai-turns-desktop-3-panel-one.png') });
  await d.click('#ai-turn-replay button[data-act="prev"]');
  check(/^All Turns/.test(String(await d.locator('#atr-label').textContent())), '< goes back to All Turns');
  await d.click('#ai-turn-replay button[data-act="close"]');
  check((await d.locator('#ai-turn-replay').count()) === 0, 'X closes it');
  await topbarClick(d, '#btn-ai-turns');
  await d.waitForSelector('#ai-turn-replay', { timeout: 5000 });
  await d.keyboard.press('Escape');
  check((await d.locator('#ai-turn-replay').count()) === 0, 'the button opens and Esc closes it again');
  check((await appLines(d)).some((l) => /\[AITurnSummaryPanel\] T7-19: Logged summary for player [12]/.test(l)), 'the cards are logged (T7-19)');

  // ── phone (iPhone 13) ──────────────────────────────────────────────────
  const ph = await newPage('phone', { ...devices['iPhone 13'] });
  const p = ph.page;
  await p.goto(`${base}/`);
  await ready(p);
  await startVsAi(p);
  await playUntilCards(p, 1);
  await topbarClick(p, '#btn-ai-turns');
  await p.waitForSelector('#ai-turn-replay', { timeout: 5000 });
  const pl = String(await p.locator('#atr-label').textContent());
  const box = await p.locator('#ai-turn-replay').boundingBox();
  const vw = p.viewportSize()?.width ?? 390;
  check(/^All Turns \(\d+\)$/.test(pl) && box !== null && box.x >= 0 && box.x + box.width <= vw + 1, `phone: the "AI turns" button opens the panel (${pl}), inside the screen`);
  await p.screenshot({ path: join(out, 'ai-turns-phone-1-panel.png') });
} catch (e) {
  check(false, `e2e threw: ${e instanceof Error ? e.stack ?? e.message : String(e)}`);
} finally {
  for (const pg of pages) say(`app log:\n${(await appLines(pg).catch(() => [] as string[])).filter((l) => /AITurn|T7-/i.test(l)).slice(-12).join('\n')}`);
  check(errors.length === 0, `no page errors${errors.length ? `: ${errors.slice(0, 5).join(' | ')}` : ''}`);
  await browser.close();
  await srv.close();
  const failed = results.filter((r) => !r.ok);
  say(`${results.length - failed.length}/${results.length} passed; screenshots in ${out}`);
  process.exit(failed.length === 0 ? 0 : 1);
}
