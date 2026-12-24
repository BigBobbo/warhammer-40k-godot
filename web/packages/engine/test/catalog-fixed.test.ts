// GODOT DEFECT D-CAT-1 / D-CAT-3 (RulesEngine.get_weapon_profile), faithful and fixed (a game whose
// meta.rules_profile lists the fix; the catalog reads the board's own profile, godotDefectOn).
//   D-CAT-1: the legacy WEAPON_PROFILES table shadows a datasheet weapon of the same id ("boltgun").
//            Fixed: the unit's datasheet (02, "Each unit has a datasheet that explains how it functions in
//            battle"; 02.04 WEAPONS) gives its weapons — the board's weapon first, the table only for an
//            id no datasheet on the board has.
//   D-CAT-3: a weapon with an empty `keywords` array gets the keywords derived from special_rules
//            appended IN PLACE by the query. Fixed: a fresh array; the board is never written.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { GENERATED_DIR } from '../src/data/build.ts';
import type { LegacyWeaponTables } from '../src/data/loadout/index.ts';
import { getWeaponProfile } from '../src/weapons/catalog.ts';
import type { WeaponTables } from '../src/weapons/catalog.ts';

type Obj = { [k: string]: any };
const legacy = JSON.parse(readFileSync(GENERATED_DIR + 'loadout-legacy-weapons.json', 'utf8')) as LegacyWeaponTables;
const T: WeaponTables = { legacy };

function board(fixed?: string[]): Obj {
  const b: Obj = {
    meta: { phase: 8 },
    units: {
      U1: {
        owner: 1,
        meta: {
          weapons: [
            // A datasheet Boltgun unlike the legacy one (S4): S9.
            { name: 'Boltgun', type: 'Ranged', range: '24', attacks: '2', ballistic_skill: '3', strength: '9', ap: '-1', damage: '1', special_rules: '' },
            // Empty keywords + special_rules: the keywords are derived from the rules.
            { name: 'Blasta', type: 'Ranged', range: '18', attacks: 'D6', ballistic_skill: '4', strength: '5', ap: '0', damage: '1', special_rules: 'Blast, Hazardous', keywords: [] },
          ],
        },
        models: [],
      },
    },
  };
  if (fixed) b.meta.rules_profile = { fixed };
  return b;
}

test('faithful (Godot): the legacy table shadows the datasheet weapon; derived keywords are appended into the board', () => {
  const b = board();
  assert.equal(getWeaponProfile('boltgun', b, T).strength, 4, 'legacy Boltgun');
  const p = getWeaponProfile('Blasta', b, T);
  assert.deepEqual(p.keywords, ['BLAST', 'HAZARDOUS']);
  assert.deepEqual(b.units.U1.meta.weapons[1].keywords, ['BLAST', 'HAZARDOUS'], 'the query wrote into the board (D-CAT-3)');
});

// fixed: D-CAT-1. 02 DATASHEETS "Each unit has a datasheet that explains how it functions in battle" (docs/rules/
// 40k_11th_edition_core_rules.txt:226); 02.04 WEAPONS (txt:234).
test('fixed: D-CAT-1 (the board\'s datasheet weapon wins over the legacy table; the table still answers unknown ids)', () => {
  const b = board(['D-CAT-1']);
  assert.equal(getWeaponProfile('boltgun', b, T).strength, 9, 'the datasheet Boltgun');
  assert.equal(getWeaponProfile('boltgun', { meta: b.meta, units: {} }, T).strength, 4, 'no datasheet Boltgun on the board: legacy');
});

// fixed: D-CAT-3. A query reads the board; it never writes it.
test('fixed: D-CAT-3 (the derived keywords go into a fresh array; the board is not written)', () => {
  const b = board(['D-CAT-3']);
  const p = getWeaponProfile('Blasta', b, T);
  assert.deepEqual(p.keywords, ['BLAST', 'HAZARDOUS']);
  assert.deepEqual(b.units.U1.meta.weapons[1].keywords, [], 'the board is untouched');
  // Asked again: the same answer, still untouched.
  assert.deepEqual(getWeaponProfile('Blasta', b, T).keywords, ['BLAST', 'HAZARDOUS']);
  assert.deepEqual(b.units.U1.meta.weapons[1].keywords, []);
});
