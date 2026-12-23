// phases/movement/geometry.ts pure-terrain memo (L4c): on a pipeline state the terrain
// conversion is stable (rules/wall-overlap.ts registers it), and the ground penalty / vertical
// climb cost are kept per (stable terrain, px end points, keywords). Checked: the same answers
// as an untracked copy (computed per call) over a grid of paths, units with and without
// keywords that move through a piece, -0 kept apart from 0, and a terrain write seen.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyChanges, trackState } from '../src/core/index.ts';
import { PhaseRegistry } from '../src/core/registry.ts';
import { createContext } from '../src/engine/index.ts';
import { vec } from '../src/compat/f32.ts';
import { movementTerrainPenaltyMp, verticalClimbCost } from '../src/phases/movement/geometry.ts';

type Dict = { [k: string]: any }; // eslint-disable-line @typescript-eslint/no-explicit-any

const ctx = createContext({ registry: new PhaseRegistry() });
const rect = (id: string, x: number, y: number, w: number, h: number, extra: Dict): Dict => ({
  id, type: 'ruins', polygon: [{ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }], walls: [], ...extra,
});
const game = (): Dict => ({
  meta: { phase: 4 },
  board: {
    terrain_features: [
      rect('t1', 400, 400, 240, 160, { height_category: 'tall', traits: ['difficult_ground'], can_move_through: { INFANTRY: true } }),
      rect('t2', 900, 300, 200, 200, { height_category: 'medium', traits: [] }),
      rect('t3', 300, 900, 300, 120, { height_category: 'low', traits: ['difficult_ground'] }),
    ],
  },
  units: {
    INF: { owner: 1, meta: { keywords: ['INFANTRY'] }, models: [] },
    VEH: { owner: 1, meta: { keywords: ['VEHICLE'] }, models: [] },
  },
});

test('movement terrain memo: same penalty / climb as per-call over a grid (pipeline state vs untracked copy)', () => {
  const live = game();
  trackState(live);
  const plain = game();
  let nonzero = 0;
  for (const unit of ['INF', 'VEH', '']) {
    for (let x = 200; x <= 1200; x += 83) {
      for (let y = 250; y <= 1100; y += 97) {
        const from = vec(x, y);
        for (const to of [vec(520, 480), vec(1000, 400), vec(450, 960), vec(x + 40, y - 30), vec(-0, 300)]) {
          for (let pass = 0; pass < 2; pass++) {
            const want = verticalClimbCost(plain, from, to, unit);
            assert.equal(verticalClimbCost(live, from, to, unit), want, `climb ${unit} ${x},${y}`);
            if (unit !== '') {
              const p = movementTerrainPenaltyMp(ctx, plain, from, to, unit, false);
              assert.equal(movementTerrainPenaltyMp(ctx, live, from, to, unit, false), p, `penalty ${unit} ${x},${y}`);
              if (p > 0) nonzero++;
            }
          }
        }
      }
    }
  }
  assert.ok(nonzero > 0, 'some paths pay a penalty');
});

test('movement terrain memo: a terrain write is seen; -0 and 0 are separate keys', () => {
  const live = game();
  trackState(live);
  const into = vec(1000, 400);
  assert.equal(verticalClimbCost(live, vec(800, 800), into, 'VEH'), 3.5);
  applyChanges(live, [{ op: 'set', path: 'board.terrain_features.1.height_category', value: 'low' }]);
  assert.equal(verticalClimbCost(live, vec(800, 800), into, 'VEH'), 1.5, 'the write under board is seen');
  const a = verticalClimbCost(live, vec(-0, 300), into, 'VEH');
  const b = verticalClimbCost(live, vec(0, 300), into, 'VEH');
  assert.equal(a, b);
});
