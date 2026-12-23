// geometry/godot2d.ts rejects in front of its edge loops (speed only):
// isPointInPolygonPx / the prepared form return false when the line through the query
// point and the far point misses the polygon's bbox grown by 1 px, and
// segmentMissesPolygonPx claims no edge hit for a segment far from the polygon with no
// near-parallel crossing edge. Both must agree to the Vector2 port of Geometry2D
// (verbatim below) on the adversarial cases for those rejects: points just outside the bbox,
// on the lines of edges (the 1e-5 side slack), on the far point's line, edges collinear with
// the far point, zero-height / zero-width polygons, terrain-like rectangles and slivers,
// and short or long segments parallel to / along edges far from the polygon.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { add, divS, dot, eqApprox, f, mulS, mulV, sub, vec, veqApprox, vmax, vmin } from '../src/compat/f32.ts';
import type { V } from '../src/compat/f32.ts';
import { isPointInPolygonPx, isPointInPreparedPolygonPx, preparePolygonPx, segmentMissesPolygonPx, segmentTruthyHitsPolygonEdgePx } from '../src/geometry/godot2d.ts';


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
    assert.equal(isPointInPreparedPolygonPx(p, poly, preparePolygonPx(poly)), want, `prepared: ${JSON.stringify(p)} in ${JSON.stringify(poly)}`);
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

test('isPointInPolygonPx reject = the Vector2 port: degenerate polygons, edges collinear with the far point', () => {
  const rnd = lcg(4242);
  let n = 0;
  for (let i = 0; i < 20000; i++) {
    const ox = Math.round(rnd() * 1500), oy = Math.round(rnd() * 1500);
    const w = rnd() < 0.3 ? 0 : 1 + Math.round(rnd() * 400);
    const h = w === 0 || rnd() < 0.3 ? 0 : 1 + Math.round(rnd() * 400);
    const c = fv(ox + w, oy + h);
    const furx = f(c.x + f(f(c.x - ox) * FAR_MUL.x));
    const fury = f(c.y + f(f(c.y - oy) * FAR_MUL.y));
    const t = 0.0005 + rnd() * 0.05;
    const v3 = fv(c.x - t * (furx - c.x), c.y - t * (fury - c.y));
    const polys: V[][] = [
      [fv(ox, oy), fv(ox + w, oy), c, v3, fv(ox, oy + h)],
      [fv(ox, oy), fv(ox + w, oy + h), fv(ox + w / 2, oy + h / 2)],
      [fv(ox, oy), fv(ox + w, oy), fv(ox + w, oy + h), fv(ox, oy + h)],
    ];
    for (const poly of polys) {
      for (let q = 0; q < 6; q++) {
        const k = rnd() * 6 - 2;
        const off = (rnd() - 0.5) * [0, 1e-4, 1e-3, 1][Math.floor(rnd() * 4)];
        const dx = furx - c.x, dy = fury - c.y, L = Math.hypot(dx, dy) || 1;
        const p = rnd() < 0.5
          ? fv(furx + k * dx - (off * dy) / L, fury + k * dy + (off * dx) / L)
          : fv(rnd() < 0.5 ? ox + (rnd() - 0.5) * 3000 : furx + off, rnd() < 0.5 ? fury + off : oy + h + off);
        const want = refPointInPolygon(p, poly);
        assert.equal(isPointInPolygonPx(p, poly), want, `${JSON.stringify(p)} in ${JSON.stringify(poly)}`);
        assert.equal(isPointInPreparedPolygonPx(p, poly, preparePolygonPx(poly)), want, `prepared: ${JSON.stringify(p)} in ${JSON.stringify(poly)}`);
        n++;
      }
    }
  }
  assert.ok(n > 300000);
});

function refTruthyHit(a: V, b: V, poly: readonly V[]): boolean {
  for (let i = 0; i < poly.length; i++) {
    const r = refSegment(a, b, poly[i], poly[(i + 1) % poly.length]);
    if (r !== null && (r.x !== 0 || r.y !== 0)) return true;
  }
  return false;
}

