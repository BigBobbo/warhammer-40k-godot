// Advance decision helpers of AIDecisionMaker.gd:
//   :12703-13092  _adv_engine_predicates, _should_unit_advance, _adv_face_probs,
//                 _adv_band_in, _long_trip_advance_saves_turn,
//                 _prob_sum_d6_at_least, _ri_ranged_all_assault, _ri_part_on,
//                 _ri_enemy_next_move_oc, _ri_quarter_vp,
//                 _should_unit_advance_long_trip
//   :13154-13186  _capture_arrival, _arrival_text
//   :13310-13331  _advance_reach_chance
//
// Engine reach-ins: EffectPrimitivesData.has_effect_* -> @w40k/engine/effects
// (with the live state as hook env; codex hooks answer through the engine's
// registry, no-op in codex-free games). OrkArmyRules11e.free_advance_reroll_source
// -> the engine codex hook site `free_advance_reroll_source` (first-kind, ''
// when no codex module registers it). `hd_mm` (a MissionManager reference or
// null in Godot) is a boolean here, as in eval/objectives.ts (`useMm`).

import { add, dist, gdFormat, gdRound, maxf, minf, str, vec, type V } from '@w40k/engine/compat';
import { hasEffectAdvanceAndCharge, hasEffectAdvanceAndShoot, hasEffectAutoAdvance6, hasEffectFlatAdvance, hasEffectRerollAdvance, type EffectEnv } from '@w40k/engine/effects';
import { UnitStatus } from '@w40k/engine/state';
import type { AiContext } from '../context.ts';
import { gdFloat, gdInt, get, has, isEmpty, truthy, type Dict } from '../gd.ts';
import { getParam } from '../params.ts';
import { AI_CONSTS } from '../params.defaults.ts';
import { BOARD_HEIGHT_PX, BOARD_WIDTH_PX, OBJECTIVE_CONTROL_RANGE_PX, PIXELS_PER_INCH, dn } from '../util.ts';
import { unitHasAbilityContaining } from './abilities.ts';
import { getAliveModels, getModelPosition, getUnitCentroid } from './damage.ts';
import { unitAliveOc, unitHasModelInControlRange, unitInObjectiveRange } from './objectives.ts';
import { rilePendingOnSelection } from './assignment.ts';
import { getTableQuarter } from './awareness.ts';

const ADVANCE_REROLL_BAND_INCHES = AI_CONSTS.ADVANCE_REROLL_BAND_INCHES.value as number;
const MAX_BATTLE_ROUNDS_AI = AI_CONSTS.MAX_BATTLE_ROUNDS_AI.value as number;

/** EffectPrimitivesData's live-state env (GameState + codex registry). */
function effectEnv(c: AiContext): EffectEnv {
  return { ctx: c.engine, state: c.gameState.state };
}

const flagsOf = (unit: unknown): Dict => get(unit, 'flags', {}) as Dict;
const moveStat = (unit: unknown): number => gdFloat(get(get(get(unit, 'meta', {}), 'stats', {}), 'move', 6));

export interface AdvEnginePredicates { charge: boolean; shoot: boolean }

/** _adv_engine_predicates (:12703): the engine's Advance-and-charge / Advance-and-shoot answers. */
export function advEnginePredicates(c: AiContext, unit: Dict): AdvEnginePredicates {
  const env = effectEnv(c);
  const mayCharge = hasEffectAdvanceAndCharge(unit, env) || rilePendingOnSelection(c, str(get(unit, 'id', '')), gdInt(get(unit, 'owner', 0))) !== '';
  const advanced: Dict = { ...unit };
  const srcFlags = get(unit, 'flags', {});
  const advFlags: Dict = srcFlags !== null && typeof srcFlags === 'object' && !Array.isArray(srcFlags) ? { ...(srcFlags as Dict) } : {};
  advFlags.advanced = true;
  advanced.flags = advFlags;
  return { charge: mayCharge, shoot: hasEffectAdvanceAndShoot(advanced, env) };
}

