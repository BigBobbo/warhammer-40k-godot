// The shared kill scan (src/damage/destruction.ts, one function for
// ShootingPhase.gd:297-467 and FightPhase.gd:393-557), plus the rules asserts of
// unit/test_deadly_demise.gd (DD detection / values on the shipped army data;
// the AIAbilityAnalyzer asserts are Phase 4) and the damage asserts of
// test_iss058_disembark_11e.gd (emergency disembark: a hazard roll per model,
// battle-shocked, cannot charge, unembarked). test_transport_audit_2026_07.gd
// has no damage asserts (firing deck, capacity, formations, targeting: item 2.5 L).
// The cascade is not exported from Godot (it runs inside the phases with
// MissionManager / SecondaryMissionManager); its resolvers are checked against
// Godot in damage-destruction.test.ts, the scan's order/guard here.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { GodotRng } from '../src/rng/index.ts';
import { cloneValue } from '../src/core/diff.ts';
import type { Change } from '../src/core/diff.ts';
import { AD, ctxFor } from './support/allocation-goldens.ts';
import { getDeadlyDemiseValue, hasDeadlyDemise } from '../src/damage/deadly-demise.ts';
import { resolveTransportDestruction } from '../src/damage/transport-destruction.ts';
import { checkKillDiffs, killedUnitIds } from '../src/damage/destruction.ts';
import type { KillScanOptions } from '../src/damage/destruction.ts';

type O = { [k: string]: any };

function findUnit(army: string, name: RegExp): string {
  const units = AD.armies[army];
  const id = Object.keys(units).find((k) => name.test(String(units[k].meta?.name ?? '')));
  assert.ok(id, `${army}: ${name}`);
  return id as string;
}

test('deadly demise detection and values on the shipped armies (unit/test_deadly_demise)', () => {
  const orks = { units: AD.armies.orks };
  const cus = { units: AD.armies.adeptus_custodes };
  const bw = findUnit('orks', /^Battlewagon/);
  assert.ok(hasDeadlyDemise(orks, bw));
  assert.equal(getDeadlyDemiseValue(orks, bw), 'D6');
  const cal = findUnit('adeptus_custodes', /Caladius/);
  assert.ok(hasDeadlyDemise(cus, cal));
  assert.equal(getDeadlyDemiseValue(cus, cal), 'D3');
  const con = findUnit('adeptus_custodes', /Contemptor-Achillus/);
  assert.ok(hasDeadlyDemise(cus, con));
  const one = { units: { U3: { meta: { name: 'Contemptor', abilities: [{ name: 'Deadly Demise 1', type: 'Core' }] } } } };
  assert.ok(hasDeadlyDemise(one, 'U3'));
  assert.equal(getDeadlyDemiseValue(one, 'U3'), '1');
  const tel = findUnit('adeptus_custodes', /Telemon/);
  assert.equal(getDeadlyDemiseValue(cus, tel), 'D3');
  const plain = { units: { V: { meta: { abilities: ['Damaged: 1-4 Wounds Remaining'] } }, W: { meta: { abilities: [{ name: 'Deadly Demise' }] } }, X: { flags: { ork11e_no_deadly_demise: true }, meta: { abilities: ['Deadly Demise D6'] } } } };
  assert.equal(hasDeadlyDemise(plain, 'V'), false);
  assert.equal(getDeadlyDemiseValue(plain, 'W'), 'D3', 'no value -> D3');
  assert.equal(hasDeadlyDemise(plain, 'X'), false, "FLYIN' HEADBUTT");
  assert.equal(getDeadlyDemiseValue(plain, 'missing'), '');
});

test('iss058 emergency disembark (18.05): hazard roll per model, battle-shocked, cannot charge, unembarked', () => {
  const c = AD.transport_destruction.find((x: O) => x.variant === 'base');
  const board = cloneValue(c.input) as O;
  const out = resolveTransportDestruction({ ctx: ctxFor('human'), state: board }, 'U_RHINO', board, new GodotRng(5n));
  assert.equal(out.per_unit[0].model_rolls.length, 10, 'one hazard roll per model');
  const paths = new Map(out.all_diffs.map((d) => [d.path, d.value]));
  assert.equal(paths.get('units.U_PASS.flags.battle_shocked'), true);
  assert.equal(paths.get('units.U_PASS.flags.cannot_charge'), true);
  assert.equal(paths.get('units.U_PASS.embarked_in'), null);
  assert.equal(paths.get('units.U_PASS.disembarked_this_phase'), true);
  assert.deepEqual(paths.get('units.U_RHINO.transport_data.embarked_units'), []);
  const fails = out.per_unit[0].model_rolls.filter((r: number) => r <= 2).length;
  assert.equal(out.per_unit[0].mortal_wounds, fails, '11e: 1-2 fails, 1 MW each');
});

