// When-drawn target resolution (Marked for Death, A Tempting Target, Beacon),
// Burden of Trust guards, the pending-interaction query, and the board
// markers those cards put on units (SecondaryMissionManager.gd:2108-2637).
//
// Godot wrote unit `flags.beacon` / `flags.marked_for_death` straight into
// GameState (no diff, port-inventory missions.md §3); they are diffs here, on
// the same paths, applied when Godot wrote them. Objective markers (Tempting
// Target labels) are UI only (ObjectiveVisual) and have no state effect.

import { dist } from '../../compat/f32.ts';
import type { V } from '../../compat/f32.ts';
import type { EngineContext, State } from '../../core/registry.ts';
import type { Tx } from '../../core/tx.ts';
import { baseRadiusPx } from '../../geometry/bases.ts';
import { Phase, UnitStatus } from '../../state/schema.ts';
import { modelGapToObjectiveRangePx, modelInObjectiveRange } from '../objectiveRange.ts';
import { stateObjectives } from '../objectives.ts';
import { arrOf, dictOf, gdIntOf, get, hasAliveModel, isAlive, isDict, posPx, stateTerrainPieces } from '../util.ts';
import type { Dict } from '../util.ts';
import { isUnitExcluded } from '../zones.ts';
import type { TerrainPiece } from '../../geometry/index.ts';
import { SmmWork, withSmm } from './state.ts';
import type { ActiveMission } from './state.ts';

function units(state: Dict): Dict {
  return dictOf(get(state, 'units', {}));
}

// ---------------------------------------------------------------- unit flags

/** SMM._mark_beacon_visual: flags.beacon = true on an existing unit. */
function markBeacon(w: SmmWork, unitId: string): void {
  if (Object.keys(dictOf(units(w.state)[unitId])).length === 0) return;
  w.applyState([{ op: 'set', path: `units.${unitId}.flags.beacon`, value: true }]);
  w.log(`Marked unit ${unitId} as Beacon`);
}

function eraseFlag(w: SmmWork, unitId: string, flag: string): void {
  const unit = dictOf(units(w.state)[unitId]);
  if (Object.keys(unit).length === 0 || !isDict(unit.flags) || !Object.hasOwn(unit.flags, flag)) return;
  w.applyState([{ op: 'remove', path: `units.${unitId}.flags.${flag}` }]);
}

/** SMM._mark_mfd_target_visuals (SMM:2593-2613). */
function markMfdTargets(w: SmmWork, alphaTargets: readonly unknown[], gammaTarget: string): void {
  for (const id of alphaTargets) {
    const uid = String(id);
    if (Object.keys(dictOf(units(w.state)[uid])).length === 0) continue;
    w.applyState([{ op: 'set', path: `units.${uid}.flags.marked_for_death`, value: 'alpha' }]);
  }
  if (gammaTarget !== '' && Object.keys(dictOf(units(w.state)[gammaTarget])).length > 0) {
    w.applyState([{ op: 'set', path: `units.${gammaTarget}.flags.marked_for_death`, value: 'gamma' }]);
  }
}

/**
 * SMM._clear_when_drawn_visuals (SMM:2583-2591): take down the unit markers a
 * card put up (Tempting Target's objective label is UI only).
 */
export function clearWhenDrawnVisuals(w: SmmWork, mission: Dict): void {
  const md = dictOf(get(mission, 'mission_data', {}));
  switch (String(get(mission, 'id', ''))) {
    case 'marked_for_death': {
      const all = [...arrOf(get(md, 'alpha_targets', []))];
      const gamma = String(get(md, 'gamma_target', ''));
      if (gamma !== '') all.push(gamma);
      for (const id of all) eraseFlag(w, String(id), 'marked_for_death');
      break;
    }
    case 'beacon': {
      const id = String(get(md, 'beacon_unit_id', ''));
      if (id !== '') eraseFlag(w, id, 'beacon');
      break;
    }
  }
}

// ---------------------------------------------------------------- resolution

