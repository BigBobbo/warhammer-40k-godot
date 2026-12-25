// Geometry ADVERSARIAL fuzz parity: replays every case of test/fixtures/godot-geometry-fuzz.json
// (written by 40k/tools/parity/export_geometry_fuzz.gd from the REAL Godot functions, with
// different seeds and nasty distributions: huge / tiny / subnormal / negative coordinates,
// degenerate / collinear / duplicate-vertex / self-intersecting polygons, zero-length
// segments, ovals and rects at 0 / 45 / 90 / 179.9 degrees, coincident and touching bases,
// models exactly on zone / objective / terrain boundaries, sight lines through vertices,
// a nastier synthetic layout and a different real 11e layout) against src/geometry/.
// Spec: .llm/geometry-port-spec.md. Companion of geometry-parity.test.ts; same exactness rules:
//   - booleans, categories, ids, id lists (in order), counts: EXACT;
//   - distances and points: within 1e-4 inch (TOL_IN), with the bit-exact count reported.
// Inputs are converted Godot px -> inches at the boundary (px / 40); the geometry API
// converts back with fround(in * 40), which recovers Godot's exact float32 px.
// Run: node --test test/geometry-fuzz.test.ts   (from web/packages/engine)

import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as G from '../src/geometry/index.ts';
import type { GeomModel, Point, TerrainPiece } from '../src/geometry/index.ts';

const TOL_IN = 1e-4;
// GEOMETRY_FUZZ_FIXTURE=<path> replays a stress fixture written with
// `export_geometry_fuzz.gd -- <out.json> <scale> <seed_offset>` instead of the committed one.
const FIXTURE = process.env.GEOMETRY_FUZZ_FIXTURE ?? new URL('./fixtures/godot-geometry-fuzz.json', import.meta.url);

// ── fixture loading ──────────────────────────────────────────────────────

