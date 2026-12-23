// Visibility for targeting (checklist 2.2): base-aware model LoS (memoised),
// the 11e HIDDEN gate (13.09), unit-to-unit sight lines and weapon visibility.
// Godot: RulesEngine.gd _has_los_to_target_unit (:6618), unit_sight_line (:6652),
// _check_target_visibility (:6755), LoS memo (:6818-6870), _check_line_of_sight
// (:6871); TerrainManager.gd is_model_hidden (:999), hidden_model_visible_to
// (:1047), detection_range_inches_for (:1061), detection_range_base_inches (:1093).
//
// Godot reads TerrainManager.terrain_features and the live GameState (battle
// round, active player) for the hidden gate; here both come from the board
// (rawTerrain, board.meta), which is the same data in a game. A full game
// state has no top-level terrain_features, so Godot's rules functions reach
// TerrainManager's copy through their empty-board fallback; here that is
// state.board.terrain_features (rawTerrain).
//
// LoS memo: Godot keys it by a "%s"-formatted string of the model geometry and
// drops it when the terrain array's identity changes. Here it is a per-context
// Map per terrain array (WeakMap), keyed by the exact numbers (Godot's
// formatted Vector2 can make two nearly equal positions share an entry; that
// cache collision is not reproduced).

import { isContentTracked, isTrackedState, stateEpoch, terrainVersion } from '../core/epoch.ts';
import { distSq, isZero } from '../compat/f32.ts';
import type { V } from '../compat/f32.ts';
import { gdFormat, str } from '../compat/format.ts';
import { buildPairContext, buildPairContextPx, lineClear11ePxShared, lineOfSight11e, lineOfSight11ePx, losShape, samplePointsPx } from '../geometry/los.ts';
import { buildAreaGroupMap, registerStableTerrain, categoryOf, modelTerrainKey, modelTerrainPx, obscuredByDense11e, piecesModelWithin, pointInPiecePx, prepPieces } from '../geometry/terrain.ts';
import type { ModelTerrainPx, PxPiece, TerrainPiece } from '../geometry/terrain.ts';
import type { GeomModel, Shape } from '../geometry/bases.ts';
import type { PairContext11e } from '../geometry/los.ts';
import { pxToInches } from '../geometry/bases.ts';
import { toPx } from '../compat/f32.ts';
import { modelDistancePxState } from './state-geometry.ts';
import { geomModel, modelPosPx, terrainPieceInches } from './targeting-geometry.ts';
import { get, truthy, vInt } from '../effects/variant.ts';
import type { Dict } from '../effects/variant.ts';
import type { HookEnv } from '../codex/hooks.ts';
import type { RulesLog } from './engagement.ts';

/** Per-context caches (never serialised; plan §2.3 rule 5). */
export interface TargetingMemo {
  /** terrain array -> (shooter geometry key -> target geometry key -> has_los) */
  los: WeakMap<object, LosTable>;
  /** terrain array -> the pieces in inches, as px kernels, area groups, px bounding boxes */
  terrain: WeakMap<object, PreparedTerrain>;
}

export function createTargetingMemo(): TargetingMemo {
  return { los: new WeakMap(), terrain: new WeakMap() };
}

/** What the visibility functions read besides the board. */
export interface VisibilityDeps {
  memo: TargetingMemo;
  /** Codex hooks + live state; undefined = codex-free (every hook neutral). */
  env?: HookEnv;
  log?: RulesLog;
}

/** GameConstants: 13.09 detection range, Gone to Ground, floor. */
export const HIDDEN_DETECTION_RANGE_INCHES = 15.0;
export const GONE_TO_GROUND_PENALTY_INCHES = 3.0;
export const DETECTION_RANGE_FLOOR_INCHES = 9.0;

/** One terrain array prepared for the LoS kernels. */
export interface PreparedTerrain {
  pieces: TerrainPiece[];
  px: PxPiece[];
  groupMap: Map<string, string>;
  /** per px piece: [minX, minY, maxX, maxY] over its polygon and wall ends (px); null = nothing to hit */
  boxes: Array<[number, number, number, number] | null>;
  /**
   * per px piece: 4 numbers (minX, minY, maxX, maxY) per polygon edge and per wall: the box of
   * that segment extended by its own length at both ends, grown by BOX_SLACK_PX (edgeBoxes: a
   * line that meets none of them hits no edge or wall of the piece); null = no edge, no wall
   */
  edgeBoxes: Array<Float64Array | null>;
  /** per px piece: its point-in-polygon ray inputs (pieceRay); null = the test is always false (< 3 vertices) */
  rays: Array<PieceRay | null>;
}

/** The boxes a line must meet to hit an edge or wall of the piece (see enhancedHasLos). */
function edgeBoxes(p: PxPiece): Float64Array | null {
  const segs: number[] = [];
  const poly = p.poly;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    segs.push(a.x, a.y, b.x, b.y);
  }
  for (const w of p.src.walls ?? []) {
    const a = w.start ? toPx(w.start) : { x: 0, y: 0 };
    const b = w.end ? toPx(w.end) : { x: 0, y: 0 };
    segs.push(a.x, a.y, b.x, b.y);
  }
  if (segs.length === 0) return null;
  const out = new Float64Array(segs.length);
  for (let k = 0; k < segs.length; k += 4) {
    const dx = Math.abs(segs[k + 2] - segs[k]) + BOX_SLACK_PX;
    const dy = Math.abs(segs[k + 3] - segs[k + 1]) + BOX_SLACK_PX;
    out[k] = Math.min(segs[k], segs[k + 2]) - dx;
    out[k + 1] = Math.min(segs[k + 1], segs[k + 3]) - dy;
    out[k + 2] = Math.max(segs[k], segs[k + 2]) + dx;
    out[k + 3] = Math.max(segs[k + 1], segs[k + 3]) + dy;
  }
  return out;
}

/** Whether the box [x0, y0] - [x1, y1] meets one of `boxes` (edgeBoxes). */
function meetsAny(boxes: Float64Array, x0: number, y0: number, x1: number, y1: number): boolean {
  for (let k = 0; k < boxes.length; k += 4) {
    if (!(boxes[k] > x1 || boxes[k + 2] < x0 || boxes[k + 1] > y1 || boxes[k + 3] < y0)) return true;
  }
  return false;
}

