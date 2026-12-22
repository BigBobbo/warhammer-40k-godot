// Installed-user upgrade test, shared by calc-upgrade.mjs and terrain-upgrade.mjs.
//
// Phase 0 S2 skeleton (.llm/phase0-workspace-design.md §4.2, §5.6 job "upgrade", A28): it proves the
// harness on legacy -> legacy-with-a-bumped-version, before any app moves. S6/S7 point --new at the
// generated build (web/dist) so it proves that a user who has the last unbundled release installed
// is taken over cleanly by the bundled one.
//
// What it does, for one app (calc or terrain):
//   1. A relay serves the OLD set (--legacy DIR: a server/public tree; default server/public) through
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
// Output: one "ok"/"FAIL" line per check; exit 1 on any failure.
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LEGACY_PUBLIC, launchOptions, startRelay } from '../harness.mjs';
import { loadPlaywright } from '../playwright.mjs';

export const APPS = {
  calc: {
    ready: (page) => page.waitForFunction(() => window.__calc?.state, null, { timeout: 60000 }),
    shownVersion: (page) => page.evaluate(() => document.querySelector('#app-version-mini')?.textContent.trim().replace(/^v/, '') ?? null),
    banner: 'A new version of the app is ready.',
  },
  terrain: {
    ready: (page) => page.waitForFunction(() => window.__terrain?.S, null, { timeout: 60000 }),
    shownVersion: (page) => page.evaluate(() => window.__terrain?.version ?? null),
    banner: 'A new version of Terrain Setup is ready.',
  },
};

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
  const legacy = args.legacy ?? LEGACY_PUBLIC;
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
