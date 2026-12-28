// Board parity #1, #2 and #3 in the REAL game app (web/apps/game at /game/, built and served by game-test's startAppServer):
// the unit-state outlines the board SVG carries (svg.ts BOARD_STATE_CSS, Godot TokenVisual / Shooting- / Charge- /
// FightController colours) and TokenVisual's battle-shock marker. Scenario shooting_with_saves (fixture
// audit_383_battleshock_shoot, Shooting phase, P1 Custodes; the Contemptor-Achillus Dreadnought is battle-shocked).
//
//   node packages/game-test/scripts/board-parity-app.ts [--device desktop|phone]   (both by default)
//
// For each device: the BEFORE shot is the same page with the board's state styles and battle-shock marks taken out
// in-page (exactly what the app drew before fabd38657: no <style> in the SVG, no marker); the AFTER shot is the app
// as built. Asserted on AFTER: the computed stroke of a selected token (a real click on it), a token that can act, a
// shooting target (after SELECT_SHOOTER through the app's test API) and the battle-shock ring each differ from a plain
// token's. Screenshots: web/test-results/board/game-app-*.png, copied to .llm/evidence/board-parity/.
import { pinned } from '@w40k/ui-kit/testing';
import { copyFileSync, existsSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, devices } from 'playwright';
import { startAppServer } from './host-server.ts';

/** What the page's window carries here (the app's test API, read inside page.evaluate). */
type Dict = { [key: string]: unknown };
interface GameApi {
  getState(): { meta: { active_player: number }; units: { [id: string]: { owner?: number; attached_to?: string | null; flags?: { battle_shocked?: boolean } } } };
  availableActions(): Array<{ type: string; actor_unit_id?: string; unit_id?: string }>;
  dispatch(a: Dict): { success: boolean };
  pendingWindow(): { player: number; window_id: string } | null;
}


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

