// Mission awareness and secondary-mission achievability (AIDecisionMaker.gd):
// the end-of-turn redeploy verdict (:22559-22600), the 11e primary-card
// awareness and its EOG-TIMING log (:22863-22980), the T7-47 achievability
// assessors (:23140-23272 and the _count_alive_units_for_player / _assess_*
// block :23273-24086) and the T7-25 secondary awareness (:24087-24302), plus
// the small board helpers they call that no other port had yet
// (_get_closest_enemy_distance_inches :14062, _get_table_quarter /
// _get_covered_quarters :24313-24368).
//
// MissionManager (player_primary_missions, objective_control_state) is read
// from the live state's `mission_manager` dump (engine missionState, Godot's
// get_state_for_save keys); SecondaryMissionManager goes through
// c.secondaries. GameConstants.edition is always 11 here, so the
// `edition < 11` early-outs are gone.
//
// Number types: Vector2 maths is float32 (@w40k/engine/compat `vec` / `dist`),
// scalars are doubles; `str(float)` in printed text uses strFloat, and float
// values inside a str()-printed dictionary are wrapped in GodotFloat so an
// integral float prints "4.0" as Godot does.

import { dist, gdFormat, gdMax, gdMin, maxf, minf, str, strFloat, vec, type V } from '@w40k/engine/compat';
import { missionState } from '@w40k/engine/missions';
import { GodotFloat } from '@w40k/engine/rng';
import type { AiContext } from '../context.ts';
import { gdFloat, gdInt, get, isEmpty, truthy, type Dict } from '../gd.ts';
import { getParam } from '../params.ts';
import { addThinkingStep } from '../records.ts';
import { AI_CONSTS } from '../params.defaults.ts';
import { getAliveModels, getModelPosition, getUnitCentroid } from './damage.ts';
import { getOcAtPosition, unitHasModelInControlRange } from './objectives.ts';
import { BOARD_HEIGHT_PX, BOARD_WIDTH_PX, PIXELS_PER_INCH, getEnemyUnits, getObjectives, type Units } from '../util.ts';

const MAX_BATTLE_ROUNDS_AI = AI_CONSTS.MAX_BATTLE_ROUNDS_AI.value as number;
const FIX_EOG_TIMING = AI_CONSTS.FIX_EOG_TIMING.value as number;
const SECONDARY_OBJECTIVE_ZONE_BONUS = AI_CONSTS.SECONDARY_OBJECTIVE_ZONE_BONUS.value as number;
const SECONDARY_POSITIONAL_BONUS = AI_CONSTS.SECONDARY_POSITIONAL_BONUS.value as number;
const SECONDARY_CENTER_BONUS = AI_CONSTS.SECONDARY_CENTER_BONUS.value as number;
const SECONDARY_ENEMY_ZONE_PUSH_BONUS = AI_CONSTS.SECONDARY_ENEMY_ZONE_PUSH_BONUS.value as number;

const modelsOf = (u: unknown): Dict[] => get(u, 'models', []) as Dict[];
const aliveModel = (m: unknown): boolean => truthy(get(m, 'alive', true));
const metaOf = (u: unknown): Dict => get(u, 'meta', {}) as Dict;
const statsOf = (u: unknown): Dict => get(metaOf(u), 'stats', {}) as Dict;
const keywordsOf = (u: unknown): unknown[] => get(metaOf(u), 'keywords', []) as unknown[];
/** `x.to_upper()` on a keyword (Godot calls it on the String; str() covers a non-String the same way for our data). */
const upper = (kw: unknown): string => str(kw).toUpperCase();
/** `typeof(v) == TYPE_FLOAT: v = int(v)` — the while_active / display_of_might owner/status normalisation. */
const intIfFloat = (v: unknown): unknown => (typeof v === 'number' ? gdInt(v) : v);
/** `unit.get("owner", 0) != owner` (Variant numeric compare, no truncation). */
const ownerIs = (u: unknown, owner: number): boolean => get(u, 'owner', 0) === owner;
/** `snapshot.get("meta", {}).get("battle_round", snapshot.get("battle_round", 1))` */
const snapshotRound = (snapshot: Dict): number => get(get(snapshot, 'meta', {}), 'battle_round', get(snapshot, 'battle_round', 1)) as number;
/** `(player == 1 and c.y > H * 0.5) or (player == 2 and c.y < H * 0.5)` */
const inEnemyHalf = (player: number, centroid: V): boolean =>
  (player === 1 && centroid.y > BOARD_HEIGHT_PX * 0.5) || (player === 2 && centroid.y < BOARD_HEIGHT_PX * 0.5);

// ---------------------------------------------------------------- board helpers

/** _get_closest_enemy_distance_inches(pos, enemies): nearest enemy centroid in inches, -1.0 with none. */
export function getClosestEnemyDistanceInches(pos: V, enemies: Units): number {
  let minDist = Infinity;
  for (const eid of Object.keys(enemies)) {
    const ec = getUnitCentroid(enemies[eid]);
    if (ec !== null) {
      const d = dist(pos, ec) / PIXELS_PER_INCH;
      minDist = gdMin(minDist, d);
    }
  }
  return minDist !== Infinity ? minDist : -1.0;
}

/** _get_table_quarter(pos): 0 top-left, 1 top-right, 2 bottom-left, 3 bottom-right. */
export function getTableQuarter(pos: V): number {
  const midX = BOARD_WIDTH_PX / 2.0;
  const midY = BOARD_HEIGHT_PX / 2.0;
  if (pos.x < midX) return pos.y < midY ? 0 : 2;
  return pos.y < midY ? 1 : 3;
}

/** _get_covered_quarters(units, player): [q0..q3] — a unit counts when every alive model is wholly in one quarter and >6" (base edge) from the centre. */
export function getCoveredQuarters(units: Units, player: number): boolean[] {
  const quarters = [false, false, false, false];
  const boardCenter = vec(BOARD_WIDTH_PX / 2.0, BOARD_HEIGHT_PX / 2.0);
  const minEdgePx = 6.0 * PIXELS_PER_INCH;
  for (const unitId of Object.keys(units)) {
    const unit = units[unitId];
    if (!ownerIs(unit, player)) continue;
    if (truthy(get(get(unit, 'flags', {}), 'battle_shocked', false))) continue;
    let isAircraft = false;
    for (const kw of keywordsOf(unit)) {
      if (upper(kw) === 'AIRCRAFT') { isAircraft = true; break; }
    }
    if (isAircraft) continue;
    let unitQuarter = -1;
    let qualifies = true;
    let anyAlive = false;
    for (const model of getAliveModels(unit)) {
      const pos = getModelPosition(model);
      if (pos === null) { qualifies = false; break; }
      anyAlive = true;
      const q = getTableQuarter(pos);
      if (unitQuarter === -1) unitQuarter = q;
      else if (q !== unitQuarter) { qualifies = false; break; }
      const baseRadiusPx = (gdFloat(get(model, 'base_mm', 32)) / 2.0) * (PIXELS_PER_INCH / 25.4);
      if (dist(pos, boardCenter) - baseRadiusPx <= minEdgePx) { qualifies = false; break; }
    }
    if (qualifies && anyAlive && unitQuarter >= 0) quarters[unitQuarter] = true;
  }
  return quarters;
}

