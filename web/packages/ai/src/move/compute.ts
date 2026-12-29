// Movement-toward-target planner core + terrain-aware pathing
// (AIDecisionMaker.gd, ported 1:1):
//
//   :99-190     terrain-penalty wrappers
//               _estimate_charge_terrain_penalty   estimateChargeTerrainPenalty
//               _estimate_move_terrain_penalty     estimateMoveTerrainPenalty
//               _move_terrain_fix_on               moveTerrainFixOn
//               _normal_move_terrain_penalty       normalMoveTerrainPenalty
//               _move_terrain_gate_failure         moveTerrainGateFailure
//               _log_move_terrain_change           logMoveTerrainChange
//   :14237-14946
//               _projected_move_end                projectedMoveEnd
//               _destinations_centroid             destinationsCentroid
//               _destinations_max_move_inches      destinationsMaxMoveInches
//               _compute_movement_toward_target    computeMovementTowardTarget (TWO-LEG wrapper)
//               _dogleg_legal                      doglegLegal
//               (_attach_move_waypoints is decide.ts attachMoveWaypoints)
//               _plan_dogleg                       planDogleg
//               _compute_movement_toward_target_impl computeMovementTowardTargetImpl
//               _find_unblocked_move_enhanced      findUnblockedMoveEnhanced
//               _find_cover_path                   findCoverPath
//               _position_has_cover                positionHasCover
//   :15260-15467
//               _any_edge_intersects               anyEdgeIntersects
//               _identify_blocking_terrain         identifyBlockingTerrain
//               _move_path_blocked                 movePathBlocked
//               _move_gate_model                   moveGateModel
//               _path_blocked_by_terrain           pathBlockedByTerrain
//               (_line_intersects_polygon is eval/damage.ts lineIntersectsPolygon)
//               _is_position_near_enemy            isPositionNearEnemy
//               _dest_overlaps_wall                destOverlapsWall
//               _path_blocked_by_solid_terrain     pathBlockedBySolidTerrain
//               _path_blocked_by_solid_terrain_direct pathBlockedBySolidTerrainDirect
//
// Also here (outside the slice, needed by it): _get_alive_models_with_positions
// (:24462) getAliveModelsWithPositions; the TerrainManager.can_move_through_11e
// adapter canMoveThrough11eAdapter (engine geometry canMoveThrough11e over the
// live board's pieces); Vector2.rotated / angle_to helpers.
//
// Number types: Vector2 values are float32 per component (compat ops). Godot
// real_t = float, so Vector2.rotated(a) is sinf/cosf of float(a): emulated as
// fround(Math.sin(fround(a))) — glibc sinf/cosf are < 1 ulp but not
// guaranteed correctly rounded, so a last-bit difference is possible on rare
// angles (the same class as plan §10 decision 10; not observed yet).
// Vector2.angle_to = atan2f(cross, dot) (f32math, bit-exact glibc port).
//
// Not ported here (sibling slices, imported by name): _clamp_move_for_weapon_range
// (eval/shoot-range.ts), _find_safer_position (eval/threat.ts),
// _try_move_with_collision_check / _try_formation_move / _get_monster_vehicle_models
// (move/collision.ts). _get_deployed_models_excluding_unit is the existing port in
// phases/scout.ts. SMAbilitiesC.ignores_vertical_distance (Grapnel Launchers,
// codex U) is neutral (false) for units with no grapnel ability text and throws
// NotPortedError otherwise.

import { add, dist, divS, dot, f, gdFormat, gdMin, intMod, length, maxf, minf, mulS, normalized, str, sub, truthy as vTruthy, vec, veq, type V } from '@w40k/engine/compat';
import { godotDefect } from '@w40k/engine/engine';
import { canMoveThrough11e, isPointInPolygonPx, isPointInPreparedPolygonPx, polygonBoundsPx, preparePolygonPx, segmentIntersectsSegmentPx, segmentMissesPolygonPx, segmentTruthyHitsPolygonEdgePx, type PolygonBounds } from '@w40k/engine/geometry';
import { isTrackedState, stateEpoch } from '@w40k/engine/core';
import { legCostInches } from '@w40k/engine/preview/movement';
import { geomModel } from '@w40k/engine/missions';
import { NotPortedError, type AiContext } from '../context.ts';
import { gdFloat, gdInt, get, has, isEmpty, stripEdges, truthy, type Dict } from '../gd.ts';
import { getParam } from '../params.ts';
import { SILENT_AI_LOG } from '../memory.ts';
import { AI_CONSTS } from '../params.defaults.ts';
import { atan2f } from '../f32math.ts';
import { dn, PIXELS_PER_INCH, BOARD_WIDTH_PX, BOARD_HEIGHT_PX, positionCollidesWithDeployed, type Obstacle } from '../util.ts';
import { getModelPosition, getUnitCentroid, lineIntersectsPolygon } from '../eval/damage.ts';
import { engagementRangePx } from '../eval/turn-plan.ts';
import { getDeployedModelsExcludingUnit } from '../phases/scout.ts';
import { clampMoveForWeaponRange } from '../eval/shoot-range.ts';
import { findSaferPosition } from '../eval/threat.ts';
import { edgeMarginPx, enemyPathTester, getMonsterVehicleModels, tryFormationMove, tryMoveWithCollisionCheck, type OriginalPositions } from './collision.ts';
import { pipMayHit, piecesForMoveThrough } from './terrain-prefilter.ts';

const BASE_MARGIN_PX = AI_CONSTS.BASE_MARGIN_PX.value as number;
const MOVE_TERRAIN_GATE_SWEEP_SHARE = AI_CONSTS.MOVE_TERRAIN_GATE_SWEEP_SHARE.value as number;
const NEG_INF = -Infinity;

/** model_id -> Vector2 (Godot `original_positions` dict; null = Vector2.INF): collision.ts's type. */
export type { OriginalPositions };

function origGet(op: OriginalPositions, id: string): V | null {
  if (op instanceof Map) return op.has(id) ? (op.get(id) as V | null) : null;
  const o = op as { readonly [k: string]: V | null };
  return Object.hasOwn(o, id) ? o[id] : null;
}

// ---------------------------------------------------------------- Godot math helpers

/** deg_to_rad (double). */
export const degToRad = (d: number): number => d * (Math.PI / 180.0);
/** rad_to_deg (double). */
export const radToDeg = (r: number): number => r * (180.0 / Math.PI);

/** Vector2.rotated(by): real_t = float -> sinf/cosf of float(by), float32 products. */
export function rotated(v: V, by: number): V {
  const a = f(by);
  const s = f(Math.sin(a));
  const co = f(Math.cos(a));
  return { x: f(f(v.x * co) - f(v.y * s)), y: f(f(v.x * s) + f(v.y * co)) };
}

/** Vector2.cross */
export function cross(a: V, b: V): number {
  return f(f(a.x * b.y) - f(a.y * b.x));
}

/** Vector2.angle_to(to) = atan2f(cross, dot). */
export function angleTo(a: V, b: V): number {
  return atan2f(cross(a, b), dot(a, b));
}

/** A polygon Variant (PackedVector2Array / Array of Vector2 or {x, y}) as float32 px points (no size filter). */
function polyPoints(polygon: unknown): V[] {
  let poly = polygon;
  if (poly !== null && typeof poly === 'object' && !Array.isArray(poly) && Array.isArray(get(poly, 'data', null))) poly = get(poly, 'data', []);
  if (!Array.isArray(poly)) return [];
  const out: V[] = [];
  for (const p of poly) {
    if (p !== null && typeof p === 'object') out.push(vec(gdFloat(get(p, 'x', 0)), gdFloat(get(p, 'y', 0))));
  }
  return out;
}

function keywordIn(kw: readonly unknown[], k: string): boolean {
  return kw.includes(k);
}

/** _get_alive_models_with_positions (:24462) */
export function getAliveModelsWithPositions(_c: AiContext, unit: Dict): Dict[] {
  const alive: Dict[] = [];
  for (const model of get(unit, 'models', []) as Dict[]) {
    if (truthy(get(model, 'alive', true)) && get(model, 'position', null) !== null) alive.push(model);
  }
  return alive;
}

/** Destination entry ([x, y] array or a Vector2) as float32, null when unusable. */
function destPoint(p: unknown): V | null {
  if (Array.isArray(p)) return p.length >= 2 ? vec(gdFloat(p[0]), gdFloat(p[1])) : null;
  if (p !== null && typeof p === 'object' && has(p, 'x')) return vec(gdFloat(get(p, 'x', 0)), gdFloat(get(p, 'y', 0)));
  return null;
}

