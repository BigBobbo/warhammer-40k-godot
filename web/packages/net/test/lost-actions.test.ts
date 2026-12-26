// An action sent around a reconnect (coordinator wave 12, from AI4's g70 runs: "sent action(s) lost in the reconnect").
// The links drop a message while their socket is down (WsClientLink / RelayClientLink send only when open), and an
// action sent just before the connection (or the host) drops never reaches the room: the room neither applies nor
// refuses it, so a human's click vanished silently. With NetClient `lostActions` the client keeps what it sent until the
// room answers (results echo the submitter's `ref`; a rejoin snapshot lists the seat's applied refs) and, after the
// reconnect, resends it when the game is where the player left it, else reports it as a refused action.
// Real sockets: a WsRoomHost serving a toy room, WsClientLinks for both seats.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LOST_ACTION_REASON, NOT_CONNECTED_REASON, NetClient, UNCONFIRMED_REASON, WsClientLink } from '../src/index.ts';
import type { ClientMessage, ServerMessage } from '../src/index.ts';
import { WsRoomHost } from '../src/ws-host.ts';
import { makeRoom } from './support/toy.ts';

async function setup(lostActions?: 'resend' | 'report'): Promise<{ room: ReturnType<typeof makeRoom>; host: WsRoomHost; p1: WsClientLink; p2: WsClientLink }> {
  const room = makeRoom({ room: 'lost' });
  room.start();
  const host = new WsRoomHost({ rooms: (code) => (code === room.id ? room : null) });
  const port = await host.start();
  const url = `ws://127.0.0.1:${port}/net/v1`;
  const p1 = new WsClientLink(url, { room: 'lost', player: 1, token: 'a', ...(lostActions ? { lostActions } : {}) });
  const p2 = new WsClientLink(url, { room: 'lost', player: 2, token: 'b' });
  await p1.connect();
  await p2.connect();
  return { room, host, p1, p2 };
}
const vp = (room: ReturnType<typeof makeRoom>, p: number): number => Number(room.state.players[String(p)].vp);
const settle = (ms = 150): Promise<void> => new Promise((r) => setTimeout(r, ms));

test('without lostActions (the old behaviour): an action sent while the link is down is lost silently — no result, no refusal', async () => {
  const { room, host, p1, p2 } = await setup();
  await p1.close();
  p1.client.submit({ type: 'ADD', n: 5 });
  await p1.reconnect();
  await settle();
  assert.equal(vp(room, 1), 0, 'never applied');
  assert.equal(p1.client.rejections.length, 0, 'and nothing told the player');
  await p1.close();
  await p2.close();
  await host.close();
});

test("resend: sent while the link was down, nothing else happened -> resent after the reconnect and applied once", async () => {
  const { room, host, p1, p2 } = await setup('resend');
  p1.client.submit({ type: 'ADD', n: 1 });
  await p1.until(() => p1.client.outbox.length === 0, 5000, 'the first ADD answered');
  assert.equal(vp(room, 1), 1);
  await p1.close();
  p1.client.submit({ type: 'ADD', n: 2 });
  assert.equal(p1.client.outbox.length, 1, 'outstanding while away');
  await p1.reconnect();
  await p1.until(() => p1.client.outbox.length === 0, 5000, 'the resent ADD answered');
  assert.equal(vp(room, 1), 3, 'applied once, after the reconnect');
  assert.deepEqual(p1.client.lost.map((l) => l.outcome), ['resent']);
  assert.equal(p1.client.rejections.length, 0);
  assert.equal(p1.client.desyncs.length, 0);
  // a clean reconnect resends nothing (the applied ADDs came back with their refs)
  await p1.close();
  await p1.reconnect();
  await settle();
  assert.equal(vp(room, 1), 3, 'no duplicate');
  assert.equal(p1.client.lost.length, 1);
  await p1.close();
  await p2.close();
  await host.close();
});

test('resend: the game moved on while we were away (a result not ours) -> not resent (the game moved on), reported as a refused action', async () => {
  const { room, host, p1, p2 } = await setup('resend');
  await p1.close();
  p1.client.submit({ type: 'ADD', n: 4 });
  // the game moves on meanwhile (a result not ours: here the room's own, as a timeout's auto-end would be)
  assert.equal(room.submitSystem({ type: 'ADD', player: 2, n: 1 }).ok, true);
  await p2.until(() => p2.client.seq === room.currentSeq, 5000, 'P2 saw it');
  await p1.reconnect();
  await p1.until(() => p1.client.outbox.length === 0, 5000, 'settled');
  assert.equal(vp(room, 1), 0, 'P1\'s stale ADD was not resent');
  assert.deepEqual(p1.client.lost.map((l) => l.outcome), ['reported']);
  assert.equal(p1.client.rejections.at(-1)?.reason, LOST_ACTION_REASON, 'the player is told (the board shows a refused action)');
  await p1.close();
  await p2.close();
  await host.close();
});

