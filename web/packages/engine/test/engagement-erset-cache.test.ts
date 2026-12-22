// rules/engagement.ts keeps a unit's prepared ER models (ErSet) per TRACKED board and epoch, for
// the board's own unit dicts only. These pin the guards: an applied change (epoch bump) is seen;
// a scratch unit dict that is not the board's own is never cached, so writing to it is seen too;
// an untracked board is never cached; and the answers equal the uncached reference predicate.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyChanges, trackState } from '../src/core/index.ts';
import { checkUnitsInEngagementRange, checkUnitsInEngagementRangeReference, isUnitEngaged } from '../src/rules/engagement.ts';

type Obj = { [k: string]: any }; // eslint-disable-line @typescript-eslint/no-explicit-any

const m = (id: string, x: number, y: number): Obj => ({ id, alive: true, base_mm: 32, base_type: 'circular', position: { x, y } });
function board(): Obj {
  return {
    units: {
      A: { id: 'A', owner: 1, models: [m('a1', 400, 400), m('a2', 440, 400)] },
      B: { id: 'B', owner: 2, models: [m('b1', 400, 1400)] }, // 25" away
    },
    terrain_features: [],
  };
}

test('ErSet cache: an applied move is seen (new epoch), and every answer equals the reference predicate', () => {
  const s = board();
  trackState(s);
  const ref = () => checkUnitsInEngagementRangeReference(s.units.A, s.units.B, s);
  assert.equal(isUnitEngaged('A', s), false);
  assert.equal(checkUnitsInEngagementRange(s.units.A, s.units.B, s), ref());
  applyChanges(s, [{ op: 'set', path: 'units.B.models.0.position', value: { x: 400, y: 460 } }]); // base to base
  assert.equal(isUnitEngaged('A', s), true);
  assert.equal(isUnitEngaged('B', s), true);
  assert.equal(checkUnitsInEngagementRange(s.units.A, s.units.B, s), ref());
  assert.equal(ref(), true);
  applyChanges(s, [{ op: 'set', path: 'units.B.models.0.alive', value: false }]);
  assert.equal(isUnitEngaged('A', s), false);
  assert.equal(checkUnitsInEngagementRange(s.units.A, s.units.B, s), ref());
});

test('ErSet cache: a scratch unit dict (not the board\'s own) is not cached, so writes to it are seen in the same epoch', () => {
  const s = board();
  trackState(s);
  const scratch = structuredClone(s.units.B);
  assert.equal(checkUnitsInEngagementRange(s.units.A, scratch, s), false);
  scratch.models[0].position = { x: 400, y: 460 }; // a direct write: the board's epoch does not move
  assert.equal(checkUnitsInEngagementRange(s.units.A, scratch, s), true);
  assert.equal(checkUnitsInEngagementRange(s.units.A, scratch, s), checkUnitsInEngagementRangeReference(s.units.A, scratch, s));
});

test('ErSet cache: an untracked board is never cached', () => {
  const s = board();
  assert.equal(isUnitEngaged('A', s), false);
  s.units.B.models[0].position = { x: 400, y: 460 }; // a direct write on an untracked board
  assert.equal(isUnitEngaged('A', s), true);
});
