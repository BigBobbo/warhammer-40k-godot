// EnhancedLineOfSight.gd, 11e path: shape-aware sampling, per-line 13.10/13.11 test,
// visibility verdict. Spec §4.8. (The 10e ruins/height path is not ported: web is 11e only.)

import { isPointInPolygonPx, segmentIntersectsSegmentPx, segmentTruthyHitsPolygonEdgePx } from './godot2d.ts';
import { baseRadiusPx, makeShape, rectWorldCorners, toWorld } from './bases.ts';
import type { GeomModel, Shape } from './bases.ts';
import { buildAreaGroupMap, categoryOf, pointInPiecePx, prepPieces, visibilityExclusionsPx } from './terrain.ts';
import type { PxPiece, TerrainPiece } from './terrain.ts';
import { add, dist, isZero, lerp, mulS, polyToPx, toIn, toPx, truthy, vec, ZERO } from './f32.ts';
import type { Point, V } from './f32.ts';

/** EnhancedLineOfSight._get_model_shape: a model without base_type is a base_mm circle. */
export function losShape(m: GeomModel): Shape {
  if (m.base_type === undefined) return { type: 'circular', radius: baseRadiusPx(m.base_mm ?? 32) };
  return makeShape(m);
}

/** EnhancedLineOfSight._get_model_position: null / absent -> (0, 0) ("invalid", spec §3.2). */
function losPos(m: GeomModel): V {
  const p = m.position;
  if (p === null || p === undefined) return ZERO;
  return toPx(p);
}

/** _determine_sample_density_enhanced (keys on CENTRE distance in inches). */
export function sampleDensity(distanceIn: number, s: Shape, t: Shape): number {
  let d = 4;
  if (distanceIn <= 12.0) d = 6;
  if (distanceIn <= 6.0) d = 8;
  if (s.type !== 'circular' || t.type !== 'circular') d = Math.max(d, 6);
  if (distanceIn <= 6.0 && (s.type === 'rectangular' || t.type === 'rectangular')) d = 8;
  return d;
}

function shapeSamplePx(s: Shape, pos: V, rot: number, density: number): V[] {
  const pts: V[] = [pos];
  if (s.type === 'circular') {
    for (let i = 0; i < density; i++) {
      const angle = (i * 2 * Math.PI) / density;
      pts.push(add(pos, mulS(vec(Math.cos(angle), Math.sin(angle)), s.radius)));
    }
  } else if (s.type === 'rectangular') {
    const corners = rectWorldCorners(s, pos, rot);
    pts.push(...corners);
    if (density >= 6) {
      for (let i = 0; i < 4; i++) {
        const a = corners[i];
        const b = corners[(i + 1) % 4];
        pts.push(lerp(a, b, 0.33), lerp(a, b, 0.67));
      }
    }
  } else {
    for (let i = 0; i < density; i++) {
      const angle = (i * 2 * Math.PI) / density;
      pts.push(toWorld(vec(s.a * Math.cos(angle), s.b * Math.sin(angle)), pos, rot));
    }
    if (density >= 8) {
      for (const t of [0.25, 0.5, 0.75]) pts.push(toWorld(vec(s.a * (1.0 - 2.0 * t), 0), pos, rot));
      for (const t of [0.25, 0.5, 0.75]) pts.push(toWorld(vec(0, s.b * (1.0 - 2.0 * t)), pos, rot));
    }
  }
  return pts;
}

export interface SamplePointsPx {
  shooter: V[];
  target: V[];
  density: number;
}

export function samplePointsPx(s: Shape, sPos: V, sRot: number, t: Shape, tPos: V, tRot: number): SamplePointsPx {
  const density = sampleDensity(dist(sPos, tPos) / 40, s, t);
  return { shooter: shapeSamplePx(s, sPos, sRot, density), target: shapeSamplePx(t, tPos, tRot, density), density };
}

