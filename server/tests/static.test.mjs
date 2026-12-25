// The relay's static file serving (.llm/phase0-workspace-design.md §3.1).
//
// Written in Phase 0 S2 as a characterisation of the serving as it was, then edited in S3 where S3
// deliberately changed it (each change is an assertion here):
//   - ordered static roots (STATIC_DIRS; default web/dist, then server/public until Phase 0 S8, web/dist
//     alone since), first match wins,
//     whether a root exists checked on every request (A1), traversal guard per root;
//   - a missing asset-like URL (last segment has an extension other than .html) answers 404
//     text/plain instead of 200 with the builder's index.html;
//   - HEAD is answered like GET without a body (was 405);
//   - MIME types for .map, .wasm, .txt, .webp, .gif, .ttf;
//   - hashed /assets/ files are immutable, .webmanifest is no-cache (was 1 day).
// Everything else (301s, gzip, the override dir, the API) is pinned unchanged.
//
// One relay is started for the whole file (through web/tools/e2e/harness.mjs, never E2E_BASE) with
// STATIC_DIRS = <tmp>/first (created by the tests, missing at boot), then <tmp>/dist, then <tmp>/later
// (one file, no index.html: a later root still serves what the earlier ones lack), and a
// STATIC_OVERRIDE_DIR of fixture files: one per extension for the MIME / Cache-Control table, and sized
// ones for the gzip threshold. <tmp>/dist stands in for web/dist as production has it since Phase 0 S8
// (every app built there; server/public is gone): the Army Builder at its root, Terrain Setup and the
// Combat Calc under terrain/ and calc/. Their public files are copied byte for byte from
// web/apps/<app>/public (as the build copies them: check-dist asserts it), their pages are the source
// index.html, their sw.js is rendered by the build's own service-worker generator, and a few hashed files
// carry real app code under the names a build gives them (assets/app-<hash>.js: the calc's app.js;
// assets/src-<hash>.css: calc.css; assets/main-<hash>.js: the builder's main.js; assets/index-<hash>.css:
// the builder's style.css), so the real-file checks (MIME, cache, gzip) run on real app code. The unit
// tests do not need a Vite build. Requests are made with node:http so the exact path (traversal),
// method and Accept-Encoding are under the test's control. The default root list is tested on a copy
// of the relay in a temp tree (so web/dist can be missing at boot and created afterwards).
//
// Run: cd server && npm run test:static
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import { gunzipSync } from 'node:zlib';
import { spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, copyFileSync, symlinkSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, delimiter } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startRelay } from '../../web/tools/e2e/harness.mjs';
import { renderServiceWorker } from '../../web/tools/vite/sw-plugin.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const BUILDER_APP = join(here, '..', '..', 'web', 'apps', 'builder');
const BUILDER_INDEX = readFileSync(join(BUILDER_APP, 'src', 'index.html'));
const TERRAIN_APP = join(here, '..', '..', 'web', 'apps', 'terrain');
const CALC_APP = join(here, '..', '..', 'web', 'apps', 'calc');
// the calc's app module and stylesheet under the hashed names a build gives them (any 8+ char hash is immutable)
const CALC_APP_JS = '/calc/assets/app-AbCdEf12.js', CALC_CSS = '/calc/assets/src-AbCdEf12.css';
// ... and the builder's (Phase 0 S8)
const BUILDER_MAIN_JS = '/assets/main-AbCdEf12.js', BUILDER_CSS = '/assets/index-AbCdEf12.css';

let relay, tmp, over, first, dist, later;

