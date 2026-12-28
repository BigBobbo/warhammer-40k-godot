// The 11e FIGHT phase in the game app, end to end, as a player plays it (Playwright, Chromium desktop
// and iPhone 13): hot-seat Orks vs Adeptus Custodes games resumed from the main menu, then every step
// clicked / tapped on the board (@w40k/board BoardUI) and the @w40k/ui-kit prompt panels:
//   fight order (SELECT_FIGHTER by tapping a unit + its button), Fights First, Counter-Offensive,
//   the 11e Pile In step (a pile-in drag + Confirm move), the attack dialog (weapon -> target,
//   Confirm), Roll dice / wounds / saves, Epic Challenge, the Consolidate step, Deadly Demise, and
//   every Orks / Custodes fight-phase stratagem and windowed ability the engine was proved on against
//   Godot (offer visible -> used from its prompt, a variant / secondary choice from the prompt ->
//   the effect: CP spent, flag, dice). Each step's effect is screenshotted (deviceScaleFactor 2) into
//   web/test-results/game-fight/<device>/NN-<step>.png and checked against the engine state (the room's
//   recorded action, CP, flags) as a secondary check.
//
// SET-UP (data only, not under test): each case's board is the Godot oracle's
// (export_fight_{orks,custodes}_goldens.gd / test/fight-{orks,custodes}-godot-goldens.test.ts): its
// fixture save (40k/tests/saves), stratagem usage reset, 6 CP each, the COMMAND entry, then the case's
// prep (detachment, unit placement in engagement, flags, wounds, keywords, abilities, enhancements, CP)
// written as one room system result, then the FIGHT entry (a room system result, as the game-test
// host's transition_to_phase). That room is built in Node with @w40k/net's Room + KvRoomStore (the
// app's own hot-seat room settings and engine context), stored in the page's localStorage with its
// lobby record, and the player opens it from the main menu's Resume list (a real click). Every player
// action after that is a real click / tap (touch events on the phone). The few cases with no golden
// (Deadly Demise, the Sweeping Advance escape) use the same prep format, stated in their spec.
//
// A step the player cannot do through the UI is logged BLOCKED (reason + owner) and, only so the run
// can go on, answered by the harness outside the UI (logged as a BYPASS, never counted as a pass):
// today the defender's saves in hot-seat (the 'saves' room decision has no prompt and the board offers
// APPLY_MELEE_SAVES only to the active player: board flows.ts seatActions).
//
//   node apps/game/e2e/fight.ts [--device desktop|phone] [--only <id,id>] [--list]   (from web/; SKIP_BUILD=1 reuses the build)
/* eslint-disable @typescript-eslint/no-explicit-any -- Playwright page callbacks, golden JSON and in-page state are untyped JSON */
import { pinned } from '@w40k/ui-kit/testing';
import { pressEndPhase } from './end-phase.ts';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { loadSave, Phase } from '@w40k/engine/state';
import { nodeGzipCodec } from '@w40k/engine/state/node';
import { createEngineContext, stampTokenLoadouts } from '@w40k/engine/engine-context';
import { nodeEngineData } from '@w40k/engine/replay/node-data';
import { SeedSource } from '@w40k/engine/rng';
import { applyStateChanges, bumpStateEpoch } from '@w40k/engine/core';
import { loadAllFactionStratagemsDiffs } from '@w40k/engine/stratagems';
import { KvRoomStore, Room } from '@w40k/net';
import { applyRoomSystemWrites, transitionRoomToPhase } from '@w40k/game-test/room-host';
import { saveGame } from '../src/core/lobby.ts';

type Page = any;
type Obj = { [k: string]: any };
const here = fileURLToPath(new URL('.', import.meta.url));
const app = resolve(here, '..');
const web = resolve(app, '../..');
const repo = resolve(web, '..');
const OUT = join(web, 'test-results', 'game-fight');
const arg = (name: string, def: string): string => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && i + 1 < process.argv.length ? process.argv[i + 1] : def;
};
const t0 = Date.now();
const say = (s: string): void => void process.stdout.write(`[${((Date.now() - t0) / 1000).toFixed(1)}s] ${s}\n`);
const VERBOSE = process.env.VERBOSE === '1';

// ═══ data-only preparation (Node): the oracle's per-case prep, as a resumable hot-seat Room ═══
type Fam = 'orks' | 'custodes';
const PX = 40.0;
const GOLDENS: { [fam: string]: Obj } = {};
function golden(fam: Fam): Obj {
  GOLDENS[fam] ??= JSON.parse(new TextDecoder().decode(gunzipSync(readFileSync(join(web, `packages/engine/test/fixtures/godot-fight-${fam}-goldens.json.gz`)))));
  return GOLDENS[fam];
}
let DATA: Obj | null = null;
function data(): Obj {
  DATA ??= { ...nodeEngineData(), armyTables: JSON.parse(readFileSync(join(web, 'packages/engine/src/data/generated/army-40kdc.json'), 'utf8')) };
  return DATA;
}
/** The app's hot-seat engine context (apps/game/src/ui/play.ts contextFor). */
const ctxFor = (st: Obj, seed: number): any => createEngineContext(data() as never, { initialState: st as never }, { seeds: new SeedSource({ testModeSeed: BigInt(seed), counter: 0 }), seats: { isAi: () => false, networked: false } } as never);

function placeModels(s: Obj, uid: string, spec: Obj, fromAware: boolean): void {
  const models: Obj[] = s.units[uid].models ?? [];
  const from = fromAware ? Number(spec.from ?? 0) : 0;
  const n = spec.n ?? models.length;
  for (let i = from; i < models.length; i++) {
    const k = i - from;
    if (k < n) models[i].position = { x: (Number(spec.x) + k * Number(spec.dx ?? 1.0)) * PX, y: (Number(spec.y) + k * Number(spec.dy ?? 0.0)) * PX };
  }
}

/** export_fight_{orks,custodes}_goldens.gd _apply_prep: the same data-only writes, in the same order. */
function applyPrep(ctx: any, s: Obj, prep: Obj, fam: Fam): void {
  if (fam === 'custodes' && prep.active_player !== undefined) s.meta.active_player = Number(prep.active_player);
  for (const [p, det] of Object.entries<string>(prep.detachments ?? {})) {
    s.factions[p].detachment = det;
    applyStateChanges(s, loadAllFactionStratagemsDiffs(ctx, s as never));
  }
  if (fam === 'custodes') for (const [p, cp] of Object.entries<number>(prep.cp ?? {})) s.players[p].cp = cp;
  for (const [uid, spec] of Object.entries<Obj>(prep.place ?? {})) placeModels(s, uid, spec, fam === 'orks');
  for (const [uid, spec] of Object.entries<Obj>(prep.place2 ?? {})) placeModels(s, uid, spec, true);
  for (const [uid, pl] of Object.entries<number[][]>(prep.positions ?? {})) {
    const models: Obj[] = s.units[uid].models ?? [];
    for (let i = 0; i < Math.min(pl.length, models.length); i++) models[i].position = { x: Number(pl[i][0]) * PX, y: Number(pl[i][1]) * PX };
  }
  for (const [uid, f] of Object.entries<Obj>(prep.flags ?? {})) s.units[uid].flags = Object.assign(s.units[uid].flags ?? {}, structuredClone(f));
  for (const [uid, n] of Object.entries<number>(prep.alive ?? {})) (s.units[uid].models as Obj[]).forEach((m, i) => { if (i >= n) { m.alive = false; m.current_wounds = 0; } });
  for (const [uid, w] of Object.entries<number>(prep.wounds ?? {})) for (const m of s.units[uid].models as Obj[]) if (m.alive !== false) m.current_wounds = w;
  for (const [uid, kws] of Object.entries<string[]>(prep.keywords ?? {})) {
    const kl: string[] = s.units[uid].meta.keywords ?? [];
    for (const k of kws) if (!kl.includes(k)) kl.push(k);
    s.units[uid].meta.keywords = kl;
  }
  for (const [uid, names] of Object.entries<string[]>(prep.abilities ?? {})) s.units[uid].meta.abilities = [...(s.units[uid].meta.abilities ?? []), ...names.map((name) => ({ name, type: 'Datasheet', description: '' }))];
  for (const [uid, names] of Object.entries<string[]>(prep.enhancements ?? {})) s.units[uid].meta.enhancements = [...(s.units[uid].meta.enhancements ?? []), ...names];
  for (const [uid, ws] of Object.entries<Obj[]>(prep.weapons_add ?? {})) s.units[uid].meta.weapons = [...(s.units[uid].meta.weapons ?? []), ...structuredClone(ws)];
  if (fam === 'orks') for (const [p, cp] of Object.entries<number>(prep.cp ?? {})) s.players[p].cp = cp;
  if (fam === 'orks' && prep.active_player !== undefined) s.meta.active_player = Number(prep.active_player);
  bumpStateEpoch(s as never);
}

interface Prepped { roomId: string; entries: Array<[string, string]>; label: string }

/** A case's game (fixture, usage reset, 6 CP each, COMMAND entry, its prep, the FIGHT entry) as a stored hot-seat room. */
function prepRoom(spec: Spec): Prepped {
  const g = spec.golden ? (golden(spec.fam).cases as Obj[]).find((x) => x.name === spec.golden) : null;
  if (spec.golden && !g) throw new Error(`no ${spec.fam} golden case ${spec.golden}`);
  const fixture = spec.fixture ?? String(g!.fixture);
  const seed = spec.seed ?? Number(g!.test_seed);
  const prep = { ...(g?.prep ?? {}), ...(spec.prep ?? {}) };
  const loaded = loadSave(readFileSync(join(repo, `40k/tests/saves/${fixture}.w40ksave`)), { codec: nodeGzipCodec }) as any;
  if (!loaded.ok) throw new Error(`fixture ${fixture}: ${loaded.error}`);
  const st = loaded.state as Obj;
  st.stratagem_manager = { ...(st.stratagem_manager ?? {}), usage_history: { '1': [], '2': [] }, active_effects: [] };
  st.players['1'].cp = 6;
  st.players['2'].cp = 6;
  st.meta.phase = Phase.COMMAND;
  if (spec.fixed?.length) st.meta.rules_profile = { fixed: [...spec.fixed].sort() };
  // keepProfile: the loaded state's own profile, on the room's context from the start (a room checks the two agree)
  const kept = spec.stateFrom && spec.keepProfile ? (JSON.parse(gunzipSync(readFileSync(join(web, spec.stateFrom))).toString('utf8')).state as Obj).meta?.rules_profile : undefined;
  if (kept) st.meta.rules_profile = kept;
  const mem = new Map<string, string>();
  const kv = { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v), removeItem: (k: string) => void mem.delete(k) };
  const roomId = `fe2e-${spec.id}-${Date.now().toString(36)}`;
  const label = `fight e2e · ${spec.id}`;
  const cfg = { mode: 'hotseat', label, seed, aiSeed: seed + 1, inActionSeed: seed + 2 };
  const loadout = data().loadout;
  const room = Room.create({ room: roomId, ctx: ctxFor(st, seed), state: st as never, tokens: { '1': 'local-1', '2': 'local-2' }, store: new KvRoomStore(kv), config: cfg, localEffect: (s: any) => void stampTokenLoadouts(s, loadout), rngSeeds: 'none', shareRng: true, snapshotEvery: 25, keepResults: 400 } as never);
  const started = room.start();
  if (!started.ok) throw new Error(`START_GAME: ${JSON.stringify(started)}`);
  // the prep as one system result: computed on a copy, written as whole-subtree sets
  let after = structuredClone(room.state) as Obj;
  let thenSubmit: { seat: number; action: Obj } | null = null;
  if (spec.stateFrom) {
    after = JSON.parse(gunzipSync(readFileSync(join(web, spec.stateFrom))).toString('utf8')).state as Obj;
    thenSubmit = spec.stateEdit?.(after) ?? null;
    if (spec.fixed?.length) after.meta.rules_profile = { fixed: [...spec.fixed].sort() };
    else if (!spec.keepProfile) delete after.meta.rules_profile;
  } else applyPrep(ctxFor(after, seed), after, prep, spec.fam);
  const before = room.state as Obj;
  const changes: Array<{ op: string; path: string; value: unknown }> = [];
  // a whole state (stateFrom): every top-level key replaced, the room's other keys removed
  if (spec.stateFrom) for (const k of Object.keys(before)) if (!(k in after)) changes.push({ op: 'remove', path: k, value: undefined });
  for (const k of Object.keys(after)) {
    if (JSON.stringify(after[k]) === JSON.stringify(before[k])) continue;
    if (spec.stateFrom) changes.push({ op: 'set', path: k, value: after[k] });
    else if (after[k] && typeof after[k] === 'object' && !Array.isArray(after[k]) && ['units', 'players', 'factions', 'meta'].includes(k)) {
      for (const k2 of Object.keys(after[k])) if (JSON.stringify(after[k][k2]) !== JSON.stringify(before[k]?.[k2])) changes.push({ op: 'set', path: `${k}.${k2}`, value: after[k][k2] });
    } else changes.push({ op: 'set', path: k, value: after[k] });
  }
  applyRoomSystemWrites(room as never, `fight-e2e prep ${spec.id}`, changes as never);
  if (!spec.stateFrom) transitionRoomToPhase(room as never, Phase.FIGHT);
  if (thenSubmit) {
    const out = (room as any).submit(thenSubmit.seat, thenSubmit.action) as Obj;
    if (!out.ok) throw new Error(`${spec.id}: P${thenSubmit.seat} ${String(thenSubmit.action.type)} refused: ${JSON.stringify(out).slice(0, 300)}`);
  }
  saveGame(kv, { roomId, role: 'host', seat: 1, token: 'local-1', code: '', label, createdAt: Date.now(), updatedAt: Date.now(), lastSeq: room.currentSeq });
  return { roomId, entries: [...mem.entries()], label };
}

/**
 * Y1's cf_g01 seq-604 state one step earlier: Stormboyz Beta (P2, never fought, eligible earlier) not yet consolidated
 * (its models backed 2.5" off the nearest enemy model), P2 consolidating; P2 then makes that consolidation into
 * engagement, the step passes to P1 and the sequencer sees Stormboyz Beta as eligible (12.08 "forced fights pending").
 */
function seq604BeforeStormboyz(st: Obj): { seat: number; action: Obj } {
  const SB = 'U_STORMBOYZ_B';
  const f = st.phase_state.fight;
  delete f.units_that_consolidated_11e[SB];
  f.consolidation_done_players_11e = {};
  f.consolidating_player_11e = 2;
  f.current_selecting_player = 2;
  const enemies = Object.values<Obj>(st.units).filter((u) => u.owner === 1).flatMap((u) => (u.models as Obj[]).filter((m) => m.alive !== false && m.position));
  const movements: Obj = {};
  for (const m of st.units[SB].models as Obj[]) {
    if (m.alive === false || !m.position) continue;
    const p = { x: Number(m.position.x), y: Number(m.position.y) };
    let best: Obj | null = null;
    for (const e of enemies) { const d = Math.hypot(e.position.x - p.x, e.position.y - p.y); if (!best || d < best.d) best = { d, x: e.position.x, y: e.position.y }; }
    movements[String(m.id)] = { x: p.x, y: p.y };
    m.position = { x: p.x - ((best!.x - p.x) / best!.d) * 2.5 * PX, y: p.y - ((best!.y - p.y) / best!.d) * 2.5 * PX };
  }
  return { seat: 2, action: { type: 'CONSOLIDATE', unit_id: SB, player: 2, movements } };
}

/**
 * Y1's net human-game cf_g01 (phone, rules profile fixed) at #770, one step back: P2 consolidating, Warbikers C (one
 * Warbiker left, a 75 mm oval) not yet consolidated. The AI's consolidation moves it 2.9" to a spot 0.6" from a Custodian
 * Guard behind a wall; the board's base-contact snap pulled the drop into the wall, the drag was let go where it started,
 * and that no-move drop went out as the unit's CONSOLIDATE.
 */
function cf769BeforeWarbikersC(st: Obj): null {
  delete st.phase_state.fight.units_that_consolidated_11e.U_WARBIKERS_C;
  return null;
}
const CF769 = 'packages/engine/test/fixtures/y1-cf_g01-consolidate-seq769.json.gz';

// ═══ the cases ═══
/** What a case uses through the UI and how its effect is checked. */
interface Use {
  /** USE_WINDOW_STRATAGEM (a window prompt), USE_STRATAGEM (the Stratagems panel), USE_COUNTER_OFFENSIVE / USE_EPIC_CHALLENGE (their prompts). */
  type: 'window' | 'panel' | 'counter' | 'epic';
  sid?: string;
  window?: string;
  target?: string;
  /** context.variant_id / secondary_id the prompt's choice must send. */
  variant?: string;
  secondary?: string;
}
interface Spec {
  id: string;
  row: string;
  fam: Fam;
  golden?: string;
  fixture?: string;
  /** A whole state (`{ state }`, json.gz under web/) written over the room instead of the FIGHT entry (a mid-phase position). */
  stateFrom?: string;
  /** stateFrom only: edit the loaded state, and name an action a seat then submits to the room (the case's real step). */
  stateEdit?: (st: Obj) => { seat: number; action: Obj } | null;
  seed?: number;
  prep?: Obj;
  setupNote?: string;
  use?: Use;
  /** The effect check after the use (the room's state). */
  effect?: (st: Obj, use: Obj) => [boolean, string];
  /** Keep playing after the use until the next attack / save dice are rolled (the effect screenshot). */
  dice?: 'attack' | 'save' | 'none';
  /** Flows: the core steps (pile-in / consolidation drags, selection, dialog, dice), Deadly Demise, the escape moves. */
  flow?: 'core' | 'deadly_demise' | 'sweeping' | 'end_fight_check' | 'pivot_cap' | 'one_model_consolidate' | 'slide_press';
  /** stateFrom only: keep the loaded state's own rules profile (meta.rules_profile) instead of `fixed`. */
  keepProfile?: boolean;
  /** Godot ran the use after a refused choice-less try: the choice (variant / secondary) is required. */
  needsChoice?: boolean;
  /** Any target of the offer will do (reactive cards: whichever unit the enemy attacks). */
  anyTarget?: boolean;
  /** Copied Godot defects this game plays fixed (meta.rules_profile, written before the room and its ctx are built). */
  fixed?: string[];
}

function goldenUse(fam: Fam, name: string): Use {
  const c = (golden(fam).cases as Obj[]).find((x) => x.name === name)!;
  const st = (c.steps as Obj[]).find((s) => /^USE_/.test(String(s.action.type)) && s.success);
  if (!st) throw new Error(`${name}: no successful USE in the golden`);
  const a = st.action;
  const type = a.type === 'USE_WINDOW_STRATAGEM' ? 'window' : a.type === 'USE_STRATAGEM' ? 'panel' : a.type === 'USE_COUNTER_OFFENSIVE' ? 'counter' : 'epic';
  return { type, sid: a.stratagem_id, window: a.window_id, target: a.target_unit_id ?? a.unit_id, variant: a.context?.variant_id, secondary: a.context?.secondary_id };
}
type Eff = (st: Obj, u: Obj) => [boolean, string];
const flag = (uid: string, f: string, v?: unknown): Eff => (st) => {
  const got = st.units?.[uid]?.flags?.[f];
  const ok = v === undefined ? got !== undefined && got !== false && got !== null : JSON.stringify(got) === JSON.stringify(v);
  return [ok, `${uid}.flags.${f} = ${JSON.stringify(got)}`];
};
const anyFlag = (uid: string, re: RegExp): Eff => (st) => {
  const ks = Object.keys(st.units?.[uid]?.flags ?? {}).filter((k) => re.test(k));
  return [ks.length > 0, `${uid} flags ${ks.map((k) => `${k}=${JSON.stringify(st.units[uid].flags[k])}`).join(', ') || `none matching ${re}`}`];
};
const tFlag = (re: RegExp): Eff => (st, u) => anyFlag(String(u.target_unit_id ?? u.unit_id), re)(st, u);
const effectActive = (re: RegExp): Eff => (st) => {
  const e = ((st.stratagem_manager?.active_effects ?? []) as Obj[]).filter((x) => re.test(JSON.stringify(x)));
  return [e.length > 0, `active_effects ${e.map((x) => JSON.stringify(x).slice(0, 120)).join(' | ') || `none matching ${re}`}`];
};
const either = (...fs: Eff[]): Eff => (st, u) => {
  const r = fs.map((f) => f(st, u));
  return [r.some((x) => x[0]), r.map((x) => x[1]).join(' ; ')];
};
const moved = (uid: string): Eff => (st) => {
  const u = st.units?.[uid];
  return [Number(u?.status) !== 2 || Object.keys(u?.flags ?? {}).some((k) => /reserve/.test(k)), `${uid} status ${u?.status} flags ${Object.keys(u?.flags ?? {}).filter((k) => /reserve|ab_|reposition/.test(k)).join(',') || '-'}`];
};

