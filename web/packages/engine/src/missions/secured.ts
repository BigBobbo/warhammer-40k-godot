// Secured (11e 14.03) and sticky objectives: MissionManager.secure_objective /
// is_objective_secured (MissionManager.gd:135-145), apply_sticky_objectives,
// clear_sticky_objectives_for_player, get_sticky_objectives,
// lock_objective_via_stratagem, find_nearest_controlled_objective
// (MissionManager.gd:1000-1136), and UnitAbilityManager.has_sticky_objectives_ability
// (autoloads/UnitAbilityManager.gd:4125-4141). Writes are diffs on
// `mission_manager.sticky_objectives.<id>` / `.objective_control_state.<id>`.

import type { Change } from '../core/diff.ts';
import type { TerrainPiece } from '../geometry/terrain.ts';
import { arrOf, dictOf, gdIntOf, get, gdStr, isAlive, isDict, posPx, stateTerrainPieces, truthy } from './util.ts';
import type { Dict } from './util.ts';
import { modelEdgeToPointPx, modelInRangeOfHosts, objectiveHostAreas11e, objectivePosPx } from './objectiveRange.ts';
import type { MissionCtx } from './oc.ts';
import { missionState, mmPath } from './state.ts';
import type { StickyLock } from './state.ts';
import { stateObjectives } from './objectives.ts';

/** MissionManager.secure_objective: lock `objId` for `player` (army-level when `sourceUnitId` is ""); an uncontrolled objective becomes theirs. */
export function secureObjective(state: Dict, objId: string, player: number, sourceUnitId = ''): Change[] {
  const changes: Change[] = [{ op: 'set', path: mmPath('sticky_objectives', objId), value: { player, source_unit_id: sourceUnitId } }];
  if ((missionState(state).objective_control_state[objId] ?? 0) === 0) {
    changes.push({ op: 'set', path: mmPath('objective_control_state', objId), value: player });
  }
  return changes;
}

/** MissionManager.is_objective_secured. */
export function isObjectiveSecured(state: Dict, objId: string): { secured: boolean; player: number } {
  const sticky = missionState(state).sticky_objectives;
  if (Object.hasOwn(sticky, objId)) return { secured: true, player: get(sticky[objId], 'player', 0) };
  return { secured: false, player: 0 };
}

/** MissionManager.get_sticky_objectives (a deep copy). */
export function getStickyObjectives(state: Dict): { [id: string]: StickyLock } {
  return structuredClone(missionState(state).sticky_objectives);
}

function abilityName(ability: unknown): string {
  if (typeof ability === 'string') return ability;
  if (isDict(ability)) return get(ability, 'name', '');
  return '';
}

/**
 * UnitAbilityManager.has_sticky_objectives_ability: the unit has "Objective
 * Secured" (WP-O6: Get Da Good Bitz is gone), unless its owner is a Codex:
 * Space Marines (11e) army (codex hook `is_sm_army`, WP-M4b).
 */
export function hasStickyObjectivesAbility(state: Dict, ctx: MissionCtx, unitId: string): boolean {
  const unit = dictOf(get(dictOf(get(state, 'units', {})), unitId, {}));
  if (Object.keys(unit).length === 0) return false;
  for (const ability of arrOf(get(dictOf(get(unit, 'meta', {})), 'abilities', []))) {
    if (abilityName(ability) === 'Objective Secured') {
      if (ctx.codex.any('is_sm_army', { ctx, state }, gdIntOf(get(unit, 'owner', 0)))) continue;
      return true;
    }
  }
  return false;
}

/**
 * MissionManager.apply_sticky_objectives(player) (end of the Command phase):
 * lock every objective `player` controls where a unit of theirs with a sticky
 * ability, not battle-shocked, has an alive model in range. One lock per
 * objective (the first qualifying unit in state order).
 */
export function applyStickyObjectives(state: Dict, ctx: MissionCtx, player: number, features: readonly TerrainPiece[] = stateTerrainPieces(state)): Change[] {
  const changes: Change[] = [];
  const control = missionState(state).objective_control_state;
  const units = dictOf(get(state, 'units', {}));
  for (const obj of stateObjectives(state)) {
    const objId = gdStr(get(obj, 'id', ''));
    if ((control[objId] ?? 0) !== player) continue;
    const hosts = objectiveHostAreas11e(obj, features);
    const objPx = objectivePosPx(obj);
    for (const unitId of Object.keys(units)) {
      const unit = dictOf(units[unitId]);
      if (get(unit, 'owner', 0) !== player) continue;
      if (!hasStickyObjectivesAbility(state, ctx, unitId)) continue;
      if (truthy(get(dictOf(get(unit, 'flags', {})), 'battle_shocked', false))) continue;
      let inRange = false;
      for (const m of arrOf(get(unit, 'models', []))) {
        const model = dictOf(m);
        if (!isAlive(model)) continue;
        if (get(model, 'position', null) === null) continue;
        if (modelInRangeOfHosts(model, objPx, hosts)) {
          inRange = true;
          break;
        }
      }
      if (inRange) {
        changes.push({ op: 'set', path: mmPath('sticky_objectives', objId), value: { player, source_unit_id: unitId } });
        break;
      }
    }
  }
  return changes;
}

/** MissionManager.clear_sticky_objectives_for_player. */
export function clearStickyObjectivesForPlayer(state: Dict, player: number): Change[] {
  const sticky = missionState(state).sticky_objectives;
  return Object.keys(sticky)
    .filter((id) => get(sticky[id], 'player', 0) === player)
    .map((id) => ({ op: 'remove', path: mmPath('sticky_objectives', id) }));
}

/** MissionManager.lock_objective_via_stratagem (Issue #392 VIGILANCE ETERNAL): locked only when `player` controls `objId`. */
export function lockObjectiveViaStratagem(state: Dict, objId: string, player: number, sourceUnitId: string): { locked: boolean; changes: Change[] } {
  if (objId === '') return { locked: false, changes: [] };
  if ((missionState(state).objective_control_state[objId] ?? 0) !== player) return { locked: false, changes: [] };
  return { locked: true, changes: [{ op: 'set', path: mmPath('sticky_objectives', objId), value: { player, source_unit_id: sourceUnitId } }] };
}

/**
 * MissionManager.find_nearest_controlled_objective(unit_id): the objective the
 * unit's owner controls with one of the unit's alive models in range, nearest
 * by base edge to the marker point; "" when none.
 */
export function findNearestControlledObjective(state: Dict, unitId: string, features: readonly TerrainPiece[] = stateTerrainPieces(state)): string {
  const unit = dictOf(get(dictOf(get(state, 'units', {})), unitId, {}));
  if (Object.keys(unit).length === 0) return '';
  const owner = gdIntOf(get(unit, 'owner', 0));
  const control = missionState(state).objective_control_state;
  let bestId = '';
  let best = Infinity;
  for (const obj of stateObjectives(state)) {
    const objId = gdStr(get(obj, 'id', ''));
    if (objId === '') continue;
    if ((control[objId] ?? 0) !== owner) continue;
    if (posPx(get(obj, 'position', null)) === null) continue;
    const objPx = objectivePosPx(obj);
    const hosts = objectiveHostAreas11e(obj, features);
    for (const m of arrOf(get(unit, 'models', []))) {
      const model = dictOf(m);
      if (!isAlive(model)) continue;
      if (!modelInRangeOfHosts(model, objPx, hosts)) continue;
      const d = modelEdgeToPointPx(model, objPx);
      if (d < best) {
        best = d;
        bestId = objId;
      }
    }
  }
  return bestId;
}
