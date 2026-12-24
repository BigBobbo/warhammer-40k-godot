// AI consolidation (AIDecisionMaker.gd:21735-22551): the 12.08 mode gate
// (Engaging when an enemy is within 3", else Objective when an objective is
// within 3", else no move), the objective the whole unit selects, the
// engagement solver (tag new units, wrap around the enemy, else straight in),
// and the objective solver. Attached characters move with their bodyguard (19.03).

import { add, clampf, dist, gdFormat, isZero, maxf, minf, mulS, normalized, str, sub, vec, type V } from '@w40k/engine/compat';
import { UnitStatus } from '@w40k/engine/state';
import { godotDefect } from '@w40k/engine/engine';
import { atan2f } from '../f32math.ts';
import { gdFloat, gdInt, get, isEmpty, stableSort, truthy, type Dict } from '../gd.ts';
import { getModelPosition, getUnitCentroid } from '../eval/damage.ts';
import { engagementRangePx, getAliveModelsWithPositions, getDeployedModelsExcludingUnit, getDeployedModelsSplit, nearestObjectivePos } from '../eval/melee.ts';
import { PIXELS_PER_INCH, dn, getObjectives, modelBoundingRadiusPx, positionCollidesWithDeployed, type Obstacle } from '../util.ts';
import { fightPorts, type FightAiContext } from '../phases/fight-ports.ts';
import {
  AI_B2B_GAP_PX,
  BASE_CONTACT_THRESHOLD_PX,
  angleDifference,
  clampToBoard,
  fightMoveCapPx,
  findModelIndexInUnit,
  foldAttachedUnitForAi,
  mergeAttachedCharFightMovements,
  pileInPositionCollides,
  placedEntry,
  ringSearch,
  type Movements,
} from './fight-move-common.ts';

export { angleDifference };

/**
 * The engine's own overlap test for a consolidating model (fight/validate.ts validateNoOverlaps): the oriented base
 * shapes against every other alive model on the board (the moving unit's at `ownPos`, where this solve put them so
 * far) and the walls. Godot's solver only rejects a candidate whose average-radius circle hits another's (an oval
 * Deffkopta 42x75 mm is a 46 px circle there, its long axis 59 px), and never looks at walls, so its CONSOLIDATE can
 * be refused (AI2-OVAL-CONSOLIDATE). Used on top of Godot's check, so the fixed solver only rejects more candidates.
 */
function exactConsolidateCollides(c: FightAiContext, snapshot: Dict, unitId: string, model: Dict, p: V, ownPos: ReadonlyMap<string, V>): boolean {
  const skips = (u: Dict): boolean => Boolean(c.engine.settings?.disableVehicleCollision) && ((get(get(u, 'meta', {}), 'keywords', []) ?? []) as unknown[]).includes('VEHICLE');
  const units = get(snapshot, 'units', {}) as Dict;
  const mover = (get(units, unitId, {}) ?? {}) as Dict;
  const rot = gdFloat(get(model, 'rotation', 0.0));
  const mid = get(model, 'id', '') as string;
  if (!skips(mover)) {
    for (const [uid, u] of Object.entries(units) as [string, Dict][]) {
      if (uid !== unitId && skips(u)) continue;
      for (const om of (get(u, 'models', []) ?? []) as Dict[]) {
        if (!truthy(get(om, 'alive', true))) continue;
        const oid = get(om, 'id', '') as string;
        if (uid === unitId && oid === mid) continue;
        const op = uid === unitId ? (ownPos.get(oid) ?? getModelPosition(om)) : getModelPosition(om);
        if (op === null) continue;
        if (c.measurement.shapesOverlap(p, model, rot, op, om, gdFloat(get(om, 'rotation', 0.0)))) return true;
      }
    }
  }
  return c.measurement.modelOverlapsAnyWall(model, p, rot, (get(get(mover, 'meta', {}), 'keywords', []) ?? []) as unknown[]);
}

