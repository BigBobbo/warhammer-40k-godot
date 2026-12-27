// Phase 6 exit, HUMAN-SEAT variant: one seat is played by AI4's AiDriver in its
// browser (lockstep replica, ai-game/), the other is a HUMAN seat — the engine
// pauses for the human's choices (stratagem windows, saves, fight steps), the
// room routes them as decisions, and the human page (human-game/: @w40k/board's
// BoardUI over NetBoardSession) shows them as buttons. This runner is the human:
// whenever the room waits on that seat it CLICKS a button on its page (a passive
// player: answers prompts — declining where it can, except the prompts --use
// names — and ends its phases; fights when the rules force it). Starts at the
// recorded game's first COMMAND phase (the recorded deployment). Mid-game (first
// result of round 3) the human page is reloaded (rejoin by token); at round 4 the
// room host is restarted from SQLite. Asserts game end, equal final hashes on both
// pages and the room, 0 desyncs; reports clicks vs assisted moves, and which codex
// prompts (Waaagh!, Unleash the Lions, Neutronium Cascade Mine, Sweeping Advance)
// the human page showed / the human used, with a screenshot of each.
//   node packages/net/e2e/human-game.ts [--out DIR] [--bundle replay/<file>.json.gz] [--root NAME]
//        [--human 1|2] [--viewport desktop|phone] [--use REGEX] [--active] [--profile faithful|fixed]
//   --profile fixed: the room's game plays every fix this build has (meta.rules_profile = rulesProfileChange(), as a
//   new game in the app is stamped); default faithful (a recorded game carries no profile: Godot-faithful).
//   --active: the human plays like the AI would (active-human.ts): it asks the AI policy (AiDriver, seeded,
//   on a clone of the room's state) what to do and performs that through the board with real pointer input
//   (taps, drags, placement clicks, charge / fight / shooting buttons); what the board cannot express is
//   reported as a board gap and played passively instead.
//   defaults: cf_g01 (codex-free), human P2, desktop, nothing used. Orks vs Custodes e.g.
//     --bundle replay-extra/g70_ovc_take_and_hold_vs_purge_the_foe_1_4070.json.gz --root g70 --human 1 --use Waaagh
//   (needs @w40k/ai's driver + @w40k/board)
import { pinned } from '@w40k/ui-kit/testing';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync, gzipSync } from 'node:zlib';
import type { Page } from 'playwright';
import type { State } from '@w40k/engine/core';
import { fromBundle, stampTokenLoadouts } from '@w40k/engine/engine-context';
import { computeStateHash } from '@w40k/engine/state';
import { aiDataFrom } from '@w40k/ai';
import { rulesProfileChange } from '@w40k/engine/engine';
import { firstActionInPhase, stateBeforeAction } from '@w40k/board/bundle';
import { nodeEngineData } from '@w40k/engine/replay/node-data';
import { engineContextFor } from '@w40k/engine/replay';
import { dispatch } from '@w40k/engine/core';
import { Room, stateHashes, syncHashes } from '../src/index.ts';
import { applyBatches } from '../src/apply.ts';
import { WsRoomHost } from '../src/ws-host.ts';
import { openNodeSqliteStore } from '../src/node-sqlite.ts';
import { lockstepContext } from './ai-game/seat.ts';
import { ShadowPolicy, perform, tapUnit } from './active-human.ts';

declare const process: { argv: string[]; env: { [k: string]: string | undefined }; stdout: { write(s: string): void }; exitCode: number; exit(n: number): never };

type Dict = { [key: string]: unknown };
/** A typed view of the untyped JSON game state: what the diagnostics read (also inside page.evaluate). */
interface StateView {
  meta: { active_player?: number; phase?: number; battle_round?: number };
  units?: { [id: string]: { owner?: number; models?: Array<{ alive?: boolean }> } };
  phase_state?: { fight?: { [key: string]: unknown; active_fighter_id?: string; current_selecting_player?: number; staged_fight_state?: { stage?: string } } };
}
/** The AI page's test handle (e2e/ai-game: window.__seat), as read inside page.evaluate. */
interface SeatWindow {
  __seat: {
    ai: { ring: string[]; lastOutcome: unknown; replica: { inFlight: unknown; mismatches: unknown[]; resyncs: number }; driver: { state: StateView; available(): Array<{ type: string }>; isAi(p: number): boolean; o: { aiSeats?(p: number): boolean }; evaluateAndAct(): unknown; submit(a: unknown): unknown; deferred: unknown[]; submitted: number; accepted: number; engine: { seeds: { counter: number } } } };
    link: { client: { rejections: unknown[] } };
  };
}
/** The human page's test handle (e2e/human-game: window.__human), as read inside page.evaluate. */
interface HumanWindow {
  __human: { seat: number; session: { state: StateView }; ui: { select(id: string): void; availableActions?(): unknown }; link: { client: { rejections: unknown[]; submit(a: unknown): unknown } } };
}
const here = fileURLToPath(new URL('.', import.meta.url));
const web = resolve(here, '../../..');
const arg = (name: string, def: string): string => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && i + 1 < process.argv.length ? process.argv[i + 1] : def;
};
const out = resolve(arg('out', join(web, 'test-results', 'net')));
// the recorded game (engine/test/fixtures/...), the room / config name, the human seat (the AI plays the other),
// the human page's viewport, and the prompts the human USES (a regex over a button's action type and label;
// every other prompt is declined, as before)
const BUNDLE = arg('bundle', 'replay/cf_g01_cvo_disruption_vs_disruption_1_4001.json.gz');
const ROOT = arg('root', 'cf_g01');
const H = Number(arg('human', '2'));
const A = 3 - H;
const VIEWPORT = arg('viewport', 'desktop');
const USE = arg('use', '');
const ACTIVE = process.argv.includes('--active');
const PROFILE = arg('profile', 'faithful');
if (PROFILE !== 'faithful' && PROFILE !== 'fixed') throw new Error(`--profile ${PROFILE}: faithful or fixed`);
/** The codex prompts whose presence the run reports (seen on the human page / used by a click). */
const CODEX_PROMPTS = ['Waaagh', 'Unleash the Lions', 'Neutronium', 'Sweeping Advance'];
const codexSeen = new Map<string, string>();
const codexUsed = new Map<string, string>();
mkdirSync(out, { recursive: true });
const t0 = Date.now();
const say = (s: string): void => process.stdout.write(`[${((Date.now() - t0) / 1000).toFixed(1)}s] ${s}\n`);
const failures: string[] = [];
const check = (ok: boolean, what: string): void => {
  say(`${ok ? 'PASS' : 'FAIL'} ${what}`);
  if (!ok) failures.push(what);
};

