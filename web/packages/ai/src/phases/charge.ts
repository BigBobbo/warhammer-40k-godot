// Charge-phase decider of AIDecisionMaker.gd (:18250-19858): _decide_charge
// (reaction windows first, then complete / move / roll / declare / skip / end),
// the charge order card, _evaluate_best_charge with its single- and
// multi-target scoring (T7-50), charge odds, coordination (CH-ARRIVED),
// CH-LEAVE, overwatch risk (T7-51) and the post-roll target re-pick (11.02).
// The charge move itself is move/charge-move.ts; the reaction windows
// (overwatch, heroic intervention, tank shock) are reactive/charge-fight.ts.
//
// Pure over the snapshot + injected context (c.mem caches, ports). Godot's
// print() lines go to c.log (CLAUDE.md: debug logging is kept).

import { godotDefect } from '@w40k/engine/engine';
import { ceili, dist, gdFormat, str, type V } from '@w40k/engine/compat';
import { isValidFloat as isValidFloatS, isValidInt as isValidIntS, toFloat as toFloatS, toInt as toIntS } from '@w40k/engine/compat';
import { saveProbability, woundProbability } from '@w40k/engine/attack';
import { hasEffectRerollCharge } from '@w40k/engine/effects';
import type { AiContext } from '../context.ts';
import type { PhasePlugin } from '../driver/interfaces.ts';
import { Phase } from '@w40k/engine/state';
import { gdFloat, gdInt, get, has, isEmpty, stableSort, truthy, type Dict } from '../gd.ts';
import { getParam } from '../params.ts';
import { AI_CONSTS } from '../params.defaults.ts';
import { addDecisionRecord, addThinkingStep, recordChoice, tAdd, tMul } from '../records.ts';
import { dn, getEnemyUnits, getObjectives, unitHasMeleeWeapons, unitHasRangedWeapons, OBJECTIVE_CONTROL_RANGE_PX } from '../util.ts';
import {
  getAliveModels, getClosestModelDistanceInches, getClosestModelPairInfo, getTargetInvulnerableSave, getUnitCentroid,
  estimateMeleeDamage, parseAverageDamage,
} from '../eval/damage.ts';
import {
  getDefensiveMultiplier, getDeadlyDemiseValue, getFnpDamageMultiplier, getOffensiveMultiplierMelee, getUnitFnp, hasDeadlyDemise, isUnitDoomed,
} from '../eval/abilities.ts';
import {
  getOcAtPosition, heldDupMm, heldDupObjectiveAt, objectiveIdAt, unitHasModelInControlRange, unitOcAtPosition, unitOnAnyObjective, unitOnObjective,
} from '../eval/objectives.ts';
import { applyArmyArchetypeToStrategy, calculateTempoModifier, getArmyStrategyModifiers, getRoundStrategyModifiers } from '../eval/strategy.ts';
import { planHuntBonus } from '../plans/consume.ts';
import {
  CHARGE_WITHIN_TOLERANCE_INCHES, ENGAGEMENT_RANGE_INCHES, calculateKillThreshold, countUnitRangedShots, engagementRangePx,
  estimateChargeTerrainPenalty, estimateUnitRangedStrength, getMaxWeaponRange, getPointsPerWound,
  getTradeEfficiency, takeRolloutOverride,
} from '../eval/melee.ts';
import { ai12Fixed, getFactionAggression } from '../eval/threat.ts';
import { chargeReachNeed, computeChargeMove, validateChargeMove } from '../move/charge-move.ts';
import { evaluateFireOverwatch, evaluateHeroicIntervention, evaluateTankShock } from '../reactive/charge-fight.ts';

type Unit = Dict;
const C = AI_CONSTS;
const CHARGE_THRESHOLD_SCALE: number = C.CHARGE_THRESHOLD_SCALE.value;
const PHASE_PLAN_RANGED_STRENGTH_DANGEROUS: number = C.PHASE_PLAN_RANGED_STRENGTH_DANGEROUS.value;
const TEMPO_CHARGE_THRESHOLD_REDUCTION: number = C.TEMPO_CHARGE_THRESHOLD_REDUCTION.value;

const unitsOf = (snapshot: Dict): Dict => get(snapshot, 'units', {}) as Dict;
const unitAt = (snapshot: Dict, id: unknown): Unit => get(unitsOf(snapshot), str(id), {}) as Unit;
const roundOf = (snapshot: Dict): number => get(get(snapshot, 'meta', {}), 'battle_round', get(snapshot, 'battle_round', 1)) as number;
const kwOf = (u: unknown): unknown[] => get(get(u, 'meta', {}), 'keywords', []) as unknown[];

// ------------------------------------------------------------------ odds

/** _charge_roll_needed (11e): max(edge_in, move) less the phase's 0.02" "within" tolerance. */
export function chargeRollNeeded(edgeIn: number, terrainPen = 0.0): number {
  const move = Math.max(0.0, edgeIn - ENGAGEMENT_RANGE_INCHES) + terrainPen;
  return Math.max(0.0, Math.max(edgeIn, move) - CHARGE_WITHIN_TOLERANCE_INCHES);
}

/** _charge_success_probability: P(2D6 >= ceil(distance_needed)). */
export function chargeSuccessProbability(distanceNeeded: number): number {
  const needed = ceili(distanceNeeded);
  if (needed <= 2) return 1.0;
  if (needed > 12) return 0.0;
  let n = 0;
  for (let d1 = 1; d1 < 7; d1++) for (let d2 = 1; d2 < 7; d2++) if (d1 + d2 >= needed) n += 1;
  return n / 36.0;
}

/** _charge_has_free_reroll: EffectPrimitives.has_effect_reroll_charge or a detachment charge re-roll (codex). */
export function chargeHasFreeReroll(c: AiContext, charger: Unit): boolean {
  if (isEmpty(charger)) return false;
  if (hasEffectRerollCharge(charger as never)) return true;
  return c.codex.unitHasDetachmentChargeReroll(str(get(charger, 'id', '')));
}

/** _charge_odds_with_reroll */
export function chargeOddsWithReroll(need: number, nearNeed: number): number {
  return chargeSuccessProbability(need) * (2.0 - chargeSuccessProbability(nearNeed));
}

/** _charge_coordination_arrived (FIX_CHARGE_EV / CH-ARRIVED) */
export function chargeCoordinationArrived(c: AiContext, coord: Dict, target: Unit, snapshot: Dict): { count: number; damage: number } {
  const units = unitsOf(snapshot);
  const reach = ENGAGEMENT_RANGE_INCHES + 0.1;
  let count = 0, damage = 0.0;
  for (const cid of get(coord, 'charger_ids', []) as unknown[]) {
    const cu = get(units, str(cid), {}) as Unit;
    if (isEmpty(cu) || getAliveModels(cu).length === 0) continue;
    if (!truthy(get(get(cu, 'flags', {}), 'charged_this_turn', false))) continue;
    if (getClosestModelDistanceInches(cu, target) > reach) continue;
    count += 1;
    damage += estimateMeleeDamage(c, cu, target);
  }
  return { count, damage };
}

/** _oah_leave_text */
function oahLeaveText(mine: number, targetOn: boolean, friendly: number, enemy: number): string {
  if (mine <= 0) return 'own OC 0';
  if (targetOn) return gdFormat('own OC %d, target on it', [mine]);
  return gdFormat('own OC %d, ours %d, theirs %d', [mine, friendly, enemy]);
}