function pendingCard(w: SmmWork, player: number, id: string): ActiveMission | null {
  for (const m of w.ps(player).active) if (m.id === id && m.pending_interaction) return m;
  return null;
}

/** SMM.resolve_marked_for_death (SMM:2108-2122). */
export function resolveMarkedForDeath(w: SmmWork, player: number, alphaTargets: unknown[], gammaTarget: string): void {
  const m = pendingCard(w, player, 'marked_for_death');
  if (m === null) return;
  m.mission_data.alpha_targets = structuredClone(alphaTargets);
  m.mission_data.gamma_target = gammaTarget;
  m.pending_interaction = false;
  w.log(`Marked for Death resolved - Alpha: ${JSON.stringify(alphaTargets)}, Gamma: ${gammaTarget}`);
  markMfdTargets(w, alphaTargets, gammaTarget);
}

/** SMM.resolve_tempting_target (SMM:2124-2137). */
export function resolveTemptingTarget(w: SmmWork, player: number, objectiveId: string): void {
  const m = pendingCard(w, player, 'a_tempting_target');
  if (m === null) return;
  m.mission_data.tempting_target_id = objectiveId;
  m.pending_interaction = false;
  w.log(`A Tempting Target resolved - Objective: ${objectiveId}`);
}

/** SMM.resolve_beacon_unit (SMM:2139-2151). */
export function resolveBeaconUnit(w: SmmWork, player: number, unitId: string): void {
  const m = pendingCard(w, player, 'beacon');
  if (m === null) return;
  m.mission_data.beacon_unit_id = unitId;
  m.pending_interaction = false;
  w.log(`Beacon resolved — Player ${player} designated ${unitId}`);
  markBeacon(w, unitId);
}

export const resolveMarkedForDeathTx = (ctx: EngineContext, state: State, tx: Tx, player: number, alpha: unknown[], gamma: string): void =>
  withSmm(ctx, state, tx, (w) => resolveMarkedForDeath(w, player, alpha, gamma));
export const resolveTemptingTargetTx = (ctx: EngineContext, state: State, tx: Tx, player: number, objectiveId: string): void =>
  withSmm(ctx, state, tx, (w) => resolveTemptingTarget(w, player, objectiveId));
export const resolveBeaconUnitTx = (ctx: EngineContext, state: State, tx: Tx, player: number, unitId: string): void =>
  withSmm(ctx, state, tx, (w) => resolveBeaconUnit(w, player, unitId));

/**
 * SMM._get_beacon_eligible_units (SMM:2157-2189): friendly units with an alive
 * model, deployed or embarked in a deployed transport. `unit_name` is the
 * display name (Godot: DialogUtils.unit_label, UI text).
 */
export function beaconEligibleUnits(state: Dict, player: number): Array<{ unit_id: string; unit_name: string; embarked: boolean }> {
  const out: Array<{ unit_id: string; unit_name: string; embarked: boolean }> = [];
  const all = units(state);
  for (const unitId of Object.keys(all)) {
    const unit = dictOf(all[unitId]);
    if (get(unit, 'owner', 0) !== player) continue;
    if (!hasAliveModel(unit)) continue;
    const status = get(unit, 'status', UnitStatus.UNDEPLOYED);
    const embarkedIn = get<unknown>(unit, 'embarked_in', null);
    const onField = status === UnitStatus.DEPLOYED;
    let embarkedOnField = false;
    if (embarkedIn !== null && embarkedIn !== undefined) {
      embarkedOnField = get(dictOf(all[String(embarkedIn)]), 'status', UnitStatus.UNDEPLOYED) === UnitStatus.DEPLOYED;
    }
    if (!onField && !embarkedOnField) continue;
    const meta = dictOf(get(unit, 'meta', {}));
    out.push({ unit_id: unitId, unit_name: String(get(meta, 'display_name', get(meta, 'name', unitId))), embarked: embarkedIn !== null && embarkedIn !== undefined });
  }
  return out;
}

// ---------------------------------------------------------------- Burden of Trust

