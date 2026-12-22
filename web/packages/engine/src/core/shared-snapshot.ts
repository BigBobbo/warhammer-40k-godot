// A deep copy of a game state for read-mostly scratch work (perf, not in Godot).
//
// Several sites copy the whole state (Godot: GameState.create_snapshot / board.duplicate(true))
// to run queries or apply set-diffs off the live state: the FIRE OVERWATCH validity queries
// (lazy loadout stamping), the shooting phase's save allocation and its kill-scan cascade.
// None of them writes `history` (the action log, written only by the dispatch pipeline,
// core/history.ts) or `board` (terrain / objectives, written only by game and mission set-up),
// and together those are about 60% of a late-game state. snapshotSharingStatic copies every
// other top-level key in ONE structuredClone (aliasing between them kept), shares those two by
// reference, and keeps the key order, so the copy reads exactly like structuredClone(state).
// The copy is cloneStructured (structuredClone's result without its serialisation; perf).

import { cloneStructured } from './structured-clone.ts';

import { cloneStructured } from './structured-clone.ts';
const SHARED_KEYS: ReadonlySet<string> = new Set(['history', 'board']);

export function snapshotSharingStatic<T extends object>(state: T): T {
  const src = state as { [k: string]: unknown };
  const rest: { [k: string]: unknown } = {};
  for (const k of Object.keys(src)) if (!SHARED_KEYS.has(k)) rest[k] = src[k];
  const copy = cloneStructured(rest);
  const out: { [k: string]: unknown } = {};
  for (const k of Object.keys(src)) out[k] = SHARED_KEYS.has(k) ? src[k] : copy[k];
  return out as T;
}
