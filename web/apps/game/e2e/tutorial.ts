// The tutorial (Phase 5 row 9): every lesson walked to its summary with real input, on a desktop, a tablet, a phone and a phone on its side.
// Godot's 7 lessons (40k/data/tutorials/lessons) run as data in the game app, in the web's words (src/ui/tutorial/
// web-text.ts), written per layout: the walk presses the controls the card names, where it says they are; no step is skipped (no Skip Step, no skip override): every step is played on the real controls. Each lesson: Tutorial on the main
// menu -> the lesson's Start -> the steps (clicks, drags, keys) -> its summary card. Screenshots of the feature's
// effect at the key steps and of every summary: web/test-results/game/tutorial-<device>-<lesson>-*.png.
//   node apps/game/e2e/tutorial.ts            (SKIP_BUILD=1 reuses .build/game-e2e; ONLY=t4_dakka; DEVICE=phone)
// Needs the game's tutorial hooks (PlayDeps.hooks: the gate and the result feed, Y1); without them no action step
// can finish, so the run stops with BLOCKED.
import { openTopbar, topbarClick } from '@w40k/ui-kit/testing';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Browser, Page } from 'playwright';

const here = fileURLToPath(new URL('.', import.meta.url));
const app = resolve(here, '..');
const web = resolve(app, '../..');
const out = join(web, 'test-results', 'game');
mkdirSync(out, { recursive: true });
const t0 = Date.now();
const say = (s: string): void => void process.stdout.write(`[${((Date.now() - t0) / 1000).toFixed(1)}s] ${s}\n`);

if (!/\bhooks\b/.test(readFileSync(join(app, 'src', 'ui', 'play.ts'), 'utf8'))) {
  say('BLOCKED: src/ui/play.ts has no PlayDeps.hooks (the tutorial gate + result feed, Y1). Merge the checkpoint that carries it, then re-run.');
  process.exit(2);
}

const results: Array<{ ok: boolean; what: string }> = [];
const check = (ok: boolean, what: string): void => {
  results.push({ ok, what });
  say(`${ok ? 'PASS' : 'FAIL'} ${what}`);
};

const { build, preview } = (await import('vite')) as unknown as { build(c: unknown): Promise<unknown>; preview(c: unknown): Promise<{ resolvedUrls: { local: string[] }; close(): Promise<void> }> };
const outDir = join(web, '.build', 'game-e2e');
const configFile = join(app, 'vite.config.mjs');
process.env.VITE_W40K_TEST_HOOK = '1';
if (process.env.SKIP_BUILD !== '1') await build({ configFile, logLevel: 'warn', build: { outDir, emptyOutDir: true } });
const srv = await preview({ configFile, logLevel: 'warn', build: { outDir }, preview: { port: 0, host: '127.0.0.1', strictPort: false } });
const base = srv.resolvedUrls.local[0].replace(/\/$/, '') + (srv.resolvedUrls.local[0].endsWith('/game/') ? '' : '/game');
const { chromium } = await import('playwright');
const exe = process.env.PW_CHROMIUM ?? (existsSync('/opt/pw-browsers/chromium') ? '/opt/pw-browsers/chromium' : undefined);
const browser: Browser = await chromium.launch(exe ? { executablePath: exe } : {});

/**
 * The layouts a player meets (ui-kit layout.ts x the pointer): keyboard + mouse on a wide screen; a finger on the same
 * wide layout (a tablet); a phone upright (tabs and an action bar under the board); a phone on its side (one column).
 */
type Device = 'desktop' | 'tablet' | 'phone' | 'phone-side';
const VIEWPORTS: { [d in Device]: { width: number; height: number } } = { desktop: { width: 1600, height: 1000 }, tablet: { width: 1180, height: 820 }, phone: { width: 412, height: 915 }, 'phone-side': { width: 844, height: 390 } };
interface Ctx { page: Page; dev: Device; lesson: string; errors: string[]; blocked: string[]; seen: StepSeen[]; texts: Set<string> }
/** The phone's layout (upright or on its side); a finger as the pointer (phones and tablets). */
const isPhone = (c: Ctx): boolean => c.dev === 'phone' || c.dev === 'phone-side';
const isTouch = (c: Ctx): boolean => c.dev !== 'desktop';

// ── helpers ─────────────────────────────────────────────────────────────────
const UNITS = '.uk-board-slot svg.w40k-board g.units > g.unit';
const model = (id: string): string => `${UNITS}[data-unit="${id}"] g.model`;
const wait = async (c: Ctx, ms: number): Promise<void> => {
  await c.page.waitForTimeout(ms);
  await look(c);
};

// ── what each card says, and whether the screen has it ──────────────────────
interface StepSeen { step: string; bark: string; body: string; hint: string; ring: string; names: { [name: string]: boolean }; buttons: string[] }
/**
 * Every control a card names in bold must be on the screen at some point of its lesson (the walk opens the tabs the card
 * tells the player to open): the text is written per layout, so a control that moved or was renamed fails here.
 * Records the card's words and the spotlight per step (tutorial-<device>-<lesson>-steps.json); STEPS=1 also takes a
 * picture as each step opens.
 */
/** Bold for weight, not a control's name. */
const NOT_CONTROLS = new Set(['zoom in first', 'the app', "Don't", 'every', 'each', '10', 'all 11', 'two fingers', 'pinch', 'tap', 'lift your finger', 'keep holding', 'deployment, transports and leaders', 'attach the Warboss to the Boyz', 'Get Moving', 'saving throws', 'hit rolls', 'wound rolls', 'one', 'one unit', 'leading', 'charged', 'declare', 'roll', 'move', 'all', 'same', 'their', 'group', 'part of that squad', "Warboss's Power klaw", 'Command phase', 'stratagems']);

