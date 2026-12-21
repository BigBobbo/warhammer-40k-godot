// Data layer (checklist 1.5): ability table + effects vocabulary against
// Godot's script constants. Oracle: export_data_goldens.gd section abilities.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { assertGoldenEqual, readGolden } from './support/godot-golden.ts';
import type { Golden } from './support/godot-golden.ts';
import { buildDomain, GENERATED_DIR, generatedText } from '../src/data/build.ts';
import { AbilityTables } from '../src/data/abilities/index.ts';

type G = { [k: string]: Golden };
const gold = readGolden('godot-data-abilities.json.gz') as G;
const tables = new AbilityTables(JSON.parse(readFileSync(GENERATED_DIR + 'abilities-tables.json', 'utf8')));

test('abilities: committed generated data equals a fresh build', async () => {
  const files = (await buildDomain('abilities'))!;
  for (const [name, value] of Object.entries(files)) assert.equal(readFileSync(GENERATED_DIR + name, 'utf8'), generatedText(value), `${name} is stale`);
});

test('abilities: tables match the Godot constants (order, ints, floats)', () => {
  const uam = gold.unit_ability_manager as G;
  const ep = gold.effect_primitives as G;
  assert.deepEqual(uam.skipped_objects, []);
  assert.deepEqual(ep.skipped_objects, []);
  assertGoldenEqual(tables.d.ABILITY_EFFECTS, (uam.constants as G).ABILITY_EFFECTS, 'ABILITY_EFFECTS');
  assertGoldenEqual(tables.d.EFFECT_PRIMITIVES, ep.constants, 'EffectPrimitives constants');
  assert.ok(Object.keys(tables.d.ABILITY_EFFECTS).length > 250);
  assert.equal(tables.effectConstant('GRANT_INVULN'), 'grant_invuln');
});

test('abilities: lookups match UnitAbilityManager', () => {
  assertGoldenEqual(tables.getImplementedAbilities(), gold.implemented, 'implemented');
  for (const [name, [condition, implemented]] of Object.entries(gold.lookups as { [k: string]: [string | null, boolean] })) {
    assert.equal(tables.getAbilityEffectDefinition(name).condition ?? null, condition, name);
    assert.equal(tables.isAbilityImplemented(name), implemented, name);
  }
});
