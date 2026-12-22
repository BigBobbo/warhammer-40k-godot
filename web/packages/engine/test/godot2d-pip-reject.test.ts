// geometry/godot2d.ts isPointInPolygonPx returns false early when the ray from the
// query point to the far point (extended to ray parameters [-1, 2]) misses the
// polygon's bbox grown by 1 px (speed only). It must stay identical to the Vector2
// port of Geometry2D.is_point_in_polygon (verbatim below) on the adversarial cases for
// that reject: points just outside the bbox, on the lines of edges (the 1e-5 side
// slack), on the far point's ray, terrain-like axis-aligned rectangles and slivers.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { add, divS, dot, eqApprox, f, mulS, mulV, sub, vec, veqApprox, vmax, vmin } from '../src/compat/f32.ts';
import type { V } from '../src/compat/f32.ts';
import { isPointInPolygonPx } from '../src/geometry/godot2d.ts';


const EPS = f(0.00001);
const NEG_EPS = f(-0.00001);

function refSegment(fromA: V, toA: V, fromB: V, toB: V): V | null {
  const B = sub(toA, fromA);
  let C = sub(fromB, fromA);
  let D = sub(toB, fromA);
  const abLen = dot(B, B);
  if (abLen <= 0) return null;
  const Bn = divS(B, abLen);
  C = { x: f(f(C.x * Bn.x) + f(C.y * Bn.y)), y: f(f(C.y * Bn.x) - f(C.x * Bn.y)) };
  D = { x: f(f(D.x * Bn.x) + f(D.y * Bn.y)), y: f(f(D.y * Bn.x) - f(D.x * Bn.y)) };
  if ((C.y < NEG_EPS && D.y < NEG_EPS) || (C.y > EPS && D.y > EPS)) return null;
  if (eqApprox(C.y, D.y)) return null;
  const abPos = f(D.x + f(f(f(C.x - D.x) * D.y) / f(D.y - C.y)));
  if (abPos < 0 || abPos > 1) return null;
  return add(fromA, mulS(B, abPos));
}

const FAR_MUL: V = vec(1.221313, 1.512312);
const BIG = f(1e20);

function refPointInPolygon(p: V, poly: readonly V[]): boolean {
  const c = poly.length;
  if (c < 3) return false;
  let further: V = { x: -BIG, y: -BIG };
  let opposite: V = { x: BIG, y: BIG };
  for (let i = 0; i < c; i++) {
    further = vmax(further, poly[i]);
    opposite = vmin(opposite, poly[i]);
  }
  further = add(further, mulV(sub(further, opposite), FAR_MUL));
  let n = 0;
  for (let i = 0; i < c; i++) {
    const res = refSegment(poly[i], poly[(i + 1) % c], p, further);
    if (res !== null) {
      n++;
      if (veqApprox(res, p)) return true;
    }
  }
  return (n & 1) === 1;
}

function lcg(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

const fv = (x: number, y: number): V => vec(x, y);

test('isPointInPolygonPx bbox reject = the Vector2 port (adversarial fuzz)', () => {
  const rnd = lcg(2026);
  let n = 0;
  let inside = 0;
  let nearMiss = 0;
  const check = (p: V, poly: readonly V[]): void => {
    const want = refPointInPolygon(p, poly);
    assert.equal(isPointInPolygonPx(p, poly), want, `${JSON.stringify(p)} in ${JSON.stringify(poly)}`);
    n++;
    if (want) inside++;
  };
  for (let i = 0; i < 40000; i++) {
    const shape = rnd();
    const s = [20, 400, 2000, 3e4][Math.floor(rnd() * 4)];
    const ox = rnd() * 2000 - 200;
    const oy = rnd() * 2000 - 200;
    const poly: V[] = [];
    if (shape < 0.35) {
      // Terrain-like rectangle (axis-aligned or rotated), sometimes a sliver.
      const w = rnd() * s + (rnd() < 0.1 ? 0 : 1);
      const h = rnd() < 0.15 ? rnd() * 0.01 : rnd() * s + 1;
      const a = rnd() < 0.5 ? 0 : rnd() * Math.PI;
      const c = Math.cos(a);
      const sn = Math.sin(a);
      for (const [x, y] of [[0, 0], [w, 0], [w, h], [0, h]]) poly.push(fv(ox + x * c - y * sn, oy + x * sn + y * c));
    } else {
      const k = 3 + Math.floor(rnd() * 7);
      for (let j = 0; j < k; j++) poly.push(fv(ox + rnd() * s, oy + rnd() * s));
    }
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const q of poly) { minX = Math.min(minX, q.x); minY = Math.min(minY, q.y); maxX = Math.max(maxX, q.x); maxY = Math.max(maxY, q.y); }
    const fx = maxX + (maxX - minX) * 1.221313;
    const fy = maxY + (maxY - minY) * 1.512312;
    for (let q = 0; q < 12; q++) {
      const r = rnd();
      const e = poly[Math.floor(rnd() * poly.length)];
      const e2 = poly[(poly.indexOf(e) + 1) % poly.length];
      let p: V;
      if (r < 0.25) {
        // On an edge's line, inside or past its ends, within / around the slack band.
        const t = rnd() * 6 - 3;
        const len = Math.hypot(e2.x - e.x, e2.y - e.y) || 1;
        const h = (rnd() - 0.5) * len * [0, 1e-6, 1e-5, 4e-5, 1e-3][Math.floor(rnd() * 5)];
        p = fv(e.x + t * (e2.x - e.x) - (h * (e2.y - e.y)) / len, e.y + t * (e2.y - e.y) + (h * (e2.x - e.x)) / len);
      } else if (r < 0.5) {
        // Just outside the bbox (within a few px), on every side.
        const side = Math.floor(rnd() * 4);
        const d = rnd() * 3;
        const u = rnd();
        p = side === 0 ? fv(minX - d, minY + u * (maxY - minY)) : side === 1 ? fv(maxX + d, minY + u * (maxY - minY))
          : side === 2 ? fv(minX + u * (maxX - minX), minY - d) : fv(minX + u * (maxX - minX), maxY + d);
      } else if (r < 0.7) {
        // On the far point's ray (and its extension) from points around the polygon.
        const t = rnd() * 4 - 2;
        const bx = minX - rnd() * s, by = minY - rnd() * s;
        p = fv(bx + t * (fx - bx), by + t * (fy - by));
      } else if (r < 0.8) {
        p = e;
      } else {
        p = fv(minX - s + rnd() * 3 * s, minY - s + rnd() * 3 * s);
      }
      const px = p.x, py = p.y;
      if (px < minX - 1 || px > maxX + 1 || py < minY - 1 || py > maxY + 1) nearMiss++;
      check(p, poly);
    }
  }
  assert.ok(inside > n * 0.05, `${inside}/${n} inside`);
  assert.ok(nearMiss > n * 0.3, `${nearMiss}/${n} outside the grown bbox`);
});
