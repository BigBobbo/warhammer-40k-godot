// NetBoardSession over a fake client whose "room" is an in-process LiveSession:
// sends, pending until the room's result / refusal, state = the room's, no undo, decisions per seat.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { liveSessionFromBundle, NetBoardSession, resolveAnchor, unitMoveActions } from '../src/index.ts';
import type { NetMessage, RoomDecision } from '../src/index.ts';
import { B, engineTables } from './support/cf-g01.ts';

import type { Dict } from '../src/flows.ts';

function rig() {
  const room = liveSessionFromBundle(B, engineTables(), resolveAnchor(B, 'movement'), { seats: 'human' });
  const queue: Array<{ action: Dict }> = [];
  const decided: Array<{ id: string; action: Dict }> = [];
  const decisions = new Map<string, RoomDecision>();
  const client = {
    state: structuredClone(room.state) as Dict | null,
    decisions,
    submit(action: Dict) {
      queue.push({ action });
    },
    decide(id: string, action: Dict) {
      decided.push({ id, action });
    },
  };
  const net = new NetBoardSession(client, engineTables(), 1);
  let seq = 0;
  /** The room processes the queue: results (state copied to the client) or refusals. */
  const flush = (): NetMessage[] => {
    const out: NetMessage[] = [];
    for (const { action } of queue.splice(0)) {
      const r = room.dispatch(action);
      const msg: NetMessage = r.success ? { t: 'result', seq: ++seq, action: r.action as Dict, by: 1, events: r.events as unknown[] } : { t: 'rejected', actionType: String(action.type), reason: String(r.error) };
      if (r.success) client.state = structuredClone(room.state);
      net.received(msg);
      out.push(msg);
    }
    return out;
  };
  return { room, client, net, flush, decided, decisions };
}

test('NetBoardSession: actions are sent; pending until the room answers; state and hash follow the room', () => {
  const { room, net, flush } = rig();
  assert.equal(net.canUndo, false);
  assert.equal(net.phase, 7);
  const h0 = net.hash;
  const acts = unitMoveActions(net.state, 'U_PROSECUTORS_A', -55, 23, true);
  const v = net.dispatchAll(acts);
  assert.ok(v.valid, v.reason);
  assert.equal(net.pending, true);
  assert.equal(net.hash, h0, 'nothing applied locally');
  const msgs = flush();
  assert.equal(msgs.length, acts.length);
  assert.equal(net.pending, false);
  assert.equal(net.hash, room.hash, 'the room state');
  assert.notEqual(net.hash, h0);
  assert.equal(net.history.length, acts.length);
  net.undo();
  assert.equal(net.hash, room.hash, 'no undo online');
});

test('NetBoardSession: a local trial refuses before sending; a room refusal clears pending and is kept', () => {
  const { net, flush } = rig();
  const far = net.dispatchAll(unitMoveActions(net.state, 'U_PROSECUTORS_A', 0, 2000, true));
  assert.equal(far.valid, false);
  assert.match(far.reason, /movement cap/);
  assert.equal(net.pending, false, 'nothing sent');
  assert.equal(net.dispatch({ type: 'CONFIRM_UNIT_MOVE', actor_unit_id: 'U_PROSECUTORS_A' }).success, true, 'sent (the room decides)');
  assert.equal(net.pending, true);
  flush();
  assert.equal(net.pending, false);
  assert.equal(net.lastRejection?.actionType, 'CONFIRM_UNIT_MOVE');
});

test('NetBoardSession: room decisions for this seat only; decide() goes to the client', () => {
  const { net, decisions, decided } = rig();
  decisions.set('d1.0', { id: 'd1.0', kind: 'command_reroll', player: 1, data: { unit_id: 'U_PROSECUTORS_A' }, responses: ['USE_COMMAND_REROLL', 'DECLINE_COMMAND_REROLL'] });
  decisions.set('d2.0', { id: 'd2.0', kind: 'fire_overwatch', player: 2, data: {}, responses: [] });
  assert.deepEqual(net.openDecisions().map((d) => d.id), ['d1.0']);
  net.decide('d1.0', { type: 'DECLINE_COMMAND_REROLL', actor_unit_id: 'U_PROSECUTORS_A' });
  assert.deepEqual(decided.map((d) => d.id), ['d1.0']);
  assert.equal(net.pending, true);
});

test('NetBoardSession.networked: true by default (Godot NetworkManager.is_networked()); false over a room on this device (hot-seat, vs AI)', () => {
  const { client } = rig();
  assert.equal(new NetBoardSession(client, engineTables(), 1).networked, true);
  const local = new NetBoardSession(client, engineTables(), 1, { networked: false });
  assert.equal(local.networked, false);
  assert.equal(local.canUndo, false, 'still no undo');
});

test('NetBoardSession spectator (watch mode): shows the room, sends nothing, answers no decision', () => {
  const { client, room } = rig();
  const spec = new NetBoardSession(client, engineTables(), 1, { networked: false, spectator: true });
  const sent: Dict[] = [];
  const c2 = { ...client, submit: (a: Dict) => void sent.push(a), decide: (_id: string, a: Dict) => void sent.push(a) };
  const s2 = new NetBoardSession(c2, engineTables(), 1, { networked: false, spectator: true });
  assert.equal(spec.state.meta, client.state?.meta);
  assert.equal(spec.phase, Number(room.state.meta.phase));
  const r = s2.dispatch({ type: 'END_MOVEMENT', player: 1 });
  assert.equal(r.success, false);
  assert.match(String(r.error), /Watching/);
  assert.equal(s2.dispatchAll([{ type: 'END_MOVEMENT', player: 1 }]).valid, false);
  s2.decide('d1', { type: 'X' });
  assert.equal(sent.length, 0, 'nothing reached the room');
  assert.equal(s2.pending, false);
  assert.deepEqual(s2.openDecisions(), []);
});

test('NetBoardSession: its context can roll in a dry run (G7: the HI dialog probes USE_HEROIC_INTERVENTION on a copy; an unseeded SeedSource threw "no seed available")', () => {
  const { net } = rig();
  // a dry run whose processing draws a seed (ChargePhase's Heroic Intervention 2D6, a phase entry's roll, ...)
  assert.doesNotThrow(() => net.ctx.seeds.newRng());
  const a = net.ctx.seeds.newRng();
  const b = net.ctx.seeds.newRng();
  assert.ok(a !== null && b !== null, 'a fixed preview seed (the room rolls the real dice)');
});