/** _charge_leaves_held_objective (CH-LEAVE) */
export function chargeLeavesHeldObjective(c: AiContext, chargerId: string, charger: Unit, target: Unit, snapshot: Dict, player: number): Dict {
  const units = unitsOf(snapshot);
  const targetC = getUnitCentroid(target);
  const oahOn = getParam(c.mem, 'FIX_OBJ_AREA_HOLD') >= 0.5;
  const oahMm = oahOn ? heldDupMm(c) : false;
  for (const objPos of getObjectives(snapshot)) {
    const mine = unitOcAtPosition(c, objPos, chargerId, charger, units);
    if (oahOn) {
      const od = oahMm ? heldDupObjectiveAt(snapshot, objPos) : {};
      const oTOn = targetC !== null && dist(targetC, objPos) <= OBJECTIVE_CONTROL_RANGE_PX;
      let oF = -1, oE = -1;
      if (mine > 0 && !oTOn) {
        oF = getOcAtPosition(c, objPos, units, player, true);
        oE = getOcAtPosition(c, objPos, units, player, false);
      }
      const nMine = unitOcAtPosition(c, objPos, chargerId, charger, units, od, oahMm);
      let nTOn = false, nF = -1, nE = -1;
      if (nMine > 0) {
        nTOn = unitOnObjective(c, target, objPos, snapshot);
        if (!nTOn) {
          nF = getOcAtPosition(c, objPos, units, player, true, od, oahMm);
          nE = getOcAtPosition(c, objPos, units, player, false, od, oahMm);
        }
      }
      const sOld = oahLeaveText(gdInt(mine), oTOn, oF, oE);
      const sNew = oahLeaveText(nMine, nTOn, nF, nE);
      if (sOld !== sNew) {
        c.log(gdFormat('AIDecisionMaker: [FIX_OBJ_AREA_HOLD] %s charge_leave_objective %s old=%s new=%s', [dn(charger, chargerId), objectiveIdAt(snapshot, objPos), sOld, sNew]));
      }
      if (nMine <= 0 || nTOn) continue;
      if (nF > nE && nF - nMine <= nE) return { pos: objPos, friendly: nF, enemy: nE, mine: nMine };
      continue;
    }
    if (mine <= 0) continue;
    if (targetC !== null && dist(targetC, objPos) <= OBJECTIVE_CONTROL_RANGE_PX) continue;
    const friendly = getOcAtPosition(c, objPos, units, player, true);
    const enemy = getOcAtPosition(c, objPos, units, player, false);
    if (friendly > enemy && friendly - mine <= enemy) return { pos: objPos, friendly, enemy, mine };
  }
  return {};
}

// ------------------------------------------------------------------ overwatch risk (T7-51)

export interface OverwatchRisk { expected_damage: number; best_shooter_name: string; risk_level: string; score_penalty: number }

/** _get_player_cp_from_snapshot */
export function getPlayerCpFromSnapshot(snapshot: Dict, player: number): number {
  const players = get(snapshot, 'players', {});
  const pd = get(players, String(player), {});
  return gdInt(get(pd, 'cp', 0));
}

/** _estimate_unit_overwatch_damage */
export function estimateUnitOverwatchDamage(shooter: Unit, tT: number, tSave: number, tInv: number, tWpm: number): number {
  const alive = getAliveModels(shooter).length;
  let total = 0.0;
  for (const w of get(get(shooter, 'meta', {}), 'weapons', []) as Dict[]) {
    if (str(get(w, 'type', '')).toLowerCase() !== 'ranged') continue;
    const as = get(w, 'attacks', '1') as string;
    let attacks: number;
    if (isValidFloatS(as)) attacks = toFloatS(as);
    else if (isValidIntS(as)) attacks = toFloatS(as);
    else if (as.toLowerCase().includes('d')) attacks = parseAverageDamage(as);
    else attacks = 1.0;
    const ss = get(w, 'strength', '4') as string;
    const strength = isValidIntS(ss) ? toIntS(ss) : 4;
    const aps = get(w, 'ap', '0') as string;
    let ap = 0;
    if (aps.startsWith('-')) {
      const n = aps.substring(1);
      ap = isValidIntS(n) ? toIntS(n) : 0;
    } else ap = isValidIntS(aps) ? toIntS(aps) : 0;
    const ds = get(w, 'damage', '1') as string;
    let damage: number;
    if (isValidFloatS(ds)) damage = toFloatS(ds);
    else if (ds.toLowerCase().includes('d')) damage = parseAverageDamage(ds);
    else damage = 1.0;
    const eff = Math.min(damage, tWpm);
    const pHit = 1.0 / 6.0;
    const pWound = woundProbability(strength, tT);
    const pUnsaved = 1.0 - saveProbability(tSave, ap, tInv);
    total += attacks * alive * pHit * pWound * pUnsaved * eff;
  }
  return total;
}


/** _estimate_overwatch_risk */
export function estimateOverwatchRisk(c: AiContext, charging: Unit, snapshot: Dict, player: number): OverwatchRisk {
  const defending = 3 - player;
  if (getPlayerCpFromSnapshot(snapshot, defending) < 1) return { expected_damage: 0.0, best_shooter_name: '', risk_level: 'none', score_penalty: 1.0 };
  const stats = get(get(charging, 'meta', {}), 'stats', {});
  const tT = gdInt(get(stats, 'toughness', 4));
  const tSave = gdInt(get(stats, 'save', 4));
  const tInv = getTargetInvulnerableSave(c, charging);
  const tWpm = gdInt(get(stats, 'wounds', 1));
  const totalHp = getAliveModels(charging).length * tWpm;
  const fnpMult = getFnpDamageMultiplier(getUnitFnp(charging));
  let best = 0.0;
  let bestName = '';
  const all = unitsOf(snapshot);
  for (const uid of Object.keys(all)) {
    const unit = all[uid] as Unit;
    if (gdInt(get(unit, 'owner', 0)) !== defending) continue;
    if (getAliveModels(unit).length === 0) continue;
    if (truthy(get(get(unit, 'flags', {}), 'battle_shocked', false))) continue;
    if (getClosestModelDistanceInches(charging, unit) > 24.0) continue;
    if (countUnitRangedShots(unit) <= 0.0) continue;
    let d = estimateUnitOverwatchDamage(unit, tT, tSave, tInv, tWpm);
    d *= fnpMult;
    if (d > best) {
      best = d;
      bestName = dn(unit, uid);
    }
  }
  let riskLevel = 'none';
  let penalty = 1.0;
  if (best < 0.5) {
    riskLevel = 'low';
    penalty = 1.0;
  } else if (best < 2.0) {
    riskLevel = 'moderate';
    penalty = 1.0 - (best - 0.5) * 0.2;
  } else if (best < 4.0) {
    riskLevel = 'high';
    penalty = 0.7 - (best - 2.0) * 0.15;
  } else {
    riskLevel = 'extreme';
    penalty = Math.max(0.2, 0.4 - (best - 4.0) * 0.05);
  }
  if (kwOf(charging).includes('CHARACTER') && best >= 1.0) penalty *= 0.8;
  if (totalHp > 0 && best >= totalHp * 0.5) penalty *= 0.5;
  return { expected_damage: best, best_shooter_name: bestName, risk_level: riskLevel, score_penalty: penalty };
}

// ------------------------------------------------------------------ target scoring

/** AI5-CHARGE-TRADE: the points a charge expects to kill, and to lose to the target's survivors hitting back. */
export function chargePointsTrade(c: AiContext, charger: Unit, target: Unit, damage: number, targetHp: number): { dealt: number; cost: number } {
  // Per wound of the full-strength unit (getPointsPerWound spreads the whole price over the survivors).
  const perWound = (u: Unit): number => {
    const w = gdFloat(get(get(get(u, 'meta', {}), 'stats', {}), 'wounds', 1));
    const total = (get(u, 'models', []) as Dict[]).reduce((t, m) => t + gdFloat(get(m, 'wounds', w)), 0.0);
    return gdFloat(get(get(u, 'meta', {}), 'points', 0)) / Math.max(1.0, total);
  };
  const ownHp = calculateKillThreshold(charger);
  const share = targetHp > 0 ? Math.min(damage / targetHp, 1.0) : 1.0;
  const back = estimateMeleeDamage(c, target, charger) * (1.0 - share);
  return { dealt: Math.min(damage, targetHp) * perWound(target), cost: Math.min(back, ownHp) * perWound(charger) };
}

