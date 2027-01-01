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
import { buildPairContext, buildPairContextPx, lineClearPairPx, lineOfSight11e, lineOfSight11ePx, losShape, pieceBlocksPair11e, samplePointsPx } from '../geometry/los.ts';
import { buildAreaGroupMap, registerStableTerrain, categoryOf, modelTerrainKey, modelTerrainPx, obscuredByDense11e, piecesModelWithin, pointInPiecePx, prepPieces } from '../geometry/terrain.ts';
import type { ModelTerrainPx, PxPiece, TerrainPiece } from '../geometry/terrain.ts';
import type { GeomModel, Shape } from '../geometry/bases.ts';
import type { PairContext11e } from '../geometry/los.ts';
import { pxToInches } from '../geometry/bases.ts';
import { toPx } from '../compat/f32.ts';
import { modelDistancePxState } from './state-geometry.ts';
import { geomModel, modelPosPx, terrainPieceInches } from './targeting-geometry.ts';
import { get, truthy, vInt } from '../effects/variant.ts';
import { godotDefectOn } from '../engine/defects.ts';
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
   * per px piece: its polygon edges and walls (pieceSegments), SEG_STRIDE numbers each: the
   * segment's box grown by 2 * length + 2 px (minX, minY, maxX, maxY), then its vector (end -
   * start: x, y); null = no claim for this piece (a coordinate beyond +-1e5 px: keep it)
   */
  segs: Array<Float64Array | null>;
  /**
   * Perf (not in Godot): per px piece k, discs[3k..3k+2] = a disc (centre x, y, radius px) holding
   * every vertex of its polygon (pieceDiscs), for the per-line edge reject in
   * geometry/los.ts lineClearPairPx; radius NaN = no claim (no polygon, or a coordinate not
   * finite or beyond +-1e5 px). null: no claim for any piece.
   */
  discs: Float64Array | null;
}

const REJECT_LIMIT_PX = 1.0e5;
const SEG_STRIDE = 6;

/** The segments a line can hit on piece p (polygon edges, then walls), for pieceLinesMayHit. */
function pieceSegments(p: PxPiece): Float64Array | null {
  const ends: number[] = [];
  const poly = p.poly;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    ends.push(a.x, a.y, b.x, b.y);
  }
  for (const w of p.src.walls ?? []) {
    const a = w.start ? toPx(w.start) : { x: 0, y: 0 };
    const b = w.end ? toPx(w.end) : { x: 0, y: 0 };
    ends.push(a.x, a.y, b.x, b.y);
  }
  const out = new Float64Array((ends.length / 4) * SEG_STRIDE);
  for (let k = 0, o = 0; k < ends.length; k += 4, o += SEG_STRIDE) {
    const ax = ends[k], ay = ends[k + 1], bx = ends[k + 2], by = ends[k + 3];
    if (!(Math.abs(ax) <= REJECT_LIMIT_PX && Math.abs(ay) <= REJECT_LIMIT_PX && Math.abs(bx) <= REJECT_LIMIT_PX && Math.abs(by) <= REJECT_LIMIT_PX)) return null;
    const len = Math.hypot(bx - ax, by - ay);
    const g = 2 * len + 2;
    out[o] = Math.min(ax, bx) - g;
    out[o + 1] = Math.min(ay, by) - g;
    out[o + 2] = Math.max(ax, bx) + g;
    out[o + 3] = Math.max(ay, by) + g;
    out[o + 4] = bx - ax;
    out[o + 5] = by - ay;
  }
  return out;
}

/** PreparedTerrain.discs: the centre of each polygon's box, and its farthest vertex's distance from it. */
function pieceDiscs(px: readonly PxPiece[]): Float64Array {
  const out = new Float64Array(px.length * 3);
  for (let k = 0; k < px.length; k++) {
    const poly = px[k].poly;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    let ok = poly.length > 0;
    for (const v of poly) {
      if (!(Math.abs(v.x) <= REJECT_LIMIT_PX && Math.abs(v.y) <= REJECT_LIMIT_PX)) ok = false;
      if (v.x < x0) x0 = v.x;
      if (v.y < y0) y0 = v.y;
      if (v.x > x1) x1 = v.x;
      if (v.y > y1) y1 = v.y;
    }
    const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
    let r = 0;
    for (const v of poly) r = Math.max(r, Math.hypot(v.x - cx, v.y - cy));
    out[3 * k] = cx;
    out[3 * k + 1] = cy;
    out[3 * k + 2] = ok ? r : NaN;
  }
  return out;
}