async function look(c: Ctx): Promise<void> {
  const shot0 = await c.page.evaluate(() => {
    const card = document.querySelector<HTMLElement>('.tut-card');
    if (!card || card.hidden || !card.dataset.step) return null;
    const words = (s: string): string => s.replace(/[[\]⚄▶⏩✔●]/g, '').replace(/\s+/g, ' ').trim().toLowerCase();
    const shown = (e: Element): boolean => { const b = e.getBoundingClientRect(); return b.width > 0 && b.height > 0 && getComputedStyle(e).visibility !== 'hidden'; };
    const texts = [...document.querySelectorAll<HTMLElement>('button, select, option, label, h1, h2, h3, h4, b, strong, span, td, th, p, summary, a, div, text, legend, small')]
      .filter((e) => !e.closest('#tutorial-layer') && shown(e.tagName === 'OPTION' ? e.closest('select')! : e))
      .map((e) => [...e.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent).join(' ') + ' ' + (e.matches('button') ? `${e.textContent} ${e.getAttribute('aria-label') ?? ''}` : ''))
      .map(words).filter((t) => t !== '');
    const names: { [n: string]: boolean } = {};
    for (const b of card.querySelectorAll('.tut-body strong, .tut-hint strong')) { const n = words(b.textContent ?? ''); if (n !== '') names[b.textContent!] = texts.some((t) => t.includes(n)); }
    const buttons = [...document.querySelectorAll<HTMLElement>('button, select')].filter((e) => !e.closest('#tutorial-layer, .uk-hud-tabs, #touch-tools') && shown(e))
      .map((e) => `${(e.tagName === 'SELECT' ? '<select>' : e.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 70)} @${e.closest<HTMLElement>('[data-uk-dialog]')?.dataset.ukDialog ?? e.closest<HTMLElement>('[data-uk-tabpane]')?.dataset.ukTabpane ?? (e.closest('.uk-hud-acts') ? 'bar' : e.closest('header') ? 'top' : 'other')}`);
    const ring = document.querySelector<HTMLElement>('.tut-ring');
    const r = ring && !ring.hidden ? ring.getBoundingClientRect() : null;
    return { step: card.dataset.step, bark: card.querySelector('.tut-bark')?.textContent ?? '', body: (card.querySelector<HTMLElement>('.tut-body')?.textContent ?? '').trim(), hint: card.querySelector('.tut-hint')?.textContent ?? '', ring: r ? `${Math.round(r.left)},${Math.round(r.top)} ${Math.round(r.width)}x${Math.round(r.height)}` : '', names, texts: [...new Set(texts)], buttons: [...new Set(buttons)] };
  }).catch(() => null);
  if (!shot0) return;
  const { texts, ...now } = shot0;
  for (const t of texts) c.texts.add(t);
  let last = c.seen.find((s) => s.step === now.step);
  if (!last) {
    c.seen.push((last = now));
    if (process.env.STEPS === '1') await c.page.screenshot({ path: join(out, `step-${c.dev}-${c.lesson}-${String(c.seen.length).padStart(2, '0')}-${now.step}.png`) }).catch(() => undefined);
  }
  for (const [n, on] of Object.entries(now.names)) last.names[n] ||= on;
  for (const b of now.buttons) if (!last.buttons.includes(b)) last.buttons.push(b);
  if (now.ring) last.ring = now.ring;
}
const step = (c: Ctx): Promise<string | null> => c.page.getAttribute('.tut-card', 'data-step');
const shot = (c: Ctx, name: string): Promise<unknown> => c.page.screenshot({ path: join(out, `tutorial-${c.dev}-${c.lesson}-${name}.png`) });
async function on(c: Ctx, id: string, what: string): Promise<boolean> {
  for (let i = 0; i < 40; i++) {
    if ((await step(c)) === id) {
      await look(c);
      return true;
    }
    await wait(c, 200);
  }
  check(false, `${c.dev} ${c.lesson}: ${what} -> expected step ${id}, the card is on ${await step(c)}`);
  return false;
}
async function unfold(c: Ctx): Promise<void> {
  if (await c.page.locator('.tut-card.tut-collapsed').count()) {
    await c.page.click('[data-tut-action="fold"]');
    await wait(c, 300);
  }
}
async function cont(c: Ctx): Promise<void> {
  await unfold(c);
  await c.page.click('[data-tut-action="continue"]');
  await wait(c, 500);
}
const visible = (c: Ctx, sel: string): Promise<boolean> => c.page.locator(sel).first().isVisible().catch(() => false);
/** A phone player's way to a control in the closed panel: its tab (the action bar's copies are pressed by `press`). */
async function reveal(c: Ctx, sel: string): Promise<void> {
  if (!isPhone(c)) return;
  const tab = await c.page.evaluate((q) => {
    const els = [...document.querySelectorAll<HTMLElement>(q)];
    return els.length === 0 || els.some((e) => e.getClientRects().length > 0) ? '' : els[0].closest<HTMLElement>('[data-uk-tabpane]')?.dataset.ukTabpane ?? '';
  }, sel);
  if (tab === '') return;
  await c.page.locator(`.uk-tab[data-uk-hud-tab="${tab}"]`).click();
  await wait(c, 300);
}
async function click(c: Ctx, sel: string, ms = 800): Promise<void> {
  // (a panel button the action bar repeats is pressed there: its key is the button's id)
  const bar = isPhone(c) && /^#[\w-]+$/.test(sel) && !(await visible(c, sel)) ? `.uk-act[data-uk-act="${sel.slice(1)}"]` : '';
  if (bar !== '' && (await visible(c, bar))) sel = bar;
  else await reveal(c, sel);
  // (a phone on its side: the card may lie over the model it asks for; a player folds it)
  if (isPhone(c) && /g\.model$/.test(sel) && !(await visible(c, '.tut-card.tut-collapsed'))) {
    const p = await centre(c, sel);
    if (await c.page.evaluate(([x, y]) => document.elementFromPoint(x, y)?.closest('.tut-card') !== null && document.elementFromPoint(x, y) !== null, [p.x, p.y])) await c.page.click('[data-tut-action="fold"]', { timeout: 2000 });
  }
  await c.page.locator(sel).first().click();
  await wait(c, ms);
}
/** Screen px per board inch (the board draws 40 px an inch). */
const ppi = (c: Ctx): Promise<number> => c.page.evaluate(() => {
  const svg = document.querySelector('.uk-board-slot svg.w40k-board') as SVGSVGElement;
  const m = (svg.querySelector('g.units') as SVGGraphicsElement | null)?.getScreenCTM() ?? svg.getScreenCTM()!;
  return Math.hypot(m.a, m.b) * 40;
});
/** A board point (inches from the table's top-left corner) on screen, through the units layer's transform. */
const boardPt = (c: Ctx, xIn: number, yIn: number): Promise<{ x: number; y: number }> => c.page.evaluate(([x, y]) => {
  const svg = document.querySelector('.uk-board-slot svg.w40k-board') as SVGSVGElement;
  const m = (svg.querySelector('g.units') as SVGGraphicsElement | null)?.getScreenCTM() ?? svg.getScreenCTM()!;
  const px = x * 40, py = y * 40;
  return { x: m.a * px + m.c * py + m.e, y: m.b * px + m.d * py + m.f };
}, [xIn, yIn]);
/** An offset on the table (inches, x right, y down) as it lies on screen. */
const turned = (c: Ctx, dx: number, dy: number): Promise<[number, number]> => c.page.evaluate(([x, y]) => {
  const m = (document.querySelector('.uk-board-slot svg.w40k-board g.units') as SVGGraphicsElement).getScreenCTM()!;
  const k = Math.hypot(m.a, m.b);
  return [(m.a * x + m.c * y) / k, (m.b * x + m.d * y) / k] as [number, number];
}, [dx, dy]);
async function centre(c: Ctx, sel: string): Promise<{ x: number; y: number }> {
  const b = await c.page.locator(sel).first().boundingBox();
  if (!b) throw new Error(`no box for ${sel}`);
  return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
}
async function dragBy(c: Ctx, from: { x: number; y: number }, dx: number, dy: number, shift = false): Promise<void> {
  if (shift) await c.page.keyboard.down('Shift');
  await c.page.mouse.move(from.x, from.y);
  await c.page.mouse.down();
  for (let i = 1; i <= 8; i++) await c.page.mouse.move(from.x + (dx * i) / 8, from.y + (dy * i) / 8);
  await c.page.mouse.up();
  if (shift) await c.page.keyboard.up('Shift');
  await wait(c, 800);
}
/** Drag a model (dx, dy) inches across the table. */
async function dragOnTable(c: Ctx, sel: string, dx: number, dy: number): Promise<void> {
  const [x, y] = await turned(c, dx, dy);
  const k = await ppi(c);
  await dragBy(c, await centre(c, sel), Math.round(x * k), Math.round(y * k));
}
/** Clicks the first visible button whose text matches, among `sel`, that a tap would reach (on top at its centre: a
 *  docked HUD prompt can cover the panel's copy); false when none. */
