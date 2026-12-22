// The RoomStore contract for SQLite drivers: run by room-policy.test.ts on
// node:sqlite and by scripts/check-sqlite-driver.ts on better-sqlite3 (the
// driver server/ uses), so both are held to the same checks.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { InProcessLink, MemoryRoomStore, Room, SqliteRoomStore, stateHashes } from '../../src/index.ts';
import type { RoomStore, SqliteStoreOptions, StoredResult } from '../../src/index.ts';
import { ctxFor, makeRoom, playSome, seats } from './toy.ts';
import type { Dict } from './toy.ts';

/** Opens a SqliteRoomStore on a database path (':memory:' or a file). */
export type OpenSqlite = (path: string, o?: SqliteStoreOptions) => SqliteRoomStore;

/** The store returns exactly what MemoryRoomStore does over the same play (snapshots, trim, records, ordering checks). */
export function contractEqualsMemory(open: OpenSqlite): void {
  const stores: RoomStore[] = [new MemoryRoomStore(), open(':memory:')];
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
}

/** Only the latest `keepSnapshots` snapshots per room are kept; rooms are independent. */
export function snapshotPruning(open: OpenSqlite): void {
  const store = open(':memory:', { keepSnapshots: 2 });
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
}

/** A room on a database file survives a close/reopen (process restart) and plays on equal to an uninterrupted room. */
export function restartFromFile(open: OpenSqlite): void {
  const dir = mkdtempSync(join(tmpdir(), 'w40k-net-'));
  try {
    const file = join(dir, 'rooms.db');
    const store = open(file);
    const room = makeRoom({ store });
    const [a, b] = seats(room);
    playSome(a, b, 2);
    a.client.submit({ type: 'ADD', n: 9 }); // seq 9: one result after the seq-9 snapshot? (3,6,9) -> none after
    a.client.submit({ type: 'END_TURN' }); // seq 10: one stored result after the snapshot
    const seq = room.currentSeq;
    store.close(); // the process dies
    const store2 = open(file);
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
}

// ── spectators ──────────────────────────────────────────────────────────
