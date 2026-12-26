// TerrainManager.gd geometry (11e): categories, area groups, within/exclusions,
// 11e visibility lines, 13.06 movement, terrain penalties, barricades, cover.
// Spec §4.7. Terrain is passed in as data (no TerrainManager global).

import { isPointInPolygonPx, isPointInPreparedPolygonPx, preparePolygonPx, segmentIntersectsCirclePx, segmentIntersectsSegmentPx, segmentTruthyHitsPolygonEdgePx } from './godot2d.ts';
import type { PreparedPolygon } from './godot2d.ts';
import { baseRadiusPx, prepModel, shapeBounds, shapeHitsSegmentPx } from './bases.ts';
import type { GeomModel, PxModel } from './bases.ts';
import { pmHitsPolygonEdgesPx, pmOverlapsPolygonPx } from './polygon.ts';
import type { GeomLog } from './polygon.ts';
import { BARRICADE_ENGAGEMENT_RANGE_INCHES, engagementRangeInches } from './measure.ts';
import type { Edition, Wall } from './measure.ts';
import { add, dist, f, gdInt, maxf, minf, mulS, polyToPx, TAU, toPx, truthy, vec } from './f32.ts';
import type { Point, V } from './f32.ts';

export interface TerrainPiece {
  id: string;
  type?: string;
  /** inches, absolute (layout rotation already baked in) */
  polygon: Point[];
  height_category?: string;
  traits?: string[];
  can_move_through?: Record<string, boolean>;
  walls?: Wall[];
  piece_class?: string;
  category?: string;
  height_inches?: number;
  link_group?: string;
  parent_area_id?: string;
}

/** A piece with its polygon resolved to Godot px once per public call. */
export interface PxPiece {
  src: TerrainPiece;
  id: string;
  poly: V[];
  /** Point-in-polygon tests on poly so far (pointInPiecePx): the third one prepares it. */
  pipUses: number;
  /** godot2d preparePolygonPx(poly), once prepared (null until then, or for fewer than 3 vertices). */
  prep: PreparedPolygon | null;
}

/**
 * = isPointInPolygonPx(p, piece.poly). A piece tested more than once (the LoS sample lines of a
 * model pair, the pieces of a stable terrain) answers from its prepared polygon: bit-identical
 * (godot2d isPointInPreparedPolygonPx); a piece tested once or twice (a one-off conversion) never pays for the preparation.
 */
export function pointInPiecePx(p: V, piece: PxPiece): boolean {
  if (piece.prep !== null) return isPointInPreparedPolygonPx(p, piece.poly, piece.prep);
  if (piece.pipUses++ < 2) return isPointInPolygonPx(p, piece.poly); // prepared on the third test
  piece.prep = preparePolygonPx(piece.poly);
  return isPointInPreparedPolygonPx(p, piece.poly, piece.prep);
}

/** = pmOverlapsPolygonPx(pm, piece.poly), the centre test on the piece (pointInPiecePx). */
function pmOverlapsPiecePx(pm: PxModel, piece: PxPiece): boolean {
  if (piece.poly.length < 3) return false;
  if (pointInPiecePx(pm.pos, piece)) return true;
  return pmHitsPolygonEdgesPx(pm, piece.poly);
}

/** features[i]'s px piece: the registered one for stable terrain, else a fresh polyToPx conversion. */
function pxPieceAt(features: readonly TerrainPiece[], stable: readonly PxPiece[] | undefined, i: number): PxPiece {
  if (stable !== undefined) return stable[i];
  const p = features[i];
  return { src: p, id: String(p.id ?? ''), poly: polyToPx(p.polygon ?? []), pipUses: 0, prep: null };
}

export function prepPieces(features: readonly TerrainPiece[]): PxPiece[] {
  const stable = stablePx.get(features);
  if (stable !== undefined) return stable;
  return features.map((p) => ({ src: p, id: String(p.id ?? ''), poly: polyToPx(p.polygon ?? []), pipUses: 0, prep: null }));
}

/**
 * Stable terrain: features arrays (and their px pieces / area-group map) that their owner
 * promises never to change: rules/visibility.ts registers the terrain it prepared for a
 * TRACKED state (core/epoch.ts), rebuilt on a new terrain array or terrainVersion. For a
 * registered array prepPieces / buildAreaGroupMap return the registered conversion, and
 * per-model piece flags (modelPieceFlags) are kept per (centre, radius). Any other array is
 * converted per call, as before. The px pieces and the pieces arrays are frozen.
 */
const stablePx = new WeakMap<readonly TerrainPiece[], PxPiece[]>();
const stableGroups = new WeakMap<readonly TerrainPiece[], Map<string, string>>();
const stablePieces = new WeakSet<readonly PxPiece[]>();

export function registerStableTerrain(features: readonly TerrainPiece[], px: PxPiece[], groupMap: Map<string, string>): void {
  Object.freeze(features);
  Object.freeze(px);
  stablePx.set(features, px);
  stableGroups.set(features, groupMap);
  stablePieces.add(px);
}

/** Whether `features` is registered stable terrain (frozen, never written; see registerStableTerrain). */
export function isStableTerrain(features: readonly TerrainPiece[]): boolean {
  return stablePx.has(features);
}

interface PieceFlags {
  /** isPointInPolygonPx(centre, poly) per piece (false for fewer than 3 vertices). */
  centerIn: boolean[];
  /** circleOverlapsPolygonPx(centre, radius, poly) per piece. */
  overlap: boolean[];
}
const flagsMemo = new WeakMap<readonly PxPiece[], Map<string, PieceFlags>>();

