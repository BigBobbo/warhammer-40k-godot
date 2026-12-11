// End-to-end: a Telemon in its default kit (list "A") shows Dual Caestus Fists and 2× Twin Neutronium Cascade
// Projectors on the 📜 Rules sheet (data-patches.mjs KIT_COPY_PATCHES), not the first wargear option.
//
// Run: cd server && node tests/e2e-calc-kitcopies.mjs   (screenshots to $CALC_SHOTS, default tests/screenshots/)
import { spawn } from 'child_process';
import { mkdtempSync, existsSync, readFileSync, mkdirSync } from 'fs';
import { tmpdir } from 'os';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';
import { createRequire } from 'module';

const require = createRequire(import.meta.url);
let pw;
try { pw = await import('playwright'); } catch { pw = require('playwright'); }
const { chromium, devices } = pw;

const here = dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.E2E_PORT) || 19900 + Math.floor(Math.random() * 90);
const BASE = `http://localhost:${PORT}`;
const dbDir = mkdtempSync(join(tmpdir(), 'w40k-calc-kitcopies-'));
const SHOTS = process.env.CALC_SHOTS ?? join(here, 'screenshots');
mkdirSync(SHOTS, { recursive: true });

let failures = 0;
function check(label, cond, detail = '') {
  if (cond) console.log(`  ok   ${label}`);
  else { failures++; console.error(`  FAIL ${label}${detail ? ' — ' + detail : ''}`); }
}

const server = spawn(process.execPath, [join(here, '..', 'relay-server.js')], { env: { ...process.env, PORT: String(PORT), DB_PATH: join(dbDir, 'e2e.db') }, stdio: ['ignore', 'pipe', 'pipe'] });
let serverLog = '';
server.stdout.on('data', (d) => { serverLog += d; });
server.stderr.on('data', (d) => { serverLog += d; });
async function waitForServer() {
  for (let i = 0; i < 50; i++) {
    try { if ((await fetch(`${BASE}/api/health`)).ok) return; } catch { /* not up */ }
    await new Promise(r => setTimeout(r, 200));
  }
  throw new Error('relay server did not come up:\n' + serverLog);
}



const PREINSTALLED = '/opt/pw-browsers/chromium';
try {
  await waitForServer();
  const browser = await chromium.launch(existsSync(PREINSTALLED) ? { executablePath: PREINSTALLED } : {});
  const ctx = await browser.newContext({ ...devices['Pixel 7'] });
  const page = await ctx.newPage();
  const errs = [];
  page.on('console', m => { if (m.type() === 'error') errs.push(m.text()); });
  page.on('pageerror', e => errs.push(String(e)));
  // a fresh device: army A is list "A" (two Telemons in their default kit)
  await page.goto(`${BASE}/calc/`);
  await page.waitForSelector('textarea[data-side="A"]', { timeout: 30000 });
  await page.waitForFunction(() => window.__calc?.state?.armies?.A?.name === 'A');
  await page.tap('#tool-rules');
  await page.waitForSelector('#crib-sheet');
  const tel = page.locator('.crib-unit[data-crib-unit^="Telemon Heavy Dreadnought"]').first();
  const rows = await tel.evaluate(u => [...u.querySelectorAll('.crib-wpn tr[data-crib-weapon]')].map(r => [...r.cells].map(c => c.textContent.replace(/\s+/g, ' ').trim()).join(' | ')));
  console.log(rows.join('\n'));
  check('📜 Rules: the Telemon has 2× Twin Neutronium Cascade Projectors', rows.some(r => /^2× Twin Neutronium Cascade Projectors/.test(r)), rows.join(' / '));
  check('📜 Rules: the Telemon has Dual Caestus Fists, A7', rows.some(r => /^Dual Caestus Fists/.test(r) && /\b7\b/.test(r)), rows.join(' / '));
  check('📜 Rules: no Adrathic Desolator or single Caestus Fist (not in the list)', !rows.some(r => /Adrathic Desolator|^Caestus Fist/.test(r)));
  await tel.scrollIntoViewIfNeeded();
  await tel.screenshot({ path: join(SHOTS, 'calc_kitcopies_telemon_rules.png') });
  check('no console errors', errs.length === 0, errs.join(' | '));
  await browser.close();
} catch (err) {
  failures++;
  console.error(err);
} finally {
  server.kill();
}
console.log(failures ? `\n${failures} FAILED` : '\nall passed');
process.exit(failures ? 1 : 0);
