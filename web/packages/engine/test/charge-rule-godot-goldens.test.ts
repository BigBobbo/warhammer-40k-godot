// Charge phase RULE oracle (Orks / Custodes 11e charge-phase stratagems, datasheet abilities,
// detachment rules and enhancements): the goldens of 40k/tools/parity/export_charge_rule_goldens.gd
// (test/fixtures/godot-charge-rule-goldens.json.gz), Godot's real ChargePhase on the codex test
// saves. The harness is session Y6's charge-godot-goldens.test.ts (same digest, same replay);
// its cases are the rules Y6's goldens do not cover: IMPENDING KRUNCH, Blitz Brigade's
// UNSTOPPABLE MOMENTUM charge re-roll, KRUSHIN' IMPETUS, MOBBED, STOMPING JUGGERNAUT and
// SALLY FORTH, each used / declined (or refused without its choice); the charge re-rolls of
// Dread Host (Instruments of the Emperor's Wrath) and Competitive Streak; Auric Eagle's +1 (A/B);
// Trophy Hunters' +1; Might of the Moritoi's UNSTOPPABLE MOMENTUM at the charge declaration.
// Left out of both digests (as Y6's): pending_charges[*].declared_at and
// heroic_intervention_pending_charge.declared_at, failed_charge_attempts' timestamp / texts.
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
import { Phase } from '../src/state/schema.ts';
import { loadAllFactionStratagemsDiffs } from '../src/stratagems/index.ts';
import { getPendingStratagemWindow, hasPendingStratagemWindow } from '../src/engine/windows/state.ts';
import type { ChargeLocal } from '../src/phases/state.generated.ts';

type Obj = { [k: string]: any };

const PX = 40.0;
const HOLD = 'test_no_phase_advance';
const SAVES = new URL('../../../../40k/tests/saves/', import.meta.url);
const GOLDENS = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/godot-charge-rule-goldens.json.gz', import.meta.url))).toString('utf8')) as Obj;
const DICE_KEYS = ['context', 'unit_id', 'rolls', 'total', 'charge_bonus', 'charge_failed', 'targets', 'min_distance', 'source', 'mode', 'uncapped_total', 'capped'];

interface Game {
  ctx: EngineContext;
  state: State;
  done: boolean;
  diceSeen: number;
  last: DispatchResult | null;
}

/** The charge handler with PhaseManager._on_phase_completed disconnected, after its own completionHold (phase_end window). */
function heldRegistry(): PhaseRegistry {
  return new PhaseRegistry(PORTED_PHASE_HANDLERS.map((h): PhaseHandler => (h.phase !== Phase.CHARGE ? h : { ...h, completionHold: (c, s, tx) => h.completionHold?.(c, s, tx) ?? HOLD })));
}

function note(g: Game, r: Pick<DispatchResult, 'events'>): void {
  for (const e of r.events as Obj[]) if (e.type === 'phase_completion_held' && e.reason === HOLD && e.phase === Phase.CHARGE) g.done = true;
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
  return { ctx, state, done: false, diceSeen: 0, last: null };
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

/** export_charge_rule_goldens.gd _apply_prep: the same data-only writes, in the same order. */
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
  for (const [uid, at] of Object.entries<number[]>(prep.move_to ?? {})) {
    const models: Obj[] = s.units[uid].models ?? [];
    let cx = 0.0;
    let cy = 0.0;
    let n = 0;
    for (const m of models) {
      if (m.position != null && m.alive !== false) {
        cx += Number(m.position.x);
        cy += Number(m.position.y);
        n += 1;
      }
    }
    cx /= Math.max(1.0, n);
    cy /= Math.max(1.0, n);
    const dx = Number(at[0]) * PX - cx;
    const dy = Number(at[1]) * PX - cy;
    for (const m of models) if (m.position != null) m.position = { x: Number(m.position.x) + dx, y: Number(m.position.y) + dy };
  }
  for (const [uid, pts] of Object.entries<number[][]>(prep.model_pos ?? {})) {
    const models: Obj[] = s.units[uid].models ?? [];
    for (let i = 0; i < Math.min(pts.length, models.length); i++) models[i].position = { x: Number(pts[i][0]), y: Number(pts[i][1]) };
  }
  for (const [uid, list] of Object.entries<string[]>(prep.enhancements ?? {})) s.units[uid].meta.enhancements = [...list];
  for (const [uid, f] of Object.entries<Obj>(prep.flags ?? {})) {
    const flags = s.units[uid].flags ?? {};
    Object.assign(flags, f);
    s.units[uid].flags = flags;
  }
  bumpStateEpoch(g.state); // direct writes, like Godot's (core/epoch.ts)
}

const orNull = (o: Obj, k: string): unknown => (o !== null && typeof o === 'object' && Object.prototype.hasOwnProperty.call(o, k) ? o[k] : null);

