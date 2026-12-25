# Geometry port spec (Godot -> `web/packages/engine/src/geometry/`)

Status: written 2026-12-21 for Phase 1.4 of `.llm/web-migration-plan.md` (engine/geometry). Nothing in
`src/geometry/` exists yet. This document is the contract the TS port must meet.

- **Oracle**: `40k/tools/parity/export_geometry_goldens.gd` calls the real Godot functions and writes
  `web/packages/engine/test/fixtures/godot-geometry-goldens.json` (2.85 MB, 34 groups, 7,839 cases,
  deterministic: two runs give the same sha256).
  Regenerate: `export PATH="$HOME/bin:$PATH"; godot --headless --path 40k --script res://tools/parity/export_geometry_goldens.gd -- [out.json]`
  (~20 s; default output is the fixture path above).
- **Feasibility already shown**: a 120-line float32-emulating JS prototype (not committed; see §2.4)
  reproduces 6 groups **bit-exactly**: `Vector2.distance_to` 260/260, `Geometry2D.segment_intersects_segment`
  300/300, `Geometry2D.is_point_in_polygon` 280/280, `Measurement.point_to_line_distance` 260/260,
  `get_closest_edge_point` 210/210 (all three shapes), `model_to_model_distance_px` 210/210.

Godot line numbers below are for the tree as of 2026-12-21 (`file:line` = the `func` line).

---

## 1. Units and storage

| Thing | Godot | Web engine (plan §2.3) |
|---|---|---|
| Model position | `Vector2` in board **px**, 40 px per inch (`Measurement.PX_PER_INCH`, `SettingsService.px_per_inch`). Saves/JSON carry `{x, y}` dicts; every geometry entry point accepts `Vector2` or `{x,y}` (`pos is Dictionary` branches) | `{x, y}` in **inches** (double) |
| Vector2 components | **float32** (`real_t = float`, official 4.4.1 build is not a double build) | double inches; see §2 for how kernels stay bit-exact |
| Scalars in GDScript (`float`) | **double** (incl. typed script members such as `CircularBase.radius`, `OvalBase.length`) | double |
| Model rotation | `model.rotation`, **radians** (keyboard rotate adds radians: `MovementController.gd:4130`) | radians (keep) |
| Terrain piece rotation | **degrees** in layout JSON (`rotation`), baked into polygons at load (`TerrainManager.gd:254,357`) | not needed at runtime (polygons are absolute) |
| Base size | `base_mm` (int, diameter for circles), `base_dimensions {length, width}` mm for oval / rectangular. Oval/rect without dims fall back to `length = base_mm`, `width = base_mm * 0.6` | same keys (mm) |
| Elevation | **two different keys**: `Measurement` (coherency, engagement) reads `model.elevation`; `TerrainManager` / `EnhancedLineOfSight` read `model.elevation_inches` | keep both semantics until the data model unifies them; flag as a known inconsistency |
| Board | `SettingsService.board_width_inches` 44 x `board_height_inches` 60 -> 1760 x 2400 px. Origin top-left | 44 x 60 in |
| Terrain polygons | `PackedVector2Array` px (float32), built from layout inches `* 40` at load. After a save round-trip they are Arrays of `{x,y}` dicts (`_to_packed_polygon` coerces) | `{x,y}[]` inches |
| Deployment zones | `res://deployment_zones/<type>.json` polygons in inches; `DeploymentZoneData.get_zones_px` (`scripts/data/DeploymentZoneData.gd:54`) and `DeploymentPhase._convert_zone_inches_to_pixels` (`phases/DeploymentPhase.gd:1751`) multiply by 40 | inches (data copied as-is) |
| Objectives | layout `objectives[]` `{id, position [x,y] in, radius_mm, zone, source_pieces}` -> px in `MissionManager._setup_objectives_for_deployment` (`MissionManager.gd:222`) | inches |

**Conversion boundary.** Public `geometry` API takes and returns inches. Kernels that must match Godot
bit-for-bit convert on entry with `toPx(v) = Math.fround(v * 40)`. This recovers the exact Godot
float32 px value for any position that came from Godot (`p_in = p_px / 40` is within 1 double ulp of the
true quotient, far below half a float32 ulp, so `fround(p_in * 40) === p_px`). Results return as
`px / 40` (double) — exactly what `Measurement.px_to_inches` returns, so inch thresholds compare
identically.

## 2. Numeric model (the part that decides parity)

### 2.1 What is float32 and what is double in Godot

- Every `Vector2` op runs in C++ with `real_t = float`: `+ - * /`, `dot`, `cross`, `length`,
  `length_squared`, `distance_to`, `distance_squared_to`, `normalized`, `lerp`, `rotated`, `min`/`max`,
  `round`, `project`, and `Vector2 * scalar` (the double scalar is **cast to float first**).
- Constructing `Vector2(a, b)` from GDScript doubles rounds each component to float32.
- Reading `v.x` widens to double. Anything computed in GDScript expressions on those values is double
  (`point.x * cos_angle - point.y * sin_angle` in `BaseShape.rotate_point` is double, then rounded once
  by the `Vector2(...)` constructor).
- `Geometry2D.*` (C++) is float32 throughout, including its `CMP_EPSILON = 0.00001f`.
- GDScript `cos/sin/atan2/sqrt` take/return double (libm). `Vector2.rotated(angle)` uses **float**
  `sinf/cosf` on a float-cast angle (only used at layout load: `TerrainManager.gd:323,357`).

### 2.2 TS emulation rules (`geometry/f32.ts`)

Write every Godot-Vector2 op as a float32 op with `const f = Math.fround`:

```ts
sub(a,b)  = [f(a.x - b.x), f(a.y - b.y)]          // likewise add
scale(a,s)= [f(a.x * f(s)), f(a.y * f(s))]         // scalar cast to f32 FIRST
dot(a,b)  = f(f(a.x*b.x) + f(a.y*b.y))
len(a)    = f(Math.sqrt(f(f(a.x*a.x) + f(a.y*a.y))))   // sqrt in double then fround == sqrtf
dist(a,b) = len(sub(a,b))
normalized(v): l2 = f(x*x + y*y) (each product fround'd); if l2 != 0 { l = f(sqrt(l2)); x = f(x/l); y = f(y/l) }
lerp(a,b,t)= [f(a.x + f(f(b.x - a.x) * f(t))), ...]
vec(xd, yd)= [f(xd), f(yd)]                         // Vector2(...) constructor from doubles
```

Double-rounding is safe: a double op on float32 inputs followed by `fround` equals the float32 op
(double has > 2*24+2 bits), and the same holds for `sqrt`. Godot's x86-64 build has no FMA
contraction, so no fused ops need emulating.

**Trig caveat.** V8's `Math.cos/sin/atan2` and glibc's can differ in the last double bit. In the 490 trig-
using prototype cases (closest-point, model distance) every result matched exactly, because results are
rounded to float32 before they matter. Treat a 1-float32-ulp mismatch in an oval/rotated-rect case as a
known risk, not a bug; verdict mismatches must be zero.

**Threshold expressions** must be copied literally (same order of operations, same space px vs inches):
e.g. coherency compares `dist_px <= inches_to_px(2.0 + 0.05)`, `is_within_coherency` compares
`px_to_inches(dist) > 2.0 + 0.05`, engagement compares `distance_px > inches_to_px(er)`. Moving a
threshold between px and inches changes verdicts at exactly-touching cases.

### 2.3 Recommendation

Keep the f32 kernels for the whole parity period (Phases 1–4: replay bundles hash every action, and a
single coherency / engagement verdict flip at a threshold diverges a replay). After Godot is frozen,
a double-precision fast path may replace them behind the same API.

### 2.4 Prototype used to validate §2.2

`node check.mjs <fixture>` (scratchpad, ~120 lines) implemented `dist`, `segment_intersects_segment`,
`is_point_in_polygon`, `point_to_line_distance`, the three `get_closest_edge_point`s and
`model_to_model_distance_px` with the rules above: 0 mismatches across 1,520 cases. Port it as the seed of
`test/geometry-parity.test.ts`.

## 3. Quirks the port must reproduce (all are exercised by the goldens)

