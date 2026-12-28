// Movement collision / formation placement of AIDecisionMaker.gd (:15468-16442):
//   _try_move_with_collision_check (:15468), _try_formation_move (:15777),
//   _get_monster_vehicle_models (:15960), _path_crosses_monster_vehicle (:16020),
//   _build_obstacle_grid (:16090), _grid_nearby (:16130),
//   _dest_really_overlaps (:16153), _formation_really_overlaps (:16191),
//   _resolve_movement_collision (:16208), _get_deployed_models_split (:16402).
// Also _check_formation_coherency (:24892, outside the slice, needed here).
// _get_deployed_models_excluding_unit (:16362) is already ported in
// phases/scout.ts (getDeployedModelsExcludingUnit) and re-exported here.
//
// The returned destination dicts (model_id -> [x, y], float32 values) keep
// Godot's insertion order: it is the order AIPlayer stages the models in.
// Number types follow .llm/geometry-port-spec.md §2: every Vector2 op goes
// through compat (float32), scalar maths is double, GDScript cos/sin on a
// double angle are V8 Math.cos/Math.sin (plan §10 decision 10).
// Measurement.models_overlap is the engine's shape test through
// c.measurement.shapesOverlap. The _prof_* counters go to c.mem.persist.prof.

import { add, clamp, dist, divS, dot, f, lerp, length, mulS, normalized, sub, vec, type V } from '@w40k/engine/compat';
import { gdFormat, str } from '@w40k/engine/compat';
import { UnitStatus } from '@w40k/engine/state';
import { godotDefect } from '@w40k/engine/engine';
import { activeMoves, enemyPathCrossTester, o6MovesThroughModels, unitHasFly } from '@w40k/engine/phases/movement';
import type { AiContext } from '../context.ts';
import { SILENT_AI_LOG } from '../memory.ts';
import { atan2f } from '../f32math.ts';
import { gdFloat, gdInt, get, has, stableSort, truthy, type Dict } from '../gd.ts';
import { getModelPosition } from '../eval/damage.ts';
import { AI_CONSTS } from '../params.defaults.ts';
import {
  BOARD_HEIGHT_PX,
  BOARD_WIDTH_PX,
  PIXELS_PER_INCH,
  dn,
  modelBoundingRadiusPx,
  modelMovementRadiusPx,
  positionCollidesWithDeployed,
  posOf,
  type Obstacle,
} from '../util.ts';
import { getDeployedModelsExcludingUnit } from '../phases/scout.ts';
import {
  destOverlapsWall,
  estimateMoveTerrainPenalty,
  isPositionNearEnemy,
  logMoveTerrainChange,
  moveTerrainFixOn,
  moveTerrainGateFailure,
  engineMoveCapFailure,
  normalMoveTerrainPenalty,
  pathBlockedBySolidTerrain,
} from './compute.ts';

export { getDeployedModelsExcludingUnit };

const BASE_MARGIN_PX = AI_CONSTS.BASE_MARGIN_PX.value as number;
/** GameConstants.edition (the port is 11e only, plan §10.1). */
const EDITION = 11;
/** GameConstants.coherency_distance_inches() / coherency_envelope_inches() at 11e. */
const COHERENCY_DISTANCE_INCHES = 2.0;
const COHERENCY_ENVELOPE_INCHES = 9.0;
/** BIG_OBSTACLE_RADIUS_PX (:16088) */
const BIG_OBSTACLE_RADIUS_PX = 100.0;

/** An obstacle as these functions build them (deployed models, placed models, intra-unit originals). */
export interface MoveObstacle extends Obstacle {
  id?: string;
}

/** original_positions: model_id -> Vector2 (a Godot Dictionary). Either a Map or a plain object. */
export type OriginalPositions = ReadonlyMap<string, V | null> | { readonly [modelId: string]: V | null };

/** Destinations: model_id -> [x, y] (insertion order = staging order). */
export type Destinations = { [modelId: string]: [number, number] };

function origGet(op: OriginalPositions, id: string, dflt: V | null): V | null {
  if (op instanceof Map) return op.has(id) ? (op.get(id) as V | null) : dflt;
  const o = op as { readonly [k: string]: V | null };
  return Object.hasOwn(o, id) ? o[id] : dflt;
}

function prof(c: AiContext, key: string): void {
  const p = c.mem.persist.prof;
  p.set(key, (p.get(key) ?? 0) + 1);
}

const mini = (a: number, b: number): number => (a < b ? a : b);
const maxi = (a: number, b: number): number => (a > b ? a : b);
const maxf = (a: number, b: number): number => (a > b ? a : b);

/** A position Variant (Vector2 or {x, y}) of an obstacle. */
function obPos(ob: unknown): V | null {
  const p = get(ob, 'position', null);
  if (p === null || p === undefined) return null;
  return posOf(p);
}

/** GDScript "%.0f" of a Vector2 component that may be Vector2.INF. */
const comp = (v: V | null, k: 'x' | 'y'): number => (v === null ? Infinity : v[k]);

// ---------------------------------------------------------------- coherency

/** _check_formation_coherency (:24892): 11e — every model within 2" edge of one other and 9" edge of all. */
export function checkFormationCoherency(_c: AiContext, positions: readonly V[], baseMm: number): boolean {
  if (positions.length <= 1) return true;
  const b = gdInt(baseMm);
  const requiredConnections = EDITION < 11 && positions.length >= 7 ? 2 : 1;
  const baseRadiusInches = b / 2.0 / 25.4;
  const nearPx = (COHERENCY_DISTANCE_INCHES + baseRadiusInches * 2.0) * PIXELS_PER_INCH;
  const envelopePx = (COHERENCY_ENVELOPE_INCHES + baseRadiusInches * 2.0) * PIXELS_PER_INCH;
  const applyEnvelope = EDITION >= 11;
  for (let i = 0; i < positions.length; i++) {
    let connections = 0;
    for (let j = 0; j < positions.length; j++) {
      if (i === j) continue;
      const d = dist(positions[i], positions[j]);
      if (d <= nearPx) connections += 1;
      if (applyEnvelope && d > envelopePx) return false;
    }
    if (connections < requiredConnections) return false;
  }
  return true;
}

/**
 * GODOT DEFECT AI3-MOVE-OVAL-COHERENCY: every coherency test of the move planner (_check_formation_coherency :24892,
 * the per-model coherencyMaxPx chain) treats a base as a circle of base_mm, so an oval / rectangular base counts as
 * wide as its long axis. The phase's CONFIRM_UNIT_MOVE checks the real bases (MovementPhase._validate_unit_coherency_
 * after_move: the unit's own models at their staged spots), so a formation the planner passes is refused
 * (ironhands-vs-wolves fixed sweep: Outrider Squads on 52x90 mm ovals, 192 px apart under the planner's 221 px). Fixed:
 * the planned unit must also pass the engine's exact test (the planner then retries shorter / another way).
 */
export function exactFormationIncoherent(c: AiContext, unit: Dict, destinations: Destinations): boolean {
  if (godotDefect(c.engine, 'AI3-MOVE-OVAL-COHERENCY')) return false; // GODOT DEFECT AI3-MOVE-OVAL-COHERENCY: faithful skips it
  const finals: Dict[] = [];
  for (const m of get(unit, 'models', []) as Dict[]) {
    if (!get(m, 'alive', true) || getModelPosition(m) === null) continue;
    const dp = destinations[str(get(m, 'id', ''))];
    finals.push(dp === undefined ? m : { ...m, position: { x: dp[0], y: dp[1] } });
  }
  return finals.length > 1 && !c.measurement.checkUnitCoherency(finals).coherent;
}

