// Offline support for Terrain Setup (/terrain/), modelled on the Combat Calc's (../calc/sw.js). Each app version has
// a cache of its own (the name carries the version: version.mjs), filled completely when the service worker of that
// version installs, and every file of the app is served from that one cache: a page always runs ONE version (the
// code, the layouts data and the map). A new release is picked up as a whole: the browser checks sw.js on every
// load, the new worker downloads the whole set, takes over, and the page reloads into it (app.mjs: at once if it has
// not been touched yet, else a "new version" bar). Only this app's caches are tidied ('w40k-terrain-*').
//
// SHELL: every file of the app and every shared module it imports (tests/terrain-version.test.mjs checks both ways),
// with the 3D library the live AR guide (arguide.mjs, arscene.mjs) draws with, so AR works offline too.
const CACHE = 'w40k-terrain-1.204.2';
const SHELL = [
  './', './index.html', './terrain.css', './app.mjs', './layout.mjs', './mapview.mjs', './armap.mjs', './arguide.mjs', './arscene.mjs', './version.mjs',
  './manifest.webmanifest', './icon-192.png', './icon-512.png',
  '/calc/terrain-11e.mjs', '/calc/board.mjs', '/calc/armath.mjs', '/calc/rulesnote.mjs',
  '/js/vendor/three-calc.mjs',
];

self.addEventListener('install', (ev) => {
  // (cache: 'reload': from the server, never the browser's HTTP cache - the set must be this version's)
  ev.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL.map(u => new Request(u, { cache: 'reload' })))).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (ev) => {
  ev.waitUntil(caches.keys()
    .then(keys => Promise.all(keys.filter(k => k.startsWith('w40k-terrain-') && k !== CACHE).map(k => caches.delete(k))))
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