// ---------------------------------------------------------------- end-of-turn redeploy

/** _evaluate_end_turn_redeploy(snapshot, unit, unit_id, owner): From Golden Light-style redeploy verdict {use, reason}. */
export function evaluateEndTurnRedeploy(c: AiContext, snapshot: Dict, unit: Dict, _unitId: string, owner: number): { use: boolean; reason: string } {
  const centroid = getUnitCentroid(unit);
  if (centroid === null) return { use: false, reason: 'declining redeploy — no position data' };
  const objectives = getObjectives(snapshot);
  let nearestObjDistPx = Infinity;
  for (const objPos of objectives) {
    const d = dist(centroid, objPos);
    if (d < nearestObjDistPx) nearestObjDistPx = d;
    // OBJ-GAP-2: terrain-aware "on the objective".
    if (unitHasModelInControlRange(c, unit, objPos)) {
      return { use: false, reason: 'declining From Golden Light — holding an objective (board OC beats a re-drop)' };
    }
  }
  const battleRound = snapshotRound(snapshot);
  const enemies = getEnemyUnits(snapshot, owner);
  const nearestEnemyIn = getClosestEnemyDistanceInches(centroid, enemies);
  let totalW = 0.0;
  let remW = 0.0;
  for (const m of modelsOf(unit)) {
    const mw = gdFloat(get(m, 'wounds', 1));
    totalW += mw;
    if (aliveModel(m)) remW += gdFloat(get(m, 'current_wounds', mw));
  }
  const woundsFrac = totalW > 0.0 ? remW / totalW : 1.0;
  if (nearestEnemyIn >= 0.0 && nearestEnemyIn <= 12.0 && woundsFrac <= 0.5) {
    return { use: true, reason: gdFormat('From Golden Light escape — %d%% wounds left, enemies %.0f" away', [gdInt(woundsFrac * 100.0), nearestEnemyIn]) };
  }
  if (nearestObjDistPx / PIXELS_PER_INCH > 15.0 && battleRound <= 3) {
    return { use: true, reason: gdFormat('From Golden Light reposition — %.0f" from the nearest objective, a reserve re-drop lands closer', [nearestObjDistPx / PIXELS_PER_INCH]) };
  }
  return { use: false, reason: gdFormat('declining From Golden Light — positioned fine (nearest objective %.1f", %d%% wounds)', [
    nearestObjDistPx / PIXELS_PER_INCH, gdInt(woundsFrac * 100.0)]) };
}

// ---------------------------------------------------------------- 11e primary awareness

/** The rule-type -> awareness-term share used by _build_primary_awareness and _eog_timing_log_terms. */
const OBJECTIVE_RULES = new Set(['hold_min', 'per_objective', 'per_new_objective', 'hold_new']);
const CENTRAL_RULES = new Set(['hold_central', 'hold_central_plus_nml']);
const KILL_RULES = new Set(['destroyed_min', 'destroyed_per_unit', 'killed_more_than_opponent_last_turn',
  'destroyed_started_on_objective', 'destroyed_near_central', 'destroyed_in_terrain_area']);

/** _build_primary_awareness(snapshot, player): positional / kill biases from the player's own 11e primary card. */
export function buildPrimaryAwareness(c: AiContext, snapshot: Dict, player: number): Dict {
  const awareness: Dict = {
    card_name: '',
    objective_pressure: 0.0,
    enemy_home_bonus: 0.0,
    central_bonus: 0.0,
    hold_home_required: false,
    kill_pressure: false,
    quarters: false,
    active_rules: 0,
    vp_rules: [] as Dict[],
  };
  const card = get(missionState(c.gameState.state).player_primary_missions, String(player), {}) as Dict;
  if (isEmpty(card)) return awareness;

  awareness.card_name = get(card, 'name', get(card, 'id', '?'));
  const battleRound = snapshotRound(snapshot);
  const ruleNotes: string[] = [];
  // EOG-TIMING: an end-of-battle rule is held back before the last round.
  const eogHold = getParam(c.mem, 'FIX_EOG_TIMING', FIX_EOG_TIMING) >= 0.5 && gdInt(battleRound) < MAX_BATTLE_ROUNDS_AI;
  const eogWithheld: Dict[] = [];
  const vpRules = awareness.vp_rules as Dict[];

  for (const rule of get(card, 'rules', []) as Dict[]) {
    const rounds = get(rule, 'rounds', [1, 5]) as unknown[];
    const activeNow = battleRound >= gdInt(rounds[0]) && battleRound <= gdInt(rounds[1]);
    const scoresNext = str(get(rule, 'when', 'command')) === 'command'
      && battleRound + 1 >= gdInt(rounds[0]) && battleRound + 1 <= gdInt(rounds[1]);
    if (!activeNow && !scoresNext) continue;
    if (eogHold && str(get(rule, 'when', 'command')) === 'eog') {
      eogWithheld.push(rule);
      continue;
    }
    awareness.active_rules = (awareness.active_rules as number) + 1;
    vpRules.push(rule);
    const vp = gdFloat(get(rule, 'vp', get(rule, 'vp_per', 0)));
    const type = str(get(rule, 'type', ''));
    const when = get(rule, 'when', '?');
    if (OBJECTIVE_RULES.has(type)) {
      awareness.objective_pressure = (awareness.objective_pressure as number) + maxf(2.0, vp);
      ruleNotes.push(gdFormat('%s (%s VP, %s)', [get(rule, 'type', null), strFloat(vp), when]));
      if (truthy(get(rule, 'require_hold_home', false))) awareness.hold_home_required = true;
    } else if (type === 'hold_more') {
      awareness.objective_pressure = (awareness.objective_pressure as number) + maxf(2.0, vp) * 1.2;
      ruleNotes.push(gdFormat('hold MORE than opponent (%s VP, %s)', [strFloat(vp), when]));
    } else if (type === 'hold_enemy_home') {
      awareness.enemy_home_bonus = (awareness.enemy_home_bonus as number) + maxf(4.0, vp * 1.5);
      ruleNotes.push(gdFormat('hold ENEMY HOME (%s VP, %s)', [strFloat(vp), when]));
    } else if (CENTRAL_RULES.has(type)) {
      awareness.central_bonus = (awareness.central_bonus as number) + maxf(3.0, vp);
      ruleNotes.push(gdFormat('hold CENTRE (%s VP, %s)', [strFloat(vp), when]));
    } else if (KILL_RULES.has(type)) {
      awareness.kill_pressure = true;
      ruleNotes.push(gdFormat('kill-based: %s (%s VP)', [get(rule, 'type', null), strFloat(vp)]));
    } else if (type === 'quarters') {
      awareness.quarters = true;
      ruleNotes.push(gdFormat('table quarters (%s VP)', [strFloat(vp)]));
    } else {
      // Marker/action mechanics auto-resolve in MissionManager; generic objective pressure.
      awareness.objective_pressure = (awareness.objective_pressure as number) + 1.0;
      ruleNotes.push(gdFormat('%s (auto-resolved mechanic)', [get(rule, 'type', '?')]));
    }
  }

  if (eogWithheld.length > 0) {
    awareness.eog_withheld = eogWithheld;
    eogTimingLogTerms(c, awareness, eogWithheld, player, gdInt(battleRound));
  }

  if ((awareness.active_rules as number) > 0) {
    addThinkingStep(c.mem, gdFormat("Primary '%s' this round: %s", [awareness.card_name, ruleNotes.join('; ')]));
    if (awareness.hold_home_required) addThinkingStep(c.mem, '  → my home objective must stay held for the per-objective bonus');
  }
  return awareness;
}

