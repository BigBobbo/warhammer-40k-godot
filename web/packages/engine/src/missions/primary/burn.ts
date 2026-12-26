// Scorched Earth (10e mission pack, MissionData `scorched_earth`, scoring_type hold_and_burn): the BURN OBJECTIVE
// action's MissionManager half. Godot commit 5085ea6ed (P2-82) added get_burnable_objectives_for_unit /
// register_burn_action / score_end_of_game_burn_bonus; a later MissionManager rewrite lost the first two, so
// ShootingPhase's BURN_OBJECTIVE calls a nonexistent function (GODOT DEFECT R1-5 = Y4-10's slice: "Nonexistent
// function", 620 SCRIPT ERRORs a game). These are the 5085ea6ed functions over the current MissionManager state model
// (mission_manager.burned_objectives_meta = Godot's _burned_objectives, burned_objectives_arr = burned_objectives:
// every control / scoring / query path already skips the ids there), used only with the R1-5 fix on
// (phases/shooting/actions-11e.ts DEFAULT_MISSION_ACTIONS, phases/scoring/scoring.ts handleGameEndTurn).
// There is no Godot oracle (Godot has no working burn): the tests pin the 5085ea6ed behaviour.

import type { Change } from '../../core/diff.ts';
import type { EngineEvent } from '../../engine/events.ts';
import { edgeToPointDistancePx } from '../../geometry/measure.ts';
import { missionState, mmPath, mmSetKey } from '../state.ts';
import { arrOf, dictOf, gdIntOf, gdStr, geomModel, get, isAlive, posPx } from '../util.ts';
import type { Dict } from '../util.ts';
import { awardPrimaryVp11e } from '../vp.ts';

/** Measurement.inches_to_px(3.78740157): objective range from the marker centre (3" + the 40 mm marker radius). */
const BURN_RANGE_PX = 3.78740157 * 40;

function currentMission(state: Dict): Dict {
  return dictOf(get(missionState(state), 'current_mission', {}));
}

/** MissionManager.is_scorched_earth_mission (MissionManager.gd:3403). */
export function isScorchedEarthMission(state: Dict): boolean {
  const m = currentMission(state);
  return gdStr(get(m, 'id', '')) === 'scorched_earth' || gdStr(get(m, 'scoring_type', '')) === 'hold_and_burn';
}

function scoringRule(state: Dict, key: string, def: number): number {
  return gdIntOf(get(dictOf(get(currentMission(state), 'scoring_rules', {})), key, def));
}

/**
 * MissionManager.get_burnable_objectives_for_unit (5085ea6ed): the objectives in No Man's Land or the ENEMY
 * deployment zone, not burned yet, controlled by the unit's owner, with an alive model of the unit within range
 * (base edge to marker centre <= 3.787"). [{objective_id, zone, burn_vp, position}] in board order.
 */
export function burnableObjectivesForUnit(state: Dict, unitId: string): Dict[] {
  if (!isScorchedEarthMission(state)) return [];
  const unit = dictOf(get(dictOf(get(state, 'units', {})), unitId, {}));
  if (Object.keys(unit).length === 0) return [];
  const owner = gdIntOf(get(unit, 'owner', 0));
  if (owner === 0) return [];
  const ms = missionState(state);
  const burnableZones = ['no_mans_land', owner === 1 ? 'player2' : 'player1'];
  const burned = dictOf(ms.burned_objectives_meta);
  const burnedArr = arrOf(ms.burned_objectives_arr);
  const control = dictOf(ms.objective_control_state);
  const out: Dict[] = [];
  for (const o of arrOf(get(dictOf(get(state, 'board', {})), 'objectives', []))) {
    const obj = dictOf(o);
    const objId = gdStr(get(obj, 'id', ''));
    if (Object.hasOwn(burned, objId) || burnedArr.includes(objId)) continue;
    const zone = gdStr(get(obj, 'zone', ''));
    if (!burnableZones.includes(zone)) continue;
    if (gdIntOf(get(control, objId, 0)) !== owner) continue;
    const objPx = posPx(get(obj, 'position', null)) ?? { x: 0, y: 0 };
    let inRange = false;
    for (const m of arrOf(get(unit, 'models', []))) {
      if (!isAlive(m) || get(dictOf(m), 'position', null) === null) continue;
      if (edgeToPointDistancePx(geomModel(dictOf(m)), objPx) <= BURN_RANGE_PX) {
        inRange = true;
        break;
      }
    }
    if (!inRange) continue;
    const burnVp = zone === 'no_mans_land' ? scoringRule(state, 'burn_nml_vp', 5) : scoringRule(state, 'burn_enemy_vp', 10);
    out.push({ objective_id: objId, zone, burn_vp: burnVp, position: get(obj, 'position', null) });
  }
  return out;
}