before(async () => {
  tmp = mkdtempSync(join(tmpdir(), 'w40k-static-test-'));
  over = join(tmp, 'override');
  first = join(tmp, 'first'); // the first static root: missing at boot, created and removed by the tests
  mkdirSync(join(over, 'fx'), { recursive: true });
  // the web/dist stand-in: the Army Builder (Phase 0 S8) as the build lays it out (see the header) ...
  dist = join(tmp, 'dist');
  for (const f of ['js/parser.js', 'js/vendor/three-LICENSE.txt']) {
    mkdirSync(dirname(join(dist, f)), { recursive: true });
    copyFileSync(join(BUILDER_APP, 'public', f), join(dist, f));
  }
  copyFileSync(join(BUILDER_APP, 'src', 'index.html'), join(dist, 'index.html'));
  mkdirSync(join(dist, 'assets'), { recursive: true });
  copyFileSync(join(BUILDER_APP, 'src', 'js', 'builder', 'main.js'), join(dist, BUILDER_MAIN_JS));
  copyFileSync(join(BUILDER_APP, 'src', 'css', 'style.css'), join(dist, BUILDER_CSS));
  // ... Terrain Setup (Phase 0 S6)
  mkdirSync(join(dist, 'terrain'), { recursive: true });
  for (const f of ['manifest.webmanifest', 'icon-192.png', 'icon-512.png']) copyFileSync(join(TERRAIN_APP, 'public', f), join(dist, 'terrain', f));
  copyFileSync(join(TERRAIN_APP, 'src', 'index.html'), join(dist, 'terrain', 'index.html'));
  writeFileSync(join(dist, 'terrain', 'sw.js'), renderServiceWorker({ app: 'terrain', version: '0.0.0-static-test', shell: ['./', './index.html', './manifest.webmanifest'] }));
  // ... and the Combat Calc (Phase 0 S7)
  for (const f of ['manifest.webmanifest', 'icon-192.png', 'icon-512.png', 'ar-test.html', 'events/everwinter-2026.json']) {
    mkdirSync(dirname(join(dist, 'calc', f)), { recursive: true });
    copyFileSync(join(CALC_APP, 'public', f), join(dist, 'calc', f));
  }
  copyFileSync(join(CALC_APP, 'src', 'index.html'), join(dist, 'calc', 'index.html'));
  mkdirSync(join(dist, 'calc', 'assets'), { recursive: true });
  copyFileSync(join(CALC_APP, 'src', 'app.js'), join(dist, CALC_APP_JS));
  copyFileSync(join(CALC_APP, 'src', 'calc.css'), join(dist, CALC_CSS));
  writeFileSync(join(dist, 'calc', 'sw.js'), renderServiceWorker({ app: 'calc', version: '0.0.0-static-test', shell: ['./', '.' + CALC_APP_JS.slice(5), '.' + CALC_CSS.slice(5), './index.html', './manifest.webmanifest'] }));
  // a later root: no index.html, one file of its own
  later = join(tmp, 'later');
  mkdirSync(join(later, 'late'), { recursive: true });
  writeFileSync(join(later, 'late', 'only-later.txt'), 'later-only');
  relay = await startRelay({
    dbPath: join(tmp, 'static.db'),
    env: { STATIC_OVERRIDE_DIR: over, STATIC_DIRS: [first, dist, later].join(delimiter) },
    external: false,
  });
});
after(() => {
  relay?.kill();
  if (tmp) rmSync(tmp, { recursive: true, force: true });
});

/** One request; resolves { status, headers, body (Buffer, as received: not decompressed) }. */
function req(path, { method = 'GET', headers = {}, port = relay.port } = {}) {
  return new Promise((resolve, reject) => {
    const r = http.request({ host: '127.0.0.1', port, path, method, headers }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
    });
    r.on('error', reject);
    r.end();
  });
}

/** Write a file into the override dir (served in place of / on top of the static roots). */
function put(rel, content, dir = over) {
  const p = join(dir, rel);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, content);
  return p;
}

// ---- the three apps and their entry points ---------------------------------------------------------

test('/ serves the builder index.html (200 text/html, no-cache)', async () => {
  const r = await req('/');
  assert.equal(r.status, 200);
  assert.equal(r.headers['content-type'], 'text/html');
  assert.equal(r.headers['cache-control'], 'no-cache');
  assert.ok(r.body.equals(BUILDER_INDEX), 'body is the builder index.html byte for byte (from the web/dist stand-in)');
});

test('/calc/ and /terrain/ serve their own index.html', async () => {
  for (const app of ['calc', 'terrain']) {
    const r = await req(`/${app}/`);
    assert.equal(r.status, 200, app);
    assert.equal(r.headers['content-type'], 'text/html', app);
    assert.ok(r.body.equals(readFileSync(join(dist, app, 'index.html'))), `${app}/index.html byte for byte (from the web/dist stand-in)`);
  }
});

test('/calc and /terrain redirect 301 to the trailing-slash URL (query dropped)', async () => {
  for (const app of ['calc', 'terrain']) {
    for (const path of [`/${app}`, `/${app}?x=1`]) {
      const r = await req(path);
      assert.equal(r.status, 301, path);
      assert.equal(r.headers.location, `/${app}/`, path);
      assert.equal(r.body.length, 0, `${path}: empty body`);
    }
  }
});

