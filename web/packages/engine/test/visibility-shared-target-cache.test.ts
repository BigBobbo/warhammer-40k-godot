// rules/visibility.ts, two per-epoch shares on a tracked state:
//  - the target-side hidden inputs (isModelHidden per target model, detection base / bonus) are
//    kept per (epoch, context, target unit) and shared by every actor's pair scan of that target;
//  - the LoS table key is two halves, one per model (id, px position, base, rotation,
//    elevation), each built once per model per epoch.
// Checked against the uncached path (hiddenModelVisibleTo, checkLineOfSight on an untracked copy
// with a fresh memo) for several actors per target, across writes (positions, hidden flags, a model
// turning), plus a count showing the hidden test runs once per target model per epoch.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyChanges, trackState } from '../src/core/index.ts';
import { checkLineOfSight, checkTargetVisibilityCore, createTargetingMemo, hiddenModelVisibleTo } from '../src/rules/visibility.ts';

type Dict = { [k: string]: any }; // eslint-disable-line @typescript-eslint/no-explicit-any

function lcg(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

const model = (id: string, x: number, y: number): Dict => ({ id, alive: true, base_mm: 32, position: { x, y }, wounds: 1, current_wounds: 1 });

/** The rules' loop on an untracked board, with the uncached hidden test and a fresh LoS memo per pair: in model order, first passing pair within range. */
function reference(b: Dict, actorId: string, rangeIn: number): boolean {
  const { units } = b;
  for (const am of units[actorId].models) {
    if (am.alive === false || (am.position.x === 0 && am.position.y === 0)) continue;
    for (const tm of units.t.models) {
      if (tm.alive === false || (tm.position.x === 0 && tm.position.y === 0)) continue;
      const a1 = { ...units[actorId], models: [am] };
      const t1 = { ...units.t, models: [tm] };
      if (!checkTargetVisibilityCore(a1, t1, rangeIn, true, 'gun', b, { memo: createTargetingMemo() }).visible) continue; // range only
      if (!hiddenModelVisibleTo(tm, units.t, am, b, { memo: createTargetingMemo() })) continue;
      if (checkLineOfSight(am, tm, b, { memo: createTargetingMemo() })) return true;
    }
  }
  return false;
}

const ACTORS = ['a', 'b', 'c'];

function layout(rnd: () => number): Dict {
  const terrain: Dict[] = [];
  for (let k = 0; k < 3; k++) {
    const x = 500 + rnd() * 500;
    const y = 100 + rnd() * 700;
    terrain.push({ id: `area${k}`, type: 'ruins', piece_class: 'area', height_category: rnd() < 0.5 ? 'tall' : 'low', traits: ['dense'], polygon: [{ x, y }, { x: x + 200, y }, { x: x + 200, y: y + 240 }, { x, y: y + 240 }], walls: [] });
  }
  const t = terrain[0].polygon[0];
  const units: Dict = {};
  for (const id of ACTORS) {
    units[id] = { id, owner: 1, models: Array.from({ length: 1 + Math.floor(rnd() * 3) }, (_, i) => model(`${id}${i}`, rnd() * 400, rnd() * 900)), meta: { keywords: ['INFANTRY'] }, flags: {} };
  }
  units.t = {
    id: 't',
    owner: 2,
    models: Array.from({ length: 1 + Math.floor(rnd() * 5) }, (_, i) => ({ ...model(`t${i}`, rnd() < 0.6 ? t.x + 20 + rnd() * 160 : 400 + rnd() * 800, rnd() < 0.6 ? t.y + 20 + rnd() * 200 : rnd() * 900), alive: rnd() > 0.1 })),
    meta: { keywords: rnd() < 0.85 ? ['INFANTRY'] : ['VEHICLE'], abilities: rnd() < 0.2 ? ['Detection Range 9"'] : [] },
    flags: rnd() < 0.15 ? { last_shot_idx: 4 } : {},
  };
  return { meta: { phase: 8, battle_round: 2, active_player: 1 }, board: { terrain_features: terrain }, units };
}

test('shared target-side hidden inputs and per-model LoS key halves: every actor = the uncached loop, across writes', () => {
  const rnd = lcg(4040);
  let n = 0;
  let visible = 0;
  let flips = 0;
  for (let g = 0; g < 120; g++) {
    const b = layout(rnd);
    const tracked = structuredClone(b);
    trackState(tracked);
    const memo = createTargetingMemo(); // one memo for the whole game (as an engine context keeps it)
    for (let q = 0; q < 10; q++) {
      const w = rnd();
      if (w < 0.15) {
        const i = Math.floor(rnd() * tracked.units.t.models.length);
        const value = { x: 400 + rnd() * 800, y: rnd() * 900 };
        applyChanges(tracked, [{ op: 'set', path: `units.t.models.${i}.position`, value }]);
        b.units.t.models[i].position = { ...value };
      } else if (w < 0.25) {
        // Hidden turns on / off: the shared hidden inputs must not outlive the epoch.
        const value = tracked.units.t.flags.shot_recently === true ? false : true;
        applyChanges(tracked, [{ op: 'set', path: 'units.t.flags.shot_recently', value }]);
        b.units.t.flags.shot_recently = value;
        flips++;
      } else if (w < 0.32) {
        const id = ACTORS[Math.floor(rnd() * ACTORS.length)];
        const value = rnd() * 360;
        applyChanges(tracked, [{ op: 'set', path: `units.${id}.models.0.rotation`, value }]);
        b.units[id].models[0].rotation = value;
      }
      const r = [6, 9, 12, 15, 18, 24, 30][Math.floor(rnd() * 7)];
      for (const id of ACTORS) {
        const want = reference(structuredClone(b), id, r);
        assert.equal(checkTargetVisibilityCore(tracked.units[id], tracked.units.t, r, false, 'gun', tracked, { memo }).visible, want, `tracked layout ${g} query ${q} actor ${id} range ${r}`);
        assert.equal(checkTargetVisibilityCore(b.units[id], b.units.t, r, false, 'gun', b, { memo }).visible, want, `untracked layout ${g} query ${q} actor ${id} range ${r}`);
        n++;
        if (want) visible++;
      }
    }
  }
  assert.ok(flips > 50, `${flips} hidden flips`);
  assert.ok(visible > n * 0.1 && visible < n * 0.9, `${visible}/${n} visible`);
});

test('the hidden test runs once per target model per epoch, whichever actor scans first', () => {
  const rnd = lcg(77);
  let checked = 0;
  for (let g = 0; g < 40; g++) {
    const b = layout(rnd);
    b.units.t.meta.keywords = ['INFANTRY'];
    b.units.t.flags = {};
    for (const m of b.units.t.models) m.alive = true;
    trackState(b);
    let reads = 0;
    const kw = b.units.t.meta.keywords;
    Object.defineProperty(b.units.t.meta, 'keywords', { configurable: true, enumerable: true, get: () => (reads++, kw) });
    const memo = createTargetingMemo();
    for (const id of ACTORS) checkTargetVisibilityCore(b.units[id], b.units.t, 72, false, 'gun', b, { memo });
    // isModelHidden reads the target unit's keywords once per call; nothing else on this path does.
    assert.ok(reads <= b.units.t.models.length, `layout ${g}: ${reads} hidden tests for ${b.units.t.models.length} target models and ${ACTORS.length} actors`);
    checked += reads;
    // A write starts a new epoch: the hidden inputs are computed again.
    const before = reads;
    applyChanges(b, [{ op: 'set', path: 'meta.active_player', value: 1 }]);
    checkTargetVisibilityCore(b.units.a, b.units.t, 72, false, 'gun', b, { memo });
    assert.ok(reads > before, `layout ${g}: no hidden test after a write`);
  }
  assert.ok(checked > 40, `${checked} hidden tests`);
});

test('LoS key halves: a pair answers for its own geometry only (ids and positions that would collide if joined naively)', () => {
  const terrain = [{ id: 'wall', type: 'ruins', piece_class: 'area', height_category: 'tall', traits: [], polygon: [{ x: 590, y: 0 }, { x: 610, y: 0 }, { x: 610, y: 500 }, { x: 590, y: 500 }], walls: [] }];
  const st: Dict = {
    meta: { phase: 8, battle_round: 1, active_player: 1 },
    board: { terrain_features: terrain },
    units: {
      a: { id: 'a', owner: 1, models: [model('x', 400, 250), model('x","', 400, 800)], meta: { keywords: [] }, flags: {} },
      t: { id: 't', owner: 2, models: [model('x', 800, 250), model('', 800, 800)], meta: { keywords: [] }, flags: {} },
    },
  };
  trackState(st);
  const memo = createTargetingMemo();
  // Reference: an untracked copy of the state, a fresh memo per pair.
  const fresh = (am: Dict, tm: Dict): boolean => checkLineOfSight(structuredClone(am), structuredClone(tm), structuredClone(st), { memo: createTargetingMemo() });
  const [a0, a1] = st.units.a.models;
  const [t0, t1] = st.units.t.models;
  for (let k = 0; k < 2; k++) {
    for (const [am, tm] of [[a0, t0], [a0, t1], [a1, t0], [a1, t1], [t0, a0], [t1, a1]] as Array<[Dict, Dict]>) {
      assert.equal(checkLineOfSight(am, tm, st, { memo }), fresh(am, tm), `${am.id} -> ${tm.id} pass ${k}`);
    }
  }
  assert.equal(fresh(a0, t0), false, 'the wall blocks the y = 250 line');
  assert.equal(fresh(a1, t1), true, 'the y = 800 line is clear');
  // Moving a model (a new epoch) changes its key half: the old answer is not reused.
  applyChanges(st, [{ op: 'set', path: 'units.a.models.0.position', value: { x: 400, y: 800 } }]);
  assert.equal(checkLineOfSight(st.units.a.models[0], st.units.t.models[1], st, { memo }), true);
  // Same id, same x, only y moved: the pair a0 -> t0 was blocked at y = 250 and is not now.
  const moved = fresh(st.units.a.models[0], st.units.t.models[0]);
  assert.equal(moved, true, 'from y = 800 the line to t0 passes below the wall');
  assert.equal(checkLineOfSight(st.units.a.models[0], st.units.t.models[0], st, { memo }), moved);
  for (const id of ['a', 't']) checkTargetVisibilityCore(st.units.a, st.units[id === 'a' ? 't' : 'a'], 72, false, 'gun', st, { memo });
  applyChanges(st, [{ op: 'set', path: 'units.a.models.0.position', value: { x: 400, y: 250 } }]);
  assert.equal(checkLineOfSight(st.units.a.models[0], st.units.t.models[0], st, { memo }), false);
});
