// Movement phase decider (AIDecisionMaker.gd:6788-7745):
//   _decide_movement        :6792  decideMovement
//   _select_movement_action :6879  selectMovementAction
//   _move_tier              :7679  moveTier
//   _build_move_order       :7688  buildMoveOrder
//   _move_order_reason      :7729  moveOrderReason
// plus the ROLLOUT helpers it calls (_take_rollout_override :402,
// _objective_pos_by_id :415), evaluate_proactive_faction_stratagems' gate
// (:26321; the scoring body is another session's — see proactiveFactionStratagems)
// and _get_alive_models_with_positions (:24462).
//
// The per-unit work is in sibling modules: eval/assignment (the battle plan),
// move/compute (destinations), eval/shoot-range, eval/threat, phases/engaged,
// phases/reserves, phases/disembark, eval/turn-plan (phase plan + intents).

import { add, dist, gdFormat, gdMin, mulS, normalized, snapped, str, sub, vec, veq, type V } from '@w40k/engine/compat';
import type { AiContext } from '../context.ts';
import { NotPortedError } from '../context.ts';
import { gdFloat, gdInt, get, has, isEmpty, stableSort, type Dict } from '../gd.ts';
import { getParam } from '../params.ts';
import { AI_CONSTS } from '../params.defaults.ts';
import { addThinkingStep } from '../records.ts';
import { dn, getEnemyUnits, getObjectives, getUnitsForPlayer, unitHasMeleeWeapons, unitHasRangedWeapons, PIXELS_PER_INCH } from '../util.ts';
import { getAliveModels, getUnitCentroid } from '../eval/damage.ts';
import { getDeadlyDemiseValue, hasDeadlyDemise, isLoneOperativeProtected, isUnitDoomed } from '../eval/abilities.ts';
import { evaluateAllObjectives, objectiveApproachTarget, unitGapToObjectivePx, unitHasModelInControlRange } from '../eval/objectives.ts';
import { getArmyStrategyModifiers, getRoundStrategyModifiers } from '../eval/strategy.ts';
import { getMaxWeaponRange } from './formations.ts';
import { getNearestEnemyForCharge } from '../decide.ts';
import { buildPhasePlan, engagementRangePx, finalizeMovementDecision, getChargeIntent, getPhasePlan } from '../eval/turn-plan.ts';
import { assignUnitsToObjectives, type MovableUnits } from '../eval/assignment.ts';
import { calculateEnemyThreatData, evaluatePositionThreat, getFactionAggression, isMeleeSeeker } from '../eval/threat.ts';
import { buildPrimaryAwareness, buildSecondaryAwareness } from '../eval/awareness.ts';
import {
  findBestHalfRangePosition,
  findFiringPositionTowardObjective,
  getClosestEnemyDistanceInches,
  getEnemiesInWeaponRange,
  getLoneOperativeSafePosition,
  getNearestEnemyCentroid,
  getUnitHalfRangeData,
  getUnitHeavyWeaponData,
  nearestObjectivePos,
  shouldHoldForHeavyBonus,
  shouldHoldForShooting,
} from '../eval/shoot-range.ts';
import { computeMovementTowardTarget, destinationsCentroid, destinationsMaxMoveInches, projectedMoveEnd } from '../move/compute.ts';
import { decideEngagedUnit } from './engaged.ts';
import { decideReservesArrival } from './reserves.ts';
import { decideTransportDisembark } from './disembark.ts';

/**
 * Diagnostic seam (oracle harness only): replace the battle-plan assignment
 * with recorded data so the per-unit execution can be measured on its own.
 * Never set in play.
 */
export const movementDiagnostics: { assign?: (c: AiContext, snapshot: Dict, movable: Dict, player: number) => Dict } = {};

const CHARGE_BLEND_WEIGHTS = AI_CONSTS.CHARGE_BLEND_WEIGHTS.value as readonly number[];
const BEGIN_TYPES = ['BEGIN_NORMAL_MOVE', 'BEGIN_ADVANCE', 'BEGIN_FALL_BACK', 'REMAIN_STATIONARY'];

const metaOf = (u: unknown): Dict => get(u, 'meta', {}) as Dict;
const statsOf = (u: unknown): Dict => get(metaOf(u), 'stats', {}) as Dict;
const kwOf = (u: unknown): unknown[] => get(metaOf(u), 'keywords', []) as unknown[];
const roundOf = (snapshot: Dict): number => get(get(snapshot, 'meta', {}), 'battle_round', get(snapshot, 'battle_round', 1)) as number;

/** _get_alive_models_with_positions */
export function getAliveModelsWithPositions(_c: AiContext, unit: Dict): Dict[] {
  const out: Dict[] = [];
  for (const m of get(unit, 'models', []) as Dict[]) {
    if (get(m, 'alive', true) && get(m, 'position', null) !== null) out.push(m);
  }
  return out;
}

/** _take_rollout_override: the first unused matching override, marked used (in place). */
export function takeRolloutOverride(c: AiContext, kind: string, player: number, unitId: string, battleRound: number): Dict {
  for (const ov of c.mem.config.rolloutOverrides) {
    if (get(ov, 'used', false)) continue;
    if (str(get(ov, 'kind', '')) !== kind || gdInt(get(ov, 'player', 0)) !== player || str(get(ov, 'unit', '')) !== unitId) continue;
    if (has(ov, 'round') && gdInt(get(ov, 'round', 0)) !== battleRound) continue;
    ov.used = true;
    c.log(`AIDecisionMaker: [ROLLOUT] override applied: ${str(ov)}`);
    return ov;
  }
  return {};
}

/** _objective_pos_by_id */
export function objectivePosById(_c: AiContext, snapshot: Dict, objectiveId: string): V | null {
  for (const od of get(get(snapshot, 'board', {}), 'objectives', []) as Dict[]) {
    if (str(get(od, 'id', '')) !== objectiveId) continue;
    const p = get(od, 'position', null);
    if (p !== null && typeof p === 'object') return vec(gdFloat(get(p, 'x', 0)), gdFloat(get(p, 'y', 0)));
  }
  return null;
}

/**
 * evaluate_proactive_faction_stratagems (:26321). The early return (no
 * implemented faction stratagem for the player: every codex-free game) is
 * ported; the scoring body (_score_faction_stratagem_use :26415, 339 lines,
 * shared by command / shooting / fight) belongs to the session porting the
 * proactive stratagem evaluator and throws until it lands.
 */
export function proactiveFactionStratagems(c: AiContext, _snapshot: Dict, player: number, phaseName: string): Dict {
  const strats = c.stratagems.getImplementedFactionStratagemsForPlayer(player);
  if (strats.length === 0) return {};
  throw new NotPortedError('S (stratagems)', `evaluate_proactive_faction_stratagems body (_score_faction_stratagem_use), phase ${phaseName}: AI4/AI1 port`);
}