// ---- the room: the bundle's game at its first COMMAND phase (Godot's recorded deployment), seat H human
const bundle = JSON.parse(gunzipSync(readFileSync(join(web, 'packages/engine/test/fixtures', BUNDLE))).toString());
const source = fromBundle(bundle, ROOT);
const k = firstActionInPhase(bundle, 6);
const step = source.steps.findIndex((s) => s.kind === 'action' && s.actionIndex === k - 1);
const counter0 = (step > 0 ? source.steps[step - 1].rngCounterAfter : undefined) ?? source.rng?.counter ?? 0;
const entry = stateBeforeAction(bundle, k);
// --profile fixed: stamp the profile before the room (and every page's replica) is built from this state
if (PROFILE === 'fixed') for (const c of rulesProfileChange()) (entry.meta as Record<string, unknown>).rules_profile = c.value;
const tables = nodeEngineData();
const aiData = aiDataFrom(JSON.parse(readFileSync(join(web, 'packages/ai/src/data/generated/ai-data.json'), 'utf8')));
const IN_ACTION = { aiData, seed: 777 };
const HUMAN = [H];
const policy = ACTIVE ? new ShadowPolicy({ tables, aiData, seed: Number(bundle.seed?.ai_seed ?? 1) + 2, seat: H, humanSeats: HUMAN, inAction: IN_ACTION }) : null;
const localEffect = (s: State): void => void stampTokenLoadouts(s, tables.loadout);
const TOKENS = { '1': 'tok-p1', '2': 'tok-p2' };
const rng0 = { testModeSeed: String(source.rng?.testModeSeed ?? 0), counter: counter0 };
const dir = mkdtempSync(join(tmpdir(), 'w40k-human-'));
const dbFile = join(dir, 'rooms.db');
let store = openNodeSqliteStore(dbFile);
const roomOpts = { rngSeeds: 'none' as const, localEffect, shareRng: true, snapshotEvery: 50, keepResults: 300 };
const ROOM_ID = `${ROOT}_h`;
/** The room's state at seq 0 (the Room mutates `entry`): stall dumps rebuild any later state from it. */
const entry0 = structuredClone(entry);
let room = Room.create({ room: ROOM_ID, ctx: lockstepContext(tables, entry, rng0, IN_ACTION, HUMAN), state: entry, tokens: TOKENS, store, config: { root: ROOT, human: HUMAN }, ...roomOpts });
say(`${ROOT} (${BUNDLE}): room at action #${k} (R${entry.meta.battle_round} phase ${entry.meta.phase}, active P${entry.meta.active_player}), seed counter ${counter0}; P${H} human (${VIEWPORT}), P${A} AI${USE ? `; the human uses /${USE}/` : ''}; rules profile ${PROFILE}${PROFILE === 'fixed' ? ` (${JSON.stringify((entry.meta as Record<string, unknown>).rules_profile)})` : ''}`);
let host = new WsRoomHost({ rooms: (c) => (c === room.id ? room : null) });
const port = await host.start();
const ws = encodeURIComponent(`ws://127.0.0.1:${port}/net/v1`);

// ---- pages
const { build, preview } = (await import('vite')) as unknown as {
  build(c: unknown): Promise<unknown>;
  preview(c: unknown): Promise<{ resolvedUrls: { local: string[] }; close(): Promise<void> }>;
};
const servers: Array<{ resolvedUrls: { local: string[] }; close(): Promise<void> }> = [];
async function serve(name: string): Promise<string> {
  const config = { root: resolve(here, name), logLevel: 'warn', configFile: false, build: { outDir: join(web, '.build', `net-${name}-e2e`), emptyOutDir: true, target: 'es2022', minify: false, assetsInlineLimit: 0 } };
  await build(config);
  const srv = await preview({ ...config, preview: { port: 0, strictPort: false } });
  servers.push(srv);
  return srv.resolvedUrls.local[0];
}
const aiBase = await serve('ai-game');
const humanBase = await serve('human-game');
const { chromium, devices } = await import('playwright');
const exe = process.env.PW_CHROMIUM ?? (existsSync('/opt/pw-browsers/chromium') ? '/opt/pw-browsers/chromium' : undefined);
const browser = await chromium.launch(exe ? { executablePath: exe } : {});
const pages: { [seat: number]: Page } = {};
const attr = async (seat: number, n: string): Promise<string> => (await pages[seat].locator('#net').getAttribute(n)) ?? '';
const shot = (name: string, seats = [1, 2]): Promise<unknown> => Promise.all(seats.map((s) => pages[s].screenshot({ path: join(out, `human-p${s}-${name}.png`), fullPage: true })));
const stats = { clicks: 0, assisted: 0, refused: 0, clickFails: 0, byKind: {} as { [k: string]: number }, trace: [] as string[] };
/** --active: decisions asked, performed through the board, and the board gaps (kind -> first repro) */
const act = { asked: 0, performed: 0, noEffect: 0, stale: 0, byType: {} as { [k: string]: number }, gaps: new Map<string, string>(), tries: new Map<string, number>(), begun: null as ({ [k: string]: unknown; actor_unit_id?: unknown } | null), begunPhase: '', riPlace: null as ({ [k: string]: unknown; unit_id?: unknown } | null), repeat: 0, lastSig: '', lastFp: '', cardDumped: false, loops: new Map<string, string>() };
/** Room decision kinds the AI driver answers with a reactive handler (driver/reactive.ts reactiveHandlerFor). */
const REACTIVE_KINDS = new Set(['reactive_stratagem', 'fire_overwatch', 'rapid_ingress', 'counter_offensive', 'epic_challenge', 'ability_reroll', 'command_reroll']);
/** The room's active (uncompleted) move of the unit (phase_state.movement.active_moves). */
const activeMoveOf = (u: unknown): boolean => {
  const am = ((room.state.phase_state?.movement as Dict | undefined)?.active_moves ?? {}) as { [id: string]: { completed?: boolean } | undefined };
  const m = am[String(u)];
  return m !== undefined && m.completed !== true;
};
let finalCheck = false;

/**
 * A repro for the owner of a stall: the state just before the last `back` results, rebuilt as every client does
 * (seq-0 state + localEffect + each result's batches, checked against the room's own hashes), the RNG share at
 * that point, and those results (player, action, RNG after, message). Written to <out>/<name>.json.gz.
 */
/**
 * An arrival the AI planned for the bodyguard only: Godot's AI sends no character_model_positions for the unit's
 * attached characters (MovementPhase auto-places them next to the bodyguard: reserves.ts autoPlaceAttachedCharacterModel),
 * but the board's per-model arrival draft has the human place every model, the characters included. The AI's set-up
 * is then the engine's: the action played on a copy of the room's state (a fresh context, the room untouched), its
 * characters' resulting positions added as character_model_positions (g70 #131: Tankbustas + Big Mek).
 */
function withAutoPlacedCharacters<T extends { actions: Dict[] }>(d: T): T {
  const a = d.actions[0];
  if (!a || !['PLACE_REINFORCEMENT', 'PLACE_RAPID_INGRESS_REINFORCEMENT'].includes(String(a.type)) || a.character_model_positions !== undefined) return d;
  const uid = String(a.unit_id ?? '');
  const chars = (((room.state.units?.[uid] as Dict | undefined)?.attachment_data as Dict | undefined)?.attached_characters ?? []) as string[];
  if (chars.length === 0) return d;
  try {
    const copy = structuredClone(room.state) as State;
    const ctx = engineContextFor({ initialState: copy });
    const r = dispatch(ctx, copy, { ...a, player: H } as never) as { success?: boolean };
    if (r.success !== true) return d;
    const cmp: Dict = {};
    for (const cid of chars) cmp[cid] = (((copy.units?.[cid] as Dict | undefined)?.models ?? []) as Dict[]).map((m) => m.position ?? null);
    return { ...d, actions: [{ ...a, character_model_positions: cmp }, ...d.actions.slice(1)] };
  } catch {
    return d;
  }
}

