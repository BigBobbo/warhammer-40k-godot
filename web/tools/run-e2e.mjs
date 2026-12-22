#!/usr/bin/env node
// Run the hand-written Playwright e2e scripts of the apps (Phase 0, .llm/phase0-workspace-design.md §3.2, D7,
// amendment A16).
//
//   node tools/run-e2e.mjs [--app calc] [-j N] [--no-build] [--list] [--timeout MIN] [name-substring …]
//
// Scripts: web/apps/*/e2e/*.mjs, minus *-parallel.mjs (e2e-calc-parallel.mjs only re-runs e2e-calc.mjs in shards;
// running both would run e2e-calc twice). Each script gets a fixed block of 10 ports, E2E_PORT = 20000 + 10·i
// (i = its index in the full sorted list, so a port never depends on the filter); e2e-calc-parallel derives its
// children's ports as base + 3k, which stays inside the block. No random ports, no collisions between scripts.
//
// Concurrency: -j N (default: cores − 1). The builder's scripts run one after another in a single lane
// (e2e-codex-datasheets is flaky next to the other builder scripts); every other script is a lane of its own. The
// calc's timing checks prefer a quiet machine: use -j 1 when a calc timing check fails only under load.
//
// web/dist is built first (ensure-built, once) unless --no-build. Each script's stdout+stderr go to
// web/test-results/e2e/<script>.log, ending with "e2e-exit: <code>", the format web/tools/test-count-guard.mjs
// reads (`node tools/test-count-guard.mjs test-results/e2e --only e2e` after a full run). Screenshots go to
// web/test-results/screenshots/<script>/ (E2E_SHOT_DIR) unless the caller sets their own folder.
// Exit 0 = every script exited 0.
import { spawn } from 'node:child_process';
import { existsSync, readdirSync, mkdirSync, createWriteStream, readFileSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { join, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { performance } from 'node:perf_hooks';
import { ensureBuilt } from './e2e/build-stamp.mjs';

const WEB = fileURLToPath(new URL('..', import.meta.url));
const OUT = join(WEB, 'test-results', 'e2e');
const PORT_BASE = 20000, PORT_BLOCK = 10;
const SERIAL_APPS = new Set(['builder']);

/** Every e2e script, sorted by app then name: [{ app, name, file, index }]. */
export function discover() {
  const appsDir = join(WEB, 'apps');
  const out = [];
  if (!existsSync(appsDir)) return out;
  for (const app of readdirSync(appsDir).sort()) {
    const dir = join(appsDir, app, 'e2e');
    if (!existsSync(dir)) continue;
    for (const f of readdirSync(dir).sort()) {
      if (!f.endsWith('.mjs') || f.endsWith('-parallel.mjs')) continue;
      out.push({ app, name: basename(f, '.mjs'), file: join(dir, f) });
    }
  }
  return out.map((s, index) => ({ ...s, index, port: PORT_BASE + PORT_BLOCK * index }));
}

function parseArgs(argv) {
  const o = { app: null, jobs: Math.max(1, availableParallelism() - 1), build: true, list: false, timeoutMin: 45, filters: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--app') o.app = argv[++i];
    else if (a === '-j' || a === '--jobs') o.jobs = Math.max(1, Number(argv[++i]) || 1);
    else if (a === '--no-build') o.build = false;
    else if (a === '--list') o.list = true;
    else if (a === '--timeout') o.timeoutMin = Number(argv[++i]) || o.timeoutMin;
    else if (a.startsWith('-')) throw new Error(`run-e2e: unknown option ${a}`);
    else o.filters.push(a);
  }
  return o;
}

function runOne(s, timeoutMin, children) {
  return new Promise((resolveRun) => {
    const t0 = performance.now();
    const logPath = join(OUT, `${s.name}.log`);
    const log = createWriteStream(logPath);
    const env = { ...process.env, E2E_PORT: String(s.port) };
    if (!env.E2E_SHOT_DIR) env.E2E_SHOT_DIR = join(WEB, 'test-results', 'screenshots', s.name);
    const child = spawn(process.execPath, [s.file], { cwd: WEB, env, stdio: ['ignore', 'pipe', 'pipe'] });
    children.add(child);
    child.stdout.pipe(log, { end: false });
    child.stderr.pipe(log, { end: false });
    const timer = setTimeout(() => { log.write(`\nrun-e2e: TIMEOUT after ${timeoutMin} min, killing\n`); child.kill('SIGKILL'); }, timeoutMin * 60000);
    child.on('close', (code, signal) => {
      clearTimeout(timer);
      children.delete(child);
      const exit = code ?? 1;
      log.end(`e2e-exit: ${exit}\n`, () => {
        const text = readFileSync(logPath, 'utf8');
        const ok = text.split('\n').filter(l => /^\s*ok\b/.test(l)).length;
        const failed = text.split('\n').filter(l => /^\s*(FAIL|not ok)\b/.test(l)).length;
        resolveRun({ ...s, exit, signal, ok, failed, secs: (performance.now() - t0) / 1000, logPath, text });
      });
    });
  });
}

export async function main(argv = process.argv.slice(2)) {
  const o = parseArgs(argv);
  let scripts = discover();
  if (o.app) scripts = scripts.filter(s => s.app === o.app);
  if (o.filters.length) scripts = scripts.filter(s => o.filters.some(f => s.name.includes(f)));
  if (o.list) { for (const s of scripts) console.log(`${s.app}\t${s.name}\tE2E_PORT=${s.port}`); return 0; }
  if (!scripts.length) {
    console.log(`run-e2e: no e2e scripts${o.app ? ` for app ${o.app}` : ''} under web/apps/*/e2e (the apps move in Phase 0 S6–S8): nothing to run`);
    return 0;
  }
  if (o.build) ensureBuilt();
  mkdirSync(OUT, { recursive: true });

  // lanes: one per script, except the serial apps (one lane each, scripts in order)
  const lanes = [];
  const serial = new Map();
  for (const s of scripts) {
    if (SERIAL_APPS.has(s.app)) {
      if (!serial.has(s.app)) { serial.set(s.app, []); lanes.push(serial.get(s.app)); }
      serial.get(s.app).push(s);
    } else lanes.push([s]);
  }
  console.log(`run-e2e: ${scripts.length} script(s) in ${lanes.length} lane(s), ${o.jobs} at a time; logs in ${OUT}`);

  const children = new Set();
  const killAll = () => { for (const c of children) c.kill('SIGKILL'); process.exit(130); };
  process.on('SIGINT', killAll);
  process.on('SIGTERM', killAll);

  const results = [];
  let next = 0;
  async function worker() {
    while (next < lanes.length) {
      const lane = lanes[next++];
      for (const s of lane) {
        console.log(`run-e2e: start ${s.name} (E2E_PORT=${s.port})`);
        const r = await runOne(s, o.timeoutMin, children);
        results.push(r);
        console.log(`run-e2e: ${r.exit === 0 ? 'PASS' : 'FAIL'} ${r.name}: ${r.ok} ok, ${r.failed} failed, exit ${r.exit}${r.signal ? ` (${r.signal})` : ''}, ${r.secs.toFixed(0)} s`);
        if (r.exit !== 0) console.log(r.text.split('\n').slice(-40).map(l => `  | ${l}`).join('\n'));
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(o.jobs, lanes.length) }, worker));

  results.sort((a, b) => a.index - b.index);
  console.log('\nrun-e2e summary');
  console.log('| script | ok | failed | exit | s |');
  console.log('|---|---:|---:|---:|---:|');
  for (const r of results) console.log(`| ${r.app}/${r.name} | ${r.ok} | ${r.failed} | ${r.exit} | ${r.secs.toFixed(0)} |`);
  const bad = results.filter(r => r.exit !== 0);
  console.log(bad.length ? `run-e2e: ${bad.length} of ${results.length} script(s) FAILED: ${bad.map(r => r.name).join(', ')}` : `run-e2e: all ${results.length} script(s) passed`);
  return bad.length ? 1 : 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().then(code => { process.exitCode = code; }, (e) => { console.error(e.stack || e.message); process.exitCode = 1; });
}
