// eval/terrain-reject.ts: the provable piece rejects in front of the engine's charge terrain
// penalty (geometry/terrain.ts chargeTerrainPenalty). A reject may only answer "cannot touch"
// where the float32 kernels agree, so the penalty over the kept pieces must equal the penalty
// over all pieces, log lines included. Fuzzed over random rectangles, rotated rectangles, stars
// and L shapes, with paths far away, near, along edge lines, through vertices and inside.
import test from 'node:test';
import assert from 'node:assert/strict';
import { chargeTerrainPenalty, isPointInPolygonPx, segmentIntersectsSegmentPx, type TerrainPiece } from '@w40k/engine/geometry';
import { f, polyToPx, toPx, vec, type V } from '@w40k/engine/compat';
import { chargePenaltyCandidates, pointMayBeInside, pxBoxOf, segmentMayCross } from '../src/eval/terrain-reject.ts';

let seed = 424242;
const rnd = (): number => {
  seed = (seed * 1103515245 + 12345) & 0x7fffffff;
  return seed / 0x7fffffff;
};
const pt = (x: number, y: number): V => vec(f(x), f(y));

function polygonPx(kind: number): V[] {
  const cx = 100 + rnd() * 1560;
  const cy = 100 + rnd() * 2200;
  switch (kind % 4) {
    case 0: {
      const w = 20 + rnd() * 400;
      const h = 20 + rnd() * 400;
      return [pt(cx, cy), pt(cx + w, cy), pt(cx + w, cy + h), pt(cx, cy + h)];
    }
    case 1: {
      const w = 20 + rnd() * 300;
      const h = 5 + rnd() * 300;
      const a = rnd() * Math.PI;
      const c = Math.cos(a);
      const s = Math.sin(a);
      return [[0, 0], [w, 0], [w, h], [0, h]].map(([x, y]) => pt(cx + x * c - y * s, cy + x * s + y * c));
    }
    case 2: {
      const n = 5 + Math.floor(rnd() * 6);
      const out: V[] = [];
      for (let i = 0; i < 2 * n; i++) {
        const r = (i % 2 === 0 ? 150 : 50) * (0.5 + rnd());
        const a = (Math.PI * i) / n;
        out.push(pt(cx + r * Math.cos(a), cy + r * Math.sin(a)));
      }
      return out;
    }
    default: {
      const w = Math.round(40 + rnd() * 300);
      const h = Math.round(40 + rnd() * 300);
      const x = Math.round(cx);
      const y = Math.round(cy);
      return [pt(x, y), pt(x + w, y), pt(x + w, y + h / 2), pt(x + w / 2, y + h / 2), pt(x + w / 2, y + h), pt(x, y + h)];
    }
  }
}

const HEIGHTS = ['low', 'medium', 'tall'] as const;
function piece(i: number): TerrainPiece {
  const poly = polygonPx(i);
  return {
    id: `t${i}`,
    polygon: poly.map((p) => ({ x: p.x / 40, y: p.y / 40 })),
    height_category: HEIGHTS[Math.floor(rnd() * 3)],
    traits: rnd() < 0.4 ? ['difficult_ground'] : [],
    can_move_through: rnd() < 0.2 ? { INFANTRY: true } : {},
  } as unknown as TerrainPiece;
}

/** Path end points (px) around a polygon: far, near, on edge lines, on vertices, inside the bbox. */
function probes(poly: readonly V[]): V[] {
  const out: V[] = [];
  const b = pxBoxOf(poly);
  const w = b.maxX - b.minX;
  const h = b.maxY - b.minY;
  for (let i = 0; i < 12; i++) out.push(pt(b.minX - 2 * w + rnd() * 5 * w, b.minY - 2 * h + rnd() * 5 * h));
  for (let i = 0; i < 6; i++) out.push(pt(rnd() * 1760, rnd() * 2400));
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const c = poly[(i + 1) % poly.length];
    out.push(a);
    for (const t of [-3, -1, -0.5, 0.5, 1.5, 2, 4]) out.push(pt(a.x + (c.x - a.x) * t, a.y + (c.y - a.y) * t));
  }
  return out;
}

test('terrain rejects agree with the float32 kernels and leave the charge penalty and its logs unchanged', () => {
  let paths = 0, dropped = 0, segRejects = 0, pipRejects = 0;
  for (let round = 0; round < 40; round++) {
    const pieces = Array.from({ length: 3 + (round % 6) }, (_, i) => piece(round * 10 + i));
    const polys = pieces.map((p) => polyToPx(p.polygon ?? []));
    const boxes = polys.map(pxBoxOf);
    const boxOf = (p: TerrainPiece): ReturnType<typeof pxBoxOf> => boxes[pieces.indexOf(p)];
    const ends: V[] = [];
    for (const poly of polys) ends.push(...probes(poly));
    for (let k = 0; k < 400; k++) {
      const s = ends[Math.floor(rnd() * ends.length)];
      const e = rnd() < 0.5 ? ends[Math.floor(rnd() * ends.length)] : pt(s.x + (rnd() - 0.5) * 600, s.y + (rnd() - 0.5) * 600);
      const fromIn = { x: s.x / 40, y: s.y / 40 };
      const toIn = { x: e.x / 40, y: e.y / 40 };
      const a = toPx(fromIn);
      const b = toPx(toIn);
      // The claims themselves, per piece.
      for (let i = 0; i < polys.length; i++) {
        const poly = polys[i];
        if (!segmentMayCross(a, b, boxes[i])) {
          segRejects++;
          for (let j = 0; j < poly.length; j++) {
            assert.equal(segmentIntersectsSegmentPx(a, b, poly[j], poly[(j + 1) % poly.length]), null, `edge hit after a segment reject (round ${round}, piece ${i})`);
          }
        }
        for (const p of [a, b]) {
          if (!pointMayBeInside(p, boxes[i])) {
            pipRejects++;
            assert.equal(isPointInPolygonPx(p, poly), false, `inside after a point reject (round ${round}, piece ${i})`);
          }
        }
      }
      // The penalty over the kept pieces = the penalty over all pieces, logs included.
      const kept = chargePenaltyCandidates(a, b, pieces, boxOf);
      dropped += pieces.length - kept.length;
      for (const hasFly of [false, true]) {
        for (const kw of [['INFANTRY'], ['VEHICLE']]) {
          const logAll: string[] = [];
          const logKept: string[] = [];
          const all = chargeTerrainPenalty(fromIn, toIn, hasFly, kw, pieces, 11, (l) => logAll.push(l));
          const some = chargeTerrainPenalty(fromIn, toIn, hasFly, kw, kept, 11, (l) => logKept.push(l));
          assert.ok(Object.is(all, some), `penalty ${all} vs ${some} (round ${round})`);
          assert.deepEqual(logKept, logAll);
        }
      }
      paths++;
    }
  }
  assert.ok(dropped > paths, `the filter drops pieces (${dropped} over ${paths} paths)`);
  assert.ok(segRejects > 0 && pipRejects > 0);
});

test('chargePenaltyCandidates keeps everything when a coordinate is out of the claim range', () => {
  const pieces = [piece(1), piece(2)];
  const boxOf = (p: TerrainPiece) => pxBoxOf(polyToPx(p.polygon ?? []));
  for (const bad of [vec(Infinity, 0), vec(NaN, 10), vec(2e5, 10)]) {
    assert.equal(chargePenaltyCandidates(bad, vec(10, 10), pieces, boxOf), pieces);
  }
});
