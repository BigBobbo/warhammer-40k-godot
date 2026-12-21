// Army data domain (src/data/army/) against Godot's real ArmyListManager.
//
// Oracle: test/fixtures/godot-data-army.json.gz, written by
// 40k/tools/parity/datagoldens/army.gd through export_data_goldens.gd
// (regenerate: see src/data/README.md). For every 40k/armies/*.json and
// player 1 / 2 it holds load_army_list's dict, the construction checks, the
// detachment helpers and apply_army_to_game_state for a same-army P1/P2 pair.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { REPO_ROOT, GENERATED_DIR, generatedText } from '../src/data/build.ts';
import { buildGenerated } from '../src/data/army/build.ts';
import {
  loadArmyListDetailed,
  namesFromArmy,
  validateArmyEnhancements,
  constructionProblems,
  allowedDispositions,
  declaredDisposition,
  applyArmyToGameState,
} from '../src/data/army/index.ts';
import type { ArmyDataTables } from '../src/data/army/index.ts';
import { readGolden, assertGoldenEqual, plain } from './support/godot-golden.ts';
import type { Golden } from './support/godot-golden.ts';

type G = { [k: string]: Golden };
const GOLD = readGolden('godot-data-army.json.gz') as G;
const tables = JSON.parse(readFileSync(join(GENERATED_DIR, 'army-40kdc.json'), 'utf8')) as ArmyDataTables;
const ctx = { tables };
const armyText = (name: string): string => readFileSync(join(REPO_ROOT, '40k/armies', `${name}.json`), 'utf8');
const names = plain(GOLD.army_names) as string[];
const armies = GOLD.armies as { [k: string]: G };

test('golden covers every army file', () => {
  assert.equal(names.length, 17);
  assert.deepEqual(Object.keys(armies), names);
});

test('generated army data matches a fresh build', () => {
  for (const [file, value] of Object.entries(buildGenerated(REPO_ROOT))) {
    assert.equal(readFileSync(join(GENERATED_DIR, file), 'utf8'), generatedText(value), `${file} is stale: npm run build:data -- army`);
  }
});

test('allowlist matches ArmyListManager.army_allowlist', () => {
  const allow = JSON.parse(readFileSync(join(GENERATED_DIR, 'army-allowlist.json'), 'utf8'));
  assertGoldenEqual(allow, GOLD.allowlist, 'allowlist');
});

let integralFloats = 0;
const edges = GOLD.edge_cases as { [k: string]: G };
const prefix = GOLD.edge_case_prefix as string;
const cases: [string, string, G][] = [
  ...names.map((n): [string, string, G] => [n, armyText(n), armies[n]]),
  ...Object.keys(edges).map((id): [string, string, G] => [prefix + id, edges[id].text as string, edges[id]]),
];

test('edge cases cover the failure paths and every list-build hook', () => {
  assert.ok(Object.keys(edges).length >= 12);
  const text = JSON.stringify(plain(GOLD.edge_cases));
  for (const marker of ['sm11e_relic_shield', 'sm11e_combat_shield', 'sm11e_ab_list', 'cus11e_listbuild_', 'sw11e_listbuild_wolf_touched', 'sm11e_listbuild_', 'ork11e_enh_list_build', 'cus11e_battleline_grant', 'granted_by', 'Da Jump"']) {
    assert.ok(text.includes(marker), marker);
  }
});

for (const [name, text, g] of cases) {
  test(`load_army_list ${name} (players 1 and 2) + checks`, () => {
    const r1 = loadArmyListDetailed(text, 1, ctx, name);
    const r2 = loadArmyListDetailed(text, 2, ctx, name);
    integralFloats += assertGoldenEqual(r1.army, g.p1, `${name} p1`).integralFloats;
    integralFloats += assertGoldenEqual(r2.army, g.p2, `${name} p2`).integralFloats;
    if (Object.keys(r1.army).length === 0) return;
    assertGoldenEqual(r1.construction, g.p1_construction, `${name} construction`);
    assertGoldenEqual(namesFromArmy(r1.army), g.names_from_army, `${name} names_from_army`);
    assertGoldenEqual(validateArmyEnhancements(tables, r1.army), g.enhancement_check, `${name} enhancement_check`);
    assertGoldenEqual(
      {
        construction_problems: constructionProblems(tables, r1.army),
        allowed_dispositions: allowedDispositions(tables, r1.army),
        declared_disposition: declaredDisposition(r1.army),
      },
      g.detachment_checks,
      `${name} detachment_checks`,
    );
    const state = { units: {}, factions: {} };
    applyArmyToGameState(state, r1.army, 1);
    applyArmyToGameState(state, r2.army, 2);
    assertGoldenEqual(state, g.apply_pair, `${name} apply_pair`);
  });
}

test('report', () => {
  console.log(`[data-army] ${names.length} bundled + ${Object.keys(edges).length} edge-case armies x 2 players deep-equal; ${integralFloats} integral Godot floats matched JS integers`);
});
