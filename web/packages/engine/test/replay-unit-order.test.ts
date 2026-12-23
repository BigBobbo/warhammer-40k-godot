// Godot iterates GameState.state.units in insertion order (the fixture save's);
// bundles store units sorted. fromBundle restores the save's order from
// FIXTURE_UNIT_ORDER (scripts/gen-fixture-unit-order.ts), or the bundle's own
// unit_order when recorded; unknown ids keep their place after the listed ones.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { fromBundle, orderUnits } from '../src/replay/source.ts';
import { FIXTURE_UNIT_ORDER } from '../src/replay/fixture-unit-order.generated.ts';
import { render, readFixtureUnitOrder } from '../scripts/gen-fixture-unit-order.ts';
import { oracleBundleUrl } from './support/bundle-path.ts';
import { computeStateHash as stateHash } from '../src/state/hash.ts';

const gz = (u: URL): any => JSON.parse(gunzipSync(readFileSync(u)).toString('utf8'));

test('FIXTURE_UNIT_ORDER is up to date with the fixture saves', () => {
  assert.equal(readFileSync(new URL('../src/replay/fixture-unit-order.generated.ts', import.meta.url), 'utf8'), render());
  assert.deepEqual(FIXTURE_UNIT_ORDER['codexfree_asym_orks_custodes_2000_predeploy'], readFixtureUnitOrder('codexfree_asym_orks_custodes_2000_predeploy'));
  // The case that matters: Orks first, not sorted.
  const o = FIXTURE_UNIT_ORDER['asym_orks_custodes_2000_predeploy'];
  assert.notDeepEqual([...o], [...o].sort());
});

test('orderUnits: listed ids first in order, unknown ids keep their place after', () => {
  assert.deepEqual(Object.keys(orderUnits({ a: 1, c: 3, x: 9, b: 2 }, ['b', 'a', 'z'])), ['b', 'a', 'c', 'x']);
});

test('fromBundle: initial units in the fixture save order (bundle stores them sorted); hash unchanged; bundle unit_order wins', () => {
  const name = 'g09_ovc_purge_the_foe_vs_reconnaissance_1_4009';
  const u = oracleBundleUrl(name); // the 2.0.0 recording (no unit_order: the fixture table is used); replay/ holds the 2.1.0 one
  if (u === null) throw new Error(name);
  const b = gz(u);
  const sorted = Object.keys(b.initial_snapshot.units);
  assert.deepEqual(sorted, [...sorted].sort(), 'bundle stores sorted keys');
  const src = fromBundle(b, name);
  const order = FIXTURE_UNIT_ORDER[b.fixture];
  assert.ok(order !== undefined, `fixture ${b.fixture} in the table`);
  assert.deepEqual(Object.keys(src.initialState.units), order.filter((id) => Object.hasOwn(b.initial_snapshot.units, id)));
  assert.equal(stateHash(src.initialState), src.initialHash);
  const custom = [...sorted].reverse();
  // Exporter 2.1.0 shape {initial, final}: it wins over the fixture table and is exposed as ReplaySource.unitOrder.
  const rec = fromBundle({ ...b, unit_order: { initial: custom, final: sorted } }, name);
  assert.deepEqual(Object.keys(rec.initialState.units), custom);
  assert.deepEqual(rec.unitOrder, { initial: custom, final: sorted });
  assert.equal(src.unitOrder, undefined, 'a 2.0.0 bundle records none (fixture table used)');
});