test('a query string is ignored when finding the file', async () => {
  const r = await req('/calc/sw.js?v=123');
  assert.equal(r.status, 200);
  assert.equal(r.headers['content-type'], 'application/javascript');
  assert.ok(r.body.equals(readFileSync(join(dist, 'calc', 'sw.js'))));
  const i = await req('/?share_text=hi');
  assert.ok(i.body.equals(BUILDER_INDEX));
});

// ---- misses: 404 for assets, the SPA fallback for everything else --------------------------------

test('a missing asset-like URL (extension other than .html) answers 404 text/plain (S3; was 200 builder HTML)', async () => {
  for (const path of ['/x.js', '/js/nope.mjs', '/calc/nope.mjs', '/calc/assets/nope-12345678.js', '/terrain/nope.css',
    '/nope.png', '/NOPE.JS', '/calc/events/nope.json', '/js/vendor/nope.txt', '/x.js?v=1', '/favicon.ico']) {
    const r = await req(path);
    assert.equal(r.status, 404, path);
    assert.equal(r.headers['content-type'], 'text/plain', path);
    assert.equal(r.headers['cache-control'], 'no-cache', path);
    assert.equal(r.body.toString(), 'Not found', path);
  }
});

test('a missing route or page (no extension, or .html) still answers 200 with the builder index.html', async () => {
  for (const path of ['/nope', '/some/deep/route', '/calc/nope.html', '/NOPE.HTML', '/v1.2/route', '/calc/nope/']) {
    const r = await req(path);
    assert.equal(r.status, 200, path);
    assert.equal(r.headers['content-type'], 'text/html', path);
    assert.equal(r.headers['cache-control'], 'no-cache', path);
    assert.ok(r.body.equals(BUILDER_INDEX), `${path}: builder index.html`);
  }
});

test('a directory without index.html, or named without its slash, also falls back to the builder index.html', async () => {
  for (const path of ['/calc/events', '/calc/events/', '/js/', '/js']) {
    const r = await req(path);
    assert.equal(r.status, 200, path);
    assert.ok(r.body.equals(BUILDER_INDEX), `${path}: builder index.html`);
  }
});

test('the fallback is the static roots\' index.html even when the override dir has one', async () => {
  const p = put('index.html', '<!doctype html><title>override index</title>');
  try {
    assert.equal((await req('/')).body.toString(), '<!doctype html><title>override index</title>', '/ takes the override');
    assert.ok((await req('/no-such-route')).body.equals(BUILDER_INDEX), 'a miss (a route; an asset-like miss is a 404 since S3) still gets the static roots\' index.html (the builder\'s)');
  } finally { rmSync(p); }
});

// ---- methods ---------------------------------------------------------------------------------------

test('HEAD is answered like GET, without a body (S3; was 405)', async () => {
  for (const path of ['/', '/calc/', '/calc/sw.js', '/js/parser.js', '/calc/manifest.webmanifest', '/nope', '/calc', '/nope.js']) {
    for (const headers of [{}, { 'accept-encoding': 'gzip' }]) {
      const get = await req(path, { headers });
      const head = await req(path, { method: 'HEAD', headers });
      const what = `${path} ${JSON.stringify(headers)}`;
      assert.equal(head.status, get.status, `${what}: status`);
      for (const h of ['content-type', 'cache-control', 'content-encoding', 'content-length', 'vary', 'location']) {
        assert.equal(head.headers[h], get.headers[h], `${what}: ${h}`);
      }
      assert.equal(head.body.length, 0, `${what}: no body`);
    }
  }
  assert.equal((await req('/', { method: 'HEAD' })).status, 200);
  assert.equal((await req('/nope.js', { method: 'HEAD' })).status, 404);
  assert.equal((await req('/calc', { method: 'HEAD' })).status, 301);
});

/** Raw HTTP/1.1 exchange (node:http's client never reads a HEAD body, so it cannot show one). */
function rawExchange(requestText) {
  return new Promise((resolve, reject) => {
    const sock = net.connect(relay.port, '127.0.0.1', () => sock.write(requestText)); // the server closes (Connection: close)
    const chunks = [];
    sock.on('data', (c) => chunks.push(c));
    sock.on('end', () => resolve(Buffer.concat(chunks)));
    sock.on('error', reject);
  });
}

