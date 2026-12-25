// GDScript Variant helpers the AI port needs on plain JSON data (dicts are JS
// objects or Maps, numbers are doubles). Number formatting, sorting and string
// parsing come from @w40k/engine/compat; this file only adds the Variant
// conversions GDScript applies implicitly.

import { godotSortCustom, toFloat, toInt } from '@w40k/engine/compat';

export type Dict = { [k: string]: unknown };

/** dict.get(key, default) on a plain object (own keys only) or a Map. Returns a Variant (untyped, like GDScript). */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function get<T = unknown>(d: unknown, key: string, dflt: T): T | any {
  if (d instanceof Map) return d.has(key) ? d.get(key) : dflt;
  if (d !== null && typeof d === 'object' && Object.hasOwn(d, key)) return (d as Dict)[key];
  return dflt;
}

/** dict.has(key) */
export function has(d: unknown, key: string): boolean {
  if (d instanceof Map) return d.has(key);
  return d !== null && typeof d === 'object' && Object.hasOwn(d, key);
}

/** Dictionary/Array/String is_empty() (null counts as empty, like a missing value). */
export function isEmpty(v: unknown): boolean {
  if (v === null || v === undefined) return true;
  if (typeof v === 'string' || Array.isArray(v)) return v.length === 0;
  if (v instanceof Map) return v.size === 0;
  if (typeof v === 'object') return Object.keys(v).length === 0;
  return false;
}

/** float(v): int/float as is, bool 1/0, String via to_float. */
export function gdFloat(v: unknown): number {
  if (typeof v === 'number') return v;
  if (typeof v === 'boolean') return v ? 1 : 0;
  if (typeof v === 'string') return toFloat(v);
  if (typeof v === 'bigint') return Number(v);
  throw new TypeError(`float(): cannot convert ${v === null ? 'Nil' : typeof v}`);
}

/** int(v): float truncates toward zero, bool 1/0, String via to_int. */
export function gdInt(v: unknown): number {
  if (typeof v === 'number') {
    if (Number.isNaN(v)) return -9223372036854775808; // Godot: int(NAN) is INT64_MIN
    const t = Math.trunc(v);
    return t === 0 ? 0 : t;
  }
  if (typeof v === 'boolean') return v ? 1 : 0;
  if (typeof v === 'string') return toInt(v);
  if (typeof v === 'bigint') return Number(v);
  throw new TypeError(`int(): cannot convert ${v === null ? 'Nil' : typeof v}`);
}

/** Variant truthiness (`if v:` / `not v`). */
export function truthy(v: unknown): boolean {
  if (v === null || v === undefined || v === false) return false;
  if (typeof v === 'number') return v !== 0;
  if (typeof v === 'string') return v.length > 0;
  if (Array.isArray(v)) return v.length > 0;
  if (v instanceof Map) return v.size > 0;
  if (typeof v === 'object') return Object.keys(v).length > 0;
  return true;
}

/** Variant `==` for the value types JSON produces (numbers compare across int/float; mixed types are unequal). */
export function gdEq(a: unknown, b: unknown): boolean {
  if (typeof a === 'number' && typeof b === 'number') return a === b;
  if (typeof a !== typeof b) return false;
  if (a === null || b === null) return a === b;
  if (typeof a === 'object') return JSON.stringify(a) === JSON.stringify(b);
  return a === b;
}

/** Variant `<` for numbers (strings compare by code point). */
export function gdLt(a: unknown, b: unknown): boolean {
  if (typeof a === 'number' && typeof b === 'number') return a < b;
  if (typeof a === 'string' && typeof b === 'string') return a < b;
  if (typeof a === 'boolean' && typeof b === 'boolean') return Number(a) < Number(b);
  throw new TypeError(`Invalid operands for <: ${typeof a} and ${typeof b}`);
}

/**
 * StableSort.sort (scripts/util/StableSort.gd): Godot's sort_custom (introsort,
 * @w40k/engine/compat godotSortCustom) over [element, input index] pairs, ties
 * broken by the index. For a strict weak order that equals any stable sort; for
 * an INTRANSITIVE comparator (e.g. the movement order's "more than 80 px apart"
 * test) only the introsort reproduces Godot's order, so this runs exactly it.
 */
export function stableSort<T>(arr: T[], less: (a: T, b: T) => boolean): T[] {
  const n = arr.length;
  if (n < 2) return arr;
  const dec: [T, number][] = arr.map((v, i) => [v, i]);
  godotSortCustom(dec, (x, y) => {
    if (less(x[0], y[0])) return true;
    if (less(y[0], x[0])) return false;
    return x[1] < y[1];
  });
  for (let i = 0; i < n; i++) arr[i] = dec[i][0];
  return arr;
}

/** `sub in s` / s.contains(sub): Godot's String::find returns -1 for an empty needle, so "" is never contained. */
export function gdContains(s: string, sub: string): boolean {
  return sub.length > 0 && s.includes(sub);
}

/** String.strip_edges(): trims code points <= 32 (space and ASCII controls) only — not Unicode spaces like JS trim(). */
export function stripEdges(s: string): string {
  let a = 0, b = s.length;
  while (a < b && s.charCodeAt(a) <= 32) a++;
  while (b > a && s.charCodeAt(b - 1) <= 32) b--;
  return s.slice(a, b);
}