/**
 * TerrainManager.can_move_through_11e(model_keywords, from, to, extra_keywords, model)
 * over the live board (engine geometry). `model` is a Godot model dict with a px
 * position, or {} for the centre line.
 */
export function canMoveThrough11eAdapter(c: AiContext, keywords: readonly unknown[], from: V, to: V, extraKeywords: readonly unknown[] = [], model: Dict = {}): { allowed: boolean; blockers: string[] } {
  // Speed (decision-neutral): only the pieces the engine could count as blockers (move/terrain-prefilter.ts).
  const pieces = piecesForMoveThrough(c.terrain.terrainFeatures(), from, to, isEmpty(model) ? 0 : baseExtentPx(model));
  return canMoveThrough11e(keywords.map(String), { x: from.x / PIXELS_PER_INCH, y: from.y / PIXELS_PER_INCH }, { x: to.x / PIXELS_PER_INCH, y: to.y / PIXELS_PER_INCH },
    pieces, extraKeywords.map(String), isEmpty(model) ? null : geomModel(model), 11);
}

/** The largest dimension of a model's base in px (>= twice the engine shape's half extent); Infinity if not a number. */
function baseExtentPx(model: Dict): number {
  const bm = Number(get(model, 'base_mm', 32));
  const dims = get(model, 'base_dimensions', {}) as Dict;
  const mm = Math.max(Math.abs(bm), Math.abs(Number(get(dims, 'length', bm))), Math.abs(Number(get(dims, 'width', bm * 0.6))));
  const px = mm * (PIXELS_PER_INCH / 25.4);
  return Number.isFinite(px) ? px : Infinity;
}

function profInc(c: AiContext, key: string): void {
  const p = c.mem.persist.prof;
  p.set(key, (p.get(key) ?? 0) + 1);
}

// ---------------------------------------------------------------- terrain penalty wrappers (:99-190)

/** _estimate_charge_terrain_penalty */
export function estimateChargeTerrainPenalty(c: AiContext, fromPos: V, toPos: V, hasFly: boolean, unitKeywords: readonly unknown[] = []): number {
  return c.terrain.calculateChargeTerrainPenalty(fromPos, toPos, hasFly, unitKeywords);
}

/** SMAbilitiesC.ignores_vertical_distance (Grapnel Launchers): codex U; neutral without the ability. */
function ignoresVerticalDistance(c: AiContext, unit: Dict, unitId: string): boolean {
  const u = (get(get(c.gameState.state, 'units', {}), unitId, unit) ?? unit) as Dict;
  for (const ab of get(get(u, 'meta', {}), 'abilities', []) as unknown[]) {
    const nm = typeof ab === 'string' ? ab : str(get(ab, 'name', ''));
    if (nm.toLowerCase().includes('grapnel')) throw new NotPortedError('U (codex / faction & unit abilities)', 'SMAbilitiesC.ignores_vertical_distance (Grapnel Launchers)');
  }
  return false;
}

/** _estimate_move_terrain_penalty */
export function estimateMoveTerrainPenalty(c: AiContext, fromPos: V, toPos: V, unitKeywords: readonly unknown[], unit: Dict = {}): number {
  if (keywordIn(unitKeywords, 'FLY')) return 0.0;
  for (const enh of get(get(unit, 'meta', {}), 'enhancements', []) as unknown[]) {
    const enhName = typeof enh === 'string' ? enh : (enh !== null && typeof enh === 'object' && !Array.isArray(enh) ? get(enh, 'name', '') : '');
    if (stripEdges(str(enhName)).toLowerCase() === 'kustom shokk box') return 0.0;
  }
  let penalty = gdFloat(c.terrain.calculateMovementTerrainPenalty(fromPos, toPos, false, unitKeywords));
  const toT = c.terrain.getTerrainAtPosition(toPos);
  if (toT === null || c.terrain.canUnitMoveThroughTerrain(unitKeywords, toT)) return penalty;
  const unitId = str(get(unit, 'id', ''));
  if (unitId !== '' && ignoresVerticalDistance(c, unit, unitId)) return penalty;
  const fromT = c.terrain.getTerrainAtPosition(fromPos);
  const fromH = fromT === null ? 0.0 : gdFloat(c.terrain.getHeightInches(fromT));
  const toH = gdFloat(c.terrain.getHeightInches(toT));
  if (toH > fromH) penalty += toH - fromH;
  return penalty;
}

/** _move_terrain_fix_on */
export function moveTerrainFixOn(c: AiContext, unit: Dict): boolean {
  // GODOT DEFECT AI3-MOVE-TERRAIN (copied): FIX_MOVE_TERRAIN_11E ships off (AIDecisionMaker.gd:1928), so the
  // Normal/Advance planner prices terrain with the charge cost and gates paths with the legacy polygon rule:
  // the engine then refuses a move that pays a climb (rule 13.06) or crosses dense terrain.
  // Fixed: the fix is on for every profile (same seat rule as the param).
  if (godotDefect(c.engine, 'AI3-MOVE-TERRAIN') && getParam(c.mem, 'FIX_MOVE_TERRAIN_11E') < 0.5) return false;
  const cp = c.mem.caches.currentPlayer;
  return cp > 0 && gdInt(get(unit, 'owner', 0)) === cp;
}

/** _normal_move_terrain_penalty */
export function normalMoveTerrainPenalty(c: AiContext, fromPos: V, toPos: V, hasFly: boolean, unitKeywords: readonly unknown[], unit: Dict): number {
  if (!moveTerrainFixOn(c, unit)) return estimateChargeTerrainPenalty(c, fromPos, toPos, hasFly, unitKeywords);
  return estimateMoveTerrainPenalty(c, fromPos, toPos, unitKeywords, unit);
}

/** _move_terrain_gate_failure: "" when every destination fits move_cap_px. */
export function moveTerrainGateFailure(c: AiContext, destinations: Dict, originalPositions: OriginalPositions, unit: Dict, moveCapPx: number): string {
  const kws = get(get(unit, 'meta', {}), 'keywords', []) as unknown[];
  for (const mid of Object.keys(destinations)) {
    const orig = origGet(originalPositions, mid);
    if (orig === null) continue;
    const dp = destinations[mid] as unknown[];
    const d = vec(gdFloat(dp[0]), gdFloat(dp[1]));
    const rawPx = dist(orig, d);
    const penIn = estimateMoveTerrainPenalty(c, orig, d, kws, unit);
    if (rawPx + penIn * PIXELS_PER_INCH > moveCapPx + 0.5) {
      return gdFormat('%s %.1f" + %.1f" > %.1f"', [str(mid), rawPx / PIXELS_PER_INCH, penIn, moveCapPx / PIXELS_PER_INCH]);
    }
  }
  return '';
}

/**
 * GODOT DEFECT AI3-MOVE-CAP (fixed): with FIX_MOVE_TERRAIN_11E off (Godot's shipped 0.0) the placement fallbacks of a
 * normal move (resolveMovementCollision's spiral, tryFormationMove's rings) cap a candidate by its raw distance only,
 * while MovementPhase._validate_stage_model_move charges distance + _get_movement_terrain_penalty (difficult ground
 * +2" per piece, vertical climb) against the move cap, so a spot across difficult ground is refused ("would exceed
 * movement cap"). This asks the engine's own cost (legCostInches, the function the validator uses) for every
 * destination: "" when each fits moveCapPx.
 */
export function engineMoveCapFailure(c: AiContext, destinations: Dict, originalPositions: OriginalPositions, unit: Dict, moveCapPx: number): string {
  const unitId = str(get(unit, 'id', ''));
  if (unitId === '') return '';
  for (const mid of Object.keys(destinations)) {
    const orig = origGet(originalPositions, mid);
    if (orig === null) continue;
    const dp = destinations[mid] as unknown[];
    const d = vec(gdFloat(dp[0]), gdFloat(dp[1]));
    const costIn = legCostInches(c.engine, c.gameState.state, unitId, orig, d);
    if (costIn * PIXELS_PER_INCH > moveCapPx + 0.5) {
      return gdFormat('%s %.1f" (engine cost) > %.1f"', [str(mid), costIn, moveCapPx / PIXELS_PER_INCH]);
    }
  }
  return '';
}

