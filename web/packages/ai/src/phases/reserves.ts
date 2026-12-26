// Reserves arrival in the Movement phase (T7-16 / MOV-8, AIDecisionMaker.gd
// :7750-8438): _decide_reserves_arrival, _score_reserves_deployment,
// _compute_reinforcement_positions, _held_dup_landing_objectives, the
// strategic-reserves / deep-strike candidate generators and ranking,
// _get_enemy_model_positions_from_snapshot, _get_omni_scrambler_positions_from_snapshot,
// _is_valid_reinforcement_position, _get_reinforcement_zone_bounds.
//
// Also here (outside the slice, used by it and by AIPlayer's retry):
// _check_formation_coherency (:24892, 11e branch: 1 neighbour within 2",
// 9" envelope).
//
// Codex reach-ins: SMAbilitiesA.omni_scramblers_denial_retired goes through
// the engine's `omni_scramblers_denial_retired` codex hook; the Custodes
// Arae-Shrike group test (CustodesEnhancements.key_in_group) is the reactive
// evaluators' port (custodesKeyInGroup, the same as their copy of
// _get_omni_scrambler_positions_from_snapshot).

import { add, dist, gdFormat, gdMin, minf, mulS, snapped, str, vec, type V } from '@w40k/engine/compat';
import { isPointInPolygonPx } from '@w40k/engine/geometry';
import { godotDefect } from '@w40k/engine/engine';
import { formationCentroid, opponentZonePolys } from '../util.ts';
import { UnitStatus } from '@w40k/engine/state';
import type { AiContext } from '../context.ts';
import { gdFloat, gdInt, get, has, isEmpty, stableSort, truthy, type Dict } from '../gd.ts';
import { getParam } from '../params.ts';
import { addThinkingStep, recordChoice, tAdd } from '../records.ts';
import { AI_CONSTS } from '../params.defaults.ts';
import { getModelPosition, getUnitCentroid } from '../eval/damage.ts';
import { evaluateAllObjectives, unitAliveOc, type ObjectiveEvaluation } from '../eval/objectives.ts';
import {
  dn,
  generateFormationPositions,
  getAllDeployedModelPositions,
  obstacleGrid,
  getEnemyUnits,
  getObjectives,
  getUnitsForPlayer,
  posOf,
  resolveFormationCollisions,
  unitHasMeleeWeapons,
  unitHasRangedWeapons,
  type ZoneBounds,
} from '../util.ts';
import { getAliveModelsWithPositions } from './engaged.ts';
import { findArrivalPlacement } from '../move/arrival-placement.ts';
import { formationReallyOverlaps } from '../move/collision.ts';
import { initialObjectiveOcNeeds } from '../eval/assignment.ts';
import { objectivePosById, takeRolloutOverride } from './movement.ts';
import { custodesKeyInGroup } from '../reactive/evaluators.ts';

/** CustodesEnhancements.ARAE_SHRIKE (CustodesEnhancements.gd:69) */
const ARAE_SHRIKE = 'arae-shrike';

const PIXELS_PER_INCH = AI_CONSTS.PIXELS_PER_INCH.value as number;
const BOARD_WIDTH_PX = AI_CONSTS.BOARD_WIDTH_PX.value as number;
const BOARD_HEIGHT_PX = AI_CONSTS.BOARD_HEIGHT_PX.value as number;
const BASE_MARGIN_PX = AI_CONSTS.BASE_MARGIN_PX.value as number;
const OBJECTIVE_CONTROL_RANGE_PX = AI_CONSTS.OBJECTIVE_CONTROL_RANGE_PX.value as number;

/** GameConstants (11e): reinforcement_min_enemy_distance_inches, coherency distance / envelope. */
const REINFORCEMENT_MIN_ENEMY_DISTANCE_INCHES = 8.0;
const COHERENCY_DISTANCE_INCHES = 2.0;
const COHERENCY_ENVELOPE_INCHES = 9.0;

export interface EnemyModelPos { position: V; base_mm: unknown; unit_name?: string }


/** _decide_reserves_arrival: the most urgent reserve unit with a legal spot, as PLACE_REINFORCEMENT; {} if none. */
export function decideReservesArrival(c: AiContext, snapshot: Dict, reinforcementActions: readonly Dict[], player: number): Dict {
  const battleRound = get(get(snapshot, 'meta', {}), 'battle_round', get(snapshot, 'battle_round', 1)) as number;
  const objectives = getObjectives(snapshot);
  const enemies = getEnemyUnits(snapshot, player);
  const outer = objEvalMemo;
  objEvalMemo = { snapshot, objectives, enemies, player, battleRound, evals: null, effects: [], vpLine: '', omni: new Map() };
  try {
    return decideReservesArrivalIn(c, snapshot, reinforcementActions, player, battleRound, objectives, enemies);
  } finally {
    objEvalMemo = outer;
  }
}

/**
 * Not in Godot (perf, exact): _evaluate_all_objectives on the same (snapshot, objectives, player,
 * enemies, battle round) inside one _decide_reserves_arrival — once per reinforcement candidate in
 * _score_reserves_deployment and per placement type in _held_dup_landing_objectives — is computed
 * once. Godot recomputes it; the result is the same, and a repeat call replays the first one's side
 * effects in order (its print / debug lines, its "VP stakes" thinking step and
 * persist.lastVpStakesLine), so logs, thinking steps and records are unchanged. Callers only read
 * the evaluations.
 */
