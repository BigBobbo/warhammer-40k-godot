// Diff applier parity (src/core/diff.ts) against Godot's GameState.apply_state_changes.
//
// Oracles:
//   test/fixtures/godot-diff-goldens-asym-1001.json.gz   a full seeded AI-vs-AI game: every batch Godot
//       applied, per step (action / phase change), with the state hash after it.
//       Written by 40k/tools/parity/export_diff_goldens.gd (command in its header; the
//       fixture is that output, untrimmed, `gzip -9 -n`).
//   test/fixtures/godot-diff-semantics.json   crafted edge cases run through the real applier
//       (40k/tools/parity/export_diff_semantics.gd, cases in test/support/diff-semantics-cases.ts).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { applyChanges, applyReverse, applyStateChanges, cloneValue } from '../src/core/diff.ts';
import type { ReverseOp, Segment } from '../src/core/diff.ts';
import { isDict } from '../src/core/paths.ts';
import { godotStateHash, godotValueHash, restoreComplexTypes } from '../src/state/serializer.ts';
import { GodotPackedVector2Array, GodotVector2, GodotVector3 } from '../src/state/schema.ts';
import { buildDiffCases } from './support/diff-semantics-cases.ts';

type Obj = { [key: string]: any };

const fixture = (name: string): URL => new URL(`./fixtures/${name}`, import.meta.url);
const D = JSON.parse(gunzipSync(readFileSync(fixture('godot-diff-goldens-asym-1001.json.gz'))).toString('utf8')) as Obj;
const SEM = JSON.parse(readFileSync(fixture('godot-diff-semantics.json'), 'utf8')) as Obj;

const restore = <T>(v: T): T => restoreComplexTypes(v) as T;

/** Deep compare with value kinds and dictionary KEY ORDER; numbers by value (Godot JSON parses every number as a float). */
function sameState(a: unknown, b: unknown, path: string, out: string[]): void {
  const kind = (v: unknown): string =>
    v === null || v === undefined
      ? 'nil'
      : v instanceof GodotVector2
        ? 'Vector2'
        : v instanceof GodotVector3
          ? 'Vector3'
          : v instanceof GodotPackedVector2Array
            ? 'PackedVector2Array'
            : Array.isArray(v)
              ? 'Array'
              : isDict(v)
                ? 'Dictionary'
                : typeof v;
  const ka = kind(a);
  const kb = kind(b);
  if (ka !== kb) return void out.push(`${path}: ${ka} vs ${kb}`);
  if (a instanceof GodotVector2 || a instanceof GodotVector3) {
    if (JSON.stringify(a) !== JSON.stringify(b)) out.push(`${path}: ${JSON.stringify(a)} vs ${JSON.stringify(b)}`);
    return;
  }
  if (a instanceof GodotPackedVector2Array) return sameState(a.data, (b as GodotPackedVector2Array).data, `${path}.data`, out);
  if (Array.isArray(a)) {
    const bb = b as unknown[];
    if (a.length !== bb.length) return void out.push(`${path}: length ${a.length} vs ${bb.length}`);
    a.forEach((x, i) => sameState(x, bb[i], `${path}.${i}`, out));
    return;
  }
  if (isDict(a)) {
    const bb = b as Obj;
    const ak = Object.keys(a).join(',');
    const bk = Object.keys(bb).join(',');
    if (ak !== bk) return void out.push(`${path}: keys [${ak}] vs [${bk}]`);
    for (const k of Object.keys(a)) sameState(a[k], bb[k], `${path}.${k}`, out);
    return;
  }
  if (a !== b) out.push(`${path}: ${JSON.stringify(a)} vs ${JSON.stringify(b)}`);
}

function assertSame(a: unknown, b: unknown, msg: string): void {
  const out: string[] = [];
  sameState(a, b, '$', out);
  assert.deepEqual(out, [], msg);
}

// ------------------------------------------------------------------ semantics table

