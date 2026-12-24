// MissionManager objective-range geometry (autoloads/MissionManager.gd:475-620). Spec §4.9.

import { baseRadiusPx } from './bases.ts';
import type { GeomModel } from './bases.ts';
import { isPointInPolygonPx } from './godot2d.ts';
import { edgeToPointDistancePx } from './measure.ts';
import type { Edition } from './measure.ts';
import { baseOverlapsPolygonPx, baseWithinOfPolygonPx, pointToLineDistancePx } from './polygon.ts';
import type { TerrainPiece } from './terrain.ts';
import { gdInt, maxf, minf, polyToPx, toPx } from './f32.ts';
import type { Point, V } from './f32.ts';

/** 3" + the 20 mm radius of a 40 mm marker, measured from the marker centre to the base edge. */
export const OBJECTIVE_CONTROL_RADIUS_INCHES = 3.78740157;
export const OBJECTIVE_MARKER_RADIUS_INCHES = 0.78740157;

export interface Objective {
  id: string;
  /** inches */
  position: Point;
  radius_mm?: number;
  zone?: string;
  /** layout terrain-area ids hosting the objective (11e 14.01) */
  source_pieces?: string[];
}

/**
 * MissionManager._objective_host_areas_for_edition: the `source_pieces` that are
 * area-class pieces; none -> the piece area_at(marker) finds (any class, §3.10). 10e -> [].
 */
export function objectiveHostAreas(obj: Objective, features: readonly TerrainPiece[], edition: Edition = 11): TerrainPiece[] {
  if (edition < 11) return [];
  const areas: TerrainPiece[] = [];
  for (const pieceId of obj.source_pieces ?? []) {
    for (const piece of features) {
      if (String(piece.id ?? '') === String(pieceId) && String(piece.piece_class ?? '') === 'area') {
        areas.push(piece);
        break;
      }
    }
  }
  if (areas.length === 0) {
    const p = toPx(obj.position);
    for (const piece of features) {
      const poly = polyToPx(piece.polygon ?? []);
      if (poly.length >= 3 && isPointInPolygonPx(p, poly)) {
        areas.push(piece);
        break;
      }
    }
  }
  return areas;
}

/** MissionManager.model_in_objective_range: base overlaps a host area, else edge within 3.787" of the marker centre. */
export function inObjectiveRange(m: GeomModel, obj: Objective, features: readonly TerrainPiece[], edition: Edition = 11): boolean {
  const hosts = objectiveHostAreas(obj, features, edition);
  if (hosts.length > 0) return hosts.some((h) => baseOverlapsPolygonPx(m, polyToPx(h.polygon ?? [])));
  return edgeToPointDistancePx(m, toPx(obj.position)) <= OBJECTIVE_CONTROL_RADIUS_INCHES * 40;
}

/** MissionManager.model_within_inches_of_objective. */
export function withinOfObjective(m: GeomModel, obj: Objective, inches: number, features: readonly TerrainPiece[], edition: Edition = 11): boolean {
  const hosts = objectiveHostAreas(obj, features, edition);
  const marginPx = inches * 40;
  if (hosts.length > 0) return hosts.some((h) => baseWithinOfPolygonPx(m, polyToPx(h.polygon ?? []), marginPx));
  return edgeToPointDistancePx(m, toPx(obj.position)) <= marginPx + OBJECTIVE_MARKER_RADIUS_INCHES * 40;
}

/** MissionManager._model_distance_to_polygon_px (circle-radius approximation; INF for < 3 vertices). */
function modelDistanceToPolygonPx(m: GeomModel, poly: readonly V[]): number {
  if (poly.length < 3) return Infinity;
  if (baseOverlapsPolygonPx(m, poly)) return 0.0;
  if (m.position === null) return Infinity;
  const pos = m.position === undefined ? { x: 0, y: 0 } : toPx(m.position);
  const r = baseRadiusPx(gdInt(m.base_mm ?? 32));
  // minf / maxf (not GDScript min / max): a NaN edge distance is ADOPTED by minf here.
  let best = Infinity;
  for (let i = 0; i < poly.length; i++) best = minf(best, pointToLineDistancePx(pos, poly[i], poly[(i + 1) % poly.length]));
  return maxf(0.0, best - r);
}