interface ObjEvalMemo {
  snapshot: Dict;
  objectives: readonly V[];
  enemies: Dict;
  player: number;
  battleRound: number;
  evals: ObjectiveEvaluation[] | null;
  effects: Array<['log' | 'debug' | 'step', string]>;
  vpLine: string;
  /** getOmniScramblerPositionsFromSnapshot per deploying player, over (snapshot, the live state). */
  omni: Map<number, { live: unknown; out: EnemyModelPos[] }>;
}
let objEvalMemo: ObjEvalMemo | null = null;

function objectiveEvaluations(c: AiContext, snapshot: Dict, objectives: readonly V[], player: number, enemies: Dict, friendly: Dict, battleRound: number): ObjectiveEvaluation[] {
  const mm = objEvalMemo;
  if (mm === null || mm.snapshot !== snapshot || mm.objectives !== objectives || mm.enemies !== enemies || mm.player !== player || mm.battleRound !== battleRound) {
    return evaluateAllObjectives(c, snapshot, objectives, player, enemies, friendly, battleRound);
  }
  if (mm.evals !== null) {
    for (const [kind, line] of mm.effects) {
      if (kind === 'log') c.log(line);
      else if (kind === 'debug') c.debug(line);
      else addThinkingStep(c.mem, line);
    }
    c.mem.persist.lastVpStakesLine = mm.vpLine;
    return mm.evals;
  }
  const effects: Array<['log' | 'debug' | 'step', string]> = [];
  const cc: AiContext = { ...c, log: (l: string) => { effects.push(['log', l]); c.log(l); }, debug: (l: string) => { effects.push(['debug', l]); c.debug(l); } };
  const steps0 = c.mem.caches.thinkingSteps.length;
  const evals = evaluateAllObjectives(cc, snapshot, objectives, player, enemies, friendly, battleRound);
  // thinking steps after the log lines: the two streams are separate sinks, each replayed in order.
  for (const t of c.mem.caches.thinkingSteps.slice(steps0)) effects.push(['step', t]);
  mm.evals = evals;
  mm.effects = effects;
  mm.vpLine = c.mem.persist.lastVpStakesLine;
  return evals;
}

