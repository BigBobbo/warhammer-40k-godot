// Reactive / out-of-turn stratagem evaluators (AI4): AIDecisionMaker.gd
// evaluate_epic_challenge (:26754), evaluate_reactive_stratagem (:26815-26909),
// evaluate_fire_overwatch (:27312) + _decline_fire_overwatch (:27396),
// evaluate_tank_shock (:27409), evaluate_counter_offensive (:27547) +
// _co_live_fight_sequencer / _co_next_pick_waste_reason (:27675-27705) +
// _are_units_close (:27707), _hi_target_for_unit_11e (:27728),
// _hi_mode_odds_11e (:27760), _hi_enemy_value_mult (:27795),
// evaluate_heroic_intervention (:27833), _count_unit_ranged_shots (:28042),
// evaluate_command_reroll_charge / _battleshock / _advance (:28091-28181),
// evaluate_rapid_ingress (:28184-28398) and the reserves helpers it stands on:
// _score_reserves_deployment (:7971), _compute_reinforcement_positions (:8041),
// _held_dup_landing_objectives (:8077), _generate_strategic_reserves_candidates
// (:8098), _generate_deep_strike_candidates (:8160), _is_candidate_position_valid
// (:8195), _score_and_sort_reinforcement_candidates (:8223),
// _get_enemy_model_positions_from_snapshot (:8271),
// _get_omni_scrambler_positions_from_snapshot (:8298),
// _is_valid_reinforcement_position (:8353), _get_reinforcement_zone_bounds
// (:8414), _initial_objective_oc_needs (:9427), _get_alive_models_with_positions
// (:24462), _dest_really_overlaps (:16153), _formation_really_overlaps (:16191),
// _charge_roll_needed (:18903). Also OrkArmyRules11e.ai_take_free_advance_reroll
// (OrkArmyRules11e.gd:176) and CustodesEnhancements.key_in_group (:598, with
// enh_key / unit_enhancements / group_units / group_bearer, :202-262).
//
// Godot's StratagemManager / PhaseManager reads go to the engine's ported
// queries (tank-shock / heroic-intervention eligibility, the 12.04 fight
// sequencer in phase_state.fight.sequencer_11e); codex ai_score hooks go
// through the window codex AI (src/reactive/codex-ai.ts).

import { add, clamp, dist, gdFormat, gdMax, gdRound, isValidFloat, isValidInt, maxf, minf, mulS, str, toFloat, vec, type V } from '@w40k/engine/compat';
import type { HookEnv } from '@w40k/engine/codex';
import { attachedGroupIds } from '@w40k/engine/codex';
import { isPointInPolygonPx, engagementRangeInches } from '@w40k/engine/geometry';
import { UnitStatus } from '@w40k/engine/state';
import type { FightSequencerState } from '@w40k/engine/phases/state';
import { eligibleUnits as seqEligibleUnits, selectableUnits as seqSelectableUnits } from '@w40k/engine/rules/fight-sequencer';
import { CHARGE_WITHIN_TOLERANCE_INCHES } from '@w40k/engine/rules/movetypes';
import { heroicInterventionEligibleUnits, heroicInterventionEligibleUnits11e, tankShockEligibleTargets } from '@w40k/engine/stratagems';
import { createTargetingMemo, engagementDeps } from '@w40k/engine/targeting';
import type { AiContext } from '../context.ts';
import { NotPortedError } from '../context.ts';
import { gdFloat, gdInt, get, has, isEmpty, stableSort, stripEdges, truthy, type Dict } from '../gd.ts';
import { getParam, getParamInt } from '../params.ts';
import { AI_CONSTS } from '../params.defaults.ts';
import { addThinkingStep, recordChoice, tAdd, tMul } from '../records.ts';
import { getAliveModels, getClosestModelDistanceInches, getModelPosition, getTargetWoundsPerModel, getUnitCentroid, estimateMeleeDamage, parseAverageDamage } from '../eval/damage.ts';
import { armyPerModelOcScale, evaluateAllObjectives, unitAliveOc } from '../eval/objectives.ts';
import { chargeSuccessProbability, estimateUnitRemainingWounds, getEngagingEnemyUnits, getPlayerCpFromSnapshot, getStratagemCpCost } from '../eval/stratagems.ts';
import {
  BOARD_HEIGHT_PX, BOARD_WIDTH_PX, OBJECTIVE_CONTROL_RANGE_PX, PIXELS_PER_INCH, dn, generateFormationPositions, getAllDeployedModelPositions,
  getEnemyUnits, getObjectives, getUnitsForPlayer, modelBoundingRadiusPx, posOf, resolveFormationCollisions, unitHasMeleeWeapons,
  unitHasRangedWeapons, type Obstacle, type ZoneBounds,
} from '../util.ts';
import { defaultWindowCodexAi, type WindowCodexAi } from './codex-ai.ts';
import { estimateUnitValue, scoreDefensiveStratagemTarget } from './window.ts';

const BASE_MARGIN_PX = AI_CONSTS.BASE_MARGIN_PX.value as number;
const U = 'U (codex / faction & unit abilities)' as const;
/** SWAbilities11e.SID_PREFIX (SWAbilities11e.gd:154) — handles_id (:1273). */
const SW_ABILITY_PREFIX = 'sw11e_ab_';
/** SMAbilitiesA.SID_PREFIX (SMAbilitiesA.gd:208) — handles_id (:1488). */
const SM_A_ABILITY_PREFIX = 'sm11e_ab_a_';
/** CustodesEnhancements.ARAE_SHRIKE (CustodesEnhancements.gd:69) */
const ARAE_SHRIKE = 'arae-shrike';

const unitsOfSnap = (snapshot: Dict): Dict => get(snapshot, 'units', {}) as Dict;
const metaOf = (u: unknown): Dict => get(u, 'meta', {}) as Dict;
const kwsOf = (u: unknown): unknown[] => get(metaOf(u), 'keywords', []) as unknown[];
const edition = (c: AiContext): number => c.engine.edition;
const damageCtx = (c: AiContext) => ({ mem: c.mem, abilityEffects: c.abilityEffects });
const hookEnv = (c: AiContext): HookEnv => ({ ctx: c.engine, state: c.gameState.state });

/** GDScript Variant `==` on two dictionaries / arrays / scalars (Dictionary == is a key-order-free deep compare). */
function variantEq(a: unknown, b: unknown): boolean {
  if (typeof a === 'number' && typeof b === 'number') return a === b;
  if (a === null || b === null || a === undefined || b === undefined) return a === b;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (!variantEq(a[i], b[i])) return false;
    return true;
  }
  if (typeof a === 'object' && typeof b === 'object') {
    const ka = Object.keys(a as Dict);
    const kb = Object.keys(b as Dict);
    if (ka.length !== kb.length) return false;
    for (const k of ka) {
      if (!Object.hasOwn(b as Dict, k)) return false;
      if (!variantEq((a as Dict)[k], (b as Dict)[k])) return false;
    }
    return true;
  }
  return typeof a === typeof b && a === b;
}

// =============================================================================
// EPIC CHALLENGE
// =============================================================================

/** evaluate_epic_challenge(player, unit_id, snapshot) -> USE_EPIC_CHALLENGE or {} */
export function evaluateEpicChallenge(c: AiContext, player: number, unitId: string, snapshot: Dict): Dict {
  const units = unitsOfSnap(snapshot);
  const unit = get(units, unitId, {}) as Dict;
  if (isEmpty(unit)) return {};
  const unitName = dn(unit, unitId);
  const playerCp = getPlayerCpFromSnapshot(snapshot, player);
  const cpCost = getStratagemCpCost(c, 'epic_challenge_11e', 1);
  if (playerCp < cpCost) {
    addThinkingStep(c.mem, gdFormat('Epic Challenge for %s: no CP (%d) — declining', [unitName, playerCp]));
    return {};
  }

  const enemies = getEnemyUnits(snapshot, player);
  const engaging = getEngagingEnemyUnits(unit, unitId, enemies);
  let bestCharName = '';
  let bestValue = 0.0;
  let bestDmg = 0.0;
  for (const enemy of engaging) {
    // GODOT DEFECT (copied): _get_engaging_enemy_units returns {enemy_id, enemy_unit}
    // wrappers, so this unit-dict == wrapper-dict lookup never matches and every
    // engaging enemy is skipped (AIDecisionMaker.gd:26773-26779).
    let enemyId = '';
    for (const eid of Object.keys(enemies)) {
      if (variantEq(enemies[eid], enemy)) {
        enemyId = eid;
        break;
      }
    }
    if (enemyId === '') continue;
    const attached = get(get(enemy, 'attachment_data', {}), 'attached_characters', []) as unknown[];
    for (const charId of attached) {
      const charUnit = (typeof charId === 'string' ? get(units, charId, {}) : {}) as Dict;
      if (isEmpty(charUnit) || getAliveModels(charUnit).length === 0) continue;
      const charName = dn(charUnit, charId);
      const expectedDmg = estimateMeleeDamage(damageCtx(c), unit, charUnit, snapshot);
      const charPts = gdFloat(get(metaOf(charUnit), 'points', 0));
      const charHp = estimateUnitRemainingWounds(charUnit);
      const value = (expectedDmg / gdMax(1.0, charHp)) * (1.0 + charPts / 100.0);
      addThinkingStep(c.mem, gdFormat('Epic Challenge check: %s could strike %s directly (~%.1f dmg vs %.0f W, %d pts) — value %.2f', [
        unitName, charName, expectedDmg, charHp, gdInt(charPts), value]));
      if (value > bestValue) {
        bestValue = value;
        bestCharName = charName;
        bestDmg = expectedDmg;
      }
    }
  }

  if (bestValue >= 0.8 && bestDmg >= 2.0) {
    addThinkingStep(c.mem, gdFormat('Using EPIC CHALLENGE: %s targets %s with [PRECISION] melee (value %.2f)', [unitName, bestCharName, bestValue]));
    return {
      type: 'USE_EPIC_CHALLENGE',
      unit_id: unitId,
      cp_cost: cpCost,
      _ai_description: gdFormat('AI uses EPIC CHALLENGE — %s strikes at %s directly', [unitName, bestCharName]),
    };
  }
  if (bestValue > 0.0) {
    addThinkingStep(c.mem, gdFormat('Declining Epic Challenge: best value %.2f below 0.8 (or damage %.1f too low) — not worth %d CP', [bestValue, bestDmg, cpCost]));
  }
  return {};
}

// =============================================================================
// DEFENSIVE REACTIVE STRATAGEMS
// =============================================================================

/**
 * evaluate_reactive_stratagem(defending_player, available_stratagems, target_unit_ids, snapshot):
 * USE_REACTIVE_STRATAGEM or DECLINE_REACTIVE_STRATAGEM. `available_stratagems`
 * rows are {stratagem, eligible_units, window_id?, window_ctx?}.
 */
