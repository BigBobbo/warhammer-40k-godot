// Scout phase decider and helpers (AIDecisionMaker.gd:5853-6265): move each
// Scout unit toward the best objective (uncontrolled > enemy-held > contested,
// no-man's-land preferred, distance penalised), keeping more than 9" from every
// enemy model, trying the full move then 75% / 50% / 25%, with perpendicular
// nudges around collisions. Destinations are float32 Vector2 maths.

import { add, clamp, dist, gdFormat, gdMin, mulS, normalized, roundi, str, sub, vec, type V } from '@w40k/engine/compat';
import { UnitStatus } from '@w40k/engine/state';
import type { AiContext } from '../context.ts';
import { gdFloat, gdInt, get, isEmpty, truthy, type Dict } from '../gd.ts';
import { getParam } from '../params.ts';
import { recordChoice, tAdd } from '../records.ts';
import { AI_CONSTS } from '../params.defaults.ts';
import { getModelPosition, getUnitCentroid } from '../eval/damage.ts';
import { getOcAtPosition } from '../eval/objectives.ts';
import {
  BOARD_HEIGHT_PX,
  BOARD_WIDTH_PX,
  PIXELS_PER_INCH,
  dn,
  getEnemyUnits,
  getObjectives,
  getUnitsForPlayer,
  modelBoundingRadiusPx,
  posOf,
  positionCollidesWithDeployed,
  type Obstacle,
} from '../util.ts';

const BASE_MARGIN_PX = AI_CONSTS.BASE_MARGIN_PX.value as number;
const SCOUT_ENEMY_DIST_INCHES = 9.0;

/** _decide_scout */
export function decideScout(c: AiContext, snapshot: Dict, available: readonly Dict[], player: number): Dict {
  for (const a of available) {
    if (get(a, 'type', null) === 'CONFIRM_SCOUT_MOVE') {
      const uid = get(a, 'unit_id', '');
      return { type: 'CONFIRM_SCOUT_MOVE', unit_id: uid, _ai_description: `Confirm Scout move for ${str(uid)}` };
    }
  }
  for (const a of available) {
    if (get(a, 'type', null) !== 'BEGIN_SCOUT_MOVE') continue;
    const unitId = str(get(a, 'unit_id', ''));
    const unit = get(get(snapshot, 'units', {}), unitId, {}) as Dict;
    if (isEmpty(unit)) continue;
    const unitName = dn(unit, unitId);
    let scoutDistance = getScoutDistanceFromUnit(unit, snapshot);
    if (scoutDistance <= 0.0) scoutDistance = 6.0;
    const objectives = getObjectives(snapshot);
    const enemies = getEnemyUnits(snapshot, player);
    const friendly = getUnitsForPlayer(snapshot, player);
    const target = findBestScoutObjective(c, unit, objectives, enemies, friendly, player, snapshot);
    if (target === null) {
      c.log(`AIDecisionMaker: No valid scout objective found for ${unitName}, skipping`);
      return { type: 'SKIP_SCOUT_MOVE', unit_id: unitId, _ai_description: `Skip Scout move for ${unitName} (no reachable objective)` };
    }
    const destinations = computeScoutMovement(c, unit, unitId, target, scoutDistance, snapshot, enemies);
    if (Object.keys(destinations).length === 0) {
      c.log(`AIDecisionMaker: Could not compute valid scout destinations for ${unitName}, skipping`);
      return { type: 'SKIP_SCOUT_MOVE', unit_id: unitId, _ai_description: `Skip Scout move for ${unitName} (no valid path)` };
    }
    const centroid = getUnitCentroid(unit);
    const distToObj = centroid !== null ? dist(centroid, target) / PIXELS_PER_INCH : 0.0;
    c.log(gdFormat('AIDecisionMaker: %s scouting toward objective (%.1f" away, Scout %d")', [unitName, distToObj, gdInt(scoutDistance)]));
    return {
      type: 'BEGIN_SCOUT_MOVE',
      unit_id: unitId,
      _ai_scout_destinations: destinations,
      _ai_description: gdFormat('%s scouts toward nearest objective (%.1f" away)', [unitName, distToObj]),
    };
  }
  for (const a of available) {
    if (get(a, 'type', null) === 'SKIP_SCOUT_MOVE') {
      const uid = get(a, 'unit_id', '');
      return { type: 'SKIP_SCOUT_MOVE', unit_id: uid, _ai_description: `Skip Scout move for ${str(uid)}` };
    }
  }
  for (const a of available) if (get(a, 'type', null) === 'END_SCOUT_PHASE') return { type: 'END_SCOUT_PHASE', _ai_description: 'End Scout Phase' };
  return {};
}

