// Kill tracking (autoloads/MissionManager.gd:1347-1428, 3277-3282 _kills_this_turn_11e,
// 3428-3447 record_unit_destroyed / reset_round_kills). Writes are diffs on
// `mission_manager.kills_per_round`, `.kills_this_round` and
// `.units_alive_at_round_start`.
//
// kills_per_round mixes round keys ("3" -> {"1": n, "2": n}) and counted-set
// keys ("_3_counted" -> [unit ids]) in one dict, as Godot does (port-inventory
// missions.md §4.8). The dump is outside the state hash, and a JS object puts
// the integer-like round keys first, so its key ORDER can differ from Godot's;
// no rule iterates it.

import type { Change } from '../core/diff.ts';
import { arrOf, dictOf, gdIntOf, get, gdStr, hasAliveModel } from './util.ts';
import type { Dict } from './util.ts';
import { missionState, mmPath, mmSetKey } from './state.ts';

/** GameState.get_battle_round() as the round key ("1" when meta has none). */
export function roundKey(state: Dict): string {
  return String(gdIntOf(get(dictOf(get(state, 'meta', {})), 'battle_round', 1)));
}

function roundCounts(kpr: Dict, br: string): Dict {
  return Object.hasOwn(kpr, br) ? { ...dictOf(kpr[br]) } : { '1': 0, '2': 0 };
}

/** MissionManager.record_unit_destroyed_detailed(destroyed_unit_owner, destroying_player). */
export function recordUnitDestroyedDetailed(state: Dict, _destroyedUnitOwner: number, destroyingPlayer: number): Change[] {
  const br = roundKey(state);
  const counts = roundCounts(missionState(state).kills_per_round, br);
  const pk = String(destroyingPlayer);
  // `kills_per_round[br][pk] += 1` (Godot errors on an absent key; only "1"/"2" exist)
  counts[pk] = gdIntOf(get(counts, pk, 0)) + 1;
  return [{ op: 'set', path: mmPath('kills_per_round', br), value: counts }];
}

/** MissionManager.record_unit_destroyed(destroyed_by_player): the round counter and kills_per_round. */
export function recordUnitDestroyed(state: Dict, destroyedByPlayer: number): Change[] {
  const ms = missionState(state);
  const pk = String(destroyedByPlayer);
  const br = roundKey(state);
  const counts = roundCounts(ms.kills_per_round, br);
  counts[pk] = gdIntOf(get(counts, pk, 0)) + 1;
  return [
    mmSetKey(state, 'kills_this_round', pk, gdIntOf(get(ms.kills_this_round, pk, 0)) + 1),
    { op: 'set', path: mmPath('kills_per_round', br), value: counts },
  ];
}

/** MissionManager.reset_round_kills. */
export function resetRoundKills(): Change[] {
  return [{ op: 'set', path: mmPath('kills_this_round'), value: { '1': 0, '2': 0 } }];
}

/** MissionManager.snapshot_alive_units: {unit_id: owner} of the units with an alive model, under this round's key. */
export function snapshotAliveUnits(state: Dict): Change[] {
  const alive: Dict = {};
  const units = dictOf(get(state, 'units', {}));
  for (const unitId of Object.keys(units)) {
    const unit = units[unitId];
    if (hasAliveModel(unit)) alive[unitId] = get(unit, 'owner', 0);
  }
  return [{ op: 'set', path: mmPath('units_alive_at_round_start', roundKey(state)), value: alive }];
}

/**
 * MissionManager.count_destroyed_units_this_round: units alive in this round's
 * snapshot that are now wiped count once each (tracked in "_<round>_counted")
 * for the opposing player.
 */
export function countDestroyedUnitsThisRound(state: Dict): Change[] {
  const br = roundKey(state);
  const ms = missionState(state);
  const snapshot = dictOf(get(ms.units_alive_at_round_start, br, {}));
  if (Object.keys(snapshot).length === 0) return [];
  const units = dictOf(get(state, 'units', {}));
  const kpr = ms.kills_per_round;
  let counts: Dict | null = null;
  const key = `_${br}_counted`;
  let counted: unknown[] | null = null;
  const changes: Change[] = [];
  // Godot builds the snapshot by iterating GameState.state.units, so its live
  // iteration order is the units order; a snapshot read back from canonical
  // JSON (sorted keys) must still be walked in that order (the counted list is ordered).
  const order = [...Object.keys(units).filter((id) => Object.hasOwn(snapshot, id)), ...Object.keys(snapshot).filter((id) => !Object.hasOwn(units, id))];
  for (const unitId of order) {
    const unit = dictOf(get(units, unitId, {}));
    if (Object.keys(unit).length === 0) continue;
    if (hasAliveModel(unit)) continue;
    const destroyedOwner = snapshot[unitId];
    const destroying = destroyedOwner === 2 ? 1 : 2;
    if (counts === null) counts = roundCounts(kpr, br);
    if (counted === null) counted = Object.hasOwn(kpr, key) ? [...arrOf(kpr[key])] : [];
    if (!counted.includes(unitId)) {
      counted.push(unitId);
      const pk = String(destroying);
      counts[pk] = gdIntOf(get(counts, pk, 0)) + 1;
    }
  }
  if (counts !== null) {
    // Godot creates the round entry and the counted list as soon as one wiped unit is seen.
    changes.push({ op: 'set', path: mmPath('kills_per_round', br), value: counts });
    changes.push({ op: 'set', path: mmPath('kills_per_round', key), value: counted });
  }
  return changes;
}

/** MissionManager._kills_this_turn_11e(player): max of this round's kills_per_round and kills_this_round. */
export function killsThisTurn11e(state: Dict, player: number): number {
  const ms = missionState(state);
  const fromRounds = gdIntOf(get(dictOf(get(ms.kills_per_round, roundKey(state), {})), gdStr(player), 0));
  return Math.max(fromRounds, gdIntOf(get(ms.kills_this_round, gdStr(player), 0)));
}
