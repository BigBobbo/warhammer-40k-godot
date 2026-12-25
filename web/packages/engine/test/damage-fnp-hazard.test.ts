// Ports of the asserts of 40k/tests/test_iss044_hazard_rolls.gd and
// tests/unit/test_feel_no_pain.gd (11e: the apply_save_damage asserts are
// 10e-only and are carried over to the 11e allocation path, per-model FNP).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { GodotRng } from '../src/rng/index.ts';
import { createContext } from '../src/engine/index.ts';
import { PhaseRegistry } from '../src/core/index.ts';
import { getModelFnp, getUnitFnp, rollFeelNoPain, getNamedFnp, getUnitFnpVs, applyHalfDamage } from '../src/damage/fnp.ts';
import { hazardRolls, hazardGameLogLine } from '../src/damage/hazardous.ts';
import { applySavesViaAllocation11e } from '../src/damage/allocation-11e.ts';

type O = { [k: string]: any };
const ctx = createContext({ registry: new PhaseRegistry([]) });
const env = { ctx, state: {} };
const rng = (s: number) => new GodotRng(BigInt(s));

test('iss044: AttackSequence.hazard_rolls', () => {
  const infantry = { meta: { keywords: ['INFANTRY'] }, models: [{ id: 'm0', alive: true }, { id: 'm1', alive: true }] };
  const vehicle = { meta: { keywords: ['VEHICLE'] }, models: [{ id: 'm0', alive: true }] };
  const mixed = { meta: { keywords: [] }, models: [{ id: 'm0', alive: true, keywords: ['VEHICLE'] }, { id: 'm1', alive: true, keywords: ['INFANTRY'] }] };
  const res = hazardRolls(infantry, 600, rng(777));
  assert.equal(res.rolls.length, 600);
  assert.ok(res.failures / 600 > 0.28 && res.failures / 600 < 0.39, 'fail band 1-2');
  assert.ok(res.mortal_wounds === res.failures && res.per_model_mw === 1);
  assert.deepEqual(hazardRolls(infantry, 600, rng(777)).rolls, res.rolls, 'deterministic');
  const v = hazardRolls(vehicle, 60, rng(42));
  assert.ok(v.per_model_mw === 3 && v.mortal_wounds === v.failures * 3);
  assert.equal(hazardRolls(mixed, 60, rng(42)).per_model_mw, 1);
  const raw = rng(99).rollD6(10);
  const rh = hazardRolls(infantry, 10, rng(99));
  assert.deepEqual(rh.rolls, raw);
  assert.equal(rh.failures, raw.filter((r) => r <= 2).length);
  assert.equal(hazardRolls(infantry, 0, rng(1)).mortal_wounds, 0);
});

test('feel no pain: get_unit_fnp, roll_feel_no_pain', () => {
  assert.equal(getUnitFnp({ meta: { stats: { fnp: 5 } } }, env), 5);
  assert.equal(getUnitFnp({ meta: { stats: { save: 3, toughness: 4 } } }, env), 0);
  assert.equal(getUnitFnp({}, env), 0);
  assert.equal(getUnitFnp({ meta: { stats: { fnp: 0 } } }, env), 0);
  assert.equal(getUnitFnp({ meta: { stats: { fnp: 6 } } }, env), 6);
  assert.equal(getUnitFnp({ meta: { stats: { fnp: 4 } } }, env), 4);
  let r = rollFeelNoPain(3, 5, rng(42));
  assert.equal(r.rolls.length, 3);
  r = rollFeelNoPain(2, 5, rng(42));
  assert.deepEqual(Object.keys(r).sort(), ['fnp_value', 'rolls', 'wounds_prevented', 'wounds_remaining']);
  assert.equal(r.fnp_value, 5);
  r = rollFeelNoPain(4, 5, rng(42));
  assert.equal(r.wounds_prevented + r.wounds_remaining, 4);
  r = rollFeelNoPain(1, 5, rng(42));
  assert.ok(r.rolls.length === 1 && r.wounds_prevented + r.wounds_remaining === 1);
  r = rollFeelNoPain(0, 5, rng(42));
  assert.ok(r.rolls.length === 0 && r.wounds_prevented === 0 && r.wounds_remaining === 0);
  r = rollFeelNoPain(10, 5, rng(12345));
  const manual = r.rolls.filter((x) => x >= 5).length;
  assert.ok(r.wounds_prevented === manual && r.wounds_remaining === 10 - manual);
  assert.ok(rollFeelNoPain(100, 2, rng(42)).wounds_prevented > 50);
  assert.ok(rollFeelNoPain(100, 6, rng(42)).wounds_prevented < 50);
  // named "Feel No Pain X+" ability (WP-S4) and the better value
  assert.equal(getNamedFnp({ meta: { abilities: ['Feel No Pain 5+', { name: 'Feel no pain 4+' }] } }), 4);
  assert.equal(getUnitFnp({ meta: { stats: { fnp: 6 }, abilities: ['Feel No Pain 5+'] } }, env), 5);
  assert.equal(getUnitFnpVs({ meta: { stats: {} }, flags: { effect_fnp_psychic_mortal: 3 } }, false, true, env), 3);
  assert.equal(getUnitFnpVs({ meta: { stats: {} }, flags: { effect_fnp_psychic_mortal: 3 } }, false, false, env), 0);
  assert.deepEqual([1, 2, 5, 6].map(applyHalfDamage), [1, 1, 3, 3]);
});

