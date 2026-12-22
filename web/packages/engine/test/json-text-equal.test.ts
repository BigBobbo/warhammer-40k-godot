// core/json-text-equal.ts against the definition it replaces: JSON.stringify(a) === JSON.stringify(b).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { jsonTextEqual } from '../src/core/json-text-equal.ts';

let seed = 12345;
const rnd = (): number => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
const LEAVES: unknown[] = [0, -0, 1, 1.5, NaN, Infinity, -Infinity, '0', '', 'a', null, undefined, true, false, () => 1, Symbol('s')];
const KEYS = ['a', 'b', '1', '0', 'z'];

function gen(depth: number): unknown {
  const t = rnd();
  if (depth > 3 || t < 0.45) return LEAVES[Math.floor(rnd() * LEAVES.length)];
  if (t < 0.7) {
    const n = Math.floor(rnd() * 4);
    const a: unknown[] = [];
    for (let i = 0; i < n; i++) a.push(gen(depth + 1));
    if (rnd() < 0.1) a.length = n + 1; // a hole
    return a;
  }
  const o: { [k: string]: unknown } = {};
  const n = Math.floor(rnd() * 4);
  for (let i = 0; i < n; i++) o[KEYS[Math.floor(rnd() * KEYS.length)]] = gen(depth + 1);
  return o;
}

const ref = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

test('jsonTextEqual == (JSON.stringify(a) === JSON.stringify(b)) on 200,000 random plain values', () => {
  let equal = 0;
  for (let i = 0; i < 200_000; i++) {
    const a = gen(0);
    let b: unknown;
    try {
      b = rnd() < 0.5 ? structuredClone(a) : gen(0);
    } catch {
      b = gen(0); // functions / symbols cannot be cloned
    }
    const want = ref(a, b);
    if (want) equal++;
    assert.equal(jsonTextEqual(a, b), want, `${JSON.stringify(a)} vs ${JSON.stringify(b)}`);
  }
  assert.ok(equal > 50_000, `too few equal pairs to be a test (${equal})`);
});

test('jsonTextEqual: key order, holes, -0, non-finite, dropped values, toJSON / Date / class fallbacks', () => {
  class P { x = 1; }
  const cases: Array<[unknown, unknown]> = [
    [{ a: 1, b: 2 }, { b: 2, a: 1 }], [{ a: 1, b: 2 }, { a: 1, b: 2 }], [[undefined], [null]], [{ x: undefined }, {}],
    [-0, 0], [NaN, null], [[Infinity], [null]], [undefined, undefined], [undefined, null], [() => 1, undefined],
    [new Date(0), new Date(0)], [new Date(0), '1970-01-01T00:00:00.000Z'], [{ toJSON: () => 1 }, 1], [new P(), { x: 1 }],
    [Object.create(null), {}], [{ 1: 'a', 0: 'b' }, { 0: 'b', 1: 'a' }], ['1', 1], [[1, [2, { a: [3] }]], [1, [2, { a: [3] }]]],
  ];
  for (const [a, b] of cases) assert.equal(jsonTextEqual(a, b), ref(a, b), `${String(JSON.stringify(a))} vs ${String(JSON.stringify(b))}`);
});
