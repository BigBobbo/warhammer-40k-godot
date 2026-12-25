// Installed-user upgrade test, shared by calc-upgrade.mjs and terrain-upgrade.mjs.
//
// Phase 0 S2 skeleton (.llm/phase0-workspace-design.md §4.2, §5.6 job "upgrade", A28): it proves the
// harness on legacy -> legacy-with-a-bumped-version, before any app moves. S6/S7 point --new at the
// generated build (web/dist) so it proves that a user who has the last unbundled release installed
// is taken over cleanly by the bundled one.
//
// What it does, for one app (calc or terrain):
//   1. A relay serves the OLD set (--legacy DIR: a server/public tree of an unbundled release; default: the
//      release in web/tools/legacy-ref.txt, from `git archive`, since the working tree has none after S8) through
//      STATIC_OVERRIDE_DIR, which the relay reads on every request, so the "server" can be changed
//      under a running page.
//   2. A phone opens /<app>/; the service worker installs, takes control and has every file of its
//      SHELL in `w40k-<app>-<old>`.
//   3. Release 1 is published. A plain reload (an update found by navigation, A28) installs it; the
//      untouched page reloads itself into it; only `w40k-<app>-<v1>` is left.
//   4. Release 2 is published. On a page in use (a key was pressed), reg.update() finds it: the page
//      keeps running v1 and shows #update-banner; its Reload opens v2.
//   5. Offline, a reload still opens v2 from the cache.
//   No page errors anywhere.
//
// Releases: by default each one is the OLD set with the version bumped in <app>/version.mjs and
// <app>/sw.js (as a real release changes them together). --new DIR publishes that tree instead as
// release 1 (release 2 is then DIR with its version bumped the same way).
//
// ONCE THE APP HAS MOVED into web/apps/<app> (terrain from S6, calc from S7) the test is the real one
// (design §7 S6d, A28): runMovedUpgrade() below. The legacy set is the last unbundled release (default:
// `git archive` of web/tools/legacy-ref.txt's server/public, or --legacy DIR); the next release is the
// generated build (default web/dist, built first if stale; or --new DIR, a web/dist-shaped tree). It runs
// the takeover twice, each in a fresh browser (a fresh install):
//   update      the page is in use (a key was pressed); reg.update() finds the new build: the page keeps
//               the old version and shows #update-banner; Reload opens the new one;
//   navigation  (A28) a plain reload, as real users get updates: the reload's update check installs the
//               new build, and the untouched page reloads itself into it.
// Each time: the old w40k-<app>-<old> cache is deleted, another app's cache (seeded before) is kept, the
// new w40k-<app>-<new> cache holds every file of the new SHELL; then offline, a reload opens the new
// version from the cache (terrain: and its AR module loads from it too; calc (S7d): the player's w40k_calc_*
// localStorage and a photo in the w40k_calc_photos IndexedDB, seeded on the legacy release, are kept, and a list
// shared to the app, /calc/?share_text=…, opens from the cache and is taken). No page errors.
//
// Output: one "ok"/"FAIL" line per check; exit 1 on any failure.
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { DIST, REPO_ROOT, launchOptions, startRelay } from '../harness.mjs';
import { ensureBuilt } from '../build-stamp.mjs';
import { loadPlaywright } from '../playwright.mjs';

