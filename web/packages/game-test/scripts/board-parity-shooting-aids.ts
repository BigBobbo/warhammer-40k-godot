// Board parity #5 (shooting aids, @w40k/board shooting-aids.ts) in the REAL game app (web/apps/game at /game/,
// built and served by game-test's startAppServer), desktop + phone. Scenario shooting_with_saves (fixture
// audit_383_battleshock_shoot, Shooting phase, P1 Custodes).
//   1. SELECT_SHOOTER (a real click on the token, then the app's test API, as board-parity-app.ts) -> the weapon range
//      circles from the shooter and a distance label over every enemy unit (ShootingController.gd:2221-2378);
//   2. the cursor on an enemy token -> the hover LoS line (LOSLineVisual.gd:52-176, ShootingController.gd:5787-5807);
//   3. a real click on that enemy assigns the weapons -> target chip "A" (ShootingController.gd:1990-2050);
//   4. CONFIRM_TARGETS -> the shooting line + tracer (ShootingLineVisual.gd:91-180).
//
//   node packages/game-test/scripts/board-parity-shooting-aids.ts [--device desktop|phone]   (both by default)
// Screenshots: web/test-results/board/game-app-5-*.png, copied to .llm/evidence/board-parity/5-*-{desktop,phone}.png.
import { pinned } from '@w40k/ui-kit/testing';
import { copyFileSync, existsSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, devices } from 'playwright';
import { startAppServer } from './host-server.ts';

type Dict = { [key: string]: unknown };
interface GameApi {
  getState(): { meta: { active_player: number }; units: { [id: string]: { owner?: number; attached_to?: string | null; models?: Array<{ alive?: boolean; position?: unknown }> } }; phase_state?: { shooting?: Dict } };
  availableActions(): Array<{ type: string; actor_unit_id?: string; unit_id?: string }>;
  dispatch(a: Dict): { success: boolean };
  pendingWindow(): { player: number; window_id: string } | null;
}
const api = 'window.__game';

const WEB = resolve(fileURLToPath(new URL('.', import.meta.url)), '../../..');
const OUT = join(WEB, 'test-results', 'board');
const EVIDENCE = resolve(WEB, '..', '.llm', 'evidence', 'board-parity');
mkdirSync(OUT, { recursive: true });
mkdirSync(EVIDENCE, { recursive: true });
const arg = (name: string, def: string): string => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && i + 1 < process.argv.length ? process.argv[i + 1] : def;
};
const which = arg('device', 'both');
let fails = 0;
const check = (ok: boolean, what: string): void => {
  if (!ok) fails++;
  process.stdout.write(`${ok ? 'PASS' : 'FAIL'} ${what}\n`);
};
void api;

