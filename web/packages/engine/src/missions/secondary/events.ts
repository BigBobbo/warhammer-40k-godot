// Turn start, unit destruction (kill records + while-active scoring) and
// action completion (SecondaryMissionManager.gd:1887-2107).
//
// check_and_report_unit_destroyed is what Godot's ShootingPhase (:315),
// FightPhase (:410) and ScoringPhase (:1007) call after a kill; the engine's
// kill paths call checkAndReportUnitDestroyedTx at the same points.

import { dist } from '../../compat/f32.ts';
import type { EngineContext, State } from '../../core/registry.ts';
import type { Tx } from '../../core/tx.ts';
import { baseRadiusPx } from '../../geometry/bases.ts';
import { missionState } from '../state.ts';
import { modelWithinInchesOfObjective, objectiveHostAreas11e } from '../objectiveRange.ts';
import { stateObjectives } from '../objectives.ts';
import { arrOf, dictOf, gdIntOf, get, isAlive, posPx, stateTerrainPieces } from '../util.ts';
import type { Dict } from '../util.ts';
import { TIMING_WHILE_ACTIVE } from './cards.ts';
import { autoAssignGuards } from './interactions.ts';
import { MAX_FIXED_MISSION_VP, SmmWork, withSmm } from './state.ts';
import { awardSecondaryVp } from './vp.ts';

/** SMM.on_turn_start (SMM:1887-1911). Reads MissionManager.objective_control_state. */
export function onTurnStart(w: SmmWork, player: number): void {
  w.d.units_destroyed_this_turn = [];
  for (const pk of Object.keys(w.d.player_state)) {
    const st = w.ps(pk);
    st.secondary_vp_this_turn = 0;
    for (const m of st.active) {
      m.vp_scored_this_turn = 0;
      delete m.pending_score_vp;
      delete m.score_held;
    }
  }
  w.d.while_active_vp_this_window = {};
  w.d.objective_control_at_turn_start = { ...missionState(w.state).objective_control_state };
  if (!Array.isArray(w.d.active_actions[String(player)])) w.d.active_actions[String(player)] = [];
  w.d.active_actions[String(player)] = [];
  for (const m of w.ps(player).active) {
    if (m.id === 'burden_of_trust' && !m.pending_interaction) autoAssignGuards(w, player, m);
  }
  w.log(`Turn start for Player ${player} - snapshot objectives`);
}

export const onTurnStartTx = (ctx: EngineContext, state: State, tx: Tx, player: number): void => withSmm(ctx, state, tx, (w) => onTurnStart(w, player));

/** SMM.on_unit_destroyed (SMM:1913-1928): record, then while-active cards of the other player. */
export function onUnitDestroyed(w: SmmWork, destroyed: Dict): void {
  w.d.units_destroyed_this_turn.push(destroyed);
  w.log(`Recorded unit destruction: ${String(get(destroyed, 'unit_name', get(destroyed, 'unit_id', 'unknown')))}`);
  for (const p of [1, 2]) {
    if (get(destroyed, 'owner', 0) === p) continue;
    checkWhileActiveMissions(w, p, destroyed);
  }
}

/** SMM._check_while_active_missions (SMM:1930-1975). */
export function checkWhileActiveMissions(w: SmmWork, player: number, destroyed: Dict): void {
  const pk = String(player);
  const st = w.ps(player);
  const window = w.whileActiveWindow;
  for (const m of st.active) {
    if (m.pending_interaction) continue;
    const scoring = dictOf(m.scoring);
    if (get<unknown>(scoring, 'when', '') !== TIMING_WHILE_ACTIVE) continue;
    const maxVp = gdIntOf(get(scoring, 'max_vp_per_score', 999));
    const key = `${pk}_${m.id}`;
    const accumulated = gdIntOf(get(window, key, 0));
    if (accumulated >= maxVp) continue;
    for (const cond of arrOf(get(scoring, 'conditions', []))) {
      const check = String(get(cond, 'check', ''));
      const vp = gdIntOf(get(cond, 'vp', 0));
      let matches = false;
      if (check === 'enemy_unit_destroyed') matches = true;
      else if (check === 'enemy_bodyguard_or_non_character_unit_destroyed') matches = !get(destroyed, 'is_character', false) || !!get(destroyed, 'is_bodyguard', false);
      else if (check === 'enemy_unit_destroyed_within_objective_range') matches = !!get(destroyed, 'was_near_objective', false);
      if (!matches) continue;
      // `accumulated` is the value read before the loop (Godot does not re-read it per condition).
      let award = Math.min(vp, maxVp - accumulated);
      if ((st.mode ?? 'tactical') === 'fixed') award = Math.min(award, MAX_FIXED_MISSION_VP - gdIntOf(m.vp_scored));
      if (award > 0) {
        const actual = awardSecondaryVp(w, player, award, m.id);
        if (actual > 0) {
          m.vp_scored = gdIntOf(m.vp_scored) + actual;
          m.vp_scored_this_turn = gdIntOf(get(m, 'vp_scored_this_turn', 0)) + actual;
          window[key] = accumulated + actual;
          w.emit({ type: 'victory_points_scored', player, points: actual, reason: 'secondary', missionId: m.id });
          w.log(`Player ${player} scored ${actual} VP (while active) from ${m.name}`);
        }
      }
    }
  }
}

