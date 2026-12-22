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

// The pre-perf inPlaceDiffs (deep copy of every unit), kept as the reference.
import { cloneValue } from '../src/core/diff.ts';
import { diffValues, inPlaceDiffs } from '../src/codex/common.ts';
import type { Change } from '../src/core/diff.ts';
function eagerInPlaceDiffs(state: Record<string, any>, mutate: (work: Record<string, any>) => void): Change[] {
  const before = state.units ?? {};
  const work: Record<string, any> = { ...state, units: cloneValue(before) };
  mutate(work);
  const out: Change[] = [];
  const own = (o: object, k: string): boolean => Object.prototype.hasOwnProperty.call(o, k);
  for (const uid of Object.keys(before)) if (!own(work.units, uid)) out.push({ op: 'remove', path: `units.${uid}` } as Change);
  for (const uid of Object.keys(work.units)) {
    if (!own(before, uid)) out.push({ op: 'set', path: `units.${uid}`, value: cloneValue(work.units[uid]) } as Change);
    else diffValues(before[uid], work.units[uid], `units.${uid}`, out);
  }
  return out;
}

test('inPlaceDiffs (copy on access) gives the eager deep-copy diffs (seeded random hooks)', () => {
  let seed = 777;
  const rand = (n: number): number => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return seed % n;
  };
  for (let round = 0; round < 6000; round++) {
    const units: Record<string, any> = {};
    for (let i = 0; i < 6; i++) units[`U${i}`] = { owner: 1 + (i % 2), flags: { a: i, keep: [i, { x: i }] }, models: [{ alive: true, current_wounds: 2 }, { alive: i % 3 !== 0 }] };
    const state = { meta: { phase: 8 }, units };
    const snapshot = JSON.stringify(state);
    const ops: number[] = Array.from({ length: 1 + rand(6) }, () => rand(16));
    const pick = Array.from({ length: ops.length }, () => `U${rand(7)}`);
    const hook = (w: Record<string, any>): void => {
      ops.forEach((op, i) => {
        const uid = pick[i];
        const u = w.units[uid];
        switch (op) {
          case 0: if (u) u.flags.a = 99; break;
          case 1: if (u) delete u.flags.keep; break;
          case 2: if (u?.models) u.models[0].alive = false; break;
          case 3: delete w.units[uid]; break;
          case 4: w.units[uid] = { owner: 3, flags: {} }; break;
          case 5: for (const k of Object.keys(w.units)) if (w.units[k].owner === 2) w.units[k].flags.seen = true; break;
          case 6: void Object.values(w.units).length; break;
          case 7: if (u) u.flags = { ...u.flags }; break;
          case 8: if (u) u.flags.keep = [1, { x: 1 }]; break;
          case 9: if (u?.flags?.keep) u.flags.keep.push({ y: 2 }); break;
          case 10: if (u?.flags?.keep?.[1]) u.flags.keep[1].x = 42; break;
          case 11: if (u && w.units.U0) u.flags.alias = w.units.U0.flags; break;
          case 12: if (u?.models) u.models.splice(0, 1); break;
          case 13: if (u) w.units[`${uid}_c`] = cloneValue(u); break;
          case 14: if (u) { const f = u.flags; u.flags = {}; f.after = 1; } break;
          default: if (u?.models) u.models.sort((a: any, b: any) => (a.alive === b.alive ? 0 : a.alive ? 1 : -1)); break;
        }
      });
    };
    const lazy = inPlaceDiffs(JSON.parse(snapshot), hook);
    const eager = eagerInPlaceDiffs(JSON.parse(snapshot), hook);
    assert.deepEqual(lazy, eager, `round ${round}: ops ${ops.join(',')} on ${pick.join(',')}`);
    // The input state is never written.
    const st = JSON.parse(snapshot);
    inPlaceDiffs(st, hook);
    assert.equal(JSON.stringify(st), snapshot, `round ${round}: input untouched`);
  }
});