/**
 * Per piece: is the centre inside, does the circle overlap. Pure functions of (centre,
 * radius, polygon): kept per exact (x, y, radius) for stable pieces, computed for others.
 */
function modelPieceFlags(c: V, r: number, pieces: readonly PxPiece[]): PieceFlags {
  let table: Map<string, PieceFlags> | undefined;
  let key = '';
  if (stablePieces.has(pieces)) {
    table = flagsMemo.get(pieces);
    if (table === undefined) {
      table = new Map();
      flagsMemo.set(pieces, table);
    }
    key = c.x + '|' + c.y + '|' + r;
    const hit = table.get(key);
    if (hit !== undefined) return hit;
  }
  const centerIn: boolean[] = [];
  const overlap: boolean[] = [];
  for (const p of pieces) {
    if (p.poly.length < 3) {
      centerIn.push(false);
      overlap.push(false);
      continue;
    }
    const inside = pointInPiecePx(c, p);
    centerIn.push(inside);
    // = inside || circleOverlapsPolygonPx(c, r, p.poly), whose own first test is this centre test.
    overlap.push(inside || circleHitsPolygonEdgesPx(c, r, p.poly));
  }
  const flags = { centerIn, overlap };
  if (table !== undefined && table.size < 100000) table.set(key, flags);
  return flags;
}

export const CATEGORY_EXPOSED = 'exposed';
export const CATEGORY_LIGHT = 'light';
export const CATEGORY_DENSE = 'dense';
export type TerrainCategory = 'exposed' | 'light' | 'dense';
export const DIFFICULT_GROUND_PENALTY_INCHES = 2.0;

// ── static piece data ────────────────────────────────────────────────────

/** TerrainManager.category_of: explicit category wins, else by type. */
export function categoryOf(piece: TerrainPiece): TerrainCategory {
  const explicit = String(piece.category ?? '');
  if (explicit === 'exposed' || explicit === 'light' || explicit === 'dense') return explicit;
  switch (String(piece.type ?? '')) {
    case 'ruins':
    case 'woods':
    case 'building':
    case 'container':
      return 'dense';
    case 'barricade':
    case 'wall':
    case 'statuary':
      return 'light';
    default:
      return 'exposed';
  }
}

/** TerrainManager.cover_type_of: dense "LB", light "+2", exposed "+1". */
export function coverTypeOf(piece: TerrainPiece): string {
  const c = categoryOf(piece);
  return c === 'dense' ? 'LB' : c === 'light' ? '+2' : '+1';
}

/** TerrainManager.height_inches_of: explicit height_inches, else low 1.5 / medium 3.5 / tall 6 / other 0. */
export function heightInchesOf(piece: TerrainPiece): number {
  if (piece.height_inches !== undefined && piece.height_inches !== null) return Number(piece.height_inches);
  switch (String(piece.height_category ?? '')) {
    case 'low':
      return 1.5;
    case 'medium':
      return 3.5;
    case 'tall':
      return 6.0;
    default:
      return 0.0;
  }
}

/** TerrainManager.get_height_inches (charge penalties): category only, missing/unknown -> 6.0. */
export function legacyHeightInches(piece: TerrainPiece): number {
  switch (piece.height_category ?? 'tall') {
    case 'low':
      return 1.5;
    case 'medium':
      return 3.5;
    default:
      return 6.0;
  }
}

export function hasTrait(piece: TerrainPiece, t: string): boolean {
  return (piece.traits ?? []).includes(t);
}

/** TerrainManager.is_terrain_obscuring: trait "obscuring" or height_category "tall". */
export function isTerrainObscuring(piece: TerrainPiece): boolean {
  if (hasTrait(piece, 'obscuring')) return true;
  return (piece.height_category ?? '') === 'tall';
}

/** TerrainManager.build_area_group_map: piece id -> area group key ("lg:<link>" | "id:<area>"). */
export function buildAreaGroupMap(features: readonly TerrainPiece[]): Map<string, string> {
  const stable = stableGroups.get(features);
  if (stable !== undefined) return stable;
  const byId = new Map<string, TerrainPiece>();
  for (const p of features) byId.set(String(p.id ?? ''), p);
  const map = new Map<string, string>();
  for (const p of features) map.set(String(p.id ?? ''), resolveGroupKey(p, byId, 0));
  return map;
}

function resolveGroupKey(piece: TerrainPiece, byId: Map<string, TerrainPiece>, depth: number): string {
  const lg = String(piece.link_group ?? '');
  if (lg !== '') return 'lg:' + lg;
  const parent = String(piece.parent_area_id ?? '');
  if (parent !== '' && depth < 4 && byId.has(parent)) return resolveGroupKey(byId.get(parent)!, byId, depth + 1);
  if (parent !== '') return 'id:' + parent;
  return 'id:' + String(piece.id ?? '');
}

function groupOf(groupMap: Map<string, string>, pid: string): string {
  return groupMap.get(pid) ?? 'id:' + pid;
}

// ── within / crossing ────────────────────────────────────────────────────

/** TerrainManager._circle_overlaps_polygon. */
export function circleOverlapsPolygonPx(c: V, r: number, poly: readonly V[]): boolean {
  if (poly.length < 3) return false;
  if (isPointInPolygonPx(c, poly)) return true;
  return circleHitsPolygonEdgesPx(c, r, poly);
}

