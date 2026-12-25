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

/**
 * Whether some edge i of `poly` (poly[i] -> poly[(i + 1) % n]) gives a TRUTHY
 * segmentIntersectsSegmentPx(a, b, poly[i], poly[i + 1]) (non-null, and not the point (0, 0):
 * GDScript Vector2 truthiness), in edge order. The segment a-b is the A side of every call, so
 * its terms (b, abLen, bnx, bny) are computed once; each edge then runs the same float32 steps
 * as segmentIntersectsSegmentPx: bit-identical, with no per-edge division or allocation.
 */
export function segmentTruthyHitsPolygonEdgePx(a: V, b: V, poly: readonly V[]): boolean {
  const c = poly.length;
  const bx = f(b.x - a.x);
  const by = f(b.y - a.y);
  const abLen = f(f(bx * bx) + f(by * by));
  if (abLen <= 0) return false;
  const bnx = f(bx / abLen);
  const bny = f(by / abLen);
  for (let i = 0; i < c; i++) {
    const q = poly[i];
    const r = poly[(i + 1) % c];
    const cx = f(q.x - a.x);
    const cy = f(q.y - a.y);
    const dx = f(r.x - a.x);
    const dy = f(r.y - a.y);
    const ncy = f(f(cy * bnx) - f(cx * bny));
    const ndy = f(f(dy * bnx) - f(dx * bny));
    if ((ncy < NEG_EPS && ndy < NEG_EPS) || (ncy > EPS && ndy > EPS)) continue;
    if (eqApprox(ncy, ndy)) continue;
    const ncx = f(f(cx * bnx) + f(cy * bny));
    const ndx = f(f(dx * bnx) + f(dy * bny));
    const abPos = f(ndx + f(f(f(ncx - ndx) * ndy) / f(ndy - ncy)));
    if (abPos < 0 || abPos > 1) continue;
    if (f(a.x + f(bx * abPos)) !== 0 || f(a.y + f(by * abPos)) !== 0) return true;
  }
  return false;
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
  if (lineMissesBox(p.x, p.y, further.x, further.y, ox, oy, fx, fy)) return false;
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



// ── prepared polygons ────────────────────────────────────────────────────
//
// isPointInPolygonPx runs segment_intersects_segment(poly[i], poly[i+1], p, further) per edge.
// Everything but the query point is a per-polygon constant: `further`, and per edge A = poly[i],
// b = poly[i+1] - A, abLen, bnx / bny (two divisions), and further's terms ndx / ndy. A prepared
// polygon keeps them, computed by the SAME float32 operations on the SAME inputs, so the per-query
// work (cx, cy, ncx, ncy, then the identical tests) gives bit-identical answers. Callers that own a
// stable polygon (a prepared terrain piece, geometry/terrain.ts PxPiece) prepare it once and keep
// it; isPointInPreparedPolygonPx checks the vertex snapshot first (Object.is per coordinate) and
// answers from the plain loop if the points changed in place, so it is never stale.

export interface PreparedPolygon {
  /** Vertex snapshot: x0, y0, x1, y1, ... */
  verts: Float64Array;
  /** The bbox (min / max vertex), for the line reject. */
  ox: number;
  oy: number;
  fx: number;
  fy: number;
  furtherX: number;
  furtherY: number;
  /** Per edge, EDGE_STRIDE values: ax, ay, bx, by, bnx, bny, ndx, ndy, abLen. */
  edges: Float64Array;
}
const EDGE_STRIDE = 9;

function snapshotMatches(pp: PreparedPolygon, poly: readonly V[]): boolean {
  const v = pp.verts;
  if (v.length !== poly.length * 2) return false;
  for (let i = 0, j = 0; i < poly.length; i++, j += 2) {
    const q = poly[i];
    if (!Object.is(v[j], q.x) || !Object.is(v[j + 1], q.y)) return false;
  }
  return true;
}

/** The per-polygon constants of isPointInPolygonPx (null for fewer than 3 vertices). */
export function preparePolygonPx(poly: readonly V[]): PreparedPolygon | null {
  if (poly.length < 3) return null;
  return preparePolygon(poly);
}

function preparePolygon(poly: readonly V[]): PreparedPolygon {
  const c = poly.length;
  const verts = new Float64Array(c * 2);
  let fx = -BIG;
  let fy = -BIG;
  let ox = BIG;
  let oy = BIG;
  for (let i = 0; i < c; i++) {
    const q = poly[i];
    verts[2 * i] = q.x;
    verts[2 * i + 1] = q.y;
    fx = fx > q.x ? fx : q.x;
    fy = fy > q.y ? fy : q.y;
    ox = ox < q.x ? ox : q.x;
    oy = oy < q.y ? oy : q.y;
  }
  const furtherX = f(fx + f(f(fx - ox) * FAR_MUL.x));
  const furtherY = f(fy + f(f(fy - oy) * FAR_MUL.y));
  const edges = new Float64Array(c * EDGE_STRIDE);
  for (let i = 0; i < c; i++) {
    const a = poly[i];
    const t = poly[(i + 1) % c];
    // segmentIntersectsSegmentPx(fromA = a, toA = t, fromB = p, toB = further): the terms without p.
    const bx = f(t.x - a.x);
    const by = f(t.y - a.y);
    const abLen = f(f(bx * bx) + f(by * by));
    const bnx = f(bx / abLen);
    const bny = f(by / abLen);
    const dx = f(furtherX - a.x);
    const dy = f(furtherY - a.y);
    const k = i * EDGE_STRIDE;
    edges[k] = a.x;
    edges[k + 1] = a.y;
    edges[k + 2] = bx;
    edges[k + 3] = by;
    edges[k + 4] = bnx;
    edges[k + 5] = bny;
    edges[k + 6] = f(f(dx * bnx) + f(dy * bny));
    edges[k + 7] = f(f(dy * bnx) - f(dx * bny));
    edges[k + 8] = abLen;
  }
  return { verts, ox, oy, fx, fy, furtherX, furtherY, edges };
}

/** = isPointInPolygonPx(p, poly) for `pp` = preparePolygonPx(poly) (null: fewer than 3 vertices). */
export function isPointInPreparedPolygonPx(p: V, poly: readonly V[], pp: PreparedPolygon | null): boolean {
  if (pp === null || !snapshotMatches(pp, poly)) return isPointInPolygonPx(p, poly);
  return pointInPrepared(p, pp);
}

/** isPointInPolygonPx(p, poly) on the prepared constants: the same float32 steps per edge. */
function pointInPrepared(p: V, pp: PreparedPolygon): boolean {
  const px = p.x;
  const py = p.y;
  if (lineMissesBox(px, py, pp.furtherX, pp.furtherY, pp.ox, pp.oy, pp.fx, pp.fy)) return false;
  const e = pp.edges;
  let n = 0;
  for (let k = 0; k < e.length; k += EDGE_STRIDE) {
    if (e[k + 8] <= 0) continue; // abLen <= 0: segmentIntersectsSegmentPx returns null
    const ax = e[k];
    const ay = e[k + 1];
    const bnx = e[k + 4];
    const bny = e[k + 5];
    const ndy = e[k + 7];
    const cx = f(px - ax);
    const cy = f(py - ay);
    const ncy = f(f(cy * bnx) - f(cx * bny));
    if ((ncy < NEG_EPS && ndy < NEG_EPS) || (ncy > EPS && ndy > EPS)) continue;
    if (eqApprox(ncy, ndy)) continue;
    const ndx = e[k + 6];
    const ncx = f(f(cx * bnx) + f(cy * bny));
    const abPos = f(ndx + f(f(f(ncx - ndx) * ndy) / f(ndy - ncy)));
    if (abPos < 0 || abPos > 1) continue;
    n++;
    if (eqApprox(f(ax + f(e[k + 2] * abPos)), px) && eqApprox(f(ay + f(e[k + 3] * abPos)), py)) return true;
  }
  return (n & 1) === 1;
}

/**
 * Speed only (decision-neutral) rejects for the edge loops. A reject claims "no edge
 * reports a hit" and must hold for Godot's float32 arithmetic, not only for exact geometry:
 *
 * is_point_in_polygon(p): an edge e counts a hit only when p and `further` are not both past the
 * 1e-5 side band on one side of e's line. Then the line through p and further crosses e's line at
 * a point X, and the hit's float32 position along e (abPos in [0, 1]) can be off from X by
 * ~err / sin(angle), where err ~ 6e-7 * |p - e| px is the float32 error of the side terms; the two
 * lines diverge by sin(angle) per px, so the LINE through p and further passes within ~err of the
 * edge itself, whatever the angle (a hit can be far from X along a near-parallel ray, so the ray
 * SEGMENT is not enough). With coordinates within 1e5 px, err < 0.2 px: if the line misses the
 * polygon's bbox grown by 1 px, no edge counts a hit and the answer is false.
 *
 * segment_intersects_segment(a, b, q, r) for every edge q-r (segment-vs-polygon): with
 * dq, dr the signed distances of q, r from a-b's line (float32 error <= err ~ 1e-6 (M + |ab|) px,
 * M: the largest distance from a or b to the bbox), an edge with dq, dr past the band T = 1e-5 |ab|
 * + 2 err on one side reports no hit. Any other edge with |dq - dr| >= 10 err (not near-parallel to
 * a-b) can only hit near its true crossing with a-b's line, which eqApprox / the band keep within
 * 1.4 edge lengths of the edge, the float32 abPos being off by at most 2 err |qr| / |dq - dr| <= L / 5
 * (L: the longest edge). So when a-b's bbox misses the polygon's bbox grown by 2 L + 2 px and no
 * edge is near-parallel (|dq - dr| < 10 err, not past the band on one side), no edge reports a hit.
 *
 * Coordinates that are not finite or beyond +-1e5 px: no claim (the full walk runs).
 */
const REJECT_LIMIT = 1.0e5;
const inLimit = (v: number): boolean => Math.abs(v) <= REJECT_LIMIT;

/** True when the line through (px, py) and (qx, qy) misses the box [ox, fx] x [oy, fy] grown by 1 px. */
function lineMissesBox(px: number, py: number, qx: number, qy: number, ox: number, oy: number, fx: number, fy: number): boolean {
  if (!(inLimit(px) && inLimit(py) && inLimit(qx) && inLimit(qy) && inLimit(ox) && inLimit(oy) && inLimit(fx) && inLimit(fy))) return false;
  const dx = qx - px;
  const dy = qy - py;
  if (dx === 0 && dy === 0) return false;
  const x0 = ox - 1.0 - px, x1 = fx + 1.0 - px, y0 = oy - 1.0 - py, y1 = fy + 1.0 - py;
  // the side of each grown-box corner: all strictly on one side = a miss
  const s00 = dx * y0 - dy * x0;
  const s10 = dx * y0 - dy * x1;
  const s01 = dx * y1 - dy * x0;
  const s11 = dx * y1 - dy * x1;
  return (s00 > 0 && s10 > 0 && s01 > 0 && s11 > 0) || (s00 < 0 && s10 < 0 && s01 < 0 && s11 < 0);
}

/** A polygon's bbox and longest edge (px), for segmentMissesPolygonPx. */
export interface PolygonBounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  longest: number;
}

