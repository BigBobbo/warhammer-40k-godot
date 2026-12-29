// Engaged units in the Movement phase: hold vs fall back (AIDecisionMaker.gd
// :12021-12702): _decide_engaged_unit, the fall-back destination search
// (MOV-6: _compute_fall_back_destinations, _get_engaging_enemy_centroid,
// _pick_fall_back_target, _build_fall_back_directions, _try_fall_back_positions,
// _resolve_fall_back_position) and the T7-27 survival assessment
// (_get_engaging_enemy_units, _estimate_incoming_melee_damage,
// _estimate_unit_remaining_wounds, _assess_engaged_unit_survival).
//
// Also here (outside the slice, used by it): _get_alive_models_with_positions
// (:24462) as getAliveModelsWithPositions, and rotatedF32 (Vector2.rotated with
// real_t = float: sinf/cosf, emulated as fround(Math.sin(fround(a))) — glibc
// sinf/cosf are not guaranteed correctly rounded, so this may differ in the last
// bit on rare inputs; not seen in a replay yet).
// 11th edition only (GameConstants.edition >= 11 branches taken).

import { add, dist, divS, dot, f, gdFormat, lengthSq, mulS, normalized, str, sub, vec, veq, type V } from '@w40k/engine/compat';
import { engagementRangeInches } from '@w40k/engine/geometry';
import type { AiContext } from '../context.ts';
import { gdFloat, gdInt, get, isEmpty, truthy, type Dict } from '../gd.ts';
import { getParam } from '../params.ts';
import { addThinkingStep } from '../records.ts';
import { AI_CONSTS } from '../params.defaults.ts';
import { canFallBackAndCharge, canFallBackAndShoot } from '../eval/abilities.ts';
import { estimateMeleeDamage, getAliveModels, getModelPosition, getUnitCentroid, type DamageCtx } from '../eval/damage.ts';
import {
  getOcAtPosition,
  heldDupMm,
  heldDupObjectiveAt,
  objectiveIdAt,
  unitHasModelInControlRange,
  unitOcAtPosition,
  unitOnObjective,
} from '../eval/objectives.ts';
import { applyArmyArchetypeToStrategy, getArmyStrategyModifiers, getRoundStrategyModifiers } from '../eval/strategy.ts';
import { dn, getUnitsForPlayer, modelMovementRadiusPx, positionCollidesWithDeployed, posOf, type Obstacle } from '../util.ts';
import { getDeployedModelsExcludingUnit } from './scout.ts';
import { edgeMarginPx } from '../move/collision.ts';
import { canMoveThrough11eAdapter, estimateMoveTerrainPenalty, isPositionNearEnemy, pathBlockedByTerrain } from '../move/compute.ts';
import { godotDefect } from '@w40k/engine/engine';
import { o6MovesThroughModels, pathCrossesMonsterVehicleBases, unitHasFly } from '@w40k/engine/phases/movement';

const PIXELS_PER_INCH = AI_CONSTS.PIXELS_PER_INCH.value as number;
const BOARD_WIDTH_PX = AI_CONSTS.BOARD_WIDTH_PX.value as number;
const BOARD_HEIGHT_PX = AI_CONSTS.BOARD_HEIGHT_PX.value as number;

/** _engagement_range_px (11e: 2"). */
export const engagementRangePx = (): number => engagementRangeInches(11) * PIXELS_PER_INCH;

/** Godot deg_to_rad(double): p_y * (Math_PI / 180.0). */
export const degToRad = (d: number): number => d * (Math.PI / 180.0);

/** Vector2.rotated(p_by) with real_t = float: sinf/cosf of the float angle, float arithmetic. */
export function rotatedF32(v: V, angle: number): V {
  const a = f(angle);
  const s = f(Math.sin(a));
  const co = f(Math.cos(a));
  return { x: f(f(v.x * co) - f(v.y * s)), y: f(f(v.x * s) + f(v.y * co)) };
}

/** _get_alive_models_with_positions */
export function getAliveModelsWithPositions(_c: AiContext, unit: Dict): Dict[] {
  return (get(unit, 'models', []) as Dict[]).filter((m) => truthy(get(m, 'alive', true)) && get(m, 'position', null) !== null);
}

/** DamageCtx for the damage estimators (engine effect env = the live state). */
export function damageCtxOf(c: AiContext): DamageCtx {
  return { mem: c.mem, abilityEffects: c.abilityEffects, effectEnv: { ctx: c.engine, state: c.gameState.state } as DamageCtx['effectEnv'] };
}

const statsOf = (unit: Dict): Dict => get(get(unit, 'meta', {}), 'stats', {}) as Dict;