function mixedFnpUnit(): O {
  return {
    meta: { name: 'Mixed FNP Unit', stats: { toughness: 4, save: 3, wounds: 1 },
      model_profiles: { champion: { label: 'Champion', stats_override: { fnp: 5 }, weapons: [] }, trooper: { label: 'Trooper', weapons: [] } } },
    models: [
      { id: 'm0', alive: true, wounds: 2, current_wounds: 2, base_mm: 32, model_type: 'champion' },
      { id: 'm1', alive: true, wounds: 1, current_wounds: 1, base_mm: 32, model_type: 'trooper' },
      { id: 'm2', alive: true, wounds: 1, current_wounds: 1, base_mm: 32, model_type: 'trooper' },
    ],
  };
}
const fnpUnit = (fnp: number): O => ({ meta: { stats: { toughness: 4, save: 3, wounds: 2, fnp } }, models: [0, 1, 2].map((i) => ({ id: `m${i}`, alive: true, wounds: 2, current_wounds: 2 })) });

test('MA-28 per-model FNP (get_model_fnp) and in the 11e allocation path', () => {
  const u = mixedFnpUnit();
  assert.equal(getModelFnp(u, u.models[0], env), 5);
  assert.equal(getModelFnp(fnpUnit(4), fnpUnit(4).models[0], env), 4);
  assert.equal(getModelFnp(u, u.models[1], env), 0);
  const imm = fnpUnit(5);
  imm.meta.model_profiles = { immune: { label: 'Immune', stats_override: { fnp: 0 }, weapons: [] } };
  assert.equal(getModelFnp(imm, { id: 'm0', alive: true, wounds: 2, current_wounds: 2, model_type: 'immune' }, env), 0);
  assert.equal(getModelFnp(fnpUnit(5), {}, env), 5);
  assert.equal(getModelFnp(fnpUnit(6), { id: 'm0', alive: true, wounds: 2, current_wounds: 2 }, env), 6);

  // 11e: a failed save on the champion's group rolls FNP 5+; on the troopers it does not.
  const run = (unit: O, order: string[], rolls: number[]) => {
    const result = { diffs: [] as O[], dice: [] as O[] };
    applySavesViaAllocation11e(env, result as never, unit, 'U', rolls.length, 0, 0, '1', rng(42), { order, forced_save_rolls: rolls });
    return result.dice.filter((d) => d.context === 'feel_no_pain');
  };
  const champFirst = run(mixedFnpUnit(), ['grp_2_3_0', 'grp_1_3_0'], [1]);
  assert.equal(champFirst.length, 1);
  assert.equal(champFirst[0].fnp_value, 5);
  assert.equal(run(mixedFnpUnit(), ['grp_1_3_0', 'grp_2_3_0'], [1]).length, 0, 'trooper: no FNP');
});

test('hazard_game_log_line', () => {
  assert.equal(hazardGameLogLine([{ context: 'hazardous_check', fail_threshold: 2, rolls: [5], unit_name: 'Mek Gunz', weapon_name: 'Kustom Mega-kannon', ones_rolled: 0 }]),
    'Hazardous: Mek Gunz (Kustom Mega-kannon) rolled 5 — passed (fails on 1-2)');
  assert.equal(hazardGameLogLine([{ context: 'hazardous_check', fail_threshold: 2, rolls: [2], unit_name: 'Mek Gunz', weapon_name: 'Smasha Gun', ones_rolled: 1 },
    { context: 'hazardous_damage', mortal_wounds: 3, wounds_applied: 3, casualties: 0 }]), 'Hazardous: Mek Gunz (Smasha Gun) rolled 2 — failed (1-2): 3 mortal wounds');
});

// unit/test_devastating_wounds.gd: the _apply_damage_to_unit_pool (mortal-wound spill) asserts and
// has_devastating_wounds; the 10e apply_save_damage / no-spillover / FNP-distribution asserts are 10e-only.
import { applyDamageToUnitPool } from '../src/damage/damage.ts';
import { hasDevastatingWounds } from '../src/weapons/keywords.ts';

const poolUnit = (w: number, n: number): O => ({ meta: { name: 'Test Unit', stats: { toughness: 4, save: 3, wounds: w } }, models: Array.from({ length: n }, (_, i) => ({ id: `m${i}`, alive: true, wounds: w, current_wounds: w, base_mm: 32 })) });

test('devastating wounds: mortal-wound pool spills across models', () => {
  let u = poolUnit(1, 3);
  let r = applyDamageToUnitPool('target', 3, u.models, { units: { target: u } });
  assert.ok(r.casualties === 3 && r.damage_applied === 3);
  u = poolUnit(2, 3);
  r = applyDamageToUnitPool('target', 5, u.models, { units: { target: u } });
  assert.ok(r.casualties === 2 && r.damage_applied === 5);
  assert.equal(u.models[2].current_wounds, 1);
  assert.deepEqual(r.diffs.map((d) => [d.path, d.value]), [
    ['units.target.models.0.current_wounds', 0], ['units.target.models.0.alive', false],
    ['units.target.models.1.current_wounds', 0], ['units.target.models.1.alive', false],
    ['units.target.models.2.current_wounds', 1]]);
  const board = { units: { U: { meta: { weapons: [
    { name: 'devastating_bolter', type: 'Ranged', special_rules: 'devastating wounds', damage: '1' },
    { name: 'lethal_bolter', type: 'Ranged', special_rules: 'lethal hits', damage: '1' }] }, models: [] } } };
  assert.equal(hasDevastatingWounds('devastating_bolter', board), true);
  assert.equal(hasDevastatingWounds('lethal_bolter', board), false);
  assert.equal(hasDevastatingWounds('unknown_weapon', board), false);
});