/** _get_scout_distance_from_unit: own Scout ability, else the minimum of a transport's embarked Scout units (Balance Dataslate). */
export function getScoutDistanceFromUnit(unit: Dict, snapshot: Dict = {}): number {
  const own = getScoutDistanceFromAbilities(get(get(unit, 'meta', {}), 'abilities', []) as unknown[]);
  if (own > 0.0) return own;
  if (Object.hasOwn(unit, 'transport_data')) {
    const embarked = get(get(unit, 'transport_data', {}), 'embarked_units', []) as unknown[];
    if (embarked.length > 0 && !isEmpty(snapshot)) {
      const all = get(snapshot, 'units', {});
      let min = Infinity;
      let allHave = true;
      for (const eid of embarked) {
        const eu = get(all, str(eid), {}) as Dict;
        if (isEmpty(eu)) { allHave = false; break; }
        const d = getScoutDistanceFromAbilities(get(get(eu, 'meta', {}), 'abilities', []) as unknown[]);
        if (d <= 0.0) { allHave = false; break; }
        min = d < min ? d : min;
      }
      if (allHave && min < Infinity) return min;
    }
  }
  return 0.0;
}

/** _get_scout_distance_from_abilities: "Scout N\"" (value, else parsed from the name, else 6). */
export function getScoutDistanceFromAbilities(abilities: readonly unknown[]): number {
  for (const ability of abilities) {
    let name = '';
    let value: unknown = 0;
    if (typeof ability === 'string') name = ability;
    else if (ability !== null && typeof ability === 'object') {
      name = str(get(ability, 'name', ''));
      value = get(ability, 'value', 0);
    }
    if (name.toLowerCase().startsWith('scout')) {
      if (gdFloat(value) > 0) return gdFloat(value);
      const m = /scout[ \t\n\r\f\v]+(\d+)/i.exec(name);
      if (m) return gdFloat(m[1]);
      return 6.0;
    }
  }
  return 0.0;
}

/** _find_best_scout_objective: the objective marker to scout toward, or null (Vector2.INF). */
export function findBestScoutObjective(c: AiContext, unit: Dict, objectives: readonly V[], enemies: Dict, friendly: Dict, player: number, snapshot: Dict): V | null {
  const centroid = getUnitCentroid(unit);
  if (centroid === null || objectives.length === 0) return null;
  const m = c.mem;
  const objData = get(get(snapshot, 'board', {}), 'objectives', []) as unknown[];
  let bestPos: V | null = null;
  let bestScore = -Infinity;
  const scored: Dict[] = [];
  for (const op of objectives) {
    const fOc = getOcAtPosition(c, op, friendly, player, true);
    const eOc = getOcAtPosition(c, op, enemies, player, false);
    const distIn = dist(centroid, op) / PIXELS_PER_INCH;
    let zone = 'no_mans_land';
    for (const od of objData) {
      const p = posOf(get(od, 'position', null));
      if (p === null) continue;
      if (dist(p, op) < 1.0) {
        zone = str(get(od, 'zone', 'no_mans_land'));
        break;
      }
    }
    const isHome = (player === 1 && zone === 'player1') || (player === 2 && zone === 'player2');
    const isEnemyHome = (player === 1 && zone === 'player2') || (player === 2 && zone === 'player1');
    let score = 0.0;
    const terms: Dict = {};
    let label = 'objective';
    for (const od of objData) {
      const p = posOf(get(od, 'position', null));
      if (p === null) continue;
      if (dist(p, op) < 1.0) {
        label = str(get(od, 'id', 'objective'));
        break;
      }
    }
    if (fOc === 0 && eOc === 0) score += tAdd(terms, 'scout_obj_control', getParam(m, 'SCOUT_OBJ_UNCONTROLLED'));
    else if (fOc === 0 && eOc > 0) score += tAdd(terms, 'scout_obj_control', getParam(m, 'SCOUT_OBJ_ENEMY_HELD'));
    else if (fOc > 0 && fOc <= eOc) score += tAdd(terms, 'scout_obj_control', getParam(m, 'SCOUT_OBJ_CONTESTED'));
    else if (fOc > eOc && fOc > 0) score += tAdd(terms, 'scout_obj_control', -getParam(m, 'SCOUT_OBJ_ALREADY_HELD'));
    if (zone === 'no_mans_land') score += tAdd(terms, 'scout_no_mans_land', getParam(m, 'SCOUT_OBJ_NO_MANS_LAND'));
    if (isHome) score += tAdd(terms, 'scout_home_objective', -getParam(m, 'SCOUT_OBJ_ENEMY_ZONE'));
    if (isEnemyHome) score += tAdd(terms, 'scout_enemy_home', -getParam(m, 'SCOUT_OBJ_OWN_ZONE'));
    score += tAdd(terms, 'scout_distance', -(distIn * getParam(m, 'SCOUT_OBJ_DISTANCE_PENALTY')));
    scored.push({
      description: `Scout toward ${label} (${zone.replaceAll('_', ' ')})`,
      score,
      key: `${roundi(op.x)},${roundi(op.y)}`,
      pos: [op.x, op.y],
      score_breakdown: { ...terms, distance_inches: distIn },
    });
    if (score > bestScore) {
      bestScore = score;
      bestPos = op;
    }
  }
  if (bestPos !== null && scored.length > 0) {
    const uid = str(get(unit, 'id', ''));
    recordChoice(m, 'scout', uid, dn(unit, uid), scored, `${roundi(bestPos.x)},${roundi(bestPos.y)}`, { phase: 'scout', unit_pos: [centroid.x, centroid.y] });
  }
  return bestPos;
}

