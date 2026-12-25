// Godot 4.4.1 number -> text: str(), String.num(), String.num_int64(),
// Vector2 printing and the GDScript `%` operator (String::sprintf). Sources:
// core/string/ustring.cpp (num, num_real, num_int64, sprintf, pad_decimals,
// c_escape), core/variant/variant.cpp (stringify), core/math/vector2.cpp.
// Oracle: the "format" group of test/fixtures/godot-compat-goldens.json.
//
// Where text reaches game logic: str(x) dictionary keys (str(player),
// str(model index)), "%d"/"%s" ids, log_text in action records (hashed into
// replay history), "%.1f\"" distances shown and compared in tests.
//
// ints vs floats: JS has one number type, Godot prints them differently
// (str(2) = "2", str(2.0) = "2.0"). Here a JS number is an INT when it is an
// integer (and not -0), otherwise a FLOAT. Wrap an integral float in
// GodotFloat (gdFloat(2) from engine/rng) or call strFloat() to print it as
// Godot prints a float. Same rule inside arrays and dictionaries.
//
// Godot's num() relies on glibc snprintf("%.<d>lf"): exact decimal expansion
// of the double, ties to EVEN (printf("%.2f", 0.125) = "0.12"; JS toFixed
// gives "0.13"). fixedExact() reproduces that with BigInt arithmetic.

import { GodotFloat } from '../rng/godot-hash.ts';
import { f } from './f32.ts';

const MAX_DECIMALS = 32;
const TWO_63 = 9223372036854775808;

// ---------------------------------------------------------------- tagged values

/** Marks an {x, y} as a Godot Vector2 (float32 components) for str() and "%v". */
export const VECTOR2: unique symbol = Symbol('Vector2');
/** Marks an {x, y} as a Godot Vector2i. */
export const VECTOR2I: unique symbol = Symbol('Vector2i');

export interface GdVector2 {
  readonly x: number;
  readonly y: number;
  readonly [VECTOR2]: true;
}

export interface GdVector2i {
  readonly x: number;
  readonly y: number;
  readonly [VECTOR2I]: true;
}

export function asVector2(x: number, y: number): GdVector2 {
  return { x: f(x), y: f(y), [VECTOR2]: true };
}

export function asVector2i(x: number, y: number): GdVector2i {
  return { x: Math.trunc(x), y: Math.trunc(y), [VECTOR2I]: true };
}

function isVector2(v: unknown): v is GdVector2 {
  return typeof v === 'object' && v !== null && VECTOR2 in v;
}

function isVector2i(v: unknown): v is GdVector2i {
  return typeof v === 'object' && v !== null && VECTOR2I in v;
}

// ---------------------------------------------------------------- exact %.Nf

const F64 = new DataView(new ArrayBuffer(8));

/** |x| (finite) as mantissa * 2^exp, both exact. */
function decompose(x: number): { m: bigint; e: number } {
  F64.setFloat64(0, Math.abs(x));
  const hi = F64.getUint32(0);
  const lo = F64.getUint32(4);
  const bexp = (hi >>> 20) & 0x7ff;
  let m = (BigInt(hi & 0xfffff) << 32n) | BigInt(lo);
  let e: number;
  if (bexp === 0) {
    e = -1074;
  } else {
    m |= 1n << 52n;
    e = bexp - 1075;
  }
  return { m, e };
}

/** glibc printf("%.<d>f", x) for finite x: exact, round half to even, "-" kept for -0 and tiny negatives. */
export function fixedExact(x: number, d: number): string {
  const neg = x < 0 || Object.is(x, -0);
  const { m, e } = decompose(x);
  let q: bigint;
  if (e >= 0) {
    q = (m << BigInt(e)) * 10n ** BigInt(d);
  } else {
    const den = 1n << BigInt(-e);
    const scaled = m * 10n ** BigInt(d);
    q = scaled / den;
    const r2 = (scaled % den) * 2n;
    if (r2 > den || (r2 === den && (q & 1n) === 1n)) q += 1n;
  }
  let s = q.toString();
  if (d > 0) {
    s = s.padStart(d + 1, '0');
    s = `${s.slice(0, s.length - d)}.${s.slice(s.length - d)}`;
  }
  return neg ? `-${s}` : s;
}

// ---------------------------------------------------------------- String.num*