/** export_charge_rule_goldens.gd _digest, on the engine's state (Godot's ChargePhase members -> phase_state.charge, same names). */
function digest(g: Game): Obj {
  const s = g.state as Obj;
  const units: Obj = {};
  for (const [uid, u] of Object.entries<Obj>(s.units)) {
    units[uid] = { models: (u.models ?? []).map((m: Obj) => ({ alive: m.alive ?? true, current_wounds: m.current_wounds ?? null, position: m.position ?? null })), flags: u.flags ?? {} };
  }
  let window: Obj = {};
  if (hasPendingStratagemWindow(g.state)) {
    const pend = getPendingStratagemWindow(g.state) as Obj;
    window = { window_id: String(pend.window_id ?? ''), player: Number(pend.player ?? 0), offers: ((pend.offers ?? []) as Obj[]).map((o) => ({ stratagem_id: String(o.stratagem_id ?? ''), targets: ((o.targets ?? []) as Obj[]).map((t) => String(t.unit_id ?? '')) })) };
  }
  const L = (s.phase_state?.charge ?? {}) as ChargeLocal & Obj;
  const log: Obj[] = (L.dice_log ?? []) as Obj[];
  const dice = log.slice(g.diceSeen).map((d) => Object.fromEntries(DICE_KEYS.map((k) => [k, orNull(d, k)])));
  g.diceSeen = log.length;
  const pending: Obj = {};
  for (const [uid, pc] of Object.entries<Obj>(L.pending_charges ?? {})) {
    pending[uid] = { targets: orNull(pc, 'targets'), declared_targets: orNull(pc, 'declared_targets'), distance: orNull(pc, 'distance'), dice_rolls: orNull(pc, 'dice_rolls'), selectable_targets: orNull(pc, 'selectable_targets') };
  }
  const hpc = (L.heroic_intervention_pending_charge ?? {}) as Obj;
  const hiPending = Object.keys(hpc).length === 0 ? {} : { targets: orNull(hpc, 'targets'), mode: orNull(hpc, 'mode'), distance: orNull(hpc, 'distance'), dice_rolls: orNull(hpc, 'dice_rolls') };
  const failed = ((L.failed_charge_attempts ?? []) as Obj[]).map((f) => ({ unit_id: String(f.unit_id ?? ''), primary_category: String(f.primary_category ?? ''), roll: orNull(f, 'roll'), target_ids: orNull(f, 'target_ids') }));
  return {
    units,
    cp: { '1': Number(s.players['1'].cp), '2': Number(s.players['2'].cp) },
    window,
    members: {
      current_charging_unit: L.current_charging_unit == null ? '' : String(L.current_charging_unit),
      units_that_charged: [...((L.units_that_charged ?? []) as string[])],
      completed_charges: [...((L.completed_charges ?? []) as string[])],
      pending_charges: pending,
      failed_charge_attempts: failed,
      awaiting_reroll_decision: !!L.awaiting_reroll_decision,
      reroll_pending_unit_id: String(L.reroll_pending_unit_id ?? ''),
      awaiting_ability_reroll: !!L.awaiting_ability_reroll,
      awaiting_fire_overwatch: !!L.awaiting_fire_overwatch,
      awaiting_overwatch_decision: !!L.awaiting_overwatch_decision,
      awaiting_tank_shock: !!L.awaiting_tank_shock,
      awaiting_heroic_intervention: !!L.awaiting_heroic_intervention,
      heroic_intervention_player: Number(L.heroic_intervention_player ?? 0),
      heroic_intervention_unit_id: String(L.heroic_intervention_unit_id ?? ''),
      heroic_intervention_charging_unit_id: String(L.heroic_intervention_charging_unit_id ?? ''),
      heroic_intervention_pending_charge: hiPending,
      _hi_end_phase_offered: !!L._hi_end_phase_offered,
      _hi_pending_phase_complete: !!L._hi_pending_phase_complete,
      _cus11e_charge_end_done: !!L._cus11e_charge_end_done,
      _cus11e_selfless_pending: !!L._cus11e_selfless_pending,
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
  const g = game(String(c.fixture), Number(c.test_seed));
  const s = g.state as Obj;
  s.stratagem_manager = { ...(s.stratagem_manager ?? {}), usage_history: { '1': [], '2': [] }, active_effects: [] };
  s.players['1'].cp = 6;
  s.players['2'].cp = 6;
  s.meta.phase = Phase.COMMAND;
  note(g, startPhase(g.ctx, g.state));
  applyPrep(g, c.prep ?? {});
  assert.equal(g.ctx.seeds.counter, Number(c.rng_counter_before_charge), `${c.name}: RNG counter before the CHARGE entry`);
  transition(g, Phase.CHARGE);
  g.diceSeen = 0;
  const entry = firstDiff(c.entry, digest(g));
  assert.equal(entry, '', `${c.name}: CHARGE entry`);
  (c.steps as Obj[]).forEach((step, i) => {
    const r = dispatch(g.ctx, g.state, structuredClone(step.action) as Action);
    g.last = r;
    note(g, r);
    const label = `${c.name} step ${i} ${String(step.action.type)}`;
    assert.equal(r.success, step.success, `${label}: success (godot error ${JSON.stringify(step.error)}, engine ${JSON.stringify(r.error ?? r.errors)})`);
    assert.equal(firstDiff(step.digest, digest(g)), '', label);
  });
  assert.equal(g.done, c.phase_done, `${c.name}: phase completed`);
}

const CASES = GOLDENS.cases as Obj[];
const byName = (name: string): Obj => CASES.find((c) => c.name === name)!;

test('the Godot charge rule goldens are present and from a clean tree', () => {
  assert.equal(GOLDENS.header?.format, 'w40k-charge-rule-goldens');
  assert.ok(!String(GOLDENS.header?.git_commit ?? '').endsWith('-dirty'), String(GOLDENS.header?.git_commit));
  assert.ok(CASES.length >= 19, `${CASES.length} cases`);
});

// ── coverage: each case must still exercise what it exists for ──────────

const usedOk = (st: Obj[], key: string): boolean => st.some((s) => s.action.type === 'USE_WINDOW_STRATAGEM' && String(s.action.stratagem_id).includes(key) && s.success);
const refusedUse = (st: Obj[], key: string): boolean => st.some((s) => s.action.type === 'USE_WINDOW_STRATAGEM' && String(s.action.stratagem_id).includes(key) && !s.success);
const typeOk = (st: Obj[], type: string, ok: boolean, f: (a: Obj) => boolean = () => true): boolean => st.some((s) => s.action.type === type && s.success === ok && f(s.action));
const dice = (st: Obj[], context: string, uid: string): Obj[] => st.flatMap((s) => (s.digest.dice as Obj[]).filter((d) => d.context === context && d.unit_id === uid));
const flagsAfter = (st: Obj[], type: string, uid: string): Obj => (st.find((s) => s.action.type === type && s.success && s.action.actor_unit_id === uid)?.digest.units[uid].flags ?? {}) as Obj;
const declinedIn = (st: Obj[], wid: string): boolean => typeOk(st, 'DECLINE_WINDOW_STRATAGEM', true, (a) => a.window_id === wid);
const flagEver = (st: Obj[], uid: string, flag: string): boolean => st.some((s) => s.digest.units[uid]?.flags?.[flag] !== undefined && s.digest.units[uid].flags[flag] !== false);
const charged = (st: Obj[], uid: string): boolean => typeOk(st, 'APPLY_CHARGE_MOVE', true, (a) => a.actor_unit_id === uid);
const rngAfter = (st: Obj[], type: string): number => Number(st.find((s) => s.action.type === type && s.success)?.digest.rng_counter ?? -1);
const rngBefore = (st: Obj[], type: string): number => {
  const i = st.findIndex((s) => s.action.type === type && s.success);
  return i <= 0 ? -1 : Number(st[i - 1].digest.rng_counter);
};

const EXPECT: { [name: string]: (st: Obj[]) => boolean } = {
  impending_krunch_used: (st) => charged(st, 'U_BATTLEWAGON_A') && usedOk(st, 'impending_krunch') && flagEver(st, 'U_BATTLEWAGON_A', 'ork11e_impending_krunch'),
  impending_krunch_declined: (st) => charged(st, 'U_BATTLEWAGON_A') && declinedIn(st, 'unit_ended_charge_move') && !flagEver(st, 'U_BATTLEWAGON_A', 'ork11e_impending_krunch'),
  blitz_unstoppable_momentum_reroll_used: (st) => typeOk(st, 'USE_ABILITY_REROLL', true) && dice(st, 'charge_roll', 'U_BATTLEWAGON_A').length >= 1 && st.every((s) => s.digest.cp['1'] === st[0].digest.cp['1']),
  blitz_unstoppable_momentum_reroll_declined: (st) => typeOk(st, 'DECLINE_ABILITY_REROLL', true) && !typeOk(st, 'USE_ABILITY_REROLL', true),
  krushin_impetus_used: (st) => charged(st, 'U_WARBOSS_IN_MEGA_ARMOUR_A') && refusedUse(st, 'krushin_impetus') && usedOk(st, 'krushin_impetus') && rngAfter(st, 'USE_WINDOW_STRATAGEM') > rngBefore(st, 'USE_WINDOW_STRATAGEM'),
  krushin_impetus_declined: (st) => charged(st, 'U_WARBOSS_IN_MEGA_ARMOUR_A') && declinedIn(st, 'unit_ended_charge_move'),
  mobbed_passive: (st) => charged(st, 'U_BEAST_SNAGGA_BOYZ_B') && rngAfter(st, 'APPLY_CHARGE_MOVE') > rngBefore(st, 'APPLY_CHARGE_MOVE'),
  stomping_juggernaut_used: (st) => usedOk(st, 'stomping_juggernaut') && charged(st, 'U_KILLA_KANS_A'),
  stomping_juggernaut_declined: (st) => declinedIn(st, 'unit_declares_charge') && charged(st, 'U_KILLA_KANS_A'),
  sally_forth_used: (st) => usedOk(st, 'sally_forth') && typeOk(st, 'DECLARE_CHARGE', true, (a) => a.actor_unit_id === 'U_WITCHSEEKERS_D') && charged(st, 'U_WITCHSEEKERS_D'),
  dread_host_charge_reroll_used: (st) => typeOk(st, 'USE_ABILITY_REROLL', true, (a) => a.actor_unit_id === 'U_ALLARUS_CUSTODIANS_A') && charged(st, 'U_ALLARUS_CUSTODIANS_A'),
  dread_host_charge_reroll_declined: (st) => typeOk(st, 'DECLINE_ABILITY_REROLL', true, (a) => a.actor_unit_id === 'U_ALLARUS_CUSTODIANS_A'),
  auric_eagle_charge_bonus: (st) => dice(st, 'charge_roll', 'U_ALLARUS_CUSTODIANS_A').some((d) => d.charge_bonus === 1),
  auric_eagle_absent: (st) => dice(st, 'charge_roll', 'U_ALLARUS_CUSTODIANS_A').some((d) => d.charge_bonus === 0),
  competitive_streak_reroll_used: (st) => typeOk(st, 'USE_ABILITY_REROLL', true, (a) => a.actor_unit_id === 'U_WARBOSS_IN_MEGA_ARMOUR_A') && charged(st, 'U_WARBOSS_IN_MEGA_ARMOUR_A'),
  trophy_hunters_charge_bonus: (st) => dice(st, 'charge_roll', 'U_BREAKA_BOYZ_A').some((d) => d.charge_bonus === 1) && charged(st, 'U_BREAKA_BOYZ_A'),
  moritoi_unstoppable_momentum_charge_used: (st) => usedOk(st, 'unstoppable_momentum') && charged(st, 'U_TELEMON_A') && flagEver(st, 'U_TELEMON_A', 'cus11e_unstoppable_momentum'),
  moritoi_unstoppable_momentum_charge_declined: (st) => declinedIn(st, 'unit_declares_charge') && charged(st, 'U_TELEMON_A') && !flagEver(st, 'U_TELEMON_A', 'cus11e_unstoppable_momentum'),
  sally_forth_declined: (st) => declinedIn(st, 'cus11e_phase_start') && typeOk(st, 'DECLARE_CHARGE', false, (a) => a.actor_unit_id === 'U_WITCHSEEKERS_D'),
};

test('every golden case exercises its feature (Godot ran it)', () => {
  for (const c of CASES) {
    const check = EXPECT[String(c.name)];
    assert.ok(check !== undefined, `no expectation for case ${c.name}`);
    assert.ok(check(c.steps as Obj[]), `${c.name}: the golden does not exercise its feature`);
    assert.equal(c.phase_done, true, `${c.name}: the Charge phase completed in Godot`);
  }
  // UNSTOPPABLE MOMENTUM A/B: the same seeded first roll; the re-roll replaces it.
  const ua = dice(byName('blitz_unstoppable_momentum_reroll_used').steps, 'charge_roll', 'U_BATTLEWAGON_A');
  const ub = dice(byName('blitz_unstoppable_momentum_reroll_declined').steps, 'charge_roll', 'U_BATTLEWAGON_A');
  assert.ok(ua.length >= 1 && ub.length >= 1, 'UNSTOPPABLE MOMENTUM A/B: charge rolls logged');
  // Auric Eagle A/B: the same seeded dice, the roll +1 with the enhancement.
  const ea = dice(byName('auric_eagle_charge_bonus').steps, 'charge_roll', 'U_ALLARUS_CUSTODIANS_A')[0];
  const eb = dice(byName('auric_eagle_absent').steps, 'charge_roll', 'U_ALLARUS_CUSTODIANS_A')[0];
  assert.deepEqual(ea.rolls, eb.rolls, 'Auric Eagle A/B: same dice');
  assert.equal(ea.total, eb.total + 1, 'Auric Eagle A/B: the charge roll +1');
});

for (const c of CASES) {
  test(`Godot ChargePhase rule golden: ${String(c.name)} (${(c.steps as unknown[]).length} actions)`, () => runCase(c));
}
