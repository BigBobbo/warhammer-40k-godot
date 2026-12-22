// A recorded game's state at any action, rebuilt from the bundle's own diffs
// (initial_snapshot, then per action `_replay_diffs` + `unrecorded_diffs`, the
// phase events' `state_diffs` in between) — the exporter's replay order, so the
// result is Godot's state (the tests check it against the recorded hashes).
// Browser-safe: core diff application only (no file access, no engine context).

import { applyStateChanges } from '@w40k/engine/core';

type Dict = { [key: string]: any };

/** What a replay bundle carries that this module reads. */
export interface BundleLike {
  initial_snapshot: Dict;
  actions: Array<{ action?: Dict; unrecorded_diffs?: unknown[]; state_hash_after?: number; phase?: number; battle_round?: number; active_player?: number; [k: string]: unknown }>;
  phase_events?: Array<{ after_action_index: number; state_diffs?: unknown[]; phase?: number; [k: string]: unknown }>;
}

/** Number of actions in the bundle. */
export function actionCount(b: BundleLike): number {
  return b.actions.length;
}

/**
 * The state right after action `n` (1-based count of actions applied; 0 =
 * the initial snapshot), at Godot's hash point for that action: after its
 * diffs, before the phase event that followed it. A deep copy.
 */
export function stateAtAction(b: BundleLike, n: number): Dict {
  const state: Dict = structuredClone(b.initial_snapshot);
  const events = b.phase_events ?? [];
  const upto = Math.max(0, Math.min(n, b.actions.length));
  let ei = 0;
  for (let ai = 0; ai < upto; ai++) {
    // phase events recorded after the previous action (after_action_index == ai - 1)
    while (ei < events.length && Number(events[ei].after_action_index) <= ai - 1) applyStateChanges(state, (events[ei++].state_diffs ?? []) as unknown[]);
    const a = b.actions[ai];
    applyStateChanges(state, (a.action?._replay_diffs ?? []) as unknown[]);
    applyStateChanges(state, (a.unrecorded_diffs ?? []) as unknown[]);
  }
  if (upto === 0) while (ei < events.length && Number(events[ei].after_action_index) < 0) applyStateChanges(state, (events[ei++].state_diffs ?? []) as unknown[]);
  return state;
}

/** A short label for action `n` ("#n TYPE — R2 P1 MOVEMENT"). */
export function actionLabel(b: BundleLike, n: number): string {
  if (n <= 0) return '#0 initial state';
  const a = b.actions[Math.min(n, b.actions.length) - 1];
  const type = String(a.action?.type ?? '?');
  const ph = PHASE_NAMES[Number(a.phase ?? -1)] ?? '';
  return `#${n} ${type} — R${a.battle_round ?? '?'} P${a.active_player ?? '?'} ${ph}`.trim();
}

/** GameStateData.Phase names. */
export const PHASE_NAMES: { [phase: number]: string } = {
  0: 'FORMATIONS', 1: 'DEPLOYMENT', 2: 'REDEPLOYMENT', 3: 'ROLL_OFF', 4: 'SCOUT', 5: 'SCOUT_MOVES', 6: 'COMMAND', 7: 'MOVEMENT',
  8: 'SHOOTING', 9: 'CHARGE', 10: 'FIGHT', 11: 'SCORING', 12: 'MORALE', 13: 'FIRST_TURN_ROLLOFF',
};