/** The bounds of `poly`; null when a coordinate is not finite or beyond +-1e5 px. */
export function polygonBoundsPx(poly: readonly V[]): PolygonBounds | null {
  const c = poly.length;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity, l2 = 0;
  for (let i = 0; i < c; i++) {
    const q = poly[i];
    const qx = q.x, qy = q.y;
    if (!(inLimit(qx) && inLimit(qy))) return null;
    if (qx < minX) minX = qx;
    if (qx > maxX) maxX = qx;
    if (qy < minY) minY = qy;
    if (qy > maxY) maxY = qy;
    const r = poly[i + 1 === c ? 0 : i + 1];
    const ex = r.x - qx, ey = r.y - qy;
    const e2 = ex * ex + ey * ey;
    if (e2 > l2) l2 = e2;
  }
  return { minX, minY, maxX, maxY, longest: Math.sqrt(l2) };
}

/**
 * True when no edge of `poly` can report a segment_intersects_segment(a, b, edge) hit (see above),
 * by either of two claims: a-b's LINE misses the bbox grown by the band + 1 px (every vertex is past
 * the band on one side), or a-b's bbox misses the bbox grown by 2 L + 2 px (the bound above is
 * 1.6 L: |t| <= 1.4 edge lengths, abPos off by <= L / 5) and no edge is near-parallel. `bounds` =
 * polygonBoundsPx(poly) when the caller keeps it. For callers that reject far segments first: inside
 * segmentTruthyHitsPolygonEdgePx it costs more than it saves (LoS lines run near their pieces).
 */
