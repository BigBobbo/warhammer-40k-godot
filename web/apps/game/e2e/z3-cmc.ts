// Orks vs Custodes in the game app, hot seat, end to end (Playwright, desktop + phone): the COMMAND, MOVEMENT
// and CHARGE phase stratagem / ability prompts whose effects the Godot oracles proved (session Z3:
// 40k/tools/parity/export_{command,movement,charge}_effects_goldens.gd, the engine-exact goldens). Each case
// starts from a data-prepped state (a 40k/tests/saves fixture, served as a scenario by this script's own
// preview server), then plays with real clicks / taps on the board and the @w40k/ui-kit prompt: offer shown ->
// used through its button -> the effect checked on the board / HUD / state, with a screenshot per step. Reactive
// prompts of the non-active seat are answered after the hot-seat handoff cover.
// A known UI gap is pinned by its broken behaviour (an expect whose label starts "GAP (<owner>"): it passes while
// the gap is there and fails as "GAP FIXED?" once it is gone, so that step can then be played for real:
//   Y1 room.waitingOn: after SWIFT AS THE EAGLE the hot-seat cover passes to P1 while P2 owes the reactive move;
//   Y5 ui-kit: no RapidIngressDialog request for an open rapid_ingress decision (P2 cannot answer);
//   Z2 board: a charge drop / Snap to Contact sends APPLY_CHARGE_MOVE + COMPLETE_UNIT_CHARGE as one batch, refused
//      when APPLY opens a unit_ended_charge_move window (IMPENDING KRUNCH).
// Phone: taps are touch taps; drags are pointer (mouse) drags on the touch-emulated viewport.
//   node apps/game/e2e/z3-cmc.ts [--only <case,...>] [--device desktop|phone|both]   (from web/; npm run test:e2e:z3-cmc -w apps/game)
// Screenshots + steps.md (the step table): web/test-results/game-z3-cmc/. SKIP_BUILD=1 reuses the last build.
/* eslint-disable @typescript-eslint/no-explicit-any -- Playwright page callbacks and in-page state are untyped JSON */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';

type Page = any;
type Dict = { [k: string]: any };
const here = fileURLToPath(new URL('.', import.meta.url));
const app = resolve(here, '..');
const web = resolve(app, '../..');
const repo = resolve(web, '..');
const out = join(web, 'test-results', 'game-z3-cmc');
mkdirSync(out, { recursive: true });
const arg = (name: string, def: string): string => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && i + 1 < process.argv.length ? process.argv[i + 1] : def;
};
const t0 = Date.now();
const say = (s: string): void => void process.stdout.write(`[${((Date.now() - t0) / 1000).toFixed(1)}s] ${s}\n`);
const results: Array<{ ok: boolean; what: string }> = [];
const check = (ok: boolean, what: string): void => {
  results.push({ ok, what });
  say(`${ok ? 'PASS' : 'FAIL'} ${what}`);
};

// ── the scenarios: a fixture save (40k/tests/saves), the oracle case's data prep applied to the save (the
// same writes as export_{command,movement,charge}_effects_goldens.gd's _apply_prep), entered at its saved
// phase (START_GAME), then transition_to_phase; hot seat ──
interface Prep {
  detachments?: { [p: string]: string };
  kill?: { [u: string]: number };
  move_to?: { [u: string]: [number, number] };
  status?: { [u: string]: number };
  wounds_lost?: { [u: string]: number };
  model_fields?: { [u: string]: Dict };
  flags?: { [u: string]: Dict };
  cp?: { [p: string]: number };
  players?: { [p: string]: Dict };
  unready?: boolean;
}
interface Sc { id: string; fixture: string; prep?: Prep; transition_to_phase?: number; custodes_abilities?: boolean; martial_katah?: boolean; rng_seed?: number }
const SCENARIOS: { [id: string]: Sc } = {};
const scenario = (sc: Sc): Sc => (SCENARIOS[sc.id] = sc);
const PX = 40.0;
const PH = { COMMAND: 6, MOVEMENT: 7, SHOOTING: 8, CHARGE: 9, FIGHT: 10 } as const;

