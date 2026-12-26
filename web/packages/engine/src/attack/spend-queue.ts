// Once-only attack re-roll spends as diffs (GODOT DEFECT Z5-C1 fixed mode).
//
// A codex hook that spends a once-only grant in the middle of an attack (the single re-roll of
// Aquilon Optics, riding CustodesCodex11e.take_single_reroll) cannot write the live state from inside
// the attack: the attack may run on a board copy (the spend is lost) and an in-place write is not in
// the action's diffs (undo and a net peer miss it). In fixed mode the hook queues the spend here,
// keyed by the attack env it was handed, and the attack entry points (resolveShoot per assignment,
// resolveAllocationBatch11e) take the queue into their result diffs, which the phase applies.

import type { Change } from '../core/diff.ts';

const PENDING = new WeakMap<object, Change[]>();

/** Queue spend diffs (computed against the live state) for the attack running with `env`. */
export function queueAttackSpend(env: object, diffs: readonly Change[]): void {
  if (diffs.length === 0) return;
  const q = PENDING.get(env);
  if (q === undefined) PENDING.set(env, [...diffs]);
  else q.push(...diffs);
}

/** Take (and clear) the spends queued for `env`. Empty in Godot-faithful mode: nothing is queued. */
export function takeAttackSpends(env: object): Change[] {
  const q = PENDING.get(env);
  if (q === undefined) return [];
  PENDING.delete(env);
  return q;
}
