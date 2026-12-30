// The new AI in the real app (production build, Chromium), started from the menu as a player would:
//   watch   Watch AI vs AI with the new AI in both seats and the menu's default armies: a whole game on each board,
//           nothing refused, a result at the end
//   mixed   the new AI against the current AI, once in either seat: whole games
//   human   a player against the new AI, in either seat: the player sets up with the board's own buttons, the new AI
//           sets up and plays its turn; reload the page: the game and its new AI are still there
//   node apps/game/e2e/new-ai.ts [--only watch|mixed|human|ahead] [--board a|b|c]     (SKIP_BUILD=1 reuses the build)
// Screenshots: web/test-results/game-new-ai/.
import { existsSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { pinned } from '@w40k/ui-kit/testing';
import type { Page } from 'playwright';
import { advance, deployOne } from './plan-helpers.ts';

/* eslint-disable @typescript-eslint/no-explicit-any */
const app = resolve(fileURLToPath(new URL('.', import.meta.url)), '..');
const web = resolve(app, '../..');
const out = join(web, 'test-results', 'game-new-ai');
mkdirSync(out, { recursive: true });
const arg = (k: string): string => { const i = process.argv.indexOf(`--${k}`); return i < 0 ? '' : String(process.argv[i + 1] ?? ''); };
const only = arg('only');
const BOARDS: Record<string, { terrain: string; deployment: string }> = {
  a: { terrain: 'ec14_take_and_hold_vs_purge_the_foe_a', deployment: 'hammer_anvil' },
  b: { terrain: 'ec14_take_and_hold_vs_purge_the_foe_b', deployment: 'search_and_destroy' },
  c: { terrain: 'ec14_take_and_hold_vs_purge_the_foe_c', deployment: 'sweeping_engagement' },
};
const t0 = Date.now();
const say = (s: string): void => void process.stdout.write(`[${((Date.now() - t0) / 1000).toFixed(1)}s] ${s}\n`);
let failed = 0;
const check = (ok: boolean, what: string): void => { if (!ok) failed++; say(`${ok ? 'PASS' : 'FAIL'} ${what}`); };

process.env.VITE_W40K_TEST_HOOK = '1'; // window.__game (dev, or with this flag)
const { build, preview } = (await import('vite')) as unknown as { build(c: unknown): Promise<unknown>; preview(c: unknown): Promise<{ resolvedUrls: { local: string[] }; close(): Promise<void> }> };
const outDir = join(web, '.build', 'game-e2e-new-ai');
const configFile = join(app, 'vite.config.mjs');
if (process.env.SKIP_BUILD !== '1') await build({ configFile, logLevel: 'warn', build: { outDir, emptyOutDir: true } });
const srv = await preview({ configFile, logLevel: 'silent', build: { outDir }, preview: { port: 0, host: '127.0.0.1', strictPort: false } });
const base = srv.resolvedUrls.local[0].replace(/\/$/, '') + (srv.resolvedUrls.local[0].endsWith('/game/') ? '' : '/game');
const { chromium } = await import('playwright');
const exe = process.env.PW_CHROMIUM ?? (existsSync('/opt/pw-browsers/chromium') ? '/opt/pw-browsers/chromium' : undefined);
const browser = await chromium.launch(exe ? { executablePath: exe } : {});

async function open(name: string, errors: string[]): Promise<Page> {
  const page = await (await pinned(browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 }))).newPage();
  page.on('pageerror', (e: Error) => errors.push(`${name}: ${String(e)}`));
  page.on('console', (m) => { if (m.type() === 'error' && !/WebSocket|favicon|Failed to load resource/.test(m.text())) errors.push(`${name}: ${m.text()}`); });
  await page.goto(`${base}/`);
  await page.waitForSelector('body[data-ready="1"]', { timeout: 60_000 });
  return page;
}

/** New game with the menu's own controls; the armies are the menu's defaults. */
async function start(page: Page, o: { mode: string; board: string; seat?: 1 | 2; ai: { 1?: string; 2?: string }; shot?: string }): Promise<void> {
  await page.click('#btn-new');
  await page.waitForSelector('#btn-start', { timeout: 60_000 });
  await page.selectOption('#mode', o.mode);
  if (o.mode === 'vs_ai' && o.seat === 1) { await page.selectOption('#p1-type', 'ai'); await page.selectOption('#p2-type', 'human'); }
  for (const p of [1, 2] as const) if (o.ai[p] !== undefined) await page.selectOption(`#p${p}-ai`, o.ai[p]!);
  await page.selectOption('#terrain', BOARDS[o.board].terrain);
  await page.selectOption('#deployment', BOARDS[o.board].deployment);
  if (o.shot) { await page.locator('#p1-ai-row, #p2-ai-row').first().scrollIntoViewIfNeeded(); await page.screenshot({ path: join(out, o.shot) }); }
  await page.click('#btn-start');
  await page.waitForSelector('#game #board-host svg', { timeout: 60_000 });
}

