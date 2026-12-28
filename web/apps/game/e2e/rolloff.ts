// The pre-battle deployment roll-off in the game app (Z4-7, Z4-9; Main.gd's roll-off dialog,
// RollOffPhase.gd). Real clicks, desktop:
//   1 hot-seat, seed SEED_HOT (default 5: Player 2 wins): both seats declare Battle Formations; the
//     roll-off is rolled from the board button; the winner's CHOOSE_DEPLOYMENT buttons are on the
//     screen of the winning seat (after the handoff cover when the winner is the other player), and
//     the choice is accepted
//   2 vs AI, seed SEED_AI (default 1: the AI wins): the roll-off dialog for the AI seat's step is on
//     the screen promptly after the roll-off phase starts (not ~30 s later), and the game reaches Deployment
//   node apps/game/e2e/rolloff.ts   (screenshots: web/test-results/game/rolloff-*.png; SKIP_BUILD=1 reuses .build/game-e2e)
import { existsSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Page } from 'playwright';
import { oldArmies } from '@w40k/ui-kit/testing';
import { Phase } from '@w40k/engine/state';

interface RoomView { log: Array<{ seq: number; by: number; action: { type?: string; choice?: string; player?: number } }>; openDecisions(): Array<{ kind: string; player: number }>; currentSeq: number; waitingOn(): number; state: { meta?: { phase?: number; active_player?: number; roll_off_winner?: number } } }
interface Win { __game?: { lines?: string[]; availableActions(): Array<{ type?: string; player?: number }>; play?: { local?: { room?: RoomView } } } }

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
const SEED_HOT = Number(process.env.SEED_HOT ?? 5);
const SEED_AI = Number(process.env.SEED_AI ?? 1);

const { build, preview } = (await import('vite')) as unknown as { build(c: unknown): Promise<unknown>; preview(c: unknown): Promise<{ resolvedUrls: { local: string[] }; close(): Promise<void> }> };
const outDir = join(web, '.build', 'game-e2e');
const configFile = join(app, 'vite.config.mjs');
process.env.VITE_W40K_TEST_HOOK = '1'; // a test build: main.ts installs window.__game (release builds leave it out, AI4 be38c4e7b)
if (process.env.SKIP_BUILD !== '1') await build({ configFile, logLevel: 'warn', build: { outDir, emptyOutDir: true } });
const srv = await preview({ configFile, logLevel: 'warn', build: { outDir }, preview: { port: 0, host: '127.0.0.1', strictPort: false } });
const base = srv.resolvedUrls.local[0].replace(/\/$/, '') + (srv.resolvedUrls.local[0].endsWith('/game/') ? '' : '/game');
const { chromium } = await import('playwright');
const exe = process.env.PW_CHROMIUM ?? (existsSync('/opt/pw-browsers/chromium') ? '/opt/pw-browsers/chromium' : undefined);
const browser = await chromium.launch(exe ? { executablePath: exe } : {});
const errors: string[] = [];
const shot = (page: Page, name: string): Promise<unknown> => page.screenshot({ path: join(out, `${name}.png`) });
const ready = (page: Page): Promise<unknown> => page.waitForSelector('body[data-ready="1"]', { timeout: 60000 });
const room = (page: Page) => page.evaluate(() => {
  const r = (window as unknown as Win).__game?.play?.local?.room;
  return r ? { seq: r.currentSeq, phase: Number(r.state.meta?.phase ?? -1), active: Number(r.state.meta?.active_player ?? 0), winner: Number(r.state.meta?.roll_off_winner ?? 0), waiting: r.waitingOn(), log: r.log.map((e) => ({ by: e.by, type: String(e.action.type ?? ''), choice: e.action.choice })) } : null;
});
const seatShown = async (page: Page): Promise<string> => (await page.locator('#net-strip').getAttribute('data-seat')) ?? '';

