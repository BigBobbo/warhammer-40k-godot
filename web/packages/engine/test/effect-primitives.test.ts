// Port of 40k/tests/unit/test_effect_primitives.gd (GUT, 733 lines): every
// assert, same inputs, against src/effects. Section numbers follow the GUT file.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as E from '../src/effects/index.ts';
import * as V from '../src/effects/vocabulary.ts';

type O = { [k: string]: any };

function makeUnit(flags: O = {}): O {
  return { meta: { name: 'Test Unit', keywords: ['INFANTRY'] }, models: [{ alive: true, wounds: 2, current_wounds: 2 }], flags, owner: 1 };
}

const paths = (d: { path: string }[]): string[] => d.map((x) => x.path);

// Section 1: constants
test('1: effect type constants', () => {
  assert.equal(V.GRANT_INVULN, 'grant_invuln');
  assert.equal(V.GRANT_COVER, 'grant_cover');
  assert.equal(V.GRANT_STEALTH, 'grant_stealth');
  assert.equal(V.GRANT_FNP, 'grant_fnp');
  assert.equal(V.GRANT_KEYWORD, 'grant_keyword');
  assert.equal(V.GRANT_PRECISION, 'grant_precision');
  assert.equal(V.MORTAL_WOUNDS, 'mortal_wounds');
  assert.equal(V.REROLL_LAST_ROLL, 'reroll_last_roll');
  assert.equal(V.FIGHT_NEXT, 'fight_next');
  assert.equal(V.AUTO_PASS_SHOCK, 'auto_pass_battle_shock');
  assert.equal(V.OVERWATCH_SHOOT, 'overwatch_shoot');
  assert.equal(V.COUNTER_CHARGE, 'counter_charge');
});

test('1: flag name constants start with effect_', () => {
  for (const f of [V.FLAG_INVULN, V.FLAG_COVER, V.FLAG_STEALTH, V.FLAG_FNP, V.FLAG_PRECISION_MELEE, V.FLAG_PRECISION_RANGED, V.FLAG_LETHAL_HITS, V.FLAG_SUSTAINED_HITS, V.FLAG_DEVASTATING_WOUNDS, V.FLAG_IGNORES_COVER]) {
    assert.ok(f.startsWith('effect_'), f);
  }
});

// Section 2: persistent effects
test('2: grant_invuln', () => {
  const d = E.applyEffects([{ type: 'grant_invuln', value: 6 }], 'U_TEST');
  assert.equal(d.length, 1);
  assert.equal(d[0].op, 'set');
  assert.equal(d[0].path, 'units.U_TEST.flags.effect_invuln');
  assert.equal(d[0].value, 6);
});

test('2: grant_cover / grant_stealth', () => {
  let d = E.applyEffects([{ type: 'grant_cover' }], 'U_TEST');
  assert.equal(d.length, 1);
  assert.equal(d[0].path, 'units.U_TEST.flags.effect_cover');
  assert.equal(d[0].value, true);
  d = E.applyEffects([{ type: 'grant_stealth' }], 'U_TEST');
  assert.equal(d.length, 1);
  assert.equal(d[0].path, 'units.U_TEST.flags.effect_stealth');
  assert.equal(d[0].value, true);
});

test('2: multiple effects, smokescreen pattern', () => {
  let d = E.applyEffects([{ type: 'grant_invuln', value: 6 }, { type: 'grant_cover' }], 'U_INFANTRY');
  assert.equal(d.length, 2);
  assert.equal(d[0].path, 'units.U_INFANTRY.flags.effect_invuln');
  assert.equal(d[0].value, 6);
  assert.equal(d[1].path, 'units.U_INFANTRY.flags.effect_cover');
  assert.equal(d[1].value, true);
  d = E.applyEffects([{ type: 'grant_cover' }, { type: 'grant_stealth' }], 'U_SMOKE');
  assert.deepEqual(paths(d), ['units.U_SMOKE.flags.effect_cover', 'units.U_SMOKE.flags.effect_stealth']);
});