/**
 * MissionManager.register_burn_action (5085ea6ed): the objective burns at once (the Shooting phase already checked
 * range and control): recorded in burned_objectives_meta {player, unit_id, zone} and burned_objectives_arr, its
 * control state and any sticky lock dropped. null when it is not a burn target of the unit.
 */
export function registerBurnChanges(state: Dict, unitId: string, objectiveId: string): { changes: Change[]; events: EngineEvent[] } | null {
  if (!isScorchedEarthMission(state)) return null;
  const target = burnableObjectivesForUnit(state, unitId).find((b) => b.objective_id === objectiveId);
  if (target === undefined) return null;
  const ms = missionState(state);
  const owner = gdIntOf(get(dictOf(get(dictOf(get(state, 'units', {})), unitId, {})), 'owner', 0));
  const changes: Change[] = [
    mmSetKey(state, 'burned_objectives_meta', objectiveId, { player: owner, unit_id: unitId, zone: target.zone }),
    { op: 'set', path: mmPath('burned_objectives_arr'), value: [...arrOf(ms.burned_objectives_arr), objectiveId] },
  ];
  if (Object.hasOwn(dictOf(ms.objective_control_state), objectiveId)) changes.push({ op: 'remove', path: mmPath('objective_control_state', objectiveId) });
  if (Object.hasOwn(dictOf(ms.sticky_objectives), objectiveId)) changes.push({ op: 'remove', path: mmPath('sticky_objectives', objectiveId) });
  return { changes, events: [{ type: 'phase_signal', name: 'objective_burned', data: { objective_id: objectiveId, player: owner } }, { type: 'phase_signal', name: 'objective_removed', data: { objective_id: objectiveId } }] as EngineEvent[] };
}

/**
 * MissionManager.score_end_of_game_burn_bonus (5085ea6ed): +burn_nml_vp (5) per burned No Man's Land objective and
 * +burn_enemy_vp (10) per burned enemy deployment-zone objective, to the player who burned it (end-of-game primary VP).
 */
export function endOfGameBurnBonus(state: Dict): { changes: Change[]; events: EngineEvent[] } {
  const out = { changes: [] as Change[], events: [] as EngineEvent[] };
  if (!isScorchedEarthMission(state)) return out;
  const nml = scoringRule(state, 'burn_nml_vp', 5);
  const enemy = scoringRule(state, 'burn_enemy_vp', 10);
  const vp: { [p: number]: number } = { 1: 0, 2: 0 };
  const reasons: { [p: number]: string[] } = { 1: [], 2: [] };
  const burned = dictOf(missionState(state).burned_objectives_meta);
  for (const objId of Object.keys(burned)) {
    const b = dictOf(burned[objId]);
    const player = gdIntOf(get(b, 'player', 0));
    if (player !== 1 && player !== 2) continue;
    const isNml = gdStr(get(b, 'zone', '')) === 'no_mans_land';
    vp[player] += isNml ? nml : enemy;
    reasons[player].push(`${objId} (${isNml ? `NML +${nml}` : `Enemy DZ +${enemy}`})`);
  }
  for (const p of [1, 2]) {
    if (vp[p] <= 0) continue;
    // each award reads and writes only its own players.<p> keys (eog: no per-turn window), so both read `state`
    const award = awardPrimaryVp11e(state, p, vp[p], `Burn bonus: ${reasons[p].join(', ')}`, 'eog');
    out.changes.push(...award.changes);
    out.events.push(...award.events);
  }
  return out;
}
