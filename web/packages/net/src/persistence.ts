// Where a Room keeps what it needs to survive a restart: its creation record,
// periodic full snapshots, and every result after the latest snapshot. A
// SQLite store (sqlite-store.ts) implements the same interface; MemoryRoomStore is
// the in-process one (tests, single-process servers).

import type { Dict, ResultMessage } from './protocol.ts';

export interface RoomRecord {
  room: string;
  /** Seat tokens (player -> secret the client presents in `hello`). */
  tokens: { [player: string]: string };
  /** Opaque room settings the server needs to rebuild the engine context (army ids, seeds, seat types). */
  config: Dict;
  createdSeq: number;
}

export interface SnapshotRecord {
  seq: number;
  /** The room's full state at `seq` (JSON). */
  state: Dict;
  /** The room's private bookkeeping at `seq` (rng stamping counter, ...). */
  roomState: Dict;
}

/** A broadcast result plus the room's private bookkeeping right after it (needed to resume dispatching after a restore). */
export interface StoredResult {
  result: ResultMessage;
  roomState: Dict;
}

export interface RoomStore {
  createRoom(rec: RoomRecord): void;
  loadRoom(room: string): RoomRecord | null;
  saveSnapshot(room: string, snap: SnapshotRecord): void;
  latestSnapshot(room: string): SnapshotRecord | null;
  appendResult(room: string, entry: StoredResult): void;
  /** Results with seq > afterSeq, in order. */
  resultsAfter(room: string, afterSeq: number): StoredResult[];
  /** Drop results with seq <= seq (after a snapshot made them redundant for restore). */
  trimResults(room: string, uptoSeq: number): void;
}

const copy = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

/** RoomStore in memory (values are JSON-copied in and out, like a database would). */
export class MemoryRoomStore implements RoomStore {
  private rooms = new Map<string, RoomRecord>();
  private snaps = new Map<string, SnapshotRecord>();
  private results = new Map<string, StoredResult[]>();

  createRoom(rec: RoomRecord): void {
    if (this.rooms.has(rec.room)) throw new Error(`room ${rec.room} exists`);
    this.rooms.set(rec.room, copy(rec));
    this.results.set(rec.room, []);
  }
  loadRoom(room: string): RoomRecord | null {
    const r = this.rooms.get(room);
    return r === undefined ? null : copy(r);
  }
  saveSnapshot(room: string, snap: SnapshotRecord): void {
    this.snaps.set(room, copy(snap));
  }
  latestSnapshot(room: string): SnapshotRecord | null {
    const s = this.snaps.get(room);
    return s === undefined ? null : copy(s);
  }
  appendResult(room: string, entry: StoredResult): void {
    const list = this.results.get(room) ?? [];
    if (list.length > 0 && list[list.length - 1].result.seq + 1 !== entry.result.seq) throw new Error(`room ${room}: result ${entry.result.seq} out of order`);
    list.push(copy(entry));
    this.results.set(room, list);
  }
  resultsAfter(room: string, afterSeq: number): StoredResult[] {
    return copy((this.results.get(room) ?? []).filter((r) => r.result.seq > afterSeq));
  }
  trimResults(room: string, uptoSeq: number): void {
    this.results.set(room, (this.results.get(room) ?? []).filter((r) => r.result.seq > uptoSeq));
  }
}
