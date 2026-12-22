// FightPhase.gd:2476-2762 fill-ins (phases/fight-auto-assign.ts) on synthetic
// activations: [EXTRA ATTACKS] injection, MA-LOADOUT gap fill, the 19.03
// attached-component swing and the best-weapon pick, against the GDScript
// behaviour read line by line (no Godot oracle exists for these yet).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { autoAssignUnassignedModels, autoInjectExtraAttacksWeapons, bestMeleeWeaponId, meleeWeaponsByModelIndex, type AutoAssignDeps } from '../src/phases/fight-auto-assign.ts';

const boyz = {
  id: 'BOYZ', meta: { name: 'Boyz', weapons: [
    { name: 'Choppa', type: 'Melee', attacks: '3', damage: '1', strength: '4' },
    { name: 'Big choppa', type: 'Melee', attacks: '3', damage: '2', strength: '7' },
    { name: 'Attack squig', type: 'Melee', attacks: '1', damage: '1', strength: '3', special_rules: 'extra attacks' },
  ] },
};
const boss = { id: 'BOSS', meta: { name: 'Warboss', weapons: [
  { name: 'Power klaw', type: 'Melee', attacks: '4', damage: '2', strength: '9' },
  { name: 'Choppa', type: 'Melee', attacks: '5', damage: '1', strength: '5' },
] } };

function deps(over: Partial<AutoAssignDeps> = {}, logs: string[] = []): AutoAssignDeps {
  const units: Record<string, unknown> = { BOYZ: boyz, BOSS: boss };
  return {
    getUnit: (id) => (units[id] ?? {}) as never,
    fightGroupIds: (id) => (id === '' ? [] : id === 'BOYZ' ? ['BOYZ', 'BOSS'] : [id]),
    reachableMeleeTargetFor: (_c, p) => p,
    hasExtraAttacks: (wid) => wid === 'attack_squig_melee',
    eligibleMeleeModelIndices: (u) => ((u as { id: string }).id === 'BOYZ' ? [0, 1, 2] : [0]),
    unitMeleeWeapons: (id): { [k: string]: unknown[] } => (id === 'BOYZ' ? { m0: ['Choppa'], m1: ['Choppa'], m2: ['Big choppa'] } : { m0: ['Power klaw', 'Choppa'] }),
    phaseLog: (m) => logs.push(m),
    debug: (m) => logs.push(m),
    ...over,
  };
}

test('extra attacks are injected against the component target, once', () => {
  const confirmed: Record<string, unknown>[] = [{ attacker: 'BOYZ', weapon: 'choppa_melee', target: 'T1' }];
  autoInjectExtraAttacksWeapons(deps(), confirmed, 'BOYZ');
  assert.deepEqual(confirmed.slice(1), [{ attacker: 'BOYZ', weapon: 'attack_squig_melee', target: 'T1' }]);
  autoInjectExtraAttacksWeapons(deps(), confirmed, 'BOYZ');
  assert.equal(confirmed.length, 2);
});

test('whole-unit assignment is gap-filled per model; the attached boss swings his best weapon', () => {
  const confirmed: Record<string, unknown>[] = [{ attacker: 'BOYZ', weapon: 'choppa_melee', target: 'T1' }];
  autoAssignUnassignedModels(deps(), confirmed, 'BOYZ');
  assert.deepEqual(confirmed.slice(1), [
    { attacker: 'BOYZ', weapon: 'big_choppa_melee', target: 'T1', models: ['2'] },
    { attacker: 'BOSS', weapon: 'power_klaw_melee', target: 'T1', models: ['0'] },
  ]);
});

test('a per-model assignment is respected (nothing added); an unreachable component adds nothing', () => {
  const c1: Record<string, unknown>[] = [{ attacker: 'BOYZ', weapon: 'choppa_melee', target: 'T1', models: ['0'] }];
  autoAssignUnassignedModels(deps({ fightGroupIds: () => ['BOYZ'] }), c1, 'BOYZ');
  assert.equal(c1.length, 1);
  const c2: Record<string, unknown>[] = [{ attacker: 'BOYZ', weapon: 'choppa_melee', target: 'T1' }];
  const logs: string[] = [];
  autoAssignUnassignedModels(deps({ reachableMeleeTargetFor: (c, p) => (c === 'BOSS' ? '' : p) }, logs), c2, 'BOYZ');
  assert.deepEqual(c2.map((a) => a.attacker), ['BOYZ', 'BOYZ']);
  assert.ok(logs.some((l) => l.includes("BOSS is in no enemy's Engagement Range")));
});

test('weapon index keys and the best-weapon score', () => {
  assert.deepEqual([...meleeWeaponsByModelIndex({ m3: ['a'], m1: ['b'], x: ['c'] })], [[3, ['a']], [1, ['b']]]);
  assert.equal(bestMeleeWeaponId(deps(), boss, ['Choppa', 'Power klaw']), 'power_klaw_melee');
  assert.equal(bestMeleeWeaponId(deps(), boyz, ['Attack squig']), '');
});
