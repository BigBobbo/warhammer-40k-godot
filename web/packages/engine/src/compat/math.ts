// GDScript / Godot 4.4.1 scalar number semantics (port-inventory §6 N12,
// ai.md §4.7). Sources: core/math/math_funcs.h, core/math/math_funcs.cpp,
// core/variant/variant_utility.cpp, core/typedefs.h. Oracle: the "numbers"
// group of test/fixtures/godot-compat-goldens.json.
//
// GDScript has two number types; JS has one. Rules for the port:
//   * `int / int` truncates toward zero -> intDiv. `float / x` is plain `/`.
//     Find the sites by TYPE, not by syntax: `a / 2` is integer division when
//     `a` is an int (a typed var, len(), size(), an int() result, a dict value
//     that holds an int).
//   * `int % int` keeps the dividend's sign -> intMod (GDScript has no float %).
//   * round() is half AWAY from zero (Math.round is half up): round(-2.5) = -3.
//   * int(float) truncates (and maps NaN/INF/out-of-range to INT64_MIN): gdInt.
//   * clamp() (the Variant one) and clampf/clampi (the CLAMP macro) disagree
//     when lo > hi: clamp(5, 10, 0) = 0 but clampf(5, 10, 0) = 10.
// The float32 Vector2 helpers and gdMin/gdMax/minf/maxf/gdInt live in f32.ts.

import { gdInt } from './f32.ts';

/** CMP_EPSILON (core/math/math_defs.h). */
export const CMP_EPSILON = 0.00001;

/** round(float) / roundf(): C round(), half away from zero; keeps the sign of zero. */
export function gdRound(x: number): number {
  if (!Number.isFinite(x)) return x;
  const t = Math.trunc(x);
  return Math.abs(x - t) >= 0.5 ? t + Math.sign(x) : t;
}

/** roundi(x) = int64(round(x)). */
export function roundi(x: number): number {
  return gdInt(gdRound(x));
}

/** floori(x) = int64(floor(x)). */
export function floori(x: number): number {
  return gdInt(Math.floor(x));
}

/** ceili(x) = int64(ceil(x)). */
export function ceili(x: number): number {
  return gdInt(Math.ceil(x));
}

/** GDScript `int / int`: truncation toward zero. Godot raises "Division by zero" for b == 0. */
export function intDiv(a: number, b: number): number {
  if (b === 0) throw new RangeError('Division by zero error in operator "/".');
  const r = a % b;
  const q = (a - r) / b; // exact for safe integers (no rounding of a / b)
  return q === 0 ? 0 : q;
}

/** GDScript `int % int`: C remainder (sign of the dividend). Godot raises for b == 0. */
export function intMod(a: number, b: number): number {
  if (b === 0) throw new RangeError('Modulo by zero error in operator "%".');
  const r = a % b;
  return r === 0 ? 0 : r;
}

/** posmod(a, b) (ints): result has the sign of b. b == 0 -> 0 (Godot logs an error). */
export function posmod(a: number, b: number): number {
  if (b === 0) return 0;
  let v = a % b;
  if ((v < 0 && b > 0) || (v > 0 && b < 0)) v += b;
  return v === 0 ? 0 : v;
}

/** fmod(a, b): C fmod. JS `%` on doubles is exactly fmod. */
export function fmod(a: number, b: number): number {
  return a % b;
}

/** fposmod(x, y): fmod moved to the sign of y; "+ 0.0" turns -0 into +0. */
export function fposmod(x: number, y: number): number {
  let v = x % y;
  if ((v < 0 && y > 0) || (v > 0 && y < 0)) v += y;
  return v + 0.0;
}

/** snapped(x, step) / snappedf (Math::snapped, double): floor(x / step + 0.5) * step. */
export function snapped(x: number, step: number): number {
  return step !== 0 ? Math.floor(x / step + 0.5) * step : x;
}

/** snappedi(x, step) and snapped(int, int): the double snap, truncated to int64. */
export function snappedi(x: number, step: number): number {
  return gdInt(snapped(x, step));
}

/** wrapi(value, min, max) (int64). */
export function wrapi(value: number, min: number, max: number): number {
  const range = max - min;
  if (range === 0) return min;
  const r = min + ((((value - min) % range) + range) % range);
  return r === 0 ? 0 : r;
}

/** Math::is_zero_approx(double). */
export function isZeroApprox(x: number): boolean {
  return Math.abs(x) < CMP_EPSILON;
}

/** is_equal_approx(a, b) for GDScript floats (double). f32.ts eqApprox is the float32 one Vector2 uses. */
export function isEqualApprox(a: number, b: number): boolean {
  if (a === b) return true;
  let tolerance = CMP_EPSILON * Math.abs(a);
  if (tolerance < CMP_EPSILON) tolerance = CMP_EPSILON;
  return Math.abs(a - b) < tolerance;
}

/** wrapf(value, min, max) (double). */
export function wrapf(value: number, min: number, max: number): number {
  const range = max - min;
  if (isZeroApprox(range)) return min;
  const result = value - range * Math.floor((value - min) / range);
  if (isEqualApprox(result, max)) return min;
  return result;
}

/** GDScript clamp(x, lo, hi) (Variant): x < lo -> lo; THEN that value > hi -> hi. */
export function gdClamp(x: number, lo: number, hi: number): number {
  let v = x;
  if (v < lo) v = lo;
  if (v > hi) v = hi;
  return v;
}

/** clampf / clampi (CLAMP macro): x < lo ? lo : (x > hi ? hi : x). */
export function clampf(x: number, lo: number, hi: number): number {
  return x < lo ? lo : x > hi ? hi : x;
}

export const clampi = clampf;

/** lerp(from, to, weight) on floats / lerpf: from + (to - from) * weight. */
export function lerpf(from: number, to: number, weight: number): number {
  return from + (to - from) * weight;
}

/** SIGN (core/typedefs.h): x > 0 ? 1 : (x < 0 ? -1 : 0); NaN and +-0 -> 0. */
export function signf(x: number): number {
  return x > 0 ? 1 : x < 0 ? -1 : 0;
}

export const signi = signf;

/** absi (int64). */
export function absi(x: number): number {
  return x < 0 ? -x : x;
}

/** move_toward(from, to, delta) (double). */
export function moveToward(from: number, to: number, delta: number): number {
  return Math.abs(to - from) <= delta ? to : from + signf(to - from) * delta;
}
