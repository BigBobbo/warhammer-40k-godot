// The Phase 0 build pipeline on a small fixture app (.llm/phase0-workspace-design.md §2.2, §2.3, §4.1, §4.4):
// the shared Vite preset, the version stub, the generated service worker, check-dist, and amendment A2 (the
// service worker goes where the build actually wrote, for both an inline outDir — build-all.mjs — and the CLI
// --outDir — the release fixture).
//
// The fixture app lives under web/.build/ (so @w40k/version resolves through web/node_modules) and is shaped like
// the calc: a [calc] log, the 40kdc attribution, a data module (own chunk), a module worker, a lazy import, a
// manifest with share_target and a 192 px icon.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync, readFileSync, existsSync, rmSync, cpSync, readdirSync, unlinkSync, appendFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { PNG } from 'pngjs';
import { build } from 'vite';
import { checkDist, parseShell, crawlApp } from '../check-dist.mjs';
import { changelogHead } from '../vite/version-plugin.mjs';

const WEB = fileURLToPath(new URL('../../', import.meta.url));
const HEAD = changelogHead();
let tmp, appsRoot, dist;
const quiet = () => {};

function fixtureApp(root) {
  const app = join(root, 'apps', 'calc');
  for (const d of ['src', 'public']) mkdirSync(join(app, d), { recursive: true });
  writeFileSync(join(app, 'src', 'index.html'), `<!DOCTYPE html>
<html><head>
  <link rel="manifest" href="./manifest.webmanifest">
  <link rel="icon" href="./icon-192.png">
  <link rel="stylesheet" href="./app.css">
</head><body><div id="boot">Loading dataset…</div>
  <script type="module">
    import('./app.mjs').catch(e => console.log('[calc] boot failed', e));
  </script>
</body></html>
`);
  writeFileSync(join(app, 'src', 'app.css'), 'body { background: #121211; }\n');
  writeFileSync(join(app, 'src', 'app.mjs'), `import { APP_VERSION } from '@w40k/version';
import { TERRAIN } from './terrain-11e.mjs';
console.log('[calc] boot', APP_VERSION, TERRAIN.length);
document.getElementById('boot').innerHTML = 'Powered by <a href="https://40kdc.alpacasoft.dev" target="_blank" rel="noopener">40kdc-data</a>';
const w = new Worker(new URL('./worker.mjs', import.meta.url), { type: 'module' });
w.postMessage(1);
export const lazy = () => import('./lazy.mjs');
`);
  writeFileSync(join(app, 'src', 'terrain-11e.mjs'), 'export const TERRAIN = [{ id: "ruin", w: 6, h: 4 }, { id: "crater", w: 3, h: 3 }];\n');
  writeFileSync(join(app, 'src', 'worker.mjs'), 'self.onmessage = (e) => self.postMessage(e.data + 1);\n');
  writeFileSync(join(app, 'src', 'lazy.mjs'), 'export const LAZY = 42;\n');
  writeFileSync(join(app, 'public', 'manifest.webmanifest'), JSON.stringify({
    name: 'Fixture Calc', short_name: 'Calc', start_url: './', scope: './', display: 'standalone',
    share_target: { action: './', method: 'GET', params: { text: 'share_text' } },
    icons: [{ src: 'icon-192.png', sizes: '192x192', type: 'image/png' }],
  }, null, 1));
  writeFileSync(join(app, 'public', 'icon-192.png'), PNG.sync.write(new PNG({ width: 192, height: 192 })));
  mkdirSync(join(app, 'public', 'events'), { recursive: true });
  writeFileSync(join(app, 'public', 'events', 'pack.json'), '{"id":"pack"}\n');
  // the app's vite.config.mjs, as apps/calc/vite.config.mjs will be (plus appDir and a harmless default outSub)
  writeFileSync(join(app, 'vite.config.mjs'), `import { appConfig } from ${JSON.stringify(pathToFileURL(join(WEB, 'tools', 'vite', 'app-preset.mjs')).href)};
export default appConfig({ app: 'calc', base: '/calc/', outSub: 'tools-test-must-not-exist', sw: true, devPort: 5999, inputs: { index: 'index.html' }, appDir: ${JSON.stringify(app)} });
`);
  return app;
}

