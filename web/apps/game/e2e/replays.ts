// Replays in the game app (Godot MainMenu replay browser + ReplayManager + ReplayUI; plan Phase 5 row 8).
// Real clicks, Chromium desktop (1280x800) and iPhone 13:
//   1 a hot-seat game is played through Battle Formations and the deployment roll-off; back at the
//     menu, Replays lists it (Godot's row: "<P1> vs <P2>", date, round, score, events) and Watch opens
//     the viewer on the game's own board: step 0 is the initial state; |◀ ◀ ▶ ▶| ▶▶| step, the keys
//     (Right / Left / End / Home), Play at 4x advances on its own and stops at the end, S cycles the
//     speed 1x -> 2x -> 4x -> 0.5x; the board is read-only; the last step's state hash is the room's at
//     the end of the game; Esc exits to the list; ✕ deletes the replay
//   2 Open a recording file: R1's g207 parity bundle (.json.gz) plays from FORMATIONS; its last step's
//     state hash is Godot's recorded state_hash_after of the last action
//   node apps/game/e2e/replays.ts   (screenshots: web/test-results/game/replays-*.png; SKIP_BUILD=1 reuses .build/game-e2e)
import { topbarClick, oldArmies, pinned } from '@w40k/ui-kit/testing';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import type { Browser, Page } from 'playwright';
import { Phase } from '@w40k/engine/state';
import { parseGodotJson } from '@w40k/engine/state';

interface RoomView { currentSeq: number; state: { meta?: { phase?: number } } }
interface Win { __game?: { lines?: string[]; play?: { local?: { room?: RoomView } } } }

const here = fileURLToPath(new URL('.', import.meta.url));
const app = resolve(here, '..');
const web = resolve(app, '../..');
const out = join(web, 'test-results', 'game');
mkdirSync(out, { recursive: true });
const t0 = Date.now();
const say = (s: string): void => void process.stdout.write(`[${((Date.now() - t0) / 1000).toFixed(1)}s] ${s}\n`);
const results: Array<{ ok: boolean; what: string }> = [];
const check = (ok: boolean, what: string): void => {
  results.push({ ok, what });
  say(`${ok ? 'PASS' : 'FAIL'} ${what}`);
};
const BUNDLE = join(web, 'packages/engine/test/fixtures/replay-coverage/g207_ovc_disruption_vs_purge_the_foe_1_5207.json.gz');
const bundle = parseGodotJson(gunzipSync(readFileSync(BUNDLE)).toString('utf8')) as { actions: Array<{ action: { type: string }; state_hash_after: number }> };
const bundleLastHash = Number(bundle.actions[bundle.actions.length - 1].state_hash_after);

const { build, preview } = (await import('vite')) as unknown as { build(c: unknown): Promise<unknown>; preview(c: unknown): Promise<{ resolvedUrls: { local: string[] }; close(): Promise<void> }> };
const outDir = join(web, '.build', 'game-e2e');
const configFile = join(app, 'vite.config.mjs');
process.env.VITE_W40K_TEST_HOOK = '1';
if (process.env.SKIP_BUILD !== '1') await build({ configFile, logLevel: 'warn', build: { outDir, emptyOutDir: true } });
const srv = await preview({ configFile, logLevel: 'warn', build: { outDir }, preview: { port: 0, host: '127.0.0.1', strictPort: false } });
const base = srv.resolvedUrls.local[0].replace(/\/$/, '') + (srv.resolvedUrls.local[0].endsWith('/game/') ? '' : '/game');
const { chromium, devices } = await import('playwright');
const exe = process.env.PW_CHROMIUM ?? (existsSync('/opt/pw-browsers/chromium') ? '/opt/pw-browsers/chromium' : undefined);
const browser: Browser = await chromium.launch(exe ? { executablePath: exe } : {});
const errors: string[] = [];
const shot = (page: Page, name: string): Promise<unknown> => page.screenshot({ path: join(out, `${name}.png`) });
const ready = (page: Page): Promise<unknown> => page.waitForSelector('body[data-ready="1"]', { timeout: 60000 });
const room = (page: Page) => page.evaluate(() => {
  const r = (window as unknown as Win).__game?.play?.local?.room;
  return r ? { seq: r.currentSeq, phase: Number(r.state.meta?.phase ?? -1) } : null;
});
const step = async (page: Page): Promise<number> => Number(await page.locator('#replay-board').getAttribute('data-step'));
const hashShown = async (page: Page): Promise<number> => Number(await page.locator('#replay-board').getAttribute('data-hash'));
const pos = async (page: Page): Promise<string> => String(await page.locator('#rp-pos').textContent());

