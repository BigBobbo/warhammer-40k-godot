// The phone layout as a player meets it (.llm/phone-ux-plan.md), by real taps on five phone screens (two on their side):
//   1 the board takes at least half of a portrait screen, the top bar is one row, nothing scrolls sideways
//   2 the current step's main action is on screen, uncovered and at least 44 px high in every phase tried (Movement,
//     Shooting, Charge, Fight, and against the AI: the roll-off and the first deployment); so are the tabs and ☰
//   3 a tap 12 px beside a small model selects it; one on empty board far from every model selects nothing
//   4 a whole move from the action bar with the panel never opened: Move, a long-press drag, End This Unit's Move
//   5 the sheet: closed at first, opens on its tab, closes on a second tap
//   6 ☰ opens the game menu (Save/Load, Surrender, Settings, ...), a tap outside closes it
//   7 on its side: the board lies down and fills the height, the controls stand beside it
//   8 the zoom buttons: to the selected unit and back; a tap just above the board picks the model at its edge
//   9 the magnifier while a finger drags a model; none after
//  10 the roll-off says its result (the seeded first roll is a tie); the banner and toasts cover no button
//  11 the screen stays awake in a game; an online link is checked on return (unit tests: phone-habits, online)
//   node apps/game/e2e/phone-layout.ts   (SKIP_BUILD=1 reuses .build/game-test-app; screenshots: web/test-results/game/phone-layout-*.png)
import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Page } from 'playwright';
import { oldArmies } from '@w40k/ui-kit/testing';

const web = fileURLToPath(new URL('../../../', import.meta.url));
const out = join(web, 'test-results', 'game');
mkdirSync(out, { recursive: true });
const t0 = Date.now();
const say = (s: string): void => void process.stdout.write(`[${((Date.now() - t0) / 1000).toFixed(1)}s] ${s}\n`);
let bad = 0;
let n = 0;
const check = (ok: boolean, what: string): void => {
  n++;
  if (!ok) bad++;
  say(`${ok ? 'PASS' : 'FAIL'} ${what}`);
};

const hostServer = new URL('../../../packages/game-test/scripts/host-server.ts', import.meta.url).href;
const { startAppServer } = (await import(hostServer)) as { startAppServer(): Promise<{ url: string; close(): Promise<void> }> };
const srv = await startAppServer();
const { chromium, devices } = await import('playwright');
const exe = process.env.PW_CHROMIUM ?? (existsSync('/opt/pw-browsers/chromium') ? '/opt/pw-browsers/chromium' : undefined);
const browser = await chromium.launch(exe ? { executablePath: exe } : {});

const PHONES = [['se', 'iPhone SE (3rd gen)'], ['iphone', 'iPhone 13'], ['pixel', 'Pixel 7'], ['landscape', 'iPhone 13 landscape'], ['pixel-side', 'Pixel 7 landscape']] as const;
const MIN = 44;

interface Box { sel: string; text: string; x: number; y: number; w: number; h: number; hit: boolean; on: boolean }
interface Layout { vw: number; vh: number; board: number; topbar: number; scrollW: number; main: Box | null; controls: Box[]; sheet: boolean }

