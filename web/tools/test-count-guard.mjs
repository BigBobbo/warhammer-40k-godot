#!/usr/bin/env node
// Test-count guard (Phase 0 S1, .llm/phase0-workspace-design.md §5.1 and §5.6, job "guard" of
// .github/workflows/web-ci.yml).
//
// A suite that silently runs fewer tests is the failure CI cannot otherwise see: a glob that stops
// matching, a shard that never ran, a test turned into `skip`/`todo`, an e2e script that exits 0
// early. This script reads the unit TAP files and the e2e logs a CI run produced and compares them
// with web/tools/test-baseline.json. It fails when any suite reports fewer tests or passes than the
// baseline, more skipped/todo tests than the baseline, or any failure, or when an expected file is
// missing. Counts may only go up: lowering a baseline number means editing test-baseline.json in
// the same PR, with the reason.
//
//   node web/tools/test-count-guard.mjs <dir> [--unit-shards N] [--only unit|e2e] [--baseline file]
//                                      [--calc-scope full|shared|none]
//
// <dir> is searched recursively for:
//   tap-<suite>-<k>.txt                 node --test TAP output of one unit shard (suite = a key of
//                                       baseline.unit: builder, server, calc, terrain, static)
//   parser.log                          output of `node web/apps/builder/tests/parser.test.mjs` (npm run test:parser)
//   <script>.log                        output of one e2e script, e.g. e2e-terrain.log
//   <script>.shard-<k>-of-<n>.log       one shard of a sharded e2e script (E2E_SHARD), e.g.
//                                       e2e-calc.shard-1-of-6.log; the shards' counts are summed
// Every e2e log must end with the line "e2e-exit: <code>" written by the CI step (0 = passed).
//
// Per-shard checks: a check every run of a script prints once, whatever part of the suite it ran
// (e2e-calc.mjs's final "no console errors"), would make the ok count depend on the shard count
// (1 per shard: unsharded, 4 and 6 shards differ by 3 and 5). A baseline entry lists those labels in
// "per_shard_ok": they are not counted in "ok" (which is then the exact content count, the same for any
// sharding), and every log (each shard, or the one unsharded log) must print each of them as a passing
// "ok <label>" line exactly once.
//
// --unit-shards N   require tap-<suite>-1..N for every unit suite (CI passes the matrix size).
// --only unit|e2e   check one half only (for local runs).
// --calc-scope S    the calc suites a pull request may skip (calc-scope.mjs) are not required; default full.
// Exit 0 = all counts at or above the baseline; 1 = a problem (each is printed as "GUARD FAIL").
import { readFileSync, readdirSync, statSync, appendFileSync } from 'node:fs';
import { join, basename, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runsCalc } from './calc-scope.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const opt = (name, dflt) => { const i = args.indexOf(name); if (i < 0) return dflt; const v = args[i + 1]; args.splice(i, 2); return v; };
const baselinePath = opt('--baseline', join(here, 'test-baseline.json'));
const unitShards = Number(opt('--unit-shards', 0)) || 0;
const only = opt('--only', '');
const calcScope = opt('--calc-scope', 'full');
const root = args[0];
if (!root || args.length !== 1 || (only && !['unit', 'e2e'].includes(only)) || !['full', 'shared', 'none'].includes(calcScope)) {
  console.error('usage: node web/tools/test-count-guard.mjs <dir> [--unit-shards N] [--only unit|e2e] [--baseline file] [--calc-scope full|shared|none]');
  process.exit(2);
}

const baseline = JSON.parse(readFileSync(baselinePath, 'utf8'));
const problems = [];
const rows = []; // [suite, metric, got, baseline, verdict] for the summary table
const fail = (msg) => { problems.push(msg); console.log(`GUARD FAIL ${msg}`); };
const info = (msg) => console.log(`guard: ${msg}`);

// All files under root, by basename (a CI artifact download nests each artifact in its own folder).
const files = [];
(function walk(d) {
  for (const n of readdirSync(d)) {
    const p = join(d, n);
    if (statSync(p).isDirectory()) walk(p); else files.push(p);
  }
})(root);
const byName = new Map();
for (const f of files) {
  const n = basename(f);
  if (byName.has(n)) fail(`two files named ${n}: ${byName.get(n)} and ${f} (each shard/script must write a uniquely named file)`);
  byName.set(n, f);
}
info(`${files.length} files under ${root}; baseline ${baselinePath} (recorded ${baseline.recorded?.date} at ${baseline.recorded?.commit?.slice(0, 7)})`);