/** _decide_movement */
export function decideMovement(c: AiContext, snapshot: Dict, available: readonly Dict[], player: number): Dict {
  const actionTypes = new Map<string, Dict[]>();
  for (const a of available) {
    const t = str(get(a, 'type', ''));
    if (!actionTypes.has(t)) actionTypes.set(t, []);
    actionTypes.get(t)!.push(a);
  }
  if (actionTypes.has('USE_COMMAND_REROLL') || actionTypes.has('DECLINE_COMMAND_REROLL')) {
    let uid = '';
    if (actionTypes.has('USE_COMMAND_REROLL')) uid = get(actionTypes.get('USE_COMMAND_REROLL')![0], 'actor_unit_id', '');
    else uid = get(actionTypes.get('DECLINE_COMMAND_REROLL')![0], 'actor_unit_id', '');
    return { type: 'DECLINE_COMMAND_REROLL', actor_unit_id: uid, _ai_description: 'Decline Command Re-roll (movement phase fallback)' };
  }
  if (actionTypes.has('CANCEL_KUNNIN_INFILTRATOR')) {
    const ki = actionTypes.get('CANCEL_KUNNIN_INFILTRATOR')![0];
    return { type: 'CANCEL_KUNNIN_INFILTRATOR', actor_unit_id: get(ki, 'actor_unit_id', ''), player, _ai_description: "AI declines Kunnin' Infiltrator redeployment (no placement pathway)" };
  }
  if (actionTypes.has('CONFIRM_UNIT_MOVE')) {
    const a = actionTypes.get('CONFIRM_UNIT_MOVE')![0];
    const uid = get(a, 'actor_unit_id', get(a, 'unit_id', ''));
    return { type: 'CONFIRM_UNIT_MOVE', actor_unit_id: uid, _ai_description: `Confirm move — ${dn(get(get(snapshot, 'units', {}), uid, {}), uid)}` };
  }
  if (actionTypes.has('PLACE_REINFORCEMENT')) {
    const rd = decideReservesArrival(c, snapshot, actionTypes.get('PLACE_REINFORCEMENT')!, player);
    if (!isEmpty(rd)) return rd;
  }
  const dd = decideTransportDisembark(c, snapshot, player);
  if (!isEmpty(dd)) return dd;
  let canBegin = false;
  for (const bt of BEGIN_TYPES) {
    if (actionTypes.has(bt)) {
      canBegin = true;
      break;
    }
  }
  if (canBegin) {
    const md = selectMovementAction(c, snapshot, available, player);
    const mdUid = str(get(md, 'actor_unit_id', ''));
    if (mdUid !== '') {
      const mdPlan = c.mem.caches.turnMovementPlan.get(player) ?? {};
      const mdAssignment = get(get(mdPlan, 'assignments', {}), mdUid, {}) as Dict;
      if (!isEmpty(mdAssignment)) md._ai_assignment = mdAssignment;
    }
    finalizeMovementDecision(c, md, snapshot, player);
    return md;
  }
  return { type: 'END_MOVEMENT', _ai_description: 'End Movement Phase' };
}