/** _log_move_terrain_change: prints one [FIX_MOVE_TERRAIN_11E] line when the costs differ. */
export function logMoveTerrainChange(c: AiContext, fromPos: V, toPos: V, hasFly: boolean, unitKeywords: readonly unknown[], unit: Dict, newPen: number, what: string): boolean {
  // Perf (exact): the old cost is computed only to print it; with a silent log there is nothing to print (the
  // return value only says whether a line was printed).
  if (c.log === SILENT_AI_LOG) return false;
  const oldPen = estimateChargeTerrainPenalty(c, fromPos, toPos, hasFly, unitKeywords);
  if (Math.abs(oldPen - newPen) <= 0.001) return false;
  c.log(gdFormat('AIDecisionMaker: [FIX_MOVE_TERRAIN_11E] %s %s old=%.1f new=%.1f', [dn(unit, str(get(unit, 'id', '?'))), what, oldPen, newPen]));
  return true;
}

// ---------------------------------------------------------------- small move helpers (:14237-14274)

/** _projected_move_end */
export function projectedMoveEnd(_c: AiContext, from: V, toward: V, moveInches: number): V {
  const d = dist(from, toward);
  if (d < 0.001) return from;
  return add(from, mulS(divS(sub(toward, from), d), minf(moveInches * PIXELS_PER_INCH, d)));
}

/** _destinations_centroid (null = Vector2.INF) */
export function destinationsCentroid(_c: AiContext, dests: Dict): V | null {
  let sum: V = { x: 0, y: 0 };
  let n = 0;
  for (const mid of Object.keys(dests)) {
    const p = dests[mid];
    if (Array.isArray(p)) {
      if (p.length >= 2) {
        sum = add(sum, vec(gdFloat(p[0]), gdFloat(p[1])));
        n += 1;
      }
    } else if (p !== null && typeof p === 'object' && has(p, 'x')) {
      sum = add(sum, p as V);
      n += 1;
    }
  }
  return n > 0 ? divS(sum, n) : null;
}

/** _destinations_max_move_inches: longest distance any model travels (inches), -1 if unknown. */
export function destinationsMaxMoveInches(_c: AiContext, models: readonly Dict[], dests: Dict): number {
  let best = -1.0;
  for (const m of models) {
    const mid = str(get(m, 'id', ''));
    if (mid === '' || !has(dests, mid)) continue;
    const to = destPoint(dests[mid]);
    const from = getModelPosition(m);
    if (to !== null && from !== null) best = maxf(best, dist(from, to) / PIXELS_PER_INCH);
  }
  return best;
}

// ---------------------------------------------------------------- TWO-LEG wrapper + dogleg

/**
 * GODOT DEFECT AI3-PATH-ENEMY (fixed): the enemy-path tester of the unit being planned (enemyPathTester), keyed by
 * the AI memory, so pathBlockedBySolidTerrain refuses a TWO-LEG dogleg whose legs cross an enemy base. Unset in faithful.
 */
const doglegEnemyTester = new WeakMap<object, (from: V, to: V, model: Dict) => boolean>();

/** AI3-DOGLEG-WAYPOINT (fixed): planning again without a dogleg, because its waypoint would stand on a squad mate. */
const doglegOff = new WeakSet<object>();

/** _compute_movement_toward_target: the impl plus the TWO-LEG waypoint bookkeeping. */
export function computeMovementTowardTarget(c: AiContext, unit: Dict, unitId: string, targetPos: V | null, moveInches: number, snapshot: Dict, enemies: Dict,
  maxWeaponRange = 0.0, threatData: readonly Dict[] = [], objectives: readonly V[] = []): Dict {
  const p = c.mem.persist;
  p.moveWaypointOffset = null;
  const crossesEnemy = enemyPathTester(c, unit); // GODOT DEFECT AI3-PATH-ENEMY (null = Godot: legs not tested)
  if (crossesEnemy !== null) doglegEnemyTester.set(c.mem, crossesEnemy);
  let dests: Dict;
  try {
    dests = computeMovementTowardTargetImpl(c, unit, unitId, targetPos, moveInches, snapshot, enemies, maxWeaponRange, threatData, objectives);
  } finally {
    doglegEnemyTester.delete(c.mem);
  }
  const offset = p.moveWaypointOffset;
  p.moveWaypointOffset = null;
  if (offset === null || isEmpty(dests)) return dests;
  const kw = get(get(unit, 'meta', {}), 'keywords', []) as unknown[];
  const entries: Dict[] = p.moveWaypointLog.get(unitId) ?? [];
  const fresh: Dict[] = [];
  for (const m of getAliveModelsWithPositions(c, unit)) {
    const mid = str(get(m, 'id', ''));
    if (!has(dests, mid)) continue;
    const to = destPoint(dests[mid]) as V;
    const from = getModelPosition(m) as V;
    const bm = gdInt(get(m, 'base_mm', 32));
    const bt = str(get(m, 'base_type', 'circular'));
    const bd = get(m, 'base_dimensions', {}) as Dict;
    if (!pathBlockedBySolidTerrainDirect(c, from, to, bm, bt, bd, kw)) continue;
    if (!doglegLegal(c, from, add(from, offset), to, bm, bt, bd, kw, p.moveWaypointCapPx)) continue;
    // GODOT DEFECT AI3-PATH-ENEMY: (fixed) no waypoint whose legs cross an enemy base (each leg is its own stage).
    if (crossesEnemy !== null && (crossesEnemy(from, add(from, offset), m) || crossesEnemy(add(from, offset), to, m))) continue;
    fresh.push({ model_id: mid, dest: to, wp: add(from, offset) });
  }
  // GODOT DEFECT AI3-DOGLEG-WAYPOINT: (fixed) the driver stages the models one by one, so a waypoint must also be clear of the squad
  // mates as they stand by then (the earlier ones at their destinations). If one is not, plan again without a dogleg.
  if (!godotDefect(c.engine, 'AI3-DOGLEG-WAYPOINT') && waypointOnSquadMate(c, unit, dests, fresh)) {
    doglegOff.add(c.mem);
    try {
      return computeMovementTowardTarget(c, unit, unitId, targetPos, moveInches, snapshot, enemies, maxWeaponRange, threatData, objectives);
    } finally {
      doglegOff.delete(c.mem);
    }
  }
  entries.push(...fresh);
  if (entries.length > 0) p.moveWaypointLog.set(unitId, entries);
  return dests;
}

/** _dogleg_legal: both legs clear of solid terrain and the summed path (+ per-leg penalty) fits cap_px. */
export function doglegLegal(c: AiContext, from: V, wp: V, to: V, baseMm: number, baseType: string, baseDimensions: Dict, kw: readonly unknown[], capPx: number): boolean {
  if (pathBlockedBySolidTerrainDirect(c, from, wp, baseMm, baseType, baseDimensions, kw)) return false;
  if (pathBlockedBySolidTerrainDirect(c, wp, to, baseMm, baseType, baseDimensions, kw)) return false;
  if (capPx > 0.0) {
    const fly = keywordIn(kw, 'FLY');
    const pathPx = dist(from, wp) + dist(wp, to)
      + (estimateChargeTerrainPenalty(c, from, wp, fly, kw) + estimateChargeTerrainPenalty(c, wp, to, fly, kw)) * PIXELS_PER_INCH;
    if (pathPx > capPx) return false;
  }
  return true;
}

/** AI3-DOGLEG-WAYPOINT (fixed profile): does a waypoint overlap a squad mate at the moment the driver stages it? */
function waypointOnSquadMate(c: AiContext, unit: Dict, dests: Dict, entries: readonly Dict[]): boolean {
  if (entries.length === 0) return false;
  const order = Object.keys(dests);
  const mates = getAliveModelsWithPositions(c, unit).map((m) => ({ m, id: str(get(m, 'id', '')) }));
  for (const e of entries) {
    const at = order.indexOf(str(e.model_id));
    const me = mates.find((x) => x.id === e.model_id)!.m;
    const others: Obstacle[] = mates.filter((x) => x.id !== e.model_id).map((x) => {
      const k = order.indexOf(x.id);
      return { position: (k >= 0 && k < at ? destPoint(dests[x.id]) : getModelPosition(x.m)) as V, base_mm: gdInt(get(x.m, 'base_mm', 32)), base_type: str(get(x.m, 'base_type', 'circular')), base_dimensions: get(x.m, 'base_dimensions', {}) as Dict };
    });
    if (positionCollidesWithDeployed(e.wp as V, gdInt(get(me, 'base_mm', 32)), others, 0.0, get(me, 'base_type', 'circular'), get(me, 'base_dimensions', {}))) return true;
  }
  return false;
}

