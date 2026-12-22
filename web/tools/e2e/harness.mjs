// Shared e2e harness: where things are, which browser to use, and a relay server to test against.
//
// Phase 0 S2 (.llm/phase0-workspace-design.md §3.2, A17). Every hand-written Playwright script under
// server/tests (and server/tools/save-to-calc.mjs) starts its relay through startRelay() here, so the
// later steps change one file, not 25, when the apps move into web/.
//
// IMPORTANT (A17): this file imports only `node:` builtins. The 4 builder scripts that the Godot
// windowed scenarios run (40k/tests/run_scenarios.sh -> `node <script>`) import it, and Godot CI
// installs only server/node_modules. A `playwright` (or any other package) import here would not
// resolve there. The scripts keep importing `playwright` themselves.
//
// Environment:
//   E2E_BASE       use a server that is already running (e.g. http://localhost:9080) instead of
//                  spawning one; startRelay() then only waits for its /api/health. run_scenarios.sh
//                  starts its own relay and passes E2E_BASE.
//   E2E_PORT       port for the relay startRelay() spawns (default: a free port from the OS).
//   PW_CHROMIUM    Chromium binary to launch (default: /opt/pw-browsers/chromium when it exists,
//                  else Playwright's own download).
//   E2E_SHOT_DIR   screenshot folder, after the script's own variable (CALC_SHOTS, TERRAIN_SHOTS).
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));

/** The repository root (this file is web/tools/e2e/harness.mjs). */
export const REPO_ROOT = resolve(here, '..', '..', '..');
export const SERVER_DIR = join(REPO_ROOT, 'server');
/** The relay every e2e script tests against. */
export const RELAY_JS = join(SERVER_DIR, 'relay-server.js');
/** The unbundled apps as the relay serves them today (deleted at S8). */
export const LEGACY_PUBLIC = join(SERVER_DIR, 'public');
/** The Vite build output (from S5; not served before S3's STATIC_DIRS). */
export const DIST = join(REPO_ROOT, 'web', 'dist');
/**
 * Default screenshot folder of the e2e scripts that still live in server/tests (gitignored there).
 * Goes away with the last move (S8).
 */
export const DEFAULT_SHOT_DIR = join(SERVER_DIR, 'tests', 'screenshots');
/**
 * Default screenshot folder of the e2e scripts that moved into web/apps/<app>/e2e (gitignored:
 * web/.gitignore test-results/). Pass it as shotDir()'s fallback: shotDir('TERRAIN_SHOTS', { fallback: WEB_SHOT_DIR }).
 */
export const WEB_SHOT_DIR = join(REPO_ROOT, 'web', 'test-results', 'screenshots');

const PREINSTALLED = '/opt/pw-browsers/chromium';
/** Chromium binary to launch, or undefined for Playwright's default. */
export const CHROMIUM = process.env.PW_CHROMIUM || (existsSync(PREINSTALLED) ? PREINSTALLED : undefined);

/** Options for `chromium.launch()`: `extra` plus the binary from CHROMIUM, if any. */
export function launchOptions(extra = {}) {
  return CHROMIUM ? { ...extra, executablePath: CHROMIUM } : { ...extra };
}

/**
 * The screenshot folder (created): the first of `envNames` that is set, then E2E_SHOT_DIR, then
 * the fallback (an optional last argument { fallback: dir }; default DEFAULT_SHOT_DIR).
 * E.g. shotDir('CALC_SHOTS'), shotDir('TERRAIN_SHOTS', { fallback: WEB_SHOT_DIR }).
 */
export function shotDir(...envNames) {
  const opts = typeof envNames.at(-1) === 'object' ? envNames.pop() : {};
  const dir = [...envNames, 'E2E_SHOT_DIR'].map(n => process.env[n]).find(Boolean) || opts.fallback || DEFAULT_SHOT_DIR;
  mkdirSync(dir, { recursive: true });
  return dir;
}

/** A port that was free a moment ago (the OS picks it). */
export function freePort() {
  return new Promise((res, rej) => {
    const srv = createServer();
    srv.unref();
    srv.on('error', rej);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => res(port));
    });
  });
}

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