/** _select_movement_action */
export function selectMovementAction(c: AiContext, snapshot: Dict, available: readonly Dict[], player: number): Dict {
  const caches = c.mem.caches;
  const persist = c.mem.persist;
  persist.lastUnitOrder = {};
  const movable: Dict = {};
  for (const a of available) {
    const t = str(get(a, 'type', ''));
    if (BEGIN_TYPES.includes(t)) {
      const uid = str(get(a, 'actor_unit_id', get(a, 'unit_id', '')));
      if (uid !== '') {
        if (!has(movable, uid)) movable[uid] = [];
        (movable[uid] as string[]).push(t);
      }
    }
  }
  if (isEmpty(movable)) return { type: 'END_MOVEMENT', _ai_description: 'End Movement Phase' };
  const units = get(snapshot, 'units', {}) as Dict;
  const objectives = getObjectives(snapshot);
  const enemies = getEnemyUnits(snapshot, player);
  const friendly = getUnitsForPlayer(snapshot, player);
  const battleRound = roundOf(snapshot);

  // T7-23: multi-phase plan, once per movement phase.
  if (!(caches.phasePlanBuilt.get(player) ?? false)) {
    caches.phasePlan.set(player, buildPhasePlan(c, snapshot, player));
    caches.phasePlanBuilt.set(player, true);
    caches.phasePlanRound = battleRound;
    const pp = caches.phasePlan.get(player)!;
    const ci = get(pp, 'charge_intent', {}) as Dict;
    const lt = get(pp, 'lock_targets', []) as unknown[];
    if (!isEmpty(ci) || lt.length > 0) {
      const parts: string[] = [];
      if (!isEmpty(ci)) parts.push(gdFormat('%d unit(s) planning to charge', [Object.keys(ci).length]));
      if (lt.length > 0) parts.push(gdFormat('%d enemy shooter(s) to lock in melee', [lt.length]));
      addThinkingStep(c.mem, `Multi-phase plan: ${parts.join(', ')}`);
    }
  }
  // T7-25: secondary awareness fallback build.
  const mvAware = player === 1 ? caches.secondaryAwarenessP1 : caches.secondaryAwarenessP2;
  if (isEmpty(mvAware)) {
    const built = buildSecondaryAwareness(c, snapshot, player);
    if (player === 1) {
      caches.secondaryAwarenessP1 = built;
      caches.secondaryAwarenessRoundP1 = battleRound;
    } else {
      caches.secondaryAwarenessP2 = built;
      caches.secondaryAwarenessRoundP2 = battleRound;
    }
  }
  const mvPrimary = player === 1 ? caches.primaryAwarenessP1 : caches.primaryAwarenessP2;
  if (isEmpty(mvPrimary)) {
    const built = buildPrimaryAwareness(c, snapshot, player);
    if (player === 1) {
      caches.primaryAwarenessP1 = built;
      caches.primaryAwarenessRoundP1 = battleRound;
    } else {
      caches.primaryAwarenessP2 = built;
      caches.primaryAwarenessRoundP2 = battleRound;
    }
  }
  const strat = proactiveFactionStratagems(c, snapshot, player, 'movement');
  if (!isEmpty(strat)) return strat;

  const threatData = calculateEnemyThreatData(c, enemies);
  if (threatData.length > 0) {
    c.log(gdFormat('AIDecisionMaker: Calculated threat data for %d enemy units', [threatData.length]));
    for (const td of threatData) {
      c.log(gdFormat('  Enemy %s: charge_threat=%.1f", shoot_threat=%.1f", value=%.1f', [td.unit_id, (td.charge_threat_px as number) / PIXELS_PER_INCH, (td.shoot_threat_px as number) / PIXELS_PER_INCH, td.unit_value]));
    }
  }

  // COORD-4: build or reuse the persistent battle plan.
  const stored = caches.turnMovementPlan.get(player) ?? {};
  let needPlan = true;
  let replanReason = '';
  if (!isEmpty(stored) && get(stored, 'round', -1) === battleRound) {
    needPlan = false;
    for (const uid of Object.keys(movable)) {
      const mt = movable[uid] as string[];
      if (mt.includes('BEGIN_FALL_BACK') && !mt.includes('BEGIN_NORMAL_MOVE')) continue;
      const uname = dn(get(units, uid, {}), uid);
      if (!has(get(stored, 'assignments', {}), uid)) {
        needPlan = true;
        replanReason = `${uname} became movable after the plan was made`;
        break;
      }
      if (has(get(stored, 'consumed', {}), uid)) {
        needPlan = true;
        replanReason = `${uname} is movable again after already acting`;
        break;
      }
    }
  }
  let assignments: Dict;
  if (needPlan) {
    const objEvals = evaluateAllObjectives(c, snapshot, objectives, player, enemies, friendly, battleRound);
    assignments = movementDiagnostics.assign !== undefined
      ? movementDiagnostics.assign(c, snapshot, movable, player)
      : assignUnitsToObjectives(c, snapshot, movable as MovableUnits, objEvals, objectives, enemies, friendly, player, battleRound, threatData);
    const priorReplans = gdInt(get(stored, 'replans', -1));
    const announce: Dict = {
      strategy_label: str(getRoundStrategyModifiers(c, battleRound).label ?? ''),
      archetype_label: str(getArmyStrategyModifiers(c, snapshot, player).label ?? ''),
      stakes: persist.lastVpStakesLine,
      charge_lines: [],
      lock_line: '',
    };
    const planCi = get(getPhasePlan(c, player), 'charge_intent', {}) as Dict;
    for (const ciUid of Object.keys(planCi)) {
      const ci = planCi[ciUid] as Dict;
      const ciName = dn(get(units, ciUid, {}), ciUid);
      (announce.charge_lines as string[]).push(gdFormat('  Charge intent: %s → %s (%.1f" away)', [ciName, get(ci, 'target_name', '?'), gdFloat(get(ci, 'distance_inches', 0.0))]));
    }
    const planLt = get(getPhasePlan(c, player), 'lock_targets', []) as string[];
    if (planLt.length > 0) {
      const names = planLt.map((lt) => dn(get(units, lt, {}), lt));
      announce.lock_line = `  Tie up in melee: ${names.slice(0, 4).join(', ')} (dangerous shooters)`;
    }
    caches.turnMovementPlan.set(player, { round: battleRound, assignments, consumed: {}, replans: priorReplans + 1, announce });
    if (replanReason !== '') {
      addThinkingStep(c.mem, `Re-planning movement: ${replanReason}`);
      caches.movementPlanLogged = false;
    }
  } else {
    assignments = get(stored, 'assignments', {}) as Dict;
  }

  // PHASE 3: execute.
  let engaged: string[] = [];
  let assigned: string[] = [];
  for (const uid of Object.keys(movable)) {
    const mt = movable[uid] as string[];
    if (mt.includes('BEGIN_FALL_BACK') && !mt.includes('BEGIN_NORMAL_MOVE')) engaged.push(uid);
    else assigned.push(uid);
  }
  if (!caches.movementPlanLogged) {
    caches.movementPlanLogged = true;
    logMovementPlan(c, snapshot, assignments, engaged, threatData, Object.keys(movable).length, battleRound, player);
  }

  for (const uid of engaged) {
    const unit = get(units, uid, {}) as Dict;
    const d = decideEngagedUnit(c, unit, uid, dn(unit, uid), movable[uid] as string[], objectives, enemies, snapshot, player);
    if (!isEmpty(d)) return d;
  }

  stableSort(assigned, (a, b) => {
    const ua = get(units, a, {}) as Dict;
    const ub = get(units, b, {}) as Dict;
    const ta = moveTier(c, ua);
    const tb = moveTier(c, ub);
    if (ta !== tb) return ta < tb;
    const ca = getUnitCentroid(ua);
    const cb = getUnitCentroid(ub);
    if (ca !== null && cb !== null) {
      if (player === 2) {
        if (Math.abs(ca.y - cb.y) > 80.0) return ca.y < cb.y;
      } else if (Math.abs(ca.y - cb.y) > 80.0) return ca.y > cb.y;
    }
    return gdFloat(get(get(assignments, a, {}), 'score', 0.0)) > gdFloat(get(get(assignments, b, {}), 'score', 0.0));
  });

  persist.lastUnitOrder = buildMoveOrder(c, snapshot, engaged, assigned, assignments, player);
  const focus = persist.suggestFocusUnitId;
  if (focus !== '') {
    if (engaged.includes(focus)) {
      engaged = [focus];
      assigned = [];
    } else if (assigned.includes(focus)) {
      engaged = [];
      assigned = [focus];
    }
    if (engaged.length + assigned.length === 1) c.log(`AIDecisionMaker: [MOVE-ORDER] suggestion focused on ${focus} (not the next unit to move)`);
  }

  for (const unitId of assigned) {
    const r = decideAssignedUnit(c, snapshot, unitId, movable[unitId] as string[], assignments, objectives, enemies, threatData, battleRound, player);
    if (r !== null) return r;
  }
  return { type: 'END_MOVEMENT', _ai_description: 'End Movement Phase' };
}

