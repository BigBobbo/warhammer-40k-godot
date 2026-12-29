// 11e Force Disposition primary missions: set-up, turn start, scoring windows
// (autoloads/MissionManager.gd 1137-1150 score_primary_objectives (11e branch),
// 1613-1725 dispositions + relic markers, 1726-1822 turn start + Condemn,
// 1823-1979 end-of-turn scoring + the auto card-action backstop + decoy
// scrub, 2600-2609 end-of-game scoring). Each public function is one Godot
// call: a working copy of the mission_manager dump, committed as diffs.

import type { EngineContext, State } from '../../core/registry.ts';
import type { Tx } from '../../core/tx.ts';
import { str } from '../../compat/format.ts';
import { dist } from '../../compat/f32.ts';
import type { V } from '../../compat/f32.ts';
import { godotSortCustom } from '../../compat/sort.ts';
import { stateObjectives } from '../objectives.ts';
import { arrOf, dictOf, gdIntOf, get, posPx, truthy } from '../util.ts';
import type { Dict } from '../util.ts';
import {
  activePlayer,
  assignBoobyTrapUnits11e,
  battleRound,
  boobyTrapCandidates11e,
  centralObjectiveIds11e,
  controlledCentrals11e,
  condemnEligibleUnits11e,
  controlledObjectives,
  controllerOf,
  enemyUnitInRangeOfObjective11e,
  eqInt,
  featurePos,
  findKey,
  friendlyUnitInRangeOfObjective11e,
  inArr,
  isHomeObjective11e,
  killsThisTurn,
  relicEligibleFeatures11e,
  terrainFeatures,
  unitOnBattlefield11e,
  unitsOf,
} from './helpers.ts';
import { scorePrimary11e } from './rules.ts';
import { condemnable, condemnedGone, consecrate, publishedCard, publishedMissions, startTurn } from './published.ts';
import { blankPrimaryState11e, MmWork, primaryCards, withMm } from './state.ts';

/** Godot `str(Array)` for log lines. */
function strArr(a: unknown): string {
  return str(arrOf(a));
}

/**
 * MissionManager.refresh_card_action_visuals_11e: pushes badges onto the
 * objective visuals (UI, not ported: getObjectiveBadges11e returns them as
 * data) and emits `card_action_state_changed`.
 */
export function refreshCardActionVisuals11e(w: MmWork): void {
  w.emit({ type: 'phase_signal', name: 'card_action_state_changed' });
}

// ------------------------------------------------------------ set-up

/** MissionManager._setup_relic_markers_11e (Extract Relic / Locate and Deny). */
export function setupRelicMarkers11e(w: MmWork): void {
  w.d.relic_markers_11e = [];
  w.d.relic_setup_prompt_pending = false;
  w.touch('relic_markers_11e', 'relic_setup_prompt_pending');
  const ids = [w.cardId('1'), w.cardId('2')];
  if (!(ids.includes('extract_relic') || ids.includes('locate_and_deny'))) return;
  const diPlayer = get<unknown>(w.d.player_dispositions, '1', '') === 'disruption' ? 1 : 2;
  const features = terrainFeatures(w.state);
  if (features.length === 0) {
    w.log('11e relic markers \u2014 no terrain features available');
    return;
  }
  let diHomePos: V | null = null;
  for (const obj of stateObjectives(w.state)) {
    if (get<unknown>(obj, 'zone', '') === `player${diPlayer}`) {
      diHomePos = posPx(get(obj, 'position', null));
      break;
    }
  }
  const eligibleIds = relicEligibleFeatures11e(w.state, diPlayer);
  const candidates: { id: string; dist: number }[] = [];
  for (const feature of features) {
    const fid = str(get(feature, 'id', ''));
    if (eligibleIds.length > 0 && !eligibleIds.includes(fid)) continue;
    const fpos = featurePos(feature);
    candidates.push({ id: fid, dist: diHomePos !== null ? dist(fpos, diHomePos) : 0.0 });
  }
  // §10 decision 2d: Godot already tie-breaks by id; sort_custom is still Godot's (unstable) introsort.
  godotSortCustom(candidates, (a, b) => {
    if (a.dist !== b.dist) return a.dist > b.dist;
    return a.id < b.id;
  });
  for (let i = 0; i < Math.min(5, candidates.length); i++) w.d.relic_markers_11e.push(candidates[i].id);
  w.d.relic_setup_prompt_pending = w.d.relic_markers_11e.length > 0;
  w.log(`11e relic markers placed on ${strArr(w.d.relic_markers_11e)}`);
}

