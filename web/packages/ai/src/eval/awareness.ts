// Primary / secondary mission awareness of AIDecisionMaker.gd:
//   _build_primary_awareness + _eog_timing_log_terms (:22863-22981)
//   _build_secondary_awareness (:24087-24301)
//   _get_table_quarter / _get_covered_quarters (:24313-24373)
// The getters (_get_primary_awareness / _get_secondary_awareness) are in eval/objectives.ts.
//
// Godot reads the live MissionManager (player_primary_missions) and
// SecondaryMissionManager (is_initialized / get_active_missions). Their
// canonical copies live in the state (state.mission_manager.player_primary_missions,
// state.secondary_missions.player_state["<p>"].{initialized, active}); the
// adapters below read those, read-only, from the LIVE state (c.gameState.state),
// as Godot reads the live autoloads (not the snapshot argument).

import { dist, gdFormat, gdMax, str, vec, type V } from '@w40k/engine/compat';
import { GodotFloat } from '@w40k/engine/rng';
import type { AiContext } from '../context.ts';
import { gdFloat, gdInt, get, isEmpty, truthy, type Dict } from '../gd.ts';
import { getParam } from '../params.ts';
import { AI_CONSTS } from '../params.defaults.ts';
import { addThinkingStep } from '../records.ts';
import { BOARD_HEIGHT_PX, BOARD_WIDTH_PX, PIXELS_PER_INCH } from '../util.ts';
import { getAliveModels, getModelPosition } from './damage.ts';

const MAX_BATTLE_ROUNDS_AI = AI_CONSTS.MAX_BATTLE_ROUNDS_AI.value as number;

// ---------------------------------------------------------------- adapters (read-only)

/** MissionManager.player_primary_missions.get(str(player), {}) from the live state. */
export function primaryMissionCard(c: AiContext, player: number): Dict {
  const mm = get(c.gameState.state, 'mission_manager', {});
  // Godot hands out the live card; a copy keeps the AI from aliasing engine state (read-only either way).
  return structuredClone(get(get(mm, 'player_primary_missions', {}), String(player), {})) as Dict;
}

/** SecondaryMissionManager.is_initialized(player) from the live state. */
export function secondaryIsInitialized(c: AiContext, player: number): boolean {
  const ps = get(get(get(c.gameState.state, 'secondary_missions', {}), 'player_state', {}), String(player), null);
  return ps !== null && truthy(get(ps, 'initialized', false));
}

/** SecondaryMissionManager.get_active_missions(player) (a deep copy, as Godot's duplicate(true)). */
export function secondaryActiveMissions(c: AiContext, player: number): Dict[] {
  const ps = get(get(get(c.gameState.state, 'secondary_missions', {}), 'player_state', {}), String(player), {});
  return structuredClone(get(ps, 'active', []) as Dict[]);
}

/** Godot str() of a Dictionary of floats (prints 3.0, not 3). */
function floatDictStr(d: Dict): string {
  return str(new Map(Object.keys(d).map((k) => [k, new GodotFloat(gdFloat(d[k]))])));
}

// ---------------------------------------------------------------- primary (11e Force Disposition)

const OBJ_TYPES = ['hold_min', 'per_objective', 'per_new_objective', 'hold_new'];
const KILL_TYPES = ['destroyed_min', 'destroyed_per_unit', 'killed_more_than_opponent_last_turn', 'destroyed_started_on_objective', 'destroyed_near_central', 'destroyed_in_terrain_area'];