function decideReservesArrivalIn(c: AiContext, snapshot: Dict, reinforcementActions: readonly Dict[], player: number, battleRound: number, objectives: V[], enemies: Dict): Dict {

  c.log(gdFormat('AIDecisionMaker: [RESERVES] Evaluating %d units in reserves for deployment (Round %d)', [reinforcementActions.length, battleRound]));
  addThinkingStep(c.mem, gdFormat('Evaluating %d unit(s) in reserves for arrival (Round %d)', [reinforcementActions.length, battleRound]));

  const enemyModelPositions = getEnemyModelPositionsFromSnapshot(c, snapshot, player);

  const scoredUnits: Dict[] = [];
  for (const action of reinforcementActions) {
    const unitId = str(get(action, 'unit_id', ''));
    const unit = get(get(snapshot, 'units', {}), unitId, {}) as Dict;
    if (isEmpty(unit)) continue;
    const unitName = dn(unit, unitId);
    const reserveType = str(get(unit, 'reserve_type', 'strategic_reserves'));
    const points = gdInt(get(get(unit, 'meta', {}), 'points', 0));
    const arrTerms: Dict = {};
    const score = scoreReservesDeployment(c, unit, unitId, reserveType, objectives, enemies, snapshot, player, battleRound, arrTerms);
    c.log(gdFormat('AIDecisionMaker: [RESERVES]   %s (%s, %dpts) — deployment score: %.1f', [unitName, reserveType, points, score]));
    scoredUnits.push({ unit_id: unitId, unit, reserve_type: reserveType, score, name: unitName, terms: arrTerms });
  }

  stableSort(scoredUnits, (a, b) => (a.score as number) > (b.score as number));

  for (const candidate of scoredUnits) {
    const unitId = candidate.unit_id as string;
    const unit = candidate.unit as Dict;
    const reserveType = candidate.reserve_type as string;
    const unitName = candidate.name as string;
    // ROLLOUT: arrive as close as allowed to a forced objective
    const roArrive = takeRolloutOverride(c, 'move', player, str(unitId), gdInt(battleRound));
    let roArrivePos: V | null = null;
    if (!isEmpty(roArrive)) {
      roArrivePos = objectivePosById(c, snapshot, str(get(roArrive, 'objective', '')));
      if (roArrivePos === null) roArrive.noop = true;
    }

    // P2-80: strategic reserves with Deep Strike try both placement types
    let placementTypesToTry = [reserveType];
    if (reserveType === 'strategic_reserves') {
      let hasDs = false;
      for (const ability of get(get(unit, 'meta', {}), 'abilities', []) as unknown[]) {
        if (ability !== null && typeof ability === 'object' && !Array.isArray(ability) && get(ability, 'name', '') === 'Deep Strike') {
          hasDs = true;
          break;
        } else if (typeof ability === 'string' && ability === 'Deep Strike') {
          hasDs = true;
          break;
        }
      }
      if (hasDs) {
        placementTypesToTry = ['deep_strike', 'strategic_reserves'];
        c.log(`AIDecisionMaker: [RESERVES] P2-80 — ${unitName} has Deep Strike from Strategic Reserves, trying both placement types`);
      }
    }

    let best: { full_positions: (V | null)[]; rotations: number[]; placement_type: string; centroid: V } | null = null;
    for (const tryType of placementTypesToTry) {
      const positions = computeReinforcementPositions(c, unit, unitId, tryType, snapshot, player, objectives, enemies, enemyModelPositions, battleRound);
      if (positions.length === 0) {
        c.log(`AIDecisionMaker: [RESERVES]   ${unitName} (${tryType}) — no valid placement found`);
        continue;
      }
      if (roArrivePos !== null) {
        const ro = roArrivePos;
        stableSort(positions, (pa, pb) => dist(pa, ro) < dist(pb, ro));
        c.log(`AIDecisionMaker: [ROLLOUT] ${unitName} arrives as close as allowed to ${str(get(roArrive, 'objective', ''))}`);
      }

      // GODOT DEFECT AI5-RESERVE-PLACE (switch): Godot plans with model centres, no walls and one formation, so the
      // phase refuses the set-up; fixed = the first ranked spot and formation the phase itself accepts.
      if (!godotDefect(c.engine, 'AI5-RESERVE-PLACE')) {
        const ap = findArrivalPlacement(c, unit, unitId, tryType, positions, enemyModelPositions, player, false);
        if (ap === null) continue;
        best = { ...ap, placement_type: tryType };
        break;
      }

      const models = get(unit, 'models', []) as Dict[];
      let aliveCount = 0;
      for (const m of models) if (truthy(get(m, 'alive', true))) aliveCount += 1;
      const firstModel: Dict = models.length > 0 ? models[0] : {};
      const baseMm = gdFloat(get(firstModel, 'base_mm', 32));
      const baseType = get(firstModel, 'base_type', 'circular');
      const baseDimensions = get(firstModel, 'base_dimensions', {});

      const placementBounds = getReinforcementZoneBounds(c, tryType, player, snapshot, battleRound);
      // GODOT DEFECT AI4-RI-NULLPOS (copied): a unit with no alive model gets a formation of 0 positions, which passes the
      // per-position checks (they loop over nothing), and the placement is all nulls. Fixed behind the switch: a
      // formation must place every alive model, and a unit with none has no formation.
      const npFix = !godotDefect(c.engine, 'AI4-RI-NULLPOS');
      if (npFix && aliveCount === 0) {
        c.log(`AIDecisionMaker: [RESERVES]   ${unitName} has no models left — skipped (AI4-RI-NULLPOS fixed)`);
        break;
      }
      const placesAll = (p: readonly unknown[]): boolean => !npFix || p.length >= aliveCount;
      let modelPositions = generateFormationPositions(positions[0], aliveCount, baseMm, placementBounds);
      const deployedModels = getAllDeployedModelPositions(snapshot);
      // One collision grid for every formation tried against this (unchanged) list (perf, exact).
      const deployedGrid = obstacleGrid(deployedModels);
      modelPositions = resolveFormationCollisions(c, modelPositions, baseMm, deployedModels, placementBounds, baseType, baseDimensions, deployedGrid);

      let allValid = placesAll(modelPositions);
      for (const pos of allValid ? modelPositions : []) {
        if (!isValidReinforcementPosition(c, pos, baseMm, enemyModelPositions, tryType, placementBounds, snapshot, player, battleRound)) {
          allValid = false;
          break;
        }
      }
      if (allValid && !checkFormationCoherency(c, modelPositions, baseMm)) {
        c.log(`AIDecisionMaker: [RESERVES]   ${unitName} (${tryType}) — formation at candidate 0 fails coherency, trying alternates`);
        allValid = false;
      }
      if (allValid && formationReallyOverlaps(c, modelPositions, baseMm, baseType, baseDimensions, deployedModels)) {
        c.log(`AIDecisionMaker: [RESERVES]   ${unitName} (${tryType}) — formation at candidate 0 still overlaps models, trying alternates`);
        allValid = false;
      }

      if (!allValid) {
        let foundValid = false;
        for (let pi = 1; pi < positions.length; pi++) {
          modelPositions = generateFormationPositions(positions[pi], aliveCount, baseMm, placementBounds);
          modelPositions = resolveFormationCollisions(c, modelPositions, baseMm, deployedModels, placementBounds, baseType, baseDimensions, deployedGrid);
          let valid = placesAll(modelPositions);
          for (const pos of valid ? modelPositions : []) {
            if (!isValidReinforcementPosition(c, pos, baseMm, enemyModelPositions, tryType, placementBounds, snapshot, player, battleRound)) {
              valid = false;
              break;
            }
          }
          if (valid && !checkFormationCoherency(c, modelPositions, baseMm)) {
            c.log(gdFormat('AIDecisionMaker: [RESERVES]   %s (%s) — formation at candidate %d fails coherency', [unitName, tryType, pi]));
            valid = false;
          }
          if (valid && formationReallyOverlaps(c, modelPositions, baseMm, baseType, baseDimensions, deployedModels)) {
            c.log(gdFormat('AIDecisionMaker: [RESERVES]   %s (%s) — formation at candidate %d still overlaps models', [unitName, tryType, pi]));
            valid = false;
          }
          if (valid) {
            foundValid = true;
            break;
          }
        }
        if (!foundValid) {
          c.log(`AIDecisionMaker: [RESERVES]   ${unitName} (${tryType}) — no valid formation placement`);
          continue;
        }
      }

      const fullPositions: (V | null)[] = [];
      let aliveIdx = 0;
      for (let i = 0; i < models.length; i++) {
        if (truthy(get(models[i], 'alive', true)) && aliveIdx < modelPositions.length) {
          fullPositions.push(modelPositions[aliveIdx]);
          aliveIdx += 1;
        } else fullPositions.push(null);
      }
      const rotations: number[] = models.map(() => 0.0);
      // GODOT DEFECT AI3-2: `centroid` (log line, decision record) is positions[0] even when an alternate candidate
      // was used. Fixed: the centroid of the formation actually placed.
      const centroidUsed = godotDefect(c.engine, 'AI3-2') ? positions[0] : formationCentroid(modelPositions, positions[0]);
      best = { full_positions: fullPositions, rotations, placement_type: tryType, centroid: centroidUsed };
      break;
    }

    if (best === null) {
      c.log(`AIDecisionMaker: [RESERVES]   ${unitName} — no valid formation placement with any placement type, skipping`);
      candidate.no_room = true;
      continue;
    }

    const chosenType = best.placement_type;
    const typeLabel = chosenType === 'deep_strike' ? 'Deep Strike' : 'Strategic Reserves';
    const centroid = best.centroid;
    c.log(gdFormat('AIDecisionMaker: [RESERVES] Deploying %s via %s at (%.0f, %.0f)', [unitName, typeLabel, centroid.x, centroid.y]));
    if (chosenType !== reserveType) {
      c.log(`AIDecisionMaker: [RESERVES] P2-80 — Used ${typeLabel} rules instead of ${reserveType === 'strategic_reserves' ? 'Strategic Reserves' : 'Deep Strike'}`);
    }
    const result: Dict = {
      type: 'PLACE_REINFORCEMENT',
      unit_id: unitId,
      model_positions: best.full_positions,
      model_rotations: best.rotations,
      _ai_description: `${unitName} arrives from ${typeLabel}`,
    };
    if (chosenType !== reserveType) result.placement_type = chosenType;
    const arrCands: Dict[] = [];
    for (const sc of scoredUnits) {
      arrCands.push({
        description: `${str(sc.name)} arrives${truthy(get(sc, 'no_room', false)) ? ' (no legal spot found)' : ''}`,
        score: gdFloat(sc.score),
        key: str(sc.unit_id),
        score_breakdown: { ...((get(sc, 'terms', {}) as Dict)) },
      });
    }
    const arrCtx: Dict = {
      phase: 'movement',
      round: battleRound,
      source: 'highest urgency with a legal spot; spot = best-scored legal placement',
      spot_in: [snapped(centroid.x / PIXELS_PER_INCH, 0.1), snapped(centroid.y / PIXELS_PER_INCH, 0.1)],
    };
    let arrBestD = Infinity;
    for (const oPos of objectives) {
      const od = dist(centroid, oPos) / PIXELS_PER_INCH;
      if (od < arrBestD) {
        arrBestD = od;
        arrCtx.nearest_objective_in = snapped(od, 0.1);
      }
    }
    recordChoice(c.mem, 'reserves_arrival', unitId, unitName, arrCands, unitId, arrCtx);
    return result;
  }

  c.log('AIDecisionMaker: [RESERVES] No reserve units could be deployed this turn');
  return {};
}