/**
 * MissionManager.initialize_dispositions_11e(p1, p2): each player's card is
 * their own deck vs the opponent's disposition; resets the 11e primary state,
 * places the relic markers and writes meta.dispositions_11e. (The mission
 * actions it registered into ActionsManager are derived from this state in
 * actions.ts.)
 */
export function initializeDispositions11e(ctx: EngineContext, state: State, tx: Tx, p1Disposition: string, p2Disposition: string): void {
  withMm(ctx, state, tx, (w) => {
    let p1 = p1Disposition;
    let p2 = p2Disposition;
    if (!primaryCards(w.ctx).isValidDisposition(p1)) {
      w.log(`11e unknown disposition '${p1}' for P1, using take_and_hold`);
      p1 = 'take_and_hold';
    }
    if (!primaryCards(w.ctx).isValidDisposition(p2)) {
      w.log(`11e unknown disposition '${p2}' for P2, using take_and_hold`);
      p2 = 'take_and_hold';
    }
    w.d.player_dispositions = { '1': p1, '2': p2 };
    // GODOT DEFECT MISSION-CARDS: seven cards score differently from the published ones (./published.ts)
    const drawn = (own: string, opp: string): Dict => { const c = primaryCards(w.ctx).getCard(own, opp); return publishedMissions(state) ? publishedCard(c) : c; };
    w.d.player_primary_missions = { '1': drawn(p1, p2), '2': drawn(p2, p1) };
    w.d.primary_vp_this_turn = { '1': 0, '2': 0 };
    w.d.control_at_turn_start = {};
    w.d.eog_primary_scored = false;
    w.d.primary_state_11e = { '1': blankPrimaryState11e(), '2': blankPrimaryState11e() };
    w.d.alive_at_turn_start_11e = {};
    w.touch('player_dispositions', 'player_primary_missions', 'primary_vp_this_turn', 'control_at_turn_start', 'eog_primary_scored', 'primary_state_11e', 'alive_at_turn_start_11e');
    setupRelicMarkers11e(w);
    w.log('11e mission actions registered for the disposition cards');
    // GameState.state.meta["dispositions_11e"] = player_dispositions.duplicate(true) (a direct write in Godot)
    w.applyState([{ op: 'set', path: 'meta.dispositions_11e', value: structuredClone(w.d.player_dispositions) }]);
    for (const pk of ['1', '2']) {
      const card = w.card(pk);
      const disp = dictOf(w.d.player_dispositions);
      w.log(
        `11e P${pk} disposition ${str(disp[pk])} vs ${str(disp[pk === '1' ? '2' : '1'])} -> primary mission '${str(get(card, 'name', '?'))}'${truthy(get(card, 'approximate', false)) ? ' (approximate)' : ''}`,
      );
    }
  });
}

// ------------------------------------------------------------ turn start, Condemn

/** MissionManager._auto_condemn_11e. */
function autoCondemn11e(w: MmWork, player: number): void {
  const pk = String(player);
  const st = w.pst(pk);
  const condemned = condemnEligibleUnits11e(w.state, player).slice(0, publishedMissions(w.state) ? condemnable(w.state, player).max : 3);
  st.condemned = condemned;
  if (condemned.length > 0) w.log(`11e Punishment \u2014 P${pk} condemns ${strArr(condemned)}`);
}

/** `"R%dP%d" % [GameState.get_battle_round(), player]`. */
export function turnKey(state: State, player: number): string {
  return `R${Math.trunc(battleRound(state))}P${player}`;
}