test('HEAD sends no bytes after the headers on the wire (identity, gzip and 404)', async () => {
  for (const [path, enc] of [['/', ''], [CALC_APP_JS, 'Accept-Encoding: gzip\r\n'], [CALC_APP_JS, ''], ['/nope.js', '']]) {
    const raw = await rawExchange(`HEAD ${path} HTTP/1.1\r\nHost: x\r\n${enc}Connection: close\r\n\r\n`);
    const end = raw.indexOf('\r\n\r\n');
    assert.ok(end > 0, `${path}: a header block`);
    assert.equal(raw.length, end + 4, `${path} ${enc.trim()}: nothing after the headers`);
    assert.match(raw.toString('latin1', 0, end), /^HTTP\/1\.1 (200|404) /, path);
  }
});

test('POST / PUT / DELETE on a static path answer 405 {"error":"Method not allowed"}', async () => {
  for (const method of ['POST', 'PUT', 'DELETE']) {
    const r = await req('/index.html', { method });
    assert.equal(r.status, 405, method);
    assert.equal(r.headers['content-type'], 'application/json', method);
    assert.deepEqual(JSON.parse(r.body), { error: 'Method not allowed' }, method);
  }
});

test('OPTIONS anywhere answers 204 with the CORS headers', async () => {
  const r = await req('/calc/', { method: 'OPTIONS' });
  assert.equal(r.status, 204);
  assert.equal(r.headers['access-control-allow-origin'], '*');
  assert.equal(r.headers['access-control-allow-methods'], 'GET, POST, PUT, DELETE, OPTIONS');
});

// ---- MIME types and Cache-Control ------------------------------------------------------------------

// [extension, Content-Type, Cache-Control], for a file outside /assets/. Extensions not in the relay's
// table are served as application/octet-stream (S3 added .map, .wasm, .txt, .webp, .gif, .ttf). .html,
// .js, .mjs, .css and (since S3) .webmanifest are no-cache; everything else is cached for a day.
// Hashed /assets/ files are tested below.
const DAY = 'public, max-age=86400';
const TABLE = [
  ['.html', 'text/html', 'no-cache'],
  ['.css', 'text/css', 'no-cache'],
  ['.js', 'application/javascript', 'no-cache'],
  ['.mjs', 'application/javascript', 'no-cache'],
  ['.json', 'application/json', DAY],
  ['.png', 'image/png', DAY],
  ['.jpg', 'image/jpeg', DAY],
  ['.svg', 'image/svg+xml', DAY],
  ['.ico', 'image/x-icon', DAY],
  ['.woff', 'font/woff', DAY],
  ['.woff2', 'font/woff2', DAY],
  ['.webmanifest', 'application/manifest+json', 'no-cache'],
  ['.map', 'application/json', DAY],
  ['.wasm', 'application/wasm', DAY],
  ['.txt', 'text/plain', DAY],
  ['.webp', 'image/webp', DAY],
  ['.gif', 'image/gif', DAY],
  ['.ttf', 'font/ttf', DAY],
  ['.jpeg', 'application/octet-stream', DAY],
  ['', 'application/octet-stream', DAY],
];

test('MIME type and Cache-Control per extension', async () => {
  for (const [ext, type, cache] of TABLE) {
    const rel = `fx/m${ext}`;
    put(rel, 'x');
    const r = await req(`/${rel}`);
    assert.equal(r.status, 200, ext || '(no extension)');
    assert.equal(r.headers['content-type'], type, `${ext || '(no extension)'} content-type`);
    assert.equal(r.headers['cache-control'], cache, `${ext || '(no extension)'} cache-control`);
    assert.equal(r.body.toString(), 'x');
  }
});

test('the extension is matched case-insensitively', async () => {
  put('fx/UP.JS', 'x');
  const r = await req('/fx/UP.JS');
  assert.equal(r.headers['content-type'], 'application/javascript');
  assert.equal(r.headers['cache-control'], 'no-cache');
});

const YEAR = 'public, max-age=31536000, immutable';

