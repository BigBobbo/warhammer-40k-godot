// rules/visibility.ts keeps the hidden-test codex hooks (detection_range_bonus sum, cannot_be_hidden
// any) per (tracked state, epoch, codex context, live unit dict). Checked with a counting hook whose
// answer reads a unit flag: one evaluation per epoch; a new answer after an applied batch and after
// a pipeline run; never cached for a unit dict that is not the live state's own (a copy), inside
// the pipeline, or for an untracked state.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyChanges, createContext, enterPipeline, exitPipeline, PhaseRegistry, trackState } from '../src/core/index.ts';
import { CodexHooks } from '../src/codex/hooks.ts';
import { createTargetingMemo, detectionRangeInchesFor } from '../src/rules/visibility.ts';

type Dict = { [k: string]: any }; // eslint-disable-line @typescript-eslint/no-explicit-any

function setup(): { state: Dict; deps: Dict; calls: { n: number } } {
  const calls = { n: 0 };
  const codex = new CodexHooks();
  codex.register('detection_range_bonus', (_env, u: Dict) => {
    calls.n++;
    return u?.flags?.spotted ? 6 : 0;
  }, 'test.detection_range_bonus');
  const ctx = createContext({ registry: new PhaseRegistry([]), codex });
  const model = (id: string, x: number): Dict => ({ id, alive: true, base_mm: 32, position: { x, y: 100 } });
  const state: Dict = {
    meta: { phase: 8, battle_round: 2, active_player: 1 },
    board: { terrain_features: [] },
    units: { t: { id: 't', owner: 2, models: [model('t1', 500)], meta: { keywords: ['INFANTRY'] }, flags: {} } },
  };
  return { state, deps: { memo: createTargetingMemo(), env: { ctx, state } }, calls };
}

const range = (s: Dict, deps: Dict, unit: Dict = s.units.t): number =>
  detectionRangeInchesFor(unit.models[0], unit, { id: 'o', alive: true, base_mm: 32, position: { x: 100, y: 100 } }, s, deps as never);

test('detection_range_bonus: one evaluation per (tracked state, epoch, unit); a batch or a pipeline run starts afresh', () => {
  const { state, deps, calls } = setup();
  trackState(state);
  assert.equal(range(state, deps), 15);
  assert.equal(range(state, deps), 15);
  assert.equal(calls.n, 1, 'cached within the epoch');
  applyChanges(state, [{ op: 'set', path: 'units.t.flags.spotted', value: true }]);
  assert.equal(range(state, deps), 21, 'a new epoch sees the flag');
  assert.equal(calls.n, 2);
  enterPipeline(state);
  state.units.t.flags.spotted = false; // a handler's direct write
  assert.equal(range(state, deps), 15, 'inside the pipeline: never cached');
  assert.equal(range(state, deps), 15);
  assert.equal(calls.n, 4);
  exitPipeline(state);
  assert.equal(range(state, deps), 15, 'after the pipeline: a new epoch');
  assert.equal(calls.n, 5);
});

test('detection_range_bonus: a unit dict that is not the live state\'s own, or an untracked state, is never cached', () => {
  const { state, deps, calls } = setup();
  trackState(state);
  const copy = structuredClone(state.units.t);
  range(state, deps, copy);
  copy.flags.spotted = true; // a work copy changed without an epoch of the live state
  assert.equal(range(state, deps, copy), 21);
  assert.equal(calls.n, 2);
  const u = setup();
  range(u.state, u.deps);
  range(u.state, u.deps);
  assert.equal(u.calls.n, 2, 'untracked: computed each time');
});