/** _score_reserves_deployment: arrival urgency; `terms` receives the additive decomposition. */
export function scoreReservesDeployment(c: AiContext, unit: Dict, _unitId: string, reserveType: string, objectives: readonly V[], enemies: Dict, snapshot: Dict,
  player: number, battleRound: number, terms: Dict = {}): number {
  const m = c.mem;
  let score = 0.0;
  const points = gdInt(get(get(unit, 'meta', {}), 'points', 0));
  const hasRanged = unitHasRangedWeapons(unit);
  const hasMelee = unitHasMeleeWeapons(unit);

  score += tAdd(terms, 'arrive_points', points / getParam(m, 'RESERVE_DEPLOY_POINTS_DIVISOR'));
  if (reserveType === 'deep_strike') score += tAdd(terms, 'arrive_deep_strike', getParam(m, 'RESERVE_DEPLOY_DEEP_STRIKE'));
  if (hasMelee) score += tAdd(terms, 'arrive_melee', getParam(m, 'RESERVE_DEPLOY_MELEE'));
  if (hasRanged) score += tAdd(terms, 'arrive_ranged', getParam(m, 'RESERVE_DEPLOY_SHORT_RANGE'));
  if (battleRound >= 4) score += tAdd(terms, 'arrive_round_urgency', getParam(m, 'RESERVE_DEPLOY_ROUND_5'));
  else if (battleRound >= 3) score += tAdd(terms, 'arrive_round_urgency', getParam(m, 'RESERVE_DEPLOY_ROUND_4'));

  const friendlyUnits = getUnitsForPlayer(snapshot, player);
  const objEvaluations = objectiveEvaluations(c, snapshot, objectives, player, enemies, friendlyUnits, battleRound);
  const arriveOcFactor = clampf(gdFloat(unitAliveOc(c, unit)) / 6.0, 0.5, 2.0);
  const dsClearPx = 9.0 * PIXELS_PER_INCH - OBJECTIVE_CONTROL_RANGE_PX;
  let bestArrive = 0.0;
  for (const ev of objEvaluations) {
    const objState = get(ev, 'state', '');
    let base = 0.0;
    if (['contested', 'enemy_weak', 'held_threatened'].includes(objState)) base = getParam(m, 'RESERVE_DEPLOY_CONTESTED_OBJ');
    else if (objState === 'uncontrolled') base = getParam(m, 'RESERVE_DEPLOY_OPEN_OBJ');
    else continue;
    if (reserveType === 'deep_strike') {
      let nearestEnemy = Infinity;
      for (const eUid of Object.keys(enemies)) {
        for (const em of getAliveModelsWithPositions(c, enemies[eUid] as Dict)) nearestEnemy = minf(nearestEnemy, dist(getModelPosition(em)!, ev.position));
      }
      if (nearestEnemy <= dsClearPx) continue;
    }
    const v = base * arriveOcFactor + gdFloat(get(ev, 'vp_value', 0.0)) * getParam(m, 'WEIGHT_VP_PER_POINT');
    bestArrive = maxfD(bestArrive, v);
  }
  if (bestArrive > 0.0) score += tAdd(terms, 'arrive_objectives', bestArrive);
  return score;
}