/** Push_errors Godot printed for these cases (log of export_diff_semantics.gd). Every other case is silent. */
const EXPECTED_ISSUES: { [name: string]: string[] } = {
  set_array_out_of_range_intermediate: ['dropped'],
  set_array_out_of_range_final: ['dropped'],
  set_array_negative_index: ['dropped'],
  set_array_non_int_key: ['dropped'],
  set_through_string: ['dropped'],
  set_through_vector2: ['dropped'],
  set_through_packed_array: ['dropped'],
  unknown_op_skipped: ['unknown_op'],
};

test('diff semantics: every crafted case leaves the state exactly as Godot does (values, types, key order)', () => {
  const cases = buildDiffCases();
  assert.equal(SEM.format, 'w40k-diff-semantics');
  assert.match(SEM.godot_version, /^4\.4/);
  assert.deepEqual(cases.map((c) => c.name), SEM.results.map((r: Obj) => r.name), 'case list changed: regenerate godot-diff-semantics.json');
  cases.forEach((c, i) => {
    const state = restore(cloneValue(c.state)) as Obj;
    const r = applyChanges(state, restore(c.changes) as unknown[]);
    assertSame(state, restore(SEM.results[i].state), c.name);
    assert.deepEqual(r.issues.map((x) => x.kind), EXPECTED_ISSUES[c.name] ?? [], `${c.name}: issues`);
  });
});

test('diff semantics: undo restores every crafted case exactly (key order included)', () => {
  for (const c of buildDiffCases()) {
    const before = restore(cloneValue(c.state)) as Obj;
    const state = cloneValue(before);
    const r = applyChanges(state, restore(c.changes) as unknown[]);
    applyReverse(state, r.reverse);
    assertSame(state, before, `${c.name}: undo`);
  }
});

test('diff semantics: applied values are copies (later edits to a diff value do not reach the state)', () => {
  const state: Obj = { meta: {} };
  const value = { list: [1] };
  applyChanges(state, [{ op: 'set', path: 'meta.v', value }]);
  value.list.push(2);
  assert.deepEqual(state.meta.v, { list: [1] });
});

test('diff semantics: malformed changes abort the rest of the batch, as a GDScript runtime error does', () => {
  const state: Obj = { meta: { a: 1 } };
  const r = applyChanges(state, [{ op: 'set', path: 'meta.a', value: 2 }, { op: 'set', value: 3 }, { op: 'set', path: 'meta.a', value: 4 }]);
  assert.equal(state.meta.a, 2);
  assert.deepEqual(r.issues.map((x) => x.kind), ['aborted']);
  const r2 = applyChanges(state, [{ op: 'set', path: 'meta.b' }]);
  assert.deepEqual(r2.issues.map((x) => x.kind), ['aborted']);
  assert.equal('b' in state.meta, false);
});

// ------------------------------------------------------------------ full game

/** Apply a residual op (strict segments) and return its reverse op. */
function applyResidual(state: Obj, op: Obj): ReverseOp {
  const segs: Segment[] = op.segs;
  let parent: any = state;
  for (const s of segs.slice(0, -1)) parent = parent[s as any];
  const last = segs[segs.length - 1];
  if (typeof last === 'number') {
    const prev = parent[last];
    parent[last] = restore(op.value);
    return { kind: 'restore', segs, existed: true, value: prev, pos: last };
  }
  const existed = Object.prototype.hasOwnProperty.call(parent, last);
  const rev: ReverseOp = existed ? { kind: 'restore', segs, existed: true, value: parent[last], pos: Object.keys(parent).indexOf(last) } : { kind: 'restore', segs, existed: false };
  if (op.op === 'unset') delete parent[last];
  else parent[last] = restore(op.value);
  return rev;
}

test('diff goldens: fixture is a completed Godot game with every diff recorded', () => {
  assert.equal(D.format, 'w40k-diff-goldens');
  assert.equal(D.version, 1);
  assert.match(D.godot_version, /^4\.4/);
  assert.equal(D.status, 'completed');
  assert.equal(D.stats.actions, 876);
  assert.equal(D.steps.filter((s: Obj) => s.kind === 'action').length, D.stats.actions);
  assert.deepEqual(Object.keys(D.stats.op_counts).sort(), ['remove', 'set']);
});

