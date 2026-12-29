// The secondary-card condition evaluator: the per-card award semantics, the
// check / count dispatch and every checker and counter it calls
// (SecondaryMissionManager.gd:838-1531 and 1632-1886).
//
// The checkers read what Godot's read: the SMM dump (units destroyed this
// turn, completed actions, objective control at turn start, the player's mode)
// through an SmmView, MissionManager.objective_control_state from the
// mission-manager dump (missionState(state)), and GameState.state. They never
// write. An SmmWork is an SmmView; evaluateMissionProgress builds a read-only
// one over the state.

import { vec } from '../../compat/f32.ts';
import type { V } from '../../compat/f32.ts';
import { isPointInPolygonPx } from '../../geometry/godot2d.ts';
import { GodotVector2, UnitStatus } from '../../state/schema.ts';
import { baseOverlapsPolygonPx } from '../../geometry/polygon.ts';
import type { GeomModel } from '../../geometry/bases.ts';
import { objectiveIdsByDesignation, stateObjectives } from '../objectives.ts';
import { missionState } from '../state.ts';
import { arrOf, dictOf, gdIntOf, gdStr, geomModel, get, isAlive, posPx, stateTerrainPieces, truthy } from '../util.ts';
import type { Dict } from '../util.ts';
import {
  checkTableQuarterPresence,
  countUnitsWhollyInNml,
  deploymentZonePolygonPx,
  hasModelWithinRange,
  isUnitExcluded,
  isUnitPartlyInRect,
  isUnitWhollyInZone,
  ownTerritoryRect,
  unitHasExcludedKeyword,
} from '../zones.ts';
import type { PxRect } from '../zones.ts';
import { godotDefectOn } from '../../engine/defects.ts';
import { unitInObjectiveRange } from './interactions.ts';
import { MAX_VP_PER_TACTICAL_SCORING_11E } from './state.ts';
import type { SecondaryMissionsDump } from './state.ts';

/** What a condition checker reads (an SmmWork is one). */
export interface SmmView {
  readonly state: Dict;
  readonly d: SecondaryMissionsDump;
  log(message: string, data?: unknown): void;
  warn(message: string): void;
}

const opponentOf = (player: number): number => (player === 1 ? 2 : 1);

/** GameState.get_battle_round() */
const battleRoundOf = (state: Dict): number => gdIntOf(get(dictOf(get(state, 'meta', {})), 'battle_round', 1));
/** GameState.get_active_player() */
const activePlayerOf = (state: Dict): number => gdIntOf(get(dictOf(get(state, 'meta', {})), 'active_player', 1));

/** `_player_state[str(player)].get("mode", "tactical")` */
function playerMode(v: SmmView, player: number): string {
  return String(get(dictOf(v.d.player_state[String(player)]), 'mode', 'tactical'));
}

/** MissionManager.objective_control_state */
function control(v: SmmView): Dict {
  return dictOf(missionState(v.state).objective_control_state);
}

/** `objective_control_state.get(id, 0)` */
function controllerOf(v: SmmView, objId: unknown): unknown {
  return get(control(v), gdStr(objId), 0);
}

function controlAtStart(v: SmmView): Dict {
  return dictOf(v.d.objective_control_at_turn_start);
}

function destroyedThisTurn(v: SmmView): Dict[] {
  return arrOf(v.d.units_destroyed_this_turn).map(dictOf);
}

/**
 * The units destroyed this turn that an ENEMY of `player` owned, or every one of them while the game reproduces
 * Godot's copied defect `id` (Y1-2..Y1-5: the checks below count the player's own losses too). The 11e cards'
 * text is "an enemy unit ... destroyed" (missionCards.json no-prisoners / a-grievous-blow / bring-it-down /
 * overwhelming-force); the 11e deck scores through the owner-filtered counters below, so it is latent there.
 */
function destroyedForChecks(v: SmmView, player: number, id: 'Y1-2' | 'Y1-3' | 'Y1-4' | 'Y1-5'): Dict[] {
  const all = destroyedThisTurn(v);
  if (godotDefectOn(v.state, id)) return all;
  return all.filter((d) => gdIntOf(get(d, 'owner', 0)) !== player);
}

/** `_active_actions[str(player)]` */
function actionsOf(v: SmmView, player: number): Dict[] {
  return arrOf(dictOf(v.d.active_actions)[String(player)]).map(dictOf);
}

function units(state: Dict): Dict {
  return dictOf(get(state, 'units', {}));
}

function boardSize(state: Dict): Dict {
  return dictOf(get(dictOf(get(state, 'board', {})), 'size', {}));
}

/** `"Battle-shocked" in exclude and unit.flags.battle_shocked` */
function skipBattleShocked(unit: Dict, exclude: readonly unknown[]): boolean {
  return exclude.includes('Battle-shocked') && truthy(get(dictOf(get(unit, 'flags', {})), 'battle_shocked', false));
}

// ============================================================== award semantics

/**
 * SMM._evaluate_mission_conditions (SMM:838-900): the VP a card awards now.
 * Conditions are filtered by mode, per-condition turn timing and min_round;
 * non-cumulative values compete (highest wins), cumulative ones add on top;
 * 11e tactical cards are clipped to 5 VP per scoring.
 */
