// The Godot scenarios (every converted scenario of every phase) replayed under the epoch audit
// (core/epoch-audit.ts): the harness and its GDScript snippets write the live state directly, so
// they must leave the epoch caches nothing stale to read (harness.ts: a new epoch per step, and
// each snippet runs like a handler). Outcomes are checked by scenarios-engine*.test.ts; this only
// asks that no cache read met an unseen write.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { installEpochAudit } from '../src/core/index.ts';
import type { ConvertedScenario } from './support/scenarios/classify.ts';
import { runConverted } from './support/scenarios/run.ts';

const DIR = fileURLToPath(new URL('./fixtures/scenarios/', import.meta.url));
const converted = JSON.parse(readFileSync(DIR + 'converted.json', 'utf8')) as ConvertedScenario[];
const runnable = converted.filter((c) => (c.status === 'converted' || c.status === 'prefix') && c.phase !== null);

test(`epoch audit over the converted scenarios (${runnable.length}): no cache read meets an unseen write`, (t) => {
  const audit = installEpochAudit();
  const failedIn: string[] = [];
  try {
    for (const c of runnable) {
      const before = audit.failures.length;
      runConverted(c);
      audit.flush();
      if (audit.failures.length > before) failedIn.push(c.id);
    }
  } finally {
    audit.uninstall();
  }
  assert.deepEqual(failedIn, [], `unseen writes in: ${failedIn.join(', ')}; first: ${JSON.stringify(audit.failures.slice(0, 3))}`);
  assert.ok(audit.stats.reads > 0, `nothing audited: ${JSON.stringify(audit.stats)}`);
  t.diagnostic(`${audit.stats.reads} cache reads, ${audit.stats.epochsChecked} epochs checked over ${runnable.length} scenarios`);
});
