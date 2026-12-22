// Screening / denial / corridor-blocking positions of AIDecisionMaker.gd
// (:14947-15259): _get_enemy_reserves, _is_screening_candidate,
// _calculate_denial_positions, _compute_screen_position,
// _calculate_corridor_blocking_positions, _nearest_objective_distance.

import { add, clamp, dist, mulS, normalized, sub, vec, gdMax, gdFormat, type V } from '@w40k/engine/compat';
import { UnitStatus } from '@w40k/engine/state';
import type { AiContext } from '../context.ts';
import { gdInt, get, stableSort, truthy, type Dict } from '../gd.ts';
import { getParam, getParamInt } from '../params.ts';
import { AI_CONSTS } from '../params.defaults.ts';
import { BOARD_HEIGHT_PX, BOARD_WIDTH_PX, PIXELS_PER_INCH, dn, getDeploymentZoneBounds, unitHasRangedWeapons } from '../util.ts';
import { getUnitCentroid } from '../eval/damage.ts';
import { deepStrikeDenialRadiusPx, estimateEnemyThreatLevel } from '../eval/threat.ts';

const BASE_MARGIN_PX = AI_CONSTS.BASE_MARGIN_PX.value as number;
const CORRIDOR_BLOCK_THREAT_RANGE_INCHES = AI_CONSTS.CORRIDOR_BLOCK_THREAT_RANGE_INCHES.value as number;
const CORRIDOR_BLOCK_MIN_GAP_PX = AI_CONSTS.CORRIDOR_BLOCK_MIN_GAP_PX.value as number;
/** _engagement_range_px() at 11e (2"). */
const ENGAGEMENT_RANGE_PX = 2.0 * PIXELS_PER_INCH;

const metaOf = (u: unknown): Dict => get(u, 'meta', {}) as Dict;

/** _get_enemy_reserves */
export function getEnemyReserves(_c: AiContext, snapshot: Dict, player: number): Dict[] {
  const reserves: Dict[] = [];
  const units = get(snapshot, 'units', {}) as Dict;
  for (const unitId of Object.keys(units)) {
    const unit = units[unitId] as Dict;
    if (get(unit, 'owner', 0) === player) continue;
    if (get(unit, 'status', 0) !== UnitStatus.IN_RESERVES) continue;
    let hasAlive = false;
    for (const model of get(unit, 'models', []) as Dict[]) {
      if (truthy(get(model, 'alive', true))) {
        hasAlive = true;
        break;
      }
    }
    if (!hasAlive) continue;
    reserves.push({
      unit_id: unitId,
      unit,
      reserve_type: get(unit, 'reserve_type', 'strategic_reserves'),
      points: gdInt(get(metaOf(unit), 'points', 0)),
      name: dn(unit, unitId),
    });
  }
  return reserves;
}

/** _is_screening_candidate */
export function isScreeningCandidate(c: AiContext, unit: Dict): boolean {
  if ((get(metaOf(unit), 'keywords', []) as unknown[]).includes('CHARACTER')) return false;
  const points = gdInt(get(metaOf(unit), 'points', 0));
  const unitOc = gdInt(get(get(metaOf(unit), 'stats', {}), 'objective_control', 1));
  if (points <= getParamInt(c.mem, 'SCREEN_CHEAP_UNIT_POINTS') && unitOc <= 2) return true;
  if (points <= getParamInt(c.mem, 'SCREEN_CHEAP_UNIT_POINTS') * 1.5 && !unitHasRangedWeapons(unit)) return true;
  return false;
}

const clampBoard = (p: V): V => vec(clamp(p.x, BASE_MARGIN_PX, BOARD_WIDTH_PX - BASE_MARGIN_PX), clamp(p.y, BASE_MARGIN_PX, BOARD_HEIGHT_PX - BASE_MARGIN_PX));

