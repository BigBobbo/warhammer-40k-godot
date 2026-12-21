// engine/compat against Godot 4.4.1 (port-inventory checklist 1.1, oracle 0.C).
// Fixture: test/fixtures/godot-compat-goldens.json.gz, written by
//   godot --headless --path 40k --script res://tools/parity/export_compat_goldens.gd
// then gzip -9 -n. Every value Godot computed must be reproduced exactly
// (floats compared bit for bit).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';

import { GodotFloat } from '../src/rng/index.ts';
import {
  absi,
  add,
  asVector2,
  asVector2i,
  casecmpTo,
  dist,
  distSq,
  divS,
  dot,
  fmod,
  fposmod,
  gdClamp,
  gdFormat,
  gdInt,
  gdLess,
  gdMerge,
  gdReinsert,
  gdRound,
  godotSort,
  godotSortCustomReport,
  intDiv,
  intMod,
  isArrayIndexKey,
  isEqualApprox,
  isValidFloat,
  isValidInt,
  isZeroApprox,
  length,
  lengthSq,
  lerp,
  lerpf,
  maxf,
  minf,
  moveToward,
  mulS,
  mulV,
  naturalcasecmpTo,
  naturalnocasecmpTo,
  nocasecmpTo,
  normalized,
  num,
  numInt64,
  objectOrderMatches,
  posmod,
  roundi,
  signf,
  signi,
  snapped,
  snappedi,
  str,
  strFloat,
  strInt,
  strLess,
  strVector2,
  sub,
  toFloat,
  toInt,
  clampf,
  clampi,
  vec,
  vround,
  vsnapped,
  wrapf,
  wrapi,
} from '../src/compat/index.ts';
import type { Less, V } from '../src/compat/index.ts';

const G = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/godot-compat-goldens.json.gz', import.meta.url))).toString('utf8'));

// ---------------------------------------------------------------- decoding

const F64 = new DataView(new ArrayBuffer(8));

function hexToF64(hex: string): number {
  for (let i = 0; i < 8; i++) F64.setUint8(i, parseInt(hex.slice(i * 2, i * 2 + 2), 16));
  return F64.getFloat64(0, true);
}

function f64ToHex(x: number): string {
  F64.setFloat64(0, x, true);
  let s = '';
  for (let i = 0; i < 8; i++) s += F64.getUint8(i).toString(16).padStart(2, '0');
  return s;
}

/** A Godot float as a JS number. */
function fl(v: string): number {
  assert.ok(typeof v === 'string' && v.startsWith('f:'), `expected a float, got ${JSON.stringify(v)}`);
  return hexToF64(v.slice(2));
}

/** Decode a typed value: floats become GodotFloat (so int/float stay apart), dicts become Maps. */
function dec(v: unknown): unknown {
  if (v === null || typeof v === 'boolean' || typeof v === 'number') return v;
  if (typeof v === 'string') {
    if (v.startsWith('f:')) return new GodotFloat(hexToF64(v.slice(2)));
    if (v.startsWith('s:')) return v.slice(2);
    throw new Error(`bad scalar ${v}`);
  }
  const a = v as unknown[];
  switch (a[0]) {
    case 'v':
      return asVector2(fl(a[1] as string), fl(a[2] as string));
    case 'vi':
      return asVector2i(a[1] as number, a[2] as number);
    case 'a':
      return a.slice(1).map(dec);
    case 'packed':
      return dec(a[1]);
    case 'd':
      return new Map((a.slice(1) as Array<[unknown, unknown]>).map(([k, x]) => [dec(k), dec(x)]));
  }
  throw new Error(`bad value ${JSON.stringify(v)}`);
}

/** Encode back (inverse of dec) for comparisons. */
function enc(v: unknown): unknown {
  if (v instanceof GodotFloat) return `f:${f64ToHex(v.value)}`;
  if (typeof v === 'string') return `s:${v}`;
  if (Array.isArray(v)) return ['a', ...v.map(enc)];
  return v;
}

