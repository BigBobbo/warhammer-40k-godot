// The 11e primary rule evaluator (MissionManager._score_primary_11e /
// _evaluate_primary_rule_11e / _count_controlled_filtered_11e,
// autoloads/MissionManager.gd:2611-2879) and the VP award call
// (_award_primary_vp_11e, 3284-3311, ported in missions/vp.ts).
//
// The 33 `type` arms are a table: RULE_EVALUATORS[type](v, player, rule, round).
// Exclusive-group rules are OR tiers: only the highest VP of a group pays.

import { str } from '../../compat/format.ts';
import { awardPrimaryVp11e, MAX_PRIMARY_VP_11E, MAX_PRIMARY_VP_PER_TURN_11E } from '../vp.ts';
import { objectiveById } from '../objectives.ts';
import { boardTerritoryPx, checkTableQuarterPresence } from '../zones.ts';
import { arrOf, dictOf, gdIntOf, get, truthy } from '../util.ts';
import type { Dict } from '../util.ts';
import {
  centralObjectiveIds11e,
  controlledCentrals11e,
  operationMarkersAt11e,
  controlledNmlObjectives,
  controlledObjectives,
  controllerOf,
  controlsEnemyHome11e,
  destroyedEnemyInTerrain11e,
  destroyedEnemyNearAnyObjective11e,
  destroyedEnemyNearObjective11e,
  enemyWhollyInMyDz11e,
  eqInt,
  finalRelicMarkerHeld11e,
  homeObjectiveId11e,
  inArr,
  isHomeObjective11e,
  isLastTurnOfRound,
  killsThisTurn,
  objectiveInEnemyTerritory11e,
  terrainContainsObjective11e,
  vanguardAreaHeld11e,
} from './helpers.ts';
import type { MmRead } from './helpers.ts';
import { holdsCentralAndExpansion, killsThisTurnPublished, objectivesInRange, publishedMissions, surveilPays, trappedObjective } from './published.ts';
import type { MmWork } from './state.ts';

/** `rule.get(key, dflt)` returning Godot's stored value (ints stay ints). */
function rv(rule: Dict, key: string, dflt: unknown): any {
  return get(rule, key, dflt);
}

/** `x if cond else 0` where x = rule.get("vp", 0) (Godot returns the stored value; the caller int()s it). */
function vpIf(rule: Dict, cond: boolean): number {
  return cond ? gdIntOf(rv(rule, 'vp', 0)) : 0;
}

function pstOf(v: MmRead, player: number): Dict {
  return dictOf(get(v.d.primary_state_11e, String(player), {}));
}

/** MissionManager._count_controlled_filtered_11e. */
export function countControlledFiltered11e(v: MmRead, player: number, rule: Dict): number {
  const excludeHome = truthy(rv(rule, 'exclude_home', false));
  const zoneFilter = rv(rule, 'zone', 'any');
  const opponent = 3 - player;
  let count = 0;
  for (const objId of controlledObjectives(v, player)) {
    if (excludeHome && isHomeObjective11e(v.state, objId, player)) continue;
    if (zoneFilter !== 'any') {
      const zone = get<unknown>(objectiveById(v.state, objId), 'zone', 'no_mans_land');
      // an official board has territories: "within your opponent's territory" is read off them
      const inEnemy = boardTerritoryPx(v.state, opponent) !== null ? objectiveInEnemyTerritory11e(v.state, objId, player) : zone === `player${opponent}`;
      if (zoneFilter === 'enemy_territory' && !inEnemy) continue;
      if (zoneFilter === 'not_enemy_territory' && inEnemy) continue;
      if (zoneFilter === 'nml' && zone !== 'no_mans_land') continue;
    }
    count += 1;
  }
  return count;
}

export type RuleEvaluator = (v: MmRead, player: number, rule: Dict, battleRound: number, w?: MmWork) => number;