/** The once-per-phase "Movement plan" thinking card (:7051-7130). */
function logMovementPlan(c: AiContext, snapshot: Dict, assignments: Dict, engaged: string[], threatData: Dict[], movableCount: number, battleRound: number, player: number): void {
  const units = get(snapshot, 'units', {}) as Dict;
  const parts: string[] = [];
  if (engaged.length > 0) parts.push(gdFormat('%d engaged (must fall back or fight)', [engaged.length]));
  const counts = new Map<string, number>([['hold', 0], ['move', 0], ['advance', 0], ['screen', 0], ['block', 0], ['attack', 0]]);
  for (const uid of Object.keys(assignments)) {
    const act = str(get(assignments[uid], 'action', 'move'));
    counts.set(act, (counts.get(act) ?? 0) + 1);
  }
  const moveParts: string[] = [];
  for (const [k, n] of counts) if (n > 0) moveParts.push(gdFormat('%d %s', [n, k]));
  if (moveParts.length > 0) parts.push(moveParts.join(', '));
  if (threatData.length > 0) parts.push(gdFormat('avoiding %d threat zones', [threatData.length]));
  const ta = get(c.mem.caches.turnMovementPlan.get(player) ?? {}, 'announce', {}) as Dict;
  const stance: string[] = [];
  if (str(get(ta, 'strategy_label', '')) !== '') stance.push(str(ta.strategy_label));
  if (str(get(ta, 'archetype_label', '')) !== '') stance.push(`${str(ta.archetype_label)} army`);
  addThinkingStep(c.mem, gdFormat('Movement plan (Round %d%s): %d units — %s', [battleRound, stance.length > 0 ? ', ' + stance.join(' / ') : '', movableCount, parts.join('; ')]));
  if (str(get(ta, 'stakes', '')) !== '') {
    const stakes = str(ta.stakes);
    const pre = 'VP stakes this round ';
    addThinkingStep(c.mem, `  Playing for: ${stakes.startsWith(pre) ? stakes.slice(pre.length) : stakes}`);
  }
  for (const line of get(ta, 'charge_lines', []) as unknown[]) addThinkingStep(c.mem, str(line));
  if (str(get(ta, 'lock_line', '')) !== '') addThinkingStep(c.mem, str(ta.lock_line));
  const planUids = Object.keys(assignments);
  stableSort(planUids, (a, b) => gdFloat(get(assignments[a], 'score', 0.0)) > gdFloat(get(assignments[b], 'score', 0.0)));
  let logged = 0;
  for (const pu of planUids) {
    if (logged >= 12) {
      addThinkingStep(c.mem, gdFormat('  … and %d more unit assignments', [planUids.length - logged]));
      break;
    }
    const pa = assignments[pu] as Dict;
    const pUnit = get(units, pu, {});
    const pName = dn(pUnit, pu);
    const pOc = gdInt(get(get(get(pUnit, 'meta', {}), 'stats', {}), 'objective_control', 1));
    const pObj = str(get(pa, 'objective_id', ''));
    let pDistIn = gdFloat(get(pa, 'distance', 0.0)) / PIXELS_PER_INCH;
    if (has(pa, 'gap_inches') && get(pa, 'action', '') !== 'attack') pDistIn = gdFloat(pa.gap_inches);
    const pAction = str(get(pa, 'action', 'move')).toUpperCase();
    const pReason = get(pa, 'reason', '');
    let line: string;
    if (get(pa, 'action', '') === 'attack') line = gdFormat('  %s (OC%d): ATTACK %s, %.1f" away — %s', [pName, pOc, get(pa, 'attack_target_name', '?'), pDistIn, pReason]);
    else if (['screen_denial', 'screen_protect', 'corridor_block'].includes(pObj)) line = gdFormat('  %s (OC%d): %s — %s', [pName, pOc, pAction, pReason]);
    else if (pObj === 'none' || pObj === '') line = gdFormat('  %s (OC%d): %s — %s', [pName, pOc, pAction, pReason]);
    else line = gdFormat('  %s (OC%d): %s %s, %.1f" away — %s', [pName, pOc, pAction, pObj, pDistIn, pReason]);
    addThinkingStep(c.mem, line);
    logged += 1;
  }
  for (const eu of engaged) addThinkingStep(c.mem, `  ${dn(get(units, eu, {}), eu)}: ENGAGED — will decide fall back vs hold`);
}

