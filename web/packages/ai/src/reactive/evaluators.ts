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

// evaluate_epic_challenge / fire_overwatch / tank_shock / counter_offensive / heroic_intervention /
// command_reroll_charge: one copy, AI2's src/reactive/charge-fight.ts (re-exported here).
export { evaluateEpicChallenge, evaluateFireOverwatch, evaluateTankShock, evaluateCounterOffensive, evaluateHeroicIntervention, evaluateCommandRerollCharge, areUnitsClose, hiTargetForUnit11e, hiEnemyValueMult, hiModeOdds11e } from './charge-fight.ts';
import { godotDefect } from '@w40k/engine/engine';
import { formationCentroid, opponentZonePolys } from '../util.ts';
import { add, clamp, dist, gdFormat, gdMax, gdRound, isValidFloat, isValidInt, maxf, minf, mulS, str, toFloat, vec, type V } from '@w40k/engine/compat';
import type { HookEnv } from '@w40k/engine/codex';
import { attachedGroupIds, smAbilityCardsA, swAbilityCards } from '@w40k/engine/codex';
import { isPointInPolygonPx, engagementRangeInches } from '@w40k/engine/geometry';
import { UnitStatus } from '@w40k/engine/state';
import { CHARGE_WITHIN_TOLERANCE_INCHES } from '@w40k/engine/rules/movetypes';
import type { AiContext } from '../context.ts';
import { gdFloat, gdInt, get, has, isEmpty, stableSort, stripEdges, truthy, type Dict } from '../gd.ts';
import { getParam, getParamInt } from '../params.ts';
import { AI_CONSTS } from '../params.defaults.ts';
import { addThinkingStep, recordChoice, tAdd } from '../records.ts';
import { getAliveModels, getModelPosition, getUnitCentroid, parseAverageDamage } from '../eval/damage.ts';
import { armyPerModelOcScale, evaluateAllObjectives, unitAliveOc } from '../eval/objectives.ts';
import { chargeSuccessProbability, getPlayerCpFromSnapshot } from '../eval/stratagems.ts';
import {
  BOARD_HEIGHT_PX, BOARD_WIDTH_PX, OBJECTIVE_CONTROL_RANGE_PX, PIXELS_PER_INCH, dn, generateFormationPositions, getAllDeployedModelPositions,
  getEnemyUnits, getObjectives, getUnitsForPlayer, modelBoundingRadiusPx, posOf, resolveFormationCollisions, unitHasMeleeWeapons,
  unitHasRangedWeapons, type Obstacle, type ZoneBounds,
} from '../util.ts';
import { findArrivalPlacement } from '../move/arrival-placement.ts';
import { defaultWindowCodexAi, type WindowCodexAi } from './codex-ai.ts';
import { scoreDefensiveStratagemTarget } from './window.ts';
import { ai12Fixed } from '../eval/threat.ts';

const BASE_MARGIN_PX = AI_CONSTS.BASE_MARGIN_PX.value as number;
/** CustodesEnhancements.ARAE_SHRIKE (CustodesEnhancements.gd:69) */
const ARAE_SHRIKE = 'arae-shrike';

const unitsOfSnap = (snapshot: Dict): Dict => get(snapshot, 'units', {}) as Dict;
const metaOf = (u: unknown): Dict => get(u, 'meta', {}) as Dict;
const edition = (c: AiContext): number => c.engine.edition;
const hookEnv = (c: AiContext): HookEnv => ({ ctx: c.engine, state: c.gameState.state });