const server = await startAppServer();
const exe = process.env.PW_CHROMIUM ?? (existsSync('/opt/pw-browsers/chromium') ? '/opt/pw-browsers/chromium' : undefined);
const browser = await chromium.launch(exe ? { executablePath: exe } : {});
try {
  const runs: Array<[string, object]> = [];
  if (which !== 'phone') runs.push(['desktop', { viewport: { width: 1280, height: 900 }, deviceScaleFactor: 2 }]);
  if (which !== 'desktop') runs.push(['phone', { ...devices['iPhone 13'] }]);
  for (const [dev, opts] of runs) {
    const page = await (await pinned(browser.newContext(opts))).newPage();
    await page.goto(`${server.url}?scenario=shooting_with_saves`);
    await page.waitForFunction(() => document.getElementById('app')?.dataset.ready === 'true' || document.querySelector('[data-ready="true"]') !== null, null, { timeout: 90000 });
    await page.waitForSelector('#board-host svg g.unit g.model', { timeout: 60000 });
    const SHOCKED = 'U_CONTEMPTOR-ACHILLUS_DREADNOUGHT_H';
    // the P1 unit to select (not the shocked one), the shocked one visible on screen
    const pick = await page.evaluate((shocked: string) => {
      const st = (window as unknown as { __game: GameApi }).__game.getState();
      const me = Number(st.meta.active_player);
      return Object.keys(st.units).find((u) => u !== shocked && Number(st.units[u].owner) === me && st.units[u].attached_to == null && (window as unknown as { __game: GameApi }).__game.availableActions().some((a) => a.type === 'SELECT_SHOOTER' && (a.actor_unit_id === u || a.unit_id === u))) ?? '';
    }, SHOCKED);
    check(pick !== '', `${dev}: a P1 unit that can shoot (${pick})`);
    // reveal the area around the picked unit and the shocked one (phone: the board scrolls inside its host)
    const tokenCentre = async (u: string): Promise<{ x: number; y: number } | null> => page.evaluate((id: string) => {
      const m = document.querySelector(`#board-host svg g.unit[data-unit="${id}"] g.model:not(.dead)`);
      if (!m) return null;
      m.scrollIntoView({ block: 'center', inline: 'center' });
      const r = m.getBoundingClientRect();
      return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
    }, u);
    const strokeOf = (sel: string): Promise<string> => page.evaluate((s: string) => {
      const el = document.querySelector(s);
      if (!el) return 'none';
      const cs = getComputedStyle(el);
      return `${cs.stroke} ${cs.strokeWidth}`;
    }, sel);

    // BEFORE: the app as it was (no state styles in the SVG, no battle-shock marker)
    await page.evaluate(() => { for (const s of document.querySelectorAll('#board-host svg > style, #board-host svg g.battle-shock')) s.remove(); });
    const c0 = await tokenCentre(pick);
    if (c0) await page.mouse.click(c0.x, c0.y);
    await page.waitForTimeout(300);
    await page.evaluate(() => { for (const s of document.querySelectorAll('#board-host svg > style, #board-host svg g.battle-shock')) s.remove(); });
    const beforeSel = await strokeOf(`#board-host svg g.unit.selected[data-unit="${pick}"] .model > :first-child`);
    await page.screenshot({ path: join(OUT, `game-app-1-state-outlines-before-${dev}.png`) });

    // AFTER: reload the app as built and drive the same path
    await page.goto(`${server.url}?scenario=shooting_with_saves`);
    await page.waitForFunction(() => document.getElementById('app')?.dataset.ready === 'true' || document.querySelector('[data-ready="true"]') !== null, null, { timeout: 90000 });
    await page.waitForSelector('#board-host svg g.unit g.model', { timeout: 60000 });
    const plain = await page.evaluate(() => {
      const st = (window as unknown as { __game: GameApi }).__game.getState();
      const g = [...document.querySelectorAll('#board-host svg g.unit')].find((x) => !/selected|can-act|target|chosen|highlight|window-target/.test(x.getAttribute('class') ?? '') && st.units[x.getAttribute('data-unit') ?? '']?.flags?.battle_shocked !== true && x.querySelector('g.model:not(.dead)'));
      const sh = g?.querySelector('.model > :first-child');
      return sh ? `${getComputedStyle(sh).stroke} ${getComputedStyle(sh).strokeWidth}` : 'none';
    });
    const c1 = await tokenCentre(pick);
    if (c1) await page.mouse.click(c1.x, c1.y);
    await page.waitForTimeout(300);
    const sel = await strokeOf(`#board-host svg g.unit.selected[data-unit="${pick}"] .model > :first-child`);
    const can = await strokeOf('#board-host svg g.unit.can-act:not(.selected) .model > :first-child');
    const shock = await page.evaluate((u: string) => {
      const ring = document.querySelector(`#board-host svg g.unit[data-unit="${u}"] g.model g.battle-shock circle`);
      return ring ? `${getComputedStyle(ring).stroke} ${getComputedStyle(ring).strokeWidth}` : 'none';
    }, SHOCKED);
    check(plain !== 'none', `${dev}: a plain token's stroke (${plain})`);
    check(beforeSel === 'none' || beforeSel === plain, `${dev}: BEFORE (no board styles) the selected token looks plain (${beforeSel})`);
    check(sel !== 'none' && sel !== plain && /6px$/.test(sel), `${dev}: AFTER a real click outlines the selected ${pick} (${sel}) — differs from plain (${plain})`);
    check(can !== 'none' && can !== plain, `${dev}: a unit that can act is outlined (${can})`);
    check(shock !== 'none' && shock !== plain && shock.startsWith('rgb(255, 38, 26)'), `${dev}: the battle-shocked Dreadnought carries the red ring (${shock})`);
    await page.screenshot({ path: join(OUT, `game-app-1-state-outlines-after-${dev}.png`) });

    // parity #2: wound pips + health bar (TokenDrawUtils.gd:80-160) on the scenario's wounded Caladius Grav-tank
    const cal = await page.evaluate(() => {
      const st = (window as unknown as { __game: GameApi }).__game.getState() as unknown as { units: { [id: string]: { models: Array<{ id: string; wounds?: number; current_wounds?: number }> } } };
      const u = 'U_CALADIUS_GRAV-TANK_E';
      const m = st.units[u]?.models?.[0];
      const g = document.querySelector(`#board-host svg g.unit[data-unit="${u}"] g.model:not(.dead)`);
      return { cur: Number(m?.current_wounds ?? 0), tot: Number(m?.wounds ?? 0), green: g?.querySelectorAll('g.marks circle.pip:not(.lost)').length ?? -1, lost: g?.querySelectorAll('g.marks circle.pip.lost').length ?? -1, bar: g?.querySelector('g.marks g.health-bar')?.getAttribute('data-ratio') ?? '', text: [...(g?.querySelectorAll('g.marks g.health-bar text') ?? [])].map((t) => t.textContent).join('|') };
    });
    check(cal.tot > 1 && cal.green === Math.min(cal.cur, 12) && cal.green + cal.lost === Math.min(cal.tot, 12) && Math.abs(Number(cal.bar) - cal.cur / cal.tot) < 0.01 && cal.text.includes(`${cal.cur}/${cal.tot}`), `${dev}: #2 the Caladius at ${cal.cur}/${cal.tot}: ${cal.green} green pips, ${cal.lost} lost, the bar at ${cal.bar} ("${cal.text.split('|')[0]}")`);
    const cbox = await page.evaluate(() => { const g = document.querySelector('#board-host svg g.unit[data-unit="U_CALADIUS_GRAV-TANK_E"]'); g?.scrollIntoView({ block: 'center', inline: 'center' }); const r = g!.getBoundingClientRect(); const pad = Math.max(r.width, r.height) * 0.9; return { x: Math.max(0, r.x - pad), y: Math.max(0, r.y - pad), width: r.width + 2 * pad, height: r.height + 2 * pad }; });
    await page.screenshot({ path: join(OUT, `game-app-2-wounds-${dev}.png`), clip: cbox });

    // parity #3: the action tick of every unit follows its flags (TokenDrawUtils.gd:163-191); dim = T09 exhaustion
    const ticks = await page.evaluate(() => {
      const st = (window as unknown as { __game: GameApi }).__game.getState() as unknown as { units: { [id: string]: { flags?: { [k: string]: unknown } } } };
      const tickOf = (f: { [k: string]: unknown }): string => (f.has_fought ? 'fought' : f.has_charged || f.charged_this_turn ? 'charged' : f.performed_action ? 'action' : f.has_shot ? 'shot' : f.moved || f.advanced || f.fell_back ? 'moved' : '');
      return [...document.querySelectorAll('#board-host svg g.unit')].filter((g) => g.querySelector('g.model:not(.dead)')).map((g) => {
        const u = g.getAttribute('data-unit') ?? '';
        return { u, want: tickOf(st.units[u]?.flags ?? {}), got: g.querySelector('g.model:not(.dead) g.marks rect.status-tick')?.getAttribute('data-tick') ?? '' };
      });
    });
    const ticked = ticks.filter((t) => t.got !== '');
    check(ticks.length > 0 && ticks.every((t) => t.got === t.want) && ticked.length > 0, `${dev}: #3 every unit's action tick follows its flags (${ticked.length} ticked: ${[...new Set(ticked.map((t) => t.got))].join(', ')})`);

    // shooting targets: SELECT_SHOOTER through the app's test API (the HUD's Select button path is ui-kit's)
    const r = await page.evaluate((u: string) => (window as unknown as { __game: GameApi }).__game.dispatch({ type: 'SELECT_SHOOTER', actor_unit_id: u }), pick);
    await page.waitForTimeout(400);
    // a window may open on selection (unit_selected_to_shoot): decline it through the API
    await page.evaluate(() => { const g = (window as unknown as { __game: GameApi }).__game; for (let i = 0; i < 4; i++) { const w = g.pendingWindow(); if (!w) return; g.dispatch({ type: 'DECLINE_WINDOW', player: w.player, window_id: w.window_id }); } });
    await page.waitForTimeout(400);
    const tgt = await strokeOf('#board-host svg g.unit.target .model > :first-child');
    check(r?.success === true && tgt !== 'none' && tgt !== plain && tgt.startsWith('rgb(0, 255, 0)'), `${dev}: the shooter's targets are outlined green (${tgt})`);
    await page.screenshot({ path: join(OUT, `game-app-1-targets-after-${dev}.png`) });
    for (const f of [`game-app-1-state-outlines-before-${dev}`, `game-app-1-state-outlines-after-${dev}`, `game-app-1-targets-after-${dev}`, `game-app-2-wounds-${dev}`]) {
      copyFileSync(join(OUT, `${f}.png`), join(EVIDENCE, `${f.replace(/^game-app-/, '')}.png`));
    }
  }
} finally {
  await browser.close();
  await server.close();
}
process.stdout.write(fails ? `FAILED: ${fails}\n` : 'ALL PASS\n');
process.exit(fails ? 1 : 0);