test('hashed /assets/ files are immutable; sw.js, pages and manifests are always no-cache', async () => {
  const want = {
    // <name>-<hash of 8+ base64url chars>.<ext> directly under an assets/ folder (any app's)
    'assets/index-AbCd_-12.js': YEAR,
    'assets/style-0123abcd.css': YEAR,
    'calc/assets/data-40kdc-data-Xy9_aB-c.js': YEAR,
    'terrain/assets/worker-ABCDEFGHIJ.js': YEAR,
    'assets/logo-abcdefgh.png': YEAR,
    'assets/index-AbCd_-12.js.map': DAY, // ".map" after the hashed name: not <name>-<hash>.<ext>
    // not hashed, hash too short, not directly in assets/, or not an assets/ folder: the usual rules
    'assets/plain.js': 'no-cache',
    'assets/index-1234567.js': 'no-cache',
    'assets/sub/index-abcdefgh.js': 'no-cache',
    'myassets/index-abcdefgh.js': 'no-cache',
    'fx/index-abcdefgh.js': 'no-cache',
    'assets/logo.png': DAY,
    // always revalidated, wherever they are
    'assets/sw.js': 'no-cache',
    'fx/sw.js': 'no-cache',
    'assets/page-abcdefgh.html': 'no-cache',
    'assets/app-abcdefgh.webmanifest': 'no-cache',
  };
  for (const [rel, cache] of Object.entries(want)) {
    const p = put(rel, 'x');
    try {
      const r = await req(`/${rel}`);
      assert.equal(r.status, 200, rel);
      assert.equal(r.headers['cache-control'], cache, rel);
    } finally { rmSync(p); }
  }
});

test('the real app files: service workers, manifests, icons, parser.js, the three.js licence, the event pack, built modules', async () => {
  const want = {
    '/calc/sw.js': ['application/javascript', 'no-cache'],
    '/terrain/sw.js': ['application/javascript', 'no-cache'],
    [CALC_APP_JS]: ['application/javascript', YEAR],
    [CALC_CSS]: ['text/css', YEAR],
    [BUILDER_MAIN_JS]: ['application/javascript', YEAR],
    [BUILDER_CSS]: ['text/css', YEAR],
    '/calc/manifest.webmanifest': ['application/manifest+json', 'no-cache'],
    '/terrain/manifest.webmanifest': ['application/manifest+json', 'no-cache'],
    '/calc/icon-192.png': ['image/png', DAY],
    '/terrain/icon-512.png': ['image/png', DAY],
    '/calc/ar-test.html': ['text/html', 'no-cache'],
    '/calc/events/everwinter-2026.json': ['application/json', DAY],
    '/js/parser.js': ['application/javascript', 'no-cache'],
    '/js/vendor/three-LICENSE.txt': ['text/plain', DAY],
  };
  for (const [path, [type, cache]] of Object.entries(want)) {
    const r = await req(path);
    assert.equal(r.status, 200, path);
    assert.equal(r.headers['content-type'], type, path);
    assert.equal(r.headers['cache-control'], cache, path);
    assert.ok(r.body.equals(readFileSync(join(dist, path))), `${path} byte for byte (no Accept-Encoding)`);
  }
});

// ---- gzip ------------------------------------------------------------------------------------------

test('gzip: text types of 4096 bytes or more are gzipped when the client accepts it', async () => {
  const gz = { 'accept-encoding': 'gzip, deflate, br' };
  for (const ext of ['.html', '.css', '.js', '.mjs', '.json', '.svg', '.webmanifest']) {
    const big = 'a'.repeat(4096);
    put(`fx/big${ext}`, big);
    const r = await req(`/fx/big${ext}`, { headers: gz });
    assert.equal(r.status, 200, ext);
    assert.equal(r.headers['content-encoding'], 'gzip', `${ext}: gzipped at exactly 4096 bytes`);
    assert.equal(r.headers.vary, 'Accept-Encoding', ext);
    assert.equal(Number(r.headers['content-length']), r.body.length, `${ext}: Content-Length is the gzip size`);
    assert.equal(gunzipSync(r.body).toString(), big, `${ext}: gunzips to the file`);
  }
});

