// Objective-range predicates over the Godot state shapes (autoloads/
// MissionManager.gd:475-649): which terrain areas host an objective (11e 14.01),
// "is this model within range of this objective" (the one predicate objective
// control, sticky locks and nearest-objective lookups share), the wider
// "within N inches" test, and the base-edge distances. The geometry itself is
// src/geometry/objectives.ts (bit-exact against Godot's Measurement); this
// module adapts Godot's px dicts to it and hoists the host-area lookup the way
// Godot does (once per objective, not per model).

import { OBJECTIVE_CONTROL_RADIUS_INCHES, distanceToObjectivePxOf, gapToObjectiveRangePx, objectiveHostAreas, withinOfObjective } from '../geometry/objectives.ts';
import type { Objective } from '../geometry/objectives.ts';
import type { TerrainPiece } from '../geometry/terrain.ts';
import { edgeToPointDistancePx } from '../geometry/measure.ts';
import { baseOverlapsPolygonPx } from '../geometry/polygon.ts';
import { polyToPx } from '../compat/f32.ts';
import type { V } from '../compat/f32.ts';
import { SHARED_TERRAIN_PIECES, geomModel, get, gdStr, posPx, pxToInPoint } from './util.ts';
import type { Dict } from './util.ts';

/** MissionManager.gd:524 — 3" + the 20 mm radius of a 40 mm marker, in px. */
export const CONTROL_RADIUS_PX = OBJECTIVE_CONTROL_RADIUS_INCHES * 40;

/** A state objective dict (px position, Vector2 or {x, y}) -> the geometry Objective (inches). Godot reads `objective.position` (no default) in the hosts lookup and `.get("position", Vector2.ZERO)` in range checks. */
export function geomObjective(objective: Dict): Objective {
  const p = posPx(get(objective, 'position', null)) ?? { x: 0, y: 0 };
  const out: Objective = { id: gdStr(get(objective, 'id', '')), position: pxToInPoint(p) };
  const sp = get<unknown>(objective, 'source_pieces', undefined);
  if (Array.isArray(sp)) out.source_pieces = sp.map((s) => gdStr(s));
  return out;
}

/** The marker centre as Godot's float32 Vector2 (px). */
export function objectivePosPx(objective: Dict): V {
  return posPx(get(objective, 'position', null)) ?? { x: 0, y: 0 };
}

/** A host area hoisted for a model loop: its px polygon. */
export interface HostArea {
  piece: TerrainPiece;
  poly: V[];
}

/**
 * MissionManager._objective_host_areas_for_edition (edition 11 only, plan
 * §10.1): the `source_pieces` that are area-class pieces, else the first piece
 * whose polygon contains the marker (TerrainManager.area_at).
 */
export function objectiveHostAreas11e(objective: Dict, features: readonly TerrainPiece[]): HostArea[] {
  // the shared pieces of a pipeline state (util.ts stateTerrainPieces) are a new array whenever the
  // terrain may have changed; an objective dict is replaced (never written in place) by a board write
  const byObj = HOSTS.get(features);
  const hit = byObj?.get(objective);
  if (hit !== undefined) return hit;
  const hosts = objectiveHostAreas(geomObjective(objective), features, 11).map((piece) => ({ piece, poly: polyToPx(piece.polygon ?? []) }));
  if (SHARED_TERRAIN_PIECES.has(features)) {
    if (byObj === undefined) HOSTS.set(features, new WeakMap([[objective, hosts]]));
    else byObj.set(objective, hosts);
  }
  return hosts;
}
/** Host areas per shared pieces array, per objective dict (only for util.ts's shared pieces). */
const HOSTS = new WeakMap<readonly TerrainPiece[], WeakMap<object, HostArea[]>>();

/**
 * MissionManager._model_in_objective_range(model, objective, host_areas):
 * any part of the base overlapping a host area; on open ground (no host areas)
 * the base edge within 3.787" of the marker centre.
 */
export function modelInRangeOfHosts(model: Dict, objPx: V, hosts: readonly HostArea[]): boolean {
  const gm = geomModel(model);
  if (hosts.length > 0) {
    for (const h of hosts) if (baseOverlapsPolygonPx(gm, h.poly)) return true;
    return false;
  }
  return edgeToPointDistancePx(gm, objPx) <= CONTROL_RADIUS_PX;
}

/** MissionManager.model_in_objective_range (11e). */
export function modelInObjectiveRange(model: Dict, objective: Dict, features: readonly TerrainPiece[]): boolean {
  return modelInRangeOfHosts(model, objectivePosPx(objective), objectiveHostAreas11e(objective, features));
}

/** MissionManager.model_within_inches_of_objective (11e). */
export function modelWithinInchesOfObjective(model: Dict, objective: Dict, inches: number, features: readonly TerrainPiece[]): boolean {
  return withinOfObjective(geomModel(model), geomObjective(objective), inches, features, 11);
}

// Both computed in px end to end, as Godot does: the earlier inches * 40 (a /40
// then *40 round trip) was an ulp off Godot on ~11% of bundle pairs
// (test/objective-gap-goldens.test.ts, 40k/tools/parity/export_objective_gap_goldens.gd).

/** MissionManager.model_distance_to_objective_px (11e). */
export function modelDistanceToObjectivePx(model: Dict, objective: Dict, features: readonly TerrainPiece[]): number {
  return distanceToObjectivePxOf(geomModel(model), geomObjective(objective), features, 11);
}

/** MissionManager.model_gap_to_objective_range_px (11e). */
export function modelGapToObjectiveRangePx(model: Dict, objective: Dict, features: readonly TerrainPiece[]): number {
  return gapToObjectiveRangePx(geomModel(model), geomObjective(objective), features, 11);
}

/** Measurement.model_edge_to_point_distance_px for a state model and a px point. */
export function modelEdgeToPointPx(model: Dict, pointPx: V): number {
  return edgeToPointDistancePx(geomModel(model), pointPx);
}