/** SMM._unit_in_objective_range (SMM:2338-2354): any alive positioned model in range (terrain-aware). */
export function unitInObjectiveRange(unit: Dict, obj: Dict, features: readonly TerrainPiece[]): boolean {
  for (const model of arrOf(get(unit, 'models', []))) {
    const m = dictOf(model);
    if (!isAlive(m) || get(m, 'position', null) === null) continue;
    if (modelInObjectiveRange(m, obj, features)) return true;
  }
  return false;
}

/** SMM._unit_gap_to_objective (SMM:2359-2371): smallest gap (px) to range; Infinity with no positioned alive model. */
export function unitGapToObjective(unit: Dict, obj: Dict, features: readonly TerrainPiece[]): number {
  let best = Infinity;
  for (const model of arrOf(get(unit, 'models', []))) {
    const m = dictOf(model);
    if (!isAlive(m) || get(m, 'position', null) === null) continue;
    best = Math.min(best, Number(modelGapToObjectiveRangePx(m, obj, features)));
  }
  return best;
}

/** SMM._unit_edge_distance_to (SMM:2376-2389): circular base-edge distance of the nearest alive model. */
export function unitEdgeDistanceTo(unit: Dict, point: V): number {
  let best = Infinity;
  for (const model of arrOf(get(unit, 'models', []))) {
    const m = dictOf(model);
    if (!isAlive(m)) continue;
    const pos = posPx(get(m, 'position', null));
    if (pos === null) continue;
    const r = baseRadiusPx(get(m, 'base_mm', 32));
    best = Math.min(best, Math.max(0, dist(pos, point) - r));
  }
  return best;
}

/** SMM._get_guard_eligible_units (SMM:2454-2479). */
export function guardEligibleUnits(state: Dict, player: number): Array<{ unit_id: string; unit_name: string; model_count: number; embarked: boolean }> {
  const out: Array<{ unit_id: string; unit_name: string; model_count: number; embarked: boolean }> = [];
  const all = units(state);
  for (const unitId of Object.keys(all)) {
    const unit = dictOf(all[unitId]);
    if (get(unit, 'owner', 0) !== player) continue;
    if (isUnitExcluded(unit, [])) continue;
    const status = get(unit, 'status', UnitStatus.UNDEPLOYED);
    if (status === UnitStatus.IN_RESERVES || status === UnitStatus.DEPLOYING) continue;
    const meta = dictOf(get(unit, 'meta', {}));
    const embarkedIn = get<unknown>(unit, 'embarked_in', null);
    out.push({
      unit_id: unitId,
      unit_name: String(get(meta, 'display_name', get(meta, 'name', unitId))),
      model_count: arrOf(get(unit, 'models', [])).length,
      embarked: embarkedIn !== null && embarkedIn !== undefined,
    });
  }
  return out;
}