const GENERATED = resolve(web, 'packages/engine/src/data/generated');
const FIXTURE_DIRS = [resolve(repo, '40k/tests/saves'), resolve(repo, '40k/saves')];
const { ENGINE_DATA_FILES, engineDataFromJson, createEngineContext } = await import('@w40k/engine/engine-context');
const { loadAllFactionStratagemsDiffs } = await import('@w40k/engine/stratagems');
const engineData = engineDataFromJson(Object.fromEntries(ENGINE_DATA_FILES.map((f: string) => [f, JSON.parse(readFileSync(join(GENERATED, f), 'utf8'))])) as never);
/** The fixture save with the scenario's prep written into its JSON, gzip + base64 again (the .w40ksave codec). */
function preparedSave(sc: Sc): Uint8Array | null {
  const f = FIXTURE_DIRS.map((d) => join(d, `${sc.fixture}.w40ksave`)).find((q) => existsSync(q));
  if (!f) return null;
  const raw = readFileSync(f);
  if (!sc.prep) return raw;
  const s = JSON.parse(gunzipSync(Buffer.from(raw.toString('utf8'), 'base64')).toString('utf8'));
  const prep = sc.prep;
  for (const [p, det] of Object.entries(prep.detachments ?? {})) {
    s.factions[p].detachment = det;
    // StratagemManager.load_faction_stratagems_for_player: the detachment's stratagem list (the engine's own derivation).
    const ctx = createEngineContext(engineData as never, { initialState: s } as never);
    for (const c of loadAllFactionStratagemsDiffs(ctx as never, s as never) as Array<{ path: string; value: unknown }>) s.stratagem_manager.player_faction_stratagems[c.path.split('.').pop()!] = c.value;
  }
  if (prep.unready) {
    const rnd = Math.trunc(Number(s.meta.battle_round ?? 1));
    for (const u of Object.values<Dict>(s.units)) {
      u.flags = u.flags && typeof u.flags === 'object' && !Array.isArray(u.flags) ? u.flags : {};
      delete u.flags.cus11e_readied;
      u.flags.cus11e_master_of_katahs_round = rnd;
    }
  }
  for (const [uid, k] of Object.entries(prep.kill ?? {})) {
    const models: Dict[] = s.units[uid].models;
    let n = k;
    for (let i = models.length - 1; n > 0 && i >= 0; i--) {
      if (!(models[i].alive ?? true)) continue;
      Object.assign(models[i], { alive: false, current_wounds: 0 });
      n--;
    }
  }
  for (const [p, cp] of Object.entries(prep.cp ?? {})) s.players[p].cp = cp;
  for (const [p, f2] of Object.entries(prep.players ?? {})) Object.assign(s.players[p], f2);
  for (const [uid, at] of Object.entries(prep.move_to ?? {})) {
    const ms: Dict[] = (s.units[uid].models as Dict[]).filter((m) => m.position && m.alive !== false);
    const cx = ms.reduce((t, m) => t + Number(m.position.x), 0) / Math.max(1, ms.length);
    const cy = ms.reduce((t, m) => t + Number(m.position.y), 0) / Math.max(1, ms.length);
    for (const m of s.units[uid].models as Dict[]) if (m.position) m.position = { x: Number(m.position.x) + at[0] * PX - cx, y: Number(m.position.y) + at[1] * PX - cy };
  }
  for (const [uid, st] of Object.entries(prep.status ?? {})) s.units[uid].status = st;
  for (const [uid, k] of Object.entries(prep.wounds_lost ?? {})) for (const m of s.units[uid].models as Dict[]) if (m.alive !== false) m.current_wounds = Math.max(1, Number(m.current_wounds ?? m.wounds ?? 1) - k);
  for (const [uid, f2] of Object.entries(prep.model_fields ?? {})) for (const m of s.units[uid].models as Dict[]) Object.assign(m, f2);
  for (const [uid, f2] of Object.entries(prep.flags ?? {})) s.units[uid].flags = { ...(s.units[uid].flags ?? {}), ...f2 };
  return new Uint8Array(Buffer.from(gzipSync(Buffer.from(JSON.stringify(s), 'utf8')).toString('base64'), 'utf8'));
}

// ── the server: the game app's production build, previewed with /engine-data, /fixtures and /scenarios mounts ──
function mount(req: { url?: string }, res: { setHeader(k: string, v: string): void; end(b: string | Uint8Array): void; statusCode: number }, next: () => void): void {
  const url = decodeURIComponent((req.url ?? '').split('?')[0]);
  let m: RegExpExecArray | null;
  if ((m = /\/engine-data\/([\w.-]+\.json)$/.exec(url))) {
    const f = join(GENERATED, m[1]);
    if (existsSync(f)) return void (res.setHeader('content-type', 'application/json'), res.end(readFileSync(f)));
  } else if ((m = /\/fixtures\/z3e2e--([\w.-]+)\.w40ksave$/.exec(url))) {
    const bytes = SCENARIOS[m[1]] ? preparedSave(SCENARIOS[m[1]]) : null;
    if (bytes) return void (res.setHeader('content-type', 'application/octet-stream'), res.end(bytes));
  } else if ((m = /\/scenarios\/([\w.-]+)\.json$/.exec(url))) {
    const sc = SCENARIOS[m[1]];
    if (sc) {
      const { prep: _p, ...rest } = sc;
      return void (res.setHeader('content-type', 'application/json'), res.end(JSON.stringify({ disable_ai: true, steps: [], ...rest, fixture: `z3e2e--${sc.id}` })));
    }
  } else return next();
  res.statusCode = 404;
  res.end('');
}
const { build, preview } = (await import('vite')) as unknown as { build(c: unknown): Promise<unknown>; preview(c: unknown): Promise<{ resolvedUrls: { local: string[] }; close(): Promise<void> }> };
const outDir = join(web, '.build', 'game-e2e-z3-cmc');
const configFile = join(app, 'vite.config.mjs');
if (process.env.SKIP_BUILD !== '1' || !existsSync(outDir)) await build({ configFile, logLevel: 'warn', build: { outDir, emptyOutDir: true } });
const srv = await preview({ configFile, logLevel: 'warn', plugins: [{ name: 'z3-cmc-mounts', configurePreviewServer(s: any) { s.middlewares.use(mount); } }], build: { outDir }, preview: { port: 0, host: '127.0.0.1', strictPort: false } });
const base = srv.resolvedUrls.local[0].replace(/\/$/, '') + (srv.resolvedUrls.local[0].endsWith('/game/') ? '' : '/game');
say(`app ${base}/`);

const { chromium, devices } = (await import('playwright')) as unknown as { chromium: { launch(o?: unknown): Promise<any> }; devices: { [k: string]: any } };
const exe = process.env.PW_CHROMIUM ?? (existsSync('/opt/pw-browsers/chromium') ? '/opt/pw-browsers/chromium' : undefined);
const browser = await chromium.launch(exe ? { executablePath: exe } : {});