export function evaluateMissionConditions(v: SmmView, player: number, mission: Dict): number {
  const scoring = dictOf(get(mission, 'scoring', {}));
  const conditions = arrOf(get(scoring, 'conditions', []));
  const mode = playerMode(v, player);
  const isYourTurn = activePlayerOf(v.state) === player;
  const br = battleRoundOf(v.state);
  const name = String(get(mission, 'name', get(mission, 'id', 'unknown')));
  let bestExclusive = 0;
  let cumulativeTotal = 0;
  for (const c of conditions) {
    const condition = dictOf(c);
    const check = String(get(condition, 'check', ''));
    const condMode = gdStr(get(condition, 'mode', ''));
    if (condMode !== '' && condMode !== mode) continue;
    const condTiming = gdStr(get(condition, 'timing', ''));
    if (condTiming === 'your_turn' && !isYourTurn) continue;
    if (condTiming === 'opponent_turn' && isYourTurn) continue;
    if (br < gdIntOf(get(condition, 'min_round', 1))) continue;
    const value = evaluateConditionValue(v, player, condition, mission);
    const cumulative = truthy(get(condition, 'cumulative', false));
    if (value > 0) v.log(`[SCORING] P${player} '${name}' condition '${check}' PASSED — worth ${value} VP${cumulative ? ' (cumulative)' : ''}`);
    else v.log(`[SCORING] P${player} '${name}' condition '${check}' FAILED (would give up to ${String(get(condition, 'vp', 0))} VP)`);
    if (cumulative) cumulativeTotal += value;
    else bestExclusive = Math.max(bestExclusive, value);
  }
  let total = bestExclusive + cumulativeTotal;
  if (total > 0 && mode === 'tactical' && total > MAX_VP_PER_TACTICAL_SCORING_11E) {
    v.log(`[SCORING] P${player} '${name}' clipped from ${total} to ${MAX_VP_PER_TACTICAL_SCORING_11E} VP (11e tactical per-scoring cap)`);
    total = MAX_VP_PER_TACTICAL_SCORING_11E;
  }
  return total;
}

/** SMM._evaluate_condition_value (SMM:902-916): flat vp, or vp * count clamped to vp_max for per_count rows. */
export function evaluateConditionValue(v: SmmView, player: number, condition: Dict, mission: Dict): number {
  const check = String(get(condition, 'check', ''));
  const params = dictOf(get(condition, 'params', {}));
  const vp = gdIntOf(get(condition, 'vp', 0));
  if (truthy(get(condition, 'per_count', false))) {
    let value = vp * countCondition(v, player, check, params, mission);
    const vpMax = gdIntOf(get(condition, 'vp_max', 0));
    if (vpMax > 0) value = Math.min(value, vpMax);
    return value;
  }
  return checkCondition(v, player, check, params, mission) ? vp : 0;
}

/** SMM._check_condition (SMM:918-1001): the boolean checks. */
export function checkCondition(v: SmmView, player: number, check: string, params: Dict, mission: Dict): boolean {
  switch (check) {
    // positional
    case 'units_wholly_in_opponent_deployment_zone':
      return checkUnitsInOpponentZone(v, player, params);
    case 'presence_in_table_quarters':
      return checkTableQuarterPresence(v.state, player, params);
    case 'units_within_center_no_enemies_within':
      return checkAreaDenial(v, player, params);
    case 'more_units_wholly_in_no_mans_land_than_opponent':
      return checkDisplayOfMight(v, player, params);
    // objective control
    case 'control_objectives_opponent_controlled_at_start':
      return checkStormHostileObjective(v, player, params);
    case 'opponent_controlled_no_objectives_at_start_and_you_control_new':
      return checkStormHostileAlt(v, player, params);
    case 'control_objectives_in_own_deployment_zone':
      return checkOwnZoneObjectives(v, player, params);
    case 'control_objectives_in_no_mans_land':
      return checkNmlObjectives(v, player, params);
    case 'control_tempting_target':
      return checkTemptingTarget(v, player, mission);
    case 'control_own_zone_and_nml_objectives':
      return checkExtendBattleLines(v, player, params);
    // kills
    case 'character_models_destroyed_this_turn':
      return checkCharactersDestroyedThisTurn(v, player, params);
    case 'all_enemy_characters_destroyed':
      return checkAllEnemyCharactersDestroyed(v, player);
    case 'enemy_unit_destroyed':
      return checkEnemyUnitDestroyedThisTurn(v, player);
    case 'infantry_starting_strength_13_plus_destroyed_this_turn':
      return checkInfantryHordeDestroyed(v, player, params);
    case 'monster_or_vehicle_destroyed_this_turn':
      return checkMonsterVehicleDestroyed(v, player, params);
    case 'alpha_target_destroyed_this_turn':
      return checkAlphaTargetDestroyed(v, player, mission, params);
    case 'no_alpha_destroyed_but_gamma_destroyed_this_turn':
      return checkGammaTargetDestroyed(v, player, mission);
    case 'enemy_unit_destroyed_within_objective_range':
      return checkOverwhelmingForce(v, player);
    // actions
    case 'locus_established_within_center':
      return checkLocusCenter(v, player, params);
    case 'locus_established_in_opponent_deployment_zone':
      return checkLocusOpponentZone(v, player);
    case 'objectives_cleansed':
      return checkObjectivesCleansed(v, player, params);
    case 'teleport_homer_deployed_not_in_opponent_zone':
      return checkTeleportHomer(v, player, false, params);
    case 'teleport_homer_deployed_in_opponent_zone':
      return checkTeleportHomer(v, player, true, params);
    // 11e (GDM 2026) deck
    case 'high_value_unit_destroyed_this_turn':
      return checkHighValueUnitDestroyed(v, player, params);
    case 'holds_enemy_home_objective':
      return checkEnemyHomeObjective(v, player);
    case 'holds_enemy_home_or_each_expansion': // GODOT DEFECT MISSION-CARDS fixed (./deck.ts publishedSecondary)
      return checkEnemyHomeOrEachExpansion(v, player);
    case 'objectives_held_since_turn_start':
      return checkObjectivesHeldSinceTurnStart(v, player, params);
    case 'units_near_board_edges':
      return checkUnitsNearBoardEdges(v, player, params);
    case 'unit_outside_own_dz':
      return checkUnitOutsideOwnDz(v, player, params, mission);
    case 'unit_outside_own_territory':
      return checkUnitOutsideOwnTerritory(v, player, params, mission);
    case 'units_recovered_assets':
      return checkRecoveredAssets(v, player, params);
    // 11e (official launch data)
    case 'no_enemy_units_wholly_in_own_deployment_zone':
      return checkNoEnemyWhollyInOwnDz(v, player);
    case 'action_completed_this_turn':
      return checkObjectivesCleansed(v, player, params);
  }
  v.warn(`Unknown condition check: ${check}`);
  return false;
}

