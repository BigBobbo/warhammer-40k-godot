// MissionManager objective-range geometry (autoloads/MissionManager.gd:475-620). Spec §4.9.

import { baseRadiusPx, boundablePx, prepModel, segmentRejectReachPx } from './bases.ts';
import type { GeomModel } from './bases.ts';
import { isPointInPolygonPx } from './godot2d.ts';
import { edgeToPointDistancePx } from './measure.ts';
import type { Edition } from './measure.ts';
import { baseOverlapsPolygonPx, baseWithinOfPolygonPx, pmHitsPolygonEdgesPx, pointToLineDistancePx } from './polygon.ts';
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
  // Perf (not in Godot): per features array, per objective CONTENT (callers build a fresh Objective per
  // call): the lookup reads only the pieces and the objective's position and source_pieces. The pieces
  // array and its pieces are never written while in use (terrain changes replace them). The answer is
  // shared: callers only read it. W40K_OBJ_GEOM_CHECK=1 recomputes on every hit. The objective's source_pieces
  // are compared as strings, as the lookup reads them (String(pieceId)).
  const px = obj.position.x;
  const py = obj.position.y;
  const sp = obj.source_pieces;
  let memo = HOST_MEMO.get(features);
  if (memo === undefined || memo.n !== features.length) HOST_MEMO.set(features, (memo = { n: features.length, entries: [] }));
  for (const e of memo.entries) {
    if (Object.is(e.x, px) && Object.is(e.y, py) && sameSp(e.sp, sp)) {
      if (OBJ_GEOM_CHECK && !sameRefs(e.hosts, objectiveHostAreasUncached(obj, features))) throw new Error(`W40K_OBJ_GEOM_CHECK: cached host areas differ at (${px}, ${py})`);
      return e.hosts;
    }
  }
  const out = objectiveHostAreasUncached(obj, features);
  // A handful of objectives per game: a short list, compared by numbers (no key strings).
  if (memo.entries.length < 64) memo.entries.push({ x: px, y: py, sp: sp === undefined ? undefined : sp.map((x) => String(x)), hosts: out });
  return out;
}

const OBJ_GEOM_CHECK = typeof process !== 'undefined' && process.env?.W40K_OBJ_GEOM_CHECK === '1';
interface HostEntry { x: number; y: number; sp: string[] | undefined; hosts: TerrainPiece[] }
const HOST_MEMO = new WeakMap<readonly TerrainPiece[], { n: number; entries: HostEntry[] }>();

function sameSp(a: readonly string[] | undefined, b: readonly unknown[] | undefined): boolean {
  if (a === undefined || b === undefined) return a === b;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== String(b[i])) return false;
  return true;
}

function sameRefs(a: readonly unknown[], b: readonly unknown[]): boolean {
  return a.length === b.length && a.every((x, i) => x === b[i]);
}

function objectiveHostAreasUncached(obj: Objective, features: readonly TerrainPiece[]): TerrainPiece[] {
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

/**
 * MissionManager._model_distance_to_polygon_px. Perf (not in Godot): the edge distances first, then the
 * overlap test without the edge-hit scan when every edge is beyond the base's reach (no edge can touch the
 * base: bases.ts segmentRejectReachPx), which leaves the centre-in-polygon test. Same answer as
 * modelDistanceToPolygonPxReference; W40K_OBJ_GEOM_CHECK=1 compares the two on every call.
 */
function modelDistanceToPolygonPx(m: GeomModel, poly: readonly V[]): number {
  if (poly.length < 3) return Infinity;
  if (m.position === null || m.position === undefined) return modelDistanceToPolygonPxReference(m, poly);
  const pos = toPx(m.position);
  let best = Infinity; // minf, as Godot (adopts a NaN edge distance)
  let minD = Infinity; // the true minimum for the reject; a NaN disables it
  let rejectable = boundablePx(pos);
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const d = pointToLineDistancePx(pos, a, poly[(i + 1) % poly.length]);
    best = minf(best, d);
    if (Number.isNaN(d) || !boundablePx(a)) rejectable = false;
    else if (d < minD) minD = d;
  }
  let overlaps: boolean;
  if (isPointInPolygonPx(pos, poly)) overlaps = true;
  else {
    const pm = prepModel(m);
    const reach = segmentRejectReachPx(pm.shape, pm.pos);
    overlaps = rejectable && minD > reach ? false : pmHitsPolygonEdgesPx(pm, poly);
  }
  const out = overlaps ? 0.0 : maxf(0.0, best - baseRadiusPx(gdInt(m.base_mm ?? 32)));
  if (OBJ_GEOM_CHECK) {
    const ref = modelDistanceToPolygonPxReference(m, poly);
    if (!Object.is(ref, out)) throw new Error(`W40K_OBJ_GEOM_CHECK: model distance to polygon ${out} vs reference ${ref}`);
  }
  return out;
}

/** MissionManager._model_distance_to_polygon_px as Godot orders it (circle-radius approximation; INF for < 3 vertices). */
export function modelDistanceToPolygonPxReference(m: GeomModel, poly: readonly V[]): number {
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