/**
 * The rotation the planner tests a moving model at (its base shape for the destination overlap, solid-terrain and
 * MONSTER / VEHICLE path checks).
 * GODOT DEFECT AI3-MOVE-STAGE-ROT (copied): the planner uses the model's stored rotation, but AIPlayer stages every
 * model with rotation 0.0 (:2908), and the planner's own placed / intra-unit models carry no rotation (0.0). With
 * Y3-STAGE-ROT fixed the phase validates the stage at that 0.0, so a turned oval / rectangular base is planned in one
 * orientation and checked in another (ironhands-vs-wolves seed 14: an Outrider at PI/2 planned beside a friendly
 * Scout is refused "Cannot end move on top of another model" at 0.0, then the unit breaks coherency).
 * Fixed: the planner tests the mover at the rotation it is staged and validated at (0.0) when the phase validates the
 * staged rotation (Y3-STAGE-ROT fixed); else the stored one, as the phase does.
 */
export function moverRotation(c: AiContext, model: Dict): number {
  // GODOT DEFECT AI3-MOVE-STAGE-ROT: faithful tests the stored rotation; GODOT DEFECT Y3-STAGE-ROT: the phase validates the stored one
  if (!godotDefect(c.engine, 'AI3-MOVE-STAGE-ROT') && !godotDefect(c.engine, 'Y3-STAGE-ROT')) return 0.0;
  return gdFloat(get(model, 'rotation', 0.0));
}

function destinationPositions(destinations: Destinations): V[] {
  const out: V[] = [];
  for (const mid of Object.keys(destinations)) out.push(vec(destinations[mid][0], destinations[mid][1]));
  return out;
}

// ---------------------------------------------------------------- collision move

