// Board parity (Z3) in the REAL game app (web/apps/game, its production build served by z3-cmc-lib's startApp, the
// fixture prepared from a Godot save and booted by ?scenario= through the app's test host):
//   * #11 row 65: DisembarkController._draw_range_indicator (DisembarkController.gd:173-243), the transport's base
//     grown by the 3" set-up range, outlined while the embarked unit is placed. Fixture ork11e_ab_move (Movement phase,
//     P1's Nobz embarked in the Morkanaut). Real clicks: the Nobz in the unit panel's "Off the board" list, then their
//     DISEMBARK_UNIT button ("Disembark Nobz from Morkanaut"); the HUD then shows DisembarkDialog's placement half (apps/game mount.ts now hands the
//     engine context to requestFromResult and lets the board-placement option through).
//
//   node apps/game/e2e/z3-board-parity.ts [--device desktop|phone]   (both by default; SKIP_BUILD=1 reuses the build)
//
// Screenshots: web/test-results/game-z3-board-parity/, copied to .llm/evidence/board-parity/.
import { pinned } from '@w40k/ui-kit/testing';
import { copyFileSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { SCENARIOS, arg, check, launchBrowser, results, say, startApp, web } from './z3-cmc-lib.ts';

const OUT = join(web, 'test-results', 'game-z3-board-parity');
const EVIDENCE = resolve(web, '..', '.llm', 'evidence', 'board-parity');
mkdirSync(OUT, { recursive: true });
mkdirSync(EVIDENCE, { recursive: true });
const which = arg('device', 'both');
SCENARIOS.z3_disembark_range = { id: 'z3_disembark_range', fixture: 'ork11e_ab_move', transition_to_phase: 7, rng_seed: 42 };

const srv = await startApp();
const { browser, devices } = await launchBrowser();
try {
  const runs: Array<[string, object]> = [];
  if (which !== 'phone') runs.push(['desktop', { viewport: { width: 1280, height: 900 }, deviceScaleFactor: 2 }]);
  if (which !== 'desktop') runs.push(['phone', { ...devices['iPhone 13'] }]);
  for (const [dev, opts] of runs) {
    const page = await (await pinned(browser.newContext(opts))).newPage();
    const errors: string[] = [];
    page.on('pageerror', (e: unknown) => errors.push(String(e)));
    await page.goto(`${srv.base}/?scenario=z3_disembark_range`);
    await page.waitForSelector('#board-host svg g.unit g.model', { timeout: 90000 });
    const tab = page.locator('[data-uk-hud-tab="controls"]:visible');
    if (dev === 'phone' && (await tab.count()) > 0 && (await tab.first().getAttribute('aria-selected')) !== 'true') await tab.first().click({ force: true });
    check(!(await page.locator('#board-host svg g.disembark-range').count()), `${dev}: no range outline before the unit disembarks`);
    await page.getByRole('button', { name: 'Nobz', exact: true }).first().click();
    if (dev === 'phone' && (await tab.count()) > 0 && (await tab.first().getAttribute('aria-selected')) !== 'true') await tab.first().click({ force: true });
    // the board's action button for the offered DISEMBARK_UNIT (its label is the action's description, "Disembark Nobz
    // from Morkanaut"; the "DISEMBARK_UNIT: " name prefix this script once matched is gone from the board's buttons)
    await page.locator('#actions button[data-action-type="DISEMBARK_UNIT"][data-unit="U_NOBZ_A"]', { hasText: 'Disembark Nobz from Morkanaut' }).first().click();
    await page.waitForSelector('#board-host svg g.disembark-range', { timeout: 10000 }).catch(() => {});
    const r = await page.evaluate(() => {
      const g = document.querySelector('#board-host svg g.disembark-range');
      const pl = g?.querySelector('polyline');
      const st = (window as unknown as { __game: { getState(): { units: { [id: string]: { embarked_in?: string | null; models: Array<{ position?: { x: number; y: number } }> } } } } }).__game.getState();
      const m = st.units.U_MORKANAUT_A.models[0]!.position!;
      const pts = (pl?.getAttribute('points') ?? '').split(' ').filter(Boolean).map((p) => p.split(',').map(Number));
      const dmin = Math.min(...pts.map(([x, y]) => Math.hypot(x! - m.x, y! - m.y)));
      const dmax = Math.max(...pts.map(([x, y]) => Math.hypot(x! - m.x, y! - m.y)));
      const prompt = (document.querySelector('.uk-hud-prompt') as HTMLElement | null)?.innerText ?? '';
      return { on: !!g, transport: g?.getAttribute('data-transport'), stroke: pl?.getAttribute('stroke'), opacity: pl?.getAttribute('stroke-opacity'), n: pts.length, dmin, dmax, prompt, embarked: st.units.U_NOBZ_A.embarked_in };
    });
    check(/Place Nobz/.test(r.prompt) && /wholly within 3" of Morkanaut/.test(r.prompt), `${dev}: the HUD shows DisembarkDialog's placement ("${r.prompt.split('\n')[0]}")`);
    // the Morkanaut's oval (109 x 170 mm: semi-axes 85.8 / 133.9 px) offset by 3" (120 px) along its normals
    check(r.on && r.transport === 'U_MORKANAUT_A' && r.stroke === 'rgb(77,153,255)' && r.opacity === '0.3' && r.n === 65 && Math.abs(r.dmin - 205.8) < 1.5 && Math.abs(r.dmax - 253.9) < 1.5,
      `${dev}: the transport's base + 3" is outlined in Godot's light blue (${r.n} points, ${r.dmin.toFixed(1)}-${r.dmax.toFixed(1)} px from its centre)`);
    const box = await page.evaluate(() => { const g = document.querySelector('#board-host svg g.disembark-range')!; g.scrollIntoView({ block: 'center', inline: 'center' }); const b = g.getBoundingClientRect(); return { x: Math.max(0, b.x - 50), y: Math.max(0, b.y - 50), width: b.width + 100, height: b.height + 100 }; });
    await page.screenshot({ path: join(OUT, `game-app-11-disembark-range-${dev}.png`), clip: box });
    check(errors.length === 0, `${dev}: no page errors (${errors.slice(0, 2).join(' | ')})`);
    copyFileSync(join(OUT, `game-app-11-disembark-range-${dev}.png`), join(EVIDENCE, `11-disembark-range-app-${dev}.png`));
  }
} finally {
  await browser.close();
  await srv.close();
}
const failed = results.filter((r) => !r.ok);
say(`${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
