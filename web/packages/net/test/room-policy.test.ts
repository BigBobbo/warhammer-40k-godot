// Room policies on a toy phase (fast): the SQLite RoomStore (same contract as
// the memory store, restart from a database file), spectators (read-only,
// catch-up), and the turn timer / AFK policy (Godot T5-MP8 / P2-42) driven by
// a fake clock.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createContext, PhaseRegistry } from '@w40k/engine/core';
import type { Action, EngineContext, PhaseHandler, State } from '@w40k/engine/core';
import { SeedSource } from '@w40k/engine/rng';
import { Phase, UnitStatus } from '@w40k/engine/state';
import { InProcessLink, MemoryRoomStore, Room, SqliteRoomStore, TurnTimer, stateHashes, DEPLOYMENT_MAX_TIMEOUT_MS } from '../src/index.ts';
import type { RoomStore, StoredResult } from '../src/index.ts';
import { openNodeSqliteStore } from '../src/node-sqlite.ts';

type Dict = { [key: string]: any };

function toyPhase(phase: number, extra: Partial<PhaseHandler> = {}): PhaseHandler {
  return {
    phase,
    actionTypes: new Set(['ADD', 'END_TURN', 'END_MOVEMENT', 'END_DEPLOYMENT', 'DECLINE_WINDOW_STRATAGEM', 'PLACE_IN_RESERVES']),
    validate: () => ({ valid: true }),
    process: (_ctx, state, a: Action) => {
      const p = String(a.player);
      switch (a.type) {
        case 'ADD':
          return { success: true, changes: [{ op: 'set', path: `players.${p}.vp`, value: Number(state.players[p].vp) + Number(a.n ?? 1) }] };
        case 'END_TURN':
          return { success: true, changes: [{ op: 'set', path: 'meta.active_player', value: state.meta.active_player === 1 ? 2 : 1 }] };
        case 'END_MOVEMENT':
          return { success: true, changes: [{ op: 'set', path: 'meta.ended', value: Number(state.meta.ended ?? 0) + 1 }] };
        case 'DECLINE_WINDOW_STRATAGEM':
          return { success: true, changes: [{ op: 'set', path: 'phase_state.base._window_pending', value: {} }, { op: 'set', path: 'meta.declined', value: a.window_id }] };
        case 'PLACE_IN_RESERVES':
          return { success: true, changes: [{ op: 'set', path: `units.${String(a.unit_id)}.status`, value: UnitStatus.IN_RESERVES }] };
        default:
          return { success: true, changes: [] };
      }
    },
    ...extra,
  };
}

function toyState(phase: number = Phase.MOVEMENT, units: Dict = {}): State {
  return { meta: { phase, active_player: 1, battle_round: 1 }, players: { '1': { vp: 0 }, '2': { vp: 0 } }, units, factions: {}, board: {}, phase_log: [], history: [], phase_state: { base: { _window_pending: {} } } };
}

const ctxFor = (handler: PhaseHandler = toyPhase(Phase.MOVEMENT)): EngineContext => createContext({ registry: new PhaseRegistry([handler]), seeds: new SeedSource({ freshSeed: () => 1 }) });

function makeRoom(o: { store?: RoomStore; handler?: PhaseHandler; state?: State; spectators?: { token?: string; max?: number }; room?: string } = {}): Room {
  return Room.create({ room: o.room ?? 'toy', ctx: ctxFor(o.handler), state: o.state ?? toyState(), tokens: { '1': 'a', '2': 'b' }, store: o.store, rngSeeds: 'none', snapshotEvery: 3, keepResults: 2, spectators: o.spectators });
}

function seats(room: Room): [InProcessLink, InProcessLink] {
  const a = new InProcessLink(room, { player: 1, token: 'a' });
  const b = new InProcessLink(room, { player: 2, token: 'b' });
  assert.ok(a.connect() && b.connect());
  return [a, b];
}

/** P1 adds, ends its turn, P2 adds, ends — `n` times. */
function playSome(a: InProcessLink, b: InProcessLink, n: number): void {
  for (let i = 0; i < n; i++) {
    a.client.submit({ type: 'ADD', n: i + 1 });
    a.client.submit({ type: 'END_TURN' });
    b.client.submit({ type: 'ADD', n: 2 });
    b.client.submit({ type: 'END_TURN' });
  }
  assert.deepEqual([...a.client.rejections, ...b.client.rejections], []);
}

