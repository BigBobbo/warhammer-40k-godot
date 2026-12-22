// Perf memos (not in Godot) must answer exactly as the uncached code:
// - weapons/catalog.ts profileFromWeapon's per-weapon-dict memo (validated by every field it reads).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cloneValue } from '../src/core/index.ts';
import { getWeaponProfile } from '../src/weapons/catalog.ts';

type Obj = { [key: string]: any };

function weaponBoard(): Obj {
  return {
    units: {
      U_A: {
        meta: {
          weapons: [
            { name: 'Bolt rifle', type: 'Ranged', range: '24', attacks: '2', ballistic_skill: '3', strength: '4', ap: '-1', damage: '1', special_rules: 'assault, heavy', abilities: [] },
            { name: 'Power fist', type: 'Melee', range: 'Melee', attacks: 'D3+1', weapon_skill: '3', strength: '8', ap: '-2', damage: 'D6', special_rules: '', abilities: [{ id: 'lethal_hits' }], keywords: [] },
            { name: 'Plasma gun', type: 'Ranged', range: '24', attacks: '1', ballistic_skill: '3', strength: '7', ap: '-2', damage: '1', special_rules: 'rapid fire 1, hazardous', keywords: [] },
          ],
        },
      },
    },
  };
}

test('getWeaponProfile: repeated calls equal fresh builds, return fresh objects, and see in-place weapon edits', () => {
  const b = weaponBoard();
  const fresh = (id: string) => getWeaponProfile(id, cloneValue(b));
  for (const id of ['bolt_rifle', 'power_fist', 'plasma_gun']) {
    const first = getWeaponProfile(id, b);
    const second = getWeaponProfile(id, b);
    const third = getWeaponProfile(id, b);
    assert.deepEqual(second, third, `${id}: memo hit = memo hit`);
    assert.deepEqual(third, fresh(id), `${id}: memo = a build on a copy (same weapon state)`);
    assert.notEqual(second, third, 'a fresh profile object per call');
    if (Array.isArray((third as Obj).abilities) && (third as Obj).abilities.length > 0) assert.notEqual((second as Obj).abilities[0], (third as Obj).abilities[0], 'abilities deep-copied');
    void first;
  }
  // The plasma gun's own keywords were filled by the first build (D-CAT-3): later builds read them.
  assert.ok((b.units.U_A.meta.weapons[2].keywords as unknown[]).length > 0);
  // In-place edits of the weapon dict (a nested set) are seen.
  const fist = b.units.U_A.meta.weapons[1];
  getWeaponProfile('power_fist', b);
  fist.abilities[0].id = 'devastating_wounds';
  assert.deepEqual(getWeaponProfile('power_fist', b), fresh('power_fist'));
  assert.equal(((getWeaponProfile('power_fist', b) as Obj).abilities[0] as Obj).id, 'devastating_wounds');
  fist.damage = '3';
  assert.equal((getWeaponProfile('power_fist', b) as Obj).damage, 3);
  // A caller mutating its profile does not reach the memo.
  const p = getWeaponProfile('bolt_rifle', b) as Obj;
  p.range = 999;
  p.abilities.push({ id: 'x' });
  assert.deepEqual(getWeaponProfile('bolt_rifle', b), fresh('bolt_rifle'));
});