/** What the human seats see and the room holds. */
async function info(page: Page): Promise<Dict> {
  return page.evaluate(() => {
    const g = (window as any).__game;
    const room = g?.play?.local?.room;
    const st = room?.state;
    const w = st?.phase_state?.base?._window_pending;
    const prompt = document.querySelector('.uk-hud-prompt .uk-prompt');
    return {
      phase: Number(st?.meta?.phase ?? -1),
      active: Number(st?.meta?.active_player ?? 0),
      cp: [Number(st?.players?.['1']?.cp ?? 0), Number(st?.players?.['2']?.cp ?? 0)],
      turn: (document.getElementById('turn-info')?.textContent ?? '').trim(),
      handoff: !!document.querySelector('#handoff button'),
      window: w && Object.keys(w).length ? { id: String(w.window_id), player: Number(w.player), offers: (w.offers ?? []).map((o: any) => String(o.stratagem_id)) } : null,
      prompt: prompt ? { dialog: prompt.getAttribute('data-uk-dialog'), theirs: prompt.classList.contains('uk-theirs'), title: prompt.querySelector('h3')?.textContent ?? '', text: (prompt.textContent ?? '').replace(/\s+/g, ' ').slice(0, 300), buttons: [...prompt.querySelectorAll('button')].map((b) => (b.textContent ?? '').trim()).slice(0, 12) } : null,
      decisions: room?.openDecisions?.().map((d: any) => `${d.kind}:P${d.player}`) ?? [],
      log: (room?.log ?? []).slice(-6).map((e: any) => `#${e.seq} P${e.by} ${e.action?.type}`),
    };
  });
}
/** A real click (a tap on touch devices) on the unit's first alive model. */
async function tapUnit(page: Page, unitId: string): Promise<void> {
  const p = await page.evaluate((u: string) => {
    const st = (window as any).__game.getState();
    const m = (st.units[u]?.models ?? []).find((q: any) => q.alive !== false && q.position);
    if (!m?.position) return null;
    const svg = document.querySelector('#board-host svg') as SVGSVGElement;
    svg.scrollIntoView({ block: 'center' });
    const q = new DOMPoint(m.position.x, m.position.y).matrixTransform(svg.getScreenCTM()!);
    return { x: q.x, y: q.y };
  }, unitId);
  if (!p) return;
  if (await page.evaluate(() => 'ontouchstart' in window)) await page.touchscreen.tap(p.x, p.y);
  else await page.mouse.click(p.x, p.y);
}
/** A real click (a tap on touch devices) on a board point given in inches. */
async function tapAt(page: Page, xIn: number, yIn: number): Promise<void> {
  const p = await page.evaluate(([x, y]: [number, number]) => {
    const svg = document.querySelector('#board-host svg') as SVGSVGElement;
    svg.scrollIntoView({ block: 'center' });
    const q = new DOMPoint(x * 40, y * 40).matrixTransform(svg.getScreenCTM()!);
    return { x: q.x, y: q.y };
  }, [xIn, yIn]);
  say(`   tapAt ${xIn},${yIn} -> ${JSON.stringify(p)}`);
  if (await page.evaluate(() => 'ontouchstart' in window)) await page.touchscreen.tap(p.x, p.y);
  else await page.mouse.click(p.x, p.y);
}
const shot = (page: Page, name: string): Promise<unknown> => page.screenshot({ path: join(out, `${name}.png`) });

async function open(ctx: any, sc: string): Promise<Page> {
  const page = await ctx.newPage();
  page.on('pageerror', (e: unknown) => say(`pageerror: ${String(e)}`));
  page.on('console', (m: any) => { if (String(m.text()).startsWith('Z3')) say(`console: ${m.text()}`); });
  await page.goto(`${base}/?scenario=${sc}`);
  await page.waitForSelector('#app[data-ready="true"]', { timeout: 120000 });
  await page.waitForSelector('#game #board-host svg', { timeout: 60000 });
  if (await page.locator('#handoff button').count()) await page.click('#handoff button');
  await page.waitForTimeout(500);
  return page;
}

// ── the cases: steps of real clicks / taps, a screenshot after each, checks on the HUD / board / state ──
type Step =
  | { click: string; in?: 'prompt' | 'board' | 'page'; group?: string; label?: string } // a visible button with this text (in the prompt card whose legend has `group`)
  | { action: string; text?: string; label?: string } // a board action button (data-action-type), optionally by its text
  | { tap: string; label?: string } // a unit's model on the board
  | { at: [number, number]; label?: string } // a board point, in inches
  | { handoff: true; label?: string } // the hot-seat cover's "I'm Player N" button
  | { drag: string; dx: number; dy: number; all?: boolean; label?: string } // a unit's first model (every alive model with `all`), by inches
  | { dragTry: string; dx: number; dys: number[]; label?: string } // drags by each dy in turn until the room takes one (the board refuses an illegal drop)
  | { expect: string; what: string; label?: string } // a page-side predicate over (st, i): the room state, info()
  | { dump: string }
  | { diff: string }; // explore: print what changed in the room state since the last diff / entry
interface Case { id: string; sc: Sc; steps: Step[] }
const CASES: Case[] = [];
const kase = (id: string, sc: Omit<Sc, 'id'>, steps: Step[]): void => void CASES.push({ id, sc: scenario({ id, ...sc }), steps });