/** _try_move_with_collision_check (:15468): translate every model by move_vector, resolving collisions per model. {} on failure. */
export function tryMoveWithCollisionCheck(
  c: AiContext,
  aliveModels: readonly Dict[],
  moveVector: V,
  enemies: Dict,
  unit: Dict,
  deployedModels: readonly MoveObstacle[],
  baseMm: number,
  baseType: string,
  baseDimensions: Dict,
  originalPositions: OriginalPositions = {},
  moveCapPx = 0.0,
  mvModels: readonly MoveObstacle[] = [],
  radiusFactor = 1.0,
  rigidOnly = false,
): Destinations {
  baseMm = gdInt(baseMm);
  const destinations: Destinations = {};
  const placedModels: MoveObstacle[] = [];
  const failedModels: { model: Dict; intended_dest: V }[] = [];
  const modelRadius = modelMovementRadiusPx(baseMm, baseType, baseDimensions);
  const edgeM = edgeMarginPx(c, baseMm, baseType, baseDimensions);
  const unitKw = get(get(unit, 'meta', {}), 'keywords', []) as unknown[];
  let coherencyBaseMm = baseMm;
  for (const m of aliveModels) coherencyBaseMm = mini(coherencyBaseMm, gdInt(get(m, 'base_mm', baseMm)));
  const coherencyMaxPx = (COHERENCY_DISTANCE_INCHES + (coherencyBaseMm / 2.0 / 25.4) * 2.0) * PIXELS_PER_INCH;

  const intraUnitObstacles: MoveObstacle[] = [];
  for (const m of aliveModels) {
    const mid = str(get(m, 'id', ''));
    const mpos = getModelPosition(m);
    if (mid !== '' && mpos !== null) {
      intraUnitObstacles.push({ id: mid, position: mpos, base_mm: baseMm, base_type: baseType, base_dimensions: baseDimensions });
    }
  }

  const sortedModels = aliveModels.slice();
  const moveDir = normalized(moveVector);
  stableSort(sortedModels, (a, b) => {
    const pa = getModelPosition(a);
    const pb = getModelPosition(b);
    if (pa === null) return false;
    if (pb === null) return true;
    return dot(pa, moveDir) > dot(pb, moveDir);
  });

  const unitName = dn(unit, '');
  const crossesEnemy = enemyPathTester(c, unit); // GODOT DEFECT AI3-PATH-ENEMY (null = Godot: not tested)
  c.debug(gdFormat('INTRA_OBSTACLE_DEBUG %s: built %d intra-unit obstacles, %d deployed, move_cap=%.0f', [
    unitName, intraUnitObstacles.length, deployedModels.length, moveCapPx]));
  let mtLogged = false;

  // The deployed models' per-obstacle inputs, once per call (deployedModels is not changed here).
  const deployedPre = preObstacles(deployedModels);

  const removeIntra = (modelId: string): void => {
    for (let i = intraUnitObstacles.length - 1; i >= 0; i--) {
      if (intraUnitObstacles[i].id === modelId) {
        intraUnitObstacles.splice(i, 1);
        break;
      }
    }
  };

  for (const model of sortedModels) {
    const modelId = str(get(model, 'id', ''));
    if (modelId === '') continue;
    const modelPos = getModelPosition(model);
    if (modelPos === null) continue;

    removeIntra(modelId);

    let dest = add(modelPos, moveVector);

    if (moveCapPx > 0.0) {
      const origPos = origGet(originalPositions, modelId, modelPos) as V;
      const modelHasFly = unitKw.includes('FLY');
      const perModelTerrain = normalMoveTerrainPenalty(c, origPos, dest, modelHasFly, unitKw, unit);
      if (!mtLogged && moveTerrainFixOn(c, unit)) {
        mtLogged = logMoveTerrainChange(c, origPos, dest, modelHasFly, unitKw, unit, perModelTerrain, `${modelId} per-model terrain penalty`);
      }
      let effectiveCapPx = moveCapPx - perModelTerrain * PIXELS_PER_INCH;
      if (effectiveCapPx < PIXELS_PER_INCH) effectiveCapPx = PIXELS_PER_INCH;
      if (dist(origPos, dest) > effectiveCapPx) {
        const dirFromOrig = normalized(sub(dest, origPos));
        dest = add(origPos, mulS(dirFromOrig, effectiveCapPx));
      }
    }

    dest = vec(clamp(dest.x, edgeM, BOARD_WIDTH_PX - edgeM), dest.y);
    dest = vec(dest.x, clamp(dest.y, edgeM, BOARD_HEIGHT_PX - edgeM));

    const allObstacles = [...deployedModels, ...placedModels, ...intraUnitObstacles];
    let needsResolve = false;

    if (isPositionNearEnemy(c, dest, enemies, unit)) needsResolve = true;

    if (!needsResolve && positionCollidesPre(c, dest, baseMm, deployedPre, [...placedModels, ...intraUnitObstacles], 1.0, baseType, baseDimensions, radiusFactor)) {
      needsResolve = true;
      c.debug(gdFormat('INTRA_OBSTACLE_DEBUG %s.%s dest (%.0f,%.0f) collides (intra=%d, placed=%d, deployed=%d)', [
        unitName, modelId, dest.x, dest.y, intraUnitObstacles.length, placedModels.length, deployedModels.length]));
    }

    if (!needsResolve && destOverlapsWall(c, dest, baseMm, baseType, baseDimensions, unitKw)) needsResolve = true;

    if (!needsResolve && pathBlockedBySolidTerrain(c, modelPos, dest, baseMm, baseType, baseDimensions, unitKw, moverRotation(c, model))) needsResolve = true;

    // GODOT DEFECT AI3-PATH-ENEMY: (fixed) a straight path through enemy bases needs another spot (enemyPathTester).
    if (!needsResolve && crossesEnemy !== null && crossesEnemy(modelPos, dest, model)) needsResolve = true;

    if (!needsResolve && mvModels.length > 0) {
      if (pathCrossesMonsterVehicle(c, modelPos, dest, baseMm, baseType, baseDimensions, mvModels, moverRotation(c, model))) needsResolve = true;
    }

    if (!needsResolve && destReallyOverlapsPre(c, dest, baseMm, baseType, baseDimensions, deployedPre, [...placedModels, ...intraUnitObstacles], moverRotation(c, model))) needsResolve = true;

    if (!needsResolve && placedModels.length > 0) {
      let cohOk = false;
      for (const pm of placedModels) {
        if (dist(dest, pm.position) <= coherencyMaxPx) {
          cohOk = true;
          break;
        }
      }
      if (!cohOk) needsResolve = true;
    }

    if (needsResolve && rigidOnly) return {};

    if (needsResolve) {
      const origPos = origGet(originalPositions, modelId, modelPos);
      const resolvedDest = resolveMovementCollision(c, dest, moveVector, baseMm, baseType, baseDimensions,
        allObstacles, enemies, unit, origPos, moveCapPx, mvModels, radiusFactor, placedModels, coherencyMaxPx,
        crossesEnemy, model); // GODOT DEFECT AI3-PATH-ENEMY: the path tester (null in faithful)
      if (resolvedDest === null) {
        failedModels.push({ model, intended_dest: dest });
        c.debug(gdFormat('INTRA_OBSTACLE_DEBUG %s.%s FAILED to resolve collision', [unitName, modelId]));
        intraUnitObstacles.push({ id: modelId, position: modelPos, base_mm: baseMm, base_type: baseType, base_dimensions: baseDimensions });
        const bailoutThreshold = sortedModels.length > 6 ? 0.6 : 0.4;
        const minFailures = sortedModels.length > 6 ? 5 : 3;
        if (failedModels.length >= minFailures && failedModels.length / sortedModels.length > bailoutThreshold) {
          c.debug(gdFormat('INTRA_OBSTACLE_DEBUG %s: early bailout — %d/%d models failed (>%.0f%%)', [
            unitName, failedModels.length, sortedModels.length, bailoutThreshold * 100]));
          return {};
        }
        continue;
      }
      dest = resolvedDest;
    }

    destinations[modelId] = [dest.x, dest.y];
    placedModels.push({ position: dest, base_mm: baseMm, base_type: baseType, base_dimensions: baseDimensions });
  }

  if (failedModels.length > 0 && placedModels.length > 0) {
    const step = modelRadius * 2.0 + 8.0;
    for (const fm of failedModels) {
      const model = fm.model;
      const modelId = str(get(model, 'id', ''));
      const anchor = fm.intended_dest;
      const origPos = origGet(originalPositions, modelId, getModelPosition(model));
      let found = false;

      removeIntra(modelId);

      for (let ring = 1; ring < 15; ring++) {
        const ringRadius = step * ring;
        const pointsInRing = maxi(8, ring * 8);
        const trig = ringTrig(pointsInRing);
        for (let pIdx = 0; pIdx < pointsInRing; pIdx++) {
          const candidate = boardClampedPoint(anchor.x + trig.cos[pIdx] * ringRadius, anchor.y + trig.sin[pIdx] * ringRadius, edgeM);

          if (origPos !== null && moveCapPx > 0.0) {
            if (dist(origPos, candidate) > moveCapPx) continue;
          }

          if (positionCollidesPre(c, candidate, baseMm, deployedPre, [...placedModels, ...intraUnitObstacles], 1.0, baseType, baseDimensions, radiusFactor)) continue;
          if (destOverlapsWall(c, candidate, baseMm, baseType, baseDimensions, unitKw)) continue;
          if (pathBlockedBySolidTerrain(c, origPos, candidate, baseMm, baseType, baseDimensions, unitKw, moverRotation(c, model))) continue;
          if (isPositionNearEnemy(c, candidate, enemies, unit)) continue;
          // GODOT DEFECT AI3-PATH-ENEMY: (fixed) no ring spot whose path crosses an enemy base.
          if (crossesEnemy !== null && origPos !== null && crossesEnemy(origPos, candidate, model)) continue;
          if (mvModels.length > 0 && origPos !== null) {
            if (pathCrossesMonsterVehicle(c, origPos, candidate, baseMm, baseType, baseDimensions, mvModels, moverRotation(c, model))) continue;
          }
          if (destReallyOverlapsPre(c, candidate, baseMm, baseType, baseDimensions, deployedPre, [...placedModels, ...intraUnitObstacles], moverRotation(c, model))) continue;
          if (origPos !== null && moveCapPx > 0.0 && moveTerrainFixOn(c, unit)) {
            if (dist(origPos, candidate) + estimateMoveTerrainPenalty(c, origPos, candidate, unitKw, unit) * PIXELS_PER_INCH > moveCapPx) continue;
          }

          let coherentCount = 0;
          for (const pm of placedModels) {
            if (dist(candidate, pm.position) <= coherencyMaxPx) coherentCount += 1;
          }
          const required = EDITION < 11 && Object.keys(destinations).length + failedModels.length >= 7 ? 2 : 1;
          if (coherentCount >= mini(required, Object.keys(destinations).length)) {
            destinations[modelId] = [candidate.x, candidate.y];
            placedModels.push({ position: candidate, base_mm: baseMm, base_type: baseType, base_dimensions: baseDimensions });
            found = true;
            break;
          }
        }
        if (found) break;
      }

      if (!found) {
        c.log(`AIDecisionMaker: Could not place model ${modelId} near formation`);
        return {};
      }
    }
  } else if (failedModels.length > 0 && placedModels.length === 0) {
    c.log(`AIDecisionMaker: All ${aliveModels.length} models failed collision check, trying formation placement`);
    return tryFormationMove(c, aliveModels, moveVector, enemies, unit, deployedModels, baseMm, baseType, baseDimensions, originalPositions, moveCapPx, mvModels);
  }

  if (Object.keys(destinations).length >= 2) {
    if (!checkFormationCoherency(c, destinationPositions(destinations), coherencyBaseMm)) {
      c.debug(gdFormat('AI_MOVE_DEBUG %s: coherency gate rejected formation (%d models) — retrying shorter', [unitName, Object.keys(destinations).length]));
      return {};
    }
    // GODOT DEFECT AI3-MOVE-OVAL-COHERENCY fixed: the real bases, as CONFIRM_UNIT_MOVE checks them
    if (exactFormationIncoherent(c, unit, destinations)) {
      c.debug(gdFormat('AI_MOVE_DEBUG %s: [AI3-MOVE-OVAL-COHERENCY] exact coherency gate rejected formation (%d models) — retrying shorter', [unitName, Object.keys(destinations).length]));
      return {};
    }
  }

  if (moveCapPx > 0.0 && moveTerrainFixOn(c, unit)) {
    const mtFail = moveTerrainGateFailure(c, destinations, originalPositions, unit, moveCapPx);
    if (mtFail !== '') {
      c.log(`AIDecisionMaker: [FIX_MOVE_TERRAIN_11E] ${unitName} engine terrain cap (${mtFail}) old=pass new=fail`);
      return {};
    }
  } else if (moveCapPx > 0.0 && !godotDefect(c.engine, 'AI3-MOVE-CAP')) {
    // GODOT DEFECT AI3-MOVE-CAP (fixed): a move the engine would refuse for its cap is retried shorter by the caller.
    const capFail = engineMoveCapFailure(c, destinations, originalPositions, unit, moveCapPx);
    if (capFail !== '') {
      c.log(`AIDecisionMaker: [AI3-MOVE-CAP] ${unitName} engine movement cap (${capFail}) — retrying shorter`);
      return {};
    }
  }

  return destinations;
}