/**
 * MissionManager.on_turn_start_11e(player): opens the per-turn VP window,
 * snapshots start-of-turn control and the units on the battlefield, resets
 * the per-turn marker state of both players, and runs the Punishment
 * auto-Condemn (unless already answered this turn).
 */
export function onTurnStart11e(ctx: EngineContext, state: State, tx: Tx, player: number): void {
  withMm(ctx, state, tx, (w) => {
    const pk = String(player);
    w.d.primary_vp_this_turn[pk] = 0;
    dictOf(w.d.control_at_turn_start)[pk] = controlledObjectives(w, player);
    const alive: Dict = {};
    for (const unitId of Object.keys(unitsOf(state))) if (unitOnBattlefield11e(state, unitId)) alive[unitId] = true;
    dictOf(w.d.alive_at_turn_start_11e)[pk] = alive;
    for (const spk of Object.keys(dictOf(w.d.primary_state_11e))) {
      const st = w.pst(spk);
      st.intel_placed_this_turn = 0;
      st.sensor_swept_this_turn = false;
      st.condemned_left_this_turn = false;
      st.card_action_resolved_this_turn = false;
      st.condemn_prompt_pending = false;
      st.decoyed_this_turn = [];
      st.trapped_this_turn = [];
      st.sabotage_started_this_turn = false;
      st.sabotaged_this_turn = [];
      st.vanguard_started_this_turn = false;
      st.vanguard_completed_this_turn = false;
      st.intel_started_this_turn = false;
      st.intel_units_this_turn = 0;
    }
    if (publishedMissions(state)) startTurn(w, player);
    if (w.cardId(pk) === 'punishment') {
      const key = turnKey(state, player);
      const st = w.pst(pk);
      if (get<unknown>(st, 'condemn_resolved_turn', '') === key) {
        w.log(`11e Condemn already answered for ${key} \u2014 keeping ${strArr(get(st, 'condemned', []))}`);
      } else {
        autoCondemn11e(w, player);
        if (condemnEligibleUnits11e(state, player).length > 0) st.condemn_prompt_pending = true;
      }
    }
    refreshCardActionVisuals11e(w);
    w.log(`11e turn start P${pk} \u2014 controls ${strArr(dictOf(w.d.control_at_turn_start)[pk])}`);
  });
}

// ------------------------------------------------------------ scoring windows

/**
 * MissionManager.score_primary_objectives at 11e (MissionManager.gd:1137-1150):
 * the active player's Command-phase conditions; a no-op from Round 5, where
 * score_primary_eot_11e scores them instead.
 */
export function scorePrimaryObjectives11e(ctx: EngineContext, state: State, tx: Tx): void {
  withMm(ctx, state, tx, (w) => {
    if (Object.keys(dictOf(w.d.player_primary_missions)).length === 0) {
      // KNOWN DIVERGENCE (plan §10.1, 11e only): with no 11e disposition cards Godot falls back to
      // the 10e current_mission dispatch (MissionManager.gd:1152-1185: hold_objectives /
      // hold_and_kill / supply_drop / purge_the_foe / sites_of_power / hold_and_burn / ritual /
      // terraform + _process_round_start_events) and scores e.g. 5 VP per held objective; the
      // engine scores nothing. States built by initializeMission always have the 11e cards.
      ctx.logger.warn(`MissionManager: no 11e primary missions in the state — Godot's 10e '${String(dictOf(get(state, 'mission_manager', {})).current_mission?.scoring_type ?? 'hold_objectives')}' scoring is not ported (plan §10.1): no primary VP`);
      return;
    }
    const br = battleRound(state);
    if (br >= 5) {
      w.log('11e R5 \u2014 Command-phase primary scoring deferred to end of turn');
      return;
    }
    scorePrimary11e(w, activePlayer(state), br, 'command');
  });
}