/** _decide_engaged_unit */
export function decideEngagedUnit(c: AiContext, unit: Dict, unitId: string, unitName: string, moveTypes: readonly string[], objectives: readonly V[],
  enemies: Dict, snapshot: Dict, player: number): Dict {
  const centroid = getUnitCentroid(unit);
  if (centroid === null) {
    if (moveTypes.includes('REMAIN_STATIONARY')) return { type: 'REMAIN_STATIONARY', actor_unit_id: unitId, _ai_description: `${unitName} remains stationary (no position)` };
    return {};
  }

  // T7-27: survival before the hold / fall-back decision
  const survival = assessEngagedUnitSurvival(c, unit, unitId, unitName, enemies);

  let onObjective = false;
  let objIdHeld = '';
  for (const objPos of objectives) {
    if (unitHasModelInControlRange(c, unit, objPos)) {
      onObjective = true;
      const objData = get(get(snapshot, 'board', {}), 'objectives', []) as Dict[];
      for (const od of objData) {
        const op = get(od, 'position', null);
        if (op !== null) {
          const opv = posOf(op)!;
          if (dist(opv, objPos) < 10.0) objIdHeld = get(od, 'id', '') as string;
        }
      }
      break;
    }
  }
  // OBJ-AREA-HOLD
  const oahOn = getParam(c.mem, 'FIX_OBJ_AREA_HOLD') >= 0.5;
  let oahPos: V | null = null;
  const oahOldOn = onObjective;
  if (oahOn) {
    for (const objPos of objectives) {
      if (unitOnObjective(c, unit, objPos, snapshot)) {
        oahPos = objPos;
        break;
      }
    }
    const oahOnObj = oahPos !== null;
    if (oahOnObj !== onObjective) {
      c.log(`AIDecisionMaker: [FIX_OBJ_AREA_HOLD] ${unitName} engaged_on_objective old=${str(onObjective)} new=${str(oahOnObj)}`);
    }
    onObjective = oahOnObj;
    if (onObjective) objIdHeld = objectiveIdAt(snapshot, oahPos!);
  }

  let unitOc = gdInt(get(statsOf(unit), 'objective_control', 1));
  const friendlyUnits = getUnitsForPlayer(snapshot, player);

  // AI-GAP-4
  const allUnits = get(snapshot, 'units', {}) as { [id: string]: Dict };
  const fbAndCharge = canFallBackAndCharge(c.abilityEffects, unitId, unit, allUnits);
  const fbAndShoot = canFallBackAndShoot(c.abilityEffects, unitId, unit, allUnits);

  // T7-43 / T7-41 (computed for parity: Godot reads strategy modifiers here, which caches the archetype)
  const engagedRound = get(get(snapshot, 'meta', {}), 'battle_round', get(snapshot, 'battle_round', 1)) as number;
  applyArmyArchetypeToStrategy(getRoundStrategyModifiers(c, engagedRound), getArmyStrategyModifiers(c, snapshot, player));

  if (onObjective) {
    let friendlyOcHere = getOcAtPosition(c, centroid, friendlyUnits, player, true);
    let enemyOcHere = getOcAtPosition(c, centroid, enemies, player, false);
    // 14.02: this unit's in-range models' OC
    unitOc = unitOcAtPosition(c, centroid, unitId, unit, friendlyUnits);
    if (oahOn) {
      const oahMm = heldDupMm(c);
      const oahOd: Dict = oahMm ? heldDupObjectiveAt(snapshot, oahPos!) : {};
      const oahF = getOcAtPosition(c, oahPos!, friendlyUnits, player, true, oahOd, oahMm);
      const oahE = getOcAtPosition(c, oahPos!, enemies, player, false, oahOd, oahMm);
      const oahU = unitOcAtPosition(c, oahPos!, unitId, unit, friendlyUnits, oahOd, oahMm);
      if (oahOldOn && (oahF !== friendlyOcHere || oahE !== enemyOcHere || oahU !== unitOc)) {
        c.log(gdFormat('AIDecisionMaker: [FIX_OBJ_AREA_HOLD] %s engaged_oc %s old=ours %d, theirs %d, own %d new=ours %d, theirs %d, own %d', [
          unitName, objIdHeld, friendlyOcHere, enemyOcHere, unitOc, oahF, oahE, oahU]));
      }
      friendlyOcHere = oahF;
      enemyOcHere = oahE;
      unitOc = oahU;
    }

    // T7-43: rounds 4-5 bias toward holding
    if (engagedRound >= 4 && friendlyOcHere >= enemyOcHere && moveTypes.includes('REMAIN_STATIONARY')) {
      if (!fbAndCharge) {
        c.log(gdFormat('AIDecisionMaker: [STRATEGY] Round %d — %s holds %s (late-game objective priority, OC %d vs %d)', [
          engagedRound, unitName, objIdHeld, friendlyOcHere, enemyOcHere]));
        return {
          type: 'REMAIN_STATIONARY',
          actor_unit_id: unitId,
          _ai_description: gdFormat('%s holds %s (late-game priority, OC %d vs %d)', [unitName, objIdHeld, friendlyOcHere, enemyOcHere]),
        };
      }
    }

    if (friendlyOcHere >= enemyOcHere && moveTypes.includes('REMAIN_STATIONARY')) {
      if (fbAndCharge) {
        c.log(gdFormat('AIDecisionMaker: %s engaged on %s, winning OC (%d vs %d) but has Fall Back and Charge — may fall back to re-engage', [unitName, objIdHeld, friendlyOcHere, enemyOcHere]));
      } else if (survival.is_lethal && moveTypes.includes('BEGIN_FALL_BACK')) {
        const ocWithoutUs = friendlyOcHere - unitOc;
        if (ocWithoutUs >= enemyOcHere) {
          c.log(gdFormat('AIDecisionMaker: T7-27 %s engaged on %s, winning OC (%d vs %d) but survival is LETHAL (%.1f dmg vs %.1f wounds) — falling back (others can hold)', [
            unitName, objIdHeld, friendlyOcHere, enemyOcHere, survival.expected_damage, survival.remaining_wounds]));
        } else {
          c.log(gdFormat('AIDecisionMaker: T7-27 %s engaged on %s, survival is LETHAL but must hold (no other holders, OC %d vs %d)', [
            unitName, objIdHeld, friendlyOcHere, enemyOcHere]));
          return {
            type: 'REMAIN_STATIONARY',
            actor_unit_id: unitId,
            _ai_description: gdFormat('%s holds %s despite lethal threat (OC %d vs %d, expected dmg %.1f/%.1f wounds)', [unitName, objIdHeld, friendlyOcHere, enemyOcHere, survival.expected_damage, survival.remaining_wounds]),
          };
        }
      } else {
        c.log(gdFormat('AIDecisionMaker: %s engaged on %s but winning OC war (%d vs %d), holding', [unitName, objIdHeld, friendlyOcHere, enemyOcHere]));
        return {
          type: 'REMAIN_STATIONARY',
          actor_unit_id: unitId,
          _ai_description: gdFormat('%s holds %s while engaged (OC %d vs %d)', [unitName, objIdHeld, friendlyOcHere, enemyOcHere]),
        };
      }
    }

    const ocWithoutUs = friendlyOcHere - unitOc;
    if (ocWithoutUs <= 0 && moveTypes.includes('REMAIN_STATIONARY')) {
      if (fbAndCharge) {
        c.log(`AIDecisionMaker: ${unitName} engaged on ${objIdHeld}, only holder but has Fall Back and Charge — will fall back to re-engage`);
      } else {
        if (survival.is_lethal) {
          c.log(gdFormat('AIDecisionMaker: T7-27 %s engaged on %s, only holder (OC %d) but survival is LETHAL (%.1f dmg vs %.1f wounds) — staying anyway to deny objective', [
            unitName, objIdHeld, unitOc, survival.expected_damage, survival.remaining_wounds]));
        } else {
          c.log(gdFormat('AIDecisionMaker: %s engaged on %s, only holder (OC %d), staying', [unitName, objIdHeld, unitOc]));
        }
        return {
          type: 'REMAIN_STATIONARY',
          actor_unit_id: unitId,
          _ai_description: gdFormat('%s stays on %s (only holder, OC: %d)', [unitName, objIdHeld, unitOc]),
        };
      }
    }
  }

  // AI-GAP-4
  const hasFbAbility = fbAndCharge || fbAndShoot;
  if (hasFbAbility) {
    const abilityText: string[] = [];
    if (fbAndCharge) abilityText.push('charge');
    if (fbAndShoot) abilityText.push('shoot');
    c.log(`AIDecisionMaker: ${unitName} has Fall Back and ${abilityText.join(' + ')} — fall back is more attractive`);
  }

  if (moveTypes.includes('BEGIN_FALL_BACK')) {
    let baseReason = !onObjective ? 'not on objective' : 'losing OC war';
    if (survival.is_lethal) baseReason = gdFormat('%s, survival LETHAL (%.1f dmg vs %.1f wounds)', [baseReason, survival.expected_damage, survival.remaining_wounds]);
    else if (survival.is_severe) baseReason = gdFormat('%s, survival SEVERE (%.1f dmg vs %.1f wounds)', [baseReason, survival.expected_damage, survival.remaining_wounds]);
    let reason = baseReason;
    if (fbAndCharge) reason = `${baseReason}, can charge back (Fall Back and Charge)`;
    else if (fbAndShoot) reason = `${baseReason}, can still shoot (Fall Back and Shoot)`;

    const fallBackDestinations = computeFallBackDestinations(c, unit, unitId, snapshot, enemies, objectives, player);
    if (!isEmpty(fallBackDestinations)) {
      c.log(gdFormat('AIDecisionMaker: %s falling back with %d model destinations (%s)', [unitName, Object.keys(fallBackDestinations).length, reason]));
      // 11e 09.07 fall-back modes
      if (truthy(get(get(unit, 'flags', {}), 'battle_shocked', false))) {
        const fbAlive = getAliveModels(unit).length;
        addThinkingStep(c.mem, gdFormat('%s is Battle-shocked — Desperate Escape is mandatory: ~%.1f of %d models at risk (hazard on 1-2)', [unitName, fbAlive / 3.0, fbAlive]));
      } else {
        addThinkingStep(c.mem, `${unitName} falls back via Ordered Retreat — ${reason}`);
      }
      return {
        type: 'BEGIN_FALL_BACK',
        actor_unit_id: unitId,
        _ai_model_destinations: fallBackDestinations,
        _ai_description: `${unitName} falls back (${reason})`,
      };
    }
    c.log(`AIDecisionMaker: ${unitName} cannot find valid fall-back positions, remaining stationary`);
    if (moveTypes.includes('REMAIN_STATIONARY')) {
      return { type: 'REMAIN_STATIONARY', actor_unit_id: unitId, _ai_description: `${unitName} remains stationary (no valid fall-back path)` };
    }
  }

  if (moveTypes.includes('REMAIN_STATIONARY')) {
    return { type: 'REMAIN_STATIONARY', actor_unit_id: unitId, _ai_description: `${unitName} remains stationary (engaged, no fall back option)` };
  }
  return {};
}

