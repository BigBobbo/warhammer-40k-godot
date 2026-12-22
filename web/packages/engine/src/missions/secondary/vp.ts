// Secondary VP award with the 11e caps and the achieved-card discard
// (SecondaryMissionManager._award_secondary_vp / _discard_achieved_missions,
// SecondaryMissionManager.gd:1532-1622). Unlike the primary award, Godot
// already wrote these through apply_state_changes (players.<p>.vp, .secondary_vp).

import { dictOf, gdIntOf, get } from '../util.ts';
import {
  MAX_COMBINED_VP,
  MAX_SECONDARY_VP_11E,
  MAX_SECONDARY_VP_PER_TURN_11E,
  MAX_VP_PER_FIXED_CARD_11E,
} from './state.ts';
import type { SmmWork } from './state.ts';
import { clearWhenDrawnVisuals } from './interactions.ts';

/** SMM._award_secondary_vp: the VP actually awarded (0 = nothing written). */
export function awardSecondaryVp(w: SmmWork, player: number, vp: number, missionId: string): number {
  const pk = String(player);
  const st = w.ps(player);
  const current = gdIntOf(st.secondary_vp);
  let actual = Math.min(vp, MAX_SECONDARY_VP_11E - current);
  if (actual <= 0) {
    w.log(`Player ${player} at secondary VP cap (${MAX_SECONDARY_VP_11E})`);
    return 0;
  }
  actual = Math.min(actual, MAX_SECONDARY_VP_PER_TURN_11E - gdIntOf(get(st, 'secondary_vp_this_turn', 0)));
  if (actual <= 0) {
    w.log(`Player ${player} at per-turn secondary VP cap (${MAX_SECONDARY_VP_PER_TURN_11E})`);
    return 0;
  }
  if ((st.mode ?? 'tactical') === 'fixed') {
    actual = Math.min(actual, MAX_VP_PER_FIXED_CARD_11E - gdIntOf(get(dictOf(get(st, 'vp_by_mission', {})), missionId, 0)));
    if (actual <= 0) {
      w.log(`Player ${player} fixed card ${missionId} at its 20 VP cap`);
      return 0;
    }
  }
  const p = dictOf(dictOf(get(w.state, 'players', {}))[pk]);
  const primary = gdIntOf(get(p, 'primary_vp', 0));
  actual = Math.min(actual, MAX_COMBINED_VP - primary - current);
  if (actual <= 0) {
    w.log(`Player ${player} at combined VP cap (${MAX_COMBINED_VP})`);
    return 0;
  }
  st.secondary_vp = current + actual;
  st.secondary_vp_this_turn = gdIntOf(get(st, 'secondary_vp_this_turn', 0)) + actual;
  if (typeof st.vp_by_mission !== 'object' || st.vp_by_mission === null) st.vp_by_mission = {};
  st.vp_by_mission[missionId] = gdIntOf(get(st.vp_by_mission, missionId, 0)) + actual;
  const total = get(p, 'vp', 0);
  w.applyState([
    { op: 'set', path: `players.${pk}.vp`, value: Number(total) + actual },
    { op: 'set', path: `players.${pk}.secondary_vp`, value: st.secondary_vp },
  ]);
  w.log(`Player ${player} awarded ${actual} secondary VP from ${missionId} (total secondary: ${st.secondary_vp})`);
  return actual;
}

/** SMM._discard_achieved_missions: achieved cards to the discard pile, then their markers come down. */
export function discardAchievedMissions(w: SmmWork, player: number): void {
  const st = w.ps(player);
  const remaining = [];
  const achieved = [];
  for (const m of st.active) {
    if (m.achieved) {
      st.discard.push(m.id);
      achieved.push(m);
      w.log(`Player ${player} achieved and discarded ${m.name}`);
    } else remaining.push(m);
  }
  st.active = remaining;
  for (const m of achieved) clearWhenDrawnVisuals(w, m);
}
