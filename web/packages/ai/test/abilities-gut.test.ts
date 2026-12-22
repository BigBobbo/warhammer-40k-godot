// Port of the AIAbilityAnalyzer asserts of 40k/tests/unit/test_ai_ability_awareness.gd
// (AI-GAP-4, T7-11). The AIDecisionMaker integration asserts of that file
// (_score_shooting_target, _score_charge_target, _get_lone_operative_safe_position)
// belong to the shooting / charge / movement deciders and are ported with them;
// _estimate_melee_damage's FNP assert is in damage-gut.test.ts.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as A from '../src/eval/abilities.ts';

const here = dirname(fileURLToPath(import.meta.url));
const FX: A.AbilityEffectsTable = JSON.parse(readFileSync(join(here, '..', '..', 'engine', 'src', 'data', 'generated', 'abilities-tables.json'), 'utf8')).ABILITY_EFFECTS;
type U = Record<string, unknown>;

function addUnit(units: Record<string, U>, id: string, name: string, numModels: number, keywords: string[], toughness: number,
  save: number, wounds: number, abilities: unknown[] = [], attachment: U = {}, flags: U = {}): void {
  const models = Array.from({ length: numModels }, (_, i) => ({ id: `m${i + 1}`, alive: true, base_mm: 32, base_type: 'circular', base_dimensions: {}, position: { x: i * 40, y: 0 }, wounds, current_wounds: wounds }));
  const u: U = { id, owner: 2, status: 2, meta: { name, stats: { move: 6, toughness, save, wounds, leadership: 6, objective_control: 2 }, keywords, weapons: [], abilities }, models, flags };
  if (Object.keys(attachment).length > 0) u.attachment_data = attachment;
  units[id] = u;
}
const near = (a: number, b: number, tol: number, msg: string) => assert.ok(Math.abs(a - b) <= tol, `${msg} (got ${a}, expected ${b})`);

test('ability parsing', () => {
  let names = A.getAbilityNames({ meta: { abilities: ['Stealth', 'Lone Operative'] } });
  assert.equal(names.length, 2); assert.ok(names.includes('Stealth')); assert.ok(names.includes('Lone Operative'));
  names = A.getAbilityNames({ meta: { abilities: [{ name: 'Might is Right', type: 'Datasheet', description: '+1 to melee hit rolls' }, { name: 'Da Biggest and da Best', type: 'Datasheet', description: '+4 attacks' }] } });
  assert.equal(names.length, 2); assert.ok(names.includes('Might is Right'));
  assert.equal(A.getAbilityNames({ meta: { abilities: ['Stealth', { name: 'Might is Right', type: 'Datasheet', description: '...' }] } }).length, 2);
  names = A.getAbilityNames({ meta: { abilities: [{ name: 'Core', type: 'Core' }, { name: 'Core', type: 'Faction' }, { name: 'Might is Right', type: 'Datasheet', description: '...' }] } });
  assert.equal(names.length, 1); assert.ok(names.includes('Might is Right'));
  const u = { meta: { abilities: [{ name: 'Stealth', type: 'Datasheet' }, { name: 'Might is Right', type: 'Datasheet' }] } };
  assert.ok(A.unitHasAbility(u, 'Stealth')); assert.ok(!A.unitHasAbility(u, 'Lone Operative'));
  const c = { meta: { abilities: [{ name: 'One Scalpel Short', type: 'Datasheet', description: 'eligible to charge after falling back' }] } };
  // KNOWN GODOT TEST DEFECT: this assert FAILS in Godot itself (test_ai_ability_awareness.gd:
  // 72 passed, 1 failed on 4a76538) — "falling back" does not contain "fall back". The port
  // keeps Godot's answer (false) for parity; the GDScript test's expectation is wrong.
  assert.equal(A.unitHasAbilityContaining(c, 'fall back'), false); assert.ok(A.unitHasAbilityContaining(c, 'charge')); assert.ok(!A.unitHasAbilityContaining(c, 'shoot'));
});