async function newGame(page: Page): Promise<void> {
  await page.goto(`${base}/`);
  await ready(page);
  // the sync strip's state hash (Settings: Show sync details) is the room's: the replay's last step must equal it
  await page.evaluate(() => localStorage.setItem('w40k-game:settings', JSON.stringify({ ...JSON.parse(localStorage.getItem('w40k-game:settings') ?? '{}'), showNetDebug: true, hotseatHandoff: false })));
  await page.goto(`${base}/`);
  await ready(page);
  if (await page.locator('#btn-seen').count()) await page.click('#btn-seen');
  await page.click('#btn-new');
  await page.waitForSelector('#btn-start', { timeout: 60000 });
  await page.selectOption('#mode', 'hotseat');
  await page.fill('#seed', '5');
  await page.click('#btn-start');
  await page.waitForSelector('#game #board-host svg', { timeout: 60000 });
  await page.waitForFunction(() => Number(document.getElementById('net-strip')?.dataset.seq) >= 1, null, { timeout: 30000 });
}

/** Battle Formations for whichever seat is on screen (Confirm Formations; a Warlord pick when refused), until past FORMATIONS (as e2e/rolloff.ts). */
async function passFormations(page: Page): Promise<void> {
  for (let i = 0; i < 40; i++) {
    const r = await room(page);
    if (r !== null && r.phase !== Phase.FORMATIONS) return;
    if (await page.locator('#handoff button').count()) {
      await page.click('#handoff button');
      continue;
    }
    const form = page.locator('.uk-hud-prompt [data-uk-submit="assign"]');
    if (await form.count()) {
      const warlord = page.locator('.uk-hud-prompt select[data-uk-assign="warlord"]');
      const problem = (await page.locator('.uk-hud-prompt [data-uk-problem]').count()) ? String(await page.locator('.uk-hud-prompt [data-uk-problem]').textContent()) : '';
      if (/Warlord/.test(problem) && (await warlord.count())) {
        const named = problem.match(/^(?:[A-Z_]+: )?(.+?) has /)?.[1] ?? '';
        const opts = await warlord.locator('option').evaluateAll((os) => (os as HTMLOptionElement[]).map((o) => ({ v: o.value, t: o.textContent ?? '' })));
        const pick = opts.find((o) => o.v !== '' && named !== '' && o.t.includes(named)) ?? opts.find((o) => o.v !== '');
        if (pick) await warlord.selectOption(pick.v);
      }
      await form.click({ timeout: 5000 }).catch(() => undefined);
    }
    await page.waitForTimeout(250);
  }
}

/** Roll off for deployment (re-rolls a tie) and take the winner's first choice. */
async function rollOff(page: Page): Promise<void> {
  for (let i = 0; i < 8; i++) {
    const r = await room(page);
    if (r === null || r.phase !== Phase.ROLL_OFF) return;
    if (await page.locator('#handoff button').count()) await page.click('#handoff button');
    const ctl = page.locator('button[data-action-type="ROLL_OFF_DEPLOYMENT"]:not([disabled]), button[data-action-type="CHOOSE_DEPLOYMENT"]:not([disabled])').first();
    await ctl.waitFor({ state: 'visible', timeout: 10000 }).catch(() => undefined);
    await ctl.click({ timeout: 3000 }).catch(() => undefined);
    await page.waitForTimeout(300);
  }
}