/** EnhancedLineOfSight._generate_shape_aware_sample_points for a model pair (inches). */
export function losSamplePoints(shooter: GeomModel, target: GeomModel): { shooter: Point[]; target: Point[]; density: number } {
  const sp = samplePointsPx(losShape(shooter), losPos(shooter), shooter.rotation ?? 0.0, losShape(target), losPos(target), target.rotation ?? 0.0);
  return { shooter: sp.shooter.map(toIn), target: sp.target.map(toIn), density: sp.density };
}

/** Per-pair 11e context (EnhancedLineOfSight.build_pair_context at edition >= 11). */
export interface PairContext11e {
  groupMap: Map<string, string>;
  excludeGroups: Set<string>;
  excludeFeatureIds: Set<string>;
  groundLevel: boolean;
}

export function buildPairContext(shooter: GeomModel, target: GeomModel, features: readonly TerrainPiece[]): PairContext11e {
  return buildPairContextPx(shooter, target, prepPieces(features), buildAreaGroupMap(features));
}

export function buildPairContextPx(shooter: GeomModel, target: GeomModel, pieces: readonly PxPiece[], groupMap: Map<string, string>): PairContext11e {
  const ex = visibilityExclusionsPx(shooter, target, pieces, groupMap);
  return {
    groupMap,
    excludeGroups: ex.groups,
    excludeFeatureIds: ex.featureIds,
    groundLevel: Number(shooter.elevation_inches ?? 0.0) < 3.0 && Number(target.elevation_inches ?? 0.0) < 3.0,
  };
}

/** EnhancedLineOfSight._segment_intersects_polygon: any edge hit (truthiness, §3.1) or either end inside. */
export function segmentTouchesPolygonPx(a: V, b: V, poly: readonly V[]): boolean {
  if (poly.length === 0) return false;
  // = some edge i with truthy(segmentIntersectsSegmentPx(a, b, poly[i], poly[(i + 1) % n])), a-b hoisted.
  if (segmentTruthyHitsPolygonEdgePx(a, b, poly)) return true;
  return isPointInPolygonPx(a, poly) || isPointInPolygonPx(b, poly);
}

/** = segmentTouchesPolygonPx(a, b, piece.poly), the end-point tests on the piece's prepared polygon. */
export function segmentTouchesPiecePx(a: V, b: V, piece: PxPiece): boolean {
  const poly = piece.poly;
  if (poly.length === 0) return false;
  if (segmentTruthyHitsPolygonEdgePx(a, b, poly)) return true;
  return pointInPiecePx(a, piece) || pointInPiecePx(b, piece);
}

export function segmentTouchesPolygon(a: Point, b: Point, poly: readonly Point[]): boolean {
  return segmentTouchesPolygonPx(toPx(a), toPx(b), polyToPx(poly));
}

function wallEndPx(p: Point | null | undefined): V {
  return p ? toPx(p) : ZERO;
}

/** EnhancedLineOfSight._segment_intersects_wall: a wall with both ends at (0,0) is ignored. */
function segmentHitsWallPx(from: V, to: V, w: { start: Point; end: Point }): boolean {
  const s = wallEndPx(w.start);
  const e = wallEndPx(w.end);
  if (isZero(s) && isZero(e)) return false;
  return segmentIntersectsSegmentPx(from, to, s, e) !== null;
}

export interface LineResultPx {
  hasLos: boolean;
  blockingTerrain: string[];
  blockPoint?: V;
  blockId?: string;
}

/** EnhancedLineOfSight._check_single_line_of_sight_11e (px kernel). */
export function lineOfSight11ePx(from: V, to: V, pieces: readonly PxPiece[], ctx: PairContext11e, wantBlockPoint = false): LineResultPx {
  const blocking: string[] = [];
  for (const p of pieces) {
    if (!segmentTouchesPiecePx(from, to, p)) continue;
    const pid = p.id;
    const cat = categoryOf(p.src);
    const pclass = String(p.src.piece_class ?? '');
    if (pclass !== 'feature') {
      if ((cat === 'light' || cat === 'dense') && !ctx.excludeGroups.has(ctx.groupMap.get(pid) ?? 'id:' + pid)) {
        blocking.push(pid);
        continue;
      }
    }
    if (pclass !== 'area') {
      if (cat === 'dense' && ctx.groundLevel && !ctx.excludeFeatureIds.has(pid)) blocking.push(pid);
    }
  }
  if (blocking.length === 0) {
    for (const p of pieces) {
      for (const w of p.src.walls ?? []) {
        if ((w.blocks_los ?? true) && segmentHitsWallPx(from, to, w)) {
          blocking.push(String(p.src.id ?? 'unknown') + '_wall');
          break;
        }
      }
      if (blocking.length > 0) break;
    }
  }
  const res: LineResultPx = { hasLos: blocking.length === 0, blockingTerrain: blocking };
  if (wantBlockPoint && blocking.length > 0) {
    const hit = resolveBlockPointPx(from, to, pieces, blocking);
    if (hit !== null) {
      res.blockPoint = hit.point;
      res.blockId = hit.id;
    }
  }
  return res;
}

