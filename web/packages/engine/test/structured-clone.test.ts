// cloneStructured (src/core/structured-clone.ts) is structuredClone: the same
// result (values, key order, prototypes, sharing) or the same throw, on plain
// data, on every fallback case and on random engine-shaped values.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cloneForState, cloneStructured } from '../src/core/structured-clone.ts';
import { cloneValue } from '../src/core/diff.ts';
import { GodotPackedVector2Array, GodotVector2 } from '../src/state/schema.ts';

/** Same shape as structuredClone's output: deepStrictEqual (prototypes, -0, undefined) plus key order and sharing. */
function assertSameClone(v: unknown, label: string): void {
  const want = structuredClone(v);
  const got = cloneStructured(v);
  assert.deepStrictEqual(got, want, label);
  assert.equal(JSON.stringify(order(got)), JSON.stringify(order(want)), `${label}: key order`);
  assert.deepEqual(sharing(got), sharing(want), `${label}: shared references`);
  if (v !== null && typeof v === 'object') assert.notEqual(got, v, `${label}: a copy`);
}

/** Every object's own keys, in order (deepStrictEqual ignores key order). */
function order(v: unknown, path: object[] = []): unknown {
  if (v === null || typeof v !== 'object') return typeof v === 'bigint' ? `${v}n` : v ?? null;
  if (path.includes(v)) return '<cycle>';
  const inner = [...path, v];
  if (Array.isArray(v)) return v.map((x) => order(x, inner));
  return Object.keys(v).map((k) => [k, order((v as { [k: string]: unknown })[k], inner)]);
}

/** For each object reached (depth first), the index of its first visit (sharing / cycles). */
function sharing(v: unknown): number[] {
  const seen: object[] = [];
  const out: number[] = [];
  const walk = (x: unknown): void => {
    if (x === null || typeof x !== 'object') return;
    const i = seen.indexOf(x);
    out.push(i);
    if (i >= 0) return;
    seen.push(x);
    for (const k of Object.keys(x)) walk((x as { [k: string]: unknown })[k]);
  };
  walk(v);
  return out;
}

test('plain data: dicts, arrays, primitives (bigint, -0, NaN, undefined), null-prototype dicts, __proto__ keys', () => {
  const nullProto = Object.create(null) as { [k: string]: unknown };
  nullProto.b = 1;
  nullProto.a = [2];
  const protoKey = JSON.parse('{"__proto__": {"x": 1}, "y": 2}');
  const cases: [string, unknown][] = [
    ['primitives', [1, -0, NaN, Infinity, 'x', true, null, undefined, 12345678901234567890n]],
    ['nested', { player: 1, window_id: 'w', ctx: { ids: ['U_1', 'U_2'], t: { d: 6.5, f: [true, false] } }, empty: {}, none: [] }],
    ['integer-like keys', { b: 1, 2: 'two', a: 3, 1: 'one', '-1': 'neg', '01': 'lead' }],
    ['null prototype', nullProto],
    ['__proto__ own key', protoKey],
    ['undefined values', { a: undefined, b: [undefined, 1] }],
    ['empty', {}],
    ['empty array', []],
    ['string', 'abc'],
    ['bigint', 5n],
  ];
  for (const [label, v] of cases) assertSameClone(v, label);
  assert.equal(Object.getPrototypeOf(cloneStructured(nullProto)), Object.prototype, 'a null-prototype dict comes back with Object.prototype, as structuredClone');
});

test('fallbacks: class instances, sparse arrays, arrays with extra keys, shared and cyclic references', () => {
  const shared = { s: 1 };
  const cyc: { [k: string]: unknown } = { a: 1 };
  cyc.self = cyc;
  const sparse = [1, , 3]; // eslint-disable-line no-sparse-arrays
  const extra = Object.assign([1, 2], { tag: 'x' });
  const cases: [string, unknown][] = [
    ['Godot vector (plain object after structuredClone)', { p: new GodotVector2(1, 2) }],
    ['packed array', { pa: new GodotPackedVector2Array([1, 2, 3, 4] as never) }],
    ['Map / Set / Date', { m: new Map([[1, 'a']]), s: new Set([1]), d: new Date(0) }],
    ['shared', { a: shared, b: [shared] }],
    ['cycle', cyc],
    ['sparse array', { a: sparse }],
    ['array with an extra key', { a: extra }],
    ['shared at the top', [shared, shared]],
  ];
  for (const [label, v] of cases) assertSameClone(v, label);
});

