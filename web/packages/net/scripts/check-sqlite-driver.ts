// Run the SQLite RoomStore contract (test/support/store-contract.ts) on a
// SqliteRoomStore driven by better-sqlite3 — the driver server/ already uses —
// without making it a dependency of @w40k/net:
//
//   (cd /some/scratch && npm i better-sqlite3@^11)
//   node scripts/check-sqlite-driver.ts /some/scratch/node_modules/better-sqlite3
//
// Exit 0 and one line per check when the driver keeps the contract.
import { createRequire } from 'node:module';
import { SqliteRoomStore } from '../src/index.ts';
import type { SqlDatabase, SqliteStoreOptions } from '../src/index.ts';
import { contractEqualsMemory, restartFromFile, snapshotPruning } from '../test/support/store-contract.ts';

declare const process: { argv: string[]; exit(code: number): never };

const modPath = process.argv[2];
if (modPath === undefined) {
  console.error('usage: node scripts/check-sqlite-driver.ts <path to better-sqlite3>');
  process.exit(2);
}
const Database = createRequire(import.meta.url)(modPath) as new (path: string) => SqlDatabase;
const open = (path: string, o?: SqliteStoreOptions): SqliteRoomStore => new SqliteRoomStore(new Database(path), o);
const checks: Array<[string, (o: typeof open) => void]> = [
  ['contract equals MemoryRoomStore', contractEqualsMemory],
  ['snapshot pruning, independent rooms', snapshotPruning],
  ['restart from a database file', restartFromFile],
];
let failed = 0;
for (const [name, fn] of checks) {
  try {
    fn(open);
    console.log(`ok   better-sqlite3: ${name}`);
  } catch (e) {
    failed += 1;
    console.log(`FAIL better-sqlite3: ${name}\n${e instanceof Error ? e.stack : String(e)}`);
  }
}
process.exit(failed === 0 ? 0 : 1);