// ============================================================ MOV-6 fall-back positioning

/** _compute_fall_back_destinations: model_id -> [x, y] (insertion order = alive model order), {} if none. */
export function computeFallBackDestinations(c: AiContext, unit: Dict, unitId: string, snapshot: Dict, enemies: Dict, objectives: readonly V[], player: number): Dict {
  const aliveModels = getAliveModelsWithPositions(c, unit);
  if (aliveModels.length === 0) return {};
  const moveInches = gdFloat(get(statsOf(unit), 'move', 6));
  const movePx = moveInches * PIXELS_PER_INCH;
  const centroid = getUnitCentroid(unit);
  if (centroid === null) return {};

  const engagingEnemyCentroid = getEngagingEnemyCentroid(c, unit, unitId, enemies);
  const retreatTarget = pickFallBackTarget(c, centroid, engagingEnemyCentroid, objectives, enemies, player, snapshot, dn(unit, unitId));

  let retreatDirection: V;
  if (retreatTarget !== null) {
    retreatDirection = normalized(sub(retreatTarget, centroid));
  } else if (engagingEnemyCentroid !== null) {
    retreatDirection = normalized(sub(centroid, engagingEnemyCentroid));
  } else {
    retreatDirection = player === 1 ? vec(0, -1) : vec(0, 1);
  }

  if (lengthSq(retreatDirection) < 0.01) {
    if (engagingEnemyCentroid !== null) retreatDirection = normalized(sub(centroid, engagingEnemyCentroid));
    else retreatDirection = player === 1 ? vec(0, -1) : vec(0, 1);
    c.log(gdFormat('AIDecisionMaker: Retreat target at unit position, using away-from-enemy direction (%.2f, %.2f)', [retreatDirection.x, retreatDirection.y]));
  }

  const deployedModels = getDeployedModelsExcludingUnit(snapshot, unitId);
  const firstModel: Dict = aliveModels.length > 0 ? aliveModels[0] : {};
  const baseMm = get(firstModel, 'base_mm', 32);
  const baseType = get(firstModel, 'base_type', 'circular');
  const baseDimensions = get(firstModel, 'base_dimensions', {});

  const originalPositions = new Map<string, V | null>();
  for (const model of aliveModels) {
    const mid = get(model, 'id', '') as string;
    if (mid !== '') originalPositions.set(mid, getModelPosition(model));
  }

  const terrainFeatures = get(get(snapshot, 'board', {}), 'terrain_features', []) as unknown[];
  const unitKeywords = get(get(unit, 'meta', {}), 'keywords', []) as unknown[];

  // GODOT DEFECT AI3-FALLBACK-GATES (copied): the fall-back planner checks paths with the legacy polygon rule
  // and the cap with the straight-line distance only, and never checks the unit's coherency, so the engine
  // refuses a stage through dense terrain (13.06), a climb over the cap, or the confirm (coherency, 05.03).
  // Fixed: a candidate the engine would refuse is skipped (next fraction / direction).
  const gates = !godotDefect(c.engine, 'AI3-FALLBACK-GATES');
  const directionsToTry = buildFallBackDirections(c, retreatDirection);
  for (const direction of directionsToTry) {
    for (const fraction of [1.0, 0.75, 0.5, 0.25]) {
      const moveVector = mulS(mulS(direction, movePx), fraction);
      const destinations = tryFallBackPositions(c, aliveModels, moveVector, enemies, unit, deployedModels, gdInt(gdFloat(baseMm)), str(baseType), baseDimensions as Dict,
        originalPositions, movePx, terrainFeatures, unitKeywords);
      if (gates && !isEmpty(destinations)) {
        const why = fallBackGateFailure(c, unit, aliveModels, destinations, moveInches, unitKeywords, deployedModels);
        if (why !== '') {
          c.log(gdFormat('AIDecisionMaker: [AI3-FALLBACK-GATES] %s fall back (%.1f, %.1f) x%.2f rejected: %s', [unitId, direction.x, direction.y, fraction, why]));
          continue;
        }
      }
      if (!isEmpty(destinations)) {
        if (fraction < 1.0) c.log(gdFormat('AIDecisionMaker: Fall-back using %.0f%% move in direction (%.1f, %.1f)', [fraction * 100, direction.x, direction.y]));
        return destinations;
      }
    }
  }
  c.log(`AIDecisionMaker: Could not find valid fall-back destinations for ${unitId}`);
  return {};
}