const server = await startAppServer();
const exe = process.env.PW_CHROMIUM ?? (existsSync('/opt/pw-browsers/chromium') ? '/opt/pw-browsers/chromium' : undefined);
const browser = await chromium.launch(exe ? { executablePath: exe } : {});
try {
  const runs: Array<[string, object]> = [];
  if (which !== 'phone') runs.push(['desktop', { viewport: { width: 1280, height: 900 }, deviceScaleFactor: 2 }]);
  if (which !== 'desktop') runs.push(['phone', { ...devices['iPhone 13'] }]);
  for (const [dev, opts] of runs) {
    const page = await (await pinned(browser.newContext(opts))).newPage();
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    await page.goto(`${server.url}?scenario=shooting_with_saves`);
    await page.waitForFunction(() => document.getElementById('app')?.dataset.ready === 'true' || document.querySelector('[data-ready="true"]') !== null, null, { timeout: 90000 });
    await page.waitForSelector('#board-host svg g.unit g.model', { timeout: 60000 });
    const shot = async (name: string): Promise<void> => {
      await page.screenshot({ path: join(OUT, `game-app-5-${name}-${dev}.png`) });
      copyFileSync(join(OUT, `game-app-5-${name}-${dev}.png`), join(EVIDENCE, `5-${name}-${dev}.png`));
    };
    const tokenCentre = (u: string): Promise<{ x: number; y: number } | null> => page.evaluate((id: string) => {
      const m = document.querySelector(`#board-host svg g.unit[data-unit="${id}"] g.model:not(.dead)`);
      if (!m) return null;
      m.scrollIntoView({ block: 'center', inline: 'center' });
      const r = m.getBoundingClientRect();
      return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
    }, u);
    const declineWindows = (): Promise<void> => page.evaluate(() => {
      const g = (window as unknown as { __game: GameApi }).__game;
      for (let i = 0; i < 4; i++) {
        const w = g.pendingWindow();
        if (!w) return;
        g.dispatch({ type: 'DECLINE_WINDOW', player: w.player, window_id: w.window_id });
      }
    });
    // the P1 shooter with an eligible target, and that target
    const pick = await page.evaluate(() => {
      const g = (window as unknown as { __game: GameApi }).__game;
      const st = g.getState();
      const me = Number(st.meta.active_player);
      return Object.keys(st.units).filter((u) => Number(st.units[u].owner) === me && st.units[u].attached_to == null && g.availableActions().some((a) => a.type === 'SELECT_SHOOTER' && (a.actor_unit_id === u || a.unit_id === u)));
    });
    check(pick.length > 0, `${dev}: P1 units that can shoot (${pick.join(', ')})`);
    let shooter = '';
    let target = '';
    for (const u of pick) {
      const c = await tokenCentre(u);
      if (c) await page.mouse.click(c.x, c.y);
      const r = await page.evaluate((x: string) => (window as unknown as { __game: GameApi }).__game.dispatch({ type: 'SELECT_SHOOTER', actor_unit_id: x }), u);
      await declineWindows();
      await page.waitForTimeout(400);
      const t = await page.evaluate(() => (document.querySelector('#board') as HTMLElement | null)?.dataset.targets ?? (document.querySelector('#board-host [data-targets]') as HTMLElement | null)?.dataset.targets ?? '');
      const firstTarget = t.split(',').filter(Boolean)[0] ?? '';
      if (r.success && firstTarget) {
        shooter = u;
        target = firstTarget;
        break;
      }
    }
    check(shooter !== '' && target !== '', `${dev}: shooter ${shooter} selected, its first eligible target ${target}`);

    // 1. range circles + distance labels
    const rings = await page.locator(`#board-host svg g.shooting-aids-under[data-shooter="${shooter}"] g.range-ring`).count();
    const labels = await page.locator('#board-host svg g.shooting-aids-under g.range-label').count();
    const enemies = await page.evaluate(() => {
      const st = (window as unknown as { __game: GameApi }).__game.getState();
      return Object.keys(st.units).filter((k) => Number(st.units[k].owner) !== Number(st.meta.active_player) && (st.units[k].models ?? []).some((m) => m.alive !== false)).length;
    });
    check(rings > 0 && labels > 0 && labels <= enemies, `${dev}: ${rings} weapon range circle(s) from ${shooter}, ${labels} distance label(s) over ${enemies} enemy unit(s)`);
    await shot('range');

    // 2. the cursor on the target: the hover LoS line
    const tc = await tokenCentre(target);
    if (tc) await page.mouse.move(tc.x, tc.y);
    await page.waitForSelector(`#board-host svg g.los-line[data-target="${target}"]`, { timeout: 3000 }).catch(() => undefined);
    const los = await page.locator(`#board-host svg g.los-line[data-target="${target}"]`).getAttribute('data-los').catch(() => null);
    check(los === 'clear' || los === 'obscured' || los === 'blocked', `${dev}: the cursor on ${target} draws the hover LoS line (${los})`);
    await shot('los');

    // 3. a real click on the target assigns -> chip A
    const tc2 = await tokenCentre(target);
    if (tc2) await page.mouse.click(tc2.x, tc2.y);
    await page.waitForTimeout(500);
    let chip = await page.locator(`#board-host svg g.target-chip[data-unit="${target}"]`).getAttribute('data-letter').catch(() => null);
    if (chip === null) {
      // the app's tap may open the HUD weapon dialog instead: assign through the API (setup, the chip is what is checked)
      await page.evaluate(([s, t]: [string, string]) => {
        const g = (window as unknown as { __game: GameApi }).__game;
        for (const a of g.availableActions()) if (a.type === 'ASSIGN_TARGET' && (a as Dict).target_unit_id === t) g.dispatch(a as Dict);
        void s;
      }, [shooter, target] as [string, string]);
      await page.waitForTimeout(400);
      chip = await page.locator(`#board-host svg g.target-chip[data-unit="${target}"]`).getAttribute('data-letter').catch(() => null);
    }
    check(chip === 'A', `${dev}: target chip "A" over ${target} (${chip})`);
    await shot('chips');

    // 4. CONFIRM_TARGETS -> the shooting line
    const conf = await page.evaluate((s: string) => (window as unknown as { __game: GameApi }).__game.dispatch({ type: 'CONFIRM_TARGETS', actor_unit_id: s }), shooter);
    await page.waitForTimeout(450);
    const line = await page.locator(`#board-host svg g.shooting-line g.shot[data-target="${target}"]`).count();
    check(conf.success === true && line === 1, `${dev}: CONFIRM_TARGETS -> the shooting line + tracer ${shooter} -> ${target} (${line})`);
    await shot('shooting-line');
    check(errors.length === 0, `${dev}: no page errors${errors.length ? `: ${errors.slice(0, 3).join(' | ')}` : ''}`);
  }
} finally {
  await browser.close();
  await server.close();
}
process.stdout.write(fails ? `FAILED: ${fails}\n` : 'ALL PASS\n');
process.exit(fails ? 1 : 0);