/** _position_collides_with_deployed with its _prof_pcd_* counters (util.ts has the predicate). */
export function positionCollidesWithDeployedP(c: AiContext, pos: V, baseMm: number, obstacles: readonly MoveObstacle[], minGapPx: number,
  baseType: string, baseDimensions: Dict, radiusFactor = 1.0): boolean {
  prof(c, 'pcd_calls');
  return positionCollidesWithDeployed(pos, baseMm, obstacles, minGapPx, baseType, baseDimensions, radiusFactor);
}

// ---------------------------------------------------------------- spiral candidates

/**
 * Math.cos / Math.sin of (2.0 * Math.PI * pIdx) / points for every pIdx: the same double expression the
 * ring loops evaluate per candidate, so the same values (speed only: computed once per ring size).
 */
interface RingTrig { cos: Float64Array; sin: Float64Array }
const ringTrigCache = new Map<number, RingTrig>();
function ringTrig(points: number): RingTrig {
  let t = ringTrigCache.get(points);
  if (t === undefined) {
    const cos = new Float64Array(points);
    const sin = new Float64Array(points);
    for (let pIdx = 0; pIdx < points; pIdx++) {
      const angle = (2.0 * Math.PI * pIdx) / points;
      cos[pIdx] = Math.cos(angle);
      sin[pIdx] = Math.sin(angle);
    }
    t = { cos, sin };
    ringTrigCache.set(points, t);
  }
  return t;
}

/**
 * = vec(x, y), then vec(clamp(.x, margin, W - margin), .y), then vec(.x, clamp(.y, margin, H - margin)):
 * the same float32 values (fround is idempotent) with one Vector2 instead of three.
 */
function boardClampedPoint(x: number, y: number, m: number): V {
  return { x: f(clamp(f(x), m, BOARD_WIDTH_PX - m)), y: f(clamp(f(y), m, BOARD_HEIGHT_PX - m)) };
}

/**
 * The Movement phase's Normal / Advance path test (MovementPhase._path_crosses_enemy_bases): would a model of `unit`
 * (`model` gives its base) moving `from` -> `to` cross an enemy base? Null when the planner should not test it:
 * GODOT DEFECT AI3-PATH-ENEMY (copied): Godot's planner checks the destination (engagement range, overlaps) and
 * MONSTER / VEHICLE paths, never a path through ordinary enemy models, so the stage is refused ("Cannot move through
 * enemy models during Normal Move or Advance"). Fixed: the same test as the phase (FLY and move-through-models
 * units skip it there too). Returns a tester, or null (faithful, or a unit the phase does not test).
 */
export function enemyPathTester(c: AiContext, unit: Dict): ((from: V, to: V, model: Dict) => boolean) | null {
  if (godotDefect(c.engine, 'AI3-PATH-ENEMY')) return null;
  const unitId = str(get(unit, 'id', ''));
  const st = c.gameState.state;
  if (unitId === '' || get(get(st, 'units', {}) as Dict, unitId, null) === null) return null;
  // The move being planned: the unit's active move once BEGIN_* is in (the Advance re-plan), else a Normal Move.
  const am = get(activeMoves(st), unitId, null) as Dict | null;
  const mode = am === null ? 'NORMAL' : str(get(am, 'mode', ''));
  if (mode !== 'NORMAL' && mode !== 'ADVANCE') return null;
  if (unitHasFly(st, unitId) || o6MovesThroughModels(c.engine, st, unitId, { mode })) return null;
  const crosses = enemyPathCrossTester(c.engine, st, unitId); // = pathCrossesEnemyBases, the enemy list gathered once
  // AI3-MOVE-STAGE-ROT: the phase tests the path at the staged rotation, so the mover's shape turns with moverRotation
  // (the per-model, ring, formation, resolve and waypoint callers all pass the stored model dict)
  return (from, to, model) => {
    const r = moverRotation(c, model);
    return crosses(from, to, r === gdFloat(get(model, 'rotation', 0.0)) ? model : { ...model, rotation: r });
  };
}

/**
 * The board-edge margin of a model's centre (px).
 * GODOT DEFECT AI3-EDGE-MARGIN (copied): AIDecisionMaker clamps every model centre to BASE_MARGIN_PX (30 px)
 * from the edge, less than a 40 mm base's radius (31.5 px), so the engine refuses the stage
 * ("Model cannot be placed beyond the board edge"). Fixed: at least the base's bounding radius (+0.5 px).
 */
export function edgeMarginPx(c: AiContext, baseMm: number, baseType: unknown, baseDimensions: unknown): number {
  if (godotDefect(c.engine, 'AI3-EDGE-MARGIN')) return BASE_MARGIN_PX;
  return Math.max(BASE_MARGIN_PX, modelBoundingRadiusPx(baseMm, baseType, baseDimensions) + 0.5);
}

// ---------------------------------------------------------------- formation move

