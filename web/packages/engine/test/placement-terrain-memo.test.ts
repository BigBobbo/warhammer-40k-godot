// setup/placement.ts terrainFeatures keeps its conversion per terrain array: a repeat call
// on unchanged terrain returns the same frozen result, and every in-place write to the
// terrain (pieces added / removed / replaced, a field, a polygon point, a wall end) is seen.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { terrainFeatures } from '../src/phases/setup/placement.ts';

type Dict = { [k: string]: any }; // eslint-disable-line @typescript-eslint/no-explicit-any

const piece = (id: string, x: number): Dict => ({
  id,
  type: 'ruins',
  height_category: 'tall',
  polygon: [{ x, y: 0 }, { x: x + 80, y: 0 }, { x: x + 80, y: 80 }, { x, y: 80 }],
  walls: [{ start: { x, y: 0 }, end: { x, y: 80 } }],
});

/** The conversion without the memo: a fresh copy of the terrain. */
const fresh = (terrain: Dict[]): unknown => JSON.parse(JSON.stringify(terrainFeatures({ board: { terrain_features: structuredClone(terrain) } } as never)));
const view = (terrain: Dict[]): unknown => JSON.parse(JSON.stringify(terrainFeatures({ board: { terrain_features: terrain } } as never)));

test('terrainFeatures: unchanged terrain is converted once; the result is frozen', () => {
  const terrain = [piece('a', 0), piece('b', 200)];
  const state = { board: { terrain_features: terrain } } as never;
  const one = terrainFeatures(state);
  assert.equal(terrainFeatures(state), one);
  assert.ok(Object.isFrozen(one) && Object.isFrozen(one[0]) && Object.isFrozen(one[0].polygon) && Object.isFrozen(one[0].walls) && Object.isFrozen(one[0].polygon[0]));
  assert.throws(() => (one as Dict[]).push({}));
  assert.throws(() => ((one[0] as Dict).height_category = 'low'));
  assert.deepEqual(view(terrain), fresh(terrain));
});

test('terrainFeatures: in-place terrain writes are seen', () => {
  const terrain = [piece('a', 0), piece('b', 200)];
  const writes: Array<[string, () => void]> = [
    ['push', () => terrain.push(piece('c', 400))],
    ['pop', () => terrain.pop()],
    ['replace element', () => (terrain[0] = piece('a2', 40))],
    ['clear and refill', () => { terrain.length = 0; terrain.push(piece('d', 10), piece('e', 300)); }],
    ['field', () => (terrain[0].height_category = 'low')],
    ['new field', () => (terrain[0].traits = ['dense'])],
    ['field deleted', () => delete terrain[0].traits],
    ['point x', () => (terrain[0].polygon[1].x = 999)],
    ['point replaced', () => (terrain[0].polygon[2] = { x: 5, y: 5 })],
    ['point added', () => terrain[0].polygon.push({ x: 7, y: 70 })],
    ['polygon replaced', () => (terrain[0].polygon = [{ x: 1, y: 1 }, { x: 2, y: 1 }, { x: 2, y: 2 }])],
    ['wall end', () => (terrain[0].walls[0].end.y = 33)],
    ['wall field', () => (terrain[0].walls[0].kind = 'low')],
    ['wall added', () => terrain[0].walls.push({ start: { x: 0, y: 0 }, end: { x: 9, y: 9 } })],
    ['packed polygon', () => (terrain[1].polygon = { data: [{ x: 3, y: 3 }, { x: 4, y: 3 }, { x: 4, y: 4 }] })],
    ['packed point', () => (terrain[1].polygon.data[0].y = 7)],
    ['array point', () => (terrain[1].walls[0].start = [1, 2])],
    ['array point coordinate', () => (terrain[1].walls[0].start[1] = 9)],
  ];
  for (const [what, write] of writes) {
    view(terrain);
    write();
    assert.deepEqual(view(terrain), fresh(terrain), what);
  }
});
