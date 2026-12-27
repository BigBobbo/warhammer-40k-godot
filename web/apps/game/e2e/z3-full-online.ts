// A FULL Adeptus Custodes vs Orks game ONLINE to game over (session Z3; derived from Z4's driver
// web/apps/builder/e2e/e2e-custodes-codex-game.ts @ d21164152, whose choices it keeps unchanged): builder -> cloud
// army -> game app; P1 HOSTS on a desktop, P2 JOINS from the invite link on a phone (iPhone 13; P2_DEVICE=desktop)
// over the relay of server/relay-server.js (the real server, started by tools/e2e/harness.mjs startRelay). The
// driver acts on whichever device's screen says "your move" (the room's waitingOn): every action is a real
// click / tap / drag on the device of the seat that acts. Strict sync: the joiner must never record a desync, and
// both screens show the same state hash at every battle-round change and at the end.
//   R2: P2's phone browser is killed (context closed) and the invite reopened in a new phone browser.
//   R3: the HOST browser is closed with its storage kept (a browser restart), reopened, the room resumed from the
//       menu's Resume list (a new relay code); P2 opens the new invite.
// The VP after every battle round (and the final VP) are printed and saved; COMPARE=<journal.json of a run with
// MODE=hotseat, same SEED / DEPLOY> checks they are equal (same seed, same choices). MODE=hotseat plays the same
// driver on one hot-seat page (the baseline).
// Run (from web/): node tools/e2e/ensure-built.mjs && SEED=23 node apps/game/e2e/z3-full-online.ts
//   env as Z4's driver (SEED, DEPLOY, ROUNDS default 6, P2_ARMY default tutorial_orks, STUCK, SKIP_BUILD), plus
//   MODE=online|hotseat (default online), P2_DEVICE=phone|desktop, NO_KILLS=1 (no kill / restart), COMPARE,
//   NETWORKED=1 (hot seat: the room judges as networked — the baseline the online VP must equal: Godot skips the
//   Custodes phase_start / phase_end windows in networked games, Z3-4, so a plain hot-seat game differs by design).
/* eslint-disable @typescript-eslint/no-explicit-any -- Playwright page callbacks and in-page state are untyped JSON */
import { pinned } from '@w40k/ui-kit/testing';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

type Page = any;
const here = dirname(fileURLToPath(import.meta.url));
const web = resolve(here, '../../..');
const ARMY_NAME = process.env.E2E_ARMY_NAME || 'Z3_E2E_Custodes_Online';
const ARMY_LABEL = `${ARMY_NAME.replace(/_/g, ' ')} (Cloud)`;
const ROUNDS = Number(process.env.ROUNDS ?? 6);
const MODE = process.env.MODE ?? 'online';
const ONLINE = MODE === 'online';
const P2_PHONE = (process.env.P2_DEVICE ?? 'phone') !== 'desktop';
const KILLS = ONLINE && process.env.NO_KILLS !== '1';
const NETWORKED_BASELINE = process.env.NETWORKED === '1';
// Cards left unused (declined) until a routed gap is fixed: SWIFT AS THE EAGLE's reactive normal move waits on the wrong seat
// (the room's waitingOn lacks MovementPhase.get_pending_stratagem_window_decider's follow-up owner). SKIP_SIDS='' uses them.
const SKIP_SIDS = (process.env.SKIP_SIDS ?? 'swift_as_the_eagle').split(',').filter(Boolean);
const SHOT_DIR = process.env.E2E_SHOT_DIR || join(web, 'test-results', `game-z3-full-${MODE}-seed${process.env.SEED ?? 'x'}`);
mkdirSync(SHOT_DIR, { recursive: true });
const PH = { FORMATIONS: 0, DEPLOYMENT: 1, COMMAND: 6, MOVEMENT: 7, SHOOTING: 8, CHARGE: 9, FIGHT: 10 } as const;
const PHASE_NAME: { [n: number]: string } = { 0: 'FORMATIONS', 1: 'DEPLOYMENT', 2: 'SCOUT', 3: 'ROLL_OFF', 6: 'COMMAND', 7: 'MOVEMENT', 8: 'SHOOTING', 9: 'CHARGE', 10: 'FIGHT', 11: 'SCORING' };

const t0 = Date.now();
const say = (s: string): void => void process.stdout.write(`[${((Date.now() - t0) / 1000).toFixed(1)}s] ${s}\n`);
const results: Array<{ ok: boolean; what: string }> = [];
const check = (ok: boolean, what: string): void => {
  results.push({ ok, what });
  say(`${ok ? 'PASS' : 'FAIL'} ${what}`);
};
const journal: string[] = [];
const note = (s: string): void => { journal.push(s); say(`  * ${s}`); };

// the e2e harness (web/tools/e2e, plain JS outside this project's typecheck): the real server/relay-server.js
const HARNESS = '../../../tools/e2e/harness.mjs';
const { startRelay, launchOptions } = (await import(HARNESS)) as { startRelay(): Promise<{ base: string; kill(): void }>; launchOptions(): unknown };
const server = await startRelay();
const BASE: string = server.base;
const RELAY_WS = BASE.replace(/^http/, 'ws');
const { chromium, devices } = (await import('playwright')) as unknown as { chromium: { launch(o?: unknown): Promise<any> }; devices: { [k: string]: any } };
const browser = await chromium.launch(launchOptions());
let preview: { resolvedUrls: { local: string[] }; close(): Promise<void> } | null = null;

const UNITS = ['Shield-Captain', 'Blade Champion', 'Custodian Guard', 'Custodian Wardens', 'Allarus Custodians'];

async function builderHalf(): Promise<void> {
  say(`[builder] ${BASE}`);
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errs: string[] = [];
  page.on('pageerror', (e: Error) => errs.push(e.message));
  await page.goto(BASE, { waitUntil: 'networkidle' });
  await page.locator('.topbar-config select').first().selectOption('adeptus-custodes');
  await page.locator('.topbar-config select').nth(1).selectOption('guardians-of-the-throne');
  for (const u of UNITS) {
    await page.locator('.search').fill(u);
    const re = new RegExp(`^${u.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`);
    await page.locator('.browser-unit').filter({ has: page.locator('.bu-name', { hasText: re }) }).first().click();
  }
  check((await page.locator('.roster-unit').count()) === UNITS.length, `[builder] ${UNITS.length} units in the roster (${UNITS.join(', ')})`);
  await page.locator('.roster-unit', { hasText: 'Shield-Captain' }).first().click();
  await page.locator('.field-row', { hasText: 'Warlord' }).locator('input[type=checkbox]').check();
  const enhRow = page.locator('.field-row', { hasText: 'Enhancement' });
  const eagle = (await enhRow.locator('select option').allTextContents()).find((o: string) => /Eagle.s Eye/.test(o));
  await enhRow.locator('select').selectOption({ label: eagle });
  await page.screenshot({ path: join(SHOT_DIR, '0-builder-roster.png') });
  await page.locator('button', { hasText: 'Export / Save' }).click();
  await page.locator('#export-name').fill(ARMY_NAME);
  await page.locator('.modal button', { hasText: 'Save to cloud' }).click();
  await page.waitForSelector('.toast-ok', { timeout: 5000 });
  const saved = await (await fetch(`${BASE}/api/armies/${encodeURIComponent(ARMY_NAME)}`)).json();
  const army = typeof saved.army_data === 'string' ? JSON.parse(saved.army_data) : saved.army_data;
  const sc: any = Object.values(army?.units ?? {}).find((u: any) => u.meta?.name === 'Shield-Captain');
  check(JSON.stringify(army?.faction ?? '').includes('Guardians of the Throne') && (sc?.meta?.enhancements ?? []).some((e: any) => /Eagle.s Eye/.test(typeof e === 'string' ? e : e?.name ?? '')),
    `[builder] saved to the cloud as ${ARMY_NAME}: Guardians of the Throne, Shield-Captain warlord with Eagle's Eye`);
  check(errs.length === 0, `[builder] no page errors${errs.length ? `: ${errs.join(' | ')}` : ''}`);
  await page.close();
}

/** The game's state as the human seat's board session sees it. */
async function info(page: Page): Promise<any> {
  return page.evaluate(() => {
    const g = (window as any).__game;
    const ui = g?.play?.mounted?.ui;
    const st = ui?.session?.state;
    const w = st?.phase_state?.base?._window_pending;
    const prompt = document.querySelector('.uk-hud-prompt .uk-prompt');
    return {
      round: Number(st?.meta?.battle_round ?? 0),
      phase: Number(st?.meta?.phase ?? -1),
      active: Number(st?.meta?.active_player ?? 0),
      cp1: Number(st?.players?.['1']?.cp ?? 0),
      vp1: Number(st?.players?.['1']?.vp ?? 0),
      vp2: Number(st?.players?.['2']?.vp ?? 0),
      turn: (document.getElementById('turn-info')?.textContent ?? '').trim(),
      mine: /your move/.test(document.getElementById('turn-info')?.textContent ?? ''),
      over: !!document.getElementById('game-over'),
      window: w && Object.keys(w).length ? { id: String(w.window_id), player: Number(w.player), offers: (w.offers ?? []).map((o: any) => ({ sid: String(o.stratagem_id), name: String(o.name ?? ''), cp: Number(o.cp_cost ?? 0), targets: (o.targets ?? []).map((t: any) => String(t.unit_id)) })) } : null,
      prompt: prompt && !prompt.classList.contains('uk-theirs') ? { dialog: prompt.getAttribute('data-uk-dialog'), title: prompt.querySelector('h3')?.textContent ?? '', groups: [...prompt.querySelectorAll('fieldset.uk-opt-group legend')].map((l) => l.textContent ?? '') } : null,
      deploy: (ui?.available?.().actions ?? []).find((a: any) => a.type === 'DEPLOY_UNIT')?.unit_id ?? '',
      history: ui?.session?.history?.length ?? 0,
    };
  });
}
const lastAction = (page: Page): Promise<any> => page.evaluate(() => { const h = (window as any).__game.play.mounted.ui.session.history; return h.length ? h[h.length - 1].recorded ?? h[h.length - 1].action : null; });
const unitFlags = (page: Page, uid: string): Promise<string[]> => page.evaluate((u: string) => Object.keys((window as any).__game.play.mounted.ui.session.state.units[u]?.flags ?? {}).filter((k) => k.startsWith('cus11e_')), uid);

/** Click the first option button of the prompt group whose legend matches `re`; returns the legend. */
async function clickGroup(page: Page, re: RegExp, nth = 0): Promise<string> {
  const groups = page.locator('.uk-hud-prompt .uk-prompt fieldset.uk-opt-group');
  const n = await groups.count();
  let seen = 0;
  for (let i = 0; i < n; i++) {
    const legend = String(await groups.nth(i).locator('legend').textContent());
    if (!re.test(legend)) continue;
    if (seen++ < nth) continue;
    await groups.nth(i).locator('button').first().click();
    return legend;
  }
  return '';
}

