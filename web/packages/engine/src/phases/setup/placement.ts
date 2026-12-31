// Placement geometry shared by the setup phases (DeploymentPhase.gd:193-326,
// 1696-1838; RedeploymentPhase / ScoutPhase overlap helpers), in Godot board
// px (state positions are px, plan §10.4). The kernels are src/geometry's
// bit-exact ports; this file only resolves state into their inputs.
//
// State positions are float32 px; the geometry's public API takes inches.
// px -> inches -> px (x/40*40 then fround) returns the same float32, so the
// inch wrappers are used where no px kernel is exported.

import type { EngineContext, State } from '../../core/registry.ts';
import { UnitStatus } from '../../state/schema.ts';
import { makeShape, shapeBounds, shapesOverlapPx } from '../../geometry/bases.ts';
import type { GeomModel, PxModel } from '../../geometry/bases.ts';
import { clamp, dist, f, toIn, vec, ZERO } from '../../compat/f32.ts';
import type { Point, V } from '../../compat/f32.ts';
import { isPointInPolygonPx } from '../../geometry/godot2d.ts';
import { DEFAULT_BOARD, outsideBoard } from '../../geometry/measure.ts';
import { pointToLineDistancePx, whollyWithinPx } from '../../geometry/polygon.ts';
import { overlapsAnyWall } from '../../geometry/terrain.ts';
import type { TerrainPiece } from '../../geometry/terrain.ts';
import { unitCoherency } from '../../geometry/coherency.ts';
import { baseRadiusPx } from '../../geometry/bases.ts';
import { godotDefectOn } from '../../engine/defects.ts';
import type { Dict } from '../base.ts';
import { keywordsSkipCollision, unitSkipsCollision } from './queries.ts';

export const PX_PER_INCH = 40.0;

/** A position payload as Godot coerces it (_coerce_deploy_pos / _coerce_pos): Vector2, {x,y} or [x,y]; else (0,0). float32. */
export function coercePos(p: unknown): V {
  if (Array.isArray(p) && p.length >= 2) return vec(Number(p[0]), Number(p[1]));
  if (p !== null && typeof p === 'object') {
    const d = p as Dict;
    return vec(Number(d.x ?? 0), Number(d.y ?? 0));
  }
  return vec(0, 0);
}

/** A px position as the inch Point the geometry API takes. */
export function pxToPoint(v: V): Point {
  return toIn(v);
}

/** A state model dict as a GeomModel (position px -> inches; null stays null). */
export function geomModel(m: Dict, posPx?: V | null, rotation?: number): GeomModel {
  const g: GeomModel = { ...(m as GeomModel) };
  const p = posPx !== undefined ? posPx : m.position === null || m.position === undefined ? null : coercePos(m.position);
  g.position = p === null ? null : pxToPoint(p);
  if (rotation !== undefined) g.rotation = rotation;
  return g;
}

/** DeploymentPhase._convert_zone_inches_to_pixels / ScoutPhase._zone_poly_px: dict points only. */
export function zonePolyPx(zone: Dict): V[] {
  const out: V[] = [];
  for (const c of (zone?.poly ?? []) as unknown[]) {
    if (c !== null && typeof c === 'object' && !Array.isArray(c) && 'x' in (c as Dict) && 'y' in (c as Dict)) {
      out.push(vec(Number((c as Dict).x) * 40.0, Number((c as Dict).y) * 40.0));
    }
  }
  return out;
}

/** Measurement.shape_wholly_in_polygon(center, model, rotation, polygon). */
export function shapeWhollyInPolygon(center: V, model: Dict, rotation: number, poly: readonly V[]): boolean {
  return whollyWithinPx(center, model as GeomModel, rotation, poly);
}

