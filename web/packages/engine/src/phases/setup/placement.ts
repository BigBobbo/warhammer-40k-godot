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
import { makeShape, shapesOverlapPx } from '../../geometry/bases.ts';
import type { GeomModel } from '../../geometry/bases.ts';
import { clamp, dist, f, toIn, vec } from '../../compat/f32.ts';
import type { Point, V } from '../../compat/f32.ts';
import { isPointInPolygonPx } from '../../geometry/godot2d.ts';
import { DEFAULT_BOARD, modelsOverlap, outsideBoard } from '../../geometry/measure.ts';
import { pointToLineDistancePx, whollyWithinPx } from '../../geometry/polygon.ts';
import { overlapsAnyWall } from '../../geometry/terrain.ts';
import type { TerrainPiece } from '../../geometry/terrain.ts';
import { unitCoherency } from '../../geometry/coherency.ts';
import { baseRadiusPx } from '../../geometry/bases.ts';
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

// A loaded save restores polygons as GodotPackedVector2Array ({data}); live state holds [{x,y}].
const NO_TERRAIN_ITEMS: readonly Dict[] = Object.freeze([]);
function terrainPts(v: unknown): Dict[] {
  return (Array.isArray(v) ? v : v !== null && typeof v === 'object' && Array.isArray((v as Dict).data) ? (v as Dict).data : NO_TERRAIN_ITEMS) as Dict[];
}
/** piece.walls, or the one shared empty list (a fresh [] would never compare equal). */
function terrainWalls(t: Dict): Dict[] {
  return (t.walls ?? NO_TERRAIN_ITEMS) as Dict[];
}

/**
 * Everything terrainFeatures reads from a terrain array, flattened in one fixed order:
 * `refs` (each piece / wall / point object and array, every own key and value of the
 * pieces and walls) and `nums` (each point's raw coordinates). A later call on the same
 * array reuses the conversion only if both match element by element (Object.is), so a
 * piece, field, point or coordinate written in place (the b2b test rewrites its terrain
 * array) rebuilds it.
 */
interface TerrainInputs {
  refs: unknown[];
  nums: number[];
}

function pointInputs(p: unknown, into: TerrainInputs): void {
  into.refs.push(p);
  if (Array.isArray(p)) into.nums.push(p.length, p[0], p[1]);
  else if (p !== null && typeof p === 'object') into.nums.push((p as Dict).x, (p as Dict).y);
}

function ownInputs(o: Dict, into: TerrainInputs): void {
  const keys = Object.keys(o);
  into.refs.push(keys.length);
  for (const k of keys) into.refs.push(k, o[k]);
}

function terrainInputs(src: readonly Dict[]): TerrainInputs {
  const into: TerrainInputs = { refs: [src.length], nums: [] };
  for (const t of src) {
    into.refs.push(t);
    if (t === null || typeof t !== 'object') continue;
    ownInputs(t, into);
    const poly = terrainPts(t.polygon);
    into.refs.push(poly, poly.length);
    for (const p of poly) pointInputs(p, into);
    const walls = terrainWalls(t);
    into.refs.push(walls, walls.length);
    for (const w of walls) {
      into.refs.push(w);
      if (w === null || typeof w !== 'object') continue;
      ownInputs(w, into);
      pointInputs(w.start, into);
      pointInputs(w.end, into);
    }
  }
  return into;
}

/**
 * terrainInputs(src) equals `was`, compared in place: no allocation and no closures on
 * the hit path (own keys by for-in + Object.hasOwn, counted against the recorded count,
 * which gives Object.keys' set and order for the plain dicts terrain is made of).
 */
