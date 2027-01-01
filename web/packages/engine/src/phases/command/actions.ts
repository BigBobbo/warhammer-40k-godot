// CommandPhase.get_available_actions (CommandPhase.gd:460-725): what the
// active player may do now (the AI reads it). Non-codex rows are ported; the
// Space Marines rows come from the codex hook `command_actions`
// (SWArmyRules11e / SWDetachments11e). The FactionAbilityManager rows (Loot,
// Taktiks, Da Kaptin, Grab and Bash; Waaagh! and the Banner come from Z1's
// src/codex/orks/phases/command.ts) and Psychic Veil are Phase 3 (Z1 / Z2): they
// are not offered until their bodies are ported. UNLEASH THE LIONS: codex/custodes/stratagems/phases/command.ts (Z4).

import type { EngineContext, State } from '../../core/registry.ts';
import { canUseStratagem } from '../../stratagems/validate.ts';
import { dictOf, get, gdStr } from '../../missions/util.ts';
import { currentPlayer } from '../base.ts';
import { L } from './local.ts';
import { commandMissionsOf } from './missions-port.ts';
import { unitOf } from './queries.ts';
import { secondarySwapped, secondarySwapRefusal } from './swap.ts';
import { godotDefect } from '../../engine/defects.ts';
import { unleashTheLionsActions } from '../../codex/custodes/stratagems/phases/command.ts';
import { orkCommandPhase } from '../../codex/orks/index.ts';

type Dict = { [key: string]: any };

export function commandAvailableActions(ctx: EngineContext, state: State): Dict[] {
  const actions: Dict[] = [];
  const player = currentPlayer(state);
  const loc = L(state);

  if (loc._awaiting_reroll_decision) {
    const pend = dictOf(loc._reroll_pending_roll);
    const name = gdStr(get(pend, 'unit_name', loc._reroll_pending_unit_id));
    actions.push({
      type: 'USE_COMMAND_REROLL',
      unit_id: loc._reroll_pending_unit_id,
      description: `Command Re-roll battle-shock for ${name} (rolled ${gdStr(get(pend, 'roll_total', 0))} vs Ld ${gdStr(get(pend, 'leadership', 0))})`,
      player,
    });
    actions.push({ type: 'DECLINE_COMMAND_REROLL', unit_id: loc._reroll_pending_unit_id, description: `Decline re-roll for ${name}`, player });
    return actions;
  }

  if (secondarySwapped(ctx, state)) return [{ type: 'END_COMMAND', description: 'End Command Phase', player }];

  for (const raw of loc._units_needing_test) {
    const unitId = gdStr(raw);
    if (loc._units_tested.includes(unitId)) continue;
    const unit = unitOf(state, unitId);
    const meta = dictOf(get(unit, 'meta', {}));
    const name = gdStr(get(meta, 'name', unitId));
    const ld = get(dictOf(get(meta, 'stats', {})), 'leadership', 7);
    actions.push({ type: 'BATTLE_SHOCK_TEST', unit_id: unitId, description: `Battle-shock test for ${name} (Ld ${gdStr(ld)})`, player });
    if (canUseStratagem(ctx, state, player, 'insane_bravery', unitId).can_use) {
      actions.push({ type: 'USE_STRATAGEM', stratagem_id: 'insane_bravery', target_unit_id: unitId, description: `INSANE BRAVERY on ${name} (1 CP - auto-pass battle-shock)`, player });
    }
  }

  const missions = commandMissionsOf(ctx);
  if (missions.is_initialized(ctx, state, player) && !missions.is_fixed_mode(ctx, state, player)) {
    const active = missions.get_active_missions(ctx, state, player);
    // GODOT DEFECT SECONDARY-SWAP: only this turn's cards, at any time, in every Command phase
    if (!godotDefect(ctx, 'SECONDARY-SWAP')) {
      if (secondarySwapRefusal(ctx, state, player) === '') {
        active.forEach((mission, i) => {
          actions.push({ type: 'REPLACE_SECONDARY_MISSION', mission_index: i, description: `Swap ${gdStr(get(mission, 'name', '?'))}: discard it and draw a new card (1 CP, once per battle, ends your Command phase)`, player });
        });
      }
    } else if (loc._newly_drawn_missions.length > 0 && missions.get_deck_size(ctx, state, player) > 0) {
      const cp = Number(get(dictOf(get(dictOf(get(state, 'players', {})), String(player), {})), 'cp', 0));
      if (cp >= 1) {
        active.forEach((mission, i) => {
          const id = gdStr(get(mission, 'id', ''));
          if ((loc._newly_drawn_missions as unknown[]).some((d) => gdStr(get(d, 'id', '')) === id)) {
            actions.push({ type: 'REPLACE_SECONDARY_MISSION', mission_index: i, description: `Replace ${gdStr(get(mission, 'name', '?'))} (back to deck, draw new — 1 CP)`, player });
          }
        });
      }
    }
    if (active.length > 0 && canUseStratagem(ctx, state, player, 'new_orders').can_use && missions.get_deck_size(ctx, state, player) > 0) {
      active.forEach((mission, i) => {
        actions.push({ type: 'USE_NEW_ORDERS', mission_index: i, description: `New Orders: discard ${gdStr(get(mission, 'name', '?'))} and draw new (1 CP)`, player });
      });
    }
  }

  // Waaagh! / Da Boss Is Watchin' / Plant the Waaagh! Banner (Orks, Z1).
  actions.push(...orkCommandPhase.waaaghCommandActions({ ctx, state }, player));

  // Codex: Space Marines (11e) COMBAT DOCTRINES + Howling Onslaught.
  actions.push(...(ctx.codex.concat('command_actions', { ctx, state }, player) as Dict[]));
  // UNLEASH THE LIONS (CommandPhase.gd:673-701, Z4).
  actions.push(...unleashTheLionsActions(ctx, state, player));

  actions.push({ type: 'END_COMMAND', description: 'End Command Phase', player });
  return actions;
}