/** Godot clampf(value, min, max) */
function clampf(x: number, lo: number, hi: number): number {
  return x < lo ? lo : x > hi ? hi : x;
}

/** Godot maxf(a, b) */
function maxfD(a: number, b: number): number {
  return a > b ? a : b;
}

/** _compute_reinforcement_positions: candidate centroids, best first. */
export function computeReinforcementPositions(c: AiContext, unit: Dict, _unitId: string, reserveType: string, snapshot: Dict, player: number,
  objectives: readonly V[], enemies: Dict, enemyModelPositions: readonly EnemyModelPos[], battleRound: number): V[] {
  const models = get(unit, 'models', [{}]) as Dict[];
  const firstModel = models[0] ?? {};
  const baseMm = gdFloat(get(firstModel, 'base_mm', 32));
  const baseRadiusPx = (baseMm / 2.0) * (PIXELS_PER_INCH / 25.4);
  const minEnemyDistPx = 9.0 * PIXELS_PER_INCH + baseRadiusPx + 25.0;

  const omniPositions = getOmniScramblerPositionsFromSnapshot(c, snapshot, player);
  if (omniPositions.length > 0) c.log(gdFormat('AIDecisionMaker: [RESERVES] %d Omni-scrambler models creating 12" deep strike denial zones', [omniPositions.length]));

  let objs = objectives;
  if (getParam(c.mem, 'FIX_HELD_DUP') >= 0.5) objs = heldDupLandingObjectives(c, snapshot, objectives, player, enemies, battleRound);

  if (reserveType === 'strategic_reserves') {
    return generateStrategicReservesCandidates(c, snapshot, player, objs, enemies, enemyModelPositions, minEnemyDistPx, battleRound, omniPositions);
  }
  return generateDeepStrikeCandidates(c, snapshot, player, objs, enemies, enemyModelPositions, minEnemyDistPx, omniPositions);
}

/** _held_dup_landing_objectives (FIX-HELD-DUP): objectives the plan's need ledger still wants OC at; all when none. */
export function heldDupLandingObjectives(c: AiContext, snapshot: Dict, objectives: readonly V[], player: number, enemies: Dict, battleRound: number): V[] {
  const friendlyUnits = getUnitsForPlayer(snapshot, player);
  const evals = objectiveEvaluations(c, snapshot, objectives, player, enemies, friendlyUnits, battleRound);
  const needs = initialObjectiveOcNeeds(c, evals, friendlyUnits);
  const landing: V[] = [];
  const skipped: string[] = [];
  for (const ev of evals) {
    if (gdInt(needs.get(String(ev.id)) ?? 0) > 0) landing.push(ev.position);
    else skipped.push(gdFormat('%s (%s, OC %d)', [ev.id, ev.state, gdInt(ev.friendly_oc)]));
  }
  if (landing.length === 0) {
    c.log('AIDecisionMaker: [HELD-DUP] no objective needs more OC — reserve spots rank by every objective');
    return objectives.slice();
  }
  if (skipped.length > 0) c.log(`AIDecisionMaker: [HELD-DUP] reserve spots skip objectives that need no more OC: ${skipped.join(', ')}`);
  return landing;
}

/** The opponent's zone polygon in px (zone.poly / zone.vertices dicts in inches), as the generators read it. */
function opponentZonePoly(snapshot: Dict, opponent: number): V[] {
  const out: V[] = [];
  for (const zone of get(get(snapshot, 'board', {}), 'deployment_zones', []) as Dict[]) {
    if (get(zone, 'player', 0) !== opponent) continue;
    const poly = get(zone, 'poly', get(zone, 'vertices', [])) as unknown[];
    for (const v of poly) {
      if (v !== null && typeof v === 'object' && !Array.isArray(v) && has(v, 'x') && has(v, 'y')) {
        out.push(vec(gdFloat(get(v, 'x', 0)) * PIXELS_PER_INCH, gdFloat(get(v, 'y', 0)) * PIXELS_PER_INCH));
      }
    }
  }
  return out;
}