/** The per-unit body of the assigned-unit loop (:7180-7675); null = `continue` / nothing chosen. */
function decideAssignedUnit(c: AiContext, snapshot: Dict, unitId: string, moveTypes: string[], assignments: Dict, objectives: V[], enemies: Dict,
  threatData: Dict[], battleRound: number, player: number): Dict | null {
  const units = get(snapshot, 'units', {}) as Dict;
  const unit = get(units, unitId, {}) as Dict;
  const unitName = dn(unit, unitId);
  let assignment = get(assignments, unitId, {}) as Dict;
  const roMove = takeRolloutOverride(c, 'move', player, str(unitId), gdInt(battleRound));
  if (!isEmpty(roMove)) {
    const roPos = objectivePosById(c, snapshot, str(get(roMove, 'objective', '')));
    if (roPos !== null) {
      assignment = { ...assignment };
      assignment.action = str(get(roMove, 'mode', 'move'));
      assignment.objective_id = str(get(roMove, 'objective', ''));
      assignment.objective_pos = roPos;
      const roC = getUnitCentroid(unit);
      assignment.distance = roC !== null ? dist(roC, roPos) : 0.0;
      assignment.reason = 'ROLLOUT override';
      assignments[unitId] = assignment;
    } else {
      roMove.noop = true;
      c.log(`AIDecisionMaker: [ROLLOUT] move override for ${unitId} names unknown objective ${str(get(roMove, 'objective', ''))} — AI choice kept`);
    }
  }
  const assignedObjPos = get(assignment, 'objective_pos', null) as V | null;
  const assignedObjId = get(assignment, 'objective_id', '');
  let assignmentAction = str(get(assignment, 'action', 'move'));
  if (has(assignment, 'coordination_note')) addThinkingStep(c.mem, `${unitName}: ${str(assignment.coordination_note)}`);

  // HOLD
  if (assignmentAction === 'hold' && moveTypes.includes('REMAIN_STATIONARY')) {
    const distIn = gdFloat(get(assignment, 'distance', 0.0)) / PIXELS_PER_INCH;
    const reason = get(assignment, 'reason', 'holding objective');
    c.log(gdFormat('AIDecisionMaker: %s holds %s (%s, %.1f" away)', [unitName, assignedObjId, reason, distIn]));
    return { type: 'REMAIN_STATIONARY', actor_unit_id: unitId, _ai_description: gdFormat('%s holds %s (%s)', [unitName, assignedObjId, reason]) };
  }

  // ADVANCE
  if (assignmentAction === 'advance' && moveTypes.includes('BEGIN_ADVANCE')) {
    const moveInches = gdFloat(get(statsOf(unit), 'move', 6));
    const advanceMove = moveInches + 2.0;
    const targetPos = assignedObjPos !== null ? assignedObjPos : nearestObjectivePos(c, getUnitCentroid(unit), objectives);
    const approach = assignedObjPos !== null ? objectiveApproachTarget(c, unit, targetPos) : targetPos;
    const dests = computeMovementTowardTarget(c, unit, unitId, approach, advanceMove, snapshot, enemies, 0.0, threatData, objectives);
    if (!isEmpty(dests)) {
      const reason = get(assignment, 'reason', 'needs extra distance');
      c.log(gdFormat('AIDecisionMaker: %s advances toward %s (%s)', [unitName, assignedObjId, reason]));
      return { type: 'BEGIN_ADVANCE', actor_unit_id: unitId, _ai_model_destinations: dests, _ai_description: gdFormat('%s advances toward %s (%s)', [unitName, assignedObjId, reason]) };
    }
  }

  // ATTACK (COORD-4)
  if (assignmentAction === 'attack') {
    const atkTargetId = str(get(assignment, 'attack_target_id', ''));
    const atkTarget = get(enemies, atkTargetId, {}) as Dict;
    const atkCentroid = !isEmpty(atkTarget) ? getUnitCentroid(atkTarget) : null;
    const atkUnitCentroid = getUnitCentroid(unit);
    if (atkCentroid === null || getAliveModels(atkTarget).length === 0) {
      addThinkingStep(c.mem, gdFormat('%s: attack target %s is gone — falling back to %s', [unitName, get(assignment, 'attack_target_name', atkTargetId), assignedObjId]));
      assignmentAction = 'move';
    } else if (atkUnitCentroid !== null) {
      const atkMove = gdFloat(get(statsOf(unit), 'move', 6));
      const atkDistIn = dist(atkUnitCentroid, atkCentroid) / PIXELS_PER_INCH;
      const atkName = get(assignment, 'attack_target_name', atkTargetId);
      const atkReason = get(assignment, 'reason', 'seeking melee');
      if (get(assignment, 'attack_advance', false) && moveTypes.includes('BEGIN_ADVANCE')) {
        const adv = computeMovementTowardTarget(c, unit, unitId, atkCentroid, atkMove + 2.0, snapshot, enemies, 0.0, [], objectives);
        if (!isEmpty(adv)) {
          c.log(gdFormat('AIDecisionMaker: [MELEE-AGGRESSION] %s ADVANCES to attack %s (%.1f" away)', [unitName, atkName, atkDistIn]));
          return { type: 'BEGIN_ADVANCE', actor_unit_id: unitId, _ai_model_destinations: adv, _ai_description: gdFormat('%s advances to attack %s (%.1f" away — %s)', [unitName, atkName, atkDistIn, atkReason]) };
        }
      }
      if (moveTypes.includes('BEGIN_NORMAL_MOVE')) {
        const atk = computeMovementTowardTarget(c, unit, unitId, atkCentroid, atkMove, snapshot, enemies, 0.0, [], objectives);
        if (!isEmpty(atk)) {
          c.log(gdFormat('AIDecisionMaker: [MELEE-AGGRESSION] %s moves to attack %s (%.1f" away)', [unitName, atkName, atkDistIn]));
          return { type: 'BEGIN_NORMAL_MOVE', actor_unit_id: unitId, _ai_model_destinations: atk, _ai_description: gdFormat('%s moves to attack %s (%.1f" away — %s)', [unitName, atkName, atkDistIn, atkReason]) };
        }
      }
      addThinkingStep(c.mem, gdFormat('%s: no valid path to attack %s — falling back to %s', [unitName, atkName, assignedObjId]));
      assignmentAction = 'move';
    }
  }

  // SCREEN
  if (assignmentAction === 'screen' && moveTypes.includes('BEGIN_NORMAL_MOVE')) {
    const moveInches = gdFloat(get(statsOf(unit), 'move', 6));
    const sc = getUnitCentroid(unit);
    const st = assignedObjPos;
    if (st !== null && sc !== null) {
      if (dist(sc, st) <= engagementRangePx(c)) {
        if (moveTypes.includes('REMAIN_STATIONARY')) {
          const reason = get(assignment, 'reason', 'screening position reached');
          c.log(gdFormat('AIDecisionMaker: [SCREEN] %s at screening position (%.1f" away)', [unitName, dist(sc, st) / PIXELS_PER_INCH]));
          return { type: 'REMAIN_STATIONARY', actor_unit_id: unitId, _ai_description: gdFormat('%s holds screening position (%s)', [unitName, reason]) };
        }
      }
      const dests = computeMovementTowardTarget(c, unit, unitId, st, moveInches, snapshot, enemies, 0.0, [], objectives);
      if (!isEmpty(dests)) {
        const reason = get(assignment, 'reason', 'screening');
        const distIn = dist(sc, st) / PIXELS_PER_INCH;
        c.log(gdFormat('AIDecisionMaker: [SCREEN] %s moving to screen position (%s, %.1f" away)', [unitName, reason, distIn]));
        return { type: 'BEGIN_NORMAL_MOVE', actor_unit_id: unitId, _ai_model_destinations: dests, _ai_description: gdFormat('%s screens at (%.0f,%.0f) — %s', [unitName, st.x, st.y, reason]) };
      }
    }
  }

  // NORMAL MOVE
  if (moveTypes.includes('BEGIN_NORMAL_MOVE')) {
    const r = decideNormalMove(c, snapshot, unit, unitId, unitName, moveTypes, assignment, assignedObjPos, assignedObjId, objectives, enemies, threatData, player);
    if (r === 'continue') return null;
    if (r !== null) return r;
  }

  if (moveTypes.includes('REMAIN_STATIONARY')) {
    const reason = get(assignment, 'reason', 'no valid move found');
    return { type: 'REMAIN_STATIONARY', actor_unit_id: unitId, _ai_description: gdFormat('%s remains stationary (%s)', [unitName, reason]) };
  }
  return null;
}

