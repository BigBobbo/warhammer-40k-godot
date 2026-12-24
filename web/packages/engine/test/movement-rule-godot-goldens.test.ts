// Movement phase rule oracle (Orks / Adeptus Custodes rule effects): the goldens of
// 40k/tools/parity/export_movement_rule_goldens.gd, Godot's real MovementPhase on the codex test
// saves (test/fixtures/godot-movement-rule-goldens.json.gz). Per case the engine does what the
// exporter did, from the same save:
//   - usage reset, 6 CP each, the test seed;
//   - COMMAND entry, the case's data-only prep (detachments, CP, explicit model positions,
//     enhancements, flags), MOVEMENT entry. Phase completion is held like the exporter's
//     (PhaseManager._on_phase_completed disconnected); the handler's own completionHold (the
//     Custodes phase_end window) still runs first, as the exporter calls cus11e_open_phase_end_window.
// Then it dispatches every action Godot ran, in order (stratagem / ability window answers, the
// staged moves, confirms, END_MOVEMENT: the concrete actions, refusals included). After the entry
// and after each action it compares Godot's digest:
//   - every unit's models (alive, current_wounds, position), flags and status;
//   - CP, the pending stratagem window (id, player, offers + targets);
//   - the MovementPhase members the rules turn on (header.members; phase_state.movement, same names);
//   - the dice_log entries added, the RNG test-seed counter, phase completion;
//   - the action's success.
// Godot's Vector2 values ({_type: 'Vector2', x, y} in the golden) compare as the engine's {x, y}.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { loadSave } from '../src/state/serializer.ts';
import { nodeGzipCodec } from '../src/state/node-codec.ts';
import { applyStateChanges, bumpStateEpoch, dispatch, enterPipeline, exitPipeline, PhaseRegistry, runDeferredCompletions, startPhase, trackState, transitionToPhase, Tx } from '../src/core/index.ts';
import type { Action, DispatchResult, EngineContext, PhaseHandler, State } from '../src/core/index.ts';
import { engineContextFor } from '../src/replay/engine-context.ts';
import { PORTED_PHASE_HANDLERS } from '../src/replay/registry.ts';
import { SeedSource } from '../src/rng/seeds.ts';
import { Phase, UnitStatus } from '../src/state/schema.ts';
import { loadAllFactionStratagemsDiffs } from '../src/stratagems/index.ts';
import { getPendingStratagemWindow, hasPendingStratagemWindow } from '../src/engine/windows/state.ts';

type Obj = { [k: string]: any };

const HOLD = 'test_no_phase_advance';
const SAVES = new URL('../../../../40k/tests/saves/', import.meta.url);
const GOLDENS = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/godot-movement-rule-goldens.json.gz', import.meta.url))).toString('utf8')) as Obj;
const MEMBERS = GOLDENS.header.members as string[];

interface Game {
  ctx: EngineContext;
  state: State;
  done: boolean;
  diceSeen: number;
}

/** The movement handler with PhaseManager._on_phase_completed disconnected, after its own completionHold (phase_end window). */
function heldRegistry(): PhaseRegistry {
  return new PhaseRegistry(PORTED_PHASE_HANDLERS.map((h): PhaseHandler => (h.phase !== Phase.MOVEMENT ? h : { ...h, completionHold: (c, s, tx) => h.completionHold?.(c, s, tx) ?? HOLD })));
}

function note(g: Game, r: Pick<DispatchResult, 'events'>): void {
  for (const e of r.events as Obj[]) if (e.type === 'phase_completion_held' && e.reason === HOLD && e.phase === Phase.MOVEMENT) g.done = true;
}

function game(fixture: string, seed: number): Game {
  const r = loadSave(readFileSync(fileURLToPath(new URL(`${fixture}.w40ksave`, SAVES))), { codec: nodeGzipCodec });
  assert.ok(r.ok, `fixture ${fixture} loads`);
  const state = r.state as State;
  const ctx = engineContextFor({ initialState: state }, {
    registry: heldRegistry(),
    seats: { isAi: () => false, networked: false },
    seeds: new SeedSource({ testModeSeed: seed, counter: 0 }),
    settings: { autoAllocateWounds: true },
    logger: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} },
  });
  return { ctx, state, done: false, diceSeen: 0 };
}

