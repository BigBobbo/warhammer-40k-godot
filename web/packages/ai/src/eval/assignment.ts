// Unit-to-objective assignment (AIDecisionMaker.gd :9427-12020) and the melee
// chase gate (:2969-3135): the army-wide movement plan the movement decider
// consumes unit by unit (COORD-4). Ported 1:1:
//   _initial_objective_oc_needs        :9427   initialObjectiveOcNeeds
//   _keeper_release_check              :9477   keeperReleaseCheck
//   _keeper_release_normal_pace        :9544   keeperReleaseNormalPace
//   _keeper_release_primary_counts     :9644   keeperReleasePrimaryCounts
//   _keeper_release_threat             :9685   keeperReleaseThreat
//   _r1sa_race_lost_at                 :9755   r1saRaceLostAt
//   _r1sa_advance_costs_shooting       :9803   r1saAdvanceCostsShooting
//   _r1sa_charge_lost                  :9821   r1saChargeLost
//   _enemy_next_turn_round             :9834   enemyNextTurnRound
//   _lone_trip_fragile                 :9841   loneTripFragile
//   _assign_units_to_objectives        :9856   assignUnitsToObjectives
//   _melee_chase_gate                  :2969   meleeChaseGate
//   _rile_pending_on_selection         :3127   rilePendingOnSelection
//
// Every `score > best` comparison keeps the first (iteration order is Godot's:
// snapshot unit order, candidate order after StableSort, dict insertion
// order). Internal dictionaries are Maps (Godot insertion order for every key
// type, delete + re-insert moves to the end — same as Godot's erase/assign);
// the returned assignments container is a plain object keyed by unit id
// (unit ids are never integer-like) whose values are the `_ai_assignment`
// dicts, built with Godot's key insertion order.
//
// Vector2.INF is `null` (e.g. the "none" fallback assignment's objective_pos).
//
// Codex reach-ins: _rile_pending_on_selection reads OrkAbilities11e through
// the engine's Ork codex port (session Z1: groupHolder / groupHasKeyword /
// armyUsedThisRound).

/* eslint-disable @typescript-eslint/no-explicit-any -- 1:1 port over untyped Godot dictionaries */

import { godotDefect } from '@w40k/engine/engine';
import { add, dist, dot, gdFormat, gdMax, gdMin, isEqualApprox, mulS, normalized, gdRound, str, sub, veq, vec, type V } from '@w40k/engine/compat';
import { hasEffectAdvanceAndCharge } from '@w40k/engine/effects';
import { UnitStatus } from '@w40k/engine/state';
import type { AiContext } from '../context.ts';
import { orks } from '@w40k/engine/codex';

const orkAbilities = orks.orkAbilities;
import { gdFloat, gdInt, get, has, isEmpty, stableSort, truthy, type Dict } from '../gd.ts';
import { getParam, getParamInt } from '../params.ts';
import { tAdd, tMul } from '../records.ts';
import { AI_CONSTS } from '../params.defaults.ts';
import { getNearestEnemyForCharge } from '../decide.ts';
import { getAliveModels, getModelPosition, getUnitCentroid } from './damage.ts';
import { unitHasAbilityContaining } from './abilities.ts';
import { applyArmyArchetypeToStrategy, getArmyStrategyModifiers, getRoundStrategyModifiers } from './strategy.ts';
import {
  armyPerModelOcScale,
  estimateObjectiveVpValue,
  getPrimaryAwareness,
  getSecondaryAwareness,
  heldDupMm,
  heldDupObjectiveAt,
  objGapPx,
  objectiveApproachTarget,
  type ObjectiveEvaluation,
  unitAliveOc,
  unitGapToObjectivePx,
  unitHasModelInControlRange,
  unitInObjectiveRange,
  unitOcAtPosition,
  unitOnObjective,
} from './objectives.ts';
import { getMaxWeaponRange } from '../phases/formations.ts';
import { planLogOnce, planObjectiveEarmarkBonus, planUnitIsScreening } from '../plans/consume.ts';
import { BOARD_HEIGHT_PX, BOARD_WIDTH_PX, CHARGE_RANGE_PX, OBJECTIVE_CONTROL_RANGE_PX, PIXELS_PER_INCH, dn, isMeleeFocusedUnit, unitHasMeleeWeapons, unitHasRangedWeapons } from '../util.ts';
// Sibling slices (module map, AI3 movement port).
import {
  advBandIn,
  advFaceProbs,
  advanceReachChance,
  arrivalText,
  captureArrival,
  longTripAdvanceSavesTurn,
  riEnemyNextMoveOc,
  riPartOn,
  riQuarterVp,
  shouldUnitAdvance,
  shouldUnitAdvanceLongTrip,
} from './advance.ts';
import { findBestRemainingObjective, getEnemiesInWeaponRange, getObjEvalById } from './shoot-range.ts';
import { evaluatePositionThreat, getFactionAggression, hiddenGainValue, isMeleeSeeker, overwatchExposurePenalty, screenSpacingPx, screenWidestPassableGapInches, widestEnemyBaseInches } from './threat.ts';
import { calculateCorridorBlockingPositions, calculateDenialPositions, computeScreenPosition, getEnemyReserves, isScreeningCandidate } from '../move/screening.ts';
import { getCoveredQuarters, getTableQuarter } from './awareness.ts';
import { getChargeIntent, getMovementIntents, getPhasePlan } from './turn-plan.ts';

const MAX_BATTLE_ROUNDS_AI = AI_CONSTS.MAX_BATTLE_ROUNDS_AI.value as number;
const FAR_TRIP_HELP_MOVES = AI_CONSTS.FAR_TRIP_HELP_MOVES.value as number;
const CORRIDOR_BLOCK_MIN_GAP_PX = AI_CONSTS.CORRIDOR_BLOCK_MIN_GAP_PX.value as number;

/** unit_id -> available move types (Dict or Map, as the movement decider builds it). */
export type MovableUnits = { [id: string]: readonly string[] } | ReadonlyMap<string, readonly string[]>;

const BOARD_CENTER: V = vec(BOARD_WIDTH_PX / 2.0, BOARD_HEIGHT_PX / 2.0);

// ---------------------------------------------------------------- small Variant helpers

/** Keys of a Godot Dictionary held as a Map or a plain object, insertion order. */
function keysOf(d: unknown): string[] {
  if (d instanceof Map) return [...d.keys()] as string[];
  if (d !== null && typeof d === 'object' && !Array.isArray(d)) return Object.keys(d);
  return [];
}

function movableHas(m: MovableUnits, uid: string): boolean {
  return m instanceof Map ? m.has(uid) : Object.hasOwn(m, uid);
}

function movableTypes(m: MovableUnits, uid: string): readonly string[] {
  return (m instanceof Map ? m.get(uid) : (m as { [id: string]: readonly string[] })[uid]) ?? [];
}

const arr = (v: unknown): any[] => (Array.isArray(v) ? v : []);
const unitsOfSnap = (snapshot: Dict): Dict => get(snapshot, 'units', {}) as Dict;
const unitOf = (snapshot: Dict, uid: string): Dict => get(unitsOfSnap(snapshot), uid, {}) as Dict;
const moveStat = (u: unknown): number => gdFloat(get(get(get(u, 'meta', {}), 'stats', {}), 'move', 6));
const inArr = (v: unknown, list: readonly unknown[]): boolean => list.includes(v as never);
const mapGet = <T>(m: Map<string, T>, k: string, d: T): T => (m.has(k) ? (m.get(k) as T) : d);
const join = (a: readonly unknown[], sep = ', '): string => a.map((x) => str(x)).join(sep);

// ---------------------------------------------------------------- OC needs

/** AI5-MASS: the OC of our units whose nearest objective this is, within two moves (the others at half). */
function massReachOc(ev: Dict): number {
  let full = 0, half = 0;
  for (const a of arr(get(ev, 'friendly_arrivals', []))) {
    if (gdInt(a.moves) > 2) continue;
    if (truthy(get(a, 'nearest', true))) full += gdInt(a.oc);
    else half += gdInt(a.oc);
  }
  return full + Math.trunc(half / 2);
}

/** _initial_objective_oc_needs(obj_evaluations, friendly_units) -> objective_id -> OC still needed. */
export function initialObjectiveOcNeeds(c: AiContext, objEvaluations: readonly Dict[], friendlyUnits: Dict): Map<string, number> {
  const objOcRemaining = new Map<string, number>();
  // GODOT DEFECT AI5-MASS (switch; AI quality, not a rule): see the two uses below.
  const massOn = !godotDefect(c.engine, 'AI5-MASS');
  const projectedNeedCap = gdInt(gdRound(getParamInt(c.mem, 'PROJECTED_NEED_CAP') * armyPerModelOcScale(c, friendlyUnits)));
  for (const ev of objEvaluations) {
    const objId = str(ev.id);
    let baseNeed = 0;
    const state = ev.state;
    if (inArr(state, ['held_safe'])) {
      baseNeed = 0;
    } else if (state === 'held_threatened') {
      baseNeed = gdMax(0, gdInt(ev.enemy_oc) - gdInt(ev.friendly_oc) + 1);
      if (getParam(c.mem, 'PLAN_HELD_THREAT_SURPLUS', 1.0) < 0.5) baseNeed = gdMax(1, gdInt(ev.enemy_oc));
    } else {
      baseNeed = gdMax(1, gdInt(ev.oc_needed));
    }
    let projectedExtra = 0;
    if (gdInt(get(ev, 'projected_enemy_oc', 0)) > 0 && ev.state !== 'held_safe') {
      const projectedNeed = gdInt(ev.projected_enemy_oc) - gdInt(ev.friendly_oc) + 1;
      // GODOT DEFECT AI5-MASS (switch; AI quality, not a rule): the cap calls a mid-board objective "taken" while the
      // enemy can still bring more OC to it than is sent. Fixed: no cap between the two home objectives.
      const cap = massOn && !truthy(get(ev, 'is_home', false)) && !truthy(get(ev, 'is_enemy_home', false)) ? Infinity : projectedNeedCap;
      projectedExtra = Math.min(Math.max(projectedNeed - baseNeed, 0), cap);
      if (projectedExtra > 0) {
        c.log(gdFormat('AIDecisionMaker: [COORD-5] %s: need %d -> %d (enemy can bring ~%d OC next move: %s)', [
          objId, baseNeed, baseNeed + projectedExtra, ev.projected_enemy_oc, join(arr(get(ev, 'projected_names', [])).slice(0, 3))]));
      }
    }
    let need = baseNeed + projectedExtra;
    // GODOT DEFECT AI5-MASS: spare units are fed one by one into an enemy home the army cannot flip. Fixed: with less
    // OC within two moves than it takes, it asks for nobody (the spare units reinforce the mid-board instead).
    if (massOn && truthy(get(ev, 'is_enemy_home', false)) && need > massReachOc(ev)) {
      c.log(gdFormat('AIDecisionMaker: [AI5-MASS] %s needs %d OC, we can bring %d within two moves — nobody is sent', [objId, need, massReachOc(ev)]));
      need = 0;
    }
    objOcRemaining.set(objId, need);
  }
  return objOcRemaining;
}

// ---------------------------------------------------------------- KEEPER-RELEASE

/** _keeper_release_check(snapshot, hold, ev, candidates, enemies, player, battle_round) */
export function keeperReleaseCheck(c: AiContext, snapshot: Dict, hold: Dict, ev: Dict, candidates: readonly Dict[], enemies: Dict, player: number, battleRound: number): Dict {
  if (!truthy(get(ev, 'is_home', false))) return { kept: 'not our home objective' };
  const units = unitsOfSnap(snapshot);
  const uid = str(hold.unit_id);
  const unit = get(units, uid, {}) as Dict;
  if (isEmpty(unit) || loneTripFragile(c, unit)) return { kept: 'a fragile keeper' };
  if (str(get(hold, 'earmark', '')).startsWith('HOLD_OBJECTIVE')) {
    c.log(gdFormat('AIDecisionMaker: [KEEPER_RELEASE] %s: %s keeps it — the plan orders it to hold (%s)', [get(ev, 'id', '?'), uid, str(hold.earmark)]));
    return { kept: 'the plan orders it to hold' };
  }
  const minGain = getParam(c.mem, 'KEEPER_RELEASE_MIN_GAIN');
  let target: Dict = {};
  for (const cand of candidates) {
    if (str(cand.unit_id) !== uid || truthy(get(cand, 'already_on_obj', false)) || !inArr(get(cand, 'action', ''), ['move', 'advance'])) continue;
    if (truthy(get(cand, 'race_lost', false)) || battleRound + gdInt(get(cand, 'turns_to_reach', 1)) - 1 > MAX_BATTLE_ROUNDS_AI) continue;
    if (gdFloat(cand.score) >= gdFloat(hold.score) + minGain && (isEmpty(target) || gdFloat(cand.score) > gdFloat(target.score))) target = cand;
  }
  if (isEmpty(target)) return { kept: gdFormat('no objective elsewhere outscores holding by %.1f', [minGain]) };
  if (keeperReleasePrimaryCounts(c, player, ev)) return { kept: 'our primary pays for it' };
  const keeperGroup: string[] = [uid];
  const kAtt = get(unit, 'attachment_data', {});
  if (kAtt !== null && typeof kAtt === 'object' && !Array.isArray(kAtt)) {
    for (const ch of arr(get(kAtt, 'attached_characters', []))) keeperGroup.push(str(ch));
  }
  if (get(unit, 'attached_to', null) !== null) keeperGroup.push(str(unit.attached_to));
  const backups: Dict[] = [];
  for (const fArr of arr(get(ev, 'friendly_arrivals', []))) {
    const fUid = str(get(fArr, 'unit_id', ''));
    const fTo = get(get(units, fUid, {}), 'attached_to', null);
    if (keeperGroup.includes(fUid) || (fTo !== null && keeperGroup.includes(str(fTo)))) continue;
    if (gdInt(get(fArr, 'moves', 99)) <= 1 && gdInt(get(fArr, 'oc', 0)) > 0) {
      const fu = get(units, fUid, {}) as Dict;
      backups.push({
        unit_id: fUid,
        name: dn(fu, fUid),
        points: gdFloat(get(get(fu, 'meta', {}), 'points', 0)),
        move: gdFloat(get(get(get(fu, 'meta', {}), 'stats', {}), 'move', 6)),
      });
    }
  }
  if (backups.length === 0) return { kept: 'no other unit can stand on it within one move' };
  stableSort(backups, (a, b) => gdFloat(a.points) < gdFloat(b.points));
  const enemyRound = enemyNextTurnRound(c, snapshot, player, battleRound);
  const threat = keeperReleaseThreat(c, snapshot, ev, enemies, player, enemyRound);
  if (threat !== '') {
    c.log(gdFormat('AIDecisionMaker: [KEEPER_RELEASE] %s: %s keeps it — %s', [ev.id, uid, threat]));
    return { kept: threat };
  }
  return { target, objective_id: str(ev.id), hold, backups };
}

/** _keeper_release_normal_pace(c, ev, battle_round): candidate re-priced as a Normal move. */
export function keeperReleaseNormalPace(c: AiContext, cand: Dict, ev: Dict, battleRound: number): Dict {
  const n: any = structuredClone(cand);
  n.action = 'move';
  n.reason = 'moving to objective';
  const moveIn = gdFloat(get(cand, 'move_inches', 6.0));
  const distIn = gdFloat(get(cand, 'distance', 0.0)) / PIXELS_PER_INCH;
  let gapIn = Math.max(0.0, distIn - OBJECTIVE_CONTROL_RANGE_PX / PIXELS_PER_INCH);
  if (getParam(c.mem, 'PLAN_REACH_CR', 1.0) < 0.5) gapIn = distIn;
  if (has(cand, 'gap_inches')) gapIn = Math.max(0.0, gdFloat(cand.gap_inches));
  const turns: number = moveIn > 0 ? gdMax(1.0, Math.ceil(gapIn / moveIn)) : 99.0;
  n.turns_to_reach = turns;
  n.adv_chance = 0.0;
  if (isEqualApprox(turns, gdFloat(get(cand, 'turns_to_reach', turns)))) return n;
  const oldTerms = get(cand, 'score_terms', {}) as Dict;
  let score = gdFloat(get(oldTerms, 'objective_priority', 0.0));
  const terms: Dict = { objective_priority: score };
  if (has(oldTerms, 'oc_efficiency')) score += tAdd(terms, 'oc_efficiency', gdFloat(oldTerms.oc_efficiency));
  const unitId = str(get(cand, 'unit_id', ''));
  const unitOc = gdInt(get(cand, 'unit_oc', 1));
  const raceSameTurn = getParam(c.mem, 'PLAN_RACE_SAME_TURN', 1.0) >= 0.5;
  let raceEnemyOc = 0;
  let raceArmyOc = 0;
  let raceLost = false;
  if (turns > 1) {
    raceEnemyOc = gdInt(get(ev, 'enemy_oc', 0));
    let raceHalfOc = 0;
    let raceEarlyOc = raceEnemyOc;
    let raceEarlyHalfOc = 0;
    for (const a of arr(get(ev, 'enemy_arrivals', []))) {
      if (gdInt(a.moves) <= gdInt(turns) - (raceSameTurn ? 0 : 1)) {
        if (truthy(get(a, 'nearest', true))) raceEnemyOc += gdInt(a.oc);
        else raceHalfOc += gdInt(a.oc);
      }
      if (gdInt(a.moves) <= gdInt(turns) - 1) {
        if (truthy(get(a, 'nearest', true))) raceEarlyOc += gdInt(a.oc);
        else raceEarlyHalfOc += gdInt(a.oc);
      }
    }
    raceEnemyOc += gdInt(gdRound(raceHalfOc * 0.5));
    raceEarlyOc += gdInt(gdRound(raceEarlyHalfOc * 0.5));
    const raceOurOc = unitOc + gdInt(get(ev, 'friendly_oc', 0));
    raceArmyOc = gdInt(get(ev, 'friendly_oc', 0)) + unitOc;
    let armyHalfOc = 0;
    for (const fa of arr(get(ev, 'friendly_arrivals', []))) {
      if (str(get(fa, 'unit_id', '')) === unitId) continue;
      if (gdInt(fa.moves) <= gdInt(turns)) {
        if (truthy(get(fa, 'nearest', true))) raceArmyOc += gdInt(fa.oc);
        else armyHalfOc += gdInt(fa.oc);
      }
    }
    raceArmyOc += gdInt(gdRound(armyHalfOc * 0.5));
    let raceLostNow = raceEnemyOc >= raceOurOc;
    if (getParam(c.mem, 'PLAN_RACE_LATE_VS_ARMY') >= 0.5) raceLostNow = raceEarlyOc >= raceOurOc || raceEnemyOc >= Math.max(raceOurOc, raceArmyOc);
    if (raceEnemyOc > 0 && raceLostNow && score > 0.0) {
      raceLost = true;
      score = tMul(terms, 'contest_race', score, getParam(c.mem, 'MOVE_RACE_LOSS_FACTOR'));
    }
  }
  n.race_enemy_oc = raceEnemyOc;
  n.race_army_oc = raceArmyOc;
  n.race_lost = raceLost;
  if (turns > 1) {
    const perTurn = Math.max(getParam(c.mem, 'MOVE_TURNS_AWAY_PENALTY'), getParam(c.mem, 'MOVE_TURNS_AWAY_FRACTION') * Math.max(0.0, score));
    score += tAdd(terms, 'distance_penalty', -((turns - 1) * perTurn));
  }
  if (getParam(c.mem, 'MOVE_REACH_HORIZON') > 0.0) {
    const arrivalRound = battleRound + gdInt(turns) - 1;
    const scoringChances = Math.max(0, MAX_BATTLE_ROUNDS_AI - arrivalRound);
    const totalChances = Math.max(1, MAX_BATTLE_ROUNDS_AI - battleRound);
    const reachFactor = Math.max(scoringChances / totalChances, getParam(c.mem, 'MOVE_UNREACHABLE_FLOOR'));
    score = tMul(terms, 'reach_horizon', score, reachFactor);
  }
  const onObj = truthy(get(cand, 'already_on_obj', false));
  if (!onObj && gapIn <= moveIn) score += tAdd(terms, 'reachability', getParam(c.mem, 'MOVE_REACHABLE_BONUS'));
  if (battleRound === 1 && turns > 1 && !onObj) score += tAdd(terms, 'reachability', -getParam(c.mem, 'MOVE_UNREACHABLE_EARLY_PENALTY'));
  for (const k of keysOf(oldTerms)) {
    if (!['objective_priority', 'oc_efficiency', 'contest_race', 'distance_penalty', 'reach_horizon', 'reachability'].includes(k)) {
      score += tAdd(terms, k, gdFloat(oldTerms[k]));
    }
  }
  n.score = score;
  n.score_terms = terms;
  return n;
}

