// Shared by the Orks vs Custodes game-app e2es (session Z3): z3-cmc.ts (hot seat) and z3-cmc-online.ts (two
// devices over the relay). The COMMAND, MOVEMENT and CHARGE cases (fixture save + the oracle case's data prep +
// steps of real clicks / taps / drags with checks), the preview server that serves the prepped saves, the step
// driver and the page readers. A step's `mode` keeps it to one runner; an expect's `online` replaces its
// predicate in the online runner (null: hot seat only).
// Pins: an expect labelled "GAP (<owner> …" asserts a known UI gap's broken behaviour (fails as "GAP FIXED?" once
// fixed); a fixed gap's steps are played for real, with a "was GAP" comment.
/* eslint-disable @typescript-eslint/no-explicit-any -- Playwright page callbacks and in-page state are untyped JSON */
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';

export type Page = any;
export type Dict = { [k: string]: any };
const here = fileURLToPath(new URL('.', import.meta.url));
const app = resolve(here, '..');
export const web = resolve(app, '../..');
const repo = resolve(web, '..');
export const arg = (name: string, def: string): string => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && i + 1 < process.argv.length ? process.argv[i + 1] : def;
};
const t0 = Date.now();
export const say = (s: string): void => void process.stdout.write(`[${((Date.now() - t0) / 1000).toFixed(1)}s] ${s}\n`);
export const results: Array<{ ok: boolean; what: string }> = [];
export const check = (ok: boolean, what: string): void => {
  results.push({ ok, what });
  say(`${ok ? 'PASS' : 'FAIL'} ${what}`);
};