/** _should_unit_advance (:12713) */
export function shouldUnitAdvance(c: AiContext, unit: Dict, distInches: number, moveInches: number,
  hasRanged: boolean, maxWeaponRange: number, enemies: Dict,
  centroid: V | null, battleRound: number, objEval: Dict,
  reachChance = -1.0): boolean {
  if (distInches <= moveInches) return false;
  if (reachChance < 0.0) reachChance = advanceReachChance(c, unit, distInches, moveInches, advFaceProbs(c, unit));
  if (reachChance <= 0.0) return false;
  const likely = reachChance >= getParam(c.mem, 'ADVANCE_MIN_REACH_CHANCE');

  const unitId = get(unit, 'id', '');
  let advAndShoot: unknown = get(flagsOf(unit), 'effect_advance_and_shoot', false);
  let advAndCharge: unknown = get(flagsOf(unit), 'effect_advance_and_charge', false);
  if (!truthy(advAndShoot)) advAndShoot = unitHasAbilityContaining(unit, 'advance') && unitHasAbilityContaining(unit, 'shoot');
  if (!truthy(advAndCharge)) advAndCharge = unitHasAbilityContaining(unit, 'advance') && unitHasAbilityContaining(unit, 'charge');

  if (getParam(c.mem, 'FIX_ADV_ENGINE_PREDICATES') >= 0.5) {
    const aep = advEnginePredicates(c, unit);
    if (aep.shoot !== truthy(advAndShoot) || aep.charge !== truthy(advAndCharge)) {
      c.log(gdFormat('AIDecisionMaker: [FIX_ADV_ENGINE_PREDICATES] %s AI-GAP-4 advance_and_shoot/advance_and_charge old=%s/%s new=%s/%s', [
        dn(unit, unitId), str(truthy(advAndShoot)), str(truthy(advAndCharge)), str(aep.shoot), str(aep.charge)]));
    }
    advAndShoot = aep.shoot;
    advAndCharge = aep.charge;
  }

  if (truthy(advAndShoot)) {
    c.log(gdFormat('AIDecisionMaker: %s has Advance and Shoot — advancing has no shooting penalty', [dn(unit, unitId)]));
    return true;
  }
  if (truthy(advAndCharge)) {
    c.log(gdFormat('AIDecisionMaker: %s has Advance and Charge — advancing allows charge', [dn(unit, unitId)]));
    return true;
  }

  if (!hasRanged) {
    if (likely) return true;
    for (const enemyId of Object.keys(enemies)) {
      const eC = getUnitCentroid(enemies[enemyId] as Dict);
      if (eC !== null && centroid !== null && dist(centroid, eC) <= (moveInches + 12.0) * PIXELS_PER_INCH) return false;
    }
    return true;
  }

  if (battleRound === 1 && likely) {
    if (get(objEval, 'zone', '') === 'no_mans_land') return true;
  }

  if (likely && get(objEval, 'state', '') === 'uncontrolled' && gdFloat(get(objEval, 'priority', 0)) >= 8.0) return true;

  let hasTargetsInRange = false;
  for (const enemyId of Object.keys(enemies)) {
    const enemyCentroid = getUnitCentroid(enemies[enemyId] as Dict);
    if (enemyCentroid === null) continue;
    if (centroid !== null && dist(centroid, enemyCentroid) <= maxWeaponRange * PIXELS_PER_INCH) {
      hasTargetsInRange = true;
      break;
    }
  }
  if (!hasTargetsInRange) return true;
  return false;
}