/** _try_formation_move (:15777): greedy spiral placement of every model around its own translated spot. {} on failure. */
export function tryFormationMove(
  c: AiContext,
  aliveModels: readonly Dict[],
  moveVector: V,
  enemies: Dict,
  unit: Dict,
  deployedModels: readonly MoveObstacle[],
  baseMm: number,
  baseType: string,
  baseDimensions: Dict,
  originalPositions: OriginalPositions = {},
  moveCapPx = 0.0,
  mvModels: readonly MoveObstacle[] = [],
): Destinations {
  baseMm = gdInt(baseMm);
  let centroid: V = vec(0, 0);
  let validCount = 0;
  for (const model of aliveModels) {
    const pos = getModelPosition(model);
    if (pos !== null) {
      centroid = add(centroid, pos);
      validCount += 1;
    }
  }
  if (validCount === 0) return {};
  // Vector2 /= int: the int is cast to real_t (float32).
  centroid = divS(centroid, validCount);
  let destCentroid = add(centroid, moveVector);
  destCentroid = vec(clamp(destCentroid.x, BASE_MARGIN_PX * 2, BOARD_WIDTH_PX - BASE_MARGIN_PX * 2), destCentroid.y);
  destCentroid = vec(destCentroid.x, clamp(destCentroid.y, BASE_MARGIN_PX * 2, BOARD_HEIGHT_PX - BASE_MARGIN_PX * 2));

  const modelRadius = modelMovementRadiusPx(baseMm, baseType, baseDimensions);
  const fmEdgeM = edgeMarginPx(c, baseMm, baseType, baseDimensions);
  const modelCount = aliveModels.length;
  let fmCoherencyBaseMm = baseMm;
  for (const m of aliveModels) fmCoherencyBaseMm = mini(fmCoherencyBaseMm, gdInt(get(m, 'base_mm', baseMm)));
  const baseRadiusInches = fmCoherencyBaseMm / 2.0 / 25.4;
  const coherencyMaxPx = (COHERENCY_DISTANCE_INCHES + baseRadiusInches * 2.0) * PIXELS_PER_INCH;
  const requiredConnections = EDITION < 11 && modelCount >= 7 ? 2 : 1;
  const step = modelRadius * 2.0 + 8.0;
  const fmUnitKw = get(get(unit, 'meta', {}), 'keywords', []) as unknown[];
  const fmCrossesEnemy = enemyPathTester(c, unit); // GODOT DEFECT AI3-PATH-ENEMY (null = Godot: not tested)

  const moveDir = normalized(moveVector);
  const sortedModels = aliveModels.slice();
  stableSort(sortedModels, (a, b) => {
    const pa = getModelPosition(a);
    const pb = getModelPosition(b);
    if (pa === null) return false;
    if (pb === null) return true;
    return dot(pa, moveDir) > dot(pb, moveDir);
  });

  const fmIntraObstacles: MoveObstacle[] = [];
  for (const m of aliveModels) {
    const mid = str(get(m, 'id', ''));
    const mpos = getModelPosition(m);
    if (mid !== '' && mpos !== null) {
      fmIntraObstacles.push({ id: mid, position: mpos, base_mm: baseMm, base_type: baseType, base_dimensions: baseDimensions });
    }
  }

  const destinations: Destinations = {};
  const placedPositions: V[] = [];
  const placedObstacles: MoveObstacle[] = [];

  for (const model of sortedModels) {
    const modelId = str(get(model, 'id', ''));
    if (modelId === '') continue;
    const origPos = origGet(originalPositions, modelId, getModelPosition(model));
    let found = false;
    let bestPos: V | null = null;

    for (let i = fmIntraObstacles.length - 1; i >= 0; i--) {
      if (fmIntraObstacles[i].id === modelId) {
        fmIntraObstacles.splice(i, 1);
        break;
      }
    }

    let modelDest = origPos !== null ? add(origPos, moveVector) : destCentroid;
    modelDest = vec(clamp(modelDest.x, fmEdgeM, BOARD_WIDTH_PX - fmEdgeM), modelDest.y);
    modelDest = vec(modelDest.x, clamp(modelDest.y, fmEdgeM, BOARD_HEIGHT_PX - fmEdgeM));

    const maxRings = 40;
    for (let ring = 0; ring < maxRings; ring++) {
      const ringRadius = step * ring;
      const points = ring === 0 ? 1 : maxi(8, ring * 6);
      const trig = ring === 0 ? null : ringTrig(points);
      for (let pIdx = 0; pIdx < points; pIdx++) {
        const candidate = trig === null
          ? boardClampedPoint(modelDest.x, modelDest.y, fmEdgeM)
          : boardClampedPoint(modelDest.x + trig.cos[pIdx] * ringRadius, modelDest.y + trig.sin[pIdx] * ringRadius, fmEdgeM);

        if (origPos !== null && moveCapPx > 0.0) {
          if (dist(origPos, candidate) > moveCapPx) continue;
        }

        const allObstacles = [...deployedModels, ...placedObstacles, ...fmIntraObstacles];
        if (positionCollidesWithDeployedP(c, candidate, baseMm, allObstacles, 1.0, baseType, baseDimensions)) continue;
        if (destOverlapsWall(c, candidate, baseMm, baseType, baseDimensions, fmUnitKw)) continue;
        if (pathBlockedBySolidTerrain(c, origPos, candidate, baseMm, baseType, baseDimensions, fmUnitKw, moverRotation(c, model))) continue;
        if (isPositionNearEnemy(c, candidate, enemies, unit)) continue;
        // GODOT DEFECT AI3-PATH-ENEMY: (fixed) no formation spot whose path crosses an enemy base.
        if (fmCrossesEnemy !== null && origPos !== null && fmCrossesEnemy(origPos, candidate, model)) continue;
        if (mvModels.length > 0 && origPos !== null) {
          if (pathCrossesMonsterVehicle(c, origPos, candidate, baseMm, baseType, baseDimensions, mvModels, moverRotation(c, model))) continue;
        }
        if (destReallyOverlaps(c, candidate, baseMm, baseType, baseDimensions, [...deployedModels, ...placedObstacles, ...fmIntraObstacles], moverRotation(c, model))) continue;

        if (placedPositions.length > 0) {
          let cohCount = 0;
          for (const pp of placedPositions) {
            if (dist(candidate, pp) <= coherencyMaxPx) cohCount += 1;
          }
          if (cohCount < mini(requiredConnections, placedPositions.length)) continue;
        }

        bestPos = candidate;
        found = true;
        break;
      }
      if (found) break;
    }

    if (!found) {
      c.log(gdFormat('AIDecisionMaker: Could not place model %s near formation (tried %d rings from %.0f,%.0f)', [modelId, maxRings, modelDest.x, modelDest.y]));
      return {};
    }

    const bp = bestPos as V;
    destinations[modelId] = [bp.x, bp.y];
    placedPositions.push(bp);
    placedObstacles.push({ position: bp, base_mm: baseMm, base_type: baseType, base_dimensions: baseDimensions });
  }

  if (Object.keys(destinations).length < aliveModels.length) return {};

  if (Object.keys(destinations).length >= 2) {
    if (!checkFormationCoherency(c, destinationPositions(destinations), fmCoherencyBaseMm)) return {};
    // GODOT DEFECT AI3-MOVE-OVAL-COHERENCY fixed: as tryMoveWithCollisionCheck
    if (exactFormationIncoherent(c, unit, destinations)) return {};
  }

  if (moveCapPx > 0.0 && moveTerrainFixOn(c, unit)) {
    const fmMtFail = moveTerrainGateFailure(c, destinations, originalPositions, unit, moveCapPx);
    if (fmMtFail !== '') {
      c.log(`AIDecisionMaker: [FIX_MOVE_TERRAIN_11E] ${dn(unit, '')} engine terrain cap (${fmMtFail}) old=pass new=fail`);
      return {};
    }
  } else if (moveCapPx > 0.0 && !godotDefect(c.engine, 'AI3-MOVE-CAP')) {
    // GODOT DEFECT AI3-MOVE-CAP (fixed): as tryMoveWithCollisionCheck.
    const fmCapFail = engineMoveCapFailure(c, destinations, originalPositions, unit, moveCapPx);
    if (fmCapFail !== '') {
      c.log(`AIDecisionMaker: [AI3-MOVE-CAP] ${dn(unit, '')} engine movement cap (${fmCapFail}) — retrying shorter`);
      return {};
    }
  }

  c.log(gdFormat('AIDecisionMaker: Formation placement succeeded — %d models placed around (%.0f, %.0f)', [Object.keys(destinations).length, destCentroid.x, destCentroid.y]));
  return destinations;
}

// ---------------------------------------------------------------- monsters / vehicles

/** _get_monster_vehicle_models (:15960): alive on-board MONSTER/VEHICLE models except the unit and its attached characters. */
export function getMonsterVehicleModels(_c: AiContext, snapshot: Dict, excludeUnitId: string): MoveObstacle[] {
  const models: MoveObstacle[] = [];
  const units = get(snapshot, 'units', {}) as Dict;
  const excludeUnit = get(units, excludeUnitId, {}) as Dict;
  const excludeIds = new Set<string>([excludeUnitId]);
  for (const cid of get(get(excludeUnit, 'attachment_data', {}), 'attached_characters', []) as unknown[]) excludeIds.add(str(cid));
  for (const uid of Object.keys(units)) {
    if (excludeIds.has(uid)) continue;
    const u = units[uid] as Dict;
    const status = get(u, 'status', 0);
    if (status === UnitStatus.UNDEPLOYED || status === UnitStatus.IN_RESERVES) continue;
    const keywords = get(get(u, 'meta', {}), 'keywords', []) as unknown[];
    let isMv = false;
    for (const kw of keywords) {
      const up = String(kw).toUpperCase();
      if (up === 'MONSTER' || up === 'VEHICLE') {
        isMv = true;
        break;
      }
    }
    if (!isMv) continue;
    for (const model of get(u, 'models', []) as Dict[]) {
      if (!truthy(get(model, 'alive', true))) continue;
      const pos = get(model, 'position', null);
      if (pos === null || pos === undefined) continue;
      const p = vec(gdFloat(get(pos, 'x', 0)), gdFloat(get(pos, 'y', 0)));
      models.push({
        position: p,
        base_mm: get(model, 'base_mm', 32),
        base_type: get(model, 'base_type', 'circular'),
        base_dimensions: get(model, 'base_dimensions', {}),
        rotation: get(model, 'rotation', 0.0),
      });
    }
  }
  return models;
}

