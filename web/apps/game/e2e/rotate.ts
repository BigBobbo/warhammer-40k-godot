// The game board's view rotation (USER DECISION 2026-12-24; Godot's Main.rotate_board_view / the touch toolbar's
// "Board"), end to end in the game app, desktop + phone: a hot-seat game (Orks P1 vs Custodes, Movement phase; scenario
// e2e/rotate-scenarios/rotate_move_shoot.json through the app's test host), then by real clicks / taps:
//   1 the Board button (desktop: the board panel's view controls; phone: the touch toolbar) turns the view 90°: the
//     board's SVG says data-rot="90" (landscape viewBox), the turn is kept on the device (localStorage) and a reload
//     comes back turned;
//   2 a MOVE on the turned board: a unit dragged by the mouse / one finger (its screen point through the turned group's CTM), the
//     engine records BEGIN_NORMAL_MOVE / CONFIRM_UNIT_MOVE and the models moved;
//   3 End Movement, then a SHOT: the shooter tapped on the turned board, a target picked, the targets confirmed and the
//     attack resolved (every prompt answered by its button), the engine records CONFIRM_TARGETS and dice;
//   4 the rotate_board key (GODOT DEFECT Y5-UI-V): fixed profile Shift+V turns it on; faithful V opens the VP Timeline.
//     4b (desktop, scenario rotate_move_shoot_fixed): the fixed profile live, Shift+V turns + stores, plain V opens the timeline.
// Screenshots: web/test-results/game-rotate/<device>-*.png.   Run (from web/): node apps/game/e2e/rotate.ts [--device desktop|phone]
/* eslint-disable @typescript-eslint/no-explicit-any -- Playwright page callbacks and in-page state are untyped JSON */
import { pinned } from '@w40k/ui-kit/testing';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

type Page = any;
const here = fileURLToPath(new URL('.', import.meta.url));
const app = resolve(here, '..');
const web = resolve(app, '../..');
const repo = resolve(web, '..');
const SCEN = join(here, 'rotate-scenarios');
const OUT = join(web, 'test-results', 'game-rotate');
mkdirSync(OUT, { recursive: true });
const arg = (name: string, def: string): string => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && i + 1 < process.argv.length ? process.argv[i + 1] : def;
};
const t0 = Date.now();
const say = (s: string): void => void process.stdout.write(`[${((Date.now() - t0) / 1000).toFixed(1)}s] ${s}\n`);
let failures = 0;
const check = (ok: boolean, what: string): void => {
  if (!ok) failures++;
  say(`${ok ? 'PASS' : 'FAIL'} ${what}`);
};

// ---- server: the app build, previewed with the fixture / scenario / engine-data mounts (as e2e/shooting.ts)
const FIXTURE_DIRS = [join(repo, '40k/tests/saves'), join(repo, '40k/saves')];
const GENERATED = join(web, 'packages/engine/src/data/generated');
type Req = { url?: string };
type Res = { setHeader(k: string, v: string): void; end(b: string | Uint8Array): void; statusCode: number };
function mount(req: Req, res: Res, next: () => void): void {
  const url = decodeURIComponent((req.url ?? '').split('?')[0]);
  let file: string | null = null;
  let type = 'application/json';
  let m: RegExpExecArray | null;
  if ((m = /\/engine-data\/([\w.-]+\.json)$/.exec(url))) file = join(GENERATED, m[1]);
  else if ((m = /\/fixtures\/([^/]+)\.w40ksave$/.exec(url))) {
    file = FIXTURE_DIRS.map((d) => join(d, `${m![1]}.w40ksave`)).find((f) => existsSync(f)) ?? null;
    type = 'application/octet-stream';
  } else if ((m = /\/scenarios\/([\w.-]+)\.json$/.exec(url))) file = join(SCEN, `${m[1]}.json`);
  else return next();
  if (file === null || !existsSync(file)) {
    res.statusCode = 404;
    res.end('');
    return;
  }
  res.setHeader('content-type', type);
  res.end(readFileSync(file));
}
process.env.VITE_W40K_TEST_HOOK = '1'; // a test build: main.ts installs window.__game and ?scenario= (release builds leave them out)
const { build, preview } = (await import('vite')) as unknown as { build(c: unknown): Promise<unknown>; preview(c: unknown): Promise<{ resolvedUrls: { local: string[] }; close(): Promise<void> }> };
const outDir = join(web, '.build', 'game-e2e-rotate');
const configFile = join(app, 'vite.config.mjs');
if (process.env.SKIP_BUILD !== '1') await build({ configFile, logLevel: 'warn', build: { outDir, emptyOutDir: true } });
const plugin = { name: 'rotate-e2e-mounts', configurePreviewServer(server: { middlewares: { use(fn: typeof mount): void } }) { server.middlewares.use(mount); } };
const srv = await preview({ configFile, logLevel: 'warn', plugins: [plugin], build: { outDir }, preview: { port: 0, host: '127.0.0.1', strictPort: false } });
const u0 = srv.resolvedUrls.local[0];
const base = u0.endsWith('/game/') ? u0 : `${u0.replace(/\/$/, '')}/game/`;
say(`app ${base}`);

