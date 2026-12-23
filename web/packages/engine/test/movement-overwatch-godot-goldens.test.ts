// FIRE OVERWATCH (15.08) oracle, the end of the opponent's Movement phase: the goldens of
// 40k/tools/parity/export_movement_overwatch_goldens.gd, Godot's real MovementPhase on the Orks
// test save tests/test_fire_overwatch_15_08_11e.gd uses (ork11e_orks_reactive: round 2, P1
// Custodes active, P2 Orks; test/fixtures/godot-movement-overwatch-goldens.json.gz). Per case the
// engine does what the exporter did, from the same save:
//   - usage reset, 6 CP each, the test seed, the case's auto_allocate_wounds setting;
//   - COMMAND entry, the case's data-only prep, MOVEMENT entry. Phase completion is held like the
//     exporter's (PhaseManager._on_phase_completed disconnected); the movement handler's own
//     completionHold (the Custodes phase_end window) still runs first, as the exporter calls
//     cus11e_open_phase_end_window.
// Then it dispatches every action Godot ran, in order (END_MOVEMENT, the movement_phase_end window
// answers, the defender's APPLY_SAVES with the allocation summary Godot built). After the entry
// and after each action it compares Godot's digest:
//   - every unit's models (alive, current_wounds, position) and flags;
//   - CP, the stratagem usage (id, player, target, turn, phase, active player), objective control;
//   - the pending stratagem window (id, player, offers: id, CP cost, rows, secondary kind + options);
//   - the MovementPhase / BasePhase members the flow turns on (phase_state.movement /
//     phase_state.base, same names): see digest();
//   - the dice_log entries added (DICE_KEYS), the RNG test-seed counter, phase completion;
//   - the action's success and its FIRE OVERWATCH result fields (fire_overwatch_used / _unit_id /
//     _target_id / _summary / _log_lines / _awaiting_saves, trigger_rapid_ingress, the save batch
//     handed over, the dice).
// Left out of both digests: the usage records' timestamp (Godot's wall clock), _snap_saves'
// dice / diffs / batches contents (their effects are compared: the dice in dice_log and the
// result, the diffs in the units, the batch handed over in pending_save_data).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { loadSave } from '../src/state/serializer.ts';
import { nodeGzipCodec } from '../src/state/node-codec.ts';
import { bumpStateEpoch, dispatch, enterPipeline, exitPipeline, PhaseRegistry, runDeferredCompletions, startPhase, trackState, transitionToPhase, Tx } from '../src/core/index.ts';
import type { Action, DispatchResult, EngineContext, PhaseHandler, State } from '../src/core/index.ts';
import { engineContextFor } from '../src/replay/engine-context.ts';
import { PORTED_PHASE_HANDLERS } from '../src/replay/registry.ts';
import { SeedSource } from '../src/rng/seeds.ts';
import { Phase } from '../src/state/schema.ts';
import { base, getPendingStratagemWindow, hasPendingStratagemWindow } from '../src/engine/windows/state.ts';
import { usageHistory } from '../src/stratagems/registry.ts';
import { missionState } from '../src/missions/state.ts';
import type { MovementLocal } from '../src/phases/state.generated.ts';

type Obj = { [k: string]: any };

const PX = 40.0;
const HOLD = 'test_no_phase_advance';
const SAVES = new URL('../../../../40k/tests/saves/', import.meta.url);
const GOLDENS = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/godot-movement-overwatch-goldens.json.gz', import.meta.url))).toString('utf8')) as Obj;
const RESULT_KEYS = ['fire_overwatch_used', 'fire_overwatch_unit_id', 'fire_overwatch_target_id', 'fire_overwatch_summary', 'fire_overwatch_log_lines', 'fire_overwatch_awaiting_saves', 'trigger_rapid_ingress'];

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