/**
 * Geometry2D.is_point_in_polygon's inputs that do not depend on the point: the polygon's bbox
 * [ox, oy] - [fx, fy] and the far point every ray goes to (same float32 steps as
 * isPointInPolygonPx / preparePolygonPx).
 */
interface PieceRay { ox: number; oy: number; fx: number; fy: number; qx: number; qy: number }

const FAR_MUL_X = Math.fround(1.221313);
const FAR_MUL_Y = Math.fround(1.512312);

function pieceRay(p: PxPiece): PieceRay | null {
  const poly = p.poly;
  if (poly.length < 3) return null;
  let fx = -1e20;
  let fy = -1e20;
  let ox = 1e20;
  let oy = 1e20;
  for (const q of poly) {
    fx = fx > q.x ? fx : q.x;
    fy = fy > q.y ? fy : q.y;
    ox = ox < q.x ? ox : q.x;
    oy = oy < q.y ? oy : q.y;
  }
  const f = Math.fround;
  return { ox, oy, fx, fy, qx: f(fx + f(f(fx - ox) * FAR_MUL_X)), qy: f(fy + f(f(fy - oy) * FAR_MUL_Y)) };
}

/**
 * Whether is_point_in_polygon(p, piece) can be true by the ray bound of godot2d.ts rayMissesBox
 * (AI3 724bf7ced): an edge hit lies on the ray p -> far point at a ray parameter in [-1, 2]
 * (the 1e-5 side slack), so when that extended ray misses the polygon bbox grown by 1 px the
 * answer is false. Not finite or beyond +-1e5 px: no claim (true). Note the answer can be true
 * for a point well outside the polygon (a ray through a vertex counts twice), which is why the
 * LoS prefilter below asks this and not "is p in the bbox".
 */
function rayMayReach(px: number, py: number, r: PieceRay): boolean {
  const L = 1.0e5;
  if (!(Math.abs(px) <= L && Math.abs(py) <= L && Math.abs(r.qx) <= L && Math.abs(r.qy) <= L
    && Math.abs(r.ox) <= L && Math.abs(r.oy) <= L && Math.abs(r.fx) <= L && Math.abs(r.fy) <= L)) return true;
  // Liang-Barsky: p + s (q - p), s in [-1, 2], against the bbox grown by 1 px.
  const dx = r.qx - px;
  const dy = r.qy - py;
  let s0 = -1.0;
  let s1 = 2.0;
  for (let k = 0; k < 4; k++) {
    const q = k === 0 ? -dx : k === 1 ? dx : k === 2 ? -dy : dy;
    const rr = k === 0 ? px - (r.ox - 1.0) : k === 1 ? r.fx + 1.0 - px : k === 2 ? py - (r.oy - 1.0) : r.fy + 1.0 - py;
    if (q === 0) {
      if (rr < 0) return false;
    } else {
      const t = rr / q;
      if (q < 0) {
        if (t > s1) return false;
        if (t > s0) s0 = t;
      } else {
        if (t < s0) return false;
        if (t < s1) s1 = t;
      }
    }
  }
  return s0 <= s1;
}

const NO_TERRAIN: PreparedTerrain = { pieces: [], px: [], groupMap: new Map(), boxes: [], edgeBoxes: [], rays: [] };

function pieceBox(p: PxPiece): [number, number, number, number] | null {
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  const take = (x: number, y: number): void => {
    if (x < x0) x0 = x;
    if (y < y0) y0 = y;
    if (x > x1) x1 = x;
    if (y > y1) y1 = y;
  };
  for (const v of p.poly) take(v.x, v.y);
  for (const w of p.src.walls ?? []) {
    take(w.start ? toPx(w.start).x : 0, w.start ? toPx(w.start).y : 0);
    take(w.end ? toPx(w.end).x : 0, w.end ? toPx(w.end).y : 0);
  }
  return x0 === Infinity ? null : [x0, y0, x1, y1];
}

/**
 * The prepared terrain of a state the pipeline runs on (core/epoch.ts isContentTracked, inside the
 * pipeline too: it reads the terrain alone), shared by every caller and kept
 * until a new terrain array or terrainVersion; registered with geometry as stable terrain
 * (prepPieces / buildAreaGroupMap / per-model piece flags reuse it).
 */
const sharedPrepared = new WeakMap<object, { raw: unknown[]; version: number; pt: PreparedTerrain }>();

export function prepared(board: Dict, memo: TargetingMemo): PreparedTerrain {
  const raw = rawTerrain(board);
  if (raw === null) return NO_TERRAIN;
  // Keyed on the terrain alone (array + terrainVersion): shared inside the pipeline too (core/epoch.ts isContentTracked).
  if (isContentTracked(board)) {
    const version = terrainVersion(board);
    const e = sharedPrepared.get(board);
    if (e !== undefined && e.raw === raw && e.version === version) return e.pt;
    const pieces = (raw as Dict[]).map(terrainPieceInches);
    const px = prepPieces(pieces);
    const boxes = px.map(pieceBox);
    const pt: PreparedTerrain = { pieces, px, groupMap: buildAreaGroupMap(pieces), boxes, edgeBoxes: px.map(edgeBoxes), rays: px.map(pieceRay) };
    registerStableTerrain(pt.pieces, pt.px, pt.groupMap);
    sharedPrepared.set(board, { raw, version, pt });
    return pt;
  }
  let hit = memo.terrain.get(raw);
  if (hit === undefined) {
    const pieces = (raw as Dict[]).map(terrainPieceInches);
    const px = prepPieces(pieces);
    const boxes = px.map(pieceBox);
    hit = { pieces, px, groupMap: buildAreaGroupMap(pieces), boxes, edgeBoxes: px.map(edgeBoxes), rays: px.map(pieceRay) };
    // Built here and owned by the memo (never written): stable terrain for geometry too, so
    // callers handed `pieces` (terrainOf: the AI's terrain port) reuse these px pieces.
    registerStableTerrain(hit.pieces, hit.px, hit.groupMap);
    memo.terrain.set(raw, hit);
  }
  return hit;
}

/** Per prepared terrain: model footprint by modelTerrainKey (position + base size; capped). */
const modelTerrainMemo = new WeakMap<PreparedTerrain, Map<string, ModelTerrainPx | null>>();

