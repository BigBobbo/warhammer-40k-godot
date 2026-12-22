// missions/json-equal.ts: jsonEqual(a, b) === (JSON.stringify(a) === JSON.stringify(b)),
// on the JSON edge cases (key order, absent values, holes, non-finite numbers, -0, exotic
// values that go through toJSON) and on random nested values (seeded, mutated copies).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { jsonEqual } from '../src/missions/json-equal.ts';
import { GodotVector2 } from '../src/state/schema.ts';

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

function check(a: unknown, b: unknown): void {
  assert.equal(jsonEqual(a, b), same(a, b), `${String(JSON.stringify(a))} vs ${String(JSON.stringify(b))}`);
  assert.equal(jsonEqual(b, a), same(b, a));
}

test('jsonEqual: JSON edge cases', () => {
  const fn = (): void => {};
  const sym = Symbol('s');
  const holes = [1, , 3]; // eslint-disable-line no-sparse-arrays
  const cases: [unknown, unknown][] = [
    [undefined, undefined], [undefined, fn], [undefined, sym], [undefined, null], [null, null], [null, NaN], [NaN, Infinity], [-0, 0], [0, '0'], ['null', null], [true, 'true'], [1, 1.0], [1, 2],
    [{}, []], [{}, {}], [[], []], [{ a: 1, b: 2 }, { b: 2, a: 1 }], [{ a: 1, b: 2 }, { a: 1, b: 2 }],
    [{ a: undefined, b: 1 }, { b: 1 }], [{ a: fn, b: 1 }, { b: 1, c: sym }], [{ a: 1 }, { a: 1, b: undefined }], [{ a: null }, {}],
    [[undefined], [null]], [[fn], [null]], [[sym], [null]], [holes, [1, null, 3]], [[NaN], [null]], [[1, 2], [1, 2, 3]], [[1, [2, [3]]], [1, [2, [3]]]], [[1, [2, [3]]], [1, [2, [4]]]],
    [{ 1: 'a', b: 2 }, { b: 2, 1: 'a' }], [{ x: { y: { z: [1, { w: NaN }] } } }, { x: { y: { z: [1, { w: null }] } } }],
    [Object.assign(Object.create(null), { a: 1 }), { a: 1 }],
    [new GodotVector2(1, 2), new GodotVector2(1, 2)], [new GodotVector2(1, 2), new GodotVector2(1, 3)], [{ v: new GodotVector2(1, 2) }, { v: { x: 1, y: 2 } }],
    [new Date(0), new Date(0).toISOString()], [{ toJSON: () => 5 }, 5], [{ toJSON: () => undefined }, undefined], [new Map([[1, 2]]), {}], [new Number(3), 3],
  ];
  for (const [a, b] of cases) check(a, b);
  assert.throws(() => jsonEqual(1n, 1n), TypeError, 'a bigint throws as JSON.stringify does');
});

test('jsonEqual: random values and one-step mutations (seeded)', () => {
  let seed = 20261222;
  const rnd = (): number => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 2 ** 32;
  };
  const pick = <T>(xs: T[]): T => xs[Math.floor(rnd() * xs.length)];
  const leaf = (): unknown => pick<unknown>([0, -0, 1, 2.5, NaN, Infinity, 'a', 'b', '', true, false, null, undefined]);
  const gen = (depth: number): unknown => {
    const r = rnd();
    if (depth <= 0 || r < 0.4) return leaf();
    if (r < 0.7) return Array.from({ length: Math.floor(rnd() * 4) }, () => gen(depth - 1));
    const o: { [k: string]: unknown } = {};
    for (let i = Math.floor(rnd() * 4); i > 0; i--) o[pick(['a', 'b', 'c', '1', '2', 'player_state'])] = gen(depth - 1);
    return o;
  };
  const mutate = (v: unknown, depth: number): unknown => {
    if (v === null || typeof v !== 'object' || depth <= 0 || rnd() < 0.3) return rnd() < 0.5 ? leaf() : gen(2);
    if (Array.isArray(v)) {
      const c = [...v];
      if (c.length > 0 && rnd() < 0.7) c[Math.floor(rnd() * c.length)] = mutate(c[Math.floor(rnd() * c.length)], depth - 1);
      else c.push(leaf());
      return c;
    }
    const keys = Object.keys(v);
    const o: { [k: string]: unknown } = {};
    if (rnd() < 0.2) for (const k of [...keys].reverse()) o[k] = (v as { [k: string]: unknown })[k];
    else Object.assign(o, v);
    if (keys.length > 0 && rnd() < 0.7) {
      const k = pick(keys);
      o[k] = mutate(o[k], depth - 1);
    } else o[pick(['a', 'z'])] = leaf();
    return o;
  };
  let equal = 0;
  for (let i = 0; i < 4000; i++) {
    const a = gen(4);
    const b = rnd() < 0.3 ? structuredClone(a) : mutate(a, 4);
    if (same(a, b)) equal++;
    check(a, b);
  }
  assert.ok(equal > 1000 && equal < 3000, `both outcomes exercised (${equal} equal of 4000)`);
});