/** The `match rule.get("type", "")` arms of _evaluate_primary_rule_11e, in Godot's order. */
export const RULE_EVALUATORS: { readonly [type: string]: RuleEvaluator } = Object.freeze({
  hold_min(v, player, rule) {
    const count = countControlledFiltered11e(v, player, rule);
    return vpIf(rule, count >= gdIntOf(rv(rule, 'min', 1)));
  },
  per_objective(v, player, rule, battleRound) {
    if (truthy(rv(rule, 'require_hold_home', false))) {
      const ownHome = homeObjectiveId11e(v.state, player);
      if (ownHome === '' || !eqInt(controllerOf(v, ownHome), player)) return 0;
    }
    const count = countControlledFiltered11e(v, player, rule);
    let vpPer = gdIntOf(rv(rule, 'vp_per', 0));
    const byRound = dictOf(rv(rule, 'vp_by_round', {}));
    // by_round.get(battle_round, by_round.get(str(battle_round), 0)): one key in a JSON dict
    if (Object.keys(byRound).length > 0) vpPer = gdIntOf(get(byRound, String(battleRound), 0));
    return count * vpPer;
  },
  per_new_objective(v, player, rule) {
    const startCtrl = get(v.d.control_at_turn_start, String(player), []);
    let newly = 0;
    for (const objId of controlledObjectives(v, player)) {
      if (inArr(startCtrl, objId)) continue;
      if (truthy(rv(rule, 'exclude_home', false)) && isHomeObjective11e(v.state, objId, player)) continue;
      newly += 1;
    }
    return newly * gdIntOf(rv(rule, 'vp_per', 0));
  },
  hold_more(v, player, rule) {
    const mine = controlledObjectives(v, player).length;
    const theirs = controlledObjectives(v, 3 - player).length;
    return vpIf(rule, mine > theirs);
  },
  hold_enemy_home(v, player, rule) {
    return vpIf(rule, controlsEnemyHome11e(v, player));
  },
  hold_central(v, player, rule) {
    return vpIf(rule, controlledCentrals11e(v, player).length > 0);
  },
  hold_central_plus_nml(v, player, rule) {
    if (controlledCentrals11e(v, player).length === 0) return 0;
    const centrals = centralObjectiveIds11e(v.state);
    let otherNml = 0;
    for (const objId of controlledNmlObjectives(v, player)) if (!centrals.includes(objId)) otherNml += 1;
    return vpIf(rule, otherNml >= 1);
  },
  hold_new(v, player, rule) {
    const startSet = get(v.d.control_at_turn_start, String(player), []);
    for (const objId of controlledObjectives(v, player)) {
      if (inArr(startSet, objId)) continue;
      if (truthy(rv(rule, 'exclude_home', false)) && isHomeObjective11e(v.state, objId, player)) continue;
      return gdIntOf(rv(rule, 'vp', 0));
    }
    return 0;
  },
  destroyed_min(v, player, rule) {
    return vpIf(rule, killsThisTurn(v.state, player) >= gdIntOf(rv(rule, 'min', 1)));
  },
  destroyed_per_unit(v, player, rule) {
    return killsThisTurn(v.state, player) * gdIntOf(rv(rule, 'vp_per', 0));
  },
  killed_more_than_opponent_last_turn(v, player, rule, battleRound) {
    const myKills = killsThisTurn(v.state, player);
    // GODOT DEFECT MISSION-CARDS fixed: "than friendly units were destroyed in the previous turn"
    if (killsThisTurnPublished(v.state, player) !== null) return vpIf(rule, myKills > gdIntOf(get(pstOf(v, player), 'lost_last_turn', 0)));
    const oppRound = isLastTurnOfRound(v.state, player) ? battleRound : battleRound - 1;
    const oppKills = gdIntOf(get(dictOf(get(v.d.kills_per_round, String(oppRound), {})), String(3 - player), 0));
    return vpIf(rule, myKills > oppKills);
  },
  quarters(v, player, rule) {
    const params = { count: gdIntOf(rv(rule, 'min', 3)), min_distance_from_center: 6.0 };
    return vpIf(rule, checkTableQuarterPresence(v.state, player, params));
  },
  triangulated_count(v, player, rule) {
    const n = arrOf(get(pstOf(v, player), 'triangulated', [])).length;
    if (Object.hasOwn(rule, 'count_min')) {
      return vpIf(rule, n >= gdIntOf(rv(rule, 'count_min', 1)) && n <= gdIntOf(rv(rule, 'count_max', 9999)));
    }
    return n >= 3 ? 10 : n === 2 ? 6 : n === 1 ? 3 : 0;
  },
  consecrated_count(v, player, rule) {
    const n = arrOf(get(pstOf(v, player), 'consecrated', [])).length;
    if (Object.hasOwn(rule, 'count_min')) {
      return vpIf(rule, n >= gdIntOf(rv(rule, 'count_min', 1)) && n <= gdIntOf(rv(rule, 'count_max', 9999)));
    }
    return n >= 3 ? 6 : n >= 1 ? 3 : 0;
  },
  consecrated_enemy_home(v, player, rule) {
    const enemyHome = homeObjectiveId11e(v.state, 3 - player);
    return vpIf(rule, enemyHome !== '' && inArr(get(pstOf(v, player), 'consecrated', []), enemyHome));
  },
  condemned_left(v, player, rule) {
    return vpIf(rule, truthy(get(pstOf(v, player), 'condemned_left_this_turn', false)));
  },
  sabotage_per_objective(v, player, rule) {
    const st = pstOf(v, player);
    let total = 0;
    const per = gdIntOf(rv(rule, 'vp_per', 3));
    const bonus = gdIntOf(rv(rule, 'enemy_territory_bonus', 2));
    if (truthy(get(st, 'sabotage_started_this_turn', false))) {
      for (const objId of arrOf(get(st, 'sabotaged_this_turn', []))) {
        total += per;
        if (objectiveInEnemyTerritory11e(v.state, str(objId), player)) total += bonus;
      }
      return total;
    }
    for (const objId of controlledObjectives(v, player)) {
      if (isHomeObjective11e(v.state, objId, player)) continue;
      total += per;
      if (objectiveInEnemyTerritory11e(v.state, objId, player)) total += bonus;
    }
    return total;
  },
  central_operation_markers(v, player, rule) {
    const mine = controlledCentrals11e(v, player);
    if (mine.length === 0) return 0;
    const markers = operationMarkersAt11e(v.state, pstOf(v, player), mine);
    return gdIntOf(rv(rule, 'vp', 2)) + markers * gdIntOf(rv(rule, 'vp_per_marker', 1));
  },
  destroyed_near_central(v, player, rule) {
    return vpIf(rule, centralObjectiveIds11e(v.state).some((id) => destroyedEnemyNearObjective11e(v, player, id)));
  },
  vanguard_terrain_area(v, player, rule) {
    const st = pstOf(v, player);
    if (truthy(get(st, 'vanguard_started_this_turn', false))) return vpIf(rule, truthy(get(st, 'vanguard_completed_this_turn', false)));
    return vpIf(rule, vanguardAreaHeld11e(v.state, player));
  },
  sensor_sweep_vp(v, player, rule) {
    return vpIf(rule, truthy(get(pstOf(v, player), 'sensor_swept_this_turn', false)));
  },
  relic_final_marker(v, player, rule) {
    return vpIf(rule, finalRelicMarkerHeld11e(v, player));
  },
  decoyed_score(v, player, rule) {
    let total = 0;
    const st = pstOf(v, player);
    // GODOT DEFECT MISSION-CARDS fixed: the objectives that are decoyed, not every one that ever was
    for (const objId of arrOf(publishedMissions(v.state) ? get(st, 'decoyed', []) : get(st, 'decoyed_ever', get(st, 'decoyed', [])))) {
      total += gdIntOf(rv(rule, 'vp_per', 2));
      if (objectiveInEnemyTerritory11e(v.state, str(objId), player)) total += gdIntOf(rv(rule, 'enemy_territory_bonus', 2));
    }
    return total;
  },
  decoyed_total_eog(v, player, rule) {
    const ever = arrOf(get(pstOf(v, player), publishedMissions(v.state) ? 'decoyed' : 'decoyed_ever', [])).length; // GODOT DEFECT MISSION-CARDS
    return vpIf(rule, ever >= gdIntOf(rv(rule, 'min', 4)));
  },
  no_enemy_markers(v, player, rule) {
    return vpIf(rule, arrOf(get(pstOf(v, 3 - player), 'decoyed', [])).length === 0);
  },
  intel_tokens_placed(v, player, rule) {
    const st = pstOf(v, player);
    const per = gdIntOf(rv(rule, 'vp_per', 7));
    if (truthy(get(st, 'intel_started_this_turn', false))) return gdIntOf(get(st, 'intel_units_this_turn', 0)) * per;
    return gdIntOf(get(st, 'intel_placed_this_turn', 0)) * per;
  },
  operation_markers_min(v, player, rule) {
    const st = pstOf(v, player);
    const count = arrOf(get(st, 'intel_tokens', [])).length + gdIntOf(get(st, 'operation_markers', 0));
    return vpIf(rule, count >= gdIntOf(rv(rule, 'min', 3)));
  },
  intel_token_on_enemy_home(v, player, rule) {
    const enemyHome = homeObjectiveId11e(v.state, 3 - player);
    return vpIf(rule, enemyHome !== '' && inArr(get(pstOf(v, player), 'intel_tokens', []), enemyHome));
  },
  trapped_score(v, player, rule) {
    const st = pstOf(v, player);
    let total = 0;
    for (const fid of arrOf(get(st, 'trapped_this_turn', get(st, 'trapped', [])))) {
      total += gdIntOf(rv(rule, 'vp_per', 2));
      const objective = publishedMissions(v.state) ? trappedObjective(v.state, str(fid)) : null; // GODOT DEFECT MISSION-CARDS fixed: joined bases are one area
      if (objective ?? terrainContainsObjective11e(v.state, str(fid))) total += gdIntOf(rv(rule, 'objective_bonus', 3));
    }
    return total;
  },
  destroyed_started_on_objective(v, player, rule) {
    return vpIf(rule, destroyedEnemyNearAnyObjective11e(v, player));
  },
  destroyed_in_terrain_area(v, player, rule) {
    return vpIf(rule, destroyedEnemyInTerrain11e(v, player, truthy(rv(rule, 'trapped_only', false))));
  },
  no_enemy_wholly_in_my_dz(v, player, rule) {
    return vpIf(rule, !enemyWhollyInMyDz11e(v.state, player));
  },
  // GODOT DEFECT MISSION-CARDS fixed: the published cards' own rules (./published.ts)
  hold_central_plus_expansion(v, player, rule) {
    return vpIf(rule, holdsCentralAndExpansion(v, player));
  },
  asset_secured(v, player, rule) {
    return vpIf(rule, truthy(get(pstOf(v, player), 'asset_secured_this_turn', false)));
  },
  surveilled(v, player, rule) {
    return vpIf(rule, surveilPays(v.state, player, pstOf(v, player)));
  },
  destroyed_from_objective(v, player, rule) {
    return vpIf(rule, truthy(get(pstOf(v, player), 'destroyed_from_objective_this_turn', false)));
  },
  sabotage_per_unit(v, player, rule) {
    let total = 0;
    for (const unitId of arrOf(get(pstOf(v, player), 'saboteurs_this_turn', []))) {
      total += gdIntOf(rv(rule, 'vp_per', 3));
      if (objectivesInRange(v.state, str(unitId)).some((id) => objectiveInEnemyTerritory11e(v.state, id, player))) total += gdIntOf(rv(rule, 'enemy_territory_bonus', 2));
    }
    return total;
  },
  vanguard_completed(v, player, rule) {
    return vpIf(rule, truthy(get(pstOf(v, player), 'vanguard_completed_this_turn', false)));
  },
  intel_completed(v, player, rule) {
    return gdIntOf(get(pstOf(v, player), 'intel_units_this_turn', 0)) * gdIntOf(rv(rule, 'vp_per', 7));
  },
  action(_v, _player, rule, _round, w) {
    const actionName = rv(rule, 'action_name', '?');
    // _warned_unimplemented_actions: a log-once member Godot never saves (logger concern, missions §3)
    w?.log(`11e primary action '${str(actionName)}' is not implemented yet \u2014 scores 0 (GDM source approximate)`);
    return 0;
  },
});