/** _calculate_denial_positions: [{position, priority, reason}], highest priority first (stable). */
export function calculateDenialPositions(c: AiContext, snapshot: Dict, objectives: readonly V[], objEvaluations: readonly Dict[],
  friendlyUnits: Dict, player: number, existingScreeners: readonly V[]): Dict[] {
  void objectives;
  const denialPositions: Dict[] = [];
  const denialRadiusPx = deepStrikeDenialRadiusPx(c, snapshot, player);
  const screenStepPx = denialRadiusPx * 2.0;
  for (const ev of objEvaluations) {
    if (!truthy(get(ev, 'is_home', false))) continue;
    const objPos = ev.position as V;
    const objState = get(ev, 'state', '');
    let priority = 6.0;
    if (objState === 'held_safe') priority = 8.0;
    else if (objState === 'uncontrolled') priority = 5.0;
    const boardCenter = vec(BOARD_WIDTH_PX / 2.0, BOARD_HEIGHT_PX / 2.0);
    const towardCenter = normalized(sub(boardCenter, objPos));
    // obj_pos + toward_center * denial_radius_px * 0.75 (left to right: two Vector2 * float)
    const denialPos = clampBoard(add(objPos, mulS(mulS(towardCenter, denialRadiusPx), 0.75)));
    let alreadyCovered = false;
    for (const sp of existingScreeners) {
      if (dist(sp, denialPos) < denialRadiusPx) {
        alreadyCovered = true;
        break;
      }
    }
    if (!alreadyCovered) denialPositions.push({ position: denialPos, priority, reason: gdFormat('deny deep strike near home objective %s', [ev.id]) });
  }
  // _get_deployment_zone_bounds (util port) always returns bounds, so the is_empty() guard is always true here.
  const zone = getDeploymentZoneBounds(snapshot, player);
  const zoneMinX = zone.min_x, zoneMaxX = zone.max_x, zoneMinY = zone.min_y, zoneMaxY = zone.max_y;
  const step = screenStepPx;
  let sampleX = zoneMinX + step * 0.5;
  while (sampleX < zoneMaxX) {
    let sampleY = zoneMinY + step * 0.5;
    while (sampleY < zoneMaxY) {
      const samplePos = vec(sampleX, sampleY);
      let nearestFriendlyDist = Infinity;
      for (const fid of Object.keys(friendlyUnits)) {
        const fc = getUnitCentroid(friendlyUnits[fid] as Dict);
        if (fc === null) continue;
        const d = dist(samplePos, fc);
        if (d < nearestFriendlyDist) nearestFriendlyDist = d;
      }
      for (const sp of existingScreeners) {
        const d = dist(samplePos, sp);
        if (d < nearestFriendlyDist) nearestFriendlyDist = d;
      }
      if (nearestFriendlyDist > denialRadiusPx) {
        denialPositions.push({ position: samplePos, priority: 3.0, reason: gdFormat('backfield gap (nearest friendly: %.0f")', [nearestFriendlyDist / PIXELS_PER_INCH]) });
      }
      sampleY += step;
    }
    sampleX += step;
  }
  stableSort(denialPositions, (a, b) => (a.priority as number) > (b.priority as number));
  return denialPositions;
}

/** _compute_screen_position: 60% of the way from the most valuable nearby friendly toward the nearest enemy. */
export function computeScreenPosition(_c: AiContext, unit: Dict, unitId: string, friendlyUnits: Dict, enemies: Dict, snapshot: Dict): V | null {
  void snapshot;
  const centroid = getUnitCentroid(unit);
  if (centroid === null) return null;
  let nearestEnemyPos: V | null = null;
  let nearestEnemyDist = Infinity;
  for (const eid of Object.keys(enemies)) {
    const ec = getUnitCentroid(enemies[eid] as Dict);
    if (ec === null) continue;
    const d = dist(centroid, ec);
    if (d < nearestEnemyDist) {
      nearestEnemyDist = d;
      nearestEnemyPos = ec;
    }
  }
  if (nearestEnemyPos === null) return null;
  let protectPos: V | null = null;
  let protectScore = -Infinity;
  for (const fid of Object.keys(friendlyUnits)) {
    if (fid === unitId) continue;
    const funit = friendlyUnits[fid] as Dict;
    const fc = getUnitCentroid(funit);
    if (fc === null) continue;
    const d = dist(centroid, fc);
    let score = 1000.0 / gdMax(d, 1.0);
    const fKeywords = get(metaOf(funit), 'keywords', []) as unknown[];
    const fAttached = get(funit, 'attached_to', null);
    if (fKeywords.includes('CHARACTER') && fAttached === null) score += 50.0;
    else if (fKeywords.includes('CHARACTER')) score += 10.0;
    score += gdInt(get(metaOf(funit), 'points', 0)) * 0.01;
    if (score > protectScore) {
      protectScore = score;
      protectPos = fc;
    }
  }
  if (protectPos === null) return null;
  return add(protectPos, mulS(sub(nearestEnemyPos, protectPos), 0.6));
}