/** 12.08 Objective gate: 3" + the 20 mm marker radius (ConsolidationMove.OBJECTIVE_RANGE_INCHES). */
const OBJECTIVE_RANGE_PX = 3.78740157 * PIXELS_PER_INCH;

const radiusOf = (m: Dict) => modelBoundingRadiusPx(gdFloat(get(m, 'base_mm', 32)), get(m, 'base_type', 'circular'), get(m, 'base_dimensions', {}));

/** obj.position as a Vector2 (null when absent). */
function objPosOf(obj: unknown): V | null {
  const p = get(obj, 'position', null);
  if (p === null || p === undefined) return null;
  return vec(gdFloat(get(p, 'x', 0)), gdFloat(get(p, 'y', 0)));
}

/** _compute_consolidate_action */
export function computeConsolidateAction(c: FightAiContext, snapshot: Dict, unitId: string, player: number, forcedObjectiveId = ''): Dict {
  const unit = get(get(snapshot, 'units', {}), unitId, {}) as Dict;
  if (isEmpty(unit)) {
    return { type: 'CONSOLIDATE', unit_id: unitId, movements: {}, _ai_description: 'Consolidate (unit not found)' };
  }
  const unitName = dn(unit, unitId);

  // T4-4: Aircraft cannot Consolidate
  const unitKeywords = get(get(unit, 'meta', {}), 'keywords', []) as unknown[];
  if (unitKeywords.includes('AIRCRAFT')) {
    c.log(`AIDecisionMaker: ${unitName} is AIRCRAFT — skipping consolidation`);
    return { type: 'CONSOLIDATE', unit_id: unitId, movements: {}, _ai_description: gdFormat('%s skips consolidation (AIRCRAFT)', [unitName]) };
  }

  // The 12.08 mode is assessed on the ATTACHED unit (19.03).
  let mode = determineAiConsolidateMode(c, snapshot, foldAttachedUnitForAi(snapshot, unitId), player);
  // Codex: Adeptus Custodes EMPEROR'S DOMAIN: objective mode regardless (when an objective can be selected).
  if (mode !== 'OBJECTIVE' && fightPorts(c).consolidationObjectiveOverride(unitId)
    && !isEmpty(aiConsolidateObjectiveTarget(c, snapshot, foldAttachedUnitForAi(snapshot, unitId), forcedObjectiveId))) {
    c.log(`AIDecisionMaker: EMPEROR'S DOMAIN — ${unitId} consolidates in objective mode`);
    mode = 'OBJECTIVE';
  }
  let movements: Movements = {};

  // 12.08 BEFORE (Objective mode): the whole unit selects ONE objective.
  let chosenObjective: Dict = {};
  if (mode === 'OBJECTIVE') chosenObjective = aiConsolidateObjectiveTarget(c, snapshot, foldAttachedUnitForAi(snapshot, unitId), forcedObjectiveId);

  if (mode === 'ENGAGEMENT') {
    movements = computeConsolidateMovementsEngagement(c, snapshot, unitId, unit, player);
    movements = mergeAttachedCharFightMovements(c, snapshot, unitId, movements,
      (charId, charUnit, extra) => computeConsolidateMovementsEngagement(c, snapshot, charId, charUnit, player, extra));
  } else if (mode === 'OBJECTIVE') {
    const targetPos = get(chosenObjective, 'position', null) as V | null;
    movements = computeConsolidateMovementsObjective(c, snapshot, unitId, unit, player, [], targetPos);
    // 19.03/12.08: the character moves toward the SAME objective its bodyguard selected.
    movements = mergeAttachedCharFightMovements(c, snapshot, unitId, movements,
      (charId, charUnit, extra) => computeConsolidateMovementsObjective(c, snapshot, charId, charUnit, player, extra, targetPos));
  }

  const n = Object.keys(movements).length;
  let description: string;
  const chosenId = str(get(chosenObjective, 'id', ''));
  if (n === 0) {
    description = gdFormat('%s consolidates (all models holding position)', [unitName]);
  } else {
    let modeLabel = mode === 'ENGAGEMENT' ? 'toward enemy' : 'toward objective';
    // Name the objective the way the board labels it ("CENTER", "NML 1").
    if (mode === 'OBJECTIVE' && chosenId !== '') modeLabel = `toward ${chosenId.replaceAll('obj_', '').toUpperCase().replaceAll('_', ' ')}`;
    description = gdFormat('%s consolidates %s (%d models moved)', [unitName, modeLabel, n]);
  }

  c.log(`AIDecisionMaker: ${description}`);

  const out: Dict = { type: 'CONSOLIDATE', unit_id: unitId, movements, _ai_description: description };
  // Tell FightPhase which objective this move was solved toward (12.08).
  if (mode === 'OBJECTIVE' && chosenId !== '') out.chosen_objective = chosenId;
  return out;
}