test('segmentMissesPolygonPx never claims a miss where the Vector2 port hits (adversarial fuzz)', () => {
  let claimed = 0;
  const rnd = lcg(31337);
  let n = 0;
  let hits = 0;
  for (let i = 0; i < 30000; i++) {
    const ox = rnd() * 2000 - 200, oy = rnd() * 2000 - 200;
    const s = [20, 300, 1500][Math.floor(rnd() * 3)];
    const poly: V[] = [];
    if (rnd() < 0.5) {
      const w = rnd() * s + (rnd() < 0.1 ? 0 : 1), h = rnd() < 0.15 ? 0 : rnd() * s + 1;
      const ang = rnd() < 0.5 ? 0 : rnd() * Math.PI, cs = Math.cos(ang), sn = Math.sin(ang);
      for (const [x, y] of [[0, 0], [w, 0], [w, h], [0, h]]) poly.push(fv(ox + x * cs - y * sn, oy + x * sn + y * cs));
    } else {
      const k = 3 + Math.floor(rnd() * 6);
      for (let j = 0; j < k; j++) poly.push(fv(ox + rnd() * s, oy + rnd() * s));
    }
    for (let q = 0; q < 10; q++) {
      const e = poly[Math.floor(rnd() * poly.length)];
      const e2 = poly[(poly.indexOf(e) + 1) % poly.length];
      const ex = e2.x - e.x, ey = e2.y - e.y, el = Math.hypot(ex, ey) || 1;
      const segLen = [0.5, 5, 50, 800][Math.floor(rnd() * 4)];
      const r = rnd();
      let a: V, b: V;
      if (r < 0.4) {
        // Along / parallel to an edge's line, near or far, offset inside / around the band.
        const t0 = rnd() * 40 - 20;
        const off = (rnd() - 0.5) * el * [0, 1e-6, 1e-5, 1e-3, 0.1][Math.floor(rnd() * 5)] + (rnd() < 0.2 ? (rnd() - 0.5) * 1e-3 : 0);
        const ax = e.x + t0 * ex - (off * ey) / el, ay = e.y + t0 * ey + (off * ex) / el;
        const tilt = rnd() < 0.5 ? 0 : (rnd() - 0.5) * 1e-6;
        a = fv(ax, ay);
        b = fv(ax + (segLen * (ex - tilt * ey)) / el, ay + (segLen * (ey + tilt * ex)) / el);
      } else if (r < 0.5) {
        // Grazing a vertex from outside: start a hair past it (within the 1e-5 |ab| band of a long
        // segment), head away from the polygon, crossing the vertex's edge lines just past it.
        const v = poly[Math.floor(rnd() * poly.length)];
        const cx = poly.reduce((acc, q) => acc + q.x, 0) / poly.length, cy = poly.reduce((acc, q) => acc + q.y, 0) / poly.length;
        let ox2 = v.x - cx, oy2 = v.y - cy;
        const ol = Math.hypot(ox2, oy2) || 1;
        ox2 /= ol; oy2 /= ol;
        const gap = [1e-4, 1e-3, 4e-3, 2e-2][Math.floor(rnd() * 4)];
        const ang = (rnd() - 0.5) * Math.PI;
        const dxs = ox2 * Math.cos(ang) - oy2 * Math.sin(ang), dys = ox2 * Math.sin(ang) + oy2 * Math.cos(ang);
        const L2 = [200, 800, 2000][Math.floor(rnd() * 3)];
        a = fv(v.x + gap * ox2, v.y + gap * oy2);
        b = fv(a.x + L2 * dxs, a.y + L2 * dys);
        if (rnd() < 0.5) [a, b] = [fv(a.x - L2 * dxs * 0.5 + gap * ox2, a.y - L2 * dys * 0.5 + gap * oy2), b];
      } else if (r < 0.6) {
        // Short segments on an edge's line (float32-rounded), far past the edge, nearly parallel.
        const t0 = (rnd() < 0.5 ? -1 : 1) * (2 + rnd() * 60);
        a = fv(e.x + t0 * ex, e.y + t0 * ey);
        const tilt = (rnd() - 0.5) * [0, 1e-7, 1e-5, 1e-3][Math.floor(rnd() * 4)];
        b = fv(a.x + (segLen * (ex - tilt * ey)) / el, a.y + (segLen * (ey + tilt * ex)) / el);
      } else if (r < 0.7) {
        // Axis-aligned segments on the polygon's coordinates.
        const v = poly[Math.floor(rnd() * poly.length)];
        const d = (rnd() < 0.5 ? -1 : 1) * (rnd() * 3000);
        a = rnd() < 0.5 ? fv(v.x, v.y + d) : fv(v.x + d, v.y);
        b = a.x === v.x ? fv(a.x, a.y + segLen) : fv(a.x + segLen, a.y);
      } else {
        const ang = rnd() * Math.PI * 2;
        a = fv(ox - 1000 + rnd() * 3500, oy - 1000 + rnd() * 3500);
        b = fv(a.x + segLen * Math.cos(ang), a.y + segLen * Math.sin(ang));
      }
      const want = refTruthyHit(a, b, poly);
      assert.equal(segmentTruthyHitsPolygonEdgePx(a, b, poly), want, `${JSON.stringify(a)}-${JSON.stringify(b)} vs ${JSON.stringify(poly)}`);
      const miss = segmentMissesPolygonPx(a, b, poly);
      assert.ok(!(miss && want), `claimed miss: ${JSON.stringify(a)}-${JSON.stringify(b)} vs ${JSON.stringify(poly)}`);
      n++;
      if (want) hits++;
      if (miss) claimed++;
    }
  }
  assert.ok(hits > n * 0.02 && hits < n * 0.9, `${hits}/${n} hit`);
  assert.ok(claimed > n * 0.1, `${claimed}/${n} claimed misses`);
});