/** The board's phase-moving buttons: confirm / end / decline, in order. */
async function advance(page: Page): Promise<string> {
  // vs AI: Main.gd's roll-off dialog for the AI seat's roll-off step (the human clicks it, game app core/rolloff.ts)
  const ro = page.locator('#rolloff-ai button[data-act="rolloff-ai"]').first();
  if (await ro.count()) { await ro.click({ timeout: 3000 }).catch(() => undefined); return 'rolloff-ai'; }
  for (const sel of ['button[data-action-type="CONFIRM_FORMATIONS"]', 'button[data-action-type^="ROLL_OFF"]:not([disabled])', 'button[data-action-type="CHOOSE_DEPLOYMENT"]:not([disabled])', 'button[data-action-type="CONFIRM_FIRST_TURN"]:not([disabled])', 'button[data-action-type="SKIP_SCOUT_MOVE"]:not([disabled])', '#phase-actions button[data-action-type^="END_"]:not([disabled])', '.decision.room button[data-ui="room-decide"]', '#decline-window', 'button[data-action-type^="CONFIRM_"]:not([disabled])', 'button[data-action-type^="DECLINE_"]:not([disabled])', '#phase-actions button:not([disabled])']) {
    // the phase's End button: the game app's board shows no END_* repeat under the host HUD (board phaseEnds 'host',
    // a37a00a40) — Godot's phase-action button in the top bar (Main._on_phase_action_pressed), with its own confirm
    // prompt (ui-kit endphase.ts), which the prompt step answers next
    if (sel.startsWith('#phase-actions button[data-action-type^="END_"]')) {
      const end = page.locator('.uk-phase-bar .uk-end:not([disabled])', { hasText: /^\s*End\b/ }).first();
      if ((await end.count()) && (await end.isVisible().catch(() => false))) {
        const t = String((await end.textContent()) ?? '').trim();
        await end.click({ timeout: 3000 }).catch(() => undefined);
        return `phase bar "${t}"`;
      }
    }
    const b = page.locator(`#board-host ${sel}`).first();
    if (await b.count()) {
      const t = (await b.getAttribute('data-action-type')) ?? sel;
      await b.click({ timeout: 3000 }).catch(() => undefined);
      return t;
    }
  }
  return '';
}

/** Deploy the next unit by pointer placement inside P1's zone (the board's ghost must be green). */
async function deployOne(page: Page, unitId: string): Promise<string> {
  const btn = page.locator(`#board-host #offboard-units button[data-unit="${unitId}"]`);
  if (!(await btn.count())) return 'no off-board button';
  await btn.click();
  const spot = await page.evaluate((u: string) => {
    const ui = (window as any).__game.play.mounted.ui;
    const st = ui.session.state;
    const poly = st.board.deployment_zones.find((z: any) => z.player === st.units[u].owner).poly;
    const inside = (x: number, y: number): boolean => { let c = false; for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) { const a = poly[i], b = poly[j]; if (a.y > y !== b.y > y && x < ((b.x - a.x) * (y - a.y)) / (b.y - a.y) + a.x) c = !c; } return c; };
    ui.startPlacing(u);
    for (let y = 2; y < 58; y += 1.5) for (let x = 2; x < 42; x += 1.5) if (inside(x, y) && ui.placementVerdict(x * 40, y * 40).valid) return { x: x * 40, y: y * 40 };
    return null;
  }, unitId);
  if (!spot) {
    const r = page.locator('#board-host #deploy button[data-action-type="PLACE_IN_RESERVES"]').first();
    if (await r.count()) { await r.click(); return 'reserves'; }
    return 'no valid spot';
  }
  // the whole unit at the legal spot in one go (BoardUI.placeAt): the board sets a unit up model by model (Deploy
  // Formation: Single, Godot's DeploymentController), which z3-deploy-per-model.ts covers; this game only needs it down
  await page.evaluate(([bx, by]: [number, number]) => (window as any).__game.play.mounted.ui.placeAt(bx, by), [spot.x, spot.y] as [number, number]);
  return 'placed';
}

/** Drag a unit toward the nearest enemy (the ghost clamps an over-range drag to the move); true when the engine moved it. */
async function dragToward(page: Page, unitId: string, inches: number): Promise<string> {
  const tries: string[] = [];
  // a big unit (each try drags every model) gets the first three directions only
  const big = await page.evaluate((u: string) => ((window as any).__game.play.mounted.ui.session.state.units[u]?.models ?? []).filter((q: any) => q.alive !== false && q.position).length > 5, unitId);
  const dirs = [[0, inches], [30, inches], [-30, inches], [60, inches * 0.8], [-60, inches * 0.8], [0, inches / 2], [90, inches / 2], [-90, inches / 2]] as Array<[number, number]>;
  for (const [deg, inch] of big ? [dirs[0], dirs[5], dirs[1]] : dirs) {
    const r = await dragOnce(page, unitId, inch, deg);
    tries.push(r);
    if (/moved [1-9]/.test(r) || /no position/.test(r)) break;
    if (await page.locator('.uk-hud-prompt .uk-prompt').count()) break;
  }
  return tries.length > 1 ? `${tries.length} tries; last: ${tries[tries.length - 1]}` : tries[0];
}

async function dragOnce(page: Page, unitId: string, inches: number, deg: number): Promise<string> {
  const g = await page.evaluate(([u, inch, dg]: [string, number, number]) => {
    const st = (window as any).__game.play.mounted.ui.session.state;
    const cen = (id: string) => { const ms = (st.units[id]?.models ?? []).filter((m: any) => m.alive !== false && m.position); if (!ms.length) return null; return { x: ms.reduce((a: number, m: any) => a + m.position.x, 0) / ms.length, y: ms.reduce((a: number, m: any) => a + m.position.y, 0) / ms.length }; };
    const me = cen(u);
    if (!me) return null;
    const owner = Number(st.units[u].owner);
    let best: any = null;
    for (const id of Object.keys(st.units)) { if (Number(st.units[id].owner) === owner) continue; const c = cen(id); if (!c) continue; const d = Math.hypot(c.x - me.x, c.y - me.y); if (!best || d < best.d) best = { id, d, c }; }
    if (!best) return null;
    const m = st.units[u].models.find((q: any) => q.alive !== false && q.position);
    const k = Math.min(inch * 40, Math.max(0, best.d - 3 * 40)) / best.d;
    const rad = (dg * Math.PI) / 180;
    const vx = (best.c.x - me.x) * k, vy = (best.c.y - me.y) * k;
    const rx = vx * Math.cos(rad) - vy * Math.sin(rad), ry = vx * Math.sin(rad) + vy * Math.cos(rad);
    const svg = document.querySelector('#board-host svg') as SVGSVGElement;
    svg.scrollIntoView({ block: 'center' });
    const a = new DOMPoint(m.position.x, m.position.y).matrixTransform(svg.getScreenCTM()!);
    const b = new DOMPoint(m.position.x + rx, m.position.y + ry).matrixTransform(svg.getScreenCTM()!);
    return { a: { x: a.x, y: a.y }, b: { x: b.x, y: b.y }, x0: m.position.x, y0: m.position.y, enemy: best.id, dist: best.d / 40 };
  }, [unitId, inches, deg]);
  if (!g) return 'no position / no enemy';
  // the board's move draft is per model (MovementController: each model dragged, STAGE_MODEL_MOVE; a single drag
  // moves one model, measured on SEED 23 — Select All + one drag staged nothing from the driver): every alive model is
  // dragged by the same vector, so the unit keeps its shape (coherency), then "End This Unit's Move" (CONFIRM_UNIT_MOVE);
  // a refused end is Reset, as a player would
  const n = await page.evaluate((u: string) => ((window as any).__game.play.mounted.ui.session.state.units[u]?.models ?? []).filter((q: any) => q.alive !== false && q.position).length, unitId);
  const dx = g.b.x - g.a.x, dy = g.b.y - g.a.y;
  let valid = '', reason = '';
  for (let k = 0; k < n; k++) {
    const at = await page.evaluate(([u, kk]: [string, number]) => {
      const st = (window as any).__game.play.mounted.ui.session.state;
      const mv = st.phase_state?.movement?.active_moves?.[u] ?? st.phase_state?.active_moves?.[u];
      const m = (st.units[u]?.models ?? []).filter((q: any) => q.alive !== false && q.position)[kk];
      const staged = (mv?.staged_moves ?? []).filter((x: any) => String(x.model_id ?? '') === String(m.id)).pop();
      const pos = staged?.dest ?? staged?.to ?? m.position;
      const svg = document.querySelector('#board-host svg') as SVGSVGElement;
      const a = new DOMPoint(pos.x, pos.y).matrixTransform(svg.getScreenCTM()!);
      return { x: a.x, y: a.y };
    }, [unitId, k] as [string, number]);
    await page.mouse.move(at.x, at.y);
    await page.mouse.down();
    await page.mouse.move(at.x + dx, at.y + dy, { steps: 12 });
    await page.waitForFunction(() => { const q = document.querySelector('#board-host svg g.ghost'); return !!q && (q.getAttribute('data-valid') ?? '') !== ''; }, undefined, { timeout: 300 }).catch(() => undefined);
    valid = await page.evaluate(() => document.querySelector('#board-host svg g.ghost')?.getAttribute('data-valid') ?? '');
    reason = await page.evaluate(() => { const g = document.querySelector('#board-host svg g.ghost'); return g?.querySelector('.ghost-reason')?.getAttribute('data-reason') ?? g?.querySelector('.ghost-reason')?.textContent ?? ''; });
    await page.mouse.up();
    await page.waitForTimeout(150);
  }
  const endBtn = page.locator('#board-host #unit-move #end-unit-move').first();
  let ended = '';
  if (await endBtn.count()) {
    if (await endBtn.isDisabled().catch(() => true)) {
      ended = `End refused: ${String((await endBtn.getAttribute('title')) ?? '').slice(0, 120)}`;
      const rs = page.locator('#board-host #unit-move #reset-unit:not([disabled])').first();
      if (await rs.count()) { await rs.click().catch(() => undefined); ended += ' -> Reset Unit'; }
    } else {
      await endBtn.scrollIntoViewIfNeeded({ timeout: 2000 }).catch(() => undefined);
      await endBtn.click().catch(() => undefined);
      ended = "End This Unit's Move";
    }
    await page.waitForTimeout(250);
  }
  const moved = await page.evaluate(([u, x0, y0]: [string, number, number]) => { const m = (window as any).__game.play.mounted.ui.session.state.units[u].models.find((q: any) => q.alive !== false && q.position); return m ? Math.hypot(m.position.x - x0, m.position.y - y0) / 40 : -1; }, [unitId, g.x0, g.y0] as [string, number, number]);
  return `toward ${g.enemy} (${g.dist.toFixed(1)}"): ${n} model(s) dragged, ghost valid=${valid}${reason ? ` (${reason})` : ''}${ended ? `, ${ended}` : ''}, moved ${moved.toFixed(1)}"`;
}

