#!/usr/bin/env node
// URL inventory: every URL each key screen of the three web apps requests, with its status and MIME
// type (Phase 0 S2, .llm/phase0-workspace-design.md §5.6 job "parity").
//
//   node web/tools/url-inventory.mjs [--base URL] [--out FILE] [--screens a,b] [--compare OLD.json]
//
// Without --base a relay is started through the e2e harness (it serves what the relay serves today:
// server/public; from S3 its STATIC_DIRS). Each screen of web/tools/e2e/screens.mjs is opened in a
// fresh browser context with service workers allowed, driven to its state, and left until the
// service worker (calc, terrain) has installed, so its precache requests are listed too
// (via: "sw"); the worker's own script is listed once from its registration (via: "register").
// Requests are listed per screen as { path, method, status, mime, type, via, fromSW, count }.
//
// Checks (exit 1 on any): every same-origin request outside /api/ answered 2xx (or 304), with the
// MIME type its extension calls for (.js/.mjs JavaScript, .css text/css, .html text/html, .json
// JSON, .png PNG, .webmanifest manifest), no failed request, no console error or page error.
// /api/ calls are listed but not judged (their statuses belong to the API), and the browser's
// "Failed to load resource" console line is left to the per-URL status check.
//
// --compare OLD.json also lists what changed against an earlier inventory: URLs only in the old one,
// only in the new one, and status or MIME changes. Those are reported, not failures: bundling
// changes most URLs on purpose. The diff is written into the output under "compare".
//
// The legacy baseline is committed at web/tools/baselines/url-inventory.legacy.json (S2).
import { writeFileSync, readFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { REPO_ROOT, launchOptions, startRelay } from './e2e/harness.mjs';
import { loadPlaywright } from './e2e/playwright.mjs';
import { contextFor, pickScreens, settle } from './e2e/screens.mjs';

const args = process.argv.slice(2);
const opt = (name) => { const i = args.indexOf(name); if (i < 0) return undefined; const v = args[i + 1]; args.splice(i, 2); return v; };
const baseArg = opt('--base');
const out = resolve(opt('--out') ?? `${REPO_ROOT}/web/test-results/url-inventory.json`);
const compareWith = opt('--compare');
const screensArg = opt('--screens');
const screens = pickScreens(screensArg);
if (args.length) { console.error(`unknown arguments: ${args.join(' ')}`); process.exit(2); }

const WANT_MIME = [
  [/\.(m?js)$/, /^(application|text)\/javascript\b/],
  [/\.css$/, /^text\/css\b/],
  [/\.html$/, /^text\/html\b/],
  [/\.json$/, /^application\/json\b/],
  [/\.png$/, /^image\/png\b/],
  [/\.webmanifest$/, /^application\/manifest\+json\b/],
];

const { chromium } = await loadPlaywright();
const server = baseArg ? null : await startRelay({ external: false });
const base = (baseArg ?? server.base).replace(/\/+$/, '');
const origin = new URL(base).origin;
const problems = [];
const result = {
  recorded: {
    date: new Date().toISOString().slice(0, 10),
    commit: (() => { try { return execFileSync('git', ['rev-parse', 'HEAD'], { cwd: REPO_ROOT }).toString().trim(); } catch { return null; } })(),
    served: baseArg ? base : 'relay (harness)',
  },
  screens: {},
};

try {
  for (const screen of screens) {
    // A hung screen must not hang the run (and hold the e2e lock): give up after 5 minutes.
    const dog = setTimeout(() => { console.error(`FAIL ${screen.name}: no result after 300 s; stopping`); process.exit(1); }, 300000);
    dog.unref();
    // (a browser per screen: one screen's service worker, caches or a crash cannot reach the next)
    const browser = await chromium.launch(launchOptions());
    const ctx = await browser.newContext(contextFor(screen, { serviceWorkers: 'allow' }));
    const page = await ctx.newPage();
    const reqs = new Map(); // key -> entry
    const consoleErrors = [];
    // ("Failed to load resource" repeats a failed request, which the status check below judges by URL)
    page.on('console', (m) => { if (m.type() === 'error' && !/^Failed to load resource/.test(m.text())) consoleErrors.push(m.text()); });
    page.on('pageerror', (e) => consoleErrors.push(String(e)));
    // Recorded from the 'response' event (status and headers are there synchronously) and the
    // 'requestfailed' event. (Awaiting request.response() after 'requestfinished' can hang for a
    // service worker's own script request.)
    const record = (request, res, failure) => {
      const u = new URL(request.url());
      if (u.protocol === 'data:' || u.protocol === 'blob:') return;
      const path = u.origin === origin ? u.pathname + u.search : u.href;
      const via = request.serviceWorker() ? 'sw' : 'page';
      const entry = {
        path, method: request.method(), via, type: request.resourceType(),
        status: res ? res.status() : 0,
        mime: res ? (res.headers()['content-type'] ?? '').split(';')[0].trim() : '',
        fromSW: res ? res.fromServiceWorker() : false,
        ...(failure ? { failure } : {}),
      };
      const key = `${entry.method} ${path} ${via}${entry.fromSW ? ' fromSW' : ''}`;
      const prev = reqs.get(key);
      if (prev) prev.count++; else reqs.set(key, { ...entry, count: 1 });
    };
    ctx.on('response', (res) => record(res.request(), res));
    ctx.on('requestfailed', (r) => record(r, null, r.failure()?.errorText ?? 'failed'));

    const t0 = Date.now(), lap = (what) => console.log(`  ${screen.name}: ${what} at ${((Date.now() - t0) / 1000).toFixed(1)} s`);
    await page.goto(base + screen.path);
    await screen.prepare(page, base);
    lap('prepared');
    await settle(page);
    // the service worker's precache (calc, terrain): wait (at most 60 s) until it is active
    const sw = await page.evaluate(() => new Promise((res) => {
      if (!('serviceWorker' in navigator)) return res('no service worker support');
      setTimeout(() => res('not active after 60 s'), 60000);
      navigator.serviceWorker.getRegistration().then((r) => (r ? navigator.serviceWorker.ready.then(() => res('active')) : res('none registered')));
    }));
    lap(`service worker: ${sw}`);
    if (sw === 'not active after 60 s') problems.push(`${screen.name}: the service worker did not become active within 60 s`);
    await settle(page);
    await page.waitForTimeout(300);
    // The worker's own script: Playwright reports its request only sometimes (it can start before the
    // worker's target is attached), so it is listed once, from the registration, as via "register".
    const swScript = sw === 'active' ? await page.evaluate(() => navigator.serviceWorker.getRegistration().then(r => r?.active?.scriptURL ?? null)) : null;
    if (swScript) {
      const u = new URL(swScript), path = u.origin === origin ? u.pathname + u.search : u.href;
      for (const k of [...reqs.keys()]) if (reqs.get(k).path === path) reqs.delete(k);
      const res = await page.request.get(swScript);
      reqs.set(`GET ${path} register`, {
        path, method: 'GET', via: 'register', type: 'script', status: res.status(),
        mime: (res.headers()['content-type'] ?? '').split(';')[0].trim(), fromSW: false, count: 1,
      });
    }
    await browser.close();
    clearTimeout(dog);
    lap('done');

    const list = [...reqs.values()].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : a.via.localeCompare(b.via)));
    for (const r of list) {
      if (!r.path.startsWith('/')) { problems.push(`${screen.name}: cross-origin request ${r.path}`); continue; }
      // (API calls are listed but not judged here: their statuses are the API's, e.g. the builder's
      // GET /api/game-player-id answers 404 when no desktop game is around, by design)
      if (r.path.startsWith('/api/')) continue;
      if (r.failure) { problems.push(`${screen.name}: ${r.method} ${r.path} failed (${r.failure})`); continue; }
      if (!((r.status >= 200 && r.status < 300) || r.status === 304)) problems.push(`${screen.name}: ${r.method} ${r.path} -> HTTP ${r.status}`);
      const pathname = r.path.split('?')[0];
      for (const [ext, mime] of WANT_MIME) if (ext.test(pathname) && !mime.test(r.mime)) problems.push(`${screen.name}: ${r.path} served as '${r.mime}'`);
    }
    for (const e of consoleErrors) problems.push(`${screen.name}: console: ${e.slice(0, 300)}`);
    result.screens[screen.name] = { path: screen.path, requests: list, consoleErrors };
    console.log(`${screen.name}: ${list.length} URLs (${list.filter(r => r.via === 'sw').length} from the service worker), ${consoleErrors.length} console errors`);
  }
} finally {
  server?.kill();
}

