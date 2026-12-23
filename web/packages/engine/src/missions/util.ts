// Small GDScript-semantics helpers shared by src/missions (Dictionary.get with a
// default, int(), truthiness, Godot px positions -> the geometry module's inch
// API). The mission core reads the state exactly as Godot holds it (px, int
// enums; plan §10 decision 4).

import { GodotPackedVector2Array } from '../state/schema.ts';
import type { GeomModel } from '../geometry/bases.ts';
import type { TerrainPiece } from '../geometry/terrain.ts';
import { vec } from '../compat/f32.ts';
import * as epoch from '../core/epoch.ts';
import { ownedFreezeEnabled } from '../core/diff.ts';
import type { Point, V } from '../compat/f32.ts';

export type Dict = { [key: string]: any };

export function isDict(v: unknown): v is Dict {
  return v !== null && typeof v === 'object' && !Array.isArray(v) && !(v instanceof GodotPackedVector2Array);
}

/** Dictionary.get(key, default): the default only when the key is absent (a stored null is returned). */
export function get<T = any>(d: unknown, key: string, dflt: T): T {
  if (isDict(d) && Object.hasOwn(d, key)) return d[key] as T;
  return dflt;
}

/** A Dictionary value or {} (Godot code calls .get on a value it assumes is a Dictionary). */
export function dictOf(v: unknown): Dict {
  return isDict(v) ? v : {};
}

export function arrOf(v: unknown): unknown[] {
  return Array.isArray(v) ? v : [];
}

/** GDScript int(v) for the values a state holds: floats truncate, bools 0/1, Strings parse (String.to_int), null 0. */
export function gdIntOf(v: unknown): number {
  if (typeof v === 'number') return Number.isFinite(v) ? Math.trunc(v) : 0;
  if (typeof v === 'boolean') return v ? 1 : 0;
  if (typeof v === 'string') {
    // String.to_int: the digits of the string (a leading '-' counts), others skipped.
    let neg = false;
    let digits = '';
    for (const ch of v) {
      if (ch >= '0' && ch <= '9') digits += ch;
      else if (ch === '-' && digits === '') neg = !neg;
      else if (ch === '.') break;
    }
    if (digits === '') return 0;
    const n = Number(digits);
    return neg ? -n : n;
  }
  return 0;
}

/** GDScript str(v) for keys and ids (ints print without ".0"; null prints "<null>"). */
export function gdStr(v: unknown): string {
  if (typeof v === 'string') return v;
  if (v === null || v === undefined) return '<null>';
  if (typeof v === 'number') return Number.isInteger(v) ? String(v) : String(v);
  return String(v);
}

/** GDScript truthiness (`if value:`) for state values. */
export function truthy(v: unknown): boolean {
  if (v === null || v === undefined || v === false || v === 0 || v === '') return false;
  if (Array.isArray(v)) return v.length > 0;
  if (isDict(v)) return Object.keys(v).length > 0;
  return true;
}

/** `model.get("alive", true)` as a condition. */
export function isAlive(model: unknown): boolean {
  return truthy(get(model, 'alive', true));
}

/** True when any model of the unit is alive (the many `has_alive_model` loops). */
export function hasAliveModel(unit: unknown): boolean {
  for (const m of arrOf(get(unit, 'models', []))) if (isAlive(m)) return true;
  return false;
}

/** A Godot position (Vector2 or {x, y} dict, px) as a float32 Vector2, or null when it is null/absent/not a point. */
export function posPx(p: unknown): V | null {
  if (p === null || p === undefined) return null;
  if (typeof p === 'object' && 'x' in (p as Dict) && 'y' in (p as Dict)) {
    return vec(Number((p as Dict).x), Number((p as Dict).y));
  }
  return null;
}

/** Godot px point -> the geometry module's inch Point (it recovers the exact float32 px with fround(in*40)). */
export function pxToInPoint(p: { x: number; y: number }): Point {
  return { x: p.x / 40, y: p.y / 40 };
}

/**
 * A state model dict (px) -> GeomModel (inches). `position` stays null/undefined
 * when Godot's is (the geometry kernels treat a missing position as (0, 0), as
 * Godot's Measurement does for `model.get("position", Vector2.ZERO)`).
 */