/** _score_charge_target (terms: additive decomposition, instrumentation only). */
export function scoreChargeTarget(c: AiContext, charger: Unit, target: Unit, snapshot: Dict, player: number, terms: Dict = {}): number {
  const m = c.mem;
  let score = 0.0;
  const meleeDamage = estimateMeleeDamage(c, charger, target);
  score += tAdd(terms, 'ch_damage', meleeDamage * getParam(m, 'CHARGE_MELEE_DAMAGE_WEIGHT'));
  const tKw = kwOf(target);
  const alive = getAliveModels(target).length;
  const total = (get(target, 'models', []) as unknown[]).length;
  if (total > 0 && alive * 2 < total) score += tAdd(terms, 'ch_below_half', getParam(m, 'CHARGE_BELOW_HALF_BONUS'));
  if (tKw.includes('CHARACTER')) score += tAdd(terms, 'ch_character', getParam(m, 'CHARGE_CHARACTER_BONUS'));
  score += tAdd(terms, 'plan_hunt', planHuntBonus(c, charger, target, snapshot, player));
  if (meleeDamage < 1.0) score += tAdd(terms, 'ch_cant_hurt', -getParam(m, 'CHARGE_CANT_HURT_PENALTY'));
  if (unitHasRangedWeapons(target)) {
    if (getMaxWeaponRange(target) >= 24.0) score += tAdd(terms, 'ch_tie_up_shooter', getParam(m, 'CHARGE_TIE_UP_SHOOTER_BONUS'));
  }
  const lockId = str(get(target, 'id', ''));
  if (lockId !== '' && truthy(m.caches.phasePlanBuilt.get(player) ?? false)) {
    const lock = get(m.caches.phasePlan.get(player) ?? {}, 'lock_targets', []) as unknown[];
    if (lock.includes(lockId)) {
      // GODOT DEFECT AI1-2: fixed, the ranged strength reads `ballistic_skill` (Godot rates every unit BS 4+).
      const rs = estimateUnitRangedStrength(target, ai12Fixed(c));
      let lockBonus = getParam(m, 'PHASE_PLAN_LOCK_SHOOTER_BONUS');
      if (rs >= PHASE_PLAN_RANGED_STRENGTH_DANGEROUS * 2.0) lockBonus *= 1.5;
      score += tAdd(terms, 'ch_plan_lock_shooter', lockBonus);
      c.log(gdFormat('AIDecisionMaker: [PHASE-PLAN] Charge bonus for locking shooter %s (+%.1f, ranged output: %.1f)', [dn(target, lockId), lockBonus, rs]));
    }
  }
  const tough = gdInt(get(get(get(target, 'meta', {}), 'stats', {}), 'toughness', 4));
  if (tough <= 3) score += tAdd(terms, 'ch_low_toughness', getParam(m, 'CHARGE_LOW_TOUGHNESS_BONUS'));
  const chargerId = str(get(charger, 'id', ''));
  const all = unitsOf(snapshot);
  if (chargerId !== '') {
    const mult = getOffensiveMultiplierMelee(c.abilityEffects, chargerId, charger, all as never);
    if (mult > 1.0) score = tMul(terms, 'ch_melee_buffs', score, mult);
  }
  const defId = str(get(target, 'id', ''));
  if (defId !== '') {
    const defMult = getDefensiveMultiplier(c.abilityEffects, defId, target, all as never);
    if (defMult > 1.0) {
      const after = score / defMult;
      tAdd(terms, 'ch_target_defences', after - score);
      score = after;
    }
  }
  const trade = getTradeEfficiency(m, charger, target);
  if (trade !== 1.0) {
    score = tMul(terms, 'ch_points_trade', score, trade);
    c.log(gdFormat('AIDecisionMaker: [TRADE] Charge trade efficiency: %.2f (charger ppw=%.1f, target ppw=%.1f)', [trade, getPointsPerWound(charger), getPointsPerWound(target)]));
  }
  // Focus charge: a friendly unit already fighting the target.
  const focusId = str(get(target, 'id', ''));
  if (focusId !== '') {
    for (const fid of Object.keys(all)) {
      const fu = all[fid] as Unit;
      if (!gdEqOwner(get(fu, 'owner', -1), player)) continue;
      if (str(get(fu, 'id', '')) === str(get(charger, 'id', ''))) continue;
      if (truthy(get(get(fu, 'flags', {}), 'is_engaged', false))) {
        const fc = getUnitCentroid(fu);
        const tc = getUnitCentroid(target);
        if (fc !== null && tc !== null && dist(fc, tc) <= engagementRangePx() * 2.0) {
          score += tAdd(terms, 'ch_gang_up', getParam(m, 'CHARGE_GANG_UP_BONUS'));
          c.log(gdFormat('AIDecisionMaker: [FOCUS-CHARGE] Bonus for %s — friendly unit already fighting target %s', [dn(charger, ''), dn(target, '')]));
          break;
        }
      }
    }
  }
  // T19-5: coordination seed for the first charger at a target.
  const coordId = str(get(target, 'id', ''));
  const coord = m.caches.chargeCoordination;
  if (coordId !== '' && !coord.has(coordId)) {
    const agg = getFactionAggression(c, snapshot, player);
    if (agg >= 1.5) {
      const seedChargerId = str(get(charger, 'id', ''));
      const tcs = getUnitCentroid(target);
      if (tcs !== null && meleeDamage < calculateKillThreshold(target)) {
        let others = 0;
        let helpProb = 0.0;
        for (const fuid of Object.keys(all)) {
          if (fuid === seedChargerId) continue;
          const fu = all[fuid] as Unit;
          const fowner = get(fu, 'owner', -1);
          if (!gdEqOwner(typeof fowner === 'number' ? Math.trunc(fowner) : fowner, player)) continue;
          if (getAliveModels(fu).length === 0) continue;
          const ff = get(fu, 'flags', {});
          if (truthy(get(ff, 'is_engaged', false))) continue;
          if (truthy(get(ff, 'has_charged', false))) continue;
          if (truthy(get(ff, 'advanced', false)) || truthy(get(ff, 'fell_back', false))) continue;
          if (!unitHasMeleeWeapons(fu)) continue;
          if (getUnitCentroid(fu) === null) continue;
          const hd = getClosestModelDistanceInches(fu, target);
          if (hd > 12.0) continue;
          let hp = chargeSuccessProbability(chargeRollNeeded(hd));
          if (getParam(m, 'FIX_CHARGE_REROLL_ODDS') >= 0.5 && chargeHasFreeReroll(c, fu)) {
            const need = chargeRollNeeded(hd);
            const rr = chargeOddsWithReroll(need, need);
            if (rr !== hp) {
              c.log(gdFormat('AIDecisionMaker: [FIX_CHARGE_REROLL_ODDS] %s gang-up helper odds vs %s old=%.3f new=%.3f', [dn(fu, str(fuid)), dn(target, ''), hp, rr]));
            }
            hp = rr;
          }
          if (hp < 0.3) continue;
          others += 1;
          helpProb += hp;
        }
        if (others > 0) {
          const seedBonus = Math.min(3.0 * helpProb, 9.0);
          score += tAdd(terms, 'ch_gang_up', seedBonus);
          c.log(gdFormat('AIDecisionMaker: [CHARGE-COORD-SEED] %s first charge on %s — %d other unit(s) can charge it (summed chance %.2f), seed bonus=+%.1f', [dn(charger, ''), dn(target, ''), others, helpProb, seedBonus]));
        }
      }
    }
  }
  if (coordId !== '' && coord.has(coordId)) {
    const cd = coord.get(coordId) as Dict;
    let numAlready = (get(cd, 'charger_ids', []) as unknown[]).length;
    let dmgAlready = gdFloat(get(cd, 'total_expected_dmg', 0.0));
    const evFix = getParam(m, 'FIX_CHARGE_EV') > 0.0;
    if (evFix) {
      const arr = chargeCoordinationArrived(c, cd, target, snapshot);
      if (arr.count !== numAlready) {
        c.log(gdFormat('AIDecisionMaker: [CH-ARRIVED] %s: %d of %d charger(s) declared on %s made it (%.1f dmg incoming, %.1f declared)', [dn(charger, ''), arr.count, numAlready, dn(target, ''), arr.damage, dmgAlready]));
      }
      numAlready = arr.count;
      dmgAlready = arr.damage;
    }
    const combined = dmgAlready + meleeDamage;
    const hpTotal = calculateKillThreshold(target);
    const agg = getFactionAggression(c, snapshot, player);
    const killBonus = agg >= 1.5 ? 7.0 : 5.0;
    const pileBonus = agg >= 1.5 ? 3.0 : 2.0;
    if (evFix && numAlready === 0) {
      // nobody arrived to gang up with
    } else if (evFix && hpTotal > 0 && dmgAlready >= hpTotal) {
      c.log(gdFormat('AIDecisionMaker: [CH-NEEDED] No gang-up bonus for %s on %s — the %d charger(s) already in deal %.1f dmg vs %.0f HP without it', [dn(charger, ''), dn(target, ''), numAlready, dmgAlready, hpTotal]));
    } else if (hpTotal > 0 && combined >= hpTotal) {
      score += tAdd(terms, 'ch_gang_up', killBonus);
      c.log(gdFormat('AIDecisionMaker: [CHARGE-COORD] KILL GANG-UP: %s + %d others can kill %s (%.1f + %.1f = %.1f dmg vs %.0f HP, bonus=+%.1f)', [dn(charger, ''), numAlready, dn(target, ''), meleeDamage, dmgAlready, combined, hpTotal, killBonus]));
    } else if (numAlready > 0) {
      score += tAdd(terms, 'ch_gang_up', pileBonus * numAlready);
      c.log(gdFormat('AIDecisionMaker: [CHARGE-COORD] Piling on %s — %d other charger(s) already incoming (+%.1f)', [dn(target, ''), numAlready, pileBonus * numAlready]));
    }
  }
  // RETALIATION
  const retHp = calculateKillThreshold(target);
  if (retHp > 0.0 && meleeDamage < retHp) {
    const back = estimateMeleeDamage(c, target, charger, snapshot);
    if (back > 0.0) score += tAdd(terms, 'ch_retaliation', -back * getParam(m, 'CHARGE_MELEE_DAMAGE_WEIGHT') * getParam(m, 'CHARGE_RETALIATION_WEIGHT'));
  }
  const remaining = calculateKillThreshold(target);
  if (remaining > 0 && meleeDamage / remaining >= 0.5) {
    score += tAdd(terms, 'ch_can_halve', getParam(m, 'CHARGE_HALF_KILL_BONUS'));
    if (meleeDamage >= remaining) {
      score += tAdd(terms, 'ch_can_wipe', getParam(m, 'CHARGE_LIKELY_KILL_BONUS'));
      c.log(gdFormat('AIDecisionMaker: [KILL-PRIORITY] Charge can likely kill %s (%.1f dmg vs %.0f wounds)', [dn(target, ''), meleeDamage, remaining]));
    }
  }
  if (hasDeadlyDemise(charger) && isUnitDoomed(charger)) {
    const dd = getDeadlyDemiseValue(charger);
    const ddb = 1.0 + dd / 6.0;
    score = tMul(terms, 'ch_deadly_demise', score, ddb);
    c.log(gdFormat('AIDecisionMaker: [T7-11] Charge target score boosted by Deadly Demise D%d (x%.2f, charger is doomed)', [dd, ddb]));
  }
  const strat = applyArmyArchetypeToStrategy(getRoundStrategyModifiers(c, roundOf(snapshot)), getArmyStrategyModifiers(c, snapshot, player));
  score = tMul(terms, 'order_round_aggression', score, strat.aggression);
  if (score < 0.0) tAdd(terms, 'fight_floor_zero', -score);
  return Math.max(0.0, score);
}