/** Float equality bit for bit (any NaN equals any NaN). */
function sameFloat(actual: number, expectedHex: string, msg: string): void {
  const e = fl(expectedHex);
  if (Number.isNaN(e) && Number.isNaN(actual)) return;
  assert.equal(f64ToHex(actual), f64ToHex(e), `${msg}: got ${actual}, Godot ${e}`);
}

function vecOf(v: unknown): V {
  const a = v as [string, string, string];
  assert.equal(a[0], 'v');
  return { x: fl(a[1]), y: fl(a[2]) };
}

function sameVec(actual: V, expected: unknown, msg: string): void {
  const a = expected as [string, string, string];
  sameFloat(actual.x, a[1], `${msg}.x`);
  sameFloat(actual.y, a[2], `${msg}.y`);
}

// ---------------------------------------------------------------- sort_custom

interface Rec {
  id: number;
  k: number;
  f: number;
  b: boolean;
  name: string;
  pos: V;
}

function comparator(name: string, c: V): Less<Rec> {
  switch (name) {
    case 'asc_k':
      return (a, b) => a.k < b.k;
    case 'desc_k':
      return (a, b) => a.k > b.k;
    case 'asc_f':
      return (a, b) => a.f < b.f;
    case 'desc_f':
      return (a, b) => a.f > b.f;
    case 'b_then_f':
      return (a, b) => (a.b !== b.b ? !a.b : a.f < b.f);
    case 'b_then_strid':
      return (a, b) => (a.b !== b.b ? a.b : strLess(strInt(a.id), strInt(b.id)));
    case 'wounded_then_index':
      return (a, b) => {
        if (a.b && !b.b) return true;
        if (!a.b && b.b) return false;
        return a.k < b.k;
      };
    case 'k_desc_name_asc':
      return (a, b) => (a.k !== b.k ? a.k > b.k : strLess(a.name, b.name));
    case 'approx_f_then_yx':
      return (a, b) => {
        if (!isEqualApprox(a.f, b.f)) return a.f < b.f;
        if (!isEqualApprox(a.pos.y, b.pos.y)) return a.pos.y < b.pos.y;
        return a.pos.x < b.pos.x;
      };
    case 'keep_then_id':
      return (a, b) => (Math.abs(a.f - b.f) > 0.001 ? a.f < b.f : a.id < b.id);
    case 'b_then_natural':
      return (a, b) => (a.b !== b.b ? a.b : naturalnocasecmpTo(a.name, b.name) < 0);
    case 'dist_sq_c':
      return (a, b) => distSq(a.pos, c) < distSq(b.pos, c);
    case 'dist_c':
      return (a, b) => dist(a.pos, c) < dist(b.pos, c);
    case 'k_then_f':
      return (a, b) => (a.k !== b.k ? a.k < b.k : a.f < b.f);
    case 'dot_desc':
      return (a, b) => dot(a.pos, c) > dot(b.pos, c);
    case 'le_k':
      return (a, b) => a.k <= b.k;
    case 'ge_f':
      return (a, b) => a.f >= b.f;
  }
  throw new Error(`unknown comparator ${name}`);
}