/** circleOverlapsPolygonPx's edge part (after the centre test): a vertex within r, or an edge meets the circle. */
function circleHitsPolygonEdgesPx(c: V, r: number, poly: readonly V[]): boolean {
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    if (dist(a, c) <= r) return true;
    if (segmentIntersectsCirclePx(a, b, c, r) >= 0.0) return true;
  }
  return false;
}

export function circleOverlapsPolygon(center: Point, radiusIn: number, poly: readonly Point[]): boolean {
  return circleOverlapsPolygonPx(toPx(center), radiusIn * 40, polyToPx(poly));
}

/** TerrainManager._model_vec: null when the model has no position (Godot: Vector2.INF). */
export function modelVecPx(m: GeomModel): V | null {
  const p = m.position;
  if (p === null || p === undefined) return null;
  return toPx(p);
}

function circleRadiusPx(m: GeomModel): number {
  return baseRadiusPx(gdInt(m.base_mm ?? 32));
}

/** TerrainManager.pieces_model_within_of: base_mm circle overlaps the footprint (any part). */
export function piecesModelWithinPx(m: GeomModel, pieces: readonly PxPiece[]): PxPiece[] {
  const c = modelVecPx(m);
  if (c === null) return [];
  const r = circleRadiusPx(m);
  const flags = modelPieceFlags(c, r, pieces);
  return pieces.filter((_p, i) => flags.overlap[i]);
}

export function piecesModelWithin(m: GeomModel, features: readonly TerrainPiece[]): TerrainPiece[] {
  return piecesModelWithinPx(m, prepPieces(features)).map((p) => p.src);
}

/**
 * One model's terrain footprint over px pieces: the pieces its base_mm circle
 * overlaps (piecesModelWithinPx, in piece order) and the ids of those holding
 * its centre (visibilityExclusionsPx's featureIds). TS-only, for callers that
 * cache it per model (both functions read nothing else of the model).
 */
export interface ModelTerrainPx {
  overlap: PxPiece[];
  centerIn: string[];
}

export function modelTerrainPx(m: GeomModel, pieces: readonly PxPiece[]): ModelTerrainPx | null {
  const c = modelVecPx(m);
  if (c === null) return null;
  const r = circleRadiusPx(m);
  const overlap: PxPiece[] = [];
  const centerIn: string[] = [];
  for (const p of pieces) {
    if (p.poly.length < 3) continue;
    const isIn = pointInPiecePx(c, p);
    // = isIn || circleOverlapsPolygonPx(c, r, p.poly), whose own first test is this centre test.
    if (isIn || circleHitsPolygonEdgesPx(c, r, p.poly)) {
      overlap.push(p);
      if (isIn) centerIn.push(p.id);
    }
  }
  return { overlap, centerIn };
}

/** The cache key of modelTerrainPx's inputs: the px centre and base_mm. */
export function modelTerrainKey(m: GeomModel): string | null {
  const c = modelVecPx(m);
  return c === null ? null : `${c.x},${c.y},${gdInt(m.base_mm ?? 32)}`;
}

export interface VisibilityExclusions {
  /** area-group keys either model is within (any part of the base_mm circle) */
  groups: Set<string>;
  /** piece ids a model occupies (base centre inside) */
  featureIds: Set<string>;
}

export function visibilityExclusionsPx(a: GeomModel, b: GeomModel, pieces: readonly PxPiece[], groupMap: Map<string, string>): VisibilityExclusions {
  const groups = new Set<string>();
  const featureIds = new Set<string>();
  for (const m of [a, b]) {
    const c = modelVecPx(m);
    if (c === null) continue;
    const r = circleRadiusPx(m);
    const flags = modelPieceFlags(c, r, pieces);
    for (let i = 0; i < pieces.length; i++) {
      const p = pieces[i];
      if (p.poly.length < 3) continue;
      if (flags.overlap[i]) {
        groups.add(groupOf(groupMap, p.id));
        if (flags.centerIn[i]) featureIds.add(p.id);
      }
    }
  }
  return { groups, featureIds };
}

/** TerrainManager.visibility_exclusions_for. */
export function visibilityExclusionsFor(a: GeomModel, b: GeomModel, features: readonly TerrainPiece[], groupMap = buildAreaGroupMap(features)): VisibilityExclusions {
  return visibilityExclusionsPx(a, b, prepPieces(features), groupMap);
}

export function areaAtPx(p: V, pieces: readonly PxPiece[]): PxPiece | null {
  for (const piece of pieces) {
    if (piece.poly.length >= 3 && isPointInPolygonPx(p, piece.poly)) return piece;
  }
  return null;
}

/** TerrainManager.area_at: the FIRST piece of any class containing the point (spec §3.10), or null. */
export function areaAt(point: Point, features: readonly TerrainPiece[]): TerrainPiece | null {
  const hit = areaAtPx(toPx(point), prepPieces(features));
  return hit === null ? null : hit.src;
}

/** TerrainManager.check_line_intersects_terrain: edges only, truthiness test (origin hit missed, §3.1). */
export function lineCrossesPolygonEdgesPx(from: V, to: V, poly: readonly V[]): boolean {
  // = some edge with truthy(segmentIntersectsSegmentPx(from, to, poly[i], poly[(i + 1) % n])), from-to hoisted.
  return segmentTruthyHitsPolygonEdgePx(from, to, poly);
}

export function lineIntersectsTerrain(from: Point, to: Point, piece: TerrainPiece): boolean {
  return lineCrossesPolygonEdgesPx(toPx(from), toPx(to), polyToPx(piece.polygon ?? []));
}

