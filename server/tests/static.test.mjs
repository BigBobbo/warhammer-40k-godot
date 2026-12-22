// Characterisation of the relay's static file serving AS IT IS TODAY (Phase 0 S2,
// .llm/phase0-workspace-design.md §7 S2 and §3.1).
//
// These tests pin current behaviour, good or bad, so the serving changes of S3 (STATIC_DIRS, 404 for
// missing assets, HEAD, new MIME types and Cache-Control rules) show up as deliberate edits of this
// file in the same commit, and nothing else changes by accident. Two assertions here are known to be
// flipped by S3: a missing asset-like URL (`/x.js`) answers 200 with the builder's index.html, and
// HEAD answers 405. Look for "S3 flips this".
//
// One relay is started for the whole file (through web/tools/e2e/harness.mjs, never E2E_BASE) with
// a STATIC_OVERRIDE_DIR of fixture files: one per extension for the MIME / Cache-Control table, and
// sized ones for the gzip threshold. Requests are made with node:http so the exact path (traversal),
// method and Accept-Encoding are under the test's control.
//
// Run: cd server && npm run test:static
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { gunzipSync } from 'node:zlib';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startRelay } from '../../web/tools/e2e/harness.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const PUBLIC = join(here, '..', 'public');
const BUILDER_INDEX = readFileSync(join(PUBLIC, 'index.html'));

let relay, tmp, over;

before(async () => {
  tmp = mkdtempSync(join(tmpdir(), 'w40k-static-test-'));
  over = join(tmp, 'override');
  mkdirSync(join(over, 'fx'), { recursive: true });
  relay = await startRelay({ dbPath: join(tmp, 'static.db'), env: { STATIC_OVERRIDE_DIR: over }, external: false });
});
after(() => {
  relay?.kill();
  if (tmp) rmSync(tmp, { recursive: true, force: true });
});

/** One request; resolves { status, headers, body (Buffer, as received: not decompressed) }. */
function req(path, { method = 'GET', headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const r = http.request({ host: '127.0.0.1', port: relay.port, path, method, headers }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
    });
    r.on('error', reject);
    r.end();
  });
}

/** Write a file into the override dir (served in place of / on top of server/public). */
function put(rel, content) {
  const p = join(over, rel);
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
  assert.ok(r.body.equals(BUILDER_INDEX), 'body is server/public/index.html byte for byte');
});