/**
 * AI3-FALLBACK-GATES (fixed profile): why the engine would refuse these fall-back destinations, "" when it
 * would accept them: the 13.06 dense-terrain gate on each model's own base, the per-model cap with the
 * engine's terrain cost (MovementPhase._get_movement_terrain_penalty), no path across a MONSTER / VEHICLE base
 * (MovementPhase._path_crosses_monster_vehicle_bases), no model landing on another unit's model (`others`) or on a mate,
 * moved or not staged yet, and the unit's coherency at confirm. The overlaps are of the real base shapes at the staged
 * rotation 0.0: the candidate search above takes an oval base for a circle of its mean radius (ironhands-vs-wolves fixed
 * sweep, seed 6: a Captain on Bike whose long axis lay over a Thunderwolf).
 */
export function fallBackGateFailure(c: AiContext, unit: Dict, aliveModels: readonly Dict[], destinations: Dict, moveInches: number, unitKeywords: readonly unknown[],
  others: readonly Obstacle[] = []): string {
  const extra: string[] = truthy(get(get(unit, 'flags', {}), 'ork11e_mobile', false)) ? ['MOBILE'] : [];
  const unitId = str(get(unit, 'id', ''));
  const crossesMv = unitId !== '' && !unitHasFly(c.gameState.state, unitId) && !o6MovesThroughModels(c.engine, c.gameState.state, unitId, { mode: 'FALL_BACK' });
  const finalModels: Dict[] = [];
  for (const model of get(unit, 'models', []) as Dict[]) {
    if (!get(model, 'alive', true)) continue;
    const mid = str(get(model, 'id', ''));
    const dp = destinations[mid] as number[] | undefined;
    finalModels.push(dp === undefined ? model : { ...model, position: { x: dp[0], y: dp[1] } });
  }
  for (const model of aliveModels) {
    const mid = str(get(model, 'id', ''));
    const dp = destinations[mid] as number[] | undefined;
    const from = getModelPosition(model);
    if (dp === undefined || from === null) continue;
    const to = vec(dp[0], dp[1]);
    const shape = { position: from, base_mm: get(model, 'base_mm', 32), base_type: get(model, 'base_type', 'circular'), base_dimensions: get(model, 'base_dimensions', {}), rotation: get(model, 'rotation', 0.0) };
    const trav = canMoveThrough11eAdapter(c, unitKeywords, from, to, extra, shape);
    if (!trav.allowed) return `${mid} dense terrain ${trav.blockers.join(', ')}`;
    const total = dist(from, to) / PIXELS_PER_INCH + estimateMoveTerrainPenalty(c, from, to, unitKeywords, unit);
    if (total > moveInches + 0.02) return gdFormat('%s %.2f" > %.1f" with terrain', [mid, total, moveInches]);
    // the 10e/11e errata the phase applies in every mode (validateStageModelMove): no path across a MONSTER / VEHICLE
    // base, friendly or enemy, unless the unit can FLY or move through models (ironhands-vs-wolves fixed sweep:
    // Wulfen with Storm Shields / Eradicators falling back across a Dreadnought or a Storm Speeder)
    if (crossesMv && pathCrossesMonsterVehicleBases(c.engine, c.gameState.state, from, to, unitId, shape)) return `${mid} crosses a MONSTER / VEHICLE base`;
  }
  // The driver stages in destination order, and the engine checks each stage against the mates still at
  // their start (MovementPhase._position_overlaps_other_models): a model may not land on a mate not yet moved.
  const order = Object.keys(destinations);
  for (let i = 0; i < order.length; i++) {
    const mi = aliveModels.find((m) => str(get(m, 'id', '')) === order[i]);
    const dp = destinations[order[i]] as number[];
    if (mi === undefined) continue;
    const at = vec(dp[0], dp[1]);
    const other = others.find((o) => c.measurement.shapesOverlap(at, mi, 0.0, o.position, { ...o }, gdFloat(get({ ...o }, 'rotation', 0.0))));
    if (other !== undefined) return `${order[i]} lands on ${str(get({ ...other }, 'unit_id', ''))}`;
    for (const mj of aliveModels) {
      const jid = str(get(mj, 'id', ''));
      const j = order.indexOf(jid);
      if (j === i) continue;
      if (j >= 0 && j < i) {
        const pd = destinations[jid] as number[];
        if (c.measurement.shapesOverlap(at, mi, 0.0, vec(pd[0], pd[1]), mj, 0.0)) return `${order[i]} lands on ${jid}`;
        continue;
      }
      const pj = getModelPosition(mj);
      if (pj !== null && c.measurement.shapesOverlap(vec(dp[0], dp[1]), mi, 0.0, pj, mj, gdFloat(get(mj, 'rotation', 0.0)))) return `${order[i]} lands on ${jid} before it moves`;
    }
  }
  if (finalModels.length > 1 && !c.measurement.checkUnitCoherency(finalModels).coherent) return 'coherency';
  return '';
}