test('sort_custom: Godot introsort order for every game comparator (ties, heap fallback, bad comparators)', () => {
  const cases = G.sort_custom as Array<{ cmp: string; mode: number; c: [string, string] | 0; rows: unknown[][]; order: number[] }>;
  assert.ok(cases.length > 1000);
  const seen = new Set<string>();
  let elements = 0;
  let tiesReordered = 0;
  let badCompareCases = 0;
  let strictHeapFallbacks = 0;
  for (const cs of cases) {
    seen.add(cs.cmp);
    const c: V = cs.c === 0 ? { x: 0, y: 0 } : { x: fl(cs.c[0]), y: fl(cs.c[1]) };
    const recs: Rec[] = cs.rows.map((r) => ({
      id: r[0] as number,
      k: r[1] as number,
      f: r[2] === 0 ? 0 : fl(r[2] as string),
      b: r[3] as boolean,
      name: r[4] as string,
      pos: { x: r[5] === 0 ? 0 : fl(r[5] as string), y: r[6] === 0 ? 0 : fl(r[6] as string) },
    }));
    elements += recs.length;
    const less = comparator(cs.cmp, c);
    const stable = [...recs].sort((a, b) => (less(a, b) ? -1 : less(b, a) ? 1 : 0)).map((r) => r.id);
    const { arr, badCompares, heapFallbacks } = godotSortCustomReport([...recs], less);
    if (badCompares > 0) badCompareCases++;
    if (!cs.cmp.startsWith('le_') && !cs.cmp.startsWith('ge_')) strictHeapFallbacks += heapFallbacks;
    assert.deepEqual(arr.map((r) => r.id), cs.order, `${cs.cmp} mode ${cs.mode} n=${recs.length}`);
    if (JSON.stringify(stable) !== JSON.stringify(cs.order)) tiesReordered++;
  }
  assert.equal(seen.size, Object.keys(G.meta.comparators).length);
  // The point of the port: a stable JS sort would get many of these wrong.
  assert.ok(tiesReordered > cases.length / 4, `only ${tiesReordered} cases differ from a stable sort`);
  assert.ok(badCompareCases > 0, 'the non-strict comparators must hit the ERR_BAD_COMPARE guards');
  assert.ok(strictHeapFallbacks > 0, 'some game comparator must reach the heap-sort fallback (depth limit)');
  assert.ok(elements > 50000);
});

test('Array.sort(): ints, floats (-0.0 / 0.0 / 1 / 1.0 ties), strings by code point', () => {
  for (const cs of G.array_sort as Array<{ in: unknown; out: unknown }>) {
    const arr = dec(cs.in) as unknown[];
    godotSort(arr);
    assert.deepEqual(enc(arr), cs.out);
  }
  assert.equal(gdLess(1, 'a'), false);
  assert.equal(gdLess(false, true), true);
});

// ---------------------------------------------------------------- numbers

test('numbers: round/roundi/floor/ceil/int/absf/signf/is_zero_approx', () => {
  for (const r of G.numbers.floats as unknown[][]) {
    const x = fl(r[0] as string);
    const m = `x=${x}`;
    sameFloat(gdRound(x), r[1] as string, `round ${m}`);
    if (Number.isFinite(x)) {
      assert.equal(roundi(x), r[2], `roundi ${m}`);
      assert.equal(gdInt(x), r[5], `int ${m}`);
    }
    sameFloat(Math.floor(x), r[3] as string, `floor ${m}`);
    sameFloat(Math.ceil(x), r[4] as string, `ceil ${m}`);
    sameFloat(Math.abs(x), r[6] as string, `absf ${m}`);
    sameFloat(signf(x), r[7] as string, `signf ${m}`);
    assert.equal(isZeroApprox(x), r[8], `is_zero_approx ${m}`);
  }
});

test('numbers: snapped, fmod, fposmod, lerp, move_toward, clamp (Variant vs CLAMP), is_equal_approx, wrapf, snappedi', () => {
  const steps = (dec(G.numbers.steps) as GodotFloat[]).map((v) => v.value);
  const divisors = (dec(G.numbers.divisors) as GodotFloat[]).map((v) => v.value);
  for (const r of G.numbers.pairs as unknown[][]) {
    const x = fl(r[0] as string);
    const y = fl(r[1] as string);
    const w = fl(r[2] as string);
    const m = `x=${x} y=${y} w=${w}`;
    steps.forEach((s, i) => sameFloat(snapped(x, s), (r[3] as string[])[i], `snapped(${s}) ${m}`));
    divisors.forEach((d, i) => {
      sameFloat(fmod(x, d), (r[4] as string[])[i], `fmod(${d}) ${m}`);
      sameFloat(fposmod(x, d), (r[5] as string[])[i], `fposmod(${d}) ${m}`);
    });
    sameFloat(lerpf(x, y, w), r[6] as string, `lerp ${m}`);
    sameFloat(lerpf(x, y, w), r[7] as string, `lerpf ${m}`);
    sameFloat(moveToward(x, y, Math.abs(w) * 3.0), r[8] as string, `move_toward ${m}`);
    const lo = minf(x, y);
    const hi = maxf(x, y);
    sameFloat(gdClamp(w * 10.0, lo, hi), r[9] as string, `clamp ${m}`);
    sameFloat(gdClamp(w * 10.0, hi, lo), r[10] as string, `clamp inverted ${m}`);
    sameFloat(clampf(w * 10.0, hi, lo), r[11] as string, `clampf inverted ${m}`);
    assert.equal(isEqualApprox(x, y), r[12], `is_equal_approx ${m}`);
    assert.equal(isEqualApprox(x, x + w * 1e-6), r[13], `is_equal_approx near ${m}`);
    sameFloat(wrapf(x, -1.5, 2.0), r[14] as string, `wrapf ${m}`);
    if (Math.abs(x) < 1e15) assert.equal(snappedi(x, 5), r[15], `snappedi ${m}`);
  }
});