test('gzip: not below 4096 bytes, not without Accept-Encoding: gzip, never for other types', async () => {
  const gz = { 'accept-encoding': 'gzip' };
  put('fx/small.js', 'b'.repeat(4095));
  const small = await req('/fx/small.js', { headers: gz });
  assert.equal(small.headers['content-encoding'], undefined, '4095 bytes: identity');
  assert.equal(small.body.length, 4095);

  put('fx/plain.js', 'c'.repeat(10000));
  for (const headers of [{}, { 'accept-encoding': 'deflate, br' }, { 'accept-encoding': 'identity' }]) {
    const r = await req('/fx/plain.js', { headers });
    assert.equal(r.headers['content-encoding'], undefined, JSON.stringify(headers));
    assert.equal(r.body.length, 10000, JSON.stringify(headers));
  }

  for (const ext of ['.png', '.woff2', '.txt', '.map', '.wasm']) {
    put(`fx/big${ext}`, 'd'.repeat(10000));
    const r = await req(`/fx/big${ext}`, { headers: gz });
    assert.equal(r.headers['content-encoding'], undefined, `${ext}: never gzipped`);
    assert.equal(r.body.length, 10000, ext);
  }
});

test('gzip: a real app file (the calc\'s app.js, under its built name) is served gzipped and gunzips to the file', async () => {
  const r = await req(CALC_APP_JS, { headers: { 'accept-encoding': 'gzip' } });
  assert.equal(r.headers['content-encoding'], 'gzip');
  assert.ok(gunzipSync(r.body).equals(readFileSync(join(CALC_APP, 'src', 'app.js'))));
});

test('gzip: a changed file is compressed again (the cache is keyed by mtime)', async () => {
  const gz = { 'accept-encoding': 'gzip' };
  const p = put('fx/changing.js', 'e'.repeat(5000));
  assert.equal(gunzipSync((await req('/fx/changing.js', { headers: gz })).body).toString(), 'e'.repeat(5000));
  await new Promise(r => setTimeout(r, 20));
  writeFileSync(p, 'f'.repeat(6000));
  assert.equal(gunzipSync((await req('/fx/changing.js', { headers: gz })).body).toString(), 'f'.repeat(6000));
});

// ---- directory traversal ---------------------------------------------------------------------------

test('a path that normalizes outside the static roots answers 403 {"error":"Forbidden"}', async () => {
  for (const path of ['/../relay-server.js', '/../../package.json', '/calc/../../relay-server.js', '/js/../../tests/static.test.mjs']) {
    const r = await req(path);
    assert.equal(r.status, 403, path);
    assert.equal(r.headers['content-type'], 'application/json', path);
    assert.deepEqual(JSON.parse(r.body), { error: 'Forbidden' }, path);
  }
});

test('a path with .. that stays inside the static root is served', async () => {
  const r = await req('/calc/../js/parser.js');
  assert.equal(r.status, 200);
  assert.ok(r.body.equals(readFileSync(join(dist, 'js', 'parser.js'))));
});

test('percent-encoded dots are not decoded: no escape, just a miss (404 for a file, builder index.html for a route)', async () => {
  for (const path of ['/%2e%2e/relay-server.js', '/..%2f..%2fpackage.json', '/calc/%2e%2e/%2e%2e/relay-server.js']) {
    const r = await req(path);
    assert.equal(r.status, 404, path);
    assert.equal(r.body.toString(), 'Not found', `${path}: not a file outside the roots`);
  }
  const r = await req('/%2e%2e/%2e%2e/server');
  assert.equal(r.status, 200);
  assert.ok(r.body.equals(BUILDER_INDEX), 'a route: builder index.html');
});

test('the traversal guard holds per root: an escape is refused even where it would land on a real file', async () => {
  // From <tmp>/first, "/../override/fx/m.js" would normalize to a file of the override fixture.
  put('fx/m.js', 'x');
  const r = await req('/../override/fx/m.js');
  assert.equal(r.status, 403);
  assert.deepEqual(JSON.parse(r.body), { error: 'Forbidden' });
});

// ---- STATIC_DIRS: ordered roots, checked per request ------------------------------------------------

test('boot log: each root in order, a missing one flagged, with the mtime of each index.html', () => {
  const log = relay.log();
  assert.match(log, /\[static\] roots \(first match wins, from STATIC_DIRS\):/);
  const i1 = log.indexOf(`1. ${first}  [MISSING (checked again on every request)]`);
  const i2 = log.indexOf(`2. ${dist}  [index.html mtime `);
  const i3 = log.indexOf(`3. ${later}  [no index.html]`);
  assert.ok(i1 >= 0 && i2 > i1 && i3 > i2, `roots listed in order:\n${log}`);
  assert.ok(log.includes(`[static] WARNING: static root ${first} does not exist`), 'missing root warned');
  assert.ok(log.includes(`[static] override dir (first priority, tests only): ${over}`), 'override dir logged');
});