/** PhaseManager.transition_to_phase(phase) outside an action. */
function transition(g: Game, phase: number): void {
  enterPipeline(g.state);
  try {
    trackState(g.state);
    const tx = new Tx(g.state);
    transitionToPhase(g.ctx, g.state, tx, phase);
    runDeferredCompletions(g.ctx, g.state, tx);
    note(g, tx);
  } finally {
    exitPipeline(g.state);
  }
}

/** export_movement_rule_goldens.gd _apply_prep: the same data-only writes, in the same order. */
function applyPrep(g: Game, prep: Obj): void {
  const s = g.state as Obj;
  for (const [p, det] of Object.entries<string>(prep.detachments ?? {})) {
    s.factions[p].detachment = det;
    applyStateChanges(g.state, loadAllFactionStratagemsDiffs(g.ctx, g.state));
  }
  if (prep.unready === true) {
    const rnd = Math.trunc(Number(s.meta.battle_round ?? 1));
    for (const u of Object.values<Obj>(s.units)) {
      if (u.flags === null || typeof u.flags !== 'object' || Array.isArray(u.flags)) u.flags = {};
      delete u.flags.cus11e_readied;
      u.flags.cus11e_master_of_katahs_round = rnd;
    }
    if (s.units.U_TRAJANN_A !== undefined) s.units.U_TRAJANN_A.flags.moment_shackle_used = true;
  }
  for (const [p, cp] of Object.entries<number>(prep.cp ?? {})) s.players[p].cp = Math.trunc(cp);
  for (const [uid, pts] of Object.entries<number[][]>(prep.place ?? {})) {
    const models: Obj[] = s.units[uid].models ?? [];
    for (let i = 0; i < Math.min(pts.length, models.length); i++) models[i].position = { x: Number(pts[i][0]), y: Number(pts[i][1]) };
  }
  for (const [uid, rtype] of Object.entries<string>(prep.reserves ?? {})) {
    const u = s.units[uid];
    u.status = UnitStatus.IN_RESERVES;
    u.reserve_type = rtype;
    for (const m of u.models ?? []) m.position = null;
  }
  for (const [uid, list] of Object.entries<[number, Obj][]>(prep.models ?? {})) {
    const ms: Obj[] = s.units[uid].models ?? [];
    for (const [i, fields] of list) for (const [k, v] of Object.entries(fields)) ms[i][k] = v !== null && typeof v === 'object' ? structuredClone(v) : v;
  }
  for (const [uid, tid] of Object.entries<string>(prep.embark ?? {})) {
    const u = s.units[uid];
    u.embarked_in = tid;
    u.status = UnitStatus.DEPLOYED;
    for (const m of u.models ?? []) m.position = null;
    const td: Obj = s.units[tid].transport_data ?? {};
    const lst: string[] = [...(td.embarked_units ?? [])];
    if (!lst.includes(uid)) lst.push(uid);
    td.embarked_units = lst;
    s.units[tid].transport_data = td;
  }
  for (const [uid, list] of Object.entries<string[]>(prep.enhancements ?? {})) s.units[uid].meta.enhancements = [...list];
  for (const [uid, f] of Object.entries<Obj>(prep.flags ?? {})) {
    const flags = s.units[uid].flags ?? {};
    Object.assign(flags, f);
    s.units[uid].flags = flags;
  }
  bumpStateEpoch(g.state); // direct writes, like Godot's (core/epoch.ts)
}

/** Godot's JSON forms -> the engine's: Vector2 {_type, x, y} -> {x, y}. */
function norm(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(norm);
  if (v !== null && typeof v === 'object') {
    const o = v as Obj;
    if (o._type === 'Vector2') return { x: o.x, y: o.y };
    const out: Obj = {};
    for (const [k, x] of Object.entries(o)) out[k] = norm(x);
    return out;
  }
  return v;
}