async function newGame(page: Page, mode: string, seed: number, p2Army = ''): Promise<void> {
  await page.goto(`${base}/`);
  await ready(page);
  if (await page.locator('#btn-seen').count()) await page.click('#btn-seen');
  await page.click('#btn-new');
  await page.waitForSelector('#btn-start', { timeout: 60000 });
  await page.selectOption('#mode', mode);
  await page.fill('#seed', String(seed));
  if (p2Army !== '') await page.selectOption('#p2-army', p2Army);
  await page.click('#btn-start');
  await page.waitForSelector('#game #board-host svg', { timeout: 60000 });
  await page.waitForFunction(() => Number(document.getElementById('net-strip')?.dataset.seq) >= 1, null, { timeout: 30000 });
}

/** Battle Formations for whichever seat is on screen (Confirm Formations; a Warlord pick when refused), handoffs taken, until the phase is past FORMATIONS. */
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
        // the refusal names the character that must be Warlord ("<X> has Supreme Commander and must be your Warlord")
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

try {
  // ── 1 hot-seat: the roll-off winner's choice is on the winner's screen ───────────────────────────
  {
    const { page } = await oldArmies(browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 })).then(async (c) => ({ page: await c.newPage() }));
    page.on('pageerror', (e: Error) => errors.push(`hot-seat: ${String(e)}`));
    await newGame(page, 'hotseat', SEED_HOT);
    await passFormations(page);
    let r = await room(page);
    if (r?.phase !== Phase.ROLL_OFF) {
      await shot(page, 'rolloff-0-stuck');
      say(`stuck: prompt "${String(await page.locator('.uk-hud-prompt').textContent().catch(() => '')).replace(/\s+/g, ' ').slice(0, 300)}" log ${JSON.stringify(r?.log.slice(-5))} waiting P${r?.waiting} shown P${await seatShown(page)}`);
      say(await page.evaluate(() => ((window as unknown as Win).__game?.lines ?? []).slice(-12).join('\n')));
    }
    check(r?.phase === Phase.ROLL_OFF, `hot-seat seed ${SEED_HOT}: Battle Formations done, the deployment roll-off starts (phase ${r?.phase})`);
    if (await page.locator('#handoff button').count()) await page.click('#handoff button');
    const roll = page.locator('button[data-action-type="ROLL_OFF_DEPLOYMENT"]:not([disabled])').first();
    await roll.waitFor({ state: 'visible', timeout: 10000 }).catch(() => undefined);
    const rollSeat = await seatShown(page);
    check((await roll.count()) > 0, `the roll-off button is on the screen of the seat the game waits on (P${rollSeat}, waiting P${r?.waiting})`);
    await shot(page, 'rolloff-1-hotseat-roll');
    await roll.click({ timeout: 5000 }).catch(() => undefined);
    // a tie is re-rolled from the same button
    for (let i = 0; i < 6; i++) {
      await page.waitForTimeout(300);
      r = await room(page);
      if ((r?.winner ?? 0) > 0) break;
      if (await page.locator('#handoff button').count()) await page.click('#handoff button');
      await page.locator('button[data-action-type="ROLL_OFF_DEPLOYMENT"]:not([disabled])').first().click({ timeout: 3000 }).catch(() => undefined);
    }
    r = await room(page);
    const winner = r?.winner ?? 0;
    say(`roll-off winner P${winner}; waiting on P${r?.waiting}; shown P${await seatShown(page)}; cover ${await page.locator('#handoff').count()}`);
    let covered = false;
    if (await page.locator('#handoff button').count()) {
      covered = true;
      await shot(page, 'rolloff-2-hotseat-handoff');
      await page.click('#handoff button');
    }
    const choose = page.locator('button[data-action-type="CHOOSE_DEPLOYMENT"]:not([disabled])');
    await choose.first().waitFor({ state: 'visible', timeout: 10000 }).catch(() => undefined);
    const shown = await seatShown(page);
    const n = await choose.count();
    await shot(page, 'rolloff-3-hotseat-choose');
    check(winner > 0 && r?.waiting === winner && shown === String(winner) && n === 2,
      `hot-seat: Player ${winner} won; the room waits on P${r?.waiting}, the screen shows P${shown}${covered ? ' after the handoff cover' : ''} with ${n} CHOOSE_DEPLOYMENT buttons (Deploy first / second)`);
    await choose.first().click({ timeout: 5000 }).catch(() => undefined);
    await page.waitForTimeout(500);
    r = await room(page);
    const chose = r?.log.find((e) => e.type === 'CHOOSE_DEPLOYMENT');
    check(chose !== undefined && chose.by === winner && r!.phase !== Phase.ROLL_OFF, `the winner's choice is accepted (P${chose?.by} ${chose?.choice}; phase ${r?.phase})`);
    await page.context().close();
  }

  // ── 2 vs AI: the AI seat's roll-off dialog shows promptly ─────────────────────────────────────────
  {
    const { page } = await oldArmies(browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 })).then(async (c) => ({ page: await c.newPage() }));
    page.on('pageerror', (e: Error) => errors.push(`vs AI: ${String(e)}`));
    await newGame(page, 'vs_ai', SEED_AI, process.env.AI_ARMY ?? '');
    const tNew = Date.now();
    await passFormations(page);
    const tConfirmed = Date.now();
    await page.waitForFunction((p: number) => Number((window as unknown as Win).__game?.play?.local?.room?.state.meta?.phase) === p, Phase.ROLL_OFF, { timeout: 60000 }).catch(() => undefined);
    const tStart = Date.now();
    say(`vs AI: board -> human formations confirmed ${tConfirmed - tNew} ms; -> roll-off phase ${tStart - tConfirmed} ms`);
    const steps: string[] = [];
    let slowest = 0;
    for (let i = 0; i < 12; i++) {
      const r = await room(page);
      if (r === null || (r.phase !== Phase.ROLL_OFF && r.phase !== Phase.FIRST_TURN_ROLLOFF)) break;
      const t = Date.now();
      // the next roll-off control: the AI seat's dialog or the human's own board button
      const ctl = page.locator('#rolloff-ai button[data-act="rolloff-ai"], button[data-action-type="ROLL_OFF_DEPLOYMENT"]:not([disabled]), button[data-action-type="CHOOSE_DEPLOYMENT"]:not([disabled])').first();
      const ok = await ctl.waitFor({ state: 'visible', timeout: 45000 }).then(() => true, () => false);
      const waited = Date.now() - t;
      slowest = Math.max(slowest, waited);
      if (!ok) {
        steps.push(`nothing to press after ${waited} ms`);
        break;
      }
      const dlg = (await page.locator('#rolloff-ai').count()) ? await page.locator('#rolloff-ai').getAttribute('data-type') : null;
      steps.push(`${dlg ? `AI dialog ${dlg}` : String(await ctl.getAttribute('data-action-type'))} after ${waited} ms`);
      if (i === 0) await shot(page, 'rolloff-4-vs-ai-first-step');
      await ctl.click({ timeout: 3000 }).catch(() => undefined);
      await page.waitForTimeout(150);
    }
    const r = await room(page);
    say(`vs AI roll-off steps: ${steps.join(' > ')} (total ${Date.now() - tStart} ms)`);
    check(r !== null && r.phase !== Phase.ROLL_OFF && slowest < 5000, `vs AI seed ${SEED_AI}: every roll-off step is on screen within 5 s (slowest ${slowest} ms; now phase ${r?.phase}, winner P${r?.winner})`);
    await page.context().close();
  }
  check(errors.length === 0, `no page errors${errors.length ? `: ${errors.slice(0, 3).join(' | ')}` : ''}`);
} finally {
  await browser.close();
  await srv.close();
}
const failed = results.filter((r) => !r.ok);
say(`${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length === 0 ? 0 : 1);