/** _keeper_release_primary_counts(player, ev): does our primary card pay for holding ev? */
export function keeperReleasePrimaryCounts(c: AiContext, player: number, ev: Dict): boolean {
  const primary = getPrimaryAwareness(c, player);
  if (isEmpty(primary) || gdInt(get(primary, 'active_rules', 0)) <= 0) return true;
  const isHome = truthy(get(ev, 'is_home', false));
  const isEnemyHome = truthy(get(ev, 'is_enemy_home', false));
  const pos = get(ev, 'position', null) as V | null;
  const isCentral = pos !== null && dist(pos, BOARD_CENTER) <= 4.0 * PIXELS_PER_INCH;
  for (const rule of arr(get(primary, 'vp_rules', []))) {
    const rType = str(get(rule, 'type', ''));
    if (['destroyed_min', 'destroyed_per_unit', 'killed_more_than_opponent_last_turn', 'destroyed_started_on_objective', 'destroyed_near_central', 'destroyed_in_terrain_area', 'quarters'].includes(rType)) continue;
    if (['hold_min', 'per_objective', 'hold_new', 'per_new_objective'].includes(rType)) {
      if (isHome && truthy(get(rule, 'exclude_home', false)) && !truthy(get(rule, 'require_hold_home', false))) continue;
      return true;
    }
    if (['hold_central', 'hold_central_plus_nml'].includes(rType)) {
      if (isCentral || (rType === 'hold_central_plus_nml' && !isHome && !isEnemyHome)) return true;
      continue;
    }
    if (rType === 'hold_enemy_home') {
      if (isEnemyHome) return true;
      continue;
    }
    return true;
  }
  return false;
}

/** _keeper_release_threat(snapshot, ev, enemies, player, enemy_round): the enemy that can be in range by the end of its next turn, or "". */
export function keeperReleaseThreat(c: AiContext, snapshot: Dict, ev: Dict, enemies: Dict, player: number, enemyRound: number): string {
  const objPos = get(ev, 'position', null) as V | null;
  if (objPos === null) return 'its position is unknown';
  const od = heldDupObjectiveAt(snapshot, objPos);
  // MissionManager is always present here (AiContext.missions).
  for (const eUid of Object.keys(enemies)) {
    const eu = enemies[eUid] as Dict;
    const eStatus = get(eu, 'status', 0);
    if (eStatus === UnitStatus.UNDEPLOYED || eStatus === UnitStatus.IN_RESERVES) continue;
    let reachIn = moveStat(eu) + 12.0 + 6.0;
    if (truthy(get(get(eu, 'flags', {}), 'effect_advance_and_charge', false))) reachIn += 6.0;
    for (const model of arr(get(eu, 'models', []))) {
      if (!truthy(get(model, 'alive', true))) continue;
      const mp = getModelPosition(model);
      if (mp === null) continue;
      let near: boolean;
      if (isEmpty(od)) near = dist(mp, objPos) <= OBJECTIVE_CONTROL_RANGE_PX + reachIn * PIXELS_PER_INCH;
      else near = c.missions.modelWithinInchesOfObjective(model, od, reachIn);
      if (near) return `${dn(eu, eUid)} can reach it in one turn`;
    }
  }
  const units = unitsOfSnap(snapshot);
  let earlyRule = false;
  if (enemyRound < 2) {
    for (const aUid of Object.keys(units)) {
      if (gdInt(get(units[aUid], 'owner', 0)) === player) continue;
      for (const ab of arr(get(get(units[aUid], 'meta', {}), 'abilities', []))) {
        let txt = str(ab);
        if (ab !== null && typeof ab === 'object' && !Array.isArray(ab)) txt = `${str(get(ab, 'name', ''))} ${str(get(ab, 'description', ''))}`;
        txt = txt.toLowerCase();
        if (txt.includes('first movement phase') || txt.includes('battle round were one higher') || txt.includes('drop pod assault') || txt.includes('high king of fenris')) earlyRule = true;
      }
    }
  }
  for (const rUid of Object.keys(units)) {
    const ru = units[rUid] as Dict;
    if (gdInt(get(ru, 'owner', 0)) === player || get(ru, 'status', 0) !== UnitStatus.IN_RESERVES || getAliveModels(ru).length === 0) continue;
    let canArrive = enemyRound >= 2 || earlyRule;
    if (!canArrive) {
      const group: Dict[] = [ru];
      const rAtt = get(ru, 'attachment_data', {});
      if (rAtt !== null && typeof rAtt === 'object' && !Array.isArray(rAtt)) {
        for (const ch of arr(get(rAtt, 'attached_characters', []))) group.push(get(units, str(ch), {}) as Dict);
      }
      if (get(ru, 'attached_to', null) !== null) group.push(get(units, str(ru.attached_to), {}) as Dict);
      for (const gu of group) {
        const gEnh = get(get(gu, 'meta', {}), 'enhancements', []);
        if (Array.isArray(gEnh) && gEnh.length > 0) canArrive = true;
      }
    }
    if (canArrive) return `${dn(ru, rUid)} can arrive from reserves in the enemy's next turn`;
  }
  return '';
}

// ---------------------------------------------------------------- R1-SUPPORT-ADVANCE / R1-HOME-LAST / LONE-TRIP

/** _r1sa_race_lost_at(ev, unit_id, unit_oc, turns, race_same_turn) */
export function r1saRaceLostAt(c: AiContext, ev: Dict, unitId: string, unitOc: number, turns: number, raceSameTurn: boolean): boolean {
  if (turns <= 1) return false;
  let enemyOc = gdInt(get(ev, 'enemy_oc', 0));
  let earlyOc = enemyOc;
  let halfOc = 0;
  let earlyHalfOc = 0;
  for (const a of arr(get(ev, 'enemy_arrivals', []))) {
    if (gdInt(a.moves) <= turns - (raceSameTurn ? 0 : 1)) {
      if (truthy(get(a, 'nearest', true))) enemyOc += gdInt(a.oc);
      else halfOc += gdInt(a.oc);
    }
    if (gdInt(a.moves) <= turns - 1) {
      if (truthy(get(a, 'nearest', true))) earlyOc += gdInt(a.oc);
      else earlyHalfOc += gdInt(a.oc);
    }
  }
  enemyOc += gdInt(gdRound(halfOc * 0.5));
  earlyOc += gdInt(gdRound(earlyHalfOc * 0.5));
  const ourOc = unitOc + gdInt(get(ev, 'friendly_oc', 0));
  let armyOc = gdInt(get(ev, 'friendly_oc', 0)) + unitOc;
  let armyHalfOc = 0;
  for (const fa of arr(get(ev, 'friendly_arrivals', []))) {
    if (str(get(fa, 'unit_id', '')) === str(unitId)) continue;
    if (gdInt(fa.moves) <= turns) {
      if (truthy(get(fa, 'nearest', true))) armyOc += gdInt(fa.oc);
      else armyHalfOc += gdInt(fa.oc);
    }
  }
  armyOc += gdInt(gdRound(armyHalfOc * 0.5));
  let lost = enemyOc >= ourOc;
  if (getParam(c.mem, 'PLAN_RACE_LATE_VS_ARMY') >= 0.5) lost = earlyOc >= ourOc || enemyOc >= Math.max(ourOc, armyOc);
  return enemyOc > 0 && lost;
}

/** _r1sa_advance_costs_shooting(unit, centroid, enemies) */
export function r1saAdvanceCostsShooting(c: AiContext, unit: Dict, centroid: V, enemies: Dict): boolean {
  let allAssault = true;
  for (const w of arr(get(get(unit, 'meta', {}), 'weapons', []))) {
    if (str(get(w, 'type', '')).toLowerCase() === 'ranged' && !str(get(w, 'special_rules', '')).toLowerCase().includes('assault')) allAssault = false;
  }
  if (allAssault) return false;
  const walkIn = moveStat(unit);
  const reachPx = (getMaxWeaponRange(unit) + walkIn) * PIXELS_PER_INCH;
  for (const eUid of Object.keys(enemies)) {
    const ec = getUnitCentroid(enemies[eUid] as Dict);
    if (ec !== null && dist(centroid, ec) <= reachPx) return true;
  }
  return false;
}

/** EffectPrimitives.has_effect_advance_and_charge(unit) (engine effects query, codex hooks through the live state). */
function engineAdvanceAndCharge(c: AiContext, unit: Dict): boolean {
  return hasEffectAdvanceAndCharge(unit as any, { ctx: c.engine, state: c.gameState.state });
}

/** _r1sa_charge_lost(unit, centroid, enemies): an enemy within charge reach when an Advance forfeits the charge, or "". */
export function r1saChargeLost(c: AiContext, unit: Dict, centroid: V, enemies: Dict): string {
  if (truthy(get(get(unit, 'flags', {}), 'effect_advance_and_charge', false)) || engineAdvanceAndCharge(c, unit)) return '';
  const reachPx = (moveStat(unit) + 12.0) * PIXELS_PER_INCH;
  for (const eUid of Object.keys(enemies)) {
    const ec = getUnitCentroid(enemies[eUid] as Dict);
    if (ec !== null && dist(centroid, ec) <= reachPx) return dn(enemies[eUid], eUid);
  }
  return '';
}

/** _enemy_next_turn_round(snapshot, player, battle_round) */
export function enemyNextTurnRound(_c: AiContext, snapshot: Dict, player: number, battleRound: number): number {
  const first = gdInt(get(get(snapshot, 'meta', {}), 'first_turn_player', 1));
  return player === first || (first !== 1 && first !== 2 && player === 1) ? battleRound : battleRound + 1;
}

/** _lone_trip_fragile(unit) */
export function loneTripFragile(_c: AiContext, unit: Dict): boolean {
  if (isEmpty(unit)) return false;
  const st = get(get(unit, 'meta', {}), 'stats', {});
  if (gdInt(get(st, 'toughness', 4)) <= 3 || gdInt(get(st, 'wounds', 1)) <= 1) return true;
  const kw = arr(get(get(unit, 'meta', {}), 'keywords', []));
  if (!kw.includes('CHARACTER') || kw.includes('VEHICLE') || kw.includes('MONSTER')) return false;
  const att = get(unit, 'attachment_data', {});
  const leads = att !== null && typeof att === 'object' && !Array.isArray(att) && !isEmpty(get(att, 'attached_characters', []));
  const attTo = get(unit, 'attached_to', null);
  const led = attTo !== null && str(attTo) !== '';
  return !leads && !led && getAliveModels(unit).length <= 1;
}

// ---------------------------------------------------------------- melee chase gate


/** _rile_pending_on_selection(unit_id, player): OrkAbilities11e rile slug pending on selection, or "" (11e). */
export function rilePendingOnSelection(c: AiContext, unitId: string, player: number): string {
  const st = c.gameState.state as Dict;
  for (const [slug, kw] of [['keep_huntin', 'BEAST SNAGGA'], ['intimidating_motivation', 'ORKS'], ['get_back_in_da_race', 'SPEED FREEKS']] as const) {
    if (orkAbilities.groupHolder(st, unitId, slug) !== '' && orkAbilities.groupHasKeyword(st, unitId, kw) && !orkAbilities.armyUsedThisRound(st, player, slug)) return slug;
  }
  return '';
}

/**
 * _melee_chase_gate(unit, unit_id, assignment, enemies, friendly_units, snapshot, player):
 * {} = keep the assignment; else {target_id, target_name, distance_inches, advance, reason}.
 */
export function meleeChaseGate(c: AiContext, unit: Dict, unitId: string, assignment: Dict, enemies: Dict, _friendlyUnits: Dict, snapshot: Dict, player: number): Dict {
  if (!isMeleeSeeker(c, unit) || isEmpty(enemies)) return {};
  const nearest = getNearestEnemyForCharge(c, unit, enemies);
  if (isEmpty(nearest)) return {};
  const unitName = dn(unit, unitId);
  const enemyDist = gdFloat(nearest.distance_inches);
  const enemyName = dn(nearest.enemy_unit, 'enemy');
  const moveInches = moveStat(unit);
  const factionAggression = getFactionAggression(c, snapshot, player);
  const battleRound = get(get(snapshot, 'meta', {}), 'battle_round', get(snapshot, 'battle_round', 1));
  const aliveCount = getAliveModels(unit).length;
  const isHordeUnit = aliveCount >= 10;
  const chargeRangeInches = 12.0;
  const assignmentAction = str(get(assignment, 'action', 'move'));
  const assignedObjId = get(assignment, 'objective_id', '');
  const assignedObjPos = get(assignment, 'objective_pos', null) as V | null;

  if (assignmentAction === 'hold') {
    let holdDistLimit: number;
    if (battleRound <= 1) {
      if (isHordeUnit) holdDistLimit = 12.0;
      else holdDistLimit = factionAggression >= 1.5 ? 18.0 : 14.0;
    } else if (battleRound <= 2) {
      if (isHordeUnit) holdDistLimit = 10.0;
      else holdDistLimit = factionAggression >= 1.5 ? 14.0 : 12.0;
    } else {
      holdDistLimit = factionAggression >= 1.5 ? 12.0 : 10.0;
    }
    if (enemyDist > holdDistLimit) {
      c.log(gdFormat('AIDecisionMaker: [HOLD-PRIORITY] %s staying on objective — enemy %s is %.1f" away (limit=%.0f", round=%d)', [unitName, enemyName, enemyDist, holdDistLimit, battleRound]));
      return {};
    }
    c.log(gdFormat('AIDecisionMaker: [MELEE-AGGRESSION] %s considering leaving hold to seek %s (%.1f" away, limit=%.0f", round=%d)', [unitName, enemyName, enemyDist, holdDistLimit, battleRound]));
  }

  const centroid = getUnitCentroid(unit);
  let unitIsOnObjective = false;
  let unitObjectiveIsContested = false;
  if (centroid !== null && assignedObjPos !== null) {
    unitIsOnObjective = unitHasModelInControlRange(c, unit, assignedObjPos);
    if (unitIsOnObjective) {
      for (const eUid of Object.keys(enemies)) {
        if (unitHasModelInControlRange(c, enemies[eUid] as Dict, assignedObjPos)) {
          unitObjectiveIsContested = true;
          break;
        }
      }
    }
  }
  if (getParam(c.mem, 'FIX_OBJ_AREA_HOLD') >= 0.5 && assignedObjPos !== null) {
    const oahOnObj = unitOnObjective(c, unit, assignedObjPos, snapshot);
    let oahContested = false;
    if (oahOnObj) {
      for (const eUid of Object.keys(enemies)) {
        if (unitOnObjective(c, enemies[eUid] as Dict, assignedObjPos, snapshot)) {
          oahContested = true;
          break;
        }
      }
    }
    if (oahOnObj !== unitIsOnObjective) {
      c.log(gdFormat('AIDecisionMaker: [FIX_OBJ_AREA_HOLD] %s chase_gate_on_objective %s old=%s new=%s', [unitName, assignedObjId, str(unitIsOnObjective), str(oahOnObj)]));
    }
    if ((oahOnObj && oahContested) !== (unitIsOnObjective && unitObjectiveIsContested)) {
      c.log(gdFormat('AIDecisionMaker: [FIX_OBJ_AREA_HOLD] %s chase_gate_contested %s old=%s new=%s', [unitName, assignedObjId, str(unitIsOnObjective && unitObjectiveIsContested), str(oahOnObj && oahContested)]));
    }
    unitIsOnObjective = oahOnObj;
    unitObjectiveIsContested = oahContested;
  }

  const chaseCapInches = Math.max(getParam(c.mem, 'MELEE_AGGRESSION_ADVANCE_THRESHOLD_INCHES'), moveInches + 14.0);
  if (enemyDist > chaseCapInches) {
    c.log(gdFormat('AIDecisionMaker: [CHASE-CAP] %s ignores %s (%.1f" away > %.0f" cap) — following its assignment to %s', [unitName, enemyName, enemyDist, chaseCapInches, assignedObjId]));
    return {};
  }
  if (!unitIsOnObjective && isHordeUnit && battleRound <= 2 && enemyDist > chargeRangeInches) {
    if (factionAggression >= 1.5) {
      c.log(gdFormat('AIDecisionMaker: [HORDE-AGGRESSION] %s (horde %d models) advances toward %s (%.1f" away, aggression=%.1f, round %d)', [unitName, aliveCount, enemyName, enemyDist, factionAggression, battleRound]));
    } else {
      c.log(gdFormat('AIDecisionMaker: [OBJ-PRIORITY] %s (horde %d models) prioritizes objective %s over chasing %s (%.1f" > %.1f" charge range, round %d)', [unitName, aliveCount, assignedObjId, enemyName, enemyDist, chargeRangeInches, battleRound]));
      return {};
    }
  }
  if (unitIsOnObjective && unitObjectiveIsContested && battleRound >= 2) {
    c.log(gdFormat('AIDecisionMaker: [OBJ-PRIORITY] %s stays on contested objective %s (round %d) instead of chasing %s (%.1f" away)', [unitName, assignedObjId, battleRound, enemyName, enemyDist]));
    return {};
  }
  if (unitIsOnObjective && battleRound >= 3 && enemyDist > 14.0) {
    c.log(gdFormat('AIDecisionMaker: [OBJ-PRIORITY] %s holds objective %s late game (round %d) — enemy %s too far (%.1f")', [unitName, assignedObjId, battleRound, enemyName, enemyDist]));
    return {};
  }
  if (assignmentAction === 'hold' && enemyDist > chargeRangeInches + moveInches) {
    if (battleRound <= 1 && factionAggression >= 1.5 && enemyDist <= chargeRangeInches + moveInches + 6.0) {
      c.log(gdFormat('AIDecisionMaker: [R1-AGGRESSION] %s leaves hold to advance toward %s (%.1f" away, R1 setup charge, aggression=%.1f)', [unitName, enemyName, enemyDist, factionAggression]));
    } else {
      c.log(gdFormat('AIDecisionMaker: [OBJ-PRIORITY] %s holds as assigned — enemy %s beyond move+charge (%.1f" > %.1f")', [unitName, enemyName, enemyDist, chargeRangeInches + moveInches]));
      return {};
    }
  }

  let canAdvanceAndChargeFlag = truthy(get(get(unit, 'flags', {}), 'effect_advance_and_charge', false));
  if (!canAdvanceAndChargeFlag) canAdvanceAndChargeFlag = unitHasAbilityContaining(unit, 'advance') && unitHasAbilityContaining(unit, 'charge');
  const distAfterNormalMove = enemyDist - moveInches;
  const inChargeRangeAfterNormal = distAfterNormalMove <= chargeRangeInches;
  if (canAdvanceAndChargeFlag && getParam(c.mem, 'FIX_WAAAGH_ADVANCE_CHARGE') >= 0.5) {
    const engineAdvCharge = engineAdvanceAndCharge(c, unit);
    const fac = get(get(snapshot, 'factions', {}), str(player), '');
    const ownerTag = gdFormat('P%d %s', [player, fac !== null && typeof fac === 'object' && !Array.isArray(fac) ? str(get(fac, 'name', '')) : str(fac)]);
    const rileSlug = engineAdvCharge ? '' : rilePendingOnSelection(c, unitId, player);
    if (rileSlug !== '') {
      // A rile granted at selection (Keep Huntin'! / Intimidating Motivation / Get Back in da Race!):
      // the Advance stays legal although no effect is set yet (test/ork-row-rile-pending.test.ts).
      if (inChargeRangeAfterNormal) {
        c.log(gdFormat('AIDecisionMaker: [WAAAGH_ADVANCE_CHARGE] %s (%s) keeps the Advance - %s will rile it when it is selected to move', [unitName, ownerTag, orkAbilities.display(rileSlug)]));
      }
    } else if (!engineAdvCharge) {
      canAdvanceAndChargeFlag = false;
      if (inChargeRangeAfterNormal) {
        c.log(gdFormat('AIDecisionMaker: [WAAAGH_ADVANCE_CHARGE] %s (%s) Normal-moves toward %s (%.1f" away, %.1f" after move) — no active advance-and-charge effect, an Advance would forfeit the charge', [unitName, ownerTag, enemyName, enemyDist, Math.max(distAfterNormalMove, 0.0)]));
      }
    }
  }
  let shouldAdvance = false;
  if (canAdvanceAndChargeFlag) shouldAdvance = true;
  else if (!inChargeRangeAfterNormal) shouldAdvance = true;

  let reason: string;
  if (inChargeRangeAfterNormal) reason = gdFormat('closing to charge range (%.1f" after move)', [Math.max(distAfterNormalMove, 0.0)]);
  else reason = gdFormat('closing the distance (%.1f" away)', [enemyDist]);
  return {
    target_id: nearest.enemy_id,
    target_name: enemyName,
    distance_inches: enemyDist,
    advance: shouldAdvance,
    reason,
  };
}

