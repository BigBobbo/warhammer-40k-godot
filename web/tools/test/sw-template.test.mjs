// The generated service worker (tools/vite/sw-template.js via sw-plugin.mjs, .llm/phase0-workspace-design.md §4.1)
// run in a fake ServiceWorkerGlobalScope: install caches SHELL with cache:'reload'; activate deletes the other
// w40k-<app>-* caches only and (A3) prunes ./assets/ entries of its own cache that are not in SHELL; fetch is
// cache-first with ignoreSearch and leaves /api/ alone. And the kill switch.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { renderServiceWorker, renderKillswitch, splitShell, isLazyAsset } from '../vite/sw-plugin.mjs';
import { parseShell, parseLazy } from '../check-dist.mjs';
import { appById } from '../vite/apps.mjs';

const ORIGIN = 'https://w40k.test';

function fakeScope(swUrl) {
  const store = new Map(); // cache name → Map(url → body)
  const handlers = {};
  const log = [];
  const cacheApi = (name) => {
    if (!store.has(name)) store.set(name, new Map());
    const m = store.get(name);
    return {
      addAll: async (reqs) => { for (const r of reqs) { log.push(`addAll ${r.url} cache=${r.cache}`); m.set(r.url, 'net:' + r.url); } },
      keys: async () => [...m.keys()].map(u => ({ url: u })),
      delete: async (r) => m.delete(r.url),
      // (the Cache API takes a Request or a URL string; a stored body 'status:<n>' answers with that status)
      match: async (r, o) => {
        const raw = typeof r === 'string' ? r : r.url;
        const u = o?.ignoreSearch ? raw.split('?')[0] : raw;
        if (!m.has(u)) return undefined;
        const body = m.get(u);
        const status = /^status:(\d+)$/.test(body) ? Number(body.slice(7)) : 200;
        return { body, ok: status >= 200 && status < 300, status };
      },
      put: async (r, res) => { const u = typeof r === 'string' ? r : r.url; log.push(`put ${name} ${u}`); m.set(u, res.body); },
    };
  };
  const self = {
    location: new URL(swUrl),
    addEventListener: (t, f) => { handlers[t] = f; },
    skipWaiting: async () => log.push('skipWaiting'),
    clients: { claim: async () => log.push('claim'), matchAll: async () => [{ url: ORIGIN + '/calc/', navigate: async (u) => log.push('navigate ' + u) }] },
    registration: { unregister: async () => log.push('unregister') },
  };
  const ctx = {
    self, location: self.location, URL, console,
    Request: class { constructor(u, o = {}) { this.url = new URL(u, swUrl).href; this.cache = o.cache; this.method = 'GET'; } },
    caches: {
      open: async (n) => cacheApi(n),
      keys: async () => [...store.keys()],
      delete: async (n) => store.delete(n),
    },
    fetch: async (r) => ({ ok: true, body: 'net:' + r.url, clone() { return this; } }),
  };
  return { ctx, handlers, store, log, run: (src) => vm.runInNewContext(src, ctx) };
}

const fire = async (h, ev = {}) => { let p; h({ ...ev, waitUntil: (x) => { p = x; }, respondWith: (x) => { p = x; } }); return p; };

test('rendered sw.js: the exact CACHE line and one single-quoted SHELL entry per line', () => {
  const sw = renderServiceWorker({ app: 'calc', version: '1.2.3', shell: ['./', './assets/app-AbC12345.js', './index.html'] });
  assert.ok(sw.includes("const CACHE = 'w40k-calc-1.2.3';\nconst SHELL = [\n  './',\n  './assets/app-AbC12345.js',\n  './index.html',\n];\n"));
  assert.deepEqual(parseShell(sw), ['./', './assets/app-AbC12345.js', './index.html']);
  assert.ok(!sw.includes('__W40K_'), 'no placeholder left');
  assert.throws(() => renderServiceWorker({ app: 'calc', version: '1', shell: ["./it's.js"] }), /single-quoted/);
  assert.throws(() => renderServiceWorker({ app: 'calc', version: '1', shell: ['/abs.js'] }), /leading/);
});

