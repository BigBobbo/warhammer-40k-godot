// Ports of tests/unit/test_unit_ability_manager.gd and tests/unit/test_aura_abilities.gd
// asserts (src/abilities/unit.ts). Not ported: the RulesEngine FNP integration
// testcases (RulesEngine.get_unit_fnp, 2.4) and the save/load round trip
// (the manager state is state.unit_ability_manager: nothing to save).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Tx } from '../src/core/tx.ts';
import { UnitStatus } from '../src/state/schema.ts';
import {
  abilityDef,
  closestModelDistance,
  collectAuraSources,
  findEnemyUnitsWithinAura,
  findFriendlyUnitsWithinAura,
  findUnitsInAuraRange,
  getAbilityAttackType,
  getActiveAbilityEffectsForUnit,
  getAuraAbilitiesOnUnit,
  getUnitAbilitySummary,
  isUnitInAura,
  onMovementPhaseStart,
  onPhaseEnd,
  onPhaseStart,
  unitHasActiveAbility,
  unitHasLeaderAbility,
  abilityTables,
} from '../src/abilities/index.ts';
import { getEffectFnp, hasEffectFallBackAndCharge, hasEffectPlusOneHit } from '../src/effects/query.ts';
import { makeCtx } from './support/stratagem-goldens.ts';
import type { Obj } from './support/stratagem-goldens.ts';

const ctx = makeCtx();
const FIGHT = 10;
const SHOOTING = 8;

function freshState(): Obj {
  return { meta: { phase: 10, active_player: 1, battle_round: 1 }, players: { '1': { cp: 0 }, '2': { cp: 0 } }, factions: {}, board: { objectives: [] }, units: {} };
}

function bodyguard(s: Obj, id: string, owner: number, abilities: Obj[] = [], n = 5): Obj {
  const models = [];
  for (let i = 0; i < n; i++) models.push({ id: `m${i + 1}`, wounds: 2, current_wounds: 2, base_mm: 32, position: { x: 100 + i * 20, y: 100 }, alive: true, status_effects: [] });
  s.units[id] = { id, squad_id: id, owner, status: UnitStatus.DEPLOYED, meta: { name: 'Boyz', keywords: ['INFANTRY', 'ORKS'], stats: { move: 6, toughness: 5, save: 5, wounds: 1, leadership: 7, objective_control: 2 }, abilities }, models, flags: {}, attachment_data: { attached_characters: [] } };
  return s.units[id];
}

function leader(s: Obj, id: string, owner: number, abilities: Obj[] = []): Obj {
  s.units[id] = { id, squad_id: id, owner, status: UnitStatus.DEPLOYED, meta: { name: 'Warboss', keywords: ['CHARACTER', 'INFANTRY', 'ORKS'], stats: { move: 6, toughness: 5, save: 4, wounds: 6, leadership: 6, objective_control: 1 }, abilities }, models: [{ id: 'm1', wounds: 6, current_wounds: 6, base_mm: 40, position: { x: 100, y: 100 }, alive: true, status_effects: [] }], flags: {}, attached_to: null };
  return s.units[id];
}

function attach(s: Obj, leaderId: string, bgId: string): void {
  s.units[leaderId].attached_to = bgId;
  s.units[bgId].attachment_data.attached_characters.push(leaderId);
}

const ab = (name: string): Obj => ({ name, type: 'Datasheet', description: '...' });