/** SMM._auto_assign_guards (SMM:2255-2332): in-range highest-OC first, then globally-greedy closest pairs. */
export function autoAssignGuards(w: SmmWork, player: number, mission: ActiveMission): void {
  const state = w.state;
  const all = units(state);
  const features = stateTerrainPieces(state);
  const guards: { [objId: string]: string } = {};
  const used = new Set<string>();
  const candidates = guardEligibleUnits(state, player);
  const markers: Array<{ objective_id: string; position: V; objective: Dict }> = [];
  for (const obj of stateObjectives(state)) {
    const objId = String(get(obj, 'id', ''));
    const pos = posPx(get(obj, 'position', null));
    if (objId === '' || pos === null) continue;
    markers.push({ objective_id: objId, position: pos, objective: obj });
  }
  for (const marker of markers) {
    let bestUnit = '';
    let bestOc = -1;
    let bestDist = Infinity;
    for (const cand of candidates) {
      if (used.has(cand.unit_id) || cand.embarked) continue;
      const unit = dictOf(all[cand.unit_id]);
      if (!unitInObjectiveRange(unit, marker.objective, features)) continue;
      const d = unitEdgeDistanceTo(unit, marker.position);
      const oc = gdIntOf(get(dictOf(get(dictOf(get(unit, 'meta', {})), 'stats', {})), 'objective_control', 0));
      if (oc > bestOc || (oc === bestOc && d < bestDist)) {
        bestOc = oc;
        bestDist = d;
        bestUnit = cand.unit_id;
      }
    }
    if (bestUnit !== '') {
      guards[marker.objective_id] = bestUnit;
      used.add(bestUnit);
    }
  }
  const pairs: Array<{ objective_id: string; unit_id: string; embarked: boolean; distance: number }> = [];
  for (const marker of markers) {
    if (Object.hasOwn(guards, marker.objective_id)) continue;
    for (const cand of candidates) {
      if (used.has(cand.unit_id)) continue;
      const d = unitGapToObjective(dictOf(all[cand.unit_id]), marker.objective, features);
      if (d === Infinity) continue;
      pairs.push({ objective_id: marker.objective_id, unit_id: cand.unit_id, embarked: cand.embarked, distance: d });
    }
  }
  // Total order (explicit id tie-breaks, §10 decision 2d): any sort gives Godot's result.
  pairs.sort((a, b) => {
    if (a.embarked !== b.embarked) return a.embarked ? 1 : -1;
    if (a.distance !== b.distance) return a.distance < b.distance ? -1 : 1;
    if (a.unit_id !== b.unit_id) return a.unit_id < b.unit_id ? -1 : 1;
    return a.objective_id < b.objective_id ? -1 : a.objective_id > b.objective_id ? 1 : 0;
  });
  for (const p of pairs) {
    if (Object.hasOwn(guards, p.objective_id) || used.has(p.unit_id)) continue;
    guards[p.objective_id] = p.unit_id;
    used.add(p.unit_id);
  }
  mission.mission_data.guards = guards;
  mission.mission_data.guards_prompt_pending = true;
  w.log(`Burden of Trust auto-guards for Player ${player}: ${JSON.stringify(guards)} (${markers.length} objectives, ${candidates.length} candidate units)`);
}

/** SMM.resolve_burden_guards (SMM:2483-2505). */
export function resolveBurdenGuards(w: SmmWork, player: number, guards: Dict): { success: boolean; guards?: Dict; error?: string } {
  for (const m of w.ps(player).active) {
    if (m.id !== 'burden_of_trust') continue;
    const clean: { [objId: string]: string } = {};
    const used = new Set<string>();
    const all = units(w.state);
    for (const objId of Object.keys(guards)) {
      const unitId = String(guards[objId]);
      if (unitId === '' || used.has(unitId)) continue;
      const unit = dictOf(all[unitId]);
      if (Object.keys(unit).length === 0 || get(unit, 'owner', 0) !== player) continue;
      clean[objId] = unitId;
      used.add(unitId);
    }
    m.mission_data.guards = clean;
    m.mission_data.guards_prompt_pending = false;
    w.log(`Burden of Trust guards set by Player ${player}: ${JSON.stringify(clean)}`);
    return { success: true, guards: clean };
  }
  return { success: false, error: `No active Burden of Trust card for player ${player}` };
}

/** SMM.dismiss_guard_prompt (SMM:2507-2511). */
export function dismissGuardPrompt(w: SmmWork, player: number): void {
  for (const m of w.ps(player).active) if (m.id === 'burden_of_trust') m.mission_data.guards_prompt_pending = false;
}

export const resolveBurdenGuardsTx = (ctx: EngineContext, state: State, tx: Tx, player: number, guards: Dict): ReturnType<typeof resolveBurdenGuards> =>
  withSmm(ctx, state, tx, (w) => resolveBurdenGuards(w, player, guards));
export const dismissGuardPromptTx = (ctx: EngineContext, state: State, tx: Tx, player: number): void => withSmm(ctx, state, tx, (w) => dismissGuardPrompt(w, player));

