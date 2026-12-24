// Board panel buttons read as a player reads them (Godot's panels never show the action id): describeAction.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { describeAction } from '../src/actions.ts';

test('describeAction: the engine description, else the type in words — never "TYPE: …"', () => {
  assert.equal(describeAction({ type: 'SELECT_SHOOTER', description: 'Select Caladius Grav-tank for shooting' }), 'Select Caladius Grav-tank for shooting');
  assert.equal(describeAction({ type: 'END_SHOOTING', description: 'End Shooting Phase' }), 'End Shooting Phase');
  assert.equal(describeAction({ type: 'SKIP_UNIT' }), 'Skip unit');
  assert.equal(describeAction({ type: 'END_SHOOTING', description: '' }), 'End shooting');
  for (const a of [{ type: 'SELECT_SHOOTER', description: 'x' }, { type: 'SKIP_UNIT' }, { type: 'CONTINUE_SEQUENCE', label: 'Next weapon (2 left)' }]) assert.doesNotMatch(describeAction(a), /^[A-Z_]+:|^[A-Z]+(_[A-Z]+)+$/);
});