/** _eog_timing_log_terms(awareness, withheld, player, battle_round): one [FIX_EOG_TIMING] line per awareness term the held-back rules change (log only). */
export function eogTimingLogTerms(c: AiContext, awareness: Dict, withheld: readonly Dict[], player: number, battleRound: number): void {
  const oldTerms: { [k: string]: number } = {
    objective_pressure: gdFloat(awareness.objective_pressure),
    enemy_home_bonus: gdFloat(awareness.enemy_home_bonus),
    central_bonus: gdFloat(awareness.central_bonus),
  };
  for (const rule of withheld) {
    const vp = gdFloat(get(rule, 'vp', get(rule, 'vp_per', 0)));
    const type = str(get(rule, 'type', ''));
    if (OBJECTIVE_RULES.has(type)) oldTerms.objective_pressure += maxf(2.0, vp);
    else if (type === 'hold_more') oldTerms.objective_pressure += maxf(2.0, vp) * 1.2;
    else if (type === 'hold_enemy_home') oldTerms.enemy_home_bonus += maxf(4.0, vp * 1.5);
    else if (CENTRAL_RULES.has(type)) oldTerms.central_bonus += maxf(3.0, vp);
    else if (KILL_RULES.has(type) || type === 'quarters') { /* pass */ }
    else oldTerms.objective_pressure += 1.0;
  }
  for (const term of Object.keys(oldTerms)) {
    const newV = gdFloat(awareness[term]);
    if (Math.abs(oldTerms[term] - newV) > 0.001) {
      c.log(gdFormat("AIDecisionMaker: [FIX_EOG_TIMING] P%d '%s' R%d %s old=%.1f new=%.1f", [
        player, str(awareness.card_name), battleRound, term, oldTerms[term], newV]));
    }
  }
}

// ---------------------------------------------------------------- T7-47 achievability

/** _evaluate_mission_achievability(snapshot, mission, player, battle_round): 0.0 (impossible) .. 1.0 (easily achievable). */
export function evaluateMissionAchievability(c: AiContext, snapshot: Dict, mission: Dict, player: number, battleRound: number): number {
  const missionId = get(mission, 'id', '');
  const scoring = get(mission, 'scoring', {});
  const timing = get(scoring, 'when', '');
  const opponent = player === 1 ? 2 : 1;
  const units = get(snapshot, 'units', {}) as Units;

  // While-active missions (No Prisoners, Overwhelming Force) score passively on kills (T18-1 / T19-4).
  if (timing === 'while_active') {
    const enemyAlive = countAliveUnitsForPlayer(units, opponent);
    if (enemyAlive === 0) return 0.0;
    if (battleRound <= 2) return 0.75;
    let enemyDestroyedCount = 0;
    let enemyBelowHalf = 0;
    for (const uid of Object.keys(units)) {
      const u = units[uid];
      const owner = intIfFloat(get(u, 'owner', -1));
      if (owner === opponent) {
        const status = intIfFloat(get(u, 'status', 0)) as number;
        // Godot's comment says "DESTROYED or later"; UnitStatus 3 is MOVED (kept as is).
        // GODOT DEFECT AI4-1: status 3 is MOVED, not destroyed (.llm/godot-defects-copied.md).
        if (status >= 3) {
          enemyDestroyedCount += 1;
        } else {
          let aliveM = 0;
          let totalM = 0;
          for (const m of modelsOf(u)) {
            totalM += 1;
            if (aliveModel(m)) aliveM += 1;
          }
          if (totalM > 0 && aliveM > 0 && aliveM * 2 < totalM) enemyBelowHalf += 1;
        }
      }
    }
    if (enemyDestroyedCount === 0 && battleRound >= 3) {
      if (enemyBelowHalf >= 1) {
        c.log(gdFormat('AIDecisionMaker: [WHILE-ACTIVE] %s — 0 kills but %d enemy units below half-strength, keeping R%d', [missionId, enemyBelowHalf, battleRound]));
        return 0.40;
      }
      c.log(gdFormat('AIDecisionMaker: [WHILE-ACTIVE] %s achievability reduced — 0 enemy units destroyed by R%d', [missionId, battleRound]));
      return 0.15;
    } else if (enemyDestroyedCount >= 1) {
      return 0.85;
    }
    return 0.75;
  }

  // Pending interaction missions haven't been set up yet — keep them.
  if (truthy(get(mission, 'pending_interaction', false))) return 0.5;

  switch (missionId) {
    // --- POSITIONAL MISSIONS ---
    case 'behind_enemy_lines': return assessBehindEnemyLines(units, player);
    case 'engage_on_all_fronts': return assessEngageOnAllFronts(units, player);
    case 'area_denial': return assessAreaDenial(units, player, opponent);
    case 'display_of_might': return assessDisplayOfMight(units, player, opponent);
    // --- OBJECTIVE MISSIONS ---
    case 'storm_hostile_objective': return assessStormHostile(units, snapshot, player);
    case 'defend_stronghold': return assessDefendStronghold(units, snapshot, player);
    case 'secure_no_mans_land': return assessSecureNml(units, snapshot, player);
    case 'a_tempting_target': return assessTemptingTarget(c, mission, player);
    case 'extend_battle_lines': return assessExtendBattleLines(units, snapshot, player);
    // --- KILL MISSIONS ---
    case 'assassination': return assessAssassination(units, opponent);
    case 'bring_it_down': return assessBringItDown(units, opponent);
    case 'cull_the_horde': return assessCullTheHorde(units, opponent);
    case 'marked_for_death': return assessMarkedForDeath(units, mission);
    case 'no_prisoners':
    case 'overwhelming_force':
      return 1.0;
    // --- ACTION MISSIONS ---
    case 'establish_locus':
    case 'cleanse':
    case 'deploy_teleport_homer':
      return assessActionMission(units, player);
    // --- 11e (GDM 2026) CARDS ---
    case 'a_grievous_blow': return assessGrievousBlow(units, opponent);
    case 'forward_position': return assessForwardPosition(units, snapshot, player);
    case 'burden_of_trust': return assessBurdenOfTrust(c, units, snapshot, player);
    case 'centre_ground': return assessAreaDenial(units, player, opponent);
    case 'beacon': return assessBeacon(c, units, player);
    case 'outflank': return assessOutflank(units, player);
    case 'plunder': return assessActionMission(units, player);
    default:
      // Unknown mission — don't discard what we don't understand.
      return 0.5;
  }
}