/** modelTerrainPx over the prepared pieces, memoised per terrain on the model's position and base. */
function modelTerrain(m: GeomModel, pt: PreparedTerrain): ModelTerrainPx | null {
  const key = modelTerrainKey(m);
  if (key === null) return null;
  let table = modelTerrainMemo.get(pt);
  if (table === undefined) {
    table = new Map();
    modelTerrainMemo.set(pt, table);
  }
  let hit = table.get(key);
  if (hit === undefined) {
    hit = modelTerrainPx(m, pt.px);
    if (table.size < 100000) table.set(key, hit);
  }
  return hit;
}

/** buildPairContextPx(shooter, target, pt.px, pt.groupMap) from the two models' cached footprints. */
function pairContextOf(shooter: GeomModel, target: GeomModel, pt: PreparedTerrain): PairContext11e {
  const excludeGroups = new Set<string>();
  const excludeFeatureIds = new Set<string>();
  for (const m of [shooter, target]) {
    const t = modelTerrain(m, pt);
    if (t === null) continue;
    for (const p of t.overlap) excludeGroups.add(pt.groupMap.get(p.id) ?? 'id:' + p.id);
    for (const id of t.centerIn) excludeFeatureIds.add(id);
  }
  return {
    groupMap: pt.groupMap,
    excludeGroups,
    excludeFeatureIds,
    groundLevel: Number(shooter.elevation_inches ?? 0.0) < 3.0 && Number(target.elevation_inches ?? 0.0) < 3.0,
  };
}

/**
 * The terrain array the rules read: board.terrain_features, or, when the board
 * has none (a full game state keeps it under state.board), what Godot's
 * TerrainManager fallback holds in a game: state.board.terrain_features.
 */
export function rawTerrain(board: Dict): unknown[] | null {
  const top = get(board, 'terrain_features', null);
  if (Array.isArray(top) && top.length > 0) return top;
  const nested = get(get(board, 'board', {}), 'terrain_features', null);
  if (Array.isArray(nested) && nested.length > 0) return nested;
  return null;
}

/** The rules' terrain as geometry pieces (inches), converted once per terrain array. */
export function terrainOf(board: Dict, memo: TargetingMemo): TerrainPiece[] {
  return prepared(board, memo).pieces;
}

/** Slack (px) around the bounding boxes: far above the float32 errors at board scale (~1e-3 px). */
const BOX_SLACK_PX = 2.0;

/**
 * EnhancedLineOfSight.check_enhanced_visibility(...).has_los at 11e: the centre
 * line, then every shooter sample x target sample in generation order; the
 * first clear line wins. Same kernels as geometry's checkVisibility, without
 * its debug outputs (attempted lines, the blocker union over every line), and
 * each pair only tests the pieces that one of its lines can touch:
 * - Edges and walls. A line a-b (the precise side of segment_intersects_segment) hits an edge
 *   or wall c-d (the side with the 1e-5 slack) only at a point of a-b that lies on c-d's line
 *   at a parameter in [-1, 2] (the slack lets an end through only when the ends are not on
 *   opposite sides, eqApprox-bounded): within one edge extent of the edge. So a piece whose
 *   box, grown by its own width / height (+ BOX_SLACK_PX), misses the box of all the pair's
 *   lines cannot be hit. (Not the plain box: a line nearly collinear with an edge can hit it
 *   up to an edge length past its end.)
 * - End points. A piece no line can hit is touched only by a line with an end point inside
 *   it, and is_point_in_polygon can be true for a point outside the polygon (a ray through a
 *   vertex counts twice), so such a piece is kept when some end point tests inside it
 *   (endPointInside: the same kernel, asked here first).
 */
export function enhancedHasLos(shooterModel: Dict, targetModel: Dict, pt: PreparedTerrain): boolean {
  const sPos = modelPosPx(shooterModel);
  const tPos = modelPosPx(targetModel);
  if (isZero(sPos) || isZero(tPos)) return false;
  const sg = geomModel(shooterModel);
  const tg = geomModel(targetModel);
  const sShape = losShape(sg);
  const tShape = losShape(tg);
  const sRot = sg.rotation ?? 0.0;
  const tRot = tg.rotation ?? 0.0;
  const sp = samplePointsPx(sShape, sPos, sRot, tShape, tPos, tRot);
  const ctx = pairContextOf(sg, tg, pt); // = buildPairContextPx(sg, tg, pt.px, pt.groupMap)
  let x0 = Math.min(sPos.x, tPos.x);
  let y0 = Math.min(sPos.y, tPos.y);
  let x1 = Math.max(sPos.x, tPos.x);
  let y1 = Math.max(sPos.y, tPos.y);
  for (const v of sp.shooter.concat(sp.target)) {
    if (v.x < x0) x0 = v.x;
    if (v.y < y0) y0 = v.y;
    if (v.x > x1) x1 = v.x;
    if (v.y > y1) y1 = v.y;
  }
  // Point-in-piece answers of each model's sample points, kept across pairs (modelPipTable).
  const sTab = modelPipTable(pt, sampleKey(sShape, sPos, sRot, sp.density), sp.shooter.length);
  const tTab = modelPipTable(pt, sampleKey(tShape, tPos, tRot, sp.density), sp.target.length);
  const near: PxPiece[] = [];
  const nearIx: number[] = [];
  const grown: Array<Float64Array | null> = [];
  for (let i = 0; i < pt.px.length; i++) {
    if (pt.boxes[i] === null) continue;
    const g = pt.edgeBoxes[i];
    if (!(g !== null && meetsAny(g, x0, y0, x1, y1))) {
      // No line of the pair can hit an edge or wall: the piece counts only if an end point tests inside it.
      const r = pt.rays[i];
      if (r === null || !(anyInsideCached(pt, i, r, sp.shooter, sTab) || anyInsideCached(pt, i, r, sp.target, tTab))) continue;
    }
    near.push(pt.px[i]);
    nearIx.push(i);
    grown.push(g);
  }
  // The end-point tables are the models' own (slot j * P + piece index): no copy per pair.
  const P = pt.px.length;
  // = lineClear11ePx (the centre line, sample point 0 of each model), through the shared form (same answers: los-shared-endpoints.test.ts).
  if (lineClear11ePxShared(sPos, tPos, near, ctx, sTab, tTab, grown, nearIx, 0, 0)) return true;
  // The sample lines share their end points: one point-in-piece table row per sample point.
  for (let a = 0; a < sp.shooter.length; a++) {
    for (let j = 0; j < sp.target.length; j++) {
      if (lineClear11ePxShared(sp.shooter[a], sp.target[j], near, ctx, sTab, tTab, grown, nearIx, a * P, j * P)) return true;
    }
  }
  return false;
}

