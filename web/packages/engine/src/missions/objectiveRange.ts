// Objective-range predicates over the Godot state shapes (autoloads/
// MissionManager.gd:475-649): which terrain areas host an objective (11e 14.01),
// "is this model within range of this objective" (the one predicate objective
// control, sticky locks and nearest-objective lookups share), the wider
// "within N inches" test, and the base-edge distances. The geometry itself is
// src/geometry/objectives.ts (bit-exact against Godot's Measurement); this
// module adapts Godot's px dicts to it and hoists the host-area lookup the way
// Godot does (once per objective, not per model).

import { OBJECTIVE_CONTROL_RADIUS_INCHES, distanceToObjectivePxHosts, gapToObjectiveRangePxHosts, objectiveHostAreas, withinOfObjectiveHosts } from '../geometry/objectives.ts';
import type { Objective } from '../geometry/objectives.ts';
import type { TerrainPiece } from '../geometry/terrain.ts';
import { edgeToPointDistancePx } from '../geometry/measure.ts';
import { baseOverlapsPolygonPx } from '../geometry/polygon.ts';
import { polyToPx } from '../compat/f32.ts';
import { toPx } from '../geometry/f32.ts';
import type { V } from '../compat/f32.ts';
import { geomModel, get, gdStr, posPx, pxToInPoint } from './util.ts';
import { ownedFreezeEnabled } from '../core/diff.ts';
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
  // Cached per features array, per objective dict. The lookup reads only the features and the
  // objective's id, position and source_pieces; a hit re-checks those (and the features' length),
  // so the answer is exact for any caller, whether the pieces are shared (util.ts stateTerrainPieces,
  // per terrain version) or a caller's own (the AI's memoized pieces). Callers never write into the
  // returned areas (frozen under W40K_OWNED_FREEZE=1). From AI3's engineMissions memo (926ea1ab1).
  const p = objectivePosPx(objective);
  const id = objective.id;
  const raw = get<unknown>(objective, 'source_pieces', undefined);
  const sp = Array.isArray(raw) ? raw : null;
  let byObj = HOSTS.get(features);
  const hit = byObj?.get(objective);
  if (hit !== undefined && hit.n === features.length && Object.is(hit.id, id) && Object.is(hit.x, p.x) && Object.is(hit.y, p.y) && sameItems(hit.sp, sp)) return hit.hosts;
  const hosts = objectiveHostAreas(geomObjective(objective), features, 11).map((piece) => ({ piece, poly: polyToPx(piece.polygon ?? []) }));
  if (ownedFreezeEnabled()) {
    for (const h of hosts) Object.freeze(h.poly);
    Object.freeze(hosts);
  }
  if (byObj === undefined) {
    byObj = new WeakMap();
    HOSTS.set(features, byObj);
  }
  byObj.set(objective, { n: features.length, id, x: p.x, y: p.y, sp: sp === null ? null : sp.slice(), hosts });
  return hosts;
}
interface HostMemo {
  n: number;
  id: unknown;
  x: number;
  y: number;
  sp: unknown[] | null;
  hosts: HostArea[];
}
/** Host areas per features array, per objective dict (objectiveHostAreas11e). */
const HOSTS = new WeakMap<readonly TerrainPiece[], WeakMap<object, HostMemo>>();
function sameItems(a: readonly unknown[] | null, b: readonly unknown[] | null): boolean {
  if (a === null || b === null) return a === b;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (!Object.is(a[i], b[i])) return false;
  return true;
}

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
  // = withinOfObjective(geomModel(model), geomObjective(objective), inches, features, 11) over the cached host areas
  return withinOfObjectiveHosts(geomModel(model), geomObjectivePx(objective), inches, hostPolys(objective, features));
}

/** The marker centre as geometry/objectives.ts reads it (toPx of geomObjective's inches: Godot's px -> in -> px path). */
function geomObjectivePx(objective: Dict): V {
  return toPx(geomObjective(objective).position);
}

/** The objective's host polygons (px), from the objectiveHostAreas11e cache. */
function hostPolys(objective: Dict, features: readonly TerrainPiece[]): V[][] {
  return objectiveHostAreas11e(objective, features).map((h) => h.poly);
}

// Both computed in px end to end, as Godot does: the earlier inches * 40 (a /40
// then *40 round trip) was an ulp off Godot on ~11% of bundle pairs
// (test/objective-gap-goldens.test.ts, 40k/tools/parity/export_objective_gap_goldens.gd).

/** MissionManager.model_distance_to_objective_px (11e). */
export function modelDistanceToObjectivePx(model: Dict, objective: Dict, features: readonly TerrainPiece[]): number {
  // = distanceToObjectivePxOf(geomModel(model), geomObjective(objective), features, 11) over the cached host areas
  return distanceToObjectivePxHosts(geomModel(model), geomObjectivePx(objective), hostPolys(objective, features));
}

/** MissionManager.model_gap_to_objective_range_px (11e). */
export function modelGapToObjectiveRangePx(model: Dict, objective: Dict, features: readonly TerrainPiece[]): number {
  // = gapToObjectiveRangePx(geomModel(model), geomObjective(objective), features, 11) over the cached host areas
  return gapToObjectiveRangePxHosts(geomModel(model), geomObjectivePx(objective), hostPolys(objective, features));
}

/** Measurement.model_edge_to_point_distance_px for a state model and a px point. */
export function modelEdgeToPointPx(model: Dict, pointPx: V): number {
  return edgeToPointDistancePx(geomModel(model), pointPx);
}