/** AI3-DOGLEG-WAYPOINT (fixed profile): would any alive model of the unit, shifted by `offset`, overlap another model or leave the board? */
function doglegWaypointOccupied(c: AiContext, aliveModels: readonly Dict[], snapshot: Dict, unitId: string): (offset: V) => boolean {
  let obstacles: Obstacle[] | null = null;
  return (offset: V): boolean => {
    obstacles ??= getDeployedModelsExcludingUnit(snapshot, unitId);
    for (const m of aliveModels) {
      const pos = getModelPosition(m);
      if (pos === null) continue;
      const wp = add(pos, offset);
      const edge = edgeMarginPx(c, gdInt(get(m, 'base_mm', 32)), get(m, 'base_type', 'circular'), get(m, 'base_dimensions', {}));
      if (wp.x < edge || wp.y < edge || wp.x > BOARD_WIDTH_PX - edge || wp.y > BOARD_HEIGHT_PX - edge) return true;
      if (positionCollidesWithDeployed(wp, gdInt(get(m, 'base_mm', 32)), obstacles, 1.0, get(m, 'base_type', 'circular'), get(m, 'base_dimensions', {}))) return true;
    }
    return false;
  };
}

/** _plan_dogleg: best two-leg path toward target_pos; {} when nothing clears. */
export function planDogleg(c: AiContext, centroid: V, targetPos: V, movePx: number, baseMm: number, baseType: string, baseDimensions: Dict, kw: readonly unknown[], terrainFeatures: readonly unknown[],
  wpOccupied: ((offset: V) => boolean) | null = null): Dict {
  const toT = sub(targetPos, centroid);
  const distT = length(toT);
  if (distT < 1.0) return {};
  const dir = divS(toT, distT);
  let best: Dict = {};
  let bestProgress = NEG_INF;
  const maxLeg1 = gdInt(Math.floor(movePx / PIXELS_PER_INCH)) - 1;
  for (const deg of [15, -15, 30, -30, 45, -45, 60, -60, 75, -75, 90, -90]) {
    const d1Dir = rotated(dir, degToRad(deg));
    for (let leg1In = 1; leg1In < maxLeg1 + 1; leg1In++) {
      const wp = add(centroid, mulS(d1Dir, leg1In * PIXELS_PER_INCH));
      if (wp.x < BASE_MARGIN_PX || wp.y < BASE_MARGIN_PX || wp.x > BOARD_WIDTH_PX - BASE_MARGIN_PX || wp.y > BOARD_HEIGHT_PX - BASE_MARGIN_PX) break;
      if (pathBlockedByTerrain(c, centroid, wp, kw, terrainFeatures) || pathBlockedBySolidTerrainDirect(c, centroid, wp, baseMm, baseType, baseDimensions, kw)) break;
      if (wpOccupied !== null && wpOccupied(sub(wp, centroid))) continue;
      const leftPx = movePx - leg1In * PIXELS_PER_INCH;
      const wpToT = sub(targetPos, wp);
      const fin = add(wp, mulS(normalized(wpToT), minf(leftPx, length(wpToT))));
      if (pathBlockedByTerrain(c, wp, fin, kw, terrainFeatures) || !doglegLegal(c, centroid, wp, fin, baseMm, baseType, baseDimensions, kw, movePx)) continue;
      const progress = distT - dist(fin, targetPos);
      if (progress > bestProgress) {
        bestProgress = progress;
        best = { wp_offset: sub(wp, centroid), final_vector: sub(fin, centroid), progress_px: progress, angle: deg, leg1_in: leg1In };
      }
    }
  }
  return best;
}

// ---------------------------------------------------------------- the planner (:14384-14786)

function maxDistOf(destinations: Dict, originalPositions: OriginalPositions): number {
  let maxDist = 0.0;
  for (const mid of Object.keys(destinations)) {
    const orig = origGet(originalPositions, mid);
    if (orig !== null) {
      const dp = destinations[mid] as unknown[];
      const d = dist(orig, vec(gdFloat(dp[0]), gdFloat(dp[1])));
      if (d > maxDist) maxDist = d;
    }
  }
  return maxDist;
}