function digest(g: Game): Obj {
  const s = g.state as Obj;
  const units: Obj = {};
  for (const [uid, u] of Object.entries<Obj>(s.units)) {
    units[uid] = {
      models: (u.models ?? []).map((m: Obj) => ({ alive: m.alive ?? true, current_wounds: m.current_wounds ?? null, position: m.position ?? null })),
      flags: u.flags ?? {},
      status: u.status ?? null,
    };
  }
  let window: Obj = {};
  if (hasPendingStratagemWindow(g.state)) {
    const pend = getPendingStratagemWindow(g.state) as Obj;
    window = { window_id: String(pend.window_id ?? ''), player: Number(pend.player ?? 0), offers: ((pend.offers ?? []) as Obj[]).map((o) => ({ stratagem_id: String(o.stratagem_id ?? ''), targets: ((o.targets ?? []) as Obj[]).map((t) => String(t.unit_id ?? '')) })) };
  }
  const L = (s.phase_state?.movement ?? {}) as Obj;
  const log: Obj[] = (L.dice_log ?? []) as Obj[];
  const dice = log.slice(g.diceSeen);
  g.diceSeen = log.length;
  const members: Obj = {};
  for (const k of MEMBERS) members[k] = L[k] ?? null;
  return {
    units,
    cp: { '1': Number(s.players['1'].cp), '2': Number(s.players['2'].cp) },
    window,
    members,
    dice,
    rng_counter: g.ctx.seeds.counter,
    phase_done: g.done,
    phase: Number(s.meta.phase),
  };
}

/** The first difference between Godot's digest and the engine's (path: godot vs engine), or ''. */
function firstDiff(godot: unknown, engine: unknown, path = ''): string {
  if (godot === engine) return '';
  if (godot === null || engine === null || typeof godot !== 'object' || typeof engine !== 'object') {
    return JSON.stringify(godot) === JSON.stringify(engine) ? '' : `${path}: godot ${JSON.stringify(godot)} vs engine ${JSON.stringify(engine)}`;
  }
  if (Array.isArray(godot) !== Array.isArray(engine)) return `${path}: godot ${JSON.stringify(godot)} vs engine ${JSON.stringify(engine)}`;
  const keys = new Set([...Object.keys(godot as Obj), ...Object.keys(engine as Obj)]);
  for (const k of [...keys].sort()) {
    const d = firstDiff((godot as Obj)[k], (engine as Obj)[k], path === '' ? k : `${path}.${k}`);
    if (d !== '') return d;
  }
  return '';
}

function runCase(c: Obj): void {
  const g = game(String(c.fixture), Number(c.test_seed));
  const s = g.state as Obj;
  s.stratagem_manager = { ...(s.stratagem_manager ?? {}), usage_history: { '1': [], '2': [] }, active_effects: [] };
  s.players['1'].cp = 6;
  s.players['2'].cp = 6;
  s.meta.phase = Phase.COMMAND;
  note(g, startPhase(g.ctx, g.state));
  applyPrep(g, c.prep ?? {});
  assert.equal(g.ctx.seeds.counter, Number(c.rng_counter_before_movement), `${c.name}: RNG counter before the MOVEMENT entry`);
  transition(g, Phase.MOVEMENT);
  g.diceSeen = 0;
  assert.equal(firstDiff(norm(c.entry), digest(g)), '', `${c.name}: MOVEMENT entry`);
  (c.steps as Obj[]).forEach((step, i) => {
    const r = dispatch(g.ctx, g.state, structuredClone(step.action) as Action);
    note(g, r);
    const label = `${c.name} step ${i} ${String(step.action.type)} ${String(step.action.actor_unit_id ?? step.action.stratagem_id ?? '')}`;
    assert.equal(r.success, step.success, `${label}: success (godot error ${JSON.stringify(step.error)} ${JSON.stringify(step.errors)}, engine ${JSON.stringify(r.error ?? r.errors)})`);
    assert.equal(firstDiff(norm(step.digest), digest(g)), '', label);
  });
  assert.equal(g.done, c.phase_done, `${c.name}: phase completed`);
}

const CASES = GOLDENS.cases as Obj[];

test('the Godot movement rule goldens are present', () => {
  assert.equal(GOLDENS.header?.format, 'w40k-movement-rule-goldens');
  assert.ok(CASES.length >= 45, `${CASES.length} cases`);
});

// ── coverage: each case must still exercise what it exists for ──────────

