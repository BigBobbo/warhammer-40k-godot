// Godot-compatible canonical JSON (Godot 4.4.1 `JSON.stringify` with its defaults:
// indent "", sort_keys true, full_precision false), as used by
// NetworkManager.compute_state_hash (40k/autoloads/NetworkManager.gd, ISS-015).
//
// Value model (what a parsed replay bundle holds):
//   - JS number: an int when Number.isInteger, else a float. This is exact for the
//     state hash because Godot canonicalizes integral floats to ints first.
//   - bigint: an int outside the safe range (kept exact by parseGodotJson).
//   - GodotFloat: a float that must stay a float (integral floats >= 2^53 in a bundle).
//   - string / boolean / null / arrays / plain objects (string keys only).

import { GodotFloat } from '../rng/index.ts';

export { GodotFloat };

export type CanonicalValue =
  | null
  | boolean
  | number
  | bigint
  | string
  | GodotFloat
  | CanonicalValue[]
  | { [key: string]: CanonicalValue };

/** 2^53, the bound in NetworkManager._canonicalize_numbers (9.007199254740992e15). */
const INT_CANON_LIMIT = 9007199254740992;

/**
 * JSON.parse that keeps what a plain parse loses, using the source text of each
 * number (Node >= 21 reviver `context.source`):
 *   - integers written without '.'/exponent beyond Number.MAX_SAFE_INTEGER -> bigint
 *   - floats written with '.'/exponent whose value is integral and >= 2^53 -> GodotFloat
 * Everything else parses as usual.
 */
export function parseGodotJson(text: string): unknown {
  return JSON.parse(text, function (this: unknown, _key: string, value: unknown, context?: { source?: string }) {
    if (typeof value !== 'number' || context?.source === undefined) return value;
    const src = context.source;
    const isFloatText = /[.eE]/.test(src);
    if (!isFloatText && !Number.isSafeInteger(value)) return BigInt(src);
    if (isFloatText && Number.isInteger(value) && Math.abs(value) >= INT_CANON_LIMIT) return new GodotFloat(value);
    return value;
  } as (this: unknown, key: string, value: unknown) => unknown);
}

/**
 * NetworkManager._canonicalize_numbers: every float that is finite, integral and
 * |v| < 2^53 becomes an int. Plain JS numbers are already in that form (integral
 * numbers print as ints), so only GodotFloat wrappers can change.
 */
export function canonicalizeNumbers(value: CanonicalValue): CanonicalValue {
  if (value instanceof GodotFloat) {
    const v = value.value;
    if (Number.isFinite(v) && Number.isInteger(v) && Math.abs(v) < INT_CANON_LIMIT) return v;
    return value;
  }
  if (Array.isArray(value)) return value.map(canonicalizeNumbers);
  if (value !== null && typeof value === 'object') {
    const out: { [key: string]: CanonicalValue } = {};
    for (const k of Object.keys(value)) out[k] = canonicalizeNumbers((value as { [key: string]: CanonicalValue })[k]);
    return out;
  }
  return value;
}

// ---------------------------------------------------------------- floats

const F64 = new DataView(new ArrayBuffer(8));

/** |x| = mant * 2^exp exactly (x finite, non-zero). */
function decompose(x: number): { mant: bigint; exp: number } {
  F64.setFloat64(0, x);
  const hi = F64.getUint32(0);
  const lo = F64.getUint32(4);
  const biased = (hi >>> 20) & 0x7ff;
  let mant = (BigInt(hi & 0xfffff) << 32n) | BigInt(lo);
  let exp: number;
  if (biased === 0) {
    exp = -1074; // subnormal
  } else {
    mant |= 1n << 52n;
    exp = biased - 1075;
  }
  return { mant, exp };
}

/**
 * C printf("%.{decimals}f", x) for finite x, with glibc's exact decimal
 * expansion and round-half-to-even on exact ties.
 */
export function printfFixed(x: number, decimals: number): string {
  const neg = x < 0 || Object.is(x, -0);
  let digits: bigint;
  if (x === 0) {
    digits = 0n;
  } else {
    const { mant, exp } = decompose(Math.abs(x));
    const scale = 10n ** BigInt(decimals);
    if (exp >= 0) {
      digits = (mant << BigInt(exp)) * scale;
    } else {
      const num = mant * scale;
      const den = 1n << BigInt(-exp);
      let q = num / den;
      const r2 = (num % den) * 2n;
      if (r2 > den || (r2 === den && (q & 1n) === 1n)) q += 1n;
      digits = q;
    }
  }
  let s = digits.toString();
  if (decimals > 0) {
    s = s.padStart(decimals + 1, '0');
    s = `${s.slice(0, s.length - decimals)}.${s.slice(s.length - decimals)}`;
  }
  return neg ? `-${s}` : s;
}

