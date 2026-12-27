// Phase 5 (P5.1 / row 13): the board's touch path in the REAL game app, as Godot's TouchInputAdapter (two fingers
// pan / pinch-zoom the camera, the on-screen toolbar for the keys a phone has no keys for: zoom, Fit, Tape, LoS,
// Info, Esc), and on desktop the wheel zoom and a drag on empty board panning the zoomed camera.
// Scenario charge_declare_roll (fixture audit_372_charge_modifier, Charge phase, P2 Orks): the board as it loads.
//   phone (iPhone 13): the touch controls show (a row in the board's panel); + zooms; a pinch (CDP multi-touch) zooms about the fingers; a two-finger
//     drag pans; Tape + two taps measures; LoS draws the overview; a tap on a unit + Info opens its datasheet, Esc
//     closes it; Fit returns to the whole board; a second finger cancels a one-finger model drag;
//   desktop: no toolbar (a fine pointer); the wheel zooms about the cursor; a drag on empty board pans; Fit by API.
//
//   node packages/game-test/scripts/touch-camera-app.ts [--device desktop|phone]   (both by default)
import { pinned } from '@w40k/ui-kit/testing';
import { copyFileSync, existsSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, devices } from 'playwright';
import type { CDPSession, Page } from 'playwright';
import { startAppServer } from './host-server.ts';