test('leader bonus detection', () => {
  let b = A.getLeaderBonuses(FX, 'u1', { meta: { abilities: [] }, attachment_data: {} }, {});
  assert.ok(!b.has_leader); assert.equal(b.hit_bonus_melee, 0);
  let units: Record<string, U> = {};
  addUnit(units, 'warboss', 'Warboss', 1, ['CHARACTER', 'INFANTRY'], 5, 4, 6, [{ name: 'Drill Boss', type: 'Datasheet', description: '+1 to melee Hit rolls' }]);
  addUnit(units, 'boyz', 'Boyz', 5, ['INFANTRY'], 4, 5, 1, [], { attached_characters: ['warboss'] });
  b = A.getLeaderBonuses(FX, 'boyz', units.boyz, units);
  assert.ok(b.has_leader); assert.equal(b.hit_bonus_melee, 1); assert.equal(b.hit_bonus_ranged, 0);
  units = {};
  addUnit(units, 'bigmek', 'Big Mek', 1, ['CHARACTER', 'INFANTRY'], 5, 3, 5, [{ name: 'Flashiest Gitz', type: 'Datasheet', description: 'Re-roll ranged Hit rolls' }]);
  addUnit(units, 'meganobz', 'Meganobz', 3, ['INFANTRY'], 5, 3, 3, [], { attached_characters: ['bigmek'] });
  b = A.getLeaderBonuses(FX, 'meganobz', units.meganobz, units);
  assert.ok(b.has_leader); assert.equal(b.reroll_hits_ranged, 'all'); assert.equal(b.reroll_hits_melee, 'none');
  units = {};
  addUnit(units, 'painboy', 'Painboy', 1, ['CHARACTER', 'INFANTRY'], 4, 5, 4, [{ name: 'Mad Dok', type: 'Datasheet', description: 'FNP 5+' }]);
  addUnit(units, 'boyz', 'Boyz', 10, ['INFANTRY'], 4, 5, 1, [], { attached_characters: ['painboy'] });
  assert.equal(A.getLeaderBonuses(FX, 'boyz', units.boyz, units).has_fnp, 5);
});

test('Fall Back and X / Advance and X', () => {
  let units: Record<string, U> = {};
  addUnit(units, 'grotsnik', 'Mad Dok Grotsnik', 1, ['CHARACTER', 'INFANTRY'], 5, 5, 5, [{ name: 'One Scalpel Short of a Medpack', type: 'Datasheet', description: 'Eligible to charge after falling back' }]);
  addUnit(units, 'boyz', 'Boyz', 10, ['INFANTRY'], 4, 5, 1, [], { attached_characters: ['grotsnik'] });
  assert.ok(A.canFallBackAndCharge(FX, 'boyz', units.boyz, units), 'Unit with Grotsnik can Fall Back and Charge');
  assert.ok(A.canFallBackAndCharge(FX, 'u1', { id: 'u1', meta: { abilities: [] }, flags: { effect_fall_back_and_charge: true }, attachment_data: {} }, {}));
  assert.ok(!A.canFallBackAndShoot(FX, 'u1', { id: 'u1', meta: { abilities: [{ name: 'Stealth', type: 'Datasheet' }] }, flags: {}, attachment_data: {} }, {}));
  assert.ok(A.canFallBackAndCharge(FX, 'u1', { id: 'u1', meta: { abilities: [{ name: 'Unknown Ability', type: 'Datasheet', description: 'This unit can fall back and still charge in the same turn' }] }, flags: {}, attachment_data: {} }, {}));
  units = {};
  addUnit(units, 'champion', 'Blade Champion', 1, ['CHARACTER', 'INFANTRY'], 5, 2, 6, [{ name: 'Martial Inspiration', type: 'Datasheet', description: 'Once per battle advance and charge' }]);
  addUnit(units, 'custodians', 'Custodian Guard', 3, ['INFANTRY'], 6, 2, 3, [], { attached_characters: ['champion'] });
  assert.ok(A.canAdvanceAndCharge(FX, 'custodians', units.custodians, units));
  assert.ok(A.canAdvanceAndShoot(FX, 'u1', { id: 'u1', meta: { abilities: [] }, flags: { effect_advance_and_shoot: true }, attachment_data: {} }, {}));
});

test('defensive abilities', () => {
  assert.equal(A.getUnitFnp({ meta: { stats: { fnp: 5 } }, flags: {} }), 5);
  assert.equal(A.getUnitFnp({ meta: { stats: {} }, flags: { effect_fnp: 6 } }), 6);
  assert.equal(A.getUnitFnp({ meta: { stats: { fnp: 6 } }, flags: { effect_fnp: 5 } }), 5);
  near(A.getFnpDamageMultiplier(5), 4 / 6, 0.01, 'FNP 5+');
  near(A.getFnpDamageMultiplier(6), 5 / 6, 0.01, 'FNP 6+');
  near(A.getFnpDamageMultiplier(0), 1.0, 0.001, 'no FNP');
  assert.ok(A.hasStealth({ meta: { abilities: [{ name: 'Stealth', type: 'Datasheet' }] }, flags: {} }));
  assert.ok(A.hasStealth({ meta: { abilities: [] }, flags: { effect_stealth: true } }));
  assert.ok(A.hasLoneOperative({ meta: { abilities: [{ name: 'Lone Operative', type: 'Datasheet' }] } }));
  assert.ok(!A.hasLoneOperative({ meta: { abilities: [{ name: 'Stealth', type: 'Datasheet' }] } }));
  assert.ok(A.isLoneOperativeProtected({ meta: { abilities: [{ name: 'Lone Operative', type: 'Datasheet' }] }, attachment_data: {}, attached_to: null }));
  assert.ok(!A.isLoneOperativeProtected({ meta: { abilities: [{ name: 'Lone Operative', type: 'Datasheet' }] }, attachment_data: { attached_characters: ['char_1'] }, attached_to: null }));
});

