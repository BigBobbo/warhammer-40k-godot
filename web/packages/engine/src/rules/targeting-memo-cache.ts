// A targeting memo (rules/visibility.ts TargetingMemo) shared by every query
// on the same board, instead of a fresh one per AttackEnv: line of sight is
// then computed once per model pair and geometry, not once per call (an AI
// driver asks ShootingPhase.get_available_actions over and over).
//
// The memo only caches pure geometry: keyed by the terrain array (WeakMap) and,
// per entry, by both models' full geometry (visibility.ts memoKey), so its
// answers equal fresh computations as long as the terrain does not change in
// place. Scope: one memo per board object (state.board — a state view made by
// spreading the state shares it), dropped by resetBoardTargetingMemo (the
// Shooting phase does it on entry; terrain never changes after set-up).

import { createTargetingMemo } from './visibility.ts';
import type { TargetingMemo } from './visibility.ts';

type Dict = { [key: string]: any };

const MEMOS = new WeakMap<object, TargetingMemo>();

/** The memo for `state.board` (a fresh, unshared one when the state has no board dict). */
export function boardTargetingMemo(state: Dict): TargetingMemo {
  const board = state?.board;
  if (board === null || typeof board !== 'object') return createTargetingMemo();
  let m = MEMOS.get(board);
  if (m === undefined) {
    m = createTargetingMemo();
    MEMOS.set(board, m);
  }
  return m;
}

/** Drop the memo of `state.board`. */
export function resetBoardTargetingMemo(state: Dict): void {
  const board = state?.board;
  if (board !== null && typeof board === 'object') MEMOS.delete(board);
}
