// Player-side shooting e2e in the game app (hot-seat, Orks vs Custodes, desktop + phone, real clicks): every Orks
// and Custodes shooting stratagem / ability prompt the engine offers (offer -> use -> effect: CP spent, the log
// line), staged and atomic resolution, split fire, the saves dialog, Overwatch, Firing Deck, the melee attack
// assignment dialog. Scenarios: e2e/shooting-scenarios/*.json (a Godot test save + TEST SETUP, see
// src/ui/test-host.ts testSetupChanges), loaded through ?scenario=<id> (the app's test host).
// Screenshots: web/test-results/game-shooting/<device>/<scenario>/NN-*.png; report.json there.
//   Run (from web/): node apps/game/e2e/shooting.ts [--only <id>[,<id>...]] [--device desktop|phone] (SKIP_BUILD=1 reuses the build)
// --online (npm run test:e2e:y4-shoot-fight-online): the same scenarios ONLINE — one relay room (net's legacy relay;
// RELAY_URL=ws://… for a real one), P1 hosts on a desktop context (?scenario=<id>&mode=host), P2 joins on a phone
// context from the host's invite link; every step is clicked / tapped on the screen of the seat it belongs to (the
// defender's prompts on the phone), both screens' state hash must be equal after every step, and the defender's
// phone is closed and reopened (rejoin from the invite) while its saves prompt is pending: the same prompt must
// come back. Screenshots: web/test-results/game-shooting-online/<scenario>/.
/* eslint-disable @typescript-eslint/no-explicit-any -- Playwright page callbacks and in-page state are untyped JSON */
import { pinned } from '@w40k/ui-kit/testing';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { pressEndPhase } from './end-phase.ts';

type Page = any;
const here = fileURLToPath(new URL('.', import.meta.url));
const app = resolve(here, '..');
const web = resolve(app, '../..');
const repo = resolve(web, '..');
const SCEN = join(here, 'shooting-scenarios');
const ONLINE = process.argv.includes('--online');
const OUT = join(web, 'test-results', ONLINE ? 'game-shooting-online' : 'game-shooting');
// the online run's scenarios: the defender's prompts (reactive stratagems, ranged saves, melee saves, Overwatch) on the phone
const ONLINE_SCENARIOS = ['shoot_orks_defend', 'shoot_custodes_defend', 'overwatch_orks', 'fight_dialog'];
mkdirSync(OUT, { recursive: true });
const arg = (name: string, def: string): string => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && i + 1 < process.argv.length ? process.argv[i + 1] : def;
};
const t0 = Date.now();
const say = (s: string): void => void process.stdout.write(`[${((Date.now() - t0) / 1000).toFixed(1)}s] ${s}\n`);
const results: Array<{ ok: boolean; what: string; scenario: string; device: string }> = [];
let cur = { scenario: '', device: '' };
const check = (ok: boolean, what: string): void => {
  results.push({ ok, what, ...cur });
  say(`${ok ? 'PASS' : 'FAIL'} ${what}`);
};

// ---- server: the app build, previewed with the fixture / scenario / engine-data mounts (as @w40k/game-test's startAppServer)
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
const { build, preview } = (await import('vite')) as unknown as { build(c: unknown): Promise<unknown>; preview(c: unknown): Promise<{ resolvedUrls: { local: string[] }; close(): Promise<void> }> };
// the app installs window.__game only in dev or with the test hook (apps/game main.ts since AI4's be38c4e7b): this build is a test build
process.env.VITE_W40K_TEST_HOOK = '1';
const outDir = join(web, '.build', 'game-e2e-shooting');
const configFile = join(app, 'vite.config.mjs');
process.env.VITE_W40K_TEST_HOOK = '1'; // window.__game is installed only in dev or with this flag (AI4 be38c4e7b)
if (process.env.SKIP_BUILD !== '1') await build({ configFile, logLevel: 'warn', build: { outDir, emptyOutDir: true } });
const plugin = { name: 'shooting-e2e-mounts', configurePreviewServer(server: { middlewares: { use(fn: typeof mount): void } }) { server.middlewares.use(mount); } };
const srv = await preview({ configFile, logLevel: 'warn', plugins: [plugin], build: { outDir }, preview: { port: 0, host: '127.0.0.1', strictPort: false } });
const u0 = srv.resolvedUrls.local[0];
const base = u0.endsWith('/game/') ? u0 : `${u0.replace(/\/$/, '')}/game/`;
say(`app ${base}`);

const { chromium, devices } = (await import('playwright')) as unknown as { chromium: { launch(o?: unknown): Promise<any> }; devices: { [k: string]: any } };
const exe = process.env.PW_CHROMIUM ?? (existsSync('/opt/pw-browsers/chromium') ? '/opt/pw-browsers/chromium' : undefined);
const browser = await chromium.launch(exe ? { executablePath: exe } : {});

interface CardUse { card: string; id: string; player: number; window: string; cp: [number, number]; logged: boolean; unit: string }
interface Run { offered: Map<string, { name: string; player: number; window: string }>; used: CardUse[]; dialogs: Map<string, number>; notes: string[] }

/** A real click (tap on touch devices) on the unit's first alive model on the board. */
async function tapUnit(page: Page, unitId: string): Promise<boolean> {
  const p = await page.evaluate((u: string) => {
    const st = (window as any).__game.play.mounted.ui.session.state;
    const m = (st.units[u]?.models ?? []).find((q: any) => q.alive !== false && q.position);
    if (!m) return null;
    const svg = document.querySelector('#board-host svg') as SVGSVGElement;
    svg.scrollIntoView({ block: 'center' });
    const q = new DOMPoint(m.position.x, m.position.y).matrixTransform(svg.getScreenCTM()!);
    return { x: q.x, y: q.y };
  }, unitId);
  if (!p) return false;
  if (await page.evaluate(() => 'ontouchstart' in window)) await page.touchscreen.tap(p.x, p.y);
  else await page.mouse.click(p.x, p.y);
  return true;
}

/** The game as the seat now at the device sees it. */
/**
 * A ui-kit prompt sheet is up (e.g. the unit-selected ability prompt, which opens at once when a tap makes a unit the
 * shooter, Z2 row 27): it is modal, as Godot's selected-to-shoot dialogs, so it is answered before a weapon row is
 * clicked (on the phone the sheet covers the panel).
 */
async function promptOpen(page: Page): Promise<boolean> {
  return page.locator('.uk-hud-prompt .uk-prompt').first().isVisible().catch(() => false);
}

async function view(page: Page): Promise<any> {
  return page.evaluate(() => {
    const ui = (window as any).__game?.play?.mounted?.ui;
    const st = ui?.session?.state;
    if (!st) return null;
    const w = st.phase_state?.base?._window_pending;
    const pr = document.querySelector('.uk-hud-prompt .uk-prompt');
    const L = st.phase_state?.shooting ?? {};
    const av = ui.available().actions as any[];
    return {
      phase: Number(st.meta.phase), round: Number(st.meta.battle_round), active: Number(st.meta.active_player),
      cp: { 1: Number(st.players['1'].cp), 2: Number(st.players['2'].cp) },
      seat: Number(ui.session.seat ?? 0),
      window: w && Object.keys(w).length ? { id: String(w.window_id), player: Number(w.player), offers: (w.offers ?? []).map((o: any) => ({ id: String(o.stratagem_id), name: String(o.name ?? o.stratagem_id), cp: Number(o.cp_cost ?? o.cp ?? 0) })) } : null,
      prompt: pr && !pr.classList.contains('uk-theirs') ? {
        dialog: pr.getAttribute('data-uk-dialog') ?? '', title: pr.querySelector('h3')?.textContent ?? '', cls: pr.className,
        // a stratagem prompt's cards (window or reactive): fieldset legend "NAME · N CP", option buttons data-uk-highlight="<id>|<unit>"
        cards: [...pr.querySelectorAll('fieldset.uk-opt-group')].map((f) => {
          const legend = (f.querySelector('legend')?.textContent ?? '').trim();
          const b = f.querySelector('button[data-uk-highlight]');
          const m = /^(.*?)\s*·\s*(\d+)\s*CP/.exec(legend);
          return b ? { id: String(b.getAttribute('data-uk-highlight')).split('|')[0], name: m ? m[1] : legend, cp: m ? Number(m[2]) : 0 } : null;
        }).filter((x) => x !== null),
      } : null,
      handoff: [...document.querySelectorAll('#overlay button')].map((b) => (b.textContent ?? '').trim()),
      shooter: String(L.active_shooter_id ?? ''),
      rsPhase: String(L.resolution_state?.phase ?? ''), rsMode: String(L.resolution_state?.mode ?? ''), rsStage: String(L.resolution_state?.stage ?? ''),
      assigned: (L.pending_assignments ?? []).length + (L.confirmed_assignments ?? []).length,
      targets: [...document.querySelectorAll('#board-host button[data-ui="shoot-target"]')].map((b) => String((b as HTMLElement).dataset.target)),
      weapons: [...document.querySelectorAll('#board-host button[data-ui="weapon"]')].map((b) => String((b as HTMLElement).dataset.weapon)),
      selectable: av.filter((a) => a.type === 'SELECT_SHOOTER').map((a) => String(a.actor_unit_id)),
      buttons: [...document.querySelectorAll('#board-host button[data-action-type]')].filter((b) => (b as HTMLElement).offsetParent !== null).map((b) => String((b as HTMLElement).dataset.actionType)),
      logText: [...document.querySelectorAll('.uk-log .uk-log-text')].map((e) => e.textContent ?? '').join('\n'),
      history: ui.session.history.length,
      // the seat's actions now (the board's seat filter): a fighter to pick by tapping it, ...
      avCount: av.length,
    };
  });
}

const esc = (t: string): string => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * One scenario: the active player shoots with every unit it can (real clicks), using every card a window offers
 * once (attacker and defender, hot-seat handoffs answered), until the Shooting phase ends.
 */
/** An online game: the seats' pages (index = seat - 1), its boot, the defender's rejoin, the per-step sync check. */
interface Online {
  pages: Page[];
  /** host the scenario on pages[0], join it on pages[1]; false when it could not */
  boot(id: string): Promise<boolean>;
  /** close the seat's browser context and reopen the game from the invite link: the new page */
  rejoin(seat: number): Promise<Page>;
  steps: number;
  mismatches: string[];
  rejoined: boolean;
}

/** Both screens at the same result: their board's state hash (BoardUI data-hash) must be equal. */
async function syncCheck(on: Online): Promise<void> {
  // the room's result seq each client is at (#net-strip data-seq: a joiner's session history starts at its snapshot)
  // compared with the room's sync hash (NetClient.syncHashes: @w40k/net hash.ts, which leaves out the loadout stamps a
  // client's own rules reads write lazily, as Godot's do — _loadout_version / _loadout_checked, models' *_loadout)
  const read = (pg: Page): Promise<{ h: number; hash: string }> => pg.evaluate(() => ({ h: Number(document.getElementById('net-strip')?.dataset.seq ?? -1), hash: JSON.stringify((window as any).__game?.play?.client?.()?.syncHashes?.() ?? null) }));
  let a = await read(on.pages[0]);
  let b = await read(on.pages[1]);
  for (let i = 0; i < 40 && a.h !== b.h; i++) {
    await on.pages[0].waitForTimeout(100);
    a = await read(on.pages[0]);
    b = await read(on.pages[1]);
  }
  if (a.h !== b.h) return; // one screen still behind (a step in flight): compared at the next one
  on.steps++;
  if (a.hash !== b.hash && on.mismatches.length < 10) {
    // the phone's client: its own desync record (net NetClient.desyncs) and the state paths that differ from the host's
    const ds = await on.pages[1].evaluate(() => JSON.stringify(((window as any).__game?.play?.client?.()?.desyncs ?? []).slice(-2)).slice(0, 300));
    const hs = await on.pages[0].evaluate(() => JSON.stringify((window as any).__game.play.mounted.ui.session.state));
    const diff = await on.pages[1].evaluate((h: string) => {
      const A = JSON.parse(h); const B = (window as any).__game.play.mounted.ui.session.state; const out: string[] = [];
      const walk = (x: any, y: any, p: string, d: number): void => { if (out.length > 8) return; if (JSON.stringify(x) === JSON.stringify(y)) return; if (d > 6 || typeof x !== 'object' || typeof y !== 'object' || x === null || y === null) { out.push(`${p}: ${JSON.stringify(x)?.slice(0, 60)} vs ${JSON.stringify(y)?.slice(0, 60)}`); return; } for (const k of new Set([...Object.keys(x), ...Object.keys(y)])) walk(x[k], y[k], `${p}.${k}`, d + 1); };
      walk(A, B, '', 0); return out.join(' | ');
    }, hs);
    on.mismatches.push(`step ${a.h}: host ${a.hash} vs phone ${b.hash}; phone desyncs ${ds}; diff ${diff}`);
  }
}

/** The page whose seat acts now: its own prompt first, then its board offers (buttons / targets / shooters). */
async function actingPage(on: Online): Promise<Page | null> {
  const vs = await Promise.all(on.pages.map((pg) => view(pg)));
  const i = vs.findIndex((v) => v && v.prompt);
  if (i >= 0) return on.pages[i];
  const j = vs.findIndex((v) => v && (v.buttons.length > 0 || v.targets.length > 0 || v.selectable.length > 0 || v.avCount > 0));
  return j >= 0 ? on.pages[j] : null;
}

/**
 * Z2 sweep rows 23/24 (ShootingController._open_split_fire_picker / _open_move_fire_picker): the shooter, one weapon
 * row, then a target per step; each step expects a direct assignment ('assign'), the Send picker ('split'), the Move
 * picker ('move') or an info note ('info'); a picker types n in SplitFireSpin (else its default) then OK / Move, or
 * Cancel; 'undo' presses Undo Last (row 22: CLEAR_ASSIGNMENT of the newest slice); 'after' = the weapon's bearer count
 * per target once the step is done; undo_disabled = Undo Last is disabled then.
 */
