// The Shooting phase's hover forecast (Godot HoverForecast.gd, T05; ShootingController._set_hover_target) in the REAL
// game app (web/apps/game, built and served by startAppServer). Scenario shooting_with_saves (fixture
// audit_383_battleshock_shoot, Shooting phase, P1 Custodes active):
//   desktop: a real click selects a shooter; the mouse resting on one of its eligible targets shows the card beside
//            the cursor (weapon → target, the profile, the dice, the expected chain and damage); it follows the
//            cursor, and goes when the cursor leaves the unit;
//   phone:   Godot's card is mouse-only (no touch path): a tap on a target shows none.
//
//   node packages/game-test/scripts/hover-forecast-app.ts [--device desktop|phone]   (both by default)
import { pinned } from '@w40k/ui-kit/testing';
import { copyFileSync, existsSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, devices } from 'playwright';
import type { Page } from 'playwright';
import { startAppServer } from './host-server.ts';

type Dict = { [key: string]: unknown };
interface GameApi {
  getState(): Dict;
  dispatch(a: Dict): { success: boolean; error?: string };
  availableActions(): Array<{ type: string; actor_unit_id?: string }>;
  pendingWindow(): { player: number; window_id: string } | null;
}

const WEB = resolve(fileURLToPath(new URL('.', import.meta.url)), '../../..');
const OUT = join(WEB, 'test-results', 'game');
const EVIDENCE = resolve(WEB, '..', '.llm', 'evidence', 'phase5');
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

/** The centre of a unit's first live token on screen (scrolled into view), or null. */
const tokenAt = (page: Page, u: string): Promise<{ x: number; y: number } | null> =>
  page.evaluate((id: string) => {
    const m = document.querySelector(`#board-host svg g.unit[data-unit="${id}"] g.model:not(.dead)`);
    if (!m) return null;
    m.scrollIntoView({ block: 'center', inline: 'center' });
    const r = m.getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  }, u);

const declineWindows = (page: Page): Promise<void> =>
  page.evaluate(() => {
    const g = (window as unknown as { __game: GameApi }).__game;
    for (let i = 0; i < 4; i++) {
      const w = g.pendingWindow();
      if (!w) return;
      g.dispatch({ type: 'DECLINE_WINDOW', player: w.player, window_id: w.window_id });
    }
  });