const model = (id: string, x: number, y: number, extra: O = {}): O => ({ id, alive: true, wounds: 1, current_wounds: 1, base_mm: 32, base_type: 'circular', position: { x, y }, ...extra });
function scanState(): O {
  return {
    meta: { battle_round: 2, active_player: 1 },
    mission_manager: { kills_this_round: { 1: 0, 2: 0 }, kills_per_round: {} },
    board: { objectives: [] },
    units: {
      U_TANK: { id: 'U_TANK', owner: 2, flags: {}, status: 2, meta: { name: 'Tank', keywords: ['VEHICLE', 'TRANSPORT'], abilities: ['Deadly Demise 3'], stats: { wounds: 10 } },
        transport_data: { embarked_units: ['U_CARGO'] }, models: [model('t0', 800, 800, { wounds: 10, current_wounds: 10, base_mm: 100 })] },
      U_CARGO: { id: 'U_CARGO', owner: 2, flags: {}, status: 2, embarked_in: 'U_TANK', meta: { name: 'Cargo', keywords: ['INFANTRY'], stats: { wounds: 1 } },
        models: [model('c0', 0, 0, { position: null }), model('c1', 0, 0, { position: null })] },
      U_NEAR: { id: 'U_NEAR', owner: 1, flags: {}, status: 2, meta: { name: 'Near', keywords: ['INFANTRY'], stats: { wounds: 1 } }, models: [model('n0', 800, 950), model('n1', 845, 950), model('n2', 890, 950)] },
      U_GRUNTS: { id: 'U_GRUNTS', owner: 1, flags: {}, status: 2, meta: { name: 'Grunts', keywords: ['INFANTRY'], stats: { wounds: 1 } }, models: [model('g0', 200, 200), model('g1', 245, 200)] },
    },
  };
}
const kill = (unit: string, n: number): Change[] => {
  const out: Change[] = [];
  for (let i = 0; i < n; i++) out.push({ op: 'set', path: `units.${unit}.models.${i}.current_wounds`, value: 0 }, { op: 'set', path: `units.${unit}.models.${i}.alive`, value: false });
  return out;
};

test('kill scan: ids in first-seen order, secondary report for every id, kill credit to the opponent', () => {
  assert.deepEqual(killedUnitIds([...kill('B', 1), ...kill('A', 2), ...kill('B', 1), { op: 'set', path: 'units.C.models.0.alive', value: true }]), ['B', 'A']);
  const state = scanState();
  const diffs = kill('U_GRUNTS', 1);
  const env = { ctx: ctxFor('human'), state };
  const { applyChanges } = { applyChanges: (s: O, d: Change[]) => { for (const c of d) { const p = c.path.split('.'); let o = s; for (const k of p.slice(0, -1)) o = o[k]; o[p[p.length - 1]] = c.value; } } };
  applyChanges(state, diffs);
  const opts: KillScanOptions = { reported: {}, forgetRevived: true, currentPlayer: 1 };
  let r = checkKillDiffs(env, diffs, opts);
  assert.deepEqual(r.secondary_reports, ['U_GRUNTS'], 'reported even though one model is alive');
  assert.deepEqual(r.destroyed, []);
  const d2 = kill('U_GRUNTS', 2);
  applyChanges(state, d2);
  r = checkKillDiffs(env, d2, opts);
  assert.deepEqual(r.destroyed, ['U_GRUNTS']);
  assert.equal(state.mission_manager.kills_this_round['2'], 1, 'credited to player 2 (owner 1)');
  assert.deepEqual(state.mission_manager.kills_per_round['2'], { 1: 0, 2: 1 });
});