function firstBaseRadiusPx(unit: Dict): number {
  const own = get(unit, 'models', []) as Dict[];
  const ownBaseMm = own.length > 0 ? get(own[0], 'base_mm', 32) : 32;
  return (gdFloat(ownBaseMm) / 2.0) * (PIXELS_PER_INCH / 25.4);
}

/** _get_engaging_enemy_centroid: mean of the enemy models within ER of any of our models, null when none. */
export function getEngagingEnemyCentroid(c: AiContext, unit: Dict, _unitId: string, enemies: Dict): V | null {
  const engaging: V[] = [];
  const aliveModels = getAliveModelsWithPositions(c, unit);
  const ownRadiusPx = firstBaseRadiusPx(unit);
  for (const enemyId of Object.keys(enemies)) {
    const enemy = enemies[enemyId] as Dict;
    for (const em of get(enemy, 'models', []) as Dict[]) {
      if (!truthy(get(em, 'alive', true))) continue;
      const enemyPos = getModelPosition(em);
      if (enemyPos === null) continue;
      const enemyRadiusPx = (gdFloat(get(em, 'base_mm', 32)) / 2.0) * (PIXELS_PER_INCH / 25.4);
      const erThreshold = ownRadiusPx + enemyRadiusPx + engagementRangePx();
      for (const own of aliveModels) {
        const ownPos = getModelPosition(own);
        if (ownPos === null) continue;
        if (dist(ownPos, enemyPos) < erThreshold) {
          engaging.push(enemyPos);
          break;
        }
      }
    }
  }
  if (engaging.length === 0) return null;
  let sum: V = { x: 0, y: 0 };
  for (const p of engaging) sum = add(sum, p);
  return divS(sum, engaging.length);
}

