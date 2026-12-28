// web/tools/calc-scope.mjs: which pull requests may skip Combat Calc tests, and the count guard's side of it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { NOT_CALC, SHARED, SHARED_SKIPS, calcScope, e2eEntries } from '../calc-scope.mjs';

const REPO = fileURLToPath(new URL('../../../', import.meta.url));
const GUARD = fileURLToPath(new URL('../test-count-guard.mjs', import.meta.url));
const LOG = '40k/data/version_history.json';

test('scope of a change', () => {
  const cases = [
    ['none', ['web/apps/game/src/main.ts', LOG, '.llm/web-deviations.md']],
    ['none', ['web/packages/net/src/room.ts', 'web/packages/tutorial/src/a.ts', 'server/tests/smoke.sh']],
    ['shared', ['web/packages/board/src/interact.ts', 'web/apps/game/src/main.ts', LOG]],
    ['shared', ['web/packages/ui-kit/src/save-load.ts']],
    ['full', ['web/apps/calc/src/app.js', 'web/apps/game/src/main.ts']],
    ['full', ['web/packages/board/src/interact.ts', 'web/packages/geometry/src/a.mjs']],
    ['full', ['server/relay-server.js']],
    ['full', ['web/package-lock.json', LOG]],
    ['full', ['web/tools/calc-scope.mjs']],
    ['full', ['.github/workflows/web-ci.yml']],
    ['full', ['40k/armies/orks.json']],
    ['full', ['web/packages/a-new-package/src/index.ts']],
    ['full', ['web/apps/gamepad/src/index.ts']], // a prefix of a folder name is not the folder
    ['full', []],
  ];
  for (const [want, files] of cases) assert.equal(calcScope(files), want, files.join(', ') || '(no files)');
});

test('the lists name existing paths, and no package the calc depends on is in NOT_CALC', () => {
  for (const p of [...NOT_CALC, ...SHARED]) assert.ok(existsSync(join(REPO, p)), `${p} does not exist`);
  const dirs = new Map(); // package name -> [folder, its @w40k dependencies]
  for (const group of ['apps', 'packages']) for (const d of readdirSync(join(REPO, 'web', group))) {
    const file = join(REPO, 'web', group, d, 'package.json');
    if (!existsSync(file)) continue;
    const p = JSON.parse(readFileSync(file, 'utf8'));
    dirs.set(p.name, [`web/${group}/${d}/`, Object.keys({ ...p.dependencies, ...p.devDependencies }).filter(n => n.startsWith('@w40k/'))]);
  }
  const seen = new Set();
  (function walk(name) { if (seen.has(name)) return; seen.add(name); for (const n of dirs.get(name)[1]) walk(n); })('@w40k/app-calc');
  assert.ok(seen.size > 5, `only ${[...seen]} reached from @w40k/app-calc`);
  for (const n of seen) assert.ok(!NOT_CALC.includes(dirs.get(n)[0]), `the calc depends on ${n}: take ${dirs.get(n)[0]} out of NOT_CALC`);
  for (const p of SHARED) assert.ok([...seen].some(n => dirs.get(n)[0] === p), `the calc no longer depends on ${p}: move it to NOT_CALC`);
});

test('the scripts a shared change skips exist; the workflow has a case for every matrix entry', () => {
  for (const s of SHARED_SKIPS) assert.ok(existsSync(join(REPO, 'web/apps/calc/e2e', s)), s);
  const yml = readFileSync(join(REPO, '.github/workflows/web-ci.yml'), 'utf8');
  for (const e of new Set(['none', 'shared', 'full'].flatMap(e2eEntries))) {
    const label = /^calc-\d$/.test(e) ? 'calc-[1-6]' : e;
    assert.match(yml, new RegExp(`^\\s+(\\S+\\|)?${label.replace(/[[\]]/g, '\\$&')}(\\|\\S+)?\\)`, 'm'), `web-ci.yml has no case for ${e}`);
  }
});

/** The real guard on synthetic files: every suite of the baseline at its count, minus the ones `missing` names. */
function guard(scope, missing) {
  const dir = mkdtempSync(join(tmpdir(), 'guard-scope-'));
  try {
    const entry = { ok: 2 };
    const base = { recorded: {}, unit: { builder: { tests: 1, pass: 1 }, calc: { tests: 1, pass: 1 } }, e2e: { builder: { 'e2e-builder.mjs': entry }, calc: { 'e2e-calc.mjs': entry, 'e2e-calc-3d.mjs': entry, 'e2e-calc-rings.mjs': entry } } };
    for (const s of ['builder', 'calc']) if (!missing.includes(s)) writeFileSync(join(dir, `tap-${s}-1.txt`), '# tests 1\n# pass 1\n# fail 0\n');
    for (const s of ['e2e-builder', 'e2e-calc', 'e2e-calc-3d', 'e2e-calc-rings']) if (!missing.includes(s)) writeFileSync(join(dir, `${s}.log`), '  ok a\n  ok b\ne2e-exit: 0\n');
    writeFileSync(join(dir, 'baseline.json'), JSON.stringify(base));
    const r = spawnSync(process.execPath, [GUARD, dir, '--baseline', join(dir, 'baseline.json'), ...(scope === undefined ? [] : ['--calc-scope', scope])], { encoding: 'utf8', env: { ...process.env, GITHUB_STEP_SUMMARY: '' } });
    return r.status;
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

test('the guard forgives only the calc suites the scope skips', () => {
  const allCalc = ['calc', 'e2e-calc', 'e2e-calc-3d', 'e2e-calc-rings'];
  assert.equal(guard('full', []), 0);
  assert.equal(guard('none', allCalc), 0);
  assert.equal(guard('shared', ['e2e-calc', 'e2e-calc-3d']), 0);
  assert.equal(guard('full', ['e2e-calc-3d']), 1);
  assert.equal(guard(undefined, ['e2e-calc-3d']), 1);
  assert.equal(guard('shared', ['calc']), 1);
  assert.equal(guard('shared', ['e2e-calc-rings']), 1);
  assert.equal(guard('none', [...allCalc, 'builder']), 1);
  assert.equal(guard('none', [...allCalc, 'e2e-builder']), 1);
  assert.equal(guard('', []), 2, 'an empty or unknown scope is an error, not a pass');
});
