#!/usr/bin/env node
// The PWA kill switch, tested (never deployed by default): Phase 0, .llm/phase0-workspace-design.md §4.2.
//
//   node web/tools/e2e/killswitch.mjs [app …]        (default: every moved app with a service worker)
//
// If a generated service worker ever misbehaves for installed users, `PWA_KILLSWITCH=<app> npm run build` emits
// web/tools/vite/killswitch-sw.js at /<app>/sw.js instead, and that build is deployed. This proves it works, per app:
//   1. A phone has the current build (web/dist, built first if stale) installed: its service worker controls the
//      page and its w40k-<app>-<version> cache is full. Another app's cache (w40k-<other>-x) is seeded.
//   2. The kill-switch build is published (only sw.js differs). reg.update() finds it: it deletes every
//      w40k-<app>-* cache, unregisters itself and reloads the open page from the network.
//   3. Afterwards: no w40k-<app>-* cache, the other app's cache kept, no registration left once the page has
//      settled, the page works (from the network) on the version it was, and it does NOT keep reloading (the
//      reloaded page registers ./sw.js again, i.e. the kill switch once more: that one has nothing to clear and
//      must not reload the page again).
// No page errors. Output: one "ok"/"FAIL" line per check; exit 1 on any failure.
// The kill-switch build goes to a temp dir (vite build --outDir; sw-plugin writes where the build wrote, A2):
// web/dist is never touched.
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { DIST, REPO_ROOT, launchOptions, startRelay } from './harness.mjs';
import { ensureBuilt } from './build-stamp.mjs';
import { loadPlaywright } from './playwright.mjs';
import { APPS as UPGRADE_APPS, moved } from './upgrade/upgrade-lib.mjs';

const WEB = join(REPO_ROOT, 'web');
const SW_APPS = ['calc', 'terrain'];
const apps = process.argv.slice(2).length ? process.argv.slice(2) : SW_APPS.filter(moved);
for (const a of apps) if (!SW_APPS.includes(a) || !moved(a)) { console.error(`killswitch: ${a} is not a moved app with a service worker (moved: ${SW_APPS.filter(moved).join(', ') || 'none'})`); process.exit(2); }
if (!apps.length) { console.log('killswitch: no app with a service worker has moved into web/apps yet: nothing to test'); process.exit(0); }

let failures = 0;
const check = (label, cond, detail = '') => {
  if (cond) console.log(`  ok   ${label}`);
  else { failures++; console.error(`  FAIL ${label}${detail ? ' — ' + detail : ''}`); }
};
// A hang must not hold the e2e lock forever.
setTimeout(() => { console.error('FAIL killswitch: no result after 300 s per app; stopping'); process.exit(1); }, 300000 * apps.length).unref();

