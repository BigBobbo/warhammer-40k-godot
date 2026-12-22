// The driver's snapshot modes (src/driver/snapshot.ts). 'view' (default) hands
// deciders the live state instead of Godot's deep copy; it is equivalent as long
// as no AI code writes into a snapshot and none reads one after the state
// changed. 'check' proves that on a run: the AI-driven replays in
// test/ai-replay.test.ts run in 'check' mode (and, on the full-phase scratch
// merge, all 18 recorded games complete hash-exact in 'check' mode).
import { test } from 'node:test';
import assert from 'node:assert/strict';
/* eslint-disable @typescript-eslint/no-explicit-any -- the guard view is navigated as untyped JSON */
import { guardedView, patchStructuredCloneForGuards, SnapshotViolation, unwrap } from '../src/driver/snapshot.ts';

const state = () => ({ meta: { phase: 7 }, units: { U: { models: [{ id: 'm1', position: { x: 1, y: 2 } }], flags: {} } } });

test('guard view: reads pass through while the epoch holds', () => {
  const s = state();
  const v = guardedView(s, () => 0, 0) as any;
  assert.equal(v.meta.phase, 7);
  assert.equal(v.units.U.models[0].position.x, 1);
  assert.deepEqual(Object.keys(v.units), ['U']);
  assert.ok(Object.hasOwn(v.units.U, 'flags'));
  assert.equal(JSON.stringify(v), JSON.stringify(s));
});

test('guard view: any write / delete / in-place sort throws', () => {
  const v = guardedView(state(), () => 0, 0) as any;
  assert.throws(() => { v.meta.phase = 8; }, SnapshotViolation);
  assert.throws(() => { delete v.units.U.flags; }, SnapshotViolation);
  assert.throws(() => { v.units.U.models.push({}); }, SnapshotViolation);
  const two = guardedView({ ids: ['b', 'a'] }, () => 0, 0) as any;
  assert.throws(() => { two.ids.sort(); }, SnapshotViolation);
});

test('guard view: a read after the state epoch moved is stale -> throws', () => {
  let epoch = 0;
  const v = guardedView(state(), () => epoch, 0) as any;
  const unit = v.units.U;
  epoch = 1;
  assert.throws(() => unit.models, SnapshotViolation);
  assert.throws(() => Object.keys(v), SnapshotViolation);
});

test('guard view: structuredClone / unwrap see the raw values', () => {
  patchStructuredCloneForGuards();
  const s = state();
  const v = guardedView(s, () => 0, 0) as any;
  const c = structuredClone(v.units.U) as any;
  assert.deepEqual(c, s.units.U);
  c.models[0].position.x = 99;
  assert.equal(s.units.U.models[0].position.x, 1);
  assert.deepEqual(unwrap({ a: v.meta, b: [v.units.U.flags] }), { a: { phase: 7 }, b: [{}] });
});

test('write check: assertNoWrites names the first changed path; firstDiff is exact', async () => {
  const { assertNoWrites, firstDiff, LiveStateWrite } = await import('../src/driver/snapshot.ts');
  const s: any = { units: { U: { flags: {}, models: [{ id: 'm1' }] } } };
  assert.equal(assertNoWrites(s, 'read', () => s.units.U.models.length), 1);
  assert.throws(() => assertNoWrites(s, 'decide', () => { s.units.U._loadout_version = 3; }), (e: unknown) => e instanceof LiveStateWrite && /decide wrote the live state — state\.units\.U\._loadout_version: added 3/.test((e as Error).message));
  assert.equal(firstDiff({ a: [1, { b: 2 }] }, { a: [1, { b: 2 }] }), '');
  assert.match(firstDiff({ a: [1, { b: 2 }] }, { a: [1, { b: 3 }] }), /^state\.a\.1\.b: 2 -> 3/);
});