if (compareWith) {
  const old = JSON.parse(readFileSync(compareWith, 'utf8'));
  const cmp = {};
  const keyOf = (r) => `${r.method} ${r.path} ${r.via}`;
  // (with --screens only the screens recorded now are compared; the others are not "gone")
  const names = screensArg ? Object.keys(result.screens) : [...new Set([...Object.keys(old.screens ?? {}), ...Object.keys(result.screens)])];
  for (const name of names) {
    const a = new Map((old.screens?.[name]?.requests ?? []).map(r => [keyOf(r), r]));
    const b = new Map((result.screens[name]?.requests ?? []).map(r => [keyOf(r), r]));
    const onlyOld = [...a.keys()].filter(k => !b.has(k));
    const onlyNew = [...b.keys()].filter(k => !a.has(k));
    const changed = [...a.keys()].filter(k => b.has(k) && (a.get(k).status !== b.get(k).status || a.get(k).mime !== b.get(k).mime))
      .map(k => `${k}: ${a.get(k).status} ${a.get(k).mime} -> ${b.get(k).status} ${b.get(k).mime}`);
    cmp[name] = { onlyOld, onlyNew, changed };
    console.log(`compare ${name}: ${onlyOld.length} gone, ${onlyNew.length} new, ${changed.length} changed`);
    for (const c of changed) console.log(`  changed ${c}`);
  }
  result.compare = { with: compareWith, screens: cmp };
}

result.problems = problems;
mkdirSync(dirname(out), { recursive: true });
// (one request per line, so a diff of two inventories reads line by line)
writeFileSync(out, JSON.stringify(result, null, 2).replace(/\{\n\s+"path"[^{}]*?\}/g, (m) => m.replace(/\n\s*/g, ' ').replace('{ ', '{').replace(/ \}$/, '}')) + '\n');
console.log(`wrote ${out}`);
if (problems.length) {
  console.log(`url-inventory: ${problems.length} problem(s):`);
  for (const p of problems) console.log(`  FAIL ${p}`);
  process.exit(1);
}
console.log('url-inventory: every request answered 2xx with the right MIME type, no console errors');