/**
 * Perf (not in Godot): point-in-piece answers of one model's sample points, per prepared terrain,
 * kept across pairs and epochs. pointInPiecePx is a pure function of the point and the polygon,
 * and the key holds everything shapeSamplePx builds the points from (density, position, rotation,
 * shape), so a hit is the same answer. Per sample point j and piece i: table[j * P + i] = 0 unknown,
 * 1 outside, 2 inside; row n (after the points): whether ANY point tests inside (same codes).
 */
const modelPipCache = new WeakMap<PreparedTerrain, Map<string, Uint8Array>>();
const MODEL_PIP_CACHE_MAX = 50000;

function modelPipTable(pt: PreparedTerrain, key: string, n: number): Uint8Array {
  let m = modelPipCache.get(pt);
  if (m === undefined) {
    m = new Map();
    modelPipCache.set(pt, m);
  }
  let t = m.get(key);
  if (t === undefined) {
    if (m.size >= MODEL_PIP_CACHE_MAX) m.clear();
    t = new Uint8Array((n + 1) * pt.px.length);
    m.set(key, t);
  }
  return t;
}

/** A number as a key part: distinct doubles give distinct text (-0 too). */
const nk = (x: number): string => (Object.is(x, -0) ? '-0' : String(x));

function sampleKey(shape: Shape, pos: V, rot: number, density: number): string {
  const dims = shape.type === 'circular' ? nk(shape.radius) : shape.type === 'oval' ? `${nk(shape.a)},${nk(shape.b)}` : `${nk(shape.length)},${nk(shape.width)}`;
  return `${density}|${nk(pos.x)}|${nk(pos.y)}|${nk(rot)}|${shape.type}|${dims}`;
}

/** endPointsInside(pt.px[i], r, pts[0], pts) through the model's table (rows: the points, then "any"). */
function anyInsideCached(pt: PreparedTerrain, i: number, r: PieceRay, pts: readonly V[], tab: Uint8Array): boolean {
  const P = pt.px.length;
  const anyIx = pts.length * P + i;
  if (tab[anyIx] !== 0) return tab[anyIx] === 2;
  const inside = endPointsInsideTab(pt.px[i], r, pts, tab, P, i);
  tab[anyIx] = inside ? 2 : 1;
  return inside;
}

/**
 * enhancedHasLos's piece prefilter (exported for its test): false only when no line between the
 * given end points (inside the box [x0, y0] - [x1, y1]) can touch pt.px[i] (see enhancedHasLos).
 */
export function losPieceMayBeTouched(pt: PreparedTerrain, i: number, x0: number, y0: number, x1: number, y1: number,
  sPos: V, tPos: V, shooter: readonly V[], target: readonly V[]): boolean {
  if (pt.boxes[i] === null) return false;
  const g = pt.edgeBoxes[i];
  if (g !== null && meetsAny(g, x0, y0, x1, y1)) return true;
  const r = pt.rays[i];
  return r !== null && endPointInside(pt.px[i], r, sPos, tPos, shooter, target);
}

/**
 * Whether some end point of the pair's lines (the centres, every sample) tests inside the piece
 * (pointInPiecePx, the kernel segmentTouchesPiecePx asks: a pure function of point and polygon),
 * skipping the test where rayMayReach proves it false.
 */
function endPointInside(piece: PxPiece, r: PieceRay, sPos: V, tPos: V, shooter: readonly V[], target: readonly V[]): boolean {
  return endPointsInside(piece, r, sPos, shooter) || endPointsInside(piece, r, tPos, target);
}

/** endPointsInside over pts (pts[0] = the centre), recording each point answer it computes in `tab` (modelPipTable). */
function endPointsInsideTab(piece: PxPiece, r: PieceRay, pts: readonly V[], tab: Uint8Array, P: number, i: number): boolean {
  if (!raysMayReachBox(r, pts[0], pts)) return false;
  for (let j = 0; j < pts.length; j++) {
    const ix = j * P + i;
    if (tab[ix] === 0) tab[ix] = rayMayReach(pts[j].x, pts[j].y, r) && pointInPiecePx(pts[j], piece) ? 2 : 1;
    if (tab[ix] === 2) return true;
  }
  return false;
}

/** endPointInside for one model: its centre and samples; a coarse region test first (all their extended rays). */
function endPointsInside(piece: PxPiece, r: PieceRay, c: V, pts: readonly V[]): boolean {
  if (!raysMayReachBox(r, c, pts)) return false;
  if (rayMayReach(c.x, c.y, r) && pointInPiecePx(c, piece)) return true;
  for (const v of pts) if (rayMayReach(v.x, v.y, r) && pointInPiecePx(v, piece)) return true;
  return false;
}

/** Whether some extended ray (rayMayReach) of c or a point of pts may reach the piece's grown bbox: false is a proof. */
function raysMayReachBox(r: PieceRay, c: V, pts: readonly V[]): boolean {
  let bx0 = c.x;
  let by0 = c.y;
  let bx1 = c.x;
  let by1 = c.y;
  for (const v of pts) {
    if (v.x < bx0) bx0 = v.x;
    if (v.y < by0) by0 = v.y;
    if (v.x > bx1) bx1 = v.x;
    if (v.y > by1) by1 = v.y;
  }
  // Every extended ray p + s (q - p), s in [-1, 2], of a point p of that box runs from 2p - q to
  // 2q - p, so it lies in the box of those ends over the box's corners: when that misses the
  // polygon bbox grown by 1 px, no ray reaches it (rayMayReach would say so for each point).
  const L = 1.0e5;
  if (Math.abs(bx0) <= L && Math.abs(by0) <= L && Math.abs(bx1) <= L && Math.abs(by1) <= L && Math.abs(r.qx) <= L && Math.abs(r.qy) <= L) {
    const rx0 = Math.min(2 * bx0 - r.qx, 2 * r.qx - bx1);
    const rx1 = Math.max(2 * bx1 - r.qx, 2 * r.qx - bx0);
    const ry0 = Math.min(2 * by0 - r.qy, 2 * r.qy - by1);
    const ry1 = Math.max(2 * by1 - r.qy, 2 * r.qy - by0);
    if (rx0 > r.fx + 1.0 || rx1 < r.ox - 1.0 || ry0 > r.fy + 1.0 || ry1 < r.oy - 1.0) return false;
  }
  return true;
}

