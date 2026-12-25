// Combat Calc (/calc/): what the source promises the build (Phase 0 S7, .llm/phase0-workspace-design.md §4.4).
// The source-level half of the old calc-version.test.mjs; the built half (the service worker's cache name and SHELL,
// every file the page loads - modules, the worker, lazy chunks - being in it and on disk, the public files byte for
// byte, the version literal in the bundle) is web/tools/check-dist.mjs, which `npm run build` runs on every build.
//
// Here: the version is the changelog head through @w40k/version (one source; the hand-kept pin and sw.js are gone);
// the manifest keeps its fields (share_target included) and the icons their sizes; index.html links them and boots
// app.js; the shared modules, the builder's core and the 3D library come through @w40k/* packages, never through
// another app's files or URLs; the service worker is generated, not in the source; and the page takes a new version
// over (a new service worker, or a module of its version gone: vite:preloadError).
// Run: cd web && node --test apps/calc/tests/dist-contract.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { REPO_ROOT } from '../../../tools/e2e/harness.mjs';

const src = new URL('../src/', import.meta.url);
const pub = new URL('../public/', import.meta.url);
const read = (u) => readFileSync(u, 'utf8');
const { CALC_VERSION } = await import(new URL('version.mjs', src).href);
const { APP_VERSION } = await import('@w40k/version');
const history = JSON.parse(readFileSync(join(REPO_ROOT, '40k', 'data', 'version_history.json'), 'utf8'));

