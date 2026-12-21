// Measurement.gd distances, model-pair tests, board edge, nearest free spot. Spec §4.1, §4.3.
// Public functions take/return inches; kernels (…Px) take Godot px.

import {
  baseExtentPx,
  baseRadiusPx,
  closestEdgePointPx,
  edgePointPx,
  makeShape,
  mmToPx,
  prepModel,
  shapeBounds,
  shapeContainsPx,
  shapeHitsSegmentPx,
  shapesOverlapPx,
} from './bases.ts';
import type { GeomModel, PxModel, Shape } from './bases.ts';
import { add, dist, distSq, maxf, mulS, TAU, toIn, toPx, vec } from './f32.ts';
import type { Point, V } from './f32.ts';

/** Measurement.DISTANCE_TOLERANCE_INCHES */
export const DISTANCE_TOLERANCE_INCHES = 0.05;

export interface Board {
  /** inches; Godot default 44 x 60 */
  width: number;
  height: number;
}

export const DEFAULT_BOARD: Board = Object.freeze({ width: 44, height: 60 }) as Board;

/** Rules edition (the web app is 11e only; 10 is kept where Godot goldens exercise it). */
export type Edition = number;

export function engagementRangeInches(edition: Edition = 11): number {
  return edition >= 11 ? 2.0 : 1.0;
}
export const ENGAGEMENT_RANGE_VERTICAL_INCHES = 5.0;
export const BARRICADE_ENGAGEMENT_RANGE_INCHES = 2.0;

// ── plain distances ──────────────────────────────────────────────────────

/** Measurement.distance_inches: float32 Vector2.distance_to, then / 40. */
export function distance(a: Point, b: Point): number {
  return dist(toPx(a), toPx(b)) / 40;
}

/** Vector2.distance_squared_to in px² (float32). */
export function distanceSquaredPx(a: Point, b: Point): number {
  return distSq(toPx(a), toPx(b));
}

/** Measurement.distance_polyline_inches: float32 segment lengths summed in double; null entries skipped. */
export function polylineLength(points: ReadonlyArray<Point | null | undefined>): number {
  if (points.length < 2) return 0;
  let total = 0;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1];
    const b = points[i];
    if (a && b) total += dist(toPx(a), toPx(b));
  }
  return total / 40;
}

// ── base shape queries (inches) ──────────────────────────────────────────

export function baseShape(m: GeomModel): Shape {
  return makeShape(m);
}

/** Local unrotated AABB of the base in inches: {x, y, w, h} (Godot Rect2 / 40). */
export function baseBounds(m: GeomModel): { x: number; y: number; w: number; h: number } {
  const b = shapeBounds(makeShape(m));
  return { x: b[0] / 40, y: b[1] / 40, w: b[2] / 40, h: b[3] / 40 };
}

/** Measurement.base_extent_px / 40. */
export function baseExtentIn(m: GeomModel): number {
  return baseExtentPx(makeShape(m)) / 40;
}

export function shapeContains(m: GeomModel, point: Point): boolean {
  const pm = prepModel(m);
  return shapeContainsPx(pm.shape, toPx(point), pm.pos, pm.rot);
}

export function closestEdgePoint(m: GeomModel, point: Point): Point {
  const pm = prepModel(m);
  return toIn(closestEdgePointPx(pm.shape, toPx(point), pm.pos, pm.rot));
}

/** BaseShape.get_edge_point (TransportManager disembark sampling). */
export function edgePoint(m: GeomModel, from: Point, to: Point): Point {
  const pm = prepModel(m);
  return toIn(edgePointPx(pm.shape, toPx(from), toPx(to), pm.pos, pm.rot));
}

// ── model to point / model ───────────────────────────────────────────────

export function edgeToPointDistancePx(m: GeomModel, point: V): number {
  const pm = prepModel(m);
  return dist(closestEdgePointPx(pm.shape, point, pm.pos, pm.rot), point);
}

/** Measurement.model_edge_to_point_distance_px / 40. A point inside the base still measures to the edge. */
export function edgeToPointDistance(m: GeomModel, point: Point): number {
  return edgeToPointDistancePx(m, toPx(point)) / 40;
}

export function modelDistancePxPrepared(m1: PxModel, m2: PxModel): number {
  let e1 = closestEdgePointPx(m1.shape, m2.pos, m1.pos, m1.rot);
  let e2 = closestEdgePointPx(m2.shape, e1, m2.pos, m2.rot);
  for (let i = 0; i < 4; i++) {
    const n1 = closestEdgePointPx(m1.shape, e2, m1.pos, m1.rot);
    const n2 = closestEdgePointPx(m2.shape, n1, m2.pos, m2.rot);
    if (dist(n1, e1) < 0.1 && dist(n2, e2) < 0.1) {
      e1 = n1;
      e2 = n2;
      break;
    }
    e1 = n1;
    e2 = n2;
  }
  return dist(e1, e2);
}

/** Measurement.model_to_model_distance_px (approximate, asymmetric for non-circles; spec §3.5). */
export function modelDistancePx(m1: GeomModel, m2: GeomModel): number {
  return modelDistancePxPrepared(prepModel(m1), prepModel(m2));
}