/** _adv_face_probs (:12820): [] = a plain D6; the re-rolled-1-3 odds otherwise. */
export function advFaceProbs(c: AiContext, unit: Dict): number[] {
  if (getParam(c.mem, 'FIX_WAAAGH_ADV_REROLL') < 0.5 || isEmpty(unit)) return [];
  const env = effectEnv(c)!;
  const src = env.ctx.codex.first('free_advance_reroll_source', env, unit);
  if (str(src === undefined || src === null ? '' : src) === '' && !hasEffectRerollAdvance(unit, env)) return [];
  return [1.0 / 12.0, 1.0 / 12.0, 1.0 / 12.0, 0.25, 0.25, 0.25];
}

/** _adv_band_in (:12830) */
export function advBandIn(_c: AiContext, faceProbs: readonly number[]): number {
  return faceProbs.length === 0 ? 2.0 : ADVANCE_REROLL_BAND_INCHES;
}

/** _long_trip_advance_saves_turn (:12836) */
export function longTripAdvanceSavesTurn(c: AiContext, distInches: number, moveInches: number, faceProbs: readonly number[] = []): boolean {
  if (moveInches <= 0.0 || distInches <= moveInches) return false;
  const turnsNormal = gdInt(Math.ceil(distInches / moveInches));
  const t = turnsNormal - 1;
  const need = distInches - t * moveInches;
  return probSumD6AtLeast(c, t, need, faceProbs) >= getParam(c.mem, 'ADVANCE_SAVE_TURN_MIN_P');
}

/** _prob_sum_d6_at_least (:12851): exact P(sum of n D6 >= need), Godot's dict summation order. */
export function probSumD6AtLeast(_c: AiContext, n: number, need: number, faceProbs: readonly number[] = []): number {
  if (n <= 0) return need <= 0.0 ? 1.0 : 0.0;
  let d = new Map<number, number>([[0, 1.0]]);
  for (let i = 0; i < n; i++) {
    const nxt = new Map<number, number>();
    for (const [total, p0] of d) {
      for (let face = 1; face <= 6; face++) {
        const k = total + face;
        if (faceProbs.length === 0) nxt.set(k, (nxt.get(k) ?? 0.0) + p0 / 6.0);
        else nxt.set(k, (nxt.get(k) ?? 0.0) + p0 * faceProbs[face - 1]);
      }
    }
    d = nxt;
  }
  let p = 0.0;
  for (const [total, pt] of d) if (total >= need) p += pt;
  return p;
}

/** _ri_ranged_all_assault (:12872) */
export function riRangedAllAssault(_c: AiContext, unit: Dict): boolean {
  let anyRanged = false;
  for (const w of get(get(unit, 'meta', {}), 'weapons', []) as Dict[]) {
    if (str(get(w, 'type', '')).toLowerCase() !== 'ranged') continue;
    anyRanged = true;
    let isAssault = false;
    for (const tok of str(get(w, 'special_rules', '')).toLowerCase().split(',')) {
      if (stripEdgesAscii(tok) === 'assault') {
        isAssault = true;
        break;
      }
    }
    if (!isAssault) return false;
  }
  return anyRanged;
}

function stripEdgesAscii(s: string): string {
  let a = 0, b = s.length;
  while (a < b && s.charCodeAt(a) <= 32) a++;
  while (b > a && s.charCodeAt(b - 1) <= 32) b--;
  return s.slice(a, b);
}

/** _ri_part_on (:12889) */
export function riPartOn(c: AiContext, part: string, defaultValue: number): boolean {
  return getParam(c.mem, 'FIX_REINFORCE_INSURANCE') >= 0.5 && getParam(c.mem, part, defaultValue) >= 0.5;
}

/**
 * _ri_enemy_next_move_oc (:12902). `objs` = [marker, board entry] pairs;
 * `hdMm` = Godot's `hd_mm != null` (MissionManager range predicate in use).
 */