/** `unit.get("owner", -1) != player` as Variants (int vs int; a float owner compares by value). */
function gdEqOwner(owner: unknown, player: number): boolean {
  return typeof owner === 'number' && owner === player;
}

// ------------------------------------------------------------------ multi-target (T7-50)

interface ScoredTarget {
  target_id: string;
  dist: number;
  score: number;
  target_score: number;
  melee_dmg: number;
  target_hp: number;
  target_name: string;
  action: Dict;
  need: number;
  prob: number;
}

interface MultiResult { score: number; action: Dict; description: string }

/** _score_multi_target_combo: expected value over 2D6 of the best subset in reach. */
function scoreMultiTargetCombo(c: AiContext, chargerId: string, charger: Unit, chargerName: string, combo: ScoredTarget[],
  _meleeBonus: number, ow: OverwatchRisk, snapshot: Dict, _player: number): MultiResult {
  const result: MultiResult = { score: -Infinity, action: {}, description: '' };
  const cms = get(charger, 'models', []) as Dict[];
  const cBase = cms.length > 0 ? get(cms[0], 'base_mm', 32) : 32;
  let n = 0;
  for (const mm of cms) {
    const cw = get(mm, 'current_wounds', 1);
    if (gdGtZero(cw) && get(mm, 'position', null) !== null) n += 1;
  }
  let reachIn = gdFloat(cBase) / 25.4 + 2.0;
  if (n > 1) reachIn += 4.0;
  for (let i = 0; i < combo.length; i++) {
    for (let j = i + 1; j < combo.length; j++) {
      const ta = unitAt(snapshot, combo[i].target_id);
      const tb = unitAt(snapshot, combo[j].target_id);
      if (isEmpty(ta) || isEmpty(tb)) continue;
      const pd = getClosestModelDistanceInches(ta, tb);
      const am = get(ta, 'models', []) as Dict[];
      const bm = get(tb, 'models', []) as Dict[];
      const ab = am.length > 0 ? get(am[0], 'base_mm', 32) : 32;
      const bb = bm.length > 0 ? get(bm[0], 'base_mm', 32) : 32;
      const maxSpread = reachIn + (gdFloat(ab) + gdFloat(bb)) / 25.4;
      if (pd > maxSpread) return result;
    }
  }
  const m = c.mem;
  const extraShare = getParam(m, 'MULTI_CHARGE_EXTRA_TARGET_SHARE');
  const dmgW = getParam(m, 'CHARGE_MELEE_DAMAGE_WEIGHT');
  const reach: { need: number; value: number; extra: number; t: ScoredTarget }[] = [];
  for (const t of combo) {
    const pT = t.prob;
    if (pT <= 0.0) return result;
    const valueIf = t.score / pT;
    const tu = unitAt(snapshot, t.target_id);
    const hitsBack = !isEmpty(tu) ? estimateMeleeDamage(c, tu, charger, snapshot) * dmgW : 0.0;
    reach.push({ need: Math.max(ceili(t.need), 2), value: valueIf, extra: Math.max(extraShare * valueIf - hitsBack, 0.0), t });
  }
  stableSort(reach, (a, b) => a.need < b.need);
  let rrQ = 0.0;
  let rrNear = 0;
  if (getParam(m, 'FIX_CHARGE_REROLL_ODDS') >= 0.5 && chargeHasFreeReroll(c, charger)) {
    rrNear = 13;
    for (const t of combo) rrNear = Math.min(rrNear, ceili(chargeRollNeeded(t.dist)));
    rrQ = 1.0 - chargeSuccessProbability(rrNear);
  }
  let evPlain = 0.0, ev = 0.0, pAll = 0.0, pAny = 0.0;
  for (let r = 2; r < 13; r++) {
    let pR = (6 - Math.abs(r - 7)) / 36.0;
    const pRPlain = pR;
    if (rrQ > 0.0) pR *= (r >= rrNear ? 1.0 : 0.0) + rrQ;
    const inReach = reach.filter((e) => e.need <= r);
    if (inReach.length === 0) continue;
    pAny += pR;
    if (inReach.length === reach.length) pAll += pR;
    let bestI = 0;
    for (let k = 0; k < inReach.length; k++) if (inReach[k].value > inReach[bestI].value) bestI = k;
    let v = inReach[bestI].value;
    for (let k = 0; k < inReach.length; k++) if (k !== bestI) v += inReach[k].extra;
    ev += pR * v;
    evPlain += pRPlain * v;
  }
  if (pAll <= 0.0) return result;
  if (rrQ > 0.0 && ev !== evPlain) {
    c.log(gdFormat('AIDecisionMaker: [FIX_CHARGE_REROLL_ODDS] %s multi-charge EV [%s] old=%.2f new=%.2f', [chargerName, reach.map((e) => e.t.target_name).join(' + '), evPlain, ev]));
  }
  const names: string[] = [];
  const ids: string[] = [];
  const tiers: string[] = [];
  for (const e of reach) {
    names.push(e.t.target_name);
    ids.push(e.t.target_id);
    tiers.push(gdFormat('%s on %d+ (%.0f%%)', [e.t.target_name, e.need, chargeSuccessProbability(e.need) * 100.0]));
  }
  const owDesc = ow.expected_damage > 0.0 ? gdFormat(', overwatch risk: %.1f dmg', [ow.expected_damage]) : '';
  const namesStr = names.join(' + ');
  c.log(gdFormat('AIDecisionMaker: [T7-50] Multi-charge eval %s -> [%s]: EV over 2D6=%.1f (any target %.0f%%, all %.0f%%, extra-target share %.2f)', [chargerName, namesStr, ev, pAny * 100.0, pAll * 100.0, extraShare]));
  result.score = ev;
  result.action = { type: 'DECLARE_CHARGE', actor_unit_id: chargerId, payload: { target_unit_ids: ids } };
  result.description = gdFormat('%s declares a charge at %s — targets picked after the roll: %s%s', [chargerName, namesStr, tiers.join(', '), owDesc]);
  return result;
}