/**
 * Z2 sweep rows 10 / 12-21 / 30 (ShootingController's targeting readouts). kind 'assign': the shooter list + its
 * filter, the shooter picked from the list, keyword badges, quick-assign labels, the FORECAST card, one weapon aimed
 * (slice text with chip letter, CURRENT TARGETS basket, Confirm label, NOT EVERY MODEL CAN SHOOT, COMBINED FORECAST,
 * Apply to N Remaining Weapons) then Apply. kind 'list': the filter hides a unit with no target; shown and picked it
 * says why (no-target reasons); then a shooter with exactly one eligible target gets every weapon aimed by itself.
 */
interface ReadoutsSpec { kind: 'assign' | 'list'; shooter: string; weapon?: string; target?: string; no_target_unit?: string }

interface SplitPickerSpec { shooter: string; weapon: string; steps: { target?: string; expect: 'assign' | 'split' | 'move' | 'info' | 'undo'; max?: number; n?: number; cancel?: boolean; after: { [target: string]: number }; undo_disabled?: boolean }[] }

async function playShooting(page0: Page, id: string, dir: string, opts: { split: boolean; exclude: Set<string>; pass: number; flow: string; phase: number; online?: Online; shooters?: string[]; targets?: { [shooter: string]: string }; stepOnly?: boolean; fightPanel?: boolean; fightLeave?: boolean; grenade?: boolean; grenadeThrow?: { unit: string; target: string }; abilityChoice?: { shooter: string; weapon: string; target: string }; splitPicker?: SplitPickerSpec; readouts?: ReadoutsSpec; keys?: { shooter: string; target: string } }): Promise<Run> {
  const run: Run = { offered: new Map(), used: [], dialogs: new Map(), notes: [] };
  const on = opts.online;
  let page: Page = page0;
  let n = 0;
  const shot = async (what: string): Promise<void> => {
    const tag = on ? `-P${on.pages.indexOf(page) + 1}` : '';
    await page.screenshot({ path: join(dir, `p${opts.pass}-${String(n++).padStart(3, '0')}${tag}-${what.replace(/[^\w-]+/g, '_').slice(0, 60)}.png`) });
  };
  if (on) {
    if (!(await on.boot(id))) return run;
    page = on.pages[0];
  } else {
    await page.goto(`${base}?scenario=${id}`);
    await page.waitForSelector('#app[data-ready="true"], #boot-error', { timeout: 90000 });
    const err = await page.locator('#boot-error').textContent().catch(() => null);
    if (err) { check(false, `${id}: boot: ${err}`); return run; }
  }
  await page.waitForFunction((ph: number) => Number((window as any).__game?.play?.mounted?.ui?.session?.state?.meta?.phase) === ph, opts.phase, { timeout: 30000 });
  await shot(`phase-${opts.phase}`);
  // OVERWATCH: the app starts with Godot's "Skip Overwatch" ON (FIRE OVERWATCH auto-declined); a player who wants to
  // fire overwatch turns it off first, as in Godot (every seat's HUD: online, the defender's page)
  if (opts.flow === 'overwatch') {
    for (const pg of on ? on.pages : [page]) {
      const box = pg.locator('.uk-skip-overwatch input');
      const visible = await box.isVisible().catch(() => false);
      if (visible && (await box.isChecked())) await box.uncheck();
      check(visible && !(await box.isChecked()), `${id}: Skip Overwatch turned off on P${on ? on.pages.indexOf(pg) + 1 : 'hot-seat'} before the overwatch window`);
    }
  }
  let ended = false;
  const tried = new Set<string>();
  const shooterSteps = new Map<string, number>();
  let splitDone = !opts.split;
  const splitTried = new Set<string>();
  const splitAt = new Map<string, number>();
  // step_only scenarios: every weapon resolved step by step (Resolve weapon by weapon, Next weapon), no fast roll
  let fastDone = opts.stepOnly === true;
  let rmAuto = false;
  let fdChecked = false;
  const promptTries = new Map<string, number>();
  // a Fast Roll All shooter: it must never wait on CONTINUE_SEQUENCE between its weapons (checked until it has shot)
  let fastAll: { shooter: string; weapons: number; stopped: boolean } | null = null;
  let fastAllChecked = false;
  let stuck = 0;
  let lastSig = '';
  const passStart = Date.now();
  let h0pass = -1;
  for (let i = 0; i < 700; i++) {
    if (on) {
      await syncCheck(on);
      const pg = await actingPage(on);
      if (pg === null) { await on.pages[0].waitForTimeout(200); stuck++; if (stuck <= 25) continue; }
      else page = pg;
      // Y1's MA-42 layer (Main.show_reactive_stratagem_waiting): while the room waits on the OTHER seat's reactive
      // decision this page's board is covered by #opponent-deciding; act only once it is gone (the other page answers)
      if ((await page.locator('#opponent-deciding').count()) > 0) {
        const other = on.pages.find((p) => p !== page);
        if (other && (await view(other))?.prompt) { page = other; }
        else {
          await page.waitForFunction(() => !document.getElementById('opponent-deciding'), null, { timeout: 15000 }).catch(() => run.notes.push('#opponent-deciding stayed up 15 s'));
          continue;
        }
      }
    }
    let v = await view(page);
    if (!v) { await page.waitForTimeout(200); continue; }
    // ShootingController._prompt_ability_choices (Z2 sweep row 25): the shooter, its [DEVASTATING WOUNDS] weapon row, the
    // target on the board -> "Attacker Choices — <weapon>"; Devastating Wounds unticked, Confirm -> the assignment's choice
    if (opts.abilityChoice && !run.dialogs.has('ability:done') && !v.prompt) {
      const ac = opts.abilityChoice;
      const active = await page.evaluate(() => String((window as any).__game.play.mounted.ui.session.state.phase_state?.shooting?.active_shooter_id ?? ''));
      if (active !== ac.shooter) {
        await tapUnit(page, ac.shooter);
        await page.waitForTimeout(250);
        const sb = page.locator(`#board-host #actions button[data-action-type="SELECT_SHOOTER"][data-unit="${ac.shooter}"]`).first();
        if (await sb.count()) await sb.click();
        await page.waitForTimeout(350);
        if (i > 40) { check(false, `${id}: ${ac.shooter} never became the active shooter`); break; }
        continue;
      }
      if (await promptOpen(page)) { await page.waitForTimeout(200); continue; }
      await page.locator(`#board-host button[data-ui="weapon"][data-weapon="${ac.weapon}"]`).first().click();
      await page.waitForTimeout(200);
      await tapUnit(page, ac.target);
      await page.waitForTimeout(300);
      const dlg = page.locator('#AbilityChoiceDialog');
      const shown = (await dlg.count()) > 0 && (await dlg.isVisible());
      const info = shown ? await dlg.evaluate((el: HTMLElement) => ({ title: el.querySelector('b')?.textContent ?? '', dw: (el.querySelector('#DevastatingCheck') as HTMLInputElement | null)?.checked ?? null, lh: !!el.querySelector('#LethalCheck'), text: el.textContent ?? '' })) : null;
      const pend0 = await page.evaluate(() => ((window as any).__game.play.mounted.ui.session.state.phase_state?.shooting?.pending_assignments ?? []).length);
      check(shown && info !== null && /^Attacker Choices — /.test(info.title) && info.dw === true && !info.lh && /\[DEVASTATING WOUNDS\] \(24\.10\)/.test(info.text) && pend0 === 0, `${id}: assigning ${ac.weapon} asks "${info?.title ?? '(no dialog)'}" — Devastating Wounds ticked by default, no Lethal Hits choice (the weapon has none); nothing assigned yet (${pend0})`);
      await shot('ability-choice-dialog');
      if (shown) {
        await dlg.locator('#DevastatingCheck').uncheck();
        await shot('ability-choice-unticked');
        await dlg.locator('#ability-confirm').click();
        await page.waitForTimeout(400);
        const pend = await page.evaluate((w: string) => ((window as any).__game.play.mounted.ui.session.state.phase_state?.shooting?.pending_assignments ?? []).filter((a: any) => a.weapon_id === w).map((a: any) => ({ t: a.target_unit_id, dw: a.devastating_wounds_choice })), ac.weapon);
        check(pend.length === 1 && pend[0].t === ac.target && pend[0].dw === 'normal' && (await page.locator('#AbilityChoiceDialog').count()) === 0, `${id}: Confirm assigns ${ac.weapon} -> ${ac.target} with devastating_wounds_choice "normal" (${JSON.stringify(pend)})`);
        await shot('ability-choice-assigned');
      }
      run.dialogs.set('ability:done', 1);
      break;
    }
    // Z2 sweep rows 31 / 32: Esc (deselect the shooter, clearing its assignments; back out of the weapon order) and the
    // Tab-cycle toasts ("No other units to cycle to", "No units left to shoot — Start ends the phase")
    if (opts.keys && !run.dialogs.has('keys:done') && !v.prompt) {
      const ks = opts.keys;
      const L = (): Promise<{ active: string; pend: number; rs: string; offered: string[] }> => page.evaluate(() => { const ui = (window as any).__game.play.mounted.ui; const sh = ui.session.state.phase_state?.shooting ?? {}; return { active: String(sh.active_shooter_id ?? ''), pend: (sh.pending_assignments ?? []).length, rs: String(sh.resolution_state?.phase ?? ''), offered: (ui.available().actions as any[]).filter((a: any) => a.type === 'SELECT_SHOOTER').map((a: any) => String(a.actor_unit_id)) }; });
      const decline = async (): Promise<boolean> => {
        if (!(await promptOpen(page))) return false;
        const no = page.locator('.uk-hud-prompt .uk-prompt .uk-prompt-foot button, .uk-hud-prompt .uk-prompt button:text-matches("^No stratagem|Decline", "i")').first();
        if (await no.count()) await no.click();
        await page.waitForTimeout(250);
        return true;
      };
      const toast = async (): Promise<string> => ((await page.locator('#board-toast:not([hidden])').textContent().catch(() => '')) ?? '').trim();
      // the shooter, its windows declined
      if ((await L()).active !== ks.shooter) {
        await tapUnit(page, ks.shooter);
        await page.waitForTimeout(300);
        const sb = page.locator(`#board-host #actions button[data-action-type="SELECT_SHOOTER"][data-unit="${ks.shooter}"]`).first();
        if ((await L()).active !== ks.shooter && (await sb.count())) await sb.click();
        await page.waitForTimeout(300);
        if (i > 40) { check(false, `${id}: ${ks.shooter} never became the active shooter`); break; }
        continue;
      }
      for (let k = 0; k < 6 && (await decline()); k++);
      // row 31 a: assignments made, Esc -> cleared, the shooter deselected in the panel
      await page.locator(`#board-host button[data-ui="shoot-target"][data-target="${ks.target}"]`).first().click();
      await page.waitForTimeout(350);
      for (let k = 0; k < 6 && (await decline()); k++);
      const a0 = await L();
      await page.keyboard.press('Escape');
      await page.waitForTimeout(350);
      const a1 = await L();
      const note = ((await page.locator('#board-toast:not([hidden])').textContent().catch(() => '')) ?? '').trim();
      const sel = await page.evaluate(() => String((window as any).__game.play.mounted.ui.selected ?? ''));
      check(a0.pend > 0 && a1.pend === 0 && note === 'Deselected shooter (Esc)' && sel === '', `${id}: Esc deselects ${ks.shooter} — its ${a0.pend} assignment(s) cleared (${a1.pend} left), "${note}", panel selection "${sel}"`);
      await shot('keys-esc-deselect');
      // row 31 b: the weapon order asked (several weapon types), Esc -> back to the targets (CANCEL_WEAPON_ORDER);
      // the deselected shooter is tapped again first (its targets show with it selected)
      await tapUnit(page, ks.shooter);
      await page.waitForTimeout(300);
      await page.locator(`#board-host button[data-ui="shoot-target"][data-target="${ks.target}"]`).first().click();
      await page.waitForTimeout(350);
      const cf = page.locator('#board-host button[data-action-type="CONFIRM_TARGETS"]').first();
      if (await cf.count()) await cf.click();
      await page.waitForTimeout(400);
      // the defender's reactive window comes first (hot-seat: the handoff, then its prompt, declined), then the order
      for (let k = 0; k < 20 && (await L()).rs !== 'awaiting_weapon_order'; k++) {
        const ho = page.locator('#overlay button').first();
        if (await ho.isVisible().catch(() => false)) { await ho.click(); await page.waitForTimeout(250); continue; }
        if (!(await decline())) await page.waitForTimeout(250);
      }
      const b0 = await L();
      await shot('keys-weapon-order');
      await page.keyboard.press('Escape');
      await page.waitForTimeout(400);
      const b1 = await L();
      check(b0.rs === 'awaiting_weapon_order' && b1.rs !== 'awaiting_weapon_order' && b1.pend > 0 && b1.active === ks.shooter, `${id}: Esc on the weapon-order step goes back to the targets (resolution ${b0.rs || '-'} -> ${b1.rs || '-'}; ${b1.pend} assignment(s) kept; shooter ${b1.active})`);
      await shot('keys-esc-weapon-order');
      // row 32: skip every shooter (N), cycling with Shift+Tab, until one is left, then none
      for (let k = 0; k < 60; k++) {
        if (await decline()) continue;
        const c = await L();
        const others = c.offered.filter((u) => u !== c.active);
        if (c.active !== '' && others.length > 0) { await page.keyboard.press('n'); await page.waitForTimeout(300); continue; }
        if (c.active === '' && others.length > 1) { await page.keyboard.press('Shift+Tab'); await page.waitForTimeout(300); continue; }
        if (c.active === '' && others.length === 1) { await page.keyboard.press('Shift+Tab'); await page.waitForTimeout(400); continue; }
        break;
      }
      for (let k = 0; k < 6 && (await decline()); k++);
      const c1 = await L();
      await page.locator('#board-toast').waitFor({ state: 'hidden', timeout: 4000 }).catch(() => undefined);
      await page.keyboard.press('Shift+Tab');
      await page.waitForTimeout(250);
      const t1 = await toast();
      check(c1.active !== '' && c1.offered.filter((u) => u !== c1.active).length === 0 && t1 === 'No other units to cycle to', `${id}: one shooter left (${c1.active}): Shift+Tab says "${t1}"`);
      await shot('keys-tab-no-other');
      await page.keyboard.press('n');
      await page.waitForTimeout(400);
      // (a window opened by that skip stays up: answering it can end the phase before the key is tried)
      const c2 = await L();
      await page.locator('#board-toast').waitFor({ state: 'hidden', timeout: 4000 }).catch(() => undefined);
      await page.keyboard.press('Shift+Tab');
      await page.waitForTimeout(250);
      const t2 = await toast();
      check(c2.offered.length === 0 && t2 === 'No units left to shoot — Start ends the phase', `${id}: nothing left to shoot (${c2.active || 'no shooter'}; offered ${c2.offered.join(',') || '-'}): Shift+Tab says "${t2}"`);
      await shot('keys-tab-none-left');
      run.dialogs.set('keys:done', 1);
      break;
    }
    // the targeting readouts (Z2 sweep rows 10 / 12-21 / 30)
    if (opts.readouts && !run.dialogs.has('readouts:done') && !v.prompt) {
      const ro = opts.readouts;
      const H = '#board-host';
      const txt = async (sel: string): Promise<string> => ((await page.locator(sel).first().textContent().catch(() => '')) ?? '').trim();
      const pend = (): Promise<any[]> => page.evaluate(() => ((window as any).__game.play.mounted.ui.session.state.phase_state?.shooting?.pending_assignments ?? []).map((a: any) => ({ w: a.weapon_id, t: a.target_unit_id, n: (a.model_ids ?? []).length, auto: a.auto_assigned === true })));
      const active = (): Promise<string> => page.evaluate(() => String((window as any).__game.play.mounted.ui.session.state.phase_state?.shooting?.active_shooter_id ?? ''));
      const rowsOf = (): Promise<{ id: string; tag: string; label: string }[]> => page.locator(`${H} #UnitSelector button[data-ui="shooter-row"]`).evaluateAll((bs: Element[]) => bs.map((b: Element) => ({ id: String((b as HTMLElement).dataset.unit), tag: String((b as HTMLElement).dataset.tag), label: (b.textContent ?? '').trim() })));
      // row 10: the SELECT SHOOTER list
      await page.locator(`${H} #shooter-list`).waitFor({ timeout: 15000 }).catch(() => undefined);
      const rows0 = await rowsOf();
      const lab0 = await txt(`${H} #ShowAllUnitsLabel`);
      check(rows0.length > 0 && rows0.every((r) => /\(\d+\)( \[(ACTIVE|SHOT|ACTION)\])?$/.test(r.label)), `${id}: SELECT SHOOTER lists ${rows0.length} unit(s) "<name> (<models>)" (${rows0.map((r) => r.label).join(' | ')}); "${lab0}"`);
      await shot('readouts-shooter-list');
      if (ro.kind === 'list') {
        const hidden = Number((lab0.match(/\((\d+) hidden\)/) ?? [])[1] ?? 0);
        check(hidden >= 1 && !rows0.some((r) => r.id === ro.no_target_unit), `${id}: the default filter hides ${hidden} unit(s), ${ro.no_target_unit} among them ("${lab0}")`);
        await page.locator(`${H} #ShowAllUnitsCheckbox`).check();
        await page.waitForTimeout(300);
        const rows1 = await rowsOf();
        check(rows1.length === rows0.length + hidden && rows1.some((r) => r.id === ro.no_target_unit) && (await txt(`${H} #ShowAllUnitsLabel`)) === 'Show all units', `${id}: Show all units lists all ${rows1.length} (${ro.no_target_unit} included)`);
        await shot('readouts-show-all');
        // row 30: the no-target unit picked from the list says why
        await page.locator(`${H} #UnitSelector button[data-unit="${ro.no_target_unit}"]`).click();
        await page.waitForTimeout(400);
        const nt = page.locator(`${H} #no-targets`);
        const ntText = (await nt.count()) ? ((await nt.textContent()) ?? '') : '';
        const ntLines = (await nt.count()) ? await nt.locator('li').count() : 0;
        check(/✗ .+ has no eligible targets:/.test(ntText) && ntLines >= 1 && (await active()) !== ro.no_target_unit, `${id}: ${ro.no_target_unit} picked: "${ntText.slice(0, 160)}" (${ntLines} reason line(s)); not selected to shoot`);
        await shot('readouts-no-targets');
        await page.locator(`${H} #ShowAllUnitsCheckbox`).uncheck();
        await page.waitForTimeout(250);
        // row 13: a shooter with one eligible target: every weapon aimed by itself, auto_assigned
        await page.locator(`${H} #UnitSelector button[data-unit="${ro.shooter}"]`).click();
        for (let k = 0; k < 30 && (await active()) !== ro.shooter; k++) await page.waitForTimeout(200);
        // the unit_selected_to_shoot window holds the auto-assign (RV-4): it lands once the window is declined
        let held = false;
        for (let k = 0; k < 40 && (await pend()).length === 0; k++) {
          const v2 = await view(page);
          if (v2?.prompt) {
            held = held || (await pend()).length === 0;
            const no = page.locator('.uk-hud-prompt .uk-prompt .uk-prompt-foot button, .uk-hud-prompt .uk-prompt button:text-matches("^No stratagem|Decline", "i")').first();
            if (await no.count()) await no.click();
          }
          await page.waitForTimeout(200);
        }
        if (held) check(true, `${id}: the auto-assign waited for the unit_selected_to_shoot window (nothing aimed while it was open)`);
        const p1 = await pend();
        const tgts = await page.evaluate(() => Number(document.querySelector('#board-host #shoot-targets')?.getAttribute('data-count') ?? -1));
        // the ASSIGN_TARGETs as dispatched: auto_assigned (the phase keeps only the slice)
        const sent = await page.evaluate((u: string) => ((window as any).__game.play.mounted.ui.session.history ?? []).map((h: any) => h.action).filter((a: any) => a?.type === 'ASSIGN_TARGET' && a.actor_unit_id === u).map((a: any) => ({ w: a.payload?.weapon_id, auto: a.payload?.auto_assigned === true })), ro.shooter);
        check((await active()) === ro.shooter && tgts === 1 && p1.length >= 1 && p1.every((a) => a.t === p1[0].t) && sent.length === p1.length && sent.every((a: any) => a.auto), `${id}: ${ro.shooter} (1 eligible target) — every weapon aimed at it by itself (${JSON.stringify(p1)}; sent ${JSON.stringify(sent)})`);
        const rowText = await txt(`${H} #weapon-tree .weapon-row[data-weapon="${p1[0]?.w}"] .weapon-target`);
        check(/^\d+→\[A\] /.test(rowText), `${id}: its weapon row reads "${rowText}"`);
        // row 12: keyword badges + their tooltip (the Shield-Captain's weapons: ASSAULT, RAPID FIRE)
        const kw = await page.locator(`${H} #weapon-tree .kw-badges`).evaluateAll((els: Element[]) => els.map((e: Element) => (e as HTMLElement).dataset.keywords ?? ''));
        const tip = kw.length ? await page.locator(`${H} #weapon-tree button[data-ui="weapon"][title]`).first().getAttribute('title').catch(() => null) : null;
        check(kw.length > 0 && kw.some((k: string) => k.includes('A')) && /^ASSAULT – Can fire after Advancing/m.test(tip ?? ''), `${id}: weapon rows carry keyword badges (${kw.join(' / ')}) and a keyword tooltip ("${(tip ?? '').split('\n').join(' / ')}")`);
        await shot('readouts-sole-target-auto-assign');
        run.dialogs.set('readouts:done', 1);
        break;
      }
      // kind 'assign': the shooter picked from the list
      await page.locator(`${H} #UnitSelector button[data-unit="${ro.shooter}"]`).click();
      for (let k = 0; k < 30 && (await active()) !== ro.shooter; k++) await page.waitForTimeout(200);
      if ((await active()) !== ro.shooter) { if (i > 40) { check(false, `${id}: ${ro.shooter} never became the active shooter`); break; } continue; }
      await page.waitForTimeout(300);
      if ((await view(page))?.prompt) continue;
      const rowsA = await rowsOf();
      check(rowsA.find((r) => r.id === ro.shooter)?.tag === 'ACTIVE', `${id}: the list tags ${ro.shooter} [ACTIVE] (${rowsA.find((r) => r.id === ro.shooter)?.label})`);
      // row 15: quick-assign labels
      const qa = await page.locator(`${H} #shoot-targets button[data-ui="shoot-target"]`).evaluateAll((bs: Element[]) => bs.map((b: Element) => ({ t: (b.textContent ?? '').trim(), title: b.getAttribute('title') ?? '' })));
      check(qa.length > 0 && qa.every((q: { t: string; title: string }) => /^All → .+ {2}\[\d+" T\d+ Sv\d\+( Inv\d\+)? \(\d+\)\] {2}~\d+\.\d dmg$/.test(q.t) && /^Assign all usable weapons to /.test(q.title)), `${id}: quick-assign buttons read like "${qa[0]?.t}"`);
      await shot('readouts-badges-quick-assign');
      // row 16: the FORECAST card for the picked weapon
      if ((await page.evaluate(() => String((window as any).__game.play.mounted.ui.selectedWeapon ?? ''))) !== ro.weapon) await page.locator(`${H} button[data-ui="weapon"][data-weapon="${ro.weapon}"]`).first().click();
      await page.waitForTimeout(250);
      const fc = await txt(`${H} #DamagePreviewPanel`);
      check(/^⚔ FORECAST/.test(fc) && /DEF: T\d+/.test(fc) && /Atk/.test(fc) && /avg damage/.test(fc), `${id}: ⚔ FORECAST card for ${ro.weapon}: "${fc.slice(0, 120)}"`);
      await shot('readouts-forecast');
      // the ⚔ FORECAST follows the weapon row under the pointer, and goes back to the picked weapon when the pointer leaves
      // the tree — by swapping its own slot only: the rest of the panel (the button the pointer lands on) is not redrawn
      // (W13 GX-charge-u-no-declare-charge-button-after-a-target: a whole-panel redraw there lost that button's press)
      const other = page.locator(`${H} #weapon-tree .weapon-row[data-disabled="false"]:not([data-weapon="${ro.weapon}"])`).first();
      if (await other.count()) {
        const ow = String(await other.getAttribute('data-weapon'));
        await other.scrollIntoViewIfNeeded().catch(() => undefined);
        const ob = await other.boundingBox();
        const qa0 = await page.$(`${H} #shoot-targets button[data-ui="shoot-target"]`);
        if (ob) await page.mouse.move(ob.x + ob.width / 2, ob.y + ob.height / 2);
        await page.waitForTimeout(250);
        const hoverW = await page.locator(`${H} #DamagePreviewPanel`).getAttribute('data-weapon').catch(() => null);
        if (qa0) await qa0.scrollIntoViewIfNeeded().catch(() => undefined);
        const qb = qa0 ? await qa0.boundingBox() : null;
        if (qb) await page.mouse.move(qb.x + qb.width / 2, qb.y + qb.height / 2);
        await page.waitForTimeout(250);
        const backW = await page.locator(`${H} #DamagePreviewPanel`).getAttribute('data-weapon').catch(() => null);
        const kept = qa0 ? await qa0.evaluate((el: Element) => el.isConnected) : false;
        check(hoverW === ow && backW === ro.weapon && kept, `${id}: the ⚔ FORECAST follows the hovered row (${hoverW} for ${ow}), back to ${backW} off the tree, and the quick-assign button under the pointer is the same node (${kept})`);
      }
      // aim it: rows 14 / 17-21
      await tapUnit(page, String(ro.target));
      await page.waitForTimeout(400);
      const p0 = await pend();
      const rowT = await txt(`${H} #weapon-tree .weapon-row[data-weapon="${ro.weapon}"] .weapon-target`);
      check(p0.length === 1 && /^\d+→\[A\] /.test(rowT), `${id}: aimed; its row reads "${rowT}" (count + chip letter)`);
      const basket = await page.locator(`${H} #target-basket li`).allTextContents();
      check(basket.length === 1 && /^\d+× .+ \(AP-?\d+\) → \[A\] /.test(basket[0]), `${id}: CURRENT TARGETS "${basket.join(' | ')}"`);
      const confirm = await txt(`${H} button[data-action-type="CONFIRM_TARGETS"]`);
      check(/^Confirm \(1 weapons(, \d+ unassigned)?\)$/.test(confirm), `${id}: the Confirm button reads "${confirm}"`);
      const blocked = await txt(`${H} #BlockedBearersPanel`);
      check(/NOT EVERY MODEL CAN SHOOT/.test(blocked) && /only \d+ of \d+ will shoot/.test(blocked), `${id}: "${blocked.slice(0, 140)}"`);
      const agg = await txt(`${H} #AggregatePreviewPanel`);
      check(/COMBINED FORECAST/.test(agg) && /total dmg/.test(agg), `${id}: "${agg.slice(0, 140)}"`);
      const apply = await txt(`${H} #ApplyToAllButton`);
      check(/^Apply to \d+ Remaining Weapons$/.test(apply), `${id}: "Same target for all: ${apply}"`);
      await shot('readouts-assigned');
      if (apply) {
        await page.locator(`${H} #ApplyToAllButton`).click();
        await page.waitForTimeout(400);
        const p2 = await pend();
        const note = await txt(`${H} #shoot-note`);
        check(p2.length > 1 && p2.every((a) => a.t === ro.target) && (await page.locator(`${H} #AutoTargetContainer`).count()) === 0 && /^✓ Applied target /.test(note), `${id}: Apply aims ${p2.length - 1} more weapon(s) at ${ro.target}; "${note}"`);
        const confirm2 = await txt(`${H} button[data-action-type="CONFIRM_TARGETS"]`);
        check(new RegExp(`^Confirm \\(${p2.length} weapons(, \\d+ unassigned)?\\)$`).test(confirm2), `${id}: then "${confirm2}"`);
        await shot('readouts-applied');
      }
      run.dialogs.set('readouts:done', 1);
      break;
    }
    // the Split Fire pickers (Z2 sweep rows 23/24)
    if (opts.splitPicker && !run.dialogs.has('split-picker:done') && !v.prompt) {
      const sp = opts.splitPicker;
      const active = await page.evaluate(() => String((window as any).__game.play.mounted.ui.session.state.phase_state?.shooting?.active_shooter_id ?? ''));
      if (active !== sp.shooter) {
        await tapUnit(page, sp.shooter);
        await page.waitForTimeout(250);
        const sb = page.locator(`#board-host #actions button[data-action-type="SELECT_SHOOTER"][data-unit="${sp.shooter}"]`).first();
        if (await sb.count()) await sb.click();
        await page.waitForTimeout(350);
        if (i > 40) { check(false, `${id}: ${sp.shooter} never became the active shooter`); break; }
        continue;
      }
      const slices = (): Promise<{ [t: string]: number }> => page.evaluate((w: string) => { const o: { [t: string]: number } = {}; for (const a of (window as any).__game.play.mounted.ui.session.state.phase_state?.shooting?.pending_assignments ?? []) if (a.weapon_id === w) o[a.target_unit_id] = (a.model_ids ?? []).length; return o; }, sp.weapon);
      let k = 0;
      for (const st of sp.steps) {
        k++;
        const before = await slices();
        if (st.expect === 'undo') {
          const ub = page.locator('#board-host #undo-last-assignment');
          const enabled = (await ub.count()) > 0 && (await ub.isEnabled());
          check(enabled, `${id}: step ${k} Undo Last is enabled (${JSON.stringify(before)})`);
          if (enabled) await ub.click();
          await page.waitForTimeout(350);
          const after = await slices();
          const note = (await page.locator('#board-host #shoot-note').textContent().catch(() => '')) ?? '';
          check(JSON.stringify(after) === JSON.stringify(st.after) && /^↩ Undid /.test(note), `${id}: step ${k} Undo Last -> bearers per target ${JSON.stringify(after)} (want ${JSON.stringify(st.after)}); note "${note}"`);
          if (st.undo_disabled !== undefined) check((await ub.isDisabled()) === st.undo_disabled, `${id}: step ${k} Undo Last ${st.undo_disabled ? 'disabled' : 'enabled'} afterwards`);
          await shot(`split-picker-${k}-undo`);
          continue;
        }
        // the weapon row is a toggle that stays picked after an assignment (the weapon tree's selection)
        if ((await page.evaluate(() => String((window as any).__game.play.mounted.ui.selectedWeapon ?? ''))) !== sp.weapon) {
          await page.locator(`#board-host button[data-ui="weapon"][data-weapon="${sp.weapon}"]`).first().click();
          await page.waitForTimeout(200);
        }
        await tapUnit(page, String(st.target));
        await page.waitForTimeout(300);
        const dlg = page.locator('#board-host #SplitFirePicker');
        const shown = (await dlg.count()) > 0 && (await dlg.isVisible());
        const info = shown ? await dlg.evaluate((el: HTMLElement) => ({ kind: el.dataset.kind ?? '', max: Number(el.dataset.max), title: el.querySelector('#SplitFireTitle')?.textContent ?? '', info: el.querySelector('#SplitFireInfo')?.textContent ?? '', spin: Number((el.querySelector('#SplitFireSpin') as HTMLInputElement | null)?.value), ok: el.querySelector('#SplitFireOk')?.textContent ?? '', text: el.textContent ?? '' })) : null;
        const tag = `${id}: step ${k} ${sp.weapon} -> ${st.target}`;
        if (st.expect === 'split' || st.expect === 'move') {
          const move = st.expect === 'move';
          check(shown && info !== null && info.kind === st.expect && (st.max === undefined || info.max === st.max) && /^Split Fire: .+ → /.test(info.title) && info.spin === (move ? 1 : info.max) && info.ok === (move ? 'Move' : 'OK') && (move ? /are currently aimed at other targets\.Move how many to /.test(info.info) && /Move:/.test(info.text) : /bearer\(s\) can fire at .*already assigned to other targets\./.test(info.info) && /Send:/.test(info.text)) && JSON.stringify(await slices()) === JSON.stringify(before), `${tag}: the ${move ? 'Move' : 'Send'} picker "${info?.title ?? '(no picker)'}" (${info?.info ?? ''}) — ${move ? 'Move' : 'Send'}: ${info?.spin} of ${info?.max}, "${info?.ok}"; nothing changed yet`);
          await shot(`split-picker-${k}-${st.expect}`);
          if (!shown) break;
          if (st.cancel) await dlg.locator('#SplitFireCancel').click();
          else {
            if (st.n !== undefined) {
              await dlg.locator('#SplitFireSpin').fill(String(st.n));
              await shot(`split-picker-${k}-typed-${st.n}`);
            }
            await dlg.locator('#SplitFireOk').click();
          }
          await page.waitForTimeout(350);
        } else check(!shown, `${tag}: no picker (${st.expect})`);
        if (st.expect === 'info') {
          const note = await page.evaluate(() => document.querySelector('#board-host')?.textContent ?? '');
          check(/is already aimed at/.test(note), `${tag}: "already aimed at" note shown`);
        }
        const after = await slices();
        check(JSON.stringify(after) === JSON.stringify(st.after) && (await page.locator('#board-host #SplitFirePicker').count()) === 0, `${tag}: ${st.cancel ? 'Cancel sends nothing' : 'committed'} — bearers per target ${JSON.stringify(after)} (want ${JSON.stringify(st.after)})`);
        await shot(`split-picker-${k}-after`);
      }
      run.dialogs.set('split-picker:done', 1);
      break;
    }
    // ShootingController's GRENADE stratagem (Z2 sweep row 26): the button, GrenadeTargetDialog's two steps, the result
    if (opts.grenade && !run.dialogs.has('grenade:done')) {
      const gb = page.locator('#grenade-button');
      if (!((await gb.count()) > 0 && (await gb.isVisible()))) { if (i > 30) { check(false, `${id}: no "Use GRENADE" button`); break; } await page.waitForTimeout(250); continue; }
      const label = String(await gb.textContent());
      check(/^Use GRENADE \(1 CP\) — \d+ units?$/.test(label), `${id}: the GRENADE button ("${label}")`);
      await shot('grenade-button');
      await gb.click();
      const dlg = page.locator('#grenade-dialog');
      const picks = await dlg.locator('#grenade-list button[data-ui="grenade-unit"]').evaluateAll((bs: HTMLElement[]) => bs.map((b) => b.dataset.unit ?? ''));
      check(String(await dlg.locator('#grenade-step').textContent()) === 'Step 1: Select GRENADES unit' && picks.length > 0 && /CP Available: \d+/.test(String(await dlg.locator('#grenade-cp').textContent())), `${id}: GrenadeTargetDialog step 1 — ${picks.length} GRENADES unit(s): ${picks.join(', ')}`);
      await shot('grenade-step1');
      // the first unit with an enemy within 8" (or the scenario's own thrower and target: grenade_throw)
      let thrown = false;
      if (opts.grenadeThrow) check(picks.includes(opts.grenadeThrow.unit), `${id}: ${opts.grenadeThrow.unit} is a Step 1 GRENADES unit`);
      for (const u of opts.grenadeThrow ? [opts.grenadeThrow.unit] : picks) {
        await page.locator(`#Pick_${u}`).click();
        const step = String(await page.locator('#grenade-step').textContent());
        const targets = await page.locator('#grenade-list button[data-action-type="USE_GRENADE_STRATAGEM"]:not([disabled])').evaluateAll((bs: HTMLElement[]) => bs.map((b) => b.dataset.target ?? ''));
        if (targets.length === 0) { check(step === 'No enemy units within 8" of this unit!', `${id}: ${u} has no enemy within 8" ("${step}"): Back`); await page.locator('#grenade-back').click(); continue; }
        check(step === 'Step 2: Select enemy target (within 8")', `${id}: step 2 for ${u}: ${targets.join(', ')}`);
        const tgt = opts.grenadeThrow ? opts.grenadeThrow.target : targets[0];
        if (opts.grenadeThrow) check(targets.includes(tgt), `${id}: step 2 offers ${tgt} (${targets.join(', ')})`);
        await page.locator(`#Target_${tgt}`).scrollIntoViewIfNeeded().catch(() => undefined);
        await shot('grenade-step2');
        const before = await page.evaluate(() => { const st = (window as any).__game.play.mounted.ui.session.state; return { cp: st.players[String(st.meta.active_player)].cp, h: (window as any).__game.play.mounted.ui.session.history.length }; });
        await page.locator(`#Target_${tgt}`).click();
        await page.waitForFunction((h: number) => (window as any).__game.play.mounted.ui.session.history.length > h, before.h, { timeout: 10000 }).catch(() => undefined);
        await page.waitForTimeout(400);
        const res = page.locator('#grenade-result');
        const txt = (await res.count()) ? String(await res.textContent()) : '';
        const dice = await res.locator('#grenade-dice .die').count();
        const after = await page.evaluate((u: string) => { const st = (window as any).__game.play.mounted.ui.session.state; return { cp: st.players[String(st.meta.active_player)].cp, shot: st.units[u]?.flags?.has_shot === true }; }, u);
        check(dice === 6 && /threw a grenade at/.test(txt) && /mortal wounds? dealt!|No mortal wounds dealt\./.test(txt) && after.cp === before.cp - 1 && after.shot, `${id}: GrenadeResultDialog — 6 dice, "${txt.replace(/\s+/g, ' ').slice(0, 120)}"; CP ${before.cp} -> ${after.cp}; ${u} has shot`);
        await shot('grenade-result');
        await page.locator('#grenade-ok').click();
        await page.waitForTimeout(250);
        check((await page.locator('#grenade-result').count()) === 0, `${id}: OK closes the result`);
        thrown = true;
        break;
      }
      if (!thrown) check(false, `${id}: no GRENADES unit had an enemy within 8"`);
      run.dialogs.set('grenade:done', 1);
      break;
    }
    if (fastAll !== null && !fastAllChecked) {
      const f = await page.evaluate((u: string) => { const sh = (window as any).__game.play.mounted.ui.session.state.phase_state?.shooting ?? {}; const rs = sh.resolution_state ?? {}; return { shot: (sh.units_that_shot ?? []).includes(u), auto: rs.auto_continue === true, done: (rs.completed_weapons ?? []).length }; }, fastAll.shooter);
      if (f.auto && v.buttons.includes('CONTINUE_SEQUENCE')) fastAll.stopped = true;
      if (f.shot) {
        fastAllChecked = true;
        await shot('fast-roll-all-done');
        check(!fastAll.stopped, `${id}: Fast roll (all at once) for ${fastAll.shooter}: its ${fastAll.weapons} assignment(s) resolved with no Next Weapon click (ShootingPhase._auto_continue_next_weapon)${fastAll.stopped ? ' — the board offered CONTINUE_SEQUENCE between weapons' : ''}`);
      }
    }
    // ONLINE: the defender's phone goes away while its saves prompt is pending, and comes back from the invite link
    if (on && !on.rejoined && page === on.pages[1] && v.prompt?.dialog === 'WoundAllocation') {
      on.rejoined = true;
      const seqHash = (pg: Page): Promise<string> => pg.evaluate(() => `#${document.getElementById('net-strip')?.dataset.seq ?? '?'} hash ${String((window as any).__game?.play?.mounted?.ui?.session?.hash ?? '')}`);
      const before = { dialog: v.prompt.dialog, title: v.prompt.title, at: await seqHash(page) };
      await shot('saves-before-rejoin');
      page = await on.rejoin(2);
      await page.waitForFunction(() => !!document.querySelector('.uk-hud-prompt .uk-prompt:not(.uk-theirs)'), null, { timeout: 30000 }).catch(() => undefined);
      v = await view(page);
      await shot('saves-after-rejoin');
      const after = await seqHash(page);
      check(!!v && v.prompt?.dialog === before.dialog && v.prompt?.title === before.title && after === before.at, `${id}: the defender's phone closed and reopened (rejoin from the invite) while its saves prompt was pending: the same prompt is back at the same result (${before.dialog} "${before.title}" ${before.at} -> ${v?.prompt?.dialog ?? 'none'} "${v?.prompt?.title ?? ''}" ${after})`);
      if (!v) continue;
    }
    if (h0pass < 0) h0pass = v.history;
    if (v.history - h0pass > 260 || Date.now() - passStart > 8 * 60_000) { await shot('budget'); say(`budget: last actions ${JSON.stringify(await page.evaluate(() => (window as any).__game.play.mounted.ui.session.history.slice(-8).map((e: any) => { const a = e.recorded ?? e.action; return { type: a.type, unit: a.unit_id ?? a.actor_unit_id, target: a.target_id, weapon: a.weapon_id, payload: a.payload }; })))}`); check(false, `${id}: pass ${opts.pass} over its budget (${v.history - h0pass} actions, ${Math.round((Date.now() - passStart) / 1000)} s) — a loop`); break; }
    if (v.phase !== opts.phase) { run.notes.push(`left phase ${opts.phase} (now ${v.phase})`); break; }
    if (process.env.SHOOT_DEBUG) say(`v: ${JSON.stringify({ ...v, logText: undefined })}`);
    const sig = `${v.history}/${v.window?.id ?? ''}/${v.prompt?.dialog ?? ''}/${v.handoff.join()}/${v.shooter}/${v.rsPhase}/${v.rsStage}`;
    if (sig === lastSig) stuck++;
    else { stuck = 0; lastSig = sig; }
    if (stuck > 25) {
      say(`STUCK ${id}: ${JSON.stringify({ ...v, logText: undefined }).slice(0, 1800)}`);
      say(`STUCK dom: ${JSON.stringify(await page.evaluate(() => { const ui = (window as any).__game.play.mounted.ui; return { prompt: document.querySelector('.uk-hud-prompt')?.outerHTML.slice(0, 1500), decisions: (ui.session.openDecisions?.() ?? []).map((d: any) => ({ kind: d.kind, player: d.player, responses: d.responses })), av: ui.available().actions.map((a: any) => a.type + '/P' + (a.player ?? '')).slice(0, 20), avAll: (window as any).__game.availableActions().map((a: any) => a.type + '/P' + (a.player ?? '')).slice(0, 20), rej: ui.session.lastRejection ?? null, lines: ((window as any).__game?.lines ?? []).slice(-6), lastLog: document.querySelector('.uk-log-entry:last-child')?.outerHTML ?? '', vDecl: ui.session.validate({ type: 'DECLINE_REACTIVE_STRATAGEM', player: 2 }), vCtw: ui.session.validate({ type: 'CONTINUE_TO_WOUNDS' }), pending: ui.session.pending, seatPlayer: ui.session.player, fight: Object.fromEntries(Object.entries(ui.session.state.phase_state?.fight ?? {}).filter(([k]) => /active|await|pending_melee|current|fought|selecting/i.test(k)).map(([k, x]) => [k, JSON.stringify(x).slice(0, 120)])), seatKeys: Object.keys(ui.session ?? {}).slice(0, 30), game: Object.keys((window as any).__game ?? {}).slice(0, 30), vDecl0: ui.session.validate({ type: 'DECLINE_REACTIVE_STRATAGEM' }), offers: ui.session.state.phase_state?.shooting?.reactive_stratagem_offers ?? ui.session.state.phase_state?.shooting?.awaiting_reactive_stratagem, keys: Object.keys(ui.session.state.phase_state?.shooting ?? {}).filter((k) => /react/i.test(k)), buttons: [...document.querySelectorAll('button')].filter((b) => (b as HTMLElement).offsetParent !== null).map((b) => (b.textContent ?? '').trim().slice(0, 30)).filter((t) => t !== 'Use').slice(0, 30) }; })).slice(0, 4000)}`);
      say(`STUCK probe: ${JSON.stringify(await page.evaluate(async () => { const ui = (window as any).__game.play.mounted.ui; const sub: unknown[] = []; const c = ui.session.client; const o = c.submit.bind(c); c.submit = (a: unknown, r: unknown) => { sub.push(a); return o(a, r); }; const od = c.decide.bind(c); c.decide = (id: unknown, a: unknown, r: unknown) => { sub.push({ decide: id, a }); return od(id, a, r); }; const b = document.querySelector('#board-host button[data-action-type]:not([disabled])') as HTMLElement | null; const h0 = ui.session.history.length; b?.click(); await new Promise((r) => setTimeout(r, 1000)); c.submit = o; c.decide = od; return { btn: b?.outerHTML.slice(0, 200), sub, h0, h1: ui.session.history.length, rej: ui.session.lastRejection, err: ui.error, pending: ui.session.pending, clientDecisions: [...c.decisions.values()].map((d: any) => ({ id: d.id, kind: d.kind, player: d.player, responses: d.responses })) }; }))}`);
      await shot('stuck');
      check(false, `${id}: no progress (${sig})`);
      break;
    }
    // the hot-seat handoff ("I'm Player N")
    if (v.handoff.length) {
      if (!run.dialogs.has('handoff')) await shot(`handoff-${v.handoff[0]}`);
      run.dialogs.set('handoff', (run.dialogs.get('handoff') ?? 0) + 1);
      await page.locator('#overlay button').first().click();
      await page.waitForTimeout(250);
      continue;
    }
    // FIGHT: the board's AttackAssignmentDialog (Godot's dialog) wins over the HUD's weapon/target prompt shown with it
    if (opts.flow === 'fight' && (await page.locator('#AttackAssignmentDialog').count()) > 0) {
      if (!run.dialogs.has('AttackAssignmentDialog')) {
        await shot('attack-dialog');
        const hud = v.prompt?.dialog === 'AttackAssignmentDialog';
        if (hud) run.notes.push('UI gap: the HUD shows its own AttackAssignmentDialog prompt (weapon -> target selects) next to the board\'s dialog');
      }
      run.dialogs.set('AttackAssignmentDialog', (run.dialogs.get('AttackAssignmentDialog') ?? 0) + 1);
      const h0 = v.history;
      // the board dialog can sit under the HUD's own AttackAssignmentDialog prompt (phone: the HUD prompt is docked over
      // the controls): Playwright's trial click finds out
      const covered = async (sel: string): Promise<boolean> => (await page.locator(sel).click({ trial: true, timeout: 1500 }).then(() => false, () => true));
      const blocked = (await covered('#AttackAssignmentDialog #AllToTargetButton')) || (await covered('#AttackAssignmentDialog #ConfirmButton'));
      if (blocked) {
        // the HUD prompt's own Confirm sends ASSIGN_ATTACKS per row + CONFIRM_AND_RESOLVE_ATTACKS but no ROLL_DICE (not
        // FightController._on_attacks_confirmed's BATCH): the fight never resolves and the prompt comes back, so the
        // player is stuck. Recorded as a failure; the board dialog is then driven by DOM clicks to cover the rest.
        if (!run.dialogs.has('aad-covered')) {
          await shot('attack-dialog-covered');
          check(false, `${id}: the board's AttackAssignmentDialog (All to Target / Fight!) is covered by the HUD's AttackAssignmentDialog prompt, whose Confirm sends no ROLL_DICE — the player cannot fight (UI gap → Y5); continuing by DOM click`);
        }
        run.dialogs.set('aad-covered', 1);
      }
      const tap = async (sel: string): Promise<void> => { if (blocked) await page.locator(sel).evaluate((b: Element) => (b as HTMLElement).click()); else await page.locator(sel).click(); };
      await tap('#AttackAssignmentDialog #AllToTargetButton');
      await page.waitForTimeout(200);
      await shot('attack-dialog-all-to-target');
      await tap('#AttackAssignmentDialog #ConfirmButton');
      await page.waitForFunction((h: number) => (window as any).__game.play.mounted.ui.session.history.length > h, h0, { timeout: 10000 }).catch(() => undefined);
      await page.waitForTimeout(300);
      const last = await page.evaluate(() => { const h = (window as any).__game.play.mounted.ui.session.history; return h.length ? (h[h.length - 1].recorded ?? h[h.length - 1].action) : null; });
      check(last?.type === 'BATCH_FIGHT_ACTIONS', `${id}: AttackAssignmentDialog — All to Target, Fight! sent ${last?.type} (${JSON.stringify(last?.sub_actions?.map((x: any) => x.type) ?? [])})`);
      await shot('attack-dialog-fight');
      continue;
    }
    // a stratagem prompt (a window, or the defender's reactive dialog): the first card not used yet, else "No stratagem"
    // Z4-10: the activation's attacks confirmed (a window open after CONFIRM_AND_RESOLVE_ATTACKS, or ROLL_DICE due after it):
    // no assignment UI left on the board — neither the dialog nor the #fight-targets / #weapons fallback
    if (opts.flow === 'fight') {
      const r = await page.evaluate(() => { const f = (window as any).__game.play.mounted.ui.session.state.phase_state?.fight ?? {}; return { confirmed: (f.confirmed_attacks ?? []).length, rollDue: (f.confirmed_attacks ?? []).length > 0 && Object.keys(f.staged_fight_state ?? {}).length === 0 && f.awaiting_melee_saves !== true, window: !!(window as any).__game.play.mounted.ui.session.state.phase_state?.base?._window_pending?.window_id, dialog: document.querySelectorAll('#AttackAssignmentDialog').length, fallback: document.querySelectorAll('#board-host #fight-targets, #board-host #weapons, #board-host button[data-ui="attack"]').length }; });
      const k = r.confirmed > 0 ? (r.window ? 'z4-10-window' : r.rollDue ? 'z4-10-roll' : 'z4-10-resolving') : '';
      if (k !== '' && !run.dialogs.has(k)) {
        run.dialogs.set(k, 1);
        // the player taps the fighting unit (the board's #fight-targets fallback is drawn for the selected fighter)
        const fid = await page.evaluate(() => String((window as any).__game.play.mounted.ui.session.state.phase_state?.fight?.active_fighter_id ?? ''));
        if (fid !== '' && !r.window) {
          await tapUnit(page, fid);
          await page.waitForTimeout(300);
          const n = await page.evaluate(() => ({ dialog: document.querySelectorAll('#AttackAssignmentDialog').length, fallback: document.querySelectorAll('#board-host #fight-targets, #board-host #weapons, #board-host button[data-ui="attack"]').length }));
          r.dialog = n.dialog;
          r.fallback = n.fallback;
        }
        await shot(`confirmed-${k.slice(6)}-no-assignment-ui`);
        check(r.dialog === 0 && r.fallback === 0, `${id}: attacks confirmed${r.window ? ', a window open' : r.rollDue ? ', ROLL_DICE due' : ', resolving'}: no AttackAssignmentDialog (${r.dialog}) and no #fight-targets / #weapons (${r.fallback}) on the board (Z4-10)`);
      }
    }
    if (v.prompt && v.prompt.dialog === 'StratagemDialog') {
      const who = v.window?.player ?? (/Player (\d)/.exec(v.prompt.title) ? Number(/Player (\d)/.exec(v.prompt.title)![1]) : v.seat);
      const where = v.window?.id ?? (v.rsPhase === 'awaiting_reactive_stratagem' ? 'enemy_targets_unit_shooting (reactive)' : v.prompt.title);
      for (const o of v.prompt.cards) if (!run.offered.has(o.id)) run.offered.set(o.id, { name: o.name, player: who, window: where });
      const fresh = v.prompt.cards.find((o: any) => !opts.exclude.has(o.id) && !run.used.some((u) => u.id === o.id) && v.cp[who] >= o.cp);
      const opt = fresh ? page.locator(`.uk-hud-prompt .uk-prompt button[data-uk-highlight^="${fresh.id}|"]`).first() : null;
      if (fresh && opt && (await opt.count())) {
        await shot(`offer-${fresh.name}`);
        const cp0 = v.cp[who];
        const unit = (await opt.textContent())?.trim() ?? '';
        const h0 = v.history;
        await opt.click();
        await page.waitForFunction((h: number) => (window as any).__game.play.mounted.ui.session.history.length > h, h0, { timeout: 10000 }).catch(() => undefined);
        await page.waitForTimeout(300);
        const v2 = await view(page);
        const cp1 = v2?.cp[who] ?? cp0;
        const badge = await page.evaluate(() => [...document.querySelectorAll('[data-uk-cp]')].map((e) => e.getAttribute('data-uk-cp')).join(','));
        // the card's name as the log line says it (an ability card's legend adds " · Ability" / " · FREE")
        const logged = new RegExp(esc(fresh.name.split(' · ')[0]), 'i').test(v2?.logText ?? '');
        const use: CardUse = { card: fresh.name, id: fresh.id, player: who, window: where, cp: [cp0, cp1], logged, unit };
        run.used.push(use);
        await shot(`used-${fresh.name}`);
        check(cp1 === cp0 - fresh.cp, `${id}: ${fresh.name} (P${who}, ${where}) on ${unit}: CP ${cp0} -> ${cp1} (cost ${fresh.cp}; HUD CP badge ${badge})${logged ? '' : ' — the game log names no card (UI gap)'}`);
        continue;
      }
      const no = page.locator('.uk-hud-prompt .uk-prompt .uk-prompt-foot button, .uk-hud-prompt .uk-prompt button:text-matches("^No stratagem|Decline", "i")').first();
      await no.click();
      await page.waitForTimeout(200);
      continue;
    }
    // a pick prompt (FiringDeckDialog: the embarked models' weapons): tick the first, confirm
    if (v.prompt && (await page.locator('.uk-hud-prompt .uk-prompt input[data-uk-pick]').count()) > 0) {
      const key = v.prompt.dialog || v.prompt.title;
      await shot(`dialog-${key}`);
      run.dialogs.set(key, (run.dialogs.get(key) ?? 0) + 1);
      await page.locator('.uk-hud-prompt .uk-prompt input[data-uk-pick]').first().check();
      await page.locator('.uk-hud-prompt .uk-prompt [data-uk-submit="pick"]').first().click();
      await page.waitForTimeout(400);
      continue;
    }
    // a board-move prompt (PileInDialog, a consolidation: drag the models): its foot button (end / skip the move)
    if (v.prompt && /uk-v-board/.test(v.prompt.cls)) {
      const key = v.prompt.dialog || v.prompt.title;
      if (!run.dialogs.has(key)) await shot(`dialog-${key}`);
      run.dialogs.set(key, (run.dialogs.get(key) ?? 0) + 1);
      const foot = page.locator('.uk-hud-prompt .uk-prompt .uk-prompt-foot button').first();
      if (await foot.count()) await foot.click();
      else for (const t of ['END_PILE_IN', 'END_CONSOLIDATION']) if (v.buttons.includes(t)) { await page.locator(`#board-host button[data-action-type="${t}"]`).first().click(); break; }
      await page.waitForTimeout(300);
      continue;
    }
    // any other prompt (saves, the staged dock, next weapon, weapon order, re-rolls): first time screenshot, then its main button
    if (v.prompt) {
      const key = v.prompt.dialog || v.prompt.title;
      const seen = run.dialogs.get(key) ?? 0;
      run.dialogs.set(key, seen + 1);
      if (seen === 0) await shot(`dialog-${key}`);
      // the first WeaponOrderDialog of a run: "Fast roll (all at once)" (RESOLVE_WEAPON_SEQUENCE fast_roll: true). Godot then
      // continues between the weapons by itself (ShootingPhase._auto_continue_next_weapon): no Next Weapon click (see below)
      if (key === 'WeaponOrderDialog' && opts.stepOnly === true) {
        const step = page.locator('.uk-hud-prompt .uk-prompt button:text-is("Resolve weapon by weapon")').first();
        if (await step.count()) {
          await shot('weapon-order-step-by-step');
          await step.click();
          await page.waitForTimeout(300);
          continue;
        }
      }
      if (key === 'WeaponOrderDialog' && fastAll === null && opts.stepOnly !== true) {
        const btn = page.locator('.uk-hud-prompt .uk-prompt button:text-is("Fast roll (all at once)")').first();
        if (await btn.count()) {
          const n = await page.evaluate(() => ((window as any).__game.play.mounted.ui.session.state.phase_state?.shooting?.resolution_state?.assignments ?? []).length);
          fastAll = { shooter: v.shooter, weapons: n, stopped: false };
          await shot('weapon-order-fast-roll-all');
          await btn.click();
          await page.waitForTimeout(300);
          continue;
        }
      }
      // one shooter's staged resolution is fast-rolled (the atomic path from the dock)
      const fast = page.locator('.uk-hud-prompt .uk-prompt button:text-matches("Fast Roll", "i")').first();
      if (!fastDone && (await fast.count()) && run.dialogs.has('staged-seen')) { fastDone = true; run.notes.push('fast roll used'); await fast.click(); await page.waitForTimeout(250); continue; }
      if (/Roll to Wound|Continue to Saving/i.test((await page.locator('.uk-hud-prompt .uk-prompt').textContent()) ?? '')) run.dialogs.set('staged-seen', 1);
      // its options in turn (an option the engine refuses leaves the prompt up: the next one), then its decline
      const tries = (promptTries.get(sig) ?? 0) + 1;
      promptTries.set(sig, tries);
      const opts2 = page.locator('.uk-hud-prompt .uk-prompt button.uk-primary:not([disabled]), .uk-hud-prompt .uk-prompt fieldset button:not([disabled])');
      const nOpts = await opts2.count();
      if (tries <= nOpts) {
        const label = ((await opts2.nth(tries - 1).textContent()) ?? '').trim().slice(0, 40);
        await page.evaluate(() => { (window as any).__game.play.mounted.ui.session.lastRejection = null; });
        await opts2.nth(tries - 1).click();
        await page.waitForTimeout(300);
        const rej = await page.evaluate(() => (window as any).__game.play.mounted.ui.session.lastRejection as { actionType: string; reason: string } | null);
        if (rej) {
          await shot(`refused-${key}`);
          run.notes.push(`offer refused (Godot offers it too — StratagemManager eligible list): ${key} offers "${label}", the room refuses ${rej.actionType}: ${rej.reason}`);
        }
      }
      else {
        const foot = page.locator('.uk-hud-prompt .uk-prompt .uk-prompt-foot button').first();
        if (await foot.count()) { run.notes.push(`${key}: every option refused — declined`); await foot.click(); } else await page.locator('.uk-hud-prompt .uk-prompt button:not([disabled])').first().click();
      }
      await page.waitForTimeout(250);
      continue;
    }
    // not this seat's turn on the device: wait for the handoff
    // (FIGHT alternates: the active fighter's owner acts while not the active player)
    // (online: the page is the acting seat's already — actingPage)
    if (!on && v.seat !== 0 && v.seat !== v.active && !v.window && opts.flow !== 'fight' && !v.buttons.some((b: string) => b.startsWith('ORK11E_REACTIVE_MOVE_'))) { await page.waitForTimeout(200); continue; }
    // a card's reactive move follow-up (GRAB IT, ... : ShootingPhase._ork11e_start_reactive_move): auto-place, then confirm
    if (v.buttons.some((b: string) => b.startsWith('ORK11E_REACTIVE_MOVE_'))) {
      // the panel's own verdict (#reactive-move data-valid): a legal move is confirmed, else auto-placed once, else skipped
      const legal = (await page.locator('#board-host #reactive-move').getAttribute('data-valid').catch(() => null)) === 'true';
      const auto = !legal && v.buttons.includes('ORK11E_REACTIVE_MOVE_AUTO') && !rmAuto;
      const t = legal ? 'ORK11E_REACTIVE_MOVE_CONFIRM' : auto ? 'ORK11E_REACTIVE_MOVE_AUTO' : 'ORK11E_REACTIVE_MOVE_SKIP';
      if (auto) rmAuto = true;
      if (t === 'ORK11E_REACTIVE_MOVE_SKIP') { run.notes.push(`${id}: a reactive move not legal after Auto-move — Don't move`); rmAuto = false; }
      await shot(`reactive-move-${t}`);
      await page.locator(`#board-host button[data-action-type="${t}"]`).first().click();
      await page.waitForTimeout(400);
      if (t === 'ORK11E_REACTIVE_MOVE_CONFIRM') {
        const done = await view(page);
        check(!(done?.buttons ?? []).some((b: string) => b.startsWith('ORK11E_REACTIVE_MOVE_')), `${id}: a card's reactive move was auto-placed and confirmed from the board`);
        run.dialogs.set('reactive move', (run.dialogs.get('reactive move') ?? 0) + 1);
        rmAuto = false;
      }
      continue;
    }
    // OVERWATCH flow (Movement phase): the mover ends its Movement phase; the defender's movement_phase_end window
    // offers FIRE OVERWATCH (15.08), its snap shots and the mover's saves are answered by the prompts above
    if (opts.flow === 'overwatch') {
      // the phase ends from the phase bar's End button and its End-Phase gate (Godot's Main phase-action button), not a board button
      if (!ended && (await page.locator('.uk-phase-bar .uk-end:not([disabled])').count()) > 0 && v.window === null && v.prompt === null) {
        ended = true;
        await shot('end-movement');
        const label = await pressEndPhase(page);
        if (label === '') run.notes.push('End Movement: the End-Phase gate was backed out of');
        await page.waitForTimeout(400);
        continue;
      }
      for (const t of ['CONTINUE_TO_WOUNDS', 'CONTINUE_TO_SAVES', 'ALLOCATE_SAVES', 'CONFIRM_TARGETS', 'RESOLVE_SHOOTING']) {
        if (v.buttons.includes(t)) { await shot(`overwatch-${t}`); await page.locator(`#board-host button[data-action-type="${t}"]`).first().click(); await page.waitForTimeout(300); break; }
      }
      if (v.history !== (await view(page))?.history) continue;
      // the overwatch shooter's target (snap shots): the first offered
      if (v.targets.length > 0) { await page.locator('#board-host button[data-ui="shoot-target"]').first().click(); await page.waitForTimeout(300); continue; }
      await page.waitForTimeout(250);
      continue;
    }
    // FIGHT flow: pile-ins ended, a fighter picked, the AttackAssignmentDialog (All to target, Fight!), its dice / saves
    if (opts.flow === 'fight' && opts.fightPanel) {
      // tutorial gaps #2 / #3: Godot's FightController panel sections — the fighter-selection panel (Fight_<uid>) and the
      // FightResolutionDock (Roll to Wound ▶ / Continue to Saving Throws ▶, Fast Roll ⏩, the complete summary + Done ✔)
      const done = page.locator('#fight-stage[data-stage="complete"]');
      if ((await done.count()) > 0 && (await done.isVisible())) {
        const txt = String(await done.locator('#fight-stage-status').textContent());
        check(/^Melee attacks resolved — \d+ enemy models? destroyed\.$/.test(txt) && (await done.locator('#fight-stage-queue li[data-glyph="✔"]').count()) > 0, `${id}: the dock's complete summary ("${txt}"), every weapon row ✔`);
        await shot('fight-dock-complete');
        if (opts.fightLeave) {
          // fight_leave: the summary is left up (no Done ✔) and the Fight phase ends — FightResolutionDock goes with
          // FightController, so the summary must not follow the game into the next phase (W13 follow-up)
          let label = '';
          if ((await page.locator('.uk-phase-bar .uk-end:not([disabled])').count()) > 0) label = await pressEndPhase(page);
          await page.waitForTimeout(400);
          // set-up only: whatever the phase still asks (a window to decline, another END_) through the UI's pipeline
          const after = await page.evaluate(() => {
            const g = (window as any).__game;
            for (let k = 0; k < 30 && Number(g.getState().meta.phase) === 10; k++) {
              const st = g.getState();
              const decider = Number(st.phase_state?.base?._window_pending?.player ?? 0);
              if (decider > 0) { if (!g.dispatch({ type: 'DECLINE_WINDOW_STRATAGEM', player: decider }).success) break; continue; }
              const pick = (g.availableActions() as any[]).find((a) => /^END_/.test(String(a.type)));
              if (!pick || !g.dispatch({ ...pick, player: pick.player ?? st.meta.active_player }).success) break;
            }
            // the other side's fighters are still to fight (their activations are not this check's subject): the phase
            // moves on through the test hook's PhaseManager.transition_to_phase, as a scenario's set-up does
            if (Number(g.getState().meta.phase) === 10) g.transitionToPhase(11);
            const st2 = g.getState();
            console.log('[e2e] fight_leave stop', JSON.stringify({ phase: st2.meta.phase, acts: (g.availableActions() as any[]).map((a) => `${a.type}:${a.unit_id ?? a.actor_unit_id ?? ''}:${a.player ?? ''}`).slice(0, 12), win: st2.phase_state?.base?._window_pending ?? null }));
            return Number(g.getState().meta.phase);
          });
          await page.locator('.uk-phase-banner').waitFor({ state: 'hidden', timeout: 6000 }).catch(() => undefined);
          await page.waitForTimeout(300);
          const left = await page.locator('#fight-stage').count();
          const melee = /MELEE RESOLUTION/.test(String(await page.locator('#board-host').textContent()));
          await shot('fight-dock-after-phase-end');
          check(after === 11 && left === 0 && !melee, `${id}: after the Fight phase ends (End: "${label}"; phase now ${after}) the dock's summary is gone (#fight-stage ${left}, MELEE RESOLUTION on screen ${melee})`);
          run.dialogs.set('fight-dock:complete', 1);
          run.dialogs.set('fight-dock:left-with-phase', 1);
          break;
        }
        await page.locator('#fight-stage-done').click();
        await page.waitForTimeout(250);
        check((await page.locator('#fight-stage').count()) === 0, `${id}: Done ✔ dismisses the dock`);
        run.dialogs.set('fight-dock:complete', 1);
        continue;
      }
      const sel = page.locator('#fight-select[data-mine="true"]');
      if ((await sel.count()) > 0 && (await sel.isVisible()) && !run.dialogs.has('fight-select:picked')) {
        const info = await sel.evaluate((el: HTMLElement) => ({ turn: el.querySelector('#fight-select-turn')?.textContent ?? '', sub: el.querySelector('#fight-select-subphase')?.textContent ?? '', heads: [...el.querySelectorAll('.fight-sub-head')].map((h) => h.textContent ?? ''), current: el.querySelector('.fight-sub.current')?.getAttribute('data-subphase') ?? '', picks: [...el.querySelectorAll('button[data-action-type="SELECT_FIGHTER"]:not([disabled])')].map((b) => (b as HTMLElement).dataset.unit ?? ''), instr: el.querySelector('#fight-select-instructions')?.textContent ?? '' }));
        check(/^PLAYER [12]'S TURN TO SELECT$/.test(info.turn) && /^Now: (Fights first|Remaining combats|Fights last)$/.test(info.sub) && info.heads[0] === 'Fights first' && info.heads[1] === 'Remaining combats' && info.picks.length > 0 && info.instr !== '', `${id}: the fighter-selection panel — "${info.turn}", "${info.sub}", sections ${info.heads.join(' ')} (current ${info.current}), ${info.picks.length} pickable, "${info.instr}"`);
        const fighter = (opts.shooters ?? []).find((u: string) => info.picks.includes(u)) ?? info.picks[0];
        await shot('fight-select-panel');
        await sel.locator(`#Fight_${fighter}`).click();
        await page.waitForTimeout(400);
        const now = await page.evaluate(() => String((window as any).__game.play.mounted.ui.session.state.phase_state?.fight?.active_fighter_id ?? ''));
        check(now === fighter, `${id}: Fight_${fighter} on the panel selects it to fight (active fighter ${now})`);
        run.dialogs.set('fight-select:picked', 1);
        continue;
      }
      const dock = page.locator('#fight-stage[data-mine="true"]');
      if ((await dock.count()) > 0 && (await dock.isVisible())) {
        const d = await dock.evaluate((el: HTMLElement) => ({ stage: el.dataset.stage ?? '', header: el.querySelector('#fight-stage-header')?.textContent ?? '', status: el.querySelector('#fight-stage-status')?.textContent ?? '', primary: el.querySelector('#fight-stage-continue')?.textContent ?? '', primaryOn: !(el.querySelector('#fight-stage-continue') as HTMLButtonElement | null)?.disabled, fast: !!el.querySelector('#fight-stage-fast'), rows: el.querySelectorAll('#fight-stage-queue li').length, cur: el.querySelectorAll('#fight-stage-queue li[data-glyph="▶"]').length }));
        if (d.stage === 'hits' || d.stage === 'wounds') {
          const want = d.stage === 'hits' ? 'Roll to Wound ▶' : 'Continue to Saving Throws ▶';
          if (!run.dialogs.has(`fight-dock:${d.stage}`)) {
            // the Command Re-roll chips show exactly when the engine offers USE_FIGHT_REROLL (FightPhase._fight_reroll_available)
            const rr = await page.evaluate(() => ({ offered: ((window as any).__game.play.mounted.ui.available().actions as any[]).some((a) => a.type === 'USE_FIGHT_REROLL'), chips: document.querySelectorAll('#fight-stage-reroll button[data-action-type="USE_FIGHT_REROLL"]').length, cp: (window as any).__game.play.mounted.ui.session.state.players }));
            check(rr.offered === rr.chips > 0, `${id}: the ${d.stage} pause's Command Re-roll chips follow the engine's offer (offered ${rr.offered}, ${rr.chips} chip(s))`);
            check(/^MELEE RESOLUTION — .+ vs .+$/.test(d.header) && d.primary === want && d.primaryOn && d.fast && d.rows > 0 && d.cur === 1 && (d.stage === 'hits' ? / — hit roll \d\+: \d+ hit\(s\)\./.test(d.status) : /^Wound roll \d\+ — \d+ wound\(s\) caused; .+ will make saves\./.test(d.status)), `${id}: the fight dock at its ${d.stage} pause — "${d.header}", "${d.status}", primary "${d.primary}", Fast Roll, ${d.rows} queue row(s)`);
            await shot(`fight-dock-${d.stage}`);
          }
          run.dialogs.set(`fight-dock:${d.stage}`, (run.dialogs.get(`fight-dock:${d.stage}`) ?? 0) + 1);
          const h0 = v.history;
          // the first pause steps with the primary button; a later one hands the rest to Fast Roll ⏩
          if (!run.dialogs.has('fight-dock:stepped')) {
            run.dialogs.set('fight-dock:stepped', 1);
            await dock.locator('#fight-stage-continue').click();
          } else if (!run.dialogs.has('fight-dock:fast')) {
            run.dialogs.set('fight-dock:fast', 1);
            await dock.locator('#fight-stage-fast').click();
            await page.waitForTimeout(800);
            // the dock answers the hit / wound pauses itself; the defender's saves still stop it (05.03: theirs to roll)
            const after = await page.evaluate(() => { const f = (window as any).__game.play.mounted.ui.session.state.phase_state?.fight ?? {}; return { stage: String(f.staged_fight_state?.stage ?? ''), saves: f.awaiting_melee_saves === true }; });
            check(after.stage !== 'hits_pending' && after.stage !== 'wounds_pending', `${id}: Fast Roll ⏩ answers the activation's hit / wound pauses itself (left at: ${after.stage || (after.saves ? 'the defender\'s saves' : 'done')})`);
            await shot('fight-dock-fast');
          } else {
            // after Fast Roll a later pause must answer itself (the dock's _fast_finishing): give it a moment first
            await page.waitForTimeout(1000);
            const still = await page.evaluate(() => { const el = document.querySelector('#fight-stage') as HTMLElement | null; return el ? { stage: el.dataset.stage ?? '', fast: el.dataset.fast ?? '' } : null; });
            if (still && (still.stage === 'hits' || still.stage === 'wounds')) {
              check(still.fast !== 'true', `${id}: a later ${still.stage} pause ${still.fast === 'true' ? 'of the Fast Roll activation stopped (it must answer itself)' : 'is another activation\'s (Fast Roll is per activation): stepped by hand'}`);
              await dock.locator('#fight-stage-continue').click().catch(() => undefined);
            }
          }
          await page.waitForTimeout(350);
          if ((await view(page))?.history === h0) await page.waitForTimeout(400);
          continue;
        }
      }
    }
    if (opts.flow === 'fight') {
      const fv = await page.evaluate(() => { const st = (window as any).__game.play.mounted.ui.session.state; const f = st.phase_state?.fight ?? {}; return { fighter: String(f.active_fighter_id ?? ''), fought: (f.units_that_fought ?? []).length, dialog: !!document.querySelector('#AttackAssignmentDialog'), select: [...document.querySelectorAll('#board-host button[data-action-type="SELECT_FIGHTER"]')].map((b) => String((b as HTMLElement).dataset.unit)) }; });
      if (opts.fightPanel && fv.fought > 0 && !fv.fighter && (await page.locator('#fight-stage[data-stage="complete"]').count()) > 0) continue;
      if (fv.fought > 0 && !fv.fighter) { await shot('fight-resolved'); check(true, `${id}: the fight resolved through the dialog (${fv.fought} unit(s) fought)`); break; }
      for (const t of ['END_PILE_IN', 'CONTINUE_TO_WOUNDS', 'CONTINUE_TO_SAVES', 'ALLOCATE_SAVES', 'ROLL_DICE']) {
        if (v.buttons.includes(t)) { await shot(`fight-${t}`); await page.locator(`#board-host button[data-action-type="${t}"]`).first().click(); await page.waitForTimeout(300); break; }
      }
      if (v.history !== (await view(page))?.history) continue;
      const offered = [...fv.select, ...(await page.evaluate(() => ((window as any).__game.play.mounted.ui.available().actions as any[]).filter((a) => a.type === 'SELECT_FIGHTER').map((a) => String(a.unit_id ?? ''))))];
      // the scenario's fighter first (the pairing its card needs)
      const fighter = (opts.shooters ?? []).find((u: string) => offered.includes(u)) ?? offered[0] ?? '';
      if (fighter && !fv.fighter) {
        await tapUnit(page, String(fighter));
        await page.waitForTimeout(250);
        const b = page.locator(`#board-host button[data-action-type="SELECT_FIGHTER"][data-unit="${fighter}"]`).first();
        if (await b.count()) await b.click();
        await page.waitForTimeout(400);
        continue;
      }
      await page.waitForTimeout(250);
      continue;
    }
    // the board flow (active player)
    if (v.buttons.includes('CONFIRM_TARGETS')) {
      await page.locator('#board-host button[data-action-type="CONFIRM_TARGETS"]').first().click();
      await page.waitForTimeout(300);
      continue;
    }
    for (const t of ['RESOLVE_WEAPON_SEQUENCE', 'CONTINUE_SEQUENCE', 'COMPLETE_SHOOTING_FOR_UNIT', 'ALLOCATE_SAVES', 'CONTINUE_TO_WOUNDS', 'CONTINUE_TO_SAVES']) {
      if (v.buttons.includes(t)) {
        if (!run.dialogs.has(`board:${t}`)) await shot(`board-${t}`);
        run.dialogs.set(`board:${t}`, (run.dialogs.get(`board:${t}`) ?? 0) + 1);
        await page.locator(`#board-host button[data-action-type="${t}"]`).first().click();
        await page.waitForTimeout(300);
        break;
      }
    }
    if (v.history !== (await view(page))?.history) continue;
    // FIRING DECK (24.14): a transport with embarked models lends them its deck automatically (Godot's
    // _compute_firing_deck_plan only ever returns "auto"): the loaned guns are in its weapon tree
    if (!fdChecked && v.shooter !== '' && v.targets.length > 0) {
      const fd = await page.evaluate((t: string) => { const st = (window as any).__game.play.mounted.ui.session.state; const u = st.units[t]; return { deck: Number(u?.transport_data?.firing_deck ?? 0), embarked: (u?.transport_data?.embarked_units ?? []).length, loans: u?.flags?.firing_deck_weapons ?? null, tree: [...document.querySelectorAll('#board-host button[data-ui="weapon"]')].map((b) => String((b as HTMLElement).dataset.weapon)) }; }, v.shooter);
      if (fd.deck > 0 && fd.embarked > 0) {
        fdChecked = true;
        await shot('firing-deck-weapons');
        const loaned = Array.isArray(fd.loans) ? fd.loans.map((l: any) => String(l.weapon_id)) : [];
        check(loaned.length > 0 && loaned.every((w: string) => fd.tree.some((t: string) => t.includes(w) || w.includes(t))), `${id}: FIRING DECK — ${v.shooter}'s embarked models lend ${loaned.length} gun(s) (${loaned.join(', ')}); its weapon list: ${fd.tree.join(', ')}`);
      }
    }
    if (v.shooter !== '' && tried.has(v.shooter) && v.targets.length > 0) {
      // targets offered for the active shooter: split fire (two weapons, two targets) once, else all at the first target
      const k = (shooterSteps.get(v.shooter) ?? 0) + 1;
      shooterSteps.set(v.shooter, k);
      if (k > 3) {
        // target clicks assign nothing (the shown shooter is not the engine's): skip it, move on
        tried.add(v.shooter);
        run.notes.push(`${v.shooter}: no assignment after 3 target clicks — skipped`);
        const skip = page.locator(`#board-host button[data-action-type="SKIP_UNIT"][data-unit="${v.shooter}"]`).first();
        if (await skip.count()) await skip.click();
        shooterSteps.set(v.shooter, -100);
        await page.waitForTimeout(300);
        continue;
      }
      // the scenario's target for this shooter (its card's condition), when offered
      const want = opts.targets?.[v.shooter];
      if (want && v.targets.includes(want)) {
        await page.locator(`#board-host button[data-ui="shoot-target"][data-target="${want}"]`).first().click();
        await page.waitForTimeout(300);
        continue;
      }
      // a prompt opened since the view was read (the unit-selected window right after the tap): answer it first
      if (await promptOpen(page)) { await page.waitForTimeout(200); continue; }
      if (!splitDone && v.weapons.length >= 2 && v.targets.length >= 2 && !splitTried.has(v.shooter)) {
        // resumable: a prompt that opens on the first assignment (the deferred unit_selected_to_shoot window of a
        // tap-selected shooter, LV-2) is answered by the loop first, then the split goes on where it stopped
        const pendNow = (): Promise<string[]> => page.evaluate(() => (((window as any).__game.play.mounted.ui.session.state.phase_state.shooting.pending_assignments ?? []) as any[]).map((a: any) => `${a.weapon_id}->${a.target_unit_id}`));
        const pick = async (w: string): Promise<void> => {
          if ((await page.evaluate(() => String((window as any).__game.play.mounted.ui.selectedWeapon ?? ''))) !== w) await page.locator(`#board-host button[data-ui="weapon"][data-weapon="${w}"]`).first().click();
        };
        if (!(await pendNow()).some((x) => x === `${v.weapons[0]}->${v.targets[0]}`)) {
          await pick(v.weapons[0]);
          await page.locator(`#board-host button[data-ui="shoot-target"][data-target="${v.targets[0]}"]`).first().click();
          await page.waitForTimeout(200);
          if (await promptOpen(page)) continue;
        }
        // the second weapon at another target it can reach (range / visibility decide which)
        let held = false;
        const from = splitAt.get(v.shooter) ?? 1;
        for (let ti = from; ti < v.targets.length; ti++) {
          if (await promptOpen(page)) { held = true; break; }
          splitAt.set(v.shooter, ti + 1);
          await pick(v.weapons[1]);
          await page.locator(`#board-host button[data-ui="shoot-target"][data-target="${v.targets[ti]}"]`).first().click();
          await page.waitForTimeout(250);
          const k2 = await page.evaluate(() => new Set(((window as any).__game.play.mounted.ui.session.state.phase_state.shooting.pending_assignments ?? []).map((a: any) => a.target_unit_id)).size);
          if (k2 >= 2) break;
        }
        if (held) continue;
        splitTried.add(v.shooter);
        const asg = await pendNow();
        if (new Set(asg.map((x: string) => x.split('->')[1])).size >= 2) {
          splitDone = true;
          await shot('split-fire');
          check(true, `${id}: split fire — ${v.shooter}'s weapons at two targets (${asg.join(', ')})`);
        } else run.notes.push(`split fire not possible for ${v.shooter} (${asg.join(', ')}): its second weapon reaches no other target`);
        continue;
      }
      await page.locator('#board-host button[data-ui="shoot-target"]').first().click();
      await page.waitForTimeout(300);
      continue;
    }
    // the next shooter: tap it on the board, then Select
    // the scenario's shooters first (the pairing its card needs), then the rest in list order
    const next = (opts.shooters ?? []).find((u: string) => v.selectable.includes(u) && !tried.has(u)) ?? v.selectable.find((u: string) => !tried.has(u));
    // the active shooter has resolved its weapons and waits for Complete Shooting (the engine offers it): moving on
    // without it would leave the unit unshot (re-selectable) — the board must show the button
    const waiting = await page.evaluate((u: string) => u !== '' && ((window as any).__game.play.mounted.ui.available().actions as any[]).some((a) => a.type === 'COMPLETE_SHOOTING_FOR_UNIT' && String(a.actor_unit_id ?? '') === u), v.shooter);
    if (waiting && !run.notes.some((n) => n.startsWith(`${v.shooter}: waits for Complete Shooting`))) {
      run.notes.push(`${v.shooter}: waits for Complete Shooting, board buttons [${v.buttons.join(', ')}]`);
      await shot(`complete-missing-${v.shooter}`);
      check(false, `${id}: ${v.shooter} resolved its weapons and waits for Complete Shooting, but the board shows no Complete button (buttons: ${v.buttons.join(', ')})`);
    }
    if (next) {
      tried.add(next);
      // Godot's flow (ShootingController._try_click_select_shooter, Z2 sweep row 27): a tap on a unit that can shoot makes
      // it the shooter at once; only while the current shooter has staged assignments (UnitSwitchConfirmDialog) the tap
      // just selects it and its Select button switches
      const staged = await page.evaluate(() => ((window as any).__game.play.mounted.ui.session.state.phase_state?.shooting?.pending_assignments ?? []).length > 0);
      await tapUnit(page, next);
      await page.waitForTimeout(250);
      const now = await page.evaluate(() => String((window as any).__game.play.mounted.ui.session.state.phase_state?.shooting?.active_shooter_id ?? ''));
      if (!staged) {
        check(now === next, `${id}: tapping ${next} makes it the shooter (no Select button needed; active: ${now || '-'})`);
        // a failed check must not stall the rest of the run: the Select button, where the board still shows it
        const sel = page.locator(`#board-host button[data-action-type="SELECT_SHOOTER"][data-unit="${next}"]`).first();
        if (now !== next && (await sel.count())) await sel.click();
      } else {
        const sel = page.locator(`#board-host button[data-action-type="SELECT_SHOOTER"][data-unit="${next}"]`).first();
        check((await sel.count()) > 0, `${id}: ${v.shooter} has staged assignments: tapping ${next} only selects it; its Select button switches`);
        if (await sel.count()) await sel.click();
      }
      await page.waitForTimeout(300);
      continue;
    }
    // nothing left to shoot: end the phase from the phase bar's End button and its gate (ShootingPhaseSummaryDialog)
    if ((await page.locator('.uk-phase-bar .uk-end:not([disabled])').count()) > 0) {
      await shot('end-shooting');
      const label = await pressEndPhase(page);
      if (label === '') run.notes.push('End Shooting: the End-Phase gate was backed out of');
      await page.waitForTimeout(400);
      continue;
    }
    await page.waitForTimeout(250);
  }
  await shot('done');
  // the Game Log as the players read it (the HUD's Log tab): every card / ability named
  for (const pg of on ? on.pages : [page]) {
    page = pg;
    const tab = pg.locator('button[data-uk-hud-tab="log"]').first();
    if (await tab.isVisible().catch(() => false)) {
      await tab.click().catch(() => undefined);
      await pg.waitForTimeout(300);
      // the newest entries in view (the last card / ability uses of the phase)
      await pg.evaluate(() => { const es = document.querySelectorAll('.uk-log .uk-log-entry'); (es[Math.max(0, es.length - 6)] as HTMLElement | undefined)?.scrollIntoView({ block: 'start' }); });
      await pg.waitForTimeout(200);
      await shot('game-log');
    }
  }
  return run;
}

/** The ONLINE run: per scenario one relay room, P1 hosting on a desktop context, P2 joined on a phone context. */
async function runOnline(ids: string[]): Promise<void> {
  const { LegacyRelay } = (await import('@w40k/net/test-support/legacy-relay')) as unknown as { LegacyRelay: new () => { start(): Promise<number>; close(): Promise<void> } };
  const relay = process.env.RELAY_URL ? null : new LegacyRelay();
  const relayUrl = process.env.RELAY_URL ?? `ws://127.0.0.1:${await relay!.start()}`;
  say(`relay ${relayUrl}`);
  const desktop = { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 };
  const phone = { ...devices['Pixel 7'] };
  for (const id of ids) {
    cur = { scenario: id, device: 'online' };
    const dir = join(OUT, id);
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(dir, { recursive: true });
    const errors: string[] = [];
    const ctxs: any[] = [];
    const open = async (dev: object, name: string): Promise<Page> => {
      const ctx = await pinned(browser.newContext(dev));
      ctxs.push(ctx);
      const pg = await ctx.newPage();
      pg.on('pageerror', (e: Error) => errors.push(`${name}: ${String(e)}`));
      pg.on('console', (m: any) => { if (m.type() === 'error' && !/WebSocket|favicon|ERR_INTERNET_DISCONNECTED|Failed to load resource/.test(m.text())) errors.push(`${name} console: ${m.text()}`); });
      // the relay URL in the app's settings (as a player sets it)
      await pg.goto(base);
      await pg.waitForSelector('body[data-ready="1"]', { timeout: 60000 });
      await pg.click('#btn-settings');
      await pg.fill('#set-relay', relayUrl);
      await pg.click('#btn-save-settings');
      return pg;
    };
    let invite = '';
    const join2 = async (pg: Page): Promise<void> => {
      await pg.goto(invite.replace(/^https?:\/\/[^/]+/, base.replace(/\/game\/?$/, '')));
      await pg.waitForSelector('body[data-ready="1"]', { timeout: 60000 });
      await pg.waitForSelector('#game #board-host svg', { timeout: 60000 });
    };
    const on: Online = {
      pages: [],
      steps: 0,
      mismatches: [],
      rejoined: false,
      async boot(sid: string): Promise<boolean> {
        const host = await open(desktop, 'host');
        await host.goto(`${base}?scenario=${sid}&mode=host`);
        await host.waitForSelector('#app[data-ready="true"], #boot-error', { timeout: 90000 });
        const err = await host.locator('#boot-error').textContent().catch(() => null);
        if (err) { check(false, `${sid}: boot: ${err}`); return false; }
        await host.waitForSelector('#invite-link', { timeout: 30000 });
        invite = await host.inputValue('#invite-link');
        const code = String(await host.locator('#lobby-code').textContent());
        await host.screenshot({ path: join(dir, '00-host-lobby.png') });
        const guest = await open(phone, 'phone');
        await join2(guest);
        await host.waitForFunction(() => !document.getElementById('lobby-panel'), null, { timeout: 20000 }).catch(() => undefined);
        const seat = await guest.evaluate(() => Number((window as any).__game?.play?.mounted?.ui?.session?.seat ?? 0));
        check(seat === 2 && (await host.locator('#lobby-panel').count()) === 0, `${sid}: P1 hosts the scenario (code ${code}), the phone joined from the invite link as P${seat}`);
        this.pages = [host, guest];
        return true;
      },
      async rejoin(seat: number): Promise<Page> {
        const old = ctxs.splice(seat - 1, 1, null)[0];
        await old.close();
        const host = this.pages[0];
        await host.waitForSelector('#disconnect-dialog', { timeout: 15000 }).catch(() => undefined);
        await host.screenshot({ path: join(dir, 'rejoin-host-disconnect.png') });
        const dc = /disconnected/i.test(String(await host.locator('#disconnect-dialog').textContent().catch(() => '')));
        const pg = await open(phone, 'phone (rejoined)');
        ctxs[seat - 1] = ctxs.pop();
        await join2(pg);
        await host.waitForFunction(() => !document.getElementById('disconnect-dialog'), null, { timeout: 20000 }).catch(() => undefined);
        check(dc && (await host.locator('#disconnect-dialog').count()) === 0, `${id}: the host saw P${seat} disconnect (dialog) and come back (dialog closed)`);
        this.pages[seat - 1] = pg;
        return pg;
      },
    };
    try {
      const sc = JSON.parse(readFileSync(join(SCEN, `${id}.json`), 'utf8'));
      const exclude = new Set<string>(((sc.decline_cards ?? []) as string[]).map(String));
      const r = await playShooting(null, id, dir, { split: sc.split_fire !== false, exclude, pass: 1, flow: String(sc.flow ?? 'shooting'), phase: Number(sc.transition_to_phase ?? 8), online: on, shooters: sc.shooters, targets: sc.targets });
      if (on.pages.length === 2) {
        await syncCheck(on);
        check(on.steps > 0 && on.mismatches.length === 0, `${id}: both screens' state (room sync hash) equal after every step (${on.steps} step(s) compared${on.mismatches.length ? `; ${on.mismatches.join('; ')}` : ''})`);
      }
      say(`${id}: used ${r.used.map((u) => `${u.card} (P${u.player})`).join(', ')}; dialogs ${JSON.stringify([...r.dialogs])}; notes ${r.notes.join(' | ')}`);
      writeFileSync(join(dir, 'run.json'), JSON.stringify({ offered: [...r.offered], used: r.used, dialogs: [...r.dialogs], notes: r.notes, steps: on.steps, mismatches: on.mismatches, rejoined: on.rejoined }, null, 1));
    } catch (e) {
      check(false, `threw: ${e instanceof Error ? e.stack ?? e.message : String(e)}`);
    } finally {
      check(errors.length === 0, `${id}: no page errors${errors.length ? `: ${errors.slice(0, 4).join(' | ')}` : ''}`);
      for (const c of ctxs) if (c) await c.close().catch(() => undefined);
    }
  }
  await relay?.close();
}

try {
  const only = arg('only', '');
  const ids = readdirSync(SCEN).filter((f) => f.endsWith('.json')).map((f) => f.replace(/\.json$/, '')).filter((x) => only === '' || only.split(',').includes(x));
  if (ONLINE) await runOnline(ids.filter((x) => only !== '' || ONLINE_SCENARIOS.includes(x)));
  const which = ONLINE ? 'none' : arg('device', 'both');
  const devs: Array<[string, object]> = [];
  if (which !== 'phone' && which !== 'none') devs.push(['desktop', { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 }]);
  if (which !== 'desktop' && which !== 'none') devs.push(['phone', { ...devices['Pixel 7'] }]);
  for (const [dname, dev] of devs) {
    for (const id of ids) {
      cur = { scenario: id, device: dname };
      const dir = join(OUT, dname, id);
      rmSync(dir, { recursive: true, force: true });
      mkdirSync(dir, { recursive: true });
      const ctx = await pinned(browser.newContext(dev));
      const page = await ctx.newPage();
      const errors: string[] = [];
      page.on('pageerror', (e: Error) => errors.push(String(e)));
      const consoleLines: string[] = [];
      page.on('console', (m: any) => { consoleLines.push(`[${m.type()}] ${m.text()}`); if (/fight_leave stop/.test(m.text())) console.log(m.text()); if (m.type() === 'error' && !/favicon|Failed to load resource/.test(m.text())) errors.push(`console: ${m.text()}`); });
      try {
        const sc = JSON.parse(readFileSync(join(SCEN, `${id}.json`), 'utf8'));
        // passes: each replays the scenario skipping the cards earlier passes used, until a pass uses no new card
        // cards the scenario declines (its window answered with "No stratagem"), e.g. to reach a declined window's state
        const exclude = new Set<string>(((sc.decline_cards ?? []) as string[]).map(String));
        const r: Run = { offered: new Map(), used: [], dialogs: new Map(), notes: [] };
        for (let pass = 1; pass <= Number(sc.passes ?? 3); pass++) {
          const one = await playShooting(page, id, dir, { split: pass === 1 && sc.split_fire !== false, exclude, pass, flow: String(sc.flow ?? 'shooting'), phase: Number(sc.transition_to_phase ?? 8), shooters: sc.shooters, targets: sc.targets, stepOnly: sc.step_only === true, fightPanel: sc.fight_panel === true, fightLeave: sc.fight_leave === true, grenade: sc.grenade === true, grenadeThrow: sc.grenade_throw, abilityChoice: sc.ability_choice, splitPicker: sc.split_picker, readouts: sc.readouts, keys: sc.keys });
          for (const [k, o] of one.offered) if (!r.offered.has(k)) r.offered.set(k, o);
          for (const [k, c] of one.dialogs) r.dialogs.set(k, (r.dialogs.get(k) ?? 0) + c);
          r.used.push(...one.used);
          r.notes.push(...one.notes.map((x) => `pass ${pass}: ${x}`));
          for (const u of one.used) exclude.add(u.id);
          const left = [...r.offered.keys()].filter((k) => !exclude.has(k));
          say(`${id} pass ${pass}: used ${one.used.length}; offered but unused so far: ${left.map((k) => r.offered.get(k)!.name).join(', ') || '-'}`);
          if (one.used.length === 0 || left.length === 0) break;
        }
        say(`${id}: offered ${[...r.offered.values()].map((o) => `${o.name}(P${o.player} ${o.window})`).join(', ')}`);
        say(`${id}: used ${r.used.map((u) => u.card).join(', ')}; dialogs ${JSON.stringify([...r.dialogs])}; notes ${r.notes.join(' | ')}`);
        writeFileSync(join(dir, 'run.json'), JSON.stringify({ offered: [...r.offered], used: r.used, dialogs: [...r.dialogs], notes: r.notes }, null, 1));
        // expect_sequence {unit: n}: the unit's weapon sequence ran through all n weapons — between its
        // RESOLVE_WEAPON_SEQUENCE and its COMPLETE_SHOOTING_FOR_UNIT the game accepted n - 1 CONTINUE_SEQUENCE (G12)
        const hist = await page.evaluate(() => ((window as any).__game.play.mounted.ui.session.history ?? []).map((h: any) => ({ type: String(h.action?.type ?? h.type ?? ''), unit: String(h.action?.actor_unit_id ?? '') })));
        for (const [u, n] of Object.entries((sc.expect_sequence ?? {}) as { [u: string]: number })) {
          const from = hist.findIndex((h: { type: string; unit: string }) => h.type === 'RESOLVE_WEAPON_SEQUENCE' && h.unit === u);
          const to = hist.findIndex((h: { type: string; unit: string }, i: number) => i > from && h.type === 'COMPLETE_SHOOTING_FOR_UNIT' && h.unit === u);
          const cont = from < 0 || to < 0 ? -1 : hist.slice(from, to).filter((h: { type: string }) => h.type === 'CONTINUE_SEQUENCE').length;
          check(cont === n - 1, `${id}: ${u}'s ${n} weapons all resolved before Complete Shooting (${cont} of ${n - 1} CONTINUE_SEQUENCE accepted${from < 0 ? '; no RESOLVE_WEAPON_SEQUENCE' : to < 0 ? '; no COMPLETE_SHOOTING_FOR_UNIT' : ''})`);
        }
        // expect_dialogs [key]: each dialog / panel step the scenario must have reached (run.dialogs keys)
        for (const k of (sc.expect_dialogs ?? []) as string[]) check(r.dialogs.has(k), `${id}: reached ${k}`);
        // expect_fought [unit]: the unit's attacks were sent from the AttackAssignmentDialog (a BATCH_FIGHT_ACTIONS with
        // its ASSIGN_ATTACKS) and resolved (a ROLL_DICE after it)
        const fhist = await page.evaluate(() => ((window as any).__game.play.mounted.ui.session.history ?? []).map((h: any) => { const a = h.action ?? h; return { type: String(a.type ?? ''), subs: ((a.sub_actions ?? a.payload?.sub_actions ?? []) as any[]).map((x) => ({ type: String(x.type ?? ''), unit: String(x.unit_id ?? x.actor_unit_id ?? ''), weapon: String(x.weapon_id ?? x.payload?.weapon_id ?? '') })) }; }));
        for (const u of (sc.expect_fought ?? []) as string[]) {
          const i = fhist.findIndex((h: { type: string; subs: Array<{ type: string; unit: string }> }) => h.type === 'BATCH_FIGHT_ACTIONS' && h.subs.some((x) => x.type === 'ASSIGN_ATTACKS' && x.unit === u));
          const rolled = i >= 0 && (fhist[i].subs.some((x: { type: string }) => x.type === 'ROLL_DICE') || fhist.slice(i + 1).some((h: { type: string }) => h.type === 'ROLL_DICE'));
          const weapons = i >= 0 ? [...new Set(fhist[i].subs.filter((x: { type: string; unit: string }) => x.type === 'ASSIGN_ATTACKS' && x.unit === u).map((x: { weapon: string }) => x.weapon))] : [];
          check(i >= 0 && rolled, `${id}: ${u} fought from the AttackAssignmentDialog (Fight! sent ${weapons.join(', ') || 'nothing'}${i >= 0 && !rolled ? '; never rolled' : ''})`);
        }
        // the cards the scenario exists for (its Godot set-up's card): offered AND used through the UI
        for (const want of (sc.expect_used ?? []) as string[]) {
          const u = r.used.find((x) => x.id === want);
          check(!!u, `${id}: ${want} offered and used through the UI${u ? ` (${u.card})` : r.offered.has(want) ? ' — offered but not used' : ' — never offered'}`);
        }
      } catch (e) {
        check(false, `threw: ${e instanceof Error ? e.stack ?? e.message : String(e)}`);
      } finally {
        check(errors.length === 0, `no page errors${errors.length ? `: ${errors.slice(0, 4).join(' | ')}` : ''}`);
        // the app's console (engine [StratagemWindow] / phase logs): the run's debug log
        writeFileSync(join(dir, 'console.log'), consoleLines.join('\n') + '\n');
        // the end state's facts a card's conditions read (debugging a never-offered card)
        const facts = await page.evaluate(() => { try { const ui = (window as any).__game.play.mounted.ui; const st = ui.session.state; return { phase: st.meta.phase, factions: Object.fromEntries(Object.entries(st.factions ?? {}).map(([k, f]: any) => [k, { detachment: f.detachment, detachments: f.detachments }])), cp: Object.fromEntries(Object.entries(st.players ?? {}).map(([k, p]: any) => [k, p.cp])), history: (ui.session.history ?? []).map((h: any) => `${h.action?.type ?? h.type ?? '?'}${h.action?.payload?.stratagem_id ? ' ' + h.action.payload.stratagem_id : ''}${h.action?.actor_unit_id ? ' ' + h.action.actor_unit_id : ''}`), }; } catch (e) { return { error: String(e) }; } }).catch((e: unknown) => ({ error: String(e) }));
        writeFileSync(join(dir, 'facts.json'), JSON.stringify(facts, null, 1));
        await ctx.close();
      }
    }
  }
} finally {
  await browser.close();
  await srv.close();
  writeFileSync(join(OUT, 'report.json'), JSON.stringify(results, null, 1));
  const failed = results.filter((r) => !r.ok);
  say(`${results.length - failed.length}/${results.length} passed; screenshots in ${OUT}`);
  process.exit(failed.length === 0 ? 0 : 1);
}