/**
 * lineOfSight11ePx(from, to, pieces, ctx).hasLos without the blocker list: the
 * same tests in the same order, stopping at the first blocker (callers that
 * only need the verdict, e.g. EnhancedLineOfSight's has_los over many sample
 * lines). TS-only; always equal to lineOfSight11ePx(...).hasLos.
 */
export function lineClear11ePx(from: V, to: V, pieces: readonly PxPiece[], ctx: PairContext11e): boolean {
  for (const p of pieces) {
    if (!segmentTouchesPiecePx(from, to, p)) continue;
    const pid = p.id;
    const cat = categoryOf(p.src);
    const pclass = String(p.src.piece_class ?? '');
    if (pclass !== 'feature') {
      if ((cat === 'light' || cat === 'dense') && !ctx.excludeGroups.has(ctx.groupMap.get(pid) ?? 'id:' + pid)) return false;
    }
    if (pclass !== 'area') {
      if (cat === 'dense' && ctx.groundLevel && !ctx.excludeFeatureIds.has(pid)) return false;
    }
  }
  for (const p of pieces) {
    for (const w of p.src.walls ?? []) {
      if ((w.blocks_los ?? true) && segmentHitsWallPx(from, to, w)) return false;
    }
  }
  return true;
}

/**
 * = lineClear11ePx(from, to, pieces, ctx), with the end points' point-in-piece answers kept in
 * `fromIn` / `toIn` (per piece index: 0 not yet tested, 1 outside, 2 inside). A caller testing
 * many lines between the same sample points (EnhancedLineOfSight: every shooter sample x every
 * target sample) shares one table per sample point, so each (point, piece) is tested once instead
 * of once per line. pointInPiecePx is a pure function of the point and the polygon: same answers,
 * same tests in the same order otherwise.
 */
export function lineClear11ePxShared(from: V, to: V, pieces: readonly PxPiece[], ctx: PairContext11e, fromIn: Uint8Array, toIn: Uint8Array,
  ix?: ArrayLike<number>, fromBase = 0, toBase = 0): boolean {
  // `ix` / `fromBase` / `toBase` (optional): the end-point tables are larger ones indexed by
  // fromBase + ix[k] / toBase + ix[k] instead of k (a caller keeping answers per model and piece).
  for (let k = 0; k < pieces.length; k++) {
    const p = pieces[k];
    const slot = ix === undefined ? k : ix[k];
    if (!segmentTouchesPieceShared(from, to, p, fromBase + slot, toBase + slot, fromIn, toIn)) continue;
    const pid = p.id;
    const cat = categoryOf(p.src);
    const pclass = String(p.src.piece_class ?? '');
    if (pclass !== 'feature') {
      if ((cat === 'light' || cat === 'dense') && !ctx.excludeGroups.has(ctx.groupMap.get(pid) ?? 'id:' + pid)) return false;
    }
    if (pclass !== 'area') {
      if (cat === 'dense' && ctx.groundLevel && !ctx.excludeFeatureIds.has(pid)) return false;
    }
  }
  for (const p of pieces) {
    for (const w of p.src.walls ?? []) {
      if ((w.blocks_los ?? true) && segmentHitsWallPx(from, to, w)) return false;
    }
  }
  return true;
}