export function evaluateReactiveStratagem(c: AiContext, defendingPlayer: number, availableStratagems: readonly Dict[], _targetUnitIds: readonly unknown[], snapshot: Dict,
  codexAi: WindowCodexAi = defaultWindowCodexAi()): Dict {
  let bestStratagemId = '';
  let bestTargetUnitId = '';
  let bestScore = 0.0;
  let bestName = '';
  let bestCp = 1;
  const considered: string[] = [];
  const rScored: Dict[] = [];
  const units = unitsOfSnap(snapshot);

  for (const stratEntry of availableStratagems) {
    const strat = get(stratEntry, 'stratagem', {}) as Dict;
    const eligibleUnits = get(stratEntry, 'eligible_units', []) as unknown[];
    const stratId = get(strat, 'id', '');

    for (const unitId of eligibleUnits) {
      const unit = get(units, unitId as string, {}) as Dict;
      if (isEmpty(unit)) continue;

      let score: number;
      const hasWindow = has(stratEntry, 'window_id');
      if (hasWindow && str(stratId).startsWith(SW_ABILITY_PREFIX)) {
        // WP-S4: a Space Wolves ability card folded into the reactive dialog (Storm Caller).
        throw new NotPortedError(U, `SWAbilities11e.ai_score (${str(stratId)} in ${str(get(stratEntry, 'window_id', ''))})`);
      } else if (hasWindow && str(stratId).startsWith(SM_A_ABILITY_PREFIX)) {
        // WP-M4a: a Codex: Space Marines ability card folded into the reactive dialog (Shrouding).
        throw new NotPortedError(U, `SMAbilitiesA.ai_score (${str(stratId)} in ${str(get(stratEntry, 'window_id', ''))})`);
      } else if (hasWindow && codexAi.codexForStrat(strat) !== null) {
        // Window offer folded into the shooting reactive dialog: the codex handler scores it.
        score = gdFloat(codexAi.codexForStrat(strat)!.aiScore(c, strat, defendingPlayer, str(unitId),
          str(get(stratEntry, 'window_id', '')), get(stratEntry, 'window_ctx', {}) as Dict));
      } else {
        score = scoreDefensiveStratagemTarget(unit, strat);
      }
      const uName = dn(unit, unitId);
      considered.push(gdFormat('%s on %s: %.1f', [get(strat, 'name', stratId), uName, score]));
      const rCp = gdInt(get(strat, 'cp_cost', 1));
      rScored.push({
        description: gdFormat('%s on %s', [get(strat, 'name', stratId), uName]), score,
        key: gdFormat('%s|%s', [stratId, unitId]),
        score_breakdown: { stratagem_value: score, cp_cost: rCp, use_threshold: 1.5 * Math.max(1, rCp) },
      });
      if (score > bestScore) {
        bestScore = score;
        bestStratagemId = str(stratId);
        bestTargetUnitId = str(unitId);
        bestName = str(get(strat, 'name', stratId));
        bestCp = gdInt(get(strat, 'cp_cost', 1));
      }
    }
  }

  // 2 CP stratagems need proportionally more value.
  const useThreshold = 1.5 * Math.max(1, bestCp);
  if (rScored.length > 0) {
    const rUse = bestScore >= useThreshold && bestStratagemId !== '' && bestTargetUnitId !== '';
    rScored.push({ description: 'Decline (save the CP)', score: useThreshold, key: 'decline', score_breakdown: { use_threshold: useThreshold } });
    recordChoice(c.mem, 'reactive_stratagem', bestTargetUnitId, 'defensive stratagem', rScored,
      rUse ? `${bestStratagemId}|${bestTargetUnitId}` : 'decline', { phase: 'reactive' });
  }
  if (bestScore >= useThreshold && bestStratagemId !== '' && bestTargetUnitId !== '') {
    const stratTargetUnit = get(units, bestTargetUnitId, {}) as Dict;
    const unitName = dn(stratTargetUnit, bestTargetUnitId);
    const unitPts = gdInt(get(metaOf(stratTargetUnit), 'points', 0));
    for (const s of considered) addThinkingStep(c.mem, `  considered ${s}`);
    addThinkingStep(c.mem, gdFormat('Using %s on %s (%d pts) — protection score %.1f ≥ %.1f for %d CP', [
      bestName, unitName, unitPts, bestScore, useThreshold, bestCp]));
    const stratReason = gdFormat('%s on %s (%dpts, protection score: %.1f)', [bestName, unitName, unitPts, bestScore]);
    return {
      type: 'USE_REACTIVE_STRATAGEM',
      stratagem_id: bestStratagemId,
      target_unit_id: bestTargetUnitId,
      player: defendingPlayer,
      cp_cost: bestCp,
      _ai_description: `AI uses ${stratReason}`,
    };
  }

  if (considered.length === 0) {
    addThinkingStep(c.mem, 'No defensive stratagem applies to the targeted units — declining');
  } else {
    for (const s of considered) addThinkingStep(c.mem, `  considered ${s}`);
    addThinkingStep(c.mem, gdFormat('Declining defensive stratagems: best score %.1f below %.1f — saving CP', [bestScore, useThreshold]));
  }
  return { type: 'DECLINE_REACTIVE_STRATAGEM', player: defendingPlayer, _ai_description: 'AI declines reactive stratagems' };
}

// =============================================================================
// FIRE OVERWATCH
// =============================================================================

/** _count_unit_ranged_shots: alive models x every ranged weapon's (average) attacks. */
export function countUnitRangedShots(unit: Dict): number {
  let total = 0.0;
  const weapons = get(metaOf(unit), 'weapons', []) as Dict[];
  const modelCount = getAliveModels(unit).length;
  for (const w of weapons) {
    if (str(get(w, 'type', '')).toLowerCase() !== 'ranged') continue;
    const attacksStr = str(get(w, 'attacks', '1'));
    let attacks = 0.0;
    if (isValidFloat(attacksStr)) attacks = toFloat(attacksStr);
    else if (isValidInt(attacksStr)) attacks = toFloat(attacksStr);
    else if (attacksStr.toLowerCase().includes('d')) attacks = parseAverageDamage(attacksStr);
    else attacks = 1.0;
    total += attacks * modelCount;
  }
  return total;
}

/** _decline_fire_overwatch(player) */
export function declineFireOverwatch(player: number): Dict {
  return { type: 'DECLINE_FIRE_OVERWATCH', player, _ai_description: 'AI declines Fire Overwatch' };
}

/** evaluate_fire_overwatch(defending_player, eligible_units, enemy_unit_id, snapshot) */
export function evaluateFireOverwatch(c: AiContext, defendingPlayer: number, eligibleUnits: readonly unknown[], enemyUnitId: string, snapshot: Dict): Dict {
  const playerCp = getPlayerCpFromSnapshot(snapshot, defendingPlayer);
  if (playerCp < 2) {
    addThinkingStep(c.mem, gdFormat("Declining Fire Overwatch: only %d CP — snap shots (6s only) aren't worth my last CP", [playerCp]));
    return declineFireOverwatch(defendingPlayer);
  }
  const units = unitsOfSnap(snapshot);
  const enemyUnit = get(units, enemyUnitId, {}) as Dict;
  if (isEmpty(enemyUnit)) return declineFireOverwatch(defendingPlayer);

  const enemyValue = estimateUnitValue(enemyUnit);
  let bestUnitId = '';
  let bestUnitName = '';
  let bestExpectedHits = 0.0;
  const owScored: Dict[] = [];

  for (const entry of eligibleUnits) {
    let unitId = '';
    let unitName = '';
    if (entry !== null && typeof entry === 'object' && !Array.isArray(entry)) {
      unitId = str(get(entry, 'unit_id', ''));
      unitName = str(get(entry, 'unit_name', unitId));
    } else if (typeof entry === 'string') {
      unitId = entry;
      unitName = entry;
    }
    const unit = get(units, unitId, {}) as Dict;
    if (isEmpty(unit)) continue;

    const totalShots = countUnitRangedShots(unit);
    const expectedHits = totalShots / 6.0;
    owScored.push({
      description: `Overwatch with ${unitName}`, score: expectedHits, key: unitId,
      eligible: expectedHits >= 0.5 && enemyValue >= 2.0,
      score_breakdown: { ow_shots: totalShots, ow_expected_hits: expectedHits, ow_target_value: enemyValue },
    });
    if (expectedHits > bestExpectedHits) {
      bestExpectedHits = expectedHits;
      bestUnitId = unitId;
      bestUnitName = unitName;
    }
  }

  const enemyName = dn(enemyUnit, enemyUnitId);
  if (owScored.length > 0) {
    const owUse = bestExpectedHits >= 0.5 && enemyValue >= 2.0 && bestUnitId !== '';
    owScored.push({ description: 'Decline (needs 0.5+ expected hits on a target worth 2+)', score: 0.5, key: 'decline',
      score_breakdown: { ow_hits_bar: 0.5, ow_value_bar: 2.0, ow_target_value: enemyValue } });
    recordChoice(c.mem, 'fire_overwatch', owUse ? bestUnitId : '', `Overwatch at ${enemyName}`, owScored, owUse ? bestUnitId : 'decline', { phase: 'overwatch' });
  }
  if (bestExpectedHits >= 0.5 && enemyValue >= 2.0 && bestUnitId !== '') {
    addThinkingStep(c.mem, gdFormat('Fire Overwatch with %s at %s: %.1f expected hits on snap 6s, target value %.1f — firing', [
      bestUnitName, enemyName, bestExpectedHits, enemyValue]));
    return {
      type: 'USE_FIRE_OVERWATCH',
      unit_id: bestUnitId,
      player: defendingPlayer,
      cp_cost: getStratagemCpCost(c, edition(c) >= 11 ? 'fire_overwatch_11e' : 'fire_overwatch', 1),
      _ai_description: gdFormat('AI fires overwatch with %s at %s (%.1f expected hits)', [bestUnitName, enemyName, bestExpectedHits]),
    };
  }

  if (bestUnitId !== '') {
    if (bestExpectedHits < 0.5) {
      addThinkingStep(c.mem, gdFormat('Declining Fire Overwatch at %s: best shooter %s expects only %.1f snap hits — not worth 1 CP', [
        enemyName, bestUnitName, bestExpectedHits]));
    } else {
      addThinkingStep(c.mem, gdFormat('Declining Fire Overwatch at %s: target value %.1f too low to spend CP on', [enemyName, enemyValue]));
    }
  }
  return declineFireOverwatch(defendingPlayer);
}

// =============================================================================
// TANK SHOCK / CRUSHING IMPACT
// =============================================================================