// =============================================================================
// EPIC CHALLENGE
// =============================================================================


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
      if (hasWindow && swAbilityCards.handlesId(str(stratId))) {
        // WP-S4: a Space Wolves ability card folded into the reactive dialog (Storm Caller): SWAbilities11e.ai_score (engine port).
        score = gdFloat(swAbilityCards.aiScore(defendingPlayer, str(stratId), str(unitId), str(get(stratEntry, 'window_id', '')), get(stratEntry, 'window_ctx', {}) as Dict));
      } else if (hasWindow && smAbilityCardsA.handlesId(str(stratId))) {
        // WP-M4a: a Codex: Space Marines ability card folded into the reactive dialog (Shrouding): SMAbilitiesA.ai_score (engine port).
        score = gdFloat(smAbilityCardsA.aiScore(hookEnv(c), defendingPlayer, str(stratId), str(unitId), str(get(stratEntry, 'window_id', '')), get(stratEntry, 'window_ctx', {}) as Dict));
      } else if (hasWindow && codexAi.codexForStrat(strat) !== null) {
        // Window offer folded into the shooting reactive dialog: the codex handler scores it.
        score = gdFloat(codexAi.codexForStrat(strat)!.aiScore(c, strat, defendingPlayer, str(unitId),
          str(get(stratEntry, 'window_id', '')), get(stratEntry, 'window_ctx', {}) as Dict));
      } else {
        // GODOT DEFECT AI1-2: fixed, the swing-back bonus rates the unit's ranged strength at its real BS.
        score = scoreDefensiveStratagemTarget(unit, strat, ai12Fixed(c));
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


// =============================================================================
// TANK SHOCK / CRUSHING IMPACT
// =============================================================================


// =============================================================================
// COUNTEROFFENSIVE
// =============================================================================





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



export interface HiModeOdds { mode: string; ev: number; p: number; target_id: string; target_name: string; dist: number }



// =============================================================================
// COMMAND RE-ROLL
// =============================================================================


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
  // GODOT DEFECT AI3-3: every opponent zone merged into one polygon; fixed (20.04): each zone tested on its own.
  const zonesSplit = !godotDefect(c.engine, 'AI3-3');
  const opponentZonePoly = battleRound === 2 && !zonesSplit ? opponentZonePolyPx(snapshot, player) : [];
  const opponentZones: V[][] = battleRound === 2 && zonesSplit ? opponentZonePolys(snapshot, 3 - player) : [];
  const tryPos = (x: number, y: number): void => {
    const pos = vec(x, y);
    if (opponentZones.some((poly) => isPointInPolygonPx(pos, poly))) return;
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
      // GODOT DEFECT AI5-RESERVE-PLACE (switch): as in phases/reserves.ts, the set-up is one the phase accepts.
      if (!godotDefect(c.engine, 'AI5-RESERVE-PLACE')) {
        const ap = findArrivalPlacement(c, unit, unitId, riTryType, positions, enemyModelPositions, defendingPlayer, true);
        if (ap === null) continue;
        riBest = { ...ap, placement_type: riTryType };
        break;
      }
      const models = get(unit, 'models', []) as Dict[];
      let aliveCount = 0;
      for (const m of models) if (truthy(get(m, 'alive', true))) aliveCount += 1;
      const firstModel = models.length > 0 ? models[0] : {};
      const baseMm = get(firstModel, 'base_mm', 32) as number;
      const baseType = str(get(firstModel, 'base_type', 'circular'));
      const baseDimensions = get(firstModel, 'base_dimensions', {});

      const placementBounds = getReinforcementZoneBounds(riTryType, defendingPlayer, snapshot, battleRound);
      // GODOT DEFECT AI4-RI-NULLPOS (copied): a unit with no alive model (destroyed in reserves, still offered) gets a
      // formation of 0 positions, which passes the per-position checks below (they loop over nothing), and the placement
      // is all nulls (Z2 cf_g01 seq 439: Deffkoptas B). Fixed behind the switch: a formation must place every alive
      // model, and a unit with none has no formation.
      const riFix = !godotDefect(c.engine, 'AI4-RI-NULLPOS');
      if (riFix && aliveCount === 0) {
        c.log(`AIDecisionMaker: [RAPID INGRESS]   ${unitName} has no models left — skipped (AI4-RI-NULLPOS fixed)`);
        break;
      }
      const placesAll = (p: readonly unknown[]): boolean => !riFix || p.length >= aliveCount;
      let modelPositions = generateFormationPositions(positions[0], aliveCount, baseMm, placementBounds);
      const deployedModels = getAllDeployedModelPositions(snapshot);
      modelPositions = resolveFormationCollisions(c, modelPositions, baseMm, deployedModels, placementBounds, baseType, baseDimensions);

      let allValid = placesAll(modelPositions);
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
          let valid = placesAll(modelPositions);
          // GODOT DEFECT AI3-1: Godot checks the alternates against the unit's own reserve_type, not ri_try_type. Fixed
          // (24.09 DEEP STRIKE vs 20.04 INGRESS MOVE), as in phases/movement-reactive.ts: by the type being tried.
          const riAltType = godotDefect(c.engine, 'AI3-1') ? reserveType : riTryType;
          for (const pos of modelPositions) {
            if (!isValidReinforcementPosition(c, pos, baseMm, enemyModelPositions, riAltType, placementBounds, snapshot, defendingPlayer, battleRound)) {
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
      // GODOT DEFECT AI3-2: the logged centroid is candidate 0 even when an alternate was used. Fixed: the formation's.
      const riCentroid = godotDefect(c.engine, 'AI3-2') ? positions[0] : formationCentroid(modelPositions, positions[0]);
      riBest = { full_positions: riFullPositions, rotations: riRotations, placement_type: riTryType, centroid: riCentroid };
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