test('offensive / defensive multipliers and the profile', () => {
  near(A.getOffensiveMultiplierRanged(FX, 'u1', { id: 'u1', meta: { abilities: [] }, attachment_data: {} }, {}), 1.0, 0.001, 'no bonuses');
  let units: Record<string, U> = {};
  addUnit(units, 'badrukk', 'Badrukk', 1, ['CHARACTER'], 5, 4, 5, [{ name: 'Flashiest Gitz', type: 'Datasheet', description: 'Reroll ranged hits' }]);
  addUnit(units, 'flashgitz', 'Flash Gitz', 5, ['INFANTRY'], 4, 4, 2, [], { attached_characters: ['badrukk'] });
  let m = A.getOffensiveMultiplierRanged(FX, 'flashgitz', units.flashgitz, units);
  assert.ok(m > 1.0); assert.ok(m >= 1.30);
  units = {};
  addUnit(units, 'bigmek', 'Big Mek', 1, ['CHARACTER'], 5, 3, 5, [{ name: 'Flashiest Gitz', type: 'Datasheet', description: 'Reroll ranged Hits' }]);
  addUnit(units, 'meganobz', 'Meganobz', 3, ['INFANTRY'], 5, 3, 3, [], { attached_characters: ['bigmek'] });
  assert.ok(A.getOffensiveMultiplierRanged(FX, 'meganobz', units.meganobz, units) > 1.0);
  near(A.getDefensiveMultiplier(FX, 'u1', { id: 'u1', meta: { abilities: [], stats: {} }, flags: {}, attachment_data: {} }, {}), 1.0, 0.001, 'none');
  m = A.getDefensiveMultiplier(FX, 'u1', { id: 'u1', meta: { abilities: [], stats: { fnp: 5 } }, flags: {}, attachment_data: {} }, {});
  assert.ok(m > 1.3); near(m, 1.5, 0.1, 'FNP 5+');
  m = A.getDefensiveMultiplier(FX, 'u1', { id: 'u1', meta: { abilities: [{ name: 'Stealth', type: 'Datasheet' }], stats: {} }, flags: {}, attachment_data: {} }, {});
  assert.ok(m > 1.0); near(m, 1.15, 0.05, 'Stealth');
  units = {};
  addUnit(units, 'painboy', 'Painboy', 1, ['CHARACTER'], 4, 5, 4, [{ name: 'Mad Dok', type: 'Datasheet', description: 'FNP 5+' }]);
  addUnit(units, 'boyz', 'Boyz', 10, ['INFANTRY'], 4, 5, 1, [{ name: 'Objective Secured', type: 'Datasheet', description: 'Sticky objectives' }], { attached_characters: ['painboy'] });
  const p = A.getUnitAbilityProfile(FX, 'boyz', units.boyz, units);
  assert.ok(p.leader_bonuses.has_leader); assert.equal(p.has_fnp, 5); assert.ok(p.abilities.includes('Objective Secured')); assert.ok(p.defensive_mult > 1.0);
});

test('Deadly Demise (T7-11)', () => {
  assert.ok(A.hasDeadlyDemise({ meta: { abilities: [{ name: 'Deadly Demise D3', type: 'Datasheet', description: 'When destroyed, roll D3 mortal wounds' }] } }));
  assert.equal(A.getDeadlyDemiseValue({ meta: { abilities: [{ name: 'Deadly Demise D3', type: 'Datasheet', description: 'Roll D3 mortal wounds' }] } }), 3);
  assert.equal(A.getDeadlyDemiseValue({ meta: { abilities: [{ name: 'Deadly Demise D6', type: 'Datasheet', description: 'Roll D6 mortal wounds' }] } }), 6);
  const none = { meta: { abilities: [{ name: 'Stealth', type: 'Datasheet' }] } };
  assert.ok(!A.hasDeadlyDemise(none)); assert.equal(A.getDeadlyDemiseValue(none), 0);
  assert.ok(A.isUnitDoomed({ models: [{ id: 'm1', alive: true, wounds: 12, current_wounds: 2 }] }));
  assert.ok(!A.isUnitDoomed({ models: [{ id: 'm1', alive: true, wounds: 12, current_wounds: 8 }] }));
  const units: Record<string, U> = {};
  addUnit(units, 'vehicle', 'Battlewagon', 1, ['VEHICLE'], 12, 3, 16, [{ name: 'Deadly Demise D6', type: 'Datasheet', description: 'D6 mortal wounds' }]);
  ((units.vehicle.models as U[])[0]).current_wounds = 3;
  const p = A.getUnitAbilityProfile(FX, 'vehicle', units.vehicle, units);
  assert.ok(p.has_deadly_demise); assert.equal(p.deadly_demise_value, 6); assert.ok(p.is_doomed);
});
