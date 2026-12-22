// ensureBuilt(): rebuild web/dist when its inputs changed (Phase 0, .llm/phase0-workspace-design.md §3.2, A15).
//
// Imports only node: builtins (A17): the Godot-run builder e2e stubs reach this through ensure-built.mjs, and
// the build itself runs in a child process (`node tools/build-all.mjs`, which loads Vite).
//
// The stamp (web/.build/stamp) is a sha256 over the contents of everything that can change the build:
//   web/apps/*/{src,public,vite.config.mjs,package.json}, web/packages/** (minus tests), web/tools/vite/**,
//   web/tools/{build-all,check-dist,build-release-fixture}.mjs, web/package.json, web/package-lock.json,
//   40k/data/version_history.json, PWA_KILLSWITCH, and server/public/** while strangler facades exist
//   (web/tools/strangler-facades.json not empty: the facade packages forward into it).
// W40K_VERSION_OVERRIDE is NOT an input: neither output depends on it. web/dist always carries the changelog head
// (build-all refuses the variable), and the dist-next release fixture always sets 9.9.9 itself. ensureBuilt() ignores
// it (logs that it did) and removes it from the build's environment, so an e2e run with it set still builds.
// **/node_modules, **/test-results and **/screenshots are never read.
//
// Races: only entry points call ensureBuilt() (npm e2e scripts, run-e2e.mjs once, the Godot builder stubs);
// startRelay() never builds. A lock file (web/.build/lock, O_EXCL) serialises concurrent callers; the stamp is read
// again once the lock is held, so the second caller does not rebuild what the first just built.
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync, existsSync, readdirSync, mkdirSync, openSync, closeSync, unlinkSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const WEB = fileURLToPath(new URL('../../', import.meta.url));
export const REPO_ROOT = join(WEB, '..');
export const BUILD_DIR = join(WEB, '.build');
export const STAMP = join(BUILD_DIR, 'stamp');
export const LOCK = join(BUILD_DIR, 'lock');
const NEVER = new Set(['node_modules', 'test-results', 'screenshots', '.build', 'dist', 'dist-next', 'dist.tmp', 'dist.old']);
const LOCK_STALE_MS = 10 * 60 * 1000;

function walk(dir, out, skipDirs = NEVER) {
  if (!existsSync(dir)) return;
  const st = statSync(dir);
  if (st.isFile()) { out.push(dir); return; }
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.isDirectory()) { if (!skipDirs.has(e.name)) walk(join(dir, e.name), out, skipDirs); }
    else if (e.isFile()) out.push(join(dir, e.name));
  }
}

function facadesActive() {
  const f = join(WEB, 'tools', 'strangler-facades.json');
  if (!existsSync(f)) return false;
  try { return JSON.parse(readFileSync(f, 'utf8')).length > 0; } catch { return true; }
}

/** The files the stamp covers, sorted. */
export function stampInputs() {
  const files = [];
  const apps = join(WEB, 'apps');
  if (existsSync(apps)) {
    for (const a of readdirSync(apps, { withFileTypes: true })) {
      if (!a.isDirectory()) continue;
      for (const part of ['src', 'public', 'vite.config.mjs', 'package.json']) walk(join(apps, a.name, part), files);
    }
  }
  const pk = join(WEB, 'packages');
  if (existsSync(pk)) {
    // a package's tests do not change what the apps bundle
    for (const p of readdirSync(pk, { withFileTypes: true })) if (p.isDirectory()) walk(join(pk, p.name), files, new Set([...NEVER, 'test', 'tests']));
  }
  walk(join(WEB, 'tools', 'vite'), files);
  for (const f of ['tools/build-all.mjs', 'tools/check-dist.mjs', 'tools/build-release-fixture.mjs', 'tools/strangler-facades.json', 'package.json', 'package-lock.json']) walk(join(WEB, f), files);
  walk(join(REPO_ROOT, '40k', 'data', 'version_history.json'), files);
  if (facadesActive()) walk(join(REPO_ROOT, 'server', 'public'), files);
  return files.sort();
}