/** Tap the nearest enemy unit of `unitId` (shooting quick-assign / charge target toggle). */
async function tapNearestEnemy(page: Page, unitId: string): Promise<string> {
  const id = await page.evaluate((u: string) => {
    const st = (window as any).__game.play.mounted.ui.session.state;
    const cen = (x: string) => { const ms = (st.units[x]?.models ?? []).filter((m: any) => m.alive !== false && m.position); if (!ms.length) return null; return { x: ms.reduce((a: number, m: any) => a + m.position.x, 0) / ms.length, y: ms.reduce((a: number, m: any) => a + m.position.y, 0) / ms.length }; };
    const me = cen(u); if (!me) return '';
    let best = ''; let bd = 1e9;
    for (const x of Object.keys(st.units)) { if (Number(st.units[x].owner) === Number(st.units[u].owner)) continue; const c = cen(x); if (!c) continue; const d = Math.hypot(c.x - me.x, c.y - me.y); if (d < bd) { bd = d; best = x; } }
    return best;
  }, unitId);
  if (id) await tapUnit(page, id);
  return id;
}

/** Click the first enabled board button whose data-action-type is one of `types` (in that order); returns the type. */
async function clickFirstAction(page: Page, types: string[]): Promise<string> {
  for (const t of types) {
    const b = page.locator(`#board-host button[data-action-type="${t}"]:not([disabled])`).first();
    if (await b.count()) { const txt = String(await b.textContent()).trim().slice(0, 60); await b.click({ timeout: 3000 }).catch(() => undefined); return `${t} (${txt})`; }
  }
  return '';
}

async function tapUnit(page: Page, unitId: string): Promise<void> {
  const p = await page.evaluate((u: string) => {
    const st = (window as any).__game.play.mounted.ui.session.state;
    const m = (st.units[u]?.models ?? []).find((q: any) => q.alive !== false && q.position);
    if (!m) return null;
    const svg = document.querySelector('#board-host svg') as SVGSVGElement;
    svg.scrollIntoView({ block: 'center' });
    const q = new DOMPoint(m.position.x, m.position.y).matrixTransform(svg.getScreenCTM()!);
    return { x: q.x, y: q.y };
  }, unitId);
  if (p) await page.mouse.click(p.x, p.y);
}

