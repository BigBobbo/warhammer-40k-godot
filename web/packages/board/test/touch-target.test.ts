// Forgiving taps (touch-target.ts): which model a finger means.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TOUCH_SLOP_PX, touchPick } from '../src/touch-target.ts';

const at = (x: number, y: number, useful = true): { x: number; y: number; r: number; useful: boolean } => ({ x, y, r: 5, useful });

test('a finger beside a model picks it, up to the slop from its edge', () => {
  const m = [at(100, 100)];
  assert.equal(touchPick(m, 100, 100), 0);
  assert.equal(touchPick(m, 100 + 5 + TOUCH_SLOP_PX - 1, 100), 0);
  assert.equal(touchPick(m, 100 + 5 + TOUCH_SLOP_PX + 1, 100), -1);
  assert.equal(touchPick([], 0, 0), -1);
});

test('the nearest model wins; one of no use now has to be clearly nearer', () => {
  assert.equal(touchPick([at(0, 0), at(30, 0)], 18, 0), 1);
  assert.equal(touchPick([at(0, 0, false), at(30, 0)], 13, 0), 1, 'the idle unit is 4 px nearer: the useful one is meant');
  assert.equal(touchPick([at(0, 0, false), at(30, 0)], 3, 0), 0, 'the finger is on the idle unit');
});

test('a big base counts from its edge, not its centre', () => {
  assert.equal(touchPick([{ x: 0, y: 0, r: 40, useful: true }, at(60, 0)], 45, 0), 0);
});
