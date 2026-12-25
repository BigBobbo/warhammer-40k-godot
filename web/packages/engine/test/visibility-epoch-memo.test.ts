// rules/visibility.ts checkTargetVisibilityCore keeps non-Indirect verdicts per tracked
// state and epoch (core/epoch.ts). Checked here: an untracked board is never cached
// (direct writes are always seen); on a tracked state a verdict is reused only until the
// next applied batch (applyChanges / applyStrictOps / applyReverse), a new terrain array
// or a replaced unit dict; range monotonicity answers both ways.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyChanges, applyReverse, bumpStateEpoch, stateEpoch, trackState } from '../src/core/index.ts';
import { checkTargetVisibilityCore, createTargetingMemo } from '../src/rules/visibility.ts';

type Dict = { [k: string]: any }; // eslint-disable-line @typescript-eslint/no-explicit-any

const model = (id: string, x: number, y: number): Dict => ({ id, alive: true, base_mm: 32, position: { x, y }, wounds: 1, current_wounds: 1 });
const board = (tx: number): Dict => ({
  meta: { phase: 8 },
  board: { terrain_features: [] },
  units: {
    a: { id: 'a', owner: 1, models: [model('a1', 100, 100)], meta: { keywords: ['INFANTRY'] }, flags: {} },
    t: { id: 't', owner: 2, models: [model('t1', tx, 100)], meta: { keywords: ['INFANTRY'] }, flags: {} },
  },
});
const deps = () => ({ memo: createTargetingMemo() });
const vis = (b: Dict, rangeIn: number): boolean => checkTargetVisibilityCore(b.units.a, b.units.t, rangeIn, false, 'gun', b, deps()).visible;

test('visibility memo: untracked boards are never cached', () => {
  const b = board(500); // 400 px = 10" apart
  assert.equal(vis(b, 12), true);
  b.units.t.models[0].position.x = 2000; // direct write, no epoch
  assert.equal(vis(b, 12), false);
  b.units.t.models[0].position.x = 500;
  assert.equal(vis(b, 12), true);
});

test('visibility memo: tracked state, invalidated by every applied batch', () => {
  const b = board(500);
  trackState(b);
  assert.equal(vis(b, 12), true);
  assert.equal(vis(b, 24), true, 'longer range: reused');
  assert.equal(vis(b, 6), false);
  assert.equal(vis(b, 3), false, 'shorter range: reused');
  const e = stateEpoch(b);
  const r = applyChanges(b, [{ op: 'set', path: 'units.t.models.0.position.x', value: 2000 }]);
  assert.ok(stateEpoch(b) > e);
  assert.equal(vis(b, 12), false, 'after applyChanges');
  applyReverse(b, r.reverse);
  assert.equal(vis(b, 12), true, 'after applyReverse');
  applyChanges(b, [{ op: 'set', path: 'units.t.models.0.alive', value: false }]);
  assert.equal(vis(b, 12), false, 'dead target');
  applyChanges(b, [{ op: 'set', path: 'units.t.models.0.alive', value: true }]);
  assert.equal(vis(b, 12), true);
  // A replaced unit dict is a new key even without an epoch change.
  b.units.t = { ...b.units.t, models: [model('t1', 2000, 100)] };
  assert.equal(vis(b, 12), false, 'replaced unit dict');
  // A new terrain array is a new key even without an epoch change.
  bumpStateEpoch(b);
  b.units.t = { ...b.units.t, models: [model('t1', 500, 100)] };
  assert.equal(vis(b, 12), true);
  b.board.terrain_features = [{ id: 'wall', type: 'ruins', height_category: 'tall', polygon: [{ x: 280, y: 0 }, { x: 320, y: 0 }, { x: 320, y: 400 }, { x: 280, y: 400 }], walls: [] }];
  const afterTerrain = vis(b, 12);
  const fresh = board(500);
  fresh.board.terrain_features = b.board.terrain_features;
  assert.equal(afterTerrain, vis(fresh, 12), 'new terrain array = uncached answer');
});