/** _compute_movement_toward_target_impl: model_id -> [x, y] (insertion order = staging order), {} when no move. */
export function computeMovementTowardTargetImpl(c: AiContext, unit: Dict, unitId: string, targetPos: V | null, moveInches: number, snapshot: Dict, enemies: Dict,
  maxWeaponRange = 0.0, threatData: readonly Dict[] = [], objectives: readonly V[] = []): Dict {
  if (targetPos === null) return {};
  const notes = c.mem.persist.moveShapeNotes;
  const aliveModels = getAliveModelsWithPositions(c, unit);
  if (aliveModels.length === 0) return {};
  const centroid = getUnitCentroid(unit);
  if (centroid === null) return {};

  const direction = normalized(sub(targetPos, centroid));
  const movePx = moveInches * PIXELS_PER_INCH;
  const distToTarget = dist(centroid, targetPos);
  const actualMovePx = gdMin(movePx, distToTarget);
  const moveVector = mulS(direction, actualMovePx);

  const terrainFeatures = get(get(snapshot, 'board', {}), 'terrain_features', []) as unknown[];
  const unitKeywords = get(get(unit, 'meta', {}), 'keywords', []) as unknown[];

  const leadModel: Dict = aliveModels.length > 0 ? aliveModels[0] : {};
  let finalMoveVector = findUnblockedMoveEnhanced(c, centroid, moveVector, actualMovePx, unitKeywords, terrainFeatures, enemies, unit,
    gdInt(get(leadModel, 'base_mm', 0)), str(get(leadModel, 'base_type', 'circular')), get(leadModel, 'base_dimensions', {}) as Dict);

  // TWO-LEG
  let doglegActive = false;
  const leadBm = gdInt(get(leadModel, 'base_mm', 0));
  if (leadBm > 0 && !doglegOff.has(c.mem) && !keywordIn(unitKeywords, 'FLY')
    && pathBlockedBySolidTerrainDirect(c, centroid, add(centroid, moveVector), leadBm, str(get(leadModel, 'base_type', 'circular')), get(leadModel, 'base_dimensions', {}) as Dict, unitKeywords)) {
    // GODOT DEFECT AI3-DOGLEG-WAYPOINT (copied): the TWO-LEG waypoint is checked against terrain only; the
    // driver stages it first, and the engine refuses a waypoint on another model ("Cannot end move on top of
    // another model"), then the straight line through the solid feature. Fixed: a waypoint where a model of
    // the unit would overlap another model is skipped (the next leg length / angle is tried).
    const wpOccupied = godotDefect(c.engine, 'AI3-DOGLEG-WAYPOINT') ? null : doglegWaypointOccupied(c, aliveModels, snapshot, unitId);
    const dl = planDogleg(c, centroid, targetPos, moveInches * PIXELS_PER_INCH * 0.95, leadBm, str(get(leadModel, 'base_type', 'circular')), get(leadModel, 'base_dimensions', {}) as Dict,
      unitKeywords, terrainFeatures, wpOccupied);
    const singleProgress = !veq(finalMoveVector, { x: 0, y: 0 }) ? dist(centroid, targetPos) - dist(add(centroid, finalMoveVector), targetPos) : NEG_INF;
    if (!isEmpty(dl) && gdFloat(dl.progress_px) > singleProgress + PIXELS_PER_INCH * 0.5) {
      c.log(gdFormat('AIDecisionMaker: [TWO-LEG] %s doglegs around solid terrain: %d" at %d°, then on toward target (%.1f" progress vs %.1f" single line)', [
        dn(unit, unitId), gdInt(dl.leg1_in), gdInt(dl.angle), gdFloat(dl.progress_px) / PIXELS_PER_INCH,
        singleProgress > NEG_INF ? singleProgress / PIXELS_PER_INCH : 0.0]));
      for (let i = notes.length - 1; i > -1; i--) {
        if (str(notes[i]).startsWith('Straight line to the target is blocked')) notes.splice(i, 1);
      }
      let dlBlockers = '';
      const travDl = canMoveThrough11eAdapter(c, unitKeywords, centroid, add(centroid, moveVector), [], {
        position: centroid, base_mm: leadBm, base_type: str(get(leadModel, 'base_type', 'circular')), base_dimensions: get(leadModel, 'base_dimensions', {}) });
      if (travDl.blockers.length > 0) dlBlockers = gdFormat(' (%s)', [travDl.blockers.join(', ')]);
      notes.push(gdFormat('Straight line is blocked by solid terrain%s its base can\'t cross — goes around it: %d" to the side first, then on toward the target (%.1f" closer this turn vs %.1f" on the best single line)', [
        dlBlockers, gdInt(dl.leg1_in), gdFloat(dl.progress_px) / PIXELS_PER_INCH, maxf(singleProgress, 0.0) / PIXELS_PER_INCH]));
      finalMoveVector = dl.final_vector as V;
      c.mem.persist.moveWaypointOffset = dl.wp_offset as V;
      c.mem.persist.moveWaypointCapPx = moveInches * PIXELS_PER_INCH * 0.95;
      doglegActive = true;
    }
  }

  if (veq(finalMoveVector, { x: 0, y: 0 })) {
    c.log('AIDecisionMaker: All movement paths blocked by terrain');
    return {};
  }

  // Terrain elevation penalty
  const hasFlyMove = keywordIn(unitKeywords, 'FLY');
  if (!hasFlyMove && !doglegActive) {
    const destCandidate = add(centroid, finalMoveVector);
    let terrainMovePenalty = normalMoveTerrainPenalty(c, centroid, destCandidate, false, unitKeywords, unit);
    if (moveTerrainFixOn(c, unit)) logMoveTerrainChange(c, centroid, destCandidate, false, unitKeywords, unit, terrainMovePenalty, 'move terrain penalty');
    if (terrainMovePenalty > 0.0) {
      let rawMoveInches = length(finalMoveVector) / PIXELS_PER_INCH;
      let allowedRawInches = moveInches - terrainMovePenalty;
      if (terrainMovePenalty > 1.0) {
        const baseDir = normalized(finalMoveVector);
        let bestAltVector = finalMoveVector;
        let bestAltScore = NEG_INF;
        let bestAltPenalty = terrainMovePenalty;
        const tryAngles = [degToRad(15), degToRad(-15), degToRad(30), degToRad(-30), degToRad(45), degToRad(-45), degToRad(60), degToRad(-60), degToRad(75), degToRad(-75)];
        const directScore = (actualMovePx / PIXELS_PER_INCH) - terrainMovePenalty;
        for (const angle of tryAngles) {
          const altDir = rotated(baseDir, angle);
          const altVector = mulS(altDir, actualMovePx);
          const altDest = add(centroid, altVector);
          if (altDest.x < BASE_MARGIN_PX || altDest.y < BASE_MARGIN_PX || altDest.x > BOARD_WIDTH_PX - BASE_MARGIN_PX || altDest.y > BOARD_HEIGHT_PX - BASE_MARGIN_PX) continue;
          if (moveTerrainFixOn(c, unit) && movePathBlocked(c, centroid, altDest, unitKeywords, terrainFeatures, unit)) continue;
          const altPenalty = normalMoveTerrainPenalty(c, centroid, altDest, false, unitKeywords, unit);
          const targetDir = normalized(sub(targetPos, centroid));
          const progressRatio = dot(altDir, targetDir);
          const effectiveProgress = (actualMovePx / PIXELS_PER_INCH) * progressRatio;
          const altScore = effectiveProgress - altPenalty;
          if (altScore > bestAltScore) {
            bestAltScore = altScore;
            bestAltPenalty = altPenalty;
            bestAltVector = altVector;
          }
        }
        if (directScore < bestAltScore) {
          c.log(gdFormat('AIDecisionMaker: Found terrain-avoiding path (penalty %.1f" -> %.1f", net progress %.1f") at alternate angle', [terrainMovePenalty, bestAltPenalty, bestAltScore]));
          notes.push(gdFormat('Angled around terrain that would cost %.1f" of climbing (%.1f" on the new line)', [terrainMovePenalty, bestAltPenalty]));
          finalMoveVector = bestAltVector;
          terrainMovePenalty = bestAltPenalty;
          rawMoveInches = length(finalMoveVector) / PIXELS_PER_INCH;
          allowedRawInches = moveInches - terrainMovePenalty;
        }
      }
      if (terrainMovePenalty > 0.0) {
        const minEffectiveInches = 2.0;
        let effectivePenalty = minf(terrainMovePenalty, moveInches - minEffectiveInches);
        if (effectivePenalty < 0.0) effectivePenalty = 0.0;
        allowedRawInches = moveInches - effectivePenalty;
        if (allowedRawInches < rawMoveInches) {
          const scale = allowedRawInches / rawMoveInches;
          finalMoveVector = mulS(finalMoveVector, scale);
          c.log(gdFormat('AIDecisionMaker: Terrain penalty %.1f" (capped to %.1f") reduces effective move from %.1f" to %.1f"', [terrainMovePenalty, effectivePenalty, rawMoveInches, allowedRawInches]));
        }
      }
    }
  }

  // MOV-1: clamp to keep weapon range
  if (maxWeaponRange > 0.0) {
    const unitName = dn(unit, unitId);
    finalMoveVector = clampMoveForWeaponRange(c, centroid, finalMoveVector, maxWeaponRange, enemies, unitName) as V;
    if (veq(finalMoveVector, { x: 0, y: 0 })) return {};
  }

  // AI-TACTIC-4: threat-aware adjustment
  if (threatData.length > 0) {
    const desiredDest = add(centroid, finalMoveVector);
    const saferDest = findSaferPosition(c, centroid, desiredDest, movePx, threatData, unit, objectives, enemies) as V;
    if (!veq(saferDest, desiredDest)) finalMoveVector = sub(saferDest, centroid);
  }

  const deployedModels = getDeployedModelsExcludingUnit(snapshot, unitId);
  const firstModel: Dict = aliveModels.length > 0 ? aliveModels[0] : {};
  const baseMmRaw = get(firstModel, 'base_mm', 32);
  const baseMm = gdInt(baseMmRaw);
  const baseType = str(get(firstModel, 'base_type', 'circular'));
  const baseDimensions = get(firstModel, 'base_dimensions', {}) as Dict;

  let hasFly = false;
  for (const kw of unitKeywords) {
    if (str(kw).toUpperCase() === 'FLY') {
      hasFly = true;
      break;
    }
  }
  const mvModels = hasFly ? [] : getMonsterVehicleModels(c, snapshot, unitId);

  const originalPositions: { [modelId: string]: V | null } = {};
  for (const model of aliveModels) {
    const mid = get(model, 'id', '');
    if (mid !== '') originalPositions[str(mid)] = getModelPosition(model);
  }

  const safeMovePx = movePx * 0.95;
  const unitName = dn(unit, unitId);
  c.debug(gdFormat('AI_MOVE_DEBUG %s: centroid=(%.0f,%.0f) target=(%.0f,%.0f) move_px=%.1f safe_move_px=%.1f final_vec_len=%.1f', [
    unitName, centroid.x, centroid.y, targetPos.x, targetPos.y, movePx, safeMovePx, length(finalMoveVector)]));
  const fractionsToTry = [1.0, 0.75, 0.5, 0.25, 0.15, 0.1];

  const ladderFailBudget = gdInt(getParam(c.mem, 'MOVE_LADDER_FAIL_BUDGET'));
  let ladderFails = 0;
  const budgetOut = (): boolean => {
    if (ladderFailBudget > 0 && ladderFails >= ladderFailBudget) {
      c.debug(gdFormat('AI_MOVE_DEBUG %s: ladder fail budget %d exhausted — treating unit as unmovable this decision', [unitName, ladderFailBudget]));
      return true;
    }
    return false;
  };

  // PASS 1 — rigid block (off by default)
  if (getParam(c.mem, 'MOVE_RIGID_BLOCK_FIRST') > 0.0) {
    for (const fraction of fractionsToTry) {
      const rigidVector = mulS(finalMoveVector, fraction);
      const rigidDests = tryMoveWithCollisionCheck(c, aliveModels, rigidVector, enemies, unit, deployedModels,
        baseMm, baseType, baseDimensions, originalPositions, safeMovePx, mvModels, 1.0, true);
      if (!isEmpty(rigidDests)) {
        c.debug(gdFormat('AI_MOVE_DEBUG %s: rigid block move succeeded, fraction=%.2f', [unitName, fraction]));
        return rigidDests;
      }
    }
  }

  // PASS 2 — per-model placement with collision resolution
  for (const fraction of fractionsToTry) {
    if (budgetOut()) return {};
    const tryVector = mulS(finalMoveVector, fraction);
    const destinations = tryMoveWithCollisionCheck(c, aliveModels, tryVector, enemies, unit, deployedModels,
      baseMm, baseType, baseDimensions, originalPositions, safeMovePx, mvModels);
    if (!isEmpty(destinations)) {
      if (fraction < 1.0) c.log(gdFormat('AIDecisionMaker: Using %.0f%% move to avoid model overlap', [fraction * 100]));
      const maxDist = maxDistOf(destinations, originalPositions);
      c.debug(gdFormat('AI_MOVE_DEBUG %s: returning %d dests, fraction=%.2f, max_dist=%.1fpx (%.1fin), cap=%.1fpx', [
        unitName, Object.keys(destinations).length, fraction, maxDist, maxDist / PIXELS_PER_INCH, safeMovePx]));
      return destinations;
    }
    ladderFails += 1;
  }

  // Formation move
  c.debug(gdFormat('AI_MOVE_DEBUG %s: individual placement failed, trying formation move', [unitName]));
  for (const fraction of fractionsToTry) {
    if (budgetOut()) return {};
    const tryVector = mulS(finalMoveVector, fraction);
    const destinations = tryFormationMove(c, aliveModels, tryVector, enemies, unit, deployedModels,
      baseMm, baseType, baseDimensions, originalPositions, safeMovePx, mvModels);
    if (!isEmpty(destinations)) {
      const maxDist = maxDistOf(destinations, originalPositions);
      c.debug(gdFormat('AI_MOVE_DEBUG %s: formation move succeeded, fraction=%.2f, max_dist=%.1fpx (%.1fin)', [unitName, fraction, maxDist, maxDist / PIXELS_PER_INCH]));
      return destinations;
    }
    ladderFails += 1;
  }

  // Alternate angles
  const altAngles = [degToRad(45), degToRad(-45), degToRad(90), degToRad(-90)];
  c.debug(gdFormat('AI_MOVE_DEBUG %s: trying %d alternate angles', [unitName, altAngles.length]));
  for (const angle of altAngles) {
    const rotatedVector = rotated(finalMoveVector, angle);
    for (const fraction of [0.75, 0.25]) {
      if (budgetOut()) return {};
      const tryVector = mulS(rotatedVector, fraction);
      const destinations = tryMoveWithCollisionCheck(c, aliveModels, tryVector, enemies, unit, deployedModels,
        baseMm, baseType, baseDimensions, originalPositions, safeMovePx, mvModels);
      if (!isEmpty(destinations)) {
        const maxDist = maxDistOf(destinations, originalPositions);
        c.debug(gdFormat('AI_MOVE_DEBUG %s: alternate angle %.0f° fraction=%.2f succeeded, max_dist=%.1fpx (%.1fin)', [
          unitName, radToDeg(angle), fraction, maxDist, maxDist / PIXELS_PER_INCH]));
        return destinations;
      }
      ladderFails += 1;
    }
  }

  // Relaxed collision levels
  const relaxed = (levelAngles: readonly number[], fractions: readonly number[], factor: number, label: string): Dict | null => {
    for (const angle of levelAngles) {
      const baseVec = angle === 0.0 ? finalMoveVector : rotated(finalMoveVector, angle);
      for (const fraction of fractions) {
        if (budgetOut()) return {};
        const tryVector = mulS(baseVec, fraction);
        const destinations = tryMoveWithCollisionCheck(c, aliveModels, tryVector, enemies, unit, deployedModels,
          baseMm, baseType, baseDimensions, originalPositions, safeMovePx, mvModels, factor);
        if (!isEmpty(destinations)) {
          const maxDist = maxDistOf(destinations, originalPositions);
          c.debug(gdFormat(`AI_MOVE_DEBUG %s: relaxed ${label} angle=%.0f° fraction=%.2f succeeded, max_dist=%.1fpx (%.1fin)`, [
            unitName, radToDeg(angle), fraction, maxDist, maxDist / PIXELS_PER_INCH]));
          return destinations;
        }
        ladderFails += 1;
      }
    }
    return null;
  };

  const level1Angles = [0.0, degToRad(45), degToRad(-45), degToRad(90), degToRad(-90)];
  c.debug(gdFormat('AI_MOVE_DEBUG %s: trying relaxed collision (0.85x radius)', [unitName]));
  const r1 = relaxed(level1Angles, [0.5, 0.25, 0.1], 0.85, '0.85x');
  if (r1 !== null) return r1;

  const level2Angles = [0.0, degToRad(45), degToRad(-45), degToRad(90), degToRad(-90), degToRad(135), degToRad(-135), degToRad(180)];
  c.debug(gdFormat('AI_MOVE_DEBUG %s: trying relaxed collision (0.70x radius)', [unitName]));
  const r2 = relaxed(level2Angles, [0.5, 0.25, 0.1], 0.7, '0.70x');
  if (r2 !== null) return r2;

  c.debug(gdFormat('AI_MOVE_DEBUG %s: trying relaxed collision (0.50x radius, base %dmm)', [unitName, baseMmRaw]));
  const level3Angles = [0.0, degToRad(30), degToRad(-30), degToRad(60), degToRad(-60), degToRad(90), degToRad(-90), degToRad(135), degToRad(-135), degToRad(180)];
  const r3 = relaxed(level3Angles, [0.75, 0.5, 0.25, 0.1], 0.5, '0.50x');
  if (r3 !== null) return r3;

  c.debug(gdFormat('AI_MOVE_DEBUG %s: all relaxed modes failed (%d failed placement attempts)', [unitName, ladderFails]));
  return {};
}

