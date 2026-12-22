// `npm run replay:coverage` (src/replay/coverage.ts): engine mode over the committed
// replay corpus, one row per game. Assertions hold whatever the engine has ported:
// the meter moves as Phase 2 handlers land.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const PKG = fileURLToPath(new URL('..', import.meta.url));
const BATCH = readdirSync(new URL('./fixtures/replay/', import.meta.url)).filter((f) => f.endsWith('.json.gz'));

test('replay:coverage prints one row per corpus game and a total', () => {
  const out = execFileSync('npm', ['run', '-s', 'replay:coverage'], { cwd: PKG, encoding: 'utf8' });
  const lines = out.trim().split('\n');
  assert.match(lines[0], /^bundle\s+reached\s+%\s+phase chg\s+stop$/);
  const rows = lines.slice(2, -2);
  assert.equal(rows.length, BATCH.length + 1, 'the batch bundles + asym-1001');
  assert.ok(rows.some((r) => r.startsWith('replay-bundle-asym-1001 ')));
  let reached = 0;
  let total = 0;
  for (const r of rows) {
    const m = /\s(\d+)\/(\d+)\s+[\d.]+%\s+\d+\s+(COMPLETE|(no_handler|unported_action|unported_rule|rng_counter_mismatch|rejected|hash_mismatch|phase_mismatch|initial_hash_mismatch) at #-?\d+ \S+ in \S+)/.exec(r);
    assert.ok(m, `row: ${r}`);
    assert.ok(Number(m[1]) <= Number(m[2]));
    reached += Number(m[1]);
    total += Number(m[2]);
  }
  assert.match(lines[lines.length - 1], new RegExp(`^TOTAL \\(${rows.length} games, \\d+ complete\\)\\s+${reached}/${total}\\s`));

  const json = JSON.parse(execFileSync(process.execPath, [fileURLToPath(new URL('../src/replay/coverage.ts', import.meta.url)), '--json', fileURLToPath(new URL('./fixtures/replay-bundle-asym-1001.json.gz', import.meta.url))], { encoding: 'utf8' }));
  assert.equal(json.length, 1);
  assert.equal(json[0].mode, 'engine');
  assert.equal(json[0].totalActions, 876);
});
