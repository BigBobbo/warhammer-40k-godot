// MissionManager getters the SCORING phase needs (autoloads/MissionManager.gd
// 3392-3540): get_vp_summary (the game-winner source, ScoringPhase.gd:811-821),
// record_vp_snapshot / get_vp_timeline (P3-128), get_objective_control_summary,
// plus the small accessors next to them. 10e-only getters (burn state) are not
// ported.

import type { EngineContext, State } from '../../core/registry.ts';
import type { Tx } from '../../core/tx.ts';
import { str } from '../../compat/format.ts';
import { arrOf, dictOf, get } from '../util.ts';
import type { Dict } from '../util.ts';
import { missionState, objectiveControlKeysInGodotOrder } from '../state.ts';
import { withMm } from './state.ts';
import { godotDefectOn } from '../../engine/defects.ts';

function playerData(state: State, pk: string): Dict {
  return dictOf(get(dictOf(get(state, 'players', {})), pk, {}));
}

export interface VpLine {
  total: unknown;
  primary: unknown;
  secondary: unknown;
}

/** MissionManager.get_vp_summary: {player1: {total, primary, secondary}, player2: {...}} (values as stored, default 0). */
export function getVpSummary(state: State): { player1: VpLine; player2: VpLine } {
  const line = (pk: string): VpLine => {
    const p = playerData(state, pk);
    return { total: get(p, 'vp', 0), primary: get(p, 'primary_vp', 0), secondary: get(p, 'secondary_vp', 0) };
  };
  return { player1: line('1'), player2: line('2') };
}

/**
 * MissionManager.record_vp_snapshot(battle_round): `_vp_timeline[battle_round]`
 * = both players' {total, primary, secondary}. Godot keys it by the int round;
 * the saved dump (JSON) has the string key, as here.
 */
export function recordVpSnapshot(ctx: EngineContext, state: State, tx: Tx, battleRound: number): void {
  withMm(ctx, state, tx, (w) => {
    const snap = (pk: string): Dict => {
      const p = playerData(state, pk);
      return { total: get(p, 'vp', 0), primary: get(p, 'primary_vp', 0), secondary: get(p, 'secondary_vp', 0) };
    };
    const entry = { '1': snap('1'), '2': snap('2') };
    w.d.vp_timeline[String(Math.trunc(battleRound))] = entry;
    w.touch('vp_timeline');
    w.log(`P3-128 VP snapshot for round ${Math.trunc(battleRound)} \u2014 P1: ${str(entry['1'].total)} VP, P2: ${str(entry['2'].total)} VP`);
  });
}

/** MissionManager.get_vp_timeline (a deep copy). */
export function getVpTimeline(state: State): Dict {
  return structuredClone(missionState(state).vp_timeline);
}

export interface ObjectiveControlSummary {
  objectives: { [objectiveId: string]: unknown };
  player1_controlled: number;
  player2_controlled: number;
  contested: number;
  /** PM3 fixed only: objectives nobody controls that are not in a stand-off (no OC in range at all). */
  uncontrolled?: number;
}

/**
 * MissionManager.get_objective_control_summary (removed / burned objectives skipped; 0 counts as "contested").
 * PM3 fixed: "contested" only for a stand-off (both players have OC in range and tie: the room's
 * objective_contested_state flag, 14.02); any other objective nobody controls counts as "uncontrolled".
 */
export function getObjectiveControlSummary(state: State): ObjectiveControlSummary {
  const ms = missionState(state);
  const summary: ObjectiveControlSummary = { objectives: {}, player1_controlled: 0, player2_controlled: 0, contested: 0 };
  const pm3Fixed = !godotDefectOn(state, 'PM3'); // GODOT DEFECT PM3 (below)
  if (pm3Fixed) summary.uncontrolled = 0;
  const removed = arrOf(ms.removed_objectives);
  const burned = arrOf(ms.burned_objectives_arr);
  for (const objId of objectiveControlKeysInGodotOrder(state, ms.objective_control_state)) {
    if (removed.includes(objId) || burned.includes(objId)) continue;
    const controller = ms.objective_control_state[objId];
    summary.objectives[objId] = controller;
    // GODOT DEFECT PM3: every uncontrolled objective (0) counts as "contested", stand-off or empty
    if (controller === 1) summary.player1_controlled += 1;
    else if (controller === 2) summary.player2_controlled += 1;
    else if (pm3Fixed && ms.objective_contested_state?.[objId] !== true) summary.uncontrolled! += 1; // GODOT DEFECT PM3 fixed
    else summary.contested += 1;
  }
  return summary;
}

/** MissionManager.is_objective_active (not removed, not burned). */
export function isObjectiveActive(state: State, objId: string): boolean {
  const ms = missionState(state);
  return !arrOf(ms.removed_objectives).includes(objId) && !arrOf(ms.burned_objectives_arr).includes(objId);
}

/** MissionManager.get_removed_objectives (removed + burned, deduplicated). */
export function getRemovedObjectives(state: State): unknown[] {
  const ms = missionState(state);
  const all = [...arrOf(ms.removed_objectives)];
  for (const id of arrOf(ms.burned_objectives_arr)) if (!all.includes(id)) all.push(id);
  return all;
}

/** MissionManager.get_current_mission_id / get_mission_type. */
export function getCurrentMissionId(state: State): unknown {
  return get(missionState(state).current_mission, 'id', 'take_and_hold');
}

/** MissionManager.get_current_mission_name. */
export function getCurrentMissionName(state: State): unknown {
  return get(missionState(state).current_mission, 'name', 'Take and Hold');
}

/** MissionManager.get_primary_mission_for_player (a deep copy of the card, {} when none). */
export function getPrimaryMissionForPlayer(state: State, player: number): Dict {
  return structuredClone(dictOf(get(missionState(state).player_primary_missions, String(player), {})));
}

/** MissionManager.player_dispositions (read). */
export function getPlayerDispositions(state: State): Dict {
  return structuredClone(missionState(state).player_dispositions);
}
