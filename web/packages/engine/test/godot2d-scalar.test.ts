// geometry/godot2d.ts segmentIntersectsSegmentPx / isPointInPolygonPx are written on
// scalars (no Vector2 objects) for speed. They must stay bit-identical to the Vector2
// form they replaced (verbatim below, the float32 port of Geometry2D): compared on random
// segments, near-collinear pairs inside / at the edge of the 1e-5 band, touching ends,
// degenerate segments, NaN / Infinity and far-out (1e20 px) coordinates, and on random,
// degenerate and on-edge point-in-polygon queries.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { add, divS, dot, eqApprox, f, mulS, mulV, sub, vec, veqApprox, vmax, vmin } from '../src/compat/f32.ts';
import type { V } from '../src/compat/f32.ts';
import { isPointInPolygonPx, segmentIntersectsSegmentPx } from '../src/geometry/godot2d.ts';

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
/** Same value, sign of zero and NaN-ness (deepEqual treats -0 and 0 alike). */
const sameV = (a: V | null, b: V | null): boolean => (a === null || b === null ? a === b : Object.is(a.x, b.x) && Object.is(a.y, b.y));

test('segmentIntersectsSegmentPx (scalar) = the Vector2 port (fuzz)', () => {
  const rnd = lcg(42);
  const span = (k: number): number => [10, 3000, 1e6, 1e20][k % 4];
  let hits = 0;
  let n = 0;
  const check = (a: V, b: V, c: V, d: V): void => {
    const want = refSegment(a, b, c, d);
    const got = segmentIntersectsSegmentPx(a, b, c, d);
    assert.ok(sameV(got, want), `A ${a.x},${a.y} -> ${b.x},${b.y}  B ${c.x},${c.y} -> ${d.x},${d.y}: ${JSON.stringify(got)} vs ${JSON.stringify(want)}`);
    n++;
    if (want !== null) hits++;
  };
  for (let i = 0; i < 200000; i++) {
    const s = span(Math.floor(rnd() * 4));
    const a = fv(rnd() * s - s / 3, rnd() * s - s / 3);
    const b = rnd() < 0.02 ? a : fv(rnd() * s, rnd() * s);
    const kind = rnd();
    let c: V;
    let d: V;
    if (kind < 0.4) {
      c = fv(rnd() * s, rnd() * s);
      d = fv(rnd() * s, rnd() * s);
    } else {
      // Near line A: A + t (B - A) + h n, h inside / around the 1e-5 * |AB| band.
      const ux = b.x - a.x;
      const uy = b.y - a.y;
      const len = Math.hypot(ux, uy) || 1;
      const at = (t: number, h: number): V => fv(a.x + t * ux - (h * uy) / len, a.y + t * uy + (h * ux) / len);
      const band = () => (rnd() - 0.5) * 4e-5 * len * [0.1, 1, 3, 30][Math.floor(rnd() * 4)];
      c = at(rnd() * 3 - 1, band());
      d = kind < 0.7 ? at(rnd() * 3 - 1, band()) : kind < 0.8 ? c : kind < 0.9 ? a : at(rnd() * 3 - 1, (rnd() - 0.5) * len);
    }
    check(a, b, c, d);
    check(c, d, a, b);
  }
  check(fv(0, 0), fv(100, 0), fv(50, 0), fv(50, 50));
  check(fv(0, 0), fv(100, 0), fv(100, 0), fv(100, 50));
  check(fv(0, 0), fv(100, 0), fv(0, 0), fv(0, -5));
  check(fv(-0, -0), fv(100, 0), fv(0, -0), fv(0, 5));
  check(fv(0, 0), fv(100, 0), fv(NaN, 0), fv(50, 50));
  check(fv(0, 0), fv(Infinity, 0), fv(50, -1), fv(50, 50));
  check(fv(0, 0), fv(1e-30, 1e-30), fv(0, -1), fv(0, 1));
  assert.ok(hits > n * 0.05, `${hits}/${n} hit`);
});

test('isPointInPolygonPx (scalar) = the Vector2 port (fuzz)', () => {
  const rnd = lcg(7);
  let inside = 0;
  let n = 0;
  for (let i = 0; i < 20000; i++) {
    const k = 3 + Math.floor(rnd() * 6);
    const s = [400, 3000, 1e20][Math.floor(rnd() * 3)];
    const poly: V[] = [];
    for (let j = 0; j < k; j++) poly.push(rnd() < 0.05 && j > 0 ? poly[j - 1] : fv(rnd() * s, rnd() * s));
    if (rnd() < 0.1) poly.push(fv(NaN, 1));
    for (let q = 0; q < 20; q++) {
      const r = rnd();
      // Vertices, edge points, then random points around the polygon.
      const e = poly[q % poly.length];
      const e2 = poly[(q + 1) % poly.length];
      const p = r < 0.15 ? e : r < 0.3 ? fv((e.x + e2.x) / 2, (e.y + e2.y) / 2) : fv(rnd() * s * 1.5 - s / 4, rnd() * s * 1.5 - s / 4);
      const want = refPointInPolygon(p, poly);
      assert.equal(isPointInPolygonPx(p, poly), want, `${JSON.stringify(p)} in ${JSON.stringify(poly)}`);
      n++;
      if (want) inside++;
    }
  }
  assert.equal(isPointInPolygonPx(fv(1, 1), [fv(0, 0), fv(2, 0)]), refPointInPolygon(fv(1, 1), [fv(0, 0), fv(2, 0)]));
  assert.ok(inside > n * 0.1 && inside < n * 0.9, `${inside}/${n} inside`);
});

test('segmentIntersectsSegmentPx (scalar) = the Vector2 port near segment ends (gaps ~1 px, near-parallel, band edge)', () => {
  const rnd = lcg(31337);
  let misses = 0;
  for (let i = 0; i < 300000; i++) {
    const a = fv(rnd() * 2640, rnd() * 2640);
    const len = [0.5, 5, 50, 500, 3000][Math.floor(rnd() * 5)];
    const ang = rnd() * Math.PI * 2;
    const ux = Math.cos(ang);
    const uy = Math.sin(ang);
    const b = fv(a.x + ux * len, a.y + uy * len);
    // B starts just past A's end (gap 0.5 .. 3 px along the line), slightly off the line,
    // and runs nearly parallel (or anywhere).
    const gap = 0.5 + rnd() * 2.5;
    const off = (rnd() - 0.5) * [0, 1e-4, 0.01, 0.1, 1, 10][Math.floor(rnd() * 6)];
    const c = fv(b.x + ux * gap - uy * off, b.y + uy * gap + ux * off);
    const tw = (rnd() - 0.5) * [0, 1e-5, 1e-3, 0.1, 3][Math.floor(rnd() * 5)];
    const blen = [0.5, 5, 50, 500][Math.floor(rnd() * 4)];
    const d = rnd() < 0.8 ? fv(c.x + (ux - uy * tw) * blen, c.y + (uy + ux * tw) * blen) : fv(rnd() * 2640, rnd() * 2640);
    for (const [p, q, r, s] of [[a, b, c, d], [c, d, a, b], [b, a, d, c], [a, b, d, c]] as V[][]) {
      const want = refSegment(p, q, r, s);
      const got = segmentIntersectsSegmentPx(p, q, r, s);
      assert.ok(sameV(got, want), `${JSON.stringify([p, q, r, s])}: ${JSON.stringify(got)} vs ${JSON.stringify(want)}`);
      if (want === null) misses++;
    }
  }
  assert.ok(misses > 0);
});