1. **Truthiness of a `Vector2(0,0)` hit.** `if Geometry2D.segment_intersects_segment(...)` is false when
   the hit point is exactly the board origin. Used by `EnhancedLineOfSight._segment_intersects_polygon`,
   `RulesEngine._segment_intersects_polygon`, `LineOfSightCalculator._segment_intersects_polygon` and
   `TerrainManager.check_line_intersects_terrain`. Callers using `!= null`
   (`_segment_intersects_wall`, `check_line_intersects_wall`, `_get_effective_engagement_range_rules`,
   `_get_terrain_crossing_distance`) do not have it. Golden field `truthy` / kind `origin_cross`.
2. **Model at `Vector2.ZERO` = "no position"** in LoS (`EnhancedLineOfSight.gd:31`), RulesEngine pair loops
   (`if not actor_pos: continue`), `_check_units_in_engagement_range`.
3. **`base_radius_px(base_mm: int)` truncates** a float `base_mm` (28.5 -> 28).
4. **Oval "closest edge point" is not the closest point**: it is the eccentric-angle projection
   `atan2(local.y / b, local.x / a)` (`OvalBase.gd:106`). Points within 0.01 px of the centre map to
   `(+a, 0)`. Circle at the centre maps to `(+r, 0)` (`CircularBase.gd:49`).
5. **`model_to_model_distance_px` is approximate and asymmetric** for non-circles (1 seed + at most 4
   refinement rounds, stops when both points move < 0.1 px). Overlapping bases return a positive
   distance (edge point to edge point), never 0.
6. **`overlaps_with` is asymmetric for mixed shapes** (different sample sets per direction:
   circle 8 samples, oval 16/24, rect 3 per edge). `models_overlap(a, b)` uses `a`'s method.
7. **`model_outside_board` ignores rotation** (unrotated local AABB, `Measurement.gd:328`).
8. **`shape_wholly_in_polygon` samples** (oval 16 perimeter points, rect 4 corners) and uses its `rotation`
   argument, not `model.rotation`. Circles are exact (`circle_wholly_in_polygon`, tangent counts as
   inside: `dist < radius` is the failure test).
9. **"Within" approximations use the circular `base_mm` radius for every shape**:
   `model_within_px_of_polygon` margin, `TerrainManager.pieces_model_within_of`,
   `visibility_exclusions_for`, `_sight_points` (11e visibility), `MissionManager._model_distance_to_polygon_px`,
   DeploymentPhase infiltrator distances.
10. **`area_at` returns the first piece of any class** containing the point (`TerrainManager.gd:847`), so
    open-ground objectives' host-area fallback (`MissionManager._objective_host_areas`) can pick a feature.
11. **`is_point_in_polygon` counts on-edge points as inside** via `res.is_equal_approx(p_point)`
    (relative tolerance 1e-5, absolute floor 1e-5 px) — on-vertex results depend on the ray direction.
12. **Iteration order is observable**: `check_enhanced_visibility` returns the FIRST clear line
    (centre-centre, then shooter samples x target samples in generation order); `blocking_terrain` lists are
    in terrain-array order; `can_move_through_11e.blockers` likewise.

## 4. Function catalogue

Proposed layout of `web/packages/engine/src/geometry/`:

| Module | Contents |
|---|---|
| `f32.ts` | float32 Vector2 primitives (§2.2), `toPx`, `toIn` |
| `godot2d.ts` | ports of Godot C++ `Geometry2D` |
| `bases.ts` | base shapes (circle / oval / rect): create, bounds, contains, closest/edge point, overlap, segment overlap |
| `measure.ts` | `Measurement` distances, coherency/engagement pair tests, board edge, nearest free spot |
| `polygon.ts` | polygon helpers from `Measurement` (point-to-line, wholly-within, overlaps, within-margin) |
| `coherency.ts` | `AttackSequence.check_unit_coherency` |
| `terrain.ts` | `TerrainManager`: categories, area groups, within/exclusions, 11e movement, penalties, cover, barricades |
| `los.ts` | `EnhancedLineOfSight` (sampling, 11e per-line test, visibility verdicts) + `TerrainManager` 11e visibility lines |
| `objectives.ts` | `MissionManager` objective-range geometry |
| `deployment.ts` | zone data access, wholly-within-zone, infiltrator / reserve stand-off helpers |

Type sketch (inches at the API):

```ts
type BaseType = 'circular' | 'oval' | 'rectangular';
interface ModelGeom { x: number; y: number; baseType?: BaseType; baseMm?: number;
  baseDimensions?: { length?: number; width?: number }; rotation?: number /* rad */;
  elevation?: number; elevationInches?: number; keywords?: string[] }
interface TerrainPiece { id: string; type: string; polygon: {x:number;y:number}[]; heightCategory?: 'low'|'medium'|'tall';
  pieceClass?: 'area'|'feature'; category?: 'exposed'|'light'|'dense'; heightInches?: number;
  linkGroup?: string; parentAreaId?: string; traits?: string[]; walls?: Wall[]; canMoveThrough?: Record<string, boolean> }
```

Each entry: **Godot** location · **signature (Godot units)** · algorithm · **TS** name · **golden** group key.
"Callers" lists the rules paths that make the function parity-critical.

### 4.1 `f32.ts` / `measure.ts` — units and plain distances