/** Variant `x > 0` (current_wounds is an int or float). */
function gdGtZero(v: unknown): boolean {
  return typeof v === 'number' ? v > 0 : typeof v === 'boolean' ? v : false;
}

/** _evaluate_multi_target_charge: pairs then triples of the 5 closest scored targets. */
function evaluateMultiTargetCharge(c: AiContext, chargerId: string, charger: Unit, chargerName: string, scored: ScoredTarget[],
  meleeBonus: number, ow: OverwatchRisk, snapshot: Dict, player: number): MultiResult {
  let best: MultiResult = { score: -Infinity, action: {}, description: '' };
  const sorted = stableSort(scored.slice(), (a, b) => a.dist < b.dist);
  if (sorted.length > 5) sorted.length = 5;
  for (let i = 0; i < sorted.length; i++) {
    for (let j = i + 1; j < sorted.length; j++) {
      const r = scoreMultiTargetCombo(c, chargerId, charger, chargerName, [sorted[i], sorted[j]], meleeBonus, ow, snapshot, player);
      if (r.score > best.score) best = r;
    }
  }
  if (sorted.length >= 3) {
    for (let i = 0; i < sorted.length; i++) {
      for (let j = i + 1; j < sorted.length; j++) {
        for (let k = j + 1; k < sorted.length; k++) {
          const r = scoreMultiTargetCombo(c, chargerId, charger, chargerName, [sorted[i], sorted[j], sorted[k]], meleeBonus, ow, snapshot, player);
          if (r.score > best.score) best = r;
        }
      }
    }
  }
  return best;
}

// ------------------------------------------------------------------ declare

interface UnitBest { score: number; target_name: string; prob: number }

/** _build_charge_order (UNIT-ORDER K card) */
export function buildChargeOrder(snapshot: Dict, available: readonly Dict[], unitBest: Map<string, UnitBest>, threshold: number): Dict {
  const units = unitsOf(snapshot);
  const listed: string[] = [];
  for (const a of available) {
    const t = str(get(a, 'type', ''));
    const uid = str(get(a, 'actor_unit_id', ''));
    if ((t === 'DECLARE_CHARGE' || t === 'SKIP_CHARGE') && uid !== '' && !listed.includes(uid)) listed.push(uid);
  }
  if (listed.length === 0) return {};
  const sc = (id: string) => unitBest.get(id)?.score ?? -Infinity;
  const ranked = stableSort(listed.slice(), (x, y) => sc(x) > sc(y));
  const top = sc(ranked[0]);
  const will = top >= threshold;
  const ids = will ? ranked : listed;
  const entries: Dict[] = [];
  for (const uid of ids) {
    const ub = unitBest.get(uid);
    let tag = 'no enemy in charge range';
    let what = 'skip charge';
    let target = '';
    if (ub !== undefined) {
      target = ub.target_name;
      what = ub.score >= threshold ? 'charge' : 'skip charge';
      tag = gdFormat('best charge score %.2f', [ub.score]);
      if (ub.prob >= 0.0) tag += gdFormat(', %.0f%% to make it', [ub.prob * 100.0]);
      if (ub.score < threshold) {
        tag += gdFormat(' — under the %.2f bar', [threshold]);
        target = `(best: ${target})`;
      }
    }
    entries.push({ unit_id: uid, name: dn(get(units, uid, {}), uid), action: what, target, tag });
  }
  let reason = '';
  if (entries.length === 1) reason = 'it is the only unit that can charge';
  else if (will) {
    const nxt = unitBest.get(ids[1]);
    reason = gdFormat('its best charge scores highest (%.2f vs %s for %s; the bar to charge is %.2f)', [top, nxt !== undefined ? gdFormat('%.2f', [nxt.score]) : 'no charge', entries[1].name, threshold]);
  } else {
    reason = gdFormat('no charge clears the %.2f bar (best %.2f), so the AI skips units one at a time in army-list order', [threshold, top > -Infinity ? top : 0.0]);
  }
  return { order: entries, first_reason: reason, focused: false, first_label: will ? 'Charging first' : 'Skipping first', verb: will ? 'charge with' : 'skip' };
}