/** Whether piece p blocks a line of the pair `ctx` that touches it (lineClear11ePx's piece tests). */
export function pieceBlocksPair11e(p: PxPiece, ctx: PairContext11e): boolean {
  const pid = p.id;
  const cat = categoryOf(p.src);
  const pclass = String(p.src.piece_class ?? '');
  if (pclass !== 'feature' && (cat === 'light' || cat === 'dense') && !ctx.excludeGroups.has(ctx.groupMap.get(pid) ?? 'id:' + pid)) return true;
  return pclass !== 'area' && cat === 'dense' && ctx.groundLevel && !ctx.excludeFeatureIds.has(pid);
}

/**
 * = lineClear11ePxShared(from, to, pieces, ctx, fromIn, toIn, ix, fromBase, toBase) for the
 * pieces of one model pair, split by the caller (rules/visibility.ts enhancedHasLos):
 * - `blk` / `blkIx`: the pieces (and their slots) with pieceBlocksPair11e(p, ctx), the only ones
 *   whose touch can decide the piece loop (a touched piece that does not block is skipped);
 * - `wallPieces`: every piece with walls, for the wall loop (a non-blocking piece's walls still block);
 * - `discs` (rules/visibility.ts PreparedTerrain.discs, by slot): the per-line edge reject (lineEdgeReject).
 * The piece loop's answer is "some blocking piece is touched", whatever the order, so it starts at
 * hint.k, the piece that blocked the pair's previous line (a pair's lines mostly share their
 * blocker), and leaves the blocker it found in hint.k. Touch tests are pure (the end-point tables
 * only cache pointInPiecePx answers): the same answer as lineClear11ePxShared.
 */
export function lineClearPairPx(from: V, to: V, blk: readonly PxPiece[], blkIx: ArrayLike<number>, wallPieces: readonly PxPiece[],
  fromIn: Uint8Array, toIn: Uint8Array, fromBase: number, toBase: number, discs: Float64Array | null, hint: { k: number }): boolean {
  const n = blk.length;
  if (n > 0) {
    const rj = discs === null ? null : lineEdgeReject(from, to);
    const h = hint.k >= 0 && hint.k < n ? hint.k : 0;
    for (let m = 0; m < n; m++) {
      const k = m === 0 ? h : m <= h ? m - 1 : m;
      const p = blk[k];
      const slot = blkIx[k];
      let skipEdges = false;
      if (rj !== null) {
        skipEdges = discRejects(rj, from, discs!, 3 * slot);
        if (skipEdges && ASSERT_LOS_DISC) assertDiscReject(from, to, p);
      }
      if (segmentTouchesPieceShared(from, to, p, fromBase + slot, toBase + slot, fromIn, toIn, skipEdges)) {
        hint.k = k;
        return false;
      }
    }
  }
  for (const p of wallPieces) {
    for (const w of p.src.walls ?? []) {
      if ((w.blocks_los ?? true) && segmentHitsWallPx(from, to, w)) return false;
    }
  }
  return true;
}

/**
 * = segmentTouchesPiecePx(a, b, piece), the end-point answers from / into the shared tables (slots ka / kb).
 * `skipEdges`: the caller proved no edge reports a hit (lineEdgeReject), so the edge walk is skipped.
 */
function segmentTouchesPieceShared(a: V, b: V, piece: PxPiece, ka: number, kb: number, aIn: Uint8Array, bIn: Uint8Array, skipEdges = false): boolean {
  if (piece.poly.length === 0) return false;
  if (!skipEdges && segmentTruthyHitsPolygonEdgePx(a, b, piece.poly)) return true;
  if (aIn[ka] === 0) aIn[ka] = pointInPiecePx(a, piece) ? 2 : 1;
  if (aIn[ka] === 2) return true;
  if (bIn[kb] === 0) bIn[kb] = pointInPiecePx(b, piece) ? 2 : 1;
  return bIn[kb] === 2;
}