- **inches_to_px / px_to_inches / mm_to_px / px_to_mm / base_radius_px** — `Measurement.gd:13-28`.
  `mm_to_px(mm) = (mm / 25.4) * 40` (double); `base_radius_px(base_mm:int) = mm_to_px(int) / 2`.
  TS: `mmToIn(mm) = mm / 25.4`; `baseRadiusIn(baseMm) = trunc(baseMm) / 25.4 / 2` (but kernels use
  `mmToPx` in px to keep Godot's exact doubles). Golden: `Measurement.base_radius_px / mm_to_px / px_to_mm`.
- **distance_px / distance_inches** — `Measurement.gd:58,62`: `pos1.distance_to(pos2)` (float32) and `/40`.
  TS `distance(a, b): number` (inches). Golden: `Vector2.distance_to (...)`.
- **distance_polyline_px/_inches** — `Measurement.gd:65,77`: sum of float32 segment lengths, accumulated in
  double; non-Vector2 entries skipped; < 2 points -> 0. Callers: movement path budget. TS `polylineLength`.
  Golden: `Measurement.distance_polyline_px`.
- **edge_to_edge_distance_px/_inches** (`Measurement.gd:80,85`) — **no callers**; misnamed (passes a
  diameter as "radius_mm"). Do not port.

### 4.2 `bases.ts` — base shapes (`scripts/bases/*.gd`, `Measurement.create_base_shape`)

- **create_base_shape(model)** — `Measurement.gd:91`. `circular`/unknown -> `CircularBase(base_radius_px(base_mm))`;
  `rectangular` -> `RectangularBase(mm_to_px(len), mm_to_px(wid))` (full length/width);
  `oval` -> `OvalBase(mm_to_px(len), mm_to_px(wid))` which stores HALF axes `a = len/2`, `b = wid/2`.
  Defaults `base_mm 32`, `len = base_mm`, `wid = base_mm * 0.6`. Length < width is allowed (42x75 exists
  in army data) — no axis swap. TS `makeShape(m)`.
- **get_bounds** — local unrotated AABB: circle `(-r,-r,2r,2r)`, oval `(-a,-b,2a,2b)`, rect `(-L/2,-W/2,L,W)`.
- **base_extent_px(model)** — `Measurement.gd:30`: rect `bounds.size.length() * 0.5` (f32), else
  `max(size.x, size.y) * 0.5`. Callers: reach rings and several codex move budgets. TS `baseExtentIn`.
  Golden: `Measurement.create_base_shape + get_bounds + base_extent_px`.
- **rotate_point / to_world_space / to_local_space** — `BaseShape.gd:35-50`. Double trig, double products,
  one f32 round in the `Vector2` ctor; `to_world = position + rotated` (f32 add);
  `to_local = rotate(world - position, -rotation)`.
- **contains_point(point, pos, rot)** — circle `distance_to <= r` (`CircularBase.gd:26`);
  oval `(lx/a)^2 + (ly/b)^2 <= 1` in double on the f32 local point (`OvalBase.gd:44`);
  rect `|lx| <= L/2 and |ly| <= W/2` (`RectangularBase.gd:48`). TS `shapeContains`. Golden `BaseShape.contains_point`.
- **get_closest_edge_point(from, pos, rot)** — circle: `pos + (from-pos).normalized() * r`, `from == pos`
  -> `pos + (r,0)`; oval: §3.4; rect: clamp local point to the box; if strictly inside (`<`), snap to the
  nearest side, ties resolved in the order right, left, bottom(+y), top(-y). TS `closestEdgePoint`.
  Golden `BaseShape.get_closest_edge_point (...)`.
- **get_edge_point(from, to, pos, rot)** — ray/edge intersection used only by
  `TransportManager.gd:840` (disembark sampling). Circle: if the ray passes within 0.01 px of the centre,
  `pos + dir * r`, else `pos + (from-pos).normalized() * r`; oval: quadratic on the normalised direction,
  first `t >= 0`, else `pos`; rect: last edge hit with `t in [0,1]`, `|denominator| > 0.001`, on-box check
  `+0.01`. Golden `BaseShape.get_edge_point`.
- **overlaps_with(other, ...)** — `CircularBase.gd:61`, `OvalBase.gd:133`, `RectangularBase.gd:133`:
  - circle-circle: `distance < r1 + r2` (strict; touching is not overlapping).
  - circle-X: other contains my centre, or one of 8 rim points (angles `i*TAU/8`), or other's closest edge
    point to my centre is `< r` away.
  - oval-circle: contains circle centre, or 16 circle-rim points inside oval, or 16 oval-rim points `< r` from
    circle centre. oval-oval: either centre inside the other, or 24 rim samples each way. oval-rect: any
    rect corner inside, rect centre inside, or 24 oval-rim samples inside rect.
  - rect-circle: corner `< r` from centre, centre inside rect, or `_segment_intersects_circle` per edge
    (closest point `<= r`). rect-rect: SAT on the 8 edge normals (`max1 < min2 or max2 < min1` separates).
    rect-oval: corners / centre / 3 points per edge (`lerp(t/4)`) inside oval, or 16 oval-rim points inside rect.
  TS `shapesOverlap(a, b)` — keep the per-direction dispatch (§3.6). Caller `Measurement.models_overlap`
  (`Measurement.gd:194`; 38 call sites: deployment, movement, charge, fight, scout, disembark, AI).
  Golden `Measurement.models_overlap (...)` records both orders.
- **overlaps_with_segment(pos, rot, s, e)** — circle: clamped projection `<= r` (degenerate segment: point
  distance) (`CircularBase.gd:87`); oval: endpoint inside, or line-ellipse quadratic root `t in [0,1]`
  (`OvalBase.gd:209`); rect: endpoint inside or `Geometry2D.segment_intersects_segment` with any edge
  (`RectangularBase.gd:253`). Caller `Measurement.model_overlaps_wall` (`Measurement.gd:267`).
  TS `shapeHitsSegment`. Golden `Measurement.model_overlaps_wall (...)`.

### 4.3 `measure.ts` — model-to-model

- **model_edge_to_point_distance_px(model, point)** — `Measurement.gd:117`: `closest_edge.distance_to(point)`.
  Note: a point INSIDE the base still returns a positive distance (to the edge). Callers: objective control
  (`MissionManager.gd:511`), secondary missions, consolidation, transport, AI. TS `edgeToPointDistance`.
- **model_to_model_distance_px / _inches** — `Measurement.gd:132,175`: `e1 = s1.closest(p2)`,
  `e2 = s2.closest(e1)`, then up to 4 rounds of `n1 = s1.closest(e2)`, `n2 = s2.closest(n1)`; break (after
  adopting n1/n2) when both moved `< 0.1` px; result `e1.distance_to(e2)` (f32). THE most-used rule
  distance (121 call sites: range, charge, engagement, auras, codex). TS `modelDistance(a, b)` (inches).
  Golden `Measurement.model_to_model_distance_px / _inches` (incl. exact circle gaps 0, 0.05, 1, 2, 2.05,
  3, 3.787, 6, 8, 9, 12, 24").
- **model_vertical_distance_inches** — `Measurement.gd:178`: `abs(elevation1 - elevation2)` on key `elevation`.
- **is_within_coherency(m1, m2)** — `Measurement.gd:185`: `inches > 2.0 + 0.05 -> false`, then vertical
  `<= 5.0 + 0.05`. Callers: movement / AI pair checks. Golden `Measurement.is_within_coherency`.
- **is_in_engagement_range_shape_aware(m1, m2, er = -1)** — `Measurement.gd:362`: `er < 0` ->
  `GameConstants.engagement_range_inches()` (11e: 2.0; 10e: 1.0); `distance_px > inches_to_px(er)` -> false
  (no tolerance); vertical `<= GameConstants.engagement_range_vertical_inches()` (5.0). 35 call sites.
  TS `inEngagementRange(a, b, erIn?)`. Golden `Measurement.is_in_engagement_range_shape_aware`.
- **models_overlap / model_overlaps_any** — `Measurement.gd:194,219`. TS `modelsOverlap`, `overlapsAny`.
- **find_nearest_non_overlapping_position(model, ideal, occupied, max_rings = 48)** — `Measurement.gd:230`:
  ideal if clear; else rings `radius = step * ring`, `step = max(base_radius_px(base_mm) * 0.25, mm_to_px(4))`,
  `points = max(12, ring * 8)`, angles `TAU * p / points`, candidate `ideal + Vector2(cos, sin) * radius`;
  first ring with any clear point returns the one with the smallest `distance_squared_to` (strict `<`,
  so the first in angle order wins ties); none -> ideal. Callers: attached-character rigid moves
  (MovementPhase, ChargePhase). TS `nearestFreeSpot`. Golden `Measurement.find_nearest_non_overlapping_position`.
- **model_outside_board(pos, model)** — `Measurement.gd:328`: unrotated bounds (§3.7) vs `[0, W] x [0, H]`
  with `<` / `>` (touching the edge is inside); returns false when no `SettingsService` or board <= 0.
  16 call sites. TS `outsideBoard(pos, model, board)`. Golden `Measurement.model_outside_board`.
- **model_overlaps_wall / model_overlaps_any_wall(model, keywords)** — `Measurement.gd:267,301`:
  `SettingsService.keywords_skip_collision(keywords)` (VEHICLE override, setting) short-circuits false; any
  `terrain.walls` segment overlap -> true; else `TerrainManager.solid_terrain_endpoint_blocker_11e != ""`.
  31 call sites (end-of-move legality). TS `overlapsWall`, `overlapsAnyWall(model, keywords, terrain, settings)`.
  Golden: `Measurement.model_overlaps_wall (...)` and field `model_overlaps_any_wall_at_to` in the 11e
  movement group.

### 4.4 `polygon.ts`

- **point_to_line_distance(p, a, b)** — `Measurement.gd:379`: `line_len = (b-a).length()` (f32); zero ->
  `(p-a).length()`; `t = clamp(dot / (len*len))` with the product and division in **double**;
  `projection = a + (b-a) * t` (f32); `p.distance_to(projection)`. Callers: deployment zones (infiltrators,
  zone tangency), objective-area distance. TS `pointSegmentDistance`. Golden `Measurement.point_to_line_distance`.
- **circle_wholly_in_polygon(c, r, poly)** — `Measurement.gd:394`: centre in polygon AND every edge
  `point_to_line_distance >= r`. Golden `Measurement.circle_wholly_in_polygon`.
- **shape_wholly_in_polygon(center, model, rotation, poly)** — `Measurement.gd:462` (§3.8). Callers:
  deployment zone, scout, ingress, movement-in-zone, AI. **Prints debug lines** (keep logging in the TS
  logger per project rules, but it is not part of the result). TS `whollyWithin(model, poly, rotation)`.
  Golden `Measurement.shape_wholly_in_polygon` (half the cases use the real deployment-zone polygons).
- **model_overlaps_polygon(model, poly)** — `Measurement.gd:414`: `< 3` vertices -> false; centre in
  polygon -> true; else `shape.overlaps_with_segment` on every edge. Callers: 11e terrain objectives
  ("any part of the base", 14.01), endpoint-in-solid-terrain, ingress. TS `baseOverlapsPolygon`.
  Golden `Measurement.model_overlaps_polygon`.
- **model_within_px_of_polygon(model, poly, margin_px)** — `Measurement.gd:441`: overlap -> true; else
  `min(point_to_line_distance) - base_radius_px(base_mm) <= margin`. TS `baseWithinOfPolygon`.
  Golden `Measurement.model_within_px_of_polygon`.

### 4.5 `godot2d.ts` — Godot `Geometry2D` (C++, `core/math/geometry_2d.h` @ 4.4.1-stable)

- **segment_intersects_segment(a1, a2, b1, b2) -> Vector2|null** — lines 178-215. All float32:
  `B = a2-a1; C = b1-a1; D = b2-a1; ABlen = B.dot(B); if ABlen <= 0 -> null; Bn = B / ABlen;`
  rotate C, D into B's frame (`(C.x*Bn.x + C.y*Bn.y, C.y*Bn.x - C.x*Bn.y)`); null if both `.y < -1e-5` or
  both `> 1e-5`; null if `is_equal_approx(C.y, D.y)` (parallel/collinear: **collinear overlaps are NOT
  hits**); `ABpos = D.x + (C.x - D.x) * D.y / (D.y - C.y)`; null unless `0 <= ABpos <= 1`; hit
  `a1 + B * ABpos`. `is_equal_approx(a,b)`: `a == b` or `|a-b| < max(1e-5 * |a|, 1e-5)` (float32).
  Note the B-side has a 1e-5 (in B-normalised units) slack: T-junctions and touching endpoints count.
  TS `segmentIntersection`. Golden `Geometry2D.segment_intersects_segment` (+ `truthy`, §3.1).
- **is_point_in_polygon(p, poly)** — lines 372-407: `< 3` points -> false; `far = max + (max - min) *
  (1.221313, 1.512312)` (f32); for each edge `segment_intersects_segment(v1, v2, p, far, &res)`; count;
  `res.is_equal_approx(p)` -> true immediately; result `count & 1`. TS `pointInPolygon`.
  Golden `Geometry2D.is_point_in_polygon`.
- **segment_intersects_circle(from, to, c, r) -> t | -1** — lines 221-254 (float32 quadratic, first root in
  [0,1]). Caller `TerrainManager._circle_overlaps_polygon` (`>= 0.0` test). TS `segmentCircleT`.
  Golden `Geometry2D.segment_intersects_circle`.
- `get_closest_point_to_segment` (lines 103-120) is **not** used by rules code (Measurement re-implements it).

### 4.6 `coherency.ts`

- **AttackSequence.check_unit_coherency(unit)** — `scripts/rules/AttackSequence.gd:229`. Alive models with
  non-null position; `<= 1` -> coherent. `coh_px = inches_to_px(2.0 + 0.05)`; 11e envelope
  `inches_to_px(9.0 + 0.05)`; 10e needs 2 neighbours at 7+ models. Per model: neighbours with
  `model_to_model_distance_px <= coh_px`; envelope fails on `> envelope_px`. **Horizontal only — no
  vertical check** (unlike `Measurement.is_within_coherency`). Offenders are `str(model.id or index)` in
  model order. Callers: Deployment, Movement, Scoring (end-of-turn 03.03), Fight, Scout, DeploymentController.
  Attached units: `coherency_group_ids` (`:271`) merges bodyguard + characters (data, not geometry).
  TS `unitCoherency(models, edition)`. Golden `AttackSequence.check_unit_coherency` (both editions).
- Related tolerances: `Measurement.DISTANCE_TOLERANCE_INCHES = 0.05` (`Measurement.gd:11`).

### 4.7 `terrain.ts` — `TerrainManager` (`autoloads/TerrainManager.gd`)

Static data rules:
- **category_of(piece)** (`:792`): explicit `category` in {exposed, light, dense} wins; else by `type`:
  ruins/woods/building/container -> dense; barricade/wall/statuary -> light; else exposed.
- **cover_type_of** (`:819`): dense "LB", light "+2", exposed "+1".
- **height_inches_of** (`:831`): explicit `height_inches`; else low 1.5 / medium 3.5 / tall 6.0 / other 0.0.
  (`get_height_inches` `:468` differs: unknown -> **6.0**; used by charge penalties.)
- **is_terrain_obscuring** (`:491`): trait `obscuring` or `height_category == "tall"`.
- **build_area_group_map(features)** (`:876`) + `_resolve_group_key` (`:885`): `link_group` -> `"lg:"+lg`;
  else follow `parent_area_id` (depth < 4, must exist) to the parent's key; dangling parent -> `"id:"+parent`;
  else `"id:"+id`. **Differs from sight.mjs** (§5). All of these are recorded per piece under
  `layouts.<name>.pieces[].derived`.

Within / visibility exclusions:
- **_circle_overlaps_polygon(c, r, poly)** (`:912`): `< 3` -> false; centre inside; per edge: vertex
  `distance_to(c) <= r` or `segment_intersects_circle >= 0`. Golden `TerrainManager._circle_overlaps_polygon`.
- **pieces_model_within_of(model, features)** (`:927`): circle approx with `base_radius_px(int(base_mm))`.
- **visibility_exclusions_for(a, b, features, group_map)** (`:951`): for each model, each piece with >= 3
  vertices: `center_in` or circle overlap -> add group key; `center_in` -> add feature id.
- **area_at(point)** (`:847`) (§3.10), **features_crossing(a, b)** (`:857`, uses truthy edge test).

11e movement (13.06):
- **can_move_through_11e(kws, from, to, extra = [], model = {})** (`:1249`): edition < 11 -> allowed.
  Upper-cased keywords; INFANTRY/BEASTS/SWARM/MOBILE -> allowed. Height limit 4.0 with SUPER-HEAVY WALKER
  else 2.0. Blockers: pieces with `piece_class != "area"`, category dense, `height_inches_of > limit`;
  hit = `check_line_intersects_terrain` (no model) or `_swept_base_hits_piece` (`:1337`: start overlap
  exempts; bbox reject with margin `max(size)/2`; `step = max(min(size) * 0.25, 8)` px;
  `samples = max(1, ceil(dist / step))`; test `model_overlaps_polygon` at `lerp(i / samples)`, i = 1..n).
  Callers: MovementPhase, ChargePhase, AI, codex moves. TS `canMoveThrough11e`.
- **solid_terrain_endpoint_blocker_11e(model, kws, extra)** (`:1275`): first blocking piece the base
  overlaps (`model_overlaps_polygon`). TS `solidEndpointBlocker11e`.
  Golden for both: `TerrainManager.can_move_through_11e (...)`.

Penalties (legacy 10e-style, still called at 11e):
- **calculate_movement_terrain_penalty(from, to, fly, kws)** (`:590`): fly -> 0; per piece interacting
  (edge crossing via truthy test, or either end inside): `difficult_ground` trait adds 2.0 unless a
  keyword maps true in `can_move_through` (case-sensitive: "INFANTRY").
- **calculate_charge_terrain_penalty(from, to, fly, kws)** (`:509`): per interacting piece: traversable
  (`can_move_through` or 11e dense-feature pass) or wholly inside -> no climb; else if
  `get_height_inches > 2`: fly -> `sqrt(h^2 + cross_in^2) - cross_in`; else `h * (1 if an end is inside
  else 2)`; plus difficult ground 2.0 when not fly and not traversable.
- **_get_terrain_crossing_distance(from, to, poly)** (`:626`): edge hits via `!= null`; >= 2 hits ->
  distance between the first two found (edge order, not along the path); 1 hit -> from the inside end; 0
  -> full length if both inside.
  TS `movementTerrainPenalty`, `chargeTerrainPenalty`. Golden `TerrainManager.calculate_movement/charge_...`.
- **is_barricade_between / get_engagement_range_for_positions** (`:415,427`) and
  **RulesEngine._get_effective_engagement_range_rules(p1, p2, board)** (`RulesEngine.gd:12455`): any
  `type == "barricade"` polygon edge crossed by the centre line -> `barricade_engagement_range_inches()`
  (2.0) else `engagement_range_inches()`. TS `effectiveEngagementRange`. Golden `TerrainManager.area_at / ...`.

Cover / hidden (11e):
- **unit_has_cover_11e(unit, attacker_model = {})** (`:1380`): Stealth / Ork enhancement short-circuits;
  every alive model: (INFANTRY/BEASTS/SWARM and `area_at(centre)` non-empty) or (attacker given and not
  `model_fully_visible_11e`). A model with null position -> false. Golden `TerrainManager.unit_has_cover_11e`
  (geometry only: no ability holders in the cases). TS `unitHasCover11e` (ability hooks injected, plan §2.3.5).
- **is_model_hidden / hidden_model_visible_to / detection_range_inches_for** (`:999,1047,1061`): rules
  state (battle round, flags, codex bonuses). Geometry part = `_obscured_by_dense_11e` (golden) and
  `model_to_model_distance_px <= detection px`. Port in Phase 2 with the rules context.
- **plunging_fire_applies** (`:1425`): elevation >= 3 or TOWERING within 12" (`model_to_model_distance_px`).

### 4.8 `los.ts` — line of sight (11e path)

`RulesEngine._check_line_of_sight(from, to, board, shooter_model, target_model)` (`RulesEngine.gd:6849`)
-> memoised `EnhancedLineOfSight.check_enhanced_visibility` when both models are given (the legacy
point path `_check_legacy_line_of_sight` `:6866` is 10e-only). Rules callers: `_check_target_visibility`
(`:6742`, target eligibility), `unit_sight_line` (`:6641`), `_has_los_to_target_unit` (`:6607`).

- **check_enhanced_visibility(shooter, target, board)** — `EnhancedLineOfSight.gd:27`:
  1. positions (`Vector2.ZERO` -> invalid, §3.2); shapes via `_get_model_shape` (`:206`: no `base_type`
     -> circle from `base_mm`).
  2. `_generate_shape_aware_sample_points` (`:222`): `distance_inches = centre distance / 40`;
     density (`:339`): 4; `<= 12` -> 6; `<= 6` -> 8; any non-circle -> at least 6; `<= 6` with a rect -> 8.
     Circle: centre + `density` rim points at `i*2*PI/density` (rotation ignored). Rect: centre + 4 world
     corners (+ `lerp(0.33)`, `lerp(0.67)` per edge when density >= 6). Oval: centre + `density`
     eccentric-angle rim points (+ 3 major-axis and 3 minor-axis interior points when density >= 8).
  3. `build_pair_context` (`:107`) at edition >= 11: `group_map`, `visibility_exclusions_for`,
     `ground_level = shooter.elevation_inches < 3 and target.elevation_inches < 3`.
  4. centre-to-centre line; else every shooter sample x target sample in order; first clear line wins
     (`method` center_to_center / edge_to_edge); else `full_sampling` with `_get_blocking_terrain`
     (`:621`, union of blockers over all lines, dictionary insertion order).
  TS `checkVisibility(shooter, target, terrain): {hasLos, method, sightLine, blockingTerrain}`.
  Golden `EnhancedLineOfSight.check_enhanced_visibility (edition 11)` (records `attempted` and the context).
- **_check_single_line_of_sight_11e(from, to, features, e11)** — `:496`: per piece with
  `_segment_intersects_polygon` true: `piece_class != "feature"` and category light/dense and group not
  excluded -> blocker (continue); `piece_class != "area"` and dense and `ground_level` and id not excluded
  -> blocker. If none: `walls[]` with `blocks_los` (default true) crossed (`!= null`, and a wall with both
  endpoints at (0,0) is ignored) -> `"<id>_wall"` (first one only). TS `lineBlocked11e`.
  `_resolve_block_point` / `_nearest_polygon_entry` (`:554,594`) are debug-overlay only (golden records
  them anyway). Golden `EnhancedLineOfSight._check_single_line_of_sight_11e (...)`.
- **_segment_intersects_polygon(a, b, poly)** — `:713`: any edge hit (truthy, §3.1) or either endpoint in
  polygon. `poly` may be dicts. TS `segmentTouchesPolygon`. Golden `EnhancedLineOfSight._segment_intersects_polygon (...)`.
- **TerrainManager 11e visibility** (`:1113-1214`): `_sight_points(target)` = centre + 8 rim points at
  `base_radius_px` (`TAU*i/8`, all shapes); `_line_blocked_11e` (`:1169`) — same piece logic as above but
  over `features_crossing` (edge crossings only, **no endpoint-inside test**) and an optional `dense_only`;
  `model_visible_11e` = any of 9 observer-centre lines clear; `model_fully_visible_11e` = all clear;
  `unit_fully_visible_11e` = every alive model fully visible; `is_obscured_between(p1, p2)` excludes pieces
  containing either point; `_obscured_by_dense_11e` = any line blocked with `dense_only`.
  Callers: cover (13.08), stratagem / faction-ability visibility, Gone to Ground. These differ from
  EnhancedLineOfSight's sampling — two visibility models coexist in Godot and the port must keep both.
  TS `visibilityLines11e`, `modelVisible11e`, `modelFullyVisible11e`, `obscuredByDense11e`.
  Golden `TerrainManager visibility 11e (...)`.
- 10e-only paths (not exported, do not port): `_check_single_line_of_sight` 10e branch (`:377-482`,
  ruins/height rules), `_get_ruins_model_wholly_within` (`:167`), `LineOfSightCalculator` (`scripts/
  LineOfSightCalculator.gd`), `LineOfSightManager.check_los` (`autoloads/LineOfSightManager.gd:156`, the
  UI LoS tool), `RulesEngine.check_benefit_of_cover / check_unit_has_cover / _check_model_has_cover`
  (`:6975-7103`, 10e cover).

### 4.9 `objectives.ts` — `MissionManager` (`autoloads/MissionManager.gd`)

- Control radius constant: `inches_to_px(3.78740157)` (3" + 20 mm marker radius); marker radius
  `0.78740157"`.
- **_objective_host_areas(obj)** (`:475`): `source_pieces` ids that are `piece_class == "area"`; none ->
  `area_at(obj.position)` (§3.10). Edition-gated by `_objective_host_areas_for_edition` (`:506`).
- **_model_in_objective_range / model_in_objective_range** (`:511,529`): hosted -> `model_overlaps_polygon`
  any host; open ground -> `model_edge_to_point_distance_px(model, pos) <= control_radius`.
- **model_within_inches_of_objective(model, obj, inches)** (`:545`): hosted -> `model_within_px_of_polygon`;
  else `edge_to_point <= inches_px + marker_px`.
- **model_distance_to_objective_px** (`:588`) / **model_gap_to_objective_range_px** (`:569`) /
  `_model_distance_to_polygon_px` (`:606`, circle-radius approximation).
  Callers: objective control (`_unit_oc_in_range` `:753`), sticky objectives, consolidation, secondaries, AI.
  TS `inObjectiveRange`, `withinOfObjective`, `distanceToObjective`, `gapToObjectiveRange`.
  Golden `MissionManager objective range (...)` (real layout objectives + 6 open-ground markers).

### 4.10 `deployment.ts`

- Zone data: `DeploymentZoneData` (`scripts/data/DeploymentZoneData.gd`) JSON overrides in
  `40k/deployment_zones/*.json` (6 types incl. 11e `tipping_point`); hard-coded fallbacks (`:188-517`) are
  legacy. Exported as `deployment_zones.<type>.zones_px / objectives_px`.
- Deploy legality (`DeploymentPhase._validate_model_position`, `phases/DeploymentPhase.gd:286`):
  `shape_wholly_in_polygon(zone)` + overlap + `model_overlaps_any_wall` + `model_outside_board`.
- Infiltrators (`:327`) / reserves stand-off: **circle-only approximations** in px:
  `edge = min point_to_line_distance(zone edge) / 40 - base_mm/2/25.4`, centre in enemy zone -> fail,
  `edge < 8.0` fails (strict "more than"); enemy models `centre distance - both radii < 8.0`.
  Not exported separately (they reduce to `point_to_line_distance`, `is_point_in_polygon` and
  `distance_to`, all golden-covered); port them with the phase in Phase 2.

### 4.11 Tolerance / threshold constants that matter

| Constant | Value | Where |
|---|---|---|
| `Measurement.DISTANCE_TOLERANCE_INCHES` | 0.05" | coherency (both checks) |
| `CMP_EPSILON` (Godot C++) | 1e-5 (float32) | `segment_intersects_segment`, `is_point_in_polygon` |
| closest-point convergence | 0.1 px | `model_to_model_distance_px` |
| oval centre snap | 0.01 px | `OvalBase.get_closest_edge_point` |
| `BASE_CONTACT_TOLERANCE_INCHES` | 0.1" | `RulesEngine.gd:13263`, `FightPhase.gd:3808` (melee eligibility via base contact) |
| `MOVEMENT_CAP_EPSILON` | 0.02" | Movement/Charge/Fight phases + controllers |
| `OVERLAP_TOLERANCE_PX` | 0.5 px | `MovementPhase.gd:55` (`_is_touching_within_tolerance` `:7638`), `ScoutPhase.gd:17` |
| `ChargeMove11e.WITHIN_TOLERANCE_INCHES` | 0.02" | `scripts/rules/movetypes/ChargeMove11e.gd:87` |
| `TransportManager.DISEMBARK_WHOLLY_EPSILON_INCHES` | 0.01" | `TransportManager.gd:804` |
| `ReactiveMove11e.B2B_GAP_PX`, `AIDecisionMaker.AI_B2B_GAP_PX` | 1.0 / 0.5 px | placement helpers |
| engagement range | 2.0" (11e) / 1.0" (10e); barricade 2.0"; vertical 5.0" | `scripts/rules/GameConstants.gd:32-41` |
| coherency | 2.0" / 5.0" vertical / 9.0" envelope (11e) | `GameConstants.gd:67-79` |
| reserves / infiltrators stand-off | > 8.0" (11e) | `GameConstants.gd:49,60` |
| detection range | 15" (-3" Gone to Ground, floor 9") | `GameConstants.gd:83-95` |
| objective control | 3.78740157" from marker centre to base edge | `MissionManager.gd:520` and 8 more sites |

## 5. What the Combat Calc's `sight.mjs` already has (read only: `server/public/calc/sight.mjs`)

It ports the **11e rules shape** of `_check_single_line_of_sight_11e` + `TerrainManager` (13.10 obscuring
areas with "within" exclusions, 13.11 solid dense features, hidden 13.09, gone to ground, cover 13.08,
Lone Operative), in inches and doubles:
`inPoly` (even-odd with bbox reject), `segsCross` (strict orientation test), `segHitsPoly`, `distToSeg`,
`baseInPoly` (exact oval / rotated hull overlap), `sightPoints` (centre + 4 points at 85% of the edge, or
`rim` points at 95%), `areaGroups` (union-find on parent + linked pieces that adjoin within 0.5"),
`lineBlocked`, `modelSight`, `unitSight`, cover/hidden helpers, and `board.mjs` `edgeRadius` / `coherency`.

It is **not parity-compatible** with Godot and must not be reused for the engine as is:
- point-in-polygon and segment tests use different epsilons and treat edges/vertices differently
  (`segsCross` misses touching and collinear contacts that Godot counts, and vice versa);
- sight points differ (4–N points at 85–95% of the true edge vs Godot's 9 points at the circle radius, or
  EnhancedLineOfSight's 4–8 rim samples on the true outline);
- area grouping differs: sight.mjs splits same-`link` mirror pieces that do not touch; Godot groups every
  piece sharing a `link_group` into one area (`"lg:"+link_group`) regardless of distance;
- "within" uses the real oval/hull outline; Godot uses the `base_mm` circle (§3.9);
- rotations are degrees in the calc, radians in Godot.
Merge plan (plan §4 Phase 1.4 "merge with the calc's sight.mjs"): the engine's `geometry/` becomes the
source of truth with Godot semantics; the calc keeps its own module until Phase 5, then either switches to
`geometry/` (accepting Godot semantics) or keeps its exact-outline variant under a different name. Do not
silently mix the two.

## 6. Golden file format and how to consume it

```jsonc
{
  "meta": { "godot_version", "edition": 11, "px_per_inch": 40, "board_px": [1760, 2400], "units", ... },
  "layouts": {
    "real":      { "source", "pieces": [Piece], "objectives_raw": [...] },   // take_and_hold_mirror_1
    "synthetic": { "source", "pieces": [Piece] }    // hand-made: legacy dense ruin, area+parented features,
                                                    // link_group halves, crater, woods, container,
                                                    // barricades, low piece with wall segments
  },
  "deployment_zones": { "<type>": { "zones_px": [{player, poly}], "objectives_px": [...] } },
  "functions": { "<group name>": { "godot": "file:line refs", "seed", "count", "notes"?, "cases": [{ "in", "out" }] } },
  "f64_check": [[number, "<16 hex>"]]   // proves decimal encoding is lossless (1,246 pairs, 0 mismatches)
}
```
- Piece: `id, type, polygon [[x,y]] px, height_category, traits, can_move_through, walls[{id,start,end,
  blocks_los,blocks_movement}], piece_class?, category?, height_inches?, link_group?, parent_area_id?,
  floor?, is_objective?, objective_role?, derived{category_of, cover_type_of, height_inches_of,
  is_terrain_obscuring, group_key}`.
- Model dicts are exactly what Godot received (`position: [x,y]` px, `rotation` rad, `base_mm`,
  `base_dimensions` — omitted when it was `{}`, optional `elevation`, `elevation_inches`, `keywords`, `alive`).
- Numbers: every float is printed with 17 significant digits (`String.num` -> glibc `%.<d>lf`), so
  `JSON.parse` yields the exact double. One value below 1e-14 is written as the string
  `"f64:<little-endian hex>"`; `"Infinity" | "-Infinity" | "NaN"` strings for non-finite values. A loader
  must map those strings back to numbers.
- Cases whose `in.layout` is set use `layouts[in.layout].pieces` as `TerrainManager.terrain_features`
  and as `board.terrain_features`.
- Suggested test: `web/packages/engine/test/geometry-parity.test.ts` (node:test), one `test()` per group,
  converting `in` px -> inches at the boundary and comparing `out`: booleans/ids exactly, numbers with
  `===` on the f32 kernels (report the max ulp error when not equal), id lists in order.

Groups and case counts (34 groups, 7,839 cases):

| Group | Cases |
|---|---|
| Vector2.distance_to (Measurement.distance_px/_inches) | 260 |
| Measurement.distance_polyline_px | 220 |
| Measurement.base_radius_px / mm_to_px / px_to_mm | 206 |
| Measurement.create_base_shape + get_bounds + base_extent_px | 241 |
| BaseShape.contains_point | 210 |
| BaseShape.get_closest_edge_point (+ Measurement.model_edge_to_point_distance_px) | 210 |
| BaseShape.get_edge_point | 210 |
| Measurement.models_overlap (all 9 shape pairs, both orders) | 220 |
| Measurement.model_to_model_distance_px / _inches | 210 |
| Measurement.is_within_coherency | 260 |
| Measurement.is_in_engagement_range_shape_aware | 260 |
| Measurement.model_overlaps_wall (BaseShape.overlaps_with_segment) | 216 |
| Measurement.model_outside_board | 260 |
| Measurement.point_to_line_distance | 260 |
| Measurement.circle_wholly_in_polygon | 230 |
| Measurement.shape_wholly_in_polygon | 220 |
| Measurement.model_overlaps_polygon | 260 |
| Measurement.model_within_px_of_polygon | 220 |
| Measurement.find_nearest_non_overlapping_position | 200 |
| Geometry2D.segment_intersects_segment | 300 |
| Geometry2D.is_point_in_polygon | 280 |
| Geometry2D.segment_intersects_circle | 220 |
| TerrainManager._circle_overlaps_polygon | 220 |
| EnhancedLineOfSight._segment_intersects_polygon (+ check_line_intersects_terrain) | 240 |
| EnhancedLineOfSight._generate_shape_aware_sample_points | 206 |
| EnhancedLineOfSight.check_enhanced_visibility (edition 11) | 230 |
| EnhancedLineOfSight._check_single_line_of_sight_11e (+ _resolve_block_point) | 210 |
| TerrainManager visibility 11e (lines, visible, fully visible, dense, exclusions, within) | 210 |
| TerrainManager.can_move_through_11e (+ endpoint blocker, model_overlaps_any_wall) | 220 |
| TerrainManager movement/charge terrain penalty (+ crossing distance) | 240 |
| TerrainManager.area_at / features_crossing / barricade / effective engagement range | 220 |
| AttackSequence.check_unit_coherency (11e and 10e) | 210 |
| MissionManager objective range (4 functions) | 260 |
| TerrainManager.unit_has_cover_11e | 200 |

Edge cases included on purpose: exact circle gaps at 0 / 0.0001 / 0.05 / 1 / 1.05 / 2 / 2.04-2.06 / 3 /
3.787 / 5 / 6 / 8 / 9 / 9.05 / 12 / 18 / 24", secant-placed shape pairs at those gaps for every shape
combination and rotations 0, 45°, 90°, 180°, -60°, 270°, random; touching circles on an axis; tangent
segments and tangent circles; degenerate segments and polygons; points on polygon vertices / edges /
1e-3–1 px either side; collinear, parallel, T-junction, shared-endpoint and origin-crossing segments;
sight lines that graze or end exactly on terrain vertices; elevation at 2.9 / 3.0 / 5.0 / 5.05 / 5.06";
board-edge placements at 0 / ±0.001 / ±0.5 / ±5 px; float `base_mm`; ovals with length < width and
ovals/rects without `base_dimensions`.

## 7. Not exported, and why

- **10e paths** (ruins/height LoS, 10e cover, `LineOfSightCalculator`, `LineOfSightManager`): the web
  app is 11e only (plan §9). `check_unit_coherency` is exported at both editions only because it is cheap.
- **Hidden / detection range** (`is_model_hidden`, `detection_range_inches_for`): depends on GameState
  battle round, unit flags and codex bonuses — rules state, not geometry. Its geometric parts are covered
  (`_obscured_by_dense_11e`, `model_to_model_distance_px`).
- **Unit-level wrappers** (`RulesEngine.unit_sight_line`, `_check_target_visibility`,
  `is_target_within_range_inches`, `_check_units_in_engagement_range`, `charge_targets_within_12`,
  `get_eligible_melee_model_indices`): need full board/unit/weapon state; they are thin loops over the
  exported pair functions and belong to Phase 2's replay-bundle parity.
- **Phase-internal checks** (DeploymentPhase infiltrators, MovementPhase `_is_touching_within_tolerance`,
  pile-in / consolidate / charge end conditions): port with their phases; inputs reduce to exported kernels.
- **Layout loading** (`_load_layout_from_json`, `_add_terrain_piece` rotation via float `Vector2.rotated`,
  `_convert_json_walls`): load-time transforms; the exported layouts carry the resulting px polygons, and
  the 11e layouts are explicit polygons (no rotation), so the port can load inches directly.
- **UI-only geometry** (`base_extent_px` rings, ghost visuals, `LoSDebugVisual`, measuring tape,
  `_resolve_block_point` beyond what the 11e line group records).
- `Geometry2D.get_closest_point_to_segment` and `edge_to_edge_distance_*`: unused by rules.

## 8. Float32 parity (port status, 2026-12-21)

The port exists: `web/packages/engine/src/geometry/` (`f32.ts`, `godot2d.ts`, `bases.ts`, `measure.ts`,
`polygon.ts`, `coherency.ts`, `terrain.ts`, `los.ts`, `objectives.ts`, `deployment.ts`, `index.ts`).
`web/packages/engine/test/geometry-parity.test.ts` replays all 34 golden groups (7,839 cases), plus the
57 layout pieces' derived data and the 110 zone-sourced `shape_wholly_in_polygon` cases through
`deployment.ts`. Result: **0 mismatches; every one of the 17,022 numeric outputs is bit-exact** (the
test's tolerance of 1e-4 inch is never used). No V8-vs-glibc trig difference showed up anywhere
(7,536 sample points, all oval/rotated cases), so the §2.2 trig caveat stayed theoretical.

**How the places below were found.** In a scratch copy, each module's float32 primitives were swapped
for plain doubles one module at a time (inputs still the exact Godot px), and the golden verdicts were
re-checked. Every entry lists the verdict flips that the double version produces, so each one is a place
where the float32 emulation (`Math.fround` on the same intermediates Godot rounds) is required. Do not
"simplify" these to doubles while Godot replays are the oracle (§2.3).

| # | Where (TS) | Godot | What float32 decides | Flips with doubles |
|---|---|---|---|---|
| 1 | `godot2d.segmentIntersectsSegmentPx` | `Geometry2D.segment_intersects_segment` | whole routine in float32, incl. `CMP_EPSILON` as `fround(1e-5)` and the float32 `is_equal_approx` tolerance | 14/300 cases: 2 shared-endpoint hits appear/disappear; 6 `origin` cases where float32 rounding lands the hit exactly on (0,0) (falsy, §3.1) or just off it. Knock-on: `check_line_intersects_terrain` 2 `end_on_edge` flips, `features_crossing` lists differ in 5/220 (e.g. the touching link-group halves `center_L`/`center_R`, `gantry-29`), 1 LoS `block_id` flip |
| 2 | `godot2d.segmentIntersectsCirclePx` | `Geometry2D.segment_intersects_circle` | float32 quadratic and discriminant | 3/220 tangent cases hit vs miss (`t` 0.4999 vs -1); feeds `_circle_overlaps_polygon`, so "within a terrain area" / visibility exclusions |
| 3 | `bases.ts` transforms (`rotatePoint` Vector2-ctor round, `toLocal` float32 subtract, float32 `normalized`/scale in closest-edge point, `Rect2` bounds) | `BaseShape.rotate_point / to_local_space`, `*.get_closest_edge_point`, `get_bounds` | base-edge points and local coordinates | `contains_point` 2 boundary cases; `models_overlap` 1 circle/oval pair (both orders); `is_within_coherency` 10/260; `is_in_engagement_range_shape_aware` 6/260; `model_outside_board` 3/260 (float32 `Rect2` at the ±0.001 px board-edge nudges); `check_unit_coherency` 12/210; objective range 2/260 |
| 4 | `measure.ts` final distances (`dist` in `modelDistancePxPrepared`, `edgeToPointDistancePx`) | `Vector2.distance_to` in `model_to_model_distance_px`, `model_edge_to_point_distance_px` | the float32 distance compared with a double threshold | `is_within_coherency` 1; `check_unit_coherency` 2; objective `within_6` 5/260 |
| 5 | `measure.nearestFreeSpot` (candidate `ideal + Vector2(cos, sin) * radius`, `distance_squared_to`) | `find_nearest_non_overlapping_position` | many ring candidates have IDENTICAL float32 squared distances, so the strict `<` keeps the first in angle order | 125/200 returned positions differ (by up to 8.3"); doubles break the ties arbitrarily |
| 6 | `polygon.pointToLineDistancePx` (float32 projection `a + (b - a) * t` and float32 distance) | `Measurement.point_to_line_distance` | tangent circles: `dist < radius` against the double radius | `circle_wholly_in_polygon` 5/230 tangent cases |
| 7 | `los.ts` sample points, `terrain.ts` sight points (`pos + Vector2(cos, sin) * r`, `lerp(0.33/0.67)`, oval rim via `toWorld`) | `EnhancedLineOfSight._generate_*_sample_points`, `TerrainManager._sight_points` | the exact end points of every sampled sight line | no verdict flips in the goldens, but 3,340 sample-point values change; kept float32 because each sight line ends there |

**The other direction: GDScript doubles that must NOT be rounded.** Godot keeps these in double, and the
port does too: `t = dot / (len * len)` in `point_to_line_distance` (float32 there changes 6 numeric outputs);
the oval `contains_point` normalised coordinates `(x / a)^2 + (y / b)^2` (float32 there flips 1
`contains_point` verdict); the half sizes `length / 2`, `width / 2`; the circle-circle radius sum; the
`get_edge_point` / `overlaps_with_segment` oval quadratics; the clamp `t` in the circle-segment tests
(computed in double, then cast to float32 by `Vector2 * t`); and every threshold (`inches * 40`,
`2.0 + 0.05`, `3.78740157 * 40`, ...), which is compared against a float32 distance widened to double.
Thresholds stay on the side (px or inches) Godot compares them on (§2.2); moving the coherency test from
inches to px happens to flip nothing in the goldens, but it is kept literal.

**Boundary conversion.** `toPx(p) = fround(p * 40)` recovered Godot's px for every input in the fixture
(0 mismatches), and the 11 circle radii survive `(r / 40) * 40` exactly, so radius / margin arguments
can be passed in inches too.

**Fixture caveat (exporter bug, not a port issue).** `export_geometry_goldens.gd` `_use_features()` hands
`_synth_features` to `TerrainManager.terrain_features` by reference; the `TM.load_terrain_layout(REAL_LAYOUT)`
before `g_objective_range` then runs `terrain_features.clear()` + append in place, so `_synth_features`
holds the real layout from then on. The "synthetic" half of `TerrainManager.unit_has_cover_11e` (cases
100-199) was generated and evaluated on the real layout (all 100 match there, 68/100 on the synthetic
layout), so the synthetic layout has no cover coverage. The test pins this with
`COVER_CASES_EVALUATED_ON_REAL`. Fix: `TM.terrain_features = features.duplicate()` in `_use_features`,
regenerate, then drop the override. No other group is affected (no other group after that reload uses
`_synth_features`).

**Not golden-verified** (status before the fuzz oracle of §9, which now covers the infiltrator helpers
and `unitFullyVisible11e`). `deployment.ts` infiltrator helpers (`infiltratorZoneEdgeDistance`,
`infiltratorClearOfZone`, `infiltratorModelEdgeDistance`, `infiltratorClearOfModels`) are ported from
`DeploymentPhase._validate_infiltrators_position` and built only from verified kernels, but no golden
exercises them. The same holds for `unitFullyVisible11e` (a loop over the verified `modelFullyVisible11e`),
the `CoverHooks.grantsCover` ability hook, and the `CollisionSettings.disableVehicleCollision` branch
(every golden ran with it off).

## 9. Adversarial fuzz oracle and known divergences (2026-12-21)

A second, independent oracle tries to break the port with nastier inputs than the goldens:

- Exporter: `40k/tools/parity/export_geometry_fuzz.gd` (seeds 9101-9136, none shared with the goldens).
  Run `godot --headless --path 40k --script res://tools/parity/export_geometry_fuzz.gd -- <out.json> [scale] [seed_offset]`
  (default out = `web/packages/engine/test/fixtures/godot-geometry-fuzz.json`, about 25 s; `scale` multiplies
  every case count, `seed_offset` shifts every seed, both are written to `meta`).
- Test: `web/packages/engine/test/geometry-fuzz.test.ts` (same exactness rules as the parity test;
  `GEOMETRY_FUZZ_FIXTURE=<path>` points it at a stress fixture).
- Inputs: coordinates from board scale down to subnormals and up to 1e20, 1e30, +-3.4e38 and +-1e39 (float32
  INF), the 2^24 grid, exact board edges, near-integers; rotations 0, PI/4 vs `deg_to_rad(45)`, 90, 179.9,
  TAU, +-1e-7, 100*PI, 1e6; float / 0 / 1 / 1000 mm bases, eccentric ovals and rects, missing, partial and
  zero-axis dimensions, models with no rotation / id / base fields; degenerate polygons (0-2 points),
  collinear, duplicate and repeated-closing vertices, bowties, slivers, clockwise, concave notches; points
  on vertices, edges, edge extensions and CMP_EPSILON nudges; LoS rays aimed exactly through polygon
  vertices; a synthetic layout with nested and duplicate areas, a vertex at (0,0), walls exactly 4" and
  4.0000001" tall, zero-length walls, a link group with far-apart halves, a parent chain deeper than the
  depth-4 cap, an orphan child, and odd categories; keyword lists `constructor`, `__proto__`, `toString`,
  `hasOwnProperty`.
- Two groups the goldens lack: `TerrainManager.unit_fully_visible_11e` and
  `DeploymentPhase._validate_infiltrators_position` (the real Godot function on a minimal `GameState`,
  editions 10 and 11, checking `infiltratorClearOfZone`, `infiltratorZoneEdgeDistance` and
  `infiltratorClearOfModels`).
- The exporter fixes the golden exporter's `_use_features` by-reference bug (§8) and its `_numtext`
  sign-of-zero bug (it writes -0.0 as "0.0"; the golden fixture has no -0.0 output, so nothing there is
  affected, but a regenerated golden could be).

**Result.** Default fixture: 36 groups, 9,457 cases, 37,266 checks, 0 mismatches, 19,761/19,761 numeric
outputs bit-exact. Stress runs (scale 6-8, seed offsets 1000-10000, about 52k-71k cases and 118k numeric
outputs each, 8 runs in total): 0 mismatches after the fixes below. `geometry-parity.test.ts` stays
38/38 green with the fixes.

**Mismatches the fuzz found, all fixed in the TS port** (none was a Godot bug or nondeterminism):

1. **Prototype keys in the keyword lookup.** `canUnitMoveThroughTerrain` read `can_move_through[k]` on a
   plain object, so a unit keyword `constructor` / `toString` / `hasOwnProperty` / `__proto__` hit
   `Object.prototype` and was treated as "may move through". Case: terrain penalties group,
   `keywords: ["constructor"]`, `movement_penalty_in` got 0, Godot 8 (121 mismatches in one run). Fix:
   own-property check (`Object.prototype.hasOwnProperty.call`).
2. **GDScript `min`/`max`/`minf`/`maxf`/`int` with NaN and overflow.** With coordinates near +-3.4e38,
   float32 differences overflow to INF and dot products give NaN. Godot (probed on 4.4.1):
   `min(1, NaN) = 1`, `min(NaN, 1) = NaN`, `max(0, NaN) = 0`, `minf(NaN, 1) = 1`, `minf(1, NaN) = NaN`,
   `maxf(0, NaN) = NaN`, and `int(INF) = int(NaN) = int(1e30) = -9223372036854775808`; JS `Math.min/max`
   always return NaN and `Math.trunc` keeps INF. Cases: `point_to_line_distance` on a +-3.4e38 segment got
   NaN, Godot `Infinity`; `model_within_px_of_polygon` on a polygon with +-3.4e38 vertices got false, Godot
   true. Fix: `gdMin`, `gdMax`, `minf`, `maxf`, `gdInt` in `f32.ts` (argument order matches the GDScript
   source), used in `polygon.ts` (projection clamp, edge-distance minimum), `objectives.ts`,
   `bases.ts`, `measure.ts`, `terrain.ts`.
3. **Swept-base sample count at infinite distance.** `sweptBaseHitsPiece` computes
   `int(ceil(dist / step))`; at an INF move distance Godot's `int` gives INT64_MIN, so `max(1, ...)` is 1
   sample, while the old `Math.trunc` gave INF and the loop would never end. Fixed with `gdInt` when the
   +-1e39 tier was added.

**Known divergences (not reproduced by any fixture; unported edge cases, low realism):**

- `alive` that is not a boolean: Godot uses GDScript truthiness, the port tests `alive === false`.
- `str(null)` is `"<null>"` in Godot; the port uses `''` / `null` for a null `link_group`,
  `parent_area_id` or id. Numeric ids: `str(5.0)` is `"5.0"` in Godot.
- `to_upper()` on non-ASCII keywords may differ from JS `toUpperCase()`.
- Empty feature list: Godot's `EnhancedLineOfSight` / `RulesEngine` fall back to the global
  `TerrainManager` when the board has no terrain; the port uses only the injected features (plan §2.3,
  no globals). A caller that passes `[]` expecting global terrain gets "no terrain".

**Plan §2.3 check.** `src/geometry` has no `Math.random`, `Date`, timers, `globalThis`, `process` or
`console`, no module-level mutable state, only relative `.ts` imports, does not mutate its inputs, and
takes terrain and settings as arguments. Nit: `index.ts` also exports px helpers (`distanceSquaredPx`,
`baseRadiusPx`, `mmToPx`, `inchesToPx`, and `baseShape` / `makeShape` return px shapes), so px leaks into
the otherwise inch-based public API.