function game(fixture: string, seed: number, autoAllocateWounds: boolean): Game {
  const r = loadSave(readFileSync(fileURLToPath(new URL(`${fixture}.w40ksave`, SAVES))), { codec: nodeGzipCodec });
  assert.ok(r.ok, `fixture ${fixture} loads`);
  const state = r.state as State;
  const ctx = engineContextFor({ initialState: state }, {
    registry: heldRegistry(),
    seats: { isAi: () => false, networked: false },
    seeds: new SeedSource({ testModeSeed: seed, counter: 0 }),
    settings: { autoAllocateWounds },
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

/** export_movement_overwatch_goldens.gd _apply_prep: the same data-only writes, in the same order. */
function applyPrep(g: Game, prep: Obj): void {
  const s = g.state as Obj;
  for (const [p, cp] of Object.entries<number>(prep.cp ?? {})) s.players[p].cp = Math.trunc(cp);
  for (const [uid, spec] of Object.entries<Obj>(prep.place ?? {})) {
    (s.units[uid].models as Obj[]).forEach((m, i) => {
      m.position = { x: (Number(spec.x) + i * Number(spec.dx ?? 1.8)) * PX, y: Number(spec.y) * PX };
    });
  }
  for (const [uid, st] of Object.entries<Obj>(prep.stats ?? {})) Object.assign(s.units[uid].meta.stats, st);
  for (const [uid, f] of Object.entries<Obj>(prep.model_fields ?? {})) for (const m of s.units[uid].models as Obj[]) Object.assign(m, f);
  for (const [uid, f] of Object.entries<Obj>(prep.flags ?? {})) {
    const flags = s.units[uid].flags ?? {};
    Object.assign(flags, f);
    s.units[uid].flags = flags;
  }
  bumpStateEpoch(g.state); // direct writes, like Godot's (core/epoch.ts)
}

const orNull = (o: Obj | undefined, k: string): unknown => (o !== null && typeof o === 'object' && Object.prototype.hasOwnProperty.call(o, k) ? o[k] : null);

function offersDigest(offers: Obj[]): Obj[] {
  return offers.map((o) => ({
    stratagem_id: String(o.stratagem_id ?? ''),
    cp_cost: orNull(o, 'cp_cost'),
    targets: ((o.targets ?? []) as Obj[]).map((t) => {
      const row: Obj = { unit_id: String(t.unit_id ?? '') };
      const sec = t.secondary;
      if (sec !== null && typeof sec === 'object' && !Array.isArray(sec)) {
        row.secondary = { kind: String(sec.kind ?? ''), options: ((sec.options ?? []) as Obj[]).map((op) => ({ id: String(op.id ?? ''), label: String(op.label ?? '') })) };
      }
      return row;
    }),
  }));
}

/** The action result's FIRE OVERWATCH fields (export _result_digest). */
function resultDigest(r: DispatchResult): Obj {
  const res = (r.result ?? {}) as Obj;
  const out: Obj = {};
  for (const k of RESULT_KEYS) out[k] = orNull(res, k);
  out.save_data_list = [...((res.save_data_list ?? []) as Obj[])];
  out.dice = res.dice ?? [];
  return out;
}

/** export_movement_overwatch_goldens.gd _digest, on the engine's state (Godot's members -> phase_state.movement / .base, same names). */
function digest(g: Game): Obj {
  const s = g.state as Obj;
  const units: Obj = {};
  for (const [uid, u] of Object.entries<Obj>(s.units)) {
    units[uid] = { models: (u.models ?? []).map((m: Obj) => ({ alive: m.alive ?? true, current_wounds: m.current_wounds ?? null, position: m.position ?? null })), flags: u.flags ?? {} };
  }
  let window: Obj = {};
  if (hasPendingStratagemWindow(g.state)) {
    const pend = getPendingStratagemWindow(g.state) as Obj;
    window = { window_id: String(pend.window_id ?? ''), player: Number(pend.player ?? 0), offers: offersDigest((pend.offers ?? []) as Obj[]) };
  }
  const L = (s.phase_state?.movement ?? {}) as MovementLocal & Obj;
  const B = base(g.state) as Obj;
  const log: Obj[] = (L.dice_log ?? []) as Obj[];
  const dice = log.slice(g.diceSeen);
  g.diceSeen = log.length;
  const usage: Obj = {};
  for (const p of [1, 2]) {
    usage[String(p)] = usageHistory(g.state, p).map((u: Obj) => ({ stratagem_id: String(u.stratagem_id ?? ''), player: orNull(u, 'player'), target_unit_id: String(u.target_unit_id ?? ''), turn: orNull(u, 'turn'), phase: orNull(u, 'phase'), active_player: orNull(u, 'active_player') }));
  }
  const ss = (L._snap_saves ?? {}) as Obj;
  const snap =
    Object.keys(ss).length === 0
      ? {}
      : { player: orNull(ss, 'player'), defender: orNull(ss, 'defender'), shooter_id: orNull(ss, 'shooter_id'), head_id: orNull(ss, 'head_id'), target_id: orNull(ss, 'target_id'), source: orNull(ss, 'source'), components: orNull(ss, 'components'), index: orNull(ss, 'index'), batches: ((ss.batches ?? []) as unknown[]).length };
  const lr = (B._window_last_result ?? {}) as Obj;
  return {
    units,
    cp: { '1': Number(s.players['1'].cp), '2': Number(s.players['2'].cp) },
    usage,
    objective_control: missionState(s).objective_control_state,
    window,
    members: {
      _snap_saves: snap,
      pending_save_data: L.pending_save_data ?? [],
      _snap_after_shooting_units: [...((L._snap_after_shooting_units ?? []) as string[])],
      _ork11e_phase_end_windows_done: !!L._ork11e_phase_end_windows_done,
      _awaiting_rapid_ingress: !!L._awaiting_rapid_ingress,
      _rapid_ingress_player: Number(L._rapid_ingress_player ?? 0),
      _awaiting_fire_overwatch: !!L._awaiting_fire_overwatch,
      _awaiting_overwatch_decision: !!L._awaiting_overwatch_decision,
      active_moves: Object.keys(L.active_moves ?? {}),
      _engagement_at_phase_start: L._engagement_at_phase_start ?? {},
      _window_followup_pending: !!B._window_followup_pending,
      _window_resume_method: String(B._window_resume_method ?? ''),
      _window_queue: ((B._window_queue ?? []) as Obj[]).map((e) => ({ player: Number(e.player ?? 0), window_id: String(e.window_id ?? '') })),
      _window_last_result: Object.keys(lr).length === 0 ? {} : { used: orNull(lr, 'used'), player: orNull(lr, 'player'), window_id: orNull(lr, 'window_id'), stratagem_id: orNull(lr, 'stratagem_id'), target_unit_id: orNull(lr, 'target_unit_id') },
      _cus11e_phase_end_done: !!B._cus11e_phase_end_done,
    },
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
  const g = game(String(c.fixture), Number(c.test_seed), c.auto_allocate_wounds !== false);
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
  assert.equal(firstDiff(c.entry, digest(g)), '', `${c.name}: MOVEMENT entry`);
  (c.steps as Obj[]).forEach((step, i) => {
    const r = dispatch(g.ctx, g.state, structuredClone(step.action) as Action);
    note(g, r);
    const label = `${c.name} step ${i} ${String(step.action.type)}`;
    assert.equal(r.success, step.success, `${label}: success (godot error ${JSON.stringify(step.error)}, engine ${JSON.stringify(r.error ?? r.errors)})`);
    if (!step.success) assert.equal(String(r.error ?? (r.errors ?? []).join(', ')), String(step.error !== '' ? step.error : (step.errors ?? []).join(', ')), `${label}: the refusal`);
    assert.equal(firstDiff(step.result, resultDigest(r)), '', `${label}: result`);
    assert.equal(firstDiff(step.digest, digest(g)), '', label);
  });
  assert.equal(g.done, c.phase_done, `${c.name}: phase completed`);
}

const CASES = GOLDENS.cases as Obj[];

test('the Godot movement overwatch goldens are present and from a clean tree', () => {
  assert.equal(GOLDENS.header?.format, 'w40k-movement-overwatch-goldens');
  assert.ok(!String(GOLDENS.header?.git_commit ?? '').endsWith('-dirty'), String(GOLDENS.header?.git_commit));
  assert.ok(CASES.length >= 6, `${CASES.length} cases`);
});

// ── coverage: each case must still exercise what it exists for ──────────

const FO = 'fire_overwatch_11e';
const W_END = 'movement_phase_end';
const foOffer = (w: Obj): Obj | undefined => ((w.offers ?? []) as Obj[]).find((o) => o.stratagem_id === FO);
const endOpensFo = (st: Obj[]): boolean => {
  const i = st.findIndex((s) => s.action.type === 'END_MOVEMENT');
  if (i < 0 || !st[i].success) return false;
  const w = st[i].digest.window;
  const o = foOffer(w);
  return w.window_id === W_END && w.player === 2 && o !== undefined && o.cp_cost === 1 && (o.targets as Obj[]).length > 0 && (o.targets as Obj[]).every((t) => t.secondary?.kind === 'unit' && t.secondary.options.length > 0);
};
const refusedNoChoice = (st: Obj[]): boolean => st.some((s) => s.action.type === 'USE_WINDOW_STRATAGEM' && s.action.stratagem_id === FO && s.action.context === undefined && !s.success && String(s.error).includes('needs a unit choice'));
const usedWith = (st: Obj[], pick: (o: Obj, a: Obj) => boolean): boolean =>
  st.some((s, i) => {
    if (!(s.action.type === 'USE_WINDOW_STRATAGEM' && s.action.stratagem_id === FO && s.success && s.action.context?.secondary_id)) return false;
    const o = foOffer(st[i - 1]?.digest.window ?? {});
    return o !== undefined && pick(o, s.action) && s.digest.cp['2'] === st[i - 1].digest.cp['2'] - 1 && s.digest.usage['2'].some((u: Obj) => u.stratagem_id === FO && u.target_unit_id === s.action.target_unit_id);
  });
const firstOption = (o: Obj, a: Obj): boolean => o.targets[0].unit_id === a.target_unit_id && o.targets[0].secondary.options[0].id === a.context.secondary_id;
const allDice = (st: Obj[]): Obj[] => st.flatMap((s) => s.digest.dice as Obj[]);
/** 15.09: every hit-roll block hits on unmodified 6s only (no re-rolls), and the snap shot rolled some. */
const snapSixes = (st: Obj[]): boolean => {
  const hits = allDice(st).filter((d) => d.context === 'to_hit');
  return hits.length > 0 && hits.every((d) => d.critical_hit_threshold === 6 && (d.rerolls ?? []).length === 0 && d.successes === (d.rolls_raw as number[]).filter((r) => r === 6).length);
};
const foDone = (st: Obj[], shooter: string, target: string): boolean =>
  st.some((s) => s.result.fire_overwatch_used === true && s.result.fire_overwatch_unit_id === shooter && s.result.fire_overwatch_target_id === target && String(s.result.fire_overwatch_summary).startsWith('FIRE OVERWATCH: '));
const lastAfterShooting = (st: Obj[]): boolean => {
  const last = st[st.length - 1];
  return last.digest.members._snap_after_shooting_units.length === 0 && last.digest.phase_done === true;
};
const casualties = (st: Obj[], uid: string): boolean => {
  const before = (st[0].digest.units[uid].models as Obj[]).filter((m) => m.alive !== false).length;
  const after = (st[st.length - 1].digest.units[uid].models as Obj[]).filter((m) => m.alive !== false).length;
  return after < before;
};

/** END_MOVEMENT ends the phase with no FIRE OVERWATCH offered (no window of P2 offers it). */
const noOffer = (st: Obj[]): boolean =>
  st.some((s) => s.action.type === 'END_MOVEMENT' && s.success) && st.every((s) => foOffer(s.digest.window) === undefined && s.action.stratagem_id === undefined) && st[st.length - 1].digest.phase_done === true;

const EXPECT: { [name: string]: (st: Obj[]) => boolean } = {
  fire_overwatch_used: (st) => endOpensFo(st) && refusedNoChoice(st) && usedWith(st, firstOption) && snapSixes(st) && foDone(st, st.find((s) => s.action.context)!.action.target_unit_id, st.find((s) => s.action.context)!.action.context.secondary_id) && lastAfterShooting(st),
  fire_overwatch_soft_target: (st) =>
    endOpensFo(st) && refusedNoChoice(st) && usedWith(st, (_o, a) => a.target_unit_id === 'U_BOYZ_B' && a.context.secondary_id === 'U_CUSTODIAN_GUARD_A') && snapSixes(st) && foDone(st, 'U_BOYZ_B', 'U_CUSTODIAN_GUARD_A') && casualties(st, 'U_CUSTODIAN_GUARD_A') && lastAfterShooting(st),
  fire_overwatch_defender_allocates: (st) =>
    endOpensFo(st) &&
    refusedNoChoice(st) &&
    st.some((s) => s.action.type === 'USE_WINDOW_STRATAGEM' && s.success && s.result.fire_overwatch_awaiting_saves === true && s.result.save_data_list.length === 1 && s.digest.members._snap_saves.defender === 1 && !s.digest.phase_done) &&
    st.filter((s) => s.action.type === 'APPLY_SAVES' && s.action.player === 1 && s.success).length >= 2 &&
    snapSixes(st) &&
    allDice(st).some((d) => d.context === 'save_roll') &&
    foDone(st, 'U_BOYZ_B', 'U_CUSTODIAN_GUARD_A') &&
    lastAfterShooting(st),
  fire_overwatch_declined: (st) => endOpensFo(st) && st.some((s) => s.action.type === 'DECLINE_WINDOW_STRATAGEM' && s.action.window_id === W_END && s.action.player === 2 && s.success) && st.every((s) => s.digest.usage['2'].length === 0 && s.digest.dice.length === 0) && st[st.length - 1].digest.cp['2'] === st[0].digest.cp['2'],
  fire_overwatch_no_cp: (st) => noOffer(st) && st[0].digest.cp['2'] === 0,
  fire_overwatch_no_eligible_unit: (st) =>
    noOffer(st) && st[0].digest.cp['2'] > 0 && ['U_FLASH_GITZ_A', 'U_TANKBUSTAS_A'].every((u) => st[0].digest.units[u].flags.battle_shocked === true),
};

test('every golden case exercises its feature (Godot ran it)', () => {
  for (const c of CASES) {
    const check = EXPECT[String(c.name)];
    assert.ok(check !== undefined, `no expectation for case ${c.name}`);
    assert.ok(check(c.steps as Obj[]), `${c.name}: the golden does not exercise its feature`);
    assert.equal(c.phase_done, true, `${c.name}: the Movement phase completed in Godot`);
  }
  // The same board offers it with CP and its two shooters unshocked (the control for (c) / (c2)).
  const declined = CASES.find((c) => c.name === 'fire_overwatch_declined')!.steps as Obj[];
  const rows = foOffer(declined[0].digest.window)!.targets.map((t: Obj) => t.unit_id).sort();
  assert.deepEqual(rows, ['U_FLASH_GITZ_A', 'U_TANKBUSTAS_A'], 'the control board offers exactly the two shooters (c2) battle-shocks');
});

for (const c of CASES) {
  test(`Godot MovementPhase FIRE OVERWATCH golden: ${String(c.name)} (${(c.steps as unknown[]).length} actions)`, () => runCase(c));
}