test('numbers: int division, %, posmod, wrapi, clampi, clamp, absi, signi, snapped(int, int)', () => {
  const ds = G.numbers.int_divisors as number[];
  for (const r of G.numbers.ints as unknown[][]) {
    const a = r[0] as number;
    ds.forEach((b, i) => {
      assert.equal(intDiv(a, b), (r[1] as number[])[i], `${a} / ${b}`);
      assert.equal(intMod(a, b), (r[2] as number[])[i], `${a} % ${b}`);
      assert.equal(posmod(a, b), (r[3] as number[])[i], `posmod(${a}, ${b})`);
    });
    assert.equal(wrapi(a, -3, 5), r[4], `wrapi ${a}`);
    assert.equal(clampi(a, -10, 10), r[5], `clampi ${a}`);
    assert.equal(gdClamp(a, 10, -10), r[6], `clamp inverted ${a}`);
    assert.equal(absi(a), r[7]);
    assert.equal(signi(a), r[8]);
    assert.equal(snappedi(a, 5), r[9], `snapped(${a}, 5)`);
    assert.equal(snappedi(a, 3), r[10], `snapped(${a}, 3)`);
    sameFloat(a / 3.0, r[11] as string, `float(${a}) / 3`);
    sameFloat(a * 0.5, r[12] as string, `${a} * 0.5`);
    assert.equal(gdInt(a * 1.5), r[13], `int(${a} * 1.5)`);
  }
  assert.throws(() => intDiv(1, 0));
  assert.throws(() => intMod(1, 0));
});

// ---------------------------------------------------------------- formatting

test('format: str(float), String.num, "%..." % float, str(Vector2)', () => {
  const fmts = G.format.float_formats as string[];
  for (const r of G.format.floats as unknown[][]) {
    const x = fl(r[0] as string);
    const m = `x=${x} (${r[0]})`;
    assert.equal(strFloat(x), r[1], `str ${m}`);
    assert.equal(str(new GodotFloat(x)), r[1], `str(GodotFloat) ${m}`);
    assert.equal(num(x), r[2], `String.num ${m}`);
    [0, 1, 2, 3, 4, 5, 8, 14, 20].forEach((d, i) => assert.equal(num(x, d), r[3 + i], `String.num(${d}) ${m}`));
    const fm = r[12] as Array<string | null>;
    fmts.forEach((fmt, i) => {
      if (fm[i] !== null) assert.equal(gdFormat(fmt, new GodotFloat(x)), fm[i], `"${fmt}" % ${m}`);
    });
    assert.equal(strVector2(asVector2(x, -x * 0.5)), r[13], `str(Vector2) ${m}`);
  }
});

