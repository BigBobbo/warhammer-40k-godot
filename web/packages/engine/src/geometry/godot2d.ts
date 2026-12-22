// Ports of Godot 4.4.1 core/math/geometry_2d.h (float32 throughout). Spec §4.5.

import { add, divS, dot, eqApprox, f, mulS, mulV, polyToPx, sub, toIn, toPx, vec, vmax, vmin, veqApprox } from './f32.ts';
import type { Point, V } from './f32.ts';

const EPS = f(0.00001);
const NEG_EPS = f(-0.00001);

/**
 * Geometry2D.segment_intersects_segment (geometry_2d.h:178-215). Returns the hit
 * point or null. Collinear overlaps are NOT hits; the B side has a 1e-5 slack, so
 * T-junctions and touching endpoints count.
 */
export function segmentIntersectsSegmentPx(fromA: V, toA: V, fromB: V, toB: V): V | null {
  // Pure speed-up, verdict-neutral: the float32 test below returns null when both B
  // endpoints lie beyond EPS on one side of line A (C.y, D.y = cross / |AB|^2). The same
  // crosses in float64, without allocating, decide that whenever they clear EPS by more
  // than the float32 rounding of C.y / D.y (a few ulp of |C| / |AB|, bounded here by
  // 2e-6 * L1 norms). NaN / Infinity fail every comparison and take the exact path.
  const bx = toA.x - fromA.x;
  const by = toA.y - fromA.y;
  const bb = bx * bx + by * by;
  if (bb > 0) {
    const cx = fromB.x - fromA.x;
    const cy = fromB.y - fromA.y;
    const dx = toB.x - fromA.x;
    const dy = toB.y - fromA.y;
    const crossC = cy * bx - cx * by;
    const crossD = dy * bx - dx * by;
    const bl1 = Math.abs(bx) + Math.abs(by);
    const tolC = 1.000001e-5 * bb + 2e-6 * (Math.abs(cx) + Math.abs(cy)) * bl1;
    const tolD = 1.000001e-5 * bb + 2e-6 * (Math.abs(dx) + Math.abs(dy)) * bl1;
    if ((crossC < -tolC && crossD < -tolD) || (crossC > tolC && crossD > tolD)) return null;
  }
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

/**
 * Geometry2D.is_point_in_polygon (geometry_2d.h:372-407): ray cast to a far point;
 * a ray hit whose point is_equal_approx the query point counts as inside (on-edge).
 */
export function isPointInPolygonPx(p: V, poly: readonly V[]): boolean {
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
    const res = segmentIntersectsSegmentPx(poly[i], poly[(i + 1) % c], p, further);
    if (res !== null) {
      n++;
      if (veqApprox(res, p)) return true;
    }
  }
  return (n & 1) === 1;
}

/**
 * Geometry2D.segment_intersects_circle (geometry_2d.h:221-254): parametric t in
 * [0, 1] of the first hit, else -1. The radius is cast to float32.
 */
export function segmentIntersectsCirclePx(from: V, to: V, center: V, radius: number): number {
  const r = f(radius);
  const lineVec = sub(to, from);
  const vecToLine = sub(from, center);
  const a = dot(lineVec, lineVec);
  const b = f(2 * dot(vecToLine, lineVec));
  const c = f(dot(vecToLine, vecToLine) - f(r * r));
  let sq = f(f(b * b) - f(f(4 * a) * c));
  if (sq < 0) return -1;
  sq = f(Math.sqrt(sq));
  const twoA = f(2 * a);
  const res1 = f(f(-b - sq) / twoA);
  const res2 = f(f(-b + sq) / twoA);
  if (res1 >= 0 && res1 <= 1) return res1;
  if (res2 >= 0 && res2 <= 1) return res2;
  return -1;
}

// ── inch API ─────────────────────────────────────────────────────────────

/** Segment a-b against segment c-d; the hit point in inches, or null. */
export function segmentIntersection(a: Point, b: Point, c: Point, d: Point): Point | null {
  const r = segmentIntersectsSegmentPx(toPx(a), toPx(b), toPx(c), toPx(d));
  return r === null ? null : toIn(r);
}

export function pointInPolygon(p: Point, poly: readonly Point[]): boolean {
  return isPointInPolygonPx(toPx(p), polyToPx(poly));
}

/** t in [0, 1] where segment a-b first meets the circle, else -1. */
export function segmentCircleT(a: Point, b: Point, center: Point, radiusIn: number): number {
  return segmentIntersectsCirclePx(toPx(a), toPx(b), toPx(center), radiusIn * 40);
}