function decodeF64Hex(hex: string): number {
  const bytes = new Uint8Array(8);
  for (let i = 0; i < 8; i++) bytes[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return new DataView(bytes.buffer).getFloat64(0, true);
}

/** Maps the exporter's non-JSON number encodings back to numbers (spec §6). */
function reviveNumber(_k: string, v: unknown): unknown {
  if (typeof v !== 'string') return v;
  if (v === 'Infinity') return Infinity;
  if (v === '-Infinity') return -Infinity;
  if (v === 'NaN') return NaN;
  if (/^f64:[0-9a-f]{16}$/.test(v)) return decodeF64Hex(v.slice(4));
  return v;
}

type Json = any; // eslint-disable-line @typescript-eslint/no-explicit-any
const doc: Json = JSON.parse(readFileSync(FIXTURE, 'utf8'), reviveNumber);

const pt = (p: [number, number]): Point => ({ x: p[0] / 40, y: p[1] / 40 });
const poly = (ps: Array<[number, number]>): Point[] => ps.map(pt);

function model(m: Json): GeomModel {
  if (m === null || m === undefined) return m;
  const out: Json = { ...m };
  if ('position' in m && m.position !== null) out.position = pt(m.position);
  return out;
}

function piece(p: Json): TerrainPiece {
  return {
    ...p,
    polygon: poly(p.polygon),
    walls: (p.walls ?? []).map((w: Json) => ({ ...w, start: pt(w.start), end: pt(w.end) })),
  };
}

const LAYOUTS: Record<string, TerrainPiece[]> = {};
for (const name of Object.keys(doc.layouts)) LAYOUTS[name] = doc.layouts[name].pieces.map(piece);

function cases(group: string): Json[] {
  const g = doc.functions[group];
  assert.ok(g, `missing fuzz group ${group}`);
  assert.equal(g.cases.length, g.count);
  return g.cases;
}

// ── comparison bookkeeping ───────────────────────────────────────────────

interface Stats {
  cases: number;
  checks: number;
  exactChecks: number;
  numeric: number;
  numericExact: number;
  maxErrIn: number;
  failures: string[];
}

const summary: Array<[string, Stats]> = [];

function newStats(n: number): Stats {
  return { cases: n, checks: 0, exactChecks: 0, numeric: 0, numericExact: 0, maxErrIn: 0, failures: [] };
}

function fail(s: Stats, msg: string): void {
  s.failures.push(msg);
}

/** Exact comparison (booleans, strings, counts, id lists). */
function eq(s: Stats, actual: unknown, expected: unknown, label: string): void {
  s.checks++;
  s.exactChecks++;
  try {
    assert.deepStrictEqual(actual, expected);
  } catch {
    fail(s, `${label}: got ${JSON.stringify(actual)} want ${JSON.stringify(expected)}`);
  }
}

/** An inch value against a Godot px value (px / 40). */
function inches(s: Stats, actualIn: number, expectedPx: number, label: string): void {
  num(s, actualIn, expectedPx / 40, label);
}

/** Two numbers in inches (or unitless): tolerance TOL_IN, bit-exactness counted. */
function num(s: Stats, actual: number, expected: number, label: string): void {
  s.checks++;
  s.numeric++;
  if (Object.is(actual, expected) || actual === expected) {
    s.numericExact++;
    return;
  }
  if (!Number.isFinite(expected) || !Number.isFinite(actual)) {
    fail(s, `${label}: got ${actual} want ${expected}`);
    return;
  }
  const err = Math.abs(actual - expected);
  if (err > s.maxErrIn) s.maxErrIn = err;
  if (err > TOL_IN) fail(s, `${label}: got ${actual} want ${expected} (err ${err})`);
}

function point(s: Stats, actual: Point | null, expectedPx: [number, number] | null, label: string): void {
  if (expectedPx === null || actual === null) {
    eq(s, actual === null, expectedPx === null, `${label} (null)`);
    return;
  }
  inches(s, actual.x, expectedPx[0], `${label}.x`);
  inches(s, actual.y, expectedPx[1], `${label}.y`);
}

function points(s: Stats, actual: Point[], expectedPx: Array<[number, number]>, label: string): void {
  eq(s, actual.length, expectedPx.length, `${label}.length`);
  const n = Math.min(actual.length, expectedPx.length);
  for (let i = 0; i < n; i++) point(s, actual[i], expectedPx[i], `${label}[${i}]`);
}

function finish(name: string, s: Stats): void {
  summary.push([name, s]);
  const shown = s.failures.slice(0, 12).join('\n  ');
  assert.equal(s.failures.length, 0, `${name}: ${s.failures.length} mismatches\n  ${shown}`);
}

function group(name: string, body: (c: Json, s: Stats, i: number) => void): void {
  test(name, () => {
    const cs = cases(name);
    const s = newStats(cs.length);
    cs.forEach((c, i) => {
      try {
        body(c, s, i);
      } catch (e) {
        fail(s, `case ${i}: threw ${(e as Error).stack ?? e}`);
      }
    });
    finish(name, s);
  });
}

const sorted = (xs: Iterable<string>): string[] => [...xs].sort();

// ── fixture self-checks ──────────────────────────────────────────────────

test('fixture: f64_check decimal encoding is lossless', () => {
  let bad = 0;
  for (const [x, hex] of doc.f64_check as Array<[number, string]>) if (!Object.is(x, decodeF64Hex(hex))) bad++;
  assert.equal(bad, 0);
  assert.ok(doc.f64_check.length > 500);
});

test('fixture: layout piece data (category_of, cover_type_of, height_inches_of, is_terrain_obscuring, group_key)', () => {
  const s = newStats(0);
  for (const name of Object.keys(LAYOUTS)) {
    const feats = LAYOUTS[name];
    const gm = G.buildAreaGroupMap(feats);
    feats.forEach((p, i) => {
      const d = doc.layouts[name].pieces[i].derived;
      s.cases++;
      eq(s, G.categoryOf(p), d.category_of, `${name}.${p.id}.category_of`);
      eq(s, G.coverTypeOf(p), d.cover_type_of, `${name}.${p.id}.cover_type_of`);
      num(s, G.heightInchesOf(p), d.height_inches_of, `${name}.${p.id}.height_inches_of`);
      eq(s, G.isTerrainObscuring(p), d.is_terrain_obscuring, `${name}.${p.id}.is_terrain_obscuring`);
      eq(s, gm.get(p.id), d.group_key, `${name}.${p.id}.group_key`);
    });
  }
  finish('layout piece data', s);
});

// ── groups (one test per golden group) ───────────────────────────────────

group('Vector2.distance_to (Measurement.distance_px/_inches)', (c, s, i) => {
  const a = pt(c.in.a);
  const b = pt(c.in.b);
  inches(s, G.distance(a, b), c.out.distance_px, `#${i} distance_px`);
  num(s, G.distance(a, b), c.out.distance_inches, `#${i} distance_inches`);
  num(s, G.distanceSquaredPx(a, b) / 1600, c.out.distance_squared / 1600, `#${i} distance_squared (in²)`);
});

group('Measurement.distance_polyline_px', (c, s, i) => {
  const pts = poly(c.in.points);
  inches(s, G.polylineLength(pts), c.out.px, `#${i} px`);
  num(s, G.polylineLength(pts), c.out.inches, `#${i} inches`);
});

group('Measurement.base_radius_px / mm_to_px / px_to_mm', (c, s, i) => {
  inches(s, G.baseRadiusIn(c.in.base_mm), c.out.base_radius_px, `#${i} base_radius_px`);
  num(s, G.baseRadiusPx(c.in.base_mm), c.out.base_radius_px, `#${i} base_radius_px (px)`);
  num(s, G.mmToPx(c.in.base_mm), c.out.mm_to_px, `#${i} mm_to_px`);
  num(s, G.pxToMm(c.in.base_mm), c.out.px_to_mm, `#${i} px_to_mm`);
});

group('Measurement.create_base_shape + get_bounds + base_extent_px', (c, s, i) => {
  const m = model(c.in.model);
  eq(s, G.makeShape(m).type, c.out.type, `#${i} type`);
  const b = G.baseBounds(m);
  inches(s, b.x, c.out.bounds[0], `#${i} bounds.x`);
  inches(s, b.y, c.out.bounds[1], `#${i} bounds.y`);
  inches(s, b.w, c.out.bounds[2], `#${i} bounds.w`);
  inches(s, b.h, c.out.bounds[3], `#${i} bounds.h`);
  inches(s, G.baseExtentIn(m), c.out.base_extent_px, `#${i} base_extent_px`);
});

group('BaseShape.contains_point', (c, s, i) => {
  eq(s, G.shapeContains(model(c.in.model), pt(c.in.point)), c.out, `#${i} (${c.in.kind})`);
});

group('BaseShape.get_closest_edge_point (+ Measurement.model_edge_to_point_distance_px)', (c, s, i) => {
  const m = model(c.in.model);
  point(s, G.closestEdgePoint(m, pt(c.in.point)), c.out.edge_point, `#${i} edge_point (${c.in.kind})`);
  inches(s, G.edgeToPointDistance(m, pt(c.in.point)), c.out.model_edge_to_point_distance_px, `#${i} edge_to_point`);
});

group('BaseShape.get_edge_point', (c, s, i) => {
  point(s, G.edgePoint(model(c.in.model), pt(c.in.from), pt(c.in.to)), c.out, `#${i} (${c.in.kind})`);
});

group('Measurement.models_overlap (BaseShape.overlaps_with, all 9 shape pairs)', (c, s, i) => {
  const a = model(c.in.a);
  const b = model(c.in.b);
  eq(s, G.modelsOverlap(a, b), c.out.overlap_ab, `#${i} ab ${a.base_type}/${b.base_type}`);
  eq(s, G.modelsOverlap(b, a), c.out.overlap_ba, `#${i} ba ${b.base_type}/${a.base_type}`);
});

group('Measurement.model_to_model_distance_px / _inches', (c, s, i) => {
  const a = model(c.in.a);
  const b = model(c.in.b);
  inches(s, G.modelDistance(a, b), c.out.px, `#${i} px`);
  num(s, G.modelDistance(a, b), c.out.inches, `#${i} inches`);
  inches(s, G.modelDistance(b, a), c.out.px_ba, `#${i} px_ba`);
});

group('Measurement.is_within_coherency', (c, s, i) => {
  const a = model(c.in.a);
  const b = model(c.in.b);
  eq(s, G.isWithinCoherency(a, b), c.out.within, `#${i} within`);
  num(s, G.modelDistance(a, b), c.out.horizontal_in, `#${i} horizontal_in`);
  num(s, G.verticalDistance(a, b), c.out.vertical_in, `#${i} vertical_in`);
});

group('Measurement.is_in_engagement_range_shape_aware', (c, s, i) => {
  const a = model(c.in.a);
  const b = model(c.in.b);
  eq(s, G.inEngagementRange(a, b, c.in.er_inches, c.in.edition), c.out.in_er, `#${i} in_er`);
  inches(s, G.modelDistance(a, b), c.out.distance_px, `#${i} distance_px`);
});

group('Measurement.model_overlaps_wall (BaseShape.overlaps_with_segment)', (c, s, i) => {
  const wall = { start: pt(c.in.wall.start), end: pt(c.in.wall.end) };
  eq(s, G.overlapsWall(model(c.in.model), wall), c.out, `#${i} (${c.in.kind})`);
});

group('Measurement.model_outside_board', (c, s, i) => {
  eq(s, G.outsideBoard(pt(c.in.pos), model(c.in.model)), c.out, `#${i}`);
});

group('Measurement.point_to_line_distance', (c, s, i) => {
  inches(s, G.pointSegmentDistance(pt(c.in.point), pt(c.in.a), pt(c.in.b)), c.out, `#${i} (${c.in.kind})`);
});

group('Measurement.circle_wholly_in_polygon', (c, s, i) => {
  eq(s, G.circleWhollyInPolygon(pt(c.in.center), c.in.radius / 40, poly(c.in.polygon)), c.out, `#${i} (${c.in.kind})`);
});

group('Measurement.shape_wholly_in_polygon', (c, s, i) => {
  eq(s, G.whollyWithin(pt(c.in.center), model(c.in.model), c.in.rotation, poly(c.in.polygon)), c.out, `#${i} (${c.in.polygon_src})`);
});

group('Measurement.model_overlaps_polygon', (c, s, i) => {
  eq(s, G.baseOverlapsPolygon(model(c.in.model), poly(c.in.polygon)), c.out, `#${i}`);
});

group('Measurement.model_within_px_of_polygon', (c, s, i) => {
  eq(s, G.baseWithinOfPolygon(model(c.in.model), poly(c.in.polygon), c.in.margin_px / 40), c.out, `#${i}`);
});

group('Measurement.find_nearest_non_overlapping_position', (c, s, i) => {
  const r = G.nearestFreeSpot(model(c.in.model), pt(c.in.ideal), c.in.occupied.map(model), c.in.max_rings);
  point(s, r, c.out, `#${i}`);
});

group('Geometry2D.segment_intersects_segment', (c, s, i) => {
  const r = G.segmentIntersection(pt(c.in.a), pt(c.in.b), pt(c.in.c), pt(c.in.d));
  eq(s, r !== null, c.out.hit, `#${i} hit (${c.in.kind})`);
  point(s, r, c.out.point, `#${i} point (${c.in.kind})`);
  eq(s, r !== null && (r.x !== 0 || r.y !== 0), c.out.truthy, `#${i} truthy (${c.in.kind})`);
});

group('Geometry2D.is_point_in_polygon', (c, s, i) => {
  eq(s, G.pointInPolygon(pt(c.in.point), poly(c.in.polygon)), c.out, `#${i} (${c.in.kind})`);
});

group('Geometry2D.segment_intersects_circle', (c, s, i) => {
  const t = G.segmentCircleT(pt(c.in.a), pt(c.in.b), pt(c.in.center), c.in.radius / 40);
  eq(s, t >= 0, c.out >= 0, `#${i} hit (${c.in.kind})`);
  num(s, t, c.out, `#${i} t (${c.in.kind})`);
});

group('TerrainManager._circle_overlaps_polygon', (c, s, i) => {
  eq(s, G.circleOverlapsPolygon(pt(c.in.center), c.in.radius / 40, poly(c.in.polygon)), c.out, `#${i}`);
});

group('EnhancedLineOfSight._segment_intersects_polygon (+ TerrainManager.check_line_intersects_terrain)', (c, s, i) => {
  const a = pt(c.in.a);
  const b = pt(c.in.b);
  const pg = poly(c.in.polygon);
  const k = c.in.kind;
  eq(s, G.segmentTouchesPolygon(a, b, pg), c.out.elos, `#${i} elos (${k})`);
  eq(s, G.segmentTouchesPolygon(a, b, pg), c.out.elos_dict_poly, `#${i} elos_dict_poly (${k})`);
  eq(s, G.lineIntersectsTerrain(a, b, { id: 'p', polygon: pg }), c.out.check_line_intersects_terrain, `#${i} check_line_intersects_terrain (${k})`);
  eq(s, G.pointInPolygon(a, pg), c.out.point_in_a, `#${i} point_in_a (${k})`);
});

group('EnhancedLineOfSight._generate_shape_aware_sample_points', (c, s, i) => {
  const sp = G.losSamplePoints(model(c.in.shooter), model(c.in.target));
  points(s, sp.shooter, c.out.shooter, `#${i} shooter`);
  points(s, sp.target, c.out.target, `#${i} target`);
  eq(s, sp.density, c.out.density, `#${i} density`);
});

group('EnhancedLineOfSight.check_enhanced_visibility (edition 11)', (c, s, i) => {
  const feats = LAYOUTS[c.in.layout];
  const a = model(c.in.shooter);
  const b = model(c.in.target);
  const r = G.checkVisibility(a, b, feats);
  eq(s, r.hasLos, c.out.has_los, `#${i} has_los`);
  eq(s, r.method, c.out.method, `#${i} method`);
  points(s, r.sightLine, c.out.sight_line, `#${i} sight_line`);
  eq(s, r.blockingTerrain, c.out.blocking_terrain, `#${i} blocking_terrain`);
  eq(s, r.attempted.length, c.out.attempted, `#${i} attempted`);
  const ctx = G.buildPairContext(a, b, feats);
  eq(s, sorted(ctx.excludeGroups), c.out.context.exclude_groups, `#${i} exclude_groups`);
  eq(s, sorted(ctx.excludeFeatureIds), c.out.context.exclude_feature_ids, `#${i} exclude_feature_ids`);
  eq(s, ctx.groundLevel, c.out.context.ground_level, `#${i} ground_level`);
});

group('EnhancedLineOfSight._check_single_line_of_sight_11e (+ _resolve_block_point)', (c, s, i) => {
  const feats = LAYOUTS[c.in.layout];
  const ctx = {
    groupMap: G.buildAreaGroupMap(feats),
    excludeGroups: new Set<string>(c.in.context.exclude_groups),
    excludeFeatureIds: new Set<string>(c.in.context.exclude_feature_ids),
    groundLevel: c.in.context.ground_level,
  };
  const r = G.lineOfSight11e(pt(c.in.from), pt(c.in.to), feats, ctx, true);
  eq(s, r.hasLos, c.out.has_los, `#${i} has_los (${c.in.kind})`);
  eq(s, r.blockingTerrain, c.out.blocking_terrain, `#${i} blocking_terrain (${c.in.kind})`);
  point(s, r.blockPoint ?? null, c.out.block_point, `#${i} block_point (${c.in.kind})`);
  eq(s, r.blockId ?? '', c.out.block_id, `#${i} block_id (${c.in.kind})`);
});

group(
  'TerrainManager visibility 11e (_visibility_lines_11e, model_(fully_)visible_11e, _obscured_by_dense_11e, is_obscured_between, visibility_exclusions_for, pieces_model_within_of)',
  (c, s, i) => {
    const feats = LAYOUTS[c.in.layout];
    const a = model(c.in.observer);
    const b = model(c.in.target);
    const v = G.visibilityLines11e(a, b, feats);
    eq(s, v.clear, c.out.clear, `#${i} clear`);
    eq(s, v.total, c.out.total, `#${i} total`);
    eq(s, G.modelVisible11e(a, b, feats), c.out.model_visible_11e, `#${i} model_visible_11e`);
    eq(s, G.modelFullyVisible11e(a, b, feats), c.out.model_fully_visible_11e, `#${i} model_fully_visible_11e`);
    eq(s, G.obscuredByDense11e(a, b, feats), c.out.obscured_by_dense_11e, `#${i} obscured_by_dense_11e`);
    eq(s, G.isObscuredBetween(a.position!, b.position!, feats), c.out.is_obscured_between_centres, `#${i} is_obscured_between`);
    const ex = G.visibilityExclusionsFor(a, b, feats);
    eq(s, sorted(ex.groups), c.out.exclusions.groups, `#${i} exclusions.groups`);
    eq(s, sorted(ex.featureIds), c.out.exclusions.feature_ids, `#${i} exclusions.feature_ids`);
    eq(s, G.piecesModelWithin(a, feats).map((p) => p.id), c.out.pieces_observer_within, `#${i} pieces_observer_within`);
  },
);

group('TerrainManager.can_move_through_11e (+ solid_terrain_endpoint_blocker_11e, Measurement.model_overlaps_any_wall)', (c, s, i) => {
  const feats = LAYOUTS[c.in.layout];
  const m = model(c.in.model);
  const to = pt(c.in.to);
  const r = G.canMoveThrough11e(c.in.keywords, m.position!, to, feats, c.in.extra_keywords, c.in.pass_model ? m : null);
  eq(s, r.allowed, c.out.allowed, `#${i} allowed`);
  eq(s, r.blockers, c.out.blockers, `#${i} blockers`);
  const atTo = { ...m, position: to };
  eq(s, G.solidEndpointBlocker11e(atTo, c.in.keywords, feats, c.in.extra_keywords), c.out.endpoint_blocker_at_to, `#${i} endpoint_blocker`);
  eq(s, G.overlapsAnyWall(atTo, c.in.keywords, feats), c.out.model_overlaps_any_wall_at_to, `#${i} model_overlaps_any_wall`);
});

group('TerrainManager.calculate_movement/charge_terrain_penalty (+ _get_terrain_crossing_distance)', (c, s, i) => {
  const feats = LAYOUTS[c.in.layout];
  const a = pt(c.in.from);
  const b = pt(c.in.to);
  num(s, G.movementTerrainPenalty(a, b, c.in.has_fly, c.in.keywords, feats), c.out.movement_penalty_in, `#${i} movement_penalty_in`);
  num(s, G.chargeTerrainPenalty(a, b, c.in.has_fly, c.in.keywords, feats), c.out.charge_penalty_in, `#${i} charge_penalty_in`);
  const p = feats.find((f) => f.id === c.out.piece)!;
  inches(s, G.terrainCrossingDistance(a, b, p.polygon), c.out.crossing_distance_px_piece, `#${i} crossing_distance (${c.out.piece})`);
});

group(
  'TerrainManager.area_at / features_crossing / is_barricade_between / get_engagement_range_for_positions (+ RulesEngine._get_effective_engagement_range_rules)',
  (c, s, i) => {
    const feats = LAYOUTS[c.in.layout];
    const a = pt(c.in.point);
    const b = pt(c.in.point2);
    eq(s, G.areaAt(a, feats)?.id ?? '', c.out.area_at, `#${i} area_at`);
    eq(s, G.featuresCrossing(a, b, feats).map((p) => p.id), c.out.features_crossing, `#${i} features_crossing`);
    eq(s, G.isBarricadeBetween(a, b, feats), c.out.barricade_between, `#${i} barricade_between`);
    num(s, G.engagementRangeForPositions(a, b, feats), c.out.er_for_positions_tm, `#${i} er_for_positions_tm`);
    num(s, G.effectiveEngagementRange(a, b, feats), c.out.er_effective_rules, `#${i} er_effective_rules`);
  },
);

group('AttackSequence.check_unit_coherency', (c, s, i) => {
  const ms = c.in.models.map(model);
  eq(s, G.unitCoherency(ms, 11), c.out.e11, `#${i} e11`);
  eq(s, G.unitCoherency(ms, 10), c.out.e10, `#${i} e10`);
});

group(
  'MissionManager objective range (model_in_objective_range, model_within_inches_of_objective, model_distance_to_objective_px, model_gap_to_objective_range_px)',
  (c, s, i) => {
    const feats = LAYOUTS.real;
    const m = model(c.in.model);
    const o = { ...c.in.objective, position: pt(c.in.objective.position) };
    eq(s, G.objectiveHostAreas(o, feats).map((p) => p.id), c.out.host_area_ids, `#${i} host_area_ids`);
    eq(s, G.inObjectiveRange(m, o, feats), c.out.in_range, `#${i} in_range`);
    eq(s, G.withinOfObjective(m, o, 3.0, feats), c.out.within_3, `#${i} within_3`);
    eq(s, G.withinOfObjective(m, o, 6.0, feats), c.out.within_6, `#${i} within_6`);
    inches(s, G.distanceToObjective(m, o, feats), c.out.distance_px, `#${i} distance_px`);
    inches(s, G.gapToObjectiveRange(m, o, feats), c.out.gap_px, `#${i} gap_px`);
  },
);

// The fuzz exporter's _use_features() hands TerrainManager a COPY, so (unlike the golden
// fixture) the synthetic cover cases really were evaluated on the synthetic layout.
group('TerrainManager.unit_has_cover_11e', (c, s, i) => {
  const feats = LAYOUTS[c.in.layout];
  const unit = { ...c.in.unit, models: c.in.unit.models.map(model) };
  eq(s, G.unitHasCover11e(unit, model(c.in.attacker_model), feats), c.out, `#${i}`);
});

// Not covered by the golden fixture: unitFullyVisible11e (06.01 UNIT FULLY VISIBLE).
group('TerrainManager.unit_fully_visible_11e', (c, s, i) => {
  const feats = LAYOUTS[c.in.layout];
  const unit = { ...c.in.unit, models: c.in.unit.models.map(model) };
  eq(s, G.unitFullyVisible11e(model(c.in.observer), unit, feats), c.out, `#${i}`);
});

// Not covered by the golden fixture: the deployment.ts infiltrator helpers, checked against
// the real DeploymentPhase._validate_infiltrators_position (zone poly in INCHES, as GameState
// stores it; enemies are the alive models GameState.get_enemy_model_positions returns).
group('DeploymentPhase._validate_infiltrators_position (zone + enemy-model stand-off)', (c, s, i) => {
  const m = model(c.in.model);
  const pos = pt(c.in.pos);
  const zone = { player: c.in.enemy_zone_in.player, poly: (c.in.enemy_zone_in.poly ?? []).map((q: Json) => ({ x: q.x, y: q.y })) };
  const enemies = c.in.enemies.map(model).filter((e: Json) => e.alive !== false && e.position !== null && e.position !== undefined);
  const k = `${c.in.kind}/${c.in.deployment}/e${c.in.edition}`;
  eq(s, !G.infiltratorClearOfZone(pos, m, zone, c.in.edition), c.out.zone_error, `#${i} zone_error (${k})`);
  eq(s, G.infiltratorZoneEdgeDistance(pos, m, zone) === null, c.out.zone_inside, `#${i} zone_inside (${k})`);
  eq(s, !G.infiltratorClearOfModels(pos, m, enemies, c.in.edition), c.out.model_error, `#${i} model_error (${k})`);
});

// deployment.ts has no golden group of its own; its zone test is shape_wholly_in_polygon on
// the zone polygon, so replay the zone-sourced cases through whollyWithinZone with the zone
// looked up in doc.deployment_zones (checks the zone data plumbing, inches round trip included).
test('deployment.ts: whollyWithinZone on the zone-sourced shape_wholly_in_polygon cases', () => {
  const s = newStats(0);
  for (const [i, c] of cases('Measurement.shape_wholly_in_polygon').entries()) {
    const m = /^zone:(.+):p(\d+)(?:\.0)?$/.exec(c.in.polygon_src);
    if (!m) continue;
    s.cases++;
    const z = doc.deployment_zones[m[1]].zones_px.find((zz: Json) => Number(zz.player) === Number(m[2]));
    eq(s, z.poly, c.in.polygon, `#${i} zone polygon`);
    const zone = { player: Number(m[2]), poly: poly(z.poly) };
    eq(s, G.whollyWithinZone(pt(c.in.center), model(c.in.model), c.in.rotation, zone), c.out, `#${i} ${c.in.polygon_src}`);
  }
  assert.ok(s.cases >= 100);
  finish('deployment.ts whollyWithinZone (zone cases)', s);
});

test('every fuzz group has a test', () => {
  const tested = new Set(summary.map(([n]) => n));
  // summary is filled as tests run; node:test runs top-level tests in order, so all groups are done here.
  const missing = Object.keys(doc.functions).filter((g) => !tested.has(g));
  assert.equal(Object.keys(doc.functions).length, 36);
  assert.deepEqual(missing, []);
});

after(() => {
  let cases = 0;
  let checks = 0;
  let numeric = 0;
  let numericExact = 0;
  let failed = 0;
  const lines: string[] = [];
  for (const [name, s] of summary) {
    cases += s.cases;
    checks += s.checks;
    numeric += s.numeric;
    numericExact += s.numericExact;
    failed += s.failures.length;
    const short = name.length > 70 ? name.slice(0, 67) + '...' : name;
    const exact = s.numeric ? `${s.numericExact}/${s.numeric} bit-exact, max err ${s.maxErrIn.toExponential(2)} in` : 'no numeric outputs';
    lines.push(`  ${s.failures.length === 0 ? 'PASS' : 'FAIL'} ${short.padEnd(70)} ${String(s.cases).padStart(4)} cases ${String(s.checks).padStart(5)} checks; ${exact}`);
  }
  console.log(
    `[geometry-fuzz] ${summary.length} groups, ${cases} cases, ${checks} checks, ${failed} mismatches; ` +
      `numeric ${numericExact}/${numeric} bit-exact\n` +
      lines.join('\n'),
  );
});
