// The protocol end to end on real sockets: a WsRoomHost (`ws` server) serves
// the cf_g01 Room on a random local port; two players and one spectator
// connect with the standard WebSocket client (Node's global, the browser
// API) and play the whole recorded opening. After every result the room's
// hashes equal Godot's recording and every connected client's state hashes
// equal the room's. Mid-turn: the waiting player's socket is dropped without
// a close handshake, the active player closes theirs, both reconnect and
// catch up; a second connection for a seat replaces the first (close 4002);
// a bad token is refused (close 4001).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cloneValue } from '@w40k/engine/core';
import { Room, WsClientLink, stateHashes } from '../src/index.ts';
import { CLOSE_BAD_HELLO, CLOSE_REPLACED, WsRoomHost } from '../src/ws-host.ts';
import { freshContext, loadOpening, localEffect } from './support/cf-opening.ts';

const opening = loadOpening();
const TOKENS = { '1': 'tok-p1', '2': 'tok-p2' };

/** Godot's recording position after a room result (as room-cf-opening.test.ts: own step, then one per phase entered). */
class GodotCursor {
  at = -1;
  advance(step: number | undefined, events: unknown[]): number {
    if (step !== undefined) this.at = step;
    for (const ev of events as Array<{ type: string }>) if (ev.type === 'phase_changed') this.at += 1;
    return this.at;
  }
}

