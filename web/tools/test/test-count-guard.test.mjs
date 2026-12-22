// Self-test of web/tools/test-count-guard.mjs's e2e counting (Phase 0 final audit).
//
// e2e-calc.mjs ends every run with one "no console errors" check, so each shard adds one ok line: an unsharded run
// printed 959 ok lines, 4 shards 962, 6 shards 964, and a baseline of 962 failed an unsharded local run while
// letting a 6-shard CI run lose 2 content checks. The baseline now lists that label in "per_shard_ok": the guard
// counts content checks apart (the exact baseline, the same for any sharding) and needs the per-shard check to pass
// once in every log. These tests run the real guard on synthetic logs shaped like the real ones (the "  ok   label"
// lines e2e-calc.mjs prints, the "e2e-exit: <code>" footer CI appends) with the real e2e-calc baseline entry.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const GUARD = fileURLToPath(new URL('../test-count-guard.mjs', import.meta.url));
const baseline = JSON.parse(readFileSync(new URL('../test-baseline.json', import.meta.url), 'utf8'));
const entry = baseline.e2e.calc['e2e-calc.mjs'];
const CONTENT = entry.ok;
const PER_SHARD = entry.per_shard_ok ?? [];

/**
 * Write e2e-calc logs for a run in `shards` parts (0 = one unsharded e2e-calc.log) and run the guard on them.
 * content: number of content checks in the whole run (split over the shards like E2E_SHARD does, by block).
 * perShard(k): the per-shard ok lines shard k prints (default: each label once). exit(k): the footer code.
 */
function runGuard({ shards, content = CONTENT, perShard = () => PER_SHARD, exit = () => 0, extraLines = () => [] }) {
  const dir = mkdtempSync(join(tmpdir(), 'guard-selftest-'));
  try {
    const parts = Math.max(1, shards);
    for (let k = 0; k < parts; k++) {
      const lines = ['[calc] boot'];
      for (let i = k; i < content; i += parts) lines.push(`  ok   content check #${i}`);
      lines.push(...extraLines(k));
      lines.push(`  shard ${k}/${parts}: blocks -`);
      for (const label of perShard(k)) lines.push(`  ok   ${label}`);
      lines.push('', 'all checks passed', `e2e-exit: ${exit(k)}`);
      const name = shards ? `e2e-calc.shard-${k + 1}-of-${shards}.log` : 'e2e-calc.log';
      writeFileSync(join(dir, name), lines.join('\n') + '\n');
    }
    const base = join(dir, 'baseline.json');
    writeFileSync(base, JSON.stringify({ recorded: baseline.recorded, unit: {}, e2e: { calc: { 'e2e-calc.mjs': entry } } }));
    const r = spawnSync(process.execPath, [GUARD, dir, '--baseline', base, '--only', 'e2e'], { encoding: 'utf8', env: { ...process.env, GITHUB_STEP_SUMMARY: '' } });
    return { code: r.status, out: r.stdout + r.stderr };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('the e2e-calc baseline counts content checks and names the per-shard "no console errors" check', () => {
  assert.deepEqual(PER_SHARD, ['no console errors']);
  const src = readFileSync(new URL('../../apps/calc/e2e/e2e-calc.mjs', import.meta.url), 'utf8');
  // exactly one check with that label, printed once per run (every shard, or the unsharded run)
  assert.equal(src.match(/check\('no console errors',/g)?.length, 1);
  assert.ok(Number.isInteger(CONTENT) && CONTENT > 900, `content baseline ${CONTENT}`);
});

for (const shards of [0, 4, 6]) {
  const what = shards ? `${shards} shards` : 'an unsharded run';
  test(`${what} with every content check passes the guard`, () => {
    const r = runGuard({ shards });
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, new RegExp(`\\| e2e e2e-calc\\.mjs \\| ok \\| ${CONTENT} \\| >= ${CONTENT} \\| ok \\|`));
    assert.match(r.out, new RegExp(`per-shard ok \\(no console errors\\) \\| ${Math.max(1, shards)} \\| = ${Math.max(1, shards)} `));
  });

  test(`${what} with one content check removed fails the guard (the per-shard checks do not make up for it)`, () => {
    const r = runGuard({ shards, content: CONTENT - 1 });
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, new RegExp(`GUARD FAIL e2e e2e-calc\\.mjs: ok ${CONTENT - 1}, baseline needs >= ${CONTENT}`));
  });
}

test('a shard that does not print its per-shard check (crashed before the end) fails the guard', () => {
  const r = runGuard({ shards: 6, perShard: (k) => (k === 3 ? [] : PER_SHARD) });
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /GUARD FAIL e2e e2e-calc\.mjs shard 4\/6: per-shard check "ok no console errors" printed 0 times/);
});

test('an unsharded run without the per-shard check fails, even with extra content checks', () => {
  const r = runGuard({ shards: 0, content: CONTENT + 5, perShard: () => [] });
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /GUARD FAIL e2e e2e-calc\.mjs: per-shard check "ok no console errors" printed 0 times/);
});

test('the per-shard check printed twice in one log fails (it is not a content check to pad the count with)', () => {
  const r = runGuard({ shards: 4, content: CONTENT - 1, perShard: (k) => (k === 0 ? [...PER_SHARD, ...PER_SHARD] : PER_SHARD) });
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /shard 1\/4: per-shard check "ok no console errors" printed 2 times/);
  assert.match(r.out, new RegExp(`ok ${CONTENT - 1}, baseline needs >= ${CONTENT}`));
});

test('a content check whose label only contains the per-shard label still counts as content', () => {
  // e2e-calc.mjs also prints "table tools: no console errors" inside one block: that is content
  const r = runGuard({ shards: 4, content: CONTENT - 1, extraLines: (k) => (k === 2 ? ['  ok   table tools: no console errors'] : []) });
  assert.equal(r.code, 0, r.out);
});

test('a failed console check (FAIL line, shard exit 1) fails the guard', () => {
  const r = runGuard({ shards: 4, perShard: (k) => (k === 1 ? [] : PER_SHARD), exit: (k) => (k === 1 ? 1 : 0), extraLines: (k) => (k === 1 ? ['  FAIL no console errors — boom'] : []) });
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /shard 2\/4: exited 1/);
  assert.match(r.out, /shard 2\/4: per-shard check "ok no console errors" printed 0 times/);
});