function hookAny(env: HookEnv | undefined, name: 'cannot_be_hidden', unit: Dict): boolean {
  if (env === undefined) return false;
  const cache = hookCacheFor(env, unit);
  if (cache === null) return env.ctx.codex.any(name, env, unit);
  let v = cache.cannotBeHidden.get(unit);
  if (v === undefined) {
    v = env.ctx.codex.any(name, env, unit);
    cache.cannotBeHidden.set(unit, v);
  }
  return v;
}

function hookSum(env: HookEnv | undefined, name: 'detection_range_bonus', unit: Dict): number {
  if (env === undefined) return 0;
  const cache = hookCacheFor(env, unit);
  if (cache === null) return env.ctx.codex.sum(name, env, unit);
  let v = cache.detectionBonus.get(unit);
  if (v === undefined) {
    v = env.ctx.codex.sum(name, env, unit);
    cache.detectionBonus.set(unit, v);
  }
  return v;
}

/**
 * The hidden-test codex hooks (cannot_be_hidden: any; detection_range_bonus: sum, over every
 * faction's implementation), kept per (state the hooks read, its epoch, codex context, unit dict)
 * for TRACKED states only (core/epoch.ts: outside the pipeline; any applied batch or pipeline exit
 * starts a new epoch). Every implementation is a pure read of that state and the unit (flags,
 * group flags, factions; no log, no write), so within an epoch the answer is fixed. Only the live
 * state's own unit dicts are cached: a unit of a derived board (a work copy, a snapshot view) may
 * be changed without an epoch of env.state, so it is always computed.
 */
interface HookEpochCache {
  epoch: number;
  byCtx: Map<unknown, { cannotBeHidden: WeakMap<Dict, boolean>; detectionBonus: WeakMap<Dict, number> }>;
}
const hookEpochCaches = new WeakMap<object, HookEpochCache>();

function hookCacheFor(env: HookEnv, unit: Dict): { cannotBeHidden: WeakMap<Dict, boolean>; detectionBonus: WeakMap<Dict, number> } | null {
  const state = env.state as Dict;
  if (!isTrackedState(state)) return null;
  const id = get(unit, 'id', null);
  if (typeof id !== 'string' || (state.units as Dict | undefined)?.[id] !== unit) return null;
  const epoch = stateEpoch(state);
  let c = hookEpochCaches.get(state);
  if (c === undefined || c.epoch !== epoch) {
    c = { epoch, byCtx: new Map() };
    hookEpochCaches.set(state, c);
  }
  let byUnit = c.byCtx.get(env.ctx);
  if (byUnit === undefined) {
    byUnit = { cannotBeHidden: new WeakMap(), detectionBonus: new WeakMap() };
    c.byCtx.set(env.ctx, byUnit);
  }
  return byUnit;
}

// ── 13.09 HIDDEN (TerrainManager) ───────────────────────────────────────

/** TerrainManager.is_model_hidden (11e). */
export function isModelHidden(model: Dict, unit: Dict, board: Dict, deps: VisibilityDeps): boolean {
  if (hookAny(deps.env, 'cannot_be_hidden', unit)) return false; // WP-O6 BURNA BOMB
  const keywords = get(get(unit, 'meta', {}), 'keywords', []) as unknown[];
  let qualifies = false;
  for (const kw of ['INFANTRY', 'BEASTS', 'SWARM']) {
    if (keywords.includes(kw)) {
      qualifies = true;
      break;
    }
  }
  if (!qualifies) return false;
  const flags = get(unit, 'flags', {}) as Dict;
  if (truthy(get(flags, 'shot_recently', false))) return false;
  // Godot: GameState.get_battle_round() * 2 + (active_player == 1 ? 0 : 1) from the LIVE state.
  const meta = get(board, 'meta', {}) as Dict;
  const curIdx = vInt(get(meta, 'battle_round', 1)) * 2 + (vInt(get(meta, 'active_player', 0)) === 1 ? 0 : 1);
  const lastShotIdx = vInt(get(flags, 'last_shot_idx', -100));
  if (curIdx - lastShotIdx < 2) return false;
  const pt = prepared(board, deps.memo);
  const features = pt.pieces;
  // = piecesModelWithin(geomModel(model), features), from the cached footprint
  const within = (modelTerrain(geomModel(model), pt)?.overlap ?? []).map((p) => p.src);
  if (within.length === 0) return false;
  const groupMap = pt.groupMap; // buildAreaGroupMap(features), built once per terrain array
  const groups = new Set<string>();
  for (const p of within) groups.add(groupMap.get(String(p.id ?? '')) ?? '');
  for (const p of features) {
    if (groups.has(groupMap.get(String(p.id ?? '')) ?? '?') && categoryOf(p) === 'dense') return true;
  }
  return false;
}

/** TerrainManager.detection_range_base_inches: "Detection Range X\"" ability, else 15". */
export function detectionRangeBaseInches(unit: Dict): number {
  for (const ab of get(get(unit, 'meta', {}), 'abilities', []) as unknown[]) {
    let nm = '';
    if (typeof ab === 'string') nm = ab;
    else if (ab !== null && typeof ab === 'object' && !Array.isArray(ab)) nm = str(get(ab, 'name', ''));
    if (nm.toLowerCase().includes('detection range')) {
      const d = firstDigits(nm);
      if (d !== '') return Number.parseInt(d, 10);
    }
  }
  return HIDDEN_DETECTION_RANGE_INCHES;
}

/** The first run of ASCII digits (the Lone Operative X" / Detection Range X" parser). */
export function firstDigits(nm: string): string {
  let digits = '';
  for (const c of nm) {
    if (c >= '0' && c <= '9') digits += c;
    else if (digits !== '') break;
  }
  return digits;
}

/** TerrainManager.detection_range_inches_for: base, -3" Gone to Ground, codex bonuses, floor 9". */
export function detectionRangeInchesFor(model: Dict, unit: Dict, observerModel: Dict, board: Dict, deps: VisibilityDeps): number {
  let r = detectionRangeBaseInches(unit);
  if (obscuredByDense11e(geomModel(observerModel), geomModel(model), terrainOf(board, deps.memo))) r -= GONE_TO_GROUND_PENALTY_INCHES;
  r += hookSum(deps.env, 'detection_range_bonus', unit);
  return Math.max(r, DETECTION_RANGE_FLOOR_INCHES);
}