function sameTerrainInputs(src: readonly Dict[], was: TerrainInputs): boolean {
  const refs = was.refs;
  const nums = was.nums;
  let r = 0;
  let n = 0;
  if (!Object.is(src.length, refs[r++])) return false;
  for (let i = 0; i < src.length; i++) {
    const t = src[i];
    if (t !== refs[r++]) return false;
    if (t === null || typeof t !== 'object') continue;
    const tk = refs[r++] as number;
    let seen = 0;
    for (const k in t) {
      if (!Object.hasOwn(t, k)) continue;
      if (seen++ >= tk || k !== refs[r++] || !Object.is(t[k], refs[r++])) return false;
    }
    if (seen !== tk) return false;
    const poly = terrainPts(t.polygon);
    if (poly !== refs[r++] || poly.length !== refs[r++]) return false;
    for (let j = 0; j < poly.length; j++) {
      const p = poly[j];
      if (p !== refs[r++]) return false;
      if (Array.isArray(p)) {
        if (!Object.is(p.length, nums[n++]) || !Object.is(p[0], nums[n++]) || !Object.is(p[1], nums[n++])) return false;
      } else if (p !== null && typeof p === 'object') {
        if (!Object.is(p.x, nums[n++]) || !Object.is(p.y, nums[n++])) return false;
      }
    }
    const walls = terrainWalls(t);
    if (walls !== refs[r++] || walls.length !== refs[r++]) return false;
    for (let j = 0; j < walls.length; j++) {
      const w = walls[j];
      if (w !== refs[r++]) return false;
      if (w === null || typeof w !== 'object') continue;
      const wk = refs[r++] as number;
      let wseen = 0;
      for (const k in w) {
        if (!Object.hasOwn(w, k)) continue;
        if (wseen++ >= wk || k !== refs[r++] || !Object.is(w[k], refs[r++])) return false;
      }
      if (wseen !== wk) return false;
      for (let q = 0; q < 2; q++) {
        const e = q === 0 ? w.start : w.end;
        if (e !== refs[r++]) return false;
        if (Array.isArray(e)) {
          if (!Object.is(e.length, nums[n++]) || !Object.is(e[0], nums[n++]) || !Object.is(e[1], nums[n++])) return false;
        } else if (e !== null && typeof e === 'object') {
          if (!Object.is(e.x, nums[n++]) || !Object.is(e.y, nums[n++])) return false;
        }
      }
    }
  }
  return r === refs.length && n === nums.length;
}

/**
 * terrainFeatures per terrain array (WeakMap on the array; never serialised). The result
 * array, its pieces, polygons, walls and points are frozen: a caller that writes to them throws
 * instead of changing what the next caller reads.
 */
const terrainFeaturesMemo = new WeakMap<object, { inputs: TerrainInputs; out: TerrainPiece[] }>();

/** TerrainManager.terrain_features (board.terrain_features, mirrored into board.terrain) in inches. Frozen. */
export function terrainFeatures(state: State): TerrainPiece[] {
  const src = (state.board?.terrain_features ?? state.board?.terrain ?? []) as Dict[];
  const memo = terrainFeaturesMemo.get(src);
  if (memo !== undefined && sameTerrainInputs(src, memo.inputs)) return memo.out;
  const pt = (p: Dict): Point => Object.freeze(pxToPoint(coercePos(p)));
  const out = Object.freeze(src.map((t) => Object.freeze({
    ...(t as TerrainPiece),
    polygon: Object.freeze(terrainPts(t.polygon).map(pt)),
    walls: Object.freeze((terrainWalls(t)).map((w) => Object.freeze({ ...w, start: pt(w.start), end: pt(w.end) }))),
  }))) as unknown as TerrainPiece[];
  if (src !== null && typeof src === 'object') terrainFeaturesMemo.set(src, { inputs: terrainInputs(src), out });
  return out;
}

/** Measurement.model_overlaps_any_wall(model at pos/rotation, keywords). */
export function modelOverlapsAnyWall(ctx: EngineContext, state: State, model: Dict, pos: V, rotation: number, keywords: readonly unknown[]): boolean {
  if (keywordsSkipCollision(ctx, keywords)) return false;
  return overlapsAnyWall(geomModel(model, pos, rotation), keywords.map(String), terrainFeatures(state), {}, 11);
}

/** Measurement.model_outside_board(pos, model): SettingsService board size (44" x 60" default), not state.board. */
export function modelOutsideBoard(pos: V, model: Dict): boolean {
  return outsideBoard(pxToPoint(pos), model as GeomModel, DEFAULT_BOARD);
}

/** Measurement.models_overlap(m1, m2) for state model dicts (px positions). */
export function modelsOverlapPx(m1: Dict, m2: Dict): boolean {
  return modelsOverlap(geomModel(m1), geomModel(m2));
}

/** AttackSequence.check_unit_coherency({models}) for state model dicts (px positions). */
export function checkUnitCoherency(models: Dict[]): { coherent: boolean; offenders: string[] } {
  return unitCoherency(models.map((m) => geomModel(m)), 11);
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