// ---------------------------------------------------------------- unblocked move / cover (:14787-14946)

/** _find_unblocked_move_enhanced: the move vector (possibly rotated / shortened), Vector2.ZERO when every path is blocked. */
export function findUnblockedMoveEnhanced(c: AiContext, centroid: V, moveVector: V, moveDistancePx: number, unitKeywords: readonly unknown[], terrainFeatures: readonly unknown[],
  enemies: Dict, unit: Dict, baseMm = 0, baseType = 'circular', baseDimensions: Dict = {}): V {
  const blocked = (to: V): boolean => {
    if (movePathBlocked(c, centroid, to, unitKeywords, terrainFeatures, unit)) return true;
    return baseMm > 0 && pathBlockedBySolidTerrain(c, centroid, to, baseMm, baseType, baseDimensions, unitKeywords);
  };
  const directBlocked = blocked(add(centroid, moveVector));
  if (moveTerrainFixOn(c, unit)) {
    const oldBlocked = pathBlockedByTerrain(c, centroid, add(centroid, moveVector), unitKeywords, terrainFeatures);
    const newGate = movePathBlocked(c, centroid, add(centroid, moveVector), unitKeywords, terrainFeatures, unit);
    if (oldBlocked !== newGate) {
      c.log(gdFormat('AIDecisionMaker: [FIX_MOVE_TERRAIN_11E] %s direct path blocked old=%s new=%s', [dn(unit, str(get(unit, 'id', '?'))), str(oldBlocked), str(newGate)]));
    }
  }
  if (!directBlocked) {
    const coverPath = findCoverPath(c, centroid, moveVector, moveDistancePx, unitKeywords, terrainFeatures, enemies, unit);
    if (!veq(coverPath, { x: 0, y: 0 })) return coverPath;
    return moveVector;
  }

  c.log(gdFormat('AIDecisionMaker: Direct path blocked for %s, trying %d angle/distance combos', [get(get(unit, 'meta', {}), 'unit_name', 'unknown'), 20 * 4]));

  const baseDirection = normalized(moveVector);
  const anglesToTry: number[] = [];
  for (const degVal of [15, -15, 30, -30, 45, -45, 60, -60, 75, -75, 90, -90, 120, -120, 135, -135, 150, -150, 165, -165]) anglesToTry.push(degToRad(degVal));
  const distanceFractions = [1.0, 0.75, 0.5, 0.25];

  let bestVector: V = { x: 0, y: 0 };
  let bestScore = NEG_INF;
  let checkedCount = 0;
  for (const angle of anglesToTry) {
    const rotatedDir = rotated(baseDirection, angle);
    for (const frac of distanceFractions) {
      const altDist = moveDistancePx * frac;
      const altVector = mulS(rotatedDir, altDist);
      const dest = add(centroid, altVector);
      checkedCount += 1;
      if (!blocked(dest)) {
        const score = dot(altVector, baseDirection);
        if (score > bestScore) {
          bestScore = score;
          bestVector = altVector;
        }
      } else {
        if (checkedCount <= 4 || (intMod(gdInt(angle * 10), 15) === 0 && frac === 1.0)) {
          const blockingTerrain = identifyBlockingTerrain(c, centroid, dest, unitKeywords, terrainFeatures);
          c.log(gdFormat('AIDecisionMaker: BLOCKED deg=%.0f frac=%.2f dest=(%.0f,%.0f) by: %s', [radToDeg(angle), frac, dest.x, dest.y, blockingTerrain]));
        }
      }
    }
  }

  for (const frac of [0.75, 0.5, 0.25]) {
    const shortVector = mulS(moveVector, frac);
    if (!blocked(add(centroid, shortVector))) {
      const forwardProgress = dot(shortVector, baseDirection);
      if (forwardProgress > bestScore) {
        bestScore = forwardProgress;
        bestVector = shortVector;
      }
    }
  }

  if (!veq(bestVector, { x: 0, y: 0 })) {
    c.log(gdFormat('AIDecisionMaker: Found unblocked path, forward progress=%.1fpx (%.1fin)', [bestScore, bestScore / PIXELS_PER_INCH]));
    let blockerLabel = 'terrain';
    if (baseMm > 0) {
      const travB = canMoveThrough11eAdapter(c, unitKeywords, centroid, add(centroid, moveVector), [], {
        position: centroid, base_mm: baseMm, base_type: baseType, base_dimensions: baseDimensions });
      if (travB.blockers.length > 0) blockerLabel = gdFormat('solid terrain (%s) its base can\'t pass', [travB.blockers.join(', ')]);
    }
    c.mem.persist.moveShapeNotes.push(gdFormat('Straight line to the target is blocked by %s — turned %.0f° to get past (%.1f" of forward progress this turn)', [
      blockerLabel, Math.abs(radToDeg(angleTo(baseDirection, normalized(bestVector)))), bestScore / PIXELS_PER_INCH]));
    return bestVector;
  }

  c.log(gdFormat('AIDecisionMaker: All %d paths blocked', [anglesToTry.length * distanceFractions.length + 3]));
  return { x: 0, y: 0 };
}