export const APPS = {
  calc: {
    ready: (page) => page.waitForFunction(() => window.__calc?.state, null, { timeout: 60000 }),
    shownVersion: (page) => page.evaluate(() => document.querySelector('#app-version-mini')?.textContent.trim().replace(/^v/, '') ?? null),
    banner: 'A new version of the app is ready.',
    // (the moved-app test, design §7 S7d) before the takeover, on the legacy release: what the player has saved on this
    // device. Every w40k_calc_* localStorage key (the app's own state, plus a probe value), and a photo in the
    // w40k_calc_photos IndexedDB (photoview.mjs: database version 1, object store "photos", out-of-line keys).
    seed: (page) => page.evaluate(async () => {
      // the app's own saved state, as its persist() writes it (the legacy page saves it on a change, not on load):
      // the two army lists on screen, the view, the phase
      const st = window.__calc.state;
      if (!localStorage.getItem('w40k_calc_v1')) {
        localStorage.setItem('w40k_calc_v1', JSON.stringify({ view: st.view, texts: st.texts, side: st.side, phase: st.phase, setups: st.setups, attach: st.attach, charge: st.charge }));
      }
      localStorage.setItem('w40k_calc_upgrade_probe', 'kept across the upgrade');
      await new Promise((res, rej) => {
        const r = indexedDB.open('w40k_calc_photos', 1);
        r.onupgradeneeded = () => { if (!r.result.objectStoreNames.contains('photos')) r.result.createObjectStore('photos'); };
        r.onerror = () => rej(r.error);
        r.onsuccess = () => {
          const t = r.result.transaction('photos', 'readwrite');
          t.objectStore('photos').put({ probe: 'a photo kept across the upgrade' }, 'upgrade-probe');
          t.oncomplete = () => { r.result.close(); res(); };
          t.onerror = () => rej(t.error);
        };
      });
      const keys = Object.keys(localStorage).filter(k => k.startsWith('w40k_calc_')).sort();
      return { keys, texts: JSON.parse(localStorage.getItem('w40k_calc_v1')).texts };
    }),
    // offline, after the upgrade: the saved data is still there, and a list shared to the installed app
    // (manifest share_target: /calc/?share_text=…) opens it from the cache and is taken by the page
    offline: async (page, { base, seeded }) => {
      const kept = await page.evaluate(async () => {
        const keys = Object.keys(localStorage).filter(k => k.startsWith('w40k_calc_')).sort();
        const photo = await new Promise((res) => {
          const r = indexedDB.open('w40k_calc_photos', 1);
          r.onerror = () => res(`open failed: ${r.error}`);
          r.onsuccess = () => {
            try {
              const g = r.result.transaction('photos', 'readonly').objectStore('photos').get('upgrade-probe');
              g.onsuccess = () => { r.result.close(); res(g.result?.probe ?? null); };
              g.onerror = () => res(`get failed: ${g.error}`);
            } catch (e) { res(`no photos store: ${e}`); }
          };
        });
        let texts = null;
        try { texts = JSON.parse(localStorage.getItem('w40k_calc_v1'))?.texts ?? null; } catch { /* checked below */ }
        return { keys, probe: localStorage.getItem('w40k_calc_upgrade_probe'), photo, texts, onScreen: window.__calc.state.texts };
      });
      const lost = (seeded?.keys ?? []).filter(k => !kept.keys.includes(k));
      const logs = [];
      const onLog = (m) => logs.push(m.text());
      page.on('console', onLog);
      await page.goto(`${base}/calc/?share_text=${encodeURIComponent('upgrade share probe')}`);
      await page.waitForFunction(() => window.__calc?.state, null, { timeout: 60000 });
      const taken = await page.waitForFunction(() => location.search === '', null, { timeout: 15000 }).then(() => true, () => false);
      const shared = await page.evaluate(() => ({ url: location.href, version: document.querySelector('#app-version-mini')?.textContent.trim() }));
      page.off('console', onLog);
      return [
        { ok: lost.length === 0 && kept.probe === 'kept across the upgrade' && (seeded?.keys ?? []).includes('w40k_calc_v1'),
          label: `the player's saved data is kept: every w40k_calc_* localStorage key (${(seeded?.keys ?? []).join(', ')})`, detail: JSON.stringify({ lost, keys: kept.keys, probe: kept.probe }) },
        { ok: !!seeded?.texts?.A && JSON.stringify(kept.texts) === JSON.stringify(seeded.texts) && JSON.stringify(kept.onScreen) === JSON.stringify(seeded.texts),
          label: 'the saved army lists (w40k_calc_v1) are the ones the new version opens', detail: JSON.stringify({ seeded: seeded?.texts && Object.keys(seeded.texts), kept: kept.texts && Object.keys(kept.texts) }) },
        { ok: kept.photo === 'a photo kept across the upgrade', label: 'a photo in the w40k_calc_photos IndexedDB is kept', detail: String(kept.photo) },
        { ok: taken && logs.some(l => l.includes('[calc] text shared to the app: 19 characters')),
          label: 'a list shared to the app (/calc/?share_text=…) opens from the cache and is taken', detail: JSON.stringify({ taken, shared, logs: logs.filter(l => l.includes('shared')) }) },
      ];
    },
  },
  terrain: {
    ready: (page) => page.waitForFunction(() => window.__terrain?.S, null, { timeout: 60000 }),
    shownVersion: (page) => page.evaluate(() => window.__terrain?.version ?? null),
    banner: 'A new version of Terrain Setup is ready.',
    // (the moved-app test opens a set-up, so AR is one tap away)
    hash: '#/take-and-hold/disruption/B',
    // offline, after the upgrade: AR's module (a lazy chunk, with three) comes from the cache too. This browser has
    // no WebXR: a module that loaded says exactly that; one that did not load would say why not.
    offline: async (page) => {
      await page.waitForSelector('#map-svg', { timeout: 15000 });
      await page.tap('#tb-ar');
      await page.waitForSelector('dialog#sheet[open]', { timeout: 10000 });
      const r = await page.evaluate(() => ({ kind: document.getElementById('sheet').dataset.kind, text: document.getElementById('sheet').textContent }));
      await page.tap('#sheet-ok');
      return { ok: r.kind === 'ar-unsupported' && !/Failed to fetch|import/i.test(r.text), label: 'its AR module loads from the cache too', detail: JSON.stringify(r) };
    },
  },
};