function specs(): Spec[] {
  const O = (id: string, row: string, g: string, effect?: Eff, extra: Partial<Spec> = {}): Spec => ({ id, row, fam: 'orks', golden: g, use: goldenUse('orks', g), effect, dice: 'attack', ...extra });
  const C = (id: string, row: string, g: string, effect?: Eff, extra: Partial<Spec> = {}): Spec => ({ id, row, fam: 'custodes', golden: g, use: goldenUse('custodes', g), effect, dice: 'attack', ...extra });
  return [
    // ── core flows ──
    { id: 'core', row: 'Core fight', fam: 'orks', golden: 'mow_em_down', flow: 'core', setupNote: "mow_em_down's prep: the Battlewagon charged (Fights First), Custodian Guard Gamma placed in engagement" },
    // wave 13 (Y6): the same core fight and COUNTER-OFFENSIVE with the ten fight fixes on (Y6-6's seat rules: each step from
    // the fighter's owner, the hot-seat board's clicks included; R1 / Y6-5 / Y6-9 / Y6-13 / Y6-10 / X4 / X6 / D-DMG-4 / Y6-12)
    // wave 13 on screen: Y6-5 (Y1's net human-game cf_g01 seq 604: P2's own consolidated unit reads as a 12.08 forced fight, so
    // End Fight is offered but refused) and R1 (the 10e 2" pivot cost on a pile-in: a turned non-round base loses 2" of its cap)
    { id: 'end-fight-forced-faithful', row: 'End Fight while a 12.08 forced fight is pending (faithful: offered)', fam: 'orks', golden: 'mow_em_down', stateFrom: 'packages/engine/test/fixtures/y1-consolidate-seq604.json.gz', stateEdit: seq604BeforeStormboyz, flow: 'end_fight_check', setupNote: "Y1's cf_g01 seq-604 state one step back; P2 consolidates Stormboyz Beta into engagement" },
    { id: 'end-fight-forced-y6-5-fixed', row: 'End Fight while a 12.08 forced fight is pending (fixed Y6-5: hidden)', fam: 'orks', golden: 'mow_em_down', stateFrom: 'packages/engine/test/fixtures/y1-consolidate-seq604.json.gz', stateEdit: seq604BeforeStormboyz, flow: 'end_fight_check', setupNote: "Y1's cf_g01 seq-604 state one step back, profile fixed Y6-5", fixed: ['Y6-5'] },
    { id: 'pivot-cap-faithful', row: 'Pile in: a turned rectangular base keeps 1" of its 3" (faithful: 2" pivot cost)', fam: 'orks', golden: 'mow_em_down', flow: 'pivot_cap', setupNote: "mow_em_down's prep: the charged Battlewagon (rectangular base) piles in" },
    { id: 'pivot-cap-r1-fixed', row: 'Pile in: a turned rectangular base keeps its 3" (fixed R1: turning is free, 03.01)', fam: 'orks', golden: 'mow_em_down', flow: 'pivot_cap', setupNote: "mow_em_down's prep, profile fixed R1", fixed: ['R1'] },
    // Y1 cf_g01 phone fixed #769 (board): a one-model consolidation the board refused — the snap into a wall, then the
    // drag let go where it started sent a no-move CONSOLIDATE and the unit's consolidation was used up
    { id: 'consolidate-one-model-cf769', row: 'Consolidate: a drag let go where it started sends nothing; the one Warbiker reaches the AI\'s spot by the wall', fam: 'orks', golden: 'mow_em_down', stateFrom: CF769, stateEdit: cf769BeforeWarbikersC, keepProfile: true, flow: 'one_model_consolidate', setupNote: "Y1's net human-game cf_g01 (rules profile fixed) at #770, Warbikers C's consolidation reopened" },
    // g70 fixed #514 (Y6, board): a token sliding to its new place takes no presses while it slides (the Battlewagon's
    // Auto Pile In, confirmed from the prompt: no drag, so its tokens slide)
    { id: 'slide-press', row: 'A token sliding to its new place takes no presses until it stops (pile-in slide)', fam: 'orks', golden: 'mow_em_down', flow: 'slide_press', setupNote: "mow_em_down's prep: the charged Battlewagon piles in with Auto Pile In" },
    { id: 'core-w13-fixed', row: 'Core fight, rules profile fixed (wave 13 fight fixes)', fam: 'orks', golden: 'mow_em_down', flow: 'core', setupNote: "mow_em_down's prep, profile fixed: D-DMG-4 R1 X4 X6 Y6-5 Y6-6 Y6-9 Y6-10 Y6-12 Y6-13", fixed: ['D-DMG-4', 'R1', 'X4', 'X6', 'Y6-5', 'Y6-6', 'Y6-9', 'Y6-10', 'Y6-12', 'Y6-13'] },
    O('counter-offensive-w13-fixed', 'COUNTER-OFFENSIVE (Orks), rules profile fixed (wave 13 fight fixes)', 'counter_offensive', undefined, { dice: 'attack', fixed: ['D-DMG-4', 'R1', 'X4', 'X6', 'Y6-5', 'Y6-6', 'Y6-9', 'Y6-10', 'Y6-12', 'Y6-13'] }),
    O('counter-offensive', 'COUNTER-OFFENSIVE (Orks)', 'counter_offensive', undefined, { dice: 'attack' }),
    O('epic-challenge', 'EPIC CHALLENGE (precision)', 'epic_challenge', either(effectActive(/precision/i), tFlag(/precision/))),
    // ── Orks stratagems ──
    O('hit-em-harder', "HIT 'EM HARDER", 'hit_em_harder', flag('U_BOYZ_B', 'effect_lethal_hits_melee')),
    O('mow-em-down', "MOW 'EM DOWN", 'mow_em_down', flag('U_BATTLEWAGON_A', 'ork11e_mow_em_down')),
    O('unbridled-carnage', 'UNBRIDLED CARNAGE', 'unbridled_carnage', flag('U_BOYZ_B', 'ork11e_plus_attacks_melee')),
    O('armed-to-da-teef', 'ARMED TO DA TEEF (plain: re-roll 1s)', 'armed_to_da_teef', flag('U_MEGANOBZ_A', 'effect_reroll_hits', 'ones')),
    O('armed-to-da-teef-variant', 'ARMED TO DA TEEF + variant (Waaagh!: re-roll non-crits)', 'armed_to_da_teef_riled_non_crit', flag('U_MEGANOBZ_A', 'effect_reroll_hits', 'non_crit')),
    // the same use in a game playing GODOT DEFECT Y5-UI-1 fixed (a new game's profile): the unit card names the scope
    O('armed-to-da-teef-variant-fixed', 'ARMED TO DA TEEF + variant, rules profile fixed Y5-UI-1 (unit card effects chip)', 'armed_to_da_teef_riled_non_crit', flag('U_MEGANOBZ_A', 'effect_reroll_hits', 'non_crit'), { fixed: ['Y5-UI-1'] }),
    { id: 'orks-is-never-beaten', row: 'ORKS IS NEVER BEATEN', fam: 'orks', golden: 'oinb_declined', use: { type: 'window', sid: 'faction_ork_war_horde_orks_is_never_beaten', window: 'enemy_targets_unit_fight', target: 'U_MEGANOBZ_A' }, anyTarget: true, effect: either(tFlag(/never|fod|fight_on_death|oinb/), effectActive(/never_beaten/)), dice: 'save' },
    { id: 'too-arrogant-to-die', row: 'TOO ARROGANT TO DIE', fam: 'orks', golden: 'armed_to_da_teef', use: { type: 'window', sid: 'faction_ork_bully_boyz_too_arrogant_to_die', window: 'enemy_targets_unit_fight', target: 'U_MEGANOBZ_A' }, anyTarget: true, effect: either(tFlag(/arrogant|fnp|feel_no_pain/), effectActive(/too_arrogant/)), dice: 'save' },
    O('crazed-rampage', 'CRAZED RAMPAGE', 'crazed_rampage', either(flag('U_DEFF_DREAD_A', 'ork11e_fod_pending'), anyFlag('U_DEFF_DREAD_A', /crazed|fod/)), { dice: 'save' }),
    O('keep-it-runnin', "KEEP IT RUNNIN' (+ transport choice)", 'keep_it_runnin', (st) => [st.units?.U_BOYZ_B?.embarked_in != null, `U_BOYZ_B.embarked_in = ${JSON.stringify(st.units?.U_BOYZ_B?.embarked_in)}`], { dice: 'none', needsChoice: true }),
    O('instinctive-hunters', 'INSTINCTIVE HUNTERS', 'instinctive_hunters', flag('U_BEAST_SNAGGA_BOYZ_A', 'repositioned_to_reserves'), { dice: 'none' }),
    // ── Orks fight-phase windowed abilities ──
    { ...O('rokkit-charge', 'Rokkit Charge (ability)', 'ab_fight_rokkit_charge_warpath', flag('U_STORMBOYZ_A', 'ork11e_ab_rokkit_charge')), use: { type: 'window', sid: 'ork11e_ab_rokkit_charge', window: 'unit_selected_to_fight', target: 'U_STORMBOYZ_A' } },
    // Z1-KR1 fixed (Y4 770720765): the Kill Rig (all melee weapons [EXTRA ATTACKS]) fights through the dialog
    O('warpath', 'Warpath (ability)', 'ab_fight_rokkit_charge_warpath', tFlag(/warpath/), { fixed: ['Z1-KR1'] }),
    { ...O('kunnin-infiltrator', "Kunnin' Infiltrator (ability)", 'ab_fight_end_all', moved('U_BOSS_SNIKROT_A'), { dice: 'none' }), use: { type: 'window', sid: 'ork11e_ab_kunnin_infiltrator', window: 'fight_phase_end', target: 'U_BOSS_SNIKROT_A' } },
    { ...O('aerial-manoover', 'Aerial Manoover (ability)', 'ab_fight_end_all', moved('U_DEFFKOPTAS_A'), { dice: 'none' }), use: { type: 'window', sid: 'ork11e_ab_aerial_manoover', window: 'fight_phase_end', target: 'U_DEFFKOPTAS_A' } },
    { ...O('burna-bomb', 'Burna Bomb (ability, + target choice)', 'ab_fight_end_all', undefined, { dice: 'none', needsChoice: true }), use: { type: 'window', sid: 'ork11e_ab_burna_bomb', window: 'fight_phase_end', target: 'U_BURNA_BOMMER_A', secondary: 'U_CUSTODIAN_GUARD_B' } },
    { ...O('boom-bomb', 'Boom Bomb (ability, + target choice)', 'ab_fight_end_all', undefined, { dice: 'none', needsChoice: true }), use: { type: 'window', sid: 'ork11e_ab_boom_bomb', window: 'fight_phase_end', target: 'U_BLITZA_BOMMER_A', secondary: 'U_CUSTODIAN_GUARD_B' } },
    // ── Custodes stratagems ──
    C('anathema-blademastery', 'ANATHEMA BLADEMASTERY (+ variant: sustained hits)', 'blademastery_sustained', tFlag(/sustained|blademastery/), { needsChoice: true }),
    C('duty-unto-death', 'DUTY UNTO DEATH', 'duty_unto_death', tFlag(/duty|fod|fight_on_death/), { dice: 'save' }),
    C('grim-responsibility', 'GRIM RESPONSIBILITY', 'grim_responsibility', tFlag(/grim|effect_/)),
    C('shield-of-honour', 'SHIELD OF HONOUR', 'shield_of_honour', tFlag(/shield|effect_/), { dice: 'none' }),
    C('avenge-the-fallen', 'AVENGE THE FALLEN', 'avenge_the_fallen', tFlag(/avenge|effect_/)),
    C('emperors-domain', "EMPEROR'S DOMAIN (consolidate step)", 'emperors_domain', tFlag(/domain|consolid/), { dice: 'none' }),
    C('bearers-of-his-light', 'BEARERS OF HIS LIGHT', 'bearers_of_his_light', tFlag(/bearers|effect_/)),
    C('slayers-of-nightmares', 'SLAYERS OF NIGHTMARES', 'slayers_of_nightmares', tFlag(/slayers|effect_/)),
    C('indomitable-guardians', 'INDOMITABLE GUARDIANS', 'indomitable_guardians', tFlag(/indomitable|fight|effect_/), { dice: 'none' }),
    C('lightning-wrath', 'LIGHTNING WRATH (step-unit prompt)', 'lightning_wrath', tFlag(/lightning|wrath|effect_/), { dice: 'none' }),
    C('honoured-interred', 'HONOURED INTERRED (Stratagems panel)', 'honoured_interred', tFlag(/honoured|interred|effect_/), { dice: 'none' }),
    C('vigil-unending', 'VIGIL UNENDING (fight phase)', 'vigil_unending', tFlag(/vigil|effect_/), { dice: 'save' }),
    C('in-auramite-clad', 'IN AURAMITE CLAD (fight phase)', 'in_auramite_clad_gott', tFlag(/auramite|effect_/), { dice: 'save' }),
    C('superhuman-focus', 'SUPERHUMAN FOCUS (phase_end)', 'superhuman_focus_gott', tFlag(/superhuman|focus|effect_/), { dice: 'none' }),
    C('katah', "Ka'tah stance (DACATARAI)", 'katah_dacatarai', tFlag(/^cus11e_katah_/)),
    C('master-of-katahs', "Master of Ka'tahs (second stance, + choice)", 'katah_master_of_katahs', tFlag(/^cus11e_katah_/), { dice: 'none' }),
    C('martial-mastery', 'Martial Mastery (+ variant: sustained)', 'martial_mastery_sustained', tFlag(/martial|sustained/), { needsChoice: true }),
    C('counter-offensive-custodes', 'COUNTER-OFFENSIVE (Custodes)', 'counter_offensive'),
    // ── Deadly Demise: the Battlewagon (DEADLY DEMISE D6) at 1 wound in engagement, the Custodes fight it ──
    { id: 'deadly-demise', row: 'Deadly Demise (a destroyed Battlewagon rolls)', fam: 'orks', golden: 'mow_em_down', prep: { wounds: { U_BATTLEWAGON_A: 1 } }, setupNote: "mow_em_down's prep + the Battlewagon at 1 wound", flow: 'deadly_demise' , fixed: ['Y6-17'] },
    // ── Sweeping Advance / Acrobatic Escape: the end-of-fight escape moves (the board e2e's cus11e_c7_fight set-up) ──
    { id: 'sweeping-advance', row: 'SWEEPING ADVANCE / ACROBATIC ESCAPE prompt', fam: 'custodes', fixture: 'cus11e_c7_fight', seed: 1, prep: {}, setupNote: 'Godot save cus11e_c7_fight (no golden case): the fight played to its end', flow: 'sweeping' },
  ];
}

if (process.argv.includes('--list')) {
  for (const s of specs()) process.stdout.write(`${s.id.padEnd(28)} ${s.row}   [${s.golden ?? s.fixture}] ${JSON.stringify(s.use ?? s.flow)}\n`);
  process.exit(0);
}

// ═══ browser ═══
const { build, preview } = (await import('vite')) as unknown as { build(c: unknown): Promise<unknown>; preview(c: unknown): Promise<{ resolvedUrls: { local: string[] }; close(): Promise<void> }> };
const outDir = join(web, '.build', 'game-e2e-fight');
const configFile = join(app, 'vite.config.mjs');
// apps/game installs window.__game only in DEV or with VITE_W40K_TEST_HOOK=1 (AI4 be38c4e7b): the e2e reads it.
process.env.VITE_W40K_TEST_HOOK = '1';
if (process.env.SKIP_BUILD !== '1') await build({ configFile, logLevel: 'warn', build: { outDir, emptyOutDir: true } });
const srv = await preview({ configFile, logLevel: 'warn', build: { outDir }, preview: { port: 0, host: '127.0.0.1', strictPort: false } });
const base = srv.resolvedUrls.local[0].replace(/\/$/, '') + (srv.resolvedUrls.local[0].endsWith('/game/') ? '' : '/game');
say(`app ${base}/`);
const { chromium, devices } = (await import('playwright')) as unknown as { chromium: { launch(o?: unknown): Promise<any> }; devices: { [k: string]: any } };
const exe = process.env.PW_CHROMIUM ?? (existsSync('/opt/pw-browsers/chromium') ? '/opt/pw-browsers/chromium' : undefined);
const browser = await chromium.launch(exe ? { executablePath: exe } : {});

interface Row { step: string; device: string; result: 'PASS' | 'FAIL' | 'BLOCKED'; detail: string; shots: string[]; owner?: string }
const ROWS: Row[] = [];
const BYPASSES: string[] = [];

class Run {
  page: Page;
  dev: string;
  touch = false;
  cdp: any = null;
  overrunDone = false;
  ffDone = false;
  console: string[] = [];
  coveredClick = '';
  coveredRows = new Set<string>();
  n = 0;
  errors: string[] = [];
  constructor(page: Page, dev: string) {
    this.page = page;
    this.dev = dev;
  }
  async shot(name: string): Promise<string> {
    const f = join(OUT, this.dev, `${String(++this.n).padStart(2, '0')}-${name}.png`);
    await this.page.screenshot({ path: f });
    return f;
  }
}

async function resumeGame(page: Page, p: Prepped): Promise<void> {
  await page.goto(`${base}/`);
  await page.waitForSelector('body[data-ready="1"]', { timeout: 60000 });
  await page.evaluate((entries: Array<[string, string]>) => {
    for (const k of Object.keys(localStorage)) if (k.startsWith('w40k-net:') || k === 'w40k-game:online-games') localStorage.removeItem(k);
    for (const [k, v] of entries) localStorage.setItem(k, v);
  }, p.entries);
  await page.reload();
  await page.waitForSelector('body[data-ready="1"]', { timeout: 60000 });
  await page.locator(`#resume button[data-resume="${p.roomId}"]`).click();
  await page.waitForSelector('#game #board-host svg', { timeout: 60000 });
  await page.waitForTimeout(400);
}

/** The game as the screen's seat sees it (+ the room's own view, for the secondary checks). */
async function snap(page: Page): Promise<Obj> {
  return page.evaluate(() => {
    const g = (window as any).__game;
    const play = g?.play;
    const ui = play?.mounted?.ui;
    const st = ui?.session?.state ?? {};
    const room = play?.local?.room;
    const w = st?.phase_state?.base?._window_pending;
    const vis = (el: Element): boolean => (el as HTMLElement).getClientRects().length > 0;
    const pr = document.querySelector('.uk-hud-prompt .uk-prompt') as HTMLElement | null;
    const F = st?.phase_state?.fight ?? {};
    const seatM = /You: P(\d)/.exec(document.getElementById('turn-info')?.textContent ?? '');
    return {
      seat: seatM ? Number(seatM[1]) : 0,
      waiting: room?.waitingOn?.() ?? 0,
      handoff: !!document.querySelector('#handoff button'),
      over: !!document.getElementById('game-over'),
      phase: Number(st?.meta?.phase ?? -1),
      open: (room?.openDecisions?.() ?? []).map((d: any) => ({ id: d.id, kind: d.kind, player: d.player, responses: d.responses })),
      window: w && Object.keys(w).length ? { id: String(w.window_id), player: Number(w.player), offers: (w.offers ?? []).map((o: any) => ({ sid: String(o.stratagem_id), name: String(o.name ?? ''), targets: (o.targets ?? []).map((t: any) => String(t.unit_id ?? '')) })) } : null,
      prompt: pr ? {
        theirs: pr.classList.contains('uk-theirs'),
        dialog: pr.getAttribute('data-uk-dialog') ?? '',
        variant: pr.getAttribute('data-uk-variant') ?? '',
        title: pr.querySelector('h3')?.textContent ?? '',
        groups: [...pr.querySelectorAll('fieldset.uk-opt-group')].map((f) => ({ legend: f.querySelector('legend')?.textContent ?? '', buttons: [...f.querySelectorAll('button')].map((b) => (b.textContent ?? '').trim()) })),
        buttons: [...pr.querySelectorAll('button')].filter(vis).map((b) => (b.textContent ?? '').trim()),
        board: [...pr.querySelectorAll('[data-uk-board]')].map((b) => (b.textContent ?? '').trim()),
        foot: (pr.querySelector('.uk-prompt-foot button')?.textContent ?? '').trim(),
        assign: !!pr.querySelector('[data-uk-submit="assign"]'),
        text: (pr.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 300),
      } : null,
      // the board panel's AttackAssignmentDialog (apps/game mounts it there: skipDialogs ['AttackAssignmentDialog'], Y4 65f153be)
      aad: (() => {
        const c = document.querySelector('#board-host [data-ui="aad-confirm"]') as HTMLButtonElement | null;
        if (!c) return null;
        return {
          visible: vis(c),
          disabled: c.disabled,
          title: (document.querySelector('#board-host #aad-title')?.textContent ?? '').trim(),
          targets: [...document.querySelectorAll('#board-host button[data-ui="aad-target"]')].map((b) => ({ id: (b as HTMLElement).dataset.target ?? '', on: b.classList.contains('on'), text: (b.textContent ?? '').trim() })),
        };
      })(),
      phaseActions: [...document.querySelectorAll('#board-host #phase-actions button, #board-host #fight-stage button')].filter((b) => !(b as HTMLButtonElement).disabled).map((b) => (b as HTMLElement).dataset.actionType ?? ''),
      avail: (ui?.available?.().actions ?? []).map((a: any) => ({ type: String(a.type), unit: String(a.unit_id ?? a.actor_unit_id ?? ''), player: a.player ?? null, d: String(a.description ?? '') })),
      fight: { active: String(F.active_fighter_id ?? ''), pile: Number(F.pile_in_step_11e ?? 0), cons: Number(F.consolidation_step_11e ?? 0), fought: [...(F.units_that_fought ?? [])] },
      lastSeq: room?.currentSeq ?? 0,
    };
  });
}
/** The room's recorded actions after seq `from` (the authoritative log). */
const roomLog = (page: Page, from: number): Promise<Obj[]> => page.evaluate((f: number) => ((window as any).__game.play.local.room.log as any[]).filter((e) => e.seq > f).map((e) => ({ seq: e.seq, by: e.by, action: e.action })), from);
const roomState = (page: Page): Promise<Obj> => page.evaluate(() => JSON.parse(JSON.stringify((window as any).__game.play.local.room.state)));