/** _find_cover_path: a ±15/±30° variant ending in cover, Vector2.ZERO when none (or not needed). */
export function findCoverPath(c: AiContext, centroid: V, moveVector: V, moveDistancePx: number, unitKeywords: readonly unknown[], terrainFeatures: readonly unknown[], enemies: Dict, unit: Dict = {}): V {
  const dest = add(centroid, moveVector);
  const enemyPositions: V[] = [];
  for (const eid of Object.keys(enemies)) {
    const ec = getUnitCentroid(enemies[eid] as Dict);
    if (ec !== null) enemyPositions.push(ec);
  }
  if (enemyPositions.length === 0) return { x: 0, y: 0 };
  if (positionHasCover(c, dest, enemyPositions, terrainFeatures)) return { x: 0, y: 0 };
  const baseDir = normalized(moveVector);
  for (const angle of [degToRad(15), degToRad(-15), degToRad(30), degToRad(-30)]) {
    const altDir = rotated(baseDir, angle);
    const altVector = mulS(altDir, moveDistancePx);
    const altDest = add(centroid, altVector);
    if (!movePathBlocked(c, centroid, altDest, unitKeywords, terrainFeatures, unit)) {
      if (positionHasCover(c, altDest, enemyPositions, terrainFeatures)) {
        c.log(gdFormat('AIDecisionMaker: Found cover path at %.0f degrees offset', [radToDeg(angle)]));
        c.mem.persist.moveShapeNotes.push(gdFormat('Angled %.0f° off the straight line to end behind terrain (cover from enemy fire)', [Math.abs(radToDeg(angle))]));
        return altVector;
      }
    }
  }
  return { x: 0, y: 0 };
}

/** Godot's `polygon is PackedVector2Array -> as is; polygon is Array and size >= 3 -> converted; else empty`. */
function packedFrom(polygon: unknown): V[] {
  if (Array.isArray(polygon)) return polygon.length >= 3 ? polyPoints(polygon) : [];
  return polyPoints(polygon);
}

/** _position_has_cover: some terrain polygon crosses an enemy -> pos line. */
export function positionHasCover(_c: AiContext, pos: V, enemyPositions: readonly V[], terrainFeatures: readonly unknown[]): boolean {
  for (const enemyPos of enemyPositions) {
    for (const terrain of terrainFeatures) {
      const packed = packedFrom(get(terrain, 'polygon', []));
      if (packed.length >= 3) {
        if (lineIntersectsPolygon(enemyPos, pos, packed)) return true;
      }
    }
  }
  return false;
}

// ---------------------------------------------------------------- path / terrain blocking (:15260-15467)

/** _any_edge_intersects */
export function anyEdgeIntersects(_c: AiContext, from: V, to: V, polygon: readonly V[]): boolean {
  for (let i = 0; i < polygon.length; i++) {
    if (vTruthy(segmentIntersectsSegmentPx(from, to, polygon[i], polygon[(i + 1) % polygon.length]))) return true;
  }
  return false;
}

function unitCanPass(terrain: unknown, unitKeywords: readonly unknown[]): boolean {
  const canMoveThrough = get(terrain, 'can_move_through', {});
  let pass = false;
  for (const keyword of unitKeywords) {
    if (truthy(get(canMoveThrough, str(keyword), false))) {
      pass = true;
      break;
    }
  }
  if (keywordIn(unitKeywords, 'FLY')) pass = true;
  return pass;
}

/** _identify_blocking_terrain (diagnostic text). */
export function identifyBlockingTerrain(c: AiContext, from: V, to: V, unitKeywords: readonly unknown[], terrainFeatures: readonly unknown[]): string {
  const blockers: string[] = [];
  for (let i = 0; i < terrainFeatures.length; i++) {
    const terrain = terrainFeatures[i];
    if (unitCanPass(terrain, unitKeywords)) continue;
    const packed = polyPoints(get(terrain, 'polygon', []));
    if (packed.length >= 3 && lineIntersectsPolygon(from, to, packed)) {
      const bounds = gdFormat('x%.0f-%.0f y%.0f-%.0f', [packed[0].x, packed[2].x, packed[0].y, packed[2].y]);
      blockers.push(gdFormat('T%d(%s %s seg=%s pip=%s)', [i, get(terrain, 'type', '?'), bounds,
        str(anyEdgeIntersects(c, from, to, packed)), str(isPointInPolygonPx(to, packed))]));
    }
  }
  return blockers.length > 0 ? blockers.join(', ') : 'NONE?!';
}

/** _move_path_blocked: the 13.06 gate when FIX_MOVE_TERRAIN_11E is on, else the legacy polygon rule. */
export function movePathBlocked(c: AiContext, from: V, to: V, unitKeywords: readonly unknown[], terrainFeatures: readonly unknown[], unit: Dict = {}): boolean {
  if (moveTerrainFixOn(c, unit)) {
    const sweepTo = add(from, mulS(sub(to, from), MOVE_TERRAIN_GATE_SWEEP_SHARE));
    return !canMoveThrough11eAdapter(c, unitKeywords, from, sweepTo, [], moveGateModel(c, unit, from)).allowed;
  }
  return pathBlockedByTerrain(c, from, to, unitKeywords, terrainFeatures);
}

/** _move_gate_model: the unit's largest alive base placed at pos, or {}. */
export function moveGateModel(_c: AiContext, unit: Dict, pos: V): Dict {
  let best: Dict = {};
  for (const m of get(unit, 'models', []) as Dict[]) {
    if (!truthy(get(m, 'alive', true))) continue;
    if (isEmpty(best) || gdFloat(get(m, 'base_mm', 32)) > gdFloat(get(best, 'base_mm', 32))) best = m;
  }
  if (isEmpty(best)) return {};
  return { position: pos, base_mm: get(best, 'base_mm', 32), base_type: get(best, 'base_type', 'circular'),
    base_dimensions: get(best, 'base_dimensions', {}), rotation: get(best, 'rotation', 0.0) };
}

/** _path_blocked_by_terrain: legacy polygon rule (every non-passable piece blocks; FLY passes all). */
export function pathBlockedByTerrain(_c: AiContext, from: V, to: V, unitKeywords: readonly unknown[], terrainFeatures: readonly unknown[]): boolean {
  for (const terrain of terrainFeatures) {
    if (unitCanPassMemo(terrain, unitKeywords)) continue;
    const pp = packedPolygonOf(get(terrain, 'polygon', []));
    const packed = pp.pts;
    if (packed.length < 3) continue;
    if (pp.pipFrom(from)) {
      if (pipMayHit(to, pp) && pp.pip(to)) return true;
      continue;
    }
    // lineIntersectsPolygon(from, to, packed) = some edge hit || to inside. Speed (decision-neutral):
    // the engine's segmentMissesPolygonPx proves "no edge hit" for most far segments (its comment has
    // the float32 argument); segmentTruthyHitsPolygonEdgePx = the edge loop, bit-identical.
    if (!segmentMissesPolygonPx(from, to, packed, pp.bounds) && segmentTruthyHitsPolygonEdgePx(from, to, packed)) return true;
    if (pipMayHit(to, pp) && pp.pip(to)) return true;
  }
  return false;
}