/** The NORMAL MOVE branch (:7329-7666). 'continue' = the unit has no centroid (Godot `continue`). */
function decideNormalMove(c: AiContext, snapshot: Dict, unit: Dict, unitId: string, unitName: string, moveTypes: string[], assignment: Dict,
  assignedObjPos: V | null, assignedObjId: unknown, objectives: V[], enemies: Dict, threatData: Dict[], player: number): Dict | null | 'continue' {
  const persist = c.mem.persist;
  const moveInches = gdFloat(get(statsOf(unit), 'move', 6));
  const centroid = getUnitCentroid(unit);
  if (centroid === null) return 'continue';
  const targetPos = assignedObjPos !== null ? assignedObjPos : nearestObjectivePos(c, centroid, objectives);

  const isMelee = isMeleeSeeker(c, unit);
  let holdSkip = false;
  const holdRound = roundOf(snapshot);
  if (isMelee && !isEmpty(enemies)) {
    const nearest = getNearestEnemyForCharge(c, unit, enemies);
    const moveStat = gdFloat(get(statsOf(unit), 'move', 6));
    const isHorde = getAliveModels(unit).length >= 10;
    let limit: number;
    if (holdRound <= 1) limit = isHorde ? 8.0 : moveStat + 14.0;
    else if (holdRound <= 2) limit = isHorde ? 6.0 : moveStat + 12.0;
    else limit = 12.0;
    if (!isEmpty(nearest) && (nearest.distance_inches as number) <= limit) {
      holdSkip = true;
      c.log(gdFormat('AIDecisionMaker: [MELEE-AGGRESSION] %s on objective but enemy %s is %.1f" away (limit=%.0f") — keep moving', [unitName, dn(nearest.enemy_unit, 'enemy'), nearest.distance_inches, limit]));
    } else if (!isEmpty(nearest)) {
      c.log(gdFormat('AIDecisionMaker: [OBJ-PRIORITY] %s holding objective — enemy %s at %.1f" beyond limit %.0f" (round %d)', [unitName, dn(nearest.enemy_unit, 'enemy'), nearest.distance_inches, limit, holdRound]));
    }
  }
  if (!holdSkip && targetPos !== null && unitHasModelInControlRange(c, unit, targetPos)) {
    if (moveTypes.includes('REMAIN_STATIONARY')) {
      const distIn = dist(centroid, targetPos) / PIXELS_PER_INCH;
      c.log(gdFormat('AIDecisionMaker: %s within control range of %s (%.1f"), holding', [unitName, assignedObjId, distIn]));
      return { type: 'REMAIN_STATIONARY', actor_unit_id: unitId, _ai_description: gdFormat('%s holds %s (%.1f" away)', [unitName, assignedObjId, distIn]) };
    }
  }

  // AI-TACTIC-4: threat-aware hold (pure ranged units only).
  const aggression = getFactionAggression(c, snapshot, player);
  if (threatData.length > 0 && moveTypes.includes('REMAIN_STATIONARY') && aggression <= 1.2) {
    const hasR = unitHasRangedWeapons(unit);
    const hasM = unitHasMeleeWeapons(unit);
    if (hasR && !hasM && targetPos !== null) {
      const cur = evaluatePositionThreat(c, centroid, threatData, unit);
      const moveDir = dist(centroid, targetPos) > 1.0 ? normalized(sub(targetPos, centroid)) : vec(0, 0);
      const estDest = add(centroid, mulS(moveDir, gdMin(moveInches * PIXELS_PER_INCH, dist(centroid, targetPos))));
      const dst = evaluatePositionThreat(c, estDest, threatData, unit);
      if ((cur.charge_threat as number) < 0.5 && (dst.charge_threat as number) >= 3.0) {
        const maxWr = getMaxWeaponRange(unit);
        let hasTargets = false;
        for (const eid of Object.keys(enemies)) {
          const ec = getUnitCentroid(enemies[eid] as Dict);
          if (ec !== null && dist(centroid, ec) <= maxWr * PIXELS_PER_INCH) {
            hasTargets = true;
            break;
          }
        }
        if (hasTargets) {
          c.log(gdFormat('AIDecisionMaker: %s avoiding charge danger — staying to shoot (charge threat would increase from %.1f to %.1f)', [unitName, cur.charge_threat, dst.charge_threat]));
          return { type: 'REMAIN_STATIONARY', actor_unit_id: unitId, _ai_description: `${unitName} holds position (avoiding charge threat, has shooting targets)` };
        }
      }
    }
  }

  // MOV-1: shooting range consideration.
  let hasRanged = unitHasRangedWeapons(unit);
  let maxRangeIn = hasRanged ? getMaxWeaponRange(unit) : 0.0;
  const td = get(unit, 'transport_data', {});
  if ((get(td, 'embarked_units', []) as unknown[]).length > 0) {
    maxRangeIn = 0.0;
    hasRanged = false;
  }
  if (gdFloat(get(td, 'capacity', 0)) > 0 && kwOf(unit).includes('VEHICLE') && unitHasMeleeWeapons(unit)) {
    maxRangeIn = 0.0;
    hasRanged = false;
  }
  if (hasRanged && moveTypes.includes('REMAIN_STATIONARY')) {
    if (shouldHoldForShooting(c, unit, centroid, targetPos, maxRangeIn, enemies, moveInches, assignment)) {
      const inRange = getEnemiesInWeaponRange(c, centroid, maxRangeIn, enemies);
      return { type: 'REMAIN_STATIONARY', actor_unit_id: unitId, _ai_description: gdFormat('%s holds position for shooting (%d targets in %.0f" range, obj %s too far)', [unitName, inRange.length, maxRangeIn, assignedObjId]) };
    }
  }
  // T7-26: Heavy.
  if (hasRanged && moveTypes.includes('REMAIN_STATIONARY')) {
    const heavy = getUnitHeavyWeaponData(c, unit);
    if (shouldHoldForHeavyBonus(c, unit, centroid, targetPos, enemies, moveInches, assignment, heavy)) {
      return { type: 'REMAIN_STATIONARY', actor_unit_id: unitId, _ai_description: gdFormat('%s holds for Heavy weapon bonus (+1 to hit, %.1f extra expected hits, obj %s)', [unitName, heavy.total_expected_extra_hits, assignedObjId]) };
    }
  }
  // T7-11: Lone Operative.
  if (isLoneOperativeProtected(unit)) {
    const closest = getClosestEnemyDistanceInches(c, centroid, enemies);
    const safe = 12.0;
    if (closest >= 0.0 && closest < safe + moveInches) {
      const retreat = getLoneOperativeSafePosition(c, centroid, moveInches, enemies, objectives, targetPos);
      if (retreat !== null) {
        const lo = computeMovementTowardTarget(c, unit, unitId, retreat, moveInches, snapshot, enemies, 0.0, threatData, objectives);
        if (!isEmpty(lo)) {
          c.log(gdFormat('AIDecisionMaker: [T7-11] %s (Lone Operative) retreating to maintain >12" distance (closest enemy: %.1f")', [unitName, closest]));
          return { type: 'BEGIN_NORMAL_MOVE', actor_unit_id: unitId, _ai_model_destinations: lo, _ai_description: gdFormat('%s retreats (Lone Operative protection, closest enemy: %.1f")', [unitName, closest]) };
        }
      } else if (closest > safe && moveTypes.includes('REMAIN_STATIONARY')) {
        c.log(gdFormat('AIDecisionMaker: [T7-11] %s (Lone Operative) holds position (safe at %.1f" from enemies)', [unitName, closest]));
        return { type: 'REMAIN_STATIONARY', actor_unit_id: unitId, _ai_description: gdFormat('%s holds (Lone Operative safe at %.1f" from enemies)', [unitName, closest]) };
      }
    }
  }
  // T7-11: Deadly Demise.
  const kws = kwOf(unit);
  if ((kws.includes('VEHICLE') || kws.includes('MONSTER')) && hasDeadlyDemise(unit) && isUnitDoomed(unit)) {
    const ddTarget = getNearestEnemyCentroid(c, centroid, enemies);
    if (ddTarget !== null) {
      const dd = computeMovementTowardTarget(c, unit, unitId, ddTarget, moveInches, snapshot, enemies, 0.0, [], objectives);
      if (!isEmpty(dd)) {
        const ddVal = getDeadlyDemiseValue(unit);
        const dEn = dist(centroid, ddTarget) / PIXELS_PER_INCH;
        c.log(gdFormat('AIDecisionMaker: [T7-11] %s (Deadly Demise D%d, doomed) moving toward enemies (%.1f" away)', [unitName, ddVal, dEn]));
        return { type: 'BEGIN_NORMAL_MOVE', actor_unit_id: unitId, _ai_model_destinations: dd, _ai_description: gdFormat('%s charges toward enemies (Deadly Demise D%d, doomed, %.1f" away)', [unitName, ddVal, dEn]) };
      }
    }
  }

  // T7-23: charge-intent-aware target.
  persist.moveShapeNotes = [];
  const objAim = targetPos !== null ? objectiveApproachTarget(c, unit, targetPos) : targetPos;
  let moveTarget = objAim;
  const chargeIntent = getChargeIntent(c, unitId);
  let steerCentroid: V | null = null;
  let steerName = '';
  const reachIn = gdFloat(getParam(c.mem, 'CHARGE_BLEND_REACH_INCHES'));
  if (!isEmpty(chargeIntent)) {
    const ctId = str(get(chargeIntent, 'target_id', ''));
    if (ctId !== '' && has(enemies, ctId)) {
      const cc = getUnitCentroid(enemies[ctId] as Dict);
      const ctName = str(get(chargeIntent, 'target_name', ctId));
      if (cc !== null) {
        const distToCharge = dist(centroid, cc) / PIXELS_PER_INCH;
        if (distToCharge <= moveInches + 12.0) {
          if (targetPos === null) {
            moveTarget = cc;
            steerCentroid = cc;
            steerName = ctName;
            persist.moveShapeNotes.push(gdFormat('Heads for its planned charge on %s (%.1f" away) — no objective to balance it against', [ctName, distToCharge]));
          } else {
            const objEnd = projectedMoveEnd(c, centroid, objAim as V, moveInches);
            const objEndDist = dist(objEnd, cc) / PIXELS_PER_INCH;
            if (objEndDist <= reachIn) {
              c.log(gdFormat('AIDecisionMaker: [PHASE-PLAN] %s objective move already ends %.1f" from charge target %s — no steer', [unitName, objEndDist, ctName]));
              persist.moveShapeNotes.push(gdFormat('Planned charge on %s: the straight objective move already ends %.1f" from it, so no steering needed', [ctName, objEndDist]));
            } else {
              let steered = false;
              let lastEnd = objEndDist;
              for (const w of CHARGE_BLEND_WEIGHTS) {
                const blended = add(mulS(cc, w), mulS(objAim as V, 1.0 - w));
                const endDist = dist(projectedMoveEnd(c, centroid, blended, moveInches), cc) / PIXELS_PER_INCH;
                lastEnd = endDist;
                if (endDist <= reachIn) {
                  moveTarget = blended;
                  steerCentroid = cc;
                  steerName = ctName;
                  steered = true;
                  c.log(gdFormat('AIDecisionMaker: [PHASE-PLAN] %s blending movement %d%% toward charge target %s (ends %.1f" from it)', [unitName, gdInt(w * 100.0), ctName, endDist]));
                  persist.moveShapeNotes.push(gdFormat('Steered %d%% toward its planned charge on %s so it ends %.1f" away (straight to the objective would end %.1f" away, needs ≤%.0f")', [gdInt(w * 100.0), ctName, endDist, objEndDist, reachIn]));
                  break;
                }
              }
              if (!steered) {
                c.log(gdFormat('AIDecisionMaker: [PHASE-PLAN] %s NOT steering toward charge target %s — best steer ends %.1f" away (needs <= %.0f")', [unitName, ctName, lastEnd, reachIn]));
                persist.moveShapeNotes.push(gdFormat('Planned charge on %s is out of reach this turn (even steering %d%% toward it ends %.1f" away, needs ≤%.0f") — heads straight for the objective', [ctName, gdInt(CHARGE_BLEND_WEIGHTS[CHARGE_BLEND_WEIGHTS.length - 1] * 100.0), lastEnd, reachIn]));
              }
            }
          }
        }
      }
    }
  }

  // T7-30: half range.
  if (isEmpty(chargeIntent)) {
    const hr = getUnitHalfRangeData(c, unit);
    if (hr.has_bonus && (hr.total_benefit as number) >= getParam(c.mem, 'HALF_RANGE_MIN_BENEFIT')) {
      const hrPos = findBestHalfRangePosition(c, centroid, enemies, hr, snapshot, unit);
      if (hrPos !== null) {
        if (moveTarget !== null) moveTarget = add(mulS(hrPos, getParam(c.mem, 'HALF_RANGE_MOVE_BLEND')), mulS(moveTarget, 1.0 - getParam(c.mem, 'HALF_RANGE_MOVE_BLEND')));
        else moveTarget = hrPos;
        const hrDist = dist(centroid, hrPos) / PIXELS_PER_INCH;
        const names: string[] = [];
        for (const wd of hr.weapons as Dict[]) {
          let label = str(wd.name);
          if ((wd.rapid_fire as number) > 0) label += gdFormat(' (RF%d)', [wd.rapid_fire]);
          if ((wd.melta as number) > 0) label += gdFormat(' (Melta%d)', [wd.melta]);
          names.push(label);
        }
        c.log(gdFormat('AIDecisionMaker: [T7-30] %s blending movement toward half range (%.1f" away) for %s', [unitName, hrDist, names.join(', ')]));
      }
    }
  }

  // T7-14: firing position preservation.
  if (hasRanged && isEmpty(chargeIntent) && maxRangeIn > 0.0) {
    const inRangeNow = getEnemiesInWeaponRange(c, centroid, maxRangeIn, enemies);
    if (inRangeNow.length > 0 && moveTarget !== null) {
      const moveDir = dist(centroid, moveTarget) > 1.0 ? normalized(sub(moveTarget, centroid)) : vec(0, 0);
      const estPos = add(centroid, mulS(moveDir, gdMin(moveInches * PIXELS_PER_INCH, dist(centroid, moveTarget))));
      const atDest = getEnemiesInWeaponRange(c, estPos, maxRangeIn, enemies);
      if (atDest.length === 0) {
        const firing = findFiringPositionTowardObjective(c, centroid, moveTarget, maxRangeIn, inRangeNow, moveInches);
        if (firing !== null) {
          moveTarget = add(mulS(firing, getParam(c.mem, 'FIRING_POSITION_BLEND')), mulS(moveTarget, 1.0 - getParam(c.mem, 'FIRING_POSITION_BLEND')));
          c.log(gdFormat('AIDecisionMaker: [T7-14] %s blending movement to maintain %.0f" weapon range (%d targets in range)', [unitName, maxRangeIn, inRangeNow.length]));
        }
      }
    }
  }

  let dests = computeMovementTowardTarget(c, unit, unitId, moveTarget, moveInches, snapshot, enemies, maxRangeIn, threatData, objectives);

  // T7-23 follow-through.
  if (steerCentroid !== null && targetPos !== null && !vEq(moveTarget, targetPos) && !isEmpty(dests)) {
    const steeredEnd = destinationsCentroid(c, dests);
    const steeredEndDist = steeredEnd !== null ? dist(steeredEnd, steerCentroid) / PIXELS_PER_INCH : Infinity;
    if (steeredEndDist > reachIn) {
      c.log(gdFormat('AIDecisionMaker: [PHASE-PLAN] %s steered move ends %.1f" from %s after adjustments — re-planning straight to objective', [unitName, steeredEndDist, steerName]));
      const steerNotes = persist.moveShapeNotes.slice();
      persist.moveShapeNotes = [];
      const straight = computeMovementTowardTarget(c, unit, unitId, targetPos, moveInches, snapshot, enemies, maxRangeIn, threatData, objectives);
      if (!isEmpty(straight)) {
        dests = straight;
        steerCentroid = null;
        persist.moveShapeNotes.unshift(gdFormat('Dropped the steer toward its planned charge on %s: after the adjustments below it would only have ended %.1f" away (needs ≤%.0f"), so it heads straight for the objective', [steerName, steeredEndDist, reachIn]));
      } else persist.moveShapeNotes = steerNotes;
    }
  }

  if (!isEmpty(dests)) {
    const objDistIn = targetPos !== null ? unitGapToObjectivePx(c, unit, targetPos) / PIXELS_PER_INCH : 0.0;
    let reason = str(get(assignment, 'reason', 'moving to objective'));
    if (steerCentroid !== null) reason = `${reason}, steering toward charge target ${steerName}`;
    c.log(gdFormat('AIDecisionMaker: %s moving toward %s (%s, M: %.0f")', [unitName, assignedObjId, reason, moveInches]));
    const movedIn = destinationsMaxMoveInches(c, getAliveModelsWithPositions(c, unit), dests);
    if (movedIn >= 0.0 && movedIn < moveInches - 0.5 && objDistIn > movedIn + 0.5 && persist.moveShapeNotes.length > 0) {
      persist.moveShapeNotes.push(gdFormat('Net result: moves %.1f" of its %.0f" this turn', [movedIn, moveInches]));
    }
    for (const n of persist.moveShapeNotes) addThinkingStep(c.mem, `${unitName} move: ${n}`);
    return {
      type: 'BEGIN_NORMAL_MOVE',
      actor_unit_id: unitId,
      _ai_model_destinations: dests,
      _ai_move_adjustments: persist.moveShapeNotes.slice(),
      _ai_description: gdFormat('%s moves toward %s (%s, obj: %.1f" away)', [unitName, assignedObjId, reason, objDistIn]),
    };
  }
  c.log(gdFormat('AIDecisionMaker: %s cannot find valid move toward %s', [unitName, assignedObjId]));
  return null;
}