/** Whether the app has moved into web/apps/<app> (its build is the next release). */
export const moved = (app) => existsSync(join(REPO_ROOT, 'web', 'apps', app, 'vite.config.mjs'));

function parseArgs(argv) {
  const o = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--legacy') o.legacy = argv[++i];
    else if (a === '--new') o.next = argv[++i];
    else throw new Error(`unknown argument ${a} (usage: [--legacy DIR] [--new DIR])`);
  }
  return o;
}

const versionOf = (root, app) => {
  const src = readFileSync(join(root, app, 'version.mjs'), 'utf8');
  const m = /['"](\d+\.\d+\.\d+[^'"]*)['"]/.exec(src);
  if (!m) throw new Error(`no version literal in ${join(root, app, 'version.mjs')}`);
  return m[1];
};

const shellOf = (swSrc) => {
  const i = swSrc.indexOf('const SHELL = [');
  return [...swSrc.slice(i, swSrc.indexOf('];', i)).matchAll(/'([^']+)'/g)].map(m => m[1]);
};

/** Copy `root` into `over`, then bump `from` -> `to` in <app>/version.mjs and <app>/sw.js. */
function publish(over, root, app, from, to) {
  rmSync(over, { recursive: true, force: true });
  mkdirSync(over, { recursive: true });
  cpSync(root, over, { recursive: true });
  if (from === to) return;
  for (const f of ['version.mjs', 'sw.js']) {
    const p = join(over, app, f);
    const src = readFileSync(p, 'utf8');
    if (!src.includes(from)) throw new Error(`${app}/${f} does not contain ${from}`);
    writeFileSync(p, src.replaceAll(from, to));
  }
}

