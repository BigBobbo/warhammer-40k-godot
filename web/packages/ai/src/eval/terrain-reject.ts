// Provable terrain-piece rejects for the charge terrain penalty (perf, not in Godot).
//
// TerrainManager's charge penalty (engine geometry/terrain.ts chargeTerrainPenalty) walks every
// terrain piece and skips a piece outright -- no penalty, no log line, nothing carried to the next
// piece -- when the path neither starts inside, ends inside nor crosses an edge of its polygon.
// The rejects below prove those three answers false without running the float32 kernels, so a
// piece they reject can be dropped from the features list without changing the result (the
// kept pieces are visited in the same order). Any doubt keeps the piece.
//
// Same arguments as AI3's movement rejects (move/compute.ts segmentNearBox / pipMayHit, fuzz test
// test/move-pip-reject.test.ts):
// - Edge crossing: Geometry2D.segment_intersects_segment(a, b, e0, e1) hits a point on segment
//   a-b (ray parameter in [0, 1]) on the line through the edge, at most one edge length past
//   an edge end (the 1e-5 side slack only lets an end through when the other end is beyond
//   it by is_equal_approx's 1e-5). So a hit needs the segment's bbox within
//   (longest edge + 1 px) of the polygon's bbox.
// - Point inside: Geometry2D.is_point_in_polygon counts hits of the polygon's edges with the
//   ray from p to the far corner; a hit lies on an edge (inside the bbox) and on the ray's
//   line at a parameter in [-1, 2]. If that extended ray misses the bbox grown by 1 px, there
//   is no hit and p is outside.
// Coordinates that are not finite or beyond +-1e5 px: no claim (the piece is kept).

import type { V } from '@w40k/engine/compat';

/** A polygon's bbox (px) and edge pad: longest edge + 1 px. */
export interface PxBox { minX: number; maxX: number; minY: number; maxY: number; pad: number }

export function pxBoxOf(pts: readonly V[]): PxBox {
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity, longest = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    minX = Math.min(minX, a.x); maxX = Math.max(maxX, a.x); minY = Math.min(minY, a.y); maxY = Math.max(maxY, a.y);
    longest = Math.max(longest, Math.hypot(b.x - a.x, b.y - a.y));
  }
  return { minX, maxX, minY, maxY, pad: longest + 1.0 };
}

const LIMIT = 1.0e5;
const ok = (v: number): boolean => Number.isFinite(v) && Math.abs(v) <= LIMIT;

/** False only when no polygon edge can be hit by segment from-to (see the header). */
export function segmentMayCross(from: V, to: V, box: PxBox): boolean {
  if (!(ok(from.x) && ok(from.y) && ok(to.x) && ok(to.y) && ok(box.minX) && ok(box.maxX) && ok(box.minY) && ok(box.maxY) && Number.isFinite(box.pad))) return true;
  if (Math.max(from.x, to.x) < box.minX - box.pad || Math.min(from.x, to.x) > box.maxX + box.pad) return false;
  if (Math.max(from.y, to.y) < box.minY - box.pad || Math.min(from.y, to.y) > box.maxY + box.pad) return false;
  return true;
}

/** False only when is_point_in_polygon(p, poly) is provably false (see the header). */
export function pointMayBeInside(p: V, box: PxBox): boolean {
  const fx = box.maxX + (box.maxX - box.minX) * 1.221313;
  const fy = box.maxY + (box.maxY - box.minY) * 1.512312;
  if (!(ok(p.x) && ok(p.y) && ok(fx) && ok(fy) && ok(box.minX) && ok(box.minY))) return true;
  // Liang-Barsky: the segment p + s (f - p), s in [-1, 2], against the bbox grown by 1 px
  // (each clip keeps the part with q * s <= r; no closure, so nothing is allocated per call).
  const dx = fx - p.x;
  const dy = fy - p.y;
  const qs = [-dx, dx, -dy, dy];
  const rs = [p.x - (box.minX - 1.0), box.maxX + 1.0 - p.x, p.y - (box.minY - 1.0), box.maxY + 1.0 - p.y];
  let s0 = -1.0;
  let s1 = 2.0;
  for (let i = 0; i < 4; i++) {
    const q = qs[i];
    const r = rs[i];
    if (q === 0) {
      if (r < 0) return false;
      continue;
    }
    const s = r / q;
    if (q < 0) {
      if (s > s1) return false;
      if (s > s0) s0 = s;
    } else {
      if (s < s0) return false;
      if (s < s1) s1 = s;
    }
  }
  return s0 <= s1;
}

/**
 * The pieces chargeTerrainPenalty(from, to, ...) may count, in order: a piece is dropped only
 * when its path a-b (the px points the penalty itself uses) provably neither starts inside,
 * ends inside nor crosses an edge. Returns `features` itself when nothing is dropped.
 */
export function chargePenaltyCandidates<T>(a: V, b: V, features: readonly T[], boxOf: (piece: T) => PxBox): readonly T[] {
  let out: T[] | null = null;
  for (let i = 0; i < features.length; i++) {
    const box = boxOf(features[i]);
    const keep = segmentMayCross(a, b, box) || pointMayBeInside(a, box) || pointMayBeInside(b, box);
    if (keep) {
      if (out !== null) out.push(features[i]);
    } else if (out === null) {
      out = features.slice(0, i);
    }
  }
  return out ?? features;
}
