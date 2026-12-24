// GODOT DEFECT D-KW-1 (#3 / #18): RulesEngine's keyword predicates (is_blast_weapon, is_lance_weapon,
// is_torrent_weapon, has_ignores_cover, …) are SUBSTRING tests on special_rules, so "Blasting charge"
// reads as [BLAST] and "Balance" as [LANCE]. A game that plays the fix compares whole rules:
// special_rules split on ',' / ';' (brackets dropped) and the keywords, each equal to the ability.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { GENERATED_DIR } from '../src/data/build.ts';
import type { LegacyWeaponTables } from '../src/data/loadout/index.ts';
import { getWeaponProfile } from '../src/weapons/catalog.ts';
import * as W from '../src/weapons/keywords.ts';
import * as AK from '../src/rules/attack-keywords.ts';

type Obj = { [k: string]: any };
const legacy = JSON.parse(readFileSync(GENERATED_DIR + 'loadout-legacy-weapons.json', 'utf8')) as LegacyWeaponTables;
const T = { legacy };
const deps = { getWeaponProfile: (id: string, b: Obj) => getWeaponProfile(id, b, T) };

function board(fixed?: string[]): Obj {
  const weapon = (name: string, rules: string): Obj => ({ name, type: 'Ranged', range: '24', attacks: '3', ballistic_skill: '4', strength: '5', ap: '0', damage: '1', special_rules: rules, keywords: ['X'] });
  const b: Obj = {
    meta: { phase: 8 },
    units: {
      U1: {
        owner: 1,
        meta: {
          weapons: [
            weapon('Tricky', 'Blasting charge; Balance of power, Torrential rain, Ignores cover-ups'),
            weapon('Honest', '[BLAST], Lance; TORRENT, Ignores Cover'),
          ],
        },
        models: [],
      },
    },
  };
  if (fixed) b.meta.rules_profile = { fixed };
  return b;
}

const ask = (b: Obj, id: string) => ({
  blast: W.isBlastWeapon(id, b, T),
  lance: W.isLanceWeapon(id, b, T),
  torrent: W.isTorrentWeapon(id, b, T),
  cover: W.hasIgnoresCover(id, b, T),
  blastRules: AK.isBlastWeapon(id, b, deps),
});

test('faithful (Godot): substring matches ("Blasting", "Balance", "Torrential", "Ignores cover-ups")', () => {
  assert.deepEqual(ask(board(), 'Tricky'), { blast: true, lance: true, torrent: true, cover: true, blastRules: true });
  assert.deepEqual(ask(board(), 'Honest'), { blast: true, lance: true, torrent: true, cover: true, blastRules: true });
});

// fixed: D-KW-1. Weapon abilities are named rules (02.05 KEYWORDS, docs/rules/40k_11th_edition_core_rules.txt:267-268
// "Datasheets have a list of keywords";
// the 24.xx weapon abilities, e.g. [BLAST] 24.05, txt:3595): "Blasting charge" is not [BLAST], "Balance" is not [LANCE].
test('fixed: D-KW-1 (whole rules only; "[BLAST]" and case-insensitive names still match)', () => {
  assert.deepEqual(ask(board(['D-KW-1']), 'Tricky'), { blast: false, lance: false, torrent: false, cover: false, blastRules: false });
  assert.deepEqual(ask(board(['D-KW-1']), 'Honest'), { blast: true, lance: true, torrent: true, cover: true, blastRules: true });
});