const NO_TERRAIN: PreparedTerrain = { pieces: [], px: [], groupMap: new Map(), boxes: [], segs: [], discs: null };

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
    const pt: PreparedTerrain = { pieces, px, groupMap: buildAreaGroupMap(pieces), boxes, segs: px.map(pieceSegments), discs: pieceDiscs(px) };
    registerStableTerrain(pt.pieces, pt.px, pt.groupMap);
    sharedPrepared.set(board, { raw, version, pt });
    return pt;
  }
  let hit = memo.terrain.get(raw);
  if (hit === undefined) {
    const pieces = (raw as Dict[]).map(terrainPieceInches);
    const px = prepPieces(pieces);
    const boxes = px.map(pieceBox);
    hit = { pieces, px, groupMap: buildAreaGroupMap(pieces), boxes, segs: px.map(pieceSegments), discs: pieceDiscs(px) };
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

/**
 * EnhancedLineOfSight.check_enhanced_visibility(...).has_los at 11e: the centre
 * line, then every shooter sample x target sample in generation order; the
 * first clear line wins. Same kernels as geometry's checkVisibility, without
 * its debug outputs (attempted lines, the blocker union over every line), and
 * each pair only tests the pieces that one of its lines can touch (losPieceMayBeTouched):
 * - Edges and walls (segment_intersects_segment(line, segment): the segment side has the 1e-5
 *   slack). By AI3's bound (geometry/godot2d.ts, the comment above lineMissesBox /
 *   segmentMissesPolygonPx), a segment that is not near-parallel to the line (|dq - dr| >=
 *   10 err) can only report a hit within 1.6 segment lengths of itself, the float32 error
 *   included; a near-parallel one can report it far away. So a piece is skipped only when, for
 *   every segment, the pair's sample box misses the segment's box grown by 2 * length + 2 px AND
 *   no line direction of the pair (the cone of target-box minus shooter-box) is within the
 *   near-parallel angle of the segment.
 * - End points. A piece no line can hit is touched only by a line with an end point inside it,
 *   and is_point_in_polygon can be true for a point outside the polygon (a ray through a vertex
 *   counts twice), so such a piece is kept when some end point tests inside it
 *   (pointInPiecePx, cached per model: modelPipTable).
 * (Not the plain box: a line nearly collinear with an edge can hit it past its end. Before
 * 522b5dbaa the plain box + 2 px was used; los-prefilter-exact.test.ts has the cases.)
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
  const pg = pairGeometry(sp.shooter, sp.target);
  // Point-in-piece answers of each model's sample points, kept across pairs (modelPipTable).
  const sTab = modelPipTable(pt, sampleKey(sShape, sPos, sRot, sp.density), sp.shooter.length);
  const tTab = modelPipTable(pt, sampleKey(tShape, tPos, tRot, sp.density), sp.target.length);
  // The pieces the pair's lines can touch (pieceMayBeTouched), split for lineClearPairPx: those that
  // block a touching line under ctx (pieceBlocksPair11e), and those with walls. A piece that is
  // neither cannot change a line's answer (lineClear11ePx: a touched piece that does not block is
  // passed over, and it has no wall), so it is not tested at all.
  const blk: PxPiece[] = [];
  const blkIx: number[] = [];
  const wallPieces: PxPiece[] = [];
  for (let i = 0; i < pt.px.length; i++) {
    if (pt.boxes[i] === null) continue;
    const p = pt.px[i];
    const blocks = pieceBlocksPair11e(p, ctx);
    const walls = (p.src.walls ?? []).length > 0;
    if (!blocks && !walls) continue;
    if (!pieceMayBeTouched(pt, i, pg, sp.shooter, sp.target, sTab, tTab)) continue;
    if (blocks) {
      blk.push(p);
      blkIx.push(i);
    }
    if (walls) wallPieces.push(p);
  }
  // The end-point tables are the models' own (slot j * P + piece index): no copy per pair.
  const P = pt.px.length;
  // The blocker of the pair's last blocked line, tested first on the next (lineClearPairPx).
  const hint = { k: 0 };
  // = lineClear11ePx (the centre line, sample point 0 of each model), through the shared form (same answers: los-shared-endpoints.test.ts).
  if (lineClearPairPx(sPos, tPos, blk, blkIx, wallPieces, sTab, tTab, 0, 0, pt.discs, hint)) return true;
  // The sample lines share their end points: one point-in-piece table row per sample point.
  for (let a = 0; a < sp.shooter.length; a++) {
    for (let j = 0; j < sp.target.length; j++) {
      if (lineClearPairPx(sp.shooter[a], sp.target[j], blk, blkIx, wallPieces, sTab, tTab, a * P, j * P, pt.discs, hint)) return true;
    }
  }
  return false;
}

/** A pair's lines: the box of every end point, and the cone of their directions (target point - shooter point). */
interface PairGeometry {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  /** every direction possible (the two boxes overlap) or a coordinate beyond +-1e5 px: no claim */
  open: boolean;
  /**
   * the corners of the box D = T - S every direction (target point - shooter point) lies in, as
   * [x, y, 1 / |corner|] x 4: the directions' cone is spanned by its two extreme corners
   */
  d: Float64Array;
}

function boxOfPoints(pts: readonly V[]): [number, number, number, number] {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const v of pts) {
    if (v.x < x0) x0 = v.x;
    if (v.y < y0) y0 = v.y;
    if (v.x > x1) x1 = v.x;
    if (v.y > y1) y1 = v.y;
  }
  return [x0, y0, x1, y1];
}