/** SMM._count_condition (SMM:1003-1030): the per_count checks. */
export function countCondition(v: SmmView, player: number, check: string, params: Dict, mission: Dict): number {
  switch (check) {
    case 'enemy_units_destroyed_this_turn':
      return countEnemyUnitsDestroyed(v, player, params);
    case 'enemy_units_destroyed_near_objective_this_turn':
      return countEnemyUnitsDestroyed(v, player, { ...params, near_objective: true });
    case 'enemy_units_13_plus_destroyed_this_turn': {
      const p13 = { ...params };
      if (!Object.hasOwn(p13, 'min_models')) p13.min_models = 13;
      return countEnemyUnitsDestroyed(v, player, p13);
    }
    case 'enemy_character_models_destroyed_this_turn':
      return countEnemyCharacterModelsDestroyed(v, player, params);
    case 'enemy_models_wounds_10_plus_destroyed_this_turn':
      return countEnemyModelsDestroyedWithWounds(v, player, gdIntOf(get(params, 'min_wounds', 10)));
    case 'units_wholly_in_opponent_deployment_zone':
      return countUnitsInOpponentZone(v, player, params);
    case 'guarded_objectives':
      return countGuardedObjectives(v, player, params, mission);
  }
  v.warn(`Unknown count condition check: ${check}`);
  return 0;
}

// ============================================================== positional

/** SMM._check_units_in_opponent_zone */
export function checkUnitsInOpponentZone(v: SmmView, player: number, params: Dict): boolean {
  const required = get(params, 'count', 1);
  const n = countUnitsInOpponentZone(v, player, params);
  v.log(`[BEL-CHECK] P${player} — ${n}/${String(required)} units in opponent zone`);
  return n >= Number(required);
}

/** SMM._count_units_in_opponent_zone: units wholly within the opponent's deployment zone. */
export function countUnitsInOpponentZone(v: SmmView, player: number, params: Dict): number {
  const exclude = arrOf(get(params, 'exclude', []));
  const zone = deploymentZonePolygonPx(v.state, opponentOf(player));
  if (zone.length === 0) {
    v.log(`[BEL-CHECK] P${player} — opponent zone polygon is empty!`);
    return 0;
  }
  let n = 0;
  const all = units(v.state);
  for (const unitId of Object.keys(all)) {
    const unit = dictOf(all[unitId]);
    if (get(unit, 'owner', 0) !== player) continue;
    if (isUnitExcluded(unit, exclude)) continue;
    if (isUnitWhollyInZone(unit, zone)) {
      n += 1;
      v.log(`[BEL-CHECK] P${player} ${String(get(dictOf(get(unit, 'meta', {})), 'name', unitId))} IS wholly in opponent zone`);
    }
  }
  return n;
}

/** SMM._check_area_denial: a friendly model within friendly_range of the centre, no enemy model within enemy_range (base edges). */
export function checkAreaDenial(v: SmmView, player: number, params: Dict): boolean {
  const friendlyRange = Number(get(params, 'friendly_range', 3.0));
  const enemyRange = Number(get(params, 'enemy_range', 3.0));
  const exclude = arrOf(get(params, 'exclude', []));
  const size = boardSize(v.state);
  const centre = vec((Number(get(size, 'width', 44)) / 2.0) * 40.0, (Number(get(size, 'height', 60)) / 2.0) * 40.0);
  const friendlyPx = friendlyRange * 40.0;
  const enemyPx = enemyRange * 40.0;
  const opp = opponentOf(player);
  const all = units(v.state);
  let hasFriendly = false;
  for (const unitId of Object.keys(all)) {
    const unit = dictOf(all[unitId]);
    if (get(unit, 'owner', 0) !== player) continue;
    if (isUnitExcluded(unit, exclude)) continue;
    if (hasModelWithinRange(unit, centre, friendlyPx)) {
      hasFriendly = true;
      break;
    }
  }
  if (!hasFriendly) return false;
  for (const unitId of Object.keys(all)) {
    const unit = dictOf(all[unitId]);
    if (get(unit, 'owner', 0) !== opp) continue;
    if (hasModelWithinRange(unit, centre, enemyPx)) return false;
  }
  return true;
}

/** SMM._check_display_of_might: more units wholly in No Man's Land than the opponent. */
export function checkDisplayOfMight(v: SmmView, player: number, params: Dict = {}): boolean {
  const exclude = arrOf(get(params, 'exclude', []));
  return countUnitsWhollyInNml(v.state, player, exclude) > countUnitsWhollyInNml(v.state, opponentOf(player), exclude);
}

// ============================================================== objective control

/** SMM._check_storm_hostile_objective: objectives the player controls now but did not at turn start. */
export function checkStormHostileObjective(v: SmmView, player: number, params: Dict): boolean {
  const required = Number(get(params, 'count', 1));
  const now = control(v);
  const start = controlAtStart(v);
  let n = 0;
  for (const objId of Object.keys(now)) {
    const cur = now[objId];
    const was = get(start, objId, 0);
    if (cur === player && was !== player) {
      n += 1;
      v.log(`[STORM] Player ${player} captured objective ${objId} (was ${String(was)}, now ${String(cur)})`);
    }
  }
  return n >= required;
}

/** SMM._check_storm_hostile_alt: the opponent held nothing at turn start and the player took one. */
export function checkStormHostileAlt(v: SmmView, player: number, params: Dict): boolean {
  if (battleRoundOf(v.state) < Number(get(params, 'min_round', 1))) return false;
  const opp = opponentOf(player);
  const start = controlAtStart(v);
  for (const objId of Object.keys(start)) if (start[objId] === opp) return false;
  const now = control(v);
  for (const objId of Object.keys(now)) {
    if (now[objId] === player && get(start, objId, 0) !== player) {
      v.log(`[STORM-ALT] Player ${player} captured objective ${objId} (opponent had 0 at start)`);
      return true;
    }
  }
  return false;
}