/** _build_primary_awareness */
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
    vp_rules: [],
  };
  const card = primaryMissionCard(c, player);
  if (isEmpty(card)) return awareness;
  awareness.card_name = get(card, 'name', get(card, 'id', '?'));
  const battleRound = get(get(snapshot, 'meta', {}), 'battle_round', get(snapshot, 'battle_round', 1)) as number;
  const ruleNotes: string[] = [];
  const eogHold = getParam(c.mem, 'FIX_EOG_TIMING') >= 0.5 && gdInt(battleRound) < MAX_BATTLE_ROUNDS_AI;
  const eogWithheld: Dict[] = [];
  for (const rule of get(card, 'rules', []) as Dict[]) {
    const rounds = get(rule, 'rounds', [1, 5]) as unknown[];
    const r0 = gdInt(rounds[0]);
    const r1 = gdInt(rounds[1]);
    const activeNow = battleRound >= r0 && battleRound <= r1;
    const scoresNext = str(get(rule, 'when', 'command')) === 'command' && battleRound + 1 >= r0 && battleRound + 1 <= r1;
    if (!activeNow && !scoresNext) continue;
    if (eogHold && str(get(rule, 'when', 'command')) === 'eog') {
      eogWithheld.push(rule);
      continue;
    }
    awareness.active_rules = (awareness.active_rules as number) + 1;
    (awareness.vp_rules as Dict[]).push(rule);
    const vp = gdFloat(get(rule, 'vp', get(rule, 'vp_per', 0)));
    const t = str(get(rule, 'type', ''));
    const when = get(rule, 'when', '?');
    if (OBJ_TYPES.includes(t)) {
      awareness.objective_pressure = (awareness.objective_pressure as number) + (2.0 > vp ? 2.0 : vp);
      ruleNotes.push(gdFormat('%s (%s VP, %s)', [get(rule, 'type', null), str(new GodotFloat(vp)), when]));
      if (truthy(get(rule, 'require_hold_home', false))) awareness.hold_home_required = true;
    } else if (t === 'hold_more') {
      awareness.objective_pressure = (awareness.objective_pressure as number) + (2.0 > vp ? 2.0 : vp) * 1.2;
      ruleNotes.push(gdFormat('hold MORE than opponent (%s VP, %s)', [str(new GodotFloat(vp)), when]));
    } else if (t === 'hold_enemy_home') {
      const v15 = vp * 1.5;
      awareness.enemy_home_bonus = (awareness.enemy_home_bonus as number) + (4.0 > v15 ? 4.0 : v15);
      ruleNotes.push(gdFormat('hold ENEMY HOME (%s VP, %s)', [str(new GodotFloat(vp)), when]));
    } else if (t === 'hold_central' || t === 'hold_central_plus_nml') {
      awareness.central_bonus = (awareness.central_bonus as number) + (3.0 > vp ? 3.0 : vp);
      ruleNotes.push(gdFormat('hold CENTRE (%s VP, %s)', [str(new GodotFloat(vp)), when]));
    } else if (KILL_TYPES.includes(t)) {
      awareness.kill_pressure = true;
      ruleNotes.push(gdFormat('kill-based: %s (%s VP)', [get(rule, 'type', null), str(new GodotFloat(vp))]));
    } else if (t === 'quarters') {
      awareness.quarters = true;
      ruleNotes.push(gdFormat('table quarters (%s VP)', [str(new GodotFloat(vp))]));
    } else {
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

/** _eog_timing_log_terms: log-only comparison of the awareness terms with the withheld end-of-battle rules. */
export function eogTimingLogTerms(c: AiContext, awareness: Dict, withheld: readonly Dict[], player: number, battleRound: number): void {
  const oldTerms: Dict = {
    objective_pressure: gdFloat(awareness.objective_pressure),
    enemy_home_bonus: gdFloat(awareness.enemy_home_bonus),
    central_bonus: gdFloat(awareness.central_bonus),
  };
  for (const rule of withheld) {
    const vp = gdFloat(get(rule, 'vp', get(rule, 'vp_per', 0)));
    const t = str(get(rule, 'type', ''));
    if (OBJ_TYPES.includes(t)) oldTerms.objective_pressure = (oldTerms.objective_pressure as number) + (2.0 > vp ? 2.0 : vp);
    else if (t === 'hold_more') oldTerms.objective_pressure = (oldTerms.objective_pressure as number) + (2.0 > vp ? 2.0 : vp) * 1.2;
    else if (t === 'hold_enemy_home') oldTerms.enemy_home_bonus = (oldTerms.enemy_home_bonus as number) + (4.0 > vp * 1.5 ? 4.0 : vp * 1.5);
    else if (t === 'hold_central' || t === 'hold_central_plus_nml') oldTerms.central_bonus = (oldTerms.central_bonus as number) + (3.0 > vp ? 3.0 : vp);
    else if (KILL_TYPES.includes(t) || t === 'quarters') { /* pass */ }
    else oldTerms.objective_pressure = (oldTerms.objective_pressure as number) + 1.0;
  }
  for (const term of Object.keys(oldTerms)) {
    const newV = gdFloat(awareness[term]);
    if (Math.abs((oldTerms[term] as number) - newV) > 0.001) {
      c.log(gdFormat("AIDecisionMaker: [FIX_EOG_TIMING] P%d '%s' R%d %s old=%.1f new=%.1f", [player, str(awareness.card_name), battleRound, term, oldTerms[term], newV]));
    }
  }
}

// ---------------------------------------------------------------- secondary (T7-25)

/** _build_secondary_awareness */
export function buildSecondaryAwareness(c: AiContext, snapshot: Dict, player: number): Dict {
  void snapshot;
  const awareness: Dict = {
    objective_zone_bonuses: {},
    kill_keywords: [],
    spread_needed: false,
    center_priority: 0.0,
    enemy_zone_push: 0.0,
    nml_priority: 0.0,
    defend_home: 0.0,
    active_mission_ids: [],
    vp_objective_hints: [],
  };
  if (!secondaryIsInitialized(c, player)) {
    c.log('AIDecisionMaker: [T7-25] SecondaryMissionManager not available for awareness build');
    return awareness;
  }
  const activeMissions = secondaryActiveMissions(c, player);
  if (activeMissions.length === 0) {
    c.log('AIDecisionMaker: [T7-25] No active secondary missions');
    return awareness;
  }
  const opponent = player === 1 ? 2 : 1;
  const playerZone = `player${player}`;
  const enemyZone = `player${opponent}`;
  const zb = awareness.objective_zone_bonuses as Dict;
  const kk = awareness.kill_keywords as string[];
  const hints = awareness.vp_objective_hints as Dict[];
  const zAdd = (zone: string, v: number) => {
    zb[zone] = gdFloat(get(zb, zone, 0.0)) + v;
  };
  const num = (k: string) => awareness[k] as number;
  const P = (n: string) => getParam(c.mem, n);
  for (const mission of activeMissions) {
    const missionId = get(mission, 'id', '');
    (awareness.active_mission_ids as unknown[]).push(missionId);
    switch (missionId) {
      case 'behind_enemy_lines':
        awareness.enemy_zone_push = P('SECONDARY_ENEMY_ZONE_PUSH_BONUS');
        zAdd(enemyZone, P('SECONDARY_POSITIONAL_BONUS'));
        c.log(gdFormat('AIDecisionMaker: [T7-25] Behind Enemy Lines active — pushing toward %s zone', [enemyZone]));
        break;
      case 'engage_on_all_fronts':
        awareness.spread_needed = true;
        c.log('AIDecisionMaker: [T7-25] Engage on All Fronts active — spreading units across quarters');
        break;
      case 'area_denial':
        awareness.center_priority = P('SECONDARY_CENTER_BONUS');
        c.log('AIDecisionMaker: [T7-25] Area Denial active — prioritizing center positioning');
        break;
      case 'display_of_might':
        awareness.nml_priority = num('nml_priority') + P('SECONDARY_POSITIONAL_BONUS');
        zAdd('no_mans_land', P('SECONDARY_OBJECTIVE_ZONE_BONUS'));
        c.log('AIDecisionMaker: [T7-25] Display of Might active — pushing units into NML');
        break;
      case 'storm_hostile_objective':
        zAdd(enemyZone, P('SECONDARY_OBJECTIVE_ZONE_BONUS'));
        zAdd('no_mans_land', P('SECONDARY_OBJECTIVE_ZONE_BONUS') * 0.5);
        c.log('AIDecisionMaker: [T7-25] Storm Hostile Objective active — contesting enemy objectives');
        break;
      case 'defend_stronghold':
        awareness.defend_home = P('SECONDARY_OBJECTIVE_ZONE_BONUS');
        zAdd(playerZone, P('SECONDARY_OBJECTIVE_ZONE_BONUS'));
        hints.push({ kind: 'home', vp: 3.0, card: 'Defend Stronghold' });
        c.log('AIDecisionMaker: [T7-25] Defend Stronghold active — defending home zone objectives');
        break;
      case 'secure_no_mans_land':
        awareness.nml_priority = num('nml_priority') + P('SECONDARY_OBJECTIVE_ZONE_BONUS');
        zAdd('no_mans_land', P('SECONDARY_OBJECTIVE_ZONE_BONUS'));
        hints.push({ kind: 'nml', vp: 2.5, card: "Secure No Man's Land" });
        c.log('AIDecisionMaker: [T7-25] Secure NML active — prioritizing no man\'s land objectives');
        break;
      case 'a_tempting_target':
        zAdd('no_mans_land', P('SECONDARY_OBJECTIVE_ZONE_BONUS'));
        hints.push({ kind: 'nml', vp: 2.0, card: 'A Tempting Target' });
        c.log('AIDecisionMaker: [T7-25] A Tempting Target active — contesting NML objectives');
        break;
      case 'extend_battle_lines':
        awareness.defend_home = gdMax(num('defend_home'), P('SECONDARY_OBJECTIVE_ZONE_BONUS') * 0.8);
        awareness.nml_priority = num('nml_priority') + P('SECONDARY_OBJECTIVE_ZONE_BONUS') * 0.8;
        zAdd(playerZone, P('SECONDARY_OBJECTIVE_ZONE_BONUS') * 0.8);
        zAdd('no_mans_land', P('SECONDARY_OBJECTIVE_ZONE_BONUS') * 0.8);
        c.log('AIDecisionMaker: [T7-25] Extend Battle Lines active — defending home + NML');
        break;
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
        const mfd = get(mission, 'mission_data', {});
        const alpha = get(mfd, 'alpha_targets', []) as unknown[];
        const gamma = get(mfd, 'gamma_target', '');
        if (alpha.length > 0) {
          if (!('marked_targets' in awareness)) awareness.marked_targets = [];
          (awareness.marked_targets as unknown[]).push(...alpha);
          if (gamma !== '') (awareness.marked_targets as unknown[]).push(gamma);
          c.log(gdFormat('AIDecisionMaker: [T7-25] Marked for Death active — targeting units: %s', [str(awareness.marked_targets)]));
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
      case 'a_grievous_blow':
        awareness.kill_big_units_min = 13;
        addThinkingStep(c.mem, "Secondary 'A Grievous Blow': prioritizing kills on enemy units that started at 13+ models");
        break;
      case 'forward_position': {
        const v = P('SECONDARY_ENEMY_ZONE_PUSH_BONUS') * 0.8;
        awareness.enemy_zone_push = num('enemy_zone_push') > v ? num('enemy_zone_push') : v;
        zAdd(enemyZone, P('SECONDARY_OBJECTIVE_ZONE_BONUS'));
        awareness.nml_priority = num('nml_priority') + P('SECONDARY_OBJECTIVE_ZONE_BONUS') * 0.5;
        hints.push({ kind: 'enemy_home', vp: 5.0, card: 'Forward Position' });
        hints.push({ kind: 'nml', vp: 2.5, card: 'Forward Position' });
        addThinkingStep(c.mem, "Secondary 'Forward Position': 5 VP for holding the enemy home / an expansion objective — pushing forward");
        break;
      }
      case 'burden_of_trust': {
        const v = P('SECONDARY_OBJECTIVE_ZONE_BONUS') * 0.7;
        awareness.defend_home = num('defend_home') > v ? num('defend_home') : v;
        awareness.nml_priority = num('nml_priority') + P('SECONDARY_OBJECTIVE_ZONE_BONUS') * 0.7;
        awareness.hold_objectives = true;
        hints.push({ kind: 'any', vp: 2.0, card: 'Burden of Trust' });
        addThinkingStep(c.mem, "Secondary 'Burden of Trust': scores per objective still guarded at the END of the enemy turn — holding ground beats pushing");
        break;
      }
      case 'centre_ground': {
        const v = P('SECONDARY_CENTER_BONUS');
        awareness.center_priority = num('center_priority') > v ? num('center_priority') : v;
        awareness.kill_proximity = true;
        hints.push({ kind: 'central', vp: 4.0, card: 'Centre Ground' });
        addThinkingStep(c.mem, "Secondary 'Centre Ground': 3-5 VP for owning the middle — pushing centre and clearing enemies near it");
        break;
      }
      case 'beacon': {
        const v = P('SECONDARY_ENEMY_ZONE_PUSH_BONUS') * 0.6;
        awareness.enemy_zone_push = num('enemy_zone_push') > v ? num('enemy_zone_push') : v;
        awareness.nml_priority = num('nml_priority') + P('SECONDARY_POSITIONAL_BONUS') * 0.5;
        addThinkingStep(c.mem, "Secondary 'Beacon': needs a surviving unit outside my territory at the end of the enemy turn — advancing a durable unit");
        break;
      }
      case 'outflank':
        awareness.edge_flank_priority = P('SECONDARY_POSITIONAL_BONUS');
        addThinkingStep(c.mem, "Secondary 'Outflank': scores for units hugging board edges outside my territory — sending fast units wide on both flanks");
        break;
      case 'plunder':
        awareness.nml_priority = num('nml_priority') + P('SECONDARY_POSITIONAL_BONUS') * 0.5;
        awareness.wants_forward_terrain = true;
        addThinkingStep(c.mem, "Secondary 'Plunder': needs a Shooting-phase action in forward terrain — routing a unit to qualifying cover");
        break;
      case 'establish_locus':
      case 'cleanse':
      case 'deploy_teleport_homer':
        zAdd('no_mans_land', P('SECONDARY_OBJECTIVE_ZONE_BONUS') * 0.6);
        c.log(gdFormat('AIDecisionMaker: [T7-25] %s active — positioning for actions', [missionId]));
        break;
    }
  }
  c.log(gdFormat('AIDecisionMaker: [T7-25] Secondary awareness built: zone_bonuses=%s, kill_keywords=%s, spread=%s, center=%.1f, enemy_push=%.1f', [
    floatDictStr(zb), str(kk), str(awareness.spread_needed), awareness.center_priority, awareness.enemy_zone_push]));
  return awareness;
}

// ---------------------------------------------------------------- table quarters

/** _get_table_quarter: 0 top-left, 1 top-right, 2 bottom-left, 3 bottom-right. */
export function getTableQuarter(_c: AiContext, pos: V): number {
  const midX = BOARD_WIDTH_PX / 2.0;
  const midY = BOARD_HEIGHT_PX / 2.0;
  if (pos.x < midX) return pos.y < midY ? 0 : 2;
  return pos.y < midY ? 1 : 3;
}

/** _get_covered_quarters (mirrors SecondaryMissionManager._check_table_quarter_presence). */
export function getCoveredQuarters(c: AiContext, units: Dict, player: number): boolean[] {
  const quarters = [false, false, false, false];
  const boardCenter = vec(BOARD_WIDTH_PX / 2.0, BOARD_HEIGHT_PX / 2.0);
  const minEdgePx = 6.0 * PIXELS_PER_INCH;
  for (const unitId of Object.keys(units)) {
    const unit = units[unitId] as Dict;
    if (get(unit, 'owner', 0) !== player) continue;
    if (truthy(get(get(unit, 'flags', {}), 'battle_shocked', false))) continue;
    let isAircraft = false;
    for (const kw of get(get(unit, 'meta', {}), 'keywords', []) as unknown[]) {
      if (str(kw).toUpperCase() === 'AIRCRAFT') {
        isAircraft = true;
        break;
      }
    }
    if (isAircraft) continue;
    let unitQuarter = -1;
    let qualifies = true;
    let anyAlive = false;
    for (const model of getAliveModels(unit)) {
      const pos = getModelPosition(model);
      if (pos === null) {
        qualifies = false;
        break;
      }
      anyAlive = true;
      const q = getTableQuarter(c, pos);
      if (unitQuarter === -1) unitQuarter = q;
      else if (q !== unitQuarter) {
        qualifies = false;
        break;
      }
      const baseRadiusPx = (gdFloat(get(model, 'base_mm', 32)) / 2.0) * (PIXELS_PER_INCH / 25.4);
      if (dist(pos, boardCenter) - baseRadiusPx <= minEdgePx) {
        qualifies = false;
        break;
      }
    }
    if (qualifies && anyAlive && unitQuarter >= 0) quarters[unitQuarter] = true;
  }
  return quarters;
}