test('install, activate (other caches + A3 prune), fetch', async () => {
  const shell = ['./', './assets/app-NEW00000.js', './index.html'];
  const s = fakeScope(ORIGIN + '/calc/sw.js');
  s.run(renderServiceWorker({ app: 'calc', version: '2.0.0', shell }));
  // an older install of the same version (a code change shipped without a changelog bump) left a stale chunk
  const own = await s.ctx.caches.open('w40k-calc-2.0.0');
  await own.put({ url: ORIGIN + '/calc/assets/app-OLD00000.js' }, { body: 'old' });
  await own.put({ url: ORIGIN + '/calc/events/pack.json' }, { body: 'runtime-cached' });
  await s.ctx.caches.open('w40k-calc-1.0.0');
  await s.ctx.caches.open('w40k-terrain-1.0.0');

  await fire(s.handlers.install);
  assert.ok(s.log.includes(`addAll ${ORIGIN}/calc/assets/app-NEW00000.js cache=reload`));
  assert.ok(s.log.includes('skipWaiting'));

  await fire(s.handlers.activate);
  assert.deepEqual([...s.store.keys()].sort(), ['w40k-calc-2.0.0', 'w40k-terrain-1.0.0']);
  const urls = [...s.store.get('w40k-calc-2.0.0').keys()].sort();
  assert.deepEqual(urls, [`${ORIGIN}/calc/`, `${ORIGIN}/calc/assets/app-NEW00000.js`, `${ORIGIN}/calc/events/pack.json`, `${ORIGIN}/calc/index.html`]);
  assert.ok(s.log.includes('claim'));

  // fetch: cache first (ignoring ?query), network fallback kept, /api/ and other origins untouched
  assert.equal((await fire(s.handlers.fetch, { request: { method: 'GET', url: `${ORIGIN}/calc/index.html?x=1` } })).body, `net:${ORIGIN}/calc/index.html`);
  let responded = false;
  s.handlers.fetch({ request: { method: 'GET', url: `${ORIGIN}/api/health` }, respondWith: () => { responded = true; } });
  s.handlers.fetch({ request: { method: 'GET', url: 'https://other.test/x.js' }, respondWith: () => { responded = true; } });
  s.handlers.fetch({ request: { method: 'POST', url: `${ORIGIN}/calc/x` }, respondWith: () => { responded = true; } });
  assert.equal(responded, false);
  await fire(s.handlers.fetch, { request: { method: 'GET', url: `${ORIGIN}/calc/assets/lazy-ZZZ.js` } });
  assert.ok(s.store.get('w40k-calc-2.0.0').has(`${ORIGIN}/calc/assets/lazy-ZZZ.js`));
});

test('S9 install: unchanged ./assets/ files are copied from an older cache of the same app, the rest is fetched', async () => {
  const A = `${ORIGIN}/calc/assets/`;
  const shell = ['./', './assets/app-NEW00000.js', './assets/data-40kdc-data-SAME0000.js', './assets/data-terrain-SAME1111.js',
    './assets/lazy-BAD00000.js', './assets/three-OTHER000.js', './index.html', './manifest.webmanifest'];
  const s = fakeScope(ORIGIN + '/calc/sw.js');
  s.run(renderServiceWorker({ app: 'calc', version: '2.0.0', shell }));
  const old = await s.ctx.caches.open('w40k-calc-1.0.0');
  await old.put(A + 'app-OLD00000.js', { body: 'v1 app' });
  await old.put(A + 'data-40kdc-data-SAME0000.js', { body: 'v1 data' });
  await old.put(ORIGIN + '/calc/index.html', { body: 'v1 index' });
  await old.put(A + 'lazy-BAD00000.js', { body: 'status:404' }); // never reused: not a 200
  // this version's own cache already has one (an interrupted install of 2.0.0): kept as it is
  await (await s.ctx.caches.open('w40k-calc-2.0.0')).put(A + 'data-terrain-SAME1111.js', { body: 'v2 partial' });
  // another app's cache is never read, even for the same URL
  await (await s.ctx.caches.open('w40k-terrain-1.0.0')).put(A + 'three-OTHER000.js', { body: 'terrain' });
  s.log.length = 0;

  await fire(s.handlers.install);
  const fetched = s.log.filter(l => l.startsWith('addAll ')).map(l => l.slice(7));
  assert.deepEqual(fetched.sort(), [
    `${ORIGIN}/calc/ cache=reload`, `${A}app-NEW00000.js cache=reload`, `${A}lazy-BAD00000.js cache=reload`,
    `${A}three-OTHER000.js cache=reload`, `${ORIGIN}/calc/index.html cache=reload`, `${ORIGIN}/calc/manifest.webmanifest cache=reload`,
  ].sort(), 'only the files the old cache does not hold (or holds as a non-200) are downloaded; index.html is never reused');
  const mine = s.store.get('w40k-calc-2.0.0');
  assert.equal(mine.get(A + 'data-40kdc-data-SAME0000.js'), 'v1 data', 'the unchanged data chunk is the old copy');
  assert.equal(mine.get(A + 'data-terrain-SAME1111.js'), 'v2 partial', 'an entry the cache already has is kept, not fetched');
  assert.ok(!s.log.some(l => l.startsWith('put w40k-calc-2.0.0') && l.endsWith('data-terrain-SAME1111.js')));
  assert.ok(s.log.includes('skipWaiting'));

  await fire(s.handlers.activate);
  assert.deepEqual([...s.store.keys()].sort(), ['w40k-calc-2.0.0', 'w40k-terrain-1.0.0']);
  assert.deepEqual([...mine.keys()].sort(), shell.map(u => new URL(u, ORIGIN + '/calc/').href).sort(), 'exactly the SHELL, nothing of v1 left');
});

