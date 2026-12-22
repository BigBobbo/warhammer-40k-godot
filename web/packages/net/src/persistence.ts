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

/** The synchronous key-value API a KvRoomStore writes to (window.localStorage, or a Map in tests). */
export interface SyncKv {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

/**
 * RoomStore over a synchronous key-value store: a host page keeps its room in
 * localStorage so a reload / crash resumes the game (Room.restore). Keys:
 * `<prefix><room>:record | :snap | :results`. Results after the last snapshot
 * are one JSON array (bounded by the room's snapshotEvery).
 */
export class KvRoomStore implements RoomStore {
  private readonly kv: SyncKv;
  private readonly prefix: string;

  constructor(kv: SyncKv, prefix = 'w40k-net:') {
    this.kv = kv;
    this.prefix = prefix;
  }

  private key(room: string, part: string): string {
    return `${this.prefix}${room}:${part}`;
  }

  private read<T>(room: string, part: string): T | null {
    const raw = this.kv.getItem(this.key(room, part));
    return raw === null ? null : (JSON.parse(raw) as T);
  }

  private write(room: string, part: string, v: unknown): void {
    this.kv.setItem(this.key(room, part), JSON.stringify(v));
  }

  createRoom(rec: RoomRecord): void {
    if (this.kv.getItem(this.key(rec.room, 'record')) !== null) throw new Error(`room ${rec.room} exists`);
    this.write(rec.room, 'record', rec);
    this.write(rec.room, 'results', []);
  }

  loadRoom(room: string): RoomRecord | null {
    return this.read<RoomRecord>(room, 'record');
  }

  saveSnapshot(room: string, snap: SnapshotRecord): void {
    this.write(room, 'snap', snap);
  }

  latestSnapshot(room: string): SnapshotRecord | null {
    return this.read<SnapshotRecord>(room, 'snap');
  }

  appendResult(room: string, entry: StoredResult): void {
    const list = this.read<StoredResult[]>(room, 'results') ?? [];
    if (list.length > 0 && list[list.length - 1].result.seq + 1 !== entry.result.seq) throw new Error(`room ${room}: result ${entry.result.seq} out of order`);
    list.push(entry);
    this.write(room, 'results', list);
  }

  resultsAfter(room: string, afterSeq: number): StoredResult[] {
    return (this.read<StoredResult[]>(room, 'results') ?? []).filter((r) => r.result.seq > afterSeq);
  }

  trimResults(room: string, uptoSeq: number): void {
    this.write(room, 'results', (this.read<StoredResult[]>(room, 'results') ?? []).filter((r) => r.result.seq > uptoSeq));
  }

  /** Forget a room (a finished or abandoned game). */
  deleteRoom(room: string): void {
    for (const part of ['record', 'snap', 'results']) this.kv.removeItem(this.key(room, part));
  }
}