/** _count_alive_units_for_player(units, owner): units with at least one alive model. */
export function countAliveUnitsForPlayer(units: Units, owner: number): number {
  let count = 0;
  for (const unitId of Object.keys(units)) {
    const unit = units[unitId];
    if (!ownerIs(unit, owner)) continue;
    if (modelsOf(unit).some(aliveModel)) count += 1;
  }
  return count;
}

/** _assess_behind_enemy_lines(units, player) */
export function assessBehindEnemyLines(units: Units, player: number): number {
  const alive = countAliveUnitsForPlayer(units, player);
  if (alive === 0) return 0.0;
  if (alive <= 1) return 0.05;
  const enemyZoneCenter = player === 1
    ? vec(32.0 * PIXELS_PER_INCH, 48.0 * PIXELS_PER_INCH)
    : vec(12.0 * PIXELS_PER_INCH, 12.0 * PIXELS_PER_INCH);
  let unitsVeryClose = 0;
  let unitsInRange = 0;
  for (const unitId of Object.keys(units)) {
    const unit = units[unitId];
    if (!ownerIs(unit, player)) continue;
    if (getAliveModels(unit).length === 0) continue;
    const centroid = getUnitCentroid(unit);
    if (centroid === null) continue;
    const d = dist(centroid, enemyZoneCenter) / PIXELS_PER_INCH;
    if (d < 12.0) unitsVeryClose += 1;
    else if (d < 24.0) unitsInRange += 1;
  }
  if (unitsVeryClose >= 2) return 0.7;
  else if (unitsVeryClose >= 1) return 0.45;
  else if (unitsInRange >= 2) return 0.25;
  else if (unitsInRange >= 1) return 0.15;
  return 0.05;
}

/** _assess_engage_on_all_fronts(units, player) */
export function assessEngageOnAllFronts(units: Units, player: number): number {
  const alive = countAliveUnitsForPlayer(units, player);
  if (alive < 2) return 0.05;
  let coveredCount = 0;
  for (const isCovered of getCoveredQuarters(units, player)) if (isCovered) coveredCount += 1;
  if (coveredCount >= 3) return 0.8;
  if (coveredCount >= 2 && alive >= 4) return 0.6;
  if (alive >= 4) return 0.5;
  if (alive < 3) return 0.2;
  return 0.4;
}

/** _assess_area_denial(units, player, opponent) (also Centre Ground) */
export function assessAreaDenial(units: Units, player: number, opponent: number): number {
  const alive = countAliveUnitsForPlayer(units, player);
  const enemyAlive = countAliveUnitsForPlayer(units, opponent);
  if (alive === 0) return 0.0;
  if (enemyAlive === 0) return 1.0;
  const boardCenter = vec(BOARD_WIDTH_PX / 2.0, BOARD_HEIGHT_PX / 2.0);
  let enemiesNearCenter = 0;
  let friendliesNearCenter = 0;
  for (const unitId of Object.keys(units)) {
    const unit = units[unitId];
    const owner = get(unit, 'owner', 0);
    if (isEmpty(get(unit, 'models', []))) continue;
    const centroid = getUnitCentroid(unit);
    if (centroid === null) continue;
    const d = dist(centroid, boardCenter) / PIXELS_PER_INCH;
    if (d <= 12.0) {
      if (owner === opponent) enemiesNearCenter += 1;
      else if (owner === player) friendliesNearCenter += 1;
    }
  }
  if (enemiesNearCenter >= 3) {
    if (friendliesNearCenter >= enemiesNearCenter) return 0.30;
    return 0.15;
  } else if (enemiesNearCenter >= 2) {
    if (friendliesNearCenter >= enemiesNearCenter + 1) return 0.40;
    return 0.25;
  } else if (enemiesNearCenter >= 1) {
    if (friendliesNearCenter >= 2) return 0.45;
    return 0.35;
  }
  return 0.55;
}

/** _assess_display_of_might(units, player, opponent) */
export function assessDisplayOfMight(units: Units, player: number, opponent: number): number {
  const alive = countAliveUnitsForPlayer(units, player);
  const enemyAlive = countAliveUnitsForPlayer(units, opponent);
  if (alive === 0) return 0.0;
  if (enemyAlive === 0) return 1.0;
  let largeUnitCount = 0;
  let smallUnitCount = 0;
  for (const uid of Object.keys(units)) {
    const u = units[uid];
    if (intIfFloat(get(u, 'owner', -1)) !== player) continue;
    const aliveModels = getAliveModels(u).length;
    if (aliveModels >= 10) largeUnitCount += 1;
    else if (aliveModels > 0) smallUnitCount += 1;
  }
  if (largeUnitCount >= 3) return 0.30;
  const unitAdvantage = alive - enemyAlive;
  if (unitAdvantage >= 3 && smallUnitCount >= 3) return 0.60;
  else if (alive >= enemyAlive) return 0.45;
  return 0.25;
}

const boardObjectives = (snapshot: Dict): Dict[] => get(get(snapshot, 'board', {}), 'objectives', []) as Dict[];

