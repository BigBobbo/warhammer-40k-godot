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
// A release downloads only what changed (design §4.1, S9): a file under ./assets/ has the hash of its content in its
// name, so the same URL is the same bytes in every version. Install copies each ./assets/ file the previous
// version already has (any w40k-__W40K_APP__-* cache) into this version's cache and fetches only the rest. The big
// data chunks keep their names across releases, so a code-only release does not download them again.
//
// SHELL lists every file the build wrote for this app (hashed chunks under ./assets/, the worker, the manifest
// and icons, the public files), except sw.js, source maps and the LAZY files. web/tools/check-dist.mjs checks that everything the
// pages load is in it.
const CACHE = '__W40K_CACHE__';
const SHELL = ['__W40K_SHELL__'];
// LAZY: ./assets/ files the page loads only on demand (tools/vite/apps.mjs swLazy; empty for most apps). Not downloaded
// at install: the fetch handler caches each on first use, and install copies the ones an older version's cache already
// holds (same name = same bytes), so a release keeps what was used offline.
const LAZY = ['__W40K_LAZY__'];

// Fill this version's cache: ./assets/ files (content-hashed names) another w40k-__W40K_APP__-* cache already holds are
// copied from it; every other SHELL entry comes from the server.
async function fillCache() {
  const scope = new URL('./', self.location.href);
  const assets = new URL('./assets/', scope).pathname;
  const cache = await caches.open(CACHE);
  const mine = (await caches.keys()).filter(k => k.startsWith('w40k-__W40K_APP__-'));
  // (this version's own cache counts too: a reinstall of the same version, a code change shipped without a changelog
  // bump, already holds the unchanged chunks)
  const others = await Promise.all(mine.filter(k => k !== CACHE).map(k => caches.open(k)));
  const fetchList = [];
  let reused = 0;
  for (const u of SHELL) {
    const url = new URL(u, scope);
    if (url.pathname.startsWith(assets) && !url.search) {
      if (await cache.match(url.href)) { reused++; continue; }
      let hit = null;
      for (const c of others) {
        const r = await c.match(url.href);
        if (r && r.ok && r.status === 200) { hit = r; break; }
      }
      if (hit) { await cache.put(url.href, hit); reused++; continue; }
    }
    fetchList.push(u);
  }
  // (cache: 'reload': from the server, never the browser's HTTP cache - the set must be this version's)
  await cache.addAll(fetchList.map(u => new Request(u, { cache: 'reload' })));
  // LAZY: carried over when an older cache has it (never fetched here)
  let lazyKept = 0;
  for (const u of LAZY) {
    const url = new URL(u, scope);
    if (await cache.match(url.href)) { lazyKept++; continue; }
    for (const c of others) {
      const r = await c.match(url.href);
      if (r && r.ok && r.status === 200) { await cache.put(url.href, r); lazyKept++; break; }
    }
  }
  console.log(`[w40k-sw] __W40K_APP__ install ${CACHE}: ${reused} unchanged ./assets/ files reused, ${fetchList.length} fetched, ${lazyKept} of ${LAZY.length} on-demand files kept`);
}

self.addEventListener('install', (ev) => {
  ev.waitUntil(fillCache().then(() => self.skipWaiting()));
});

// A code change shipped without a changelog bump changes SHELL (new chunk hashes), so this file changes and a new
// worker installs into the SAME cache name. The chunks of the previous build would stay in that cache for good:
// drop every ./assets/ entry that is not in this SHELL or LAZY.
async function pruneOwnCache() {
  const scope = new URL('./', self.location.href);
  const assets = new URL('./assets/', scope).pathname;
  const keep = new Set([...SHELL, ...LAZY].map(u => new URL(u, scope).pathname));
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
