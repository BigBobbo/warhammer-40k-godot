// Run-time proof for the engine's epoch-keyed caches (core/epoch.ts, core/epoch-audit.ts) over
// a whole AI game: the TS AI plays Godot game cf_g06 (both seats, as test/parity-games.test.ts)
// with the audit installed. At every epoch's first cache read the whole state is snapshotted, and
// compared at the epoch's boundary (an applied batch or a pipeline entry): no direct write may
// land in between, except the lazy loadout stamps (AUDIT_UNREAD_KEYS, read by no cache). The
// pipeline's own direct writes (damage, revives, follow-ups, ...) never count: no cache is read
// while it runs, and leaving it bumps the epoch. Where this tree cannot play the game to the end
// yet, the epochs played until the owner's NotPortedError are audited.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { installEpochAudit } from '@w40k/engine/core';
import { parityGame } from '../scripts/parity-games.ts';

const BUNDLE = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'engine', 'test', 'fixtures', 'replay', 'cf_g06_cvc_priority_assets_vs_reconnaissance_1_4006.json.gz');

test('epoch audit: no direct write outside the pipeline goes unseen by the epoch caches over AI game cf_g06', (t) => {
  const audit = installEpochAudit();
  let g: ReturnType<typeof parityGame>;
  try {
    g = parityGame(BUNDLE);
    audit.flush();
  } finally {
    audit.uninstall();
  }
  assert.deepEqual(audit.failures.slice(0, 10), [], `${audit.failures.length} unseen direct write(s)`);
  // A whole game reads the caches (shooting, charge): an audit that saw nothing is broken.
  if (g.complete) assert.ok(audit.stats.reads > 0 && audit.stats.epochsChecked > 0, `nothing audited: ${JSON.stringify(audit.stats)}`);
  t.diagnostic(`${audit.stats.reads} cache reads, ${audit.stats.epochsChecked} epochs and ${audit.stats.terrainChecks} terrain snapshots checked; game ${g.complete ? 'played to the end' : `stopped: ${g.stop.slice(0, 120)}`}`);
});