/** SMM._check_own_zone_objectives: objectives in zone "player<N>" the player controls. */
export function checkOwnZoneObjectives(v: SmmView, player: number, params: Dict): boolean {
  const required = Number(get(params, 'count', 1));
  const zoneName = `player${player}`;
  let n = 0;
  for (const obj of stateObjectives(v.state)) {
    if (get<unknown>(obj, 'zone', '') === zoneName && controllerOf(v, get(obj, 'id', null)) === player) n += 1;
  }
  return n >= required;
}

/** SMM._check_nml_objectives: No Man's Land objectives the player controls. */
export function checkNmlObjectives(v: SmmView, player: number, params: Dict): boolean {
  const required = Number(get(params, 'count', 1));
  let n = 0;
  for (const obj of stateObjectives(v.state)) {
    if (get<unknown>(obj, 'zone', '') === 'no_mans_land' && controllerOf(v, get(obj, 'id', null)) === player) n += 1;
  }
  return n >= required;
}

/** SMM._check_tempting_target: the opponent-selected objective is controlled. */
export function checkTemptingTarget(v: SmmView, player: number, mission: Dict): boolean {
  const target = get<unknown>(dictOf(get(mission, 'mission_data', {})), 'tempting_target_id', '');
  if (target === '') return false;
  return controllerOf(v, target) === player;
}

/** SMM._check_extend_battle_lines */
export function checkExtendBattleLines(v: SmmView, player: number, params: Dict): boolean {
  return checkOwnZoneObjectives(v, player, { count: get(params, 'own_zone_count', 1) }) && checkNmlObjectives(v, player, { count: get(params, 'nml_count', 1) });
}

// ============================================================== kills

/** SMM._check_characters_destroyed_this_turn: enemy CHARACTER units destroyed this turn. */
export function checkCharactersDestroyedThisTurn(v: SmmView, player: number, params: Dict): boolean {
  const required = Number(get(params, 'count', 1));
  let n = 0;
  for (const d of destroyedThisTurn(v)) {
    if (gdIntOf(get(d, 'owner', 0)) === player) continue;
    if (truthy(get(d, 'is_character', false))) n += 1;
  }
  return n >= required;
}

/** SMM._check_all_enemy_characters_destroyed: no enemy CHARACTER unit has an alive model. */
export function checkAllEnemyCharactersDestroyed(v: SmmView, player: number): boolean {
  const opp = opponentOf(player);
  const all = units(v.state);
  for (const unitId of Object.keys(all)) {
    const unit = dictOf(all[unitId]);
    if (get(unit, 'owner', 0) !== opp) continue;
    const kws = arrOf(get(dictOf(get(unit, 'meta', {})), 'keywords', []));
    if (!kws.some((kw) => String(kw).toUpperCase() === 'CHARACTER')) continue;
    for (const m of arrOf(get(unit, 'models', []))) if (isAlive(m)) return false;
  }
  return true;
}

/**
 * SMM._check_enemy_unit_destroyed_this_turn.
 * GODOT DEFECT: counts EVERY unit destroyed this turn, the player's own
 * included (no owner filter; the 11e deck does not use this check).
 */
export function checkEnemyUnitDestroyedThisTurn(v: SmmView, player: number): boolean {
  // GODOT DEFECT Y1-2 (fix plan .llm/defect-fix-plan.md): no owner filter (own destroyed units count) — fixed mode: enemy units only
  return destroyedForChecks(v, player, 'Y1-2').length > 0;
}

/**
 * SMM._check_infantry_horde_destroyed.
 * GODOT DEFECT: no owner filter (own hordes count; not in the 11e deck).
 */
export function checkInfantryHordeDestroyed(v: SmmView, player: number, params: Dict): boolean {
  const required = Number(get(params, 'count', 1));
  let n = 0;
  // GODOT DEFECT Y1-3 (fix plan .llm/defect-fix-plan.md): no owner filter — fixed mode: enemy hordes only
  for (const d of destroyedForChecks(v, player, 'Y1-3')) if (truthy(get(d, 'is_infantry', false)) && Number(get(d, 'starting_strength', 0)) >= 13) n += 1;
  return n >= required;
}

/**
 * SMM._check_monster_vehicle_destroyed.
 * GODOT DEFECT: no owner filter (own MONSTER/VEHICLE losses count; not in the 11e deck).
 */
export function checkMonsterVehicleDestroyed(v: SmmView, player: number, params: Dict): boolean {
  const required = Number(get(params, 'count', 1));
  let n = 0;
  // GODOT DEFECT Y1-4 (fix plan .llm/defect-fix-plan.md): no owner filter — fixed mode: enemy MONSTER / VEHICLE units only
  for (const d of destroyedForChecks(v, player, 'Y1-4')) if (truthy(get(d, 'is_monster', false)) || truthy(get(d, 'is_vehicle', false))) n += 1;
  return n >= required;
}

/** SMM._check_alpha_target_destroyed: Marked for Death alpha targets destroyed this turn. */
export function checkAlphaTargetDestroyed(v: SmmView, _player: number, mission: Dict, params: Dict): boolean {
  const alpha = arrOf(get(dictOf(get(mission, 'mission_data', {})), 'alpha_targets', []));
  const required = Number(get(params, 'count', 1));
  let n = 0;
  for (const d of destroyedThisTurn(v)) if (alpha.includes(get(d, 'unit_id', ''))) n += 1;
  return n >= required;
}

