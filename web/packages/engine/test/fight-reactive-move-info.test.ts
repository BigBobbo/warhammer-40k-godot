// FightPhase.ork11e_reactive_move_info (FightPhase.gd:64 -> SMCodexAMovement.fight_move_info): the
// engine entry point the board's WIND-SWIFT EVASION move panel reads (fight parity audit UI-1).
// The full move (start, gate, auto, confirm) is ported and tested in sm11e-stratagems-a.test.ts F.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fightReactiveMoveInfo } from '../src/phases/fight/index.ts';
import { fightGame, infantry } from './support/fight-harness.ts';
import { registerCodexModules } from '../src/codex/register.ts';

test('fightReactiveMoveInfo: {} with no move in progress; the move record, moved inches and validity during one', () => {
  const g = fightGame({ U_A: infantry('U_A', 1, 400, 400), U_E: infantry('U_E', 2, 1200, 1200) });
  (g.ctx as { codex: unknown }).codex = registerCodexModules(); // a game context's codex registry (SMCodexAMovement included)
  assert.deepEqual(fightReactiveMoveInfo(g.ctx, g.state), {}, 'no move in progress');
  g.setFp((L) => {
    (L as { sm11e_fight_move?: unknown }).sm11e_fight_move = {
      unit_id: 'U_A', player: 1, move_kind: 'normal', source: 'WIND-SWIFT EVASION', max_inches: 6.0,
      origin: { 'U_A:0': { x: 400, y: 400 } }, translation: { x: 0, y: 0 },
    };
  });
  const still = fightReactiveMoveInfo(g.ctx, g.state);
  assert.ok(still.unit_id === 'U_A' && still.player === 1 && still.source === 'WIND-SWIFT EVASION' && still.max_inches === 6.0, JSON.stringify(still));
  assert.equal(still.moved_inches, 0, 'not moved yet (current positions)');
  const staged = fightReactiveMoveInfo(g.ctx, g.state, { 'U_A:0': { x: 400, y: 440 } });
  assert.equal(staged.moved_inches, 1, 'the staged positions: 1" moved');
  assert.equal(staged.valid, true, `a 1" normal move, nothing in the way: ${JSON.stringify(staged.violations)}`);
  const far = fightReactiveMoveInfo(g.ctx, g.state, { 'U_A:0': { x: 400, y: 800 } });
  assert.ok(far.moved_inches === 10 && far.valid === false, `10" is over the 6" cap: ${JSON.stringify(far.violations)}`);
});
