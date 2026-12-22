// Exact prefilters in front of the engine's per-piece terrain scans (perf only; every answer is the
// engine's). The AI asks the engine the same terrain questions thousands of times per decision
// (can_move_through_11e for every candidate path, the charge terrain penalty for every candidate
// destination). The engine converts and tests every piece on each call. These helpers hand it only
// the pieces that could contribute, so every dropped piece is one the engine provably skips:
//   - an edge crossing (Geometry2D.segment_intersects_segment) needs the segment within the polygon's
//     bbox grown by its longest edge + 1 px (the 1e-5 near-collinear slack bounds a hit to one edge
//     length past an edge end; float32 errors are ~1e-3 px);
//   - a point-in-polygon hit needs Godot's extended test ray to meet the bbox (pipMayHit);
//   - a swept base (sweptBaseHitsPiece) rejects any piece whose bbox misses the segment's bbox grown
//     by half the base's larger extent; the largest base dimension used here is never smaller.
// Pieces keep their order, so blocker lists and penalty sums (added in piece order; a dropped piece
// adds nothing) are unchanged.

import type { TerrainPiece } from '@w40k/engine/geometry';
import type { V } from '@w40k/engine/compat';

type Dict = { [k: string]: unknown };

/** A bbox (px) of a polygon or segment set. */
export interface Box {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
}

const LIMIT = 1.0e5;
const ok = (v: number): boolean => Number.isFinite(v) && Math.abs(v) <= LIMIT;

/**
 * False only when Geometry2D.is_point_in_polygon(p, poly) is provably false, for a polygon whose
 * float32 px bbox is `pp`. Godot casts a ray from p to `further` (the bbox max corner pushed out by
 * (max - min) * (1.221313, 1.512312)) and counts segment_intersects_segment(edge, ray) hits; p is
 * inside only with a hit. A hit lies on an edge (inside the bbox) and on the ray's line at a ray
 * parameter in [-1, 2]: in [0, 1] when the ray's ends are on opposite sides of the edge, at most one
 * ray length past an end when the 1e-5 side slack lets an end through. So when that extended ray
 * misses the bbox grown by 1 px, no edge can be hit. Not finite or beyond +-1e5 px: no claim.
 */
export function pipMayHit(p: V, pp: Box): boolean {
  const fx = pp.maxX + (pp.maxX - pp.minX) * 1.221313;
  const fy = pp.maxY + (pp.maxY - pp.minY) * 1.512312;
  if (!(ok(p.x) && ok(p.y) && ok(fx) && ok(fy) && ok(pp.minX) && ok(pp.minY))) return true;
  // Liang-Barsky: the segment p + s (f - p), s in [-1, 2], against the grown bbox.
  const dx = fx - p.x;
  const dy = fy - p.y;
  let s0 = -1.0;
  let s1 = 2.0;
  const clip = (q: number, r: number): boolean => {
    // the part with q * s <= r is kept
    if (q === 0) return r >= 0;
    const s = r / q;
    if (q < 0) {
      if (s > s1) return false;
      if (s > s0) s0 = s;
    } else {
      if (s < s0) return false;
      if (s < s1) s1 = s;
    }
    return true;
  };
  const x0 = pp.minX - 1.0, x1 = pp.maxX + 1.0, y0 = pp.minY - 1.0, y1 = pp.maxY + 1.0;
  return clip(-dx, p.x - x0) && clip(dx, x1 - p.x) && clip(-dy, p.y - y0) && clip(dy, y1 - p.y) && s0 <= s1;
}

/** Whether segment a-b's bbox grown by `pad` meets `box` (not finite: true). */
export function segmentNearBox(a: V, b: V, box: Box, pad: number): boolean {
  if (!(ok(a.x) && ok(a.y) && ok(b.x) && ok(b.y) && Number.isFinite(pad))) return true;
  if (Math.max(a.x, b.x) < box.minX - pad || Math.min(a.x, b.x) > box.maxX + pad) return false;
  if (Math.max(a.y, b.y) < box.minY - pad || Math.min(a.y, b.y) > box.maxY + pad) return false;
  return true;
}

/** A terrain piece with the bbox of its float32 px polygon (polyToPx: inches * 40) and its longest edge. */
export interface PreparedPiece {
  piece: TerrainPiece;
  box: Box;
  /** longest polygon edge + 1 px (the crossing pad), or Infinity when the polygon is unusable. */
  edgePad: number;
  /** false: the polygon could not be measured; the piece is always kept. */
  measured: boolean;
}

const prepared = new WeakMap<object, PreparedPiece[]>();

/** The pieces of a TerrainPiece[] (in inches) with their px bboxes, kept per array object. */
export function preparePieces(features: readonly TerrainPiece[]): PreparedPiece[] {
  const hit = prepared.get(features);
  if (hit !== undefined && hit.length === features.length && hit.every((p, i) => p.piece === features[i])) return hit;
  const out: PreparedPiece[] = [];
  for (const piece of features) {
    const poly = ((piece as unknown as Dict).polygon ?? []) as unknown[];
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity, longest = 0;
    let measured = Array.isArray(poly);
    const pts: V[] = [];
    if (measured) {
      for (const q of poly) {
        const x = Math.fround(Number((q as Dict)?.x) * 40);
        const y = Math.fround(Number((q as Dict)?.y) * 40);
        if (!ok(x) || !ok(y)) {
          measured = false;
          break;
        }
        pts.push({ x, y });
      }
    }
    if (measured) {
      for (let i = 0; i < pts.length; i++) {
        const a = pts[i];
        const b = pts[(i + 1) % pts.length];
        minX = Math.min(minX, a.x); maxX = Math.max(maxX, a.x); minY = Math.min(minY, a.y); maxY = Math.max(maxY, a.y);
        longest = Math.max(longest, Math.hypot(b.x - a.x, b.y - a.y));
      }
    }
    out.push({ piece, box: { minX, maxX, minY, maxY }, edgePad: measured ? longest + 1.0 : Infinity, measured: measured && pts.length > 0 });
  }
  prepared.set(features, out);
  return out;
}

/**
 * The pieces can_move_through_11e might count as blockers for a move a -> b (px): with a base of
 * largest dimension `baseExtentPx` (full size, px), the swept-base test; without one (<= 0), the centre
 * line's edge crossings. Everything else is a piece the engine provably passes over.
 */
export function piecesForMoveThrough(features: readonly TerrainPiece[], a: V, b: V, baseExtentPx: number): TerrainPiece[] {
  const out: TerrainPiece[] = [];
  for (const p of preparePieces(features)) {
    if (!p.measured) {
      out.push(p.piece);
      continue;
    }
    const pad = baseExtentPx > 0 ? baseExtentPx + 2.0 : p.edgePad;
    if (segmentNearBox(a, b, p.box, pad)) out.push(p.piece);
  }
  return out;
}

/** The pieces the charge terrain penalty might count for a -> b (px): crossed, or containing an end. */
export function piecesForChargePenalty(features: readonly TerrainPiece[], a: V, b: V): TerrainPiece[] {
  const out: TerrainPiece[] = [];
  for (const p of preparePieces(features)) {
    if (!p.measured || segmentNearBox(a, b, p.box, p.edgePad) || pipMayHit(a, p.box) || pipMayHit(b, p.box)) out.push(p.piece);
  }
  return out;
}
