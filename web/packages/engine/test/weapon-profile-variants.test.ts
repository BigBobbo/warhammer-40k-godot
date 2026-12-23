// The profile-taking variants (perf, not in Godot) answer exactly like the weaponId forms:
// hasIndirectFire(…, profile), isPistolProfile, isOneShotProfile. Checked on the D-CAT-3 cases a
// rebuild could differ on: a weapon with an EMPTY keywords array (the first build appends to it),
// one with NO keywords key (every build derives a fresh list), one with its own keywords, and one
// with structured abilities. Each predicate is compared on the first build's profile, on a
// rebuild's, and against the weaponId form, on a fresh board per case (so "first" really is first).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { targetingDeps } from './support/targeting-deps.ts';
import { hasIndirectFire } from '../src/rules/targeting.ts';
import { isPistolProfile, isPistolWeapon, isOneShotWeapon } from '../src/weapons/keywords.ts';
import { generateWeaponId } from '../src/data/loadout/stamping.ts';
import { isOneShotProfile } from '../src/weapons/catalog.ts';

type Obj = { [k: string]: any };

const CASES: Array<[string, Obj]> = [
  ['empty keywords (D-CAT-3 append)', { special_rules: 'pistol, indirect fire, one shot', keywords: [] }],
  ['no keywords key', { special_rules: 'Pistol 2, Indirect Fire, One Shot' }],
  ['own keywords', { special_rules: '', keywords: ['PISTOL', 'INDIRECT FIRE', 'ONE SHOT'] }],
  ['structured abilities', { abilities: [{ id: 'pistol' }, { id: 'indirect_fire' }], keywords: [] }],
  ['plain', { special_rules: 'rapid fire 1, blast', keywords: [] }],
];

test('profile-taking weapon predicates = the weaponId forms, first build and rebuild', () => {
  for (const [label, extra] of CASES) {
    const weapon = { name: 'Test Gun', type: 'Ranged', range: '24', attacks: '1', ballistic_skill: '3', strength: '4', ap: '0', damage: '1', ...extra };
    const board: Obj = { units: { U: { owner: 1, flags: {}, models: [], meta: { name: 'U', keywords: [], weapons: [weapon] } } }, meta: {} };
    const d = targetingDeps();
    const wid = generateWeaponId('Test Gun', 'Ranged');
    const first = d.getWeaponProfile(wid, board);
    assert.ok(Object.keys(first).length > 0, `${label}: the weapon resolves`);
    const again = d.getWeaponProfile(wid, board);
    if (label !== 'plain' && label !== 'structured abilities') {
      assert.ok(isPistolWeapon(wid, board, d.tables) && hasIndirectFire(wid, board, d) && isOneShotWeapon(wid, board, d.tables), `${label}: all three true (the check is not vacuous)`);
    }
    for (const p of [first, again]) {
      assert.equal(hasIndirectFire(wid, board, d, p), hasIndirectFire(wid, board, d), `${label}: hasIndirectFire`);
      assert.equal(isPistolProfile(p), isPistolWeapon(wid, board, d.tables), `${label}: pistol`);
      assert.equal(isOneShotProfile(p), isOneShotWeapon(wid, board, d.tables), `${label}: one shot`);
    }
  }
});
