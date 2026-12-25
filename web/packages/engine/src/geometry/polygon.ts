// Measurement.gd polygon helpers. Spec §4.4.

import { isPointInPolygonPx } from './godot2d.ts';
import { baseRadiusPx, makeShape, modelPosPx, prepModel, shapeBounds, shapeHitsSegmentPx, toWorld } from './bases.ts';
import type { GeomModel, PxModel } from './bases.ts';
import { add, dist, dot, gdInt, gdMax, gdMin, length, mulS, polyToPx, sub, TAU, toPx, vec } from './f32.ts';
import type { Point, V } from './f32.ts';

/** Optional debug logger (Godot prints these lines; the engine injects a logger). */
export type GeomLog = (msg: string) => void;

/**
 * Measurement.point_to_line_distance: length in float32, t = dot / (len*len) in
 * DOUBLE, projection in float32.
 */
export function pointToLineDistancePx(p: V, a: V, b: V): number {
  const lineVec = sub(b, a);
  const pointVec = sub(p, a);
  const lineLen = length(lineVec);
  if (lineLen === 0) return length(pointVec);
  // GDScript max(0, min(1, x)): a NaN x (float32 overflow) clamps to 1, not NaN.
  const t = gdMax(0, gdMin(1, dot(pointVec, lineVec) / (lineLen * lineLen)));
  return dist(p, add(a, mulS(lineVec, t)));
}

export function pointSegmentDistance(p: Point, a: Point, b: Point): number {
  return pointToLineDistancePx(toPx(p), toPx(a), toPx(b)) / 40;
}

/** Measurement.circle_wholly_in_polygon: centre inside and every edge >= r away (tangent = inside). */
export function circleWhollyInPolygonPx(c: V, r: number, poly: readonly V[]): boolean {
  if (!isPointInPolygonPx(c, poly)) return false;
  for (let i = 0; i < poly.length; i++) {
    if (pointToLineDistancePx(c, poly[i], poly[(i + 1) % poly.length]) < r) return false;
  }
  return true;
}

export function circleWhollyInPolygon(center: Point, radiusIn: number, poly: readonly Point[]): boolean {
  return circleWhollyInPolygonPx(toPx(center), radiusIn * 40, polyToPx(poly));
}

/**
 * Measurement.shape_wholly_in_polygon(center, model, rotation, polygon). Circle exact;
 * oval 16 perimeter samples; rect 4 corners. Uses `rotation`, not model.rotation.
 */
export function whollyWithinPx(center: V, m: GeomModel, rotation: number, poly: readonly V[], log?: GeomLog): boolean {
  const shape = makeShape(m);
  if (shape.type === 'circular') return circleWhollyInPolygonPx(center, shape.radius, poly);
  const samples: V[] = [];
  if (shape.type === 'oval') {
    for (let i = 0; i < 16; i++) {
      const angle = (i * TAU) / 16;
      samples.push(vec(shape.a * Math.cos(angle), shape.b * Math.sin(angle)));
    }
  } else {
    const b = shapeBounds(shape);
    const hw = b[2] / 2.0;
    const hh = b[3] / 2.0;
    samples.push(vec(-hw, -hh), vec(hw, -hh), vec(hw, hh), vec(-hw, hh));
  }
  if (log) log(`=== DEBUG: Zone Validation for ${shape.type} === center=(${center.x}, ${center.y}) rotation=${rotation}`);
  for (let i = 0; i < samples.length; i++) {
    const world = toWorld(samples[i], center, rotation);
    if (!isPointInPolygonPx(world, poly)) {
      if (log) log(`Point ${i}: world=(${world.x}, ${world.y}) in_polygon=false`);
      if (log) log('FAILED: Point outside polygon');
      return false;
    }
  }
  if (log) log(`SUCCESS: All ${samples.length} points in polygon`);
  return true;
}

/** Is the base (at `center`, `rotation`) wholly within the polygon? */
export function whollyWithin(center: Point, m: GeomModel, rotation: number, poly: readonly Point[], log?: GeomLog): boolean {
  return whollyWithinPx(toPx(center), m, rotation, polyToPx(poly), log);
}

/** Measurement.model_overlaps_polygon on a prepared model: centre inside, or the base hits an edge. */
export function pmOverlapsPolygonPx(pm: PxModel, poly: readonly V[]): boolean {
  if (poly.length < 3) return false;
  if (isPointInPolygonPx(pm.pos, poly)) return true;
  return pmHitsPolygonEdgesPx(pm, poly);
}

/** pmOverlapsPolygonPx's edge part: the base hits some edge (edge order). */
export function pmHitsPolygonEdgesPx(pm: PxModel, poly: readonly V[]): boolean {
  for (let i = 0; i < poly.length; i++) {
    if (shapeHitsSegmentPx(pm.shape, pm.pos, pm.rot, poly[i], poly[(i + 1) % poly.length])) return true;
  }
  return false;
}

/** Measurement.model_overlaps_polygon: any part of the base on the polygon. */
export function baseOverlapsPolygonPx(m: GeomModel, poly: readonly V[]): boolean {
  if (poly.length < 3) return false;
  return pmOverlapsPolygonPx(prepModel(m), poly);
}

export function baseOverlapsPolygon(m: GeomModel, poly: readonly Point[]): boolean {
  return baseOverlapsPolygonPx(m, polyToPx(poly));
}

/**
 * Min centre-to-edge distance of the polygon outline, px. GDScript `best = min(best, d)`
 * (Measurement.model_within_px_of_polygon) and `if d < best` (DeploymentPhase): a NaN
 * edge distance is skipped. (MissionManager uses minf instead: objectives.ts.)
 */
export function minEdgeDistancePx(p: V, poly: readonly V[]): number {
  let best = Infinity;
  for (let i = 0; i < poly.length; i++) {
    best = gdMin(best, pointToLineDistancePx(p, poly[i], poly[(i + 1) % poly.length]));
  }
  return best;
}

/**
 * Measurement.model_within_px_of_polygon: shape-aware overlap, else the circular
 * base_mm radius (every shape) against `margin`.
 */
export function baseWithinOfPolygonPx(m: GeomModel, poly: readonly V[], marginPx: number): boolean {
  if (poly.length < 3) return false;
  if (baseOverlapsPolygonPx(m, poly)) return true;
  const pos = modelPosPx(m);
  const r = baseRadiusPx(gdInt(m.base_mm ?? 32));
  return minEdgeDistancePx(pos, poly) - r <= marginPx;
}

export function baseWithinOfPolygon(m: GeomModel, poly: readonly Point[], marginIn: number): boolean {
  return baseWithinOfPolygonPx(m, polyToPx(poly), marginIn * 40);
}