/** _assess_storm_hostile(units, snapshot, player) */
export function assessStormHostile(units: Units, snapshot: Dict, player: number): number {
  const alive = countAliveUnitsForPlayer(units, player);
  if (alive === 0) return 0.0;
  if (isEmpty(boardObjectives(snapshot))) return 0.0;
  if (alive >= 6) return 0.70;
  else if (alive >= 4) return 0.60;
  return 0.45;
}

/** _assess_defend_stronghold(units, snapshot, player) */
export function assessDefendStronghold(units: Units, snapshot: Dict, player: number): number {
  const alive = countAliveUnitsForPlayer(units, player);
  if (alive === 0) return 0.0;
  const playerZone = `player${player}`;
  let homeObjectives = 0;
  for (const obj of boardObjectives(snapshot)) if (get(obj, 'zone', '') === playerZone) homeObjectives += 1;
  if (homeObjectives === 0) return 0.0;
  return 0.7;
}

/** _assess_secure_nml(units, snapshot, player) */
export function assessSecureNml(units: Units, snapshot: Dict, player: number): number {
  const alive = countAliveUnitsForPlayer(units, player);
  if (alive === 0) return 0.0;
  let nmlCount = 0;
  for (const obj of boardObjectives(snapshot)) if (get(obj, 'zone', '') === 'no_mans_land') nmlCount += 1;
  if (nmlCount === 0) return 0.0;
  let totalOc = 0;
  for (const uid of Object.keys(units)) {
    const u = units[uid];
    if (!ownerIs(u, player)) continue;
    if (getAliveModels(u).length === 0) continue;
    const s = statsOf(u);
    totalOc += gdInt(get(s, 'objective_control', get(s, 'oc', 1)));
  }
  if (totalOc >= 10) return 0.70;
  else if (totalOc >= 6) return 0.60;
  else if (alive >= 4) return 0.55;
  return 0.45;
}

/** _assess_tempting_target(mission, player): MissionManager.objective_control_state of the chosen objective. */
export function assessTemptingTarget(c: AiContext, mission: Dict, player: number): number {
  const targetId = get(get(mission, 'mission_data', {}), 'tempting_target_id', '');
  if (targetId === '') return 0.3;
  // `"objective_control_state" in mission_mgr` is always true for the live manager.
  const controller = get(missionState(c.gameState.state).objective_control_state, str(targetId), 0);
  if (controller === player) return 0.8;
  else if (controller === 0) return 0.5;
  return 0.3;
}

/** _assess_extend_battle_lines(units, snapshot, player) */
export function assessExtendBattleLines(units: Units, snapshot: Dict, player: number): number {
  const alive = countAliveUnitsForPlayer(units, player);
  if (alive < 2) return 0.05;
  const playerZone = `player${player}`;
  let hasHome = false;
  let hasNml = false;
  for (const obj of boardObjectives(snapshot)) {
    if (get(obj, 'zone', '') === playerZone) hasHome = true;
    else if (get(obj, 'zone', '') === 'no_mans_land') hasNml = true;
  }
  if (!hasHome || !hasNml) return 0.0;
  if (alive >= 6) return 0.70;
  else if (alive >= 4) return 0.60;
  return 0.45;
}

/** _assess_assassination(units, opponent) */
export function assessAssassination(units: Units, opponent: number): number {
  let hasAliveCharacter = false;
  for (const unitId of Object.keys(units)) {
    const unit = units[unitId];
    if (!ownerIs(unit, opponent)) continue;
    let isChar = false;
    for (const kw of keywordsOf(unit)) {
      if (upper(kw) === 'CHARACTER') { isChar = true; break; }
    }
    if (!isChar) continue;
    if (modelsOf(unit).some(aliveModel)) hasAliveCharacter = true;
    if (hasAliveCharacter) break;
  }
  if (!hasAliveCharacter) return 0.0;
  return 0.6;
}

/** _assess_bring_it_down(units, opponent) */
export function assessBringItDown(units: Units, opponent: number): number {
  let targetCount = 0;
  let easiestWounds = 999;
  for (const unitId of Object.keys(units)) {
    const unit = units[unitId];
    if (!ownerIs(unit, opponent)) continue;
    let isTarget = false;
    for (const kw of keywordsOf(unit)) {
      const k = upper(kw);
      if (k === 'MONSTER' || k === 'VEHICLE') { isTarget = true; break; }
    }
    if (!isTarget) continue;
    const aliveModels = getAliveModels(unit);
    if (aliveModels.length === 0) continue;
    targetCount += 1;
    const woundsPer = gdInt(get(statsOf(unit), 'wounds', 1));
    const totalWounds = aliveModels.length * woundsPer;
    if (totalWounds < easiestWounds) easiestWounds = totalWounds;
  }
  if (targetCount === 0) return 0.0;
  if (easiestWounds >= 14) return 0.10;
  else if (easiestWounds >= 10) return 0.20;
  else if (easiestWounds >= 6) return 0.35;
  return 0.50;
}

/** `unit.get("meta", {}).get("starting_strength", unit.get("models", []).size())` */
const startingStrength = (unit: Dict): number => get(metaOf(unit), 'starting_strength', modelsOf(unit).length) as number;

/** _assess_cull_the_horde(units, opponent) */
export function assessCullTheHorde(units: Units, opponent: number): number {
  let targetCount = 0;
  let easiestTargetAlive = 999;
  for (const unitId of Object.keys(units)) {
    const unit = units[unitId];
    if (!ownerIs(unit, opponent)) continue;
    let isInfantry = false;
    for (const kw of keywordsOf(unit)) {
      if (upper(kw) === 'INFANTRY') { isInfantry = true; break; }
    }
    if (!isInfantry) continue;
    if (startingStrength(unit) < 13) continue;
    let aliveCount = 0;
    for (const model of modelsOf(unit)) if (aliveModel(model)) aliveCount += 1;
    if (aliveCount > 0) {
      targetCount += 1;
      if (aliveCount < easiestTargetAlive) easiestTargetAlive = aliveCount;
    }
  }
  if (targetCount === 0) return 0.0;
  if (easiestTargetAlive <= 5) return 0.6;
  else if (easiestTargetAlive <= 10) return 0.3;
  return 0.15;
}

/** _assess_grievous_blow(units, opponent): 11e 'A Grievous Blow' (Starting Strength 13+, any keyword). */
export function assessGrievousBlow(units: Units, opponent: number): number {
  let targetCount = 0;
  let easiestTargetAlive = 999;
  for (const unitId of Object.keys(units)) {
    const unit = units[unitId];
    if (!ownerIs(unit, opponent)) continue;
    if (startingStrength(unit) < 13) continue;
    let aliveCount = 0;
    for (const model of modelsOf(unit)) if (aliveModel(model)) aliveCount += 1;
    if (aliveCount > 0) {
      targetCount += 1;
      easiestTargetAlive = Math.min(easiestTargetAlive, aliveCount);
    }
  }
  if (targetCount === 0) return 0.0;
  if (easiestTargetAlive <= 5) return 0.6;
  else if (easiestTargetAlive <= 10) return 0.35;
  return 0.2;
}

