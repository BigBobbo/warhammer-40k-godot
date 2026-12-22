// codex/common.ts jsonEqual (the in-place hooks' diffValues leaf test) is the
// JSON-text comparison it replaces, `JSON.stringify(a) === JSON.stringify(b)`:
// edge values pairwise, then a seeded fuzz of nested JSON-ish values (with
// undefined, -0, NaN, key order) against the text comparison. Also the memoized
// detachment keys (data/army) against a fresh computation after in-place edits.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { jsonEqual } from '../src/codex/common.ts';
import { namesFromFaction, playerDetachmentKeys } from '../src/data/army/army-detachments.ts';
import { detKey } from '../src/data/army/godot.ts';

const text = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

test('jsonEqual is the JSON-text comparison (edge values, pairwise)', () => {
  const vals: unknown[] = [0, -0, 1, 1.5, NaN, Infinity, -Infinity, null, undefined, '', '1', true, false, [], [undefined], [null], [1, 2], [2, 1], {}, { a: 1 }, { a: 1, b: 2 }, { b: 2, a: 1 }, { a: undefined }, { a: 1, c: undefined }, { a: [1, { b: null }] }, { a: [1, { b: undefined }] }, [NaN], [Infinity], [null, null], { x: { y: [1, 'a'] } }, new Date(0), Object.create(null), { a: () => 1 }];
  for (let i = 0; i < vals.length; i++) for (let j = 0; j < vals.length; j++) assert.equal(jsonEqual(vals[i], vals[j]), text(vals[i], vals[j]), `value #${i} vs #${j}`);
});

test('jsonEqual is the JSON-text comparison (seeded fuzz)', () => {
  let seed = 12345;
  const rand = (): number => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return seed / 0x80000000;
  };
  const leaf = [0, 1, -0, NaN, null, 'a', 'b', true, undefined, 2.5];
  const gen = (d: number): unknown => {
    const r = rand();
    if (d > 3 || r < 0.3) return leaf[Math.floor(rand() * leaf.length)];
    if (r < 0.6) return Array.from({ length: Math.floor(rand() * 3) }, () => gen(d + 1));
    const o: Record<string, unknown> = {};
    const keys = ['a', 'b', 'c'];
    for (let i = keys.length - 1; i > 0; i--) {
      const j = Math.floor(rand() * (i + 1));
      [keys[i], keys[j]] = [keys[j], keys[i]];
    }
    for (const k of keys.slice(0, Math.floor(rand() * 3))) o[k] = gen(d + 1);
    return o;
  };
  let equal = 0;
  for (let i = 0; i < 50000; i++) {
    const a = gen(0);
    const b = rand() < 0.5 ? gen(0) : JSON.parse(JSON.stringify(a ?? null));
    assert.equal(jsonEqual(a, b), text(a, b), `${JSON.stringify(a)} vs ${JSON.stringify(b)}`);
    if (text(a, b)) equal += 1;
  }
  assert.ok(equal > 1000, 'both outcomes exercised');
});

test('memoized detachment keys follow in-place edits of state.factions', () => {
  const factions: Record<string, any> = { '1': { detachment: 'Green Tide', detachments: ['Green Tide', 'Bully Boyz'] }, '2': { detachment: '' } };
  const fresh = (p: number): string[] => namesFromFaction(factions[String(p)] ?? {}).map((n) => detKey(n));
  assert.deepEqual(playerDetachmentKeys(1, factions), fresh(1));
  factions['1'].detachments.push('Da Big Hunt');
  assert.deepEqual(playerDetachmentKeys(1, factions), fresh(1));
  factions['1'].detachment = 'Bully Boyz';
  assert.deepEqual(playerDetachmentKeys(1, factions), fresh(1));
  const k = playerDetachmentKeys(1, factions);
  k.push('mutated by a caller');
  assert.deepEqual(playerDetachmentKeys(1, factions), fresh(1), 'callers get their own array');
  assert.deepEqual(playerDetachmentKeys(2, factions), []);
  assert.equal(detKey('  Da \u2019Big\u2018 Hunt '), "da 'big' hunt");
});