export async function runUpgrade(app, argv = process.argv.slice(2)) {
  const cfg = APPS[app];
  if (!cfg) throw new Error(`unknown app ${app}`);
  const args = parseArgs(argv);
  if (moved(app)) return runMovedUpgrade(app, cfg, args);
  // (no working-tree server/public since Phase 0 S8: the default legacy set is the legacy-ref release)
  const legacy = args.legacy ?? legacyFromRef(mkdtempSync(join(tmpdir(), `w40k-upgrade-${app}-legacy-`))).root;
  if (!existsSync(join(legacy, app, 'sw.js'))) throw new Error(`${legacy} has no ${app}/sw.js (not a server/public tree)`);
  const oldV = versionOf(legacy, app);
  const r1Root = args.next ?? legacy;
  const r1Base = args.next ? versionOf(args.next, app) : oldV;
  const v1 = args.next ? r1Base : '9.9.8';
  const v2 = '9.9.9';

  let failures = 0;
  const check = (label, cond, detail = '') => {
    if (cond) console.log(`  ok   ${label}`);
    else { failures++; console.error(`  FAIL ${label}${detail ? ' — ' + detail : ''}`); }
  };

  // A hang must not hold the e2e lock forever: give up after 5 minutes.
  setTimeout(() => { console.error(`FAIL ${app} upgrade: no result after 300 s; stopping`); process.exit(1); }, 300000).unref();
  const tmp = mkdtempSync(join(tmpdir(), `w40k-upgrade-${app}-`));
  const over = join(tmp, 'served');
  publish(over, legacy, app, oldV, oldV);
  const { chromium, devices } = await loadPlaywright();
  const server = await startRelay({ dbPath: join(tmp, 'u.db'), env: { STATIC_OVERRIDE_DIR: over }, external: false });
  console.log(`${app} upgrade: ${legacy} (${oldV}) -> ${args.next ?? 'the same files'} (${v1}) -> ${v2}; relay ${server.base}`);
  const browser = await chromium.launch(launchOptions());
  const errors = [];
  try {
    const ctx = await browser.newContext({ ...devices['Pixel 7'] });
    const page = await ctx.newPage();
    page.on('pageerror', (e) => errors.push(String(e)));
    page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push(m.text()); });
    const url = `${server.base}/${app}/`;
    const cacheKeys = () => page.evaluate((p) => caches.keys().then(k => k.filter(n => n.startsWith(p)).sort()), `w40k-${app}-`);
    const shown = async (v) => {
      for (let i = 0; i < 300; i++) {
        try { if ((await cfg.shownVersion(page)) === v) return true; } catch { /* navigating */ }
        await page.waitForTimeout(100);
      }
      return false;
    };

    // 1-2: the installed user
    await page.goto(url);
    await cfg.ready(page);
    // (the worker is active once its whole SHELL is cached; at most 60 s)
    await page.waitForFunction(() => navigator.serviceWorker.getRegistration().then(r => !!r?.active), null, { timeout: 60000, polling: 250 });
    await page.waitForFunction(() => !!navigator.serviceWorker.controller, null, { timeout: 30000 });
    check(`old release ${oldV} runs and its service worker controls the page`, (await cfg.shownVersion(page)) === oldV, await cfg.shownVersion(page));
    const shell = shellOf(readFileSync(join(legacy, app, 'sw.js'), 'utf8'));
    const missing = await page.evaluate(async ([name, shell]) => {
      if (!(await caches.has(name))) return ['(no such cache)'];
      const c = await caches.open(name), out = [];
      for (const u of shell) if (!(await c.match(new URL(u, location.href).href))) out.push(u);
      return out;
    }, [`w40k-${app}-${oldV}`, shell]);
    check(`w40k-${app}-${oldV} holds every file of its SHELL (${shell.length})`, missing.length === 0, `missing: ${missing.join(' ')}`);

    // 3: release 1, found by navigation; the untouched page reloads into it
    publish(over, r1Root, app, r1Base, v1);
    await page.reload();
    check(`release ${v1}: found on navigation, the untouched page reloads into it`, await shown(v1), String(await cfg.shownVersion(page).catch(() => null)));
    await cfg.ready(page);
    check(`only w40k-${app}-${v1} is left`, JSON.stringify(await cacheKeys()) === JSON.stringify([`w40k-${app}-${v1}`]), (await cacheKeys()).join());

    // 4: release 2, found by reg.update() on a page in use: the banner, then Reload
    publish(over, r1Root, app, r1Base, v2);
    await page.keyboard.press('Shift');
    await page.evaluate(() => navigator.serviceWorker.getRegistration().then(r => r.update()));
    const bar = await page.waitForSelector('#update-banner', { timeout: 30000 }).then(() => true, () => false);
    check(`release ${v2}: a page in use keeps ${v1} and shows the update banner`, bar && (await cfg.shownVersion(page)) === v1
      && (await page.textContent('#update-banner')).includes(cfg.banner), bar ? await page.textContent('#update-banner') : 'no banner');
    if (bar) await page.tap('#update-reload');
    check(`Reload on the banner opens ${v2}`, await shown(v2), String(await cfg.shownVersion(page).catch(() => null)));
    await cfg.ready(page);
    check(`only w40k-${app}-${v2} is left`, JSON.stringify(await cacheKeys()) === JSON.stringify([`w40k-${app}-${v2}`]), (await cacheKeys()).join());

    // 5: offline
    await ctx.setOffline(true);
    await page.reload();
    await cfg.ready(page);
    check(`offline: a reload opens ${v2} from the cache`, (await cfg.shownVersion(page)) === v2, String(await cfg.shownVersion(page)));
    await ctx.setOffline(false);

    check('no page errors', errors.length === 0, errors.join(' | '));
    await ctx.close();
  } catch (e) {
    failures++;
    console.error('upgrade test error', e);
  } finally {
    await browser.close();
    server.kill();
    rmSync(tmp, { recursive: true, force: true });
  }
  console.log(failures ? `\n${app} upgrade: ${failures} check(s) FAILED` : `\n${app} upgrade: all checks passed`);
  return failures;
}

// ---- the app has moved: the last unbundled release -> the generated build ------------------------------------

