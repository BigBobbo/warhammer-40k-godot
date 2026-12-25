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

import { isTrackedState, stateEpoch } from '../core/epoch.ts';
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

// ── has-eligible-targets answers per (tracked state, epoch, ctx, unit) ──────
//
// ShootingPhase._has_eligible_targets (first-match get_eligible_targets) is asked once
// per unit by every get_available_actions call, and an AI driver asks for the same state
// many times. Kept only for TRACKED states (core/epoch.ts): every write to them goes
// through the diff appliers, which bump the epoch, so any applied batch starts afresh.
// The query's own lazy loadout stamps (_loadout_version / _loadout_checked) are not
// batched, but they are idempotent and do not change any answer: a cache hit skips
// stamps the first call already wrote. Debug log lines (Lone Operative / Psychic Veil)
// are not repeated on a hit.

interface EligibleEpochMemo {
  epoch: number;
  byCtx: Map<unknown, Map<string, boolean>>;
}
const ELIGIBLE = new WeakMap<object, EligibleEpochMemo>();

/** `compute()`'s answer for (state, epoch, ctxKey, unitId), memoised on tracked states only. */
export function memoHasEligibleTargets(state: Dict, ctxKey: unknown, unitId: string, compute: () => boolean): boolean {
  if (!isTrackedState(state)) return compute();
  const epoch = stateEpoch(state);
  let m = ELIGIBLE.get(state);
  if (m === undefined || m.epoch !== epoch) {
    m = { epoch, byCtx: new Map() };
    ELIGIBLE.set(state, m);
  }
  let byUnit = m.byCtx.get(ctxKey);
  if (byUnit === undefined) {
    byUnit = new Map();
    m.byCtx.set(ctxKey, byUnit);
  }
  const hit = byUnit.get(unitId);
  if (hit !== undefined) return hit;
  const v = compute();
  byUnit.set(unitId, v);
  return v;
}
