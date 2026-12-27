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
import { freshContext, loadOpening, localEffect } from '@w40k/net/test-support/cf-opening';
import { LegacyRelay } from '@w40k/net/test-support/legacy-relay';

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

/** Wait for `ok` (GuestGame's offline flag changes without a message: link.until would not re-check it). */
async function poll(ok: () => boolean, what: string, ms = 5000): Promise<void> {
  const end = Date.now() + ms;
  while (!ok()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 10));
  }
}

test("the guest's own socket drops: offline (the top bar), automatic reconnect catches up; Reconnect; leaving stops retrying", async () => {
  const relay = new LegacyRelay();
  const url = `ws://127.0.0.1:${await relay.start()}`;
  const opts: HostOptions = { roomId: 'g-off', tokens: { 1: 'host-tok', 2: 'guest-tok' }, relayUrl: url, kv: new MapKv(), ctxFor: () => freshContext(opening.source), localEffect, turnTimerS: 0 };
  const host = HostedGame.create(opts, cloneValue(opening.source.initialState), { bundle: 'cf_g01' });
  const seen: boolean[] = [];
  const guest = new GuestGame({ roomId: 'g-off', seat: 2, token: 'guest-tok', relayUrl: url, localEffect, onConnection: (off) => seen.push(off) });
  const drop = (): void => (guest.link as unknown as { ws: { close(c: number, r: string): void } }).ws.close(4000, 'network blip');
  try {
    await guest.join(await host.open());
    assert.equal(guest.offline, false);
    assert.deepEqual(seen, [], 'joining online is not a change');
    // automatic: the host plays on while the guest is away; the retry rejoins and catches up
    guest.retryMs = [50];
    drop();
    await poll(() => guest.offline, 'offline');
    const s = opening.script;
    let i = 0;
    while (Math.trunc(Number(s[i].action.player ?? host.room.state.meta.active_player)) === 1 && i < 5) {
      host.client.submit(s[i].action, `s${i}`);
      i++;
    }
    assert.ok(i > 0, 'the host played while the guest was offline');
    await poll(() => !guest.offline && guest.client.seq === host.room.currentSeq, 'back by itself, caught up');
    assert.deepEqual(seen, [true, false]);
    assert.deepEqual(guest.client.hashes(), stateHashes(host.room.state));
    assert.equal(guest.link.received.findLast((m) => m.t === 'snapshot' || m.t === 'catch_up')!.t, 'catch_up', 'the same client: a catch-up, not a fresh snapshot');
    // Reconnect (no automatic retry)
    guest.retryMs = [];
    drop();
    await poll(() => guest.offline, 'offline again');
    await new Promise((r) => setTimeout(r, 150));
    assert.equal(guest.offline, true, 'no automatic retry with retryMs []');
    assert.equal(await guest.reconnect(), true);
    assert.equal(guest.offline, false);
    assert.deepEqual(seen, [true, false, true, false]);
    // leaving: a drop after close() is not "offline" and nothing retries
    guest.retryMs = [20];
    await guest.close();
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(guest.offline, false);
    assert.equal(await guest.reconnect(), false, 'closed: no reconnect');
  } finally {
    await guest.close();
    await host.close();
    await relay.close();
  }
});

test("the host leaving is not the guest's own drop: no offline status, no retry (the host-gone panel's case)", async () => {
  const relay = new LegacyRelay();
  const url = `ws://127.0.0.1:${await relay.start()}`;
  const opts: HostOptions = { roomId: 'g-gone', tokens: { 1: 'host-tok', 2: 'guest-tok' }, relayUrl: url, kv: new MapKv(), ctxFor: () => freshContext(opening.source), localEffect, turnTimerS: 0 };
  const host = HostedGame.create(opts, cloneValue(opening.source.initialState), { bundle: 'cf_g01' });
  const seen: boolean[] = [];
  const guest = new GuestGame({ roomId: 'g-gone', seat: 2, token: 'guest-tok', relayUrl: url, localEffect, onConnection: (off) => seen.push(off) });
  try {
    guest.retryMs = [20];
    await guest.join(await host.open());
    await host.close();
    await guest.link.until(() => guest.link.hostGone, 5000, 'host gone');
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(guest.offline, false);
    assert.deepEqual(seen, []);
    assert.equal(await guest.reconnect(), false, 'the host is gone: Join again (a new code), not Reconnect');
  } finally {
    await guest.close();
    await host.close();
    await relay.close();
  }
});

