// Host-authoritative play over the legacy relay (src/relay.ts): the HOST's
// process runs the Room and plays seat 1 through an InProcessLink; the guest
// (seat 2) is a NetClient whose frames ride the relay's `relay` data. The
// relay is test/support/legacy-relay.ts (server/relay-server.js's WebSocket
// protocol, transcribed) or, with RELAY_URL set, a real relay-server.js.
// The cf_g01 opening is played to its end: after every result the room's
// hashes equal Godot's recording and both clients' hashes equal the room's.
// Also: an untagged (Godot) frame and a second guest are refused, a bad
// token is refused and frees the slot, the guest's socket drops and it
// rejoins the same code (catch-up), the host's relay socket closes (the
// relay deletes the code, the guest is told) and the host re-opens with a
// new code the guest joins with its last seq (catch-up).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cloneValue } from '@w40k/engine/core';
import { InProcessLink, RELAY_NET_TAG, RelayClientLink, RelayRoomHost, Room, stateHashes } from '../src/index.ts';
import { GodotCursor, freshContext, loadOpening, localEffect } from './support/cf-opening.ts';
import { LegacyRelay } from './support/legacy-relay.ts';

const opening = loadOpening();
const TOKENS = { '1': 'tok-host', '2': 'tok-guest' };

/** A raw relay socket (what a Godot client or a stranger would hold). */
function rawSocket(url: string): Promise<{ ws: WebSocket; frames: Array<{ type: string; [k: string]: unknown }>; next: (type: string) => Promise<{ [k: string]: unknown }> }> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    const frames: Array<{ type: string; [k: string]: unknown }> = [];
    const waiters: Array<{ type: string; resolve: (f: { [k: string]: unknown }) => void }> = [];
    ws.onmessage = (ev) => {
      const f = JSON.parse(String(ev.data)) as { type: string };
      frames.push(f);
      const w = waiters.find((x) => x.type === f.type);
      if (w) {
        waiters.splice(waiters.indexOf(w), 1);
        w.resolve(f);
      }
    };
    const next = (type: string): Promise<{ [k: string]: unknown }> => {
      const have = frames.find((f) => f.type === type);
      if (have) {
        frames.splice(frames.indexOf(have), 1);
        return Promise.resolve(have);
      }
      return new Promise((res) => waiters.push({ type, resolve: (f) => {
        frames.splice(frames.indexOf(f as never), 1);
        res(f);
      } }));
    };
    ws.onopen = () => resolve({ ws, frames, next });
    ws.onerror = () => reject(new Error('raw socket error'));
  });
}