/**
 * Perf (not in Godot): the per-line edge reject of lineClearPairPx. A piece whose polygon's
 * vertices all lie in a disc (C, r), with a-b's LINE farther than r + pad from C, has every vertex
 * past the band + 1 px on one side of the line, so no edge reports a segment_intersects_segment hit
 * (the first claim of godot2d.ts segmentMissesPolygonPx, with its band T = 1e-5 |ab| + 2 err,
 * err = 1e-6 (M + |ab|) + 1e-4, taken at the largest M the +-1e5 px limit allows: M <= 4e5 px;
 * pad = 1.5 (T + 1)). The skipped walk would have returned false: same answers, same point-in-piece
 * tests after it. null (no claim) when an end point is beyond +-1e5 px or a = b.
 * W40K_ASSERT_LOS_DISC=1: every reject also runs the walk and throws if it reports a hit.
 */
interface LineReject { dx: number; dy: number; len: number; pad: number }

function lineEdgeReject(a: V, b: V): LineReject | null {
  if (!(Math.abs(a.x) <= 1.0e5 && Math.abs(a.y) <= 1.0e5 && Math.abs(b.x) <= 1.0e5 && Math.abs(b.y) <= 1.0e5)) return null;
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len = Math.hypot(dx, dy);
  if (!(len > 0)) return null;
  const err = 1.0e-6 * (4.0e5 + len) + 1.0e-4;
  const band = 1.0e-5 * len + 2.0 * err;
  return { dx, dy, len, pad: 1.5 * (band + 1.0) };
}

/** |cross(C - a, b - a)| > (r + pad) |b - a|: the LINE passes farther than r + pad from the disc's centre C (r NaN: false). */
function discRejects(rj: LineReject, a: V, discs: Float64Array, o: number): boolean {
  return Math.abs((discs[o] - a.x) * rj.dy - (discs[o + 1] - a.y) * rj.dx) > (discs[o + 2] + rj.pad) * rj.len;
}

/** Whether lineClearPairPx skips piece `slot`'s edge walk for the line a-b (exported for its test). */
export function lineSkipsPieceEdgesPx(a: V, b: V, discs: Float64Array, slot: number): boolean {
  const rj = lineEdgeReject(a, b);
  return rj !== null && discRejects(rj, a, discs, 3 * slot);
}

const ASSERT_LOS_DISC = (globalThis as { process?: { env?: { [k: string]: string | undefined } } }).process?.env?.W40K_ASSERT_LOS_DISC === '1';
let discRejectCount = 0;

function assertDiscReject(a: V, b: V, piece: PxPiece): void {
  if (segmentTruthyHitsPolygonEdgePx(a, b, piece.poly)) {
    throw new Error(`W40K_ASSERT_LOS_DISC: line (${a.x}, ${a.y})-(${b.x}, ${b.y}) was rejected for piece ${piece.id} but an edge reports a hit`);
  }
  if (discRejectCount++ === 0) {
    (globalThis as { process?: { on?: (e: string, f: () => void) => void } }).process?.on?.('exit', () => console.error(`W40K_ASSERT_LOS_DISC: ${discRejectCount} edge rejects, no edge hit`));
  }
}

/** _resolve_block_point (debug overlay): nearest point along the line where a blocker starts. */
function resolveBlockPointPx(from: V, to: V, pieces: readonly PxPiece[], blockingIds: readonly string[]): { point: V; id: string } | null {
  const wanted = new Set(blockingIds.map(String));
  let best = Infinity;
  let bestPoint: V = ZERO;
  let bestId = '';
  for (const p of pieces) {
    const pid = String(p.src.id ?? 'unknown');
    if (wanted.has(pid)) {
      const hit = nearestPolygonEntryPx(from, to, p.poly);
      if (hit !== null && hit.distance < best) {
        best = hit.distance;
        bestPoint = hit.point;
        bestId = pid;
      }
    }
    if (wanted.has(pid + '_wall')) {
      for (const w of p.src.walls ?? []) {
        if (!(w.blocks_los ?? true)) continue;
        const r = segmentIntersectsSegmentPx(from, to, wallEndPx(w.start), wallEndPx(w.end));
        if (r === null) continue;
        const d = dist(from, r);
        if (d < best) {
          best = d;
          bestPoint = r;
          bestId = pid + '_wall';
        }
      }
    }
  }
  return best < Infinity ? { point: bestPoint, id: bestId } : null;
}