/** evaluate_tank_shock(player, vehicle_unit_id, snapshot) -> USE_TANK_SHOCK / DECLINE_TANK_SHOCK */
export function evaluateTankShock(c: AiContext, player: number, vehicleUnitId: string, snapshot: Dict): Dict {
  const playerCp = getPlayerCpFromSnapshot(snapshot, player);
  if (playerCp < 1) return { type: 'DECLINE_TANK_SHOCK', _ai_description: 'AI declines Tank Shock (no CP)' };

  const units = unitsOfSnap(snapshot);
  const vehicleUnit = get(units, vehicleUnitId, {}) as Dict;
  if (isEmpty(vehicleUnit)) return { type: 'DECLINE_TANK_SHOCK', _ai_description: 'AI declines Tank Shock (no vehicle data)' };

  const vehicleName = dn(vehicleUnit, vehicleUnitId);
  const toughness = gdInt(get(get(metaOf(vehicleUnit), 'stats', {}), 'toughness', 4));
  const is11e = edition(c) >= 11;
  const stratLabel = is11e ? 'Crushing Impact' : 'Tank Shock';
  const diceCount = is11e ? toughness : Math.min(toughness, 6);
  const expectedMw = minf(diceCount / 3.0, 6.0);
  const expectedSelfMw = is11e ? diceCount / 6.0 : 0.0;

  // StratagemManager.get_tank_shock_eligible_targets(vehicle_unit_id, snapshot)
  const eligibleTargets = tankShockEligibleTargets(snapshot, vehicleUnitId);
  if (eligibleTargets.length === 0) return { type: 'DECLINE_TANK_SHOCK', _ai_description: 'AI declines Tank Shock (no eligible targets)' };

  let bestTargetId = '';
  let bestTargetName = '';
  let bestTargetScore = 0.0;
  for (const targetEntry of eligibleTargets) {
    const targetUnitId = str(get(targetEntry, 'unit_id', ''));
    const targetUnit = get(units, targetUnitId, {}) as Dict;
    if (isEmpty(targetUnit)) continue;
    const targetName = str(get(targetEntry, 'unit_name', targetUnitId));
    const woundsPerModel = getTargetWoundsPerModel(targetUnit);
    const aliveCount = getAliveModels(targetUnit).length;
    let score = expectedMw - expectedSelfMw * 0.5;
    if (woundsPerModel <= 2) score *= 1.5;
    else if (woundsPerModel <= 3) score *= 1.2;
    if (aliveCount <= 3) score *= 1.3;
    const targetValue = estimateUnitValue(targetUnit);
    if (targetValue >= 5.0) score *= 1.2;
    if (score > bestTargetScore) {
      bestTargetScore = score;
      bestTargetId = targetUnitId;
      bestTargetName = targetName;
    }
  }

  if (bestTargetScore >= 1.0 && bestTargetId !== '') {
    if (playerCp <= 1 && bestTargetScore < 2.0) {
      addThinkingStep(c.mem, gdFormat('Holding %s: value %.1f is decent but this is my last CP — keeping it for reactions', [stratLabel, bestTargetScore]));
      return { type: 'DECLINE_TANK_SHOCK', _ai_description: `AI declines ${stratLabel} (saving last CP)` };
    }
    if (expectedSelfMw > 0.0) {
      addThinkingStep(c.mem, gdFormat('%s with %s (T%d, %d dice): ~%.1f MW to %s vs ~%.1f MW to self — worth it', [
        stratLabel, vehicleName, toughness, diceCount, expectedMw, bestTargetName, expectedSelfMw]));
    }
    c.log(gdFormat('AIDecisionMaker: %s — %s (T%d, %dD6) targeting %s (score: %.1f)', [
      stratLabel, vehicleName, toughness, diceCount, bestTargetName, bestTargetScore]));
    return {
      type: 'USE_TANK_SHOCK',
      actor_unit_id: vehicleUnitId,
      cp_cost: getStratagemCpCost(c, 'tank_shock', 1),
      payload: { target_unit_id: bestTargetId },
      _ai_description: gdFormat('AI uses %s with %s on %s (T%d, %.1f expected MW)', [stratLabel, vehicleName, bestTargetName, toughness, expectedMw]),
    };
  }

  addThinkingStep(c.mem, gdFormat('Declining %s with %s: best value %.1f < 1.0 (%.1f MW expected%s)', [
    stratLabel, vehicleName, bestTargetScore, expectedMw, expectedSelfMw > 0.0 ? gdFormat(', %.1f self-MW risk', [expectedSelfMw]) : '']));
  return { type: 'DECLINE_TANK_SHOCK', _ai_description: `AI declines ${stratLabel} (low value)` };
}

// =============================================================================
// COUNTEROFFENSIVE
// =============================================================================

/** _are_units_close(unit_a, unit_b, max_inches): any alive model pair within max_inches (centre to centre). */
export function areUnitsClose(unitA: Dict, unitB: Dict, maxInches: number): boolean {
  const maxDistPx = maxInches * PIXELS_PER_INCH;
  for (const ma of get(unitA, 'models', []) as Dict[]) {
    if (!truthy(get(ma, 'alive', true))) continue;
    const pa = getModelPosition(ma);
    if (pa === null) continue;
    for (const mb of get(unitB, 'models', []) as Dict[]) {
      if (!truthy(get(mb, 'alive', true))) continue;
      const pb = getModelPosition(mb);
      if (pb === null) continue;
      if (dist(pa, pb) <= maxDistPx) return true;
    }
  }
  return false;
}

/**
 * _co_live_fight_sequencer(): FightPhase.sequencer_11e of the current phase
 * instance, or null outside the Fight phase. The engine keeps the sequencer in
 * state.phase_state.fight.sequencer_11e (FightSequencerState).
 */
function coLiveFightSequencer(c: AiContext): FightSequencerState | null {
  const ps = get(c.gameState.state, 'phase_state', {});
  if (!has(ps, 'fight')) return null;
  const seq = get(get(ps, 'fight', {}), 'sequencer_11e', null);
  return seq === null || seq === undefined ? null : (seq as FightSequencerState);
}

/** _co_next_pick_waste_reason(player, candidate_id, board): why a COUNTEROFFENSIVE cannot change who fights next ("" = it can). */
export function coNextPickWasteReason(c: AiContext, player: number, candidateId: string, board: Dict): string {
  const seq = coLiveFightSequencer(c);
  if (seq === null) return '';
  const state = c.gameState.state;
  const env = { ctx: c.engine, state, eng: engagementDeps({ memo: createTargetingMemo(), env: hookEnv(c) }) };
  const attacker = player === 1 ? 2 : 1;
  if (seqSelectableUnits(env, seq, board, attacker, true).length > 0) return '';
  if (seqSelectableUnits(env, seq, board, attacker, false).length === 0) return 'the enemy has no unit left to fight';
  const mine = seqEligibleUnits(env, seq, board, player, false);
  if (mine.length === 1 && str(mine[0]) === candidateId) return 'it is our only unit left to fight and the enemy has no Fights First unit left';
  return '';
}

/** evaluate_counter_offensive(player, eligible_units, snapshot) -> USE_COUNTER_OFFENSIVE / DECLINE_COUNTER_OFFENSIVE */
export function evaluateCounterOffensive(c: AiContext, player: number, eligibleUnits: readonly unknown[], snapshot: Dict): Dict {
  const playerCp = getPlayerCpFromSnapshot(snapshot, player);
  const coCp = getStratagemCpCost(c, edition(c) >= 11 ? 'counteroffensive_11e' : 'counter_offensive', 2);
  if (playerCp < coCp) {
    addThinkingStep(c.mem, gdFormat('Declining Counteroffensive: costs %d CP, I have %d', [coCp, playerCp]));
    return { type: 'DECLINE_COUNTER_OFFENSIVE', player, _ai_description: gdFormat('AI declines Counter-Offensive (insufficient CP: %d)', [playerCp]) };
  }
  if (eligibleUnits.length === 0) {
    return { type: 'DECLINE_COUNTER_OFFENSIVE', player, _ai_description: 'AI declines Counter-Offensive (no eligible units)' };
  }

  const allUnits = unitsOfSnap(snapshot);
  let bestUnitId = '';
  let bestUnitName = '';
  let bestScore = 0.0;
  for (const entry of eligibleUnits) {
    const unitId = str(get(entry, 'unit_id', ''));
    const unitName = str(get(entry, 'unit_name', unitId));
    const unit = get(allUnits, unitId, {}) as Dict;
    if (isEmpty(unit)) continue;

    let score = 0.0;
    const keywords = kwsOf(unit);
    if (!unitHasMeleeWeapons(unit)) score += 0.5;
    else score += 2.0;
    score += estimateUnitValue(unit) * 0.4;
    for (const kw of keywords) {
      const k = str(kw).toUpperCase();
      if (k === 'CHARACTER') score += 2.5;
      else if (k === 'MONSTER') score += 1.5;
      else if (k === 'VEHICLE') score += 1.0;
    }

    const alive = getAliveModels(unit);
    const aliveCount = alive.length;
    const woundsPerModel = gdInt(get(get(metaOf(unit), 'stats', {}), 'wounds', 1));
    if (aliveCount === 1 && woundsPerModel > 1) {
      const currentWounds = gdFloat(get(alive[0], 'wounds', woundsPerModel));
      if (currentWounds <= Math.trunc(woundsPerModel / 2)) score += 2.0; // int division
      else if (currentWounds < woundsPerModel) score += 1.0;
    }
    if (aliveCount >= 5) score += 1.0;
    else if (aliveCount >= 3) score += 0.5;

    let enemyCountInRange = 0;
    for (const otherId of Object.keys(allUnits)) {
      const other = allUnits[otherId] as Dict;
      if (gdInt(get(other, 'owner', 0)) === player) continue;
      if (areUnitsClose(unit, other, 1.5)) enemyCountInRange += 1;
    }
    if (enemyCountInRange >= 2) score += 1.5;

    if (score > bestScore) {
      bestScore = score;
      bestUnitId = unitId;
      bestUnitName = unitName;
    }
  }

  // FIX_CO_NEXT_PICK (11e rules audit CO-01)
  if (bestUnitId !== '' && getParam(c.mem, 'FIX_CO_NEXT_PICK') >= 0.5) {
    const coWaste = coNextPickWasteReason(c, player, bestUnitId, snapshot);
    if (coWaste !== '') {
      if (bestScore !== 0.0) c.log(gdFormat('AIDecisionMaker: [FIX_CO_NEXT_PICK] %s counteroffensive value old=%.2f new=0.00', [bestUnitName, bestScore]));
      addThinkingStep(c.mem, gdFormat('Declining Counteroffensive (%d CP): %s fights next without it — %s', [coCp, bestUnitName, coWaste]));
      return { type: 'DECLINE_COUNTER_OFFENSIVE', player, _ai_description: gdFormat('AI declines Counter-Offensive (%s fights next anyway: %s)', [bestUnitName, coWaste]) };
    }
  }

  if (bestScore >= 3.0 && bestUnitId !== '') {
    if (playerCp <= coCp && bestScore < 5.0) {
      addThinkingStep(c.mem, gdFormat("Counteroffensive on %s scores %.1f — decent, but it's my last %d CP; holding for a bigger moment", [bestUnitName, bestScore, playerCp]));
      c.log(gdFormat('AIDecisionMaker: Counter-Offensive — declining for %s (score: %.1f, saving CP)', [bestUnitName, bestScore]));
      return { type: 'DECLINE_COUNTER_OFFENSIVE', player, _ai_description: gdFormat('AI declines Counter-Offensive (saving CP, score: %.1f)', [bestScore]) };
    }
    addThinkingStep(c.mem, gdFormat('Using COUNTEROFFENSIVE (%d CP): %s fights next before more of it dies (score %.1f)', [coCp, bestUnitName, bestScore]));
    c.log(gdFormat('AIDecisionMaker: Counter-Offensive — %s fights next! (score: %.1f)', [bestUnitName, bestScore]));
    return {
      type: 'USE_COUNTER_OFFENSIVE',
      unit_id: bestUnitId,
      player,
      cp_cost: coCp,
      _ai_description: gdFormat('AI uses Counter-Offensive with %s (score: %.1f)', [bestUnitName, bestScore]),
    };
  }

  if (bestUnitId !== '') {
    addThinkingStep(c.mem, gdFormat('Declining Counteroffensive: best candidate %s scores %.1f < 3.0 — not worth %d CP', [bestUnitName, bestScore, coCp]));
  }
  c.log(gdFormat('AIDecisionMaker: Counter-Offensive — declining (best score: %.1f below threshold)', [bestScore]));
  return { type: 'DECLINE_COUNTER_OFFENSIVE', player, _ai_description: gdFormat('AI declines Counter-Offensive (low value, score: %.1f)', [bestScore]) };
}

