// codex/common.ts in-place emulation (perf, Z5): jsonEqual must answer exactly
// JSON.stringify(a) === JSON.stringify(b), and inPlaceDiffs / diffValues must
// emit exactly the changes of the previous string-comparing walk (kept here as
// the reference), on edge values and on random mutations of recorded states.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { diffValues, inPlaceDiffs, jsonEqual } from '../src/codex/common.ts';
import { cloneValue } from '../src/core/diff.ts';
import type { Change } from '../src/core/diff.ts';
import { readFixture } from './support/stratagem-goldens.ts';

type Obj = { [k: string]: any };
const isDict = (v: unknown): v is Obj => v !== null && typeof v === 'object' && !Array.isArray(v);
const has = (o: Obj, k: string): boolean => Object.prototype.hasOwnProperty.call(o, k);

/** The previous diffValues (JSON.stringify comparison at the leaves). */
function refDiffValues(before: unknown, after: unknown, path: string, out: Change[]): void {
  if (isDict(before) && isDict(after)) {
    for (const k of Object.keys(before)) if (!has(after, k)) out.push({ op: 'remove', path: `${path}.${k}` } as Change);
    for (const k of Object.keys(after)) {
      if (!has(before, k)) out.push({ op: 'set', path: `${path}.${k}`, value: cloneValue(after[k]) } as Change);
      else refDiffValues(before[k], after[k], `${path}.${k}`, out);
    }
    return;
  }
  if (JSON.stringify(before) !== JSON.stringify(after)) out.push({ op: 'set', path, value: cloneValue(after) } as Change);
}

function refInPlaceDiffs(state: Obj, mutate: (work: Obj) => void): Change[] {
  const before = state.units ?? {};
  const work: Obj = { ...state, units: cloneValue(before) };
  mutate(work);
  const out: Change[] = [];
  for (const uid of Object.keys(before)) if (!has(work.units, uid)) out.push({ op: 'remove', path: `units.${uid}` } as Change);
  for (const uid of Object.keys(work.units)) {
    if (!has(before, uid)) out.push({ op: 'set', path: `units.${uid}`, value: cloneValue(work.units[uid]) } as Change);
    else refDiffValues(before[uid], work.units[uid], `units.${uid}`, out);
  }
  return out;
}

const EDGE: unknown[] = [
  0, -0, 1, 1.5, NaN, Infinity, -Infinity, '', '0', 'a', true, false, null, undefined,
  [], [undefined], [null], [NaN], [() => 1], [1, 2], [2, 1], {}, { a: undefined }, { a: 1 }, { a: 1, b: 2 }, { b: 2, a: 1 },
  { a: [1, { b: null }] }, { a: [1, { b: undefined }] }, { a: [1, {}] }, { '1': 1, a: 2 }, { a: 2, '1': 1 },
  { toJSON: () => 1 }, new Map(), new Set([1]), Object.create(null),
];

test('jsonEqual = JSON.stringify equality on edge values (every pair)', () => {
  for (const a of EDGE) for (const b of EDGE) {
    assert.equal(jsonEqual(a, b), JSON.stringify(a) === JSON.stringify(b), `${String(JSON.stringify(a))} vs ${String(JSON.stringify(b))}`);
  }
});

/** Deterministic PRNG (mulberry32). */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A random in-place edit somewhere under `root` (set, delete, add, array tweak, no-op rewrite). */
function mutateRandom(root: Obj, r: () => number): void {
  let cur: any = root;
  for (let depth = 0; depth < 6; depth++) {
    const keys = Array.isArray(cur) ? cur.map((_: unknown, i: number) => i) : Object.keys(cur);
    if (keys.length === 0) break;
    const k = keys[Math.floor(r() * keys.length)];
    const v = cur[k];
    const roll = r();
    if (v !== null && typeof v === 'object' && roll < 0.6) {
      cur = v;
      continue;
    }
    const pick = Math.floor(r() * 7);
    if (pick === 0) cur[k] = cloneValue(v); // rewrite, same value
    else if (pick === 1 && !Array.isArray(cur)) delete cur[k];
    else if (pick === 2 && !Array.isArray(cur)) cur[`k${Math.floor(r() * 5)}`] = Math.floor(r() * 3);
    else if (pick === 3) cur[k] = typeof v === 'number' ? v + 1 : 1;
    else if (pick === 4 && Array.isArray(v)) v.push(0);
    else if (pick === 5) cur[k] = undefined;
    else cur[k] = { x: Math.floor(r() * 2) };
    return;
  }
}

test('inPlaceDiffs = the previous string-comparing walk (random in-place edits of recorded states)', () => {
  const b = readFixture(new URL('./fixtures/replay-astartes/' + 'g25_mvw_take_and_hold_vs_purge_the_foe_3_4025.json.gz', import.meta.url));
  const keys = Object.keys(b.snapshots).sort((x, y) => Number(x) - Number(y));
  const r = rng(4025);
  let compared = 0;
  let nonEmpty = 0;
  for (const k of keys.filter((_, i) => i % 7 === 0)) {
    const state = cloneValue(b.snapshots[k]) as Obj;
    for (let i = 0; i < 25; i++) {
      const seed = Math.floor(r() * 2 ** 31);
      const edits = 1 + Math.floor(r() * 3);
      const mutate = (work: Obj): void => {
        const rr = rng(seed);
        for (let e = 0; e < edits; e++) mutateRandom(work.units, rr);
      };
      const got = inPlaceDiffs(state, mutate);
      const want = refInPlaceDiffs(state, mutate);
      assert.deepEqual(got, want, `snapshot ${k}, edit seed ${seed}`);
      compared += 1;
      if (want.length > 0) nonEmpty += 1;
    }
  }
  // diffValues directly, on whole-state pairs.
  const a = cloneValue(b.snapshots[keys[10]]) as Obj;
  const c = cloneValue(b.snapshots[keys[keys.length - 1]]) as Obj;
  const got: Change[] = [];
  const want: Change[] = [];
  diffValues(a, c, 'state', got);
  refDiffValues(a, c, 'state', want);
  assert.deepEqual(got, want, 'diffValues on two snapshots');
  assert.ok(compared > 100 && nonEmpty > 50, `${compared} edits, ${nonEmpty} with changes`);
});