test('a root missing at boot is served once it exists (checked per request, A1), and the first root wins', async () => {
  assert.ok(!existsSync(first), 'precondition: the first root does not exist yet');
  try {
    // A file only the first root has
    put('late/only-first.js', 'first-only', first);
    let r = await req('/late/only-first.js');
    assert.equal(r.status, 200);
    assert.equal(r.body.toString(), 'first-only');

    // A file both roots have: the first root wins
    put('js/parser.js', '// first root', first);
    r = await req('/js/parser.js');
    assert.equal(r.body.toString(), '// first root');

    // No index.html in the first root yet: the fallback takes the next root's (the web/dist stand-in)
    assert.ok((await req('/some/route')).body.equals(BUILDER_INDEX), 'fallback: the next root with an index.html');

    // With one, / and the fallback both take it
    put('index.html', '<!doctype html><title>first root</title>', first);
    assert.equal((await req('/')).body.toString(), '<!doctype html><title>first root</title>');
    assert.equal((await req('/some/route')).body.toString(), '<!doctype html><title>first root</title>');

    // A file only the second root has is still served, and one only the third root has
    r = await req('/calc/sw.js');
    assert.ok(r.body.equals(readFileSync(join(dist, 'calc', 'sw.js'))));
    r = await req('/late/only-later.txt');
    assert.equal(r.status, 200);
    assert.equal(r.body.toString(), 'later-only');
  } finally { rmSync(first, { recursive: true, force: true }); }

  // Gone again: back to the web/dist stand-in, without a restart
  assert.ok((await req('/')).body.equals(BUILDER_INDEX));
  assert.ok((await req('/js/parser.js')).body.equals(readFileSync(join(dist, 'js', 'parser.js'))));
  assert.equal((await req('/late/only-first.js')).status, 404);
});

test('a directory in an earlier root does not shadow a file in a later one', async () => {
  mkdirSync(join(first, 'calc', 'sw.js'), { recursive: true });
  try {
    const r = await req('/calc/sw.js');
    assert.equal(r.status, 200);
    assert.ok(r.body.equals(readFileSync(join(dist, 'calc', 'sw.js'))));
  } finally { rmSync(first, { recursive: true, force: true }); }
});

// The default list (no STATIC_DIRS): <repo>/web/dist alone since Phase 0 S8 (it was web/dist, then
// <repo>/server/public), relative to the relay file. Run on a copy of the relay in a temp tree, so web/dist can
// be missing at boot and built later. The copy's tree has a server/public with an index.html, as a checkout
// that still had the legacy tree would: the relay must not serve it.
test('default roots: web/dist alone (no server/public since S8); a missing web/dist is warned about and picked up once built', async () => {
  const root = mkdtempSync(join(tmpdir(), 'w40k-static-default-'));
  const srv = join(root, 'server');
  const dist = join(root, 'web', 'dist');
  mkdirSync(join(srv, 'public'), { recursive: true });
  for (const f of ['relay-server.js', 'calc-advise.js']) copyFileSync(join(here, '..', f), join(srv, f));
  symlinkSync(join(here, '..', 'node_modules'), join(srv, 'node_modules'), 'dir');
  writeFileSync(join(srv, 'public', 'index.html'), '<!doctype html><title>legacy</title>');
  writeFileSync(join(srv, 'public', 'legacy.js'), '// legacy');

  const port = await new Promise((resolve) => {
    const s = http.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); });
  });
  const env = { ...process.env, PORT: String(port), DB_PATH: join(root, 't.db') };
  delete env.STATIC_DIRS;
  delete env.STATIC_OVERRIDE_DIR;
  const child = spawn(process.execPath, [join(srv, 'relay-server.js')], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  child.stdout.on('data', (d) => { out += d; });
  child.stderr.on('data', (d) => { out += d; });
  try {
    const t0 = Date.now();
    // The relay logs "Relay server started" and THEN its static roots (logStaticRoots(), stdout) and the missing-build
    // warning (stderr, a second pipe): wait for all of them, or the checks below race the boot log (CI, 2026-12-25).
    const booted = () => out.includes(`Relay server started on port ${port}`) && out.includes('[static]   1. ')
      && out.includes(`[static] WARNING: ${dist} does not exist`);
    while (!booted()) {
      assert.ok(child.exitCode === null, `relay exited:\n${out}`);
      assert.ok(Date.now() - t0 < 15000, `relay did not start:\n${out}`);
      await new Promise(r => setTimeout(r, 50));
    }
    assert.match(out, /\[static\] roots \(first match wins, default\):/);
    assert.ok(out.includes(`[static]   1. ${dist}  [MISSING`), `web/dist is the first root:\n${out}`);
    assert.ok(!out.includes('[static]   2.'), `web/dist is the only default root:\n${out}`);
    assert.ok(!out.includes(join(srv, 'public')), `server/public is not a root:\n${out}`);
    assert.ok(out.includes(`[static] WARNING: ${dist} does not exist`) && out.includes('cd web && npm run build'),
      `the missing web/dist warning names the build command:\n${out}`);

    // Nothing built yet: no page (the relay's own JSON status answers /), asset misses 404, server/public unused
    const before = await req('/', { port });
    assert.equal(before.status, 200);
    assert.equal(before.headers['content-type'], 'application/json');
    assert.equal(JSON.parse(before.body).service, 'w40k-relay-server');
    assert.equal((await req('/app.js', { port })).status, 404);
    assert.equal((await req('/legacy.js', { port })).status, 404, 'server/public is not served');

    // "npm run build" after the relay started
    mkdirSync(join(dist, 'assets'), { recursive: true });
    writeFileSync(join(dist, 'index.html'), '<!doctype html><title>built</title>');
    writeFileSync(join(dist, 'assets', 'index-AbCdEfGh.js'), '// built');
    assert.equal((await req('/', { port })).body.toString(), '<!doctype html><title>built</title>');
    assert.equal((await req('/route', { port })).body.toString(), '<!doctype html><title>built</title>');
    const a = await req('/assets/index-AbCdEfGh.js', { port });
    assert.equal(a.status, 200);
    assert.equal(a.body.toString(), '// built');
    assert.equal(a.headers['cache-control'], YEAR);
    assert.equal((await req('/legacy.js', { port })).status, 404, 'server/public is still not served');
  } finally {
    child.kill();
    await new Promise(r => (child.exitCode !== null || child.signalCode !== null) ? r() : child.once('exit', r));
    rmSync(root, { recursive: true, force: true });
  }
});