/** _get_deployed_models_excluding_unit: positioned alive models of every on-board unit but one. */
export function getDeployedModelsExcludingUnit(snapshot: Dict, excludeUnitId: string): Obstacle[] {
  const out: Obstacle[] = [];
  const units = get(snapshot, 'units', {}) as Dict;
  for (const uid of Object.keys(units)) {
    if (uid === excludeUnitId) continue;
    const u = units[uid];
    const status = get(u, 'status', 0);
    if (status === UnitStatus.UNDEPLOYED || status === UnitStatus.IN_RESERVES) continue;
    for (const m of get(u, 'models', []) as Dict[]) {
      if (!truthy(get(m, 'alive', true))) continue;
      const p = posOf(get(m, 'position', null));
      if (p === null) continue;
      out.push({ position: p, base_mm: get(m, 'base_mm', 32), base_type: get(m, 'base_type', 'circular'), base_dimensions: get(m, 'base_dimensions', {}),
        rotation: get(m, 'rotation', 0.0), unit_id: uid, model_id: str(get(m, 'id', '')) });
    }
  }
  return out;
}

const aliveWithPositions = (unit: Dict): Dict[] => (get(unit, 'models', []) as Dict[]).filter((m) => truthy(get(m, 'alive', true)) && get(m, 'position', null) !== null);

/** _compute_scout_movement: model_id -> [x, y] for the longest of 100/75/50/25% of the move that passes the checks; {} if none. */
export function computeScoutMovement(c: AiContext, unit: Dict, unitId: string, target: V | null, scoutInches: number, snapshot: Dict, enemies: Dict): Dict {
  if (target === null) return {};
  const alive = aliveWithPositions(unit);
  if (alive.length === 0) return {};
  const centroid = getUnitCentroid(unit);
  if (centroid === null) return {};
  const direction = normalized(sub(target, centroid));
  const movePx = scoutInches * PIXELS_PER_INCH;
  const actual = gdMin(movePx, dist(centroid, target));
  const moveVector = mulS(direction, actual);
  const deployed = getDeployedModelsExcludingUnit(snapshot, unitId);
  const first = alive[0];
  const baseMm = gdInt(gdFloat(get(first, 'base_mm', 32)));
  const baseType = str(get(first, 'base_type', 'circular'));
  const baseDims = get(first, 'base_dimensions', {});
  const original = new Map<string, V>();
  for (const m of alive) {
    const mid = str(get(m, 'id', ''));
    if (mid !== '') original.set(mid, getModelPosition(m)!);
  }
  for (const fraction of [1.0, 0.75, 0.5, 0.25]) {
    const tryVector = mulS(moveVector, fraction);
    const dests = tryScoutMoveWithChecks(alive, tryVector, enemies, unit, deployed, baseMm, baseType, baseDims, original, movePx);
    if (Object.keys(dests).length > 0) {
      if (fraction < 1.0) c.log(gdFormat('AIDecisionMaker: Scout using %.0f%% move to satisfy constraints', [fraction * 100]));
      return dests;
    }
  }
  return {};
}