function dumpRoom(name: string, back: number, aiAction: Dict | null = null): void {
  const log = (room as unknown as { log: Array<{ seq: number; by: number; action: Dict; batches: Parameters<typeof applyBatches>[1]; hashes: { state: number; extended: number }; rng?: unknown; result?: Dict }> }).log;
  const upto = room.currentSeq - back;
  if (back === 0 && (log.length === 0 || log[0].seq !== 1)) {
    // the room was restored (SQLite restart) or its log trimmed: no rebuild from seq 0, but the state NOW is the room's own
    const dump0 = { bundle: BUNDLE, root: ROOT, human: H, entryAction: k, rng0, inActionSeed: IN_ACTION.seed, aiSeed: Number(bundle.seed?.ai_seed ?? 1) + 1, before: { seq: upto, hashes: syncHashes(room.state as never), rebuiltHashesMatch: null, rng: room.ctx.seeds.snapshot(), state: structuredClone(room.state) }, results: [], openDecisions: room.openDecisions(), waitingOn: room.waitingOn(), note: "the room's state at the gap (restored room: not rebuilt from seq 0)", aiAction };
    const file0 = join(out, `${name}.json.gz`);
    writeFileSync(file0, gzipSync(JSON.stringify(dump0)));
    say(`dump: ${file0} (the room's state at #${upto}; restored room, no rebuild from seq 0)`);
    return;
  }
  if (log.length === 0 || log[0].seq !== 1) {
    say(`dump ${name}: the room's log starts at #${log[0]?.seq ?? '?'} (restored / trimmed): no rebuild from seq 0`);
    return;
  }
  const st = structuredClone(entry0);
  for (const r of log) {
    if (r.seq > upto) break;
    localEffect(st);
    applyBatches(st as never, r.batches);
  }
  const at = log.find((r) => r.seq === upto);
  const hashOk = at === undefined || JSON.stringify(syncHashes(st as never)) === JSON.stringify(at.hashes);
  const dump = {
    bundle: BUNDLE, root: ROOT, human: H, entryAction: k, rng0, inActionSeed: IN_ACTION.seed, aiSeed: Number(bundle.seed?.ai_seed ?? 1) + 1,
    before: { seq: upto, hashes: at?.hashes ?? null, rebuiltHashesMatch: hashOk, rng: at?.rng ?? rng0, state: st },
    results: log.filter((r) => r.seq > upto).map((r) => ({ seq: r.seq, by: r.by, action: r.action, rng: r.rng ?? null, message: r.result?.message ?? null, hashes: r.hashes })),
    // the room's open decisions and the seat it waits on, now (= at `before` when back is 0)
    openDecisions: room.openDecisions(),
    // the AI policy step the human could not play (the gap): the action the board was asked to express
    aiAction,
    waitingOn: room.waitingOn(),
  };
  const file = join(out, `${name}.json.gz`);
  writeFileSync(file, gzipSync(JSON.stringify(dump)));
  say(`dump: ${file} (state before #${upto + 1}, rebuilt hashes ${hashOk ? 'match the room' : 'DIFFER from the room'}; results #${upto + 1}..#${room.currentSeq})`);
}

/** P2's choice on page 2: the selector of the button to click (null: nothing to press). */
async function choose(bad: string[]): Promise<{ sel: string; label: string; kind: string } | null> {
  return pages[H].evaluate(({ badTypes, use }: { badTypes: string[]; use: string }) => {
    const all = (sel: string): HTMLButtonElement[] => [...document.querySelectorAll(sel)].filter((b) => !(b as HTMLButtonElement).disabled) as HTMLButtonElement[];
    const ok = (b: HTMLButtonElement): boolean => !badTypes.includes(b.dataset.actionType ?? b.dataset.ui ?? '');
    const mark = (b: HTMLButtonElement, kind: string): { sel: string; label: string; kind: string } => {
      document.querySelectorAll('[data-e2e-pick]').forEach((x) => x.removeAttribute('data-e2e-pick'));
      b.setAttribute('data-e2e-pick', '1');
      return { sel: '[data-e2e-pick="1"]', label: `${b.dataset.actionType ?? b.dataset.ui}: ${b.textContent?.trim().slice(0, 60)}`, kind };
    };
    // a player moves the game on: undo-type buttons only when nothing else is offered
    const undo = /^(CANCEL_|UNDO|RESET_|UNDECLARE_|DESELECT)/;
    const prefer = (bs: HTMLButtonElement[], re: RegExp): HTMLButtonElement | undefined => {
      const okd = bs.filter(ok);
      const fwd = okd.filter((b) => !undo.test(b.dataset.actionType ?? ''));
      const pool = fwd.length > 0 ? fwd : okd;
      return pool.find((b) => re.test(b.dataset.actionType ?? b.dataset.ui ?? '')) ?? pool[0];
    };
    const passive = /^(DECLINE|SKIP|END_|PASS|NO_)|decline-window/;
    // --use: a prompt the human takes instead of declining (any enabled button whose type or label matches)
    if (use !== '') {
      const re = new RegExp(use, 'i');
      const hit = all('.decision.room button, #decision button, #actions button, #phase-actions button, button[data-ui]').filter(ok).find((b) => !/^(DECLINE|SKIP|CANCEL_)/.test(b.dataset.actionType ?? '') && re.test(`${b.dataset.actionType ?? ''} ${b.textContent ?? ''}`));
      if (hit) return mark(hit, 'codex prompt');
    }
    const room = all('.decision.room button[data-ui="room-decide"]');
    if (room.length) { const b = prefer(room, passive); if (b) return mark(b, 'room decision'); }
    const dw = all('#decline-window');
    if (dw.length && ok(dw[0])) return mark(dw[0], 'stratagem window');
    const dec = all('#decision button');
    if (dec.length) { const b = prefer(dec, passive); if (b) return mark(b, 'prompt'); }
    const phase = all('#phase-actions button');
    if (phase.length) { const b = prefer(phase, passive); if (b) return mark(b, 'phase action'); }
    // attacks assigned: resolve them before assigning again
    const commit = all('#actions button').filter(ok).find((b) => /^(CONFIRM_AND_RESOLVE_ATTACKS|ROLL_DICE)$/.test(b.dataset.actionType ?? ''));
    if (commit) return mark(commit, 'unit action');
    // a reactive offer of the engine (Epic Challenge, ...) is answered before attacking
    const reactive = all('#actions button').filter(ok).filter((b) => /^(USE|DECLINE)_/.test(b.dataset.actionType ?? ''));
    if (reactive.length) return mark(reactive.find((b) => /^DECLINE_/.test(b.dataset.actionType ?? '')) ?? reactive[0], 'unit action');
    // the board's AttackAssignmentDialog (Godot's dialog; it replaces #fight-targets / #weapons while the fighter's
    // attacks are assigned): its default target and weapons, then Fight! (one BATCH_FIGHT_ACTIONS: assign + confirm + roll)
    const fightBtn = all('button[data-ui="aad-confirm"]').filter(ok);
    if (fightBtn.length) return mark(fightBtn[0], 'fight: attack dialog Fight!');
    const ft = all('#fight-targets button[data-ui="fight-target"]').filter(ok);
    const atk = all('#weapons button[data-ui="attack"]').filter(ok);
    if (atk.length) return mark(atk[0], 'fight: attack');
    if (ft.length) return mark(ft[0], 'fight: target');
    const acts = all('#actions button');
    if (acts.length) { const b = prefer(acts, passive); if (b) return mark(b, 'unit action'); }
    // other layouts (the phone HUD's action bar: data-ui="act"): any visible button carrying an action type
    const any = all('button[data-action-type]').filter((b) => (b as HTMLElement).offsetParent !== null);
    if (any.length) { const b = prefer(any, passive); if (b) return mark(b, 'phase action'); }
    return null;
  }, { badTypes: bad, use: USE });
}

/** The codex prompts (CODEX_PROMPTS) the human page shows now: name -> the button / prompt text. */
async function codexOnScreen(): Promise<Array<[string, string]>> {
  return pages[H].evaluate((names: string[]) => {
    const out: Array<[string, string]> = [];
    const els = [...document.querySelectorAll('button, .decision, #decision, .prompt')].filter((e) => (e as HTMLElement).offsetParent !== null);
    for (const n of names) {
      const re = new RegExp(n, 'i');
      const e = els.find((x) => re.test(x.textContent ?? ''));
      if (e) out.push([n, (e.textContent ?? '').trim().replace(/\s+/g, ' ').slice(0, 120)]);
    }
    return out;
  }, CODEX_PROMPTS).catch(() => []);
}

