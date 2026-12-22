// Who must act now: the one source the sim's run loop (default actor) and the
// what-if harness use to ask a policy for the next action. In order:
//   1. a pending stratagem window's owner (BasePhase: the decider of the pending window);
//   2. a phase paused on another player's decision: a phase section member
//      `_awaiting_<x>` (or `awaiting_<x>`) that is true, with `_<x>_player` / `<x>_player`
//      naming the player (11e Rapid Ingress at the end of the opponent's Movement:
//      _awaiting_rapid_ingress / _rapid_ingress_player; Fire Overwatch; Krump and Run; ...);
//   3. else the active player.
// Asking the active player during (2) loops: e.g. P1's END_MOVEMENT is accepted as a no-op
// while Movement waits for P2's Rapid Ingress answer (the play-out then hits its action cap).
import { queries } from '@w40k/engine/core';
import type { State } from '@w40k/engine/core';
import { getPendingStratagemWindowDecider } from '@w40k/engine/engine/windows';

type Dict = Record<string, unknown>;
const AWAITING = /^(_?)awaiting_(.+)$/;

/** The player a phase section is paused on (`_awaiting_<x>` + `_<x>_player`), or 0. */
export function pausedOnPlayer(state: State): number {
  for (const sec of Object.values((state.phase_state ?? {}) as Dict)) {
    if (sec === null || typeof sec !== 'object') continue;
    const s = sec as Dict;
    for (const [k, v] of Object.entries(s)) {
      if (v !== true) continue;
      const m = AWAITING.exec(k);
      if (m === null) continue;
      const p = Number(s[`${m[1]}${m[2]}_player`] ?? s[`_${m[2]}_player`] ?? s[`${m[2]}_player`] ?? 0);
      if (Number.isInteger(p) && p > 0) return p;
    }
  }
  return 0;
}

/** Who must act now (see the header). */
export function decidingPlayer(state: State): number {
  return getPendingStratagemWindowDecider(state) || pausedOnPlayer(state) || queries.activePlayer(state);
}