const assetsOf = (d) => readdirSync(join(d, 'assets'));

before(async () => {
  process.chdir(WEB);
  mkdirSync(join(WEB, '.build'), { recursive: true });
  tmp = mkdtempSync(join(WEB, '.build', 'tools-test-'));
  appsRoot = join(tmp, 'apps');
  const app = fixtureApp(tmp);
  dist = join(tmp, 'dist');
  // build-all.mjs's way: the config file, with build.outDir overridden inline
  await build({ configFile: join(app, 'vite.config.mjs'), build: { outDir: join(dist, 'calc') }, logLevel: 'silent' });
});

after(() => { if (tmp && !process.env.KEEP) rmSync(tmp, { recursive: true, force: true }); });

test('A2: sw.js is written into the overridden outDir, never into the default web/dist/<outSub>', () => {
  assert.ok(existsSync(join(dist, 'calc', 'sw.js')));
  assert.equal(existsSync(join(WEB, 'dist', 'tools-test-must-not-exist')), false);
});

test('the generated sw.js: one CACHE line, single-quoted SHELL = ./ + every built file but sw.js and maps', () => {
  const sw = readFileSync(join(dist, 'calc', 'sw.js'), 'utf8');
  assert.equal(sw.split(`const CACHE = 'w40k-calc-${HEAD}';`).length, 2);
  assert.ok(sw.includes("k.startsWith('w40k-calc-') && k !== CACHE"));
  const shell = parseShell(sw);
  assert.equal(shell[0], './');
  assert.ok(shell.includes('./index.html') && shell.includes('./manifest.webmanifest') && shell.includes('./icon-192.png') && shell.includes('./events/pack.json'));
  assert.ok(shell.every(u => !u.startsWith('/') && u !== './sw.js' && !u.endsWith('.map')));
  // one entry per line, as the e2e quote regex expects
  for (const u of shell) assert.ok(sw.includes(`\n  '${u}',\n`), u);
});

test('chunks: the data module gets a stable data-* chunk, the worker one ES worker-*.js, the version is stubbed', () => {
  const assets = assetsOf(join(dist, 'calc'));
  assert.equal(assets.filter(f => /^data-terrain-11e-[\w-]+\.js$/.test(f)).length, 1, assets.join(' '));
  assert.equal(assets.filter(f => /^worker-[\w-]+\.js$/.test(f)).length, 1, assets.join(' '));
  const js = assets.filter(f => f.endsWith('.js')).map(f => readFileSync(join(dist, 'calc', 'assets', f), 'utf8')).join('\n');
  assert.ok(js.includes(`"${HEAD}"`), 'version literal in the bundle');
  assert.ok(!js.includes('Single source of truth for the game version'), 'the changelog itself is not bundled');
  assert.ok(js.includes('[calc] boot'), 'debug log kept (minify off)');
});

test('check-dist passes on the fixture build', () => {
  const { problems } = checkDist({ dist, apps: ['calc'], appsRoot, log: quiet });
  assert.deepEqual(problems, []);
});