/**
 * Godot's String::num(p_num, p_decimals) for p_decimals >= 0 (ustring.cpp):
 * printf "%.Nlf" (N capped at 32), then trailing zeros stripped keeping one
 * digit after the period.
 */
export function godotStringNum(x: number, decimals: number): string {
  if (Number.isNaN(x)) return 'nan';
  if (!Number.isFinite(x)) return x < 0 ? '-inf' : 'inf';
  const n = Math.min(decimals, 32);
  let s = printfFixed(x, n);
  if (s.includes('.')) {
    let z = s.length - 1;
    while (z > 0) {
      if (s[z] === '0') {
        s = s.slice(0, z);
      } else if (s[z] === '.') {
        s = `${s}0`;
        break;
      } else {
        break;
      }
      z--;
    }
  }
  return s;
}

/**
 * Godot JSON float text (json.cpp, JSON::_stringify FLOAT case):
 * "0.0" for zero, else String::num(v, max(1, total_digits - floor(log10|v|)))
 * with total_digits 14 (or 17 with full_precision — which Godot 4.4 only
 * applies to a top-level float).
 */
export function godotJsonFloat(x: number, fullPrecision = false): string {
  if (x === 0) return '0.0';
  const magnitude = Math.log10(Math.abs(x));
  const total = fullPrecision ? 17 : 14;
  const precision = Math.max(1, total - Math.floor(magnitude));
  return godotStringNum(x, precision);
}

// ---------------------------------------------------------------- strings

/** String::json_escape (ustring.cpp): exactly these replacements, in this order. */
export function godotJsonEscape(s: string): string {
  return s
    .replaceAll('\\', '\\\\')
    .replaceAll('\b', '\\b')
    .replaceAll('\f', '\\f')
    .replaceAll('\n', '\\n')
    .replaceAll('\r', '\\r')
    .replaceAll('\t', '\\t')
    .replaceAll('\v', '\\v')
    .replaceAll('"', '\\"');
}

/** Godot String operator< : lexicographic over UTF-32 code points. */
export function compareCodePoints(a: string, b: string): number {
  const ia = a[Symbol.iterator]();
  const ib = b[Symbol.iterator]();
  for (;;) {
    const ca = ia.next();
    const cb = ib.next();
    if (ca.done) return cb.done ? 0 : -1;
    if (cb.done) return 1;
    const da = (ca.value as string).codePointAt(0) as number;
    const db = (cb.value as string).codePointAt(0) as number;
    if (da !== db) return da < db ? -1 : 1;
  }
}

// ---------------------------------------------------------------- stringify

/** Godot 4.4.1 JSON.stringify(value) with default arguments. */
export function godotStringify(value: CanonicalValue): string {
  const parts: string[] = [];
  write(value, parts);
  return parts.join('');
}

function write(v: CanonicalValue, out: string[]): void {
  if (v === null) {
    out.push('null');
  } else if (typeof v === 'boolean') {
    out.push(v ? 'true' : 'false');
  } else if (typeof v === 'bigint') {
    out.push(v.toString());
  } else if (typeof v === 'number') {
    if (Number.isInteger(v) && Math.abs(v) < INT_CANON_LIMIT) out.push(String(v));
    else out.push(godotJsonFloat(v));
  } else if (v instanceof GodotFloat) {
    out.push(godotJsonFloat(v.value));
  } else if (typeof v === 'string') {
    out.push('"', godotJsonEscape(v), '"');
  } else if (Array.isArray(v)) {
    out.push('[');
    for (let i = 0; i < v.length; i++) {
      if (i > 0) out.push(',');
      write(v[i], out);
    }
    out.push(']');
  } else {
    const keys = Object.keys(v).sort(compareCodePoints);
    out.push('{');
    for (let i = 0; i < keys.length; i++) {
      if (i > 0) out.push(',');
      out.push('"', godotJsonEscape(keys[i]), '":');
      write(v[keys[i]], out);
    }
    out.push('}');
  }
}
