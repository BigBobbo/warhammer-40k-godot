// A reserves arrival of big oval bases set up model by model (Y1 human-game, cf_g01 seq 188: 6 Deffkoptas, 75x42 mm).
// The board's whole-unit verdict (placementVerdict) judges setup.arrivalPositions at the facing the per-model ghost
// starts at (deploy-draft.defaultFacing) and in coherency (Confirm's own check, DeploymentController.confirm): so at
// every centre it calls legal, placing the formation's models one click at a time is legal and Confirm sends the arrival.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { reinforcementPlacementPreview } from '@w40k/engine/preview/movement';
import { placement } from '@w40k/engine/phases/setup';
import { liveSessionFromBundle, resolveAnchor } from '../src/index.ts';
import { arrivalPositions } from '../src/setup.ts';
import * as DD from '../src/deploy-draft.ts';
import { B, engineTables } from './support/cf-g01.ts';
import type { Dict } from '../src/flows.ts';

const U = 'U_DEFFKOPTAS_B';

test('arrivalPositions: 6 oval bases at the ghost facing form a coherent block (one 6-model column spanned 16")', () => {
  const s = liveSessionFromBundle(B, engineTables(), resolveAnchor(B, 'reserves'), { seats: 'human' });
  const ms = s.state.units[U].models as Dict[];
  assert.equal(ms.length, 6);
  assert.equal(ms[0].base_type, 'oval');
  const rot = DD.defaultFacing(s.state, 2);
  assert.notEqual(rot, 0, 'P2 faces the enemy at an angle on this map');
  const coherent = (pos: Array<{ x: number; y: number }>): boolean => placement.checkUnitCoherency(ms.map((m, i) => ({ ...m, position: pos[i], rotation: rot, alive: true })) as never).coherent;
  // the old formation: one column of 6, 134 px apart (max dimension + 0.4")
  assert.equal(coherent(ms.map((_m, i) => ({ x: 100, y: 1000 + i * 134 }))), false, 'one column of 6 is out of the 9"');
  // by a side edge (Strategic Reserves) and mid-table (Deep Strike); by the top / bottom edge only one row of these ovals
  // fits in 6" at this facing, which no 9" holds: the whole-unit verdict refuses it as out of coherency
  for (const [x, y] of [[60, 1200], [1700, 1200], [880, 1200]]) {
    const pos = arrivalPositions(s.state, U, x, y);
    assert.equal(coherent(pos), true, `coherent at (${x}, ${y})`);
    for (let i = 0; i < pos.length; i++) for (let j = i + 1; j < pos.length; j++) assert.equal(placement.modelsOverlapPx({ ...ms[i], position: pos[i], rotation: rot } as never, { ...ms[j], position: pos[j], rotation: rot } as never), false, `no overlap ${i}/${j} at (${x}, ${y})`);
  }
});

for (const placementType of ['deep_strike', 'strategic_reserves'] as const) {
  test(`${placementType}: at every centre the whole-unit verdict calls legal, clicking each model is legal and Confirm arrives`, () => {
    const s = liveSessionFromBundle(B, engineTables(), resolveAnchor(B, 'reserves'), { seats: 'human' });
    const ms = s.state.units[U].models as Dict[];
    const rot = DD.defaultFacing(s.state, 2);
    let legal = 0;
    const short: string[] = [];
    for (let y = 50; y < 2400; y += 50) for (let x = 50; x < 1760; x += 50) {
      const pos = arrivalPositions(s.state, U, x, y, rot, placementType);
      const p = reinforcementPlacementPreview(s.ctx, s.state as never, U, pos, { rotations: pos.map(() => rot), placementType });
      if (!p.valid) continue;
      if (!placement.checkUnitCoherency(ms.map((m, i) => ({ ...m, position: pos[i], rotation: rot, alive: true })) as never).coherent) continue;
      legal++;
      let d = DD.newArrivalDraft(s.state, U, placementType);
      for (const q of pos) {
        const step = DD.nextStep(s.state, d, q);
        const v = DD.judgeStep((a) => s.validate(a), s.state, d, step);
        if (!v.valid) break;
        d = DD.placeStep(d, step);
      }
      const st = DD.coherencyStatus(s.state, d);
      if (DD.placedCount(d) !== 6 || !DD.draftCoherent(st) || !s.trial([DD.draftAction(d, s.state)]).valid) short.push(`(${x}, ${y}): ${DD.placedCount(d)}/6`);
    }
    assert.ok(legal >= (placementType === 'deep_strike' ? 10 : 3), `legal centres: ${legal}`);
    assert.deepEqual(short, [], `whole-legal centres the per-model placement cannot finish (of ${legal})`);
  });
}