/** SMM._check_gamma_target_destroyed: the gamma target died and no alpha target did. */
export function checkGammaTargetDestroyed(v: SmmView, _player: number, mission: Dict): boolean {
  const md = dictOf(get(mission, 'mission_data', {}));
  const alpha = arrOf(get(md, 'alpha_targets', []));
  const gamma = get<unknown>(md, 'gamma_target', '');
  const destroyed = destroyedThisTurn(v);
  for (const d of destroyed) if (alpha.includes(get(d, 'unit_id', ''))) return false;
  for (const d of destroyed) if (get<unknown>(d, 'unit_id', '') === gamma) return true;
  return false;
}

/**
 * SMM._check_overwhelming_force.
 * GODOT DEFECT: no owner filter (own units destroyed near an objective count;
 * the 11e card scores through the per-count counter instead).
 */
export function checkOverwhelmingForce(v: SmmView, player: number): boolean {
  // GODOT DEFECT Y1-5 (fix plan .llm/defect-fix-plan.md): no owner filter — fixed mode: enemy units only
  for (const d of destroyedForChecks(v, player, 'Y1-5')) if (truthy(get(d, 'was_near_objective', false))) return true;
  return false;
}

// ============================================================== counters (11e vp_per awards)

/** SMM._count_enemy_units_destroyed: enemy units destroyed this turn (min_models / near_objective filters). */
export function countEnemyUnitsDestroyed(v: SmmView, player: number, params: Dict): number {
  const minModels = gdIntOf(get(params, 'min_models', 0));
  const nearObjective = truthy(get(params, 'near_objective', false));
  let n = 0;
  for (const d of destroyedThisTurn(v)) {
    if (gdIntOf(get(d, 'owner', 0)) === player) continue;
    if (minModels > 0 && gdIntOf(get(d, 'starting_strength', 0)) < minModels) continue;
    if (nearObjective && !truthy(get(d, 'was_near_objective', false))) continue;
    n += 1;
  }
  return n;
}

/** SMM._count_enemy_character_models_destroyed: enemy CHARACTER models (optionally W >= min_wounds). */
export function countEnemyCharacterModelsDestroyed(v: SmmView, player: number, params: Dict): number {
  const minWounds = gdIntOf(get(params, 'min_wounds', 0));
  let n = 0;
  for (const d of destroyedThisTurn(v)) {
    if (gdIntOf(get(d, 'owner', 0)) === player) continue;
    if (!truthy(get(d, 'is_character', false))) continue;
    n += countDestroyedModelsWithWounds(d, minWounds);
  }
  return n;
}

/** SMM._count_enemy_models_destroyed_with_wounds: enemy models of W >= minWounds destroyed this turn. */
export function countEnemyModelsDestroyedWithWounds(v: SmmView, player: number, minWounds: number): number {
  let n = 0;
  for (const d of destroyedThisTurn(v)) {
    if (gdIntOf(get(d, 'owner', 0)) === player) continue;
    n += countDestroyedModelsWithWounds(d, minWounds);
  }
  return n;
}

/** SMM._count_destroyed_models_with_wounds: from model_wounds, else the unit-level fallback of older records. */
export function countDestroyedModelsWithWounds(destroyed: Dict, minWounds: number): number {
  const mw = get<unknown>(destroyed, 'model_wounds', []);
  if (Array.isArray(mw) && mw.length > 0) {
    let n = 0;
    for (const w of mw) if (gdIntOf(w) >= minWounds) n += 1;
    return n;
  }
  if (minWounds <= 0) return gdIntOf(get(destroyed, 'starting_strength', 0));
  if (gdIntOf(get(destroyed, 'max_model_wounds', 0)) >= minWounds) return gdIntOf(get(destroyed, 'starting_strength', 1));
  return 0;
}

/**
 * SMM._count_guarded_objectives (Burden of Trust): objectives in the guards map
 * the player controls whose guard is alive, on the battlefield and within range
 * (terrain-aware). Without any guards key (legacy saves): every controlled objective.
 */
export function countGuardedObjectives(v: SmmView, player: number, _params: Dict, mission: Dict = {}): number {
  const md = dictOf(get(mission, 'mission_data', {}));
  const guards = dictOf(get(md, 'guards', {}));
  const ctl = control(v);
  if (Object.keys(guards).length === 0 && !Object.hasOwn(md, 'guards')) {
    let legacy = 0;
    for (const objId of Object.keys(ctl)) if (get(ctl, objId, 0) === player) legacy += 1;
    return legacy;
  }
  const objectives = stateObjectives(v.state);
  const features = stateTerrainPieces(v.state);
  const all = units(v.state);
  let n = 0;
  for (const objId of Object.keys(guards)) {
    if (get(ctl, objId, 0) !== player) continue;
    const unit = dictOf(get(all, gdStr(guards[objId]), {}));
    if (Object.keys(unit).length === 0 || isUnitExcluded(unit, [])) continue;
    let guardObj: Dict = {};
    for (const obj of objectives) {
      if (gdStr(get(obj, 'id', '')) === gdStr(objId)) {
        guardObj = obj;
        break;
      }
    }
    if (get(guardObj, 'position', null) === null) continue;
    if (unitInObjectiveRange(unit, guardObj, features)) {
      n += 1;
      v.log(`[GUARD] P${player} objective ${objId} is guarded by ${gdStr(guards[objId])}`);
    }
  }
  return n;
}

// ============================================================== actions

/** SMM._check_locus_center */
export function checkLocusCenter(v: SmmView, player: number, _params: Dict): boolean {
  for (const a of actionsOf(v, player)) {
    if (get<unknown>(a, 'action_name', '') === 'Establish Locus' && truthy(get(a, 'completed', false)) && get<unknown>(a, 'location', '') === 'center') return true;
  }
  return false;
}

/** SMM._check_locus_opponent_zone */
export function checkLocusOpponentZone(v: SmmView, player: number): boolean {
  for (const a of actionsOf(v, player)) {
    if (get<unknown>(a, 'action_name', '') === 'Establish Locus' && truthy(get(a, 'completed', false)) && get<unknown>(a, 'location', '') === 'opponent_zone') return true;
  }
  return false;
}

