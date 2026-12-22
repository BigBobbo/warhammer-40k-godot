// web/tools/test-baseline.json against the suites it records (Phase 0 final audit).
//
// The guard (test-count-guard.mjs) only fails when a suite runs FEWER tests than the baseline, so a baseline left
// below the true count guards nothing in between: static was recorded as 24 while the suite had grown to 32, and
// 8 of its tests could have disappeared unnoticed. These checks keep the numbers that can be counted without
// running the suite (the build job runs test:tools with web deps only, no server deps) equal to the true count.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const REPO = fileURLToPath(new URL('../../../', import.meta.url));
const baseline = JSON.parse(readFileSync(new URL('../test-baseline.json', import.meta.url), 'utf8'));

test('static: the baseline is the true test count of server/tests/static.test.mjs (one node --test test per top-level test())', () => {
  const src = readFileSync(`${REPO}server/tests/static.test.mjs`, 'utf8');
  // the file has no describe()/subtests, so node --test reports exactly one test per top-level test( call
  assert.doesNotMatch(src, /^\s*(describe|suite|it)\s*\(/m, 'static.test.mjs gained describe/it blocks: count them too');
  assert.doesNotMatch(src, /\btest\.(skip|todo|only)\s*\(|\{\s*(skip|todo)\s*:/, 'a static test is skipped/todo: the baseline records 0');
  const n = src.match(/^test\(/gm)?.length ?? 0;
  assert.ok(n > 0, 'no top-level test() calls found');
  const s = baseline.unit.static;
  assert.equal(s.tests, n, `test-baseline.json unit.static.tests is ${s.tests}, the file has ${n} tests`);
  assert.equal(s.pass, n, `test-baseline.json unit.static.pass is ${s.pass}, the file has ${n} tests`);
  assert.equal(s.skipped, 0);
  assert.equal(s.todo, 0);
});