function pairGeometry(shooter: readonly V[], target: readonly V[]): PairGeometry {
  const [sx0, sy0, sx1, sy1] = boxOfPoints(shooter);
  const [tx0, ty0, tx1, ty1] = boxOfPoints(target);
  const x0 = Math.min(sx0, tx0), y0 = Math.min(sy0, ty0), x1 = Math.max(sx1, tx1), y1 = Math.max(sy1, ty1);
  const L = REJECT_LIMIT_PX;
  // Every line direction t - s lies in the box D = T - S.
  const dx0 = tx0 - sx1, dx1 = tx1 - sx0, dy0 = ty0 - sy1, dy1 = ty1 - sy0;
  const open = !(Math.abs(x0) <= L && Math.abs(y0) <= L && Math.abs(x1) <= L && Math.abs(y1) <= L) || (dx0 <= 0 && dx1 >= 0 && dy0 <= 0 && dy1 >= 0);
  if (open) return { x0, y0, x1, y1, open, d: new Float64Array(0) };
  const d = new Float64Array(12);
  let o = 0;
  for (const [cx, cy] of [[dx0, dy0], [dx1, dy0], [dx0, dy1], [dx1, dy1]]) {
    d[o] = cx;
    d[o + 1] = cy;
    d[o + 2] = 1 / Math.hypot(cx, cy);
    o += 3;
  }
  return { x0, y0, x1, y1, open, d };
}

/**
 * Whether some line of the pair may report a hit on an edge or wall of piece i (see
 * enhancedHasLos): true unless every segment is both out of reach (the sample box misses its
 * grown box) and never near-parallel to a line of the pair (AI3's err bound, x2).
 */