async function press(c: Ctx, sel: string, text: RegExp): Promise<boolean> {
  if (sel !== 'button') await reveal(c, sel);
  const loc = c.page.locator(sel);
  const labels = await loc.evaluateAll((bs) => bs.map((b) => ((b as HTMLElement).offsetParent !== null ? (b.textContent ?? '').trim() : '')));
  for (let i = 0; i < labels.length; i++) {
    if (!text.test(labels[i])) continue;
    const reachable = await loc.nth(i).evaluate((el) => {
      // (the panel's sticky footer is in view already; scrolling to it would run the column to its end)
      const foot = el.closest('.bp-foot');
      if (foot === null || getComputedStyle(foot).position !== 'sticky') (el as HTMLElement).scrollIntoView({ block: 'nearest', inline: 'nearest' });
      const r = el.getBoundingClientRect();
      const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      return hit !== null && (hit === el || el.contains(hit));
    });
    if (!reachable) continue;
    await loc.nth(i).click();
    await wait(c, 1200);
    return true;
  }
  return false;
}
/** Two fingers on the board via CDP touch events (the phone's real gestures): from (a, b) to (a2, b2), in steps. */
async function twoFinger(c: Ctx, a: { x: number; y: number }, b: { x: number; y: number }, a2: { x: number; y: number }, b2: { x: number; y: number }): Promise<void> {
  const cdp = await c.page.context().newCDPSession(c.page);
  const pts = (t: number) => [{ x: a.x + (a2.x - a.x) * t, y: a.y + (a2.y - a.y) * t, id: 1 }, { x: b.x + (b2.x - b.x) * t, y: b.y + (b2.y - b.y) * t, id: 2 }];
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: pts(0) });
  for (let i = 1; i <= 8; i++) {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: pts(i / 8) });
    await wait(c, 30);
  }
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await cdp.detach();
  await wait(c, 300);
}
/** T1's camera checklist from real input: arrow keys + wheel on a desktop; two-finger pans + pinches on a phone. */
async function cameraGestures(c: Ctx): Promise<void> {
  const bb = (await c.page.locator('.uk-board-slot svg.w40k-board').boundingBox())!;
  const m = { x: bb.x + bb.width / 2, y: bb.y + bb.height / 2 };
  // the board does not pan at the whole-table view it starts in: the card says to zoom in first, and lists it first
  const first = await c.page.locator('.tut-item').first().getAttribute('data-item');
  check(/zoom in first/.test(await c.page.locator('.tut-body').innerText()) && first === 'zoom_in', `${c.dev} ${c.lesson}: the camera step says to zoom in first (first item ${first})`);
  await shot(c, 'camera-prompt');
  if (isTouch(c)) {
    const d = 40;
    // on open table, as a player would: the folded card may sit in the middle of the board after a pan
    const clear = async (): Promise<void> => {
      m.y = await c.page.evaluate(([x, top, h, d]) => [0.5, 0.35, 0.65, 0.25, 0.75].map((f) => top! + h! * f).find((y) => [-2 * d!, -d!, 0, d!, 2 * d!].every((dx) => document.elementFromPoint(x! + dx, y)?.closest('.uk-board-slot') != null)) ?? top! + h! / 2, [m.x, bb.y, bb.height, d]);
    };
    await clear();
    await twoFinger(c, { x: m.x - d, y: m.y }, { x: m.x + d, y: m.y }, { x: m.x - 2 * d, y: m.y }, { x: m.x + 2 * d, y: m.y }); // pinch out: zoom in
    for (const [dx, dy] of [[0, 60], [0, -60], [60, 0], [-60, 0]]) { await clear(); await twoFinger(c, { x: m.x - d, y: m.y }, { x: m.x + d, y: m.y }, { x: m.x - d + dx, y: m.y + dy }, { x: m.x + d + dx, y: m.y + dy }); }
    await clear();
    await twoFinger(c, { x: m.x - 2 * d, y: m.y }, { x: m.x + 2 * d, y: m.y }, { x: m.x - d, y: m.y }, { x: m.x + d, y: m.y }); // pinch in: zoom out
    if (!(await visible(c, '[data-touch="fit"]'))) await click(c, '.uk-tab[data-uk-hud-tab="controls"]', 400);
    await click(c, '[data-touch="fit"]', 600); // the pans moved the view: Fit brings the whole table back
    return;
  }
  await c.page.mouse.move(m.x, m.y);
  for (let i = 0; i < 8; i++) await c.page.mouse.wheel(0, -200); // until the board is wider than its frame, or left / right have nowhere to go
  await wait(c, 300);
  for (const k of ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight']) {
    const a = await boardPt(c, 0, 0);
    await c.page.keyboard.down(k);
    await wait(c, 250);
    await c.page.keyboard.up(k);
    await wait(c, 150);
    const b = await boardPt(c, 0, 0);
    const px = { ArrowUp: b.y - a.y, ArrowDown: a.y - b.y, ArrowLeft: b.x - a.x, ArrowRight: a.x - b.x }[k]!;
    check(px > 5, `${c.dev} ${c.lesson}: zoomed in, ${k} moves the board (${px.toFixed(0)} px)`);
  }
  await shot(c, 'camera-panned');
  for (let i = 0; i < 8; i++) await c.page.mouse.wheel(0, 200);
  await wait(c, 300);
}
/** T1's controls reference: the hotkey card (Shift+/ on a desktop, the ? button on a phone). */
async function toggleHelp(c: Ctx): Promise<void> {
  if (isTouch(c)) {
    await openTopbar(c.page, '#btn-hotkey-help');
    await look(c);
    await topbarClick(c.page, '#btn-hotkey-help');
    await c.page.waitForTimeout(600);
  }
  else {
    await c.page.keyboard.press('Shift+Slash');
    await wait(c, 600);
  }
}
/** One finger dragged on the board via CDP touch events (a phone's drag: pointerType touch). */
async function touchDrag(c: Ctx, from: { x: number; y: number }, dx: number, dy: number): Promise<void> {
  const cdp = await c.page.context().newCDPSession(c.page);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: from.x, y: from.y, id: 1 }] });
  for (let i = 1; i <= 8; i++) {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: from.x + (dx * i) / 8, y: from.y + (dy * i) / 8, id: 1 }] });
    await wait(c, 25);
  }
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await cdp.detach();
  await wait(c, 800);
}
/** A unit picked in the army list (the left column; a phone's Army tab). */
async function armyRow(c: Ctx, unit: string): Promise<void> {
  if (isPhone(c)) await click(c, '.uk-tab[data-uk-hud-tab="army"]', 400);
  // (its name: the row also has a button for the token's looks)
  await c.page.locator(`.uk-army-strip [data-uk-unit="${unit}"]`).click({ position: { x: 50, y: 12 } });
  await wait(c, 700);
}
async function endPhase(c: Ctx, confirm: RegExp): Promise<void> {
  await click(c, '.uk-phase-bar .uk-end', 1500);
  for (const dlg of ['PhaseEndConfirm', 'ShootingPhaseSummaryDialog']) if (await visible(c, `.uk-prompt[data-uk-dialog="${dlg}"]`)) await press(c, `.uk-prompt[data-uk-dialog="${dlg}"] button`, confirm);
}