async function openReplays(page: Page): Promise<void> {
  await page.click('#btn-replays');
  await page.waitForSelector('#replays #replay-list', { timeout: 30000 });
}

async function desktop(): Promise<void> {
  const ctx = await oldArmies(pinned(browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 })));
  const page = await ctx.newPage();
  page.on('pageerror', (e: Error) => errors.push(`desktop: ${String(e)}`));
  await newGame(page);
  await passFormations(page);
  await rollOff(page);
  await page.waitForTimeout(600);
  const r = await room(page);
  const strip = String(await page.locator('#net-strip').textContent());
  const roomHash = Number(strip.match(/hash (\d+)/)?.[1] ?? NaN);
  say(`game: seq ${r?.seq}, phase ${r?.phase}; strip "${strip}"`);
  check((r?.seq ?? 0) >= 4 && Number.isFinite(roomHash), `a hot-seat game played through Battle Formations and the roll-off (seq ${r?.seq}, phase ${r?.phase}, room hash ${roomHash})`);
  // back to the menu (the game is saved: replay flushed on close)
  await topbarClick(page, '#btn-menu');
  await page.waitForSelector('#menu #btn-replays', { timeout: 30000 });
  await page.waitForTimeout(500);
  await openReplays(page);
  const rows = page.locator('#replays .replay-row');
  const rowText = String(await rows.first().textContent()).replace(/\s+/g, ' ').trim();
  await shot(page, 'replays-desktop-1-list');
  check((await rows.count()) === 1 && / vs /.test(rowText) && /events/.test(rowText) && /Score: \d+-\d+/.test(rowText), `Replays lists the game (Godot's row): "${rowText}"`);

  await rows.first().locator('[data-watch]').click();
  await page.waitForSelector('#replay #replay-board svg', { timeout: 60000 });
  const total = Number((await pos(page)).split('/')[1]) - 1;
  check((await step(page)) === 0 && /Initial state/.test(String(await page.locator('#rp-event').textContent())) && (await page.locator('#rp-back').isDisabled()), `Watch opens the viewer at the initial state on the game's board (${await pos(page)}, |◀ / ◀ disabled)`);
  await shot(page, 'replays-desktop-2-viewer-start');

  await page.click('#rp-fwd');
  const ev1 = String(await page.locator('#rp-event').textContent());
  check((await step(page)) === 1 && /^P[12]: /.test(ev1) && /Phase/.test(String(await page.locator('#rp-phase').textContent())), `▶| steps forward: "${ev1}" (${await page.locator('#rp-phase').textContent()})`);
  await page.keyboard.press('ArrowRight');
  const ev2 = String(await page.locator('#rp-event').textContent());
  const ev2p = await page.locator('#rp-event').getAttribute('data-player');
  check((await step(page)) === 2 && ev2.slice(1, 2) === ev2p && /turn/.test(String(await page.locator('#replay .uk-bar-turn').textContent())) && !/you/.test(String(await page.locator('#replay .uk-scores').textContent())), `Right arrow steps forward ("${ev2}" coloured as P${ev2p}; the HUD has no "you": "${await page.locator('#replay .uk-bar-turn').textContent()}")`);
  await page.keyboard.press('ArrowLeft');
  check((await step(page)) === 1, 'Left arrow steps back');
  await page.click('#rp-back');
  check((await step(page)) === 0, '◀ steps back');

  // the board is read-only: no action button is enabled, a click does not change the replay
  const enabledActions = await page.locator('#replay [data-action-type]:visible, #replay [data-uk-action]:visible').count();
  const seqBefore = await step(page);
  const prompts = await page.locator('#replay .uk-hud-prompt:visible').count();
  await page.locator('#replay-board svg').first().click({ position: { x: 200, y: 200 } }).catch(() => undefined);
  check(enabledActions === 0 && prompts === 0 && (await step(page)) === seqBefore, `the board is read-only while watching (${enabledActions} action button(s), ${prompts} prompt(s) shown; a board click changes nothing)`);

  // play at 4x: advances on its own and stops at the end
  await page.click('#rp-speed');
  check(String(await page.locator('#rp-speed').textContent()) === '2x', 'the speed button cycles 1x -> 2x');
  await page.keyboard.press('s');
  check(String(await page.locator('#rp-speed').textContent()) === '4x', 'S cycles 2x -> 4x');
  await page.click('#rp-play');
  check(String(await page.locator('#rp-play').textContent()) === '❚❚', 'Play shows Pause while playing');
  await page.waitForTimeout(900);
  const mid = await step(page);
  await shot(page, 'replays-desktop-3-viewer-playing');
  check(mid > 0, `playback advances on its own at 4x (step ${mid} / ${total} after 0.9 s)`);
  await page.waitForFunction((n: number) => Number(document.getElementById('replay-board')?.dataset.step) === n, total, { timeout: 30000 }).catch(() => undefined);
  await page.waitForTimeout(200);
  check((await step(page)) === total && String(await page.locator('#rp-play').textContent()) === '▶' && (await page.locator('#rp-fwd').isDisabled()), `playback stops at the end (${await pos(page)})`);
  const endHash = await hashShown(page);
  await shot(page, 'replays-desktop-4-viewer-end');
  check(endHash === roomHash, `the last step's state hash is the room's at the end of the game (${endHash} vs ${roomHash})`);
  await page.keyboard.press('Home');
  check((await step(page)) === 0, 'Home jumps to the start');
  await page.keyboard.press('End');
  check((await step(page)) === total, 'End jumps to the end');
  await page.click('#rp-start');
  check((await step(page)) === 0, '|◀ jumps to the start');
  await page.click('#rp-end');
  check((await step(page)) === total, '▶▶| jumps to the end');
  // the timeline: a drag ends -> jump
  await page.locator('#rp-timeline').fill('1');
  await page.locator('#rp-timeline').dispatchEvent('change');
  check((await step(page)) === 1, 'the timeline jumps to the dragged position');
  await page.keyboard.press('Escape');
  await page.waitForSelector('#replays #replay-list', { timeout: 30000 });
  check(true, 'Esc exits the viewer to the replay list');

  // App.watchReplay (the Battle Simulator's "Watch game k"): a StoredReplay handed in by code, not from the list;
  // Esc goes to the caller's onExit (here: the main menu)
  await page.evaluate(async () => {
    type A = { replays: { list(): Promise<Array<{ id: string }>>; load(id: string): Promise<Record<string, unknown> | null> }; watchReplay(r: unknown, o: { onExit(): void }): Promise<void>; menu(): void };
    const g = (window as unknown as { __game: { app: A } }).__game.app;
    const r = await g.replays.load((await g.replays.list())[0].id);
    const sim = { ...r, meta: { ...(r!.meta as object), id: 'sim-1', mode: 'plan_sim', label: 'Simulator game 1 · seed 1000' } };
    (window as unknown as { __exited?: boolean }).__exited = false;
    await g.watchReplay(sim, { onExit: () => { (window as unknown as { __exited?: boolean }).__exited = true; g.menu(); } });
  });
  await page.waitForSelector('#replay #replay-board svg', { timeout: 60000 });
  const wTotal = Number((await pos(page)).split('/')[1]) - 1;
  await page.keyboard.press('End');
  const wHash = await hashShown(page);
  check(wTotal === total && (await step(page)) === total && wHash === roomHash, `App.watchReplay plays a handed-in recording to the same end (${wTotal} steps, hash ${wHash} vs room ${roomHash})`);
  await page.keyboard.press('Escape');
  await page.waitForSelector('#menu #btn-replays', { timeout: 30000 }).catch(() => undefined);
  const exited = await page.evaluate(() => (window as unknown as { __exited?: boolean }).__exited === true);
  const listed = await page.evaluate(async () => (await (window as unknown as { __game: { app: { replays: { list(): Promise<unknown[]> } } } }).__game.app.replays.list()).length);
  check(exited && (await page.locator('#menu #btn-replays').count()) === 1 && listed === 1, `Esc goes to the caller's onExit (menu shown: ${exited}); the watched recording is not stored (${listed} replay listed)`);
  await openReplays(page);

  // a recording file (R1's parity bundle)
  await page.setInputFiles('#replay-file', BUNDLE);
  await page.waitForSelector('#replay #replay-board svg', { timeout: 90000 });
  const title = String(await page.locator('#rp-title').textContent());
  await page.click('#rp-fwd');
  const phase = String(await page.locator('#rp-phase').textContent());
  await shot(page, 'replays-desktop-5-bundle-start');
  check(/g207/.test(title) && /Formations Phase/.test(phase), `Open a recording file: g207 (.json.gz) plays from FORMATIONS ("${title}", ${phase}, ${await pos(page)})`);
  await page.click('#rp-end');
  const bHash = await hashShown(page);
  await shot(page, 'replays-desktop-6-bundle-end');
  check(bHash === bundleLastHash, `the bundle's last step hashes as Godot recorded (${bHash} vs state_hash_after ${bundleLastHash})`);
  await page.click('#rp-exit');
  await page.waitForSelector('#replays #replay-list', { timeout: 30000 });

  // delete
  await page.locator('#replays .replay-row [data-delete]').first().click();
  await page.waitForSelector('#no-replays', { timeout: 30000 });
  check((await page.locator('#replays .replay-row').count()) === 0, '✕ deletes the replay');
  await ctx.close();
}