/**
 * hiddenModelVisibleTo's target-side inputs, for one read of an unchanged state: isModelHidden
 * per target model, and the target unit's detection base and codex bonus. Each is a pure read
 * (keywords / flags / meta / terrain / codex flag lookups; no log, no write) that does not depend
 * on the observer, so the pair loops of one visibility query (or one PairScan, within its epoch)
 * compute them once instead of once per model pair.
 */
interface TargetHiddenCache {
  hidden: Map<Dict, boolean>;
  known: boolean;
  base: number;
  bonus: number;
}
const newHiddenCache = (): TargetHiddenCache => ({ hidden: new Map(), known: false, base: 0, bonus: 0 });

/** = hiddenModelVisibleTo(model, unit, observerModel, board, deps), the target-side inputs from `hc`. */
function hiddenModelVisibleToCached(model: Dict, unit: Dict, observerModel: Dict, board: Dict, deps: VisibilityDeps, hc: TargetHiddenCache): boolean {
  let hidden = hc.hidden.get(model);
  if (hidden === undefined) {
    hidden = isModelHidden(model, unit, board, deps);
    hc.hidden.set(model, hidden);
  }
  if (!hidden) return true;
  const d = modelDistancePxState(observerModel, model);
  if (!hc.known) {
    hc.base = detectionRangeBaseInches(unit);
    hc.bonus = hookSum(deps.env, 'detection_range_bonus', unit);
    hc.known = true;
  }
  const base = hc.base;
  const bonus = hc.bonus;
  const far = Math.max(base + bonus, DETECTION_RANGE_FLOOR_INCHES) * 40;
  if (d > far) return false;
  const near = Math.max(base - GONE_TO_GROUND_PENALTY_INCHES + bonus, DETECTION_RANGE_FLOOR_INCHES) * 40;
  if (d <= near) return true;
  // = detectionRangeInchesFor(model, unit, observerModel, board, deps): base, -3" Gone to Ground, + bonus, floor.
  let r = base;
  if (obscuredByDense11e(geomModel(observerModel), geomModel(model), terrainOf(board, deps.memo))) r -= GONE_TO_GROUND_PENALTY_INCHES;
  r += bonus;
  return d <= Math.max(r, DETECTION_RANGE_FLOOR_INCHES) * 40;
}

/** TerrainManager.hidden_model_visible_to: a hidden model is visible only within the detection range. */
export function hiddenModelVisibleTo(model: Dict, unit: Dict, observerModel: Dict, board: Dict, deps: VisibilityDeps): boolean {
  if (!isModelHidden(model, unit, board, deps)) return true;
  // detectionRangeInchesFor with the Gone to Ground (dense terrain between) test only when its
  // answer matters: the range is one of two values (with / without the -3"), so a distance
  // within the smaller or beyond the larger decides alone. Same arithmetic as detectionRangeInchesFor.
  const d = modelDistancePxState(observerModel, model);
  const base = detectionRangeBaseInches(unit);
  const bonus = hookSum(deps.env, 'detection_range_bonus', unit);
  const far = Math.max(base + bonus, DETECTION_RANGE_FLOOR_INCHES) * 40;
  if (d > far) return false;
  const near = Math.max(base - GONE_TO_GROUND_PENALTY_INCHES + bonus, DETECTION_RANGE_FLOOR_INCHES) * 40;
  if (d <= near) return true;
  const detPx = detectionRangeInchesFor(model, unit, observerModel, board, deps) * 40;
  return d <= detPx;
}

// ── model LoS ────────────────────────────────────────────────────────────

/**
 * One model's half of the LoS table key: id, px position, base, rotation, elevation (the
 * geometry enhancedHasLos reads), the 8 values the one 16-element key it replaces held per
 * model. The table is keyed (shooter half, target half) in two levels, so each half is unique
 * on its own and a pair's entry is that of the old key.
 */
function modelKeyPart(m: Dict, p: V): string {
  return JSON.stringify([get(m, 'id', ''), p.x, p.y, get(m, 'base_mm', 32), get(m, 'base_type', ''), get(m, 'base_dimensions', {}), get(m, 'rotation', 0.0), get(m, 'elevation_inches', 0.0)]);
}

/**
 * Perf (not in Godot): each model's key half, once per model per epoch of a tracked state,
 * instead of once per pair lookup. Only for the pair scan (`stable`), whose model dicts are the
 * board's own, read within the epoch the scan was built in (the same assumption PairScan makes:
 * nothing writes them before the next epoch); a model handed in by any other caller may be a
 * dict that is edited in place, so its half is built per call, as on untracked states and in the
 * pipeline outside a withEpochCaches region.
 */
const keyPartEpoch = new WeakMap<object, { epoch: number; parts: WeakMap<Dict, string> }>();

function keyPartOf(board: Dict, m: Dict, p: V, stable: boolean): string {
  if (!stable || !isTrackedState(board)) return modelKeyPart(m, p);
  const epoch = stateEpoch(board);
  let e = keyPartEpoch.get(board);
  if (e === undefined || e.epoch !== epoch) {
    e = { epoch, parts: new WeakMap() };
    keyPartEpoch.set(board, e);
  }
  let k = e.parts.get(m);
  if (k === undefined) {
    k = modelKeyPart(m, p);
    e.parts.set(m, k);
  }
  return k;
}

/** A LoS table: shooter key half -> target key half -> has_los (`size` pairs, capped). */
export interface LosTable {
  size: number;
  rows: Map<string, Map<string, boolean>>;
}
const newLosTable = (): LosTable => ({ size: 0, rows: new Map() });

/**
 * The model-pair LoS table of a state the pipeline runs on (core/epoch.ts isContentTracked, inside
 * the pipeline too), shared by every caller instead of
 * one per TargetingMemo: a pair's answer is enhancedHasLos, a function of the terrain and the two
 * models' geometry that the key halves hold (modelKeyPart: id, px position, base, rotation, elevation; no other model,
 * flag or codex hook enters it), so it outlives every write except one that may change the
 * terrain: a new terrain array, or a write under `board` / `terrain_features` / the root
 * (terrainVersion). Models that moved or turned are new keys.
 */
const sharedLos = new WeakMap<object, { raw: unknown[]; version: number; table: LosTable }>();