ensureBuilt();
const tmp = mkdtempSync(join(tmpdir(), 'w40k-killswitch-'));
const vite = join(dirname(createRequire(join(WEB, 'package.json')).resolve('vite/package.json')), 'bin', 'vite.js');
const { chromium, devices } = await loadPlaywright();
const browser = await chromium.launch(launchOptions());
try {
  for (const app of apps) {
    const cfg = UPGRADE_APPS[app];
    const version = /const CACHE = 'w40k-[a-z]+-([^']+)';/.exec(readFileSync(join(DIST, app, 'sw.js'), 'utf8'))?.[1];
    // the kill-switch build of this app
    const ks = join(tmp, 'ks', app);
    const r = spawnSync(process.execPath, [vite, 'build', '-c', `apps/${app}/vite.config.mjs`, '--outDir', ks, '--logLevel', 'warn'], {
      cwd: WEB, env: { ...process.env, PWA_KILLSWITCH: app, W40K_VERSION_OVERRIDE: '' }, stdio: ['ignore', 2, 2],
    });
    if (r.status !== 0) throw new Error(`killswitch: the PWA_KILLSWITCH=${app} build exited ${r.status}`);
    const ksSw = readFileSync(join(ks, 'sw.js'), 'utf8');
    check(`${app}: PWA_KILLSWITCH=${app} builds the kill switch at /${app}/sw.js, naming the build it replaces (w40k-${app}-${version})`,
      ksSw.includes('w40k-killswitch') && ksSw.includes(`const REPLACES = 'w40k-${app}-${version}';`) && !ksSw.includes('const SHELL'));

    // the installed user, on the current build; only the published set is served
    const over = join(tmp, 'served', app), empty = join(tmp, 'empty');
    mkdirSync(empty, { recursive: true });
    cpSync(DIST, over, { recursive: true });
    const server = await startRelay({ dbPath: join(tmp, `${app}.db`), env: { STATIC_OVERRIDE_DIR: over, STATIC_DIRS: empty }, external: false });
    const ctx = await browser.newContext({ ...devices['Pixel 7'] });
    const page = await ctx.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push(m.text()); });
    let loads = 0;
    page.on('load', () => { loads++; });
    try {
      await page.goto(`${server.base}/${app}/${cfg.hash ?? ''}`);
      await cfg.ready(page);
      await page.waitForFunction(() => navigator.serviceWorker.getRegistration().then(r => !!r?.active), null, { timeout: 60000, polling: 250 });
      await page.waitForFunction(() => !!navigator.serviceWorker.controller, null, { timeout: 30000 });
      const other = `w40k-${app === 'calc' ? 'terrain' : 'calc'}-x`;
      await page.evaluate((n) => caches.open(n).then(c => c.put(`/${n}-seed`, new Response('seed'))), other);
      const keys = () => page.evaluate((p) => caches.keys().then(k => k.filter(n => n.startsWith(p))), `w40k-${app}-`);
      check(`${app}: installed: the build's service worker controls the page, cache w40k-${app}-${version}`, JSON.stringify(await keys()) === JSON.stringify([`w40k-${app}-${version}`]), (await keys()).join());

      // the kill switch is deployed
      cpSync(join(ks, 'sw.js'), join(over, app, 'sw.js'));
      const before = loads;
      await page.evaluate(() => navigator.serviceWorker.getRegistration().then(r => r.update()));
      let reloaded = false;
      for (let i = 0; i < 200 && !reloaded; i++) { reloaded = loads > before; if (!reloaded) await page.waitForTimeout(100); }
      check(`${app}: the kill switch reloads the open page`, reloaded, `loads ${before} -> ${loads}`);
      await cfg.ready(page);
      // settle: the reloaded page registers ./sw.js (the kill switch) again; it must clear nothing more and not reload
      await page.waitForTimeout(3000);
      const settled = loads;
      await page.waitForTimeout(3000);
      check(`${app}: the page settles (no reload loop: ${settled - before} reload(s), none in the last 3 s)`, loads === settled && settled - before <= 2, `loads ${before} -> ${settled} -> ${loads}`);
      check(`${app}: every w40k-${app}-* cache is deleted`, (await keys()).length === 0, (await keys()).join());
      check(`${app}: the other app's cache (${other}) is kept`, await page.evaluate((n) => caches.has(n), other));
      const reg = await page.evaluate(() => navigator.serviceWorker.getRegistration().then(r => r ? (r.active?.scriptURL ?? 'registered, not active') : null));
      check(`${app}: no service worker registration is left`, reg === null, String(reg));
      check(`${app}: the page works from the network on the version it was (${version})`, (await cfg.shownVersion(page)) === version, String(await cfg.shownVersion(page)));
      check(`${app}: no page errors`, errors.length === 0, errors.join(' | '));
    } finally {
      await ctx.close();
      server.kill();
    }
  }
} catch (e) {
  failures++;
  console.error('killswitch test error', e);
} finally {
  await browser.close();
  rmSync(tmp, { recursive: true, force: true });
}
console.log(failures ? `\nkillswitch: ${failures} check(s) FAILED` : '\nkillswitch: all checks passed');
process.exit(failures ? 1 : 0);