// =============================================================================
// HEROIC INTERVENTION
// =============================================================================

/**
 * _charge_roll_needed(edge_in, terrain_pen): the 2D6 a charge needs. 11e: the
 * edge distance itself (within tolerance, ChargeMove11e.WITHIN_TOLERANCE_INCHES);
 * 10e: the gap to engagement range plus terrain.
 */
export function chargeRollNeeded(c: AiContext, edgeIn: number, terrainPen = 0.0): number {
  const move = gdMax(0.0, edgeIn - engagementRangeInches(edition(c))) + terrainPen;
  if (edition(c) >= 11) return gdMax(0.0, gdMax(edgeIn, move) - CHARGE_WITHIN_TOLERANCE_INCHES);
  return move;
}

/** _hi_target_for_unit_11e: LEAP TO DEFEND's closest charged enemy within 12", else INTO THE FRAY's closest within 6"; "" if neither. */
export function hiTargetForUnit11e(unit: Dict, defendingPlayer: number, snapshot: Dict): string {
  let bestLeap = '';
  let bestLeapD = Infinity;
  let bestFray = '';
  let bestFrayD = Infinity;
  const enemies = getEnemyUnits(snapshot, defendingPlayer);
  for (const eid of Object.keys(enemies)) {
    const e = enemies[eid];
    if (getAliveModels(e).length === 0) continue;
    const d = gdFloat(getClosestModelDistanceInches(unit, e));
    if (truthy(get(get(e, 'flags', {}), 'charged_this_turn', false)) && d <= 12.0 && d < bestLeapD) {
      bestLeapD = d;
      bestLeap = eid;
    }
    if (d <= 6.0 && d < bestFrayD) {
      bestFrayD = d;
      bestFray = eid;
    }
  }
  return bestLeap !== '' ? bestLeap : bestFray;
}

/** _hi_enemy_value_mult */
export function hiEnemyValueMult(enemyValue: number): number {
  if (enemyValue >= 5.0) return 1.3;
  else if (enemyValue <= 2.0) return 0.7;
  return 1.0;
}

export interface HiModeOdds { mode: string; ev: number; p: number; target_id: string; target_name: string; dist: number }

/** _hi_mode_odds_11e(unit, defending_player, snapshot, base) (FIX_HI_CHARGE_ODDS) */
export function hiModeOdds11e(c: AiContext, unit: Dict, defendingPlayer: number, snapshot: Dict, base: number): HiModeOdds {
  let leapId = '';
  let leapD = Infinity;
  let frayId = '';
  let frayD = Infinity;
  const enemies = getEnemyUnits(snapshot, defendingPlayer);
  for (const eid of Object.keys(enemies)) {
    const e = enemies[eid];
    if (getAliveModels(e).length === 0) continue;
    const d = gdFloat(getClosestModelDistanceInches(unit, e));
    if (truthy(get(get(e, 'flags', {}), 'charged_this_turn', false)) && d <= 12.0 && d < leapD) {
      leapD = d;
      leapId = eid;
    }
    if (d <= 6.0 && d < frayD) {
      frayD = d;
      frayId = eid;
    }
  }
  const units = unitsOfSnap(snapshot);
  let out: HiModeOdds = { mode: '', ev: 0.0, p: 0.0, target_id: '', target_name: 'no enemy in reach', dist: Infinity };
  if (leapId !== '') {
    const pLeap = chargeSuccessProbability(chargeRollNeeded(c, leapD));
    out = { mode: 'leap_to_defend', p: pLeap, target_id: leapId, dist: leapD, target_name: out.target_name,
      ev: base * hiEnemyValueMult(estimateUnitValue(get(units, leapId, {}) as Dict)) * pLeap };
  }
  if (frayId !== '') {
    const frayNeed = chargeRollNeeded(c, frayD);
    const pFray = Math.ceil(frayNeed) <= 6 ? chargeSuccessProbability(frayNeed) : 0.0; // roll capped at 6
    const evFray = base * hiEnemyValueMult(estimateUnitValue(get(units, frayId, {}) as Dict)) * pFray;
    if (out.mode === '' || evFray > out.ev) out = { mode: 'into_the_fray', p: pFray, target_id: frayId, dist: frayD, ev: evFray, target_name: out.target_name };
  }
  // Godot rebuilds the dict without target_name on each mode; it is set below when a target exists.
  if (out.target_id !== '') out.target_name = dn(get(units, out.target_id, {}), out.target_id);
  return out;
}

/** evaluate_heroic_intervention(defending_player, charging_unit_id, snapshot) -> USE_HEROIC_INTERVENTION / DECLINE_HEROIC_INTERVENTION */
export function evaluateHeroicIntervention(c: AiContext, defendingPlayer: number, chargingUnitId: string, snapshot: Dict): Dict {
  const playerCp = getPlayerCpFromSnapshot(snapshot, defendingPlayer);
  const hiCp = getStratagemCpCost(c, edition(c) >= 11 ? 'heroic_intervention_11e' : 'heroic_intervention', 1);
  if (playerCp < hiCp) {
    addThinkingStep(c.mem, gdFormat('Declining Heroic Intervention: %d CP available, costs %d', [playerCp, hiCp]));
    return { type: 'DECLINE_HEROIC_INTERVENTION', player: defendingPlayer, _ai_description: 'AI declines Heroic Intervention (insufficient CP)' };
  }

  // 11e (15.11): StratagemManager.get_heroic_intervention_eligible_units_11e(player) on the live state;
  // 10e: get_heroic_intervention_eligible_units(player, charging_unit_id, snapshot).
  const eligibleUnits: Dict[] = edition(c) >= 11
    ? heroicInterventionEligibleUnits11e(c.engine, c.gameState.state, defendingPlayer)
    : heroicInterventionEligibleUnits(c.engine, snapshot, defendingPlayer, chargingUnitId);
  if (eligibleUnits.length === 0) {
    return { type: 'DECLINE_HEROIC_INTERVENTION', player: defendingPlayer, _ai_description: 'AI declines Heroic Intervention (no eligible units)' };
  }

  const units = unitsOfSnap(snapshot);
  const chargingUnit = get(units, chargingUnitId, {}) as Dict;
  let chargingValue = estimateUnitValue(chargingUnit);

  let bestUnitId = '';
  let bestUnitName = '';
  let bestScore = 0.0;
  const hiScored: Dict[] = [];
  const hiOddsFix = edition(c) >= 11 && getParam(c.mem, 'FIX_HI_CHARGE_ODDS') >= 0.5;
  let bestMode = '';

  for (const entry of eligibleUnits) {
    const unitId = str(get(entry, 'unit_id', ''));
    const unitName = str(get(entry, 'unit_name', unitId));
    const unit = get(units, unitId, {}) as Dict;
    if (isEmpty(unit)) continue;

    let score = 0.0;
    const keywords = kwsOf(unit);
    if (!unitHasMeleeWeapons(unit)) {
      hiScored.push({ description: `${unitName} counter-charges (not considered: no melee weapons)`, score: 0.0, key: unitId, eligible: false, score_breakdown: {} });
      continue;
    }
    const hiTerms: Dict = {};
    const unitValue = estimateUnitValue(unit);
    score += tAdd(hiTerms, 'hi_unit_value', unitValue * 0.5);
    for (const kw of keywords) {
      const k = str(kw).toUpperCase();
      if (k === 'CHARACTER') score += tAdd(hiTerms, 'hi_character', 2.0);
      else if (k === 'MONSTER') score += tAdd(hiTerms, 'hi_monster', 1.0);
    }
    const hiBase = score;

    let hiTargetId = chargingUnitId;
    if (chargingUnitId === '') {
      hiTargetId = hiTargetForUnit11e(unit, defendingPlayer, snapshot);
      chargingValue = hiTargetId !== '' ? estimateUnitValue(get(units, hiTargetId, {}) as Dict) : 0.0;
    }
    if (chargingValue >= 5.0) score = tMul(hiTerms, 'hi_enemy_value', score, 1.3);
    else if (chargingValue <= 2.0) score = tMul(hiTerms, 'hi_enemy_value', score, 0.7);
    const hiBd: Dict = { ...hiTerms };
    hiBd.hi_charger_value = chargingValue;
    const hiTargetName = hiTargetId !== '' ? dn(get(units, hiTargetId, {}), hiTargetId) : 'no enemy in reach';
    let hiDesc = `${unitName} counter-charges ${hiTargetName}`;
    let candMode = '';
    if (hiOddsFix) {
      const hiOdds = hiModeOdds11e(c, unit, defendingPlayer, snapshot, hiBase);
      candMode = hiOdds.mode;
      const hiEv = hiOdds.ev;
      if (hiEv !== score) c.log(gdFormat('AIDecisionMaker: [FIX_HI_CHARGE_ODDS] %s heroic intervention value old=%.2f new=%.2f', [unitName, score, hiEv]));
      tAdd(hiBd, 'hi_charge_odds', hiEv - score);
      hiBd.hi_charge_probability = hiOdds.p;
      if (candMode !== '') hiDesc = gdFormat('%s counter-charges %s (%s, %.0f%% to reach it)', [unitName, hiOdds.target_name, candMode, hiOdds.p * 100.0]);
      score = hiEv;
    }
    hiScored.push({ description: hiDesc, score, key: unitId, score_breakdown: hiBd });

    if (score > bestScore) {
      bestScore = score;
      bestUnitId = unitId;
      bestUnitName = unitName;
      bestMode = candMode;
    }
  }

  const hiBar = playerCp <= hiCp ? 4.0 : 2.0;
  if (hiScored.length > 0) {
    const hiUse = bestUnitId !== '' && bestScore >= 2.0 && !(playerCp <= hiCp && bestScore < 4.0);
    hiScored.push({ description: 'Decline (save the CP)' + (playerCp <= hiCp ? ' — it would be the last CP' : ''),
      score: hiBar, key: 'decline', score_breakdown: { use_threshold: hiBar, cp_available: playerCp } });
    recordChoice(c.mem, 'heroic_intervention', hiUse ? bestUnitId : '', 'Heroic Intervention', hiScored, hiUse ? bestUnitId : 'decline', { phase: 'charge' });
  }

  if (bestScore >= 2.0 && bestUnitId !== '') {
    if (playerCp <= hiCp && bestScore < 4.0) {
      addThinkingStep(c.mem, gdFormat("Holding Heroic Intervention: %s scores %.1f but it's my last CP — keeping it", [bestUnitName, bestScore]));
      return { type: 'DECLINE_HEROIC_INTERVENTION', player: defendingPlayer, _ai_description: 'AI declines Heroic Intervention (saving CP)' };
    }
    const hiAction: Dict = {
      type: 'USE_HEROIC_INTERVENTION',
      player: defendingPlayer,
      unit_id: bestUnitId,
      cp_cost: hiCp,
      _ai_description: gdFormat('AI uses Heroic Intervention with %s (score: %.1f)', [bestUnitName, bestScore]),
    };
    if (edition(c) >= 11) {
      const bestUnit = get(units, bestUnitId, {}) as Dict;
      const enemiesHi = getEnemyUnits(snapshot, defendingPlayer);
      let chargedClose = false;
      let anyClose = false;
      for (const eid of Object.keys(enemiesHi)) {
        const e = enemiesHi[eid];
        if (getAliveModels(e).length === 0) continue;
        const d = getClosestModelDistanceInches(bestUnit, e);
        if (d <= 6.0) anyClose = true;
        if (truthy(get(get(e, 'flags', {}), 'charged_this_turn', false)) && d <= 12.0) chargedClose = true;
      }
      let hiMode = chargedClose ? 'leap_to_defend' : anyClose ? 'into_the_fray' : 'leap_to_defend';
      if (hiOddsFix && bestMode !== '' && bestMode !== hiMode) {
        c.log(`AIDecisionMaker: [FIX_HI_CHARGE_ODDS] ${bestUnitName} heroic intervention mode old=${hiMode} new=${bestMode}`);
        hiMode = bestMode;
      }
      hiAction.mode = hiMode;
      addThinkingStep(c.mem, gdFormat('Heroic Intervention with %s: mode %s (%s)', [
        bestUnitName, hiMode, hiMode === 'leap_to_defend' ? 'a charger is within 12"' : 'enemy within 6", roll capped at 6']));
    } else {
      addThinkingStep(c.mem, gdFormat('Heroic Intervention: %s counter-charges (score %.1f)', [bestUnitName, bestScore]));
    }
    c.log(gdFormat('AIDecisionMaker: Heroic Intervention — %s counter-charges (score: %.1f)', [bestUnitName, bestScore]));
    return hiAction;
  }

  if (bestUnitId !== '') {
    addThinkingStep(c.mem, gdFormat('Declining Heroic Intervention: best counter-charger %s scores %.1f < 2.0', [bestUnitName, bestScore]));
  }
  return { type: 'DECLINE_HEROIC_INTERVENTION', player: defendingPlayer, _ai_description: 'AI declines Heroic Intervention (low value)' };
}