/**
 * _ai_consolidate_objective_target: `forcedId` when selectable, else the
 * closest selectable marker (within 3" through MissionManager, terrain-aware).
 * {id, position, distance_px}, or {} when none is selectable.
 */
export function aiConsolidateObjectiveTarget(c: FightAiContext, snapshot: Dict, unit: Dict, forcedId = ''): Dict {
  const aliveModels = getAliveModelsWithPositions(unit);
  if (aliveModels.length === 0) return {};
  // MissionManager is always reachable here (c.missions): mm_ready.
  let best: Dict = {};
  let bestDist = Infinity;
  for (const obj of get(get(snapshot, 'board', {}), 'objectives', []) as Dict[]) {
    const objPos = objPosOf(obj);
    if (objPos === null) continue;
    const objId = str(get(obj, 'id', ''));
    let closest = Infinity;
    for (const model of aliveModels) {
      const mpos = getModelPosition(model);
      if (mpos === null) continue;
      const mbr = radiusOf(model);
      const edgePx = maxf(0.0, dist(mpos, objPos) - mbr);
      const selectable = c.missions.modelWithinInchesOfObjective(model, obj, 3.0);
      if (selectable) closest = minf(closest, edgePx);
    }
    if (closest === Infinity) continue;
    if (forcedId !== '' && objId === forcedId) return { id: objId, position: objPos, distance_px: closest };
    if (closest < bestDist) {
      bestDist = closest;
      best = { id: objId, position: objPos, distance_px: closest };
    }
  }
  if (forcedId !== '' && !isEmpty(best)) {
    c.log(`AIDecisionMaker: consolidation objective ${forcedId} is not selectable — falling back to closest (${str(get(best, 'id', ''))})`);
  }
  return best;
}

/** _determine_ai_consolidate_mode: "ENGAGEMENT" (enemy within 3"), "OBJECTIVE" (objective within 3"), else "NONE". */
export function determineAiConsolidateMode(c: FightAiContext, snapshot: Dict, unit: Dict, player: number): string {
  const unitOwner = gdInt(get(unit, 'owner', player));
  const hasFly = (get(get(unit, 'meta', {}), 'keywords', []) as unknown[]).includes('FLY');
  const engagingRangePx = 3.0 * PIXELS_PER_INCH;

  const aliveModels = getAliveModelsWithPositions(unit);
  if (aliveModels.length === 0) return 'NONE';

  const units = get(snapshot, 'units', {}) as Dict;
  let enemyInRange = false;
  for (const model of aliveModels) {
    const mpos = getModelPosition(model);
    if (mpos === null) continue;
    const mbr = radiusOf(model);
    for (const otherUnitId of Object.keys(units)) {
      const otherUnit = units[otherUnitId];
      if (gdInt(get(otherUnit, 'owner', 0)) === unitOwner) continue;
      const otherStatus = get(otherUnit, 'status', 0);
      if (otherStatus === UnitStatus.UNDEPLOYED || otherStatus === UnitStatus.IN_RESERVES) continue;
      const otherKeywords = get(get(otherUnit, 'meta', {}), 'keywords', []) as unknown[];
      if (otherKeywords.includes('AIRCRAFT') && !hasFly) continue;
      for (const em of get(otherUnit, 'models', []) as Dict[]) {
        if (!truthy(get(em, 'alive', true))) continue;
        const ep = getModelPosition(em);
        if (ep === null) continue;
        const edgeDistPx = dist(mpos, ep) - mbr - radiusOf(em);
        if (edgeDistPx <= engagingRangePx) {
          enemyInRange = true;
          break;
        }
      }
      if (enemyInRange) break;
    }
    if (enemyInRange) break;
  }

  if (enemyInRange) return 'ENGAGEMENT';

  // Objective within 3" measured through MissionManager (terrain-hosted objectives measure to the area).
  // MissionManager is always reachable here: the marker-centre fallback (OBJECTIVE_RANGE_PX) is never taken.
  void OBJECTIVE_RANGE_PX;
  for (const obj of get(get(snapshot, 'board', {}), 'objectives', []) as Dict[]) {
    const objPos = objPosOf(obj);
    if (objPos === null) continue;
    for (const model of aliveModels) {
      const mpos = getModelPosition(model);
      if (mpos === null) continue;
      if (c.missions.modelWithinInchesOfObjective(model, obj, 3.0)) return 'OBJECTIVE';
    }
  }

  c.log(`AIDecisionMaker: ${dn(unit, get(unit, 'id', ''))} has no legal consolidation move (no enemy or objective within 3") — holding position`);
  return 'NONE';
}

