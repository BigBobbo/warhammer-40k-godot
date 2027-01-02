// Adeptus Custodes, builder -> cloud -> web game, played by real clicks (Playwright, desktop) through
// deployment and battle rounds 1-2 against the Orks AI: the Custodes half of the coordinator's
// "play a web game end to end" sweep (Z1 does the Orks side, e2e-orks-codex-game.mjs).
//
// 1. Builder (the real builder page on this script's relay): Adeptus Custodes, Guardians of the Throne;
//    Shield-Captain (warlord, Eagle's Eye), Blade Champion, Custodian Guard, Custodian Wardens, Allarus
//    Custodians; Export / Save -> Save to cloud as E2E_ARMY_NAME.
// 2. Web game app (production build): Settings -> relay; New game -> Refresh Cloud Armies -> the army
//    "(Cloud)" for P1, mode vs AI, P2 orks (the AI), random seed -> Start.
// 3. The human seat plays every phase by the board's buttons and the @w40k/ui-kit prompt panel until
//    battle round 3 starts (rounds 1 and 2 complete). Custodes decisions are taken, not declined:
//      - Martial Ka'tah (army rule): every ka'tah stance prompt is answered (stances rotate);
//      - detachment stratagems (faction_ac_*): each distinct card used once when offered and affordable;
//      - Custodes abilities (cus11e_ab_*): each used once when offered;
//      - shooting: every Custodes unit that can shoot is selected (its unit_selected_to_shoot window),
//    everything else is declined / ended through its button. Every Custodes window seen (id, offers) and
//    every use (CP before / after, the flags it set) is logged and summarised; the cloud army's
//    enhancement is checked in force on the started game (Eagle's Eye on the Shield-Captain).
// Screenshots: E2E_SHOT_DIR, else web/test-results/screenshots/e2e-custodes-codex-game/.
// Run (from web/): node tools/e2e/ensure-built.mjs && node apps/builder/e2e/e2e-custodes-codex-game.ts
//   SKIP_BUILD=1 reuses the last game build; SEED fixes the game seed; ROUNDS (default 2); STUCK.
/* eslint-disable @typescript-eslint/no-explicit-any -- Playwright page callbacks and in-page state are untyped JSON */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startRelay, launchOptions } from '../../../tools/e2e/harness.mjs';

type Page = any;
const here = dirname(fileURLToPath(import.meta.url));
const web = resolve(here, '../../..');
const ARMY_NAME = process.env.E2E_ARMY_NAME || 'Z4_E2E_Custodes_Game';
// MainMenu's cloud label: formatArmyName (each '_' word capitalised) + " (Cloud)".
const ARMY_LABEL = `${ARMY_NAME.split('_').filter((w) => w !== '').map((w) => w[0].toUpperCase() + w.slice(1)).join(' ')} (Cloud)`;
const ROUNDS = Number(process.env.ROUNDS ?? 3);
const MODE = process.env.MODE ?? 'hotseat';
// MODE=online: P1 hosts on a desktop, P2 joins from the invite link on a phone, over the real relay; each seat plays
// on its own device; both clients' room sync hash compared after every room step; P2 killed + rejoined in round 2,
// the host killed + restarted (storage kept, menu Resume) in round 3.
const ONLINE = MODE === 'online';
// DEVICE=phone: the hot-seat game on an iPhone 13 (touch: taps instead of clicks), else a 1280x900 desktop
const PHONE = process.env.DEVICE === 'phone';
// P1_ARMY=<built-in list id> (e.g. adeptus_custodes): P1 plays that list from the New Game picker instead of the builder's
// cloud army (no builder half, no cloud refresh, no checks on the cloud army's detachment / enhancement)
const BUILTIN_P1 = process.env.P1_ARMY ?? '';
// CLOUD_P1_FILE=<army json>: that army is saved to the relay's cloud as E2E_ARMY_NAME (no builder half) and P1 plays it
// from Refresh Cloud Armies (e.g. a per-detachment Ork list for the reachability sweep); no Custodes-army checks
const CLOUD_FILE = process.env.CLOUD_P1_FILE ?? '';
// CARD_RE=<regex over stratagem / ability ids>: the cards P1 uses when offered (each once, when affordable), instead of
// the Custodes ones — e.g. CARD_RE='^(faction_ork_|ork11e_)' with P1_ARMY=orks for the Ork UI reachability sweep
const CARD_RE = process.env.CARD_RE ? new RegExp(process.env.CARD_RE) : null;
// Cards left unused (declined) until a routed gap is fixed: SWIFT AS THE EAGLE's reactive normal move waits on the wrong seat
// (the room's waitingOn lacks MovementPhase.get_pending_stratagem_window_decider's follow-up owner). SKIP_SIDS='' uses them.
const SKIP_SIDS = (process.env.SKIP_SIDS ?? 'swift_as_the_eagle').split(',').filter(Boolean);
const SHOT_DIR = process.env.E2E_SHOT_DIR || join(web, 'test-results', 'screenshots', 'e2e-custodes-codex-game');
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

const server = await startRelay();
const BASE: string = server.base;
const RELAY_WS = BASE.replace(/^http/, 'ws');
const { chromium, devices } = (await import('playwright')) as unknown as { chromium: { launch(o?: unknown): Promise<any> }; devices: { [name: string]: any } };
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

// Ending a phase as a player does (Y5): ui-kit's phase bar End button (Main's phase-action button), then Godot's
// End-Phase gate when it asks (ui-kit endphase.ts: its primary option; the first footer option, "Go Back", when that
// option is off). Godot ends phases only from the phase bar; the board lists no END_* under the app's HUD. The same
// helper as apps/game/e2e/end-phase.ts (pressEndPhase, Y5) — copied, not imported: an app's e2e may not import
// another app's (check-boundaries rules 1 / 4). Returns the End button's label, '' if none.
const END_PHASE_GATES = ['PhaseEndConfirm', 'BattleShockConfirmationDialog', 'ChargeConfirmFirstDialog', 'DeploymentSummaryDialog', 'EndFightConfirmationDialog', 'ShootingPhaseSummaryDialog'];
async function pressEndPhase(page: Page): Promise<string> {
  const end = page.locator('.uk-phase-bar .uk-end:not([disabled])').first();
  if (!(await end.count())) return '';
  const label = String((await end.textContent()) ?? '').trim() || 'End phase';
  await end.click({ timeout: 3000 }).catch(() => undefined);
  const gate = page.locator(END_PHASE_GATES.map((d) => `.uk-hud-prompt [data-uk-dialog="${d}"]`).join(', ')).first();
  await gate.waitFor({ state: 'visible', timeout: 1500 }).catch(() => undefined);
  if (!(await gate.count())) return label;
  const yes = gate.locator('.uk-primary[data-uk-action]:not([disabled])').first();
  if (await yes.count()) {
    await yes.click({ timeout: 3000 }).catch(() => undefined);
    return label;
  }
  await gate.locator('.uk-prompt-foot [data-uk-action]').first().click({ timeout: 3000 }).catch(() => undefined);
  return '';
}