/** _calculate_corridor_blocking_positions (T7-42) */
export function calculateCorridorBlockingPositions(c: AiContext, snapshot: Dict, objectives: readonly V[], objEvaluations: readonly Dict[],
  enemies: Dict, friendlyUnits: Dict, player: number, existingBlockers: readonly V[]): Dict[] {
  void snapshot; void objectives; void player;
  const blocking: Dict[] = [];
  const threatRangePx = CORRIDOR_BLOCK_THREAT_RANGE_INCHES * PIXELS_PER_INCH;
  for (const ev of objEvaluations) {
    if (ev.state === 'enemy_strong') continue;
    const objPos = ev.position as V;
    const objId = ev.id;
    let basePriority = 0.0;
    switch (ev.state) {
      case 'held_safe': basePriority = 5.0; break;
      case 'held_threatened': basePriority = 6.0; break;
      case 'contested': basePriority = 4.0; break;
      case 'uncontrolled': basePriority = 3.0; break;
      case 'enemy_weak': basePriority = 2.0; break;
    }
    if (truthy(ev.is_home)) basePriority += 2.0;
    for (const enemyId of Object.keys(enemies)) {
      const enemy = enemies[enemyId] as Dict;
      const enemyCentroid = getUnitCentroid(enemy);
      if (enemyCentroid === null) continue;
      const distToObj = dist(enemyCentroid, objPos);
      if (distToObj > threatRangePx) continue;
      if (distToObj < ENGAGEMENT_RANGE_PX * 3) continue;
      const corridorDir = normalized(sub(objPos, enemyCentroid));
      // enemy_centroid + corridor_dir * dist_to_obj * ratio (two Vector2 * float steps)
      const blockPos = clampBoard(add(enemyCentroid, mulS(mulS(corridorDir, distToObj), getParam(c.mem, 'CORRIDOR_BLOCK_POSITION_RATIO'))));
      let alreadyCovered = false;
      for (const bp of existingBlockers) {
        if (dist(bp, blockPos) < CORRIDOR_BLOCK_MIN_GAP_PX) {
          alreadyCovered = true;
          break;
        }
      }
      if (!alreadyCovered) {
        for (const fid of Object.keys(friendlyUnits)) {
          const fc = getUnitCentroid(friendlyUnits[fid] as Dict);
          if (fc === null) continue;
          if (dist(fc, blockPos) < CORRIDOR_BLOCK_MIN_GAP_PX) {
            alreadyCovered = true;
            break;
          }
        }
      }
      if (alreadyCovered) continue;
      const proximityBonus = ((threatRangePx - distToObj) / threatRangePx) * 3.0;
      const enemyValue = estimateEnemyThreatLevel(c, enemy);
      const priority = basePriority + proximityBonus + enemyValue;
      blocking.push({
        position: blockPos,
        priority,
        reason: gdFormat('block %s approaching %s (%.0f" away)', [dn(enemy, enemyId), objId, distToObj / PIXELS_PER_INCH]),
      });
    }
  }
  stableSort(blocking, (a, b) => (a.priority as number) > (b.priority as number));
  const cap = getParamInt(c.mem, 'CORRIDOR_BLOCK_MAX_POSITIONS');
  if (blocking.length > cap) blocking.length = getParamInt(c.mem, 'CORRIDOR_BLOCK_MAX_POSITIONS');
  return blocking;
}

/** _nearest_objective_distance */
export function nearestObjectiveDistance(_c: AiContext, pos: V, objectives: readonly V[]): number {
  let best = Infinity;
  for (const op of objectives) {
    const d = dist(pos, op);
    if (d < best) best = d;
  }
  return best;
}
