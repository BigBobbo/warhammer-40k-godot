// End-to-end (one board S6 + the service worker's LAZY list, tools/vite/apps.mjs swLazy): 🔮 Simulate works offline
// once it has been opened online. The calc installs WITHOUT the Simulate files (the engine, the AI, the sim worker,
// their data: LAZY in sw.js); the first online open caches them; offline, a reload of the calc opens Simulate again,
// runs AI play-outs in the sim workers and plays a branch on, all from the service worker's cache. Desktop.
// (.llm/web-deviations.md "Calc Simulate offline after one online open")
//
// Run: cd web && npm run test:e2e:calc:simulate-offline   (screenshots to $CALC_SHOTS, default web/test-results/screenshots/)
import { mkdtempSync, readFileSync } from 'fs';
import { tmpdir } from 'os';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';
import { createRequire } from 'module';
import { startRelay, launchOptions, shotDir, WEB_SHOT_DIR } from '../../../tools/e2e/harness.mjs';
import { parseShell, parseLazy } from '../../../tools/check-dist.mjs';

const require = createRequire(import.meta.url);
let pw;
try { pw = await import('playwright'); } catch { pw = require('playwright'); }
const { chromium } = pw;

const here = dirname(fileURLToPath(import.meta.url));
const DIST = join(here, '..', '..', '..', 'dist');
const dbDir = mkdtempSync(join(tmpdir(), 'w40k-calc-simulate-offline-'));
const SHOTS = shotDir('CALC_SHOTS', { fallback: WEB_SHOT_DIR });
const fx = (n) => readFileSync(join(here, '..', 'fixtures', n), 'utf8');

let failures = 0;
function check(label, cond, detail = '') {
  if (cond) console.log(`  ok   ${label}`);
  else { failures++; console.error(`  FAIL ${label}${detail ? ' — ' + detail : ''}`); }
}

const server = await startRelay({ dbPath: join(dbDir, 'e2e.db') });
const BASE = server.base;
const sw = readFileSync(join(DIST, 'calc', 'sw.js'), 'utf8');
const SHELL = parseShell(sw), LAZY = parseLazy(sw);
const CACHE = /const CACHE = '([^']+)';/.exec(sw)[1];
// Play › Table "🔀 What if…" (SIM's whatif.mjs, boardview openWhatIf): its whatif / whatif-sim chunks and the LAZY files
// only they reach (their own copies of the engine data tables). LAZY too, but Simulate never loads them.
const distText = (u) => readFileSync(join(DIST, 'calc', u === './' ? 'index.html' : u.slice(2)), 'utf8');
const fileName = (u) => u.slice(u.lastIndexOf('/') + 1);
const WHATIF_TABLE = new Set(LAZY.filter(u => /\/whatif-/.test(u)));
for (let grew = true; grew;) {
  grew = false;
  for (const u of [...WHATIF_TABLE]) if (u.endsWith('.js')) for (const f of LAZY) if (!WHATIF_TABLE.has(f) && distText(u).includes(fileName(f))) { WHATIF_TABLE.add(f); grew = true; }
}
for (const o of [...SHELL, ...LAZY.filter(u => !WHATIF_TABLE.has(u))].filter(u => /\.(js|html)$/.test(u) || u === './')) {
  const t = distText(o);
  for (const f of [...WHATIF_TABLE]) if (!/\/whatif-/.test(f) && t.includes(fileName(f))) WHATIF_TABLE.delete(f);
}

/** The LAZY files this version's cache holds. */
const lazyCached = (page) => page.evaluate(async ([name, lazy]) => {
  if (!(await caches.has(name))) return [];
  const c = await caches.open(name);
  const out = [];
  for (const u of lazy) if (await c.match(new URL(u, location.href).href)) out.push(u);
  return out;
}, [CACHE, LAZY]);