// ============================================================ T7-27 survival

/** _get_engaging_enemy_units: [{enemy_id, enemy_unit}] with a model in ER of ours. */
export function getEngagingEnemyUnits(c: AiContext, unit: Dict, _unitId: string, enemies: Dict): { enemy_id: string; enemy_unit: Dict }[] {
  const engaging: { enemy_id: string; enemy_unit: Dict }[] = [];
  const aliveModels = getAliveModelsWithPositions(c, unit);
  const ownRadiusPx = firstBaseRadiusPx(unit);
  for (const enemyId of Object.keys(enemies)) {
    const enemy = enemies[enemyId] as Dict;
    let isEngaging = false;
    for (const em of get(enemy, 'models', []) as Dict[]) {
      if (isEngaging) break;
      if (!truthy(get(em, 'alive', true))) continue;
      const enemyPos = getModelPosition(em);
      if (enemyPos === null) continue;
      const enemyRadiusPx = (gdFloat(get(em, 'base_mm', 32)) / 2.0) * (PIXELS_PER_INCH / 25.4);
      const erThreshold = ownRadiusPx + enemyRadiusPx + engagementRangePx();
      for (const own of aliveModels) {
        const ownPos = getModelPosition(own);
        if (ownPos === null) continue;
        if (dist(ownPos, enemyPos) < erThreshold) {
          isEngaging = true;
          break;
        }
      }
    }
    if (isEngaging) engaging.push({ enemy_id: enemyId, enemy_unit: enemy });
  }
  return engaging;
}

/** _estimate_incoming_melee_damage */
export function estimateIncomingMeleeDamage(c: AiContext, unit: Dict, enemies: Dict, unitId: string): number {
  const engaging = getEngagingEnemyUnits(c, unit, unitId, enemies);
  const dctx = damageCtxOf(c);
  let total = 0.0;
  for (const entry of engaging) total += estimateMeleeDamage(dctx, entry.enemy_unit, unit);
  return total;
}

/** _estimate_unit_remaining_wounds */
export function estimateUnitRemainingWounds(_c: AiContext, unit: Dict): number {
  let total = 0.0;
  const wpm = gdInt(get(statsOf(unit), 'wounds', 1));
  for (const m of get(unit, 'models', []) as Dict[]) {
    if (truthy(get(m, 'alive', true))) total += gdFloat(get(m, 'current_wounds', get(m, 'wounds', wpm)));
  }
  return total;
}