test('real sockets: two players and a spectator play the cf_g01 opening; drops, reconnects and a replaced seat stay hash-exact', async () => {
  const room = Room.create({ room: 'cf_g01', ctx: freshContext(opening.source), state: cloneValue(opening.source.initialState), tokens: TOKENS, rngSeeds: 'none', localEffect, keepResults: 200, spectators: { token: 'w' } });
  const host = new WsRoomHost({ rooms: (code) => (code === room.id ? room : null) });
  const port = await host.start();
  const url = `ws://127.0.0.1:${port}/net/v1`;
  const seat = (p: 1 | 2): WsClientLink => new WsClientLink(url, { room: 'cf_g01', player: p, token: TOKENS[String(p) as '1' | '2'], localEffect });
  const ls: { [p: number]: WsClientLink } = { 1: seat(1), 2: seat(2) };
  const watcher = new WsClientLink(url, { room: 'cf_g01', player: 0, token: '', localEffect, spectator: { id: 'tv', token: 'w' } });
  const all = (): WsClientLink[] => [ls[1], ls[2], watcher];
  try {
    // refused hellos
    const thief = new WsClientLink(url, { room: 'cf_g01', player: 2, token: 'nope', localEffect });
    await assert.rejects(thief.connect(), /bad seat or token for player 2/);
    await thief.until(() => thief.closes.length > 0, 5000, 'thief close');
    assert.equal(thief.closes[0].code, CLOSE_BAD_HELLO);
    const lost = new WsClientLink(url, { room: 'nope', player: 1, token: 'x', localEffect });
    await assert.rejects(lost.connect(), /unknown room nope/);

    await Promise.all(all().map((l) => l.connect()));
    const synced = async (where: string): Promise<void> => {
      for (const l of all()) {
        if (!l.connected) continue;
        await l.until(() => l.client.seq === room.currentSeq, 10_000, `${where}: seq ${room.currentSeq}`);
        assert.deepEqual(l.client.hashes(), stateHashes(room.state), `${where}: ${l.client.o.spectator ? 'spectator' : `P${l.client.o.player}`} hashes`);
        assert.deepEqual(l.client.desyncs, [], where);
      }
    };
    const cur = new GodotCursor();
    const godot = (where: string, last: boolean): void => {
      if (last && opening.report.stop?.reason === 'no_handler') return;
      const st = opening.source.steps[cur.at];
      const h = stateHashes(room.state);
      assert.equal(h.state, st.hashAfter, `${where}: state hash vs Godot step ${cur.at}`);
      if (st.extendedHashAfter !== undefined) assert.equal(h.extended, st.extendedHashAfter, `${where}: extended hash vs Godot step ${cur.at}`);
    };
    assert.ok(room.start().ok);
    cur.advance(undefined, room.lastResult().events);
    godot('START_GAME', false);
    await synced('start');

    const play = async (from: number, to: number): Promise<void> => {
      for (let i = from; i < to; i++) {
        const e = opening.script[i];
        const p = Math.trunc(Number(e.action.player ?? room.state.meta.active_player));
        const l = ls[p];
        assert.ok(l.connected, `script ${i}: P${p} not connected`);
        const before = room.currentSeq;
        const rejected = l.client.rejections.length;
        l.client.submit(e.action, `s${i}`);
        await l.until(() => l.client.seq === before + 1 || l.client.rejections.length > rejected, 10_000, `script ${i} ${e.action.type}`);
        assert.equal(l.client.rejections.length, rejected, `script ${i} ${e.action.type} rejected: ${JSON.stringify(l.client.rejections.at(-1))}`);
        cur.advance(e.step, room.lastResult().events);
        godot(`script ${i} ${e.action.type}`, i === opening.script.length - 1);
        await synced(`script ${i} ${e.action.type}`);
      }
    };

    // P1's turn: a stretch where only P1 acts.
    const s = opening.script;
    let k = -1;
    for (let i = 0; i < s.length - 12 && k < 0; i++) if (s.slice(i, i + 12).every((x) => Number(x.action.player) === 1)) k = i;
    assert.ok(k > 0, 'a P1 stretch of 12 actions');
    await play(0, k);

    // The waiting player's network fails (no close handshake).
    assert.ok(host.dropSeat('cf_g01', 2));
    await ls[2].until(() => !ls[2].connected, 5000, 'P2 dropped');
    await ls[1].until(() => ls[1].client.presence.get(2) === false, 5000, 'P1 told P2 left');
    await watcher.until(() => watcher.client.presence.get(2) === false, 5000, 'spectator told P2 left');
    await play(k, k + 5);
    // The active player closes their tab mid-turn.
    await ls[1].close();
    await watcher.until(() => watcher.client.presence.get(1) === false, 5000, 'spectator told P1 left');
    const p2Seen = ls[2].client.seq;
    // Both come back: catch-up (P2 missed 5 results, P1 none).
    await ls[1].reconnect();
    await ls[2].reconnect();
    const cu = ls[2].received.at(-1)!;
    assert.equal(cu.t, 'catch_up');
    assert.equal((cu as { results: unknown[] }).results.length, room.currentSeq - p2Seen);
    assert.equal(ls[1].received.at(-1)!.t, 'catch_up');
    await synced('after reconnects');
    await ls[1].until(() => ls[1].client.presence.get(2) === true, 5000, 'P1 told P2 is back');
    await play(k + 5, k + 10);

    // P2 opens a second tab (no state): the new socket gets a snapshot, the old one is closed 4002.
    const p2b = seat(2);
    await p2b.connect();
    assert.equal(p2b.received.find((m) => m.t === 'snapshot' || m.t === 'catch_up')?.t, 'snapshot');
    assert.equal(p2b.client.presence.get(1), true, 'the new tab is told P1 is online');
    await ls[2].until(() => ls[2].closes.length > 1, 5000, 'old P2 socket closed');
    assert.equal(ls[2].closes.at(-1)!.code, CLOSE_REPLACED);
    assert.equal(room.connectedPlayers().join(), '1,2', 'the seat stays connected through the replacement');
    ls[2] = p2b;

    await play(k + 10, s.length);
    await synced('end');
    for (const l of all()) assert.deepEqual(l.client.state, JSON.parse(JSON.stringify(room.state)), 'whole state equals the room');
    assert.ok(room.currentSeq >= 90);
  } finally {
    await Promise.all(all().map((l) => l.close()));
    await host.close();
  }
});
