// Godot 4.4.1 String comparison and parsing (core/string/ustring.cpp),
// ported for the game-logic sites: `str_a < str_b` in comparators,
// naturalnocasecmp_to (SecondaryMissionManager.gd:2416), nocasecmp_to,
// to_int / to_float / is_valid_int / is_valid_float (~200 sites), int("..."),
// float("..."). Godot strings are char32 arrays ended by NUL; JS strings are
// UTF-16, so everything here walks code points.
// Oracle: the "strings" group of test/fixtures/godot-compat-goldens.json.

import { godotStrtod } from '../state/godot-json.ts';
import { codePointLess } from './sort.ts';

export { codePointLess as strLess };

/** The string as char32 code points plus Godot's NUL terminator. */
function cps(s: string): number[] {
  const out: number[] = [];
  for (const ch of s) {
    const c = ch.codePointAt(0)!;
    if (c === 0) break; // a C string stops at NUL
    out.push(c);
  }
  out.push(0);
  return out;
}

const isDigit = (c: number): boolean => c >= 48 && c <= 57;

/**
 * _find_upper (core/string/char_utils.h, Unicode upper-case table). Approximated
 * with the JS case mapping when it maps to exactly one code point (ß, which
 * upper-cases to "SS", stays ß). Exact for ASCII; the goldens cover a few
 * Latin-1 / Greek letters too.
 */
function findUpper(c: number): number {
  if (c < 128) return c >= 97 && c <= 122 ? c - 32 : c;
  const up = String.fromCodePoint(c).toUpperCase();
  const first = up.codePointAt(0)!;
  return up.length === (first > 0xffff ? 2 : 1) ? first : c;
}

function cmpChars(a: string, b: string, map: (c: number) => number): number {
  if (a.length === 0 && b.length === 0) return 0;
  if (a.length === 0) return -1;
  if (b.length === 0) return 1;
  const x = cps(a);
  const y = cps(b);
  for (let i = 0; ; i++) {
    const l = x[i];
    const r = y[i];
    if (r === 0 && l === 0) return 0;
    if (l === 0) return -1;
    if (r === 0) return 1;
    if (map(l) < map(r)) return -1;
    if (map(l) > map(r)) return 1;
  }
}

/** String.casecmp_to: -1 / 0 / 1 by code point. */
export function casecmpTo(a: string, b: string): number {
  return cmpChars(a, b, (c) => c);
}

/** String.nocasecmp_to: -1 / 0 / 1 by upper-cased code point. */
export function nocasecmpTo(a: string, b: string): number {
  return cmpChars(a, b, findUpper);
}

function naturalBase(a: string, b: string, map: (c: number) => number): number {
  const x = cps(a);
  const y = cps(b);
  let i = 0;
  let j = 0;
  while (x[i] === 46 || y[j] === 46) {
    if (x[i++] !== 46) return 1;
    if (y[j++] !== 46) return -1;
    if (!y[j]) return 1;
    if (!x[i]) return -1;
  }
  while (x[i]) {
    if (!y[j]) return 1;
    else if (isDigit(x[i])) {
      if (!isDigit(y[j])) return -1;
      // natural_cmp_common
      let ts = i;
      let us = j;
      while (isDigit(x[i])) i++;
      while (isDigit(y[j])) j++;
      while (x[ts] === 48) ts++;
      while (y[us] === 48) us++;
      const thisLen = i - ts;
      const thatLen = j - us;
      if (thisLen < thatLen) return -1;
      if (thisLen > thatLen) return 1;
      while (ts !== i && us !== j) {
        if (x[ts] < y[us]) return -1;
        if (x[ts] > y[us]) return 1;
        ts++;
        us++;
      }
    } else if (isDigit(y[j])) return 1;
    else {
      if (map(x[i]) < map(y[j])) return -1;
      if (map(x[i]) > map(y[j])) return 1;
      i++;
      j++;
    }
  }
  if (y[j]) return -1;
  return 0;
}

/** String.naturalcasecmp_to. */
export function naturalcasecmpTo(a: string, b: string): number {
  return naturalBase(a, b, (c) => c);
}

/** String.naturalnocasecmp_to. */
export function naturalnocasecmpTo(a: string, b: string): number {
  return naturalBase(a, b, findUpper);
}

const INT64_MAX = 9223372036854775807n;
const INT64_MIN = -9223372036854775808n;

/**
 * String.to_int() and int("..."): reads digits up to the first '.', SKIPPING
 * every other character ("12abc34" -> 1234); each '-' seen while nothing has
 * been accumulated flips the sign. Overflow clamps to INT64_MAX/MIN (Godot logs
 * an error). Values beyond 2^53 lose precision as a JS number.
 */
export function toInt(s: string): number {
  if (s.length === 0) return 0;
  const x = cps(s);
  let to = x.indexOf(46);
  if (to < 0) to = x.length - 1;
  let integer = 0n;
  let digits = 0;
  let positive = true;
  for (let i = 0; i < to; i++) {
    const c = x[i];
    if (isDigit(c)) {
      if (digits > 18) {
        const overflow = integer > INT64_MAX / 10n || (integer === INT64_MAX / 10n && ((positive && c > 55) || (!positive && c > 56)));
        if (overflow) return Number(positive ? INT64_MAX : INT64_MIN);
      }
      integer = integer * 10n + BigInt(c - 48);
      ++digits;
    } else if (integer === 0n && c === 45) {
      positive = !positive;
    }
  }
  const v = Number(positive ? integer : -integer);
  return v === 0 ? 0 : v;
}

/** String.to_float() and float("..."): built_in_strtod (state/godot-json.ts); "" -> 0. */
export function toFloat(s: string): number {
  if (s.length === 0) return 0;
  return godotStrtod(s).value;
}

/** String.is_valid_int(). */
export function isValidInt(s: string): boolean {
  const x = cps(s);
  const len = x.length - 1;
  if (len === 0) return false;
  let from = 0;
  if (len !== 1 && (x[0] === 43 || x[0] === 45)) from++;
  for (let i = from; i < len; i++) if (!isDigit(x[i])) return false;
  return true;
}

/** String.is_valid_float(). */
export function isValidFloat(s: string): boolean {
  const x = cps(s);
  const len = x.length - 1;
  if (len === 0) return false;
  let from = 0;
  if (x[0] === 43 || x[0] === 45) from++;
  let exponentFound = false;
  let periodFound = false;
  let signFound = false;
  let exponentValuesFound = false;
  let numbersFound = false;
  for (let i = from; i < len; i++) {
    const c = x[i];
    if (isDigit(c)) {
      if (exponentFound) exponentValuesFound = true;
      else numbersFound = true;
    } else if (numbersFound && !exponentFound && (c === 101 || c === 69)) {
      exponentFound = true;
    } else if (!periodFound && !exponentFound && c === 46) {
      periodFound = true;
    } else if ((c === 45 || c === 43) && exponentFound && !exponentValuesFound && !signFound) {
      signFound = true;
    } else {
      return false;
    }
  }
  return numbersFound;
}