function distanceToObjectivePx(m: GeomModel, obj: Objective, hosts: readonly TerrainPiece[]): number {
  return distanceToObjectivePxHosts(m, toPx(obj.position), hosts.map((h) => polyToPx(h.polygon ?? [])));
}

// The host-area forms (perf, not in Godot): the same arithmetic over host polygons already in px
// (objectiveHostAreas's pieces, polyToPx'd), so a caller holding them per objective
// (missions/objectiveRange.ts objectiveHostAreas11e) does not look them up per model.

/** distanceToObjectivePx over host polygons in px; objPx = toPx(obj.position). */
export function distanceToObjectivePxHosts(m: GeomModel, objPx: V, hostPolys: readonly (readonly V[])[]): number {
  if (hostPolys.length > 0) {
    let best = Infinity;
    for (const poly of hostPolys) best = minf(best, modelDistanceToPolygonPx(m, poly));
    return best;
  }
  return maxf(0.0, edgeToPointDistancePx(m, objPx) - OBJECTIVE_MARKER_RADIUS_INCHES * 40);
}

/** withinOfObjective over host polygons in px. */
export function withinOfObjectiveHosts(m: GeomModel, objPx: V, inches: number, hostPolys: readonly (readonly V[])[]): boolean {
  const marginPx = inches * 40;
  if (hostPolys.length > 0) return hostPolys.some((poly) => baseWithinOfPolygonPx(m, poly, marginPx));
  return edgeToPointDistancePx(m, objPx) <= marginPx + OBJECTIVE_MARKER_RADIUS_INCHES * 40;
}

/** gapToObjectiveRangePx over host polygons in px. */
export function gapToObjectiveRangePxHosts(m: GeomModel, objPx: V, hostPolys: readonly (readonly V[])[]): number {
  const d = distanceToObjectivePxHosts(m, objPx, hostPolys);
  if (hostPolys.length > 0) return d;
  return maxf(0.0, d - 3.0 * 40);
}

/** MissionManager.model_distance_to_objective_px / 40: base edge to host area, or to the marker edge. */
export function distanceToObjective(m: GeomModel, obj: Objective, features: readonly TerrainPiece[], edition: Edition = 11): number {
  return distanceToObjectivePx(m, obj, objectiveHostAreas(obj, features, edition)) / 40;
}

/**
 * MissionManager.model_distance_to_objective_px itself, in px (no /40 then *40
 * round trip, which is off by an ulp on some inputs).
 */
export function distanceToObjectivePxOf(m: GeomModel, obj: Objective, features: readonly TerrainPiece[], edition: Edition = 11): number {
  return distanceToObjectivePx(m, obj, objectiveHostAreas(obj, features, edition));
}

/**
 * MissionManager.model_gap_to_objective_range_px itself, in px (no /40 then *40
 * round trip, which is off by an ulp on some inputs; golden
 * test/objective-gap-goldens.test.ts).
 */
export function gapToObjectiveRangePx(m: GeomModel, obj: Objective, features: readonly TerrainPiece[], edition: Edition = 11): number {
  const hosts = objectiveHostAreas(obj, features, edition);
  const d = distanceToObjectivePx(m, obj, hosts);
  if (hosts.length > 0) return d;
  return maxf(0.0, d - 3.0 * 40);
}

/** MissionManager.model_gap_to_objective_range_px / 40: 0 exactly when inObjectiveRange is true. */
export function gapToObjectiveRange(m: GeomModel, obj: Objective, features: readonly TerrainPiece[], edition: Edition = 11): number {
  const hosts = objectiveHostAreas(obj, features, edition);
  const d = distanceToObjectivePx(m, obj, hosts);
  if (hosts.length > 0) return d / 40;
  return maxf(0.0, d - 3.0 * 40) / 40;
}