async function buttons(page: Page): Promise<string[]> {
  return page.evaluate(() => [...document.querySelectorAll('#board-host button[data-action-type]')].map((b) => `${b.getAttribute('data-action-type')}|${(b.textContent ?? '').trim().slice(0, 60)}`));
}
async function settle(page: Page): Promise<void> {
  await page.waitForTimeout(350);
  await page.evaluate(() => (window as any).__game?.waitForIdle?.()).catch(() => undefined);
}
async function runStep(page: Page, st: Step): Promise<void> {
  if ('click' in st) {
    const scope = st.in === 'board' ? '#board-host ' : st.in === 'prompt' || st.group ? '.uk-hud-prompt ' : '';
    const root = st.group ? page.locator(`${scope}fieldset.uk-opt-group`).filter({ has: page.locator('legend', { hasText: st.group }) }).locator('button:visible') : page.locator(`${scope}button:visible`);
    await root.filter({ hasText: st.click }).first().click();
  } else if ('action' in st) {
    const loc = page.locator(`#board-host button[data-action-type="${st.action}"]:visible`);
    await (st.text ? loc.filter({ hasText: st.text }) : loc).first().click();
  } else if ('tap' in st) await tapUnit(page, st.tap);
  else if ('at' in st) await tapAt(page, st.at[0], st.at[1]);
  else if ('handoff' in st) await page.locator('#handoff button').first().click();
  else if ('dragTry' in st) {
    for (const dy of st.dys) {
      const n0 = await page.evaluate(() => (window as any).__game.play.local.room.log.length);
      await dragUnit(page, st.dragTry, st.dx, dy);
      await settle(page);
      if ((await page.evaluate(() => (window as any).__game.play.local.room.log.length)) > n0) return void say(`     dragTry ${st.dragTry}: taken at dy ${dy}`);
      say(`     dragTry ${st.dragTry} dy ${dy}: refused (${await page.evaluate(() => String((window as any).__game.play.mounted?.ui?.error ?? '') + ' | ' + JSON.stringify((window as any).__game.play.mounted?.ui?.last?.verdict ?? null))})`);
    }
    throw new Error(`no drop of ${st.dragTry} taken (dy ${st.dys.join(', ')})`);
  } else if ('drag' in st) {
    const n = st.all ? await page.evaluate((u: string) => (window as any).__game.getState().units[u].models.filter((m: any) => m.alive !== false && m.position).length, st.drag) : 1;
    for (let k = 0; k < n; k++) await dragUnit(page, st.drag, st.dx, st.dy, k);
  }
}
/** Press on the unit's first model and drag it by (dx, dy) inches (mouse; a touch drag on phones). */
async function dragUnit(page: Page, unitId: string, dx: number, dy: number, k = 0): Promise<void> {
  const p = await page.evaluate(([u, ddx, ddy, kk]: [string, number, number, number]) => {
    const st = (window as any).__game.getState();
    const m = (st.units[u]?.models ?? []).filter((q: any) => q.alive !== false && q.position)[kk];
    const svg = document.querySelector('#board-host svg') as SVGSVGElement;
    const ctm = svg.getScreenCTM()!;
    const a = new DOMPoint(m.position.x, m.position.y).matrixTransform(ctm);
    const b = new DOMPoint(m.position.x + ddx * 40, m.position.y + ddy * 40).matrixTransform(ctm);
    return { ax: a.x, ay: a.y, bx: b.x, by: b.y };
  }, [unitId, dx, dy, k]);
  await page.mouse.move(p.ax, p.ay);
  await page.mouse.down();
  for (let k = 1; k <= 8; k++) await page.mouse.move(p.ax + ((p.bx - p.ax) * k) / 8, p.ay + ((p.by - p.ay) * k) / 8);
  await page.mouse.up();
}

/** Changed leaf paths between two state dumps (explore aid; history / logs skipped). */
function diffState(a: any, b: any, path = '', out: string[] = []): string[] {
  if (/^(history|phase_log|meta\.(game_log|state_hash|epoch)|_)/.test(path) || out.length > 60) return out;
  if (a && b && typeof a === 'object' && typeof b === 'object' && !Array.isArray(a) === !Array.isArray(b)) {
    for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) diffState(a[k], b[k], path ? `${path}.${k}` : k, out);
  } else if (JSON.stringify(a) !== JSON.stringify(b)) out.push(`${path}: ${JSON.stringify(a)?.slice(0, 80)} -> ${JSON.stringify(b)?.slice(0, 80)}`);
  return out;
}
const table: Array<{ dev: string; kase: string; step: string; ok: boolean; shot: string }> = [];
async function runCase(ctx: any, dev: string, c: Case): Promise<void> {
  const page = await open(ctx, c.sc.id);
  let n = 0;
  const snap = async (label: string, ok: boolean): Promise<void> => {
    const name = `${dev}-${c.id}-${String(n++).padStart(2, '0')}-${label.replace(/[^\w]+/g, '_').slice(0, 40)}`;
    await shot(page, name);
    table.push({ dev, kase: c.id, step: label, ok, shot: `${name}.png` });
  };
  await snap('entry', true);
  let prev: Dict = await page.evaluate(() => JSON.parse(JSON.stringify((window as any).__game.play.local.room.state)));
  for (const st of c.steps) {
    if ('diff' in st) {
      const now = await page.evaluate(() => JSON.parse(JSON.stringify((window as any).__game.play.local.room.state)));
      say(`  [${dev} ${c.id}] diff ${st.diff}: ${JSON.stringify(diffState(prev, now)).slice(0, 2500)}`);
      prev = now;
      continue;
    }
    if ('dump' in st) {
      say(`  [${dev} ${c.id}] ${st.dump}: ${JSON.stringify(await info(page))}`);
      say(`     buttons: ${JSON.stringify(await buttons(page))}`);
      continue;
    }
    const label = st.label ?? ('expect' in st ? st.what : JSON.stringify(st).slice(1, 50));
    if ('expect' in st) {
      const i = await info(page);
      const ok = await page.evaluate(([src, ii]: [string, Dict]) => {
        try {
          return !!new Function('st', 'i', `return (${src});`)((window as any).__game.play.local.room.state, ii);
        } catch {
          return false;
        }
      }, [st.expect, i]);
      check(ok, `[${dev}] ${c.id}: ${st.what}${!ok && st.what.startsWith('GAP') ? ' — GAP FIXED? play this step for real now' : ''}`);
      if (!ok) say(`     info: ${JSON.stringify(i)}`);
      table.push({ dev, kase: c.id, step: `✓ ${st.what}`, ok, shot: '' });
      continue;
    }
    try {
      await runStep(page, st);
      await settle(page);
      await snap(label, true);
    } catch (e) {
      check(false, `[${dev}] ${c.id}: step ${label}: ${String(e).split('\n')[0]}`);
      say(`     info: ${JSON.stringify(await info(page))}`);
      say(`     buttons: ${JSON.stringify(await buttons(page))}`);
      await snap(`FAILED ${label}`, false);
      break;
    }
  }
  const errs = await page.evaluate(() => (window as any).__game?.errors?.() ?? []).catch(() => []);
  check(errs.length === 0, `[${dev}] ${c.id}: no app errors${errs.length ? ` (${JSON.stringify(errs).slice(0, 300)})` : ''}`);
  await page.close();
}

