// Terrain Setup (/terrain/): the version shown in the app, the changelog and the offline cache agree, and the offline
// set holds every file the app needs. Mirrors calc-version.test.mjs.
//
// Terrain Setup caches its own copies of shared /calc/ modules (terrain-11e.mjs, board.mjs, armath.mjs, ...), cache
// first: they refresh only when terrain/sw.js's cache name changes. So this test is part of `npm run test:calc` too:
// every release (a Combat Calc one as well) bumps terrain/version.mjs and the cache name in terrain/sw.js.
// Run: node --test server/tests/terrain-version.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'fs';

const { TERRAIN_VERSION } = await import(new URL('../public/terrain/version.mjs', import.meta.url).href);
const history = JSON.parse(readFileSync(new URL('../../40k/data/version_history.json', import.meta.url), 'utf8'));
const sw = readFileSync(new URL('../public/terrain/sw.js', import.meta.url), 'utf8');
const pub = new URL('../public/', import.meta.url);

test('app version = newest changelog entry = service worker cache name', () => {
  assert.match(TERRAIN_VERSION, /^\d+\.\d+\.\d+$/);
  assert.equal(TERRAIN_VERSION, history.releases[0].version,
    'a new release (the Combat Calc\'s too: Terrain Setup caches the shared /calc/ modules) bumps public/terrain/version.mjs and the cache name in public/terrain/sw.js');
  assert.ok(sw.includes(`const CACHE = 'w40k-terrain-${TERRAIN_VERSION}'`), 'bump the cache name in sw.js with the version');
  assert.ok(sw.includes("'./version.mjs'"), 'version.mjs is part of the offline shell');
});

test('the service worker tidies only its own caches and leaves the API alone', () => {
  // (the Combat Calc's caches, w40k-calc-*, live on the same origin)
  assert.ok(sw.includes("k.startsWith('w40k-terrain-') && k !== CACHE"), 'activate deletes the other w40k-terrain-* caches only');
  assert.ok(!/startsWith\('w40k-calc/.test(sw), 'never touches the Combat Calc caches');
  assert.ok(sw.includes("url.pathname.startsWith('/api/')"), 'requests to /api/ are not cached');
  assert.ok(sw.includes("cache: 'reload'"), 'the install fetches this version from the server, not the HTTP cache');
});

// The offline cache is filled as one set when a version installs, and the page is served from it alone (sw.js).
// A file missing on disk would stop the install; a module missing from the list would be fetched from the
// network instead, and could then belong to another version than the rest of the page.
const shell = [...sw.slice(sw.indexOf('const SHELL = ['), sw.indexOf('];', sw.indexOf('const SHELL = ['))).matchAll(/'([^']+)'/g)].map(m => m[1]);
const urlOf = (f) => (f.startsWith('/') ? new URL(f.slice(1), pub) : new URL(`terrain/${f.slice(2)}`, pub));

test('every file of the offline set exists', () => {
  assert.ok(shell.length >= 12, `SHELL has ${shell.length} entries`);
  for (const f of shell) {
    if (f === './') continue;
    assert.ok(existsSync(urlOf(f)), `${f} is in the SHELL list of sw.js but not on disk`);
  }
});

/**
 * The modules a source imports: static imports and re-exports (also written over several lines), bare imports,
 * dynamic import() with a quoted or template-literal specifier, and new Worker / new URL of a module.
 */
function importsOf(src) {
  const out = [];
  const re = /(?:^|\n)\s*(?:import|export)\s[^'"`;]*?\sfrom\s*['"]([^'"]+)['"]|(?:^|\n)\s*import\s*['"]([^'"]+)['"]|import\(\s*['"`]([^'"`$]+)['"`]\s*\)|new (?:Worker|URL)\(\s*(?:new URL\(\s*)?['"](\.[^'"]+\.m?js)['"]/g;
  for (const m of src.matchAll(re)) out.push(m[1] ?? m[2] ?? m[3] ?? m[4]);
  return out;
}

test('the import finder sees every way a module can be imported (one line or several, quotes or backticks)', () => {
  const src = "import { a, b } from './one.mjs';\nimport {\n  c,\n  d,\n} from './two.mjs';\nawait import(`./three.mjs`);\nimport('./four.mjs');\n"
    + "export { e } from './five.mjs';\nexport {\n  f,\n} from './six.mjs';\nimport './seven.mjs';\nimport g from \"./eight.mjs\";\nconst x = 'from here'; // import nothing\n";
  assert.deepEqual(importsOf(src).sort(), ['./eight.mjs', './five.mjs', './four.mjs', './one.mjs', './seven.mjs', './six.mjs', './three.mjs', './two.mjs']);
});

test('every module the app imports (static and dynamic, shared /calc/ ones too) is part of the offline set', () => {
  const seen = new Set(), todo = [new URL('terrain/app.mjs', pub)];
  while (todo.length) {
    const url = todo.pop();
    if (seen.has(url.href)) continue;
    seen.add(url.href);
    const src = readFileSync(url, 'utf8');
    for (const spec of importsOf(src)) {
      if (!/^[./]/.test(spec)) continue;
      const next = spec.startsWith('/') ? new URL(spec.slice(1), pub) : new URL(spec, url);
      assert.ok(existsSync(next), `${url.pathname} imports ${spec}, which is not on disk`);
      todo.push(next);
    }
  }
  const listed = new Set(shell.map(f => urlOf(f).href));
  const missing = [...seen].filter(h => !listed.has(h)).map(h => h.slice(pub.href.length));
  assert.deepEqual(missing, [], 'add these to the SHELL list of sw.js');
  const rel = [...seen].map(h => h.slice(pub.href.length));
  for (const f of ['terrain/layout.mjs', 'terrain/mapview.mjs', 'terrain/arguide.mjs', 'calc/terrain-11e.mjs', 'calc/board.mjs']) {
    assert.ok(rel.includes(f), `followed the imports to ${f} (found: ${rel.join(', ')})`);
  }
});

test('the AR guide works offline too: its modules (and the 3D library) are in the offline set', () => {
  for (const f of ['./arguide.mjs', './armap.mjs', '/calc/armath.mjs', '/js/vendor/three-calc.mjs']) assert.ok(shell.includes(f), `${f} in SHELL`);
});

test('the page, the manifest and the icons are in the offline set', () => {
  const html = readFileSync(new URL('terrain/index.html', pub), 'utf8');
  for (const m of html.matchAll(/(?:href|src)="(\.\/[^"]+)"|import\('(\.\/[^']+)'\)/g)) {
    const f = m[1] ?? m[2];
    assert.ok(shell.includes(f), `index.html uses ${f}: add it to SHELL`);
  }
  const manifest = JSON.parse(readFileSync(new URL('terrain/manifest.webmanifest', pub), 'utf8'));
  assert.equal(manifest.name, 'Terrain Setup – Warhammer 40,000');
  assert.equal(manifest.short_name, 'Terrain Setup');
  assert.equal(manifest.start_url, './');
  assert.equal(manifest.scope, './');
  for (const icon of manifest.icons) {
    assert.ok(shell.includes(`./${icon.src}`), `${icon.src} in SHELL`);
    const png = readFileSync(new URL(`terrain/${icon.src}`, pub));
    assert.equal(png.subarray(1, 4).toString('latin1'), 'PNG', `${icon.src} is a PNG`);
    const [w, h] = [png.readUInt32BE(16), png.readUInt32BE(20)];
    assert.equal(`${w}x${h}`, icon.sizes, `${icon.src} is ${icon.sizes}`);
  }
});