const now = (page: Page): Promise<{ round: number; phase: number; active: number; over: boolean; seq: number; vp: string }> => page.evaluate(() => {
  const s = (window as any).__game.play.local.room.state;
  const vp = (p: string): number => { const v = s.players?.[p] ?? {}; return Number(v.vp ?? 0); };
  return { round: Number(s.meta.battle_round ?? 0), phase: Number(s.meta.phase), active: Number(s.meta.active_player), over: s.meta.game_ended === true, seq: (window as any).__game.play.local.room.currentSeq, vp: `${vp('1')}-${vp('2')}` };
});
const newAiTrouble = (page: Page): Promise<string[]> => page.evaluate(() => (((window as any).__game?.lines ?? []) as string[]).filter((l) => /new AI( P\d threw|: refused|.*no expert had an answer)|no reply/.test(l)));

/** Why a game stands still. */
async function stuck(page: Page): Promise<void> {
  say(`  stuck: ${JSON.stringify(await now(page))} ${await page.evaluate(() => JSON.stringify({ waitingOn: (window as any).__game.play.local.room.waitingOn(), offered: ((window as any).__game.play.mounted.ui.available().actions ?? []).slice(0, 6), ai: document.querySelector('#ai-status')?.textContent, move: (window as any).__game.play.local.room.state.phase_state?.movement?.active_moves, open: (window as any).__game.play.local.room.openDecisions(), clientWaits: (window as any).__game.play.client(3 - (window as any).__game.play.seat).waitingOn, lines: (window as any).__game.lines.filter((l: string) => !/Cloud|CLOUD/.test(l)).slice(-12) })).catch(String)}`.slice(0, 4000));
}

/** Watches a game between two AIs to its end. */
async function watchToEnd(page: Page, name: string, shots: Record<string, string>, quietMs = 30_000): Promise<void> {
  await page.selectOption('#ai-speed', '0');
  const taken = new Set<string>();
  let last = -1, still = Date.now();
  for (;;) {
    const n = await now(page);
    const key = `${n.round}:${n.phase}`;
    if (shots[key] && !taken.has(key) && n.seq > 0) {
      taken.add(key);
      // hold the AIs until the phase banner is gone, so that the board can be seen
      await page.getByRole('button', { name: 'Pause AI' }).click();
      await page.waitForTimeout(3500);
      await page.screenshot({ path: join(out, `${name}-${shots[key]}.png`) });
      await page.getByRole('button', { name: 'Resume AI' }).click();
      still = Date.now();
    }
    if (n.seq !== last) { last = n.seq; still = Date.now(); }
    if (n.over || Date.now() - still > quietMs) {
      const text = (await page.locator('#ai-status').textContent().catch(() => '')) ?? '';
      await page.waitForTimeout(800);
      await page.screenshot({ path: join(out, `${name}-end.png`) });
      say(`  ${name}: round ${n.round} phase ${n.phase}, ${n.seq} actions, VP ${n.vp}, "${text}"`);
      if (!n.over) await stuck(page);
      check(n.over && n.round >= 5, `${name}: played to the end of round 5`);
      const trouble = await newAiTrouble(page);
      check(trouble.length === 0, `${name}: the game took every action the new AI sent${trouble.length ? `: ${trouble.slice(0, 5).join(' // ').slice(0, 900)}` : ''}`);
      return;
    }
    await page.waitForTimeout(400);
  }
}

/** The player's side by the board's own buttons, until `done`. */
async function human(page: Page, seat: 1 | 2, done: (n: Awaited<ReturnType<typeof now>>) => boolean, secs = Number(arg('secs') || 100)): Promise<boolean> {
  const end = Date.now() + secs * 1000;
  while (Date.now() < end) {
    if (done(await now(page))) return true;
    const form = page.locator('.uk-hud-prompt [data-uk-submit="assign"]');
    if (await form.count()) { await form.click({ timeout: 3000 }).catch(() => undefined); await page.waitForTimeout(200); continue; }
    const prompt = page.locator('.uk-hud-prompt .uk-prompt button:not([disabled]):not([data-uk-submit])').first();
    if (await prompt.count() && await prompt.isVisible().catch(() => false)) { await prompt.click({ timeout: 3000 }).catch(() => undefined); await page.waitForTimeout(150); continue; }
    const unit = await page.evaluate((p) => ((window as any).__game?.play?.mounted?.ui?.available?.().actions ?? []).find((a: any) => a.type === 'DEPLOY_UNIT' && (a.player === undefined || a.player === p))?.unit_id ?? '', seat);
    if (unit) { await deployOne(page, unit); continue; }
    if (await advance(page) !== '') continue;
    // everything else the player passes on (skip a Scout move, end the phase), sent as their buttons send it
    await page.evaluate((p) => {
      const play = (window as any).__game.play;
      if (play.local.room.waitingOn() !== p) return;
      const a = (play.mounted.ui.available().actions ?? []).find((x: any) => /^(SKIP|DECLINE|END)_/.test(x.type));
      if (a) play.client(p).submit({ ...a, player: p });
    }, seat);
    await page.waitForTimeout(250);
  }
  await page.screenshot({ path: join(out, `stuck-p${seat}.png`) });
  await stuck(page);
  return false;
}

