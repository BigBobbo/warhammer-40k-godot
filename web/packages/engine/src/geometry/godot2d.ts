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
  // The float32 operations of sub / dot / divS / add / mulS in the same order, on
  // scalars (no Vector2 objects): bit-identical to the vector form, without allocating.
  const bx = f(toA.x - fromA.x);
  const by = f(toA.y - fromA.y);
  const cx = f(fromB.x - fromA.x);
  const cy = f(fromB.y - fromA.y);
  const dx = f(toB.x - fromA.x);
  const dy = f(toB.y - fromA.y);
  const abLen = f(f(bx * bx) + f(by * by));
  if (abLen <= 0) return null;
  const bnx = f(bx / abLen);
  const bny = f(by / abLen);
  const ncx = f(f(cx * bnx) + f(cy * bny));
  const ncy = f(f(cy * bnx) - f(cx * bny));
  const ndx = f(f(dx * bnx) + f(dy * bny));
  const ndy = f(f(dy * bnx) - f(dx * bny));
  if ((ncy < NEG_EPS && ndy < NEG_EPS) || (ncy > EPS && ndy > EPS)) return null;
  if (eqApprox(ncy, ndy)) return null;
  const abPos = f(ndx + f(f(f(ncx - ndx) * ndy) / f(ndy - ncy)));
  if (abPos < 0 || abPos > 1) return null;
  return { x: f(fromA.x + f(bx * abPos)), y: f(fromA.y + f(by * abPos)) };
}

const FAR_MUL: V = vec(1.221313, 1.512312);
const BIG = f(1e20);

/**
 * Geometry2D.is_point_in_polygon (geometry_2d.h:372-407): ray cast to a far point;
 * a ray hit whose point is_equal_approx the query point counts as inside (on-edge).
 * The far point is vmax / vmin / add / mulV / sub on scalars (same float32 steps).
 */
export function isPointInPolygonPx(p: V, poly: readonly V[]): boolean {
  const c = poly.length;
  if (c < 3) return false;
  let fx = -BIG;
  let fy = -BIG;
  let ox = BIG;
  let oy = BIG;
  for (let i = 0; i < c; i++) {
    const q = poly[i];
    fx = fx > q.x ? fx : q.x;
    fy = fy > q.y ? fy : q.y;
    ox = ox < q.x ? ox : q.x;
    oy = oy < q.y ? oy : q.y;
  }
  const further: V = { x: f(fx + f(f(fx - ox) * FAR_MUL.x)), y: f(fy + f(f(fy - oy) * FAR_MUL.y)) };
  if (rayMissesBox(p, further, ox, oy, fx, fy)) return false;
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
 * Speed only (decision-neutral): true only when no polygon edge can report a hit for the
 * ray p -> further, so is_point_in_polygon is false. A hit lies on an edge (inside the
 * bbox [ox, fx] x [oy, fy]) and on the ray's line at a ray parameter in [-1, 2]: in [0, 1]
 * when the ray's ends are on opposite sides of the edge's line, at most one ray length past
 * an end when the 1e-5 side slack lets that end through. So when that extended ray misses
 * the bbox grown by 1 px (the float32 errors are ~1e-3 px at board scale), there is no hit.
 * Coordinates that are not finite or beyond +-1e5 px: no claim.
 */
const REJECT_LIMIT = 1.0e5;
function rayMissesBox(p: V, further: V, ox: number, oy: number, fx: number, fy: number): boolean {
  const px = p.x, py = p.y, qx = further.x, qy = further.y;
  if (!(Math.abs(px) <= REJECT_LIMIT && Math.abs(py) <= REJECT_LIMIT && Math.abs(qx) <= REJECT_LIMIT && Math.abs(qy) <= REJECT_LIMIT
    && Math.abs(ox) <= REJECT_LIMIT && Math.abs(oy) <= REJECT_LIMIT && Math.abs(fx) <= REJECT_LIMIT && Math.abs(fy) <= REJECT_LIMIT)) return false;
  // Liang-Barsky: the segment p + s (further - p), s in [-1, 2], against the grown bbox.
  const dx = qx - px;
  const dy = qy - py;
  let s0 = -1.0;
  let s1 = 2.0;
  const x0 = ox - 1.0, x1 = fx + 1.0, y0 = oy - 1.0, y1 = fy + 1.0;
  // Each clip keeps the part with q * s <= r; an empty part is a miss.
  let q = -dx, r = px - x0;
  if (q === 0) { if (r < 0) return true; } else if (q < 0) { const t = r / q; if (t > s1) return true; if (t > s0) s0 = t; } else { const t = r / q; if (t < s0) return true; if (t < s1) s1 = t; }
  q = dx; r = x1 - px;
  if (q === 0) { if (r < 0) return true; } else if (q < 0) { const t = r / q; if (t > s1) return true; if (t > s0) s0 = t; } else { const t = r / q; if (t < s0) return true; if (t < s1) s1 = t; }
  q = -dy; r = py - y0;
  if (q === 0) { if (r < 0) return true; } else if (q < 0) { const t = r / q; if (t > s1) return true; if (t > s0) s0 = t; } else { const t = r / q; if (t < s0) return true; if (t < s1) s1 = t; }
  q = dy; r = y1 - py;
  if (q === 0) { if (r < 0) return true; } else if (q < 0) { const t = r / q; if (t > s1) return true; if (t > s0) s0 = t; } else { const t = r / q; if (t < s0) return true; if (t < s1) s1 = t; }
  return s0 > s1;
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

