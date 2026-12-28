// P2-41 "Continue in single-player" keeps the game's recording (R1 recorder x Y1's continue in the same Room):
// Chromium desktop host + iPhone 13 guest over a relay (net/test/support/legacy-relay.ts), real clicks.
//   the phone joins, the host confirms its Battle Formations, the phone goes away; the host's disconnect dialog ->
//   "Continue in single-player" -> the game goes on here as vs AI in the same room (same id, next result) and the AI
//   confirms P2's formations; back at the menu, Replays lists ONE recording of that room, stored without a gap, and
//   its last step's state hash is the continued room's (the recording went on, not restarted at seq 0)
//   node apps/game/e2e/continue-replay.ts   (screenshots: web/test-results/game/continue-replay-*.png; SKIP_BUILD=1 reuses .build/game-e2e)
import { topbarClick, oldArmies, pinned } from '@w40k/ui-kit/testing';
import { existsSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Browser, BrowserContext, BrowserContextOptions, Page } from 'playwright';
import { LegacyRelay } from '@w40k/net/test-support/legacy-relay';

type LogRow = { seq?: number; by?: number; action?: { type?: string } };
interface Win {
  __game?: {
    lines?: string[];
    app?: { replays: { list(): Promise<Array<{ id: string; results: number; gaps: number; status: string }>>; load(id: string): Promise<{ meta: { gaps: number; results: number }; entries: Array<{ kind: string; seq: number }>; initial: { __seq?: number } } | null> } };
    play?: { roomId?: string; cfg?: { mode?: string }; local?: { room?: { currentSeq: number; log?: LogRow[] } } | null; hosted?: { room?: { currentSeq: number } } | null };
  };
}

const here = fileURLToPath(new URL('.', import.meta.url));
const app = resolve(here, '..');
const web = resolve(app, '../..');
const out = join(web, 'test-results', 'game');
mkdirSync(out, { recursive: true });
const t0 = Date.now();
const say = (s: string): void => void process.stdout.write(`[${((Date.now() - t0) / 1000).toFixed(1)}s] ${s}\n`);
const results: Array<{ ok: boolean; what: string }> = [];
let logPage: Page | null = null;
const check = (ok: boolean, what: string): void => {
  results.push({ ok, what });
  say(`${ok ? 'PASS' : 'FAIL'} ${what}`);
  if (!ok && logPage) void logPage.evaluate(() => ((window as unknown as Win).__game?.lines ?? []).slice(-20).join('\n')).then((l: string) => say(`app log:\n${l}`), () => undefined);
};

const { build, preview } = (await import('vite')) as unknown as { build(c: unknown): Promise<unknown>; preview(c: unknown): Promise<{ resolvedUrls: { local: string[] }; close(): Promise<void> }> };
const outDir = join(web, '.build', 'game-e2e');
const configFile = join(app, 'vite.config.mjs');
process.env.VITE_W40K_TEST_HOOK = '1';
if (process.env.SKIP_BUILD !== '1') await build({ configFile, logLevel: 'warn', build: { outDir, emptyOutDir: true } });
const srv = await preview({ configFile, logLevel: 'warn', build: { outDir }, preview: { port: 0, host: '127.0.0.1', strictPort: false } });
const base = srv.resolvedUrls.local[0].replace(/\/$/, '') + (srv.resolvedUrls.local[0].endsWith('/game/') ? '' : '/game');
const relay = new LegacyRelay();
const relayUrl = `ws://127.0.0.1:${await relay.start()}`;
const { chromium, devices } = await import('playwright');
const exe = process.env.PW_CHROMIUM ?? (existsSync('/opt/pw-browsers/chromium') ? '/opt/pw-browsers/chromium' : undefined);
const browser: Browser = await chromium.launch(exe ? { executablePath: exe } : {});
const errors: string[] = [];
const shot = (page: Page, name: string): Promise<unknown> => page.screenshot({ path: join(out, `${name}.png`) });
const ready = (page: Page): Promise<unknown> => page.waitForSelector('body[data-ready="1"]', { timeout: 60000 });
const strip = async (page: Page, k: string): Promise<string> => (await page.locator('#net-strip').getAttribute(`data-${k}`)) ?? '';