async function phone(): Promise<void> {
  const ctx = await oldArmies(pinned(browser.newContext({ ...devices['iPhone 13'] })));
  const page = await ctx.newPage();
  page.on('pageerror', (e: Error) => errors.push(`phone: ${String(e)}`));
  await newGame(page);
  await passFormations(page);
  await topbarClick(page, '#btn-menu');
  await page.waitForSelector('#menu #btn-replays', { timeout: 30000 });
  await page.waitForTimeout(500);
  await openReplays(page);
  await shot(page, 'replays-phone-1-list');
  check((await page.locator('#replays .replay-row').count()) === 1, 'phone: Replays lists the game');
  await page.locator('#replays .replay-row [data-watch]').first().tap();
  await page.waitForSelector('#replay #replay-board svg', { timeout: 60000 });
  await page.locator('#rp-fwd').tap();
  await page.locator('#rp-fwd').tap();
  const s2 = await step(page);
  const bar = await page.locator('#replay-bar').boundingBox();
  const vp = page.viewportSize()!;
  await shot(page, 'replays-phone-2-viewer');
  check(s2 === 2 && bar !== null && bar.y + bar.height <= vp.height + 1 && bar.width <= vp.width + 1, `phone: the viewer steps by taps and its bar fits the screen (step ${s2}, bar ${JSON.stringify(bar)})`);
  await page.locator('#rp-exit').tap();
  await page.waitForSelector('#replays #replay-list', { timeout: 30000 });
  await page.setInputFiles('#replay-file', BUNDLE);
  await page.waitForSelector('#replay #replay-board svg', { timeout: 90000 });
  await page.locator('#rp-end').tap();
  const bHash = await hashShown(page);
  await shot(page, 'replays-phone-3-bundle-end');
  check(bHash === bundleLastHash, `phone: the g207 bundle plays to Godot's final hash (${bHash})`);
  await ctx.close();
}

try {
  await desktop();
  await phone();
  check(errors.length === 0, `no page errors${errors.length ? `: ${errors.slice(0, 3).join(' | ')}` : ''}`);
} finally {
  await browser.close();
  await srv.close();
}
const failed = results.filter((r) => !r.ok);
say(`${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length === 0 ? 0 : 1);