test('LAZY: the rendered line, the split by swLazy names, refusals', () => {
  const sw = renderServiceWorker({ app: 'calc', version: '1.2.3', shell: ['./', './index.html'], lazy: ['./assets/enginedata-AbC12345.js'] });
  assert.ok(sw.includes("const LAZY = [\n  './assets/enginedata-AbC12345.js',\n];\n"));
  assert.deepEqual(parseLazy(sw), ['./assets/enginedata-AbC12345.js']);
  assert.deepEqual(parseShell(sw), ['./', './index.html'], 'SHELL is parsed as before: the LAZY list follows it');
  assert.deepEqual(parseLazy(renderServiceWorker({ app: 'terrain', version: '1', shell: ['./'] })), [], 'an app without swLazy: an empty LAZY');
  assert.throws(() => renderServiceWorker({ app: 'calc', version: '1', shell: ['./', './assets/x-AbC12345.js'], lazy: ['./assets/x-AbC12345.js'] }), /both SHELL and LAZY/);
  assert.throws(() => renderServiceWorker({ app: 'calc', version: '1', shell: ['./'], lazy: ['./index.html'] }), /\.\/assets\//);
  // names are the part before the content hash: 'terrain-layouts' is not 'terrain' (a 40kdc RAW_DATA chunk)
  assert.ok(isLazyAsset('./assets/terrain-layouts-AbCd_234.json', ['terrain-layouts']));
  assert.ok(!isLazyAsset('./assets/terrain-AbCd1234.json', ['terrain-layouts']));
  assert.ok(isLazyAsset('./assets/sim.worker-DbRhx0Ye.js', ['sim.worker']));
  assert.ok(!isLazyAsset('./sim.worker-DbRhx0Ye.js', ['sim.worker']), 'only ./assets/ files');
  const files = ['./', './assets/app-AAAAAAAA.js', './assets/whatiftab-BBBBBBBB.js', './assets/whatiftab-CCCCCCCC.css', './index.html'];
  assert.deepEqual(splitShell(files, ['whatiftab']), { shell: ['./', './assets/app-AAAAAAAA.js', './index.html'], lazy: ['./assets/whatiftab-BBBBBBBB.js', './assets/whatiftab-CCCCCCCC.css'] });
  assert.throws(() => splitShell(files, ['whatiftab', 'gone']), /gone match no/, 'a name that matches nothing fails the build');
  assert.ok(appById('calc').swLazy.includes('sim.worker') && appById('calc').swLazy.includes('enginedata'));
  for (const id of ['builder', 'terrain', 'game']) assert.equal(appById(id).swLazy, undefined, `${id}: everything precached (default)`);
});

test('LAZY install / activate / fetch: never downloaded at install, kept from an older cache, cached on first use, not pruned', async () => {
  const A = `${ORIGIN}/calc/assets/`;
  const shell = ['./', './assets/app-NEW00000.js', './index.html'];
  const lazy = ['./assets/enginedata-SAME0000.js', './assets/sim.worker-NEW11111.js', './assets/ai-data-BAD00000.json'];
  const s = fakeScope(ORIGIN + '/calc/sw.js');
  s.run(renderServiceWorker({ app: 'calc', version: '2.0.0', shell, lazy }));
  const old = await s.ctx.caches.open('w40k-calc-1.0.0');
  await old.put(A + 'enginedata-SAME0000.js', { body: 'v1 engine' });      // used offline in 1.0.0, unchanged
  await old.put(A + 'sim.worker-OLD11111.js', { body: 'v1 worker' });      // changed in 2.0.0: not carried
  await old.put(A + 'ai-data-BAD00000.json', { body: 'status:404' });      // never carried: not a 200
  s.log.length = 0;

  await fire(s.handlers.install);
  const fetched = s.log.filter(l => l.startsWith('addAll ')).map(l => l.slice(7).replace(' cache=reload', ''));
  assert.deepEqual(fetched.sort(), [`${ORIGIN}/calc/`, `${A}app-NEW00000.js`, `${ORIGIN}/calc/index.html`].sort(), 'install downloads SHELL only');
  const mine = s.store.get('w40k-calc-2.0.0');
  assert.equal(mine.get(A + 'enginedata-SAME0000.js'), 'v1 engine', 'an unchanged LAZY file the old cache holds is kept');
  assert.ok(!mine.has(A + 'sim.worker-NEW11111.js') && !mine.has(A + 'ai-data-BAD00000.json'));

  await fire(s.handlers.activate);
  assert.deepEqual([...s.store.keys()], ['w40k-calc-2.0.0']);
  // first use: from the network, then kept; a reinstall of the same version (same cache) does not prune it
  assert.equal((await fire(s.handlers.fetch, { request: { method: 'GET', url: A + 'sim.worker-NEW11111.js' } })).body, `net:${A}sim.worker-NEW11111.js`);
  assert.ok(mine.has(A + 'sim.worker-NEW11111.js'));
  const again = fakeScope(ORIGIN + '/calc/sw.js');
  again.store.set('w40k-calc-2.0.0', mine);
  again.run(renderServiceWorker({ app: 'calc', version: '2.0.0', shell, lazy }));
  await fire(again.handlers.install);
  await fire(again.handlers.activate);
  assert.ok(mine.has(A + 'sim.worker-NEW11111.js') && mine.has(A + 'enginedata-SAME0000.js'), 'LAZY entries survive the A3 prune');
  assert.ok(!again.log.some(l => l.startsWith('addAll') && l.includes('sim.worker')), 'and are not downloaded by the reinstall');
});

test('kill switch: deletes only its own app caches, unregisters, reloads the pages', async () => {
  const s = fakeScope(ORIGIN + '/terrain/sw.js');
  s.run(renderKillswitch({ app: 'terrain', version: '2.0.0' }));
  for (const n of ['w40k-terrain-1.0.0', 'w40k-terrain-2.0.0', 'w40k-calc-2.0.0']) await s.ctx.caches.open(n);
  await fire(s.handlers.activate);
  assert.deepEqual([...s.store.keys()], ['w40k-calc-2.0.0']);
  assert.deepEqual(s.log, ['claim', 'unregister', `navigate ${ORIGIN}/calc/`]);
  assert.equal(s.handlers.fetch, undefined);
});

test('kill switch: registered again by the page it reloaded (no cache of its app left): unregisters, no reload loop', async () => {
  const s = fakeScope(ORIGIN + '/terrain/sw.js');
  s.run(renderKillswitch({ app: 'terrain', version: '2.0.0' }));
  await s.ctx.caches.open('w40k-calc-2.0.0');
  await fire(s.handlers.activate);
  assert.deepEqual([...s.store.keys()], ['w40k-calc-2.0.0']);
  assert.deepEqual(s.log, ['unregister']);
});