export function featuresCrossingPx(a: V, b: V, pieces: readonly PxPiece[]): PxPiece[] {
  return pieces.filter((p) => lineCrossesPolygonEdgesPx(a, b, p.poly));
}

/** TerrainManager.features_crossing: pieces whose outline the segment crosses (terrain order). */
export function featuresCrossing(a: Point, b: Point, features: readonly TerrainPiece[]): TerrainPiece[] {
  return featuresCrossingPx(toPx(a), toPx(b), prepPieces(features)).map((p) => p.src);
}

// ── barricades / engagement range ────────────────────────────────────────

export function isBarricadeBetweenPx(p1: V, p2: V, pieces: readonly PxPiece[], log?: GeomLog): boolean {
  for (const p of pieces) {
    if ((p.src.type ?? '') !== 'barricade') continue;
    if (lineCrossesPolygonEdgesPx(p1, p2, p.poly)) {
      if (log) log(`[TerrainManager] Barricade '${p.src.id ?? 'unknown'}' detected between positions`);
      return true;
    }
  }
  return false;
}

/** TerrainManager.is_barricade_between (truthiness edge test). */
export function isBarricadeBetween(p1: Point, p2: Point, features: readonly TerrainPiece[], log?: GeomLog): boolean {
  return isBarricadeBetweenPx(toPx(p1), toPx(p2), prepPieces(features), log);
}

/** TerrainManager.get_engagement_range_for_positions. */
export function engagementRangeForPositions(p1: Point, p2: Point, features: readonly TerrainPiece[], edition: Edition = 11, log?: GeomLog): number {
  if (isBarricadeBetween(p1, p2, features, log)) return BARRICADE_ENGAGEMENT_RANGE_INCHES;
  return engagementRangeInches(edition);
}

/**
 * RulesEngine._get_effective_engagement_range_rules: a barricade polygon edge crossed
 * by the centre line (`!= null`, no origin quirk) -> 2", else the edition default.
 */
export function effectiveEngagementRange(p1: Point, p2: Point, features: readonly TerrainPiece[], edition: Edition = 11, log?: GeomLog): number {
  if (features.length === 0) return engagementRangeForPositions(p1, p2, features, edition, log);
  const a = toPx(p1);
  const b = toPx(p2);
  for (const piece of features) {
    if ((piece.type ?? '') !== 'barricade') continue;
    const poly = polyToPx(piece.polygon ?? []);
    if (poly.length === 0) continue;
    for (let i = 0; i < poly.length; i++) {
      if (segmentIntersectsSegmentPx(a, b, poly[i], poly[(i + 1) % poly.length]) !== null) {
        if (log) log(`[RulesEngine] T3-9: Barricade '${piece.id ?? 'unknown'}' between models — engagement range is 2"`);
        return BARRICADE_ENGAGEMENT_RANGE_INCHES;
      }
    }
  }
  return engagementRangeInches(edition);
}

// ── 11e visibility lines (TerrainManager.gd:1113-1214) ───────────────────

/** Per-line 13.10 obscuring / 13.11 solid test over the pieces the line's outline crosses. */
export function lineBlocked11ePx(
  a: V,
  b: V,
  excludeGroups: Set<string>,
  excludeFeatureIds: Set<string>,
  groundLevel: boolean,
  groupMap: Map<string, string>,
  pieces: readonly PxPiece[],
  denseOnly = false,
): boolean {
  for (const p of featuresCrossingPx(a, b, pieces)) {
    const cat = categoryOf(p.src);
    const pclass = String(p.src.piece_class ?? '');
    if (pclass !== 'feature') {
      const obscures = denseOnly ? cat === 'dense' : cat === 'light' || cat === 'dense';
      if (obscures && !excludeGroups.has(groupOf(groupMap, p.id))) return true;
    }
    if (pclass !== 'area') {
      if (cat === 'dense' && groundLevel && !excludeFeatureIds.has(p.id)) return true;
    }
  }
  return false;
}

/** TerrainManager._sight_points: centre + 8 points on the base_mm circle (every base shape). */
export function sightPoints11ePx(m: GeomModel): V[] {
  const c = modelVecPx(m)!;
  const out: V[] = [c];
  const r = circleRadiusPx(m);
  for (let i = 0; i < 8; i++) {
    const ang = (TAU * i) / 8.0;
    out.push(add(c, mulS(vec(Math.cos(ang), Math.sin(ang)), r)));
  }
  return out;
}

export function sightPoints11e(m: GeomModel): Point[] {
  return sightPoints11ePx(m).map((v) => ({ x: v.x / 40, y: v.y / 40 }));
}

function groundLevelOf(a: GeomModel, b: GeomModel): boolean {
  return Number(a.elevation_inches ?? 0.0) < 3.0 && Number(b.elevation_inches ?? 0.0) < 3.0;
}

/** TerrainManager._visibility_lines_11e: {clear, total} over the observer-centre -> target sight points. */
export function visibilityLines11e(observer: GeomModel, target: GeomModel, features: readonly TerrainPiece[]): { clear: number; total: number } {
  return visibilityLines11ePx(observer, target, prepPieces(features), buildAreaGroupMap(features));
}

export function visibilityLines11ePx(observer: GeomModel, target: GeomModel, pieces: readonly PxPiece[], groupMap: Map<string, string>): { clear: number; total: number } {
  const o = modelVecPx(observer);
  const t = modelVecPx(target);
  if (o === null || t === null) return { clear: 0, total: 0 };
  const ex = visibilityExclusionsPx(observer, target, pieces, groupMap);
  const ground = groundLevelOf(observer, target);
  const pts = sightPoints11ePx(target);
  let clear = 0;
  for (const p of pts) {
    if (!lineBlocked11ePx(o, p, ex.groups, ex.featureIds, ground, groupMap, pieces)) clear++;
  }
  return { clear, total: pts.length };
}