test('legacy relay: the host runs the Room and seat 1, the guest plays seat 2 over relay frames; the cf_g01 opening stays hash-exact through a guest drop and a host relay loss', async () => {
  const relay = process.env.RELAY_URL ? null : new LegacyRelay();
  const url = process.env.RELAY_URL ?? `ws://127.0.0.1:${await relay!.start()}`;
  const room = Room.create({ room: 'cf_g01', ctx: freshContext(opening.source), state: cloneValue(opening.source.initialState), tokens: TOKENS, rngSeeds: 'none', localEffect, keepResults: 200 });
  const logs: string[] = [];
  const host = new RelayRoomHost({ url, room, logger: { info: (m) => logs.push(m), warn: (m) => logs.push(`WARN ${m}`) } });
  const me = new InProcessLink(room, { player: 1, token: TOKENS['1'], localEffect });
  const guest = new RelayClientLink(url, { room: 'cf_g01', player: 2, token: TOKENS['2'], localEffect });
  const raws: WebSocket[] = [];
  /** Refused links: their sockets stay open on a real relay (it never closes them) until we do. */
  const links: RelayClientLink[] = [];
  let thiefClose = (): Promise<void> => Promise.resolve();
  try {
    assert.ok(me.connect());
    let code = await host.open();
    assert.match(code, /^[A-Z2-9]{6}$/);

    // A Godot client (untagged frames) joins the code: told off, its frame dropped.
    const godotPeer = await rawSocket(url);
    raws.push(godotPeer.ws);
    godotPeer.ws.send(JSON.stringify({ type: 'join', code }));
    await godotPeer.next('joined');
    godotPeer.ws.send(JSON.stringify({ type: 'relay', data: { action: { type: 'END_DEPLOYMENT' } } }));
    const told = await godotPeer.next('relay');
    assert.deepEqual((told.data as { [k: string]: unknown })[RELAY_NET_TAG], 1);
    assert.match(String(((told.data as { msg: { reason: string } }).msg).reason), /hosted by the web build/);
    assert.ok(logs.some((l) => l.includes('dropped a relay frame')), 'the host logs the dropped frame');
    // a second guest on the same code: the relay refuses it
    const third = new RelayClientLink(url, { room: 'cf_g01', player: 2, token: TOKENS['2'], localEffect });
    links.push(third);
    await assert.rejects(third.connect(code), /Game is full/);
    godotPeer.ws.close();
    await host.until(() => host.events.includes('opponent_disconnected'), 5000, 'the relay frees the guest slot');

    // a bad token: the room refuses the hello, the guest leaves, the slot is free again
    const thief = new RelayClientLink(url, { room: 'cf_g01', player: 2, token: 'nope', localEffect });
    thiefClose = () => thief.close();
    await assert.rejects(thief.connect(code), /bad seat or token for player 2/);
    assert.equal(host.guestBound, false);
    await thief.close();
    await host.until(() => host.events.filter((e) => e === 'opponent_disconnected').length === 2, 5000, 'thief gone');

    await guest.connect(code);
    assert.equal(host.guestBound, true);
    assert.equal(room.connectedPlayers().join(), '1,2');

    const all = (): Array<RelayClientLink | InProcessLink> => [me, guest];
    const synced = async (where: string): Promise<void> => {
      await guest.until(() => !guest.connected || guest.client.seq === room.currentSeq, 10_000, `${where}: guest at seq ${room.currentSeq}`);
      for (const l of all()) {
        if (!l.connected) continue;
        assert.equal(l.client.seq, room.currentSeq, where);
        assert.deepEqual(l.client.hashes(), stateHashes(room.state), `${where}: P${l.client.o.player} hashes`);
        assert.deepEqual(l.client.desyncs, [], where);
      }
    };
    const cur = new GodotCursor(opening.source);
    const godot = (where: string, last: boolean): void => {
      if (last && opening.lastEntersUnportedPhase) return;
      const st = opening.source.steps[cur.at];
      const h = stateHashes(room.state);
      assert.equal(h.state, st.hashAfter, `${where}: state hash vs Godot step ${cur.at}`);
      if (st.extendedHashAfter !== undefined) assert.equal(h.extended, st.extendedHashAfter, `${where}: extended hash vs Godot step ${cur.at}`);
    };
    assert.ok(room.start().ok);
    cur.advance(undefined, room.lastResult().events);
    godot('START_GAME', false);
    await synced('start');

    const s = opening.script;
    const play = async (from: number, to: number): Promise<void> => {
      for (let i = from; i < to; i++) {
        const e = s[i];
        const p = Math.trunc(Number(e.action.player ?? room.state.meta.active_player));
        const l = p === 1 ? me : guest;
        assert.ok(l.connected, `script ${i}: P${p} not connected`);
        const before = room.currentSeq;
        const rejected = l.client.rejections.length;
        l.client.submit(e.action, `s${i}`);
        if (l === guest) await guest.until(() => guest.client.seq === before + 1 || guest.client.rejections.length > rejected, 10_000, `script ${i} ${e.action.type}`);
        assert.equal(l.client.rejections.length, rejected, `script ${i} ${e.action.type} rejected: ${JSON.stringify(l.client.rejections.at(-1))}`);
        assert.equal(room.currentSeq, before + 1, `script ${i} ${e.action.type} applied`);
        cur.advance(e.step, room.lastResult().events);
        godot(`script ${i} ${e.action.type}`, i === s.length - 1);
        await synced(`script ${i} ${e.action.type}`);
      }
    };

    // a stretch where only the host (P1) acts, to drop the guest in
    let k = -1;
    for (let i = 0; i < s.length - 12 && k < 0; i++) if (s.slice(i, i + 12).every((x) => Number(x.action.player) === 1)) k = i;
    assert.ok(k > 0, 'a P1 stretch of 12 actions');
    await play(0, k);

    // The guest's socket closes: the relay keeps the code, the room marks P2 away.
    await guest.close();
    await host.until(() => !host.guestBound, 5000, 'host unbinds the guest');
    assert.equal(me.client.presence.get(2), false, 'the host seat is told P2 left');
    const seen = guest.client.seq;
    await play(k, k + 5);
    await guest.connect(code);
    const cu = guest.received.findLast((m) => m.t === 'snapshot' || m.t === 'catch_up')!;
    assert.equal(cu.t, 'catch_up');
    assert.equal((cu as { results: unknown[] }).results.length, room.currentSeq - seen);
    await synced('guest rejoined');
    assert.equal(me.client.presence.get(2), true);
    await play(k + 5, k + 10);

    // The host's relay socket closes (tab network blip): the relay deletes the code and tells the guest.
    await host.close();
    await guest.until(() => guest.hostGone, 5000, 'guest told the host left');
    assert.equal(guest.connected, false);
    assert.equal(room.connectedPlayers().join(), '1', 'the room (in the host page) lives on; P2 is away');
    const old = code;
    code = await host.reopen();
    assert.notEqual(code, old, 'a new code');
    const seen2 = guest.client.seq;
    await play(k + 10, k + 12); // the host may act while the guest is away
    const stale = new RelayClientLink(url, { room: 'cf_g01', player: 2, token: TOKENS['2'], localEffect });
    links.push(stale);
    await assert.rejects(stale.connect(old), /Game not found/);
    await guest.connect(code);
    const cu2 = guest.received.findLast((m) => m.t === 'snapshot' || m.t === 'catch_up')!;
    assert.equal(cu2.t, 'catch_up');
    assert.equal((cu2 as { results: unknown[] }).results.length, room.currentSeq - seen2);
    await synced('guest joined the new code');

    await play(k + 12, s.length);
    await synced('end');
    for (const l of all()) assert.deepEqual(l.client.state, JSON.parse(JSON.stringify(room.state)), 'whole state equals the room');
    assert.ok(room.currentSeq >= 90);
    assert.deepEqual(logs.filter((l) => l.startsWith('WARN') && !l.includes('dropped a relay frame')), []);
  } finally {
    for (const w of raws) w.close();
    for (const l of links) await l.close();
    await thiefClose();
    await guest.close();
    await host.close();
    await relay?.close();
  }
});
