// geometry/godot2d.ts segmentIntersectsSegmentPx has a float64 early reject in front of
// the float32 port of Geometry2D.segment_intersects_segment. It must never change the
// answer: compared here with the port as it was (verbatim below) on random segments,
// near-collinear pairs inside / at the edge of the 1e-5 band, touching endpoints,
// degenerate segments and far-out (1e20 px) coordinates.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { add, dot, divS, eqApprox, f, mulS, sub, vec } from '../src/compat/f32.ts';
import type { V } from '../src/compat/f32.ts';
import { segmentIntersectsSegmentPx } from '../src/geometry/godot2d.ts';

const EPS = f(0.00001);
const NEG_EPS = f(-0.00001);

/** The float32 port before the early reject (godot2d.ts, verbatim). */
function reference(fromA: V, toA: V, fromB: V, toB: V): V | null {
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

function lcg(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

const fv = (x: number, y: number): V => vec(f(x), f(y));

test('segmentIntersectsSegmentPx = the float32 port (fuzz)', () => {
  const rnd = lcg(42);
  const span = (k: number): number => [10, 3000, 1e6, 1e20][k % 4];
  let hits = 0;
  let n = 0;
  const check = (a: V, b: V, c: V, d: V): void => {
    const want = reference(a, b, c, d);
    const got = segmentIntersectsSegmentPx(a, b, c, d);
    assert.deepEqual(got, want, `A ${a.x},${a.y} -> ${b.x},${b.y}  B ${c.x},${c.y} -> ${d.x},${d.y}`);
    n++;
    if (want !== null) hits++;
  };
  for (let i = 0; i < 200000; i++) {
    const s = span(Math.floor(rnd() * 4));
    const a = fv(rnd() * s, rnd() * s);
    const b = rnd() < 0.02 ? a : fv(rnd() * s, rnd() * s);
    const kind = rnd();
    let c: V;
    let d: V;
    if (kind < 0.4) {
      c = fv(rnd() * s, rnd() * s);
      d = fv(rnd() * s, rnd() * s);
    } else {
      // Near line A: points at A + t (B - A) + h n, h inside / around the 1e-5 * |AB| band.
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
  // Exact touches and T-junctions.
  check(fv(0, 0), fv(100, 0), fv(50, 0), fv(50, 50));
  check(fv(0, 0), fv(100, 0), fv(100, 0), fv(100, 50));
  check(fv(0, 0), fv(100, 0), fv(0, 0), fv(0, -5));
  check(fv(0, 0), fv(100, 0), fv(NaN, 0), fv(50, 50));
  check(fv(0, 0), fv(Infinity, 0), fv(50, -1), fv(50, 50));
  assert.ok(hits > n * 0.05, `${hits}/${n} hit`);
});