export function segmentMissesPolygonPx(a: V, b: V, poly: readonly V[], bounds: PolygonBounds | null = polygonBoundsPx(poly)): boolean {
  const ax = a.x, ay = a.y, bx = b.x, by = b.y;
  if (bounds === null || poly.length === 0 || !(inLimit(ax) && inLimit(ay) && inLimit(bx) && inLimit(by))) return false;
  const { minX: ox, minY: oy, maxX: fx, maxY: fy, longest } = bounds;
  if (!(inLimit(ox) && inLimit(oy) && inLimit(fx) && inLimit(fy) && Number.isFinite(longest))) return false;
  const len = Math.hypot(bx - ax, by - ay);
  if (!(len > 0)) return false;
  const m = Math.max(Math.abs(ax - ox), Math.abs(ax - fx), Math.abs(bx - ox), Math.abs(bx - fx))
    + Math.max(Math.abs(ay - oy), Math.abs(ay - fy), Math.abs(by - oy), Math.abs(by - fy));
  const err = 1.0e-6 * (m + len) + 1.0e-4;
  const band = 1.0e-5 * len + 2.0 * err;
  if (lineMissesBox(ax, ay, bx, by, ox - band, oy - band, fx + band, fy + band)) return true;
  const pad = 2.0 * longest + 2.0;
  if (!((ax > bx ? ax : bx) < ox - pad || (ax < bx ? ax : bx) > fx + pad || (ay > by ? ay : by) < oy - pad || (ay < by ? ay : by) > fy + pad)) return false;
  // No near-parallel edge that is not past the band on one side (float64 signed distances).
  const ux = (bx - ax) / len, uy = (by - ay) / len;
  const near = 10.0 * err;
  const c = poly.length;
  const q0 = poly[0];
  let dq = (q0.x - ax) * uy - (q0.y - ay) * ux;
  const d0 = dq;
  for (let i = 0; i < c; i++) {
    const dr = i + 1 === c ? d0 : (poly[i + 1].x - ax) * uy - (poly[i + 1].y - ay) * ux;
    if (!((dq > band && dr > band) || (dq < -band && dr < -band)) && Math.abs(dq - dr) < near) return false;
    dq = dr;
  }
  return true;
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

