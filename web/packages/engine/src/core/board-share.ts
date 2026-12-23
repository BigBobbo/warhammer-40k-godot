// Shared parts of a scratch board (perf, not in Godot), checked by the freeze gate.
//
// Several phases build a "work board" for read-mostly scratch work by copying only what they
// write (a units map, a unit, its models) and sharing everything else with the live state
// (shooting unitsWorkBoard, codex/common inPlaceDiffsOn). That is exact only while nothing
// writes a shared container in place; Godot's boards are real copies, so a write there stays
// off the live state in Godot but leaks into it here (checkpoint-8 fix: the PRIME TARGET grant
// spent in place on a work-board unit's flags).
//
// A builder marks what it shares:
// - boardShare(v): in normal runs `v` itself (no cost). Under W40K_OWNED_FREEZE=1 a deep-frozen
//   copy of it, so an in-place write into a shared part throws at the write (the gate: full
//   suites + segment survey in that mode).
// - boardShareShared(copy, source): for a shallow copy (stampAbsorbingCopy & co): under
//   W40K_OWNED_FREEZE=1 every container `copy` still shares with `source` (=== at the same key,
//   at any depth below a copied container) is replaced by its boardShare; a no-op otherwise.
// - boardSource(x): the live value a boardShare copy stands for (x itself for anything else),
//   for the builders' identity tests ("is this unit still shared?").
// The values read are the same in both modes; only identity differs under the gate.

import { cloneValue, ownedFreezeEnabled } from './diff.ts';
import { GodotPackedVector2Array } from '../state/schema.ts';

const FREEZE = ownedFreezeEnabled();
const SOURCES = new WeakMap<object, object>();

type Container = { [key: string]: unknown } | unknown[];

function isContainer(v: unknown): v is Container {
  if (v === null || typeof v !== 'object') return false;
  if (Array.isArray(v)) return true;
  const p = Object.getPrototypeOf(v);
  return p === Object.prototype || p === null;
}

/** Deep-freeze what cloneValue copied (dicts, arrays, packed arrays); values it shares (Vector2, …) are left alone. */
function freezeCopied(v: unknown): void {
  if (v === null || typeof v !== 'object' || Object.isFrozen(v)) return;
  if (v instanceof GodotPackedVector2Array) Object.freeze(v.data);
  else if (Array.isArray(v)) v.forEach(freezeCopied);
  else if (isContainer(v)) for (const k of Object.keys(v)) freezeCopied((v as { [key: string]: unknown })[k]);
  else return;
  Object.freeze(v);
}

/** A part of the live state a work board shares: itself, or under W40K_OWNED_FREEZE=1 a deep-frozen copy (see above). */
export function boardShare<T>(value: T): T {
  if (!FREEZE || !isContainer(value)) return value;
  const c = cloneValue(value) as unknown as object;
  freezeCopied(c);
  SOURCES.set(c, value as unknown as object);
  return c as T;
}

/** The live value a boardShare copy stands for; anything else is returned as is. */
export function boardSource<T>(value: T): T {
  if (value === null || typeof value !== 'object') return value;
  return (SOURCES.get(value as unknown as object) as T | undefined) ?? value;
}

/** Under W40K_OWNED_FREEZE=1: replace every container `copy` still shares with `source` by its boardShare (see above). */
export function boardShareShared(copy: unknown, source: unknown): void {
  if (!FREEZE || !isContainer(copy) || !isContainer(source) || copy === source) return;
  const c = copy as { [key: string]: unknown };
  const s = source as { [key: string]: unknown };
  for (const k of Object.keys(c)) {
    const v = c[k];
    if (!isContainer(v) || !Object.prototype.hasOwnProperty.call(s, k)) continue;
    if (v === s[k]) c[k] = boardShare(v);
    else boardShareShared(v, s[k]);
  }
}