test('2: grant_fnp, plus_one_hit, worsen_ap, crit_hit_on', () => {
  let d = E.applyEffects([{ type: 'grant_fnp', value: 5 }], 'U_TEST');
  assert.equal(d.length, 1);
  assert.equal(d[0].path, 'units.U_TEST.flags.effect_fnp');
  assert.equal(d[0].value, 5);
  d = E.applyEffects([{ type: 'plus_one_hit' }], 'U_TEST');
  assert.deepEqual(paths(d), ['units.U_TEST.flags.effect_plus_one_hit']);
  d = E.applyEffects([{ type: 'worsen_ap', value: 1 }], 'U_TEST');
  assert.deepEqual(paths(d), ['units.U_TEST.flags.effect_worsen_ap']);
  assert.equal(d[0].value, 1);
  d = E.applyEffects([{ type: 'crit_hit_on', value: 5 }], 'U_TEST');
  assert.deepEqual(paths(d), ['units.U_TEST.flags.effect_crit_hit_on']);
  assert.equal(d[0].value, 5);
});

// Section 3: grant_keyword
test('3: grant_keyword maps keyword + scope to a flag', () => {
  const one = (keyword: string, scope: string, unit = 'U_TEST'): string[] => paths(E.applyEffects([{ type: 'grant_keyword', keyword, scope }], unit));
  let d = E.applyEffects([{ type: 'grant_keyword', keyword: 'PRECISION', scope: 'melee' }], 'U_CHAR');
  assert.deepEqual(paths(d), ['units.U_CHAR.flags.effect_precision_melee']);
  assert.equal(d[0].value, true);
  d = E.applyEffects([{ type: 'grant_keyword', keyword: 'PRECISION', scope: 'ranged' }], 'U_CHAR');
  assert.deepEqual(paths(d), ['units.U_CHAR.flags.effect_precision_ranged']);
  assert.equal(d[0].value, true);
  assert.deepEqual(one('LETHAL HITS', 'all'), ['units.U_TEST.flags.effect_lethal_hits']);
  assert.deepEqual(one('SUSTAINED HITS', 'all'), ['units.U_TEST.flags.effect_sustained_hits']);
  assert.deepEqual(one('DEVASTATING WOUNDS', 'all'), ['units.U_TEST.flags.effect_devastating_wounds']);
  assert.deepEqual(one('IGNORES COVER', 'all'), ['units.U_TEST.flags.effect_ignores_cover']);
  assert.deepEqual(one('UNKNOWN_ABILITY', 'all'), [], 'unknown keyword: no diffs');
});

// Section 4: grant_precision
test('4: grant_precision scopes', () => {
  assert.deepEqual(paths(E.applyEffects([{ type: 'grant_precision', scope: 'melee' }], 'U_TEST')), ['units.U_TEST.flags.effect_precision_melee']);
  assert.deepEqual(paths(E.applyEffects([{ type: 'grant_precision', scope: 'ranged' }], 'U_TEST')), ['units.U_TEST.flags.effect_precision_ranged']);
  assert.deepEqual(paths(E.applyEffects([{ type: 'grant_precision', scope: 'all' }], 'U_TEST')), ['units.U_TEST.flags.effect_precision_melee', 'units.U_TEST.flags.effect_precision_ranged']);
});

// Section 5: instant effects
test('5: instant and unknown effects produce no diffs', () => {
  for (const e of [{ type: 'mortal_wounds', dice: 6, threshold: 4 }, { type: 'reroll_last_roll' }, { type: 'fight_next' }, { type: 'auto_pass_battle_shock' }, { type: 'overwatch_shoot', hit_on: 6 }, { type: 'counter_charge' }, { type: 'totally_unknown_effect' }]) {
    assert.equal(E.applyEffects([e], 'U_TEST').length, 0, e.type);
  }
  const d = E.applyEffects([{ type: 'grant_cover' }, { type: 'mortal_wounds', dice: 6, threshold: 4 }, { type: 'grant_stealth' }], 'U_TEST');
  assert.deepEqual(paths(d), ['units.U_TEST.flags.effect_cover', 'units.U_TEST.flags.effect_stealth'], 'only persistent effects produce diffs');
});