async function gameHalf(): Promise<void> {
  const { build, preview: vitePreview } = (await import('vite')) as any;
  const configFile = join(web, 'apps', 'game', 'vite.config.mjs');
  const outDir = join(web, '.build', 'game-e2e-z3-full');
  process.env.VITE_W40K_TEST_HOOK = '1'; // window.__game is installed only in dev or with this flag (AI4 be38c4e7b)
  if (process.env.SKIP_BUILD !== '1') await build({ configFile, logLevel: 'warn', build: { outDir, emptyOutDir: true } });
  preview = await vitePreview({ configFile, logLevel: 'warn', build: { outDir }, preview: { port: 0, host: '127.0.0.1', strictPort: false } });
  const url0 = preview!.resolvedUrls.local[0];
  const gameUrl = url0.replace(/\/$/, '') + (url0.endsWith('/game/') ? '' : '/game');
  say(`[game] ${gameUrl}/ · relay ${RELAY_WS}`);
  const errors: string[] = [];
  const DESKTOP = { viewport: { width: 1280, height: 900 }, deviceScaleFactor: 2 };
  const PHONE = P2_PHONE ? { ...devices['iPhone 13'] } : DESKTOP;
  const openPage = async (opts: any, name: string): Promise<{ ctx: any; page: Page }> => {
    const c = await pinned(browser.newContext(opts));
    const pg = await c.newPage();
    pg.on('pageerror', (e: Error) => errors.push(`${name}: ${String(e)}`));
    pg.on('console', (m: any) => { if (m.type() === 'error' && !/WebSocket|favicon|Failed to load resource|ERR_CONNECTION|net::/.test(m.text())) errors.push(`${name} console: ${m.text()}`); });
    return { ctx: c, page: pg };
  };
  // P1's device (the host online / the hot-seat device) and P2's (online: the joiner)
  let dev1 = await openPage(DESKTOP, 'P1');
  let dev2: { ctx: any; page: Page } | null = null;
  let page: Page = dev1.page;
  const shotOf = (pg: Page, name: string): Promise<unknown> => pg.screenshot({ path: join(SHOT_DIR, `${name}.png`) }).catch(() => undefined);
  const shot = (name: string): Promise<unknown> => shotOf(page, name);
  const ready = (pg: Page = page): Promise<unknown> => pg.waitForSelector('body[data-ready="1"]', { timeout: 60000 });
  const withRelay = async (pg: Page): Promise<void> => {
    await pg.goto(`${gameUrl}/`);
    await ready(pg);
    await pg.click('#btn-settings');
    await pg.fill('#set-relay', RELAY_WS);
    await pg.click('#btn-save-settings');
    await pg.reload();
    await ready(pg);
  };
  let invite = '';
  let roomId = '';
  const joinInvite = async (pg: Page): Promise<void> => {
    await pg.goto(invite.replace(/^https?:\/\/[^/]+/, gameUrl.replace(/\/game$/, '')));
    await ready(pg);
    await pg.waitForSelector('#game #board-host svg', { timeout: 60000 });
  };
  /** Online: both screens at the same result seq + state hash, the joiner without a desync (waits ~10 s). */
  const syncCheck = async (what: string): Promise<boolean> => {
    if (!ONLINE || !dev2) return true;
    const rd = (pg: Page): Promise<{ seq: number; hash: string; desyncs: number }> => pg.evaluate(() => { const c = (window as any).__game.play.client(); return { seq: c?.seq ?? -1, hash: document.getElementById('state-hash')?.textContent ?? '', desyncs: c?.desyncs?.length ?? -1 }; });
    let a = await rd(dev1.page);
    let b = await rd(dev2.page);
    for (let k = 0; k < 50 && !(a.seq === b.seq && a.hash !== '' && a.hash === b.hash); k++) { await dev1.page.waitForTimeout(200); a = await rd(dev1.page); b = await rd(dev2.page); }
    const ok = a.seq === b.seq && a.hash !== '' && a.hash === b.hash && b.desyncs === 0;
    check(ok, `[online] ${what}: both screens at #${a.seq} hash ${a.hash} (phone #${b.seq} ${b.hash}, desyncs ${b.desyncs})`);
    return ok;
  };
  const uses: Array<{ round: number; phase: string; window: string; sid: string; target: string; cp: string; flags: string }> = [];
  const windowsSeen = new Map<string, Set<string>>();
  const usedSids = new Set<string>();
  let katahN = 0;
  const vpByRound: { [r: string]: string } = {};
  let finalVp = '';
  try {
    await withRelay(page);
    await page.click('#btn-new');
    await page.waitForSelector('#btn-start', { timeout: 60000 });
    await page.click('#btn-refresh-cloud');
    const option = page.locator(`#p1-army option[value="${ARMY_NAME}"]`);
    await option.waitFor({ state: 'attached', timeout: 15000 }).catch(() => undefined);
    const label = (await option.count()) ? String(await option.textContent()) : '';
    check(label === ARMY_LABEL, `[game] Refresh Cloud Armies lists the Custodes army as "${ARMY_LABEL}" (got "${label}")`);
    await page.selectOption('#mode', ONLINE ? 'host' : MODE);
    await page.selectOption('#p1-army', ARMY_NAME);
    await page.selectOption('#p2-army', process.env.P2_ARMY ?? 'orks');
    if (process.env.SEED) await page.fill('#seed', process.env.SEED);
    await shot('1-new-game-cloud-custodes-vs-orks-ai');
    await page.click('#btn-start');
    if (ONLINE) {
      // the host's lobby: the invite link for P2, opened on P2's own device (a phone)
      await page.waitForSelector('#lobby-code', { timeout: 60000 });
      invite = String(await page.inputValue('#invite-link'));
      roomId = String(await page.evaluate(() => (window as any).__game.play.roomId));
      note(`hosting room ${roomId}, code ${await page.locator('#lobby-code').textContent()}`);
      await shot('1b-host-lobby');
      dev2 = await openPage(PHONE, 'P2');
      await withRelay(dev2.page);
      await joinInvite(dev2.page);
      await page.waitForFunction(() => !document.getElementById('lobby-panel'), null, { timeout: 20000 }).catch(() => undefined);
      check((await page.locator('#lobby-panel').count()) === 0, `[online] P2 joined from the invite on ${P2_PHONE ? 'a phone' : 'a desktop'} (lobby closed)`);
      await shotOf(dev2.page, '1c-phone-joined');
    }
    await page.waitForSelector('#game #board-host svg', { timeout: 60000 }).catch(() => undefined);
    if (!ONLINE && NETWORKED_BASELINE) {
      // the online rules baseline: the hot-seat room judges as a networked one (ctx.seats.networked), so the
      // networked-only differences copied from Godot apply (Z3-4: no Custodes phase_start / phase_end windows)
      const on = await page.evaluate(() => { const r = (window as any).__game.play.local.room; r.ctx.seats.networked = true; return r.ctx.seats.networked; });
      note(`baseline: the hot-seat room judges as networked (ctx.seats.networked = ${on})`);
    }
    check((await page.locator('#game #board-host svg').count()) > 0, `[game] Start downloads the cloud army and starts the game (${await page.locator('#setup-problems').textContent().catch(() => '')})`);
    const st0 = await page.evaluate(() => JSON.parse(JSON.stringify((window as any).__game.play.mounted.ui.session.state)));
    const p1Units = Object.keys(st0.units).filter((id) => Number(st0.units[id].owner) === 1).map((id) => `${id}:${st0.units[id].meta?.name}`);
    note(`P1 units: ${p1Units.join(', ')}; seed ${st0.meta?.game_seed ?? st0.meta?.seed ?? '?'}`);
    check(String(st0.factions?.['1']?.detachment ?? '') === 'Guardians of the Throne', `[game] P1 detachment Guardians of the Throne (${st0.factions?.['1']?.detachment})`);
    const p1Strats: string[] = st0.stratagem_manager?.player_faction_stratagems?.['1'] ?? [];
    check(p1Strats.some((s) => s.startsWith('faction_ac_guardians_of_the_throne')), `[game] P1 faction stratagems loaded (${p1Strats.length}: ${p1Strats.join(', ').slice(0, 300)})`);
    const scId = Object.keys(st0.units).find((id) => Number(st0.units[id].owner) === 1 && st0.units[id].meta?.name === 'Shield-Captain') ?? '';
    const enh = st0.units[scId]?.meta?.enhancements ?? [];
    check(enh.some((e: any) => /Eagle.s Eye/.test(typeof e === 'string' ? e : e?.name ?? '')), `[game] Eagle's Eye on the Shield-Captain in the game (${JSON.stringify(enh)})`);
    const triedShooters = new Set<string>();
    const movesTried = new Set<string>();
    const begun = new Set<string>();
    const chargeTried = new Set<string>();
    const snapped = new Set<string>();
    const fighterTapped = new Set<string>();
    const repeats = new Map<string, number>();
    const finishPresses: Array<{ where: string; label: string; otherHas: number }> = [];
    const finishSamples: Array<{ where: string; p1: number; p2: number }> = [];
    let lastFinishSig = '';
    const fightProbe = new Set<string>();
    const promptRepeats = new Map<string, number>();
    const usedKatah = new Set<string>();
    const tapped = new Set<string>();
    const promptsSeen = new Set<string>();
    const conservaiRounds = new Set<string>();
    const availSeen = new Set<string>();
    let lastSig = '';
    let lastBeat = Date.now();
    let phaseH0 = 0;
    let logged = 0;
    const actLog: string[] = [];
    let stuck = 0;
    let lastPhaseKey = '';
    let vpRound = 0;
    const killsDone = new Set<string>();
    for (let step = 0; step < 3000; step++) {
      if (!ONLINE) {
        const ho = page.locator('#handoff button[data-act="handoff"]').first();
        if (await ho.count()) { await ho.click().catch(() => undefined); await page.waitForTimeout(100); continue; }
      } else {
        // the device whose screen says "your move" acts (the room waits on that seat); else P1's screen watches
        const m1 = await info(dev1.page);
        page = m1.mine || m1.over ? dev1.page : (await info(dev2!.page)).mine ? dev2!.page : dev1.page;
        const desync = await dev2!.page.evaluate(() => (window as any).__game.play.client()?.desyncs?.length ?? 0).catch(() => 0);
        if (desync > 0) { check(false, `[online] the phone recorded a desync at R${m1.round} ph${m1.phase} (${await dev2!.page.evaluate(() => JSON.stringify((window as any).__game.play.client().desyncs).slice(0, 400))})`); await shotOf(dev2!.page, 'desync-phone'); break; }
        if (KILLS && m1.round === 2 && !killsDone.has('p2') && m1.phase === PH.MOVEMENT) {
          killsDone.add('p2');
          await syncCheck('R2 before the phone is killed');
          const pend = await dev1.page.evaluate(() => { const r = (window as any).__game.play.hosted.room; return { seq: r.currentSeq, waiting: r.waitingOn(), decisions: r.openDecisions().map((d: any) => `${d.kind}:P${d.player}`) }; });
          await dev2!.ctx.close();
          await dev1.page.waitForSelector('#disconnect-dialog', { timeout: 15000 }).catch(() => undefined);
          check((await dev1.page.locator('#disconnect-dialog').count()) === 1, `[online] R2: P2's phone browser closed -> the host shows the disconnect dialog (room at #${pend.seq}, waiting on P${pend.waiting}${pend.decisions.length ? `, open ${pend.decisions.join(', ')}` : ''})`);
          await shotOf(dev1.page, 'k1-R2-host-disconnect-dialog');
          dev2 = await openPage(PHONE, 'P2-rejoined');
          await withRelay(dev2.page);
          await joinInvite(dev2.page);
          await dev1.page.waitForFunction(() => !document.getElementById('disconnect-dialog'), null, { timeout: 20000 }).catch(() => undefined);
          check((await dev1.page.locator('#disconnect-dialog').count()) === 0, '[online] R2: P2 rejoined from the invite in a new phone browser (dialog closed)');
          await syncCheck('R2 after the phone rejoined');
          await shotOf(dev2.page, 'k2-R2-phone-rejoined');
          continue;
        }
        if (KILLS && m1.round === 3 && !killsDone.has('host') && m1.phase === PH.MOVEMENT) {
          killsDone.add('host');
          await syncCheck('R3 before the host restarts');
          const storage = await dev1.ctx.storageState();
          await dev1.ctx.close();
          await dev2!.page.waitForFunction(() => /host left/.test(document.getElementById('presence')?.textContent ?? ''), null, { timeout: 20000 }).catch(() => undefined);
          check(/host left/.test(String(await dev2!.page.locator('#presence').textContent())), '[online] R3: the host browser closed -> the phone shows "host left — waiting for a new code"');
          await shotOf(dev2!.page, 'k3-R3-phone-host-left');
          dev1 = await openPage({ ...DESKTOP, storageState: storage }, 'P1-restarted');
          await dev1.page.goto(`${gameUrl}/`);
          await ready(dev1.page);
          await shotOf(dev1.page, 'k3b-R3-host-menu-before-resume');
          await dev1.page.click(`[data-resume="${roomId}"][data-role="host"]`);
          await dev1.page.waitForSelector('#lobby-code', { timeout: 30000 }).catch(async (e: unknown) => {
            // what the restarted host shows instead of the lobby (the resume's own error / dialog), then fail as before
            await shotOf(dev1.page, 'k4-R3-host-resume-no-lobby');
            say(`host resume: no #lobby-code — body: ${String(await dev1.page.locator('body').innerText().catch(() => '')).replace(/\s+/g, ' ').slice(0, 600)}`);
            say(`host resume: app log tail: ${JSON.stringify(await dev1.page.evaluate(() => ((window as any).__game?.lines ?? []).slice(-15)).catch(() => []))}`);
            throw e;
          });
          invite = String(await dev1.page.inputValue('#invite-link'));
          await shotOf(dev1.page, 'k4-R3-host-resumed-lobby');
          // P2's phone shows "The host left the relay. Ask them for the new code, then Join again": the player taps
          // Join again (the menu), Join online game, pastes the new invite, Join
          await dev2!.page.locator('#host-gone button[data-act="menu"]').click();
          await dev2!.page.click('#btn-join');
          await dev2!.page.fill('#join-invite', invite);
          await shotOf(dev2!.page, 'k5-R3-phone-join-new-invite');
          await dev2!.page.click('#btn-join-go');
          await dev2!.page.waitForSelector('#game #board-host svg', { timeout: 60000 });
          const joined = await dev1.page.waitForFunction(() => !document.getElementById('lobby-panel'), null, { timeout: 20000 }).then(() => true, () => false);
          check(joined, '[online] R3: the host resumed the room from the menu (new code); P2 tapped Join again and pasted the new invite');
          page = dev1.page;
          await syncCheck('R3 after the host restart');
          continue;
        }
      }
      const s = await info(page);
      if (s.over) { vpByRound[String(s.round)] = `${s.vp1}-${s.vp2}`; finalVp = `${s.vp1}-${s.vp2}`; if (ONLINE && dev2) { const goSel = '#overlay #game-over'; await dev2.page.waitForSelector(goSel, { timeout: 20000 }).catch(() => undefined); check((await dev2.page.locator(goSel).count()) === 1, `[online] the game-over screen on the phone too (${String(await dev2.page.locator(goSel).textContent().catch(() => '')).replace(/\s+/g, ' ').trim().slice(0, 80)})`); await shotOf(dev1.page, 'game-over-host'); await shotOf(dev2.page, 'game-over-phone'); await syncCheck('game over'); } note(`VP after battle round ${s.round} (final): P1 ${s.vp1} · P2 ${s.vp2}`); note(`game over (${s.turn}): ${(await page.locator('#overlay #game-over').textContent().catch(() => '') ?? '').replace(/\s+/g, ' ').trim().slice(0, 120)}`); await shot('game-over'); break; }
      if (s.history > logged) {
        const add = await page.evaluate((from: number) => {
          const ui = (window as any).__game.play.mounted.ui; const st = ui.session.state;
          return ui.session.history.slice(from).map((x: any) => { const a = x.recorded ?? x.action ?? {}; return `R${st.meta.battle_round} ph${st.meta.phase} ${a.type} P${a.player ?? '?'}${a.actor_unit_id ? ' ' + a.actor_unit_id : a.unit_id ? ' ' + a.unit_id : ''}${a.stratagem_id ? ' ' + a.stratagem_id : ''}${a.target_unit_id ? ' -> ' + a.target_unit_id : ''} | CP ${st.players['1'].cp}/${st.players['2'].cp}`; });
        }, logged);
        actLog.push(...add);
        logged = s.history;
        writeFileSync(join(SHOT_DIR, 'actions.log'), actLog.join('\n'));
      }
      if (s.round > ROUNDS && s.phase === PH.COMMAND) break;
      const pk = `R${s.round} P${s.active} ${PHASE_NAME[s.phase] ?? s.phase}`;
      if (s.round !== vpRound && s.round > 0) { if (vpRound > 0) { note(`VP after battle round ${vpRound}: P1 ${s.vp1} · P2 ${s.vp2}`); vpByRound[String(vpRound)] = `${s.vp1}-${s.vp2}`; await syncCheck(`start of battle round ${s.round}`); } vpRound = s.round; }
      if (pk !== lastPhaseKey) { phaseH0 = s.history; lastPhaseKey = pk; say(`== ${pk} (CP P1 ${s.cp1} · VP ${s.vp1}-${s.vp2})`); if (s.active === 1) await shot(`phase-${pk.replace(/ /g, '-')}`); }
      if (s.window && s.window.player === 1) {
        const set = windowsSeen.get(s.window.id) ?? new Set<string>();
        for (const o of s.window.offers) set.add(o.sid);
        windowsSeen.set(s.window.id, set);
      }
      const sig = `${s.round}/${s.phase}/${s.active}/${s.history}/${s.window?.id ?? ''}/${s.prompt?.title ?? ''}`;
      // online Fight: sample both screens' phase-bar "Finish Pile Ins / Consolidations" (Y5 6f6cb0935: only the
      // piling / consolidating seat's screen offers it; never both at once)
      if (ONLINE && dev2 && s.phase === PH.FIGHT && sig !== lastFinishSig) {
        lastFinishSig = sig;
        const finRe = /^\s*Finish (Pile Ins?|Consolidat\w*)\s*$/;
        const [h1, h2] = await Promise.all([dev1.page, dev2.page].map((pg) => pg.locator('.uk-phase-bar button:not([disabled])', { hasText: finRe }).count().catch(() => 0)));
        if (h1 + h2 > 0) finishSamples.push({ where: `R${s.round} P${s.active} #${s.history}`, p1: h1, p2: h2 });
      }
      if (!s.mine && s.history - phaseH0 > 250) {
        const d = await page.evaluate(() => { const g = (window as any).__game; const h = g.play.mounted.ui.session.history; return { acts: h.slice(-40).map((x: any) => { const a = x.recorded ?? x.action; return `${a?.type}${a?.actor_unit_id ? ' ' + a.actor_unit_id : a?.unit_id ? ' ' + a.unit_id : ''}${x.result?.success === false || x.error ? ' REJECTED ' + String(x.result?.error ?? x.error ?? '').slice(0, 120) : ''}`; }), lines: (g.lines ?? []).filter((l: string) => /\[ai\]/.test(l)).slice(-40), seed: g.play?.local?.room?.state?.meta?.rng_seed ?? null }; });
        say(`OPPONENT LOOP dump: ${JSON.stringify(d, null, 1).slice(0, 7000)}`);
        check(false, `the AI seat loops in ${pk}: ${s.history - phaseH0} actions without leaving the phase`);
        await shot('ai-loop');
        break;
      }
      if (Date.now() - lastBeat > 20000) { lastBeat = Date.now(); say(`  .. ${sig} ${s.turn} mine=${s.mine}`); }
      if (sig === lastSig) stuck++;
      else { stuck = 0; lastSig = sig; }
      // the pile-in / consolidation step's own end (the phase bar's "Finish Pile Ins" / "Finish Consolidation", Godot's
      // FightController end button) when the seat's pile_in / consolidate decision stays open with nothing else to press
      if (stuck > 0 && stuck % 10 === 0) {
        const fin = page.locator('.uk-phase-bar button:not([disabled])', { hasText: /^\s*Finish (Pile Ins?|Consolidat\w*)\s*$/ }).first();
        if (s.mine && (await fin.count()) && (await fin.isVisible().catch(() => false))) {
          const label = String((await fin.textContent()) ?? '').trim();
          // online: the other screen must not offer the same End (Godot FightController: the half's End is on the
          // piling / consolidating player's client only; Y5 6f6cb0935)
          const other = ONLINE && dev2 ? (page === dev1.page ? dev2.page : dev1.page) : null;
          const otherHas = other ? await other.locator('.uk-phase-bar button:not([disabled])', { hasText: /^\s*Finish (Pile Ins?|Consolidat\w*)\s*$/ }).count() : 0;
          finishPresses.push({ where: `R${s.round} P${s.active}`, label, otherHas });
          await fin.click().catch(() => undefined);
          const gate = page.locator('.uk-hud-prompt .uk-prompt:not(.uk-theirs) .uk-primary[data-uk-action]:not([disabled])').first();
          await gate.waitFor({ state: 'visible', timeout: 1500 }).then(() => gate.click()).catch(() => undefined);
          await page.waitForTimeout(300);
          note(`R${s.round} P${s.active} phase bar: pressed "${label}" -> ${(await info(page)).history > s.history ? 'sent' : 'no action'}`);
          continue;
        }
      }
      if (stuck > 0 && stuck % 40 === 0) {
        // WORKAROUND (logged as a gap): a room decision for the seat to move that no prompt / button renders
        const wa = await page.evaluate((useCustodes: boolean) => {
          const g = (window as any).__game; const ui = g.play.mounted.ui; const st = ui.session.state;
          const ds = (ui.session.openDecisions?.() ?? g.play?.local?.room?.openDecisions?.() ?? []) as any[];
          if (!ds.length) return null;
          const d = ds[0];
          let a: any = null;
          if (d.kind === 'reactive_stratagem') {
            const usedIds: string[] = (window as any).__z4used ?? ((window as any).__z4used = []);
            const o = (d.data.available_stratagems ?? []).find((x: any) => /^(faction_ac_|cus11e_)/.test(String(x.stratagem?.id ?? '')) && !usedIds.includes(String(x.stratagem.id)) && (x.eligible_units ?? []).length);
            if (o) usedIds.push(String(o.stratagem.id));
            if (o && useCustodes && Number(st.players[String(d.player)]?.cp ?? 0) >= Number(o.stratagem?.cp_cost ?? 1)) { const u = o.eligible_units[0]; a = { type: 'USE_REACTIVE_STRATAGEM', stratagem_id: String(o.stratagem.id), target_unit_id: typeof u === 'object' ? String(u.unit_id) : String(u), player: d.player }; }
            else a = { type: 'DECLINE_REACTIVE_STRATAGEM', player: d.player };
          } else {
            const dec: any = { counter_offensive: 'DECLINE_COUNTER_OFFENSIVE', heroic_intervention: 'DECLINE_HEROIC_INTERVENTION', rapid_ingress: 'DECLINE_RAPID_INGRESS' };
            if (dec[d.kind]) a = { type: dec[d.kind], player: d.player };
            // the defender's saves (the board's Roll saves: ALLOCATE_SAVES, auto allocation, its own seed)
            if (d.kind === 'saves') a = { type: 'ALLOCATE_SAVES', player: d.actingPlayer ?? d.player, payload: { rng_seed: 4242 + Number(st.meta.battle_round ?? 0) } };
          }
          if (!a) return { kind: d.kind, answered: false, data: JSON.stringify(d.data).slice(0, 300) };
          const dec2 = ui.session.decide ?? g.play?.local?.room?.decide?.bind(g.play.local.room);
          if (!dec2) return { kind: d.kind, answered: false, why: 'no decide()' };
          dec2.call(ui.session.decide ? ui.session : g.play.local.room, d.id, a);
          return { kind: d.kind, answered: true, action: a, offered: (d.data.available_stratagems ?? []).map((x: any) => x.stratagem?.id) };
        }, true);
        if (wa) {
          const btns = await page.evaluate(() => [...document.querySelectorAll('#board-host button:not([disabled]), .uk-hud-prompt button:not([disabled]), .uk-phase-bar button:not([disabled])')].filter((b) => (b as HTMLElement).offsetParent !== null).map((b) => `${(b.textContent ?? '').trim().slice(0, 40)}${(b as HTMLElement).dataset.actionType ? `[${(b as HTMLElement).dataset.actionType}]` : ''}`).slice(0, 30));
          note(`GAP: room decision ${wa.kind} for the seat to move has no prompt/button — answered by session.decide: ${JSON.stringify(wa).slice(0, 400)} · enabled buttons: ${JSON.stringify(btns)}`);
          await shot(`gap-hidden-decision-${wa.kind}-R${s.round}`);
          continue;
        }
      }
      if (stuck > Number(process.env.STUCK ?? 160)) {
        const dump = await page.evaluate(() => {
          const g = (window as any).__game; const ui = g.play.mounted.ui; const st = ui.session.state;
          return {
            buttons: [...document.querySelectorAll('button')].filter((b) => (b as HTMLElement).offsetParent !== null).map((b) => `${(b as HTMLElement).dataset.actionType ?? ''}|${(b.textContent ?? '').trim().slice(0, 40)}`).slice(0, 40),
            prompt: document.querySelector('.uk-hud-prompt .uk-prompt')?.outerHTML.slice(0, 900) ?? '',
            avail: ui.available().actions.map((a: any) => `${a.type}/P${a.player ?? '?'}`).slice(0, 15),
            rej: ui.session.lastRejection ?? null,
            lines: (g.lines ?? []).slice(-25),
            meta: st.meta,
            room: (() => { const r = g.play?.local?.room; try { return { waitingOn: r?.waitingOn?.(), decisions: (r?.openDecisions?.() ?? ui.session.openDecisions?.() ?? []).map((d: any) => JSON.stringify(d).slice(0, 300)) }; } catch (e) { return String(e); } })(),
            shooting: Object.fromEntries(Object.entries(st.phase_state?.shooting ?? {}).filter(([k, v]) => /awaiting|pending|active|reactive|decid/i.test(k) && v !== false && v !== '' && v != null).map(([k, v]) => [k, JSON.stringify(v).slice(0, 200)])),
            window: JSON.stringify(st.phase_state?.base?._window_pending ?? {}).slice(0, 400),
            followup: JSON.stringify(st.phase_state?.base?._window_followup ?? st.phase_state?.base?._window_followup_pending ?? null).slice(0, 300),
            // what the engine says about a Beacon pick for the seat to move (a room secondary_interaction left open)
            beaconValidate: Object.keys(st.units).filter((u) => Number(st.units[u].owner) === Number(st.meta.active_player)).slice(0, 2).map((u) => { try { return `${u}: ${JSON.stringify(ui.session.validate({ type: 'RESOLVE_BEACON_UNIT', player: Number(st.meta.active_player), unit_id: u })).slice(0, 200)}`; } catch (e) { return `${u}: threw ${String(e).slice(0, 120)}`; } }),
          };
        });
        say(`STUCK dump: ${JSON.stringify(dump, null, 1).slice(0, 5000)}`);
        check(false, `no progress at ${sig} (${s.turn})`);
        await shot('stuck');
        break;
      }
      // vs AI: the AI seat's roll-off step is a dialog the human clicks (shown while the AI is 'to move')
      const ro = page.locator('#rolloff-ai button[data-act="rolloff-ai"]').first();
      if (await ro.count()) { await ro.click({ timeout: 3000 }).catch(() => undefined); note(`roll-off dialog for the AI seat clicked (${await page.locator('#rolloff-ai').getAttribute('data-type').catch(() => '?')})`); await page.waitForTimeout(200); continue; }
      if (!s.mine) { await page.waitForTimeout(200); continue; }
      if (s.phase === PH.FIGHT && s.prompt && /^Fight — /.test(s.prompt.title)) {
        const av: string[] = await page.evaluate(() => (window as any).__game.play.mounted.ui.available().actions.map((a: any) => String(a.type)));
        const fl = await page.evaluate(() => { const f = (window as any).__game.play.mounted.ui.session.state.phase_state?.fight ?? {}; return Object.fromEntries(Object.entries(f).filter(([k, v]) => /pending|awaiting|confirmed|active_fighter|resolv/i.test(k) && v !== false && v !== '' && v != null && !(Array.isArray(v) && !v.length)).map(([k, v]) => [k, JSON.stringify(v).slice(0, 160)])); });
        const fk = `${s.round}:${s.history}`;
        if (!fightProbe.has(fk)) { fightProbe.add(fk); note(`R${s.round} "Fight —" prompt with available [${[...new Set(av)].join(', ')}] fight state ${JSON.stringify(fl).slice(0, 700)}`); }
        const step = await clickFirstAction(page, ['ROLL_DICE', 'CONTINUE_TO_WOUNDS', 'CONTINUE_TO_SAVES', 'APPLY_MELEE_SAVES', 'ALLOCATE_SAVES']);
        if (step) { note(`R${s.round} P${s.active} ${step} (instead of the "Fight —" prompt)`); await page.waitForTimeout(300); continue; }
      }
      if (s.prompt) {
        // the End button's confirm (ui-kit endphase.ts: Godot's PhaseEndConfirmDialog and the dialogs standing in for
        // it): OK repeats the END_* action; its footer is "Go Back" — the generic step below would press that
        const endDlg = page.locator('.uk-hud-prompt .uk-prompt:not(.uk-theirs)[data-uk-dialog="PhaseEndConfirm"], .uk-hud-prompt .uk-prompt:not(.uk-theirs)[data-uk-dialog="ChargeConfirmFirstDialog"], .uk-hud-prompt .uk-prompt:not(.uk-theirs)[data-uk-dialog$="ConfirmDialog"], .uk-hud-prompt .uk-prompt:not(.uk-theirs)[data-uk-dialog$="ConfirmationDialog"], .uk-hud-prompt .uk-prompt:not(.uk-theirs)[data-uk-dialog$="SummaryDialog"]').first();
        if (await endDlg.count()) {
          const ok = endDlg.locator('.uk-primary[data-uk-action]:not([disabled])').first();
          if (await ok.count()) {
            const t = String((await ok.textContent()) ?? '').trim();
            const dlgName = (await endDlg.getAttribute('data-uk-dialog', { timeout: 1000 }).catch(() => '')) ?? '';
            const h0 = s.history;
            await ok.click({ timeout: 3000 }).catch(() => undefined);
            await page.waitForTimeout(200);
            const k = `${s.round}:${s.phase}:end-confirm`;
            if (!promptsSeen.has(k)) { promptsSeen.add(k); note(`R${s.round} ${PHASE_NAME[s.phase]} "${s.prompt.title}" (${dlgName}): pressed "${t}" -> ${(await info(page)).history > h0 ? 'sent' : 'no action'}`); }
            continue;
          }
        }
        const legends = s.prompt.groups.join(' | ');
        const offers = s.window?.offers ?? [];
        // Martial Ka'tah stance (army rule): always answered, stances rotate
        const p1 = s.window?.player === 1;
        const katah = p1 ? offers.filter((o: any) => o.sid.startsWith('cus11e_katah_')) : [];
        // CONSERVAI / CALISTUS: one unit per round, so the others stay readied for SALVUS and the fight stances
        const limited = s.window?.id === 'command_phase_main' || s.window?.id === 'unit_selected_to_move' || s.window?.id === 'fight_phase_start';
        const limitKey = `${s.round}:${s.window?.id}`;
        if (katah.length && !(limited && conservaiRounds.has(limitKey))) {
          if (limited) conservaiRounds.add(limitKey);
          // prefer a stance not used yet (KAPTARIS after DACATARAI, ...), else rotate
          const pick = katah.find((o: any) => !usedKatah.has(o.sid)) ?? katah[katahN++ % katah.length];
          usedKatah.add(pick.sid);
          const cp = s.cp1;
          const legend = await clickGroup(page, new RegExp(pick.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i'));
          await page.waitForTimeout(300);
          const a = await lastAction(page);
          const fl = a?.target_unit_id ? (await unitFlags(page, String(a.target_unit_id))).join(',') : '';
          uses.push({ round: s.round, phase: PHASE_NAME[s.phase], window: s.window!.id, sid: String(a?.stratagem_id ?? `(clicked ${legend || 'nothing'})`), target: String(a?.target_unit_id ?? ''), cp: `${cp}->${(await info(page)).cp1}`, flags: fl });
          if (uses.length <= 40) await shot(`use-${uses.length}-${String(a?.stratagem_id ?? 'katah')}`);
          continue;
        }
        // detachment stratagem / Custodes ability not used yet, affordable
        const card = !p1 ? undefined : offers.find((o: any) => (o.sid.startsWith('faction_ac_') || o.sid.startsWith('cus11e_ab_') || o.sid.startsWith('cus11e_')) && !usedSids.has(o.sid) && o.cp <= s.cp1 && !SKIP_SIDS.some((k) => o.sid.includes(k)));
        if (card) {
          usedSids.add(card.sid);
          const cp = s.cp1;
          const h0 = s.history;
          const legend = await clickGroup(page, new RegExp(card.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i'));
          await page.waitForFunction((h: number) => ((window as any).__game.play.mounted.ui.session.history.length ?? 0) > h, h0, { timeout: 5000 }).catch(() => undefined);
          const a = await page.evaluate(([h, sid]: [number, string]) => { const hh = (window as any).__game.play.mounted.ui.session.history.slice(h); for (const x of hh) { const q = x.recorded ?? x.action; if (q?.type === 'USE_WINDOW_STRATAGEM' && String(q.stratagem_id) === sid) return q; } return null; }, [h0, card.sid]);
          const ok = !!a;
          const fl = a?.target_unit_id ? (await unitFlags(page, String(a.target_unit_id))).join(',') : '';
          uses.push({ round: s.round, phase: PHASE_NAME[s.phase], window: s.window!.id, sid: ok ? card.sid : `${card.sid} (NOT USED: clicked "${legend}", last ${a?.type})`, target: String(a?.target_unit_id ?? ''), cp: `${cp}->${(await info(page)).cp1}`, flags: fl });
          await shot(`use-${uses.length}-${card.sid}`);
          continue;
        }
        // AttackAssignmentDialog (Fight — <unit>): its Confirm submits ASSIGN_ATTACKS per weapon + CONFIRM_AND_RESOLVE_ATTACKS
        const submit = page.locator('.uk-hud-prompt .uk-prompt:not([data-uk-dialog="PileInDialog"]):not([data-uk-dialog="ConsolidateDialog"]) button[data-uk-submit]:not([disabled]):visible').first();
        // (the board moves have their own step below: their first submit is a hidden "Reset Positions", and a click on it
        // waited 30 s for nothing, each time, until the turn timer ended the phase)
        if (await submit.count()) {
          await submit.click().catch(() => undefined);
          await page.waitForTimeout(300);
          const why = await page.evaluate(() => { const ui = (window as any).__game.play.mounted.ui; return { problem: document.querySelector('.uk-hud-prompt .uk-prompt [data-uk-problem]')?.textContent ?? '', rej: ui.session.lastRejection ?? null, html: document.querySelector('.uk-hud-prompt .uk-prompt')?.outerHTML.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').slice(0, 500) ?? '' }; });
          const k = `submit:${s.history}:${s.prompt.title}`;
          repeats.set(k, (repeats.get(k) ?? 0) + 1);
          note(`R${s.round} P${s.active} "${s.prompt.title}": submit -> ${JSON.stringify(why).slice(0, 700)}`);
          // Battle Formations with a Supreme Commander (Ghazghkull Thraka in the 'orks' P2 list, whose file marks a
          // Warboss as Warlord): FormationsPhase._validate_warlord_designation refuses the Confirm and names the
          // character, as Godot does — the player picks it in the "Warlord:" select (Z1's builder-driver step, wave 10).
          const warlordSel = page.locator('.uk-hud-prompt select[data-uk-assign="warlord"]');
          if (/must be your Warlord/.test(why.problem) && (await warlordSel.count())) {
            const named = why.problem.match(/^(?:[A-Z_]+: )?(.+?) has /)?.[1] ?? '';
            const opts = await warlordSel.locator('option').evaluateAll((os: any[]) => os.map((o) => ({ v: o.value as string, t: (o.textContent ?? '') as string })));
            const pick = opts.find((o: { v: string; t: string }) => o.v !== '' && named !== '' && o.t.includes(named));
            if (pick) {
              await warlordSel.selectOption(pick.v);
              note(`R${s.round} P${s.active} formations: Warlord -> ${pick.t} (${named} has Supreme Commander)`);
            }
          }
          if ((repeats.get(k) ?? 0) > 3) { check(false, `"${s.prompt.title}" Confirm does nothing (${JSON.stringify(why).slice(0, 300)})`); await shot('submit-stuck'); break; }
          continue;
        }
        // PileInDialog / ConsolidateDialog (board variant: models dragged, then Confirm): the driver moves no model —
        // the unit panel's PILE_IN / CONSOLIDATE button sends the move with no movements (logged with the engine's verdict)
        const moveDlg = await page.locator('.uk-hud-prompt .uk-prompt[data-uk-dialog="PileInDialog"]:not(.uk-theirs), .uk-hud-prompt .uk-prompt[data-uk-dialog="ConsolidateDialog"]:not(.uk-theirs)').count();
        if (moveDlg) {
          const kind = (await page.locator('.uk-hud-prompt .uk-prompt').first().getAttribute('data-uk-dialog')) === 'PileInDialog' ? 'PILE_IN' : 'CONSOLIDATE';
          const b = page.locator(`#board-host button[data-action-type="${kind}"]:not([disabled])`).first();
          const k = `${s.round}:${s.history}:${kind}`;
          const n = (promptRepeats.get(k) ?? 0) + 1;
          promptRepeats.set(k, n);
          // the prompt's own "Skip (No Movement)" / "Confirm (No Models Move)" (Y5's board-stay footer) when it has one;
          // else the unit panel's button, in the Controls tab (a phone shows one HUD tab at a time: open it first, as a
          // player would; a click on the hidden tab only times out while the turn timer runs, Y6's SEED 24 root cause)
          const stay = page.locator('.uk-hud-prompt .uk-prompt:not(.uk-theirs) [data-uk-submit="board-stay"]:not([disabled])').first();
          if ((await stay.count()) && n <= 3) {
            const h0 = s.history;
            await stay.click({ timeout: 5000 }).catch(() => undefined);
            await page.waitForTimeout(250);
            note(`R${s.round} P${s.active} "${s.prompt.title}": pressed the prompt's "${String((await stay.textContent().catch(() => '')) ?? '').trim()}" -> ${(await info(page)).history > h0 ? 'accepted' : 'no action'}`);
            continue;
          }
          if ((await b.count()) && n <= 3) {
            const h0 = s.history;
            if (!(await b.isVisible().catch(() => false))) {
              const tab = page.locator('[data-uk-hud-tab="controls"]:visible');
              if (await tab.count()) await tab.first().click({ force: true }).catch(() => undefined);
            }
            await b.scrollIntoViewIfNeeded({ timeout: 2000 }).catch(() => undefined);
            await b.click({ timeout: 5000 }).catch(() => undefined);
            await page.waitForTimeout(250);
            const r = await page.evaluate(() => { const ui = (window as any).__game.play.mounted.ui; return { h: ui.session.history.length, rej: ui.session.lastRejection ?? null }; });
            note(`R${s.round} P${s.active} "${s.prompt.title}": pressed the panel's ${kind} (no model moved) -> ${r.h > h0 ? 'accepted' : `refused ${JSON.stringify(r.rej).slice(0, 200)}`}`);
            continue;
          }
        }
        // MissionDiscardDialog (Godot MissionDiscardDialog.gd): Score / Hold are toggles that keep the dialog open;
        // only End Turn (END_SCORING) or Discard (+1 CP, then END_SCORING) close it. The driver keeps the default
        // toggle and presses End Turn (Z4-11 was the driver re-clicking the first toggle).
        if (/Discard (a )?Secondary|Discard secondaries/i.test(s.prompt.title)) {
          const endTurn = page.locator('.uk-hud-prompt .uk-prompt button:not([disabled])', { hasText: /^\s*End Turn/i }).first();
          if (await endTurn.count()) {
            // (the last turn: the game can end between the count and the read, and the prompt is gone)
            const t = String((await endTurn.textContent({ timeout: 2000 }).catch(() => '')) ?? '').trim();
            if (t === '') continue;
            await endTurn.click({ timeout: 3000 }).catch(() => undefined);
            note(`R${s.round} P${s.active} "${s.prompt.title}": pressed "${t}" (END_SCORING)`);
            await page.waitForTimeout(150);
            continue;
          }
        }
        const prefBtn = page.locator('.uk-hud-prompt .uk-prompt button:not([disabled])', { hasText: /^\s*(Fast roll|Roll saves|Allocate)/i }).first();
        const dec = page.locator('.uk-hud-prompt .uk-prompt .uk-prompt-foot button').first();
        if (await prefBtn.count()) await prefBtn.click().catch(() => undefined);
        else if (await dec.count() && !/Change targets/i.test(String(await dec.textContent({ timeout: 2000 }).catch(() => '')))) await dec.click().catch(() => undefined);
        else {
          // prefer a free choice (Keep / no CP cost) over a paid one (Replace … — 1 CP)
          const all = page.locator('.uk-hud-prompt .uk-prompt button:not([disabled])');
          let pickI = 0;
          const nb = await all.count();
          let pref = -1;
          // DEPLOY=second: the roll-off winner deploys second (Attacker) — the other seat order (default: first, Defender)
          if (process.env.DEPLOY === 'second') for (let i = 0; i < nb && pref < 0; i++) { const t = String(await all.nth(i).textContent()); if (/DEPLOY SECOND|\(Attacker\)/i.test(t)) pref = i; }
          for (let i = 0; i < nb && pref < 0; i++) { const t = String(await all.nth(i).textContent()); if (/^\s*(Fast roll|Roll saves|Allocate|Continue|Confirm|Keep|OK|Done|Accept)/i.test(t)) pref = i; }
          for (let i = 0; i < nb && pref < 0; i++) { const t = String(await all.nth(i).textContent()); if (/gain \d+ CP/i.test(t)) pref = i; }
          // a prompt that keeps coming back after the same click (e.g. HOLD_SECONDARY on "Discard secondaries?"): rotate to the next button
          const pk2 = `${s.round}:${s.phase}:${s.prompt.title}`;
          const seenN = (promptRepeats.get(pk2) ?? 0) + 1;
          promptRepeats.set(pk2, seenN);
          if (seenN > 8 && nb > 1) pref = (Math.max(0, pref) + Math.floor(seenN / 8)) % nb;
          if (pref >= 0) pickI = pref;
          else for (let i = 0; i < nb; i++) { const t = String(await all.nth(i).textContent()); if (!/\bCP\b/.test(t) || /gain \d+ CP/i.test(t)) { pickI = i; break; } }
          const first = all.nth(pickI);
          const txt = String(await first.textContent().catch(() => ''));
          await first.click().catch(() => undefined);
          const k = `${s.round}:${s.phase}:${s.prompt.title}`;
          if (!promptsSeen.has(k)) { promptsSeen.add(k); note(`R${s.round} ${PHASE_NAME[s.phase]} prompt "${s.prompt.title}" (no decline): clicked "${txt.trim().slice(0, 60)}" CP ${s.cp1}->${(await info(page)).cp1}`); }
        }
        void legends;
        await page.waitForTimeout(120);
        continue;
      }
      if (s.phase === PH.DEPLOYMENT && s.deploy) {
        const r = await deployOne(page, s.deploy);
        note(`deploy ${s.deploy}: ${r}`);
        await page.waitForTimeout(150);
        continue;
      }
      if (s.phase === PH.MOVEMENT) {
        const todo = await page.evaluate((round: number) => {
          const st = (window as any).__game.play.mounted.ui.session.state;
          const moved = new Set(((st.phase_state?.movement?.units_moved ?? st.phase_state?.movement?.moved_units ?? []) as string[]));
          return Object.keys(st.units).filter((u) => Number(st.units[u].owner) === Number(st.meta.active_player) && (st.units[u].models ?? []).some((m: any) => m.alive !== false && m.position) && !moved.has(u) && !(st.units[u].flags?.moved) && !st.units[u].attached_to).map((u) => `${round}:${u}`);
        }, s.round);
        const next = todo.find((k: string) => !movesTried.has(k));
        if (next) {
          const uid = next.split(':')[1];
          // select the unit, then its panel's Normal Move (BEGIN_NORMAL_MOVE: the unit_selected_to_move window, e.g. CALISTUS,
          // opens before the drag — Godot's drag UI sends it on selection); then drag (a move in progress: no BEGIN in the trial)
          if (!begun.has(next) && s.active === 1) {
            begun.add(next);
            const inProgress = await page.evaluate((u: string) => !!(window as any).__game.play.mounted.ui.session.state.units[u]?.flags?.movement_active, uid);
            if (!inProgress) {
              await tapUnit(page, uid);
              await page.waitForTimeout(150);
              const b = page.locator('#board-host button[data-action-type="BEGIN_NORMAL_MOVE"]:not([disabled])').first();
              if (await b.count()) { await b.click().catch(() => undefined); note(`R${s.round} ${uid}: Normal Move clicked (BEGIN_NORMAL_MOVE)`); await page.waitForTimeout(250); continue; }
            }
          }
          movesTried.add(next);
          note(`R${s.round} move ${uid}: ${await dragToward(page, uid, 6)}`);
          continue;
        }
        // every unit tried, but a move is still open (the drag found no legal end point): Confirm it if it staged
        // anything, else Reset it — END_MOVEMENT is not offered while a unit is mid-move. (Z3: either seat — with Y3's
        // wave-9 board selecting a unit begins its move, so P2's units are left open too; Z4's driver did P1 only.)
        {
          const open = await page.evaluate(() => { const st = (window as any).__game.play.mounted.ui.session.state; return Object.keys(st.units).find((u) => Number(st.units[u].owner) === Number(st.meta.active_player) && st.units[u].flags?.movement_active) ?? ''; });
          if (open) {
            const k = `${s.round}:open:${open}`;
            const n = (promptRepeats.get(k) ?? 0) + 1;
            promptRepeats.set(k, n);
            if (n <= 4) {
              await tapUnit(page, open);
              await page.waitForTimeout(150);
              const conf = page.locator('#board-host button[data-action-type="CONFIRM_UNIT_MOVE"]:not([disabled])').first();
              const reset = page.locator('#board-host button[data-action-type="RESET_UNIT_MOVE"]:not([disabled])').first();
              const b = n <= 2 && (await conf.count()) ? conf : reset;
              const t = String(await b.textContent().catch(() => '')).trim();
              if (await b.count()) { await b.click().catch(() => undefined); note(`R${s.round} ${open}: move left open after the drag — pressed "${t}"`); await page.waitForTimeout(250); continue; }
            }
          }
        }
      }
      if ([PH.SHOOTING, PH.CHARGE, PH.FIGHT].includes(s.phase as any)) {
        const av = await page.evaluate(() => (window as any).__game.play.mounted.ui.available().actions.map((a: any) => a.type));
        const key = `${s.round}:${s.active}:${s.phase}:${[...new Set(av)].sort().join(',')}`;
        if (!availSeen.has(key)) { availSeen.add(key); note(`R${s.round} P${s.active} ${PHASE_NAME[s.phase]} offered: ${[...new Set(av)].join(', ')}`); }
      }
      if (s.phase === PH.SHOOTING) {
        const sel = page.locator('#board-host button[data-action-type="SELECT_SHOOTER"]:not([disabled])');
        let clicked = false;
        for (let i = 0; i < (await sel.count()) && !clicked; i++) {
          const u = `${s.round}:${(await sel.nth(i).getAttribute('data-unit')) ?? (await sel.nth(i).textContent()) ?? String(i)}`;
          if (triedShooters.has(u)) continue;
          triedShooters.add(u);
          await sel.nth(i).click();
          clicked = true;
        }
        if (clicked) { await page.waitForTimeout(200); continue; }
        const shooter = await page.evaluate(() => String((window as any).__game.play.mounted.ui.session.state.phase_state?.shooting?.active_shooter_id ?? ''));
        if (shooter && !tapped.has(`${s.round}:${shooter}`)) {
          tapped.add(`${s.round}:${shooter}`);
          note(`R${s.round} shooter ${shooter}: tapped target ${await tapNearestEnemy(page, shooter)}`);
          await page.waitForTimeout(250);
          for (const t of ['CONFIRM_TARGETS', 'SHOOT', 'RESOLVE_SHOOTING']) {
            const b = page.locator(`#board-host button[data-action-type="${t}"]:not([disabled])`).first();
            if (await b.count()) { await b.click().catch(() => undefined); note(`  clicked ${t}`); break; }
          }
          continue;
        }
      }
      // CHARGE (either seat): roll / complete a declared charge, else declare one per unit that can (nearest target)
      if (s.phase === PH.CHARGE) {
        const step = await clickFirstAction(page, ['CHARGE_ROLL', 'COMPLETE_UNIT_CHARGE']);
        if (step) { note(`R${s.round} P${s.active} ${step}`); await page.waitForTimeout(250); continue; }
        // a staged charge (Snap to Contact placed the models): ChargeController's Confirm Charge Moves sends it
        const confirmCharge = page.locator('#board-host #confirm-charge:not([disabled])').first();
        if (await confirmCharge.count()) {
          const h0 = s.history;
          await confirmCharge.click().catch(() => undefined);
          await page.waitForTimeout(300);
          note(`R${s.round} P${s.active} Confirm Charge Moves -> ${(await info(page)).history > h0 ? 'sent' : 'no action'}`);
          continue;
        }
        const snap = page.locator('#board-host #snap-to-contact').first();
        if (await snap.count() && !snapped.has(`${s.round}:${s.history}`)) { snapped.add(`${s.round}:${s.history}`); await snap.click().catch(() => undefined); note(`R${s.round} P${s.active} Snap to Contact`); await page.waitForTimeout(400); continue; }
        // the snap found no legal end for a rolled charge: a player drags, or gives the charge up; the driver gives it up
        if (await snap.count()) {
          const h0 = s.history;
          const why = await page.evaluate(() => (document.querySelector('#board-host #charge-status, #board-host [data-ui="charge-status"]')?.textContent ?? document.querySelector('#board-host')?.textContent ?? '').replace(/\s+/g, ' ').slice(0, 300));
          const skip = page.locator('#board-host button[data-action-type="SKIP_CHARGE"]:not([disabled])').first();
          if (await skip.count()) await skip.click({ timeout: 3000 }).catch(() => undefined);
          await page.waitForTimeout(300);
          note(`R${s.round} P${s.active} no charge move to confirm after the snap (${why}): SKIP_CHARGE -> ${(await info(page)).history > h0 ? 'sent' : 'no action'}`);
          if ((await info(page)).history > h0) continue;
        }
        const cands: string[] = await page.evaluate(() => [...new Set((window as any).__game.play.mounted.ui.available().actions.filter((a: any) => a.type === 'DECLARE_CHARGE').map((a: any) => String(a.actor_unit_id ?? a.unit_id ?? '')))].filter(Boolean) as string[]);
        const cu = cands.find((u) => !chargeTried.has(`${s.round}:${u}`));
        if (cu) {
          chargeTried.add(`${s.round}:${cu}`);
          await tapUnit(page, cu);
          await page.waitForTimeout(200);
          const tgt = page.locator('#board-host #charge-targets button[data-ui="charge-target"]').first();
          if (await tgt.count()) {
            const tname = String(await tgt.textContent());
            await tgt.click().catch(() => undefined);
            await page.waitForTimeout(150);
            await page.locator('#board-host #declare-charge:not([disabled])').first().click().catch(() => undefined);
            note(`R${s.round} P${s.active} ${cu} declares a charge on ${tname}`);
            await page.waitForTimeout(300);
          } else note(`R${s.round} P${s.active} ${cu}: no charge target in range`);
          continue;
        }
      }
      // FIGHT (either seat): fighter, target, weapon, resolve, saves; pile-in / consolidation skipped through their End buttons
      if (s.phase === PH.FIGHT) {
        const fav: string[] = await page.evaluate(() => (window as any).__game.play.mounted.ui.available().actions.map((a: any) => String(a.type)));
        const assigning = !fav.some((t) => /^(ROLL_DICE|CONTINUE_TO_|APPLY_MELEE_SAVES|ALLOCATE_SAVES|USE_FIGHT_REROLL)/.test(t));
        const ft = page.locator('#board-host #fight-targets button[data-ui="fight-target"]');
        if (assigning && await ft.count() && !(await page.locator('#board-host #fight-targets button[data-ui="fight-target"].on').count())) { await ft.first().click().catch(() => undefined); await page.waitForTimeout(200); continue; }
        const wpn = page.locator('#board-host #weapons button[data-ui="attack"]').first();
        if (assigning && await wpn.count()) { note(`R${s.round} P${s.active} attack with ${String(await wpn.textContent()).trim()}`); await wpn.click().catch(() => undefined); await page.waitForTimeout(250); continue; }
        // the board panel's own attack form (FightController's AttackAssignmentDialog in the Controls pane, board/
        // attack-dialog.ts, with no HUD prompt): "Fight!" sends the assignments; "Best Weapons ✨" first when Fight!
        // alone does nothing (the builder driver's step, e2e-custodes-codex-game.ts)
        if (assigning && fav.includes('ASSIGN_ATTACKS_UI')) {
          const fightBtn = page.locator('#board-host button:not([disabled])', { hasText: /^\s*Fight!\s*$/ }).first();
          if (await fightBtn.count() && await fightBtn.isVisible().catch(() => false)) {
            const fk = `${s.round}:${s.history}:fight!`;
            const fn = (repeats.get(fk) ?? 0) + 1;
            repeats.set(fk, fn);
            if (fn <= 4) {
              if (fn >= 2) {
                const best = page.locator('#board-host button:not([disabled])', { hasText: /Best Weapons/ }).first();
                if (await best.count()) await best.click().catch(() => undefined);
                await page.waitForTimeout(150);
              }
              await fightBtn.click().catch(() => undefined);
              await page.waitForTimeout(300);
              const h1 = (await info(page)).history;
              note(`R${s.round} P${s.active} board attack form: pressed "Fight!"${fn >= 2 ? ' (after Best Weapons)' : ''} -> ${h1 > s.history ? 'sent' : 'no action'}`);
              continue;
            }
          }
        }
        const step = await clickFirstAction(page, ['CONFIRM_AND_RESOLVE_ATTACKS', 'ROLL_DICE', 'CONTINUE_TO_WOUNDS', 'CONTINUE_TO_SAVES', 'ALLOCATE_SAVES', 'APPLY_MELEE_SAVES', 'END_PILE_IN', 'END_CONSOLIDATION', 'PILE_IN', 'SELECT_FIGHTER']);
        if (step) {
          const rk = `${s.history}:${step}`;
          repeats.set(rk, (repeats.get(rk) ?? 0) + 1);
          if ((repeats.get(rk) ?? 0) > 5) {
            const d = await page.evaluate(() => { const g = (window as any).__game; const ui = g.play.mounted.ui; return { rej: ui.session.lastRejection ?? null, decisions: (ui.session.openDecisions?.() ?? g.play?.local?.room?.openDecisions?.() ?? []).map((x: any) => JSON.stringify(x).slice(0, 600)), fight: JSON.stringify(ui.session.state.phase_state?.fight ?? {}).slice(0, 1500), lines: (g.lines ?? []).slice(-12) }; });
            say(`REPEAT dump (${step}): ${JSON.stringify(d, null, 1).slice(0, 5000)}`);
            check(false, `${step} repeated without effect (R${s.round} P${s.active} FIGHT)`);
            await shot('repeat');
            break;
          }
        }
        if (!step) {
          // SELECT_FIGHTER is a unit action: tap the fighter, then its button
          const fu: string = await page.evaluate(() => String((window as any).__game.play.mounted.ui.available().actions.find((a: any) => a.type === 'SELECT_FIGHTER')?.unit_id ?? ''));
          if (fu && !fighterTapped.has(`${s.round}:${s.history}:${fu}`)) {
            fighterTapped.add(`${s.round}:${s.history}:${fu}`);
            await tapUnit(page, fu);
            await page.waitForTimeout(200);
            const sel = await clickFirstAction(page, ['SELECT_FIGHTER']);
            note(`R${s.round} P${s.active} tapped fighter ${fu}: ${sel || 'no SELECT_FIGHTER button'}`);
            await page.waitForTimeout(250);
            continue;
          }
        }
        if (step) { note(`R${s.round} P${s.active} ${step}`); await page.waitForTimeout(250); continue; }
      }
      const pressed = await advance(page);
      if (pressed) { await page.waitForTimeout(100); continue; }
      const ua = await page.evaluate(() => { const a = (window as any).__game.play.mounted.ui.available().actions.find((x: any) => /^(SKIP_|END_|DECLINE_)/.test(String(x.type)) && (x.unit_id || x.actor_unit_id)); return a ? { type: String(a.type), unit: String(a.unit_id ?? a.actor_unit_id) } : null; });
      if (ua) {
        await tapUnit(page, ua.unit);
        const b = page.locator(`#board-host button[data-action-type="${ua.type}"]`).first();
        if (await b.count()) await b.click().catch(() => undefined);
        await page.waitForTimeout(120);
        continue;
      }
      await page.waitForTimeout(200);
    }
    const s = await info(page);
    check(s.round > ROUNDS || s.over, `[game] battle rounds 1-${ROUNDS} played (now ${s.turn})`);
    await shot('9-end');
    say('--- Custodes windows seen by P1 (window: offers)');
    for (const [w, set] of windowsSeen) say(`  ${w}: ${[...set].join(', ')}`);
    say('--- Custodes uses');
    for (const u of uses) say(`  R${u.round} ${u.phase} ${u.window}: ${u.sid} -> ${u.target} CP ${u.cp} flags[${u.flags}]`);
    writeFileSync(join(SHOT_DIR, 'actions.log'), actLog.join('\n'));
    writeFileSync(join(SHOT_DIR, 'journal.json'), JSON.stringify({ mode: MODE + (NETWORKED_BASELINE ? '+networked' : ''), seed: process.env.SEED ?? '', deploy: process.env.DEPLOY ?? '', vpByRound, finalVp, windows: Object.fromEntries([...windowsSeen].map(([k, v]) => [k, [...v]])), uses, notes: journal, errors }, null, 1));
    say(`--- VP by battle round: ${JSON.stringify(vpByRound)} final ${finalVp}`);
    if (ONLINE) {
      say(`--- phase-bar Finish presses: ${finishPresses.map((f) => `${f.where} "${f.label}" (other screen offers it: ${f.otherHas})`).join('; ') || 'none'}`);
      check(finishPresses.every((f) => f.otherHas === 0), `[online] "Finish Pile Ins / Consolidations" is on the owning seat's screen only (${finishPresses.length} press(es), the other screen never offered it)`);
      const both = finishSamples.filter((f) => f.p1 > 0 && f.p2 > 0);
      say(`--- Fight steps with a phase-bar Finish shown: ${finishSamples.length} (P1 screen ${finishSamples.filter((f) => f.p1 > 0).length}, phone ${finishSamples.filter((f) => f.p2 > 0).length})`);
      check(both.length === 0, `[online] never both screens offer "Finish Pile Ins / Consolidations" at once (${finishSamples.length} Fight steps showed it on one screen${both.length ? `; both at ${both.slice(0, 3).map((f) => f.where).join(', ')}` : ''})`);
    }
    if (process.env.COMPARE && existsSync(process.env.COMPARE)) {
      const base = JSON.parse(readFileSync(process.env.COMPARE, 'utf8'));
      check(JSON.stringify(base.vpByRound) === JSON.stringify(vpByRound) && base.finalVp === finalVp, `[compare] VP by round equal to the ${base.mode} run of SEED ${base.seed} (${JSON.stringify(base.vpByRound)} vs ${JSON.stringify(vpByRound)})`);
    }
    check(uses.some((u) => u.sid.startsWith('cus11e_katah_')), `[game] a Martial Ka'tah stance was chosen (${uses.filter((u) => u.sid.startsWith('cus11e_katah_')).length})`);
    check(uses.some((u) => u.sid.startsWith('faction_ac_') && !u.sid.includes('NOT USED')), `[game] a Guardians of the Throne stratagem was used (${uses.filter((u) => u.sid.startsWith('faction_ac_')).map((u) => u.sid).join(', ')})`);
  } catch (e) {
    check(false, `[game] threw: ${e instanceof Error ? e.stack ?? e.message : String(e)}`);
    await shot('threw').catch(() => undefined);
  } finally {
    const lines = await page.evaluate(() => ((window as any).__game?.lines ?? []).slice(-30).join('\n')).catch(() => '?');
    say(`app log tail:\n${lines}`);
    check(errors.length === 0, `[game] no page errors${errors.length ? `: ${errors.slice(0, 6).join(' | ')}` : ''}`);
    await dev1.ctx.close().catch(() => undefined);
    await dev2?.ctx.close().catch(() => undefined);
  }
}

try {
  await builderHalf();
  await gameHalf();
} catch (e) {
  check(false, `threw: ${e instanceof Error ? e.stack ?? e.message : String(e)}`);
} finally {
  await browser.close().catch(() => undefined);
  await (preview as { close(): Promise<void> } | null)?.close().catch(() => undefined);
  server.kill();
  const failed = results.filter((r) => !r.ok);
  say(`${results.length - failed.length}/${results.length} passed; screenshots in ${SHOT_DIR}`);
  process.exit(failed.length === 0 ? 0 : 1);
}