export interface SurvivalAssessment {
  expected_damage: number;
  remaining_wounds: number;
  damage_ratio: number;
  is_lethal: boolean;
  is_severe: boolean;
  engaging_enemy_ids: string[];
  recommendation: string;
}

/** _assess_engaged_unit_survival */
export function assessEngagedUnitSurvival(c: AiContext, unit: Dict, unitId: string, unitName: string, enemies: Dict): SurvivalAssessment {
  const remainingWounds = estimateUnitRemainingWounds(c, unit);
  if (remainingWounds <= 0.0) {
    return { expected_damage: 0.0, remaining_wounds: 0.0, damage_ratio: 0.0, is_lethal: false, is_severe: false, engaging_enemy_ids: [], recommendation: 'neutral' };
  }
  const expectedDamage = estimateIncomingMeleeDamage(c, unit, enemies, unitId);
  const damageRatio = expectedDamage / remainingWounds;
  const isLethal = damageRatio >= getParam(c.mem, 'SURVIVAL_LETHAL_THRESHOLD');
  const isSevere = damageRatio >= getParam(c.mem, 'SURVIVAL_SEVERE_THRESHOLD');
  const engagingIds = getEngagingEnemyUnits(c, unit, unitId, enemies).map((e) => e.enemy_id);
  let recommendation = 'neutral';
  if (isLethal) recommendation = 'fall_back';
  else if (isSevere) recommendation = 'fall_back';
  else if (damageRatio < 0.25) recommendation = 'hold';
  c.log(gdFormat('AIDecisionMaker: T7-27 Survival assessment for %s: expected_damage=%.1f, remaining_wounds=%.1f, ratio=%.2f, recommendation=%s (engaging: %s)', [
    unitName, expectedDamage, remainingWounds, damageRatio, recommendation, str(engagingIds)]));
  return { expected_damage: expectedDamage, remaining_wounds: remainingWounds, damage_ratio: damageRatio, is_lethal: isLethal, is_severe: isSevere, engaging_enemy_ids: engagingIds, recommendation };
}

/** _pick_fall_back_target: nearest friendly-held / open objective away from the engaging enemy, null when none. */
export function pickFallBackTarget(c: AiContext, centroid: V, enemyCentroid: V | null, objectives: readonly V[], enemies: Dict, player: number,
  snapshot: Dict, unitName = ''): V | null {
  const friendlyUnits = getUnitsForPlayer(snapshot, player);
  let bestTarget: V | null = null;
  let bestScore = -Infinity;
  const oahOn = getParam(c.mem, 'FIX_OBJ_AREA_HOLD') >= 0.5;
  const oahMm = oahOn ? heldDupMm(c) : false;
  let awayFromEnemy: V = { x: 0, y: 0 };
  if (enemyCentroid !== null) awayFromEnemy = normalized(sub(centroid, enemyCentroid));

  for (const objPos of objectives) {
    const distToObj = dist(centroid, objPos);
    if (distToObj < engagementRangePx()) continue;
    if (enemyCentroid !== null) {
      const enemyDistToObj = dist(enemyCentroid, objPos);
      if (enemyDistToObj < distToObj * 0.7) continue;
    }
    let score = -distToObj;
    if (!veq(awayFromEnemy, { x: 0, y: 0 }) && distToObj > 0.01) {
      const dirToObj = normalized(sub(objPos, centroid));
      const alignment = dot(awayFromEnemy, dirToObj);
      score += alignment * 300.0;
    }
    let friendlyOc = getOcAtPosition(c, objPos, friendlyUnits, player, true);
    let enemyOc = getOcAtPosition(c, objPos, enemies, player, false);
    if (oahOn && oahMm) {
      const oahOd = heldDupObjectiveAt(snapshot, objPos);
      if (!isEmpty(oahOd)) {
        const oahF = getOcAtPosition(c, objPos, friendlyUnits, player, true, oahOd, oahMm);
        const oahE = getOcAtPosition(c, objPos, enemies, player, false, oahOd, oahMm);
        if (oahF !== friendlyOc || oahE !== enemyOc) {
          c.log(gdFormat('AIDecisionMaker: [FIX_OBJ_AREA_HOLD] %s fall_back_target_oc %s old=ours %d, theirs %d new=ours %d, theirs %d', [
            unitName, objectiveIdAt(snapshot, objPos), friendlyOc, enemyOc, oahF, oahE]));
        }
        friendlyOc = oahF;
        enemyOc = oahE;
      }
    }
    if (friendlyOc > enemyOc) score += 200.0;
    else if (friendlyOc === 0 && enemyOc === 0) score += 100.0;
    if (score > bestScore) {
      bestScore = score;
      bestTarget = objPos;
    }
  }
  return bestTarget;
}