/** SMM.on_action_completed (SMM:1977-1980). */
export function onActionCompleted(w: SmmWork, player: number, actionData: Dict): void {
  const pk = String(player);
  if (!Array.isArray(w.d.active_actions[pk])) w.d.active_actions[pk] = [];
  w.d.active_actions[pk].push(actionData);
  w.log(`Player ${player} completed action: ${String(get(actionData, 'action_name', ''))}`);
}

export const onActionCompletedTx = (ctx: EngineContext, state: State, tx: Tx, player: number, actionData: Dict): void =>
  withSmm(ctx, state, tx, (w) => onActionCompleted(w, player, actionData));

/** SMM._check_unit_near_any_objective (SMM:2066-2104): any model (alive or not) within 3" (terrain objectives: of the area). */
export function unitNearAnyObjective(state: Dict, unit: Dict): boolean {
  const objectives = stateObjectives(state);
  if (objectives.length === 0) return false;
  const rangePx = 3.0 * 40;
  const features = stateTerrainPieces(state);
  for (const obj of objectives) {
    const objPos = posPx(get(obj, 'position', null));
    if (objPos === null) continue;
    if (objectiveHostAreas11e(obj, features).length > 0) {
      for (const model of arrOf(get(unit, 'models', []))) {
        const m = dictOf(model);
        if (get(m, 'position', null) !== null && modelWithinInchesOfObjective(m, obj, 3.0, features)) return true;
      }
      continue;
    }
    for (const model of arrOf(get(unit, 'models', []))) {
      const m = dictOf(model);
      const pos = posPx(get(m, 'position', null));
      if (pos === null) continue;
      if (dist(pos, objPos) <= rangePx + baseRadiusPx(get(m, 'base_mm', 32))) return true;
    }
  }
  return false;
}

/**
 * SMM.check_and_report_unit_destroyed (SMM:1982-2064): when every model of the
 * unit is dead and it was not reported this turn, record it (and score
 * while-active cards); then the same for its attached characters.
 */
export function checkAndReportUnitDestroyed(w: SmmWork, unitId: string): void {
  for (const already of w.d.units_destroyed_this_turn) if (get(already, 'unit_id', '') === unitId) return;
  const unit = dictOf(dictOf(get(w.state, 'units', {}))[unitId]);
  if (Object.keys(unit).length === 0) return;
  const models = arrOf(get(unit, 'models', []));
  if (models.length === 0) return;
  for (const m of models) if (isAlive(m)) return;
  const meta = dictOf(get(unit, 'meta', {}));
  const keywords = arrOf(get(meta, 'keywords', []));
  const upperKw = keywords.map((k) => String(k).toUpperCase());
  const profiles = dictOf(get(meta, 'model_profiles', {}));
  const labels: string[] = [];
  for (const m of models) {
    const mt = String(get(m, 'model_type', ''));
    if (mt !== '' && Object.hasOwn(profiles, mt)) {
      const label = String(get(profiles[mt], 'label', mt));
      if (!labels.includes(label)) labels.push(label);
    }
  }
  let maxW = 0;
  const modelWounds: number[] = [];
  for (const m of models) {
    const wv = gdIntOf(get(m, 'wounds', 1));
    modelWounds.push(wv);
    maxW = Math.max(maxW, wv);
  }
  const attached = arrOf(get(dictOf(get(unit, 'attachment_data', {})), 'attached_characters', []));
  const destroyed: Dict = {
    unit_id: unitId,
    unit_name: get(meta, 'name', unitId),
    owner: get(unit, 'owner', 0),
    keywords: structuredClone(keywords),
    points: gdIntOf(get(meta, 'points', 0)),
    max_model_wounds: maxW,
    model_wounds: modelWounds,
    starting_strength: models.length,
    is_character: upperKw.includes('CHARACTER'),
    is_infantry: upperKw.includes('INFANTRY'),
    is_monster: upperKw.includes('MONSTER'),
    is_vehicle: upperKw.includes('VEHICLE'),
    is_bodyguard: attached.length > 0 || upperKw.includes('BODYGUARD'),
    was_near_objective: unitNearAnyObjective(w.state, unit),
    model_types: labels,
  };
  w.log(`Unit ${unitId} (${String(destroyed.unit_name)}) fully destroyed!${labels.length ? ` [types: ${labels.join(', ')}]` : ''} Reporting...`);
  onUnitDestroyed(w, destroyed);
  for (const charId of attached) checkAndReportUnitDestroyed(w, String(charId));
}

/** check_and_report_unit_destroyed as one call (what the kill paths use). */
export function checkAndReportUnitDestroyedTx(ctx: EngineContext, state: State, tx: Tx, unitId: string): void {
  withSmm(ctx, state, tx, (w) => checkAndReportUnitDestroyed(w, unitId));
}
