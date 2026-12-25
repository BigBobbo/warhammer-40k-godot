// StratagemManager's state after loading a save that has no "stratagem_manager" section
// (GameState.load_from_snapshot restores it only `if state.has("stratagem_manager")`,
// GameState.gd:1780-1784): the manager keeps what the process had — in a fresh process, its
// boot state. GameState._ready's _load_default_armies applies recon_stomps (Orks, Kult of
// Speed) for P1 and custodes_lions (Adeptus Custodes, Lions of the Emperor) for P2, and
// ArmyListManager.apply_army_to_game_state registers each army's faction stratagems
// (load_faction_stratagems_for_player): their definitions and per-player id lists stay, whatever
// armies the save has (AI3-SM-BOOT). Oracle: 40k/tools/parity/export_boot_manager_goldens.gd
// -> test/fixtures/godot-boot-manager-goldens.json (test/boot-managers.test.ts).

import type { EngineContext } from '../engine/context.ts';
import { godotDefect } from '../engine/defects.ts';
import { str as gdStr } from '../compat/format.ts';
import { REGISTRY_FACTIONS, get, loadAllFactionStratagemsDiffs, loadFactionStratagemsFor } from './registry.ts';
import type { Dict, State } from './registry.ts';

/** GameState._load_default_armies' factions (40k/armies/recon_stomps.json, custodes_lions.json `faction`). */
export const GODOT_BOOT_FACTIONS: { readonly [player: string]: Readonly<Dict> } = Object.freeze({
  '1': Object.freeze({ name: 'Orks', points: 2000, detachment: 'Kult of Speed' }),
  '2': Object.freeze({ name: 'Adeptus Custodes', points: 2000, detachment: 'Lions of the Emperor' }),
});

/**
 * Fills state.stratagem_manager for a save that has no such section. Godot-faithful
 * (godotDefect AI3-SM-BOOT): the boot armies' lists and definitions (registry_factions); fixed:
 * load_all_faction_stratagems for the loaded factions (what load_state does for a save WITH the
 * section). Returns whether the section was filled in.
 */
export function applyBootStratagemManager(ctx: EngineContext, state: State): boolean {
  if (Object.prototype.hasOwnProperty.call(state, 'stratagem_manager')) return false;
  const dump: Dict = { usage_history: { '1': [], '2': [] }, active_effects: [], player_faction_stratagems: { '1': [], '2': [] } };
  // GODOT DEFECT AI3-SM-BOOT: no load_state runs, so the boot armies' faction stratagems stay registered and listed.
  if (godotDefect(ctx, 'AI3-SM-BOOT')) {
    for (const p of ['1', '2']) dump.player_faction_stratagems[p] = loadFactionStratagemsFor(ctx, { ...GODOT_BOOT_FACTIONS[p] }).map((s) => gdStr(get(s, 'id', '')));
    dump[REGISTRY_FACTIONS] = { '1': { ...GODOT_BOOT_FACTIONS['1'] }, '2': { ...GODOT_BOOT_FACTIONS['2'] } };
    state.stratagem_manager = dump;
    ctx.logger.info('StratagemManager: the save has no stratagem_manager section — the boot armies\' faction stratagems stay (Kult of Speed / Lions of the Emperor; AI3-SM-BOOT)');
    return true;
  }
  state.stratagem_manager = dump;
  for (const c of loadAllFactionStratagemsDiffs(ctx, state)) {
    if (c.op !== 'set' || !c.path.startsWith('stratagem_manager.player_faction_stratagems.')) continue;
    dump.player_faction_stratagems[c.path.split('.').pop()!] = c.value;
  }
  return true;
}
