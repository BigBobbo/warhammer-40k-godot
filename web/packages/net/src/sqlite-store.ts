// RoomStore on SQLite. The driver is injected (SqlDatabase: the synchronous
// subset node:sqlite's DatabaseSync and better-sqlite3 share), so this module
// stays free of Node imports; src/node-sqlite.ts opens a node:sqlite database.
//
// Schema (one database can hold many rooms):
//   net_rooms(room PK, record JSON)
//   net_snapshots(room, seq, state JSON, room_state JSON)   PK(room, seq)
//   net_results(room, seq, entry JSON)                      PK(room, seq)
// Only the latest `keepSnapshots` snapshots of a room are kept (default 1).
// Semantics match MemoryRoomStore (the shared contract test runs both).

import type { RoomRecord, RoomStore, SnapshotRecord, StoredResult } from './persistence.ts';

export interface SqlStatement {
  run(...params: unknown[]): unknown;
  get(...params: unknown[]): unknown;
  all(...params: unknown[]): unknown[];
}

export interface SqlDatabase {
  exec(sql: string): void;
  prepare(sql: string): SqlStatement;
  close(): void;
}

export interface SqliteStoreOptions {
  /** Snapshots kept per room (older ones deleted on save). Default 1. */
  keepSnapshots?: number;
}

type Row = { [k: string]: unknown };

export const SQLITE_SCHEMA = `
CREATE TABLE IF NOT EXISTS net_rooms (room TEXT PRIMARY KEY, record TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS net_snapshots (room TEXT NOT NULL, seq INTEGER NOT NULL, state TEXT NOT NULL, room_state TEXT NOT NULL, PRIMARY KEY (room, seq));
CREATE TABLE IF NOT EXISTS net_results (room TEXT NOT NULL, seq INTEGER NOT NULL, entry TEXT NOT NULL, PRIMARY KEY (room, seq));
`;

export class SqliteRoomStore implements RoomStore {
  readonly db: SqlDatabase;
  private readonly keepSnapshots: number;
  private readonly st: { [name: string]: SqlStatement };

  constructor(db: SqlDatabase, o: SqliteStoreOptions = {}) {
    this.db = db;
    this.keepSnapshots = Math.max(1, o.keepSnapshots ?? 1);
    db.exec('PRAGMA journal_mode = WAL;');
    db.exec(SQLITE_SCHEMA);
    this.st = {
      roomGet: db.prepare('SELECT record FROM net_rooms WHERE room = ?'),
      roomPut: db.prepare('INSERT INTO net_rooms (room, record) VALUES (?, ?)'),
      snapPut: db.prepare('INSERT OR REPLACE INTO net_snapshots (room, seq, state, room_state) VALUES (?, ?, ?, ?)'),
      snapLatest: db.prepare('SELECT seq, state, room_state FROM net_snapshots WHERE room = ? ORDER BY seq DESC LIMIT 1'),
      snapPrune: db.prepare('DELETE FROM net_snapshots WHERE room = ? AND seq NOT IN (SELECT seq FROM net_snapshots WHERE room = ? ORDER BY seq DESC LIMIT ?)'),
      resLast: db.prepare('SELECT MAX(seq) AS seq FROM net_results WHERE room = ?'),
      resPut: db.prepare('INSERT INTO net_results (room, seq, entry) VALUES (?, ?, ?)'),
      resAfter: db.prepare('SELECT entry FROM net_results WHERE room = ? AND seq > ? ORDER BY seq'),
      resTrim: db.prepare('DELETE FROM net_results WHERE room = ? AND seq <= ?'),
    };
  }

  createRoom(rec: RoomRecord): void {
    if (this.st.roomGet.get(rec.room) !== undefined) throw new Error(`room ${rec.room} exists`);
    this.st.roomPut.run(rec.room, JSON.stringify(rec));
  }

  loadRoom(room: string): RoomRecord | null {
    const r = this.st.roomGet.get(room) as Row | undefined;
    return r === undefined ? null : (JSON.parse(String(r.record)) as RoomRecord);
  }

  saveSnapshot(room: string, snap: SnapshotRecord): void {
    this.st.snapPut.run(room, snap.seq, JSON.stringify(snap.state), JSON.stringify(snap.roomState));
    this.st.snapPrune.run(room, room, this.keepSnapshots);
  }

  latestSnapshot(room: string): SnapshotRecord | null {
    const r = this.st.snapLatest.get(room) as Row | undefined;
    if (r === undefined) return null;
    return { seq: Number(r.seq), state: JSON.parse(String(r.state)), roomState: JSON.parse(String(r.room_state)) };
  }

  appendResult(room: string, entry: StoredResult): void {
    const last = (this.st.resLast.get(room) as Row | undefined)?.seq;
    if (last !== null && last !== undefined && Number(last) + 1 !== entry.result.seq) throw new Error(`room ${room}: result ${entry.result.seq} out of order`);
    this.st.resPut.run(room, entry.result.seq, JSON.stringify(entry));
  }

  resultsAfter(room: string, afterSeq: number): StoredResult[] {
    return this.st.resAfter.all(room, afterSeq).map((r) => JSON.parse(String((r as Row).entry)) as StoredResult);
  }

  trimResults(room: string, uptoSeq: number): void {
    this.st.resTrim.run(room, uptoSeq);
  }

  close(): void {
    this.db.close();
  }
}
