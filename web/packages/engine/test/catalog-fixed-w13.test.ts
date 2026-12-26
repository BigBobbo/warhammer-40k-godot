// GODOT DEFECT D-CAT-2 / D-CAT-4 / D-CAT-5 (RulesEngine.get_weapon_profile), faithful and fixed (a game whose
// meta.rules_profile lists the fix; the catalog reads the board's own profile, godotDefectOn).
//   D-CAT-2: the FIRST matching weapon of the FIRST unit on the board answers for every unit, so same-named weapons on
//            two datasheets share one profile. Fixed (02.04 WEAPONS: each datasheet's weapons are its own,
//            docs/rules/40k_11th_edition_core_rules.txt:234): the attacking unit's own weapon (then its attached
//            characters'), given as getWeaponProfile's unitId or by withWeaponOwner for every lookup inside.
//   D-CAT-4: the integer attacks / damage of a variable stat go through _parse_damage, so "2D6+2" -> 262 and
//            "2D3" -> 23. Fixed (01.05 dice, txt:180-185): the average of the real range ("2D6+2" 4..14 -> 9).
//   D-CAT-5: an unsigned AP "2" is +2 in the profile (and -2 in _parse_ap_value). Fixed (02.04 / 05.04: AP worsens
//            the save, txt:836-841): -2, as _parse_ap_value reads it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { getWeaponProfile, withWeaponOwner } from '../src/weapons/catalog.ts';
import { isPistolWeapon } from '../src/weapons/keywords.ts';
import { generateWeaponId } from '../src/data/loadout/stamping.ts';

type Obj = { [k: string]: any };
const gun = (strength: string, special = ''): Obj => ({ name: 'Big Gun', type: 'Ranged', range: '24', attacks: '2', ballistic_skill: '3', strength, ap: '-1', damage: '1', special_rules: special });
const unit = (weapons: Obj[], extra: Obj = {}): Obj => ({ owner: 1, flags: {}, models: [], meta: { name: 'U', keywords: [], weapons }, ...extra });
const WID = generateWeaponId('Big Gun', 'Ranged');

function board(fixed?: string[]): Obj {
  const b: Obj = {
    meta: { phase: 8 },
    units: {
      U1: unit([gun('4')]),
      U2: unit([gun('9', 'Pistol')]),
      // a bodyguard unit with no Big Gun, and its attached character who has one
      U3: unit([], { attachment_data: { attached_characters: ['U4'] } }),
      U4: unit([gun('7')]),
    },
  };
  if (fixed) b.meta.rules_profile = { fixed };
  return b;
}

test('faithful (Godot, D-CAT-2): every unit gets the first unit\'s Big Gun', () => {
  const b = board();
  assert.equal(getWeaponProfile(WID, b, {}, 'U2').strength, 4, 'U2 asks: U1\'s S4');
  assert.equal(withWeaponOwner('U2', () => getWeaponProfile(WID, b, {})).strength, 4, 'inside U2\'s scope: still U1\'s');
  assert.equal(withWeaponOwner('U2', () => isPistolWeapon(WID, b, {})), false, 'U2\'s Pistol is not seen');
  assert.equal(getWeaponProfile(WID, b, {}, 'U3').strength, 4, 'the bodyguard: U1\'s');
});

// fixed: D-CAT-2. 02.04 WEAPONS (txt:234): a unit's weapons are its datasheet's.
test('fixed: D-CAT-2 (the attacking unit\'s own weapon, then its attached character\'s; the scan only without one)', () => {
  const b = board(['D-CAT-2']);
  assert.equal(getWeaponProfile(WID, b, {}, 'U2').strength, 9, 'U2: its own S9');
  assert.equal(getWeaponProfile(WID, b, {}, 'U1').strength, 4, 'U1: its own S4');
  assert.equal(withWeaponOwner('U2', () => getWeaponProfile(WID, b, {})).strength, 9, 'inside U2\'s scope (every lookup an attack makes)');
  assert.equal(withWeaponOwner('U2', () => isPistolWeapon(WID, b, {})), true, 'a keyword predicate inside U2\'s scope reads U2\'s Pistol');
  assert.equal(withWeaponOwner('U1', () => isPistolWeapon(WID, b, {})), false, '…and U1\'s scope U1\'s plain gun');
  assert.equal(getWeaponProfile(WID, b, {}, 'U3').strength, 7, 'the bodyguard: its attached character\'s S7');
  assert.equal(getWeaponProfile(WID, b, {}).strength, 4, 'no attacking unit: the board scan, as before');
  assert.equal(withWeaponOwner('U2', () => withWeaponOwner('U1', () => getWeaponProfile(WID, b, {}).strength)), 4, 'a nested scope (a swing-back) is the inner unit\'s');
  assert.equal(withWeaponOwner('U2', () => getWeaponProfile(WID, b, {}).strength), 9, 'the outer scope is back afterwards');
});

const varBoard = (fixed?: string[]): Obj => {
  const b: Obj = {
    meta: { phase: 8 },
    units: {
      U1: unit([
        { name: 'Storm', type: 'Ranged', range: '24', attacks: '2D6+2', ballistic_skill: '3', strength: '5', ap: '2', damage: '2D3', special_rules: '' },
        { name: 'Plain', type: 'Ranged', range: '24', attacks: 'D6', ballistic_skill: '3', strength: '5', ap: '-1', damage: 'D3+1', special_rules: '' },
      ]),
    },
  };
  if (fixed) b.meta.rules_profile = { fixed };
  return b;
};
const STORM = generateWeaponId('Storm', 'Ranged');
const PLAIN = generateWeaponId('Plain', 'Ranged');

test('faithful (Godot, D-CAT-4 / D-CAT-5): "2D6+2" attacks 262, "2D3" damage 23, an unsigned AP "2" +2', () => {
  const p = getWeaponProfile(STORM, varBoard(), {});
  assert.equal(p.attacks, 262);
  assert.equal(p.damage, 23);
  assert.equal(p.ap, 2);
  assert.equal(p.attacks_raw, '2D6+2', 'the roll still reads the raw string');
});

// fixed: D-CAT-4. 01.05 (txt:180-185): "2D6+2" is two D6 plus 2 (4..14), "2D3" two D3 (2..6).
test('fixed: D-CAT-4 (variable attacks / damage average the real dice range; plain notations unchanged)', () => {
  const p = getWeaponProfile(STORM, varBoard(['D-CAT-4']), {});
  assert.equal(p.attacks, 9, '"2D6+2": ceil((4 + 14) / 2)');
  assert.equal(p.damage, 4, '"2D3": ceil((2 + 6) / 2)');
  assert.equal(p.attacks_raw, '2D6+2');
  const q = getWeaponProfile(PLAIN, varBoard(['D-CAT-4']), {});
  const f = getWeaponProfile(PLAIN, varBoard(), {});
  assert.deepEqual([q.attacks, q.damage], [f.attacks, f.damage], '"D6" / "D3+1" as before (4 / 3)');
  assert.deepEqual([q.attacks, q.damage], [4, 3]);
});

// fixed: D-CAT-5. 05.04 (txt:836-841): the save is worsened by the weapon's AP.
test('fixed: D-CAT-5 (an unsigned AP "2" is -2; signed and zero APs unchanged)', () => {
  assert.equal(getWeaponProfile(STORM, varBoard(['D-CAT-5']), {}).ap, -2);
  assert.equal(getWeaponProfile(PLAIN, varBoard(['D-CAT-5']), {}).ap, -1);
  assert.equal(getWeaponProfile(STORM, varBoard(['D-CAT-5']), {}).attacks, 262, 'D-CAT-4 still faithful in this game');
});