// ---- unit: node --test TAP ------------------------------------------------------------------------
// The TAP reporter ends each run with "# tests N", "# pass N", "# fail N", "# cancelled N",
// "# skipped N", "# todo N". One file = one node --test run (one shard of one suite).
function tapSummary(path) {
  const text = readFileSync(path, 'utf8');
  const s = {};
  for (const m of text.matchAll(/^# (tests|suites|pass|fail|cancelled|skipped|todo) (\d+)\s*$/gm)) s[m[1]] = Number(m[2]);
  if (s.tests === undefined || s.pass === undefined) return null;
  return s;
}

function checkUnit() {
  for (const [suite, base] of Object.entries(baseline.unit)) {
    if (suite === 'parser') continue;
    if (suite === 'calc' && !runsCalc(calcScope, 'unit')) { info(`unit calc: not needed (calc scope ${calcScope})`); continue; }
    const re = new RegExp(`^tap-${suite}-(\\d+)\\.txt$`);
    const shards = [...byName.keys()].map(n => [n, re.exec(n)]).filter(([, m]) => m).map(([n, m]) => [Number(m[1]), byName.get(n)]).sort((a, b) => a[0] - b[0]);
    if (!shards.length) { fail(`unit ${suite}: no tap-${suite}-<k>.txt files (the suite did not run, or its artifact was not uploaded)`); continue; }
    if (unitShards) {
      const have = new Set(shards.map(([k]) => k));
      for (let k = 1; k <= unitShards; k++) if (!have.has(k)) fail(`unit ${suite}: shard ${k}/${unitShards} missing (tap-${suite}-${k}.txt)`);
      for (const k of have) if (k < 1 || k > unitShards) fail(`unit ${suite}: unexpected shard file tap-${suite}-${k}.txt (--unit-shards ${unitShards})`);
    }
    const sum = { tests: 0, pass: 0, fail: 0, cancelled: 0, skipped: 0, todo: 0 };
    for (const [k, path] of shards) {
      const s = tapSummary(path);
      if (!s) { fail(`unit ${suite}: ${basename(path)} has no TAP summary (run crashed or was cut off)`); continue; }
      info(`unit ${suite} shard ${k}: ${s.tests} tests, ${s.pass} pass, ${s.fail ?? 0} fail, ${s.skipped ?? 0} skipped, ${s.todo ?? 0} todo`);
      for (const key of Object.keys(sum)) sum[key] += s[key] ?? 0;
    }
    compare(`unit ${suite}`, 'tests', sum.tests, base.tests, '>=');
    compare(`unit ${suite}`, 'pass', sum.pass, base.pass, '>=');
    compare(`unit ${suite}`, 'fail', sum.fail, 0, '<=');
    compare(`unit ${suite}`, 'cancelled', sum.cancelled, 0, '<=');
    compare(`unit ${suite}`, 'skipped', sum.skipped, base.skipped ?? 0, '<=');
    compare(`unit ${suite}`, 'todo', sum.todo, base.todo ?? 0, '<=');
  }

  // parser.test.mjs (since Phase 0 S8; was public/js/parser.test.js): a plain script that prints "Results: X passed, Y failed".
  const base = baseline.unit.parser;
  const path = byName.get('parser.log');
  if (!base) return;
  if (!path) { fail('unit parser: no parser.log (node web/apps/builder/tests/parser.test.mjs did not run, or its log was not uploaded)'); return; }
  const m = /Results: (\d+) passed, (\d+) failed/.exec(readFileSync(path, 'utf8'));
  if (!m) { fail('unit parser: parser.log has no "Results: X passed, Y failed" line'); return; }
  compare('unit parser', 'pass', Number(m[1]), base.pass, '>=');
  compare('unit parser', 'fail', Number(m[2]), 0, '<=');
}

// ---- e2e: hand-written Playwright scripts ---------------------------------------------------------
// ok = lines matching /^\s*ok\b/ (the baseline's definition), minus the per_shard_ok labels (counted per log, see
// the header); pass_marker = a line the script prints on success when it prints no ok lines (e2e-calc-default-list).
function checkE2e() {
  const expected = new Map(); // script basename (no .mjs) -> baseline entry
  for (const [name, group] of Object.entries(baseline.e2e)) {
    if (typeof group !== 'object' || group === null) continue;
    for (const [script, base] of Object.entries(group)) {
      if (!script.endsWith('.mjs')) continue;
      if (name === 'calc' && !runsCalc(calcScope, script)) { info(`e2e ${script}: not needed (calc scope ${calcScope})`); continue; }
      expected.set(script.slice(0, -4), base);
    }
  }
  const logRe = /^(e2e-[\w-]+?)(?:\.shard-(\d+)-of-(\d+))?\.log$/;
  const logs = new Map(); // script -> [{ path, k, n }]
  for (const [n, path] of byName) {
    const m = logRe.exec(n);
    if (!m) continue;
    if (!logs.has(m[1])) logs.set(m[1], []);
    logs.get(m[1]).push({ path, k: m[2] ? Number(m[2]) : 0, n: m[3] ? Number(m[3]) : 0 });
  }
  for (const script of logs.keys()) if (!expected.has(script)) info(`e2e ${script}: log present but the script is not in the baseline (add it to test-baseline.json to guard it)`);

  for (const [script, base] of expected) {
    const parts = logs.get(script) ?? [];
    if (!parts.length) { fail(`e2e ${script}.mjs: no log (${script}.log or ${script}.shard-<k>-of-<n>.log); the script did not run or its log was not uploaded`); continue; }
    const sharded = parts.filter(p => p.n);
    if (sharded.length && sharded.length !== parts.length) fail(`e2e ${script}.mjs: both an unsharded log and shard logs`);
    if (sharded.length) {
      const n = sharded[0].n;
      if (sharded.some(p => p.n !== n)) fail(`e2e ${script}.mjs: shard logs disagree on the shard count`);
      const have = new Set(sharded.map(p => p.k));
      for (let k = 1; k <= n; k++) if (!have.has(k)) fail(`e2e ${script}.mjs: shard ${k} of ${n} missing`);
    } else if (parts.length > 1) fail(`e2e ${script}.mjs: ${parts.length} logs`);

    const perShard = base.per_shard_ok ?? [];
    let ok = 0, perShardOk = 0, marker = false;
    for (const { path, k, n } of parts) {
      const text = readFileSync(path, 'utf8');
      const where = `e2e ${script}.mjs${n ? ` shard ${k}/${n}` : ''}`;
      const okLabels = text.split('\n').filter(l => /^\s*ok\b/.test(l)).map(l => l.replace(/^\s*ok\b/, '').trim());
      const seen = new Map(perShard.map(l => [l, 0]));
      let c = 0;
      for (const label of okLabels) if (seen.has(label)) seen.set(label, seen.get(label) + 1); else c++;
      for (const [label, times] of seen) {
        perShardOk += times;
        if (times !== 1) fail(`${where}: per-shard check "ok ${label}" printed ${times} times, needs exactly 1 per log`);
      }
      ok += c;
      if (base.pass_marker && text.includes(base.pass_marker)) marker = true;
      const exit = /^e2e-exit: (\d+)\s*$/m.exec(text);
      if (!exit) fail(`${where}: log has no "e2e-exit: <code>" footer (cut off?)`);
      else if (exit[1] !== '0') fail(`${where}: exited ${exit[1]}`);
      info(`${where}: ${c} ok${perShard.length ? ` + ${okLabels.length - c} per-shard` : ''}${exit ? `, exit ${exit[1]}` : ''}`);
    }
    compare(`e2e ${script}.mjs`, 'ok', ok, base.ok ?? 0, '>=');
    if (perShard.length) {
      const want = perShard.length * parts.length;
      rows.push([`e2e ${script}.mjs`, `per-shard ok (${perShard.join(', ')})`, perShardOk, `= ${want} (${parts.length} log${parts.length > 1 ? 's' : ''})`, perShardOk === want ? 'ok' : 'FAIL']);
    }
    if (base.pass_marker) {
      rows.push([`e2e ${script}.mjs`, 'pass marker', marker ? 'found' : 'missing', base.pass_marker, marker ? 'ok' : 'FAIL']);
      if (!marker) fail(`e2e ${script}.mjs: pass marker "${base.pass_marker}" not printed`);
    }
  }
}

function compare(suite, metric, got, want, op) {
  const good = op === '>=' ? got >= want : got <= want;
  rows.push([suite, metric, got, `${op} ${want}`, good ? 'ok' : 'FAIL']);
  if (!good) fail(`${suite}: ${metric} ${got}, baseline needs ${op} ${want}`);
}

if (only !== 'e2e') checkUnit();
if (only !== 'unit') checkE2e();

const table = ['| suite | metric | this run | baseline | |', '|---|---|---|---|---|', ...rows.map(r => `| ${r.join(' | ')} |`)].join('\n');
if (process.env.GITHUB_STEP_SUMMARY) {
  appendFileSync(process.env.GITHUB_STEP_SUMMARY, `## Test-count guard\n\n${problems.length ? `**${problems.length} problem(s)**:\n\n${problems.map(p => `- ${p}`).join('\n')}\n\n` : 'All suites at or above the baseline.\n\n'}${table}\n`);
}
console.log(`\n${table}\n`);
if (problems.length) {
  console.log(`test-count guard: ${problems.length} problem(s). If a count went down on purpose, lower it in web/tools/test-baseline.json in the same PR and say why.`);
  process.exit(1);
}
console.log('test-count guard: all suites at or above the baseline');