/** _evaluate_best_charge: the best DECLARE_CHARGE (single or multi target), or {} when nothing clears the bar. */
export function evaluateBestCharge(c: AiContext, snapshot: Dict, available: readonly Dict[], player: number): Dict {
  const m = c.mem;
  const enemies = getEnemyUnits(snapshot, player);
  const chargerTargets = new Map<string, { target_id: string; distance_inches: number; action: Dict }[]>();
  for (const a of available) {
    if (get(a, 'type', null) !== 'DECLARE_CHARGE') continue;
    const uid = get(a, 'actor_unit_id', '') as string;
    const tids = get(get(a, 'payload', {}), 'target_unit_ids', []) as unknown[];
    if (uid === '' || tids.length === 0) continue;
    if (!chargerTargets.has(uid)) chargerTargets.set(uid, []);
    const tid = str(tids[0]);
    const unit = unitAt(snapshot, uid);
    const tu = unitAt(snapshot, tid);
    if (isEmpty(unit) || isEmpty(tu)) continue;
    chargerTargets.get(uid)!.push({ target_id: tid, distance_inches: getClosestModelDistanceInches(unit, tu), action: a });
  }
  if (chargerTargets.size === 0) return {};

  let bestScore = -Infinity;
  const chargeEval = new Map<string, Map<string, Dict>>();
  let bestAction: Dict = {};
  let bestDescription = '';
  const unitBest = new Map<string, UnitBest>();
  const focus = m.persist.suggestFocusUnitId;
  const focusCharge = focus !== '' && chargerTargets.has(focus);

  for (const [uid, targets] of chargerTargets) {
    const unit = unitAt(snapshot, uid);
    const unitName = dn(unit, uid);
    const unitKw = kwOf(unit);
    const hasMelee = unitHasMeleeWeapons(unit);
    let meleeBonus = hasMelee ? 1.0 : 0.3;
    const mayPick = !focusCharge || uid === focus;
    const cmm = getOffensiveMultiplierMelee(c.abilityEffects, uid, unit, unitsOf(snapshot) as never);
    if (cmm > 1.0) {
      meleeBonus *= cmm;
      c.log(gdFormat('AIDecisionMaker: %s has melee leader bonuses (mult=%.2f)', [unitName, cmm]));
    }
    let ow = estimateOverwatchRisk(c, unit, snapshot, player);
    if (ow.expected_damage > 0.0) {
      c.log(gdFormat('AIDecisionMaker: [OVERWATCH-RISK] %s faces overwatch risk: %.1f expected dmg from %s (risk=%s, penalty=%.2f)', [unitName, ow.expected_damage, ow.best_shooter_name, ow.risk_level, ow.score_penalty]));
    }
    if (getParam(m, 'FIX_CHARGE_OW_11E') >= 0.5) {
      if (ow.score_penalty !== 1.0) c.log(gdFormat('AIDecisionMaker: [FIX_CHARGE_OW_11E] %s charge overwatch penalty old=%.2f new=1.00', [unitName, ow.score_penalty]));
      ow = { expected_damage: 0.0, best_shooter_name: '', risk_level: 'none', score_penalty: 1.0 };
    }
    const freeReroll = getParam(m, 'FIX_CHARGE_REROLL_ODDS') >= 0.5 && chargeHasFreeReroll(c, unit);
    const scored: ScoredTarget[] = [];
    const evalU = new Map<string, Dict>();
    chargeEval.set(uid, evalU);

    for (const ti of targets) {
      const targetId = ti.target_id;
      const d = ti.distance_inches;
      const tu = get(enemies, targetId, {}) as Unit;
      if (isEmpty(tu)) continue;
      const tName = dn(tu, targetId);
      const hasFly = unitKw.includes('FLY');
      const pair = getClosestModelPairInfo(unit, tu);
      const pen = estimateChargeTerrainPenalty(c, pair.pos_a, pair.pos_b, hasFly, unitKw);
      let need = chargeRollNeeded(d, pen);
      // GODOT DEFECT AI5-CHARGE-REACH (switch): Godot prices terrain on one line, to the target model's CENTRE, so a
      // reachable target behind a corner reads as a 30" climb; fixed = the cheapest legal end position (never dearer).
      if (pen > 0.0 && !godotDefect(c.engine, 'AI5-CHARGE-REACH')) {
        const reach = chargeReachNeed(c, snapshot, uid, targetId, player);
        const reachNeed = Math.max(0.0, reach - CHARGE_WITHIN_TOLERANCE_INCHES);
        if (reachNeed < need) {
          c.log(gdFormat('AIDecisionMaker: [AI5-CHARGE-REACH] %s -> %s: legal end position on a roll of %.1f" (straight line priced %.1f")', [unitName, tName, reachNeed, need]));
          need = reachNeed;
        }
      }
      if (pen > 0.0) {
        c.log(gdFormat('AIDecisionMaker: [CHARGE-TERRAIN] %s -> %s: raw=%.1f" terrain_penalty=+%.1f" effective=%.1f"', [unitName, tName, d - ENGAGEMENT_RANGE_INCHES, pen, need]));
      }
      let prob = chargeSuccessProbability(need);
      if (freeReroll) {
        const rp = chargeOddsWithReroll(need, chargeRollNeeded(d));
        if (rp !== prob) c.log(gdFormat('AIDecisionMaker: [FIX_CHARGE_REROLL_ODDS] %s charge odds vs %s old=%.3f new=%.3f', [unitName, tName, prob, rp]));
        prob = rp;
      }
      if (prob < 0.03) {
        c.log(gdFormat('AIDecisionMaker: Skipping charge %s -> %s (prob=%.1f%%, need=%.1f", terrain=%.1f")', [unitName, tName, prob * 100.0, need, pen]));
        evalU.set(targetId, { score: 0.0, prob, target_score: 0.0, skipped: gdFormat('needs %.0f" — under 3%% chance', [need]) });
        continue;
      }
      const terms: Dict = {};
      const tScore = scoreChargeTarget(c, unit, tu, snapshot, player, terms);
      const meleeDmg = estimateMeleeDamage(c, unit, tu);
      const tHp = calculateKillThreshold(tu);
      let score = tMul(terms, 'ch_chance', tScore, prob);
      score = tMul(terms, 'ch_melee_capable', score, meleeBonus);
      if (need <= 6.0) score = tMul(terms, 'ch_short_charge', score, getParam(m, 'CHARGE_SHORT_6IN_MULT'));
      if (need <= 3.0) score = tMul(terms, 'ch_short_charge', score, getParam(m, 'CHARGE_SHORT_3IN_MULT'));
      const tc = getUnitCentroid(tu);
      const objectives = getObjectives(snapshot);
      const round = roundOf(snapshot);
      let onObj = false;
      for (const op of objectives) {
        if (tc !== null && unitHasModelInControlRange(c, tu, op)) {
          onObj = true;
          break;
        }
      }
      if (getParam(m, 'FIX_OBJ_AREA_ON_OBJ') >= 0.5) {
        const oao = unitOnAnyObjective(c, tu, snapshot, objectives);
        if (oao !== onObj) c.log(gdFormat('AIDecisionMaker: [FIX_OBJ_AREA_ON_OBJ] %s charge_target_on_objective old=%s new=%s', [tName, str(onObj), str(oao)]));
        onObj = oao;
      }
      // GODOT DEFECT AI5-CHARGE-TRADE (switch; AI quality, not a rule): Godot takes any charge over a low bar, so fragile
      // units throw themselves at units that kill them. Fixed: off an objective, no charge that expects to lose more
      // points in this Fight phase than it kills.
      if (!onObj && score > 0.0 && !godotDefect(c.engine, 'AI5-CHARGE-TRADE')) {
        const swap = chargePointsTrade(c, unit, tu, meleeDmg, tHp);
        if (swap.dealt < swap.cost) {
          c.log(gdFormat('AIDecisionMaker: [AI5-CHARGE-TRADE] %s -> %s: expects to kill %.0f pts for %.0f pts lost, no charge', [unitName, tName, swap.dealt, swap.cost]));
          tAdd(terms, 'ch_points_trade', -score);
          score = 0.0;
        }
      }
      if (onObj) {
        score = tMul(terms, 'ch_target_on_objective', score, getParam(m, 'CHARGE_TARGET_ON_OBJ_MULT'));
        if (round >= 4) score = tMul(terms, 'ch_target_on_objective', score, getParam(m, 'STRATEGY_LATE_CHARGE_ON_OBJ_BONUS'));
      }
      const leave = chargeLeavesHeldObjective(c, uid, unit, tu, snapshot, player);
      if (!isEmpty(leave)) {
        score = tMul(terms, 'ch_leave_objective', score, 1.0 - getParam(m, 'CHARGE_LEAVE_OBJ_PENALTY'));
        c.log(gdFormat('AIDecisionMaker: [CH-LEAVE] %s -> %s: charging would leave an objective it alone holds (our OC %d, %d without it, enemy %d)', [unitName, tName, gdInt(leave.friendly), gdInt(leave.friendly) - gdInt(leave.mine), gdInt(leave.enemy)]));
      }
      if (ow.score_penalty < 1.0) score = tMul(terms, 'ch_overwatch_risk', score, ow.score_penalty);
      if (hasDeadlyDemise(unit) && isUnitDoomed(unit)) {
        const dd = getDeadlyDemiseValue(unit);
        const ddb = 1.0 + dd / 6.0;
        score = tMul(terms, 'ch_deadly_demise', score, ddb);
        c.log(gdFormat('AIDecisionMaker: [T7-11] %s has Deadly Demise D%d and is doomed — charge bonus x%.2f', [unitName, dd, ddb]));
      }
      c.log(gdFormat('AIDecisionMaker: Charge eval %s -> %s: dist=%.1f", prob=%.0f%%, target_score=%.1f, ow_risk=%.1f(%s), final=%.1f', [unitName, tName, d, prob * 100.0, tScore, ow.expected_damage, ow.risk_level, score]));
      evalU.set(targetId, { score, prob, target_score: tScore, terms });
      scored.push({ target_id: targetId, dist: d, score, target_score: tScore, melee_dmg: meleeDmg, target_hp: tHp, target_name: tName, action: ti.action, need, prob });
      if (score > (unitBest.get(uid)?.score ?? -Infinity)) unitBest.set(uid, { score, target_name: tName, prob });
      if (score > bestScore && mayPick) {
        bestScore = score;
        bestAction = ti.action;
        const killPct = tHp > 0 ? (meleeDmg / tHp) * 100.0 : 0.0;
        void killPct;
        const owDesc = ow.expected_damage > 0.0 ? gdFormat(', overwatch risk: %.1f dmg', [ow.expected_damage]) : '';
        bestDescription = gdFormat('%s declares charge against %s (%.0f%% chance, %.1f" away, expected %.1f melee dmg vs %.0f HP%s)', [unitName, tName, prob * 100.0, d, meleeDmg, tHp, owDesc]);
      }
    }
    if (scored.length >= 2) {
      const mr = evaluateMultiTargetCharge(c, uid, unit, unitName, scored, meleeBonus, ow, snapshot, player);
      if (mr.score > (unitBest.get(uid)?.score ?? -Infinity)) unitBest.set(uid, { score: mr.score, target_name: 'several units', prob: -1.0 });
      if (mr.score > bestScore && mayPick) {
        bestScore = mr.score;
        bestAction = mr.action;
        bestDescription = mr.description;
      }
    }
  }

  const tempo = calculateTempoModifier(c, snapshot, player);
  let threshold = 1.0;
  if (tempo > 1.0) {
    threshold = Math.max(1.0 - (tempo - 1.0) * getParam(m, 'TEMPO_CHARGE_THRESHOLD_REDUCTION'), 0.3);
    c.log(gdFormat('AIDecisionMaker: [TEMPO] Charge threshold lowered to %.2f (tempo=%.2f)', [threshold, tempo]));
  }
  threshold *= CHARGE_THRESHOLD_SCALE;
  const ctRound = roundOf(snapshot);
  const ctStrat = applyArmyArchetypeToStrategy(getRoundStrategyModifiers(c, ctRound), getArmyStrategyModifiers(c, snapshot, player));
  threshold *= ctStrat.charge_threshold;
  if (ctStrat.charge_threshold !== 1.0) {
    c.log(gdFormat('AIDecisionMaker: [STRATEGY] Round %d charge threshold adjusted by %.2f (strategy=%s)', [ctRound, ctStrat.charge_threshold, ctStrat.label]));
  }
  if (chargerTargets.size > 0) {
    const parts: string[] = [];
    for (const [ue, ts] of chargerTargets) parts.push(gdFormat('%s (%d target(s))', [dn(unitAt(snapshot, ue), ue), ts.length]));
    addThinkingStep(m, `Evaluating charges: ${parts.join(', ')}`);
  }
  const agg = getFactionAggression(c, snapshot, player);
  if (agg > 1.0) {
    threshold /= agg;
    c.log(gdFormat('AIDecisionMaker: [FACTION] Charge threshold reduced by faction aggression %.1f (now: %.2f)', [agg, threshold]));
  }
  m.persist.lastUnitOrder = buildChargeOrder(snapshot, available, unitBest, threshold);

  if (bestScore < threshold) {
    c.log(gdFormat('AIDecisionMaker: No charge worth declaring (best score: %.1f, threshold: %.1f)', [bestScore, threshold]));
    addThinkingStep(m, gdFormat('No charge worth declaring (best score: %.1f, threshold: %.1f)', [bestScore, threshold]));
    const cands: Dict[] = [{ description: "Don't charge", score: threshold, key: 'none', score_breakdown: { charge_threshold: threshold } }];
    for (const [ncUid, ev] of chargeEval) {
      const ncUnit = unitAt(snapshot, ncUid);
      for (const [ncTid, nc] of ev) {
        const ncT = unitAt(snapshot, ncTid);
        let desc = `${dn(ncUnit, ncUid)} charges ${dn(ncT, ncTid)}`;
        if (has(nc, 'skipped')) desc += ` (not considered: ${str(nc.skipped)})`;
        cands.push({
          description: desc, score: gdFloat(get(nc, 'score', 0.0)), key: `${ncUid}|${ncTid}`, eligible: !has(nc, 'skipped'),
          score_breakdown: { charge_probability: gdFloat(get(nc, 'prob', 0.0)), charge_target_value: gdFloat(get(nc, 'target_score', 0.0)) },
        });
      }
    }
    recordChoice(m, 'charge', '', 'no charge declared', cands, 'none', { phase: 'charge', round: get(get(snapshot, 'meta', {}), 'battle_round', 1) });
    return {};
  }

  c.log(gdFormat('AIDecisionMaker: Best charge: %s (score=%.1f)', [bestDescription, bestScore]));
  addThinkingStep(m, gdFormat('Declaring charge: %s (score: %.1f)', [bestDescription, bestScore]));

  const cands: Dict[] = [];
  let chosenIdx = 0;
  const cuid = str(get(bestAction, 'actor_unit_id', ''));
  const cunit = unitAt(snapshot, cuid);
  const cname = dn(cunit, cuid);
  const bestIds = get(get(bestAction, 'payload', {}), 'target_unit_ids', []) as unknown[];
  const isChosen = (tid: string) => (bestIds.length > 0 ? tid === bestIds[0] : false);
  if (chargerTargets.has(cuid)) {
    let idx = 0;
    for (const ti of chargerTargets.get(cuid)!) {
      const tid = ti.target_id;
      const tu = unitAt(snapshot, tid);
      const tn = dn(tu, tid);
      const td = ti.distance_inches;
      const te = chargeEval.get(cuid)?.get(tid) ?? {};
      let tScore = gdFloat(get(te, 'score', 0.0));
      const tProb = has(te, 'prob') ? gdFloat(te.prob) : chargeSuccessProbability(chargeRollNeeded(td));
      const tValue = gdFloat(get(te, 'target_score', 0.0));
      const tMelee = !isEmpty(tu) ? estimateMeleeDamage(c, cunit, tu) : 0.0;
      const tHp = !isEmpty(tu) ? calculateKillThreshold(tu) : 0.0;
      if (isChosen(tid)) tScore = bestScore;
      const tPos = !isEmpty(tu) ? getUnitCentroid(tu) : null;
      const breakdown: Dict = { ...(get(te, 'terms', {}) as Dict) };
      for (const [k, v] of Object.entries({ charge_probability: tProb, charge_target_value: tValue, melee_damage: tMelee, target_hp: tHp, distance: td })) {
        if (!has(breakdown, k)) breakdown[k] = v;
      }
      cands.push({
        description: gdFormat('Charge %s (%.1f" away, %.0f%% chance)', [tn, td, tProb * 100.0]),
        score: tScore,
        target_unit_id: tid,
        pos: tPos !== null ? [tPos.x, tPos.y] : [],
        score_breakdown: breakdown,
      });
      if (isChosen(tid)) chosenIdx = idx;
      idx += 1;
    }
  }
  if (cands.length > 0) {
    const cp = getUnitCentroid(cunit);
    addDecisionRecord(m, 'charge', cuid, cname, cands, chosenIdx,
      { TEMPO_CHARGE_THRESHOLD_REDUCTION, charge_threshold: threshold },
      { phase: 'charge', round: ctRound, unit_pos: cp !== null ? [cp.x, cp.y] : [] });
  }

  const result: Dict = structuredClone(bestAction);
  result._ai_description = bestDescription;
  const declId = str(get(result, 'actor_unit_id', ''));
  for (const dtid0 of get(get(result, 'payload', {}), 'target_unit_ids', []) as unknown[]) {
    const dtid = str(dtid0);
    const coord = m.caches.chargeCoordination;
    if (!coord.has(dtid)) coord.set(dtid, { charger_ids: [], total_expected_dmg: 0.0 });
    const cd = coord.get(dtid) as { charger_ids: unknown[]; total_expected_dmg: number };
    cd.charger_ids.push(declId);
    const cu = unitAt(snapshot, declId);
    const tu = unitAt(snapshot, dtid);
    if (!isEmpty(cu) && !isEmpty(tu)) cd.total_expected_dmg += estimateMeleeDamage(c, cu, tu);
    c.log(gdFormat('AIDecisionMaker: [CHARGE-COORD] Recorded charge against %s (now %d chargers, %.1f total expected dmg)', [dtid, cd.charger_ids.length, cd.total_expected_dmg]));
  }
  return result;
}

