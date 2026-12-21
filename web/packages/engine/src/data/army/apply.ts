// ArmyListManager.apply_army_to_game_state (40k/autoloads/ArmyListManager.gd:344-417)
// as a function over {units, factions} (mutated in place, like Godot's
// GameState.state). Not ported here: StratagemManager.load_faction_stratagems_for_player
// (the stratagem data domain) — call it after this.
import { namesFromArmy } from './army-detachments.ts';
import { deepCopy, gdInt, gdStr, get, has, isDict } from './godot.ts';
import type { Obj } from './godot.ts';
import { custodesApplyKeywordGrants, orkApplyKeywordGrants } from './listbuild/keyword-grants.ts';
import { UNIT_STATUS } from './load.ts';

export interface ArmyState {
  units: Obj;
  factions: Obj;
}

/** Returns the keyword-grant diffs (Godot discards them: the grants are in place). */
export function applyArmyToGameState(state: ArmyState, army: Obj, player: number): Obj[] {
  const all = state.units;
  for (const uid of Object.keys(all)) if (gdInt(get(all[uid], 'owner', 0)) === player) delete all[uid];
  if (has(army, 'units')) {
    for (const unitId of Object.keys(army.units)) {
      let unit = army.units[unitId];
      let key = unitId;
      if (has(all, key) && gdInt(get(all[key], 'owner', 0)) !== player) {
        key = `${unitId}_P${player}`;
        unit = deepCopy(unit);
        unit.id = key;
        if (get(unit, 'squad_id', '') === unitId) unit.squad_id = key;
      }
      unit.owner = player;
      unit.status = UNIT_STATUS.UNDEPLOYED;
      all[key] = unit;
    }
  }
  state.units = all;
  if (has(army, 'faction')) {
    if (!isDict(state.factions)) state.factions = {};
    state.factions[String(player)] = army.faction;
    if (isDict(army.faction)) {
      const det = namesFromArmy(army);
      army.faction.detachments = det;
      if (gdStr(get(army.faction, 'detachment', '')) === '' && det.length) army.faction.detachment = det[0];
    }
  }
  return [...orkApplyKeywordGrants(state, player), ...custodesApplyKeywordGrants(state, player)];
}