/** Measurement.models_overlap(mover, other) through the engine's shape test. */
function modelsOverlap(c: AiContext, a: Dict, b: Dict): boolean {
  const pa = obPos(a) ?? vec(0, 0);
  const pb = obPos(b) ?? vec(0, 0);
  return c.measurement.shapesOverlap(pa, a, gdFloat(get(a, 'rotation', 0.0)), pb, b, gdFloat(get(b, 'rotation', 0.0)));
}

/** _path_crosses_monster_vehicle (:16020): sample the path every ~10 px against each MV base (engine-exact shapes, no radius_factor). */
export function pathCrossesMonsterVehicle(c: AiContext, fromPos: V, toPos: V, baseMm: number, baseType: string, baseDimensions: Dict,
  mvModels: readonly MoveObstacle[], rotation = 0.0): boolean {
  prof(c, 'mv');
  if (mvModels.length === 0) return false;
  // Speed (decision-neutral): the answer is a boolean OR over (sample, MV)
  // shape tests, so an MV whose bounding circle cannot reach the swept mover is
  // dropped, and a (sample, MV) pair farther apart than the two bounding radii
  // (+2 px slack over float32 rounding) is skipped. Bounding radius = half the
  // base diagonal, an upper bound of every engine base shape.
  const moverR = modelBoundingRadiusPx(gdInt(baseMm), baseType, baseDimensions);
  const near: { mv: MoveObstacle; pos: V; reach: number }[] = [];
  for (const mv of mvModels) {
    const p = obPos(mv) ?? vec(0, 0);
    const reach = moverR + mvBoundingRadius(mv) + 2.0;
    if (pointSegmentDistance(p, fromPos, toPos) <= reach) near.push({ mv, pos: p, reach });
  }
  if (near.length === 0) return false;
  const pathLength = dist(fromPos, toPos);
  const numSamples = maxi(2, gdInt(maxf(pathLength, 1.0) / 10.0));
  const mover: Dict = { position: vec(0, 0), base_mm: gdInt(baseMm), base_type: baseType, base_dimensions: baseDimensions, rotation };
  for (let i = 0; i < numSamples + 1; i++) {
    const t = i / numSamples;
    const samplePos = lerp(fromPos, toPos, t);
    mover.position = samplePos;
    for (const e of near) {
      const dx = samplePos.x - e.pos.x;
      const dy = samplePos.y - e.pos.y;
      if (dx * dx + dy * dy > e.reach * e.reach) continue;
      if (modelsOverlap(c, mover, e.mv as unknown as Dict)) return true;
    }
  }
  return false;
}

const mvRadiusCache = new WeakMap<object, number>();
function mvBoundingRadius(mv: MoveObstacle): number {
  let r = mvRadiusCache.get(mv);
  if (r === undefined) {
    r = modelBoundingRadiusPx(gdFloat(get(mv, 'base_mm', 32)), get(mv, 'base_type', 'circular'), get(mv, 'base_dimensions', {}));
    mvRadiusCache.set(mv, r);
  }
  return r;
}

/** Euclidean distance (double) from p to the segment a-b. */
function pointSegmentDistance(p: V, a: V, b: V): number {
  const abx = b.x - a.x;
  const aby = b.y - a.y;
  const len2 = abx * abx + aby * aby;
  let t = len2 > 0 ? ((p.x - a.x) * abx + (p.y - a.y) * aby) / len2 : 0;
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  const qx = a.x + abx * t - p.x;
  const qy = a.y + aby * t - p.y;
  return Math.sqrt(qx * qx + qy * qy);
}

// ---------------------------------------------------------------- obstacle grid

export interface ObstacleGrid {
  cell: number;
  /** Vector2i(ix, iy) -> obstacles, keyed "ix,iy" (insertion order kept). */
  cells: Map<string, MoveObstacle[]>;
  max_radius: number;
  big: MoveObstacle[];
  count: number;
}

/** _build_obstacle_grid (:16090): bucket obstacles by cell; oversized bases kept in a flat list. */
export function buildObstacleGrid(_c: AiContext, obstacles: readonly MoveObstacle[]): ObstacleGrid {
  const entries: { ob: MoveObstacle; pos: V; r: number }[] = [];
  for (const ob of obstacles) {
    const op = obPos(ob);
    if (op === null) continue;
    const r = modelBoundingRadiusPx(gdFloat(get(ob, 'base_mm', 32)), get(ob, 'base_type', 'circular'), get(ob, 'base_dimensions', {}));
    entries.push({ ob, pos: op, r });
  }
  const big: MoveObstacle[] = [];
  const small: { ob: MoveObstacle; pos: V; r: number }[] = [];
  let smallMax = 0.0;
  for (const e of entries) {
    if (e.r > BIG_OBSTACLE_RADIUS_PX) big.push(e.ob);
    else {
      small.push(e);
      smallMax = maxf(smallMax, e.r);
    }
  }
  const cell = maxf(80.0, smallMax * 2.0 + 40.0);
  const cells = new Map<string, MoveObstacle[]>();
  for (const e of small) {
    const key = `${gdInt(Math.floor(e.pos.x / cell))},${gdInt(Math.floor(e.pos.y / cell))}`;
    let list = cells.get(key);
    if (list === undefined) {
      list = [];
      cells.set(key, list);
    }
    list.push(e.ob);
  }
  return { cell, cells, max_radius: smallMax, big, count: entries.length };
}

/** _grid_nearby (:16130): a superset of the obstacles within query_radius of pos. */
export function gridNearby(_c: AiContext, grid: ObstacleGrid | null, pos: V, queryRadius: number): MoveObstacle[] {
  if (grid === null) return [];
  const cell = grid.cell;
  const reach = queryRadius + grid.max_radius;
  const x0 = gdInt(Math.floor((pos.x - reach) / cell));
  const x1 = gdInt(Math.floor((pos.x + reach) / cell));
  const y0 = gdInt(Math.floor((pos.y - reach) / cell));
  const y1 = gdInt(Math.floor((pos.y + reach) / cell));
  const out: MoveObstacle[] = grid.big.slice();
  for (let ix = x0; ix < x1 + 1; ix++) {
    for (let iy = y0; iy < y1 + 1; iy++) {
      const list = grid.cells.get(`${ix},${iy}`);
      if (list !== undefined) out.push(...list);
    }
  }
  return out;
}

// ---------------------------------------------------------------- exact overlap

