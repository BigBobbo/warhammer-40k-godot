// Exact prefilters in front of the engine's per-piece terrain scans (perf only; every answer is the
// engine's). The AI asks the engine the same terrain questions thousands of times per decision
// (can_move_through_11e for every candidate path; the charge terrain penalty has AI2's own filter,
// eval/terrain-reject.ts). The engine converts and tests every piece on each call. These helpers hand it only
// the pieces that could contribute, so every dropped piece is one the engine provably skips:
//   - an edge crossing (Geometry2D.segment_intersects_segment): the engine's segmentMissesPolygonPx
//     (geometry/godot2d.ts, with its float32 error argument) proves there is none;
//   - a point-in-polygon hit needs the line through p and Godot's far point to meet the bbox (pipMayHit);
//   - a swept base (sweptBaseHitsPiece) rejects any piece whose bbox misses the segment's bbox grown
//     by half the base's larger extent; the largest base dimension used here is never smaller.
// Pieces keep their order, so blocker lists and penalty sums (added in piece order; a dropped piece
// adds nothing) are unchanged.

import { polygonBoundsPx, segmentMissesPolygonPx, type PolygonBounds, type TerrainPiece } from '@w40k/engine/geometry';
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
 * inside only with a hit. A counted hit puts the LINE through p and further within the float32
 * error (< 0.2 px within 1e5 px) of that edge, whatever the angle (engine geometry/godot2d.ts,
 * lineMissesBox): so when that line misses the bbox grown by 1 px, no edge counts a hit.
 * Not finite or beyond +-1e5 px: no claim.
 */
export function pipMayHit(p: V, pp: Box): boolean {
  const fx = pp.maxX + (pp.maxX - pp.minX) * 1.221313;
  const fy = pp.maxY + (pp.maxY - pp.minY) * 1.512312;
  if (!(ok(p.x) && ok(p.y) && ok(fx) && ok(fy) && ok(pp.minX) && ok(pp.minY))) return true;
  // fx / fy are float64 here (Godot's are float32, < 0.01 px apart): the 1 px grown box and the
  // 0.2 px float32 bound leave room. All grown-box corners strictly on one side of the line: a miss.
  const dx = fx - p.x;
  const dy = fy - p.y;
  if (dx === 0 && dy === 0) return true;
  const x0 = pp.minX - 1.0 - p.x, x1 = pp.maxX + 1.0 - p.x, y0 = pp.minY - 1.0 - p.y, y1 = pp.maxY + 1.0 - p.y;
  const s00 = dx * y0 - dy * x0;
  const s10 = dx * y0 - dy * x1;
  const s01 = dx * y1 - dy * x0;
  const s11 = dx * y1 - dy * x1;
  const miss = (s00 > 0 && s10 > 0 && s01 > 0 && s11 > 0) || (s00 < 0 && s10 < 0 && s01 < 0 && s11 < 0);
  return !miss;
}

/** Whether segment a-b's bbox grown by `pad` meets `box` (not finite: true). */
export function segmentNearBox(a: V, b: V, box: Box, pad: number): boolean {
  if (!(ok(a.x) && ok(a.y) && ok(b.x) && ok(b.y) && Number.isFinite(pad))) return true;
  if (Math.max(a.x, b.x) < box.minX - pad || Math.min(a.x, b.x) > box.maxX + pad) return false;
  if (Math.max(a.y, b.y) < box.minY - pad || Math.min(a.y, b.y) > box.maxY + pad) return false;
  return true;
}

/** A terrain piece with the bbox of its float32 px polygon (polyToPx: inches * 40) and its bounds. */
export interface PreparedPiece {
  piece: TerrainPiece;
  box: Box;
  /** The float32 px polygon (= the engine's polyToPx) and its bounds, for segmentMissesPolygonPx. */
  pts: V[];
  bounds: PolygonBounds | null;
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
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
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
        minX = Math.min(minX, a.x); maxX = Math.max(maxX, a.x); minY = Math.min(minY, a.y); maxY = Math.max(maxY, a.y);
      }
    }
    out.push({ piece, box: { minX, maxX, minY, maxY }, pts, bounds: measured ? polygonBoundsPx(pts) : null, measured: measured && pts.length > 0 });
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
    if (baseExtentPx > 0) {
      if (segmentNearBox(a, b, p.box, baseExtentPx + 2.0)) out.push(p.piece);
    } else if (!segmentMissesPolygonPx(a, b, p.pts, p.bounds)) {
      out.push(p.piece);
    }
  }
  return out;
}