// ------------------------------------------------------------------ post-roll targets

/** _select_post_roll_charge_targets (11e 11.02) */
export function selectPostRollChargeTargets(c: AiContext, snapshot: Dict, unitId: string, rolled: number, declared: readonly unknown[], selectable: readonly unknown[], player: number): unknown[] {
  const unit = unitAt(snapshot, unitId);
  if (isEmpty(unit) || selectable.length === 0) return declared.slice();
  const unitName = dn(unit, unitId);
  const scored: { id: unknown; name: string; score: number }[] = [];
  for (const tid of selectable) {
    const tu = unitAt(snapshot, tid);
    if (isEmpty(tu) || getAliveModels(tu).length === 0) continue;
    scored.push({ id: tid, name: dn(tu, tid), score: scoreChargeTarget(c, unit, tu, snapshot, player) });
  }
  if (scored.length === 0) return declared.slice();
  stableSort(scored, (x, y) => x.score > y.score);
  const kept: unknown[] = [];
  for (const tid of declared) if (selectable.includes(tid)) kept.push(tid);
  if (kept.length > 0) {
    addThinkingStep(c.mem, gdFormat('Charge roll %d" keeps %s\'s declared target(s) in reach — proceeding', [rolled, unitName]));
    return kept;
  }
  const best = scored[0];
  addThinkingStep(c.mem, gdFormat('Charge roll %d" left %s\'s declared target out of reach — re-targeting %s (best of %d selectable, score %.1f)', [rolled, unitName, best.name, scored.length, best.score]));
  for (let i = 1; i < Math.min(3, scored.length); i++) addThinkingStep(c.mem, gdFormat('  ✗ passed on %s (score %.1f)', [scored[i].name, scored[i].score]));
  return [best.id];
}

// ------------------------------------------------------------------ the decider

