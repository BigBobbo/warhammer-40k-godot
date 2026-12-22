// Online play as the app runs it (src/core/online.ts), on the cf_g01 opening: the host page
// creates the Room (stored in localStorage), opens the relay and plays P1; the guest joins
// with the code and plays P2. Mid-game the host page reloads: its Room comes back from
// localStorage (resume), re-opens the relay with a new code, the guest joins it and catches
// up. Every hash equals the room's; the guest's surrender ends the game for both.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cloneValue } from '@w40k/engine/core';
import { stateHashes } from '@w40k/net';
import { GuestGame, HostedGame, LocalGame } from '../src/core/online.ts';
import type { HostOptions } from '../src/core/online.ts';
import { freshContext, loadOpening, localEffect } from '../../../packages/net/test/support/cf-opening.ts';
import { LegacyRelay } from '../../../packages/net/test/support/legacy-relay.ts';

const opening = loadOpening();

class MapKv {
  readonly m = new Map<string, string>();
  getItem(k: string): string | null {
    return this.m.get(k) ?? null;
  }
  setItem(k: string, v: string): void {
    this.m.set(k, String(v));
  }
  removeItem(k: string): void {
    this.m.delete(k);
  }
}

test('host page + guest over the relay: play, host reload resumes from localStorage with a new code, surrender', async () => {
  const relay = new LegacyRelay();
  const url = `ws://127.0.0.1:${await relay.start()}`;
  const kv = new MapKv();
  const logs: string[] = [];
  const opts: HostOptions = { roomId: 'g-test', tokens: { 1: 'host-tok', 2: 'guest-tok' }, relayUrl: url, kv, ctxFor: () => freshContext(opening.source), localEffect, turnTimerS: 0, logger: { info: (m) => logs.push(m), warn: (m) => logs.push(`WARN ${m}`) } };
  let host = HostedGame.create(opts, cloneValue(opening.source.initialState), { bundle: 'cf_g01' });
  const guest = new GuestGame({ roomId: 'g-test', seat: 2, token: 'guest-tok', relayUrl: url, localEffect });
  try {
    assert.ok(kv.m.has('w40k-net:g-test:record'), 'the room is stored in localStorage');
    let code = await host.open();
    await guest.join(code);
    const s = opening.script;
    const play = async (from: number, to: number): Promise<void> => {
      for (let i = from; i < to; i++) {
        const e = s[i];
        const p = Math.trunc(Number(e.action.player ?? host.room.state.meta.active_player));
        const before = host.room.currentSeq;
        if (p === 1) host.client.submit(e.action, `s${i}`);
        else {
          guest.client.submit(e.action, `s${i}`);
          await guest.link.until(() => guest.client.seq === before + 1 || guest.client.rejections.length > 0, 10_000, `script ${i}`);
        }
        assert.equal(host.room.currentSeq, before + 1, `script ${i} ${e.action.type}: ${JSON.stringify([...host.client.rejections, ...guest.client.rejections].at(-1))}`);
        await guest.link.until(() => guest.client.seq === host.room.currentSeq, 10_000, `guest at ${host.room.currentSeq}`);
        assert.deepEqual(guest.client.hashes(), stateHashes(host.room.state), `script ${i}`);
        assert.deepEqual(host.client.hashes(), stateHashes(host.room.state), `script ${i}`);
      }
    };
    await play(0, 40);

    // The host page reloads: everything in memory is gone but localStorage.
    const seqBefore = host.room.currentSeq;
    const hashBefore = stateHashes(host.room.state);
    await host.close();
    await guest.link.until(() => guest.link.hostGone, 5000, 'guest told the host left');
    host = HostedGame.resume(opts)!;
    assert.ok(host !== null, 'resumed from localStorage');
    assert.equal(host.room.currentSeq, seqBefore);
    assert.deepEqual(stateHashes(host.room.state), hashBefore);
    assert.deepEqual(host.client.hashes(), hashBefore, 'the host seat got its snapshot');
    const old = code;
    code = await host.open();
    assert.notEqual(code, old);
    await guest.join(code);
    assert.equal(guest.link.received.findLast((m) => m.t === 'snapshot' || m.t === 'catch_up')!.t, 'catch_up');
    await play(40, 80);

    // The guest surrenders.
    guest.concede();
    await guest.link.until(() => guest.client.gameOver !== null, 5000, 'game over at the guest');
    assert.deepEqual(host.room.gameOver, { winner: 1, reason: 'concede' });
    assert.deepEqual(host.client.gameOver, { winner: 1, reason: 'concede' });
    assert.deepEqual(logs.filter((l) => l.startsWith('WARN')), []);
    assert.equal(HostedGame.resume({ ...opts, roomId: 'nope' }), null);
  } finally {
    await guest.close();
    await host.close();
    await relay.close();
  }
});

test('hot-seat on one device (LocalGame): both seats play, the game waits on the right seat, a reload resumes it, surrender', () => {
  const kv = new MapKv();
  const seen: { [p: number]: number } = { 1: 0, 2: 0 };
  const opts = { roomId: 'local-1', kv, ctxFor: () => freshContext(opening.source), localEffect, humanSeats: [1, 2], onMessage: (p: number) => void (seen[p] += 1) };
  let g = LocalGame.create(opts, cloneValue(opening.source.initialState), { bundle: 'cf_g01' });
  assert.equal(g.room.currentSeq, 0, 'not started before begin()');
  g.begin();
  const s = opening.script;
  for (let i = 0; i < 60; i++) {
    const p = Math.trunc(Number(s[i].action.player ?? g.room.state.meta.active_player));
    const before: number = g.room.currentSeq;
    g.client(p).submit(s[i].action);
    assert.equal(g.room.currentSeq, before + 1, `script ${i}: ${JSON.stringify(g.client(p).rejections.at(-1))}`);
    for (const q of [1, 2]) assert.deepEqual(g.client(q).hashes(), stateHashes(g.room.state));
    assert.ok([1, 2].includes(g.waitingOn()));
  }
  assert.ok(seen[1] > 60 && seen[2] > 60, 'both seats follow the game');
  const hash = stateHashes(g.room.state);
  g.close();
  g = LocalGame.resume(opts)!;
  g.begin();
  assert.deepEqual(stateHashes(g.room.state), hash, 'resumed from localStorage');
  assert.deepEqual(g.client(2).hashes(), hash);
  assert.equal(g.room.lastResult().rng !== undefined, true, 'results share the seed source (an AI seat replays them)');
  g.concede(2);
  assert.deepEqual(g.room.gameOver, { winner: 1, reason: 'concede' });
  assert.equal(LocalGame.resume({ ...opts, roomId: 'nope' }), null);
});