test('functions and symbols throw as structuredClone does', () => {
  for (const v of [{ f: () => 1 }, [Symbol('s')], () => 1, Symbol('t')]) {
    assert.throws(() => structuredClone(v));
    assert.throws(() => cloneStructured(v), (e: Error) => e.name === 'DataCloneError');
  }
});

/** cloneForState(v) is cloneValue(structuredClone(v)): values, key order, prototypes and (no) sharing. */
function assertSameStateClone(v: unknown, label: string): void {
  const want = cloneValue(structuredClone(v));
  const got = cloneForState(v);
  assert.deepStrictEqual(got, want, label);
  assert.equal(JSON.stringify(order(got)), JSON.stringify(order(want)), `${label}: key order`);
  assert.deepEqual(sharing(got), sharing(want), `${label}: shared references`);
}

test('cloneForState = cloneValue(structuredClone(v)): plain data, class instances, sparse arrays, shared refs', () => {
  const shared = { s: [1] };
  const nullProto = Object.assign(Object.create(null), { b: 1, a: { c: 2 } });
  const cases: [string, unknown][] = [
    ['nested', { player: 1, ctx: { ids: ['U_1'], t: { d: 6.5 } }, none: [], u: undefined, big: 5n }],
    ['shared ctx (two window entries)', [{ player: 1, ctx: shared }, { player: 2, ctx: shared }]],
    ['Godot vector', { p: new GodotVector2(1, 2), arr: [new GodotVector2(3, 4)] }],
    ['packed array', { pa: new GodotPackedVector2Array([1, 2, 3, 4] as never) }],
    ['Map / Date', { m: new Map([[1, 'a']]), d: new Date(0) }],
    ['sparse / extra keys', { a: [1, , 3], b: Object.assign([1], { tag: 'x' }) }], // eslint-disable-line no-sparse-arrays
    ['null prototype', nullProto],
    ['__proto__ key', JSON.parse('{"__proto__": {"x": 1}, "y": 2}')],
    ['integer-like keys', { b: 1, 2: 'two', a: 3, 1: 'one' }],
  ];
  for (const [label, v] of cases) assertSameStateClone(v, label);
  assert.throws(() => cloneForState({ f: () => 1 }), (e: Error) => e.name === 'DataCloneError');
});

test('random engine-shaped values (seeded): same as structuredClone', () => {
  let seed = 12345;
  const rnd = (): number => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
  const pool: object[] = [];
  const gen = (depth: number): unknown => {
    const r = rnd();
    if (depth > 4 || r < 0.35) {
      const p = rnd();
      if (p < 0.2) return Math.floor(rnd() * 100) - 50;
      if (p < 0.35) return rnd() * 10;
      if (p < 0.5) return `s${Math.floor(rnd() * 20)}`;
      if (p < 0.6) return rnd() < 0.5;
      if (p < 0.65) return null;
      if (p < 0.68) return undefined;
      if (p < 0.7) return BigInt(Math.floor(rnd() * 1e6));
      if (p < 0.72 && pool.length > 0) return pool[Math.floor(rnd() * pool.length)]; // shared
      if (p < 0.74) return new GodotVector2(rnd(), rnd());
      return `U_${Math.floor(rnd() * 9)}`;
    }
    let o: object;
    if (r < 0.6) o = Array.from({ length: Math.floor(rnd() * 5) }, () => gen(depth + 1));
    else {
      const d: { [k: string]: unknown } = {};
      const n = Math.floor(rnd() * 6);
      for (let i = 0; i < n; i++) d[rnd() < 0.2 ? String(Math.floor(rnd() * 5)) : `k${Math.floor(rnd() * 8)}`] = gen(depth + 1);
      o = d;
    }
    if (rnd() < 0.05) pool.push(o);
    return o;
  };
  let fast = 0;
  for (let i = 0; i < 3000; i++) {
    pool.length = 0;
    const v = gen(0);
    assertSameClone(v, `random #${i}`);
    assertSameStateClone(v, `random #${i} (cloneForState)`);
    fast++;
  }
  assert.equal(fast, 3000);
});