// =============================================================================
// COMMAND RE-ROLL
// =============================================================================

/** evaluate_command_reroll_charge(player, rolled_distance, required_distance, snapshot) */
export function evaluateCommandRerollCharge(c: AiContext, player: number, rolledDistance: number, requiredDistance: number, snapshot: Dict): boolean {
  if (rolledDistance >= requiredDistance) {
    addThinkingStep(c.mem, gdFormat('Charge roll %d already reaches the %d" needed — no re-roll', [rolledDistance, requiredDistance]));
    return false;
  }
  const rerollChance = chargeSuccessProbability(requiredDistance) * 100.0;
  if (requiredDistance > 10) {
    addThinkingStep(c.mem, gdFormat('Failed charge (%d vs %d") — re-roll only succeeds %.0f%% of the time; keeping the CP', [rolledDistance, requiredDistance, rerollChance]));
    return false;
  }
  const gap = requiredDistance - rolledDistance;
  if (gap <= 2 && requiredDistance <= 9) {
    addThinkingStep(c.mem, gdFormat('Command Re-roll on the charge: rolled %d, need %d — %.0f%% to make it on the re-roll', [rolledDistance, requiredDistance, rerollChance]));
    return true;
  }
  if (rolledDistance <= 4 && requiredDistance <= 9) {
    addThinkingStep(c.mem, gdFormat('Command Re-roll on the charge: %d was a bad roll and %d" is makeable (%.0f%%)', [rolledDistance, requiredDistance, rerollChance]));
    return true;
  }
  const playerCp = getPlayerCpFromSnapshot(snapshot, player);
  if (playerCp >= 3 && requiredDistance <= 9) {
    addThinkingStep(c.mem, gdFormat('Command Re-roll on the charge: %d CP banked, %.0f%% odds — taking the shot', [playerCp, rerollChance]));
    return true;
  }
  addThinkingStep(c.mem, gdFormat('Letting the failed charge stand (rolled %d vs %d"): odds %.0f%% and only %d CP left', [rolledDistance, requiredDistance, rerollChance, playerCp]));
  return false;
}

/** evaluate_command_reroll_battleshock(player, roll, leadership, snapshot) */
export function evaluateCommandRerollBattleshock(c: AiContext, _player: number, roll: number, leadership: number, _snapshot: Dict): boolean {
  void _snapshot;
  if (roll >= leadership) return false;
  const passChance = chargeSuccessProbability(leadership);
  if (passChance >= 0.4) {
    addThinkingStep(c.mem, gdFormat('Command Re-roll on battle-shock: failed %d vs Ld %d — re-roll passes %.0f%% of the time', [roll, leadership, passChance * 100.0]));
    return true;
  }
  addThinkingStep(c.mem, gdFormat('Accepting the failed battle-shock (%d vs Ld %d): a re-roll only passes %.0f%% — saving the CP', [roll, leadership, passChance * 100.0]));
  return false;
}

/** evaluate_command_reroll_advance(player, advance_roll, snapshot) */
export function evaluateCommandRerollAdvance(c: AiContext, player: number, advanceRoll: number, snapshot: Dict): boolean {
  if (advanceRoll <= 1) {
    addThinkingStep(c.mem, 'Command Re-roll on the advance: a 1 is the floor — re-rolling can only help');
    return true;
  }
  if (advanceRoll <= 2) {
    const playerCp = getPlayerCpFromSnapshot(snapshot, player);
    if (playerCp >= 3) {
      addThinkingStep(c.mem, gdFormat('Command Re-roll on the advance: rolled %d with %d CP banked — trying for more', [advanceRoll, playerCp]));
      return true;
    }
  }
  if (advanceRoll <= 2) addThinkingStep(c.mem, gdFormat('Keeping the advance roll of %d — not worth CP for ~1" expected gain', [advanceRoll]));
  return false;
}

/** OrkArmyRules11e.ai_take_free_advance_reroll(roll_total): re-roll a 1-3 (expected value 3.5). */
export function aiTakeFreeAdvanceReroll(total: number): boolean {
  return total <= 3;
}

// =============================================================================
// RESERVES HELPERS (rapid ingress)
// =============================================================================

/** _get_alive_models_with_positions */
export function getAliveModelsWithPositions(unit: Dict): Dict[] {
  const out: Dict[] = [];
  for (const m of get(unit, 'models', []) as Dict[]) {
    const p = get(m, 'position', null);
    if (truthy(get(m, 'alive', true)) && p !== null && p !== undefined) out.push(m);
  }
  return out;
}

/** _initial_objective_oc_needs(obj_evaluations, friendly_units): COORD-5 need ledger, objective_id -> OC still needed. */
export function initialObjectiveOcNeeds(c: AiContext, objEvaluations: readonly Dict[], friendlyUnits: Dict): Map<string, number> {
  const out = new Map<string, number>();
  const projectedNeedCap = gdInt(gdRound(getParamInt(c.mem, 'PROJECTED_NEED_CAP') * armyPerModelOcScale(c, friendlyUnits)));
  for (const ev of objEvaluations) {
    const objId = str(get(ev, 'id', ''));
    const st = str(get(ev, 'state', ''));
    const enemyOc = gdInt(get(ev, 'enemy_oc', 0));
    const friendlyOc = gdInt(get(ev, 'friendly_oc', 0));
    let baseNeed = 0;
    if (st === 'held_safe') baseNeed = 0;
    else if (st === 'held_threatened') {
      baseNeed = Math.max(0, enemyOc - friendlyOc + 1);
      if (getParam(c.mem, 'PLAN_HELD_THREAT_SURPLUS', 1.0) < 0.5) baseNeed = Math.max(1, enemyOc);
    } else {
      baseNeed = Math.max(1, gdInt(get(ev, 'oc_needed', 0)));
    }
    let projectedExtra = 0;
    const projected = gdInt(get(ev, 'projected_enemy_oc', 0));
    if (projected > 0 && st !== 'held_safe') {
      const projectedNeed = projected - friendlyOc + 1;
      projectedExtra = clamp(projectedNeed - baseNeed, 0, projectedNeedCap); // clampi
      if (projectedExtra > 0) {
        const names = (get(ev, 'projected_names', []) as unknown[]).slice(0, 3).map((n) => str(n));
        c.log(gdFormat('AIDecisionMaker: [COORD-5] %s: need %d -> %d (enemy can bring ~%d OC next move: %s)', [
          objId, baseNeed, baseNeed + projectedExtra, projected, names.join(', ')]));
      }
    }
    out.set(objId, baseNeed + projectedExtra);
  }
  return out;
}

