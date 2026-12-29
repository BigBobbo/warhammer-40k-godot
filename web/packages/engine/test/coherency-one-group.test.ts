// GODOT DEFECT COHERENCY-ONE-GROUP: 03.03 (FAQ) a unit is one contiguous group, 19.01 its leader included. Godot passes two
// pairs of models 5" apart, and a leader out of reach of its unit.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkAttachedUnitCoherency, checkUnitCoherency, enforceCoherency11e, oneGroup } from '../src/rules/coherency.ts';
import { checkUnitCoherency as checkPlaced } from '../src/phases/setup/placement.ts';

type Obj = { [k: string]: any };
const models = (xs: number[]): Obj[] => xs.map((x, i) => ({ id: `m${i + 1}`, alive: true, current_wounds: 1, base_mm: 32, position: { x, y: 400 } }));
const board = (fixed: boolean, squad: number[], leader: number): any => ({
  meta: fixed ? { rules_profile: { fixed: ['COHERENCY-ONE-GROUP'] } } : {},
  units: {
    SQUAD: { id: 'SQUAD', owner: 1, attached_to: null, embarked_in: null, attachment_data: { attached_characters: ['LEADER'] }, models: models(squad) },
    LEADER: { id: 'LEADER', owner: 1, attached_to: 'SQUAD', embarked_in: null, models: models([leader]) },
  },
});

for (const fixed of [true, false]) {
  const name = fixed ? 'fixed (new games)' : 'Godot-faithful';
  test(`${name}: two groups ${fixed ? 'are not' : 'count as'} coherent`, () => {
    // three models together, then two more about 3.7" further on: everyone has a mate and is within 9" of the rest
    const s = board(fixed, [100, 160, 220, 420, 480], 40);
    assert.equal(oneGroup(s), fixed);
    for (const r of [checkUnitCoherency(s.units.SQUAD, oneGroup(s)), checkPlaced(s.units.SQUAD.models, oneGroup(s))]) assert.deepEqual(r, fixed ? { coherent: false, offenders: ['m4', 'm5'] } : { coherent: true, offenders: [] });
    // the End of Turn step removes models until one group is left
    assert.deepEqual(enforceCoherency11e(s.units, oneGroup(s)).removed.map((x) => [...x.removed].sort()), fixed ? [['SQUAD/m4', 'SQUAD/m5']] : []);
  });

  test(`${name}: a leader out of reach ${fixed ? 'breaks' : 'does not break'} coherency`, () => {
    const s = board(fixed, [100, 160, 220], 420);
    assert.equal(checkAttachedUnitCoherency('SQUAD', s.units, oneGroup(s)).coherent, !fixed);
    const near = board(fixed, [100, 160, 220], 290);
    assert.equal(checkAttachedUnitCoherency('SQUAD', near.units, oneGroup(near)).coherent, true);
  });
}