/** No button fits: select each own unit until the board offers something (the panel lists the selected unit's actions). */
async function selectOwnUnits(bad: string[] = []): Promise<boolean> {
  return pages[H].evaluate((badTypes: string[]) => {
    // a unit's own offers (its #actions and the fight panel), not the phase buttons shown for every unit
    const offers = (): boolean => [...document.querySelectorAll('#actions button:not([disabled]), #fight-targets button:not([disabled]), #weapons button:not([disabled]), button[data-ui="aad-confirm"]:not([disabled])')].some((b) => !badTypes.includes((b as HTMLElement).dataset.actionType ?? (b as HTMLElement).dataset.ui ?? '') && !/^(CANCEL_|UNDO|RESET_|UNDECLARE_|DESELECT)/.test((b as HTMLElement).dataset.actionType ?? ''));
    const h = (window as unknown as HumanWindow).__human;
    const st = h.session.state;
    // the engine's active fighter first (its attack panel: targets, then weapons)
    const fid = String(st.phase_state?.fight?.active_fighter_id ?? '');
    if (fid !== '' && Number(st.units?.[fid]?.owner) === h.seat) {
      h.ui.select(fid);
      if (offers()) return true;
    }
    for (const [id, u] of Object.entries(st.units ?? {})) {
      if (Number(u.owner) !== h.seat || !u.models?.some((m) => m.alive !== false)) continue;
      h.ui.select(id);
      if (offers()) return true;
    }
    return false;
  }, bad);
}