/** _assess_forward_position(units, snapshot, player): 11e 'Forward Position'. */
export function assessForwardPosition(units: Units, _snapshot: Dict, player: number): number {
  let forwardUnits = 0;
  let totalAlive = 0;
  for (const unitId of Object.keys(units)) {
    const unit = units[unitId];
    if (!ownerIs(unit, player)) continue;
    if (getAliveModels(unit).length === 0) continue;
    totalAlive += 1;
    const centroid = getUnitCentroid(unit);
    if (centroid === null) continue;
    if (inEnemyHalf(player, centroid)) forwardUnits += 1;
  }
  if (totalAlive === 0) return 0.0;
  if (forwardUnits >= 2) return 0.8;
  else if (forwardUnits === 1) return 0.55;
  return 0.35;
}

/** _assess_burden_of_trust(units, snapshot, player): 11e 'Burden of Trust' — objectives we out-OC right now. */
export function assessBurdenOfTrust(c: AiContext, units: Units, snapshot: Dict, player: number): number {
  const objectives = getObjectives(snapshot);
  if (objectives.length === 0) return 0.2;
  let held = 0;
  for (const objPos of objectives) {
    const ourOc = getOcAtPosition(c, objPos, units, player, true);
    const theirOc = getOcAtPosition(c, objPos, units, player, false);
    if (ourOc > theirOc && ourOc > 0) held += 1;
  }
  if (held >= 2) return 0.85;
  else if (held === 1) return 0.6;
  return 0.3;
}

/** _assess_beacon(units, player): 11e 'Beacon' — the designated beacon unit forward (SecondaryMissionManager active cards). */
export function assessBeacon(c: AiContext, units: Units, player: number): number {
  let beaconId = '';
  for (const mission of c.secondaries.getActiveMissions(player) as Dict[]) {
    if (get(mission, 'id', '') === 'beacon') {
      beaconId = str(get(get(mission, 'mission_data', {}), 'beacon_unit_id', ''));
      break;
    }
  }
  let best = 0.0;
  for (const unitId of Object.keys(units)) {
    if (beaconId !== '' && unitId !== beaconId) continue;
    const unit = units[unitId];
    if (!ownerIs(unit, player)) continue;
    const alive = getAliveModels(unit);
    if (alive.length === 0) continue;
    const centroid = getUnitCentroid(unit);
    if (centroid === null) continue;
    if (inEnemyHalf(player, centroid)) {
      best = maxf(best, 0.5 + minf(0.35, alive.length * 0.05));
    } else if (beaconId !== '') {
      best = maxf(best, 0.4);
    }
  }
  if (best > 0.0) return best;
  if (beaconId !== '') return 0.0;
  return 0.4;
}

/** _assess_outflank(units, player): 11e 'Outflank'. */
export function assessOutflank(units: Units, player: number): number {
  let nearEdges = 0;
  let mobileUnits = 0;
  for (const unitId of Object.keys(units)) {
    const unit = units[unitId];
    if (!ownerIs(unit, player)) continue;
    if (getAliveModels(unit).length === 0) continue;
    const moveIn = gdFloat(get(statsOf(unit), 'move', 6));
    if (moveIn >= 8.0) mobileUnits += 1;
    const centroid = getUnitCentroid(unit);
    if (centroid === null) continue;
    const edgeDistIn = minf(centroid.x, BOARD_WIDTH_PX - centroid.x) / PIXELS_PER_INCH;
    if (edgeDistIn <= 6.0 && inEnemyHalf(player, centroid)) nearEdges += 1;
  }
  if (nearEdges >= 2) return 0.85;
  else if (nearEdges === 1) return 0.6;
  else if (mobileUnits >= 2) return 0.45;
  return 0.25;
}

/** _assess_marked_for_death(units, mission) */
export function assessMarkedForDeath(units: Units, mission: Dict): number {
  const missionData = get(mission, 'mission_data', {});
  const alphaTargets = get(missionData, 'alpha_targets', []) as unknown[];
  const gammaTarget = get(missionData, 'gamma_target', '');
  if (isEmpty(alphaTargets) && gammaTarget === '') return 0.15;

  let alphaAlive = 0;
  let gammaAlive = false;
  let weakestAlphaPct = 1.0;
  const unitAt = (id: unknown): Dict => (typeof id === 'string' ? get(units, id, {}) : {}) as Dict;
  for (const targetId of alphaTargets) {
    const unit = unitAt(targetId);
    if (isEmpty(unit)) continue;
    let aliveModels = 0;
    let totalModels = 0;
    for (const model of modelsOf(unit)) {
      totalModels += 1;
      if (aliveModel(model)) aliveModels += 1;
    }
    if (aliveModels > 0) {
      alphaAlive += 1;
      const pct = aliveModels / gdMax(totalModels, 1);
      if (pct < weakestAlphaPct) weakestAlphaPct = pct;
    }
  }
  if (gammaTarget !== '') {
    if (modelsOf(unitAt(gammaTarget)).some(aliveModel)) gammaAlive = true;
  }
  if (alphaAlive === 0 && !gammaAlive) return 0.0;
  if (alphaAlive > 0 && weakestAlphaPct <= 0.3) return 0.7;
  if (alphaAlive > 0 && weakestAlphaPct <= 0.5) return 0.55;
  if (alphaAlive > 0) return 0.45;
  if (gammaAlive) return 0.35;
  return 0.0;
}

/** _assess_action_mission(units, player): Establish Locus / Cleanse / Deploy Teleport Homer / Plunder. */
export function assessActionMission(units: Units, player: number): number {
  if (countAliveUnitsForPlayer(units, player) === 0) return 0.0;
  return 0.65;
}

// ---------------------------------------------------------------- T7-25 secondary awareness

/** str(Dictionary of float bonuses) as Godot prints it (every value is a float). */
function strFloatDict(d: Dict): string {
  const out: { [k: string]: unknown } = {};
  for (const k of Object.keys(d)) out[k] = typeof d[k] === 'number' ? new GodotFloat(d[k] as number) : d[k];
  return str(out);
}

