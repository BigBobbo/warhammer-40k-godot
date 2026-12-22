// codex/astartes/common.ts perf helpers (session Z5): noKeys == (Object.keys(d).length === 0),
// cloneSharingStatic == cloneValue(state) with `history` / `board` shared by reference.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cloneValue } from '../src/core/diff.ts';
import { cloneSharingStatic, noKeys } from '../src/codex/astartes/common.ts';

test('noKeys agrees with Object.keys(d).length === 0', () => {
  const proto = { inherited: 1 };
  const withProto = Object.create(proto) as object;
  const hidden = Object.defineProperty({}, 'h', { value: 1, enumerable: false });
  const sym = { [Symbol('s')]: 1 };
  const cases: object[] = [{}, { a: 1 }, { a: undefined }, [], [0], withProto, hidden, sym, Object.create(null) as object, new Map([[1, 1]])];
  for (const c of cases) assert.equal(noKeys(c), Object.keys(c).length === 0);
});

test('cloneSharingStatic: a cloneValue copy except history / board, which are shared', () => {
  const state = {
    meta: { phase: 3, active_player: 1 },
    units: { U1: { owner: 1, flags: { x: true }, models: [{ position: { x: 1, y: 2 } }] } },
    board: { objectives: [{ id: 'o1' }], terrain_features: [] },
    history: [{ type: 'A' }],
    players: { 1: { cp: 2 } },
  };
  const copy = cloneSharingStatic(state);
  assert.deepEqual(copy, cloneValue(state));
  assert.deepEqual(Object.keys(copy), Object.keys(state));
  assert.equal(copy.board, state.board);
  assert.equal(copy.history, state.history);
  assert.notEqual(copy.units, state.units);
  assert.notEqual((copy.units as typeof state.units).U1.models[0], state.units.U1.models[0]);
  (copy.units as typeof state.units).U1.flags.x = false;
  assert.equal(state.units.U1.flags.x, true);
});