/** MissionManager._evaluate_primary_rule_11e(player, rule, battle_round). */
export function evaluatePrimaryRule11e(v: MmRead, player: number, rule: Dict, battleRound: number, w?: MmWork): number {
  const type = str(get(rule, 'type', ''));
  const fn = Object.hasOwn(RULE_EVALUATORS, type) ? RULE_EVALUATORS[type] : undefined;
  if (fn === undefined) {
    w?.log(`11e unknown primary rule type '${type}'`);
    return 0;
  }
  return fn(v, player, rule, battleRound, w);
}

/**
 * MissionManager._award_primary_vp_11e on the working copy: the dump is
 * committed first (the award reads primary_vp_this_turn from the state), the
 * award's diffs are applied, and the work re-reads what they changed.
 */
export function awardPrimaryVp11eWork(w: MmWork, player: number, vpEarned: number, reason: string, timing: string): number {
  if (vpEarned <= 0) return 0;
  let awarded = 0;
  w.flushAround(() => {
    const pk = String(player);
    const p = dictOf(get(dictOf(get(w.state, 'players', {})), pk, {}));
    // Godot's clip prints (the arithmetic itself is awardPrimaryVp11e's)
    let vp = vpEarned;
    if (timing !== 'eog') {
      const room = MAX_PRIMARY_VP_PER_TURN_11E - gdIntOf(get(w.d.primary_vp_this_turn, pk, 0));
      if (vp > room) {
        w.log(`11e P${pk} primary clipped by 15/turn cap (${vp} -> ${Math.max(0, room)})`);
        vp = Math.max(0, room);
      }
    }
    const primary = gdIntOf(get(p, 'primary_vp', 0));
    const totalRoom = MAX_PRIMARY_VP_11E - primary;
    if (vp > totalRoom) w.log(`11e P${pk} primary clipped by 45 total cap (${vp} -> ${Math.max(0, totalRoom)})`);
    const r = awardPrimaryVp11e(w.state, player, vpEarned, reason, timing);
    w.applyState(r.changes);
    for (const e of r.events) w.emit(e);
    awarded = r.awarded;
    if (r.awarded > 0) w.log(`11e P${pk} scored ${r.awarded} primary VP (${reason}) \u2014 primary total ${primary + r.awarded}/45`);
  });
  return awarded;
}