test('/calc/ and /terrain/ serve their own index.html', async () => {
  for (const app of ['calc', 'terrain']) {
    const r = await req(`/${app}/`);
    assert.equal(r.status, 200, app);
    assert.equal(r.headers['content-type'], 'text/html', app);
    assert.ok(r.body.equals(readFileSync(join(PUBLIC, app, 'index.html'))), `${app}/index.html byte for byte`);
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
  assert.ok(r.body.equals(readFileSync(join(PUBLIC, 'calc', 'sw.js'))));
  const i = await req('/?share_text=hi');
  assert.ok(i.body.equals(BUILDER_INDEX));
});

// ---- misses: the SPA fallback --------------------------------------------------------------------

test('a missing file of any kind answers 200 with the builder index.html (S3 flips this for asset-like URLs)', async () => {
  for (const path of ['/x.js', '/js/nope.mjs', '/calc/nope.mjs', '/calc/assets/nope-12345678.js', '/terrain/nope.css',
    '/nope.png', '/nope', '/some/deep/route', '/calc/nope.html']) {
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

test('the fallback is server/public/index.html even when the override dir has an index.html', async () => {
  const p = put('index.html', '<!doctype html><title>override index</title>');
  try {
    assert.equal((await req('/')).body.toString(), '<!doctype html><title>override index</title>', '/ takes the override');
    assert.ok((await req('/no-such-file.js')).body.equals(BUILDER_INDEX), 'a miss still gets public/index.html');
  } finally { rmSync(p); }
});

// ---- methods ---------------------------------------------------------------------------------------

test('HEAD on a static file answers 405 JSON (S3 flips this to 200 without a body)', async () => {
  for (const path of ['/', '/calc/', '/calc/sw.js', '/nope.js']) {
    const r = await req(path, { method: 'HEAD' });
    assert.equal(r.status, 405, path);
    assert.equal(r.headers['content-type'], 'application/json', path);
    assert.equal(r.headers['access-control-allow-origin'], '*', path);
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

// [extension, Content-Type, Cache-Control]. Extensions not in the relay's table are served as
// application/octet-stream (S3 adds .map, .wasm, .txt, .webp, .gif, .ttf). Only .html, .js, .mjs and
// .css are no-cache; everything else, .webmanifest included, is cached for a day (S3 makes
// .webmanifest no-cache and hashed /assets/ files immutable).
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
  ['.webmanifest', 'application/manifest+json', DAY],
  ['.map', 'application/octet-stream', DAY],
  ['.wasm', 'application/octet-stream', DAY],
  ['.txt', 'application/octet-stream', DAY],
  ['.webp', 'application/octet-stream', DAY],
  ['.gif', 'application/octet-stream', DAY],
  ['.ttf', 'application/octet-stream', DAY],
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

test('the real app files: service workers, manifests, icons, parser.js, the event pack', async () => {
  const want = {
    '/calc/sw.js': ['application/javascript', 'no-cache'],
    '/terrain/sw.js': ['application/javascript', 'no-cache'],
    '/calc/app.js': ['application/javascript', 'no-cache'],
    '/calc/engine.mjs': ['application/javascript', 'no-cache'],
    '/calc/calc.css': ['text/css', 'no-cache'],
    '/calc/manifest.webmanifest': ['application/manifest+json', DAY],
    '/terrain/manifest.webmanifest': ['application/manifest+json', DAY],
    '/calc/icon-192.png': ['image/png', DAY],
    '/terrain/icon-512.png': ['image/png', DAY],
    '/calc/ar-test.html': ['text/html', 'no-cache'],
    '/calc/events/everwinter-2026.json': ['application/json', DAY],
    '/js/parser.js': ['application/javascript', 'no-cache'],
    '/css/style.css': ['text/css', 'no-cache'],
  };
  for (const [path, [type, cache]] of Object.entries(want)) {
    const r = await req(path);
    assert.equal(r.status, 200, path);
    assert.equal(r.headers['content-type'], type, path);
    assert.equal(r.headers['cache-control'], cache, path);
    assert.ok(r.body.equals(readFileSync(join(PUBLIC, path))), `${path} byte for byte (no Accept-Encoding)`);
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

test('gzip: a real app file (calc/app.js) is served gzipped and gunzips to the file', async () => {
  const r = await req('/calc/app.js', { headers: { 'accept-encoding': 'gzip' } });
  assert.equal(r.headers['content-encoding'], 'gzip');
  assert.ok(gunzipSync(r.body).equals(readFileSync(join(PUBLIC, 'calc', 'app.js'))));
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

test('a path that normalizes outside server/public answers 403 {"error":"Forbidden"}', async () => {
  for (const path of ['/../relay-server.js', '/../../package.json', '/calc/../../relay-server.js', '/js/../../tests/static.test.mjs']) {
    const r = await req(path);
    assert.equal(r.status, 403, path);
    assert.equal(r.headers['content-type'], 'application/json', path);
    assert.deepEqual(JSON.parse(r.body), { error: 'Forbidden' }, path);
  }
});

test('a path with .. that stays inside server/public is served', async () => {
  const r = await req('/calc/../js/parser.js');
  assert.equal(r.status, 200);
  assert.ok(r.body.equals(readFileSync(join(PUBLIC, 'js', 'parser.js'))));
});

test('percent-encoded dots are not decoded: no escape, just a miss (builder index.html)', async () => {
  for (const path of ['/%2e%2e/relay-server.js', '/..%2f..%2fpackage.json', '/calc/%2e%2e/%2e%2e/relay-server.js']) {
    const r = await req(path);
    assert.equal(r.status, 200, path);
    assert.ok(r.body.equals(BUILDER_INDEX), `${path}: builder index.html, not a file outside public/`);
  }
});

// ---- STATIC_OVERRIDE_DIR (tests only) --------------------------------------------------------------

test('a file in STATIC_OVERRIDE_DIR is served instead of the one in server/public', async () => {
  const p = put('calc/version.mjs', "export const CALC_VERSION = '9.9.9';\n");
  try {
    const r = await req('/calc/version.mjs');
    assert.equal(r.status, 200);
    assert.equal(r.headers['content-type'], 'application/javascript');
    assert.equal(r.body.toString(), "export const CALC_VERSION = '9.9.9';\n");
  } finally { rmSync(p); }
  assert.ok((await req('/calc/version.mjs')).body.equals(readFileSync(join(PUBLIC, 'calc', 'version.mjs'))), 'back to public/ once removed');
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

test('a directory in STATIC_OVERRIDE_DIR does not shadow server/public', async () => {
  mkdirSync(join(over, 'calc', 'sw.js'), { recursive: true });
  try {
    const r = await req('/calc/sw.js');
    assert.equal(r.status, 200);
    assert.ok(r.body.equals(readFileSync(join(PUBLIC, 'calc', 'sw.js'))));
  } finally { rmSync(join(over, 'calc', 'sw.js'), { recursive: true }); }
});

test('/api/ paths are not static files', async () => {
  const r = await req('/api/health');
  assert.equal(r.status, 200);
  assert.equal(r.headers['content-type'], 'application/json');
  assert.equal(JSON.parse(r.body).status, 'ok');
});