const layout = (page: Page): Promise<Layout> => page.evaluate(() => {
  const seen = (e: Element): boolean => (e as HTMLElement).checkVisibility({ visibilityProperty: true });
  const box = (e: Element, sel: string) => {
    const r = e.getBoundingClientRect();
    const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
    return { sel, text: (e.textContent ?? '').trim().slice(0, 40), x: r.x, y: r.y, w: r.width, h: r.height, hit: hit !== null && (e === hit || e.contains(hit)), on: r.x >= -1 && r.y >= -1 && r.right <= innerWidth + 1 && r.bottom <= innerHeight + 1 };
  };
  // the main action: an open question's first answer (or, its answers scrolled away, the End in the bar), else the bar's first button, else the phase's End button
  const q = [...document.querySelectorAll('.uk-hud-prompt [data-uk-submit], .uk-hud-prompt [data-uk-action]')].filter((e) => seen(e) && !(e as HTMLButtonElement).disabled);
  const shown = (e: Element): boolean => { const b = box(e, ''); return b.on && b.hit; };
  const main = [...q, document.querySelector('.uk-end')].find((e) => q.length > 0 && e !== null && shown(e)) ?? q[0] ?? document.querySelector('.uk-act-primary') ?? document.querySelector('.uk-act:not(.uk-act-icon)') ?? document.querySelector('.uk-end');
  const controls = [...document.querySelectorAll('.uk-act, .uk-end, #btn-topbar-more, .uk-hud-side .uk-tab')].filter(seen).map((e) => box(e, e.id || e.className));
  return {
    vw: innerWidth, vh: innerHeight, scrollW: document.documentElement.scrollWidth,
    board: document.querySelector('.uk-hud-board')!.getBoundingClientRect().height, topbar: document.querySelector('#topbar')!.getBoundingClientRect().height,
    main: main === null ? null : box(main, main.className), controls, sheet: document.querySelector('.uk-hud')!.classList.contains('uk-sheet-open'),
  };
});

const selected = (page: Page): Promise<string> => page.evaluate(() => String((window as unknown as { __game: { play: { mounted: { ui: { selected: string } } } } }).__game.play.mounted.ui.selected ?? ''));
const act = (page: Page, text: string) => page.locator('.uk-act', { hasText: text }).first();
const settle = (page: Page) => page.waitForTimeout(400);

function checkMain(name: string, step: string, l: Layout): void {
  const m = l.main;
  check(m !== null && m.on && m.hit && m.h >= MIN - 0.5, `${name} ${step}: the main action "${m?.text ?? 'none'}" is on screen and takes the tap (y ${m?.y.toFixed(0)}-${((m?.y ?? 0) + (m?.h ?? 0)).toFixed(0)} of ${l.vh}, ${m?.h.toFixed(0)} px high)`);
}
function checkControls(name: string, step: string, l: Layout): void {
  // (the tab row scrolls sideways: a tab past its edge is not "off screen")
  const small = l.controls.filter((c) => c.h < MIN - 0.5 || c.w < MIN - 0.5);
  const off = l.controls.filter((c) => !/uk-tab/.test(c.sel) && !(c.on && c.hit));
  check(small.length === 0 && off.length === 0, `${name} ${step}: ${l.controls.length} main controls are at least ${MIN} px and uncovered${[...small, ...off].map((c) => ` — "${c.text}" ${c.w.toFixed(0)}x${c.h.toFixed(0)}`).join('')}`);
}

async function open(device: string): Promise<{ page: Page; errors: string[]; close(): Promise<void> }> {
  const ctx = await oldArmies(browser.newContext({ ...devices[device] }));
  const page = await ctx.newPage();
  const errors: string[] = [];
  // (headless Chromium grants no wake lock: count what the page asks for and gives back)
  await page.addInitScript(() => {
    const w = window as unknown as { __awake: number };
    w.__awake = 0;
    Object.defineProperty(navigator, 'wakeLock', { value: { request: async () => {
      w.__awake++;
      const l = new EventTarget() as EventTarget & { release(): Promise<void> };
      l.release = async () => void (w.__awake--, l.dispatchEvent(new Event('release')));
      return l;
    } } });
  });
  page.on('pageerror', (e) => errors.push(String(e)));
  return { page, errors, close: () => ctx.close() };
}
/** A save at a phase, booted as ?scenario=phone (the app's test host). */
async function boot(page: Page, fixture: string, phase: number): Promise<void> {
  await page.route('**/scenarios/phone.json', (r) => r.fulfill({ json: { id: 'phone', fixture, rng_seed: 7, transition_to_phase: phase, disable_ai: true, steps: [] } }));
  await page.goto(`${srv.url}?scenario=phone`);
  await page.waitForSelector('#app[data-ready="true"]', { timeout: 120000 });
  await page.waitForSelector('#board-host svg g.unit', { timeout: 60000 });
  if (await page.locator('#handoff button').isVisible().catch(() => false)) await page.locator('#handoff button').tap();
  await page.locator('.uk-phase-banner').waitFor({ state: 'hidden', timeout: 10000 });
  await settle(page);
}
/** A model's centre on screen. */
const modelAt = (page: Page, unit: string): Promise<{ x: number; y: number; r: number }> => page.evaluate((u) => {
  const r = document.querySelector(`#board-host g.unit[data-unit="${u}"] g.model`)!.getBoundingClientRect();
  return { x: r.x + r.width / 2, y: r.y + r.height / 2, r: Math.min(r.width, r.height) / 2 };
}, unit);