/** DeploymentPhase._position_overlaps_existing_models_shape: against every DEPLOYED unit's positioned models. */
export function overlapsExistingModelsShape(ctx: EngineContext, state: State, pos: V, model: Dict, rotation: number, currentUnitId: string): boolean {
  const shape = makeShape(model as GeomModel);
  if (unitSkipsCollision(ctx, state, currentUnitId)) return false;
  const units = state.units ?? {};
  for (const id of Object.keys(units)) {
    if (unitSkipsCollision(ctx, state, id)) continue;
    const u = units[id];
    if ((u.status ?? 0) != UnitStatus.DEPLOYED) continue;
    for (const m of (u.models ?? []) as Dict[]) {
      if (m.position === null || m.position === undefined) continue;
      const other = makeShape(m as GeomModel);
      const op = vec(Number(m.position.x ?? 0), Number(m.position.y ?? 0));
      if (shapesOverlapPx(shape, pos, rotation, other, op, Number(m.rotation ?? 0.0))) return true;
    }
  }
  return false;
}

/** TerrainManager.terrain_features (board.terrain_features, mirrored into board.terrain) in inches. */
export function terrainFeatures(state: State): TerrainPiece[] {
  const src = (state.board?.terrain_features ?? state.board?.terrain ?? []) as Dict[];
  const pt = (p: Dict): Point => pxToPoint(coercePos(p));
  // A loaded save restores polygons as GodotPackedVector2Array ({data}); live state holds [{x,y}].
  const pts = (v: unknown): Dict[] => (Array.isArray(v) ? v : v !== null && typeof v === 'object' && Array.isArray((v as Dict).data) ? (v as Dict).data : []);
  return src.map((t) => ({
    ...(t as TerrainPiece),
    polygon: pts(t.polygon).map(pt),
    walls: ((t.walls ?? []) as Dict[]).map((w) => ({ ...w, start: pt(w.start), end: pt(w.end) })),
  }));
}

/** Measurement.model_overlaps_any_wall(model at pos/rotation, keywords). */
export function modelOverlapsAnyWall(ctx: EngineContext, state: State, model: Dict, pos: V, rotation: number, keywords: readonly unknown[]): boolean {
  if (keywordsSkipCollision(ctx, keywords)) return false;
  return overlapsAnyWall(geomModel(model, pos, rotation), keywords.map(String), terrainFeatures(state), {}, 11);
}

/** Measurement.model_outside_board(pos, model): SettingsService board size (44" x 60" default), not state.board. */
export function modelOutsideBoard(pos: V, model: Dict, state: unknown, rotation = Number(model.rotation ?? 0)): boolean {
  // GODOT DEFECT BOARD-EDGE-TURNED (copied): the base is measured as if it were never turned. Fixed: as it stands.
  const turned = rotation !== 0 && (model.base_type === 'oval' || model.base_type === 'rectangular') && !godotDefectOn(state, 'BOARD-EDGE-TURNED');
  if (!turned) return outsideBoard(pxToPoint(pos), model as GeomModel, DEFAULT_BOARD);
  const [, , w, h] = shapeBounds(makeShape(model as GeomModel));
  const c = Math.abs(Math.cos(rotation));
  const s = Math.abs(Math.sin(rotation));
  const oval = model.base_type === 'oval';
  const x = (oval ? Math.hypot(w * c, h * s) : w * c + h * s) / 2;
  const y = (oval ? Math.hypot(w * s, h * c) : w * s + h * c) / 2;
  return pos.x - x < 0 || pos.y - y < 0 || pos.x + x > DEFAULT_BOARD.width * 40 || pos.y + y > DEFAULT_BOARD.height * 40;
}

/** Measurement.models_overlap(m1, m2) for state model dicts (px positions). */
export function modelsOverlapPx(m1: Dict, m2: Dict): boolean {
  // = modelsOverlap(geomModel(m1), geomModel(m2)) without the two dict copies: the same
  // px -> inch -> px chain (coercePos, toIn, float32 * 40) prepModel runs on the copies.
  const a = prepFromState(m1);
  const b = prepFromState(m2);
  return shapesOverlapPx(a.shape, a.pos, a.rot, b.shape, b.pos, b.rot);
}

/**
 * A state model dict prepared once for repeated modelsOverlapPx tests (e.g. a
 * path's samples against the same enemy models): preppedModelsOverlapPx(
 * prepStateModelPx(a), prepStateModelPx(b)) === modelsOverlapPx(a, b).
 */
export function prepStateModelPx(m: Dict): PxModel {
  return prepFromState(m);
}

/** modelsOverlapPx over two prepStateModelPx results. */
export function preppedModelsOverlapPx(a: PxModel, b: PxModel): boolean {
  return shapesOverlapPx(a.shape, a.pos, a.rot, b.shape, b.pos, b.rot);
}