/** 06.01 MODEL VISIBLE (TerrainManager.model_visible_11e). */
export function modelVisible11e(observer: GeomModel, target: GeomModel, features: readonly TerrainPiece[]): boolean {
  const v = visibilityLines11e(observer, target, features);
  return v.total > 0 && v.clear > 0;
}

/** 06.01 MODEL FULLY VISIBLE (TerrainManager.model_fully_visible_11e). */
export function modelFullyVisible11e(observer: GeomModel, target: GeomModel, features: readonly TerrainPiece[]): boolean {
  const v = visibilityLines11e(observer, target, features);
  return v.total > 0 && v.clear === v.total;
}

export interface GeomUnit {
  id?: string;
  meta?: { keywords?: string[]; abilities?: unknown[] };
  models?: GeomModel[];
  flags?: Record<string, unknown>;
}

/** 06.01 UNIT FULLY VISIBLE: every alive model fully visible. */
export function unitFullyVisible11e(observer: GeomModel, unit: GeomUnit, features: readonly TerrainPiece[]): boolean {
  let any = false;
  for (const m of unit.models ?? []) {
    if (m.alive === false) continue;
    any = true;
    if (!modelFullyVisible11e(observer, m, features)) return false;
  }
  return any;
}

/** Gone to Ground predicate (TerrainManager._obscured_by_dense_11e). */
export function obscuredByDense11e(observer: GeomModel, target: GeomModel, features: readonly TerrainPiece[]): boolean {
  const o = modelVecPx(observer);
  const t = modelVecPx(target);
  if (o === null || t === null) return false;
  const pieces = prepPieces(features);
  const groupMap = buildAreaGroupMap(features);
  const ex = visibilityExclusionsPx(observer, target, pieces, groupMap);
  const ground = groundLevelOf(observer, target);
  for (const p of sightPoints11ePx(target)) {
    if (lineBlocked11ePx(o, p, ex.groups, ex.featureIds, ground, groupMap, pieces, true)) return true;
  }
  return false;
}

/** TerrainManager.is_obscured_between(p1, p2): centre-line 13.10/13.11 test excluding pieces containing either point. */
export function isObscuredBetween(p1: Point, p2: Point, features: readonly TerrainPiece[]): boolean {
  const pieces = prepPieces(features);
  const groupMap = buildAreaGroupMap(features);
  const a = toPx(p1);
  const b = toPx(p2);
  const exGroups = new Set<string>();
  const exFeats = new Set<string>();
  for (const pt of [a, b]) {
    for (const p of pieces) {
      if (p.poly.length >= 3 && isPointInPolygonPx(pt, p.poly)) {
        exFeats.add(p.id);
        exGroups.add(groupOf(groupMap, p.id));
      }
    }
  }
  return lineBlocked11ePx(a, b, exGroups, exFeats, true, groupMap, pieces);
}

// ── 13.06 movement (TerrainManager.gd:1249-1370) ─────────────────────────

function upperKeywords(kws: readonly string[], extra: readonly string[]): string[] {
  return [...kws, ...extra].map((k) => String(k).toUpperCase());
}

function passesDense(upper: readonly string[]): boolean {
  return ['INFANTRY', 'BEASTS', 'SWARM', 'MOBILE'].some((k) => upper.includes(k));
}

function denseHeightLimit(upper: readonly string[]): number {
  return upper.includes('SUPER-HEAVY WALKER') ? 4.0 : 2.0;
}

function isSolidBlocker(piece: TerrainPiece, limit: number): boolean {
  if (String(piece.piece_class ?? '') === 'area') return false;
  if (categoryOf(piece) !== 'dense') return false;
  return heightInchesOf(piece) > limit;
}

function blockerId(piece: TerrainPiece): string {
  return String(piece.id ?? piece.type ?? 'terrain');
}

function isEmptyModel(m: GeomModel | null | undefined): boolean {
  return m === null || m === undefined || Object.keys(m).length === 0;
}

/** TerrainManager._swept_base_hits_piece: base dragged along from->to at quarter-base spacing. */
function sweptBaseHitsPiece(m: GeomModel, from: V, to: V, piece: PxPiece): boolean {
  const poly = piece.poly;
  if (poly.length < 3) return false;
  const pm = prepModel(m);
  pm.pos = from;
  // pmOverlapsPiecePx = pmOverlapsPolygonPx(pm, poly): the samples test one polygon many times.
  if (pmOverlapsPiecePx(pm, piece)) return false;
  const b = shapeBounds(pm.shape);
  const margin = maxf(b[2], b[3]) * 0.5;
  // The bounding-box reject and the samples on scalars, with the float32 steps of
  // vmin / vmax / vec / sub / add / lerp (no Vector2 per vertex or per sample).
  let pminX = poly[0].x;
  let pminY = poly[0].y;
  let pmaxX = poly[0].x;
  let pmaxY = poly[0].y;
  for (const v of poly) {
    pminX = pminX < v.x ? pminX : v.x;
    pminY = pminY < v.y ? pminY : v.y;
    pmaxX = pmaxX > v.x ? pmaxX : v.x;
    pmaxY = pmaxY > v.y ? pmaxY : v.y;
  }
  const mvf = f(margin); // vec(margin, margin)
  const sminX = f((from.x < to.x ? from.x : to.x) - mvf);
  const sminY = f((from.y < to.y ? from.y : to.y) - mvf);
  const smaxX = f((from.x > to.x ? from.x : to.x) + mvf);
  const smaxY = f((from.y > to.y ? from.y : to.y) + mvf);
  if (smaxX < pminX || sminX > pmaxX || smaxY < pminY || sminY > pmaxY) return false;
  const step = maxf(minf(b[2], b[3]) * 0.25, 8.0);
  // maxi(1, int(ceil(d / step))): an INF / NaN distance (float32 overflow) is int() ->
  // INT64_MIN -> ONE sample in Godot; Math.trunc would loop forever.
  const samples = Math.max(1, gdInt(Math.ceil(dist(from, to) / step)));
  const dx = f(to.x - from.x);
  const dy = f(to.y - from.y);
  const at: V = { x: 0, y: 0 }; // one sample position, rewritten per sample (pm is this call's own)
  pm.pos = at;
  for (let i = 1; i <= samples; i++) {
    // lerp(from, to, i / samples)
    const w = f(i / samples);
    at.x = f(from.x + f(dx * w));
    at.y = f(from.y + f(dy * w));
    if (pmOverlapsPiecePx(pm, piece)) return true;
  }
  return false;
}