/** The board's phase-moving buttons: confirm / end (the phase bar) / decline, in order. */
async function advance(page: Page): Promise<string> {
  // vs AI: Main.gd's roll-off dialog for the AI seat's roll-off step (the human clicks it, game app core/rolloff.ts)
  const ro = page.locator('#rolloff-ai button[data-act="rolloff-ai"]').first();
  if (await ro.count()) { await ro.click({ timeout: 3000 }).catch(() => undefined); return 'rolloff-ai'; }
  for (const sel of ['button[data-action-type="CONFIRM_FORMATIONS"]', 'button[data-action-type^="ROLL_OFF"]:not([disabled])', 'button[data-action-type="CHOOSE_DEPLOYMENT"]:not([disabled])', 'button[data-action-type="CONFIRM_FIRST_TURN"]:not([disabled])', 'button[data-action-type="SKIP_SCOUT_MOVE"]:not([disabled])', 'END', '.decision.room button[data-ui="room-decide"]', '#decline-window', 'button[data-action-type^="CONFIRM_"]:not([disabled])', 'button[data-action-type^="DECLINE_"]:not([disabled])', '#phase-actions button:not([disabled])']) {
    // END_*: the ui-kit phase bar's End (and its End-Phase gate), as a player ends a phase — not a board button:
    // Godot ends phases only from the phase bar, and the board lists no END_* under the app's HUD (Y5;
    // apps/game/e2e/custodes.ts advance() does the same).
    if (sel === 'END') {
      const label = await pressEndPhase(page);
      if (label !== '') { note(`phase bar: pressed "${label}"`); return label; }
      continue;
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

/**
 * The default deployment (as before): the unit's off-board button, then the whole unit at a legal spot in one go through
 * BoardUI.placeAt (an ASSISTED placement). REAL_DEPLOY=1 uses deployOne (real clicks only) instead.
 */
async function deployOneAssisted(page: Page, unitId: string): Promise<string> {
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

/** Refused deployments seen (unit -> the board's toast / the engine's refusal), reported as gaps. */
const deployRefusals: string[] = [];
const noSpot: string[] = [];
/**
 * Deploy the next unit by real input, as a player does (Godot's DeploymentController): its off-board button, "Split
 * Unit?" answered "Deploy as 10" when offered, "Place on the board", Deploy Formation "Tight" (the whole unit in a
 * coherent cluster about the clicked point), then a click on a spot of the owner's zone (2" grid, far edge first, a spot
 * that is refused is a toast and places nothing) until "Confirm Deploy" shows, then Confirm. A Confirm the engine refuses
 * is logged (its toast) and the draft Reset, and the next spot tried. Reserves when no spot takes the unit. No board API
 * is called.
 */
async function deployOne(page: Page, unitId: string): Promise<string> {
  const btn = page.locator(`#board-host #offboard-units button[data-unit="${unitId}"]`);
  if (!(await btn.count())) return 'no off-board button';
  await btn.click();
  await page.waitForTimeout(200);
  const splitNo = page.locator('#board-host #split-no');
  const place = page.locator('#board-host #place');
  const confirm = page.locator('#board-host #deploy-confirm');
  const reset = page.locator('#board-host #deploy-reset');
  await page.locator('#board-host #place, #board-host #split-no, #board-host #deploy-reset, #board-host button[data-ui="deploy-mode"]').first().waitFor({ timeout: 5000 }).catch(() => undefined);
  if (await splitNo.count()) await splitNo.click();
  else if (await place.count()) await place.click();
  else if (await reset.count()) await reset.click(); // a draft left by an earlier refused Confirm
  await page.waitForTimeout(200);
  const tight = page.locator('#board-host button[data-ui="deploy-mode"][data-mode="TIGHT"]').first();
  // (a one-model unit — a vehicle, a lone character — gets no formation buttons: its one click sets it up)
  if (await tight.count()) await tight.click();
  await page.waitForTimeout(100);
  const z = await page.evaluate((u: string) => {
    const st = (window as any).__game.play.mounted.ui.session.state;
    const owner = Number(st.units[u].owner);
    return { owner, poly: st.board.deployment_zones.find((q: any) => q.player === owner).poly as Array<{ x: number; y: number }> };
  }, unitId);
  const inside = (x: number, y: number): boolean => { let c = false; const poly = z.poly; for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) { const a = poly[i], b = poly[j]; if (a.y > y !== b.y > y && x < ((b.x - a.x) * (y - a.y)) / (b.y - a.y) + a.x) c = !c; } return c; };
  const touch = await page.evaluate(() => matchMedia('(pointer: coarse)').matches);
  const spots: Array<[number, number]> = [];
  for (let y = 2; y < 59; y += 2) for (let x = 2; x < 43; x += 2) if (inside(x, y)) spots.push([x, y]);
  // the deeper half of the zone first (away from the enemy), as a careful player sets up
  const mid = z.poly.reduce((a, p) => a + p.y, 0) / z.poly.length;
  spots.sort((a, b) => (mid > 30 ? b[1] - a[1] : a[1] - b[1]) || a[0] - b[0]);
  let refusals = 0;
  const clickBoard = async (bx: number, by: number): Promise<void> => {
    const sp = await page.evaluate(([px, py]: [number, number]) => {
      const svg = document.querySelector('#board-host svg') as SVGSVGElement;
      let q = new DOMPoint(px, py).matrixTransform(svg.getScreenCTM()!);
      if (q.y < 40 || q.y > window.innerHeight - 40) { window.scrollBy(0, q.y - window.innerHeight / 2); q = new DOMPoint(px, py).matrixTransform(svg.getScreenCTM()!); }
      return { x: q.x, y: q.y };
    }, [bx, by] as [number, number]);
    if (touch) await page.touchscreen.tap(sp.x, sp.y);
    else {
      await page.mouse.move(sp.x, sp.y);
      await page.mouse.click(sp.x, sp.y);
    }
    await page.waitForTimeout(80);
  };
  /** the models the deploy draft has placed so far (BoardUI.deployDraft.positions, board px) */
  const placedNow = (): Promise<Array<{ x: number; y: number }>> => page.evaluate(() => ((window as any).__game.play.mounted.ui.deployDraft?.positions ?? []).filter((q: any) => q));
  for (const [x, y] of spots) {
    await clickBoard(x * 40, y * 40);
    // Tight / Spread place FORMATION_SIZE (5) models per click (Godot DeploymentController.try_place_formation_at): a bigger unit
    // needs more clicks, each right beside the blocks already down (within 2" and the whole unit inside 9") — aim one block-width
    // beside the placed models' bounding box (right, left, below, above; 1" gap); a click that places nothing was refused
    for (let k = 0; k < 6 && !(await confirm.count()); k++) {
      const pl = await placedNow();
      if (pl.length === 0) break;
      const total = await page.evaluate((u: string) => ((window as any).__game.play.mounted.ui.deployDraft?.positions ?? []).length || (window as any).__game.play.mounted.ui.session.state.units[u].models.length, unitId);
      const left = Math.min(5, total - pl.length);
      // the formation's spacing: the nearest pair of placed models (base + gap); the next block is centred on the click
      let step = 52;
      for (let i = 0; i < pl.length; i++) for (let j = i + 1; j < pl.length; j++) step = Math.min(step, Math.hypot(pl[i].x - pl[j].x, pl[i].y - pl[j].y));
      const half = ((left - 1) / 2) * step;
      const minX = Math.min(...pl.map((q) => q.x)), maxX = Math.max(...pl.map((q) => q.x)), minY = Math.min(...pl.map((q) => q.y)), maxY = Math.max(...pl.map((q) => q.y));
      const cx = (minX + maxX) / 2;
      let took = false;
      // a row below / above centred on the block first (a 2x5 block keeps every model inside 9"), then beside the last row
      for (const [nx, ny] of [[cx, maxY + step], [cx, minY - step], [maxX + step + half, maxY], [minX - step - half, maxY], [maxX + step + half, minY], [minX - step - half, minY]] as Array<[number, number]>) {
        await clickBoard(nx, ny);
        if ((await placedNow()).length > pl.length || (await confirm.count())) { took = true; break; }
      }
      if (!took) break;
    }
    if (!(await confirm.count())) {
      const down = await page.evaluate((u: string) => Number((window as any).__game.play.mounted.ui.session.state.units[u]?.status ?? 0), unitId);
      if (down !== 0) return 'placed';
      // a partial draft with no legal follow-up block: start this unit again at the next spot
      if ((await placedNow()).length > 0 && (await reset.count())) { await reset.click(); await page.waitForTimeout(150); continue; }
      // a one-click unit not set up: the board's own verdict for that spot (Z2 asked), the first few per unit
      if (noSpot.filter((q) => q.startsWith(unitId)).length < 4) noSpot.push(`${unitId} at (${x}, ${y}): ${JSON.stringify(await page.evaluate(([bx, by]: [number, number]) => { const ui = (window as any).__game.play.mounted.ui; const v = ui.placementVerdict?.(bx, by); return { reason: v?.reason ?? v?.errors ?? v ?? null, uiError: ui.error ?? '', toast: document.getElementById('board-toast')?.textContent ?? '' }; }, [x * 40, y * 40] as [number, number])).slice(0, 300)}`);
      continue;
    }
    await confirm.click();
    await page.waitForTimeout(300);
    const st = await page.evaluate((u: string) => Number((window as any).__game.play.mounted.ui.session.state.units[u]?.status ?? 0), unitId);
    if (st !== 0) return refusals ? `placed (after ${refusals} refused Confirm(s))` : 'placed';
    // every refusal text the board can show (Z2 asked for these): the toast, #error, ui.error, the session's last rejection
    const why = JSON.stringify(await page.evaluate(() => { const ui = (window as any).__game.play.mounted.ui; return { toast: document.getElementById('board-toast')?.textContent ?? '', error: document.querySelector('#board-host #error')?.textContent ?? '', uiError: ui.error ?? '', rejection: ui.session.lastRejection ?? null }; })).slice(0, 600);
    deployRefusals.push(`${unitId} at (${x}, ${y})": ${why}`);
    refusals++;
    if (refusals >= 6) break;
    if (await reset.count()) await reset.click();
    await page.waitForTimeout(150);
  }
  const r = page.locator('#board-host #deploy button[data-action-type="PLACE_IN_RESERVES"]').first();
  if (await r.count()) { await r.click(); return `reserves (no spot took the unit; ${refusals} refused Confirm(s))`; }
  return 'no valid spot';
}

/** Drag a unit toward the nearest enemy (the ghost clamps an over-range drag to the move); true when the engine moved it. */
async function dragToward(page: Page, unitId: string, inches: number): Promise<string> {
  const tries: string[] = [];
  for (const [deg, inch] of [[0, inches], [30, inches], [-30, inches], [60, inches * 0.8], [-60, inches * 0.8], [0, inches / 2], [90, inches / 2], [-90, inches / 2]] as Array<[number, number]>) {
    const r = await dragOnce(page, unitId, inch, deg);
    tries.push(r);
    if (/moved [1-9]/.test(r) || /no position/.test(r)) break;
    if (await page.locator('.uk-hud-prompt .uk-prompt').count()) break;
  }
  return tries.length > 1 ? `${tries.length} tries; last: ${tries[tries.length - 1]}` : tries[0];
}

let dragDebug = 0;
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
    const svg = document.querySelector('#board-host svg') as SVGSVGElement;
    // grab a model the pointer can actually hit (model 0 can sit under the board's title overlay at the table edge)
    const alive = st.units[u].models.filter((q: any) => q.alive !== false && q.position);
    const hits = (q: any): boolean => { const p = new DOMPoint(q.position.x, q.position.y).matrixTransform(svg.getScreenCTM()!); const el = document.elementFromPoint(p.x, p.y); return el?.closest('[data-unit]')?.getAttribute('data-unit') === u; };
    const m = alive.find(hits) ?? alive[0];
    const k = Math.min(inch * 40, Math.max(0, best.d - 3 * 40)) / best.d;
    const rad = (dg * Math.PI) / 180;
    const vx = (best.c.x - me.x) * k, vy = (best.c.y - me.y) * k;
    const rx = vx * Math.cos(rad) - vy * Math.sin(rad), ry = vx * Math.sin(rad) + vy * Math.cos(rad);
    // scroll the dragged MODEL into view (centring the svg can leave the board's top / bottom rows off-screen)
    let a0 = new DOMPoint(m.position.x, m.position.y).matrixTransform(svg.getScreenCTM()!);
    if (a0.y < 120 || a0.y > window.innerHeight - 120) { window.scrollBy(0, a0.y - window.innerHeight / 2); a0 = new DOMPoint(m.position.x, m.position.y).matrixTransform(svg.getScreenCTM()!); }
    const a = a0;
    const b = new DOMPoint(m.position.x + rx, m.position.y + ry).matrixTransform(svg.getScreenCTM()!);
    return { a: { x: a.x, y: a.y }, b: { x: b.x, y: b.y }, x0: m.position.x, y0: m.position.y, enemy: best.id, dist: best.d / 40, before: alive.map((q: any) => `${q.position.x},${q.position.y}`) };
  }, [unitId, inches, deg]);
  if (!g) return 'no position / no enemy';
  // the whole unit: Ctrl+A selects every model of the selected unit, then a plain drag moves the group (Godot's scenarios
  // do the same) — Y3 fb1e3813a makes a plain drag alone move ONE model in Movement
  if (await page.evaluate((u: string) => ((window as any).__game.play.mounted.ui.session.state.units[u]?.models ?? []).filter((m: any) => m.alive !== false && m.position).length > 1 && (window as any).__game.play.mounted.ui.session.state.meta?.phase === 7, unitId)) {
    // select_all groups the SELECTED unit only (MovementController._select_all_unit_models; Y3): select it first
    if ((await page.evaluate(() => String((window as any).__game.play.mounted.ui.selected ?? ''))) !== unitId) {
      await tapUnit(page, unitId);
      await page.waitForTimeout(150);
    }
    await page.keyboard.press('Control+a');
    await page.waitForTimeout(120);
  }
  await page.mouse.move(g.a.x, g.a.y);
  await page.mouse.down();
  await page.mouse.move(g.b.x, g.b.y, { steps: 12 });
  await page.waitForFunction(() => { const q = document.querySelector('#board-host svg g.ghost'); return !!q && (q.getAttribute('data-valid') ?? '') !== ''; }, undefined, { timeout: 8000 }).catch(() => undefined);
  const valid = await page.evaluate(() => document.querySelector('#board-host svg g.ghost')?.getAttribute('data-valid') ?? '');
  if (valid === '' && process.env.DRAG_DEBUG && dragDebug++ < 3) {
    const dbg = await page.evaluate(([ax, ay]: [number, number]) => {
      const el = document.elementFromPoint(ax, ay);
      const g = document.querySelector('#board-host svg g.ghost');
      const ui = (window as any).__game.play.mounted.ui;
      return { under: el ? `${el.tagName}#${el.id}.${(el.getAttribute('class') ?? '')} unit=${el.closest('[data-unit]')?.getAttribute('data-unit') ?? ''}` : 'none', ghost: g ? g.outerHTML.slice(0, 200) : 'none', drag: !!(ui as any).dragging, sel: ui.selected, lastRej: ui.session.lastRejection ?? null, toast: document.getElementById('board-toast')?.textContent ?? '', prompt: document.querySelector('.uk-hud-prompt .uk-prompt')?.textContent?.slice(0, 120) ?? '' };
    }, [g.b.x, g.b.y] as [number, number]);
    say(`  DRAG DEBUG ${unitId}: ${JSON.stringify(dbg)}`);
    await page.screenshot({ path: join(process.env.E2E_SHOT_DIR ?? '.', `drag-debug-${unitId}.png`) });
  }
  const reason = await page.evaluate(() => { const g = document.querySelector('#board-host svg g.ghost'); return g?.querySelector('.ghost-reason')?.getAttribute('data-reason') ?? g?.querySelector('.ghost-reason')?.textContent ?? ''; });
  await page.mouse.up();
  await page.waitForTimeout(300);
  // (End This Unit's Move only after a VALID drop — below: after a refused drop End would confirm a 0" / partial move, which
  // the engine accepts as Godot does; Y3 found it)
  // a staged drop (Y3's board: positions change only on CONFIRM): End This Unit's Move; if the engine refuses it (its reason is
  // the End button's title) Reset Unit, so the next try starts from the unit's start — a partial drop keeps models picked
  let endWhy = '';
  if (valid === 'true') {
    const end = page.locator('#board-host #end-unit-move');
    if ((await end.count()) && (await end.isEnabled().catch(() => false))) {
      await end.click().catch(() => undefined);
      await page.waitForTimeout(250);
    } else if (await end.count()) endWhy = String((await end.getAttribute('title')) ?? 'End disabled');
  }
  const staged = await page.evaluate((u: string) => !!((window as any).__game.play.mounted.ui.session.state.phase_state?.movement?.active_moves?.[u]?.staged_moves ?? []).length, unitId);
  if (!staged) endWhy = '';
  if (staged) {
    const reset = page.locator('#board-host #reset-unit');
    if (await reset.count()) { await reset.click().catch(() => undefined); await page.waitForTimeout(200); }
  }
  const moved = await page.evaluate(([u, x0, y0]: [string, number, number]) => { const m = (window as any).__game.play.mounted.ui.session.state.units[u].models.find((q: any) => q.alive !== false && q.position); return m ? Math.hypot(m.position.x - x0, m.position.y - y0) / 40 : -1; }, [unitId, g.x0, g.y0]);
  // how many of the unit's models moved (a whole-unit drag moves all of them)
  const nMoved = await page.evaluate(([u, before]: [string, string[]]) => { const ms = (window as any).__game.play.mounted.ui.session.state.units[u].models.filter((q: any) => q.alive !== false && q.position); return ms.filter((q: any, i: number) => `${q.position.x},${q.position.y}` !== before[i]).length; }, [unitId, g.before] as [string, string[]]);
  return `toward ${g.enemy} (${g.dist.toFixed(1)}"): ghost valid=${valid}${reason ? ` (${reason})` : ''}, moved ${moved.toFixed(1)}" (${nMoved}/${g.before.length} models)${endWhy ? ` [End refused: ${endWhy}]` : ''}`;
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

async function tapUnit(page: Page, unitId: string, nth = 0): Promise<boolean> {
  const p = await page.evaluate(([u, k]: [string, number]) => {
    const st = (window as any).__game.play.mounted.ui.session.state;
    const m = (st.units[u]?.models ?? []).filter((q: any) => q.alive !== false && q.position)[k];
    if (!m) return null;
    const svg = document.querySelector('#board-host svg') as SVGSVGElement;
    // scroll the MODEL into view (the board can be taller than the window: centring the svg can leave a corner off-screen)
    let q = new DOMPoint(m.position.x, m.position.y).matrixTransform(svg.getScreenCTM()!);
    if (q.y < 80 || q.y > window.innerHeight - 80) { window.scrollBy(0, q.y - window.innerHeight / 2); q = new DOMPoint(m.position.x, m.position.y).matrixTransform(svg.getScreenCTM()!); }
    return { x: q.x, y: q.y };
  }, [unitId, nth] as [string, number]);
  if (p) {
    if (page.context().browser() && (await page.evaluate(() => matchMedia('(pointer: coarse)').matches))) await page.touchscreen.tap(p.x, p.y);
    else await page.mouse.click(p.x, p.y);
  }
  await showControls(page);
  return p !== null;
}
/** Phone layout: the board's control panel (its action buttons) is the HUD's "Controls" tab — tap it if another tab is open. */
async function showControls(page: Page): Promise<void> {
  const tab = page.locator('[data-uk-hud-tab="controls"]').first();
  if (!(await tab.count()) || !(await tab.isVisible().catch(() => false))) return;
  const active = await page.evaluate(() => document.querySelector('[data-uk-tab-active]')?.getAttribute('data-uk-tab-active') ?? '');
  if (active !== 'controls') await tab.click().catch(() => undefined);
}

async function gameHalf(): Promise<void> {
  const { build, preview: vitePreview } = (await import('vite')) as any;
  const configFile = join(web, 'apps', 'game', 'vite.config.mjs');
  const outDir = join(web, '.build', 'game-e2e-custodes-cloud');
  process.env.VITE_W40K_TEST_HOOK = '1'; // window.__game is installed only in dev or with this flag (AI4 be38c4e7b)
  if (process.env.SKIP_BUILD !== '1') await build({ configFile, logLevel: 'warn', build: { outDir, emptyOutDir: true } });
  preview = await vitePreview({ configFile, logLevel: 'warn', build: { outDir }, preview: { port: 0, host: '127.0.0.1', strictPort: false } });
  const url0 = preview!.resolvedUrls.local[0];
  const gameUrl = url0.replace(/\/$/, '') + (url0.endsWith('/game/') ? '' : '/game');
  say(`[game] ${gameUrl}/ · relay ${RELAY_WS}`);
  const errors: string[] = [];
  const wire = (pg: Page, who: string): Page => {
    pg.on('pageerror', (e: Error) => errors.push(`${who}: ${String(e)}`));
    pg.on('console', (m: any) => { if (m.type() === 'error' && !/WebSocket|favicon|Failed to load resource/.test(m.text())) errors.push(`${who} console: ${m.text()}`); });
    return pg;
  };
  let ctx = await browser.newContext(PHONE && !ONLINE ? { ...devices['iPhone 13'] } : { viewport: { width: 1280, height: 900 }, deviceScaleFactor: 2 });
  let page: Page = wire(await ctx.newPage(), ONLINE ? 'host' : 'game');
  // online: the host (P1, desktop) and the joiner (P2, phone); `page` is the device of the seat to act
  let hostPage: Page = page;
  let guestCtx: any = null;
  let guestPage: Page = page;
  let invite = '';
  let roomId = '';
  let rejoined = false;
  let restarted = false;
  const sync = { steps: 0, mismatches: [] as string[], lastSeq: -1, desyncs: 0, log: [] as string[] };
  const readNet = (pg: Page): Promise<{ seq: number; hash: string; hashes: any; desyncs: number; roomSeq: number | null }> => pg.evaluate(() => {
    const g = (window as any).__game; const c = g?.play?.client?.();
    const hs = c?.syncHashes?.() ?? null;
    return { seq: Number(c?.seq ?? -1), hash: JSON.stringify(hs), hashes: hs, desyncs: Number(c?.desyncs?.length ?? -1), roomSeq: g?.play?.hosted?.room?.currentSeq ?? null };
  });
  /** Both clients at the host room's seq with the same room sync hash (NetClient.syncHashes; waits up to ~8 s). */
  const syncStep = async (label: string, force = false): Promise<void> => {
    let h = await readNet(hostPage);
    if (!force && h.roomSeq === sync.lastSeq) return;
    let g = await readNet(guestPage);
    for (let k = 0; k < 40; k++) {
      if (h.seq === h.roomSeq && g.seq === h.roomSeq && h.hash !== 'null' && h.hash === g.hash) break;
      await hostPage.waitForTimeout(200);
      h = await readNet(hostPage);
      g = await readNet(guestPage);
    }
    sync.steps++;
    sync.lastSeq = h.roomSeq ?? -1;
    sync.desyncs = Math.max(sync.desyncs, Math.max(0, g.desyncs) + Math.max(0, h.desyncs));
    const ok = h.seq === g.seq && h.hash !== 'null' && h.hash === g.hash;
    sync.log.push(`${label}\troom #${h.roomSeq}\thost #${h.seq}\tphone #${g.seq}\t${ok ? 'same' : 'DIFFERENT'}\tdesyncs ${h.desyncs}/${g.desyncs}`);
    if (!ok) {
      const keys = h.hashes && g.hashes && typeof h.hashes === 'object' ? Object.keys({ ...h.hashes, ...g.hashes }).filter((k) => JSON.stringify(h.hashes[k]) !== JSON.stringify(g.hashes[k])) : [];
      sync.mismatches.push(`${label}: room #${h.roomSeq}, host #${h.seq}, phone #${g.seq}, differing sync-hash keys [${keys.join(', ')}]`);
      say(`  !! SYNC MISMATCH ${sync.mismatches[sync.mismatches.length - 1]}`);
    }
  };
  const turnMine = (pg: Page): Promise<boolean> => pg.evaluate(() => /your move/.test(document.getElementById('turn-info')?.textContent ?? '')).catch(() => false);
  const openGuest = async (): Promise<void> => {
    guestCtx = await browser.newContext({ ...devices['iPhone 13'] });
    guestPage = wire(await guestCtx.newPage(), 'phone');
    await guestPage.goto(`${gameUrl}/`);
    await guestPage.waitForSelector('body[data-ready="1"]', { timeout: 60000 });
    await guestPage.click('#btn-settings');
    await guestPage.fill('#set-relay', RELAY_WS);
    await guestPage.click('#btn-save-settings');
    await guestPage.goto(invite);
    await guestPage.waitForSelector('#game #board-host svg', { timeout: 60000 });
  };
  const shot = (name: string): Promise<unknown> => page.screenshot({ path: join(SHOT_DIR, `${name}.png`) });
  const ready = (): Promise<unknown> => page.waitForSelector('body[data-ready="1"]', { timeout: 60000 });
  const uses: Array<{ round: number; phase: string; window: string; sid: string; target: string; cp: string; flags: string }> = [];
  const windowsSeen = new Map<string, Set<string>>();
  const usedSids = new Set<string>();
  let katahN = 0;
  try {
    await page.goto(`${gameUrl}/`);
    await ready();
    await page.click('#btn-settings');
    await page.fill('#set-relay', RELAY_WS);
    await page.click('#btn-save-settings');
    await page.reload();
    await ready();
    await page.click('#btn-new');
    await page.waitForSelector('#btn-start', { timeout: 60000 });
    if (!BUILTIN_P1) {
      await page.click('#btn-refresh-cloud');
      const option = page.locator(`#p1-army option[value="${ARMY_NAME}"]`);
      await option.waitFor({ state: 'attached', timeout: 15000 }).catch(() => undefined);
      const label = (await option.count()) ? String(await option.textContent()) : '';
      check(label === ARMY_LABEL, `[game] Refresh Cloud Armies lists the Custodes army as "${ARMY_LABEL}" (got "${label}")`);
    }
    await page.selectOption('#mode', ONLINE ? 'host' : MODE);
    await page.selectOption('#p1-army', BUILTIN_P1 || ARMY_NAME);
    await page.selectOption('#p2-army', process.env.P2_ARMY ?? 'orks');
    if (process.env.SEED) await page.fill('#seed', process.env.SEED);
    await shot('1-new-game-cloud-custodes-vs-orks-ai');
    await page.click('#btn-start');
    if (ONLINE) {
      // the host's lobby (relay code + invite link); P2 opens the invite on a phone
      await page.waitForSelector('#lobby-code', { timeout: 60000 });
      invite = String(await page.inputValue('#invite-link'));
      roomId = String(await page.evaluate(() => (window as any).__game.play.roomId));
      note(`online: host room ${roomId}, code ${String(await page.locator('#lobby-code').textContent()).trim()}, invite ${invite}`);
      await shot('1b-host-lobby');
      await openGuest();
      await hostPage.waitForFunction(() => !document.getElementById('lobby-panel'), null, { timeout: 30000 });
      check((await hostPage.locator('#lobby-panel').count()) === 0, '[online] P2 opened the invite on a phone: both in the game');
      await guestPage.screenshot({ path: join(SHOT_DIR, '1c-phone-joined.png') });
      await syncStep('joined', true);
    }
    await page.waitForSelector('#game #board-host svg', { timeout: 60000 }).catch(() => undefined);
    check((await page.locator('#game #board-host svg').count()) > 0, `[game] Start downloads the cloud army and starts the game (${await page.locator('#setup-problems').textContent().catch(() => '')})`);
    const st0 = await page.evaluate(() => JSON.parse(JSON.stringify((window as any).__game.play.mounted.ui.session.state)));
    const p1Units = Object.keys(st0.units).filter((id) => Number(st0.units[id].owner) === 1).map((id) => `${id}:${st0.units[id].meta?.name}`);
    note(`P1 units: ${p1Units.join(', ')}; seed ${st0.meta?.game_seed ?? st0.meta?.seed ?? '?'}`);
    if (!BUILTIN_P1 && !CLOUD_FILE) {
      check(String(st0.factions?.['1']?.detachment ?? '') === 'Guardians of the Throne', `[game] P1 detachment Guardians of the Throne (${st0.factions?.['1']?.detachment})`);
      const p1Strats: string[] = st0.stratagem_manager?.player_faction_stratagems?.['1'] ?? [];
      check(p1Strats.some((s) => s.startsWith('faction_ac_guardians_of_the_throne')), `[game] P1 faction stratagems loaded (${p1Strats.length}: ${p1Strats.join(', ').slice(0, 300)})`);
      const scId = Object.keys(st0.units).find((id) => Number(st0.units[id].owner) === 1 && st0.units[id].meta?.name === 'Shield-Captain') ?? '';
      const enh = st0.units[scId]?.meta?.enhancements ?? [];
      check(enh.some((e: any) => /Eagle.s Eye/.test(typeof e === 'string' ? e : e?.name ?? '')), `[game] Eagle's Eye on the Shield-Captain in the game (${JSON.stringify(enh)})`);
      // cus11e_enh_builder_cloud_army steps 11-12 (Z1, the Godot row's twin): Eagle's Eye's +1 W from the list-build pass
      // (CustodesEnhancements.apply_list_build_effects; engine data/army/listbuild/custodes-enhancements.ts): the game W is
      // the exported (builder) W + 1, the model agrees, and the list-build flag is set (applied once).
      {
        const savedArmy = await (await fetch(`${BASE}/api/armies/${encodeURIComponent(ARMY_NAME)}`)).json();
        const ra = typeof savedArmy.army_data === 'string' ? JSON.parse(savedArmy.army_data) : savedArmy.army_data;
        const exportedW = Number((Object.values(ra?.units ?? {}) as any[]).find((u) => u?.meta?.name === 'Shield-Captain')?.meta?.stats?.wounds ?? -1);
        const sc = st0.units[scId] ?? {};
        const gameW = Number(sc.meta?.stats?.wounds ?? -1);
        const modelW = Number(sc.models?.[0]?.wounds ?? -1);
        check(exportedW > 0 && gameW === exportedW + 1 && modelW === gameW && sc.flags?.cus11e_listbuild_eagles_eye === true,
          `[game] Eagle's Eye +1 W: exported W ${exportedW} -> game W ${gameW}, model W ${modelW}, list-build flag ${String(sc.flags?.cus11e_listbuild_eagles_eye)}`);
      }
    }
    const triedShooters = new Set<string>();
    const movesTried = new Set<string>();
    const begun = new Set<string>();
    const windowRetried = new Set<string>();
    const chargeTried = new Set<string>();
    const snapped = new Set<string>();
    const fighterTapped = new Set<string>();
    const repeats = new Map<string, number>();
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
    let opponentDeciding = 0; // online: times a seat's board was blocked by the MA-42 "Waiting for opponent's ... decision" layer
    const actLog: string[] = [];
    let stuck = 0;
    let lastPhaseKey = '';
    let vpRound = 0;
    for (let step = 0; step < 4000; step++) {
      if (ONLINE) {
        await syncStep(`step ${step}`);
        const hs = await info(hostPage);
        if (!rejoined && hs.round === 2 && hs.phase === PH.MOVEMENT) {
          rejoined = true;
          // P2's phone browser is killed mid-round 2 and reopens the invite link
          const before = await readNet(hostPage);
          await guestCtx.close();
          await hostPage.waitForSelector('#disconnect-dialog', { timeout: 20000 }).catch(() => undefined);
          check((await hostPage.locator('#disconnect-dialog').count()) === 1, `[online] R2: P2's browser killed -> the host shows the disconnect dialog`);
          await hostPage.screenshot({ path: join(SHOT_DIR, 'online-R2-host-disconnect-dialog.png') });
          await openGuest();
          await hostPage.waitForFunction(() => !document.getElementById('disconnect-dialog'), null, { timeout: 20000 }).catch(() => undefined);
          check((await hostPage.locator('#disconnect-dialog').count()) === 0, `[online] R2: P2 rejoined from the invite -> the dialog closes`);
          await syncStep('R2 P2 rejoined', true);
          const after = await readNet(guestPage);
          check(after.seq === before.roomSeq && after.hash === before.hash, `[online] R2: the rejoined phone resumes at room #${before.roomSeq} with the same sync hash (phone #${after.seq})`);
          await guestPage.screenshot({ path: join(SHOT_DIR, 'online-R2-phone-rejoined.png') });
          continue;
        }
        if (!restarted && hs.round === 3 && hs.phase === PH.SHOOTING) {
          restarted = true;
          // the HOST's browser is killed mid-round 3 and restarted (storage kept), resumes from the menu, new code
          const before = await readNet(hostPage);
          const storage = await ctx.storageState();
          await ctx.close();
          await guestPage.waitForFunction(() => /host left/.test(document.getElementById('presence')?.textContent ?? ''), null, { timeout: 20000 }).catch(() => undefined);
          check(/host left/.test(String(await guestPage.locator('#presence').textContent().catch(() => ''))), `[online] R3: the host's browser killed -> the phone shows "host left"`);
          await guestPage.screenshot({ path: join(SHOT_DIR, 'online-R3-phone-host-left.png') });
          ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, deviceScaleFactor: 2, storageState: storage });
          hostPage = wire(await ctx.newPage(), 'host-restarted');
          await hostPage.goto(`${gameUrl}/`);
          await hostPage.waitForSelector(`[data-resume="${roomId}"][data-role="host"]`, { timeout: 30000 });
          await hostPage.screenshot({ path: join(SHOT_DIR, 'online-R3-host-menu-resume.png') });
          await hostPage.click(`[data-resume="${roomId}"][data-role="host"]`);
          await hostPage.waitForSelector('#lobby-code', { timeout: 30000 });
          invite = String(await hostPage.inputValue('#invite-link'));
          note(`online R3: host restarted, room ${roomId} resumed, new invite ${invite}`);
          // a new invite differs from the phone's current URL only in its #join= fragment: a same-document hash change
          // does not reload the app, so the phone goes through its menu first (as a person opening the new link does)
          await guestPage.goto(`${gameUrl}/`);
          await guestPage.waitForSelector('body[data-ready="1"]', { timeout: 60000 });
          await guestPage.goto(invite);
          await guestPage.waitForSelector('#game #board-host svg', { timeout: 60000 });
          await hostPage.waitForFunction(() => !document.getElementById('lobby-panel'), null, { timeout: 30000 }).catch(() => undefined);
          check((await hostPage.locator('#lobby-panel').count()) === 0, `[online] R3: P2 opened the resumed host's new invite -> back in the game`);
          await syncStep('R3 host restarted', true);
          const after = await readNet(hostPage);
          check(after.roomSeq === before.roomSeq && after.hash === before.hash, `[online] R3: the restarted host resumes at room #${before.roomSeq} with the same sync hash (#${after.roomSeq})`);
          page = hostPage;
          continue;
        }
        page = (await turnMine(guestPage)) ? guestPage : hostPage;
        // MA-42 (Y1 f5c2ea53e; Main.show_reactive_stratagem_waiting): while the room waits on the other seat's reactive
        // decision, this seat's board is under "Waiting for opponent's <name> decision..." and takes no input. Give it a
        // moment to clear; if it stays, the other device owes the decision, so act there.
        const blocked = page.locator('#opponent-deciding');
        if ((await blocked.count()) && !(await blocked.waitFor({ state: 'detached', timeout: 1500 }).then(() => true, () => false))) {
          const kind = await blocked.getAttribute('data-kind').catch(() => '');
          opponentDeciding++;
          say(`  [online] ${page === hostPage ? 'host' : 'phone'} board waits for the opponent's ${kind ?? '?'} decision -> acting on the ${page === hostPage ? 'phone' : 'host'}`);
          page = page === hostPage ? guestPage : hostPage;
        }
        await showControls(page);
      }
      const ho = page.locator('#handoff button[data-act="handoff"]').first();
      if (await ho.count()) { await ho.click().catch(() => undefined); await page.waitForTimeout(100); continue; }
      const s = await info(page);
      if (s.over) { note(`VP after battle round ${s.round} (final): P1 ${s.vp1} · P2 ${s.vp2}`); note(`game over (${s.turn}): ${(await page.locator('#game-over').textContent().catch(() => '') ?? '').replace(/\s+/g, ' ').trim().slice(0, 120)}`); await shot('game-over'); const left = await page.locator('#board-host #phase-actions button').allTextContents().catch(() => [] as string[]); check(left.length === 0, `[game] after game over the board panel offers no more actions (Godot: "Game is complete")${left.length ? `: ${left.slice(0, 4).join(' | ')}` : ''}`); break; }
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
      if (s.round !== vpRound && s.round > 0) { if (vpRound > 0) note(`VP after battle round ${vpRound}: P1 ${s.vp1} · P2 ${s.vp2}`); vpRound = s.round; }
      if (pk !== lastPhaseKey) { phaseH0 = s.history; lastPhaseKey = pk; say(`== ${pk} (CP P1 ${s.cp1} · VP ${s.vp1}-${s.vp2})`); if (s.active === 1) await shot(`phase-${pk.replace(/ /g, '-')}`); }
      if (s.window && s.window.player === 1) {
        const set = windowsSeen.get(s.window.id) ?? new Set<string>();
        for (const o of s.window.offers) set.add(o.sid);
        windowsSeen.set(s.window.id, set);
      }
      const sig = `${s.round}/${s.phase}/${s.active}/${s.history}/${s.window?.id ?? ''}/${s.prompt?.title ?? ''}`;
      if (!ONLINE && !s.mine && s.history - phaseH0 > 250) {
        const d = await page.evaluate(() => { const g = (window as any).__game; const h = g.play.mounted.ui.session.history; return { acts: h.slice(-40).map((x: any) => { const a = x.recorded ?? x.action; return `${a?.type}${a?.actor_unit_id ? ' ' + a.actor_unit_id : a?.unit_id ? ' ' + a.unit_id : ''}${x.result?.success === false || x.error ? ' REJECTED ' + String(x.result?.error ?? x.error ?? '').slice(0, 120) : ''}`; }), lines: (g.lines ?? []).filter((l: string) => /\[ai\]/.test(l)).slice(-40), seed: g.play?.local?.room?.state?.meta?.rng_seed ?? null }; });
        say(`OPPONENT LOOP dump: ${JSON.stringify(d, null, 1).slice(0, 7000)}`);
        check(false, `the AI seat loops in ${pk}: ${s.history - phaseH0} actions without leaving the phase`);
        await shot('ai-loop');
        break;
      }
      if (Date.now() - lastBeat > 20000) { lastBeat = Date.now(); say(`  .. ${sig} ${s.turn} mine=${s.mine}`); }
      if (sig === lastSig) stuck++;
      else { stuck = 0; lastSig = sig; }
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
            const o = (d.data.available_stratagems ?? []).find((x: any) => (CARD_RE ?? /^(faction_ac_|cus11e_)/).test(String(x.stratagem?.id ?? '')) && !usedIds.includes(String(x.stratagem.id)) && (x.eligible_units ?? []).length);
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
          note(`GAP: room decision ${wa.kind} for the seat to move has no prompt/button — answered by session.decide: ${JSON.stringify(wa).slice(0, 400)}`);
          await shot(`gap-hidden-decision-${wa.kind}-R${s.round}`);
          writeFileSync(join(SHOT_DIR, `gap-hidden-decision-${wa.kind}-R${s.round}-state.json`), await page.evaluate(() => JSON.stringify((window as any).__game.play.mounted.ui.session.state)));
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
            // (Command phase only: RESOLVE_BEACON_UNIT is a Command-phase action, and in any other phase the engine's
            // "not ported for this phase" answer reads like an engine bug — Y3)
            beaconValidate: Number(st.meta.phase) !== 6 ? [] : Object.keys(st.units).filter((u) => Number(st.units[u].owner) === Number(st.meta.active_player)).slice(0, 2).map((u) => { try { return `${u}: ${JSON.stringify(ui.session.validate({ type: 'RESOLVE_BEACON_UNIT', player: Number(st.meta.active_player), unit_id: u })).slice(0, 200)}`; } catch (e) { return `${u}: threw ${String(e).slice(0, 120)}`; } }),
          };
        });
        say(`STUCK dump: ${JSON.stringify(dump, null, 1).slice(0, 5000)}`);
        writeFileSync(join(SHOT_DIR, `stuck-R${s.round}-ph${s.phase}-state.json`), await page.evaluate(() => JSON.stringify((window as any).__game.play.mounted.ui.session.state)));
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
        const card = !p1 ? undefined : offers.find((o: any) => (CARD_RE ? CARD_RE.test(o.sid) : (o.sid.startsWith('faction_ac_') || o.sid.startsWith('cus11e_ab_') || o.sid.startsWith('cus11e_'))) && !usedSids.has(o.sid) && o.cp <= s.cp1 && !SKIP_SIDS.some((k) => o.sid.includes(k)));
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
        // (the pile-in / consolidate dialogs are answered below: their first submit button is Auto Pile In)
        const submit = page.locator('.uk-hud-prompt .uk-prompt:not([data-uk-dialog="PileInDialog"]):not([data-uk-dialog="ConsolidateDialog"]) button[data-uk-submit]:not([disabled])').first();
        if (await submit.count()) {
          await submit.click().catch(() => undefined);
          await page.waitForTimeout(300);
          const why = await page.evaluate(() => { const ui = (window as any).__game.play.mounted.ui; return { problem: document.querySelector('.uk-hud-prompt .uk-prompt [data-uk-problem]')?.textContent ?? '', rej: ui.session.lastRejection ?? null, html: document.querySelector('.uk-hud-prompt .uk-prompt')?.outerHTML.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').slice(0, 500) ?? '' }; });
          const k = `submit:${s.history}:${s.prompt.title}`;
          repeats.set(k, (repeats.get(k) ?? 0) + 1);
          note(`R${s.round} P${s.active} "${s.prompt.title}": submit -> ${JSON.stringify(why).slice(0, 700)}`);
          // Battle Formations with a Supreme Commander (Ghazghkull Thraka in the hot-seat 'orks' P2 list, whose file
          // marks a Warboss as Warlord): the 11e datasheet ability ("If this model is in your army, it must be your
          // Warlord") makes the engine refuse the Confirm and name the character — the player picks it in the
          // "Warlord:" select, as rolloff.ts / run.ts do; the next Confirm then submits DESIGNATE_WARLORD first.
          const warlordSel = page.locator('.uk-hud-prompt select[data-uk-assign="warlord"]');
          if (/must be your Warlord/.test(why.problem) && (await warlordSel.count())) {
            const named = why.problem.match(/^(?:[A-Z_]+: )?(.+?) has /)?.[1] ?? '';
            const opts = await warlordSel.locator('option').evaluateAll((os: any[]) => os.map((o) => ({ v: o.value as string, t: (o.textContent ?? '') as string })));
            const pick = opts.find((o: { v: string; t: string }) => o.v !== '' && named !== '' && o.t.includes(named));
            if (pick) { await warlordSel.selectOption(pick.v); note(`R${s.round} P${s.active} formations: Warlord -> ${pick.t} (${named} has Supreme Commander)`); }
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
          // the prompt's own no-move answer (Godot's PileInDialog "Skip (No Movement)" / ConsolidateDialog "Confirm (No
          // Models Move)", or its Confirm move with nothing dragged — on when the engine accepts empty movements): pick the
          // prompt's first unit, then that button. (The unit panel's button below is not offered under the app's HUD.)
          if (n <= 3) {
            const pr = page.locator('.uk-hud-prompt .uk-prompt:not(.uk-theirs)').first();
            const unitBtn = pr.locator('[data-uk-board]').first();
            const label = String((await unitBtn.textContent().catch(() => '')) ?? '').trim();
            if (label) {
              await unitBtn.click().catch(() => undefined);
              await page.waitForTimeout(200);
              const stay = pr.locator('[data-uk-submit="board-stay"]').filter({ visible: true }).first();
              const conf = pr.locator('[data-uk-submit="board"]:not([disabled])').first();
              const btn = (await stay.count()) ? stay : conf;
              if (await btn.count()) {
                const h0 = s.history;
                const bl = String((await btn.textContent()) ?? '').trim();
                await btn.click().catch(() => undefined);
                await page.waitForTimeout(250);
                const r = await page.evaluate(() => { const ui = (window as any).__game.play.mounted.ui; return { h: ui.session.history.length, rej: ui.session.lastRejection ?? null }; });
                note(`R${s.round} P${s.active} "${s.prompt.title}": [${label}] then "${bl}" (no model moved) -> ${r.h > h0 ? 'accepted' : `refused ${JSON.stringify(r.rej).slice(0, 200)}`}`);
                if (r.h > h0) continue;
              }
            }
          }
          if ((await b.count()) && n <= 3) {
            const h0 = s.history;
            await b.click().catch(() => undefined);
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
            const t = String(await endTurn.textContent()).trim();
            await endTurn.click().catch(() => undefined);
            note(`R${s.round} P${s.active} "${s.prompt.title}": pressed "${t}" (END_SCORING)`);
            await page.waitForTimeout(150);
            continue;
          }
        }
        const prefBtn = page.locator('.uk-hud-prompt .uk-prompt button:not([disabled])', { hasText: /^\s*(Fast roll|Roll saves|Allocate)/i }).first();
        const dec = page.locator('.uk-hud-prompt .uk-prompt .uk-prompt-foot button').first();
        if (await prefBtn.count()) await prefBtn.click().catch(() => undefined);
        else if (await dec.count() && !/Change targets/i.test(String(await dec.textContent()))) await dec.click().catch(() => undefined);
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
        const r = await (process.env.REAL_DEPLOY === '1' ? deployOne(page, s.deploy) : deployOneAssisted(page, s.deploy));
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
          // opens before the drag — Godot's drag UI sends it on selection); then drag (a move in progress: no BEGIN in the trial).
          // Both seats: a P2 Ork drag without it opened the seat's own window (Intimidating Motivation...) mid-drag and the
          // ghost was refused ("Waiting for Player 2 to decide on a stratagem"), 12x in an online run.
          if (!begun.has(next)) {
            begun.add(next);
            const inProgress = await page.evaluate((u: string) => !!(window as any).__game.play.mounted.ui.session.state.units[u]?.flags?.movement_active, uid);
            if (!inProgress) {
              await tapUnit(page, uid);
              await page.waitForTimeout(250);
              // Godot: selecting the unit to move opens its unit_selected_to_move window (Intimidating Motivation, Found 'Em,
              // CALISTUS...): the loop answers that prompt first, then comes back to this unit (begun) for the move
              if (await page.locator('.uk-hud-prompt .uk-prompt:not(.uk-theirs)').count()) { note(`R${s.round} ${uid}: selecting it opened a window — answered before the move`); continue; }
              const b = page.locator('#board-host button[data-action-type="BEGIN_NORMAL_MOVE"]:not([disabled])').first();
              if (await b.count()) { await b.click().catch(() => undefined); note(`R${s.round} ${uid}: Normal Move clicked (BEGIN_NORMAL_MOVE)`); await page.waitForTimeout(250); continue; }
            }
          }
          movesTried.add(next);
          const res = await dragToward(page, uid, 6);
          note(`R${s.round} move ${uid}: ${res}`);
          // the press on the unit opened a window (no drag started): answer it, then try this unit again (once)
          if (/moved 0\.0"/.test(res) && (await page.locator('.uk-hud-prompt .uk-prompt:not(.uk-theirs)').count()) && !windowRetried.has(next)) {
            windowRetried.add(next);
            movesTried.delete(next);
          }
          continue;
        }
        // every unit tried, but a move is still open (the drag found no legal end point): Confirm it if it staged
        // anything, else Reset it — END_MOVEMENT is not offered while a unit is mid-move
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
        const snap = page.locator('#board-host #snap-to-contact').first();
        if (await snap.count() && !snapped.has(`${s.round}:${s.history}`)) { snapped.add(`${s.round}:${s.history}`); await snap.click().catch(() => undefined); note(`R${s.round} P${s.active} Snap to Contact`); await page.waitForTimeout(400); const conf = page.locator('#board-host #confirm-charge:not([disabled])').first(); if (await conf.count()) { await conf.click().catch(() => undefined); note(`R${s.round} P${s.active} Confirm Charge Moves`); await page.waitForTimeout(400); } continue; }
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
        // the board panel's own attack form (FightController's AttackAssignmentDialog in the Controls pane, e.g. on a
        // phone, with no HUD prompt): "Fight!" sends the assignments (BATCH_FIGHT_ACTIONS); "Best Weapons ✨" first
        // when Fight! alone does nothing
        if (assigning && fav.includes('ASSIGN_ATTACKS_UI')) {
          const fightBtn = page.locator('#board-host button:not([disabled])', { hasText: /^\s*Fight!\s*$/ }).first();
          if (await fightBtn.count() && await fightBtn.isVisible().catch(() => false)) {
            const fk = `${s.round}:${s.history}:fight!`;
            const fn = (promptRepeats.get(fk) ?? 0) + 1;
            promptRepeats.set(fk, fn);
            if (fn <= 4) {
              if (fn >= 2) { const best = page.locator('#board-host button:not([disabled])', { hasText: /Best Weapons/ }).first(); if (await best.count()) await best.click().catch(() => undefined); await page.waitForTimeout(150); }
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
          if (fu && !fighterTapped.has(`${s.round}:${s.history}:${fu}:${s.turn}`)) {
            fighterTapped.add(`${s.round}:${s.history}:${fu}:${s.turn}`);
            // a model under another unit's token selects that unit instead: try each of the fighter's models in turn
            let sel = '';
            let tried = 0;
            for (let mi = 0; mi < 8 && !sel; mi++) {
              if (!(await tapUnit(page, fu, mi))) break;
              tried++;
              await page.waitForTimeout(200);
              sel = await clickFirstAction(page, ['SELECT_FIGHTER']);
            }
            note(`R${s.round} P${s.active} tapped fighter ${fu}${tried > 1 ? ` (${tried} models tried)` : ''}: ${sel || 'no SELECT_FIGHTER button'}`);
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
    if (deployRefusals.length) note(`deployment: ${deployRefusals.length} Confirm Deploy refused: ${deployRefusals.join(' | ').slice(0, 1500)}`);
    if (noSpot.length) note(`deployment: one-click spots refused: ${noSpot.join(' | ').slice(0, 1500)}`);
    const s = await info(page);
    check(s.round > ROUNDS || s.over, `[game] battle rounds 1-${ROUNDS} played (now ${s.turn})`);
    await shot('9-end');
    if (ONLINE) {
      note(`online: a seat's board waited on the opponent's reactive decision (MA-42 #opponent-deciding) ${opponentDeciding} time(s); the driver acted on the deciding device`);
      await syncStep('end', true);
      await hostPage.screenshot({ path: join(SHOT_DIR, 'game-over-host.png') });
      await guestPage.screenshot({ path: join(SHOT_DIR, 'game-over-phone.png') });
      writeFileSync(join(SHOT_DIR, 'sync.tsv'), ['step\troom\thost\tphone\tsync hash\tdesyncs host/phone', ...sync.log].join('\n') + '\n');
      check(rejoined && restarted, `[online] the P2 rejoin (R2) and the host restart (R3) both ran (${rejoined}/${restarted})`);
      check(sync.mismatches.length === 0, `[online] both clients' room sync hash equal after every room step (${sync.steps} compared${sync.mismatches.length ? `; ${sync.mismatches.slice(0, 5).join(' | ')}` : ''})`);
      check(sync.desyncs === 0, `[online] desync count 0 (clients' own desync records: ${sync.desyncs})`);
    }
    say('--- Custodes windows seen by P1 (window: offers)');
    for (const [w, set] of windowsSeen) say(`  ${w}: ${[...set].join(', ')}`);
    say('--- Custodes uses');
    for (const u of uses) say(`  R${u.round} ${u.phase} ${u.window}: ${u.sid} -> ${u.target} CP ${u.cp} flags[${u.flags}]`);
    writeFileSync(join(SHOT_DIR, 'actions.log'), actLog.join('\n'));
    writeFileSync(join(SHOT_DIR, 'journal.json'), JSON.stringify({ windows: Object.fromEntries([...windowsSeen].map(([k, v]) => [k, [...v]])), uses, notes: journal, errors }, null, 1));
    if (CARD_RE) check(uses.some((u) => CARD_RE.test(u.sid) && !u.sid.includes('NOT USED')), `[game] a card matching ${CARD_RE} was used (${uses.filter((u) => CARD_RE.test(u.sid)).map((u) => u.sid).join(', ')})`);
    else {
      check(uses.some((u) => u.sid.startsWith('cus11e_katah_')), `[game] a Martial Ka'tah stance was chosen (${uses.filter((u) => u.sid.startsWith('cus11e_katah_')).length})`);
      check(uses.some((u) => u.sid.startsWith('faction_ac_') && !u.sid.includes('NOT USED')), `[game] a Guardians of the Throne stratagem was used (${uses.filter((u) => u.sid.startsWith('faction_ac_')).map((u) => u.sid).join(', ')})`);
    }
  } catch (e) {
    check(false, `[game] threw: ${e instanceof Error ? e.stack ?? e.message : String(e)}`);
    await shot('threw').catch(() => undefined);
  } finally {
    const lines = await page.evaluate(() => ((window as any).__game?.lines ?? []).slice(-30).join('\n')).catch(() => '?');
    say(`app log tail:\n${lines}`);
    check(errors.length === 0, `[game] no page errors${errors.length ? `: ${errors.slice(0, 6).join(' | ')}` : ''}`);
    await ctx.close().catch(() => undefined);
    await guestCtx?.close().catch(() => undefined);
  }
}

try {
  if (CLOUD_FILE) {
    const r = await fetch(`${BASE}/api/armies/${encodeURIComponent(ARMY_NAME)}`, { method: 'PUT', headers: { 'content-type': 'application/json', 'x-player-id': 'z1-e2e-sweep-player' }, body: JSON.stringify({ army_data: JSON.parse(readFileSync(CLOUD_FILE, 'utf8')) }) });
    check(r.ok, `[cloud] ${CLOUD_FILE} saved to the cloud as ${ARMY_NAME} (${r.status})`);
  } else if (!BUILTIN_P1) await builderHalf();
  await gameHalf();
} catch (e) {
  check(false, `threw: ${e instanceof Error ? e.stack ?? e.message : String(e)}`);
} finally {
  await browser.close().catch(() => undefined);
  await preview?.close().catch(() => undefined);
  server.kill();
  const failed = results.filter((r) => !r.ok);
  say(`${results.length - failed.length}/${results.length} passed; screenshots in ${SHOT_DIR}`);
  process.exit(failed.length === 0 ? 0 : 1);
}