const { chromium, devices } = (await import('playwright')) as unknown as { chromium: { launch(o?: unknown): Promise<any> }; devices: { [k: string]: any } };
const exe = process.env.PW_CHROMIUM ?? (existsSync('/opt/pw-browsers/chromium') ? '/opt/pw-browsers/chromium' : undefined);
const browser = await chromium.launch(exe ? { executablePath: exe } : {});

/** A board point (px) on screen: through the turned group's CTM (the board's own mapping when turned). */
const screenOf = (page: Page, x: number, y: number): Promise<{ x: number; y: number }> =>
  page.evaluate(([bx, by]: [number, number]) => {
    const svg = document.querySelector('#board-host svg') as SVGSVGElement;
    const g = (svg.querySelector('g.w40k-rot') as SVGGraphicsElement | null) ?? svg;
    const q = new DOMPoint(bx, by).matrixTransform(g.getScreenCTM()!);
    return { x: q.x, y: q.y };
  }, [x, y]);

const game = (page: Page): Promise<any> => page.evaluate(() => {
  const ui = (window as any).__game?.play?.mounted?.ui;
  const st = ui?.session?.state;
  if (!st) return null;
  return {
    phase: Number(st.meta.phase), active: Number(st.meta.active_player), history: ui.session.history.length,
    last: ui.session.history.slice(-8).map((h: any) => String((h.recorded ?? h.action)?.type ?? '')),
    rot: Number(document.querySelector('#board-host svg')?.getAttribute('data-rot') ?? 0),
    view: ui.viewRotation,
    stored: localStorage.getItem('w40k-board-rot'),
    handoff: [...document.querySelectorAll('#overlay button')].map((b) => (b.textContent ?? '').trim()),
    buttons: [...document.querySelectorAll('#board-host button[data-action-type], .uk-hud-prompt button')].filter((b) => (b as HTMLElement).offsetParent !== null && !(b as HTMLButtonElement).disabled).map((b) => ((b as HTMLElement).dataset.actionType ?? (b.textContent ?? '').trim())),
  };
});

/** Click (tap on a phone) a screen point. */
const press = async (page: Page, touch: boolean, p: { x: number; y: number }): Promise<void> => (touch ? page.touchscreen.tap(p.x, p.y) : page.mouse.click(p.x, p.y));

/** The hot-seat handoff cover ("I'm Player N"): answered. */
async function handoff(page: Page): Promise<boolean> {
  const b = page.locator('#overlay button').first();
  if (await b.count()) {
    await b.click();
    await page.waitForTimeout(250);
    return true;
  }
  return false;
}