const server = await startAppServer();
const exe = process.env.PW_CHROMIUM ?? (existsSync('/opt/pw-browsers/chromium') ? '/opt/pw-browsers/chromium' : undefined);
const browser = await chromium.launch(exe ? { executablePath: exe } : {});
try {
  const runs: Array<[string, object]> = [];
  if (which !== 'phone') runs.push(['desktop', { viewport: { width: 1280, height: 900 }, deviceScaleFactor: 2 }]);
  if (which !== 'desktop') runs.push(['phone', { ...devices['iPhone 13'] }]);
  for (const [dev, opts] of runs) {
    const phone = dev === 'phone';
    const page = await (await pinned(browser.newContext(opts))).newPage();
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    await page.goto(`${server.url}?scenario=shooting_with_saves`);
    await page.waitForFunction(() => document.querySelector('[data-ready="true"]') !== null, null, { timeout: 90000 });
    await page.waitForSelector('#board-host svg g.unit g.model', { timeout: 60000 });
    for (let i = 0; i < 3 && (await page.locator('#handoff button').first().isVisible().catch(() => false)); i++) {
      await page.locator('#handoff button').first().click();
      await page.waitForTimeout(400);
    }
    await declineWindows(page);
    // a shooter: a real click (tap) on the token of a unit the phase offers SELECT_SHOOTER for
    const shooters = await page.evaluate(() => (window as unknown as { __game: GameApi }).__game.availableActions().filter((a) => a.type === 'SELECT_SHOOTER').map((a) => String(a.actor_unit_id)));
    let shooter = '';
    let targets: string[] = [];
    for (const s of shooters) {
      const at = await tokenAt(page, s);
      if (!at) continue;
      if (phone) await page.touchscreen.tap(at.x, at.y);
      else await page.mouse.click(at.x, at.y);
      await page.waitForTimeout(400);
      await declineWindows(page);
      await page.waitForTimeout(200);
      const r = await page.evaluate(() => {
        const st = (window as unknown as { __game: GameApi }).__game.getState() as { phase_state?: { shooting?: { active_shooter_id?: string } } };
        return { active: String(st.phase_state?.shooting?.active_shooter_id ?? ''), targets: [...document.querySelectorAll('#board-host svg g.unit.target')].map((g) => g.getAttribute('data-unit') ?? '') };
      });
      if (r.active === s && r.targets.length > 0) {
        shooter = s;
        targets = r.targets;
        break;
      }
    }
    check(shooter !== '' && targets.length > 0, `${dev}: a real ${phone ? 'tap' : 'click'} made ${shooter || '?'} the shooter, with ${targets.length} eligible target(s) outlined`);
    const target = targets[0] ?? '';
    const at = await tokenAt(page, target);
    if (!phone) {
      // the mouse rests on the target: ShootingController._set_hover_target -> HoverForecast.show_forecast
      await page.mouse.move(at!.x - 3, at!.y - 3);
      await page.mouse.move(at!.x, at!.y, { steps: 3 });
      await page.waitForTimeout(300);
      const card = await page.evaluate((t: string) => {
        const el = document.getElementById('hover-forecast');
        const st = (window as unknown as { __game: GameApi }).__game.getState() as { units: { [k: string]: { meta?: { name?: string; display_name?: string } } } };
        const ui = (window as unknown as { __game: { play: { mounted: { ui: { hoverForecastShown: { expected_damage: number; weapon_name: string; target_id: string } | null } } } } }).__game.play.mounted.ui;
        const r = el?.getBoundingClientRect();
        return {
          shown: !!el && r!.width > 0,
          target: el?.dataset.target ?? '',
          text: (el?.textContent ?? '').replace(/\s+/g, ' '),
          name: String(st.units[t]?.meta?.display_name ?? st.units[t]?.meta?.name ?? t),
          damage: Number(el?.querySelector('[data-damage]')?.getAttribute('data-damage') ?? NaN),
          fc: ui.hoverForecastShown,
          box: r ? { x: r.x, y: r.y, w: r.width, h: r.height } : null,
        };
      }, target);
      check(card.shown && card.target === target, `${dev}: #13 the hover forecast card shows for ${target} (${card.text.slice(0, 140)})`);
      check(card.fc !== null && card.text.includes(`${card.fc.weapon_name} → ${card.name}`) && /A \S+ BS \S+ S \d+ vs T \d+ AP \S+ D \S+/.test(card.text) && /Hit .* · Wound .* · Save /.test(card.text) && /att → [\d.]+ hit → [\d.]+ wnd → [\d.]+ unsaved/.test(card.text), `${dev}: the card reads weapon → target, the profile, the dice and the expected chain`);
      check(Number.isFinite(card.damage) && card.fc !== null && Math.abs(card.damage - card.fc.expected_damage) < 0.006 && card.text.includes('damage'), `${dev}: the card's ≈ damage is the engine forecast's expected_damage (${card.damage})`);
      check(!!card.box && card.box.x >= at!.x + 17 && card.box.y + card.box.h <= at!.y - 13, `${dev}: the card sits above-right of the cursor (HoverForecast CURSOR_GAP)`);
      await page.screenshot({ path: join(OUT, `hover-forecast-${dev}.png`) });
      copyFileSync(join(OUT, `hover-forecast-${dev}.png`), join(EVIDENCE, `13-hover-forecast-${dev}.png`));
      // the card follows the cursor (move_to_anchor) while it stays on the unit
      await page.mouse.move(at!.x + 4, at!.y + 2);
      await page.waitForTimeout(150);
      const moved = await page.evaluate(() => document.getElementById('hover-forecast')?.getBoundingClientRect().x ?? -1);
      check(card.box !== null && Math.abs(moved - (card.box.x + 4)) < 1.5, `${dev}: the card follows the cursor (${card.box?.x} -> ${moved})`);
      // off the unit (empty table): hide_forecast
      const empty = await page.evaluate(() => {
        const r = document.querySelector('#board-host svg rect.battlefield')!.getBoundingClientRect();
        for (let y = r.y + 20; y < r.y + r.height - 20; y += 25) {
          for (let x = r.x + 20; x < r.x + r.width - 20; x += 25) {
            const el = document.elementFromPoint(x, y);
            if (el && el.closest('#board-host') && !el.closest('g.unit')) return { x, y };
          }
        }
        return null;
      });
      if (empty) await page.mouse.move(empty.x, empty.y, { steps: 4 });
      await page.waitForTimeout(200);
      check(empty !== null && (await page.locator('#hover-forecast').count()) === 0, `${dev}: the card goes when the cursor leaves the unit`);
    } else {
      await page.touchscreen.tap(at!.x, at!.y);
      await page.waitForTimeout(400);
      const n = await page.locator('#hover-forecast').count();
      check(n === 0, `${dev}: a tap on the target shows no hover card (Godot's HoverForecast is mouse-only)`);
      await page.screenshot({ path: join(OUT, `hover-forecast-${dev}.png`) });
      copyFileSync(join(OUT, `hover-forecast-${dev}.png`), join(EVIDENCE, `13-hover-forecast-${dev}.png`));
    }
    check(errors.length === 0, `${dev}: no page errors (${errors.join(' | ')})`);
  }
} finally {
  await browser.close();
  await server.close();
}
process.stdout.write(fails ? `FAILED: ${fails}\n` : 'ALL PASS\n');
process.exit(fails ? 1 : 0);