/** _generate_strategic_reserves_candidates: 4" samples 3" in from every edge, ranked. */
export function generateStrategicReservesCandidates(c: AiContext, snapshot: Dict, player: number, objectives: readonly V[], enemies: Dict,
  enemyModelPositions: readonly EnemyModelPos[], minEnemyDistPx: number, battleRound: number, omniScramblerPositions: readonly EnemyModelPos[] = []): V[] {
  let candidates: V[] = [];
  const edgeMarginPx = 3.0 * PIXELS_PER_INCH;
  const stepPx = 4.0 * PIXELS_PER_INCH;
  // GODOT DEFECT AI3-3: the opponent zone is collected across ALL zones of the opponent into one polygon (their
  // vertices concatenated), so with two or more zones the test is against a polygon no zone has. Fixed (20.04: not
  // within the opponent's deployment zone before the third battle round): each zone polygon is tested on its own.
  const zonesSplit = !godotDefect(c.engine, 'AI3-3');
  const opponentZone: V[] = battleRound === 2 && !zonesSplit ? opponentZonePoly(snapshot, 3 - player) : [];
  const opponentZones: V[][] = battleRound === 2 && zonesSplit ? opponentZonePolys(snapshot, 3 - player) : [];
  const tryAdd = (pos: V) => {
    if (opponentZones.some((poly) => isPointInPolygonPx(pos, poly))) return;
    if (isCandidatePositionValid(c, pos, enemyModelPositions, minEnemyDistPx, opponentZone, omniScramblerPositions)) candidates.push(pos);
  };
  let x = edgeMarginPx;
  let y = edgeMarginPx;
  while (y < BOARD_HEIGHT_PX - edgeMarginPx) {
    tryAdd(vec(x, y));
    y += stepPx;
  }
  x = BOARD_WIDTH_PX - edgeMarginPx;
  y = edgeMarginPx;
  while (y < BOARD_HEIGHT_PX - edgeMarginPx) {
    tryAdd(vec(x, y));
    y += stepPx;
  }
  y = edgeMarginPx;
  x = edgeMarginPx;
  while (x < BOARD_WIDTH_PX - edgeMarginPx) {
    tryAdd(vec(x, y));
    x += stepPx;
  }
  y = BOARD_HEIGHT_PX - edgeMarginPx;
  x = edgeMarginPx;
  while (x < BOARD_WIDTH_PX - edgeMarginPx) {
    tryAdd(vec(x, y));
    x += stepPx;
  }
  candidates = scoreAndSortReinforcementCandidates(c, candidates, objectives, enemies);
  c.log(gdFormat('AIDecisionMaker: [RESERVES] Found %d valid strategic reserves positions', [candidates.length]));
  return candidates;
}

/** _generate_deep_strike_candidates: rings round the objectives, then a 4" grid, ranked. */
export function generateDeepStrikeCandidates(c: AiContext, _snapshot: Dict, _player: number, objectives: readonly V[], enemies: Dict,
  enemyModelPositions: readonly EnemyModelPos[], minEnemyDistPx: number, omniScramblerPositions: readonly EnemyModelPos[] = []): V[] {
  let candidates: V[] = [];
  const stepPx = 4.0 * PIXELS_PER_INCH;
  for (const objPos of objectives) {
    for (const distInches of [10.0, 12.0, 15.0]) {
      const distPx = distInches * PIXELS_PER_INCH;
      for (let angleDeg = 0; angleDeg < 360; angleDeg += 30) {
        const angleRad = angleDeg * (Math.PI / 180.0);
        let pos = add(objPos, mulS(vec(Math.cos(angleRad), Math.sin(angleRad)), distPx));
        pos = vec(clampD(pos.x, BASE_MARGIN_PX, BOARD_WIDTH_PX - BASE_MARGIN_PX), pos.y);
        pos = vec(pos.x, clampD(pos.y, BASE_MARGIN_PX, BOARD_HEIGHT_PX - BASE_MARGIN_PX));
        if (isCandidatePositionValid(c, pos, enemyModelPositions, minEnemyDistPx, [], omniScramblerPositions)) candidates.push(pos);
      }
    }
  }
  let x = BASE_MARGIN_PX + stepPx;
  while (x < BOARD_WIDTH_PX - BASE_MARGIN_PX) {
    let y = BASE_MARGIN_PX + stepPx;
    while (y < BOARD_HEIGHT_PX - BASE_MARGIN_PX) {
      const pos = vec(x, y);
      if (isCandidatePositionValid(c, pos, enemyModelPositions, minEnemyDistPx, [], omniScramblerPositions)) candidates.push(pos);
      y += stepPx;
    }
    x += stepPx;
  }
  candidates = scoreAndSortReinforcementCandidates(c, candidates, objectives, enemies);
  c.log(gdFormat('AIDecisionMaker: [RESERVES] Found %d valid deep strike positions', [candidates.length]));
  return candidates;
}

function clampD(x: number, lo: number, hi: number): number {
  return x < lo ? lo : x > hi ? hi : x;
}

/** _is_candidate_position_valid */
export function isCandidatePositionValid(_c: AiContext, pos: V, enemyModelPositions: readonly EnemyModelPos[], minEnemyDistPx: number,
  opponentZonePolyPx: readonly V[], omniScramblerPositions: readonly EnemyModelPos[] = []): boolean {
  if (pos.x < BASE_MARGIN_PX || pos.x > BOARD_WIDTH_PX - BASE_MARGIN_PX) return false;
  if (pos.y < BASE_MARGIN_PX || pos.y > BOARD_HEIGHT_PX - BASE_MARGIN_PX) return false;
  for (const e of enemyModelPositions) if (dist(pos, e.position) < minEnemyDistPx) return false;
  if (opponentZonePolyPx.length > 0 && isPointInPolygonPx(pos, opponentZonePolyPx)) return false;
  const omniDenyDistPx = 12.0 * PIXELS_PER_INCH + 25.0;
  for (const o of omniScramblerPositions) if (dist(pos, o.position) < omniDenyDistPx) return false;
  return true;
}

