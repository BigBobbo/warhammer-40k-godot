// core/diff.ts appliedView(state, changes): the state after `changes` as a new read-only object,
// equal (values, types and key order) to applyChanges(cloneValue(state), changes), sharing every
// container no change writes below with `state`; neither input is modified; an owned() mark is
// left for the live store. Under W40K_OWNED_FREEZE=1 it is the full copy, deep-frozen.
// scratchState(state): a working copy whose applier writes copy on write (same freeze rule).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { appliedView, applyChanges, applyReverse, applyStrictOps, cloneValue, owned, ownedFreezeEnabled, scratchState } from '../src/core/diff.ts';
import { GodotPackedVector2Array, GodotVector2 } from '../src/state/schema.ts';

type Dict = { [k: string]: any };

const state = (): Dict => ({
  meta: { phase: 3, battle_round: 2 },
  units: {
    U_A: { owner: 1, flags: { moved: false }, models: [{ id: 'm1', position: new GodotVector2(10, 20), alive: true }, { id: 'm2', position: null, alive: true }] },
    U_B: { owner: 2, flags: {}, models: [{ id: 'm1', position: new GodotVector2(30, 40), alive: true }] },
  },
  board: { terrain_features: [{ id: 't1', polygon: new GodotPackedVector2Array([new GodotVector2(0, 0), new GodotVector2(1, 1)]) }] },
  phase_state: { shooting: { queue: [1, 2, 3], ctx: { n: 1 } } },
  phase_log: [{ type: 'X' }],
});

const changes = (): unknown[] => [
  { op: 'set', path: 'units.U_A.flags.moved', value: true },
  { op: 'set', path: 'units.U_A.models.1.position', value: new GodotVector2(5, 6) },
  { op: 'set', path: 'units.U_A.flags.new_key', value: { deep: [1, { x: 2 }] } },
  { op: 'set', path: 'units.U_A.flags.new_key.deep.1.x', value: 9 }, // below a value stored in this batch
  { op: 'add', path: 'phase_state.shooting.queue', value: { w: 4 } },
  { op: 'remove', path: 'phase_state.shooting.queue', index: 0 },
  { op: 'remove', path: 'phase_state.shooting.ctx' },
  { op: 'set', path: 'phase_state.charge.fresh.k', value: 1 }, // creates dictionaries on the way
  { op: 'set', path: 'units.U_Z.models.0.x', value: 1 }, // dropped (Godot: push_error)
  { op: 'add', path: 'nope', value: 1 }, // silent miss
  { op: 'set', path: 'phase_log', value: [] },
];

/** Values, Godot types and key order at every level. */
function sameShape(a: unknown, b: unknown, at = ''): void {
  if (a === null || typeof a !== 'object') return assert.equal(a, b, at);
  assert.equal(Object.getPrototypeOf(a), Object.getPrototypeOf(b), `prototype at '${at}'`);
  if (a instanceof GodotPackedVector2Array) return sameShape(a.data, (b as GodotPackedVector2Array).data, `${at}.data`);
  assert.deepEqual(Object.keys(a), Object.keys(b as object), `keys at '${at}'`);
  for (const k of Object.keys(a)) sameShape((a as Dict)[k], (b as Dict)[k], `${at}.${k}`);
}

test('appliedView equals applyChanges on a deep copy (values, types, key order)', () => {
  const full = cloneValue(state());
  applyChanges(full, changes());
  const view = appliedView(state(), changes()) as Dict;
  sameShape(view, full);
  assert.equal(view.units.U_A.flags.new_key.deep[1].x, 9);
  assert.deepEqual(view.phase_state.charge, { fresh: { k: 1 } });
  assert.deepEqual(view.phase_state.shooting.queue, [2, 3, { w: 4 }]);
});

test('appliedView leaves the state and the changes untouched, and shares every unwritten container', () => {
  const s = state();
  const cs = changes();
  const sBefore = cloneValue(s);
  const csBefore = cloneValue(cs);
  const view = appliedView(s, cs) as Dict;
  sameShape(s, sBefore);
  sameShape(cs, csBefore);
  assert.notEqual(view, s);
  // Written below: copied.
  for (const [v, o] of [[view.units, s.units], [view.units.U_A, s.units.U_A], [view.units.U_A.flags, s.units.U_A.flags], [view.units.U_A.models, s.units.U_A.models], [view.phase_state.shooting.queue, s.phase_state.shooting.queue]]) assert.notEqual(v, o);
  // Not written below: shared (the freeze gate's view is the frozen full copy instead).
  const unwritten = [[view.meta, s.meta], [view.board, s.board], [view.units.U_B, s.units.U_B], [view.units.U_A.models[0], s.units.U_A.models[0]]];
  if (ownedFreezeEnabled()) for (const [v, o] of unwritten) assert.ok(v !== o && Object.isFrozen(v) && !Object.isFrozen(o));
  else for (const [v, o] of unwritten) assert.equal(v, o);
  // A stored value is a copy, as applyChanges stores it.
  assert.notEqual(view.units.U_A.flags.new_key, (cs[2] as Dict).value);
});