/** MissionManager._update_condemned_left_11e(card_owner, turn_owner). */
function updateCondemnedLeft11e(w: MmWork, cardOwner: number, turnOwner: number): void {
  const st = w.pst(cardOwner);
  if (Object.keys(st).length === 0 || arrOf(get(st, 'condemned', [])).length === 0) return;
  const snapshot = dictOf(get(w.d.alive_at_turn_start_11e, String(turnOwner), {}));
  for (const unitId of arrOf(st.condemned)) {
    const gone = publishedMissions(w.state) ? condemnedGone(w.state, str(unitId), snapshot) : Object.hasOwn(snapshot, str(unitId)) && !unitOnBattlefield11e(w.state, str(unitId));
    if (gone) {
      st.condemned_left_this_turn = true;
      w.log(`11e Condemned unit ${str(unitId)} left the battlefield`);
      return;
    }
  }
}

/** Godot `arr.append(x)` on a list stored in the work (creating it when Godot's `st[k]` would be absent is an error there). */
function listOf(st: Dict, key: string): unknown[] {
  if (!Array.isArray(st[key])) st[key] = [];
  return st[key] as unknown[];
}

/**
 * MissionManager._run_primary_auto_actions_11e: the decoy scrub (both
 * players), then the deterministic card-action backstop unless the player
 * already resolved / declined it this turn, then the owner's Condemned check.
 */
function runPrimaryAutoActions11e(w: MmWork, player: number, br: number): void {
  const pk = String(player);
  const st = w.pst(pk);
  if (Object.keys(st).length === 0) return;
  const cardId = w.cardId(pk);

  // GODOT DEFECT MISSION-CARDS fixed: markers go when a Surveil the Foe unit ends a move there (onMovesEnded), not now
  for (const spk of publishedMissions(w.state) ? [] : Object.keys(dictOf(w.d.primary_state_11e))) {
    const owner = gdIntOf(spk);
    const sst = w.pst(spk);
    const kept: unknown[] = [];
    for (const objId of arrOf(get(sst, 'decoyed', []))) {
      if (inArr(get(sst, 'decoyed_this_turn', []), objId) || !enemyUnitInRangeOfObjective11e(w.state, owner, str(objId))) kept.push(objId);
      else w.log(`11e decoy on ${str(objId)} scrubbed (enemy in range)`);
    }
    sst.decoyed = kept;
  }

  if (truthy(get(st, 'card_action_resolved_this_turn', false))) {
    w.log(`11e card action already resolved by P${pk} this turn \u2014 auto-pick skipped`);
  } else if (publishedMissions(w.state)) {
    // GODOT DEFECT MISSION-CARDS fixed: the cards' actions are taken in the Shooting phase; only Consecrate chooses now
    if (cardId === 'consecrate') consecrate(w, player, null);
  } else {
    switch (cardId) {
      case 'triangulation':
        for (const objId of controlledObjectives(w, player)) {
          if (!inArr(st.triangulated, objId)) {
            listOf(st, 'triangulated').push(objId);
            w.log(`11e Triangulated ${objId} (P${pk})`);
            break;
          }
        }
        break;
      case 'consecrate':
        if (killsThisTurn(w.state, player) >= 1) {
          for (const objId of controlledObjectives(w, player)) {
            if (isHomeObjective11e(w.state, objId, player) || inArr(st.consecrated, objId)) continue;
            listOf(st, 'consecrated').push(objId);
            w.log(`11e Consecrated ${objId} (P${pk})`);
            break;
          }
        }
        break;
      case 'smoke_and_mirrors':
        if (!Object.hasOwn(st, 'decoyed_this_turn')) st.decoyed_this_turn = [];
        for (const objId of controlledObjectives(w, player)) {
          if (isHomeObjective11e(w.state, objId, player) || inArr(st.decoyed_ever, objId)) continue;
          listOf(st, 'decoyed').push(objId);
          listOf(st, 'decoyed_this_turn').push(objId);
          if (!inArr(st.decoyed_ever, objId)) listOf(st, 'decoyed_ever').push(objId);
          w.log(`11e Decoyed ${objId} (P${pk})`);
        }
        break;
      case 'vital_link': {
        const mine = controlledCentrals11e(w, player);
        if (mine.length > 0) {
          st.operation_markers = gdIntOf(get(st, 'operation_markers', 0)) + 1;
          if (centralObjectiveIds11e(w.state).length > 1) {
            // two central objectives: the marker stays with the one it was placed on; the one with the most markers takes it
            const at = { ...dictOf(get(st, 'operation_markers_at', {})) };
            const id = mine.reduce((a, b) => (gdIntOf(get(at, b, 0)) > gdIntOf(get(at, a, 0)) ? b : a));
            at[id] = gdIntOf(get(at, id, 0)) + 1;
            st.operation_markers_at = at;
          }
          w.log(`11e Vital Link operation marker ${st.operation_markers} placed (P${pk})`);
        }
        break;
      }
      case 'death_trap': {
        const wanted = boobyTrapCandidates11e(w, player).map((e) => e.id);
        const assign = assignBoobyTrapUnits11e(w, player, wanted);
        if (!Object.hasOwn(st, 'trapped_this_turn')) st.trapped_this_turn = [];
        for (const fid of assign.granted) {
          listOf(st, 'trapped').push(fid);
          listOf(st, 'trapped_this_turn').push(fid);
          w.log(`11e Booby Trapped ${fid} (P${pk}, unit ${str(findKey(assign.units, fid))})`);
        }
        if (assign.refused.length > 0) w.log(`11e Booby Trap skipped ${assign.refused.length} area(s) \u2014 no spare unit (P${pk})`);
        break;
      }
      case 'gather_intel':
        if (br >= 2) {
          for (const obj of stateObjectives(w.state)) {
            const objId = get<unknown>(obj, 'id', '');
            if (get<unknown>(obj, 'zone', '') !== 'no_mans_land' || inArr(st.intel_tokens, objId)) continue;
            if (friendlyUnitInRangeOfObjective11e(w.state, player, str(objId))) {
              listOf(st, 'intel_tokens').push(objId);
              st.intel_placed_this_turn = gdIntOf(get(st, 'intel_placed_this_turn', 0)) + 1;
              w.log(`11e intel token on ${str(objId)} (P${pk})`);
            }
          }
        }
        break;
      case 'extract_relic':
      case 'locate_and_deny':
        if (w.d.relic_markers_11e.length > 1) {
          if (controlledCentrals11e(w, player).some((id) => friendlyUnitInRangeOfObjective11e(w.state, player, id))) {
            const removed = w.d.relic_markers_11e.pop();
            st.sensor_swept_this_turn = true;
            w.d.relic_setup_prompt_pending = false;
            w.log(`11e Sensor Sweep removed marker ${str(removed)} (P${pk}, ${w.d.relic_markers_11e.length} left)`);
          }
        }
        break;
      default:
        break;
    }
  }

  updateCondemnedLeft11e(w, player, player);
  refreshCardActionVisuals11e(w);
}