/** MissionManager._score_primary_11e(player, battle_round, timing). */
export function scorePrimary11e(w: MmWork, player: number, battleRound: number, timing: string): void {
  const pk = String(player);
  const card = w.card(pk);
  if (Object.keys(card).length === 0) {
    w.log(`11e \u2014 no primary mission card for P${pk}`);
    return;
  }
  let vpTotal = 0;
  const reasons: string[] = [];
  // exclusive_group -> {vp, type}; insertion order (Godot dict) = first rule of each group
  const groupBest = new Map<string, { vp: number; type: string }>();
  for (const r of arrOf(get(card, 'rules', []))) {
    const rule = dictOf(r);
    if (get<unknown>(rule, 'when', 'command') !== timing) continue;
    const window = arrOf(get(rule, 'rounds', []));
    if (window.length === 2 && (battleRound < gdIntOf(window[0]) || battleRound > gdIntOf(window[1]))) continue;
    const vp = evaluatePrimaryRule11e(w, player, rule, battleRound, w);
    const group = str(get(rule, 'exclusive_group', ''));
    if (group !== '') {
      if (vp > (groupBest.get(group)?.vp ?? 0)) groupBest.set(group, { vp, type: str(get(rule, 'type', '?')) });
      continue;
    }
    if (vp > 0) {
      vpTotal += vp;
      reasons.push(`${str(get(rule, 'type', '?'))} +${vp}`);
    }
  }
  for (const best of groupBest.values()) {
    if (best.vp > 0) {
      vpTotal += best.vp;
      reasons.push(`${best.type} +${best.vp} (best tier)`);
    }
  }
  const reason = `${str(get(card, 'name', '?'))} (${timing}): ${reasons.length > 0 ? reasons.join('; ') : 'no conditions met'}`;
  w.log(`11e primary P${pk} R${Math.trunc(battleRound)} \u2014 ${reason}`);
  awardPrimaryVp11eWork(w, player, vpTotal, reason, timing);
}