try {
  const tok = (p: number): string => TOKENS[String(p) as '1' | '2'];
  for (const [seat, url] of [[A, `${aiBase}?ws=${ws}&room=${ROOM_ID}&seat=${A}&token=${tok(A)}&aiSeed=${Number(bundle.seed?.ai_seed ?? 1) + 1}&inActionSeed=${IN_ACTION.seed}&human=${H}&started=1`], [H, `${humanBase}?ws=${ws}&room=${ROOM_ID}&seat=${H}&token=${tok(H)}`]] as Array<[number, string]>) {
    const ctx = await pinned(browser.newContext(seat === H && VIEWPORT === 'phone' ? { ...devices['iPhone 13'] } : { viewport: { width: 1100, height: 860 }, deviceScaleFactor: 2 }));
    const page = await ctx.newPage();
    page.on('pageerror', (e) => failures.push(`page ${seat} error: ${String(e)}`));
    page.on('console', (m) => {
      if (m.type?.() === 'error' && !m.text().includes('WebSocket')) failures.push(`page ${seat} console error: ${m.text()}`);
    });
    await page.goto(url);
    await page.waitForSelector('body[data-ready="1"]', { timeout: 120000 });
    pages[seat] = page;
  }
  say('pages ready');
  let reloadedAt = -1;
  let restartedAt = -1;
  let promptShot = false;
  let last = { seq: -1, at: Date.now() };
  const bad: { seq: number; types: string[] } = { seq: -1, types: [] };
  for (;;) {
    if (room.state.meta?.game_ended === true || room.gameOver !== null) break;
    const seq = room.currentSeq;
    if (seq !== last.seq) {
      if (Math.floor(seq / 100) !== Math.floor(last.seq / 100)) say(`progress: seq ${seq}, R${room.state.meta?.battle_round} phase ${room.state.meta?.phase}, active P${room.state.meta?.active_player}, human clicks ${stats.clicks}; last: ${stats.trace.slice(-8).join(' | ')}; room: ${(room as unknown as { log: Array<{ by: number; action: { type: string; actor_unit_id?: string; unit_id?: string } }> }).log.slice(-8).map((r) => `P${r.by} ${r.action.type}${r.action.actor_unit_id ?? r.action.unit_id ? ` ${r.action.actor_unit_id ?? r.action.unit_id}` : ''}`).join(', ')}; waitingOn P${room.waitingOn()}, decisions ${JSON.stringify(room.openDecisions().map((d) => [d.kind, d.player]))}, last result ${JSON.stringify(seq > 0 ? ((room.lastResult() as unknown as { result?: { message?: string } }).result?.message ?? '') : '').slice(0, 200)}`);
      last = { seq, at: Date.now() };
    }
    if (Date.now() - last.at > 45000) {
      const ring = await pages[A].evaluate(() => JSON.stringify({ ring: (window as unknown as SeatWindow).__seat.ai.ring.slice(-14), last: (window as unknown as SeatWindow).__seat.ai.lastOutcome, inflight: (window as unknown as SeatWindow).__seat.ai.replica.inFlight, mism: (window as unknown as SeatWindow).__seat.ai.replica.mismatches.slice(-3), rej: (window as unknown as SeatWindow).__seat.link.client.rejections.slice(-3) })).catch((e: unknown) => String(e));
      say(`AI page at stall: ${ring}`);
      // read-only: the AI's evaluation as a DRY RUN (coordinator wave 12: the old diagnostic's evaluateAndAct() really
      // submitted, so a stall report could change the game). submit() is stubbed to record the action the AI would send;
      // its memory, deferred queue, counters and the RNG counter are restored after, and the state must be unchanged.
      const drv = await pages[A].evaluate(() => {
        const d = (window as unknown as SeatWindow).__seat.ai.driver;
        const st = d.state;
        const before = JSON.stringify(st);
        const mem = (d.o as unknown as { mem: Record<string, unknown> }).mem;
        const saved = { mem: structuredClone(mem), deferred: d.deferred.length, submitted: d.submitted, accepted: d.accepted, counter: d.engine.seeds.counter };
        const would: unknown[] = [];
        let outcome: unknown = null;
        const own = Object.prototype.hasOwnProperty.call(d, 'submit');
        d.submit = (a: unknown) => {
          would.push(a);
          return { success: false, error: 'stall diagnostic dry run: not sent', errors: [], result: {}, dispatch: { success: false, failure: 'invalid' } };
        };
        try {
          outcome = d.evaluateAndAct();
        } catch (e) {
          outcome = `threw: ${String(e)}`;
        } finally {
          if (!own) delete (d as unknown as { submit?: unknown }).submit;
          for (const k of Object.keys(mem)) delete mem[k];
          Object.assign(mem, saved.mem);
          d.deferred.length = saved.deferred;
          d.submitted = saved.submitted;
          d.accepted = saved.accepted;
          d.engine.seeds.counter = saved.counter;
        }
        return JSON.stringify({ avail: d.available().map((a) => a.type), isAi1: d.isAi(1), isAi2: d.isAi(2), aiSeats2: d.o.aiSeats?.(2), active: st.meta.active_player, fighter: st.phase_state?.fight?.active_fighter_id, owner: st.units?.[st.phase_state?.fight?.active_fighter_id ?? '']?.owner, sel: st.phase_state?.fight?.current_selecting_player, stage: st.phase_state?.fight?.staged_fight_state?.stage, dryRun: { outcome, wouldSubmit: would.map((a) => JSON.stringify(a).slice(0, 300)), stateUnchanged: JSON.stringify(st) === before } });
      }).catch((e: unknown) => String(e));
      say(`AI driver at stall: ${drv}`);
      const hp = await pages[H].evaluate(() => JSON.stringify({ net: { ...document.getElementById('net')!.dataset }, buttons: [...document.querySelectorAll('button')].filter((b) => !(b as HTMLButtonElement).disabled && (b as HTMLElement).offsetParent !== null).map((b) => `${(b as HTMLElement).dataset.ui ?? ''}/${(b as HTMLElement).dataset.actionType ?? ''}: ${b.textContent?.trim().slice(0, 40)}`), rej: (window as unknown as HumanWindow).__human.link.client.rejections.slice(-3) })).catch((e: unknown) => String(e));
      say(`human page at stall: ${hp}`);
      const h = room.ctx.registry.get(Number(room.state.meta.phase)) as unknown as { availableActions?: (c: unknown, s: unknown) => unknown } | undefined;
      let av: unknown = 'n/a';
      try {
        av = h?.availableActions?.(room.ctx, structuredClone(room.state));
      } catch (e) {
        av = String(e);
      }
      say(`room decisions: ${JSON.stringify(room.openDecisions()).slice(0, 1500)}; engine offers: ${String(JSON.stringify(av)).slice(0, 1500)}`);
      const tail = (room as unknown as { log: Array<{ seq: number; by: number; action: Dict; result?: Dict }> }).log.slice(-10);
      say(`last results:\n${tail.map((r) => `  #${r.seq} P${r.by} ${JSON.stringify({ ...r.action, _ai_assignment: undefined, _ai_model_destinations: undefined }).slice(0, 260)} -> ${JSON.stringify(r.result ? { message: r.result.message, trigger_counter_offensive: r.result.trigger_counter_offensive, staged: r.result.staged_pause ?? r.result.stage } : null).slice(0, 200)}`).join('\n')}`);
      say(`shooting locals: ${JSON.stringify(Object.fromEntries(Object.entries((room.state.phase_state?.shooting ?? {}) as Dict).filter(([k, v]) => /awaiting|pending|active_shooter|resolution|reactive/.test(k) && v !== null && v !== '' && v !== false && !(Array.isArray(v) && v.length === 0)))).slice(0, 1500)}`);
      say(`AI ring tail: ${await pages[A].evaluate(() => JSON.stringify((window as unknown as SeatWindow).__seat.ai.ring.slice(-8))).catch(() => '?')}`);
      say(`last result data: ${JSON.stringify((room.lastResult() as unknown as { result?: Dict }).result ?? null).slice(0, 800)}`);
      say(`fight locals: ${JSON.stringify(Object.fromEntries(Object.entries((room.state.phase_state?.fight ?? {}) as Dict).filter(([k]) => /awaiting|staged|active_fighter|counter|selecting/.test(k)))).slice(0, 1200)}`);
      dumpRoom(`stall-${ROOT}-seq${seq}`, 3);
      // the AI page's side of the stall (AI4): its replica's state and seq, this seat's open room decisions as its client
      // holds them, the AI ring (40 lines) and the seat / driver status
      const aiPage = await pages[A].evaluate(() => {
        const ai = (window as unknown as { __seat: { ai: Record<string, unknown> & { ring: string[]; replica: { seq?: number; state?: unknown; client?: { decisions?: Map<string, unknown> }; inFlight?: unknown; mismatches?: unknown[]; resyncs?: number }; driver: { state: unknown; available(): Array<{ type: string }>; deferred?: unknown[]; mem?: { driver?: unknown } } } } }).__seat.ai;
        const r = ai.replica;
        return JSON.stringify({
          replicaSeq: r.seq ?? null,
          replicaState: r.state ?? null,
          decisions: r.client?.decisions ? [...r.client.decisions.values()] : null,
          inFlight: r.inFlight ?? null,
          resyncs: r.resyncs ?? null,
          mismatches: r.mismatches ?? null,
          ring: ai.ring.slice(-40),
          driverAvailable: ai.driver.available().map((a) => a.type),
          driverDeferred: ai.driver.deferred ?? null,
          driverMem: ai.driver.mem?.driver ?? null,
          lastOutcome: ai.lastOutcome ?? null,
          pendingRederive: ai.pendingRederive ?? null,
        });
      }).catch((e: unknown) => JSON.stringify({ error: String(e) }));
      const aiFile = join(out, `ai-page-stall-${ROOT}-seq${seq}.json.gz`);
      writeFileSync(aiFile, gzipSync(aiPage));
      say(`AI page dump: ${aiFile}`);
      failures.push(`stalled at seq ${seq} (phase ${room.state.meta.phase}, R${room.state.meta.battle_round}, active P${room.state.meta.active_player}, waiting on P${room.waitingOn()}, decisions ${JSON.stringify(room.openDecisions().map((d) => [d.kind, d.player]))})`);
      break;
    }
    // the human page reloads at the first result of round 3, the room host restarts at round 4's
    const round = Number(room.state.meta?.battle_round ?? 0);
    if (reloadedAt < 0 && round >= 3) {
      reloadedAt = seq;
      say(`reloading page ${H} (the human) at seq ${seq}`);
      await pages[H].reload();
      await pages[H].waitForSelector('body[data-ready="1"]', { timeout: 120000 });
    }
    if (restartedAt < 0 && reloadedAt > 0 && round >= 4) {
      restartedAt = seq;
      say(`restarting the room host at seq ${seq} (SQLite)`);
      await host.close();
      store.close();
      await new Promise((r) => setTimeout(r, 1200));
      await shot('2-host-down');
      store = openNodeSqliteStore(dbFile);
      room = Room.restore(store, ROOM_ID, () => lockstepContext(tables, entry, rng0, IN_ACTION, HUMAN), roomOpts);
      host = new WsRoomHost({ port, rooms: (c) => (c === room.id ? room : null) });
      await host.start();
      say(`room restored at seq ${room.currentSeq}`);
    }
    // the human's turn?
    const [waiting, pending, connected, pseq] = await Promise.all(['data-waiting', 'data-pending', 'data-connected', 'data-seq'].map((n) => attr(H, n).catch(() => '')));
    if (waiting !== 'me' || pending === 'true' || connected !== 'true' || Number(pseq) !== room.currentSeq) {
      await new Promise((r) => setTimeout(r, 150));
      continue;
    }
    if (bad.seq !== room.currentSeq) {
      bad.seq = room.currentSeq;
      bad.types = [];
    }
    for (const [n, text] of await codexOnScreen()) {
      if (codexSeen.has(n)) continue;
      codexSeen.set(n, `seq ${room.currentSeq} R${room.state.meta?.battle_round} phase ${room.state.meta?.phase}: ${text}`);
      say(`codex prompt on the human page: ${n} — ${text}`);
      await shot(`codex-${n.toLowerCase().replace(/[^a-z]+/g, '-')}`, [H]);
    }
    let pick = await choose(bad.types);
    // --active: the AI policy's decision, performed through the board (a --use codex prompt on screen goes first)
    if (policy !== null && pick?.kind !== 'codex prompt') {
      const seq0 = room.currentSeq;
      // an Advance / Fall Back the human began for the AI: the AI's own staging for the rolled cap
      // (kept until the move exists: a Command Re-roll of the Advance roll may come first; dropped on a phase change)
      if (act.begun !== null && act.begunPhase !== `${room.state.meta?.battle_round}:${room.state.meta?.phase}`) act.begun = null;
      const begun = act.begun !== null && activeMoveOf(act.begun.actor_unit_id) ? act.begun : null;
      if (begun !== null) act.begun = null;
      // an open room decision of the human's: the AI's own reactive handler answers it (AIPlayer's signal handlers)
      const mine = room.openDecisions().find((x) => x.player === H && REACTIVE_KINDS.has(x.kind));
      // a Rapid Ingress the human USEd for the AI: its set-up, as the AI planned it (AIPlayer routes it right after USE)
      const riUnit = String(((room.state.phase_state?.movement as Dict | undefined)?._rapid_ingress_unit_id as string | undefined) ?? '');
      const riPlace = act.riPlace !== null && riUnit !== '' && riUnit === String(act.riPlace.unit_id ?? '') ? act.riPlace : null;
      if (riUnit === '') act.riPlace = null;
      // a when-drawn card the human's seat must answer (Beacon, A Tempting Target): the AI answers it before any other
      // step of its Command phase (AIPlayer._on_secondary_requires_interaction, inside the draw) — g70 #419
      const card = room.openDecisions().find((x) => x.player === H && x.kind === 'secondary_interaction');
      const cardAnswer = card !== undefined ? policy.secondary(room.state, room.ctx.seeds.snapshot(), card as never) : null;
      if (cardAnswer !== null && cardAnswer.actions.length > 0 && !act.cardDumped) {
        act.cardDumped = true;
        say(`secondary card answered by the policy at seq ${room.currentSeq}: ${JSON.stringify(cardAnswer.actions[0]).slice(0, 200)}`);
        dumpRoom(`card-${ROOT}-seq${room.currentSeq}`, 0, cardAnswer.actions[0] as Dict);
      }
      let d = riPlace !== null ? { actions: [riPlace], outcome: 'rapid ingress set-up' } : begun !== null ? policy.continueMove(room.state, room.ctx.seeds.snapshot(), begun) : mine !== undefined ? policy.answer(room.state, room.ctx.seeds.snapshot(), mine) : cardAnswer !== null && cardAnswer.actions.length > 0 ? cardAnswer : null;
      if (d === null || d.actions.length === 0) d = policy.decide(room.state, room.ctx.seeds.snapshot());
      act.asked += 1;
      const a0 = d.actions[0];
      const key = a0 ? `${seq0}:${String(a0.type)}:${String(a0.actor_unit_id ?? a0.unit_id ?? '')}` : '';
      const tries = act.tries.get(key) ?? 0;
      // the same step accepted again and again without the game moving on (a no-op the engine accepts): played
      // passively for the rest of the phase, reported once with the engine's view
      const sig = a0 ? `${room.state.meta?.battle_round}:${room.state.meta?.phase}:${String(a0.type)}:${String(a0.actor_unit_id ?? a0.unit_id ?? '')}` : '';
      // ... and the game did not move on since the last one: the same step type is legitimately asked again after
      // real progress (g70 #187 / #189 / #191: one ALLOCATE_SAVES per Fire Overwatch save batch, each resolving its
      // batch), so a repeat counts only when the game state (units, players, the phase's own state) is unchanged
      const fp = sig === '' ? '' : JSON.stringify([room.state.units, room.state.players, room.state.phase_state]);
      act.repeat = sig !== '' && sig === act.lastSig && fp === act.lastFp ? act.repeat + 1 : 0;
      act.lastSig = sig;
      act.lastFp = fp;
      if (act.repeat === 3 && !act.loops.has(String(a0?.type))) {
        const h = room.ctx.registry.get(Number(room.state.meta.phase)) as unknown as { availableActions?: (c: unknown, s: unknown) => unknown } | undefined;
        let av: unknown = null;
        try {
          av = h?.availableActions?.(room.ctx, structuredClone(room.state));
        } catch (e) {
          av = String(e);
        }
        act.loops.set(String(a0?.type), `seq ${seq0} R${room.state.meta?.battle_round} phase ${room.state.meta?.phase}: ${JSON.stringify(a0).slice(0, 240)}; last result ${JSON.stringify((room.lastResult() as unknown as { result?: unknown }).result ?? null).slice(0, 400)}; engine offers ${JSON.stringify(av).slice(0, 600)}`);
        say(`policy loop (accepted, no progress): ${act.loops.get(String(a0?.type))}`);
      }
      if (a0 && tries < 2 && act.repeat < 3) {
        act.tries.set(key, tries + 1);
        const rej0 = Number(await attr(H, 'data-rejections'));
        // the engine's offer the AI's action is (same type and fields): its description tells same-type buttons apart
        const hint = (() => {
          const h = room.ctx.registry.get(Number(room.state.meta.phase)) as unknown as { availableActions?: (c: unknown, s: unknown) => Array<{ [k: string]: unknown }> } | undefined;
          try {
            const offers = h?.availableActions?.(room.ctx, structuredClone(room.state)) ?? [];
            const same = offers.find((o) => o.type === a0.type && Object.entries(a0).every(([k, v]) => k.startsWith('_') || k === 'player' || !(k in o) || JSON.stringify(o[k]) === JSON.stringify(v)));
            return String(same?.description ?? '');
          } catch {
            return '';
          }
        })();
        // a codex prompt the policy takes: shown (screenshot) before the click
        for (const n of CODEX_PROMPTS) {
          if (codexSeen.has(n) || !new RegExp(n, 'i').test(`${String(a0.type).replace(/_/g, ' ')} ${hint}`)) continue;
          codexSeen.set(n, `seq ${seq0} R${room.state.meta?.battle_round} phase ${room.state.meta?.phase}: ${String(a0.type)} ${hint}`);
          // a unit's own offer shows once the unit is selected (a tap on its token, as the player does)
          const u = String(a0.actor_unit_id ?? a0.unit_id ?? '');
          if (u !== '') await tapUnit(pages[H], u).catch(() => false);
          await shot(`codex-${n.toLowerCase().replace(/[^a-z]+/g, '-')}`, [H]);
        }
        // a board step that hangs (a wait that never resolves) is reported with its action, not a silent stall
        const t0p = Date.now();
        const performing = perform(pages[H], withAutoPlacedCharacters(d), room.state as unknown as Dict, hint);
        const r = await Promise.race([
          performing,
          new Promise<never>((_, rej) => setTimeout(() => rej(new Error(`perform timed out after 30 s (${String(a0.type)})`)), 30000)),
        ]).catch(async (e: unknown) => {
          // a timed-out perform is not cancelled: it goes on pressing, dragging and releasing on the human's page. Let it
          // finish (60 s more at most) before the next step, else two steps drive the page at once (g27 seq 76 -> 87: the
          // Inceptors' late drags under the Repulsor's Shift-drag, reported as the Repulsor's move-drag gap)
          await Promise.race([performing.catch(() => undefined), new Promise((res) => setTimeout(res, 60000))]);
          return { done: false, what: String(a0.type), gap: `threw: ${String(e).split('\n')[0].slice(0, 200)}` };
        });
        // a board gap only when the engine offers the AI's action to the human now (else the policy's step is stale
        // for this state — e.g. END_FIGHT while the human's phase-end stratagem window is open — and is played passively)
        const offered = (() => {
          const h = room.ctx.registry.get(Number(room.state.meta.phase)) as unknown as { availableActions?: (c: unknown, s: unknown) => Array<{ type?: unknown }> } | undefined;
          try {
            if ((h?.availableActions?.(room.ctx, structuredClone(room.state)) ?? []).some((x) => x.type === a0.type)) return true;
            // an action the phase does not list by type but accepts (the AI's atomic SHOOT, USE_GRENADE_STRATAGEM: the
            // board reaches them through its own controls): offered when the engine validates it on this state
            const v = (h as unknown as { validate?: (c: unknown, s: unknown, x: unknown) => { valid: boolean } } | undefined)?.validate?.(room.ctx, structuredClone(room.state), { ...a0, player: H });
            return v?.valid === true;
          } catch {
            return true;
          }
        })();
        if (Date.now() - t0p > 10000) say(`slow board step (${((Date.now() - t0p) / 1000).toFixed(0)} s) at seq ${seq0}: ${String(a0.type)} -> ${r.what}`);
        // the Rapid Ingress set-up the board cannot express (its reinforcement placement is one fixed formation, no
        // rotation and no per-model placement as Godot's DeploymentController has — cf_g01 seq 349: no legal spot for it
        // anywhere): after USE the engine takes no decline and the room keeps waiting on the human, so playing passively
        // would stall. The AI's own set-up goes through the human page's client (counted as assisted) and the board gap is
        // reported (dump + screenshot)
        if (!r.done && riPlace !== null && a0 === riPlace) {
          const kind = 'rapid-ingress-placement';
          if (!act.gaps.has(kind)) {
            act.gaps.set(kind, `${kind}: ${r.gap ?? r.what} — repro: --bundle ${BUNDLE} --root ${ROOT} --human ${H} --active, seq ${seq0} R${room.state.meta?.battle_round} phase ${room.state.meta?.phase}; AI action ${JSON.stringify(a0).slice(0, 300)}`);
            say(`board gap: ${act.gaps.get(kind)}`);
            await shot(`gap-${kind}`, [H]);
            dumpRoom(`gap-${ROOT}-${kind}-seq${seq0}`, 0, a0 as Dict);
          }
          const rej0a = await pages[H].evaluate(() => (window as unknown as HumanWindow).__human.link.client.rejections.length);
          // never send null positions (Z2 / coordinator, g70 seq 439: the policy's PLACE_RAPID_INGRESS_REINFORCEMENT had all
          // six model_positions null — AI4-RI-PLACE — the room accepted it with no progress and the runner looped): set the
          // unit up through the board instead — the legal spot nearest the board centre by the board's own whole-unit
          // verdict, placed with BoardUI.placeAt and confirmed (still assisted: not a pointer set-up)
          const ps = ((a0 as Dict).model_positions ?? []) as unknown[];
          const nullPositions = ps.length === 0 || ps.some((q) => q === null || typeof q !== 'object');
          if (!nullPositions) {
            await pages[H].evaluate((a: unknown) => void (window as unknown as HumanWindow).__human.link.client.submit(a), a0 as unknown);
            await pages[H].waitForFunction((b: { seq: number; rej: number }) => { const n = document.getElementById('net')!; return Number(n.dataset.seq) > b.seq || Number(n.dataset.rejections) > b.rej; }, { seq: seq0, rej: rej0a }, { timeout: 5000 }).catch(() => undefined);
          }
          // null positions, or the AI's own set-up refused (cf_g01 seq 253: out of coherency — the room then kept waiting
          // on the human's rapid_ingress decision): the board's own set-up below
          if (nullPositions || room.currentSeq <= seq0) {
            await pages[H].locator('#place-rapid-ingress').first().click({ timeout: 2000 }).catch(() => undefined);
            const how = await pages[H].evaluate(() => {
              const ui = (window as unknown as { __human: { ui: { placementVerdict(x: number, y: number): { valid: boolean }; placeAt?(x: number, y: number): { valid: boolean; reason?: string }; confirmDeploy?(): { valid: boolean; reason?: string }; deployDraft?: unknown } } }).__human.ui;
              const pts: Array<[number, number, number]> = [];
              for (let x = 60; x <= 1700; x += 40) for (let y = 60; y <= 2340; y += 40) pts.push([x, y, Math.hypot(x - 880, y - 1200)]);
              pts.sort((p, q) => p[2] - q[2]);
              for (const [x, y] of pts) {
                let ok = false;
                try {
                  ok = ui.placementVerdict(x, y).valid;
                } catch {
                  // a spot the preview cannot judge
                }
                if (!ok || !ui.placeAt) continue;
                const v = ui.placeAt(x, y);
                if (!v.valid) continue;
                const c = ui.deployDraft && ui.confirmDeploy ? ui.confirmDeploy() : v;
                return `placeAt (${x}, ${y}): ${c.valid ? 'confirmed' : `refused: ${String(c.reason ?? '')}`}`;
              }
              return 'no legal spot on the board';
            }).catch((e: unknown) => `threw: ${String(e).slice(0, 200)}`);
            say(`Rapid Ingress set-up ${nullPositions ? 'with null AI positions' : 'after the AI\'s own set-up was refused'} at seq ${seq0} (${String(a0.unit_id ?? '')}): ${how}`);
          }
          await pages[H].waitForFunction((b: { seq: number; rej: number }) => { const n = document.getElementById('net')!; return Number(n.dataset.seq) > b.seq || Number(n.dataset.rejections) > b.rej; }, { seq: seq0, rej: rej0a }, { timeout: 5000 }).catch(() => undefined);
          stats.assisted += 1;
          stats.trace.push(`#${seq0} assisted ${String(a0.type)} ${String(a0.unit_id ?? '')} (board gap: ${kind})`);
          if (room.currentSeq > seq0) {
            act.riPlace = null;
            continue;
          }
          say(`assisted Rapid Ingress set-up refused at seq ${seq0}: ${await pages[H].evaluate(() => JSON.stringify((window as unknown as HumanWindow).__human.link.client.rejections.at(-1) ?? null)).catch(() => '?')}`);
          act.riPlace = null;
        }
        if (r.gap !== undefined && !offered) {
          act.stale += 1;
          if (act.stale <= 5) say(`policy step not offered by the engine at seq ${seq0} (played passively): ${r.gap}`);
        } else if (r.gap !== undefined) {
          const kind = r.gap.split(':')[0];
          if (!act.gaps.has(kind)) {
            act.gaps.set(kind, `${r.gap} — repro: --bundle ${BUNDLE} --root ${ROOT} --human ${H} --active, seq ${seq0} R${room.state.meta?.battle_round} phase ${room.state.meta?.phase}; AI action ${JSON.stringify({ ...a0, _ai_assignment: undefined, _ai_model_destinations: undefined }).slice(0, 300)}`);
            say(`board gap: ${act.gaps.get(kind)}`);
            await shot(`gap-${kind.replace(/[^a-z]+/gi, '-').toLowerCase()}`, [H]);
            // the state the board was shown (the room's at seq0, rebuilt and hash-checked), with the open decisions
            dumpRoom(`gap-${ROOT}-${kind.replace(/[^a-z]+/gi, '-').toLowerCase()}-seq${seq0}`, 0, a0 as Dict);
          }
        }
        if (r.done) {
          await pages[H].waitForFunction((b: { seq: number; rej: number }) => { const n = document.getElementById('net')!; return Number(n.dataset.seq) > b.seq || Number(n.dataset.rejections) > b.rej; }, { seq: seq0, rej: rej0 }, { timeout: 5000 }).catch(() => undefined);
          if (room.currentSeq > seq0) {
            act.performed += 1;
            act.byType[String(a0.type)] = (act.byType[String(a0.type)] ?? 0) + 1;
            stats.clicks += 1;
            if (String(a0.type) === 'USE_RAPID_INGRESS') act.riPlace = (d.actions.find((x) => x.type === 'PLACE_RAPID_INGRESS_REINFORCEMENT') as typeof act.riPlace) ?? null;
            if (/^BEGIN_(ADVANCE|FALL_BACK)$/.test(String(a0.type))) {
              act.begun = a0 as { [k: string]: unknown; actor_unit_id?: unknown };
              act.begunPhase = `${room.state.meta?.battle_round}:${room.state.meta?.phase}`;
            }
            stats.trace.push(`#${seq0} active ${r.what}`);
            if (stats.trace.length > 40) stats.trace.shift();
            for (const n of CODEX_PROMPTS) if (new RegExp(n, 'i').test(`${String(a0.type).replace(/_/g, ' ')} ${hint}`) && !codexUsed.has(n)) codexUsed.set(n, `seq ${seq0}: active ${r.what}`);
            continue;
          }
          act.noEffect += 1;
          if (act.noEffect <= 5) say(`active step had no effect at seq ${seq0}: ${r.what} (AI: ${JSON.stringify(a0).slice(0, 200)}); refusal ${await pages[H].evaluate(() => JSON.stringify((window as unknown as HumanWindow).__human.link.client.rejections.at(-1) ?? null)).catch(() => '?')}`);
        }
        pick = await choose(bad.types);
      }
    }
    if (pick === null && (await selectOwnUnits(bad.types))) pick = await choose(bad.types);
    if (pick !== null && /^(CANCEL_|UNDO|RESET_|UNDECLARE_|DESELECT)/.test(pick.label) && (await selectOwnUnits(bad.types))) {
      const fwd = await choose(bad.types);
      if (fwd !== null && !/^(CANCEL_|UNDO|RESET_|UNDECLARE_|DESELECT)/.test(fwd.label)) pick = fwd;
    }
    if (pick === null) {
      // nothing on screen fits: the engine's first legal action for P2, through the board session (counted)
      const done = await pages[H].evaluate(() => {
        const h = (window as unknown as HumanWindow).__human;
        const av = h.ui.availableActions?.() ?? null;
        void av;
        return false;
      });
      if (!done) {
        await new Promise((r) => setTimeout(r, 300));
        continue;
      }
      stats.assisted += 1;
      continue;
    }
    if (/CANCEL_/.test(pick.label) && !stats.trace.some((t) => t.startsWith('DUMP'))) {
      const dump = await pages[H].evaluate(() => JSON.stringify([...document.querySelectorAll('button, [data-ui]')].filter((b) => (b as HTMLElement).offsetParent !== null).map((b) => `${(b as HTMLElement).closest('[id]')?.id ?? ''}>${(b as HTMLElement).dataset.ui ?? ''}/${(b as HTMLElement).dataset.actionType ?? ''}${(b as HTMLButtonElement).disabled ? '(disabled)' : ''}: ${b.textContent?.trim().slice(0, 50)}`))).catch((e: unknown) => String(e));
      stats.trace.push('DUMP');
      say(`controls when only a cancel fits (seq ${room.currentSeq}): ${dump}`);
      const flow = await pages[H].evaluate(() => JSON.stringify({ fight: (window as unknown as HumanWindow).__human.session.state.phase_state?.fight ? Object.fromEntries(Object.entries((window as unknown as HumanWindow).__human.session.state.phase_state?.fight ?? {}).filter(([k, v]) => /select|active|pile|stage|pending|awaiting|current/i.test(k) && v !== null && v !== '' && !(Array.isArray(v) && v.length === 0))) : null })).catch((e: unknown) => String(e));
      say(`fight state: ${flow.slice(0, 1500)}`);
    }
    if (pick.kind === 'fight: attack' && stats.trace.filter((t) => t.includes('fight: attack')).length === 2 && !stats.trace.includes('DUMP2')) {
      stats.trace.push('DUMP2');
      const dump = await pages[H].evaluate(() => JSON.stringify([...document.querySelectorAll('button')].filter((b) => (b as HTMLElement).offsetParent !== null).map((b) => `${(b as HTMLElement).closest('[id]')?.id ?? ''}>${(b as HTMLElement).dataset.ui ?? ''}/${(b as HTMLElement).dataset.actionType ?? ''}${(b as HTMLButtonElement).disabled ? '(disabled)' : ''}: ${b.textContent?.trim().slice(0, 40)}`))).catch((e: unknown) => String(e));
      const h = room.ctx.registry.get(Number(room.state.meta.phase)) as unknown as { availableActions?: (c: unknown, s: unknown) => unknown } | undefined;
      say(`repeat attack at seq ${room.currentSeq}: controls ${dump}; engine offers ${JSON.stringify(h?.availableActions?.(room.ctx, structuredClone(room.state))).slice(0, 1200)}; fight ${JSON.stringify(room.state.phase_state?.fight?.confirmed_attacks ?? null).slice(0, 300)} pending ${JSON.stringify(room.state.phase_state?.fight?.pending_attacks ?? null).slice(0, 300)}`);
    }
    if (!promptShot && pick.kind === 'room decision') {
      promptShot = true;
      await shot('1-human-prompt', [H]);
    }
    const before = { seq: room.currentSeq, rej: Number(await attr(H, 'data-rejections')) };
    // the board re-renders on every message: a marked button can be gone before the click (pick again)
    const clickErr = await pages[H].click(pick.sel, { timeout: 2000 }).then(() => null, (e: unknown) => String(e));
    if (clickErr !== null) {
      stats.clickFails += 1;
      if (stats.clickFails <= 3) say(`click on ${pick.kind} ${pick.label} failed: ${clickErr.split('\n').slice(0, 6).join(' | ').slice(0, 600)}`);
      continue;
    }
    stats.clicks += 1;
    if (pick.kind === 'codex prompt') for (const n of CODEX_PROMPTS) if (new RegExp(n, 'i').test(pick.label) && !codexUsed.has(n)) codexUsed.set(n, `seq ${room.currentSeq}: ${pick.label}`);
    stats.trace.push(`#${room.currentSeq} ${pick.kind} ${pick.label}`);
    if (stats.trace.length > 40) stats.trace.shift();
    stats.byKind[pick.kind] = (stats.byKind[pick.kind] ?? 0) + 1;
    await pages[H].waitForFunction((b: { seq: number; rej: number }) => { const n = document.getElementById('net')!; return Number(n.dataset.seq) > b.seq || Number(n.dataset.rejections) > b.rej; }, before, { timeout: 5000 }).catch(() => undefined);
    if (Number(await attr(H, 'data-rejections')) > before.rej || room.currentSeq === before.seq) {
      stats.refused += 1;
      bad.types.push(pick.label.split(':')[0]);
      const rej = await pages[H].evaluate(() => JSON.stringify((window as unknown as HumanWindow).__human.link.client.rejections.at(-1) ?? null)).catch(() => '?');
      say(`human click refused/no effect at seq ${before.seq}: ${pick.label} -> ${rej}`);
    }
  }
  say(`human clicks: ${stats.clicks} (${JSON.stringify(stats.byKind)}), refused ${stats.refused}, assisted ${stats.assisted}`);
  // the codex prompts: reported (a game only reaches the ones its armies, mission and dice lead to)
  for (const n of CODEX_PROMPTS) say(`codex prompt ${n}: ${codexSeen.has(n) ? `seen (${codexSeen.get(n)})` : 'not seen'}; ${codexUsed.has(n) ? `used (${codexUsed.get(n)})` : 'not used'}`);
  if (ACTIVE) {
    say(`active human: ${act.asked} decisions asked, ${act.performed} performed through the board (${JSON.stringify(act.byType)}), ${act.noEffect} without effect, ${act.stale} not offered by the engine (played passively)`);
    for (const [k, g] of act.gaps) say(`board gap [${k}]: ${g}`);
    for (const [k, g] of act.loops) say(`policy loop [${k}]: ${g}`);
    check(act.performed > 0, `the active human performed AI-policy decisions through the board (${act.performed})`);
  }
  if (USE !== '') check(codexUsed.size > 0, `the human used a codex prompt matching /${USE}/ (${[...codexUsed.keys()].join(', ') || 'none'})`);
  check(reloadedAt > 0, `page ${H} (human) reloaded mid-game (seq ${reloadedAt})`);
  check(restartedAt > 0, `room host restarted from SQLite mid-game (seq ${restartedAt})`);
  check(room.state.meta?.game_ended === true, `game end reached: round ${room.state.meta?.battle_round}, winner P${room.state.meta?.winner}, ${room.currentSeq} results`);
  check(stats.clicks > 20 && stats.assisted === 0, `the human seat was played by clicking the board's buttons only (${stats.clicks} clicks, ${stats.assisted} assisted)`);
  const want = { seq: String(room.currentSeq), hash: String(computeStateHash(room.state as never)) };
  for (const s of [1, 2]) {
    await pages[s].waitForFunction((w: { seq: string; hash: string }) => { const n = document.getElementById('net')!; return n.dataset.seq === w.seq && n.dataset.hash === w.hash; }, want, { timeout: 20000 }).catch(() => undefined);
    const [seq, hash, desyncs, ended] = await Promise.all(['data-seq', 'data-hash', 'data-desyncs', 'data-ended'].map((n) => attr(s, n)));
    check(seq === want.seq && hash === want.hash, `page ${s}: final #${seq} hash ${hash} = room #${want.seq} ${want.hash}`);
    check(desyncs === '0', `page ${s}: 0 desyncs`);
    check(ended === 'true', `page ${s} shows the game over`);
  }
  const ai = await pages[A].evaluate(() => JSON.stringify({ resyncs: (window as unknown as SeatWindow).__seat.ai.replica.resyncs, mismatches: (window as unknown as SeatWindow).__seat.ai.replica.mismatches.slice(0, 4) }));
  say(`AI page replica: ${ai}; room hashes ${JSON.stringify(stateHashes(room.state))}`);
  await new Promise((r) => setTimeout(r, 600));
  await shot('3-final');
  finalCheck = true;
} finally {
  await browser.close();
  for (const s of servers) await s.close();
  await host.close();
  store.close();
  rmSync(dir, { recursive: true, force: true });
}
say(`screenshots: ${out}`);
if (failures.length || !finalCheck) {
  say(`FAILED:\n- ${failures.join('\n- ')}`);
  process.exitCode = 1;
}
process.exit(process.exitCode ?? 0);