/** _score_reserves_deployment: how urgently a reserve unit should arrive (higher = sooner). `terms` gets the additive decomposition. */
export function scoreReservesDeployment(c: AiContext, unit: Dict, _unitId: string, reserveType: string, objectives: readonly V[], enemies: Dict,
  snapshot: Dict, player: number, battleRound: number, terms: Dict = {}): number {
  const m = c.mem;
  let score = 0.0;
  const points = gdInt(get(metaOf(unit), 'points', 0));
  const hasRanged = unitHasRangedWeapons(unit);
  const hasMelee = unitHasMeleeWeapons(unit);
  score += tAdd(terms, 'arrive_points', points / getParam(m, 'RESERVE_DEPLOY_POINTS_DIVISOR'));
  if (reserveType === 'deep_strike') score += tAdd(terms, 'arrive_deep_strike', getParam(m, 'RESERVE_DEPLOY_DEEP_STRIKE'));
  if (hasMelee) score += tAdd(terms, 'arrive_melee', getParam(m, 'RESERVE_DEPLOY_MELEE'));
  if (hasRanged) score += tAdd(terms, 'arrive_ranged', getParam(m, 'RESERVE_DEPLOY_SHORT_RANGE'));
  if (battleRound >= 4) score += tAdd(terms, 'arrive_round_urgency', getParam(m, 'RESERVE_DEPLOY_ROUND_5'));
  else if (battleRound >= 3) score += tAdd(terms, 'arrive_round_urgency', getParam(m, 'RESERVE_DEPLOY_ROUND_4'));

  const friendlyUnits = getUnitsForPlayer(snapshot, player);
  const objEvaluations = evaluateAllObjectives(c, snapshot, objectives, player, enemies, friendlyUnits, battleRound);
  const arriveOcFactor = clamp(unitAliveOc(c, unit) / 6.0, 0.5, 2.0);
  const dsClearPx = 9.0 * PIXELS_PER_INCH - OBJECTIVE_CONTROL_RANGE_PX;
  let bestArrive = 0.0;
  for (const ev of objEvaluations) {
    const objState = str(get(ev, 'state', ''));
    let base = 0.0;
    if (objState === 'contested' || objState === 'enemy_weak' || objState === 'held_threatened') base = getParam(m, 'RESERVE_DEPLOY_CONTESTED_OBJ');
    else if (objState === 'uncontrolled') base = getParam(m, 'RESERVE_DEPLOY_OPEN_OBJ');
    else continue;
    if (reserveType === 'deep_strike') {
      let nearestEnemy = Infinity;
      for (const eUid of Object.keys(enemies)) {
        for (const em of getAliveModelsWithPositions(enemies[eUid] as Dict)) nearestEnemy = minf(nearestEnemy, dist(getModelPosition(em)!, ev.position));
      }
      if (nearestEnemy <= dsClearPx) continue;
    }
    const v = base * arriveOcFactor + gdFloat(get(ev, 'vp_value', 0.0)) * getParam(m, 'WEIGHT_VP_PER_POINT');
    bestArrive = maxf(bestArrive, v);
  }
  if (bestArrive > 0.0) score += tAdd(terms, 'arrive_objectives', bestArrive);
  return score;
}

export interface EnemyModelPos { position: V; base_mm: unknown; unit_name?: string }

const onBoard = (u: Dict): boolean => {
  const s = get(u, 'status', 0);
  return s === UnitStatus.DEPLOYED || s === UnitStatus.MOVED;
};

/** _get_enemy_model_positions_from_snapshot(snapshot, player): [{position, base_mm}] of DEPLOYED / MOVED enemy models. */
export function getEnemyModelPositionsFromSnapshot(snapshot: Dict, player: number): EnemyModelPos[] {
  const out: EnemyModelPos[] = [];
  const units = unitsOfSnap(snapshot);
  for (const unitId of Object.keys(units)) {
    const unit = units[unitId] as Dict;
    if (get(unit, 'owner', 0) === player) continue;
    if (!onBoard(unit)) continue;
    for (const model of get(unit, 'models', []) as Dict[]) {
      if (!truthy(get(model, 'alive', true))) continue;
      const pos = posOf(get(model, 'position', null));
      if (pos === null) continue;
      out.push({ position: pos, base_mm: get(model, 'base_mm', 32) });
    }
  }
  return out;
}

/** CustodesEnhancements.enh_key(name) */
function custodesEnhKey(name: string): string {
  let k = stripEdges(name.replaceAll('’', "'").replaceAll('‘', "'")).toLowerCase();
  for (const suffix of [' (one per army)', ' (upgrade)']) {
    if (k.endsWith(suffix)) k = stripEdges(k.slice(0, k.length - suffix.length));
  }
  return k;
}

/** CustodesEnhancements.unit_enhancements(u) */
function custodesUnitEnhancements(u: Dict): string[] {
  const out: string[] = [];
  for (const e of get(metaOf(u), 'enhancements', []) as unknown[]) {
    let n = '';
    if (typeof e === 'string') n = e;
    else if (e !== null && typeof e === 'object' && !Array.isArray(e)) n = str(get(e, 'name', ''));
    if (n !== '') out.push(custodesEnhKey(n));
  }
  return out;
}

/** CustodesEnhancements.key_in_group(u, key) = group_has(u, key, {}): a component of u's Attached unit (live state) carries it. */
export function custodesKeyInGroup(c: AiContext, u: Dict, key: string): boolean {
  if (!(edition(c) >= 11) || isEmpty(u)) return false;
  const uid = str(get(u, 'id', ''));
  let group: Dict[] = [u];
  if (uid !== '') {
    const units = get(c.gameState.state, 'units', {}) as Dict;
    group = [];
    for (const gid of attachedGroupIds(c.gameState.state, uid)) {
      const gu = str(gid) === uid ? u : (get(units, str(gid), {}) as Dict);
      if (!isEmpty(gu)) group.push(gu);
    }
    if (group.length === 0) group.push(u);
  }
  for (const gu of group) if (custodesUnitEnhancements(gu).includes(key)) return true;
  return false;
}

/** _get_omni_scrambler_positions_from_snapshot(snapshot, deploying_player): enemy Omni-scrambler (and 11e Arae-Shrike) model positions. */
export function getOmniScramblerPositionsFromSnapshot(c: AiContext, snapshot: Dict, deployingPlayer: number): EnemyModelPos[] {
  const out: EnemyModelPos[] = [];
  const units = unitsOfSnap(snapshot);
  for (const unitId of Object.keys(units)) {
    const unit = units[unitId] as Dict;
    if (get(unit, 'owner', 0) === deployingPlayer) continue;
    if (!onBoard(unit)) continue;
    let hasOmni = false;
    for (const ability of get(metaOf(unit), 'abilities', []) as unknown[]) {
      let aname: unknown = '';
      if (typeof ability === 'string') aname = ability;
      else if (ability !== null && typeof ability === 'object' && !Array.isArray(ability)) aname = get(ability, 'name', '');
      if (aname === 'Omni-scramblers') {
        hasOmni = true;
        break;
      }
    }
    // WP-M4a: the 10e Omni-scramblers 12" denial is retired for Codex: Space Marines (11e) armies.
    if (hasOmni && c.engine.codex.any('omni_scramblers_denial_retired', hookEnv(c), unit)) hasOmni = false;
    // Codex: Adeptus Custodes (11e) Arae-Shrike: the same 12" ingress denial ring (WP-C46).
    if (!hasOmni && edition(c) >= 11 && custodesKeyInGroup(c, unit, ARAE_SHRIKE)) hasOmni = true;
    if (!hasOmni) continue;
    const unitName = dn(unit, unitId);
    for (const model of get(unit, 'models', []) as Dict[]) {
      if (!truthy(get(model, 'alive', true))) continue;
      const mpos = posOf(get(model, 'position', null));
      if (mpos === null) continue;
      out.push({ position: mpos, base_mm: get(model, 'base_mm', 32), unit_name: unitName });
    }
  }
  return out;
}

/** _is_candidate_position_valid */
function isCandidatePositionValid(pos: V, enemyModelPositions: readonly EnemyModelPos[], minEnemyDistPx: number, opponentZonePoly: readonly V[],
  omniScramblerPositions: readonly EnemyModelPos[] = []): boolean {
  if (pos.x < BASE_MARGIN_PX || pos.x > BOARD_WIDTH_PX - BASE_MARGIN_PX) return false;
  if (pos.y < BASE_MARGIN_PX || pos.y > BOARD_HEIGHT_PX - BASE_MARGIN_PX) return false;
  for (const enemy of enemyModelPositions) if (dist(pos, enemy.position) < minEnemyDistPx) return false;
  if (opponentZonePoly.length > 0 && isPointInPolygonPx(pos, opponentZonePoly)) return false;
  const omniDenyDistPx = 12.0 * PIXELS_PER_INCH + 25.0;
  for (const omni of omniScramblerPositions) if (dist(pos, omni.position) < omniDenyDistPx) return false;
  return true;
}

/** _score_and_sort_reinforcement_candidates: best first (StableSort). */
function scoreAndSortReinforcementCandidates(c: AiContext, candidates: readonly V[], objectives: readonly V[], enemies: Dict): V[] {
  const m = c.mem;
  const scored: Array<{ pos: V; score: number }> = [];
  for (const pos of candidates) {
    let score = 0.0;
    let minObjDist = Infinity;
    for (const objPos of objectives) {
      const d = dist(pos, objPos);
      if (d < minObjDist) minObjDist = d;
    }
    if (minObjDist < Infinity) {
      const distInches = minObjDist / PIXELS_PER_INCH;
      if (distInches <= 6.0) score += getParam(m, 'REINFORCE_OBJ_NEAR_BASE') - distInches;
      else score += gdMax(0.0, getParam(m, 'REINFORCE_OBJ_FAR_BASE') - distInches * 0.3);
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
      if (enemyInches >= 10.0 && enemyInches <= 15.0) score += getParam(m, 'REINFORCE_CHARGE_RANGE');
      else if (enemyInches >= 9.0 && enemyInches < 10.0) score += getParam(m, 'REINFORCE_NEAR_CHARGE_RANGE');
    }
    scored.push({ pos, score });
  }
  stableSort(scored, (a, b) => a.score > b.score);
  return scored.map((s) => s.pos);
}

/** The opponent's deployment-zone polygon in px (zone.poly / zone.vertices, inch {x, y} points). */
function opponentZonePolyPx(snapshot: Dict, player: number): V[] {
  const out: V[] = [];
  const opponent = 3 - player;
  for (const zone of get(get(snapshot, 'board', {}), 'deployment_zones', []) as Dict[]) {
    if (get(zone, 'player', 0) !== opponent) continue;
    for (const v of get(zone, 'poly', get(zone, 'vertices', [])) as unknown[]) {
      if (v !== null && typeof v === 'object' && !Array.isArray(v) && has(v, 'x') && has(v, 'y')) {
        out.push(vec(gdFloat(get(v, 'x', 0)) * PIXELS_PER_INCH, gdFloat(get(v, 'y', 0)) * PIXELS_PER_INCH));
      }
    }
  }
  return out;
}