// Section 6: clear_effects
test('6: clear_effects removes only the effects\' flags', () => {
  let flags: O = { effect_invuln: 6, effect_cover: true, other_flag: true };
  E.clearEffects([{ type: 'grant_invuln', value: 6 }], 'U_TEST', flags);
  assert.ok(!Object.hasOwn(flags, 'effect_invuln'));
  assert.ok(Object.hasOwn(flags, 'effect_cover'));
  assert.ok(Object.hasOwn(flags, 'other_flag'));
  flags = { effect_invuln: 6, effect_cover: true };
  E.clearEffects([{ type: 'grant_invuln', value: 6 }, { type: 'grant_cover' }], 'U_TEST', flags);
  assert.deepEqual(flags, {});
  flags = { effect_cover: true, effect_stealth: true };
  E.clearEffects([{ type: 'grant_cover' }, { type: 'grant_stealth' }], 'U_TEST', flags);
  assert.deepEqual(flags, {});
  flags = { effect_precision_melee: true };
  E.clearEffects([{ type: 'grant_keyword', keyword: 'PRECISION', scope: 'melee' }], 'U_TEST', flags);
  assert.ok(!Object.hasOwn(flags, 'effect_precision_melee'));
  flags = { effect_precision_melee: true };
  E.clearEffects([{ type: 'grant_precision', scope: 'melee' }], 'U_TEST', flags);
  assert.ok(!Object.hasOwn(flags, 'effect_precision_melee'));
  flags = { effect_precision_melee: true, effect_precision_ranged: true };
  E.clearEffects([{ type: 'grant_precision', scope: 'all' }], 'U_TEST', flags);
  assert.deepEqual(flags, {});
  flags = { effect_cover: true };
  E.clearEffects([{ type: 'mortal_wounds', dice: 6, threshold: 4 }], 'U_TEST', flags);
  assert.ok(Object.hasOwn(flags, 'effect_cover'), 'instant effect clear is a no-op');
  flags = {};
  E.clearEffects([{ type: 'grant_invuln', value: 6 }, { type: 'grant_cover' }, { type: 'grant_stealth' }], 'U_TEST', flags);
  assert.equal(Object.keys(flags).length, 0, 'missing flags are safe');
});

// Section 7: clear_all_effect_flags
test('7: clear_all_effect_flags', () => {
  const flags: O = { effect_invuln: 6, effect_cover: true, effect_stealth: true, battle_shocked: false, has_shot: true };
  E.clearAllEffectFlags(flags);
  assert.deepEqual(flags, { battle_shocked: false, has_shot: true });
  const empty: O = {};
  E.clearAllEffectFlags(empty);
  assert.equal(Object.keys(empty).length, 0);
});

// Section 8: queries
test('8: query helpers', () => {
  assert.equal(E.hasEffectInvuln(makeUnit({ effect_invuln: 6 })), true);
  assert.equal(E.hasEffectInvuln(makeUnit({})), false);
  assert.equal(E.getEffectInvuln(makeUnit({ effect_invuln: 5 })), 5);
  assert.equal(E.getEffectInvuln(makeUnit({})), 0);
  assert.equal(E.hasEffectCover(makeUnit({ effect_cover: true })), true);
  assert.equal(E.hasEffectCover(makeUnit({})), false);
  assert.equal(E.hasEffectStealth(makeUnit({ effect_stealth: true })), true);
  assert.equal(E.hasEffectStealth(makeUnit({})), false);
  assert.equal(E.hasEffectPrecisionMelee(makeUnit({ effect_precision_melee: true })), true);
  assert.equal(E.hasEffectPrecisionMelee(makeUnit({})), false);
  assert.equal(E.hasEffectPrecisionRanged(makeUnit({ effect_precision_ranged: true })), true);
  assert.equal(E.hasEffectPrecisionRanged(makeUnit({})), false);
  assert.equal(E.hasEffectFnp(makeUnit({ effect_fnp: 5 })), true);
  assert.equal(E.hasEffectFnp(makeUnit({})), false);
  assert.equal(E.getEffectFnp(makeUnit({ effect_fnp: 4 })), 4);
  assert.equal(E.getEffectFnp(makeUnit({})), 0);
  assert.equal(E.hasAnyEffectFlag(makeUnit({ effect_cover: true })), true);
  assert.equal(E.hasAnyEffectFlag(makeUnit({ battle_shocked: true })), false);
  assert.equal(E.hasAnyEffectFlag(makeUnit({})), false);
  const noFlags = { meta: { name: 'Test' }, models: [] };
  assert.equal(E.hasEffectInvuln(noFlags), false);
  assert.equal(E.getEffectInvuln(noFlags), 0);
  assert.equal(E.hasEffectCover(noFlags), false);
  assert.equal(E.hasEffectStealth(noFlags), false);
});

// Section 9: flag names
test('9: get_flag_names_for_effects', () => {
  let f = E.getFlagNamesForEffects([{ type: 'grant_invuln', value: 6 }, { type: 'grant_cover' }]);
  assert.ok(f.includes('effect_invuln') && f.includes('effect_cover'));
  assert.equal(f.length, 2);
  f = E.getFlagNamesForEffects([{ type: 'grant_cover' }, { type: 'grant_stealth' }]);
  assert.ok(f.includes('effect_cover') && f.includes('effect_stealth'));
  f = E.getFlagNamesForEffects([{ type: 'grant_keyword', keyword: 'PRECISION', scope: 'melee' }]);
  assert.ok(f.includes('effect_precision_melee'));
  f = E.getFlagNamesForEffects([{ type: 'mortal_wounds', dice: 6, threshold: 4 }, { type: 'reroll_last_roll' }, { type: 'fight_next' }]);
  assert.equal(f.length, 0, 'instant effects have no flag names');
});

