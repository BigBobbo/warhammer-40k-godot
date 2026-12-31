// BOARD-EDGE-TURNED (.llm/defect-fix-plan.md): a turned oval or rectangular base is measured against the board edge as it stands.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { modelOutsideBoard } from '../src/phases/setup/placement.ts';
import { rulesProfileChange } from '../src/engine/defects.ts';

const faithful = { meta: {} };
const fixed = { meta: { rules_profile: rulesProfileChange()[0]!.value } };
// 75 x 42 mm: 59 px and 33 px from the middle to its ends
const bike = { base_mm: 75, base_type: 'oval', base_dimensions: { length: 42, width: 75 } };
const wagon = { base_mm: 180, base_type: 'rectangular', base_dimensions: { length: 100, width: 180 } };
const quarter = Math.PI / 2;

test('GODOT DEFECT BOARD-EDGE-TURNED (faithful): the turn is forgotten', () => {
  assert.equal(modelOutsideBoard({ x: 800, y: 40 }, bike, faithful, quarter), true);
  assert.equal(modelOutsideBoard({ x: 40, y: 800 }, bike, faithful, quarter), false);
});

test('BOARD-EDGE-TURNED fixed (new games): the base as it stands', () => {
  assert.equal(modelOutsideBoard({ x: 800, y: 40 }, bike, fixed, quarter), false);
  assert.equal(modelOutsideBoard({ x: 40, y: 800 }, bike, fixed, quarter), true);
  assert.equal(modelOutsideBoard({ x: 800, y: 40 }, { ...bike, rotation: quarter }, fixed), false, "the model's own rotation counts too");
  assert.equal(modelOutsideBoard({ x: 800, y: 40 }, bike, fixed), true, 'not turned: as before');
  assert.equal(modelOutsideBoard({ x: 800, y: 85 }, wagon, fixed, quarter), false);
  assert.equal(modelOutsideBoard({ x: 800, y: 85 }, wagon, fixed, Math.PI / 4), true, 'a corner over the edge');
});
