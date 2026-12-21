// Reading and comparing the data-layer goldens written by
// 40k/tools/parity/export_data_goldens.gd (writer: data_goldens_lib.gd).
//
// The writer keeps Godot's dictionary insertion order and prints every float
// with a '.', so the text says which numbers are Godot floats. JS numbers do
// not carry that, so the comparison works like this:
//   - golden int            -> actual must be a JS number with the same value
//                              (an integer).
//   - golden float          -> actual must be a JS number with the same bits
//                              (-0.0 vs 0.0 compared as equal unless strictZero).
//                              An integral golden float (Godot 3.0, e.g. every
//                              number Godot's JSON.parse returns) matches a JS 3;
//                              it is counted in `integralFloats` so a test can
//                              report it. The data layer cannot tell 3 from 3.0
//                              (same convention as src/state/canonical.ts).
//   - objects               -> same keys in the same order (orderMatters), with
//                              one JS limit: integer-like keys ("0", "12") always
//                              come first in a JS object. Those are compared as a
//                              set and reported in `jsReorderedKeys`.
//   - "NaN"/"Infinity"      -> the writer's spelling of non-finite floats.
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';

/** A float in a golden (the text had '.', 'e' or was a non-finite marker). */
export class GoldenFloat {
  readonly value: number;
  constructor(value: number) {
    this.value = value;
  }
}

export type Golden = null | boolean | number | string | GoldenFloat | Golden[] | { [k: string]: Golden };

const NONFINITE: { [k: string]: number } = { NaN: NaN, Infinity: Infinity, '-Infinity': -Infinity };

/** Parse golden text, wrapping floats in GoldenFloat. */
export function parseGolden(text: string): Golden {
  return JSON.parse(text, function (_k: string, value: unknown, ctx?: { source?: string }) {
    if (typeof value === 'number' && ctx?.source !== undefined && /[.eE]/.test(ctx.source)) return new GoldenFloat(value);
    return value;
  } as (this: unknown, key: string, value: unknown) => unknown) as Golden;
}

/** Read a golden fixture (`.json` or `.json.gz`) from test/fixtures/. */
export function readGolden(name: string): Golden {
  const buf = readFileSync(new URL(`../fixtures/${name}`, import.meta.url));
  return parseGolden((name.endsWith('.gz') ? gunzipSync(buf) : buf).toString('utf8'));
}

/** Plain JS value of a golden (GoldenFloat -> number), e.g. to feed it as input. */
export function plain(g: Golden): unknown {
  if (g instanceof GoldenFloat) return g.value;
  if (Array.isArray(g)) return g.map(plain);
  if (g !== null && typeof g === 'object') {
    const o: { [k: string]: unknown } = {};
    for (const k of Object.keys(g)) o[k] = plain((g as { [k: string]: Golden })[k]);
    return o;
  }
  return g;
}

export interface CompareOptions {
  orderMatters?: boolean; // default true
  strictZero?: boolean; // default false
  maxDiffs?: number; // default 20
}

export interface CompareReport {
  diffs: string[];
  integralFloats: number;
  jsReorderedKeys: number;
}

const isIntKey = (k: string): boolean => /^(0|[1-9]\d*)$/.test(k) && Number(k) < 4294967295;

const show = (v: unknown): string => {
  if (v instanceof GoldenFloat) return `${v.value}f`;
  const s = JSON.stringify(v);
  return s === undefined ? String(v) : s.length > 120 ? s.slice(0, 117) + '...' : s;
};