/** prepModel(geomModel(m)) for a state model dict (position px), field for field. */
function prepFromState(m: Dict): PxModel {
  const p = m.position;
  let pos: V = ZERO;
  if (p !== null && p !== undefined) {
    const q = pxToPoint(coercePos(p));
    pos = { x: f(q.x * 40), y: f(q.y * 40) };
  }
  return { pos, rot: (m as GeomModel).rotation ?? 0.0, shape: makeShape(m as GeomModel) };
}

/** AttackSequence.check_unit_coherency({models}) for state model dicts (px positions). */
export function checkUnitCoherency(models: Dict[], oneGroup = false): { coherent: boolean; offenders: string[] } {
  return unitCoherency(models.map((m) => geomModel(m)), 11, oneGroup);
}

/** Measurement.point_to_line_distance (px). */
export function pointToLineDistance(p: V, a: V, b: V): number {
  return pointToLineDistancePx(p, a, b);
}

/** DeploymentPhase._min_distance_to_polygon_edge. */
export function minDistanceToPolygonEdge(p: V, poly: readonly V[]): number {
  let min = Infinity;
  for (let i = 0; i < poly.length; i++) {
    const d = pointToLineDistancePx(p, poly[i], poly[(i + 1) % poly.length]);
    if (d < min) min = d;
  }
  return min;
}

export { isPointInPolygonPx, baseRadiusPx, dist };

export interface Occupied {
  position: V;
  radius_px: number;
}

/**
 * DeploymentPhase._find_non_overlapping_adjacent_position: spiral rings
 * around ref_pos, clamped to the zone's bounding box, wholly-inside test on
 * the candidate centre only. Vector2 maths in float32.
 */
export function findNonOverlappingAdjacentPosition(refPos: V, charRadiusPx: number, occupied: readonly Occupied[], zonePolyPx: readonly V[] = []): V {
  const minGapPx = 4.0;
  const hasZone = zonePolyPx.length >= 3;
  let zoneMinX = 0.0;
  let zoneMaxX = 1760.0;
  let zoneMinY = 0.0;
  let zoneMaxY = 2400.0;
  if (hasZone) {
    zoneMinX = Infinity;
    zoneMaxX = -Infinity;
    zoneMinY = Infinity;
    zoneMaxY = -Infinity;
    for (const v of zonePolyPx) {
      zoneMinX = Math.min(zoneMinX, v.x);
      zoneMaxX = Math.max(zoneMaxX, v.x);
      zoneMinY = Math.min(zoneMinY, v.y);
      zoneMaxY = Math.max(zoneMaxY, v.y);
    }
  }
  const margin = charRadiusPx + 5.0;
  for (let ring = 1; ring < 15; ring++) {
    const ringRadius = (charRadiusPx + 30.0) * ring;
    const pointsInRing = Math.max(8, ring * 8);
    for (let i = 0; i < pointsInRing; i++) {
      const angle = (2.0 * Math.PI * i) / pointsInRing;
      const cand = vec(refPos.x + Math.cos(angle) * ringRadius, refPos.y + Math.sin(angle) * ringRadius);
      const c = vec(clamp(cand.x, zoneMinX + margin, zoneMaxX - margin), clamp(cand.y, zoneMinY + margin, zoneMaxY - margin));
      if (hasZone && !isPointInPolygonPx(c, zonePolyPx)) continue;
      let overlaps = false;
      for (const occ of occupied) {
        if (dist(c, occ.position) < charRadiusPx + occ.radius_px + minGapPx) {
          overlaps = true;
          break;
        }
      }
      if (!overlaps) return c;
    }
  }
  const fb = vec(refPos.x + charRadiusPx * 3.0, refPos.y + charRadiusPx * 3.0);
  return vec(clamp(fb.x, zoneMinX + margin, zoneMaxX - margin), clamp(fb.y, zoneMinY + margin, zoneMaxY - margin));
}

/** Measurement.base_radius_px(base_mm) as a double (DeploymentPhase occupancy). */
export function baseRadius(baseMm: unknown): number {
  return baseRadiusPx(Number(baseMm ?? 32));
}

export { f };