// ── the scenarios: a fixture save (40k/tests/saves), the oracle case's data prep applied to the save (the
// same writes as export_{command,movement,charge}_effects_goldens.gd's _apply_prep), entered at its saved
// phase (START_GAME), then transition_to_phase; hot seat ──
export interface Prep {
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
export interface Sc { id: string; fixture: string; prep?: Prep; turn_timer_s?: number; transition_to_phase?: number; custodes_abilities?: boolean; martial_katah?: boolean; rng_seed?: number; /** the game's rules profile (meta.rules_profile: the Godot defects it plays fixed) */ rules_profile?: { fixed: string[] } }
export const SCENARIOS: { [id: string]: Sc } = {};
const scenario = (sc: Sc): Sc => (SCENARIOS[sc.id] = sc);
const PX = 40.0;
export const PH = { COMMAND: 6, MOVEMENT: 7, SHOOTING: 8, CHARGE: 9, FIGHT: 10 } as const;

const GENERATED = resolve(web, 'packages/engine/src/data/generated');
const FIXTURE_DIRS = [resolve(repo, '40k/tests/saves'), resolve(repo, '40k/saves')];
const { ENGINE_DATA_FILES, engineDataFromJson, createEngineContext } = await import('@w40k/engine/engine-context');
const { loadAllFactionStratagemsDiffs } = await import('@w40k/engine/stratagems');
export const engineData: unknown = engineDataFromJson(Object.fromEntries(ENGINE_DATA_FILES.map((f: string) => [f, JSON.parse(readFileSync(join(GENERATED, f), 'utf8'))])) as never);
/** The fixture save with the scenario's prep written into its JSON, gzip + base64 again (the .w40ksave codec). */
export function preparedSave(sc: Sc): Uint8Array | null {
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
export function mount(req: { url?: string }, res: { setHeader(k: string, v: string): void; end(b: string | Uint8Array): void; statusCode: number }, next: () => void): void {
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

/** The game app's production build (web/.build/game-e2e-z3-cmc), previewed with the /engine-data, /fixtures and /scenarios mounts. */
export async function startApp(): Promise<{ base: string; close(): Promise<void> }> {
  const { build, preview } = (await import('vite')) as unknown as { build(c: unknown): Promise<unknown>; preview(c: unknown): Promise<{ resolvedUrls: { local: string[] }; close(): Promise<void> }> };
  const outDir = join(web, '.build', 'game-e2e-z3-cmc');
  const configFile = join(app, 'vite.config.mjs');
  process.env.VITE_W40K_TEST_HOOK = '1'; // window.__game is installed only in dev or with this flag (AI4 be38c4e7b)
  if (process.env.SKIP_BUILD !== '1' || !existsSync(outDir)) await build({ configFile, logLevel: 'warn', build: { outDir, emptyOutDir: true } });
  const srv = await preview({ configFile, logLevel: 'warn', plugins: [{ name: 'z3-cmc-mounts', configurePreviewServer(s: any) { s.middlewares.use(mount); } }], build: { outDir }, preview: { port: 0, host: '127.0.0.1', strictPort: false } });
  const base = srv.resolvedUrls.local[0].replace(/\/$/, '') + (srv.resolvedUrls.local[0].endsWith('/game/') ? '' : '/game');
  say(`app ${base}/`);
  return { base, close: () => srv.close() };
}

export async function launchBrowser(): Promise<{ browser: any; devices: { [k: string]: any } }> {
  const { chromium, devices } = (await import('playwright')) as unknown as { chromium: { launch(o?: unknown): Promise<any> }; devices: { [k: string]: any } };
  const exe = process.env.PW_CHROMIUM ?? (existsSync('/opt/pw-browsers/chromium') ? '/opt/pw-browsers/chromium' : undefined);
  return { browser: await chromium.launch(exe ? { executablePath: exe } : {}), devices };
}

/** The test-results folder of a runner (created). */
export function outDirFor(name: string): string {
  const out = join(web, 'test-results', name);
  mkdirSync(out, { recursive: true });
  return out;
}

/** What the human seats see and the room holds. */
export async function info(page: Page): Promise<Dict> {
  return page.evaluate(() => {
    const g = (window as any).__game;
    const room = g?.play?.local?.room ?? g?.play?.hosted?.room;
    const st = room?.state ?? g?.play?.client?.()?.state;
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
export async function tapUnit(page: Page, unitId: string): Promise<void> {
  const p = await page.evaluate((u: string) => {
    const g = (window as any).__game;
    const st = g.play?.local?.room?.state ?? g.play?.hosted?.room?.state ?? g.play?.client?.()?.state;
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
export async function tapAt(page: Page, xIn: number, yIn: number): Promise<void> {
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
// ── the cases: steps of real clicks / taps, a screenshot after each, checks on the HUD / board / state ──
type StepBody =
  | { click: string; in?: 'prompt' | 'board' | 'page'; group?: string; optional?: boolean; label?: string } // a visible button with this text (in the prompt card whose legend has `group`)
  | { action: string; text?: string; optional?: boolean; label?: string } // a board action button (data-action-type), optionally by its text
  | { tap: string; label?: string } // a unit's model on the board
  | { at: [number, number]; label?: string } // a board point, in inches
  | { placeAt: [number, number]; label?: string } // the unit being placed set up whole there (BoardUI.placeAt; the board places model by model), in inches
  | { atAny: Array<[number, number]>; label?: string } // the first of these board points not covered (e.g. by the prompt sheet)
  | { placeEach: Array<[number, number]>; label?: string } // per-model set-up: tap these points in turn (skipping covered ones) until every model of the draft is down (#deploy-models data-placed = data-total)
  | { handoff: true; label?: string } // the hot-seat cover's "I'm Player N" button
  | { drag: string; dx: number; dy: number; all?: boolean; shift?: boolean; label?: string } // a unit's first model (every alive model with `all`; the whole unit in one Shift-drag with `shift`), by inches
  | { dragTry: string; dx: number; dys: number[]; label?: string } // drags by each dy in turn until the room takes one (the board refuses an illegal drop)
  | { expect: string; what: string; online?: string | null; label?: string } // a page-side predicate over (st, i): the state, info()
  | { dump: string }
  | { diff: string } // explore: print what changed in the room state since the last diff / entry
  | { rejoin: true; label?: string } // online: P2's browser is closed, then reopens the invite (resumes its seat)
  | { restartHost: true; emptyStorage?: boolean; label?: string } // online: P1's browser closes (its storage kept, or lost with emptyStorage), reopens, resumes the room from the menu; P2 opens the new invite
  | { wait: number; label?: string }; // seconds of nobody acting (the turn timer)
/** `mode`: the runner the step belongs to (both when absent). In the online runner a `handoff` switches the acting device. */
/** `desyncGap` (online): the step is known to give the joiner a result-order gap (it resyncs); the label names the gap. */
export type Step = StepBody & { mode?: 'hotseat' | 'online'; desyncGap?: string };
export interface Case { id: string; sc: Sc; steps: Step[]; onlineOnly?: boolean }
export const CASES: Case[] = [];
const kase = (id: string, sc: Omit<Sc, 'id'>, steps: Step[], o: { onlineOnly?: boolean } = {}): void => void CASES.push({ id, sc: scenario({ id, ...sc }), steps, ...o });

export async function buttons(page: Page): Promise<string[]> {
  return page.evaluate(() => [...document.querySelectorAll('#board-host button[data-action-type]')].map((b) => `${b.getAttribute('data-action-type')}|${(b.textContent ?? '').trim().slice(0, 60)}`));
}
export async function settle(page: Page): Promise<void> {
  await page.waitForTimeout(350);
  await page.evaluate(() => (window as any).__game?.waitForIdle?.()).catch(() => undefined);
}
export async function runStep(page: Page, st: Step): Promise<void> {
  if ('click' in st) {
    const scope = st.in === 'board' ? '#board-host ' : st.in === 'prompt' || st.group ? '.uk-hud-prompt ' : '';
    const root = st.group ? page.locator(`${scope}fieldset.uk-opt-group`).filter({ has: page.locator('legend', { hasText: st.group }) }).locator('button:visible') : page.locator(`${scope}button:visible`);
    const loc = root.filter({ hasText: st.click }).first();
    if (st.optional && !(await loc.waitFor({ state: 'visible', timeout: 2000 }).then(() => true, () => false))) return void say(`     (optional "${st.click}" not shown: skipped)`);
    await loc.click();
  } else if ('action' in st) {
    const loc = page.locator(`#board-host button[data-action-type="${st.action}"]:visible`);
    const btn = (st.text ? loc.filter({ hasText: st.text }) : loc).first();
    if (st.optional && !(await btn.waitFor({ state: 'visible', timeout: 2000 }).then(() => true, () => false))) return void say(`     (optional ${st.action} not shown: skipped)`);
    await btn.click();
  } else if ('tap' in st) await tapUnit(page, st.tap);
  else if ('at' in st) await tapAt(page, st.at[0], st.at[1]);
  else if ('placeAt' in st) {
    const ok = await page.evaluate(([x, y]: [number, number]) => (window as any).__game.play.mounted.ui.placeAt(x * 40, y * 40), st.placeAt as [number, number]);
    if (!ok?.valid) throw new Error(`placeAt ${JSON.stringify(st.placeAt)} refused: ${ok?.reason}`);
  }
  else if ('atAny' in st) {
    const pick = await page.evaluate((pts: Array<[number, number]>) => {
      const svg = document.querySelector('#board-host svg') as SVGSVGElement;
      for (const [x, y] of pts) {
        const q = new DOMPoint(x * 40, y * 40).matrixTransform(svg.getScreenCTM()!);
        const el = document.elementFromPoint(q.x, q.y);
        if (el && svg.contains(el)) return [x, y];
      }
      return null;
    }, st.atAny);
    if (!pick) throw new Error(`every candidate point is covered: ${JSON.stringify(st.atAny)}`);
    say(`     atAny -> ${JSON.stringify(pick)}`);
    await tapAt(page, pick[0], pick[1]);
  }
  else if ('placeEach' in st) {
    // the board places an arrival model by model (Godot DeploymentController, single mode): one tap per model; a tap
    // that does not raise data-placed was refused (overlap, too close to an enemy ...) and the next point is tried
    const count = (): Promise<[number, number]> => page.evaluate(() => { const e = document.querySelector('#deploy-models'); return e ? [Number(e.getAttribute('data-placed')), Number(e.getAttribute('data-total'))] : [0, 0]; });
    let [n, total] = await count();
    for (const [x, y] of st.placeEach) {
      if (total > 0 && n >= total) break;
      const free = await page.evaluate(([px, py]: [number, number]) => {
        const svg = document.querySelector('#board-host svg') as SVGSVGElement;
        const q = new DOMPoint(px * 40, py * 40).matrixTransform(svg.getScreenCTM()!);
        const el = document.elementFromPoint(q.x, q.y);
        return !!el && svg.contains(el);
      }, [x, y] as [number, number]);
      if (!free) continue;
      await tapAt(page, x, y);
      await settle(page);
      const [n2, t2] = await count();
      if (n2 <= n) say(`     placeEach ${x},${y}: refused`);
      [n, total] = [n2, t2];
    }
    if (total === 0 || n < total) throw new Error(`placeEach: ${n}/${total} models placed (${String(await page.locator('#deploy-models').textContent().catch(() => '?')).slice(0, 160)})`);
    say(`     placeEach: ${n}/${total} models placed`);
  }
  else if ('handoff' in st) await page.locator('#handoff button').first().click();
  else if ('dragTry' in st) {
    for (const dy of st.dys) {
      const seq = (): Promise<number> => page.evaluate(() => (window as any).__game.play.client().seq);
      const n0 = await seq();
      await dragUnit(page, st.dragTry, st.dx, dy);
      await settle(page);
      if ((await seq()) > n0) return void say(`     dragTry ${st.dragTry}: taken at dy ${dy}`);
      say(`     dragTry ${st.dragTry} dy ${dy}: refused (${await page.evaluate(() => String((window as any).__game.play.mounted?.ui?.error ?? '') + ' | ' + JSON.stringify((window as any).__game.play.mounted?.ui?.last?.verdict ?? null))})`);
    }
    throw new Error(`no drop of ${st.dragTry} taken (dy ${st.dys.join(', ')})`);
  } else if ('drag' in st) {
    const n = st.all ? await page.evaluate((u: string) => (window as any).__game.play.client().state.units[u].models.filter((m: any) => m.alive !== false && m.position).length, st.drag) : 1;
    // Movement: a plain drag carries ONE model (Godot MovementController, board fb1e3813a); Shift-drag carries the whole unit
    if (st.shift) await page.keyboard.down('Shift');
    try {
      for (let k = 0; k < n; k++) await dragUnit(page, st.drag, st.dx, st.dy, k);
    } finally {
      if (st.shift) await page.keyboard.up('Shift');
    }
  }
}
/** Press on the unit's k-th alive model and drag it by (dx, dy) inches (a pointer drag, also on the phone). */
export async function dragUnit(page: Page, unitId: string, dx: number, dy: number, k = 0): Promise<void> {
  const p = await page.evaluate(([u, ddx, ddy, kk]: [string, number, number, number]) => {
    const st = (window as any).__game.play.client().state;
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
export function diffState(a: any, b: any, path = '', out: string[] = []): string[] {
  if (/^(history|phase_log|meta\.(game_log|state_hash|epoch)|_)/.test(path) || out.length > 60) return out;
  if (a && b && typeof a === 'object' && typeof b === 'object' && !Array.isArray(a) === !Array.isArray(b)) {
    for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) diffState(a[k], b[k], path ? `${path}.${k}` : k, out);
  } else if (JSON.stringify(a) !== JSON.stringify(b)) out.push(`${path}: ${JSON.stringify(a)?.slice(0, 80)} -> ${JSON.stringify(b)?.slice(0, 80)}`);
  return out;
}
// ════ COMMAND ════
// ork11e_ab_command (P1 Orks, R2 Command): WAAAGH!, then the battle-shock step's datasheet abilities.
const WAAAGH: Step[] = [
  // (Y5 wave 9: the "Secondary Missions Drawn" dialog comes first, as Godot's SecondaryMissionReviewDialog: Continue)
  { click: 'Continue', in: 'prompt', optional: true, label: 'secondary missions drawn: Continue' },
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
  // (Y5 wave 9: the "Secondary Missions Drawn" dialog comes first, as Godot's SecondaryMissionReviewDialog: Continue)
  { click: 'Continue', in: 'prompt', optional: true, label: 'secondary missions drawn: Continue' },
  { click: 'CALL DA WAAAGH!', in: 'prompt', label: 'call WAAAGH' }, ...BSS, { click: 'No stratagem', in: 'prompt', label: 'decline the abilities' },
  { click: 'Decline re-roll for Gretchin', in: 'prompt' },
  { expect: "i.window.id === 'unit_battle_shocked' && " + offered('faction_ork_war_horde_breakin_heads'), what: "BREAKIN' HEADS offered for the battle-shocked Gretchin" },
  { click: 'Gretchin Beta', group: "BREAKIN' HEADS", label: "BREAKIN' HEADS" },
  { expect: 'i.cp[0] === 6 && st.units.U_GRETCHIN_A.flags.battle_shocked === false && st.units.U_GRETCHIN_A.flags.ork11e_breakin_heads.casualties === 2', what: "BREAKIN' HEADS: 1 CP spent, Gretchin not battle-shocked, D3 (2) slain" },
  { expect: "/P1 · 0 VP · 6 CP|6 CP/.test(document.body.innerText)", what: 'HUD shows 6 CP' },
]);
kase('ork_mob_mentality', { fixture: 'ork11e_z3_mob_mentality', martial_katah: true, rng_seed: 4242 }, [
  // (Y5 wave 9: the "Secondary Missions Drawn" dialog comes first, as Godot's SecondaryMissionReviewDialog: Continue)
  { click: 'Continue', in: 'prompt', optional: true, label: 'secondary missions drawn: Continue' },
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
  { expect: "i.window.id === 'phase_start' && " + offered('cus11e_ab_sword_of_the_throne'), what: 'Sword of the Throne offered (round 1 Command start)', online: null },
  { expect: "!i.window && st.meta.phase === 6 && st.meta.battle_round === 1", what: 'GODOT (copied): no phase_start window in a networked game (CustodesAbilities.gd:898 is_networked) — Sword of the Throne not offered online', mode: 'online' },
  { click: 'Blade Champion → Boyz', group: 'Sword of the Throne', label: 'Sword of the Throne', mode: 'hotseat' },
  { expect: "st.units.U_BLADE_CHAMPION_A.flags.cus11e_ab_mark === 'U_BOYZ_B' && !i.window", what: 'Sword of the Throne: Blade Champion marks the Boyz', mode: 'hotseat' },
]);
kase('cus_neutronium_cascade_mine', { fixture: 'cus11e_c7_fight', custodes_abilities: true, martial_katah: true, rng_seed: 4242 }, [
  { expect: "i.window.id === 'phase_start' && " + offered('cus11e_ab_neutronium_cascade_mine'), what: 'Neutronium Cascade Mine offered (Venatari within 3\" of Gretchin)', online: null },
  { expect: "!i.window && st.meta.phase === 6 && st.units.U_GRETCHIN_C.models[0].alive !== false", what: 'GODOT (copied): no phase_start window in a networked game (CustodesAbilities.gd:898) — Neutronium not offered online', mode: 'online' },
  { click: 'Venatari with Kinetic Destroyers', group: 'Neutronium Cascade Mine', label: 'Neutronium Cascade Mine', mode: 'hotseat' },
  { expect: "st.units.U_GRETCHIN_C.models[0].alive === false && st.unit_ability_manager.once_per_battle_used['U_VENATARI_KD_A:Neutronium Cascade Mine'] === true", what: 'Neutronium: a Gretchin slain, once per battle spent', mode: 'hotseat' },
]);
// GODOT DEFECT Z3-4 fixed (a game whose rules profile plays it fixed, as every new web game): online, the Custodes
// "start of any phase" windows are offered like in hot seat, and the joiner's phone mirrors the pending window.
kase('cus_sword_of_the_throne_z3_4_fixed', { fixture: 'cus11e_c7_round1', custodes_abilities: true, martial_katah: true, rng_seed: 4242, rules_profile: { fixed: ['Z3-4'] } }, [
  { expect: "i.window.id === 'phase_start' && " + offered('cus11e_ab_sword_of_the_throne'), what: 'Z3-4 fixed: Sword of the Throne offered ONLINE (round 1 Command start)' },
  { handoff: true, mode: 'online', label: "P2's phone" },
  { expect: "!!i.window && i.window.id === 'phase_start' && i.window.player === 1 && i.prompt.theirs", what: "Z3-4 fixed: P2's phone mirrors P1's phase_start window (waiting for Player 1)" },
  { handoff: true, mode: 'online', label: "back to P1's screen" },
  { click: 'Blade Champion → Boyz', group: 'Sword of the Throne', label: 'Sword of the Throne' },
  { expect: "st.units.U_BLADE_CHAMPION_A.flags.cus11e_ab_mark === 'U_BOYZ_B' && !i.window", what: 'Sword of the Throne: Blade Champion marks the Boyz (online)' },
], { onlineOnly: true });
kase('cus_neutronium_cascade_mine_z3_4_fixed', { fixture: 'cus11e_c7_fight', custodes_abilities: true, martial_katah: true, rng_seed: 4242, rules_profile: { fixed: ['Z3-4'] } }, [
  { expect: "i.window.id === 'phase_start' && " + offered('cus11e_ab_neutronium_cascade_mine'), what: 'Z3-4 fixed: Neutronium Cascade Mine offered ONLINE' },
  { click: 'Venatari with Kinetic Destroyers', group: 'Neutronium Cascade Mine', label: 'Neutronium Cascade Mine' },
  { expect: "st.units.U_GRETCHIN_C.models[0].alive === false && st.unit_ability_manager.once_per_battle_used['U_VENATARI_KD_A:Neutronium Cascade Mine'] === true", what: 'Neutronium (online): a Gretchin slain, once per battle spent' },
], { onlineOnly: true });
kase('ork_war_cry_reactive', { fixture: 'cus11e_c5_active', prep: { detachments: { '1': 'Shield Host' }, kill: { U_CUSTODIAN_GUARD_A: 2, U_PROSECUTORS_A: 3, U_WITCHSEEKERS_A: 3 } }, martial_katah: true, rng_seed: 4242 }, [
  // (Y5 wave 9: the "Secondary Missions Drawn" dialog comes first, as Godot's SecondaryMissionReviewDialog: Continue)
  { click: 'Continue', in: 'prompt', optional: true, label: 'secondary missions drawn: Continue' },
  { click: 'Battle-shock test for Custodian Guard', in: 'prompt', label: 'P1 tests Custodian Guard' },
  { expect: "i.window.id === 'command_phase_main' && i.window.player === 1", what: "P1's Command-phase ka'tah window first" },
  { click: 'No stratagem', in: 'prompt', label: 'P1 declines' },
  // (wave 10, Godot HandoffManager parity: a reactive seat change in a battle round — another player's window or
  //  decision while the active player stays the same, and the way back — shows no hot-seat cover; online: the joiner's device)
  { expect: "!i.handoff && i.window.id === 'ork11e_war_cry' && i.window.player === 2 && !i.prompt.theirs && /^You: P2 /.test(i.turn)", what: "no hot-seat cover (reactive): War Cry goes straight to Player 2's screen", online: "i.window.id === 'ork11e_war_cry' && i.window.player === 2 && i.prompt.theirs && /Waiting for Player 2/.test(i.prompt.text)" },
  { handoff: true, mode: 'online', label: 'hand off to P2' },
  { expect: "!i.prompt.theirs && i.prompt.buttons.includes('Use War Cry')", what: 'P2 sees WAR CRY (Waaagh!)' },
  { rejoin: true, mode: 'online', label: "P2's browser killed mid-Command, the invite reopened" },
  { expect: "i.window.id === 'ork11e_war_cry' && i.window.player === 2 && !i.prompt.theirs && i.prompt.buttons.includes('Use War Cry') && i.decisions.includes('stratagem_window:P2')", what: 'P2 resumed at the same pending decision (the War Cry window)', mode: 'online' },
  { click: 'Use War Cry', in: 'prompt', label: 'P2: War Cry' },
  { expect: "st.faction_ability_manager.waaagh_active['2'] === true && st.units.U_BOYZ_B.flags.effect_invuln === 5", what: "War Cry: P2's Orks riled up in P1's turn" },
  { expect: "!i.handoff && i.decisions.includes('command_reroll:P1') && /^You: P1 /.test(i.turn) && i.prompt && i.prompt.dialog === 'CommandRerollDialog' && !i.prompt.theirs", what: "back to P1 with no cover (reactive): P1's Command Re-roll", online: "i.prompt.theirs && i.prompt.dialog === 'CommandRerollDialog' && /Waiting for Player 1/.test(i.prompt.text) && i.decisions.includes('command_reroll:P1')" },
  // was GAP (Y5, ui-kit, online): the rejoined phone showed P1's "Secondary Missions Drawn" (P1's missions) instead of
  // waiting on P1's Command Re-roll — fixed in Y5 add77563 (the review is seat-local; another seat's prompt is "Waiting for Player N…")
]);

// The turn timer (online games the host runs: Settings > Turn timer): P2 lets its War Cry window run out.
kase('online_turn_timer_war_cry', { fixture: 'cus11e_c5_active', prep: { detachments: { '1': 'Shield Host' }, kill: { U_CUSTODIAN_GUARD_A: 2, U_PROSECUTORS_A: 3, U_WITCHSEEKERS_A: 3 } }, martial_katah: true, rng_seed: 4242, turn_timer_s: 6 }, [
  // (Y5 wave 9: the "Secondary Missions Drawn" dialog comes first, as Godot's SecondaryMissionReviewDialog: Continue)
  { click: 'Continue', in: 'prompt', optional: true, label: 'secondary missions drawn: Continue' },
  { click: 'Battle-shock test for Custodian Guard', in: 'prompt', label: 'P1 tests Custodian Guard' },
  { click: 'No stratagem', in: 'prompt', label: 'P1 declines' },
  { expect: "i.window.id === 'ork11e_war_cry' && i.window.player === 2 && i.prompt.theirs", what: 'War Cry waits for Player 2' },
  { handoff: true, label: "P2's device" },
  { expect: "!i.prompt.theirs && i.prompt.buttons.includes('Use War Cry') && /0:0\\d/.test(document.getElementById('timer')?.textContent ?? '')", what: "P2 sees War Cry and the turn timer counting (6 s)" },
  { wait: 9, label: 'nobody answers for 9 s' },
  { expect: "!i.window && i.log.some((l) => / DECLINE_WINDOW_STRATAGEM$/.test(l)) && st.faction_ability_manager.waaagh_active['2'] !== true && i.decisions.includes('command_reroll:P1')", what: "turn timer expiry: P2's War Cry window declined for its decider (NetworkManager _on_turn_timeout), the game goes on (P1's re-roll)" },
], { onlineOnly: true });

// A host restart WITHOUT its browser storage (another browser / cleared data): the room cannot be resumed — the
// menu offers no Resume entry for it and the joiner keeps waiting for a new code (nothing hangs, no error).
kase('online_host_restart_no_storage', { fixture: 'cus11e_c5_active', prep: { detachments: { '1': 'Shield Host' }, kill: { U_CUSTODIAN_GUARD_A: 2, U_PROSECUTORS_A: 3, U_WITCHSEEKERS_A: 3 } }, martial_katah: true, rng_seed: 4242 }, [
  // (Y5 wave 9: the "Secondary Missions Drawn" dialog comes first, as Godot's SecondaryMissionReviewDialog: Continue)
  { click: 'Continue', in: 'prompt', optional: true, label: 'secondary missions drawn: Continue' },
  { click: 'Battle-shock test for Custodian Guard', in: 'prompt', label: 'P1 tests Custodian Guard' },
  { click: 'No stratagem', in: 'prompt', label: 'P1 declines' },
  { expect: "i.window.id === 'ork11e_war_cry' && i.window.player === 2", what: 'War Cry waits for Player 2' },
  { restartHost: true, emptyStorage: true, label: "HOST restart with an empty browser storage" },
], { onlineOnly: true });

// ════ MOVEMENT ════
// A known UI gap is pinned by its broken behaviour (a `gap` expect): it passes while the gap is there and fails
// as "GAP FIXED" once it is gone, so the step can then be played for real (routed: the owner in the label).
kase('cus_unstoppable_momentum', { fixture: 'cus11e_c5_active', prep: { detachments: { '1': 'Might of the Moritoi' } }, transition_to_phase: PH.MOVEMENT, martial_katah: true, rng_seed: 4242 }, [
  { tap: 'U_TELEMON_A', label: 'select the Telemon' },
  // (with Y3's wave-9 board, selecting a unit with one move kind begins it: the button is gone)
  { action: 'BEGIN_NORMAL_MOVE', label: 'Move (normal)', optional: true },
  { expect: "i.window.id === 'unit_selected_to_move' && " + offered('faction_ac_might_of_the_moritoi_unstoppable_momentum'), what: 'UNSTOPPABLE MOMENTUM offered (Telemon selected to move)' },
  { click: 'Telemon Heavy Dreadnought', group: 'UNSTOPPABLE MOMENTUM', label: 'UNSTOPPABLE MOMENTUM' },
  { expect: 'i.cp[0] === 7 && st.units.U_TELEMON_A.flags.cus11e_unstoppable_momentum === true && st.units.U_TELEMON_A.flags.ork11e_mobile === true', what: 'UNSTOPPABLE MOMENTUM: 1 CP, the Telemon has MOBILE' },
  { click: 'No stratagem', in: 'prompt', label: "decline the ka'tah" },
  { drag: 'U_TELEMON_A', dx: 0, dy: -2, label: 'drag the Telemon 2" (the move, staged)' },
  // (Y3 wave 10, Godot MovementController: a drop stages the model; End This Unit's Move confirms the move)
  { action: 'CONFIRM_UNIT_MOVE', text: "End This Unit's Move", label: "End This Unit's Move" },
  { expect: "i.log.some((l) => l.endsWith('CONFIRM_UNIT_MOVE')) && Math.abs(st.units.U_TELEMON_A.models[0].position.y - 1758.74) < 1", what: 'the Telemon moved 2" on the board' },
]);
kase('cus_swift_as_the_eagle_reactive', { fixture: 'cus11e_c5_reactive', prep: { detachments: { '2': 'Guardians of the Throne' }, move_to: { U_NOBZ_A: [23.0, 35.0] } }, transition_to_phase: PH.MOVEMENT, martial_katah: true, rng_seed: 4242 }, [
  { tap: 'U_NOBZ_A', label: 'P1 selects the Nobz' },
  { action: 'BEGIN_NORMAL_MOVE', label: 'Move (normal)', optional: true },
  { drag: 'U_NOBZ_A', dx: 0, dy: 0.5, label: 'drag the Nobz 0.5" (staged)' },
  { action: 'CONFIRM_UNIT_MOVE', text: "End This Unit's Move", label: "End This Unit's Move" },
  // (wave 10, Godot HandoffManager parity: a reactive seat change in a battle round — another player's window or
  //  decision while the active player stays the same, and the way back — shows no hot-seat cover; online: the joiner's device)
  { expect: "!i.handoff && i.window.id === 'enemy_ended_move' && i.window.player === 2 && !i.prompt.theirs && /^You: P2 /.test(i.turn)", what: "enemy_ended_move: no hot-seat cover (reactive), Player 2's window on screen", online: "i.window.id === 'enemy_ended_move' && i.window.player === 2 && i.prompt.theirs" },
  { restartHost: true, mode: 'online', label: "HOST restart: P1's browser closed mid-Movement (P2's window pending), reopened, room resumed" },
  { expect: "i.window.id === 'enemy_ended_move' && i.window.player === 2 && i.prompt.theirs && i.decisions.includes('stratagem_window:P2')", what: 'the resumed host is at the same pending decision (P2 enemy_ended_move window)', mode: 'online' },
  { handoff: true, mode: 'online', label: 'hand off to P2' },
  { expect: offered('faction_ac_guardians_of_the_throne_swift_as_the_eagle') + " && i.prompt.buttons.includes('Custodian Guard Sodality Beta')", what: 'P2 sees SWIFT AS THE EAGLE' },
  { click: 'Custodian Guard Sodality Beta', group: 'SWIFT AS THE EAGLE', label: 'P2: SWIFT AS THE EAGLE' },
  { expect: "i.cp[1] === 7 && !!document.getElementById('reactive-move')", what: 'SWIFT AS THE EAGLE: 1 CP, a 5" reactive move for Custodian Guard B' },
  // was GAP (Y1, room.waitingOn): the room / hot-seat cover waited on P1 while P2 owed the Swift move — fixed in Y1 9e5cb6611
  // (the drop also needs Y3's movementAllowsCrossTurnAction: P2's STAGE_MODEL_MOVE in P1's turn)
  { expect: "!i.handoff && st.phase_state.movement._reactive_move_owner === 2 && document.getElementById('reactive-move')?.getAttribute('data-mine') === 'true'", what: "P2 keeps the device: the Swift move is P2's to make", online: "st.phase_state.movement._reactive_move_owner === 2 && document.getElementById('reactive-move')?.getAttribute('data-mine') === 'true' && window.__game.play.client().waitingOn === 2" },
  { expect: "(window.__z3cgb = st.units.U_CUSTODIAN_GUARD_B.models.map((m) => m.position.y)) && true", what: 'mark Custodian Guard B' },
  // (a plain drag moves one model since board fb1e3813a — Godot MovementController; the whole unit is a Shift-drag)
  { drag: 'U_CUSTODIAN_GUARD_B', dx: 0, dy: 2, shift: true, label: 'P2 Shift-drags Custodian Guard B 2" away from the Nobz (the whole unit: the Swift move, staged)' },
  { action: 'CONFIRM_UNIT_MOVE', text: "End This Unit's Move", label: "P2: End This Unit's Move" },
  { expect: "st.phase_state.movement._reactive_move_owner === 0 && i.log.some((l) => l.endsWith('P2 CONFIRM_UNIT_MOVE')) && st.units.U_CUSTODIAN_GUARD_B.models.every((m, k) => Math.abs(m.position.y - window.__z3cgb[k] - 80) < 0.5)", what: "SWIFT AS THE EAGLE: Custodian Guard B moved 2\", the move confirmed with End This Unit's Move" },
  { expect: "!i.handoff && /^You: P1 /.test(i.turn)", what: "back to P1 with no cover (reactive; the phase is P1's again)", online: "window.__game.play.client().waitingOn === 1" },
  { handoff: true, mode: 'online', label: 'back to P1' },
  // (wave 10: End Movement Phase is the phase bar's button, .uk-phase-bar .uk-end, as Godot's PhaseActionButton)
  { expect: "!i.prompt && /End Movement Phase/.test(document.querySelector('.uk-phase-bar .uk-end')?.textContent ?? '') && !document.querySelector('.uk-phase-bar .uk-end').disabled", what: 'P1 can go on (End Movement Phase offered)' },
]);
kase('cus_golden_light', { fixture: 'cus11e_c5_active', prep: { detachments: { '1': 'Dread Host' }, status: { U_CUSTODIAN_WARDENS_A: 7 }, model_fields: { U_CUSTODIAN_WARDENS_A: { position: null } } }, transition_to_phase: PH.MOVEMENT, martial_katah: true, rng_seed: 4242 }, [
  { click: '(reserves)', label: 'reserves tray: Custodian Wardens' },
  // (Y3's wave-9 board asks a Deep Strike unit in Strategic Reserves which placement rules to use)
  { click: 'Strategic Reserves (within 6', label: 'placement rules: Strategic Reserves', optional: true },
  { click: 'Arrive from reserves', label: 'Arrive from reserves', optional: true },
  { placeAt: [41, 38], label: 'the arrival set up at the right edge (BoardUI.placeAt: the board places arrivals model by model)' },
  { expect: "i.window.id === 'unit_selected_to_ingress' && " + offered('faction_ac_dread_host_golden_light_of_the_moiraides') + ' && st.units.U_CUSTODIAN_WARDENS_A.status === 7', what: 'GOLDEN LIGHT offered before the Wardens are set up' },
  { click: 'Custodian Wardens', group: 'GOLDEN LIGHT', label: 'GOLDEN LIGHT OF THE MOIRAIDES' },
  { expect: 'i.cp[0] === 6 && st.units.U_CUSTODIAN_WARDENS_A.flags.cus11e_golden_light === true && st.units.U_CUSTODIAN_WARDENS_A.status === 2 && st.units.U_CUSTODIAN_WARDENS_A.models.every((m) => m.position && m.position.y === 1520)', what: 'GOLDEN LIGHT: 2 CP, the Wardens set up on the board' },
]);
kase('core_rapid_ingress_reactive', { fixture: 'cus11e_c5_reactive', prep: { status: { U_CUSTODIAN_WARDENS_A: 7 }, model_fields: { U_CUSTODIAN_WARDENS_A: { position: null } } }, transition_to_phase: PH.MOVEMENT, martial_katah: true, rng_seed: 4242 }, [
  { click: 'End Movement Phase', in: 'page', label: 'P1 ends the Movement phase (phase bar)' },
  { click: 'End Movement Phase', in: 'prompt', optional: true, label: 'PhaseEndConfirm: End Movement Phase (unmoved units stay stationary)' },
  // (wave 10, Godot HandoffManager parity: a reactive seat change in a battle round — another player's window or
  //  decision while the active player stays the same, and the way back — shows no hot-seat cover; online: the joiner's device)
  { expect: "!i.handoff && i.decisions.includes('rapid_ingress:P2') && /^You: P2 /.test(i.turn)", what: 'Rapid Ingress decision for P2: no hot-seat cover (reactive), on P2\'s screen', online: "i.decisions.includes('rapid_ingress:P2')" },
  { handoff: true, mode: 'online', label: 'hand off to P2' },
  // was GAP (Y5, ui-kit): no RapidIngressDialog prompt for the open rapid_ingress decision — fixed in Y5 6b4e74f7a (dba24f0d)
  { expect: "i.prompt.dialog === 'RapidIngressDialog' && !i.prompt.theirs && i.prompt.buttons.includes('Arrive (1 CP)') && i.decisions.includes('rapid_ingress:P2')", what: 'P2 sees Rapid Ingress Available (Arrive 1 CP / Decline)' },
  { click: 'Arrive (1 CP)', in: 'prompt', label: 'P2: RAPID INGRESS (Custodian Wardens)' },
  { expect: "i.cp[1] === 7 && i.log.some((l) => l.endsWith('P2 USE_RAPID_INGRESS')) && st.phase_state.movement._rapid_ingress_unit_id === 'U_CUSTODIAN_WARDENS_A'", what: 'RAPID INGRESS: 1 CP, the Wardens to be set up' },
  { click: 'Rapid Ingress: Custodian Wardens', in: 'prompt', label: 'the set-up (board move)' },
  // (the board sets an arrival up model by model: one click per Warden, along the edge, >8" from enemies)
  { placeEach: [[41, 42], [41, 44], [41, 40], [41, 46], [39.4, 42], [39.4, 44], [41, 50], [41, 52], [41, 48], [3, 50], [3, 52], [3, 48], [41, 56], [41, 54], [3, 56], [3, 54], [22, 57], [24, 57], [20, 57], [10, 57], [12, 57], [8, 57]], label: 'click an arrival spot for each Warden (an edge, >8" from enemies)' },
  { click: 'Confirm move', in: 'prompt', label: 'Confirm move' },
  { expect: "i.log.some((l) => l.endsWith('P2 PLACE_RAPID_INGRESS_REINFORCEMENT')) && st.units.U_CUSTODIAN_WARDENS_A.status !== 7 && st.units.U_CUSTODIAN_WARDENS_A.models.every((m) => !!m.position)", what: 'RAPID INGRESS: the Wardens set up on the board' },
  { expect: "!i.decisions.includes('rapid_ingress:P2')", what: 'the Rapid Ingress decision is closed' },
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
  { drag: 'U_BATTLEWAGON_A', dx: 0, dy: 3, label: 'drag the Battlewagon 3" (a legal charge move, staged)' },
  // (Z2 wave 10, Godot ChargeController: the drop stages the model; Confirm Charge Moves applies the charge move)
  { click: 'Confirm Charge Moves', in: 'board', label: 'Confirm Charge Moves' },
  // was GAP (Z2, board): APPLY_CHARGE_MOVE + COMPLETE_UNIT_CHARGE sent as one batch, refused once APPLY opened this window — fixed in Z2 0767a148
  { expect: "i.log.some((l) => l.endsWith('P1 APPLY_CHARGE_MOVE')) && !i.log.some((l) => l.endsWith('COMPLETE_UNIT_CHARGE')) && i.window.id === 'unit_ended_charge_move' && " + offered('faction_ork_blitz_brigade_impending_krunch'), what: 'the charge move stands; IMPENDING KRUNCH offered (unit_ended_charge_move) before the charge completes' },
  { click: 'Battlewagon', group: 'IMPENDING KRUNCH', label: 'IMPENDING KRUNCH' },
  { expect: "i.cp[0] === 6 && st.units.U_CUSTODIAN_GUARD_F.flags.battle_shocked === true && st.units.U_BATTLEWAGON_A.flags.ork11e_impending_krunch[0].unit_id === 'U_CUSTODIAN_GUARD_F' && st.units.U_BATTLEWAGON_A.flags.ork11e_impending_krunch[0].passed === false", what: 'IMPENDING KRUNCH: 1 CP, Custodian Guard F fail the battle-shock roll at -1 (4+2) and are battle-shocked' },
  { expect: "i.prompt.dialog === 'TankShockDialog'", what: 'then Tank Shock is asked (the charge not completed yet)' },
  // was GAP (Y1/Z2, room re-entrancy, online): the host board's follow-up COMPLETE_UNIT_CHARGE overtook #9 on the relay
  // seat (gap desync) — fixed in Y1 31f80fafe (Room queues re-entrant receives) / Z2 3ffd997d (microtask); strict 0 desyncs again
  { click: 'Decline Tank Shock', in: 'prompt', label: 'decline Tank Shock' },
  { expect: "i.log.slice(-4).map((l) => l.split(' ').pop()).join(' > ') === 'APPLY_CHARGE_MOVE > USE_WINDOW_STRATAGEM > DECLINE_TANK_SHOCK > COMPLETE_UNIT_CHARGE'", what: "Godot's order: APPLY_CHARGE_MOVE > window > DECLINE_TANK_SHOCK > COMPLETE_UNIT_CHARGE" },
]);

