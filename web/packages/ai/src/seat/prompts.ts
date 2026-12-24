// The prompts a HUMAN seat must answer that no phase lists in its available
// actions (Godot shows them as dialogs): the save allocation of a defender
// (AllocationGroupOverlay: ALLOCATE_SAVES, the engine's default allocation
// with an empty payload) and the when-drawn secondary card it must
// respond to (Godot: SecondaryMissionManager's interaction dialogs): the
// RESOLVE_* actions the Command phase validates, built from the engine's
// missions queries. The action's `player` is the DRAWER's (A Tempting Target /
// Marked for Death: the opponent chooses for the drawer's card).

import type { EngineContext } from '@w40k/engine/engine';
import type { State } from '@w40k/engine/core';
import { commandMissionsOf } from '@w40k/engine/phases/command';
import { pendingInteractions } from '@w40k/engine/missions/secondary';
import { phaseSection } from '@w40k/engine/phases/state';
import type { Dict } from './protocol.ts';
import { Phase } from '@w40k/engine/state';

export interface InteractionChoice {
  label: string;
  action: Dict;
}

/** The choices for the first pending when-drawn card `seat` must answer ([] when none). */
export function secondaryInteractionChoices(ctx: EngineContext, state: State, seat: number): InteractionChoice[] {
  // only the Command phase takes the RESOLVE_* answers; END_COMMAND auto-resolves what is left (CommandPhase.gd:2570-2579),
  // so a card still marked pending after it is a stale prompt, never answered (C1: RESOLVE_BEACON_UNIT "not ported for
  // this phase" in Z1's online builder e2e)
  if (Number(state.meta?.phase) !== Phase.COMMAND) return [];
  const p = pendingInteractions(state as Dict).find((x) => x.responder === seat);
  if (p === undefined) return [];
  const port = (): ReturnType<typeof commandMissionsOf> => commandMissionsOf(ctx);
  const drawer = p.player;
  const name = (id: string): string => String((state.units as Dict | undefined)?.[id]?.meta?.name ?? id);
  if (p.mission_id === 'a_tempting_target') {
    const objectives = ((state.board as Dict | undefined)?.objectives ?? []) as Dict[];
    return objectives
      .filter((o) => String(o.zone ?? '') === 'no_mans_land')
      .map((o) => ({ label: `A Tempting Target: ${String(o.id)}`, action: { type: 'RESOLVE_TEMPTING_TARGET', player: drawer, objective_id: String(o.id) } }));
  }
  if (p.mission_id === 'beacon') {
    return port().get_beacon_eligible_units(ctx, state, drawer).map((e) => {
      const id = String(e.unit_id ?? '');
      return { label: `Beacon: ${name(id)}`, action: { type: 'RESOLVE_BEACON_UNIT', player: drawer, unit_id: id } };
    });
  }
  if (p.mission_id === 'marked_for_death') {
    // the responder picks the alpha targets (one choice per unit here; a UI would allow up to the card's count)
    return port()._get_opponent_units_on_battlefield(ctx, state, drawer).map((id) => ({
      label: `Marked for Death: ${name(id)}`,
      action: { type: 'RESOLVE_MARKED_FOR_DEATH', player: drawer, alpha_targets: [id], gamma_target: '' },
    }));
  }
  return [];
}

/** The defender of the current phase's pending save allocation (0 when none). */
export function pendingSaveDefender(state: State): number {
  const name = phaseSection(Number(state.meta?.phase));
  const sec = name === null ? null : ((state.phase_state as Dict | undefined)?.[name] as Dict | undefined);
  if (sec === undefined || sec === null) return 0;
  const lists = [sec.pending_save_data, sec.awaiting_melee_saves === true ? sec.pending_melee_save_data : null];
  for (const list of lists) {
    if (!Array.isArray(list) || list.length === 0) continue;
    const target = String((list[0] as Dict)?.target_unit_id ?? '');
    const owner = Number((state.units as Dict | undefined)?.[target]?.owner ?? 0);
    if (owner > 0) return owner;
  }
  return 0;
}

/** Every prompt `seat` must answer now that no phase lists: its saves, then a when-drawn card. */
export function humanPrompts(ctx: EngineContext, state: State, seat: number): InteractionChoice[] {
  if (pendingSaveDefender(state) === seat) return [{ label: 'Allocate saves (default allocation)', action: { type: 'ALLOCATE_SAVES', payload: {} } }];
  return secondaryInteractionChoices(ctx, state, seat);
}