export function riEnemyNextMoveOc(c: AiContext, objPos: V, objs: readonly (readonly [V, Dict])[], enemies: Dict,
  hdObj: Dict = {}, hdMm = false): number {
  const area = hdMm && !isEmpty(hdObj);
  let total = 0;
  let half = 0;
  for (const eUid of Object.keys(enemies)) {
    const eUnit = enemies[eUid] as Dict;
    if (truthy(get(flagsOf(eUnit), 'battle_shocked', false))) continue;
    const eStatus = get(eUnit, 'status', 0);
    if (eStatus === UnitStatus.UNDEPLOYED || eStatus === UnitStatus.IN_RESERVES) continue;
    const eOc = unitAliveOc(c, eUnit, 0);
    if (eOc <= 0) continue;
    if (area && unitInObjectiveRange(c, eUnit, hdObj)) continue;
    let gapPx = Infinity;
    for (const model of getAliveModels(eUnit)) {
      const mp = getModelPosition(model);
      if (mp === null) continue;
      if (area) gapPx = minf(gapPx, gdFloat(c.missions.modelGapToObjectiveRangePx(model, hdObj)));
      else gapPx = minf(gapPx, dist(mp, objPos) - OBJECTIVE_CONTROL_RANGE_PX);
    }
    if (gapPx === Infinity || gapPx <= 0.0) continue;
    const eMove = moveStat(eUnit);
    if (gapPx > (eMove + 2.0) * PIXELS_PER_INCH) continue;
    let onOther = false;
    for (const o of objs) {
      const oPos = o[0];
      if (dist(oPos, objPos) <= 1.0) continue;
      const oEntry = o[1];
      if (hdMm && !isEmpty(oEntry)) onOther = unitInObjectiveRange(c, eUnit, oEntry);
      else onOther = unitHasModelInControlRange(c, eUnit, oPos);
      if (onOther) break;
    }
    if (onOther) half += eOc;
    else total += eOc;
  }
  return total + gdInt(gdRound(half * 0.5));
}

/** _ri_quarter_vp (:12957) */
export function riQuarterVp(c: AiContext, unit: Dict, offset: V, coveredOthers: readonly boolean[],
  vpRules: readonly Dict[], battleRound: number): number {
  if (truthy(get(flagsOf(unit), 'battle_shocked', false))) return 0.0;
  for (const kw of get(get(unit, 'meta', {}), 'keywords', []) as unknown[]) {
    if (str(kw).toUpperCase() === 'AIRCRAFT') return 0.0;
  }
  const boardCenter = vec(BOARD_WIDTH_PX / 2.0, BOARD_HEIGHT_PX / 2.0);
  let q = -1;
  let anyAlive = false;
  for (const model of getAliveModels(unit)) {
    let pos = getModelPosition(model);
    if (pos === null) return 0.0;
    pos = add(pos, offset);
    anyAlive = true;
    const mq = getTableQuarter(c, pos);
    if (q === -1) q = mq;
    else if (mq !== q) return 0.0;
    const baseRadiusPx = (gdFloat(get(model, 'base_mm', 32)) / 2.0) * (PIXELS_PER_INCH / 25.4);
    if (dist(pos, boardCenter) - baseRadiusPx <= 6.0 * PIXELS_PER_INCH) return 0.0;
  }
  if (!anyAlive || q < 0 || coveredOthers[q]) return 0.0;
  let nWithout = 0;
  for (const cov of coveredOthers) if (cov) nWithout += 1;
  let tierWithout = 0.0;
  let tierWith = 0.0;
  for (const rule of vpRules) {
    if (str(get(rule, 'type', '')) !== 'quarters' || str(get(rule, 'when', 'eot')) !== 'eot') continue;
    const need = gdInt(get(rule, 'min', 3));
    const vp = gdFloat(get(rule, 'vp', 0));
    if (nWithout >= need) tierWithout = maxf(tierWithout, vp);
    if (nWithout + 1 >= need) tierWith = maxf(tierWith, vp);
  }
  const gain = tierWith - tierWithout;
  if (gain <= 0.0) return 0.0;
  const later = Math.max(0, MAX_BATTLE_ROUNDS_AI - battleRound);
  return gain * getParam(c.mem, 'WEIGHT_VP_PER_POINT') * (1.0 + getParam(c.mem, 'RI_QUARTER_LATER_ROUND_SHARE') * later);
}