function pieceLinesMayHit(pt: PreparedTerrain, i: number, pg: PairGeometry): boolean {
  const seg = pt.segs[i];
  const b = pt.boxes[i];
  if (seg === null || b === null || pg.open) return true;
  // err (godot2d.ts segmentMissesPolygonPx) over every line of the pair: M <= the largest x then y
  // distance from the sample box to the piece box, |ab| <= the sample box diagonal.
  const mx = Math.max(Math.abs(pg.x0 - b[0]), Math.abs(pg.x0 - b[2]), Math.abs(pg.x1 - b[0]), Math.abs(pg.x1 - b[2]));
  const my = Math.max(Math.abs(pg.y0 - b[1]), Math.abs(pg.y0 - b[3]), Math.abs(pg.y1 - b[1]), Math.abs(pg.y1 - b[3]));
  const err = 1.0e-6 * (mx + my + Math.hypot(pg.x1 - pg.x0, pg.y1 - pg.y0)) + 1.0e-4;
  const near = 2 * 10.0 * err;
  const d = pg.d;
  for (let o = 0; o < seg.length; o += SEG_STRIDE) {
    if (!(seg[o] > pg.x1 || seg[o + 2] < pg.x0 || seg[o + 1] > pg.y1 || seg[o + 3] < pg.y0)) return true;
    // |dq - dr| = |e x u| (e the segment's vector, u a line's unit direction) >= near for every
    // direction of the cone. e x d is linear in d: if it has one strict sign on D's 4 corners,
    // the line of e misses the cone and the smallest |e x u| over the cone is at an extreme
    // corner (|sin| grows with the angle up to pi / 2, and the cone is narrower than pi), so the
    // smallest over the 4 corners; a sign change or 0 = some line is parallel to e.
    const ex = seg[o + 4], ey = seg[o + 5];
    const c0 = ex * d[1] - ey * d[0];
    const c1 = ex * d[4] - ey * d[3];
    const c2 = ex * d[7] - ey * d[6];
    const c3 = ex * d[10] - ey * d[9];
    if (!((c0 > 0 && c1 > 0 && c2 > 0 && c3 > 0) || (c0 < 0 && c1 < 0 && c2 < 0 && c3 < 0))) return true;
    if (Math.min(Math.abs(c0) * d[2], Math.abs(c1) * d[5], Math.abs(c2) * d[8], Math.abs(c3) * d[11]) < near) return true;
  }
  return false;
}

/**
 * enhancedHasLos's piece prefilter (exported for its test): false only when no line from a
 * shooter point to a target point (shooter[0] / target[0]: the centres) can touch pt.px[i].
 */
export function losPieceMayBeTouched(pt: PreparedTerrain, i: number, shooter: readonly V[], target: readonly V[]): boolean {
  if (pt.boxes[i] === null) return false;
  const P = pt.px.length;
  return pieceMayBeTouched(pt, i, pairGeometry(shooter, target), shooter, target, new Uint8Array((shooter.length + 1) * P), new Uint8Array((target.length + 1) * P));
}