/** _decide_charge(snapshot, available_actions, player) */
export function decideCharge(c: AiContext, snapshot: Dict, available: readonly Dict[], player: number): Dict {
  const types = new Map<string, Dict[]>();
  for (const a of available) {
    const t = get(a, 'type', '') as string;
    if (!types.has(t)) types.set(t, []);
    types.get(t)!.push(a);
  }
  const first = (t: string): Dict => types.get(t)![0];

  if (types.has('USE_COMMAND_REROLL') || types.has('DECLINE_COMMAND_REROLL')) {
    let uid: unknown = '';
    if (types.has('USE_COMMAND_REROLL')) uid = get(first('USE_COMMAND_REROLL'), 'actor_unit_id', '');
    else uid = get(first('DECLINE_COMMAND_REROLL'), 'actor_unit_id', '');
    return { type: 'DECLINE_COMMAND_REROLL', actor_unit_id: uid, _ai_description: 'Decline Command Re-roll (charge fallback)' };
  }

  if (types.has('USE_FIRE_OVERWATCH') || types.has('DECLINE_FIRE_OVERWATCH')) {
    let owWindow: unknown = player;
    if (types.has('USE_FIRE_OVERWATCH')) owWindow = get(first('USE_FIRE_OVERWATCH'), 'player', player);
    else owWindow = get(first('DECLINE_FIRE_OVERWATCH'), 'player', player);
    if (gdInt(owWindow) !== player) return {};
    const ow = types.get('USE_FIRE_OVERWATCH') ?? [];
    if (ow.length > 0) {
      const eligible: Dict[] = [];
      let enemyId: unknown = '';
      let owPlayer: unknown = player;
      for (const a of ow) {
        eligible.push({ unit_id: get(a, 'actor_unit_id', ''), unit_name: get(a, 'description', '') });
        if (enemyId === '') enemyId = get(a, 'enemy_unit_id', '');
        if (has(a, 'player')) owPlayer = a.player;
      }
      const d = evaluateFireOverwatch(c, gdInt(owPlayer), eligible, str(enemyId), snapshot);
      if (get(d, 'type', '') === 'USE_FIRE_OVERWATCH') {
        d.player = owPlayer;
        return d;
      }
    }
    let declinePlayer: unknown = player;
    if (types.has('DECLINE_FIRE_OVERWATCH')) declinePlayer = get(first('DECLINE_FIRE_OVERWATCH'), 'player', player);
    return { type: 'DECLINE_FIRE_OVERWATCH', player: declinePlayer, _ai_description: 'Decline Fire Overwatch' };
  }

  if (types.has('USE_HEROIC_INTERVENTION') || types.has('DECLINE_HEROIC_INTERVENTION')) {
    let hiPlayer: unknown = player;
    let charging: unknown = '';
    if (types.has('USE_HEROIC_INTERVENTION')) {
      hiPlayer = get(first('USE_HEROIC_INTERVENTION'), 'player', player);
      charging = get(first('USE_HEROIC_INTERVENTION'), 'charging_unit_id', '');
    } else hiPlayer = get(first('DECLINE_HEROIC_INTERVENTION'), 'player', player);
    if (gdInt(hiPlayer) !== player) return {};
    const d = evaluateHeroicIntervention(c, gdInt(hiPlayer), str(charging), snapshot);
    if (get(d, 'type', '') === 'USE_HEROIC_INTERVENTION') {
      d.player = hiPlayer;
      return d;
    }
    return { type: 'DECLINE_HEROIC_INTERVENTION', player: hiPlayer, _ai_description: 'AI declines Heroic Intervention' };
  }

  if (types.has('USE_TANK_SHOCK') || types.has('DECLINE_TANK_SHOCK')) {
    let vid: unknown = '';
    if (types.has('USE_TANK_SHOCK')) vid = get(first('USE_TANK_SHOCK'), 'actor_unit_id', '');
    else vid = get(first('DECLINE_TANK_SHOCK'), 'actor_unit_id', '');
    return evaluateTankShock(c, player, str(vid), snapshot);
  }

  if (types.has('APPLY_HEROIC_INTERVENTION_MOVE')) {
    const a = first('APPLY_HEROIC_INTERVENTION_MOVE');
    if (gdInt(get(a, 'player', player)) !== player) return {};
    const uid = str(get(a, 'actor_unit_id', ''));
    const move = computeChargeMove(c, snapshot, uid, gdInt(get(a, 'rolled_distance', 0)), get(a, 'target_ids', []) as unknown[], player, 'APPLY_HEROIC_INTERVENTION_MOVE');
    // GODOT DEFECT AI2-HI-COHERENCY: the fixed AI asks the phase first and, where it would refuse the move, aborts the
    // Heroic Intervention itself (the driver's failure path, AIPlayer: ABORT_HEROIC_INTERVENTION_MOVE) instead of sending it.
    if (!godotDefect(c.engine, 'AI2-HI-COHERENCY') && get(move, 'type', '') === 'APPLY_HEROIC_INTERVENTION_MOVE') {
      const h = c.engine.registry.get(Number(get(get(snapshot, 'meta', {}), 'phase', -1)));
      const v = h?.validate(c.engine, snapshot as never, { ...move, player } as never) as { valid?: boolean; errors?: unknown[] } | undefined;
      if (v !== undefined && v.valid !== true) {
        return { type: 'ABORT_HEROIC_INTERVENTION_MOVE', actor_unit_id: uid, player, payload: { reason: 'move validation failed' },
          _ai_description: `Heroic Intervention failed for ${dn(unitAt(snapshot, uid), uid)} — no legal move found (${String((v.errors ?? [])[0] ?? '')})` };
      }
    }
    return move;
  }

  if (types.has('COMPLETE_UNIT_CHARGE')) {
    const uid = get(first('COMPLETE_UNIT_CHARGE'), 'actor_unit_id', '');
    return { type: 'COMPLETE_UNIT_CHARGE', actor_unit_id: uid, _ai_description: `Complete charge for ${dn(unitAt(snapshot, uid), uid)}` };
  }

  if (types.has('APPLY_CHARGE_MOVE')) {
    const a = first('APPLY_CHARGE_MOVE');
    const uid = str(get(a, 'actor_unit_id', ''));
    const rolled = gdInt(get(a, 'rolled_distance', 0));
    let tids = get(a, 'target_ids', []) as unknown[];
    const selectable = get(a, 'selectable_targets', []) as unknown[];
    if (selectable.length > 0) tids = selectPostRollChargeTargets(c, snapshot, uid, rolled, tids, selectable, player);
    const move = computeChargeMove(c, snapshot, uid, rolled, tids, player);
    // GODOT DEFECT AI2-CHARGE-VALIDATE: Godot sends the planned move as is; fixed: the phase's validator vets it first.
    return godotDefect(c.engine, 'AI2-CHARGE-VALIDATE') ? move : validateChargeMove(c, snapshot, move, player);
  }

  if (types.has('CHARGE_ROLL')) {
    const uid = get(first('CHARGE_ROLL'), 'actor_unit_id', '');
    return { type: 'CHARGE_ROLL', actor_unit_id: uid, _ai_description: `Charge roll for ${dn(unitAt(snapshot, uid), uid)}` };
  }

  if (types.has('DECLARE_CHARGE')) {
    const round = gdInt(get(get(snapshot, 'meta', {}), 'battle_round', get(snapshot, 'battle_round', 1)));
    for (const dc of types.get('DECLARE_CHARGE')!) {
      const cid = str(get(dc, 'actor_unit_id', ''));
      const ov = takeRolloutOverride(c, 'charge', player, cid, round);
      if (isEmpty(ov)) continue;
      const ts = get(ov, 'targets', []) as unknown[];
      if (ts.length === 0) return { type: 'SKIP_CHARGE', actor_unit_id: cid, _ai_description: `ROLLOUT override: ${cid} does not charge` };
      return { type: 'DECLARE_CHARGE', actor_unit_id: cid, payload: { target_unit_ids: ts }, _ai_description: `ROLLOUT override: ${cid} charges ${str(ts)}` };
    }
    const best = evaluateBestCharge(c, snapshot, available, player);
    if (!isEmpty(best)) return best;
  }

  if (types.has('SKIP_CHARGE')) {
    let a = first('SKIP_CHARGE');
    const focus = c.mem.persist.suggestFocusUnitId;
    for (const sk of types.get('SKIP_CHARGE')!) if (focus !== '' && str(get(sk, 'actor_unit_id', '')) === focus) a = sk;
    const uid = get(a, 'actor_unit_id', '');
    return { type: 'SKIP_CHARGE', actor_unit_id: uid, _ai_description: `Skipped charge for ${dn(unitAt(snapshot, uid), uid)} (no good target)` };
  }
  return { type: 'END_CHARGE', _ai_description: 'End Charge Phase' };
}

export type { V };

/** The CHARGE phase plug-in (driver/interfaces.ts): _decide_charge. */
export const chargePlugin: PhasePlugin = { phase: Phase.CHARGE, owner: 'AI2', decide: decideCharge };

