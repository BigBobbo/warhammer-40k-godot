// AIPlayer.gd:2320-2346 / _log_ai_thinking_block: the game-log entries of one AI decision (thinking-log.ts).
import test from 'node:test';
import assert from 'node:assert/strict';
import { linkContextOf, thinkingLogBlocks } from '../src/driver/thinking-log.ts';

const ctx = { decision_type: 'movement', unit_id: 'U_A', unit_name: 'Boyz', unit_pos: [100, 200], candidates: [
  { label: 'obj_center', score: 3.5, pos: [400, 600], chosen: true },
  { label: 'obj_nml_1', score: 1.25, pos: [100, 900], chosen: false },
  { label: 'nowhere', score: 0, pos: [], chosen: false },
] };

test('several steps: one "Thinking: <description>" block with the linked context (unpositioned options dropped)', () => {
  const b = thinkingLogBlocks({ type: 'BEGIN_NORMAL_MOVE', _ai_description: 'Boyz move to CENTER', _ai_thinking_steps: ['Considering CENTER', '✗ NML 1 rejected'], _ai_thinking_context: ctx });
  assert.equal(b.length, 1);
  assert.equal(b[0].header, 'Thinking: Boyz move to CENTER');
  assert.deepEqual(b[0].lines, ['Considering CENTER', '✗ NML 1 rejected']);
  assert.deepEqual(b[0].context?.candidates.map((c) => c.label), ['obj_center', 'obj_nml_1']);
  assert.deepEqual(b[0].context?.unit_pos, [100, 200]);
});

test('one step: a plain line, no context; none: nothing; header falls back to the type', () => {
  assert.deepEqual(thinkingLogBlocks({ _ai_thinking_steps: ['Only one'], _ai_thinking_context: ctx }), [{ header: 'Only one', lines: [], context: null }]);
  assert.deepEqual(thinkingLogBlocks({ type: 'END_MOVEMENT' }), []);
  assert.equal(thinkingLogBlocks({ type: 'SHOOT', _ai_thinking_steps: ['a', 'b'] })[0].header, 'Thinking: SHOOT');
});

test('COORD-3: the "Movement plan" lines get their own card, the rest its own block', () => {
  const b = thinkingLogBlocks({ _ai_description: 'Boyz advance', _ai_thinking_steps: ['Scan', 'Movement plan: hold the centre', '  Boyz -> CENTER', '  Grots -> home', 'Pick CENTER'], _ai_thinking_context: ctx });
  assert.deepEqual(b.map((x) => x.header), ['Movement plan: hold the centre', 'Thinking: Boyz advance']);
  assert.deepEqual(b[0].lines, ['  Boyz -> CENTER', '  Grots -> home']);
  assert.equal(b[0].context, null);
  assert.deepEqual(b[1].lines, ['Scan', 'Pick CENTER']);
  assert.ok(b[1].context !== null);
});

test('linkContextOf: null for empty contexts or no candidates (GameLogPanel is_linked)', () => {
  assert.equal(linkContextOf({}), null);
  assert.equal(linkContextOf({ unit_pos: [1, 2], candidates: [] }), null);
  assert.equal(linkContextOf(undefined), null);
});
