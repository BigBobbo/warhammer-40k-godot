// ClientOptions.gate: an action the gate refuses never leaves the client; the client gets an ordinary `rejected`
// (a tutorial's "not that one" gate, apps/game PlayDeps.hooks.gate).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { NetClient } from '../src/client.ts';
import type { ClientMessage, ServerMessage } from '../src/protocol.ts';

test('gate: a refused submit / decide is not sent and comes back as a rejected message; an allowed one is sent', () => {
  const sent: ClientMessage[] = [];
  const seen: ServerMessage[] = [];
  const c = new NetClient({ room: 'r', player: 1, token: 't', send: (m) => sent.push(m), onMessage: (m) => seen.push(m), gate: (a) => (a.type === 'END_MOVEMENT' ? 'Not that one — move the Boyz first' : null) });
  c.submit({ type: 'END_MOVEMENT' }, 'ui1');
  c.decide('d1.1', { type: 'END_MOVEMENT' });
  assert.equal(sent.length, 0);
  assert.deepEqual(c.rejections, [
    { actionType: 'END_MOVEMENT', reason: 'Not that one — move the Boyz first', ref: 'ui1' },
    { actionType: 'END_MOVEMENT', reason: 'Not that one — move the Boyz first' },
  ]);
  assert.deepEqual(seen.map((m) => m.t), ['rejected', 'rejected']);
  c.submit({ type: 'BEGIN_NORMAL_MOVE', actor_unit_id: 'U_BOYZ_A' });
  c.decide('d1.2', { type: 'DECLINE_FIRE_OVERWATCH' });
  assert.deepEqual(sent, [
    { t: 'action', action: { type: 'BEGIN_NORMAL_MOVE', actor_unit_id: 'U_BOYZ_A' } },
    { t: 'decide', id: 'd1.2', action: { type: 'DECLINE_FIRE_OVERWATCH' } },
  ]);
});