// ── SQLite store ────────────────────────────────────────────────────────

test('SqliteRoomStore keeps the RoomStore contract of the memory store', () => {
  const stores: RoomStore[] = [new MemoryRoomStore(), openNodeSqliteStore(':memory:')];
  const outs = stores.map((store) => {
    const room = makeRoom({ store });
    const [a, b] = seats(room);
    playSome(a, b, 2); // 8 results, snapshots at 3 and 6
    const snap = store.latestSnapshot('toy')!;
    const after = store.resultsAfter('toy', 0).map((e: StoredResult) => e.result.seq);
    assert.throws(() => store.createRoom({ room: 'toy', tokens: {}, config: {}, createdSeq: 0 }), /exists/);
    assert.throws(() => store.appendResult('toy', { result: { ...room.lastResult(), seq: 42 }, roomState: {} }), /out of order/);
    assert.equal(store.loadRoom('nope'), null);
    assert.equal(store.latestSnapshot('nope'), null);
    return { snapSeq: snap.seq, snapState: snap.state, roomState: snap.roomState, after, rec: store.loadRoom('toy'), all: store.resultsAfter('toy', 6) };
  });
  assert.equal(outs[0].snapSeq, 6);
  assert.deepEqual(outs[0].after, [7, 8], 'trimmed at the snapshot');
  assert.deepEqual(outs[1], outs[0], 'SQLite returns exactly what the memory store does');
  (stores[1] as SqliteRoomStore).close();
});

test('SqliteRoomStore keeps only the latest snapshot(s) per room, rooms are independent', () => {
  const store = openNodeSqliteStore(':memory:', { keepSnapshots: 2 });
  const r1 = makeRoom({ store, room: 'r1' });
  const r2 = makeRoom({ store, room: 'r2' });
  const [a, b] = seats(r1);
  playSome(a, b, 3); // 12 results: snapshots 0,3,6,9,12
  const count = (room: string): number => Number((store.db.prepare('SELECT COUNT(*) AS n FROM net_snapshots WHERE room = ?').get(room) as Dict).n);
  assert.equal(count('r1'), 2);
  assert.equal(store.latestSnapshot('r1')!.seq, 12);
  assert.equal(count('r2'), 1);
  assert.equal(store.latestSnapshot('r2')!.seq, 0);
  assert.equal(r2.currentSeq, 0);
  store.close();
});