/** _generate_strategic_reserves_candidates: 3" in from each board edge every 4". */
function generateStrategicReservesCandidates(c: AiContext, snapshot: Dict, player: number, objectives: readonly V[], enemies: Dict,
  enemyModelPositions: readonly EnemyModelPos[], minEnemyDistPx: number, battleRound: number, omni: readonly EnemyModelPos[] = []): V[] {
  let candidates: V[] = [];
  const edgeMarginPx = 3.0 * PIXELS_PER_INCH;
  const stepPx = 4.0 * PIXELS_PER_INCH;
  const opponentZonePoly = battleRound === 2 ? opponentZonePolyPx(snapshot, player) : [];
  const tryPos = (x: number, y: number): void => {
    const pos = vec(x, y);
    if (isCandidatePositionValid(pos, enemyModelPositions, minEnemyDistPx, opponentZonePoly, omni)) candidates.push(pos);
  };
  for (let y = edgeMarginPx; y < BOARD_HEIGHT_PX - edgeMarginPx; y += stepPx) tryPos(edgeMarginPx, y);
  for (let y = edgeMarginPx; y < BOARD_HEIGHT_PX - edgeMarginPx; y += stepPx) tryPos(BOARD_WIDTH_PX - edgeMarginPx, y);
  for (let x = edgeMarginPx; x < BOARD_WIDTH_PX - edgeMarginPx; x += stepPx) tryPos(x, edgeMarginPx);
  for (let x = edgeMarginPx; x < BOARD_WIDTH_PX - edgeMarginPx; x += stepPx) tryPos(x, BOARD_HEIGHT_PX - edgeMarginPx);
  candidates = scoreAndSortReinforcementCandidates(c, candidates, objectives, enemies);
  c.log(`AIDecisionMaker: [RESERVES] Found ${candidates.length} valid strategic reserves positions`);
  return candidates;
}

/** _generate_deep_strike_candidates: rings at 10/12/15" around each objective, then a 4" grid. */
function generateDeepStrikeCandidates(c: AiContext, _snapshot: Dict, _player: number, objectives: readonly V[], enemies: Dict,
  enemyModelPositions: readonly EnemyModelPos[], minEnemyDistPx: number, omni: readonly EnemyModelPos[] = []): V[] {
  let candidates: V[] = [];
  const stepPx = 4.0 * PIXELS_PER_INCH;
  for (const objPos of objectives) {
    for (const distInches of [10.0, 12.0, 15.0]) {
      const distPx = distInches * PIXELS_PER_INCH;
      for (let angleDeg = 0; angleDeg < 360; angleDeg += 30) {
        const angleRad = angleDeg * (Math.PI / 180.0);
        let pos = add(objPos, mulS(vec(Math.cos(angleRad), Math.sin(angleRad)), distPx));
        pos = vec(clamp(pos.x, BASE_MARGIN_PX, BOARD_WIDTH_PX - BASE_MARGIN_PX), pos.y);
        pos = vec(pos.x, clamp(pos.y, BASE_MARGIN_PX, BOARD_HEIGHT_PX - BASE_MARGIN_PX));
        if (isCandidatePositionValid(pos, enemyModelPositions, minEnemyDistPx, [], omni)) candidates.push(pos);
      }
    }
  }
  for (let x = BASE_MARGIN_PX + stepPx; x < BOARD_WIDTH_PX - BASE_MARGIN_PX; x += stepPx) {
    for (let y = BASE_MARGIN_PX + stepPx; y < BOARD_HEIGHT_PX - BASE_MARGIN_PX; y += stepPx) {
      const pos = vec(x, y);
      if (isCandidatePositionValid(pos, enemyModelPositions, minEnemyDistPx, [], omni)) candidates.push(pos);
    }
  }
  candidates = scoreAndSortReinforcementCandidates(c, candidates, objectives, enemies);
  c.log(`AIDecisionMaker: [RESERVES] Found ${candidates.length} valid deep strike positions`);
  return candidates;
}

/** _held_dup_landing_objectives (FIX-HELD-DUP): the objectives that still need OC; every objective when none does. */
function heldDupLandingObjectives(c: AiContext, snapshot: Dict, objectives: readonly V[], player: number, enemies: Dict, battleRound: number): V[] {
  const friendlyUnits = getUnitsForPlayer(snapshot, player);
  const evals = evaluateAllObjectives(c, snapshot, objectives, player, enemies, friendlyUnits, battleRound);
  const needs = initialObjectiveOcNeeds(c, evals, friendlyUnits);
  const landing: V[] = [];
  const skipped: string[] = [];
  for (const ev of evals) {
    if (gdInt(needs.has(ev.id) ? needs.get(ev.id)! : 0) > 0) landing.push(ev.position);
    else skipped.push(gdFormat('%s (%s, OC %d)', [ev.id, ev.state, gdInt(ev.friendly_oc)]));
  }
  if (landing.length === 0) {
    c.log('AIDecisionMaker: [HELD-DUP] no objective needs more OC — reserve spots rank by every objective');
    return objectives.slice();
  }
  if (skipped.length > 0) c.log(`AIDecisionMaker: [HELD-DUP] reserve spots skip objectives that need no more OC: ${skipped.join(', ')}`);
  return landing;
}

/** _compute_reinforcement_positions: candidate centroids, best first. */
export function computeReinforcementPositions(c: AiContext, unit: Dict, _unitId: string, reserveType: string, snapshot: Dict, player: number,
  objectivesIn: readonly V[], enemies: Dict, enemyModelPositions: readonly EnemyModelPos[], battleRound: number): V[] {
  const firstModel = (get(unit, 'models', [{}]) as Dict[])[0];
  const baseMm = gdFloat(get(firstModel, 'base_mm', 32));
  const baseRadiusPx = (baseMm / 2.0) * (PIXELS_PER_INCH / 25.4);
  const minEnemyDistPx = 9.0 * PIXELS_PER_INCH + baseRadiusPx + 25.0;
  const omni = getOmniScramblerPositionsFromSnapshot(c, snapshot, player);
  if (omni.length > 0) c.log(`AIDecisionMaker: [RESERVES] ${omni.length} Omni-scrambler models creating 12" deep strike denial zones`);
  let objectives: readonly V[] = objectivesIn;
  if (getParam(c.mem, 'FIX_HELD_DUP') >= 0.5) objectives = heldDupLandingObjectives(c, snapshot, objectives, player, enemies, battleRound);
  if (reserveType === 'strategic_reserves') {
    return generateStrategicReservesCandidates(c, snapshot, player, objectives, enemies, enemyModelPositions, minEnemyDistPx, battleRound, omni);
  }
  return generateDeepStrikeCandidates(c, snapshot, player, objectives, enemies, enemyModelPositions, minEnemyDistPx, omni);
}