/** A unit's model on the board in client px (+ an offset in inches; null: not on the board). */
async function modelPoint(page: Page, unitId: string, k = 0, dxIn = 0, dyIn = 0): Promise<{ x: number; y: number } | null> {
  return page.evaluate(([u, i, dx, dy]: [string, number, number, number]) => {
    const st = (window as any).__game.play.mounted.ui.session.state;
    const m = (st.units[u]?.models ?? []).filter((q: any) => q.alive !== false && q.position)[i];
    if (!m) return null;
    const svg = document.querySelector('#board-host svg') as SVGSVGElement;
    const q = new DOMPoint(m.position.x + dx * 40, m.position.y + dy * 40).matrixTransform(svg.getScreenCTM()!);
    return { x: q.x, y: q.y };
  }, [unitId, k, dxIn, dyIn]);
}
/** Scroll the board so the unit is in view (the board scrolls in its pane on the phone). */
async function centerBoardOn(page: Page, unitId: string): Promise<void> {
  await page.evaluate((u: string) => {
    const st = (window as any).__game.play.mounted.ui.session.state;
    const m = (st.units[u]?.models ?? []).find((q: any) => q.alive !== false && q.position);
    const svg = document.querySelector('#board-host svg') as SVGSVGElement;
    if (!m) return void svg.scrollIntoView({ block: 'center' });
    const q = new DOMPoint(m.position.x, m.position.y).matrixTransform(svg.getScreenCTM()!);
    let el: HTMLElement | null = svg.parentElement;
    while (el && el !== document.body) {
      const s = getComputedStyle(el);
      if (/(auto|scroll)/.test(s.overflowY + s.overflowX) && (el.scrollHeight > el.clientHeight || el.scrollWidth > el.clientWidth)) break;
      el = el.parentElement;
    }
    if (el && el !== document.body) {
      const r = el.getBoundingClientRect();
      el.scrollBy({ top: q.y - (r.top + r.height / 2), left: q.x - (r.left + r.width / 2) });
    } else window.scrollBy(0, q.y - window.innerHeight / 2);
  }, unitId);
}
/** The index (among the alive, placed models) of the unit's first model not covered by a panel; -1: all covered. */
async function uncoveredModel(page: Page, unitId: string): Promise<number> {
  await centerBoardOn(page, unitId);
  return page.evaluate((u: string) => {
    const st = (window as any).__game.play.mounted.ui.session.state;
    const ms = (st.units[u]?.models ?? []).filter((q: any) => q.alive !== false && q.position);
    const svg = document.querySelector('#board-host svg') as SVGSVGElement;
    for (let i = 0; i < ms.length; i++) {
      const q = new DOMPoint(ms[i].position.x, ms[i].position.y).matrixTransform(svg.getScreenCTM()!);
      const hit = document.elementFromPoint(q.x, q.y);
      if (hit && svg.contains(hit)) return i;
    }
    return -1;
  }, unitId);
}
/** A real click (a tap on touch devices) on the unit's model. */
async function tapUnit(r: Run, unitId: string, k = 0): Promise<void> {
  await centerBoardOn(r.page, unitId);
  // the first of the unit's models not covered by a panel (on the phone the prompt sits over the board's lower part)
  const p = await r.page.evaluate(([u, k0]: [string, number]) => {
    const st = (window as any).__game.play.mounted.ui.session.state;
    const ms = (st.units[u]?.models ?? []).filter((q: any) => q.alive !== false && q.position);
    const svg = document.querySelector('#board-host svg') as SVGSVGElement;
    let first: { x: number; y: number } | null = null;
    for (let i = 0; i < ms.length; i++) {
      const m = ms[(i + k0) % ms.length];
      const q = new DOMPoint(m.position.x, m.position.y).matrixTransform(svg.getScreenCTM()!);
      first ??= { x: q.x, y: q.y };
      const hit = document.elementFromPoint(q.x, q.y);
      if (hit && svg.contains(hit)) return { x: q.x, y: q.y };
    }
    return first;
  }, [unitId, k]);
  if (!p) throw new Error(`tapUnit: ${unitId} has no model on the board`);
  if (r.touch) await r.page.touchscreen.tap(p.x, p.y);
  else await r.page.mouse.click(p.x, p.y);
}
/** A real drag: the mouse on desktop, touch points (CDP Input.dispatchTouchEvent) on the phone. */
async function drag(r: Run, a: { x: number; y: number }, b: { x: number; y: number }): Promise<void> {
  const steps = 8;
  if (r.touch && r.cdp) {
    await r.cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: a.x, y: a.y }] });
    for (let i = 1; i <= steps; i++) await r.cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: a.x + ((b.x - a.x) * i) / steps, y: a.y + ((b.y - a.y) * i) / steps }] });
    await r.cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  } else {
    await r.page.mouse.move(a.x, a.y);
    await r.page.mouse.down();
    await r.page.mouse.move(b.x, b.y, { steps });
    await r.page.mouse.up();
  }
  await r.page.waitForTimeout(250);
}
const prompt = (page: Page): any => page.locator('.uk-hud-prompt .uk-prompt:not(.uk-theirs)');
async function clickPrompt(r: Run, text: string | RegExp): Promise<boolean> {
  const b = prompt(r.page).locator('button', { hasText: text }).first();
  if (!(await b.count())) return false;
  await b.click();
  await r.page.waitForTimeout(350);
  return true;
}
async function clickFoot(r: Run): Promise<boolean> {
  const b = prompt(r.page).locator('.uk-prompt-foot button').first();
  if (!(await b.count())) return false;
  await b.click();
  await r.page.waitForTimeout(350);
  return true;
}
/** The board panel's sections live in the Controls tab on the phone: open it when `sel` is not visible. */
async function showInControls(r: Run, sel: string): Promise<boolean> {
  const el = r.page.locator(sel).first();
  if (!(await el.count())) return false;
  if (!(await el.isVisible())) {
    const tab = r.page.locator('.uk-hud [data-uk-tab="controls"], .uk-hud button', { hasText: /^Controls$/ }).first();
    if (await tab.count()) await tab.click().catch(() => undefined);
    await r.page.waitForTimeout(200);
  }
  await el.scrollIntoViewIfNeeded().catch(() => undefined);
  return el.isVisible();
}

/**
 * Z2 sweep row 53: FightController's 12.02 Pile In / 12.07 Consolidate step section (fight-panels.ts) in the board panel:
 * "PILE IN STEP — PLAYER N", one row per unit the engine offers the move to (tagged [Engaged] / [Charged], or the
 * 12.08 mode), "End Pile In (Player N)"; a row picks the unit (#sel).
 */
async function stepSectionCheck(r: Run, step: 'PILE_IN' | 'CONSOLIDATE', s: Obj, shot: (n: string) => Promise<void>, row: (step: string, result: Row['result'], detail: string, owner?: string) => void): Promise<void> {
  const page = r.page;
  const name = step === 'PILE_IN' ? 'Pile In' : 'Consolidate';
  const label = `${name} step section (FightController ${step === 'PILE_IN' ? '12.02' : '12.07'}): the eligible units listed, a row picks the unit`;
  if (!(await showInControls(r, '#board-host #fight-step'))) {
    await shot(`${step.toLowerCase()}-no-step-section`);
    row(label, 'FAIL', `no visible #fight-step in the board panel (offered ${s.avail.filter((a: Obj) => a.type === step).map((a: Obj) => a.unit).join(', ')})`, 'Y6 (board fight-panels.ts)');
    return;
  }
  type StepRow = { unit: string; text: string };
  const v: { step?: string; player: number; waiting?: string; title: string; header: string; rows: StepRow[]; end: string } = await page.evaluate(() => {
    const el = document.querySelector('#board-host #fight-step') as HTMLElement;
    return {
      step: el.dataset.step, player: Number(el.dataset.player), waiting: el.dataset.waiting,
      title: el.querySelector('#fight-step-title')?.textContent ?? '',
      header: el.querySelector('#fight-step-header')?.textContent ?? '',
      rows: [...el.querySelectorAll('button[data-ui="fight-step-unit"]')].map((b) => ({ unit: (b as HTMLElement).dataset.unit ?? '', text: b.textContent ?? '' })),
      end: el.querySelector('#fight-step-end')?.textContent ?? '',
    };
  });
  const offered = [...new Set(s.avail.filter((a: Obj) => a.type === step).map((a: Obj) => String(a.unit)))].sort();
  const listed = v.rows.map((x) => x.unit).sort();
  const want = step === 'PILE_IN' ? `PILE IN STEP — PLAYER ${s.seat}` : `CONSOLIDATE STEP — PLAYER ${s.seat}`;
  const endWant = step === 'PILE_IN' ? `End Pile In (Player ${s.seat})` : `End Consolidation (Player ${s.seat})`;
  const tagsOk = v.rows.every((x) => (step === 'PILE_IN' ? /\[(Engaged|Charged)\]$/ : /\[(Ongoing|Engaging|Objective.*|No move possible)\]$/).test(x.text.trim()));
  let picked = '';
  let covered = '';
  const pick = v.rows.find((x) => !/BATTLEWAGON|TRUKK|DREAD|KANS/.test(x.unit))?.unit ?? v.rows[0]?.unit ?? '';
  if (pick) {
    try {
      await page.locator(`#board-host #fight-step button[data-unit="${pick}"]`).first().click({ timeout: 3000 });
    } catch (e) {
      // the phone: the modal Pile in / Consolidate prompt (whose options pick the unit too) covers the board panel
      covered = String(e).split('\n').find((l) => /intercepts pointer events/.test(l))?.trim() ?? String(e).split('\n')[0];
    }
    await page.waitForTimeout(300);
    picked = await page.evaluate(() => (document.querySelector('#board-host #sel') as HTMLElement | null)?.dataset.unit ?? '');
  }
  await shot(`${step.toLowerCase()}-step-section`);
  const content = v.step === step && v.player === s.seat && v.title === want && v.end === endWant && JSON.stringify(listed) === JSON.stringify(offered) && tagsOk && !!pick;
  // the phone: the modal prompt covers the section, so the prompt carries its tags (coordinator's row-53 call, Y5 prompt
  // option tag): every unit's prompt option shows the same [tag] as its section row
  let promptTags = '';
  let promptOk = false;
  if (covered) {
    const pt: Array<{ label: string; tag: string }> = await prompt(page).locator('[data-uk-board]').evaluateAll((bs: Element[]) => bs.map((b: Element) => ({ label: (b.textContent ?? '').trim(), tag: (b as HTMLElement).dataset.ukTag ?? '' })));
    const want2 = v.rows.map((x) => x.text.trim().match(/^(.*?) {2}\[(.*)\]$/)).filter((m): m is RegExpMatchArray => m !== null).map((m) => ({ name: m[1], tag: m[2] }));
    // one option per unit with the same tags (the section names an attached unit "Boyz + Warboss", the prompt "Boyz")
    const bag = (xs: string[]): string => [...xs].sort().join('|');
    promptOk = want2.length > 0 && pt.length === want2.length && bag(pt.map((x) => x.tag)) === bag(want2.map((w) => w.tag));
    promptTags = pt.map((x) => `${x.label}`).join(' | ');
  }
  const ok = content && (picked === pick || (!!covered && promptOk));
  row(label, ok ? 'PASS' : 'FAIL', `"${v.title}" / "${v.header}" rows [${v.rows.map((x) => x.text.trim()).join(' | ')}] (engine offers ${step} to ${offered.join(', ')}); end "${v.end}"; row ${pick} -> selected ${picked || 'nothing'}${covered ? `; the row is under the modal prompt (${covered.slice(0, 80)}), whose options carry the tags: [${promptTags}]` : ''}`, ok ? undefined : covered ? 'Y5 (prompt step tags) / Y6' : 'Y6 (board fight-panels.ts)');
}

/**
 * Z2 sweep rows 51 / 54: the FightPhaseStateBanner (#fight-banner: subphase, "Player N Selects", "N units remaining"
 * over the phase's selection data) and the FIGHT SEQUENCE list (#fight-sequence: units in combat tagged
 * [FOUGHT] / [ACTIVE] / [CAN PICK]; the rows this seat can pick are SELECT_FIGHTER buttons) at a fighter pick.
 */
async function bannerSequenceCheck(r: Run, s: Obj, shot: (n: string) => Promise<void>, row: (step: string, result: Row['result'], detail: string, owner?: string) => void): Promise<void> {
  const page = r.page;
  const st = await roomState(page);
  const data = (st.phase_state?.fight?._pending_fight_selection_data ?? {}) as Obj;
  const sub = String(data.current_subphase ?? '');
  const fought = new Set(((data.units_that_fought ?? []) as unknown[]).map(String));
  const key = sub === 'FIGHTS_FIRST' ? 'fights_first_units' : sub === 'REMAINING_COMBATS' ? 'remaining_units' : 'fights_last_units';
  let remaining = 0;
  for (const ids of Object.values((data[key] ?? {}) as Obj)) for (const id of (ids ?? []) as unknown[]) if (!fought.has(String(id))) remaining += 1;
  const label1 = 'Fight phase banner (FightPhaseStateBanner): subphase, who selects, units remaining';
  if (!(await showInControls(r, '#board-host #fight-banner'))) row(label1, 'FAIL', `no visible #fight-banner (selection data: ${sub}, P${data.selecting_player})`, 'Y6 (board fight-panels.ts)');
  else {
    const b: { sub: string; player: string; units: string; ds: string } = await page.evaluate(() => {
      const el = document.querySelector('#board-host #fight-banner') as HTMLElement;
      return { sub: el.querySelector('#fight-banner-subphase')?.textContent ?? '', player: el.querySelector('#fight-banner-player')?.textContent ?? '', units: el.querySelector('#fight-banner-units')?.textContent ?? '', ds: el.dataset.subphase ?? '' };
    });
    await shot('fight-banner');
    const ok = b.ds === sub && b.sub.endsWith(sub.replace(/_/g, ' ')) && b.player === `Player ${Number(data.selecting_player)} Selects` && b.units === `${remaining} unit${remaining === 1 ? '' : 's'} remaining`;
    row(label1, ok ? 'PASS' : 'FAIL', `"${b.sub}" / "${b.player}" / "${b.units}" (selection data: ${sub}, P${data.selecting_player}, ${remaining} unfought)`, ok ? undefined : 'Y6 (board fight-panels.ts)');
  }
  const label2 = 'FIGHT SEQUENCE list: units in combat tagged [FOUGHT] / [ACTIVE] / [CAN PICK]; the pickable rows are Select buttons';
  if (!(await showInControls(r, '#board-host #fight-sequence'))) {
    row(label2, 'FAIL', 'no visible #fight-sequence', 'Y6 (board fight-panels.ts)');
    return;
  }
  const q: { rows: Array<{ unit: string; text: string; button: boolean }>; status: string } = await page.evaluate(() => ({
    rows: [...document.querySelectorAll('#board-host #fight-sequence-rows > *')].map((x) => ({ unit: (x as HTMLElement).dataset.unit ?? '', text: (x.textContent ?? '').trim(), button: x.tagName === 'BUTTON' })),
    status: document.querySelector('#board-host #fight-status-text')?.textContent ?? '',
  }));
  const can = new Set<string>(s.avail.filter((a: Obj) => a.type === 'SELECT_FIGHTER').map((a: Obj) => String(a.unit)));
  const buttons = q.rows.filter((x) => x.button).map((x) => x.unit);
  const ok2 = q.rows.length > 0 && buttons.length > 0 && buttons.every((u) => can.has(u)) && q.rows.every((x) => !x.text.endsWith('[ACTIVE]')) && q.rows.filter((x) => x.text.endsWith('[FOUGHT]')).every((x) => fought.has(x.unit) || (st.phase_state?.fight?.units_that_fought ?? []).includes(x.unit)) && q.status === 'No active fights';
  row(label2, ok2 ? 'PASS' : 'FAIL', `rows [${q.rows.map((x) => `${x.text}${x.button ? '*' : ''}`).join(' | ')}] (* = Select button; this seat may pick ${[...can].join(', ')}); FIGHT STATUS "${q.status}"`, ok2 ? undefined : 'Y6 (board fight-panels.ts)');
}

/**
 * Z2 sweep row 55: the Phase Damage tally and per-unit scoreboard (FightController T-093) once all fighting is
 * resolved: a non-zero tally when models lost wounds this Fight phase, one scoreboard row per unit that dealt them
 * (all of them units that fought).
 */
async function phaseDamageCheck(r: Run, start: Obj, shot: (n: string) => Promise<void>, row: (step: string, result: Row['result'], detail: string, owner?: string) => void): Promise<void> {
  const page = r.page;
  const label = 'Phase Damage tally + scoreboard (FightController T-093): wounds dealt this Fight phase, per fighting unit';
  if (!(await showInControls(r, '#board-host #phase-damage'))) {
    row(label, 'FAIL', 'no visible #phase-damage in the board panel', 'Y6 (board fight-panels.ts)');
    return;
  }
  const st = await roomState(page);
  let lost = 0;
  for (const [uid, u] of Object.entries((st.units ?? {}) as Obj)) {
    ((u as Obj).models ?? []).forEach((m: Obj, i: number) => {
      const before = start[`${uid}.${i}`];
      if (before !== undefined) lost += Math.max(0, before - Number(m.current_wounds ?? 0));
    });
  }
  const fought: string[] = (st.phase_state?.fight?.units_that_fought ?? []) as string[];
  const v: { label: string; p1: number; p2: number; rows: Array<{ unit: string; text: string }> } = await page.evaluate(() => {
    const el = document.querySelector('#board-host #phase-damage') as HTMLElement;
    return { label: el.querySelector('#phase-damage-label')?.textContent ?? '', p1: Number(el.dataset.p1), p2: Number(el.dataset.p2), rows: [...el.querySelectorAll('.score-row')].map((x) => ({ unit: (x as HTMLElement).dataset.unit ?? '', text: x.textContent ?? '' })) };
  });
  await shot('phase-damage');
  const total = v.p1 + v.p2;
  const ok = /^Phase Damage — P1: \d+ \| P2: \d+$/.test(v.label) && (lost > 0 ? total > 0 && v.rows.length > 0 : total === 0) && v.rows.every((x) => fought.includes(x.unit) && /: \d+W, \d+K$/.test(x.text));
  row(label, ok ? 'PASS' : 'FAIL', `"${v.label}" [${v.rows.map((x) => x.text).join(' | ')}]; wounds lost on the board this phase: ${lost}; units that fought: ${fought.join(', ')}`, ok ? undefined : 'Y6 (board fight-panels.ts)');
}