test('ability table: required entries and structure', () => {
  const table = abilityTables(ctx).ABILITY_EFFECTS;
  for (const n of ['Drill Boss', 'Flashiest Gitz', 'Mad Dok', 'Stand Vigil']) assert.ok(Object.hasOwn(table, n), n);
  for (const n of Object.keys(table)) for (const k of ['condition', 'effects', 'target', 'attack_type', 'implemented']) assert.ok(Object.hasOwn(table[n], k), `${n}.${k}`);
  const db = abilityDef(ctx, 'Drill Boss');
  assert.deepEqual([db.condition, db.target, db.attack_type, db.implemented, db.effects.length, db.effects[0].type], ['while_leading', 'led_unit', 'melee', true, 1, 'plus_one_hit']);
  const fg = abilityDef(ctx, 'Flashiest Gitz');
  assert.deepEqual([fg.condition, fg.target, fg.attack_type, fg.implemented, fg.effects[0].type, fg.effects[0].scope], ['while_leading', 'led_unit', 'ranged', true, 'reroll_hits', 'all']);
  const md = abilityDef(ctx, 'Mad Dok');
  assert.deepEqual([md.condition, md.target, md.implemented, md.effects[0].type, md.effects[0].value], ['while_leading', 'led_unit', true, 'grant_fnp', 5]);
  const sv = abilityDef(ctx, 'Stand Vigil');
  assert.equal(sv.condition, 'cus11e');
  assert.equal(sv.effects.length, 0);
  assert.ok(!Object.hasOwn(sv, 'objective_upgrade_effects'));
  assert.ok(String(sv.description).includes('LETHAL HITS'));
  assert.deepEqual(abilityDef(ctx, 'Totally Fake Ability'), {});
});

test('leader abilities: applied to the bodyguard in their phases only; FNP; reroll scope; none unattached or with a dead leader', () => {
  let s = freshState();
  bodyguard(s, 'U_BOYZ_A', 1);
  leader(s, 'U_WARBOSS_A', 1, [ab('Drill Boss')]);
  attach(s, 'U_WARBOSS_A', 'U_BOYZ_A');
  onPhaseStart(ctx, s, new Tx(s), FIGHT);
  assert.ok(hasEffectPlusOneHit(s.units.U_BOYZ_A));
  s = freshState();
  bodyguard(s, 'U_BOYZ_A', 1);
  leader(s, 'U_WARBOSS_A', 1, [ab('Drill Boss')]);
  attach(s, 'U_WARBOSS_A', 'U_BOYZ_A');
  onPhaseStart(ctx, s, new Tx(s), SHOOTING);
  assert.ok(!hasEffectPlusOneHit(s.units.U_BOYZ_A), 'melee ability not in Shooting');
  s = freshState();
  bodyguard(s, 'U_BOYZ_A', 1);
  leader(s, 'U_NOB', 1, [ab('Flashiest Gitz')]);
  attach(s, 'U_NOB', 'U_BOYZ_A');
  onPhaseStart(ctx, s, new Tx(s), SHOOTING);
  assert.equal(s.units.U_BOYZ_A.flags.effect_reroll_hits, 'all');
  s = freshState();
  bodyguard(s, 'U_BOYZ_A', 1);
  leader(s, 'U_PAINBOY', 1, [ab('Mad Dok')]);
  attach(s, 'U_PAINBOY', 'U_BOYZ_A');
  onPhaseStart(ctx, s, new Tx(s), FIGHT);
  assert.equal(getEffectFnp(s.units.U_BOYZ_A), 5);
  s = freshState();
  bodyguard(s, 'U_BOYZ_A', 1);
  leader(s, 'U_WARBOSS_A', 1, [ab('Drill Boss')]);
  onPhaseStart(ctx, s, new Tx(s), FIGHT);
  assert.ok(!hasEffectPlusOneHit(s.units.U_BOYZ_A), 'unattached');
  s = freshState();
  bodyguard(s, 'U_BOYZ_A', 1);
  leader(s, 'U_WARBOSS_A', 1, [ab('Drill Boss')]);
  attach(s, 'U_WARBOSS_A', 'U_BOYZ_A');
  s.units.U_WARBOSS_A.models[0].alive = false;
  onPhaseStart(ctx, s, new Tx(s), FIGHT);
  assert.ok(!hasEffectPlusOneHit(s.units.U_BOYZ_A), 'dead leader');
});

test('Stand Vigil (codex marker row) grants no 10e wound re-roll', () => {
  const s = freshState();
  s.board.objectives = [{ id: 'obj_1', position: { x: 110, y: 100 }, zone: 'no_mans_land' }];
  s.mission_manager = { objective_control_state: { obj_1: 1 } };
  bodyguard(s, 'U_GUARD_A', 1, [ab('Stand Vigil')]);
  for (const phase of [SHOOTING, FIGHT]) {
    onPhaseStart(ctx, s, new Tx(s), phase);
    assert.equal(s.units.U_GUARD_A.flags.effect_reroll_wounds ?? '', '', `phase ${phase}`);
  }
});

