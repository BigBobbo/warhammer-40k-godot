// Open a SqliteRoomStore on Node's built-in SQLite (node:sqlite, Node >= 22.5;
// experimental in Node 22: importing it prints an ExperimentalWarning). Kept
// out of the package index so browser bundles never import node:sqlite; a
// server using better-sqlite3 instead passes its Database to SqliteRoomStore.
import { DatabaseSync } from 'node:sqlite';
import { SqliteRoomStore } from './sqlite-store.ts';
import type { SqliteStoreOptions } from './sqlite-store.ts';

/** A store on the database file at `path` (':memory:' for an in-memory one). */
export function openNodeSqliteStore(path: string, o: SqliteStoreOptions = {}): SqliteRoomStore {
  return new SqliteRoomStore(new DatabaseSync(path), o);
}
