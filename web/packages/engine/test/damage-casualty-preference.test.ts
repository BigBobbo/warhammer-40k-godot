// Ports of the asserts of 40k/tests/test_casualty_preference.gd (sections A-D,
// F, G, H, I and the engine_auto_preference gate; E is in
// damage-allocation-11e.test.ts, it needs resolve_allocation_batch_11e).
// Godot's AIPlayer / SettingsService gates are ctx.seats / ctx.settings here.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createContext } from '../src/engine/index.ts';
import { PhaseRegistry } from '../src/core/index.ts';
import { unitCoherency } from '../src/geometry/coherency.ts';
import { buildCoherencyModel, computePreferredTargets, engineAutoPreference, groupOrderFor } from '../src/damage/casualty-preference.ts';
import { buildGroups } from '../src/damage/allocation.ts';

type O = { [k: string]: any };

const ctxWith = (over: O = {}) => createContext({ registry: new PhaseRegistry([]), ...over });
const CTX = ctxWith();

function model(id: string, x: number | null, y: number | null, extra: O = {}): O {
  return { id, alive: true, wounds: 1, current_wounds: 1, base_mm: 32, base_type: 'circular', position: x === null ? null : { x, y }, ...extra };
}
function enemyUnit(id: string, positions: number[][], oc = 2): O {
  return { id, owner: 1, flags: {}, meta: { name: id, keywords: ['INFANTRY'], stats: { toughness: 4, save: 3, wounds: 2, objective_control: oc } },
    models: positions.map((p, i) => model(`e${i + 1}`, p[0], p[1])) };
}
const stateWith = (units: O, objectives: O[] = []): O => ({ units, board: { objectives }, meta: {}, players: { 1: { cp: 3 }, 2: { cp: 3 } } });
/** check_unit_coherency over px models (the geometry module reads inches). */
const coherent = (models: O[]): boolean => unitCoherency(models.map((m) => ({ ...m, position: m.position === null ? null : { x: m.position.x / 40, y: m.position.y / 40 } }))).coherent;

function boyz(): O {
  return { id: 'U_BOYZ', owner: 2, flags: {}, meta: { name: 'Boyz', keywords: ['INFANTRY'], stats: { toughness: 5, save: 5, wounds: 1, objective_control: 2 } },
    models: [0, 1, 2, 3, 4].map((i) => model(`m${i + 1}`, 300 + i * 60, 400)) };
}
const PROFILES = {
  squad_sergeant: { label: 'Sergeant', weapons: ['Boltgun', 'Power fist'] },
  gunner: { label: 'Gunner', weapons: ['Plasma gun'] },
  trooper: { label: 'Trooper', weapons: ['Boltgun'] },
};

test('A) closest models die first', () => {
  const b = boyz();
  const s = stateWith({ U_BOYZ: b, U_ENEMY: enemyUnit('U_ENEMY', [[760, 400]]) });
  assert.deepEqual(computePreferredTargets(b, { ctx: CTX, state: s }), [4, 3, 2, 1, 0]);
});

test('B) sergeant / special weapon are the last picks', () => {
  const squad = { id: 'U_SQUAD', owner: 2, flags: {}, meta: { name: 'Squad', keywords: ['INFANTRY'], stats: { toughness: 4, save: 3, wounds: 2, objective_control: 2 }, model_profiles: PROFILES },
    models: [model('s1', 460, 400, { model_type: 'squad_sergeant' }), model('g1', 410, 430, { model_type: 'gunner' }), model('t1', 410, 370, { model_type: 'trooper' }),
      model('t2', 360, 400, { model_type: 'trooper' }), model('t3', 310, 400, { model_type: 'trooper' })] };
  const o = computePreferredTargets(squad, { ctx: CTX, state: stateWith({ U_SQUAD: squad, U_ENEMY: enemyUnit('U_ENEMY', [[600, 400]]) }) });
  assert.deepEqual(o.slice(0, 3), [2, 3, 4]);
  assert.equal(o[3], 1);
  assert.equal(o[4], 0);
});

