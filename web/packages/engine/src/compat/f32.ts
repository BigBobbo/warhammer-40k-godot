// Float32 emulation of Godot's Vector2 (real_t = float in the official 4.4.1 build).
// Shared by engine/geometry and engine/compat (re-exported by geometry/f32.ts).
// Spec: .llm/geometry-port-spec.md §2.
//
// Two coordinate spaces exist in this module tree:
//   - Point (public API): inches, plain doubles, {x, y}.
//   - V (kernels): Godot board px (40 per inch), every component a float32 value
//     held in a JS number. Kernels reproduce Godot bit-for-bit by rounding with
//     Math.fround after every float32 operation.
// Rules (spec §2.2): a double op on float32 inputs followed by fround equals the
// float32 op; a GDScript scalar multiplied into a Vector2 is cast to float32
// first; GDScript scalar math (dot results, quotients, trig) stays double.

export interface Point {
  x: number;
  y: number;
}

/** Godot Vector2 in board px; both components are float32 values. */
export interface V {
  x: number;
  y: number;
}

export const PX_PER_INCH = 40;
export const MM_PER_INCH = 25.4;
/** Godot TAU (2*pi as a double). */
export const TAU = 2 * Math.PI;

export const f = Math.fround;

export const ZERO: V = Object.freeze({ x: 0, y: 0 }) as V;

/** Vector2(x, y) built from GDScript doubles: each component rounded to float32. */
export function vec(x: number, y: number): V {
  return { x: f(x), y: f(y) };
}

/** Inches -> Godot px. fround(in*40) recovers the exact Godot px for any value that came from Godot. */
export function toPx(p: Point): V {
  return { x: f(p.x * PX_PER_INCH), y: f(p.y * PX_PER_INCH) };
}

/** Godot px -> inches (Measurement.px_to_inches on each component). */
export function toIn(v: V): Point {
  return { x: v.x / PX_PER_INCH, y: v.y / PX_PER_INCH };
}

export function polyToPx(poly: readonly Point[]): V[] {
  const out: V[] = new Array(poly.length);
  for (let i = 0; i < poly.length; i++) out[i] = toPx(poly[i]);
  return out;
}

export function add(a: V, b: V): V {
  return { x: f(a.x + b.x), y: f(a.y + b.y) };
}

export function sub(a: V, b: V): V {
  return { x: f(a.x - b.x), y: f(a.y - b.y) };
}

/** Vector2 * scalar: the (double) scalar is cast to float32 first. */
export function mulS(a: V, s: number): V {
  const t = f(s);
  return { x: f(a.x * t), y: f(a.y * t) };
}

/** Vector2 / scalar (scalar cast to float32 first). */
export function divS(a: V, s: number): V {
  const t = f(s);
  return { x: f(a.x / t), y: f(a.y / t) };
}

/** Component-wise Vector2 * Vector2. */
export function mulV(a: V, b: V): V {
  return { x: f(a.x * b.x), y: f(a.y * b.y) };
}

export function dot(a: V, b: V): number {
  return f(f(a.x * b.x) + f(a.y * b.y));
}

export function lengthSq(a: V): number {
  return f(f(a.x * a.x) + f(a.y * a.y));
}

/** Vector2.length(): sqrtf(x*x + y*y). sqrt in double then fround == sqrtf (correctly rounded). */
export function length(a: V): number {
  return f(Math.sqrt(lengthSq(a)));
}

export function dist(a: V, b: V): number {
  return length(sub(a, b));
}

export function distSq(a: V, b: V): number {
  return lengthSq(sub(a, b));
}

/** Vector2.normalized() (Godot 4.4: zero vector stays zero). */
export function normalized(v: V): V {
  let l = lengthSq(v);
  if (l === 0) return { x: v.x, y: v.y };
  l = f(Math.sqrt(l));
  return { x: f(v.x / l), y: f(v.y / l) };
}

/** Vector2.lerp(to, weight): from + (to - from) * weight, weight cast to float32. */
export function lerp(a: V, b: V, t: number): V {
  const w = f(t);
  return { x: f(a.x + f(f(b.x - a.x) * w)), y: f(a.y + f(f(b.y - a.y) * w)) };
}

/** Vector2.project(to) = to * (dot(to) / to.length_squared()), all float32. */
export function project(v: V, to: V): V {
  return mulS(to, f(dot(v, to) / lengthSq(to)));
}