/**
 * TerrainManager.can_move_through_11e: 13.06 horizontal traversal. With a model the
 * base is swept (shape-aware); without one the centre line is tested.
 */
export function canMoveThrough11e(
  keywords: readonly string[],
  from: Point,
  to: Point,
  features: readonly TerrainPiece[],
  extraKeywords: readonly string[] = [],
  model: GeomModel | null = null,
  edition: Edition = 11,
): { allowed: boolean; blockers: string[] } {
  if (edition < 11) return { allowed: true, blockers: [] };
  const kws = upperKeywords(keywords, extraKeywords);
  if (passesDense(kws)) return { allowed: true, blockers: [] };
  const limit = denseHeightLimit(kws);
  const a = toPx(from);
  const b = toPx(to);
  const blockers: string[] = [];
  const stable = stablePx.get(features);
  for (let i = 0; i < features.length; i++) {
    const piece = features[i];
    if (!isSolidBlocker(piece, limit)) continue;
    const pc = pxPieceAt(features, stable, i);
    const hit = isEmptyModel(model) ? lineCrossesPolygonEdgesPx(a, b, pc.poly) : sweptBaseHitsPiece(model!, a, b, pc);
    if (hit) blockers.push(blockerId(piece));
  }
  return { allowed: blockers.length === 0, blockers };
}

/** TerrainManager.solid_terrain_endpoint_blocker_11e: first solid dense feature the base overlaps, or "". */
export function solidEndpointBlocker11e(
  model: GeomModel,
  keywords: readonly string[],
  features: readonly TerrainPiece[],
  extraKeywords: readonly string[] = [],
  edition: Edition = 11,
): string {
  if (edition < 11) return '';
  const kws = upperKeywords(keywords, extraKeywords);
  if (passesDense(kws)) return '';
  const limit = denseHeightLimit(kws);
  const pm = prepModel(model);
  const stable = stablePx.get(features);
  for (let i = 0; i < features.length; i++) {
    const piece = features[i];
    if (!isSolidBlocker(piece, limit)) continue;
    if (pmOverlapsPiecePx(pm, pxPieceAt(features, stable, i))) return blockerId(piece);
  }
  return '';
}

export interface CollisionSettings {
  /** SettingsService.disable_vehicle_collision ("Ignore collisions for VEHICLE models") */
  disableVehicleCollision?: boolean;
}

/**
 * Measurement.model_overlaps_any_wall: end-of-move legality. Authored wall segments
 * always block; at 11e, solid dense features the keywords cannot traverse block too.
 */
export function overlapsAnyWall(
  model: GeomModel,
  keywords: readonly string[],
  features: readonly TerrainPiece[],
  settings: CollisionSettings = {},
  edition: Edition = 11,
): boolean {
  if (settings.disableVehicleCollision && keywords.includes('VEHICLE')) return false;
  const pm = prepModel(model);
  for (const piece of features) {
    for (const w of piece.walls ?? []) {
      if (shapeHitsSegmentPx(pm.shape, pm.pos, pm.rot, toPx(w.start), toPx(w.end))) return true;
    }
  }
  return solidEndpointBlocker11e(model, keywords, features, [], edition) !== '';
}

// ── movement / charge penalties (legacy, still called at 11e) ────────────

/**
 * TerrainManager.can_unit_move_through_terrain: `can_move.get(keyword, false)` per keyword.
 * Own keys only: a plain `cm[k]` lookup would read Object.prototype for keywords such as
 * "constructor" / "__proto__" / "toString" and wrongly let the unit through (geometry-fuzz).
 */
function canUnitMoveThroughTerrain(keywords: readonly string[], piece: TerrainPiece): boolean {
  const cm = piece.can_move_through ?? {};
  return keywords.some((k) => Object.prototype.hasOwnProperty.call(cm, k) && !!cm[k]);
}

/**
 * The pieces that can add the difficult-ground penalty for these keywords (difficult_ground, and the unit
 * cannot move through them), in piece order. Kept per stable terrain array and keyword set (the AI asks for
 * the same unit's keywords on every candidate move); another array is filtered per call.
 */
