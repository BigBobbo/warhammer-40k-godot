// core/diff.ts owned(): a producer's fresh value is stored uncopied once; the
// appliers copy-on-write any such container before writing below it, so the
// recorded change keeps its value; W40K_OWNED_FREEZE=1 freezes it (a direct
// writer throws). The state is the same as with the default copy.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { applyChanges, applyReverse, applyStrictOps, cloneValue, owned } from '../src/core/diff.ts';
import type { Change } from '../src/core/diff.ts';

type Dict = { [k: string]: any };

const base = (): Dict => ({ meta: { phase: 1 }, phase_state: { base: { q: [] as unknown[], keep: 1 } } });

test('an owned value is stored uncopied once; a second store of it copies', () => {
  const v = owned({ a: [1, { b: 2 }], c: 'x' });
  const s1 = base();
  applyChanges(s1, [{ op: 'set', path: 'phase_state.base.q', value: v }]);
  assert.equal(s1.phase_state.base.q, v, 'stored as is');
  const s2 = base();
  applyChanges(s2, [{ op: 'set', path: 'phase_state.base.q', value: v }]);
  assert.notEqual(s2.phase_state.base.q, v, 'the mark is used up: copied');
  assert.deepEqual(s2.phase_state.base.q, v);
  const plain = { a: 1 };
  const s3 = base();
  applyChanges(s3, [{ op: 'set', path: 'phase_state.base.x', value: plain }]);
  assert.notEqual(s3.phase_state.base.x, plain, 'unmarked values are copied as before');
});

test('applier writes below a stored owned value copy on write: the recorded change keeps its value, the state is as with copies', () => {
  const run = (mark: boolean): { s: Dict; rec: Change[]; reverse: unknown[] } => {
    const s = base();
    const mk = <T>(v: T): T => (mark ? owned(v) : v);
    const rec: Change[] = [
      { op: 'set', path: 'phase_state.base.q', value: mk([{ id: 'w1', ctx: { n: 1, list: [1, 2] } }, { id: 'w2', ctx: {} }]) },
      { op: 'set', path: 'phase_state.base.q.0.ctx.n', value: 5 },
      { op: 'add', path: 'phase_state.base.q.0.ctx.list', value: mk({ z: 3 }) },
      { op: 'remove', path: 'phase_state.base.q', index: 1 },
      { op: 'set', path: 'phase_state.base.q.0.ctx.extra', value: mk({ deep: [1] }) },
      { op: 'set', path: 'phase_state.base.q.0.ctx.extra.deep.0', value: 9 },
      { op: 'remove', path: 'phase_state.base.q.0.ctx.list' },
    ];
    const snapshot = cloneValue(rec);
    const r = applyChanges(s, rec);
    assert.equal(r.issues.length, 0, JSON.stringify(r.issues));
    assert.deepEqual(rec, snapshot, `${mark ? 'owned' : 'copied'}: the recorded changes are unchanged by the later writes`);
    return { s, rec, reverse: r.reverse };
  };
  const a = run(true);
  const b = run(false);
  assert.equal(JSON.stringify(a.s), JSON.stringify(b.s), 'same state, same key order');
  // undo walks through the copies too
  applyReverse(a.s, a.reverse as never);
  applyReverse(b.s, b.reverse as never);
  assert.equal(JSON.stringify(a.s), JSON.stringify(base()));
  assert.equal(JSON.stringify(b.s), JSON.stringify(base()));
});

test('strict ops store owned values and copy on write below them', () => {
  const s = base();
  const v = owned({ k: { j: 1 } });
  applyStrictOps(s, [{ op: 'put', segs: ['phase_state', 'base', 'o'], value: v }]);
  assert.equal(s.phase_state.base.o, v);
  applyStrictOps(s, [{ op: 'put', segs: ['phase_state', 'base', 'o', 'k', 'j'], value: 2 }]);
  assert.equal(v.k.j, 1, 'the stored-uncopied value is not written in place');
  assert.equal(s.phase_state.base.o.k.j, 2);
});

test('W40K_OWNED_FREEZE=1: owned values are frozen when stored (a direct write throws); other shapes are refused', () => {
  const here = fileURLToPath(new URL('../src/core/diff.ts', import.meta.url));
  const script = `
    import { applyChanges, owned, ownedFreezeEnabled } from ${JSON.stringify(here)};
    const s = { a: {} };
    const v = owned({ x: [1, { y: 2 }] });
    applyChanges(s, [{ op: 'set', path: 'a.v', value: v }]);
    let threw = '';
    try { s.a.v.x[1].y = 3; } catch (e) { threw = e.constructor.name; }
    applyChanges(s, [{ op: 'set', path: 'a.v.x.1.y', value: 4 }]);
    let shape = '';
    try { applyChanges(s, [{ op: 'set', path: 'a.w', value: owned(Object.create(null)) }]); } catch (e) { shape = e.message; }
    console.log(JSON.stringify({ on: ownedFreezeEnabled(), threw, viaApplier: s.a.v.x[1].y, record: v.x[1].y, shape }));
  `;
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', script], { env: { ...process.env, W40K_OWNED_FREEZE: '1' }, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  const out = JSON.parse(r.stdout.trim().split('\n').at(-1)!);
  assert.equal(out.on, true);
  assert.equal(out.threw, 'TypeError', 'a direct write into a stored owned value throws');
  assert.equal(out.viaApplier, 4, 'an applier write copies on write');
  assert.equal(out.record, 2, 'the record keeps its value');
  assert.match(out.shape, /not a plain dict/);
});