/** _is_valid_reinforcement_position(pos, base_mm, enemy_model_positions, reserve_type, placement_bounds, snapshot, player, battle_round) */
export function isValidReinforcementPosition(c: AiContext, pos: V, baseMmIn: number, enemyModelPositions: readonly EnemyModelPos[], reserveType: string,
  _placementBounds: ZoneBounds, snapshot: Dict, player: number, battleRound: number): boolean {
  const baseMm = gdInt(baseMmIn); // typed `int` parameter
  if (pos.x < BASE_MARGIN_PX || pos.x > BOARD_WIDTH_PX - BASE_MARGIN_PX) return false;
  if (pos.y < BASE_MARGIN_PX || pos.y > BOARD_HEIGHT_PX - BASE_MARGIN_PX) return false;
  // GameConstants.reinforcement_min_enemy_distance_inches() (GameConstants.gd:49): 11e 20.04 >8", 10e >9".
  const ingressStandoff = edition(c) >= 11 ? 8.0 : 9.0;
  const modelRadiusInches = baseMm / 2.0 / 25.4;
  for (const enemy of enemyModelPositions) {
    const enemyRadiusInches = gdFloat(enemy.base_mm) / 2.0 / 25.4;
    const distInches = dist(pos, enemy.position) / PIXELS_PER_INCH;
    if (distInches - modelRadiusInches - enemyRadiusInches < ingressStandoff) return false;
  }
  if (reserveType === 'strategic_reserves') {
    const px = pos.x / PIXELS_PER_INCH;
    const py = pos.y / PIXELS_PER_INCH;
    const bw = BOARD_WIDTH_PX / PIXELS_PER_INCH;
    const bh = BOARD_HEIGHT_PX / PIXELS_PER_INCH;
    const distToEdge = Math.min(px, bw - px, py, bh - py);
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
  for (const omni of getOmniScramblerPositionsFromSnapshot(c, snapshot, player)) {
    const omniRadiusInches = gdFloat(omni.base_mm) / 2.0 / 25.4;
    const distInches = dist(pos, omni.position) / PIXELS_PER_INCH;
    if (distInches - modelRadiusInches - omniRadiusInches < 12.0) return false;
  }
  return true;
}

/** _get_reinforcement_zone_bounds: the whole board inside BASE_MARGIN_PX (both reserve types). */
export function getReinforcementZoneBounds(_reserveType: string, _player: number, _snapshot: Dict, _battleRound: number): ZoneBounds {
  void _reserveType; void _player; void _snapshot; void _battleRound;
  return { min_x: BASE_MARGIN_PX, max_x: BOARD_WIDTH_PX - BASE_MARGIN_PX, min_y: BASE_MARGIN_PX, max_y: BOARD_HEIGHT_PX - BASE_MARGIN_PX };
}

/** _dest_really_overlaps(dest, base_mm, base_type, base_dimensions, obstacles, rotation): Measurement.models_overlap against any obstacle. */
export function destReallyOverlaps(c: AiContext, dest: V, baseMm: number, baseType: string, baseDimensions: unknown, obstacles: readonly (Obstacle | Dict)[], rotation = 0.0): boolean {
  const myBound = modelBoundingRadiusPx(baseMm, baseType, baseDimensions);
  const mover: Dict = { position: dest, base_mm: baseMm, base_type: baseType, base_dimensions: baseDimensions, rotation };
  for (const ob of obstacles) {
    const op = posOf(get(ob, 'position', null));
    if (op === null) continue;
    const obBound = modelBoundingRadiusPx(gdFloat(get(ob, 'base_mm', 32)), get(ob, 'base_type', 'circular'), get(ob, 'base_dimensions', {}));
    if (dist(dest, op) > myBound + obBound) continue;
    if (c.measurement.shapesOverlap(dest, mover, rotation, op, ob as Dict, gdFloat(get(ob, 'rotation', 0.0)))) return true;
  }
  return false;
}

/** _formation_really_overlaps: engine-exact overlap gate for a computed formation (deployed models + earlier models of it). */
export function formationReallyOverlaps(c: AiContext, modelPositions: readonly (V | null)[], baseMmIn: number, baseType: string, baseDimensions: unknown,
  deployedModels: readonly (Obstacle | Dict)[]): boolean {
  const baseMm = gdInt(baseMmIn);
  const placed: Dict[] = [];
  for (const pos of modelPositions) {
    if (pos === null) continue;
    if (destReallyOverlaps(c, pos, baseMm, baseType, baseDimensions, [...deployedModels, ...placed])) return true;
    placed.push({ position: pos, base_mm: baseMm, base_type: baseType, base_dimensions: baseDimensions, rotation: 0.0 });
  }
  return false;
}

// =============================================================================
// RAPID INGRESS
// =============================================================================

/**
 * evaluate_rapid_ingress(defending_player, eligible_units, snapshot):
 * USE_RAPID_INGRESS with an embedded `_placement_action`
 * (PLACE_RAPID_INGRESS_REINFORCEMENT), or DECLINE_RAPID_INGRESS.
 */
export function evaluateRapidIngress(c: AiContext, defendingPlayer: number, eligibleUnits: readonly unknown[], snapshot: Dict): Dict {
  const battleRoundRaw = get(get(snapshot, 'meta', {}), 'battle_round', get(snapshot, 'battle_round', 1));
  const battleRound = gdInt(battleRoundRaw);
  const playerCp = getPlayerCpFromSnapshot(snapshot, defendingPlayer);

  c.log(gdFormat('AIDecisionMaker: [RAPID INGRESS] Evaluating for player %d (%d eligible units, %d CP, Round %d)', [
    defendingPlayer, eligibleUnits.length, playerCp, battleRoundRaw]));

  if (playerCp < 1) {
    c.log(gdFormat('AIDecisionMaker: [RAPID INGRESS] Not enough CP (%d) — declining', [playerCp]));
    return { type: 'DECLINE_RAPID_INGRESS', _ai_description: 'AI declines Rapid Ingress (insufficient CP)' };
  }
  if (playerCp <= 1 && gdFloat(battleRoundRaw) < 4) {
    c.log(gdFormat('AIDecisionMaker: [RAPID INGRESS] Only 1 CP remaining and Round %d — declining (save CP)', [battleRoundRaw]));
    return { type: 'DECLINE_RAPID_INGRESS', _ai_description: 'AI declines Rapid Ingress (saving CP)' };
  }

  const objectives = getObjectives(snapshot);
  const enemies = getEnemyUnits(snapshot, defendingPlayer);
  const enemyModelPositions = getEnemyModelPositionsFromSnapshot(snapshot, defendingPlayer);
  const units = unitsOfSnap(snapshot);

  interface Scored { unit_id: string; unit: Dict; reserve_type: string; score: number; name: string }
  const scoredUnits: Scored[] = [];
  for (const entry of eligibleUnits) {
    const unitId = str(get(entry, 'unit_id', ''));
    const unit = get(units, unitId, {}) as Dict;
    if (isEmpty(unit)) continue;
    const unitName = dn(unit, unitId);
    const reserveType = str(get(unit, 'reserve_type', 'strategic_reserves'));
    let score = scoreReservesDeployment(c, unit, unitId, reserveType, objectives, enemies, snapshot, defendingPlayer, battleRound);
    if (gdFloat(battleRoundRaw) >= 4) score += 3.0;
    else if (gdFloat(battleRoundRaw) >= 3) score += 1.0;
    score -= 1.0;
    c.log(gdFormat('AIDecisionMaker: [RAPID INGRESS]   %s (%s) — score: %.1f', [unitName, reserveType, score]));
    scoredUnits.push({ unit_id: unitId, unit, reserve_type: reserveType, score, name: unitName });
  }
  stableSort(scoredUnits, (a, b) => a.score > b.score);

  const MIN_SCORE = 3.0;
  for (const candidate of scoredUnits) {
    if (candidate.score < MIN_SCORE) {
      c.log(gdFormat('AIDecisionMaker: [RAPID INGRESS]   %s score %.1f below threshold %.1f — skipping', [candidate.name, candidate.score, MIN_SCORE]));
      continue;
    }
    const unitId = candidate.unit_id;
    const unit = candidate.unit;
    const reserveType = candidate.reserve_type;
    const unitName = candidate.name;

    // P2-80: a Strategic Reserves unit with Deep Strike tries both placement types.
    let riPlacementTypes = [reserveType];
    if (reserveType === 'strategic_reserves') {
      let hasDs = false;
      for (const ability of get(metaOf(unit), 'abilities', []) as unknown[]) {
        if (ability !== null && typeof ability === 'object' && !Array.isArray(ability) && get(ability, 'name', '') === 'Deep Strike') {
          hasDs = true;
          break;
        } else if (typeof ability === 'string' && ability === 'Deep Strike') {
          hasDs = true;
          break;
        }
      }
      if (hasDs) {
        riPlacementTypes = ['deep_strike', 'strategic_reserves'];
        c.log(`AIDecisionMaker: [RAPID INGRESS] P2-80 — ${unitName} has Deep Strike from Strategic Reserves, trying both placement types`);
      }
    }

    let riBest: { full_positions: (V | null)[]; rotations: number[]; placement_type: string; centroid: V } | null = null;
    for (const riTryType of riPlacementTypes) {
      const positions = computeReinforcementPositions(c, unit, unitId, riTryType, snapshot, defendingPlayer, objectives, enemies, enemyModelPositions, battleRound);
      if (positions.length === 0) {
        c.log(`AIDecisionMaker: [RAPID INGRESS]   ${unitName} (${riTryType}) — no valid placement found`);
        continue;
      }
      const models = get(unit, 'models', []) as Dict[];
      let aliveCount = 0;
      for (const m of models) if (truthy(get(m, 'alive', true))) aliveCount += 1;
      const firstModel = models.length > 0 ? models[0] : {};
      const baseMm = get(firstModel, 'base_mm', 32) as number;
      const baseType = str(get(firstModel, 'base_type', 'circular'));
      const baseDimensions = get(firstModel, 'base_dimensions', {});

      const placementBounds = getReinforcementZoneBounds(riTryType, defendingPlayer, snapshot, battleRound);
      let modelPositions = generateFormationPositions(positions[0], aliveCount, baseMm, placementBounds);
      const deployedModels = getAllDeployedModelPositions(snapshot);
      modelPositions = resolveFormationCollisions(c, modelPositions, baseMm, deployedModels, placementBounds, baseType, baseDimensions);

      let allValid = true;
      for (const pos of modelPositions) {
        if (!isValidReinforcementPosition(c, pos, baseMm, enemyModelPositions, riTryType, placementBounds, snapshot, defendingPlayer, battleRound)) {
          allValid = false;
          break;
        }
      }
      if (allValid && formationReallyOverlaps(c, modelPositions, baseMm, baseType, baseDimensions, deployedModels)) {
        c.log(`AIDecisionMaker: [RAPID INGRESS]   ${unitName} (${riTryType}) — formation at candidate 0 still overlaps models, trying alternates`);
        allValid = false;
      }

      if (!allValid) {
        let foundValid = false;
        for (let pi = 1; pi < positions.length; pi++) {
          modelPositions = generateFormationPositions(positions[pi], aliveCount, baseMm, placementBounds);
          modelPositions = resolveFormationCollisions(c, modelPositions, baseMm, deployedModels, placementBounds, baseType, baseDimensions);
          let valid = true;
          for (const pos of modelPositions) {
            // Godot checks the alternates against the unit's own reserve_type, not ri_try_type (kept).
            if (!isValidReinforcementPosition(c, pos, baseMm, enemyModelPositions, reserveType, placementBounds, snapshot, defendingPlayer, battleRound)) {
              valid = false;
              break;
            }
          }
          if (valid && formationReallyOverlaps(c, modelPositions, baseMm, baseType, baseDimensions, deployedModels)) valid = false;
          if (valid) {
            foundValid = true;
            break;
          }
        }
        if (!foundValid) {
          c.log(`AIDecisionMaker: [RAPID INGRESS]   ${unitName} (${riTryType}) — no valid formation placement`);
          continue;
        }
      }

      const riFullPositions: (V | null)[] = [];
      let riAliveIdx = 0;
      for (let i = 0; i < models.length; i++) {
        if (truthy(get(models[i], 'alive', true)) && riAliveIdx < modelPositions.length) {
          riFullPositions.push(modelPositions[riAliveIdx]);
          riAliveIdx += 1;
        } else {
          riFullPositions.push(null);
        }
      }
      const riRotations = models.map(() => 0.0);
      riBest = { full_positions: riFullPositions, rotations: riRotations, placement_type: riTryType, centroid: positions[0] };
      break;
    }

    if (riBest === null) {
      c.log(`AIDecisionMaker: [RAPID INGRESS]   ${unitName} — no valid placement with any placement type`);
      continue;
    }

    const riChosenType = riBest.placement_type;
    const typeLabel = riChosenType === 'deep_strike' ? 'Deep Strike' : 'Strategic Reserves';
    addThinkingStep(c.mem, gdFormat('Rapid Ingress: bringing %s in early via %s (score %.1f) — it arrives before my opponent can screen next turn', [
      unitName, typeLabel, candidate.score]));
    c.log(gdFormat('AIDecisionMaker: [RAPID INGRESS] Using Rapid Ingress for %s via %s at (%.0f, %.0f)', [unitName, typeLabel, riBest.centroid.x, riBest.centroid.y]));
    if (riChosenType !== reserveType) {
      c.log(`AIDecisionMaker: [RAPID INGRESS] P2-80 — Used ${typeLabel} rules instead of ${reserveType === 'strategic_reserves' ? 'Strategic Reserves' : 'Deep Strike'}`);
    }
    const riPlacementAction: Dict = {
      type: 'PLACE_RAPID_INGRESS_REINFORCEMENT',
      unit_id: unitId,
      model_positions: riBest.full_positions,
      model_rotations: riBest.rotations,
      _ai_description: `Rapid Ingress placement — ${unitName} via ${typeLabel}`,
    };
    if (riChosenType !== reserveType) riPlacementAction.placement_type = riChosenType;
    return {
      type: 'USE_RAPID_INGRESS',
      unit_id: unitId,
      _ai_description: `AI uses Rapid Ingress — ${unitName} arrives from ${typeLabel}`,
      _placement_action: riPlacementAction,
    };
  }

  if (scoredUnits.length > 0) {
    addThinkingStep(c.mem, gdFormat('Declining Rapid Ingress: best reserve unit %s scored %.1f (need ≥ 3.0) — arriving on my own turn is fine', [
      scoredUnits[0].name, scoredUnits[0].score]));
  }
  c.log('AIDecisionMaker: [RAPID INGRESS] No suitable unit found — declining');
  return { type: 'DECLINE_RAPID_INGRESS', _ai_description: 'AI declines Rapid Ingress (no worthwhile targets)' };
}
