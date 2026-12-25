// Wave 12 batch B — the game app's player features (Orks + Custodes parity audit, "Player features"), by real key
// presses / taps on desktop and iPhone 13 (production build), each with a screenshot of its effect:
//   1 VP Timeline (Main.gd T-099): after P1's first turn scores its primary, V (desktop) or a tap on the score chip's
//     "N VP" (phone) shows "R1 P1 +N <reason>" and the totals; V / the hint closes it; Shift+V never opens
//     it (GODOT DEFECT Y5-UI-V: the board's rotate_board under the fixed profile)
//   node apps/game/e2e/player-features.ts   (screenshots: web/test-results/game/player-features-*.png;
//   BASE_URL=<a running game-test app server> skips the build; ONLY=<step ids, comma-separated> runs those steps)
import { existsSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Page } from 'playwright';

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
const only = new Set((process.env.ONLY ?? '').split(',').filter((x) => x !== ''));
const want = (id: string): boolean => only.size === 0 || only.has(id);

let srv: { url: string; close(): Promise<void> };
if (process.env.BASE_URL) srv = { url: process.env.BASE_URL, close: async () => undefined };
else {
  const hostServer = new URL('../../../packages/game-test/scripts/host-server.ts', import.meta.url).href;
  const { startAppServer } = (await import(hostServer)) as { startAppServer(): Promise<{ url: string; close(): Promise<void> }> };
  srv = await startAppServer();
}
const { chromium, devices } = await import('playwright');
const exe = process.env.PW_CHROMIUM ?? (existsSync('/opt/pw-browsers/chromium') ? '/opt/pw-browsers/chromium' : undefined);
const browser = await chromium.launch(exe ? { executablePath: exe } : {});

const takeHandoff = async (page: Page): Promise<void> => {
  if (await page.locator('#handoff button').count()) await page.click('#handoff button');
};
const scenario = async (page: Page, id: string): Promise<void> => {
  await page.goto(`${srv.url}?scenario=${id}`);
  await page.waitForSelector('#app[data-ready="true"]', { timeout: 120000 });
  await page.waitForSelector('#game #board-host svg', { timeout: 60000 });
  await takeHandoff(page);
};
/**
 * Set-up only (not the feature under test): play the game on with the phases' own End / decline offers through the
 * same pipeline the UI uses (__game.dispatch) until `until(state)` holds; returns the steps taken.
 */
const playOn = (page: Page, until: string, max = 200): Promise<{ steps: number; note: string }> =>
  page.evaluate(
    ({ until, max }) => {
      const g = (window as unknown as { __game: { getState(): Dict; availableActions(): Dict[]; dispatch(a: Dict): { success: boolean; error?: string } } }).__game;
      const done = new Function('st', `return (${until});`) as (st: Dict) => boolean;
      for (let i = 0; i < max; i++) {
        const st = g.getState() as { meta: Dict };
        if (done(st)) return { steps: i, note: 'ok' };
        const acts = g.availableActions();
        const pick = acts.find((a) => /^DECLINE|^SKIP_|^PASS/.test(String(a.type))) ?? acts.find((a) => /^END_/.test(String(a.type)));
        if (!pick) return { steps: i, note: `stuck at r${String(st.meta.battle_round)} phase ${String(st.meta.phase)}: ${acts.map((a) => String(a.type)).slice(0, 8).join(',')}` };
        const r = g.dispatch({ ...pick, player: pick.player ?? st.meta.active_player });
        if (!r.success) return { steps: i, note: `refused ${String(pick.type)}: ${String(r.error)}` };
      }
      return { steps: max, note: 'max steps' };
    },
    { until, max },
  );

async function run(name: string, ctxOpts: Dict, phone: boolean): Promise<void> {
  const ctx = await browser.newContext(ctxOpts);
  const page = await ctx.newPage();
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => {
    if (m.type() === 'error' && !/WebSocket|favicon|Failed to load resource/.test(m.text())) errors.push(m.text());
  });
  const shot = (step: string) => page.screenshot({ path: join(out, `player-features-${name}-${step}.png`) });

  // ── 1 VP Timeline ────────────────────────────────────────────────────
  if (want('1')) {
    await scenario(page, 'movement_lock_mode');
    const set = await playOn(page, "Number(st.players?.['1']?.primary_vp ?? 0) + Number(st.players?.['2']?.primary_vp ?? 0) > 0");
    check(set.note === 'ok', `${name} 1: set-up — P1's turn played on to its first primary VP (${set.steps} steps, ${set.note})`);
    await takeHandoff(page);
    const panel = page.locator('.uk-vp-timeline');
    if (!phone) {
      await page.keyboard.press('Shift+V');
      check(!(await panel.isVisible()), `${name} 1: Shift+V does not open the VP Timeline`);
      await page.keyboard.press('v');
    } else {
      // the phone has no V: the score chip's "N VP" opens it (always on screen, whatever prompt is up)
      await page.locator('.uk-phase-bar .uk-score[data-uk-player="1"] [data-uk-vpt-open]').click();
    }
    await panel.waitFor({ state: 'visible', timeout: 5000 }).catch(() => undefined);
    const rows = await panel.locator('.uk-vpt-row').allInnerTexts();
    const totals = (await panel.locator('[data-uk-vpt-totals]').innerText().catch(() => '')).trim();
    const vp = await page.evaluate(() => {
      const st = (window as unknown as { __game: { getState(): { players: { [p: string]: { primary_vp?: number } } } } }).__game.getState();
      return [Number(st.players['1']?.primary_vp ?? 0), Number(st.players['2']?.primary_vp ?? 0)];
    });
    const first = (rows[0] ?? '').replace(/\s+/g, ' ').trim();
    check(rows.length >= 1 && /^R1 P1 \+\d+ \S/.test(first) && totals === `Totals — P1: ${vp[0]}   P2: ${vp[1]}`, `${name} 1: ${phone ? 'a tap on the VP chip' : 'V'} shows the VP Timeline: "${first}", "${totals}" (game: P1 ${vp[0]}, P2 ${vp[1]} primary VP)`);
    await shot('1-vp-timeline');
    if (phone) await panel.locator('[data-uk-vpt-close]').click();
    else await page.keyboard.press('v');
    await page.waitForTimeout(150);
    check(!(await panel.isVisible()), `${name} 1: ${phone ? 'a tap on "Press V to close"' : 'V again'} closes it`);
  }

  check(errors.length === 0, `${name}: no page errors${errors.length ? `: ${errors.slice(0, 3).join(' | ')}` : ''}`);
  await ctx.close();
}

try {
  await run('desktop', { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 }, false);
  await run('phone', { ...devices['iPhone 13'] }, true);
} catch (e) {
  check(false, `crashed: ${e instanceof Error ? e.stack ?? e.message : String(e)}`);
} finally {
  await browser.close();
  await srv.close();
}
const failed = results.filter((r) => !r.ok).length;
say(`${results.length - failed}/${results.length} passed; screenshots in ${out}`);
process.exit(failed === 0 ? 0 : 1);