async function healthy(base) {
  try { return (await fetch(`${base}/api/health`)).ok; } catch { return false; }
}

/**
 * Start a relay server for a test and wait until it serves /api/health.
 *
 *   const server = await startRelay({ dbPath: join(dbDir, 'e2e.db'), env: { CALC_ADVISE_MOCK: '1' } });
 *   await page.goto(`${server.base}/calc/`);
 *   ...
 *   server.kill();
 *
 * Options:
 *   port       port to listen on (default: E2E_PORT, else a free port).
 *   dbPath     SQLite file (default: e2e.db in a temp folder that kill() removes).
 *   env        extra environment for the relay (e.g. STATIC_OVERRIDE_DIR, CALC_ADVISE_MOCK).
 *   timeoutMs  how long to wait for it to come up (default 15000).
 *   external   false to ignore E2E_BASE (a test that needs its own relay, e.g. one with
 *              STATIC_OVERRIDE_DIR). Default: honour E2E_BASE.
 *
 * Returns { base, port, external, child, log(), kill() }. With E2E_BASE set (and external not
 * false), nothing is spawned: base is E2E_BASE and kill() does nothing.
 * Throws (after stopping the child) if the relay exits or does not come up in time; the error
 * carries the relay's output.
 */
export async function startRelay({ port, dbPath, env = {}, timeoutMs = 15000, external } = {}) {
  const ext = external === false ? '' : (process.env.E2E_BASE || '').replace(/\/+$/, '');
  if (ext) {
    const t0 = Date.now();
    while (!(await healthy(ext))) {
      if (Date.now() - t0 > timeoutMs) throw new Error(`E2E_BASE ${ext}: /api/health did not answer within ${timeoutMs} ms`);
      await sleep(200);
    }
    const p = Number(new URL(ext).port) || (ext.startsWith('https:') ? 443 : 80);
    return { base: ext, port: p, external: true, child: null, log: () => '', kill() {} };
  }

  port = Number(port) || Number(process.env.E2E_PORT) || await freePort();
  let tmpDir = null;
  if (!dbPath) { tmpDir = mkdtempSync(join(tmpdir(), 'w40k-e2e-relay-')); dbPath = join(tmpDir, 'e2e.db'); }
  const base = `http://localhost:${port}`;
  const child = spawn(process.execPath, [RELAY_JS], {
    env: { ...process.env, ...env, PORT: String(port), DB_PATH: dbPath },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let out = '';
  child.stdout.on('data', (d) => { out += d; });
  child.stderr.on('data', (d) => { out += d; });
  let exited = null;
  child.on('exit', (code, signal) => { exited = { code, signal }; });
  let killed = false;
  const kill = () => {
    if (killed) return;
    killed = true;
    if (exited === null) child.kill();
    if (tmpDir) rmSync(tmpDir, { recursive: true, force: true });
  };
  // A script that crashes before its own `finally`, or is stopped (Ctrl-C, `timeout`, `kill`), must
  // not leave its relay running. (A signal skips 'exit' handlers, so the signals are handled too.)
  process.once('exit', kill);
  for (const [sig, code] of [['SIGINT', 130], ['SIGTERM', 143]]) {
    process.once(sig, () => { kill(); process.exit(code); });
  }

  // Ready = this child said it is listening on this port (so a healthy *other* server on the same
  // port cannot pass for it) and /api/health answers.
  const started = `Relay server started on port ${port}`;
  const t0 = Date.now();
  for (;;) {
    if (exited) { kill(); throw new Error(`relay server exited (${exited.code ?? exited.signal}) before it came up on :${port}:\n${out}`); }
    if (out.includes(started) && await healthy(base)) break;
    if (Date.now() - t0 > timeoutMs) { kill(); throw new Error(`relay server did not come up on :${port} within ${timeoutMs} ms:\n${out}`); }
    await sleep(100);
  }
  return { base, port, external: false, child, log: () => out, kill };
}