test('kill scan D1: Shooting re-reports a revived unit, Fight does not (once per phase)', () => {
  for (const [forgetRevived, credits] of [[true, 2], [false, 1]] as const) {
    const state = scanState();
    const env = { ctx: ctxFor('human'), state };
    const opts: KillScanOptions = { reported: {}, forgetRevived, currentPlayer: 1, missionManager: true };
    for (const m of state.units.U_GRUNTS.models) m.alive = false;
    checkKillDiffs(env, kill('U_GRUNTS', 2), opts);
    checkKillDiffs(env, kill('U_GRUNTS', 2), opts); // repeat: skipped by both copies
    state.units.U_GRUNTS.models[0].alive = true; // returned to the battlefield
    checkKillDiffs(env, [{ op: 'set', path: 'units.U_GRUNTS.models.1.alive', value: false }], opts);
    state.units.U_GRUNTS.models[0].alive = false;
    checkKillDiffs(env, kill('U_GRUNTS', 1), opts);
    assert.equal(state.mission_manager.kills_this_round['2'], credits, `forgetRevived=${forgetRevived}`);
  }
});

test('kill scan cascade: transport destruction before Deadly Demise, recursion, per-resolver RNG, FOD intercept, DD hold', () => {
  // find a seed whose DD trigger is a 6 for the tank (rngFor gives each resolver its own stream)
  let ddSeed = 0;
  for (let s = 1; s < 200; s++) if (new GodotRng(BigInt(s)).rollD6(1)[0] === 6) { ddSeed = s; break; }
  const state = scanState();
  const env = { ctx: ctxFor('human'), state };
  state.units.U_TANK.models[0].alive = false;
  state.units.U_TANK.models[0].current_wounds = 0;
  const calls: string[] = [];
  const intercepted: number[] = [];
  const opts: KillScanOptions = {
    reported: {}, forgetRevived: false, currentPlayer: 1,
    rngFor: (what) => { calls.push(what); return new GodotRng(BigInt(what === 'deadly_demise' ? ddSeed : 99)); },
    fodIntercept: (d) => { intercepted.push(d.length); },
  };
  const r = checkKillDiffs(env, kill('U_TANK', 1), opts);
  assert.deepEqual(calls, ['transport_destruction', 'deadly_demise'], 'P1-60 before P1-13');
  assert.equal(r.destroyed[0], 'U_TANK');
  assert.deepEqual(state.units.U_TANK.transport_data.embarked_units, []);
  assert.equal(state.units.U_CARGO.embarked_in, null);
  const dd = r.events.find((e) => e.kind === 'deadly_demise');
  assert.ok(dd && (dd.result as O).triggered, 'DD triggered');
  assert.equal(intercepted.length, 1, 'Fight On Death intercept sees the DD diffs');
  // DD 3 mortal wounds on the 3-model W1 unit in range: destroyed, credited by recursion
  assert.ok(r.destroyed.includes('U_NEAR'), JSON.stringify(r.destroyed));
  assert.equal(state.mission_manager.kills_this_round['1'], 1 + (r.destroyed.includes('U_CARGO') ? 1 : 0));
  assert.equal(state.mission_manager.kills_this_round['2'], 1);
  for (const d of r.diffs) assert.ok(typeof d.path === 'string');

  // hold: a unit_destroyed window is open -> DD not rolled
  const s2 = scanState();
  s2.units.U_TANK.transport_data.embarked_units = [];
  s2.units.U_TANK.models[0].alive = false;
  const held = checkKillDiffs({ ctx: ctxFor('human'), state: s2 }, kill('U_TANK', 1), { reported: {}, forgetRevived: true, currentPlayer: 1, holdDeadlyDemise: () => true, rngFor: () => { throw new Error('no roll'); } });
  assert.deepEqual(held.held_deadly_demise, ['U_TANK']);
  // no MissionManager: nothing credited, secondary still reported
  const s3 = scanState();
  s3.units.U_GRUNTS.models.forEach((m: O) => { m.alive = false; });
  const none = checkKillDiffs({ ctx: ctxFor('human'), state: s3 }, kill('U_GRUNTS', 2), { reported: {}, forgetRevived: true, currentPlayer: 1, missionManager: false });
  assert.deepEqual(none.destroyed, []);
  assert.deepEqual(none.secondary_reports, ['U_GRUNTS']);
});