interface EnemyInfo {
  position: V;
  base_radius_px: number;
  base_mm: unknown;
  enemy_unit_id: string;
}

interface ConsolidateEntry {
  model: Dict;
  id: string;
  pos: V;
  base_radius_px: number;
  closest_enemy_dist_px: number;
  closest_enemy_pos: V | null;
  closest_enemy_radius: number;
  closest_enemy_unit_id: string;
  can_tag_new: boolean;
  tag_target_pos: V | null;
  tag_target_radius: number;
}

/** "%d_%d" % [int(p.x), int(p.y)] */
function angleKey(p: V): string {
  return gdFormat('%d_%d', [gdInt(p.x), gdInt(p.y)]);
}

/**
 * _compute_consolidate_movements_engagement: tag new enemy units first, wrap
 * around the target (far side first, claimed angles kept apart), else straight
 * in with the ring search; every move must end closer to the closest enemy.
 */
export function computeConsolidateMovementsEngagement(c: FightAiContext, snapshot: Dict, unitId: string, unit: Dict, player: number,
  extraFriendlyObstacles: readonly Obstacle[] = []): Movements {
  const movements: Movements = {};
  const aliveModels = getAliveModelsWithPositions(unit);
  if (aliveModels.length === 0) return movements;

  const unitOwner = gdInt(get(unit, 'owner', player));
  const hasFly = (get(get(unit, 'meta', {}), 'keywords', []) as unknown[]).includes('FLY');

  const enemyUnitsInfo = new Map<string, EnemyInfo[]>();
  const allEnemyModelsInfo: EnemyInfo[] = [];
  const units = get(snapshot, 'units', {}) as Dict;
  for (const otherUnitId of Object.keys(units)) {
    const otherUnit = units[otherUnitId];
    if (gdInt(get(otherUnit, 'owner', 0)) === unitOwner) continue;
    const otherStatus = get(otherUnit, 'status', 0);
    if (otherStatus === UnitStatus.UNDEPLOYED || otherStatus === UnitStatus.IN_RESERVES) continue;
    const otherKeywords = get(get(otherUnit, 'meta', {}), 'keywords', []) as unknown[];
    if (otherKeywords.includes('AIRCRAFT') && !hasFly) continue;
    const unitModels: EnemyInfo[] = [];
    for (const em of get(otherUnit, 'models', []) as Dict[]) {
      if (!truthy(get(em, 'alive', true))) continue;
      const ep = getModelPosition(em);
      if (ep === null) continue;
      const info: EnemyInfo = { position: ep, base_radius_px: radiusOf(em), base_mm: get(em, 'base_mm', 32), enemy_unit_id: otherUnitId };
      unitModels.push(info);
      allEnemyModelsInfo.push(info);
    }
    if (unitModels.length > 0) enemyUnitsInfo.set(otherUnitId, unitModels);
  }

  if (allEnemyModelsInfo.length === 0) {
    c.log(`AIDecisionMaker: Consolidate (engagement) for ${unitId} — no enemy models found`);
    return movements;
  }

  const split = getDeployedModelsSplit(snapshot, unitId, unitOwner);
  const friendlyObstacles: Obstacle[] = [...split.friendly, ...extraFriendlyObstacles];
  const enemyObstacles: Obstacle[] = split.enemy;

  const consolidateRangePx = fightMoveCapPx(c, unitId);
  const placedPositions: Obstacle[] = [];

  // Enemy units ALREADY engaged (any model in ER).
  const engagedEnemyUnitIds = new Set<string>();
  for (const model of aliveModels) {
    const mpos = getModelPosition(model);
    if (mpos === null) continue;
    const mbr = radiusOf(model);
    for (const ei of allEnemyModelsInfo) {
      const edgeDist = dist(mpos, ei.position) - mbr - ei.base_radius_px;
      if (edgeDist <= engagementRangePx()) engagedEnemyUnitIds.add(ei.enemy_unit_id);
    }
  }

  // Taggable: within move + ER, not currently engaged.
  const taggableEnemyUnits = new Map<string, EnemyInfo[]>();
  for (const [euid, infos] of enemyUnitsInfo) {
    if (engagedEnemyUnitIds.has(euid)) continue;
    for (const model of aliveModels) {
      const mpos = getModelPosition(model);
      if (mpos === null) continue;
      const mbr = radiusOf(model);
      for (const ei of infos) {
        const edgeDist = dist(mpos, ei.position) - mbr - ei.base_radius_px;
        if (edgeDist <= consolidateRangePx + engagementRangePx()) {
          taggableEnemyUnits.set(euid, infos);
          break;
        }
      }
      if (taggableEnemyUnits.has(euid)) break;
    }
  }

  if (taggableEnemyUnits.size > 0) c.log(gdFormat('AIDecisionMaker: Consolidate %s found %d taggable enemy unit(s)', [unitId, taggableEnemyUnits.size]));

  const modelEntries: ConsolidateEntry[] = [];
  for (const model of aliveModels) {
    const mid = get(model, 'id', '') as string;
    const mpos = getModelPosition(model);
    if (mpos === null) continue;
    const mbr = radiusOf(model);

    let closestEnemyDistPx = Infinity;
    let closestEnemyPos: V | null = null;
    let closestEnemyRadius = 0.0;
    let closestEnemyUnitId = '';
    for (const ei of allEnemyModelsInfo) {
      const edgeDist = dist(mpos, ei.position) - mbr - ei.base_radius_px;
      if (edgeDist < closestEnemyDistPx) {
        closestEnemyDistPx = edgeDist;
        closestEnemyPos = ei.position;
        closestEnemyRadius = ei.base_radius_px;
        closestEnemyUnitId = ei.enemy_unit_id;
      }
    }

    const canTagNew = closestEnemyUnitId !== '' && taggableEnemyUnits.has(closestEnemyUnitId);

    let tagTargetPos: V | null = null;
    let tagTargetRadius = 0.0;
    let tagTargetDist = Infinity;
    if (taggableEnemyUnits.size > 0 && !canTagNew) {
      for (const infos of taggableEnemyUnits.values()) {
        for (const ei of infos) {
          const edgeDist = dist(mpos, ei.position) - mbr - ei.base_radius_px;
          if (edgeDist <= consolidateRangePx + engagementRangePx() && edgeDist < tagTargetDist) {
            tagTargetDist = edgeDist;
            tagTargetPos = ei.position;
            tagTargetRadius = ei.base_radius_px;
          }
        }
      }
    }

    modelEntries.push({
      model,
      id: mid,
      pos: mpos,
      base_radius_px: mbr,
      closest_enemy_dist_px: closestEnemyDistPx,
      closest_enemy_pos: closestEnemyPos,
      closest_enemy_radius: closestEnemyRadius,
      closest_enemy_unit_id: closestEnemyUnitId,
      can_tag_new: canTagNew,
      tag_target_pos: tagTargetPos,
      tag_target_radius: tagTargetRadius,
    });
  }

  // Tag-capable models first, then closest to an enemy first.
  stableSort(modelEntries, (a, b) => {
    if (a.can_tag_new && !b.can_tag_new) return true;
    if (b.can_tag_new && !a.can_tag_new) return false;
    return a.closest_enemy_dist_px < b.closest_enemy_dist_px;
  });

  // Claimed angular positions around each enemy (wrapping).
  const claimedAngles = new Map<string, number[]>();
  const claimed = (key: string): number[] => {
    let l = claimedAngles.get(key);
    if (l === undefined) {
      l = [];
      claimedAngles.set(key, l);
    }
    return l;
  };

  // GODOT DEFECT AI2-OVAL-CONSOLIDATE: the fixed solver also runs the engine's exact overlap test (oriented bases, walls).
  const exact = !godotDefect(c.engine, 'AI2-OVAL-CONSOLIDATE');
  const ownPos = new Map<string, V>(modelEntries.map((e) => [e.id, e.pos]));
  for (const entry of modelEntries) {
    const mid = entry.id;
    const startPos = entry.pos;
    const myRadius = entry.base_radius_px;
    const closestEnemyPos = entry.closest_enemy_pos;
    const closestEnemyRadius = entry.closest_enemy_radius;
    const closestEnemyDistPx = entry.closest_enemy_dist_px;
    const model = entry.model;
    const baseMm = gdFloat(get(model, 'base_mm', 32));
    const baseType = get(model, 'base_type', 'circular');
    const baseDimensions = get(model, 'base_dimensions', {});
    const hold = () => placedPositions.push(placedEntry(startPos, model));

    if (closestEnemyPos === null) {
      hold();
      continue;
    }

    if (closestEnemyDistPx <= BASE_CONTACT_THRESHOLD_PX) {
      c.log(gdFormat('AIDecisionMaker: Consolidate model %s already in base contact (dist=%.1fpx), holding', [mid, closestEnemyDistPx]));
      const d = sub(startPos, closestEnemyPos);
      claimed(angleKey(closestEnemyPos)).push(atan2f(d.y, d.x));
      hold();
      continue;
    }

    const targetEnemyPos = closestEnemyPos;
    const targetEnemyRadius = closestEnemyRadius;
    let isTagging = false;

    // Priority 1: the closest enemy belongs to an unengaged unit (tag it).
    if (entry.can_tag_new) {
      isTagging = true;
      c.log(`AIDecisionMaker: Consolidate model ${mid} targeting new enemy unit for tagging`);
    }
    // (A reachable taggable enemy that is not the closest changes nothing: Godot `pass`.)

    // Priority 2: wrap around the target (+ AI_B2B_GAP_PX for the strict engine overlap check).
    const b2bCenterDist = myRadius + targetEnemyRadius + AI_B2B_GAP_PX;
    const currentCenterDist = dist(startPos, targetEnemyPos);
    const canReachB2b = currentCenterDist - b2bCenterDist <= consolidateRangePx;

    let candidatePos: V | null = null;
    const collides = (p: V) => pileInPositionCollides(p, baseMm, friendlyObstacles, enemyObstacles, placedPositions, baseType, baseDimensions)
      || (exact && exactConsolidateCollides(c, snapshot, unitId, model, p, ownPos));

    if (canReachB2b) {
      // GODOT DEFECT (AI2-F2): "far side" is approach angle + PI measured from the
      // ENEMY, i.e. the side facing the consolidating model (the near side); the
      // direct approach angle tried last is the actual far side. Copied as-is.
      const approachDir = normalized(sub(targetEnemyPos, startPos));
      const ekey = angleKey(targetEnemyPos);
      const claimedHere = claimed(ekey);
      const baseAngle = atan2f(approachDir.y, approachDir.x);
      const wrapAngles = [
        baseAngle + Math.PI,
        baseAngle + Math.PI * 0.75,
        baseAngle - Math.PI * 0.75,
        baseAngle + Math.PI * 0.5,
        baseAngle - Math.PI * 0.5,
        baseAngle + Math.PI * 0.25,
        baseAngle - Math.PI * 0.25,
        baseAngle,
      ];
      for (const tryAngle of wrapAngles) {
        let angleTaken = false;
        const minAngularGap = (myRadius + 4.0) / b2bCenterDist;
        for (const cl of claimedHere) {
          if (Math.abs(angleDifference(tryAngle, cl)) < minAngularGap) {
            angleTaken = true;
            break;
          }
        }
        if (angleTaken) continue;

        let wrapPos = add(targetEnemyPos, mulS(vec(Math.cos(tryAngle), Math.sin(tryAngle)), b2bCenterDist));
        if (dist(startPos, wrapPos) > consolidateRangePx) continue;
        if (dist(wrapPos, closestEnemyPos) >= dist(startPos, closestEnemyPos)) continue;
        wrapPos = clampToBoard(wrapPos);
        if (!collides(wrapPos)) {
          candidatePos = wrapPos;
          claimedHere.push(tryAngle);
          if (tryAngle !== baseAngle) c.log(gdFormat('AIDecisionMaker: Consolidate model %s wrapping to far-side angle %.0f°', [mid, tryAngle * (180.0 / Math.PI)]));
          break;
        }
      }
    }

    // Priority 3: straight toward the closest enemy (as pile-in).
    if (candidatePos === null) {
      let direction = normalized(sub(targetEnemyPos, startPos));
      if (isZero(direction)) direction = vec(1, 0);
      const desiredMoveDistPx = currentCenterDist - b2bCenterDist;
      const actualMoveDistPx = clampf(desiredMoveDistPx, 0.0, consolidateRangePx);
      if (actualMoveDistPx < 1.0) {
        hold();
        continue;
      }
      candidatePos = clampToBoard(add(startPos, mulS(direction, actualMoveDistPx)));
      if (collides(candidatePos)) {
        const alt = ringSearch(candidatePos, startPos, myRadius, consolidateRangePx, closestEnemyPos, collides);
        if (alt === null) {
          c.log(`AIDecisionMaker: Consolidate model ${mid} collision — holding position`);
          hold();
          continue;
        }
        candidatePos = alt;
      }
    }

    if (dist(candidatePos, closestEnemyPos) >= dist(startPos, closestEnemyPos)) {
      c.log(`AIDecisionMaker: Consolidate model ${mid} would not end closer to enemy, skipping`);
      hold();
      continue;
    }

    const modelIndex = findModelIndexInUnit(unit, mid);
    if (modelIndex === -1) {
      c.log(`AIDecisionMaker: Consolidate model ${mid} index not found, skipping`);
      hold();
      continue;
    }

    const moveInches = dist(startPos, candidatePos) / PIXELS_PER_INCH;
    const tagLabel = isTagging ? ' (tagging new unit)' : '';
    c.log(gdFormat('AIDecisionMaker: Consolidate model %s (idx %d) moves %.1f"%s toward enemy', [mid, modelIndex, moveInches, tagLabel]));

    movements[str(modelIndex)] = candidatePos;
    placedPositions.push(placedEntry(candidatePos, model));
    ownPos.set(mid, candidatePos);
  }

  return movements;
}