/** The roll-off buttons: the docked HUD prompt's, the board's, or the app's dialog for the AI's step. */
const rolloff = '.uk-hud-prompt button.uk-btn, button[data-act="rolloff-ai"], button[data-action-type="ROLL_OFF_DEPLOYMENT"], button[data-action-type="CHOOSE_DEPLOYMENT"], button[data-action-type="ROLL_OFF_FIRST_TURN"], button[data-action-type="CONFIRM_FIRST_TURN"]';
/** T2 up to rotate_wagon: formations (Warboss attached, Boyz embarked) and the deployment roll-off. */
async function t2ToRotate(c: Ctx): Promise<void> {
  const fd = '.uk-prompt[data-uk-dialog="FormationsDeclarationDialog"]';
  if (await on(c, 'attach_warboss', 'start')) {
    await c.page.locator(`${fd} select[data-uk-assign="leader:U_WARBOSS_T"]`).selectOption({ index: 1 });
    await wait(c, 600);
  }
  if (await on(c, 'embark_boyz', 'attach the Warboss')) {
    await c.page.locator(`${fd} select[data-uk-assign="embark:U_BOYZ_T"]`).selectOption({ index: 1 });
    await wait(c, 600);
    await shot(c, 'formations');
  }
  if (await on(c, 'confirm_formations', 'embark the Boyz')) await press(c, `${fd} button`, /Confirm Formations/);
  // the deployment roll-off: the board's Roll off / Deploy first buttons, or the app's dialog for the AI's step (ROLLOFF)
  for (let k = 0; k < 10 && (await step(c)) === 'roll_off'; k++) if (!(await press(c, rolloff, /FIRST \(Defender\)|Roll|Continue/))) await wait(c, 1000);
}
/**
 * T2 replayed in the same page (menu, then the lesson again): rotate_wagon must still need the wagon turned. The probe
 * reads the facing itself, so neither the first run's turns nor input that does not turn the wagon can pass it.
 */
async function t2ReplayNeedsTurn(c: Ctx): Promise<void> {
  await unfold(c);
  await c.page.click('[data-tut-action="menu"]');
  await c.page.waitForSelector('#btn-tutorial', { timeout: 30000 });
  await c.page.click('#btn-tutorial');
  await c.page.click('[data-start="t2_musterin"]:not([data-course="1"])');
  await c.page.waitForSelector('.tut-card:not([hidden])', { timeout: 120000 });
  await wait(c, 1200);
  await t2ToRotate(c);
  if (!(await on(c, 'rotate_wagon', 'replay: roll-off'))) return;
  await press(c, 'button[data-ui="select"]', /^Battlewagon$/);
  await click(c, 'button[data-ui="place"]');
  const p = await boardPt(c, 8, 7);
  await c.page.mouse.move(p.x, p.y, { steps: 4 });
  await wait(c, 2500);
  check((await step(c)) === 'rotate_wagon', `${c.dev} ${c.lesson}: replayed, rotate_wagon waits for the turn (card on ${await step(c)})`);
  for (let i = 0; i < 3; i++) await c.page.keyboard.press('e');
  check(await on(c, 'deploy_wagon', 'replay: turn the wagon'), `${c.dev} ${c.lesson}: replayed, the turn passes rotate_wagon`);
}