test('a rejoin past the kept log (a snapshot): this seat\'s applied refs are answered, the one never sent is reported', async () => {
  const { room, host, p1, p2 } = await setup('resend');
  p1.client.submit({ type: 'ADD', n: 1 });
  await p1.until(() => p1.client.outbox.length === 0, 5000, 'answered');
  await p1.close();
  // three results not ours while away: past the toy room's kept log (keepResults 2), so the rejoin is a snapshot
  for (let i = 0; i < 3; i++) assert.equal(room.submitSystem({ type: 'ADD', player: 2, n: 1 }).ok, true);
  p1.client.submit({ type: 'ADD', n: 7 });
  await p1.reconnect();
  await p1.until(() => p1.client.outbox.length === 0, 5000, 'settled');
  assert.equal(p1.received.at(-1)?.t === 'snapshot' || p1.received.some((m) => m.t === 'snapshot' && (m as { reason?: string }).reason === 'rejoin'), true, 'the rejoin came as a snapshot');
  assert.equal(vp(room, 1), 1, 'the unsent ADD was not applied');
  assert.deepEqual(p1.client.lost.map((l) => l.outcome), ['reported']);
  await p1.close();
  await p2.close();
  await host.close();
});

test('the room echoes the submitter\'s ref in its result', () => {
  const room = makeRoom({ room: 'refs' });
  room.start();
  assert.equal(room.submit(1, { type: 'ADD' }, 'r1').ok, true);
  assert.equal(room.lastResult().ref, 'r1');
  assert.equal(room.submit(1, { type: 'ADD' }).ok, true);
  assert.equal(room.lastResult().ref, undefined, 'no ref sent, none echoed');
});

test('NetClient: an action applied whose result the drop swallowed is answered by the rejoin snapshot\'s applied refs (not reported); one not listed is', () => {
  const sent: ClientMessage[] = [];
  const c = new NetClient({ room: 'r', player: 1, token: 'a', send: (m) => void sent.push(m), lostActions: 'resend' });
  const snap = (seq: number, applied?: string[]): ServerMessage => ({ t: 'snapshot', v: 0, room: 'r', player: 1, seq, state: { meta: {} }, hashes: { state: 0, extended: 0 }, reason: 'rejoin', ...(applied ? { applied } : {}) }) as unknown as ServerMessage;
  c.receive(snap(3));
  c.submit({ type: 'ADD' });
  c.submit({ type: 'ADD' });
  const [r1, r2] = c.outbox.map((o) => o.ref);
  c.receive(snap(5, [r1]));
  assert.deepEqual(c.outbox, [], 'settled');
  assert.deepEqual(c.lost, [{ ref: r2, actionType: 'ADD', outcome: 'reported' }], 'only the one the room did not apply');
  assert.equal(c.rejections.at(-1)?.ref, r2);
  assert.equal(sent.length, 2, 'nothing resent after a snapshot');
});

test("report (the game app's guest, which rejoins with a new client): a click while the link is down is refused at once and never sent", async () => {
  const { room, host, p1, p2 } = await setup('report');
  await p1.close();
  p1.client.submit({ type: 'ADD', n: 3 });
  assert.equal(p1.client.rejections.at(-1)?.reason, NOT_CONNECTED_REASON, 'the player is told right away');
  assert.deepEqual(p1.client.outbox, [], 'nothing kept to resend');
  await p1.reconnect();
  await settle();
  assert.equal(vp(room, 1), 0, 'never applied');
  await p1.close();
  await p2.close();
  await host.close();
});

test('report: an action the host had not confirmed when the link went down is reported then (it may or may not have been applied)', () => {
  let up = true;
  const c = new NetClient({ room: 'r', player: 1, token: 'a', send: () => undefined, connected: () => up, lostActions: 'report' });
  c.submit({ type: 'END_MOVEMENT' });
  assert.equal(c.outbox.length, 1);
  up = false;
  c.linkDown();
  assert.deepEqual(c.outbox, []);
  assert.equal(c.rejections.at(-1)?.reason, UNCONFIRMED_REASON);
  assert.deepEqual(c.lost.map((l) => [l.actionType, l.outcome]), [['END_MOVEMENT', 'reported']]);
  // resend mode keeps it for the reconnect instead
  const r = new NetClient({ room: 'r', player: 1, token: 'a', send: () => undefined, connected: () => false, lostActions: 'resend' });
  r.submit({ type: 'END_MOVEMENT' });
  r.linkDown();
  assert.equal(r.outbox.length, 1, 'kept');
  assert.equal(r.rejections.length, 0);
});