// Section 10: classification
test('10: is_instant_effect / is_persistent_effect', () => {
  for (const t of ['mortal_wounds', 'mortal_wounds_toughness_based', 'reroll_last_roll', 'fight_next', 'overwatch_shoot', 'counter_charge', 'auto_pass_battle_shock', 'arrive_from_reserves', 'discard_and_draw_secondary']) assert.equal(E.isInstantEffect(t), true, t);
  for (const t of ['grant_invuln', 'grant_cover', 'grant_stealth', 'grant_keyword', 'plus_one_hit']) assert.equal(E.isInstantEffect(t), false, t);
  for (const t of ['grant_invuln', 'grant_cover', 'grant_stealth', 'grant_keyword', 'grant_precision', 'plus_one_hit', 'worsen_ap']) assert.equal(E.isPersistentEffect(t), true, t);
  for (const t of ['mortal_wounds', 'reroll_last_roll', 'fight_next']) assert.equal(E.isPersistentEffect(t), false, t);
});

// Section 11: all persistent flag names
test('11: get_all_persistent_flag_names', () => {
  const all = E.getAllPersistentFlagNames();
  assert.ok(all.length > 0);
  for (const f of ['effect_invuln', 'effect_cover', 'effect_stealth', 'effect_fnp', 'effect_precision_melee', 'effect_precision_ranged', 'effect_lethal_hits', 'effect_sustained_hits', 'effect_devastating_wounds', 'effect_ignores_cover', 'effect_plus_one_hit', 'effect_minus_one_hit', 'effect_worsen_ap', 'effect_minus_damage']) {
    assert.ok(all.includes(f), f);
  }
});

// Section 12: stratagem definitions
test('12: core stratagem effect lists', () => {
  let d = E.applyEffects([{ type: 'grant_invuln', value: 6 }, { type: 'grant_cover' }], 'U_INFANTRY_A');
  assert.equal(d.length, 2);
  assert.deepEqual(d[0], { op: 'set', path: 'units.U_INFANTRY_A.flags.effect_invuln', value: 6 });
  assert.deepEqual(d[1], { op: 'set', path: 'units.U_INFANTRY_A.flags.effect_cover', value: true });
  d = E.applyEffects([{ type: 'grant_cover' }, { type: 'grant_stealth' }], 'U_SMOKE_A');
  assert.deepEqual(paths(d), ['units.U_SMOKE_A.flags.effect_cover', 'units.U_SMOKE_A.flags.effect_stealth']);
  d = E.applyEffects([{ type: 'grant_keyword', keyword: 'PRECISION', scope: 'melee' }], 'U_CHARACTER_A');
  assert.deepEqual(d, [{ op: 'set', path: 'units.U_CHARACTER_A.flags.effect_precision_melee', value: true }]);
  assert.equal(E.applyEffects([{ type: 'mortal_wounds', dice: 6, threshold: 4 }], 'U_TEST').length, 0, 'Grenade');
  assert.equal(E.applyEffects([{ type: 'reroll_last_roll' }], 'U_TEST').length, 0, 'Command Re-roll');
  assert.equal(E.applyEffects([{ type: 'fight_next' }], 'U_TEST').length, 0, 'Counter-Offensive');
  assert.equal(E.applyEffects([{ type: 'overwatch_shoot', hit_on: 6 }], 'U_TEST').length, 0, 'Fire Overwatch');
});

// Section 13: round trip
test('13: apply then clear', () => {
  const effects = [{ type: 'grant_invuln', value: 6 }, { type: 'grant_cover' }];
  const unitFlags: O = { effect_invuln: 6, effect_cover: true };
  assert.equal(Object.keys(unitFlags).length, 2);
  E.clearEffects(effects, 'U_TEST', unitFlags);
  assert.equal(Object.keys(unitFlags).length, 0);
  const keep: O = { effect_invuln: 6, effect_cover: true, battle_shocked: false, has_shot: true, advanced: false };
  E.clearEffects(effects, 'U_TEST', keep);
  assert.deepEqual(keep, { battle_shocked: false, has_shot: true, advanced: false });
});
