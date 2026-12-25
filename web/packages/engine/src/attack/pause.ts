// The attack pause payloads in state (checklist 2.6; port-inventory §5.2
// "Attack pause payloads", H9): Godot keeps hit_context / wound_context /
// save_data on phase Node fields between the staged calls, so a save or a
// reconnect mid-attack loses them. The engine keeps them in
// state.phase_state.attack.pending (src/phases/state.ts AttackPauseState) as
// plain JSON, written through diffs. The phases (2.13 shooting, 2.15 fight)
// pause and resume with these helpers:
//
//   const h = resolveShootHits(env, action, board, rng);   // Command Re-roll offer
//   changes.push(...pauseAttack(pauseAfterHits(h, false)));
//   ... later action: rerollHitDie(pending.hit_context, i, rng) / resolveShootWounds(env, pending.hit_context, ...)
//   changes.push(...pauseAttack(pauseAfterWounds(w, false)));   // or clearAttackPause()

import { cloneValue } from '../core/diff.ts';
import type { Change } from '../core/diff.ts';
import type { AttackPauseState } from '../phases/state.ts';
import { get } from '../missions/util.ts';
import type { Dict } from '../missions/util.ts';

export type AttackPending = NonNullable<AttackPauseState['pending']>;

/** The pending entry after a staged hit roll (resolve_shoot_hits / resolve_melee_hits); null when nothing can resume. */
export function pauseAfterHits(hitResult: Dict, melee: boolean): AttackPending | null {
  const hc = get(hitResult, 'hit_context', {}) as Dict;
  if (Object.keys(hc).length === 0) return null;
  return { stage: melee ? 'melee_wounds' : 'wounds', hit_context: plainJson(hc) };
}

/**
 * The pending entry after a staged wound roll (resolve_shoot_wounds /
 * resolve_melee_wounds): the wound_context (Command Re-roll of a wound die) and
 * the save_data list the defender allocates (ALLOCATE_SAVES, src/damage).
 * `hitContext` is kept for the melee auto-save tail (resolve_melee_saves_auto).
 */
export function pauseAfterWounds(woundResult: Dict, melee: boolean, hitContext: Dict | null = null): AttackPending | null {
  const wc = get(woundResult, 'wound_context', {}) as Dict;
  const sd = (get(woundResult, 'save_data_list', []) ?? []) as Dict[];
  if (Object.keys(wc).length === 0 && sd.length === 0) return null;
  const out: AttackPending = { stage: melee ? 'melee_saves' : 'saves', wound_context: plainJson(wc), save_data: plainJson(sd) };
  if (hitContext !== null) out.hit_context = plainJson(hitContext);
  return out;
}

/** The diff that stores (or clears, with null) the paused attack. */
export function pauseAttack(pending: AttackPending | null): Change[] {
  return [{ op: 'set', path: 'phase_state.attack.pending', value: pending === null ? null : cloneValue(pending) }];
}

export function clearAttackPause(): Change[] {
  return pauseAttack(null);
}

/** A deep copy that is plain JSON (what a save keeps); Infinity is not expected in these payloads. */
function plainJson<T>(v: T): T {
  return JSON.parse(JSON.stringify(v)) as T;
}