/**
 * MissionManager.score_primary_eot_11e(player): auto card actions, then the
 * active player's EOT and end-of-any-turn conditions (plus Command conditions
 * in Round 5), then the opponent's Condemned check and end-of-any-turn ones.
 */
export function scorePrimaryEot11e(ctx: EngineContext, state: State, tx: Tx, player: number): void {
  withMm(ctx, state, tx, (w) => {
    if (Object.keys(dictOf(w.d.player_primary_missions)).length === 0) return;
    const br = battleRound(state);
    runPrimaryAutoActions11e(w, player, br);
    scorePrimary11e(w, player, br, 'eot');
    scorePrimary11e(w, player, br, 'eot_any');
    if (br >= 5) scorePrimary11e(w, player, br, 'command');
    const opponent = 3 - player;
    updateCondemnedLeft11e(w, opponent, player);
    scorePrimary11e(w, opponent, br, 'eot_any');
  });
}

/** MissionManager.score_primary_eog_11e: both players' end-of-game conditions, once. */
export function scorePrimaryEog11e(ctx: EngineContext, state: State, tx: Tx): void {
  withMm(ctx, state, tx, (w) => {
    if (Object.keys(dictOf(w.d.player_primary_missions)).length === 0) return;
    if (w.d.eog_primary_scored) return;
    w.d.eog_primary_scored = true;
    w.touch('eog_primary_scored');
    const br = battleRound(state);
    for (const player of [1, 2]) scorePrimary11e(w, player, br, 'eog');
  });
}
