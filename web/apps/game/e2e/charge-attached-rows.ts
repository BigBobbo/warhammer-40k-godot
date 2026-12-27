/* eslint-disable @typescript-eslint/no-explicit-any -- Playwright page callbacks and in-page state are untyped JSON */
// Charge targets rows of an Attached unit (Y1 gate slice on 374d73d0a, human-game g70 --human 1 desktop faithful, R5
// Charge, seq 355): Battlewagon B charges Custodian Guard B and Blade Champion C (attached to it), each in its own row.
// A row click went through the board-tap path, which resolves an attached CHARACTER to its bodyguard, so Ctrl-picking
// the Blade Champion's row toggled Custodian Guard B off again: 0 targets, Declare charge disabled. Godot's
// ChargeController rows are keyed by their own target id (_on_target_list_gui_input / _sync_selected_targets_from_list).
//
// In the real app (production build, hot-seat) on the room's state at the gap (charge-attached-rows-scenarios/), desktop
// (click + Ctrl+click) and phone (taps: every tap on a touch device adds): both rows stay picked, "Declare charge (2)"
// is enabled, and its click declares the charge on both (the room's DECLARE_CHARGE).
//   node apps/game/e2e/charge-attached-rows.ts [--device desktop|phone|both]   (SKIP_BUILD=1 reuses the build)
import { pinned } from '@w40k/ui-kit/testing';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { SCENARIOS, arg, check, launchBrowser, results, say, startApp, tapUnit, web, outDirFor } from './z3-cmc-lib.ts';
import type { Dict } from './z3-cmc-lib.ts';

const OUT = outDirFor('game-charge-attached-rows');
const which = arg('device', 'both');
const dump = JSON.parse(gunzipSync(readFileSync(resolve(web, 'apps/game/e2e/charge-attached-rows-scenarios/g70-seq355.json.gz'))).toString()) as Dict;
const STATE = dump.before.state as Dict;
const CHARGER = 'U_BATTLEWAGON_B';
const BODYGUARD = 'U_CUSTODIAN_GUARD_B';
const CHARACTER = 'U_BLADE_CHAMPION_C';

// any scenario boots a PlayScreen (the test hook exposes no class): the z3 runners' audit fixture, then replaced
SCENARIOS.charge_rows_boot = { id: 'charge_rows_boot', fixture: 'audit_374_kunnin', rng_seed: 7 };

const srv = await startApp();
const { browser, devices } = await launchBrowser();
try {
  const runs: Array<[string, object]> = [];
  if (which !== 'phone') runs.push(['desktop', { viewport: { width: 1280, height: 900 }, deviceScaleFactor: 2 }]);
  if (which !== 'desktop') runs.push(['phone', { ...devices['iPhone 13'] }]);
  for (const [dev, opts] of runs) {
    const ctx = await pinned(browser.newContext(opts));
    const page = await ctx.newPage();
    const errors: string[] = [];
    page.on('pageerror', (e: any) => errors.push(String(e?.stack ?? e)));
    await page.goto(`${srv.base}/?scenario=charge_rows_boot`);
    await page.waitForSelector('#app[data-ready="true"]', { timeout: 120000 });
    await page.evaluate(async ([state]: [Dict]) => {
      const g = (window as any).__game;
      const PlayScreen = g.play.constructor;
      g.play.leave?.();
      const ps = new PlayScreen(g.app.deps(), { mode: 'hotseat', label: 'charge rows', seed: 7, aiSeed: 8, inActionSeed: 9 }, `g-charge-rows-${Date.now().toString(36)}`);
      g.app.play = ps;
      await ps.startNew(state, undefined, { midGame: true });
    }, [STATE] as [Dict]);
    await page.waitForSelector('#board-host svg g.unit', { timeout: 60000 });
    // the hot-seat cover (P1's turn): "I'm Player 1"
    const cover = page.locator('#handoff button').first();
    if (await cover.isVisible().catch(() => false)) await cover.click();
    const st0 = await page.evaluate(() => { const r = (window as any).__game.play.local.room; return { phase: r.state.meta.phase, active: r.state.meta.active_player, attached: r.state.units['U_BLADE_CHAMPION_C']?.attached_to ?? null }; });
    check(st0.phase === 9 && st0.active === 1 && st0.attached === BODYGUARD, `${dev}: the gap's state: R5 Charge, P1 active, Blade Champion C attached to Custodian Guard B (${JSON.stringify(st0)})`);
    await tapUnit(page, CHARGER);
    await page.waitForSelector(`#charge-targets button[data-target="${BODYGUARD}"]`, { timeout: 10000 }).catch(() => undefined);
    const rows = await page.locator('#charge-targets button[data-ui="charge-target"]').evaluateAll((bs: Element[]) => bs.map((b) => b.getAttribute('data-target')));
    check(rows.includes(BODYGUARD) && rows.includes(CHARACTER), `${dev}: Battlewagon B's Charge targets list both rows (${rows.join(', ')})`);
    const touch = await page.evaluate(() => 'ontouchstart' in window);
    await page.locator(`#charge-targets button[data-target="${BODYGUARD}"]`).click();
    await page.locator(`#charge-targets button[data-target="${CHARACTER}"]`).click(touch ? {} : { modifiers: ['Control'] });
    const picked = await page.evaluate(() => ({ on: [...document.querySelectorAll('#charge-targets button.on')].map((b) => b.getAttribute('data-target')), declare: document.getElementById('declare-charge')?.textContent?.trim(), disabled: (document.getElementById('declare-charge') as HTMLButtonElement | null)?.disabled }));
    check(picked.on.includes(BODYGUARD) && picked.on.includes(CHARACTER) && picked.declare === 'Declare charge (2)' && picked.disabled === false, `${dev}: ${touch ? 'tap' : 'click'} Custodian Guard B, ${touch ? 'tap' : 'Ctrl+click'} Blade Champion C: both rows picked, "${picked.declare}" enabled (${JSON.stringify(picked)})`);
    await page.locator('#charge-targets').scrollIntoViewIfNeeded();
    await page.screenshot({ path: join(OUT, `${dev}-1-both-rows-picked.png`) });
    await page.locator('#declare-charge').click();
    await page.waitForFunction(() => ((window as any).__game.play.local.room.log as any[]).some((e) => e.action?.type === 'DECLARE_CHARGE'), null, { timeout: 15000 }).catch(() => undefined);
    const decl = await page.evaluate(() => { const e = ((window as any).__game.play.local.room.log as any[]).find((x) => x.action?.type === 'DECLARE_CHARGE'); return e ? { by: e.by, unit: e.action.actor_unit_id, targets: e.action.payload?.target_unit_ids } : null; });
    check(decl !== null && decl.unit === CHARGER && decl.targets.includes(BODYGUARD) && decl.targets.includes(CHARACTER), `${dev}: Declare charge: the room took DECLARE_CHARGE ${CHARGER} -> ${JSON.stringify(decl?.targets)}`);
    await page.screenshot({ path: join(OUT, `${dev}-2-declared.png`) });
    check(errors.length === 0, `${dev}: no page errors${errors.length ? `: ${errors[0].slice(0, 300)}` : ''}`);
    await ctx.close();
  }
} finally {
  await browser.close();
  await srv.close();
}
const failed = results.filter((r) => !r.ok).length;
say(`${results.length - failed}/${results.length} passed; screenshots in ${OUT}`);
process.exitCode = failed ? 1 : 0;