// ---- STATIC_OVERRIDE_DIR (tests only) --------------------------------------------------------------

test('a file in STATIC_OVERRIDE_DIR is served instead of the one in the static roots', async () => {
  const p = put('calc/sw.js', "const CACHE = 'w40k-calc-9.9.9';\n");
  try {
    const r = await req('/calc/sw.js');
    assert.equal(r.status, 200);
    assert.equal(r.headers['content-type'], 'application/javascript');
    assert.equal(r.body.toString(), "const CACHE = 'w40k-calc-9.9.9';\n");
  } finally { rmSync(p); }
  assert.ok((await req('/calc/sw.js')).body.equals(readFileSync(join(dist, 'calc', 'sw.js'))), 'back to the static root\'s once removed');
  const j = put('js/parser.js', '// override');
  try {
    assert.equal((await req('/js/parser.js')).body.toString(), '// override', 'over the builder\'s files too');
  } finally { rmSync(j); }
  assert.ok((await req('/js/parser.js')).body.equals(readFileSync(join(dist, 'js', 'parser.js'))), 'back to the static root\'s once removed');
});

test('a file only in STATIC_OVERRIDE_DIR is served too', async () => {
  const p = put('calc/only-here.json', '{"a":1}');
  try {
    const r = await req('/calc/only-here.json');
    assert.equal(r.status, 200);
    assert.equal(r.headers['content-type'], 'application/json');
    assert.equal(r.body.toString(), '{"a":1}');
  } finally { rmSync(p); }
});

test('a directory in STATIC_OVERRIDE_DIR does not shadow the static roots', async () => {
  mkdirSync(join(over, 'calc', 'sw.js'), { recursive: true });
  try {
    const r = await req('/calc/sw.js');
    assert.equal(r.status, 200);
    assert.ok(r.body.equals(readFileSync(join(dist, 'calc', 'sw.js'))));
  } finally { rmSync(join(over, 'calc', 'sw.js'), { recursive: true }); }
});

test('/api/ paths are not static files', async () => {
  const r = await req('/api/health');
  assert.equal(r.status, 200);
  assert.equal(r.headers['content-type'], 'application/json');
  assert.equal(JSON.parse(r.body).status, 'ok');
});