export function vmin(a: V, b: V): V {
  return { x: a.x < b.x ? a.x : b.x, y: a.y < b.y ? a.y : b.y };
}

export function vmax(a: V, b: V): V {
  return { x: a.x > b.x ? a.x : b.x, y: a.y > b.y ? a.y : b.y };
}

/** GDScript truthiness of a Vector2: Vector2(0, 0) is falsy (spec §3.1). */
export function truthy(v: V | null): boolean {
  return v !== null && (v.x !== 0 || v.y !== 0);
}

export function isZero(v: V): boolean {
  return v.x === 0 && v.y === 0;
}

export function veq(a: V, b: V): boolean {
  return a.x === b.x && a.y === b.y;
}

const EPS_F = f(0.00001);

/** Math::is_equal_approx(float, float) (float32, CMP_EPSILON = 1e-5). */
export function eqApprox(a: number, b: number): boolean {
  if (a === b) return true;
  let tol = f(EPS_F * Math.abs(a));
  if (tol < EPS_F) tol = EPS_F;
  return Math.abs(f(a - b)) < tol;
}

export function veqApprox(a: V, b: V): boolean {
  return eqApprox(a.x, b.x) && eqApprox(a.y, b.y);
}

/** GDScript clamp() on floats (CLAMP macro order). */
export function clamp(x: number, lo: number, hi: number): number {
  return x < lo ? lo : x > hi ? hi : x;
}

// ── GDScript / Godot min, max and int() — NaN and overflow semantics ──────
// Math.min / Math.max propagate NaN from either side; Godot's do not, and the
// four Godot variants differ in WHICH side wins. These only matter once a
// float32 Vector2 op overflows to +-INF (coordinates beyond ~1e19 px), where
// INF - INF / INF / INF turn into NaN, but there they decide verdicts
// (geometry-fuzz "overflow" cases). Verified against Godot 4.4.1:
//   min(1, NaN) = 1    min(NaN, 1) = NaN    max(0, NaN) = 0    max(NaN, 0) = NaN
//   minf(NaN, 1) = 1   minf(1, NaN) = NaN   maxf(0, NaN) = NaN maxf(NaN, 0) = 0
//   int(INF) = int(NaN) = int(1e30) = -9223372036854775808

/** GDScript min(a, b) (VariantUtilityFunctions::min): b replaces a only when b < a. */
export function gdMin(a: number, b: number): number {
  return b < a ? b : a;
}

/** GDScript max(a, b) (VariantUtilityFunctions::max): b replaces a only when a < b. */
export function gdMax(a: number, b: number): number {
  return a < b ? b : a;
}

/** Godot minf(a, b) / MIN(): a < b ? a : b. */
export function minf(a: number, b: number): number {
  return a < b ? a : b;
}

/** Godot maxf(a, b) / MAX(): a > b ? a : b. */
export function maxf(a: number, b: number): number {
  return a > b ? a : b;
}

const INT64_MIN = -9223372036854775808; // -2^63, exact as a double
const TWO_63 = 9223372036854775808;

/**
 * GDScript int(float) and a float passed to a typed `int` parameter: truncation toward
 * zero; NaN, +-INF and anything outside int64 become INT64_MIN (x86-64 cvttsd2si).
 */
export function gdInt(x: number): number {
  const t = Math.trunc(x);
  if (!(t >= -TWO_63 && t < TWO_63)) return INT64_MIN;
  return t === 0 ? 0 : t; // an int has no -0
}

/** Vector2.round(): roundf per component (half away from zero; exact for float32 inputs). */
export function vround(v: V): V {
  return { x: f(roundHalfAway(v.x)), y: f(roundHalfAway(v.y)) };
}

/** Vector2.snapped(step): Math::snapped (double) per component, stored back as float32. */
export function vsnapped(v: V, step: V): V {
  return { x: f(snap(v.x, step.x)), y: f(snap(v.y, step.y)) };
}

// Local copies (compat/math.ts exports the documented versions) so this module has no imports.
/** C round(): half away from zero; trunc keeps the sign of zero (round(-0.3) = -0). */
function roundHalfAway(x: number): number {
  if (!Number.isFinite(x)) return x;
  const t = Math.trunc(x);
  return Math.abs(x - t) >= 0.5 ? t + Math.sign(x) : t;
}

function snap(value: number, step: number): number {
  return step !== 0 ? Math.floor(value / step + 0.5) * step : value;
}