/** _dest_really_overlaps (:16153): engine-exact (shape + rotation) overlap of a destination with any obstacle. */
export function destReallyOverlaps(c: AiContext, dest: V, baseMm: number, baseType: string, baseDimensions: Dict,
  obstacles: readonly MoveObstacle[], rotation = 0.0): boolean {
  const myBound = modelBoundingRadiusPx(gdInt(baseMm), baseType, baseDimensions);
  const mover: Dict = { position: dest, base_mm: gdInt(baseMm), base_type: baseType, base_dimensions: baseDimensions, rotation };
  prof(c, 'dro_calls');
  for (const ob of obstacles) {
    prof(c, 'dro_iters');
    const op = obPos(ob);
    if (op === null) continue;
    const obBound = modelBoundingRadiusPx(gdFloat(get(ob, 'base_mm', 32)), get(ob, 'base_type', 'circular'), get(ob, 'base_dimensions', {}));
    if (dist(dest, op) > myBound + obBound) continue;
    prof(c, 'dro_shape');
    if (modelsOverlap(c, mover, ob as unknown as Dict)) return true;
  }
  return false;
}

/**
 * Perf (not in Godot): the per-obstacle inputs destReallyOverlaps and positionCollidesWithDeployed
 * read, computed once for a list that a caller queries many times and does not change meanwhile
 * (tryMoveWithCollisionCheck's deployed models: every destination of every model is tested
 * against them). Each entry is the same expression on the same obstacle the plain loops evaluate
 * (obPos; modelBoundingRadiusPx of get(...) with the same defaults; modelMovementRadiusPx of the
 * `??` fields), so the loops below take the same branches in the same order: same answers and the
 * same persist.prof counts (dro_iters per obstacle visited, dro_shape per bound pass).
 */
export interface PreObstacles {
  obs: readonly MoveObstacle[];
  pos: (V | null)[];
  bound: Float64Array;
  moveR: Float64Array;
}

export function preObstacles(obs: readonly MoveObstacle[]): PreObstacles {
  const pos: (V | null)[] = [];
  const bound = new Float64Array(obs.length);
  const moveR = new Float64Array(obs.length);
  for (let i = 0; i < obs.length; i++) {
    const ob = obs[i];
    pos.push(obPos(ob));
    bound[i] = modelBoundingRadiusPx(gdFloat(get(ob, 'base_mm', 32)), get(ob, 'base_type', 'circular'), get(ob, 'base_dimensions', {}));
    moveR[i] = modelMovementRadiusPx(gdFloat(ob.base_mm ?? 32), ob.base_type ?? 'circular', ob.base_dimensions ?? {});
  }
  return { obs, pos, bound, moveR };
}

/** = destReallyOverlaps(c, dest, ..., [...pre.obs, ...rest], rotation), the pre.obs part from the precomputed inputs. */
export function destReallyOverlapsPre(c: AiContext, dest: V, baseMm: number, baseType: string, baseDimensions: Dict,
  pre: PreObstacles, rest: readonly MoveObstacle[], rotation = 0.0): boolean {
  const myBound = modelBoundingRadiusPx(gdInt(baseMm), baseType, baseDimensions);
  const mover: Dict = { position: dest, base_mm: gdInt(baseMm), base_type: baseType, base_dimensions: baseDimensions, rotation };
  prof(c, 'dro_calls');
  for (let i = 0; i < pre.obs.length; i++) {
    prof(c, 'dro_iters');
    const op = pre.pos[i];
    if (op === null) continue;
    if (dist(dest, op) > myBound + pre.bound[i]) continue;
    prof(c, 'dro_shape');
    if (modelsOverlap(c, mover, pre.obs[i] as unknown as Dict)) return true;
  }
  for (const ob of rest) {
    prof(c, 'dro_iters');
    const op = obPos(ob);
    if (op === null) continue;
    const obBound = modelBoundingRadiusPx(gdFloat(get(ob, 'base_mm', 32)), get(ob, 'base_type', 'circular'), get(ob, 'base_dimensions', {}));
    if (dist(dest, op) > myBound + obBound) continue;
    prof(c, 'dro_shape');
    if (modelsOverlap(c, mover, ob as unknown as Dict)) return true;
  }
  return false;
}

/** = positionCollidesWithDeployedP(c, pos, ..., [...pre.obs, ...rest], ...), the pre.obs part from the precomputed radii. */
export function positionCollidesPre(c: AiContext, pos: V, baseMm: number, pre: PreObstacles, rest: readonly MoveObstacle[], minGapPx: number,
  baseType: string, baseDimensions: Dict, radiusFactor = 1.0): boolean {
  prof(c, 'pcd_calls');
  const mine = modelMovementRadiusPx(baseMm, baseType, baseDimensions) * radiusFactor;
  for (let i = 0; i < pre.obs.length; i++) {
    const other = pre.moveR[i] * radiusFactor;
    if (dist(pos, pre.obs[i].position) < mine + other + minGapPx) return true;
  }
  return positionCollidesWithDeployed(pos, baseMm, rest, minGapPx, baseType, baseDimensions, radiusFactor);
}

/** _formation_really_overlaps (:16191): any proposed position really overlapping a deployed model or an earlier one. */
export function formationReallyOverlaps(c: AiContext, modelPositions: readonly (V | null)[], baseMm: number, baseType: string,
  baseDimensions: Dict, deployedModels: readonly MoveObstacle[]): boolean {
  const placed: MoveObstacle[] = [];
  for (const pos of modelPositions) {
    if (pos === null || pos === undefined) continue;
    if (destReallyOverlaps(c, pos, baseMm, baseType, baseDimensions, [...deployedModels, ...placed])) return true;
    placed.push({ position: pos, base_mm: baseMm, base_type: baseType, base_dimensions: baseDimensions, rotation: 0.0 });
  }
  return false;
}

// ---------------------------------------------------------------- collision resolution