/** packedFrom(polygon) with its bbox and bounds, cached per polygon object; pipFrom memoizes the last query point. */
interface PackedPolygon { pts: V[]; minX: number; maxX: number; minY: number; maxY: number; bounds: PolygonBounds | null; pip: (p: V) => boolean; pipFrom: (p: V) => boolean }
const packedPolygonCache = new WeakMap<object, PackedPolygon>();
function packedPolygonOf(polygon: unknown): PackedPolygon {
  const keyed = polygon !== null && typeof polygon === 'object';
  if (keyed) {
    const hit = packedPolygonCache.get(polygon);
    if (hit !== undefined) return hit;
  }
  const pts = packedFrom(polygon);
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    minX = Math.min(minX, a.x); maxX = Math.max(maxX, a.x); minY = Math.min(minY, a.y); maxY = Math.max(maxY, a.y);
  }
  // = isPointInPolygonPx(p, pts): AI1's prepared form (bit-identical; it re-checks the vertex snapshot), built once per polygon.
  const prep = preparePolygonPx(pts);
  const pip = (p: V): boolean => isPointInPreparedPolygonPx(p, pts, prep);
  let lastX = NaN, lastY = NaN, last = false;
  const pp: PackedPolygon = {
    pts, minX, maxX, minY, maxY, bounds: polygonBoundsPx(pts), pip,
    pipFrom: (p) => {
      if (!Object.is(p.x, lastX) || !Object.is(p.y, lastY)) {
        last = pipMayHit(p, pp) && pip(p);
        lastX = p.x;
        lastY = p.y;
      }
      return last;
    },
  };
  if (keyed) packedPolygonCache.set(polygon, pp);
  return pp;
}


/** unitCanPass, kept per (terrain dict, keyword array) object pair: neither changes while the AI plans with them. */
const unitCanPassCache = new WeakMap<object, WeakMap<object, boolean>>();
function unitCanPassMemo(terrain: unknown, unitKeywords: readonly unknown[]): boolean {
  if (terrain === null || typeof terrain !== 'object') return unitCanPass(terrain, unitKeywords);
  let byKw = unitCanPassCache.get(terrain);
  if (byKw === undefined) {
    byKw = new WeakMap();
    unitCanPassCache.set(terrain, byKw);
  }
  let v = byKw.get(unitKeywords);
  if (v === undefined) {
    v = unitCanPass(terrain, unitKeywords);
    byKw.set(unitKeywords, v);
  }
  return v;
}

/** _is_position_near_enemy: within engagement range + base radii (edge-to-edge) of an enemy model. */
export function isPositionNearEnemy(c: AiContext, pos: V, enemies: Dict, ownUnit: Dict): boolean {
  profInc(c, 'enemy');
  const ownModels = get(ownUnit, 'models', []) as Dict[];
  const ownBaseMm = ownModels.length > 0 ? gdFloat(get(ownModels[0], 'base_mm', 32)) : 32;
  const ownRadiusPx = (ownBaseMm / 2.0) * (PIXELS_PER_INCH / 25.4);
  const er = engagementRangePx(c);
  const finite = Number.isFinite(pos.x) && Number.isFinite(pos.y);
  for (const e of enemyDiscs(c, enemies)) {
    const minDist = ownRadiusPx + e.r + er;
    // Speed (decision-neutral): an axis gap of minDist + 1 px or more keeps the float32 distance >= minDist.
    if (finite && Number.isFinite(minDist) && (Math.abs(pos.x - e.pos.x) >= minDist + 1.0 || Math.abs(pos.y - e.pos.y) >= minDist + 1.0)) continue;
    if (dist(pos, e.pos) < minDist) return true;
  }
  return false;
}

/**
 * The alive, placed models of an `enemies` dict as (position, base radius px), in dict order
 * (the loop above reads exactly these). Kept per dict object only while the context's state is a
 * TRACKED state at the same epoch (core/epoch.ts: every write to it bumps the epoch); otherwise
 * rebuilt on every call.
 */
interface EnemyDiscs { epoch: number; discs: { pos: V; r: number }[] }
const enemyDiscCache = new WeakMap<object, EnemyDiscs>();
function enemyDiscs(c: AiContext, enemies: Dict): { pos: V; r: number }[] {
  const st = c.gameState.state as unknown;
  const tracked = isTrackedState(st);
  const epoch = tracked ? stateEpoch(st) : -1;
  if (tracked) {
    const hit = enemyDiscCache.get(enemies);
    if (hit !== undefined && hit.epoch === epoch) return hit.discs;
  }
  const discs: { pos: V; r: number }[] = [];
  for (const enemyId of Object.keys(enemies)) {
    const enemy = enemies[enemyId] as Dict;
    for (const model of get(enemy, 'models', []) as Dict[]) {
      if (!truthy(get(model, 'alive', true))) continue;
      const enemyPos = getModelPosition(model);
      if (enemyPos === null) continue;
      const enemyBaseMm = gdFloat(get(model, 'base_mm', 32));
      discs.push({ pos: enemyPos, r: (enemyBaseMm / 2.0) * (PIXELS_PER_INCH / 25.4) });
    }
  }
  if (tracked) enemyDiscCache.set(enemies, { epoch, discs });
  return discs;
}

/** _dest_overlaps_wall: Measurement.model_overlaps_any_wall for a base at dest. */
export function destOverlapsWall(c: AiContext, dest: V, baseMm: number, baseType: string, baseDimensions: Dict, unitKeywords: readonly unknown[] = []): boolean {
  profInc(c, 'wall');
  return c.measurement.modelOverlapsAnyWall({ position: dest, base_mm: baseMm, base_type: baseType, base_dimensions: baseDimensions }, dest, 0.0, unitKeywords);
}

/** _path_blocked_by_solid_terrain: the direct rule, unless an armed TWO-LEG dogleg clears it. */
export function pathBlockedBySolidTerrain(c: AiContext, fromPos: V | null, toPos: V, baseMm: number, baseType: string, baseDimensions: Dict, unitKeywords: readonly unknown[],
  rotation = 0.0): boolean {
  if (!pathBlockedBySolidTerrainDirect(c, fromPos, toPos, baseMm, baseType, baseDimensions, unitKeywords)) return false;
  const offset = c.mem.persist.moveWaypointOffset;
  if (offset === null || fromPos === null) return true;
  if (!doglegLegal(c, fromPos, add(fromPos, offset), toPos, baseMm, baseType, baseDimensions, unitKeywords, c.mem.persist.moveWaypointCapPx)) return true;
  // GODOT DEFECT AI3-PATH-ENEMY: (fixed) the dogleg clears the terrain only if its legs do not cross an enemy base.
  const legEnemy = doglegEnemyTester.get(c.mem);
  if (legEnemy === undefined) return false;
  const wp = add(fromPos, offset);
  const base = { base_mm: baseMm, base_type: baseType, base_dimensions: baseDimensions, rotation }; // the model's facing (Y3)
  return legEnemy(fromPos, wp, base) || legEnemy(wp, toPos, base);
}

/** _path_blocked_by_solid_terrain_direct: TerrainManager.can_move_through_11e with the base swept. */
export function pathBlockedBySolidTerrainDirect(c: AiContext, fromPos: V | null, toPos: V, baseMm: number, baseType: string, baseDimensions: Dict, unitKeywords: readonly unknown[]): boolean {
  profInc(c, 'terrain');
  if (fromPos === null) return false;
  const trav = canMoveThrough11eAdapter(c, unitKeywords, fromPos, toPos, [], { position: fromPos, base_mm: baseMm, base_type: baseType, base_dimensions: baseDimensions });
  return !trav.allowed;
}

/** Test seam: pipMayHit over a polygon Variant (fuzz test: never false where Godot's PIP is true). */
export function pipMayHitForTest(p: V, polygon: unknown): boolean {
  return pipMayHit(p, packedPolygonOf(polygon));
}