/** The prefilter enhancedHasLos runs (losPieceMayBeTouched with the models' point-in-piece tables). */
function pieceMayBeTouched(pt: PreparedTerrain, i: number, pg: PairGeometry, shooter: readonly V[], target: readonly V[], sTab: Uint8Array, tTab: Uint8Array): boolean {
  return pieceLinesMayHit(pt, i, pg) || anyInsideCached(pt, i, shooter, sTab) || anyInsideCached(pt, i, target, tTab);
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

/** Whether some point of pts tests inside pt.px[i] (pointInPiecePx), through the model's table (rows: the points, then "any"). */
function anyInsideCached(pt: PreparedTerrain, i: number, pts: readonly V[], tab: Uint8Array): boolean {
  const P = pt.px.length;
  const anyIx = pts.length * P + i;
  if (tab[anyIx] !== 0) return tab[anyIx] === 2;
  let inside = false;
  for (let j = 0; j < pts.length && !inside; j++) {
    const ix = j * P + i;
    if (tab[ix] === 0) tab[ix] = pointInPiecePx(pts[j], pt.px[i]) ? 2 : 1;
    if (tab[ix] === 2) inside = true;
  }
  tab[anyIx] = inside ? 2 : 1;
  return inside;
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
  // GODOT DEFECT HIDDEN-LIGHT (copied): only a terrain area with dense terrain hides. Fixed (13.09: a terrain area that
  // "contains one or more light/dense terrain features"): light terrain hides too.
  const denseOnly = godotDefectOn(board, 'HIDDEN-LIGHT');
  for (const p of features) {
    const cat = categoryOf(p);
    if ((cat === 'dense' || (cat === 'light' && !denseOnly)) && groups.has(groupMap.get(String(p.id ?? '')) ?? '?')) return true;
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
export interface TargetHiddenCache {
  hidden: Map<Dict, boolean>;
  known: boolean;
  base: number;
  bonus: number;
}
export const newHiddenCache = (): TargetHiddenCache => ({ hidden: new Map(), known: false, base: 0, bonus: 0 });

/** = hiddenModelVisibleTo(model, unit, observerModel, board, deps), the target-side inputs from `hc`. */
export function hiddenModelVisibleToCached(model: Dict, unit: Dict, observerModel: Dict, board: Dict, deps: VisibilityDeps, hc: TargetHiddenCache): boolean {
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
 * Model-pair LoS tables, one per terrain CONTENT, shared by every state in the worker (perf, not in
 * Godot). A pair's answer is enhancedHasLos, a function of the terrain and the two models' geometry
 * that the key halves hold (modelKeyPart: id, px position, base, rotation, elevation; no other
 * model, flag or codex hook enters it). The what-if play-outs of a worker are clones of one root:
 * their terrain arrays are distinct objects with the same content, so a table keyed on the array or
 * on the state starts cold in each play-out (the lever-5 spike: 21% / 68% of the misses of a fresh
 * play-out are pairs an earlier play-out already answered, orks / ironhands). Keyed on the terrain's
 * content (its JSON text: every number round-trips exactly) the table is shared:
 * - a state the pipeline runs on (core/epoch.ts isContentTracked, inside the pipeline too): its
 *   table is re-resolved when its terrain array or terrainVersion changes (a write that may change
 *   the terrain: under `board` / `terrain_features` / the root);
 * - any other board (AI clones, fixtures): resolved once per terrain array, which the per-memo
 *   table keyed on the array already assumed is never written in place (now for the worker's
 *   life rather than one TargetingMemo's; W40K_LOS_CHECK, which recomputes through prepared(),
 *   would catch an array written in place).
 * Only the last LOS_CONTENTS terrain contents keep a worker-wide table (least recently used
 * dropped): a long-lived tab or server that plays many layouts stays bounded. A state or array
 * that already resolved a dropped table keeps it (WeakMap entries) until it is collected; dropping
 * only means a later array with that content starts a new table (answers are recomputed: exact).
 * Models that moved or turned are new keys. Generational cap: when the current generation holds
 * LOS_GEN_CAP pairs it becomes the previous one (still read) and a new one starts; the one before
 * is dropped. W40K_LOS_CHECK=1 recomputes enhancedHasLos on every table hit and throws on a
 * difference (the exactness proof; never on in normal runs).
 */
interface ContentLos { cur: LosTable; prev: LosTable | null }
const LOS_GEN_CAP = 200000;
const LOS_CHECK = typeof process !== 'undefined' && process.env?.W40K_LOS_CHECK === '1';
const LOS_CONTENTS = 4;
const losByContent = new Map<string, ContentLos>(); // insertion order = recency (LRU)
const losByRaw = new WeakMap<object, ContentLos>();
const sharedLos = new WeakMap<object, { raw: unknown[]; version: number; cl: ContentLos }>();

/** The worker-wide table of this terrain content. */
function contentLosOf(raw: unknown[]): ContentLos {
  const fp = JSON.stringify(raw);
  let cl = losByContent.get(fp);
  if (cl !== undefined) {
    losByContent.delete(fp); // most recently used last
    losByContent.set(fp, cl);
    return cl;
  }
  losByContent.set(fp, (cl = { cur: newLosTable(), prev: null }));
  if (losByContent.size > LOS_CONTENTS) losByContent.delete(losByContent.keys().next().value as string);
  return cl;
}

/** The table of `board`'s terrain: per terrain array + terrainVersion on a pipeline state, per array otherwise. */
function losTableOf(board: Dict, raw: unknown[]): ContentLos {
  if (isContentTracked(board)) {
    const version = terrainVersion(board);
    const e = sharedLos.get(board);
    if (e !== undefined && e.raw === raw && e.version === version) return e.cl;
    const cl = contentLosOf(raw);
    sharedLos.set(board, { raw, version, cl });
    return cl;
  }
  let cl = losByRaw.get(raw);
  if (cl === undefined) losByRaw.set(raw, (cl = contentLosOf(raw)));
  return cl;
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
  if (raw === null) return enhancedHasLos(shooterModel, targetModel, prepared(board, deps.memo));
  // Content-keyed (terrain content + both models' geometry in the key): shared by every state.
  const cl = losTableOf(board, raw);
  const sKey = keyPartOf(board, shooterModel, modelPosPx(shooterModel), stable);
  const tKey = keyPartOf(board, targetModel, modelPosPx(targetModel), stable);
  let row = cl.cur.rows.get(sKey);
  let hit = row?.get(tKey);
  if (hit === undefined && cl.prev !== null) hit = cl.prev.rows.get(sKey)?.get(tKey);
  if (hit !== undefined) {
    if (LOS_CHECK && enhancedHasLos(shooterModel, targetModel, prepared(board, deps.memo)) !== hit) throw new Error(`W40K_LOS_CHECK: cached LoS differs for ${sKey} -> ${tKey}`);
    return hit;
  }
  const v = enhancedHasLos(shooterModel, targetModel, prepared(board, deps.memo));
  if (cl.cur.size >= LOS_GEN_CAP) {
    cl.prev = cl.cur;
    cl.cur = newLosTable();
    row = undefined;
  }
  if (row === undefined) cl.cur.rows.set(sKey, (row = new Map()));
  row.set(tKey, v);
  cl.cur.size++;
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
  /** The scan's content (pairs as model indices, progress, the hidden inputs it read): shared across epochs (sharedScanFor). */
  s: SharedScan;
  /** This epoch's alive, positioned actor / target model dicts, in model order (the indices of s.pairs). */
  ams: Dict[];
  tms: Dict[];
  /** The target's hidden inputs (same epoch, same context, same target dict: shared across actors). */
  hc: TargetHiddenCache;
}

/**
 * Perf (not in Godot): a PairScan's content, kept across epochs of a content-tracked state. The
 * pairs (sorted distances) are a function of the two units' alive, positioned models' geometry
 * (modelKeyPart: id, px position, base, rotation, elevation) in model order; each tested pair's
 * outcome is hidden-gate && LoS, where LoS is a function of that geometry and the terrain (the
 * shared LoS table's key), and the hidden gate one of the geometry, the terrain and the target-side
 * inputs (isModelHidden of the target model, detection base, codex detection bonus). The scan
 * records every target-side input it read; an epoch reuses the content only when the key (terrain
 * array + terrainVersion, both units' geometry) matches and every recorded input reads the same now
 * (read with this epoch's state and codex context), so the tests already done would answer the
 * same, and their order and stopping point (next, found) are those a fresh scan would reach.
 * Otherwise the scan is rebuilt. The codex context is not in the key: only the recorded hidden
 * inputs read it (cannot_be_hidden, detection_range_bonus), and those are re-read; distances and
 * LoS do not (the shared LoS table is not keyed on it either). A new context per phase is common.
 */
interface SharedScan {
  pairs: Array<{ a: number; t: number; d: number }>;
  next: number;
  found: number | null;
  /** target model index -> isModelHidden, for each model a hidden test read */
  hidden: Map<number, boolean>;
  /** [detection base, codex bonus] when a hidden test read them */
  range: [number, number] | null;
}
interface VisibilityEpochMemo {
  epoch: number;
  terrain: unknown[] | null;
  byCtx: Map<unknown, WeakMap<Dict, WeakMap<Dict, PairScan>>>;
  /** The target-side hidden inputs, shared by every actor's scan of that target (they do not depend on the observer). */
  hiddenByCtx: Map<unknown, WeakMap<Dict, TargetHiddenCache>>;
  /** Per unit dict: its alive, positioned models and their geometry key (this epoch). */
  units: WeakMap<Dict, { models: Dict[]; key: string }>;
}
const visibilityEpochMemo = new WeakMap<object, VisibilityEpochMemo>();

/** Cross-epoch scan contents per board: terrain array + version, then actor key, target key. */
const sharedScans = new WeakMap<object, { raw: unknown[] | null; version: number; size: number; byActor: Map<string, Map<string, SharedScan>> }>();
const SHARED_SCAN_CAP = 100000;

/** Assertion mode (W40K_ASSERT_PAIRSCAN=1): every scan answer is checked against checkTargetVisibilityUncached. */
const ASSERT_PAIR_SCAN = (globalThis as { process?: { env?: { [k: string]: string | undefined } } }).process?.env?.W40K_ASSERT_PAIRSCAN === '1';
const pairScanStats = { builds: 0, reused: 0, rejected: 0, checked: 0 };
/** The pair-scan counters (builds, cross-epoch reuses, refused reuses, asserted answers), for tests. */
export function pairScanCounts(): { builds: number; reused: number; rejected: number; checked: number } {
  return { ...pairScanStats };
}
if (ASSERT_PAIR_SCAN) {
  (globalThis as { process?: { on?: (e: string, f: () => void) => void } }).process?.on?.('exit', () => console.error(`W40K_ASSERT_PAIRSCAN: ${pairScanStats.checked} scan answers == checkTargetVisibilityUncached; scans built ${pairScanStats.builds}, reused across epochs ${pairScanStats.reused}, reuse refused (hidden inputs changed) ${pairScanStats.rejected}`));
}

function unitScanModels(m: VisibilityEpochMemo, board: Dict, unit: Dict): { models: Dict[]; key: string } {
  let u = m.units.get(unit);
  if (u === undefined) {
    const models: Dict[] = [];
    const parts: string[] = [];
    for (const md of get(unit, 'models', []) as Dict[]) {
      if (!truthy(get(md, 'alive', true))) continue;
      const p = modelPosPx(md);
      if (isZero(p)) continue;
      models.push(md);
      parts.push(keyPartOf(board, md, p, true));
    }
    u = { models, key: parts.join('\n') };
    m.units.set(unit, u);
  }
  return u;
}

function pairScanFor(board: Dict, actor: Dict, target: Dict, deps: VisibilityDeps): PairScan | null {
  if (!isTrackedState(board)) return null;
  const epoch = stateEpoch(board);
  const terrain = rawTerrain(board);
  let m = visibilityEpochMemo.get(board);
  if (m === undefined || m.epoch !== epoch || m.terrain !== terrain) {
    m = { epoch, terrain, byCtx: new Map(), hiddenByCtx: new Map(), units: new WeakMap() };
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
    const au = unitScanModels(m, board, actor);
    const tu = unitScanModels(m, board, target);
    // The cross-epoch content: content-tracked states only (the pipeline's, inside it too), like the shared LoS table.
    let shared: Map<string, SharedScan> | null = null;
    let s: SharedScan | undefined;
    if (isContentTracked(board)) {
      const version = terrainVersion(board);
      let e = sharedScans.get(board);
      if (e === undefined || e.raw !== terrain || e.version !== version || e.size >= SHARED_SCAN_CAP) {
        e = { raw: terrain, version, size: 0, byActor: new Map() };
        sharedScans.set(board, e);
      }
      shared = e.byActor.get(au.key) ?? null;
      if (shared === null) {
        shared = new Map();
        e.byActor.set(au.key, shared);
      }
      s = shared.get(tu.key);
      if (s !== undefined) {
        if (sameHiddenInputs(s, tu.models, target, board, deps, hc)) pairScanStats.reused++;
        else {
          pairScanStats.rejected++;
          s = undefined;
        }
      }
      if (s === undefined) e.size++;
    }
    if (s === undefined) {
      const pairs: SharedScan['pairs'] = [];
      for (let a = 0; a < au.models.length; a++) {
        for (let t = 0; t < tu.models.length; t++) {
          const d = modelDistancePxState(au.models[a], tu.models[t]);
          if (!Number.isNaN(d)) pairs.push({ a, t, d }); // NaN is never <= a range
        }
      }
      pairs.sort((x, y) => x.d - y.d);
      s = { pairs, next: 0, found: null, hidden: new Map(), range: null };
      pairScanStats.builds++;
      if (shared !== null) shared.set(tu.key, s);
    }
    scan = { s, ams: au.models, tms: tu.models, hc };
    byTarget.set(target, scan);
  }
  return scan;
}

/** Whether every target-side hidden input `s` recorded reads the same in this epoch (hc: this epoch's). */
function sameHiddenInputs(s: SharedScan, tms: Dict[], target: Dict, board: Dict, deps: VisibilityDeps, hc: TargetHiddenCache): boolean {
  for (const [t, h] of s.hidden) {
    if (hiddenOf(tms[t], target, board, deps, hc) !== h) return false;
  }
  if (s.range !== null) {
    rangeOf(target, deps, hc);
    if (hc.base !== s.range[0] || hc.bonus !== s.range[1]) return false;
  }
  return true;
}

function hiddenOf(model: Dict, unit: Dict, board: Dict, deps: VisibilityDeps, hc: TargetHiddenCache): boolean {
  let hidden = hc.hidden.get(model);
  if (hidden === undefined) {
    hidden = isModelHidden(model, unit, board, deps);
    hc.hidden.set(model, hidden);
  }
  return hidden;
}

function rangeOf(unit: Dict, deps: VisibilityDeps, hc: TargetHiddenCache): void {
  if (!hc.known) {
    hc.base = detectionRangeBaseInches(unit);
    hc.bonus = hookSum(deps.env, 'detection_range_bonus', unit);
    hc.known = true;
  }
}

/** = hiddenModelVisibleToCached(tms[t], unit, observer, ...), recording the target-side inputs it reads into s. */
function hiddenVisibleRecorded(s: SharedScan, t: number, model: Dict, unit: Dict, observerModel: Dict, board: Dict, deps: VisibilityDeps, hc: TargetHiddenCache): boolean {
  const hidden = hiddenOf(model, unit, board, deps, hc);
  s.hidden.set(t, hidden);
  if (!hidden) return true;
  rangeOf(unit, deps, hc);
  s.range = [hc.base, hc.bonus];
  return hiddenModelVisibleToCached(model, unit, observerModel, board, deps, hc);
}

function scanVisible(scan: PairScan, rangePx: number, target: Dict, board: Dict, deps: VisibilityDeps): boolean {
  const s = scan.s;
  if (s.found !== null) return s.found <= rangePx;
  while (s.next < s.pairs.length && s.pairs[s.next].d <= rangePx) {
    const { a, t, d } = s.pairs[s.next];
    const am = scan.ams[a];
    const tm = scan.tms[t];
    if (hiddenVisibleRecorded(s, t, tm, target, am, board, deps, scan.hc) && losLookup(am, tm, board, deps, true)) {
      s.found = d;
      return true;
    }
    s.next++;
  }
  return false;
}

export function checkTargetVisibilityCore(actor: Dict, target: Dict, rangeIn: number, isIndirect: boolean, weaponName: unknown, board: Dict, deps: VisibilityDeps): VisibilityVerdict {
  const scan = isIndirect ? null : pairScanFor(board, actor, target, deps);
  if (scan !== null) {
    const visible = scanVisible(scan, rangeIn * 40, target, board, deps);
    if (ASSERT_PAIR_SCAN) {
      const want = checkTargetVisibilityUncached(actor, target, rangeIn, false, weaponName, board, deps).visible;
      if (want !== visible) throw new Error(`pair scan ${String(get(actor, 'id', '?'))} -> ${String(get(target, 'id', '?'))} at ${rangeIn}": ${visible}, uncached ${want}`);
      pairScanStats.checked++;
    }
    return visible ? { visible: true, reason: '' } : { visible: false, reason: 'No valid targets in range and LoS' };
  }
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

