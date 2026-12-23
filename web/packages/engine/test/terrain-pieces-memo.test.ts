// missions/util.ts stateTerrainPieces reuses its conversion on a state the pipeline runs on
// (isPipelineState) while the raw terrain array, its piece objects and the terrainVersion are
// unchanged (the rules/wall-overlap.ts terrainFeaturesMemo rule). Checks: equal to a fresh
// conversion; reused (same frozen array) across unrelated writes; converted afresh after an
// applier write under `board`, a new raw array, or a replaced piece; untracked states never reuse.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyStateChanges, trackState } from '../src/core/index.ts';
import { stateTerrainPieces, terrainPiecesFromPx } from '../src/missions/util.ts';

type Obj = { [k: string]: any };

const rect = (id: string, x: number, y: number): Obj => ({ id, piece_class: 'area', polygon: [{ x, y }, { x: x + 200, y }, { x: x + 200, y: y + 120 }, { x, y: y + 120 }] });

function state(): Obj {
  return { board: { terrain_features: [rect('a', 100, 100), rect('b', 600, 900)] }, units: {}, meta: { phase: 0 }, flags: {} };
}

test('stateTerrainPieces: reused per (pipeline state, raw array and pieces, terrainVersion)', () => {
  const s = state();
  assert.notEqual(stateTerrainPieces(s), stateTerrainPieces(s), 'untracked state: converted per call');
  trackState(s);
  const first = stateTerrainPieces(s);
  assert.deepEqual(first, terrainPiecesFromPx(s.board.terrain_features), 'equal to a fresh conversion');
  assert.ok(Object.isFrozen(first) && Object.isFrozen(first[0]) && Object.isFrozen(first[0].polygon), 'shared result is frozen');
  assert.equal(stateTerrainPieces(s), first, 'reused');

  applyStateChanges(s as never, [{ op: 'set', path: 'meta.phase', value: 3 }]);
  assert.equal(stateTerrainPieces(s), first, 'a write outside board keeps it');

  applyStateChanges(s as never, [{ op: 'set', path: 'board.terrain_features', value: [rect('a', 100, 100)] }]);
  const second = stateTerrainPieces(s);
  assert.notEqual(second, first, 'a write under board converts afresh');
  assert.equal(second.length, 1);

  s.board.terrain_features[0] = rect('a', 300, 300);
  const third = stateTerrainPieces(s);
  assert.notEqual(third, second, 'a replaced piece object converts afresh');
  assert.deepEqual(third, terrainPiecesFromPx(s.board.terrain_features));
});
