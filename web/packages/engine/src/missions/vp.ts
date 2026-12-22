// 11e primary VP award with the per-turn and total caps
// (MissionManager._award_primary_vp_11e, autoloads/MissionManager.gd:3284-3311).
// Godot wrote players.<p>.primary_vp / .vp straight into GameState (no diff,
// port-inventory §5.3); here they are diffs on the same paths, plus the
// per-turn window on `mission_manager.primary_vp_this_turn.<p>`.

import type { Change } from '../core/diff.ts';
import type { EngineEvent } from '../engine/events.ts';
import { dictOf, gdIntOf, get } from './util.ts';
import type { Dict } from './util.ts';
import { missionState, mmPath } from './state.ts';

/** PrimaryMissionData11e.MAX_PRIMARY_VP_11E (checked against src/data/generated/missions-cards.json by the tests). */
export const MAX_PRIMARY_VP_11E = 45;
/** PrimaryMissionData11e.MAX_PRIMARY_VP_PER_TURN_11E. */
export const MAX_PRIMARY_VP_PER_TURN_11E = 15;

export interface VpAward {
  /** VP actually awarded after the caps (0 = nothing written). */
  awarded: number;
  changes: Change[];
  events: EngineEvent[];
}

/**
 * MissionManager._award_primary_vp_11e(player, vp_earned, reason, timing):
 * clip to the 15/turn window (not for end-of-game "eog" scoring) and the 45
 * total, then add to players.<p>.primary_vp and .vp.
 */
export function awardPrimaryVp11e(state: Dict, player: number, vpEarned: number, reason: string, timing: string): VpAward {
  const none: VpAward = { awarded: 0, changes: [], events: [] };
  if (vpEarned <= 0) return none;
  const pk = String(player);
  const changes: Change[] = [];
  const players = dictOf(get(state, 'players', {}));
  const hadPlayer = Object.hasOwn(players, pk);
  // `if not players.has(pk): players[pk] = {}` (written even when the award is then clipped to 0)
  if (!hadPlayer) changes.push({ op: 'set', path: `players.${pk}`, value: {} });
  const p = hadPlayer ? dictOf(players[pk]) : {};
  const turn = missionState(state).primary_vp_this_turn;
  let vp = vpEarned;
  if (timing !== 'eog') {
    const room = MAX_PRIMARY_VP_PER_TURN_11E - gdIntOf(get(turn, pk, 0));
    if (vp > room) vp = Math.max(0, room);
  }
  const primary = gdIntOf(get(p, 'primary_vp', 0));
  const totalRoom = MAX_PRIMARY_VP_11E - primary;
  if (vp > totalRoom) vp = Math.max(0, totalRoom);
  if (vp <= 0) return { awarded: 0, changes, events: [] };
  if (timing !== 'eog') changes.push({ op: 'set', path: mmPath('primary_vp_this_turn', pk), value: gdIntOf(get(turn, pk, 0)) + vp });
  changes.push({ op: 'set', path: `players.${pk}.primary_vp`, value: primary + vp });
  changes.push({ op: 'set', path: `players.${pk}.vp`, value: gdIntOf(get(p, 'vp', 0)) + vp });
  return { awarded: vp, changes, events: [{ type: 'victory_points_scored', player, points: vp, reason }] };
}

/** MissionManager.get_vp_summary-style read: primary VP scored in the current turn window. */
export function primaryVpThisTurn(state: Dict, player: number): number {
  return gdIntOf(get(missionState(state).primary_vp_this_turn, String(player), 0));
}