async function open(name: string, ctxOpts: BrowserContextOptions): Promise<{ ctx: BrowserContext; page: Page }> {
  const ctx = await oldArmies(pinned(browser.newContext(ctxOpts)));
  const page = await ctx.newPage();
  page.on('pageerror', (e: Error) => errors.push(`${name}: ${String(e)}`));
  await page.goto(`${base}/`);
  await ready(page);
  // the relay, and the sync strip's state hash (Show sync details)
  await page.evaluate((url: string) => localStorage.setItem('w40k-game:settings', JSON.stringify({ ...JSON.parse(localStorage.getItem('w40k-game:settings') ?? '{}'), relayUrl: url, showNetDebug: true, lastSeenVersion: '999' })), relayUrl);
  await page.goto(`${base}/`);
  await ready(page);
  if (await page.locator('#btn-seen').count()) await page.click('#btn-seen');
  return { ctx, page };
}

async function confirmFormations(page: Page): Promise<boolean> {
  const form = page.locator('.uk-hud-prompt [data-uk-submit="assign"]');
  await form.waitFor({ state: 'visible', timeout: 20000 }).catch(() => undefined);
  if (!(await form.count())) return false;
  await form.click({ timeout: 5000 });
  await page.waitForTimeout(300);
  const problem = page.locator('.uk-hud-prompt [data-uk-problem]');
  const warlord = page.locator('.uk-hud-prompt select[data-uk-assign="warlord"]');
  if ((await problem.count()) && /Warlord/.test(String(await problem.textContent())) && (await warlord.count())) {
    const named = String(await problem.textContent()).match(/^(?:[A-Z_]+: )?(.+?) has /)?.[1] ?? '';
    const opts = await warlord.locator('option').evaluateAll((os) => (os as HTMLOptionElement[]).map((o) => ({ v: o.value, t: o.textContent ?? '' })));
    const pick = opts.find((o) => o.v !== '' && named !== '' && o.t.includes(named)) ?? opts.find((o) => o.v !== '');
    if (pick) {
      await warlord.selectOption(pick.v);
      await form.click({ timeout: 5000 });
    }
  }
  return true;
}

const view = (page: Page) => page.evaluate(() => {
  const pl = (window as unknown as Win).__game?.play;
  const room = pl?.local?.room ?? pl?.hosted?.room ?? null;
  return { roomId: String(pl?.roomId ?? ''), mode: String(pl?.cfg?.mode ?? ''), seq: room ? room.currentSeq : -1, log: (pl?.local?.room?.log ?? []).map((r) => ({ seq: Number(r.seq), by: Number(r.by), type: String(r.action?.type ?? '') })) };
});