test('app version = the newest changelog entry, through @w40k/version (no hand-kept pin)', () => {
  assert.match(CALC_VERSION, /^\d+\.\d+\.\d+$/);
  assert.equal(CALC_VERSION, history.releases[0].version, 'the header shows the newest release of 40k/data/version_history.json');
  assert.equal(CALC_VERSION, APP_VERSION);
  assert.match(read(new URL('version.mjs', src)), /^export \{ APP_VERSION as CALC_VERSION \} from '@w40k\/version';$/m, 'version.mjs re-exports @w40k/version');
  assert.ok(!/['"]\d+\.\d+\.\d+['"]/.test(read(new URL('version.mjs', src))), 'no version literal in version.mjs');
});

test('the manifest keeps its name, scope, share target and icons; the icons are PNGs of the sizes it says', () => {
  const manifest = JSON.parse(read(new URL('manifest.webmanifest', pub)));
  assert.equal(manifest.name, '40K Combat Calc');
  assert.equal(manifest.short_name, 'Combat Calc');
  assert.equal(manifest.start_url, './');
  assert.equal(manifest.scope, './');
  assert.deepEqual(manifest.share_target, { action: './', method: 'GET', params: { title: 'share_title', text: 'share_text', url: 'share_url' } },
    'lists and plans shared from other apps (the Claude app\'s Share) still open the calc');
  assert.ok(manifest.icons.length >= 2);
  for (const icon of manifest.icons) {
    const png = readFileSync(new URL(icon.src, pub));
    assert.equal(png.subarray(1, 4).toString('latin1'), 'PNG', `${icon.src} is a PNG`);
    assert.equal(`${png.readUInt32BE(16)}x${png.readUInt32BE(20)}`, icon.sizes, `${icon.src} is ${icon.sizes}`);
  }
});

test('index.html links the manifest, the icon and the stylesheet relatively and boots app.js', () => {
  const html = read(new URL('index.html', src));
  for (const href of ['./manifest.webmanifest', './icon-192.png', './calc.css']) assert.ok(html.includes(`href="${href}"`), `index.html links ${href}`);
  assert.ok(html.includes("import('./app.js')"), 'the boot script imports ./app.js');
  assert.ok(html.includes('Failed to load the calculator: '), 'a failed start is still said on the page');
  assert.ok(html.includes('Loading dataset…'), 'the boot message stays until app.js has loaded');
  for (const m of html.matchAll(/(?:href|src)="\.\/([^"]+)"/g)) {
    assert.ok(existsSync(new URL(m[1], src)) || existsSync(new URL(m[1], pub)), `index.html uses ./${m[1]}, which is in neither src/ nor public/`);
  }
});

test('shared modules, the builder\'s core and the 3D library come through @w40k/* packages, never another app\'s files or URLs', () => {
  const files = readdirSync(src).filter(f => /\.m?js$/.test(f)).concat(readdirSync(new URL('data/', src)).map(f => `data/${f}`));
  assert.ok(files.length >= 50, files.join(' '));
  for (const f of files) {
    const text = read(new URL(f, src));
    const specs = [...text.matchAll(/^\s*(?:import|export)\s[^'";]*?\sfrom\s*'([^']+)'/gm), ...text.matchAll(/\bimport\(\s*'([^']+)'\s*\)/g)].map(m => m[1]);
    for (const s of specs) {
      assert.ok(s.startsWith('./') || s.startsWith('@w40k/'), `${f} imports ${s}: only ./ (this app) or @w40k/* packages`);
      assert.ok(!s.startsWith('./') || existsSync(new URL(s, new URL(f, src))), `${f} imports ${s}, which does not exist`);
    }
  }
  const adapter = read(new URL('adapter.mjs', src));
  for (const m of ['store', 'importers', 'data-patches', 'dckit', 'gameformat']) assert.match(adapter, new RegExp(`from '@w40k/builder-core/${m}';`), `adapter.mjs: @w40k/builder-core/${m}`);
  assert.match(read(new URL('app.js', src)), /from '@w40k\/builder-core\/api';/);
  for (const f of ['view3d.mjs', 'arview.mjs']) assert.match(read(new URL(f, src)), /\} from '@w40k\/three-calc';/, `${f} draws with @w40k/three-calc (bundled, so offline too)`);
  assert.match(read(new URL('boardview.mjs', src)), /import\('\.\/arview\.mjs'\)/, 'AR stays a lazy chunk, loaded when AR is tapped');
  assert.match(read(new URL('boardview.mjs', src)), /import\('\.\/view3d\.mjs'\)/, 'the 3D board stays a lazy chunk');
  // the 12 worker sites, one worker module (one ES worker chunk in the build: check-dist); plus (one board S6) the
  // what-if's play-out worker, started only by the lazy 🔮 Simulate chunk (whatiftab.mjs): one site, nowhere else
  const sites = files.flatMap(f => [...read(new URL(f, src)).matchAll(/new Worker\(new URL\('([^']+)', import\.meta\.url\), \{ type: 'module' \}\)/g)].map(m => ({ f, w: m[1] })));
  const workers = sites.filter(x => x.w === './worker.mjs'), others = sites.filter(x => x.w !== './worker.mjs');
  assert.ok(workers.length >= 12, sites.map(x => `${x.f}:${x.w}`).join(' '));
  assert.deepEqual(others.map(x => `${x.f}:${x.w}`), ['whatiftab.mjs:./sim.worker.mjs'], 'the only other worker: the what-if\'s sim worker, from its lazy chunk');
  assert.match(read(new URL('boardview.mjs', src)), /import\('\.\/whatiftab\.mjs'\)/, 'the what-if (engine, AI, sim) stays a lazy chunk, loaded when 🔮 Simulate is tapped');
  assert.match(read(new URL('boardview.mjs', src)), /import\('\.\/livegame\.mjs'\)/, 'the live game stays a lazy chunk');
  assert.match(read(new URL('boardview.mjs', src)), /import\('\.\/boardui\.mjs'\)/, 'the Board on BoardUI (one board P1, ?board=ui) stays a lazy chunk');
  assert.doesNotMatch(read(new URL('boardview.mjs', src)), /^import .*['"]\.\/boardui\.mjs['"]/m, 'boardview.mjs never imports boardui.mjs up front');
});

test('the service worker is generated by the build, not kept in the source', () => {
  assert.ok(!existsSync(new URL('sw.js', src)), 'src/sw.js: the build writes dist/calc/sw.js (web/tools/vite/sw-plugin.mjs)');
  assert.ok(!existsSync(new URL('sw.js', pub)), 'public/sw.js would be copied over the generated one');
});

test('the page registers ./sw.js and takes a new version over (a new worker, or a module of its version gone)', () => {
  const app = read(new URL('app.js', src));
  assert.ok(app.includes("navigator.serviceWorker.register('./sw.js', { updateViaCache: 'none' })"));
  assert.match(app, /addEventListener\('controllerchange', \(\) => \{\s*if \(!hadController\) return;\s*newVersion\(/);
  assert.match(app, /addEventListener\('vite:preloadError', \(ev\) => \{\s*ev\.preventDefault\(\);[\s\S]{0,200}newVersion\(/);
  assert.ok(app.includes('A new version of the app is ready.'));
  // a lazily loaded module that is gone resolves to undefined: the callers stop quietly instead of throwing
  const board = read(new URL('boardview.mjs', src));
  assert.match(board, /import\('\.\/arview\.mjs'\)\.then\(async \(A\) => \{[\s\S]{0,200}if \(!A\) \{/);
  assert.match(board, /import\('\.\/view3d\.mjs'\)\.then\(\(V\) => \{[\s\S]{0,200}if \(!V\) \{/);
});