/** String::num(p_num, p_decimals). decimals < 0 = the default (String.num(x)). */
export function num(x: number, decimals = -1): string {
  if (Number.isNaN(x)) return 'nan';
  if (!Number.isFinite(x)) return x < 0 ? '-inf' : 'inf';
  if (decimals < 0) {
    decimals = 14;
    const ax = Math.abs(x);
    if (ax > 10) decimals -= Math.floor(Math.log10(ax));
  }
  if (decimals > MAX_DECIMALS) decimals = MAX_DECIMALS;
  // A still-negative count selects "%lf" (6 decimals).
  let buf = fixedExact(x, decimals < 0 ? 6 : decimals);
  // Destroy trailing zeroes, except one after the period.
  if (buf.includes('.')) {
    let z = buf.length - 1;
    while (z > 0) {
      if (buf[z] === '0') {
        buf = buf.slice(0, z);
      } else if (buf[z] === '.') {
        buf = `${buf}0`;
        break;
      } else {
        break;
      }
      z--;
    }
  }
  return buf;
}

/** C (int64_t) cast of a double on x86-64: out of range / NaN -> INT64_MIN. */
function castInt64(x: number): number {
  const t = Math.trunc(x);
  return t >= -TWO_63 && t < TWO_63 ? t : -TWO_63;
}

/** String::num_int64(n, base). */
export function numInt64(n: number | bigint, base = 10, capitalizeHex = false): string {
  const b = typeof n === 'bigint' ? n : BigInt(castInt64(n));
  const s = (b < 0n ? -b : b).toString(base);
  return (b < 0n ? '-' : '') + (capitalizeHex ? s.toUpperCase() : s);
}

/** String::num_real(double, trailing): what str(float) prints. */
export function numReal(x: number, trailing = true): string {
  if (!Number.isFinite(x)) return num(x, 0);
  const asInt = castInt64(x);
  if (x === asInt) return numInt64(asInt) + (trailing ? '.0' : '');
  let decimals = 14;
  const ax = Math.abs(x);
  if (ax > 10) decimals -= Math.floor(Math.log10(ax));
  return num(x, decimals);
}

/** String::num_real(float, trailing): Vector2 components (real_t = float). */
export function numRealF32(x: number, trailing = true): string {
  x = f(x);
  if (!Number.isFinite(x)) return num(x, 0);
  if (x === f(castInt64(x))) return numInt64(castInt64(x)) + (trailing ? '.0' : '');
  let decimals = 6;
  const ax = Math.abs(x);
  if (ax > 10) decimals -= Math.floor(f(Math.log10(ax))); // log10(float) returns a float
  return num(x, decimals);
}

// ---------------------------------------------------------------- str()

/** str(float). */
export function strFloat(x: number): string {
  return numReal(x, true);
}

/** str(int). */
export function strInt(n: number | bigint): string {
  return numInt64(n);
}

/** str(Vector2): "(x, y)" with float32 num_real. */
export function strVector2(v: { x: number; y: number }): string {
  return `(${numRealF32(v.x)}, ${numRealF32(v.y)})`;
}

function isIntNumber(x: number): boolean {
  return Number.isInteger(x) && !Object.is(x, -0) && Math.abs(x) < TWO_63;
}

/** String::c_escape. */
export function cEscape(s: string): string {
  return s
    .replaceAll('\\', '\\\\')
    .replaceAll('\x07', '\\a')
    .replaceAll('\b', '\\b')
    .replaceAll('\f', '\\f')
    .replaceAll('\n', '\\n')
    .replaceAll('\r', '\\r')
    .replaceAll('\t', '\\t')
    .replaceAll('\v', '\\v')
    .replaceAll("'", "\\'")
    .replaceAll('"', '\\"');
}

function stringifyClean(v: unknown, depth: number): string {
  const s = stringify(v, depth);
  return typeof v === 'string' ? `"${cEscape(s)}"` : s;
}

function stringify(v: unknown, depth: number): string {
  if (v === null || v === undefined) return '<null>';
  if (typeof v === 'boolean') return v ? 'true' : 'false';
  if (typeof v === 'bigint') return numInt64(v);
  if (typeof v === 'number') return isIntNumber(v) ? numInt64(v) : numReal(v, true);
  if (v instanceof GodotFloat) return numReal(v.value, true);
  if (typeof v === 'string') return v;
  if (isVector2(v)) return strVector2(v);
  if (isVector2i(v)) return `(${numInt64(v.x)}, ${numInt64(v.y)})`;
  if (depth > 512) throw new RangeError('Maximum recursion reached');
  if (Array.isArray(v) || ArrayBuffer.isView(v)) {
    const items = Array.from(v as ArrayLike<unknown>, (x) => stringifyClean(x, depth + 1));
    return `[${items.join(', ')}]`;
  }
  const entries: Array<[unknown, unknown]> = v instanceof Map ? [...v.entries()] : Object.entries(v as object);
  return `{ ${entries.map(([k, x]) => `${stringifyClean(k, depth + 1)}: ${stringifyClean(x, depth + 1)}`).join(', ')} }`;
}