/** A button of the board's Controls panel (#phase-actions, and the fight resolution dock #fight-stage, which owns the staged
 *  CONTINUE_TO_WOUNDS / CONTINUE_TO_SAVES / USE_FIGHT_REROLL: Y4; on the phone the panel is the HUD's Controls tab). */
async function clickPhaseAction(r: Run, type: string): Promise<boolean> {
  let b = r.page.locator(`#board-host :is(#phase-actions, #fight-stage) button[data-action-type="${type}"]:not([disabled])`).first();
  if (!(await b.count())) return false;
  if (!(await b.isVisible())) {
    const tab = r.page.locator('.uk-hud [data-uk-tab="controls"], .uk-hud button', { hasText: /^Controls$/ }).first();
    if (await tab.count()) await tab.click().catch(() => undefined);
    await r.page.waitForTimeout(200);
    b = r.page.locator(`#board-host :is(#phase-actions, #fight-stage) button[data-action-type="${type}"]:not([disabled])`).first();
  }
  await b.scrollIntoViewIfNeeded().catch(() => undefined);
  try {
    await b.click({ timeout: 4000 });
  } catch (e) {
    r.coveredClick = `${type}: ${String(e).split('\n').find((l) => /intercepts pointer events/.test(l))?.trim() ?? String(e).split('\n')[0]}`;
    return false;
  }
  await r.page.waitForTimeout(350);
  return true;
}
/**
 * Z4-10 / G9: with the hits paused (staged hits_pending) no attack dialog (prompt or board panel) and no board #weapons
 * may be offered any more: a late ASSIGN_ATTACKS is accepted by the engine (and Godot, defect Y6-9) and leaves a stale
 * assignment. The active fighter is tapped (selected) so the board's own fight panel would show; nothing is clicked.
 */
async function lateAssignCheck(r: Run, fighter: string, shot: (n: string) => Promise<void>, row: (step: string, result: Row['result'], detail: string, owner?: string) => void): Promise<void> {
  const page = r.page;
  const st = await roomState(page);
  const stage = String(st.phase_state?.fight?.staged_fight_state?.stage ?? '');
  if (fighter) await tapUnit(r, fighter).catch(() => undefined);
  await page.waitForTimeout(300);
  const late = await page.evaluate(() => {
    const vis = (el: Element | null): boolean => !!el && (el as HTMLElement).getClientRects().length > 0;
    const pr = document.querySelector('.uk-hud-prompt .uk-prompt:not(.uk-theirs)');
    const aad = document.querySelector('#board-host button[data-ui="aad-confirm"]') as HTMLButtonElement | null;
    return {
      dialog: vis(pr?.querySelector('[data-uk-submit="assign"]') ?? null) ? (pr?.querySelector('h3')?.textContent ?? 'attack dialog') : aad && !aad.disabled ? `board panel: ${(document.querySelector('#board-host #aad-title')?.textContent ?? 'AttackAssignmentDialog').trim()}` : '',
      weapons: [...document.querySelectorAll('#board-host #weapons button[data-ui="attack"]')].filter((b) => vis(b) && !(b as HTMLButtonElement).disabled).map((b) => (b.textContent ?? '').trim()),
      targets: [...document.querySelectorAll('#board-host #fight-targets button[data-ui="fight-target"]')].filter(vis).map((b) => (b.textContent ?? '').trim()),
    };
  });
  await shot('after-roll-dice-no-late-assign');
  const offered = late.dialog !== '' || late.weapons.length > 0;
  row('After ROLL_DICE (hits paused): no attack dialog / #weapons that would send ASSIGN_ATTACKS again', offered ? 'FAIL' : 'PASS', `stage ${stage || '?'}, ${fighter} tapped: attack dialog ${late.dialog ? `"${late.dialog}" with Confirm` : 'none'}; board #weapons ${late.weapons.length ? `[${late.weapons.join('] [')}]` : 'none'}; #fight-targets ${late.targets.length ? `[${late.targets.join('] [')}]` : 'none'} (not clicked: the engine accepts a late ASSIGN_ATTACKS, Godot defect Y6-9)`, offered ? 'Y4 (attack dialog) / Z2 (board #weapons)' : undefined);
}
/** A button of the board panel by selector (on the phone the panel is the HUD's Controls tab). '' = clicked, else why not. */
async function clickBoardPanel(r: Run, sel: string): Promise<string> {
  let b = r.page.locator(`#board-host ${sel}`).first();
  if (!(await b.count())) return `no ${sel}`;
  if (!(await b.isVisible())) {
    const tab = r.page.locator('.uk-hud [data-uk-tab="controls"], .uk-hud button', { hasText: /^Controls$/ }).first();
    if (await tab.count()) await tab.click().catch(() => undefined);
    await r.page.waitForTimeout(200);
    b = r.page.locator(`#board-host ${sel}`).first();
  }
  await b.scrollIntoViewIfNeeded().catch(() => undefined);
  try {
    await b.click({ timeout: 4000 });
  } catch (e) {
    return String(e).split('\n').find((l) => /intercepts pointer events/.test(l))?.trim() ?? String(e).split('\n')[0];
  }
  await r.page.waitForTimeout(350);
  return '';
}
const unitName = (st: Obj, uid: string): string => String(st.units?.[uid]?.meta?.name ?? uid);
const esc = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * A pile-in / consolidation through its prompt: "<kind>: <unit>" (a board move), a drag of one uncovered model toward
 * the nearest enemy (a plain drag moves the ONE model pressed, as Godot's FightController; Shift would move the whole
 * unit), the draft validated live by the engine, then "Confirm move".
 */
async function boardMove(r: Run, kind: 'Pile in' | 'Consolidate', unitId: string, label: string, objective = false): Promise<{ ok: boolean; detail: string; covered?: boolean }> {
  const page = r.page;
  const st0 = await roomState(page);
  const name = unitName(st0, unitId);
  const b = prompt(page).locator('[data-uk-board]', { hasText: new RegExp(`${esc(name)}${objective ? '.*onto' : '(?!.*onto)'}`, 'i') }).first();
  if (!(await b.count())) return { ok: false, detail: `no "${kind}: ${name}${objective ? ' onto …' : ''}" button in the prompt` };
  // the direction: toward the nearest enemy model (objective mode: the nearest objective marker)
  const dir = await page.evaluate(([u, obj]: [string, boolean]) => {
    const st = (window as any).__game.play.mounted.ui.session.state;
    const me = st.units[u];
    const m = me.models.find((q: any) => q.alive !== false && q.position);
    let best: any = null;
    const consider = (x: number, y: number): void => { const d = Math.hypot(x - m.position.x, y - m.position.y); if (d > 1 && (!best || d < best.d)) best = { d, x: x - m.position.x, y: y - m.position.y }; };
    if (obj) for (const o of st.board?.objectives ?? []) { if (o.position) consider(o.position.x, o.position.y); }
    else for (const [id, o] of Object.entries<any>(st.units)) {
      if (o.owner === me.owner || id === u) continue;
      for (const q of o.models ?? []) if (q.alive !== false && q.position) consider(q.position.x, q.position.y);
    }
    if (!best) return { x: 0, y: 1, d: 0 };
    return { x: best.x / best.d, y: best.y / best.d, d: best.d / 40 };
  }, [unitId, objective]);
  let detail = '';
  await b.click();
  await page.waitForTimeout(250);
  await autoMoveCheck(r, kind, unitId, label);
  const k = await uncoveredModel(page, unitId);
  if (k < 0) return { ok: false, covered: true, detail: `every model of ${unitId} is under the prompt panel (no part of the unit can be dragged; the board does not scroll)` };
  for (const inches of objective ? [Math.min(3, dir.d), 2, 1, 2.9, 0.5] : [0.5, 1, 1.5, 2.5, 0.25, -0.5]) {
    await b.click();
    await page.waitForTimeout(250);
    await centerBoardOn(page, unitId);
    const a = await modelPoint(page, unitId, k);
    const z = await modelPoint(page, unitId, k, dir.x * inches, dir.y * inches);
    if (!a || !z) return { ok: false, detail: `${unitId} not on the board` };
    await drag(r, a, z);
    const stEl = prompt(page).locator('[data-uk-board-status]');
    const valid = await stEl.getAttribute('data-uk-valid').catch(() => '');
    detail = `${inches.toFixed(2)}" toward the nearest ${objective ? 'objective' : 'enemy model'} (${dir.d.toFixed(2)}" away): ${valid === 'true' ? 'legal' : String(await stEl.textContent().catch(() => '')).slice(0, 140)}`;
    if (valid === 'true') {
      await r.shot(`${label}-drafted`);
      const before = (await snap(page)).lastSeq;
      await prompt(page).locator('[data-uk-submit="board"]').click();
      await page.waitForTimeout(500);
      const log = await roomLog(page, before);
      const mv = log.find((e) => e.action.type === (kind === 'Pile in' ? 'PILE_IN' : 'CONSOLIDATE'));
      return { ok: !!mv, detail: `${detail}; recorded ${mv ? `${mv.action.type} ${mv.action.unit_id} (${Object.keys(mv.action.movements ?? {}).length} models moved)` : `nothing (${log.map((e) => e.action.type).join(',')})`}` };
    }
  }
  return { ok: false, detail: `no legal drag found (last: ${detail})` };
}

/**
 * Auto Pile In / Auto Consolidate (PileInDialog.gd:77, ConsolidateDialog.gd:96 -> FightController.auto_*_movements),
 * once per kind and device: the prompt's Auto button fills the draft with the AI's solver (the board shows the
 * ghosts, the engine judges it), Reset Positions clears it. The drag path below then runs as before.
 */
const AUTO_DONE = new Set<string>();
async function autoMoveCheck(r: Run, kind: 'Pile in' | 'Consolidate', unitId: string, label: string): Promise<void> {
  const key = `${r.dev}:${kind}`;
  if (AUTO_DONE.has(key)) return;
  AUTO_DONE.add(key);
  const page = r.page;
  const name = kind === 'Pile in' ? 'Auto Pile In' : 'Auto Consolidate';
  const step = `${name} (${kind === 'Pile in' ? 'PileInDialog.gd:77' : 'ConsolidateDialog.gd:96'}): the solver's move drafted for review, Reset Positions clears it`;
  const auto = prompt(page).locator('[data-uk-submit="board-auto"]');
  if (!(await auto.isVisible().catch(() => false))) {
    ROWS.push({ step, device: r.dev, result: 'FAIL', detail: `no visible "${name}" button in the ${kind} prompt for ${unitId}`, shots: [await r.shot(`${label}-no-auto`)], owner: 'Y5 (ui-kit) / Y1 (mount.ts autoMove)' });
    return;
  }
  const text = String(await auto.textContent());
  await auto.click();
  await page.waitForTimeout(400);
  const ghosts = await page.locator('svg g.ghost.draft .ghost-model').count();
  const stEl = prompt(page).locator('[data-uk-board-status]');
  const valid = await stEl.getAttribute('data-uk-valid').catch(() => '');
  const status = String(await stEl.textContent().catch(() => '')).slice(0, 120);
  const shots = [await r.shot(`${label}-auto`)];
  let resetOk = ghosts === 0;
  let resetDetail = 'nothing drafted, no Reset';
  const reset = prompt(page).locator('[data-uk-submit="board-reset"]');
  if (ghosts > 0) {
    if (await reset.isVisible().catch(() => false)) {
      await reset.click();
      await page.waitForTimeout(300);
      const after = await page.locator('svg g.ghost.draft .ghost-model').count();
      resetOk = after === 0;
      resetDetail = `Reset Positions -> ${after} ghost(s)`;
      shots.push(await r.shot(`${label}-auto-reset`));
    } else resetDetail = 'no Reset Positions button after the draft';
  }
  const ok = text === name && resetOk && ((ghosts > 0 && valid === 'true') || (ghosts === 0 && /no legal move/.test(status)));
  ROWS.push({ step, device: r.dev, result: ok ? 'PASS' : 'FAIL', detail: `${unitId}: "${text}" -> ${ghosts} ghost model(s), engine ${valid === 'true' ? 'legal' : `"${status}"`}; ${resetDetail}`, shots, owner: ok ? undefined : 'Y5 / AI2 / Z2' });
  say(`    ${ok ? 'PASS' : 'FAIL'} ${name}: ${ghosts} ghost(s), ${valid}, ${resetDetail}`);
}

/** The board's own pile-in / consolidation drag (no prompt): tap the unit, drag it; the board dispatches on the drop. */
async function boardDragMove(r: Run, unitId: string, type: 'PILE_IN' | 'CONSOLIDATE', label: string): Promise<{ ok: boolean; detail: string }> {
  const page = r.page;
  await tapUnit(r, unitId);
  await page.waitForTimeout(250);
  const dir = await page.evaluate((u: string) => {
    const st = (window as any).__game.play.mounted.ui.session.state;
    const me = st.units[u];
    const m = me.models.find((q: any) => q.alive !== false && q.position);
    let best: any = null;
    for (const [id, o] of Object.entries<any>(st.units)) {
      if (o.owner === me.owner || id === u) continue;
      for (const q of o.models ?? []) if (q.alive !== false && q.position) { const d = Math.hypot(q.position.x - m.position.x, q.position.y - m.position.y); if (!best || d < best.d) best = { d, x: q.position.x - m.position.x, y: q.position.y - m.position.y }; }
    }
    return best ? { x: best.x / best.d, y: best.y / best.d, d: best.d / 40 } : { x: 0, y: 1, d: 0 };
  }, unitId);
  const hint = String(await page.locator('#board-host #drag-hint').textContent().catch(() => '')).trim();
  for (const inches of [0.5, 1, 2]) {
    const before = (await snap(page)).lastSeq;
    await centerBoardOn(page, unitId);
    const a = await modelPoint(page, unitId, 0);
    const z = await modelPoint(page, unitId, 0, dir.x * inches, dir.y * inches);
    if (!a || !z) break;
    await drag(r, a, z);
    await page.waitForTimeout(400);
    const log = await roomLog(page, before);
    const mv = log.find((e) => e.action.type === type);
    if (mv) { await r.shot(`${label}-done`); return { ok: true, detail: `drag hint "${hint.slice(0, 80)}"; ${inches}" drag -> ${type} ${mv.action.unit_id} (${Object.keys(mv.action.movements ?? {}).length} models)` }; }
  }
  return { ok: false, detail: `no ${type} recorded after board drags (drag hint "${hint.slice(0, 80)}"; nearest enemy ${dir.d.toFixed(1)}"; board error "${await page.evaluate(() => (window as any).__game.play.mounted.ui.error ?? '')}")` };
}

/** Answer the defender's 'saves' room decision outside the UI (a BLOCKED step; logged as a bypass). */
async function bypassSaves(r: Run, why: string): Promise<boolean> {
  const out = await r.page.evaluate(() => {
    const play = (window as any).__game.play;
    const d = play.local.room.openDecisions().find((x: any) => x.kind === 'saves');
    if (!d) return null;
    play.sessions[d.player].decide(d.id, { type: 'ALLOCATE_SAVES', player: d.player, payload: {} });
    return `P${d.player} ${d.id}`;
  });
  if (out) BYPASSES.push(`${r.dev}: saves ${out} (${why})`);
  await r.page.waitForTimeout(400);
  return out !== null;
}

interface Policy {
  fighters: string[];
  targets: { [fighter: string]: string };
  used: Obj | null;
  savesBlocked: boolean;
  pileInDone: boolean;
  consDone: boolean;
  /** "<unit>.<index>" -> current wounds when the case starts (the Phase Damage check) */
  woundsAtStart?: Obj;
  notes: string[];
}

function policyFor(spec: Spec): Policy {
  const fighters: string[] = [];
  const targets: { [f: string]: string } = {};
  const g = spec.golden ? (golden(spec.fam).cases as Obj[]).find((x) => x.name === spec.golden) : null;
  for (const s of (g?.steps ?? []) as Obj[]) {
    if (s.action.type === 'SELECT_FIGHTER' && !fighters.includes(s.action.unit_id)) fighters.push(s.action.unit_id);
    if (s.action.type === 'BATCH_FIGHT_ACTIONS') for (const x of s.action.sub_actions ?? []) if (x.type === 'ASSIGN_ATTACKS' && !targets[x.unit_id]) targets[x.unit_id] = x.target_id ?? x.target_unit_id;
  }
  return { fighters, targets, used: null, savesBlocked: false, pileInDone: false, consDone: false, notes: [] };
}

/** The case's offer in the open window, for this seat (null: not here). */
function offerHere(spec: Spec, p: Policy, s: Obj): Obj | null {
  const u = spec.use;
  if (!u || u.type !== 'window' || p.used || !s.window || s.window.player !== s.seat) return null;
  if (u.window && s.window.id !== u.window) return null;
  const o = s.window.offers.find((x: Obj) => x.sid === u.sid);
  if (!o) return null;
  const target = u.target && o.targets.includes(u.target) ? u.target : o.targets[0];
  if (u.target && target !== u.target && !spec.anyTarget) return null;
  return { offer: o, target };
}

/**
 * One case on one device: resume its room, then play the fight through the UI. The policy declines every prompt
 * the case does not test, follows the golden's fighter order and attack targets, and uses the case's card when
 * its prompt offers it.
 */