function nearestPolygonEntryPx(from: V, to: V, poly: readonly V[]): { point: V; distance: number } | null {
  if (poly.length === 0) return null;
  if (isPointInPolygonPx(from, poly)) return { point: from, distance: 0.0 };
  let best = Infinity;
  let bestPoint: V = ZERO;
  for (let i = 0; i < poly.length; i++) {
    const r = segmentIntersectsSegmentPx(from, to, poly[i], poly[(i + 1) % poly.length]);
    if (r === null) continue;
    const d = dist(from, r);
    if (d < best) {
      best = d;
      bestPoint = r;
    }
  }
  return best < Infinity ? { point: bestPoint, distance: best } : null;
}

export interface LineResult {
  hasLos: boolean;
  blockingTerrain: string[];
  /** debug only (wantBlockPoint): where the first blocker starts along the line */
  blockPoint?: Point;
  blockId?: string;
}

/** One 11e sight line from `from` to `to` (inches) under the pair context. */
export function lineOfSight11e(from: Point, to: Point, features: readonly TerrainPiece[], ctx: PairContext11e, wantBlockPoint = false): LineResult {
  const r = lineOfSight11ePx(toPx(from), toPx(to), prepPieces(features), ctx, wantBlockPoint);
  const out: LineResult = { hasLos: r.hasLos, blockingTerrain: r.blockingTerrain };
  if (r.blockPoint !== undefined) {
    out.blockPoint = toIn(r.blockPoint);
    out.blockId = r.blockId;
  }
  return out;
}

export interface VisibilityResult {
  hasLos: boolean;
  /** "center_to_center" | "edge_to_edge" | "full_sampling" | "" (invalid positions) */
  method: string;
  reason?: string;
  sightLine: Point[];
  blockingTerrain: string[];
  attempted: Array<{ from: Point; to: Point; blocked: boolean }>;
}

/**
 * EnhancedLineOfSight.check_enhanced_visibility (11e): centre line first, then every
 * shooter sample x target sample in generation order; the first clear line wins.
 * A model at (0, 0) or without a position is invalid (spec §3.2).
 */
export function checkVisibility(shooter: GeomModel, target: GeomModel, features: readonly TerrainPiece[]): VisibilityResult {
  const sPos = losPos(shooter);
  const tPos = losPos(target);
  if (isZero(sPos) || isZero(tPos)) {
    return { hasLos: false, method: '', reason: 'Invalid model positions', sightLine: [], blockingTerrain: [], attempted: [] };
  }
  const pieces = prepPieces(features);
  const sp = samplePointsPx(losShape(shooter), sPos, shooter.rotation ?? 0.0, losShape(target), tPos, target.rotation ?? 0.0);
  const ctx = buildPairContextPx(shooter, target, pieces, buildAreaGroupMap(features));
  const attempted: VisibilityResult['attempted'] = [];
  const centre = lineOfSight11ePx(sPos, tPos, pieces, ctx);
  attempted.push({ from: toIn(sPos), to: toIn(tPos), blocked: !centre.hasLos });
  if (centre.hasLos) {
    return { hasLos: true, method: 'center_to_center', sightLine: [toIn(sPos), toIn(tPos)], blockingTerrain: [], attempted };
  }
  for (const a of sp.shooter) {
    for (const b of sp.target) {
      const r = lineOfSight11ePx(a, b, pieces, ctx);
      attempted.push({ from: toIn(a), to: toIn(b), blocked: !r.hasLos });
      if (r.hasLos) return { hasLos: true, method: 'edge_to_edge', sightLine: [toIn(a), toIn(b)], blockingTerrain: [], attempted };
    }
  }
  // _get_blocking_terrain (11e): union of blockers over every sampled line, first-seen order.
  const blockers = new Set<string>();
  for (const a of sp.shooter) {
    for (const b of sp.target) {
      for (const pid of lineOfSight11ePx(a, b, pieces, ctx).blockingTerrain) blockers.add(pid);
    }
  }
  return { hasLos: false, method: 'full_sampling', sightLine: [], blockingTerrain: [...blockers], attempted };
}
