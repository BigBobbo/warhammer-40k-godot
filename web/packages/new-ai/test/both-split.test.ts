// End of a turn with a split unit on both sides (03.03): each player takes models from their own units, and the game goes on.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { answerTo, questionsOf, waitingFor } from '../src/one-device.ts';

type Obj = { [k: string]: any }; // eslint-disable-line @typescript-eslint/no-explicit-any -- engine state is plain JSON

test('each seat is asked about its own split units, the active player first asked or not', () => {
  const pending = [{ unit_id: 'A', player: 1, offenders: ['m1'] }, { unit_id: 'B', player: 2, offenders: ['m2'] }];
  const said: Obj[] = [];
  const room = {
    state: { phase_state: { scoring: { _coherency_removal_pending: pending } } },
    openDecisions: () => [{ id: 'd1', kind: 'coherency_removal', player: 2, actingPlayer: 2, data: { pending }, responses: [] }],
    waitingOn: () => 2,
    decide: (seat: number, id: string, action: Obj) => { said.push({ seat, id, action }); return { ok: true }; },
  };
  const g = room as never;
  assert.deepEqual([1, 2].map((s) => questionsOf(g, s as 1 | 2).map((q) => [q.player, q.actingPlayer])), [[[1, 1]], [[2, 2]]]);
  room.state.phase_state.scoring._coherency_removal_pending = [pending[0]!];
  assert.equal(questionsOf(g, 2).length, 0, 'done with its own');
  assert.equal(waitingFor(g), 1, 'the other player is up');
  answerTo(g, 1, questionsOf(g, 1)[0]!, { type: 'REMOVE_MODEL_FOR_COHERENCY' });
  assert.equal(said[0]!.seat, 2, 'the room knows the question as the active player\'s');
});
