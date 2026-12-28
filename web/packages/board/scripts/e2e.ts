// Board demo e2e (plan Phase 5.1-5.3): build the demo with Vite, open it in
// headless Chromium at a few actions of cf_g01, check the SVG is drawn from
// the state (units, ovals, objectives, terrain, the slider moves the board),
// screenshot it.
//   npm run test:e2e -w @w40k/board [-- --out DIR]
// Output: web/test-results/board/ (git-ignored) unless --out.
/* eslint-disable @typescript-eslint/no-explicit-any -- Playwright page callbacks and in-page state are untyped JSON */
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { pinned } from '@w40k/ui-kit/testing';

const here = fileURLToPath(new URL('.', import.meta.url));
const web = resolve(here, '../../..');
const arg = (name: string, def: string): string => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && i + 1 < process.argv.length ? process.argv[i + 1] : def;
};
const out = resolve(arg('out', join(web, 'test-results', 'board')));
mkdirSync(out, { recursive: true });

const { build, preview } = (await import('vite')) as unknown as {
  build(c: unknown): Promise<unknown>;
  preview(c: unknown): Promise<{ resolvedUrls: { local: string[] }; close(): Promise<void> }>;
};
const root = resolve(here, '../demo');
const config = { root, logLevel: 'warn', configFile: false, build: { outDir: join(web, '.build', 'board-demo'), emptyOutDir: true, target: 'es2022', minify: false, assetsInlineLimit: 0 } };
await build(config);
const server = await preview({ ...config, preview: { port: 0, strictPort: false } });
const url = server.resolvedUrls.local[0];

interface Loc {
  first(): Loc;
  nth(i: number): Loc;
  last(): Loc;
  nth(i: number): Loc;
  isChecked(): Promise<boolean>;
  isDisabled(): Promise<boolean>;
  evaluateAll<T>(fn: (els: Element[]) => T): Promise<T>;
  setInputFiles(f: string): Promise<void>;
  selectOption(v: string): Promise<unknown>;
  count(): Promise<number>;
  getAttribute(n: string): Promise<string | null>;
  textContent(): Promise<string | null>;
  click(): Promise<void>;
  dblclick(): Promise<void>;
  fill(v: string): Promise<void>;
  press(k: string): Promise<void>;
  tap(): Promise<void>;
  locator(s: string, o?: { hasText?: string }): Loc;
  allTextContents(): Promise<string[]>;
  evaluateAll<T>(f: (els: any[]) => T): Promise<T>;
}
interface Keyboard {
  down(k: string): Promise<void>;
  up(k: string): Promise<void>;
  press(k: string): Promise<void>;
  type(t: string): Promise<void>;
}
interface Mouse {
  move(x: number, y: number, o?: unknown): Promise<void>;
  down(o?: { button?: string }): Promise<void>;
  up(o?: { button?: string }): Promise<void>;
  click(x: number, y: number, o?: unknown): Promise<void>;
}
interface Download {
  path(): Promise<string | null>;
  suggestedFilename(): string;
}
interface Page {
  locator(s: string, o?: { hasText?: string }): Loc;
  mouse: Mouse;
  touchscreen: { tap(x: number, y: number): Promise<void> };
  reload(): Promise<unknown>;
  waitForEvent(e: string, o?: unknown): Promise<Download>;
  setInputFiles?(sel: string, f: string): Promise<void>;
  keyboard: Keyboard;
  evaluate<T>(f: string | ((a: any) => T), a?: unknown): Promise<T>;
  waitForFunction(f: string | ((a: any) => unknown), a?: unknown, o?: unknown): Promise<unknown>;
  goto(u: string): Promise<unknown>;
  locator(s: string): Loc;
  on(e: string, f: (x: { text(): string; type?(): string }) => void): void;
  screenshot(o: unknown): Promise<unknown>;
  waitForSelector(s: string, o?: unknown): Promise<unknown>;
}
const { chromium } = (await import('playwright')) as unknown as {
  chromium: { launch(o?: unknown): Promise<{ newContext(o?: unknown): Promise<{ newPage(): Promise<Page>; close(): Promise<void> }>; close(): Promise<void> }> };
};
const exe = process.env.PW_CHROMIUM ?? (existsSync('/opt/pw-browsers/chromium') ? '/opt/pw-browsers/chromium' : undefined);
const browser = await chromium.launch(exe ? { executablePath: exe } : {});
const ONLY = arg('only', '');
// A phone context stays a touch screen: in this Chromium a fullPage screenshot of an emulated mobile page drops its touch
// emulation for the rest of the page's life ('(pointer: coarse)' turns false, measured: true -> false after one
// page.screenshot({ fullPage: true })), so the board stopped seeing a phone (no touch toolbar, Ctrl+Click hints, a tap
// no longer adds a charge target) after the suite's first full-page shot. Every page of a hasTouch context re-enables
// the emulation after each full-page screenshot (Emulation.setTouchEmulationEnabled brings '(pointer: coarse)' back).
{
  const newContextTouch = browser.newContext.bind(browser);
  browser.newContext = async (o?: unknown) => {
    // (the kit mounts' Controls panel is a phone's sheet, closed until its tab is tapped: these suites press it all the time)
    const c = await pinned(newContextTouch(o)) as Awaited<ReturnType<typeof newContextTouch>> & { newCDPSession?(p: unknown): Promise<{ send(m: string, a?: unknown): Promise<unknown> }> };
    if (!(o as { hasTouch?: boolean } | undefined)?.hasTouch) return c;
    const newPage = c.newPage.bind(c);
    c.newPage = async () => {
      const page = await newPage();
      const shot = page.screenshot.bind(page);
      page.screenshot = async (so: unknown) => {
        const r = await shot(so);
        if ((so as { fullPage?: boolean } | undefined)?.fullPage) {
          const cdp = await c.newCDPSession?.(page);
          await cdp?.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 });
        }
        return r;
      };
      return page;
    };
    return c;
  };
}
// --rot=90: the whole suite on turned boards (the view rotation; the demo reads window.__W40K_ROT)
const ROT = Number(arg('rot', '0'));
if (ROT) {
  const newContext = browser.newContext.bind(browser);
  browser.newContext = async (o?: unknown) => {
    const c = await newContext(o) as { addInitScript?(f: string): Promise<void> } & Awaited<ReturnType<typeof newContext>>;
    await c.addInitScript?.(`window.__W40K_ROT = ${ROT};`);
    return c;
  };
}

const failures: string[] = [];
const check = (ok: boolean, what: string): void => {
  process.stdout.write(`${ok ? 'PASS' : 'FAIL'} ${what}\n`);
  if (!ok) failures.push(what);
};

try {
  const desktop = { viewport: { width: 1000, height: 860 }, deviceScaleFactor: 2 };
  const phone = { viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true, userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 15_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/15.0 Mobile/15E148 Safari/604.1' };
  const which = arg('device', 'both');
  if (ONLY !== 'custodes' && ONLY !== 'staged' && ONLY !== 'melee' && ONLY !== 'disembark' && ONLY !== 'planner' && ONLY !== 'longpress' && ONLY !== 'arrival' && ONLY !== 'pivot' && ONLY !== 'cover' && ONLY !== 'unleash' && ONLY !== 'hisnap' && ONLY !== 'reactivewait' && ONLY !== 'tankshock') {
    if (which !== 'phone') { process.stdout.write('--- desktop\n'); await suite(desktop, '', false); }
    if (which !== 'desktop') { process.stdout.write('--- phone (390x844)\n'); await suite(phone, '-phone', true); }
  }
  // --only=staged: the staged shooting dock (U2) alone; otherwise after the main suites
  if (!ONLY || ONLY === 'staged') {
    if (which !== 'phone') { process.stdout.write('--- staged shooting desktop\n'); await staged(desktop, '', false); }
    if (which !== 'desktop') { process.stdout.write('--- staged shooting phone (390x844)\n'); await staged(phone, '-phone', true); }
  }
  // --only=melee: the melee AttackAssignmentDialog alone
  if (!ONLY || ONLY === 'melee') {
    if (which !== 'phone') { process.stdout.write('--- melee dialog desktop\n'); await melee(desktop, '', false); }
    if (which !== 'desktop') { process.stdout.write('--- melee dialog phone (390x844)\n'); await melee(phone, '-phone', true); }
  }
  // --only=disembark: the disembark placement (fit, ghost drag, Escape) alone
  if (!ONLY || ONLY === 'disembark') {
    if (which !== 'phone') { process.stdout.write('--- disembark desktop\n'); await disembark(desktop, '', false); }
    if (which !== 'desktop') { process.stdout.write('--- disembark phone (390x844)\n'); await disembark(phone, '-phone', true); }
  }
  // --only=arrival: a reserves arrival of 6 oval bases set up model by model (Y1 cf_g01 seq 188) alone
  if (!ONLY || ONLY === 'arrival') {
    if (which !== 'phone') { process.stdout.write('--- oval arrival desktop\n'); await ovalArrival(desktop, '', false); }
    if (which !== 'desktop') { process.stdout.write('--- oval arrival phone (390x844)\n'); await ovalArrival(phone, '-phone', true); }
  }
  // --only=cover: a panel over the board's lower edge that stops short of it (Y6: the desktop Pile In prompt) alone
  if (!ONLY || ONLY === 'cover') {
    if (which !== 'phone') { process.stdout.write('--- cover pan desktop\n'); await coverPan(desktop, '', false); }
    if (which !== 'desktop') { process.stdout.write('--- cover pan phone (390x844)\n'); await coverPan(phone, '-phone', true); }
  }
  // --only=hisnap: the Heroic Intervention drag's magnetic snap next to another model (cf_g01 seq 535, the Mek) alone
  if (!ONLY || ONLY === 'hisnap') {
    if (which !== 'phone') { process.stdout.write('--- hi snap desktop\n'); await hiSnap(desktop, '', false); }
    if (which !== 'desktop') { process.stdout.write('--- hi snap phone (390x844)\n'); await hiSnap(phone, '-phone', true); }
  }
  // --only=planner: BoardUI over a PlannerSession (one-board S5) alone
  if (!ONLY || ONLY === 'planner') {
    if (which !== 'phone') { process.stdout.write('--- planner desktop\n'); await planner(desktop, '', false); }
    if (which !== 'desktop') { process.stdout.write('--- planner phone (390x844)\n'); await planner(phone, '-phone', true); }
  }
  // --only=longpress: a phone's long-press single-model drag (AI2 tutorial gap 14) alone; a touch screen only
  if ((!ONLY || ONLY === 'longpress') && which !== 'desktop') {
    process.stdout.write('--- long-press phone (390x844)\n');
    await longPress(phone, '-phone');
  }
  // --only=pivot: the PileInDialog board move's pivots (ui-kit's prompt in the kit HUD, FightController parity)
  if (!ONLY || ONLY === 'pivot') {
    if (which !== 'phone') { process.stdout.write('--- pile-in pivots (kit) desktop\n'); await pilePivots(desktop, '', false); }
    if (which !== 'desktop') { process.stdout.write('--- pile-in pivots (kit) phone (390x844)\n'); await pilePivots(phone, '-phone', true); }
  }
  // --only=unleash: UNLEASH THE LIONS in the ui-kit HUD, Godot-faithful vs Z4-2 fixed (the unit card's name)
  if (!ONLY || ONLY === 'unleash') {
    if (which !== 'phone') { process.stdout.write('--- unleash the lions (kit) desktop\n'); await unleash(desktop, '', false); }
    if (which !== 'desktop') { process.stdout.write('--- unleash the lions (kit) phone (390x844)\n'); await unleash(phone, '-phone', true); }
  }
  // --only=reactivewait: Y4-20 fixed, the attacker's board waits on the defender's reactive stratagem (faithful: no wait)
  if (!ONLY || ONLY === 'reactivewait') {
    if (which !== 'phone') { process.stdout.write('--- reactive wait desktop\n'); await reactiveWait(desktop, '', false); }
    if (which !== 'desktop') { process.stdout.write('--- reactive wait phone (390x844)\n'); await reactiveWait(phone, '-phone', true); }
  }
  // --only=tankshock: the Tank Shock prompt's per-target buttons (TankShockDialog port), seat P1 of an in-page room
  if (!ONLY || ONLY === 'tankshock') {
    if (which !== 'phone') { process.stdout.write('--- tank shock desktop\n'); await tankShock(desktop, '', false); }
    if (which !== 'desktop') { process.stdout.write('--- tank shock phone (390x844)\n'); await tankShock(phone, '-phone', true); }
  }
  // --only=custodes runs just this; otherwise after the main suites
  if (!ONLY || ONLY === 'custodes') {
    if (which !== 'phone') { process.stdout.write('--- custodes desktop\n'); await custodes(desktop, '', false); }
    if (which !== 'desktop') { process.stdout.write('--- custodes phone (390x844)\n'); await custodes(phone, '-phone', true); }
  }
} finally {
  await browser.close();
  await server.close();
}
/**
 * The melee AttackAssignmentDialog (Godot dialogs/AttackAssignmentDialog.gd; board src/attack-dialog.ts), real clicks:
 * Godot fixture tests/saves/ork11e_o34_hunt (Fight entered, both pile-ins ended), Player 1 picks the Beast Snagga Boyz
 * (two loadout sections, two engaged targets). The dialog opens on the Best Weapons plan; TargetList + All to Target
 * re-point every section; Split… / the count buttons divide a section; ▲▼ reorder the resolution; the damage breakdown
 * unfolds; ◀ Back sends CANCEL_FIGHTER_SELECTION and the unit can be picked again; Fight! sends ONE
 * BATCH_FIGHT_ACTIONS (ASSIGN_ATTACKS per assignment, CONFIRM_AND_RESOLVE_ATTACKS, ROLL_DICE) and the attack resolves.
 * The windowed scenarios click /root/AttackAssignmentDialog/Content/ButtonContainer/AllToTargetButton then ConfirmButton:
 * here #AttackAssignmentDialog #AllToTargetButton / #ConfirmButton.
 */
/**
 * Disembark placement (Godot DisembarkController; Z1's Gut Hatch gap): save grenade_dupes, P1's Kommandos in a
 * Battlewagon, Movement phase. The host's 'disembark' board move (ui-kit disembarkPlacementRequest: CONFIRM_DISEMBARK
 * payload.positions in model order) is started here as the kit does. The models go down one per click, each judged as
 * Godot's _validate_disembark_position does (a model aimed past 3" is refused); Undo takes the last back; Escape
 * cancels the placement through onMoveCancel (DisembarkController.gd:444); the host's Confirm disembarks the unit.
 */
/** MovementController: a drop STAGES the move; "End This Unit's Move" (#end-unit-move, CONFIRM_UNIT_MOVE) ends it. */
async function endUnitMove(page: Page): Promise<boolean> {
  const b = page.locator('#end-unit-move');
  if ((await b.count()) === 0 || (await b.isDisabled())) return false;
  await b.click();
  return true;
}

async function disembark(device: object, SFX: string, PHONE: boolean): Promise<void> {
  const ctx = await browser.newContext({ ...device });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => failures.push(`page error: ${String(e)}`));
  page.on('console', (m) => {
    if (m.type?.() === 'error') failures.push(`console error: ${m.text()}`);
  });
  const U = 'U_KOMMANDOS_A';
  const toScreen = (x: number, y: number): Promise<{ x: number; y: number }> =>
    page.evaluate((q: { x: number; y: number }) => {
      // (a tap on the panel below the board scrolls the page on a phone: bring the board back first)
      document.querySelector('#board')!.scrollIntoView({ block: 'start' });
      const svg = document.querySelector('#board svg') as SVGSVGElement;
      const p = new DOMPoint(q.x, q.y).matrixTransform(((svg.querySelector('g.w40k-rot') as SVGGraphicsElement | null) ?? svg).getScreenCTM()!);
      return { x: p.x, y: p.y };
    }, { x, y });
  const tapAt = async (x: number, y: number): Promise<void> => {
    const s = await toScreen(x, y);
    if (PHONE) await page.touchscreen.tap(s.x, s.y);
    else {
      await page.mouse.move(s.x, s.y);
      await page.mouse.down();
      await page.mouse.up();
    }
  };
  await page.goto(`${url}?save=grenade_dupes&phase=7&seed=1&auto=0`);
  await page.waitForSelector('body[data-ready="1"]', { timeout: 60000 });
  // setup, not under test (the Disembark button and its prompt are ui-kit's): DISEMBARK_UNIT, then the host's board move
  const hull = await page.evaluate((u: string) => {
    const b = (window as any).__board;
    const { ui, session, F } = b;
    for (let i = 0; i < 6; i++) {
      const w = F.pendingWindow(session.state);
      if (!w) break;
      ui.run(F.declineWindowAction(w));
    }
    ui.run({ type: 'DISEMBARK_UNIT', actor_unit_id: u });
    const action = (d: any) => ({ type: 'CONFIRM_DISEMBARK', player: 1, actor_unit_id: u, payload: { positions: session.state.units[u].models.map((_m: any, i: number) => d[String(i)] ?? null).filter((p: any) => p !== null) } });
    (window as any).__spec = { kind: 'disembark', unitId: u, player: 1, maxInches: 3, notes: [], validate: (d: any) => { const v = session.validate(action(d)); return { valid: v.valid, errors: v.valid ? [] : [v.reason] }; }, action };
    (window as any).__cancelled = [];
    ui.opts.onMoveCancel = (spec: any) => (window as any).__cancelled.push(spec.unitId);
    ui.beginMove((window as any).__spec);
    const t = session.state.units[session.state.units[u].embarked_in].models[0];
    document.querySelector('#board')!.scrollIntoView({ block: 'start' });
    return { x: t.position.x, y: t.position.y, hw: (t.base_dimensions.width * 40) / 25.4 / 2 };
  }, U);
  check((await page.locator('#board').getAttribute('data-move')) === 'disembark', 'disembark: the board move is on (data-move="disembark")');
  check((await page.locator('#board svg g.disembark-range').count()) === 1, 'disembark: the 3" range outline is drawn round the Battlewagon');
  // Godot's DisembarkController: one model per click, each judged as it goes down (wholly within 3" of the hull, clear of
  // other models, out of Engagement Range); the panel counts them; Undo takes the last back; the host's Confirm sends.
  // Setup (not under test): ten spots in two rows along the hull's long side that the engine takes as a whole.
  const spots: Array<{ x: number; y: number }> | null = await page.evaluate((u: string) => {
    const { session } = (window as any).__board;
    const st = session.state;
    const t = st.units[st.units[u].embarked_in].models[0];
    const hw = (t.base_dimensions.width * 40) / 25.4 / 2;
    const hl = (t.base_dimensions.length * 40) / 25.4 / 2;
    const r = (Number(st.units[u].models[0].base_mm ?? 32) * 40) / 25.4 / 2;
    const n = st.units[u].models.filter((m: any) => m.alive !== false).length;
    const spec = (window as any).__spec;
    // bases 12 px apart: a tap lands within a few px of its spot (a phone's screen px is ~4.5 board px)
    for (const side of [1, -1]) for (const along of ['y', 'x']) for (const gap of [4, 6, 8]) {
      const row1 = (along === 'y' ? hw : hl) + r + gap;
      const ps = Array.from({ length: n }, (_v, i) => {
        const k = i % 5 - 2;
        const off = side * (row1 + Math.floor(i / 5) * (2 * r + 12));
        return along === 'y' ? { x: t.position.x + k * (2 * r + 12), y: t.position.y + off } : { x: t.position.x + off, y: t.position.y + k * (2 * r + 12) };
      });
      // clear of every model on the table too (Godot's _validate_disembark_position; the engine's CONFIRM_DISEMBARK does not check it)
      const clear = ps.every((p) => Object.entries(st.units).every(([id, ou]: [string, any]) => id === u || id === st.units[u].embarked_in || ou.models.every((om: any) => {
        if (om.alive === false || !om.position) return true;
        const or = om.base_dimensions ? (Math.max(Number(om.base_dimensions.length ?? 0), Number(om.base_dimensions.width ?? 0)) * 40) / 25.4 / 2 : (Number(om.base_mm ?? 32) * 40) / 25.4 / 2;
        return Math.hypot(om.position.x - p.x, om.position.y - p.y) > r + or + 6;
      })));
      if (clear && spec.validate(Object.fromEntries(ps.map((p, i) => [String(i), p]))).valid) return ps;
    }
    return null;
  }, U);
  check(spots !== null, `disembark setup: ten spots wholly within 3" of the hull the engine takes (${JSON.stringify(spots?.slice(0, 2))} …)`);
  const dd = () => page.evaluate(() => { const g = document.querySelector('#board svg g.deploy-draft'); return { valid: g?.getAttribute('data-valid') ?? '', placed: Number(g?.getAttribute('data-placed') ?? -1), disembark: g?.getAttribute('data-disembark') ?? '', models: document.querySelector('#disembark-place #deploy-models')?.textContent ?? '' }; });
  const d0 = await dd();
  check(d0.disembark === 'true' && d0.placed === 0 && /Models: 0\/10/.test(d0.models) && (await page.locator('#disembark-place #deploy-formation').count()) === 0, `disembark: the per-model draft and its counter, no formations ("${d0.models.slice(0, 40)}")`);
  if (spots) {
    // a model aimed 5" off the hull is refused (red, not placed)
    // straight out from the hull's long side, 6" past it (the range check, not an overlap, refuses it)
    const far = { x: hull.x, y: hull.y + (hull.y + hull.hw + 240 < 2360 ? 1 : -1) * (hull.hw + 240) };
    const fs = await toScreen(far.x, far.y);
    await page.mouse.move(fs.x, fs.y, { steps: 3 });
    for (let k = 0; k < 30 && (await dd()).valid === ''; k++) await new Promise((r) => setTimeout(r, 50));
    const red = await dd();
    await tapAt(far.x, far.y);
    const afterFar = await dd();
    check(red.valid === 'false' && afterFar.placed === 0, `disembark: a model aimed past 3" is red and not placed (${afterFar.placed} placed)`);
    for (const p of spots) {
      const s = await toScreen(p.x, p.y);
      await page.mouse.move(s.x, s.y, { steps: 2 });
      await tapAt(p.x, p.y);
    }
    const d1 = await dd();
    const v1 = await page.evaluate(() => { const { ui } = (window as any).__board; const d = ui.draft() ?? {}; return { n: Object.keys(d).length, v: (window as any).__spec.validate(d), verdict: document.querySelector('#disembark-place #deploy-host-verdict')?.getAttribute('data-valid') ?? '', own: !!document.querySelector('#disembark-place #deploy-confirm') }; });
    check(d1.placed === 10 && v1.n === 10 && v1.v.valid && v1.verdict === 'true' && !v1.own, `disembark: ten taps place the ten Kommandos one by one; the host's draft is legal (${v1.n} drafted; ${v1.v.valid ? 'valid' : v1.v.errors.join(', ')}), no board Confirm`);
    await page.screenshot({ path: join(out, `board-p5-disembark-per-model${SFX}.png`), fullPage: true });
    // Undo takes the last model back (DisembarkController undo)
    await page.locator('#disembark-place #deploy-undo').click();
    const d2 = await dd();
    check(d2.placed === 9 && Object.keys((await page.evaluate(() => (window as any).__board.ui.draft())) ?? {}).length === 9, `disembark: Undo takes the last model back (${d2.placed} placed, the host's draft too)`);
    await tapAt(spots[9].x, spots[9].y);
    // Escape cancels the placement (DisembarkController.gd:444): the host is told, the move ends, the unit stays embarked
    if (!PHONE) {
      await page.keyboard.press('Escape');
      const c = await page.evaluate((u: string) => ({ cancelled: (window as any).__cancelled, move: document.querySelector('#board')?.getAttribute('data-move') ?? '', emb: (window as any).__board.session.state.units[u].embarked_in, draft: !!document.querySelector('#board svg g.deploy-draft') }), U);
      check(JSON.stringify(c.cancelled) === JSON.stringify([U]) && c.move === '' && !!c.emb && !c.draft, `disembark: Escape cancels the placement (onMoveCancel ${JSON.stringify(c.cancelled)}, move ended, still embarked in ${c.emb})`);
      await page.evaluate(() => (window as any).__board.ui.beginMove((window as any).__spec));
      for (const p of spots) {
        const s = await toScreen(p.x, p.y);
        await page.mouse.move(s.x, s.y, { steps: 2 });
        await tapAt(p.x, p.y);
      }
    }
  }
  // the host's Confirm: CONFIRM_DISEMBARK with the drafted positions
  const ok = await page.evaluate((u: string) => {
    const { ui, session } = (window as any).__board;
    const done = ui.run((window as any).__spec.action(ui.draft()));
    ui.beginMove(null);
    return { done, emb: session.state.units[u].embarked_in ?? null, onTable: session.state.units[u].models.filter((m: any) => m.position).length };
  }, U);
  check(!!ok.done && ok.emb === null && ok.onTable === 10, `disembark: Confirm disembarks the unit (${ok.onTable} models on the table)`);
  // MovementController._announce_post_disembark_move: the unit can still move (its transport has not moved) — selected + told
  const note = String(await page.locator('#move-note').textContent().catch(() => '')).trim();
  check(/disembarked — it can still move\. Pick Move, Advance, or Stay Still in the movement panel\./.test(note) && (await page.locator('#sel').getAttribute('data-unit')) === U, `disembark: "${note}" and the unit is selected`);
  await page.screenshot({ path: join(out, `board-p5-disembark-done${SFX}.png`), fullPage: true });
  await ctx.close();
}

/**
 * A reserves arrival set up model by model (Y1 human-game, cf_g01 seq 188): the 6 Deffkoptas (75x42 mm ovals) of
 * ?live=reserves arrive by Deep Strike. Every ghost faces the enemy as Godot's (_initial_deploy_rotation_for), so the
 * whole-unit verdict (placementVerdict / placeAt) judges the formation (BoardUI.arrivalFormation) at that same facing and
 * in coherency, as Confirm does: at EVERY spot it calls legal, clicking the formation's spots one model at a time places
 * all 6 (at rotation 0 it called 4 spots legal where a model then clipped a wall or the Warbikers, and its one column of
 * 6 spanned 16", which Confirm refused). Then real clicks (taps) at one such spot, and Confirm: ONE PLACE_REINFORCEMENT.
 */
async function ovalArrival(device: object, SFX: string, PHONE: boolean): Promise<void> {
  const ctx = await browser.newContext({ ...device });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => failures.push(`page error: ${String(e)}`));
  page.on('console', (m) => {
    if (m.type?.() === 'error') failures.push(`console error: ${m.text()}`);
  });
  const RU = 'U_DEFFKOPTAS_B';
  const toScreen = (x: number, y: number): Promise<{ x: number; y: number }> =>
    page.evaluate((q: { x: number; y: number }) => {
      document.querySelector('#board')!.scrollIntoView({ block: 'start' });
      const svg = document.querySelector('#board svg') as SVGSVGElement;
      const p = new DOMPoint(q.x, q.y).matrixTransform(((svg.querySelector('g.w40k-rot') as SVGGraphicsElement | null) ?? svg).getScreenCTM()!);
      return { x: p.x, y: p.y };
    }, { x, y });
  const tapAt = async (x: number, y: number): Promise<void> => {
    const s = await toScreen(x, y);
    if (PHONE) await page.touchscreen.tap(s.x, s.y);
    else {
      await page.mouse.move(s.x, s.y, { steps: 2 });
      await page.mouse.down();
      await page.mouse.up();
    }
  };
  await page.goto(`${url}?live=reserves`);
  await page.waitForSelector('body[data-ready="1"]', { timeout: 60000 });
  await page.locator(`#reserves button[data-unit="${RU}"]`).click();
  await page.locator('#reinforce #place-deep-strike').click();
  // the formation's spots (BoardUI.arrivalFormation: setup.arrivalPositions at the ghost's facing), board px
  const scan = await page.evaluate((u: string) => {
    const { ui, session } = (window as any).__board;
    const st = session.state;
    const ms = st.units[u].models as any[];
    const n = ms.length;
    const W = Number(st.board.size.width) * 40;
    const H = Number(st.board.size.height) * 40;
    const column = (cx: number, cy: number): Array<{ x: number; y: number }> => ui.arrivalFormation(cx, cy);
    let legal = 0;
    const short: Array<[number, number, number]> = [];
    const spots: Array<{ x: number; y: number }> = [];
    for (let y = 50; y < H; y += 50) for (let x = 50; x < W; x += 50) {
      if (!ui.placementVerdict(x, y).valid) continue;
      legal++;
      for (const p of column(x, y)) ui.placeModelAt(p.x, p.y);
      const placed = ui.deployDraft.positions.filter((p: unknown) => p !== null).length;
      if (placed !== n) short.push([x, y, placed]);
      // the real clicks: a formation wholly on the table (IngressMove.validate_setup has no on-board check for Deep Strike)
      else if (spots.length === 0 && column(x, y).every((p) => p.x > 30 && p.x < W - 30 && p.y > 30 && p.y < H - 30)) spots.push(...column(x, y));
      ui.resetDeploy();
    }
    return { n, legal, short, spots, oval: ms[0].base_type, facing: ui.deployDraft.lastRotation };
  }, RU);
  check(scan.oval === 'oval' && scan.n === 6, `oval arrival: ${RU} is ${scan.n} ${scan.oval} bases`);
  check(scan.legal > 10 && scan.short.length === 0, `oval arrival: at every spot the whole-unit verdict calls legal (${scan.legal}), clicking each model places all ${scan.n} (short: ${JSON.stringify(scan.short.slice(0, 4))})`);
  // real clicks (taps) at the first such spot: each ghost green, each click places the next model
  let placed = 0;
  for (const p of scan.spots) {
    const s = await toScreen(p.x, p.y);
    if (!PHONE) {
      await page.mouse.move(s.x, s.y, { steps: 2 });
      await page.waitForFunction(() => document.querySelector('#board svg g.deploy-draft')?.getAttribute('data-valid') === 'true', undefined, { timeout: 10000 }).catch(() => {});
    }
    await tapAt(p.x, p.y);
    const now = await page.evaluate(() => Number(document.querySelector('#board svg g.deploy-draft')?.getAttribute('data-placed') ?? -1));
    if (now === placed + 1) placed = now;
    else process.stdout.write(`  (tap at ${Math.round(p.x)},${Math.round(p.y)} -> screen ${Math.round(s.x)},${Math.round(s.y)} hit ${await page.evaluate(([x, y]: number[]) => { const e = document.elementFromPoint(x, y); return e ? `${e.tagName}#${e.id}.${e.getAttribute('class')}` : 'none'; }, [s.x, s.y])}; reason ${await page.evaluate(() => [...document.querySelectorAll('#board svg [data-reason]')].map((t) => t.getAttribute('data-reason')).join('|'))})\n`);
  }
  const rots = await page.evaluate(() => (window as any).__board.ui.deployDraft?.rotations as number[]);
  check(placed === scan.n, `oval arrival: ${placed}/${scan.n} models placed by ${PHONE ? 'taps' : 'clicks'} at ${JSON.stringify(scan.spots.slice(0, 1).map((p) => [Math.round(p.x), Math.round(p.y)]))}… (facing ${rots?.map((r) => r.toFixed(2)).join(',')})`);
  await page.screenshot({ path: join(out, `board-p5-oval-arrival${SFX}.png`), fullPage: true });
  const h0 = await page.evaluate(() => (window as any).__board.session.history.length);
  await page.locator('#reinforce #deploy-confirm').click();
  const sent = await page.evaluate((h: number) => (window as any).__board.session.history.slice(h).map((x: any) => x.action), h0);
  const st = await page.evaluate((u: string) => Number((window as any).__board.session.state.units[u].status), RU);
  const why = await page.evaluate(() => String((window as any).__board.ui.error ?? ''));
  check(sent.length === 1 && sent[0].type === 'PLACE_REINFORCEMENT' && sent[0].model_positions.every((p: unknown) => p !== null) && st !== 7, `oval arrival: Confirm sends ONE ${sent[0]?.type} with all ${sent[0]?.model_positions?.length} models; ${RU} status ${st}${why ? ` (${why})` : ''}`);
  await ctx.close();
}

/**
 * Y6 / coordinator (wave 11): on a desktop the game's Pile In prompt covered the board's lower edge, and a unit there
 * could not be tapped: BoardUI's fit probes what covers each column from the board's bottom edge up, and the prompt
 * stops a few px short of that edge, so the probe met board at once and allowed no pan. Here a panel (a stand-in for
 * the host's prompt) covers the board's lower part above the lowest unit that can act, 6 px short of the bottom edge:
 * Fit pans the view so that unit shows above the panel, and a real click / tap selects it.
 */
async function coverPan(device: object, SFX: string, PHONE: boolean): Promise<void> {
  const ctx = await browser.newContext({ ...device });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => failures.push(`page error: ${String(e)}`));
  await page.goto(`${url}?live=movement`);
  await page.waitForSelector('body[data-ready="1"]', { timeout: 60000 });
  await page.evaluate(() => document.querySelector('#board')!.scrollIntoView({ block: 'start' }));
  // Y5 / coordinator (wave 12): a board setting changed while a full-screen menu (the game's in-game Settings) is over the
  // board redraws it, and the fit used to measure the menu as a panel over the board and pan the view (366 px). A
  // stand-in full-screen menu, then Scatter off (what Settings > Visual sends: setBoardSettings): the view stays.
  {
    const pan0 = await page.evaluate(() => Number((document.querySelector('#board') as HTMLElement).dataset.pan ?? 0));
    await page.evaluate(() => {
      const d = document.createElement('div');
      d.id = 'e2e-settings';
      d.style.cssText = 'position:fixed;inset:0;background:rgba(12,12,20,0.96);z-index:80';
      document.body.appendChild(d);
      (window as any).__board.ui.setBoardSettings({ scatter: false });
    });
    await new Promise((r) => setTimeout(r, 400));
    const st = await page.evaluate(() => ({ pan: Number((document.querySelector('#board') as HTMLElement).dataset.pan ?? 0), scatter: (window as any).__board.ui.opts.scatter }));
    check(st.scatter === false && Math.abs(st.pan - pan0) < 0.5, `settings: Scatter off under a full-screen menu redraws the board without panning it (pan ${pan0.toFixed(0)} -> ${st.pan.toFixed(0)})`);
    await page.evaluate(() => { document.getElementById('e2e-settings')?.remove(); (window as any).__board.ui.setBoardSettings({ scatter: true }); });
    await new Promise((r) => setTimeout(r, 300));
  }
  // the lowest model (on screen) of a unit the engine offers an action to now: the reveal's target
  const pick = await page.evaluate(() => {
    const { ui, session } = (window as any).__board;
    const svg = document.querySelector('#board svg') as SVGSVGElement;
    const ctm = ((svg.querySelector('g.w40k-rot') as SVGGraphicsElement | null) ?? svg).getScreenCTM()!;
    const seat = session.seat || Number(session.state.meta.active_player);
    const units = new Set<string>();
    for (const a of ui.available().actions) { const u = String(a.actor_unit_id ?? a.unit_id ?? ''); if (u && session.state.units[u] && Number(session.state.units[u].owner) === seat) units.add(u); }
    let best: any = null;
    for (const u of units) for (const m of session.state.units[u].models) {
      if (m.alive === false || !m.position) continue;
      const q = new DOMPoint(m.position.x, m.position.y).matrixTransform(ctm);
      if (!best || q.y > best.sy) best = { u, x: m.position.x, y: m.position.y, sy: q.y };
    }
    const r = svg.getBoundingClientRect();
    return { best, svgTop: r.top, svgBottom: Math.min(r.bottom, innerHeight), left: r.left, width: r.width };
  });
  check(pick.best !== null, `cover: a unit that can act (${pick.best?.u}) at screen y ${Math.round(pick.best?.sy ?? 0)}`);
  if (!pick.best) { await ctx.close(); return; }
  // the stand-in prompt: from 40 px above that model down to 6 px short of the board's bottom edge, the board's width
  const top = Math.max(pick.svgTop + 40, pick.best.sy - 40);
  await page.evaluate(([t, b, l, w]: number[]) => {
    const d = document.createElement('div');
    d.id = 'e2e-cover';
    d.style.cssText = `position:fixed;left:${l}px;width:${w}px;top:${t}px;height:${b - 6 - t}px;background:rgba(20,20,30,0.92);z-index:50`;
    document.body.appendChild(d);
  }, [top, pick.svgBottom, pick.left, pick.width]);
  const covered0 = await page.evaluate(([x, y]: number[]) => { const svg = document.querySelector('#board svg')!; const ctm = ((svg.querySelector('g.w40k-rot') as SVGGraphicsElement | null) ?? (svg as unknown as SVGGraphicsElement)).getScreenCTM()!; const q = new DOMPoint(x, y).matrixTransform(ctm); const e = document.elementFromPoint(q.x, q.y); return !(e && svg.contains(e)); }, [pick.best.x, pick.best.y]);
  check(covered0, `cover: the panel covers ${pick.best.u}'s lowest model (6 px of board left under it)`);
  await page.evaluate(() => (window as any).__board.ui.fitBoard());
  await new Promise((r) => setTimeout(r, 400));
  const after = await page.evaluate(([x, y]: number[]) => {
    const svg = document.querySelector('#board svg')!;
    const ctm = ((svg.querySelector('g.w40k-rot') as SVGGraphicsElement | null) ?? (svg as unknown as SVGGraphicsElement)).getScreenCTM()!;
    const q = new DOMPoint(x, y).matrixTransform(ctm);
    const e = document.elementFromPoint(q.x, q.y);
    return { pan: Number((document.querySelector('#board') as HTMLElement).dataset.pan ?? 0), visible: !!(e && svg.contains(e)), sx: q.x, sy: q.y };
  }, [pick.best.x, pick.best.y]);
  check(after.pan > 0 && after.visible, `cover: Fit pans the view (pan ${after.pan.toFixed(0)} board px) so ${pick.best.u}'s model shows above the panel`);
  await page.screenshot({ path: join(out, `board-cover-pan${SFX}.png`), fullPage: true });
  if (after.visible) {
    if (PHONE) await page.touchscreen.tap(after.sx, after.sy);
    else await page.mouse.click(after.sx, after.sy);
    await new Promise((r) => setTimeout(r, 200));
    const sel = await page.evaluate(() => (window as any).__board.ui.selected as string);
    check(sel === pick.best.u, `cover: a real ${PHONE ? 'tap' : 'click'} on it selects ${sel}`);
  }
  await ctx.close();
}

/**
 * One-board S5: BoardUI over a PlannerSession (src/planner-session.ts) fed by the demo's stand-in for the calc planner's
 * hooks (demo/fake-planner.ts, C1's plannerHooks() contract, inches). Real drags: a unit of the side NOT to move (free
 * placement) goes 3" down -> moveUnit + endMove and the token is there; Shift-drag of one model -> moveModel +
 * endModelMove, the others stay; Undo (the panel's button) -> the planner's undo; the board camera zooms (wheel).
 */
async function planner(device: object, SFX: string, PHONE: boolean): Promise<void> {
  const ctx = await browser.newContext({ ...device });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => failures.push(`page error: ${String(e)}`));
  page.on('console', (m) => {
    if (m.type?.() === 'error') failures.push(`console error: ${m.text()}`);
  });
  await page.goto(`${url}?save=grenade_dupes&phase=7&seed=1&auto=0&planner`);
  await page.waitForSelector('body[data-ready="1"]', { timeout: 60000 });
  const info = await page.evaluate(() => {
    const { session } = (window as any).__board;
    document.querySelector('#board')!.scrollIntoView({ block: 'start' });
    const st = session.state;
    const ids = Object.keys(st.units);
    const two = ids.find((id) => st.units[id].owner === 2 && st.units[id].models.length === 1)!;
    const one = ids.find((id) => st.units[id].owner === 1 && st.units[id].models.length >= 5)!;
    return { active: st.meta.active_player, two, one, tkTwo: session.tokenOf(two), tkOne: session.tokenOf(one), units: ids.length };
  });
  check(info.units > 10 && info.active === 1 && !!info.two && !!info.one, `planner: the board draws the planner's ${info.units} tokens (P1 active; a P2 unit ${info.tkTwo}, a P1 squad ${info.tkOne})`);
  const pos = (u: string): Promise<Array<{ x: number; y: number }>> => page.evaluate((id: string) => (window as any).__board.session.state.units[id].models.map((m: any) => ({ x: m.position.x, y: m.position.y })), u);
  const toScreen = (x: number, y: number): Promise<{ x: number; y: number }> =>
    page.evaluate((q: { x: number; y: number }) => {
      const svg = document.querySelector('#board svg') as SVGSVGElement;
      const p = new DOMPoint(q.x, q.y).matrixTransform(((svg.querySelector('g.w40k-rot') as SVGGraphicsElement | null) ?? svg).getScreenCTM()!);
      return { x: p.x, y: p.y };
    }, { x, y });
  const drag = async (from: { x: number; y: number }, to: { x: number; y: number }, shift = false): Promise<void> => {
    const a = await toScreen(from.x, from.y);
    const b = await toScreen(to.x, to.y);
    if (shift) await page.keyboard.down('Shift');
    await page.mouse.move(a.x, a.y);
    await page.mouse.down();
    await page.mouse.move((a.x + b.x) / 2, (a.y + b.y) / 2, { steps: 4 });
    await page.mouse.move(b.x, b.y, { steps: 4 });
    await page.mouse.up();
    if (shift) await page.keyboard.up('Shift');
  };
  const calls = (): Promise<string[]> => page.evaluate(() => [...(window as any).__board.hooks.calls]);
  // the panel tells the planner's free placement apart from an engine move (no move budget readout)
  await page.evaluate((id: string) => (window as any).__board.ui.select(id), info.two);
  const hint = await page.evaluate(() => ({ kind: document.querySelector('#drag-hint')?.getAttribute('data-kind') ?? '', info: !!document.querySelector('#move-info') }));
  check(hint.kind === 'free' && !hint.info, `planner: the panel says free placement and shows no move budget (${JSON.stringify(hint)})`);
  // the P2 unit (not the active player's): free placement drags it 3" down
  const p0 = (await pos(info.two))[0];
  await drag(p0, { x: p0.x, y: p0.y + 120 });
  const p1 = (await pos(info.two))[0];
  const c1 = await calls();
  check(c1.some((c) => c.startsWith(`moveUnit ${info.tkTwo} `)) && c1.includes(`endMove ${info.tkTwo}`) && Math.abs(p1.y - p0.y - 120) < 3 && Math.abs(p1.x - p0.x) < 3,
    `planner: dragging the P2 unit 3" calls moveUnit + endMove and the token moves (${Math.round(p0.x)},${Math.round(p0.y)} -> ${Math.round(p1.x)},${Math.round(p1.y)}; ${c1.slice(-2).join(' | ')})`);
  await page.screenshot({ path: join(out, `board-p5-planner-unit${SFX}.png`), fullPage: true });
  // Shift-drag one model of the P1 squad: only it moves
  if (!PHONE) {
    const s0 = await pos(info.one);
    await drag(s0[0], { x: s0[0].x - 60, y: s0[0].y }, true);
    const s1 = await pos(info.one);
    const c2 = await calls();
    const others = s1.slice(1).every((p, i) => Math.hypot(p.x - s0[i + 1].x, p.y - s0[i + 1].y) < 0.5);
    check(c2.some((c) => c.startsWith(`moveModel ${info.tkOne} 0 `)) && c2.includes(`endModelMove ${info.tkOne}`) && Math.abs(s1[0].x - s0[0].x + 60) < 3 && others,
      `planner: Shift-dragging one model calls moveModel + endModelMove; only it moves (${Math.round(s0[0].x)} -> ${Math.round(s1[0].x)})`);
    // Undo (the panel's button): the planner's undo puts the model back
    await page.locator('#panel button[data-ui="undo"]').click();
    const s2 = await pos(info.one);
    check((await calls()).includes('undo') && Math.hypot(s2[0].x - s0[0].x, s2[0].y - s0[0].y) < 0.5, 'planner: Undo calls the planner\'s undo and the model is back');
  }
  await page.locator('#panel button[data-ui="undo"]').click();
  const p2 = (await pos(info.two))[0];
  check(Math.hypot(p2.x - p0.x, p2.y - p0.y) < 0.5, 'planner: Undo again puts the P2 unit back');
  // the board's own camera (BoardUI): zoom in over the planner
  if (!PHONE) {
    const b = await page.evaluate(() => { const r = document.querySelector('#board svg')!.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + Math.min(r.height, 700) / 2 }; });
    await page.mouse.move(b.x, b.y);
    await page.keyboard.press('Equal');
    await page.keyboard.press('Equal');
    check(Number(await page.evaluate(() => (window as any).__board.ui.viewZoom)) > 1.2, 'planner: \'=\' zooms the board camera over the planner');
  }
  // C1's planner hooks (the calc on BoardUI): a tap goes to the host (tapUnit, both taps of a double-tap) and the board
  // shows the host's selection / target; the host's attributes are on the tokens; models mode drags one base without
  // Shift; a host tool takes the gesture (pointer, inches); a desktop left-drag on empty board pans
  {
    const tapTok = async (u: string): Promise<void> => {
      const q = await page.evaluate((id: string) => { const g = document.querySelector(`#board svg g.unit[data-unit="${id}"] g.model`)!; g.scrollIntoView({ block: 'center', inline: 'center' }); const r = g.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; }, u);
      if (PHONE) await page.touchscreen.tap(q.x, q.y);
      else {
        await page.mouse.move(q.x, q.y);
        await page.mouse.down();
        await page.mouse.up();
      }
    };
    await page.evaluate(() => (window as any).__board.ui.fitBoard());
    const n0 = (await calls()).length;
    await tapTok(info.one);
    await tapTok(info.one);
    const t1 = await page.evaluate(([one, n]: [string, number]) => ({ taps: (window as any).__board.hooks.calls.slice(n).filter((c: string) => c.startsWith('tapUnit')), sel: (window as any).__board.ui.selected, cls: document.querySelector(`#board svg g.unit[data-unit="${one}"]`)?.classList.contains('selected') ?? false }), [info.one, n0] as [string, number]);
    check(t1.taps.length === 2 && t1.taps.every((c: string) => c === `tapUnit ${info.tkOne}`) && t1.sel === info.one && t1.cls, `planner hooks: both taps of a double-tap reach the host (${t1.taps.join(' | ')}); the board shows its selection (${t1.sel})`);
    await page.evaluate((tk: string) => { const b = (window as any).__board; b.hooks.setTarget(tk); b.ui.render(); }, info.tkTwo);
    const t2 = await page.evaluate(([two, one, tkOne]: string[]) => ({ chosen: document.querySelector(`#board svg g.unit[data-unit="${two}"]`)?.classList.contains('chosen') ?? false, tok: !!document.querySelector(`#board svg g.unit[data-unit="${one}"][data-tok="${tkOne}"]`), model: !!document.querySelector(`#board svg g.unit[data-unit="${one}"] g.model[data-tok-model="${tkOne}:0"]`) }), [info.two, info.one, info.tkOne]);
    check(t2.chosen && t2.tok && t2.model, `planner hooks: the host's target is drawn as chosen; its attributes are on g.unit / g.model (${JSON.stringify(t2)})`);
    // models mode: a plain drag on model 1 of the squad moves that base alone
    await page.evaluate((tk: string) => (window as any).__board.hooks.setModels(tk), info.tkOne);
    const m0 = await pos(info.one);
    const nm = (await calls()).length;
    await drag(m0[1], { x: m0[1].x, y: m0[1].y + 60 });
    const m1 = await pos(info.one);
    const cm = (await calls()).slice(nm);
    const rest = m1.every((p, i) => i === 1 || Math.hypot(p.x - m0[i].x, p.y - m0[i].y) < 0.5);
    check(cm.some((c) => c.startsWith(`moveModel ${info.tkOne} 1 `)) && Math.abs(m1[1].y - m0[1].y - 60) < 3 && rest, `planner hooks: models mode drags one base without Shift (${cm.slice(-2).join(' | ')})`);
    await page.evaluate(() => (window as any).__board.hooks.setModels(null));
    // a host tool takes the gesture: down on the squad's base, move, up; the board selects / moves / pans nothing
    await page.evaluate(() => (window as any).__board.hooks.setTool(true));
    const before = await page.evaluate(() => ({ vb: document.querySelector('#board svg')!.getAttribute('viewBox'), n: (window as any).__board.hooks.calls.length }));
    const a = m1[2];
    await drag(a, { x: a.x + 160, y: a.y + 40 });
    const tool = await page.evaluate(([b0]: [any]) => { const b = (window as any).__board; return { ev: b.hooks.toolEvents, vb: document.querySelector('#board svg')!.getAttribute('viewBox'), calls: b.hooks.calls.slice(b0.n) }; }, [before] as [any]);
    // (the host also hears hover moves before the press: the gesture starts at its 'down')
    const fromDown = tool.ev.slice(Math.max(0, tool.ev.findIndex((x: any) => x.phase === 'down')));
    const phases = fromDown.map((x: any) => x.phase);
    const down = fromDown.find((x: any) => x.phase === 'down');
    const m2 = await pos(info.one);
    check(phases[0] === 'down' && phases.includes('move') && phases[phases.length - 1] === 'up' && down?.unitTk === info.tkOne && down?.modelIndex === 2 && Math.abs(down.x - a.x / 40) < 0.3 && tool.calls.length === 0 && tool.vb === before.vb && Math.hypot(m2[2].x - a.x, m2[2].y - a.y) < 0.5,
      `planner hooks: a host tool takes the gesture (${phases[0]} … ${phases[phases.length - 1]}, ${phases.length} events; down on ${down?.unitTk} model ${down?.modelIndex} at ${down?.x.toFixed(1)}",${down?.y.toFixed(1)}"); the board moved, selected and panned nothing`);
    await page.evaluate(() => (window as any).__board.hooks.setTool(false));
    // desktop: a left-drag on empty board pans the zoomed camera
    if (!PHONE) {
      await page.keyboard.press('Equal');
      await page.keyboard.press('Equal');
      const empty = await page.evaluate(() => {
        const svg = document.querySelector('#board svg') as SVGSVGElement;
        const r = svg.getBoundingClientRect();
        for (let y = r.y + 40; y < Math.min(r.bottom, 860) - 40; y += 30) for (let x = r.x + 40; x < r.right - 40; x += 30) {
          const el = document.elementFromPoint(x, y);
          if (el && svg.contains(el) && !el.closest('g.unit') && !el.closest('[data-objective]')) return { x, y };
        }
        return null;
      });
      const vb0 = await page.evaluate(() => document.querySelector('#board svg')!.getAttribute('viewBox'));
      if (empty) {
        await page.mouse.move(empty.x, empty.y);
        await page.mouse.down();
        await page.mouse.move(empty.x + 80, empty.y + 60, { steps: 5 });
        await page.mouse.up();
      }
      const vb1 = await page.evaluate(() => document.querySelector('#board svg')!.getAttribute('viewBox'));
      check(!!empty && vb1 !== vb0, `planner hooks: a desktop left-drag on empty board pans the camera (viewBox ${vb0} -> ${vb1})`);
      // BoardUIOptions.panMargin (C1, the calc's boardview setView): drags far to the right stop at the board's left
      // edge by default; with &panMargin=0.25 the view goes a quarter of its own width past it
      const panLeft = async (): Promise<{ x: number; w: number }> => {
        const svg = await page.evaluate(() => { const r = document.querySelector('#board svg')!.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; });
        for (let i = 0; i < 4; i++) {
          const spot = await page.evaluate(() => {
            const svg = document.querySelector('#board svg') as SVGSVGElement;
            const r = svg.getBoundingClientRect();
            for (let y = r.y + 40; y < Math.min(r.bottom, 860) - 40; y += 30) for (let x = r.x + 20; x < r.x + r.width / 3; x += 20) {
              const el = document.elementFromPoint(x, y);
              if (el && svg.contains(el) && !el.closest('g.unit') && !el.closest('[data-objective]')) return { x, y };
            }
            return null;
          });
          if (!spot) break;
          await page.mouse.move(spot.x, spot.y);
          await page.mouse.down();
          await page.mouse.move(Math.min(spot.x + svg.w * 0.6, svg.x + svg.w - 5), spot.y, { steps: 6 });
          await page.mouse.up();
        }
        return page.evaluate(() => { const vb = (document.querySelector('#board svg') as SVGSVGElement).viewBox.baseVal; return { x: vb.x, w: vb.width }; });
      };
      const edge0 = await panLeft();
      check(Math.abs(edge0.x) < 0.5, `planner hooks: panMargin 0 (default): the camera stops at the board edge (viewBox x ${edge0.x.toFixed(1)})`);
      await page.goto(`${url}?save=grenade_dupes&phase=7&seed=1&auto=0&planner&panMargin=0.25`);
      await page.waitForSelector('body[data-ready="1"]', { timeout: 60000 });
      await page.evaluate(() => (window as any).__board.ui.fitBoard?.());
      await page.keyboard.press('Equal');
      await page.keyboard.press('Equal');
      const edge1 = await panLeft();
      check(edge1.x < -0.2 * edge1.w && edge1.x > -0.26 * edge1.w, `planner hooks: panMargin 0.25: the view goes a quarter of its width past the edge (viewBox x ${edge1.x.toFixed(1)}, w ${edge1.w.toFixed(1)})`);
    }
  }
  await page.screenshot({ path: join(out, `board-p5-planner${SFX}.png`), fullPage: true });
  await ctx.close();
}

/**
 * AI2 tutorial gap 14: on a phone a pile-in could only move the whole unit (one model needed Shift-drag). Now a finger
 * held still on a model for BoardUI.HOLD_MS before it moves drags that model alone (the touch twin of Shift-drag);
 * moving at once still drags the whole unit. Real touch events (CDP Input.dispatchTouchEvent) on the host-requested
 * pile-in draft (the ui-kit 'board' prompt, as the game app shows it), cf_g01 live at the fight.
 */
/**
 * Godot's PileInDialog pivots (FightController _rotate_pile_in_model_by_angle / _start_model_rotation_pile_in ..
 * _end_model_rotation_pile_in / _enforce_effective_cap_after_pivot), through the game app's composition: the save
 * sm11e_m3a_active in @w40k/ui-kit's HUD (&kit), FIGHT pile-in step, P1. Checked against live Godot on the same save
 * (2026-12-24): a drag of bike m2 0.98" toward the enemy, E E (+30°) and a right-drag (+48°) -> Confirm Move sends
 * PILE_IN {movements: {"1": …}, rotations: {"1": 1.368}}. Here: ui-kit's "Pile in: Outrider Squad" board move, bike m2
 * Shift-dragged 2.5", E E pulls it back to 1" (3" less the 2" pivot cost), a right-drag turns it 45° more, ui-kit's
 * Confirm move sends PILE_IN with `rotations`, and the bike ends turned.
 */
async function pilePivots(device: object, SFX: string, PHONE: boolean): Promise<void> {
  const ctx = await browser.newContext({ ...device });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => failures.push(`page error: ${String(e)}`));
  await page.goto(`${url}?save=sm11e_m3a_active&phase=10&seed=1&auto=0&kit`);
  await page.waitForSelector('body[data-ready="1"]', { timeout: 60000 });
  const FU = 'U_OUTRIDER_SQUAD_A', K = '1';
  const svgSel = '.uk-board-slot svg.w40k-board';
  check((await page.locator('[data-uk-dialog="PileInDialog"]').count()) === 1, 'kit: ui-kit\'s PileInDialog is up for P1\'s pile-in step');
  await page.locator('[data-uk-dialog="PileInDialog"] button', { hasText: 'Pile in: Outrider Squad' }).click();
  check((await page.evaluate(() => (window as any).__board.ui.draft() !== null)), '"Pile in: Outrider Squad" starts the board move');
  const scr = (x: number, y: number): Promise<{ x: number; y: number }> => page.evaluate(([px, py, sel]: [number, number, string]) => {
    const svg = document.querySelector(sel) as SVGSVGElement;
    svg.scrollIntoView({ block: 'center' });
    const q = new DOMPoint(px, py).matrixTransform(((svg.querySelector('g.w40k-rot') as SVGGraphicsElement | null) ?? svg).getScreenCTM()!); // board coordinates: under the view rotation (--rot)
    return { x: q.x, y: q.y };
  }, [x, y, svgSel] as [number, number, string]);
  const m0 = await page.evaluate(([u, k]: [string, string]) => { const m = (window as any).__board.session.state.units[u].models[Number(k)]; return { x: m.position.x, y: m.position.y, rot: Number(m.rotation ?? 0), base: String(m.base_type) }; }, [FU, K] as [string, string]);
  const a = await scr(m0.x, m0.y);
  const b = await scr(m0.x, m0.y - 100);
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  await page.mouse.move(b.x, b.y, { steps: 8 });
  await page.mouse.up();
  const ghost = () => page.evaluate(([u, k, sel]: [string, string, string]) => {
    const g = document.querySelector(`${sel} g.ghost.draft g.ghost-model[data-key="${k}"]`);
    const t = /translate\(([-\d.e]+) ([-\d.e]+)\)/.exec(g?.getAttribute('transform') ?? '');
    const m = (window as any).__board.session.state.units[u].models[Number(k)];
    const st = document.querySelector('[data-uk-board-status]');
    return { d: t ? Math.hypot(Number(t[1]) - m.position.x, Number(t[2]) - m.position.y) / 40 : -1, x: Number(t?.[1]), y: Number(t?.[2]), rot: g?.getAttribute('data-rot') ?? '', status: st?.textContent ?? '', valid: st?.getAttribute('data-uk-valid') ?? '', confirm: !(document.querySelector('[data-uk-submit="board"]') as HTMLButtonElement | null)?.disabled };
  }, [FU, K, svgSel] as [string, string, string]);
  const g1 = await ghost();
  check(g1.d > 1.5, `bike m2 (${m0.base}) dragged ${g1.d.toFixed(2)}" toward the enemy in the PileInDialog move`);
  await page.keyboard.press('e');
  await page.keyboard.press('e');
  const g2 = await ghost();
  check(g2.rot === String(Math.round((m0.rot * 180) / Math.PI + 30)) && Math.abs(g2.d - 1) < 0.03, `E E turn the last-touched bike 30° (data-rot ${g2.rot}); the 2" pivot cost pulls it back to ${g2.d.toFixed(2)}"`);
  check(g2.valid === 'true' && g2.confirm, `ui-kit re-validates with the turn: "${g2.status}", Confirm move on`);
  await page.screenshot({ path: join(out, `kit-pile-pivot-qe${SFX}.png`), fullPage: true });
  const r0 = Math.hypot(m0.x - g2.x, m0.y - g2.y);
  const ang0 = Math.atan2(m0.y - g2.y, m0.x - g2.x);
  const p0 = await scr(m0.x, m0.y);
  const p1 = await scr(g2.x + Math.cos(ang0 + Math.PI / 4) * r0, g2.y + Math.sin(ang0 + Math.PI / 4) * r0);
  await page.mouse.move(p0.x, p0.y);
  await page.mouse.down({ button: 'right' });
  await page.mouse.move(p1.x, p1.y, { steps: 8 });
  await page.mouse.up({ button: 'right' });
  const g3 = await ghost();
  check(g3.rot === String(Math.round((m0.rot * 180) / Math.PI + 75)) && Math.abs(g3.d - 1) < 0.03 && g3.valid === 'true', `right-drag turns the bike 45° more round its drafted centre (data-rot ${g3.rot}); "${g3.status}"`);
  await page.screenshot({ path: join(out, `kit-pile-pivot-rdrag${SFX}.png`), fullPage: true });
  const n0 = await page.evaluate(() => (window as any).__board.session.history.length);
  await page.locator('[data-uk-submit="board"]').click();
  const r = await page.evaluate(([u, k, n]: [string, string, number]) => { const s = (window as any).__board.session; const h = s.history; const m = s.state.units[u].models[Number(k)]; return { n: h.length - n, last: h[h.length - 1]?.action ?? null, rot: Number(m.rotation ?? 0), d: 0 }; }, [FU, K, n0] as [string, string, number]);
  const want = m0.rot + (75 * Math.PI) / 180;
  check(r.n === 1 && r.last?.type === 'PILE_IN' && Math.abs(Number(r.last.rotations?.[K]) - r.rot) < 1e-9 && Math.abs(r.rot - want) < 0.02 && Object.keys(r.last.movements ?? {}).join() === K,
    `Confirm move: PILE_IN {movements: {${Object.keys(r.last?.movements ?? {}).join()}}, rotations: {${K}: ${((r.rot * 180) / Math.PI).toFixed(1)}°}} (Godot's shape); the bike ends turned`);
  await page.screenshot({ path: join(out, `kit-pile-pivot-done${SFX}.png`), fullPage: true });
  void PHONE;
  await ctx.close();
}

/**
 * ChargeController._calculate_snap_to_base_contact skips a contact spot that would overlap another model. Wave-13 human
 * game (cf_g01 --human 2 --active --profile fixed, seq 535; Y2 5f8402b0c): the Mek's 5" Heroic Intervention into Blade
 * Champion Beta, dragged toward the AI's engine-legal end, used to snap into contact at a spot overlapping Warbikers
 * Beta m3 and keep it: every drop was refused. The state is that game's (test/fixtures/cf_g01_hi_mek_seq535.w40ksave).
 */
async function hiSnap(device: object, SFX: string, PHONE: boolean): Promise<void> {
  const ctx = await browser.newContext({ ...device });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => failures.push(`page error: ${String(e)}`));
  const cdp: any = PHONE ? await (ctx as any).newCDPSession(page) : null;
  const touch = (type: string, pts: Array<{ x: number; y: number }>): Promise<unknown> => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : pts.map((q) => ({ x: q.x, y: q.y, id: 1, radiusX: 4, radiusY: 4, force: 1 })) });
  const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
  await page.goto(`${url}?save=cf_g01_hi_mek_seq535&seed=1&auto=0&prologue=none`);
  await page.waitForSelector('body[data-ready="1"]', { timeout: 60000 });
  const U = 'U_MEK_A';
  if (process.env.HISNAP_DBG) console.log('[dbg]', JSON.stringify(await page.evaluate(() => { const st = (window as any).__board.session.state; return { phase: st.meta.phase, ap: st.meta.active_player, hi: st.phase_state?.charge?.heroic_intervention_pending_charge, hiu: st.phase_state?.charge?.heroic_intervention_unit_id, aw: st.phase_state?.charge?.awaiting_heroic_intervention, acts: (window as any).__board.ui.available().actions.map((x: any) => x.type).slice(0, 12), panel: (document.querySelector('#panel')?.textContent ?? '').slice(0, 400) }; })));
  const hi = await page.locator('#hi-move').getAttribute('data-unit').catch(() => null);
  check(hi === U, `hi snap: the Heroic Intervention panel offers the Mek's move (${hi})`);
  await page.locator(`#hi-move button[data-ui="select"][data-unit="${U}"]`).click();
  // the AI's move (engine-legal): 5" roll, ~3.7" up-left into Blade Champion Beta, past Warbikers Beta
  const from = { x: 1305.76123046875, y: 1240.980224609375 };
  const to = { x: 1197.3939208984375, y: 1140.96728515625 };
  const screen = (x: number, y: number): Promise<{ x: number; y: number }> =>
    page.evaluate((q: { x: number; y: number }) => {
      document.querySelector('#board')!.scrollIntoView({ block: 'start' });
      const svg = document.querySelector('#board svg') as SVGSVGElement;
      const p = new DOMPoint(q.x, q.y).matrixTransform(((svg.querySelector('g.w40k-rot') as SVGGraphicsElement | null) ?? svg).getScreenCTM()!);
      return { x: p.x, y: p.y };
    }, { x, y });
  const a = await screen(from.x, from.y);
  const b = await screen(to.x, to.y);
  const ghost = (): Promise<{ valid: string; tr: string; why: string }> => page.evaluate(() => {
    const g = document.querySelector('#board svg g.ghost:not(.charge-stage)');
    return { valid: g?.getAttribute('data-valid') ?? '', tr: g?.getAttribute('transform') ?? '', why: document.querySelector('#board svg .ghost-reason')?.textContent ?? '' };
  });
  if (PHONE) await touch('touchStart', [a]);
  else {
    await page.mouse.move(a.x, a.y);
    await page.mouse.down();
  }
  for (let i = 1; i <= 12; i++) {
    const q = { x: a.x + ((b.x - a.x) * i) / 12, y: a.y + ((b.y - a.y) * i) / 12 };
    if (PHONE) await touch('touchMove', [q]);
    else await page.mouse.move(q.x, q.y);
    await sleep(30);
  }
  await sleep(150);
  const g = await ghost();
  check(g.valid === 'true', `hi snap: the Mek's ghost at the AI's end is legal (no snap onto a spot overlapping Warbikers Beta) (valid ${g.valid}, ${g.tr}${g.why ? `, "${g.why}"` : ''})`);
  await page.screenshot({ path: join(out, `hi-snap-mek-drag${SFX}.png`), fullPage: !PHONE });
  if (PHONE) await touch('touchEnd', []);
  else await page.mouse.up();
  await sleep(150);
  const note = (await page.locator('#charge-note').textContent().catch(() => '')) ?? '';
  const live = await page.locator('#confirm-charge:not([disabled])').count();
  check(/1 model\(s\) placed/.test(note) && live === 1, `hi snap: the drop places the Mek and Confirm Charge Moves is live ("${note}")`);
  const before = await page.evaluate(() => (window as any).__board.session.history.length);
  await page.locator('#confirm-charge').click();
  await sleep(300);
  const r = await page.evaluate((u: string) => {
    const { session } = (window as any).__board;
    const m = session.state.units[u].models[0];
    const last = session.history.at(-1)?.action ?? {};
    return { n: session.history.length, type: last.type, x: m.position.x, y: m.position.y, pending: Object.keys(session.state.phase_state?.charge?.heroic_intervention_pending_charge ?? {}).length };
  }, U);
  const moved = Math.hypot(r.x - from.x, r.y - from.y) / 40;
  check(r.n === before + 1 && r.type === 'APPLY_HEROIC_INTERVENTION_MOVE' && moved > 3 && moved <= 5.01 && r.pending === 0,
    `hi snap: Confirm sends APPLY_HEROIC_INTERVENTION_MOVE; the Mek moved ${moved.toFixed(2)}" (roll 5") and the Heroic Intervention is done`);
  await page.screenshot({ path: join(out, `hi-snap-mek-done${SFX}.png`), fullPage: !PHONE });
  await ctx.close();
}

async function longPress(device: object, SFX: string): Promise<void> {
  const ctx = await browser.newContext({ ...device });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => failures.push(`page error: ${String(e)}`));
  const cdp: any = await (ctx as any).newCDPSession(page);
  const touch = (type: string, pts: Array<{ x: number; y: number }>): Promise<unknown> => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : pts.map((q) => ({ x: q.x, y: q.y, id: 1, radiusX: 4, radiusY: 4, force: 1 })) });
  const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
  await page.goto(`${url}?live=fight`);
  await page.waitForSelector('body[data-ready="1"]', { timeout: 60000 });
  // the pile-in unit with the most models; models in base contact are locked (gap sweep row 61, Godot T4-5): they never
  // move, so the hold / drag checks use the free ones
  const begin = (): Promise<{ u: string; models: Array<{ k: string; x: number; y: number }>; locked: string[] }> =>
    page.evaluate(() => {
      const { ui, session } = (window as any).__board;
      ui.beginMove(null);
      const alive = (u: string): number => session.state.units[u].models.filter((m: any) => m.alive !== false).length;
      const p = ui.available().actions.filter((a: any) => a.type === 'PILE_IN').sort((a: any, b: any) => alive(String(b.unit_id)) - alive(String(a.unit_id)))[0];
      const u = String(p.unit_id);
      const action = (d: any) => ({ type: 'PILE_IN', unit_id: u, actor_unit_id: u, movements: d });
      ui.beginMove({ kind: 'pile_in', unitId: u, player: 1, maxInches: 3, notes: [], validate: (d: any) => { const v = session.validate(action(d)); return { valid: v.valid, errors: v.valid ? [] : [v.reason] }; }, action });
      document.querySelector('#board')!.scrollIntoView({ block: 'start' });
      const locked = [...document.querySelectorAll('#board svg g.b2b[data-key]')].map((g) => g.getAttribute('data-key') ?? '');
      return { u, locked, models: session.state.units[u].models.map((m: any, i: number) => ({ k: String(i), x: m.position?.x ?? 0, y: m.position?.y ?? 0, alive: m.alive !== false })).filter((m: any) => m.alive && !locked.includes(m.k)) };
    });
  const screen = (x: number, y: number): Promise<{ x: number; y: number }> =>
    page.evaluate((q: { x: number; y: number }) => { const svg = document.querySelector('#board svg') as SVGSVGElement; const p = new DOMPoint(q.x, q.y).matrixTransform(((svg.querySelector('g.w40k-rot') as SVGGraphicsElement | null) ?? svg).getScreenCTM()!); return { x: p.x, y: p.y }; }, { x, y });
  const fingerDrag = async (from: { x: number; y: number }, by: { x: number; y: number }, holdMs: number): Promise<string> => {
    const a = await screen(from.x, from.y);
    const b = await screen(from.x + by.x, from.y + by.y);
    await touch('touchStart', [a]);
    await sleep(holdMs);
    const held = await page.evaluate(() => (document.querySelector('#board') as HTMLElement).dataset.held ?? '');
    for (let i = 1; i <= 6; i++) {
      await touch('touchMove', [{ x: a.x + ((b.x - a.x) * i) / 6, y: a.y + ((b.y - a.y) * i) / 6 }]);
      await sleep(20);
    }
    await touch('touchEnd', []);
    await sleep(100);
    return held;
  };
  const moved = (d: { [k: string]: { x: number; y: number } } | null, ms: Array<{ k: string; x: number; y: number }>): string[] =>
    ms.filter((m) => d && d[m.k] && Math.hypot(d[m.k].x - m.x, d[m.k].y - m.y) > 2).map((m) => m.k);
  const b0 = await begin();
  check(b0.models.length >= 2, `long-press: the pile-in unit ${b0.u} has ${b0.models.length} free models (locked in base contact: ${JSON.stringify(b0.locked)})`);
  // a pile-in move drags the ONE model pressed (FightController._start_model_drag_pile_in): a quick drag of the second
  // free model drafts it alone; a long-press (the touch twin of the Shift modifier, web-only: .llm/web-deviations.md)
  // then a drag moves the whole unit
  const m1 = b0.models[1];
  const quick = await fingerDrag(m1, { x: 30, y: 0 }, 0);
  const d1 = await page.evaluate(() => (window as any).__board.ui.draft());
  const mv1 = moved(d1, b0.models);
  check(quick === '' && JSON.stringify(mv1) === JSON.stringify([m1.k]), `pile-in: a drag (no hold) of model ${m1.k} moves it alone, as Godot's per-model drag (moved ${JSON.stringify(mv1)})`);
  await page.screenshot({ path: join(out, `board-55-longpress-one${SFX}.png`), fullPage: true });
  const b1 = await begin();
  const held = await fingerDrag(b1.models[0], { x: 30, y: 0 }, 700);
  const d2 = await page.evaluate(() => (window as any).__board.ui.draft());
  const mv2 = moved(d2, b1.models);
  check(held !== '' && mv2.length === b1.models.length && b1.locked.every((k) => !(d2 && d2[k])), `pile-in: a long-press then a drag moves the whole unit (held ${held}; ${mv2.length}/${b1.models.length} free models drafted; locked ${JSON.stringify(b1.locked)} stay)`);
  await page.screenshot({ path: join(out, `board-55-longpress-unit${SFX}.png`), fullPage: true });
  // Movement (Godot MovementController._start_model_drag: the ONE model pressed): a quick finger drag stages that model
  // alone; a long-press then a drag (the touch twin of Shift-drag, web-only) stages the whole unit
  await page.goto(`${url}?live=movement`);
  await page.waitForSelector('body[data-ready="1"]', { timeout: 60000 });
  const MU = 'U_CUSTODIAN_GUARD_C';
  const mv = await page.evaluate((u: string) => {
    const { session, F } = (window as any).__board;
    const st = session.state;
    document.querySelector('#board')!.scrollIntoView({ block: 'start' });
    const ms = st.units[u].models.filter((m: any) => m.alive !== false).map((m: any) => ({ k: String(m.id), x: m.position.x, y: m.position.y }));
    for (const r of [40, 60, 80]) for (let a = 0; a < 16; a++) {
      const dx = Math.round(r * Math.cos((a * Math.PI) / 8)), dy = Math.round(r * Math.sin((a * Math.PI) / 8));
      if (session.trial(F.unitMoveActions(st, u, dx, dy, 'BEGIN_NORMAL_MOVE')).valid) return { ms, d: { x: dx, y: dy } };
    }
    return { ms, d: null };
  }, MU);
  check(mv.d !== null && mv.ms.length >= 2, `movement long-press: ${MU} (${mv.ms.length} models) has a legal whole-unit step (${JSON.stringify(mv.d)})`);
  if (mv.d) {
    const staged = (): Promise<string[]> => page.evaluate((u: string) => ((window as any).__board.session.state.phase_state?.movement?.active_moves?.[u]?.staged_moves ?? []).map((x: any) => String(x.model_id)).sort(), MU);
    const q = await fingerDrag(mv.ms[0], mv.d, 0);
    const s1 = await staged();
    check(q === '' && JSON.stringify(s1) === JSON.stringify([mv.ms[0].k]), `movement: a finger drag (no hold) stages model ${mv.ms[0].k} alone (staged ${JSON.stringify(s1)})`);
    await page.screenshot({ path: join(out, `board-move-finger-one${SFX}.png`), fullPage: true });
    await page.locator('#reset-unit').click();
    await page.evaluate(() => document.querySelector('#board')!.scrollIntoView({ block: 'start' }));
    const h = await fingerDrag(mv.ms[0], mv.d, 700);
    const s2 = await staged();
    check(h !== '' && s2.length === mv.ms.length && (await page.evaluate(() => (window as any).__board.ui.group.size)) === 0, `movement: a long-press then a drag stages the whole unit (held ${h}; ${s2.length}/${mv.ms.length} staged, nothing left picked)`);
    await page.screenshot({ path: join(out, `board-move-longpress-unit${SFX}.png`), fullPage: true });
  }
  await ctx.close();
}

async function melee(device: object, SFX: string, PHONE: boolean): Promise<void> {
  const ctx = await browser.newContext({ ...device });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => failures.push(`page error: ${String(e)}`));
  page.on('console', (m) => {
    if (m.type?.() === 'error') failures.push(`console error: ${m.text()}`);
  });
  const has = async (sel: string): Promise<boolean> => (await page.locator(sel).count()) > 0;
  const click = async (sel: string): Promise<void> => page.locator(sel).first().click();
  const screenOf = (unit: string): Promise<{ x: number; y: number }> =>
    page.evaluate((u: string) => {
      document.querySelector('#board')!.scrollIntoView({ block: 'start' });
      const svg = document.querySelector('#board svg') as SVGSVGElement;
      const m = (window as any).__board.session.state.units[u].models.find((q: any) => q.alive !== false);
      const p = new DOMPoint(m.position.x, m.position.y).matrixTransform(((svg.querySelector('g.w40k-rot') as SVGGraphicsElement | null) ?? svg).getScreenCTM()!);
      return { x: p.x, y: p.y };
    }, unit);
  const clickUnit = async (unit: string): Promise<void> => {
    const p = await screenOf(unit);
    if (PHONE) await page.touchscreen.tap(p.x, p.y);
    else {
      await page.mouse.move(p.x, p.y);
      await page.mouse.down();
      await page.mouse.up();
    }
  };
  const last = (): Promise<any> => page.evaluate(() => { const h = (window as any).__board.session.history; return h.length ? h[h.length - 1].action : null; });
  const rows = (): Promise<string[]> => page.locator('#AttackAssignmentDialog .aad-order-label').allTextContents();
  const FU = 'U_BEAST_SNAGGA_BOYZ_A';
  const pick = async (): Promise<void> => {
    await clickUnit(FU);
    await click(`#panel button[data-action-type="SELECT_FIGHTER"][data-unit="${FU}"]`);
    // the fight-selection windows / Epic Challenge on the way: declined from the panel
    for (let i = 0; i < 4 && !(await has('#AttackAssignmentDialog')); i++) {
      const d = page.locator('#panel button[data-ui="decline-window"], #panel button[data-action-type="DECLINE_EPIC_CHALLENGE"], #panel button[data-action-type="DECLINE_COUNTER_OFFENSIVE"]').first();
      if ((await d.count()) === 0) break;
      await d.click();
    }
  };
  await page.goto(`${url}?save=ork11e_o34_hunt&phase=10&seed=1`);
  await page.waitForSelector('body[data-ready="1"]', { timeout: 60000 });
  for (let i = 0; i < 4 && (await has('#panel button[data-action-type="END_PILE_IN"]')); i++) await click('#panel button[data-action-type="END_PILE_IN"]');
  await pick();
  check(await has('#AttackAssignmentDialog'), 'melee: picking the fighter opens the attack assignment dialog');
  const title = (await page.locator('#AttackAssignmentDialog #aad-title').textContent()) ?? '';
  const groups = await page.locator('#AttackAssignmentDialog .aad-group').count();
  const targets = await page.locator('#AttackAssignmentDialog #TargetList button[data-ui="aad-target"]').count();
  check(title.startsWith('Assign Attacks: ') && groups === 2 && targets === 2, `melee: "${title}", ${groups} sections, ${targets} targets`);
  check(/models in engagement range/i.test((await page.locator('#AttackAssignmentDialog #EligibleCountLabel').textContent()) ?? ''), 'melee: EligibleCountLabel');
  const open = await rows();
  check(open.length >= 1 && open.every((r) => /^\d+\. .+ → .+ \(\d+ models?\)  E\[D\]≈\d+\.\d/.test(r)), `melee: opens on the Best Weapons plan (${open.join(' | ')})`);
  await page.screenshot({ path: join(out, `board-melee-dialog-open${SFX}.png`), fullPage: true });
  // TargetList: the second target, then All to Target
  const t2 = (await page.locator('#AttackAssignmentDialog #TargetList button[data-ui="aad-target"]').nth(1).textContent())?.replace(' (in engagement range)', '') ?? '';
  await page.locator('#AttackAssignmentDialog #TargetList button[data-ui="aad-target"]').nth(1).click();
  check((await page.locator('#AttackAssignmentDialog #TargetList button.on').textContent())?.startsWith(t2) === true, `melee: TargetList selects ${t2}`);
  await click('#AttackAssignmentDialog #AllToTargetButton');
  const allRows = await rows();
  const toast = (await has('#aad-toast')) ? ((await page.locator('#aad-toast').textContent()) ?? '') : '';
  check(allRows.length > 0 && allRows.every((r) => r.includes(`→ ${t2} (`) || toast.includes('not in Engagement Range')), `melee: All to Target → ${t2} (${allRows.join(' | ')}${toast ? ` · ${toast}` : ''})`);
  await page.screenshot({ path: join(out, `board-melee-dialog-all-to-target${SFX}.png`), fullPage: true });
  // Split… a section that carries two weapons, then move a model with +
  const splitBtn = page.locator('#AttackAssignmentDialog button[data-ui="aad-split"]');
  if ((await splitBtn.count()) > 0) {
    const gi = await splitBtn.first().getAttribute('data-group');
    await splitBtn.first().click();
    check((await page.locator(`#AttackAssignmentDialog #Group${gi}[data-split="true"]`).count()) === 1 && (await page.locator(`#Group${gi}-SplitBox .aad-split-row`).count()) >= 2, 'melee: Split… shows one row per weapon');
    const counts0 = await page.locator(`#Group${gi}-SplitBox .aad-count`).allTextContents();
    await page.locator(`#Group${gi}-SplitBox button[data-ui="aad-count"][data-delta="1"]:not([disabled])`).last().click();
    const counts1 = await page.locator(`#Group${gi}-SplitBox .aad-count`).allTextContents();
    const sum = (a: string[]): number => a.reduce((n, x) => n + Number(x), 0);
    check(counts1.join(',') !== counts0.join(',') && sum(counts1) === sum(counts0), `melee: + moves a model between the rows (${counts0.join('/')} → ${counts1.join('/')}, the section size kept)`);
    await page.screenshot({ path: join(out, `board-melee-dialog-split${SFX}.png`), fullPage: true });
  } else check(false, 'melee: a section with Split…');
  // ▼ on the first row: the resolution order changes
  const before = await rows();
  if (before.length >= 2) {
    await click('#AttackAssignmentDialog #OrderRow0-MoveDown');
    const after = await rows();
    const core = (r: string): string => r.replace(/^\d+\. /, '').replace(/  E\[D\].*$/, '');
    check(core(after[0]) === core(before[1]) && core(after[1]) === core(before[0]), `melee: ▼ swaps the first two in the resolution order (${core(before[0])} | ${core(before[1])} → ${core(after[0])} | ${core(after[1])})`);
  }
  // the damage breakdown
  await click('#AttackAssignmentDialog #BreakdownToggleButton');
  check(await has('#AttackAssignmentDialog #BreakdownDisplay table.aad-bd'), 'melee: the damage breakdown table unfolds');
  await page.screenshot({ path: join(out, `board-melee-dialog-breakdown${SFX}.png`), fullPage: true });
  // ◀ Back: CANCEL_FIGHTER_SELECTION, the dialog goes; pick again
  await click('#AttackAssignmentDialog #BackToSelectionButton');
  const back = await last();
  check(back?.type === 'CANCEL_FIGHTER_SELECTION' && back?.unit_id === FU && !(await has('#AttackAssignmentDialog')), `melee: ◀ Back sends CANCEL_FIGHTER_SELECTION (${JSON.stringify(back)})`);
  await pick();
  check(await has('#AttackAssignmentDialog'), 'melee: the unit can be picked again: the dialog reopens');
  // the scenarios' click path: All to Target, then Fight!
  await click('#AttackAssignmentDialog #AllToTargetButton');
  await click('#AttackAssignmentDialog #ConfirmButton');
  const fight = await last();
  const subs = (fight?.sub_actions ?? []).map((a: any) => a.type);
  check(fight?.type === 'BATCH_FIGHT_ACTIONS' && subs[0] === 'ASSIGN_ATTACKS' && subs.slice(-2).join(',') === 'CONFIRM_AND_RESOLVE_ATTACKS,ROLL_DICE' && fight.sub_actions.filter((a: any) => a.type === 'ASSIGN_ATTACKS').every((a: any) => a.unit_id && a.target_id && a.weapon_id && Array.isArray(a.attacking_models)), `melee: Fight! sends one BATCH_FIGHT_ACTIONS (${subs.join(' > ')})`);
  check(!(await has('#AttackAssignmentDialog')), 'melee: the dialog closes on Fight!');
  // the attack resolves (staged for a human attacker: continue from the panel)
  for (let i = 0; i < 8; i++) {
    const b = page.locator('#panel button[data-ui="decline-window"], #panel button[data-action-type="CONTINUE_TO_WOUNDS"], #panel button[data-action-type="CONTINUE_TO_SAVES"], #panel button[data-action-type="ALLOCATE_SAVES"]').first();
    if ((await b.count()) === 0) break;
    await b.click();
  }
  if (!(await has('#dice tr[data-context*="hit"]'))) process.stdout.write(`DEBUG melee after fight: ${JSON.stringify(await page.evaluate(() => ({ btns: [...document.querySelectorAll('#panel button[data-action-type]')].map((b) => b.getAttribute('data-action-type')), dice: [...document.querySelectorAll('#dice tr')].map((r) => r.getAttribute('data-context')), staged: (window as any).__board.session.state.phase_state?.fight?.staged_fight_state, hist: (window as any).__board.session.history.slice(-3).map((h: any) => h.action.type), last: (window as any).__board.ui.lastResult && Object.keys((window as any).__board.ui.lastResult) })))}\n`);
  check(await has('#dice tr[data-context*="hit"]'), 'melee: the hit dice of the fight are shown');
  await page.screenshot({ path: join(out, `board-melee-dialog-fought${SFX}.png`), fullPage: true });

  // ---- networked: the DEFENDER's counter-attack through the dialog (seat 2 of a real @w40k/net Room, P1's turn) ----
  // P1 (driven on the room) fights with the Beast Snagga Boyz; P2's board answers the Counter-Offensive prompt and
  // assigns the Allarus Custodians' attacks in the dialog: one BATCH_FIGHT_ACTIONS from seat 2 while P1 is active
  // (the room's FIGHTER_OWNED_ACTIONS / TURN_EXEMPT_ACTIONS, Y1 f2f4c9b11).
  await page.goto(`${url}?save=ork11e_o34_hunt&phase=10&seed=1&seat=2`);
  await page.waitForSelector('body[data-ready="1"]', { timeout: 60000 });
  const drive = await page.evaluate(() => {
    const R = (window as any).__room;
    const F = (window as any).__board.F;
    const st = (): any => R.room.state;
    const log: string[] = [];
    for (let i = 0; i < 60; i++) {
      const ds = R.decisions();
      if (ds.some((d: any) => d.kind === 'counter_offensive' && d.player === 2)) return { ok: true, log };
      const w = F.pendingWindow(st());
      const av = R.offered() as any[];
      const fu = String(st().phase_state?.fight?.active_fighter_id ?? '');
      const owner = (u: string): number => Number(st().units?.[u]?.owner ?? 0);
      let a: any = w ? F.declineWindowAction(w) : null;
      a = a ?? av.find((x) => ['CONTINUE_TO_WOUNDS', 'CONTINUE_TO_SAVES', 'APPLY_MELEE_SAVES'].includes(x.type)) ?? av.find((x) => x.type === 'END_PILE_IN' || x.type === 'PILE_IN') ?? av.find((x) => x.type === 'SELECT_FIGHTER' && owner(String(x.unit_id)) === 1);
      if (!a && fu !== '') a = R.meleeBatch(owner(fu));
      if (!a) return { ok: false, log, why: `nothing to play (${av.map((x) => x.type).join(',')})` };
      const dec = ds.find((d: any) => d.responses.includes(a.type));
      const seat = Number(dec?.player ?? (w ? a.player : 0) ?? 0) || (fu !== '' && /CONTINUE|BATCH/.test(a.type) ? owner(fu) : 0) || owner(String(a.unit_id ?? '')) || Number(st().meta.active_player);
      const r = R.submit(seat, a);
      log.push(`P${seat} ${a.type}${a.unit_id ? ` ${a.unit_id}` : ''}: ${r.ok ? `#${r.seq}` : r.reason}`);
      if (!r.ok) return { ok: false, log, why: r.reason };
    }
    return { ok: false, log, why: 'no Counter-Offensive offer' };
  });
  check(drive.ok, `net CO: P1's Boyz fought through the room, P2 is offered the Counter-Offensive (${drive.log.slice(-4).join(' | ')}${drive.why ? ` · ${drive.why}` : ''})`);
  if (drive.ok) {
    const netSeq = (): Promise<number> => page.evaluate(() => (window as any).__room.seq());
    const settleNet = async (n: number): Promise<void> => {
      await page.waitForFunction((k: number) => (window as any).__room.seq() >= k && !(window as any).__board.session.pending, n, { timeout: 10000 });
    };
    const co = page.locator('#panel button[data-action-type="USE_COUNTER_OFFENSIVE"]');
    check((await co.count()) >= 1, 'net CO: seat 2\'s board shows the Counter-Offensive prompt (USE)');
    await page.screenshot({ path: join(out, `board-melee-net-co-prompt${SFX}.png`), fullPage: true });
    let n = await netSeq();
    await co.first().click();
    await settleNet(n + 1);
    // the stratagem window(s) on the way to the dialog: declined from seat 2's panel
    for (let i = 0; i < 4 && !(await has('#AttackAssignmentDialog')); i++) {
      const d = page.locator('#panel button[data-ui="decline-window"]').first();
      if ((await d.count()) === 0) break;
      n = await netSeq();
      await d.click();
      await settleNet(n + 1);
    }
    const fighterNet = await page.evaluate(() => String((window as any).__room.room.state.phase_state?.fight?.active_fighter_id ?? ''));
    const activeNet = await page.evaluate(() => Number((window as any).__room.room.state.meta.active_player));
    check(fighterNet !== '' && activeNet === 1 && (await has('#AttackAssignmentDialog')), `net CO: seat 2's board opens the attack dialog for its counter-attacking ${fighterNet} on P${activeNet}'s turn`);
    if (await has('#AttackAssignmentDialog')) {
      await page.screenshot({ path: join(out, `board-melee-net-co-dialog${SFX}.png`), fullPage: true });
      n = await netSeq();
      await click('#AttackAssignmentDialog #AllToTargetButton');
      await click('#AttackAssignmentDialog #ConfirmButton');
      await settleNet(n + 1);
      const res = await page.evaluate(() => {
        const R = (window as any).__room;
        const r = R.room.lastResult();
        return { type: r?.action?.type, by: r?.by, subs: (r?.action?.sub_actions ?? []).map((x: any) => `${x.type}${x.unit_id ? `:${x.unit_id}` : ''}`), active: R.room.state.meta.active_player, rejected: (window as any).__board.session.lastRejection };
      });
      check(res.type === 'BATCH_FIGHT_ACTIONS' && res.by === 2 && res.active === 1 && res.rejected === null && res.subs[0] === `ASSIGN_ATTACKS:${fighterNet}` && res.subs.slice(-2).join(',') === 'CONFIRM_AND_RESOLVE_ATTACKS,ROLL_DICE', `net CO: the room applied seat 2's BATCH_FIGHT_ACTIONS on P1's turn (${JSON.stringify(res)})`);
      check(!(await has('#AttackAssignmentDialog')), 'net CO: the dialog closes on Fight!');
      // the counter-attack resolves from seat 2's board (staged: its hits, then Continue to wounds from its panel).
      // (a networked board gets no dispatch results, so no dice table: the room's staged fight is the evidence)
      const staged = (): Promise<any> => page.evaluate(() => { const f = (window as any).__room.room.state.phase_state?.fight; const sf = f?.staged_fight_state ?? {}; return { stage: String(sf.stage ?? ''), attacker: String((sf.assignments ?? [])[Number(sf.current_index ?? 0)]?.attacker ?? ''), fighter: String(f?.active_fighter_id ?? '') }; });
      const s0 = await staged();
      check(s0.stage === 'hits_pending' && s0.attacker === fighterNet, `net CO: the room holds the counter-attack's hits for seat 2 (${JSON.stringify(s0)})`);
      const cw = page.locator('#panel button[data-action-type="CONTINUE_TO_WOUNDS"]');
      check((await cw.count()) === 1, 'net CO: seat 2\'s board offers Continue to wounds');
      if ((await cw.count()) === 1) {
        n = await netSeq();
        await cw.click();
        await settleNet(n + 1);
        const s1 = await staged();
        const by = await page.evaluate(() => (window as any).__room.room.lastResult()?.by);
        check(s1.stage === 'wounds_pending' && s1.attacker === fighterNet && by === 2 && (await has('#panel button[data-action-type="CONTINUE_TO_SAVES"]')), `net CO: seat 2's CONTINUE_TO_WOUNDS applied by the room, saves next (${JSON.stringify(s1)}, by P${by})`);
      }
      await page.screenshot({ path: join(out, `board-melee-net-co-fought${SFX}.png`), fullPage: true });
    }
  }
  await ctx.close();
}

/**
 * The staged shooting resolution (U2; Godot ShootingResolutionDock): a LOCAL game (human seats, not networked)
 * resolves a one-weapon shot in sequential_staged mode and pauses after the hits and after the wounds. Real
 * clicks only, from the shooter's selection: the dock's Command Re-roll chip, "Roll to Wound ▶", "Continue to
 * Saving Throws ▶", then the saves, to the end of the shot (no stall); the engine's mid-shot actions
 * (RESOLVE_SHOOTING, CONTINUE_SEQUENCE, ...) are not offered while the dock is up. Then the same pause in
 * @w40k/ui-kit's HUD (&kit, the game app's composition): the prompt's re-roll die and "Roll to wound".
 */
async function staged(device: object, SFX: string, PHONE: boolean): Promise<void> {
  const ctx = await browser.newContext({ ...device });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => failures.push(`page error: ${String(e)}`));
  page.on('console', (m) => {
    if (m.type?.() === 'error') failures.push(`console error: ${m.text()}`);
  });
  const has = async (sel: string): Promise<boolean> => (await page.locator(sel).count()) > 0;
  const screenOf = (unit: string): Promise<{ x: number; y: number }> =>
    page.evaluate((u: string) => {
      document.querySelector('#board')!.scrollIntoView({ block: 'start' });
      const svg = document.querySelector('#board svg') as SVGSVGElement;
      const m = (window as any).__board.session.state.units[u].models.find((q: any) => q.alive !== false);
      const p = new DOMPoint(m.position.x, m.position.y).matrixTransform(((svg.querySelector('g.w40k-rot') as SVGGraphicsElement | null) ?? svg).getScreenCTM()!);
      return { x: p.x, y: p.y };
    }, unit);
  const clickUnit = async (unit: string): Promise<void> => {
    const p = await screenOf(unit);
    if (PHONE) await page.touchscreen.tap(p.x, p.y);
    else {
      await page.mouse.move(p.x, p.y);
      await page.mouse.down();
      await page.mouse.up();
    }
  };
  const press = async (type: string, unit = ''): Promise<void> => {
    await page.locator(unit ? `#panel button[data-action-type="${type}"][data-unit="${unit}"]` : `#panel button[data-action-type="${type}"]`).first().click();
  };
  const st = (): Promise<any> => page.evaluate(() => {
    const s = (window as any).__board.session;
    const L = s.state.phase_state?.shooting ?? {};
    const h = s.history;
    return { stage: L.resolution_state?.stage ?? '', mode: L.resolution_state?.mode ?? '', cp: s.state.players, last: h.length ? h[h.length - 1].action : null, types: h.map((x: any) => x.action.type), pending: (L.pending_save_data ?? []).length, networked: s.ctx.seats?.networked === true };
  });
  // the first shooter whose confirmed targets use ONE weapon type (no order to pick: the rolls start at once)
  const oneWeaponShooter = (): Promise<{ u: string; tgt: string; owner: number } | null> => page.evaluate(() => {
    const { session, F } = (window as any).__board;
    const units = Object.keys(session.state.units).filter((u) => session.validate({ type: 'SELECT_SHOOTER', actor_unit_id: u }).valid);
    for (const u of units) {
      const t1 = session.trialState([{ type: 'SELECT_SHOOTER', actor_unit_id: u }]);
      const tgt = F.shootingTargets(t1.ctx, t1.state, u)[0];
      if (!tgt) continue;
      const assign = F.shootingAssignActions(t1.ctx, t1.state, u, tgt);
      if (!assign.length) continue;
      const t2 = session.trialState([{ type: 'SELECT_SHOOTER', actor_unit_id: u }, ...assign, { type: 'CONFIRM_TARGETS', actor_unit_id: u }]);
      const rs = t2.state.phase_state?.shooting?.resolution_state ?? {};
      if (t2.verdict.valid && rs.phase === 'awaiting_weapon_order' && new Set(rs.assignments.map((a: any) => a.weapon_id)).size === 1) return { u, tgt, owner: Number(session.state.units[u].owner) };
    }
    return null;
  });
  const hasShot = (u: string): Promise<boolean> => page.evaluate((x: string) => (window as any).__board.session.state.units[x].flags?.has_shot === true, u);

  // ---- the board's own dock (plain demo: the board owns the prompts) ----
  await page.goto(`${url}?live=shooting-entry`);
  await page.waitForSelector('body[data-ready="1"]', { timeout: 60000 });
  const one = await oneWeaponShooter();
  check(one !== null, `staged: a one-weapon shooter (${JSON.stringify(one)})`);
  if (one) {
    await clickUnit(one.u);
    if (await has(`#panel button[data-action-type="SELECT_SHOOTER"][data-unit="${one.u}"]`)) await press('SELECT_SHOOTER', one.u);
    await clickUnit(one.tgt);
    check(await has('#assignments li'), 'staged: weapons assigned (target clicked on the board)');
    await press('CONFIRM_TARGETS');
    await page.waitForSelector('#shoot-stage[data-stage="hits"]', { timeout: 10000 });
    const s0 = await st();
    check(!s0.networked && s0.mode === 'sequential_staged' && s0.stage === 'hits_pending' && s0.last?.type === 'RESOLVE_WEAPON_SEQUENCE' && s0.last?.payload?.fast_roll === false, `staged: a local game pauses after the hits (${s0.mode}, ${s0.stage}, last ${s0.last?.type})`);
    const status0 = (await page.locator('#shoot-stage-status').textContent()) ?? '';
    check(/^Guardian spear – Ranged — hit roll \d\+.*: \d+ hit\(s\)\.$/.test(status0), `staged: Godot's status line ("${status0}")`);
    check(((await page.locator('#shoot-stage-continue').textContent()) ?? '') === 'Roll to Wound ▶' && ((await page.locator('#shoot-stage-fast').textContent()) ?? '') === 'Fast Roll ⏩', 'staged: "Roll to Wound ▶" and "Fast Roll ⏩"');
    const nDice = await page.locator('#shoot-stage-reroll button[data-action-type="USE_SHOOTING_REROLL"]').count();
    const nRolls = await page.evaluate(() => ((window as any).__board.session.state.phase_state.shooting.resolution_state.staged_hit_context.hit_rolls ?? []).length);
    check(nDice === nRolls && nDice > 0 && ((await page.locator('#shoot-stage-reroll-label').textContent()) ?? '') === 'Command Re-roll (1 CP) — click a hit die to re-roll it:', `staged: one Command Re-roll chip per hit die (${nDice} of ${nRolls})`);
    const hidden = await page.evaluate(() => ['RESOLVE_SHOOTING', 'CONTINUE_SEQUENCE', 'SELECT_SHOOTER', 'COMPLETE_SHOOTING_FOR_UNIT', 'SKIP_UNIT'].filter((t) => document.querySelector(`#panel button[data-action-type="${t}"]`)));
    check(hidden.length === 0, `staged: the mid-shot actions are not offered while the dock is up (${hidden.join(', ') || 'none shown'})`);
    await page.screenshot({ path: join(out, `board-p5-shoot-stage-hits${SFX}.png`), fullPage: true });
    // the Command Re-roll chip (real click): 1 CP, the die re-rolled, no second re-roll at this pause
    const cp0 = Number(s0.cp[String(one.owner)].cp);
    await page.locator('#shoot-stage-reroll button[data-die="0"]').click();
    await page.waitForFunction(() => (window as any).__board.session.history.at(-1)?.action.type === 'USE_SHOOTING_REROLL', undefined, { timeout: 10000 });
    const s1 = await st();
    check(Number(s1.cp[String(one.owner)].cp) === cp0 - 1 && s1.last?.payload?.stage === 'hits' && s1.last?.payload?.die_index === 0, `staged: chip 1 → USE_SHOOTING_REROLL {hits, 0}, CP ${cp0} → ${s1.cp[String(one.owner)].cp}`);
    check(s1.stage === 'hits_pending' && (await page.locator('#shoot-stage').getAttribute('data-reroll')) === 'false', 'staged: still at the hits pause, no more re-roll chips (once per phase)');
    await page.screenshot({ path: join(out, `board-p5-shoot-stage-rerolled${SFX}.png`), fullPage: true });
    // Roll to Wound ▶ (real click)
    await page.locator('#shoot-stage-continue').click();
    await page.waitForFunction(() => (window as any).__board.session.history.at(-1)?.action.type === 'CONTINUE_TO_WOUNDS', undefined, { timeout: 10000 });
    if (await has('#shoot-stage[data-stage="wounds"]')) {
      const ws = (await page.locator('#shoot-stage-status').textContent()) ?? '';
      check(/^Wound roll \d\+.* — \d+ wound\(s\) caused; .+ will make saves\./.test(ws) && ((await page.locator('#shoot-stage-continue').textContent()) ?? '') === 'Continue to Saving Throws ▶', `staged: the wounds pause ("${ws}")`);
      await page.screenshot({ path: join(out, `board-p5-shoot-stage-wounds${SFX}.png`), fullPage: true });
      await page.locator('#shoot-stage-continue').click();
      await page.waitForFunction(() => (window as any).__board.session.history.at(-1)?.action.type === 'CONTINUE_TO_SAVES', undefined, { timeout: 10000 });
    } else check(true, 'staged: no wounds caused — the shot went past the wounds pause');
    // the defender's saves and the end of the shot, from the panel (real clicks)
    let checkedComplete = false;
    for (let i = 0; i < 8 && !(await hasShot(one.u)); i++) {
      if (await has('#shoot-stage-continue:not([disabled])')) await page.locator('#shoot-stage-continue').click();
      else if (await has('#panel button[data-action-type="ALLOCATE_SAVES"]')) await press('ALLOCATE_SAVES');
      else if (await has('#panel button[data-action-type="COMPLETE_SHOOTING_FOR_UNIT"]')) {
        // GODOT DEFECT Y4-16: the engine still offers RESOLVE_SHOOTING at this step (as Godot); Godot's UI never sends it
        check(!(await has('#panel button[data-action-type="RESOLVE_SHOOTING"]')), 'staged: no RESOLVE_SHOOTING at the complete step (Y4-16: it would re-resolve and let the unit shoot twice)');
        checkedComplete = true;
        await press('COMPLETE_SHOOTING_FOR_UNIT');
      }
      else if (await has('#panel button[data-action-type="CONTINUE_SEQUENCE"]')) await press('CONTINUE_SEQUENCE');
      else break;
      await new Promise((r) => setTimeout(r, 100));
    }
    const s2 = await st();
    check(checkedComplete, 'staged: the complete step was reached and checked');
    check((await hasShot(one.u)) && s2.stage === '' && !(await has('#shoot-stage')), `staged: the shot resolved to the end, no stall (${s2.types.slice(-6).join(' → ')})`);
    check(!s2.types.includes('RESOLVE_SHOOTING'), 'staged: no RESOLVE_SHOOTING was ever sent');
    await page.screenshot({ path: join(out, `board-p5-shoot-stage-done${SFX}.png`), fullPage: true });
  }

  // ---- the same pause in @w40k/ui-kit's HUD (&kit: the game app's mount; the prompt reads the state) ----
  await page.goto(`${url}?live=shooting-entry&kit`);
  await page.waitForSelector('body[data-ready="1"]', { timeout: 60000 });
  const k1 = await oneWeaponShooter();
  if (k1) {
    // setup, not under test: select, assign, confirm (the targeting flow has its own checks)
    await page.evaluate((o: any) => {
      const b = (window as any).__board;
      const { session, F } = b;
      if (session.state.phase_state.shooting.active_shooter_id !== o.u) b.ui.run({ type: 'SELECT_SHOOTER', actor_unit_id: o.u });
      for (const a of F.shootingAssignActions(session.ctx, session.state, o.u, o.tgt)) b.ui.run(a);
      b.ui.run({ type: 'CONFIRM_TARGETS', actor_unit_id: o.u });
    }, k1);
    await page.waitForSelector('.uk-hud .uk-hud-prompt button', { timeout: 10000 });
    const labels = await page.locator('.uk-hud .uk-hud-prompt button').allTextContents();
    const rr = labels.filter((l) => /^Re-roll die \d+ \(\d\)$/.test(l));
    check(labels.includes('Roll to wound') && labels.includes('Fast roll the rest') && rr.length > 0, `kit: the HUD prompt at the hits pause offers the Command Re-roll dice (${labels.join(' | ')})`);
    // the game app's composition: the board's Controls panel offers no RESOLVE_SHOOTING at the pause either (Y4-16, Z1's web game)
    check((await page.locator('button[data-action-type="RESOLVE_SHOOTING"]').count()) === 0 && (await page.locator('button[data-action-type="CONTINUE_SEQUENCE"]').count()) === 0, 'kit: no RESOLVE_SHOOTING / CONTINUE_SEQUENCE button at the staged pause (Y4-16)');
    await page.screenshot({ path: join(out, `board-p5-shoot-stage-kit-hits${SFX}.png`), fullPage: true });
    const kcp0 = Number((await st()).cp[String(k1.owner)].cp);
    await page.locator('.uk-hud .uk-hud-prompt button', { hasText: rr[0] }).first().click();
    await page.waitForFunction(() => (window as any).__board.session.history.at(-1)?.action.type === 'USE_SHOOTING_REROLL', undefined, { timeout: 10000 });
    const after = await page.locator('.uk-hud .uk-hud-prompt button').allTextContents();
    check(Number((await st()).cp[String(k1.owner)].cp) === kcp0 - 1 && !after.some((l) => l.startsWith('Re-roll die')) && after.includes('Roll to wound'), `kit: re-roll used (1 CP), the prompt keeps "Roll to wound" without dice (${after.join(' | ')})`);
    // the attacker's pauses from the HUD prompt; the defender's saves are Player 2's (the demo views as Player 1: the
    // prompt says "Waiting for Player 2…", the game app hands the device over) — answered from the board's Controls panel
    let waited = false;
    for (let i = 0; i < 12 && !(await hasShot(k1.u)); i++) {
      const btn = page.locator('.uk-hud .uk-hud-prompt button.uk-primary').first();
      if ((await btn.count()) > 0) await btn.click();
      else if (await has('.uk-hud .uk-hud-prompt .uk-waiting')) {
        waited = true;
        const b2 = page.locator('button[data-action-type="ALLOCATE_SAVES"], button[data-action-type="COMPLETE_SHOOTING_FOR_UNIT"]').first();
        if ((await b2.count()) === 0) break;
        // (a phone's Controls sheet is closed until its tab is tapped)
        if (await page.evaluate(() => (document.querySelector('.uk-hud .uk-hud-controls') as HTMLElement | null)?.offsetParent === null && document.querySelector('.uk-hud.uk-phone') !== null)) await page.locator('[data-uk-hud-tab="controls"]').first().click();
        await b2.click();
      } else if (await has('button[data-action-type="COMPLETE_SHOOTING_FOR_UNIT"]')) await page.locator('button[data-action-type="COMPLETE_SHOOTING_FOR_UNIT"]').first().click();
      else break;
      await new Promise((r) => setTimeout(r, 150));
    }
    const ks = await st();
    check(waited && ks.types.includes('CONTINUE_TO_WOUNDS') && ks.types.includes('ALLOCATE_SAVES'), `kit: hits / wounds pauses answered from the HUD prompt, the defender's saves waited for Player 2 (${ks.types.slice(-6).join(' → ')})`);
    check(await hasShot(k1.u), `kit: the shot resolved, no stall (${ks.types.slice(-6).join(' → ')})`);
    await page.screenshot({ path: join(out, `board-p5-shoot-stage-kit-done${SFX}.png`), fullPage: true });
  } else check(false, 'kit: a one-weapon shooter');
  await ctx.close();
}

/**
 * Phase 5, Custodes controls on the board (g03, a Custodes game): the FIGHT phase opens with the ka'tah
 * window (fight_phase_start, P1: DACATARAI / KAPTARIS for Custodian Guard Alpha). The unit is highlighted;
 * a tap on it narrows the prompt to its cards (two stances), a stance button answers; the stance is
 * recorded on the unit (engine flag) and the window closes. Then the same window again, answered by
 * declining.
 */
/**
 * UNLEASH THE LIONS (Custodes RULES.md:119) by real clicks in the ui-kit HUD over the Custodes test save in its Command
 * phase (P1 + Lions of the Emperor): the unit's "Unleash the Lions" button splits Allarus Custodians into one-model
 * units. Godot-faithful (GODOT DEFECT Z4-2): the leftover is renamed "Allarus Custodians (Lion 1)" by the legacy 10e
 * pass (the unit card's line shows it). &fixed=Z4-2: the codex split is the action's result, the unit keeps its name,
 * and every one-model unit has starting strength 1.
 */
/**
 * GODOT DEFECT Y4-20. cus11e_c7_enemy_shoot, the board as seat P1 (Orks, shooting): P1's Flash Gitz fire on the
 * Coronus and P2 is offered IN AURAMITE CLAD. Fixed: the engine accepts only P2's USE/DECLINE_REACTIVE_STRATAGEM
 * while that window is open, so P1's panel says it waits (#reactive-wait) and has no shooting controls; P2's decline
 * (through the in-page room) brings them back. Faithful (Godot): no notice, P1 keeps its controls.
 */
/**
 * The Tank Shock prompt (CRUSHING IMPACT, 15.06), Godot's TankShockDialog: one "Tank Shock (1 CP)" button per eligible
 * target and Decline. g72 step 242 (test/fixtures/g72_tank_shock_seq242.*, the recorded seed and counter): the board is
 * seat P1 of an in-page room; P1's recorded Battlewagon Gamma charge into the Allarus Custodians goes through the room,
 * P1's IMPENDING KRUNCH window is declined, then P1's board asks Tank Shock. The Allarus button is clicked for real and the
 * room accepts it (1 CP spent). Before the port the board offered a target-less "Yes" the room refused ("Missing
 * target_unit_id for Tank Shock"). Godot-faithful and fixed profiles (a missing port, not a switch).
 */
async function tankShock(device: object, SFX: string, PHONE: boolean): Promise<void> {
  const ctx = await browser.newContext({ ...device });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => failures.push(`page error: ${String(e)}`));
  const rec = JSON.parse(readFileSync(new URL('../test/fixtures/g72_tank_shock_seq242.actions.json', import.meta.url), 'utf8')) as { testModeSeed: number; rngCounter: number; actions: object[] };
  for (const fixed of [false, true]) {
    const tag = fixed ? 'fixed' : 'faithful';
    await page.goto(`${url}?save=g72_tank_shock_seq242&seed=${rec.testModeSeed}&rng=${rec.rngCounter}&auto=0&seat=1${fixed ? '&fixed=D-STRAT-2' : ''}`);
    await page.waitForSelector('body[data-ready="1"]', { timeout: 60000 });
    const setup = await page.evaluate((acts: any[]) => {
      const R = (window as any).__room;
      const F = (window as any).__board.F;
      const out: string[] = [];
      const decl = (): void => { for (let i = 0; i < 4; i++) { const w = F.pendingWindow(R.room.state); if (!w) break; const a = F.declineWindowAction(w); R.submit(Number(a.player ?? 1), a); out.push(`decline:${String(w.windowId)}`); } };
      for (const a of acts) { decl(); const r = R.submit(1, a); out.push(`${a.type}:${r?.success ?? r?.ok ?? JSON.stringify(r).slice(0, 80)}`); }
      decl();
      (window as any).__board.ui.render();
      return { log: out.join(' '), awaiting: R.room.state.phase_state?.charge?.awaiting_tank_shock === true, cp: Number(R.room.state.players['1'].cp) };
    }, rec.actions);
    await new Promise((r) => setTimeout(r, 300));
    check(setup.awaiting, `tank shock ${tag}: P1's Battlewagon charge opens Tank Shock (${setup.log})`);
    const sel = '.decision.room[data-kind="tank_shock"] button[data-ui="room-decide"]';
    const labels = await page.locator(sel).allTextContents();
    const ram = labels.find((t) => /^Tank Shock \(1 CP\): Allarus Custodians \(\d+ models?\)$/.test(t.trim()));
    check(ram !== undefined && labels.some((t) => t.trim() === 'Decline'), `tank shock ${tag}: P1's prompt lists "Tank Shock (1 CP)" per target and Decline (${labels.join(' | ')})`);
    await page.evaluate(() => document.querySelector('.decision.room[data-kind="tank_shock"]')?.scrollIntoView({ block: 'center' }));
    await page.screenshot({ path: join(out, `board-tank-shock-prompt-${tag}${SFX}.png`), fullPage: !PHONE });
    if (ram !== undefined) {
      await page.locator(sel, { hasText: ram.trim() }).first().click();
      await page.waitForFunction(() => (window as any).__room.room.state.phase_state?.charge?.awaiting_tank_shock !== true, null, { timeout: 10000 }).catch(() => {});
      const after = await page.evaluate(() => { const R = (window as any).__room; return { awaiting: R.room.state.phase_state?.charge?.awaiting_tank_shock === true, cp: Number(R.room.state.players['1'].cp), last: JSON.stringify(R.room.lastResult?.() ?? null).slice(0, 160), prompt: document.querySelectorAll('.decision.room[data-kind="tank_shock"]').length }; });
      check(!after.awaiting && after.cp === setup.cp - 1 && after.prompt === 0, `tank shock ${tag}: clicking it rams the Allarus Custodians — the room accepts, 1 CP spent (${setup.cp} -> ${after.cp}), the prompt closes (${after.last})`);
      await page.screenshot({ path: join(out, `board-tank-shock-used-${tag}${SFX}.png`), fullPage: !PHONE });
    }
  }
  await ctx.close();
}

async function reactiveWait(device: object, SFX: string, PHONE: boolean): Promise<void> {
  const ctx = await browser.newContext({ ...device });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => failures.push(`page error: ${String(e)}`));
  const LOCKED = ['SELECT_SHOOTER', 'RESOLVE_SHOOTING', 'RESOLVE_WEAPON_SEQUENCE', 'SKIP_UNIT', 'END_SHOOTING', 'ASSIGN_TARGET', 'CONFIRM_TARGETS'];
  const panel = (): Promise<{ wait: string; defender: string; types: string[]; awaiting: boolean }> => page.evaluate((locked: string[]) => {
    const w = document.querySelector('#reactive-wait');
    const types = [...document.querySelectorAll('#panel button[data-action-type]')].map((b) => b.getAttribute('data-action-type') ?? '').filter((t) => locked.includes(t));
    // the panel's own shooting controls (not engine-action buttons): shooter list, firing order, Shoot All, GRENADE
    for (const [sel, t] of [['#shooter-list button', 'shooter-list'], ['#weapon-order button', 'weapon-order'], ['#shoot-all button, button#shoot-all', 'shoot-all'], ['#grenade-button', 'grenade']] as const) if (document.querySelector(sel)) types.push(t);
    return { wait: w?.textContent ?? '', defender: w?.getAttribute('data-defender') ?? '', types, awaiting: (window as any).__room.room.state.phase_state?.shooting?.awaiting_reactive_stratagem === true };
  }, LOCKED);
  for (const fixed of [true, false]) {
    const tag = fixed ? 'fixed' : 'faithful';
    await page.goto(`${url}?save=cus11e_c7_enemy_shoot&phase=8&seed=1&auto=0&seat=1${fixed ? '&fixed=Y4-20' : ''}`);
    await page.waitForSelector('body[data-ready="1"]', { timeout: 60000 });
    const setup = await page.evaluate(() => {
      const R = (window as any).__room;
      const F = (window as any).__board.F;
      const out: string[] = [];
      // P1's own windows on the way (CLOSE-RANGE DAKKA after the selection): declined, as the AI tests do
      const decl = (): void => { for (let i = 0; i < 4; i++) { const w = F.pendingWindow(R.room.state); if (!w) break; const a = F.declineWindowAction(w); R.submit(Number(a.player ?? 1), a); out.push(`decline:${String(a.type)}`); } };
      decl();
      for (const a of [
        { type: 'SELECT_SHOOTER', actor_unit_id: 'U_FLASH_GITZ_A' },
        { type: 'ASSIGN_TARGET', actor_unit_id: 'U_FLASH_GITZ_A', payload: { weapon_id: 'snazzgun___dakka_ranged', target_unit_id: 'U_CORONUS_A' } },
        { type: 'CONFIRM_TARGETS', actor_unit_id: 'U_FLASH_GITZ_A' },
      ]) { const r = R.submit(1, a); out.push(`${a.type}:${r?.success ?? r?.ok ?? JSON.stringify(r).slice(0, 80)}`); decl(); }
      (window as any).__board.ui.render();
      return out.join(' ');
    });
    await new Promise((r) => setTimeout(r, 300));
    const before = await panel();
    if (process.env.RW_DBG) console.log('[dbg]', tag, setup, JSON.stringify(before), (await page.locator('#panel').textContent())?.slice(0, 500));
    check(before.awaiting, `reactive wait ${tag}: P1's shot opens P2's reactive window (${setup})`);
    if (fixed) {
      check(before.defender === '2' && /Waiting for Player 2's stratagem decision/.test(before.wait) && before.types.length === 0, `reactive wait fixed: P1's panel waits on P2, no shooting controls (${before.wait.trim()} | ${before.types.join(',')})`);
    } else {
      check(before.wait === '' && before.types.length > 0, `reactive wait faithful: no notice, P1 keeps its controls (${before.types.join(',')})`);
    }
    await page.evaluate(() => document.querySelector("#panel")?.scrollIntoView({ block: "start" }));
    await page.screenshot({ path: join(out, `board-y4-20-reactive-wait-${tag}${SFX}.png`), fullPage: !PHONE });
    const dec = await page.evaluate(() => { const r = (window as any).__room.submit(2, { type: 'DECLINE_REACTIVE_STRATAGEM' }); (window as any).__board.ui.render(); return r?.success ?? r?.ok ?? JSON.stringify(r).slice(0, 80); });
    await new Promise((r) => setTimeout(r, 300));
    const after = await panel();
    check(!after.awaiting && after.wait === '' && after.types.length > 0, `reactive wait ${tag}: P2 declines (${dec}) -> the notice goes, P1's controls are back (${after.types.join(',')})`);
    if (fixed) await page.screenshot({ path: join(out, `board-y4-20-reactive-wait-answered${SFX}.png`), fullPage: !PHONE });
  }
  await ctx.close();
}

async function unleash(device: object, SFX: string, PHONE: boolean): Promise<void> {
  const UID = 'U_ALLARUS_CUSTODIANS_A';
  for (const fixed of [false, true]) {
    const ctx = await browser.newContext({ ...device });
    const page = await ctx.newPage();
    page.on('pageerror', (e) => failures.push(`page error: ${String(e)}`));
    const tag = `${fixed ? 'fixed' : 'faithful'}${SFX}`;
    await page.goto(`${url}?save=cus11e_c5_active&phase=6&detachments=1:${encodeURIComponent('Lions of the Emperor')}&kit${fixed ? '&fixed=Z4-2' : ''}`);
    await page.waitForFunction(() => (window as any).__board?.ui, null, { timeout: 60000 });
    // the Command phase opens with the drawn-secondaries prompt (on the phone it covers the controls): keep both, no CP
    const cont = page.locator('.uk-hud .uk-hud-prompt button', { hasText: 'Continue' }).first();
    if ((await cont.count()) > 0) {
      await cont.click();
      await new Promise((r) => setTimeout(r, 400));
    }
    // select the unit (the board's tap path), then click its "Unleash the Lions" unit action in the HUD
    await page.evaluate((u) => (window as any).__board.ui.select(u), UID);
    await new Promise((r) => setTimeout(r, 400));
    // the HUD prompt offers it as its primary button when shown (phone); else the unit's action in the controls
    const inPrompt = page.locator('.uk-hud .uk-hud-prompt button', { hasText: 'Unleash the Lions' }).first();
    const use = (await inPrompt.count()) > 0 ? inPrompt : page.locator('#kit button', { hasText: 'Unleash the Lions' }).first();
    check((await use.count()) === 1, `${tag}: the Allarus unit offers "Unleash the Lions" (${PHONE ? 'phone' : 'desktop'})`);
    if ((await use.count()) === 0) {
      await ctx.close();
      continue;
    }
    await use.click();
    await new Promise((r) => setTimeout(r, 800));
    const st = await page.evaluate((u) => {
      const units = (window as any).__board.session.state.units;
      return Object.keys(units).filter((k) => k === u || units[k].flags?.cus11e_unleashed_from === u).map((k) => ({ id: k, alive: (units[k].models ?? []).filter((m: any) => m.alive !== false).length, ss: units[k].meta?.starting_strength ?? null, name: units[k].meta?.name }));
    }, UID);
    check(st.length === 3 && st.every((x: any) => x.alive === 1), `${tag}: split into 3 one-model units (${JSON.stringify(st.map((x: any) => x.id))})`);
    await page.evaluate((u) => (window as any).__board.ui.select(u), UID);
    await new Promise((r) => setTimeout(r, 400));
    const card = await page.evaluate(() => [...document.querySelectorAll('.uk-sub')].map((e) => (e as HTMLElement).innerText).find((t) => /Player 1/.test(t)) ?? '');
    if (fixed) {
      check(/^Allarus Custodians · Player 1/.test(card), `fixed: the unit card keeps the unit's name ("${card}")`);
      check(st.every((x: any) => x.ss === 1), `fixed: every one-model unit has starting strength 1 (${JSON.stringify(st.map((x: any) => x.ss))})`);
    } else {
      check(/^Allarus Custodians \(Lion 1\) · Player 1/.test(card), `faithful (Godot): the legacy pass renames it ("${card}")`);
    }
    await page.screenshot({ path: join(out, `board-unleash-${tag}.png`) });
    await ctx.close();
  }
}

async function custodes(device: object, SFX: string, PHONE: boolean): Promise<void> {
  const ctx = await browser.newContext({ ...device });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => failures.push(`page error: ${String(e)}`));
  page.on('console', (m) => {
    if (m.type?.() === 'error') failures.push(`console error: ${m.text()}`);
  });
  const has = async (sel: string): Promise<boolean> => (await page.locator(sel).count()) > 0;
  const G03 = 'g03_cvo_disruption_vs_purge_the_foe_2_4003';
  const CG = 'U_CUSTODIAN_GUARD_A';
  const open = async (): Promise<void> => {
    // live from the first CHARGE action (#388: the prologue re-enters CHARGE), recorded play to END_CHARGE (#408)
    // the exporter 2.0.0 recording these action numbers were written against (replay/ g03 was re-recorded with 2.1.0)
    await page.goto(`${url}?bundle=${G03}&legacy=1&live=388&upto=410`);
    await page.waitForSelector('body[data-ready="1"]', { timeout: 90000 });
    // Heroic Intervention is offered to the other player: decline it on the board's decision prompt
    await page.locator('#panel button[data-action-type="DECLINE_HEROIC_INTERVENTION"]').first().click();
    await page.waitForSelector('#window[data-window="fight_phase_start"]', { timeout: 10000 });
  };
  const screenOf = (unit: string): Promise<{ x: number; y: number }> =>
    page.evaluate((u: string) => {
      document.querySelector('#board')!.scrollIntoView({ block: 'start' });
      const svg = document.querySelector('#board svg') as SVGSVGElement;
      const m = (window as any).__board.session.state.units[u].models.find((q: any) => q.alive !== false);
      const p = new DOMPoint(m.position.x, m.position.y).matrixTransform(((svg.querySelector('g.w40k-rot') as SVGGraphicsElement | null) ?? svg).getScreenCTM()!);
      return { x: p.x, y: p.y };
    }, unit);
  const tap = async (unit: string): Promise<void> => {
    const p = await screenOf(unit);
    if (PHONE) await page.touchscreen.tap(p.x, p.y);
    else {
      await page.mouse.move(p.x, p.y);
      await page.mouse.down();
      await page.mouse.up();
    }
  };

  await open();
  check(((await page.locator('#where').textContent()) ?? '').includes('FIGHT'), `g03: FIGHT phase (${((await page.locator('#where').textContent()) ?? '').trim().slice(0, 40)})`);
  check((await page.locator('#window').getAttribute('data-player')) === '1', "ka'tah window for the Custodes player (P1)");
  const stances = await page.locator('#window button[data-ui="use-window"]').evaluateAll((bs: HTMLElement[]) => bs.map((b: HTMLElement) => `${(b as HTMLElement).dataset.stratagem}:${(b as HTMLElement).dataset.target}`));
  check(stances.includes(`cus11e_katah_dacatarai:${CG}`) && stances.includes(`cus11e_katah_kaptaris:${CG}`), `both stances offered for ${CG} (${stances.join(', ')})`);
  check((await page.locator(`#board svg g.unit.window-target[data-unit="${CG}"]`).count()) === 1, `${CG} highlighted as a window target on the board`);
  check(await has('#window .hint'), 'the prompt says a highlighted unit can be tapped');
  await page.screenshot({ path: join(out, `board-p5-custodes-katah-window${SFX}.png`), fullPage: true });

  // tap the unit on the board: two options -> the prompt narrows to its cards, the unit is selected
  await tap(CG);
  await page.waitForSelector(`#window[data-pick="${CG}"]`, { timeout: 10000 });
  check(true, `tap on ${CG} narrowed the prompt to its cards`);
  check((await page.evaluate(() => (window as any).__board.ui.selected)) === CG, `${CG} selected`);
  check(await has('#window #window-pick #window-all'), "an 'All cards' way back");
  const narrowed = await page.locator('#window button[data-ui="use-window"]').evaluateAll((bs: HTMLElement[]) => bs.map((b: HTMLElement) => b.dataset.target));
  check(narrowed.length >= 2 && narrowed.every((t: string | undefined) => t === CG), `only ${CG}'s stances listed (${narrowed.length})`);
  await page.screenshot({ path: join(out, `board-p5-custodes-katah-narrowed${SFX}.png`), fullPage: true });
  await page.locator('#window #window-all').click();
  check(!(await has('#window[data-pick]')), "'All cards' clears the narrowing");
  await tap(CG);
  await page.waitForSelector(`#window[data-pick="${CG}"]`, { timeout: 10000 });

  // pick DACATARAI
  const n0 = await page.evaluate(() => (window as any).__board.session.history.length);
  await page.locator(`#window .offer[data-stratagem="cus11e_katah_dacatarai"] button[data-ui="use-window"][data-target="${CG}"]`).click();
  await page.waitForFunction((n: number) => (window as any).__board.session.history.length > n, n0, { timeout: 10000 });
  const last = await page.evaluate(() => { const h = (window as any).__board.session.history; return h[h.length - 1].action; });
  check(last.type === 'USE_WINDOW_STRATAGEM' && last.stratagem_id === 'cus11e_katah_dacatarai' && last.target_unit_id === CG, `USE_WINDOW_STRATAGEM dacatarai on ${CG} dispatched (${JSON.stringify(last).slice(0, 140)})`);
  const katah = await page.evaluate((u: string) => { const f = (window as any).__board.session.state.units[u].flags ?? {}; return Object.entries(f).filter(([k]) => /katah/i.test(k)).map(([k, v]) => `${k}=${String(v)}`).join(' '); }, CG);
  check(/dacatarai/i.test(katah), `${CG} fights in DACATARAI stance (${katah})`);
  check(!(await has('#window[data-window="fight_phase_start"]')) || (await page.locator('#window button[data-ui="use-window"]').count()) < stances.length, 'the ka\'tah window closed (or moved on)');
  await page.screenshot({ path: join(out, `board-p5-custodes-katah-chosen${SFX}.png`), fullPage: true });

  // the same window again, declined: it closes with nothing used
  await open();
  const cp0 = await page.evaluate(() => Number((window as any).__board.session.state.players['1'].cp));
  await page.locator('#decline-window').click();
  check(!(await has('#window[data-window="fight_phase_start"]')), "declined: the ka'tah window closed");
  check((await page.evaluate(() => Number((window as any).__board.session.state.players['1'].cp))) === cp0, 'declined: no CP spent');

  // Sword of the Throne (a Custodes ability with a secondary pick, @w40k/ui-kit's codex secondaryOptions) on the
  // Godot fixture cus11e_c7_round1: phase_start, the Blade Champion marks one enemy unit. A tap on the Blade
  // Champion narrows the prompt to its two marks and highlights the enemy units; a tap on the Deff Dread answers.
  {
    const BC = 'U_BLADE_CHAMPION_A';
    const DD = 'U_DEFF_DREAD_A';
    await page.goto(`${url}?save=cus11e_c7_round1`);
    await page.waitForSelector('body[data-ready="1"]', { timeout: 60000 });
    await page.waitForSelector('#window[data-window="phase_start"]', { timeout: 10000 });
    const marks = await page.locator('#window .offer[data-stratagem="cus11e_ab_sword_of_the_throne"] button[data-ui="use-window"]').evaluateAll((bs: HTMLElement[]) => bs.map((b) => `${b.dataset.target}>${b.dataset.secondary}`));
    check(marks.includes(`${BC}>U_BOYZ_B`) && marks.includes(`${BC}>${DD}`), `Sword of the Throne: one button per mark (${marks.join(', ')})`);
    check((await page.locator(`#board svg g.unit.window-target[data-unit="${BC}"]`).count()) === 1, `${BC} highlighted as the card's unit`);
    check((await page.locator(`#board svg g.unit.window-target[data-unit="${DD}"]`).count()) === 0, 'the marks are not highlighted before the card\'s unit is picked');
    await page.screenshot({ path: join(out, `board-p5-custodes-sword-window${SFX}.png`), fullPage: true });
    await tap(BC);
    await page.waitForSelector(`#window[data-pick="${BC}"]`, { timeout: 10000 });
    check((await page.locator(`#board svg g.unit.window-target[data-unit="${DD}"]`).count()) === 1 && (await page.locator('#board svg g.unit.window-target[data-unit="U_BOYZ_B"]').count()) === 1, 'after the tap on the Blade Champion: the enemy units it can mark are highlighted');
    await page.screenshot({ path: join(out, `board-p5-custodes-sword-marks${SFX}.png`), fullPage: true });
    const n0 = await page.evaluate(() => (window as any).__board.session.history.length);
    await tap(DD);
    await page.waitForFunction((n: number) => (window as any).__board.session.history.length > n, n0, { timeout: 10000 });
    const last = await page.evaluate(() => { const h = (window as any).__board.session.history; return h[h.length - 1].action; });
    check(last.type === 'USE_WINDOW_STRATAGEM' && last.stratagem_id === 'cus11e_ab_sword_of_the_throne' && last.target_unit_id === BC && last.context?.secondary_id === DD, `a tap on the Deff Dread used Sword of the Throne with it as the mark (${JSON.stringify(last).slice(0, 160)})`);
    const mark = await page.evaluate((u: string) => (window as any).__board.session.state.units[u].flags?.cus11e_ab_mark, BC);
    check(mark === DD, `${BC}'s mark is the Deff Dread (${String(mark)})`);
    await page.screenshot({ path: join(out, `board-p5-custodes-sword-marked${SFX}.png`), fullPage: true });
  }
  await ctx.close();
}

async function suite(device: object, SFX: string, PHONE: boolean): Promise<void> {
  const ctx = await browser.newContext({ ...device, acceptDownloads: true });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => failures.push(`page error: ${String(e)}`));
  page.on('console', (m) => {
    if (m.type?.() === 'error') failures.push(`console error: ${m.text()}`);
  });

  if (ONLY !== 'setup') {
  await page.goto(`${url}?action=first-turn`);
  await page.waitForSelector('body[data-ready="1"]', { timeout: 30000 });
  const firstTurn = Number(await page.locator('#board').getAttribute('data-action'));
  check(firstTurn > 0, `?action=first-turn selects action ${firstTurn}`);
  check(((await page.locator('#label').textContent()) ?? '').includes('CONFIRM_FIRST_TURN'), 'label names the action');
  const units = await page.locator('#board svg g.unit').count();
  const ovals = await page.locator('#board svg ellipse').count();
  check(units > 10, `units drawn (${units})`);
  check(ovals > 0, `oval bases drawn as ellipses (${ovals})`);
  check((await page.locator('#board svg circle.objective').count()) > 0, 'objectives drawn');
  check((await page.locator('#board svg polygon.terrain-piece').count()) > 0, 'terrain drawn');
  check((await page.locator('#board svg polygon.zone').count()) === 2, 'two deployment zones');
  check((await page.locator('#offboard li').count()) > 0, 'reserves listed off the board');
  await page.screenshot({ path: join(out, `board-cf_g01-action30${SFX}.png`), fullPage: true });

  await page.goto(`${url}?action=r4-fight`);
  await page.waitForSelector('body[data-ready="1"]', { timeout: 30000 });
  const r4 = Number(await page.locator('#board').getAttribute('data-action'));
  const before = await page.locator('#board svg g.model').count();
  check(((await page.locator('#label').textContent()) ?? '').includes('END_FIGHT'), 'action 720 is END_FIGHT');
  check(before > 0, `models at action 720 (${before})`);
  await page.screenshot({ path: join(out, `board-cf_g01-action720${SFX}.png`), fullPage: true });

  await page.locator('#next').click();
  check(Number(await page.locator('#board').getAttribute('data-action')) === r4 + 1, 'the ▶ button steps one action');

  // ---- Phase 5.2: live engine from cf_g01's first MOVEMENT action ----
  await page.goto(`${url}?live=movement`);
  await page.waitForSelector('body[data-ready="1"]', { timeout: 60000 });
  check(((await page.locator('#where').textContent()) ?? '').includes('MOVEMENT'), 'live engine: R1 P1 MOVEMENT');
  check((await page.locator('#hud .hud-player').count()) === 2, 'score HUD shown');
  if (PHONE) {
    const geo = await page.evaluate(() => { const b = document.querySelector('#board svg')!.getBoundingClientRect(); const p = document.querySelector('#panel')!.getBoundingClientRect(); return { bw: b.width, vw: window.innerWidth, bBottom: b.bottom + window.scrollY, pTop: p.top + window.scrollY }; });
    check(geo.bw <= geo.vw && geo.bw > geo.vw * 0.9, `phone: board fills the width (${Math.round(geo.bw)} of ${geo.vw}px)`);
    check(geo.pTop >= geo.bBottom - 1, 'phone: panel below the board');
  }
  check(/#\d+ \S+ — R1 P1 MOVEMENT/.test((await page.locator('#label').textContent()) ?? ''), 'live from before the first MOVEMENT action');
  const entryHash = await page.locator('#board').getAttribute('data-hash');

  /** Screen point of a model centre (board px -> client px through the SVG CTM). */
  const screenOf = (unit: string, dx = 0, dy = 0): Promise<{ x: number; y: number }> =>
    page.evaluate(
      ([u, ddx, ddy]: [string, number, number]) => {
        document.querySelector('#board')!.scrollIntoView({ block: 'start' }); const svg = document.querySelector('#board svg') as SVGSVGElement;
        const m = (window as any).__board.session.state.units[u].models.find((q: any) => q.alive !== false);
        const p = new DOMPoint(m.position.x + ddx, m.position.y + ddy).matrixTransform(((svg.querySelector('g.w40k-rot') as SVGGraphicsElement | null) ?? svg).getScreenCTM()!);
        return { x: p.x, y: p.y };
      },
      [unit, dx, dy],
    );
  /** `shift`: hold Shift. In a Movement move and a pile-in / consolidate move a plain drag is ONE model (Godot's
   *  MovementController) and Shift-drag the whole unit; in a charge move Shift-drag is one model. Left out: Shift is held
   *  in a Movement-phase move, so the helper drags the whole unit there as it always has. */
  const drag = async (unit: string, dx: number, dy: number, during?: () => Promise<void>, shift?: boolean): Promise<void> => {
    const a = await screenOf(unit);
    const b = await screenOf(unit, dx, dy);
    shift ??= await page.evaluate(() => { const s = (window as any).__board.session; return Number(s.phase) === 7 && !s.free; });
    if (shift) await page.keyboard.down('Shift');
    await page.mouse.move(a.x, a.y);
    await page.mouse.down();
    await page.mouse.move(b.x, b.y, { steps: 12 });
    await page.waitForFunction(() => { const g = document.querySelector('#board svg g.ghost'); return !!g && g.getAttribute('data-valid') !== ''; }, undefined, { timeout: 10000 });
    if (during) await during();
    await page.mouse.up();
    if (shift) await page.keyboard.up('Shift');
  };

  // select -> highlight + available actions (MOVEMENT has none in the engine yet unless the handler carries them)
  const LEGAL = 'U_PROSECUTORS_A';
  const p0 = await screenOf(LEGAL);
  await page.mouse.move(p0.x, p0.y);
  await page.mouse.down();
  await page.mouse.up();
  check((await page.locator('#sel').getAttribute('data-unit')) === LEGAL, `click selects ${LEGAL}`);
  check((await page.locator('#board svg g.unit.selected').count()) === 1, 'selected unit highlighted');
  const avail = await page.locator('#actions').getAttribute('data-available');
  const avText = (await page.locator('#actions').textContent()) ?? '';
  check(avail === 'true' || avText.includes('not available'), `available actions shown (${avail === 'true' ? 'engine list' : '"not available" for MOVEMENT'})`);

  // a legal drag: search a delta the engine accepts (same trial the ghost uses)
  const delta = await page.evaluate((u: string) => {
    const { session, unitMoveActions } = (window as any).__board;
    for (const r of [80, 120, 160, 60])
      for (let a = 0; a < 16; a++) {
        const dx = Math.round(r * Math.cos((a * Math.PI) / 8));
        const dy = Math.round(r * Math.sin((a * Math.PI) / 8));
        if (session.trial(unitMoveActions(session.state, u, dx, dy, true)).valid) return [dx, dy];
      }
    return null;
  }, LEGAL);
  check(delta !== null, `a legal move exists for ${LEGAL} (${JSON.stringify(delta)})`);
  if (delta) {
    await drag(LEGAL, delta[0], delta[1], async () => {
      check((await page.locator('#board svg g.ghost').getAttribute('data-valid')) === 'true', 'legal drag: green ghost (engine trial valid)');
      await page.screenshot({ path: join(out, `board-live-legal-drag${SFX}.png`), fullPage: true });
    });
    check((await page.locator('#move-result').getAttribute('data-dispatched')) === 'true', 'drop dispatched the move');
    // MovementController: the drop STAGES the models (drawn at the drop); "End This Unit's Move" ends the unit's move
    const um = page.locator(`#unit-move[data-unit="${LEGAL}"]`);
    check((await um.count()) === 1 && Number(await um.getAttribute('data-staged')) > 0, `staged move: the unit's move panel lists the staged models (${await um.getAttribute('data-staged')})`);
    check((await page.locator('#undo-model').count()) === 1 && (await page.locator('#reset-unit').count()) === 1, 'Undo Model / Reset Unit shown');
    check(!(await page.locator('#end-unit-move').isDisabled()) && /^Finish move$/.test(String(await page.locator('#end-unit-move').textContent())), 'Finish move enabled');
    check((await page.locator(`#board svg g.move-trails[data-unit="${LEGAL}"]`).count()) === 0, 'no trails yet: nothing is confirmed');
    await page.screenshot({ path: join(out, `board-live-staged-move${SFX}.png`), fullPage: true });
    await page.locator('#end-unit-move').click();
    check((await page.locator(`#unit-move[data-unit="${LEGAL}"]`).count()) === 0, "End This Unit's Move: the move panel closes");
    const trails = page.locator(`#board svg g.move-trails[data-unit="${LEGAL}"]`);
    check((await trails.count()) === 1 && Number(await trails.getAttribute('data-count')) > 0, `confirmed move: trails from the original positions (${await trails.getAttribute('data-count')} models)`);
    const h1 = await page.locator('#board').getAttribute('data-hash');
    check(!!h1 && h1 !== entryHash, `state hash changed ${entryHash} -> ${h1}`);
    check(((await page.locator('#history li').count()) ?? 0) >= 3, 'history lists BEGIN / STAGE / CONFIRM with hashes');
    const moved = await page.evaluate(([u, dx]: [string, number]) => {
      const s = (window as any).__board.session;
      const e = s.entry.units[u].models[0].position.x;
      return Math.abs(s.state.units[u].models[0].position.x - (e + dx)) < 0.05;
    }, [LEGAL, delta[0]]);
    check(moved, 'models moved by the drag delta in the engine state');
    await page.screenshot({ path: join(out, `board-live-legal-moved${SFX}.png`), fullPage: true });
  }

  // Phase 5 movement readouts (MovementController parity, @w40k/engine/preview/movement):
  // an over-range drag is clamped to the move; budget-coloured ruler, range circle, inches left; Escape cancels
  const ILLEGAL = 'U_CUSTODIAN_GUARD_A';
  const hBefore = await page.locator('#board').getAttribute('data-hash');
  {
    const a = await screenOf(ILLEGAL);
    const b = await screenOf(ILLEGAL, 60, 900);
    await page.mouse.move(a.x, a.y);
    await page.mouse.down();
    await page.mouse.move(b.x, b.y, { steps: 12 });
    await page.waitForFunction(() => { const g = document.querySelector('#board svg g.ghost'); return !!g && g.getAttribute('data-valid') !== ''; }, undefined, { timeout: 10000 });
    const mp = page.locator('#board svg g.move-preview');
    check((await mp.count()) === 1, 'move readouts drawn while dragging');
    check((await mp.getAttribute('data-clamped')) === 'true', 'over-range drag: the ghost is clamped to the move');
    check(Number(await mp.locator('g.er-overlay').getAttribute('data-count')) > 0, 'dragging: engagement-range rings');
    check((await page.locator('#board svg g.move-preview line.ruler-run[data-slot="CONFIRMED_GREEN"]').count()) >= 1 && (await page.locator('#board svg g.move-preview line.ruler-run[data-slot="INVALID_RED"]').count()) >= 1, 'ruler: green within the move, red beyond');
    const ring = Number((await page.locator('#board svg g.move-preview circle.range-circle').getAttribute('data-inches')) ?? 0);
    check(ring > 0, `range circle: ${ring}" left`);
    const left = Number((await mp.getAttribute('data-left')) ?? -1);
    check(left >= 0 && left < 0.2, `clamped: ~0" left (${left})`);
    check(((await mp.locator('text').allTextContents()).join(' ')).includes('left'), 'readout: inches used · left');
    const ghostAt = await page.evaluate(() => (document.querySelector('#board svg g.ghost') as SVGGElement).getAttribute('transform'));
    check(!!ghostAt && !ghostAt.includes('900'), `ghost not at the pointer (${ghostAt})`);
    await page.screenshot({ path: join(out, `board-p5-move-clamped${SFX}.png`), fullPage: true });
    await page.keyboard.press('Escape');
    await page.mouse.up();
    check((await page.locator('#board svg g.move-preview').count()) === 0 && (await page.locator('#board svg g.ghost').count()) === 0, 'Escape cancels the drag (no ghost, no readouts)');
    check((await page.locator('#board').getAttribute('data-hash')) === hBefore, 'nothing dispatched by the cancelled drag');
  }

  // one model (a plain drag, Godot's MovementController; Shift-drag is the whole unit): coherency lines to the unit's other models + the verdict
  {
    const m0 = await page.evaluate((u: string) => String((window as any).__board.session.state.units[u].models.find((q: any) => q.alive !== false).id), ILLEGAL);
    const a = await screenOf(ILLEGAL);
    const b = await screenOf(ILLEGAL, 0, -200);
    await page.mouse.move(a.x, a.y);
    await page.mouse.down();
    await page.mouse.move(b.x, b.y, { steps: 10 });
    await page.waitForFunction(() => !!document.querySelector('#board svg g.move-preview'), undefined, { timeout: 10000 });
    const lines = await page.locator('#board svg g.move-preview g.coherency line.coherency-line').count();
    const others = await page.evaluate((u: string) => (window as any).__board.session.state.units[u].models.filter((q: any) => q.alive !== false).length - 1, ILLEGAL);
    check(lines === others, `coherency: a line to each other model (${lines}/${others}, model ${m0})`);
    check((await page.locator('#board svg g.move-preview g.coherency').getAttribute('data-coherent')) === 'false' && ((await page.locator('#board svg g.move-preview text').allTextContents()).join(' ')).includes('Out of coherency'), 'coherency: 5" away is out of coherency (red lines + verdict)');
    await page.screenshot({ path: join(out, `board-p5-move-coherency${SFX}.png`), fullPage: true });
    await page.keyboard.press('Escape');
    await page.mouse.up();
    check((await page.locator('#board').getAttribute('data-hash')) === hBefore, 'cancelled: state unchanged');
  }

  // board-edge warning (MovementController._update_board_edge_warning, T-094): the measured model within 1.5" of an edge
  {
    const off = await page.evaluate((u: string) => {
      const st = (window as any).__board.session.state;
      const W = st.board.size.width * 40, H = st.board.size.height * 40;
      const m = st.units[u].models.find((q: any) => q.alive !== false);
      const { x, y } = m.position;
      const d = [[x, -1, 0], [W - x, 1, 0], [y, 0, -1], [H - y, 0, 1]].sort((a, b) => a[0] - b[0])[0];
      const go = d[0] - 40; // to 1" from that edge
      return { dx: d[1] * go, dy: d[2] * go, away: { dx: -d[1] * 80, dy: -d[2] * 80 }, edgeIn: d[0] / 40 };
    }, ILLEGAL);
    const a = await screenOf(ILLEGAL);
    await page.mouse.move(a.x, a.y);
    await page.mouse.down();
    const c = await screenOf(ILLEGAL, off.away.dx, off.away.dy);
    await page.mouse.move(c.x, c.y, { steps: 8 });
    await page.waitForFunction(() => !!document.querySelector('#board svg g.move-preview'), undefined, { timeout: 10000 });
    const mp = page.locator('#board svg g.move-preview');
    check((await mp.getAttribute('data-near-edge')) === 'false' && !((await mp.locator('text').allTextContents()).join(' ')).includes('Near Edge'), `edge warning: none dragged 2" back from the edge (model ${off.edgeIn.toFixed(1)}" from the edge)`);
    const b = await screenOf(ILLEGAL, off.dx, off.dy);
    await page.mouse.move(b.x, b.y, { steps: 8 });
    await page.waitForFunction(() => document.querySelector('#board svg g.move-preview')?.getAttribute('data-near-edge') === 'true', undefined, { timeout: 10000 }).catch(() => undefined);
    check((await mp.getAttribute('data-near-edge')) === 'true', 'edge warning: the ghost 1" from the board edge is near it');
    const warn = mp.locator('text', { hasText: '[Near Edge!]' });
    check((await warn.count()) === 1 && (await warn.getAttribute('fill')) === '#ff6633', 'edge warning: "[Near Edge!]" in orange in the readout');
    await page.screenshot({ path: join(out, `board-p5-near-edge${SFX}.png`), fullPage: true });
    await page.keyboard.press('Escape');
    await page.mouse.up();
    check((await page.locator('#board').getAttribute('data-hash')) === hBefore, 'edge warning drag cancelled: state unchanged');
  }

  // an illegal drop inside the move: a delta the engine refuses (overlap / wall / engagement) for EVERY model, so the
  // whole-unit (Shift) drop has no partial fallback to stage (that path is its own block, after the Movement drag modes)
  const bad = await page.evaluate((u: string) => {
    const { session, unitMoveActions, F } = (window as any).__board;
    const keys: string[] = F.allGroupKeys(session.state, u);
    for (const r of [200, 160, 120, 80])
      for (let a = 0; a < 24; a++) {
        const dx = Math.round(r * Math.cos((a * Math.PI) / 12));
        const dy = Math.round(r * Math.sin((a * Math.PI) / 12));
        if (!session.trial(unitMoveActions(session.state, u, dx, dy, true)).valid && keys.every((k) => !session.trial(unitMoveActions(session.state, u, dx, dy, true, new Set([k]))).valid)) return [dx, dy];
      }
    return null;
  }, ILLEGAL);
  check(bad !== null, `an illegal move inside the cap exists for ${ILLEGAL} (${JSON.stringify(bad)})`);
  await drag(ILLEGAL, bad?.[0] ?? 60, bad?.[1] ?? 900, async () => {
    check((await page.locator('#board svg g.ghost').getAttribute('data-valid')) === 'false', 'illegal drag: red ghost while dragging');
  });
  check((await page.locator('#move-result').getAttribute('data-valid')) === 'false', 'illegal drop rejected');
  const reason = (await page.locator('#board svg g.ghost text.ghost-reason').getAttribute('data-reason')) ?? '';
  check(reason.length > 5, `engine reason on the ghost: "${reason}"`);
  check(((await page.locator('#move-result').textContent()) ?? '').includes(reason), 'reason in the panel');
  check((await page.locator('#board').getAttribute('data-hash')) === hBefore, 'state unchanged by the illegal move');
  await page.screenshot({ path: join(out, `board-live-illegal${SFX}.png`), fullPage: true });

  // undo = rebuild from history
  await page.locator('#undo').click();
  await page.locator('#undo').click();
  check((await page.locator('#board').getAttribute('data-hash')) === entryHash, "Undo (twice: End This Unit's Move, then the staged drop) rebuilds back to the entry hash");

  // ================= Phase 5.3 flows (live engine, human seats) =================
  const live = async (q: string): Promise<void> => {
    await page.goto(`${url}?${q}`);
    await page.waitForSelector('body[data-ready="1"]', { timeout: 60000 });
  };
  const clickUnit = async (unit: string): Promise<void> => {
    const p = await screenOf(unit);
    await page.mouse.move(p.x, p.y);
    await page.mouse.down();
    await page.mouse.up();
  };
  const press = async (type: string, unit = ''): Promise<void> => {
    await page.locator(unit ? `#panel button[data-action-type="${type}"][data-unit="${unit}"]` : `#panel button[data-action-type="${type}"]`).first().click();
  };
  const has = async (sel: string): Promise<boolean> => (await page.locator(sel).count()) > 0;
  // Y5's host hook (BoardUIOptions.beforeRun): an action-list button's action goes to the host first; true = the host
  // took it (e.g. DISEMBARK_UNIT -> the ui-kit disembark dialog) and the board runs nothing; false = the board runs it.
  // C1's BoardUIOptions.theme: passed through to renderBoardSvg (none = today's output).
  {
    await live('live=fall-back');
    const FU = 'U_DEFFKOPTAS_A';
    await clickUnit(FU);
    const h0 = await page.evaluate(() => { const { ui, session } = (window as any).__board; (window as any).__taken = []; ui.opts.beforeRun = (a: any) => ((window as any).__taken.push(String(a.type)), true); return session.history.length; });
    await press('BEGIN_NORMAL_MOVE', FU);
    const r1 = await page.evaluate(() => ({ taken: (window as any).__taken, h: (window as any).__board.session.history.length }));
    check(JSON.stringify(r1.taken) === '["BEGIN_NORMAL_MOVE"]' && r1.h === h0, `beforeRun: the host took ${r1.taken.join(',')}; the board ran nothing (history ${h0} -> ${r1.h})`);
    await page.evaluate(() => { (window as any).__board.ui.opts.beforeRun = (a: any) => ((window as any).__taken.push(String(a.type)), false); });
    await press('BEGIN_NORMAL_MOVE', FU);
    const r2 = await page.evaluate(() => ({ taken: (window as any).__taken, h: (window as any).__board.session.history.length }));
    check(r2.taken.length === 2 && r2.h === h0 + 1, `beforeRun false: the board runs it (history ${h0} -> ${r2.h})`);
    const th = await page.evaluate(() => { const { ui } = (window as any).__board; ui.opts.beforeRun = undefined; const grid0 = document.querySelectorAll('#board svg g.grid').length; ui.opts.theme = { grid: false }; ui.render(); const grid1 = document.querySelectorAll('#board svg g.grid').length; ui.opts.theme = undefined; ui.render(); return { grid0, grid1, grid2: document.querySelectorAll('#board svg g.grid').length }; });
    check(th.grid0 === 1 && th.grid1 === 0 && th.grid2 === 1, `theme: BoardUIOptions.theme reaches renderBoardSvg ({grid:false} drops the grid: ${JSON.stringify(th)})`);
  }
  // Phase 5: Take to the skies (21.03, FLY): R2 P2, Deffkoptas Alpha
  {
    await live('live=fall-back');
    const FU = 'U_DEFFKOPTAS_A';
    await clickUnit(FU);
    const box = page.locator(`#take-to-skies input[data-unit="${FU}"]`);
    check((await box.count()) === 1 && !(await box.isChecked()), 'FLY unit: the take-to-the-skies toggle, unticked');
    await page.keyboard.press('j');
    check(await page.locator(`#take-to-skies input[data-unit="${FU}"]`).isChecked(), 'J ticks it before the move begins (rides the BEGIN_*)');
    await press('BEGIN_NORMAL_MOVE', FU);
    const info = page.locator('#move-info');
    check((await info.getAttribute('data-skies')) === 'true' && Number(await info.getAttribute('data-cap')) === 10, `BEGIN_NORMAL_MOVE with take_to_skies: cap ${await info.getAttribute('data-cap')}" (12" - 2")`);
    await page.screenshot({ path: join(out, `board-p5-take-to-skies${SFX}.png`), fullPage: true });
    await page.locator(`#take-to-skies input[data-unit="${FU}"]`).click();
    const last = await page.evaluate(() => { const h = (window as any).__board.session.history; return h[h.length - 1].action; });
    check(last.type === 'SET_TAKE_TO_SKIES' && last.payload?.take_to_skies === false && (await page.locator('#move-info').getAttribute('data-skies')) === 'false' && Number(await page.locator('#move-info').getAttribute('data-cap')) === 12, `unticked during the move: SET_TAKE_TO_SKIES false, cap back to ${await page.locator('#move-info').getAttribute('data-cap')}"`);
  }

  // Phase 5: Custodes U1 — choosing a unit to pile in routes CUS11E_SELECT_PILE_IN_UNIT first (FightController.
  // _cus11e_route_step_unit), so LIGHTNING WRATH (Dread Host) opens. Godot save cus11e_c7_fight; TEST SETUP: P1's list
  // gains Dread Host (&detachments, flows.addDetachments) — the recorded army has no unit_selected_to_pile_in card.
  {
    const declineStart = async (): Promise<void> => {
      await page.evaluate(() => { const { ui, F } = (window as any).__board; for (let i = 0; i < 4; i++) { const w = F.pendingWindow(ui.session.state); if (!w) break; ui.run(F.declineWindowAction(w)); } }); // setup: the phase_start window
    };
    const histTypes = (): Promise<string[]> => page.evaluate(() => (window as any).__board.session.history.map((h: any) => h.action.type));
    // the recorded army: a click on Trajann routes nothing
    await page.goto(`${url}?save=cus11e_c7_fight&phase=10&seed=1&auto=0`);
    await page.waitForSelector('body[data-ready="1"]', { timeout: 60000 });
    await declineStart();
    const n0 = (await histTypes()).length;
    await clickUnit('U_TRAJANN_A');
    check((await histTypes()).length === n0 && !(await has('#panel button[data-ui="use-window"]')), 'no unit_selected_to_pile_in card: selecting the unit sends nothing, the pile-in drag is free');
    // with Dread Host
    await page.goto(`${url}?save=cus11e_c7_fight&phase=10&seed=1&auto=0&detachments=1:Dread Host`);
    await page.waitForSelector('body[data-ready="1"]', { timeout: 60000 });
    await declineStart();
    const cp0 = await page.evaluate(() => Number((window as any).__board.session.state.players['1'].cp));
    await clickUnit('U_TRAJANN_A');
    const routed = await page.evaluate(() => { const h = (window as any).__board.session.history; return h[h.length - 1].action; });
    const lw = page.locator('#panel button[data-ui="use-window"][data-stratagem*="lightning_wrath"]');
    check(routed.type === 'CUS11E_SELECT_PILE_IN_UNIT' && routed.unit_id === 'U_TRAJANN_A' && (await lw.count()) > 0,
      `a click on Trajann (to pile in) sends CUS11E_SELECT_PILE_IN_UNIT first; the Unit Selected To Pile In window offers LIGHTNING WRATH`);
    await page.screenshot({ path: join(out, `board-p5-cus-lightning-wrath${SFX}.png`), fullPage: true });
    await lw.first().click();
    const used = await page.evaluate(() => { const s = (window as any).__board.session; const h = s.history; return { last: h[h.length - 1].action, cp: Number(s.state.players['1'].cp), win: !!(window as any).__board.F.pendingWindow(s.state) }; });
    check(used.last.type === 'USE_WINDOW_STRATAGEM' && /lightning_wrath/.test(String(used.last.stratagem_id)) && used.cp < cp0 && !used.win, `LIGHTNING WRATH used (CP ${cp0} -> ${used.cp}); the window closed`);
    const n1 = (await histTypes()).length;
    await clickUnit('U_TRAJANN_A');
    check((await histTypes()).length === n1, 'asked once: selecting Trajann again routes nothing');
    // a legal pile-in (the engine's own verdict, as the drag's ghost): the first direction that validates
    const pd = await page.evaluate(() => {
      const { session, F } = (window as any).__board;
      for (const r of [20, 30, 40, 60, 80]) for (let a = 0; a < 16; a++) {
        const dx = Math.round(r * Math.cos((a * Math.PI) / 8));
        const dy = Math.round(r * Math.sin((a * Math.PI) / 8));
        if (session.trial([F.fightMoveAction(session.state, 'PILE_IN', 'U_TRAJANN_A', dx, dy, null)]).valid) return [dx, dy];
      }
      return null;
    });
    check(pd !== null, `a legal pile-in for Trajann (${JSON.stringify(pd)})`);
    if (pd) await drag('U_TRAJANN_A', pd[0], pd[1]);
    const piled = await histTypes();
    check(piled.slice(n1).includes('PILE_IN'), `then the pile-in drag goes through (${piled.slice(n1).join(', ')})`);
  }

  // Phase 5: Custodes U1, consolidation half — choosing a unit to consolidate routes CUS11E_SELECT_CONSOLIDATION_UNIT, so
  // EMPEROR'S DOMAIN (Honoured Companions) opens. Godot save cus11e_c5_active, its fight driven to the 11e Consolidate step
  // (setup, not under test); TEST SETUP: P1 gains Honoured Companions. Custodian Guard Alpha (TRUSTED SENTINEL) is 1.3"
  // from an objective there.
  {
    await page.goto(`${url}?save=cus11e_c5_active&phase=10&seed=1&auto=0&detachments=1:Honoured Companions`);
    await page.waitForSelector('body[data-ready="1"]', { timeout: 60000 });
    const setup = await page.evaluate(() => {
      const { ui, F } = (window as any).__board;
      const s = ui.session;
      const order = ['DECLINE_EPIC_CHALLENGE', 'DECLINE_COUNTER_OFFENSIVE', 'END_PILE_IN', 'ROLL_DICE', 'CONFIRM_AND_RESOLVE_ATTACKS', 'CONTINUE_TO_WOUNDS', 'CONTINUE_TO_SAVES', 'APPLY_MELEE_SAVES', 'ASSIGN_ATTACKS_UI', 'SELECT_FIGHTER', 'END_FIGHT'];
      for (let i = 0; i < 150; i++) {
        const w = F.pendingWindow(s.state);
        if (w) { ui.run(F.declineWindowAction(w)); continue; }
        const av = ui.available().actions;
        if (av.some((a: any) => a.type === 'CONSOLIDATE')) return { ok: true, cons: av.filter((a: any) => a.type === 'CONSOLIDATE').map((a: any) => a.unit_id) };
        const a = order.map((t) => av.find((x: any) => x.type === t)).find(Boolean);
        if (!a) return { ok: false, av: av.map((x: any) => x.type) };
        if (a.type === 'ASSIGN_ATTACKS_UI') {
          const f = F.fightAttackTargets(s.ctx, s.state, av);
          if (f.targets.length === 0) { ui.run({ type: 'PILE_IN', unit_id: f.fighter, actor_unit_id: f.fighter, movements: {} }); continue; }
          const ws = F.meleeWeaponIds(s.ctx, s.state, f.fighter);
          f.targets.some((t: string) => ws.some((x: any) => ui.run({ type: 'ASSIGN_ATTACKS', unit_id: f.fighter, target_id: t, weapon_id: x.id })));
          continue;
        }
        if (a.type === 'APPLY_MELEE_SAVES') { const pv = F.savesPreview(s.ctx, s.state, 1); ui.run(F.manualSavesAction(pv, pv.batches.map(() => null))); continue; }
        ui.run(a.type === 'ROLL_DICE' ? a : (F.asDispatchable(a) ?? a));
      }
      return { ok: false };
    });
    check(setup.ok === true && (setup.cons ?? []).includes('U_CUSTODIAN_GUARD_A'), `setup: the fight played to the Consolidate step (${JSON.stringify(setup)})`);
    const CU = 'U_CUSTODIAN_GUARD_A';
    const cp0 = await page.evaluate(() => Number((window as any).__board.session.state.players['1'].cp));
    await clickUnit(CU);
    const routed = await page.evaluate(() => { const h = (window as any).__board.session.history; return h[h.length - 1].action; });
    const ed = page.locator('#panel button[data-ui="use-window"][data-stratagem="faction_ac_honoured_companions_emperors_domain"]');
    check(routed.type === 'CUS11E_SELECT_CONSOLIDATION_UNIT' && routed.unit_id === CU && (await ed.count()) > 0,
      "a click on Custodian Guard Alpha (to consolidate) sends CUS11E_SELECT_CONSOLIDATION_UNIT first; the Unit Selected To Consolidate window offers EMPEROR'S DOMAIN");
    await page.screenshot({ path: join(out, `board-p5-cus-emperors-domain${SFX}.png`), fullPage: true });
    await ed.first().click();
    const used = await page.evaluate((u: string) => { const s = (window as any).__board.session; const h = s.history; return { last: h[h.length - 1].action, cp: Number(s.state.players['1'].cp), flag: s.state.units[u].flags?.cus11e_emperors_domain, win: !!(window as any).__board.F.pendingWindow(s.state) }; }, CU);
    check(used.last.type === 'USE_WINDOW_STRATAGEM' && /emperors_domain/.test(String(used.last.stratagem_id)) && used.cp < cp0 && used.flag === true && !used.win, `EMPEROR'S DOMAIN used (CP ${cp0} -> ${used.cp}); the unit may use the objective consolidation mode`);
    const n1 = await page.evaluate(() => (window as any).__board.session.history.length);
    await clickUnit(CU);
    check((await page.evaluate(() => (window as any).__board.session.history.length)) === n1, 'asked once: selecting the unit again routes nothing');
    const pd = await page.evaluate((u: string) => {
      const { session, F } = (window as any).__board;
      for (const r of [20, 40, 60, 80]) for (let a = 0; a < 16; a++) {
        const dx = Math.round(r * Math.cos((a * Math.PI) / 8));
        const dy = Math.round(r * Math.sin((a * Math.PI) / 8));
        if (session.trial([F.fightMoveAction(session.state, 'CONSOLIDATE', u, dx, dy, null)]).valid) return [dx, dy];
      }
      return null;
    }, CU);
    check(pd !== null, `a legal consolidation for Custodian Guard Alpha (${JSON.stringify(pd)})`);
    if (pd) await drag(CU, pd[0], pd[1]);
    const last = await page.evaluate(() => (window as any).__board.session.history.map((h: any) => h.action.type).slice(-3));
    check(last.includes('CONSOLIDATE'), `then the consolidation drag goes through (${last.join(', ')})`);
  }

  // Phase 5: Custodes U2 — SWEEPING ADVANCE (SweepingAdvanceDialog): at the end of the Fight phase the Shield-Captain on
  // Dawneagle Jetbike that fought may move; the board drafts the drag, then Confirm sends SWEEPING_ADVANCE {movements}.
  // Godot save cus11e_c7_fight; setup (not under test): the fight played to its end by the driver below.
  {
    await page.goto(`${url}?save=cus11e_c7_fight&phase=10&seed=1&auto=0`);
    await page.waitForSelector('body[data-ready="1"]', { timeout: 60000 });
    const setup = await page.evaluate(() => {
      const { ui, F } = (window as any).__board;
      const s = ui.session;
      const answered = new WeakSet<object>();
      const order = ['DECLINE_EPIC_CHALLENGE', 'END_PILE_IN', 'ROLL_DICE', 'CONFIRM_AND_RESOLVE_ATTACKS', 'CONTINUE_TO_WOUNDS', 'CONTINUE_TO_SAVES', 'APPLY_MELEE_SAVES', 'ASSIGN_ATTACKS_UI', 'SELECT_FIGHTER', 'END_CONSOLIDATION', 'END_FIGHT'];
      for (let i = 0; i < 120; i++) {
        const w = F.pendingWindow(s.state);
        if (w) { ui.run(F.declineWindowAction(w)); continue; }
        // the Counter-Offensive prompt the fights raise: P2 declines (its DECLINE always validates, so an unanswered prompt would linger)
        const co = ui.decisions.find((d: any) => d.kind === 'counter_offensive' && !answered.has(d));
        if (co) { answered.add(co); ui.run({ type: 'DECLINE_COUNTER_OFFENSIVE', player: co.player }); continue; }
        const av = ui.available().actions;
        if (av.some((a: any) => a.type === 'SWEEPING_ADVANCE')) return { ok: true, steps: i, prompts: ui.decisions.map((d: any) => d.kind), banner: !!document.querySelector('#panel #decision') };
        const jet = av.find((a: any) => a.type === 'SELECT_FIGHTER' && /JETBIKE/.test(String(a.unit_id ?? a.actor_unit_id)));
        const a = jet ?? order.map((t) => av.find((x: any) => x.type === t)).find(Boolean);
        if (!a) return { ok: false, steps: i, av: av.map((x: any) => x.type) };
        if (a.type === 'ASSIGN_ATTACKS_UI') {
          const f = F.fightAttackTargets(s.ctx, s.state, av);
          if (f.targets.length === 0) { ui.run({ type: 'PILE_IN', unit_id: f.fighter, actor_unit_id: f.fighter, movements: {} }); continue; }
          const ws = F.meleeWeaponIds(s.ctx, s.state, f.fighter);
          f.targets.some((t: string) => ws.some((x: any) => ui.run({ type: 'ASSIGN_ATTACKS', unit_id: f.fighter, target_id: t, weapon_id: x.id })));
          continue;
        }
        if (a.type === 'APPLY_MELEE_SAVES') { const pv = F.savesPreview(s.ctx, s.state, 1); ui.run(F.manualSavesAction(pv, pv.batches.map(() => null))); continue; }
        ui.run(a.type === 'ROLL_DICE' ? a : (F.asDispatchable(a) ?? a));
      }
      return { ok: false, steps: 120 };
    });
    check(setup.ok === true && (setup.prompts ?? []).length === 0 && setup.banner === false, `setup: the fight played to its end, SWEEPING_ADVANCE offered; the answered Counter-Offensive prompt is closed (${JSON.stringify(setup)})`);
    const SA = 'U_SC_JETBIKE_A';
    const panel = page.locator('#escape-move');
    check((await panel.count()) === 1 && (await panel.getAttribute('data-unit')) === SA && (await panel.getAttribute('data-max')) === '12'
      && ((await panel.textContent()) ?? '').includes('SWEEPING ADVANCE') && ((await panel.textContent()) ?? '').includes('ONCE PER BATTLE')
      && (await page.locator('#escape-confirm').textContent()) === 'Confirm Move' && (await page.locator('#escape-decline').count()) === 1
      && !(await has(`#panel button[data-action-type="SWEEPING_ADVANCE"]`)),
      'the Sweeping Advance panel (not a bare button): Normal Move up to 12", Confirm Move / Reset / Decline');
    // a legal 3" move, as the engine validates it
    const dir = await page.evaluate((u: string) => {
      const { session } = (window as any).__board;
      const m = session.state.units[u].models[0].position;
      for (let a = 0; a < 16; a++) {
        const dx = Math.round(120 * Math.cos((a * Math.PI) / 8));
        const dy = Math.round(120 * Math.sin((a * Math.PI) / 8));
        if (session.validate({ type: 'SWEEPING_ADVANCE', unit_id: u, player: 1, movements: { 0: { x: m.x + dx, y: m.y + dy } } }).valid) return [dx, dy];
      }
      return null;
    }, SA);
    check(dir !== null, `a legal 3" Sweeping Advance direction (${JSON.stringify(dir)})`);
    const p0 = await page.evaluate((u: string) => ({ ...(window as any).__board.session.state.units[u].models[0].position }), SA);
    const n0 = await page.evaluate(() => (window as any).__board.session.history.length);
    if (dir) {
      await drag(SA, dir[0], dir[1]);
      check((await panel.getAttribute('data-moved')) === '1' && (await panel.getAttribute('data-valid')) === 'true' && (await page.evaluate(() => (window as any).__board.session.history.length)) === n0,
        'the drag only drafts the move (1 model moved, valid; nothing sent yet)');
      await page.screenshot({ path: join(out, `board-p5-sweeping-advance${SFX}.png`), fullPage: true });
      await page.locator('#escape-reset').click();
      check((await panel.getAttribute('data-moved')) === '0', 'Reset clears the draft');
      await drag(SA, dir[0], dir[1]);
      await page.locator('#escape-confirm').click();
      const done = await page.evaluate((u: string) => {
        const s = (window as any).__board.session;
        const h = s.history;
        const a = h.map((x: any) => x.action).filter((x: any) => x.type === 'SWEEPING_ADVANCE').pop();
        return { a, pos: { ...s.state.units[u].models[0].position }, offered: (window as any).__board.ui.available().actions.some((x: any) => x.type === 'SWEEPING_ADVANCE'), panel: !!document.querySelector('#escape-move') };
      }, SA);
      check(!!done.a && done.a.unit_id === SA && Object.keys(done.a.movements ?? {}).join() === '0' && Math.abs(done.pos.x - p0.x - dir[0]) < 1.5 && Math.abs(done.pos.y - p0.y - dir[1]) < 1.5 && !done.offered && !done.panel,
        `Confirm Move: SWEEPING_ADVANCE {movements: {0: …}}; the Jetbike moved (${(Math.hypot(dir[0], dir[1]) / 40).toFixed(1)}"); the offer is spent`);
    }
  }

  // Phase 5: the Command-phase codex actions of the Orks / Custodes saves, each opened from the generic panel (a sweep
  // of every ork11e_* / cus11e_* / *_pretrigger save at phase 6 finds: CALL_WAAAGH and PLANT_WAAAGH_BANNER — the Ork
  // Command panel section above — USE_UNLEASH_THE_LIONS, and the phase_start cards NEUTRONIUM CASCADE MINE and SWORD OF
  // THE THRONE — its board-tap section below). The two not covered elsewhere:
  {
    // UNLEASH THE LIONS (Lions of the Emperor, CommandPhase USE_UNLEASH_THE_LIONS): a phase-action button
    await page.goto(`${url}?save=custodes_lions_pretrigger&seed=1&auto=0`);
    await page.waitForSelector('body[data-ready="1"]', { timeout: 60000 });
    const LU = 'U_ALLARUS_CUSTODIANS_A';
    const before = await page.evaluate((u: string) => { const s = (window as any).__board.session.state; return { cp: Number(s.players['1'].cp), units: Object.keys(s.units).length, models: s.units[u].models.filter((m: any) => m.alive !== false).length }; }, LU);
    // the save's bases overlap (Allarus model 0 under Custodian Guard Epsilon): click its second model, 18 px right of the centre
    const lp = await screenOf(LU, 18, 0);
    await page.mouse.move(lp.x, lp.y);
    await page.mouse.down();
    await page.mouse.up();
    check((await page.evaluate(() => (window as any).__board.ui.selected)) === LU, 'the Allarus Custodians selected');
    const ul = page.locator(`#panel button[data-action-type="USE_UNLEASH_THE_LIONS"]`);
    check((await ul.count()) === 1 && ((await ul.textContent()) ?? '').includes('Unleash the Lions'), `Command phase, the Allarus selected: the "Unleash the Lions" unit action (${(await ul.textContent()) ?? ''})`);
    await ul.click();
    const after = await page.evaluate((u: string) => { const s = (window as any).__board.session; const st = s.state; const h = s.history; return { last: h[h.length - 1]?.action?.type, cp: Number(st.players['1'].cp), units: Object.keys(st.units).length, models: (st.units[u]?.models ?? []).filter((m: any) => m.alive !== false).length }; }, LU);
    check(after.last === 'USE_UNLEASH_THE_LIONS' && after.cp === before.cp - 1 && after.units === before.units + before.models - 1 && after.models === 1,
      `USE_UNLEASH_THE_LIONS: ${before.models} Allarus become ${before.models} single-model units (units ${before.units} -> ${after.units}), CP ${before.cp} -> ${after.cp}`);
    await page.screenshot({ path: join(out, `board-p5-cmd-unleash-the-lions${SFX}.png`), fullPage: true });

    // NEUTRONIUM CASCADE MINE (a Custodes datasheet card in the Command phase's phase_start window): its card button
    await page.goto(`${url}?save=cus11e_c7_fight&seed=1&auto=0`);
    await page.waitForSelector('body[data-ready="1"]', { timeout: 60000 });
    const ncm = page.locator('#panel button[data-ui="use-window"][data-stratagem="cus11e_ab_neutronium_cascade_mine"]');
    check((await ncm.count()) > 0 && (await ncm.first().getAttribute('data-target')) === 'U_VENATARI_KD_A', 'Command phase start: the NEUTRONIUM CASCADE MINE card (target Venatari)');
    const victim = String(await ncm.first().getAttribute('data-secondary'));
    const alive = (u: string): Promise<number> => page.evaluate((id: string) => (window as any).__board.session.state.units[id].models.filter((m: any) => m.alive !== false).length, u);
    const v0 = await alive(victim);
    await ncm.first().click();
    const mine = await page.evaluate(() => { const s = (window as any).__board.session; const h = s.history; return { last: h[h.length - 1]?.action, win: !!(window as any).__board.F.pendingWindow(s.state) }; });
    const v1 = await alive(victim);
    check(mine.last?.type === 'USE_WINDOW_STRATAGEM' && mine.last?.stratagem_id === 'cus11e_ab_neutronium_cascade_mine' && mine.last?.context?.secondary_id === victim && !mine.win && v1 < v0,
      `NEUTRONIUM CASCADE MINE used from the card on ${victim}: mortal wounds, ${v0} -> ${v1} models (the roll itself is not in the result: no dice panel line)`);
    await page.screenshot({ path: join(out, `board-p5-cmd-cascade-mine${SFX}.png`), fullPage: true });
  }

  // Phase 5: Space Marines ability cards through ui-kit's SM prompts (smCardOptions / variantDisplayLabel, Y5 842bf747):
  // the board's window panel renders the options windowRequest builds — a doctrine VARIANT per button, a UNIT secondary
  // by two taps on the board (the card's unit, then the enemy). Godot saves sm11e_m4b_command / sm11e_m3a_active.
  {
    await page.goto(`${url}?save=sm11e_m4b_command&phase=6&seed=1&auto=0`);
    await page.waitForSelector('body[data-ready="1"]', { timeout: 60000 });
    const sa = page.locator('#panel button[data-ui="use-window"][data-stratagem="sm11e_ab_b_strategic_acumen"]');
    const variants = await sa.evaluateAll((els: Element[]) => els.map((e) => `${e.getAttribute('data-variant')}:${e.textContent}`));
    check(variants.length === 3 && ['assault', 'devastator', 'tactical'].every((v) => variants.some((x: string) => x.startsWith(`${v}:`) && x.toLowerCase().includes(`${v} doctrine`))), `STRATEGIC ACUMEN: one button per doctrine (${variants.join(' | ')})`);
    await page.screenshot({ path: join(out, `board-p5-sm-variant${SFX}.png`), fullPage: true });
    await page.locator('#panel button[data-ui="use-window"][data-stratagem="sm11e_ab_b_strategic_acumen"][data-variant="tactical"]').click();
    const va = await page.evaluate(() => { const h = (window as any).__board.session.history; return h[h.length - 1].action; });
    check(va.type === 'USE_WINDOW_STRATAGEM' && va.stratagem_id === 'sm11e_ab_b_strategic_acumen' && va.context?.variant_id === 'tactical', `Tactical Doctrine: USE_WINDOW_STRATAGEM {context.variant_id: ${va.context?.variant_id}}`);

    await page.goto(`${url}?save=sm11e_m3a_active&phase=8&seed=1&auto=0`);
    await page.waitForSelector('body[data-ready="1"]', { timeout: 60000 });
    const SID = 'sm11e_ab_a_omni_scramblers';
    const ta = await page.evaluate((sid: string) => {
      const { ui } = (window as any).__board;
      const w = ui.windowOptions();
      const os = (w?.all ?? []).filter((o: any) => o.action.stratagem_id === sid);
      return { caster: String(os[0]?.action.target_unit_id ?? ''), victims: os.map((o: any) => String(o.action.context?.secondary_id ?? '')) };
    }, SID);
    check(ta.caster !== '' && ta.victims.length > 1, `OMNI-SCRAMBLERS offered on ${ta.caster} with ${ta.victims.length} enemy picks (${ta.victims.join(', ')})`);
    const victim = ta.victims[ta.victims.length - 1];
    await clickUnit(ta.caster);
    check((await page.evaluate(() => (window as any).__board.ui.windowPick)) === ta.caster, 'a tap on the Infiltrators narrows the window to their card');
    await page.screenshot({ path: join(out, `board-p5-sm-secondary-pick${SFX}.png`), fullPage: true });
    await clickUnit(victim);
    const tp = await page.evaluate(() => { const h = (window as any).__board.session.history; return h[h.length - 1].action; });
    check(tp.type === 'USE_WINDOW_STRATAGEM' && tp.stratagem_id === SID && tp.target_unit_id === ta.caster && tp.context?.secondary_id === victim, `a tap on ${victim} uses OMNI-SCRAMBLERS on it (context.secondary_id)`);
  }

  // Phase 5: IMPENETRABLE BASTION (Emperor's Chosen) — the Movement phase-end card on a unit that controls an objective,
  // answered by a tap on the unit. Godot save cus11e_c5_active; TEST SETUP: P1 gains Emperor's Chosen. Each candidate
  // controls one objective here; the objective is the card's secondary (engine targets[].secondary), which ui-kit's
  // Custodes prompts expand only for cus11e_* cards — with none sent the engine secures that one objective (reported).
  {
    await page.goto(`${url}?save=cus11e_c5_active&phase=7&seed=1&auto=0&detachments=1:${encodeURIComponent("Emperor's Chosen")}`);
    await page.waitForSelector('body[data-ready="1"]', { timeout: 60000 });
    const setup = await page.evaluate(() => {
      const { ui, F } = (window as any).__board;
      const s = ui.session;
      for (let i = 0; i < 12; i++) {
        const w = F.pendingWindow(s.state);
        if (w && JSON.stringify(w).includes('impenetrable_bastion')) return { ok: true, window: w.windowId };
        if (w) { ui.run(F.declineWindowAction(w)); continue; }
        const e = ui.available().actions.find((a: any) => a.type === 'END_MOVEMENT');
        if (!e) break;
        ui.run(e);
      }
      return { ok: false };
    });
    check(setup.ok === true, `setup: END_MOVEMENT; the Movement Phase End window offers IMPENETRABLE BASTION (${JSON.stringify(setup)})`);
    const BU = 'U_CUSTODIAN_GUARD_B';
    check(await page.evaluate((u: string) => (window as any).__board.ui.windowTapTargets().includes(u), BU), 'Custodian Guard Beta is ringed as a card target');
    await page.screenshot({ path: join(out, `board-p5-cus-impenetrable-bastion${SFX}.png`), fullPage: true });
    const cp0 = await page.evaluate(() => Number((window as any).__board.session.state.players['1'].cp));
    await clickUnit(BU);
    const used = await page.evaluate((u: string) => { const s = (window as any).__board.session; const h = s.history; return { last: h[h.length - 1].action, cp: Number(s.state.players['1'].cp), flag: s.state.units[u].flags?.cus11e_impenetrable_bastion, secured: JSON.stringify(s.state).includes('"obj_nml_2"') }; }, BU);
    check(used.last.type === 'USE_WINDOW_STRATAGEM' && /impenetrable_bastion/.test(String(used.last.stratagem_id)) && used.last.target_unit_id === BU && used.cp === cp0 - 1 && used.flag === 'obj_nml_2',
      `a tap on Custodian Guard Beta uses IMPENETRABLE BASTION (CP ${cp0} -> ${used.cp}): its objective NML 2 is secured (flag ${JSON.stringify(used.flag)})`);

    // the objective choice (ui-kit now sends the card's objective secondary for faction_ac_* cards — Y5 ad243fc4 /
    // Z3 a00e03718): the two options secure NML 2 (Guard Beta) or HOME 2 (the Shield-Captain); a tap on HOME 2 picks it
    await page.goto(`${url}?save=cus11e_c5_active&phase=7&seed=1&auto=0&detachments=1:${encodeURIComponent("Emperor's Chosen")}`);
    await page.waitForSelector('body[data-ready="1"]', { timeout: 60000 });
    await page.evaluate(() => {
      const { ui, F } = (window as any).__board;
      const s = ui.session;
      for (let i = 0; i < 12; i++) {
        const w = F.pendingWindow(s.state);
        if (w && JSON.stringify(w).includes('impenetrable_bastion')) return;
        if (w) { ui.run(F.declineWindowAction(w)); continue; }
        const e = ui.available().actions.find((a: any) => a.type === 'END_MOVEMENT');
        if (!e) return;
        ui.run(e);
      }
    });
    const secs = await page.locator('#window button[data-ui="use-window"][data-stratagem*="impenetrable_bastion"]').evaluateAll((els: Element[]) => els.map((e) => `${e.getAttribute('data-target')}>${e.getAttribute('data-secondary')}`));
    check(secs.includes('U_CUSTODIAN_GUARD_B>obj_nml_2') && secs.includes('U_SHIELD_CAPTAIN_A>obj_home_2'), `IMPENETRABLE BASTION offers one option per objective (${secs.join(', ')})`);
    check((await page.locator('#board svg circle.objective.window-target').count()) === 2, 'the two objectives are ringed as tappable');
    const hp = await page.evaluate(() => {
      const c = document.querySelector('#board svg circle.objective[data-objective="obj_home_2"]') as SVGCircleElement;
      document.querySelector('#board')!.scrollIntoView({ block: 'start' });
      const q = new DOMPoint(Number(c.getAttribute('cx')), Number(c.getAttribute('cy'))).matrixTransform(((document.querySelector('#board svg g.w40k-rot') ?? document.querySelector('#board svg')) as SVGGraphicsElement).getScreenCTM()!);
      return { x: q.x, y: q.y };
    });
    await page.mouse.move(hp.x, hp.y);
    await page.mouse.down();
    await page.mouse.up();
    const home = await page.evaluate(() => { const s = (window as any).__board.session; const h = s.history; return { last: h[h.length - 1].action, flag: s.state.units.U_SHIELD_CAPTAIN_A.flags?.cus11e_impenetrable_bastion, other: s.state.units.U_CUSTODIAN_GUARD_B.flags?.cus11e_impenetrable_bastion ?? null }; });
    check(home.last.target_unit_id === 'U_SHIELD_CAPTAIN_A' && home.last.context?.secondary_id === 'obj_home_2' && home.flag === 'obj_home_2' && home.other === null, 'a tap on HOME 2 uses it for the Shield-Captain: HOME 2 secured (not NML 2)');
  }

  // Phase 5: VICTORY BEFORE DEATH (Grav-Assault Force) — the unit_destroyed card for a Custodes unit killed while it held an
  // objective: that objective is secured. Godot save cus11e_vbd_pretrigger (Z4: built in Godot by
  // tests/helpers/gen_cus11e_vbd_fixture.gd from test_custodes_codex_other _section_vbd): the Caladius (1 W, Sv 7) on
  // HOME 2. Setup (not under test): the Gretchin shoot it (seed 1 kills).
  {
    await page.goto(`${url}?save=cus11e_vbd_pretrigger&phase=8&seed=1&auto=0`);
    await page.waitForSelector('body[data-ready="1"]', { timeout: 60000 });
    const shot = await page.evaluate(() => {
      const { ui, F } = (window as any).__board;
      const s = ui.session;
      const decl = () => { for (let i = 0; i < 8; i++) { const w = F.pendingWindow(s.state); if (!w) return; ui.run(F.declineWindowAction(w)); } };
      decl();
      ui.run({ type: 'SELECT_SHOOTER', actor_unit_id: 'U_GRETCHIN_C' });
      decl();
      const ok = ui.run({ type: 'SHOOT', actor_unit_id: 'U_GRETCHIN_C', payload: { assignments: F.shootingAssignActions(s.ctx, s.state, 'U_GRETCHIN_C', 'U_CALADIUS_A').map((a: any) => a.payload) } });
      decl();
      return { ok, saves: ui.available().actions.some((a: any) => a.type === 'APPLY_SAVES') };
    });
    check(shot.ok && shot.saves, `setup: the Gretchin shot the Caladius; P2 owes the saves (${JSON.stringify(shot)})`);
    // P2 rolls the saves (the board's engine-allocation button), the Caladius dies on HOME 2
    await page.locator('#panel button[data-action-type="ALLOCATE_SAVES"]').first().click();
    const dead = await page.evaluate(() => { const s = (window as any).__board.session; return { alive: s.state.units.U_CALADIUS_A.models.filter((m: any) => m.alive !== false).length, w: (window as any).__board.F.pendingWindow(s.state) }; });
    check(dead.alive === 0 && dead.w?.windowId === 'unit_destroyed' && dead.w?.player === 2, `the saves fail: the Caladius is destroyed; P2's unit_destroyed window (${dead.w?.windowId})`);
    const card = page.locator('#window button[data-ui="use-window"][data-stratagem="faction_ac_grav_assault_force_victory_before_death"]');
    check((await card.count()) > 0 && (await card.first().getAttribute('data-target')) === 'U_CALADIUS_A', 'the window offers VICTORY BEFORE DEATH on the destroyed Caladius');
    await page.screenshot({ path: join(out, `board-p5-cus-victory-before-death${SFX}.png`), fullPage: true });
    const cp0 = await page.evaluate(() => Number((window as any).__board.session.state.players['2'].cp));
    await card.first().click();
    const used = await page.evaluate(() => { const s = (window as any).__board.session; const h = s.history; return { last: h[h.length - 1].action, cp: Number(s.state.players['2'].cp), sticky: s.state.mission_manager?.sticky_objectives?.obj_home_2 ?? null, win: !!(window as any).__board.F.pendingWindow(s.state) }; });
    check(used.last.type === 'USE_WINDOW_STRATAGEM' && /victory_before_death/.test(String(used.last.stratagem_id)) && used.cp === cp0 - 1 && used.sticky?.player === 2 && !used.win,
      `VICTORY BEFORE DEATH used (CP ${cp0} -> ${used.cp}): HOME 2 is secured by P2 (${JSON.stringify(used.sticky)})`);
  }

  // Phase 5: Z4 U3 — a card whose secondary is an OBJECTIVE is answered by a tap on the marker (the board rings the
  // markers it can answer). The codex hooks spell the objective three ways; one SM save each:
  for (const [save, sid, obj, sec] of [
    ['sm11e_m4a_round1', 'sm11e_ab_a_teleport_homer', 'obj_nml_1', 'objective_obj_nml_1'],
    ['sm11e_m4b_round1', 'sm11e_ab_b_teleport_homer', 'obj_center', 'obj:obj_center'],
    ['sm11e_m4c_move', 'sm11e_abc_seeker_of_the_unfound', 'obj_nml_2', 'obj_nml_2'],
  ] as const) {
    await page.goto(`${url}?save=${save}&phase=6&seed=1&auto=0`);
    await page.waitForSelector('body[data-ready="1"]', { timeout: 60000 });
    const rings = await page.locator('#board svg circle.objective.window-target').count();
    check(rings > 0 && (await page.locator(`#panel button[data-ui="use-window"][data-stratagem="${sid}"]`).count()) > 0, `${save}: ${sid} offered; ${rings} objective marker(s) ringed as tappable`);
    if (save === 'sm11e_m4a_round1') await page.screenshot({ path: join(out, `board-p5-objective-secondary${SFX}.png`), fullPage: true });
    const at = await page.evaluate((id: string) => {
      const c = document.querySelector(`#board svg circle.objective[data-objective="${id}"]`) as SVGCircleElement;
      document.querySelector('#board')!.scrollIntoView({ block: 'start' });
      const q = new DOMPoint(Number(c.getAttribute('cx')), Number(c.getAttribute('cy'))).matrixTransform(((document.querySelector('#board svg g.w40k-rot') ?? document.querySelector('#board svg')) as SVGGraphicsElement).getScreenCTM()!);
      return { x: q.x, y: q.y };
    }, obj);
    await page.mouse.move(at.x, at.y);
    await page.mouse.down();
    await page.mouse.up();
    const used = await page.evaluate(() => { const h = (window as any).__board.session.history; return h[h.length - 1]?.action ?? null; });
    check(used?.type === 'USE_WINDOW_STRATAGEM' && used.stratagem_id === sid && used.context?.secondary_id === sec, `a tap on objective ${obj} uses ${sid} with context.secondary_id ${JSON.stringify(used?.context?.secondary_id)}`);
  }

  // Phase 5: the Ork / Custodes window cards the recorded games offer most (sweep of 24 Ork/Custodes recordings'
  // ai_window_decisions), each from a real click: select the unit, press its step (the window opens on it), click the
  // card. Godot saves; each card's effect flag checked on the unit. unit_selected_to_move: selecting the unit is the step
  // (MovementController._on_unit_selected sends BEGIN_NORMAL_MOVE on selection), so press 'SELECT' only selects it.
  for (const c of [
    { name: 'CALISTUS ka\'tah (unit_selected_to_move)', save: 'cus11e_c5_active', phase: 7, unit: 'U_SHIELD_CAPTAIN_A', press: 'SELECT', sid: 'cus11e_katah_calistus', flag: /calistus/i },
    { name: 'SALVUS ka\'tah (unit_selected_to_shoot)', save: 'cus11e_c5_active', phase: 8, unit: 'U_SHIELD_CAPTAIN_A', press: 'SELECT_SHOOTER', sid: 'cus11e_katah_salvus', flag: /salvus/i },
    { name: 'KAPTARIS ka\'tah (fight_phase_start)', save: 'cus11e_c3_custodes_active', phase: 10, unit: 'U_SHIELD_CAPTAIN_A', press: '', sid: 'cus11e_katah_kaptaris', flag: /kaptaris/i },
    { name: 'GET BACK IN DA RACE (unit_selected_to_move)', save: 'ork11e_ab_move', phase: 7, unit: 'U_DEFFKILLA_WARTRIKE_A', press: 'SELECT', sid: 'ork11e_ab_get_back_in_da_race', flag: /riled/i },
  ]) {
    await page.goto(`${url}?save=${c.save}&phase=${c.phase}&seed=1&auto=0`);
    await page.waitForSelector('body[data-ready="1"]', { timeout: 60000 });
    // setup: other windows declined (phase start), unless they offer the card under test
    await page.evaluate((sid: string) => { const { ui, F } = (window as any).__board; for (let i = 0; i < 6; i++) { const w = F.pendingWindow(ui.session.state); if (!w || JSON.stringify(w).includes(sid)) return; ui.run(F.declineWindowAction(w)); } }, c.sid);
    if (c.press) {
      await clickUnit(c.unit);
      // (a click on a unit that can shoot already sends SELECT_SHOOTER: gap sweep row 27)
      if (c.press !== 'SELECT' && (await has(`#panel button[data-action-type="${c.press}"][data-unit="${c.unit}"]`))) await press(c.press, c.unit);
    }
    const card = page.locator(`#window button[data-ui="use-window"][data-stratagem="${c.sid}"][data-target="${c.unit}"]`);
    const n = await card.count();
    check(n >= 1, `${c.name}: the card is offered on ${c.unit}${c.press ? ` after ${c.press}` : ''}${n > 1 ? ` (${n} options: its secondary pick)` : ''}`);
    if (n === 0) continue;
    if (c.sid === 'cus11e_katah_calistus') await page.screenshot({ path: join(out, `board-p5-katah-card${SFX}.png`), fullPage: true });
    // Z4 W2 (StratagemDialog is modal): while the shooter's window waits, its targets / weapons are greyed and inert
    if (c.sid === 'cus11e_katah_salvus') {
      const sc = await page.evaluate(() => { const el = document.querySelector<HTMLElement>('#shoot-controls'); return { inert: !!el?.inert, win: el?.dataset.window ?? '', weapons: el?.querySelectorAll('button[data-ui="weapon"]').length ?? 0 }; });
      check(sc.inert && sc.win === 'true' && sc.weapons > 0, `${c.name}: while the window waits the shooter's targets / weapons stand down (inert, ${sc.weapons} weapon buttons greyed)`);
      await page.screenshot({ path: join(out, `board-w2-window-modal${SFX}.png`), fullPage: !PHONE });
    }
    // the option's affected unit: its secondary pick when it has one (GET BACK IN DA RACE: a SPEED FREEKS unit within 6")
    const affected = (await card.first().getAttribute('data-secondary')) || c.unit;
    const f0 = await page.evaluate((u: string) => JSON.stringify((window as any).__board.session.state.units[u].flags ?? {}), affected);
    await card.first().click();
    const r = await page.evaluate((u: string) => { const s = (window as any).__board; const h = s.session.history; return { last: h[h.length - 1].action, flags: JSON.stringify(s.session.state.units[u].flags ?? {}), err: s.ui.error ?? '' }; }, affected);
    check(r.last.type === 'USE_WINDOW_STRATAGEM' && r.last.stratagem_id === c.sid && r.last.target_unit_id === c.unit && r.err === '' && c.flag.test(r.flags) && !c.flag.test(f0),
      `${c.name}: a click uses it${affected !== c.unit ? ` (on ${affected})` : ` on ${c.unit}`} (flags now ${(r.flags.match(c.flag) ?? [''])[0]})`);
  }

  // Y1 (g70 active human): in the fight draft a Shift-drag of an attached CHARACTER's model moves that model (Godot's key
  // '<CHARACTER>:<n>'). g70 #461: Custodian Guard Delta's consolidation moves only its Blade Champion (U_BLADE_CHAMPION_A:0).
  if (!PHONE) {
    const GU = 'U_CUSTODIAN_GUARD_D', BC = 'U_BLADE_CHAMPION_A';
    await page.goto(`${url}?bundle=g70_ovc_take_and_hold_vs_purge_the_foe_1_4070&live=461&warm=1`);
    await page.waitForSelector('body[data-ready="1"]', { timeout: 60000 });
    const rec = await page.evaluate(() => (window as any).__board.recorded(461));
    const dest = (rec.movements ?? rec.payload?.movements ?? {})[`${BC}:0`] as { x: number; y: number };
    // the bodyguard has no model left: the Blade Champion's model is clicked (it acts through its bodyguard)
    await clickUnit(BC);
    check(await has('#fight-draft-start'), `g70 #461: ${GU}'s consolidation (only its Blade Champion left) offers "Move models one by one"`);
    await page.locator('#fight-draft-start').click();
    const from = await page.evaluate((u: string) => ({ ...(window as any).__board.session.state.units[u].models[0].position }), BC);
    const toScr = (x: number, y: number): Promise<{ x: number; y: number }> => page.evaluate(([bx, by]: number[]) => { document.querySelector('#board')!.scrollIntoView({ block: 'start' }); const q = new DOMPoint(bx, by).matrixTransform(((document.querySelector('#board svg g.w40k-rot') ?? document.querySelector('#board svg')) as SVGGraphicsElement).getScreenCTM()!); return { x: q.x, y: q.y }; }, [x, y]);
    const a = await toScr(from.x, from.y);
    const b = await toScr(dest.x, dest.y);
    await page.mouse.move(a.x, a.y);
    await page.mouse.down();
    await page.mouse.move(b.x, b.y, { steps: 8 });
    await page.mouse.up();
    const fd = await page.evaluate(() => ({ ...(document.getElementById('fight-draft') as HTMLElement | null)?.dataset }));
    check(fd.moved === '1' && fd.valid === 'true', `a drag of the attached Blade Champion's model (one model, as Godot): drafted (${JSON.stringify(fd)})`);
    await page.screenshot({ path: join(out, `board-draft-attached-character${SFX}.png`), fullPage: true });
    if (fd.valid === 'true') await page.locator('#fight-draft-confirm').click();
    const r = await page.evaluate(([, c]: string[]) => { const s = (window as any).__board.session; const h = s.history; const x = h[h.length - 1].action; return { type: x.type, keys: Object.keys(x.movements ?? x.payload?.movements ?? {}), pos: s.state.units[c].models[0].position, hash: s.hash }; }, [GU, BC]);
    const want = await page.evaluate(() => (window as any).__board.recordedHash(461));
    check(r.type === 'CONSOLIDATE' && r.keys.join(',') === `${BC}:0` && Math.hypot(r.pos.x - dest.x, r.pos.y - dest.y) < 0.6, `CONSOLIDATE {${r.keys.join(',')}}: the Blade Champion moved to (${Math.round(r.pos.x)}, ${Math.round(r.pos.y)}) (recorded hash ${want === r.hash ? 'matches' : `differs: ${r.hash} vs ${want}`})`);
  }

  // Z4-1 (Custodes web play-test): a readied unit dragged straight away. Godot sends BEGIN_NORMAL_MOVE on selection, so
  // the unit_selected_to_move window (CALISTUS) opens on the press, before any drag; answered, the drag moves the unit.
  {
    const U = 'U_SHIELD_CAPTAIN_A';
    await page.goto(`${url}?save=cus11e_c5_active&phase=7&seed=1&auto=0`);
    await page.waitForSelector('body[data-ready="1"]', { timeout: 60000 });
    await page.evaluate(() => { const { ui, F } = (window as any).__board; for (let i = 0; i < 6; i++) { const w = F.pendingWindow(ui.session.state); if (!w) return; ui.run(F.declineWindowAction(w)); } });
    const n0 = await page.evaluate(() => (window as any).__board.session.history.length);
    const a = await screenOf(U);
    const b = await screenOf(U, 0, -80);
    await page.mouse.move(a.x, a.y);
    await page.mouse.down();
    await page.mouse.move(b.x, b.y, { steps: 8 });
    await page.mouse.up();
    const s1 = await page.evaluate((u: string) => { const { session, F } = (window as any).__board; const h = session.history.slice(); return { types: h.map((x: any) => x.action.type), w: F.pendingWindow(session.state), am: !!F.activeMove(session.state, u), ghost: document.querySelector('#board svg g.ghost')?.getAttribute('data-reason') ?? '' }; }, U);
    const newTypes = s1.types.slice(n0);
    check(newTypes.length === 1 && newTypes[0] === 'BEGIN_NORMAL_MOVE' && s1.w?.windowId && JSON.stringify(s1.w).includes('cus11e_katah_calistus') && !/decide on a stratagem/.test(s1.ghost),
      `Z4-1: pressing a readied unit sends BEGIN_NORMAL_MOVE first (Godot order) and opens its window with CALISTUS (${newTypes.join(',')}; window ${s1.w?.windowId ?? 'none'})`);
    check(await has(`#window button[data-ui="use-window"][data-stratagem="cus11e_katah_calistus"][data-target="${U}"]`), 'Z4-1: the CALISTUS card is shown before the drag');
    await page.screenshot({ path: join(out, `board-z4-1-calistus-on-press${SFX}.png`), fullPage: true });
    await page.locator(`#window button[data-ui="use-window"][data-stratagem="cus11e_katah_calistus"][data-target="${U}"]`).first().click();
    const y0 = await page.evaluate((u: string) => (window as any).__board.session.state.units[u].models[0].position.y, U);
    await drag(U, 0, -80);
    check(await endUnitMove(page), "Z4-1: End This Unit's Move after the staged drag");
    const s2 = await page.evaluate((u: string) => { const { session } = (window as any).__board; const h = session.history; return { last: h[h.length - 1].action.type, y: session.state.units[u].models[0].position.y, moved: !!session.state.units[u].flags?.moved, err: (window as any).__board.ui.error ?? '' }; }, U);
    check(s2.last === 'CONFIRM_UNIT_MOVE' && Math.abs(s2.y - (y0 - 80)) < 0.5 && s2.err === '', `Z4-1: after CALISTUS the drag moves ${U} 2" (${y0} -> ${s2.y}, last ${s2.last})`);
    await page.screenshot({ path: join(out, `board-z4-1-moved${SFX}.png`), fullPage: true });
  }

  // Phase 5: sweep batch 2 — cards whose window opens deeper in a phase. Setup (not under test): an in-page driver plays the
  // phase (other windows declined) until the step that opens the card's window is offered; that step is then a real
  // click (the unit selected, its button pressed), then the card.
  for (const c of [
    { name: 'CONSERVAI ka\'tah (command_phase_main)', save: 'cus11e_c5_active', phase: 6, det: '', trigger: 'END_COMMAND', unit: '', sid: 'cus11e_katah_conservai', target: 'U_ALLARUS_CUSTODIANS_A', flag: /conservai/i },
    { name: 'RENDAX ka\'tah (unit_selected_to_fight)', save: 'cus11e_c7_fight', phase: 10, det: '', trigger: 'SELECT_FIGHTER', unit: 'U_SC_JETBIKE_A', sid: 'cus11e_katah_rendax', target: 'U_SC_JETBIKE_A', flag: /rendax/i },
    { name: 'DAKKASTORM (Kult of Speed, unit_selected_to_shoot)', save: 'ork11e_orks_active', phase: 8, det: '1:Kult of Speed', trigger: 'SELECT_SHOOTER', unit: 'U_DAKKAJET_A', sid: 'faction_ork_kult_of_speed_dakkastorm', target: 'U_DAKKAJET_A', flag: null },
    { name: 'ROKKIT CHARGE (unit_selected_to_fight)', save: 'ork11e_ab_fight', phase: 10, det: '', trigger: 'SELECT_FIGHTER', unit: 'U_STORMBOYZ_A', sid: 'ork11e_ab_rokkit_charge', target: 'U_STORMBOYZ_A', flag: null },
    { name: 'FULL THROTTLE (battle_shock_step_start)', save: 'ork11e_ab_command', phase: 6, det: '', trigger: 'BATTLE_SHOCK_TEST', unit: 'U_BIG_MEK_IN_MEGA_ARMOUR_A', sid: 'ork11e_ab_full_throttle', target: 'U_WAZDAKKA_GUTSMEK_A', flag: null },
    { name: 'ON GILDED WINGS (fight_phase_end)', save: 'ork11e_orks_active', phase: 10, det: '', trigger: 'END_CONSOLIDATION', unit: '', sid: 'cus11e_rule_on_gilded_wings', target: 'U_ALLARUS_CUSTODIANS_A', flag: null },
    { name: 'VIGIL UNENDING (Lions, enemy_targets_unit_fight)', save: 'ork11e_o34_active', phase: 10, det: '', trigger: 'CONFIRM_AND_RESOLVE_ATTACKS', unit: '', sid: 'faction_ac_lions_of_the_emperor_vigil_unending', target: 'U_ALLARUS_CUSTODIANS_A', flag: null },
    // Z1's Godot-built save (6eb3bc036): the Deffkoptas with their 11e "Aerial Manoover"; nothing engaged, so P2's Fight phase ends
    { name: 'AERIAL MANOOVER (fight_phase_end)', save: 'ork11e_aerial_manoover_pretrigger', phase: 10, det: '', trigger: 'END_FIGHT', unit: '', sid: 'ork11e_ab_aerial_manoover', target: 'U_DEFFKOPTAS_A', flag: null, reserve: true },
  ] as Array<{ name: string; save: string; phase: number; det: string; trigger: string; unit: string; sid: string; target: string; flag: RegExp | null; reserve?: boolean }>) {
    await page.goto(`${url}?save=${c.save}&phase=${c.phase}&seed=1&auto=0${c.det ? `&detachments=${encodeURIComponent(c.det)}` : ''}`);
    await page.waitForSelector('body[data-ready="1"]', { timeout: 60000 });
    const drive = (trig: string, unit: string): Promise<any> => page.evaluate(([trig, unit, sid]: string[]) => {
      const { ui, F } = (window as any).__board;
      const s = ui.session;
      const ph = Number(s.state.meta.phase);
      const answered = new WeakSet<object>();
      const order = ['DECLINE_EPIC_CHALLENGE', 'DECLINE_COUNTER_OFFENSIVE', 'END_PILE_IN', 'ROLL_DICE', 'CONFIRM_AND_RESOLVE_ATTACKS', 'CONTINUE_TO_WOUNDS', 'CONTINUE_TO_SAVES', 'APPLY_MELEE_SAVES', 'APPLY_SAVES', 'ASSIGN_ATTACKS_UI', 'SELECT_FIGHTER', 'BATTLE_SHOCK_TEST', 'END_CONSOLIDATION', 'END_COMMAND', 'END_FIGHT'];
      for (let i = 0; i < 200; i++) {
        const w = F.pendingWindow(s.state);
        if (w && JSON.stringify(w).includes(sid)) return { ok: true, early: true, i };
        if (w) { ui.run(F.declineWindowAction(w)); continue; }
        const co = ui.decisions.find((d: any) => d.kind === 'counter_offensive' && !answered.has(d));
        if (co) { answered.add(co); ui.run({ type: 'DECLINE_COUNTER_OFFENSIVE', player: co.player }); continue; }
        if (Number(s.state.meta.phase) !== ph) return { ok: false, i, why: 'phase over' };
        const av = ui.available().actions;
        if (av.some((a: any) => a.type === trig && (!unit || (a.unit_id ?? a.actor_unit_id) === unit))) return { ok: true, i };
        const a = order.filter((t) => t !== trig).map((t) => av.find((x: any) => x.type === t)).find(Boolean);
        if (!a) return { ok: false, i, av: av.map((x: any) => x.type) };
        if (a.type === 'ASSIGN_ATTACKS_UI') {
          const f = F.fightAttackTargets(s.ctx, s.state, av);
          if (f.targets.length === 0) { ui.run({ type: 'PILE_IN', unit_id: f.fighter, actor_unit_id: f.fighter, movements: {} }); continue; }
          const ws = F.meleeWeaponIds(s.ctx, s.state, f.fighter);
          f.targets.some((t: string) => ws.some((x: any) => ui.run({ type: 'ASSIGN_ATTACKS', unit_id: f.fighter, target_id: t, weapon_id: x.id })));
          continue;
        }
        if (a.type === 'APPLY_MELEE_SAVES' || a.type === 'APPLY_SAVES') { const pv = F.savesPreview(s.ctx, s.state, 1); ui.run(pv ? F.manualSavesAction(pv, pv.batches.map(() => null)) : { type: 'ALLOCATE_SAVES', payload: {} }); continue; }
        if (!ui.run(a.type === 'ROLL_DICE' ? a : (F.asDispatchable(a) ?? a))) return { ok: false, i, err: ui.error };
      }
      return { ok: false };
    }, [trig, unit, c.sid]);
    const reached = await drive(c.trigger, c.unit);
    check(reached.ok === true, `${c.name}: setup reached ${c.trigger}${c.unit ? ` for ${c.unit}` : ''} (${JSON.stringify(reached)})`);
    if (!reached.ok) continue;
    if (!reached.early) {
      // (a click on a unit that can shoot already sends SELECT_SHOOTER: gap sweep row 27)
      if (c.unit) { await clickUnit(c.unit); if (await has(`#panel button[data-action-type="${c.trigger}"][data-unit="${c.unit}"]`)) await press(c.trigger, c.unit); } else await press(c.trigger);
      // windows the step opens before the card's are declined (setup)
      await page.evaluate((sid: string) => { const { ui, F } = (window as any).__board; for (let i = 0; i < 6; i++) { const w = F.pendingWindow(ui.session.state); if (!w || JSON.stringify(w).includes(sid)) return; ui.run(F.declineWindowAction(w)); } }, c.sid);
      // the window may come later in the step (fight_phase_end: after both players' consolidations) — setup plays on
      if (!(await page.evaluate((sid: string) => JSON.stringify((window as any).__board.F.pendingWindow((window as any).__board.session.state) ?? {}).includes(sid), c.sid))) await drive('', '');
    }
    const card = page.locator(`#window button[data-ui="use-window"][data-stratagem="${c.sid}"][data-target="${c.target}"]`);
    const n = await card.count();
    check(n >= 1, `${c.name}: the card is offered on ${c.target}${c.unit || c.trigger ? ` after ${c.trigger}` : ''}`);
    if (n === 0) continue;
    if (c.sid === 'cus11e_rule_on_gilded_wings') await page.screenshot({ path: join(out, `board-p5-gilded-wings${SFX}.png`), fullPage: true });
    const affected = (await card.first().getAttribute('data-secondary')) || c.target;
    const f0 = await page.evaluate((u: string) => JSON.stringify((window as any).__board.session.state.units[u]?.flags ?? {}), affected);
    await card.first().click();
    const r = await page.evaluate((u: string) => { const b = (window as any).__board; const h = b.session.history; const unit = b.session.state.units[u]; return { last: h[h.length - 1].action, flags: JSON.stringify(unit?.flags ?? {}), reserve: String(unit?.reserve_type ?? ''), err: b.ui.error ?? '' }; }, affected);
    const effect = c.reserve ? r.reserve === 'strategic_reserves' : c.flag ? c.flag.test(r.flags) && !c.flag.test(f0) : r.flags !== f0;
    check(r.last.type === 'USE_WINDOW_STRATAGEM' && r.last.stratagem_id === c.sid && r.last.target_unit_id === c.target && r.err === '' && effect,
      `${c.name}: a click uses it on ${affected} (${c.reserve ? `now in ${r.reserve}` : `its flags change${c.flag ? `: ${(r.flags.match(c.flag) ?? [''])[0]}` : ''}`})`);
    if (c.reserve) await page.screenshot({ path: join(out, `board-p5-aerial-manoover${SFX}.png`), fullPage: true });
  }

  // Phase 7: Godot's board tool keys, real key presses (desktop; KeybindingManager defaults). T arms the measuring tape
  // (MeasureModeHint shown), two board clicks make a persisted 6" line, ESC cancels a line in progress then exits, Y
  // clears (Godot scenario measuring_tape_click_to_measure); L held draws the unit -> unit sight lines, released clears
  // them, in Movement and Shooting (los_overlay_l_key).
  if (!PHONE) {
    await page.goto(`${url}?save=ork11e_orks_active&phase=7&seed=1&auto=0`);
    await page.waitForSelector('body[data-ready="1"]', { timeout: 60000 });
    await page.evaluate(() => { const { ui, F } = (window as any).__board; for (let i = 0; i < 6; i++) { const w = F.pendingWindow(ui.session.state); if (!w) return; ui.run(F.declineWindowAction(w)); } });
    const at = (x: number, y: number): Promise<{ x: number; y: number }> => page.evaluate(([bx, by]: number[]) => {
      document.querySelector('#board')!.scrollIntoView({ block: 'start' });
      const p = new DOMPoint(bx, by).matrixTransform(((document.querySelector('#board svg g.w40k-rot') ?? document.querySelector('#board svg')) as SVGGraphicsElement).getScreenCTM()!);
      return { x: p.x, y: p.y };
    }, [x, y]);
    const tape = (): Promise<any> => page.evaluate(() => { const b = (window as any).__board; const t = b.ui.tape; return { armed: t.measureModeActive, measuring: t.isMeasuring, n: t.measurements.length, d: t.measurements.map((m: any) => m.distance), hint: !!document.querySelector('#measure-mode-hint'), svg: document.querySelectorAll('#board svg g.measuring-tape g.measurement').length, h: b.session.history.length }; });
    const clickAt = async (q: { x: number; y: number }): Promise<void> => { await page.mouse.move(q.x, q.y); await page.mouse.down(); await page.mouse.up(); };
    const h0 = (await tape()).h;
    await page.keyboard.press('t');
    let t = await tape();
    check(t.armed && t.hint && !t.measuring, `T arms the measuring tape (hint "${await page.locator('#measure-mode-hint').textContent().catch(() => '')}")`);
    const a = await at(700, 1000);
    const b = await at(940, 1000);
    await clickAt(a);
    t = await tape();
    check(t.measuring, 'the first board click places the start');
    await page.mouse.move(b.x, b.y, { steps: 6 });
    const pv = await page.evaluate(() => document.querySelector('#board svg g.measuring-tape g.measurement.preview')?.getAttribute('data-distance') ?? '');
    check(Math.abs(Number(pv) - 6) < 0.3, `the preview line follows the cursor (${pv}")`);
    await clickAt(b);
    t = await tape();
    check(!t.measuring && t.n === 1 && Math.abs(t.d[0] - 6) < 0.5 && t.svg === 1 && t.h === h0, `the second click finalises a ${t.d[0]?.toFixed(2)}" line (drawn; no game action)`);
    await page.screenshot({ path: join(out, `board-p7-measuring-tape${SFX}.png`), fullPage: true });
    const c = await at(700, 1400);
    await clickAt(c);
    await page.keyboard.press('Escape');
    t = await tape();
    check(!t.measuring && t.armed && t.n === 1, 'ESC cancels the line in progress (the tool stays armed)');
    await page.keyboard.press('Escape');
    t = await tape();
    check(!t.armed && !t.hint && t.n === 1 && t.svg === 1, 'ESC again exits the tool (hint gone, the line stays)');
    await page.keyboard.press('y');
    t = await tape();
    check(t.n === 0 && t.svg === 0, 'Y clears every measurement');
    // I (datasheet_modal, Main T39): the selected unit's datasheet; I again closes; with nothing selected, the hovered
    // unit's (the only way to read an ENEMY datasheet); ESC closes
    const ds = (): Promise<any> => page.evaluate(() => { const m = document.querySelector('#datasheet-modal'); return { unit: m?.getAttribute('data-unit') ?? '', name: m?.querySelector('.uk-name')?.textContent ?? '', ranged: !!m?.querySelector('[data-uk-weapons="ranged"]'), kw: !!m?.querySelector('.uk-keywords') }; });
    await clickUnit('U_BATTLEWAGON_A');
    await page.keyboard.press('i');
    let dv = await ds();
    check(dv.unit === 'U_BATTLEWAGON_A' && dv.ranged && dv.kw, `I opens the selected unit's datasheet (${dv.name}: weapons, keywords)`);
    await page.screenshot({ path: join(out, `board-p7-datasheet${SFX}.png`), fullPage: true });
    await page.keyboard.press('i');
    check((await ds()).unit === '', 'I again closes it');
    await page.evaluate(() => (window as any).__board.ui.select(''));
    const en = await screenOf('U_PROSECUTORS_A');
    await page.mouse.move(en.x, en.y);
    await page.keyboard.press('i');
    dv = await ds();
    check(dv.unit === 'U_PROSECUTORS_A', `with nothing selected, I opens the hovered (enemy) unit's datasheet (${dv.name})`);
    await page.keyboard.press('Escape');
    check((await ds()).unit === '', 'ESC closes the datasheet');
    for (const [phase, label] of [[7, 'Movement'], [8, 'Shooting']] as const) {
      // a Godot save with terrain (44 features): blocked lines too
      await page.goto(`${url}?save=ork11e_ab_fight_end&phase=${phase}&seed=1&auto=0`);
      await page.waitForSelector('body[data-ready="1"]', { timeout: 60000 });
      await page.evaluate(() => { const { ui, F } = (window as any).__board; for (let i = 0; i < 6; i++) { const w = F.pendingWindow(ui.session.state); if (!w) return; ui.run(F.declineWindowAction(w)); } });
      const los = (): Promise<any> => page.evaluate(() => { const b = (window as any).__board; const g = document.querySelector('#board svg g.los-overview'); return { held: b.ui.losHeld, lines: b.ui.losLines.length, drawn: g ? g.querySelectorAll('g.los-line').length : 0, verdicts: [...new Set([...document.querySelectorAll('#board svg g.los-line')].map((x) => x.getAttribute('data-verdict')))] }; });
      await page.keyboard.down('l');
      const on = await los();
      check(on.held && on.lines >= 1 && on.drawn === on.lines && on.verdicts.includes('blocked'), `${label}: L held draws ${on.drawn} sight line(s) (${on.verdicts.join(', ')}; terrain blocks some)`);
      await page.screenshot({ path: join(out, `board-p7-los-${label.toLowerCase()}${SFX}.png`), fullPage: true });
      await page.keyboard.up('l');
      const off = await los();
      check(!off.held && off.drawn === 0, `${label}: releasing L clears them`);
    }
    // Shift+L: the vision map (los_vision_map_deployment). The panel's unit list is clicked for real: an ENEMY unit's map
    // shades what it sees (a genuine seen / hidden mix, its fans agreeing with the exact judge), another row re-targets it,
    // Off and ✕ clear it.
    const vm = (): Promise<any> => page.evaluate(() => { const b = (window as any).__board; const g = document.querySelector('#board svg g.vision-map'); const m = b.ui.visionMap; return { panel: !!document.querySelector('#vision-map-panel'), status: document.querySelector('#vision-status')?.textContent ?? '', unit: g?.getAttribute('data-unit') ?? '', fans: g ? g.querySelectorAll('path.fan').length : 0, under: !!g && !!g.nextElementSibling && !!g.parentElement?.querySelector('g.unit'), check: m ? m.selfCheck(100) : null, ratio: m ? m.seenRatio() : -1 }; });
    await page.keyboard.press('Shift+L');
    let v = await vm();
    check(v.panel && v.status === 'Off — pick a unit' && v.unit === '', `Shift+L opens the vision map panel ("${v.status}")`);
    const rows = await page.evaluate(() => { const st = (window as any).__board.session.state; const me = Number(st.meta.active_player); return [...document.querySelectorAll('#vision-units button[data-unit]')].map((b) => b.getAttribute('data-unit') ?? '').filter((u) => u !== '' && Number(st.units[u].owner) !== me); });
    check(rows.length >= 2, `the unit list has the enemy units (${rows.length})`);
    await page.locator(`#vision-units button[data-unit="${rows[0]}"]`).click();
    v = await vm();
    check(v.unit === rows[0] && v.fans >= 1 && v.ratio > 0.02 && v.ratio < 0.98 && /^≈\d+% of the board in this unit's sight$/.test(v.status) && v.check.mismatches === 0 && v.check.checked > 50,
      `a click on ${rows[0]} shades what it sees: ${v.status} (${v.fans} ray-cast fan(s); rendered fans vs the exact judge ${v.check.mismatches} mismatches of ${v.check.checked})`);
    await page.screenshot({ path: join(out, `board-p7-vision-map${SFX}.png`), fullPage: true });
    await page.locator(`#vision-units button[data-unit="${rows[1]}"]`).click();
    v = await vm();
    check(v.unit === rows[1], `one click re-targets the map to ${rows[1]}`);
    await page.locator('#vision-units button[data-unit=""]').click();
    v = await vm();
    check(v.panel && v.unit === '' && v.status === 'Off — pick a unit', 'the Off row clears the shading');
    await page.locator(`#vision-units button[data-unit="${rows[0]}"]`).click();
    await page.locator('#vision-close').click();
    v = await vm();
    check(!v.panel && v.unit === '', 'Close (✕) closes the panel and clears the shading');
  }

  // Shooting-phase keys (ShootingController._handle_shooting_keyboard_shortcut, desktop, real key presses): Tab /
  // Shift+Tab cycle the units that can still shoot, Space confirms the assigned targets (then continues the paused
  // resolution), N skips the active shooter, E ends the phase.
  if (!PHONE) {
    await page.goto(`${url}?save=ork11e_orks_active&phase=8&seed=1&auto=0`);
    await page.waitForSelector('body[data-ready="1"]', { timeout: 60000 });
    const decline = (): Promise<void> => page.evaluate(() => { const { ui, F } = (window as any).__board; for (let i = 0; i < 8; i++) { const w = F.pendingWindow(ui.session.state); if (!w) return; ui.run(F.declineWindowAction(w)); } });
    await decline();
    const sk = (): Promise<any> => page.evaluate(() => { const b = (window as any).__board; const st = b.session.state; return { active: String(st.phase_state?.shooting?.active_shooter_id ?? ''), phase: Number(st.meta.phase), last: b.session.history.at(-1)?.action.type ?? '', n: b.session.history.length, ring: Object.keys(st.units).filter((u) => b.ui.available().actions.some((a: any) => a.type === 'SELECT_SHOOTER' && a.actor_unit_id === u)) }; });
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur?.());
    const s0 = await sk();
    await page.keyboard.press('Tab');
    await decline();
    const s1 = await sk();
    check(s1.active !== '' && s1.active !== s0.active && s0.ring.includes(s1.active), `Tab selects a unit that can shoot (${s1.active}; ring of ${s0.ring.length})`);
    await page.keyboard.press('Tab');
    await decline();
    const s2 = await sk();
    check(s2.active !== '' && s2.active !== s1.active, `Tab again cycles to the next (${s2.active})`);
    await page.keyboard.press('Shift+Tab');
    await decline();
    const s3 = await sk();
    check(s3.active === s1.active, `Shift+Tab cycles back (${s3.active})`);
    // N: skip the active shooter
    await page.keyboard.press('n');
    const s4 = await sk();
    check(s4.last === 'SKIP_UNIT' && s4.active !== s1.active, `N skips ${s1.active} (last action ${s4.last})`);
    // Space: confirm the targets of the next shooter (assigned through the panel's own quick-assign)
    await page.keyboard.press('Tab');
    await decline();
    const shooter = (await sk()).active;
    const assigned = await page.evaluate((u: string) => { const { ui, F } = (window as any).__board; for (const t of F.shootingTargets(ui.session.ctx, ui.session.state, u)) { const acts = F.shootingAssignActions(ui.session.ctx, ui.session.state, u, t); if (acts.length) { for (const a of acts) ui.run(a); return t; } } return ''; }, shooter);
    check(assigned !== '' && await has('#panel button[data-action-type="CONFIRM_TARGETS"]'), `${shooter} has targets assigned (${assigned}) and Confirm Targets shows`);
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur?.());
    const before = (await sk()).n;
    await page.keyboard.press('Space');
    await page.waitForFunction((n: number) => (window as any).__board.session.history.slice(n).some((h: any) => h.action.type === 'CONFIRM_TARGETS'), before, { timeout: 10000 }).catch(() => {});
    const types = await page.evaluate((n: number) => (window as any).__board.session.history.slice(n).map((h: any) => h.action.type), before);
    check(types.includes('CONFIRM_TARGETS'), `Space confirms the targets (${types.join(', ')})`);
    if (await has('#shoot-stage-continue')) {
      const n0 = (await sk()).n;
      await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur?.());
      await page.keyboard.press('Space');
      check((await sk()).n > n0, 'Space presses the paused resolution\'s Continue');
    }
    await page.screenshot({ path: join(out, `board-p7-shoot-keys${SFX}.png`), fullPage: true });
    // E: End Shooting Phase (the button the panel shows; a decision may need the dice to finish first)
    for (let i = 0; i < 20 && !(await has('#panel button[data-action-type="END_SHOOTING"]')); i++) {
      if (await has('#shoot-stage-fast')) await page.locator('#shoot-stage-fast').click();
      else await page.evaluate(() => { const { ui, F } = (window as any).__board; const w = F.pendingWindow(ui.session.state); if (w) ui.run(F.declineWindowAction(w)); });
      await new Promise((r) => setTimeout(r, 100));
    }
    if (await has('#panel button[data-action-type="END_SHOOTING"]')) {
      await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur?.());
      const n0 = (await sk()).n;
      await page.keyboard.press('e');
      await new Promise((r) => setTimeout(r, 200));
      const types2 = await page.evaluate((n: number) => (window as any).__board.session.history.slice(n).map((h: any) => h.action.type), n0);
      check(types2.includes('END_SHOOTING') || (await sk()).phase !== 8, `E ends the Shooting phase (${types2.join(', ') || 'no action'}; phase ${(await sk()).phase})`);
    } else check(false, 'END_SHOOTING never offered after the confirm');
  }

  // parity #8: objective labels, control-change flash, mission badges (Godot ObjectiveVisual.gd:180-211, 269-297, 323-383,
  // 385-461; Main._setup_objectives :5444-5466). Every objective carries its id and control state; a real drag puts
  // Trajann (M8, 6.8" off) on HOME 2 and End Movement's control check hands it to P1: the label turns to P1's army in
  // its border colour and the control circle flashes (red: P1 took it, as seen from the AI's side). TEST SETUP for the
  // badges only (not under test): an active A Tempting Target card and P2's HERE BE LOOT pick are written into the
  // state the way SecondaryMissionManager / FactionAbilityManager store them, then the board re-renders.
  {
    const OBJ = 'obj_home_2';
    const U = 'U_TRAJANN_A';
    await page.goto(`${url}?save=cus11e_c5_active&phase=7&seed=1&auto=0`);
    await page.waitForSelector('body[data-ready="1"]', { timeout: 60000 });
    await page.evaluate(() => { const { ui, F } = (window as any).__board; for (let i = 0; i < 6; i++) { const w = F.pendingWindow(ui.session.state); if (!w) return; ui.run(F.declineWindowAction(w)); } });
    const labels = (): Promise<any> => page.evaluate((o: string) => { const all = [...document.querySelectorAll('#board svg g.objective-labels')]; const g = document.querySelector(`#board svg g.objective-labels[data-objective="${o}"]`); const t = g?.querySelector('text.objective-control'); return { n: all.length, objs: document.querySelectorAll('#board svg circle.objective').length, text: g?.getAttribute('data-control-text'), fill: t?.getAttribute('fill'), id: g?.querySelector('text.objective-id')?.textContent, underUnits: !!g && (g.compareDocumentPosition(document.querySelector('#board svg g.units')!) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0, ctl: (window as any).__board.session.state.mission_manager?.objective_control_state?.[o] ?? 0, faction: (window as any).__board.session.state.factions?.['1']?.name }; }, OBJ);
    const l0 = await labels();
    check(l0.n === l0.objs && l0.n > 0, `parity #8: every objective is labelled (${l0.n}/${l0.objs})`);
    check(l0.id === 'HOME 2' && l0.underUnits, `parity #8: ${OBJ} shows its id "HOME 2" under the tokens (${l0.id})`);
    check(l0.ctl === 0 && (l0.text === 'Uncontrolled' || l0.text === 'CONTESTED'), `parity #8: before the move ${OBJ} reads "${l0.text}"`);
    // the drag: straight at the marker, far enough to end within 3" + 20 mm of it
    const step = await page.evaluate(([u, o]: [string, string]) => { const st = (window as any).__board.session.state; const m = st.units[u].models.find((q: any) => q.alive !== false); const ob = st.board.objectives.find((q: any) => q.id === o); const dx = ob.position.x - m.position.x; const dy = ob.position.y - m.position.y; const d = Math.hypot(dx, dy); const k = (d - 1.5 * 40) / d; return [Math.round(dx * k), Math.round(dy * k)]; }, [U, OBJ] as [string, string]);
    const a = await screenOf(U);
    const b = await screenOf(U, step[0], step[1]);
    await page.mouse.move(a.x, a.y);
    await page.mouse.down();
    await page.mouse.move(b.x, b.y, { steps: 12 });
    await page.mouse.up();
    if (await has('#panel button[data-action-type="CONFIRM_UNIT_MOVE"]')) await page.locator('#panel button[data-action-type="CONFIRM_UNIT_MOVE"]').first().click();
    const moved = await page.evaluate((u: string) => { const h = (window as any).__board.session.history; return h.some((x: any) => x.action.type === 'CONFIRM_UNIT_MOVE' && (x.action.actor_unit_id === u || x.action.unit_id === u)); }, U);
    check(moved, `parity #8: ${U} dragged onto ${OBJ} and the move confirmed`);
    await page.locator('#panel button[data-action-type="END_MOVEMENT"]').first().click();
    await page.waitForSelector(`#board svg g.objective-flashes g.objective-flash[data-objective="${OBJ}"]`, { timeout: 5000 }).catch(() => {});
    const fl = await page.evaluate((o: string) => { const f = document.querySelector(`#board svg g.objective-flash[data-objective="${o}"]`); return { on: !!f, color: f?.getAttribute('data-color'), from: f?.getAttribute('data-old-controller'), to: f?.getAttribute('data-new-controller'), underUnits: !!f && (f.compareDocumentPosition(document.querySelector('#board svg g.units')!) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0, data: document.querySelector('#board')!.getAttribute('data-objective-flash') }; }, OBJ);
    await page.screenshot({ path: join(out, `board-parity-8-objective-flash${SFX}.png`), fullPage: true });
    const l1 = await labels();
    check(l1.ctl === 1 && l1.text === l1.faction, `parity #8: End Movement gives ${OBJ} to P1: the label reads "${l1.text}" (${l1.faction})`);
    check(l1.fill === 'rgb(217,170,36)', `parity #8: in the Custodes border colour, font_color * modulate (${l1.fill})`);
    check(fl.on && fl.from === '0' && fl.to === '1' && fl.color === 'rgb(255,38,13)' && fl.underUnits, `parity #8: the control circle flashes (0 -> 1, ${fl.color}, ${fl.data})`);
    await new Promise((r) => setTimeout(r, 1300));
    check((await page.locator('#board svg g.objective-flashes').count()) === 0, 'parity #8: the flash is gone after 1 s (0.8 s pulses + 0.2 s fade)');
    // badges (test setup: the state as the managers write it), on NML 1: room below it on the board
    const BOBJ = 'obj_nml_1';
    await page.evaluate((o: string) => { const { ui } = (window as any).__board; const st = ui.session.state; st.secondary_missions = st.secondary_missions ?? {}; st.secondary_missions.player_state = st.secondary_missions.player_state ?? {}; const ps = st.secondary_missions.player_state; ps['2'] = { ...(ps['2'] ?? {}), active: [...(ps['2']?.active ?? []), { id: 'a_tempting_target', mission_data: { tempting_target_id: o } }] }; st.board.loot_objective = { '1': '', '2': o }; ui.render(); }, BOBJ);
    const badges = await page.evaluate((o: string) => { const g = document.querySelector(`#board svg g.objective-labels[data-objective="${o}"]`); return { tt: g?.querySelector('text.objective-tempting')?.textContent, loot: g?.querySelector('text.objective-loot')?.textContent, ttFill: g?.querySelector('text.objective-tempting')?.getAttribute('fill'), lootFill: g?.querySelector('text.objective-loot')?.getAttribute('fill') }; }, BOBJ);
    check(badges.tt === 'TEMPTING TARGET (P2)' && badges.ttFill === 'rgb(255,153,26)', `parity #8: Tempting Target badge (${badges.tt}, ${badges.ttFill})`);
    check(badges.loot === 'LOOT OBJECTIVE (P2)' && badges.lootFill === 'rgb(0,255,51)', `parity #8: LOOT OBJECTIVE badge (${badges.loot}, ${badges.lootFill})`);
    const clip = await page.evaluate((o: string) => { const svg = document.querySelector('#board svg') as SVGSVGElement; const ob = (window as any).__board.session.state.board.objectives.find((q: any) => q.id === o); const m = ((svg.querySelector('g.w40k-rot') as SVGGraphicsElement | null) ?? svg).getScreenCTM()!; const c = new DOMPoint(ob.position.x, ob.position.y).matrixTransform(m); const r = 240 * Math.hypot(m.a, m.b); return { x: Math.max(0, c.x - r), y: Math.max(0, c.y + window.scrollY - r), width: 2 * r, height: 2 * r }; }, BOBJ);
    await page.screenshot({ path: join(out, `board-parity-8-objective-badges${SFX}.png`), fullPage: true, clip });
  }

  // parity #9: name plate [alive/total], special-weapon dashes, model-type ring (Godot TokenVisual.gd:1724-1802,
  // 1526-1558, 1601-1693). On load: one plate per unit under its first alive model, the Lootas' Kustom Mega-blastas
  // and Spanner carry the four amber dashes, and the mixed-profile Ork mobs their model-type rings. A real END_SCORING
  // click raises the 03.03 coherency choice; one removal (ui.run: the board's removal prompt is Y3's) drops a model,
  // and its unit's plate counts one fewer.
  {
    await page.goto(`${url}?save=asym_orks_vs_custodes_postdeploy&phase=11&seed=1&auto=0`);
    await page.waitForSelector('body[data-ready="1"]', { timeout: 60000 });
    const tk = (): Promise<any> => page.evaluate(() => { const st = (window as any).__board.session.state; const plates = [...document.querySelectorAll('#board svg g.name-plate')]; const onBoard = Object.entries<any>(st.units).filter(([, u]) => !u.embarked_in && Number(u.status ?? 2) >= 2 && u.models.some((m: any) => m.alive !== false && m.position)).length; const byUnit: any = {}; for (const g of plates) byUnit[g.getAttribute('data-unit')!] = { model: g.getAttribute('data-model'), alive: Number(g.getAttribute('data-alive')), total: Number(g.getAttribute('data-total')), text: g.querySelector('text:last-of-type')?.textContent, fill: g.querySelector('text:last-of-type')?.getAttribute('fill') }; return { plates: plates.length, onBoard, byUnit, dashes: [...document.querySelectorAll('#board svg g.model[data-special-weapon="true"]')].map((g) => `${g.getAttribute('data-unit')}/${g.getAttribute('data-model')}`).sort(), rings: [...document.querySelectorAll('#board svg g.model[data-type-ring]')].map((g) => g.getAttribute('data-unit')), amber: document.querySelector('#board svg g.special-weapon path:last-child')?.getAttribute('stroke') }; });
    const t0 = await tk();
    check(t0.plates === t0.onBoard && t0.plates > 0, `parity #9: one name plate per unit on the board (${t0.plates}/${t0.onBoard})`);
    const lp = t0.byUnit.U_LOOTAS_A;
    check(!!lp && lp.model === 'm1' && /\[11\/11\]$/.test(lp.text) && lp.fill === 'rgb(153,179,77)', `parity #9: the Lootas plate "${lp?.text}" under m1 in the Ork accent colour (${lp?.fill})`);
    check(JSON.stringify(t0.dashes.filter((k: string) => k.startsWith('U_LOOTAS_A/'))) === JSON.stringify(['U_LOOTAS_A/m10', 'U_LOOTAS_A/m11', 'U_LOOTAS_A/m9']) && t0.amber === 'rgb(255,184,31)', `parity #9: amber dashes on the Lootas' special weapons (${t0.dashes.join(' ')})`);
    check(['U_LOOTAS_A', 'U_BOYZ_F', 'U_MEGANOBZ_L'].every((u) => t0.rings.includes(u)) && !t0.rings.some((u: string) => !/^U_(LOOTAS|BOYZ|MEGANOBZ)/.test(u)), `parity #9: model-type rings on the mixed-profile mobs only (${[...new Set(t0.rings)].join(', ')})`);
    const shot = await page.evaluate(() => { const svg = document.querySelector('#board svg') as SVGSVGElement; const ms = (window as any).__board.session.state.units.U_LOOTAS_A.models as any[]; const ctm = ((svg.querySelector('g.w40k-rot') as SVGGraphicsElement | null) ?? svg).getScreenCTM()!; const pts = ms.map((m) => new DOMPoint(m.position.x, m.position.y).matrixTransform(ctm)); const pad = 90 * Math.hypot(ctm.a, ctm.b); const x0 = Math.min(...pts.map((p) => p.x)) - pad; const x1 = Math.max(...pts.map((p) => p.x)) + pad; const y0 = Math.min(...pts.map((p) => p.y)) - pad; const y1 = Math.max(...pts.map((p) => p.y)) + pad; const b = svg.getBoundingClientRect(); const L = Math.max(b.left, x0); const T = Math.max(b.top, y0); return { x: L, y: T + window.scrollY, width: Math.min(b.right, x1) - L, height: Math.min(b.bottom, y1) - T }; });
    await page.screenshot({ path: join(out, `board-parity-9-token-markers${SFX}.png`), fullPage: true, clip: shot });
    await page.locator('#panel button[data-action-type="END_SCORING"]').click();
    await page.waitForSelector('#board svg g.coherency-warnings', { timeout: 10000 }).catch(() => {});
    const removed = await page.evaluate(() => { const { ui } = (window as any).__board; const e = ui.session.state.phase_state.scoring._coherency_removal_pending[0]; ui.run({ type: 'REMOVE_MODEL_FOR_COHERENCY', unit_id: e.unit_id, model_id: e.offenders[0] }); return { unit: e.unit_id, model: e.offenders[0] }; });
    const t1 = await tk();
    const b0 = t0.byUnit[removed.unit];
    const b1 = t1.byUnit[removed.unit];
    check(!!b0 && !!b1 && b1.alive === b0.alive - 1 && b1.total === b0.total && b1.text.endsWith(`[${b0.alive - 1}/${b0.total}]`), `parity #9: a model removed from ${removed.unit}: its plate counts ${b0?.alive}/${b0?.total} -> ${b1?.alive}/${b1?.total}`);
    check(removed.model !== b0.model || b1.model !== b0.model, `parity #9: the plate stays on (or moves to) the first model with wounds (${b0?.model} -> ${b1?.model}, removed ${removed.model})`);
    await page.screenshot({ path: join(out, `board-parity-9-plate-after-removal${SFX}.png`), fullPage: true });
  }

  // parity #10: AI turn visuals (Godot Main._on_ai_action_taken T7-52 :970-977 + AIUnitHighlight.gd, ShootingController.
  // _on_ai_shooting_visual T7-38 :2855-2899 + ShootingLineVisual.gd, Main._tween_token_to T-049 :15108-15120). The Orks
  // (seat 1) are the AI (&ai=1, the seat list the game app's vs AI sets); the AI's real decisions are carried out with
  // Suggest (K) + ✔ Accept. In Movement its unit gets the pulsing blue rings and its tokens slide; in Shooting its SHOOT
  // turns them red and, once the Custodes player has taken the saves (a real click), draws the red targeting line and
  // the result float (Godot emits ai_shooting_visual when the AI shot resolves, after the saves).
  {
    const AI = 1;
    const look = (): Promise<any> => page.evaluate(() => { const b = document.querySelector('#board')!; const h = (window as any).__board.session.history; const hl = document.querySelector('#board svg g.ai-highlight'); const shot = document.querySelector('#board svg g.ai-shots g.ai-shot line.core'); return { types: h.map((x: any) => x.recorded?.type ?? x.action.type), hl: b.getAttribute('data-ai-highlight'), hlColor: hl?.getAttribute('data-color'), rings: hl ? hl.querySelectorAll('g.ai-highlight-ring').length : 0, underUnits: !!hl && (hl.compareDocumentPosition(document.querySelector('#board svg g.units')!) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0, slides: Number(b.getAttribute('data-slides') ?? 0), slid: Number(b.getAttribute('data-slid') ?? 0), wraps: document.querySelectorAll('#board svg g.token-slide').length, shots: b.getAttribute('data-ai-shots'), shotStroke: shot?.getAttribute('stroke'), summary: document.querySelector('#board svg g.ai-shot-summary')?.getAttribute('data-text'), weapons: document.querySelector('#board svg g.ai-shot')?.getAttribute('data-weapons') }; });
    const accept = async (until: (s: any) => boolean, max = 10): Promise<any> => {
      let st: any = null;
      for (let i = 0; i < max; i++) {
        // the human seat's own windows are declined (setup, not under test)
        await page.evaluate((ai: number) => { const { ui, F } = (window as any).__board; for (let k = 0; k < 6; k++) { const w = F.pendingWindow(ui.session.state); if (!w || Number(w.player) === ai) return; ui.run(F.declineWindowAction(w)); } }, AI);
        // the human's saves against the AI's shot: a real click
        for (let k = 0; k < 4 && (await has('#panel button[data-action-type="ALLOCATE_SAVES"], #panel button[data-action-type="APPLY_SAVES"]')); k++) await page.locator('#panel button[data-action-type="ALLOCATE_SAVES"], #panel button[data-action-type="APPLY_SAVES"]').first().click();
        st = await look();
        if (until(st)) return st;
        await page.locator('#ai-suggest').click();
        await page.waitForFunction(() => { const b = document.querySelector('#ai-accept') as HTMLButtonElement | null; return !!b && !b.disabled; }, undefined, { timeout: 30000 }).catch(() => {});
        if (!(await has('#ai-accept:not([disabled])'))) continue;
        await page.locator('#ai-accept').click();
        await page.waitForFunction(() => !/thinking|carrying/i.test(document.querySelector('#ai-accept-status')?.textContent ?? ''), undefined, { timeout: 30000 }).catch(() => {});
        st = await look();
        if (until(st)) return st;
      }
      return st;
    };
    await page.goto(`${url}?save=ork11e_orks_active&phase=7&seed=1&auto=0&ai=${AI}`);
    await page.waitForSelector('body[data-ready="1"]', { timeout: 60000 });
    // g70 fixed #514 (Y6): a token sliding to its new place takes no presses while it slides (it is only drawn between
    // its old and new places; Godot picks by the state positions): a probe catches the first running slide's wrapper
    await page.evaluate(() => {
      const w0 = window as any;
      w0.__slideProbe = null;
      const tick = (): void => {
        const w = document.querySelector('#board svg g.token-slide[data-sliding="1"]');
        if (w && !w0.__slideProbe) {
          const r = (w.querySelector('g.model') ?? w).getBoundingClientRect();
          const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
          w0.__slideProbe = { pe: w.getAttribute('pointer-events'), hitInside: !!hit && w.contains(hit), hit: hit ? `${hit.tagName}.${hit.getAttribute('class') ?? ''}` : '', unit: w.querySelector('g.model')?.getAttribute('data-unit') ?? '' };
        }
        if (!w0.__slideProbe) requestAnimationFrame(tick);
      };
      tick();
    });
    const mv = await accept((x) => x.slides > 0 && !!x.hl);
    const probe = await page.evaluate(() => (window as any).__slideProbe);
    check(!!probe && probe.pe === 'none' && !probe.hitInside, `g70 #514: a sliding token (${probe?.unit}) takes no presses mid-slide (pointer-events ${probe?.pe}; a press at its drawn centre reaches ${probe?.hit || 'nothing'}, not the token)`);
    await new Promise((r) => setTimeout(r, 700));
    const after = await page.evaluate(() => [...document.querySelectorAll('#board svg g.token-slide')].map((w) => `${w.getAttribute('pointer-events') ?? ''}${(w as HTMLElement).dataset.sliding ?? ''}`).filter((x) => x !== '').length);
    check(after === 0, `g70 #514: once the slides end, every slid token takes presses again (${after} wrapper(s) still blocking)`);
    await page.screenshot({ path: join(out, `board-parity-10-ai-move${SFX}.png`), fullPage: true });
    check(!!mv && mv.hlColor === 'rgb(51,128,255)' && mv.rings > 0 && mv.underUnits, `parity #10: the AI's moving unit pulses blue under its tokens (${mv?.hl}, ${mv?.rings} rings; ${mv?.types?.slice(-3).join(',')})`);
    check(!!mv && mv.slides > 0 && mv.wraps === mv.slides, `parity #10: the AI's models slide to their new places (${mv?.slides} tokens)`);
    await page.goto(`${url}?save=ork11e_orks_active&phase=8&seed=1&auto=0&ai=${AI}`);
    await page.waitForSelector('body[data-ready="1"]', { timeout: 60000 });
    const sh = await accept((x) => !!x.shots, 14);
    await page.screenshot({ path: join(out, `board-parity-10-ai-shot${SFX}.png`), fullPage: true });
    check(!!sh && !!sh.shots && sh.shotStroke === 'rgb(255,38,26)' && !!sh.weapons, `parity #10: the AI's shot draws the red targeting line (${sh?.shots}: ${sh?.weapons}; ${sh?.types?.slice(-3).join(',')})`);
    check(!!sh && /^\d+ hits, \d+ wounds/.test(sh.summary ?? ''), `parity #10: the result float over the target ("${sh?.summary}")`);
    await new Promise((r) => setTimeout(r, 3300));
    check((await page.locator('#board svg g.ai-shots').count()) === 0, 'parity #10: the line and float are gone after 3.2 s (0.25 + 0.35 + 1.5 hold + 0.8 fade; the float 2.5 s)');
  }

  // parity #11 (row 53): the Strategic Reserves set-up band (Godot StrategicReservesZoneVisual.gd, Main.
  // _is_strategic_reserves_placement :3610-3626). R2 P2 Movement: picking the Deffkoptas in the reserves tray and their
  // Strategic Reserves rules (real clicks) shows the 6"-from-edge band (inset by the base radius) with P1's deployment
  // zone carved out in red before round 3; choosing Deep Strike rules instead shows no band.
  {
    const RU = 'U_DEFFKOPTAS_B';
    await page.goto(`${url}?live=reserves`);
    await page.waitForSelector('body[data-ready="1"]', { timeout: 60000 });
    check(!(await has('#board svg g.reserves-band')), 'parity #11: no reserves band before a unit is picked');
    await page.locator(`#reserves button[data-unit="${RU}"]`).click();
    const ds = await has('#reinforce #place-strategic-reserves');
    await page.locator(ds ? '#reinforce #place-strategic-reserves' : '#reinforce #place-reserve').click();
    const band = await page.evaluate(() => { const g = document.querySelector('#board svg g.reserves-band'); const st = (window as any).__board.session.state; return { on: !!g, banned: Number(g?.getAttribute('data-banned') ?? -1), round: st.meta.battle_round, labels: [...(g?.querySelectorAll('g.band-label text') ?? [])].map((t) => t.textContent), dash: g?.querySelector('path.band-line')?.getAttribute('stroke-dasharray'), green: g?.querySelector('path.band-line')?.getAttribute('stroke'), underUnits: !!g && (g.compareDocumentPosition(document.querySelector('#board svg g.units')!) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0 }; });
    check(band.on && band.underUnits && band.green === 'rgb(77,255,115)' && band.dash === '12 8', `parity #11: Strategic Reserves rules show the green 6" band under the tokens (${band.green}, dashes ${band.dash})`);
    check(band.round < 3 && band.banned > 0 && band.labels.includes("Opponent's DZ — barred until battle round 3") && band.labels.includes('Reserves: wholly within 6" of edge'), `parity #11: round ${band.round}: P1's deployment zone is carved out in red (${band.banned} slice(s); ${band.labels.join(' / ')})`);
    await page.screenshot({ path: join(out, `board-parity-11-reserves-band${SFX}.png`), fullPage: true });
    if (ds) {
      await page.locator('#reinforce button[data-ui="cancel-place"]').click();
      await page.locator(`#reserves button[data-unit="${RU}"]`).click();
      await page.locator('#reinforce #place-deep-strike').click();
      check(!(await has('#board svg g.reserves-band')), 'parity #11: Deep Strike rules: no band (only the exclusion bubbles)');
    }
  }

  // 03.03 Regaining Coherency (Godot CoherencyWarningVisual via ScoringController._spawn_coherency_markers): END_SCORING
  // with the Ork blobs out of their 9" envelope raises the removal choice, and every pending offender flashes red on the
  // board, ringed by its dashed 2" reach; each unit's most isolated model carries the OUT OF COHERENCY label. A removal
  // re-draws them; once coherent they are gone. (Save as Y3's coherency-removal test.)
  {
    await page.goto(`${url}?save=asym_orks_vs_custodes_postdeploy&phase=11&seed=1&auto=0`);
    await page.waitForSelector('body[data-ready="1"]', { timeout: 60000 });
    const cw = (): Promise<any> => page.evaluate(() => { const b = (window as any).__board; const sc = b.session.state.phase_state?.scoring ?? {}; const g = document.querySelector('#board svg g.coherency-warnings'); const pend = (sc._coherency_removal_pending ?? []) as any[]; return { awaiting: sc._awaiting_coherency_removal === true, offenders: pend.reduce((n: number, e: any) => n + e.offenders.length, 0), units: pend.length, drawn: g ? g.querySelectorAll('g.coherency-warning').length : 0, primary: g ? g.querySelectorAll('g.coherency-warning.primary').length : 0, labels: g ? g.querySelectorAll('text.label').length : 0, afterTokens: !!g && [...document.querySelectorAll('#board svg g.unit')].every((u) => (u.compareDocumentPosition(g) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0) }; });
    const c0 = await cw();
    check(!c0.awaiting && c0.drawn === 0, 'coherency: no markers before the end of the turn');
    if (await has('#panel button[data-action-type="END_SCORING"]')) await page.locator('#panel button[data-action-type="END_SCORING"]').click();
    else await page.evaluate(() => (window as any).__board.ui.run({ type: 'END_SCORING' }));
    await page.waitForSelector('#board svg g.coherency-warnings', { timeout: 10000 }).catch(() => {});
    const c1 = await cw();
    check(c1.awaiting && c1.drawn === c1.offenders && c1.drawn > 0, `coherency: END_SCORING draws a marker on every offender (${c1.drawn}/${c1.offenders})`);
    check(c1.primary === c1.units && c1.labels === c1.units, `coherency: one loud, labelled marker per unit (${c1.primary} primary, ${c1.labels} labels, ${c1.units} units)`);
    check(c1.afterTokens, 'coherency: drawn above the tokens');
    const ring = await page.evaluate(() => { const r = document.querySelector('#board svg g.coherency-warning.primary circle.ring'); const reach = document.querySelector('#board svg g.coherency-warning.primary circle.reach'); return { stroke: r?.getAttribute('stroke'), flash: r?.querySelector('animate')?.getAttribute('dur'), dash: reach?.getAttribute('stroke-dasharray')?.split(' ')[0] }; });
    check(ring.stroke === 'rgb(242,41,41)' && ring.flash === '0.45s' && ring.dash === '10', `coherency: Godot's red, 2.2 Hz flash, 10 px dashes (${JSON.stringify(ring)})`);
    await page.screenshot({ path: join(out, `board-p7-coherency-warning${SFX}.png`), fullPage: true });
    // one removal re-draws the markers (sent with ui.run: the board's 03.03 prompt buttons arrive with Y3's prompt work)
    await page.evaluate(() => { const { ui } = (window as any).__board; const e = ui.session.state.phase_state.scoring._coherency_removal_pending[0]; ui.run({ type: 'REMOVE_MODEL_FOR_COHERENCY', unit_id: e.unit_id, model_id: e.offenders[0] }); });
    const c2 = await cw();
    check(c2.drawn === c2.offenders && c2.offenders !== c1.offenders, `coherency: a removal re-draws them (${c1.offenders} -> ${c2.offenders})`);
    await page.evaluate(() => { const { ui } = (window as any).__board; for (let i = 0; i < 400; i++) { const sc = ui.session.state.phase_state?.scoring ?? {}; if (sc._awaiting_coherency_removal !== true) return; const e = sc._coherency_removal_pending[0]; ui.run({ type: 'REMOVE_MODEL_FOR_COHERENCY', unit_id: e.unit_id, model_id: e.offenders[0] }); } });
    const c3 = await cw();
    check(!c3.awaiting && c3.drawn === 0, 'coherency: once coherent the markers are gone');
  }

  // Codex: Adeptus Custodes MARTIAL KA'TAH readied badge (TokenVisual._draw_katah_readied_indicator; Godot scenario
  // cus11e_katah_readied_marker): loading the Command-phase save readies the 9 Martial Ka'tah units, and every live
  // model of each carries the gold K diamond, no Ork model does; CONSERVAI (a real click on the command_phase_main card)
  // spends the Custodian Guard's readied state, so its badges go while the Shield-Captain keeps its own.
  {
    await page.goto(`${url}?save=cus11e_c3_custodes_active&seed=1&auto=0`);
    await page.waitForSelector('body[data-ready="1"]', { timeout: 60000 });
    const kb = (): Promise<any> => page.evaluate(() => {
      const st = (window as any).__board.session.state;
      const byUnit: { [u: string]: { tokens: number; badges: number } } = {};
      for (const g of document.querySelectorAll('#board svg g.unit g.model:not(.dead)')) {
        const u = g.getAttribute('data-unit') ?? '';
        byUnit[u] ??= { tokens: 0, badges: 0 };
        byUnit[u].tokens++;
        if (g.getAttribute('data-katah-readied') === 'true' && g.querySelector('g.katah-readied polygon') && g.querySelector('g.katah-readied text')?.textContent === 'K') byUnit[u].badges++;
      }
      const readied = Object.keys(st.units).filter((u) => st.units[u].flags?.cus11e_readied === true);
      const orkBadges = Object.entries(byUnit).filter(([u]) => Number(st.units[u].owner) === 2).reduce((n, [, v]) => n + v.badges, 0);
      const full = readied.filter((u) => byUnit[u] && byUnit[u].badges === byUnit[u].tokens && byUnit[u].tokens > 0);
      const stray = Object.entries(byUnit).filter(([u, v]) => v.badges > 0 && !readied.includes(u)).map(([u]) => u);
      return { readied, full, orkBadges, stray, cg: byUnit.U_CUSTODIAN_GUARD_B ?? null, sc: byUnit.U_SHIELD_CAPTAIN_A ?? null };
    });
    const k0 = await kb();
    check(k0.readied.length === 9 && k0.full.length === 9 && k0.orkBadges === 0 && k0.stray.length === 0, `ka'tah: a gold K badge on every model of the ${k0.full.length}/${k0.readied.length} readied units, none on Orks (${k0.orkBadges}) or elsewhere (${k0.stray.join(',')})`);
    await page.screenshot({ path: join(out, `board-p7-katah-readied${SFX}.png`), fullPage: true });
    // End Command Phase -> the command_phase_main window -> CONSERVAI on the Custodian Guard
    for (let i = 0; i < 6 && !(await has('#window button[data-ui="use-window"][data-stratagem*="conservai"]')); i++) {
      if (await has('#panel button[data-action-type="END_COMMAND"]')) await page.locator('#panel button[data-action-type="END_COMMAND"]').first().click();
      else break;
    }
    const card = page.locator('#window button[data-ui="use-window"][data-stratagem*="conservai"][data-target="U_CUSTODIAN_GUARD_B"]');
    if ((await card.count()) > 0) {
      await card.first().click();
      const k1 = await kb();
      const flag = await page.evaluate(() => (window as any).__board.session.state.units.U_CUSTODIAN_GUARD_B.flags);
      check(flag.cus11e_katah_conservai === true && flag.cus11e_readied !== true, 'ka\'tah: CONSERVAI spent the Custodian Guard\'s readied state');
      check(k1.cg && k1.cg.tokens === 3 && k1.cg.badges === 0 && k1.sc && k1.sc.badges === 1, `ka'tah: the Custodian Guard's badges are gone (${JSON.stringify(k1.cg)}), the Shield-Captain keeps its own (${JSON.stringify(k1.sc)})`);
      await page.screenshot({ path: join(out, `board-p7-katah-conservai${SFX}.png`), fullPage: true });
    } else check(false, 'ka\'tah: no CONSERVAI card for U_CUSTODIAN_GUARD_B after End Command Phase');
  }

  // Unit-state outlines carried by the board SVG itself (the game app had no CSS for them, only this demo page) and
  // TokenVisual._draw_battle_shock_indicator: the demo page's own rules are switched off here, so what shows is the
  // board's. Save audit_383_battleshock_shoot: the Contemptor-Achillus Dreadnought is battle-shocked.
  {
    await page.goto(`${url}?save=audit_383_battleshock_shoot&seed=1&auto=0`);
    await page.waitForSelector('body[data-ready="1"]', { timeout: 60000 });
    // the host page's rules off (the game app has none): only the SVG's <style> may style the tokens
    await page.evaluate(() => { for (const st of document.querySelectorAll('head style')) st.textContent = (st.textContent ?? '').replace(/#board svg g\.unit[^}]*\}/g, '').replace(/#board svg circle\.objective\.window-target[^}]*\}/g, ''); });
    const shocked = await page.evaluate(() => { const st = (window as any).__board.session.state; return Object.keys(st.units).filter((u) => st.units[u].flags?.battle_shocked === true); });
    const bs = await page.evaluate((ids: string[]) => ids.map((u) => { const ms = [...document.querySelectorAll(`#board svg g.unit[data-unit="${u}"] g.model:not(.dead)`)]; return { u, models: ms.length, marked: ms.filter((m) => m.querySelector('g.battle-shock circle') && m.querySelector('g.battle-shock text')?.textContent === '!').length }; }), shocked);
    const stray = await page.evaluate(() => [...document.querySelectorAll('#board svg g.battle-shock')].map((g) => g.closest('g.unit')?.getAttribute('data-unit') ?? '').filter((u) => (window as any).__board.session.state.units[u]?.flags?.battle_shocked !== true).length);
    check(shocked.includes('U_CONTEMPTOR-ACHILLUS_DREADNOUGHT_H') && bs.every((b) => b.models > 0 && b.marked === b.models) && stray === 0, `battle-shock: red ring + "!" on every model of ${bs.map((b) => `${b.u} ${b.marked}/${b.models}`).join(', ')}; none elsewhere (${stray})`);
    // select a unit for real: the outline comes from the SVG's own style
    const own = await page.evaluate(() => { const st = (window as any).__board.session.state; const me = Number(st.meta.active_player); return Object.keys(st.units).find((u) => Number(st.units[u].owner) === me && document.querySelector(`#board svg g.unit[data-unit="${u}"] g.model:not(.dead)`)) ?? ''; });
    await clickUnit(own);
    const sel = await page.evaluate((u: string) => { const sh = document.querySelector(`#board svg g.unit.selected[data-unit="${u}"] .model > :first-child`); const cs = sh ? getComputedStyle(sh) : null; return { cls: !!sh, stroke: cs?.stroke ?? '', width: cs?.strokeWidth ?? '', style: !!document.querySelector('#board svg > style') }; }, own);
    const want = await page.evaluate((u: string) => (document.querySelector(`#board svg g.unit[data-unit="${u}"]`) as SVGElement | null)?.style.getPropertyValue('--w40k-sel').replace(/,/g, ', ') ?? '', own);
    check(sel.cls && sel.style && sel.stroke === want && want.startsWith('rgb(') && sel.width === '6px', `state outlines: the selected ${own} is outlined in its army's selection colour by the board's own style (${sel.stroke} ${sel.width})`);
    const can = await page.evaluate(() => { const sh = document.querySelector('#board svg g.unit.can-act:not(.selected) .model > :first-child'); return sh ? `${getComputedStyle(sh).stroke} ${getComputedStyle(sh).strokeWidth}` : 'none'; });
    check(can === 'rgb(255, 255, 255) 4px' || can === 'none', `state outlines: units that can act are outlined white (${can})`);
    await page.screenshot({ path: join(out, `board-p7-battle-shock${SFX}.png`), fullPage: true });
  }

  // parity #13 (cosmetic) on the same save, as loaded (its legacy layout keeps its walls): #33 TerrainVisual's wall
  // lines (TerrainVisual.gd:247-268), #4 the T15 silhouettes, #29 the grass surface (BoardUI's default)
  {
    const w = await page.evaluate(() => {
      const st = (window as any).__board.session.state;
      const want = (st.board?.terrain_features ?? []).flatMap((t: any) => (t.walls ?? []).map((x: any) => String(x.type ?? 'solid')));
      const lines = [...document.querySelectorAll('#board svg g.terrain g.walls line.wall')];
      const styles = [...new Set(lines.map((l) => { const c = getComputedStyle(l); return `${l.getAttribute('data-wall')}:${c.stroke}/${c.strokeOpacity}/${c.strokeWidth}`; }))].sort();
      const live = document.querySelectorAll('#board svg g.model:not(.dead)').length;
      const glyphs = document.querySelectorAll('#board svg g.model:not(.dead) use.silhouette').length;
      const grass = document.querySelector('#board svg rect.battlefield')?.getAttribute('data-surface') ?? '';
      (lines[0] as Element | undefined)?.scrollIntoView({ block: 'center', inline: 'center' });
      return { want, got: lines.map((l) => l.getAttribute('data-wall')), styles, live, glyphs, grass };
    });
    const WANT: { [k: string]: string } = { solid: 'rgb(64, 64, 56)/1/6px', window: 'rgb(102, 128, 153)/0.8/4px', door: 'rgb(115, 89, 51)/0.9/5px' };
    check(w.want.length > 0 && JSON.stringify(w.got) === JSON.stringify(w.want), `parity #33: every terrain wall of the save is drawn (${w.got.length}/${w.want.length}: ${[...new Set(w.got)].join(', ')})`);
    check(w.styles.length > 0 && w.styles.every((x: string) => WANT[x.split(':')[0]] === x.split(':')[1]), `parity #33: TerrainVisual's wall colours and widths (${w.styles.join(' | ')})`);
    check(w.live > 0 && w.glyphs === w.live && w.grass === 'grass', `parity #4 / #29: ${w.glyphs}/${w.live} tokens carry their silhouette, on the grass (${w.grass})`);
    await page.screenshot({ path: join(out, `board-p13-walls${SFX}.png`) });
  }

  // P5.2: the Scout move as a whole-unit drag (ScoutController; ScoutPhase BEGIN_SCOUT_MOVE / SET_SCOUT_MODEL_DEST /
  // CONFIRM_SCOUT_MOVE). Save asym_orks_vs_custodes_postdeploy in the Scout phase; TEST SETUP (as Godot's
  // scout_confirm_persists_to_state): U_WITCHSEEKERS_C gains Scouts 6".
  {
    const SU = 'U_WITCHSEEKERS_C';
    await page.goto(`${url}?save=asym_orks_vs_custodes_postdeploy&phase=4&scouts=${SU}:6&seed=1&auto=0`);
    await page.waitForSelector('body[data-ready="1"]', { timeout: 60000 });
    const pre = await page.evaluate((u: string) => {
      const { ui } = (window as any).__board;
      const st = ui.session.state;
      return { phase: Number(st.meta.phase), active: Number(st.meta.active_player), owner: Number(st.units[u].owner), begin: ui.session.validate({ type: 'BEGIN_SCOUT_MOVE', unit_id: u }).valid, pos: st.units[u].models.filter((m: any) => m.alive !== false).map((m: any) => ({ ...m.position })) };
    }, SU);
    check(pre.phase === 4 && pre.active === pre.owner && pre.begin, `scout: the Scout phase offers ${SU} its Scout move (phase ${pre.phase}, P${pre.active})`);
    // the drag: a 3" step the phase takes (the first of a few directions that stays on the table, > 8" from the enemy)
    const step = await page.evaluate((u: string) => {
      const { ui, F } = (window as any).__board;
      for (const [dx, dy] of [[0, 120], [0, -120], [120, 0], [-120, 0], [85, 85], [-85, 85]]) if (ui.session.trial(F.scoutMoveActions(ui.session.state, u, dx, dy, true)).valid) return { dx, dy };
      return null;
    }, SU);
    if (step) await drag(SU, step.dx, step.dy, async () => {
      const hint = await page.evaluate(() => document.querySelector('#board svg g.ghost')?.getAttribute('data-valid') ?? '');
      check(hint === 'true', `scout: the drag's ghost is valid while held (${hint})`);
    });
    await new Promise((r) => setTimeout(r, 300));
    const post = await page.evaluate((u: string) => {
      const s = (window as any).__board.session;
      return { types: s.history.map((h: any) => h.action.type), pos: s.state.units[u].models.filter((m: any) => m.alive !== false).map((m: any) => ({ ...m.position })), done: (s.state.phase_state?.scout?.scout_units_completed ?? []).includes(u) };
    }, SU);
    const moved = step !== null && post.pos.every((p: any, i: number) => Math.abs(p.x - pre.pos[i].x - step.dx) < 2 && Math.abs(p.y - pre.pos[i].y - step.dy) < 2);
    check(moved && post.types.includes('BEGIN_SCOUT_MOVE') && post.types.filter((t: string) => t === 'SET_SCOUT_MODEL_DEST').length === pre.pos.length && post.types[post.types.length - 1] === 'CONFIRM_SCOUT_MOVE' && post.done,
      `scout: the drop sends BEGIN_SCOUT_MOVE + ${pre.pos.length} SET_SCOUT_MODEL_DEST + CONFIRM_SCOUT_MOVE; every model moved by the drag (${step ? `${step.dx},${step.dy}` : 'none'}) and the unit has scouted`);
    await page.screenshot({ path: join(out, `board-p52-scout${SFX}.png`) });
  }

  // Godot transport_deploy_shows_embarked_units (Main._append_transport_content_rows): an undeployed transport's row in
  // the deployment list carries "⤷ Carrying:" and a row per embarked unit. Save audit_374_kunnin; TEST SETUP as the
  // scenario: the Battlewagon back to UNDEPLOYED, its owner active, in DEPLOYMENT.
  {
    await page.goto(`${url}?save=audit_374_kunnin&phase=1&undeploy=U_BATTLEWAGON_G&seed=1&auto=0`);
    await page.waitForSelector('body[data-ready="1"]', { timeout: 60000 });
    const c = await page.evaluate(() => {
      const row = document.querySelector('#offboard-units button[data-unit="U_BATTLEWAGON_G"]');
      const car = document.querySelector('#offboard-units .carrying[data-transport="U_BATTLEWAGON_G"]');
      return { row: !!row, head: car?.querySelector('.hint')?.textContent ?? '', lines: [...(car?.querySelectorAll('.carrying-line') ?? [])].map((l) => l.textContent ?? ''), after: !!row && !!car && row.nextElementSibling === car };
    });
    check(c.row && c.after && c.head === '⤷ Carrying:' && JSON.stringify(c.lines) === JSON.stringify(['• Kommandos (10 models)']), `deployment list: the undeployed Battlewagon's row carries "${c.head}" ${c.lines.join(' ')}`);
    await page.screenshot({ path: join(out, `board-p5-transport-carrying${SFX}.png`), fullPage: true });
    // Z2 gap sweep row 71 (Main.update_deployment_zone_visibility): in Deployment the active player's zone is bright, the
    // opponent's dimmed, and Z changes nothing (_toggle_deployment_zones: "always visible during deployment")
    const looks = () => page.evaluate(() => {
      const ap = Number((window as any).__board.session.state.meta.active_player);
      const z = [...document.querySelectorAll('#board svg polygon.zone')].map((p) => ({ p: Number(p.getAttribute('data-player')), look: p.getAttribute('data-look') ?? '', shown: getComputedStyle(p).display !== 'none' }));
      return { ap, z };
    });
    const d0 = await looks();
    check(d0.z.length === 2 && d0.z.every((z) => z.shown && z.look === (z.p === d0.ap ? 'active' : 'dimmed')), `row 71: in Deployment P${d0.ap}'s zone is active, the other dimmed (${JSON.stringify(d0.z)})`);
    await page.keyboard.press('z');
    const d1 = await looks();
    check(JSON.stringify(d1) === JSON.stringify(d0), `row 71: Z in Deployment leaves the zones as they are`);
  }

  // Z2 gap sweep rows 70 / 71 (Main.gd:7424 toggle_unit_labels N, 12358 _toggle_deployment_zones Z): after deployment
  // the zones are hidden until Z shows them (toast), Z again hides them; N hides / shows the unit name plates.
  {
    await page.goto(`${url}?live=r3-fight&auto=0`);
    await page.waitForSelector('body[data-ready="1"]', { timeout: 60000 });
    const view = () => page.evaluate(() => ({
      zones: [...document.querySelectorAll('#board svg polygon.zone')].map((p) => `${p.getAttribute('data-look')}:${getComputedStyle(p).display !== 'none'}`).join(','),
      plates: document.querySelectorAll('#board svg g.labels > *').length,
      objLabels: document.querySelectorAll('#board svg g.objective-labels').length,
      toast: (() => { const t = document.querySelector<HTMLElement>('#board-toast'); return t && !t.hidden ? t.textContent ?? '' : ''; })(),
    }));
    const v0 = await view();
    check(v0.zones === 'hidden:false,hidden:false', `row 71: in the Fight phase both zones are hidden (${v0.zones})`);
    await page.keyboard.press('z');
    const v1 = await view();
    check(v1.zones === 'active:true,active:true' && v1.toast === 'Deployment zones shown (Z to hide)', `row 71: Z shows both zones with the toast (${v1.zones}; "${v1.toast}")`);
    await page.screenshot({ path: join(out, `board-z-zones-shown${SFX}.png`), fullPage: !PHONE });
    await page.keyboard.press('z');
    const v2 = await view();
    check(v2.zones === 'hidden:false,hidden:false' && v2.toast === 'Deployment zones hidden (Z to show)', `row 71: Z again hides them (${v2.zones}; "${v2.toast}")`);
    check(v0.plates > 0, `row 70: name plates drawn by default (${v0.plates})`);
    await page.keyboard.press('n');
    const v3 = await view();
    check(v3.plates === 0 && v3.objLabels === v0.objLabels && v0.objLabels > 0, `row 70: N hides the unit name plates (${v3.plates} left), the objective labels stay (${v3.objLabels})`);
    await page.screenshot({ path: join(out, `board-n-labels-hidden${SFX}.png`), fullPage: !PHONE });
    await page.keyboard.press('n');
    const v4 = await view();
    check(v4.plates === v0.plates, `row 70: N again shows them (${v4.plates})`);
  }

  // Z2 gap sweep row 89 (PlayerTurnBorder): a screen-edge frame in the active player's faction border colour; a turn
  // swap flashes it. r3-fight: P1 (Custodes: Color(0.85, 0.7, 0.2)); END_FIGHT .. the next turn gives P2 (Orks: (0.2, 0.5, 0.15)).
  {
    const tb = async (): Promise<{ player: string; color: string; flash: string; shadow: string }> => page.evaluate(() => { const el = document.querySelector<HTMLElement>('#turn-border'); return { player: el?.dataset.player ?? '', color: el?.dataset.color ?? '', flash: el?.dataset.flash ?? '', shadow: el ? getComputedStyle(el).boxShadow : '' }; });
    const b0 = await tb();
    const fac = await page.evaluate(() => { const s = (window as any).__board.session.state; return { ap: Number(s.meta.active_player), f1: String(s.factions?.['1']?.name ?? ''), f2: String(s.factions?.['2']?.name ?? '') }; });
    // FactionPalettes.get_player_border_color: custodes (0.85, 0.7, 0.2), orks (0.2, 0.5, 0.15), else per seat
    const rgb = (name: string, p: number): string => { const c = /custode/i.test(name) ? [0.85, 0.7, 0.2] : /ork/i.test(name) ? [0.2, 0.5, 0.15] : p === 1 ? [0.83, 0.59, 0.38] : [0.85, 0.8, 0.65]; return `rgb(${c.map((v) => Math.round(v * 255)).join(',')})`; };
    check(b0.player === String(fac.ap) && b0.color === rgb(fac.ap === 1 ? fac.f1 : fac.f2, fac.ap) && /6px/.test(b0.shadow) && b0.flash === '', `row 89: the edge frame is P${fac.ap}'s colour ${b0.color} (${fac.ap === 1 ? fac.f1 : fac.f2}), 6 px, no flash at load`);
    // the next turn: the active player changes -> flash (END_FIGHT, then the scoring / command steps as offered)
    const swapped = await page.evaluate(() => {
      const { ui, F } = (window as any).__board;
      const ap0 = Number(ui.session.state.meta.active_player);
      for (let i = 0; i < 40 && Number(ui.session.state.meta.active_player) === ap0; i++) {
        const w = F.pendingWindow(ui.session.state);
        if (w) { ui.run(F.declineWindowAction(w)); continue; }
        const acts = ui.available().actions as any[];
        const end = acts.find((a) => /^END_|^CONFIRM_FIRST_TURN|^SKIP_/.test(String(a.type)));
        if (!end) break;
        ui.run(F.asDispatchable(end) ?? end);
      }
      return Number(ui.session.state.meta.active_player) !== ap0;
    });
    const b1 = await tb();
    check(swapped && b1.player !== b0.player && b1.flash === '1' && b1.color !== b0.color, `row 89: the turn swap recolours the frame (${b0.color} -> ${b1.color}) and flashes it`);
    await page.screenshot({ path: join(out, `board-row89-turn-border${SFX}.png`), fullPage: false });
  }
  // Z2 gap sweep row 93 (CommandController._begin_board_pick: a mission prompt's "Pick on board"): the board banner,
  // a click on a wrong unit says so, a click on an eligible one picks it and ends the pick (single); objectives too;
  // Esc cancels. Driven through the host API with real clicks.
  {
    const pickAt = async (sel: string): Promise<void> => {
      const p = await page.evaluate((q: string) => { const g = document.querySelector(q)!; g.scrollIntoView({ block: 'center', inline: 'center' }); const r = g.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; }, sel);
      if (PHONE) await page.touchscreen.tap(p.x, p.y);
      else {
        await page.mouse.move(p.x, p.y);
        await page.mouse.down();
        await page.mouse.up();
      }
    };
    const arm = (kind: string, eligible: string[], multi = false): Promise<void> => page.evaluate(([k, el, m]: [string, string[], boolean]) => { const w = window as any; w.__picked = []; w.__ended = []; w.__board.ui.beginBoardPick({ kind: k, prompt: 'Pick a target on the board', eligible: el, multi: m, onPick: (id: string) => { w.__picked.push(id); return m ? `${w.__picked.length} picked` : undefined; }, onEnd: (c: boolean) => w.__ended.push(c) }); }, [kind, eligible, multi] as [string, string[], boolean]);
    const st = async (): Promise<{ banner: string; picked: string[]; ended: boolean[]; sel: string }> => page.evaluate(() => ({ banner: document.querySelector('#board-pick-text')?.textContent ?? '', picked: (window as any).__picked, ended: (window as any).__ended, sel: (window as any).__board.ui.selected }));
    await arm('unit', ['U_WAZDAKKA_GUTSMEK_A']);
    const s0 = await st();
    check(s0.banner === 'Pick a target on the board', `row 93: the pick banner ("${s0.banner}")`);
    await pickAt('#board svg g.unit[data-unit="U_DEFFKILLA_WARTRIKE_A"] g.model');
    const s1 = await st();
    check(s1.banner.startsWith("That isn't a valid target") && s1.picked.length === 0, `row 93: a click on a unit that is not eligible says so ("${s1.banner}")`);
    await pickAt('#board svg g.unit[data-unit="U_WAZDAKKA_GUTSMEK_A"] g.model');
    const s2 = await st();
    check(JSON.stringify(s2.picked) === '["U_WAZDAKKA_GUTSMEK_A"]' && JSON.stringify(s2.ended) === '[false]' && (await page.locator('#board-pick-banner').count()) === 0, `row 93: a click on the eligible unit picks it and ends the pick (${JSON.stringify(s2)})`);
    // armed first (every objective eligible), so the pick banner is already up; then an objective whose marker is the
    // topmost thing at its centre once scrolled to (an edge marker can sit under the phone's panel or the banner, e.g.
    // with the view turned 270°: C1)
    const allObj: string[] = await page.evaluate(() => [...new Set([...document.querySelectorAll('#board svg circle.objective[data-objective]')].map((c) => c.getAttribute('data-objective') ?? ''))].filter((x) => x !== ''));
    await arm('objective', allObj, true);
    const obj = await page.evaluate(() => {
      // nearest the board centre first (the phone's banners / sheets sit at the edges)
      const svg = document.querySelector('#board svg') as SVGSVGElement;
      const vb = svg.viewBox.baseVal;
      const marks = [...document.querySelectorAll<SVGCircleElement>('#board svg circle.objective[data-objective]')].sort((a, b) => Math.hypot(a.cx.baseVal.value - vb.width / 2, a.cy.baseVal.value - vb.height / 2) - Math.hypot(b.cx.baseVal.value - vb.width / 2, b.cy.baseVal.value - vb.height / 2));
      for (const g of marks) {
        g.scrollIntoView({ block: 'center', inline: 'center' });
        const r = g.getBoundingClientRect();
        const id = g.getAttribute('data-objective') ?? '';
        const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
        if (id && hit?.closest('[data-objective]')?.getAttribute('data-objective') === id && !hit.closest('g.unit')) return id;
      }
      return '';
    });
    const hitAt = await page.evaluate((o: string) => { const g = document.querySelector(`#board svg circle.objective[data-objective="${o}"]`)!; g.scrollIntoView({ block: 'center', inline: 'center' }); const r = g.getBoundingClientRect(); const h = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2); return `${h?.tagName}${h?.id ? '#' + h.id : ''}.${h?.getAttribute('class') ?? ''}`; }, obj);
    await pickAt(`#board svg circle.objective[data-objective="${obj}"]`);
    const s3 = await st();
    check(JSON.stringify(s3.picked) === JSON.stringify([obj]) && s3.banner === 'Pick a target on the board  —  1 picked' && s3.ended.length === 0, `row 93: a multi pick of objective ${obj} keeps going with the status ("${s3.banner}"; tap hit ${hitAt})`);
    await page.screenshot({ path: join(out, `board-row93-board-pick${SFX}.png`), fullPage: false });
    await page.locator('#board-pick-banner button[data-bp="done"]').click();
    check(JSON.stringify((await st()).ended) === '[false]', 'row 93: Done ends the multi pick');
    if (PHONE) {
      // a finger a little beside a marker still means the objective, also with a unit's models around it (the nearest
      // model used to take the tap: "That isn't a valid target")
      const near = await page.evaluate((id: string) => {
        const m = document.querySelector(`#board svg circle.objective[data-objective="${id}"]`)!.getBoundingClientRect();
        const c = { x: m.x + m.width / 2, y: m.y + m.height / 2 };
        const d = [...document.querySelectorAll('#board svg g.unit g.model')].map((e) => { const r = e.getBoundingClientRect(); return { x: r.x + r.width / 2 - c.x, y: r.y + r.height / 2 - c.y }; }).sort((p, q) => Math.hypot(p.x, p.y) - Math.hypot(q.x, q.y))[0];
        const l = Math.hypot(d.x, d.y) || 1;
        const off = m.width / 2 + 6;
        return { x: c.x + (d.x / l) * off, y: c.y + (d.y / l) * off, model: Math.round(l) };
      }, obj);
      await arm('objective', allObj, true);
      await page.touchscreen.tap(near.x, near.y);
      const s4 = await st();
      check(JSON.stringify(s4.picked) === JSON.stringify([obj]), `row 93 (phone): a tap 6 px off the marker of ${obj}, towards the nearest model (${near.model} px away), picks the objective (${JSON.stringify(s4.picked)} "${s4.banner}")`);
      await page.locator('#board-pick-banner button[data-bp="done"]').click();
      // a token still sliding (g70 #514: no presses) is not picked by a near tap either; once it stands, it is
      const slid = await page.evaluate(() => {
        const all = [...document.querySelectorAll('#board svg g.unit g.model')].map((e) => { const r = e.getBoundingClientRect(); return { e, u: e.closest('g.unit')!.getAttribute('data-unit') ?? '', x: r.x + r.width / 2, y: r.y + r.height / 2, r: Math.max(r.width, r.height) / 2 }; });
        const lone = all.find((m) => all.every((o) => o === m || Math.hypot(o.x - m.x, o.y - m.y) - o.r > 40) && m.y > 150 && m.y < innerHeight - 150 && (document.elementFromPoint(m.x, m.y)?.closest('g.model') === m.e));
        if (!lone) return null;
        const w = document.createElementNS('http://www.w3.org/2000/svg', 'g');
        w.setAttribute('class', 'token-slide');
        w.setAttribute('pointer-events', 'none');
        w.dataset.sliding = '1';
        lone.e.replaceWith(w);
        w.appendChild(lone.e);
        return { u: lone.u, x: lone.x, y: lone.y };
      });
      if (slid) {
        await arm('unit', [], true);
        await page.touchscreen.tap(slid.x, slid.y);
        const during = (await st()).picked;
        await page.evaluate(() => { const w = document.querySelector<SVGElement>('#board svg g.token-slide[data-sliding]'); w?.removeAttribute('pointer-events'); if (w) delete w.dataset.sliding; });
        await page.touchscreen.tap(slid.x, slid.y);
        const then = (await st()).picked;
        check(during.length === 0 && JSON.stringify(then) === JSON.stringify([slid.u]), `row 93 (phone): a tap on a token still sliding does not pick ${slid.u}, and does once it stands (${JSON.stringify(during)} then ${JSON.stringify(then)})`);
        await page.locator('#board-pick-banner button[data-bp="done"]').click();
      } else check(false, 'row 93 (phone): a lone model to tap while it slides');
    }
    await arm('unit', []);
    await page.keyboard.press('Escape');
    check(JSON.stringify((await st()).ended) === '[true]' && (await page.locator('#board-pick-banner').count()) === 0, 'row 93: Esc cancels the pick');
  }

  // Z2 gap sweep row 83 (LeftRosterStrip, Godot live: B shows a card per unit, "Name (models)"): B toggles the strip; a
  // click on a card frames that unit (fit_view_to_selection), a double-click opens its datasheet; units that acted this
  // phase are dimmed (T09). Desktop (a key; Godot's phone toolbar has no roster button).
  if (!PHONE) {
    // row 75 (KeybindingManager.set_binding): rebound to O, B stops and O toggles the strip; Godot's defaults back after
    await page.evaluate(() => (window as any).__board.ui.setBindings([{ id: 'toggle_roster_strip', name: 'Toggle Roster Strip', category: 'Panels & Overlays', key: 'O' }]));
    await page.keyboard.press('b');
    const offB = await page.locator('#roster-strip').count();
    await page.keyboard.press('o');
    const onO = await page.locator('#roster-strip').count();
    await page.keyboard.press('o');
    const offO = await page.locator('#roster-strip').count();
    await page.evaluate(() => (window as any).__board.ui.setBindings([]));
    check(offB === 0 && onO === 1 && offO === 0, `row 75: toggle_roster_strip rebound to O: B does nothing, O shows and hides the strip (${offB}/${onO}/${offO})`);
    await page.keyboard.press('b');
    const rs = await page.evaluate(() => { const st = (window as any).__board.session.state; const cards = [...document.querySelectorAll<HTMLElement>('#roster-strip .rs-card')]; return { n: cards.length, units: Object.keys(st.units).length, texts: cards.map((c) => c.textContent ?? ''), ok: cards.every((c) => { const u = st.units[c.dataset.unit ?? '']; return !!u && c.textContent === `${u.meta?.name ?? c.dataset.unit} (${u.models.length})`; }), exhausted: cards.filter((c) => c.dataset.exhausted === 'true').map((c) => c.dataset.unit) }; });
    check(rs.n === rs.units && rs.ok, `row 83: B shows the roster strip, a card per unit "Name (models)" (${rs.n}: ${rs.texts.slice(0, 3).join(' | ')} …)`);
    const fought = await page.evaluate(() => { const st = (window as any).__board.session.state; return Object.keys(st.units).filter((u) => st.units[u].flags?.has_fought || (st.phase_state?.fight?.units_that_fought ?? []).includes(u)); });
    check(JSON.stringify([...rs.exhausted].sort()) === JSON.stringify([...fought].sort()), `row 83: the units that fought this phase are dimmed (${rs.exhausted.length}: ${rs.exhausted.join(', ')})`);
    const target = 'U_DEFFKILLA_WARTRIKE_A';
    const z0 = await page.evaluate(() => Number((document.querySelector('[data-zoom]') as HTMLElement | null)?.dataset.zoom ?? 1));
    await page.locator(`#roster-strip .rs-card[data-unit="${target}"]`).click();
    const framed = await page.evaluate((u: string) => { const r = document.querySelector(`#board svg g.unit[data-unit="${u}"]`)!.getBoundingClientRect(); const b = document.querySelector('#board')!.getBoundingClientRect(); return { zoom: Number((document.querySelector('[data-zoom]') as HTMLElement | null)?.dataset.zoom ?? 1), dx: Math.abs(r.x + r.width / 2 - (b.x + b.width / 2)) / b.width, dy: Math.abs(r.y + r.height / 2 - (b.y + b.height / 2)) / b.height }; }, target);
    check(framed.zoom > z0 && framed.dx < 0.15 && framed.dy < 0.2, `row 83: a card click frames ${target} (zoom ${z0} -> ${framed.zoom.toFixed(2)}, off-centre ${framed.dx.toFixed(2)} / ${framed.dy.toFixed(2)})`);
    await page.screenshot({ path: join(out, `board-row83-roster-strip${SFX}.png`), fullPage: false });
    await page.locator(`#roster-strip .rs-card[data-unit="${target}"]`).dblclick();
    check((await page.locator(`#datasheet-modal[data-unit="${target}"]`).count()) === 1, 'row 83: a double-click opens its datasheet');
    await page.keyboard.press('Escape');
    await page.keyboard.press('b');
    check((await page.locator('#roster-strip').count()) === 0, 'row 83: B again hides the strip');
    await page.evaluate(() => (window as any).__board.ui.fitBoard());
  }

  // Z2 gap sweep row 68 (TokenVisual T08 FactionRing + GameState.auto_assign_unit_color): every squad on the board has
  // a ring in its own colour from its faction's palette, kept in state.unit_visuals; two squads of one name differ
  {
    const v = await page.evaluate(() => {
      const st = (window as any).__board.session.state;
      const models = [...document.querySelectorAll<SVGGElement>('#board svg g.unit g.model:not(.dead)')];
      const missing = models.filter((g) => { const u = g.closest('g.unit')!.getAttribute('data-unit')!; return g.querySelector('.faction-ring')?.getAttribute('data-color') !== st.unit_visuals?.[u]?.color; }).length;
      const byName: { [k: string]: string[] } = {};
      for (const [id, u] of Object.entries(st.units) as any) if (u.models.some((m: any) => m.alive !== false && m.position)) (byName[`${u.owner}:${u.meta.name}`] ??= []).push(st.unit_visuals[id].color);
      const dup = Object.entries(byName).filter(([, cs]) => cs.length > 1);
      return { models: models.length, missing, dup, sameNameClash: dup.filter(([, cs]) => new Set(cs).size < cs.length).length };
    });
    check(v.models > 0 && v.missing === 0 && v.sameNameClash === 0, `row 68: every model drawn has its squad's ring colour from state.unit_visuals (${v.models} models; ${v.dup.length} same-named squad set(s), none sharing a colour)`);
  }

  // Z2 gap sweep row 67 (Main._check_token_hover / _show_token_hover, Godot live: the Gretchin card): a mouse resting
  // 0.55 s on a token shows the unit's stats card; not before the dwell; gone when the mouse leaves. Touch: no card.
  {
    const U = 'U_WAZDAKKA_GUTSMEK_A';
    const at = await page.evaluate((u: string) => { document.querySelector(`#board svg g.unit[data-unit="${u}"] g.model`)!.scrollIntoView({ block: 'center', inline: 'center' }); const r = document.querySelector(`#board svg g.unit[data-unit="${u}"] g.model`)!.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; }, U);
    if (!PHONE) {
      await page.mouse.move(at.x - 1, at.y);
      await page.mouse.move(at.x, at.y);
      await new Promise((r) => setTimeout(r, 200));
      const early = await page.locator('#token-hover').count();
      await new Promise((r) => setTimeout(r, 700));
      const card = await page.evaluate(() => { const el = document.querySelector<HTMLElement>('#token-hover'); const u = (window as any).__board.ui.tokenHoverShown; return { shown: !!el, unit: el?.dataset.unit ?? '', text: el?.textContent ?? '', stats: u?.stats ?? '', models: u?.models ?? '' }; });
      check(early === 0 && card.shown && card.unit === U && card.text.startsWith('Wazdakka Gutsmek') && /^M:\d+"  T:\d+  Sv:\d\+  W:\d+  OC:\d+/.test(card.stats) && card.text.includes(card.models) && /^Models: 1\/1  Wounds: \d+\/\d+$/.test(card.models), `row 67: after the dwell (none at 0.2 s) the card shows ${U}: "${card.stats}" / "${card.models}"`);
      await page.screenshot({ path: join(out, `board-row67-hover-card${SFX}.png`), fullPage: false });
      await page.mouse.move(2, 2);
      await new Promise((r) => setTimeout(r, 100));
      check((await page.locator('#token-hover').count()) === 0, 'row 67: the card goes when the mouse leaves the token');
      // Z2 gap sweep row 68 (Main._show_unit_context_menu, Godot live: Change Color / Change Label / Unit Stats): a
      // right-click on a token opens the menu at the cursor; Unit Stats opens the unit's datasheet card
      await page.mouse.click(at.x, at.y, { button: 'right' });
      const cm = await page.evaluate(() => { const el = document.querySelector<HTMLElement>('#unit-context-menu'); return { unit: el?.dataset.unit ?? '', items: [...(el?.querySelectorAll('button') ?? [])].map((b) => b.textContent ?? '') }; });
      check(cm.unit === U && JSON.stringify(cm.items) === '["Change Color","Change Label","Unit Stats"]', `row 68: a right-click on ${U} opens its menu, as Godot's letter style (${JSON.stringify(cm.items)})`);
      await page.screenshot({ path: join(out, `board-row68-context-menu${SFX}.png`), fullPage: false });
      await page.locator('#unit-context-menu button[data-ctx="stats"]').click();
      check((await page.locator('#unit-context-menu').count()) === 0 && (await page.locator(`#datasheet-modal[data-unit="${U}"]`).count()) === 1, 'row 68: Unit Stats opens the datasheet card and closes the menu');
      await page.keyboard.press('Escape');
      // Change Color (UnitColorPickerPopup): the owner's palette as swatches, the current one marked; a swatch recolours
      // the squad's ring and is kept in state.unit_visuals (as GameState.set_unit_color stores it: rrggbb)
      await page.mouse.click(at.x, at.y, { button: 'right' });
      await page.locator('#unit-context-menu button[data-ctx="color"]').click();
      const pk = await page.evaluate((u: string) => { const st = (window as any).__board.session.state; return { sw: [...document.querySelectorAll<HTMLElement>('#unit-color-picker button.swatch')].map((b) => b.dataset.color ?? ''), cur: document.querySelector<HTMLElement>('#unit-color-picker button.swatch[data-current]')?.dataset.color ?? '', stored: st.unit_visuals?.[u]?.color ?? '', title: document.querySelector('#unit-color-picker')?.textContent ?? '' }; }, U);
      check(pk.sw.length === 9 && pk.sw[0] === '338026' && pk.cur === pk.stored && pk.title.startsWith('Choose Color'), `row 68: Change Color shows the Orks palette (${pk.sw.length} swatches, current ${pk.cur})`);
      const pickC = pk.sw.find((c) => c !== pk.cur)!;
      await page.locator(`#unit-color-picker button.swatch[data-color="${pickC}"]`).click();
      const rc = await page.evaluate((u: string) => ({ stored: (window as any).__board.session.state.unit_visuals[u].color, rings: [...document.querySelectorAll(`#board svg g.unit[data-unit="${u}"] g.model:not(.dead) .faction-ring`)].map((r) => r.getAttribute('stroke')), open: !!document.querySelector('#unit-color-picker') }), U);
      check(rc.stored === pickC && rc.rings.length > 0 && rc.rings.every((c) => c === `#${pickC}`) && !rc.open, `row 68: a swatch recolours ${U}'s ring and is saved (${rc.stored}; rings ${JSON.stringify(rc.rings)})`);
      // Change Label (Main._show_unit_label_dialog): "Custom Label", max 6, OK sets the letter under the squad's bases
      const LU: string = await page.evaluate(() => { const st = (window as any).__board.session.state; return Object.keys(st.units).find((id) => Number(st.units[id].owner) === 2 && st.units[id].models.filter((m: any) => m.alive !== false && m.position).length >= 3) ?? ''; });
      const lat = await page.evaluate((u: string) => { const g = document.querySelector(`#board svg g.unit[data-unit="${u}"] g.model:not(.dead)`)!; g.scrollIntoView({ block: 'center', inline: 'center' }); const r = g.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; }, LU);
      await page.mouse.click(lat.x, lat.y, { button: 'right' });
      await page.locator('#unit-context-menu button[data-ctx="label"]').click();
      check((await page.locator('#unit-label-dialog input[maxlength="6"]').count()) === 1 && ((await page.locator('#unit-label-dialog').textContent()) ?? '').startsWith('Custom Label'), 'row 68: Change Label opens the "Custom Label" dialog (max 6)');
      await page.locator('#unit-label-input').fill('');
      await page.keyboard.type('Grot7X');
      await page.locator('#unit-label-dialog button[data-lbl="ok"]').click();
      const lb = await page.evaluate((u: string) => ({ stored: (window as any).__board.session.state.unit_visuals[u].label, letters: [...document.querySelectorAll(`#board svg text.letter-label[data-unit="${u}"]`)].map((t) => t.textContent), alive: (window as any).__board.session.state.units[u].models.filter((m: any) => m.alive !== false && m.position).length, open: !!document.querySelector('#unit-label-dialog') }), LU);
      check(lb.stored === 'Grot7X' && lb.letters.length === lb.alive - 1 && lb.letters.every((t) => t === 'Grot7X') && !lb.open, `row 68: OK sets ${LU}'s label: "Grot7X" under ${lb.letters.length} of ${lb.alive} bases (the other carries the name plate)`);
      await page.evaluate((u: string) => document.querySelector(`#board svg g.unit[data-unit="${u}"]`)!.scrollIntoView({ block: 'center', inline: 'center' }), LU);
      await page.screenshot({ path: join(out, `board-row68-color-label${SFX}.png`), fullPage: false });
      // Cancel keeps it; an empty label goes back to the automatic letter
      await page.mouse.click(lat.x, lat.y, { button: 'right' });
      await page.locator('#unit-context-menu button[data-ctx="label"]').click();
      await page.locator('#unit-label-input').fill('');
      await page.locator('#unit-label-dialog button[data-lbl="cancel"]').click();
      const kept = await page.evaluate((u: string) => (window as any).__board.session.state.unit_visuals[u].label, LU);
      await page.mouse.click(lat.x, lat.y, { button: 'right' });
      await page.locator('#unit-context-menu button[data-ctx="label"]').click();
      await page.locator('#unit-label-input').fill('');
      await page.locator('#unit-label-input').press('Enter');
      const auto = await page.evaluate((u: string) => ({ stored: (window as any).__board.session.state.unit_visuals[u].label, l: document.querySelector(`#board svg text.letter-label[data-unit="${u}"]`)?.textContent ?? '', name: String((window as any).__board.session.state.units[u].meta.name) }), LU);
      check(kept === 'Grot7X' && auto.stored === '' && auto.l !== '' && auto.l !== 'Grot7X' && auto.name.startsWith(auto.l.replace(/\*$/, '').slice(0, 2)), `row 68: Cancel keeps the label; an empty one is the automatic letter again ("${auto.l}" for ${auto.name})`);
      // a transport lists its passengers; a row opens that unit's card (audit_374_kunnin: the Battlewagon carrying Kommandos)
      await page.goto(`${url}?save=audit_374_kunnin&phase=7&seed=1&auto=0`);
      await page.waitForSelector('body[data-ready="1"]', { timeout: 60000 });
      const tr = await page.evaluate(() => { const st = (window as any).__board.session.state; for (const [id, u] of Object.entries(st.units) as any) { const e = (u.transport_data?.embarked_units ?? []).filter((x: string) => st.units[x]); if (e.length && u.models.some((m: any) => m.alive !== false && m.position)) return { id, e }; } return null; });
      check(!!tr, `row 68 setup: a transport with passengers on the board (${JSON.stringify(tr)})`);
      if (tr) {
        const tp = await page.evaluate((u: string) => { const g = document.querySelector(`#board svg g.unit[data-unit="${u}"] g.model`)!; g.scrollIntoView({ block: 'center', inline: 'center' }); const r = g.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; }, tr.id);
        await page.mouse.click(tp.x, tp.y, { button: 'right' });
        const rows = await page.locator('#unit-context-menu button[data-ctx="embarked"]').allTextContents();
        check(rows.length === tr.e.length && rows.every((t) => /^ {2}.+ {2}\(\d+\/\d+\)$/.test(t)), `row 68: the transport ${tr.id} lists its ${tr.e.length} passenger(s) under "Embarked Units" (${JSON.stringify(rows)})`);
        await page.screenshot({ path: join(out, `board-row68-embarked${SFX}.png`), fullPage: false });
        await page.locator('#unit-context-menu button[data-ctx="embarked"]').first().click();
        check((await page.locator(`#datasheet-modal[data-unit="${tr.e[0]}"]`).count()) === 1, `row 68: a passenger row opens ${tr.e[0]}'s card`);
        await page.keyboard.press('Escape');
      }
    } else {
      await page.touchscreen.tap(at.x, at.y);
      await new Promise((r) => setTimeout(r, 900));
      check((await page.locator('#token-hover').count()) === 0, 'row 67: no hover card on touch (no hover; the unit card shows the stats)');
    }
  }

  // parity #2: wound pips + health bar on multi-wound models (Godot TokenDrawUtils.gd:80-160, TokenVisual.gd:1227,
  // 1383-1400). cf_g01 live at the R3 fight: Wazdakka Gutsmek is on 2 of 10 wounds; everyone else as recorded.
  {
    await page.goto(`${url}?live=r3-fight&auto=0`);
    await page.waitForSelector('body[data-ready="1"]', { timeout: 60000 });
    const wm = await page.evaluate(() => {
      const st = (window as any).__board.session.state;
      const rows: Array<{ k: string; cur: number; tot: number; green: number; lost: number; bar: string; text: string }> = [];
      for (const g of document.querySelectorAll('#board svg g.unit g.model:not(.dead)')) {
        const u = g.getAttribute('data-unit') ?? '';
        const mid = g.getAttribute('data-model') ?? '';
        const m = (st.units[u]?.models ?? []).find((x: any) => String(x.id) === mid);
        if (!m || Number(m.wounds ?? 1) <= 1) continue;
        rows.push({ k: `${u}/${mid}`, cur: Number(m.current_wounds ?? m.wounds), tot: Number(m.wounds), green: g.querySelectorAll('g.marks circle.pip:not(.lost)').length, lost: g.querySelectorAll('g.marks circle.pip.lost').length, bar: g.querySelector('g.marks g.health-bar')?.getAttribute('data-ratio') ?? '', text: [...g.querySelectorAll('g.marks g.health-bar text')].map((t) => t.textContent).join('|') });
      }
      return rows;
    });
    const bad = wm.filter((r) => r.green !== Math.min(r.cur, 12) || r.green + r.lost !== Math.min(r.tot, 12) || Math.abs(Number(r.bar) - r.cur / r.tot) > 0.01 || (r.tot > 3) !== r.text.includes(`${r.cur}/${r.tot}`));
    check(wm.length > 0 && bad.length === 0, `wounds: every live multi-wound model shows its pips + health bar from the state (${wm.length} models${bad.length ? `; wrong: ${JSON.stringify(bad.slice(0, 2))}` : ''})`);
    const wz = wm.find((r) => r.k === 'U_WAZDAKKA_GUTSMEK_A/m1');
    check(!!wz && wz.cur === 2 && wz.green === 2 && wz.lost === 8 && wz.bar === '0.2' && wz.text.includes('2/10'), `wounds: Wazdakka 2/10 — 2 green pips, 8 lost, the bar at 20% with "2/10" (${JSON.stringify(wz)})`);
    // the screenshot frames Wazdakka
    await page.evaluate(() => document.querySelector('#board svg g.unit[data-unit="U_WAZDAKKA_GUTSMEK_A"]')?.scrollIntoView({ block: 'center', inline: 'center' }));
    await page.screenshot({ path: join(out, `board-parity-2-wounds${SFX}.png`), fullPage: !PHONE });
    // a close-up: Wazdakka (2/10) and the units around it
    const box = await page.evaluate(() => { const r = document.querySelector('#board svg g.unit[data-unit="U_WAZDAKKA_GUTSMEK_A"]')!.getBoundingClientRect(); const pad = Math.max(r.width, r.height) * 1.2; return { x: Math.max(0, r.x - pad), y: Math.max(0, r.y - pad), width: r.width + 2 * pad, height: r.height + 2 * pad }; });
    await page.screenshot({ path: join(out, `board-parity-2-wounds-zoom${SFX}.png`), clip: box });
  }

  // parity #3: per-unit status markers (Godot TokenDrawUtils.gd:163-281, TokenVisual.gd:137-154, 1402-1443) on cf_g01
  // live: at fight-2 the engaged units carry the crossed swords (one Fights First: red / gold); at the R3 fight the units
  // that fought are washed with a green check, dimmed (T09 exhaustion) and ticked red; every acted unit has its tick.
  {
    const marks = (): Promise<any> => page.evaluate(() => {
      const st = (window as any).__board.session.state;
      const tickOf = (f: any): string => (f.has_fought ? 'fought' : f.has_charged || f.charged_this_turn ? 'charged' : f.performed_action ? 'action' : f.has_shot ? 'shot' : f.moved || f.advanced || f.fell_back ? 'moved' : '');
      const rows = [...document.querySelectorAll('#board svg g.unit')].filter((g) => g.querySelector('g.model:not(.dead)')).map((g) => {
        const u = g.getAttribute('data-unit') ?? '';
        const f = st.units[u]?.flags ?? {};
        const first = g.querySelector('g.model:not(.dead)')!;
        return { u, want: tickOf(f), tick: first.querySelector('g.marks rect.status-tick')?.getAttribute('data-tick') ?? '', fought: !!first.querySelector('g.marks g.fought polyline'), wantFought: f.has_fought === true, engaged: first.querySelector('g.marks g.engaged')?.getAttribute('data-priority') ?? '', wantEngaged: f.is_engaged === true && f.has_fought !== true ? String(f.fight_priority ?? 1) : '', dim: getComputedStyle(g).filter };
      });
      return rows;
    });
    await page.goto(`${url}?live=fight-2&auto=0`);
    await page.waitForSelector('body[data-ready="1"]', { timeout: 60000 });
    const a = await marks();
    const eng = a.filter((r: any) => r.wantEngaged !== '');
    check(eng.length > 0 && eng.every((r: any) => r.engaged === r.wantEngaged) && a.every((r: any) => r.engaged === r.wantEngaged), `status: the engaged units carry the swords by fight priority (${eng.map((r: any) => `${r.u}:${r.engaged}`).join(', ')})`);
    check(a.every((r: any) => r.tick === r.want), `status: every unit's tick follows its flags (${a.filter((r: any) => r.tick).length} ticked)`);
    const eu = eng.find((r: any) => r.engaged === '0') ?? eng[0];
    const zoom = async (u: string, name: string): Promise<void> => {
      const box = await page.evaluate((id: string) => { const g = document.querySelector(`#board svg g.unit[data-unit="${id}"]`)!; g.scrollIntoView({ block: 'center', inline: 'center' }); const r = g.getBoundingClientRect(); const pad = Math.max(r.width, r.height) * 1.1 + 40; return { x: Math.max(0, r.x - pad), y: Math.max(0, r.y - pad), width: r.width + 2 * pad, height: r.height + 2 * pad }; }, u);
      await page.screenshot({ path: join(out, `${name}${SFX}.png`), clip: box });
    };
    if (eu) await zoom(eu.u, 'board-parity-3-engaged-zoom');
    await page.goto(`${url}?live=r3-fight&auto=0`);
    await page.waitForSelector('body[data-ready="1"]', { timeout: 60000 });
    const b = await marks();
    const fo = b.filter((r: any) => r.wantFought);
    check(fo.length > 0 && b.every((r: any) => r.fought === r.wantFought), `status: the units that fought are washed with the green check (${fo.map((r: any) => r.u).join(', ')})`);
    check(fo.every((r: any) => r.dim === 'brightness(0.6)' && r.tick === 'fought') && b.filter((r: any) => !r.wantFought).every((r: any) => r.dim === 'none'), `status: they are dimmed (T09) and ticked red; no one else is dimmed (${fo.map((r: any) => r.dim).join(',')})`);
    await zoom(fo[0].u, 'board-parity-3-fought-zoom');
    await page.screenshot({ path: join(out, `board-parity-3-status${SFX}.png`), fullPage: !PHONE });
  }

  // parity #4: damage feedback (Godot DamageFeedbackVisual.gd; ShootingController.gd:2790-2821): cf_g01 live just
  // before the recorded shot that kills, dispatched through the board — the wounded / slain models flash, float "-N",
  // the slain ones ring + skull, a wiped unit reads DESTROYED; all gone after ~2.3 s.
  {
    await page.goto(`${url}?live=shooting-kill&auto=0`);
    await page.waitForSelector('body[data-ready="1"]', { timeout: 60000 });
    const before = await page.evaluate(() => { const st = (window as any).__board.session.state; const out: any = {}; for (const [u, x] of Object.entries(st.units) as any) for (const m of x.models ?? []) out[`${u}/${m.id}`] = { alive: m.alive !== false, cw: Number(m.current_wounds ?? m.wounds ?? 1) }; return out; });
    check(!(await has('#board svg g.damage-feedback')), 'damage: nothing before the shot');
    // the recorded actions from the anchor through the board, up to the first that wounds or slays a model
    const played = await page.evaluate(() => {
      const b = (window as any).__board;
      const hurt = (): number => { let n = 0; for (const x of Object.values(b.session.state.units) as any) for (const m of x.models ?? []) if (m.alive === false || Number(m.current_wounds ?? m.wounds ?? 1) < Number(m.wounds ?? 1)) n++; return n; };
      const h0 = hurt();
      const types: string[] = [];
      let i0 = b.k;
      while (i0 <= b.k + 2 && !(b.recorded(i0) && b.session.validate(b.recorded(i0)).valid)) i0++;
      for (let i = i0; i < i0 + 40; i++) {
        const a = b.recorded(i);
        if (!a) break;
        if (!b.ui.run(a)) break;
        types.push(String(a.type));
        if (hurt() !== h0) break;
      }
      return types;
    });
    // the shot resolves in stages: the dock's "resolve the rest" button (real clicks), windows declined, until a model is hurt
    const hurtNow = (): Promise<number> => page.evaluate(() => { let n = 0; for (const x of Object.values((window as any).__board.session.state.units) as any) for (const m of x.models ?? []) if (m.alive === false || Number(m.current_wounds ?? m.wounds ?? 1) < Number(m.wounds ?? 1)) n++; return n; });
    const start = await hurtNow();
    let savesClicked = 0;
    for (let i = 0; i < 25 && (await hurtNow()) === start; i++) {
      if (await has('#shoot-stage-fast:not([disabled])')) { await page.locator('#shoot-stage-fast').click(); continue; }
      if (await has('#shoot-stage-continue:not([disabled])')) { await page.locator('#shoot-stage-continue').click(); continue; }
      if (await has('#panel button[data-action-type="APPLY_SAVES"]')) { await page.locator('#panel button[data-action-type="APPLY_SAVES"]').first().click(); continue; }
      // the defender's saves panel answers APPLY_SAVES with its "Roll saves" button (ALLOCATE_SAVES)
      if (await has('#panel button[data-action-type="ALLOCATE_SAVES"]')) { await page.locator('#panel button[data-action-type="ALLOCATE_SAVES"]').first().click(); savesClicked++; continue; }
      const stepped = await page.evaluate(() => { const { ui, F } = (window as any).__board; const w = F.pendingWindow(ui.session.state); if (w) { ui.run(F.declineWindowAction(w)); return 'decline'; } if (ui.available().actions.some((a: any) => a.type === 'APPLY_SAVES')) { ui.run({ type: 'ALLOCATE_SAVES', payload: {} }); return 'ALLOCATE_SAVES'; } return ''; });
      if (!stepped) break;
    }
    check(played.length > 0 && (await hurtNow()) !== start, `damage: played ${played.join(' → ')} and resolved it through the board (saves rolled by ${savesClicked} click(s) on the saves panel's button)`);
    await page.waitForSelector('#board svg g.damage-feedback', { timeout: 5000 }).catch(() => {});
    const fx = await page.evaluate((prev: any) => {
      const st = (window as any).__board.session.state;
      const want: string[] = [];
      for (const [u, x] of Object.entries(st.units) as any) for (const m of x.models ?? []) { const p = prev[`${u}/${m.id}`]; if (!p?.alive) continue; if (m.alive === false) want.push(`death:${u}/${m.id}`); else if (Number(m.current_wounds ?? m.wounds ?? 1) < p.cw) want.push(`hit:${u}/${m.id}`); }
      const got = [...document.querySelectorAll('#board svg g.damage-feedback > g.fx-hit, #board svg g.damage-feedback > g.fx-death')].map((g) => `${g.getAttribute('class')!.replace('fx-', '')}:${g.getAttribute('data-unit')}/${g.getAttribute('data-model')}`);
      const destroyed = [...document.querySelectorAll('#board svg g.damage-feedback > g.fx-destroyed text')].map((t) => t.textContent);
      const floats = [...document.querySelectorAll('#board svg g.damage-feedback g.fx-float text')].map((t) => t.textContent);
      return { want: want.sort(), got: got.sort(), destroyed, floats, last: (window as any).__board.session.history.at(-1)?.action.type ?? '' };
    }, before);
    check(fx.want.length > 0 && JSON.stringify(fx.want) === JSON.stringify(fx.got), `damage: the shot (${fx.last}) flashes / rings exactly the models it wounded or slew (${fx.got.length}: ${fx.got.slice(0, 4).join(', ')}${fx.got.length > 4 ? '…' : ''})`);
    check(fx.floats.length === fx.got.length && fx.floats.every((t: string) => /^-\d+$/.test(t)), `damage: each floats its "-N" (${fx.floats.slice(0, 6).join(' ')})`);
    if (fx.got.some((g: string) => g.startsWith('death'))) check(await has('#board svg g.damage-feedback g.fx-death text.fx-skull'), 'damage: the slain models get the ring + 💀');
    const fxu = fx.got[0]?.split(':')[1]?.split('/')[0] ?? '';
    if (fxu) {
      const box = await page.evaluate((id: string) => { const g = document.querySelector(`#board svg g.unit[data-unit="${id}"]`) ?? document.querySelector('#board svg g.damage-feedback'); g!.scrollIntoView({ block: 'center', inline: 'center' }); const r = (document.querySelector('#board svg g.damage-feedback') as Element).getBoundingClientRect(); const pad = 60; return { x: Math.max(0, r.x - pad), y: Math.max(0, r.y - pad), width: Math.min(r.width + 2 * pad, 1400), height: Math.min(r.height + 2 * pad, 1000) }; }, fxu);
      await page.screenshot({ path: join(out, `board-parity-4-damage-zoom${SFX}.png`), clip: box });
    }
    await page.screenshot({ path: join(out, `board-parity-4-damage${SFX}.png`), fullPage: !PHONE });
    await page.waitForFunction(() => !document.querySelector('#board svg g.damage-feedback'), undefined, { timeout: 6000 }).catch(() => {});
    check(!(await has('#board svg g.damage-feedback')), 'damage: the effects are gone after they played');
  }

  // Game over (Main._show_game_over_dialog / GameOverDialog; Z4's repro): the 5th round's last Scoring phase ends the
  // game, and the panel shows the winner, the reason and the final score instead of the raw actions the phase still
  // lists (END_SCORING / DISCARD_SECONDARY). TEST SETUP: the save put at battle round 5, Player 2's Scoring phase, Player 1 on 42 VP.
  {
    await page.goto(`${url}?save=cus11e_c3_custodes_active&phase=11&seed=1&auto=0`);
    await page.waitForSelector('body[data-ready="1"]', { timeout: 60000 });
    await page.evaluate(() => { const { ui } = (window as any).__board; ui.session.state.meta.battle_round = 5; ui.session.state.meta.active_player = 2; ui.session.state.players['1'].vp = 42; ui.session.state.players['1'].primary_vp = 30; ui.session.state.players['1'].secondary_vp = 12; ui.render(); });
    const end = page.locator('#panel button[data-action-type="END_SCORING"]');
    check((await end.count()) > 0 && !(await has('#board-game-over')), 'game over: before, End Scoring is offered and no game-over block');
    await end.first().click();
    await page.waitForSelector('#board-game-over', { timeout: 10000 }).catch(() => {});
    const g = await page.evaluate(() => {
      const st = (window as any).__board.session.state;
      const go = document.querySelector('#board-game-over');
      return { ended: st.meta.game_ended === true, winner: Number(st.meta.winner ?? 0), shown: !!go, dataWinner: Number(go?.getAttribute('data-winner') ?? -1), title: go?.querySelector('.game-over-title')?.textContent ?? '', reason: go?.querySelector('.game-over-reason')?.textContent ?? '', vp: [...document.querySelectorAll('#board-game-over .game-over-vp')].map((e) => e.textContent), rounds: go?.querySelector('.game-over-rounds')?.textContent ?? '', buttons: [...document.querySelectorAll('#panel button[data-ui="act"]')].map((b) => b.getAttribute('data-action-type')), phaseActions: !!document.querySelector('#phase-actions') };
    });
    check(g.ended && g.shown && g.winner === 1 && g.dataWinner === 1 && g.title === 'Adeptus Custodes Wins!', `game over: the game ended (winner ${g.winner}) and the game-over block shows "${g.title}"`);
    check(g.vp[0] === 'Adeptus Custodes: 42 VP  (Primary 30 + Secondary 12)' && g.reason === 'All 5 battle rounds completed' && g.vp.length === 2 && g.rounds === 'Battle Rounds: 5 / 5', `game over: GameOverDialog's lines (${g.reason}; ${g.vp.join(' | ')}; ${g.rounds})`);
    check(g.buttons.length === 0 && !g.phaseActions, `game over: no raw actions left in the panel (${g.buttons.join(',') || 'none'})`);
    const strips = await page.evaluate(() => ({ where: document.querySelector('#where')?.textContent ?? '', hud: document.querySelector('#board svg text.hud')?.textContent ?? '' }));
    check(strips.where.startsWith('Game over · R5') && strips.hud.startsWith('Game over · Round 5'), `game over: the board's strips say so ("${strips.where.slice(0, 20)}" / "${strips.hud.slice(0, 22)}")`);
    await page.screenshot({ path: join(out, `board-p7-game-over${SFX}.png`), fullPage: true });
  }

  // Phase 7: the on-demand AI suggestion (desktop; Godot ai_suggestion_on_demand / _board_overlay / _accept). "Suggest (K)"
  // opens the card with what the AI would do and draws it on the board (SUGGESTED ring, a dashed path + ghost per planned
  // model) without dispatching anything; Esc closes card and overlay; the K key opens it again; Accept carries the move
  // out (the unit moved, nothing dragged) and the card refreshes to the next unit; in Shooting the target is ringed.
  if (!PHONE) {
    await page.goto(`${url}?save=ork11e_orks_active&phase=7&seed=1&auto=0`);
    await page.waitForSelector('body[data-ready="1"]', { timeout: 60000 });
    const sug = (): Promise<any> => page.evaluate(() => {
      const b = (window as any).__board;
      const g = document.querySelector('#board svg g.ai-suggestion-overlay');
      const d = b.ui.suggestion?.decision ?? {};
      return { open: !!document.querySelector('#ai-suggestion'), type: d.type ?? '', actor: d.actor_unit_id ?? d.unit_id ?? '', dests: Object.keys(d._ai_model_destinations ?? {}).length,
        would: document.querySelector('#ai-breakdown .would')?.textContent ?? '', status: document.querySelector('#ai-accept-status')?.textContent ?? '',
        accept: !!document.querySelector('#ai-accept:not([disabled])'), actors: g?.getAttribute('data-actors') ?? '', targets: g?.getAttribute('data-targets') ?? '', moves: Number(g?.getAttribute('data-moves') ?? 0),
        ghosts: g ? g.querySelectorAll('g.ghost-dest').length : 0, n: b.session.history.length, hash: b.session.hash };
    });
    const k0 = await sug();
    await page.locator('#ai-suggest').click();
    await page.waitForSelector('#ai-suggestion', { timeout: 30000 });
    let k1 = await sug();
    check(k1.open && k1.would !== '' && k1.n === k0.n && k1.hash === k0.hash, `"Suggest (K)" opens the card (${k1.would.slice(0, 90)}) — nothing dispatched`);
    check(k1.actors === k1.actor && k1.moves === k1.dests && k1.ghosts === k1.dests && k1.moves >= 1, `the board shows it: ${k1.actor} ringed, ${k1.moves} dashed path(s) + ghost base(s) at the planned destinations`);
    await page.screenshot({ path: join(out, `board-p7-ai-suggestion${SFX}.png`), fullPage: true });
    await page.keyboard.press('Escape');
    k1 = await sug();
    check(!k1.open && k1.moves === 0 && k1.actors === '', 'Esc closes the card and clears the board overlay');
    await page.keyboard.press('k');
    await page.waitForSelector('#ai-suggestion', { timeout: 30000 });
    k1 = await sug();
    check(k1.open && k1.accept && k1.n === k0.n, `the K key opens it again (${k1.type} for ${k1.actor}; Accept enabled)`);
    await page.locator('#ai-accept').click();
    await page.waitForFunction((n: number) => (window as any).__board.session.history.length > n && /Done/.test(document.querySelector('#ai-accept-status')?.textContent ?? ''), k0.n, { timeout: 30000 });
    const k2 = await sug();
    const moved = await page.evaluate((u: string) => (window as any).__board.session.state.units[u].flags?.moved === true, k1.actor);
    check(moved && k2.n > k0.n && k2.open && k2.actor !== k1.actor, `Accept carries it out: ${k1.actor} moved (${k2.n - k0.n} action(s)), the card says "${k2.status.slice(0, 60)}" and shows the next unit (${k2.actor})`);
    await page.screenshot({ path: join(out, `board-p7-ai-suggestion-accepted${SFX}.png`), fullPage: true });
    await page.goto(`${url}?save=ork11e_orks_active&phase=8&seed=1&auto=0`);
    await page.waitForSelector('body[data-ready="1"]', { timeout: 60000 });
    await page.keyboard.press('k');
    await page.waitForSelector('#ai-suggestion', { timeout: 30000 });
    const k3 = await sug();
    check(k3.open && k3.targets !== '', `Shooting: K suggests ${k3.type} — its target ${k3.targets} ringed and linked`);
    await page.screenshot({ path: join(out, `board-p7-ai-suggestion-shooting${SFX}.png`), fullPage: true });
    // Accept the grenade; the next card is a SHOOT with the UNIT-ORDER note (who shoots first and why) and ◀ / ▶
    await page.locator('#ai-accept').click();
    await page.waitForFunction(() => /Done/.test(document.querySelector('#ai-accept-status')?.textContent ?? ''), undefined, { timeout: 30000 });
    const uo = await page.evaluate(() => ({ note: document.querySelector('#ai-breakdown .warn')?.textContent ?? '', rows: document.querySelectorAll('#ai-breakdown .order-row').length, next: !!document.querySelector('#ai-next'), actor: document.querySelector('#ai-suggestion')?.getAttribute('data-actor') ?? '' }));
    check(uo.rows >= 2 && uo.next && uo.note !== '', `the next card shows the UNIT-ORDER note: "${uo.note.slice(0, 80)}" (${uo.rows} units queued, ◀ / ▶)`);
    if (uo.next) {
      const h = await page.evaluate(() => (window as any).__board.session.hash);
      await page.locator('#ai-next').click();
      await page.waitForFunction((a: string) => (document.querySelector('#ai-suggestion')?.getAttribute('data-actor') ?? a) !== a, uo.actor, { timeout: 30000 });
      const f = await page.evaluate(() => ({ note: document.querySelector('#ai-breakdown .warn')?.textContent ?? '', actor: document.querySelector('#ai-suggestion')?.getAttribute('data-actor') ?? '', hash: (window as any).__board.session.hash }));
      check(f.actor !== uo.actor && /^Showing .* — 2nd in the order/.test(f.note) && f.hash === h, `▶ shows the next unit's plan (${f.actor}): "${f.note.slice(0, 70)}" — still a preview`);
      await page.screenshot({ path: join(out, `board-p7-ai-suggestion-unit-order${SFX}.png`), fullPage: true });
    }
    // the breakdown (build_breakdown): Godot's breakdown_text sections; an option's "▸ details" opens its values; the
    // pointer over an option previews it on the board (amber), leaving it clears the preview
    // ◀ back to the AI's own next shooter (its card has the scored SHOOTING record)
    if (uo.next) {
      await page.locator('#ai-prev').click();
      await page.waitForFunction((a: string) => document.querySelector('#ai-suggestion')?.getAttribute('data-actor') === a, uo.actor, { timeout: 30000 });
      check(true, `◀ goes back to ${uo.actor}`);
    }
    const bt = await page.evaluate(() => (window as any).__board.ui.suggestionBreakdown().text as string);
    check(/^== THE AI WOULD ==\n/.test(bt) && /\n== SHOOTING · /.test(bt) && /\nAll options/.test(bt) && /\n== DEVELOPER DETAILS ==/.test(bt), `the card's breakdown text has Godot's sections (${bt.split('\n').filter((l: string) => l.startsWith('== ')).join(' ')})`);
    const det = page.locator('#ai-breakdown button[data-ui="ai-link"][data-key^="opt:"]').nth(1);
    if ((await det.count()) === 1) {
      const n0 = bt.split('\n').length;
      await det.click();
      const n1 = await page.evaluate(() => ((window as any).__board.ui.suggestionBreakdown().text as string).split('\n').length);
      check(n1 > n0, `"▸ details" opens an option's values (${n1 - n0} more line(s))`);
      const centre = (sel: string): Promise<{ x: number; y: number }> => page.evaluate((q: string) => { const el = document.querySelectorAll(q)[1] ?? document.querySelector(q)!; const r = el.querySelector('.ai-opt')?.getClientRects()[0] ?? el.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; }, sel);
      await page.evaluate(() => document.querySelectorAll('#ai-breakdown [data-ai-opt]')[1]?.scrollIntoView({ block: 'center' }));
      const oc = await centre('#ai-breakdown [data-ai-opt]');
      await page.mouse.move(oc.x, oc.y, { steps: 4 });
      await page.waitForFunction(() => (window as any).__board.ui.suggestionOverlay().preview !== '', undefined, { timeout: 5000 }).catch(() => undefined);
      const pv = await page.evaluate(() => (window as any).__board.ui.suggestionOverlay());
      check(pv.preview !== '' && (await page.locator('#board svg g.ai-suggestion-overlay g.preview').count()) === 1, `hovering an option previews it on the board (${pv.preview}${pv.preview_unit ? ` -> ${pv.preview_unit}` : ''})`);
      await page.screenshot({ path: join(out, `board-p7-ai-suggestion-preview${SFX}.png`), fullPage: true });
      const cc = await page.evaluate(() => { const r = document.querySelector('#ai-subtitle')!.getBoundingClientRect(); return { x: r.x + 5, y: r.y + r.height / 2 }; });
      await page.mouse.move(cc.x, cc.y, { steps: 4 });
      check((await page.evaluate(() => (window as any).__board.ui.suggestionOverlay().preview)) === '', 'leaving the option clears the preview');
    }
  }

  // Warm mid-phase entry (Y3's @w40k/engine/replay/warm-entry, browser-safe: this page is the vite build): g28 opened
  // at #440, a FIGHT PILE_IN, with &warm=1 has the Fight phase's members (the 11e Pile In step is live and PILE_IN is
  // offered), and the recording's actions to the end of the Fight phase reproduce Godot's state hashes; without
  // &warm=1 the entry has no Fight members (the gap R1 found).
  if (!PHONE) {
    const G28 = 'g28_wvc_disruption_vs_purge_the_foe_1_4028';
    const entry = (): Promise<any> => page.evaluate(() => { const b = (window as any).__board; const st = b.session.state; return { phase: Number(st.meta.phase), fight: st.phase_state?.fight !== undefined, pile: Number(st.phase_state?.fight?.pile_in_step_11e ?? 0), offered: [...new Set(b.ui.available().actions.map((a: any) => a.type))] }; });
    await page.goto(`${url}?bundle=${G28}&live=440`);
    await page.waitForSelector('body[data-ready="1"]', { timeout: 60000 });
    const cold = await entry();
    check(cold.phase === 10 && !cold.fight, `g28 #440 cold: FIGHT without the phase's members (${cold.offered.join(',') || 'nothing offered'})`);
    await page.goto(`${url}?bundle=${G28}&live=440&warm=1`);
    await page.waitForSelector('body[data-ready="1"]', { timeout: 60000 });
    const warm = await entry();
    check(warm.phase === 10 && warm.fight && warm.pile === 1 && warm.offered.includes('PILE_IN'), `g28 #440 &warm=1: the Fight members rebuilt — 11e Pile In step live, offered: ${warm.offered.join(',')}`);
    await page.screenshot({ path: join(out, `board-warm-g28-440${SFX}.png`), fullPage: true });
    // the recording's seats (both AI: windows answered with the recorded decisions) replay the rest of the phase
    await page.goto(`${url}?bundle=${G28}&live=440&warm=1&seats=recorded`);
    await page.waitForSelector('body[data-ready="1"]', { timeout: 60000 });
    const run = await page.evaluate(() => {
      const b = (window as any).__board;
      const acts = b.actions();
      const out: any[] = [];
      for (let n = 440; n <= acts.length && acts[n - 1].phase === 10 && !acts[n - 1].completing; n++) {
        const a = b.recorded(n);
        const ok = b.ui.run(a);
        const want = b.recordedHash(n);
        out.push({ n, type: a.type, ok, hashOk: want === null || b.session.hash === want });
        if (!ok || (want !== null && b.session.hash !== want)) break;
      }
      return out;
    });
    const bad = run.find((r: any) => !r.ok || !r.hashOk);
    check(run.length === 24 && !bad, `the recording plays on to the end of the Fight phase: ${run.length} actions, every state hash Godot's${bad ? ` (stopped at #${bad.n} ${bad.type})` : ''}`);
  }

  // Per-model fight draft (Y1: an AI pile-in that moves 2+ models by DIFFERENT amounts): cf_g01 #317 PILE_IN
  // U_CUSTODIAN_GUARD_C moves its three models by three different vectors. "Move models one by one", then each model
  // dragged to its recorded end point (a plain drag moves the one model pressed, as Godot) (the draft adds up), then Confirm: one PILE_IN with every model's own move.
  if (!PHONE) {
    await page.goto(`${url}?live=317&warm=1`);
    await page.waitForSelector('body[data-ready="1"]', { timeout: 60000 });
    const rec = await page.evaluate(() => (window as any).__board.recorded(317));
    const U = String(rec.unit_id ?? rec.actor_unit_id);
    const moves = Object.entries(rec.movements as Record<string, { x: number; y: number }>).map(([k, p]) => ({ k, to: p }));
    await clickUnit(U);
    await page.locator('#fight-draft-start').click();
    check(await has('#fight-draft'), `"Move models one by one" opens the pile-in draft for ${U}`);
    for (const m of moves) {
      const pts = await page.evaluate(([u, k, tx, ty]: [string, string, number, number]) => {
        document.querySelector('#board')!.scrollIntoView({ block: 'start' });
        const svg = document.querySelector('#board svg') as SVGSVGElement;
        const pos = (window as any).__board.session.state.units[u].models[Number(k)].position;
        const a = new DOMPoint(pos.x, pos.y).matrixTransform(((svg.querySelector('g.w40k-rot') as SVGGraphicsElement | null) ?? svg).getScreenCTM()!);
        const b = new DOMPoint(tx, ty).matrixTransform(((svg.querySelector('g.w40k-rot') as SVGGraphicsElement | null) ?? svg).getScreenCTM()!);
        return { a: { x: a.x, y: a.y }, b: { x: b.x, y: b.y } };
      }, [U, m.k, m.to.x, m.to.y]);
        await page.mouse.move(pts.a.x, pts.a.y);
      await page.mouse.down();
      await page.mouse.move(pts.b.x, pts.b.y, { steps: 8 });
      await page.mouse.up();
      }
    const fd = await page.evaluate(() => { const e = document.querySelector('#fight-draft'); return { moved: Number(e?.getAttribute('data-moved') ?? 0), valid: e?.getAttribute('data-valid') === 'true' }; });
    check(fd.moved === moves.length && fd.valid, `each model dragged into the draft: ${fd.moved} placed, the engine accepts the whole move`);
    await page.screenshot({ path: join(out, `board-fight-draft${SFX}.png`), fullPage: true });
    const n0 = await page.evaluate(() => (window as any).__board.session.history.length);
    await page.locator('#fight-draft-confirm').click();
    const r = await page.evaluate(([u, n]: [string, number]) => { const s = (window as any).__board.session; const h = s.history; return { n: h.length - n, last: h[h.length - 1].action, ps: s.state.units[u].models.map((m: any) => m.position) }; }, [U, n0] as [string, number]);
    const err = Math.max(...moves.map((m) => Math.hypot(r.ps[Number(m.k)].x - m.to.x, r.ps[Number(m.k)].y - m.to.y)));
    const deltas = new Set(moves.map((m) => `${Math.round(m.to.x)},${Math.round(m.to.y)}`));
    check(r.n === 1 && r.last.type === 'PILE_IN' && Object.keys(r.last.movements ?? {}).length === moves.length && err < 3 && deltas.size === moves.length && !(await has('#fight-draft')),
      `Confirm: one PILE_IN with ${moves.length} models moved by different amounts, each within ${err.toFixed(1)} px of the recorded move`);
  }

  // Z2 gap row 59: pile-in pivots in the fight draft (FightController _rotate_pile_in_model_by_angle /
  // _start_model_rotation_pile_in .. _end_model_rotation_pile_in, _enforce_effective_cap_after_pivot) — sm11e_m3a_active
  // FIGHT: Outrider Squad A (oval bikes). Bike m2 dragged 2.5" toward the enemy, then E E: the turn costs 2" of the 3"
  // cap, so the bike is pulled back to 1"; a right-drag on it turns it 45° more; Confirm sends PILE_IN with `rotations`
  {
    await page.goto(`${url}?save=sm11e_m3a_active&phase=10&seed=1&auto=0`);
    await page.waitForSelector('body[data-ready="1"]', { timeout: 60000 });
    for (let i = 0; i < 4 && (await has('#decline-window')); i++) await page.locator('#decline-window').click();
    const FU = 'U_OUTRIDER_SQUAD_A', K = '1';
    await clickUnit(FU);
    await page.locator('#fight-draft-start').click();
    check(await has('#fight-draft[data-kind="pile_in"]'), `"Move models one by one" opens the pile-in draft for ${FU}`);
    const scr = (x: number, y: number) => page.evaluate(([px, py]: [number, number]) => {
      document.querySelector('#board')!.scrollIntoView({ block: 'start' });
      const svg = document.querySelector('#board svg') as SVGSVGElement;
      const q = new DOMPoint(px, py).matrixTransform(((svg.querySelector('g.w40k-rot') as SVGGraphicsElement | null) ?? svg).getScreenCTM()!); // board coordinates: under the view rotation (--rot)
      return { x: q.x, y: q.y };
    }, [x, y] as [number, number]);
    const m0 = await page.evaluate(([u, k]: [string, string]) => { const m = (window as any).__board.session.state.units[u].models[Number(k)]; return { x: m.position.x, y: m.position.y, rot: Number(m.rotation ?? 0), base: String(m.base_type) }; }, [FU, K] as [string, string]);
    const a = await scr(m0.x, m0.y);
    const b = await scr(m0.x, m0.y - 100);
    await page.mouse.move(a.x, a.y);
    await page.mouse.down();
    await page.mouse.move(b.x, b.y, { steps: 8 });
    await page.mouse.up();
    const draftAt = () => page.evaluate(([u, k]: [string, string]) => { const g = document.querySelector(`#board svg g.ghost.draft g.ghost-model[data-key="${k}"]`); const t = /translate\(([-\d.e]+) ([-\d.e]+)\)/.exec(g?.getAttribute('transform') ?? ''); const m = (window as any).__board.session.state.units[u].models[Number(k)]; return { d: t ? Math.hypot(Number(t[1]) - m.position.x, Number(t[2]) - m.position.y) / 40 : -1, rot: g?.getAttribute('data-rot') ?? '', fd: { ...(document.getElementById('fight-draft') as HTMLElement | null)?.dataset } }; }, [FU, K] as [string, string]);
    const d1 = await draftAt();
    check(d1.d > 1.5 && d1.fd.moved === '1', `bike m2 drafted ${d1.d.toFixed(2)}" toward the enemy (${m0.base} base)`);
    await page.keyboard.press('e');
    await page.keyboard.press('e');
    const d2 = await draftAt();
    check(d2.rot === String(Math.round((m0.rot * 180) / Math.PI + 30)) && d2.fd.turned === '1' && Math.abs(d2.d - 1) < 0.03, `E E turn the last-touched bike 30° (data-rot ${d2.rot}) and the 2" pivot cost pulls it back to ${d2.d.toFixed(2)}" (cap 3" - 2")`);
    await page.screenshot({ path: join(out, `board-fight-pivot${SFX}.png`), fullPage: true });
    // right-drag: press on the bike's token (where it stands), turn 45° round its drafted centre
    const c = await page.evaluate(([k]: [string]) => { const t = /translate\(([-\d.e]+) ([-\d.e]+)\)/.exec(document.querySelector(`#board svg g.ghost.draft g.ghost-model[data-key="${k}"]`)?.getAttribute('transform') ?? ''); return { x: Number(t?.[1]), y: Number(t?.[2]) }; }, [K] as [string]);
    const r0 = Math.hypot(m0.x - c.x, m0.y - c.y);
    const ang0 = Math.atan2(m0.y - c.y, m0.x - c.x);
    const p0 = await scr(m0.x, m0.y);
    const p1 = await scr(c.x + Math.cos(ang0 + Math.PI / 4) * r0, c.y + Math.sin(ang0 + Math.PI / 4) * r0);
    await page.mouse.move(p0.x, p0.y);
    await page.mouse.down({ button: 'right' });
    await page.mouse.move(p1.x, p1.y, { steps: 8 });
    await page.mouse.up({ button: 'right' });
    const d3 = await draftAt();
    check(d3.rot === String(Math.round((m0.rot * 180) / Math.PI + 75)) && Math.abs(d3.d - 1) < 0.03 && d3.fd.valid === 'true', `right-drag turns the bike 45° more round its drafted centre (data-rot ${d3.rot}); the draft is still legal`);
    await page.screenshot({ path: join(out, `board-fight-pivot-rdrag${SFX}.png`), fullPage: true });
    const n0 = await page.evaluate(() => (window as any).__board.session.history.length);
    await page.locator('#fight-draft-confirm').click();
    const r = await page.evaluate(([u, k, n]: [string, string, number]) => { const s = (window as any).__board.session; const h = s.history; const m = s.state.units[u].models[Number(k)]; return { n: h.length - n, last: h[h.length - 1].action, rot: Number(m.rotation ?? 0) }; }, [FU, K, n0] as [string, string, number]);
    const want = m0.rot + (75 * Math.PI) / 180;
    check(r.n === 1 && r.last.type === 'PILE_IN' && Math.abs(Number(r.last.rotations?.[K]) - r.rot) < 1e-9 && Math.abs(r.rot - want) < 0.02, `Confirm: PILE_IN with rotations {${K}: ${((r.rot * 180) / Math.PI).toFixed(1)}°}; the bike ends turned`);
  }

  // Phase 7: quick save '[' / quick load ']' (desktop, real keys; Godot command_phase_reload_no_extra_cp_11e): a game in
  // the Command phase is quick-saved, played on (setup), then quick-loaded twice: the state hash, CP and phase are the
  // saved ones each time (a load re-runs no start-of-Command step).
  if (!PHONE) {
    await page.goto(`${url}?save=cus11e_c5_active&phase=6&seed=1&auto=0`);
    await page.waitForSelector('body[data-ready="1"]', { timeout: 60000 });
    const snap = (): Promise<any> => page.evaluate(() => { const s = (window as any).__board.session; return { hash: s.hash, phase: Number(s.state.meta.phase), cp1: Number(s.state.players['1'].cp), cp2: Number(s.state.players['2'].cp), n: s.history.length, panel: document.querySelector('#state-hash')?.textContent ?? '' }; });
    const s0 = await snap();
    await page.keyboard.press('[');
    await page.waitForFunction(() => document.body.dataset.quicksave !== undefined, undefined, { timeout: 10000 });
    check(Number(await page.evaluate(() => document.body.dataset.quicksave)) === s0.hash, `[ quick-saves the game (toast "${await page.locator('#toast').textContent()}")`);
    // setup (not under test): the game moves on
    await page.evaluate(() => { const { ui, F } = (window as any).__board; for (let i = 0; i < 8; i++) { const w = F.pendingWindow(ui.session.state); if (w) { ui.run(F.declineWindowAction(w)); continue; } const a = ui.available().actions.find((x: any) => x.type === 'END_COMMAND'); if (a) ui.run(a); break; } });
    const s1 = await snap();
    check(s1.n > s0.n, `setup: the game moved on (phase ${s1.phase}, ${s1.n} action(s))`);
    for (const k of [1, 2]) {
      await page.keyboard.press(']');
      await page.waitForFunction((n: number) => Number(document.body.dataset.quickload ?? 0) === n, k, { timeout: 30000 });
      const s2 = await snap();
      check(s2.hash === s0.hash && s2.n === s0.n && s2.phase === 6 && s2.cp1 === s0.cp1 && s2.cp2 === s0.cp2 && s2.panel === String(s0.hash),
        `] quick load ${k}: the saved game again (hash ${s2.hash}, ${s2.n} actions, Command phase, CP ${s2.cp1}/${s2.cp2} — no extra CP)`);
    }
    await page.screenshot({ path: join(out, `board-p7-quick-load${SFX}.png`), fullPage: true });
  }

  // Phase 5: sweep — WAR CRY (Ork rule, its own ork11e_war_cry window after the Custodes' Command phase: no target) and
  // PURITY OF EXECUTION (Custodes ability, an enemy secondary pick: two taps). Godot save cus11e_c5_active.
  {
    await page.goto(`${url}?save=cus11e_c5_active&phase=6&seed=1&auto=0`);
    await page.waitForSelector('body[data-ready="1"]', { timeout: 60000 });
    await page.evaluate(() => { const { ui, F } = (window as any).__board; for (let i = 0; i < 6; i++) { const w = F.pendingWindow(ui.session.state); if (!w) return; ui.run(F.declineWindowAction(w)); } });
    await press('END_COMMAND');
    // setup: P1's command_phase_main window (ka'tah) declined
    await page.evaluate(() => { const { ui, F } = (window as any).__board; for (let i = 0; i < 6; i++) { const w = F.pendingWindow(ui.session.state); if (!w || w.windowId === 'ork11e_war_cry') return; ui.run(F.declineWindowAction(w)); } });
    const wc = page.locator('#window button[data-ui="use-window"][data-stratagem="ork11e_rule_war_cry"]');
    check((await wc.count()) === 1 && ((await wc.textContent()) ?? '').includes('War Cry'), `WAR CRY: P2's own window offers "${(await wc.textContent()) ?? ''}" (no target)`);
    const riled0 = await page.evaluate(() => { const st = (window as any).__board.session.state; return Object.keys(st.units).filter((id) => st.units[id].owner === 2 && /"waaagh_active":true/.test(JSON.stringify(st.units[id].flags ?? {}))).length; });
    await wc.click();
    const r = await page.evaluate(() => { const b = (window as any).__board; const st = b.session.state; const h = b.session.history; return { last: h[h.length - 1].action, riled: Object.keys(st.units).filter((id) => st.units[id].owner === 2 && /"waaagh_active":true/.test(JSON.stringify(st.units[id].flags ?? {}))).length, err: b.ui.error ?? '' }; });
    check(r.last.type === 'USE_WINDOW_STRATAGEM' && r.last.stratagem_id === 'ork11e_rule_war_cry' && r.err === '' && r.riled > riled0, `WAR CRY used: ${r.riled - riled0} Ork unit(s) riled up (waaagh_active: 5+ invuln, ASSAULT, advance and charge)`);

    await page.goto(`${url}?save=cus11e_c5_active&phase=8&seed=1&auto=0`);
    await page.waitForSelector('body[data-ready="1"]', { timeout: 60000 });
    await page.evaluate(() => { const { ui, F } = (window as any).__board; for (let i = 0; i < 6; i++) { const w = F.pendingWindow(ui.session.state); if (!w) return; ui.run(F.declineWindowAction(w)); } });
    const PU = 'U_PROSECUTORS_A';
    // (selected through the API, not a click: a click would make it the shooter at once, row 27; this keeps the
    // panel's SELECT_SHOOTER button covered)
    await page.evaluate((u: string) => (window as any).__board.ui.select(u), PU);
    await press('SELECT_SHOOTER', PU);
    await page.evaluate(() => { const { ui, F } = (window as any).__board; for (let i = 0; i < 6; i++) { const w = F.pendingWindow(ui.session.state); if (!w || JSON.stringify(w).includes('purity')) return; ui.run(F.declineWindowAction(w)); } });
    const opts = await page.locator('#window button[data-ui="use-window"][data-stratagem="cus11e_ab_purity_of_execution"]').evaluateAll((els: Element[]) => els.map((e) => e.getAttribute('data-secondary')));
    check(opts.length > 1, `PURITY OF EXECUTION: one option per enemy (${opts.join(', ')})`);
    const victim = String(opts[0]);
    await clickUnit(PU);
    await clickUnit(victim);
    const u = await page.evaluate(() => { const b = (window as any).__board; const h = b.session.history; return { last: h[h.length - 1].action, err: b.ui.error ?? '' }; });
    check(u.last.type === 'USE_WINDOW_STRATAGEM' && u.last.stratagem_id === 'cus11e_ab_purity_of_execution' && u.last.target_unit_id === PU && u.last.context?.secondary_id === victim && u.err === '',
      `PURITY OF EXECUTION: a tap on the Prosecutors, then on ${victim}, uses it on that enemy`);
  }

  // Phase 5: Marked for Death (secondary_interaction opponent_selects_units; MarkedForDeathDialog) — step 1 the opponent
  // taps 3 Alpha targets of their own, step 2 the drawer taps the Gamma. TEST SETUP: no recorded game draws the card;
  // it is planted pending for P1 (as SMM's draw leaves it) on cus11e_c5_active in the Command phase.
  {
    await page.goto(`${url}?save=cus11e_c5_active&phase=6&seed=1&auto=0`);
    await page.waitForSelector('body[data-ready="1"]', { timeout: 60000 });
    await page.evaluate(() => {
      const { ui, F } = (window as any).__board;
      for (let i = 0; i < 6; i++) { const w = F.pendingWindow(ui.session.state); if (!w) break; ui.run(F.declineWindowAction(w)); }
      const ps = ui.session.state.secondary_missions.player_state['1'];
      ps.active = [...(ps.active ?? []), { id: 'marked_for_death', name: 'Marked for Death', number: 13, category: 'Purge the Enemy', scoring: {}, requires_action: false, action: {}, vp_scored: 0, vp_scored_this_turn: 0, achieved: false, pending_interaction: true, interaction_type: 'opponent_selects_units', interaction_details: { alpha_targets: 3, fallback_if_fewer: true }, mission_data: {} }];
      ui.render();
    });
    const mfd = page.locator('#mfd');
    check((await mfd.count()) === 1 && (await mfd.getAttribute('data-step')) === 'alpha' && (await mfd.getAttribute('data-player')) === '2' && (await mfd.getAttribute('data-required')) === '3' && (await page.locator('#mfd-next').isDisabled()),
      'Marked for Death: step 1 for Player 2 — select 3 Alpha targets (Confirm disabled)');
    const units: string[] = await mfd.locator('button[data-ui="mfd-pick"]').evaluateAll((els: Element[]) => els.map((e) => String(e.getAttribute('data-unit'))));
    // two by board taps, one by the panel
    await clickUnit(units[0]);
    await clickUnit(units[1]);
    await page.locator(`#mfd button[data-ui="mfd-pick"][data-unit="${units[2]}"]`).click();
    check((await mfd.getAttribute('data-picked')) === '3' && !(await page.locator('#mfd-next').isDisabled()), `3 Alpha targets picked (${units.slice(0, 3).join(', ')}): Confirm enabled`);
    await page.screenshot({ path: join(out, `board-p5-marked-for-death${SFX}.png`), fullPage: true });
    await page.locator('#mfd-next').click();
    check((await mfd.getAttribute('data-step')) === 'gamma' && (await mfd.getAttribute('data-player')) === '1' && (await mfd.locator(`button[data-unit="${units[0]}"]`).count()) === 0, 'step 2 for Player 1: the Gamma from the remaining units');
    await clickUnit(units[3]);
    const r = await page.evaluate((us: string[]) => { const s = (window as any).__board.session; const h = s.history; return { last: h[h.length - 1].action, marks: us.map((u) => s.state.units[u].flags?.marked_for_death ?? null), panel: !!document.querySelector('#mfd') }; }, units.slice(0, 4));
    check(r.last.type === 'RESOLVE_MARKED_FOR_DEATH' && r.last.player === 1 && r.last.gamma_target === units[3] && JSON.stringify(r.marks) === JSON.stringify(['alpha', 'alpha', 'alpha', 'gamma']) && !r.panel,
      `a tap on ${units[3]}: RESOLVE_MARKED_FOR_DEATH — 3 alpha + 1 gamma marked, the panel closes`);
  }

  // Phase 5: THROAT SLITTAS (Kommandos; OrkThroatSlittasDialog "Use Throat Slittas" / "Shoot Normally") — Z1's Godot-built
  // save ork11e_throat_slittas_pretrigger: selecting the Kommandos to shoot (5.5" from the Boyz) offers it; a click uses it
  {
    await page.goto(`${url}?save=ork11e_throat_slittas_pretrigger&phase=8&seed=1&auto=0`);
    await page.waitForSelector('body[data-ready="1"]', { timeout: 60000 });
    await page.evaluate(() => { const { ui, F } = (window as any).__board; for (let i = 0; i < 6; i++) { const w = F.pendingWindow(ui.session.state); if (!w) return; ui.run(F.declineWindowAction(w)); } });
    const KU = 'MIR_U_KOMMANDOS_H';
    // Z1's 19bb3392a save: every Kommandos base clear of the other units' (Measurement.models_overlap), so a real click selects them
    await clickUnit(KU);
    check((await page.evaluate(() => (window as any).__board.ui.selected)) === KU, 'a click on the Kommandos selects them');
    // Z2 gap sweep row 27 (ShootingController._try_click_select_shooter): the click made them the shooter (no button press)
    check((await page.evaluate(() => (window as any).__board.session.state.phase_state?.shooting?.active_shooter_id ?? '')) === KU, 'row 27: the click made the Kommandos the active shooter');
    await page.evaluate(() => { const { ui, F } = (window as any).__board; for (let i = 0; i < 6; i++) { const w = F.pendingWindow(ui.session.state); if (!w) return; ui.run(F.declineWindowAction(w)); } });
    const use = page.locator(`#panel button[data-action-type="USE_THROAT_SLITTAS"][data-unit="${KU}"]`);
    const dec = page.locator(`#panel button[data-action-type="DECLINE_THROAT_SLITTAS"][data-unit="${KU}"]`);
    check((await use.count()) === 1 && (await dec.count()) === 1, `selected to shoot: "${(await use.textContent()) ?? ''}" / "${(await dec.textContent()) ?? ''}"`);
    await page.screenshot({ path: join(out, `board-p5-throat-slittas${SFX}.png`), fullPage: true });
    const alive = (): Promise<number> => page.evaluate(() => { const st = (window as any).__board.session.state; return Object.keys(st.units).filter((id) => st.units[id].owner === 2).reduce((n, id) => n + st.units[id].models.filter((m: any) => m.alive !== false).length, 0); });
    const a0 = await alive();
    await use.click();
    const r = await page.evaluate((u: string) => { const b = (window as any).__board; const h = b.session.history; return { last: h[h.length - 1].action.type, shot: !!b.session.state.units[u].flags?.has_shot, err: b.ui.error ?? '' }; }, KU);
    const a1 = await alive();
    check(r.last === 'USE_THROAT_SLITTAS' && r.err === '' && r.shot && a1 < a0, `Throat Slittas used: mortal wounds instead of shooting (${a0 - a1} enemy model(s) slain; the Kommandos have shot)`);
  }

  // Phase 5: FURY OF THE EMPEROR (Lions of the Emperor, unit_declares_charge) — Z4's Godot-built save cus11e_fury_pretrigger:
  // the Allarus (TERMINATOR, arrived from reserves) declares a charge on the Nobz with real clicks; the card is offered on it
  // and a click spends 1 CP for +2 to the charge roll
  {
    await page.goto(`${url}?save=cus11e_fury_pretrigger&phase=9&seed=1&auto=0`);
    await page.waitForSelector('body[data-ready="1"]', { timeout: 60000 });
    await page.evaluate(() => { const { ui, F } = (window as any).__board; for (let i = 0; i < 6; i++) { const w = F.pendingWindow(ui.session.state); if (!w) return; ui.run(F.declineWindowAction(w)); } });
    const AU = 'U_ALLARUS_CUSTODIANS_A';
    const SID = 'faction_ac_lions_of_the_emperor_fury_of_the_emperor';
    const cp = (): Promise<number> => page.evaluate(() => Number((window as any).__board.session.state.players['1'].cp));
    const cp0 = await cp();
    await clickUnit(AU);
    await clickUnit('U_NOBZ_A');
    await page.locator('#declare-charge').click();
    const card = page.locator(`#window button[data-ui="use-window"][data-stratagem="${SID}"]`);
    const targets = await card.evaluateAll((bs) => bs.map((b) => b.getAttribute('data-target')));
    check(targets.length >= 1 && targets.every((t) => t === AU), `DECLARE_CHARGE opens unit_declares_charge: FURY OF THE EMPEROR offered on the Allarus only (${targets.join(',')})`);
    await page.screenshot({ path: join(out, `board-p5-fury-of-the-emperor${SFX}.png`), fullPage: true });
    if (targets.length) {
      await card.first().click();
      const r = await page.evaluate((u: string) => { const b = (window as any).__board; const h = b.session.history; return { last: h[h.length - 1].action, fury: b.session.state.units[u].flags?.cus11e_fury_of_the_emperor, err: b.ui.error ?? '' }; }, AU);
      check(r.last.type === 'USE_WINDOW_STRATAGEM' && r.last.stratagem_id === SID && r.err === '' && Number(r.fury) === 2 && (await cp()) === cp0 - 1, `a click uses it: CP ${cp0} -> ${await cp()}, cus11e_fury_of_the_emperor = ${r.fury} (+2 to the charge roll)`);
    }
  }

  // Phase 5: GOLDEN LIGHT OF THE MOIRAIDES (Dread Host, unit_selected_to_ingress) — Z4's Godot-built save
  // cus11e_golden_light_pretrigger: the Allarus set up from reserves with real clicks (tray -> arrive -> board); the placement
  // is held behind the window, the card offered on the Allarus, and a click spends 2 CP, then the unit is placed
  {
    await page.goto(`${url}?save=cus11e_golden_light_pretrigger&phase=7&seed=1&auto=0`);
    await page.waitForSelector('body[data-ready="1"]', { timeout: 60000 });
    await page.evaluate(() => { const { ui, F } = (window as any).__board; for (let i = 0; i < 6; i++) { const w = F.pendingWindow(ui.session.state); if (!w) return; ui.run(F.declineWindowAction(w)); } });
    const AU = 'U_ALLARUS_CUSTODIANS_A';
    const SID = 'faction_ac_dread_host_golden_light_of_the_moiraides';
    const st = (): Promise<any> => page.evaluate((u: string) => { const b = (window as any).__board; const x = b.session.state.units[u]; return { cp: Number(b.session.state.players['1'].cp), status: x.status, placed: x.models.filter((m: any) => m.position).length, light: x.flags?.cus11e_golden_light, n: b.session.history.length, err: b.ui.error ?? '' }; }, AU);
    const s0 = await st();
    await page.locator(`#reserves button[data-unit="${AU}"]`).click();
    await page.locator('#reinforce #place-reserve').click();
    // Z4's tested placement: models at x = 6", 8", 10", y = 57" (the formation's anchor searched near it, setup)
    const spot = await page.evaluate(() => { const { ui } = (window as any).__board; for (const [x, y] of [[320, 2280], [280, 2280], [360, 2280], [320, 2240]]) if (ui.placementVerdict(x, y).valid) return { x, y }; return null; });
    check(spot !== null, `a legal arrival spot near (8", 57") (${JSON.stringify(spot)})`);
    if (spot) {
      const sp = await page.evaluate(([bx, by]: number[]) => { document.querySelector('#board')!.scrollIntoView({ block: 'start' }); const q = new DOMPoint(bx, by).matrixTransform(((document.querySelector('#board svg g.w40k-rot') ?? document.querySelector('#board svg')) as SVGGraphicsElement).getScreenCTM()!); return { x: q.x, y: q.y }; }, [spot.x, spot.y]);
      await page.mouse.move(sp.x, sp.y);
      await page.waitForFunction(() => document.querySelector('#board svg g.deploy-draft')?.getAttribute('data-valid') === 'true', undefined, { timeout: 10000 });
      // the whole arrival at the legal spot (BoardUI.placeAt): the board sets an arrival up model by model, as Godot (parity #11)
      await page.evaluate(([x, y]: number[]) => (window as any).__board.ui.placeAt(x, y), [spot.x, spot.y]);
      const card = page.locator(`#window button[data-ui="use-window"][data-stratagem="${SID}"]`);
      const targets = await card.evaluateAll((bs) => bs.map((b) => b.getAttribute('data-target')));
      const held = await st();
      check(targets.length >= 1 && targets.every((t) => t === AU) && held.placed === 0, `the placement is held behind unit_selected_to_ingress: GOLDEN LIGHT offered on the Allarus only (${targets.join(',')}; not placed yet)`);
      await page.screenshot({ path: join(out, `board-p5-golden-light${SFX}.png`), fullPage: true });
      if (targets.length) {
        await card.first().click();
        const s1 = await st();
        check(s1.err === '' && s1.cp === s0.cp - 2 && s1.light === true && s1.placed === 3, `a click uses it: CP ${s0.cp} -> ${s1.cp}, cus11e_golden_light set, then the held placement is made (${s1.placed} models on the board)`);
      }
    }
  }

  // Phase 5: SUPER-HEAVY WALKER MOBILE gamble (ISS-073, 24.35) — Godot fixture shw_walker_11e, U_STOMPA_TEST (P1)
  {
    await page.goto(`${url}?save=shw_walker_11e&phase=7&seed=1&auto=0`);
    await page.waitForSelector('body[data-ready="1"]', { timeout: 60000 });
    await clickUnit('U_TELEMON_HEAVY_DREADNOUGHT_I');
    check((await page.locator('#shw-mobile').count()) === 0, 'a WALKER that is not SUPER-HEAVY: no MOBILE gamble toggle');
    const SU = 'U_STOMPA_TEST';
    await clickUnit(SU);
    const box = page.locator(`#shw-mobile input[data-unit="${SU}"]`);
    check((await box.count()) === 1 && !(await box.isChecked()) && ((await page.locator('#shw-mobile').textContent()) ?? '').includes('Risk MOBILE (D6: 1 = battle-shock)'), 'SUPER-HEAVY WALKER: "Risk MOBILE (D6: 1 = battle-shock)", unticked');
    await box.click();
    check(await page.locator(`#shw-mobile input[data-unit="${SU}"]`).isChecked(), 'ticked before the move begins');
    await press('BEGIN_NORMAL_MOVE', SU);
    const begun = await page.evaluate(() => { const h = (window as any).__board.session.history; return h[h.length - 1].action; });
    const info = page.locator('#move-info');
    check(begun.type === 'BEGIN_NORMAL_MOVE' && begun.payload?.shw_mobile_gamble === true && (await info.getAttribute('data-shw-mobile')) === 'true' && ((await info.textContent()) ?? '').includes('MOBILE'),
      `BEGIN_NORMAL_MOVE carries shw_mobile_gamble; the move readout says MOBILE`);
    await page.screenshot({ path: join(out, `board-p5-shw-mobile${SFX}.png`), fullPage: true });
    // the drop stages STAGE_MODEL_MOVE (a 1" drag in the first legal direction); End This Unit's Move sends CONFIRM_UNIT_MOVE
    const lastType = (): Promise<string> => page.evaluate(() => { const h = (window as any).__board.session.history; return h[h.length - 1].action.type; });
    for (const [dx, dy] of [[0, 40], [0, -40], [40, 0], [-40, 0]]) {
      if ((await lastType()) === 'CONFIRM_UNIT_MOVE') break;
      await drag(SU, dx, dy);
      if ((await lastType()) === 'STAGE_MODEL_MOVE') await endUnitMove(page);
    }
    const end = await page.evaluate((u: string) => {
      const s = (window as any).__board.session;
      const h = s.history;
      return { type: h[h.length - 1].action.type, shocked: !!s.state.units[u].flags.battle_shocked };
    }, SU);
    const gamble = page.locator('#dice tr[data-context="shw_mobile_gamble"] .die');
    const d6 = (await gamble.count()) === 1 ? Number(await gamble.textContent()) : NaN;
    check(end.type === 'CONFIRM_UNIT_MOVE' && d6 >= 1 && d6 <= 6 && end.shocked === (d6 === 1), `move end (End This Unit's Move: CONFIRM_UNIT_MOVE): the MOBILE gamble D6 in the dice panel (${d6}) — battle-shocked: ${end.shocked}`);
    await page.screenshot({ path: join(out, `board-p5-shw-mobile-roll${SFX}.png`), fullPage: true });
  }
  // Phase 5: Turbo Boostas (Speedwaaagh!) — ork11e_orks_active, Warbikers Alpha. Speedwaaagh! is a removed 10e detachment
  // no 11e list can take, so the setup sets P1's detachment by hand (as Godot's test_ork_detachments_sweep _set_detachment)
  {
    await page.goto(`${url}?save=ork11e_orks_active&phase=7&seed=1&auto=0`);
    await page.waitForSelector('body[data-ready="1"]', { timeout: 60000 });
    const TU = 'U_WARBIKERS_A';
    await clickUnit(TU);
    // selecting sends BEGIN_NORMAL_MOVE (Godot), which opens unit_selected_to_move (War Horde FUNGUS-FUEL INJECTION): declined
    check(await has('#window button[data-ui="use-window"][data-stratagem="faction_ork_war_horde_fungus_fuel_injection"]'), 'selecting the Warbikers opens unit_selected_to_move (FUNGUS-FUEL INJECTION), as Godot');
    await page.locator('#decline-window').click();
    check((await page.locator('#turbo-boost').count()) === 0, 'War Horde: no turbo toggle');
    await page.evaluate(() => { const { ui } = (window as any).__board; ui.session.state.factions['1'].detachment = 'Speedwaaagh!'; ui.render(); }); // setup, not under test
    const box = page.locator(`#turbo-boost input[data-unit="${TU}"]`);
    check((await box.count()) === 1 && !(await box.isChecked()) && ((await page.locator('#turbo-boost').textContent()) ?? '').includes('Use turbo (Advance: flat 24", no charge)'), 'Speedwaaagh! SPEED FREEKS: "Use turbo (Advance: flat 24", no charge)", unticked');
    await box.click();
    await press('BEGIN_ADVANCE', TU);
    const adv = await page.evaluate(() => { const h = (window as any).__board.session.history; return h.map((x: any) => x.action).filter((a: any) => a.type === 'BEGIN_ADVANCE').pop(); });
    const info = page.locator('#move-info');
    check(adv?.payload?.turbo_boost === true && (await info.getAttribute('data-turbo')) === 'true' && Number(await info.getAttribute('data-cap')) === 24,
      `BEGIN_ADVANCE carries turbo_boost: no roll, cap ${await info.getAttribute('data-cap')}" (flat 24")`);
    check((await info.getAttribute('data-mode')) === 'ADVANCE' && ((await info.textContent()) ?? '').includes('turbo') && (await page.locator('#move-type').getAttribute('data-locked')) === 'true' && (await page.locator('#turbo-boost').count()) === 0, 'the Advance is locked: the turbo toggle is gone, the readout says turbo');
    await page.screenshot({ path: join(out, `board-p5-turbo${SFX}.png`), fullPage: true });
  }

  // Phase 5: MovementController's UNITS (MOVE / DISEMBARK) list and UnitSwitchConfirmDialog (cf_g01 live movement): a
  // board click on another unit while one has a staged move asks "Switch Unit?" (Keep / Switch to: auto-confirm);
  // a pick from the list switches without asking
  {
    await live('live=movement');
    const listRow = (u: string) => page.locator(`#move-units button[data-unit="${u}"]`);
    check((await page.locator('#move-units').count()) === 1 && /^Units \d+ of \d+ moved/.test(String(await page.locator('#move-units').textContent())), 'the units list is shown, with how many have moved');
    const A = 'U_PROSECUTORS_A', Bu = 'U_CUSTODIAN_GUARD_C';
    check(/To move$/.test(String(await listRow(A).textContent())) && /To move$/.test(String(await listRow(Bu).textContent())), 'both units listed "To move"');
    await listRow(A).click();
    const dA = await page.evaluate((u: string) => {
      const { session, F } = (window as any).__board;
      for (const r of [40, 80, 120]) for (let k = 0; k < 16; k++) { const dx = Math.round(r * Math.cos((k * Math.PI) / 8)), dy = Math.round(r * Math.sin((k * Math.PI) / 8)); if (session.trial(F.unitMoveActions(session.state, u, dx, dy, F.activeMove(session.state, u) ? null : 'BEGIN_NORMAL_MOVE', null, false)).valid) return [dx, dy]; }
      return null;
    }, A);
    if (dA) {
      await drag(A, dA[0], dA[1]);
      check(/Moving$/.test(String(await listRow(A).textContent())), `the staged unit is listed "Moving" ("${String(await listRow(A).textContent()).trim()}")`);
      // a new BEGIN_NORMAL_MOVE mid-move starts over in the engine: with models placed no move type can be pressed
      const lockedTypes = await page.locator('#move-type button').evaluateAll((bs) => bs.map((b: any) => b.disabled));
      check((await page.locator('#move-type').getAttribute('data-locked')) === 'true' && lockedTypes.length > 1 && lockedTypes.every(Boolean), `models placed: the move types are switched off (${lockedTypes.length}), so none can send the models back`);
      await page.screenshot({ path: join(out, `board-p5-move-units${SFX}.png`), fullPage: true });
      await clickUnit(Bu);
      const sw = page.locator('#unit-switch');
      check((await sw.count()) === 1 && /SWITCH UNIT\?/.test(String(await sw.textContent())) && /Do you want to switch to /.test(String(await sw.textContent())) && /'s unconfirmed move will be confirmed\./.test(String(await sw.textContent())), `a board click on ${Bu} asks first ("${String(await sw.textContent()).replace(/\s+/g, ' ').trim()}")`);
      await page.screenshot({ path: join(out, `board-p5-unit-switch${SFX}.png`), fullPage: true });
      await page.locator('#unit-switch-no').click();
      const keep = await page.evaluate((u: string) => ({ sel: (window as any).__board.ui.selected, pending: (window as any).__board.F.pendingUnconfirmedMove((window as any).__board.session.state, u) }), A);
      check((await sw.count()) === 0 && keep.sel === A && keep.pending, `Keep: ${A} stays selected, its move still staged`);
      await clickUnit(Bu);
      await page.locator('#unit-switch-yes').click();
      const sw2 = await page.evaluate(([a, b]: [string, string]) => { const st = (window as any).__board.session.state; return { sel: (window as any).__board.ui.selected, moved: st.units[a].flags?.moved === true, b }; }, [A, Bu]);
      check(sw2.sel === Bu && sw2.moved, `Switch to: ${A}'s move confirmed (flags.moved), ${Bu} selected`);
      // a list pick while staged switches without asking (auto-confirm)
      const dB = await page.evaluate((u: string) => {
        const { session, F } = (window as any).__board;
        for (const r of [40, 80, 120]) for (let k = 0; k < 16; k++) { const dx = Math.round(r * Math.cos((k * Math.PI) / 8)), dy = Math.round(r * Math.sin((k * Math.PI) / 8)); if (session.trial(F.unitMoveActions(session.state, u, dx, dy, F.activeMove(session.state, u) ? null : 'BEGIN_NORMAL_MOVE', null, false)).valid) return [dx, dy]; }
        return null;
      }, Bu);
      const other = await page.evaluate((b: string) => [...document.querySelectorAll('#move-units button[data-status="not_moved"]')].map((x) => x.getAttribute('data-unit')).find((u) => u && u !== b) ?? '', Bu);
      if (dB && other) {
        await drag(Bu, dB[0], dB[1]);
        await listRow(other).click();
        const l = await page.evaluate(([b]: [string]) => ({ sel: (window as any).__board.ui.selected, moved: (window as any).__board.session.state.units[b].flags?.moved === true, dlg: !!document.querySelector('#unit-switch') }), [Bu]);
        check(!l.dlg && l.moved && l.sel === other, `a list pick (${other}) switches without asking and confirms ${Bu}'s staged move`);
      }
    }
  }

  // Phase 5: MovementController drag keys (T03): SHIFT mid-drag drops a corner (the path is staged leg by leg and the
  // engine sums it), ENTER drops the model at the ghost; Ctrl held while dragging snaps the carried model to the 0.5" grid
  {
    await live('live=movement');
    const WU = 'U_CUSTODIAN_GUARD_C';
    // the path of the ONE model pressed (a plain drag carries that model, as Godot's MovementController)
    const legs = await page.evaluate((u: string) => {
      const { session, F } = (window as any).__board;
      const m = session.state.units[u].models.find((q: any) => q.alive !== false);
      const only = new Set([`${u}/${m.id}`]);
      const dirs = [[0, -1], [0, 1], [1, 0], [-1, 0]];
      for (const [ax, ay] of dirs) for (const [bx, by] of dirs) {
        if (ax === bx && ay === by) continue;
        const l1 = { dx: ax * 40, dy: ay * 40 }, l2 = { dx: (ax + bx) * 40, dy: (ay + by) * 40 };
        if (l2.dx === 0 && l2.dy === 0) continue;
        if (session.trial(F.unitPathActions(session.state, u, [l1, l2], 'BEGIN_NORMAL_MOVE', only)).valid) return [l1, l2];
      }
      return null;
    }, WU);
    check(legs !== null, `a legal two-leg path for ${WU}'s first model (${JSON.stringify(legs)})`);
    if (legs) {
      const a = await screenOf(WU);
      const c = await screenOf(WU, legs[0].dx, legs[0].dy);
      const b = await screenOf(WU, legs[1].dx, legs[1].dy);
      await page.mouse.move(a.x, a.y);
      await page.mouse.down();
      await page.mouse.move(c.x, c.y, { steps: 8 });
      await page.keyboard.press('Shift');
      await page.mouse.move(b.x, b.y, { steps: 8 });
      await page.waitForFunction(() => !!document.querySelector('#board svg g.ghost g.drag-waypoints'), undefined, { timeout: 5000 }).catch(() => undefined);
      check((await page.locator('#board svg g.ghost g.drag-waypoints[data-count="1"] circle.waypoint').count()) === 1, 'SHIFT mid-drag: one corner on the path (drag-waypoints)');
      await page.screenshot({ path: join(out, `board-p5-drag-waypoint${SFX}.png`), fullPage: true });
      await page.keyboard.press('Enter');
      await page.mouse.up();
      const sm = await page.evaluate((u: string) => { const md = (window as any).__board.session.state.phase_state.movement.active_moves[u]; return { n: (md?.staged_moves ?? []).length, used: Number(md?.staged_moves?.[0]?.total_distance ?? -1) }; }, WU);
      const want = (Math.hypot(legs[0].dx, legs[0].dy) + Math.hypot(legs[1].dx - legs[0].dx, legs[1].dy - legs[0].dy)) / 40;
      check(sm.n > 0 && Math.abs(sm.used - want) < 0.15, `ENTER dropped at the ghost; the path is staged via the corner (${sm.used.toFixed(2)}" used, path ${want.toFixed(2)}")`);
      // Ctrl snap: reset, then a drag with Ctrl held (after the press: Ctrl at the press is the multi-select toggle)
      await page.locator('#reset-unit').click();
      const s0 = await screenOf(WU);
      const s1 = await screenOf(WU, 13, -27);
      await page.mouse.move(s0.x, s0.y);
      await page.mouse.down();
      await page.mouse.move(s1.x, s1.y, { steps: 6 });
      await page.keyboard.down('Control');
      await page.mouse.move(s1.x + 1, s1.y, { steps: 2 });
      await page.mouse.up();
      await page.keyboard.up('Control');
      const snap = await page.evaluate((u: string) => { const md = (window as any).__board.session.state.phase_state.movement.active_moves[u]; return (md?.staged_moves ?? []).map((x: any) => [x.dest.x, x.dest.y]); }, WU);
      const onGrid = (v: number) => Math.abs(v - Math.round(v / 20) * 20) < 0.02; // the drop rounds dx / dy to 0.01px
      check(snap.length > 0 && snap.some(([x, y]: number[]) => onGrid(x) && onGrid(y)), `Ctrl while dragging: the carried model lands on the 0.5" grid (${JSON.stringify(snap.map(([x, y]: number[]) => [Math.round(x * 100) / 100, Math.round(y * 100) / 100]))})`);
      await page.locator('#reset-unit').click();
    }
  }

  // Phase 5: rotation (MovementController Q / E, 15° — rotate_left / rotate_right) on a vehicle's base, ork11e_orks_active
  // P1 Movement: Q/E while the model is carried turns the ghost and the drop stages the turn; ⟲ / ⟳ (or Q/E) on the
  // staged unit turn it in place (pad_rotate_model_in_place); a round base without a flying stem has no turn
  {
    await page.goto(`${url}?save=ork11e_orks_active&phase=7&seed=1&auto=0`);
    await page.waitForSelector('body[data-ready="1"]', { timeout: 60000 });
    const pick = await page.evaluate(() => {
      const { session, F, ui } = (window as any).__board;
      const st = session.state;
      for (const a of ui.available().actions) {
        if (a.type !== 'BEGIN_NORMAL_MOVE') continue;
        const u = String(a.actor_unit_id);
        const keys: string[] = F.pivotableKeys(st, u);
        if (keys.length === 1 && F.allGroupKeys(st, u).length === 1) return { u, key: keys[0], rot0: Number(st.units[u].models.find((m: any) => m.alive !== false).rotation ?? 0) };
      }
      return null;
    });
    check(pick !== null, `a single-model unit on a pivotable base can move (${JSON.stringify(pick)})`);
    if (pick) {
      const RU = pick.u;
      await clickUnit(RU);
      if (await has('#decline-window')) await page.locator('#decline-window').click();
      const d = await page.evaluate(([u, key]: [string, string]) => {
        const { session, F } = (window as any).__board;
        const st = session.state;
        for (const r of [40, 80, 120])
          for (let k = 0; k < 16; k++) {
            const dx = Math.round(r * Math.cos((k * Math.PI) / 8)), dy = Math.round(r * Math.sin((k * Math.PI) / 8));
            const acts = F.unitMoveActions(st, u, dx, dy, F.activeMove(st, u) ? null : 'BEGIN_NORMAL_MOVE', null, false, new Map([[key, F.ROTATE_STEP]]));
            if (session.trial(acts).valid) return [dx, dy];
          }
        return null;
      }, [RU, pick.key]);
      check(d !== null, `a legal turned 1-3" drag for ${RU} (${JSON.stringify(d)})`);
      if (d) {
        await drag(RU, d[0], d[1], async () => {
          await page.keyboard.press('e');
          await page.waitForFunction(() => !!document.querySelector('#board svg g.ghost .ghost-model[data-turn="15"]'), undefined, { timeout: 5000 }).catch(() => undefined);
          check((await page.locator('#board svg g.ghost .ghost-model[data-turn="15"]').count()) === 1, 'E while carrying: the ghost base turns 15°');
          await page.screenshot({ path: join(out, `board-p5-rotate-drag${SFX}.png`), fullPage: true });
        });
        const rotOf = (): Promise<number> => page.evaluate((u: string) => { const sm = (window as any).__board.session.state.phase_state.movement.active_moves[u]?.staged_moves ?? []; return sm.length ? Number(sm[0].rotation) : NaN; }, RU);
        const deg = (r: number): number => Math.round(((r - pick.rot0) * 180) / Math.PI);
        check(deg(await rotOf()) === 15, `the drop staged the turn (+${deg(await rotOf())}°)`);
        check(await has(`#unit-move[data-unit="${RU}"][data-pivot="true"] #rotate-left`) && await has('#unit-move #rotate-right'), 'the staged vehicle shows ⟲ 15° / ⟳ 15°');
        await page.locator('#rotate-left').click();
        await page.locator('#rotate-left').click();
        check(deg(await rotOf()) === -15, `⟲ twice turns it in place to ${deg(await rotOf())}°`);
        await page.keyboard.press('e');
        check(deg(await rotOf()) === 0, `E (not carrying) turns the staged unit in place (${deg(await rotOf())}°)`);
        await page.locator('#rotate-right').click();
        await page.screenshot({ path: join(out, `board-p5-rotate-in-place${SFX}.png`), fullPage: true });
        // right-drag (MovementController._start_model_rotation / _update_model_rotation): Godot turns the model being
        // CARRIED, so the right button goes down while the left drag is held (a chorded press); the mouse angle round the
        // ghost's centre turns it, the right release hands back to the drag, the drop stages the turn (and the move)
        const pts = await page.evaluate((u: string) => {
          const st = (window as any).__board.session.state;
          const sm = st.phase_state.movement.active_moves[u]?.staged_moves?.[0];
          const m = st.units[u].models.find((q: any) => q.alive !== false);
          const c = sm ? sm.dest : m.position;
          const svg = document.querySelector('#board svg') as SVGSVGElement;
          document.querySelector('#board')!.scrollIntoView({ block: 'start' });
          const at = (x: number, y: number) => { const q = new DOMPoint(x, y).matrixTransform(((svg.querySelector('g.w40k-rot') as SVGGraphicsElement | null) ?? svg).getScreenCTM()!); return { x: q.x, y: q.y }; };
          const g = { x: c.x + 8, y: c.y }; // the ghost's centre after the 8 px carry
          return { grab: at(c.x + 20, c.y), carry: at(c.x + 28, c.y), turn: at(g.x + 20 * Math.cos(Math.PI / 6), g.y + 20 * Math.sin(Math.PI / 6)), c };
        }, RU);
        const r0 = deg(await rotOf());
        await page.mouse.move(pts.grab.x, pts.grab.y);
        await page.mouse.down();
        await page.mouse.move(pts.carry.x, pts.carry.y, { steps: 4 });
        await page.mouse.down({ button: 'right' });
        await page.mouse.move(pts.turn.x, pts.turn.y, { steps: 6 });
        const gt = Number(await page.locator('#board svg g.ghost .ghost-model[data-turn]').getAttribute('data-turn').catch(() => 'NaN'));
        check(Math.abs(gt - (r0 + 30)) <= 2 || Math.abs(gt - 30) <= 2, `right button while carrying: the ghost base turns (${gt}°)`);
        await page.screenshot({ path: join(out, `board-p5-rotate-right-drag${SFX}.png`), fullPage: true });
        await page.mouse.up({ button: 'right' });
        check((await page.locator('#ctx-menu, .ctx-menu, #unit-context-menu').count()) === 0, 'no unit menu for the right press while carrying');
        await page.mouse.up();
        const r1 = deg(await rotOf());
        check(Math.abs(r1 - r0 - 30) <= 2, `the drop staged the carried model's turn (${r1 - r0}°, 30° asked)`);
        // the other release order: the left lets go mid-turn (a pointermove, buttons = 2), then the right (the pointerup,
        // the last button up) — the drag must end there and drop, not leave the ghost following a button-less mouse
        const pts2 = await page.evaluate((u: string) => {
          const st = (window as any).__board.session.state;
          const sm = st.phase_state.movement.active_moves[u]?.staged_moves?.[0];
          const m = st.units[u].models.find((q: any) => q.alive !== false);
          const c = sm ? sm.dest : m.position;
          const svg = document.querySelector('#board svg') as SVGSVGElement;
          const at = (x: number, y: number) => { const q = new DOMPoint(x, y).matrixTransform(((svg.querySelector('g.w40k-rot') as SVGGraphicsElement | null) ?? svg).getScreenCTM()!); return { x: q.x, y: q.y }; };
          const g = { x: c.x + 8, y: c.y };
          return { grab: at(c.x + 20, c.y), carry: at(c.x + 28, c.y), turn: at(g.x + 20 * Math.cos(Math.PI / 6), g.y + 20 * Math.sin(Math.PI / 6)), away: at(c.x + 60, c.y + 60) };
        }, RU);
        await page.mouse.move(pts2.grab.x, pts2.grab.y);
        await page.mouse.down();
        await page.mouse.move(pts2.carry.x, pts2.carry.y, { steps: 4 });
        await page.mouse.down({ button: 'right' });
        await page.mouse.up(); // the left first
        await page.mouse.move(pts2.turn.x, pts2.turn.y, { steps: 6 });
        await page.mouse.up({ button: 'right' });
        const r2 = deg(await rotOf());
        check(Math.abs(r2 - r1 - 30) <= 2, `left released before right: the right release drops the turn (${r2 - r1}°, 30° asked)`);
        await page.mouse.move(pts2.away.x, pts2.away.y, { steps: 4 });
        check((await page.locator('#board svg g.ghost .ghost-model').count()) === 0, 'left released before right: no ghost left following the button-less mouse');
        check(deg(await rotOf()) === r2, 'left released before right: nothing more staged by the button-less move');
        // back to +15° so the confirm check below holds
        await page.evaluate(([u, rot]: [string, number]) => { const { ui, F } = (window as any).__board; const st = ui.session.state; ui.runAll(F.rotateInPlaceActions(st, u, F.pivotableKeys(st, u), rot)); }, [RU, (-(r2 - 15) * Math.PI) / 180] as [string, number]);
        check(await endUnitMove(page), "End This Unit's Move after the turn");
        const fin = await page.evaluate((u: string) => Number((window as any).__board.session.state.units[u].models.find((m: any) => m.alive !== false).rotation ?? 0), RU);
        check(deg(fin) === 15, `CONFIRM_UNIT_MOVE wrote the turn (${deg(fin)}°)`);
      }
    }
  }

  // Phase 5: the unit's move readout + mode buttons (BEGIN_* / REMAIN_STATIONARY / RESET_UNIT_MOVE)
  {
    await live('live=movement');
    const MU = 'U_CUSTODIAN_GUARD_E';
    const hm = await page.locator('#board').getAttribute('data-hash');
    await clickUnit(MU);
    check((await page.locator('#move-info').getAttribute('data-mode')) === '' && ((await page.locator('#move-info').textContent()) ?? '').includes('not moved'), 'move readout: not moved, Move shown');
    check(await has(`#actions button[data-action-type="REMAIN_STATIONARY"][data-unit="${MU}"]`), 'REMAIN_STATIONARY offered as a unit button');
    await press('BEGIN_NORMAL_MOVE', MU);
    check((await page.locator('#move-info').getAttribute('data-mode')) === 'NORMAL' && Number(await page.locator('#move-info').getAttribute('data-cap')) > 0, `move readout after BEGIN_NORMAL_MOVE: NORMAL, cap ${await page.locator('#move-info').getAttribute('data-cap')}"`);
    check(Number(await page.locator('#move-info').getAttribute('data-left')) === Number(await page.locator('#move-info').getAttribute('data-cap')), 'nothing spent yet: left = cap');
    check(Number(await page.locator('#board svg g.er-overlay').getAttribute('data-count')) > 0, 'move under way: engagement-range rings around the enemy models');
    await page.screenshot({ path: join(out, `board-p5-move-info${SFX}.png`), fullPage: true });
    check(await has(`#unit-move[data-unit="${MU}"] #reset-unit[data-action-type="RESET_UNIT_MOVE"]`) && await has(`#unit-move #end-unit-move`) && await has(`#unit-move #undo-model`), "RESET_UNIT_MOVE offered once the move began (the unit's move buttons: Undo Model / Reset Unit / End This Unit's Move)");
    await page.locator('#reset-unit').click();
    check((await page.locator('#move-info').getAttribute('data-mode')) === '', 'reset: the move is gone (not moved)');
    check((await page.locator('#board svg g.er-overlay').count()) === 0, 'reset: no rings');
    await press('REMAIN_STATIONARY', MU);
    const last = await page.evaluate(() => { const h = (window as any).__board.session.history; return h[h.length - 1].action.type; });
    check(last === 'REMAIN_STATIONARY' && (await page.locator('#board').getAttribute('data-hash')) !== hm, `REMAIN_STATIONARY dispatched (${last})`);
  }

  // Phase 5: multi-select group drag (MovementController selected_models: drag box / Ctrl-click / Ctrl+A, formation kept, partial drop)
  {
    await live('live=movement');
    const GU = 'U_CUSTODIAN_GUARD_C';
    await clickUnit(GU);
    const gs = page.locator('#group-select');
    check((await gs.count()) === 1 && Number(await gs.getAttribute('data-count')) === 0 && (await gs.locator('button[data-ui="box-select"]').count()) === 1, 'group select: the Models row with Box select, nothing selected');
    type M = { id: string; x: number; y: number };
    // where each model is drawn: its staged spot (STAGE_MODEL_MOVE, before End This Unit's Move), else its position
    const models = (): Promise<M[]> => page.evaluate((u: string) => {
      const st = (window as any).__board.session.state;
      const sm: any[] = st.phase_state?.movement?.active_moves?.[u]?.staged_moves ?? [];
      return st.units[u].models.filter((m: any) => m.alive !== false).map((m: any) => { const d = sm.find((x: any) => String(x.model_id) === String(m.id))?.dest; return { id: String(m.id), x: d ? d.x : m.position.x, y: d ? d.y : m.position.y }; });
    }, GU);
    const at = (x: number, y: number): Promise<{ x: number; y: number }> =>
      page.evaluate(([bx, by]: [number, number]) => {
        document.querySelector('#board')!.scrollIntoView({ block: 'start' });
        const svg = document.querySelector('#board svg') as SVGSVGElement;
        const q = new DOMPoint(bx, by).matrixTransform(((svg.querySelector('g.w40k-rot') as SVGGraphicsElement | null) ?? svg).getScreenCTM()!);
        return { x: q.x, y: q.y };
      }, [x, y]);
    const ms0 = (await models()).sort((a, b) => a.x - b.x);
    const [m1, m2, m3] = ms0;
    // the box around the two left-most models (Shift-drag on desktop, the Box select button on the phone)
    if (PHONE) {
      await gs.locator('button[data-ui="box-select"]').click();
      check((await page.locator('#group-select').getAttribute('data-armed')) === 'true', 'Box select armed (touch)');
    } else await page.keyboard.down('Shift');
    const b0 = await at(m1.x - 34, m1.y - 50);
    const b1 = await at(m2.x + 34, m2.y + 50);
    await page.mouse.move(b0.x, b0.y);
    await page.mouse.down();
    await page.mouse.move(b1.x, b1.y, { steps: 8 });
    check(Number(await page.locator('#board svg g.select-box').getAttribute('data-count')) === 2, 'drag box: rings preview the 2 models inside it');
    await page.mouse.up();
    if (!PHONE) await page.keyboard.up('Shift');
    const n = async (): Promise<number> => Number(await page.locator('#group-select').getAttribute('data-count'));
    check((await n()) === 2 && (await page.locator('#board svg g.group-select circle.group-ring').count()) === 2 && (await page.locator('#board svg g.select-box').count()) === 0, `drag box: 2 models selected, ringed (${await n()})`);
    await page.screenshot({ path: join(out, `board-p5-group-box${SFX}.png`), fullPage: true });
    // Ctrl-click toggles a model in and out
    const ctrlClick = async (): Promise<void> => {
      const c3 = await at(m3.x, m3.y);
      await page.keyboard.down('Control');
      await page.mouse.move(c3.x, c3.y);
      await page.mouse.down();
      await page.mouse.up();
      await page.keyboard.up('Control');
    };
    await ctrlClick();
    check((await n()) === 3 && (await page.locator(`#board svg g.group-select circle.group-ring[data-key="${GU}/${m3.id}"]`).count()) === 1, 'Ctrl-click adds a model (3 selected)');
    await ctrlClick();
    check((await n()) === 2, 'Ctrl-click again removes it (2 selected)');
    // drag one ringed model: the two move together, formation kept; the others stay
    const h0 = await page.locator('#board').getAttribute('data-hash');
    const g0 = await at(m1.x, m1.y);
    const g1 = await at(m1.x, m1.y - 40);
    await page.mouse.move(g0.x, g0.y);
    await page.mouse.down();
    await page.mouse.move(g1.x, g1.y, { steps: 10 });
    await page.waitForFunction(() => { const g = document.querySelector('#board svg g.ghost'); return !!g && g.getAttribute('data-valid') !== ''; }, undefined, { timeout: 10000 });
    const gr = page.locator('#board svg g.group-readout');
    check((await gr.count()) === 1 && Number(await gr.getAttribute('data-count')) === 2 && ((await gr.locator('text').allTextContents()).join(' ')).includes('Group Max Used'), `group drag: Group Max Used / Min Left readout (${(await gr.locator('text').allTextContents()).join(' · ')})`);
    check((await page.locator('#board svg g.ghost g.ghost-model').count()) === 2 && (await page.locator('#board svg g.ghost').getAttribute('data-valid')) === 'true', 'group drag: 2 green ghosts');
    await page.screenshot({ path: join(out, `board-p5-group-drag${SFX}.png`), fullPage: true });
    await page.mouse.up();
    const ms1 = await models();
    const moved = (id: string): number => { const a = ms0.find((m) => m.id === id)!, b = ms1.find((m) => m.id === id)!; return Math.hypot(b.x - a.x, b.y - a.y); };
    check((await page.locator('#board').getAttribute('data-hash')) !== h0 && Math.abs(moved(m1.id) - 40) < 1.5 && Math.abs(moved(m2.id) - 40) < 1.5 && ms0.slice(2).every((m) => moved(m.id) < 0.01), `group drop: ${m1.id} ${moved(m1.id).toFixed(1)}px, ${m2.id} ${moved(m2.id).toFixed(1)}px, the rest 0`);
    const a1 = ms1.find((m) => m.id === m1.id)!, a2 = ms1.find((m) => m.id === m2.id)!;
    check(Math.abs((a2.x - a1.x) - (m2.x - m1.x)) < 0.01 && Math.abs((a2.y - a1.y) - (m2.y - m1.y)) < 0.01, 'formation kept (same offset between the two)');
    check((await n()) === 2, 'the group stays selected after a full drop');
    // Ctrl+A selects the whole unit, Escape clears
    await page.keyboard.press('Control+a');
    check((await n()) === ms0.length, `Ctrl+A: all ${ms0.length} models`);
    await page.keyboard.press('Escape');
    check((await n()) === 0 && (await page.locator('#board svg g.group-select').count()) === 0, 'Escape clears the selection');
    // partial placement: a drop where only some of the group fit (the rest stay selected)
    const part = await page.evaluate((u: string) => {
      const { session, F } = (window as any).__board;
      const st = session.state;
      const keys: string[] = F.allGroupKeys(st, u);
      const ok = (dx: number, dy: number, only: string[]) => session.trial(F.unitMoveActions(st, u, dx, dy, F.activeMove(st, u) ? null : 'BEGIN_NORMAL_MOVE', new Set(only))).valid;
      const fate = (dx: number, dy: number) => {
        if (ok(dx, dy, keys)) return null;
        const good = keys.filter((k) => ok(dx, dy, [k]));
        return good.length > 0 && good.length < keys.length && ok(dx, dy, good) ? good.join(',') : null;
      };
      for (const r of [80, 120, 60, 100, 140])
        for (let a = 0; a < 24; a++) {
          const dx = Math.round(r * Math.cos((a * Math.PI) / 12)), dy = Math.round(r * Math.sin((a * Math.PI) / 12));
          const f = fate(dx, dy);
          if (f && [[3, 0], [-3, 0], [0, 3], [0, -3]].every(([ex, ey]) => fate(dx + ex, dy + ey) === f)) return { dx, dy, good: f.split(',') };
        }
      return null;
    }, GU);
    check(part !== null, `a partial group drop exists (${JSON.stringify(part)})`);
    if (part) {
      await page.locator('#group-select button[data-ui="group-all"]').click();
      check((await n()) === ms0.length, 'Select all button');
      const grab = ms1.find((m) => part.good.includes(`${GU}/${m.id}`))!;
      const p0 = await at(grab.x, grab.y);
      const p1 = await at(grab.x + part.dx, grab.y + part.dy);
      await page.mouse.move(p0.x, p0.y);
      await page.mouse.down();
      await page.mouse.move(p1.x, p1.y, { steps: 10 });
      await page.waitForFunction(() => Number(document.querySelector('#board svg g.group-readout')?.getAttribute('data-placeable') ?? -1) >= 0 && document.querySelector('#board svg g.ghost')?.getAttribute('data-valid') === 'false', undefined, { timeout: 10000 }).catch(() => undefined);
      await page.waitForFunction(() => !!document.querySelector('#board svg g.ghost g.ghost-model[data-placeable]'), undefined, { timeout: 10000 }).catch(() => undefined);
      const pl = Number(await page.locator('#board svg g.group-readout').getAttribute('data-placeable'));
      check(pl === part.good.length && ((await page.locator('#board svg g.group-readout text').allTextContents()).join(' ')).includes(`${pl} of ${ms0.length} models can be placed here`), `partial: "${pl} of ${ms0.length} models can be placed here"`);
      check((await page.locator('#board svg g.ghost g.ghost-model[data-placeable="false"]').count()) === ms0.length - pl && (await page.locator('#board svg g.ghost g.ghost-model[data-placeable="true"]').count()) === pl, 'partial: green ghosts for the placed, red for the blocked');
      await page.screenshot({ path: join(out, `board-p5-group-partial${SFX}.png`), fullPage: true });
      await page.mouse.up();
      const ms2 = await models();
      const went = ms2.filter((m) => { const a = ms1.find((q) => q.id === m.id)!; return Math.hypot(m.x - a.x, m.y - a.y) > 1; }).map((m) => `${GU}/${m.id}`).sort();
      check(JSON.stringify(went) === JSON.stringify([...part.good].sort()), `partial drop: only the placeable models moved (${went.join(' ')})`);
      check((await n()) === ms0.length - pl && ((await page.locator('#group-select .group-note').textContent()) ?? '').startsWith(`Placed ${pl} of ${ms0.length} models`), `partial drop: the ${ms0.length - pl} blocked stay selected + "${await page.locator('#group-select .group-note').textContent()}"`);
      // Movement drag modes (Godot MovementController: _start_model_drag carries the ONE model pressed; Ctrl+A / a box then
      // a drag moves the picked group; web: Shift-drag the whole unit, .llm/web-deviations.md). Reset, nothing picked:
      await page.locator('#reset-unit').click();
      await page.keyboard.press('Escape');
      const ms3 = await models();
      check((await n()) === 0 && ms3.every((m) => { const a = ms0.find((q) => q.id === m.id)!; return Math.hypot(m.x - a.x, m.y - a.y) < 0.01; }), 'drag modes: reset, nothing picked');
      // a plain drag of a model moves that model only
      const one = ms0.find((m) => part.good.includes(`${GU}/${m.id}`))!;
      const o0 = await at(one.x, one.y);
      const o1 = await at(one.x, one.y - 40);
      await page.mouse.move(o0.x, o0.y);
      await page.mouse.down();
      await page.mouse.move(o1.x, o1.y, { steps: 10 });
      await page.waitForFunction(() => { const g = document.querySelector('#board svg g.ghost'); return !!g && g.getAttribute('data-valid') !== ''; }, undefined, { timeout: 10000 });
      check((await page.locator('#board svg g.ghost g.ghost-model').count()) === 1 && (await page.locator('#drag-hint[data-kind="move"]').count()) === 1, `plain drag: the ghost is the one model pressed (${await page.locator('#board svg g.ghost g.ghost-model').count()} ghost)`);
      await page.mouse.up();
      const ms4 = await models();
      const went4 = ms4.filter((m) => { const a = ms0.find((q) => q.id === m.id)!; return Math.hypot(m.x - a.x, m.y - a.y) > 1; }).map((m) => m.id);
      check(JSON.stringify(went4) === JSON.stringify([one.id]) && (await n()) === 0, `plain drag: only model ${one.id} is staged, nothing left picked (moved ${JSON.stringify(went4)})`);
      await page.screenshot({ path: join(out, `board-move-plain-one${SFX}.png`), fullPage: true });
      // Shift-drag: the whole unit; dropped where only some fit, those are staged and the rest stay picked with a note
      await page.locator('#reset-unit').click();
      const ms5 = await models();
      const grab5 = ms5.find((m) => part.good.includes(`${GU}/${m.id}`))!;
      const s0 = await at(grab5.x, grab5.y);
      const s1 = await at(grab5.x + part.dx, grab5.y + part.dy);
      await page.keyboard.down('Shift');
      await page.mouse.move(s0.x, s0.y);
      await page.mouse.down();
      await page.mouse.move(s1.x, s1.y, { steps: 10 });
      await page.waitForFunction(() => document.querySelector('#board svg g.ghost')?.getAttribute('data-valid') === 'false', undefined, { timeout: 10000 }).catch(() => undefined);
      check((await page.locator('#board svg g.ghost g.ghost-model').count()) === ms0.length, `Shift-drag: the ghost is the whole unit (${await page.locator('#board svg g.ghost g.ghost-model').count()}/${ms0.length})`);
      await page.mouse.up();
      await page.keyboard.up('Shift');
      const ms6 = await models();
      const went6 = ms6.filter((m) => { const a = ms5.find((q) => q.id === m.id)!; return Math.hypot(m.x - a.x, m.y - a.y) > 1; }).map((m) => `${GU}/${m.id}`).sort();
      const note6 = (await page.locator('#group-select .group-note').textContent().catch(() => '')) ?? '';
      check(JSON.stringify(went6) === JSON.stringify([...part.good].sort()) && (await n()) === ms0.length - part.good.length && note6.startsWith(`Placed ${part.good.length} of ${ms0.length} models`),
        `Shift-drag refused for the whole unit: the ${part.good.length} that fit are staged, the ${ms0.length - part.good.length} blocked stay picked ("${note6}")`);
      await page.screenshot({ path: join(out, `board-move-shift-partial${SFX}.png`), fullPage: true });
      // Shift-drag a whole legal step: every model staged, nothing left picked
      await page.locator('#reset-unit').click();
      await page.keyboard.press('Escape');
      const ms7 = await models();
      const st7 = await page.evaluate((u: string) => {
        const { session, F } = (window as any).__board;
        const st = session.state;
        for (const r of [40, 60, 80]) for (let a = 0; a < 16; a++) {
          const dx = Math.round(r * Math.cos((a * Math.PI) / 8)), dy = Math.round(r * Math.sin((a * Math.PI) / 8));
          if (session.trial(F.unitMoveActions(st, u, dx, dy, F.activeMove(st, u) ? null : 'BEGIN_NORMAL_MOVE')).valid) return [dx, dy];
        }
        return null;
      }, GU);
      check(st7 !== null, `a legal whole-unit step for ${GU} (${JSON.stringify(st7)})`);
      if (st7) {
        const w0 = await at(ms7[0].x, ms7[0].y);
        const w1 = await at(ms7[0].x + st7[0], ms7[0].y + st7[1]);
        await page.keyboard.down('Shift');
        await page.mouse.move(w0.x, w0.y);
        await page.mouse.down();
        await page.mouse.move(w1.x, w1.y, { steps: 10 });
        await page.mouse.up();
        await page.keyboard.up('Shift');
        const ms8 = await models();
        const all8 = ms8.every((m) => { const a = ms7.find((q) => q.id === m.id)!; return Math.abs(m.x - a.x - st7[0]) < 1 && Math.abs(m.y - a.y - st7[1]) < 1; });
        check(all8 && (await n()) === 0, `Shift-drag: the whole unit staged by the step, nothing left picked (${ms8.length} models)`);
        await page.screenshot({ path: join(out, `board-move-shift-unit${SFX}.png`), fullPage: true });
        // MovementController._on_unit_move_confirmed: the confirm clears the multi-selection and the unit's activation is
        // spent (active_unit_id / active_mode cleared): a drag on it no longer carries anything
        await page.locator('#group-select button[data-ui="group-all"]').click();
        check((await n()) === ms0.length, 'before the confirm: Select all picks the staged unit');
        await page.locator('#end-unit-move').click();
        const done = await page.evaluate((u: string) => (window as any).__board.session.state.phase_state.movement.active_moves[u]?.completed === true, GU);
        check(done && (await page.evaluate(() => (window as any).__board.ui.group.size)) === 0, `End This Unit's Move: ${GU}'s move is completed and its picked models are let go (Godot clears the selection on the confirm)`);
        const hDone = await page.locator('#board').getAttribute('data-hash');
        const ms9 = await models();
        const c0 = await at(ms9[0].x, ms9[0].y);
        const c1 = await at(ms9[0].x, ms9[0].y - 40);
        await page.keyboard.down('Shift');
        await page.mouse.move(c0.x, c0.y);
        await page.mouse.down();
        await page.mouse.move(c1.x, c1.y, { steps: 8 });
        const ghostDone = await page.locator('#board svg g.ghost').count();
        await page.mouse.up();
        await page.keyboard.up('Shift');
        check(ghostDone === 0 && (await page.locator('#board').getAttribute('data-hash')) === hDone, `a confirmed unit does not drag again (no ghost, nothing sent: ${ghostDone} ghost)`);
      }
      if (await page.locator('#reset-unit').count()) await page.locator('#reset-unit').click();
    }
  }

  // Phase 5: Ork GRAB IT! (Wreckas) — the unit_has_shot card, then the same reactive-move panel (ORK11E_REACTIVE_MOVE_*):
  // a normal move of up to 6" that must end within range of an objective. Godot save ork11e_orks_active; TEST SETUP: P1's
  // list gains Wreckas (&detachments) — no recorded Ork army takes it. Setup (not under test): the Tankbustas shoot.
  {
    await page.goto(`${url}?save=ork11e_orks_active&phase=8&seed=7&auto=0&detachments=1:Wreckas`);
    await page.waitForSelector('body[data-ready="1"]', { timeout: 60000 });
    const GU = 'U_TANKBUSTAS_A';
    const shot = await page.evaluate((u: string) => {
      const { ui, F } = (window as any).__board;
      const s = ui.session;
      const decl = () => { for (let i = 0; i < 8; i++) { const w = F.pendingWindow(s.state); if (!w || JSON.stringify(w).includes('grab_it')) return; ui.run(F.declineWindowAction(w)); } };
      decl();
      ui.run({ type: 'SELECT_SHOOTER', actor_unit_id: u });
      decl();
      const enemies = Object.keys(s.state.units).filter((id) => s.state.units[id].owner !== s.state.meta.active_player);
      const t = enemies.find((id) => F.shootingAssignActions(s.ctx, s.state, u, id).length > 0);
      ui.run({ type: 'SHOOT', actor_unit_id: u, payload: { assignments: F.shootingAssignActions(s.ctx, s.state, u, t).map((a: any) => a.payload) } });
      decl();
      for (let i = 0; i < 6 && !(F.pendingWindow(s.state) && JSON.stringify(F.pendingWindow(s.state)).includes('grab_it')); i++) {
        const av = ui.available().actions;
        if (av.some((a: any) => a.type === 'APPLY_SAVES')) ui.run({ type: 'ALLOCATE_SAVES', payload: {} });
        else { const c = av.find((a: any) => a.type === 'COMPLETE_SHOOTING_FOR_UNIT'); if (!c) break; ui.run(F.asDispatchable(c) ?? c); }
        decl();
      }
      return { target: t, window: F.pendingWindow(s.state)?.windowId ?? '' };
    }, GU);
    check(shot.window === 'unit_has_shot', `setup: the Tankbustas shot ${shot.target}; the unit_has_shot window is open`);
    const card = page.locator('#window button[data-ui="use-window"][data-stratagem="faction_ork_wreckas_grab_it"]');
    check((await card.count()) > 0, 'the unit_has_shot window offers GRAB IT!');
    const cp0 = await page.evaluate(() => Number((window as any).__board.session.state.players['1'].cp));
    await card.first().click();
    const rmp = page.locator('#reactive-move');
    check((await rmp.count()) === 1 && (await rmp.getAttribute('data-source')) === 'GRAB IT' && Number(await rmp.getAttribute('data-max')) === 6 && (await rmp.getAttribute('data-mine')) === 'true',
      `GRAB IT! used (CP ${cp0} -> ${await page.evaluate(() => Number((window as any).__board.session.state.players['1'].cp))}): the reactive-move panel, a normal move of up to 6"`);
    check(((await rmp.locator('.rm-rule').textContent()) ?? '').startsWith('Normal move of up to 6"'), `panel rule: "${((await rmp.locator('.rm-rule').textContent()) ?? '').slice(0, 90)}…"`);
    await rmp.locator('button[data-type="ORK11E_REACTIVE_MOVE_AUTO"]').click();
    const placed = await page.evaluate(() => ({ last: (window as any).__board.session.history.at(-1).action.type, moved: Number(document.querySelector('#reactive-move')?.getAttribute('data-moved') ?? 0), valid: document.querySelector('#reactive-move')?.getAttribute('data-valid') }));
    check(placed.last === 'ORK11E_REACTIVE_MOVE_AUTO' && placed.valid === 'true', `Auto-move: placed ${placed.moved}" ending within range of an objective (the phase's verdict: legal)`);
    await page.screenshot({ path: join(out, `board-p5-ork-grab-it${SFX}.png`), fullPage: true });
    await page.locator('#reactive-move button[data-type="ORK11E_REACTIVE_MOVE_CONFIRM"]').click();
    const end = await page.evaluate((u: string) => { const s = (window as any).__board.session; return { fu: s.state.phase_state.shooting._ork11e_followup ?? {}, noCharge: s.state.units[u].flags?.ork11e_grab_it_no_charge, panel: !!document.querySelector('#reactive-move'), free: (window as any).__board.ui.available().actions.some((a: any) => a.type === 'SELECT_SHOOTER') }; }, GU);
    check(!end.panel && Object.keys(end.fu).length === 0 && end.noCharge === true && end.free, 'Confirm move: the panel closes, the Tankbustas cannot charge (flag), the phase is free again');
  }

  // Phase 5: Ork GOADED INTO ACTION (Da Big Hunt) — the enemy_has_shot card for the BEAST SNAGGA unit the Custodians shot,
  // then a SURGE move of up to D6" in the reactive-move panel. Godot save ork11e_orks_reactive (P1 Custodes, P2 Orks);
  // TEST SETUP: P2 gains Da Big Hunt and the Beast Snagga Boyz start 10" north of Custodian Guard Gamma (&place).
  {
    await page.goto(`${url}?save=ork11e_orks_reactive&phase=8&seed=7&auto=0&detachments=2:Da Big Hunt&place=U_BEAST_SNAGGA_BOYZ_A:880,-1216`);
    await page.waitForSelector('body[data-ready="1"]', { timeout: 60000 });
    const BU = 'U_BEAST_SNAGGA_BOYZ_A';
    const shot = await page.evaluate((b: string) => {
      const { ui, F } = (window as any).__board;
      const s = ui.session;
      const decl = () => { for (let i = 0; i < 8; i++) { const w = F.pendingWindow(s.state); if (!w || JSON.stringify(w).includes('goaded')) return; ui.run(F.declineWindowAction(w)); } };
      decl();
      ui.run({ type: 'SELECT_SHOOTER', actor_unit_id: 'U_CUSTODIAN_GUARD_C' });
      decl();
      ui.run({ type: 'SHOOT', actor_unit_id: 'U_CUSTODIAN_GUARD_C', payload: { assignments: F.shootingAssignActions(s.ctx, s.state, 'U_CUSTODIAN_GUARD_C', b).map((a: any) => a.payload) } });
      decl();
      for (let i = 0; i < 6 && !JSON.stringify(F.pendingWindow(s.state) ?? {}).includes('goaded'); i++) {
        const av = ui.available().actions;
        if (av.some((a: any) => a.type === 'APPLY_SAVES')) ui.run({ type: 'ALLOCATE_SAVES', player: 2, payload: {} });
        else { const c = av.find((a: any) => a.type === 'COMPLETE_SHOOTING_FOR_UNIT'); if (!c) break; ui.run(F.asDispatchable(c) ?? c); }
        decl();
      }
      const w = F.pendingWindow(s.state);
      return { window: w?.windowId ?? '', player: w?.player ?? 0 };
    }, BU);
    check(shot.window === 'enemy_has_shot' && shot.player === 2, `setup: the Custodians shot the Beast Snagga Boyz; P2's enemy_has_shot window is open`);
    const card = page.locator('#window button[data-ui="use-window"][data-stratagem="faction_ork_da_big_hunt_goaded_into_action"]');
    check((await card.count()) > 0, 'the enemy_has_shot window offers GOADED INTO ACTION');
    await card.first().click();
    const rmp = page.locator('#reactive-move');
    const max = Number(await rmp.getAttribute('data-max'));
    check((await rmp.count()) === 1 && (await rmp.getAttribute('data-kind')) === 'surge' && (await rmp.getAttribute('data-source')) === 'GOADED INTO ACTION' && max >= 1 && max <= 6
      && ((await rmp.locator('.rm-rule').textContent()) ?? '').startsWith(`Surge move of up to ${max}" (D6 = ${max})`) && (await rmp.locator('button[data-type="ORK11E_REACTIVE_MOVE_REROLL"]').count()) === 1,
      `GOADED INTO ACTION used: the surge panel (D6 = ${max}"), with its Re-roll D6 button (${(await rmp.locator('button[data-type="ORK11E_REACTIVE_MOVE_REROLL"]').isDisabled()) ? 'disabled: not riled up' : 'enabled'})`);
    await rmp.locator('button[data-type="ORK11E_REACTIVE_MOVE_AUTO"]').click();
    const placed = await page.evaluate(() => ({ last: (window as any).__board.session.history.at(-1).action.type, moved: Number(document.querySelector('#reactive-move')?.getAttribute('data-moved') ?? 0), valid: document.querySelector('#reactive-move')?.getAttribute('data-valid'), err: (window as any).__board.ui.error ?? '' }));
    check(placed.last === 'ORK11E_REACTIVE_MOVE_AUTO' && placed.valid === 'true', `Auto-move: surged ${placed.moved}" toward the closest enemy (legal) ${placed.err}`);
    await page.screenshot({ path: join(out, `board-p5-ork-goaded${SFX}.png`), fullPage: true });
    await page.locator('#reactive-move button[data-type="ORK11E_REACTIVE_MOVE_CONFIRM"]').click();
    const end = await page.evaluate(() => { const s = (window as any).__board.session; return { fu: s.state.phase_state.shooting._ork11e_followup ?? {}, panel: !!document.querySelector('#reactive-move'), free: (window as any).__board.ui.available().actions.some((a: any) => a.type === 'SELECT_SHOOTER') }; });
    check(!end.panel && Object.keys(end.fu).length === 0 && end.free, 'Confirm move: the surge is done, the panel closes, P1 shoots on');
  }

  // Phase 5: an engine-started Movement-phase Ork reactive move — SCARPER! (Runt Swarm): the enemy_ended_move card, then
  // the Gretchin's normal move (md.reactive_source 'ork11e', phase_state.movement._ork11e_reactive_move) dragged by their
  // owner. SUPREME KUNNIN', Morgog's Finkin' Cap, WHILE THEIR BACKS ARE TURNED and WHIRLIGIG EVASION start the same
  // reactive_normal_move follow-up (engine phases/movement/reactive-normal.ts). Godot save ork11e_orks_reactive; TEST
  // SETUP: P2 gains Runt Swarm and Custodian Guard Gamma starts in the open east of the Nobz (&place); setup (not under
  // test): its 2.5" move south ends within 8" of the Gretchin.
  {
    await page.goto(`${url}?save=ork11e_orks_reactive&phase=7&seed=7&auto=0&detachments=2:Runt Swarm&place=U_CUSTODIAN_GUARD_C:190,674`);
    await page.waitForSelector('body[data-ready="1"]', { timeout: 60000 });
    const moved = await page.evaluate(() => {
      const { ui, F } = (window as any).__board;
      const s = ui.session;
      const decl = () => { for (let i = 0; i < 8; i++) { const w = F.pendingWindow(s.state); if (!w || JSON.stringify(w).includes('scarper')) return; ui.run(F.declineWindowAction(w)); } };
      decl();
      const b = ui.run({ type: 'BEGIN_NORMAL_MOVE', actor_unit_id: 'U_CUSTODIAN_GUARD_C' });
      decl();
      const v = ui.runAll(F.unitMoveActions(s.state, 'U_CUSTODIAN_GUARD_C', 0, 100, null));
      decl();
      return { b, v: v.valid, window: F.pendingWindow(s.state)?.windowId ?? '' };
    });
    check(moved.b && moved.v && moved.window === 'enemy_ended_move', `setup: Custodian Guard Gamma moved 2.5" and ended near the Gretchin; P2's enemy_ended_move window (${JSON.stringify(moved)})`);
    const card = page.locator('#window button[data-ui="use-window"][data-stratagem="faction_ork_runt_swarm_scarper"][data-target="U_GRETCHIN_C"]');
    check((await card.count()) === 1, 'the enemy_ended_move window offers SCARPER! on Gretchin Charlie');
    await card.click();
    const banner = page.locator('#reactive-move[data-phase="7"]');
    const max = Number(await banner.getAttribute('data-max'));
    check((await banner.count()) === 1 && (await banner.getAttribute('data-unit')) === 'U_GRETCHIN_C' && (await banner.getAttribute('data-source')) === 'SCARPER!' && (await banner.getAttribute('data-player')) === '2' && max > 0,
      `SCARPER! used: the reactive move banner for P2's Gretchin (up to ${max}")`);
    const g0 = await page.evaluate(() => (window as any).__board.session.state.units.U_GRETCHIN_C.models.filter((m: any) => m.alive !== false).map((m: any) => ({ ...m.position })));
    // a legal move (the engine's verdict, as the ghost's; the Gretchin are hemmed in: 0.5" here), then grab a model (the unit's centre falls between
    // the Gretchin's small bases) and drag it there
    const [a, b2, mv] = await page.evaluate(() => {
      const { session, F } = (window as any).__board;
      let d: number[] = [0, 0];
      search: for (const r of [60, 40, 20]) for (let k = 0; k < 16; k++) {
        const dx = Math.round(r * Math.cos((k * Math.PI) / 8));
        const dy = Math.round(r * Math.sin((k * Math.PI) / 8));
        if (session.trial(F.unitMoveActions(session.state, 'U_GRETCHIN_C', dx, dy, null)).valid) { d = [dx, dy]; break search; }
      }
      const pos = session.state.units.U_GRETCHIN_C.models.find((m: any) => m.alive !== false).position;
      document.querySelector('#board')!.scrollIntoView({ block: 'start' });
      const ctm = ((document.querySelector('#board svg g.w40k-rot') ?? document.querySelector('#board svg')) as SVGGraphicsElement).getScreenCTM()!;
      const at = (x: number, y: number) => { const q = new DOMPoint(x, y).matrixTransform(ctm); return { x: q.x, y: q.y }; };
      return [at(pos.x, pos.y), at(pos.x + d[0], pos.y + d[1]), { x: d[0], y: d[1] }];
    });
    check(mv.x !== 0 || mv.y !== 0, `a legal SCARPER! move for the Gretchin (${JSON.stringify(mv)} px)`);
    await page.mouse.move(a.x, a.y);
    // the whole unit: Shift-drag (a plain drag carries the one model pressed, as Godot's MovementController)
    await page.keyboard.down('Shift');
    await page.mouse.down();
    await page.keyboard.up('Shift');
    await page.mouse.move(b2.x, b2.y, { steps: 10 });
    await page.waitForFunction(() => { const g = document.querySelector('#board svg g.ghost'); return !!g && g.getAttribute('data-valid') !== ''; }, undefined, { timeout: 10000 }).catch(() => undefined);
    check((await page.locator('#board svg g.ghost').getAttribute('data-valid')) === 'true', 'dragging the Gretchin: green ghost');
    await page.screenshot({ path: join(out, `board-p5-ork-scarper${SFX}.png`), fullPage: true });
    await page.mouse.up();
    check(await endUnitMove(page), "SCARPER!: End This Unit's Move after the staged drop (MovementController: \"Drag the models, then End This Unit's Move\")");
    const after = await page.evaluate(() => { const s = (window as any).__board.session; const h = s.history; return { last: h[h.length - 1].action.type, rm: s.state.phase_state.movement._ork11e_reactive_move ?? {}, ps: s.state.units.U_GRETCHIN_C.models.filter((m: any) => m.alive !== false).map((m: any) => ({ ...m.position })) }; });
    check(after.last === 'CONFIRM_UNIT_MOVE' && Object.keys(after.rm).length === 0 && after.ps.every((p: any, i: number) => Math.abs(p.x - g0[i].x - mv.x) < 1.5 && Math.abs(p.y - g0[i].y - mv.y) < 1.5), `End This Unit's Move (CONFIRM_UNIT_MOVE) ends SCARPER!; the Gretchin moved ${(Math.hypot(mv.x, mv.y) / 40).toFixed(1)}" (${after.last})`);
    check((await page.locator('#reactive-move').count()) === 0, 'the banner closes; the phase returns to P1');
  }

  // Phase 5: the FREE Waaagh! advance re-roll (OrkArmyRules11e free_advance_reroll_source): CommandRerollDialog's
  // FREE-ABILITY MODE — "Waaagh! — Free Re-roll", no CP. Godot save ri_pretrigger; setup: P2 calls the Waaagh!.
  {
    await page.goto(`${url}?save=ri_pretrigger&phase=6&seed=1&auto=0`);
    await page.waitForSelector('body[data-ready="1"]', { timeout: 60000 });
    const ok = await page.evaluate(() => {
      const { ui, F } = (window as any).__board;
      const s = ui.session;
      const decl = () => { for (let i = 0; i < 8; i++) { const w = F.pendingWindow(s.state); if (!w) return; ui.run(F.declineWindowAction(w)); } };
      decl();
      const cw = ui.available().actions.find((a: any) => a.type === 'CALL_WAAAGH');
      const called = cw ? ui.run(F.asDispatchable(cw) ?? cw) : false;
      decl();
      for (let i = 0; i < 6 && Number(s.state.meta.phase) === 6; i++) { const e = ui.available().actions.find((a: any) => a.type === 'END_COMMAND'); if (e) ui.run(e); decl(); }
      return { called, phase: Number(s.state.meta.phase) };
    });
    check(ok.called && ok.phase === 7, `setup: P2 called the Waaagh!, Movement phase (${JSON.stringify(ok)})`);
    const WU = 'U_WARBOSS_B';
    await clickUnit(WU);
    const cp0 = await page.evaluate(() => Number((window as any).__board.session.state.players['2'].cp));
    await press('BEGIN_ADVANCE', WU);
    const dec = page.locator('#decision[data-kind="command_reroll"]');
    const use = dec.locator('button[data-action-type="USE_COMMAND_REROLL"]');
    check((await dec.count()) === 1 && ((await dec.locator('b').textContent()) ?? '').includes('Waaagh! — Free Re-roll?') && (await use.textContent()) === 'Use Waaagh! re-roll (free)',
      `advance roll 5: the prompt is the free Waaagh! re-roll ("${(await dec.locator('b').textContent()) ?? ''}" / "${(await use.textContent()) ?? ''}"), not "1 CP"`);
    await page.screenshot({ path: join(out, `board-p5-waaagh-free-reroll${SFX}.png`), fullPage: true });
    await use.click();
    const after = await page.evaluate(() => { const s = (window as any).__board.session; const h = s.history; return { last: h[h.length - 1].action.type, cp: Number(s.state.players['2'].cp), waiting: !!s.state.phase_state.movement._awaiting_reroll_decision }; });
    check(after.last === 'USE_COMMAND_REROLL' && after.cp === cp0 && !after.waiting, `re-rolled for free (CP ${cp0} -> ${after.cp})`);
  }

  // Phase 5: a window follow-up's reactive move (Ork11eReactiveMovePanel) — Custodes Mobile Hunter on the Godot fixture
  // cus11e_c7_shoot (as sp/cus11e_ab_mobile_hunter: the Pallas shoots the Boyz, the unit_has_shot card, drag, Confirm)
  {
    await page.goto(`${url}?save=cus11e_c7_shoot&phase=8&seed=7&auto=0`);
    await page.waitForSelector('body[data-ready="1"]', { timeout: 60000 });
    // setup, not under test (the scenario's dispatch_action steps): the Pallas shoots the Boyz; other windows declined
    const shot = await page.evaluate(() => {
      const { ui, F } = (window as any).__board;
      const s = ui.session;
      const go = (a: any): boolean => ui.run(a);
      const declineAll = (stop: string) => { for (let i = 0; i < 8; i++) { const w = F.pendingWindow(s.state); if (!w || JSON.stringify(w).includes(stop)) return; go(F.declineWindowAction(w)); } };
      const ok = [
        go({ type: 'SELECT_SHOOTER', actor_unit_id: 'U_PALLAS_A' }),
        (declineAll('~'), go({ type: 'CLEAR_ALL_ASSIGNMENTS', player: 1 })),
        go({ type: 'ASSIGN_TARGET', actor_unit_id: 'U_PALLAS_A', payload: { weapon_id: 'twin_iliastus_accelerator_fusil_ranged', target_unit_id: 'U_BOYZ_B', model_ids: ['m1'] } }),
        go({ type: 'CONFIRM_TARGETS' }),
        (declineAll('~'), go({ type: 'RESOLVE_SHOOTING' })),
        (declineAll('~'), go({ type: 'ALLOCATE_SAVES', payload: {} })),
        (declineAll('~'), go({ type: 'COMPLETE_SHOOTING_FOR_UNIT', actor_unit_id: 'U_PALLAS_A' })),
      ];
      declineAll('cus11e_ab_mobile_hunter');
      return { ok, window: F.pendingWindow(s.state)?.windowId ?? '', error: ui.error };
    });
    check(shot.ok.every(Boolean) && shot.window === 'unit_has_shot', `setup: the Pallas has shot, unit_has_shot window open (${JSON.stringify(shot)})`);
    const use = page.locator('#window button[data-ui="use-window"][data-stratagem="cus11e_ab_mobile_hunter"]');
    check((await use.count()) === 1, 'the unit_has_shot window offers Mobile Hunter on the Pallas');
    await use.click();
    const rmp = page.locator('#reactive-move');
    check((await rmp.count()) === 1 && (await rmp.getAttribute('data-source')) === 'Mobile Hunter' && (await rmp.getAttribute('data-mine')) === 'true', 'Mobile Hunter used: the reactive-move panel (Ork11eReactiveMovePanel) is up');
    const max = Number(await rmp.getAttribute('data-max'));
    // the panel's status follows the phase's verdict at the origin (Ork11eReactiveMovePanel.refresh): a 0" move can already be legal
    const v0 = (await rmp.getAttribute('data-valid')) === 'true';
    const st0 = (await rmp.locator('.rm-status').textContent()) ?? '';
    check(((await rmp.locator('.rm-rule').textContent()) ?? '').startsWith(`Normal move of up to ${max.toFixed(0)}"`) && Number(await rmp.getAttribute('data-moved')) === 0 && (v0 ? st0.startsWith('Moved 0.0" of') : st0.startsWith('Not moved yet')), `panel: rule (D6 = ${max}") + status "${st0}"`);
    check((await rmp.locator('button[data-type="ORK11E_REACTIVE_MOVE_CONFIRM"]').isDisabled()) === !v0, `Confirm move ${v0 ? 'enabled' : 'disabled'} as the phase judges the origin`);
    check((await page.locator('#board svg g.reactive-move circle.reactive-reach').count()) === 1 && (await page.locator('#board svg g.reactive-move .reactive-origin').count()) >= 1, 'board: the reach circle + the origin markers');
    const other = await page.evaluate(() => (window as any).__board.ui.available().actions.map((a: any) => a.type));
    check(!other.includes('SELECT_SHOOTER'), `the move owns the phase: no other actions offered (${other.join(',') || 'none'})`);
    // Auto-move, then Reset
    await rmp.locator('button[data-type="ORK11E_REACTIVE_MOVE_AUTO"]').click();
    const autoMoved = Number(await page.locator('#reactive-move').getAttribute('data-moved'));
    const autoLast = await page.evaluate(() => { const h = (window as any).__board.session.history; return h[h.length - 1].action.type; });
    const autoErr = (await page.locator('#error').count()) ? ((await page.locator('#error').textContent()) ?? '') : '';
    check(autoLast === 'ORK11E_REACTIVE_MOVE_AUTO' ? autoMoved > 0 : autoErr.includes('no legal placement'), `Auto-move: ${autoLast === 'ORK11E_REACTIVE_MOVE_AUTO' ? `placed (${autoMoved}")` : `the phase's refusal shown: "${autoErr}"`}`);
    await page.locator('#reactive-move button[data-type="ORK11E_REACTIVE_MOVE_RESET"]').click();
    check(Number(await page.locator('#reactive-move').getAttribute('data-moved')) === 0, 'Reset: back at the origin');
    // drag the Pallas (40, 40) px
    const p0 = await page.evaluate(() => (window as any).__board.session.state.units.U_PALLAS_A.models[0].position);
    const sa = await screenOf('U_PALLAS_A');
    const sb = await screenOf('U_PALLAS_A', 40, 40);
    await page.mouse.move(sa.x, sa.y);
    await page.mouse.down();
    await page.mouse.move(sb.x, sb.y, { steps: 10 });
    await page.waitForFunction(() => document.querySelector('#board svg g.reactive-ghost')?.getAttribute('data-valid') === 'true', undefined, { timeout: 10000 }).catch(() => undefined);
    check((await page.locator('#board svg g.reactive-ghost').getAttribute('data-valid')) === 'true', `dragging: green ghost at the staged spot (${await page.locator('#board svg g.reactive-ghost').getAttribute('data-moved')}")`);
    await page.screenshot({ path: join(out, `board-p5-reactive-drag${SFX}.png`), fullPage: true });
    await page.mouse.up();
    const staged = await page.evaluate(() => { const h = (window as any).__board.session.history; return h[h.length - 1].action; });
    check(staged.type === 'ORK11E_REACTIVE_MOVE_STAGE' && Math.abs(staged.payload.translation.x - 40) < 1.5 && Math.abs(staged.payload.translation.y - 40) < 1.5, `drop: ORK11E_REACTIVE_MOVE_STAGE translation ${JSON.stringify(staged.payload?.translation)}`);
    check((await page.locator('#reactive-move').getAttribute('data-valid')) === 'true' && ((await page.locator('#reactive-move .rm-status').textContent()) ?? '').includes('legal: Confirm to finish the move'), `panel: "${await page.locator('#reactive-move .rm-status').textContent()}"`);
    check(!(await page.locator('#reactive-move button[data-type="ORK11E_REACTIVE_MOVE_CONFIRM"]').isDisabled()), 'Confirm move enabled');
    await page.screenshot({ path: join(out, `board-p5-reactive-staged${SFX}.png`), fullPage: true });
    await page.locator('#reactive-move button[data-type="ORK11E_REACTIVE_MOVE_CONFIRM"]').click();
    const end = await page.evaluate(() => { const s = (window as any).__board.session; return { p: s.state.units.U_PALLAS_A.models[0].position, fu: s.state.phase_state.shooting._ork11e_followup ?? {}, noCharge: s.state.units.U_PALLAS_A.flags?.cus11e_ab_no_charge }; });
    check((await page.locator('#reactive-move').count()) === 0 && Object.keys(end.fu).length === 0, 'Confirm move: the move is over, the panel closes');
    check(Math.abs(end.p.x / 40 - 16.0) < 0.3 && Math.abs(end.p.y / 40 - 47.07) < 0.3 && Math.abs(end.p.x - p0.x - 40) < 1.5, `the Pallas ends at (${(end.p.x / 40).toFixed(2)}, ${(end.p.y / 40).toFixed(2)})" — Godot's scenario: (16, 47.07)"`);
    check(end.noCharge === true, 'Mobile Hunter: not eligible to charge (flag)');
    check((await page.evaluate(() => (window as any).__board.ui.available().actions.map((a: any) => a.type))).includes('SELECT_SHOOTER'), 'the phase is free again (SELECT_SHOOTER offered)');
  }

  // Phase 5: a Movement-phase reactive normal move by the other player — Custodes SWIFT AS THE EAGLE on the Godot
  // fixture cus11e_c5_reactive (as sp/cus11e_swift_as_the_eagle_guardians: the Gretchin move 5", enemy_ended_move, Use, drag)
  {
    await page.goto(`${url}?save=cus11e_c5_reactive&phase=7&seed=42&auto=0`);
    await page.waitForSelector('body[data-ready="1"]', { timeout: 60000 });
    // setup, not under test (the scenario's H.move): the Ork player moves the Gretchin 5"; other windows declined
    const moved = await page.evaluate(() => {
      const { ui, F } = (window as any).__board;
      const s = ui.session;
      const declineAll = (keep: string) => { for (let i = 0; i < 8; i++) { const w = F.pendingWindow(s.state); if (!w || JSON.stringify(w).includes(keep)) return; ui.run(F.declineWindowAction(w)); } };
      declineAll('~');
      const b = ui.run({ type: 'BEGIN_NORMAL_MOVE', actor_unit_id: 'U_GRETCHIN_C', player: 1 });
      declineAll('~');
      const v = ui.runAll(F.unitMoveActions(s.state, 'U_GRETCHIN_C', 200, 0, null));
      declineAll('swift');
      return { b, v: v.valid, reason: v.reason, window: F.pendingWindow(s.state)?.windowId ?? '', player: F.pendingWindow(s.state)?.player ?? 0 };
    });
    check(moved.b && moved.v && moved.window === 'enemy_ended_move' && moved.player === 2, `setup: the Gretchin moved 5", enemy_ended_move open for P2 (${JSON.stringify(moved)})`);
    const use = page.locator('#window button[data-ui="use-window"][data-stratagem="faction_ac_guardians_of_the_throne_swift_as_the_eagle"]');
    check((await use.count()) === 1, 'SWIFT AS THE EAGLE offered on the Custodian Wardens');
    const cp0 = await page.evaluate(() => (window as any).__board.session.state.players['2'].cp);
    await use.click();
    const banner = page.locator('#reactive-move[data-phase="7"]');
    check((await banner.count()) === 1 && (await banner.getAttribute('data-unit')) === 'U_CUSTODIAN_WARDENS_A' && (await banner.getAttribute('data-player')) === '2' && (await banner.getAttribute('data-mine')) === 'true', `used (CP ${cp0} -> ${await page.evaluate(() => (window as any).__board.session.state.players['2'].cp)}): the reactive move banner for P2's Wardens (${await banner.getAttribute('data-max')}")`);
    const offered = await page.evaluate(() => (window as any).__board.ui.available().actions.map((a: any) => `${a.type}:${a.actor_unit_id ?? ''}`));
    check(offered.length > 0 && offered.every((x: string) => x.endsWith(':U_CUSTODIAN_WARDENS_A')), `the reactive move holds the phase: only the Wardens' actions (${offered.join(', ')})`);
    await page.screenshot({ path: join(out, `board-p5-reactive-movement-offered${SFX}.png`), fullPage: true });
    // the Wardens' drag (2" down), as any move: STAGE_MODEL_MOVE on the drop, CONFIRM_UNIT_MOVE on End This Unit's Move
    const w0 = await page.evaluate(() => (window as any).__board.session.state.units.U_CUSTODIAN_WARDENS_A.models.filter((m: any) => m.alive !== false).map((m: any) => ({ ...m.position })));
    const a = await screenOf('U_CUSTODIAN_WARDENS_A');
    const b = await screenOf('U_CUSTODIAN_WARDENS_A', 0, 80);
    await page.mouse.move(a.x, a.y);
    await page.keyboard.down('Shift'); // the whole unit (a plain drag is the one model pressed)
    await page.mouse.down();
    await page.keyboard.up('Shift');
    await page.mouse.move(b.x, b.y, { steps: 10 });
    await page.waitForFunction(() => { const g = document.querySelector('#board svg g.ghost'); return !!g && g.getAttribute('data-valid') !== ''; }, undefined, { timeout: 10000 }).catch(() => undefined);
    check((await page.locator('#board svg g.ghost').getAttribute('data-valid')) === 'true' && (await page.locator('#board svg g.move-preview').count()) === 1, 'dragging the Wardens: green ghost + move readouts');
    await page.screenshot({ path: join(out, `board-p5-reactive-movement-drag${SFX}.png`), fullPage: true });
    await page.mouse.up();
    check(await endUnitMove(page), "reactive move: End This Unit's Move after the staged drop");
    const after = await page.evaluate(() => { const s = (window as any).__board.session; const h = s.history; return { last: h[h.length - 1].action.type, rm: s.state.phase_state.movement._ork11e_reactive_move ?? {}, ps: s.state.units.U_CUSTODIAN_WARDENS_A.models.filter((m: any) => m.alive !== false).map((m: any) => ({ ...m.position })), active: s.state.meta.active_player }; });
    check(after.last === 'CONFIRM_UNIT_MOVE' && Object.keys(after.rm).length === 0, `End This Unit's Move (CONFIRM_UNIT_MOVE) ends the reactive move (${after.last})`);
    check(after.ps.every((p: any, i: number) => Math.abs(p.y - w0[i].y - 80) < 1.5 && Math.abs(p.x - w0[i].x) < 1.5), 'the Wardens moved 2" (formation kept)');
    check((await page.locator('#reactive-move').count()) === 0 && after.active === 1, 'the phase is back with the Ork player (banner gone)');
    const back = await page.evaluate(() => (window as any).__board.ui.available().actions.map((a: any) => a.type));
    check(back.includes('BEGIN_NORMAL_MOVE'), 'the Ork player\'s moves are offered again');
  }

  // Phase 5: Ork Command controls (CommandController._setup_waaagh_subsection / _setup_plant_waaagh_banner_subsection)
  // on the Godot fixture ri_pretrigger entered at P2's (Orks) Command phase
  {
    await page.goto(`${url}?save=ri_pretrigger&phase=6&seed=1&auto=0`);
    await page.waitForSelector('body[data-ready="1"]', { timeout: 60000 });
    // windows not under test (command_phase_main, ...) declined
    await page.evaluate(() => { const { ui, F } = (window as any).__board; for (let i = 0; i < 6; i++) { const w = F.pendingWindow(ui.session.state); if (!w) break; ui.run(F.declineWindowAction(w)); } });
    const box = page.locator('#ork-waaagh');
    check((await box.count()) === 1 && (await box.getAttribute('data-player')) === '2' && (await box.getAttribute('data-active')) === 'false', 'Ork Command phase: the WAAAGH! section');
    check(((await page.locator('#waaagh-description').textContent()) ?? '').startsWith('Once per battle. All Ork units with the Waaagh! ability are riled up'), 'the 11e WAAAGH! text (CommandController.gd:759)');
    check((await page.locator('#call-waaagh').count()) === 1 && ((await page.locator('#call-waaagh').getAttribute('title')) ?? '').startsWith('Declare a Waaagh! — all Ork units gain'), 'CALL DA WAAAGH! button (with its tooltip)');
    check(!(await has('#phase-actions button[data-action-type="CALL_WAAAGH"]')), 'not repeated in the Next row');
    const plant = page.locator('#plant-banner button[data-action-type="PLANT_WAAAGH_BANNER"]');
    check((await plant.count()) === 1 && ((await plant.textContent()) ?? '') === 'Plant Banner: Nob with Waaagh! Banner', `PLANT DA WAAAGH! BANNER: "${await plant.textContent()}"`);
    check((await page.locator('#board svg g.banner-eligible').getAttribute('data-units')) === 'U_NOB_WAAAGH_BANNER_A' && (await page.locator('#board svg g.banner-eligible circle.group-ring').count()) > 0, 'the banner-eligible unit is ringed on the board');
    await page.screenshot({ path: join(out, `board-p5-ork-waaagh${SFX}.png`), fullPage: true });
    await plant.click();
    const last = async (): Promise<string> => page.evaluate(() => { const h = (window as any).__board.session.history; return h[h.length - 1].action.type; });
    check((await last()) === 'PLANT_WAAAGH_BANNER' && (await page.locator('#plant-banner').count()) === 0 && (await page.locator('#board svg g.banner-eligible').count()) === 0, 'Plant Banner: dispatched; the button and the ring are gone (once per battle)');
    await page.locator('#call-waaagh').click();
    check((await last()) === 'CALL_WAAAGH', 'CALL DA WAAAGH!: CALL_WAAAGH dispatched');
    check((await page.locator('#waaagh-active').count()) === 1 && (await page.locator('#ork-waaagh').getAttribute('data-active')) === 'true' && (await page.locator('#call-waaagh').count()) === 0, 'WAAAGH! IS ACTIVE (no call button)');
    const riled = await page.evaluate(() => { const { session } = (window as any).__board; return Object.values(session.state.units).filter((u: any) => Number(u.owner) === 2 && u.flags?.waaagh_active).length; });
    check(riled > 0 || (await page.evaluate(() => JSON.stringify((window as any).__board.session.state).includes('waaagh'))), `the Waaagh! is on in the engine state (${riled} flagged units)`);
    await page.screenshot({ path: join(out, `board-p5-ork-waaagh-active${SFX}.png`), fullPage: true });
  }

  // Phase 5: Shoot All Remaining (ShootingController T5-UX3) — cf_g01 R1 P2 (Orks) Shooting, human seats
  {
    await live('live=shooting&auto=0');
    const btn = page.locator('#shoot-all-remaining');
    check((await btn.count()) === 1 && ((await btn.getAttribute('title')) ?? '').startsWith('Auto-shoot all remaining eligible units'), 'Shoot All Remaining button (with its tooltip)');
    await btn.click();
    const conf = page.locator('#shoot-all-confirm');
    const items = await conf.locator('li').allTextContents();
    check((await conf.count()) === 1 && items.length > 0 && items.every((t) => /\(\d+ weapon\(s\)\) → /.test(t)), `confirmation: ${items.join(' | ')}`);
    await page.screenshot({ path: join(out, `board-p5-shoot-all-confirm${SFX}.png`), fullPage: true });
    const planned = await conf.locator('li').evaluateAll((els: Element[]) => els.map((e) => e.getAttribute('data-unit')));
    await page.locator('#shoot-all-go').click();
    // the defender's saves (the board's save prompt) are answered between the SHOOTs; the queue resumes by itself
    for (let i = 0; i < 20; i++) {
      const save = page.locator('#panel button[data-action-type="ALLOCATE_SAVES"]');
      if ((await save.count()) === 0) break;
      await save.first().click();
    }
    const shot = await page.evaluate(() => { const s = (window as any).__board.session; return { shot: s.state.phase_state.shooting?.units_that_shot ?? [], shoots: s.history.filter((h: any) => h.action.type === 'SHOOT').map((h: any) => h.action.actor_unit_id) }; });
    check(JSON.stringify(shot.shoots) === JSON.stringify(planned), `one SHOOT per planned unit, in order (${shot.shoots.join(', ')})`);
    check(planned.every((u: string | null) => shot.shot.includes(u)), `every planned unit has shot (${shot.shot.join(', ')})`);
    check(((await page.locator('#shoot-all').textContent()) ?? '').includes('Auto-shoot complete') || (await page.locator('#shoot-all').count()) === 0, 'the queue is done');
    await page.screenshot({ path: join(out, `board-p5-shoot-all-done${SFX}.png`), fullPage: true });
  }

  // Phase 5: SKIP_CHARGE (ChargeController "Skip Charge") — cf_g01 R1 P1 Charge, a unit's own button
  {
    await live('live=charge');
    const SU = 'U_CUSTODIAN_GUARD_C';
    await clickUnit(SU);
    const skip = page.locator(`#actions button[data-action-type="SKIP_CHARGE"][data-unit="${SU}"]`);
    check((await skip.count()) === 1, 'charge: Skip charge offered for the selected unit');
    await skip.click();
    const after = await page.evaluate((u: string) => { const { ui, session } = (window as any).__board; const h = session.history; return { last: h[h.length - 1].action, offered: ui.available().actions.filter((a: any) => a.actor_unit_id === u).map((a: any) => a.type) }; }, SU);
    check(after.last.type === 'SKIP_CHARGE' && after.last.actor_unit_id === SU, `SKIP_CHARGE dispatched for ${SU}`);
    check(!after.offered.includes('SKIP_CHARGE') && !after.offered.includes('DECLARE_CHARGE'), `the unit is done charging (offered now: ${after.offered.join(',') || 'nothing'})`);
  }

  // Phase 5: the shooting weapon tree (ShootingController._refresh_weapon_tree / _select_target_for_current_weapon / Clear)
  {
    await live('live=shooting&auto=0');
    const SH = 'U_DEFFKILLA_WARTRIKE_B';
    const TG = 'U_CUSTODIAN_GUARD_B';
    await clickUnit(SH);
    // Z2 gap sweep row 27 (ShootingController._try_click_select_shooter): a click on a friendly unit that can shoot makes
    // it the shooter at once (SELECT_SHOOTER), no panel button
    check((await page.evaluate(() => (window as any).__board.session.state.phase_state?.shooting?.active_shooter_id ?? '')) === SH, `row 27: a click on ${SH} made it the active shooter`);
    await page.evaluate(() => { const { ui, F } = (window as any).__board; for (let i = 0; i < 4; i++) { const w = F.pendingWindow(ui.session.state); if (!w) break; ui.run(F.declineWindowAction(w)); } });
    // Z2 gap sweep row 29 (ShootingController: click on an ineligible enemy -> RulesEngine.get_target_ineligibility_reason
    // toast + red dice-log line): the click names why, and nothing else changes
    {
      const bad = await page.evaluate((sh: string) => {
        const st = (window as any).__board.session.state;
        const ok = new Set([...document.querySelectorAll('#shoot-targets button[data-target]')].map((b) => b.getAttribute('data-target')));
        return Object.keys(st.units).filter((u) => Number(st.units[u].owner) !== Number(st.units[sh].owner) && !ok.has(u) && !st.units[u].attached_to && st.units[u].models.some((m: any) => m.alive !== false && m.position)).sort((x, y) => x.localeCompare(y))[0] ?? '';
      }, SH);
      check(bad !== '', `row 29 setup: an enemy the shooter cannot target (${bad})`);
      if (bad) {
        const h = await page.evaluate(() => (window as any).__board.session.history.length);
        await clickUnit(bad);
        const r = await page.evaluate(() => ({ warn: (window as any).__board.ui.clickWarning, toast: (() => { const t = document.querySelector<HTMLElement>('#board-toast'); return t && !t.hidden ? `${t.dataset.tone}:${t.textContent}` : ''; })(), log: document.querySelector('#dice .roll[data-type="CLICK_REFUSED"] .rt')?.textContent ?? '', sel: (window as any).__board.ui.selected, h: (window as any).__board.session.history.length }));
        check(r.warn.length > 5 && r.toast === `warn:${r.warn}` && r.log.includes(r.warn) && r.sel === SH && r.h === h, `row 29: a click on ${bad} warns "${r.warn}" (toast + dice log), the shooter stays selected, nothing sent`);
        await page.screenshot({ path: join(out, `board-row29-shoot-ineligible${SFX}.png`), fullPage: !PHONE });
      }
    }
    const tree = page.locator('#weapon-tree');
    const rows = tree.locator('.weapon-row');
    const n = await rows.count();
    const stats = await tree.locator('.weapon-stats').allTextContents();
    check((await tree.getAttribute('data-shooter')) === SH && n >= 2 && stats.every((t) => /A:\S+ BS:\S+\+ S:\S+ AP:\S+ D:\S+/.test(t)), `weapon tree: ${n} rows with stat lines (${stats.join(' | ')})`);
    const labels = await tree.locator('.weapon-row button[data-ui="weapon"]').allTextContents();
    check(labels.every((l) => / ×\d+$/.test(l)), `rows read "name ×count" (${labels.join(', ')})`);
    const pending = async (): Promise<Array<{ w: string; t: string; n: number }>> => page.evaluate(() => ((window as any).__board.session.state.phase_state.shooting.pending_assignments ?? []).map((p: any) => ({ w: p.weapon_id, t: p.target_unit_id, n: (p.model_ids ?? []).length })));
    // pick one weapon, then the target: only that weapon is aimed
    const first = await rows.first().getAttribute('data-weapon');
    await rows.first().locator('button[data-ui="weapon"]').click();
    check((await tree.getAttribute('data-selected')) === first, `weapon picked: ${first}`);
    await page.locator(`#shoot-targets button[data-target="${TG}"]`).click();
    let p = await pending();
    check(p.length === 1 && p[0].w === first && p[0].t === TG && p[0].n > 0, `the target click aims only the picked weapon (${JSON.stringify(p)})`);
    // row 27: with staged assignments a click on another shooter does not switch (Godot asks first: UnitSwitchConfirmDialog)
    {
      const other = await page.evaluate((sh: string) => { const { ui } = (window as any).__board; return String(ui.available().actions.find((a: any) => a.type === 'SELECT_SHOOTER' && String(a.actor_unit_id ?? a.unit_id) !== sh)?.actor_unit_id ?? ''); }, SH);
      if (other) {
        await clickUnit(other);
        const st27 = await page.evaluate(() => ({ active: (window as any).__board.session.state.phase_state?.shooting?.active_shooter_id ?? '', n: ((window as any).__board.session.state.phase_state.shooting.pending_assignments ?? []).length }));
        check(st27.active === SH && st27.n === 1, `row 27: with an assignment staged, a click on ${other} does not switch the shooter (${JSON.stringify(st27)})`);
        // row 28 (ShootingController._show_unit_switch_dialog, UnitSwitchConfirmDialog): it asks first
        const dlg = page.locator('#unit-switch[data-kind="shoot"]');
        const txt = ((await dlg.textContent()) ?? '').replace(/\s+/g, ' ');
        check((await dlg.count()) === 1 && /SWITCH UNIT\?/.test(txt) && /staged target assignments will be discarded\./.test(txt) && (await page.locator('#unit-switch-yes').textContent())?.startsWith('Switch to ') === true && (await page.locator('#unit-switch-no').textContent())?.startsWith('Keep ') === true,
          `row 28: "SWITCH UNIT?" asks first — "${txt.trim()}"`);
        await page.screenshot({ path: join(out, `board-p5-shoot-switch${SFX}.png`), fullPage: true });
        await page.locator('#unit-switch-no').click();
        const kept = await page.evaluate(() => ({ active: (window as any).__board.session.state.phase_state?.shooting?.active_shooter_id ?? '', n: ((window as any).__board.session.state.phase_state.shooting.pending_assignments ?? []).length, dlg: !!document.querySelector('#unit-switch') }));
        check(kept.active === SH && kept.n === 1 && !kept.dlg, `row 28: Keep — the shooter and its staged assignment stay (${JSON.stringify(kept)})`);
        await clickUnit(other);
        await page.locator('#unit-switch-yes').click();
        const sw28 = await page.evaluate(() => ({ active: (window as any).__board.session.state.phase_state?.shooting?.active_shooter_id ?? '', n: ((window as any).__board.session.state.phase_state.shooting.pending_assignments ?? []).length, dlg: !!document.querySelector('#unit-switch') }));
        check(sw28.active === other && sw28.n === 0 && !sw28.dlg, `row 28: Switch — the staged assignments are discarded (CLEAR_ALL_ASSIGNMENTS) and ${other} is the shooter (${JSON.stringify(sw28)})`);
        // back to the first shooter (nothing staged now: the click switches at once) and stage the weapon again
        await clickUnit(SH);
        await rows.first().locator('button[data-ui="weapon"]').click();
        await page.locator(`#shoot-targets button[data-target="${TG}"]`).click();
        p = await pending();
        check((await page.evaluate(() => (window as any).__board.session.state.phase_state?.shooting?.active_shooter_id ?? '')) === SH && p.length === 1 && p[0].w === first, `back to ${SH} at once (nothing staged) and its weapon staged again`);
      } else check(false, 'row 27 setup: another unit that can shoot');
    }
    check(((await page.locator(`#weapon-tree .weapon-row[data-weapon="${first}"] .weapon-target`).textContent()) ?? '').match(/^\d+→\[A\] /) !== null && (await page.locator('#weapon-tree .weapon-row .weapon-target', { hasText: '(Click to Select)' }).count()) === n - 1, 'its row reads "N→[A] target" (_refresh_weapon_row_split_text: bearer count + chip letter), the others "(Click to Select)"');
    await page.screenshot({ path: join(out, `board-p5-weapon-tree${SFX}.png`), fullPage: true });
    // Godot labels its panel buttons; no action id shows ("SELECT_SHOOTER: …", "Next END_SHOOTING: …"); the target
    // sits in its own column on the weapon's line (ShootingController's Tree), not wrapped under it.
    const btnTexts = (await page.locator('#panel button:visible').allTextContents()).map((t) => t.trim());
    const raw = btnTexts.filter((t) => /^[A-Z_]+:/.test(t) || /^[A-Z]+(_[A-Z]+)+$/.test(t));
    check(btnTexts.length > 0 && raw.length === 0, `no panel button shows an action id (${btnTexts.length} buttons${raw.length ? `; raw: ${raw.join(' | ')}` : ''})`);
    const sameLine = await page.evaluate(() => [...document.querySelectorAll('#weapon-tree .weapon-row')].every((r) => {
      const b = r.querySelector('button[data-ui="weapon"]')?.getBoundingClientRect();
      const t = r.querySelector('.weapon-target')?.getBoundingClientRect();
      return !!b && !!t && t.width > 0 ? Math.abs((b.top + b.bottom) / 2 - (t.top + t.bottom) / 2) < b.height : true;
    }));
    check(sameLine, 'each weapon\'s target ("→ name" / "(Click to Select)") is on the weapon\'s line');
    // the same weapon at the same target again: already aimed (info, nothing sent)
    const h0 = await page.evaluate(() => (window as any).__board.session.history.length);
    check((await tree.getAttribute('data-selected')) === first, 'the weapon stays picked after its assignment');
    await page.locator(`#shoot-targets button[data-target="${TG}"]`).click();
    check((await page.locator('#shoot-note').getAttribute('data-tone')) === 'info' && ((await page.locator('#shoot-note').textContent()) ?? '').includes('is already aimed at') && (await page.evaluate(() => (window as any).__board.session.history.length)) === h0, `"${await page.locator('#shoot-note').textContent()}" — nothing sent`);
    // the row's clear
    await page.locator(`#weapon-tree .weapon-row[data-weapon="${first}"] button[data-ui="clear-weapon"]`).click();
    p = await pending();
    check(p.length === 0, 'the row\'s ✕: CLEAR_ASSIGNMENT for that weapon');
    // no weapon picked: the target click aims every weapon (quick-assign); Clear empties it
    // clicking the picked weapon again unpicks it
    if ((await tree.getAttribute('data-selected')) === first) await page.locator(`#weapon-tree .weapon-row[data-weapon="${first}"] button[data-ui="weapon"]`).click();
    check((await tree.getAttribute('data-selected')) === '', 'the weapon is unpicked');
    await page.locator(`#shoot-targets button[data-target="${TG}"]`).click();
    p = await pending();
    check(p.length >= 2 && p.every((x) => x.t === TG), `no weapon picked: every weapon aimed (${p.map((x) => x.w).join(', ')})`);
    await page.locator('#clear-assignments').click();
    const last = await page.evaluate(() => { const h = (window as any).__board.session.history; return h[h.length - 1].action.type; });
    check(last === 'CLEAR_ALL_ASSIGNMENTS' && (await pending()).length === 0, 'Clear: CLEAR_ALL_ASSIGNMENTS, nothing aimed');
  }

  // Phase 5: the shooter's "instead of shooting" actions (ShootingController Perform Action) — cf_g01 R3 P1, Plunder
  {
    await live('live=smokescreen&auto=0');
    const PU = 'U_CUSTODIAN_GUARD_D';
    await clickUnit(PU);
    if (await has(`#panel button[data-action-type="SELECT_SHOOTER"][data-unit="${PU}"]`)) await press('SELECT_SHOOTER', PU);
    await page.evaluate(() => { const { ui, F } = (window as any).__board; for (let i = 0; i < 4; i++) { const w = F.pendingWindow(ui.session.state); if (!w) break; ui.run(F.declineWindowAction(w)); } });
    const pa = page.locator('#perform-action');
    check((await pa.count()) === 1 && ((await pa.textContent()) ?? '').startsWith('Plunder ') && (await pa.getAttribute('title')) === 'Give up shooting to perform a secondary mission action', `Perform Action: "${await pa.textContent()}"`);
    // Y1 d6a7e328d: the ActionsManager is ported — Start Action buttons are real (no "not available" note)
    check((await page.locator('#shoot-actions').getAttribute('data-blocked')) === 'false', 'Start Action: the ported ActionsManager answers (no "not available" note)');
    // Y4 1fbf923e5 wired START_ACTION to the engine's ActionsManager (was: shown as not available, unported)
    check((await page.locator('#shoot-actions').getAttribute('data-blocked')) === 'false' && ((await page.locator('#start-action-0').textContent()) ?? '') === 'Start Action: Hold Position', `Start Action offered: "${await page.locator('#start-action-0').textContent()}"`);
    await page.screenshot({ path: join(out, `board-p5-perform-action${SFX}.png`), fullPage: true });
    await pa.click();
    const r = await page.evaluate(() => { const s = (window as any).__board.session; const h = s.history; return { last: h[h.length - 1].action, shot: s.state.phase_state.shooting?.units_that_shot ?? [] }; });
    check(r.last.type === 'PERFORM_SECONDARY_ACTION' && r.last.payload?.mission_id === 'plunder' && r.shot.includes(PU), `PERFORM_SECONDARY_ACTION (${JSON.stringify(r.last.payload)}): the unit gave up shooting`);
  }
  // Y1 (g70 human-game, a Blade Champion's Cleanse): a unit that cannot be selected to shoot (no ranged weapon, so no
  // SELECT_SHOOTER) still performs the action the engine offers it, from its own panel. Setup, not under test: the same
  // Custodian Guard with its ranged profile removed (the engine then offers PERFORM_SECONDARY_ACTION and no SELECT_SHOOTER).
  {
    await live('live=smokescreen&auto=0');
    const PU = 'U_CUSTODIAN_GUARD_D';
    await page.evaluate((u: string) => { const { ui } = (window as any).__board; const m = ui.session.state.units[u].meta; m.weapons = m.weapons.filter((w: any) => String(w.type).toLowerCase() !== 'ranged'); ui.render(); }, PU);
    await clickUnit(PU);
    await page.evaluate(() => { const { ui, F } = (window as any).__board; for (let i = 0; i < 4; i++) { const w = F.pendingWindow(ui.session.state); if (!w) break; ui.run(F.declineWindowAction(w)); } });
    const btn = page.locator(`#shoot-actions[data-unit="${PU}"] #perform-action[data-action-type="PERFORM_SECONDARY_ACTION"]`);
    check(!(await has(`#panel button[data-action-type="SELECT_SHOOTER"][data-unit="${PU}"]`)) && (await btn.count()) === 1 && ((await btn.textContent()) ?? '').startsWith('Plunder ') && !(await has(`#actions button[data-action-type="PERFORM_SECONDARY_ACTION"]`)),
      `no ranged weapon: no Select to shoot, but the selected unit gets "Instead of shooting" with Perform ("${((await btn.first().textContent().catch(() => '')) ?? '').slice(0, 50)}"), not a raw unit-action button`);
    await page.screenshot({ path: join(out, `board-perform-no-ranged${SFX}.png`), fullPage: true });
    if ((await btn.count()) === 1) {
      await btn.click();
      const r = await page.evaluate(() => { const s = (window as any).__board; const h = s.session.history; return { last: h[h.length - 1].action, err: s.ui.error ?? '', shot: s.session.state.phase_state.shooting?.units_that_shot ?? [] }; });
      check(r.last.type === 'PERFORM_SECONDARY_ACTION' && r.last.actor_unit_id === PU && r.err === '' && r.shot.includes(PU), `a click performs it (${JSON.stringify(r.last.payload ?? {})})`);
    }
  }

  // Phase 5: Start Action (11e 16.01; Y1's ported ActionsManager, d6a7e328d) — cf_g01 R2 P1, Custodian Guard Beta: the
  // shooter's "Start Action: Hold Position" button gives up its shooting for the action
  {
    await live('live=shooting-kill&auto=0');
    const AU = 'U_CUSTODIAN_GUARD_B';
    await clickUnit(AU);
    if (await has(`#panel button[data-action-type="SELECT_SHOOTER"][data-unit="${AU}"]`)) await press('SELECT_SHOOTER', AU);
    await page.evaluate(() => { const { ui, F } = (window as any).__board; for (let i = 0; i < 4; i++) { const w = F.pendingWindow(ui.session.state); if (!w) break; ui.run(F.declineWindowAction(w)); } });
    const sa = page.locator('#start-action-0');
    check((await sa.count()) === 1 && (await sa.textContent()) === 'Start Action: Hold Position', `the shooter offers "${await sa.textContent()}"`);
    await page.screenshot({ path: join(out, `board-p5-start-action${SFX}.png`), fullPage: true });
    await sa.click();
    const r = await page.evaluate((u: string) => {
      const s = (window as any).__board.session;
      const h = s.history;
      const sp = s.state.phase_state.shooting ?? {};
      return { last: h[h.length - 1].action, shot: (sp.units_that_shot ?? []).includes(u), hasShot: !!s.state.units[u].flags?.has_shot, active: sp.active_shooter_id ?? '', err: (window as any).__board.ui.error ?? '', flags: Object.keys(s.state.units[u].flags ?? {}).filter((k: string) => /action/i.test(k)) };
    }, AU);
    check(r.last.type === 'START_ACTION' && r.last.payload?.action_id !== '' && r.shot && r.hasShot && r.active !== AU && r.err === '',
      `START_ACTION ${JSON.stringify(r.last.payload)}: the unit gave up shooting (units_that_shot, has_shot; action flags: ${r.flags.join(', ') || 'none'})`);
  }

  // Z3 (hot-seat e2e, z3b bd6f4979e): a charge move that opens a stratagem window (Blitz Brigade IMPENDING KRUNCH,
  // unit_ended_charge_move). The board sent APPLY_CHARGE_MOVE + COMPLETE_UNIT_CHARGE as one batch: COMPLETE was refused
  // ("Waiting for Player 1 to decide on a stratagem") and the whole move rolled back. Now APPLY goes alone, the window
  // and the Tank Shock decision are answered, then COMPLETE follows (Godot's order). Setup, not under test (Z3's prep):
  // ork11e_orks_active, P1 Blitz Brigade, the Battlewagon at (8", 48") and Custodian Guard F at (8", 57").
  {
    const BW = 'U_BATTLEWAGON_A', CG = 'U_CUSTODIAN_GUARD_F';
    await page.goto(`${url}?save=ork11e_orks_active&phase=9&seed=11&auto=0&detachments=${encodeURIComponent('1:Blitz Brigade')}`);
    await page.waitForSelector('body[data-ready="1"]', { timeout: 60000 });
    await page.evaluate(([bw, cg]: string[]) => {
      const { ui, session, F } = (window as any).__board;
      const st = session.state;
      for (const [uid, at] of [[bw, [8, 48]], [cg, [8, 57]]] as Array<[string, number[]]>) {
        const ms = st.units[uid].models.filter((m: any) => m.position && m.alive !== false);
        const cx = ms.reduce((t: number, m: any) => t + m.position.x, 0) / ms.length, cy = ms.reduce((t: number, m: any) => t + m.position.y, 0) / ms.length;
        for (const m of st.units[uid].models) if (m.position) m.position = { x: m.position.x + at[0] * 40 - cx, y: m.position.y + at[1] * 40 - cy };
      }
      for (let i = 0; i < 6; i++) { const w = F.pendingWindow(st); if (!w) break; ui.run(F.declineWindowAction(w)); }
      ui.render();
    }, [BW, CG]);
    await clickUnit(BW);
    await page.locator(`#charge-targets button[data-target="${CG}"]`).click();
    await page.locator('#declare-charge').click();
    await page.evaluate(() => { const { ui, F } = (window as any).__board; for (let i = 0; i < 4; i++) { const w = F.pendingWindow(ui.session.state); if (!w) break; ui.run(F.declineWindowAction(w)); } });
    await press('CHARGE_ROLL', BW);
    for (const t of ['DECLINE_ABILITY_REROLL', 'DECLINE_COMMAND_REROLL']) if (await has(`#panel button[data-action-type="${t}"]`)) await press(t);
    const n0 = await page.evaluate(() => (window as any).__board.session.history.length);
    const mv = await page.evaluate(([bw]: string[]) => {
      const { session, F } = (window as any).__board;
      for (const r of [120, 160, 200, 240, 80, 280, 320]) for (const [dx, dy] of [[0, r], [r * 0.3, r], [-r * 0.3, r]]) if (session.trial(F.chargeMoveActions(session.state, bw, dx, dy).slice(0, 1)).valid) return [dx, dy];
      return null;
    }, [BW]);
    check(mv !== null, `IMPENDING KRUNCH case: a legal charge move for the Battlewagon (${JSON.stringify(mv)}; roll ${await page.evaluate((u: string) => (window as any).__board.session.state.phase_state.charge?.pending_charges?.[u]?.distance ?? 'done', BW)})`);
    if (mv) {
      await drag(BW, mv[0], mv[1]);
      // the staged charge (ChargeController, AI2 gap 10): the drop places the models; Confirm Charge Moves makes the move
      check((await page.evaluate(([n]: number[]) => (window as any).__board.session.history.length - n, [n0])) === 0 && (await page.locator('#confirm-charge:not([disabled])').count()) === 1, 'the drop stages the charge (nothing sent); Confirm Charge Moves is on');
      await page.locator('#confirm-charge').click();
      const s1 = await page.evaluate(([n]: number[]) => { const { session, F, ui } = (window as any).__board; return { types: session.history.slice(n).map((x: any) => x.action.type), w: F.pendingWindow(session.state), err: ui.error ?? '' }; }, [n0]);
      check(JSON.stringify(s1.types) === '["APPLY_CHARGE_MOVE"]' && s1.w?.windowId === 'unit_ended_charge_move' && s1.err === '',
        `the drop sends APPLY_CHARGE_MOVE alone and the move stands; the window opens (${s1.types.join(',')}; ${s1.w?.windowId ?? 'no window'}${s1.err ? `; error ${s1.err}` : ''})`);
      const card = page.locator('#window button[data-ui="use-window"][data-stratagem*="impending_krunch"]');
      check((await card.count()) >= 1, 'IMPENDING KRUNCH offered on the window');
      await page.screenshot({ path: join(out, `board-charge-window-before-complete${SFX}.png`), fullPage: true });
      await page.locator('#decline-window').click();
      for (let i = 0; i < 3; i++) {
        if (await has('#panel button[data-action-type="DECLINE_TANK_SHOCK"]')) await press('DECLINE_TANK_SHOCK');
        else if (await has('#decline-window')) await page.locator('#decline-window').click();
      }
      const s2 = await page.evaluate(([n, bw]: [number, string]) => { const { session } = (window as any).__board; return { types: session.history.slice(n).map((x: any) => x.action.type), charged: !!session.state.units[bw].flags?.charged_this_turn, cur: session.state.phase_state.charge?.current_charging_unit ?? '' }; }, [n0, BW] as [number, string]);
      check(s2.types[0] === 'APPLY_CHARGE_MOVE' && s2.types[s2.types.length - 1] === 'COMPLETE_UNIT_CHARGE' && s2.charged && s2.cur !== BW,
        `the window answered, COMPLETE_UNIT_CHARGE follows (${s2.types.join(' -> ')})`);
    }
  }

  // Phase 5: Q / E during the charge move (ChargeController._rotate_dragging_model, Z2 gap rows 46 / 66) — ork11e_ab_move
  // P1 Charge: Warbuggies (one model, oval base) charge Custodian Guard B (roll 10). Mid-drag E E turns the ghost 30°; the
  // drop stages the turn; Confirm Charge Moves sends per_model_rotations and the buggy ends turned
  {
    await page.goto(`${url}?save=ork11e_ab_move&phase=9&seed=1&auto=0`);
    await page.waitForSelector('body[data-ready="1"]', { timeout: 60000 });
    const CB = 'U_WARBUGGIES_A', CT = 'U_CUSTODIAN_GUARD_B';
    await clickUnit(CB);
    await clickUnit(CT);
    await page.locator('#declare-charge').click();
    await press('CHARGE_ROLL', CB);
    if (await has('#panel button[data-action-type="DECLINE_COMMAND_REROLL"]')) await press('DECLINE_COMMAND_REROLL');
    const plan = await page.evaluate((u: string) => {
      const { session, F } = (window as any).__board;
      const m = session.state.units[u].models.find((q: any) => q.alive !== false);
      const ap = F.snapToContact(session.ctx, session.state, u).actions?.[0];
      const path = ap?.payload?.per_model_paths?.[String(m.id)];
      if (!path) return null;
      const end = path[path.length - 1];
      return { id: String(m.id), rot0: Number(m.rotation ?? 0), base: String(m.base_type), dx: Number(end[0]) - m.position.x, dy: Number(end[1]) - m.position.y };
    }, CB);
    check(plan !== null && plan.base !== 'circular', `charge rolled: a contact end for the ${plan?.base} buggy (${JSON.stringify(plan)})`);
    if (plan) {
      const a = await screenOf(CB);
      const b = await screenOf(CB, plan.dx, plan.dy);
      await page.mouse.move(a.x, a.y);
      await page.mouse.down();
      await page.mouse.move(b.x, b.y, { steps: 10 });
      await page.keyboard.press('e');
      await page.keyboard.press('e');
      const turn = await page.evaluate(() => document.querySelector('#board svg g.ghost g.ghost-model[data-turn]')?.getAttribute('data-turn') ?? '');
      check(turn === '30', `E E while dragging the charging buggy turns its ghost 30° (data-turn ${turn})`);
      await page.screenshot({ path: join(out, `board-p5-charge-rotate${SFX}.png`), fullPage: true });
      await page.mouse.up();
      const st = await page.evaluate((id: string) => { const cs = (window as any).__board.ui.chargeStage(); return { rot: cs?.apply.payload.per_model_rotations?.[id] ?? null, valid: !!cs?.verdict.valid, ghost: document.querySelector('#board svg g.ghost.charge-stage g.ghost-model[data-rot]')?.getAttribute('data-rot') ?? '' }; }, plan.id);
      check(st.rot !== null && Math.abs(st.rot - (plan.rot0 + Math.PI / 6)) < 1e-6 && st.valid && st.ghost !== '', `the drop stages the turn: per_model_rotations ${plan.id} = ${st.rot === null ? 'none' : ((st.rot * 180) / Math.PI).toFixed(0)}°, staged ghost turned (data-rot ${st.ghost}), the phase takes it`);
      await page.keyboard.press('q');
      const still = await page.evaluate((id: string) => (window as any).__board.ui.chargeStage()?.apply.payload.per_model_rotations?.[id] ?? null, plan.id);
      check(still !== null && Math.abs(still - st.rot) < 1e-9, 'Q with no model being dragged does not turn the staged model (Godot: rotation only while dragging)');
      await page.locator('#confirm-charge').click();
      for (let i = 0; i < 4; i++) {
        if (await has('#panel button[data-action-type="DECLINE_TANK_SHOCK"]')) await press('DECLINE_TANK_SHOCK');
        else if (await has('#decline-window')) await page.locator('#decline-window').click();
        else break;
      }
      const after = await page.evaluate(([u, id]: [string, string]) => { const { session } = (window as any).__board; const m = session.state.units[u].models.find((q: any) => String(q.id) === id); return { rot: Number(m.rotation ?? 0), charged: !!session.state.units[u].flags?.charged_this_turn, types: session.history.map((h: any) => h.action.type).filter((t: string) => t === 'APPLY_CHARGE_MOVE') }; }, [CB, plan.id] as [string, string]);
      check(after.types.length === 1 && Math.abs(after.rot - (plan.rot0 + Math.PI / 6)) < 1e-6, `Confirm Charge Moves: the buggy ends turned ${((after.rot * 180) / Math.PI).toFixed(0)}° (APPLY_CHARGE_MOVE per_model_rotations)`);
      await page.screenshot({ path: join(out, `board-p5-charge-rotated${SFX}.png`), fullPage: true });
    }
  }

  // Phase 5: Snap to Contact (ChargeController T-092) — cf_g01 R1 P1 charge, Custodian Guard Gamma into Wazdakka Gutsmek
  {
    await live('live=charge');
    const SU = 'U_CUSTODIAN_GUARD_C';
    await clickUnit(SU);
    await clickUnit('U_WAZDAKKA_GUTSMEK_A');
    // a second target adds with Ctrl (ChargeController: a plain click picks one alone, row 35; a phone tap adds)
    if (!PHONE) await page.keyboard.down('Control');
    await clickUnit('U_STORMBOYZ_C');
    if (!PHONE) await page.keyboard.up('Control');
    // row 37, two targets: "to reach ALL 2 targets (farthest: …)", a line per target, the every-target rule
    const req2 = await page.evaluate(() => ({ v: document.querySelector('#charge-requirement .charge-req-verdict')?.textContent ?? '', lines: document.querySelector('#charge-requirement .charge-req-lines')?.textContent ?? '' }));
    check(/^Needs 2D6 ≥ \d+\.\d" to reach ALL 2 targets \(farthest: .+\)/.test(req2.v) && (req2.lines.match(/needs roll ≥/g) ?? []).length === 2 && req2.lines.includes('EVERY declared target'), `row 37: two targets: "${req2.v}"`);
    await page.locator('#declare-charge').click();
    await press('CHARGE_ROLL', SU);
    if (await has('#panel button[data-action-type="USE_COMMAND_REROLL"]')) await press('USE_COMMAND_REROLL');
    const sb = page.locator('#snap-to-contact');
    check((await sb.count()) === 1 && ((await sb.getAttribute('title')) ?? '').startsWith('Place all remaining models in base-to-base contact'), 'charge move awaited: Snap to Contact button');
    check((await page.locator('#confirm-charge[disabled]').count()) === 1, 'staged charge: Confirm Charge Moves is off until a model is placed');
    check((await page.locator('#confirm-charge[data-pulse]').count()) === 0 && (await page.locator('#snap-to-contact[disabled]').count()) === 0, 'row 49: nothing placed: Confirm does not pulse, Snap is on');
    const before = await page.evaluate((u: string) => (window as any).__board.session.state.units[u].models.map((m: any) => ({ ...m.position })), SU);
    const h0 = await page.evaluate(() => (window as any).__board.session.history.length);
    // AI3: Godot's Snap snaps only models_to_move (the unplaced ones). Setup, not under test: one model placed 1" toward
    // the target through the board's drop API (a Shift-drag); then the real Snap click keeps it and places the rest
    const pre = await page.evaluate((u: string) => {
      const { ui, session } = (window as any).__board;
      const m = session.state.units[u].models.find((q: any) => q.alive !== false);
      const t = session.state.units.U_WAZDAKKA_GUTSMEK_A.models[0].position;
      const len = Math.hypot(t.x - m.position.x, t.y - m.position.y);
      for (const f of [40, 30, 20, 60]) {
        const v = ui.dragUnit(u, ((t.x - m.position.x) / len) * f, ((t.y - m.position.y) / len) * f, new Set([`${u}/${m.id}`]));
        if (v.valid) return { id: String(m.id), at: ui.chargeStage()?.apply.payload.per_model_paths[String(m.id)]?.[1] ?? null };
      }
      return null;
    }, SU);
    if (pre) {
      await sb.click();
      const kept = await page.evaluate((id: string) => { const cs = (window as any).__board.ui.chargeStage(); return { at: cs?.apply.payload.per_model_paths[id]?.[1] ?? null, placed: cs?.placed ?? 0 }; }, pre.id);
      check(JSON.stringify(kept.at) === JSON.stringify(pre.at) && kept.placed > 1, `Snap keeps the placed model ${pre.id} where it was and places the rest (${kept.placed} placed)`);
      // Godot's Undo Last Model: one model per press, the last placed first (the snapped ones, then the dragged one)
      const undo1 = await page.evaluate(() => { const b = document.querySelector('#undo-charge-model') as HTMLButtonElement; b.click(); return (window as any).__board.ui.chargeStage()?.placed ?? 0; });
      check(undo1 === kept.placed - 1, `Undo Last Model takes back ONE model per press (${kept.placed} -> ${undo1})`);
      for (let i = 0; i < 12 && (await page.locator('#board svg g.ghost.charge-stage').count()) > 0; i++) await page.locator('#undo-charge-model').click();
    } else check(false, 'setup: one model could be placed toward the target');
    await sb.click();
    // ChargeController (AI2 gap 10): Snap places the models (ghosts), nothing is sent until Confirm Charge Moves
    const staged = await page.evaluate(() => ({ n: (window as any).__board.session.history.length, ghost: document.querySelector('#board svg g.ghost.charge-stage')?.getAttribute('data-valid') ?? '', placed: Number(document.querySelector('#board svg g.ghost.charge-stage')?.getAttribute('data-placed') ?? 0), note: document.querySelector('#charge-note')?.textContent ?? '' }));
    check(staged.n === h0 && staged.ghost === 'true' && staged.placed > 0 && /Confirm Charge Moves/.test(staged.note), `Snap stages ${staged.placed} model(s) (green ghosts, nothing sent): "${staged.note}"`);
    await page.screenshot({ path: join(out, `board-p5-charge-staged${SFX}.png`), fullPage: true });
    // Z2 gap sweep row 49 (ChargeController._update_confirm_button_emphasis / _refresh_charge_buttons): the enabled Confirm
    // pulses; with every model placed (models_to_move empty) Snap to Contact is disabled
    const emph = await page.evaluate(() => {
      const c = document.querySelector<HTMLButtonElement>('#confirm-charge');
      const sn = document.querySelector<HTMLButtonElement>('#snap-to-contact');
      const { ui, session } = (window as any).__board;
      const unit = session.state.units.U_CUSTODIAN_GUARD_C;
      return { pulse: c?.dataset.pulse ?? '', anim: c ? getComputedStyle(c).animationName : '', disabled: !!c?.disabled, snapOff: !!sn?.disabled, placed: ui.chargeStage()?.placed ?? 0, alive: unit.models.filter((m: any) => m.alive !== false).length };
    });
    check(emph.pulse === '1' && emph.anim === 'w40k-confirm-pulse' && !emph.disabled, `row 49: with a staged move Confirm Charge Moves pulses (${JSON.stringify(emph)})`);
    check(emph.placed >= emph.alive && emph.snapOff, `row 49: every model placed (${emph.placed}/${emph.alive}): Snap to Contact is disabled`);
    await page.locator('#undo-charge-model').click();
    check((await page.locator('#snap-to-contact[disabled]').count()) === 0, 'row 49: after Undo Last Model one model is left to place, Snap is on again');
    for (let i = 0; i < 12 && (await page.locator('#board svg g.ghost.charge-stage').count()) > 0; i++) await page.locator('#undo-charge-model').click();
    check((await page.locator('#board svg g.ghost.charge-stage').count()) === 0 && (await page.locator('#confirm-charge[disabled]').count()) === 1, `Undo Last Model, once per placed model (${staged.placed}), takes the snapped placement back`);
    await sb.click();
    await page.locator('#confirm-charge').click();
    const after = await page.evaluate((u: string) => { const s = (window as any).__board.session; const h = s.history; return { types: h.slice(-2).map((x: any) => x.action.type), ps: s.state.units[u].models.map((m: any) => ({ ...m.position })), charged: s.state.units[u].flags?.charged_this_turn }; }, SU);
    check(JSON.stringify(after.types) === '["APPLY_CHARGE_MOVE","COMPLETE_UNIT_CHARGE"]' && after.charged === true, `snapped: ${after.types.join(' + ')} accepted (charged_this_turn)`);
    check(after.ps.some((p: any, i: number) => Math.hypot(p.x - before[i].x, p.y - before[i].y) > 1), 'the models moved');
    const contact = await page.evaluate((u: string) => {
      const st = (window as any).__board.session.state;
      const r = (m: any) => (Number(m.base_mm ?? 32) / 2) * (40 / 25.4);
      const t = st.units.U_WAZDAKKA_GUTSMEK_A.models.filter((m: any) => m.alive !== false);
      return st.units[u].models.filter((m: any) => t.some((x: any) => Math.hypot(x.position.x - m.position.x, x.position.y - m.position.y) - r(x) - r(m) <= 0.9 * 40 + 1)).length;
    }, SU);
    check(contact >= 1 && staged.note.startsWith('Snapped ') && ((await page.locator('#charge-note').textContent()) ?? '') === 'Charge move made', `${contact} model(s) in base contact (≤ 0.9"): "${staged.note}" -> "${await page.locator('#charge-note').textContent()}"`);
    await page.screenshot({ path: join(out, `board-p5-snap-contact${SFX}.png`), fullPage: true });
  }

  // Gap sweep rows 41-44 (ChargeController): after the roll, per-model reach rings + the targets' ER rings; a charge drag is
  // clamped to the roll (Used / Left readout) and the grabbed model snaps magnetically to base contact within 1.5".
  // cf_g01 R1 P1, Custodian Guard Gamma into Wazdakka Gutsmek (as the Snap to Contact block above).
  {
    await live('live=charge');
    const SU = 'U_CUSTODIAN_GUARD_C';
    await clickUnit(SU);
    // Z2 gap sweep row 36 (ChargeController charge_info_label): the step line follows the charge
    const step0 = (await page.locator('#charge-step').textContent()) ?? '';
    check(step0.startsWith('Step 2: Click a target'), `row 36: charger selected -> "${step0}"`);
    // Z2 gap sweep row 38 (ChargeController._refresh_target_list): each target row reads "Name (x.x\")"
    const rows38 = await page.locator('#charge-targets button[data-ui="charge-target"]').allTextContents();
    check(rows38.length > 0 && rows38.every((t) => /\(\d+\.\d"\)$/.test(t)), `row 38: the charge targets show their distance (${rows38.join(' | ')})`);
    // row 34 (ChargeController._try_click_select_target): a click on an enemy the charger cannot charge says why
    {
      const far = await page.evaluate((u: string) => {
        const st = (window as any).__board.session.state;
        const ok = new Set([...document.querySelectorAll('#charge-targets button[data-target]')].map((b) => b.getAttribute('data-target')));
        const c = st.units[u].models.find((m: any) => m.alive !== false).position;
        const cand = Object.keys(st.units).filter((x) => Number(st.units[x].owner) !== Number(st.units[u].owner) && !ok.has(x) && !st.units[x].attached_to && st.units[x].models.some((m: any) => m.alive !== false && m.position));
        cand.sort((x, y) => { const d = (k: string): number => { const p = st.units[k].models.find((m: any) => m.alive !== false && m.position).position; return Math.hypot(p.x - c.x, p.y - c.y); }; return d(y) - d(x); });
        return cand[0] ?? '';
      }, SU);
      check(far !== '', `row 34 setup: an enemy out of charge reach (${far})`);
      if (far) {
        await clickUnit(far);
        const r = await page.evaluate(() => ({ warn: (window as any).__board.ui.clickWarning, toast: (() => { const t = document.querySelector<HTMLElement>('#board-toast'); return t && !t.hidden ? `${t.dataset.tone}:${t.textContent}` : ''; })(), sel: (window as any).__board.ui.selected, chosen: [...(window as any).__board.ui.chosen] }));
        check(/12"|not in this unit's target list|cannot|can't/i.test(r.warn) && r.toast === `warn:${r.warn}` && r.sel === SU && r.chosen.length === 0, `row 34: a click on ${far} warns "${r.warn}"; the charger stays selected, no target picked`);
        await page.screenshot({ path: join(out, `board-row34-charge-ineligible${SFX}.png`), fullPage: !PHONE });
      }
    }
    await clickUnit('U_WAZDAKKA_GUTSMEK_A');
    // Z2 gap sweep row 37 (ChargeController._update_charge_requirement_hint, 11e): "Needs 2D6 ≥ X" to reach <target>", the
    // need = the target's distance (11.04), coloured by the odds, plus the 11.04 note
    const req = await page.evaluate(() => ({ v: document.querySelector('#charge-requirement .charge-req-verdict')?.textContent ?? '', need: Number(document.querySelector('#charge-requirement')?.getAttribute('data-need') ?? -1), colour: document.querySelector('#charge-requirement')?.getAttribute('data-colour') ?? '', note: document.querySelector('#charge-requirement')?.textContent ?? '', row: [...document.querySelectorAll('#charge-targets button[data-target="U_WAZDAKKA_GUTSMEK_A"]')].map((b) => b.textContent ?? '')[0] ?? '' }));
    const rowDist = Number((/\((\d+\.\d)"\)$/.exec(req.row) ?? [])[1] ?? -2);
    const wantColour = req.need > 12 ? '#f25a5a' : req.need >= 11 ? '#f0803c' : req.need >= 8 ? '#f0d84a' : '#5fe36a';
    check(req.v.startsWith(`Needs 2D6 ≥ ${rowDist.toFixed(1)}" to reach `) && req.need === rowDist && req.colour === wantColour && req.note.includes('11.04: a target must be within the roll itself'), `row 37: "${req.v}" (${req.colour}), the need = the row's distance ${rowDist}"`);
    await page.screenshot({ path: join(out, `board-row37-charge-requirement${SFX}.png`), fullPage: !PHONE });
    // Z2 gap sweep row 35 (ChargeController._try_click_select_target / select_target_by_id): on desktop a plain click
    // on another target picks it ALONE, Ctrl+click adds; a phone tap adds (no modifier key: web deviation)
    {
      await clickUnit('U_STORMBOYZ_C');
      const c1 = await page.evaluate(() => [...(window as any).__board.ui.chosen].sort());
      check(PHONE ? JSON.stringify(c1) === '["U_STORMBOYZ_C","U_WAZDAKKA_GUTSMEK_A"]' : JSON.stringify(c1) === '["U_STORMBOYZ_C"]', `row 35: ${PHONE ? 'a tap adds' : 'a plain click picks one alone'} (${JSON.stringify(c1)})`);
      if (!PHONE) {
        await page.keyboard.down('Control');
        await clickUnit('U_WAZDAKKA_GUTSMEK_A');
        await page.keyboard.up('Control');
        const c2 = await page.evaluate(() => [...(window as any).__board.ui.chosen].sort());
        check(JSON.stringify(c2) === '["U_STORMBOYZ_C","U_WAZDAKKA_GUTSMEK_A"]', `row 35: Ctrl+click adds (${JSON.stringify(c2)})`);
        await page.locator('#charge-targets button[data-ui="charge-target"][data-target="U_WAZDAKKA_GUTSMEK_A"]').click();
        const c3 = await page.evaluate(() => [...(window as any).__board.ui.chosen].sort());
        check(JSON.stringify(c3) === '["U_WAZDAKKA_GUTSMEK_A"]', `row 35: a plain click on a target row picks it alone (${JSON.stringify(c3)})`);
      } else {
        await clickUnit('U_STORMBOYZ_C');
        const c3 = await page.evaluate(() => [...(window as any).__board.ui.chosen].sort());
        check(JSON.stringify(c3) === '["U_WAZDAKKA_GUTSMEK_A"]', `row 35: a second tap takes it out again (${JSON.stringify(c3)})`);
      }
    }
    const step1 = (await page.locator('#charge-step').textContent()) ?? '';
    check(step1 === "Step 3: Click 'Declare Charge' to proceed", `row 36: one target picked -> "${step1}"`);
    await page.locator('#declare-charge').click();
    const step2 = (await page.locator('#charge-step').textContent()) ?? '';
    check(step2 === "Click 'Roll 2D6' for charge distance", `row 36: declared -> "${step2}"`);
    await press('CHARGE_ROLL', SU);
    if (await has('#panel button[data-action-type="USE_COMMAND_REROLL"]')) await press('USE_COMMAND_REROLL');
    {
      const tot = await page.evaluate((u: string) => { const log = (window as any).__board.session.state.phase_state?.charge?.dice_log ?? []; const d = [...log].reverse().find((x: any) => x.context === 'charge_roll' && x.unit_id === u); return d && d.charge_failed !== true ? Number(d.total) : -1; }, SU);
      const step3 = (await page.locator('#charge-step').textContent()) ?? '';
      check(tot > 0 && step3 === `Rolled ${tot}": drag models into engagement range, or click 'Snap to Contact' (max ${tot}" each)`, `row 36: rolled -> "${step3}"`);
      // row 38: after the roll the target rows stay; the ones the roll left out read "— beyond roll" (11.04)
      const rolled = await page.evaluate(() => [...document.querySelectorAll('#charge-rolled-targets .charge-row')].map((r) => ({ t: r.getAttribute('data-target'), beyond: r.getAttribute('data-beyond') === 'true', text: r.textContent ?? '' })));
      const dist = (x: { text: string }): number => Number((/\((\d+\.\d)"\)/.exec(x.text) ?? [])[1] ?? -1);
      check(rolled.length >= 2 && rolled.every((r) => r.beyond === dist(r) > tot && r.text.endsWith('— beyond roll') === r.beyond) && rolled.some((r) => r.beyond), `row 38: after the ${tot}" roll: ${rolled.map((r) => r.text).join(' | ')}`);
      await page.screenshot({ path: join(out, `board-row38-beyond-roll${SFX}.png`), fullPage: !PHONE });
    }
    const info = await page.evaluate((u: string) => {
      const st = (window as any).__board.session.state;
      return { roll: Number(st.phase_state.charge.pending_charges[u]?.distance ?? 0), n: st.units[u].models.filter((m: any) => m.alive !== false).length };
    }, SU);
    const rings = await page.evaluate(() => ({ reach: document.querySelectorAll('#board svg g.charge-move-rings circle.charge-reach').length, er: document.querySelectorAll('#board svg g.charge-move-rings circle.charge-target-er').length, label: document.querySelector('#board svg g.charge-move-rings text.charge-reach-label')?.textContent ?? '' }));
    check(info.roll > 0 && rings.reach === info.n && rings.er >= 1 && rings.label === `Charge: ${info.roll}"`, `rows 81/82: after the roll (${info.roll}"), ${rings.reach} reach rings (one per model) and ${rings.er} target ER ring(s), "${rings.label}"`);
    await page.screenshot({ path: join(out, `board-p5-charge-rings${SFX}.png`), fullPage: true });
    // the board point of the first model, and the target
    const geo = await page.evaluate((u: string) => {
      const st = (window as any).__board.session.state;
      const t = st.units.U_WAZDAKKA_GUTSMEK_A.models[0];
      // the model nearest the target (the one a roll can bring into the 1.5" snap zone)
      const m = st.units[u].models.filter((q: any) => q.alive !== false).sort((a: any, b: any) => Math.hypot(a.position.x - t.position.x, a.position.y - t.position.y) - Math.hypot(b.position.x - t.position.x, b.position.y - t.position.y))[0];
      return { id: String(m.id), x: m.position.x, y: m.position.y, tx: t.position.x, ty: t.position.y };
    }, SU);
    const toScreen = (x: number, y: number): Promise<{ x: number; y: number }> => page.evaluate((q: any) => { const svg = document.querySelector('#board svg') as SVGSVGElement; const p = new DOMPoint(q.x, q.y).matrixTransform(((svg.querySelector('g.w40k-rot') as SVGGraphicsElement | null) ?? svg).getScreenCTM()!); return { x: p.x, y: p.y }; }, { x, y });
    const dragTo = async (bx: number, by: number, during?: () => Promise<void>): Promise<void> => {
      // the grabbed model mid-screen first (the phone's panel pushes the board below the fold after the roll)
      await page.evaluate(([u, id]: string[]) => document.querySelector(`#board svg g.unit[data-unit="${u}"] g.model[data-model="${id}"]`)?.scrollIntoView({ block: 'center', inline: 'center' }), [SU, geo.id]);
      const a = await toScreen(geo.x, geo.y);
      const b = await toScreen(bx, by);
      await page.mouse.move(a.x, a.y);
      await page.mouse.down();
      await page.mouse.move((a.x + b.x) / 2, (a.y + b.y) / 2, { steps: 4 });
      await page.mouse.move(b.x, b.y, { steps: 4 });
      if (during) await during();
      await page.mouse.up();
    };
    // 1) far past the roll, straight at the target: the drag stops at the roll (Left never below 0)
    const len = Math.hypot(geo.tx - geo.x, geo.ty - geo.y);
    const far = { x: geo.x + ((geo.tx - geo.x) / len) * (info.roll + 8) * 40, y: geo.y + ((geo.ty - geo.y) / len) * (info.roll + 8) * 40 };
    let ro = { used: -1, left: -1 };
    await dragTo(far.x, far.y, async () => {
      ro = await page.evaluate(() => { const g = document.querySelector('#board svg g.charge-readout'); return { used: Number(g?.getAttribute('data-used') ?? -1), left: Number(g?.getAttribute('data-left') ?? -1) }; });
    });
    check(ro.used > 0 && ro.used <= info.roll + 0.01 && ro.left >= -0.01, `row 41/43: dragging ${info.roll + 8}" toward the target, the readout holds at the roll (Used ${ro.used.toFixed(2)}", Left ${ro.left.toFixed(2)}")`);
    // the drop is staged (a path) or refused (the board keeps the dropped delta in ui.last): either way it is the clamped one
    const drop1 = await page.evaluate((id: string) => {
      const ui = (window as any).__board.ui;
      const p = ui.chargeStage()?.apply.payload.per_model_paths[id] ?? null;
      if (p) return { staged: true, inches: Math.hypot(p[1][0] - p[0][0], p[1][1] - p[0][1]) / 40 };
      return ui.last ? { staged: false, inches: Math.hypot(ui.last.dx, ui.last.dy) / 40 } : null;
    }, geo.id);
    check(!!drop1 && drop1.inches > 0 && drop1.inches <= info.roll + 0.02, `row 41: the drop is clamped too (model ${geo.id} ${drop1?.staged ? 'placed' : 'dropped (refused)'} ${drop1?.inches.toFixed(2)}" of the ${info.roll}" roll, the cursor went ${info.roll + 8}")`);
    for (let i = 0; i < 12 && (await page.locator('#board svg g.ghost.charge-stage').count()) > 0; i++) await page.locator('#undo-charge-model').click();
    // 2) to 1" short of base contact with the target: the grabbed model snaps into contact (cyan lock in Godot)
    const rr = (mm: number): number => (mm * 40) / 25.4 / 2;
    const tb = await page.evaluate(() => (window as any).__board.session.state.units.U_WAZDAKKA_GUTSMEK_A.models[0]);
    const mb = await page.evaluate(([u, id]: string[]) => (window as any).__board.session.state.units[u].models.find((q: any) => String(q.id) === id), [SU, geo.id]);
    const tR = tb.base_type === 'oval' && tb.base_dimensions ? (Math.min(tb.base_dimensions.length, tb.base_dimensions.width) * 40) / 25.4 / 2 : rr(Number(tb.base_mm ?? 32));
    // 0.7" short of contact along the line (the oval's half-width faces it: 0.7" to ~1.25" short whichever axis does)
    const stop = len - tR - rr(Number(mb.base_mm ?? 40)) - 0.7 * 40;
    check(stop / 40 <= info.roll, `row 42 setup: model ${geo.id} can reach 0.7" short of the target on the ${info.roll}" roll (${(stop / 40).toFixed(2)}")`);
    {
      let snapped = '';
      await dragTo(geo.x + ((geo.tx - geo.x) / len) * stop, geo.y + ((geo.ty - geo.y) / len) * stop, async () => {
        snapped = (await page.locator('#board svg g.charge-readout').getAttribute('data-snapped')) ?? '';
      });
      const gap = await page.evaluate((id: string) => (window as any).__board.ui.chargeStage()?.apply.payload.per_model_paths[id]?.[1] ?? null, geo.id);
      check(snapped === 'U_WAZDAKKA_GUTSMEK_A' && gap !== null, `row 42: a drop 0.7" short of contact snaps the grabbed model into base contact with the target (snap ${snapped || 'none'}; placed ${JSON.stringify(gap)})`);
      await page.screenshot({ path: join(out, `board-p5-charge-magnet${SFX}.png`), fullPage: true });
    }
    // Z2 gap sweep row 45 (ChargeController multi-select, Godot live: Ctrl+A picks every model of the charging unit):
    // Ctrl+click toggles models into the group, a drag on a picked model moves the group (each placed: staged per model),
    // Ctrl+A picks all, Esc clears. Desktop (Ctrl / a key)
    if (!PHONE) {
      for (let i = 0; i < 12 && (await page.locator('#board svg g.ghost.charge-stage').count()) > 0; i++) await page.locator('#undo-charge-model').click();
      const two: string[] = await page.evaluate((u: string) => (window as any).__board.session.state.units[u].models.filter((m: any) => m.alive !== false).slice(0, 2).map((m: any) => String(m.id)), SU);
      for (const id of two) {
        const pt = await page.evaluate(([u, mid]: string[]) => { const g = document.querySelector(`#board svg g.unit[data-unit="${u}"] g.model[data-model="${mid}"]`)!; g.scrollIntoView({ block: 'center', inline: 'center' }); const r = g.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; }, [SU, id]);
        await page.keyboard.down('Control');
        await page.mouse.move(pt.x, pt.y);
        await page.mouse.down();
        await page.mouse.up();
        await page.keyboard.up('Control');
      }
      const g1 = await page.evaluate(() => [...(window as any).__board.ui.group].sort());
      check(JSON.stringify(g1) === JSON.stringify(two.map((id: string) => `${SU}/${id}`).sort()), `row 45: Ctrl+click picks two models of the charging unit (${JSON.stringify(g1)})`);
      // a drag on a picked model moves both (toward the target, 1"): two models placed, the others not
      const g0 = await page.evaluate(([u, mid]: string[]) => (window as any).__board.session.state.units[u].models.find((m: any) => String(m.id) === mid).position, [SU, two[0]]);
      // a delta the two can take together (toward the target, 1-3", a little either side; staged and taken back)
      const gd: number[] = await page.evaluate(([u, ks, ux, uy]: [string, string[], number, number]) => {
        const ui = (window as any).__board.ui;
        for (const inch of [1, 1.5, 2, 2.5, 3]) for (const turn of [0, 0.4, -0.4, 0.8, -0.8]) {
          const c = Math.cos(turn), sn = Math.sin(turn);
          const d = [Math.round((ux * c - uy * sn) * inch * 40), Math.round((ux * sn + uy * c) * inch * 40)];
          const ok = ui.dragUnit(u, d[0], d[1], new Set(ks)).valid;
          while (ui.chargeStage()) ui.undoChargeStage();
          if (ok) return d;
        }
        return [Math.round(ux * 40), Math.round(uy * 40)];
      }, [SU, two.map((id: string) => `${SU}/${id}`), (geo.tx - geo.x) / len, (geo.ty - geo.y) / len] as [string, string[], number, number]);
      const a = await toScreen(g0.x, g0.y);
      const b = await toScreen(g0.x + gd[0], g0.y + gd[1]);
      await page.mouse.move(a.x, a.y);
      await page.mouse.down();
      await page.mouse.move(b.x, b.y, { steps: 6 });
      await page.mouse.up();
      const placed = await page.evaluate(() => Object.keys((window as any).__board.ui.chargeStage()?.apply.payload.per_model_paths ?? {}).sort());
      check(JSON.stringify(placed) === JSON.stringify([...two].sort()), `row 45: dragging a picked model moves the picked group (${JSON.stringify(gd)}): ${JSON.stringify(placed)} placed, the rest stay`);
      await page.keyboard.press('Control+a');
      const all = await page.evaluate((u: string) => ({ g: (window as any).__board.ui.group.size, n: (window as any).__board.session.state.units[u].models.filter((m: any) => m.alive !== false).length }), SU);
      check(all.g === all.n, `row 45: Ctrl+A picks every model of the charging unit (${all.g}/${all.n})`);
      await page.keyboard.press('Escape');
      check((await page.evaluate(() => (window as any).__board.ui.group.size)) === 0, 'row 45: Esc clears the pick');
      for (let i = 0; i < 12 && (await page.locator('#board svg g.ghost.charge-stage').count()) > 0; i++) await page.locator('#undo-charge-model').click();
    }
    // Z2 gap sweep row 47 (ChargeController: a placed model is picked up where it now stands and continues; each hop is a
    // waypoint of its per_model_paths, the distance adds up over the hops): hop 1 is 4" toward the target from the
    // token, hop 2 starts on the placed ghost and is dragged 6" further: it stops where the path totals the roll
    {
      for (let i = 0; i < 12 && (await page.locator('#board svg g.ghost.charge-stage').count()) > 0; i++) await page.locator('#undo-charge-model').click();
      const ux = (geo.tx - geo.x) / len;
      const uy = (geo.ty - geo.y) / len;
      // (a Shift-drag: this one model; a plain drag moves the whole unit, here into Custodian Guard Delta)
      await page.keyboard.down('Shift');
      await dragTo(geo.x + ux * 160, geo.y + uy * 160);
      await page.keyboard.up('Shift');
      const p1 = await page.evaluate((id: string) => (window as any).__board.ui.chargeStage()?.apply.payload.per_model_paths[id] ?? null, geo.id);
      check(!!p1 && p1.length === 2 && Math.abs(Math.hypot(p1[1][0] - p1[0][0], p1[1][1] - p1[0][1]) / 40 - 4) < 0.05, `row 47 setup: hop 1 places model ${geo.id} 4" toward the target (${JSON.stringify(p1)})`);
      if (p1 && p1.length === 2) {
        const end1 = { x: p1[1][0], y: p1[1][1] };
        const c = Math.cos(0.45);
        const sn = Math.sin(0.45);
        const vx = ux * c - uy * sn;
        const vy = ux * sn + uy * c;
        const a = await toScreen(end1.x, end1.y);
        const b = await toScreen(end1.x + vx * 240, end1.y + vy * 240);
        let used2 = -1;
        await page.mouse.move(a.x, a.y);
        await page.mouse.down();
        await page.mouse.move((a.x + b.x) / 2, (a.y + b.y) / 2, { steps: 4 });
        await page.mouse.move(b.x, b.y, { steps: 4 });
        used2 = Number((await page.locator('#board svg g.charge-readout').getAttribute('data-used')) ?? -1);
        await page.mouse.up();
        const r = await page.evaluate((id: string) => { const ui = (window as any).__board.ui; const p = ui.chargeStage()?.apply.payload.per_model_paths[id] ?? ui.last; return { p, last: ui.last ? { dx: ui.last.dx, dy: ui.last.dy, why: ui.last.verdict?.reason ?? '' } : null }; }, geo.id);
        const p2 = r.p as number[][] | null;
        const total = p2 && Array.isArray(p2) ? p2.slice(1).reduce((t: number, q: number[], i: number) => t + Math.hypot(q[0] - p2[i][0], q[1] - p2[i][1]) / 40, 0) : -1;
        check(!!p2 && Array.isArray(p2) && p2.length === 3 && Math.hypot(p2[1][0] - end1.x, p2[1][1] - end1.y) < 0.5 && total <= info.roll + 0.05 && total >= info.roll - 0.3 && used2 >= info.roll - 0.3 && used2 <= info.roll + 0.01, `row 47: the placed model, picked up from its ghost, moves on: path ${p2 ? JSON.stringify(p2.map((q: number[]) => q.map((v) => Math.round(v)))) : 'none'} (3 points: origin, hop 1, hop 2), held at ${total.toFixed(2)}" of the ${info.roll}" roll over both hops (Used ${used2.toFixed(2)}")${r.last ? `; refused: ${r.last.why}` : ''}`);
        await page.screenshot({ path: join(out, `board-row47-charge-hops${SFX}.png`), fullPage: !PHONE });
      }
    }
  }

  // Phase 5: Heroic Intervention (15.11) on the board — the Godot fixture hi_pretrigger (R? P2 Orks' Charge phase ends):
  // P1's prompt per unit and mode, then the HI unit's drag -> APPLY_HEROIC_INTERVENTION_MOVE
  {
    await page.goto(`${url}?save=hi_pretrigger&seed=42&auto=0`);
    await page.waitForSelector('body[data-ready="1"]', { timeout: 60000 });
    await page.locator('#panel button[data-action-type="END_CHARGE"]').first().click();
    // (the Contemptor: with this seed's roll the board's charge-move budget — ChargeController's, ruins cost the Telemon
    // 3.5" of its 6" — stages the Telemon nowhere, although the phase itself takes a 3.5" move at [32,-137])
    const fray = page.locator('#panel button[data-action-type="USE_HEROIC_INTERVENTION"]', { hasText: 'Contemptor-Achillus Dreadnought — Into the Fray' });
    const offered = await page.locator('#panel button[data-action-type="USE_HEROIC_INTERVENTION"]').allTextContents();
    check((await fray.count()) >= 1 && offered.every((t) => t.endsWith('Into the Fray')), `END_CHARGE: P1's Heroic Intervention prompt, per unit and usable mode — no charged enemy, so no Leap to Defend (${offered.join(' | ')})`);
    // Y1 human-game (coordinator, wave 11): a board that never saw the decision_required event (a networked page, a
    // reload) showed only the engine's template "Use Heroic Intervention" (no unit_id: refused). The prompt is rebuilt
    // from the state, and the template is never a button.
    const rebuilt = await page.evaluate(() => {
      const { ui } = (window as any).__board;
      ui.decisions = [];
      ui.render();
      const btns = [...document.querySelectorAll('#panel button[data-action-type="USE_HEROIC_INTERVENTION"]')];
      return { decision: document.querySelector('#decision')?.getAttribute('data-kind') ?? '', n: btns.length, unitless: btns.filter((b) => !/—/.test(b.textContent ?? '')).map((b) => b.textContent) };
    });
    check(rebuilt.decision === 'heroic_intervention' && rebuilt.n === offered.length && rebuilt.unitless.length === 0, `Heroic Intervention without the event: the per-unit prompt is rebuilt from the state (${rebuilt.n} buttons), no unit-less "Use Heroic Intervention" (${JSON.stringify(rebuilt.unitless)})`);
    await fray.first().click();
    const hm = page.locator('#hi-move');
    check((await hm.count()) === 1 && (await hm.getAttribute('data-unit')) === 'U_CONTEMPTOR-ACHILLUS_DREADNOUGHT_H' && (await hm.getAttribute('data-mode')) === 'into_the_fray' && Number(await hm.getAttribute('data-distance')) > 0, `Into the Fray used: the HI move banner (${await hm.getAttribute('data-distance')}")`);
    await hm.locator('button[data-ui="select"]').click();
    check((await page.locator('#drag-hint').getAttribute('data-kind')) === 'hi', 'the HI unit is draggable (Heroic Intervention move)');
    const HU = 'U_CONTEMPTOR-ACHILLUS_DREADNOUGHT_H';
    // setup: deltas the board stages AND the phase takes as a whole (staged, then taken back; nothing sent), at angles
    // around Warboss B; a pointer drop near it snaps base-to-base (ChargeController._calculate_snap_to_base_contact, no
    // overlap check), so the drop below tries them for real and keeps the first whose ghost is green
    const cands: number[][] = await page.evaluate((u: string) => {
      const { ui, session } = (window as any).__board;
      const st = session.state;
      const m = st.units[u].models[0].position;
      const out: number[][] = [];
      for (const w of st.units.U_WARBOSS_B.models.filter((q: any) => q.alive !== false)) {
        for (let ang = 0; ang < 360; ang += 15) {
          for (let L = 100; L >= 30; L -= 5) {
            const d = [Math.round(w.position.x + Math.cos((ang * Math.PI) / 180) * L - m.x), Math.round(w.position.y + Math.sin((ang * Math.PI) / 180) * L - m.y)];
            const ok = ui.dragUnit(u, d[0], d[1]).valid && ui.chargeStage()?.verdict.valid === true;
            while (ui.chargeStage()) ui.undoChargeStage();
            if (ok) {
              out.push(d);
              break;
            }
          }
        }
      }
      // the search's last refused try is not the player's: no red ghost left behind
      ui.last = null;
      ui.render();
      return out;
    }, HU);
    const hd: number[] | null = cands[0] ?? null;
    check(hd !== null, `legal HI moves toward Warboss B (${cands.length}: ${JSON.stringify(cands.slice(0, 4))})`);
    // Z2 gap sweep row 48 (ChargeController is_hi_move): the counter-charge gets the charge-move tools — Snap to Contact
    // stages, Undo Last Model takes it back, a drop stages, Confirm Charge Moves sends APPLY_HEROIC_INTERVENTION_MOVE
    {
      const h0 = await page.evaluate(() => (window as any).__board.session.history.length);
      const step = (await page.locator('#charge-step').textContent()) ?? '';
      check(/^Rolled \d+": drag models into engagement range, or click 'Snap to Contact' \(max \d+" each\)$/.test(step), `row 48: the HI step line, as live Godot's (${step})`);
      check((await page.locator('#snap-to-contact').count()) === 1 && (await page.locator('#confirm-charge[disabled]').count()) === 1, 'row 48: Snap to Contact offered, Confirm off until a model is placed');
      await page.locator('#snap-to-contact').click();
      const sn = await page.evaluate(() => ({ placed: (window as any).__board.ui.chargeStage()?.placed ?? 0, type: (window as any).__board.ui.chargeStage()?.apply.type ?? '', h: (window as any).__board.session.history.length, note: document.querySelector('#charge-note')?.textContent ?? '' }));
      check(sn.placed > 0 && sn.type === 'APPLY_HEROIC_INTERVENTION_MOVE' && sn.h === h0, `row 48: Snap stages ${sn.placed} model(s) as an HI move, nothing sent ("${sn.note}")`);
      for (let i = 0; i < 12 && (await page.locator('#board svg g.ghost.charge-stage').count()) > 0; i++) await page.locator('#undo-charge-model').click();
      check((await page.locator('#confirm-charge[disabled]').count()) === 1, 'row 48: Undo Last Model takes the snap back');
    }
    if (hd) {
      const p0 = await page.evaluate((u: string) => ({ ...(window as any).__board.session.state.units[u].models[0].position }), HU);
      let green = false;
      let dropped: number[] = hd;
      for (const c of cands.slice(0, 12)) {
        let v = '';
        await drag(HU, c[0], c[1], async () => {
          v = (await page.locator('#board svg g.ghost:not(.charge-stage)').first().getAttribute('data-valid')) ?? '';
        });
        if (v === 'true') {
          green = true;
          dropped = c;
          break;
        }
        await page.evaluate(() => { const ui = (window as any).__board.ui; while (ui.chargeStage()) ui.undoChargeStage(); ui.last = null; ui.render(); });
      }
      check(green, `HI drag: green ghost (a drop toward Warboss B at ${JSON.stringify(dropped)})`);
      const staged = await page.evaluate(() => ({ placed: (window as any).__board.ui.chargeStage()?.placed ?? 0, valid: (window as any).__board.ui.chargeStage()?.verdict.valid ?? false, last: (window as any).__board.session.history.slice(-1).map((x: any) => x.action.type) }));
      check(staged.placed > 0 && staged.valid && !staged.last.includes('APPLY_HEROIC_INTERVENTION_MOVE'), `row 48: the drop stages the HI move (${staged.placed} model(s), legal), nothing sent yet`);
      await page.screenshot({ path: join(out, `board-row48-hi-staged${SFX}.png`), fullPage: !PHONE });
      const hiDist = Number(await hm.getAttribute('data-distance'));
      await page.locator('#confirm-charge').click();
      const r = await page.evaluate((u: string) => { const s = (window as any).__board.session; const h = s.history; return { last: h.slice(-3).map((x: any) => x.action.type), hi: s.state.units[u].flags?.heroic_intervention, phase: s.state.meta.phase, p: { ...s.state.units[u].models[0].position } }; }, HU);
      const movedIn = Math.hypot(r.p.x - p0.x, r.p.y - p0.y) / 40;
      check(r.last.includes('APPLY_HEROIC_INTERVENTION_MOVE') && r.hi === true && movedIn > 0.5 && movedIn <= hiDist + 0.01, `Confirm Charge Moves: APPLY_HEROIC_INTERVENTION_MOVE made — the Contemptor moved ${movedIn.toFixed(2)}" (flags.heroic_intervention, phase ${r.phase})`);
      await page.screenshot({ path: join(out, `board-p5-hi-move${SFX}.png`), fullPage: true });
    }
  }

  // Phase 5: manual wound allocation (AllocationGroupOverlay's pick step) — Allarus Custodians shoot Gretchin Alpha
  {
    await live('live=shooting-kill&auto=0');
    // setup, not under test: the SHOOT (the quick-assign payloads), other windows declined
    const shot = await page.evaluate(() => {
      const { ui, F } = (window as any).__board;
      const s = ui.session;
      const decl = () => { for (let i = 0; i < 4; i++) { const w = F.pendingWindow(s.state); if (!w) break; ui.run(F.declineWindowAction(w)); } };
      ui.run({ type: 'SELECT_SHOOTER', actor_unit_id: 'U_ALLARUS_CUSTODIANS_A' });
      decl();
      const assigns = F.shootingAssignActions(s.ctx, s.state, 'U_ALLARUS_CUSTODIANS_A', 'U_GRETCHIN_A').map((a: any) => a.payload);
      const ok = ui.run({ type: 'SHOOT', actor_unit_id: 'U_ALLARUS_CUSTODIANS_A', payload: { assignments: assigns } });
      decl();
      return { ok, pending: (s.state.phase_state.shooting.pending_save_data ?? []).length };
    });
    check(shot.ok && shot.pending > 0, `setup: Allarus shoot Gretchin Alpha, saves pending (${JSON.stringify(shot)})`);
    const am = page.locator('#allocate-manually');
    check((await am.count()) === 1, 'the defender may allocate wounds manually');
    await page.evaluate(() => { (window as any).__board.ui.nextSavesSeed = 1; });
    await am.click();
    const ms = page.locator('#manual-saves');
    // Z2 gap row 108, AllocationGroupOverlay step 1: Gretchin Alpha has two groups (the W2 Runtherd, ten W1 Gretchin), so
    // the defender declares the 05.03 order first: ▲ / ▼ reorder (validated live), then "Confirm Order & Roll Saves"
    {
      const rowsTxt = async (): Promise<string[]> => (await ms.locator('.alloc-row').allTextContents()).map((t) => t.replace(/[▲▼]/g, '').replace(/\s+/g, ' ').trim());
      const r0 = await rowsTxt();
      check((await ms.getAttribute('data-step')) === 'order' && r0.length === 2 && /^1\. 1 model\(s\) W2 /.test(r0[0]) && /^2\. 10 model\(s\) W1 /.test(r0[1]) && (await ms.locator('.alloc-row').first().locator('button[data-ui="alloc-up"]').isDisabled()) && (await ms.locator('.alloc-row').last().locator('button[data-ui="alloc-down"]').isDisabled()),
        `row 108: ALLOCATION ORDER first — ${r0.join(' | ')}`);
      check((await page.locator('#confirm-order').textContent()) === 'Confirm Order & Roll Saves' && !(await page.locator('#confirm-order').isDisabled()) && (await ms.locator('.die').count()) === 0, 'row 108: no die rolled yet; "Confirm Order & Roll Saves" on');
      await ms.locator('.alloc-row').first().locator('button[data-ui="alloc-down"]').click();
      const r1 = await rowsTxt();
      check(/^1\. 10 model\(s\) W1 /.test(r1[0]) && /^2\. 1 model\(s\) W2 /.test(r1[1]) && (await ms.locator('.alloc-order').getAttribute('data-valid')) === 'true', `row 108: ▼ moves the Runtherd's group down (${r1.join(' | ')}), still a legal order`);
      await page.screenshot({ path: join(out, `board-p5-alloc-order${SFX}.png`), fullPage: true });
      await ms.locator('.alloc-row').last().locator('button[data-ui="alloc-up"]').click();
      check(/^1\. 1 model\(s\) W2 /.test((await rowsTxt())[0]), 'row 108: ▲ moves it back');
      await page.locator('#confirm-order').click();
    }
    // AllocationGroupOverlay step 2: the defender (3 CP) is offered the Command Re-roll on a failed save die
    const cp0 = await page.evaluate(() => Number((window as any).__board.session.state.players['2'].cp));
    const failedDice = ms.locator('button.die.failed[data-ui="save-reroll"]');
    check((await ms.getAttribute('data-step')) === 'reroll' && (await failedDice.count()) > 0 && (await page.locator('#keep-rolls').count()) === 1 && (await page.locator('#confirm-removal').count()) === 0,
      `the saves are rolled (${(await ms.locator('.die').allTextContents()).join(' ')}); COMMAND RE-ROLL (1 CP) offered on ${await failedDice.count()} failed dice, Keep Rolls shown`);
    await page.screenshot({ path: join(out, `board-p5-save-reroll${SFX}.png`), fullPage: true });
    const rerollDie = Number(await failedDice.first().getAttribute('data-die'));
    const rerollFrom = Number(await failedDice.first().textContent());
    await failedDice.first().click();
    const done = ms.locator('.save-reroll-done');
    const rerollTo = Number(await done.getAttribute('data-new'));
    check((await done.count()) === 1 && Number(await done.getAttribute('data-die')) === rerollDie && Number(await done.getAttribute('data-original')) === rerollFrom
      && Number((await ms.locator('.save-batch .die').nth(rerollDie).textContent())) === rerollTo && (await ms.getAttribute('data-step')) === 'pick',
      `a click on failed die ${rerollDie + 1} re-rolls it (${rerollFrom} → ${rerollTo}); then the pick step`);
    check((await ms.getAttribute('data-step')) === 'pick' && (await ms.locator('.die').count()) > 0, `the saves are rolled first (${(await ms.locator('.die').allTextContents()).join(' ')}), then the pick step`);
    const grp = ms.locator('.save-group').first();
    const need = Number(await grp.getAttribute('data-need'));
    check(need > 0 && (await page.locator('#board svg g.save-picks').count()) === 1 && (await page.locator('#confirm-removal').isDisabled()), `pick ${need} casualties: candidates ringed on the board, Confirm removal disabled`);
    await page.screenshot({ path: join(out, `board-p5-manual-saves${SFX}.png`), fullPage: true });
    // the first pick on the board (a click on a candidate model), the rest from the panel
    // pick from the END of the list (not the order Auto-pick would take), to prove the choice is honoured
    const firstVi = Number(await grp.locator('button[data-ui="save-pick"]').last().getAttribute('data-vi'));
    const spared = Number(await grp.locator('button[data-ui="save-pick"]').first().getAttribute('data-vi'));
    const firstAt = await page.evaluate((vi: number) => {
      const { ui, F } = (window as any).__board;
      const p = F.savesPreview(ui.session.ctx, ui.session.state, 1).batches[0];
      const m = p.models[vi];
      const pos = ui.session.state.units[m.unitId].models.find((q: any) => String(q.id) === m.modelId).position;
      document.querySelector('#board')!.scrollIntoView({ block: 'start' });
      const q = new DOMPoint(pos.x, pos.y).matrixTransform(((document.querySelector('#board svg g.w40k-rot') ?? document.querySelector('#board svg')) as SVGGraphicsElement).getScreenCTM()!);
      return { x: q.x, y: q.y };
    }, firstVi);
    await page.mouse.move(firstAt.x, firstAt.y);
    await page.mouse.down();
    await page.mouse.up();
    check((await page.locator(`#manual-saves button[data-vi="${firstVi}"]`).getAttribute('class')) === 'on', 'a click on a candidate model on the board picks it');
    for (let i = 1; i < need; i++) await page.locator('#manual-saves .save-group button[data-ui="save-pick"]:not(.on)').last().click();
    check(!(await page.locator('#confirm-removal').isDisabled()), `${need} picked: Confirm removal enabled`);
    const picked = await page.locator('#manual-saves button[data-ui="save-pick"].on').evaluateAll((els: Element[]) => els.map((e) => Number(e.getAttribute('data-vi'))));
    const realPicked = await page.evaluate((vis: number[]) => { const { ui, F } = (window as any).__board; const p = F.savesPreview(ui.session.ctx, ui.session.state, 1).batches[0]; return vis.map((v) => p.models[v]); }, [...picked, spared]);
    const sparedModel = realPicked.pop();
    await page.locator('#confirm-removal').click();
    const after = await page.evaluate((ms: any[]) => {
      const s = (window as any).__board.session;
      const h = s.history;
      const a = h.slice().reverse().find((x: any) => x.action.type === 'ALLOCATE_SAVES').action;
      return { payload: a.payload, cp: Number(s.state.players['2'].cp), dead: ms.map((m: any) => s.state.units[m.unitId].models.find((q: any) => String(q.id) === m.modelId).alive === false) };
    }, [...realPicked, sparedModel]);
    check(after.payload.command_reroll?.die_index === rerollDie && after.cp === cp0 - 1, `ALLOCATE_SAVES carries command_reroll {die_index: ${rerollDie}}; the defender paid 1 CP (${cp0} → ${after.cp})`);
    check(Array.isArray(after.payload.order) && after.payload.order.length === 2, `row 108: ALLOCATE_SAVES carries the declared order (${JSON.stringify(after.payload.order)})`);
    check(!picked.includes(spared), 'the first candidate is not picked');
    check(after.payload.rng_seed === 1 && JSON.stringify(after.payload.casualty_picks) === JSON.stringify([...picked].sort((a, b) => a - b)), `ALLOCATE_SAVES {rng_seed: 1, casualty_picks: ${JSON.stringify(after.payload.casualty_picks)}}`);
    check(after.dead.slice(0, -1).every(Boolean) && after.dead[after.dead.length - 1] === false, `exactly the picked models are removed (${realPicked.map((m: any) => m.label).join(', ')}); ${sparedModel.label}, not picked, survives`);
  }

  // Phase 5: manual wound allocation in the FIGHT (APPLY_MELEE_SAVES -> ALLOCATE_SAVES {rng_seed, allocations}) — g03 #427,
  // the melee into Gretchin Alpha: the dice are rolled ahead with the seed, and the phase rolls exactly those
  {
    await page.goto(`${url}?bundle=g03_cvo_disruption_vs_purge_the_foe_2_4003&live=427&auto=0`);
    await page.waitForSelector('body[data-ready="1"]', { timeout: 60000 });
    // setup, not under test: pile-ins, the first fighter's attacks and its hits / wounds, up to the defender's saves
    const setup = await page.evaluate(() => {
      const { ui, F } = (window as any).__board;
      const s = ui.session;
      const trace: string[] = [];
      for (let i = 0; i < 40; i++) {
        const av = ui.available().actions;
        const w = F.pendingWindow(s.state);
        if (w) { trace.push(`decline ${w.windowId}`); ui.run(F.declineWindowAction(w)); continue; }
        if (av.some((a: any) => a.type === 'APPLY_MELEE_SAVES')) return { owed: s.state.phase_state.fight.pending_melee_save_data.map((p: any) => p.target_unit_id), trace };
        const a = ['PILE_IN', 'END_PILE_IN', 'SELECT_FIGHTER', 'ROLL_DICE', 'CONFIRM_AND_RESOLVE_ATTACKS', 'ASSIGN_ATTACKS_UI', 'CONTINUE_TO_WOUNDS', 'CONTINUE_TO_SAVES'].map((t) => av.find((x: any) => x.type === t)).find(Boolean);
        if (!a) { trace.push(`stuck: ${av.map((x: any) => x.type).join(',')} phase ${s.phase}`); break; }
        if (a.type === 'ASSIGN_ATTACKS_UI') {
          const f = F.fightAttackTargets(s.ctx, s.state, av);
          const ws = f ? F.meleeWeaponIds(s.ctx, s.state, f.fighter) : [];
          if (!f || !f.targets.some((t: string) => ws.some((x: any) => ui.run({ type: 'ASSIGN_ATTACKS', unit_id: f.fighter, target_id: t, weapon_id: x.id })))) { trace.push(`no attack: ${JSON.stringify(f)} ${ui.error}`); break; }
          trace.push('ASSIGN_ATTACKS');
          continue;
        }
        const d = a.type === 'ROLL_DICE' ? a : (F.asDispatchable(a) ?? a);
        const ok = ui.run(d);
        trace.push(`${d.type}${ok ? '' : ` refused: ${ui.error}`}`);
        if (!ok) break;
      }
      return { owed: [] as string[], trace };
    });
    const owed = setup.owed;
    check(owed.length > 0, `setup: the defender owes melee saves (${owed.join(', ')}; ${setup.trace.join(' > ')})`);
    await page.evaluate(() => { (window as any).__board.ui.nextSavesSeed = 7; });
    await page.locator('#allocate-manually').click();
    const ms = page.locator('#manual-saves');
    // row 108: a target with more than one 05.03 group asks for the order first (the default order is kept here)
    if ((await ms.getAttribute('data-step')) === 'order') await page.locator('#confirm-order').click();
    const rolls = (await ms.locator('.save-batch').first().locator('.die').allTextContents()).map(Number);
    const lastRolls = (await ms.locator('.save-batch').last().locator('.die').allTextContents()).map(Number);
    check(Number(await ms.getAttribute('data-batches')) === owed.length && rolls.length > 0, `fight: every pending melee batch rolled ahead (${owed.length}; first ${rolls.join(' ')})`);
    await page.screenshot({ path: join(out, `board-p5-manual-melee-saves${SFX}.png`), fullPage: true });
    if (await page.locator('#confirm-removal').isDisabled()) await page.locator('#auto-pick').click();
    else await page.locator('#confirm-removal').click();
    const done = await page.evaluate(() => {
      const s = (window as any).__board.session;
      const a = s.history.slice().reverse().find((x: any) => x.action.type === 'ALLOCATE_SAVES').action;
      const save = (s.state.phase_state.fight?.dice_log ?? []).filter((d: any) => d.context === 'save').pop() ?? null;
      return { payload: a.payload, rolls: save?.rolls_raw ?? null, owed: (s.state.phase_state.fight?.pending_melee_save_data ?? []).length };
    });
    check(done.payload.rng_seed === 7 && Array.isArray(done.payload.allocations) && done.payload.allocations.length === owed.length && done.owed === 0, `ALLOCATE_SAVES ${JSON.stringify(done.payload)}: the melee saves are applied`);
    check(JSON.stringify(done.rolls) === JSON.stringify(lastRolls), `the phase rolled the previewed dice (last batch: ${JSON.stringify(done.rolls)} vs ${JSON.stringify(lastRolls)})`);
  }

  /** In-page search of a legal drag (same trial the ghost uses). kind: move | fall | charge | pile */
  const legal = (unit: string, kind: string, toward: string, radii: number[]): Promise<[number, number] | null> =>
    page.evaluate(
      ([u, k, t, rs]: [string, string, string, number[]]) => {
        const { session, F } = (window as any).__board;
        const st = session.state;
        const c = (id: string) => { const ms = st.units[id].models.filter((m: any) => m.alive !== false); return [ms.reduce((a: number, m: any) => a + m.position.x, 0) / ms.length, ms.reduce((a: number, m: any) => a + m.position.y, 0) / ms.length]; };
        const enemy = () => {
          const me = c(u);
          let best = '', bd = Infinity;
          for (const [id, x] of Object.entries(st.units) as any) {
            if (x.owner === st.units[u].owner || !(x.models ?? []).some((m: any) => m.alive !== false && m.position)) continue;
            const p = c(id); const d = Math.hypot(p[0] - me[0], p[1] - me[1]);
            if (d < bd) { bd = d; best = id; }
          }
          return best;
        };
        const tt = t === '*enemy' ? enemy() : t;
        const base = tt ? Math.atan2(c(tt)[1] - c(u)[1], c(tt)[0] - c(u)[0]) : Math.PI / 2;
        const acts = (dx: number, dy: number) => k === 'charge' ? F.chargeMoveActions(st, u, dx, dy) : k === 'pile' ? [F.fightMoveAction(st, 'PILE_IN', u, dx, dy)] : k === 'consolidate' ? [F.fightMoveAction(st, 'CONSOLIDATE', u, dx, dy)] : F.unitMoveActions(st, u, dx, dy, F.activeMove(st, u) ? null : 'BEGIN_NORMAL_MOVE');
        for (const r of rs) for (let a = 0; a < 24; a++) {
          const ang = base + (a % 2 ? 1 : -1) * Math.ceil(a / 2) * (Math.PI / 12);
          const dx = Math.round(r * Math.cos(ang)), dy = Math.round(r * Math.sin(ang));
          if (session.trial(acts(dx, dy)).valid) return [dx, dy];
        }
        return null;
      },
      [unit, kind, toward, radii],
    );
  const alive = (unit: string): Promise<number> => page.evaluate((u: string) => (window as any).__board.session.state.units[u].models.filter((m: any) => m.alive !== false).length, unit);
  const flag = (unit: string, f: string): Promise<unknown> => page.evaluate(([u, k]: [string, string]) => (window as any).__board.session.state.units[u].flags?.[k], [unit, f]);

  // ---- HUD: VP / CP / objectives follow the engine state (cf_g01 #720, after three rounds)
  await live('live=r4-fight');
  const hv = await page.evaluate(() => { const st = (window as any).__board.session.state; return [1, 2].map((p) => ({ vp: st.players[String(p)].vp, cp: st.players[String(p)].cp })); });
  for (const p of [1, 2]) {
    const el = page.locator(`#hud .hud-player[data-player="${p}"]`);
    check((await el.getAttribute('data-vp')) === String(hv[p - 1].vp) && (await el.getAttribute('data-cp')) === String(hv[p - 1].cp), `HUD P${p}: ${hv[p - 1].vp} VP, ${hv[p - 1].cp} CP (engine state)`);
  }
  check(Number(hv[0].vp) + Number(hv[1].vp) > 0, 'VP scored by round 4');
  await page.screenshot({ path: join(out, `board-55-hud${SFX}.png`), fullPage: true });

  // ---- MOVEMENT: advance (dice + re-roll prompt) then drag
  await live('live=movement');
  const ADV = 'U_CUSTODIAN_GUARD_B';
  await clickUnit(ADV);
  await press('BEGIN_ADVANCE', ADV);
  check(await has('#dice .roll[data-type="BEGIN_ADVANCE"] tr[data-context="advance"]'), 'advance: the roll is shown in the dice panel');
  {
    // MovementController 'Confirm Movement Mode' (Advance): BEGIN_ADVANCE then LOCK_MOVEMENT_MODE {mode} (the phase may refuse it while a prompt is pending)
    const lk = await page.evaluate((u: string) => { const s = (window as any).__board.session; const h = s.history.map((x: any) => x.action.type); return { tail: h.slice(-2), locked: !!s.state.phase_state?.movement?.active_moves?.[u]?.mode_locked }; }, ADV);
    check(lk.tail.includes('BEGIN_ADVANCE') && (lk.tail[1] === 'LOCK_MOVEMENT_MODE') === lk.locked, `advance: BEGIN_ADVANCE ${lk.locked ? 'then LOCK_MOVEMENT_MODE (mode locked)' : '(lock refused by the phase while the re-roll prompt is up, as in Godot)'}: ${JSON.stringify(lk.tail)}`);
  }
  if (await has('#decision[data-kind="command_reroll"]')) {
    check(await has('#decision button[data-action-type="USE_COMMAND_REROLL"]') && await has('#decision button[data-action-type="DECLINE_COMMAND_REROLL"]'), 'advance: decision_required prompt (Command Re-roll: use / decline)');
    await page.screenshot({ path: join(out, `board-55-decision-reroll${SFX}.png`), fullPage: true });
    await page.locator('#decision button[data-action-type="DECLINE_COMMAND_REROLL"]').click();
    check(!(await has('#decision[data-kind="command_reroll"]')), 'decision answered: prompt gone');
  } else check(false, 'advance: no decision_required prompt for the Command Re-roll');
  const hint = await page.locator('#drag-hint').getAttribute('data-mode');
  check(hint === 'ADVANCE' && (await has('#move-type[data-mode="ADVANCE"] button.on[data-action-type="BEGIN_ADVANCE"]')), `advance in progress: the drag hint and the move-type switch say so (${hint})`);
  const ad = await legal(ADV, 'move', '', [240, 200, 160, 120]);
  check(ad !== null, `advance: a legal drag (${JSON.stringify(ad)})`);
  if (ad) {
    await drag(ADV, ad[0], ad[1]);
    check((await flag(ADV, 'advanced')) === true, 'advance move dispatched (flags.advanced)');
    await page.screenshot({ path: join(out, `board-53-advance${SFX}.png`), fullPage: true });
  }

  // ---- MOVEMENT: Confirm Movement Mode locks (LOCK_MOVEMENT_MODE accepted): once Command Re-roll is used this
  // phase, the next advance raises no prompt, so BEGIN_ADVANCE + LOCK_MOVEMENT_MODE go through as one step
  {
    await live('live=movement');
    await clickUnit(ADV);
    await press('BEGIN_ADVANCE', ADV);
    check(await has('#decision button[data-action-type="USE_COMMAND_REROLL"]'), 'lock: first advance raises the Command Re-roll prompt');
    await page.locator('#decision button[data-action-type="USE_COMMAND_REROLL"]').click();
    const LK = 'U_CUSTODIAN_GUARD_C';
    await clickUnit(LK);
    const n0 = await page.evaluate(() => (window as any).__board.session.history.length);
    await press('BEGIN_ADVANCE', LK);
    const lk = await page.evaluate(([u, n]: [string, number]) => { const s = (window as any).__board.session; return { tail: s.history.slice(n).map((x: any) => x.action.type), mv: s.state.phase_state?.movement?.active_moves?.[u] ?? null }; }, [LK, n0] as [string, number]);
    check(JSON.stringify(lk.tail) === '["BEGIN_ADVANCE","LOCK_MOVEMENT_MODE"]' && lk.mv?.mode_locked === true && lk.mv?.mode === 'ADVANCE', `lock: BEGIN_ADVANCE then LOCK_MOVEMENT_MODE accepted, mode locked (${JSON.stringify(lk.tail)})`);
    check(!(await has('#decision[data-kind="command_reroll"]')), 'lock: no re-roll prompt (Command Re-roll already used this phase)');
    const info = page.locator('#move-info');
    check((await info.getAttribute('data-mode')) === 'ADVANCE' && ((await info.textContent()) ?? '').includes('advance roll') && (await page.locator('#move-type').getAttribute('data-locked')) === 'true', `move readout: "${((await info.textContent()) ?? '').slice(0, 60)}"`);
    await page.screenshot({ path: join(out, `board-p5-mode-locked${SFX}.png`), fullPage: true });
    // one user step: Undo takes back both the lock and the begin
    await page.locator('#undo').click();
    check((await page.evaluate(() => (window as any).__board.session.history.length)) === n0, 'Undo takes back BEGIN_ADVANCE + LOCK_MOVEMENT_MODE together');
  }

  // ---- MOVEMENT: fall back (first engaged unit: cf_g01 #323, Wazdakka Gutsmek)
  await live('live=fall-back');
  const FB = 'U_WAZDAKKA_GUTSMEK_A';
  await clickUnit(FB);
  check(await has(`#actions button[data-action-type="BEGIN_FALL_BACK"]`), 'fall back offered for the engaged unit');
  await press('BEGIN_FALL_BACK', FB);
  const fd = await legal(FB, 'move', '', [240, 320, 280, 200]);
  check(fd !== null, `fall back: a legal drag (${JSON.stringify(fd)})`);
  if (fd) {
    await drag(FB, fd[0], fd[1]);
    check((await flag(FB, 'fell_back')) === true, 'fall back dispatched (flags.fell_back)');
    await page.screenshot({ path: join(out, `board-53-fall-back${SFX}.png`), fullPage: true });
  }

  // ---- MOVEMENT: attached character drags with its bodyguard (scenario attachment)
  await live('live=movement&attach=U_BLADE_CHAMPION_A:U_CUSTODIAN_GUARD_A');
  const CH = 'U_BLADE_CHAMPION_A', BG = 'U_CUSTODIAN_GUARD_A';
  await clickUnit(CH);
  check((await page.locator('#sel').getAttribute('data-unit')) === BG, 'clicking the character selects its bodyguard');
  const atd = await legal(BG, 'move', '', [120, 80, 160]);
  check(atd !== null, `attached: a legal drag (${JSON.stringify(atd)})`);
  if (atd) {
    const ch0 = await page.evaluate((c: string) => ({ ...(window as any).__board.session.state.units[c].models[0].position }), CH);
    await drag(CH, atd[0], atd[1], async () => {
      check((await page.locator('#board svg g.ghost .ghost-model').count()) === 6, 'ghost shows bodyguard + character (6 models)');
      await page.screenshot({ path: join(out, `board-53-attached-drag${SFX}.png`), fullPage: true });
    });
    check(await endUnitMove(page), "attached: End This Unit's Move");
    const ch1 = await page.evaluate((c: string) => (window as any).__board.session.state.units[c].models[0].position, CH);
    check(Math.abs(ch1.x - (ch0.x + atd[0])) < 0.1 && Math.abs(ch1.y - (ch0.y + atd[1])) < 0.1, 'the character moved with its bodyguard');
  }

  // parity #6: engagement aids (Godot PersistentEngagementOverlay.gd:47-170 persistent rings; FightController.gd:1038-1069
  // the fighter's pulsing ER rings; :3273-3363 + PileInMovementVisual.gd:56-180 pile-in cap circles / arrows / marching
  // path; :3159-3205 + :3333-3363 the B2B lock). Saves ork11e_o34_hunt and co_pretrigger at the FIGHT start.
  {
    const FU6 = 'U_BEAST_SNAGGA_BOYZ_A';
    await page.goto(`${url}?save=ork11e_o34_hunt&phase=10&seed=1`);
    await page.waitForSelector('body[data-ready="1"]', { timeout: 60000 });
    const engaged = await page.evaluate(() => [...document.querySelectorAll('#board svg g.persistent-er circle.er-persistent')].map((c) => c.getAttribute('data-unit') ?? ''));
    const under = await page.evaluate(() => { const g = document.querySelector('#board svg g.engagement-under'); const u = document.querySelector('#board svg g.unit'); return !!g && !!u && !!(g.compareDocumentPosition(u) & Node.DOCUMENT_POSITION_FOLLOWING); });
    check(engaged.length >= 4 && engaged.includes(FU6) && under, `parity #6: persistent amber ER rings on the ${engaged.length} engaged units, under the tokens (${engaged.join(', ')})`);
    await page.screenshot({ path: join(out, `board-parity-6-persistent-er${SFX}.png`), fullPage: true });
    // the pile-in: selecting the unit shows the 3" cap circles + an arrow per model to its closest enemy
    await clickUnit(FU6);
    const fm = page.locator(`#board svg g.fight-move[data-unit="${FU6}"][data-kind="pile_in"]`);
    const nModels = await page.evaluate((u: string) => (window as any).__board.session.state.units[u].models.filter((m: any) => m.alive !== false && m.position).length, FU6);
    const caps = await fm.locator('circle.move-cap').count();
    const arrows = await fm.locator('g.pile-in-arrow[data-valid="true"]').count();
    check((await fm.count()) === 1 && (await fm.getAttribute('data-cap')) === '3' && caps === nModels && arrows === nModels, `parity #6: selecting ${FU6} to pile in draws ${caps} 3" cap circles + ${arrows} green arrows (${nModels} models)`);
    // mid-drag: a legal pile-in direction (the engine's own verdict) — the marching path + "x.x\"" label follow the drag
    const pd6 = await page.evaluate((u: string) => {
      const { session, F } = (window as any).__board;
      for (const r of [40, 30, 20, 60]) for (let a = 0; a < 16; a++) {
        const dx = Math.round(r * Math.cos((a * Math.PI) / 8));
        const dy = Math.round(r * Math.sin((a * Math.PI) / 8));
        if (session.trial([F.fightMoveAction(session.state, 'PILE_IN', u, dx, dy, null)]).valid) return [dx, dy];
      }
      return null;
    }, FU6);
    check(pd6 !== null, `parity #6: a legal pile-in for ${FU6} (${JSON.stringify(pd6)})`);
    if (pd6) {
      await drag(FU6, pd6[0], pd6[1], async () => {
        await page.waitForSelector(`#board svg g.fight-move g.pile-in-path`, { timeout: 10000 });
        const paths = await fm.locator('g.pile-in-path').count();
        const label = (await fm.locator('g.pile-in-path g.path-label text').first().textContent()) ?? '';
        const want = (Math.hypot(pd6[0], pd6[1]) / 40).toFixed(1);
        check(paths === nModels && label === `${want}"`, `parity #6: mid-drag, ${paths} marching dashed paths with the "${label}" label (${want}")`);
        await page.screenshot({ path: join(out, `board-parity-6-pile-in-arrows${SFX}.png`), fullPage: true });
      });
      const piled = await page.evaluate(() => { const h = (window as any).__board.session.history; return h.length ? h[h.length - 1].action : null; });
      check(piled?.type === 'PILE_IN', `parity #6: the drop sends the PILE_IN (${piled?.type})`);
    }
    // the fight: the picked fighter's models get the pulsing orange ER rings
    for (let i = 0; i < 6 && (await has('#panel button[data-action-type="END_PILE_IN"]')); i++) await press('END_PILE_IN');
    await clickUnit(FU6);
    await press('SELECT_FIGHTER', FU6);
    for (let i = 0; i < 4 && !(await has('#AttackAssignmentDialog')); i++) {
      const d = page.locator('#panel button[data-ui="decline-window"], #panel button[data-action-type="DECLINE_EPIC_CHALLENGE"], #panel button[data-action-type="DECLINE_COUNTER_OFFENSIVE"]').first();
      if ((await d.count()) === 0) break;
      await d.click();
    }
    const fighter = await page.evaluate(() => String((window as any).__board.session.state.phase_state?.fight?.active_fighter_id ?? ''));
    const fr = page.locator(`#board svg g.fighter-er[data-unit="${fighter}"] circle.er-fighter`);
    const fModels = fighter ? await page.evaluate((u: string) => (window as any).__board.session.state.units[u].models.filter((m: any) => m.alive !== false && m.position).length, fighter) : -1;
    const pulsing = await fr.locator('animate[attributeName="opacity"]').count();
    check(fighter !== '' && (await fr.count()) === fModels && pulsing === fModels, `parity #6: the active fighter ${fighter} has ${await fr.count()} pulsing orange ER rings (${fModels} models)`);
    await page.screenshot({ path: join(out, `board-parity-6-fighter-er${SFX}.png`), fullPage: true });
    // B2B: co_pretrigger's Warboss is already in base contact — a red X + "B2B", no cap circle / arrow
    await page.goto(`${url}?save=co_pretrigger&phase=10&seed=1&auto=0`);
    await page.waitForSelector('body[data-ready="1"]', { timeout: 60000 });
    await page.evaluate(() => { const { ui, F } = (window as any).__board; for (let i = 0; i < 4; i++) { const w = F.pendingWindow(ui.session.state); if (!w) break; ui.run(F.declineWindowAction(w)); } }); // setup: the phase_start window
    await clickUnit('U_WARBOSS_B');
    const sfm = page.locator('#board svg g.fight-move[data-unit="U_WARBOSS_B"]');
    const b2b = await sfm.locator('g.b2b text').allTextContents();
    check((await sfm.getAttribute('data-locked')) === '1' && b2b.join() === 'B2B' && (await sfm.locator('circle.move-cap, g.pile-in-arrow').count()) === 0, `parity #6: the Warboss (in base contact) shows the red X + "B2B" lock and no cap circle / arrow (${b2b.join()})`);
    await page.screenshot({ path: join(out, `board-parity-6-b2b${SFX}.png`), fullPage: true });
  }

  // parity #12: the player toggles (Godot Main.gd:15451-15526 A aura rings + RangeCircle.gd; Main.gd:15531-15583 G 1"
  // grid; ThreatOverlay.gd:240-660 Tab-held threat view, a Shooting tap still cycling the shooter; LineOfSightManager +
  // LineOfSightVisual.gd:40-165 X-held LoS probe; TerrainCoverOverlay.gd:100-220 cover shields, a setting)
  {
    await page.goto(`${url}?save=custodes_lions_pretrigger&seed=1&auto=0`);
    await page.waitForSelector('body[data-ready="1"]', { timeout: 60000 });
    const centre = await page.evaluate(() => { const r = document.querySelector('#board svg')!.getBoundingClientRect(); document.querySelector('#board')!.scrollIntoView({ block: 'start' }); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; });
    await page.mouse.move(centre.x, centre.y);
    await page.keyboard.press('a');
    const auras = await page.locator('#board svg g.aura-rings g.aura-ring').evaluateAll((gs) => gs.map((g) => g.getAttribute('data-ability') + ':' + g.getAttribute('data-inches')));
    const auraUnder = await page.evaluate(() => { const g = document.querySelector('#board svg g.aura-rings'); const u = document.querySelector('#board svg g.unit'); return !!g && !!u && !!(g.compareDocumentPosition(u) & Node.DOCUMENT_POSITION_FOLLOWING); });
    check(auras.length === 3 && auras.includes('Captain-General:6') && auras.includes('Lord of Deceit (Aura):12') && auraUnder, `parity #12: A shows the pulsing aura rings under the tokens (${auras.join(', ')})`);
    await page.screenshot({ path: join(out, `board-parity-12-aura${SFX}.png`), fullPage: true });
    await page.keyboard.press('a');
    check((await page.locator('#board svg g.aura-rings').count()) === 0, 'parity #12: A again hides them');
    await page.keyboard.press('g');
    const grid = page.locator('#board svg g.tactical-grid');
    check((await grid.count()) === 1 && (await grid.locator('line').count()) === 106 && (await grid.locator('text.ruler').count()) === 18, 'parity #12: G shows the 1" grid (6" majors, edge rulers)');
    await page.screenshot({ path: join(out, `board-parity-12-grid${SFX}.png`), fullPage: true });
    await page.keyboard.press('g');
    check((await grid.count()) === 0, 'parity #12: G again hides it');
    // Tab held (not the Shooting phase): the threat view at once, off on the key-up
    await page.keyboard.down('Tab');
    const tv = page.locator('#board svg g.threat-overlay');
    const viewer = Number((await tv.getAttribute('data-viewer')) ?? 0);
    const kinds = await tv.locator('g.threat-ring').evaluateAll((gs) => gs.map((g) => g.getAttribute('data-kind')));
    check((await tv.count()) === 1 && viewer > 0 && kinds.includes('shoot') && kinds.includes('charge'), `parity #12: Tab held paints the enemies' shooting (yellow) + charge (red, dashed) reach for P${viewer} (${kinds.length} rings)`);
    await page.screenshot({ path: join(out, `board-parity-12-threat${SFX}.png`), fullPage: true });
    await page.keyboard.up('Tab');
    check((await tv.count()) === 0, 'parity #12: released, the threat view goes');
    // X held: every model that can see the cursor; the probe follows the cursor
    await page.keyboard.down('x');
    const probe = page.locator('#board svg g.los-probe');
    const vis = Number((await probe.getAttribute('data-visible')) ?? -1);
    const lines = await probe.locator('g.probe-line').count();
    const x0 = await probe.getAttribute('data-x');
    await page.screenshot({ path: join(out, `board-parity-12-los-probe${SFX}.png`), fullPage: true });
    await page.mouse.move(centre.x + 60, centre.y + 40, { steps: 4 });
    const x1 = await probe.getAttribute('data-x');
    check(vis > 0 && lines === vis && x1 !== x0, `parity #12: X held probes the cursor — ${vis} model(s) see it, and it follows the cursor (${x0} -> ${x1})`);
    await page.keyboard.up('x');
    check((await probe.count()) === 0, 'parity #12: released, the probe goes');
    // the phone has no Tab key: the board panel's touch row has Threat (Z4, AI1 audit row 13 — WEB DEVIATION: Godot's
    // phone toolbar has no button for it), a toggle that stays on
    if (PHONE) {
      const tb = page.locator('#touch-tools button[data-touch="threat"]');
      check((await tb.count()) === 1, 'threat view (phone): the touch row has Threat');
      await tb.tap();
      const tvKinds = await tv.locator('g.threat-ring').evaluateAll((gs) => gs.map((g) => g.getAttribute('data-kind')));
      const tvViewer = Number((await tv.getAttribute('data-viewer')) ?? 0);
      check((await tv.count()) === 1 && tvViewer === viewer && tvKinds.length === kinds.length && (await tb.getAttribute('aria-pressed')) === 'true',
        `threat view (phone): a Threat tap paints the same view as Tab held (P${tvViewer}, ${tvKinds.length} rings) and stays on`);
      await page.screenshot({ path: join(out, `board-threat-touch${SFX}.png`), fullPage: true });
      await tb.tap();
      check((await tv.count()) === 0, 'threat view (phone): Threat again hides it');
    }
    // cover shields (Settings > Visual > Terrain Cover Labels: a setting, no key)
    await page.evaluate(() => (window as any).__board.ui.setCoverLabels(true));
    const shields = await page.locator('#board svg g.cover-shields g.cover-shield').evaluateAll((gs) => gs.map((g) => g.getAttribute('data-cover')));
    check(shields.length > 0 && shields.every((c) => c === '+1' || c === '+2' || c === 'LB'), `parity #12: the cover shields on ${shields.length} terrain pieces (${[...new Set(shields)].join(' / ')})`);
    await page.screenshot({ path: join(out, `board-parity-12-cover${SFX}.png`), fullPage: true });
    await page.evaluate(() => (window as any).__board.ui.setCoverLabels(false));
    // the Shooting phase: a Tab TAP still cycles the shooter (on the key-up), a HOLD shows the threat view instead
    await live('live=shooting');
    const shooterOf = (): Promise<string> => page.evaluate(() => String((window as any).__board.session.state.phase_state?.shooting?.active_shooter_id ?? ''));
    const s0 = await shooterOf();
    await page.keyboard.press('Tab');
    const s1 = await shooterOf();
    check(s1 !== '' && s1 !== s0 && (await tv.count()) === 0, `parity #12: in the Shooting phase a Tab tap cycles the shooter (${s0 || 'none'} -> ${s1}), no threat view`);
    await page.keyboard.down('Tab');
    await page.waitForSelector('#board svg g.threat-overlay', { timeout: 3000 });
    await page.keyboard.up('Tab');
    check((await shooterOf()) === s1 && (await tv.count()) === 0, 'parity #12: a Tab hold (> 0.2 s) shows the threat view and does not cycle');
  }

  // Z4-5 / Z4-6 / Z4-7: the board's copied Godot defects, fixed behind the switch (godotDefect(ctx, 'Z4-n'); &fixed= sets
  // the game's meta.rules_profile). Each case runs faithful (Godot's look, unchanged) then fixed, with a screenshot of each.
  {
    const toBoard = (bx: number, by: number): Promise<{ x: number; y: number }> => page.evaluate(([x, y]: number[]) => {
      const svg = document.querySelector('#board svg') as SVGSVGElement;
      const ctm = ((svg.querySelector('g.w40k-rot') as SVGGraphicsElement | null) ?? svg).getScreenCTM()!; // board coordinates: under the view rotation (--rot)
      const q = new DOMPoint(x, y).matrixTransform(ctm);
      return { x: q.x, y: q.y };
    }, [bx, by]);
    // Z4-5: Trajann with Unstoppable Destroyer (a 4" fight move; TEST SETUP &enh) piles in 3.5" — Godot colours the path
    // "over" (red) past a hard-coded 3"; fixed, it is green up to the unit's own cap (as the arrow / the engine say)
    for (const fixed of [false, true]) {
      await page.goto(`${url}?save=cus11e_c7_fight&phase=10&seed=1&auto=0&enh=U_TRAJANN_A:Unstoppable Destroyer${fixed ? '&fixed=Z4-5' : ''}`);
      await page.waitForSelector('body[data-ready="1"]', { timeout: 60000 });
      await page.evaluate(() => { const { ui, F } = (window as any).__board; for (let i = 0; i < 4; i++) { const w = F.pendingWindow(ui.session.state); if (!w) break; ui.run(F.declineWindowAction(w)); } }); // setup: the phase_start window
      const prof = await page.evaluate(() => JSON.stringify((window as any).__board.session.state.meta.rules_profile ?? null));
      await clickUnit('U_TRAJANN_A');
      const fm = page.locator('#board svg g.fight-move[data-unit="U_TRAJANN_A"][data-kind="pile_in"]');
      check((await fm.getAttribute('data-cap')) === '4', `Z4-5 ${fixed ? 'fixed' : 'faithful'}: Trajann (Unstoppable Destroyer) piles in up to 4" (profile ${prof})`);
      // a legal 3.5" (140 px) pile-in — the engine's own verdict
      const d = await page.evaluate(() => {
        const { session, F } = (window as any).__board;
        for (let a = 0; a < 32; a++) {
          const dx = Math.round(140 * Math.cos((a * Math.PI) / 16));
          const dy = Math.round(140 * Math.sin((a * Math.PI) / 16));
          if (Math.abs(Math.hypot(dx, dy) - 140) < 0.5 && session.trial([F.fightMoveAction(session.state, 'PILE_IN', 'U_TRAJANN_A', dx, dy, null)]).valid) return [dx, dy];
        }
        return null;
      });
      check(d !== null, `Z4-5: a legal 3.5" pile-in for Trajann (${JSON.stringify(d)})`);
      if (d) {
        await drag('U_TRAJANN_A', d[0], d[1], async () => {
          await page.waitForSelector('#board svg g.fight-move g.pile-in-path', { timeout: 10000 });
          const path = fm.locator('g.pile-in-path').first();
          const ok = await path.getAttribute('data-ok');
          const inches = Number(await path.getAttribute('data-inches'));
          const stroke = await path.locator('line').first().getAttribute('stroke');
          check(inches > 3 && inches < 4 && ok === String(fixed) && stroke === (fixed ? 'rgb(77,255,128)' : 'rgb(255,102,51)'),
            `Z4-5 ${fixed ? 'fixed: the 3.5" path is green (within the 4" cap)' : 'faithful: the 3.5" path is red (past Godot\'s hard-coded 3")'} (${inches}", data-ok ${ok}, ${stroke})`);
          await page.screenshot({ path: join(out, `z4-fix-5-${fixed ? 'fixed' : 'faithful'}${SFX}.png`), fullPage: true });
        });
      }
    }
    // Z4-6: the G grid on a 44" x 60" battlefield — Godot draws 60" x 44"; fixed, the battlefield's own size
    for (const fixed of [false, true]) {
      await page.goto(`${url}?save=custodes_lions_pretrigger&seed=1&auto=0${fixed ? '&fixed=Z4-6' : ''}`);
      await page.waitForSelector('body[data-ready="1"]', { timeout: 60000 });
      const c = await page.evaluate(() => { const r = document.querySelector('#board svg')!.getBoundingClientRect(); document.querySelector('#board')!.scrollIntoView({ block: 'start' }); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; });
      await page.mouse.move(c.x, c.y);
      await page.keyboard.press('g');
      const grid = page.locator('#board svg g.tactical-grid');
      const size = await page.evaluate(() => { const b = (window as any).__board.session.state.board?.size ?? {}; return `${b.width}x${b.height}`; });
      const wh = `${await grid.getAttribute('data-w')}x${await grid.getAttribute('data-h')}`;
      const lastV = await grid.locator(`line[x1="${fixed ? 1760 : 2400}"][y1="0"]`).getAttribute('y2');
      check(size === '44x60' && (await grid.locator('line').count()) === 106 && wh === (fixed ? '44x60' : '60x44') && lastV === (fixed ? '2400' : '1760'),
        `Z4-6 ${fixed ? 'fixed: the grid is the 44" x 60" battlefield (last vertical line at 44", full height)' : 'faithful: Godot\'s 60" x 44" grid on the 44" x 60" battlefield'} (${wh}, board ${size})`);
      await page.screenshot({ path: join(out, `z4-fix-6-${fixed ? 'fixed' : 'faithful'}${SFX}.png`), fullPage: true });
      await page.keyboard.press('g');
    }
    // Z4-7: X held beside a destroyed model that kept its position — Godot's probe counts it as a viewer; fixed, only alive models
    for (const fixed of [false, true]) {
      await page.goto(`${url}?save=ork11e_ab_command&seed=1&auto=0${fixed ? '&fixed=Z4-7' : ''}`);
      await page.waitForSelector('body[data-ready="1"]', { timeout: 60000 });
      const dead = await page.evaluate(() => {
        document.querySelector('#board')!.scrollIntoView({ block: 'start' });
        for (const u of Object.values((window as any).__board.session.state.units) as any[]) for (const m of u.models ?? []) if (m.alive === false && m.position) return { x: Number(m.position.x), y: Number(m.position.y) };
        return null;
      });
      check(dead !== null, 'Z4-7: the save has a destroyed model that kept its position');
      if (!dead) continue;
      const at = await toBoard(dead.x + 30, dead.y);
      await page.mouse.move(at.x, at.y, { steps: 2 });
      await page.keyboard.down('x');
      await page.waitForSelector('#board svg g.los-probe', { timeout: 5000 });
      const probe = page.locator('#board svg g.los-probe');
      const nDead = await probe.locator('g.probe-model[data-dead="true"]').count();
      const nAlive = await probe.locator('g.probe-model[data-dead="false"]').count();
      const vis = Number(await probe.getAttribute('data-visible'));
      check(fixed ? nDead === 0 && nAlive > 0 && vis === nAlive : nDead > 0 && vis === nDead + nAlive,
        `Z4-7 ${fixed ? 'fixed: only alive models see the cursor' : 'faithful: destroyed models are counted as viewers'} (${vis} visible: ${nAlive} alive, ${nDead} destroyed)`);
      await page.screenshot({ path: join(out, `z4-fix-7-${fixed ? 'fixed' : 'faithful'}${SFX}.png`), fullPage: true });
      await page.keyboard.up('x');
    }
  }

  // Y4-12: the shooting range labels' in/out-of-range colour (ShootingController._highlight_enemies_by_range). Godot's is
  // range-only (no LoS, no range bonuses, Lone Operative, attached grouping); fixed, a label reads "in range" only for an
  // enemy get_eligible_targets lists. ork11e_o34_active: the Boyz have every Custodes unit within some weapon's range but
  // can see / target only Custodian Guard A. Faithful then fixed, a screenshot of each.
  for (const fixed of [false, true]) {
    await page.goto(`${url}?save=ork11e_o34_active&phase=8&seed=1&auto=0${fixed ? '&fixed=Y4-12' : ''}`);
    await page.waitForSelector('body[data-ready="1"]', { timeout: 60000 });
    await page.evaluate(() => { const { ui, F } = (window as any).__board; for (let i = 0; i < 6; i++) { const w = F.pendingWindow(ui.session.state); if (!w) break; ui.run(F.declineWindowAction(w)); } }); // setup: the phase_start windows
    const shooter = 'U_BOYZ_B';
    await page.evaluate((u: string) => { const { ui } = (window as any).__board; ui.run({ type: 'SELECT_SHOOTER', actor_unit_id: u, player: ui.session.state.meta.active_player }); }, shooter);
    await page.evaluate(() => { const { ui, F } = (window as any).__board; for (let i = 0; i < 6; i++) { const w = F.pendingWindow(ui.session.state); if (!w) break; ui.run(F.declineWindowAction(w)); } }); // the unit_selected_to_shoot window
    await page.waitForSelector('#board svg g.shooting-aids-under g.range-label', { timeout: 10000 });
    const lab = await page.evaluate(() => {
      const st = (window as any).__board.session.state;
      const rows = [...document.querySelectorAll('#board svg g.shooting-aids-under g.range-label')].map((g) => [g.getAttribute('data-unit') ?? '', g.getAttribute('data-in-range') === 'true'] as [string, boolean]);
      return { rows, shooter: String(st.phase_state?.shooting?.active_shooter_id ?? ''), prof: JSON.stringify(st.meta.rules_profile ?? null) };
    });
    const inRange = lab.rows.filter((r) => r[1]).map((r) => r[0]);
    check(lab.shooter === shooter && lab.rows.length === 9, `Y4-12 ${fixed ? 'fixed' : 'faithful'}: ${shooter} selected, a distance label over each of the 9 Custodes units (${lab.rows.length}; profile ${lab.prof})`);
    check(fixed ? inRange.length === 1 && inRange[0] === 'U_CUSTODIAN_GUARD_A' : inRange.length === 9,
      `Y4-12 ${fixed ? 'fixed: only the targetable unit (Custodian Guard A) reads in range' : 'faithful: every unit within some weapon range reads in range (range-only)'} (${inRange.join(', ')})`);
    await page.screenshot({ path: join(out, `y4-fix-12-${fixed ? 'fixed' : 'faithful'}${SFX}.png`), fullPage: true });
  }

  // ---- SHOOTING (cf_g01's first shooting with shots: #208): select -> targets -> assign -> resolve -> saves -> casualties
  await live('live=shooting');
  check(((await page.locator('#where').textContent()) ?? '').includes('SHOOTING'), 'live SHOOTING');
  const SHOOTER = await page.evaluate(() => {
    const { ui, session, F } = (window as any).__board;
    const a = ui.available().actions.find((x: any) => x.type === 'SELECT_SHOOTER' && F.shootingTargets(session.ctx, session.state, String(x.actor_unit_id)).length > 0);
    return a ? String(a.actor_unit_id) : '';
  });
  check(SHOOTER !== '', `a shooter with eligible targets (${SHOOTER})`);
  await clickUnit(SHOOTER);
  if (await has(`#panel button[data-action-type="SELECT_SHOOTER"][data-unit="${SHOOTER}"]`)) await press('SELECT_SHOOTER', SHOOTER);
  const tcount = Number(await page.locator('#shoot-targets').getAttribute('data-count'));
  check(tcount > 0, `eligible targets listed (${tcount})`);
  const tgts = ((await page.locator('#board').getAttribute('data-targets')) ?? '').split(',').filter(Boolean);
  check((await page.locator('#board svg g.unit.target').count()) === tgts.length && tgts.length > 0, `targets highlighted on the board (${tgts.join(', ')})`);
  await page.screenshot({ path: join(out, `board-53-shoot-targets${SFX}.png`), fullPage: true });
  // parity #5: shooting aids (Godot ShootingController.gd:2221-2378 + RangeCircle.gd:22-91 range circles / distance
  // labels; :1990-2070 target chips; LOSLineVisual.gd:52-176 + :5787-5807 the hover LoS line; ShootingLineVisual.gd:91-180)
  {
    const rings = await page.locator('#board svg g.shooting-aids-under g.range-ring').count();
    const labels = await page.locator('#board svg g.shooting-aids-under g.range-label').count();
    const want = await page.evaluate((u: string) => {
      const { session } = (window as any).__board;
      const st = session.state;
      const enemies = Object.keys(st.units).filter((k) => Number(st.units[k].owner) !== Number(st.meta.active_player) && (st.units[k].models ?? []).some((m: any) => m.alive !== false));
      return { enemies: enemies.length, shooter: String(st.phase_state?.shooting?.active_shooter_id ?? ''), u };
    }, SHOOTER);
    check(rings > 0 && labels === want.enemies && want.shooter === SHOOTER, `parity #5: weapon range circles (${rings}) from ${SHOOTER} and a distance label over each enemy unit (${labels}/${want.enemies})`);
    const under = await page.evaluate(() => { const g = document.querySelector('#board svg g.shooting-aids-under'); const first = document.querySelector('#board svg g.unit'); return !!g && !!first && (g.compareDocumentPosition(first) & 4) !== 0; });
    check(under, 'parity #5: the circles and labels are drawn under the tokens (Godot z 0 / 5 < tokens 10)');
    await page.screenshot({ path: join(out, `board-parity-5-range${SFX}.png`), fullPage: true });
    const hp = await screenOf(tgts[0]);
    await page.mouse.move(hp.x, hp.y);
    await page.waitForSelector(`#board svg g.los-line[data-target="${tgts[0]}"]`, { timeout: 3000 }).catch(() => undefined);
    const los = await page.locator(`#board svg g.los-line[data-target="${tgts[0]}"]`).getAttribute('data-los').catch(() => null);
    check(los !== null && ['clear', 'obscured', 'blocked'].includes(los), `parity #5: the cursor on ${tgts[0]} draws the hover LoS line (${los}) with its range label`);
    await page.screenshot({ path: join(out, `board-parity-5-los${SFX}.png`), fullPage: true });
  }
  const TGT = tgts[0];
  const aliveBefore = await alive(TGT);
  await clickUnit(TGT);
  check(await has('#assignments li'), 'weapons assigned (ASSIGN_TARGET from the engine quick-assign plan)');
  {
    const chip = await page.locator(`#board svg g.target-chip[data-unit="${TGT}"]`).getAttribute('data-letter').catch(() => null);
    check(chip === 'A', `parity #5: target chip "A" over ${TGT} (${chip})`);
    await page.screenshot({ path: join(out, `board-parity-5-chips${SFX}.png`), fullPage: true });
  }
  await press('CONFIRM_TARGETS');
  {
    const shot = await page.locator(`#board svg g.shooting-line g.shot[data-target="${TGT}"]`).count();
    check(shot === 1, `parity #5: the shooting line + tracer from ${SHOOTER} to ${TGT} after CONFIRM_TARGETS (${shot})`);
    await new Promise((r) => setTimeout(r, 450));
    await page.screenshot({ path: join(out, `board-parity-5-shooting-line${SFX}.png`), fullPage: true });
  }
  // the weapon order (several weapon types): Godot's WeaponOrderDialog "Fast Roll All" (RESOLVE_WEAPON_SEQUENCE);
  // RESOLVE_SHOOTING is no longer offered as a button there (Godot's ShootingController never sends it, Y4-16)
  check((await page.locator('#weapon-order li').count()) > 0, 'WeaponOrderDialog: the firing order listed');
  await page.locator('#weapon-order-fast').click();
  check(await has('#dice tr[data-context="to_hit"]'), 'hit rolls in the dice panel');
  for (let i = 0; i < 6 && (await has('#panel button[data-action-type="ALLOCATE_SAVES"]')); i++) {
    await press('ALLOCATE_SAVES');
    if (await has('#panel button[data-action-type="CONTINUE_SEQUENCE"]')) await press('CONTINUE_SEQUENCE');
  }
  if (await has('#panel button[data-action-type="COMPLETE_SHOOTING_FOR_UNIT"]')) await press('COMPLETE_SHOOTING_FOR_UNIT');
  check((await flag(SHOOTER, 'has_shot')) === true, 'shooter done (flags.has_shot)');
  check(await has('#dice tr[data-context*="wound"]'), 'wound rolls in the dice panel');
  check((await alive(TGT)) <= aliveBefore, `results applied to ${TGT}`);
  await page.screenshot({ path: join(out, `board-53-shoot-208${SFX}.png`), fullPage: true });

  // Y1 (g70 networked seat): the sequence pause ("Next weapon") with no dispatch result on this side (a networked seat /
  // a reload / the other hot-seat player) is still offered: the engine's own CONTINUE_SEQUENCE offer (ShootingPhase
  // get_available_actions' sequential "safety net") reads the state. Setup, not under test: the pause written into the
  // state as the engine leaves it after the first of two weapons, and the result dropped.
  {
    await live('live=shooting');
    const sq = await page.evaluate(() => {
      const { ui, session } = (window as any).__board;
      const L = session.state.phase_state.shooting;
      const a = ui.available().actions.find((x: any) => x.type === 'SELECT_SHOOTER');
      const u = String(a?.actor_unit_id ?? L.active_shooter_id);
      L.active_shooter_id = u;
      L.resolution_state = { mode: 'sequential', current_index: 1, weapon_order: [{ weapon_id: 'w1' }, { weapon_id: 'w2' }], completed_weapons: [{}] };
      ui.lastResult = null;
      ui.render();
      return { engineOffers: ui.available().actions.some((x: any) => x.type === 'CONTINUE_SEQUENCE'), valid: session.validate({ type: 'CONTINUE_SEQUENCE', player: session.state.units[u].owner }).valid };
    });
    const nb = page.locator('#phase-actions button[data-action-type="CONTINUE_SEQUENCE"]');
    check(sq.engineOffers && sq.valid && (await nb.count()) === 1, `sequence pause without its dispatch result: "${(await nb.textContent().catch(() => '')) ?? ''}" offered (the engine's state-based offer)`);
    await page.screenshot({ path: join(out, `board-continue-sequence-state${SFX}.png`), fullPage: true });
  }

  // casualties removed: #279, Allarus Custodians -> Gretchin (Godot: 7 slain; same dice here). The
  // recording's seats were AI: their ShootingController made no auto-selection, so none here (&auto=0).
  await live('live=shooting-kill&auto=0');
  await clickUnit('U_ALLARUS_CUSTODIANS_A');
  if (await has('#panel button[data-action-type="SELECT_SHOOTER"][data-unit="U_ALLARUS_CUSTODIANS_A"]')) await press('SELECT_SHOOTER', 'U_ALLARUS_CUSTODIANS_A');
  const g0 = await alive('U_GRETCHIN_A');
  await clickUnit('U_GRETCHIN_A');
  await press('CONFIRM_TARGETS');
  // the recording's seats were AI: Godot's AIPlayer answered the weapon order with RESOLVE_SHOOTING (a player has no
  // button for it: Y4-16), so it is sent as the AI did, for the recorded dice
  check((await page.locator('#weapon-order li').count()) > 0, 'WeaponOrderDialog shown at the weapon order');
  await page.evaluate((u: string) => (window as any).__board.ui.run({ type: 'RESOLVE_SHOOTING', actor_unit_id: u }), 'U_ALLARUS_CUSTODIANS_A');
  await press('ALLOCATE_SAVES');
  check(await has('#panel button[data-action-type="COMPLETE_SHOOTING_FOR_UNIT"]'), 'sequence dialog: Complete shooting');
  await press('COMPLETE_SHOOTING_FOR_UNIT');
  const g1 = await alive('U_GRETCHIN_A');
  check(g0 === 11 && g1 === 4, `casualties applied: Gretchin ${g0} -> ${g1} (7 slain, as Godot recorded)`);

  check((await page.locator('#board svg g.unit[data-unit="U_GRETCHIN_A"] g.model').count()) === g1, 'dead models removed from the board');
  // ---- Godot ShootingController auto-actions (flows.shootingAutoAction; Y2's 3 unsupported scenarios)
  {
    await live('live=shooting-entry');
    const first = await page.evaluate(() => { const s = (window as any).__board.session; const h = s.history; const a = h.length ? h[h.length - 1].action : null; return { a, active: String(s.state.phase_state?.shooting?.active_shooter_id ?? '') }; });
    check(first.a?.type === 'SELECT_SHOOTER' && first.a?.payload?.auto_selected === true && first.active === String(first.a?.actor_unit_id), `phase entry: the first shooter is auto-selected (${first.a?.actor_unit_id}, payload.auto_selected)`);
    check((await page.locator('#sel').getAttribute('data-unit')) === first.active && Number(await page.locator('#shoot-targets').getAttribute('data-count')) > 0, 'the auto-selected shooter is selected on the board with its targets');
    await page.screenshot({ path: join(out, `board-p5-shoot-autoselect${SFX}.png`), fullPage: true });
    // a shooter whose confirmed targets use ONE weapon type: the rolls start without an order to pick
    const one = await page.evaluate(() => {
      const { session, F } = (window as any).__board;
      const units = Object.keys(session.state.units).filter((u) => session.validate({ type: 'SELECT_SHOOTER', actor_unit_id: u }).valid);
      for (const u of units) {
        const t1 = session.trialState([{ type: 'SELECT_SHOOTER', actor_unit_id: u }]);
        const tgt = F.shootingTargets(t1.ctx, t1.state, u)[0];
        if (!tgt) continue;
        const assign = F.shootingAssignActions(t1.ctx, t1.state, u, tgt);
        if (!assign.length) continue;
        const t2 = session.trialState([{ type: 'SELECT_SHOOTER', actor_unit_id: u }, ...assign, { type: 'CONFIRM_TARGETS', actor_unit_id: u }]);
        const rs = t2.state.phase_state?.shooting?.resolution_state ?? {};
        if (t2.verdict.valid && rs.phase === 'awaiting_weapon_order' && new Set(rs.assignments.map((a: any) => a.weapon_id)).size === 1) return { u, tgt };
      }
      return null;
    });
    check(one !== null, `a one-weapon shooter (${JSON.stringify(one)})`);
    if (one) {
      await clickUnit(one.u);
      if (await has(`#panel button[data-action-type="SELECT_SHOOTER"][data-unit="${one.u}"]`)) await press('SELECT_SHOOTER', one.u);
      await clickUnit(one.tgt);
      check(await has('#assignments li'), 'one-weapon shooter: weapons assigned');
      await press('CONFIRM_TARGETS');
      const tail = await page.evaluate(() => (window as any).__board.session.history.slice(-2).map((h: any) => ({ type: h.action.type, payload: h.action.payload ?? null })));
      check(tail[0]?.type === 'CONFIRM_TARGETS' && tail[1]?.type === 'RESOLVE_WEAPON_SEQUENCE' && tail[1]?.payload?.fast_roll === false, `CONFIRM_TARGETS then the controller's own RESOLVE_WEAPON_SEQUENCE (${JSON.stringify(tail.map((t: any) => t.type))})`);
      check(!(await has('#panel button[data-action-type="RESOLVE_WEAPON_SEQUENCE"]')), 'no weapon order to pick');
      await page.screenshot({ path: join(out, `board-p5-shoot-single-weapon${SFX}.png`), fullPage: true });
    }
  }
  await page.screenshot({ path: join(out, `board-53-shoot-resolved${SFX}.png`), fullPage: true });

  // ---- CHARGE (#286): declare (click targets) -> roll -> re-roll -> illegal / legal charge drag
  await live('live=charge');
  const CU = 'U_CUSTODIAN_GUARD_C';
  await clickUnit(CU);
  check(Number(await page.locator('#charge-targets').getAttribute('data-count')) >= 2, 'charge targets from the engine');
  // parity #7: charge aids (Godot ChargeController.gd:5246-5410 the 12" envelope; :5520-5594 + ChargeTrajectoryPreview.gd
  // trajectories / min roll; ChargeArrowVisual.gd:52-200 the charge arrows + roll; ChargeDirectionVisual.gd:45-150)
  {
    const env = page.locator(`#board svg g.charge-envelope[data-unit="${CU}"]`);
    const under = await page.evaluate(() => { const g = document.querySelector('#board svg g.charge-envelope'); const u = document.querySelector('#board svg g.unit'); return !!g && !!u && !!(g.compareDocumentPosition(u) & Node.DOCUMENT_POSITION_FOLLOWING); });
    const loops = Number((await env.getAttribute('data-loops')) ?? 0);
    const label = (await env.locator('text.envelope-label').textContent()) ?? '';
    check(loops >= 1 && label === '12" charge' && under, `parity #7: selecting ${CU} draws the dashed 12" charge envelope (${loops} loop) under the tokens, "${label}"`);
    await page.screenshot({ path: join(out, `board-parity-7-envelope${SFX}.png`), fullPage: true });
  }
  await clickUnit('U_WAZDAKKA_GUTSMEK_A');
  // a second target adds with Ctrl (ChargeController: a plain click picks one alone, row 35; a phone tap adds)
  if (!PHONE) await page.keyboard.down('Control');
  await clickUnit('U_STORMBOYZ_C');
  if (!PHONE) await page.keyboard.up('Control');
  check((await page.locator('#board svg g.unit.chosen').count()) === 2, 'two targets chosen on the board');
  {
    const tr = page.locator(`#board svg g.charge-trajectories[data-unit="${CU}"]`);
    const nModels = await page.evaluate((u: string) => (window as any).__board.session.state.units[u].models.filter((m: any) => m.alive !== false && m.position).length, CU);
    const lines = await tr.locator('g.trajectory').count();
    const minRoll = (await tr.locator('g.min-roll text').textContent()) ?? '';
    const arrows = await page.locator(`#board svg g.charge-arrows[data-unit="${CU}"] g.charge-arrow[data-state="declared"]`).count();
    check(lines === nModels && /^Min roll: (\d+ {2}\(\d+\.\d"\)|2 \(auto\))$/.test(minRoll) && arrows === 2, `parity #7: picking 2 targets draws ${lines} marching trajectories (${nModels} models), "${minRoll}" and 2 orange charge arrows (${arrows})`);
    await page.screenshot({ path: join(out, `board-parity-7-trajectory${SFX}.png`), fullPage: true });
  }
  await page.locator('#declare-charge').click();
  check((await page.locator('#board svg g.charge-trajectories').count()) === 0 && (await page.locator(`#board svg g.charge-arrows[data-unit="${CU}"] g.charge-arrow[data-state="declared"]`).count()) === 2, 'parity #7: declared — the trajectories go, the 2 declared arrows stay');
  await press('CHARGE_ROLL', CU);
  check(await has('#dice tr[data-context="charge_roll"]'), 'charge roll shown');
  if (await has('#panel button[data-action-type="USE_COMMAND_REROLL"]')) await press('USE_COMMAND_REROLL');
  {
    const r = await page.evaluate((u: string) => { const log = (window as any).__board.session.state.phase_state?.charge?.dice_log ?? []; const d = [...log].reverse().find((x: any) => x.context === 'charge_roll' && x.unit_id === u); return d ? { total: d.total, failed: d.charge_failed === true } : null; }, CU);
    const want = r?.failed ? 'FAILED' : 'SUCCESS';
    const labels = await page.locator(`#board svg g.charge-arrows[data-unit="${CU}"] g.roll-label text`).allTextContents();
    const states = await page.locator(`#board svg g.charge-arrows[data-unit="${CU}"] g.charge-arrow`).evaluateAll((gs) => gs.map((g) => g.getAttribute('data-state')));
    check(r !== null && labels.length === 2 && labels.some((t) => t === `Charge: ${r.total}" - ${want}`) && states.includes(r.failed ? 'failed' : 'success'), `parity #7: the roll recolours the arrows (${states.join(', ')}) with "${labels.join(' | ')}"`);
    check((await page.locator('#board svg g.charge-envelope').count()) === 0, 'parity #7: the 12" envelope is gone once the roll is made');
    // row 36: the roll's verdict in the step line (11.04 failure reasons, or the success line)
    const stepR = (await page.locator('#charge-step').textContent()) ?? '';
    check(r !== null && (r.failed ? /^Failed! Rolled \d+"(:| but) the nearest target/.test(stepR) : stepR.startsWith(`Rolled ${r.total}": drag models into engagement range`)), `row 36: after the roll (${r?.failed ? 'failed' : 'success'}) -> "${stepR}"`);
    await page.screenshot({ path: join(out, `board-parity-7-charge-roll${SFX}.png`), fullPage: true });
  }
  // the player Game log (GameEventLog.add_player_entry: the charge phase's game_event_log lines)
  const glog = ((await page.locator('#game-log').textContent()) ?? '');
  check(/declares charge against/.test(glog) && /charge roll: \[\d, \d\] = \d+" vs/.test(glog), `Game log panel: "${glog.replace(/\s+/g, ' ').slice(0, 140)}"`);
  await drag(CU, 0, -40, async () => {
    check((await page.locator('#board svg g.ghost').getAttribute('data-valid')) === 'false', 'charge drag away: red ghost');
    await page.waitForSelector('#board svg g.charge-direction', { timeout: 10000 });
    const away = page.locator('#board svg g.charge-direction');
    const txt = (await away.locator('g.direction-label text').textContent()) ?? '';
    check((await away.getAttribute('data-closer')) === 'false' && /^Farther \(\+\d+\.\d"\)$/.test(txt), `parity #7: dragging away from the targets — the red direction arrow, "${txt}"`);
  });
  const creason = (await page.locator('#board svg g.ghost text.ghost-reason').getAttribute('data-reason')) ?? '';
  // the staged charge (ChargeController): a drop is judged per model at once (preview chargeModelDrop: closer, overlap,
  // distance), the whole formation (engagement of every target) at Confirm Charge Moves
  check(/engagement|1"|closer to at least one charge target/.test(creason), `charge drop refused with the engine's reason: "${creason.slice(0, 90)}"`);
  await page.screenshot({ path: join(out, `board-53-charge-illegal${SFX}.png`), fullPage: true });
  const cd = await legal(CU, 'charge', 'U_WAZDAKKA_GUTSMEK_A', [240, 220, 260, 200, 280]);
  check(cd !== null, `charge: a legal drag (${JSON.stringify(cd)})`);
  if (cd) {
    await drag(CU, cd[0], cd[1], async () => {
      await page.waitForSelector('#board svg g.charge-direction[data-closer="true"]', { timeout: 10000 });
      const txt = (await page.locator('#board svg g.charge-direction g.direction-label text').textContent()) ?? '';
      check(/^Closer \(\d+\.\d"\)$/.test(txt), `parity #7: dragging toward ${'U_WAZDAKKA_GUTSMEK_A'} — the green direction arrow, "${txt}"`);
      await page.screenshot({ path: join(out, `board-parity-7-direction${SFX}.png`), fullPage: true });
    });
    check((await page.locator('#board svg g.charge-direction').count()) === 0, 'parity #7: the direction arrow goes with the drop');
    check((await flag(CU, 'charged_this_turn')) !== true && (await page.locator('#confirm-charge:not([disabled])').count()) === 1, 'the legal drop stages the charge (ChargeController): not charged yet, Confirm Charge Moves on');
    await page.locator('#confirm-charge').click();
    check((await flag(CU, 'charged_this_turn')) === true, 'Confirm Charge Moves dispatched the charge move (charged_this_turn)');
    await page.screenshot({ path: join(out, `board-53-charge-moved${SFX}.png`), fullPage: true });
  }

  // ---- FIGHT (#302, first fight): pile in (drag) -> select fighter -> target -> weapon -> dice -> saves
  await live('live=fight');
  check(((await page.locator('#where').textContent()) ?? '').includes('FIGHT'), 'live FIGHT');
  const pileUnit = await page.evaluate(() => { const { ui } = (window as any).__board; const a = ui.available().actions.find((x: any) => x.type === 'PILE_IN'); return a ? String(a.unit_id) : ''; });
  check(pileUnit !== '', `pile-in offered (${pileUnit})`);
  const pd = pileUnit ? await legal(pileUnit, 'pile', '', [20, 30, 40, 60]) : null;
  if (pileUnit && pd) {
    await drag(pileUnit, pd[0], pd[1]);
    check((await page.locator('#move-result').getAttribute('data-dispatched')) === 'true', `pile-in drag dispatched (${JSON.stringify(pd)})`);
  } else if (pileUnit) {
    await clickUnit(pileUnit);
    await press('PILE_IN', pileUnit);
  }
  for (let i = 0; i < 6; i++) {
    const nxt = await page.evaluate(() => { const { ui } = (window as any).__board; const a = ui.available().actions.find((x: any) => x.type === 'PILE_IN' || x.type === 'END_PILE_IN'); return a ? [a.type, String(a.unit_id ?? '')] : null; });
    if (!nxt) break;
    if (nxt[0] === 'PILE_IN') { await clickUnit(nxt[1]); await press('PILE_IN', nxt[1]); } else await press('END_PILE_IN');
  }
  const fighter = await page.evaluate(() => { const { ui } = (window as any).__board; const a = ui.available().actions.find((x: any) => x.type === 'SELECT_FIGHTER'); return a ? String(a.unit_id) : ''; });
  check(fighter !== '', `fighter selectable (${fighter})`);
  if (fighter) {
    await clickUnit(fighter);
    await press('SELECT_FIGHTER', fighter);
    const ft = ((await page.locator('#board').getAttribute('data-targets')) ?? '').split(',').filter(Boolean);
    check(ft.length > 0, `attack targets highlighted (${ft.join(', ')})`);
    // the melee AttackAssignmentDialog (Y4): All to Target, then Fight! (one BATCH_FIGHT_ACTIONS)
    check(await has('#AttackAssignmentDialog #AllToTargetButton'), 'attack assignment dialog open');
    await page.locator('#AttackAssignmentDialog #AllToTargetButton').click();
    await page.locator('#AttackAssignmentDialog #ConfirmButton').click();
    for (let i = 0; i < 6; i++) {
      const t = await page.evaluate(() => { const b = document.querySelector('#panel button[data-action-type="ROLL_DICE"], #panel button[data-action-type="CONTINUE_TO_WOUNDS"], #panel button[data-action-type="CONTINUE_TO_SAVES"], #panel button[data-action-type="ALLOCATE_SAVES"]'); return b ? b.getAttribute('data-action-type') : null; });
      if (!t) break;
      await press(t);
      if (t === 'CONTINUE_TO_SAVES') await page.screenshot({ path: join(out, `board-53-fight-dice${SFX}.png`), fullPage: true });
    }
    check(await has('#dice tr[data-context^="hit_roll"], #dice tr[data-context*="hit"]'), 'melee hit dice shown');
    check(await has('#dice tr[data-context*="wound"]'), 'melee wound dice shown');
    await page.screenshot({ path: join(out, `board-53-fight-resolved${SFX}.png`), fullPage: true });
  }

  // ... keep fighting through the panel (Epic Challenge prompts, every fighter, END_FIGHT) until a CONSOLIDATE is offered
  let consolidator = '';
  for (let i = 0; i < 60 && !consolidator; i++) {
    const step = await page.evaluate(() => {
      const { ui } = (window as any).__board;
      const acts = ui.available().actions;
      const c = acts.find((x: any) => x.type === 'CONSOLIDATE');
      if (c) return { kind: 'consolidate', unit: String(c.unit_id) };
      const btn = (t: string) => document.querySelector(`#panel button[data-action-type="${t}"]`);
      // the defender's Counter-Offensive prompt (2 CP: fight next) is declined, as the Epic Challenge one
      for (const t of ['DECLINE_EPIC_CHALLENGE', 'DECLINE_COUNTER_OFFENSIVE', 'ROLL_DICE', 'CONTINUE_TO_WOUNDS', 'CONTINUE_TO_SAVES', 'ALLOCATE_SAVES', 'CONFIRM_AND_RESOLVE_ATTACKS']) if (btn(t)) return { kind: 'press', type: t };
      if (document.querySelector('#AttackAssignmentDialog #ConfirmButton:not([disabled])')) return { kind: 'dialog' };
      if (document.querySelector('#weapons button[data-ui="attack"]')) return { kind: 'weapon' };
      const fa = ui.activeFight(); if (fa && fa.targets.length && !fa.target) return { kind: 'target', unit: fa.targets[0] };
      const sel = acts.find((x: any) => x.type === 'SELECT_FIGHTER');
      if (sel) return { kind: 'select', unit: String(sel.unit_id) };
      const p = acts.find((x: any) => x.type === 'PILE_IN');
      if (p) return { kind: 'pile', unit: String(p.unit_id) };
      if (btn('END_PILE_IN')) return { kind: 'press', type: 'END_PILE_IN' };
      if (btn('END_FIGHT')) return { kind: 'press', type: 'END_FIGHT' };
      return { kind: 'stuck', acts: acts.map((x: any) => x.type).join(',') };
    });
    if (step.kind === 'consolidate') consolidator = String(step.unit);
    else if (step.kind === 'press') await press(String(step.type));
    else if (step.kind === 'dialog') {
      await page.locator('#AttackAssignmentDialog #AllToTargetButton').click();
      await page.locator('#AttackAssignmentDialog #ConfirmButton').click();
    }
    else if (step.kind === 'weapon') await page.locator('#weapons button[data-ui="attack"]').first().click();
    else if (step.kind === 'target') await clickUnit(String(step.unit));
    else if (step.kind === 'select' || step.kind === 'pile') { await clickUnit(String(step.unit)); await press(step.kind === 'select' ? 'SELECT_FIGHTER' : 'PILE_IN', String(step.unit)); }
    else { check(false, `fight driver stuck (${step.acts})`); break; }
  }
  check(consolidator !== '', `fight steps done: CONSOLIDATE offered (${consolidator})`);
  if (consolidator) {
    // whole unit first; models in base contact cannot consolidate (12.08), so else Shift-drag one free model
    const one = await page.evaluate((u: string) => {
      const { session, F } = (window as any).__board;
      const st = session.state;
      const ms = st.units[u].models.filter((m: any) => m.alive !== false);
      const enemies = Object.entries(st.units).filter(([, x]: any) => x.owner !== st.units[u].owner).flatMap(([, x]: any) => (x.models ?? []).filter((m: any) => m.alive !== false && m.position));
      for (const only of [null, ...ms.map((m: any) => new Set([`${u}/${m.id}`]))]) {
        const pivot = only ? ms.find((m: any) => only.has(`${u}/${m.id}`)) : ms[0];
        let best: any = null, bd = Infinity;
        for (const e of enemies) { const d = Math.hypot(e.position.x - pivot.position.x, e.position.y - pivot.position.y); if (d < bd) { bd = d; best = e; } }
        const base = Math.atan2(best.position.y - pivot.position.y, best.position.x - pivot.position.x);
        for (const r of [40, 20, 60, 80, 30, 10, 100]) for (let a = 0; a < 24; a++) {
          const ang = base + (a % 2 ? 1 : -1) * Math.ceil(a / 2) * (Math.PI / 12);
          const dx = Math.round(r * Math.cos(ang)), dy = Math.round(r * Math.sin(ang));
          if (session.trial([F.fightMoveAction(st, 'CONSOLIDATE', u, dx, dy, only)]).valid) return { model: only ? String(pivot.id) : '', dx, dy, x: pivot.position.x, y: pivot.position.y };
        }
      }
      return null;
    }, consolidator);
    if (one) {
      const toScreen = (x: number, y: number) => page.evaluate(([bx, by]: [number, number]) => { document.querySelector('#board')!.scrollIntoView({ block: 'start' }); const svg = document.querySelector('#board svg') as SVGSVGElement; const p = new DOMPoint(bx, by).matrixTransform(((svg.querySelector('g.w40k-rot') as SVGGraphicsElement | null) ?? svg).getScreenCTM()!); return { x: p.x, y: p.y }; }, [x, y]);
      // one model: Shift-drag on a keyboard; on the phone (no Shift: Y1's iPhone gap) Pick models, tap the model, Pick models again
      if (one.model && PHONE) {
        await clickUnit(consolidator);
        await page.locator('#group-select #pick-models').click();
        const t = await toScreen(one.x, one.y);
        await page.mouse.move(t.x, t.y);
        await page.mouse.down();
        await page.mouse.up();
        const picked = await page.evaluate(() => ({ n: Number(document.querySelector('#group-select')?.getAttribute('data-count') ?? 0), kind: document.querySelector('#group-select')?.getAttribute('data-kind') ?? '' }));
        check(picked.n === 1 && picked.kind === 'CONSOLIDATE', `touch: Pick models + a tap picks the one model (${JSON.stringify(picked)})`);
        await page.locator('#group-select #pick-models').click();
      } else if (one.model) await page.keyboard.down('Shift');
      // screen points after the panel clicks (they scroll the page)
      const a = await toScreen(one.x, one.y);
      const b = await toScreen(one.x + one.dx, one.y + one.dy);
      await page.mouse.move(a.x, a.y);
      await page.mouse.down();
      await page.mouse.move(b.x, b.y, { steps: 10 });
      await page.waitForFunction(() => { const g = document.querySelector('#board svg g.ghost'); return !!g && g.getAttribute('data-valid') !== ''; }, undefined, { timeout: 10000 });
      if (one.model) check((await page.locator('#board svg g.ghost .ghost-model').count()) === 1, `${PHONE ? 'picked-model drag' : 'Shift-drag'}: the ghost is the one grabbed model`);
      await page.screenshot({ path: join(out, `board-53-fight-consolidate-drag${SFX}.png`), fullPage: true });
      await page.mouse.up();
      if (one.model) await page.keyboard.up('Shift');
      check((await page.locator('#move-result').getAttribute('data-dispatched')) === 'true', `consolidate drag dispatched (${one.model ? `model ${one.model}` : 'whole unit'} by ${one.dx}, ${one.dy})`);
    } else {
      // every surviving model in base contact (12.08: they cannot be moved): no drag is legal, the unit consolidates in place
      const per = await page.evaluate((u: string) => { const { session, F } = (window as any).__board; const st = session.state; return st.units[u].models.filter((m: any) => m.alive !== false).map((m: any) => ({ id: m.id, at: [Math.round(m.position.x), Math.round(m.position.y)], r: String(session.trial([F.fightMoveAction(st, 'CONSOLIDATE', u, 0, 20, new Set([`${u}/${m.id}`]))]).reason ?? 'ok').slice(0, 120) })); }, consolidator);
      // DEBUG: each model's trial reason for a small move toward its nearest enemy (why no drag is legal)
      process.stdout.write(`DEBUG consolidate ${consolidator}: ${JSON.stringify(per)}\n`);
      check(per.length > 0 && per.every((m: any) => /12\.08/.test(m.r)), `no legal consolidate drag: every surviving model of ${consolidator} is in base contact (12.08) (${per.map((m: any) => m.id).join(', ')})`);
      const btns = await page.evaluate(() => [...document.querySelectorAll('#panel button[data-action-type]')].map((b) => `${b.getAttribute('data-action-type')}:${b.getAttribute('data-unit') ?? ''}`));
      process.stdout.write(`DEBUG consolidate buttons: ${JSON.stringify(btns)}\n`);
      check(btns.includes('END_CONSOLIDATION:'), `the player finishes the consolidation from the panel (END_CONSOLIDATION offered: ${btns.join(', ')})`);
    }
    await page.screenshot({ path: join(out, `board-53-fight-consolidate${SFX}.png`), fullPage: true });
  }

  // ---- Stratagem window: END_MOVEMENT after the recorded movement -> FIRE OVERWATCH prompt for Player 2
  await live('live=movement&upto=movement-end');
  await press('END_MOVEMENT');
  check(await has('#window[data-window="movement_phase_end"]'), 'stratagem window prompt opened');
  check(!(await has('#phase-actions button')), 'no other action offered while the window waits');
  check((await page.locator('#window').getAttribute('data-player')) === '2', 'prompt is for the other player (P2)');
  check(await has('#window .offer[data-stratagem="fire_overwatch_11e"] button[data-ui="use-window"]'), 'FIRE OVERWATCH offered with its targets');
  await page.screenshot({ path: join(out, `board-53-window-prompt${SFX}.png`), fullPage: true });
  const cp0 = await page.evaluate(() => Number((window as any).__board.session.state.players['2'].cp));
  await page.locator('#window button[data-ui="use-window"]').first().click();
  check(!(await has('#window')), 'window closed after the decision');
  check((await page.evaluate(() => Number((window as any).__board.session.state.players['2'].cp))) === cp0 - 1, 'FIRE OVERWATCH used (P2 spent 1 CP)');
  // the card carries its enemy-unit pick (ui-kit Y5 ad243fc4, Main.gd:16420-16446): the overwatch shoots that unit, whose
  // owner rolls the saves before the phase ends
  const ow = await page.evaluate(() => { const h = (window as any).__board.session.history; return h[h.length - 1].action; });
  check(ow.stratagem_id === 'fire_overwatch_11e' && typeof ow.context?.secondary_id === 'string' && ow.context.secondary_id !== '', `FIRE OVERWATCH sent with its target (${ow.context?.secondary_id})`);
  for (let i = 0; i < 3 && (await has('#panel button[data-action-type="ALLOCATE_SAVES"]')); i++) await page.locator('#panel button[data-action-type="ALLOCATE_SAVES"]').first().click();
  check(((await page.locator('#where').textContent()) ?? '').includes('SHOOTING'), 'the overwatch saves rolled: the phase moved on to SHOOTING');

  // Y1 (g70 human-game): a Deep Strike unit in Strategic Reserves chooses its placement rules (Main._on_unit_selected P2-80,
  // DeepStrikePlacementDialog), and the arrival carries placement_type. g70 #403 is the AI's own Deep Strike arrival of the
  // Lions' Allarus (U_ALLARUS_CUSTODIANS_A_L2, reserve_type strategic_reserves) at x = 32"; Strategic Reserves rules refuse it.
  {
    const DU = 'U_ALLARUS_CUSTODIANS_A_L2';
    await page.goto(`${url}?bundle=g70_ovc_take_and_hold_vs_purge_the_foe_1_4070&live=403&warm=1`);
    await page.waitForSelector('body[data-ready="1"]', { timeout: 60000 });
    await page.locator(`#reserves button[data-unit="${DU}"]`).click();
    check(await has('#reinforce #place-deep-strike') && await has('#reinforce #place-strategic-reserves') && !(await has('#reinforce #place-reserve')), 'Deep Strike unit in Strategic Reserves: the two placement choices, as DeepStrikePlacementDialog');
    await page.screenshot({ path: join(out, `board-deep-strike-choice${SFX}.png`), fullPage: true });
    const centre = await page.evaluate(() => { const b = (window as any).__board; const a = b.recorded(403); const ps = a.model_positions as Array<{ x: number; y: number } | number[]>; const xy = ps.map((p: any) => Array.isArray(p) ? { x: p[0], y: p[1] } : p); return { x: xy.reduce((t, p) => t + p.x, 0) / xy.length, y: xy.reduce((t, p) => t + p.y, 0) / xy.length }; });
    await page.locator('#reinforce #place-strategic-reserves').click();
    const sr = await page.evaluate(([x, y]: number[]) => (window as any).__board.ui.placementVerdict(x, y), [centre.x, centre.y]);
    check(!sr.valid && /6" of a battlefield edge/.test(sr.reason) && (await page.locator('#reinforce').getAttribute('data-placement')) === 'strategic_reserves', `Strategic Reserves rules: the AI's spot (${Math.round(centre.x)}, ${Math.round(centre.y)}) is refused ("${sr.reason.slice(0, 60)}")`);
    await page.locator('#reinforce button[data-ui="cancel-place"]').click();
    await page.locator('#reinforce #place-deep-strike').click();
    const spot = await page.evaluate(([cx, cy]: number[]) => { const { ui } = (window as any).__board; for (const [dx, dy] of [[0, 0], [40, 0], [-40, 0], [0, 40], [0, -40], [80, 0], [-80, 0]]) if (ui.placementVerdict(cx + dx, cy + dy).valid) return { x: cx + dx, y: cy + dy }; return null; }, [centre.x, centre.y]);
    check(spot !== null && (await page.locator('#reinforce').getAttribute('data-placement')) === 'deep_strike', `Deep Strike rules: a legal spot at the AI's arrival (${JSON.stringify(spot)})`);
    if (spot) {
      const sp = await page.evaluate(([bx, by]: number[]) => { document.querySelector('#board')!.scrollIntoView({ block: 'start' }); const q = new DOMPoint(bx, by).matrixTransform(((document.querySelector('#board svg g.w40k-rot') ?? document.querySelector('#board svg')) as SVGGraphicsElement).getScreenCTM()!); return { x: q.x, y: q.y }; }, [spot.x, spot.y]);
      await page.mouse.move(sp.x, sp.y);
      await page.waitForFunction(() => document.querySelector('#board svg g.deploy-draft')?.getAttribute('data-valid') === 'true', undefined, { timeout: 10000 });
      // the whole arrival at the legal spot (BoardUI.placeAt): the board sets an arrival up model by model, as Godot (parity #11)
      await page.evaluate(([x, y]: number[]) => (window as any).__board.ui.placeAt(x, y), [spot.x, spot.y]);
      const r = await page.evaluate((u: string) => { const b = (window as any).__board; const h = b.session.history; const a = h[h.length - 1]?.action ?? {}; return { type: a.type, pt: a.placement_type, placed: b.session.state.units[u].models.filter((m: any) => m.position).length, err: b.ui.error ?? '' }; }, DU);
      check(r.type === 'PLACE_REINFORCEMENT' && r.pt === 'deep_strike' && r.placed > 0 && r.err === '', `a click sets it up with Deep Strike rules (PLACE_REINFORCEMENT placement_type ${r.pt}; ${r.placed} models placed)`);
      await page.screenshot({ path: join(out, `board-deep-strike-arrived${SFX}.png`), fullPage: true });
    }
  }

  // AI4 / coordinator (Z2's cf_g01 seq-439 run): units destroyed while in reserves (Deffkoptas B, Warbikers C and D: every
  // model dead, status still IN_RESERVES as Godot leaves it) read "destroyed — 0 models" in the reserves tray (Godot's
  // ReservesPanel row: "— 0 models"), struck through and never arrivable, instead of "(strategic reserves, not now)"
  {
    await page.goto(`${url}?save=z2_dead_reserves_seq439&phase=7&seed=1&auto=0`);
    await page.waitForSelector('body[data-ready="1"]', { timeout: 60000 });
    const dead = ['U_DEFFKOPTAS_B', 'U_WARBIKERS_C', 'U_WARBIKERS_D'];
    const rows = await page.evaluate((ids: string[]) => ids.map((u) => { const b = document.querySelector(`#reserves button[data-unit="${u}"]`) as HTMLButtonElement | null; return { u, on: !!b, destroyed: b?.getAttribute('data-destroyed'), arrive: b?.getAttribute('data-can-arrive'), disabled: !!b?.disabled, text: b?.textContent ?? '' }; }), dead);
    check(rows.every((r) => r.on && r.destroyed === 'true' && r.arrive === 'false' && r.disabled && /destroyed — 0 models/.test(r.text) && !/not now/.test(r.text)), `reserves tray: units destroyed in reserves read "destroyed — 0 models", disabled (${rows.map((r) => `${r.u}: ${r.text.trim()}`).join(' | ')})`);
    const live = await page.evaluate(() => [...document.querySelectorAll('#reserves button[data-destroyed="false"]')].map((b) => b.textContent ?? ''));
    check(live.every((t) => !/destroyed/.test(t)), `reserves tray: no live reserve unit is marked destroyed (${live.length} live)`);
    await page.screenshot({ path: join(out, `board-p5-reserves-destroyed${SFX}.png`), fullPage: true });
  }

  // Y1 human-game (wave 11, seq 205): networked, after a successful Heroic Intervention the room keeps its decision open
  // until the move (APPLY / ABORT). The board showed every unit's Leap / Fray button again ("Not awaiting Heroic
  // Intervention decision") and the template "Apply Heroic Intervention movement" (no paths). Board as seat P1 of an
  // in-page room on hi_pretrigger: P2 ends its charge through the room, P1 uses Into the Fray by a real click, then only
  // the move's controls are left.
  {
    await page.goto(`${url}?save=hi_pretrigger&seed=42&auto=0&seat=1`);
    await page.waitForSelector('body[data-ready="1"]', { timeout: 60000 });
    const endc = await page.evaluate(() => { const r = (window as any).__room; const res = r.submit(2, { type: 'END_CHARGE' }); (window as any).__board.ui.render(); return res?.success ?? res?.ok ?? JSON.stringify(res).slice(0, 120); });
    await page.waitForSelector('.decision.room[data-kind="heroic_intervention"] button', { timeout: 10000 }).catch(() => {});
    const fray = page.locator('.decision.room[data-kind="heroic_intervention"] button', { hasText: 'Contemptor-Achillus Dreadnought — Into the Fray' });
    check((await fray.count()) === 1, `networked HI: P2's END_CHARGE (${endc}) -> seat P1 is asked, per unit (Into the Fray for the Contemptor)`);
    if (await fray.count()) {
      await fray.first().click();
      await page.waitForSelector('#hi-move', { timeout: 10000 }).catch(() => {});
      // the unit selected (#hi-move's Select): its actions are what Y1's page offered the template in
      if (await has('#hi-move button[data-ui="select"]')) await page.locator('#hi-move button[data-ui="select"]').click();
      const after = await page.evaluate(() => ({
        hiMove: document.querySelector('#hi-move')?.getAttribute('data-unit') ?? '',
        roomHi: document.querySelectorAll('.decision.room[data-kind="heroic_intervention"] button').length,
        useBtns: document.querySelectorAll('#panel button[data-action-type="USE_HEROIC_INTERVENTION"], #panel button[data-action-type="DECLINE_HEROIC_INTERVENTION"]').length,
        applyTpl: [...document.querySelectorAll('#panel button[data-action-type="APPLY_HEROIC_INTERVENTION_MOVE"]')].map((b) => b.textContent),
        open: ((window as any).__board.session.openDecisions?.() ?? []).map((d: any) => d.kind),
      }));
      check(after.hiMove === 'U_CONTEMPTOR-ACHILLUS_DREADNOUGHT_H' && after.open.includes('heroic_intervention'), `networked HI: Into the Fray used, the move is pending (#hi-move ${after.hiMove}) and the room still holds the decision (${after.open.join(',')})`);
      check(after.roomHi === 0 && after.useBtns === 0 && after.applyTpl.length === 0, `networked HI: no stale Leap / Fray / No HI buttons (${after.roomHi + after.useBtns}) and no path-less "Apply Heroic Intervention movement" (${JSON.stringify(after.applyTpl)})`);
      await page.screenshot({ path: join(out, `board-hi-networked-move${SFX}.png`), fullPage: true });
    }
  }

  // ================= Phase 5: reserves tray + arrival placement (Y3's reinforcementPlacementPreview) =================
  {
    await page.goto(`${url}?live=reserves`);
    await page.waitForSelector('body[data-ready="1"]', { timeout: 60000 });
    const RU = 'U_DEFFKOPTAS_B';
    const arrive = await page.locator('#reserves button[data-can-arrive="true"]').count();
    check(arrive >= 1, `reserves tray: ${arrive} unit(s) may arrive (R2 P2 MOVEMENT)`);
    check((await page.locator(`#reserves button[data-unit="${RU}"]`).getAttribute('data-reserve')) === 'strategic_reserves', `${RU} listed with its reserve type`);
    await page.locator(`#reserves button[data-unit="${RU}"]`).click();
    // Deffkoptas have Deep Strike and are in Strategic Reserves: the DeepStrikePlacementDialog choice; this case arrives by Strategic Reserves rules
    const dsChoice = await has('#reinforce #place-strategic-reserves');
    check(dsChoice ? await has('#reinforce #place-deep-strike') : await has('#reinforce #place-reserve'), `arrive-from-reserves offered for the selected unit${dsChoice ? ' (Deep Strike / Strategic Reserves choice)' : ''}`);
    await page.locator(dsChoice ? '#reinforce #place-strategic-reserves' : '#reinforce #place-reserve').click();
    const toScreen = (x: number, y: number): Promise<{ x: number; y: number }> =>
      page.evaluate(([bx, by]: [number, number]) => {
        document.querySelector('#board')!.scrollIntoView({ block: 'start' });
        const svg = document.querySelector('#board svg') as SVGSVGElement;
        const q = new DOMPoint(bx, by).matrixTransform(((svg.querySelector('g.w40k-rot') as SVGGraphicsElement | null) ?? svg).getScreenCTM()!);
        return { x: q.x, y: q.y };
      }, [x, y]);
    // inside an enemy model's exclusion disc: refused with MovementPhase's own reason (overlap / wall / edge / >8")
    const close = await page.evaluate(() => {
      const { ui, session } = (window as any).__board;
      for (const u of Object.values(session.state.units) as any[]) if (u.owner === 1) for (const m of u.models) {
        if (m.alive === false || !m.position) continue;
        const v = ui.placementVerdict(m.position.x + 120, m.position.y);
        if (!v.valid) return { x: m.position.x + 120, y: m.position.y };
      }
      return null;
    });
    check(close !== null, `a refused spot next to an enemy (${JSON.stringify(close)})`);
    if (close) {
      const e = await toScreen(close.x, close.y);
      await page.mouse.move(e.x, e.y);
      await page.waitForFunction(() => { const g = document.querySelector('#board svg g.deploy-draft'); return !!g && g.getAttribute('data-valid') === 'false'; }, undefined, { timeout: 10000 });
      const why = (await page.locator('#board svg g.deploy-draft text.ghost-reason').getAttribute('data-reason')) ?? '';
      check(/^(Model|.*Model \d+:)/.test(why), `arrival refused with the phase's per-model reason: "${why.slice(0, 90)}"`);
      check((await page.locator('#board svg g.deploy-draft circle.exclusion[data-kind="enemy"]').count()) > 0, 'exclusion discs (8" around enemy models) drawn');
      await page.screenshot({ path: join(out, `board-p5-reserves-illegal${SFX}.png`), fullPage: true });
    }
    const spot = await page.evaluate(() => {
      const { ui } = (window as any).__board;
      for (let y = 60; y < 2400; y += 40) for (const x of [50, 1710]) if (ui.placementVerdict(x, y).valid) return { x, y };
      return null;
    });
    check(spot !== null, `a legal arrival spot exists (${JSON.stringify(spot)})`);
    if (spot) {
      const h0 = await page.locator('#board').getAttribute('data-hash');
      const sp = await toScreen(spot.x, spot.y);
      await page.mouse.move(sp.x, sp.y);
      await page.waitForFunction(() => document.querySelector('#board svg g.deploy-draft')?.getAttribute('data-valid') === 'true', undefined, { timeout: 10000 });
      check(true, 'legal arrival: green formation along the edge');
      await page.screenshot({ path: join(out, `board-p5-reserves-legal${SFX}.png`), fullPage: true });
      // the whole arrival at the legal spot (BoardUI.placeAt): the board sets an arrival up model by model, as Godot (parity #11)
      await page.evaluate(([x, y]: number[]) => (window as any).__board.ui.placeAt(x, y), [spot.x, spot.y]);
      const st = await page.evaluate((u: string) => Number((window as any).__board.session.state.units[u].status), RU);
      check(st !== 7, `${RU} arrived (status ${st})`);
      check((await page.locator('#board').getAttribute('data-hash')) !== h0, 'state changed by PLACE_REINFORCEMENT');
      const last = await page.evaluate(() => { const h = (window as any).__board.session.history; return h[h.length - 1].action.type; });
      check(last === 'PLACE_REINFORCEMENT', `dispatched ${last}`);
      check((await page.locator(`#reserves button[data-unit="${RU}"]`).count()) === 0, 'no longer in the reserves tray');
    }
  }

  // Y1 g70 seq 103 (S1): an arrival draft left half-placed when its phase ends must not hold the selection. Godot's
  // reinforcement placement ends with the Movement phase; the board used to keep `placing` with a model down, and
  // select() then refused every other unit ("Undo the placed models before switching units")
  {
    await page.goto(`${url}?live=reserves`);
    await page.waitForSelector('body[data-ready="1"]', { timeout: 60000 });
    const RU = 'U_DEFFKOPTAS_B';
    await page.locator(`#reserves button[data-unit="${RU}"]`).click();
    await page.locator('#reinforce #place-deep-strike').click();
    const one = await page.evaluate((u: string) => {
      const { session } = (window as any).__board;
      const st = session.state;
      const ms = st.units[u].models;
      for (let y = 200; y < 2200; y += 40) for (let x = 200; x < 1560; x += 40) {
        const p = { x, y };
        if (session.validate({ type: 'PLACE_REINFORCEMENT', unit_id: u, player: st.meta.active_player, placement_type: 'deep_strike', model_positions: ms.map((_m: any, j: number) => (j === 0 ? p : null)) }).valid) return p;
      }
      return null;
    }, RU);
    check(one !== null, `stale arrival setup: a legal spot for one Deffkopta (${JSON.stringify(one)})`);
    if (one) {
      const q = await page.evaluate(([bx, by]: [number, number]) => { document.querySelector('#board')!.scrollIntoView({ block: 'start' }); const svg = document.querySelector('#board svg') as SVGSVGElement; const p2 = new DOMPoint(bx, by).matrixTransform(((svg.querySelector('g.w40k-rot') as SVGGraphicsElement | null) ?? svg).getScreenCTM()!); return { x: p2.x, y: p2.y }; }, [one.x, one.y] as [number, number]);
      await page.mouse.move(q.x, q.y, { steps: 3 });
      for (let k = 0; k < 40 && (await page.evaluate(() => document.querySelector('#board svg g.deploy-draft')?.getAttribute('data-valid') ?? '')) !== 'true'; k++) await new Promise((r) => setTimeout(r, 50));
      await page.mouse.down();
      await page.mouse.up();
      const placed = await page.evaluate(() => Number(document.querySelector('#board svg g.deploy-draft')?.getAttribute('data-placed') ?? -1));
      check(placed === 1, `stale arrival setup: one model down (${placed}), the rest not`);
      const phase0 = await page.evaluate(() => (window as any).__board.session.phase);
      await page.locator('#panel button[data-action-type="END_MOVEMENT"]').first().click();
      for (let i = 0; i < 4; i++) {
        const w = await page.evaluate(() => { const { F, session } = (window as any).__board; return !!F.pendingWindow(session.state); });
        if (!w) break;
        await page.evaluate(() => { const { ui, F, session } = (window as any).__board; ui.run(F.declineWindowAction(F.pendingWindow(session.state))); });
      }
      const after = await page.evaluate(() => ({ phase: (window as any).__board.session.phase, placing: (window as any).__board.ui.placing, draft: !!document.querySelector('#board svg g.deploy-draft') }));
      check(after.phase !== phase0 && after.placing === '' && !after.draft, `the phase ends (${phase0} -> ${after.phase}): the half-placed arrival is dropped (placing "${after.placing}", draft ${after.draft})`);
      // a tap on another unit selects it
      const other = await page.evaluate((u: string) => { const st = (window as any).__board.session.state; return Object.keys(st.units).find((id) => id !== u && Number(st.units[id].owner) === Number(st.meta.active_player) && st.units[id].models.some((m: any) => m.alive !== false && m.position)) ?? ''; }, RU);
      await clickUnit(other);
      const sel = await page.evaluate(() => ({ sel: (window as any).__board.ui.selected, err: (window as any).__board.ui.error ?? '' }));
      check(sel.sel === other && !/Undo the placed models/.test(sel.err), `a tap on ${other} selects it ("${sel.sel}"${sel.err ? `; ${sel.err}` : ''})`);
    }
  }

  // parity #11 (arrivals): a unit arriving from reserves is set up model by model (Main._place_reinforcement_unit ->
  // DeploymentController reinforcement mode): each model judged by MovementPhase as it goes down, Confirm Deploy -> ONE
  // PLACE_REINFORCEMENT with every model where it was clicked
  {
    await page.goto(`${url}?live=reserves`);
    await page.waitForSelector('body[data-ready="1"]', { timeout: 60000 });
    const RU = 'U_DEFFKOPTAS_B';
    await page.locator(`#reserves button[data-unit="${RU}"]`).click();
    // Deep Strike rules (the Deffkoptas have Deep Strike): their 75 mm bases cannot make a coherent 6-model block wholly
    // within 6" of an edge (two rows are 7" deep, one row of 6 breaks the 9" envelope)
    await page.locator('#reinforce #place-deep-strike').click();
    // the ghost's facing (the default enemy-facing): hover the board once and read it off the ghost
    await page.mouse.move(200, 200);
    const q00 = await page.evaluate(() => { const svg = document.querySelector('#board svg') as SVGSVGElement; svg.scrollIntoView({ block: 'start' }); const q = new DOMPoint(880, 1200).matrixTransform(((svg.querySelector('g.w40k-rot') as SVGGraphicsElement | null) ?? svg).getScreenCTM()!); return { x: q.x, y: q.y }; });
    await page.mouse.move(q00.x, q00.y, { steps: 2 });
    await page.waitForFunction(() => !!document.querySelector('#board svg g.deploy-draft g.ghost-model'), undefined, { timeout: 10000 });
    const rot = await page.evaluate(() => (Number(/rotate\(([-\d.]+)\)/.exec(document.querySelector('#board svg g.deploy-draft g.ghost-model')?.getAttribute('transform') ?? '')?.[1] ?? 0) * Math.PI) / 180);
    // the spots: a compact block of rows of 3 (bases 1" apart, so the unit is coherent —
    // a single column of 6 breaks the 9" envelope and Confirm refuses it, as Godot's DeploymentController.confirm does),
    // each model judged by MovementPhase's own arrival validator at that facing
    const colFar = await page.evaluate(([u, r]: [string, number]) => {
      const { session } = (window as any).__board;
      const st = session.state;
      const ms = st.units[u].models;
      const n = ms.length;
      const mm = Math.max(...ms.map((m: any) => (m.base_type === 'circular' || !m.base_dimensions ? Number(m.base_mm ?? 32) : Math.max(Number(m.base_dimensions.length ?? 0), Number(m.base_dimensions.width ?? 0)))));
      const s = (mm * 40) / 25.4 + 40;
      const one = (i: number, p: any): boolean => session.validate({ type: 'PLACE_REINFORCEMENT', unit_id: u, player: st.meta.active_player, placement_type: 'deep_strike', model_positions: ms.map((_m: any, j: number) => (j === i ? p : null)), model_rotations: ms.map(() => r) }).valid;
      const W = Number(st.board?.size?.width ?? 44) * 40;
      const H = Number(st.board?.size?.height ?? 60) * 40;
      // a block of rows of 3, bases 1" apart, anywhere more than 8" from the enemy (Deep Strike)
      for (let y = 100; y < H - 2 * s; y += 20) for (let x = 100; x < W - 3 * s; x += 20) {
        const spots = Array.from({ length: n }, (_v, i) => ({ x: x + (i % 3) * s, y: y + Math.floor(i / 3) * s }));
        if (!spots.every((p, i) => one(i, p))) continue;
        // and a spot >9" from the block for the last model, legal on its own (Z3 B3: Confirm out of coherency)
        const last = spots[n - 1];
        for (const [ox, oy] of [[0, 480], [0, -480], [480, 0], [-480, 0], [400, 400], [-400, 400], [400, -400], [-400, -400]]) {
          const far = { x: last.x + ox, y: last.y + oy };
          if (far.x > 80 && far.y > 80 && far.x < W - 80 && far.y < H - 80 && one(n - 1, far)) return { spots, far };
        }
      }
      return null;
    }, [RU, rot] as [string, number]);
    const col = colFar?.spots ?? null;
    check(col !== null && (await page.evaluate(() => !!(window as any).__board.ui.deployDraft?.arrival)), `arrival per model: the Deffkoptas' draft is an arrival (${col?.length} spots in a block, Deep Strike rules)`);
    if (col) {
      const toScreen = (x: number, y: number) => page.evaluate(([bx, by]: [number, number]) => { document.querySelector('#board')!.scrollIntoView({ block: 'start' }); const svg = document.querySelector('#board svg') as SVGSVGElement; const p = new DOMPoint(bx, by).matrixTransform(((svg.querySelector('g.w40k-rot') as SVGGraphicsElement | null) ?? svg).getScreenCTM()!); return { x: p.x, y: p.y }; }, [x, y] as [number, number]);
      const dd = () => page.evaluate(() => { const g = document.querySelector('#board svg g.deploy-draft'); return { valid: g?.getAttribute('data-valid') ?? null, placed: Number(g?.getAttribute('data-placed') ?? -1), arrival: g?.getAttribute('data-arrival'), discs: g?.querySelectorAll('circle.exclusion').length ?? 0, models: document.querySelector('#reinforce #deploy-models')?.textContent ?? '' }; });
      // the exclusion clamp (DeploymentController._clamped_placement_position, SettingsService.placement_clamp_to_exclusion
      // on): a point 1" inside a red disc holds the ghost on the disc's edge (green), a dashed tether to the pointer
      // "held at 8\""; a click places it where it is held
      const discs = await page.evaluate(() => [...document.querySelectorAll('#board svg g.deploy-draft circle.exclusion[data-kind="enemy"]')].map((c) => ({ x: Number(c.getAttribute('cx')), y: Number(c.getAttribute('cy')), r: Number(c.getAttribute('r')) })));
      let heldAt: { aim: any; held: any; label: string } | null = null;
      for (const c of discs.slice(0, 40)) {
        const dx = 880 - c.x, dy = 1200 - c.y, l = Math.hypot(dx, dy) || 1;
        const aim = { x: c.x + (dx / l) * (c.r - 40), y: c.y + (dy / l) * (c.r - 40) };
        if (aim.x < 80 || aim.y < 80 || aim.x > 1680 || aim.y > 2320) continue;
        const q = await toScreen(aim.x, aim.y);
        await page.mouse.move(q.x, q.y, { steps: 2 });
        let h = '';
        for (let k = 0; k < 20 && h === ''; k++) { await new Promise((r) => setTimeout(r, 50)); h = await page.evaluate(() => document.querySelector('#board svg g.deploy-draft')?.getAttribute('data-held') ?? ''); }
        const st = await page.evaluate(() => { const g = document.querySelector('#board svg g.deploy-draft'); const t = /translate\(([-\d.]+) ([-\d.]+)\)/.exec(g?.querySelector('g.draft-ghosts g.ghost-model')?.getAttribute('transform') ?? ''); return { held: g?.getAttribute('data-held'), valid: g?.getAttribute('data-valid'), label: g?.querySelector('g.clamp-tether')?.getAttribute('data-label') ?? '', ghost: t ? { x: Number(t[1]), y: Number(t[2]) } : null }; });
        if (st.held === 'true' && st.valid === 'true' && st.ghost) { heldAt = { aim, held: st.ghost, label: st.label }; break; }
      }
      check(heldAt !== null && heldAt.label === 'held at 8"' && Math.hypot(heldAt.held.x - heldAt.aim.x, heldAt.held.y - heldAt.aim.y) > 20, `exclusion clamp: aimed 1" inside a red disc, the ghost is held outside it, green, tethered "${heldAt?.label}"`);
      if (heldAt) {
        await page.screenshot({ path: join(out, `board-parity-11-arrival-clamp${SFX}.png`), fullPage: true });
        await page.mouse.down();
        await page.mouse.up();
        const p0 = await page.evaluate(() => { const q = (window as any).__board.ui.deployDraft?.positions?.find((x: any) => x); return q ? { x: q.x, y: q.y } : null; });
        check(!!p0 && Math.hypot(p0.x - heldAt.held.x, p0.y - heldAt.held.y) < 1, `the click places the model where it is held (${JSON.stringify(p0)})`);
        await page.locator('#reinforce #deploy-undo').click();
      }
      const far = colFar!.far;
      const putAt = async (p: { x: number; y: number }): Promise<void> => {
        const q = await toScreen(p.x, p.y);
        await page.mouse.move(q.x, q.y, { steps: 3 });
        for (let k = 0; k < 40 && (await dd()).valid !== 'true'; k++) await new Promise((r) => setTimeout(r, 50));
        await page.mouse.down();
        await page.mouse.up();
      };
      for (let i = 0; i < col.length; i++) {
        const q = await toScreen(col[i].x, col[i].y);
        await page.mouse.move(q.x, q.y, { steps: 3 });
        for (let k = 0; k < 40 && (await dd()).valid !== 'true'; k++) await new Promise((r) => setTimeout(r, 50));
        if (i === 0) {
          const d0 = await dd();
          check(d0.valid === 'true' && d0.arrival === 'true' && d0.discs > 0 && d0.placed === 0 && new RegExp(`Models: 0/${col.length}`).test(d0.models), `arrival per model: one green ghost, the no-go discs, "Models: 0/${col.length}" in the reserves panel`);
        }
        if (i === col.length - 1 && far) {
          // Z3 B3 (DeploymentController.confirm): the last model >9" away, Confirm sends nothing; the red error toast says why
          await putAt(far);
          const hb = await page.evaluate(() => (window as any).__board.session.history.length);
          await page.locator('#reinforce #deploy-confirm').click();
          const b3 = await page.evaluate((h: number) => ({ sent: (window as any).__board.session.history.length - h, tone: document.querySelector<HTMLElement>('#board-toast')?.dataset.tone ?? '', text: document.querySelector('#board-toast')?.textContent ?? '', shown: document.querySelector<HTMLElement>('#board-toast')?.hidden === false }), hb);
          check(b3.sent === 0 && b3.shown && b3.tone === 'error' && b3.text.startsWith('Cannot deploy: ') && b3.text.includes('out of coherency'), `arrival per model: Confirm out of coherency sends nothing; the red error toast "${b3.text.slice(0, 80)}…"`);
          await page.screenshot({ path: join(out, `board-arrival-coherency-toast${SFX}.png`), fullPage: !PHONE });
          await page.locator('#reinforce #deploy-undo').click();
          await putAt(col[i]);
          continue;
        }
        await page.mouse.down();
        await page.mouse.up();
      }
      const d1 = await dd();
      check(d1.placed === col.length && (await page.locator('#reinforce #deploy-confirm').count()) === 1 && (await page.evaluate((u: string) => (window as any).__board.session.state.units[u].status, RU)) === 7, `arrival per model: all ${col.length} down, still in reserves until Confirm`);
      await page.screenshot({ path: join(out, `board-parity-11-arrival-per-model${SFX}.png`), fullPage: true });
      const h0 = await page.evaluate(() => (window as any).__board.session.history.length);
      await page.locator('#reinforce #deploy-confirm').click();
      const res = await page.evaluate(([u, h]: [string, number]) => { const s = (window as any).__board.session; const a = s.history.slice(h).map((x: any) => x.action); return { types: a.map((x: any) => x.type), status: s.state.units[u].status, pos: s.state.units[u].models.map((m: any) => m.position && [Math.round(m.position.x), Math.round(m.position.y)]) }; }, [RU, h0] as [string, number]);
      check(res.types[0] === 'PLACE_REINFORCEMENT' && res.status !== 7 && JSON.stringify(res.pos) === JSON.stringify(col.map((p: any) => [Math.round(p.x), Math.round(p.y)])), `arrival per model: Confirm sends ONE PLACE_REINFORCEMENT; every model where it was clicked (${res.types.join(',')})`);
    }
  }

  // ================= Phase 5: Rapid Ingress (cf_g01 R4: P2 answers at the end of P1's movement, then sets the unit up) =================
  {
    await page.goto(`${url}?live=rapid-ingress`);
    await page.waitForSelector('body[data-ready="1"]', { timeout: 60000 });
    await page.locator('#panel button[data-action-type="END_MOVEMENT"]').first().click();
    const ri = page.locator('#panel button[data-action-type="USE_RAPID_INGRESS"]');
    check((await ri.count()) === 2, `Rapid Ingress decision: one button per eligible reserve unit (${await ri.count()})`);
    check(await has('#panel button[data-action-type="DECLINE_RAPID_INGRESS"]'), 'and a decline');
    await page.screenshot({ path: join(out, `board-p5-rapid-ingress-decision${SFX}.png`), fullPage: true });
    await page.locator('#panel button[data-action-type="USE_RAPID_INGRESS"]', { hasText: 'Warbikers Gamma' }).first().click();
    check((await page.locator('#rapid-ingress').getAttribute('data-player')) === '2', 'the chosen unit waits to be set up by P2');
    const RIU = (await page.locator('#rapid-ingress').getAttribute('data-unit')) ?? '';
    // the Rapid Ingress back-out (GODOT DEFECT Y3-5) is offered only where the engine accepts DECLINE once a unit is
    // picked: a Godot-faithful game refuses it, so no Cancel Rapid Ingress button
    const riBack = await page.evaluate(() => (window as any).__board.session.validate({ type: 'DECLINE_RAPID_INGRESS', player: 2 }).valid as boolean);
    check((await page.locator('#rapid-ingress #cancel-rapid-ingress').count()) === (riBack ? 1 : 0), `Rapid Ingress: Cancel Rapid Ingress shown only when the engine accepts the back-out (accepted: ${riBack})`);
    await page.locator('#place-rapid-ingress').click();
    const spot = await page.evaluate(() => {
      const { ui } = (window as any).__board;
      for (let y = 40; y < 2400; y += 40) for (const x of [40, 1720]) if (ui.placementVerdict(x, y).valid) return { x, y };
      return null;
    });
    check(spot !== null, `a legal Rapid Ingress set-up (${JSON.stringify(spot)})`);
    if (spot) {
      const sp = await page.evaluate(([bx, by]: [number, number]) => { document.querySelector('#board')!.scrollIntoView({ block: 'start' }); const q = new DOMPoint(bx, by).matrixTransform(((document.querySelector('#board svg g.w40k-rot') ?? document.querySelector('#board svg')) as SVGGraphicsElement).getScreenCTM()!); return { x: q.x, y: q.y }; }, [spot.x, spot.y]);
      await page.mouse.move(sp.x, sp.y);
      await page.waitForFunction(() => document.querySelector('#board svg g.deploy-draft')?.getAttribute('data-valid') === 'true', undefined, { timeout: 10000 });
      check((await page.locator('#board svg g.deploy-draft circle.exclusion').count()) > 0, 'Rapid Ingress: exclusion discs drawn');
      await page.screenshot({ path: join(out, `board-p5-rapid-ingress-place${SFX}.png`), fullPage: true });
      // Z3 B1 / Y1: the Rapid Ingress set-up with the #rapid-ingress panel's own controls, model by model by real clicks
      // (Godot: Main._begin_rapid_ingress_placement -> the deployment controller in reinforcement mode), then its Confirm
      // Deploy. Setup (not under test): spots along a battlefield edge the phase accepts, at the ghost's facing.
      const riDraft = () => page.evaluate(() => { const g = document.querySelector('#board svg g.deploy-draft'); return { valid: g?.getAttribute('data-valid') ?? null, placed: Number(g?.getAttribute('data-placed') ?? -1), arrival: g?.getAttribute('data-arrival') ?? '', models: document.querySelector('#rapid-ingress #deploy-models')?.textContent ?? '' }; });
      const r0 = await riDraft();
      check(r0.arrival === 'true' && r0.placed === 0 && /Models: 0\/\d+/.test(r0.models) && (await page.locator('#rapid-ingress #deploy-confirm').count()) === 0, `Rapid Ingress: the #rapid-ingress panel shows the arrival draft's controls ("${r0.models.slice(0, 40)}"), no Confirm yet`);
      const riSpots: Array<{ x: number; y: number }> | null = await page.evaluate((u: string) => {
        const { session } = (window as any).__board;
        const ms = session.state.units[u].models;
        const n = ms.length;
        const rot = (Number(/rotate\(([-\d.]+)\)/.exec(document.querySelector('#board svg g.deploy-draft g.ghost-model')?.getAttribute('transform') ?? '')?.[1] ?? 0) * Math.PI) / 180;
        const W = Number(session.state.board?.size?.width ?? 44) * 40;
        const H = Number(session.state.board?.size?.height ?? 60) * 40;
        const ok = (ps: any[]): boolean => session.validate({ type: 'PLACE_RAPID_INGRESS_REINFORCEMENT', unit_id: u, player: 2, model_positions: ps, model_rotations: ps.map(() => rot) }).valid;
        for (const edge of ['right', 'left', 'top', 'bottom']) for (const inset of [50, 60, 70, 80, 90]) for (const pitch of [130, 140, 150, 160]) for (let t = 100; t < Math.max(W, H) - 100; t += 40) {
          const ps = Array.from({ length: n }, (_v, i) => (edge === 'right' ? { x: W - inset - (i % 2) * pitch, y: t + Math.floor(i / 2) * pitch } : edge === 'left' ? { x: inset + (i % 2) * pitch, y: t + Math.floor(i / 2) * pitch } : edge === 'top' ? { x: t + Math.floor(i / 2) * pitch, y: inset + (i % 2) * pitch } : { x: t + Math.floor(i / 2) * pitch, y: H - inset - (i % 2) * pitch }));
          if (ps.some((p) => p.x < 0 || p.y < 0 || p.x > W || p.y > H)) continue;
          if (ok(ps)) return ps;
        }
        return null;
      }, RIU);
      check(riSpots !== null, `Rapid Ingress: legal per-model spots along an edge (${JSON.stringify(riSpots?.slice(0, 2))} …)`);
      for (const p of riSpots ?? []) {
        const q = await page.evaluate(([bx, by]: [number, number]) => { document.querySelector('#board')!.scrollIntoView({ block: 'start' }); const p2 = new DOMPoint(bx, by).matrixTransform(((document.querySelector('#board svg g.w40k-rot') ?? document.querySelector('#board svg')) as SVGGraphicsElement).getScreenCTM()!); return { x: p2.x, y: p2.y }; }, [p.x, p.y] as [number, number]);
        await page.mouse.move(q.x, q.y, { steps: 3 });
        for (let k = 0; k < 40 && (await riDraft()).valid !== 'true'; k++) await new Promise((r) => setTimeout(r, 50));
        await page.mouse.down();
        await page.mouse.up();
      }
      const r1 = await riDraft();
      check(!!riSpots && r1.placed === riSpots.length && (await page.locator('#rapid-ingress #deploy-confirm').count()) === 1, `Rapid Ingress: every model down by clicks, Confirm Deploy in the #rapid-ingress panel ("${r1.models.slice(0, 48)}")`);
      await page.screenshot({ path: join(out, `board-ri-confirm${SFX}.png`), fullPage: !PHONE });
      await page.locator('#rapid-ingress #deploy-confirm').click();
      // (the phase then moves on to SHOOTING, where the controller's auto-select may follow)
      const last = await page.evaluate(() => { const h = (window as any).__board.session.history; return [...h].reverse().find((x: any) => x.action.type === 'PLACE_RAPID_INGRESS_REINFORCEMENT')?.action ?? { type: 'none' }; });
      check(last.type === 'PLACE_RAPID_INGRESS_REINFORCEMENT' && last.unit_id === RIU && last.player === 2, `dispatched ${last.type} for ${last.unit_id} (P${last.player})`);
      check(!(await has('#rapid-ingress')), 'Rapid Ingress done');
    }
  }

  // Y5's ui-kit contract (dba24f0d): the host's Rapid Ingress set-up prompt hands the board a 'reinforcement' BoardMove
  // (rapidIngressPlacementRequest: model_positions in model order, validated by the engine). Here the spec is built in the
  // page as ui-kit builds it (setup, not under test); the set-up is the per-model arrival draft by real clicks (Godot's
  // reinforcement mode), each draft handed to the host (onDraft), and the prompt's Confirm sends spec.action(draft).
  {
    await page.goto(`${url}?live=rapid-ingress`);
    await page.waitForSelector('body[data-ready="1"]', { timeout: 60000 });
    await page.locator('#panel button[data-action-type="END_MOVEMENT"]').first().click();
    await page.locator('#panel button[data-action-type="USE_RAPID_INGRESS"]', { hasText: 'Warbikers Gamma' }).first().click();
    const RIU = (await page.locator('#rapid-ingress').getAttribute('data-unit')) ?? '';
    const spot = await page.evaluate((u: string) => {
      const b = (window as any).__board;
      const s = b.session;
      const n = s.state.units[u].models.length;
      const spec = {
        kind: 'reinforcement', unitId: u, player: 2, notes: ['Rapid Ingress: more than 8" from every enemy model'],
        action: (d: any) => ({ type: 'PLACE_RAPID_INGRESS_REINFORCEMENT', player: 2, unit_id: u, model_positions: Array.from({ length: n }, (_x, i) => d[String(i)] ?? null) }),
        validate: (d: any) => { const v = s.validate(spec.action(d)); return { valid: v.valid, errors: v.valid ? [] : [v.reason] }; },
      };
      b.riSpec = spec;
      b.drafts = [];
      b.ui.opts.onDraft = (d: any) => b.drafts.push(d);
      b.ui.beginMove(spec);
      // setup (not under test): per-model spots along an edge the phase accepts as a whole
      const W = Number(s.state.board?.size?.width ?? 44) * 40;
      const H = Number(s.state.board?.size?.height ?? 60) * 40;
      for (const edge of ['right', 'left']) for (const inset of [50, 60, 70, 80, 90]) for (const pitch of [130, 140, 150, 160]) for (let t = 100; t < H - 100; t += 40) {
        const ps = Array.from({ length: n }, (_v, i) => ({ x: edge === 'right' ? W - inset - (i % 2) * pitch : inset + (i % 2) * pitch, y: t + Math.floor(i / 2) * pitch }));
        if (ps.some((p) => p.y > H)) continue;
        if (spec.validate(Object.fromEntries(ps.map((p, i) => [String(i), p]))).valid) return ps;
      }
      return null;
    }, RIU);
    check(spot !== null, `'reinforcement' BoardMove: legal per-model set-up spots for ${RIU} (${JSON.stringify(spot?.slice(0, 2))} …)`);
    // the Rapid Ingress back-out is phase-level: under the host's set-up move too it shows exactly when the engine accepts it
    const riBackHost = await page.evaluate(() => (window as any).__board.session.validate({ type: 'DECLINE_RAPID_INGRESS', player: 2 }).valid as boolean);
    check((await page.locator('#rapid-ingress #cancel-rapid-ingress').count()) === (riBackHost ? 1 : 0), `'reinforcement' BoardMove: Cancel Rapid Ingress shown under the host's move only when the engine accepts the back-out (accepted: ${riBackHost})`);
    if (spot) {
      // Godot's reinforcement mode: the board's per-model arrival draft (Main._begin_rapid_ingress_placement), not a formation
      const p0 = await page.evaluate(() => { const g = document.querySelector('#board svg g.deploy-draft'); return { arrival: g?.getAttribute('data-arrival') ?? '', models: document.querySelector('#rapid-ingress #deploy-models')?.textContent ?? '' }; });
      check(p0.arrival === 'true' && /Models: 0\/\d+/.test(p0.models), `'reinforcement' BoardMove: the per-model arrival draft and its counter ("${p0.models.slice(0, 40)}")`);
      const dd = () => page.evaluate(() => document.querySelector('#board svg g.deploy-draft')?.getAttribute('data-valid') ?? '');
      for (const [i, p] of spot.entries()) {
        const sp = await page.evaluate(([bx, by]: [number, number]) => { document.querySelector('#board')!.scrollIntoView({ block: 'start' }); const q = new DOMPoint(bx, by).matrixTransform(((document.querySelector('#board svg g.w40k-rot') ?? document.querySelector('#board svg')) as SVGGraphicsElement).getScreenCTM()!); return { x: q.x, y: q.y }; }, [p.x, p.y] as [number, number]);
        await page.mouse.move(sp.x, sp.y, { steps: 3 });
        for (let k = 0; k < 40 && (await dd()) !== 'true'; k++) await new Promise((r) => setTimeout(r, 50));
        if (i === 0) check((await page.locator('#board svg g.deploy-draft circle.exclusion[data-kind="enemy"]').count()) > 0, "'reinforcement' BoardMove: the 8\" exclusion discs around enemy models (Godot _show_deep_strike_exclusion)");
        await page.mouse.down();
        await page.mouse.up();
      }
      const d = await page.evaluate(() => { const b = (window as any).__board; const dr = b.ui.draft(); return { n: Object.keys(dr ?? {}).length, v: dr ? b.riSpec.validate(dr) : null, sent: b.drafts.length, last: Object.keys(b.drafts[b.drafts.length - 1] ?? {}).length, own: !!document.querySelector('#rapid-ingress #deploy-confirm'), host: !!document.querySelector('#rapid-ingress #deploy-confirm-host') }; });
      check(d.n === spot.length && d.v?.valid === true && d.last === spot.length && d.sent > spot.length, `the clicks place the unit's ${d.n} models one by one; each draft goes to the host (${d.sent} onDraft calls; validate: ${JSON.stringify(d.v)})`);
      check(!d.own && d.host, "'reinforcement' BoardMove: no board Confirm Deploy (the prompt's Confirm sends)");
      await page.screenshot({ path: join(out, `board-ri-reinforcement-boardmove${SFX}.png`), fullPage: true });
      const r = await page.evaluate(() => { const b = (window as any).__board; const ok = b.ui.run(b.riSpec.action(b.ui.draft())); b.ui.beginMove(null); const h = b.session.history; return { ok, last: [...h].reverse().find((x: any) => x.action.type === 'PLACE_RAPID_INGRESS_REINFORCEMENT')?.action ?? null }; });
      check(r.ok && r.last?.unit_id === RIU && r.last?.player === 2, `Confirm (the prompt's button): PLACE_RAPID_INGRESS_REINFORCEMENT for ${RIU} accepted`);
    }
  }

  // ================= the board as one networked seat (NetBoardSession: no dispatch results; Y1's human-seat findings) =================
  {
    await page.goto(`${url}?live=fight&seat=1`);
    await page.waitForSelector('body[data-ready="1"]', { timeout: 60000 });
    const seq = (): Promise<number> => page.evaluate(() => (window as any).__room.seq());
    const settle = async (n: number): Promise<void> => {
      await page.waitForFunction((k: number) => (window as any).__room.seq() >= k && !(window as any).__board.session.pending, n, { timeout: 10000 });
    };
    // P1 piles in twice through its own board (sent to the room, applied when the room answers)
    for (let i = 0; i < 2; i++) {
      const u = await page.evaluate(() => { const a = (window as any).__board.ui.available().actions.find((x: any) => x.type === 'PILE_IN'); return a ? String(a.unit_id) : ''; });
      if (!u) break;
      const n = await seq();
      await clickUnit(u);
      await press('PILE_IN', u);
      await settle(n + 1);
    }
    // now the room offers P2's pile-in: seat 1's board does not
    const p2 = await page.evaluate(() => { const r = (window as any).__room; const a = r.offered().find((x: any) => x.type === 'PILE_IN'); return a ? { id: String(a.unit_id), owner: Number(r.room.state.units[String(a.unit_id)].owner) } : null; });
    check(!!p2 && p2.owner === 2, `the room offers P2's pile-in (${JSON.stringify(p2)})`);
    if (p2) {
      check(!(await page.evaluate(() => (window as any).__board.ui.available().actions.some((x: any) => x.type === 'PILE_IN'))), 'seat 1 is not offered the opponent\'s pile-in');
      check((await page.locator(`#board svg g.unit.can-act[data-unit="${p2.id}"]`).count()) === 0, `${p2.id} not marked to act on seat 1's board`);
      await page.screenshot({ path: join(out, `board-net-seat1-opponent-pile${SFX}.png`), fullPage: true });
      const n = await seq();
      await page.evaluate((u: string) => (window as any).__room.play({ type: 'PILE_IN', unit_id: u, actor_unit_id: u, player: 2 }), p2.id);
      await settle(n + 1);
    }
    // P1 selects a fighter: the room's SELECT_FIGHTER result never reaches the board, the targets come from the state
    const fighter = await page.evaluate(() => { const a = (window as any).__board.ui.available().actions.find((x: any) => x.type === 'SELECT_FIGHTER'); return a ? String(a.unit_id) : ''; });
    check(fighter !== '', `seat 1 offered a fighter (${fighter})`);
    if (fighter) {
      const n = await seq();
      await clickUnit(fighter);
      await press('SELECT_FIGHTER', fighter);
      await settle(n + 1);
      const ft = ((await page.locator('#board').getAttribute('data-targets')) ?? '').split(',').filter(Boolean);
      check(ft.length > 0 && (await page.locator('#AttackAssignmentDialog #TargetList button[data-ui="aad-target"]').count()) === ft.length, `networked: the attack dialog lists the targets from the state (${ft.join(', ')})`);
      // regression (Y1, g72 R5): a cached activation of the same fighter with another target list (an earlier fight of
      // that unit) must give way to the targets now — test seam: the stale cache is planted, the panel re-derives
      const stale = await page.evaluate((u: string) => { const { ui } = (window as any).__board; ui.fight = { fighter: u, targets: ['U_STALE_TARGET'], target: 'U_STALE_TARGET' }; ui.render(); return { targets: ui.activeFight()?.targets ?? [], board: document.querySelector('#board')?.getAttribute('data-targets') ?? '' }; }, fighter);
      check(JSON.stringify([...stale.targets].sort()) === JSON.stringify([...ft].sort()) && !stale.board.includes('U_STALE_TARGET'), `a stale cached fighter target list is replaced by the state's (${stale.targets.join(', ')})`);
      if (ft.length) {
        await page.screenshot({ path: join(out, `board-net-seat1-fight-targets${SFX}.png`), fullPage: true });
        const m = await seq();
        await page.locator('#AttackAssignmentDialog #AllToTargetButton').click();
        await page.locator('#AttackAssignmentDialog #ConfirmButton').click();
        await settle(m + 1);
        const last = await page.evaluate(() => { const h = (window as any).__room.room.history; return h.length ? h[h.length - 1].action : null; });
        check(last?.type === 'BATCH_FIGHT_ACTIONS' && last?.sub_actions?.[0]?.type === 'ASSIGN_ATTACKS' && last?.sub_actions?.[0]?.unit_id === fighter && last?.sub_actions?.[0]?.target_id === ft[0], `the room applied seat 1's BATCH_FIGHT_ACTIONS (${JSON.stringify(last)?.slice(0, 300)})`);
      }
    }
    // the room ends the game outside the engine (Main._on_network_game_over: a turn timeout here): the seat's board goes
    // inert — no action button anywhere in the panel — and shows the result (Z3 Phase 6 SEED 23 evidence)
    check((await page.locator('#panel button[data-ui="act"]').count()) > 0, 'networked: before the room ends the game, the seat has actions');
    await page.evaluate(() => (window as any).__room.endGame(2, 'turn_timeout'));
    const over = await page.evaluate(() => ({ title: document.querySelector('#board-game-over .game-over-title')?.textContent ?? '', reason: document.querySelector('#board-game-over .game-over-reason')?.textContent ?? '', acts: [...document.querySelectorAll('#panel button[data-ui="act"], #panel button[data-ui="use-window"]')].map((b) => b.getAttribute('data-action-type') ?? b.getAttribute('data-stratagem')), phaseActions: !!document.querySelector('#phase-actions'), offered: (window as any).__board.ui.available().actions.length }));
    check(over.title === 'DEFEAT' && over.reason === 'Player 1 ran out of time', `networked game over: seat 1 sees "${over.title}" — ${over.reason}`);
    check(over.acts.length === 0 && !over.phaseActions && over.offered === 0, `networked game over: every action surface is inert (${over.acts.join(',') || 'none'})`);
    const nwhere = (await page.locator('#where').textContent()) ?? '';
    check(nwhere.startsWith('Game over'), `networked game over: the panel strip says so ("${nwhere.slice(0, 20)}")`);
    await page.screenshot({ path: join(out, `board-net-game-over${SFX}.png`), fullPage: true });
  }

  // ================= reactive stratagem (Y1: SMOKESCREEN while P1 shoots P2's Wazdakka, cf_g01 #507) =================
  {
    // hot-seat: the defender's prompt after P1's (recorded) SHOOT
    await page.goto(`${url}?live=smokescreen&upto=smokescreen-upto&auto=0`);
    await page.waitForSelector('body[data-ready="1"]', { timeout: 60000 });
    await page.evaluate(() => { const b = (window as any).__board; b.ui.run(b.recorded(b.anchor('smokescreen-shoot'))); });
    const use = page.locator('#panel button[data-action-type="USE_REACTIVE_STRATAGEM"]');
    check((await use.count()) === 1 && ((await use.first().textContent()) ?? '').includes('SMOKESCREEN'), `hot-seat: P2's SMOKESCREEN prompt (${(await use.first().textContent()) ?? ''})`);
    check(await has('#panel button[data-action-type="DECLINE_REACTIVE_STRATAGEM"]'), 'hot-seat: and a decline');
    await page.screenshot({ path: join(out, `board-reactive-hotseat${SFX}.png`), fullPage: true });
    // networked P2: the room's reactive_stratagem decision; P1's phase buttons are not P2's
    await page.goto(`${url}?live=smokescreen&upto=smokescreen-upto&seat=2`);
    await page.waitForSelector('body[data-ready="1"]', { timeout: 60000 });
    const n0 = await page.evaluate(() => (window as any).__room.seq());
    await page.evaluate(() => { const b = (window as any).__board; (window as any).__room.play(b.recorded(b.anchor('smokescreen-shoot'))); });
    await page.waitForFunction((k: number) => (window as any).__room.seq() > k, n0, { timeout: 10000 });
    const room = page.locator('.decision.room[data-kind="reactive_stratagem"]');
    check((await room.count()) === 1 && (await room.getAttribute('data-player')) === '2', 'networked P2: the room asks P2 (reactive_stratagem)');
    check((await room.locator('button[data-action-type="USE_REACTIVE_STRATAGEM"]').count()) === 1 && (await room.locator('button[data-action-type="DECLINE_REACTIVE_STRATAGEM"]').count()) === 1, 'networked P2: USE (Smokescreen on Wazdakka) + DECLINE');
    check(!(await has('#panel button[data-action-type="END_SHOOTING"]')) && !(await has('#panel button[data-action-type="RESOLVE_SHOOTING"]')), 'networked P2: none of P1\'s phase buttons');
    await page.screenshot({ path: join(out, `board-reactive-net-p2${SFX}.png`), fullPage: true });
    const cp0 = await page.evaluate(() => Number((window as any).__room.room.state.players['2'].cp));
    const n1 = await page.evaluate(() => (window as any).__room.seq());
    await room.locator('button[data-action-type="USE_REACTIVE_STRATAGEM"]').click();
    await page.waitForFunction((k: number) => (window as any).__room.seq() > k, n1, { timeout: 10000 });
    const after = await page.evaluate(() => { const r = (window as any).__room.room; return { awaiting: !!r.state.phase_state?.shooting?.awaiting_reactive_stratagem, cp: Number(r.state.players['2'].cp), last: r.history[r.history.length - 1].action.type }; });
    check(after.last === 'USE_REACTIVE_STRATAGEM' && !after.awaiting && after.cp === cp0 - 1, `the room applied P2's SMOKESCREEN (${JSON.stringify(after)})`);
  }

  // ================= Phase 5.5: host-requested board moves (ui-kit 'board' prompts: beginMove / onDraft) =================
  {
    await page.goto(`${url}?live=fight`);
    await page.waitForSelector('body[data-ready="1"]', { timeout: 60000 });
    // a 'board' request as the ui-kit makes it: validate = the engine handler's verdict on the full PILE_IN
    const unit = await page.evaluate(() => {
      const { ui, session } = (window as any).__board;
      const p = ui.available().actions.find((a: any) => a.type === 'PILE_IN');
      if (!p) return '';
      const u = String(p.unit_id);
      const action = (d: any) => ({ type: 'PILE_IN', unit_id: u, actor_unit_id: u, movements: d });
      (window as any).__drafts = [];
      ui.opts.onDraft = (d: any) => (window as any).__drafts.push(d);
      ui.beginMove({ kind: 'pile_in', unitId: u, player: 1, maxInches: 3, notes: [], validate: (d: any) => { const v = session.validate(action(d)); return { valid: v.valid, errors: v.valid ? [] : [v.reason] }; }, action });
      (window as any).__spec = { action };
      return u;
    });
    check(unit !== '' && (await page.locator('#board').getAttribute('data-move')) === 'pile_in', `beginMove: the board drafts a pile-in for ${unit}`);
    const h0 = await page.evaluate(() => (window as any).__board.session.history.length);
    // Z2 gap sweep rows 60 / 61 (FightController._update_model_drag_pile_in / _detect_locked_base_contact_models): a 10"
    // Shift-drag of the unit (in a pile-in move a plain drag is ONE model, as Godot; Shift = the whole unit) is held at the 3" cap while dragging (Godot no longer previews an over-range spot), and the model
    // already in base contact stays where it is
    const lockInfo = await page.evaluate((u: string) => [...document.querySelectorAll('#board svg g.b2b')].length + ':' + String((window as any).__board.session.state.units[u].models.filter((m: any) => m.alive !== false).length), unit);
    await drag(unit, 0, -400, undefined, true);
    const far = await page.evaluate((u: string) => {
      const { ui, session } = (window as any).__board;
      const models = session.state.units[u].models;
      const d = ui.draft();
      return { adj: ui.fightDrag ? { clamped: ui.fightDrag.clamped, locked: ui.fightDrag.locked } : null, moved: Object.entries(d).map(([k, p]: [string, any]) => ({ k, inches: Math.hypot(p.x - models[Number(k)].position.x, p.y - models[Number(k)].position.y) / 40 })) };
    }, unit);
    check(!!far.adj && far.adj.clamped && far.moved.length > 0 && far.moved.every((m) => m.inches <= 3.01), `row 60: a 10" drag is held at the 3" cap (${far.moved.map((m) => `${m.k}: ${m.inches.toFixed(2)}"`).join(', ')})`);
    check(!!far.adj && far.adj.locked.length >= 1 && far.adj.locked.every((k: string) => !far.moved.some((m) => m.k === k)), `row 61: the model(s) in base contact stay put (locked ${JSON.stringify(far.adj?.locked)}; B2B markers:models ${lockInfo})`);
    await page.screenshot({ path: join(out, `board-55-draft-clamped-locked${SFX}.png`), fullPage: true });
    // illegal draft: 2" straight away from the closest enemy (a pile-in must end closer): red with the engine's reason
    await page.evaluate(() => (window as any).__board.ui.loadMoveDraft({}));
    const away = await page.evaluate((u: string) => {
      const st = (window as any).__board.session.state;
      const mine = st.units[u].models.filter((m: any) => m.alive !== false);
      const c = { x: mine.reduce((a: number, m: any) => a + m.position.x, 0) / mine.length, y: mine.reduce((a: number, m: any) => a + m.position.y, 0) / mine.length };
      let best: any = null;
      for (const v of Object.values(st.units) as any[]) if (Number(v.owner) !== Number(st.units[u].owner)) for (const m of v.models) if (m.alive !== false && m.position) { const d = Math.hypot(m.position.x - c.x, m.position.y - c.y); if (!best || d < best.d) best = { d, p: m.position }; }
      return [Math.round(((c.x - best.p.x) / best.d) * 80), Math.round(((c.y - best.p.y) / best.d) * 80)];
    }, unit);
    await drag(unit, away[0], away[1], async () => {
      check((await page.locator('#board svg g.ghost.draft').getAttribute('data-valid')) === 'false', 'draft away from the enemy: red (engine validate)');
    }, true);
    const r1 = (await page.locator('#board svg g.ghost.draft text.ghost-reason').getAttribute('data-reason')) ?? '';
    check(r1.length > 5, `draft refused with the engine reason ("${r1.slice(0, 70)}")`);
    await page.screenshot({ path: join(out, `board-55-draft-illegal${SFX}.png`), fullPage: true });
    // row 60: a drag (one model in a pile-in move) of the free model to 0.4" short of its closest enemy snaps it into base contact (0.6" zone)
    await page.evaluate(() => (window as any).__board.ui.loadMoveDraft({}));
    // edge gap (board px) between a circular model at `p` and an enemy base (circle, or an oval sampled on its rim)
    const sn = await page.evaluate(([u, locked]: [string, string[]]) => {
      const st = (window as any).__board.session.state;
      const mm = (v: number): number => (v * 40) / 25.4;
      const rOf = (m: any): number => mm(Number(m.base_mm ?? 32)) / 2;
      const gapAt = (p: { x: number; y: number }, r: number, e: any): number => {
        if (!e.base_type || e.base_type === 'circular' || !e.base_dimensions) return Math.hypot(e.position.x - p.x, e.position.y - p.y) - r - rOf(e);
        const a = mm(Number(e.base_dimensions.length)) / 2;
        const b = mm(Number(e.base_dimensions.width)) / 2;
        const rot = Number(e.rotation ?? 0);
        let best = Infinity;
        for (let i = 0; i < 720; i++) {
          const t = (i / 720) * Math.PI * 2;
          const lx = a * Math.cos(t);
          const ly = b * Math.sin(t);
          const x = e.position.x + lx * Math.cos(rot) - ly * Math.sin(rot);
          const y = e.position.y + lx * Math.sin(rot) + ly * Math.cos(rot);
          best = Math.min(best, Math.hypot(x - p.x, y - p.y));
        }
        return best - r;
      };
      let pick: any = null;
      st.units[u].models.forEach((m: any, i: number) => {
        if (m.alive === false || locked.includes(String(i)) || (m.base_type && m.base_type !== 'circular')) return;
        for (const v of Object.values(st.units) as any[]) if (Number(v.owner) !== Number(st.units[u].owner)) for (const e of v.models) if (e.alive !== false && e.position) {
          const gap = gapAt(m.position, rOf(m), e) / 40;
          if (gap > 0.4 && (!pick || gap < pick.gap)) pick = { i, m, e, gap };
        }
      });
      if (!pick) return null;
      // walk the centre line toward the enemy until the edge gap is 0.4" (binary search), within the 3" cap
      const cd = Math.hypot(pick.e.position.x - pick.m.position.x, pick.e.position.y - pick.m.position.y);
      const ux = (pick.e.position.x - pick.m.position.x) / cd;
      const uy = (pick.e.position.y - pick.m.position.y) / cd;
      let lo = 0;
      let hi = Math.min(cd, 3 * 40);
      for (let k = 0; k < 40; k++) {
        const mid = (lo + hi) / 2;
        if (gapAt({ x: pick.m.position.x + ux * mid, y: pick.m.position.y + uy * mid }, rOf(pick.m), pick.e) / 40 > 0.4) lo = mid;
        else hi = mid;
      }
      const at = { x: pick.m.position.x + ux * lo, y: pick.m.position.y + uy * lo };
      const left = gapAt(at, rOf(pick.m), pick.e) / 40;
      return { i: pick.i, from: pick.m.position, at, left, step: lo / 40, enemy: pick.e.id, oval: !!pick.e.base_type && pick.e.base_type !== 'circular' };
    }, [unit, far.adj?.locked ?? []] as [string, string[]]);
    check(!!sn && Math.abs(sn.left - 0.4) < 0.02, `row 60 setup: a free model can get 0.4" short of an enemy base on its 3" (${JSON.stringify(sn)})`);
    if (sn && Math.abs(sn.left - 0.4) < 0.02) {
      const a = await page.evaluate((q: any) => { document.querySelector('#board')!.scrollIntoView({ block: 'start' }); const svg = document.querySelector('#board svg') as SVGSVGElement; const p = new DOMPoint(q.x, q.y).matrixTransform(((svg.querySelector('g.w40k-rot') as SVGGraphicsElement | null) ?? svg).getScreenCTM()!); return { x: p.x, y: p.y }; }, sn.from);
      const b = await page.evaluate((q: any) => { const svg = document.querySelector('#board svg') as SVGSVGElement; const p = new DOMPoint(q.x, q.y).matrixTransform(((svg.querySelector('g.w40k-rot') as SVGGraphicsElement | null) ?? svg).getScreenCTM()!); return { x: p.x, y: p.y }; }, sn.at);
      await page.mouse.move(a.x, a.y);
      await page.mouse.down();
      await page.mouse.move(b.x, b.y, { steps: 10 });
      await page.mouse.up();
      const res = await page.evaluate(([u, k, eid]: string[]) => {
        const { ui, session } = (window as any).__board;
        const st = session.state;
        const p = ui.draft()[k];
        const e = Object.values(st.units).flatMap((v: any) => v.models).find((m: any) => String(m.id) === eid && m.alive !== false && Number(st.units[u].owner) !== 0) as any;
        return { snapped: ui.fightDrag?.snapped ?? '', p, keys: Object.keys(ui.draft()), e: e ? e.position : null };
      }, [unit, String(sn.i), String(sn.enemy)]);
      const moved = res.p ? Math.hypot(res.p.x - sn.at.x, res.p.y - sn.at.y) / 40 : -1;
      check(res.snapped !== '' && res.keys.length === 1 && moved > 0.3 && moved < 0.5, `row 60: the dragged model ${sn.i}, dropped 0.4" short, snaps into base contact with ${res.snapped} (pulled ${moved.toFixed(2)}" further${sn.oval ? ', oval base' : ''})`);
      await page.screenshot({ path: join(out, `board-55-draft-snap${SFX}.png`), fullPage: true });
    }
    // a legal draft (search from the original positions)
    await page.evaluate(() => (window as any).__board.ui.beginMove(null));
    const dd = await legal(unit, 'pile', '', [20, 30, 40, 60]);
    await page.evaluate((u: string) => { const { ui, session } = (window as any).__board; const action = (window as any).__spec.action; ui.beginMove({ kind: 'pile_in', unitId: u, player: 1, maxInches: 3, notes: [], validate: (d: any) => { const v = session.validate(action(d)); return { valid: v.valid, errors: v.valid ? [] : [v.reason] }; }, action }); }, unit);
    check(dd !== null, `a legal pile-in delta (${JSON.stringify(dd)})`);
    if (dd) {
      await drag(unit, dd[0], dd[1], undefined, true);
      check((await page.locator('#board svg g.ghost.draft').getAttribute('data-valid')) === 'true', 'legal draft: green');
      const n = await page.evaluate(() => (window as any).__drafts.filter((d: any) => d && Object.keys(d).length > 0).length);
      check(n >= 1, `onDraft reported the draft (${n}x)`);
      check((await page.evaluate(() => (window as any).__board.session.history.length)) === h0, 'nothing dispatched while drafting');
      await page.screenshot({ path: join(out, `board-55-draft-legal${SFX}.png`), fullPage: true });
      // the host loads a whole draft (Y5: PileInDialog "Auto Pile In" / "Reset Positions" -> ui.loadMoveDraft)
      const ld = await page.evaluate(() => { const { ui } = (window as any).__board; const d = ui.draft(); ui.loadMoveDraft({}); const empty = Object.keys(ui.draft()).length; const ghost0 = document.querySelectorAll('#board svg g.ghost.draft g.ghost-model').length; const r = ui.loadMoveDraft(d); return { empty, ghost0, ok: r.valid, n: Object.keys(ui.draft()).length, ghost: document.querySelector('#board svg g.ghost.draft')?.getAttribute('data-valid') ?? '' }; });
      check(ld.empty === 0 && ld.ghost0 === 0 && ld.ok && ld.n > 0 && ld.ghost === 'true', `loadMoveDraft: {} resets (no ghosts), the draft loads back valid and green (${ld.n} model(s))`);
      // the host's Confirm: dispatch spec.action(draft)
      await page.evaluate(() => { const { ui } = (window as any).__board; ui.run((window as any).__spec.action(ui.draft())); });
      check((await page.evaluate(() => (window as any).__board.session.history.length)) === h0 + 1, 'confirm dispatched the drafted PILE_IN');
      check((await page.locator('#board').getAttribute('data-move')) === '', 'the move ended (onDraft null)');
    }
  }

  }

  // ================= Phase 5.5: the board inside @w40k/ui-kit's HUD =================
  {
    await page.goto(`${url}?live=movement&kit`);
    await page.waitForSelector('body[data-ready="1"]', { timeout: 60000 });
    const hasK = async (sel: string): Promise<boolean> => (await page.locator(sel).count()) > 0;
    check(await hasK('.uk-hud .uk-board-slot svg.w40k-board'), 'kit: the board draws into hud.boardSlot');
    check(await hasK('.uk-hud [data-uk-tabpane="controls"] #where'), "kit: the board's controls sit in the Controls tab");
    check(!(await hasK('.uk-hud #hud')), "kit: the board's own HUD is off (ui-kit's phase bar / missions instead)");
    // board -> panels: a click on a unit shows it on the ui-kit unit card
    const UNIT = 'U_CUSTODIAN_GUARD_B';
    const pt = await page.evaluate((u: string) => { document.querySelector('.uk-board-slot')!.scrollIntoView({ block: 'start' }); const svg = document.querySelector('.uk-board-slot svg') as SVGSVGElement; const m = (window as any).__board.session.state.units[u].models[0]; const p = new DOMPoint(m.position.x, m.position.y).matrixTransform(((svg.querySelector('g.w40k-rot') as SVGGraphicsElement | null) ?? svg).getScreenCTM()!); return { x: p.x, y: p.y }; }, UNIT);
    await page.mouse.move(pt.x, pt.y);
    await page.mouse.down();
    await page.mouse.up();
    check((await page.evaluate(() => (window as any).__board.ui.selected)) === UNIT, 'kit: board click selects the unit');
    await page.evaluate(() => (window as any).__board.hud.tab('unit'));
    const card = (await page.locator('.uk-hud [data-uk-tabpane="unit"]').textContent()) ?? '';
    check(/Custodian Guard/.test(card), 'kit: the ui-kit unit card follows the board selection');
    // a ui-kit panel action runs on the board session: advance -> decision_required -> ui-kit prompt -> answer
    await page.evaluate(() => (window as any).__board.hud.tab('controls'));
    await page.locator('.uk-hud [data-uk-tabpane="controls"] button[data-action-type="BEGIN_ADVANCE"][data-unit="U_CUSTODIAN_GUARD_B"]').click();
    await page.waitForSelector('.uk-hud .uk-hud-prompt button', { timeout: 10000 });
    const ptxt = (await page.locator('.uk-hud .uk-hud-prompt').textContent()) ?? '';
    check(/Re-roll/i.test(ptxt), `kit: decision_required (command re-roll) shown by the ui-kit prompt ("${ptxt.replace(/\s+/g, ' ').slice(0, 60)}")`);
    await page.screenshot({ path: join(out, `board-55-kit-prompt${SFX}.png`), fullPage: true });
    const h0 = await page.evaluate(() => (window as any).__board.session.history.length);
    await page.locator('.uk-hud .uk-hud-prompt button', { hasText: 'Keep' }).first().click();
    const h1 = await page.evaluate(() => (window as any).__board.session.history.length);
    check(h1 === h0 + 1, 'kit: the prompt answer ran on the board session (history +1)');
    check((await page.locator('.uk-hud .uk-hud-prompt button').count()) === 0, 'kit: prompt closed');
    // panels -> board: highlights
    await page.evaluate(() => (window as any).__board.ui.setHighlights(['U_STOMPA_A']));
    check((await page.locator('.uk-board-slot g.unit.highlight[data-unit="U_STOMPA_A"]').count()) === 1, 'kit: onHighlight -> board highlight');
    await page.screenshot({ path: join(out, `board-55-kit${SFX}.png`), fullPage: true });
  }

  // ================= ui-kit 'board' prompts drive the board's draft mode (pile in, FIGHT #302) =================
  {
    await page.goto(`${url}?live=fight&kit`);
    await page.waitForSelector('body[data-ready="1"]', { timeout: 60000 });
    // the ui-kit raises the pile-in prompt (pendingRequests); pick a unit's board option if it is not active yet
    await page.waitForSelector('.uk-hud .uk-hud-prompt button', { timeout: 10000 });
    if ((await page.evaluate(() => (document.querySelector('.uk-board-slot') as HTMLElement).dataset.move ?? '')) === '') {
      check((await page.locator('.uk-hud .uk-hud-prompt [data-uk-board]').count()) >= 1, 'kit: the ui-kit offers the pile-in board options');
      await page.locator('.uk-hud .uk-hud-prompt [data-uk-board]').first().click();
    }
    const mv = await page.evaluate(() => { const b = document.querySelector('.uk-board-slot') as HTMLElement; return b.dataset.move ?? ''; });
    check(mv === 'pile_in', `kit: the ui-kit's pile-in prompt put the board in draft mode (${mv})`);
    const u = await page.evaluate(() => (window as any).__board.ui.selected);
    const dd = await page.evaluate((unit: string) => {
      const { session, F } = (window as any).__board;
      for (const r of [20, 30, 40]) for (let a = 0; a < 24; a++) { const dx = Math.round(r * Math.cos(a * Math.PI / 12)), dy = Math.round(r * Math.sin(a * Math.PI / 12)); if (session.trial([F.fightMoveAction(session.state, 'PILE_IN', unit, dx, dy)]).valid) return [dx, dy]; }
      return null;
    }, u);
    check(dd !== null, `kit: a legal pile-in for ${u} (${JSON.stringify(dd)})`);
    if (dd) {
      const h0 = await page.evaluate(() => (window as any).__board.session.history.length);
      const pts = await page.evaluate(([unit, dx, dy]: [string, number, number]) => { const svg = document.querySelector('.uk-board-slot svg') as SVGSVGElement; const m = (window as any).__board.session.state.units[unit].models.find((q: any) => q.alive !== false); const a = new DOMPoint(m.position.x, m.position.y).matrixTransform(((svg.querySelector('g.w40k-rot') as SVGGraphicsElement | null) ?? svg).getScreenCTM()!); const b = new DOMPoint(m.position.x + dx, m.position.y + dy).matrixTransform(((svg.querySelector('g.w40k-rot') as SVGGraphicsElement | null) ?? svg).getScreenCTM()!); return [a.x, a.y, b.x, b.y]; }, [u, dd[0], dd[1]]);
      await page.mouse.move(pts[0], pts[1]);
      await page.mouse.down();
      await page.mouse.move(pts[2], pts[3], { steps: 8 });
      await page.mouse.up();
      check((await page.locator('.uk-board-slot svg g.ghost.draft').getAttribute('data-valid')) === 'true', 'kit: drafted pile-in is green');
      await page.screenshot({ path: join(out, `board-55-kit-board-prompt${SFX}.png`), fullPage: true });
      const confirm = page.locator('.uk-hud .uk-hud-prompt [data-uk-submit="board"]').first();
      check((await confirm.count()) === 1 && (await confirm.getAttribute('disabled')) === null, 'kit: the ui-kit enables Confirm move for the valid draft (hud.setDraft)');
      await confirm.click();
      check((await page.evaluate(() => (window as any).__board.session.history.length)) === h0 + 1, 'kit: Confirm dispatched the drafted PILE_IN on the board session');
    }
  }

  // Phase 5: Taktikal Know-wotz split (Z1's ORK11E_SPLIT_UNIT) — DeploymentController._maybe_offer_combat_squad_split:
  // starting to deploy the 10-model Kommandos asks "Split Unit?" (Split / Deploy as 10). A new game, P2 = the
  // orks_taktikal army; setup (not under test): formations, roll-off, the units deployed before the Kommandos' turn
  // go to reserves (or the first legal spot).
  {
    await page.goto(`${url}?setup`);
    await page.waitForSelector('body[data-ready="1"]', { timeout: 60000 });
    await page.locator('#p2-army').selectOption('orks_taktikal');
    await page.locator('#start').click();
    await page.waitForSelector('body[data-game="1"]', { timeout: 30000 });
    const setup = await page.evaluate(() => {
      const { ui, session } = (window as any).__board;
      const kommandos = (): string => Object.keys(session.state.units).find((id) => /kommandos/i.test(String(session.state.units[id].meta?.name ?? '')) && session.state.units[id].models.length === 10) ?? '';
      const K = kommandos();
      for (let i = 0; i < 120; i++) {
        const av = ui.available().actions;
        if (av.some((a: any) => a.type === 'DEPLOY_UNIT' && a.unit_id === K)) return { ok: true, K, steps: i };
        const c = av.find((a: any) => a.type === 'CONFIRM_FORMATIONS');
        if (c) {
          if (session.validate(c).valid && ui.run(c)) continue;
          const w = av.filter((a: any) => a.type === 'DESIGNATE_WARLORD').find((a: any) => session.trial([a, c]).valid);
          if (w) { ui.run(w); ui.run(c); continue; }
        }
        const t = ['ROLL_OFF_DEPLOYMENT', 'CHOOSE_DEPLOYMENT'].map((x) => av.find((a: any) => a.type === x)).find(Boolean);
        if (t) { ui.run(t); continue; }
        const d = av.find((a: any) => a.type === 'DEPLOY_UNIT');
        if (d) {
          const u = String(d.unit_id);
          if (['strategic_reserves', 'deep_strike'].some((r) => session.validate({ type: 'PLACE_IN_RESERVES', unit_id: u, reserve_type: r }).valid && ui.run({ type: 'PLACE_IN_RESERVES', unit_id: u, reserve_type: r }))) continue;
          ui.startPlacing(u);
          let placed = false;
          for (let y = 2; y < 58 && !placed; y += 1.5) for (let x = 2; x < 42 && !placed; x += 1.5) if (ui.placementVerdict(x * 40, y * 40).valid) placed = ui.placeAt(x * 40, y * 40).valid;
          if (placed) continue;
        }
        const n = av.find((a: any) => /^END_|^CONFIRM_/.test(String(a.type)));
        if (n && ui.run(n)) continue;
        return { ok: false, K, av: av.map((a: any) => a.type).slice(0, 12) };
      }
      return { ok: false, K };
    });
    check(setup.ok === true, `setup: a new game with orks_taktikal reaches the Kommandos' deployment (${JSON.stringify(setup)})`);
    const K = String(setup.K);
    await page.locator(`#offboard-units button[data-unit="${K}"]`).click();
    const sp = page.locator('#split-unit');
    check((await sp.count()) === 1 && ((await sp.textContent()) ?? '').includes('can be split into two 5-model squads (Combat Squads / Taktikal Know-wotz).') && (await page.locator('#split-yes').textContent()) === 'Split' && (await page.locator('#split-no').textContent()) === 'Deploy as 10' && (await page.locator('#place').count()) === 0,
      'starting to deploy the 10 Kommandos: "Split Unit?" — Split / Deploy as 10 (no placement yet)');
    await page.screenshot({ path: join(out, `board-p5-ork-split${SFX}.png`), fullPage: true });
    await page.locator('#split-yes').click();
    const after = await page.evaluate((k: string) => {
      const s = (window as any).__board.session;
      const h = s.history;
      const u = s.state.units;
      return { last: h[h.length - 1].action, a: u[k]?.models?.length, b: u[`${k}_SPLIT`]?.models?.length, na: u[k]?.meta?.display_name, nb: u[`${k}_SPLIT`]?.meta?.display_name, sel: (window as any).__board.ui.selected };
    }, K);
    check(after.last.type === 'ORK11E_SPLIT_UNIT' && after.last.unit_id === K && after.a === 5 && after.b === 5 && /Bomb Squig/.test(String(after.na)) && /Found 'Em!/.test(String(after.nb)) && after.sel === '',
      `Split: ORK11E_SPLIT_UNIT — ${after.na} (5) + ${after.nb} (5); back to the unit list`);
    await page.locator(`#offboard-units button[data-unit="${K}"]`).click();
    check((await page.locator('#split-unit').count()) === 0 && (await page.locator('#place').count()) === 1, 'a split half deploys normally (no second offer)');
    // parity #11 (row 51): the Kommandos have Infiltrators — placing them shows the line they may not cross (Godot
    // DeploymentController._show_infiltrator_exclusion :3394-3407, InfiltratorExclusionVisual.gd): P1's deployment zone
    // grown by 8" (11e), square joins, the table-edge sides left out, labelled "9\" exclusion" (GODOT DEFECT Z3-5).
    await page.locator('#place').click();
    const il = await page.evaluate(() => { const g = document.querySelector('#board svg g.infiltrator-line'); return { on: !!g, edges: Number(g?.getAttribute('data-edges') ?? 0), label: g?.querySelector('g.infiltrator-label text')?.textContent, stroke: g?.querySelector('line.dash')?.getAttribute('stroke'), underUnits: !!g && (g.compareDocumentPosition(document.querySelector('#board svg g.units')!) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0 }; });
    check(il.on && il.edges > 0 && il.label === '9" exclusion' && il.stroke === 'rgb(230,51,51)' && il.underUnits, `parity #11: placing Infiltrators draws the enemy-zone exclusion line (${il.edges} edges, "${il.label}")`);
    await page.screenshot({ path: join(out, `board-parity-11-infiltrator-line${SFX}.png`), fullPage: true });
    await page.locator('#deploy button[data-ui="cancel-place"]').click();
    // GODOT DEFECT Z3-5 fixed (a game whose rules profile plays it fixed, as every new web game does): the same line,
    // labelled with the distance it is drawn at, 8" at 11e
    await page.evaluate(() => {
      const st = (window as any).__board.session.state;
      st.meta.rules_profile = { fixed: [...new Set([...(st.meta.rules_profile?.fixed ?? []), 'Z3-5'])].sort() };
    });
    await page.locator('#place').click();
    const il2 = await page.evaluate(() => { const g = document.querySelector('#board svg g.infiltrator-line'); return { on: !!g, edges: Number(g?.getAttribute('data-edges') ?? 0), label: g?.querySelector('g.infiltrator-label text')?.textContent }; });
    check(il2.on && il2.edges === il.edges && il2.label === '8" exclusion', `Z3-5 fixed: the Infiltrators line is labelled with its 11e distance ("${il2.label}", ${il2.edges} edges)`);
    await page.screenshot({ path: join(out, `w13-z3-5-infiltrator-label-8in${SFX}.png`), fullPage: true });
    await page.locator('#deploy button[data-ui="cancel-place"]').click();
  }

  // parity #11 (MA-15): a unit with more than one model profile (Stormboyz: Boss Nob + Stormboy) opens the model-type
  // picker (DeploymentController.setup_model_type_picker); placement waits for a pick, then goes on by type
  {
    await page.goto(`${url}?save=mirror_orks_2000_predeploy&auto=0`);
    await page.waitForSelector('body[data-ready="1"]', { timeout: 60000 });
    const U = 'U_STORMBOYZ_A';
    const toScreen = (x: number, y: number) => page.evaluate(([bx, by]: [number, number]) => { document.querySelector('#board')!.scrollIntoView({ block: 'start' }); const svg = document.querySelector('#board svg') as SVGSVGElement; const p = new DOMPoint(bx, by).matrixTransform(((svg.querySelector('g.w40k-rot') as SVGGraphicsElement | null) ?? svg).getScreenCTM()!); return { x: p.x, y: p.y }; }, [x, y] as [number, number]);
    const spots = await page.evaluate((u: string) => {
      const { session } = (window as any).__board;
      const st = session.state;
      const ms = st.units[u].models;
      const step = (Number(ms[0].base_mm) / 25.4) * 40 + 40;
      const one = (i: number, p: any): boolean => session.validate({ type: 'DEPLOY_UNIT', unit_id: u, model_positions: ms.map((_m: any, j: number) => (j === i ? p : null)), model_rotations: ms.map(() => 0) }).valid;
      for (let y = 80; y < 2360; y += 20) for (let x = 80; x < 1500; x += 20) {
        const c = ms.map((_m: any, i: number) => ({ x: x + i * step, y }));
        if (c.every((p: any, i: number) => one(i, p))) return c;
      }
      return null;
    }, U);
    check(spots !== null, `MA-15: legal spots for ${U}`);
    if (spots) {
      const dd = () => page.evaluate(() => { const g = document.querySelector('#board svg g.deploy-draft'); return { valid: g?.getAttribute('data-valid') ?? null, placed: Number(g?.getAttribute('data-placed') ?? -1), ghosts: g?.querySelectorAll('g.draft-ghosts g.ghost-model').length ?? 0, types: [...document.querySelectorAll('#deploy-types button')].map((b) => `${b.textContent}${b.getAttribute('aria-pressed') === 'true' ? '*' : ''}${(b as HTMLButtonElement).disabled ? '!' : ''}`), hint: document.querySelector('#deploy-models')?.textContent ?? '' }; });
      const click = async (x: number, y: number): Promise<void> => {
        const q = await toScreen(x, y);
        await page.mouse.move(q.x, q.y, { steps: 3 });
        for (let k = 0; k < 40 && (await dd()).valid !== 'true'; k++) await new Promise((r) => setTimeout(r, 50));
        await page.mouse.down();
        await page.mouse.up();
      };
      await page.locator(`#offboard-units button[data-unit="${U}"]`).click();
      await page.locator('#place').click();
      const q0 = await toScreen(spots[1].x, spots[1].y);
      await page.mouse.move(q0.x, q0.y, { steps: 3 });
      let d = await dd();
      check(d.types.join('|') === 'Boss Nob 0/1|Stormboy 0/4' && d.ghosts === 0 && /pick which models/.test(d.hint), `MA-15: the picker [${d.types.join(' | ')}], no ghost until a pick`);
      await page.locator('#deploy-types button[data-type="stormboy"]').click();
      for (let i = 1; i < spots.length; i++) await click(spots[i].x, spots[i].y);
      d = await dd();
      check(d.placed === 4 && d.types.join('|') === 'Boss Nob 0/1*|Stormboy 4/4!', `MA-15: the Stormboyz down, the Boss Nob picked by itself (${d.types.join(' | ')})`);
      await page.screenshot({ path: join(out, `board-parity-11-deploy-model-types${SFX}.png`), fullPage: true });
      await click(spots[0].x, spots[0].y);
      const h0 = await page.evaluate(() => (window as any).__board.session.history.length);
      await page.locator('#deploy-confirm').click();
      const res = await page.evaluate(([u, h]: [string, number]) => { const s = (window as any).__board.session; const a = s.history.slice(h).map((x: any) => x.action); return { types: a.map((x: any) => x.type), status: s.state.units[u].status, pos: s.state.units[u].models.map((m: any) => m.position && [Math.round(m.position.x), Math.round(m.position.y)]) }; }, [U, h0] as [string, number]);
      check(res.types[0] === 'DEPLOY_UNIT' && res.status === 2 && JSON.stringify(res.pos) === JSON.stringify(spots.map((p: any) => [Math.round(p.x), Math.round(p.y)])), `MA-15: Confirm deploys every model where it was clicked (${res.types.join(',')})`);
      // gap-sweep row 65 (Main T5-UX10 _on_deployment_side_changed -> focus_on_deployment_zone): the deploying side is
      // now P2, so the camera zooms to P2's zone (its bounding box with 20% padding, centred)
      await new Promise((r) => setTimeout(r, 150));
      const cam = () => page.evaluate(() => {
        const b = document.querySelector('#board') as HTMLElement;
        const vb = (b.querySelector('svg')?.getAttribute('viewBox') ?? '').split(/\s+/).map(Number);
        const st = (window as any).__board.session.state;
        const z = st.board.deployment_zones.find((q: any) => q.player === 2).poly.map((q: any) => ({ x: q.x * 40, y: q.y * 40 }));
        const zb = { x: (Math.max(...z.map((q: any) => q.x)) + Math.min(...z.map((q: any) => q.x))) / 2, y: (Math.max(...z.map((q: any) => q.y)) + Math.min(...z.map((q: any) => q.y))) / 2 };
        // the viewBox is in view coordinates: a turned board (--rot) maps the board point through the w40k-rot group
        const m = (b.querySelector('svg g.w40k-rot') as SVGGraphicsElement | null)?.transform.baseVal.consolidate()?.matrix;
        const zc = m ? (({ x, y }) => ({ x, y }))(new DOMPoint(zb.x, zb.y).matrixTransform(m)) : zb;
        return { focus: b.dataset.focusZone ?? '', zoom: Number(b.dataset.zoom ?? 1), brief: b.dataset.briefPan ?? '', vb, zc, active: Number(st.meta.active_player), toast: (document.getElementById('board-toast') as HTMLElement | null)?.hidden === false ? document.getElementById('board-toast')!.textContent : '' };
      });
      const c1 = await cam();
      const inView = (p: { x: number; y: number }, vb: number[]) => p.x >= vb[0] && p.x <= vb[0] + vb[2] && p.y >= vb[1] && p.y <= vb[1] + vb[3];
      /** Board points in view coordinates (the viewBox's): through the w40k-rot group on a turned board (--rot), else as is. */
      const toView = (ps: Array<{ x: number; y: number }>): Promise<Array<{ x: number; y: number }>> => page.evaluate((qs: Array<{ x: number; y: number }>) => {
        const m = (document.querySelector('#board svg g.w40k-rot') as SVGGraphicsElement | null)?.transform.baseVal.consolidate()?.matrix;
        return qs.map((q) => (m ? (({ x, y }) => ({ x, y }))(new DOMPoint(q.x, q.y).matrixTransform(m)) : q));
      }, ps);
      // (this map's zones are as wide as the board: in the portrait frame the fit view already holds the width, so the
      // focus zooms no further and pans (a phone) to centre the zone; Godot's landscape window zooms to 0.75)
      check(c1.active === 2 && c1.focus === '2' && inView(c1.zc, c1.vb), `row 65: the side change to P2 focuses P2's deployment zone (zoom ${c1.zoom}, view ${c1.vb.map(Math.round).join(' ')}, zone centre ${Math.round(c1.zc.x)},${Math.round(c1.zc.y)})`);
      // TEST SETUP (the zoom math on a zone smaller than the view): P2's zone made a 12" x 12" square in a corner, then
      // focused through the public call the side change uses -> zoomed in, the square's corners all in view
      const sq = await page.evaluate(() => {
        const { ui, session } = (window as any).__board;
        const z = session.state.board.deployment_zones.find((q: any) => q.player === 2);
        const keep = z.poly;
        z.poly = [{ x: 30, y: 46 }, { x: 42, y: 46 }, { x: 42, y: 58 }, { x: 30, y: 58 }];
        const ok = ui.focusDeploymentZone(2);
        const b = document.querySelector('#board') as HTMLElement;
        const vb = (b.querySelector('svg')?.getAttribute('viewBox') ?? '').split(/\s+/).map(Number);
        z.poly = keep;
        return { ok, zoom: Number(b.dataset.zoom ?? 1), vb };
      });
      const corners = await toView([[1200, 1840], [1680, 1840], [1680, 2320], [1200, 2320]].map(([x, y]) => ({ x, y })));
      check(sq.ok && sq.zoom > 1.5 && corners.every((p) => inView(p, sq.vb)), `row 65 (test setup: a 12" zone): the focus zooms in to fit it (zoom ${sq.zoom}, view ${sq.vb.map(Math.round).join(' ')})`);
      await page.screenshot({ path: join(out, `board-row65-focus-zone${SFX}.png`), fullPage: true });
      await page.evaluate(() => (window as any).__board.ui.fitBoard());
      // P2-40: an AI seat's DEPLOY_UNIT -> "<unit> deployed" (3 s) and the camera pans there, then returns (1.5 s hold)
      const p2 = await page.evaluate(() => {
        const { ui, session } = (window as any).__board;
        ui.aiSeats = [2];
        const st = session.state;
        const ids = ui.available().actions.filter((a: any) => a.type === 'DEPLOY_UNIT').map((a: any) => String(a.unit_id));
        for (const u of ids) {
          const ms = st.units[u].models;
          if (ms.length > 3) continue;
          const step = (Number(ms[0].base_mm ?? 32) / 25.4) * 40 + 40;
          for (let y = 80; y < 2360; y += 40) for (let x = 80; x < 1700; x += 40) {
            const a = { type: 'DEPLOY_UNIT', unit_id: u, model_positions: ms.map((_m: any, i: number) => ({ x: x + i * step, y })), model_rotations: ms.map(() => 0) };
            if (session.validate(a).valid) return { u, name: String(st.units[u].meta?.name ?? u), a };
          }
        }
        return null;
      });
      check(p2 !== null, `row 65: a P2 unit with a legal set-up (${p2?.u})`);
      if (p2) {
        const z0 = (await cam()).zoom;
        await page.evaluate((a: any) => (window as any).__board.ui.run(a), p2.a);
        await new Promise((r) => setTimeout(r, 150));
        const c2 = await cam();
        const pos = { x: p2.a.model_positions[0].x, y: p2.a.model_positions[0].y };
        check(c2.toast === `${p2.name} deployed` && c2.brief === `${Math.round(pos.x)},${Math.round(pos.y)}` && inView((await toView([pos]))[0], c2.vb), `row 65: the AI seat's deploy toasts "${c2.toast}" and the camera pans to it (${c2.brief})`);
        await page.screenshot({ path: join(out, `board-row65-opponent-deployed${SFX}.png`), fullPage: true });
        await new Promise((r) => setTimeout(r, 2200));
        const c3 = await cam();
        // the hold returns to the camera it started from: the deploy also changed sides, so that is the new side's zone
        // focus (same zoom as the fit at rot 0; a turned board zooms the landscape view in to it)
        const zf = c3.focus === String(c3.active) ? await page.evaluate((pl: number) => { (window as any).__board.ui.focusDeploymentZone(pl); return Number((document.querySelector('#board') as HTMLElement).dataset.zoom ?? 1); }, c3.active) : z0;
        check(c3.brief === '' && Math.abs(c3.zoom - zf) < 0.01, `row 65: after the hold the camera returns (zoom ${c3.zoom} == ${zf}; before the deploy ${z0})`);
      }
    }
  }

  // parity #11 (combined set-up): an Attached unit is set up as one (DeploymentController.setup_placement_models, 11e 24.10):
  // Godot save bw_load_deploy_pretrigger, P2's Lootas Alpha lead by Big Mek Beta; the model-type picker (MA-19) waits for
  // a pick, the Big Mek is placed by hand, then the Lootas; Confirm Deploy -> ONE COMPOSITE_DEPLOY (combined_char_data)
  {
    await page.goto(`${url}?save=bw_load_deploy_pretrigger&auto=0`);
    await page.waitForSelector('body[data-ready="1"]', { timeout: 60000 });
    const toScreen = (x: number, y: number) => page.evaluate(([bx, by]: [number, number]) => { document.querySelector('#board')!.scrollIntoView({ block: 'start' }); const svg = document.querySelector('#board svg') as SVGSVGElement; const p = new DOMPoint(bx, by).matrixTransform(((svg.querySelector('g.w40k-rot') as SVGGraphicsElement | null) ?? svg).getScreenCTM()!); return { x: p.x, y: p.y }; }, [x, y] as [number, number]);
    // TEST SETUP to reach P2: P1 puts one unit down whole (BoardUI.placeAt)
    const p1 = await page.evaluate(() => {
      const { ui } = (window as any).__board;
      const u = ui.available().actions.find((a: any) => a.type === 'DEPLOY_UNIT')?.unit_id;
      if (!u) return 'no P1 unit';
      ui.startPlacing(String(u));
      for (let y = 2; y < 58; y += 1) for (let x = 2; x < 42; x += 1) if (ui.placementVerdict(x * 40, y * 40).valid) return ui.placeAt(x * 40, y * 40).valid ? '' : 'refused';
      return 'no spot';
    });
    check(p1 === '', `combined set-up: P1's unit down first (test setup) ${p1}`);
    const U = 'U_LOOTAS_A';
    const C = 'U_BIG_MEK_B';
    const pm = await page.evaluate(([u, c]: [string, string]) => {
      const { session } = (window as any).__board;
      const st = session.state;
      const n = st.units[u].models.length;
      const step = (Number(st.units[u].models[0].base_mm) / 25.4) * 40 + 40;
      const poly = st.board.deployment_zones.find((z: any) => z.player === 2).poly;
      const cx = (poly.reduce((t: number, q: any) => t + q.x, 0) / poly.length) * 40;
      const cy = (poly.reduce((t: number, q: any) => t + q.y, 0) / poly.length) * 40;
      const one = (unit: string, i: number, p: any): boolean => { const ms = st.units[unit].models; return session.validate({ type: 'DEPLOY_UNIT', unit_id: unit, model_positions: ms.map((_m: any, j: number) => (j === i ? p : null)), model_rotations: ms.map(() => 0) }).valid; };
      const cands: any[] = [];
      for (let y = 80; y < 2360; y += 20) for (let x = 80; x < 1700; x += 20) cands.push({ x, y });
      cands.sort((a, b) => Math.hypot(a.x + 2 * step - cx, a.y + step - cy) - Math.hypot(b.x + 2 * step - cx, b.y + step - cy));
      for (const { x, y } of cands) {
        const spots = Array.from({ length: n + 1 }, (_v, i) => ({ x: x + (i % 5) * step, y: y + Math.floor(i / 5) * step }));
        if (one(c, 0, spots[0]) && spots.slice(1).every((p, i) => one(u, i, p))) return { n, spots, active: st.meta.active_player };
      }
      return { n, spots: null as any, active: st.meta.active_player };
    }, [U, C] as [string, string]);
    check(pm.active === 2 && !!pm.spots, `combined set-up: P2 to deploy; legal spots for the Big Mek + ${pm.n} Lootas`);
    if (pm.spots) {
      const draft = () => page.evaluate(() => { const g = document.querySelector('#board svg g.deploy-draft'); return { placed: Number(g?.getAttribute('data-placed') ?? -1), valid: g?.getAttribute('data-valid') ?? null, ghosts: g?.querySelectorAll('g.draft-ghosts g.ghost-model').length ?? 0, types: [...document.querySelectorAll('#deploy-types button')].map((b) => `${b.textContent}${b.getAttribute('aria-pressed') === 'true' ? '*' : ''}${(b as HTMLButtonElement).disabled ? '!' : ''}`) }; });
      const click = async (x: number, y: number): Promise<void> => {
        const q = await toScreen(x, y);
        await page.mouse.move(q.x, q.y, { steps: 3 });
        for (let k = 0; k < 40 && (await draft()).valid !== 'true'; k++) await new Promise((r) => setTimeout(r, 50));
        await page.mouse.down();
        await page.mouse.up();
      };
      await page.locator(`#offboard-units button[data-unit="${U}"]`).click();
      await page.locator('#place').click();
      const q0 = await toScreen(pm.spots[0].x, pm.spots[0].y);
      await page.mouse.move(q0.x, q0.y, { steps: 3 });
      let d = await draft();
      check(d.types.length === 2 && /^Lootas.* 0\/\d+$/.test(d.types[0]) && /^Big Mek.* 0\/1$/.test(d.types[1]) && d.ghosts === 0, `combined set-up: the picker [${d.types.join(' | ')}], no ghost until a pick`);
      await page.locator(`#deploy-types button[data-type="char_${C}"]`).click();
      await click(pm.spots[0].x, pm.spots[0].y);
      d = await draft();
      check(d.placed === 1 && d.types[1].endsWith('1/1!') && d.types[0].endsWith('*'), `combined set-up: the Big Mek placed by hand, the Lootas picked next (${d.types.join(' | ')})`);
      await page.screenshot({ path: join(out, `board-parity-11-deploy-combined${SFX}.png`), fullPage: true });
      for (let i = 1; i <= pm.n; i++) await click(pm.spots[i].x, pm.spots[i].y);
      const h0 = await page.evaluate(() => (window as any).__board.session.history.length);
      await page.locator('#deploy-confirm').click();
      const res = await page.evaluate(([u, c, h]: [string, string, number]) => { const s = (window as any).__board.session; const a = s.history.slice(h).map((x: any) => x.action); const r = (m: any) => m.position && [Math.round(m.position.x), Math.round(m.position.y)]; return { types: a.map((x: any) => x.type), cd: a[0]?.combined_char_data ?? null, us: s.state.units[u].status, cs: s.state.units[c].status, cpos: r(s.state.units[c].models[0]), upos: s.state.units[u].models.map(r) }; }, [U, C, h0] as [string, string, number]);
      const want = pm.spots.map((p: any) => [Math.round(p.x), Math.round(p.y)]);
      check(res.types[0] === 'COMPOSITE_DEPLOY' && !!res.cd?.[C] && res.us === 2 && res.cs === 2 && JSON.stringify(res.cpos) === JSON.stringify(want[0]) && JSON.stringify(res.upos) === JSON.stringify(want.slice(1)), `combined set-up: ONE COMPOSITE_DEPLOY; the Big Mek and the Lootas stand where they were clicked (${res.types.join(',')})`);
    }
  }

  // ================= Phase 5.4: game setup + save / load =================
  {
    const go = async (q: string): Promise<void> => {
      await page.goto(`${url}?${q}`);
      await page.waitForSelector('body[data-ready="1"]', { timeout: 60000 });
    };
    const hasS = async (sel: string): Promise<boolean> => (await page.locator(sel).count()) > 0;
    const pressS = async (type: string): Promise<void> => page.locator(`#panel button[data-action-type="${type}"]`).first().click();
    const where = async (): Promise<string> => (await page.locator('#where').textContent()) ?? '';
    // click a unit's token on the board (its first alive model), as a player does
    const clickS = async (unit: string): Promise<void> => {
      const p = await page.evaluate((u: string) => {
        document.querySelector('#board')!.scrollIntoView({ block: 'start' });
        const svg = document.querySelector('#board svg') as SVGSVGElement;
        const m = (window as any).__board.session.state.units[u].models.find((q: any) => q.alive !== false);
        const q = new DOMPoint(m.position.x, m.position.y).matrixTransform(((svg.querySelector('g.w40k-rot') as SVGGraphicsElement | null) ?? svg).getScreenCTM()!);
        return { x: q.x, y: q.y };
      }, unit);
      await page.mouse.move(p.x, p.y);
      await page.mouse.down();
      await page.mouse.up();
    };
    await go('setup');
    check((await page.locator('#p1-army option').count()) >= 10, `army lists from 40k/armies (${await page.locator('#p1-army option').count()})`);
    check((await page.locator('#p1-disp option').count()) === 5, 'five Force Dispositions');
    check((await page.locator('#layout option').count()) >= 3, 'terrain layouts for the disposition pairing');
    await page.screenshot({ path: join(out, `board-54-setup-form${SFX}.png`), fullPage: true });
    await page.locator('#start').click();
    await page.waitForSelector('body[data-game="1"]', { timeout: 30000 });
    check((await where()).includes('FORMATIONS'), `game started in FORMATIONS (${await where()})`);
    check((await page.locator('#board svg circle.objective').count()) === 5, 'objectives placed for the deployment (initialize_mission)');
    check(await hasS('#offboard-units button'), 'units (off the board) listed with their formation actions');

    // FORMATIONS: P1 confirms; P2 must make Ghazghkull its Warlord first (the engine says so)
    let warlordRefusal = '';
    for (let i = 0; i < 6 && (await where()).includes('FORMATIONS'); i++) {
      await pressS('CONFIRM_FORMATIONS');
      const err = (await hasS('#error')) ? ((await page.locator('#error').textContent()) ?? '') : '';
      if (err) {
        warlordRefusal = err;
        const unit = await page.evaluate(() => { const { ui, session } = (window as any).__board; const w = ui.available().actions.filter((a: any) => a.type === 'DESIGNATE_WARLORD'); const c = ui.available().actions.find((a: any) => a.type === 'CONFIRM_FORMATIONS'); const ok = w.find((a: any) => session.trial([a, c]).valid); return ok ? String(ok.unit_id) : ''; });
        await page.locator(`#offboard-units button[data-unit="${unit}"]`).click();
        await page.locator(`#panel button[data-action-type="DESIGNATE_WARLORD"][data-unit="${unit}"]`).click();
      }
    }
    check(/Warlord/.test(warlordRefusal), `CONFIRM_FORMATIONS refused with the engine reason ("${warlordRefusal.slice(0, 80)}"), fixed via DESIGNATE_WARLORD`);
    // roll-off for deployment
    for (let i = 0; i < 6 && (await hasS('#panel button[data-action-type="ROLL_OFF_DEPLOYMENT"]')); i++) await pressS('ROLL_OFF_DEPLOYMENT');
    check(await hasS('#dice .roll[data-type="ROLL_OFF_DEPLOYMENT"]'), 'deployment roll-off shown');
    if (await hasS('#panel button[data-action-type="CHOOSE_DEPLOYMENT"]')) await pressS('CHOOSE_DEPLOYMENT');
    check((await where()).includes('DEPLOYMENT'), `DEPLOYMENT (${await where()})`);

    // deployment by pointer placement (engine-validated), reserves when nothing fits
    const toScreen = (x: number, y: number) => page.evaluate(([bx, by]: [number, number]) => { document.querySelector('#board')!.scrollIntoView({ block: 'start' }); const svg = document.querySelector('#board svg') as SVGSVGElement; const p = new DOMPoint(bx, by).matrixTransform(((svg.querySelector('g.w40k-rot') as SVGGraphicsElement | null) ?? svg).getScreenCTM()!); return { x: p.x, y: p.y }; }, [x, y]);
    // parity #11 (rows 46/49/50): per-model deployment (DeploymentController formation_mode SINGLE: a click per model into
    // temp_positions, Q / E rotate, Ctrl+Z undo, Confirm Deploy -> one DEPLOY_UNIT), with the coherency helpers: the dashed
    // line to the nearest placed model (GhostVisual._draw_coherency_line :176-213), its distance (DeploymentController
    // :1535-1608) and the 2" circles (CoherencyCircleVisual.gd:47-77)
    {
      const pm = await page.evaluate(() => {
        const { ui, session } = (window as any).__board;
        const st = session.state;
        const ids: string[] = ui.available().actions.filter((a: any) => a.type === 'DEPLOY_UNIT').map((a: any) => String(a.unit_id));
        const U = ids.filter((u) => st.units[u].models.length >= 3 && st.units[u].models.length <= 10 && (st.units[u].models[0].base_type ?? 'circular') === 'circular').sort((a, b) => st.units[a].models.length - st.units[b].models.length)[0];
        if (!U) return null;
        const ms = st.units[U].models;
        const step = (Number(ms[0].base_mm) / 25.4) * 40 + 40;
        const one = (i: number, p: { x: number; y: number }): boolean => session.validate({ type: 'DEPLOY_UNIT', unit_id: U, model_positions: ms.map((_m: any, j: number) => (j === i ? p : null)), model_rotations: ms.map(() => 0) }).valid;
        // nearest the middle of the zone first (a readable screenshot)
        const poly = st.board.deployment_zones.find((z: any) => z.player === st.units[U].owner).poly;
        const cx = (poly.reduce((t: number, q: any) => t + q.x, 0) / poly.length) * 40;
        const cy = (poly.reduce((t: number, q: any) => t + q.y, 0) / poly.length) * 40;
        const cands: Array<{ x: number; y: number }> = [];
        for (let y = 80; y < 2360; y += 20) for (let x = 80; x < 1700; x += 20) cands.push({ x, y });
        cands.sort((a, b) => Math.hypot(a.x + 2 * step - cx, a.y - cy) - Math.hypot(b.x + 2 * step - cx, b.y - cy));
        for (const { x, y } of cands) {
          const spots = ms.map((_m: any, i: number) => ({ x: x + (i % 5) * step, y: y + Math.floor(i / 5) * step }));
          if (spots.every((p: any, i: number) => one(i, p))) return { U, spots, step, n: ms.length, name: String(st.units[U].meta?.name ?? U) };
        }
        return { U, spots: null, step, n: ms.length, name: '' };
      });
      check(!!pm?.spots, `per-model deployment: a unit and a row of legal spots 1" apart (${pm?.U} ×${pm?.n})`);
      if (pm?.spots) {
        const { U, spots, n } = pm;
        const draft = () => page.evaluate(() => { const g = document.querySelector('#board svg g.deploy-draft'); return { on: !!g, mode: g?.getAttribute('data-mode'), placed: Number(g?.getAttribute('data-placed') ?? -1), valid: g?.getAttribute('data-valid'), ghost: g?.querySelector('g.draft-ghosts g.ghost-model')?.getAttribute('transform') ?? '', line: g?.querySelector('line.coherency-line')?.getAttribute('data-in-range') ?? null, lineStroke: g?.querySelector('line.coherency-line')?.getAttribute('stroke') ?? '', label: g?.querySelector('g.coherency-distance text:last-child')?.textContent ?? null, labelIn: g?.querySelector('g.coherency-distance')?.getAttribute('data-in-range') ?? null, circles: [...(g?.querySelectorAll('g.coherency-circle') ?? [])].map((c) => c.getAttribute('data-in-range')), models: document.querySelector('#deploy-models')?.textContent ?? '' }; });
        const hover = async (x: number, y: number, want: (d: Awaited<ReturnType<typeof draft>>) => boolean): Promise<Awaited<ReturnType<typeof draft>>> => {
          const q = await toScreen(x, y);
          await page.mouse.move(q.x, q.y, { steps: 3 });
          let d = await draft();
          for (let k = 0; k < 40 && !want(d); k++) { await new Promise((r) => setTimeout(r, 50)); d = await draft(); }
          return d;
        };
        const click = async (x: number, y: number): Promise<void> => {
          await hover(x, y, (d) => d.valid === 'true');
          await page.mouse.down();
          await page.mouse.up();
        };
        await page.locator(`#offboard-units button[data-unit="${U}"]`).click();
        await page.locator('#place').click();
        const modes = await page.locator('#deploy-formation button[data-ui="deploy-mode"]').allTextContents();
        check(modes.join('|') === 'Single|Spread (2")|Tight' && (await page.locator('#deploy-formation button[aria-pressed="true"]').textContent()) === 'Single', `"Deploy Formation:" Single | Spread (2") | Tight with Single on (Main._setup_formation_ui) (${modes.join('|')})`);
        let d = await hover(spots[0].x, spots[0].y, (x) => x.valid === 'true');
        check(d.on && d.mode === 'SINGLE' && d.placed === 0 && d.valid === 'true' && /Models: 0\/\d+/.test(d.models), `Single: one green ghost model at the pointer, "Models: 0/${n}" (${d.models.trim().slice(0, 60)})`);
        const deg = (t: string): number => Number(/rotate\(([-\d.]+)\)/.exec(t)?.[1] ?? NaN);
        const r0 = deg(d.ghost);
        await page.keyboard.press('e');
        d = await hover(spots[0].x + 1, spots[0].y, (x) => deg(x.ghost) !== r0);
        check(Math.abs(deg(d.ghost) - r0 - 15) < 0.01, `E turns the ghost 15° (${r0} -> ${deg(d.ghost)}; the default faces the enemy zone)`);
        await page.keyboard.press('q');
        // the on-screen ⟳ / ⟲ do the same (a phone has no Q / E)
        await page.locator('#deploy-rotate-right').click();
        d = await hover(spots[0].x + 2, spots[0].y, (x) => Math.abs(deg(x.ghost) - r0 - 15) < 0.01);
        check(Math.abs(deg(d.ghost) - r0 - 15) < 0.01 && (await page.locator('#deploy-rotate-left').textContent()) === '⟲ 15°', `the ⟳ button turns the ghost 15° too (${r0} -> ${deg(d.ghost)})`);
        await page.locator('#deploy-rotate-left').click();
        await click(spots[0].x, spots[0].y);
        d = await draft();
        check(d.placed === 1 && (await page.locator('#deploy-undo').count()) === 1 && (await page.locator('#deploy-reset').count()) === 1 && (await page.locator('#deploy-confirm').count()) === 0 && new RegExp(`Models: 1/${n}`).test(d.models), `a click places model 1 into the draft: Models: 1/${n}, Undo + Reset, no Confirm yet (nothing dispatched)`);
        d = await hover(spots[1].x, spots[1].y, (x) => x.line !== null);
        check(d.line === 'true' && d.lineStroke === 'rgb(51,230,51)' && d.label === '1.0"' && d.labelIn === 'true' && d.circles.join() === 'true', `ghost 1" from the placed model: green dashed line, "1.0\"" (green), its 2" circle green (${JSON.stringify({ l: d.line, t: d.label, c: d.circles })})`);
        await page.screenshot({ path: join(out, `board-parity-11-deploy-coherency${SFX}.png`), fullPage: true });
        d = await hover(spots[0].x + 4 * pm.step, spots[0].y + 2 * pm.step, (x) => x.line === 'false');
        check(d.line === 'false' && d.lineStroke === 'rgb(230,51,51)' && d.labelIn === 'false' && Number(String(d.label).replace('"', '')) > 2 && d.circles.join() === 'false', `ghost far away: red line, red "${d.label}", the circle red`);
        await page.screenshot({ path: join(out, `board-parity-11-deploy-coherency-far${SFX}.png`), fullPage: true });
        for (let i = 1; i < n; i++) await click(spots[i].x, spots[i].y);
        // Shift+click (a tap on the phone) picks a placed model up (DeploymentController._start_model_repositioning); a click
        // puts it down (_end_model_repositioning), Escape leaves it (_cancel_model_repositioning)
        const lift = () => page.evaluate(() => { const g = document.querySelector('#board svg g.deploy-draft'); return { lifted: g?.getAttribute('data-lifted') ?? null, faded: g?.querySelector('g.draft-model.lifted')?.getAttribute('opacity') ?? null, pos: (window as any).__board.ui.deployDraft?.positions?.map((q: any) => q && [Math.round(q.x), Math.round(q.y)]) }; });
        const pick = async (x: number, y: number): Promise<void> => {
          const q = await toScreen(x, y);
          if (PHONE) await page.touchscreen.tap(q.x, q.y);
          else {
            await page.mouse.move(q.x, q.y);
            await page.keyboard.down('Shift');
            await page.mouse.down();
            await page.mouse.up();
            await page.keyboard.up('Shift');
          }
        };
        const L = n - 1;
        const before = (await lift()).pos;
        await pick(spots[L].x, spots[L].y);
        let lf = await lift();
        check(lf.lifted === String(L) && lf.faded === '0.3', `${PHONE ? 'a tap' : 'Shift+click'} on a placed model picks it up (its token faded in place)`);
        await hover(spots[L].x, spots[L].y + 30, (x) => x.valid === 'true');
        await page.mouse.down();
        await page.mouse.up();
        lf = await lift();
        check(lf.lifted === '' && JSON.stringify(lf.pos?.[L]) === JSON.stringify([Math.round(spots[L].x), Math.round(spots[L].y + 30)]) && JSON.stringify(lf.pos?.slice(0, L)) === JSON.stringify(before?.slice(0, L)), `a click puts the lifted model down 30 px away, the others unmoved (${JSON.stringify(lf.pos?.[L])})`);
        await pick(spots[L].x, spots[L].y + 30);
        await page.keyboard.press('Escape');
        check((await lift()).lifted === '', 'Escape puts a lifted model back');
        await pick(spots[L].x, spots[L].y + 30);
        await click(spots[L].x, spots[L].y);
        check(JSON.stringify((await lift()).pos) === JSON.stringify(before), 'and back into its row');
        d = await draft();
        check(d.placed === n && (await page.locator('#deploy-confirm').count()) === 1 && d.circles.every((c) => c === 'true'), `every model down: Confirm Deploy offered; the circles show the unit's coherency (all green) (${d.placed}/${n})`);
        await page.keyboard.press('Control+z');
        d = await draft();
        check(d.placed === n - 1 && (await page.locator('#deploy-confirm').count()) === 0, `Ctrl+Z takes the last model back (undo_last_model): ${d.placed}/${n}, Confirm gone`);
        await click(spots[n - 1].x, spots[n - 1].y);
        await page.screenshot({ path: join(out, `board-parity-11-deploy-confirm${SFX}.png`), fullPage: true });
        const h0 = await page.evaluate(() => (window as any).__board.session.history.length);
        await page.locator('#deploy-confirm').click();
        const res = await page.evaluate(([u, h]: [string, number]) => { const s = (window as any).__board.session; const acts = s.history.slice(h).map((x: any) => x.action); return { acts: acts.map((a: any) => a.type), a: acts[0], status: s.state.units[u].status, pos: s.state.units[u].models.map((m: any) => m.position && [Math.round(m.position.x), Math.round(m.position.y)]) }; }, [U, h0] as [string, number]);
        const want = spots.map((p: any) => [Math.round(p.x), Math.round(p.y)]);
        check(res.acts.join() === 'DEPLOY_UNIT' && res.a.unit_id === U && res.a.model_positions.length === n && res.status === 2 && JSON.stringify(res.pos) === JSON.stringify(want), `Confirm Deploy: ONE DEPLOY_UNIT with every model where it was clicked (${JSON.stringify(res.pos).slice(0, 80)})`);
        check((await page.locator('#board svg g.deploy-draft').count()) === 0, 'the draft overlay is gone after Confirm');
      }
    }
    let deployed = 0, reserved = 0, shotIllegal = false;
    for (let i = 0; i < 80 && (await where()).includes('DEPLOYMENT'); i++) {
      const next = await page.evaluate(() => { const { ui } = (window as any).__board; const a = ui.available().actions; const d = a.find((x: any) => x.type === 'DEPLOY_UNIT'); return d ? String(d.unit_id) : ''; });
      if (!next) {
        const t = await page.evaluate(() => { const b = document.querySelector('#phase-actions button'); return b ? b.getAttribute('data-action-type') : null; });
        if (!t) { check(false, 'deployment stuck'); break; }
        await pressS(t);
        continue;
      }
      await page.locator(`#offboard-units button[data-unit="${next}"]`).click();
      const spot = await page.evaluate((u: string) => {
        const { ui, session } = (window as any).__board;
        const st = session.state;
        const poly = st.board.deployment_zones.find((z: any) => z.player === st.units[u].owner).poly;
        const inside = (x: number, y: number) => { let c = false; for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) { const a = poly[i], b = poly[j]; if (a.y > y !== b.y > y && x < ((b.x - a.x) * (y - a.y)) / (b.y - a.y) + a.x) c = !c; } return c; };
        ui.startPlacing(u);
        for (let y = 2; y < 58; y += 1.5) for (let x = 2; x < 42; x += 1.5) if (inside(x, y) && ui.placementVerdict(x * 40, y * 40).valid) return { x: x * 40, y: y * 40 };
        return null;
      }, next);
      if (!spot) {
        await page.locator('#deploy button[data-action-type="PLACE_IN_RESERVES"]').first().click();
        reserved++;
        continue;
      }
      if (!shotIllegal) {
        // the first model's ghost (Deploy Formation: Single, the default) outside the zone: red, with the engine's reason
        const bad = await toScreen(880, 1200);
        await page.mouse.move(bad.x, bad.y, { steps: 4 });
        await page.waitForFunction(() => document.querySelector('#board svg g.deploy-draft')?.getAttribute('data-valid') === 'false', undefined, { timeout: 10000 });
        const r = (await page.locator('#board svg g.deploy-draft text.ghost-reason').getAttribute('data-reason')) ?? '';
        check(r.length > 5, `placement outside the zone: red ghost + engine reason ("${r.slice(0, 70)}")`);
        await page.screenshot({ path: join(out, `board-54-deploy-illegal${SFX}.png`), fullPage: true });
        // a spot the engine takes for the first model alone (near the unit's legal spot): the ghost turns green
        const one = await page.evaluate(([u, x0, y0]: [string, number, number]) => {
          const { session } = (window as any).__board;
          const ms = session.state.units[u].models;
          for (const [dx, dy] of [[0, 0], [-40, 0], [40, 0], [0, -40], [0, 40], [-80, 0], [80, 0], [0, -80], [0, 80]]) {
            const q = { x: x0 + dx, y: y0 + dy };
            if (session.validate({ type: 'DEPLOY_UNIT', unit_id: u, model_positions: ms.map((_m: any, j: number) => (j === 0 ? q : null)), model_rotations: ms.map(() => 0) }).valid) return q;
          }
          return null;
        }, [next, spot.x, spot.y] as [string, number, number]);
        check(one !== null, `a legal spot for ${next}'s first model near ${JSON.stringify(spot)}`);
        const p = await toScreen(one?.x ?? spot.x, one?.y ?? spot.y);
        await page.mouse.move(p.x, p.y, { steps: 4 });
        await page.waitForFunction(() => document.querySelector('#board svg g.deploy-draft')?.getAttribute('data-valid') === 'true', undefined, { timeout: 10000 });
        await page.screenshot({ path: join(out, `board-54-deploy-legal${SFX}.png`), fullPage: true });
        shotIllegal = true;
      }
      // the whole unit at the legal spot in one go (BoardUI.placeAt; a model-by-model set-up is the parity #11 block above)
      await page.evaluate(([x, y]: [number, number]) => (window as any).__board.ui.placeAt(x, y), [spot.x, spot.y] as [number, number]);
      const st = await page.evaluate((u: string) => (window as any).__board.session.state.units[u].status, next);
      if (st === 2) deployed++;
      else { check(false, `deploy click did not deploy ${next} (status ${st})`); break; }
    }
    check(deployed > 10, `units deployed by placement (${deployed}; ${reserved} to reserves)`);
    // first-turn roll-off .. COMMAND
    // SCOUT: each Scouts unit's move is a unit action (BEGIN_ / SKIP_SCOUT_MOVE): click a marked unit, skip it
    let scoutSkips = 0;
    for (let i = 0; i < 30 && !(await where()).includes('COMMAND'); i++) {
      const t = await page.evaluate(() => { for (const k of ['ROLL_OFF_FIRST_TURN', 'CONFIRM_FIRST_TURN', 'SKIP_SCOUT_MOVE', 'END_SCOUT_PHASE', 'END_DEPLOYMENT']) if (document.querySelector(`#panel button[data-action-type="${k}"]`)) return k; const b = document.querySelector('#phase-actions button'); return b ? b.getAttribute('data-action-type') : null; });
      if (t) {
        if (t === 'SKIP_SCOUT_MOVE') scoutSkips++;
        await pressS(t);
        continue;
      }
      const scout = (await where()).includes('SCOUT') ? await page.evaluate(() => document.querySelector('#board svg g.unit.can-act')?.getAttribute('data-unit') ?? null) : null;
      if (!scout) break;
      await clickS(scout);
      if (scoutSkips === 0) {
        check(await hasS('#panel #actions button[data-action-type="SKIP_SCOUT_MOVE"]') && await hasS('#panel #actions button[data-action-type="BEGIN_SCOUT_MOVE"]'), `SCOUT: the marked unit ${scout} offers its scout move / skip`);
        await page.screenshot({ path: join(out, `board-54-scout-unit${SFX}.png`), fullPage: true });
      }
    }
    check(scoutSkips > 0, `SCOUT: Scouts units declined their moves (${scoutSkips})`);
    check((await where()).includes('COMMAND'), `reached the first COMMAND (${await where()})`);
    check(await hasS('#dice .roll[data-type="ROLL_OFF_FIRST_TURN"]'), 'first-turn roll-off shown');
    await page.screenshot({ path: join(out, `board-54-first-command${SFX}.png`), fullPage: true });
    const hash = await page.locator('#board').getAttribute('data-hash');
    const actions = await page.evaluate(() => (window as any).__board.session.history.length);

    // save: download + browser storage
    const dl = page.waitForEvent('download', { timeout: 15000 });
    await page.locator('#save-file').click();
    const d = await dl;
    const file = (await d.path()) ?? '';
    const saved = JSON.parse(readFileSync(file, 'utf8'));
    check(saved.format === 'w40k-board-save' && String(saved.hash) === hash && saved.history.length === actions, `download: ${d.suggestedFilename()} (${saved.history.length} actions, hash ${saved.hash})`);
    await page.locator('#save-idb').click();
    await page.waitForFunction(() => (document.querySelector('#save-status')?.textContent ?? '').includes('saved in the browser'), undefined, { timeout: 10000 });
    // load from the browser after a reload
    await go('setup');
    check((await page.locator('#idb-list option').count()) >= 1, 'the browser keeps the save');
    await page.locator('#load-idb').click();
    await page.waitForSelector('body[data-game="1"]', { timeout: 30000 });
    check((await page.locator('#board').getAttribute('data-hash')) === hash, `loaded from the browser: same state hash (${hash})`);
    check((await where()).includes('COMMAND'), 'loaded game is at COMMAND');
    // load the downloaded file
    await go('setup');
    await page.locator('#load-file').setInputFiles(file);
    await page.waitForSelector('body[data-game="1"]', { timeout: 30000 });
    check((await page.locator('#board').getAttribute('data-hash')) === hash, 'loaded the downloaded file: same state hash');
    await page.screenshot({ path: join(out, `board-54-loaded${SFX}.png`), fullPage: true });
  }

}
process.stdout.write(`screenshots: ${out}\n`);
if (failures.length) {
  process.stdout.write(`FAILED:\n- ${failures.join('\n- ')}\n`);
  process.exitCode = 1;
}
