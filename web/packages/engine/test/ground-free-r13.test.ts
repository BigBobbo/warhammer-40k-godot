// R13-GROUND (.llm/defect-fix-plan.md): 11e 13.06 has no cost for open ground, terrain areas or light terrain.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { canMoveThrough11e, chargeTerrainPenalty, type TerrainPiece } from '../src/geometry/index.ts';

const box = (x0: number, x1: number): TerrainPiece['polygon'] => [{ x: x0, y: 0 }, { x: x1, y: 0 }, { x: x1, y: 20 }, { x: x0, y: 20 }];
const piece = (id: string, x0: number, x1: number, extra: object): TerrainPiece => ({
  id, type: 'ruins', polygon: box(x0, x1), height_category: 'tall', height_inches: 5, traits: ['difficult_ground'],
  can_move_through: { INFANTRY: true, VEHICLE: false, MONSTER: false }, ...extra,
}) as unknown as TerrainPiece;
const AREA = piece('area', 5, 15, { piece_class: 'area', category: 'dense' });
const LIGHT = piece('light', 5, 15, { piece_class: 'feature', category: 'light' });
const KERB = piece('kerb', 9, 10, { piece_class: 'feature', category: 'dense', height_inches: 2 });
const WALL = piece('wall', 9, 10, { piece_class: 'feature', category: 'dense' });
const from = { x: 2, y: 10 }, to = { x: 18, y: 10 };
const cost = (p: TerrainPiece, fixed: boolean, kw = ['VEHICLE']): number => chargeTerrainPenalty(from, to, false, kw, [p], 11, undefined, fixed);

test('R13-GROUND fixed: a vehicle charges over an area, light terrain and a 2" kerb for nothing; Godot charged a 12" climb + 2"', () => {
  for (const p of [AREA, LIGHT, KERB]) {
    assert.equal(cost(p, true), 0, String(p.id));
    assert.equal(cost(p, false), 14, String(p.id));
  }
});

test('R13-GROUND fixed: a solid wall still costs the climb and still blocks the path; infantry walk through it either way', () => {
  assert.equal(cost(WALL, true), 12);
  assert.equal(canMoveThrough11e(['VEHICLE'], from, to, [WALL]).allowed, false);
  assert.equal(canMoveThrough11e(['VEHICLE'], from, to, [AREA, LIGHT, KERB]).allowed, true);
  for (const fixed of [true, false]) assert.equal(cost(WALL, fixed, ['INFANTRY']), 0);
});