/** Both armies on the Board, a turn step, then 🔮 Simulate: a run of 10 AI play-outs to the end of round 1, then ▶ Play this branch. */
async function simulateAndPlay(page, tag, { setUp }) {
  if (setUp) {
    await page.fill('textarea[data-side="A"]', fx('gw-orks-1000.txt'));
    await page.click('button[data-action="parse"][data-side="A"]');
    await page.fill('textarea[data-side="B"]', fx('nr-custodes-1995.txt'));
    await page.click('button[data-action="parse"][data-side="B"]');
  }
  // (after a reload the calc reopens where it was, the armies and the plan kept: only the Board view is needed)
  if (!(await page.locator('#board-svg').count())) await page.click('button[data-action="view"][data-value="board"]');
  await page.waitForSelector('#board-svg');
  if (setUp) {
    for (const X of ['A', 'B']) if (await page.locator(`button[data-action="board-place-all"][data-side="${X}"]`).count()) await page.locator(`button[data-action="board-place-all"][data-side="${X}"]`).first().click();
    if (await page.locator('button[data-action="board-step-add"]').count()) await page.locator('button[data-action="board-step-add"]').first().click();
  }
  await page.waitForSelector('#board-whatif');
  await page.click('#board-whatif');
  await page.waitForSelector('#whatif-run, #whatif-error', { timeout: 120000 });
  check(`${tag}: the what-if opened (the engine and the AI loaded)`, (await page.locator('#whatif-run').count()) === 1, (await page.textContent('#whatif-body')).slice(0, 200));
  await page.selectOption('#whatif-horizon', '1');
  await page.fill('#whatif-n', '10');
  await page.click('#whatif-run');
  await page.waitForFunction(() => /play-outs in/.test(document.querySelector('#whatif-body')?.textContent ?? ''), null, { timeout: 300000 }).catch(() => {});
  const res = await page.textContent('#whatif-body');
  check(`${tag}: 10 AI play-outs in the sim workers give the option's result`, /1 options × 10 play-outs in/.test(res), res.slice(-300));
  await page.screenshot({ path: join(SHOTS, `calc_simulate_offline_${tag}_run.png`) });
  await page.locator('text=Play this branch').first().click();
  await page.waitForSelector('#calc-live-board svg', { timeout: 120000 }).catch(() => {});
  check(`${tag}: ▶ Play this branch opens the live game`, (await page.locator('#calc-live-board svg').count()) === 1 && /Round 1 · COMMAND · P1/.test(await page.textContent('#calc-live-panel')));
  await page.screenshot({ path: join(SHOTS, `calc_simulate_offline_${tag}_live.png`) });
  await page.click('#whatif-close');
}

