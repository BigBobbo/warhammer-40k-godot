// HistoryEntry.log (session.ts stepLog): what the Game Log / Dice log show for a step, kept with it. Its dice are
// Godot's dice log input, the phases' dice_rolled signals in order (the shooting phase's phase_signal form, the
// charge / fight / command phases' dice_rolled events: the defender's save rolls included), else the result's `dice`.
// And the board's #game-log leaves out C1's passive-ability lines (Godot hides them by default).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { stepLog } from '../src/session.ts';
import { gameLogLines } from '../src/flows.ts';

test('stepLog: dice_rolled signals in order (both forms), the round / phase after the step', () => {
  const events = [
    { type: 'phase_signal', name: 'dice_rolled', data: { context: 'to_hit', rolls_raw: [3] } },
    { type: 'dice_rolled', phase: 9, dice: { context: 'charge_roll', rolls: [2, 5] } },
    { type: 'phase_signal', name: 'dice_rolled', data: { context: 'save_roll', rolls_raw: [4] } },
    { type: 'game_log', player: 1, text: 'x' },
  ];
  const sl = stepLog(events, { dice: [{ context: 'to_hit' }] }, { meta: { battle_round: 2, phase: 8 } });
  assert.deepEqual(sl.dice?.map((d) => d.context), ['to_hit', 'charge_roll', 'save_roll']);
  assert.deepEqual([sl.round, sl.phase, sl.events.length], [2, 8, 1], 'only the Game Log events are kept (the dice are in `dice`)');
});

test('stepLog: no signal -> the result dice; none at all -> no dice', () => {
  assert.deepEqual(stepLog([], { dice: [{ context: 'advance', rolls: [4] }] }, { meta: {} }).dice?.map((d) => d.context), ['advance']);
  assert.equal(stepLog(undefined, {}, { meta: {} }).dice, undefined);
});

test("board #game-log: C1's passive-ability lines (entry_type 'ability') are left out", () => {
  const lines = gameLogLines([
    { type: 'game_log', player: 1, text: "Mad Dok ability 'Mad Dok' active", entry_type: 'ability' },
    { type: 'game_log', player: 1, text: 'Boyz moved' },
  ]);
  assert.deepEqual(lines.map((l) => l.text), ['Boyz moved']);
});