/** _score_and_sort_reinforcement_candidates: objective proximity + enemy sweet spot, best first (stable). */
export function scoreAndSortReinforcementCandidates(c: AiContext, candidates: readonly V[], objectives: readonly V[], enemies: Dict): V[] {
  const scored: { pos: V; score: number }[] = [];
  for (const pos of candidates) {
    let score = 0.0;
    let minObjDist = Infinity;
    for (const objPos of objectives) {
      const d = dist(pos, objPos);
      if (d < minObjDist) minObjDist = d;
    }
    if (minObjDist < Infinity) {
      const distInches = minObjDist / PIXELS_PER_INCH;
      if (distInches <= 6.0) score += getParam(c.mem, 'REINFORCE_OBJ_NEAR_BASE') - distInches;
      else {
        const v = getParam(c.mem, 'REINFORCE_OBJ_FAR_BASE') - distInches * 0.3;
        score += 0.0 < v ? v : 0.0; // GDScript max(0.0, v)
      }
    }
    let minEnemyDist = Infinity;
    for (const eid of Object.keys(enemies)) {
      const ec = getUnitCentroid(enemies[eid] as Dict);
      if (ec !== null) {
        const d = dist(pos, ec);
        if (d < minEnemyDist) minEnemyDist = d;
      }
    }
    if (minEnemyDist < Infinity) {
      const enemyInches = minEnemyDist / PIXELS_PER_INCH;
      if (enemyInches >= 10.0 && enemyInches <= 15.0) score += getParam(c.mem, 'REINFORCE_CHARGE_RANGE');
      else if (enemyInches >= 9.0 && enemyInches < 10.0) score += getParam(c.mem, 'REINFORCE_NEAR_CHARGE_RANGE');
    }
    scored.push({ pos, score });
  }
  stableSort(scored, (a, b) => a.score > b.score);
  return scored.map((s) => s.pos);
}

/** _get_enemy_model_positions_from_snapshot: alive positioned models of DEPLOYED / MOVED enemy units. */
export function getEnemyModelPositionsFromSnapshot(_c: AiContext, snapshot: Dict, player: number): EnemyModelPos[] {
  const out: EnemyModelPos[] = [];
  const units = get(snapshot, 'units', {}) as Dict;
  for (const uid of Object.keys(units)) {
    const unit = units[uid] as Dict;
    if (get(unit, 'owner', 0) === player) continue;
    const status = get(unit, 'status', 0);
    if (status !== UnitStatus.DEPLOYED && status !== UnitStatus.MOVED) continue;
    for (const model of get(unit, 'models', []) as Dict[]) {
      if (!truthy(get(model, 'alive', true))) continue;
      const p = posOf(get(model, 'position', null));
      if (p === null) continue;
      out.push({ position: p, base_mm: get(model, 'base_mm', 32) });
    }
  }
  return out;
}

/**
 * _get_omni_scrambler_positions_from_snapshot: models of enemy units with a 12" ingress denial ring.
 * Not in Godot (perf, exact): inside one _decide_reserves_arrival it is asked once per candidate
 * model position (_is_valid_reinforcement_position) on the same snapshot and live state; it logs
 * nothing and its callers only read the list, so it is computed once per deploying player there.
 */
export function getOmniScramblerPositionsFromSnapshot(c: AiContext, snapshot: Dict, deployingPlayer: number): EnemyModelPos[] {
  const mm = objEvalMemo;
  if (mm === null || mm.snapshot !== snapshot) return omniScramblerPositions(c, snapshot, deployingPlayer);
  const live: unknown = c.gameState.state;
  const hit = mm.omni.get(deployingPlayer);
  if (hit !== undefined && hit.live === live) return hit.out;
  const out = omniScramblerPositions(c, snapshot, deployingPlayer);
  mm.omni.set(deployingPlayer, { live, out });
  return out;
}

function omniScramblerPositions(c: AiContext, snapshot: Dict, deployingPlayer: number): EnemyModelPos[] {
  const out: EnemyModelPos[] = [];
  const units = get(snapshot, 'units', {}) as Dict;
  for (const uid of Object.keys(units)) {
    const unit = units[uid] as Dict;
    if (get(unit, 'owner', 0) === deployingPlayer) continue;
    const status = get(unit, 'status', 0);
    if (status !== UnitStatus.DEPLOYED && status !== UnitStatus.MOVED) continue;
    let hasOmni = false;
    for (const ability of get(get(unit, 'meta', {}), 'abilities', []) as unknown[]) {
      let aname = '';
      if (typeof ability === 'string') aname = ability;
      else if (ability !== null && typeof ability === 'object') aname = get(ability, 'name', '') as string;
      if (aname === 'Omni-scramblers') {
        hasOmni = true;
        break;
      }
    }
    // WP-M4a (codex hook, neutral false)
    if (hasOmni && c.engine.codex.any('omni_scramblers_denial_retired', { ctx: c.engine, state: c.gameState.state }, unit)) hasOmni = false;
    // WP-C46 Arae-Shrike (11e): the same 12" ingress denial ring (AIDecisionMaker.gd:8325-8331)
    if (!hasOmni && c.engine.edition >= 11 && custodesKeyInGroup(c, unit, ARAE_SHRIKE)) hasOmni = true;
    if (!hasOmni) continue;
    const unitName = dn(unit, uid);
    for (const model of get(unit, 'models', []) as Dict[]) {
      if (!truthy(get(model, 'alive', true))) continue;
      const p = posOf(get(model, 'position', null));
      if (p === null) continue;
      out.push({ position: p, base_mm: get(model, 'base_mm', 32), unit_name: unitName });
    }
  }
  return out;
}

