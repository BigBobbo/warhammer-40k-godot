// src/effects/vocabulary.ts was written once from Godot's EffectPrimitives
// constant dump (src/data/generated/abilities-tables.json, itself checked
// against export_data_goldens.gd in data-abilities.test.ts). This fails if
// either side drifts: every constant, the effect -> flag map and the
// instant-effect list, values and declaration order.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { GENERATED_DIR } from '../src/data/build.ts';
import * as V from '../src/effects/vocabulary.ts';

const dump = JSON.parse(readFileSync(GENERATED_DIR + 'abilities-tables.json', 'utf8')).EFFECT_PRIMITIVES as { [k: string]: unknown };

test('effects vocabulary equals the Godot EffectPrimitives constants (order included)', () => {
  const mine = V as unknown as { [k: string]: unknown };
  const constants = Object.keys(dump).filter((k) => !k.startsWith('_'));
  for (const k of constants) assert.deepEqual(mine[k], dump[k], k);
  const exported = Object.keys(mine).filter((k) => /^[A-Z][A-Z0-9_]*$/.test(k) && k !== 'EFFECT_FLAG_MAP' && k !== 'INSTANT_EFFECTS');
  assert.deepEqual(new Set(exported), new Set(constants), 'no extra or missing constants');
  assert.deepEqual(V.EFFECT_FLAG_MAP, dump._EFFECT_FLAG_MAP);
  assert.deepEqual(Object.keys(V.EFFECT_FLAG_MAP), Object.keys(dump._EFFECT_FLAG_MAP as object), 'map order');
  for (const k of Object.keys(V.EFFECT_FLAG_MAP)) {
    const m = V.EFFECT_FLAG_MAP[k];
    if (m !== 'use_scope') for (const d of m) assert.deepEqual(Object.keys(d), Object.keys((dump._EFFECT_FLAG_MAP as any)[k][m.indexOf(d)]), `${k} key order`);
  }
  assert.deepEqual(V.INSTANT_EFFECTS, dump._INSTANT_EFFECTS);
});