/**
 * SMM._check_objectives_cleansed (Cleanse; Plunder through action_completed_this_turn):
 * completed actions of params.action_name; distinct objectives count once;
 * an 11e Cleanse completes only while the objective is controlled and its
 * unit is still on the battlefield. Actions without an objective count directly.
 */
export function checkObjectivesCleansed(v: SmmView, player: number, params: Dict): boolean {
  const required = Number(get(params, 'count', 1));
  const wanted = gdStr(get(params, 'action_name', 'Cleanse'));
  const all = units(v.state);
  let n = 0;
  const seen = new Set<string>();
  for (const a of actionsOf(v, player)) {
    if (get<unknown>(a, 'action_name', '') !== wanted || !truthy(get(a, 'completed', false))) continue;
    const objId = gdStr(get(a, 'objective_id', ''));
    if (objId === '') {
      n += 1;
      continue;
    }
    if (seen.has(objId)) continue;
    if (wanted === 'Cleanse') {
      if (controllerOf(v, objId) !== player) {
        v.log(`[CLEANSE] ${objId} not controlled by P${player} at end of turn — cleanse does not complete`);
        continue;
      }
      const unitId = gdStr(get(a, 'unit_id', ''));
      const unit = dictOf(get(all, unitId, {}));
      if (Object.keys(unit).length === 0 || isUnitExcluded(unit, [])) {
        v.log(`[CLEANSE] cleansing unit ${unitId} destroyed — cleanse of ${objId} does not complete`);
        continue;
      }
    }
    seen.add(objId);
    n += 1;
  }
  return n >= required;
}

/** SMM._check_teleport_homer: decided by the FIRST completed homer action (Godot returns from inside the loop). */
export function checkTeleportHomer(v: SmmView, player: number, inOpponentZone: boolean, params: Dict = {}): boolean {
  const wanted = gdStr(get(params, 'action_name', 'Deploy Teleport Homer'));
  for (const a of actionsOf(v, player)) {
    if (get<unknown>(a, 'action_name', '') === wanted && truthy(get(a, 'completed', false))) {
      if (inOpponentZone) return get<unknown>(a, 'location', '') === 'opponent_zone';
      return get<unknown>(a, 'location', '') !== 'opponent_zone';
    }
  }
  return false;
}

/** SMM._check_recovered_assets */
export function checkRecoveredAssets(v: SmmView, player: number, params: Dict): boolean {
  const required = Number(get(params, 'count', 2));
  let n = 0;
  for (const a of actionsOf(v, player)) if (get<unknown>(a, 'action_name', '') === 'Recover Assets' && truthy(get(a, 'completed', false))) n += 1;
  return n >= required;
}

// ============================================================== 11e (GDM 2026) deck

/** SMM._check_high_value_unit_destroyed (A Grievous Blow, legacy thresholds). */
export function checkHighValueUnitDestroyed(v: SmmView, player: number, params: Dict): boolean {
  const minModels = gdIntOf(get(params, 'min_models', 0));
  const minPoints = gdIntOf(get(params, 'min_points', 0));
  const minWounds = gdIntOf(get(params, 'min_wounds', 0));
  for (const d of destroyedThisTurn(v)) {
    if (gdIntOf(get(d, 'owner', 0)) === player) continue;
    if (minModels > 0 && gdIntOf(get(d, 'starting_strength', 0)) >= minModels) return true;
    if (minPoints > 0 && gdIntOf(get(d, 'points', 0)) >= minPoints) return true;
    if (minWounds > 0 && gdIntOf(get(d, 'max_model_wounds', 0)) >= minWounds) return true;
  }
  return false;
}

/** SMM._check_enemy_home_objective (Forward Position): the opponent's home objective or any expansion objective. */
export function checkEnemyHomeObjective(v: SmmView, player: number): boolean {
  const oppZone = `player${3 - player}`;
  for (const obj of stateObjectives(v.state)) {
    if (get<unknown>(obj, 'zone', '') === oppZone && controllerOf(v, get(obj, 'id', null)) === player) return true;
  }
  for (const objId of objectiveIdsByDesignation(v.state, 'expansion')) if (controllerOf(v, objId) === player) return true;
  return false;
}

/** Forward Position as published: the opponent's home objective, or every expansion objective. */
export function checkEnemyHomeOrEachExpansion(v: SmmView, player: number): boolean {
  if (stateObjectives(v.state).some((o) => get<unknown>(o, 'zone', '') === `player${3 - player}` && controllerOf(v, get(o, 'id', null)) === player)) return true;
  const expansions = objectiveIdsByDesignation(v.state, 'expansion');
  return expansions.length > 0 && expansions.every((id) => controllerOf(v, id) === player);
}

/** SMM._check_objectives_held_since_turn_start */
export function checkObjectivesHeldSinceTurnStart(v: SmmView, player: number, params: Dict): boolean {
  const required = gdIntOf(get(params, 'count', 1));
  const start = controlAtStart(v);
  let n = 0;
  for (const objId of Object.keys(start)) if (start[objId] === player && controllerOf(v, objId) === player) n += 1;
  return n >= required;
}

/** A model position's x/y as GDScript reads them: a Vector2's float32 components, a Dictionary's own values. */
function rawXY(pos: unknown): { x: number; y: number } {
  if (pos instanceof GodotVector2) return { x: pos.x, y: pos.y };
  const p = dictOf(pos);
  return { x: Number(get(p, 'x', 0)), y: Number(get(p, 'y', 0)) };
}