/** SMM.get_pending_interactions (SMM:2535-2551): responder = opponent for opponent-selects cards. */
export function pendingInteractions(state: Dict): Array<{ player: number; mission_id: string; interaction_type: string; responder: number }> {
  const out: Array<{ player: number; mission_id: string; interaction_type: string; responder: number }> = [];
  const ps = dictOf(get(dictOf(get(state, 'secondary_missions', {})), 'player_state', {}));
  for (const pk of Object.keys(ps)) {
    const player = Number(pk);
    for (const m of arrOf(get(ps[pk], 'active', []))) {
      if (!get(m, 'pending_interaction', false)) continue;
      const itype = String(get(m, 'interaction_type', ''));
      const responder = itype === 'opponent_selects_objective' || itype === 'opponent_selects_units' ? (player === 1 ? 2 : 1) : player;
      out.push({ player, mission_id: String(get(m, 'id', '')), interaction_type: itype, responder });
    }
  }
  return out;
}

/**
 * The Command phase of `drawer` (the active player): where a when-drawn card is answered in a web game. The room opens
 * the card's decision only then (net decisions.ts secondary_interaction.open) and refuses an answer at any other time
 * ("Not your turn"); a card left pending at an earlier END_COMMAND (Beacon) is asked again at the drawer's next Command
 * phase (CommandController._check_pending_interactions). Godot lets a human answer the dialog at any time, so its
 * AIPlayer idling on a pending card is harmless there; in the web it would wait on an answer nobody can give. One
 * predicate for the room, the AI's gates and the HUD, so they cannot drift.
 */
export function inDrawersCommand(state: Dict, drawer: number): boolean {
  const meta = dictOf(get(state, 'meta', {}));
  return Number(get(meta, 'phase', -1)) === Phase.COMMAND && Math.trunc(Number(get(meta, 'active_player', 0))) === drawer;
}

/** pendingInteractions that can be answered now (inDrawersCommand of the card's drawer). */
export function answerableInteractions(state: Dict): ReturnType<typeof pendingInteractions> {
  return pendingInteractions(state).filter((p) => inDrawersCommand(state, p.player));
}

/** SMM.get_pending_guard_choice (SMM:2410-2452): the Command-phase revision prompt, {} when none. */
export function pendingGuardChoice(state: Dict, player: number): Dict {
  const ps = dictOf(dictOf(get(dictOf(get(state, 'secondary_missions', {})), 'player_state', {}))[String(player)]);
  const features = stateTerrainPieces(state);
  for (const m of arrOf(get(ps, 'active', []))) {
    if (get<unknown>(m, 'id', '') !== 'burden_of_trust' || get(m, 'pending_interaction', false)) continue;
    const md = dictOf(get(m, 'mission_data', {}));
    if (!get(md, 'guards_prompt_pending', false)) continue;
    const friendly = guardEligibleUnits(state, player);
    const all = units(state);
    const objectivesOut: Dict[] = [];
    for (const obj of stateObjectives(state)) {
      const objId = String(get(obj, 'id', ''));
      if (objId === '' || get(obj, 'position', null) === null) continue;
      const eligible = friendly.map((fu) => ({
        unit_id: fu.unit_id,
        unit_name: fu.unit_name,
        model_count: fu.model_count,
        embarked: fu.embarked,
        in_range: !fu.embarked && unitInObjectiveRange(dictOf(all[fu.unit_id]), obj, features),
      }));
      // UI ordering (Godot: naturalnocasecmp_to on names); in-range first, then name, then id.
      eligible.sort((a, b) => (a.in_range !== b.in_range ? (a.in_range ? -1 : 1) : a.unit_name.localeCompare(b.unit_name, undefined, { numeric: true, sensitivity: 'base' }) || (a.unit_id < b.unit_id ? -1 : a.unit_id > b.unit_id ? 1 : 0)));
      if (eligible.length > 0) objectivesOut.push({ objective_id: objId, eligible });
    }
    return { mission_id: 'burden_of_trust', guards: { ...dictOf(get(md, 'guards', {})) }, objectives: objectivesOut };
  }
  return {};
}