export function geomModel(model: Dict): GeomModel {
  const raw = get<unknown>(model, 'position', undefined);
  const p = posPx(raw);
  const out: GeomModel = {
    position: p === null ? (raw === undefined ? undefined : null) : pxToInPoint(p),
  };
  if (Object.hasOwn(model, 'base_type')) out.base_type = model.base_type;
  if (Object.hasOwn(model, 'base_mm')) out.base_mm = model.base_mm;
  if (Object.hasOwn(model, 'base_dimensions')) out.base_dimensions = model.base_dimensions;
  if (Object.hasOwn(model, 'rotation')) out.rotation = Number(model.rotation);
  if (Object.hasOwn(model, 'id')) out.id = model.id;
  return out;
}

/** A polygon as Godot holds it (PackedVector2Array, or [{x, y}] after JSON) in px -> float32 px points. */
export function polygonPx(poly: unknown): V[] {
  const pts = poly instanceof GodotPackedVector2Array ? poly.data : Array.isArray(poly) ? poly : [];
  const out: V[] = [];
  for (const pt of pts) {
    const v = posPx(pt);
    if (v !== null) out.push(v);
  }
  return out;
}

/**
 * TerrainManager.terrain_features (px, Godot-typed or JSON dicts) -> the
 * geometry module's TerrainPiece (inches). Only the fields the objective
 * geometry reads are carried: id, piece_class, polygon.
 */
export function terrainPiecesFromPx(features: unknown): TerrainPiece[] {
  const out: TerrainPiece[] = [];
  for (const f of arrOf(features)) {
    if (!isDict(f)) continue;
    const piece: TerrainPiece = {
      id: gdStr(get(f, 'id', '')),
      polygon: polygonPx(get(f, 'polygon', [])).map(pxToInPoint),
    };
    if (Object.hasOwn(f, 'piece_class')) piece.piece_class = String(f.piece_class);
    if (Object.hasOwn(f, 'type')) piece.type = String(f.type);
    out.push(piece);
  }
  return out;
}

/**
 * The converted pieces of a pipeline state, kept per terrain array and terrainVersion (the
 * appliers bump it on any write under `board` / `terrain_features` / the root; terrain is never
 * written in place: the epoch audit's terrain snapshots check it). Shared by every caller, so
 * nobody writes into them (deep-frozen under W40K_OWNED_FREEZE=1). Other states (tests, tools)
 * convert on every call, as before.
 */
// core/epoch.ts isPipelineState (any state the pipeline has run on, running now or not: right for
// caches keyed on terrain content) where the engine has it, else isTrackedState (the same states,
// outside a running pipeline only): either keeps the cache exact; the first also hits during dispatch.
const cacheableState: (state: unknown) => boolean =
  (epoch as { isPipelineState?: (s: unknown) => boolean }).isPipelineState ?? epoch.isTrackedState;
const piecesByState = new WeakMap<object, { raw: unknown; version: number; pieces: TerrainPiece[] }>();
/** The shared piece arrays stateTerrainPieces hands out (objectiveRange.ts caches host areas on them). */
export const SHARED_TERRAIN_PIECES = new WeakSet<object>();

function freezePieces(pieces: TerrainPiece[]): void {
  for (const p of pieces) {
    for (const q of p.polygon ?? []) Object.freeze(q);
    Object.freeze(p.polygon);
    Object.freeze(p);
  }
  Object.freeze(pieces);
}

/** The terrain features the mission core measures against: TerrainManager.terrain_features, mirrored in `state.board.terrain_features` (GameState.gd:1760). */
export function stateTerrainPieces(state: Dict): TerrainPiece[] {
  const raw = get(dictOf(get(state, 'board', {})), 'terrain_features', []);
  if (!cacheableState(state)) return terrainPiecesFromPx(raw);
  const version = epoch.terrainVersion(state);
  const hit = piecesByState.get(state);
  if (hit !== undefined && hit.raw === raw && hit.version === version) return hit.pieces;
  const pieces = terrainPiecesFromPx(raw);
  if (ownedFreezeEnabled()) freezePieces(pieces);
  SHARED_TERRAIN_PIECES.add(pieces);
  piecesByState.set(state, { raw, version, pieces });
  return pieces;
}
