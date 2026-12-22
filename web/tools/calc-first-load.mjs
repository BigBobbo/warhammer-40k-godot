// Combat Calc first-load time on the Pixel 7 profile (Phase 0 baseline, recorded in test-baseline.json `perf`).
// Cold: a fresh browser context (no HTTP cache, no service worker). Warm: a reload in the same context once the
// service worker controls the page. Ready = window.__calc.atkArmy() returns the default army.
// Boots the relay on a random port with a temp DB: its default roots (web/dist, the build since Phase 0 S7, then
// server/public), or STATIC_DIRS as set (e.g. a legacy release tree from `git archive` of web/tools/legacy-ref.txt). No CPU throttle; numbers are wall-clock on
// the machine that runs it, so compare only runs on the same machine at similar load (report /proc/loadavg).
// Run: node web/tools/calc-first-load.mjs [runs=5]   (needs `cd server && npm ci`; serialise with other e2e runs)
import { spawn } from 'child_process';
import { mkdtempSync, existsSync, readFileSync } from 'fs';
import { tmpdir } from 'os';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';
import { createRequire } from 'module';
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const require = createRequire(join(ROOT, 'server', 'package.json'));
const pw = require('playwright');
const PORT = 19800 + Math.floor(Math.random() * 90), BASE = `http://localhost:${PORT}`;
const srv = spawn(process.execPath, [join(ROOT, 'server', 'relay-server.js')], { env: { ...process.env, PORT: String(PORT), DB_PATH: join(mkdtempSync(join(tmpdir(), 'w40k-load-')), 'x.db') }, stdio: 'ignore' });
const RUNS = Number(process.argv[2] ?? 5);
const med = a => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)];
try {
  for (let i = 0; i < 50; i++) { try { if ((await fetch(`${BASE}/api/health`)).ok) break; } catch {} await new Promise(r => setTimeout(r, 200)); }
  const PRE = '/opt/pw-browsers/chromium';
  const b = await pw.chromium.launch(existsSync(PRE) ? { executablePath: PRE } : {});
  const ready = (pg) => pg.waitForFunction(() => !!window.__calc?.atkArmy?.(), null, { timeout: 120000, polling: 50 });
  const cold = [], warm = [];
  for (let r = 0; r < RUNS; r++) {
    const ctx = await b.newContext({ ...pw.devices['Pixel 7'] });
    const pg = await ctx.newPage();
    let t = Date.now(); await pg.goto(`${BASE}/calc/`); await ready(pg); cold.push(Date.now() - t);
    await pg.waitForFunction(() => navigator.serviceWorker?.controller != null || navigator.serviceWorker?.ready.then(() => true), null, { timeout: 60000 }).catch(() => {});
    await pg.evaluate(() => navigator.serviceWorker.ready);
    t = Date.now(); await pg.reload(); await ready(pg); warm.push(Date.now() - t);
    const controlled = await pg.evaluate(() => !!navigator.serviceWorker.controller);
    console.log(`run ${r + 1}: cold ${cold[r]} ms, warm ${warm[r]} ms (sw controls warm load: ${controlled})`);
    await ctx.close();
  }
  let loadavg = null; try { loadavg = readFileSync('/proc/loadavg', 'utf8').split(' ').slice(0, 3).map(Number); } catch { /* not Linux */ }
  console.log(JSON.stringify({ profile: 'Pixel 7', runs: RUNS, loadavg, cold_ms: cold, warm_ms: warm, cold_median_ms: med(cold), warm_median_ms: med(warm) }));
  await b.close();
} finally { srv.kill(); }