try {
  const browser = await chromium.launch(launchOptions());
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  const page = await ctx.newPage();
  const errs = [], swFetched = [];
  page.on('console', m => { if (m.type() === 'error') errs.push(m.text()); });
  page.on('pageerror', e => errs.push(String(e)));
  // (requests the service worker itself makes, to the network: install downloads, first-use fetches)
  ctx.on('request', (r) => { if (r.serviceWorker()) swFetched.push(new URL(r.url()).pathname); });

  check('sw.js leaves the Simulate files to first use (LAZY: the engine, the sim worker, the what-if, the live game)',
    LAZY.some(u => /enginedata-/.test(u)) && LAZY.some(u => /sim\.worker-/.test(u)) && LAZY.some(u => /whatiftab-/.test(u)) && LAZY.some(u => /livegame-/.test(u)) && !LAZY.some(u => SHELL.includes(u)),
    JSON.stringify(LAZY));
  await page.goto(`${BASE}/calc/`);
  await page.waitForSelector('textarea[data-side="A"]', { timeout: 30000 });
  await page.evaluate(() => navigator.serviceWorker.ready);
  // the page is controlled once the worker has claimed it (activate -> clients.claim)
  await page.waitForFunction(() => !!navigator.serviceWorker.controller, null, { timeout: 30000 });
  const cached0 = await page.evaluate(async (name) => (await caches.has(name)) ? (await (await caches.open(name)).keys()).length : 0, CACHE);
  check(`install: the shell is cached whole (${SHELL.length} files)`, cached0 === SHELL.length, `${cached0} cached`);
  check('install: none of the LAZY files was downloaded', (await lazyCached(page)).length === 0 && !swFetched.some(p => LAZY.some(u => p.endsWith(u.slice(1)))),
    JSON.stringify(await lazyCached(page)));

  // online: the first open caches what it loads
  await simulateAndPlay(page, 'online', { setUp: true });
  // (Simulate's files: every LAZY file but the Board-on-BoardUI chunk, which only ?board=ui loads, one board P1, and the
  // Play › Table "🔀 What if…" files (WHATIF_TABLE above), which Simulate never loads)
  const SIMULATE = LAZY.filter(u => !/\/boardui-/.test(u) && !WHATIF_TABLE.has(u));
  console.log(`  (LAZY: ${LAZY.length}; Play › Table what-if only: ${WHATIF_TABLE.size})`);
  const kept = await lazyCached(page);
  check(`online first open: the Simulate files it loaded are in the cache now (${SIMULATE.filter(u => kept.includes(u)).length} of ${SIMULATE.length})`,
    SIMULATE.every(u => kept.includes(u)), `missing ${SIMULATE.filter(u => !kept.includes(u)).join(', ')}`);

  // offline: a reload, then Simulate again, all from the service worker's cache. The browser's own HTTP cache is
  // emptied and turned off first: only the service worker can serve the files then (a cache-less probe: deleting the
  // LAZY entries here makes the offline Simulate fail).
  const cdp = await ctx.newCDPSession(page);
  await cdp.send('Network.clearBrowserCache');
  await cdp.send('Network.setCacheDisabled', { cacheDisabled: true });
  await ctx.setOffline(true);
  await page.reload();
  await page.waitForFunction(() => !!window.__calc?.board?.(), null, { timeout: 30000 });
  check('offline: the calc reloads from the cache (armies and plan kept)', await page.evaluate(() => !!navigator.serviceWorker.controller && window.__calc.board().units.length >= 4));
  const errs0 = errs.length;
  await simulateAndPlay(page, 'offline', { setUp: false });
  const offlineErrs = errs.slice(errs0).filter(e => !/\/api\/|Failed to fetch|ERR_INTERNET_DISCONNECTED|net::/.test(e));
  check('offline: no console errors from Simulate (network errors of the relay API aside)', offlineErrs.length === 0, offlineErrs.join(' | '));
  await ctx.setOffline(false);
  const onlineErrs = errs.slice(0, errs0);
  check('online: no console errors', onlineErrs.length === 0, onlineErrs.join(' | '));
  await ctx.close();

  // a device that installed the calc but never opened Simulate online: offline, Simulate says why it cannot start
  const ctx2 = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  const p2 = await ctx2.newPage();
  await p2.goto(`${BASE}/calc/`);
  await p2.waitForSelector('textarea[data-side="A"]', { timeout: 30000 });
  await p2.evaluate(() => navigator.serviceWorker.ready);
  await p2.waitForFunction(() => !!navigator.serviceWorker.controller, null, { timeout: 30000 });
  await p2.fill('textarea[data-side="A"]', fx('gw-orks-1000.txt'));
  await p2.click('button[data-action="parse"][data-side="A"]');
  await p2.fill('textarea[data-side="B"]', fx('nr-custodes-1995.txt'));
  await p2.click('button[data-action="parse"][data-side="B"]');
  await p2.click('button[data-action="view"][data-value="board"]');
  await p2.waitForSelector('#board-svg');
  for (const X of ['A', 'B']) if (await p2.locator(`button[data-action="board-place-all"][data-side="${X}"]`).count()) await p2.locator(`button[data-action="board-place-all"][data-side="${X}"]`).first().click();
  const cdp2 = await ctx2.newCDPSession(p2);
  await cdp2.send('Network.clearBrowserCache');
  await cdp2.send('Network.setCacheDisabled', { cacheDisabled: true });
  await ctx2.setOffline(true);
  await p2.click('#board-whatif');
  await p2.waitForSelector('#whatif-error', { timeout: 60000 }).catch(() => {});
  const why = (await p2.locator('#whatif-error').count()) ? await p2.textContent('#whatif-error') : '';
  check('never opened online, then offline: Simulate says it must be opened once with a connection', /offline.*opened.*with a connection/.test(why), why);
  await p2.screenshot({ path: join(SHOTS, 'calc_simulate_offline_never_opened.png') });
  await ctx2.close();
  await browser.close();
} catch (err) {
  failures++;
  console.error(err);
} finally {
  server.kill();
}
console.log(failures ? `\n${failures} FAILED` : '\nall passed');
process.exit(failures ? 1 : 0);
