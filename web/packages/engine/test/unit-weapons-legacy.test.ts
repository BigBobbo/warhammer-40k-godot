// GODOT DEFECT D-UNIT-WEAPONS (RulesEngine.get_unit_weapons), faithful and fixed (meta.rules_profile lists the fix).
//   The debug table UNIT_WEAPONS is read first, by unit id. A real Gretchin mob is called U_GRETCHIN_A too, and the
//   table stops at model m5. Fixed (02.04: a unit's weapons are its datasheet's): the table only serves a unit that
//   has no weapons of its own.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { GENERATED_DIR } from '../src/data/build.ts';
import { getUnitWeapons, LoadoutResolver } from '../src/data/loadout/index.ts';
import type { LegacyWeaponTables, LoadoutContext } from '../src/data/loadout/index.ts';

type Obj = { [k: string]: any };
const json = (f: string): any => JSON.parse(readFileSync(GENERATED_DIR + f, 'utf8'));
const legacy = json('loadout-legacy-weapons.json') as LegacyWeaponTables;
const ctx: LoadoutContext = { resolver: new LoadoutResolver(json('loadout-index.json')), legacy };

function board(fixed: string[], weapons: Obj[]): Obj {
  const models = Array.from({ length: 10 }, (_, i) => ({ id: `m${i + 1}`, alive: true }));
  return { meta: { phase: 8, rules_profile: { fixed } }, units: { U_GRETCHIN_A: { owner: 2, meta: { name: 'Gretchin', weapons }, models } } };
}
const BLASTA = [{ name: 'Grot Blasta', type: 'Ranged', range: '12', attacks: '1', ballistic_skill: '4', strength: '3', ap: '0', damage: '1' }];

test('faithful (Godot): only the five models of the debug table are armed', () => {
  assert.deepEqual(Object.keys(getUnitWeapons('U_GRETCHIN_A', board([], BLASTA), ctx)), ['m1', 'm2', 'm3', 'm4', 'm5']);
});

test('fixed: all ten Gretchin have the blasta of their datasheet', () => {
  const w = getUnitWeapons('U_GRETCHIN_A', board(['D-UNIT-WEAPONS'], BLASTA), ctx);
  assert.equal(Object.keys(w).length, 10);
  for (const ids of Object.values(w)) assert.deepEqual(ids, ['grot_blasta_ranged']);
});

test('fixed: a unit without weapons of its own still gets the table', () => {
  assert.equal(Object.keys(getUnitWeapons('U_GRETCHIN_A', board(['D-UNIT-WEAPONS'], []), ctx)).length, 5);
});
