// Perf levers in geometry/objectives.ts (not in Godot), exactness:
//   * objectiveHostAreas: memo per features array, per objective content (position, source_pieces);
//   * modelDistanceToPolygonPx: the edge distances first, and the overlap test without the edge-hit
//     scan when every edge is beyond the base's reach (bases.ts segmentRejectReachPx).
// Fuzz: circular / oval / rectangular bases inside, on the edge of, near and far from host areas (also
// out of the bounding rejects' domain and with NaN), against Godot's order (the reference functions).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { distanceToObjectivePxOf, gapToObjectiveRangePx, modelDistanceToPolygonPxReference, objectiveHostAreas } from '../src/geometry/objectives.ts';
import type { Objective } from '../src/geometry/objectives.ts';
import type { TerrainPiece } from '../src/geometry/terrain.ts';
import type { GeomModel } from '../src/geometry/bases.ts';
import { polyToPx } from '../src/compat/f32.ts';

function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32);
}

const pieces: TerrainPiece[] = [
  { id: 'A', piece_class: 'area', polygon: [{ x: 10, y: 10 }, { x: 16, y: 10 }, { x: 16, y: 14 }, { x: 10, y: 14 }] } as unknown as TerrainPiece,
  { id: 'B', piece_class: 'area', polygon: [{ x: 30, y: 30 }, { x: 34, y: 28 }, { x: 37, y: 33 }, { x: 31, y: 36 }] } as unknown as TerrainPiece,
  { id: 'C', piece_class: 'ruin', polygon: [{ x: 20, y: 40 }, { x: 24, y: 40 }, { x: 24, y: 44 }] } as unknown as TerrainPiece,
];
const objectives: Objective[] = [
  { id: 'o1', position: { x: 13, y: 12 } },
  { id: 'o2', position: { x: 22, y: 22 } },
  { id: 'o3', position: { x: 0, y: 0 }, source_pieces: ['B'] },
  { id: 'o4', position: { x: 23, y: 42.5 } },
];

function model(r: () => number, i: number): GeomModel {
  const kinds = ['circular', 'oval', 'rectangular'] as const;
  const t = kinds[i % 3];
  const m: GeomModel = { position: { x: r() * 44, y: r() * 60 }, base_mm: [25, 32, 40, 60, 100][i % 5], rotation: r() * 6.3 } as GeomModel;
  if (t !== 'circular') Object.assign(m, { base_type: t, base_dimensions: { length: 40 + r() * 80, width: 25 + r() * 60 } });
  if (i % 97 === 0) m.position = { x: 2e6, y: 3e6 }; // outside the bounding rejects' domain
  if (i % 89 === 0) m.position = { x: Number.NaN, y: 5 };
  return m;
}

test('objective geometry levers give Godot-order answers (fuzz)', () => {
  const r = rng(4242);
  let n = 0;
  for (let i = 0; i < 4000; i++) {
    const m = model(r, i);
    for (const o of objectives) {
      const obj = { ...o, position: { ...o.position } }; // a fresh Objective per call, as the callers build them
      const hosts = objectiveHostAreas(obj, pieces);
      let ref = Infinity;
      for (const h of hosts) {
        const d = modelDistanceToPolygonPxReference(m, polyToPx(h.polygon ?? []));
        ref = Number.isNaN(d) || d < ref ? d : ref; // minf: adopts NaN
      }
      if (hosts.length === 0) continue;
      const got = distanceToObjectivePxOf(m, obj, pieces);
      assert.ok(Object.is(got, ref), `model ${i} ${JSON.stringify(m)} objective ${o.id}: ${got} vs ${ref}`);
      assert.ok(Object.is(gapToObjectiveRangePx(m, obj, pieces), got));
      n++;
    }
  }
  assert.ok(n > 4000, `host-area cases: ${n}`);
});

test('the host-area memo answers by content: a moved marker or other source_pieces are looked up again', () => {
  const f = [...pieces];
  assert.deepEqual(objectiveHostAreas({ id: 'x', position: { x: 13, y: 12 } }, f).map((p) => p.id), ['A']);
  assert.deepEqual(objectiveHostAreas({ id: 'x', position: { x: 33, y: 31 } }, f).map((p) => p.id), ['B']);
  assert.deepEqual(objectiveHostAreas({ id: 'x', position: { x: 13, y: 12 }, source_pieces: ['B'] }, f).map((p) => p.id), ['B']);
  assert.deepEqual(objectiveHostAreas({ id: 'x', position: { x: 13, y: 12 } }, f).map((p) => p.id), ['A'], 'the first answer again');
  f.length = 2; // the pieces array changed: looked up again (C is gone; A still hosts)
  assert.deepEqual(objectiveHostAreas({ id: 'x', position: { x: 23, y: 42.5 } }, f).map((p) => p.id), []);
});