/** _try_scout_move_with_checks */
export function tryScoutMoveWithChecks(alive: readonly Dict[], moveVector: V, enemies: Dict, unit: Dict, deployed: readonly Obstacle[],
  baseMm: number, baseType: string, baseDims: unknown, original: Map<string, V> = new Map(), moveCapPx = 0.0): Dict {
  const dests: Dict = {};
  const placed: Obstacle[] = [];
  const own = get(unit, 'models', []) as Dict[];
  const ownBase = own.length > 0 ? gdFloat(get(own[0], 'base_mm', 32)) : 32;
  const ownRadiusIn = ownBase / 2.0 / 25.4;
  for (const m of alive) {
    const mid = str(get(m, 'id', ''));
    if (mid === '') continue;
    const mp = getModelPosition(m);
    if (mp === null) continue;
    let d = add(mp, moveVector);
    d = vec(clamp(d.x, BASE_MARGIN_PX, BOARD_WIDTH_PX - BASE_MARGIN_PX), d.y);
    d = vec(d.x, clamp(d.y, BASE_MARGIN_PX, BOARD_HEIGHT_PX - BASE_MARGIN_PX));
    if (moveCapPx > 0.0) {
      const o = original.get(mid) ?? mp;
      if (dist(o, d) > moveCapPx + 1.0) return {};
    }
    if (isPositionTooCloseToEnemiesScout(d, enemies, ownRadiusIn, SCOUT_ENEMY_DIST_INCHES)) return {};
    const all = deployed.concat(placed);
    if (positionCollidesWithDeployed(d, baseMm, all, 1.0, baseType, baseDims)) {
      const o = original.get(mid) ?? mp;
      const r = resolveScoutCollision(d, moveVector, baseMm, baseType, baseDims, all, enemies, ownRadiusIn, SCOUT_ENEMY_DIST_INCHES, o, moveCapPx);
      if (r === null) return {};
      d = r;
    }
    dests[mid] = [d.x, d.y];
    placed.push({ position: d, base_mm: baseMm, base_type: baseType, base_dimensions: baseDims });
  }
  return dests;
}

/** _is_position_too_close_to_enemies_scout: any enemy model within min_distance (edge to edge, centre +- radii). */
export function isPositionTooCloseToEnemiesScout(pos: V, enemies: Dict, ownRadiusIn: number, minDistIn: number): boolean {
  for (const eid of Object.keys(enemies)) {
    for (const m of get(enemies[eid], 'models', []) as Dict[]) {
      if (!truthy(get(m, 'alive', true))) continue;
      const ep = getModelPosition(m);
      if (ep === null) continue;
      const er = gdFloat(get(m, 'base_mm', 32)) / 2.0 / 25.4;
      if (dist(pos, ep) / PIXELS_PER_INCH - ownRadiusIn - er < minDistIn) return true;
    }
  }
  return false;
}

/** _resolve_scout_collision: perpendicular offsets of 1..3 base radii; null when none passes. */
export function resolveScoutCollision(dest: V, moveVector: V, baseMm: number, baseType: string, baseDims: unknown, obstacles: readonly Obstacle[],
  enemies: Dict, ownRadiusIn: number, minEnemyIn: number, originalPos: V | null = null, moveCapPx = 0.0): V | null {
  const perp = normalized(vec(-moveVector.y, moveVector.x));
  const r = modelBoundingRadiusPx(baseMm, baseType, baseDims);
  for (const k of [1.0, -1.0, 2.0, -2.0, 3.0, -3.0]) {
    const cand = add(dest, mulS(mulS(perp, r), k));
    if (cand.x < BASE_MARGIN_PX || cand.x > BOARD_WIDTH_PX - BASE_MARGIN_PX) continue;
    if (cand.y < BASE_MARGIN_PX || cand.y > BOARD_HEIGHT_PX - BASE_MARGIN_PX) continue;
    if (originalPos !== null && moveCapPx > 0.0 && dist(originalPos, cand) > moveCapPx + 1.0) continue;
    if (positionCollidesWithDeployed(cand, baseMm, obstacles, 1.0, baseType, baseDims)) continue;
    if (isPositionTooCloseToEnemiesScout(cand, enemies, ownRadiusIn, minEnemyIn)) continue;
    return cand;
  }
  return null;
}
