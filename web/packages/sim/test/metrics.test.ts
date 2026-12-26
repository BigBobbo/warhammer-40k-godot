// forceCount: what a play-out counts as alive units / models / points per side.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { forceCount } from '../src/metrics.ts';

type Obj = { [k: string]: unknown };
const model = (alive = true): Obj => ({ alive });
const unit = (owner: number, points: number, models: Obj[], flags: Obj = {}): Obj => ({ owner, meta: { points }, models, flags });

test('forceCount: alive units, models and points per side; destroyed units do not count', () => {
  const f = forceCount({
    units: {
      A: unit(1, 100, [model(), model(false)]),
      B: unit(1, 50, [model(false)]),
      C: unit(2, 200, [model(), model(), model()]),
    },
  } as never);
  assert.deepEqual(f, { units: [1, 1], models: [1, 3], points: [100, 200], alive: ['A', 'C'] });
});

test('forceCount: a unit split by UNLEASH THE LIONS counts once, its points shared by its parts', () => {
  // Godot's split: every one-model unit "<id>_L<n>" is a copy of the source, meta.points included.
  const split = (alive: boolean[]): Obj => ({
    units: {
      U: unit(2, 275, [model(alive[0])]),
      U_L2: unit(2, 275, [model(alive[1])], { cus11e_unleashed_from: 'U' }),
      U_L3: unit(2, 275, [model(alive[2])], { cus11e_unleashed_from: 'U' }),
      U_L4: unit(2, 275, [model(alive[3])], { cus11e_unleashed_from: 'U' }),
      U_L5: unit(2, 275, [model(alive[4])], { cus11e_unleashed_from: 'U' }),
      O: unit(1, 90, [model()]),
    },
  });
  const before = forceCount({ units: { U: unit(2, 275, [model(), model(), model(), model(), model()]), O: unit(1, 90, [model()]) } } as never);
  const all = forceCount(split([true, true, true, true, true]) as never);
  assert.deepEqual([all.units, all.models, all.points], [before.units, before.models, before.points], 'the split changes nothing');
  const two = forceCount(split([false, true, false, true, false]) as never);
  assert.deepEqual([two.units, two.models, two.points], [[1, 1], [1, 2], [90, 110]], 'two of five lions left: one unit, 2/5 of its points');
  const none = forceCount(split([false, false, false, false, false]) as never);
  assert.deepEqual([none.units, none.points], [[1, 0], [90, 0]], 'all lions dead: the unit is destroyed');
});

test('forceCount, SIM-1 fixed (the game\'s rules profile): the engine shares the points, so the split units are separate units with their own points', () => {
  // unleashApply with SIM-1 fixed: 275 over 5 alive models -> 55 each, remainder (0) on the source.
  const fixed = { meta: { rules_profile: { fixed: ['SIM-1'] } } };
  const split = (alive: boolean[]): Obj => ({
    ...fixed,
    units: {
      U: unit(2, 55, [model(alive[0])]),
      U_L2: unit(2, 55, [model(alive[1])], { cus11e_unleashed_from: 'U' }),
      U_L3: unit(2, 55, [model(alive[2])], { cus11e_unleashed_from: 'U' }),
      U_L4: unit(2, 55, [model(alive[3])], { cus11e_unleashed_from: 'U' }),
      U_L5: unit(2, 55, [model(alive[4])], { cus11e_unleashed_from: 'U' }),
      O: unit(1, 90, [model()]),
    },
  });
  const all = forceCount(split([true, true, true, true, true]) as never);
  assert.deepEqual([all.units, all.models, all.points], [[1, 5], [1, 5], [90, 275]], 'five one-model units, 275 pts in all (no averaging over the group)');
  const two = forceCount(split([false, true, false, true, false]) as never);
  assert.deepEqual([two.units, two.models, two.points], [[1, 2], [1, 2], [90, 110]], 'two lions left: two units, 2 x 55');
  // the same state without the profile is Godot-faithful: the workaround groups them again
  const faithful = forceCount({ units: (split([true, true, true, true, true]) as { units: Obj }).units } as never);
  assert.deepEqual(faithful.units, [1, 1], 'faithful: the split still counts as one unit');
});