test('A2 + A6: the CLI --outDir release build (W40K_VERSION_OVERRIDE) lands in dist-next only, with stable data names', () => {
  const vite = join(dirname(createRequire(import.meta.url).resolve('vite/package.json')), 'bin', 'vite.js');
  const r = spawnSync(process.execPath, [vite, 'build', '-c', join(appsRoot, 'calc', 'vite.config.mjs'), '--outDir', '../../../dist-next/calc', '--logLevel', 'silent'],
    // cwd web/, like build-all.mjs and build-release-fixture.mjs: rolldown prints module paths relative to it into chunks
    { cwd: WEB, env: { ...process.env, W40K_VERSION_OVERRIDE: '9.9.9' }, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  const next = join(tmp, 'dist-next', 'calc');
  assert.ok(readFileSync(join(next, 'sw.js'), 'utf8').includes("const CACHE = 'w40k-calc-9.9.9';"));
  assert.ok(readFileSync(join(dist, 'calc', 'sw.js'), 'utf8').includes(`const CACHE = 'w40k-calc-${HEAD}';`), 'the normal build is untouched');
  const stable = (d) => assetsOf(d).filter(f => /^data-.*\.js$/.test(f)).sort();
  assert.deepEqual(stable(next), stable(join(dist, 'calc')));
  assert.deepEqual(checkDist({ dist: join(tmp, 'dist-next'), apps: ['calc'], appsRoot, version: '9.9.9', log: quiet }).problems, []);
  // and dist-next is NOT release HEAD: check-dist with the default version fails on it
  assert.ok(checkDist({ dist: join(tmp, 'dist-next'), apps: ['calc'], appsRoot, log: quiet }).problems.length > 0);
});

// ---- check-dist catches what it is there for (each on a fresh copy of the fixture build) -----------------
function broken(mutate) {
  const d = mkdtempSync(join(tmp, 'broken-'));
  cpSync(dist, d, { recursive: true });
  mutate(join(d, 'calc'), d);
  return checkDist({ dist: d, apps: ['calc'], appsRoot, log: quiet }).problems.join('\n');
}
const lazyChunk = (c) => assetsOf(c).find(f => /^lazy-.*\.js$/.test(f));
const appChunk = (c) => assetsOf(c).find(f => /^app-.*\.js$/.test(f));

test('check-dist: a chunk that is referenced but missing (A4 crawl)', () => {
  assert.match(broken((c) => unlinkSync(join(c, 'assets', lazyChunk(c)))), /does not exist/);
});

test('check-dist: a reference outside the app scope (A4)', () => {
  assert.match(broken((c) => appendFileSync(join(c, 'assets', appChunk(c)), '\nimport "/assets/builder-chunk.js";\n')), /outside the app's scope/);
});

test('check-dist: a new Worker(new URL(…)) target that is missing', () => {
  assert.match(broken((c) => unlinkSync(join(c, 'assets', assetsOf(c).find(f => f.startsWith('worker-'))))), /new URL.*does not exist|exactly one assets\/worker/);
});

test('check-dist: a file that is not in SHELL, and a SHELL entry that is not a file', () => {
  assert.match(broken((c) => writeFileSync(join(c, 'assets', 'stray-12345678.js'), '')), /not in SHELL: \.\/assets\/stray/);
  assert.match(broken((c) => unlinkSync(join(c, 'events', 'pack.json'))), /SHELL entries that are not files|public file .* is not in the build/);
});

test('check-dist: wrong version, other-app prefix, missing /api/ bypass', () => {
  assert.match(broken((c) => { const p = join(c, 'sw.js'); writeFileSync(p, readFileSync(p, 'utf8').replace(`w40k-calc-${HEAD}'`, "w40k-calc-0.0.1'")); }), /exactly one line const CACHE/);
  assert.match(broken((c) => appendFileSync(join(c, 'sw.js'), "\n// w40k-terrain-\n")), /another app's cache prefix/);
  assert.match(broken((c) => { const p = join(c, 'sw.js'); writeFileSync(p, readFileSync(p, 'utf8').replace("url.pathname.startsWith('/api/')", 'false')); }), /lost url\.pathname/);
});

test('check-dist: a public file changed by the build, a manifest that lost its scope, a wrong icon size', () => {
  assert.match(broken((c) => appendFileSync(join(c, 'events', 'pack.json'), ' ')), /differs from apps\/calc\/public/);
  assert.match(broken((c) => { const p = join(c, 'manifest.webmanifest'); const m = JSON.parse(readFileSync(p, 'utf8')); m.scope = '/'; writeFileSync(p, JSON.stringify(m)); }), /start_url\/scope/);
  assert.match(broken((c) => writeFileSync(join(c, 'icon-192.png'), PNG.sync.write(new PNG({ width: 64, height: 64 })))), /is 64x64, manifest says 192x192/);
});

test('check-dist: global rules (sw.js at /, legacy module URL, over 15 MiB, lost debug log, lost attribution)', () => {
  assert.match(broken((c, d) => writeFileSync(join(d, 'sw.js'), '')), /dist\/sw\.js exists/);
  assert.match(broken((c) => appendFileSync(join(c, 'assets', appChunk(c)), "\nconst u = '/js/vendor/three-calc.mjs';\n")), /legacy module URL \/js\/vendor\/three-calc\.mjs/);
  assert.match(broken((c) => writeFileSync(join(c, 'assets', 'huge-12345678.js'), Buffer.alloc(15 * 1024 * 1024 + 1, 32))), /limit 15 MiB/);
  assert.match(broken((c) => {
    for (const f of assetsOf(c).filter(n => n.endsWith('.js'))) { const p = join(c, 'assets', f); writeFileSync(p, readFileSync(p, 'utf8').replaceAll('[calc] ', '[x] ')); }
  }), /'\[calc\] ' debug-log string/);
  assert.match(broken((c) => { const p = join(c, 'assets', appChunk(c)); writeFileSync(p, readFileSync(p, 'utf8').replace('Powered by', 'Using')); }), /attribution/);
  assert.match(broken((c) => { const a = assetsOf(c).find(f => f.startsWith('worker-')); cpSync(join(c, 'assets', a), join(c, 'assets', 'worker-zzzzzzzz.js')); }), /exactly one assets\/worker/);
});

test('check-dist: an empty dist (no apps yet) passes; a missing app build fails', () => {
  const empty = mkdtempSync(join(tmp, 'empty-'));
  assert.deepEqual(checkDist({ dist: empty, apps: [], appsRoot, log: quiet }).problems, []);
  assert.match(checkDist({ dist: empty, apps: ['calc'], appsRoot, log: quiet }).problems.join('\n'), /index\.html missing/);
});

test('crawlApp follows HTML, static and dynamic imports, Vite preload deps, new URL and CSS', () => {
  const { reached, problems } = crawlApp({ appDir: join(dist, 'calc'), base: '/calc/' });
  assert.deepEqual(problems, []);
  for (const re of [/^\.\/index\.html$/, /^\.\/assets\/app-/, /^\.\/assets\/lazy-/, /^\.\/assets\/worker-/, /^\.\/assets\/data-terrain-11e-/, /\.css$/, /^\.\/manifest\.webmanifest$/, /^\.\/icon-192\.png$/]) {
    assert.ok([...reached].some(f => re.test(f)), `${re} reached (${[...reached].join(' ')})`);
  }
});

test('the kill switch build: PWA_KILLSWITCH=calc writes killswitch-sw.js at sw.js', async () => {
  const out = join(tmp, 'dist-kill', 'calc');
  process.env.PWA_KILLSWITCH = 'calc';
  try {
    await build({ configFile: join(appsRoot, 'calc', 'vite.config.mjs'), build: { outDir: out }, logLevel: 'silent' });
  } finally { delete process.env.PWA_KILLSWITCH; }
  const sw = readFileSync(join(out, 'sw.js'), 'utf8');
  assert.ok(sw.includes('w40k-killswitch') && sw.includes(`const REPLACES = 'w40k-calc-${HEAD}';`));
  assert.ok(sw.includes("k.startsWith('w40k-calc-')") && sw.includes('registration.unregister()') && sw.includes('.navigate('));
  assert.ok(!sw.includes('w40k-terrain-'));
  assert.deepEqual(checkDist({ dist: join(tmp, 'dist-kill'), apps: ['calc'], appsRoot, log: quiet }).problems, []);
});