type Dict = { [key: string]: unknown };
interface GameApi {
  getState(): Dict;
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

interface Cam {
  zoom: number;
  /** on-screen px per board px (the viewBox's "meet" scale) */
  scale: number;
  vb: number[];
  gesture: string;
  measuring: string;
  los: string;
}
const cam = (page: Page): Promise<Cam> =>
  page.evaluate(() => {
    const host = document.getElementById('board-host')!;
    const b = (host.querySelector('[data-zoom]') ?? host) as HTMLElement;
    const svg = host.querySelector('svg')!;
    const vb = (svg.getAttribute('viewBox') ?? '').split(/\s+/).map(Number);
    const r = svg.getBoundingClientRect();
    return { zoom: Number(b.dataset.zoom ?? 1), scale: Math.min(r.width / vb[2], r.height / vb[3]), vb, gesture: b.dataset.gesture ?? '', measuring: b.dataset.measuring ?? '', los: b.dataset.los ?? '' };
  });

/** The centre of the board's visible svg area (on screen). */
const boardCentre = (page: Page): Promise<{ x: number; y: number }> =>
  page.evaluate(() => {
    const r = document.querySelector('#board-host svg')!.getBoundingClientRect();
    const vh = window.innerHeight;
    return { x: r.x + r.width / 2, y: Math.min(r.y + r.height / 2, r.y + (Math.min(r.bottom, vh) - r.y) / 2) };
  });

/** A screen point on empty board (no token, no toolbar) near (x, y). */
const emptyNear = (page: Page, x: number, y: number): Promise<{ x: number; y: number } | null> =>
  page.evaluate(([x0, y0]) => {
    for (let d = 0; d < 200; d += 10) {
      for (const [dx, dy] of [[d, 0], [-d, 0], [0, d], [0, -d], [d, d], [-d, -d]]) {
        const el = document.elementFromPoint(x0 + dx, y0 + dy);
        if (el && el.closest('#board-host svg') && !el.closest('g.unit') ) return { x: x0 + dx, y: y0 + dy };
      }
    }
    return null;
  }, [x, y]);

async function touch(client: CDPSession, type: 'touchStart' | 'touchMove' | 'touchEnd', pts: Array<{ x: number; y: number; id: number }>): Promise<void> {
  await client.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : pts.map((p) => ({ x: p.x, y: p.y, id: p.id, radiusX: 4, radiusY: 4, force: 1 })) });
}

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
    await page.goto(`${server.url}?scenario=charge_declare_roll`);
    await page.waitForFunction(() => document.querySelector('[data-ready="true"]') !== null, null, { timeout: 90000 });
    await page.waitForSelector('#board-host svg g.unit g.model', { timeout: 60000 });
    for (let i = 0; i < 3 && (await page.locator('#handoff button').first().isVisible().catch(() => false)); i++) {
      await page.locator('#handoff button').first().click();
      await page.waitForTimeout(400);
    }
    await page.waitForTimeout(400);
    // the camera's input events for a host (AI2's tutorial T1 checklist): w40k-camera on the board host
    await page.evaluate(() => {
      const w = window as unknown as { __camEv: string[] };
      w.__camEv = [];
      document.addEventListener('w40k-camera', (e) => w.__camEv.push(String((e as CustomEvent).detail?.gesture)), true);
    });
    const camEvents = (): Promise<string[]> => page.evaluate(() => (window as unknown as { __camEv: string[] }).__camEv);
    const bar = page.locator('#touch-tools');
    const c0 = await cam(page);
    if (phone) {
      const client = await page.context().newCDPSession(page);
      // the board panel may sit behind the HUD's Controls tab on a phone
      const reveal = async (): Promise<void> => {
        if (await page.locator('#touch-tools').first().isVisible().catch(() => false)) return;
        const tab = page.locator('button', { hasText: /^Controls$/ }).first();
        if ((await tab.count()) && (await tab.isVisible().catch(() => false))) await tab.tap();
        await page.waitForTimeout(200);
      };
      await reveal();
      const tools = await page.evaluate(() => [...document.querySelectorAll('#touch-tools button[data-touch]')].map((b) => b.getAttribute('data-touch')));
      // Godot's (zoom, Fit, Board, Tape, LoS, Info, Esc: TouchInputAdapter._build_toolbar, "Board" = rotate_board_view after
      // Fit), then the keyboard-only tools a phone had no key for (Z4: Threat, Clear, Vision, Probe, Rings, Grid, and Hint
      // with the AI data)
      check(/^zoom-in,zoom-out,fit,board-rotate,tape,los,info,esc,threat,clear,vision,probe,rings,grid(,hint)?$/.test(tools.join(',')), `${dev}: the touch controls show in the board's panel (${tools.join(', ')})`);
      const tap = async (id: string): Promise<void> => {
        await reveal();
        await page.locator(`#touch-tools button[data-touch="${id}"]`).first().tap();
        await page.waitForTimeout(250);
      };
      await tap('zoom-in');
      const c1 = await cam(page);
      check(Math.abs(c1.zoom - 1.25) < 0.01 && Math.abs(c1.scale / c0.scale - 1.25) < 0.01, `${dev}: "+" zooms the camera (zoom ${c1.zoom}: ${c0.scale.toFixed(3)} -> ${c1.scale.toFixed(3)} screen px per board px)`);
      // a pinch out about the centre: the fingers 80 px apart spread to 160 px -> x2
      const ctr = await boardCentre(page);
      await touch(client, 'touchStart', [{ x: ctr.x - 40, y: ctr.y, id: 1 }, { x: ctr.x + 40, y: ctr.y, id: 2 }]);
      for (let k = 1; k <= 8; k++) await touch(client, 'touchMove', [{ x: ctr.x - 40 - 5 * k, y: ctr.y, id: 1 }, { x: ctr.x + 40 + 5 * k, y: ctr.y, id: 2 }]);
      const during = await cam(page);
      await touch(client, 'touchEnd', []);
      await page.waitForTimeout(200);
      const c2 = await cam(page);
      check(during.gesture === 'on' && Math.abs(c2.zoom - 2.5) < 0.08 && Math.abs(c2.scale / c0.scale - c2.zoom) < 0.02, `${dev}: a two-finger pinch zooms about the fingers (${c1.zoom} x 2 -> ${c2.zoom}; ${c2.scale.toFixed(3)} px per board px)`);
      // a two-finger drag: the camera follows the fingers (the view moves right / down -> the window's x / y fall).
      // An axis the whole board fits in stays centred (BoardCamera's clamp): on a short phone board row (the bottom
      // sheet takes 46%) the portrait board is still narrower than the x2.5 view, so "+" until the view is inside the
      // board on both axes, and both must then follow the fingers
      let cz = c2;
      for (let k = 0; k < 4 && !(cz.vb[2] < 1760 - 1 && cz.vb[3] < 2400 - 1); k++) { await tap('zoom-in'); cz = await cam(page); }
      check(cz.vb[2] < 1760 - 1 && cz.vb[3] < 2400 - 1, `${dev}: zoomed in until the view is inside the board on both axes (zoom ${cz.zoom}, view ${cz.vb[2].toFixed(0)} x ${cz.vb[3].toFixed(0)} of 1760 x 2400)`);
      const p = { x: ctr.x, y: ctr.y };
      await touch(client, 'touchStart', [{ x: p.x - 30, y: p.y, id: 3 }, { x: p.x + 30, y: p.y, id: 4 }]);
      for (let k = 1; k <= 6; k++) await touch(client, 'touchMove', [{ x: p.x - 30 + 10 * k, y: p.y + 8 * k, id: 3 }, { x: p.x + 30 + 10 * k, y: p.y + 8 * k, id: 4 }]);
      await touch(client, 'touchEnd', []);
      await page.waitForTimeout(200);
      const c3 = await cam(page);
      check(c3.vb[0] < cz.vb[0] - 1 && c3.vb[1] < cz.vb[1] - 1 && Math.abs(c3.zoom - cz.zoom) < 0.01, `${dev}: a two-finger drag pans the camera (x ${cz.vb[0].toFixed(0)} -> ${c3.vb[0].toFixed(0)}, y ${cz.vb[1].toFixed(0)} -> ${c3.vb[1].toFixed(0)})`);
      const pev = await camEvents();
      check(pev.includes('zoom_in') && pev.some((g) => g.startsWith('pan_')), `${dev}: + / pinch / two-finger pan are announced as w40k-camera events (${[...new Set(pev)].join(', ')})`);
      await page.screenshot({ path: join(OUT, `touch-camera-zoomed-${dev}.png`) });
      copyFileSync(join(OUT, `touch-camera-zoomed-${dev}.png`), join(EVIDENCE, `13-touch-zoomed-${dev}.png`));
      // Tape: armed by the button, then two taps on the board measure
      await tap('tape');
      const armed = await cam(page);
      const a = await emptyNear(page, ctr.x - 60, ctr.y);
      const b = await emptyNear(page, ctr.x + 60, ctr.y + 40);
      if (a) await page.touchscreen.tap(a.x, a.y);
      await page.waitForTimeout(150);
      if (b) await page.touchscreen.tap(b.x, b.y);
      await page.waitForTimeout(250);
      const tape = await page.evaluate(() => ({ lines: document.querySelectorAll('#board-host svg g.measuring-tape line').length, text: document.querySelector('#board-host svg g.measuring-tape text')?.textContent ?? '' }));
      check(armed.measuring !== '' && tape.lines > 0 && /"/.test(tape.text), `${dev}: Tape arms the measuring tape and two taps measure (${tape.text})`);
      await page.screenshot({ path: join(OUT, `touch-tape-${dev}.png`) });
      copyFileSync(join(OUT, `touch-tape-${dev}.png`), join(EVIDENCE, `13-touch-tape-${dev}.png`));
      await tap('tape');
      check((await cam(page)).measuring === '', `${dev}: Tape again closes it`);
      // LoS: the held-L overview, toggled by a tap
      await tap('los');
      const los = await cam(page);
      check(los.los !== '' && (await page.locator('#board-host svg g.los-overview').count()) === 1, `${dev}: LoS shows the line-of-sight overview (${los.los} line(s))`);
      await tap('los');
      check((await page.locator('#board-host svg g.los-overview').count()) === 0, `${dev}: LoS again hides it`);
      // Info: a tap on a unit, then Info -> its datasheet; Esc closes it
      await tap('fit');
      const c4 = await cam(page);
      check(c4.zoom === 1, `${dev}: Fit returns to the whole board (zoom ${c4.zoom})`);
      const unit = await page.evaluate(() => {
        const st = (window as unknown as { __game: GameApi }).__game.getState() as { meta: { active_player: number }; units: { [k: string]: { owner: number } } };
        const g = [...document.querySelectorAll('#board-host svg g.unit')].find((x) => st.units[x.getAttribute('data-unit') ?? '']?.owner === st.meta.active_player && x.querySelector('g.model:not(.dead)'));
        const m = g?.querySelector('g.model:not(.dead)');
        if (!g || !m) return null;
        const r = m.getBoundingClientRect();
        return { id: g.getAttribute('data-unit') ?? '', x: r.x + r.width / 2, y: r.y + r.height / 2 };
      });
      if (unit) await page.touchscreen.tap(unit.x, unit.y);
      await page.waitForTimeout(300);
      await tap('info');
      const sheet = await page.evaluate(() => document.getElementById('datasheet-modal')?.getAttribute('data-unit') ?? '');
      check(unit !== null && sheet === unit.id, `${dev}: a tapped unit + Info opens its datasheet (${sheet})`);
      await page.screenshot({ path: join(OUT, `touch-info-${dev}.png`) });
      // (the modal covers the panel: its own ✕ closes it on a touchscreen)
      await page.locator('#datasheet-close').tap();
      await page.waitForTimeout(250);
      check((await page.locator('#datasheet-modal').count()) === 0, `${dev}: its ✕ closes it`);
      // Esc: backs out of the armed tape (MeasuringTapeManager cancel_or_exit), as the Esc key does
      await tap('tape');
      const armed2 = (await cam(page)).measuring;
      await tap('esc');
      check(armed2 !== '' && (await cam(page)).measuring === '', `${dev}: Esc backs out of the armed tape`);
      // a second finger turns a one-finger model drag into a gesture: the model is not moved
      if (unit) {
        const before = await page.evaluate((u: string) => JSON.stringify(((window as unknown as { __game: GameApi }).__game.getState() as { units: { [k: string]: { models: unknown[] } } }).units[u].models.map((m) => (m as { position?: unknown }).position)), unit.id);
        await touch(client, 'touchStart', [{ x: unit.x, y: unit.y, id: 5 }]);
        await touch(client, 'touchMove', [{ x: unit.x + 30, y: unit.y, id: 5 }]);
        await touch(client, 'touchStart', [{ x: unit.x + 30, y: unit.y, id: 5 }, { x: unit.x + 30, y: unit.y + 120, id: 6 }]);
        await touch(client, 'touchMove', [{ x: unit.x + 40, y: unit.y, id: 5 }, { x: unit.x + 40, y: unit.y + 140, id: 6 }]);
        await touch(client, 'touchEnd', []);
        await page.waitForTimeout(300);
        const after = await page.evaluate((u: string) => JSON.stringify(((window as unknown as { __game: GameApi }).__game.getState() as { units: { [k: string]: { models: unknown[] } } }).units[u].models.map((m) => (m as { position?: unknown }).position)), unit.id);
        const ghost = await page.locator('#board-host svg .ghost, #board-host svg g.drag-ghost').count();
        check(after === before && ghost === 0, `${dev}: a second finger cancels the one-finger drag of ${unit.id} (no move, no ghost)`);
      }
      await page.screenshot({ path: join(OUT, `touch-toolbar-${dev}.png`) });
      copyFileSync(join(OUT, `touch-toolbar-${dev}.png`), join(EVIDENCE, `13-touch-toolbar-${dev}.png`));
    } else {
      check((await bar.count()) === 0, `${dev}: no touch controls with a mouse (a fine pointer)`);
      const ctr = await boardCentre(page);
      const e0 = await emptyNear(page, ctr.x, ctr.y);
      const toBoard = (x: number, y: number): Promise<{ x: number; y: number }> =>
        page.evaluate(([px, py]) => {
          const svg = document.querySelector('#board-host svg') as SVGSVGElement;
          const p = new DOMPoint(px, py).matrixTransform(svg.getScreenCTM()!.inverse());
          return { x: p.x, y: p.y };
        }, [x, y]);
      await page.mouse.move(e0!.x, e0!.y);
      const under0 = await toBoard(e0!.x, e0!.y);
      for (let i = 0; i < 4; i++) await page.mouse.wheel(0, -100);
      await page.waitForTimeout(300);
      const c1 = await cam(page);
      check(c1.zoom > 1.5 && Math.abs(c1.scale / c0.scale - c1.zoom) < 0.02, `${dev}: the wheel zooms about the cursor (zoom ${c1.zoom}: ${c0.scale.toFixed(3)} -> ${c1.scale.toFixed(3)} px per board px)`);
      // the board point under the cursor stays put (zoom_at)
      const under1 = await toBoard(e0!.x, e0!.y);
      const e1 = await emptyNear(page, e0!.x, e0!.y);
      await page.mouse.move(e1!.x, e1!.y);
      await page.mouse.down();
      await page.mouse.move(e1!.x + 60, e1!.y + 40, { steps: 6 });
      await page.mouse.up();
      await page.waitForTimeout(200);
      const c2 = await cam(page);
      const ev = await camEvents();
      check(ev.includes('zoom_in') && ev.some((g) => g.startsWith('pan_')), `${dev}: the camera's input is announced as w40k-camera events (${[...new Set(ev)].join(', ')})`);
      check(c2.vb[0] < c1.vb[0] - 1 && c2.vb[1] < c1.vb[1] - 1, `${dev}: a drag on empty board pans the zoomed camera (x ${c1.vb[0].toFixed(0)} -> ${c2.vb[0].toFixed(0)})`);
      check(Math.hypot(under1.x - under0.x, under1.y - under0.y) < 2, `${dev}: the board point under the cursor stays put while zooming (${under0.x.toFixed(0)},${under0.y.toFixed(0)} -> ${under1.x.toFixed(0)},${under1.y.toFixed(0)})`);
      await page.screenshot({ path: join(OUT, `touch-camera-zoomed-${dev}.png`) });
      copyFileSync(join(OUT, `touch-camera-zoomed-${dev}.png`), join(EVIDENCE, `13-wheel-zoomed-${dev}.png`));
      for (let i = 0; i < 12; i++) await page.mouse.wheel(0, 100);
      await page.waitForTimeout(300);
      check((await cam(page)).zoom === 1, `${dev}: wheeling back out returns to the fit view`);
      // KeybindingManager zoom_in '=' / zoom_out '-' (Godot cursor_focused_zoom): about the cursor resting on the board
      const e2 = await emptyNear(page, ctr.x, ctr.y + 60); // the centre column: off it the x clamp (a portrait board in a wide frame) recentres, as for the wheel
      await page.mouse.move(e2!.x, e2!.y);
      const k0 = await toBoard(e2!.x, e2!.y);
      await page.keyboard.press('Equal');
      await page.keyboard.press('Equal');
      const ck = await cam(page);
      const k1 = await toBoard(e2!.x, e2!.y);
      check(ck.zoom > 1.5 && Math.hypot(k1.x - k0.x, k1.y - k0.y) < 2, `${dev}: '=' zooms in about the cursor (zoom ${ck.zoom}; board point ${k0.x.toFixed(0)},${k0.y.toFixed(0)} -> ${k1.x.toFixed(0)},${k1.y.toFixed(0)})`);
      await page.keyboard.press('Minus');
      await page.keyboard.press('Minus');
      check((await cam(page)).zoom === 1, `${dev}: '-' zooms back out to the fit view`);
      // gap sweep rows 62-64 (Main: camera_pan_* held, fit_view_board F, fit_view_selection Shift+F)
      await page.keyboard.press('Equal');
      await page.keyboard.press('Equal');
      await page.keyboard.press('Equal');
      const p0 = await cam(page);
      await page.keyboard.down('ArrowRight');
      await page.waitForTimeout(400);
      await page.keyboard.up('ArrowRight');
      await page.keyboard.down('KeyS');
      await page.waitForTimeout(300);
      await page.keyboard.up('KeyS');
      const p1 = await cam(page);
      check(p1.vb[0] > p0.vb[0] + 5 && p1.vb[1] > p0.vb[1] + 5, `${dev}: holding → / S pans the zoomed camera right / down (x ${p0.vb[0].toFixed(0)} -> ${p1.vb[0].toFixed(0)}, y ${p0.vb[1].toFixed(0)} -> ${p1.vb[1].toFixed(0)})`);
      await page.keyboard.press('KeyF');
      check((await cam(page)).zoom === 1, `${dev}: F fits the whole board again (fit_view_board)`);
      const uid = await page.evaluate(() => {
        const ui = (window as unknown as { __game: { play: { mounted: { ui: { select(u: string): void; state: { units: Record<string, { owner: number; models: Array<{ alive?: boolean; position?: unknown }> }> } } } } } }).__game.play.mounted.ui;
        const id = Object.keys(ui.state.units).find((k) => ui.state.units[k].models.some((m) => m.alive !== false && m.position)) ?? '';
        ui.select(id);
        return id;
      });
      await page.keyboard.press('Shift+KeyF');
      const sf = await cam(page);
      const centred = await page.evaluate((u: string) => {
        const g = document.querySelector(`#board-host svg g.unit[data-unit="${CSS.escape(u)}"]`)?.getBoundingClientRect();
        const r = document.querySelector('#board-host svg')!.getBoundingClientRect();
        return g ? { dx: Math.abs(g.x + g.width / 2 - (r.x + r.width / 2)) / r.width, dy: Math.abs(g.y + g.height / 2 - (r.y + r.height / 2)) / r.height } : null;
      }, uid);
      check(sf.zoom > 1 && !!centred && centred.dx < 0.15 && centred.dy < 0.15, `${dev}: Shift+F frames the selected unit ${uid} (zoom ${sf.zoom}; off-centre ${centred ? `${(centred.dx * 100).toFixed(0)}% / ${(centred.dy * 100).toFixed(0)}%` : 'unit not drawn'})`);
      await page.screenshot({ path: join(OUT, `camera-keys-fit-selection-${dev}.png`) });
      await page.keyboard.press('KeyF');
    }
    check(errors.length === 0, `${dev}: no page errors (${errors.join(' | ')})`);
  }
} finally {
  await browser.close();
  await server.close();
}
process.stdout.write(fails ? `FAILED: ${fails}\n` : 'ALL PASS\n');
process.exit(fails ? 1 : 0);
