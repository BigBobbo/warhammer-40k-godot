// Provable terrain-piece rejects for the charge terrain penalty (perf, not in Godot).
//
// TerrainManager's charge penalty (engine geometry/terrain.ts chargeTerrainPenalty) walks every
// terrain piece and skips a piece outright -- no penalty, no log line, nothing carried to the next
// piece -- when the path neither starts inside, ends inside nor crosses an edge of its polygon.
// The rejects below prove those three answers false without running the float32 kernels, so a
// piece they reject can be dropped from the features list without changing the result (the
// kept pieces are visited in the same order). Any doubt keeps the piece.
//
// Same arguments as AI3's movement rejects (move/terrain-prefilter.ts segmentMissesPolygonPx /
// pipMayHit; engine adversarial tests test/godot2d-pip-reject.test.ts). Corrected after AI3 found a
// float32 gap in the first proofs (near-parallel edges; no game or fuzz case had hit it):
// - Edge crossing: the engine's segmentMissesPolygonPx (geometry/godot2d.ts, with its float32
//   error argument: the segment's line misses the band-grown bbox, or its bbox misses the bbox
//   grown by 2L + 2 with no near-parallel edge) proves no Geometry2D.segment_intersects_segment hit.
// - Point inside: Geometry2D.is_point_in_polygon counts hits of the polygon's edges with the
//   ray from p to the far corner. A counted hit puts the LINE through p and the far corner within
//   the float32 error (< 0.2 px within 1e5 px) of that edge, whatever the angle; so when that line
//   misses the bbox grown by 1 px (all four grown corners strictly on one side), p is outside.
// Coordinates that are not finite or beyond +-1e5 px: no claim (the piece is kept).

import { polygonBoundsPx, segmentMissesPolygonPx, type PolygonBounds } from '@w40k/engine/geometry';
import type { V } from '@w40k/engine/compat';

/** A polygon's px points, bbox and the engine's bounds (null: not measurable, no claim). */
export interface PxBox { minX: number; maxX: number; minY: number; maxY: number; pts: readonly V[]; bounds: PolygonBounds | null }

export function pxBoxOf(pts: readonly V[]): PxBox {
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const a of pts) {
    minX = Math.min(minX, a.x); maxX = Math.max(maxX, a.x); minY = Math.min(minY, a.y); maxY = Math.max(maxY, a.y);
  }
  return { minX, maxX, minY, maxY, pts, bounds: polygonBoundsPx(pts) };
}

const LIMIT = 1.0e5;
const ok = (v: number): boolean => Number.isFinite(v) && Math.abs(v) <= LIMIT;

/** False only when no polygon edge can be hit by segment from-to (see the header). */
export function segmentMayCross(from: V, to: V, box: PxBox): boolean {
  return !segmentMissesPolygonPx(from, to, box.pts, box.bounds);
}

/** False only when is_point_in_polygon(p, poly) is provably false (see the header). */
export function pointMayBeInside(p: V, box: PxBox): boolean {
  const fx = box.maxX + (box.maxX - box.minX) * 1.221313;
  const fy = box.maxY + (box.maxY - box.minY) * 1.512312;
  if (!(ok(p.x) && ok(p.y) && ok(fx) && ok(fy) && ok(box.minX) && ok(box.minY))) return true;
  // fx / fy are float64 here (Godot's are float32, < 0.01 px apart): the 1 px grown box and the
  // 0.2 px float32 bound leave room. All grown-box corners strictly on one side of the line: a miss.
  const dx = fx - p.x;
  const dy = fy - p.y;
  if (dx === 0 && dy === 0) return true;
  const x0 = box.minX - 1.0 - p.x, x1 = box.maxX + 1.0 - p.x, y0 = box.minY - 1.0 - p.y, y1 = box.maxY + 1.0 - p.y;
  const s00 = dx * y0 - dy * x0;
  const s10 = dx * y0 - dy * x1;
  const s01 = dx * y1 - dy * x0;
  const s11 = dx * y1 - dy * x1;
  const miss = (s00 > 0 && s10 > 0 && s01 > 0 && s11 > 0) || (s00 < 0 && s10 < 0 && s01 < 0 && s11 < 0);
  return !miss;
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
