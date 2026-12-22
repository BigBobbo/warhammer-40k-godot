// The few GDScript Variant conversions the effects/modifier code relies on.
// JSON state cannot tell a Godot int from a float, so a number stands for both.

import { toInt } from '../compat/strings.ts';

export type Dict = { [key: string]: any };

/** `d.get(key, dflt)` on a GDScript Dictionary (own keys only; a stored null is returned as null). */
export function get(d: unknown, key: string, dflt: any): any {
  if (d === null || typeof d !== 'object' || Array.isArray(d)) return dflt;
  return Object.hasOwn(d, key) ? (d as Dict)[key] : dflt;
}

/** `unit.get("flags", {})` */
export function flagsOf(unit: unknown): Dict {
  return get(unit, 'flags', {}) as Dict;
}

/** GDScript `int(v)`: float truncates toward zero, bool is 0/1, String parses like String.to_int(). */
export function vInt(v: unknown): number {
  if (typeof v === 'number') return Number.isFinite(v) ? Math.trunc(v) || 0 : 0;
  if (typeof v === 'boolean') return v ? 1 : 0;
  if (typeof v === 'string') return toInt(v);
  if (v === null || v === undefined) return 0;
  throw new TypeError(`int() of ${typeof v}`);
}

/**
 * GDScript `bool(v)` and a typed `-> bool` return of a number or bool (numbers
 * are true when non-zero). Godot raises a script error for a String (checked
 * in Godot 4.4.1: `bool("5")` and returning a String from `-> bool`), so this
 * throws for anything else: such flags never occur in a valid state.
 */
export function vBool(v: unknown): boolean {
  if (typeof v === 'boolean') return v;
  if (typeof v === 'number') return v !== 0;
  throw new TypeError(`bool() of ${v === null ? 'null' : typeof v}`);
}

/**
 * Variant `v > 0` for a numeric flag. Godot raises "Invalid operands" for a
 * bool or null on the left (checked in Godot 4.4.1), so those throw here.
 */
export function gtZero(v: unknown): boolean {
  if (typeof v === 'number') return v > 0;
  throw new TypeError(`Invalid operands '${v === null ? 'Nil' : typeof v}' and 'int' in operator '>'`);
}

/** GDScript `x in array` (Array.has) for the plain values effect code compares. */
export function arrayHas(arr: readonly unknown[], x: unknown): boolean {
  for (const e of arr) if (e === x) return true;
  return false;
}

/** Variant `x.is_empty()` for Array / Dictionary / String. */
export function isEmpty(v: unknown): boolean {
  if (Array.isArray(v)) return v.length === 0;
  if (typeof v === 'string') return v.length === 0;
  if (v !== null && typeof v === 'object') return Object.keys(v).length === 0;
  throw new TypeError(`is_empty() on ${typeof v}`);
}

/** Variant truthiness as GDScript `if v` / `a or b` use it (Variant::booleanize). */
export function truthy(v: unknown): boolean {
  if (v === null || v === undefined) return false;
  if (typeof v === 'boolean') return v;
  if (typeof v === 'number') return v !== 0;
  if (typeof v === 'string') return v.length > 0;
  if (Array.isArray(v)) return v.length > 0;
  if (typeof v === 'object') return Object.keys(v).length > 0;
  return Boolean(v);
}