function lcg(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

test('visibility memo: tracked state answers = untracked copy (random layouts, terrain, ranges, batches)', () => {
  const rnd = lcg(99);
  let visible = 0;
  let n = 0;
  for (let g = 0; g < 60; g++) {
    const b = board(0);
    const nm = () => 1 + Math.floor(rnd() * 5);
    b.units.a.models = Array.from({ length: nm() }, (_, i) => model(`a${i}`, rnd() * 600, rnd() * 600));
    b.units.t.models = Array.from({ length: nm() }, (_, i) => ({ ...model(`t${i}`, 400 + rnd() * 800, rnd() * 900), alive: rnd() > 0.15 }));
    const pieces = Math.floor(rnd() * 4);
    for (let k = 0; k < pieces; k++) {
      const x = 300 + rnd() * 500;
      const y = rnd() * 700;
      b.board.terrain_features.push({ id: `r${k}`, type: 'ruins', height_category: rnd() < 0.5 ? 'tall' : 'low', traits: rnd() < 0.3 ? ['dense'] : [], polygon: [{ x, y }, { x: x + 120, y }, { x: x + 120, y: y + 160 }, { x, y: y + 160 }], walls: [] });
    }
    trackState(b);
    for (let q = 0; q < 25; q++) {
      if (rnd() < 0.15) {
        const i = Math.floor(rnd() * b.units.t.models.length);
        applyChanges(b, [{ op: 'set', path: `units.t.models.${i}.position.x`, value: 400 + rnd() * 800 }]);
      }
      const r = [3, 6, 8, 12, 18, 24, 36, 48][Math.floor(rnd() * 8)] + (rnd() < 0.2 ? rnd() : 0);
      const want = vis(structuredClone(b), r);
      assert.equal(vis(b, r), want, `layout ${g} query ${q} range ${r}`);
      n++;
      if (want) visible++;
    }
  }
  assert.ok(visible > n * 0.1 && visible < n * 0.9, `${visible}/${n} visible`);
});

test('shared model-pair LoS table: tracked state answers = untracked copy across moves and terrain writes', async () => {
  const { checkLineOfSight } = await import('../src/rules/visibility.ts');
  const rnd = lcg(4242);
  let seen = 0;
  let blocked = 0;
  for (let g = 0; g < 30; g++) {
    const b = board(0);
    b.units.a.models = Array.from({ length: 4 }, (_, i) => ({ ...model(`a${i}`, rnd() * 800, rnd() * 800), rotation: rnd() * 6 }));
    b.units.t.models = Array.from({ length: 4 }, (_, i) => ({ ...model(`t${i}`, rnd() * 800, rnd() * 800), base_type: i % 2 ? 'oval' : 'circular', base_dimensions: { length: 60, width: 35 }, rotation: rnd() * 6 }));
    for (let k = 0; k < 3; k++) {
      const x = 150 + rnd() * 500;
      const y = 150 + rnd() * 500;
      b.board.terrain_features.push({ id: `r${k}`, type: 'ruins', height_category: 'tall', traits: rnd() < 0.5 ? ['dense'] : [], polygon: [{ x, y }, { x: x + 90, y }, { x: x + 90, y: y + 120 }, { x, y: y + 120 }], walls: rnd() < 0.5 ? [{ start: { x, y }, end: { x: x + 90, y } }] : [] });
    }
    trackState(b);
    for (let q = 0; q < 60; q++) {
      const r = rnd();
      if (r < 0.2) {
        const i = Math.floor(rnd() * 4);
        applyChanges(b, [{ op: 'set', path: `units.t.models.${i}.position`, value: { x: rnd() * 800, y: rnd() * 800 } }]);
      } else if (r < 0.27) {
        const i = Math.floor(rnd() * 4);
        applyChanges(b, [{ op: 'set', path: `units.a.models.${i}.rotation`, value: rnd() * 6 }]);
      } else if (r < 0.32) {
        const k = Math.floor(rnd() * 3);
        applyChanges(b, [{ op: 'set', path: `board.terrain_features.${k}.polygon.0.x`, value: 100 + rnd() * 600 }]);
      } else if (r < 0.35) {
        const k = Math.floor(rnd() * 3);
        applyChanges(b, [{ op: 'set', path: `board.terrain_features.${k}.traits`, value: rnd() < 0.5 ? ['dense'] : [] }]);
      }
      const sm = b.units.a.models[Math.floor(rnd() * 4)];
      const tm = b.units.t.models[Math.floor(rnd() * 4)];
      const copy = structuredClone(b);
      const want = checkLineOfSight(copy.units.a.models[b.units.a.models.indexOf(sm)], copy.units.t.models[b.units.t.models.indexOf(tm)], copy, deps());
      assert.equal(checkLineOfSight(sm, tm, b, deps()), want, `layout ${g} query ${q}`);
      seen++;
      if (!want) blocked++;
    }
  }
  assert.ok(blocked > seen * 0.05 && blocked < seen * 0.95, `${blocked}/${seen} blocked`);
});
