// The attacker's default list: a fresh device opens /calc/ with list "A" (double-Telemon Custodes, 2000 points at the
// Munitorum Field Manual v1.7 points) as army A;
// a device that already has its own attacker list keeps it, and a cleared one stays cleared;
// "↺ Default list" on army A brings the default back over another list. Run: cd server && node tests/e2e-calc-default-list.mjs
import { spawn } from 'child_process';
import { mkdtempSync, mkdirSync, rmSync, existsSync, readFileSync } from 'fs';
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
  if (a.side !== 'A' || a.faction !== 'Adeptus Custodes' || a.name !== 'A' || a.units !== 11) fail('default list not loaded as the attacker');
  if (!logs.some(l => l.includes('loaded the default list'))) fail('no log line for the default list');
  if (!(await pg.getByText('11 units · A', { exact: true }).first().isVisible())) fail('list name not on screen');
  // the default list is priced at today's points (Munitorum Field Manual v1.7): nothing flagged
  await pg.waitForSelector('#points-A');
  const pts = (await pg.textContent('#points-A')).replace(/\s+/g, ' ').trim();
  console.log('default list points:', pts);
  if (!/✓ Points: all 12 datasheets cost what the rules data says/.test(pts)) fail(`default list not at today's points: ${pts}`);
  await pg.screenshot({ path: join(SHOTS, 'calc-default-attacker.png'), fullPage: false });
  if (await pg.locator('#load-default-A').count()) fail('the "Default list" button shows while the default is loaded');
  // another list in army A, then "↺ Default list" brings the default back
  const other = readFileSync(join(here, 'fixtures', 'nr-custodes-1995.txt'), 'utf8');
  await pg.fill('textarea[data-side="A"]', other);
  await pg.tap('button[data-action="parse"][data-side="A"]');
  await pg.waitForFunction(() => window.__calc.atkArmy()?.name !== 'A');
  const before = await pg.evaluate(() => window.__calc.atkArmy()?.name);
  console.log('other list loaded:', JSON.stringify(before));
  await pg.locator('#load-default-A').scrollIntoViewIfNeeded();
  await pg.screenshot({ path: join(SHOTS, 'calc-default-button-before.png') });
  await pg.tap('#load-default-A');
  await pg.waitForFunction(() => window.__calc.atkArmy()?.name === 'A');
  const back = await pg.evaluate(() => ({ name: window.__calc.atkArmy().name, units: window.__calc.atkArmy().units.length }));
  console.log('after "Default list":', JSON.stringify(back));
  if (back.units !== 11) fail('"Default list" did not load the default');
  if (!logs.some(l => l.includes('army A: back to the default list'))) fail('no log line for "Default list"');
  if (await pg.locator('#load-default-A').count()) fail('the button stays after the default is back');
  await pg.evaluate(() => window.scrollTo(0, 0));
  await pg.screenshot({ path: join(SHOTS, 'calc-default-button-after.png') });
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