// ── the lessons ─────────────────────────────────────────────────────────────
const LESSONS: { [id: string]: (c: Ctx) => Promise<void> } = {
  async t1_basics(c) {
    if (await on(c, 'welcome', 'start')) await cont(c);
    if (await on(c, 'camera', 'welcome')) {
      await cameraGestures(c);
      await shot(c, 'camera');
    }
    if (await on(c, 'select_wagon', 'camera')) await armyRow(c, 'U_BATTLEWAGON_T');
    if (await on(c, 'open_datasheet', 'select the wagon')) {
      if (isPhone(c)) {
        await click(c, '.uk-tab[data-uk-hud-tab="unit"]', 500); // the phone's unit card is a HUD tab
        await press(c, '.uk-unit-card button', /^Datasheet$/);
      }
      else if (isTouch(c)) await click(c, '[data-touch="info"]'); // Info, the panel's touch buttons
      else await c.page.keyboard.press('i');
      await wait(c, 700);
      await shot(c, 'datasheet');
    }
    if (await on(c, 'close_datasheet', 'open the datasheet')) {
      if (isPhone(c)) await press(c, '.uk-unit-card button', /^Hide datasheet$/);
      else if (isTouch(c)) await press(c, '#datasheet-modal button', /^✕$/);
      else await c.page.keyboard.press('Escape');
      await wait(c, 700);
    }
    if (await on(c, 'log_panel', 'close the datasheet')) await cont(c);
    if (await on(c, 'controls_reference_open', 'the log panel')) {
      await toggleHelp(c);
      await shot(c, 'hotkey-help');
    }
    if (await on(c, 'controls_reference_close', 'open the controls reference')) {
      // (on a phone the card lies over the top bar: its × closes it)
      if (isTouch(c)) await click(c, '.uk-hotkey-help [data-uk-hk-close]', 600);
      else await toggleHelp(c);
    }
    if (await on(c, 'end_phase_intro', 'controls reference')) await cont(c);
    if (await on(c, 'move_grots', 'end phase intro')) {
      await armyRow(c, 'U_GRETCHIN_T');
      if (isPhone(c) && !(await visible(c, 'button[data-ui="group-all"]'))) await click(c, '.uk-tab[data-uk-hud-tab="controls"]', 500);
      await click(c, 'button[data-ui="group-all"]', 400);
      await dragOnTable(c, model('U_GRETCHIN_T'), 0, 2);
      await shot(c, 'grots-moved');
    }
    if (await on(c, 'confirm_grots', 'move the grots')) await click(c, '#end-unit-move', 1200);
    if (await on(c, 'wrap', 'confirm the grots')) await cont(c);
  },

  async t2_musterin(c) {
    await t2ToRotate(c);
    if (await on(c, 'rotate_wagon', 'roll-off')) {
      await press(c, 'button[data-ui="select"]', /^Battlewagon$/);
      await click(c, 'button[data-ui="place"]');
      if (isTouch(c)) {
        for (let i = 0; i < 3; i++) await click(c, '#deploy-rotate-right', 300);
        await shot(c, 'wagon-turned');
      } else {
        const p = await boardPt(c, 8, 7);
        await c.page.mouse.move(p.x, p.y, { steps: 4 });
        for (let i = 0; i < 3; i++) await c.page.keyboard.press('e');
        await wait(c, 500);
        await shot(c, 'wagon-turned');
      }
    }
    if (await on(c, 'deploy_wagon', 'turn the wagon')) {
      const { x, y } = await boardPt(c, 8, 7);
      await c.page.mouse.move(x, y, { steps: 4 });
      await c.page.mouse.click(x, y);
      await wait(c, 800);
    }
    if (await on(c, 'nudge_wagon', 'drop the wagon')) {
      // pick the placed wagon back up (Shift+click; a tap on a phone), then drop it an inch over
      const wagon = 'svg.w40k-board g.deploy-draft[data-unit="U_BATTLEWAGON_T"] g.draft-model[data-index="0"]';
      const at = await centre(c, wagon);
      const to = await boardPt(c, 9, 7);
      if (isTouch(c)) {
        if (process.env.E2E_DEBUG) { await shot(c, 'nudge-before'); say(`  lift at ${await c.page.evaluate(([x, y]) => { const e = document.elementFromPoint(x, y); return `${e?.tagName}.${e?.getAttribute('class')} in ${e?.closest('.tut-card, .uk-hud-pane, g.deploy-draft')?.getAttribute('class')}`; }, [at.x, at.y])}`); }
        await c.page.touchscreen.tap(at.x, at.y); // a touch tap lifts it (pointerType touch)
        await wait(c, 600);
        if (process.env.E2E_DEBUG) say(`  nudge ${JSON.stringify({ at, to })}: ${await c.page.locator('#deploy-models').textContent()} | at the drop: ${await c.page.evaluate(([x, y]) => { const e = document.elementFromPoint(x, y); return `${e?.tagName}.${e?.getAttribute('class')} in ${e?.closest('section, .tut-card, .uk-hud-pane')?.className}`; }, [to.x, to.y])}`);
        await c.page.touchscreen.tap(to.x, to.y);
      } else {
        await c.page.keyboard.down('Shift');
        await c.page.mouse.click(at.x, at.y);
        await c.page.keyboard.up('Shift');
        await wait(c, 600);
        await c.page.mouse.move(to.x, to.y, { steps: 4 });
        await c.page.mouse.click(to.x, to.y);
      }
      await wait(c, 800);
      await shot(c, 'wagon-nudged');
    }
    if (await on(c, 'confirm_wagon', 'nudge the wagon')) {
      await shot(c, 'wagon-placed');
      await click(c, '#deploy-confirm', 2000);
    }
    if (await on(c, 'deploy_grots', 'confirm the wagon')) {
      await press(c, 'button[data-ui="select"]', /^Gretchin$/);
      await click(c, 'button[data-ui="place"]');
      await click(c, 'button[data-ui="deploy-mode"][data-mode="TIGHT"]', 400);
      for (const [gx, gy] of [[30, 3], [30, 5], [33, 4]]) {
        const { x, y } = await boardPt(c, gx, gy);
        await c.page.mouse.move(x, y, { steps: 3 });
        await c.page.mouse.click(x, y);
        await wait(c, 500);
      }
      await shot(c, 'grots-placed');
      await click(c, '#deploy-confirm', 2500);
    }
    for (let k = 0; k < 10 && (await step(c)) === 'first_turn_roll'; k++) if (!(await press(c, rolloff, /Roll|Continue/))) await wait(c, 1000);
    if (await on(c, 'wrap', 'first-turn roll-off')) await cont(c);
  },

  async t3_get_movin(c) {
    if (await on(c, 'intro', 'start')) await cont(c);
    if (await on(c, 'disembark_start', 'intro')) {
      if (isPhone(c) && !(await visible(c, 'button[data-ui="select"]'))) await click(c, '.uk-tab[data-uk-hud-tab="controls"]', 500);
      await press(c, 'button[data-ui="select"]', /^Boyz/);
      await shot(c, 'disembark-select');
      await press(c, 'button', /^Disembark( Boyz|$)/);
      await shot(c, 'disembark-start');
    }
    if (await on(c, 'disembark_place', 'disembark start')) {
      // one click a model, two columns beside the hull (wholly within 3"), then Confirm move
      const w = await centre(c, model('U_BATTLEWAGON_T'));
      const k = await ppi(c);
      const spots: Array<[number, number]> = [];
      // (inches of the table: a phone on its side shows it turned, and beside the hull is then above it)
      for (const dx of [2.9, 4.25]) for (const dy of [-2.6, -1.3, 0, 1.3, 2.6]) spots.push(await turned(c, dx, dy));
      for (const [dx, dy] of spots) {
        if (!(await visible(c, 'svg.w40k-board g.deploy-draft[data-disembark="true"]'))) break;
        const placed = await c.page.getAttribute('svg.w40k-board g.deploy-draft', 'data-placed');
        await c.page.mouse.move(w.x + dx * k, w.y + dy * k, { steps: 2 });
        await c.page.mouse.click(w.x + dx * k, w.y + dy * k);
        await wait(c, 250);
        if ((await c.page.getAttribute('svg.w40k-board g.deploy-draft', 'data-placed').catch(() => null)) === placed) say(`  ${c.dev} ${c.lesson}: disembark click at +${dx}",+${dy}" placed nothing (on ${await c.page.evaluate(([x, y]) => { const e = document.elementFromPoint(x!, y!); return `${e?.tagName}.${e?.getAttribute('class') ?? ''} in ${e?.closest('[class]')?.parentElement?.getAttribute('class') ?? ''}`; }, [w.x + dx * k, w.y + dy * k])})`);
      }
      await shot(c, 'disembark-placed');
      await press(c, '.uk-prompt button, .uk-hud-prompt button, button', /^Confirm move$/);
      await wait(c, 800);
    }
    if (await on(c, 'boyz_move_after_disembark', 'disembark place')) {
      await click(c, model('U_BOYZ_T'), 600);
      if (isPhone(c) && !(await visible(c, 'button[data-ui="group-all"]'))) await click(c, '.uk-tab[data-uk-hud-tab="controls"]', 500);
      await click(c, 'button[data-ui="group-all"]', 400);
      await dragOnTable(c, model('U_BOYZ_T'), 1.5, 0);
      await shot(c, 'boyz-moved');
      await click(c, '#end-unit-move', 1200);
    }
    if (await on(c, 'wagon_mode', 'Boyz move')) {
      await click(c, model('U_BATTLEWAGON_T'));
      await click(c, 'button[data-action-type="BEGIN_ADVANCE"]', 1200);
    }
    if (await on(c, 'keep_da_roll', 'Advance')) {
      await shot(c, 'advance-roll');
      await click(c, '.uk-prompt[data-uk-dialog="CommandRerollDialog"] .uk-prompt-foot button', 1000);
    }
    if (await on(c, 'wagon_move', 'keep the roll')) {
      await dragOnTable(c, model('U_BATTLEWAGON_T'), 0, 3);
      await shot(c, 'wagon-moved');
    }
    if (await on(c, 'wagon_turn', 'move the wagon')) {
      if (isTouch(c)) for (let i = 0; i < 2; i++) await click(c, '#rotate-right', 400); // the turn buttons after the drop
      else {
        // grab the hull and keep holding it, then E twice (15° a tap)
        const h = await centre(c, model('U_BATTLEWAGON_T'));
        await c.page.mouse.move(h.x, h.y);
        await c.page.mouse.down();
        await c.page.mouse.move(h.x, h.y + 4, { steps: 2 });
        for (let i = 0; i < 2; i++) {
          await c.page.keyboard.press('e');
          await wait(c, 200);
        }
        await c.page.mouse.up();
        await wait(c, 800);
      }
      await shot(c, 'wagon-turned');
    }
    if (await on(c, 'wagon_confirm', 'turn the wagon')) await click(c, '#end-unit-move', 1200);
    if (await on(c, 'end_phase', 'confirm the wagon')) await endPhase(c, /End Movement Phase/);
  },

  async t4_dakka(c) {
    if (await on(c, 'intro', 'start')) await cont(c);
    if (await on(c, 'pick_da_boyz', 'intro')) {
      await click(c, model('U_BOYZ_T'));
      // (a click on the unit makes it the shooter when another one is up: then there is no second button to press)
      if (await visible(c, 'button[data-action-type="SELECT_SHOOTER"]')) await click(c, 'button[data-action-type="SELECT_SHOOTER"]');
      await shot(c, 'picked');
    }
    if (await on(c, 'aim_first_gun', 'pick the Boyz')) {
      await press(c, '#weapon-tree button[data-ui="weapon"]', /Slugga/); // the Slugga row, then the target
      await click(c, model('U_WITCHSEEKERS_T'));
      await shot(c, 'aimed');
    }
    if (await on(c, 'aim_da_rest', 'aim the first gun')) {
      // the rest at the same squad (Same target for all)
      await press(c, 'button', /Apply to \d+ Remaining/);
      await shot(c, 'aimed-all');
    }
    if (await on(c, 'confirm_dakka', 'aim the rest')) await click(c, 'button[data-action-type="CONFIRM_TARGETS"]', 1500);
    if (await on(c, 'roll_da_dice', 'confirm')) {
      // both ways the card names: gun by gun on a desktop and a phone on its side, all at once on a tablet and a phone
      const how = c.dev === 'desktop' || c.dev === 'phone-side' ? /^Resolve weapon by weapon$/ : /^Fast roll \(all at once\)$/;
      const ask = '.uk-prompt[data-uk-dialog] button';
      const fired = new Set<string>();
      for (let k = 0; k < 24 && (await step(c)) === 'roll_da_dice'; k++) {
        if (k === 1) await shot(c, 'dice-dock');
        let did = '';
        for (const [name, sel, re] of [['how', ask, how], ['wound', ask, /^Roll to wound$/], ['saves', ask, /^(Roll saves|Done)$/], ['next', ask, /^Next weapon/], ['done', '.uk-act, #actions button', /^Complete shooting/]] as const)
          if (await press(c, sel, re)) { did = name; break; }
        fired.add(did);
        if (did === '') await wait(c, 600);
      }
      check(fired.has('done') && fired.has('next') === (c.dev === 'desktop' || c.dev === 'phone-side'), `${c.dev} ${c.lesson}: every gun fired, then Complete shooting (${[...fired].join(', ')})`);
    }
    if (await on(c, 'dice_log', 'roll the dice')) {
      await click(c, '.uk-tab[data-uk-hud-tab="dice"]', 700);
      await shot(c, 'dice-log');
    }
    if (await on(c, 'end_phase', 'dice log')) await endPhase(c, /End Shooting Phase/);
  },

  async t5_ere_we_go(c) {
    if (await on(c, 'intro', 'start')) await cont(c);
    if (await on(c, 'declare', 'intro')) {
      await click(c, model('U_BOYZ_T'));
      await press(c, '[data-ui="charge-target"]', /Custodian Guard/);
      await click(c, '[data-ui="declare-charge"]', 1200);
    }
    if (await on(c, 'roll', 'declare')) await click(c, 'button[data-action-type="CHARGE_ROLL"]', 1500);
    if (await on(c, 'keep_da_roll', 'roll')) await click(c, '.uk-prompt[data-uk-dialog="CommandRerollDialog"] .uk-prompt-foot button', 1200);
    if (await on(c, 'move_in', 'keep the roll')) {
      await click(c, '[data-ui="snap-contact"], #snap-to-contact', 1800);
      await shot(c, 'charged');
    }
    // the staged charge (Z2): Snap leaves ghosts, Confirm Charge Moves makes the move
    if (await on(c, 'confirm', 'Snap to Contact')) await click(c, '#confirm-charge:not([disabled])', 1800);
    if (await on(c, 'end_phase', 'confirm the charge')) await endPhase(c, /End Charge Phase/);
  },

  async t6_krumpin(c) {
    if (await on(c, 'intro', 'start')) await cont(c);
    if (await on(c, 'pile_in_move', 'pile in')) {
      await click(c, '.uk-prompt[data-uk-dialog="PileInDialog"] [data-uk-board]', 700);
      // drag each back-rank boy toward the Custodes, one at a time (a plain drag in a pile-in; a finger drag on a phone);
      // the front five
      // are in base contact
      if (c.dev === 'tablet') await press(c, '.uk-prompt[data-uk-dialog="PileInDialog"] button', /^Auto Pile In$/); // the other way the card offers
      const K = (await ppi(c)) / 14.65;
      const one = (b: { x: number; y: number }, dx: number, dy: number): Promise<void> => (isTouch(c) ? touchDrag(c, b, dx, dy) : dragBy(c, b, dx, dy));
      const boyz = await c.page.evaluate((sel) => [...document.querySelectorAll(sel)].map((e) => { const r = e.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; }), model('U_BOYZ_T'));
      const [ux, uy] = await turned(c, 0, 1); // "down" the table, as it lies on screen
      const along = (b: { x: number; y: number }): number => b.x * ux + b.y * uy;
      const front = Math.max(...boyz.map(along));
      for (const b of c.dev === 'tablet' ? [] : boyz.filter((b) => along(b) < front - 10 * K)) {
        for (const [tx, ty] of [[0, 19], [0, 16], [5, 15], [-5, 15], [0, 12], [6, 8]]) {
          const [dx, dy] = await turned(c, tx, ty);
          const under = process.env.E2E_DEBUG ? await c.page.evaluate(([x, y]) => { const e = document.elementFromPoint(x, y); return `${e?.closest('.tut-card, .uk-prompt, g.model')?.getAttribute('class') ?? e?.tagName}`; }, [b.x, b.y]) : '';
          await one(b, dx * K, dy * K);
          if (process.env.E2E_DEBUG) say(JSON.stringify(await c.page.evaluate((sel) => [...document.querySelectorAll(sel)].map((e) => { const r = e.getBoundingClientRect(); return [Math.round(r.x + r.width / 2), Math.round(r.y + r.height / 2)]; }), model('U_BOYZ_T'))));
          if (process.env.E2E_DEBUG) say(`  boy ${b.x.toFixed(0)},${b.y.toFixed(0)} by ${(dx * K).toFixed(1)},${(dy * K).toFixed(1)} on ${under}: ${await c.page.locator('[data-uk-board-status]').innerText().catch(() => '')}`);
          if (/legal/.test(await c.page.locator('[data-uk-board-status]').innerText().catch(() => ''))) break;
          await one({ x: b.x + dx * K, y: b.y + dy * K }, -dx * K, -dy * K); // back where it was
        }
      }
      await shot(c, 'pile-in');
      await click(c, '.uk-prompt[data-uk-dialog="PileInDialog"] [data-uk-submit="board"]', 1500);
    }
    if (await on(c, 'pick_fighter', 'pile in')) {
      await shot(c, 'fight-select');
      await click(c, '#fight-select #Fight_U_BOYZ_T', 1200); // UNITS THAT CAN FIGHT: Boyz + Warboss
    }
    if (await on(c, 'assign_attacks', 'pick the fighter')) {
      if (await visible(c, '.uk-prompt[data-uk-dialog="EpicChallengeDialog"]')) await press(c, '.uk-prompt[data-uk-dialog="EpicChallengeDialog"] button', /Decline/);
      const engaged = await c.page.locator('#EligibleCountLabel').innerText().catch(() => '?');
      check(/All 11/.test(engaged), `${c.dev} ${c.lesson}: the back rank piled in (${engaged})`);
      await shot(c, 'assign-attacks');
      await press(c, '#AttackAssignmentDialog button', /Fight!/);
    }
    // the fight resolution dock (#fight-stage): Fast Roll, then Done; the save card / other prompts as they come
    for (let k = 0; k < 30; k++) {
      const st = await step(c);
      if (st !== 'roll_it_out' && st !== 'enemy_swings') break;
      if (k === 1) await shot(c, 'fight-dock');
      if (st === 'enemy_swings' && !(c as Ctx & { enemyShot?: boolean }).enemyShot && (await visible(c, '#fight-stage[data-spectating="true"]'))) {
        (c as Ctx & { enemyShot?: boolean }).enemyShot = true;
        await shot(c, 'enemy-dock'); // the AI's swing: the human defender steps it (ENEMY MELEE)
      }
      if (await visible(c, '.uk-prompt[data-uk-dialog]')) {
        await click(c, '.uk-prompt[data-uk-dialog] .uk-btn.uk-primary, .uk-prompt[data-uk-dialog] .uk-prompt-foot button', 1300);
        continue;
      }
      let acted = false;
      for (const sel of ['#fight-stage-fast:not([disabled])', '#fight-stage-done', '#fight-stage-continue:not([disabled])', '#fight-select #Fight_U_CUSTODIAN_GUARD_T:not([disabled])']) {
        if (await visible(c, sel)) {
          await click(c, sel, 1300);
          acted = true;
          break;
        }
      }
      if (!acted) await wait(c, 1500);
    }
    // (the AI may end the phase itself once nobody is left to fight: the step is then done already)
    if ((await step(c)) !== 'summary' && (await on(c, 'end_phase', 'the fight'))) await endPhase(c, /End Fight Phase/);
  },

  async t7_runnin_da_show(c) {
    if (await on(c, 'review_missions', 'start')) await press(c, '.uk-prompt[data-uk-dialog="SecondaryMissionReviewDialog"] button', /^Continue$/);
    if (await on(c, 'mission_choice', 'review')) {
      await shot(c, 'guards');
      if (!(await press(c, '.uk-prompt[data-uk-dialog="GuardDialog"] .uk-prompt-foot button, .uk-hud-prompt button', /Keep Auto Picks/))) await click(c, '.uk-prompt[data-uk-dialog="GuardDialog"] .uk-prompt-foot button', 1500);
    }
    // the box docks as a HUD prompt on a phone: the button by its text, or the command panel's #call-waaagh
    if ((await step(c)) === 'waaagh' && !(await press(c, '#call-waaagh, .uk-prompt button, .uk-hud-prompt button', /CALL DA WAAAGH/))) await click(c, '#call-waaagh', 1500);
    if (await on(c, 'stratagems', 'the Waaagh')) {
      if (isPhone(c)) await click(c, '.uk-tab[data-uk-hud-tab="stratagems"]');
      await shot(c, 'stratagems');
      await cont(c);
    }
    if (await on(c, 'end_command', 'stratagems')) {
      await endPhase(c, /End Command Phase/);
    }
    if (await on(c, 'wrap', 'end the Command phase')) await cont(c);
  },
};