async function movement(name: string, device: string): Promise<void> {
  const { page, errors, close } = await open(device);
  await boot(page, 'audit_baseline_postdeploy', 7);
  const shot = (s: string) => page.screenshot({ path: join(out, `phone-layout-${name}-${s}.png`) });
  const l = await layout(page);
  const portrait = l.vh > l.vw;
  if (portrait) check(l.board >= l.vh / 2, `${name}: the board takes ${Math.round((100 * l.board) / l.vh)}% of the screen's height`);
  else {
    const g = await page.evaluate(() => {
      const m = (document.querySelector('#board-host svg g.units') as SVGGElement).getScreenCTM()!;
      const side = document.querySelector('.uk-hud .uk-tabs')!.getBoundingClientRect();
      const b = document.querySelector('.uk-hud-board')!.getBoundingClientRect();
      return { k: Math.hypot(m.a, m.b), turned: Math.abs(m.b) > Math.abs(m.a), sideLeft: side.left, sideW: side.width, boardRight: b.right };
    });
    check(g.turned && g.k * 1760 >= l.vh * 0.9 && g.boardRight <= g.sideLeft + 1 && g.sideW >= 240, `${name}: the board lies down, ${Math.round(g.k * 2400)}x${Math.round(g.k * 1760)} px of ${l.vw}x${l.vh}, the ${Math.round(g.sideW)} px controls beside it`);
  }
  check(l.topbar <= 50 && l.scrollW <= l.vw, `${name}: the top bar is one row (${l.topbar.toFixed(0)} px) and the page does not scroll sideways (${l.scrollW} of ${l.vw})`);
  // (on its side there is room for both: the panel stands under the scores)
  check(!l.sheet, `${name}: the panel starts closed`);
  checkMain(name, 'Movement', l);
  checkControls(name, 'Movement', l);
  await shot('1-movement');

  // 3 forgiving taps: beside the Custodian Guard's first model, away from the others
  const unit = 'U_CUSTODIAN_GUARD_B';
  const m = await modelAt(page, unit);
  await page.touchscreen.tap(m.x, m.y + m.r + 10);
  await settle(page);
  check((await selected(page)) === unit, `${name}: a tap 10 px below the edge of a ${(2 * m.r).toFixed(0)} px model selects it`);
  const l2 = await layout(page);
  checkMain(name, 'unit selected', l2);
  checkControls(name, 'unit selected', l2);
  await shot('2-selected');

  // 8 the zoom buttons
  const zoomIn = page.locator('[data-zoom="unit"]');
  const zoomOut = page.locator('[data-zoom="board"]');
  const zb = (await zoomIn.boundingBox())!;
  const covered = await page.evaluate((b) => [...document.querySelectorAll('#board-host g.unit g.model')].filter((e) => {
    const q = e.getBoundingClientRect();
    return q.right > b.x && q.left < b.x + b.width && q.bottom > b.y && q.top < b.y + b.height;
  }).length, zb);
  check(zb.width >= MIN && zb.height >= MIN && !(await zoomOut.isVisible()), `${name}: "Unit" is offered (${zb.width}x${zb.height} px, over ${covered} models), "Board" is not`);
  await zoomIn.tap();
  await settle(page);
  const zoomed = await modelAt(page, unit);
  await shot('2b-zoomed');
  check(zoomed.r >= 2.5 * m.r && (await zoomOut.isVisible()) && !(await zoomIn.isVisible()), `${name}: one tap makes a ${(2 * m.r).toFixed(0)} px model ${(2 * zoomed.r).toFixed(0)} px`);
  await zoomOut.tap();
  await settle(page);
  const back = await modelAt(page, unit);
  check(Math.abs(back.r - m.r) < 0.5 && !(await zoomOut.isVisible()), `${name}: one tap shows the whole board again`);
  if (portrait) {
    // a model on the top edge: a finger that lands in the scores' row, just above the board
    const edge = await page.evaluate(() => {
      const top = document.querySelector('.uk-hud-board')!.getBoundingClientRect().top;
      const vp = document.querySelector('.uk-vp')!.getBoundingClientRect();
      const ms = [...document.querySelectorAll('#board-host g.unit')].map((g) => ({ id: (g as HTMLElement).dataset.unit, q: g.querySelector('g.model')?.getBoundingClientRect() })).filter((x) => x.q !== undefined && x.q.top - top < 14);
      const near = ms.sort((a, b) => Math.abs(a.q!.x - vp.x) - Math.abs(b.q!.x - vp.x))[0];
      return near === undefined ? null : { id: near.id, x: near.q!.x + near.q!.width / 2, y: top - 6 };
    });
    // (a Pixel 7's board has room to spare: no model on its slot's edge)
    if (edge !== null) {
      await page.touchscreen.tap(edge.x, edge.y);
      await settle(page);
      const open = await page.locator('.uk-vp-timeline:visible, .uk-vpt:visible, .uk-reserves:visible').count();
      check((await selected(page)) !== '' && open === 0, `${name}: a tap 6 px above the board, over a model at its edge, selects "${await selected(page)}" and opens no panel`);
    } else check(name === 'pixel', `${name}: no model at the slot's top edge`);
    const again = await modelAt(page, unit);
    await page.touchscreen.tap(again.x, again.y + again.r + 10);
    await settle(page);
  }

  // 4 a whole move, the panel closed throughout
  await act(page, 'Move').tap();
  await settle(page);
  const cdp = await page.context().newCDPSession(page);
  const a = await modelAt(page, unit);
  const touch = (type: string, pts: Array<{ x: number; y: number }>) => cdp.send('Input.dispatchTouchEvent', { type: type as 'touchStart', touchPoints: pts });
  await touch('touchStart', [a]);
  await page.waitForTimeout(600);
  // (towards the enemy: down, or left with the board on its side)
  const to = portrait ? { x: 0, y: 30 } : { x: -30, y: 0 };
  for (let i = 1; i <= 10; i++) await touch('touchMove', [{ x: a.x + (to.x * i) / 10, y: a.y + (to.y * i) / 10 }]);
  await page.waitForTimeout(150);
  // 9 the magnifier: clear of the finger, on screen, the ghost in its middle and several times larger, its inches in words
  const lens = await page.evaluate(([fx, fy]) => {
    const l = document.querySelector('.w40k-lens');
    if (l === null) return null;
    const q = l.getBoundingClientRect();
    const g = l.querySelector('g.ghost .ghost-model')!.getBoundingClientRect();
    const o = document.querySelector('#board-host g.ghost .ghost-model')!.getBoundingClientRect();
    return {
      clear: Math.hypot(Math.max(q.left - fx, 0, fx - q.right), Math.max(q.top - fy, 0, fy - q.bottom)),
      on: q.left >= 0 && q.top >= 0 && q.right <= innerWidth && q.bottom <= innerHeight,
      off: Math.hypot(g.x + g.width / 2 - q.x - q.width / 2, g.y + g.height / 2 - q.y - q.height / 2),
      times: g.width / o.width, text: document.querySelector('.w40k-lens-note')?.textContent ?? '',
    };
  }, [a.x + to.x, a.y + to.y] as const);
  await shot('2c-magnifier');
  check(lens !== null && lens.on && lens.clear >= 30 && lens.off < 10 && lens.times >= 3 && /\d"/.test(lens.text), `${name}: dragging shows the ghost ${lens?.times.toFixed(1)}x larger, ${lens?.clear.toFixed(0)} px from the finger: "${lens?.text}"`);
  await touch('touchEnd', []);
  await settle(page);
  check((await page.locator('.w40k-lens').count()) === 0, `${name}: the magnifier is gone when the finger lifts`);
  const staged = await layout(page);
  check(staged.main?.text === "End This Unit's Move" && !staged.sheet, `${name}: after a long-press drag the main action is "${staged.main?.text}", the panel still closed`);
  checkMain(name, 'move staged', staged);
  await shot('3-staged');
  await act(page, "End This Unit's Move").tap();
  await settle(page);
  const moved = await page.evaluate((u) => {
    const st = (window as unknown as { __game: { getState(): { units: Record<string, { flags?: { moved?: boolean } }> } } }).__game.getState();
    return st.units[u].flags?.moved === true;
  }, unit);
  check(moved, `${name}: the unit's move is confirmed from the action bar`);

  // 3b empty board, far from every model
  const empty = await page.evaluate(() => {
    const ms = [...document.querySelectorAll('#board-host g.unit g.model')].map((e) => e.getBoundingClientRect());
    const r = document.querySelector('.uk-hud-board')!.getBoundingClientRect();
    let best = { x: 0, y: 0, d: 0 };
    for (let x = r.x + 20; x < r.right - 20; x += 10) for (let y = r.y + 20; y < r.bottom - 20; y += 10) {
      const d = Math.min(...ms.map((q) => Math.hypot(q.x + q.width / 2 - x, q.y + q.height / 2 - y) - q.width / 2));
      if (d > best.d) best = { x, y, d };
    }
    return best;
  });
  await page.touchscreen.tap(empty.x, empty.y);
  await settle(page);
  check((await selected(page)) === '', `${name}: a tap on empty board (${empty.d.toFixed(0)} px from any model) selects nothing`);

  // 5 the sheet
  const tab = page.locator('[data-uk-hud-tab="controls"]');
  await tab.tap();
  await settle(page);
  const hash = await page.evaluate(() => getComputedStyle(document.querySelector('#state-hash')!).fontSize);
  const opened = await layout(page);
  check(opened.sheet && hash === '0px' && (await page.locator('#touch-tools').isVisible()), `${name}: the Controls tab opens the panel, without the debug line's state hash`);
  checkMain(name, 'panel open', opened);
  await shot('4-panel');
  await tab.tap();
  await settle(page);
  check(!(await layout(page)).sheet, `${name}: a second tap closes it`);

  // 6 ☰
  const inMenu = ['#btn-save-load', '#btn-surrender', '#btn-game-settings', '#btn-hotkey-help', '#btn-menu'];
  const visible = async (): Promise<number> => (await Promise.all(inMenu.map((s) => page.locator(s).isVisible()))).filter(Boolean).length;
  const before = await visible();
  await page.locator('#btn-topbar-more').tap();
  await settle(page);
  const during = await visible();
  await shot('5-menu');
  await page.touchscreen.tap(portrait ? empty.x : l.vw - 30, l.vh - 5 - 20);
  await settle(page);
  check(before === 0 && during === inMenu.length && (await visible()) === 0, `${name}: ☰ shows ${during} of ${inMenu.length} menu buttons, a tap elsewhere puts them away`);
  check(errors.length === 0, `${name}: no page errors${errors.length ? `: ${errors.slice(0, 3).join(' | ')}` : ''}`);
  await close();
}

/** The phone is turned in the hand mid-game: the board lies down and stands up again, the player's own turn of it kept. */
async function turnPhone(): Promise<void> {
  const { page, errors, close } = await open('iPhone 13');
  await boot(page, 'audit_baseline_postdeploy', 7);
  const at = (): Promise<{ rot: string; land: boolean; saved: number; w: number }> => page.evaluate(() => {
    const m = (document.querySelector('#board-host svg g.units') as SVGGElement).getScreenCTM()!;
    return { rot: document.querySelector('#board-host svg')!.getAttribute('data-rot') ?? '0', land: document.querySelector('.uk-hud')!.classList.contains('uk-land'), saved: Number(localStorage.getItem('w40k-board-rot') ?? 0), w: Math.round(Math.hypot(m.a, m.b) * 1760) };
  });
  const p0 = await at();
  await page.setViewportSize({ width: 750, height: 342 });
  await settle(page);
  const side = await at();
  await page.setViewportSize({ width: 390, height: 664 });
  await settle(page);
  const p1 = await at();
  check(!p0.land && side.land && side.rot === '90' && side.w > 300 && !p1.land && p1.rot === p0.rot && p1.w === p0.w && p1.saved === p0.saved && side.saved === p0.saved, `iphone: turned in the hand, the board lies down and stands up again (${JSON.stringify([p0, side, p1])})`);
  check(errors.length === 0, `iphone turned: no page errors${errors.length ? `: ${errors[0]}` : ''}`);
  await close();
}

async function phases(name: string, device: string): Promise<void> {
  for (const [step, fixture, phase] of [['Shooting', 'ork11e_orks_active', 8], ['Charge', 'audit_372_charge_modifier', 9], ['Fight', 'ork11e_orks_active', 10]] as const) {
    const { page, errors, close } = await open(device);
    await boot(page, fixture, phase);
    const l = await layout(page);
    checkMain(name, step, l);
    checkControls(name, step, l);
    await page.screenshot({ path: join(out, `phone-layout-${name}-${step.toLowerCase()}.png`) });
    check(errors.length === 0, `${name} ${step}: no page errors${errors.length ? `: ${errors[0]}` : ''}`);
    await close();
  }
}

/** Against the AI, from the menu to the first unit set down: the roll-off button used to be under the screen's edge. */
/** A phase begins: its banner and a notice stay on the board, off every button. */
async function banner(name: string, device: string): Promise<void> {
  const { page, errors, close } = await open(device);
  await boot(page, 'audit_baseline_postdeploy', 7);
  await act(page, 'End Movement').or(page.locator('.uk-end')).first().tap();
  // (measured by the page itself, once it has slid in; it is up for three seconds only)
  const measured = page.evaluate(() => new Promise<{ h: number; on: boolean; board: number } | null>((done) => {
    const t0 = performance.now();
    let up = 0;
    const look = (): void => {
      const e = document.querySelector('.uk-phase-banner') as HTMLElement;
      if (e.hidden) up = 0;
      else if (up === 0) up = performance.now();
      if (up > 0 && performance.now() - up > 900) {
        const q = e.getBoundingClientRect();
        const g = document.querySelector('.uk-hud-board')!.getBoundingClientRect();
        done({ h: q.height, on: q.top >= g.top - 1 && q.bottom <= g.bottom + 1 && q.left >= g.left - 1 && q.right <= g.right + 1, board: g.height });
      } else if (performance.now() - t0 > 15000) done(null);
      else requestAnimationFrame(look);
    };
    look();
  }));
  await page.locator('.uk-hud-prompt button', { hasText: 'End Movement Phase' }).tap();
  const b = await measured;
  if (b === null) throw new Error('no banner');
  await page.screenshot({ path: join(out, `phone-layout-${name}-banner.png`) });
  check(b.on && b.h <= 48, `${name}: a new phase's banner is a ${b.h.toFixed(0)} px line on the ${b.board.toFixed(0)} px board`);
  check(errors.length === 0, `${name} banner: no page errors${errors.length ? `: ${errors[0]}` : ''}`);
  await close();
}

async function vsAi(name: string, device: string): Promise<void> {
  const { page, errors, close } = await open(device);
  await page.goto(srv.url);
  await page.waitForSelector('#app[data-ready="true"]', { timeout: 120000 });
  const nudge = page.locator('#tutorial-nudge button').last();
  if (await nudge.isVisible().catch(() => false)) await nudge.tap();
  // 12 the Home Screen hint, put away for good
  const hint = page.locator('#home-screen-hint');
  await page.screenshot({ path: join(out, `phone-layout-${name}-menu.png`) });
  const told = (await hint.isVisible()) ? ((await hint.locator('p').textContent()) ?? '') : 'nothing';
  await hint.locator('[data-hint="no"]').tap();
  const kept = await page.evaluate(() => localStorage.getItem('w40k-home-screen-hint'));
  check(/Share.*Add to Home Screen/.test(told) && !(await hint.isVisible()) && kept === 'no', `${name}: the menu says how to add the game to the Home Screen ("${told}"); "Not now" is remembered`);
  await page.locator('#btn-new').tap();
  await page.locator('#mode').selectOption('vs_ai');
  await page.locator('#btn-start').tap();
  await page.locator('.uk-hud-prompt [data-uk-submit="assign"]').tap({ timeout: 60000 });
  await act(page, 'Roll off').waitFor({ state: 'visible', timeout: 60000 });
  checkMain(name, 'roll-off', await layout(page));
  await page.screenshot({ path: join(out, `phone-layout-${name}-rolloff.png`) });
  await act(page, 'Roll off').tap();
  // (the seeded first roll is 1 against 1: it used to change nothing on screen)
  const said = page.locator('.uk-hud-toast', { hasText: 'tied, roll again' });
  await said.waitFor({ state: 'visible', timeout: 5000 }).catch(() => undefined);
  await page.screenshot({ path: join(out, `phone-layout-${name}-tied.png`) });
  const tied = (await said.count()) > 0 ? await said.first().textContent() : 'nothing';
  const t = await layout(page);
  check(/Player 1 rolled 1, Player 2 rolled 1: tied, roll again!/.test(tied ?? ''), `${name}: a tied roll-off says so ("${tied}")`);
  checkControls(name, 'roll-off notice', t);
  check((await page.evaluate(() => (window as unknown as { __awake: number }).__awake)) === 1, `${name}: the screen is kept awake during the game`);
  // the winner's choice, the AI's own steps, then this seat's first deployment
  const choose = act(page, 'Choose a unit');
  for (let i = 0; i < 60 && !(await choose.isVisible()); i++) {
    const answer = page.locator('.uk-hud-prompt [data-uk-action]:not([disabled]):visible, #rolloff-ai button:visible').first();
    if (await answer.count()) await answer.tap({ timeout: 2000 }).catch(() => undefined);
    // (tied: roll again)
    else if (await act(page, 'Roll off').isVisible()) await act(page, 'Roll off').tap({ timeout: 2000 }).catch(() => undefined);
    await page.waitForTimeout(500);
  }
  checkMain(name, 'deployment', await layout(page));
  await choose.tap();
  await settle(page);
  const row = page.locator('#offboard-units button:not([disabled])').first();
  const b = await row.boundingBox();
  const l = await layout(page);
  check(l.sheet && b !== null && b.y >= 0 && b.y + b.height <= l.vh, `${name}: "Choose a unit" opens the panel at the list of units`);
  await row.tap();
  await settle(page);
  const l3 = await layout(page);
  check(!l3.sheet && /Place|Split|Deploy/.test(l3.main?.text ?? ''), `${name}: the pick closes the panel and offers "${l3.main?.text}"`);
  await page.screenshot({ path: join(out, `phone-layout-${name}-deployment.png`) });
  check(errors.length === 0, `${name} vs AI: no page errors${errors.length ? `: ${errors[0]}` : ''}`);
  await close();
}

try {
  await Promise.all([
    ...PHONES.map(([name, device]) => movement(name, device).catch((e) => check(false, `${name} movement run: ${String(e).slice(0, 300)}`))),
    turnPhone().catch((e) => check(false, `iphone turned run: ${String(e).slice(0, 300)}`)),
    banner('iphone', 'iPhone 13').catch((e) => check(false, `iphone banner run: ${String(e).slice(0, 300)}`)),
    banner('landscape', 'iPhone 13 landscape').catch((e) => check(false, `landscape banner run: ${String(e).slice(0, 300)}`)),
    phases('landscape', 'iPhone 13 landscape').catch((e) => check(false, `landscape phases run: ${String(e).slice(0, 300)}`)),
    phases('iphone', 'iPhone 13').catch((e) => check(false, `iphone phases run: ${String(e).slice(0, 300)}`)),
    vsAi('iphone', 'iPhone 13').catch((e) => check(false, `iphone vs AI run: ${String(e).slice(0, 300)}`)),
  ]);
} finally {
  await browser.close();
  await srv.close();
}
say(`${n - bad}/${n} checks passed`);
process.exit(bad === 0 ? 0 : 1);
