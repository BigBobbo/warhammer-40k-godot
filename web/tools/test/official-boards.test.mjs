// The official boards module is generated: it must match its sources (the 40kdc layouts and the measured walls).
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

test('official-boards.ts is what gen-official-boards.mjs writes', () => {
  const r = spawnSync(process.execPath, [fileURLToPath(new URL('../gen-official-boards.mjs', import.meta.url)), '--check'], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stdout + r.stderr);
});
