// The AI's reasoning linked to the board (Godot GameLogPanel thinking cards + AIThoughtLinkVisual, board-visual-parity
// row 109), end to end in Chromium on desktop and on an iPhone 13, against the production build:
//   1 vs AI (Custodes vs Recon Stomps, Grip plan): the human deploys; the AI's deployment decisions (they weigh board
//     positions) add linked "Thinking: …" cards to the game log (category AI, GameLogPanel's tooltip)
//   2 hovering a linked card draws the deciding unit's ring, one solid green arrow to the CHOSEN option and dashed red
//     arrows to the REJECTED ones with ✓ / ✗ score tags; leaving the card clears it
//   3 a click pins the drawing (it stays after the pointer leaves); a second click unpins it
//   4 phone (iPhone 13): no hover; a tap on the card in the Log tab pins the drawing on the board, a second tap clears it
// Screenshots: web/test-results/game-plans/ai-thought-links-*.png.
import { pinned } from '@w40k/ui-kit/testing';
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
const linked = (page: Page): Promise<number> => page.evaluate(() => Number((window as any).__game?.play?.aiThoughts?.linkedCount?.() ?? 0));
const drawn = (page: Page): Promise<{ links: number; chosen: number; rejected: number; ring: number; tags: string[] } | null> => page.evaluate(() => {
  const g = document.querySelector('#board-host svg g.ai-thought-links');
  if (!g) return null;
  return { links: Number(g.getAttribute('data-links')), chosen: g.querySelectorAll('.thought-chosen').length, rejected: g.querySelectorAll('.thought-rejected').length, ring: g.querySelectorAll('.thought-unit').length, tags: [...g.querySelectorAll('text')].map((t) => t.textContent ?? '') };
});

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
  await page.click('#btn-start');
  await page.waitForSelector('#game #board-host svg', { timeout: 60000 });
}

/** The human's side until the game log has `n` linked AI thinking cards: formations form, roll-off, pointer deploys. */
async function playUntilLinked(page: Page, n: number): Promise<void> {
  for (let i = 0; i < 300; i++) {
    const c = await linked(page);
    if (i % 10 === 0) say(`  play ${i}: phase ${await page.evaluate(() => (window as any).__game?.play?.local?.room?.state?.meta?.phase)}, ${c} linked card(s)`);
    if (c >= n) return;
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
  await playUntilLinked(d, 1);
  const card = d.locator('.uk-log-entry.ai-linked').last();
  await card.scrollIntoViewIfNeeded();
  const text = String(await card.textContent());
  check(/Thinking: .+ · \d+ considerations/.test(text) && (await card.getAttribute('data-uk-cat')) === 'ai', `a linked thinking card in the game log: ${text.slice(0, 120)}`);
  check((await card.getAttribute('title')) === "Hover: show this decision's options on the board. Click: pin/unpin.", 'it carries GameLogPanel\'s tooltip');
  check((await drawn(d)) === null, 'nothing is drawn before the hover');
  await card.hover();
  await d.waitForSelector('#board-host svg g.ai-thought-links', { timeout: 5000 });
  const h = await drawn(d);
  say(`  drawn: ${JSON.stringify(h)}`);
  check(h !== null && h.links >= 2 && h.chosen === 1 && h.rejected === h.links - 1 && h.ring === 1, `hover: the unit's ring, 1 chosen arrow and ${(h?.links ?? 1) - 1} rejected (${h?.links} options)`);
  check(h !== null && h.tags.filter((t) => /^✓ -?\d+\.\d$/.test(t)).length === 1 && h.tags.filter((t) => /^✗ -?\d+\.\d$/.test(t)).length === h.links - 1, `score tags: ${h?.tags.join(', ')}`);
  await d.screenshot({ path: join(out, 'ai-thought-links-desktop-1-hover.png') });
  await d.mouse.move(5, 5);
  await d.waitForTimeout(200);
  check((await drawn(d)) === null, 'leaving the card clears the drawing');
  await card.click();
  await d.mouse.move(5, 5);
  await d.waitForTimeout(200);
  check((await drawn(d)) !== null && (await card.getAttribute('data-pinned')) !== null, 'a click pins it: still drawn after the pointer leaves');
  await d.screenshot({ path: join(out, 'ai-thought-links-desktop-2-pinned.png') });
  await card.click();
  await d.mouse.move(5, 5);
  await d.waitForTimeout(200);
  check((await drawn(d)) === null, 'a second click unpins it');
  check((await appLines(d)).some((l) => /AIPlayer: \[THINKING\] P2: Thinking: .+ \(linked: \d+ options\)/.test(l)), 'the linked thinking is logged');

  // ── phone (iPhone 13) ──────────────────────────────────────────────────
  const ph = await newPage('phone', { ...devices['iPhone 13'] });
  const p = ph.page;
  await p.goto(`${base}/`);
  await ready(p);
  await startVsAi(p);
  await playUntilLinked(p, 1);
  const tab = p.locator('.uk-tab[data-uk-hud-tab="log"]');
  if (await tab.count()) await tab.click();
  const pc = p.locator('.uk-log-entry.ai-linked').last();
  await pc.scrollIntoViewIfNeeded();
  await pc.tap();
  await p.waitForTimeout(300);
  const ph1 = await drawn(p);
  check(ph1 !== null && ph1.chosen === 1 && ph1.links >= 2, `phone: a tap pins the drawing (${ph1?.links} options)`);
  await p.locator('#board-host').scrollIntoViewIfNeeded().catch(() => undefined);
  await p.screenshot({ path: join(out, 'ai-thought-links-phone-1-pinned.png') });
  if (await tab.count()) await tab.click();
  await pc.scrollIntoViewIfNeeded();
  await pc.tap();
  await p.waitForTimeout(300);
  check((await drawn(p)) === null, 'phone: a second tap clears it');
} catch (e) {
  check(false, `e2e threw: ${e instanceof Error ? e.stack ?? e.message : String(e)}`);
} finally {
  for (const pg of pages) say(`app log:\n${(await appLines(pg).catch(() => [] as string[])).filter((l) => /THINKING/.test(l)).slice(-6).join('\n')}`);
  check(errors.length === 0, `no page errors${errors.length ? `: ${errors.slice(0, 5).join(' | ')}` : ''}`);
  await browser.close();
  await srv.close();
  const failed = results.filter((r) => !r.ok);
  say(`${results.length - failed.length}/${results.length} passed; screenshots in ${out}`);
  process.exit(failed.length === 0 ? 0 : 1);
}