test('C) objective holders die last; coherency guard end-before-bridge', () => {
  const xs = [1000, 1060, 1120, 1180, 1240, 1300];
  const chainModels = xs.map((x, i) => model(`m${i + 1}`, x, 400));
  const chain = { id: 'U_CHAIN', owner: 2, flags: {}, meta: { name: 'Chain', keywords: ['INFANTRY'], stats: { toughness: 5, save: 5, wounds: 1, objective_control: 2 } }, models: chainModels };
  const objectives = [{ id: 'obj_test', position: { x: 960.0, y: 400.0 }, radius_mm: 40.0 }];
  const o = computePreferredTargets(chain, { ctx: CTX, state: stateWith({ U_CHAIN: chain, U_ENEMY: enemyUnit('U_ENEMY', [[860, 400]], 5) }, objectives) });
  assert.deepEqual(o.slice(0, 3), [3, 5, 4]);
  assert.deepEqual([...o.slice(3, 6)].sort(), [0, 1, 2]);
  const rem = [0, 1, 2, 3, 4, 5];
  for (let k = 0; k < o.length - 2; k++) {
    rem.splice(rem.indexOf(o[k]), 1);
    assert.ok(coherent(rem.map((i) => chainModels[i])), `step ${k}`);
  }
});

test('D) positionless models degrade gracefully', () => {
  const blind = { id: 'U_BLIND', owner: 2, flags: {}, meta: { name: 'Blind', keywords: ['INFANTRY'], stats: { toughness: 4, save: 3, wounds: 2, objective_control: 2 }, model_profiles: PROFILES },
    models: [model('b1', null, null, { model_type: 'trooper' }), model('b2', null, null, { model_type: 'squad_sergeant' }), model('b3', null, null, { model_type: 'trooper' })] };
  const o = computePreferredTargets(blind, { ctx: CTX, state: stateWith({ U_BLIND: blind }) });
  assert.equal(o.length, 3);
  assert.equal(o[2], 1);
});

test('F) terrain-hosted objective uses the hosting area (14.01)', () => {
  const areaUnit = { id: 'U_AREA', owner: 2, flags: {}, meta: { name: 'AreaUnit', keywords: ['INFANTRY'], stats: { toughness: 5, save: 5, wounds: 1, objective_control: 2 } },
    models: [model('A', 610, 400), model('B', 950, 400), model('C', 400, 400)] };
  const s = stateWith({ U_AREA: areaUnit, U_ENEMY: enemyUnit('U_ENEMY', [[700, 450]]) }, [{ id: 'obj_area', position: { x: 800.0, y: 400.0 }, radius_mm: 40.0 }]);
  s.board.terrain_features = [{ id: 'area_test', piece_class: 'area', polygon: [{ x: 600, y: 300 }, { x: 900, y: 300 }, { x: 900, y: 500 }, { x: 600, y: 500 }] }];
  const o = computePreferredTargets(areaUnit, { ctx: CTX, state: s });
  assert.deepEqual(o, [1, 2, 0]);
});

test('G) an already-stranded model is the first casualty', () => {
  const sm = [model('t1', 400, 400, { model_type: 'trooper' }), model('t2', 500, 400, { model_type: 'trooper' }), model('t3', 600, 400, { model_type: 'trooper' }), model('sgt', 900, 400, { model_type: 'squad_sergeant' })];
  const strand = { id: 'U_STRAND', owner: 2, flags: {}, meta: { name: 'Strandy', keywords: ['INFANTRY'], stats: { toughness: 4, save: 3, wounds: 1, objective_control: 2 } }, models: sm };
  assert.ok(!coherent(sm), 'setup: sergeant out of coherency');
  const o = computePreferredTargets(strand, { ctx: CTX, state: stateWith({ U_STRAND: strand, U_ENEMY: enemyUnit('U_ENEMY', [[1200, 400]]) }) });
  assert.equal(o[0], 3);
  assert.ok(coherent([sm[0], sm[1], sm[2]]));
});