/** Godot `a != b` on Vector2 that may be Vector2.INF (null). */
function vEq(a: V | null, b: V | null): boolean {
  if (a === null || b === null) return a === b;
  return veq(a, b);
}

/** _move_tier */
export function moveTier(_c: AiContext, unit: Dict): number {
  if (get(unit, 'disembarked_this_phase', false)) return 0;
  if (gdFloat(get(get(unit, 'transport_data', {}), 'capacity', 0)) > 0 && kwOf(unit).includes('VEHICLE')) return 2;
  return 1;
}

/** _build_move_order */
export function buildMoveOrder(c: AiContext, snapshot: Dict, engaged: readonly string[], assigned: readonly string[], assignments: Dict, player: number): Dict {
  const units = get(snapshot, 'units', {}) as Dict;
  let front = -Infinity;
  for (const uid of assigned) {
    const ce = getUnitCentroid(get(units, uid, {}) as Dict);
    if (ce !== null) front = Math.max(front, player !== 2 ? ce.y : -ce.y);
  }
  const entries: Dict[] = [];
  for (const uid of [...engaged, ...assigned]) {
    const u = get(units, uid, {}) as Dict;
    const a = get(assignments, uid, {}) as Dict;
    const isEng = engaged.includes(uid);
    const ce = getUnitCentroid(u);
    let behind = -1.0;
    if (!isEng && ce !== null && front !== -Infinity) behind = (front - (player !== 2 ? ce.y : -ce.y)) / PIXELS_PER_INCH;
    const target = str(get(a, 'action', '')) === 'attack' ? str(get(a, 'attack_target_name', '')) : str(get(a, 'objective_id', ''));
    entries.push({
      unit_id: uid,
      name: dn(u, uid),
      engaged: isEng,
      tier: moveTier(c, u),
      action: isEng ? 'fall back or stay' : str(get(a, 'action', 'move')),
      target: target === 'none' ? '' : target,
      behind_front_in: snapped(behind, 0.1),
      score: snapped(gdFloat(get(a, 'score', 0.0)), 0.01),
    });
  }
  let reason = '';
  if (entries.length === 1) reason = 'it is the only unit left to move';
  else if (entries.length > 0) reason = moveOrderReason(c, entries[0], entries[1], snapshot, player);
  return { order: entries, first_reason: reason, focused: false, first_label: 'Moving first', verb: 'move' };
}

/** _move_order_reason */
export function moveOrderReason(_c: AiContext, a: Dict, b: Dict, snapshot: Dict, _player: number): string {
  if (a.engaged) return 'it is locked in combat — engaged units are decided first (fall back or stay)';
  const ta = gdInt(a.tier);
  const tb = gdInt(b.tier);
  if (ta !== tb) {
    if (ta === 0) return 'it just disembarked — disembarked units move first to clear space around their transport';
    return `${str(b.name)} is a transport — transports move last, once the units around them have cleared`;
  }
  const units = get(snapshot, 'units', {}) as Dict;
  const ca = getUnitCentroid(get(units, str(a.unit_id), {}) as Dict);
  const cb = getUnitCentroid(get(units, str(b.unit_id), {}) as Dict);
  if (ca !== null && cb !== null && Math.abs(ca.y - cb.y) > 80.0) {
    return gdFormat('it is the front-most unit — the AI moves front to back, and it is %.1f" further forward than %s', [Math.abs(ca.y - cb.y) / PIXELS_PER_INCH, b.name]);
  }
  return gdFormat('it is level with %s (within 2"), so the plan\'s priority breaks the tie (%.1f vs %.1f)', [b.name, gdFloat(a.score), gdFloat(b.score)]);
}
