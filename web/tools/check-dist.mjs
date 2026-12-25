#!/usr/bin/env node
// Post-build assertions on web/dist (Phase 0, .llm/phase0-workspace-design.md §4.4, amendments A2, A4, A5).
// Runs at the end of `npm run build` (build-all.mjs) and replaces the hand-kept SHELL and version-pin tests.
//
//   node tools/check-dist.mjs [--dist DIR] [--version V] [--apps calc,terrain] [--write-precache]
//
//   --dist DIR        the directory the build ACTUALLY wrote (A2): build-all passes its dist.tmp/, the release
//                     fixture passes dist-next/. Default web/dist.
//   --version V       the version the bundles and service workers must carry. Default: the changelog head
//                     (40k/data/version_history.json releases[0].version). W40K_VERSION_OVERRIDE is ignored on
//                     purpose: a dist/ built with it must fail here (A6).
//   --apps a,b        the apps to check. Default: every app with a web/apps/<id>/vite.config.mjs (the apps
//                     build-all builds). With no app yet, only the global checks run (they pass vacuously).
//   --write-precache  write web/.build/precache-<app>.json (the SHELL list the e2e offline sections read).
//
// Per service-worker app (calc, terrain):
//   - sw.js has `const CACHE = 'w40k-<app>-<version>';`, the activate filter on its own prefix, the /api/ bypass
//     and cache:'reload'; it never names another app's prefix.
//   - SHELL ∪ LAZY = {'./'} ∪ files(dist/<app>) − {sw.js, *.map}, disjoint; no entry starts with '/'. LAZY = exactly
//     the ./assets/<name>-<hash> files of the app's swLazy names (tools/vite/apps.mjs), each name matching a file;
//     no LAZY file is reached from index.html without a dynamic import() (or its preload list): what the page loads
//     before the player asks for it is all precached.
//   - (A4) a crawl from index.html over the emitted HTML, JS and CSS (static and dynamic imports, Vite's preload
//     dependency list, new URL(…, import.meta.url) incl. workers, modulepreload/stylesheet/manifest/icon links,
//     CSS url(), literal fetch('…') paths) finds only same-origin URLs that exist on disk under dist/<app>, are in
//     SHELL, and stay inside the app's scope. SHELL is generated from the same file listing, so this crawl is the
//     real check.
//   - the public files (manifest, icons, ar-test.html, events/…) are byte-identical to apps/<app>/public, unhashed;
//     the manifest keeps start_url/scope './', its names (and the calc share_target); PNG sizes match.
//   - calc: exactly one worker-*.js.
//   - the version literal is in the app's JS; the 788 KB changelog itself is not (version-plugin stub).
// Global:
//   - dist/sw.js does not exist (no service worker at '/'); dist/js/parser.js is byte-identical (builder public).
//   - the '[calc] ' and '[builder] ' debug-log strings are present (CLAUDE.md: never drop debug logs).
//   - "Powered by 40kdc-data" is in the builder index.html and the calc bundle.
//   - (S10) an app that bundles the 40kdc data (data40kdc in tools/vite/apps.mjs: builder, calc) has an
//     assets/data-40kdc-data-*.js chunk under 4 MiB and ships the RAW_DATA as the JSON chunks listed in
//     packages/data/src/40kdc/chunks/_meta.json, each once and reached from index.html. A missing or renamed chunk,
//     or a missing _meta.json, fails (the check never passes by finding nothing to check); an app without the flag
//     that has the chunk fails too.
//   - (A5) no non-.map file is over 15 MiB.
//   - no '/js/vendor/…' or '/calc/<module>.mjs' URL literal in any bundle (those URLs disappear with the moves).
// A size table goes to stdout and, in CI, to $GITHUB_STEP_SUMMARY.
//
// Exit 0 = every check passed; 1 = a failure (each printed as "CHECK-DIST FAIL").
import { readFileSync, existsSync, statSync, writeFileSync, mkdirSync, appendFileSync } from 'node:fs';
import { join, relative, resolve, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { APPS, appById } from './vite/apps.mjs';
import { changelogHead, VERSION_HISTORY } from './vite/version-plugin.mjs';
import { listFiles, isLazyAsset } from './vite/sw-plugin.mjs';

const WEB = fileURLToPath(new URL('..', import.meta.url));
const MAX_BYTES = 15 * 1024 * 1024;
// (in a JS string literal the quotes may be escaped: href=\"…\")
const ATTRIBUTION = /Powered by <a href=\\?["']https:\/\/40kdc\.alpacasoft\.dev\\?["'][^>]*>40kdc-data<\/a>/;
// (S10) the 40kdc RAW_DATA chunks (web/tools/data/split-40kdc.mjs) and the size its JS chunk must stay under
const META_40KDC = join(WEB, 'packages', 'data', 'src', '40kdc', 'chunks', '_meta.json');
const RAW40KDC_MAX = 4 * 1024 * 1024;
const LEGACY_URL = /(["'`=])(\/js\/vendor\/[\w.-]*|\/calc\/[\w-]+\.mjs)/;

/** The LAZY list of a generated sw.js (same shape as SHELL); [] for a sw.js without one. */
export function parseLazy(swText) {
  const start = swText.indexOf('const LAZY = [');
  if (start < 0) return [];
  return [...swText.slice(start, swText.indexOf('];', start)).matchAll(/'([^']+)'/g)].map(m => m[1]);
}

export function parseShell(swText) {
  const start = swText.indexOf('const SHELL = [');
  if (start < 0) return null;
  // the same slice and quote regex the e2e tests use (e2e-terrain offline section, the old *-version tests)
  return [...swText.slice(start, swText.indexOf('];', start)).matchAll(/'([^']+)'/g)].map(m => m[1]);
}

// ---- crawl ---------------------------------------------------------------------------------------------------
const SKIP = /^(?:[a-z][a-z0-9+.-]*:|\/\/|#|$)/i; // http:, data:, blob:, mailto:, protocol-relative, fragments

function refsOfHtml(text) {
  const out = [];
  for (const m of text.matchAll(/<(script|link|img|source|iframe)\b[^>]*>/gi)) {
    const tag = m[0];
    const attr = /\b(src|href)\s*=\s*("([^"]*)"|'([^']*)')/i.exec(tag);
    if (attr) out.push({ url: attr[3] ?? attr[4], how: `<${m[1].toLowerCase()} ${attr[1]}>`, kind: /\.css(\?|$)/.test(attr[3] ?? attr[4] ?? '') ? 'css' : undefined });
  }
  return out;
}

function refsOfJs(text) {
  const out = [];
  const add = (url, how) => out.push({ url, how });
  // static imports/re-exports: the bundler prints each on a line of its own (minify is off; a minified build would
  // need a real parser here)
  for (const m of text.matchAll(/^\s*(?:import|export)\s*(?:[\w$*{}\s,]+?\s*from\s*)?["']([^"'\n]+)["']\s*;?\s*$/gm)) add(m[1], 'import');
  for (const m of text.matchAll(/\bimport\(\s*["']([^"']+)["']\s*\)/g)) add(m[1], 'import()');
  // Vite prints a worker as new URL(/* @vite-ignore */ "/calc/assets/worker-x.js", "" + import.meta.url)
  for (const m of text.matchAll(/new URL\(\s*(?:\/\*[^*]*\*\/\s*)?["']([^"']+)["']\s*,\s*(?:["']{2}\s*\+\s*)?import\.meta\.url\s*\)/g)) add(m[1], 'new URL(…, import.meta.url)');
  for (const m of text.matchAll(/\bfetch\(\s*["']([^"'$`]+)["']/g)) add(m[1], 'fetch()');
  // Vite's preload helper: m.f=["assets/a.js", …] — paths relative to the app base
  for (const m of text.matchAll(/__vite__mapDeps\s*=.*?m\.f\s*=\s*\[([^\]]*)\]/g)) {
    for (const s of m[1].matchAll(/["']([^"']+)["']/g)) out.push({ url: s[1], how: 'vite preload deps', baseRelative: true });
  }
  return out;
}

function refsOfCss(text) {
  return [...text.matchAll(/url\(\s*(["']?)([^"')]+)\1\s*\)/g)].map(m => ({ url: m[2], how: 'css url()' }))
    .concat([...text.matchAll(/@import\s+["']([^"']+)["']/g)].map(m => ({ url: m[1], how: 'css @import' })));
}

/**
 * Crawl an app's built directory from index.html. Returns { reached: Set<'./rel'>, problems: string[] }.
 * base: the app's URL base ('/calc/'); forbidden: URL prefixes of other apps inside this scope (the builder at '/').
 */
export function crawlApp({ appDir, base, forbidden = [] }) {
  const problems = [];
  const reached = new Set();
  const queue = [];
  const origin = 'http://app.invalid';
  const visit = (pathname, from, how) => {
    if (pathname.startsWith('/api/')) return;
    if (!pathname.startsWith(base) || forbidden.some(f => pathname.startsWith(f))) {
      problems.push(`${from}: ${how} ${pathname} is outside the app's scope ${base}`);
      return;
    }
    let rel = decodeURIComponent(pathname.slice(base.length));
    if (rel === '' || rel.endsWith('/')) rel += 'index.html';
    const disk = join(appDir, ...rel.split('/'));
    if (!existsSync(disk) || !statSync(disk).isFile()) {
      problems.push(`${from}: ${how} ${pathname} does not exist (${relative(WEB, disk)})`);
      return;
    }
    const key = './' + rel;
    if (!reached.has(key)) { reached.add(key); queue.push(rel); }
  };
  visit(base, '(start)', 'page');
  while (queue.length) {
    const rel = queue.shift();
    const file = join(appDir, ...rel.split('/'));
    const ext = extname(rel);
    if (!['.html', '.js', '.mjs', '.css', '.webmanifest'].includes(ext)) continue;
    const text = readFileSync(file, 'utf8');
    const docUrl = new URL(base + rel, origin);
    let refs = [];
    if (ext === '.html') refs = refsOfHtml(text);
    else if (ext === '.css') refs = refsOfCss(text);
    else if (ext === '.webmanifest') {
      try { refs = (JSON.parse(text).icons || []).map(i => ({ url: i.src, how: 'manifest icon' })); } catch (e) { problems.push(`./${rel}: not JSON (${e.message})`); }
    } else refs = refsOfJs(text);
    for (const r of refs) {
      if (SKIP.test(r.url)) continue;
      const url = new URL(r.url, r.baseRelative ? new URL(base, origin) : docUrl);
      if (url.origin !== origin) continue;
      visit(url.pathname, './' + rel, r.how);
    }
  }
  return { reached, problems };
}

// ---- helpers -------------------------------------------------------------------------------------------------
function pngSize(file) {
  const b = readFileSync(file);
  if (b.length < 24 || b.toString('ascii', 1, 4) !== 'PNG') return null;
  return [b.readUInt32BE(16), b.readUInt32BE(20)];
}

const fmt = (n) => n >= 1048576 ? `${(n / 1048576).toFixed(2)} MiB` : `${(n / 1024).toFixed(1)} KiB`;

// ---- main ----------------------------------------------------------------------------------------------------
// dc40kApps: the apps whose build must ship the 40kdc data (default: data40kdc in apps.mjs); meta40kdc: the
// _meta.json listing its RAW_DATA chunks (default: the real one). The build-tool tests pass their fixture's.
// swLazyOf(id): the app's swLazy names (default: apps.mjs for the real apps/ tree; none for a fixture appsRoot, whose
// build has none of the real chunks).
export function checkDist({ dist = join(WEB, 'dist'), version = changelogHead(), apps, writePrecache = false, appsRoot = join(WEB, 'apps'), log = console.log,
  dc40kApps = APPS.filter(a => a.data40kdc).map(a => a.id), meta40kdc = META_40KDC, swLazyOf = null } = {}) {
  const problems = [];
  const fail = (msg) => { problems.push(msg); log(`CHECK-DIST FAIL ${msg}`); };
  const ok = (msg) => log(`check-dist ok: ${msg}`);
  apps ??= APPS.filter(a => existsSync(join(appsRoot, a.id, 'vite.config.mjs'))).map(a => a.id);
  log(`check-dist: ${relative(process.cwd(), dist) || '.'} (version ${version}; apps: ${apps.join(', ') || 'none yet'})`);

  if (!existsSync(dist)) { fail(`${dist} does not exist (run npm run build)`); return { problems }; }
  const changelogMarker = JSON.parse(readFileSync(VERSION_HISTORY, 'utf8'))._comment.slice(0, 60);
  const sizeRows = [];

  // global: no service worker at '/'
  if (existsSync(join(dist, 'sw.js'))) fail('dist/sw.js exists: no service worker may control the whole origin (/)');
  else ok('no dist/sw.js (no / scope)');

  // global: every non-map file ≤ 15 MiB, no legacy module URLs in bundles
  const all = listFiles(dist);
  for (const f of all) {
    const p = join(dist, f);
    const size = statSync(p).size;
    if (!f.endsWith('.map') && size > MAX_BYTES) fail(`${f} is ${fmt(size)} (limit 15 MiB for non-map files)`);
    if (/\.(js|mjs|css|html)$/.test(f)) {
      const text = readFileSync(p, 'utf8');
      const m = LEGACY_URL.exec(text);
      if (m) fail(`${f} names the legacy module URL ${m[2]} (every /js/vendor/ and /calc/*.mjs URL goes away with the moves)`);
      if (text.includes(changelogMarker)) fail(`${f} carries the whole changelog (version-plugin did not stub version_history.json)`);
      if (/\.(js|css)$/.test(f)) sizeRows.push([f, size, gzipSync(readFileSync(p)).length]);
    }
  }
  ok(`${all.length} files, none over 15 MiB (maps excluded), no legacy module URLs`);

  for (const id of apps) {
    const app = appById(id);
    if (!app) { fail(`unknown app ${id}`); continue; }
    const appDir = app.outSub ? join(dist, app.outSub) : dist;
    const srcPublic = join(appsRoot, id, 'public');
    const others = APPS.filter(a => a.id !== id && a.outSub);
    if (!existsSync(join(appDir, 'index.html'))) { fail(`${id}: ${relative(WEB, join(appDir, 'index.html'))} missing (app not built?)`); continue; }
    const appFiles = listFiles(appDir).filter(f => !(app.outSub === '' && others.some(o => f.startsWith(`./${o.outSub}/`))));
    const js = appFiles.filter(f => /\.(js|mjs)$/.test(f) && f !== './sw.js').map(f => [f, readFileSync(join(appDir, f), 'utf8')]);

    // public files: byte-identical, unhashed
    if (existsSync(srcPublic)) {
      for (const f of listFiles(srcPublic)) {
        const out = join(appDir, f);
        if (!existsSync(out)) fail(`${id}: public file ${f} is not in the build`);
        else if (!readFileSync(out).equals(readFileSync(join(srcPublic, f)))) fail(`${id}: ${f} differs from apps/${id}/public/${f.slice(2)}`);
      }
      ok(`${id}: public files byte-identical (${listFiles(srcPublic).length})`);
    }

    // manifest
    const manifestPath = join(appDir, 'manifest.webmanifest');
    if (existsSync(manifestPath)) {
      let man = null;
      try { man = JSON.parse(readFileSync(manifestPath, 'utf8')); } catch (e) { fail(`${id}: manifest.webmanifest is not JSON (${e.message})`); }
      if (man) {
        if (man.start_url !== './' || man.scope !== './') fail(`${id}: manifest start_url/scope must stay './' (got ${man.start_url} / ${man.scope})`);
        if (!man.name || !man.short_name) fail(`${id}: manifest lost name/short_name`);
        if (id === 'calc' && !man.share_target) fail('calc: manifest lost share_target (lists shared from other apps)');
        for (const icon of man.icons || []) {
          const p = join(appDir, ...String(icon.src).replace(/^\.\//, '').split('/'));
          if (!existsSync(p)) { fail(`${id}: manifest icon ${icon.src} missing`); continue; }
          const s = /\.png$/i.test(icon.src) ? pngSize(p) : null;
          if (s && icon.sizes && icon.sizes !== `${s[0]}x${s[1]}`) fail(`${id}: ${icon.src} is ${s[0]}x${s[1]}, manifest says ${icon.sizes}`);
        }
        ok(`${id}: manifest fields and icon sizes`);
      }
    } else if (app.sw) fail(`${id}: manifest.webmanifest missing`);

    // crawl from index.html
    const { reached, problems: crawlProblems } = crawlApp({ appDir, base: app.base, forbidden: others.map(o => o.base) });
    crawlProblems.forEach(p => fail(`${id}: ${p}`));
    ok(`${id}: crawl from index.html reached ${reached.size} files`);

    // debug-log strings and the 40kdc attribution
    const allJs = js.map(([, t]) => t).join('\n');
    const logTag = { calc: '[calc] ', builder: '[builder] ' }[id];
    if (logTag && !allJs.includes(logTag)) fail(`${id}: the '${logTag}' debug-log string is missing from the bundle (never drop debug logs)`);
    if (id === 'builder' && !ATTRIBUTION.test(readFileSync(join(appDir, 'index.html'), 'utf8'))) fail('builder: index.html lost the "Powered by 40kdc-data" attribution');
    if (id === 'calc' && !ATTRIBUTION.test(allJs)) fail('calc: the bundle lost the "Powered by 40kdc-data" attribution');

    // (S10) an app that ships the 40kdc bundle ships its RAW_DATA as the JSON chunks of _meta.json: each emitted once
    // as assets/<name>-<hash>.json and reached from index.html (so it is in SHELL); the bundle's chunk embeds none.
    // Whether the app must ship it comes from apps.mjs, not from what the build happened to emit: a renamed chunk
    // group or a lost _meta.json fails here instead of skipping the check.
    const dc40k = js.filter(([f]) => /^\.\/assets\/data-40kdc-data-[^/]+\.js$/.test(f));
    const wants40kdc = dc40kApps.includes(id);
    if (!wants40kdc && dc40k.length) fail(`${id}: ${dc40k.map(([f]) => f).join(', ')} ships the 40kdc data, but the app is not marked data40kdc in tools/vite/apps.mjs`);
    if (wants40kdc && !dc40k.length) fail(`${id}: bundles the 40kdc data (data40kdc in tools/vite/apps.mjs) but has no assets/data-40kdc-data-*.js chunk (chunk group renamed in tools/vite/app-preset.mjs, or the data no longer bundled?)`);
    if (wants40kdc && !existsSync(meta40kdc)) fail(`${id}: bundles the 40kdc data but ${relative(WEB, meta40kdc)} is missing (run node tools/data/split-40kdc.mjs): the RAW_DATA chunks cannot be checked`);
    if (wants40kdc && dc40k.length && existsSync(meta40kdc)) {
      const names = JSON.parse(readFileSync(meta40kdc, 'utf8')).chunks.map(c => c.name);
      if (!names.length) fail(`${id}: ${relative(WEB, meta40kdc)} lists no RAW_DATA chunks`);
      const bad = [];
      for (const n of names) {
        const hits = appFiles.filter(f => f.startsWith(`./assets/${n}-`) && /^[\w-]{8}\.json$/.test(f.slice(`./assets/${n}-`.length)));
        if (hits.length !== 1) bad.push(`${n}: ${hits.length} assets/${n}-<hash>.json files`);
        else if (!reached.has(hits[0])) bad.push(`${hits[0]} is not reached from index.html`);
      }
      bad.forEach(b => fail(`${id}: 40kdc RAW_DATA chunk ${b}`));
      for (const [f, t] of dc40k) if (t.length > RAW40KDC_MAX) fail(`${id}: ${f} is ${fmt(t.length)}: it embeds RAW_DATA again (the split keeps it under ${fmt(RAW40KDC_MAX)})`);
      if (!bad.length) ok(`${id}: 40kdc RAW_DATA ships as ${names.length} JSON chunks, all reached from index.html`);
    }

    if (id === 'builder' && existsSync(join(appsRoot, 'builder', 'public', 'js', 'parser.js'))) {
      if (!existsSync(join(dist, 'js', 'parser.js'))) fail('builder: dist/js/parser.js missing (classic script, URL /js/parser.js)');
      else ok('builder: /js/parser.js present (byte-identical: public-file check)');
    }

    if (id === 'calc') {
      const workers = appFiles.filter(f => /^\.\/assets\/worker-[^/]+\.js$/.test(f));
      if (workers.length !== 1) fail(`calc: expected exactly one assets/worker-*.js, found ${workers.length} (${workers.join(', ')})`);
      else ok(`calc: one worker chunk (${workers[0]})`);
    }

    if (!app.sw) continue;

    // version literal in the app's code (the version re-export lands in whichever chunk imports it)
    const reachedJs = js.filter(([f]) => reached.has(f));
    if (!reachedJs.some(([, t]) => t.includes(`"${version}"`) || t.includes(`'${version}'`))) fail(`${id}: no JS reached from index.html carries the version literal ${version}`);
    else ok(`${id}: version literal ${version} in the bundle`);

    // service worker
    const swPath = join(appDir, 'sw.js');
    if (!existsSync(swPath)) { fail(`${id}: sw.js missing`); continue; }
    const sw = readFileSync(swPath, 'utf8');
    for (const o of APPS.filter(a => a.sw && a.id !== id)) if (sw.includes(`w40k-${o.id}-`)) fail(`${id}: sw.js names another app's cache prefix w40k-${o.id}-`);
    if (sw.includes('w40k-killswitch')) {
      if (!sw.includes(`const REPLACES = 'w40k-${id}-${version}';`)) fail(`${id}: kill-switch sw.js does not name w40k-${id}-${version}`);
      log(`check-dist WARNING: ${id}/sw.js is the KILL SWITCH (PWA_KILLSWITCH=${id}); SHELL checks skipped`);
      continue;
    }
    const cacheLine = `const CACHE = 'w40k-${id}-${version}';`;
    if (sw.split(cacheLine).length !== 2) fail(`${id}: sw.js must hold exactly one line ${cacheLine}`);
    for (const s of [`k.startsWith('w40k-${id}-') && k !== CACHE`, "url.pathname.startsWith('/api/')", "cache: 'reload'"]) {
      if (!sw.includes(s)) fail(`${id}: sw.js lost ${s}`);
    }
    const shell = parseShell(sw) || [];
    const lazy = parseLazy(sw);
    const lazyNames = swLazyOf ? swLazyOf(id) : resolve(appsRoot) === resolve(WEB, 'apps') ? (app.swLazy ?? []) : [];
    const want = ['./', ...appFiles.filter(f => f !== './sw.js' && !f.endsWith('.map'))];
    const have = new Set([...shell, ...lazy]);
    if (shell[0] !== './') fail(`${id}: SHELL must start with './'`);
    if (new Set(shell).size !== shell.length) fail(`${id}: SHELL has duplicate entries`);
    if (new Set(lazy).size !== lazy.length) fail(`${id}: LAZY has duplicate entries`);
    const both = lazy.filter(u => shell.includes(u));
    if (both.length) fail(`${id}: in both SHELL and LAZY: ${both.join(', ')}`);
    for (const u of [...shell, ...lazy]) if (u.startsWith('/')) fail(`${id}: SHELL/LAZY entry ${u} starts with '/' (must stay inside the app)`);
    const missing = want.filter(f => !have.has(f)), extra = [...shell, ...lazy].filter(f => !want.includes(f));
    if (missing.length) fail(`${id}: files not in SHELL: ${missing.join(', ')} (nor in LAZY)`);
    if (extra.length) fail(`${id}: SHELL entries that are not files: ${extra.join(', ')} (SHELL or LAZY)`);
    // LAZY is exactly the swLazy names' files, and every name has one (a renamed chunk must not slip back into SHELL)
    const wantLazy = want.filter(f => isLazyAsset(f, lazyNames));
    const lazySet = new Set(lazy);
    const lazyMismatch = [...wantLazy.filter(f => !lazySet.has(f)).map(f => `${f} (swLazy) not in LAZY`), ...lazy.filter(f => !wantLazy.includes(f)).map(f => `${f} in LAZY but no swLazy name`)];
    if (lazyMismatch.length) fail(`${id}: LAZY differs from tools/vite/apps.mjs swLazy: ${lazyMismatch.join(', ')}`);
    const noFile = lazyNames.filter(n => !wantLazy.some(f => isLazyAsset(f, [n])));
    if (noFile.length) fail(`${id}: swLazy name(s) ${noFile.join(', ')} match no ./assets/<name>-<hash> file`);
    // a LAZY file is only ever loaded by a dynamic import() of it: walking from index.html through every reference
    // (a boot-time import() of the app included) but stopping at an import() of a LAZY file, no other reference may
    // reach a LAZY file. (Vite's preload lists are not walked: each belongs to an import() and its targets are reached
    // through that chunk's own imports. A chunk only lazy code loads, e.g. one rolldown splits out between two lazy
    // chunks, may stay in SHELL: precaching more is safe.)
    if (lazy.length) {
      const origin = 'http://app.invalid';
      const eager = new Map([['./index.html', null]]);   // file -> the file that reaches it
      const queue = ['./index.html'], eagerNeeds = [];
      while (queue.length) {
        const f = queue.shift();
        if (!/\.(html|js|mjs|css)$/.test(f) || !existsSync(join(appDir, f))) continue;
        const text = readFileSync(join(appDir, f), 'utf8');
        const refs = f.endsWith('.html') ? refsOfHtml(text) : f.endsWith('.css') ? refsOfCss(text) : refsOfJs(text);
        const docUrl = new URL(app.base + f.slice(2), origin);
        for (const r of refs) {
          if (SKIP.test(r.url) || r.how === 'vite preload deps') continue;
          const url = new URL(r.url, r.baseRelative ? new URL(app.base, origin) : docUrl);
          if (url.origin !== origin || !url.pathname.startsWith(app.base)) continue;
          const rel = './' + decodeURIComponent(url.pathname.slice(app.base.length));
          if (lazySet.has(rel)) { if (r.how !== 'import()') eagerNeeds.push(`${f} (${r.how}) -> ${rel}`); continue; }
          if (!eager.has(rel)) { eager.set(rel, f); queue.push(rel); }
        }
      }
      if (eagerNeeds.length) fail(`${id}: files the page loads up front need LAZY files (precache them or load them with import()): ${eagerNeeds.join(', ')}`);
    }
    const notShell = [...reached].filter(f => f !== './index.html' && !have.has(f));
    if (notShell.length) fail(`${id}: the crawl reached files that are not in SHELL: ${notShell.join(', ')} (nor in LAZY)`);
    ok(`${id}: sw.js cache w40k-${id}-${version}, SHELL ${shell.length} + LAZY ${lazy.length} entries = the built files, covers the crawl`);
    if (writePrecache) {
      mkdirSync(join(WEB, '.build'), { recursive: true });
      writeFileSync(join(WEB, '.build', `precache-${id}.json`), JSON.stringify({ app: id, cache: `w40k-${id}-${version}`, shell, lazy }, null, 1) + '\n');
    }
  }

  // size table
  sizeRows.sort((a, b) => b[1] - a[1]);
  const total = sizeRows.reduce((s, r) => [s[0] + r[1], s[1] + r[2]], [0, 0]);
  const table = ['| file | raw | gzip |', '|---|---:|---:|', ...sizeRows.map(([f, r, g]) => `| ${f.slice(2)} | ${fmt(r)} | ${fmt(g)} |`), `| **total (${sizeRows.length} JS/CSS files)** | ${fmt(total[0])} | ${fmt(total[1])} |`].join('\n');
  log(table);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `### web/dist sizes (${relative(WEB, dist) || dist})\n\n${table}\n\n`);

  log(problems.length ? `check-dist: ${problems.length} problem(s)` : 'check-dist: PASS');
  return { problems };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const args = process.argv.slice(2);
  const opt = (name) => { const i = args.indexOf(name); return i < 0 ? undefined : args[i + 1]; };
  const dist = opt('--dist');
  const { problems } = checkDist({
    dist: dist ? resolve(dist) : undefined,
    version: opt('--version'),
    apps: opt('--apps')?.split(',').filter(Boolean),
    writePrecache: args.includes('--write-precache'),
  });
  process.exitCode = problems.length ? 1 : 0;
}