async function runCase(r: Run, spec: Spec): Promise<void> {
  const page = r.page;
  const p = policyFor(spec);
  await resumeGame(page, prepRoom(spec));
  p.woundsAtStart = {};
  for (const [uid, u] of Object.entries(((await roomState(page)).units ?? {}) as Obj)) ((u as Obj).models ?? []).forEach((m: Obj, i: number) => { p.woundsAtStart![`${uid}.${i}`] = Number(m.current_wounds ?? m.wounds ?? 1); });
  if (spec.flow === 'slide_press') {
    const shots: string[] = [];
    const rowW = (step: string, result: Row['result'], detail: string, owner?: string): void => {
      ROWS.push({ step, device: r.dev, result, detail, shots: [...shots], owner });
      say(`${result} [${r.dev}] ${step}: ${detail}${shots.length ? ` (${shots.map((x) => x.split('/').slice(-1)[0]).join(', ')})` : ''}`);
    };
    await page.waitForTimeout(800);
    const UID = 'U_BATTLEWAGON_A';
    const name = unitName(await roomState(page), UID);
    const b = prompt(page).locator('[data-uk-board]', { hasText: new RegExp(`${esc(name)}(?!.*onto)`, 'i') }).first();
    if (!(await b.count())) { rowW(spec.row, 'FAIL', `no "Pile in: ${name}" button in the prompt`, 'Y6'); return; }
    await b.click();
    await page.waitForTimeout(300);
    // a 2" pile-in drafted on the board (the first compass direction with no overlap), then confirmed from the prompt
    const k = await uncoveredModel(page, UID);
    if (k < 0) { rowW(spec.row, 'BLOCKED', `every model of ${UID} is under the prompt panel`, 'Y5 / Z2'); return; }
    const drafted = async (): Promise<number> => page.evaluate((u: string) => {
      const ui = (window as any).__game.play.mounted.ui;
      const st = ui.session.state;
      let worst = 0;
      for (const [key, p] of Object.entries<any>(ui.draft() ?? {})) {
        const m = (st.units[u]?.models ?? []).find((q: any, i: number) => String(q.id) === key || String(i) === key);
        if (m?.position && p) worst = Math.max(worst, Math.hypot(Number(p.x) - m.position.x, Number(p.y) - m.position.y) / 40);
      }
      return worst;
    }, UID);
    let moved = 0;
    for (let i = 0; i < 8; i++) {
      const ang = (i * Math.PI) / 4;
      if (i > 0) { await b.click(); await page.waitForTimeout(250); }
      await centerBoardOn(page, UID);
      const a = await modelPoint(page, UID, k);
      const z = await modelPoint(page, UID, k, Math.cos(ang) * 2, Math.sin(ang) * 2);
      if (!a || !z) { rowW(spec.row, 'FAIL', `${UID} not on the board`, 'Y6'); return; }
      await drag(r, a, z);
      moved = await drafted();
      const st0 = String(await prompt(page).locator('[data-uk-board-status]').textContent().catch(() => ''));
      if (moved > 1.5 && /legal/i.test(st0) && !/overlap|must/i.test(st0)) break;
    }
    await centerBoardOn(page, UID);
    // the probe: the first running slide's wrapper as it is put in (a MutationObserver: no frame to miss), and what a
    // press at its token's drawn centre reaches
    await page.evaluate(() => {
      const w0 = window as any;
      w0.__slideProbe = null;
      const host = document.querySelector('#board-host')!;
      const look = (): void => {
        const w = host.querySelector('svg g.token-slide[data-sliding="1"]');
        if (!w || w0.__slideProbe) return;
        const r0 = (w.querySelector('g.model') ?? w).getBoundingClientRect();
        const hit = document.elementFromPoint(r0.x + r0.width / 2, r0.y + r0.height / 2);
        w0.__slideProbe = { pe: w.getAttribute('pointer-events'), hitInside: !!hit && w.contains(hit), hit: hit ? `${hit.tagName}.${hit.getAttribute('class') ?? ''}` : '', unit: w.querySelector('g.model')?.getAttribute('data-unit') ?? '' };
        obs.disconnect();
      };
      const obs = new MutationObserver(look);
      obs.observe(host, { childList: true, subtree: true });
      setTimeout(() => obs.disconnect(), 8000);
    });
    const seq0 = await page.evaluate(() => (window as any).__game.play.local.room.currentSeq);
    const c = prompt(page).locator('button', { hasText: /^confirm move$/i }).first();
    if (!(await c.count()) || (await c.isDisabled())) { rowW(spec.row, 'FAIL', `no enabled Confirm move after a ${moved.toFixed(2)}" draft`, 'Y6'); return; }
    await c.click();
    // (the probe first: a phone's full-page shot holds the page's frames longer than a slide runs)
    await page.waitForFunction(() => !!(window as any).__slideProbe, undefined, { timeout: 2000 }).catch(() => undefined);
    shots.push(await r.shot(`${spec.id}-mid-slide`));
    await page.waitForTimeout(900);
    const probe = await page.evaluate(() => (window as any).__slideProbe);
    if (process.env.DEBUG_SLIDE) say(`  slide debug: ${await page.evaluate(() => { const b = document.querySelector('#board-host') as HTMLElement; const sv = b.querySelector('[data-slides], [data-slid]') as HTMLElement | null; return JSON.stringify({ host: { ...b.dataset }, inner: sv ? { ...sv.dataset } : null, wraps: document.querySelectorAll('g.token-slide').length }); })}`);
    const seq1 = await page.evaluate(() => (window as any).__game.play.local.room.currentSeq);
    const after = await page.evaluate(() => [...document.querySelectorAll('#board-host svg g.token-slide')].filter((w) => w.getAttribute('pointer-events') !== null || (w as HTMLElement).dataset.sliding).length);
    shots.push(await r.shot(`${spec.id}-after-slide`));
    const ok = seq1 > seq0 && !!probe && probe.pe === 'none' && !probe.hitInside && after === 0;
    rowW(spec.row, ok ? 'PASS' : 'FAIL', `PILE_IN sent (room seq ${seq0} -> ${seq1}); mid-slide: ${probe ? `${probe.unit}'s wrapper pointer-events ${probe.pe}, a press at its drawn centre reaches ${probe.hit || 'nothing'}${probe.hitInside ? ' (the token: WRONG)' : ' (not the token)'}` : 'no running slide seen'}; after the slide: ${after} wrapper(s) still blocking presses`, ok ? undefined : 'Y6 / Z2 (board)');
    return;
  }
  if (spec.flow === 'one_model_consolidate') {
    const shots: string[] = [];
    const rowW = (step: string, result: Row['result'], detail: string, owner?: string): void => {
      ROWS.push({ step, device: r.dev, result, detail, shots: [...shots], owner });
      say(`${result} [${r.dev}] ${step}: ${detail}${shots.length ? ` (${shots.map((x) => x.split('/').slice(-1)[0]).join(', ')})` : ''}`);
    };
    await page.waitForTimeout(800);
    for (let i = 0; i < 3 && (await snap(page)).handoff; i++) {
      await page.locator('#handoff button').click();
      await page.waitForTimeout(500);
    }
    const UID = 'U_WARBIKERS_C';
    const ai = JSON.parse(gunzipSync(readFileSync(join(web, CF769))).toString('utf8')).aiAction as Obj;
    const dest = (ai.movements as Obj)['5'] as { x: number; y: number };
    const room = async (): Promise<Obj> => page.evaluate((u: string) => {
      const rm = (window as any).__game.play.local.room;
      const f = rm.state.phase_state.fight;
      const m = rm.state.units[u].models[5];
      const offered = (rm.ctx.registry.get(10).availableActions(rm.ctx, rm.state) as any[]).filter((a) => a.type === 'CONSOLIDATE' && (a.unit_id ?? a.actor_unit_id) === u).length > 0;
      return { seq: rm.currentSeq, done: !!f.units_that_consolidated_11e?.[u], offered, x: m.position.x, y: m.position.y, last: (rm.log ?? []).slice(-1).map((e: any) => JSON.stringify(e.action).slice(0, 200))[0] ?? '' };
    }, UID);
    const r0 = await room();
    if (!r0.offered) { rowW(spec.row, 'FAIL', `the room does not offer ${UID}'s CONSOLIDATE (seq ${r0.seq})`, 'Y6'); return; }
    await centerBoardOn(page, UID);
    // the board's camera zoomed 4x about the Warbiker (a pinch / the wheel: BoardUI.zoomAt), so the shots show the ghost
    const a0 = await modelPoint(page, UID, 0);
    if (a0) await page.evaluate(([x, y]: number[]) => (window as any).__game.play.mounted.ui.zoomAt(4, x, y), [a0.x, a0.y]);
    await page.waitForTimeout(300);
    await centerBoardOn(page, UID);
    const a = await modelPoint(page, UID, 0);
    const away = await modelPoint(page, UID, 0, -1, 0);
    const z = await page.evaluate(([x, y]: number[]) => { const svg = document.querySelector('#board-host svg') as SVGSVGElement; const q = new DOMPoint(x, y).matrixTransform(svg.getScreenCTM()!); return { x: q.x, y: q.y }; }, [dest.x, dest.y]);
    if (!a || !away) { rowW(spec.row, 'FAIL', `${UID} not on the board`, 'Y6'); return; }
    // 1) the model picked up, carried 1" and brought back, let go where it started: no move goes out
    const steps = 6;
    const path = async (pts: Array<{ x: number; y: number }>, before?: () => Promise<void>): Promise<void> => {
      if (r.touch && r.cdp) {
        await r.cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [pts[0]] });
        for (let j = 1; j < pts.length; j++) for (let i = 1; i <= steps; i++) await r.cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: pts[j - 1].x + ((pts[j].x - pts[j - 1].x) * i) / steps, y: pts[j - 1].y + ((pts[j].y - pts[j - 1].y) * i) / steps }] });
        await page.waitForTimeout(250);
        if (before) await before();
        await r.cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      } else {
        await page.mouse.move(pts[0].x, pts[0].y);
        await page.mouse.down();
        for (let j = 1; j < pts.length; j++) await page.mouse.move(pts[j].x, pts[j].y, { steps });
        await page.waitForTimeout(250);
        if (before) await before();
        await page.mouse.up();
      }
      await page.waitForTimeout(400);
    };
    const logs0 = r.console.length;
    await path([a, away, a]);
    const r1 = await room();
    const said = r.console.slice(logs0).filter((l) => /let go where it started/.test(l)).length;
    shots.push(await r.shot(`${spec.id}-let-go-at-start`));
    const zeroOk = r1.seq === r0.seq && !r1.done && r1.offered;
    rowW(`${spec.row} — (1) let go where it started`, zeroOk ? 'PASS' : 'FAIL', `room seq ${r0.seq} -> ${r1.seq}; ${UID} consolidated: ${r1.done}; its CONSOLIDATE still offered: ${r1.offered}; board log "no move sent": ${said}×${r1.seq !== r0.seq ? `; the room took ${r1.last}` : ''}`, zeroOk ? undefined : 'Y6 / Z2 (board)');
    if (!zeroOk) return;
    // 2) the model dragged to the AI's spot (0.6" from Custodian Guard D, the wall behind it): the drop stands there
    let ghost = '';
    await centerBoardOn(page, UID);
    const a2 = await modelPoint(page, UID, 0);
    const z2 = await page.evaluate(([x, y]: number[]) => { const svg = document.querySelector('#board-host svg') as SVGSVGElement; const q = new DOMPoint(x, y).matrixTransform(svg.getScreenCTM()!); return { x: q.x, y: q.y }; }, [dest.x, dest.y]);
    await path([a2!, z2], async () => {
      ghost = await page.evaluate(() => { const g = document.querySelector('#board-host svg g.ghost'); return `${g?.getAttribute('data-valid') ?? ''} ${g?.getAttribute('class') ?? ''}`.trim(); });
      shots.push(await r.shot(`${spec.id}-dragged-to-ai-spot`));
    });
    void z;
    // a drafted move (the PileIn / Consolidate prompt's board draft): Confirm it
    let confirmed = '';
    const r2a = await room();
    if (r2a.seq === r1.seq) {
      const c = prompt(page).locator('button', { hasText: /confirm/i }).first();
      if (await c.count()) { confirmed = String(await c.textContent()).trim(); await c.click(); await page.waitForTimeout(500); }
    }
    const r2 = await room();
    shots.push(await r.shot(`${spec.id}-consolidated`));
    const off = Math.hypot(r2.x - dest.x, r2.y - dest.y) / 40;
    const moveOk = r2.done && off < 0.15 && Math.hypot(r2.x - r0.x, r2.y - r0.y) / 40 > 2.5;
    rowW(`${spec.row} — (2) dragged to the AI's spot`, moveOk ? 'PASS' : 'FAIL', `ghost at release: ${ghost || 'none'}; ${confirmed ? `confirmed "${confirmed}"; ` : ''}room seq ${r1.seq} -> ${r2.seq} (${r2.last}); the Warbiker moved ${(Math.hypot(r2.x - r0.x, r2.y - r0.y) / 40).toFixed(2)}", ${off.toFixed(2)}" from the AI's spot (${dest.x.toFixed(1)}, ${dest.y.toFixed(1)}); consolidated: ${r2.done}`, moveOk ? undefined : 'Y6 / Z2 (board)');
    return;
  }
  if (spec.flow === 'end_fight_check' || spec.flow === 'pivot_cap') {
    const shots: string[] = [];
    const rowW = (step: string, result: Row['result'], detail: string, owner?: string): void => {
      ROWS.push({ step, device: r.dev, result, detail, shots: [...shots], owner });
      say(`${result} [${r.dev}] ${step}: ${detail}${shots.length ? ` (${shots.map((x) => x.split('/').slice(-1)[0]).join(', ')})` : ''}`);
    };
    const fixed = (spec.fixed ?? []).length > 0;
    await page.waitForTimeout(800);
    if (spec.flow === 'end_fight_check') {
      // hot-seat: the room waits on P2 (its forced fight), so the device is passed to P2 first
      for (let i = 0; i < 3 && (await snap(page)).handoff; i++) {
        await page.locator('#handoff button').click();
        await page.waitForTimeout(500);
      }
      const s = await snap(page);
      const avail = [...new Set(s.avail.map((a: Obj) => String(a.type)))];
      // the End Fight button: the phase bar's End, or the Controls' END_FIGHT
      const endBar = await page.locator('.uk-phase-bar .uk-end:not([disabled])').first().textContent().catch(() => null);
      // (in the Consolidate step the phase bar labels END_FIGHT "Finish Consolidations")
      const shown = s.phaseActions.includes('END_FIGHT') || (endBar !== null && String(endBar).trim() !== '');
      shots.push(await r.shot(`${spec.id}-end-fight`));
      const roomAvail = await page.evaluate(() => { const room = (window as any).__game.play.local.room; return (room.ctx.registry.get(10).availableActions(room.ctx, room.state) as any[]).map((a) => `${a.type}${a.unit_id ? ':' + a.unit_id : ''}${a.player ? '/P' + a.player : ''}`); }).catch((e: unknown) => [String(e)]);
      say(`  [${r.dev}] room engine offers: ${roomAvail.join(', ')}; screen seat P${s.seat}, room waits on P${s.waiting}`);
      const offered = avail.includes('END_FIGHT');
      const ok = avail.includes('SELECT_FIGHTER') && offered === !fixed && shown === !fixed;
      rowW(spec.row, ok ? 'PASS' : 'FAIL', `engine offers [${avail.join(', ')}]; End Fight on screen: ${shown ? `yes (${String(endBar ?? 'Controls').trim()})` : 'no'}; the forced fight's SELECT_FIGHTER ${avail.includes('SELECT_FIGHTER') ? 'offered' : 'MISSING'}`, ok ? undefined : 'Y6 (Y6-5)');
      return;
    }
    // pivot_cap: Pile in: Battlewagon -> drag its model 2" toward the nearest enemy -> turn it 30 degrees (Q, Q) -> how far is it now
    const UID = 'U_BATTLEWAGON_A';
    const name = unitName(await roomState(page), UID);
    const b = prompt(page).locator('[data-uk-board]', { hasText: new RegExp(`${esc(name)}(?!.*onto)`, 'i') }).first();
    if (!(await b.count())) { rowW(spec.row, 'FAIL', `no "Pile in: ${name}" button in the prompt`, 'Y6'); return; }
    await b.click();
    await page.waitForTimeout(300);
    const k = await uncoveredModel(page, UID);
    if (k < 0) { rowW(spec.row, 'BLOCKED', `every model of ${UID} is under the prompt panel`, 'Y5 / Z2'); return; }
    const dir = await page.evaluate((u: string) => {
      const st = (window as any).__game.play.mounted.ui.session.state;
      const m = st.units[u].models.find((q: any) => q.alive !== false && q.position);
      let best: any = null;
      for (const [id, o] of Object.entries<any>(st.units)) {
        if (o.owner === st.units[u].owner || id === u) continue;
        for (const q of o.models ?? []) if (q.alive !== false && q.position) { const d = Math.hypot(q.position.x - m.position.x, q.position.y - m.position.y); if (!best || d < best.d) best = { d, x: (q.position.x - m.position.x) / d, y: (q.position.y - m.position.y) / d }; }
      }
      return best ?? { x: 0, y: 1, d: 0 };
    }, UID);
    const moved = async (): Promise<number> => page.evaluate((u: string) => {
      const ui = (window as any).__game.play.mounted.ui;
      const d = ui.draft() ?? {};
      const st = ui.session.state;
      let worst = 0;
      for (const [key, p] of Object.entries<any>(d)) {
        const [uid, mid] = key.includes('/') ? key.split('/') : [u, key];
        const m = (st.units[uid]?.models ?? []).find((q: any, i: number) => String(q.id) === mid || String(i) === mid);
        if (m?.position && p) worst = Math.max(worst, Math.hypot(Number(p.x) - m.position.x, Number(p.y) - m.position.y) / 40);
      }
      return worst;
    }, UID);
    // a 2" drag with no overlap (an overlapping draft makes the board revert a pivot): toward the nearest enemy first,
    // then round the compass; the move is restarted ("Pile in: <unit>") before each try
    let before = 0;
    let dragNote = '';
    for (let i = 0; i < 8; i++) {
      const ang = Math.atan2(dir.y, dir.x) + (i * Math.PI) / 4;
      if (i > 0) { await b.click(); await page.waitForTimeout(250); }
      await centerBoardOn(page, UID);
      const a = await modelPoint(page, UID, k);
      const z = await modelPoint(page, UID, k, Math.cos(ang) * 2, Math.sin(ang) * 2);
      if (!a || !z) { rowW(spec.row, 'FAIL', `${UID} not on the board`, 'Y6'); return; }
      await drag(r, a, z);
      before = await moved();
      const st0 = String(await prompt(page).locator('[data-uk-board-status]').textContent().catch(() => ''));
      dragNote = `${((i * 45) % 360).toFixed(0)}° from the nearest enemy`;
      if (before > 1.5 && !/overlap/i.test(st0)) break;
    }
    shots.push(await r.shot(`${spec.id}-dragged`));
    // FightController._start_model_rotation_pile_in: a right-press on the drafted model, the mouse turned 30 degrees round
    // its centre, released (_end_model_rotation_pile_in pays the pivot cost from the cap)
    const logs0 = r.console.length;
    const off = await page.evaluate((u: string) => {
      const ui = (window as any).__game.play.mounted.ui;
      const d = ui.draft() ?? {};
      const st = ui.session.state;
      const [key, p] = Object.entries<any>(d)[0] ?? ['', null];
      const mid = key.includes('/') ? key.split('/')[1] : key;
      const m = (st.units[u]?.models ?? []).find((q: any, i: number) => String(q.id) === mid || String(i) === mid);
      return p && m ? { x: (Number(p.x) - m.position.x) / 40, y: (Number(p.y) - m.position.y) / 40 } : { x: 0, y: 0 };
    }, UID);
    const c = await modelPoint(page, UID, k, off.x, off.y);
    const a0p = await modelPoint(page, UID, k, 0.3, 0.3);
    let turned = 0;
    if (c && a0p) {
      // pressed on the model where it stands (the board's model token), turned round its drafted centre
      if (process.env.DEBUG_PIVOT) say(`  pivot debug: c ${JSON.stringify(c)} a0p ${JSON.stringify(a0p)} under-c ${await page.evaluate(([x, y]: number[]) => { const e = document.elementFromPoint(x, y); return `${e?.tagName}.${(e as Element)?.getAttribute('class')} unit=${e?.closest('[data-unit]')?.getAttribute('data-unit')} model=${e?.closest('g.model')?.getAttribute('data-model')}`; }, [c.x, c.y])} under-a ${await page.evaluate(([x, y]: number[]) => { const e = document.elementFromPoint(x, y); return `${e?.tagName}.${(e as Element)?.getAttribute('class')} unit=${e?.closest('[data-unit]')?.getAttribute('data-unit')} model=${e?.closest('g.model')?.getAttribute('data-model')}`; }, [a0p.x, a0p.y])} draft ${JSON.stringify(await page.evaluate(() => (window as any).__game.play.mounted.ui.draft()))}`);
      const rr = Math.max(20, Math.hypot(a0p.x - c.x, a0p.y - c.y));
      const t0 = Math.atan2(a0p.y - c.y, a0p.x - c.x);
      await page.mouse.move(a0p.x, a0p.y);
      await page.mouse.down({ button: 'right' });
      for (let t = 1; t <= 6; t++) { const ang = t0 + (t * 5 * Math.PI) / 180; await page.mouse.move(c.x + rr * Math.cos(ang), c.y + rr * Math.sin(ang)); await page.waitForTimeout(30); }
      await page.mouse.up({ button: 'right' });
      await page.waitForTimeout(400);
      turned = r.console.slice(logs0).filter((l) => /Started pivoting model/.test(l)).length;
    }
    const after = await moved();
    shots.push(await r.shot(`${spec.id}-turned`));
    const status = String(await prompt(page).locator('[data-uk-board-status]').textContent().catch(() => '')).replace(/\s+/g, ' ').trim().slice(0, 160);
    // faithful: the turn costs 2" of the 3" cap, so the drafted model is pulled back to 1"; fixed: it keeps the 2" drag
    const want = fixed ? (after > 1.5) : (after <= 1.05);
    const ok = before > 1.5 && turned >= 1 && want;
    rowW(spec.row, ok ? 'PASS' : 'FAIL', `drag ${before.toFixed(2)}" (${dragNote}); right-drag pivot started ${turned}× (turned ~30°); after the turn the model is ${after.toFixed(2)}" from where it stood (${fixed ? 'fixed: no pivot cost, the 2" stays' : 'faithful: cap 3" - 2" pivot = 1"'}); prompt status "${status}"`, ok ? undefined : 'Y6 (R1) / Z2 (board)');
    await prompt(page).locator('.uk-prompt-foot [data-uk-action]').last().click({ timeout: 2000 }).catch(() => undefined);
    return;
  }
  if (spec.flow === 'deadly_demise') {
    // diagnosis only (no game effect): mirror the room engine's own log lines about Deadly Demise to the console
    await page.evaluate(() => {
      const ctx = (window as any).__game.play.local.room.ctx;
      const prev = ctx.logger;
      const tap = (lvl: string) => (m: unknown) => { const t = typeof m === 'function' ? (m as () => string)() : String(m); if (/deadly demise/i.test(t)) console.log(`[engine ${lvl}] ${t}`); return prev?.[lvl]?.(m); };
      ctx.logger = { ...prev, debug: tap('debug'), info: tap('info'), warn: tap('warn'), error: tap('error') };
    });
  }
  const rowShots: string[] = [];
  const shot = async (n: string): Promise<void> => void rowShots.push(await r.shot(`${spec.id}-${n}`));
  const row = (step: string, result: Row['result'], detail: string, owner?: string): void => {
    ROWS.push({ step, device: r.dev, result, detail, shots: [...rowShots], owner });
    say(`${result} [${r.dev}] ${step}: ${detail}${rowShots.length ? ` (${rowShots.map((x) => x.split('/').slice(-1)[0]).join(', ')})` : ''}`);
    rowShots.length = 0;
  };
  const core = spec.flow === 'core';
  const dd = spec.flow === 'deadly_demise';
  const sweep = spec.flow === 'sweeping';
  const seen: Obj = { select: '', ff: '', assign: '', hits: false, wounds: false, dd: false, sweep: false, phaseEnd: false };
  let lastSig = '';
  let stuck = 0;
  let effectDone = false;
  let chipChecked = false;
  let afterUseDice = -1;
  const maxSteps = Number(process.env.MAX_STEPS ?? 300);
  for (let step = 0; step < maxSteps; step++) {
    const s = await snap(page);
    const sig = `${s.lastSeq}/${s.seat}/${s.prompt?.title ?? ''}/${s.phaseActions.join(',')}/${s.handoff}`;
    if (sig === lastSig) stuck++;
    else { stuck = 0; lastSig = sig; }
    if (VERBOSE) say(`  ${spec.id} #${s.lastSeq} P${s.seat}/w${s.waiting} ${s.prompt ? `[${s.prompt.dialog}] ${s.prompt.title}${s.prompt.theirs ? ' (theirs)' : ''} {${s.prompt.groups.map((g: Obj) => g.legend).join('|')}} btn=${s.prompt.buttons.join(',')}` : '-'} pa=${s.phaseActions.join(',')} av=${[...new Set(s.avail.map((a: Obj) => a.type))].join(',')} win=${s.window ? `${s.window.id}/P${s.window.player}:${s.window.offers.map((o: Obj) => o.sid.replace(/^faction_/, '')).join(',')}` : '-'} open=${s.open.map((d: Obj) => `${d.kind}/P${d.player}`).join(',')}`);
    if (s.over || s.phase !== Phase.FIGHT) { p.notes.push(`the Fight phase ended (phase ${s.phase})`); break; }
    if (stuck > 25) {
      await shot('stuck');
      row(`${spec.row}: play on`, 'FAIL', `no progress at #${s.lastSeq} (screen P${s.seat}, room waits on P${s.waiting}; prompt ${JSON.stringify(s.prompt)?.slice(0, 300)}; Controls ${s.phaseActions.join(',')}; available ${s.avail.map((a: Obj) => `${a.type}/${a.unit}`).join(',')}; open ${JSON.stringify(s.open)})`);
      break;
    }
    if (effectDone && !core && !dd && !sweep) break;
    // ── after the use: play on until the dice that show the effect ──
    if (p.used && !p.used.failed && !effectDone) {
      const st = await roomState(page);
      // the unit card's "▸" effects chip (ui-kit unit-card.ts effectTags; Z2 sweep row 11): a stratagem that set the
      // target's effect_reroll_hits (ARMED TO DA TEEF: 'ones' / 'non_crit') shows on the HUD's Unit tab once it is selected
      const tgt = String(spec.use?.target ?? '');
      const rr = String(st.units?.[tgt]?.flags?.effect_reroll_hits ?? '');
      if (!chipChecked && tgt !== '' && rr !== '') {
        chipChecked = true;
        await page.evaluate((u: string) => (window as any).__game.play.mounted.ui.select(u), tgt);
        const tab = page.locator('[data-uk-hud-tab="unit"]').first();
        if (await tab.isVisible().catch(() => false)) await tab.click();
        await page.waitForTimeout(200);
        const chip = ((await page.locator('[data-uk-chip="effects"]').first().textContent().catch(() => '')) ?? '').trim();
        // GODOT DEFECT Y5-UI-1: a Godot-faithful game shows Godot's readout (no 'non_crit' scope); a fixed game names it
        const faithful = await page.evaluate(() => { const gd = (window as any).__game.play.mounted.ui.session.ctx?.settings?.godotDefects; return gd === undefined || gd.has('Y5-UI-1'); });
        const want = rr === 'ones' ? 'Re-roll hit 1s' : rr === 'all' ? 'Re-roll all hits' : faithful ? '' : rr === 'non_crit' ? 'Re-roll non-critical hits' : `Re-roll ${rr}`;
        const okChip = want === '' ? chip === '' : chip.includes(want);
        await shot('unit-card-effects');
        row(`${spec.row}: the unit card shows the active effect`, okChip ? 'PASS' : 'FAIL', `${tgt} effect_reroll_hits=${rr} (${faithful ? 'Godot-faithful' : 'fixed'} profile): chip "${chip}"${want === '' ? ' (Godot shows nothing)' : ''}`, okChip ? undefined : 'Y5 (ui-kit unit card)');
      }
      const dl = (st.phase_state?.fight?.dice_log ?? []) as Obj[];
      const fresh = dl.slice(Math.max(0, afterUseDice));
      const wanted = spec.dice === 'none' || spec.dice === undefined || (spec.dice === 'attack' && fresh.some((d) => /hit_roll_melee|wound_roll_melee/.test(String(d.context)))) || (spec.dice === 'save' && fresh.some((d) => /save|fnp|feel/.test(String(d.context))));
      if (wanted) {
        if (spec.dice && spec.dice !== 'none') await shot('effect-dice');
        const eff: [boolean, string] = spec.effect ? spec.effect(st, p.used) : [true, `${p.used.type} recorded`];
        const early = p.notes.find((n) => n.startsWith('effect-ok:'));
        row(`${spec.row}: effect`, eff[0] || early ? 'PASS' : 'FAIL', `${eff[0] ? eff[1] : (early?.slice(11) ?? eff[1])}${spec.dice && spec.dice !== 'none' ? `; dice after the use: ${fresh.map((d) => `${d.context} ${(d.rolls_raw ?? []).join('')}${d.threshold ? ` @${d.threshold}` : ''}`).join(' | ') || 'none'}` : ''}`);
        effectDone = true;
        continue;
      }
    }
    if (s.handoff) {
      await page.locator('#handoff button').click();
      await page.waitForTimeout(300);
      continue;
    }
    // ── the defender's saves: a room decision with no prompt and no button on the defender's screen (BLOCKED) ──
    const sv = s.open.find((d: Obj) => d.kind === 'saves');
    if (sv && (s.waiting !== s.seat || !s.avail.some((a: Obj) => a.type === 'APPLY_MELEE_SAVES'))) {
      if (s.seat !== sv.player) { await page.waitForTimeout(250); if ((await snap(page)).seat !== sv.player) { /* the screen did not move to the defender */ } }
      if (!p.savesBlocked) {
        p.savesBlocked = true;
        await shot('saves-blocked');
        row('G8: Saves: the defender allocates (hot-seat)', 'BLOCKED', `the room waits on P${sv.player}'s saves (decision '${sv.kind}', responses ${sv.responses.join(',')}); P${s.seat}'s screen shows ${s.prompt && !s.prompt.theirs ? `the prompt "${s.prompt.title}"` : 'no prompt'} and no saves button (available: ${s.avail.map((a: Obj) => a.type).join(',') || 'nothing'}): board flows.ts seatActions gives APPLY_MELEE_SAVES (no player / unit) to the active player only, and ui-kit builds no prompt for the 'saves' decision`, 'Z2 (board flows.ts:663-676 seatActions) + Y5 (saves prompt)');
      }
      await bypassSaves(r, spec.id);
      continue;
    }
    if (s.waiting !== s.seat) {
      await page.waitForTimeout(250);
      continue;
    }
    // an overrun pile-in owed by this seat while its prompt names the other player ("Waiting for Player N")
    const opi = s.open.find((d: Obj) => d.kind === 'pile_in' && d.player === s.seat);
    const opu = s.avail.find((a: Obj) => a.type === 'PILE_IN')?.unit ?? '';
    if (opi && opu && s.prompt?.theirs && !p.notes.includes(`wrong-seat:${opu}`)) {
      p.notes.push(`wrong-seat:${opu}`);
      await shot('pile-in-prompt-wrong-player');
      row('Overrun pile-in (12.06) of a non-active player\'s unit: its prompt', 'FAIL', `the room waits on P${s.seat}'s pile_in decision for ${opu} (P${s.seat} offered PILE_IN/ASSIGN_ATTACKS_UI) but the PileInDialog shows "${s.prompt.title}" for the other player ("${s.prompt.text.slice(0, 80)}")`, 'Y5 (ui-kit PileInDialog request player = the step\'s piling player, not the unit owner)');
      // the board's own drag (Controls: "Drag the unit … pile in"), a UI path the player still has
      const res = await boardDragMove(r, opu, 'PILE_IN', `${spec.id}-overrun-board-drag`);
      if (res.ok) { row('Overrun pile-in via the board drag (no prompt)', 'PASS', `${opu}: ${res.detail}`); continue; }
      row('Overrun pile-in via the board drag (no prompt)', 'BLOCKED', `${opu}: ${res.detail}`, 'Y5 / Z2');
      await page.evaluate((u: string) => (window as any).__game.play.mounted.ui.run({ type: 'PILE_IN', unit_id: u, actor_unit_id: u, movements: {} }), opu);
      BYPASSES.push(`${r.dev}: overrun PILE_IN ${opu} with no movements (${spec.id}, prompt for the wrong player)`);
      await page.waitForTimeout(400);
      continue;
    }
    // Deadly Demise: the Battlewagon destroyed -> its roll in the results (held while a unit_destroyed window is open)
    if (dd && !seen.dd) {
      const st = await roomState(page);
      const bw = st.units?.U_BATTLEWAGON_A;
      if (bw && (bw.models ?? []).every((m: Obj) => m.alive === false)) {
        if (!seen.ddKilled) seen.ddKilled = s.lastSeq;
        const ev = await page.evaluate((from: number) => {
          const hits: string[] = [];
          for (const e of ((window as any).__game.play.local.room.log as any[]).filter((x) => x.seq >= from - 1)) {
            const j = JSON.stringify({ events: e.events, result: e.result });
            const m = j.match(/.{0,60}(Deadly Demise [^"]{0,160}|"kind":"deadly_demise".{0,200})/);
            if (m) hits.push(`#${e.seq} ${e.action?.type}: ${m[1]}`);
          }
          return hits;
        }, seen.ddKilled);
        if (ev.length || s.lastSeq - seen.ddKilled > 12) {
          seen.dd = true;
          // what the player sees: the dice / results panel and the game log (not the unit cards' ability text); the HUD's
          // Log tab opened first, so the screenshot shows it
          await page.locator('[data-uk-hud-tab="log"]').first().click().catch(() => undefined);
          await page.waitForTimeout(250);
          // the Deadly Demise row scrolled into view and outlined, so the screenshot shows the row itself
          const ddRow = page.locator('[data-uk-tabpane="log"] .uk-log-entry', { hasText: /deadly demise/i }).last();
          if (await ddRow.count().catch(() => 0)) {
            await ddRow.scrollIntoViewIfNeeded().catch(() => undefined);
            await ddRow.evaluate((el: Element) => { (el as HTMLElement).style.outline = '3px solid #f5c542'; }).catch(() => undefined);
            await page.waitForTimeout(150);
          }
          const txt = (await page.locator('#board-host #dice, #board-host #results, #board-host .dice, .uk-log, [data-uk-panel="log"], .uk-hud-log, [data-uk-tabpane="log"]').allTextContents().catch(() => [])).join(' ');
          await shot('deadly-demise');
          // the row in a player's wording (Y6-17 fixed): "Battlewagon destroyed — Deadly Demise D6: rolled N, needed 6, no
          // effect" / "…: rolled 6 — N mortal wounds to M units within 6\"" (not the debug log's "triggered for …!")
          const ddText = (await ddRow.textContent().catch(() => '')) ?? '';
          const shown = /Battlewagon destroyed — Deadly Demise D6: rolled \d/.test(ddText) && !/triggered for/.test(ddText);
          const lines = await page.evaluate(() => ((window as any).__game.lines ?? []).filter((l: string) => /deadly demise/i.test(l)).slice(-3));
          const dl = ((await roomState(page)).phase_state?.fight?.dice_log ?? []).filter((d: Obj) => /demise/i.test(JSON.stringify(d)));
          if (lines.length || dl.length) ev.push(`app log: ${lines.join(' / ')}; dice_log: ${JSON.stringify(dl).slice(0, 200)}`);
          const engineLog = r.console.slice(-3).join(' / ');
          const rolled = ev.length > 0 || engineLog !== '';
          row('Deadly Demise: the destroyed Battlewagon rolls; the roll is shown', rolled && shown ? 'PASS' : rolled ? 'FAIL' : 'BLOCKED', `Battlewagon destroyed at #${seen.ddKilled}; engine: ${ev.slice(0, 2).join(' || ').slice(0, 400) || `no Deadly Demise in the results up to #${s.lastSeq}`}; on screen (Game Log row): ${shown ? `"${ddText.replace(/\s+/g, ' ').trim().slice(0, 160)}"` : /deadly demise/i.test(txt) ? `wrong wording "${ddText.replace(/\s+/g, ' ').trim().slice(0, 160)}"` : 'no "Deadly Demise" text'}; engine debug log (browser console): ${engineLog || 'nothing'}`, rolled ? (shown ? undefined : 'engine fight kill.ts:57-77 (the roll only reaches ctx.logger: no dice_log block / event) -> Y5 / Z2 cannot show it') : 'engine (see report)');
          break;
        }
      }
    }
    const pr = s.prompt && !s.prompt.theirs ? s.prompt : null;
    // ── the case's window offer ──
    const here = pr ? offerHere(spec, p, s) : null;
    if (here) {
      const st = await roomState(page);
      const cp = st.players[String(s.seat)].cp;
      const o = here.offer;
      const group = prompt(page).locator('fieldset.uk-opt-group', { has: page.locator('legend', { hasText: new RegExp(esc(o.name || o.sid), 'i') }) });
      const n = await group.count();
      const labels = n ? await group.first().locator('button').allTextContents() : [];
      await shot('offer');
      row(`${spec.row}: offer visible`, n ? 'PASS' : 'FAIL', `${s.window.id} window, P${s.window.player}: "${o.name}" ${n ? `with ${labels.map((l: string) => `[${l.trim()}]`).join(' ')}` : `NOT in the prompt (${pr!.title}: ${pr!.groups.map((g: Obj) => g.legend).join(' | ')})`} (engine targets ${o.targets.join(',')})`, n ? undefined : 'Y5 (ui-kit stratagem prompt)');
      if (!n) { p.used = { failed: true }; break; }
      // the button: the variant / secondary choice, else the target
      const tName = unitName(st, here.target);
      let btn = group.first().locator('button').filter({ hasText: new RegExp(esc(tName), 'i') });
      if (spec.use!.variant) {
        const v = await page.evaluate(([sid, t, vid]: [string, string, string]) => {
          const w = (window as any).__game.play.mounted.ui.session.state.phase_state.base._window_pending;
          const tt = (w.offers.find((x: any) => x.stratagem_id === sid)?.targets ?? []).find((x: any) => x.unit_id === t);
          return String((tt?.variants ?? []).find((x: any) => x.id === vid)?.label ?? vid);
        }, [o.sid, here.target, spec.use!.variant]);
        const vl = v.replace(/^\s*\+\s*\d+\s*CP\s*:\s*/, '').trim();
        const vb = group.first().locator('button').filter({ hasText: new RegExp(esc(vl.slice(0, 24)), 'i') });
        if (await vb.count()) btn = vb;
        else p.notes.push(`variant "${vl}" has no button of its own`);
      }
      if (spec.use!.secondary) {
        const sb = group.first().locator('button').filter({ hasText: new RegExp(esc(unitName(st, spec.use!.secondary)), 'i') });
        if (await sb.count()) btn = sb;
      }
      if (!(await btn.count())) btn = group.first().locator('button');
      const label = String(await btn.first().textContent()).trim();
      const before = s.lastSeq;
      await btn.first().click();
      await page.waitForTimeout(500);
      let log = await roomLog(page, before);
      let use = log.find((e) => /^USE_/.test(e.action.type) && e.action.stratagem_id === o.sid);
      // a choice prompt that opens after the pick (secondary target / variant)
      let choice = '';
      const s2 = await snap(page);
      if (!use && s2.prompt && !s2.prompt.theirs) {
        await shot('choice');
        choice = `then the prompt "${s2.prompt.title}" [${s2.prompt.buttons.join('] [')}]`;
        const want = spec.use!.secondary ? unitName(st, spec.use!.secondary) : (spec.use!.variant ?? '');
        if (!(want && (await clickPrompt(r, new RegExp(esc(want), 'i'))))) await prompt(page).locator('button[data-uk-action]:not(.uk-ghost)').first().click().catch(() => undefined);
        await page.waitForTimeout(500);
        log = await roomLog(page, before);
        use = log.find((e) => /^USE_/.test(e.action.type) && e.action.stratagem_id === o.sid);
      }
      await shot('used');
      const st2 = await roomState(page);
      const cp2 = st2.players[String(s.seat)].cp;
      const ctx = use?.action?.context ?? {};
      const choiceOk = !spec.needsChoice || !!(ctx.variant_id || ctx.secondary_id);
      const err = await page.evaluate(() => (window as any).__game.play.mounted.ui.error ?? '');
      row(`${spec.row}: use${spec.needsChoice ? ' (+ choice)' : ''}`, use && choiceOk ? 'PASS' : 'FAIL', use ? `clicked [${label}]${choice ? ` ${choice}` : ''} -> ${use.action.type} ${use.action.stratagem_id} on ${use.action.target_unit_id}${Object.keys(ctx).length ? ` context ${JSON.stringify(ctx)}` : ''}; CP P${s.seat} ${cp} -> ${cp2}` : `clicked [${label}]${choice ? ` ${choice}` : ''}: no USE recorded (${log.map((e) => e.action.type).join(',') || 'nothing'}; board error "${err}")`, use && choiceOk ? undefined : 'Y5 (ui-kit stratagem prompt)');
      if (use) {
        p.used = use.action;
        afterUseDice = (st2.phase_state?.fight?.dice_log ?? []).length;
        if (spec.effect) { const e = spec.effect(st2, use.action); if (e[0]) p.notes.push(`effect-ok: ${e[1]} (right after the use)`); }
        continue;
      }
      p.used = { failed: true };
      break;
    }
    // ── the prompts ──
    let toControls = false;
    if (pr) {
      const t = `${pr.dialog} ${pr.title}`;
      // G8: the defender's melee saves (WoundAllocation prompt on the defender's screen): "Roll saves"
      if (pr.dialog === 'WoundAllocation' && s.phase === Phase.FIGHT && !p.notes.includes('g8')) {
        p.notes.push('g8');
        const sv0 = s.open.find((d: Obj) => d.kind === 'saves');
        await shot('melee-saves-prompt');
        const before = s.lastSeq;
        const b = prompt(page).locator('button[data-uk-action]', { hasText: /Roll saves/i }).first();
        const has = (await b.count()) > 0;
        if (has) await b.click().catch(() => undefined);
        await page.waitForTimeout(500);
        const log = await roomLog(page, before);
        const ok = has && log.some((e) => /ALLOCATE_SAVES|APPLY_MELEE_SAVES|APPLY_SAVES/.test(e.action.type));
        await shot('melee-saves-rolled');
        row('G8: the defender\'s melee saves: prompt with Roll saves on the defender\'s screen (hot-seat)', ok ? 'PASS' : 'FAIL', `P${s.seat} (room decision ${sv0 ? `'${sv0.kind}' P${sv0.player}` : 'none'}): prompt "${pr.title}" [${pr.buttons.join('] [') || 'no buttons'}]; recorded ${log.map((e) => `${e.action.type}/P${e.action.player ?? e.by}`).join(', ') || 'nothing'}`, ok ? undefined : 'Z2 d89886e7 (seatActions) + Y5 (saves prompt)');
        if (ok) continue;
      }
      // Counter-Offensive / Epic Challenge
      const isCounter = /CounterOffensive|Counter-Offensive|COUNTER/i.test(t);
      const isEpic = /EpicChallenge|Epic Challenge/i.test(t);
      if (isCounter || isEpic) {
        const mine = !p.used && ((isCounter && spec.use?.type === 'counter') || (isEpic && spec.use?.type === 'epic'));
        if (mine) {
          const st = await roomState(page);
          const cp = st.players[String(s.seat)].cp;
          const type = isCounter ? 'USE_COUNTER_OFFENSIVE' : 'USE_EPIC_CHALLENGE';
          await shot('offer');
          row(`${spec.row}: offer visible`, 'PASS', `prompt "${pr.title}" [${pr.buttons.join('] [')}] (engine: ${s.avail.filter((a: Obj) => /COUNTER|EPIC/.test(a.type)).map((a: Obj) => `${a.type}/${a.unit}`).join(', ')})`);
          const want = s.avail.find((a: Obj) => a.type === type && a.unit === spec.use!.target)?.unit ?? s.avail.find((a: Obj) => a.type === type)?.unit ?? '';
          const before = s.lastSeq;
          const fs = want && isCounter ? prompt(page).locator('fieldset.uk-opt-group', { has: page.locator('legend', { hasText: new RegExp(esc(unitName(st, want)), 'i') }) }).locator('button') : null;
          if (fs && (await fs.count())) await fs.first().click();
          else await prompt(page).locator('button[data-uk-action]:not(.uk-ghost)').first().click().catch(() => undefined);
          await page.waitForTimeout(500);
          const log = await roomLog(page, before);
          const use = log.find((e) => e.action.type === type);
          const st2 = await roomState(page);
          await shot('used');
          row(`${spec.row}: use`, use ? 'PASS' : 'FAIL', use ? `${type} ${use.action.unit_id}; CP P${s.seat} ${cp} -> ${st2.players[String(s.seat)].cp}${isCounter ? `; it fights next: active fighter ${st2.phase_state?.fight?.active_fighter_id || '(select it)'}` : ''}` : `nothing recorded (${log.map((e) => e.action.type).join(',')})`);
          if (!use) { p.used = { failed: true }; break; }
          p.used = use.action;
          afterUseDice = (st2.phase_state?.fight?.dice_log ?? []).length;
          if (spec.effect) { const e = spec.effect(st2, use.action); if (e[0]) p.notes.push(`effect-ok: ${e[1]} (right after the use)`); }
          continue;
        }
        if (await clickFoot(r)) continue;
      }
      // a step-unit card (LIGHTNING WRATH / EMPEROR'S DOMAIN): tapping the unit in the Pile In / Consolidate step sends
      // CUS11E_SELECT_PILE_IN_UNIT / _CONSOLIDATION_UNIT, which opens its unit_selected_to_* window (BoardUI.routeStepUnit)
      const stepWin = spec.use?.window === 'unit_selected_to_pile_in' ? 'PILE_IN' : spec.use?.window === 'unit_selected_to_consolidate' ? 'CONSOLIDATE' : '';
      if (pr.board.length && stepWin && !p.used && !p.notes.includes('step-tapped') && s.avail.some((a: Obj) => a.type === stepWin && a.unit === spec.use!.target)) {
        p.notes.push('step-tapped');
        await shot('step-prompt');
        const before = s.lastSeq;
        if ((await uncoveredModel(page, spec.use!.target!)) < 0) {
          // the unit is under the prompt: the board panel's step section row (FightController's eligible-unit list)
          // is the other way a player picks it (fight-panels.ts -> BoardUI.select -> routeStepUnit)
          const stepRow = page.locator(`#board-host #fight-step button[data-unit="${spec.use!.target}"]`).first();
          if ((await stepRow.count()) && (await showInControls(r, `#board-host #fight-step button[data-unit="${spec.use!.target}"]`))) {
            let clicked = true;
            await stepRow.click({ timeout: 3000 }).catch(() => { clicked = false; });
            await page.waitForTimeout(500);
            const log = await roomLog(page, before);
            const s2 = await snap(page);
            if (clicked && s2.window?.id === spec.use!.window) {
              row(`${spec.row}: tap the unit in the ${stepWin === 'PILE_IN' ? 'Pile In' : 'Consolidate'} step (step-unit route)`, 'PASS', `every model of ${spec.use!.target} is under the ${pr.title} prompt panel (the board does not scroll), so picked from the board panel's ${stepWin === 'PILE_IN' ? 'Pile In' : 'Consolidate'} step row -> recorded ${log.map((e) => e.action.type).join(', ') || 'nothing'}; window now ${s2.window.id}/P${s2.window.player}: ${s2.window.offers.map((o: Obj) => o.name).join(', ')}`);
              await shot('step-row-picked');
              continue;
            }
          }
          row(`${spec.row}: tap the unit in the ${stepWin === 'PILE_IN' ? 'Pile In' : 'Consolidate'} step (step-unit route)`, 'BLOCKED', `every model of ${spec.use!.target} is under the ${pr.title} prompt panel (the board pane does not scroll it into view), so it cannot be tapped`, 'Y5 (prompt panel height on the phone) / Z2 (board pan)');
          await page.evaluate((u: string) => (window as any).__game.play.mounted.ui.select(u), spec.use!.target!);
          BYPASSES.push(`${r.dev}: BoardUI.select(${spec.use!.target}) for the covered tap (${spec.id})`);
          await page.waitForTimeout(500);
          continue;
        }
        await tapUnit(r, spec.use!.target!);
        await page.waitForTimeout(500);
        const log = await roomLog(page, before);
        const s2 = await snap(page);
        row(`${spec.row}: tap the unit in the ${stepWin === 'PILE_IN' ? 'Pile In' : 'Consolidate'} step (step-unit route)`, s2.window?.id === spec.use!.window ? 'PASS' : 'FAIL', `tapped ${spec.use!.target} -> recorded ${log.map((e) => e.action.type).join(', ') || 'nothing'}; window now ${s2.window ? `${s2.window.id}/P${s2.window.player}: ${s2.window.offers.map((o: Obj) => o.name).join(', ')}` : 'none'}`, s2.window?.id === spec.use!.window ? undefined : 'Z2 (BoardUI.routeStepUnit) / Y5');
        continue;
      }
      // the Pile In / Consolidate steps (board moves)
      if (pr.board.length && /pile/i.test(t)) {
        if (core && !p.pileInDone) {
          p.pileInDone = true;
          await shot('pile-in-prompt');
          await stepSectionCheck(r, 'PILE_IN', s, shot, row);
          const cands: string[] = s.avail.filter((a: Obj) => a.type === 'PILE_IN').map((a: Obj) => a.unit);
          let uid = '';
          let res: { ok: boolean; detail: string; covered?: boolean } = { ok: false, detail: 'no PILE_IN offered' };
          const tried: string[] = [];
          for (const c of [...cands.filter((u2) => !/BATTLEWAGON|TRUKK|DREAD|KANS/.test(u2)), ...cands].filter((x, i, a) => a.indexOf(x) === i).slice(0, 6)) {
            uid = c;
            res = await boardMove(r, 'Pile in', c, `${spec.id}-pile-in`);
            if (res.ok) break;
            tried.push(`${c}: ${res.detail}`);
          }
          if (tried.length && res.ok) res.detail += ` (first tried ${tried.join('; ')})`;
          await shot('pile-in-done');
          row('Pile In step (11e): a pile-in move dragged on the board, Confirm move', res.ok ? 'PASS' : res.covered ? 'BLOCKED' : 'FAIL', `${uid}: ${res.detail}`, res.ok ? undefined : 'Z2 / Y5 (board move)');
          continue;
        }
        if (await clickFoot(r)) continue;
        // no decline: the 11e OVERRUN fight's extra pile-in (12.06, a 'pile_in' room decision for the active fighter)
        const ou = s.avail.find((a: Obj) => a.type === 'PILE_IN')?.unit ?? '';
        if (ou && !p.notes.includes(`overrun:${ou}`)) {
          p.notes.push(`overrun:${ou}`);
          await shot('overrun-pile-in-prompt');
          const res = await boardMove(r, 'Pile in', ou, `${spec.id}-overrun`);
          if (res.ok) {
            if (!r.overrunDone) row('Overrun fight (12.06): the extra pile-in move (no decline offered), dragged + Confirm move', 'PASS', `${ou}: ${res.detail}`);
            r.overrunDone = true;
            continue;
          }
          // no legal drag (no pile-in target within 5"): Confirm move with nothing dragged (Y5 7f08e26f: on when the
          // engine accepts empty movements, "…or Confirm to stay where they are") sends PILE_IN {movements: {}}
          const before = (await snap(page)).lastSeq;
          await prompt(page).locator('[data-uk-board]', { hasText: new RegExp(esc(unitName(await roomState(page), ou)), 'i') }).first().click().catch(() => undefined);
          await page.waitForTimeout(250);
          // Godot's PileInDialog "Skip (No Movement)" when the prompt has it, else Confirm move with nothing dragged
          const sk = prompt(page).locator('[data-uk-submit="board-stay"]').first();
          const skip = (await sk.count()) > 0 && (await sk.isVisible());
          const cm = skip ? sk : prompt(page).locator('[data-uk-submit="board"]').first();
          const on = (await cm.count()) > 0 && !(await cm.isDisabled());
          const status = `${skip ? `[${String(await sk.textContent()).trim()}] ` : ''}${String(await prompt(page).locator('[data-uk-board-status]').first().textContent().catch(() => '')).trim()}`;
          if (on) await cm.click();
          await page.waitForTimeout(400);
          const lg = (await roomLog(page, before)).find((e) => e.action.type === 'PILE_IN');
          await shot('overrun-no-move-confirmed');
          const okNm = !!lg && Object.keys(lg.action.movements ?? {}).length === 0;
          row('G11: Overrun fight (12.06): extra pile-in with no pile-in target in range -> Skip (No Movement) / Confirm move without moving', okNm ? 'PASS' : 'FAIL', `${ou}: drag: ${res.detail}; ${skip ? 'Skip (No Movement)' : 'Confirm move'} ${on ? 'enabled' : 'disabled'} ("${status}"); recorded ${lg ? `PILE_IN ${lg.action.unit_id} movements ${JSON.stringify(lg.action.movements ?? {})}` : 'nothing'}`, okNm ? undefined : 'Y5 (ui-kit PileInDialog no-move Confirm)');
          if (!okNm) {
            await page.evaluate((u: string) => (window as any).__game.play.mounted.ui.run({ type: 'PILE_IN', unit_id: u, actor_unit_id: u, movements: {} }), ou);
            BYPASSES.push(`${r.dev}: overrun PILE_IN ${ou} with no movements (${spec.id})`);
            await page.waitForTimeout(400);
          }
          continue;
        }
        break;
      }
      if (pr.board.length && /consolid/i.test(t)) {
        if ((core || dd) && !p.consDone) {
          p.consDone = true;
          if (core) {
            await stepSectionCheck(r, 'CONSOLIDATE', s, shot, row);
            await phaseDamageCheck(r, p.woundsAtStart ?? {}, shot, row);
          }
          const st0c = await roomState(page);
          const cands: string[] = s.avail.filter((a: Obj) => a.type === 'CONSOLIDATE').map((a: Obj) => a.unit).filter((u2: string) => pr.board.some((x: string) => x.includes(unitName(st0c, u2)) && !/onto/i.test(x)));
          await shot('consolidate-prompt');
          let uid = '';
          let res: { ok: boolean; detail: string; covered?: boolean } = { ok: false, detail: 'no CONSOLIDATE offered' };
          const tried: string[] = [];
          for (const c of [...cands.filter((u2) => !/BATTLEWAGON|TRUKK|DREAD|KANS/.test(u2)), ...cands].filter((x, i, a) => a.indexOf(x) === i).slice(0, 6)) {
            uid = c;
            res = await boardMove(r, 'Consolidate', c, `${spec.id}-consolidate`);
            if (res.ok) break;
            tried.push(`${c}: ${res.detail}`);
          }
          if (tried.length && res.ok) res.detail += ` (first tried ${tried.join('; ')})`;
          await shot('consolidate-done');
          row('Consolidate step (11e): a consolidation move dragged on the board, Confirm move', res.ok ? 'PASS' : res.covered ? 'BLOCKED' : 'FAIL', `${uid}: ${res.detail}; the prompt's moves: ${pr.board.join(' | ')}`, res.ok ? undefined : 'Z2 / Y5 (board move)');
          // objective mode (11e: a unit that cannot end in engagement consolidates onto an objective): its own prompt option
          const s3 = await snap(page);
          if (!core) continue;
          const onto = (s3.prompt?.board ?? []).find((x: string) => /onto/i.test(x));
          const ou = onto ? s3.avail.filter((a: Obj) => a.type === 'CONSOLIDATE').map((a: Obj) => a.unit).find((u2: string) => onto.includes(unitName(st0c, u2))) : undefined;
          if (onto && ou) {
            const res2 = await boardMove(r, 'Consolidate', ou, `${spec.id}-consolidate-objective`, true);
            await shot('consolidate-objective-done');
            const st3 = await roomState(page);
            row('Consolidate step (11e), objective mode: "onto <objective>" dragged, Confirm move', res2.ok ? 'PASS' : res2.covered ? 'BLOCKED' : 'FAIL', `${ou} [${onto}]: ${res2.detail}; objectives controlled ${JSON.stringify(st3.board?.objective_control ?? st3.meta?.objective_control ?? '')}`.slice(0, 600), res2.ok ? undefined : 'Z2 / Y5 (board move)');
          } else row('Consolidate step (11e), objective mode', 'FAIL', `no "onto <objective>" option offered here (${(s3.prompt?.board ?? []).join(' | ') || 'no prompt'})`);
          continue;
        }
        if (await clickFoot(r)) continue;
      }
      // the attack dialog (weapon -> target, Confirm); it is shown again while ROLL_DICE is owed (a UI gap, see the report)
      if (pr.assign) {
        if (s.phaseActions.includes('ROLL_DICE')) {
          if (!p.notes.includes('stale-assign')) {
            p.notes.push('stale-assign');
            toControls = true;
            if (core) {
              await shot('stale-attack-dialog');
              row('G9: Attack dialog after a reactive window (enemy_targets_unit_fight answered)', 'FAIL', 'the prompt shows the attack dialog again with Confirm (Confirm re-sends ASSIGN_ATTACKS + CONFIRM_AND_RESOLVE_ATTACKS and re-opens the same window: a loop) while the engine owes ROLL_DICE; "Roll dice" is only in the Controls panel (#phase-actions)', 'Y5 (ui-kit AttackAssignmentDialog in pendingRequests) / Y4');
            }
          }
          toControls = true;
        } else {
        const fighter = s.fight.active;
        const want = dd ? 'U_BATTLEWAGON_A' : p.targets[fighter];
        const st = await roomState(page);
        const sels = prompt(page).locator('select[data-uk-assign]');
        const k = await sels.count();
        const chosen: string[] = [];
        for (let i = 0; i < k; i++) {
          const opts = (await sels.nth(i).locator('option').evaluateAll((os: any[]) => os.map((o) => ({ v: o.value, t: o.textContent })))) as Obj[];
          const o = opts.find((x) => x.v === want) ?? opts.find((x) => x.v === p.targets[fighter]) ?? opts[0];
          if (o) { await sels.nth(i).selectOption(o.v); chosen.push(String(o.t)); }
        }
        const first = core && !seen.assign;
        if (first) await shot('attack-dialog');
        const before = s.lastSeq;
        await prompt(page).locator('[data-uk-submit="assign"]').click();
        await page.waitForTimeout(500);
        if (first) {
          seen.assign = fighter;
          const log = await roomLog(page, before);
          row('Attack assignment: the attack dialog (each weapon -> a target), Confirm', log.some((e) => e.action.type === 'ASSIGN_ATTACKS') && log.some((e) => e.action.type === 'CONFIRM_AND_RESOLVE_ATTACKS') ? 'PASS' : 'FAIL', `${unitName(st, fighter)}: ${k} weapon row(s) -> ${[...new Set(chosen)].join(', ')}; recorded ${log.map((e) => `${e.action.type}${e.action.weapon_id ? `(${e.action.weapon_id} -> ${e.action.target_id})` : ''}`).join(', ')}`);
        }
        continue;
        }
      }
      // the Sweeping Advance / Acrobatic Escape prompt
      if (!toControls && /Sweeping|Acrobatic|escape/i.test(t) && sweep && !seen.sweep) {
        seen.sweep = true;
        await shot('escape-prompt');
        row('SWEEPING ADVANCE / ACROBATIC ESCAPE: prompt shown', 'PASS', `prompt "${pr.title}" [${pr.buttons.join('] [')}] (engine: ${s.avail.map((a: Obj) => `${a.type}/${a.unit}`).join(', ')})`);
        if (await clickFoot(r)) { await shot('escape-declined'); continue; }
      }
      // anything else: decline (the foot button), else its first option
      if (!toControls && pr.foot && (await clickFoot(r))) continue;
      if (!toControls && pr.buttons.length) {
        await prompt(page).locator('button[data-uk-action]').first().click().catch(() => undefined);
        await page.waitForTimeout(300);
        continue;
      }
    }
    // ── the board panel's AttackAssignmentDialog (target -> Fight!: one BATCH_FIGHT_ACTIONS assign + confirm + roll) ──
    if (!toControls && s.aad && !s.aad.disabled && s.avail.some((a: Obj) => a.type === 'ASSIGN_ATTACKS_UI')) {
      const fighter = s.fight.active;
      const want = dd ? 'U_BATTLEWAGON_A' : p.targets[fighter];
      const st = await roomState(page);
      const tgt = s.aad.targets.find((t: Obj) => t.id === want) ?? s.aad.targets.find((t: Obj) => t.id === p.targets[fighter]);
      const key = `aad:${fighter}@${s.lastSeq}`;
      if (p.notes.includes(key)) {
        // G9: the same dialog after its Fight! (nothing recorded, or the dialog re-raised): a loop
        if (!p.notes.includes('aad-loop') && !p.notes.includes('ea-only')) {
          p.notes.push('aad-loop');
          await shot('attack-dialog-again');
          row('G9: the attack dialog closes after Fight! (no second ASSIGN + CONFIRM)', 'FAIL', `${unitName(st, fighter)}: the board panel's AttackAssignmentDialog is still up with Fight! enabled at #${s.lastSeq}`, 'Y4 (board attack dialog) / Y5');
        }
        toControls = true;
      } else {
        p.notes.push(key);
        const first = core && !seen.assign;
        if (tgt && !tgt.on) await clickBoardPanel(r, `button[data-ui="aad-target"][data-target="${tgt.id}"]`);
        // Deadly Demise: every section of the fighter at the Battlewagon (All to Target), else each keeps its default target
        if (dd && tgt?.id === 'U_BATTLEWAGON_A') await clickBoardPanel(r, 'button[data-ui="aad-all"]:not([disabled])');
        if (first) await shot('attack-dialog');
        const before = s.lastSeq;
        // a fighter with no regular melee weapon, only Extra Attacks ones (11e Kill Rig): the dialog lists no weapon row
        const eaUnit = await page.evaluate(() => {
          const d = document.querySelector('#board-host #AttackAssignmentDialog');
          return !!d && !!d.querySelector('.aad-ea') && d.querySelectorAll('button[data-ui="aad-weapon"]').length === 0;
        });
        const why = await clickBoardPanel(r, 'button[data-ui="aad-confirm"]');
        if (why) {
          // covered (phone): the DOM click the covered button would have sent
          await page.evaluate(() => (document.querySelector('#board-host button[data-ui="aad-confirm"]') as HTMLElement | null)?.click());
          BYPASSES.push(`${r.dev}: attack dialog Fight! clicked through the DOM (covered: ${why.slice(0, 80)}; ${spec.id})`);
        }
        await page.waitForTimeout(500);
        let log = await roomLog(page, before);
        // a unit whose melee weapons are ALL Extra Attacks (11e Kill Rig): the dialog refuses Fight! ("assign a regular
        // weapon first"), as Godot's AttackAssignmentDialog._on_confirmed does (AttackAssignmentDialog.gd:2782); Godot's AI
        // fights it with those weapons (G-FIGHT-ORKS ab_fight_rokkit_charge_warpath) and the engine accepts that
        const eaOnly = log.length === 0 && (await page.evaluate(() => /IN ADDITION to another weapon/.test(document.querySelector('#board-host #AttackAssignmentDialog')?.textContent ?? '')));
        if (eaUnit && !eaOnly) {
          await shot('extra-attacks-only-fought');
          row('Attack dialog: a unit whose melee weapons are all Extra Attacks can fight (Fight!)', log.length ? 'PASS' : 'FAIL', `${unitName(st, fighter)} (no regular melee weapon): Fight! recorded ${log.map((e) => `${e.action.type}${e.action.type === 'BATCH_FIGHT_ACTIONS' ? ` [${(e.action.sub_actions ?? []).filter((x: Obj) => x.type === 'ASSIGN_ATTACKS').map((x: Obj) => x.weapon_id).join(', ')}]` : ''}`).join(', ') || 'nothing'}`, log.length ? undefined : 'Y4 (board attack-dialog.ts)');
        }
        if (eaOnly) {
          await shot('extra-attacks-only-refused');
          row('Attack dialog: a unit whose melee weapons are all Extra Attacks can fight (Fight!)', 'FAIL', `${unitName(st, fighter)}: Fight! records nothing; the dialog says "Extra Attacks weapons must be used IN ADDITION to another weapon — assign a regular weapon first" and lists no regular weapon (every melee weapon of the unit has [EXTRA ATTACKS] in the 11e data), so the player can only go Back. Godot's dialog does the same (AttackAssignmentDialog.gd:2782); its AI fights with them`, 'Y4 (board attack-dialog.ts, a copied Godot dialog defect)');
          await page.evaluate(([u, t]: [string, string]) => {
            const ui = (window as any).__game.play.mounted.ui;
            const st0 = ui.session.state;
            const pl = Number(st0.units[u].owner);
            const ws = (st0.units[u].meta?.weapons ?? []).filter((w: any) => String(w.type ?? '').toLowerCase() === 'melee').map((w: any) => String(w.name));
            ui.run({ type: 'BATCH_FIGHT_ACTIONS', player: pl, sub_actions: [...ws.map((w: string) => ({ type: 'ASSIGN_ATTACKS', unit_id: u, target_id: t, weapon_id: w, attacking_models: [], player: pl })), { type: 'CONFIRM_AND_RESOLVE_ATTACKS', player: pl }, { type: 'ROLL_DICE', player: pl }] });
          }, [fighter, tgt?.id ?? s.aad.targets[0]?.id ?? ''] as [string, string]);
          BYPASSES.push(`${r.dev}: BATCH_FIGHT_ACTIONS for the all-Extra-Attacks ${fighter} (dialog refuses Fight!; ${spec.id})`);
          await page.waitForTimeout(500);
          log = await roomLog(page, before);
          p.notes.push('ea-only');
          if (!first) continue;
        }
        const subs = log.flatMap((e) => (e.action.type === 'BATCH_FIGHT_ACTIONS' ? (e.action.sub_actions ?? []).map((x: Obj) => x.type) : [e.action.type]));
        const ok = subs.includes('ASSIGN_ATTACKS') && subs.includes('CONFIRM_AND_RESOLVE_ATTACKS');
        const s2 = await snap(page);
        if (first) {
          seen.assign = fighter;
          await shot('attack-dialog-confirmed');
          row('Attack assignment: the attack dialog (board panel: target -> Fight!)', why ? 'BLOCKED' : ok ? 'PASS' : 'FAIL', why ? `Fight! cannot be pressed: ${why.slice(0, 240)}` : `${unitName(st, fighter)} -> ${tgt?.text ?? '(dialog default)'}; recorded ${log.map((e) => e.action.type).join(', ') || 'nothing'} [${subs.join(', ')}]`, why ? 'Y5 / Y4 (phone layout)' : ok ? undefined : 'Y4 (board attack dialog)');
          // the hit dice (the batch's ROLL_DICE) and Z4-10: with the hits paused no attack dialog / #weapons again
          seen.hits = true;
          const dl = ((await roomState(page)).phase_state?.fight?.dice_log ?? []) as Obj[];
          await shot('dice-hits');
          row('Resolution: Roll dice (hit dice shown)', dl.some((d) => /hit/.test(String(d.context))) ? 'PASS' : 'FAIL', dl.filter((d) => /hit/.test(String(d.context))).slice(-1).map((d) => `${d.context} ${(d.rolls_raw ?? []).join('')} -> ${d.successes ?? '?'} hits @${d.threshold} (ROLL_DICE in Fight!'s BATCH_FIGHT_ACTIONS, as Godot's FightController._on_attacks_confirmed)`).join(' | ') || 'no hit dice');
          await lateAssignCheck(r, fighter, shot, row);
          row('G9: the attack dialog closes after Fight! (no second ASSIGN + CONFIRM)', s2.aad && !s2.aad.disabled && s2.avail.some((a: Obj) => a.type === 'ASSIGN_ATTACKS_UI') && (s2.fight.active === fighter) && (await roomState(page)).phase_state?.fight?.confirmed_attacks?.length ? 'FAIL' : 'PASS', `after Fight!: board dialog ${s2.aad ? `still shown (Fight! ${s2.aad.disabled ? 'disabled' : 'enabled'})` : 'gone'}; prompt ${s2.prompt ? `"${s2.prompt.title}" [${s2.prompt.buttons.join('] [')}]` : 'none'}; Controls ${s2.phaseActions.join(',') || 'none'}`);
        }
        continue;
      }
    }
    // ── the Controls panel: dice steps, phase steps ──
    let pressed = false;
    for (const t of ['ROLL_DICE', 'CONTINUE_TO_WOUNDS', 'CONTINUE_TO_SAVES', 'APPLY_MELEE_SAVES', 'ALLOCATE_SAVES', 'SWEEPING_ADVANCE', 'END_PILE_IN', 'END_CONSOLIDATION', 'END_FIGHT']) {
      // the step / phase ends: Godot ends them from the phase bar only (Main's phase-action button; the board lists no
      // END_* under the app's HUD), so ui-kit's phase bar End + its End-Phase gate (end-phase.ts, Y5 f026718c)
      if (t.startsWith('END_')) {
        if (!s.avail.some((a: Obj) => a.type === t)) continue;
        const before = s.lastSeq;
        const label = await pressEndPhase(page);
        await page.waitForTimeout(400);
        const log = await roomLog(page, before);
        if (log.some((e) => String(e.action.type).startsWith('END_'))) {
          if (!seen[`bar:${t}`]) {
            seen[`bar:${t}`] = true;
            row(`Phase bar: ${t} from the End button ("${label}")`, 'PASS', `recorded ${log.map((e) => e.action.type).join(', ')}`);
          }
          pressed = true;
          break;
        }
        if (s.phaseActions.includes(t) && (await clickPhaseAction(r, t))) {
          BYPASSES.push(`${r.dev}: ${t} from the board's Controls button (the phase bar End "${label}" recorded nothing; ${spec.id})`);
          pressed = true;
          break;
        }
        continue;
      }
      if (!s.phaseActions.includes(t)) continue;
      const before = s.lastSeq;
      r.coveredClick = '';
      pressed = await clickPhaseAction(r, t);
      if (!pressed && r.coveredClick) {
        // the button is there but something covers it (phone: the stale attack dialog over the Controls tab)
        if (!r.coveredRows.has(t)) {
          r.coveredRows.add(t);
          await shot(`${t.toLowerCase()}-covered`);
          row(`G10: Controls: ${t} reachable`, 'BLOCKED', `the Controls panel's ${t} button cannot be pressed: ${r.coveredClick.slice(0, 260)}; the prompt over it offers only Confirm (re-assigns attacks: the loop above) and Skip (gives up the attacks)`, 'Y5 (the stale AttackAssignmentDialog covers the HUD tabs) / Y4');
        }
        await page.evaluate((ty: string) => { const ui = (window as any).__game.play.mounted.ui; const a = ui.available().actions.find((x: any) => x.type === ty); if (a) ui.run(a); }, t);
        BYPASSES.push(`${r.dev}: ${t} run on the board session (button covered; ${spec.id})`);
        await page.waitForTimeout(400);
        pressed = true;
      }
      if (core && t === 'ROLL_DICE' && !seen.hits) {
        seen.hits = true;
        await shot('dice-hits');
        const st = await roomState(page);
        const dl = (st.phase_state?.fight?.dice_log ?? []) as Obj[];
        const log = await roomLog(page, before);
        row('Resolution: Roll dice (hit dice shown)', r.coveredClick ? 'BLOCKED' : log.some((e) => e.action.type === 'ROLL_DICE') && dl.some((d) => /hit/.test(String(d.context))) ? 'PASS' : 'FAIL', dl.filter((d) => /hit/.test(String(d.context))).slice(-1).map((d) => `${d.context} ${(d.rolls_raw ?? []).join('')} -> ${d.successes ?? '?'} hits @${d.threshold}`).join(' | ') || 'no hit dice');
        await lateAssignCheck(r, String(st.phase_state?.fight?.active_fighter_id ?? ''), shot, row);
      } else if (core && t === 'CONTINUE_TO_WOUNDS' && !seen.wounds) {
        seen.wounds = true;
        await shot('dice-wounds');
        const st = await roomState(page);
        const dl = (st.phase_state?.fight?.dice_log ?? []) as Obj[];
        row('Resolution: Continue to wounds (wound dice shown)', r.coveredClick ? 'BLOCKED' : dl.some((d) => /wound/.test(String(d.context))) ? 'PASS' : 'FAIL', dl.filter((d) => /wound/.test(String(d.context))).slice(-1).map((d) => `${d.context} ${(d.rolls_raw ?? []).join('')} -> ${d.successes ?? '?'} wounds @${d.threshold}`).join(' | ') || 'no wound dice');
      }
      break;
    }
    if (pressed) continue;
    // ── a Stratagems-panel card (USE_STRATAGEM): tap its target on the board, then the row's Use button ──
    if (spec.use?.type === 'panel' && !p.used && s.avail.some((a: Obj) => a.type === 'SELECT_FIGHTER')) {
      const tu = spec.use.target!;
      const st = await roomState(page);
      const cp = st.players[String(s.seat)].cp;
      await tapUnit(r, tu);
      await page.waitForTimeout(350);
      const li = page.locator(`li.uk-strat[data-uk-strat="${spec.use.sid}"]`).first();
      if (!(await li.count())) {
        await shot('panel-missing');
        row(`${spec.row}: offer visible`, 'FAIL', `no Stratagems-panel row for ${spec.use.sid}`, 'Y5 (ui-kit Stratagems panel)');
        p.used = { failed: true };
        break;
      }
      if (!(await li.isVisible())) {
        const tab = page.locator('.uk-hud button', { hasText: /^Stratagems$/ }).first();
        if (await tab.count()) await tab.click().catch(() => undefined);
      }
      await li.scrollIntoViewIfNeeded().catch(() => undefined);
      const status = String(await li.locator('.uk-strat-status').textContent()).trim();
      const use = li.locator('button[data-uk-action]');
      const enabled = (await use.count()) && !(await use.first().isDisabled());
      await shot('offer');
      row(`${spec.row}: offer visible`, enabled ? 'PASS' : 'FAIL', `${unitName(st, tu)} tapped; Stratagems panel row "${String(await li.locator('.uk-strat-name').textContent())}" status "${status}", Use ${enabled ? 'enabled' : 'disabled'}`, enabled ? undefined : 'Y5 (ui-kit Stratagems panel)');
      if (!enabled) { p.used = { failed: true }; break; }
      const before = s.lastSeq;
      await use.first().click();
      await page.waitForTimeout(500);
      // the target picker (Godot's stratagem "Select your unit" step): the tapped unit's button
      let picked = '';
      const pick = prompt(page).locator('button[data-uk-action]', { hasText: new RegExp(`^\\s*${esc(unitName(st, tu))}\\s*$`) }).first();
      if ((await roomLog(page, before)).length === 0 && (await pick.count())) {
        await shot('target-picker');
        picked = ` -> picker "${String(await prompt(page).locator('h3').first().textContent()).trim()}" [${unitName(st, tu)}]`;
        await pick.click();
        await page.waitForTimeout(500);
      }
      const log = await roomLog(page, before);
      const u2 = log.find((e) => e.action.type === 'USE_STRATAGEM' && e.action.stratagem_id === spec.use!.sid);
      const st2 = await roomState(page);
      await shot('used');
      row(`${spec.row}: use`, u2 ? 'PASS' : 'FAIL', u2 ? `Use${picked} -> USE_STRATAGEM ${u2.action.stratagem_id} on ${u2.action.target_unit_id}; CP P${s.seat} ${cp} -> ${st2.players[String(s.seat)].cp}` : `nothing recorded (${log.map((e) => e.action.type).join(',')}; board error "${await page.evaluate(() => (window as any).__game.play.mounted.ui.error ?? '')}")`);
      if (!u2) { p.used = { failed: true }; break; }
      p.used = u2.action;
      afterUseDice = (st2.phase_state?.fight?.dice_log ?? []).length;
      if (spec.effect) { const e = spec.effect(st2, u2.action); if (e[0]) p.notes.push(`effect-ok: ${e[1]} (right after the use)`); }
      continue;
    }
    // ── fight selection: tap the unit on the board, then its Select button ──
    const sf = s.avail.filter((a: Obj) => a.type === 'SELECT_FIGHTER');
    if (sf.length && core && !p.notes.includes('banner-checked')) {
      p.notes.push('banner-checked');
      await bannerSequenceCheck(r, s, shot, row);
    }
    if (sf.length) {
      const can: string[] = sf.map((a: Obj) => a.unit);
      const u = spec.use;
      const wantUse = u?.type === 'window' && u.window === 'unit_selected_to_fight' && !p.used ? (u.target ?? '') : '';
      let pick = (wantUse && can.includes(wantUse) ? wantUse : '') || p.fighters.find((x) => can.includes(x) && !s.fight.fought.includes(x)) || can[0];
      if (dd) pick = can.find((x) => p.targets[x] === 'U_BATTLEWAGON_A') ?? pick;
      const stepName = (/\((\w+) step/.exec(sf[0].d) ?? [])[1] ?? '';
      await tapUnit(r, pick);
      await page.waitForTimeout(250);
      // the tapped unit's own Select (the unit actions): the fighter-selection panel (#fight-select, Y4) lists every fighter too
      const b = page.locator(`#board-host #actions button[data-action-type="SELECT_FIGHTER"][data-unit="${pick}"]:not([disabled])`).first();
      if (!(await b.count())) {
        await shot('no-select-button');
        row(`Fight selection: tap ${pick}, then Select`, 'FAIL', `no SELECT_FIGHTER button after tapping ${pick} (offered ${can.join(',')})`, 'Z2 (board)');
        break;
      }
      const first = core && !seen.select;
      if (first) await shot('select-fighter');
      const before = s.lastSeq;
      await b.scrollIntoViewIfNeeded().catch(() => undefined);
      await b.click();
      await page.waitForTimeout(450);
      const log = await roomLog(page, before);
      const sel = log.find((e) => e.action.type === 'SELECT_FIGHTER');
      if (first) {
        seen.select = pick;
        row('Fight order: tap a unit on the board, then Select (SELECT_FIGHTER)', sel?.action.unit_id === pick ? 'PASS' : 'FAIL', `P${s.seat} tapped ${pick} (offered: ${can.join(', ')}; selection step "${stepName}") -> recorded ${sel ? `SELECT_FIGHTER ${sel.action.unit_id}` : 'nothing'}`);
      }
      if (/fights_first/i.test(stepName) && !r.ffDone && sel) {
        r.ffDone = true;
        await shot('fights-first');
        const st = await roomState(page);
        const charged = Object.entries<Obj>(st.units).filter(([, x]) => x.flags?.charged_this_turn).map(([id]) => id);
        const ffUnits = Object.entries<Obj>(st.units).filter(([, x]) => x.flags?.fights_first).map(([id]) => id);
        row('Fights First: the Fights First step offers only the Fights First units; tap + Select', can.every((x) => ffUnits.includes(x)) && sel.action.unit_id === pick ? 'PASS' : 'FAIL', `${spec.id}: selection step "${stepName}" offers ${can.join(', ')} (fights_first flag: ${ffUnits.join(', ') || 'none'}; charged: ${charged.join(', ') || 'none'}) -> SELECT_FIGHTER ${sel.action.unit_id}`);
      }
      continue;
    }
    // ── a unit's own action (Skip) ──
    const ua = s.avail.find((a: Obj) => /^SKIP_UNIT/.test(a.type));
    if (ua) {
      if (ua.unit) await tapUnit(r, ua.unit).catch(() => undefined);
      const b = page.locator(`#board-host button[data-action-type="${ua.type}"]:not([disabled])`).first();
      if (await b.count()) { await b.click(); await page.waitForTimeout(300); continue; }
    }
    await page.waitForTimeout(250);
  }
  // the rows a case still owes
  if (dd && !seen.dd) {
    // the Battlewagon (1 wound left) survived the Custodes' attacks this time: the case's check is not reached (dice)
    const st = await roomState(page);
    const alive = ((st.units?.U_BATTLEWAGON_A?.models ?? []) as Obj[]).filter((m) => m.alive !== false).length;
    row('Deadly Demise: the destroyed Battlewagon rolls; the roll is shown', 'BLOCKED', `not reached: the Battlewagon was not destroyed this run (${alive} model(s) alive at the end; the dice decide it)`, 'Y6 (case setup)');
  }
  if (spec.use && !p.used) {
    const s = await snap(page);
    await shot('never-offered');
    row(`${spec.row}: offer visible`, 'FAIL', `the ${spec.use.window ?? spec.use.type} offer ${spec.use.sid ?? ''} (target ${spec.use.target ?? '?'}) never reached its seat's prompt (stopped at #${s.lastSeq}, phase ${s.phase}${p.notes.length ? `; ${p.notes.join('; ')}` : ''})`);
  }
  if (p.used && !p.used.failed && !effectDone) {
    const st = await roomState(page);
    const eff: [boolean, string] = spec.effect ? spec.effect(st, p.used) : [true, `${p.used.type} recorded`];
    const early = p.notes.find((n) => n.startsWith('effect-ok:'));
    await shot('effect');
    row(`${spec.row}: effect`, eff[0] || early ? 'PASS' : 'FAIL', eff[0] ? eff[1] : (early?.slice(11) ?? eff[1]));
  }
}

async function device(name: 'desktop' | 'phone', only: Set<string> | null): Promise<void> {
  mkdirSync(join(OUT, name), { recursive: true });
  const opts = name === 'phone' ? { ...devices['iPhone 13'], deviceScaleFactor: 2 } : { viewport: { width: 1280, height: 800 }, deviceScaleFactor: 2 };
  const ctx = await pinned(browser.newContext(opts));
  const page = await ctx.newPage();
  page.setDefaultTimeout(15000);
  const r = new Run(page, name);
  r.touch = name === 'phone';
  if (r.touch) r.cdp = await ctx.newCDPSession(page);
  page.on('pageerror', (e: Error) => r.errors.push(String(e)));
  page.on('console', (m: any) => { if (/deadly demise|FightController: (Started pivoting|rotate|Pivot|.*let go where it started)/i.test(m.text())) r.console.push(m.text().slice(0, 200)); });
  page.on('console', (m: any) => { if (m.type() === 'error' && !/favicon|Failed to load resource/.test(m.text())) r.errors.push(`console: ${m.text()}`); });
  const t1 = Date.now();
  for (const spec of specs()) {
    if (only && !only.has(spec.id)) continue;
    const tc = Date.now();
    say(`--- [${name}] ${spec.id}: ${spec.row}`);
    try {
      await runCase(r, spec);
    } catch (e) {
      ROWS.push({ step: spec.row, device: name, result: 'FAIL', detail: `threw: ${e instanceof Error ? (e.stack ?? e.message).split('\n').slice(0, 4).join(' / ') : String(e)}`, shots: [await r.shot(`${spec.id}-threw`).catch(() => '')] });
      say(`FAIL [${name}] ${spec.id} threw: ${e instanceof Error ? e.stack : String(e)}`);
    }
    say(`    ${spec.id} took ${((Date.now() - tc) / 1000).toFixed(1)}s`);
  }
  ROWS.push({ step: 'No page errors', device: name, result: r.errors.length ? 'FAIL' : 'PASS', detail: r.errors.slice(0, 5).join(' / ') || `none (${((Date.now() - t1) / 1000).toFixed(0)}s on this device)`, shots: [] });
  await ctx.close();
}

try {
  const which = arg('device', 'both');
  const only = arg('only', '') ? new Set(arg('only', '').split(',')) : null;
  if (which !== 'phone') await device('desktop', only);
  if (which !== 'desktop') await device('phone', only);
} finally {
  await browser.close();
  await srv.close();
  const rel = (f: string): string => f.replace(`${web}/`, '');
  const md = ['| step | device | result | detail | screenshots |', '|---|---|---|---|---|', ...ROWS.map((x) => `| ${x.step} | ${x.device} | ${x.result}${x.owner ? ` (${x.owner})` : ''} | ${x.detail.replace(/\|/g, '/')} | ${x.shots.filter(Boolean).map(rel).join('<br>')} |`)].join('\n');
  mkdirSync(OUT, { recursive: true });
  writeFileSync(join(OUT, 'report.md'), `${md}\n\nBypasses (harness answers for BLOCKED steps, never counted as a pass):\n${BYPASSES.map((b) => `- ${b}`).join('\n') || '- none'}\n`);
  const fail = ROWS.filter((x) => x.result === 'FAIL').length;
  const blocked = ROWS.filter((x) => x.result === 'BLOCKED').length;
  say(`${ROWS.length - fail - blocked} PASS, ${blocked} BLOCKED, ${fail} FAIL; ${BYPASSES.length} bypass(es); report ${join(OUT, 'report.md')}`);
  process.exit(fail === 0 ? 0 : 1);
}
