// Godot 4.4.1 JSON.parse number semantics.
//
// Godot's JSON parser reads every number with String::to_float(const char32_t*),
// which is `built_in_strtod` (core/string/ustring.cpp, the old Tcl/BSD strtod):
// it keeps only the first 18 mantissa digits (leading zeros included), builds
// the value as `1e9 * frac1 + frac2`, and scales it by a power of ten made by
// multiplying {1e1, 1e2, 1e4, ..., 1e256}. That is NOT correctly rounded, so a
// plain JS JSON.parse gives a different double for some inputs. Measured
// against Godot 4.4.1 (edge-case save goldens): "123.45678901234567" ->
// 123.456789012345681 (JS: ...567), "5e-324" and "2.2250738585072014e-308" -> 0,
// "0.000001234567890123456789" -> 1.23456789012e-6.
//
// Every number is a float (double) in Godot after JSON.parse, even "100".

const POWERS_OF_10 = [10, 100, 1.0e4, 1.0e8, 1.0e16, 1.0e32, 1.0e64, 1.0e128, 1.0e256];
const MAX_EXPONENT = 511;

const isDigit = (c: number): boolean => c >= 48 && c <= 57;

/**
 * built_in_strtod on `s` from index `start`. Returns the value and the index
 * after the parsed text (== start when nothing parsed).
 */
export function godotStrtod(s: string, start = 0): { value: number; end: number } {
  let p = start;
  // Leading whitespace (is_whitespace: space, \t..\r and a few others) and sign.
  while (p < s.length && (s.charCodeAt(p) === 32 || (s.charCodeAt(p) >= 9 && s.charCodeAt(p) <= 13))) p++;
  let sign = false;
  if (s[p] === '-') {
    sign = true;
    p++;
  } else if (s[p] === '+') {
    p++;
  }

  let decPt = -1;
  let mantSize = 0;
  for (; ; mantSize++) {
    const c = p < s.length ? s.charCodeAt(p) : 0;
    if (!isDigit(c)) {
      if (c !== 46 /* . */ || decPt >= 0) break;
      decPt = mantSize;
    }
    p++;
  }
  const pExp = p;
  p -= mantSize;
  if (decPt < 0) decPt = mantSize;
  else mantSize -= 1;

  let fracExp: number;
  if (mantSize > 18) {
    fracExp = decPt - 18;
    mantSize = 18;
  } else {
    fracExp = decPt - mantSize;
  }

  let fraction: number;
  if (mantSize === 0) {
    return { value: sign ? -0.0 : 0.0, end: start };
  } else {
    let frac1 = 0;
    for (; mantSize > 9; mantSize--) {
      let c = s.charCodeAt(p++);
      if (c === 46) c = s.charCodeAt(p++);
      frac1 = 10 * frac1 + (c - 48);
    }
    let frac2 = 0;
    for (; mantSize > 0; mantSize--) {
      let c = s.charCodeAt(p++);
      if (c === 46) c = s.charCodeAt(p++);
      frac2 = 10 * frac2 + (c - 48);
    }
    fraction = 1.0e9 * frac1 + frac2;
  }

  p = pExp;
  let exp = 0;
  let expSign = false;
  if (s[p] === 'E' || s[p] === 'e') {
    p++;
    if (s[p] === '-') {
      expSign = true;
      p++;
    } else {
      if (s[p] === '+') p++;
      expSign = false;
    }
    if (!isDigit(p < s.length ? s.charCodeAt(p) : 0)) {
      p = pExp;
    } else {
      while (p < s.length && isDigit(s.charCodeAt(p))) {
        exp = exp * 10 + (s.charCodeAt(p) - 48);
        p++;
      }
    }
  }
  if (expSign) exp = fracExp - exp;
  else exp = fracExp + exp;

  if (exp < 0) {
    expSign = true;
    exp = -exp;
  } else {
    expSign = false;
  }
  if (exp > MAX_EXPONENT) exp = MAX_EXPONENT; // Godot also WARN_PRINTs "Exponent too high"
  let dblExp = 1.0;
  for (let d = 0; exp !== 0; exp >>= 1, d++) {
    if (exp & 1) dblExp *= POWERS_OF_10[d];
  }
  if (expSign) fraction /= dblExp;
  else fraction *= dblExp;

  return { value: sign ? -fraction : fraction, end: p };
}

/**
 * Godot's double for a JSON number literal. Literals with at most 15 digits
 * and no exponent take the fast path: there the old strtod is exact up to one
 * correctly rounded multiply/divide by an exact power of ten, which is what
 * the JS parse already returns.
 */
export function godotNumberFromLiteral(src: string, jsValue: number): number {
  if (src.length <= 15 && !src.includes('e') && !src.includes('E')) return jsValue;
  return godotStrtod(src).value;
}

/**
 * JSON.parse with Godot 4.4.1's number values (see above). Structure, strings
 * and escapes follow standard JSON, which Godot's parser accepts the same way
 * for well-formed input. Needs Node >= 21 (reviver `context.source`).
 */
export function parseGodotJsonText(text: string): unknown {
  return JSON.parse(text, function (_key: string, value: unknown, context?: { source?: string }) {
    if (typeof value !== 'number' || context?.source === undefined) return value;
    return godotNumberFromLiteral(context.source, value);
  } as (this: unknown, key: string, value: unknown) => unknown);
}