test('a phone comes back: a live link is only asked (no drop for the host), a dead one that still looks open is replaced, an expired code is "host gone"', async () => {
  const relay = new LegacyRelay();
  relay.guestPingMs = 80;
  const url = `ws://127.0.0.1:${await relay.start()}`;
  const presence: boolean[] = [];
  const opts: HostOptions = { roomId: 'g-wake', tokens: { 1: 'host-tok', 2: 'guest-tok' }, relayUrl: url, kv: new MapKv(), ctxFor: () => freshContext(opening.source), localEffect, turnTimerS: 0, onMessage: (m) => void (m.t === 'presence' && m.player === 2 && presence.push(m.connected)) };
  const host = HostedGame.create(opts, cloneValue(opening.source.initialState), { bundle: 'cf_g01' });
  const seen: boolean[] = [];
  const guest = new GuestGame({ roomId: 'g-wake', seat: 2, token: 'guest-tok', relayUrl: url, localEffect, onConnection: (off) => seen.push(off) });
  try {
    const code = await host.open();
    await guest.join(code);
    presence.length = 0;
    assert.equal(await guest.wake(500), 'ok');
    assert.deepEqual([seen, presence], [[], []], 'a live link: neither side saw a drop');
    // the relay's socket for the guest dies without a close: the guest's link still reads as connected
    const old = relay.games.get(code)!.guest!;
    relay.dead.add(old);
    const s = opening.script;
    let i = 0;
    while (Math.trunc(Number(s[i].action.player ?? host.room.state.meta.active_player)) === 1 && i < 5) host.client.submit(s[i].action, `s${i++}`);
    assert.ok(i > 0 && guest.link.connected && !guest.offline && guest.client.seq < host.room.currentSeq, 'the guest missed the host\'s actions and does not know it');
    assert.equal(await guest.wake(100), 'reconnected');
    await poll(() => guest.client.seq === host.room.currentSeq, 'caught up');
    assert.deepEqual(guest.client.hashes(), stateHashes(host.room.state));
    assert.deepEqual(seen, [true, false]);
    assert.notEqual(relay.games.get(code)!.guest, old);
    // a live guest keeps its seat: a second one is told the game is full, and keeps trying without a close event
    const other = new GuestGame({ roomId: 'g-wake', seat: 2, token: 'guest-tok', relayUrl: url, localEffect });
    await assert.rejects(other.join(code), /Game is full/);
    await other.close();
    // the host left while the phone slept: its code is gone and no message said so
    relay.dead.add(relay.games.get(code)!.guest!);
    guest.retryMs = [];
    await host.close();
    await poll(() => !relay.games.has(code), 'the code is gone');
    assert.equal(await guest.wake(100), 'offline');
    assert.equal(guest.link.hostGone, true);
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
  assert.equal(g.started, false, 'an AI seat waits for START_GAME');
  g.begin();
  assert.equal(g.started, true, 'START_GAME done');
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

test('a mid-game state (a what-if branch: StartOptions.midGame) starts as it is — no START_GAME re-entering its phase — and plays on', () => {
  // the cf_g01 opening up to P1's Movement, mid-phase (a unit has moved), as a what-if hands it over
  const mid = opening.script.findIndex((e) => e.action.type === 'END_MOVEMENT');
  const src = LocalGame.create({ roomId: 'g-src', kv: new MapKv(), ctxFor: () => freshContext(opening.source), localEffect, humanSeats: [1, 2] }, cloneValue(opening.source.initialState), {});
  src.begin();
  for (const e of opening.script.slice(0, mid - 1)) assert.equal(src.room.submit(Math.trunc(Number(e.action.player ?? src.room.state.meta.active_player)), e.action).ok, true);
  const state = cloneValue(src.room.state);
  const hash = stateHashes(state);
  assert.equal(Number(state.meta.phase), 7, 'Movement');
  // midGame: the room takes the state as it is
  const kv = new MapKv();
  const g = LocalGame.create({ roomId: 'g-mid', kv, ctxFor: () => freshContext(opening.source, src.room.ctx.seeds), localEffect, humanSeats: [1, 2] }, cloneValue(state), {}, { midGame: true });
  assert.equal(g.started, true, 'a mid-game start is under way at seq 0: an AI seat to move must not wait for START_GAME');
  g.begin();
  assert.equal(g.room.currentSeq, 0, 'no START_GAME');
  assert.equal(g.started, true);
  assert.deepEqual(stateHashes(g.room.state), hash, 'the state is untouched');
  assert.deepEqual(JSON.parse(JSON.stringify(g.room.state)), JSON.parse(JSON.stringify(state)), 'phase locals included');
  for (const p of [1, 2]) assert.deepEqual(g.client(p).hashes(), hash, `P${p}'s snapshot`);
  // and plays on: the script's next actions are accepted, as in the source game
  for (const e of opening.script.slice(mid - 1, mid + 1)) {
    const p = Math.trunc(Number(e.action.player ?? g.room.state.meta.active_player));
    const seqBefore: number = g.room.currentSeq;
    g.client(p).submit(e.action);
    assert.equal(g.room.currentSeq, seqBefore + 1, `${String(e.action.type)}: ${JSON.stringify(g.client(p).rejections.at(-1))}`);
  }
  assert.equal(Number(g.room.state.meta.phase), 8, 'END_MOVEMENT took the game on to Shooting');
  // why not START_GAME: it re-enters the current phase. From P2's Command phase (entered: CP granted), the old path
  // runs the Command phase's entry again — the state is no longer the one handed over
  const cmd = opening.script.findIndex((e) => e.action.type === 'END_COMMAND' && Number(e.action.player) === 2);
  const src2 = LocalGame.create({ roomId: 'g-src2', kv: new MapKv(), ctxFor: () => freshContext(opening.source), localEffect, humanSeats: [1, 2] }, cloneValue(opening.source.initialState), {});
  src2.begin();
  for (const e of opening.script.slice(0, cmd)) assert.equal(src2.room.submit(Math.trunc(Number(e.action.player ?? src2.room.state.meta.active_player)), e.action).ok, true);
  const inCommand = cloneValue(src2.room.state);
  assert.deepEqual([Number(inCommand.meta.phase), Number(inCommand.meta.active_player)], [6, 2], "P2's Command phase");
  const viaStart = LocalGame.create({ roomId: 'g-start', kv: new MapKv(), ctxFor: () => freshContext(opening.source), localEffect, humanSeats: [1, 2] }, cloneValue(inCommand), {});
  viaStart.begin();
  // (the hashed state happens to come out equal here; the phase's locals do not: entry resets them — window queue,
  // pending window, the Command phase's newly drawn missions and RNG — which a game mid-phase still needs)
  const sources = (viaStart.room.lastResult() as unknown as { batches: Array<{ source: string; changes: Array<{ path: string }> }> }).batches;
  assert.equal(viaStart.room.currentSeq, 1, 'a START_GAME result');
  assert.ok(sources.some((b) => b.source === 'phase_enter' && b.changes.some((c) => c.path === 'phase_state.command')), 'START_GAME re-ran the Command phase entry (its locals reset)');
  const viaMid = LocalGame.create({ roomId: 'g-mid2', kv: new MapKv(), ctxFor: () => freshContext(opening.source), localEffect, humanSeats: [1, 2] }, cloneValue(inCommand), {}, { midGame: true });
  viaMid.begin();
  assert.equal(viaMid.room.currentSeq, 0, 'midGame: no START_GAME');
  assert.deepEqual(JSON.parse(JSON.stringify(viaMid.room.state)), JSON.parse(JSON.stringify(inCommand)), 'midGame: the whole state (phase locals included) as handed over');
});

test('LocalOptions.gate (PlayDeps.hooks.gate, the tutorial): a refused action never reaches the room; the seat gets a rejected message; the rest plays on', () => {
  const s = opening.script;
  const blocked = String(s[0].action.type);
  const msgs: Array<[number, string]> = [];
  let allow = false;
  const g = LocalGame.create({ roomId: 'g-gate', kv: new MapKv(), ctxFor: () => freshContext(opening.source), localEffect, humanSeats: [1, 2], onMessage: (p, m) => void msgs.push([p, m.t]), gate: (seat, a) => (!allow && String(a.type) === blocked ? `Not that one — P${seat}` : null) }, cloneValue(opening.source.initialState), {});
  g.begin();
  const p = Math.trunc(Number(s[0].action.player ?? g.room.state.meta.active_player));
  const seq0 = g.room.currentSeq;
  g.client(p).submit(s[0].action, 'ui1');
  assert.equal(g.room.currentSeq, seq0, 'the room did not see it');
  assert.deepEqual(g.client(p).rejections.at(-1), { actionType: blocked, reason: `Not that one — P${p}`, ref: 'ui1' });
  assert.ok(msgs.some(([q, t]) => q === p && t === 'rejected'), 'the seat was told (onMessage)');
  allow = true;
  g.client(p).submit(s[0].action);
  assert.equal(g.room.currentSeq, seq0 + 1, `allowed now: ${JSON.stringify(g.client(p).rejections.at(-1))}`);
});

test('P2-41 continue in single-player (StartOptions.continueFrom): the room goes on at its result, decisions and dice stream included', () => {
  const s = opening.script;
  const step = (g: LocalGame, i: number): void => {
    const p = Math.trunc(Number(s[i].action.player ?? g.room.state.meta.active_player));
    const before = g.room.currentSeq;
    g.client(p).submit(s[i].action);
    assert.equal(g.room.currentSeq, before + 1, `script ${i}: ${JSON.stringify(g.client(p).rejections.at(-1))}`);
  };
  // the reference: one room plays 60 actions
  const ref = LocalGame.create({ roomId: 'ref', kv: new MapKv(), ctxFor: () => freshContext(opening.source), localEffect, humanSeats: [1, 2] }, cloneValue(opening.source.initialState), { bundle: 'cf_g01' });
  ref.begin();
  for (let i = 0; i < 60; i++) step(ref, i);
  // the online room (stored under its id) plays 30, then the game goes on on this device under the same id
  const kv = new MapKv();
  const logs: string[] = [];
  const online = LocalGame.create({ roomId: 'g-online', kv, ctxFor: () => freshContext(opening.source), localEffect, humanSeats: [1, 2] }, cloneValue(opening.source.initialState), { bundle: 'cf_g01', mode: 'host' });
  online.begin();
  for (let i = 0; i < 30; i++) step(online, i);
  const seq = online.room.currentSeq;
  const hashAt = stateHashes(online.room.state);
  const opts = { roomId: 'g-online', kv, ctxFor: () => freshContext(opening.source), localEffect, humanSeats: [1], logger: { info: (m: string) => logs.push(m), warn: (m: string) => logs.push(`WARN ${m}`) } };
  const g = LocalGame.create(opts, cloneValue(online.room.state), { bundle: 'cf_g01', mode: 'vs_ai' }, { midGame: true, continueFrom: { seq, roomState: online.room.roomState() } });
  online.close();
  assert.equal(g.room.currentSeq, seq, 'the room goes on at the online game\'s result (no START_GAME)');
  assert.ok(g.started, 'an AI seat does not wait for a START_GAME');
  assert.deepEqual(stateHashes(g.room.state), hashAt);
  assert.equal((JSON.parse(kv.getItem('w40k-net:g-online:record')!) as { config: { mode: string } }).config.mode, 'vs_ai', 'the stored room is replaced: Resume reopens the continued game');
  assert.ok(logs.some((l) => l.includes(`continues the online game at seq ${seq}`)), logs.join('\n'));
  g.connect();
  for (const q of [1, 2]) assert.deepEqual(g.client(q).hashes(), hashAt, `seat ${q} gets the snapshot at #${seq}`);
  for (let i = 30; i < 60; i++) step(g, i);
  assert.deepEqual(stateHashes(g.room.state), stateHashes(ref.room.state), 'the rest of the game plays as in one room (the dice stream goes on)');
  g.close();
  const back = LocalGame.resume(opts)!;
  assert.equal(back.room.currentSeq, ref.room.currentSeq, 'a reload resumes the continued game');
  assert.deepEqual(stateHashes(back.room.state), stateHashes(ref.room.state));
  ref.close();
});