const penalising = new WeakMap<readonly TerrainPiece[], Map<string, PxPiece[]>>();
function penalisingPieces(features: readonly TerrainPiece[], keywords: readonly string[]): PxPiece[] {
  const px = prepPieces(features);
  const pick = (): PxPiece[] => px.filter((pc) => hasTrait(pc.src, 'difficult_ground') && !canUnitMoveThroughTerrain(keywords, pc.src));
  if (!stablePx.has(features)) return pick();
  // Perf: the last keyword list asked for these features, compared by content (the AI asks for the same unit's
  // keywords on every candidate move), before the joined-key lookup.
  const last = lastPenalising.get(features);
  if (last !== undefined && sameStrings(last.keywords, keywords)) return last.list;
  let byKw = penalising.get(features);
  if (byKw === undefined) penalising.set(features, (byKw = new Map()));
  const key = keywords.join('\u0001');
  let list = byKw.get(key);
  if (list === undefined) byKw.set(key, (list = pick()));
  lastPenalising.set(features, { keywords: keywords.slice(), list });
  return list;
}
const lastPenalising = new WeakMap<readonly TerrainPiece[], { keywords: readonly string[]; list: PxPiece[] }>();
function sameStrings(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

/** The slack of the bounding-box rejects below (px): far above the rounding of the exact tests at board scale. */
const BOX_SLACK_PX = 0.01;
/** A px piece's polygon bounding box, once per piece object (its poly does not change). */
const pieceBoxes = new WeakMap<PxPiece, { minX: number; maxX: number; minY: number; maxY: number }>();
function pieceBoxPx(pc: PxPiece): { minX: number; maxX: number; minY: number; maxY: number } {
  let bx = pieceBoxes.get(pc);
  if (bx === undefined) {
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (const v of pc.poly) {
      if (v.x < minX) minX = v.x;
      if (v.x > maxX) maxX = v.x;
      if (v.y < minY) minY = v.y;
      if (v.y > maxY) maxY = v.y;
    }
    pieceBoxes.set(pc, (bx = { minX, maxX, minY, maxY }));
  }
  return bx;
}

/** TerrainManager.calculate_movement_terrain_penalty (inches). */
export function movementTerrainPenalty(
  from: Point,
  to: Point,
  hasFly: boolean,
  keywords: readonly string[],
  features: readonly TerrainPiece[],
  log?: GeomLog,
): number {
  if (hasFly) {
    if (log) log('[TerrainManager] FLY unit ignores difficult ground during movement');
    return 0.0;
  }
  const a = toPx(from);
  const b = toPx(to);
  let total = 0.0;
  if (!log) {
    // Without a log, only a piece that can add the penalty needs its geometry: difficult ground the unit
    // cannot move through. The others' inside / crossing tests only feed the log lines below. Same pieces,
    // same order, same sum (SIM perf, wave 13: the AI3-MOVE-TERRAIN fix prices every candidate move this way).
    // Perf (not in Godot): a piece whose px bounding box is clear of the segment's (by > 0.01 px) can neither
    // contain an end point nor have an edge the segment crosses; its tests are skipped, same sum.
    const sx0 = Math.min(a.x, b.x) - BOX_SLACK_PX, sx1 = Math.max(a.x, b.x) + BOX_SLACK_PX;
    const sy0 = Math.min(a.y, b.y) - BOX_SLACK_PX, sy1 = Math.max(a.y, b.y) + BOX_SLACK_PX;
    for (const pc of penalisingPieces(features, keywords)) {
      const bx = pieceBoxPx(pc);
      if (sx1 < bx.minX || sx0 > bx.maxX || sy1 < bx.minY || sy0 > bx.maxY) continue;
      if (pointInPiecePx(a, pc) || pointInPiecePx(b, pc) || lineCrossesPolygonEdgesPx(a, b, pc.poly)) total += DIFFICULT_GROUND_PENALTY_INCHES;
    }
    return total;
  }
  // prepPieces: the same polyToPx(piece.polygon ?? []) per piece, kept for stable terrain.
  for (const pc of prepPieces(features)) {
    const piece = pc.src;
    const poly = pc.poly;
    const startsInside = pointInPiecePx(a, pc);
    const endsInside = pointInPiecePx(b, pc);
    const crosses = lineCrossesPolygonEdgesPx(a, b, poly);
    if (!crosses && !startsInside && !endsInside) continue;
    if (log) log(`[TerrainManager] Movement path interacts with ${piece.id ?? 'unknown'}: no height penalty (ground floor)`);
    if (hasTrait(piece, 'difficult_ground')) {
      if (canUnitMoveThroughTerrain(keywords, piece)) {
        if (log) log(`[TerrainManager] ${piece.id ?? 'unknown'} traversable by unit — no difficult ground penalty (moves through freely)`);
      } else {
        total += DIFFICULT_GROUND_PENALTY_INCHES;
        if (log) log(`[TerrainManager] Difficult ground penalty for ${piece.id ?? 'unknown'}: +${DIFFICULT_GROUND_PENALTY_INCHES}"`);
      }
    }
  }
  return total;
}

/** TerrainManager._get_terrain_crossing_distance in px (edge hits via `!= null`, edge order). */
export function terrainCrossingDistancePx(from: V, to: V, poly: readonly V[]): number {
  if (poly.length === 0) return 0.0;
  const hits: V[] = [];
  for (let i = 0; i < poly.length; i++) {
    const r = segmentIntersectsSegmentPx(from, to, poly[i], poly[(i + 1) % poly.length]);
    if (r !== null) hits.push(r);
  }
  if (hits.length >= 2) return dist(hits[0], hits[1]);
  if (hits.length === 1) {
    if (isPointInPolygonPx(from, poly)) return dist(from, hits[0]);
    if (isPointInPolygonPx(to, poly)) return dist(to, hits[0]);
    return 0.0;
  }
  if (isPointInPolygonPx(from, poly) && isPointInPolygonPx(to, poly)) return dist(from, to);
  return 0.0;
}

export function terrainCrossingDistance(from: Point, to: Point, poly: readonly Point[]): number {
  return terrainCrossingDistancePx(toPx(from), toPx(to), polyToPx(poly)) / 40;
}

function passesDenseFeature11e(keywords: readonly string[], piece: TerrainPiece, edition: Edition): boolean {
  if (edition < 11 || keywords.length === 0) return false;
  if (categoryOf(piece) !== 'dense') return false;
  return passesDense(upperKeywords(keywords, []));
}

/** TerrainManager.calculate_charge_terrain_penalty (inches). */
export function chargeTerrainPenalty(
  from: Point,
  to: Point,
  hasFly: boolean,
  keywords: readonly string[],
  features: readonly TerrainPiece[],
  edition: Edition = 11,
  log?: GeomLog,
): number {
  const a = toPx(from);
  const b = toPx(to);
  let total = 0.0;
  // prepPieces: the same polyToPx(piece.polygon ?? []) per piece, kept for stable terrain.
  for (const pc of prepPieces(features)) {
    const piece = pc.src;
    const id = piece.id ?? 'unknown';
    const poly = pc.poly;
    const startsInside = pointInPiecePx(a, pc);
    const endsInside = pointInPiecePx(b, pc);
    const crosses = lineCrossesPolygonEdgesPx(a, b, poly);
    if (!crosses && !startsInside && !endsInside) continue;
    const traverse = canUnitMoveThroughTerrain(keywords, piece) || passesDenseFeature11e(keywords, piece, edition);
    const whollyInside = startsInside && endsInside && !crosses;
    if (traverse) {
      if (log) log(`[TerrainManager] Charge: ${id} traversable by unit — no height penalty (ground floor)`);
    } else if (whollyInside) {
      if (log) log(`[TerrainManager] Charge segment wholly inside ${id}: no height penalty (ground floor)`);
    } else {
      const fromInside = poly.length > 0 && startsInside;
      const toInside = poly.length > 0 && endsInside;
      const h = legacyHeightInches(piece);
      if (h > 2.0) {
        if (hasFly) {
          const crossIn = terrainCrossingDistancePx(a, b, poly) / 40;
          const diagonal = Math.sqrt(h * h + crossIn * crossIn);
          const pen = diagonal - crossIn;
          total += pen;
          if (log) log(`[TerrainManager] FLY terrain penalty for ${id}: diagonal=${diagonal.toFixed(1)}" cross=${crossIn.toFixed(1)}" penalty=${pen.toFixed(1)}"`);
        } else {
          const mult = fromInside || toInside ? 1.0 : 2.0;
          total += h * mult;
          if (log) log(`[TerrainManager] Terrain penalty for ${id}: ${(h * mult).toFixed(1)}" (height=${h.toFixed(1)}")`);
        }
      } else if (log) {
        log(`[TerrainManager] Charge path interacts with ${id}: no height penalty (height <= 2")`);
      }
    }
    if (!hasFly && hasTrait(piece, 'difficult_ground')) {
      if (traverse) {
        if (log) log(`[TerrainManager] Charge: ${id} traversable by unit — no difficult ground penalty`);
      } else {
        total += DIFFICULT_GROUND_PENALTY_INCHES;
        if (log) log(`[TerrainManager] Difficult ground penalty for ${id}: +${DIFFICULT_GROUND_PENALTY_INCHES}"`);
      }
    }
  }
  return total;
}

// ── 13.08 benefit of cover ───────────────────────────────────────────────

export interface CoverHooks {
  /**
   * Ability short-circuits Godot checks first (Stealth 24.33, Ork Kill Kommanda /
   * Smoky Gubbinz). Injected by the rules layer; geometry has no ability data.
   */
  grantsCover?: (unit: GeomUnit, attacker: GeomModel | null) => boolean;
}

/**
 * TerrainManager.unit_has_cover_11e: every alive model is INFANTRY/BEASTS/SWARM within
 * a terrain area, or (attacker given) not fully visible to the attacker.
 */
export function unitHasCover11e(
  unit: GeomUnit,
  attacker: GeomModel | null,
  features: readonly TerrainPiece[],
  hooks: CoverHooks = {},
  edition: Edition = 11,
): boolean {
  if (edition < 11) return false;
  if (hooks.grantsCover && hooks.grantsCover(unit, attacker)) return true;
  const kws = unit.meta?.keywords ?? [];
  const qualifiesKw = ['INFANTRY', 'BEASTS', 'SWARM'].some((k) => kws.includes(k));
  const pieces = prepPieces(features);
  const groupMap = buildAreaGroupMap(features);
  const hasAttacker = !isEmptyModel(attacker);
  let any = false;
  for (const m of unit.models ?? []) {
    if (m.alive === false) continue;
    any = true;
    const p = modelVecPx(m);
    if (p === null) return false;
    const inArea = qualifiesKw && areaAtPx(p, pieces) !== null;
    let nfv = false;
    if (hasAttacker) {
      const v = visibilityLines11ePx(attacker!, m, pieces, groupMap);
      nfv = !(v.total > 0 && v.clear === v.total);
    }
    if (!(inArea || nfv)) return false;
  }
  return any;
}

