// geometry/terrain.ts sweptBaseHitsPiece (via canMoveThrough11e) runs its bounding-box reject and
// its samples on scalars, with one reused sample position, instead of vmin / vmax / vec / sub /
// add / lerp Vector2s. It must stay bit-identical to the allocating form (verbatim below, over the
// exported helpers): compared on random solid pieces, round / oval / rectangular bases, rotations,
// and short, long, zero-length and far moves.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { add, dist, gdInt, lerp, maxf, minf, polyToPx, sub, toPx, vec, vmax, vmin } from '../src/compat/f32.ts';
import type { V } from '../src/compat/f32.ts';
import { prepModel, shapeBounds } from '../src/geometry/bases.ts';
import type { GeomModel } from '../src/geometry/bases.ts';
import { pmOverlapsPolygonPx } from '../src/geometry/polygon.ts';
import { canMoveThrough11e } from '../src/geometry/terrain.ts';
import type { TerrainPiece } from '../src/geometry/terrain.ts';

function lcg(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

/** TerrainManager._swept_base_hits_piece, the allocating Vector2 form the scalar one replaced. */
function sweptReference(m: GeomModel, from: V, to: V, poly: readonly V[]): boolean {
  if (poly.length < 3) return false;
  const pm = prepModel(m);
  pm.pos = from;
  if (pmOverlapsPolygonPx(pm, poly)) return false;
  const b = shapeBounds(pm.shape);
  const margin = maxf(b[2], b[3]) * 0.5;
  let pmin = poly[0];
  let pmax = poly[0];
  for (const v of poly) {
    pmin = vmin(pmin, v);
    pmax = vmax(pmax, v);
  }
  const mv = vec(margin, margin);
  const smin = sub(vmin(from, to), mv);
  const smax = add(vmax(from, to), mv);
  if (smax.x < pmin.x || smin.x > pmax.x || smax.y < pmin.y || smin.y > pmax.y) return false;
  const step = maxf(minf(b[2], b[3]) * 0.25, 8.0);
  const samples = Math.max(1, gdInt(Math.ceil(dist(from, to) / step)));
  for (let i = 1; i <= samples; i++) {
    pm.pos = lerp(from, to, i / samples);
    if (pmOverlapsPolygonPx(pm, poly)) return true;
  }
  return false;
}

test('canMoveThrough11e (scalar swept base) = the allocating Vector2 sweep (fuzz)', () => {
  const rnd = lcg(4711);
  let blocked = 0;
  let n = 0;
  for (let g = 0; g < 400; g++) {
    // Solid pieces (dense ruins, 6" tall) in inches; a VEHICLE does not pass dense terrain.
    const pieces: TerrainPiece[] = [];
    for (let k = 0; k < 4; k++) {
      const x = 5 + rnd() * 30;
      const y = 5 + rnd() * 50;
      const w = 1 + rnd() * 8;
      const h = 1 + rnd() * 8;
      const sides = rnd() < 0.7 ? 4 : 3 + Math.floor(rnd() * 5);
      const polygon = sides === 4
        ? [{ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }]
        : Array.from({ length: sides }, (_, i) => ({ x: x + w * Math.cos((2 * Math.PI * i) / sides), y: y + h * Math.sin((2 * Math.PI * i) / sides) }));
      pieces.push({ id: `p${k}`, type: 'ruins', height_category: 'tall', polygon } as TerrainPiece);
    }
    for (let q = 0; q < 25; q++) {
      const kind = Math.floor(rnd() * 3);
      const model: GeomModel = kind === 0
        ? ({ base_mm: [25, 32, 50, 100][Math.floor(rnd() * 4)], base_type: 'circular' } as GeomModel)
        : ({ base_mm: 60, base_type: kind === 1 ? 'oval' : 'rectangular', base_dimensions: { length: 40 + rnd() * 130, width: 25 + rnd() * 80 }, rotation: rnd() * 6.3 } as GeomModel);
      const from = { x: rnd() * 44, y: rnd() * 60 };
      const r = rnd();
      const to = r < 0.05 ? { ...from } : r < 0.5 ? { x: from.x + (rnd() - 0.5) * 12, y: from.y + (rnd() - 0.5) * 12 } : { x: rnd() * 44, y: rnd() * 60 };
      const got = canMoveThrough11e(['VEHICLE'], from, to, pieces, [], model, 11);
      const want = pieces.filter((p) => sweptReference(model, toPx(from), toPx(to), polyToPx(p.polygon ?? []))).map((p) => String(p.id));
      assert.deepEqual(got.blockers, want, `${JSON.stringify({ model, from, to })}`);
      n++;
      if (want.length > 0) blocked++;
    }
  }
  assert.ok(blocked > n * 0.05 && blocked < n * 0.95, `${blocked}/${n} blocked`);
});
