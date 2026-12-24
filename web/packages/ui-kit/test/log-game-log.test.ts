// The Game Log names a free ability / codex rule the way Godot's does: the step's GameEventLog player entries
// (engine core gameLog -> {type: 'game_log', player, text} events) are the entry's text, after the stratagem line.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { gameLogLines, logEntryFromDispatch } from '../src/log.ts';
import type { State } from '../src/model.ts';

const state = { meta: { battle_round: 2, active_player: 1, phase: 8 }, units: {} } as unknown as State;
const surge = 'Vengeful Surge (once per battle): Shield-Captain Alpha makes a surge move of up to D6+2"';

test('a free ability use: its game_log line is the entry text (not the action type)', () => {
  const action = { type: 'USE_WINDOW_STRATAGEM', player: 2, stratagem_id: 'cus11e_ab_vengeful_surge' };
  const e = logEntryFromDispatch(7, state, { success: true, phase: 8, action: action as never, events: [{ type: 'unit_flag' }, { type: 'game_log', player: 2, text: surge }] })!;
  assert.equal(e.text, surge);
  assert.equal(e.player, 2);
  // no game_log: the old fallback (describeAction), not an empty text
  const bare = logEntryFromDispatch(8, state, { success: true, phase: 8, action: action as never, events: [] })!;
  assert.notEqual(bare.text, '');
  assert.notEqual(bare.text, surge);
});

test('gameLogLines: in order, every line (GameEventLog keeps repeats: the board lists the same), non-log events and empty texts ignored', () => {
  assert.deepEqual(gameLogLines([{ type: 'game_log', player: 1, text: 'a' }, { type: 'stratagem_used' }, { type: 'game_log', player: 1, text: 'b' }, { type: 'game_log', player: 2, text: 'a' }, { type: 'game_log', text: '' }]), ['a', 'b', 'a']);
  assert.deepEqual(gameLogLines(undefined), []);
});