/** "On the battlefield" (Beacon): not in reserves / undeployed, not embarked, an alive model set up (OrkCodexCommon.is_on_battlefield + a placed model). */
function onBattlefieldPlaced(unit: Dict): boolean {
  const status = gdIntOf(get(unit, 'status', UnitStatus.DEPLOYED));
  if (status === UnitStatus.IN_RESERVES || status === UnitStatus.UNDEPLOYED) return false;
  const e = get<unknown>(unit, 'embarked_in', null);
  if (e !== null && e !== undefined && String(e) !== '') return false;
  return arrOf(get(unit, 'models', [])).some((m) => isAlive(m) && get(m, 'position', null) !== null);
}

/** The px rect as a polygon (clockwise from min). */
function rectPolyPx(r: { min: V; max: V }): V[] {
  return [vec(r.min.x, r.min.y), vec(r.max.x, r.min.y), vec(r.max.x, r.max.y), vec(r.min.x, r.max.y)];
}

/** Y1-6 / Y1-8 fixed: any part of an alive model's base (its true shape and facing) in the px rect (01.04). */
function isUnitBasePartlyInRect(unit: Dict, rect: PxRect | null): boolean {
  if (rect === null) return false;
  const poly = rect.poly ?? rectPolyPx(rect);
  for (const m of arrOf(get(unit, 'models', []))) {
    if (!isAlive(m) || get(m, 'position', null) === null) continue;
    if (baseOverlapsPolygonPx(geomModel(dictOf(m)), poly)) return true;
  }
  return false;
}

/** Y1-6 fixed: the battlefield edges this model's base is within edgePx of (its closest part, 01.04). */
function baseEdgesWithinPx(g: GeomModel, boardW: number, boardH: number, edgePx: number): string[] {
  const out: string[] = [];
  if (baseOverlapsPolygonPx(g, rectPolyPx({ min: vec(-1e6, -1e6), max: vec(edgePx, 1e6) }))) out.push('left');
  if (baseOverlapsPolygonPx(g, rectPolyPx({ min: vec(-1e6, -1e6), max: vec(1e6, edgePx) }))) out.push('top');
  if (baseOverlapsPolygonPx(g, rectPolyPx({ min: vec(boardW - edgePx, -1e6), max: vec(1e6, 1e6) }))) out.push('right');
  if (baseOverlapsPolygonPx(g, rectPolyPx({ min: vec(-1e6, boardH - edgePx), max: vec(1e6, 1e6) }))) out.push('bottom');
  return out;
}

/**
 * SMM._check_units_near_board_edges (Outflank): units with every alive
 * positioned model within edge_inches of a battlefield edge (centre-point
 * test). count / outside_own_territory (the 3 VP row) / opposite_edges (the
 * 5 VP row) / min_edges (legacy).
 * GODOT DEFECT (suspected, vs the card text in 40k/data/40kdc/missionCards.json
 * "outflank": "units ... within 6 inches of one or more battlefield edges"):
 * a unit qualifies only when EVERY alive model's CENTRE is within edge_inches
 * of an edge; "within" is any part of a base. "Not within your territory"
 * (isUnitPartlyInRect) is a centre test too.
 */
// GODOT DEFECT Y1-6 (copied; fix plan .llm/defect-fix-plan.md): edge / territory test on model centres, not bases (suspected).
export function checkUnitsNearBoardEdges(v: SmmView, player: number, params: Dict): boolean {
  const required = gdIntOf(get(params, 'count', 1));
  const minEdges = gdIntOf(get(params, 'min_edges', 0));
  const oppositeEdges = truthy(get(params, 'opposite_edges', false));
  const requireOutside = truthy(get(params, 'outside_own_territory', false));
  const edgeIn = Number(get(params, 'edge_inches', 6.0));
  const exclude = arrOf(get(params, 'exclude', []));
  const size = boardSize(v.state);
  const boardWPx = Number(get(size, 'width', 44)) * 40.0;
  const boardHPx = Number(get(size, 'height', 60)) * 40.0;
  const edgePx = edgeIn * 40.0;
  const territory = requireOutside || oppositeEdges ? ownTerritoryRect(v.state, player) : null;
  const y16Fixed = !godotDefectOn(v.state, 'Y1-6'); // GODOT DEFECT Y1-6 fixed: base-aware, any model (below)
  const qualifying: Array<{ edges: Set<string>; outside: boolean }> = [];
  const all = units(v.state);
  for (const unitId of Object.keys(all)) {
    const unit = dictOf(all[unitId]);
    if (gdIntOf(get(unit, 'owner', 0)) !== player) continue;
    if (skipBattleShocked(unit, exclude)) continue;
    if (unitHasExcludedKeyword(unit, exclude)) continue;
    let anyAlive = false;
    let allNearEdge = true;
    // Godot dict: insertion order of first appearance
    const unitEdges = new Set<string>();
    if (y16Fixed) {
      // GODOT DEFECT Y1-6 fixed (01.04 "measure to or from the closest part of that model's base"; a unit is within when
      // any part of one of its models' bases is): the edges any alive model's base is within edge_inches of
      for (const m of arrOf(get(unit, 'models', []))) {
        if (!isAlive(m) || get(m, 'position', null) === null) continue;
        anyAlive = true;
        for (const e of baseEdgesWithinPx(geomModel(dictOf(m)), boardWPx, boardHPx, edgePx)) unitEdges.add(e);
      }
      if (anyAlive && unitEdges.size > 0) qualifying.push({ edges: unitEdges, outside: territory === null || !isUnitBasePartlyInRect(unit, territory) });
      continue;
    }
    for (const m of arrOf(get(unit, 'models', []))) {
      if (!isAlive(m) || get(m, 'position', null) === null) continue;
      anyAlive = true;
      const { x: px, y: py } = rawXY(get(m, 'position', null));
      const modelEdges: string[] = [];
      if (px <= edgePx) modelEdges.push('left');
      if (py <= edgePx) modelEdges.push('top');
      if (px >= boardWPx - edgePx) modelEdges.push('right');
      if (py >= boardHPx - edgePx) modelEdges.push('bottom');
      if (modelEdges.length === 0) {
        allNearEdge = false;
        break;
      }
      for (const e of modelEdges) unitEdges.add(e);
    }
    if (anyAlive && allNearEdge) {
      const outside = territory === null || !isUnitPartlyInRect(unit, territory);
      qualifying.push({ edges: unitEdges, outside });
    }
  }
  if (oppositeEdges) {
    for (const [a, b] of [
      ['left', 'right'],
      ['top', 'bottom'],
    ]) {
      for (let i = 0; i < qualifying.length; i++) {
        if (!qualifying[i].edges.has(a)) continue;
        for (let j = 0; j < qualifying.length; j++) {
          if (i === j || !qualifying[j].edges.has(b)) continue;
          if (qualifying[i].outside || qualifying[j].outside) return true;
        }
      }
    }
    return false;
  }
  let count = 0;
  const edgesHit = new Set<string>();
  for (const q of qualifying) {
    if (requireOutside && !q.outside) continue;
    count += 1;
    for (const e of q.edges) edgesHit.add(e);
  }
  if (minEdges > 0) return edgesHit.size >= minEdges;
  return count >= required;
}