/** _resolve_movement_collision (:16208): sideways, sideways+back, then a forward-first spiral; null (Vector2.INF) if boxed in. */
export function resolveMovementCollision(
  c: AiContext,
  dest: V,
  moveVector: V,
  baseMm: number,
  baseType: string,
  baseDimensions: Dict,
  obstacles: readonly MoveObstacle[],
  enemies: Dict,
  unit: Dict,
  originalPos: V | null = null,
  moveCapPx = 0.0,
  mvModels: readonly MoveObstacle[] = [],
  radiusFactor = 1.0,
  unitPlaced: readonly unknown[] = [],
  coherencyMaxPx = 0.0,
  crossesEnemy: ((from: V, to: V, model: Dict) => boolean) | null = null,
  pathModel: Dict = {},
): V | null {
  baseMm = gdInt(baseMm);
  const perp = normalized(vec(-moveVector.y, moveVector.x));
  const baseRadius = modelMovementRadiusPx(baseMm, baseType, baseDimensions);
  const offsets = [1.0, -1.0, 2.0, -2.0, 3.0, -3.0, 4.0, -4.0, 5.0, -5.0];
  const rcUnitKw = get(get(unit, 'meta', {}), 'keywords', []) as unknown[];
  const rcMtOn = moveTerrainFixOn(c, unit);

  const grid = buildObstacleGrid(c, obstacles);
  const myBound = modelBoundingRadiusPx(baseMm, baseType, baseDimensions);
  const rcEdgeM = edgeMarginPx(c, baseMm, baseType, baseDimensions);
  const near = (at: V): MoveObstacle[] => gridNearby(c, grid, at, myBound + 8.0);

  const rej: { [k: string]: number } = { board: 0, cap: 0, collide: 0, wall: 0, terrain: 0, enemy: 0, mv: 0, overlap: 0, coherency: 0, tried: 0 };

  const accept = (candidate: V): boolean => {
    if (destReallyOverlaps(c, candidate, baseMm, baseType, baseDimensions, near(candidate))) {
      rej.overlap += 1;
      return false;
    }
    if (unitPlaced.length > 0 && coherencyMaxPx > 0.0) {
      let coh = false;
      for (const pm of unitPlaced) {
        // `pm.get("position", null) if pm is Dictionary else pm`: placed-model dicts carry `position`, a bare Vector2 does not.
        const pp = has(pm, 'position') ? get(pm, 'position', null) : pm;
        if (pp === null || pp === undefined) continue;
        const ppv = posOf(pp) as V;
        if (dist(candidate, ppv) <= coherencyMaxPx) {
          coh = true;
          break;
        }
      }
      if (!coh) {
        rej.coherency += 1;
        return false;
      }
    }
    return true;
  };

  const rejectReason = (candidate: V): string => {
    if (candidate.x < rcEdgeM || candidate.x > BOARD_WIDTH_PX - rcEdgeM) return 'board';
    if (candidate.y < rcEdgeM || candidate.y > BOARD_HEIGHT_PX - rcEdgeM) return 'board';
    if (originalPos !== null && moveCapPx > 0.0) {
      if (dist(originalPos, candidate) > moveCapPx) return 'cap';
    }
    if (positionCollidesWithDeployedP(c, candidate, baseMm, near(candidate), 1.0, baseType, baseDimensions, radiusFactor)) return 'collide';
    if (destOverlapsWall(c, candidate, baseMm, baseType, baseDimensions, rcUnitKw)) return 'wall';
    if (pathBlockedBySolidTerrain(c, originalPos, candidate, baseMm, baseType, baseDimensions, rcUnitKw, moverRotation(c, pathModel))) return 'terrain';
    if (isPositionNearEnemy(c, candidate, enemies, unit)) return 'enemy';
    // GODOT DEFECT AI3-PATH-ENEMY: (fixed) a candidate whose path crosses an enemy base is refused (counted as 'enemy').
    if (crossesEnemy !== null && originalPos !== null && crossesEnemy(originalPos, candidate, pathModel)) return 'enemy';
    if (mvModels.length > 0 && originalPos !== null) {
      if (pathCrossesMonsterVehicle(c, originalPos, candidate, baseMm, baseType, baseDimensions, mvModels)) return 'mv';
    }
    if (rcMtOn && originalPos !== null && moveCapPx > 0.0) {
      if (dist(originalPos, candidate) + estimateMoveTerrainPenalty(c, originalPos, candidate, rcUnitKw, unit) * PIXELS_PER_INCH > moveCapPx) return 'cap';
    }
    return '';
  };

  for (const multiplier of offsets) {
    const offset = mulS(mulS(perp, baseRadius), multiplier);
    const candidate = add(dest, offset);
    rej.tried += 1;
    const r1 = rejectReason(candidate);
    if (r1 !== '') {
      rej[r1] += 1;
      continue;
    }
    if (accept(candidate)) return candidate;
  }

  const nm = normalized(moveVector);
  const backDir = vec(-nm.x, -nm.y);
  for (const multiplier of [1.0, -1.0, 2.0, -2.0, 3.0, -3.0]) {
    for (const backMult of [0.5, 1.0, 1.5]) {
      const offset = add(mulS(mulS(perp, baseRadius), multiplier), mulS(mulS(backDir, baseRadius), backMult));
      const candidate = add(dest, offset);
      rej.tried += 1;
      const r2 = rejectReason(candidate);
      if (r2 !== '') {
        rej[r2] += 1;
        continue;
      }
      if (accept(candidate)) return candidate;
    }
  }

  const step = baseRadius * 2.0 + 4.0;
  // Vector2.angle() returns real_t (float32): atan2f; widened to double for the sum below.
  const fwdAngle = length(moveVector) > 0.001 ? atan2f(moveVector.y, moveVector.x) : 0.0;
  for (let ring = 1; ring < 10; ring++) {
    const ringRadius = step * ring;
    const pointsInRing = maxi(12, ring * 8);
    for (let pIdx = 0; pIdx < pointsInRing; pIdx++) {
      const k = Math.trunc((pIdx + 1) / 2);
      const sgn = pIdx % 2 === 1 ? 1.0 : -1.0;
      const angle = fwdAngle + (sgn * (2.0 * Math.PI * k)) / pointsInRing;
      const candidate = vec(dest.x + Math.cos(angle) * ringRadius, dest.y + Math.sin(angle) * ringRadius);
      rej.tried += 1;
      const r3 = rejectReason(candidate);
      if (r3 !== '') {
        rej[r3] += 1;
        continue;
      }
      if (accept(candidate)) return candidate;
    }
  }

  // Perf (exact): the rest only builds a debug line (sorting every obstacle by distance for it).
  if (c.debug === SILENT_AI_LOG) return null;
  const blockers: string[] = [];
  const obsSorted = obstacles.slice();
  stableSort(obsSorted, (a, b) => dist(a.position, dest) < dist(b.position, dest));
  for (let bi = 0; bi < mini(3, obsSorted.length); bi++) {
    const ob = obsSorted[bi];
    blockers.push(gdFormat('%s/%s@%.0fpx', [
      str(get(ob, 'unit_id', get(ob, 'id', 'placed'))), str(get(ob, 'model_id', '?')), dist(ob.position, dest)]));
  }
  c.debug(gdFormat('RESOLVE_FAIL dest=(%.0f,%.0f) orig=(%.0f,%.0f) cap=%.0f rf=%.2f coh_max=%.0f placed=%d tried=%d rej={board:%d cap:%d collide:%d wall:%d terrain:%d enemy:%d mv:%d overlap:%d coh:%d} nearest=[%s]', [
    dest.x, dest.y, comp(originalPos, 'x'), comp(originalPos, 'y'), moveCapPx, radiusFactor,
    coherencyMaxPx, unitPlaced.length, rej.tried,
    rej.board, rej.cap, rej.collide, rej.wall, rej.terrain, rej.enemy,
    rej.mv, rej.overlap, rej.coherency, blockers.join(', ')]));
  return null;
}

// ---------------------------------------------------------------- deployed models

/** _get_deployed_models_split (:16402): on-board alive models except one unit, split by allegiance. */
export function getDeployedModelsSplit(_c: AiContext, snapshot: Dict, excludeUnitId: string, unitOwner: number): { friendly: MoveObstacle[]; enemy: MoveObstacle[] } {
  const friendly: MoveObstacle[] = [];
  const enemy: MoveObstacle[] = [];
  const units = get(snapshot, 'units', {}) as Dict;
  for (const uid of Object.keys(units)) {
    if (uid === excludeUnitId) continue;
    const u = units[uid] as Dict;
    const status = get(u, 'status', 0);
    if (status === UnitStatus.UNDEPLOYED || status === UnitStatus.IN_RESERVES) continue;
    const isFriendly = gdInt(get(u, 'owner', 0)) === unitOwner;
    for (const model of get(u, 'models', []) as Dict[]) {
      if (!truthy(get(model, 'alive', true))) continue;
      const posData = get(model, 'position', null);
      if (posData === null || posData === undefined) continue;
      const pos = vec(gdFloat(get(posData, 'x', 0)), gdFloat(get(posData, 'y', 0)));
      const entry: MoveObstacle = {
        position: pos,
        base_mm: get(model, 'base_mm', 32),
        base_type: get(model, 'base_type', 'circular'),
        base_dimensions: get(model, 'base_dimensions', {}),
        rotation: get(model, 'rotation', 0.0),
      };
      if (isFriendly) friendly.push(entry);
      else enemy.push(entry);
    }
  }
  return { friendly, enemy };
}