function attachedBoard(): { guard: O; state: O } {
  const guard = { id: 'U_GUARD', owner: 2, flags: {}, meta: { name: 'Custodian Guard', keywords: ['INFANTRY'], stats: { toughness: 6, save: 2, wounds: 3, objective_control: 2 } },
    attachment_data: { attached_characters: ['U_LEADER'] },
    models: [model('g1', 460, 400), model('g2', 560, 400), model('g3', 760, 400), model('g4', 860, 400)] };
  const leader = { id: 'U_LEADER', owner: 2, flags: {}, attached_to: 'U_GUARD', meta: { name: 'Blade Champion', keywords: ['INFANTRY', 'CHARACTER'], stats: { toughness: 6, save: 2, wounds: 5, objective_control: 1 } },
    models: [model('L', 660, 400)] };
  return { guard, state: stateWith({ U_GUARD: guard, U_LEADER: leader, U_ENEMY: enemyUnit('U_ENEMY', [[560, 700]]) }) };
}

test('H) the attached leader counts when picking casualties (raw unit)', () => {
  const { guard, state } = attachedBoard();
  const o = computePreferredTargets(guard, { ctx: CTX, state });
  assert.equal(o[0], 0, 'g1, not g2');
});

test('I) incremental evaluator: offenders per candidate removal (19.03 both readings)', () => {
  const { guard, state } = attachedBoard();
  const cm = buildCoherencyModel(guard, state);
  // Godot's AttackSequence.check_attached_unit_coherency counts, per removal (test_casualty_preference H setup):
  // g1 -> 0, g2 -> 1 (g1 stranded); by symmetry g3 -> 1, g4 -> 0.
  assert.deepEqual([0, 1, 2, 3].map((i) => cm.offendersWithout(i)), [0, 1, 1, 0]);
});

test('group_order_for: groups by earliest preferred model, inside the 05.03 buckets', () => {
  const u = { meta: { keywords: [], stats: { save: 4 } }, models: [
    { id: 'a', alive: true, wounds: 1 }, { id: 'nob', alive: true, wounds: 2 }, { id: 'b', alive: true, wounds: 1 }, { id: 'c', alive: true, wounds: 1, is_character: true }] };
  const g = buildGroups(u);
  assert.deepEqual(groupOrderFor(g, [2, 0, 1, 3]), ['grp_1_4_0', 'grp_2_4_0', 'char_3']);
  assert.deepEqual(groupOrderFor(g, [1, 2, 0, 3]), ['grp_2_4_0', 'grp_1_4_0', 'char_3']);
  assert.deepEqual(groupOrderFor(g, []), ['grp_1_4_0', 'grp_2_4_0', 'char_3'], 'ties by id');
});

test('engine_auto_preference: [] for a human, smart order for an AI seat or a delegating human, [] online', () => {
  const b = boyz();
  const s = stateWith({ U_BOYZ: b, U_ENEMY: enemyUnit('U_ENEMY', [[760, 400]]) });
  assert.deepEqual(engineAutoPreference(b, { ctx: CTX, state: s }), []);
  assert.deepEqual(engineAutoPreference(b, { ctx: ctxWith({ seats: { isAi: (p: number) => p === 2, networked: false } }), state: s }), [4, 3, 2, 1, 0]);
  assert.deepEqual(engineAutoPreference(b, { ctx: ctxWith({ settings: { autoAllocateWounds: true } }), state: s }), [4, 3, 2, 1, 0]);
  assert.deepEqual(engineAutoPreference(b, { ctx: ctxWith({ settings: { autoAllocateWounds: true }, seats: { isAi: () => false, networked: true } }), state: s }), []);
  assert.deepEqual(engineAutoPreference({ ...b, owner: 0 }, { ctx: ctxWith({ seats: { isAi: () => true, networked: false } }), state: s }), []);
});