export function computeStamp() {
  const h = createHash('sha256');
  h.update(`PWA_KILLSWITCH=${process.env.PWA_KILLSWITCH || ''}\n`);
  for (const f of stampInputs()) {
    h.update(relative(REPO_ROOT, f).split(sep).join('/') + '\0');
    h.update(createHash('sha256').update(readFileSync(f)).digest());
  }
  return h.digest('hex');
}

const fresh = (stamp) => existsSync(join(WEB, 'dist')) && existsSync(STAMP) && readFileSync(STAMP, 'utf8').trim() === stamp;
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

function acquireLock(log) {
  mkdirSync(BUILD_DIR, { recursive: true });
  const t0 = Date.now();
  for (let said = false; ; ) {
    try {
      const fd = openSync(LOCK, 'wx');
      writeFileSync(fd, JSON.stringify({ pid: process.pid, at: new Date().toISOString() }));
      closeSync(fd);
      return;
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
    }
    let holder = null;
    try { holder = JSON.parse(readFileSync(LOCK, 'utf8')); } catch { /* being written */ }
    const age = (() => { try { return Date.now() - statSync(LOCK).mtimeMs; } catch { return 0; } })();
    if ((holder && !alive(holder.pid)) || age > LOCK_STALE_MS) {
      log(`ensure-built: removing a stale build lock (${holder ? `pid ${holder.pid}` : 'unreadable'}, ${Math.round(age / 1000)} s old)`);
      try { unlinkSync(LOCK); } catch { /* someone else did */ }
      continue;
    }
    if (!said) { log(`ensure-built: waiting for the build another process runs (${holder ? `pid ${holder.pid}` : 'lock'} ${LOCK})`); said = true; }
    if (Date.now() - t0 > LOCK_STALE_MS) throw new Error(`ensure-built: gave up waiting for ${LOCK}`);
    sleep(200);
  }
}

const releaseLock = () => { try { unlinkSync(LOCK); } catch { /* gone */ } };

/** Record the current inputs as built (CI's build job, right after its own npm run build + release fixture). */
export function recordStamp({ log = (m) => console.error(m) } = {}) {
  if (!existsSync(join(WEB, 'dist'))) throw new Error('ensure-built --record: web/dist does not exist (build first)');
  const stamp = computeStamp();
  mkdirSync(BUILD_DIR, { recursive: true });
  writeFileSync(STAMP, stamp + '\n');
  log(`ensure-built: recorded stamp ${stamp.slice(0, 12)} for the existing web/dist`);
  return stamp;
}

/**
 * Build web/dist (and the calc release fixture once the calc has moved) unless the stamp says it is current.
 * Build output goes to stderr, so e2e logs (counted by the test-count guard) keep only test lines on stdout.
 * Returns { built: boolean, stamp }. Throws when the build fails.
 */
export function ensureBuilt({ log = (m) => console.error(m), force = false } = {}) {
  const env = { ...process.env };
  if (env.W40K_VERSION_OVERRIDE) {
    log(`ensure-built: ignoring W40K_VERSION_OVERRIDE=${env.W40K_VERSION_OVERRIDE} (web/dist always carries the changelog head; the release fixture sets its own version)`);
    delete env.W40K_VERSION_OVERRIDE;
  }
  let stamp = computeStamp();
  if (!force && fresh(stamp)) { log(`ensure-built: web/dist is current (stamp ${stamp.slice(0, 12)})`); return { built: false, stamp }; }
  acquireLock(log);
  try {
    stamp = computeStamp();
    if (!force && fresh(stamp)) { log(`ensure-built: web/dist was built meanwhile (stamp ${stamp.slice(0, 12)})`); return { built: false, stamp }; }
    log(`ensure-built: building web/dist (stamp ${stamp.slice(0, 12)})`);
    for (const script of ['tools/build-all.mjs', 'tools/build-release-fixture.mjs']) {
      const r = spawnSync(process.execPath, [script], { cwd: WEB, env, stdio: ['ignore', 2, 2] });
      if (r.status !== 0) throw new Error(`ensure-built: node ${script} exited ${r.status ?? r.signal}`);
    }
    writeFileSync(STAMP, stamp + '\n');
    return { built: true, stamp };
  } finally {
    releaseLock();
  }
}