// ════ COMMAND ════
// ork11e_ab_command (P1 Orks, R2 Command): WAAAGH!, then the battle-shock step's datasheet abilities.
const WAAAGH: Step[] = [
  { expect: "i.prompt && i.prompt.dialog === 'OrkWaaaghBox'", what: 'WAAAGH! offered (OrkWaaaghBox)' },
  { click: 'CALL DA WAAAGH!', in: 'prompt', label: 'call WAAAGH' },
  { expect: "i.log.some((l) => l.endsWith('CALL_WAAAGH'))", what: 'CALL_WAAAGH applied' },
];
const BSS: Step[] = [
  { expect: "i.prompt && i.prompt.dialog === 'BattleShockSequenceDialog'", what: 'battle-shock tests listed' },
  { click: 'Battle-shock test for Gretchin', in: 'prompt', label: 'test Gretchin' },
  { expect: "i.window && i.window.id === 'battle_shock_step_start' && i.prompt.dialog === 'StratagemDialog'", what: 'battle_shock_step_start window prompt' },
];
const WOUNDS = (u: string): string => `st.units.${u}.models.reduce((t, m) => t + (m.alive === false ? 0 : Number(m.current_wounds)), 0)`;
const offered = (sid: string): string => `!!i.window && i.window.offers.includes('${sid}')`;
kase('ork_command_abilities', { fixture: 'ork11e_ab_command', martial_katah: true, rng_seed: 4242 }, [
  ...WAAAGH,
  { expect: "st.faction_ability_manager.waaagh_active['1'] === true && st.units.U_BOYZ_C.flags.effect_invuln === 5", what: 'WAAAGH! effect: Orks riled up (5+ invuln flag)' },
  ...BSS,
  { expect: offered('ork11e_ab_crude_surgery') + ' && ' + offered('ork11e_ab_fix_dat_armour_up') + ' && ' + offered('ork11e_ab_push_dat_bit_back_in') + ' && ' + offered('ork11e_ab_full_throttle'), what: 'Crude Surgery, Fix Dat Armour Up, Push Dat Bit Back In, Full Throttle offered' },
  { expect: `${WOUNDS('U_BOYZ_C')} === 10`, what: 'Boyz C at 10 wounds' },
  { click: 'Heal 3 wounds', in: 'prompt', label: 'Crude Surgery: heal 3' },
  { expect: `${WOUNDS('U_BOYZ_C')} === 12 && st.units.U_PAINBOY_A.flags.ork11e_ab_uses.crude_surgery`, what: 'Crude Surgery: Boyz C healed (2 models back)' },
  { expect: 'st.units.U_BIG_MEK_IN_MEGA_ARMOUR_A.models[0].current_wounds === 2', what: 'Big Mek at 2 wounds' },
  { click: 'Big Mek in Mega Armour', in: 'prompt', label: 'Fix Dat Armour Up' },
  { expect: 'st.units.U_BIG_MEK_IN_MEGA_ARMOUR_A.models[0].current_wounds === 5', what: 'Fix Dat Armour Up: Big Mek healed 3 (2 -> 5)' },
  { click: 'Painboss → Beast Snagga Boyz', in: 'prompt', label: 'Push Dat Bit Back In' },
  { expect: 'st.units.U_BEAST_SNAGGA_BOYZ_B.models[9].alive === true && !!st.units.U_PAINBOSS_A.flags.ork11e_ab_uses.push_dat_bit_back_in', what: 'Push Dat Bit Back In: a Beast Snagga Boy returned' },
  { click: 'Shokk Attack Engine', in: 'prompt', label: 'Full Throttle: Shokk Attack Engine' },
  { expect: "st.units.U_WAZDAKKA_GUTSMEK_A.flags.ork11e_ab_engine.engine === 'shokk' && " + offered('ork11e_ab_shokk_attack_engine'), what: 'Full Throttle: Wazdakka has the Shokk Attack Engine (now offered)' },
  { click: 'Wazdakka Gutsmek', in: 'prompt', label: 'Shokk Attack Engine' },
  { expect: 'st.units.U_WAZDAKKA_GUTSMEK_A.status === 7 && st.units.U_WAZDAKKA_GUTSMEK_A.models[0].position === null', what: 'Shokk Attack Engine: Wazdakka placed in strategic reserves (off the board)' },
  { expect: "i.prompt.dialog === 'CommandRerollDialog' && /Gretchin \\(rolled 2 vs Ld 8\\)/.test(i.prompt.text)", what: 'Gretchin failed the test (2 vs Ld 8): Command Re-roll offered' },
  { click: 'Decline re-roll for Gretchin', in: 'prompt' },
  { expect: "i.window.id === 'unit_battle_shocked' && " + offered('ork11e_ab_thatll_learn_ya') + ' && ' + offered('faction_ork_war_horde_breakin_heads'), what: "unit_battle_shocked: That'll Learn Ya + BREAKIN' HEADS offered" },
  { click: 'Gretchin Beta', group: "That'll Learn Ya", label: "That'll Learn Ya" },
  { expect: 'st.units.U_GRETCHIN_A.flags.battle_shocked === false && st.units.U_GRETCHIN_A.models[3].alive === false && !!st.units.U_RUNTHERD_A.flags.ork11e_ab_uses.thatll_learn_ya', what: "That'll Learn Ya: Gretchin no longer battle-shocked, one Gretchin slain" },
  { expect: "!i.window && i.prompt.dialog === 'BattleShockSequenceDialog' && !/Gretchin/.test(i.prompt.text)", what: 'back to the battle-shock list (Big Mek left)' },
]);
kase('ork_breakin_heads', { fixture: 'ork11e_ab_command', martial_katah: true, rng_seed: 4242 }, [
  { click: 'CALL DA WAAAGH!', in: 'prompt', label: 'call WAAAGH' }, ...BSS, { click: 'No stratagem', in: 'prompt', label: 'decline the abilities' },
  { click: 'Decline re-roll for Gretchin', in: 'prompt' },
  { expect: "i.window.id === 'unit_battle_shocked' && " + offered('faction_ork_war_horde_breakin_heads'), what: "BREAKIN' HEADS offered for the battle-shocked Gretchin" },
  { click: 'Gretchin Beta', group: "BREAKIN' HEADS", label: "BREAKIN' HEADS" },
  { expect: 'i.cp[0] === 6 && st.units.U_GRETCHIN_A.flags.battle_shocked === false && st.units.U_GRETCHIN_A.flags.ork11e_breakin_heads.casualties === 2', what: "BREAKIN' HEADS: 1 CP spent, Gretchin not battle-shocked, D3 (2) slain" },
  { expect: "/P1 · 0 VP · 6 CP|6 CP/.test(document.body.innerText)", what: 'HUD shows 6 CP' },
]);
kase('ork_mob_mentality', { fixture: 'ork11e_z3_mob_mentality', martial_katah: true, rng_seed: 4242 }, [
  { click: 'CALL DA WAAAGH!', in: 'prompt', label: 'call WAAAGH' },
  { click: 'Battle-shock test for Boyz', in: 'prompt', label: 'test Boyz Beta' },
  { expect: "i.window.id === 'battle_shock_step_start' && " + offered('faction_ork_green_tide_mob_mentality'), what: 'MOB MENTALITY offered (Boyz Alpha, 20 models -> Boyz Beta)' },
  { click: 'Boyz Alpha (20 models)', group: 'MOB MENTALITY', label: 'MOB MENTALITY' },
  { expect: "i.cp[0] === 6 && st.units.U_BOYZ_D.flags.ork11e_mob_mentality === true && st.units.U_BOYZ_C.flags.ork11e_mob_mentality_selected === 'U_BOYZ_D'", what: 'MOB MENTALITY: 1 CP, Boyz Beta auto-pass (flag set)' },
  { expect: "st.units.U_BOYZ_D.flags.battle_shocked !== true", what: 'Boyz Beta not battle-shocked' },
]);
kase('ork_da_boss', { fixture: 'cus11e_c5_reactive', prep: { players: { '1': { ork11e_da_boss_round: 1, cp: 7 } } }, transition_to_phase: PH.COMMAND, martial_katah: true, rng_seed: 4242 }, [
  { expect: "i.cp[0] === 9 && st.players['1'].ork11e_da_boss_round === 2", what: 'Da Boss: +1 CP at the battle round start (7 -> 8 Command, -> 9 Da Boss)' },
  { expect: '/P1\\W*you\\s*0 VP\\s*9 CP/.test(document.body.innerText)', what: 'HUD shows P1 9 CP' },
]);
kase('cus_sword_of_the_throne', { fixture: 'cus11e_c7_round1', custodes_abilities: true, martial_katah: true, rng_seed: 4242 }, [
  { expect: "i.window.id === 'phase_start' && " + offered('cus11e_ab_sword_of_the_throne'), what: 'Sword of the Throne offered (round 1 Command start)' },
  { click: 'Blade Champion → Boyz', group: 'Sword of the Throne', label: 'Sword of the Throne' },
  { expect: "st.units.U_BLADE_CHAMPION_A.flags.cus11e_ab_mark === 'U_BOYZ_B' && !i.window", what: 'Sword of the Throne: Blade Champion marks the Boyz' },
]);
kase('cus_neutronium_cascade_mine', { fixture: 'cus11e_c7_fight', custodes_abilities: true, martial_katah: true, rng_seed: 4242 }, [
  { expect: "i.window.id === 'phase_start' && " + offered('cus11e_ab_neutronium_cascade_mine'), what: 'Neutronium Cascade Mine offered (Venatari within 3\" of Gretchin)' },
  { click: 'Venatari with Kinetic Destroyers', group: 'Neutronium Cascade Mine', label: 'Neutronium Cascade Mine' },
  { expect: "st.units.U_GRETCHIN_C.models[0].alive === false && st.unit_ability_manager.once_per_battle_used['U_VENATARI_KD_A:Neutronium Cascade Mine'] === true", what: 'Neutronium: a Gretchin slain, once per battle spent' },
]);
kase('ork_war_cry_reactive', { fixture: 'cus11e_c5_active', prep: { detachments: { '1': 'Shield Host' }, kill: { U_CUSTODIAN_GUARD_A: 2, U_PROSECUTORS_A: 3, U_WITCHSEEKERS_A: 3 } }, martial_katah: true, rng_seed: 4242 }, [
  { click: 'Battle-shock test for Custodian Guard', in: 'prompt', label: 'P1 tests Custodian Guard' },
  { expect: "i.window.id === 'command_phase_main' && i.window.player === 1", what: "P1's Command-phase ka'tah window first" },
  { click: 'No stratagem', in: 'prompt', label: 'P1 declines' },
  { expect: "i.handoff && i.window.id === 'ork11e_war_cry' && i.window.player === 2 && i.prompt.theirs", what: 'hot-seat cover: War Cry waits for Player 2' },
  { handoff: true, label: 'hand off to P2' },
  { expect: "!i.prompt.theirs && i.prompt.buttons.includes('Use War Cry')", what: 'P2 sees WAR CRY (Waaagh!)' },
  { click: 'Use War Cry', in: 'prompt', label: 'P2: War Cry' },
  { expect: "st.faction_ability_manager.waaagh_active['2'] === true && st.units.U_BOYZ_B.flags.effect_invuln === 5", what: "War Cry: P2's Orks riled up in P1's turn" },
  { expect: "i.handoff && i.decisions.includes('command_reroll:P1')", what: 'cover hands back to P1' },
]);