test('format: str(int), num_int64, "%..." % int, "%..." % String', () => {
  const fmts = G.format.int_formats as string[];
  for (const r of G.format.ints as unknown[][]) {
    const a = r[0] as number;
    assert.equal(strInt(a), r[1]);
    assert.equal(str(a), r[1]);
    assert.equal(numInt64(a), r[2]);
    fmts.forEach((fmt, i) => assert.equal(gdFormat(fmt, a), (r[3] as string[])[i], `"${fmt}" % ${a}`));
  }
  const sfmts = G.format.str_formats as string[];
  for (const r of G.format.strings as unknown[][]) {
    const s = (r[0] as string).slice(2);
    sfmts.forEach((fmt, i) => assert.equal(gdFormat(fmt, s), (r[1] as string[])[i], `"${fmt}" % ${JSON.stringify(s)}`));
  }
});

test('format: multi-argument formats, %v, %*d, %c, containers; str() of every Variant shape', () => {
  for (const r of G.format.multi as unknown[][]) {
    assert.equal(gdFormat(r[0] as string, dec(r[1])), r[2], `"${r[0]}" % ${JSON.stringify(r[1])}`);
  }
  for (const r of G.format.stringify as unknown[][]) {
    assert.equal(str(dec(r[0])), r[1], `str(${JSON.stringify(r[0])})`);
  }
  assert.throws(() => gdFormat('%d', 'x'), /a number is required/);
  assert.throws(() => gdFormat('%d %d', [1]), /not enough arguments/);
  assert.throws(() => gdFormat('%d', [1, 2]), /not all arguments converted/);
});

// ---------------------------------------------------------------- strings

test('strings: to_int, to_float, is_valid_int, is_valid_float, int(s), float(s)', () => {
  for (const r of G.strings.parse as unknown[][]) {
    const s = (r[0] as string).slice(2);
    const m = JSON.stringify(s);
    assert.equal(toInt(s), r[1], `to_int ${m}`);
    sameFloat(toFloat(s), r[2] as string, `to_float ${m}`);
    assert.equal(isValidInt(s), r[3], `is_valid_int ${m}`);
    assert.equal(isValidFloat(s), r[4], `is_valid_float ${m}`);
    assert.equal(toInt(s), r[5], `int(${m})`);
    sameFloat(toFloat(s), r[6] as string, `float(${m})`);
  }
});

test('strings: <, nocasecmp_to, naturalnocasecmp_to, casecmp_to, naturalcasecmp_to', () => {
  const ss = G.strings.strings as string[];
  const cmp = G.strings.cmp as unknown[][];
  let i = 0;
  for (const a of ss) {
    for (const b of ss) {
      const r = cmp[i++];
      const m = `${JSON.stringify(a)} vs ${JSON.stringify(b)}`;
      assert.equal(strLess(a, b), r[0], `< ${m}`);
      assert.equal(nocasecmpTo(a, b), r[1], `nocasecmp_to ${m}`);
      assert.equal(naturalnocasecmpTo(a, b), r[2], `naturalnocasecmp_to ${m}`);
      assert.equal(casecmpTo(a, b), r[3], `casecmp_to ${m}`);
      assert.equal(naturalcasecmpTo(a, b), r[4], `naturalcasecmp_to ${m}`);
    }
  }
  assert.equal(i, cmp.length);
});

// ---------------------------------------------------------------- Dictionary order

