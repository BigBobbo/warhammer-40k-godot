// The attacker's default list: a fresh device opens /calc/ with "Guns are cringe and I got LORGE MEN" as army A;
// a device that already has its own attacker list keeps it, and a cleared one stays cleared. Run: cd server && node tests/e2e-calc-default-list.mjs
import { spawn } from 'child_process';
import { mkdtempSync, mkdirSync, rmSync, existsSync } from 'fs';
import { tmpdir } from 'os';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';
import { createRequire } from 'module';
const require = createRequire(import.meta.url);
let pw; try { pw = await import('playwright'); } catch { pw = require('playwright'); }
const here = dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.E2E_PORT) || 19950 + Math.floor(Math.random() * 40);
const BASE = `http://localhost:${PORT}`;
const SHOTS = process.env.CALC_SHOTS || join(here, 'screenshots');
mkdirSync(SHOTS, { recursive: true });
const dbDir = mkdtempSync(join(tmpdir(), 'calc-default-'));
const server = spawn(process.execPath, [join(here, '..', 'relay-server.js')], { env: { ...process.env, PORT: String(PORT), DB_PATH: join(dbDir, 'e.db') }, stdio: 'ignore' });
const fail = (m) => { console.error(`FAIL ${m}`); process.exitCode = 1; };
try {
  for (let i = 0; i < 100; i++) { try { if ((await fetch(`${BASE}/api/health`)).ok) break; } catch { /* not up */ } await new Promise(r => setTimeout(r, 200)); }
  const PRE = '/opt/pw-browsers/chromium';
  const browser = await pw.chromium.launch(existsSync(PRE) ? { executablePath: PRE } : {});
  // 1) fresh device
  const ctx = await browser.newContext({ ...pw.devices['Pixel 7'], serviceWorkers: 'block' });
  const pg = await ctx.newPage();
  const logs = []; pg.on('console', m => logs.push(m.text())); pg.on('pageerror', e => fail(`page error: ${e.message}`));
  await pg.goto(`${BASE}/calc/`);
  await pg.waitForFunction(() => window.__calc?.atkArmy?.());
  const a = await pg.evaluate(() => { const x = window.__calc.atkArmy(); return { faction: x.faction, name: x.name, units: x.units.length, side: window.__calc.state.side }; });
  console.log('fresh device, attacker:', JSON.stringify(a));
  if (a.side !== 'A' || a.faction !== 'Adeptus Custodes' || a.name !== 'Guns are cringe and I got LORGE MEN' || a.units !== 10) fail('default list not loaded as the attacker');
  if (!logs.some(l => l.includes('loaded the default list'))) fail('no log line for the default list');
  if (!(await pg.getByText('Guns are cringe and I got LORGE MEN').first().isVisible())) fail('list name not on screen');
  await pg.screenshot({ path: join(SHOTS, 'calc-default-attacker.png'), fullPage: false });
  // the user's own list survives a reload (the default only fills an empty slot)
  await pg.evaluate(() => { localStorage.setItem('w40k_calc_v1', JSON.stringify({ texts: { A: 'MY OWN LIST', B: '' } })); });
  await pg.reload();
  await pg.waitForFunction(() => window.__calc?.state);
  const kept = await pg.evaluate(() => window.__calc.state.texts.A);
  console.log('after reload with own list:', JSON.stringify(kept));
  if (kept !== 'MY OWN LIST') fail('an existing attacker list was replaced');
  await pg.evaluate(() => localStorage.setItem('w40k_calc_v1', JSON.stringify({ texts: { A: '', B: '' } })));
  await pg.reload();
  await pg.waitForFunction(() => window.__calc?.state);
  const cleared = await pg.evaluate(() => window.__calc.state.texts.A);
  console.log('after reload with a cleared list:', JSON.stringify(cleared));
  if (cleared !== '') fail('a cleared attacker slot was refilled');
  await browser.close();
} finally { server.kill(); rmSync(dbDir, { recursive: true, force: true }); }
console.log(process.exitCode ? 'e2e default list: FAIL' : 'e2e default list: PASS');