// ════ MOVEMENT ════
// A known UI gap is pinned by its broken behaviour (a `gap` expect): it passes while the gap is there and fails
// as "GAP FIXED" once it is gone, so the step can then be played for real (routed: the owner in the label).
kase('cus_unstoppable_momentum', { fixture: 'cus11e_c5_active', prep: { detachments: { '1': 'Might of the Moritoi' } }, transition_to_phase: PH.MOVEMENT, martial_katah: true, rng_seed: 4242 }, [
  { tap: 'U_TELEMON_A', label: 'select the Telemon' },
  { action: 'BEGIN_NORMAL_MOVE', label: 'Move (normal)' },
  { expect: "i.window.id === 'unit_selected_to_move' && " + offered('faction_ac_might_of_the_moritoi_unstoppable_momentum'), what: 'UNSTOPPABLE MOMENTUM offered (Telemon selected to move)' },
  { click: 'Telemon Heavy Dreadnought', group: 'UNSTOPPABLE MOMENTUM', label: 'UNSTOPPABLE MOMENTUM' },
  { expect: 'i.cp[0] === 7 && st.units.U_TELEMON_A.flags.cus11e_unstoppable_momentum === true && st.units.U_TELEMON_A.flags.ork11e_mobile === true', what: 'UNSTOPPABLE MOMENTUM: 1 CP, the Telemon has MOBILE' },
  { click: 'No stratagem', in: 'prompt', label: "decline the ka'tah" },
  { drag: 'U_TELEMON_A', dx: 0, dy: -2, label: 'drag the Telemon 2" (the move)' },
  { expect: "i.log.some((l) => l.endsWith('CONFIRM_UNIT_MOVE')) && Math.abs(st.units.U_TELEMON_A.models[0].position.y - 1758.74) < 1", what: 'the Telemon moved 2" on the board' },
]);
kase('cus_swift_as_the_eagle_reactive', { fixture: 'cus11e_c5_reactive', prep: { detachments: { '2': 'Guardians of the Throne' }, move_to: { U_NOBZ_A: [23.0, 35.0] } }, transition_to_phase: PH.MOVEMENT, martial_katah: true, rng_seed: 4242 }, [
  { tap: 'U_NOBZ_A', label: 'P1 selects the Nobz' },
  { action: 'BEGIN_NORMAL_MOVE', label: 'Move (normal)' },
  { drag: 'U_NOBZ_A', dx: 0, dy: 0.5, label: 'drag the Nobz 0.5"' },
  { expect: "i.handoff && i.window.id === 'enemy_ended_move' && i.window.player === 2 && i.prompt.theirs", what: 'enemy_ended_move: hot-seat cover, waiting for Player 2' },
  { handoff: true, label: 'hand off to P2' },
  { expect: offered('faction_ac_guardians_of_the_throne_swift_as_the_eagle') + " && i.prompt.buttons.includes('Custodian Guard Sodality Beta')", what: 'P2 sees SWIFT AS THE EAGLE' },
  { click: 'Custodian Guard Sodality Beta', group: 'SWIFT AS THE EAGLE', label: 'P2: SWIFT AS THE EAGLE' },
  { expect: "i.cp[1] === 7 && !!document.getElementById('reactive-move')", what: 'SWIFT AS THE EAGLE: 1 CP, a 5" reactive move for Custodian Guard B' },
  { expect: "/Player 1/.test(document.querySelector('#handoff')?.textContent ?? '') && st.phase_state.movement._reactive_move_owner === 2", what: 'GAP (Y1, room.waitingOn): the hot-seat cover passes to P1 while P2 owes the Swift move' },
  { handoff: true, label: 'P1 takes the device (the cover offers no other seat)' },
  { expect: "document.getElementById('reactive-move')?.getAttribute('data-mine') === 'false' && /Waiting for Player 2/.test(document.getElementById('reactive-move').textContent)", what: 'GAP (Y1): P1 sees "Waiting for Player 2 to finish the move" — the hot-seat game cannot go on' },
]);
kase('cus_golden_light', { fixture: 'cus11e_c5_active', prep: { detachments: { '1': 'Dread Host' }, status: { U_CUSTODIAN_WARDENS_A: 7 }, model_fields: { U_CUSTODIAN_WARDENS_A: { position: null } } }, transition_to_phase: PH.MOVEMENT, martial_katah: true, rng_seed: 4242 }, [
  { click: '(reserves)', label: 'reserves tray: Custodian Wardens' },
  { click: 'Arrive from reserves', label: 'Arrive from reserves' },
  { at: [41, 38], label: 'click the arrival spot (right edge)' },
  { expect: "i.window.id === 'unit_selected_to_ingress' && " + offered('faction_ac_dread_host_golden_light_of_the_moiraides') + ' && st.units.U_CUSTODIAN_WARDENS_A.status === 7', what: 'GOLDEN LIGHT offered before the Wardens are set up' },
  { click: 'Custodian Wardens', group: 'GOLDEN LIGHT', label: 'GOLDEN LIGHT OF THE MOIRAIDES' },
  { expect: 'i.cp[0] === 6 && st.units.U_CUSTODIAN_WARDENS_A.flags.cus11e_golden_light === true && st.units.U_CUSTODIAN_WARDENS_A.status === 2 && st.units.U_CUSTODIAN_WARDENS_A.models.every((m) => m.position && m.position.y === 1520)', what: 'GOLDEN LIGHT: 2 CP, the Wardens set up on the board' },
]);
kase('core_rapid_ingress_reactive', { fixture: 'cus11e_c5_reactive', prep: { status: { U_CUSTODIAN_WARDENS_A: 7 }, model_fields: { U_CUSTODIAN_WARDENS_A: { position: null } } }, transition_to_phase: PH.MOVEMENT, martial_katah: true, rng_seed: 4242 }, [
  { action: 'END_MOVEMENT', label: 'P1 ends the Movement phase' },
  { expect: "i.handoff && i.decisions.includes('rapid_ingress:P2')", what: 'Rapid Ingress decision for P2: hot-seat cover' },
  { handoff: true, label: 'hand off to P2' },
  { expect: "i.decisions.includes('rapid_ingress:P2') && i.prompt === null && document.querySelectorAll('[data-ui=room-decide]').length === 0 && i.phase === 7", what: 'GAP (Y5, ui-kit): no RapidIngressDialog prompt for the open rapid_ingress decision — P2 cannot answer, the game waits' },
]);