/**
 * str(v) / Variant::stringify for null, bool, int, float, String, Vector2(i)
 * (tagged, see asVector2), arrays and dictionaries (a Map keeps typed keys and
 * Godot's insertion order; a plain object is fine when no key looks like an
 * array index, see dict.ts).
 */
export function str(v: unknown): string {
  return stringify(v, 0);
}

// ---------------------------------------------------------------- sprintf (%)

function cpLen(s: string): number {
  let n = 0;
  for (const _ of s) n++;
  return n;
}

function lpad(s: string, min: number, ch = ' '): string {
  const p = min - cpLen(s);
  return p > 0 ? ch.repeat(p) + s : s;
}

function rpad(s: string, min: number, ch = ' '): string {
  const p = min - cpLen(s);
  return p > 0 ? s + ch.repeat(p) : s;
}

/** Insert at a code-point index. */
function insertAt(s: string, at: number, ins: string): string {
  const cps = Array.from(s);
  cps.splice(at, 0, ins);
  return cps.join('');
}

/** String::pad_decimals. */
export function padDecimals(s: string, digits: number): string {
  let c = s.indexOf('.');
  if (c === -1) {
    if (digits <= 0) return s;
    s += '.';
    c = s.length - 1;
  } else if (digits <= 0) {
    return s.slice(0, c);
  }
  if (s.length - (c + 1) > digits) return s.slice(0, c + digits + 1);
  return s + '0'.repeat(digits - s.length + (c + 1));
}

function isNum(v: unknown): boolean {
  return typeof v === 'number' || typeof v === 'bigint' || v instanceof GodotFloat;
}

function toDouble(v: unknown): number {
  if (v instanceof GodotFloat) return v.value;
  return Number(v);
}

function toInt64(v: unknown): number {
  if (typeof v === 'bigint') return Number(v);
  return castInt64(toDouble(v));
}

export class GodotFormatError extends Error {}

/**
 * The GDScript `%` operator: `fmt % args`. `args` is what Godot receives: an
 * array is the argument list, anything else is one argument (pass [[1, 2]] to
 * format an array with %s). Throws GodotFormatError where Godot raises
 * "String formatting error: ...".
 */