/** Measurement.model_to_model_distance_inches: edge-to-edge distance in inches. */
export function modelDistance(m1: GeomModel, m2: GeomModel): number {
  return modelDistancePx(m1, m2) / 40;
}

/** Measurement.model_vertical_distance_inches (key `elevation`). */
export function verticalDistance(m1: GeomModel, m2: GeomModel): number {
  return Math.abs((m1.elevation ?? 0.0) - (m2.elevation ?? 0.0));
}

/** Measurement.is_within_coherency: <= 2.05" horizontal and <= 5.05" vertical. */
export function isWithinCoherency(m1: GeomModel, m2: GeomModel): boolean {
  if (modelDistance(m1, m2) > 2.0 + DISTANCE_TOLERANCE_INCHES) return false;
  return verticalDistance(m1, m2) <= 5.0 + DISTANCE_TOLERANCE_INCHES;
}

/** Measurement.is_in_engagement_range_shape_aware. erIn < 0 -> edition default. No horizontal tolerance. */
export function inEngagementRange(m1: GeomModel, m2: GeomModel, erIn = -1.0, edition: Edition = 11): boolean {
  const er = erIn < 0.0 ? engagementRangeInches(edition) : erIn;
  if (modelDistancePx(m1, m2) > er * 40) return false;
  return verticalDistance(m1, m2) <= ENGAGEMENT_RANGE_VERTICAL_INCHES;
}

/** Measurement.models_overlap: m1's overlaps_with (asymmetric for mixed shapes). */
export function modelsOverlap(m1: GeomModel, m2: GeomModel): boolean {
  const a = prepModel(m1);
  const b = prepModel(m2);
  return shapesOverlapPx(a.shape, a.pos, a.rot, b.shape, b.pos, b.rot);
}

function overlapsAnyPrepared(me: PxModel, others: PxModel[]): boolean {
  for (const o of others) {
    if (shapesOverlapPx(me.shape, me.pos, me.rot, o.shape, o.pos, o.rot)) return true;
  }
  return false;
}

/** Measurement.model_overlaps_any (null entries skipped). */
export function overlapsAny(m: GeomModel, others: ReadonlyArray<GeomModel | null | undefined>): boolean {
  return overlapsAnyPrepared(prepModel(m), others.filter((o): o is GeomModel => !!o).map(prepModel));
}

/**
 * Measurement.find_nearest_non_overlapping_position: ideal if clear, else rings of
 * radius step*ring (step = max(r/4, 4 mm)), max(12, ring*8) points each; the first
 * ring with a clear point returns its nearest (first in angle order on ties).
 */
export function nearestFreeSpot(
  m: GeomModel,
  ideal: Point,
  occupied: ReadonlyArray<GeomModel | null | undefined>,
  maxRings = 48,
): Point {
  const idealPx = toPx(ideal);
  const me = prepModel(m);
  me.pos = idealPx;
  const occ = occupied.filter((o): o is GeomModel => !!o).map(prepModel);
  if (!overlapsAnyPrepared(me, occ)) return ideal;
  const myRadius = baseRadiusPx(m.base_mm ?? 32);
  const step = maxf(myRadius * 0.25, mmToPx(4.0));
  for (let ring = 1; ring <= maxRings; ring++) {
    const radius = step * ring;
    const points = Math.max(12, ring * 8);
    let best: V | null = null;
    let bestDist = Infinity;
    for (let p = 0; p < points; p++) {
      const angle = (TAU * p) / points;
      const cand = add(idealPx, mulS(vec(Math.cos(angle), Math.sin(angle)), radius));
      me.pos = cand;
      if (!overlapsAnyPrepared(me, occ)) {
        const d = distSq(idealPx, cand);
        if (d < bestDist) {
          bestDist = d;
          best = cand;
        }
      }
    }
    if (best !== null) return toIn(best);
  }
  return ideal;
}

export interface Wall {
  id?: string;
  start: Point;
  end: Point;
  blocks_los?: boolean;
  blocks_movement?: Record<string, boolean>;
}

/** Measurement.model_overlaps_wall: BaseShape.overlaps_with_segment against one wall segment. */
export function overlapsWall(m: GeomModel, wall: Wall): boolean {
  const pm = prepModel(m);
  return shapeHitsSegmentPx(pm.shape, pm.pos, pm.rot, toPx(wall.start), toPx(wall.end));
}

/**
 * Measurement.model_outside_board(pos, model): the UNROTATED local AABB at `pos`
 * against [0, W] x [0, H] (touching the edge is inside; rotation ignored, spec §3.7).
 */
export function outsideBoard(pos: Point, m: GeomModel, board: Board = DEFAULT_BOARD): boolean {
  const wPx = board.width * 40;
  const hPx = board.height * 40;
  if (wPx <= 0.0 || hPx <= 0.0) return false;
  const p = toPx(pos);
  const b = shapeBounds(makeShape(m));
  const minX = b[0] + p.x;
  const minY = b[1] + p.y;
  const maxX = minX + b[2];
  const maxY = minY + b[3];
  if (minX < 0.0 || minY < 0.0) return true;
  if (maxX > wPx) return true;
  if (maxY > hPx) return true;
  return false;
}

