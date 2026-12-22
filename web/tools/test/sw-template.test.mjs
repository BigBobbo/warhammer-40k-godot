// The generated service worker (tools/vite/sw-template.js via sw-plugin.mjs, .llm/phase0-workspace-design.md §4.1)
// run in a fake ServiceWorkerGlobalScope: install caches SHELL with cache:'reload'; activate deletes the other
// w40k-<app>-* caches only and (A3) prunes ./assets/ entries of its own cache that are not in SHELL; fetch is
// cache-first with ignoreSearch and leaves /api/ alone. And the kill switch.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { renderServiceWorker, renderKillswitch } from '../vite/sw-plugin.mjs';
import { parseShell } from '../check-dist.mjs';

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
      match: async (r, o) => { const u = o?.ignoreSearch ? r.url.split('?')[0] : r.url; return m.has(u) ? { body: m.get(u), ok: true } : undefined; },
      put: async (r, res) => { m.set(r.url, res.body); },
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