/** _should_unit_advance_long_trip (:13009) */
export function shouldUnitAdvanceLongTrip(c: AiContext, unit: Dict, hasRanged: boolean,
  maxWeaponRange: number, enemies: Dict, centroid: V | null): boolean {
  let advAndCharge = truthy(get(flagsOf(unit), 'effect_advance_and_charge', false))
    || (unitHasAbilityContaining(unit, 'advance') && unitHasAbilityContaining(unit, 'charge'));
  let aep: AdvEnginePredicates | null = null;
  let aepLogged = false;
  if (getParam(c.mem, 'FIX_ADV_ENGINE_PREDICATES') >= 0.5) {
    aep = advEnginePredicates(c, unit);
    const textShoot = truthy(get(flagsOf(unit), 'effect_advance_and_shoot', false))
      || (unitHasAbilityContaining(unit, 'advance') && unitHasAbilityContaining(unit, 'shoot'));
    if (aep.charge !== advAndCharge || aep.shoot !== textShoot) {
      aepLogged = true;
      c.log(gdFormat('AIDecisionMaker: [FIX_ADV_ENGINE_PREDICATES] %s RACE-1 advance_and_charge/advance_and_shoot old=%s/%s new=%s/%s', [
        dn(unit, str(get(unit, 'id', ''))), str(advAndCharge), str(textShoot), str(aep.charge), str(aep.shoot)]));
    }
    advAndCharge = aep.charge;
  }
  const near = (ec: V | null, px: number): boolean => ec !== null && centroid !== null && dist(centroid, ec) <= px;
  if (!advAndCharge) {
    const chargeReachPx = (moveStat(unit) + 12.0) * PIXELS_PER_INCH;
    for (const enemyId of Object.keys(enemies)) {
      if (near(getUnitCentroid(enemies[enemyId] as Dict), chargeReachPx)) return false;
    }
  }
  if (aep !== null) {
    if (aep.shoot) return true;
  } else {
    if (truthy(get(flagsOf(unit), 'effect_advance_and_shoot', false))) return true;
    if (unitHasAbilityContaining(unit, 'advance') && unitHasAbilityContaining(unit, 'shoot')) return true;
  }
  if (!hasRanged) return true;
  if (riPartOn(c, 'FIX_RI_ASSAULT', AI_CONSTS.FIX_RI_ASSAULT.value as number) && riRangedAllAssault(c, unit)) {
    let riTargetInRange = false;
    for (const enemyId of Object.keys(enemies)) {
      if (near(getUnitCentroid(enemies[enemyId] as Dict), maxWeaponRange * PIXELS_PER_INCH)) {
        riTargetInRange = true;
        break;
      }
    }
    if (!riTargetInRange) return true;
    let riRecheck = !truthy(get(flagsOf(unit), 'effect_advance_and_charge', false));
    if (aep !== null) {
      if (riRecheck !== !advAndCharge && !aepLogged) {
        c.log(gdFormat('AIDecisionMaker: [FIX_ADV_ENGINE_PREDICATES] %s RACE-1 RI-ASSAULT advance_and_charge old=%s new=%s', [
          dn(unit, str(get(unit, 'id', ''))), str(!riRecheck), str(advAndCharge)]));
      }
      riRecheck = !advAndCharge;
    }
    if (riRecheck) {
      const riChargePx = (moveStat(unit) + 12.0) * PIXELS_PER_INCH;
      for (const enemyId of Object.keys(enemies)) {
        if (near(getUnitCentroid(enemies[enemyId] as Dict), riChargePx)) return false;
      }
    }
    c.log(gdFormat('AIDecisionMaker: [REINFORCE_INSURANCE] RI-ASSAULT %s: every ranged weapon is [ASSAULT] — a long-trip Advance costs no shooting', [dn(unit, str(get(unit, 'id', '')))]));
    return true;
  }
  for (const enemyId of Object.keys(enemies)) {
    const enemyCentroid = getUnitCentroid(enemies[enemyId] as Dict);
    if (enemyCentroid === null) continue;
    if (near(enemyCentroid, maxWeaponRange * PIXELS_PER_INCH)) return false;
  }
  return true;
}