const usedOk = (st: Obj[], key: string): boolean => st.some((s) => s.action.type === 'USE_WINDOW_STRATAGEM' && String(s.action.stratagem_id).includes(key) && s.success);
const refusedUse = (st: Obj[], key: string): boolean => st.some((s) => s.action.type === 'USE_WINDOW_STRATAGEM' && String(s.action.stratagem_id).includes(key) && !s.success);
const declined = (st: Obj[], wid: string): boolean => st.some((s) => s.action.type === 'DECLINE_WINDOW_STRATAGEM' && s.action.window_id === wid && s.success);
const stageRefused = (st: Obj[], uid: string): boolean => st.some((s) => s.action.type === 'STAGE_MODEL_MOVE' && s.action.actor_unit_id === uid && !s.success);
const stageOk = (st: Obj[], uid: string): boolean => st.some((s) => s.action.type === 'STAGE_MODEL_MOVE' && s.action.actor_unit_id === uid && s.success);
const actOk = (st: Obj[], type: string): boolean => st.some((s) => s.action.type === type && s.success);
const actRefused = (st: Obj[], type: string): boolean => st.some((s) => s.action.type === type && !s.success);
const flagEver = (st: Obj[], uid: string, flag: string): boolean => st.some((s) => s.digest.units[uid]?.flags?.[flag] !== undefined && s.digest.units[uid].flags[flag] !== false);

