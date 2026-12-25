// core/ai-turns.ts: AIPlayer's action log / turn history rebuilt from the room's results, AITurnSummaryPanel's card
// and AITurnReplayPanel's view.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AiTurnTracker, MAX_TURN_HISTORY, buildTurnSummary, categorizeAction, planLine, replayNext, replayPanelView, replayPrev } from '../src/core/ai-turns.ts';
import type { AiAction } from '../src/core/ai-turns.ts';

const MOV = 7;
const SHOOT = 8;
const after = (round = 1, activePlayer = 2) => ({ round, activePlayer });
const res = (seq: number, by: number, type: string, phase: number, desc = '') => ({ seq, by, phase, action: { type, player: by, ...(desc ? { _ai_description: desc } : {}) } });

test('the tracker: a sequence of AI results ends at a phase change (that action included) or at another seat\'s result', () => {
  const t = new AiTurnTracker((p) => p === 2, MOV);
  assert.equal(t.onResult(res(1, 2, 'BEGIN_NORMAL_MOVE', MOV, 'Boyz move'), after()), null);
  assert.equal(t.onResult(res(2, 2, 'CONFIRM_UNIT_MOVE', MOV, 'Boyz moved'), after()), null);
  assert.equal(t.onResult(res(2, 2, 'CONFIRM_UNIT_MOVE', MOV), after()), null, 'idempotent per seq');
  const end = t.onResult(res(3, 2, 'END_MOVEMENT', SHOOT, 'End Movement'), after(1, 2));
  assert.ok(end);
  assert.deepEqual(end!.actions.map((a) => [a.seq, a.phase, a.action_type, a.description]), [[1, MOV, 'BEGIN_NORMAL_MOVE', 'Boyz move'], [2, MOV, 'CONFIRM_UNIT_MOVE', 'Boyz moved'], [3, MOV, 'END_MOVEMENT', 'End Movement']]);
  assert.equal(end!.endSeq, 3);
  assert.equal(end!.phase, SHOOT, 'the phase when it ended');
  t.onResult(res(4, 2, 'SHOOT', SHOOT, 'Boyz shoot'), after());
  const end2 = t.onResult(res(5, 1, 'USE_WINDOW_STRATAGEM', SHOOT), after(1, 2));
  assert.deepEqual(end2!.actions.map((a) => a.seq), [4], 'the human\'s result ends it; the card follows the AI\'s last result');
  assert.equal(end2!.endSeq, 4);
  assert.equal(t.onResult(res(6, 1, 'SHOOT', SHOOT), after()), null, 'nothing to end');
  assert.equal(t.turns.length, 2);
  assert.equal(t.takeFinished().length, 2);
  assert.equal(t.takeFinished().length, 0);
  assert.equal(res(1, 2, 'X', 1).action._ai_description, undefined);
  const t2 = new AiTurnTracker((p) => p === 2, MOV);
  t2.onResult({ seq: 1, by: 2, phase: MOV, action: { type: 'REMAIN_STATIONARY' } }, after());
  assert.equal(t2.onResult(res(2, 1, 'X', MOV), after())!.actions[0].description, 'REMAIN_STATIONARY', 'no description: the action type');
});

test('the history keeps at most 30 sequences (MEM-4 on web)', () => {
  const t = new AiTurnTracker((p) => p === 2, MOV);
  for (let i = 0; i < 40; i++) {
    t.onResult(res(2 * i + 1, 2, 'SHOOT', MOV), after());
    t.onResult(res(2 * i + 2, 1, 'SHOOT', MOV), after());
  }
  assert.equal(t.turns.length, MAX_TURN_HISTORY);
  assert.equal(t.turns[0].actions[0].seq, 21);
});