test('lifecycle and queries: tracking, clear at phase end, summary, leader / attack-type queries, multiple leaders', () => {
  const s = freshState();
  bodyguard(s, 'U_BOYZ_A', 1);
  leader(s, 'U_WARBOSS_A', 1, [ab('Drill Boss')]);
  attach(s, 'U_WARBOSS_A', 'U_BOYZ_A');
  onPhaseStart(ctx, s, new Tx(s), FIGHT);
  const eff = getActiveAbilityEffectsForUnit(s, 'U_BOYZ_A');
  assert.equal(eff.length, 1);
  assert.deepEqual([eff[0].ability_name, eff[0].source_unit_id, eff[0].target_unit_id, eff[0].attack_type], ['Drill Boss', 'U_WARBOSS_A', 'U_BOYZ_A', 'melee']);
  assert.ok(unitHasActiveAbility(s, 'U_BOYZ_A', 'Drill Boss'));
  assert.ok(!unitHasActiveAbility(s, 'U_BOYZ_A', 'Flashiest Gitz'));
  assert.ok(unitHasLeaderAbility(s.units.U_BOYZ_A, 'Drill Boss', s.units));
  assert.ok(!unitHasLeaderAbility(s.units.U_BOYZ_A, 'Flashiest Gitz', s.units));
  onPhaseEnd(ctx, s, new Tx(s), FIGHT);
  assert.ok(!hasEffectPlusOneHit(s.units.U_BOYZ_A), 'cleared at phase end');
  assert.equal(getAbilityAttackType(ctx, 'Drill Boss'), 'melee');
  assert.equal(getAbilityAttackType(ctx, 'Flashiest Gitz'), 'ranged');
  assert.equal(getAbilityAttackType(ctx, 'Unknown'), 'all');
  const t = freshState();
  bodyguard(t, 'U_BOYZ_A', 1, [ab('Drill Boss'), ab('Unknown Power')]);
  const sum = getUnitAbilitySummary(ctx, t, 'U_BOYZ_A');
  assert.equal(sum.length, 2);
  assert.deepEqual([sum[0].name, sum[0].implemented, sum[0].has_definition], ['Drill Boss', true, true]);
  assert.deepEqual([sum[1].name, sum[1].implemented, sum[1].has_definition], ['Unknown Power', false, false]);
  const m = freshState();
  bodyguard(m, 'U_BOYZ_A', 1);
  leader(m, 'U_WARBOSS_A', 1, [ab('Drill Boss')]);
  leader(m, 'U_PAINBOY_A', 1, [ab('Mad Dok')]);
  attach(m, 'U_WARBOSS_A', 'U_BOYZ_A');
  attach(m, 'U_PAINBOY_A', 'U_BOYZ_A');
  onPhaseStart(ctx, m, new Tx(m), FIGHT);
  assert.ok(hasEffectPlusOneHit(m.units.U_BOYZ_A));
  assert.equal(getEffectFnp(m.units.U_BOYZ_A), 5);
  assert.equal(getActiveAbilityEffectsForUnit(m, 'U_BOYZ_A').length, 2);
});

test('eligibility (Movement start): One Scalpel Short of a Medpack grants fall back and charge to the led unit', () => {
  const s = freshState();
  bodyguard(s, 'U_BOYZ_A', 1);
  leader(s, 'U_GROTSNIK_A', 1, [ab('One Scalpel Short of a Medpack')]);
  attach(s, 'U_GROTSNIK_A', 'U_BOYZ_A');
  onMovementPhaseStart(ctx, s, new Tx(s));
  assert.ok(hasEffectFallBackAndCharge(s.units.U_BOYZ_A));
});

// ── test_aura_abilities.gd ─────────────────────────────────────────────
function auraUnit(s: Obj, id: string, owner: number, x: number, y: number, abilities: Obj[] = []): Obj {
  s.units[id] = { id, squad_id: id, owner, status: UnitStatus.DEPLOYED, embarked_in: '', meta: { name: id, keywords: ['INFANTRY'], stats: { wounds: 2 }, abilities, weapons: [] }, models: [{ id: 'm1', wounds: 2, current_wounds: 2, base_mm: 32, position: { x: x * 40, y: y * 40 }, alive: true, status_effects: [] }], flags: {}, attachment_data: { attached_characters: [] } };
  return s.units[id];
}