/** _build_secondary_awareness(snapshot, player): positioning hints from the player's active secondary cards. */
export function buildSecondaryAwareness(c: AiContext, _snapshot: Dict, player: number): Dict {
  const awareness: Dict = {
    objective_zone_bonuses: {} as Dict,
    kill_keywords: [] as string[],
    spread_needed: false,
    center_priority: 0.0,
    enemy_zone_push: 0.0,
    nml_priority: 0.0,
    defend_home: 0.0,
    active_mission_ids: [] as unknown[],
    vp_objective_hints: [] as Dict[],
  };
  const sm = c.secondaries;
  if (!sm.isInitialized(player)) {
    c.log('AIDecisionMaker: [T7-25] SecondaryMissionManager not available for awareness build');
    return awareness;
  }
  const activeMissions = sm.getActiveMissions(player) as Dict[];
  if (activeMissions.length === 0) {
    c.log('AIDecisionMaker: [T7-25] No active secondary missions');
    return awareness;
  }

  const opponent = player === 1 ? 2 : 1;
  const playerZone = `player${player}`;
  const enemyZone = `player${opponent}`;
  const m = c.mem;
  const zb = awareness.objective_zone_bonuses as Dict;
  const kk = awareness.kill_keywords as string[];
  const hints = awareness.vp_objective_hints as Dict[];
  /** objective_zone_bonuses[zone] = objective_zone_bonuses.get(zone, 0.0) + delta (delta evaluated after the read, as in Godot). */
  const addZone = (zone: string, delta: () => number): void => {
    const cur = gdFloat(get(zb, zone, 0.0));
    zb[zone] = cur + delta();
  };
  const num = (k: string): number => awareness[k] as number;

  for (const mission of activeMissions) {
    const missionId = get(mission, 'id', '');
    (awareness.active_mission_ids as unknown[]).push(missionId);

    switch (missionId) {
      // --- POSITIONAL MISSIONS ---
      case 'behind_enemy_lines':
        awareness.enemy_zone_push = getParam(m, 'SECONDARY_ENEMY_ZONE_PUSH_BONUS', SECONDARY_ENEMY_ZONE_PUSH_BONUS);
        addZone(enemyZone, () => getParam(m, 'SECONDARY_POSITIONAL_BONUS', SECONDARY_POSITIONAL_BONUS));
        c.log(`AIDecisionMaker: [T7-25] Behind Enemy Lines active — pushing toward ${enemyZone} zone`);
        break;
      case 'engage_on_all_fronts':
        awareness.spread_needed = true;
        c.log('AIDecisionMaker: [T7-25] Engage on All Fronts active — spreading units across quarters');
        break;
      case 'area_denial':
        awareness.center_priority = getParam(m, 'SECONDARY_CENTER_BONUS', SECONDARY_CENTER_BONUS);
        c.log('AIDecisionMaker: [T7-25] Area Denial active — prioritizing center positioning');
        break;
      case 'display_of_might':
        awareness.nml_priority = num('nml_priority') + getParam(m, 'SECONDARY_POSITIONAL_BONUS', SECONDARY_POSITIONAL_BONUS);
        addZone('no_mans_land', () => getParam(m, 'SECONDARY_OBJECTIVE_ZONE_BONUS', SECONDARY_OBJECTIVE_ZONE_BONUS));
        c.log('AIDecisionMaker: [T7-25] Display of Might active — pushing units into NML');
        break;
      // --- OBJECTIVE MISSIONS ---
      case 'storm_hostile_objective':
        addZone(enemyZone, () => getParam(m, 'SECONDARY_OBJECTIVE_ZONE_BONUS', SECONDARY_OBJECTIVE_ZONE_BONUS));
        addZone('no_mans_land', () => getParam(m, 'SECONDARY_OBJECTIVE_ZONE_BONUS', SECONDARY_OBJECTIVE_ZONE_BONUS) * 0.5);
        c.log('AIDecisionMaker: [T7-25] Storm Hostile Objective active — contesting enemy objectives');
        break;
      case 'defend_stronghold':
        awareness.defend_home = getParam(m, 'SECONDARY_OBJECTIVE_ZONE_BONUS', SECONDARY_OBJECTIVE_ZONE_BONUS);
        addZone(playerZone, () => getParam(m, 'SECONDARY_OBJECTIVE_ZONE_BONUS', SECONDARY_OBJECTIVE_ZONE_BONUS));
        hints.push({ kind: 'home', vp: 3.0, card: 'Defend Stronghold' });
        c.log('AIDecisionMaker: [T7-25] Defend Stronghold active — defending home zone objectives');
        break;
      case 'secure_no_mans_land':
        awareness.nml_priority = num('nml_priority') + getParam(m, 'SECONDARY_OBJECTIVE_ZONE_BONUS', SECONDARY_OBJECTIVE_ZONE_BONUS);
        addZone('no_mans_land', () => getParam(m, 'SECONDARY_OBJECTIVE_ZONE_BONUS', SECONDARY_OBJECTIVE_ZONE_BONUS));
        hints.push({ kind: 'nml', vp: 2.5, card: "Secure No Man's Land" });
        c.log("AIDecisionMaker: [T7-25] Secure NML active — prioritizing no man's land objectives");
        break;
      case 'a_tempting_target':
        addZone('no_mans_land', () => getParam(m, 'SECONDARY_OBJECTIVE_ZONE_BONUS', SECONDARY_OBJECTIVE_ZONE_BONUS));
        hints.push({ kind: 'nml', vp: 2.0, card: 'A Tempting Target' });
        c.log('AIDecisionMaker: [T7-25] A Tempting Target active — contesting NML objectives');
        break;
      case 'extend_battle_lines':
        awareness.defend_home = gdMax(num('defend_home'), getParam(m, 'SECONDARY_OBJECTIVE_ZONE_BONUS', SECONDARY_OBJECTIVE_ZONE_BONUS) * 0.8);
        awareness.nml_priority = num('nml_priority') + getParam(m, 'SECONDARY_OBJECTIVE_ZONE_BONUS', SECONDARY_OBJECTIVE_ZONE_BONUS) * 0.8;
        addZone(playerZone, () => getParam(m, 'SECONDARY_OBJECTIVE_ZONE_BONUS', SECONDARY_OBJECTIVE_ZONE_BONUS) * 0.8);
        addZone('no_mans_land', () => getParam(m, 'SECONDARY_OBJECTIVE_ZONE_BONUS', SECONDARY_OBJECTIVE_ZONE_BONUS) * 0.8);
        c.log('AIDecisionMaker: [T7-25] Extend Battle Lines active — defending home + NML');
        break;
      // --- KILL MISSIONS ---
      case 'assassination':
        if (!kk.includes('CHARACTER')) kk.push('CHARACTER');
        c.log('AIDecisionMaker: [T7-25] Assassination active — targeting CHARACTER units');
        break;
      case 'bring_it_down':
        if (!kk.includes('VEHICLE')) kk.push('VEHICLE');
        if (!kk.includes('MONSTER')) kk.push('MONSTER');
        c.log('AIDecisionMaker: [T7-25] Bring it Down active — targeting VEHICLE/MONSTER units');
        break;
      case 'cull_the_horde':
        if (!kk.includes('INFANTRY')) kk.push('INFANTRY');
        c.log('AIDecisionMaker: [T7-25] Cull the Horde active — targeting large INFANTRY units');
        break;
      case 'marked_for_death': {
        const mfdData = get(mission, 'mission_data', {});
        const mfdAlpha = get(mfdData, 'alpha_targets', []) as unknown[];
        const mfdGamma = get(mfdData, 'gamma_target', '');
        if (!isEmpty(mfdAlpha)) {
          if (!Object.hasOwn(awareness, 'marked_targets')) awareness.marked_targets = [];
          const mt = awareness.marked_targets as unknown[];
          mt.push(...mfdAlpha);
          if (mfdGamma !== '') mt.push(mfdGamma);
          c.log(`AIDecisionMaker: [T7-25] Marked for Death active — targeting units: ${str(mt)}`);
        } else {
          c.log('AIDecisionMaker: [T7-25] Marked for Death active (targets not yet assigned)');
        }
        break;
      }
      case 'no_prisoners':
        awareness.kill_proximity = true;
        c.log(gdFormat('AIDecisionMaker: [T7-25] %s active (kill proximity bonus enabled)', [missionId]));
        break;
      case 'overwhelming_force':
        awareness.kill_near_objectives = true;
        awareness.nml_priority = gdFloat(get(awareness, 'nml_priority', 0.0)) + 1.5;
        c.log(gdFormat('AIDecisionMaker: [T7-25] %s active (kill near objectives bonus enabled)', [missionId]));
        break;
      // --- 11e (GDM 2026) CARDS ---
      case 'a_grievous_blow':
        awareness.kill_big_units_min = 13;
        addThinkingStep(m, "Secondary 'A Grievous Blow': prioritizing kills on enemy units that started at 13+ models");
        break;
      case 'forward_position':
        awareness.enemy_zone_push = maxf(num('enemy_zone_push'), getParam(m, 'SECONDARY_ENEMY_ZONE_PUSH_BONUS', SECONDARY_ENEMY_ZONE_PUSH_BONUS) * 0.8);
        addZone(enemyZone, () => getParam(m, 'SECONDARY_OBJECTIVE_ZONE_BONUS', SECONDARY_OBJECTIVE_ZONE_BONUS));
        awareness.nml_priority = num('nml_priority') + getParam(m, 'SECONDARY_OBJECTIVE_ZONE_BONUS', SECONDARY_OBJECTIVE_ZONE_BONUS) * 0.5;
        hints.push({ kind: 'enemy_home', vp: 5.0, card: 'Forward Position' });
        hints.push({ kind: 'nml', vp: 2.5, card: 'Forward Position' });
        addThinkingStep(m, "Secondary 'Forward Position': 5 VP for holding the enemy home / an expansion objective — pushing forward");
        break;
      case 'burden_of_trust':
        awareness.defend_home = maxf(num('defend_home'), getParam(m, 'SECONDARY_OBJECTIVE_ZONE_BONUS', SECONDARY_OBJECTIVE_ZONE_BONUS) * 0.7);
        awareness.nml_priority = num('nml_priority') + getParam(m, 'SECONDARY_OBJECTIVE_ZONE_BONUS', SECONDARY_OBJECTIVE_ZONE_BONUS) * 0.7;
        awareness.hold_objectives = true;
        hints.push({ kind: 'any', vp: 2.0, card: 'Burden of Trust' });
        addThinkingStep(m, "Secondary 'Burden of Trust': scores per objective still guarded at the END of the enemy turn — holding ground beats pushing");
        break;
      case 'centre_ground':
        awareness.center_priority = maxf(num('center_priority'), getParam(m, 'SECONDARY_CENTER_BONUS', SECONDARY_CENTER_BONUS));
        awareness.kill_proximity = true;
        hints.push({ kind: 'central', vp: 4.0, card: 'Centre Ground' });
        addThinkingStep(m, "Secondary 'Centre Ground': 3-5 VP for owning the middle — pushing centre and clearing enemies near it");
        break;
      case 'beacon':
        awareness.enemy_zone_push = maxf(num('enemy_zone_push'), getParam(m, 'SECONDARY_ENEMY_ZONE_PUSH_BONUS', SECONDARY_ENEMY_ZONE_PUSH_BONUS) * 0.6);
        awareness.nml_priority = num('nml_priority') + getParam(m, 'SECONDARY_POSITIONAL_BONUS', SECONDARY_POSITIONAL_BONUS) * 0.5;
        addThinkingStep(m, "Secondary 'Beacon': needs a surviving unit outside my territory at the end of the enemy turn — advancing a durable unit");
        break;
      case 'outflank':
        awareness.edge_flank_priority = getParam(m, 'SECONDARY_POSITIONAL_BONUS', SECONDARY_POSITIONAL_BONUS);
        addThinkingStep(m, "Secondary 'Outflank': scores for units hugging board edges outside my territory — sending fast units wide on both flanks");
        break;
      case 'plunder':
        awareness.nml_priority = num('nml_priority') + getParam(m, 'SECONDARY_POSITIONAL_BONUS', SECONDARY_POSITIONAL_BONUS) * 0.5;
        awareness.wants_forward_terrain = true;
        addThinkingStep(m, "Secondary 'Plunder': needs a Shooting-phase action in forward terrain — routing a unit to qualifying cover");
        break;
      // --- ACTION MISSIONS ---
      case 'establish_locus':
      case 'cleanse':
      case 'deploy_teleport_homer':
        addZone('no_mans_land', () => getParam(m, 'SECONDARY_OBJECTIVE_ZONE_BONUS', SECONDARY_OBJECTIVE_ZONE_BONUS) * 0.6);
        c.log(gdFormat('AIDecisionMaker: [T7-25] %s active — positioning for actions', [missionId]));
        break;
      default:
        break;
    }
  }

  c.log(gdFormat('AIDecisionMaker: [T7-25] Secondary awareness built: zone_bonuses=%s, kill_keywords=%s, spread=%s, center=%.1f, enemy_push=%.1f', [
    strFloatDict(zb), str(kk), str(awareness.spread_needed), awareness.center_priority, awareness.enemy_zone_push]));
  return awareness;
}
