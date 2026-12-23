// core/epoch.ts isPipelineState: true for a state the pipeline has run on (trackState), inside a
// pipeline run too (where isTrackedState is false); false for any other value.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { enterPipeline, exitPipeline, isPipelineState, isTrackedState, trackState } from '../src/core/epoch.ts';

test('isPipelineState: tracked states, inside and outside a pipeline run; nothing else', () => {
  const s = { meta: {} };
  assert.equal(isPipelineState(s), false, 'untracked');
  trackState(s);
  assert.equal(isPipelineState(s), true);
  assert.equal(isTrackedState(s), true);
  enterPipeline(s);
  try {
    assert.equal(isPipelineState(s), true, 'inside the pipeline: still a pipeline state');
    assert.equal(isTrackedState(s), false, 'while epoch caches are off');
  } finally {
    exitPipeline(s);
  }
  assert.equal(isPipelineState(s), true);
  assert.equal(isPipelineState({ ...s }), false, 'a copy is not tracked');
  for (const v of [null, undefined, 1, 'x']) assert.equal(isPipelineState(v), false);
});