try {
  const host = await open('desktop', { viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 });
  const d = host.page;
  logPage = d;
  await d.click('#btn-new');
  await d.waitForSelector('#btn-start', { timeout: 60000 });
  await d.selectOption('#mode', 'host');
  await d.click('#btn-start');
  await d.waitForSelector('#lobby-code', { timeout: 30000 });
  const invite = await d.inputValue('#invite-link');
  const phone = await open('phone', { ...devices['iPhone 13'] });
  const p = phone.page;
  await p.goto(invite.replace(/^https?:\/\/[^/]+/, base.replace(/\/game$/, '')));
  await ready(p);
  await p.waitForSelector('#game #board-host svg', { timeout: 60000 });
  await d.waitForFunction(() => !document.getElementById('lobby-panel'), null, { timeout: 15000 }).catch(() => undefined);
  check((await strip(p, 'mode')) === 'join', 'the phone joined the desktop\'s game');
  check(await confirmFormations(d), 'the host (P1) confirms its Battle Formations');
  for (let i = 0; i < 40 && (await strip(p, 'seq')) !== (await strip(d, 'seq')); i++) await d.waitForTimeout(200);
  const before = await view(d);
  await phone.ctx.close();
  await d.waitForSelector('#disconnect-dialog button[data-act="dc-ai"]:not([disabled])', { timeout: 20000 });
  await d.click('#disconnect-dialog button[data-act="dc-ai"]');
  await d.waitForFunction(() => document.querySelector('#net-strip')?.getAttribute('data-mode') === 'vs_ai', null, { timeout: 60000 }).catch(() => undefined);
  for (let i = 0; i < 200 && !(await view(d)).log.some((r) => r.by === 2 && r.type === 'CONFIRM_FORMATIONS'); i++) await d.waitForTimeout(300);
  await d.waitForTimeout(1500);
  const after = await view(d);
  check(after.mode === 'vs_ai' && after.roomId === before.roomId && after.log.length > 0 && after.log[0].seq === before.seq + 1 && after.log.some((r) => r.by === 2 && r.type === 'CONFIRM_FORMATIONS'),
    `continued in the same room vs AI (${after.roomId}, first result #${after.log[0]?.seq} after #${before.seq}; the AI confirmed P2's formations), now at #${after.seq}`);
  const roomHash = Number(String(await d.locator('#net-strip').textContent()).match(/hash (\d+)/)?.[1] ?? NaN);
  const roomSeq = Number(await strip(d, 'seq'));
  await shot(d, 'continue-replay-1-continued');
  // the recording: one row for the room, no gap, it covers the online part and the continued part
  await topbarClick(d, '#btn-menu');
  await d.waitForSelector('#menu #btn-replays', { timeout: 30000 });
  await d.waitForTimeout(800);
  const stored = await d.evaluate(async (id: string) => {
    const a = (window as unknown as Win).__game!.app!;
    const list = await a.replays.list();
    const r = await a.replays.load(id);
    return { rows: list.filter((m) => m.id === id).length, total: list.length, gaps: r?.meta.gaps ?? -1, results: r?.meta.results ?? -1, initialSeq: r?.initial.__seq ?? -1, lastSeq: r?.entries.at(-1)?.seq ?? -1, snapshots: (r?.entries ?? []).filter((e) => e.kind === 'snapshot').length };
  }, before.roomId);
  check(stored.rows === 1 && stored.total === 1, `Replays holds ONE recording of the room (${stored.rows} of ${stored.total})`);
  check(stored.gaps === 0 && stored.snapshots === 0 && stored.initialSeq === 0 && stored.lastSeq === roomSeq && stored.results === roomSeq,
    `the recording runs from seq 0 to the continued room's #${roomSeq} without a gap (initial #${stored.initialSeq}, last #${stored.lastSeq}, ${stored.results} results, ${stored.gaps} gaps, ${stored.snapshots} snapshot entries)`);
  await d.click('#btn-replays');
  await d.waitForSelector('#replays #replay-list', { timeout: 30000 });
  await d.locator(`#replays .replay-row[data-id="${before.roomId}"] [data-watch]`).click();
  await d.waitForSelector('#replay #replay-board svg', { timeout: 60000 });
  await d.keyboard.press('End');
  await d.waitForTimeout(400);
  const endHash = Number(await d.locator('#replay-board').getAttribute('data-hash'));
  await shot(d, 'continue-replay-2-replay-end');
  check(endHash === roomHash, `watching it to the end gives the continued room's state hash (${endHash} vs ${roomHash})`);
  check(errors.length === 0, `no page errors${errors.length ? `: ${errors.slice(0, 3).join(' | ')}` : ''}`);
  await host.ctx.close();
} finally {
  await browser.close();
  await srv.close();
  await relay.close();
}
const failed = results.filter((r) => !r.ok);
say(`${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length === 0 ? 0 : 1);