/**
 * SMM._check_unit_outside_own_dz (Beacon 3 VP row): the designated beacon
 * unit (any friendly unit without a designation) has an alive positioned
 * model and none of them inside the player's deployment zone.
 * GODOT DEFECT (suspected, vs the card text "not within your deployment
 * zone"): model CENTRES are tested, so a base overhanging the zone edge still
 * counts as outside; and the unit's status is not read ("on the battlefield").
 */
// GODOT DEFECT Y1-7 (copied; fix plan .llm/defect-fix-plan.md): centre test vs the deployment zone, status not read (suspected).
export function checkUnitOutsideOwnDz(v: SmmView, player: number, params: Dict, mission: Dict = {}): boolean {
  const exclude = arrOf(get(params, 'exclude', []));
  const zone = deploymentZonePolygonPx(v.state, player);
  if (zone.length === 0) return false;
  const beaconId = gdStr(get(dictOf(get(mission, 'mission_data', {})), 'beacon_unit_id', ''));
  const y17Fixed = !godotDefectOn(v.state, 'Y1-7');
  const all = units(v.state);
  for (const unitId of Object.keys(all)) {
    if (beaconId !== '' && unitId !== beaconId) continue;
    const unit = dictOf(all[unitId]);
    if (gdIntOf(get(unit, 'owner', 0)) !== player) continue;
    if (skipBattleShocked(unit, exclude)) continue;
    if (y17Fixed) {
      // GODOT DEFECT Y1-7 fixed: "on the battlefield" (not in reserves, not embarked, a placed model) and "not within
      // your deployment zone": no part of any alive model's base on the zone (01.04)
      if (!onBattlefieldPlaced(unit)) continue;
      if (!arrOf(get(unit, 'models', [])).some((m) => isAlive(m) && get(m, 'position', null) !== null && baseOverlapsPolygonPx(geomModel(dictOf(m)), zone))) return true;
      continue;
    }
    let anyAlive = false;
    let anyInside = false;
    for (const m of arrOf(get(unit, 'models', []))) {
      if (!isAlive(m) || get(m, 'position', null) === null) continue;
      anyAlive = true;
      const p = posPx(get(m, 'position', null)) ?? vec(0, 0);
      if (isPointInPolygonPx(p, zone)) {
        anyInside = true;
        break;
      }
    }
    if (anyAlive && !anyInside) return true;
  }
  return false;
}

/**
 * SMM._check_unit_outside_own_territory (Beacon 5 VP row): no model of the
 * beacon unit within the player's board half (territory approximated, card
 * flagged `approximate`). GODOT DEFECT (suspected): model centres, not bases.
 */
// GODOT DEFECT Y1-8 (copied; fix plan .llm/defect-fix-plan.md): model centres vs territory (suspected).
export function checkUnitOutsideOwnTerritory(v: SmmView, player: number, params: Dict, mission: Dict = {}): boolean {
  const exclude = arrOf(get(params, 'exclude', []));
  const rect = ownTerritoryRect(v.state, player);
  if (rect === null) return false;
  const beaconId = gdStr(get(dictOf(get(mission, 'mission_data', {})), 'beacon_unit_id', ''));
  const all = units(v.state);
  for (const unitId of Object.keys(all)) {
    if (beaconId !== '' && unitId !== beaconId) continue;
    const unit = dictOf(all[unitId]);
    if (gdIntOf(get(unit, 'owner', 0)) !== player) continue;
    if (isUnitExcluded(unit, exclude)) continue;
    if (!godotDefectOn(v.state, 'Y1-8')) {
      // GODOT DEFECT Y1-8 fixed: "on the battlefield and not within your territory": no part of any alive model's base
      // in the territory (01.04)
      if (onBattlefieldPlaced(unit) && !isUnitBasePartlyInRect(unit, rect)) return true;
      continue;
    }
    let anyAlivePositioned = false;
    for (const m of arrOf(get(unit, 'models', []))) {
      if (isAlive(m) && get(m, 'position', null) !== null) {
        anyAlivePositioned = true;
        break;
      }
    }
    if (anyAlivePositioned && !isUnitPartlyInRect(unit, rect)) return true;
  }
  return false;
}

/** SMM._check_no_enemy_wholly_in_own_dz (Defend Stronghold bonus row). */
export function checkNoEnemyWhollyInOwnDz(v: SmmView, player: number): boolean {
  const zone = deploymentZonePolygonPx(v.state, player);
  if (zone.length === 0) return false;
  const opp = opponentOf(player);
  const all = units(v.state);
  for (const unitId of Object.keys(all)) {
    const unit = dictOf(all[unitId]);
    if (gdIntOf(get(unit, 'owner', 0)) !== opp) continue;
    if (isUnitExcluded(unit, [])) continue;
    if (isUnitWhollyInZone(unit, zone)) return false;
  }
  return true;
}