// ── run ─────────────────────────────────────────────────────────────────────
const devices: Device[] = process.env.DEVICE ? (process.env.DEVICE.split(',') as Device[]) : ['desktop', 'tablet', 'phone', 'phone-side'];
const only = process.env.ONLY ? process.env.ONLY.split(',') : Object.keys(LESSONS);
const NOISE = [/PlanManager: No plan matches/]; // the AI has no deployment plan for the tutorial armies (logged by the AI, not an error of the lesson)
for (const dev of devices) {
  for (const lesson of only) {
    const ctx = await browser.newContext(dev === 'desktop' ? { viewport: VIEWPORTS[dev] } : { viewport: VIEWPORTS[dev], isMobile: true, hasTouch: true });
    const page = await ctx.newPage();
    const c: Ctx = { page, dev, lesson, errors: [], blocked: [], seen: [], texts: new Set() };
    page.on('pageerror', (e) => c.errors.push(`pageerror: ${e.message}`));
    page.on('console', (m) => {
      const t = m.text();
      if (/TutorialManager: blocked action/.test(t)) c.blocked.push(t);
      else if (m.type() === 'error' && !NOISE.some((n) => n.test(t))) c.errors.push(t);
    });
    try {
      await page.goto(`${base}/`);
      await page.waitForSelector('body[data-ready="1"]', { timeout: 60000 });
      if (await page.locator('#btn-seen').count()) await page.click('#btn-seen');
      await page.click('#btn-tutorial');
      await page.click(`[data-start="${lesson}"]:not([data-course="1"])`);
      await page.waitForSelector('.tut-card:not([hidden])', { timeout: 120000 });
      await wait(c, 1200);
      if (lesson === only[0]) await shot(c, 'start');
      await LESSONS[lesson](c);
      const done = await on(c, 'summary', 'the last step');
      await shot(c, 'summary');
      writeFileSync(join(out, `tutorial-${dev}-${lesson}-steps.json`), JSON.stringify(c.seen, null, 1));
      check(done, `${dev} ${lesson}: reaches its summary`);
      const everShown = (n: string): boolean => { const w = n.replace(/[[\]⚄▶⏩✔●]/g, '').replace(/\s+/g, ' ').trim().toLowerCase(); return [...c.texts].some((t) => t.includes(w)); };
      // (not the keys, [Q], nor a name with a blank in it: "Confirm (N weapons)")
      // (T4 fired all at once on this device: the gun by gun buttons are the other two's to show)
      if (lesson === 't4_dakka' && !(dev === 'desktop' || dev === 'phone-side')) for (const t of ['Roll to wound', 'Next weapon', 'Fast roll the rest']) c.texts.add(t.toLowerCase());
      const lost = c.seen.flatMap((s) => Object.entries(s.names).filter(([n, on]) => !on && !/^\[|…|\(N /.test(n) && !NOT_CONTROLS.has(n) && !everShown(n)).map(([n]) => `${s.step}: ${n}`));
      check(lost.length === 0, `${dev} ${lesson}: every control the card names is on screen${lost.length ? ` (not found: ${lost.join(' | ')})` : ''}`);
      if (done && lesson === 't2_musterin' && dev === 'desktop') await t2ReplayNeedsTurn(c);
      check(c.errors.length === 0, `${dev} ${lesson}: no page / console errors${c.errors.length ? `: ${c.errors.slice(0, 3).join(' | ')}` : ''}`);
      if (c.blocked.length) say(`  ${dev} ${lesson}: the gate refused ${c.blocked.length} action(s): ${[...new Set(c.blocked)].join(' | ')}`);
    } catch (e) {
      await shot(c, 'error').catch(() => undefined);
      if (process.env.E2E_DEBUG) say(String(e instanceof Error ? e.message : e).slice(0, 1500));
      check(false, `${dev} ${lesson}: ${e instanceof Error ? e.message.split('\n')[0] : String(e)} (card on ${await step(c).catch(() => '?')})`);
    }
    await ctx.close();
  }
}
await browser.close();
await srv.close();
const failed = results.filter((r) => !r.ok);
say(`${results.length - failed.length}/${results.length} passed; screenshots in ${out}`);
process.exit(failed.length ? 1 : 0);