/**
 * _compute_consolidate_movements_objective: every model up to 3" toward the
 * selected objective (`targetObjPos`; null = the marker nearest the unit centroid).
 */
export function computeConsolidateMovementsObjective(c: FightAiContext, snapshot: Dict, unitId: string, unit: Dict, _player: number,
  extraFriendlyObstacles: readonly Obstacle[] = [], targetObjPos: V | null = null): Movements {
  void _player;
  const movements: Movements = {};
  const aliveModels = getAliveModelsWithPositions(unit);
  if (aliveModels.length === 0) return movements;

  const objectives = getObjectives(snapshot);
  if (objectives.length === 0) {
    c.log(`AIDecisionMaker: Consolidate (objective) for ${unitId} — no objectives found`);
    return movements;
  }

  const deployedModels: Obstacle[] = [...getDeployedModelsExcludingUnit(snapshot, unitId), ...extraFriendlyObstacles];
  const consolidateRangePx = fightMoveCapPx(c, unitId);
  const placedPositions: Obstacle[] = [];

  if (targetObjPos === null) {
    const centroid = getUnitCentroid(unit);
    targetObjPos = centroid === null ? null : nearestObjectivePos(centroid, objectives);
  }
  if (targetObjPos === null) return movements;
  const target = targetObjPos;

  const modelEntries: { model: Dict; id: string; pos: V; dist_to_obj: number }[] = [];
  for (const model of aliveModels) {
    const mid = get(model, 'id', '') as string;
    const mpos = getModelPosition(model);
    if (mpos === null) continue;
    modelEntries.push({ model, id: mid, pos: mpos, dist_to_obj: dist(mpos, target) });
  }

  // Closest to the objective first.
  stableSort(modelEntries, (a, b) => a.dist_to_obj < b.dist_to_obj);
  // GODOT DEFECT AI2-OVAL-CONSOLIDATE: the fixed solver also runs the engine's exact overlap test (oriented bases, walls).
  const exact = !godotDefect(c.engine, 'AI2-OVAL-CONSOLIDATE');
  const ownPos = new Map<string, V>(modelEntries.map((e) => [e.id, e.pos]));

  for (const entry of modelEntries) {
    const mid = entry.id;
    const startPos = entry.pos;
    const model = entry.model;
    const baseMm = gdFloat(get(model, 'base_mm', 32));
    const baseType = get(model, 'base_type', 'circular');
    const baseDimensions = get(model, 'base_dimensions', {});
    const myRadius = modelBoundingRadiusPx(baseMm, baseType, baseDimensions);
    const hold = () => placedPositions.push(placedEntry(startPos, model));

    const direction = normalized(sub(target, startPos));
    if (isZero(direction)) {
      hold();
      continue;
    }

    const distToTarget = dist(startPos, target);
    const desiredMovePx = minf(distToTarget, consolidateRangePx);
    if (desiredMovePx < 1.0) {
      hold();
      continue;
    }

    let candidatePos = clampToBoard(add(startPos, mulS(direction, desiredMovePx)));

    const allObstacles: Obstacle[] = [...deployedModels, ...placedPositions];
    const collides = (p: V) => positionCollidesWithDeployed(p, baseMm, allObstacles, 2.0, baseType, baseDimensions)
      || (exact && exactConsolidateCollides(c, snapshot, unitId, model, p, ownPos));
    if (collides(candidatePos)) {
      const alt = ringSearch(candidatePos, startPos, myRadius, consolidateRangePx, target, collides);
      if (alt === null) {
        c.log(`AIDecisionMaker: Consolidate model ${mid} collision — holding position`);
        hold();
        continue;
      }
      candidatePos = alt;
    }

    if (dist(candidatePos, target) >= dist(startPos, target)) {
      c.log(`AIDecisionMaker: Consolidate model ${mid} would not end closer to objective, skipping`);
      hold();
      continue;
    }

    const modelIndex = findModelIndexInUnit(unit, mid);
    if (modelIndex === -1) {
      c.log(`AIDecisionMaker: Consolidate model ${mid} index not found, skipping`);
      hold();
      continue;
    }

    const moveInches = dist(startPos, candidatePos) / PIXELS_PER_INCH;
    c.log(gdFormat('AIDecisionMaker: Consolidate model %s (idx %d) moves %.1f" toward objective', [mid, modelIndex, moveInches]));

    movements[str(modelIndex)] = candidatePos;
    placedPositions.push(placedEntry(candidatePos, model));
    ownPos.set(mid, candidatePos);
  }

  return movements;
}