test('server restart on SQLite: the database file is reopened, the room restored and play continues equal to an uninterrupted room', () => {
  const dir = mkdtempSync(join(tmpdir(), 'w40k-net-'));
  try {
    const file = join(dir, 'rooms.db');
    const store = openNodeSqliteStore(file);
    const room = makeRoom({ store });
    const [a, b] = seats(room);
    playSome(a, b, 2);
    a.client.submit({ type: 'ADD', n: 9 }); // seq 9: one result after the seq-9 snapshot? (3,6,9) -> none after
    a.client.submit({ type: 'END_TURN' }); // seq 10: one stored result after the snapshot
    const seq = room.currentSeq;
    store.close(); // the process dies
    const store2 = openNodeSqliteStore(file);
    assert.equal(store2.resultsAfter('toy', store2.latestSnapshot('toy')!.seq).length, 1);
    const back = Room.restore(store2, 'toy', () => ctxFor(), { rngSeeds: 'none', snapshotEvery: 3, keepResults: 2 });
    assert.equal(back.currentSeq, seq);
    assert.deepEqual(back.state, JSON.parse(JSON.stringify(room.state)));
    // clients reconnect with their last seq and play on; a reference room that never died plays the same
    const ref = makeRoom();
    const [ra, rb] = seats(ref);
    playSome(ra, rb, 2);
    ra.client.submit({ type: 'ADD', n: 9 });
    ra.client.submit({ type: 'END_TURN' });
    const a2 = new InProcessLink(back, { player: 1, token: 'a' });
    const b2 = new InProcessLink(back, { player: 2, token: 'b' });
    a2.client.state = a.client.state;
    a2.client.seq = a.client.seq;
    b2.client.state = b.client.state;
    b2.client.seq = b.client.seq;
    assert.ok(a2.connect() && b2.connect());
    assert.equal(a2.received[0].t, 'catch_up');
    for (const [x, y] of [[b2, rb], [a2, ra]] as const) {
      y.client.submit({ type: 'ADD', n: 4 });
      y.client.submit({ type: 'END_TURN' });
      x.client.submit({ type: 'ADD', n: 4 });
      x.client.submit({ type: 'END_TURN' });
    }
    assert.deepEqual(stateHashes(back.state), stateHashes(ref.state));
    assert.deepEqual(a2.client.hashes(), stateHashes(back.state));
    assert.deepEqual(b2.client.desyncs, []);
    store2.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ── spectators ──────────────────────────────────────────────────────────

test('spectators: off by default, token and cap checked; they get the snapshot, every result, presence and notes', () => {
  const off = makeRoom();
  const nope = new InProcessLink(off, { player: 0, token: '', spectator: { id: 'w1' } });
  assert.equal(nope.connect(), false);
  assert.deepEqual(nope.client.errors, ['this room has no spectators']);

  const room = makeRoom({ spectators: { token: 'watch-me', max: 1 } });
  const bad = new InProcessLink(room, { player: 0, token: '', spectator: { id: 'w1', token: 'wrong' } });
  assert.equal(bad.connect(), false);
  assert.deepEqual(bad.client.errors, ['bad spectator token']);
  const w = new InProcessLink(room, { player: 0, token: '', spectator: { id: 'w1', token: 'watch-me' } });
  assert.ok(w.connect());
  const full = new InProcessLink(room, { player: 0, token: '', spectator: { id: 'w2', token: 'watch-me' } });
  assert.equal(full.connect(), false);
  assert.deepEqual(full.client.errors, ['spectator limit reached']);
  assert.equal(w.received[0].t, 'snapshot');
  assert.equal((w.received[0] as Dict).player, 0);

  const [a, b] = seats(room);
  assert.equal(w.client.presence.get(1), true);
  playSome(a, b, 1);
  b.client.note('gl hf');
  assert.equal(w.client.seq, room.currentSeq);
  assert.deepEqual(w.client.hashes(), stateHashes(room.state));
  assert.deepEqual(w.client.state, JSON.parse(JSON.stringify(room.state)));
  assert.deepEqual(w.client.notes, [{ player: 2, text: 'gl hf' }]);
  assert.deepEqual(room.spectatorIds(), ['w1']);
});

test('spectators are read-only: actions refused, nothing changes; a dropped spectator catches up', () => {
  const room = makeRoom({ spectators: {} });
  const [a, b] = seats(room);
  const w = new InProcessLink(room, { player: 1, token: 'a', spectator: { id: 'w' } });
  assert.ok(w.connect());
  w.client.submit({ type: 'ADD', n: 100, player: 1 }, 'x');
  assert.deepEqual(w.client.rejections, [{ actionType: 'ADD', reason: 'spectators cannot act', ref: 'x' }]);
  assert.equal(room.currentSeq, 0);
  w.client.note('hi');
  assert.deepEqual(a.client.notes, [], 'spectators cannot post to the game log');
  w.kill();
  assert.deepEqual(room.spectatorIds(), []);
  a.client.submit({ type: 'ADD' }); // seq 1 (keepResults 2)
  assert.ok(w.connect());
  assert.equal(w.received.at(-1)!.t, 'catch_up');
  assert.deepEqual(w.client.hashes(), stateHashes(room.state));
  w.kill();
  playSome(a, b, 1); // 4 more: seq 1 falls out of the kept log
  assert.ok(w.connect());
  assert.equal(w.received.at(-1)!.t, 'snapshot');
  assert.equal((w.received.at(-1) as Dict).reason, 'rejoin');
  assert.deepEqual(w.client.hashes(), stateHashes(room.state));
  w.client.receive({ ...(room.lastResult()), seq: room.currentSeq + 5 });
  assert.equal(w.client.desyncs.at(-1)!.kind, 'gap');
  assert.equal(w.received.at(-1)!.t, 'snapshot', 'a spectator may ask for a resync');
});

// ── turn timer / AFK ────────────────────────────────────────────────────

function clock(): { now: number; fn: () => number } {
  const c = { now: 1_000_000, fn: () => c.now };
  return c;
}

test('turn timer: 90 s, warnings 30/15/10/5 each once, restart on every action', () => {
  const room = makeRoom();
  const [a] = seats(room);
  const c = clock();
  const t = new TurnTimer(room, { clock: c.fn });
  t.start();
  assert.equal(t.deadline, c.now + 90_000);
  assert.deepEqual(a.client.timer, { t: 'timer', player: 1, deadline: c.now + 90_000 });
  const warnings = (): number[] => a.received.filter((m) => m.t === 'timer' && (m as Dict).warning !== undefined).map((m) => (m as Dict).warning);
  for (const left of [40, 30, 29, 20, 15, 12, 10, 9, 6, 5, 3, 1]) {
    c.now = t.deadline - left * 1000;
    assert.equal(t.tick(), null);
  }
  assert.deepEqual(warnings(), [30, 15, 10, 5]);
  // a jump straight to 8 s left after a restart announces only the smallest crossed threshold
  a.client.submit({ type: 'ADD' });
  assert.equal(t.deadline, c.now + 90_000, 'an action restarts the timer');
  c.now = t.deadline - 8_000;
  t.tick();
  assert.deepEqual(warnings(), [30, 15, 10, 5, 10]);
});

test('AFK: first timeout auto-ends the phase as the active player (auto_timeout, by the room); the second consecutive one ends the game', () => {
  const store = new MemoryRoomStore();
  const room = makeRoom({ store });
  const [a, b] = seats(room);
  const c = clock();
  const t = new TurnTimer(room, { clock: c.fn });
  t.start();
  c.now = t.deadline;
  const r1 = t.tick()!;
  assert.deepEqual({ player: r1.player, outcome: r1.outcome, consecutive: r1.consecutive, actions: r1.actions }, { player: 1, outcome: 'auto_end', consecutive: 1, actions: ['END_MOVEMENT'] });
  const res = room.lastResult();
  assert.deepEqual({ by: res.by, action: res.action }, { by: 0, action: { type: 'END_MOVEMENT', player: 1, auto_timeout: true } });
  assert.equal(b.client.timer!.autoEnded, 'MOVEMENT');
  assert.equal(t.consecutive, 1, "the room's own auto action does not clear the count");
  assert.equal(t.deadline, c.now + 90_000);
  c.now = t.deadline;
  const r2 = t.tick()!;
  assert.equal(r2.outcome, 'game_over');
  assert.deepEqual(room.gameOver, { winner: 2, reason: 'turn_timeout' });
  assert.deepEqual(a.client.gameOver, { winner: 2, reason: 'turn_timeout' });
  assert.equal(t.running, false);
  assert.equal(t.tick(), null);
  a.client.submit({ type: 'ADD' });
  assert.match(a.client.rejections.at(-1)!.reason, /game over \(turn_timeout\)/);
  // the game over survives a restart and is in the snapshot a rejoining client gets
  const back = Room.restore(store, 'toy', () => ctxFor(), { rngSeeds: 'none' });
  assert.deepEqual(back.gameOver, { winner: 2, reason: 'turn_timeout' });
  const late = new InProcessLink(back, { player: 2, token: 'b' });
  assert.ok(late.connect());
  assert.deepEqual(late.client.gameOver, { winner: 2, reason: 'turn_timeout' });
});

test("AFK: a seat's own action clears the consecutive count; resetCountOn 'any-action' is Godot's behaviour (its auto action clears it too)", () => {
  for (const mode of ['seat-actions', 'any-action'] as const) {
    const room = makeRoom();
    const [a] = seats(room);
    const c = clock();
    const t = new TurnTimer(room, { clock: c.fn, resetCountOn: mode });
    t.start();
    c.now = t.deadline;
    t.tick();
    if (mode === 'seat-actions') {
      a.client.submit({ type: 'ADD' });
      assert.equal(t.consecutive, 0);
    }
    c.now = t.deadline;
    const r = t.tick()!;
    assert.equal(r.outcome, 'auto_end', mode);
    assert.equal(room.gameOver, null, mode);
  }
});

test('AFK: a pending stratagem window is declined for its decider (waited on even out of turn); a follow-up only re-arms', () => {
  const state = toyState();
  state.phase_state.base._window_pending = { player: 2, window_id: 'w_overwatch' };
  const room = makeRoom({ state });
  const [a] = seats(room);
  const c = clock();
  const t = new TurnTimer(room, { clock: c.fn });
  t.start();
  assert.equal(t.waitingOn(), 2);
  assert.equal(a.client.timer!.player, 2);
  c.now = t.deadline;
  const r = t.tick()!;
  assert.deepEqual({ player: r.player, outcome: r.outcome }, { player: 2, outcome: 'declined_window' });
  assert.deepEqual(room.lastResult().action, { type: 'DECLINE_WINDOW_STRATAGEM', player: 2, window_id: 'w_overwatch', auto_timeout: true });
  assert.equal(room.state.meta.declined, 'w_overwatch');
  assert.equal(t.waitingOn(), 1);
  // a follow-up (decider set, no window): nothing generic to submit
  room.state.phase_state.base._window_pending = { player: 2 };
  const seq = room.currentSeq;
  c.now = t.deadline;
  const f = t.tick()!;
  assert.equal(f.outcome, 'game_over', 'second consecutive timeout');
  assert.equal(room.currentSeq, seq);
});

test('AFK: phase hooks (afkPlayer / timeoutAction) override who is waited on and the auto action; null re-arms', () => {
  const handler = toyPhase(Phase.MOVEMENT, { afkPlayer: () => 2, timeoutAction: () => null } as Partial<PhaseHandler>);
  const room = makeRoom({ handler });
  seats(room);
  const c = clock();
  const t = new TurnTimer(room, { clock: c.fn, maxConsecutiveTimeouts: 3 });
  t.start();
  assert.equal(t.waitingOn(), 2);
  c.now = t.deadline;
  const r = t.tick()!;
  assert.deepEqual({ player: r.player, outcome: r.outcome, actions: r.actions }, { player: 2, outcome: 'rearm', actions: [] });
  assert.equal(room.currentSeq, 0);
  assert.ok(t.running);
});

test('AFK in DEPLOYMENT: 120 s + 15 s per unit (capped at 300 s); the timed-out player\'s undeployed units go to Strategic Reserves', () => {
  const u = (owner: number, status: number, more: Dict = {}): Dict => ({ owner, status, ...more });
  const units: Dict = {
    A1: u(1, UnitStatus.UNDEPLOYED),
    A2: u(1, UnitStatus.DEPLOYED),
    A3: u(1, UnitStatus.UNDEPLOYED, { embarked_in: 'A4' }),
    A4: u(1, UnitStatus.UNDEPLOYED),
    A5: u(1, UnitStatus.UNDEPLOYED, { attached_to: 'A1' }),
    B1: u(2, UnitStatus.UNDEPLOYED),
  };
  const room = makeRoom({ handler: toyPhase(Phase.DEPLOYMENT), state: toyState(Phase.DEPLOYMENT, units) });
  const [a] = seats(room);
  const c = clock();
  const t = new TurnTimer(room, { clock: c.fn });
  t.start();
  assert.equal(t.deadline - c.now, 120_000 + 4 * 15_000, 'units not embarked / attached, both players (Godot counts every unit)');
  c.now = t.deadline - 60_000;
  t.tick();
  assert.equal(a.client.timer!.warning, 60, 'deployment warns at 60 s too');
  c.now = t.deadline;
  const r = t.tick()!;
  assert.deepEqual({ outcome: r.outcome, actions: r.actions }, { outcome: 'auto_deploy', actions: ['PLACE_IN_RESERVES', 'PLACE_IN_RESERVES'] });
  assert.deepEqual(Object.fromEntries(Object.entries(room.state.units as Dict).map(([k, v]) => [k, v.status])), { A1: UnitStatus.IN_RESERVES, A2: UnitStatus.DEPLOYED, A3: UnitStatus.UNDEPLOYED, A4: UnitStatus.IN_RESERVES, A5: UnitStatus.UNDEPLOYED, B1: UnitStatus.UNDEPLOYED });
  c.now = t.deadline;
  assert.equal(t.tick()!.outcome, 'auto_deploy', 'deployment never ends the game on timeouts');
  const big: Dict = {};
  for (let i = 0; i < 30; i++) big[`U${i}`] = u(1, UnitStatus.UNDEPLOYED);
  const r2 = makeRoom({ handler: toyPhase(Phase.DEPLOYMENT), state: toyState(Phase.DEPLOYMENT, big) });
  assert.equal(new TurnTimer(r2, { clock: c.fn }).timeoutForCurrentPhase(), DEPLOYMENT_MAX_TIMEOUT_MS);
});