async function run(dev: string | null, tag: string): Promise<void> {
  const ctx = await pinned(browser.newContext(dev ? { ...devices[dev] } : { viewport: { width: 1440, height: 1000 } }));
  const page = await ctx.newPage();
  const errs: string[] = [];
  page.on('pageerror', (e: unknown) => errs.push(String(e)));
  page.on('console', (m: any) => { if (m.type() === 'error') errs.push(m.text()); });
  const touch = !!dev;
  const shot = (what: string): Promise<void> => page.screenshot({ path: join(OUT, `${tag}-${what}.png`) });
  const boot = async (): Promise<void> => {
    await page.goto(`${base}?scenario=rotate_move_shoot`);
    await page.waitForSelector('#app[data-ready="true"], #boot-error', { timeout: 90000 });
    await page.waitForFunction(() => Number((window as any).__game?.play?.mounted?.ui?.session?.state?.meta?.phase) === 7, undefined, { timeout: 30000 });
    for (let i = 0; i < 3; i++) if (!(await handoff(page))) break;
  };
  await boot();
  check((await game(page)).rot === 0, `${tag}: the board starts unturned`);

  // 1 the Board button turns the view; kept on the device
  const btn = touch ? '#board-host button[data-touch="board-rotate"]' : '#board-host #board-rotate';
  check((await page.locator(btn).count()) === 1, `${tag}: the Board turn button is on the ${touch ? 'touch toolbar' : "board panel's view controls"}`);
  await page.locator(btn).first().scrollIntoViewIfNeeded();
  await (touch ? page.locator(btn).first().tap() : page.locator(btn).first().click());
  await page.waitForTimeout(300);
  let g = await game(page);
  const vb = await page.evaluate(() => document.querySelector('#board-host svg')?.getAttribute('viewBox') ?? '');
  check(g.rot === 90 && g.view === 90 && g.stored === '90', `${tag}: one press turns the view 90° (data-rot ${g.rot}, viewBox ${vb}) and keeps it on the device (localStorage ${g.stored})`);
  await page.reload();
  await boot();
  g = await game(page);
  check(g.rot === 90, `${tag}: a reload comes back turned (${g.rot}°)`);
  await shot('1-turned');

  // 2 a move on the turned board: a P1 unit that can move, dragged by its first model
  const mover = await page.evaluate(() => {
    const ui = (window as any).__game.play.mounted.ui;
    const ids = (ui.available().actions as any[]).filter((a) => a.type === 'BEGIN_NORMAL_MOVE').map((a) => String(a.actor_unit_id));
    const st = ui.session.state;
    return ids.map((id) => ({ id, ms: (st.units[id]?.models ?? []).filter((m: any) => m.alive !== false && m.position).map((m: any) => ({ x: m.position.x, y: m.position.y })) })).filter((u) => u.ms.length);
  });
  check(mover.length > 0, `${tag}: units that can move (${mover.map((u: any) => u.id).slice(0, 4).join(', ')})`);
  let moved = false;
  const h0 = (await game(page)).history;
  for (const u of mover.slice(0, 6)) {
    for (const [dx, dy] of [[0, 80], [0, -80], [80, 0], [-80, 0]]) {
      const m0 = u.ms[0];
      const drag = async (): Promise<void> => {
        await page.locator('#board-host svg').scrollIntoViewIfNeeded();
        const a = await screenOf(page, m0.x, m0.y), b = await screenOf(page, m0.x + dx, m0.y + dy);
        if (touch) {
          // a phone: one finger (CDP touch events, as a hand on the screen)
          const cdp = await ctx.newCDPSession(page);
          await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: a.x, y: a.y, id: 1 }] });
          for (let k = 1; k <= 10; k++) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: a.x + ((b.x - a.x) * k) / 10, y: a.y + ((b.y - a.y) * k) / 10, id: 1 }] });
          await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
          await cdp.detach();
        } else {
          await page.mouse.move(a.x, a.y);
          await page.mouse.down();
          for (let k = 1; k <= 10; k++) await page.mouse.move(a.x + ((b.x - a.x) * k) / 10, a.y + ((b.y - a.y) * k) / 10);
          await page.mouse.up();
        }
        await page.waitForTimeout(400);
      };
      await drag();
      // the move's start can open a stratagem window (unit_selected_to_move, e.g. Fungus Fuel Injection): no
      // stratagem, then the drag again on the move now begun
      const none = page.locator('.uk-hud-prompt button', { hasText: 'No stratagem' }).first();
      if (await none.count()) {
        await (touch ? none.tap() : none.click());
        await page.waitForTimeout(300);
        await drag();
      }
      // a refused drag (e.g. ending on another model) stages nothing: the next direction, the move still open
      const legal = await page.evaluate(() => (window as any).__game.play.mounted.ui.last?.verdict?.valid === true);
      if (!legal) continue;
      // a staged move: its confirm button
      for (const t of ['CONFIRM_UNIT_MOVE']) {
        const c = page.locator(`#board-host button[data-action-type="${t}"]`).first();
        if (await c.count() && await c.isEnabled()) { await c.click(); await page.waitForTimeout(300); }
      }
      g = await game(page);
      if (g.history > h0 && g.last.includes('CONFIRM_UNIT_MOVE')) {
        const after = await page.evaluate((id: string) => { const m = ((window as any).__game.play.mounted.ui.session.state.units[id].models as any[]).find((q) => q.alive !== false && q.position); return { x: m.position.x, y: m.position.y }; }, u.id);
        const d = Math.hypot(after.x - m0.x, after.y - m0.y);
        check(d > 20, `${tag}: ${u.id} moved by a drag on the turned board (${(d / 40).toFixed(1)}"; ${g.last.filter((x: string) => /MOVE/.test(x)).join(', ')})`);
        moved = true;
        break;
      }
      // not legal there: Escape (cancel any draft) and try the next direction
      await page.keyboard.press('Escape');
      await page.waitForTimeout(150);
    }
    if (moved) break;
  }
  check(moved, `${tag}: a real move was made on the turned board`);
  await shot('2-moved');

  // 3 End Movement, then a shot
  // (the game's phase bar: #phase-actions; windows and room decisions answered by their buttons, as e2e/custodes.ts)
  const clickFirst = async (sels: string[]): Promise<string> => {
    for (const sel of sels) {
      const c = page.locator(sel).first();
      if (await c.count() && await c.isVisible().catch(() => false) && await c.isEnabled().catch(() => false)) { await c.click(); await page.waitForTimeout(300); return sel; }
    }
    return '';
  };
  const DECLINE = ['#decline-window', '.decision.room button[data-ui="room-decide"]'];
  // a prompt's own way out (no stratagem / decline / skip), never one of its options
  const promptOut = async (): Promise<boolean> => {
    const c = page.locator('.uk-hud-prompt button:not([disabled])', { hasText: /^\s*(No stratagem|Decline|Skip|Done|Don't|No|Pass|Continue|OK)\b/i }).first();
    if (await c.count() && await c.isVisible().catch(() => false)) { await c.click(); await page.waitForTimeout(300); return true; }
    return false;
  };
  // (the phase bar's button, then its "End Movement Phase?" confirmation in the HUD prompt)
  const END_MOVE = ['.uk-hud-prompt button:has-text("End Movement Phase"):not([disabled])', '#phase-actions button[data-action-type="END_MOVEMENT"]:not([disabled])', 'button[data-action-type="END_MOVEMENT"]:not([disabled])', 'button:has-text("End Movement Phase"):not([disabled])'];
  await clickFirst(END_MOVE);
  for (let i = 0; i < 40; i++) {
    g = await game(page);
    if (g.phase === 8 && g.active === 1 && !g.handoff.length) break;
    if (await handoff(page)) continue;
    // windows / decisions on the way (Overwatch for the Custodes, ...): declined by their buttons
    if (await clickFirst(DECLINE)) continue;
    if (await promptOut()) continue;
    if (i === 10) say(`  prompt: ${(await page.locator('.uk-hud-prompt').first().innerText().catch(() => '')).slice(0, 600).replace(/\n/g, ' | ')}`);
    if (g.phase === 7) await clickFirst(END_MOVE);
    await page.waitForTimeout(250);
  }
  check(g.phase === 8, `${tag}: End Movement -> the Shooting phase (phase ${g.phase}${g.phase !== 8 ? `; buttons ${JSON.stringify(g.buttons)}, last ${g.last.join(',')}` : ''})`);
  const shooters = await page.evaluate(() => ((window as any).__game.play.mounted.ui.available().actions as any[]).filter((a) => a.type === 'SELECT_SHOOTER').map((a) => String(a.actor_unit_id)));
  let shotDone = false;
  for (const sid of shooters.slice(0, 6)) {
    const m = await page.evaluate((id: string) => { const q = ((window as any).__game.play.mounted.ui.session.state.units[id].models as any[]).find((x) => x.alive !== false && x.position); return q ? { x: q.position.x, y: q.position.y } : null; }, sid);
    if (!m) continue;
    await page.locator('#board-host svg').scrollIntoViewIfNeeded();
    await press(page, touch, await screenOf(page, m.x, m.y));
    await page.waitForTimeout(400);
    const tgt = page.locator('#board-host button[data-ui="shoot-target"]').first();
    if (!(await tgt.count())) {
      const gg = await game(page);
      say(`  ${sid}: no target button after the tap (last ${gg.last.slice(-3).join(',')}; buttons ${JSON.stringify(gg.buttons).slice(0, 300)}; shooter ${await page.evaluate(() => String((window as any).__game.play.mounted.ui.session.state.phase_state?.shooting?.active_shooter_id ?? ''))})`);
      continue;
    }
    await tgt.click();
    await page.waitForTimeout(300);
    await shot('3-target');
    for (let i = 0; i < 60; i++) {
      g = await game(page);
      // the attack rolled: its hits (RESOLVE_WEAPON_SEQUENCE / RESOLVE_SHOOTING); then the rest by "Fast roll the rest"
      if (g.last.some((x: string) => /RESOLVE_WEAPON_SEQUENCE|RESOLVE_SHOOTING|ROLL_DICE|APPLY_SAVES/.test(x)) && g.last.includes('CONFIRM_TARGETS')) {
        shotDone = true;
        await shot('3-rolled');
        await clickFirst(['button:has-text("Fast roll the rest"):not([disabled])']);
        for (let k = 0; k < 20; k++) { if (await handoff(page)) continue; if (!(await clickFirst(['button:has-text("Fast roll the rest"):not([disabled])', 'button:has-text("Roll to wound"):not([disabled])', ...DECLINE])) && !(await promptOut())) break; }
        g = await game(page);
        break;
      }
      if (await handoff(page)) continue;
      const clicked = (await clickFirst(['button[data-action-type="CONFIRM_TARGETS"]:not([disabled])', 'button[data-action-type="RESOLVE_SHOOTING"]:not([disabled])', 'button[data-action-type="CONTINUE_SEQUENCE"]:not([disabled])', ...DECLINE])) || (await promptOut());
      if (!clicked) await page.waitForTimeout(200);
    }
    if (shotDone) {
      const log = await page.evaluate(() => ((window as any).__game.play.mounted.ui.session.history as any[]).map((h) => String((h.recorded ?? h.action)?.type ?? '')));
      check(log.includes('SELECT_SHOOTER') && log.includes('ASSIGN_TARGET') && log.includes('CONFIRM_TARGETS') && log.includes('RESOLVE_WEAPON_SEQUENCE'), `${tag}: ${sid} shot on the turned board (SELECT_SHOOTER by a tap, ASSIGN_TARGET, CONFIRM_TARGETS, the dice rolled; then ${g.last.slice(-3).join(', ')})`);
      break;
    }
  }
  check(shotDone, `${tag}: a real shot was made on the turned board`);
  await shot('3-shot');

  // 4 the rotate_board key (desktop) per GODOT DEFECT Y5-UI-V: Godot binds V to it and to the VP Timeline, and the
  // timeline wins. Fixed profile: Shift+V turns the view; faithful: V opens the VP Timeline and the view stays.
  if (!touch) {
    const fixed = await page.evaluate(() => {
      const d = (window as any).__game.play.mounted.ui.session.ctx.settings.godotDefects as Set<string> | undefined;
      return d !== undefined && !d.has('Y5-UI-V');
    });
    await page.locator('#board-host svg').hover();
    const before = g.rot;
    await page.keyboard.press(fixed ? 'Shift+V' : 'v');
    await page.waitForTimeout(300);
    g = await game(page);
    if (fixed) check(g.rot === (before + 90) % 360 && g.stored === String(g.rot), `${tag}: Shift+V (rotate_board, Y5-UI-V fixed) turns the view on (${g.rot}°, kept ${g.stored})`);
    else check(g.rot === before && (await page.locator('.uk-vp-timeline').isVisible()), `${tag}: V opens the VP Timeline and the view stays at ${g.rot}° (Y5-UI-V faithful: Godot's V)`);
    await shot('4-v');
  }
  check(errs.length === 0, `${tag}: no page errors${errs.length ? `: ${errs.slice(0, 3).join(' | ')}` : ''}`);
  await ctx.close();
}

/**
 * 4b the fixed profile's keys, live (C1's ask): scenario rotate_move_shoot_fixed (meta.rules_profile fixed Y5-UI-V),
 * desktop: Shift+V (rotate_board) turns the view and stores it; plain V opens the VP Timeline and leaves the turn.
 */
async function runFixedKeys(): Promise<void> {
  const tag = 'desktop-fixed';
  const ctx = await pinned(browser.newContext({ viewport: { width: 1440, height: 1000 } }));
  const page = await ctx.newPage();
  const errs: string[] = [];
  page.on('pageerror', (e: unknown) => errs.push(String(e)));
  page.on('console', (m: any) => { if (m.type() === 'error') errs.push(m.text()); });
  await page.goto(`${base}?scenario=rotate_move_shoot_fixed`);
  await page.waitForSelector('#app[data-ready="true"], #boot-error', { timeout: 90000 });
  await page.waitForFunction(() => Number((window as any).__game?.play?.mounted?.ui?.session?.state?.meta?.phase) === 7, undefined, { timeout: 30000 });
  for (let i = 0; i < 3; i++) if (!(await handoff(page))) break;
  await page.locator('.uk-phase-banner').waitFor({ state: 'hidden', timeout: 6000 }).catch(() => undefined);
  const fixed = await page.evaluate(() => {
    const d = (window as any).__game.play.mounted.ui.session.ctx.settings.godotDefects as Set<string> | undefined;
    return d !== undefined && !d.has('Y5-UI-V');
  });
  check(fixed, `${tag}: the game plays Y5-UI-V fixed (the scenario's rules_profile)`);
  await page.locator('#board-host svg').hover();
  let g = await game(page);
  const before = g.rot;
  await page.keyboard.press('Shift+V');
  await page.waitForTimeout(300);
  g = await game(page);
  const tl1 = await page.locator('.uk-vp-timeline').isVisible();
  check(g.rot === (before + 90) % 360 && g.stored === String(g.rot) && !tl1, `${tag}: Shift+V (rotate_board) turns the view (${before}° -> ${g.rot}°, kept ${g.stored}); no VP Timeline`);
  await page.screenshot({ path: join(OUT, `${tag}-4-shift-v.png`) });
  const turned = g.rot;
  await page.keyboard.press('v');
  await page.waitForTimeout(300);
  g = await game(page);
  check(g.rot === turned && g.stored === String(turned) && (await page.locator('.uk-vp-timeline').isVisible()), `${tag}: plain V opens the VP Timeline and leaves the turn at ${g.rot}° (kept ${g.stored})`);
  await page.screenshot({ path: join(OUT, `${tag}-4-v.png`) });
  check(errs.length === 0, `${tag}: no page errors${errs.length ? `: ${errs.slice(0, 3).join(' | ')}` : ''}`);
  await ctx.close();
}

try {
  const which = arg('device', 'both');
  if (which !== 'phone') await run(null, 'desktop');
  if (which !== 'phone') await runFixedKeys();
  if (which !== 'desktop') await run('Pixel 7', 'phone');
} catch (e) {
  failures++;
  say(String((e as Error)?.stack ?? e));
} finally {
  await browser.close();
  await srv.close();
}
say(failures ? `${failures} FAILED; screenshots in ${OUT}` : `all passed; screenshots in ${OUT}`);
process.exit(failures ? 1 : 0);