const EXPECT: { [name: string]: (st: Obj[]) => boolean } = {
  da_jump_used: (st) => usedOk(st, 'da_jump') && st.some((s) => s.digest.units.U_WEIRDBOY_A.status === 7),
  da_jump_declined: (st) => declined(st, 'movement_phase_start') && !usedOk(st, 'da_jump'),
  makari_used: (st) => refusedUse(st, 'makari') && usedOk(st, 'makari'),
  fungus_fuel_injection_used: (st) => usedOk(st, 'fungus_fuel_injection') && stageOk(st, 'U_WARBIKERS_A') && flagEver(st, 'U_WARBIKERS_A', 'ork11e_plus_move'),
  fungus_fuel_injection_declined: (st) => declined(st, 'unit_selected_to_move') && stageRefused(st, 'U_WARBIKERS_A'),
  ere_we_go_used: (st) => usedOk(st, 'ere_we_go') && flagEver(st, 'U_BOYZ_B', 'ork11e_ere_we_go'),
  ere_we_go_declined: (st) => declined(st, 'unit_selected_to_move') && !flagEver(st, 'U_BOYZ_B', 'ork11e_ere_we_go'),
  mind_mostly_on_the_mission_used: (st) => usedOk(st, 'mind_mostly_on_the_mission') && stageOk(st, 'U_KOMMANDOS_A'),
  scarper_used: (st) => usedOk(st, 'scarper'),
  scarper_declined: (st) => declined(st, 'enemy_ended_move'),
  where_dya_fink_used: (st) => usedOk(st, 'where_dya_fink'),
  unstoppable_momentum_used: (st) => usedOk(st, 'unstoppable_momentum') && flagEver(st, 'U_TELEMON_A', 'ork11e_mobile'),
  inexorable_used: (st) => usedOk(st, 'inexorable'),
  preternatural_rapidity_used: (st) => usedOk(st, 'preternatural_rapidity'),
  swift_as_the_eagle_used: (st) => usedOk(st, 'swift_as_the_eagle'),
  while_their_backs_are_turned_used: (st) => usedOk(st, 'while_their_backs_are_turned') && stageOk(st, 'U_BOYZ_B'),
  readied_brawlers_used: (st) => usedOk(st, 'readied_brawlers') && actOk(st, 'SKIP_ASSAULT_DISEMBARK'),
  dubious_restraint_used: (st) => usedOk(st, 'dubious_restraint'),
  intimidating_motivation_used: (st) => refusedUse(st, 'intimidating_motivation') && usedOk(st, 'intimidating_motivation') && stageOk(st, 'U_WARBOSS_A'),
  shokk_boosta_used: (st) => usedOk(st, 'shokk_boosta') && stageOk(st, 'U_BIG_MEK_A'),
  shokk_boosta_declined: (st) => declined(st, 'unit_selected_to_move') && !usedOk(st, 'shokk_boosta'),
  supreme_kunnin_used: (st) => refusedUse(st, 'supreme_kunnin') && usedOk(st, 'supreme_kunnin') && stageOk(st, 'U_NAZDREG_A'),
  da_boss_is_watchin_used: (st) => usedOk(st, 'da_boss_is_watchin') && stageOk(st, 'U_BOYZ_C'),
  morgogs_finkin_cap_used: (st) => usedOk(st, 'morgogs_finkin_cap') && stageOk(st, 'U_WARBOSS_A'),
  unceasing_onslaught_used: (st) => usedOk(st, 'unceasing_onslaught') && stageOk(st, 'U_TELEMON_A'),
  at_spears_length_used: (st) => usedOk(st, 'at_spears_length') && stageOk(st, 'U_CUSTODIAN_GUARD_A'),
  impenetrable_bastion_used: (st) => refusedUse(st, 'impenetrable_bastion') && usedOk(st, 'impenetrable_bastion'),
  no_escape_used: (st) => usedOk(st, 'no_escape') && stageOk(st, 'U_BOYZ_B'),
  rapid_reactions_used: (st) => usedOk(st, 'rapid_reactions') && stageOk(st, 'U_BOYZ_B'),
  teleport_shunter_used: (st) => usedOk(st, 'teleport_shunter') && actRefused(st, 'END_MOVEMENT') && actOk(st, 'PLACE_REINFORCEMENT'),
  huntress_eye_used: (st) => refusedUse(st, 'huntress_eye') && usedOk(st, 'huntress_eye'),
  waaagh_free_advance_reroll_used: (st) => actOk(st, 'USE_COMMAND_REROLL') && st.some((s) => (s.digest.dice as Obj[]).some((d) => String(d.result ?? '').includes('(free)'))) && st.every((s) => s.digest.cp['1'] === st[0].digest.cp['1']),
  golden_light_used: (st) => actOk(st, 'CUS11E_SELECT_INGRESS_UNIT') && usedOk(st, 'golden_light') && actOk(st, 'PLACE_REINFORCEMENT') && flagEver(st, 'U_ALLARUS_CUSTODIANS_A', 'cus11e_golden_light'),
  golden_light_declined: (st) => declined(st, 'unit_selected_to_ingress') && actOk(st, 'PLACE_REINFORCEMENT') && !flagEver(st, 'U_ALLARUS_CUSTODIANS_A', 'cus11e_golden_light'),
  calistus_used: (st) => usedOk(st, 'katah_calistus') && stageOk(st, 'U_WITCHSEEKERS_C'),
  calistus_declined: (st) => declined(st, 'unit_selected_to_move') && !usedOk(st, 'katah_calistus') && stageOk(st, 'U_WITCHSEEKERS_C'),
  get_back_in_da_race_used: (st) => refusedUse(st, 'get_back_in_da_race') && usedOk(st, 'get_back_in_da_race') && stageOk(st, 'U_DEFFKILLA_WARTRIKE_A'),
  keep_huntin_used: (st) => refusedUse(st, 'keep_huntin') && usedOk(st, 'keep_huntin') && stageOk(st, 'U_BEASTBOSS_A'),
  dread_power_used: (st) => actOk(st, 'USE_STRATAGEM') && actRefused(st, 'USE_STRATAGEM'),
  delicious_eating_squigs_used: (st) => actOk(st, 'USE_STRATAGEM') && st.some((s) => s.digest.units.U_KOMMANDOS_A.models[0].alive === true),
  whirligig_evasion_used: (st) => usedOk(st, 'whirligig_evasion') && stageOk(st, 'U_DEFFKOPTAS_A'),
  whirligig_evasion_declined: (st) => declined(st, 'enemy_ended_move') && !stageOk(st, 'U_DEFFKOPTAS_A'),
  arae_shrike_ingress_refused: (st) => st.some((s) => s.action.type === 'PLACE_REINFORCEMENT' && !s.success && String(s.error ?? s.errors).includes('Arae-Shrike')),
  deep_strike_arrival_no_arae_shrike: (st) => actOk(st, 'PLACE_REINFORCEMENT'),
  waaagh_free_advance_reroll_declined: (st) => actOk(st, 'DECLINE_COMMAND_REROLL') && !actOk(st, 'USE_COMMAND_REROLL') && stageOk(st, 'U_KOMMANDOS_A'),
};

test('every golden case exercises its feature (Godot ran it)', () => {
  for (const c of CASES) {
    const check = EXPECT[String(c.name)];
    assert.ok(check !== undefined, `no expectation for case ${c.name}`);
    assert.ok(check(c.steps as Obj[]), `${c.name}: the golden does not exercise its feature`);
    assert.equal(c.phase_done, true, `${c.name}: the Movement phase completed in Godot`);
  }
});

for (const c of CASES) {
  test(`Godot MovementPhase rule golden: ${String(c.name)} (${(c.steps as unknown[]).length} actions)`, () => runCase(c));
}