test('Dictionary order: insertion order for every key type; Map reproduces it, plain objects do not', () => {
  const byName = new Map((G.dict_order as Array<{ name: string; dict: unknown }>).map((c) => [c.name, c]));
  const keys = (name: string): unknown[] => [...(dec(byName.get(name)!.dict) as Map<unknown, unknown>).keys()];

  const d = new Map<unknown, string>([[2, 'a'], [1, 'b'], ['10', 'c'], ['9', 'd'], ['x', 'e']]);
  assert.deepEqual([...d.keys()], keys('insertion_mixed'));
  d.delete(2);
  d.set(2, 'a2');
  assert.deepEqual([...d.keys()], keys('erase_reinsert_moves_to_end'));
  d.set(1, 'b2');
  assert.deepEqual(enc([...d.entries()].flat()), enc([...(dec(byName.get('overwrite_keeps_position')!.dict) as Map<unknown, unknown>).entries()].flat()));

  // int 1, float 1.0 and "1" are three keys in Godot.
  const ifs = byName.get('int_float_string_keys') as unknown as { size: number };
  assert.equal(ifs.size, 3);
  const ifsKeys = keys('int_float_string_keys');
  assert.ok(ifsKeys[1] instanceof GodotFloat);

  assert.deepEqual(keys('literal_order'), [3, 'b', 1, 'a', '2', '0']);

  // JSON.parse: Godot keeps the text order, JS hoists the array-index keys.
  const text = '{"2": 0, "1": 0, "b": 0, "a": 0, "10": 0, "-1": 0, "01": 0}';
  const godotKeys = keys('json_parse_order');
  assert.deepEqual(godotKeys, ['2', '1', 'b', 'a', '10', '-1', '01']);
  assert.notDeepEqual(Object.keys(JSON.parse(text)), godotKeys);
  assert.equal(objectOrderMatches(godotKeys as string[]), false);
  assert.deepEqual(godotKeys.map((k) => isArrayIndexKey(k as string)), [true, true, false, false, true, false, false]);

  const m = gdMerge(new Map<string, number>([['z', 1], ['5', 2]]), new Map([['a', 3], ['5', 4], ['1', 5]]));
  assert.deepEqual([...m.keys()], keys('merge_appends_new_keys'));
  assert.equal(m.get('5'), 2);
  const m2 = gdMerge(new Map<string, number>([['z', 1], ['5', 2]]), new Map([['a', 3], ['5', 4]]), true);
  assert.deepEqual([...m2.entries()].flat(), ['z', 1, '5', 4, 'a', 3]);

  const dup = new Map<unknown, number>([[3, 0], ['b', 0], [1, 0], ['a', 0], ['2', 0], ['0', 0]]);
  gdReinsert(dup, 'b', 1);
  assert.deepEqual([...dup.keys()], keys('duplicate_then_reinsert'));

  const kills = keys('kills_per_round_shape') as string[];
  assert.deepEqual(kills, ['3', '_3_counted', '1', '2']);
  assert.equal(objectOrderMatches(kills), false);
  assert.equal(objectOrderMatches(['U_A', 'U_B', 'name']), true);
});

// ---------------------------------------------------------------- Vector2 (float32)

test('Vector2 (float32): construction, + - * /, length, distance, normalized, dot, lerp, round, snapped', () => {
  for (const r of G.vector2 as unknown[][]) {
    const a = vecOf(r[0]);
    const b = vecOf(r[1]);
    const s = fl(r[2] as string);
    const w = fl(r[3] as string);
    const dx = fl(r[4] as string);
    const dy = fl(r[5] as string);
    const m = `a=(${a.x}, ${a.y}) b=(${b.x}, ${b.y}) s=${s}`;
    sameVec(vec(dx, dy), r[6], `Vector2(dx, dy) ${m}`);
    sameVec(add(a, b), r[7], `a + b ${m}`);
    sameVec(sub(a, b), r[8], `a - b ${m}`);
    sameVec(mulS(a, s), r[9], `a * s ${m}`);
    sameVec(divS(a, s), r[10], `a / s ${m}`);
    sameFloat(length(a), r[11] as string, `length ${m}`);
    sameFloat(lengthSq(a), r[12] as string, `length_squared ${m}`);
    sameFloat(dist(a, b), r[13] as string, `distance_to ${m}`);
    sameFloat(distSq(a, b), r[14] as string, `distance_squared_to ${m}`);
    sameVec(normalized(a), r[15], `normalized ${m}`);
    sameFloat(dot(a, b), r[16] as string, `dot ${m}`);
    sameVec(lerp(a, b, w), r[17], `lerp ${m}`);
    sameVec(mulV(a, b), r[18], `a * b ${m}`);
    sameVec(vround(a), r[19], `round ${m}`);
    sameVec(vsnapped(a, { x: 0.5, y: 0.5 }), r[20], `snapped ${m}`);
    sameFloat(a.x * s, r[21] as string, `a.x * s ${m}`);
    sameFloat(dist(a, b) / 40.0, r[22] as string, `distance / 40 ${m}`);
  }
});