export function gdFormat(fmt: string, args: unknown): string {
  const values = Array.isArray(args) ? args : [args];
  const fail = (msg: string): never => {
    throw new GodotFormatError(`String formatting error: ${msg}`);
  };
  let formatted = '';
  let inFormat = false;
  let valueIndex = 0;
  let minChars = 0;
  let minDecimals = 0;
  let inDecimals = false;
  let padWithZeros = false;
  let leftJustified = false;
  let showSign = false;
  let asUnsigned = false;

  for (const ch of fmt) {
    if (ch === '\0') break;
    if (!inFormat) {
      if (ch === '%') {
        inFormat = true;
        minChars = 0;
        minDecimals = 6;
        padWithZeros = false;
        leftJustified = false;
        showSign = false;
        inDecimals = false;
      } else {
        formatted += ch;
      }
      continue;
    }
    switch (ch) {
      case '%':
        formatted += ch;
        inFormat = false;
        break;
      case 'd':
      case 'o':
      case 'x':
      case 'X': {
        if (valueIndex >= values.length) fail('not enough arguments for format string');
        if (!isNum(values[valueIndex])) fail('a number is required');
        const value = toInt64(values[valueIndex]);
        const base = ch === 'd' ? 10 : ch === 'o' ? 8 : 16;
        let s: string;
        if (!asUnsigned) {
          s = numInt64(Math.abs(value), base, ch === 'X');
        } else {
          let u = BigInt.asUintN(64, BigInt(value));
          if (base === 16 && value < 0 && value >= -2147483648) u &= 0xffffffffn;
          s = u.toString(base);
          if (ch === 'X') s = s.toUpperCase();
        }
        const numberLen = cpLen(s);
        const negative = value < 0 && !asUnsigned;
        const padCount = negative || showSign ? minChars - 1 : minChars;
        const padChar = padWithZeros ? '0' : ' ';
        s = leftJustified ? rpad(s, padCount, padChar) : lpad(s, padCount, padChar);
        if (showSign || negative) {
          const sign = negative ? '-' : '+';
          s = leftJustified ? insertAt(s, 0, sign) : insertAt(s, padWithZeros ? 0 : cpLen(s) - numberLen, sign);
        }
        formatted += s;
        ++valueIndex;
        inFormat = false;
        break;
      }
      case 'f': {
        if (valueIndex >= values.length) fail('not enough arguments for format string');
        if (!isNum(values[valueIndex])) fail('a number is required');
        const value = toDouble(values[valueIndex]);
        const isNegative = value < 0 || Object.is(value, -0) || (Number.isNaN(value) && false);
        let s = num(Math.abs(value), minDecimals);
        const finite = Number.isFinite(value);
        if (finite) s = padDecimals(s, minDecimals);
        const initialLen = cpLen(s);
        const padCount = isNegative || showSign ? minChars - 1 : minChars;
        const padChar = padWithZeros && finite ? '0' : ' ';
        s = leftJustified ? rpad(s, padCount, padChar) : lpad(s, padCount, padChar);
        if (showSign || isNegative) {
          const sign = isNegative ? '-' : '+';
          s = leftJustified ? insertAt(s, 0, sign) : insertAt(s, padWithZeros ? 0 : cpLen(s) - initialLen, sign);
        }
        formatted += s;
        ++valueIndex;
        inFormat = false;
        break;
      }
      case 'v': {
        if (valueIndex >= values.length) fail('not enough arguments for format string');
        const v = values[valueIndex];
        if (!isVector2(v) && !isVector2i(v)) fail('%v requires a vector type (Vector2/3/4/2i/3i/4i)');
        const vec = v as { x: number; y: number };
        const parts: string[] = [];
        for (const val of [vec.x, vec.y]) {
          let s = num(Math.abs(val), minDecimals);
          const finite = Number.isFinite(val);
          if (finite) s = padDecimals(s, minDecimals);
          const initialLen = cpLen(s);
          const padCount = val < 0 ? minChars - 1 : minChars;
          const padChar = padWithZeros && finite ? '0' : ' ';
          s = leftJustified ? rpad(s, padCount, padChar) : lpad(s, padCount, padChar);
          if (val < 0) s = leftJustified ? insertAt(s, 0, '-') : insertAt(s, padWithZeros ? 0 : cpLen(s) - initialLen, '-');
          parts.push(s);
        }
        formatted += `(${parts.join(', ')})`;
        ++valueIndex;
        inFormat = false;
        break;
      }
      case 's': {
        if (valueIndex >= values.length) fail('not enough arguments for format string');
        const s = str(values[valueIndex]);
        formatted += leftJustified ? rpad(s, minChars) : lpad(s, minChars);
        ++valueIndex;
        inFormat = false;
        break;
      }
      case 'c': {
        if (valueIndex >= values.length) fail('not enough arguments for format string');
        const v = values[valueIndex];
        let s: string;
        if (isNum(v)) {
          const value = toInt64(v);
          if (value < 0) fail('unsigned integer is lower than minimum');
          if (value >= 0xd800 && value <= 0xdfff) fail('unsigned integer is invalid Unicode character');
          if (value > 0x10ffff) fail('unsigned integer is greater than maximum');
          s = String.fromCodePoint(value);
        } else if (typeof v === 'string') {
          if (cpLen(v) !== 1) fail('%c requires number or single-character string');
          s = v;
        } else {
          s = fail('%c requires number or single-character string');
        }
        formatted += leftJustified ? rpad(s, minChars) : lpad(s, minChars);
        ++valueIndex;
        inFormat = false;
        break;
      }
      case '-':
        leftJustified = true;
        break;
      case '+':
        showSign = true;
        break;
      case 'u':
        asUnsigned = true;
        break;
      case '0':
      case '1':
      case '2':
      case '3':
      case '4':
      case '5':
      case '6':
      case '7':
      case '8':
      case '9': {
        const n = ch.charCodeAt(0) - 48;
        if (inDecimals) {
          minDecimals = minDecimals * 10 + n;
        } else if (ch === '0' && minChars === 0) {
          if (!leftJustified) padWithZeros = true; // Godot warns "'0' flag ignored with '-' flag"
        } else {
          minChars = minChars * 10 + n;
        }
        break;
      }
      case '.':
        if (inDecimals) fail('too many decimal points in format');
        inDecimals = true;
        minDecimals = 0;
        break;
      case '*': {
        if (valueIndex >= values.length) fail('not enough arguments for format string');
        const v = values[valueIndex];
        if (!isNum(v) && !isVector2(v) && !isVector2i(v)) fail('* wants number or vector');
        const size = isNum(v) ? toInt64(v) : 0;
        if (inDecimals) minDecimals = size;
        else minChars = size;
        ++valueIndex;
        break;
      }
      default:
        fail('unsupported format character');
    }
  }
  if (inFormat) fail('incomplete format');
  if (valueIndex !== values.length) fail('not all arguments converted during string formatting');
  return formatted;
}