/** The legacy release's server/public, extracted from git (web/tools/legacy-ref.txt) into dir. */
function legacyFromRef(dir) {
  const ref = readFileSync(join(REPO_ROOT, 'web', 'tools', 'legacy-ref.txt'), 'utf8').trim();
  mkdirSync(dir, { recursive: true });
  const tar = join(dir, 'legacy.tar');
  execFileSync('git', ['-C', REPO_ROOT, 'archive', '--format=tar', '-o', tar, ref, 'server/public']);
  execFileSync('tar', ['-xf', tar, '-C', dir]);
  rmSync(tar);
  return { root: join(dir, 'server', 'public'), ref };
}

/** The version a generated sw.js names: const CACHE = 'w40k-<app>-<version>'; */
const builtVersionOf = (root, app) => {
  const m = new RegExp(`const CACHE = 'w40k-${app}-([^']+)';`).exec(readFileSync(join(root, app, 'sw.js'), 'utf8'));
  if (!m) throw new Error(`${join(root, app, 'sw.js')} names no w40k-${app}-<version> cache`);
  return m[1];
};

async function runMovedUpgrade(app, cfg, args) {
  let failures = 0;
  const check = (label, cond, detail = '') => {
    if (cond) console.log(`  ok   ${label}`);
    else { failures++; console.error(`  FAIL ${label}${detail ? ' — ' + detail : ''}`); }
  };
  // A hang must not hold the e2e lock forever: give up after 10 minutes (two installs, each up to 60 s per wait).
  setTimeout(() => { console.error(`FAIL ${app} upgrade: no result after 600 s; stopping`); process.exit(1); }, 600000).unref();
  const tmp = mkdtempSync(join(tmpdir(), `w40k-upgrade-${app}-`));
  let legacy = args.legacy, legacyFrom = args.legacy;
  if (!legacy) {
    const l = legacyFromRef(join(tmp, 'legacy'));
    legacy = l.root;
    legacyFrom = `legacy-ref ${l.ref.slice(0, 12)}`;
  }
  if (!existsSync(join(legacy, app, 'sw.js'))) throw new Error(`${legacy} has no ${app}/sw.js (not a server/public tree of an unbundled release)`);
  let next = args.next;
  if (!next) { ensureBuilt(); next = DIST; }
  if (!existsSync(join(next, app, 'sw.js'))) throw new Error(`${next} has no ${app}/sw.js (not a web/dist tree; run npm run build)`);
  const oldV = versionOf(legacy, app);
  const newV = builtVersionOf(next, app);
  const other = app === 'calc' ? 'terrain' : 'calc';
  const otherCache = `w40k-${other}-x`;
  const oldShell = shellOf(readFileSync(join(legacy, app, 'sw.js'), 'utf8'));
  const newShell = shellOf(readFileSync(join(next, app, 'sw.js'), 'utf8'));

  const over = join(tmp, 'served');
  const empty = join(tmp, 'empty');
  mkdirSync(empty, { recursive: true });
  const { chromium, devices } = await loadPlaywright();
  // Only the published set is served: the override dir (read on every request) over an empty static root.
  const server = await startRelay({ dbPath: join(tmp, 'u.db'), env: { STATIC_OVERRIDE_DIR: over, STATIC_DIRS: empty }, external: false });
  console.log(`${app} upgrade: the last unbundled release ${oldV} (${legacyFrom}) -> the build ${newV} (${next}); relay ${server.base}`);
  check(`the build ships a new version (${oldV} -> ${newV}): its cache name differs from the legacy one (§4.2)`, oldV !== newV);
  const browser = await chromium.launch(launchOptions());
  const errors = [];
  try {
    for (const mode of ['update', 'navigation']) {
      console.log(`${mode === 'update' ? 'a page in use, reg.update()' : 'a plain reload (A28)'}:`);
      publish(over, legacy, app, oldV, oldV);
      const ctx = await browser.newContext({ ...devices['Pixel 7'] });
      const page = await ctx.newPage();
      page.on('pageerror', (e) => errors.push(`${mode}: ${e}`));
      page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push(`${mode}: ${m.text()}`); });
      const cacheKeys = () => page.evaluate((p) => caches.keys().then(k => k.filter(n => n.startsWith(p)).sort()), `w40k-${app}-`);
      const missingIn = (name, shell) => page.evaluate(async ([name, shell]) => {
        if (!(await caches.has(name))) return ['(no such cache)'];
        const c = await caches.open(name), out = [];
        for (const u of shell) if (!(await c.match(new URL(u, location.href).href))) out.push(u);
        return out;
      }, [name, shell]);
      const shown = async (v) => {
        for (let i = 0; i < 300; i++) {
          try { if ((await cfg.shownVersion(page)) === v) return true; } catch { /* navigating */ }
          await page.waitForTimeout(100);
        }
        return false;
      };

      // the installed user: the legacy release, its service worker in control, its cache full
      await page.goto(`${server.base}/${app}/${cfg.hash ?? ''}`);
      await cfg.ready(page);
      await page.waitForFunction(() => navigator.serviceWorker.getRegistration().then(r => !!r?.active), null, { timeout: 60000, polling: 250 });
      await page.waitForFunction(() => !!navigator.serviceWorker.controller, null, { timeout: 30000 });
      // the installed user opens the app again: this page starts under the service worker (the app only offers or
      // makes a takeover on a page that had a controller when it loaded)
      await page.reload();
      await cfg.ready(page);
      check(`${mode}: the legacy release ${oldV} runs, its service worker in control from the start`, (await cfg.shownVersion(page)) === oldV
        && await page.evaluate(() => !!navigator.serviceWorker.controller), String(await cfg.shownVersion(page)));
      const oldMissing = await missingIn(`w40k-${app}-${oldV}`, oldShell);
      check(`${mode}: w40k-${app}-${oldV} holds every file of its SHELL (${oldShell.length})`, oldMissing.length === 0, `missing: ${oldMissing.join(' ')}`);
      // another app on this origin has an installed cache too: the upgrade must not touch it
      await page.evaluate((n) => caches.open(n).then(c => c.put(`/${n}-seed`, new Response('seed'))), otherCache);
      const seeded = cfg.seed ? await cfg.seed(page) : null;

      // the build is deployed
      publish(over, next, app, newV, newV);
      if (mode === 'update') {
        await page.keyboard.press('Shift');
        await page.evaluate(() => navigator.serviceWorker.getRegistration().then(r => r.update()));
        const bar = await page.waitForSelector('#update-banner', { timeout: 60000 }).then(() => true, () => false);
        const text = bar ? await page.textContent('#update-banner') : 'no banner';
        check(`${mode}: the new service worker takes over the page in use: it keeps ${oldV} and shows "${cfg.banner}"`,
          bar && text.includes(cfg.banner) && (await cfg.shownVersion(page)) === oldV, `${text} / shown ${await cfg.shownVersion(page)}`);
        if (bar) await page.tap('#update-reload');
        check(`${mode}: Reload on the banner opens ${newV}`, await shown(newV), String(await cfg.shownVersion(page).catch(() => null)));
      } else {
        await page.reload();
        check(`${mode}: the reload's update check installs ${newV} and the untouched page reloads itself into it`, await shown(newV), String(await cfg.shownVersion(page).catch(() => null)));
      }
      await cfg.ready(page);
      check(`${mode}: the legacy cache is gone; only w40k-${app}-${newV} is left`, JSON.stringify(await cacheKeys()) === JSON.stringify([`w40k-${app}-${newV}`]), (await cacheKeys()).join());
      check(`${mode}: the other app's cache (${otherCache}) is untouched`, await page.evaluate((n) => caches.has(n), otherCache));
      const newMissing = await missingIn(`w40k-${app}-${newV}`, newShell);
      check(`${mode}: w40k-${app}-${newV} holds every file of the build's SHELL (${newShell.length})`, newMissing.length === 0, `missing: ${newMissing.join(' ')}`);
      const ctl = await page.evaluate(() => navigator.serviceWorker.controller?.scriptURL ?? null);
      check(`${mode}: the build's service worker (/${app}/sw.js) controls the page`, !!ctl && new URL(ctl).pathname === `/${app}/sw.js`, String(ctl));

      // offline: the new version from the cache
      await ctx.setOffline(true);
      await page.reload();
      await cfg.ready(page);
      check(`${mode}: offline, a reload opens ${newV} from the cache`, (await cfg.shownVersion(page)) === newV, String(await cfg.shownVersion(page)));
      if (cfg.offline) {
        const rs = await cfg.offline(page, { base: server.base, seeded });
        for (const r of [rs].flat()) check(`${mode}: offline, ${r.label}`, r.ok, r.detail);
      }
      await ctx.setOffline(false);
      await ctx.close();
    }
    check('no page errors', errors.length === 0, errors.join(' | '));
  } catch (e) {
    failures++;
    console.error('upgrade test error', e);
  } finally {
    await browser.close();
    server.kill();
    rmSync(tmp, { recursive: true, force: true });
  }
  console.log(failures ? `\n${app} upgrade: ${failures} check(s) FAILED` : `\n${app} upgrade: all checks passed`);
  return failures;
}