const games: Array<[string, () => Promise<void>]> = [];
const errors: string[] = [];
if (!only || only === 'watch') for (const b of arg('board') ? [arg('board')] : ['a', 'b', 'c']) games.push([`watch-${b}`, async () => {
  const page = await open(`watch-${b}`, errors);
  await start(page, { mode: 'watch', board: b, ai: { 1: 'new', 2: 'new' }, ...(b === 'a' ? { shot: 'menu.png' } : {}) });
  await watchToEnd(page, `watch-${b}`, { '1:6': 'round1-command', '1:8': 'round1-shooting', '2:7': 'round2-movement', '2:10': 'round2-fight', '3:7': 'round3-movement' });
}]);
if (!only || only === 'mixed') for (const seat of [1, 2] as const) games.push([`mixed-p${seat}`, async () => {
  const page = await open(`mixed-p${seat}`, errors);
  await start(page, { mode: 'watch', board: arg('board') || (seat === 1 ? 'a' : 'b'), ai: { [seat]: 'new', [3 - seat]: '' } });
  await watchToEnd(page, `mixed-p${seat}`, { '2:7': 'round2-movement' });
}]);
// thinking ahead takes its time over a move: only when asked for
if (only === 'ahead') games.push(['ahead', async () => {
  const page = await open('ahead', errors);
  await start(page, { mode: 'watch', board: arg('board') || 'a', ai: { 1: 'new_deep', 2: 'new' }, shot: 'menu-ahead.png' });
  await watchToEnd(page, 'ahead', { '1:7': 'round1-movement', '2:7': 'round2-movement', '3:7': 'round3-movement' }, 120_000);
}]);
if (!only || only === 'human') for (const seat of [1, 2] as const) games.push([`human-vs-p${seat}`, async () => {
  const me = (3 - seat) as 1 | 2;
  const page = await open(`human-vs-p${seat}`, errors);
  await start(page, { mode: 'vs_ai', board: 'a', seat, ai: { [seat]: 'new' } });
  check(!(await page.locator(`#p${seat}-plan-row`).isVisible().catch(() => false)), `vs P${seat}: no saved-plan picker for the new AI`);
  await page.selectOption('#ai-speed', '0');
  // both armies on the table and the new AI's first turn under way
  const mine = await human(page, me, (n) => n.round >= 1 && n.phase >= 7 && n.phase <= 11 && n.active === seat);
  check(mine, `vs P${seat}: set up against the new AI, which is now playing its turn`);
  await page.screenshot({ path: join(out, `human-vs-p${seat}.png`) });
  const before = await now(page);
  await page.reload();
  await page.waitForSelector('body[data-ready="1"]', { timeout: 60_000 });
  await page.locator('[data-resume]').first().click();
  await page.waitForSelector('#game #board-host svg', { timeout: 60_000 });
  const on = await human(page, me, (n) => n.seq > before.seq && (n.active === me || n.round > before.round));
  check(on, `vs P${seat}: after a reload the new AI finished its turn`);
  const trouble = await newAiTrouble(page);
  check(trouble.length === 0, `vs P${seat}: nothing refused${trouble.length ? `: ${trouble.slice(0, 5).join(' // ').slice(0, 900)}` : ''}`);
}]);

// two games at a time: each has two AI workers of its own
const run = async (): Promise<void> => {
  for (let g = games.shift(); g; g = games.shift()) {
    say(`start ${g[0]}`);
    try { await g[1](); } catch (e) { check(false, `${g[0]}: ${e instanceof Error ? e.message.split('\n').slice(0, 4).join(' | ') : String(e)}`); }
  }
};
await Promise.all([run(), run()]);
check(errors.length === 0, `no page errors${errors.length ? `: ${errors.slice(0, 5).join(' // ').slice(0, 1200)}` : ''}`);
await browser.close();
await srv.close();
say(failed ? `${failed} FAILED` : 'all passed');
process.exit(failed ? 1 : 0);