function sharedLosTable(board: Dict, raw: unknown[]): LosTable {
  const version = terrainVersion(board);
  let e = sharedLos.get(board);
  if (e === undefined || e.raw !== raw || e.version !== version) {
    e = { raw, version, table: newLosTable() };
    sharedLos.set(board, e);
  }
  return e.table;
}

/**
 * RulesEngine._check_line_of_sight(from, to, board, shooter_model, target_model)
 * with both models given: EnhancedLineOfSight.check_enhanced_visibility (11e
 * base-aware sampling) memoised per terrain array. (The legacy point-to-point
 * path is only reached without models: no caller here.)
 */
export function checkLineOfSight(shooterModel: Dict, targetModel: Dict, board: Dict, deps: VisibilityDeps): boolean {
  return losLookup(shooterModel, targetModel, board, deps, false);
}

/** checkLineOfSight; `stable`: the models are the board's own dicts, read in the epoch of a PairScan (keyPartOf). */
function losLookup(shooterModel: Dict, targetModel: Dict, board: Dict, deps: VisibilityDeps, stable: boolean): boolean {
  const raw = rawTerrain(board);
  const sp = modelPosPx(shooterModel);
  const tp = modelPosPx(targetModel);
  let table: LosTable | undefined;
  let row: Map<string, boolean> | undefined;
  let tKey = '';
  if (raw !== null) {
    // Content-keyed (terrain + both models' geometry in the key): shared inside the pipeline too.
    table = isContentTracked(board) ? sharedLosTable(board, raw) : deps.memo.los.get(raw);
    if (table === undefined) {
      table = newLosTable();
      deps.memo.los.set(raw, table);
    }
    const sKey = keyPartOf(board, shooterModel, sp, stable);
    tKey = keyPartOf(board, targetModel, tp, stable);
    row = table.rows.get(sKey);
    if (row === undefined) {
      row = new Map();
      table.rows.set(sKey, row);
    } else {
      const hit = row.get(tKey);
      if (hit !== undefined) return hit;
    }
  }
  const v = enhancedHasLos(shooterModel, targetModel, prepared(board, deps.memo));
  if (table !== undefined && row !== undefined && table.size < 200000) {
    row.set(tKey, v);
    table.size++;
  }
  return v;
}

// ── unit sight lines ─────────────────────────────────────────────────────

export interface SightLine {
  has_los: boolean;
  /** px, the pair that proved sight (or the nearest pair when nothing sees) */
  from: V;
  to: V;
  /** px; blocked only, when want_block_point and terrain was found on the nearest line */
  block_at?: V;
}

/**
 * RulesEngine.unit_sight_line: model pairs nearest-first (squared float32
 * centre distance, ties in build order), hidden gate then base-aware LoS.
 */
export function unitSightLine(actorUnitId: string, targetUnitId: string, board: Dict, deps: VisibilityDeps, wantBlockPoint = true, maxPairs = 0): SightLine {
  const units = get(board, 'units', {}) as Dict;
  const actor = get(units, actorUnitId, {}) as Dict;
  const target = get(units, targetUnitId, {}) as Dict;
  const out: SightLine = { has_los: false, from: { x: 0, y: 0 }, to: { x: 0, y: 0 } };
  if (Object.keys(actor).length === 0 || Object.keys(target).length === 0) return out;
  const pairs: Array<{ d: number; am: Dict; tm: Dict; ap: V; tp: V; i: number }> = [];
  for (const am of get(actor, 'models', []) as Dict[]) {
    if (!truthy(get(am, 'alive', true))) continue;
    const ap = modelPosPx(am);
    if (isZero(ap)) continue;
    for (const tm of get(target, 'models', []) as Dict[]) {
      if (!truthy(get(tm, 'alive', true))) continue;
      const tp = modelPosPx(tm);
      if (isZero(tp)) continue;
      pairs.push({ d: distSq(ap, tp), am, tm, ap, tp, i: pairs.length });
    }
  }
  if (pairs.length === 0) return out;
  pairs.sort((a, b) => (a.d !== b.d ? a.d - b.d : a.i - b.i)); // total order: Godot's tie-break makes the sort deterministic
  const budget = maxPairs <= 0 ? pairs.length : Math.min(maxPairs, pairs.length);
  for (let i = 0; i < budget; i++) {
    const p = pairs[i];
    if (!hiddenModelVisibleTo(p.tm, target, p.am, board, deps)) continue;
    if (checkLineOfSight(p.am, p.tm, board, deps)) return { has_los: true, from: p.ap, to: p.tp };
  }
  const nearest = pairs[0];
  out.from = nearest.ap;
  out.to = nearest.tp;
  if (wantBlockPoint) {
    const blk = blockPointForLine(nearest.ap, nearest.tp, board, nearest.am, nearest.tm, deps);
    if (blk !== null) out.block_at = blk;
  }
  return out;
}

/** EnhancedLineOfSight.block_point_for_line (11e): where terrain first blocks this one line (px), or null. */
export function blockPointForLine(from: V, to: V, board: Dict, shooterModel: Dict, targetModel: Dict, deps: VisibilityDeps): V | null {
  if (isZero(modelPosPx(shooterModel)) || isZero(modelPosPx(targetModel))) return null;
  const features = terrainOf(board, deps.memo);
  const ctx = buildPairContext(geomModel(shooterModel), geomModel(targetModel), features);
  const r = lineOfSight11e({ x: from.x / 40, y: from.y / 40 }, { x: to.x / 40, y: to.y / 40 }, features, ctx, true);
  if (r.hasLos || r.blockPoint === undefined) return null;
  return toPx(r.blockPoint);
}

/** RulesEngine._has_los_to_target_unit (#371): any alive pair sees, ignoring range and Indirect Fire. */
export function hasLosToTargetUnit(actorUnitId: string, targetUnitId: string, board: Dict, deps: VisibilityDeps): boolean {
  return unitSightLine(actorUnitId, targetUnitId, board, deps, false).has_los;
}

// ── weapon visibility ────────────────────────────────────────────────────

export interface VisibilityVerdict {
  visible: boolean;
  reason: string;
}

/**
 * RulesEngine._check_target_visibility core: some alive actor model (not at
 * (0, 0)) within `rangeIn` of an alive target model (not at (0, 0)); Indirect
 * Fire needs range only; otherwise the hidden gate and base-aware LoS.
 */