test('auras: Omni-scramblers definition, distances, range search filters, helpers, sources, queries', () => {
  const om = abilityDef(ctx, 'Omni-scramblers');
  assert.deepEqual([om.condition, om.aura_range, om.aura_target], ['aura', 12, 'enemy']);
  let s = freshState();
  assert.ok(closestModelDistance(auraUnit(s, 'a', 1, 10, 10), auraUnit(s, 'b', 1, 10, 10)) <= 0.1);
  assert.ok(closestModelDistance(auraUnit(s, 'c', 1, 10, 10), auraUnit(s, 'd', 1, 40, 10)) > 20);
  assert.ok(closestModelDistance(auraUnit(s, 'e', 1, 10, 10), auraUnit(s, 'f', 1, 15, 10)) < 6);
  s = freshState();
  const src = auraUnit(s, 'u_source', 1, 10, 10);
  auraUnit(s, 'u_friend', 1, 14, 10);
  auraUnit(s, 'u_enemy', 2, 14, 12);
  auraUnit(s, 'u_far', 1, 40, 10);
  const ids = (target: string): string[] => findUnitsInAuraRange(s, 'u_source', src, 6, target, 1).map((r) => r.unit_id);
  assert.deepEqual(ids('friendly'), ['u_friend']);
  assert.deepEqual(ids('enemy'), ['u_enemy']);
  assert.deepEqual(ids('all'), ['u_friend', 'u_enemy']);
  s.units.u_friend.models[0].alive = false;
  s.units.u_enemy.embarked_in = 'u_transport';
  assert.deepEqual(ids('all'), [], 'destroyed and embarked units skipped');
  s = freshState();
  auraUnit(s, 'u_source', 1, 10, 10);
  auraUnit(s, 'u_friend_near', 1, 14, 10);
  auraUnit(s, 'u_friend_far', 1, 40, 10);
  auraUnit(s, 'u_enemy_near', 2, 14, 10);
  auraUnit(s, 'u_enemy_far', 2, 40, 10);
  assert.deepEqual(findFriendlyUnitsWithinAura(s, 'u_source', 6), ['u_friend_near']);
  assert.deepEqual(findEnemyUnitsWithinAura(s, 'u_source', 6), ['u_enemy_near']);
  s = freshState();
  const u = auraUnit(s, 'u_source', 1, 10, 10, [{ name: 'Omni-scramblers', type: 'Datasheet' }]);
  assert.deepEqual(collectAuraSources(ctx, s, 'u_source', u).map((x) => x.ability_name), ['Omni-scramblers']);
  const bg = auraUnit(s, 'u_bodyguard', 1, 10, 10);
  auraUnit(s, 'u_char', 1, 10, 10, [{ name: 'Omni-scramblers', type: 'Datasheet' }]);
  bg.attachment_data.attached_characters = ['u_char'];
  const srcs = collectAuraSources(ctx, s, 'u_bodyguard', bg);
  assert.equal(srcs.length, 1);
  assert.equal(srcs[0].source_unit_id, 'u_char');
  s.unit_ability_manager = {
    active_aura_effects: { 'u_target:Test Aura': 'u_source' },
    active_ability_effects: [
      { ability_name: 'Test Aura', source_unit_id: 'u_source', target_unit_id: 'u_target', effects: [{ type: 'plus_one_hit' }], attack_type: 'all', condition: 'aura' },
      { ability_name: 'Other Ability', source_unit_id: 'u_source', target_unit_id: 'u_target', effects: [{ type: 'plus_one_hit' }], attack_type: 'all', condition: 'always' },
    ],
  };
  assert.ok(isUnitInAura(s, 'u_target', 'Test Aura'));
  assert.ok(!isUnitInAura(s, 'u_other', 'Test Aura'));
  assert.ok(!isUnitInAura(s, 'u_target', 'Different Aura'));
  assert.deepEqual(getAuraAbilitiesOnUnit(s, 'u_target'), [{ ability_name: 'Test Aura', source_unit_id: 'u_source' }]);
});