/** Compare `actual` (TS output) against `golden` (Godot). */
export function compareGolden(actual: unknown, golden: Golden, opts: CompareOptions = {}): CompareReport {
  const orderMatters = opts.orderMatters ?? true;
  const max = opts.maxDiffs ?? 20;
  const rep: CompareReport = { diffs: [], integralFloats: 0, jsReorderedKeys: 0 };
  const add = (path: string, msg: string): void => {
    if (rep.diffs.length < max) rep.diffs.push(`${path || '<root>'}: ${msg}`);
    else if (rep.diffs.length === max) rep.diffs.push('... (more diffs)');
  };
  const walk = (a: unknown, g: Golden, path: string): void => {
    if (rep.diffs.length > max) return;
    if (g instanceof GoldenFloat) {
      if (typeof a !== 'number') return add(path, `expected float ${g.value}, got ${show(a)}`);
      if (Object.is(a, g.value)) {
        if (Number.isInteger(g.value)) rep.integralFloats++;
        return;
      }
      if (a === 0 && g.value === 0 && !opts.strictZero) return;
      return add(path, `expected float ${g.value}, got ${a}`);
    }
    if (typeof g === 'string' && g in NONFINITE && typeof a === 'number') {
      if (Object.is(a, NONFINITE[g])) return;
      return add(path, `expected ${g}, got ${a}`);
    }
    if (typeof g === 'number') {
      if (typeof a !== 'number' || a !== g) return add(path, `expected int ${g}, got ${show(a)}`);
      if (!Number.isInteger(a)) return add(path, `expected int ${g}, got non-integer ${a}`);
      return;
    }
    if (g === null || typeof g !== 'object') {
      if (a !== g) add(path, `expected ${show(g)}, got ${show(a)}`);
      return;
    }
    if (Array.isArray(g)) {
      if (!Array.isArray(a)) return add(path, `expected array[${g.length}], got ${show(a)}`);
      if (a.length !== g.length) add(path, `array length ${a.length} != ${g.length}`);
      const n = Math.min(a.length, g.length);
      for (let i = 0; i < n; i++) walk(a[i], g[i], `${path}[${i}]`);
      return;
    }
    if (a === null || typeof a !== 'object' || Array.isArray(a)) return add(path, `expected object, got ${show(a)}`);
    const ao = a as { [k: string]: unknown };
    let gk = Object.keys(g);
    // Typed Godot values ({"_type":"Vector2",x,y}) match the src/state/schema.ts
    // classes (GodotVector2, GodotPackedVector2Array, ...) by class name.
    const gt = (g as { [k: string]: Golden })._type;
    if (typeof gt === 'string' && !('_type' in ao)) {
      const cls = (a as object).constructor?.name;
      if (cls !== `Godot${gt}`) return add(path, `expected Godot ${gt}, got ${cls ?? typeof a} ${show(a)}`);
      gk = gk.filter((k) => k !== '_type');
      for (const k of gk) walk(ao[k], (g as { [k: string]: Golden })[k], `${path}.${k}`);
      return;
    }
    const ak = Object.keys(ao);
    const missing = gk.filter((k) => !(k in ao));
    const extra = ak.filter((k) => !(k in g));
    if (missing.length) add(path, `missing keys ${show(missing)}`);
    if (extra.length) add(path, `extra keys ${show(extra)}`);
    if (orderMatters && !missing.length && !extra.length) {
      // JS puts integer-like keys first (ascending); compare the rest in order.
      const gs = gk.filter((k) => !isIntKey(k));
      const as = ak.filter((k) => !isIntKey(k));
      if (gs.length !== gk.length) rep.jsReorderedKeys += gk.length - gs.length;
      for (let i = 0; i < gs.length; i++) {
        if (gs[i] !== as[i]) {
          add(path, `key order differs at ${i}: expected ${show(gs.slice(i, i + 4))}, got ${show(as.slice(i, i + 4))}`);
          break;
        }
      }
    }
    for (const k of gk) if (k in ao) walk(ao[k], (g as { [k: string]: Golden })[k], path ? `${path}.${k}` : k);
  };
  walk(actual, golden, '');
  return rep;
}

/** Throw (with the first diffs) unless `actual` matches `golden`. Returns the report. */
export function assertGoldenEqual(actual: unknown, golden: Golden, what: string, opts: CompareOptions = {}): CompareReport {
  const rep = compareGolden(actual, golden, opts);
  if (rep.diffs.length) throw new Error(`${what}: ${rep.diffs.length} diff(s)\n  ${rep.diffs.join('\n  ')}`);
  return rep;
}