// ---------------------------------------------------------------- the assignment

/**
 * _assign_units_to_objectives(snapshot, movable_units, obj_evaluations, objectives,
 * enemies, friendly_units, player, battle_round, threat_data):
 * unit_id -> assignment dict (the `_ai_assignment` the movement decision carries).
 */
export function assignUnitsToObjectives(c: AiContext, snapshot: Dict, movableUnits: MovableUnits, objEvaluations: readonly Dict[],
  objectives: readonly V[], enemies: Dict, friendlyUnits: Dict, player: number, battleRound: number, threatData: readonly Dict[] = []): { [uid: string]: any } {
  const m = c.mem;
  const P = (name: string, d?: number): number => (d === undefined ? getParam(m, name) : getParam(m, name, d));
  const assignments: { [uid: string]: any } = {};
  const objOcRemaining = initialObjectiveOcNeeds(c, objEvaluations, friendlyUnits);
  const hdMm = heldDupMm(c);
  const hdObjById = new Map<string, Dict>();
  if (hdMm) for (const hdEval of objEvaluations) hdObjById.set(str(hdEval.id), heldDupObjectiveAt(snapshot, hdEval.position as V));
  const oarOn = P('FIX_OBJ_AREA_REACH') >= 0.5;
  const riRaceOn = riPartOn(c, 'FIX_RI_RACE', AI_CONSTS.FIX_RI_RACE.value as number);
  const riQuarterOn = riPartOn(c, 'FIX_RI_QUARTER', AI_CONSTS.FIX_RI_QUARTER.value as number);
  const captureRaceOn = P('FIX_CAPTURE_RACE') >= 0.5;
  const riThreatByObj = new Map<string, number>();
  const riObjs: [V, Dict][] = [];
  for (const riEval of objEvaluations) riObjs.push([riEval.position as V, mapGet(hdObjById, str(riEval.id), {})]);
  const riCoveredByUnit = new Map<string, boolean[]>();

  // COORD-2: INCOMING OC
  const incomingOc = new Map<string, number>();
  const incomingNames = new Map<string, string[]>();
  const phaseIntents = getMovementIntents(c, player);
  for (const intentUid of keysOf(phaseIntents)) {
    if (movableHas(movableUnits, intentUid)) continue;
    const intent = get(phaseIntents, intentUid, {}) as Dict;
    const intentObj = str(get(intent, 'objective_id', ''));
    if (intentObj === '' || !objOcRemaining.has(intentObj)) continue;
    const intentUnit = unitOf(snapshot, intentUid);
    if (isEmpty(intentUnit) || getAliveModels(intentUnit).length === 0) continue;
    const intentObjEval = getObjEvalById(c, objEvaluations, intentObj);
    const intentObjPos = get(intentObjEval, 'position', null) as V | null;
    if (intentObjPos !== null && unitHasModelInControlRange(c, intentUnit, intentObjPos)) continue;
    if (!isEmpty(mapGet(hdObjById, intentObj, {})) && unitInObjectiveRange(c, intentUnit, hdObjById.get(intentObj)!)) continue;
    incomingOc.set(intentObj, mapGet(incomingOc, intentObj, 0) + gdInt(get(intent, 'oc', 1)));
    if (!incomingNames.has(intentObj)) incomingNames.set(intentObj, []);
    incomingNames.get(intentObj)!.push(get(intent, 'unit_name', intentUid));
  }
  for (const incObjId of incomingOc.keys()) {
    const beforeNeed = mapGet(objOcRemaining, incObjId, 0);
    if (beforeNeed <= 0) continue;
    objOcRemaining.set(incObjId, Math.max(0, beforeNeed - incomingOc.get(incObjId)!));
    c.log(gdFormat('AIDecisionMaker: [COORD] %s: OC need %d -> %d (%d OC en route from %s)', [
      incObjId, beforeNeed, objOcRemaining.get(incObjId), incomingOc.get(incObjId), join(incomingNames.get(incObjId)!)]));
  }

  // Build all (unit, objective) candidate pairs with scores
  const candidates: any[] = [];
  const movableKeys = movableUnits instanceof Map ? [...movableUnits.keys()] : Object.keys(movableUnits);
  for (const unitId of movableKeys) {
    const unit = unitOf(snapshot, unitId);
    const centroid = getUnitCentroid(unit);
    if (centroid === null) continue;
    const moveTypes = movableTypes(movableUnits, unitId);
    const isEngaged = moveTypes.includes('BEGIN_FALL_BACK') && !moveTypes.includes('BEGIN_NORMAL_MOVE');
    if (isEngaged) continue;
    if (planUnitIsScreening(c, unitId, player, snapshot)) {
      planLogOnce(c, `${player}:${unitId}:screen`, `Earmark SCREEN withholds ${unitId} from the objective passes`);
      continue;
    }
    const unitOc = unitAliveOc(c, unit);
    const moveInches = moveStat(unit);
    const hasRanged = unitHasRangedWeapons(unit);
    const maxWeaponRange = getMaxWeaponRange(unit);
    const moveStrategy = applyArmyArchetypeToStrategy(getRoundStrategyModifiers(c, battleRound), getArmyStrategyModifiers(c, snapshot, player));
    const longAdvOk = P('MOVE_LONG_ADVANCE') > 0.0 && moveTypes.includes('BEGIN_ADVANCE')
      && shouldUnitAdvanceLongTrip(c, unit, hasRanged, maxWeaponRange, enemies, centroid);
    const advFaces: number[] = advFaceProbs(c, unit);
    const raceSameTurn = P('PLAN_RACE_SAME_TURN', 1.0) >= 0.5;
    for (const ev of objEvaluations) {
      const objPos = ev.position as V;
      const objId = str(ev.id);
      const distPx = dist(centroid, objPos);
      const distInches = distPx / PIXELS_PER_INCH;
      const gapPx = unitGapToObjectivePx(c, unit, objPos);
      let gapIn = gapPx !== Infinity ? gapPx / PIXELS_PER_INCH : Math.max(0.0, distInches - OBJECTIVE_CONTROL_RANGE_PX / PIXELS_PER_INCH);
      if (P('PLAN_REACH_CR', 1.0) < 0.5) gapIn = distInches;
      let oarGapIn = -1.0;
      const oarOldGapIn = gapIn;
      if (oarOn && P('PLAN_REACH_CR', 1.0) >= 0.5) {
        const oarRow = get(ev, 'obj_gap_px', {});
        const oarPx = has(oarRow, unitId) ? gdFloat(get(oarRow, unitId, 0)) : objGapPx(c, unit, objPos, mapGet(hdObjById, objId, {}), hdMm);
        if (oarPx !== Infinity) {
          oarGapIn = oarPx / PIXELS_PER_INCH;
          gapIn = oarGapIn;
        }
      }
      const gapInches = gapIn;
      let turnsToReach: number = moveInches > 0 ? gdMax(1.0, Math.ceil(gapIn / moveInches)) : 99.0;
      let alreadyOnObj = gapPx <= 0.0 || unitHasModelInControlRange(c, unit, objPos);
      if (!alreadyOnObj && !isEmpty(mapGet(hdObjById, objId, {}))) alreadyOnObj = unitInObjectiveRange(c, unit, hdObjById.get(objId)!);
      let advChance = 0.0;
      let advNow = false;
      if (!alreadyOnObj && gapIn > moveInches && moveTypes.includes('BEGIN_ADVANCE')) {
        advChance = advanceReachChance(c, unit, gapIn, moveInches, advFaces);
        if (advChance > 0.0) advNow = shouldUnitAdvance(c, unit, gapIn, moveInches, hasRanged, maxWeaponRange, enemies, centroid, battleRound, ev, advChance);
      }
      let turnsExpected = turnsToReach;
      if (advNow) {
        turnsExpected = advChance + (1.0 - advChance) * turnsToReach;
        if (advChance >= 0.5) turnsToReach = 1.0;
      }
      const longAdv = longAdvOk && !alreadyOnObj && !advNow && gapIn > moveInches + 6.0 && longTripAdvanceSavesTurn(c, gapIn, moveInches, advFaces);
      if (longAdv) {
        turnsToReach = gdMax(1.0, Math.ceil(gapIn / (moveInches + P('ADVANCE_EXPECTED_EXTRA_INCHES'))));
        if (advFaces.length > 0) turnsToReach = gdMax(1.0, Math.ceil(gapIn / (moveInches + P('ADVANCE_REROLL_EXPECTED_EXTRA_INCHES'))));
        turnsExpected = turnsToReach;
      }
      if (oarGapIn >= 0.0 && moveInches > 0) {
        let oarOldTurns = gdMax(1.0, Math.ceil(oarOldGapIn / moveInches));
        if (longAdvOk && !alreadyOnObj && oarOldGapIn > moveInches + 6.0 && longTripAdvanceSavesTurn(c, oarOldGapIn, moveInches, advFaces)) {
          oarOldTurns = gdMax(1.0, Math.ceil(oarOldGapIn / (moveInches + P('ADVANCE_EXPECTED_EXTRA_INCHES'))));
          if (advFaces.length > 0) oarOldTurns = gdMax(1.0, Math.ceil(oarOldGapIn / (moveInches + P('ADVANCE_REROLL_EXPECTED_EXTRA_INCHES'))));
        }
        if (gdInt(oarOldTurns) !== gdInt(turnsToReach)) {
          c.log(gdFormat('AIDecisionMaker: [FIX_OBJ_AREA_REACH] %s turns_to_reach %s old=%d new=%d', [dn(unit, unitId), objId, gdInt(oarOldTurns), gdInt(turnsToReach)]));
        }
        const advBand = advBandIn(c, advFaces);
        const oarBandOld = oarOldGapIn > moveInches && oarOldGapIn <= moveInches + advBand;
        const oarBandNew = gapIn > moveInches && gapIn <= moveInches + advBand;
        if (oarBandOld !== oarBandNew) {
          c.log(gdFormat('AIDecisionMaker: [FIX_OBJ_AREA_REACH] %s advance_band %s old=%s new=%s', [dn(unit, unitId), objId, str(oarBandOld), str(oarBandNew)]));
        }
        const oarChanceOld = oarOldGapIn > moveInches ? advanceReachChance(c, unit, oarOldGapIn, moveInches, advFaces) : 0.0;
        const oarChanceNew = gapIn > moveInches ? advanceReachChance(c, unit, gapIn, moveInches, advFaces) : 0.0;
        if (!isEqualApprox(oarChanceOld, oarChanceNew)) {
          c.log(gdFormat('AIDecisionMaker: [FIX_OBJ_AREA_REACH] %s advance_chance %s old=%.2f new=%.2f', [dn(unit, unitId), objId, oarChanceOld, oarChanceNew]));
        }
      }
      if (advFaces.length > 0 && moveInches > 0) {
        const wrOldChance = !alreadyOnObj && gapIn > moveInches ? advanceReachChance(c, unit, gapIn, moveInches) : 0.0;
        const wrOldLong = longAdvOk && !alreadyOnObj && !advNow && gapIn > moveInches + 6.0 && longTripAdvanceSavesTurn(c, gapIn, moveInches);
        const wrOldTurns = wrOldLong ? gdMax(1.0, Math.ceil(gapIn / (moveInches + P('ADVANCE_EXPECTED_EXTRA_INCHES')))) : gdMax(1.0, Math.ceil(gapIn / moveInches));
        const wrOld = gdFormat('%s/%dt', [wrOldChance > 0.0 ? gdFormat('adv%d%%', [gdInt(gdRound(wrOldChance * 100.0))]) : wrOldLong ? 'race1' : 'walk', gdInt(wrOldTurns)]);
        const wrNew = gdFormat('%s/%dt', [advChance > 0.0 ? gdFormat('adv%d%%', [gdInt(gdRound(advChance * 100.0))]) : longAdv ? 'race1' : 'walk', gdInt(turnsToReach)]);
        if (wrOld !== wrNew) {
          c.log(gdFormat('AIDecisionMaker: [FIX_WAAAGH_ADV_REROLL] %s -> %s advance plan (gap %.1f", M%d", re-rolled Advance) old=%s new=%s', [dn(unit, unitId), objId, gapIn, gdInt(moveInches), wrOld, wrNew]));
        }
      }

      let score = gdFloat(ev.priority) * moveStrategy.objective_priority;
      const scoreTerms: Dict = { objective_priority: score };

      if (gdFloat(ev.oc_needed) > 0) {
        score += tAdd(scoreTerms, 'oc_efficiency', gdMin(unitOc / gdMax(1.0, gdFloat(ev.oc_needed)), 1.5) * P('WEIGHT_OC_EFFICIENCY'));
      }

      // RACE-1: CONTEST RACE.
      let raceEnemyOc = 0;
      let raceArmyOc = 0;
      let raceLost = false;
      if (turnsToReach > 1 && !alreadyOnObj) {
        raceEnemyOc = gdInt(get(ev, 'enemy_oc', 0));
        let raceHalfOc = 0;
        let raceEarlyOc = raceEnemyOc;
        let raceEarlyHalfOc = 0;
        for (const a of arr(get(ev, 'enemy_arrivals', []))) {
          if (gdInt(a.moves) <= gdInt(turnsToReach) - (raceSameTurn ? 0 : 1)) {
            if (truthy(get(a, 'nearest', true))) raceEnemyOc += gdInt(a.oc);
            else raceHalfOc += gdInt(a.oc);
          }
          if (gdInt(a.moves) <= gdInt(turnsToReach) - 1) {
            if (truthy(get(a, 'nearest', true))) raceEarlyOc += gdInt(a.oc);
            else raceEarlyHalfOc += gdInt(a.oc);
          }
        }
        raceEnemyOc += gdInt(gdRound(raceHalfOc * 0.5));
        raceEarlyOc += gdInt(gdRound(raceEarlyHalfOc * 0.5));
        const raceOurOc = gdInt(unitOc) + gdInt(get(ev, 'friendly_oc', 0));
        raceArmyOc = gdInt(get(ev, 'friendly_oc', 0)) + gdInt(unitOc);
        let armyHalfOc = 0;
        for (const fa of arr(get(ev, 'friendly_arrivals', []))) {
          if (str(get(fa, 'unit_id', '')) === str(unitId)) continue;
          if (gdInt(fa.moves) <= gdInt(turnsToReach)) {
            if (truthy(get(fa, 'nearest', true))) raceArmyOc += gdInt(fa.oc);
            else armyHalfOc += gdInt(fa.oc);
          }
        }
        raceArmyOc += gdInt(gdRound(armyHalfOc * 0.5));
        let raceLostNow = raceEnemyOc >= raceOurOc;
        if (P('PLAN_RACE_LATE_VS_ARMY') >= 0.5) raceLostNow = raceEarlyOc >= raceOurOc || raceEnemyOc >= Math.max(raceOurOc, raceArmyOc);
        if (raceEnemyOc > 0 && raceLostNow && score > 0.0) {
          raceLost = true;
          score = tMul(scoreTerms, 'contest_race', score, P('MOVE_RACE_LOSS_FACTOR'));
        }
      }

      // RI-RACE
      if (riRaceOn && turnsToReach <= 1 && !alreadyOnObj && str(get(ev, 'state', '')) === 'held_threatened' && score > 0.0) {
        if (!riThreatByObj.has(objId)) {
          riThreatByObj.set(objId, gdInt(riEnemyNextMoveOc(c, objPos, riObjs, enemies, mapGet(hdObjById, objId, {}), hdMm)) + gdInt(get(ev, 'enemy_oc', 0)));
        }
        const riEnemyOc = gdInt(riThreatByObj.get(objId));
        let riOurOc = gdInt(get(ev, 'friendly_oc', 0)) + gdInt(unitOc);
        let riHalf = 0;
        for (const fa of arr(get(ev, 'friendly_arrivals', []))) {
          if (str(get(fa, 'unit_id', '')) === str(unitId) || gdInt(fa.moves) > 1) continue;
          if (truthy(get(fa, 'nearest', true))) riOurOc += gdInt(fa.oc);
          else riHalf += gdInt(fa.oc);
        }
        riOurOc += gdInt(gdRound(riHalf * 0.5));
        if (riEnemyOc >= riOurOc * P('RI_RACE_LOST_RATIO')) {
          raceLost = true;
          raceEnemyOc = riEnemyOc;
          const riBefore = score;
          score = tMul(scoreTerms, 'reinforce_race', score, P('MOVE_RACE_LOSS_FACTOR'));
          c.log(gdFormat('AIDecisionMaker: [REINFORCE_INSURANCE] RI-RACE %s -> %s: the enemy can stand there with ~%d OC next move vs our %d with it — reinforcing keeps %.1f of %.1f', [
            dn(unit, unitId), objId, riEnemyOc, riOurOc, score, riBefore]));
        }
      }

      // Distance penalty
      if (turnsExpected > 1.0) {
        const perTurn = Math.max(P('MOVE_TURNS_AWAY_PENALTY'), P('MOVE_TURNS_AWAY_FRACTION') * Math.max(0.0, score));
        score += tAdd(scoreTerms, 'distance_penalty', -((turnsExpected - 1.0) * perTurn));
      }

      // SCORING HORIZON
      if (P('MOVE_REACH_HORIZON') > 0.0 && !alreadyOnObj) {
        const arrivalRound = battleRound + gdInt(turnsToReach) - 1;
        const scoringChances = Math.max(0, MAX_BATTLE_ROUNDS_AI - arrivalRound);
        const totalChances = Math.max(1, MAX_BATTLE_ROUNDS_AI - battleRound);
        let reachFactor = scoringChances / totalChances;
        reachFactor = Math.max(reachFactor, P('MOVE_UNREACHABLE_FLOOR'));
        score = tMul(scoreTerms, 'reach_horizon', score, reachFactor);
      }

      // Already on the objective
      if (alreadyOnObj) {
        let stayBonus = 0.0;
        if (battleRound >= 4) stayBonus = P('MOVE_STAY_BONUS_LATE');
        else if (battleRound >= 2) stayBonus = P('MOVE_STAY_BONUS_SCORING');
        else stayBonus = P('MOVE_STAY_BONUS_EARLY');
        const factionAgg = getFactionAggression(c, snapshot, player);
        if (truthy(ev.is_home) && factionAgg > 1.0 && battleRound <= 3) stayBonus /= factionAgg;
        score += tAdd(scoreTerms, 'stay_on_objective', stayBonus);
        const aliveModels = getAliveModels(unit).length;
        if (truthy(ev.is_home) && factionAgg > 1.0 && battleRound <= 3) {
          // Skip horde bonus for aggressive factions on home objectives
        } else if (aliveModels >= 10) {
          score += tAdd(scoreTerms, 'horde_presence', P('MOVE_HORDE_BONUS_LARGE'));
        } else if (aliveModels >= 5) {
          score += tAdd(scoreTerms, 'horde_presence', P('MOVE_HORDE_BONUS_MEDIUM'));
        }
      }

      if (!alreadyOnObj && gapIn <= moveInches) score += tAdd(scoreTerms, 'reachability', P('MOVE_REACHABLE_BONUS'));
      else if (advNow) score += tAdd(scoreTerms, 'reachability', P('MOVE_REACHABLE_BONUS') * advChance);

      if (battleRound === 1 && turnsToReach > 1 && !alreadyOnObj) score += tAdd(scoreTerms, 'reachability', -P('MOVE_UNREACHABLE_EARLY_PENALTY'));

      const approachPos: V = alreadyOnObj ? objPos : (objectiveApproachTarget(c, unit, objPos) as V);
      const moveDirection: V = dist(centroid, approachPos) > 1.0 ? normalized(sub(approachPos, centroid)) : { x: 0, y: 0 };
      const movePxCap = (moveInches + (advNow ? P('ADVANCE_EXPECTED_EXTRA_INCHES') : 0.0)) * PIXELS_PER_INCH;
      const estimatedDest = add(centroid, mulS(moveDirection, gdMin(movePxCap, dist(centroid, approachPos))));

      // T7-14: weapon range
      if (hasRanged && maxWeaponRange > 0.0 && !alreadyOnObj) {
        const enemiesCurrentlyInRange = arr(getEnemiesInWeaponRange(c, centroid, maxWeaponRange, enemies));
        const enemiesAtDest = arr(getEnemiesInWeaponRange(c, estimatedDest, maxWeaponRange, enemies));
        if (enemiesCurrentlyInRange.length > 0) {
          if (enemiesAtDest.length > 0) {
            const keptRatio = enemiesAtDest.length / enemiesCurrentlyInRange.length;
            score += tAdd(scoreTerms, 'firing_position', P('WEIGHT_FIRING_POSITION_KEPT') * keptRatio);
          } else {
            score += tAdd(scoreTerms, 'firing_position', P('WEIGHT_FIRING_POSITION_LOST'));
          }
        } else if (enemiesAtDest.length > 0) {
          score += tAdd(scoreTerms, 'firing_position', P('WEIGHT_FIRING_POSITION_GAINED'));
        } else if (gdFloat(ev.enemy_nearby) > 0) {
          score += tAdd(scoreTerms, 'firing_position', 1.0);
        }
      } else if (hasRanged && gdFloat(ev.enemy_nearby) > 0) {
        score += tAdd(scoreTerms, 'firing_position', 1.0);
      }

      // THREAT AWARENESS
      if (threatData.length > 0 && !alreadyOnObj) {
        const destThreat = evaluatePositionThreat(c, estimatedDest, threatData, unit);
        const currentThreat = evaluatePositionThreat(c, centroid, threatData, unit);
        const threatIncrease = gdFloat(destThreat.total_threat) - gdFloat(currentThreat.total_threat);
        if (threatIncrease > 0.5) {
          score += tAdd(scoreTerms, 'threat_delta', -(threatIncrease * moveStrategy.survival));
          if (gdFloat(destThreat.charge_threat) > gdFloat(currentThreat.charge_threat) + 0.5) {
            score += tAdd(scoreTerms, 'threat_delta', -((gdFloat(destThreat.charge_threat) - gdFloat(currentThreat.charge_threat)) * 0.5 * moveStrategy.survival));
          }
        }
      }

      // F004: OVERWATCH EXPOSURE
      if (!alreadyOnObj && !isEmpty(enemies)) {
        let owPen = gdFloat(overwatchExposurePenalty(c, unit, centroid, estimatedDest, enemies));
        if (owPen > 0.0) {
          if (unitHasMeleeWeapons(unit) && !hasRanged) owPen *= P('THREAT_MELEE_UNIT_IGNORE');
          if (battleRound >= 4) owPen *= 0.5;
          score += tAdd(scoreTerms, 'overwatch_risk', -(owPen * moveStrategy.survival));
        }
      }

      // F001: HIDDEN-SEEKING
      const hiddenBonus = gdFloat(hiddenGainValue(c, unit, estimatedDest, enemies));
      if (hiddenBonus > 0.0) score += tAdd(scoreTerms, 'hidden_gain', hiddenBonus);

      // T7-23: MULTI-PHASE PLANNING INFLUENCE
      const chargeIntent = getChargeIntent(c, unitId);
      if (!isEmpty(chargeIntent)) {
        const chargeTargetId = str(get(chargeIntent, 'target_id', ''));
        if (chargeTargetId !== '' && has(enemies, chargeTargetId)) {
          const chargeTarget = enemies[chargeTargetId] as Dict;
          const ctc = getUnitCentroid(chargeTarget);
          if (ctc !== null) {
            const dirToObj: V = distPx > 1.0 ? normalized(sub(objPos, centroid)) : { x: 0, y: 0 };
            const dirToCharge = normalized(sub(ctc, centroid));
            const alignment = dot(dirToObj, dirToCharge);
            if (alignment > 0.5) score += tAdd(scoreTerms, 'charge_lane', P('PHASE_PLAN_CHARGE_LANE_BONUS') * alignment);
            else if (alignment < -0.3) score += tAdd(scoreTerms, 'charge_lane', -(P('PHASE_PLAN_CHARGE_LANE_BONUS') * 0.5));
          }
        }
      }

      // `has_ranged and not charge_intent.is_empty() == false`: GDScript `not` binds looser than `==`,
      // so this is has_ranged and charge_intent.is_empty().
      if (hasRanged && isEmpty(chargeIntent)) {
        const lanes = arr(get(get(getPhasePlan(c, player), 'shooting_lanes', {}), unitId, []));
        if (lanes.length > 0) {
          for (const lane of lanes) {
            const laneTargetId = str(get(lane, 'target_id', ''));
            if (has(enemies, laneTargetId)) {
              const laneCentroid = getUnitCentroid(enemies[laneTargetId] as Dict);
              if (laneCentroid !== null) {
                const distToLaneTarget = dist(objPos, laneCentroid) / PIXELS_PER_INCH;
                if (distToLaneTarget <= maxWeaponRange) score += tAdd(scoreTerms, 'shooting_lane', P('PHASE_PLAN_SHOOTING_LANE_BONUS') * 0.5);
              }
            }
          }
        }
      }

      // 11e PRIMARY MISSION INFLUENCE
      let riQuarterPending = false;
      const primaryAwareness = getPrimaryAwareness(c, player);
      if (!isEmpty(primaryAwareness) && gdFloat(get(primaryAwareness, 'active_rules', 0)) > 0) {
        const prObjPressure = gdFloat(get(primaryAwareness, 'objective_pressure', 0.0));
        if (prObjPressure > 0.0) score += tAdd(scoreTerms, 'primary_awareness', Math.min(prObjPressure, 6.0) * 0.5);
        if (gdFloat(get(primaryAwareness, 'enemy_home_bonus', 0.0)) > 0.0 && truthy(get(ev, 'is_enemy_home', false))) {
          score += tAdd(scoreTerms, 'primary_awareness', gdFloat(primaryAwareness.enemy_home_bonus));
        }
        if (gdFloat(get(primaryAwareness, 'central_bonus', 0.0)) > 0.0) {
          if (dist(objPos, BOARD_CENTER) <= 4.0 * PIXELS_PER_INCH) score += tAdd(scoreTerms, 'primary_awareness', gdFloat(primaryAwareness.central_bonus));
        }
        if (truthy(get(primaryAwareness, 'hold_home_required', false)) && truthy(get(ev, 'is_home', false))) score += tAdd(scoreTerms, 'primary_awareness', 3.0);
        if (truthy(get(primaryAwareness, 'quarters', false)) && riQuarterOn) {
          riQuarterPending = true;
        } else if (truthy(get(primaryAwareness, 'quarters', false))) {
          const prCovered = arr(getCoveredQuarters(c, unitsOfSnap(snapshot), player));
          const prQuarter = gdInt(getTableQuarter(c, estimatedDest));
          if (!truthy(prCovered[prQuarter])) score += tAdd(scoreTerms, 'secondary_spread', P('SECONDARY_SPREAD_BONUS') * 0.7);
        }
      }

      // T7-25: SECONDARY MISSION AWARENESS INFLUENCE
      const secAwareness = getSecondaryAwareness(c, player);
      if (!isEmpty(secAwareness) && !isEmpty(get(secAwareness, 'active_mission_ids', []))) {
        const zoneBonuses = get(secAwareness, 'objective_zone_bonuses', {});
        const objZoneKey = str(get(ev, 'zone', ''));
        if (objZoneKey !== '' && has(zoneBonuses, objZoneKey)) score += tAdd(scoreTerms, 'secondary_zone', gdFloat(get(zoneBonuses, objZoneKey, 0)));

        const enemyPush = gdFloat(get(secAwareness, 'enemy_zone_push', 0.0));
        if (enemyPush > 0.0) {
          const enemyZoneCenter = player === 1 ? vec(32.0 * PIXELS_PER_INCH, 48.0 * PIXELS_PER_INCH) : vec(12.0 * PIXELS_PER_INCH, 12.0 * PIXELS_PER_INCH);
          const distFromEnemyZone = dist(estimatedDest, enemyZoneCenter) / PIXELS_PER_INCH;
          if (distFromEnemyZone <= 8.0) score += tAdd(scoreTerms, 'secondary_enemy_push', enemyPush * 1.5);
          else if (distFromEnemyZone <= 16.0) score += tAdd(scoreTerms, 'secondary_enemy_push', enemyPush * (1.0 - (distFromEnemyZone - 8.0) / 16.0));
          else if (distFromEnemyZone <= 24.0) score += tAdd(scoreTerms, 'secondary_enemy_push', enemyPush * 0.3 * (1.0 - (distFromEnemyZone - 16.0) / 16.0));
          if (truthy(ev.is_enemy_home)) score += tAdd(scoreTerms, 'secondary_enemy_push', enemyPush * 0.5);
        }

        const defendHomeBonus = gdFloat(get(secAwareness, 'defend_home', 0.0));
        if (defendHomeBonus > 0.0 && truthy(ev.is_home)) score += tAdd(scoreTerms, 'secondary_defend_home', defendHomeBonus);

        const nmlBonus = gdFloat(get(secAwareness, 'nml_priority', 0.0));
        if (nmlBonus > 0.0 && !truthy(ev.is_home) && !truthy(ev.is_enemy_home)) score += tAdd(scoreTerms, 'secondary_no_mans_land', nmlBonus);

        const centerBonus = gdFloat(get(secAwareness, 'center_priority', 0.0));
        if (centerBonus > 0.0) {
          const destDistToCenter = dist(estimatedDest, BOARD_CENTER) / PIXELS_PER_INCH;
          if (destDistToCenter <= 6.0) score += tAdd(scoreTerms, 'secondary_center', centerBonus * (1.0 - destDistToCenter / 6.0));
          else if (destDistToCenter <= 12.0) score += tAdd(scoreTerms, 'secondary_center', centerBonus * 0.2 * (1.0 - (destDistToCenter - 6.0) / 6.0));
        }

        if (truthy(get(secAwareness, 'spread_needed', false))) {
          const covered = arr(getCoveredQuarters(c, unitsOfSnap(snapshot), player));
          const destQuarter = gdInt(getTableQuarter(c, estimatedDest));
          if (!truthy(covered[destQuarter])) score += tAdd(scoreTerms, 'secondary_spread', P('SECONDARY_SPREAD_BONUS'));
        }

        const edgeFlank = gdFloat(get(secAwareness, 'edge_flank_priority', 0.0));
        if (edgeFlank > 0.0) {
          const edgeDistIn = Math.min(estimatedDest.x, BOARD_WIDTH_PX - estimatedDest.x) / PIXELS_PER_INCH;
          const inOwnHalf = (player === 1 && estimatedDest.y < BOARD_HEIGHT_PX * 0.5) || (player === 2 && estimatedDest.y >= BOARD_HEIGHT_PX * 0.5);
          if (edgeDistIn <= 6.0 && !inOwnHalf) score += tAdd(scoreTerms, 'secondary_edge_flank', edgeFlank);
        }

        const killKws = arr(get(secAwareness, 'kill_keywords', []));
        if (killKws.length > 0 && !alreadyOnObj) {
          for (const enemyId of Object.keys(enemies)) {
            const enemy = enemies[enemyId] as Dict;
            const ec = getUnitCentroid(enemy);
            if (ec === null) continue;
            if (dist(objPos, ec) > CHARGE_RANGE_PX) continue;
            for (const ekw of arr(get(get(enemy, 'meta', {}), 'keywords', []))) {
              if (killKws.includes(str(ekw).toUpperCase())) {
                score += tAdd(scoreTerms, 'secondary_kill_proximity', P('SECONDARY_KILL_PROXIMITY_BONUS'));
                break;
              }
            }
          }
        }

        if (truthy(get(secAwareness, 'kill_proximity', false))) {
          let nearestEnemyDist = Infinity;
          for (const enemyId of Object.keys(enemies)) {
            const ec = getUnitCentroid(enemies[enemyId] as Dict);
            if (ec === null) continue;
            const d = dist(estimatedDest, ec) / PIXELS_PER_INCH;
            if (d < nearestEnemyDist) nearestEnemyDist = d;
          }
          if (nearestEnemyDist < 18.0) score += tAdd(scoreTerms, 'secondary_kill_proximity', 2.0 * (1.0 - nearestEnemyDist / 18.0));
        }

        if (truthy(get(secAwareness, 'kill_near_objectives', false))) {
          for (const enemyId of Object.keys(enemies)) {
            const ec = getUnitCentroid(enemies[enemyId] as Dict);
            if (ec === null) continue;
            if (dist(objPos, ec) > 6.0 * PIXELS_PER_INCH) continue;
            const d = dist(estimatedDest, ec) / PIXELS_PER_INCH;
            if (d < 14.0) {
              score += tAdd(scoreTerms, 'secondary_kill_proximity', 2.5 * (1.0 - d / 14.0));
              break;
            }
          }
        }
      }

      // Determine recommended action
      let action = 'move';
      let reason = 'moving to objective';
      if (alreadyOnObj) {
        action = 'hold';
        reason = 'on objective, OC needed';
      } else if (advNow) {
        action = 'advance';
        if (advChance >= 0.999) reason = gdFormat('advancing — %.1f" away, any Advance roll gets there this turn', [gapInches]);
        else reason = gdFormat('advancing — %.1f" away, %d%% chance the roll gets there this turn', [gapInches, gdInt(gdRound(advChance * 100.0))]);
      } else if (longAdv) {
        action = 'advance';
        reason = 'advancing to arrive a turn sooner';
      }

      if (riQuarterPending) {
        if (!riCoveredByUnit.has(unitId)) {
          const riOthers = new Map<string, Dict>(Object.entries(unitsOfSnap(snapshot)) as [string, Dict][]);
          riOthers.delete(unitId);
          for (const riCid of arr(get(get(unit, 'attachment_data', {}), 'attached_characters', []))) riOthers.delete(str(riCid));
          for (const riEid of arr(get(get(unit, 'transport_data', {}), 'embarked_units', []))) riOthers.delete(str(riEid));
          for (const riUid of [...riOthers.keys()]) {
            if (str(get(riOthers.get(riUid), 'embarked_in', '')) === str(unitId)) riOthers.delete(riUid);
          }
          riCoveredByUnit.set(unitId, arr(getCoveredQuarters(c, Object.fromEntries(riOthers), player)));
        }
        let riOffset: V = { x: 0, y: 0 };
        if (action !== 'hold') {
          const riPaceIn = moveInches + (action === 'advance' ? P('ADVANCE_EXPECTED_EXTRA_INCHES') : 0.0);
          riOffset = mulS(moveDirection, Math.min(riPaceIn * PIXELS_PER_INCH, distPx));
        }
        const wrPlainOffset = riOffset;
        if (advFaces.length > 0 && action === 'advance') {
          riOffset = mulS(moveDirection, Math.min((moveInches + P('ADVANCE_REROLL_EXPECTED_EXTRA_INCHES')) * PIXELS_PER_INCH, distPx));
        }
        const riQVp = gdFloat(riQuarterVp(c, unit, riOffset, riCoveredByUnit.get(unitId)!, arr(get(primaryAwareness, 'vp_rules', [])), battleRound));
        if (!veq(riOffset, wrPlainOffset)) {
          const wrPlainQVp = gdFloat(riQuarterVp(c, unit, wrPlainOffset, riCoveredByUnit.get(unitId)!, arr(get(primaryAwareness, 'vp_rules', [])), battleRound));
          if (!isEqualApprox(wrPlainQVp, riQVp)) {
            c.log(gdFormat('AIDecisionMaker: [FIX_WAAAGH_ADV_REROLL] %s -> %s RI-QUARTER quarter_vp (Advance spot M+%.2f" instead of M+%.2f") old=%.2f new=%.2f', [
              dn(unit, unitId), objId, P('ADVANCE_REROLL_EXPECTED_EXTRA_INCHES'), P('ADVANCE_EXPECTED_EXTRA_INCHES'), wrPlainQVp, riQVp]));
          }
        }
        if (riQVp > 0.0) {
          score += tAdd(scoreTerms, 'quarter_vp', riQVp);
          c.log(gdFormat('AIDecisionMaker: [REINFORCE_INSURANCE] RI-QUARTER %s -> %s (%s): ends wholly in an uncovered table quarter, +%.1f (card VP)', [dn(unit, unitId), objId, action, riQVp]));
        }
      }

      // CAPTURE-RACE
      let captureRaceLost = false;
      let captureRaceOurOc = 0;
      if (captureRaceOn && turnsToReach <= 1 && !alreadyOnObj && !raceLost && score > 0.0 && !['held_safe', 'held_threatened'].includes(str(get(ev, 'state', '')))) {
        if (!riThreatByObj.has(objId)) {
          riThreatByObj.set(objId, gdInt(riEnemyNextMoveOc(c, objPos, riObjs, enemies, mapGet(hdObjById, objId, {}), hdMm)) + gdInt(get(ev, 'enemy_oc', 0)));
        }
        const crEnemyOc = gdInt(riThreatByObj.get(objId));
        let crOurOc = gdInt(get(ev, 'friendly_oc', 0)) + gdInt(unitOc);
        let crHalf = 0;
        for (const fa of arr(get(ev, 'friendly_arrivals', []))) {
          const crUid = str(get(fa, 'unit_id', ''));
          if (crUid === str(unitId) || gdInt(fa.moves) > 1 || !movableHas(movableUnits, crUid)) continue;
          if (truthy(get(fa, 'nearest', true))) crOurOc += gdInt(fa.oc);
          else crHalf += gdInt(fa.oc);
        }
        crOurOc += gdInt(gdRound(crHalf * 0.5));
        if (crEnemyOc > 0) {
          c.log(gdFormat('AIDecisionMaker: [CAPTURE_RACE] check %s -> %s: enemy next move ~%d OC vs ours this turn %d (holders %d + unit %d + movable units within one move; lost at >= %.1fx)', [
            dn(unit, unitId), objId, crEnemyOc, crOurOc, gdInt(get(ev, 'friendly_oc', 0)), gdInt(unitOc), P('CAPTURE_RACE_LOST_RATIO')]));
        }
        if (crEnemyOc > 0 && crEnemyOc >= crOurOc * P('CAPTURE_RACE_LOST_RATIO')) {
          captureRaceLost = true;
          captureRaceOurOc = crOurOc;
          raceEnemyOc = crEnemyOc;
          const crBefore = score;
          score = tMul(scoreTerms, 'capture_race', score, P('MOVE_RACE_LOSS_FACTOR'));
          c.log(gdFormat('AIDecisionMaker: [CAPTURE_RACE] %s -> %s: the enemy can stand there with ~%d OC next move vs the %d we can have there this turn — capturing keeps %.1f of %.1f', [
            dn(unit, unitId), objId, crEnemyOc, crOurOc, score, crBefore]));
        }
      }

      // PM-3: plan earmark bias
      const planBias = planObjectiveEarmarkBonus(c, unitId, objId, player, snapshot);
      const planEarmarkLabel = str(get(planBias, 'earmark', ''));
      if (gdFloat(get(planBias, 'bonus', 0.0)) !== 0.0) score += tAdd(scoreTerms, 'plan_earmark', gdFloat(planBias.bonus));

      candidates.push({
        unit_id: unitId,
        objective_id: objId,
        objective_pos: objPos,
        score,
        earmark: planEarmarkLabel,
        action,
        reason,
        distance: distPx,
        gap_inches: gapInches,
        adv_chance: advChance,
        unit_oc: unitOc,
        already_on_obj: alreadyOnObj,
        turns_to_reach: turnsToReach,
        move_inches: moveInches,
        race_enemy_oc: raceEnemyOc,
        race_lost: raceLost,
        capture_race_lost: captureRaceLost,
        capture_race_our_oc: captureRaceOurOc,
        long_adv: longAdv,
        race_lost_walk: longAdv && r1saRaceLostAt(c, ev, unitId, gdInt(unitOc), moveInches > 0 ? gdInt(gdMax(1.0, Math.ceil(gapIn / moveInches))) : 99, raceSameTurn),
        race_our_oc: gdInt(unitOc) + gdInt(get(ev, 'friendly_oc', 0)),
        race_army_oc: raceArmyOc,
        vp_value: get(ev, 'vp_value', 0.0),
        score_terms: scoreTerms,
      });
      if (oarGapIn >= 0.0) candidates[candidates.length - 1].obj_gap_in = oarGapIn;
    }
  }

  stableSort(candidates, (a, b) => a.score > b.score);

  const assignedUnitIds = new Map<string, boolean>();

  // PASS 1: hold decisions
  const unitsOnObj = new Map<string, number>();
  for (const cand of candidates) if (cand.already_on_obj) unitsOnObj.set(cand.objective_id, mapGet(unitsOnObj, cand.objective_id, 0) + 1);
  const unitsOnObjInitial = new Map(unitsOnObj);

  const bestElsewhere = new Map<string, number>();
  for (const cand of candidates) {
    if (!cand.already_on_obj && gdInt(mapGet(objOcRemaining, cand.objective_id, 0)) > 0) {
      bestElsewhere.set(cand.unit_id, Math.max(mapGet(bestElsewhere, cand.unit_id, -Infinity), gdFloat(cand.score)));
    }
  }
  const movableOcOnObj = new Map<string, number>();
  for (const cand of candidates) {
    if (cand.already_on_obj) movableOcOnObj.set(cand.objective_id, gdInt(mapGet(movableOcOnObj, cand.objective_id, 0)) + gdInt(cand.unit_oc));
  }
  const lockedOcHolds = (oId: string): boolean => {
    const oEval = getObjEvalById(c, objEvaluations, oId);
    const locked = gdInt(get(oEval, 'friendly_oc', 0)) - gdInt(mapGet(movableOcOnObj, oId, 0));
    const threat = Math.max(gdInt(get(oEval, 'enemy_oc', 0)), gdInt(get(oEval, 'projected_enemy_oc', 0)));
    return locked > threat;
  };
  const keeperPtsW = P('KEEPER_POINTS_WEIGHT');
  const objKeeper = new Map<string, { uid: string; key: number; sufficient: boolean }>();
  for (const cand of candidates) {
    if (!cand.already_on_obj) continue;
    const kEval = getObjEvalById(c, objEvaluations, cand.objective_id);
    const kThreat = Math.max(gdInt(get(kEval, 'enemy_oc', 0)), gdInt(get(kEval, 'projected_enemy_oc', 0)));
    const sufficient = gdInt(cand.unit_oc) > kThreat;
    const kPts = gdFloat(get(get(unitOf(snapshot, cand.unit_id), 'meta', {}), 'points', 0));
    const key = mapGet(bestElsewhere, cand.unit_id, -1000.0) + (keeperPtsW * kPts) / 100.0;
    const cur = objKeeper.get(cand.objective_id);
    if (cur === undefined || (sufficient && !cur.sufficient) || (sufficient === cur.sufficient && key < cur.key)) {
      objKeeper.set(cand.objective_id, { uid: cand.unit_id, key, sufficient });
    }
  }
  const keeperOf = (oid: string): string => objKeeper.get(oid)?.uid ?? '';

  const keeperReleaseOn = P('FIX_KEEPER_RELEASE') >= 0.5;
  const keeperReleased = new Map<string, any>();
  const loneFlipOn = P('FIX_LONE_FLIP') >= 0.5;
  for (const cand of candidates) {
    const uid: string = cand.unit_id;
    const oid: string = cand.objective_id;
    if (assignedUnitIds.has(uid)) continue;
    if (!cand.already_on_obj) continue;
    const remaining = mapGet(objOcRemaining, oid, 0);
    const evalForObj = getObjEvalById(c, objEvaluations, oid);
    const objState = get(evalForObj, 'state', '');
    let shouldHold = false;
    if (remaining > 0) {
      shouldHold = true;
    } else if (objState === 'held_threatened') {
      shouldHold = true;
    } else if (keeperOf(oid) === uid && lockedOcHolds(oid) && P('PLAN_KEEP_OC_ENABLED', 1.0) >= 0.5) {
      c.log(gdFormat('AIDecisionMaker: [KEEP-OC] %s: %s freed — units that are not moving this phase already hold it (OC %d vs enemy threat %d)', [
        oid, uid, gdInt(get(evalForObj, 'friendly_oc', 0)) - gdInt(mapGet(movableOcOnObj, oid, 0)),
        Math.max(gdInt(get(evalForObj, 'enemy_oc', 0)), gdInt(get(evalForObj, 'projected_enemy_oc', 0)))]));
    } else if (keeperOf(oid) === uid) {
      const holdUnitData = unitOf(snapshot, uid);
      const holdAlive = getAliveModels(holdUnitData).length;
      const holdIsHome = truthy(get(evalForObj, 'is_home', false));
      const holdFag = getFactionAggression(c, snapshot, player);
      const holdRound = get(get(snapshot, 'meta', {}), 'battle_round', get(snapshot, 'battle_round', 1));
      const holdUnitKw = arr(get(get(holdUnitData, 'meta', {}), 'keywords', []));
      const holdIsRv = !isMeleeFocusedUnit(holdUnitData) && holdUnitKw.includes('VEHICLE') && unitHasRangedWeapons(holdUnitData);
      const holdHasMeleeRole = isMeleeFocusedUnit(holdUnitData) || (holdFag >= 1.5 && unitHasMeleeWeapons(holdUnitData) && !holdIsRv);
      if (holdIsHome && holdAlive >= 10 && holdHasMeleeRole && holdRound <= 2) {
        c.log(gdFormat('AIDecisionMaker: [AGGRO-FREE] Freeing %s from home objective %s (horde melee unit, round %d)', [uid, oid, holdRound]));
      } else {
        shouldHold = true;
        if (keeperReleaseOn && gdInt(mapGet(unitsOnObjInitial, oid, 0)) <= 1) {
          const kr = keeperReleaseCheck(c, snapshot, cand, evalForObj, candidates, enemies, player, battleRound);
          if (has(kr, 'target')) keeperReleased.set(uid, kr);
        }
        if (gdInt(get(evalForObj, 'secured_by', 0)) === player && gdInt(get(evalForObj, 'enemy_oc', 0)) === 0
          && gdInt(get(evalForObj, 'projected_enemy_oc', 0)) === 0 && P('FIX_SECURED_AWARE') >= 0.5) {
          shouldHold = false;
          keeperReleased.delete(uid);
          c.log(gdFormat('AIDecisionMaker: [FIX_SECURED_AWARE] %s keeper on secured %s old=hold new=free', [uid, oid]));
        }
      }
    }

    if (shouldHold) {
      assignments[uid] = { ...cand };
      assignments[uid].action = 'hold';
      assignments[uid].assign_pass = 'hold';
      let holdReason: string;
      const holdEval = getObjEvalById(c, objEvaluations, oid);
      if (get(holdEval, 'state', '') === 'held_threatened') holdReason = gdFormat('holding under threat (enemy OC %d nearby)', [get(holdEval, 'enemy_oc', 0)]);
      else if (gdFloat(get(holdEval, 'projected_enemy_oc', 0)) > 0) holdReason = gdFormat('holding (enemy can bring ~%d OC next move)', [get(holdEval, 'projected_enemy_oc', 0)]);
      else if (mapGet(unitsOnObjInitial, oid, 0) <= 1) holdReason = 'sole holder — leaving would drop control';
      else if (keeperOf(oid) === uid) holdReason = 'keeping hold — the other unit(s) here are freed to move';
      else holdReason = gdFormat('holding objective (OC: %d)', [cand.unit_oc]);
      assignments[uid].reason = holdReason;
      assignedUnitIds.set(uid, true);
      let holdAddsOc: number = cand.unit_oc;
      if (loneFlipOn && remaining > 0 && !['held_safe', 'held_threatened'].includes(objState)
        && unitOcAtPosition(c, cand.objective_pos, uid, unitOf(snapshot, uid), unitsOfSnap(snapshot), mapGet(hdObjById, oid, {}), hdMm) > 0) {
        holdAddsOc = 0;
        assignments[uid].lone_flip_hold = true;
        c.log(gdFormat('AIDecisionMaker: [LONE_FLIP] %s: %s holds but adds no OC (already counted: friendly %d vs enemy %d) — need stays %d (base would set %d; movable holders here: %d)', [
          oid, uid, gdInt(get(evalForObj, 'friendly_oc', 0)), gdInt(get(evalForObj, 'enemy_oc', 0)),
          remaining, Math.max(0, remaining - cand.unit_oc), gdInt(mapGet(unitsOnObjInitial, oid, 0))]));
      }
      assignments[uid].oc_consumed = Math.min(holdAddsOc, Math.max(0, remaining));
      objOcRemaining.set(oid, Math.max(0, remaining - holdAddsOc));
      unitsOnObj.set(oid, mapGet(unitsOnObj, oid, 1) - 1);
      c.log(gdFormat('AIDecisionMaker: Assigned %s to HOLD %s (OC: %d, remaining need: %d)', [uid, oid, cand.unit_oc, objOcRemaining.get(oid)]));
    }
  }

  // PASS 2
  const blockedBest = new Map<string, { objective_id: string; names: string[] }>();
  const extraObjSkipped = new Map<string, any>();
  let planBaseHolds = 0;
  let planBaseTheirs = 0;
  for (const ev of objEvaluations) {
    if (['held_safe', 'held_threatened'].includes(str(ev.state))) planBaseHolds += 1;
    else if (['enemy_weak', 'enemy_strong'].includes(str(ev.state))) planBaseTheirs += 1;
  }
  const plannedNewObjs = new Map<string, boolean>();
  for (const incOid of incomingOc.keys()) {
    const incEval = getObjEvalById(c, objEvaluations, incOid);
    if (!isEmpty(incEval) && !['held_safe', 'held_threatened'].includes(str(incEval.state))) plannedNewObjs.set(incOid, true);
  }
  const extraObjMinVp = P('PLAN_EXTRA_OBJECTIVE_MIN_VP');
  const raceRatio = P('MOVE_RACE_HOPELESS_RATIO');
  const tooLateOn = P('PLAN_TOO_LATE_ENABLED', 1.0) >= 0.5;
  const tooLate = (cd: Dict): boolean => tooLateOn && inArr(get(cd, 'action', ''), ['move', 'advance']) && battleRound + gdInt(get(cd, 'turns_to_reach', 1)) - 1 > MAX_BATTLE_ROUNDS_AI;
  const raceHopeless = (cd: Dict): boolean => {
    if (!truthy(get(cd, 'race_lost', false)) || gdInt(get(cd, 'turns_to_reach', 1)) < 3) return false;
    let ours = gdInt(get(cd, 'race_our_oc', get(cd, 'unit_oc', 1))) + gdInt(mapGet(incomingOc, str(cd.objective_id), 0));
    ours = Math.max(ours, gdInt(get(cd, 'race_army_oc', 0)));
    return gdFloat(get(cd, 'race_enemy_oc', 0)) >= raceRatio * Math.max(ours, 1);
  };
  const loneOn = P('FIX_LONE_TRIP') >= 0.5;
  const farOn = P('FIX_FAR_TRIP') >= 0.5;
  const loneSkipped = new Map<string, Map<string, boolean>>();
  const farSkipped = new Map<string, Map<string, boolean>>();
  const loneTurns = new Map<string, number>();
  if (loneOn || farOn) for (const ltC of candidates) loneTurns.set(`${ltC.unit_id}|${ltC.objective_id}`, gdInt(ltC.turns_to_reach));
  const loneTripOc = (cd: Dict): { threat: number; army: number; ours: number } => {
    const ev = getObjEvalById(c, objEvaluations, str(cd.objective_id));
    const turns = Math.max(1, gdInt(get(cd, 'turns_to_reach', 1)));
    let threat = gdInt(get(ev, 'enemy_oc', 0)) + gdInt(get(ev, 'projected_enemy_oc', 0));
    if (turns > 1) threat = Math.max(threat, gdInt(get(cd, 'race_enemy_oc', 0)));
    const base = gdInt(get(ev, 'friendly_oc', 0)) + gdInt(get(cd, 'unit_oc', 1));
    let army = base;
    let armyHalf = 0;
    for (const fa of arr(get(ev, 'friendly_arrivals', []))) {
      if (str(get(fa, 'unit_id', '')) !== str(cd.unit_id) && gdInt(fa.moves) <= turns) {
        if (truthy(get(fa, 'nearest', true))) army += gdInt(fa.oc);
        else armyHalf += gdInt(fa.oc);
      }
    }
    army += gdInt(gdRound(armyHalf * 0.5));
    let ours = base + gdInt(mapGet(incomingOc, str(cd.objective_id), 0));
    for (const aUid of Object.keys(assignments)) {
      if (str(aUid) !== str(cd.unit_id) && str(get(assignments[aUid], 'objective_id', '')) === str(cd.objective_id)
        && inArr(get(assignments[aUid], 'action', ''), ['move', 'advance'])
        && gdInt(mapGet(loneTurns, `${aUid}|${str(cd.objective_id)}`, 99)) <= turns) {
        ours += unitAliveOc(c, unitOf(snapshot, aUid));
      }
    }
    return { threat, army, ours };
  };
  const loneTrip = (cd: Dict): boolean => {
    if (!loneOn || !inArr(get(cd, 'action', ''), ['move', 'advance']) || truthy(get(cd, 'already_on_obj', false))) return false;
    const ev = getObjEvalById(c, objEvaluations, str(cd.objective_id));
    if (isEmpty(ev) || truthy(get(ev, 'is_home', false))) return false;
    if (!loneTripFragile(c, unitOf(snapshot, str(cd.unit_id)))) return false;
    const lt = loneTripOc(cd);
    return lt.threat > lt.army && lt.threat >= raceRatio * Math.max(lt.ours, 1);
  };
  const farTripOc = (cd: Dict): { skip: boolean; threat?: number; near?: number } => {
    if (!farOn || !inArr(get(cd, 'action', ''), ['move', 'advance']) || truthy(get(cd, 'already_on_obj', false))) return { skip: false };
    if (gdInt(get(cd, 'turns_to_reach', 1)) < 2) return { skip: false };
    const ev = getObjEvalById(c, objEvaluations, str(cd.objective_id));
    if (isEmpty(ev) || truthy(get(ev, 'is_home', false))) return { skip: false };
    const ft = loneTripOc(cd);
    const ownOc = gdInt(get(cd, 'unit_oc', 1));
    const turns = gdInt(get(cd, 'turns_to_reach', 1));
    const nearMoves = Math.min(turns, FAR_TRIP_HELP_MOVES);
    let helpFull = 0;
    let helpHalf = 0;
    for (const fa of arr(get(ev, 'friendly_arrivals', []))) {
      if (str(get(fa, 'unit_id', '')) !== str(cd.unit_id) && gdInt(fa.moves) <= nearMoves) {
        if (truthy(get(fa, 'nearest', true))) helpFull += gdInt(fa.oc);
        else helpHalf += gdInt(fa.oc);
      }
    }
    const help = Math.max(helpFull + gdInt(gdRound(helpHalf * 0.5)), ft.ours - gdInt(get(ev, 'friendly_oc', 0)) - ownOc);
    let threat = ft.threat;
    if (turns > FAR_TRIP_HELP_MOVES) {
      let eFull = 0;
      let eHalf = 0;
      for (const ea of arr(get(ev, 'enemy_arrivals', []))) {
        if (gdInt(ea.moves) <= nearMoves) {
          if (truthy(get(ea, 'nearest', true))) eFull += gdInt(ea.oc);
          else eHalf += gdInt(ea.oc);
        }
      }
      threat = Math.max(gdInt(get(ev, 'enemy_oc', 0)) + gdInt(get(ev, 'projected_enemy_oc', 0)),
        gdInt(get(ev, 'enemy_oc', 0)) + eFull + gdInt(gdRound(eHalf * 0.5)));
    }
    const near = gdInt(get(ev, 'friendly_oc', 0)) + ownOc + help;
    return { skip: help < ownOc && threat > near, threat, near };
  };
  const farTrip = (cd: Dict): boolean => farTripOc(cd).skip;
  const repriceCapture = (cOid: string): any => {
    const ev = getObjEvalById(c, objEvaluations, cOid);
    if (isEmpty(ev) || ['held_safe', 'held_threatened'].includes(str(ev.state)) || plannedNewObjs.has(cOid) || plannedNewObjs.size === 0) {
      return { drop: 0.0, skip: false };
    }
    const extra = plannedNewObjs.size;
    const cPos = get(ev, 'position', null) as V | null;
    const newVp = gdFloat(estimateObjectiveVpValue(c, {
      is_home: truthy(get(ev, 'is_home', false)),
      is_enemy_home: truthy(get(ev, 'is_enemy_home', false)),
      is_central: cPos !== null && dist(cPos, BOARD_CENTER) <= 4.0 * PIXELS_PER_INCH,
      is_held_by_me: false,
    }, player, planBaseHolds + extra, planBaseTheirs).vp);
    const denial = ['enemy_weak', 'enemy_strong', 'contested'].includes(str(ev.state));
    return {
      drop: Math.max(gdFloat(get(ev, 'vp_value', 0.0)) - newVp, 0.0),
      new_vp: newVp,
      extra,
      skip: !denial && !truthy(get(ev, 'is_home', false)) && newVp < extraObjMinVp && gdFloat(get(ev, 'vp_value', 0.0)) >= extraObjMinVp,
    };
  };
  const overcommitOn = P('FIX_OVERCOMMIT') >= 0.5;
  const overcommitTurns = new Map<string, number>();
  const overcommitFutile = (cd: Dict): any => {
    if (!overcommitOn || !inArr(get(cd, 'action', ''), ['move', 'advance']) || !truthy(get(cd, 'race_lost', false)) || gdInt(get(cd, 'turns_to_reach', 1)) < 2) return {};
    const ev = getObjEvalById(c, objEvaluations, str(cd.objective_id));
    const others: string[] = [...mapGet(incomingNames, str(cd.objective_id), [] as string[])];
    let ours = gdInt(get(ev, 'friendly_oc', 0)) + gdInt(mapGet(incomingOc, str(cd.objective_id), 0)) + gdInt(get(cd, 'unit_oc', 1));
    for (const aUid of Object.keys(assignments)) {
      if (str(aUid) !== str(cd.unit_id) && str(get(assignments[aUid], 'objective_id', '')) === str(cd.objective_id)
        && inArr(get(assignments[aUid], 'action', ''), ['move', 'advance'])) {
        ours += gdInt(get(assignments[aUid], 'unit_oc', 0));
        others.push(dn(unitOf(snapshot, aUid), aUid));
      }
    }
    if (others.length === 0 || ours >= gdInt(get(cd, 'race_enemy_oc', 0))) return {};
    return { ours, enemy: gdInt(get(cd, 'race_enemy_oc', 0)), others };
  };
  const overcommitRedirect = (cd: Dict): any => {
    for (const alt of candidates) {
      if (alt.unit_id !== cd.unit_id || alt.objective_id === cd.objective_id || !['move', 'advance'].includes(alt.action)
        || gdInt(alt.turns_to_reach) > gdInt(cd.turns_to_reach) || gdInt(mapGet(objOcRemaining, alt.objective_id, 0)) <= 0) continue;
      if (truthy(get(repriceCapture(alt.objective_id), 'skip', false)) || tooLate(alt) || raceHopeless(alt) || loneTrip(alt)) continue;
      if (!isEmpty(overcommitFutile(alt))) continue;
      return alt;
    }
    return {};
  };

  const applyCaptureAssignment = (cand: any): void => {
    const cUid: string = cand.unit_id;
    const cOid: string = cand.objective_id;
    const cRemaining = mapGet(objOcRemaining, cOid, 0);
    const cPrice = repriceCapture(cOid);
    assignments[cUid] = { ...cand };
    if (gdFloat(get(cPrice, 'drop', 0.0)) > 0.0) {
      const cTerms: Dict = { ...(get(cand, 'score_terms', {}) as Dict) };
      assignments[cUid].score = gdFloat(cand.score) + tAdd(cTerms, 'vp_after_commitments', -gdFloat(cPrice.drop) * P('WEIGHT_VP_PER_POINT'));
      assignments[cUid].score_terms = cTerms;
    }
    const cEval = getObjEvalById(c, objEvaluations, cOid);
    if (!isEmpty(cEval) && !['held_safe', 'held_threatened'].includes(str(cEval.state))) plannedNewObjs.set(cOid, true);
    assignedUnitIds.set(cUid, true);
    assignments[cUid].oc_consumed = Math.min(cand.unit_oc, Math.max(0, cRemaining));
    objOcRemaining.set(cOid, Math.max(0, cRemaining - cand.unit_oc));
    const evalForAssign = getObjEvalById(c, objEvaluations, cOid);
    let assignReason: string = cand.reason;
    if (['move', 'advance'].includes(cand.action)) {
      const st = get(evalForAssign, 'state', '');
      const proj = get(evalForAssign, 'projected_enemy_oc', 0);
      if (inArr(st, ['enemy_weak', 'enemy_strong', 'contested'])) {
        assignReason = gdFormat('flipping it (enemy holds with OC %d)', [get(evalForAssign, 'enemy_oc', 0)]);
      } else if (inArr(st, ['held_safe', 'held_threatened'])) {
        assignReason = gdFormat('reinforcing it (we hold with OC %d, enemy can bring ~%d)', [
          gdInt(get(evalForAssign, 'friendly_oc', 0)), Math.max(gdInt(get(evalForAssign, 'enemy_oc', 0)), gdInt(proj))]);
      } else if (truthy(get(cand, 'race_lost', false))) {
        assignReason = gdFormat('racing for it (enemy can have ~%d OC there before we arrive in %d turns)', [get(cand, 'race_enemy_oc', 0), gdInt(get(cand, 'turns_to_reach', 1))]);
      } else if (truthy(get(cand, 'capture_race_lost', false))) {
        assignReason = gdFormat('capturing it, but unlikely to keep it (enemy can bring ~%d OC next move vs our %d)', [
          gdInt(get(cand, 'race_enemy_oc', 0)), gdInt(get(cand, 'capture_race_our_oc', 0))]);
      } else if (gdFloat(proj) > 0) {
        assignReason = gdFormat('capturing it (enemy can bring ~%d OC next move)', [proj]);
      } else {
        assignReason = 'capturing it (uncontrolled)';
      }
      if (objOcRemaining.get(cOid)! > 0) assignReason += gdFormat(', needs %d more OC after this unit', [objOcRemaining.get(cOid)]);
      if (gdFloat(get(cPrice, 'drop', 0.0)) > 0.0) {
        assignReason += gdFormat(' — worth ~%.0f VP with the %d other objective(s) this plan takes', [gdFloat(cPrice.new_vp), gdInt(cPrice.extra)]);
      }
      const cAdv = gdFloat(get(cand, 'adv_chance', 0.0));
      if (cand.action === 'advance' && cAdv > 0.0) {
        if (cAdv >= 0.999) assignReason += gdFormat('; Advancing: %.1f" to go, any roll gets there this turn', [gdFloat(get(cand, 'gap_inches', 0.0))]);
        else assignReason += gdFormat('; Advancing: %.1f" to go, %d%% the roll gets there this turn', [gdFloat(get(cand, 'gap_inches', 0.0)), gdInt(gdRound(cAdv * 100.0))]);
      }
    }
    assignments[cUid].reason = assignReason;
    assignments[cUid].assign_pass = 'capture';
    c.log(gdFormat('AIDecisionMaker: Assigned %s to %s %s (score: %.1f, reason: %s)', [cUid, str(cand.action).toUpperCase(), cOid, cand.score, assignReason]));
  };

  // R1-HOME-LAST
  const homeLast = new Map<string, boolean>();
  const homeDeferred = new Map<string, any>();
  const homeDeferredFwd = new Map<string, any>();
  if (P('FIX_R1_HOME_CAPTURE') >= 0.5 && battleRound === 1) {
    const hlPrimary = getPrimaryAwareness(c, player);
    const hlSecondary = getSecondaryAwareness(c, player);
    let hlHomeHint = false;
    let hlAnyHint = false;
    for (const hlH of arr(get(hlSecondary, 'vp_objective_hints', []))) {
      if (hlH !== null && typeof hlH === 'object' && !Array.isArray(hlH)) {
        hlHomeHint = hlHomeHint || str(get(hlH, 'kind', '')) === 'home';
        hlAnyHint = hlAnyHint || str(get(hlH, 'kind', '')) === 'any';
      }
    }
    const hlCardPays = truthy(get(hlPrimary, 'hold_home_required', false)) || hlHomeHint || (gdFloat(get(hlSecondary, 'defend_home', 0.0)) > 0.0 && !hlAnyHint);
    const hlEnemyRound = enemyNextTurnRound(c, snapshot, player, battleRound);
    for (const hlEv of objEvaluations) {
      const hlId = str(hlEv.id);
      if (!truthy(get(hlEv, 'is_home', false)) || str(get(hlEv, 'state', '')) !== 'uncontrolled'
        || gdInt(mapGet(objOcRemaining, hlId, 0)) <= 0 || gdInt(mapGet(incomingOc, hlId, 0)) > 0) continue;
      if (hlCardPays) {
        c.log(`AIDecisionMaker: R1-HOME-LAST ${hlId}: captured as before — a card pays for holding home`);
        continue;
      }
      if (keeperReleasePrimaryCounts(c, player, hlEv)) {
        c.log(`AIDecisionMaker: R1-HOME-LAST ${hlId}: captured as before — the primary card counts it`);
        continue;
      }
      const hlThreat = keeperReleaseThreat(c, snapshot, hlEv, enemies, player, hlEnemyRound);
      if (hlThreat !== '') {
        c.log(`AIDecisionMaker: R1-HOME-LAST ${hlId}: captured as before — ${hlThreat}`);
        continue;
      }
      homeLast.set(hlId, true);
    }
  }
  const homeLastForward = (cd: any, homeVp: number): any => {
    for (const fc of candidates) {
      if (fc.unit_id !== cd.unit_id || fc.objective_id === cd.objective_id || !['move', 'advance'].includes(fc.action)) continue;
      const fEv = getObjEvalById(c, objEvaluations, fc.objective_id);
      if (isEmpty(fEv) || truthy(get(fEv, 'is_home', false)) || gdFloat(get(fEv, 'vp_value', 0.0)) < homeVp) continue;
      if (gdInt(mapGet(objOcRemaining, fc.objective_id, 0)) <= 0 || truthy(get(repriceCapture(fc.objective_id), 'skip', false))
        || tooLate(fc) || raceHopeless(fc) || loneTrip(fc)) continue;
      return fc;
    }
    return {};
  };

  for (const cand of candidates) {
    const uid: string = cand.unit_id;
    const oid: string = cand.objective_id;
    if (assignedUnitIds.has(uid)) continue;
    const remaining = mapGet(objOcRemaining, oid, 0);
    if (remaining <= 0) {
      if (mapGet(incomingOc, oid, 0) > 0 && !blockedBest.has(uid)) blockedBest.set(uid, { objective_id: oid, names: mapGet(incomingNames, oid, [] as string[]) });
      continue;
    }
    if (homeLast.has(oid) && ['move', 'advance'].includes(cand.action) && !loneTripFragile(c, unitOf(snapshot, uid))
      && !str(get(cand, 'earmark', '')).startsWith('HOLD_OBJECTIVE')) {
      const hlFwd = homeLastForward(cand, gdFloat(get(getObjEvalById(c, objEvaluations, oid), 'vp_value', 0.0)));
      if (!isEmpty(hlFwd)) {
        homeDeferred.set(uid, cand);
        homeDeferredFwd.set(uid, hlFwd);
        c.log(gdFormat('AIDecisionMaker: [R1_HOME_CAPTURE] %s: not sending %s home yet (score %.1f) — no enemy can reach it before our next turn, and it can go forward (best: %s %s, score %.1f)', [
          oid, uid, gdFloat(cand.score), str(hlFwd.action).toUpperCase(), hlFwd.objective_id, gdFloat(hlFwd.score)]));
        continue;
      }
    }
    const price = repriceCapture(oid);
    if (truthy(get(price, 'skip', false))) {
      if (!extraObjSkipped.has(uid)) {
        extraObjSkipped.set(uid, { objective_id: oid, vp: gdFloat(price.new_vp), extra: gdInt(price.extra) });
        c.log(gdFormat('AIDecisionMaker: [DIM-RETURNS] %s: not sending %s — with %d other objective(s) the plan already takes, %s adds only ~%.1f VP (primary cap / flat award)', [
          oid, uid, gdInt(price.extra), oid, gdFloat(price.new_vp)]));
      }
      continue;
    }
    if (tooLate(cand)) {
      if (!extraObjSkipped.has(uid)) {
        extraObjSkipped.set(uid, { objective_id: oid, too_late: gdInt(get(cand, 'turns_to_reach', 1)) });
        c.log(gdFormat('AIDecisionMaker: [TOO-LATE] %s: not sending %s — it needs %d turns and would arrive after the last battle round', [oid, uid, gdInt(get(cand, 'turns_to_reach', 1))]));
      }
      continue;
    }
    if (raceHopeless(cand)) {
      if (!extraObjSkipped.has(uid)) {
        extraObjSkipped.set(uid, { objective_id: oid, race_enemy_oc: gdInt(cand.race_enemy_oc), turns: gdInt(get(cand, 'turns_to_reach', 1)) });
        c.log(gdFormat('AIDecisionMaker: [RACE-SKIP] %s: not sending %s — the enemy can have ~%d OC there before it arrives in %d turn(s), vs our %d', [
          oid, uid, gdInt(cand.race_enemy_oc), gdInt(get(cand, 'turns_to_reach', 1)), gdInt(get(cand, 'race_our_oc', 0)) + gdInt(mapGet(incomingOc, oid, 0))]));
      }
      continue;
    }
    if (loneTrip(cand)) {
      const ltSkip = loneTripOc(cand);
      if (!loneSkipped.has(uid)) loneSkipped.set(uid, new Map());
      loneSkipped.get(uid)!.set(oid, true);
      if (!extraObjSkipped.has(uid)) extraObjSkipped.set(uid, { objective_id: oid, lone_trip: true, threat: ltSkip.threat, ours: ltSkip.ours });
      c.log(gdFormat('AIDecisionMaker: [LONE-TRIP] %s: not sending %s — a fragile unit; the enemy can have ~%d OC there (our army ~%d) vs the %d OC this plan puts there', [
        oid, uid, ltSkip.threat, ltSkip.army, ltSkip.ours]));
      continue;
    }
    const ftSkip = farTripOc(cand);
    if (ftSkip.skip) {
      if (!farSkipped.has(uid)) farSkipped.set(uid, new Map());
      farSkipped.get(uid)!.set(oid, true);
      if (!extraObjSkipped.has(uid)) extraObjSkipped.set(uid, { objective_id: oid, far_trip: true, turns: gdInt(get(cand, 'turns_to_reach', 1)), threat: ftSkip.threat, ours: ftSkip.near });
      c.log(gdFormat('AIDecisionMaker: [FAR-TRIP] %s: not sending %s — %d turn(s) away, the enemy can have ~%d OC there vs the %d OC we can have there, and no other unit can join it in time', [
        oid, uid, gdInt(get(cand, 'turns_to_reach', 1)), ftSkip.threat, ftSkip.near]));
      continue;
    }

    // OVERCOMMIT
    const ocFutile = overcommitFutile(cand);
    if (!isEmpty(ocFutile)) {
      const ocAlt = overcommitRedirect(cand);
      if (!isEmpty(ocAlt)) {
        applyCaptureAssignment(ocAlt);
        overcommitTurns.set(uid, gdInt(cand.turns_to_reach));
        assignments[uid].coordination_note = gdFormat('not stacking on %s — %s already going there, and even with this unit the plan has ~%d OC there vs ~%d enemy OC by the time it arrives; sent to %s instead', [
          oid, join(ocFutile.others), gdInt(ocFutile.ours), gdInt(ocFutile.enemy), ocAlt.objective_id]);
        c.log(gdFormat('AIDecisionMaker: [OVERCOMMIT] %s: not stacking %s on it (%s already going; %d OC with it vs ~%d enemy OC in %d turn(s)) — %s instead (score %.1f vs %.1f)', [
          oid, uid, join(ocFutile.others), gdInt(ocFutile.ours), gdInt(ocFutile.enemy), gdInt(get(cand, 'turns_to_reach', 1)), ocAlt.objective_id, gdFloat(ocAlt.score), gdFloat(cand.score)]));
        const ocFt = farTripOc(ocAlt);
        if (ocFt.skip) {
          c.log(gdFormat('AIDecisionMaker: [OVERCOMMIT] %s: %s goes there alone — a race FAR-TRIP skips (~%d enemy OC vs %d), taken over the lost top-up on %s', [
            ocAlt.objective_id, uid, gdInt(ocFt.threat), gdInt(ocFt.near), oid]));
        }
        continue;
      }
    }

    // OBJ-ASSIGN-1
    const closerMargin = P('MOVE_ASSIGN_CLOSER_MARGIN');
    const closerMinIn = P('MOVE_ASSIGN_CLOSER_MIN_INCHES');
    const neededCover = Math.min(gdInt(cand.unit_oc), remaining);
    const candArrival = captureArrival(c, cand);
    let closer: any = {};
    let closerArrival: any = {};
    for (const alt of candidates) {
      if (alt.objective_id !== oid || alt.unit_id === uid || assignedUnitIds.has(alt.unit_id)) continue;
      if (!['move', 'advance'].includes(alt.action)) continue;
      if (homeLast.has(oid) && homeDeferred.has(alt.unit_id)) continue;
      if (gdFloat(alt.score) < gdFloat(cand.score) - closerMargin) continue;
      if (Math.min(gdInt(alt.unit_oc), remaining) < neededCover) continue;
      if (loneTrip(alt)) continue;
      if (farTrip(alt)) continue;
      const altArrival = captureArrival(c, alt);
      const quicker = gdFloat(altArrival.expected) <= gdFloat(candArrival.expected) - 0.5
        || (Math.abs(gdFloat(altArrival.expected) - gdFloat(candArrival.expected)) < 0.01 && altArrival.spare_in >= candArrival.spare_in + closerMinIn);
      if (!quicker) continue;
      if (isEmpty(closer) || gdFloat(altArrival.expected) < gdFloat(closerArrival.expected) - 0.01
        || (Math.abs(gdFloat(altArrival.expected) - gdFloat(closerArrival.expected)) < 0.01 && altArrival.spare_in > closerArrival.spare_in)) {
        closer = alt;
        closerArrival = altArrival;
      }
    }
    if (!isEmpty(closer)) {
      applyCaptureAssignment(closer);
      const farName = dn(unitOf(snapshot, uid), uid);
      assignments[closer.unit_id].reason += gdFormat(' — quicker to reach than %s (%s at M%d vs %s at M%d)', [
        farName, arrivalText(c, closer, closerArrival), gdInt(closer.move_inches), arrivalText(c, cand, candArrival), gdInt(cand.move_inches)]);
      c.log(gdFormat('AIDecisionMaker: [OBJ-ASSIGN-1] %s: %s arrives quicker than %s (%.2f expected phase(s), %.1f" spare vs %.2f, %.1f" spare; score %.1f vs %.1f) — it takes the objective', [
        oid, closer.unit_id, uid, gdFloat(closerArrival.expected), closerArrival.spare_in, gdFloat(candArrival.expected), candArrival.spare_in, gdFloat(closer.score), gdFloat(cand.score)]));
      if (mapGet(objOcRemaining, oid, 0) <= 0) continue;
    }

    applyCaptureAssignment(cand);
  }

  // R1-HOME-LAST: settle deferred homes
  const hlOk = (cd: any): boolean => ['move', 'advance'].includes(get(cd, 'action', '')) && gdInt(captureArrival(c, cd).phases) === 1 && !tooLate(cd) && !raceHopeless(cd);
  const hlUndo = (hlUid: string, why: string): void => {
    const hlHome = homeDeferred.get(hlUid);
    let hlWas = '';
    if (has(assignments, hlUid)) {
      const hlOld = assignments[hlUid];
      hlWas = str(get(hlOld, 'objective_id', ''));
      if (get(hlOld, 'assign_pass', '') === 'capture') objOcRemaining.set(hlWas, gdInt(mapGet(objOcRemaining, hlWas, 0)) + gdInt(get(hlOld, 'oc_consumed', 0)));
      delete assignments[hlUid];
      assignedUnitIds.delete(hlUid);
    }
    homeDeferred.delete(hlUid);
    homeDeferredFwd.delete(hlUid);
    if (gdInt(mapGet(objOcRemaining, hlHome.objective_id, 0)) <= 0) return;
    applyCaptureAssignment(hlHome);
    c.log(gdFormat('AIDecisionMaker: [R1_HOME_CAPTURE] %s: %s takes it after all (%s%s)', [hlHome.objective_id, hlUid, why, hlWas !== '' ? gdFormat(', leaving %s', [hlWas]) : '']));
  };
  for (const hlD of [...homeDeferred.keys()]) {
    const hlHomeVp = gdFloat(get(getObjEvalById(c, objEvaluations, homeDeferred.get(hlD).objective_id), 'vp_value', 0.0));
    const hlCur = get(assignments, hlD, {});
    let hlCurVp = -1.0;
    if (get(hlCur, 'assign_pass', '') === 'capture') hlCurVp = gdFloat(get(getObjEvalById(c, objEvaluations, str(get(hlCur, 'objective_id', ''))), 'vp_value', 0.0));
    if (hlCurVp < hlHomeVp) hlUndo(str(hlD), gdFormat('its forward capture fell through — worth %.1f VP vs %.1f at home', [Math.max(hlCurVp, 0.0), hlHomeVp]));
  }
  for (const hlOid of homeLast.keys()) {
    if (gdInt(mapGet(objOcRemaining, hlOid, 0)) <= 0) continue;
    let hlAny = false;
    for (const hlD of homeDeferred.keys()) if (str(homeDeferred.get(hlD).objective_id) === str(hlOid)) hlAny = true;
    if (!hlAny) continue;
    let hlSpare: any = {};
    for (const hlC of candidates) {
      if (hlC.objective_id === hlOid && !assignedUnitIds.has(hlC.unit_id) && !homeDeferred.has(hlC.unit_id) && hlOk(hlC)) {
        hlSpare = hlC;
        break;
      }
    }
    if (!isEmpty(hlSpare)) {
      applyCaptureAssignment(hlSpare);
      assignments[hlSpare.unit_id].coordination_note = 'takes home after the plan sent the stronger units forward';
      c.log(gdFormat('AIDecisionMaker: [R1_HOME_CAPTURE] %s: %s takes it (spare after the forward captures, there this turn, score %.1f)', [hlOid, hlSpare.unit_id, gdFloat(hlSpare.score)]));
      for (const hlD of homeDeferred.keys()) {
        if (str(homeDeferred.get(hlD).objective_id) === str(hlOid) && has(assignments, hlD)) {
          assignments[hlD].coordination_note = gdFormat('not capturing %s in round 1 — no enemy can reach it before our next turn; %s takes it', [
            hlOid, dn(unitOf(snapshot, hlSpare.unit_id), hlSpare.unit_id)]);
        }
      }
      continue;
    }
    let hlBack = '';
    let hlBackGain = Infinity;
    for (const hlD of homeDeferred.keys()) {
      if (str(homeDeferred.get(hlD).objective_id) !== str(hlOid) || !hlOk(homeDeferred.get(hlD))) continue;
      const hlCur = get(assignments, hlD, {});
      if (get(hlCur, 'assign_pass', '') !== 'capture') continue;
      const hlGain = gdFloat(get(hlCur, 'score', 0.0)) - gdFloat(homeDeferred.get(hlD).score);
      if (hlGain < hlBackGain) {
        hlBackGain = hlGain;
        hlBack = str(hlD);
      }
    }
    if (hlBack !== '') {
      hlUndo(hlBack, gdFormat('no spare unit gets there this turn — its forward trip was worth least, %+.1f', [hlBackGain]));
      continue;
    }
    for (const hlD of [...homeDeferred.keys()]) {
      if (str(homeDeferred.get(hlD).objective_id) === str(hlOid)) {
        hlUndo(str(hlD), 'no unit gets there this turn at its Normal pace');
        break;
      }
    }
  }

  // PASS 2.5 (COORD-4): ATTACK-INTENT CONVERSION
  for (const uid of Object.keys(assignments)) {
    const a = assignments[uid];
    if (!inArr(get(a, 'action', ''), ['hold', 'move', 'advance'])) continue;
    const aUnit = unitOf(snapshot, uid);
    if (isEmpty(aUnit)) continue;
    const gate = meleeChaseGate(c, aUnit, uid, a, enemies, friendlyUnits, snapshot, player);
    if (isEmpty(gate)) continue;
    const aOid = str(get(a, 'objective_id', ''));
    let reopened = gdInt(get(a, 'oc_consumed', 0));
    if (get(a, 'action', '') === 'hold') {
      const hEval = getObjEvalById(c, objEvaluations, aOid);
      const hThreat = Math.max(gdInt(get(hEval, 'enemy_oc', 0)), gdInt(get(hEval, 'projected_enemy_oc', 0)));
      const hLeft = gdInt(get(hEval, 'friendly_oc', 0)) - gdInt(get(a, 'unit_oc', 1));
      if (loneFlipOn && truthy(get(a, 'lone_flip_hold', false))) {
        const lfBaseReopen = Math.max(reopened, hThreat - hLeft + 1);
        reopened = unitOcAtPosition(c, get(a, 'objective_pos', null) as V, uid, aUnit, unitsOfSnap(snapshot), mapGet(hdObjById, aOid, {}), hdMm);
        c.log(gdFormat('AIDecisionMaker: [LONE_FLIP] %s: %s leaves a zero-consumption hold — re-open %d (its in-range OC; base would re-open %d)', [aOid, uid, reopened, lfBaseReopen]));
      } else {
        reopened = Math.max(reopened, hThreat - hLeft + 1);
      }
    }
    if (reopened > 0 && objOcRemaining.has(aOid)) {
      objOcRemaining.set(aOid, objOcRemaining.get(aOid)! + reopened);
      c.log(gdFormat('AIDecisionMaker: [COORD-4] %s: OC need re-opened to %d (planned unit is attacking instead)', [aOid, objOcRemaining.get(aOid)]));
    }
    const aUnitName = dn(aUnit, uid);
    assignments[uid] = {
      objective_id: aOid,
      objective_pos: get(a, 'objective_pos', null),
      action: 'attack',
      assign_pass: 'attack',
      attack_target_id: gate.target_id,
      attack_target_name: gate.target_name,
      attack_advance: gate.advance,
      score: get(a, 'score', 0.0),
      score_terms: { ...(get(a, 'score_terms', {}) as Dict) },
      reason: gate.reason,
      distance: gdFloat(gate.distance_inches) * PIXELS_PER_INCH,
      unit_oc: get(a, 'unit_oc', 1),
    };
    c.log(gdFormat('AIDecisionMaker: [COORD-4] %s converted to ATTACK %s (%.1f" away) — %s', [aUnitName, gate.target_name, gate.distance_inches, gate.reason]));
  }

  // COORD-4 backfill
  for (const cand of candidates) {
    if (mapGet(objOcRemaining, cand.objective_id, 0) <= 0) continue;
    if (truthy(get(repriceCapture(cand.objective_id), 'skip', false))) continue;
    if (raceHopeless(cand) || tooLate(cand)) continue;
    if (loneTrip(cand)) continue;
    if (farTrip(cand)) continue;
    if (assignedUnitIds.has(cand.unit_id)) {
      const cur = get(assignments, cand.unit_id, {});
      if (get(cur, 'assign_pass', '') !== 'capture' || !['move', 'advance'].includes(cand.action)
        || get(cur, 'objective_id', '') === cand.objective_id || gdFloat(cand.score) <= gdFloat(get(cur, 'score', 0.0))) continue;
      if (!isEmpty(overcommitFutile(cand)) || (overcommitTurns.has(cand.unit_id) && gdInt(cand.turns_to_reach) > gdInt(overcommitTurns.get(cand.unit_id)))) continue;
      const oldOid = str(get(cur, 'objective_id', ''));
      objOcRemaining.set(oldOid, mapGet(objOcRemaining, oldOid, 0) + gdInt(get(cur, 'oc_consumed', 0)));
      delete assignments[cand.unit_id];
      assignedUnitIds.delete(cand.unit_id);
      applyCaptureAssignment(cand);
      assignments[cand.unit_id].reason += gdFormat(' — switched from %s to backfill for a unit that went hunting', [oldOid]);
      c.log(gdFormat('AIDecisionMaker: [OBJ-BACKFILL-1] %s switches %s -> %s (score %.1f > %.1f)', [cand.unit_id, oldOid, cand.objective_id, gdFloat(cand.score), gdFloat(get(cur, 'score', 0.0))]));
      continue;
    }
    applyCaptureAssignment(cand);
    assignments[cand.unit_id].reason += ' — backfilling for a unit that went hunting';
  }

  // PASS 3: screening / denial / support
  const enemyReserves = arr(getEnemyReserves(c, snapshot, player));
  const hasEnemyReserves = enemyReserves.length > 0;
  if (hasEnemyReserves) {
    c.log(gdFormat('AIDecisionMaker: [SCREEN] Detected %d enemy units in reserves:', [enemyReserves.length]));
    for (const er of enemyReserves) c.log(gdFormat('  %s (%s, %dpts)', [er.name, er.reserve_type, er.points]));
  }
  const screenerPositions: V[] = [];
  for (const uid of assignedUnitIds.keys()) {
    const ac = getUnitCentroid(unitOf(snapshot, uid));
    if (ac !== null) screenerPositions.push(ac);
  }
  let denialPositions: any[] = [];
  if (hasEnemyReserves) {
    denialPositions = arr(calculateDenialPositions(c, snapshot, objectives, objEvaluations, friendlyUnits, player, screenerPositions));
    if (denialPositions.length > 0) {
      c.log(gdFormat('AIDecisionMaker: [SCREEN] Calculated %d denial positions:', [denialPositions.length]));
      for (const dp of denialPositions) c.log(gdFormat('  pos=(%.0f,%.0f) priority=%.1f reason=%s', [dp.position.x, dp.position.y, dp.priority, dp.reason]));
    }
  }
  const corridorBlockingPositions = arr(calculateCorridorBlockingPositions(c, snapshot, objectives, objEvaluations, enemies, friendlyUnits, player, screenerPositions));
  if (corridorBlockingPositions.length > 0) {
    c.log(gdFormat('AIDecisionMaker: [BLOCK] Calculated %d corridor blocking positions:', [corridorBlockingPositions.length]));
    for (const bp of corridorBlockingPositions) c.log(gdFormat('  pos=(%.0f,%.0f) priority=%.1f reason=%s', [bp.position.x, bp.position.y, bp.priority, bp.reason]));
  }

  const unassignedUnits: { unit_id: string; unit: Dict; centroid: V }[] = [];
  for (const unitId of movableKeys) {
    if (assignedUnitIds.has(unitId)) continue;
    const moveTypes = movableTypes(movableUnits, unitId);
    const isEngaged = moveTypes.includes('BEGIN_FALL_BACK') && !moveTypes.includes('BEGIN_NORMAL_MOVE');
    if (isEngaged) continue;
    const unit = unitOf(snapshot, unitId);
    const centroid = getUnitCentroid(unit);
    if (centroid === null) continue;
    unassignedUnits.push({ unit_id: unitId, unit, centroid });
  }
  stableSort(unassignedUnits, (a, b) => {
    const aScreen = truthy(isScreeningCandidate(c, a.unit));
    const bScreen = truthy(isScreeningCandidate(c, b.unit));
    if (aScreen !== bScreen) return aScreen;
    return false;
  });

  const supportCounts = new Map<string, number>();
  for (const scUid of Object.keys(assignments)) {
    const scOid = str(get(assignments[scUid], 'objective_id', ''));
    const scAction = str(get(assignments[scUid], 'action', ''));
    if (scOid.startsWith('obj') && ['hold', 'move', 'advance'].includes(scAction)) supportCounts.set(scOid, mapGet(supportCounts, scOid, 0) + 1);
  }
  for (const incOid of incomingNames.keys()) supportCounts.set(incOid, mapGet(supportCounts, incOid, 0) + incomingNames.get(incOid)!.length);

  let denialIdx = 0;
  let blockIdx = 0;
  const screenSpacing = gdFloat(screenSpacingPx(c, snapshot, player));
  for (const entry of unassignedUnits) {
    const unitId = entry.unit_id;
    const unit = entry.unit;
    const centroid = entry.centroid;
    const isScreenCandidate = truthy(isScreeningCandidate(c, unit));

    if (hasEnemyReserves && isScreenCandidate && denialIdx < denialPositions.length) {
      const denial = denialPositions[denialIdx];
      const denialPos = denial.position as V;
      const distToDenial = dist(centroid, denialPos);
      let tooCloseToScreener = false;
      for (const sp of screenerPositions) {
        if (dist(denialPos, sp) < screenSpacing * 0.5) {
          tooCloseToScreener = true;
          break;
        }
      }
      if (!tooCloseToScreener) {
        const screenTerms: Dict = {};
        let score = tAdd(screenTerms, 'screen_base', P('SCREEN_SCORE_BASE'));
        score += tAdd(screenTerms, 'denial_priority', gdFloat(denial.priority));
        score += tAdd(screenTerms, 'screen_distance', -((distToDenial / PIXELS_PER_INCH) * 0.3));
        assignments[unitId] = {
          objective_id: 'screen_denial',
          objective_pos: denialPos,
          action: 'screen',
          assign_pass: 'screen_denial',
          score,
          score_terms: screenTerms,
          reason: denial.reason,
          distance: distToDenial,
        };
        assignedUnitIds.set(unitId, true);
        screenerPositions.push(denialPos);
        denialIdx += 1;
        const unitName = dn(unit, unitId);
        c.log(gdFormat('AIDecisionMaker: [SCREEN] Assigned %s to SCREEN at (%.0f,%.0f) — %s', [unitName, denialPos.x, denialPos.y, denial.reason]));
        if (!isEmpty(enemies)) {
          const screenModelPositions: V[] = [];
          for (const mdl of arr(get(unit, 'models', []))) {
            if (truthy(get(mdl, 'alive', true))) {
              const mp = getModelPosition(mdl);
              if (mp !== null) screenModelPositions.push(mp);
            }
          }
          const hole = gdFloat(screenWidestPassableGapInches(c, screenModelPositions, unit, enemies));
          if (hole > 0.0) {
            c.log(gdFormat('AIDecisionMaker: [SCREEN-GAP] %s\'s line has a %.1f" passable hole (widest enemy base %.1f") — enemy models can walk through', [unitName, hole, widestEnemyBaseInches(c, enemies)]));
          }
        }
        continue;
      }
    }

    if (isScreenCandidate && !isEmpty(enemies)) {
      const screenPos = computeScreenPosition(c, unit, unitId, friendlyUnits, enemies, snapshot) as V | null;
      if (screenPos !== null) {
        let tooClose = false;
        for (const sp of screenerPositions) {
          if (dist(screenPos, sp) < screenSpacing * 0.5) {
            tooClose = true;
            break;
          }
        }
        if (!tooClose) {
          const distToScreen = dist(centroid, screenPos);
          assignments[unitId] = {
            objective_id: 'screen_protect',
            objective_pos: screenPos,
            action: 'screen',
            assign_pass: 'screen_protect',
            score: P('SCREEN_SCORE_BASE'),
            score_terms: { screen_base: P('SCREEN_SCORE_BASE') },
            reason: 'screening valuable friendlies from enemy threats',
            distance: distToScreen,
          };
          assignedUnitIds.set(unitId, true);
          screenerPositions.push(screenPos);
          c.log(gdFormat('AIDecisionMaker: [SCREEN] Assigned %s to SCREEN-PROTECT at (%.0f,%.0f)', [dn(unit, unitId), screenPos.x, screenPos.y]));
          continue;
        }
      }
    }

    if (isScreenCandidate && corridorBlockingPositions.length > 0 && blockIdx < corridorBlockingPositions.length) {
      const block = corridorBlockingPositions[blockIdx];
      const blockPos = block.position as V;
      const distToBlock = dist(centroid, blockPos);
      let tooCloseToBlocker = false;
      for (const sp of screenerPositions) {
        if (dist(blockPos, sp) < CORRIDOR_BLOCK_MIN_GAP_PX) {
          tooCloseToBlocker = true;
          break;
        }
      }
      if (!tooCloseToBlocker) {
        const blockTerms: Dict = {};
        let score = tAdd(blockTerms, 'block_base', P('CORRIDOR_BLOCK_SCORE_BASE'));
        score += tAdd(blockTerms, 'block_priority', gdFloat(block.priority));
        score += tAdd(blockTerms, 'block_distance', -((distToBlock / PIXELS_PER_INCH) * 0.3));
        assignments[unitId] = {
          objective_id: 'corridor_block',
          objective_pos: blockPos,
          action: 'screen',
          assign_pass: 'corridor_block',
          score,
          score_terms: blockTerms,
          reason: block.reason,
          distance: distToBlock,
        };
        assignedUnitIds.set(unitId, true);
        screenerPositions.push(blockPos);
        blockIdx += 1;
        c.log(gdFormat('AIDecisionMaker: [BLOCK] Assigned %s to BLOCK at (%.0f,%.0f) — %s', [dn(unit, unitId), blockPos.x, blockPos.y, block.reason]));
        continue;
      }
    }

    // FALLBACK: best remaining objective (support ledger)
    let supportAllowed = new Map<string, boolean>();
    if (extraObjSkipped.has(unitId)) {
      for (const sEval of objEvaluations) {
        if (['held_safe', 'held_threatened', 'contested'].includes(str(sEval.state)) || plannedNewObjs.has(str(sEval.id))) supportAllowed.set(str(sEval.id), true);
      }
    }
    if (loneSkipped.has(unitId)) {
      const ltBase: string[] = [...supportAllowed.keys()];
      if (ltBase.length === 0) for (const sEval of objEvaluations) ltBase.push(str(sEval.id));
      supportAllowed = new Map();
      for (const sCand of candidates) {
        if (sCand.unit_id === unitId && ltBase.includes(sCand.objective_id) && !loneTrip(sCand)) supportAllowed.set(sCand.objective_id, true);
      }
      if (supportAllowed.size === 0) supportAllowed.set('__lone_trip__', true);
    }
    if (farSkipped.has(unitId)) {
      const ftBase: string[] = [...supportAllowed.keys()];
      if (ftBase.length === 0) for (const sEval of objEvaluations) ftBase.push(str(sEval.id));
      supportAllowed = new Map();
      for (const sCand of candidates) {
        if (sCand.unit_id === unitId && ftBase.includes(sCand.objective_id) && !farTrip(sCand)) supportAllowed.set(sCand.objective_id, true);
      }
      if (supportAllowed.size === 0) supportAllowed.set('__far_trip__', true);
    }
    const bestObj: any = findBestRemainingObjective(c, centroid, objEvaluations as readonly ObjectiveEvaluation[], enemies, unit, snapshot, player, supportCounts, supportAllowed);
    if (!isEmpty(bestObj) && str(get(bestObj, 'action', '')) === 'move' && battleRound === 1 && P('FIX_R1_SUPPORT_ADVANCE') >= 0.5) {
      const saOid = str(get(bestObj, 'objective_id', ''));
      const saEv = getObjEvalById(c, objEvaluations, saOid);
      let saC: any = {};
      for (const saX of candidates) {
        if (saX.unit_id === unitId && saX.objective_id === saOid) {
          saC = saX;
          break;
        }
      }
      let saWhy = '';
      if (isEmpty(saC) || !truthy(get(saC, 'long_adv', false))) saWhy = 'not a RACE-1 long trip';
      else if (!truthy(get(saC, 'race_lost_walk', false))) saWhy = 'a race we do not lose walking';
      else if (isEmpty(saEv) || truthy(get(saEv, 'is_enemy_home', false))) saWhy = 'the enemy home';
      else if (loneTripFragile(c, unit)) saWhy = 'a fragile unit';
      else if (arr(get(get(unit, 'transport_data', {}), 'embarked_units', [])).length > 0) saWhy = 'a transport with units embarked (no disembark after an Advance, 18.04)';
      else if (str(get(extraObjSkipped.get(unitId) ?? {}, 'objective_id', '')) === saOid
        || (loneSkipped.get(unitId)?.has(saOid) ?? false)
        || (farSkipped.get(unitId)?.has(saOid) ?? false)) saWhy = 'a trip pass 2 skipped';
      else if (!isEmpty(getChargeIntent(c, unitId, player))) saWhy = 'it has a charge intent';
      else {
        const saCharger = r1saChargeLost(c, unit, centroid, enemies);
        if (saCharger !== '') saWhy = `${saCharger} is within charge reach`;
        else if (r1saAdvanceCostsShooting(c, unit, centroid, enemies)) saWhy = 'it would lose shooting';
      }
      if (saWhy === '') {
        bestObj.action = 'advance';
        bestObj.reason = str(get(bestObj, 'reason', '')) + ' — advancing to arrive a turn sooner';
        c.log(gdFormat('AIDecisionMaker: [R1_SUPPORT_ADVANCE] %s: support trip to %s ADVANCES (%d turn(s) at the Advance pace; a race the enemy wins at the walking pace — OC there on arrival matters)', [unitId, saOid, gdInt(saC.turns_to_reach)]));
      } else if (!isEmpty(saC) && truthy(get(saC, 'long_adv', false))) {
        c.log(`AIDecisionMaker: R1-SUPPORT-ADVANCE ${unitId}: support trip to ${saOid} walks as before — ${saWhy}`);
      }
    }
    if (!isEmpty(bestObj)) {
      assignments[unitId] = bestObj;
      assignments[unitId].assign_pass = 'support';
      assignedUnitIds.set(unitId, true);
      const boOid = str(get(bestObj, 'objective_id', ''));
      if (boOid.startsWith('obj')) supportCounts.set(boOid, mapGet(supportCounts, boOid, 0) + 1);
      c.log(gdFormat('AIDecisionMaker: Assigned %s to %s %s (support/screen)', [unitId, str(bestObj.action).toUpperCase(), bestObj.objective_id]));
    } else {
      assignments[unitId] = {
        objective_id: 'none',
        objective_pos: null, // Vector2.INF
        action: 'hold',
        score: -100.0,
        reason: 'no useful objective',
        distance: 0.0,
      };
    }
  }

  // KEEPER-RELEASE: released keepers leave after pass 3
  const keeperNormalPace = new Map<string, any>();
  for (const krUid of keeperReleased.keys()) {
    const kr = keeperReleased.get(krUid);
    const krHome = str(kr.objective_id);
    const krCur = get(assignments, krUid, {});
    if (str(get(krCur, 'action', '')) !== 'hold' || str(get(krCur, 'objective_id', '')) !== krHome) {
      c.log(gdFormat('AIDecisionMaker: [KEEPER_RELEASE] %s: %s is not released — the plan now has it %s %s', [
        krHome, krUid, str(get(krCur, 'action', '?')), str(get(krCur, 'attack_target_name', get(krCur, 'objective_id', '?')))]));
      continue;
    }
    let krT: any = kr.target;
    const krOid = str(krT.objective_id);
    const krHomePos = get(kr.hold, 'objective_pos', null) as V | null;
    let krBackup = '';
    for (const b of arr(kr.backups)) {
      const bA = get(assignments, str(b.unit_id), {});
      const bOid = str(get(bA, 'objective_id', ''));
      const bAct = str(get(bA, 'action', ''));
      let bNear = isEmpty(bA) || bOid === krHome || (bAct === 'hold' && !bOid.startsWith('obj'));
      if (!bNear && bAct === 'screen') {
        const bDest = get(bA, 'objective_pos', null) as V | null;
        bNear = bDest !== null && krHomePos !== null
          && dist(bDest, krHomePos) - OBJECTIVE_CONTROL_RANGE_PX <= (gdFloat(get(b, 'move', 6.0)) + 2.0) * PIXELS_PER_INCH;
      }
      if (bNear) {
        krBackup = str(b.name);
        break;
      }
    }
    if (krBackup === '') {
      c.log(gdFormat('AIDecisionMaker: [KEEPER_RELEASE] %s: %s keeps it — every unit that could re-take it in one move is sent elsewhere', [krHome, krUid]));
      continue;
    }
    kr.why = `our primary does not pay for it, no enemy can reach it before our next turn, and ${krBackup} can re-take it in one move`;
    const krWith: string[] = [];
    let krFirst = false;
    for (const aUid of Object.keys(assignments)) {
      if (str(aUid) !== str(krUid) && str(get(assignments[aUid], 'objective_id', '')) === krOid && inArr(get(assignments[aUid], 'action', ''), ['hold', 'move', 'advance'])) {
        krWith.push(dn(unitOf(snapshot, aUid), aUid));
        if (get(assignments[aUid], 'action', '') === 'hold' || gdInt(get(assignments[aUid], 'turns_to_reach', 99)) <= gdInt(get(krT, 'turns_to_reach', 1))) krFirst = true;
      }
    }
    for (const n of mapGet(incomingNames, krOid, [] as string[])) {
      if (!krWith.includes(n)) {
        krWith.push(n);
        krFirst = true;
      }
    }
    let krNormal = false;
    const krTrip: any = krT;
    if (krFirst && str(get(krT, 'action', '')) === 'advance') {
      const krN: any = keeperReleaseNormalPace(c, krT, getObjEvalById(c, objEvaluations, krOid), battleRound);
      let krNo = '';
      if (tooLate(krN)) krNo = gdFormat('it needs %d turns and would arrive after the last battle round', [gdInt(krN.turns_to_reach)]);
      else if (raceHopeless(krN)) krNo = gdFormat('the enemy can have ~%d OC there within its %d turns — a hopeless race', [gdInt(krN.race_enemy_oc), gdInt(krN.turns_to_reach)]);
      if (krNo !== '') {
        c.log(gdFormat('AIDecisionMaker: [KEEPER_RELEASE] %s: %s keeps it — joining %s at %s with a Normal move: %s', [krHome, krUid, join(krWith), krOid, krNo]));
        continue;
      }
      krT = krN;
      krNormal = true;
    }
    if ((gdInt(mapGet(objOcRemaining, krOid, 0)) > 0 && truthy(get(repriceCapture(krOid), 'skip', false))) || farTrip(krT)) {
      c.log(gdFormat('AIDecisionMaker: [KEEPER_RELEASE] %s: %s keeps it — %s is not worth the trip with the rest of this plan (DIM-RETURNS / FAR-TRIP)', [krHome, krUid, krOid]));
      continue;
    }
    const krGate = meleeChaseGate(c, unitOf(snapshot, krUid), krUid, krT, enemies, friendlyUnits, snapshot, player);
    if (!isEmpty(krGate)) {
      c.log(gdFormat('AIDecisionMaker: [KEEPER_RELEASE] %s: %s keeps it — moving, it would go hunting %s instead (melee chase)', [krHome, krUid, str(get(krGate, 'target_name', '?'))]));
      continue;
    }
    if (krNormal) {
      keeperNormalPace.set(krUid, krT);
      kr.why += gdFormat('; its trip to %s scores %.1f vs %.1f holding, and it walks there (a Normal move: %d turns, %.1f at that pace%s) to join %s, who get%s there first', [
        krOid, gdFloat(krTrip.score), gdFloat(kr.hold.score), gdInt(krT.turns_to_reach), gdFloat(krT.score),
        truthy(get(krT, 'race_lost', false)) ? ', a race the enemy can win' : '',
        join(krWith), krWith.length === 1 ? 's' : '']);
    }
    applyCaptureAssignment(krT);
    assignments[krUid].assign_pass = 'keeper_release';
    if (krWith.length > 0) assignments[krUid].reason = `joining ${join(krWith)} there`;
    assignments[krUid].coordination_note = `leaving ${krHome} — ${kr.why}`;
    c.log(gdFormat('AIDecisionMaker: [KEEPER_RELEASE] %s: %s leaves it for %s (%s, score %.1f vs %.1f holding) — %s', [
      krHome, krUid, krOid, str(krT.action).toUpperCase(), gdFloat(krTrip.score), gdFloat(kr.hold.score), kr.why]));
  }

  // COORD-3: stash each unit's candidate list
  const lastCands = m.caches.lastMovementCandidates;
  lastCands.clear();
  for (const cand of candidates) {
    const cUid: string = cand.unit_id;
    if (!lastCands.has(cUid)) lastCands.set(cUid, []);
    lastCands.get(cUid)!.push(cand);
  }
  for (const knUid of keeperNormalPace.keys()) {
    if (lastCands.has(knUid)) lastCands.get(knUid)!.unshift(keeperNormalPace.get(knUid));
  }

  // COORD-2: redirect notes
  for (const uid of blockedBest.keys()) {
    if (!has(assignments, uid)) continue;
    const bb = blockedBest.get(uid)!;
    const assignedOid = str(get(assignments[uid], 'objective_id', ''));
    if (assignedOid !== '' && assignedOid !== bb.objective_id) {
      assignments[uid].coordination_note = gdFormat('%s is already covered (%s en route) — redirecting to %s', [bb.objective_id, join(bb.names), assignedOid]);
    }
  }

  // DIM-RETURNS notes
  for (const uid of extraObjSkipped.keys()) {
    if (!has(assignments, uid) || has(assignments[uid], 'coordination_note')) continue;
    const xs = extraObjSkipped.get(uid);
    if (str(get(assignments[uid], 'objective_id', '')) === str(xs.objective_id)) continue;
    if (has(xs, 'too_late')) {
      assignments[uid].coordination_note = gdFormat('not going for %s — it is %d turns away and the game ends first; staying with the army instead', [xs.objective_id, gdInt(xs.too_late)]);
    } else if (has(xs, 'race_enemy_oc')) {
      assignments[uid].coordination_note = gdFormat('not racing for %s — the enemy can have ~%d OC there before we arrive in %d turn(s); staying with the army instead', [xs.objective_id, gdInt(xs.race_enemy_oc), gdInt(xs.turns)]);
    } else if (has(xs, 'lone_trip')) {
      assignments[uid].coordination_note = gdFormat('not going alone to %s — the enemy can have ~%d OC there vs the %d OC we would have, and this fragile unit would not survive it; staying with the army instead', [xs.objective_id, gdInt(xs.threat), gdInt(xs.ours)]);
    } else if (has(xs, 'far_trip')) {
      assignments[uid].coordination_note = gdFormat('not going alone to %s — %d turn(s) away, the enemy can have ~%d OC there vs the %d OC we would have, and no other unit can join it in time; staying with the army instead', [xs.objective_id, gdInt(xs.turns), gdInt(xs.threat), gdInt(xs.ours)]);
    } else {
      assignments[uid].coordination_note = gdFormat('not taking %s — with the %d other objective(s) this plan takes, it adds only ~%.0f VP (primary cap / flat award); staying with the army instead', [xs.objective_id, gdInt(xs.extra), gdFloat(xs.vp)]);
    }
  }

  // OBJ-EXPLAIN-1
  for (const uid of Object.keys(assignments)) {
    const a = assignments[uid];
    if (get(a, 'assign_pass', '') !== 'capture' || has(a, 'coordination_note')) continue;
    let top: any = {};
    for (const cc of lastCands.get(uid) ?? []) {
      if (isEmpty(top) || gdFloat(cc.score) > gdFloat(top.score)) top = cc;
    }
    const aOid = str(get(a, 'objective_id', ''));
    if (isEmpty(top) || top.objective_id === aOid || gdFloat(top.score) <= gdFloat(get(a, 'score', 0.0)) + 0.01) continue;
    const takers: string[] = [];
    for (const otherUid of Object.keys(assignments)) {
      if (otherUid !== uid && get(assignments[otherUid], 'objective_id', '') === top.objective_id && inArr(get(assignments[otherUid], 'action', ''), ['hold', 'move', 'advance'])) {
        takers.push(dn(unitOf(snapshot, otherUid), otherUid));
      }
    }
    for (const n of mapGet(incomingNames, str(top.objective_id), [] as string[])) if (!takers.includes(n)) takers.push(n);
    if (takers.length > 0) a.coordination_note = gdFormat('%s is already taken by %s — sent to %s instead', [top.objective_id, join(takers), aOid]);
    else a.coordination_note = gdFormat('%s already has enough OC — sent to %s instead', [top.objective_id, aOid]);
  }

  return assignments;
}