// ════ CHARGE ════
kase('ork_impending_krunch', { fixture: 'ork11e_orks_active', prep: { detachments: { '1': 'Blitz Brigade' }, unready: true, move_to: { U_BATTLEWAGON_A: [8.0, 48.0], U_CUSTODIAN_GUARD_F: [8.0, 57.0] } }, transition_to_phase: PH.CHARGE, martial_katah: true, rng_seed: 11 }, [
  { tap: 'U_BATTLEWAGON_A', label: 'select the Battlewagon' },
  { click: 'Custodian Guard Zeta', label: 'charge target: Custodian Guard F' },
  { click: 'Declare charge (1)', label: 'Declare charge' },
  { action: 'CHARGE_ROLL', label: 'roll 2D6' },
  { expect: "i.prompt.dialog === 'CommandRerollDialog' && st.phase_state.charge.pending_charges.U_BATTLEWAGON_A.distance === 8", what: 'charge roll 8 (2+6)' },
  { click: 'Keep original charge roll', in: 'prompt', label: 'keep the roll' },
  { click: 'Decline Command Re-roll', in: 'prompt', label: 'no Command Re-roll' },
  { drag: 'U_BATTLEWAGON_A', dx: 0, dy: 3, label: 'drag the Battlewagon 3" (a legal charge move)' },
  { expect: "!i.log.some((l) => l.endsWith('APPLY_CHARGE_MOVE')) && window.__game.play.mounted.ui.last?.verdict?.failedAt === 1 && /decide on a stratagem/.test(window.__game.play.mounted.ui.last.verdict.reason)", what: 'GAP (Z2, board): the drop sends APPLY_CHARGE_MOVE + COMPLETE_UNIT_CHARGE as one batch; APPLY opens IMPENDING KRUNCH (unit_ended_charge_move) and COMPLETE is refused, so the whole move is refused' },
  { click: 'Snap to Contact', label: 'Snap to Contact' },
  { expect: "!i.log.some((l) => l.endsWith('APPLY_CHARGE_MOVE')) && /decide on a stratagem/.test(window.__game.play.mounted.ui.error)", what: 'GAP (Z2): Snap to Contact refused the same way' },
]);

