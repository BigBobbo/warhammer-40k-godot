// rules/wall-overlap.ts: placement.modelOverlapsAnyWall with the terrain conversion reused per
// (tracked state, epoch, raw terrain array). Checked here: the same answer as the unmemoised
// function over a grid of positions and bases; an untracked state always reconverts (direct
// writes seen); on a tracked state an applied batch or a new terrain array invalidates.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyChanges, trackState } from '../src/core/index.ts';
import { PhaseRegistry } from '../src/core/registry.ts';
import { createContext } from '../src/engine/index.ts';
import { vec } from '../src/compat/f32.ts';
import { modelOverlapsAnyWall } from '../src/phases/setup/placement.ts';
import { modelOverlapsAnyWallMemo, terrainFeaturesMemo } from '../src/rules/wall-overlap.ts';

type Dict = { [k: string]: any }; // eslint-disable-line @typescript-eslint/no-explicit-any

const ctx = createContext({ registry: new PhaseRegistry() });
const wall = (x: number): Dict => ({ id: `w${x}`, type: 'ruins', height_category: 'tall', polygon: [{ x, y: 100 }, { x: x + 200, y: 100 }, { x: x + 200, y: 300 }, { x, y: 300 }], walls: [{ start: { x, y: 150 }, end: { x: x + 200, y: 150 } }] });
const board = (): Dict => ({ meta: { phase: 2 }, board: { terrain_features: [wall(400)] }, units: {} });
const bases: Dict[] = [
  { base_mm: 32, base_type: 'circular' },
  { base_mm: 60, base_type: 'circular' },
  { base_mm: 90, base_type: 'oval', base_dimensions: { length: 90, width: 52 } },
  { base_mm: 100, base_type: 'rectangular', base_dimensions: { length: 100, width: 60 } },
];
const kws: unknown[][] = [['INFANTRY'], ['VEHICLE'], ['MONSTER', 'FLY']];

test('wall-overlap memo: same answers as placement.modelOverlapsAnyWall (tracked and untracked)', () => {
  for (const track of [false, true]) {
    const s = board();
    if (track) trackState(s);
    let hits = 0;
    for (let x = 300; x <= 700; x += 17) {
      for (let y = 60; y <= 340; y += 19) {
        for (const b of bases) {
          for (const k of kws) {
            for (const rot of [0, 0.7]) {
              const want = modelOverlapsAnyWall(ctx, s, b, vec(x, y), rot, k);
              assert.equal(modelOverlapsAnyWallMemo(ctx, s, b, vec(x, y), rot, k), want, `${x},${y} ${JSON.stringify(b)} ${k} ${rot}`);
              if (want) hits++;
            }
          }
        }
      }
    }
    assert.ok(hits > 0, 'some positions overlap the wall');
  }
});

test('wall-overlap memo: untracked states reconvert; tracked ones until a batch or a new terrain array', () => {
  const at = vec(500, 150);
  const m = bases[0];
  const u = board();
  assert.equal(modelOverlapsAnyWallMemo(ctx, u, m, at, 0, ['INFANTRY']), true);
  u.board.terrain_features[0].walls = []; // direct write: untracked, seen
  u.board.terrain_features[0].polygon = [];
  assert.equal(modelOverlapsAnyWallMemo(ctx, u, m, at, 0, ['INFANTRY']), false);

  const s = board();
  trackState(s);
  const first = terrainFeaturesMemo(s);
  assert.equal(terrainFeaturesMemo(s), first, 'reused at the same epoch');
  assert.equal(modelOverlapsAnyWallMemo(ctx, s, m, at, 0, ['INFANTRY']), true);
  applyChanges(s, [{ op: 'set', path: 'board.terrain_features.0.walls', value: [] }, { op: 'set', path: 'board.terrain_features.0.polygon', value: [] }]);
  assert.notEqual(terrainFeaturesMemo(s), first, 'an applied batch invalidates');
  assert.equal(modelOverlapsAnyWallMemo(ctx, s, m, at, 0, ['INFANTRY']), false);
  const second = terrainFeaturesMemo(s);
  s.board.terrain_features = [wall(400)]; // a new array object (same epoch)
  assert.notEqual(terrainFeaturesMemo(s), second, 'a new terrain array invalidates');
  assert.equal(modelOverlapsAnyWallMemo(ctx, s, m, at, 0, ['INFANTRY']), true);
});