test('a view of a view: equal to both batches applied on a copy, the first view untouched', () => {
  const s = state();
  const v1 = appliedView(s, [{ op: 'set', path: 'units.U_B.flags.a', value: 1 }]);
  const v1Before = cloneValue(v1);
  const v2: Dict = appliedView(v1, [{ op: 'set', path: 'units.U_B.flags.b', value: 2 }, { op: 'set', path: 'meta.phase', value: 4 }]);
  sameShape(v1, v1Before);
  const full = cloneValue(s);
  applyChanges(full, [{ op: 'set', path: 'units.U_B.flags.a', value: 1 }, { op: 'set', path: 'units.U_B.flags.b', value: 2 }, { op: 'set', path: 'meta.phase', value: 4 }]);
  sameShape(v2, full);
  if (ownedFreezeEnabled()) assert.ok(Object.isFrozen(v2.units.U_A) && !Object.isFrozen(s.units.U_A));
  else assert.equal(v2.units.U_A, s.units.U_A);
});

test("appliedView leaves an owned() mark for the live store (the view stores a copy)", () => {
  const v = owned({ k: [1, 2] });
  const view = appliedView(state(), [{ op: 'set', path: 'meta.extra', value: v }]) as Dict;
  assert.notEqual(view.meta.extra, v);
  const live = state();
  applyChanges(live, [{ op: 'set', path: 'meta.extra', value: v }]);
  assert.equal(live.meta.extra, v, 'the live store takes the owned value uncopied');
});

test('W40K_OWNED_FREEZE=1: the view is the full copy, deep-frozen (a writer throws); the state is not frozen', () => {
  const here = fileURLToPath(new URL('../src/core/diff.ts', import.meta.url));
  const script = `
    import { appliedView, ownedFreezeEnabled } from ${JSON.stringify(here)};
    const s = { meta: { phase: 1 }, units: { U: { flags: { a: 1 } }, V: { flags: {} } } };
    const view = appliedView(s, [{ op: 'set', path: 'units.U.flags.a', value: 2 }]);
    let threw = '';
    try { view.units.V.flags.x = 1; } catch (e) { threw = e.constructor.name; }
    s.units.V.flags.y = 1;
    console.log(JSON.stringify({ on: ownedFreezeEnabled(), threw, shared: view.units.V === s.units.V, a: view.units.U.flags.a, stateA: s.units.U.flags.a, stateFrozen: Object.isFrozen(s.units.V.flags) }));
  `;
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', script], { env: { ...process.env, W40K_OWNED_FREEZE: '1' }, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  const out = JSON.parse(r.stdout.trim().split('\n').at(-1)!);
  assert.equal(out.on, true);
  assert.equal(out.threw, 'TypeError', 'a write into the view throws');
  assert.equal(out.shared, false, 'the full copy');
  assert.equal(out.a, 2);
  assert.equal(out.stateA, 1);
  assert.equal(out.stateFrozen, false);
});

// ---- scratchState: applier writes copy on write, the live state is never reached

test('scratchState: applyChanges / applyStrictOps / applyReverse on it equal the same on a deep copy; the state is untouched', () => {
  const s = state();
  const sBefore = cloneValue(s);
  const full = cloneValue(state());
  const scratch: Dict = scratchState(s);
  const strict = [{ op: 'put', segs: ['units', 'U_B', 'flags', 'x'], value: { y: [1] } }, { op: 'unset', segs: ['meta', 'battle_round'] }] as const;
  for (const target of [full, scratch]) {
    const r1 = applyChanges(target, changes());
    const r2 = applyStrictOps(target, strict as never);
    applyChanges(target, [{ op: 'set', path: 'units.U_B.flags.x.y.0', value: 7 }]);
    applyReverse(target, r2);
    applyChanges(target, [{ op: 'add', path: 'units.U_B.models', value: { id: 'm9' } }]);
    applyReverse(target, r1.reverse);
  }
  sameShape(scratch, full);
  sameShape(s, sBefore);
  if (!ownedFreezeEnabled()) {
    assert.equal(scratch.board, s.board, 'unwritten: shared');
    assert.notEqual(scratch.units.U_B, s.units.U_B, 'written below: copied');
  }
});

test('scratchState: reads see its own writes; another scratch of the same state does not', () => {
  const s = state();
  const a: Dict = scratchState(s);
  const b: Dict = scratchState(s);
  applyChanges(a, [{ op: 'set', path: 'units.U_A.models.0.alive', value: false }]);
  assert.equal(a.units.U_A.models[0].alive, false);
  assert.equal(b.units.U_A.models[0].alive, true);
  assert.equal(s.units.U_A.models[0].alive, true);
});

test('W40K_OWNED_FREEZE=1: a scratchState is a frozen full copy: applier writes copy on write, a direct write throws', () => {
  const here = fileURLToPath(new URL('../src/core/diff.ts', import.meta.url));
  const script = `
    import { applyChanges, scratchState } from ${JSON.stringify(here)};
    const s = { units: { U: { flags: { a: 1 }, models: [{ alive: true }] } } };
    const sc = scratchState(s);
    applyChanges(sc, [{ op: 'set', path: 'units.U.models.0.alive', value: false }]);
    let threw = '';
    try { sc.units.U.flags.a = 2; } catch (e) { threw = e.constructor.name; }
    s.units.U.flags.b = 1;
    console.log(JSON.stringify({ threw, alive: sc.units.U.models[0].alive, liveAlive: s.units.U.models[0].alive, shared: sc.units.U.flags === s.units.U.flags }));
  `;
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', script], { env: { ...process.env, W40K_OWNED_FREEZE: '1' }, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  const out = JSON.parse(r.stdout.trim().split('\n').at(-1)!);
  assert.equal(out.threw, 'TypeError', 'a direct write into the scratch throws');
  assert.equal(out.alive, false, 'the applier write lands on the scratch');
  assert.equal(out.liveAlive, true, 'the live state is untouched');
  assert.equal(out.shared, false, 'the full copy');
});