test('buildTurnSummary = _build_summary: header, plan line, per-phase counts in display order, notable actions (4 max)', () => {
  const a = (phase: number, action_type: string, description = ''): AiAction => ({ phase, action_type, description, player: 2, seq: 0 });
  const s = buildTurnSummary(2, [
    a(MOV, 'BEGIN_NORMAL_MOVE'), a(MOV, 'CONFIRM_UNIT_MOVE'), a(MOV, 'BEGIN_ADVANCE'), a(MOV, 'REMAIN_STATIONARY'), a(MOV, 'END_MOVEMENT'),
    a(9, 'DECLARE_CHARGE', 'Boyz charge Guard'), a(9, 'USE_COMMAND_REROLL', 'AI uses Command Re-roll'),
    a(9, 'DECLARE_CHARGE', 'c2'), a(9, 'DECLARE_CHARGE', 'c3'), a(9, 'DECLARE_CHARGE', 'c4'),
  ], { faction: 'Orks', round: 2, planLine: planLine('Orks — Da Free-Grab Grip', 'res://data/ai_plans/x.json') });
  assert.deepEqual(s, {
    header: 'AI Turn Summary — Player 2 (Orks), Battle Round 2',
    lines: ['Plan: Orks — Da Free-Grab Grip (assigned)', 'Movement', '  > Units moved: 2', '  >> Units advanced: 1', '  - Units remained stationary: 1', 'Charge', '  ! Charges declared: 4', '  # Stratagems used: 1', '  > Boyz charge Guard', '  > AI uses Command Re-roll', '  > c2', '  > c3'],
  });
  assert.deepEqual(buildTurnSummary(1, [a(MOV, 'END_MOVEMENT')], { faction: '', round: 0, planLine: '' }), { header: 'AI Turn Summary — Player 1', lines: ['No significant actions taken.'] });
  assert.equal(buildTurnSummary(1, [], { faction: '', round: 1, planLine: '' }), null, 'no actions: nothing logged');
  assert.equal(planLine('Grip', ''), 'Plan: Grip (auto-matched)');
  assert.equal(planLine('Grip', 'none'), 'Plan: Grip (auto-matched)');
  assert.equal(planLine('', 'x'), '');
  assert.equal(categorizeAction('END_SHOOTING'), '');
  assert.equal(categorizeAction('USE_WINDOW_STRATAGEM'), 'stratagems_used');
});

test('replayPanelView = AITurnReplayPanel: empty state, All Turns (round headers, 8 actions then "+N more"), one turn, prev / next', () => {
  assert.deepEqual(replayPanelView([], -1), { label: 'No AI Turns', prevDisabled: true, nextDisabled: true, empty: true, lines: [] });
  const t = new AiTurnTracker((p) => p === 2, MOV);
  for (let i = 1; i <= 10; i++) t.onResult(res(i, 2, 'CONFIRM_UNIT_MOVE', MOV, `move ${i}`), after(1));
  t.onResult(res(11, 2, 'END_MOVEMENT', SHOOT, 'end'), after(1, 2));
  t.onResult(res(12, 2, 'SHOOT', SHOOT, 'shoot'), after(2, 2));
  t.onResult(res(13, 1, 'SHOOT', SHOOT), after(2, 1));
  const all = replayPanelView(t.turns, -1);
  assert.equal(all.label, 'All Turns (2)');
  assert.deepEqual([all.prevDisabled, all.nextDisabled], [true, false]);
  assert.deepEqual(all.lines.slice(0, 4).map((l) => l.text), ['=== Battle Round 1 ===', 'Player 2 (11 actions)', '  -- Movement --', '  move 1']);
  assert.ok(all.lines.some((l) => l.text === '  ... +3 more actions'));
  assert.ok(all.lines.some((l) => l.text === '=== Battle Round 2 ==='));
  const one = replayPanelView(t.turns, 0);
  assert.equal(one.label, 'Round 1 - P2 (1/2)');
  assert.deepEqual([one.prevDisabled, one.nextDisabled], [false, false]);
  assert.equal(one.lines.filter((l) => l.kind === 'action').length, 11, 'a single turn shows every action');
  assert.deepEqual(one.lines.slice(0, 2).map((l) => l.text), ['Battle Round 1', 'Player 2 Actions']);
  assert.equal(replayPanelView(t.turns, 1).nextDisabled, true);
  assert.equal(replayPanelView(t.turns, 7).label, 'Round 2 - P1 (2/2)', 'clamped; GODOT: the active player when the sequence ended (here the human took over)');
  assert.equal(replayNext(-1, 2), 0);
  assert.equal(replayNext(1, 2), 1);
  assert.equal(replayPrev(0, 2), -1);
  assert.equal(replayPrev(1, 2), 0);
  assert.equal(replayPrev(1, 0), 1);
});