const only = arg('only', '');
async function runAll(dev: string, ctxOpts: Dict): Promise<void> {
  const ctx = await browser.newContext(ctxOpts);
  for (const c of CASES) if (!only || only.split(',').some((o) => c.id.startsWith(o))) await runCase(ctx, dev, c);
  await ctx.close();
}

try {
  const dev = arg('device', 'both');
  if (dev === 'desktop' || dev === 'both') await runAll('desktop', { viewport: { width: 1280, height: 800 } });
  if (dev === 'phone' || dev === 'both') await runAll('phone', { ...devices['iPhone 13'] });
} catch (e) {
  check(false, `e2e threw: ${e instanceof Error ? (e.stack ?? e.message) : String(e)}`);
} finally {
  await browser.close();
  await srv.close();
}
writeFileSync(join(out, 'steps.md'), ['| device | case | step | ok | screenshot |', '|---|---|---|---|---|', ...table.map((r) => `| ${r.dev} | ${r.kase} | ${r.step} | ${r.ok ? 'PASS' : 'FAIL'} | ${r.shot} |`)].join('\n') + '\n');
const failed = results.filter((r) => !r.ok);
say(`${results.length - failed.length}/${results.length} passed; screenshots + steps.md in ${out}`);
process.exit(failed.length ? 1 : 0);