/** _build_fall_back_directions: primary, then +-30 .. +-150 and 180 degrees. */
export function buildFallBackDirections(_c: AiContext, primaryDirection: V): V[] {
  const directions: V[] = [primaryDirection];
  const angles = [degToRad(30), degToRad(-30), degToRad(60), degToRad(-60), degToRad(90), degToRad(-90), degToRad(120), degToRad(-120), degToRad(150), degToRad(-150), degToRad(180)];
  for (const a of angles) directions.push(rotatedF32(primaryDirection, a));
  return directions;
}

/** _try_fall_back_positions: every model moved by move_vector, outside ER, unblocked, non-overlapping; {} if any fails. */
export function tryFallBackPositions(c: AiContext, aliveModels: readonly Dict[], moveVector: V, enemies: Dict, unit: Dict, deployedModels: readonly Obstacle[],
  baseMm: number, baseType: string, baseDimensions: Dict, originalPositions: Map<string, V | null>, moveCapPx: number,
  terrainFeatures: readonly unknown[], unitKeywords: readonly unknown[]): Dict {
  const destinations: Dict = {};
  const placed: Obstacle[] = [];
  const edgeM = edgeMarginPx(c, baseMm, baseType, baseDimensions);
  for (const model of aliveModels) {
    const modelId = get(model, 'id', '') as string;
    if (modelId === '') continue;
    const modelPos = getModelPosition(model);
    if (modelPos === null) continue;
    let dest = add(modelPos, moveVector);
    dest = vec(clampD(dest.x, edgeM, BOARD_WIDTH_PX - edgeM), dest.y);
    dest = vec(dest.x, clampD(dest.y, edgeM, BOARD_HEIGHT_PX - edgeM));

    const origPos = originalPositions.has(modelId) ? originalPositions.get(modelId)! : modelPos;
    // original_positions.get(model_id, model_pos): an INF (null) origin makes distance_to INF -> reject, as Godot.
    if ((origPos === null ? Infinity : dist(origPos, dest)) > moveCapPx + 1.0) return {};

    if (isPositionNearEnemy(c, dest, enemies, unit)) {
      const resolved = resolveFallBackPosition(c, dest, moveVector, baseMm, baseType, baseDimensions, [...deployedModels, ...placed], enemies, unit, origPos, moveCapPx);
      if (resolved === null) return {};
      dest = resolved;
    }

    if (pathBlockedByTerrain(c, modelPos, dest, unitKeywords, terrainFeatures)) return {};

    const allObstacles = [...deployedModels, ...placed];
    if (positionCollidesWithDeployed(dest, baseMm, allObstacles, 1.0, baseType, baseDimensions)) {
      const resolved = resolveFallBackPosition(c, dest, moveVector, baseMm, baseType, baseDimensions, allObstacles, enemies, unit, origPos, moveCapPx);
      if (resolved === null) return {};
      dest = resolved;
    }

    destinations[modelId] = [dest.x, dest.y];
    placed.push({ position: dest, base_mm: baseMm, base_type: baseType, base_dimensions: baseDimensions });
  }
  return destinations;
}

/** GDScript clamp() on floats (double). */
function clampD(x: number, lo: number, hi: number): number {
  return x < lo ? lo : x > hi ? hi : x;
}

/** _resolve_fall_back_position: perpendicular offsets (+-1..4 base radii) outside ER and free; null when none. */
export function resolveFallBackPosition(c: AiContext, dest: V, moveVector: V, baseMm: number, baseType: string, baseDimensions: Dict,
  obstacles: readonly Obstacle[], enemies: Dict, unit: Dict, originalPos: V | null, moveCapPx: number): V | null {
  let perp = normalized(vec(-moveVector.y, moveVector.x));
  if (veq(perp, { x: 0, y: 0 })) perp = vec(1, 0);
  const baseRadius = modelMovementRadiusPx(baseMm, baseType, baseDimensions);
  const edgeM = edgeMarginPx(c, baseMm, baseType, baseDimensions);
  for (const multiplier of [1.0, -1.0, 2.0, -2.0, 3.0, -3.0, 4.0, -4.0]) {
    const offset = mulS(mulS(perp, baseRadius), multiplier);
    const candidate = add(dest, offset);
    if (candidate.x < edgeM || candidate.x > BOARD_WIDTH_PX - edgeM) continue;
    if (candidate.y < edgeM || candidate.y > BOARD_HEIGHT_PX - edgeM) continue;
    if (originalPos !== null && moveCapPx > 0.0) {
      if (dist(originalPos, candidate) > moveCapPx + 1.0) continue;
    }
    if (isPositionNearEnemy(c, candidate, enemies, unit)) continue;
    if (positionCollidesWithDeployed(candidate, baseMm, obstacles, 1.0, baseType, baseDimensions)) continue;
    return candidate;
  }
  return null;
}