/** _is_valid_reinforcement_position: board, ingress stand-off (11e >8" edge-to-edge), SR edge / turn-2 zone, omni ring. */
export function isValidReinforcementPosition(c: AiContext, pos: V, baseMm: number, enemyModelPositions: readonly EnemyModelPos[], reserveType: string,
  _placementBounds: ZoneBounds, snapshot: Dict, player: number, battleRound: number): boolean {
  if (pos.x < BASE_MARGIN_PX || pos.x > BOARD_WIDTH_PX - BASE_MARGIN_PX) return false;
  if (pos.y < BASE_MARGIN_PX || pos.y > BOARD_HEIGHT_PX - BASE_MARGIN_PX) return false;
  const b = gdInt(baseMm);
  const ingressStandoff = REINFORCEMENT_MIN_ENEMY_DISTANCE_INCHES;
  const modelRadiusInches = (b / 2.0) / 25.4;
  for (const enemy of enemyModelPositions) {
    const enemyRadiusInches = (gdFloat(enemy.base_mm) / 2.0) / 25.4;
    const distInches = dist(pos, enemy.position) / PIXELS_PER_INCH;
    const edgeDist = distInches - modelRadiusInches - enemyRadiusInches;
    if (edgeDist < ingressStandoff) return false;
  }
  if (reserveType === 'strategic_reserves') {
    const px = pos.x / PIXELS_PER_INCH;
    const py = pos.y / PIXELS_PER_INCH;
    const bw = BOARD_WIDTH_PX / PIXELS_PER_INCH;
    const bh = BOARD_HEIGHT_PX / PIXELS_PER_INCH;
    const distToEdge = gdMin(gdMin(gdMin(px, bw - px), py), bh - py);
    if (distToEdge > 6.0) return false;
    if (battleRound === 2) {
      const opponent = 3 - player;
      for (const zone of get(get(snapshot, 'board', {}), 'deployment_zones', []) as Dict[]) {
        if (get(zone, 'player', 0) !== opponent) continue;
        const packed: V[] = [];
        for (const v of get(zone, 'poly', get(zone, 'vertices', [])) as unknown[]) {
          if (v !== null && typeof v === 'object' && !Array.isArray(v) && has(v, 'x') && has(v, 'y')) {
            packed.push(vec(gdFloat(get(v, 'x', 0)) * PIXELS_PER_INCH, gdFloat(get(v, 'y', 0)) * PIXELS_PER_INCH));
          }
        }
        if (packed.length > 0 && isPointInPolygonPx(pos, packed)) return false;
      }
    }
  }
  const omniPositions = getOmniScramblerPositionsFromSnapshot(c, snapshot, player);
  for (const omni of omniPositions) {
    const omniRadiusInches = (gdFloat(omni.base_mm) / 2.0) / 25.4;
    const distInches = dist(pos, omni.position) / PIXELS_PER_INCH;
    const edgeDist = distInches - modelRadiusInches - omniRadiusInches;
    if (edgeDist < 12.0) return false;
  }
  return true;
}

/** _get_reinforcement_zone_bounds: the board minus BASE_MARGIN_PX for both reserve types. */
export function getReinforcementZoneBounds(_c: AiContext, _reserveType: string, _player: number, _snapshot: Dict, _battleRound: number): ZoneBounds {
  void _c; void _reserveType; void _player; void _snapshot; void _battleRound; // Godot's signature; the 11e bounds are the whole board
  return { min_x: BASE_MARGIN_PX, max_x: BOARD_WIDTH_PX - BASE_MARGIN_PX, min_y: BASE_MARGIN_PX, max_y: BOARD_HEIGHT_PX - BASE_MARGIN_PX };
}

/** _check_formation_coherency (11e): every model within 2" edge-to-edge of one other and within 9" of all. */
export function checkFormationCoherency(_c: AiContext, positions: readonly V[], baseMm: number): boolean {
  if (positions.length <= 1) return true;
  const requiredConnections = 1;
  const baseRadiusInches = (gdInt(baseMm) / 2.0) / 25.4;
  const nearPx = (COHERENCY_DISTANCE_INCHES + baseRadiusInches * 2.0) * PIXELS_PER_INCH;
  const envelopePx = (COHERENCY_ENVELOPE_INCHES + baseRadiusInches * 2.0) * PIXELS_PER_INCH;
  for (let i = 0; i < positions.length; i++) {
    let connections = 0;
    for (let j = 0; j < positions.length; j++) {
      if (i === j) continue;
      const d = dist(positions[i], positions[j]);
      if (d <= nearPx) connections += 1;
      if (d > envelopePx) return false;
    }
    if (connections < requiredConnections) return false;
  }
  return true;
}