test('diff goldens: the recorded game is the committed replay bundle game (same actions, same hashes)', () => {
  const B = JSON.parse(gunzipSync(readFileSync(fixture('replay-bundle-asym-1001.json.gz'))).toString('utf8')) as Obj;
  assert.equal(D.initial_hash, B.initial_state_hash);
  const acts = D.steps.filter((s: Obj) => s.kind === 'action');
  assert.equal(acts.length, B.actions.length);
  acts.forEach((s: Obj, i: number) => {
    assert.equal(s.action.type, B.actions[i].action.type, `action ${i}`);
    assert.equal(s.hash_after, B.actions[i].state_hash_after, `action ${i} hash`);
  });
});

test('diff goldens: TS applier reproduces every Godot state hash of the game; undo returns to the start', (t) => {
  const initial = restore(D.initial_state) as Obj;
  const state = cloneValue(initial);
  assert.equal(godotStateHash(state), D.initial_hash, 'initial hash');
  assert.equal(godotValueHash(state.board), D.initial_board_hash, 'initial board hash');
  const reverse: ReverseOp[] = [];
  let changes = 0;
  let residualSteps = 0;
  let explainedByDiffs = 0;
  for (const step of D.steps) {
    const where = `step ${step.step} (${step.kind} ${step.action?.type ?? step.to_phase ?? ''})`;
    assert.equal(godotStateHash(state), step.hash_before, `${where}: hash before`);
    for (const b of step.batches) {
      const r = applyChanges(state, restore(b.changes));
      assert.deepEqual(r.issues, [], `${where}: Godot dropped no diff in this game`);
      reverse.push(...r.reverse);
      changes += b.changes.length;
    }
    if (step.residual.length === 0) explainedByDiffs++;
    else residualSteps++;
    for (const op of step.residual) reverse.push(applyResidual(state, op));
    assert.equal(godotStateHash(state), step.hash_after, `${where}: hash after`);
    assert.equal(godotValueHash(state.board), step.board_hash_after, `${where}: board hash after`);
  }
  t.diagnostic(`steps=${D.steps.length} changes=${changes} steps fully explained by recorded diffs=${explainedByDiffs} steps with residual (writes bypassing GameState)=${residualSteps}`);
  assert.equal(changes, D.stats.changes);
  applyReverse(state, reverse);
  assertSame(state, initial, 'undo of the whole game');
  assert.equal(godotStateHash(state), D.initial_hash);
});

test('diff goldens: the phase result diffs are one recorded batch for every action that changed state', () => {
  let found = 0;
  for (const s of D.steps.filter((x: Obj) => x.kind === 'action')) {
    if (s.result_changes_count > 0) {
      assert.ok(s.result_batch >= 0, `action ${s.action_index} ${s.action.type}: result diffs not applied as one batch`);
      assert.equal(s.batches[s.result_batch].changes.length, s.result_changes_count);
      found++;
    }
  }
  assert.equal(found, 368, 'actions with non-empty result diffs in this game (measured)');
});

test('applyStateChanges (diff-only replay helper) counts every change that did not modify the state', () => {
  const state: Obj = { meta: { a: 1 }, l: [1] };
  // applied, silent no-op (add on a missing key), silent no-op (remove index out of range), dropped (set through a string)
  assert.equal(applyStateChanges(state, [{ op: 'set', path: 'meta.a', value: 2 }, { op: 'add', path: 'nope', value: 1 }, { op: 'remove', path: 'l', index: 5 }, { op: 'set', path: 'meta.a.x', value: 3 }]), 3);
  assert.equal(state.meta.a, 2);
  // an abort skips the rest of the batch: all of it counts
  assert.equal(applyStateChanges(state, [{ op: 'set', path: 'meta.a', value: 4 }, { op: 'set', value: 5 }, { op: 'set', path: 'meta.a', value: 6 }]), 2);
  assert.equal(state.meta.a, 4);
  assert.equal(applyStateChanges(state, [{ op: 'remove', path: 'l', index: 0 }]), 0);
  assert.deepEqual(state.l, []);
});