/**
 * Non-Indirect checkTargetVisibilityCore, per (board, state epoch, terrain array, codex
 * context, actor unit dict, target unit dict), for TRACKED states only (core/epoch.ts:
 * states the pipeline runs on, whose every write bumps the epoch; any state change, a new
 * terrain array or a replaced unit dict starts afresh).
 *
 * The verdict is "some alive, positioned (actor, target) model pair at distance <= range
 * whose target model is not hidden from the actor model and that has LoS". The range is
 * the only input that varies between weapons and the per-pair tests (hidden, LoS) log
 * nothing, so the scan keeps the positioned pairs sorted by distance and evaluates the
 * tests lazily in that order, only as far as a query's range reaches: visible at r <=> the
 * nearest pair that passes both tests is at distance <= r. Same answer as the loop in
 * model order (which returns at its first passing pair within range), fewer tests.
 */
interface PairScan {
  /** Positioned alive pairs with a comparable distance, nearest first. */
  pairs: Array<{ am: Dict; tm: Dict; d: number }>;
  /** pairs[0 .. next) were tested and failed. */
  next: number;
  /** Distance of the nearest pair that passed, if found. */
  found: number | null;
  /** The target's hidden inputs (same epoch, same context, same target dict: shared across actors). */
  hc: TargetHiddenCache;
}
interface VisibilityEpochMemo {
  epoch: number;
  terrain: unknown[] | null;
  byCtx: Map<unknown, WeakMap<Dict, WeakMap<Dict, PairScan>>>;
  /** The target-side hidden inputs, shared by every actor's scan of that target (they do not depend on the observer). */
  hiddenByCtx: Map<unknown, WeakMap<Dict, TargetHiddenCache>>;
}
const visibilityEpochMemo = new WeakMap<object, VisibilityEpochMemo>();

function pairScanFor(board: Dict, actor: Dict, target: Dict, deps: VisibilityDeps): PairScan | null {
  if (!isTrackedState(board)) return null;
  const epoch = stateEpoch(board);
  const terrain = rawTerrain(board);
  let m = visibilityEpochMemo.get(board);
  if (m === undefined || m.epoch !== epoch || m.terrain !== terrain) {
    m = { epoch, terrain, byCtx: new Map(), hiddenByCtx: new Map() };
    visibilityEpochMemo.set(board, m);
  }
  const ctxKey = deps.env?.ctx ?? null;
  let byActor = m.byCtx.get(ctxKey);
  if (byActor === undefined) {
    byActor = new WeakMap();
    m.byCtx.set(ctxKey, byActor);
  }
  let byTarget = byActor.get(actor);
  if (byTarget === undefined) {
    byTarget = new WeakMap();
    byActor.set(actor, byTarget);
  }
  let scan = byTarget.get(target);
  if (scan === undefined) {
    const pairs: PairScan['pairs'] = [];
    for (const am of get(actor, 'models', []) as Dict[]) {
      if (!truthy(get(am, 'alive', true))) continue;
      if (isZero(modelPosPx(am))) continue;
      for (const tm of get(target, 'models', []) as Dict[]) {
        if (!truthy(get(tm, 'alive', true))) continue;
        if (isZero(modelPosPx(tm))) continue;
        const d = modelDistancePxState(am, tm);
        if (!Number.isNaN(d)) pairs.push({ am, tm, d }); // NaN is never <= a range
      }
    }
    pairs.sort((x, y) => x.d - y.d);
    let hiddenByTarget = m.hiddenByCtx.get(ctxKey);
    if (hiddenByTarget === undefined) {
      hiddenByTarget = new WeakMap();
      m.hiddenByCtx.set(ctxKey, hiddenByTarget);
    }
    let hc = hiddenByTarget.get(target);
    if (hc === undefined) {
      hc = newHiddenCache();
      hiddenByTarget.set(target, hc);
    }
    scan = { pairs, next: 0, found: null, hc };
    byTarget.set(target, scan);
  }
  return scan;
}

function scanVisible(scan: PairScan, rangePx: number, target: Dict, board: Dict, deps: VisibilityDeps): boolean {
  if (scan.found !== null) return scan.found <= rangePx;
  while (scan.next < scan.pairs.length && scan.pairs[scan.next].d <= rangePx) {
    const { am, tm, d } = scan.pairs[scan.next];
    if (hiddenModelVisibleToCached(tm, target, am, board, deps, scan.hc) && losLookup(am, tm, board, deps, true)) {
      scan.found = d;
      return true;
    }
    scan.next++;
  }
  return false;
}

export function checkTargetVisibilityCore(actor: Dict, target: Dict, rangeIn: number, isIndirect: boolean, weaponName: unknown, board: Dict, deps: VisibilityDeps): VisibilityVerdict {
  const scan = isIndirect ? null : pairScanFor(board, actor, target, deps);
  if (scan !== null) return scanVisible(scan, rangeIn * 40, target, board, deps) ? { visible: true, reason: '' } : { visible: false, reason: 'No valid targets in range and LoS' };
  return checkTargetVisibilityUncached(actor, target, rangeIn, isIndirect, weaponName, board, deps);
}

function checkTargetVisibilityUncached(actor: Dict, target: Dict, rangeIn: number, isIndirect: boolean, weaponName: unknown, board: Dict, deps: VisibilityDeps): VisibilityVerdict {
  const rangePx = rangeIn * 40;
  const hc = newHiddenCache();
  for (const am of get(actor, 'models', []) as Dict[]) {
    if (!truthy(get(am, 'alive', true))) continue;
    if (isZero(modelPosPx(am))) continue;
    for (const tm of get(target, 'models', []) as Dict[]) {
      if (!truthy(get(tm, 'alive', true))) continue;
      if (isZero(modelPosPx(tm))) continue;
      if (modelDistancePxState(am, tm) <= rangePx) {
        if (isIndirect) {
          deps.log?.(gdFormat("RulesEngine: [INDIRECT FIRE] Weapon '%s' targeting without LoS", [weaponName]));
          return { visible: true, reason: '' };
        }
        if (!hiddenModelVisibleToCached(tm, target, am, board, deps, hc)) continue;
        if (checkLineOfSight(am, tm, board, deps)) return { visible: true, reason: '' };
      }
    }
  }
  return { visible: false, reason: 'No valid targets in range and LoS' };
}

/** px -> inches (Measurement.px_to_inches). */
export function pxIn(px: number): number {
  return pxToInches(px);
}

