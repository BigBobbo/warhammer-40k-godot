// GODOT DEFECT RES-UNIT-CAP on the plan checks: with it fixed (new games, the plan editor) a plan may reserve more
// than half its units while they cost at most 50% of the points (11e 20.01); faithful keeps Godot's unit cap.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateReservesCaps } from '../src/plans/validate.ts';

const units = Object.fromEntries([['A', 50], ['B', 50], ['C', 50], ['D', 850]].map(([id, points]) => [id, { meta: { points } }]));
const rounds = new Map([['A', 2], ['B', 2], ['C', 2]]);

test('3 of 4 units at 150 of 1000 pts: fine on points, over only Godot\'s unit cap', () => {
  assert.deepEqual(validateReservesCaps(rounds, new Map(), { units }, {}, false), []);
  assert.deepEqual(validateReservesCaps(rounds, new Map(), { units }, {}, true), ['deployment.reserves exceeds the 50% unit cap: 3 > 2 (of 4 total units)']);
});

test('the points cap holds in both profiles', () => {
  for (const cap of [true, false]) assert.deepEqual(validateReservesCaps(new Map([['D', 2]]), new Map(), { units }, {}, cap), ['deployment.reserves exceeds the 50% points cap: 850 > 500 (of 1000 total)']);
});