export interface CaptureArrival extends Dict { phases: number; expected: number; adv_chance: number; gap_in: number; spare_in: number }

/** _capture_arrival (:13154) */
export function captureArrival(_c: AiContext, cand: Dict): CaptureArrival {
  const moveIn = maxf(gdFloat(get(cand, 'move_inches', 6.0)), 0.1);
  let gapIn: number;
  if (has(cand, 'obj_gap_in')) gapIn = maxf(0.0, gdFloat(cand.obj_gap_in));
  else if (has(cand, 'gap_inches')) gapIn = maxf(0.0, gdFloat(cand.gap_inches));
  else gapIn = maxf(0.0, (gdFloat(cand.distance) - OBJECTIVE_CONTROL_RANGE_PX) / PIXELS_PER_INCH);
  const phases = Math.max(1, gdInt(Math.ceil(gapIn / moveIn)));
  let advChance = 0.0;
  if (str(get(cand, 'action', '')) === 'advance' && phases >= 2) advChance = clampf01(gdFloat(get(cand, 'adv_chance', 0.0)));
  const expected = advChance + (1.0 - advChance) * phases;
  return { phases, expected, adv_chance: advChance, gap_in: gapIn, spare_in: phases * moveIn - gapIn };
}

function clampf01(x: number): number {
  return x < 0.0 ? 0.0 : x > 1.0 ? 1.0 : x;
}

/** _arrival_text (:13171) */
export function arrivalText(_c: AiContext, cand: Dict, arrival: Dict): string {
  const gapIn = has(arrival, 'gap_in') ? gdFloat(arrival.gap_in) : gdFloat(cand.distance) / PIXELS_PER_INCH;
  const chance = gdFloat(get(arrival, 'adv_chance', 0.0));
  if (chance >= 0.999) return gdFormat('%.1f" away, there this turn on an Advance (any roll)', [gapIn]);
  if (chance > 0.0) {
    return gdFormat('%.1f" away, %d%% to get there this turn on an Advance, else in %d turns', [
      gapIn, gdInt(gdRound(chance * 100.0)), gdInt(arrival.phases)]);
  }
  const turns = gdInt(arrival.phases) === 1 ? 'this turn' : gdFormat('in %d turns', [gdInt(arrival.phases)]);
  return gdFormat('%.1f" away, there %s', [gapIn, turns]);
}

/** _advance_reach_chance (:13310): chance the Advance roll covers the gap. */
export function advanceReachChance(_c: AiContext, unit: Dict, gapIn: number, moveIn: number, faceProbs: readonly number[] = []): number {
  if (gapIn <= moveIn) return 1.0;
  const shortfall = gapIn - moveIn;
  if (shortfall > 6.0) return 0.0;
  if (truthy(get(flagsOf(unit), 'effect_boardin_rush', false)) || hasEffectFlatAdvance(unit) || hasEffectAutoAdvance6(unit)) return 1.0;
  const minRoll = clampi16(gdInt(Math.ceil(shortfall - 0.001)));
  if (faceProbs.length === 6) {
    let p = 0.0;
    for (let face = minRoll; face < 7; face++) p += faceProbs[face - 1];
    return clampf01(p);
  }
  return (7 - minRoll) / 6.0;
}

function clampi16(x: number): number {
  return x < 1 ? 1 : x > 6 ? 6 : x;
}

