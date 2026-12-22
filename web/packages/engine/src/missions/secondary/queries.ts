// SecondaryMissionManager read queries (SecondaryMissionManager.gd:2647-2663,
// 2840-2863), over the state dump.

import { arrOf, dictOf, gdIntOf, get } from '../util.ts';
import type { Dict } from '../util.ts';
import { playerSecondaryState } from './state.ts';
import type { ActiveMission } from './state.ts';
import { cloneStructured } from '../../core/structured-clone.ts';

/** get_active_missions (deep copies). */
export function getActiveMissions(state: Dict, player: number): ActiveMission[] {
  return cloneStructured(playerSecondaryState(state, player).active ?? []);
}
export const getSecondaryVp = (state: Dict, player: number): number => gdIntOf(playerSecondaryState(state, player).secondary_vp);
export const getDeckSize = (state: Dict, player: number): number => arrOf(playerSecondaryState(state, player).deck).length;
export const getDiscardSize = (state: Dict, player: number): number => arrOf(playerSecondaryState(state, player).discard).length;
export const isInitialized = (state: Dict, player: number): boolean => !!playerSecondaryState(state, player).initialized;
export const isFixedMode = (state: Dict, player: number): boolean => (playerSecondaryState(state, player).mode ?? 'tactical') === 'fixed';
export const getMode = (state: Dict, player: number): string => String(playerSecondaryState(state, player).mode ?? 'tactical');

/** get_action_missions_for_player: active cards with a shooting-phase action. */
export function getActionMissionsForPlayer(state: Dict, player: number): ActiveMission[] {
  return playerSecondaryState(state, player).active.filter((m) => !!get(m, 'requires_action', false) && get<unknown>(dictOf(get(m, 'action', {})), 'phase', '') === 'shooting');
}

/** get_vp_summary (SMM:2852-2863). */
export function secondaryVpSummary(state: Dict): Dict {
  const one = (p: number): Dict => {
    const st = playerSecondaryState(state, p);
    return { secondary_vp: st.secondary_vp, active_count: st.active.length, deck_remaining: st.deck.length, mode: st.mode ?? 'tactical' };
  };
  return { player1: one(1), player2: one(2) };
}
