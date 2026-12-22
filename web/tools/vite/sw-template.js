// Offline support for __W40K_TITLE__ (/__W40K_APP__/). GENERATED at build time by web/tools/vite/sw-plugin.mjs
// from web/tools/vite/sw-template.js: edit the template, not dist/__W40K_APP__/sw.js.
//
// Each app version has a cache of its own (the name carries the version, the newest release in
// 40k/data/version_history.json), filled completely when the service worker of that version installs. Every file
// of the app is then served from that one cache, so a page always runs ONE version: the header, the code, the
// data. A new release is picked up as a whole: the browser checks sw.js on every load, the new worker downloads
// the whole set, takes over, and the page reloads into it (at once if it has not been touched yet, else a "new
// version" bar). Only this app's caches are tidied (w40k-__W40K_APP__-*): the other apps on this origin keep theirs.
//
// SHELL lists every file the build wrote for this app (hashed chunks under ./assets/, the worker, the manifest
// and icons, the public files), except sw.js and source maps. web/tools/check-dist.mjs checks that everything the
// pages load is in it.
const CACHE = '__W40K_CACHE__';
const SHELL = ['__W40K_SHELL__'];

self.addEventListener('install', (ev) => {
  // (cache: 'reload': from the server, never the browser's HTTP cache - the set must be this version's)
  ev.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL.map(u => new Request(u, { cache: 'reload' })))).then(() => self.skipWaiting()));
});

// A code change shipped without a changelog bump changes SHELL (new chunk hashes), so this file changes and a new
// worker installs into the SAME cache name. The chunks of the previous build would stay in that cache for good:
// drop every ./assets/ entry that is not in this SHELL.
async function pruneOwnCache() {
  const scope = new URL('./', self.location.href);
  const assets = new URL('./assets/', scope).pathname;
  const keep = new Set(SHELL.map(u => new URL(u, scope).pathname));
  const cache = await caches.open(CACHE);
  const stale = (await cache.keys()).filter(r => { const p = new URL(r.url).pathname; return p.startsWith(assets) && !keep.has(p); });
  await Promise.all(stale.map(r => cache.delete(r)));
}

self.addEventListener('activate', (ev) => {
  ev.waitUntil(caches.keys()
    .then(keys => Promise.all(keys.filter(k => k.startsWith('w40k-__W40K_APP__-') && k !== CACHE).map(k => caches.delete(k))))
    .then(() => pruneOwnCache())
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', (ev) => {
  const req = ev.request;
  const url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== location.origin || url.pathname.startsWith('/api/')) return;
  ev.respondWith(caches.open(CACHE).then(async (cache) => {
    // this version's own copy first: every file of the page then belongs to one version
    const cached = await cache.match(req, { ignoreSearch: true });
    if (cached) return cached;
    // a file that is not part of the shell (or a first visit still installing): from the network, kept for offline
    const res = await fetch(req);
    if (res.ok) cache.put(req, res.clone());
    return res;
  }));
});
