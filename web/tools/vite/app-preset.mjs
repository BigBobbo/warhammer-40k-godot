// Shared Vite config for the three apps (Phase 0, .llm/phase0-workspace-design.md §2.2, D1, D11, D13).
//
//   apps/terrain/vite.config.mjs: appConfig({ app:'terrain', base:'/terrain/', outSub:'terrain', sw:true, devPort:5175 })
//   apps/calc/vite.config.mjs:    appConfig({ app:'calc', base:'/calc/', outSub:'calc', sw:true, devPort:5174, inputs:{ index:'index.html' } })
//   apps/builder/vite.config.mjs: appConfig({ app:'builder', base:'/', outSub:'', sw:false, devPort:5173 })
//
// Vite root is apps/<app>/src (the moved files keep their relative imports byte for byte); publicDir is
// apps/<app>/public (manifest, icons and other files served verbatim, unhashed). Output: web/dist/<outSub>.
//
// Build transforms are off for the first release of each app (D13): target esnext, no minify, no modulepreload
// polyfill, ES worker. Code runs as written and the [calc]/[builder] debug logs keep their names.
// strictExecutionOrder is off (Phase 0 S7; the design's §2.2 fallback "if strictExecutionOrder misbehaves, drop it and
// rely on the log-order assertion"): with it every module is wrapped in a lazy init function, the 11 MB 40kdc data
// module included, and the calc's cold first load was 15-17% slower than the unbundled release on the same machine
// (interleaved runs, median of 20 each; 0.85x without it). Rolldown's default order already runs module side effects
// in import order, and the boot log is the legacy one line for line without it (with it, two async lines swapped).
// The order the calc depends on (store.js, then the calc's data refresh in adapter.mjs) is asserted by
// web/apps/calc/e2e/e2e-calc.mjs: the [calc] boot-log order and one builder store with the calc's points (Termagants 55).
// The big data modules and three each get a chunk of their own with a stable name (codeSplitting.groups), so a
// code-only release does not change their file names (D11; check-dist's stability check).
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { versionPlugin } from './version-plugin.mjs';
import { swPlugin } from './sw-plugin.mjs';
import { appById } from './apps.mjs';

export const REPO = fileURLToPath(new URL('../../../', import.meta.url));
export const DATA = /(40kdc-data|codex-11e-datasheets|sm-codex-11e-data|orks-codex-11e-data|custodes-codex-11e-data|abilities-11e|stratagems-11e|terrain-11e|mfm-points-data|errata-data|primary-cards-data)\.mjs$/;
export const THREE = /three-calc[\\/]index\.mjs$|three-calc\.mjs$/;

// (Phase 0 S10) The 40kdc bundle loads its RAW_DATA from JSON chunks through #40kdc-raw (load-raw.browser.mjs, a
// top-level await). This group pins the loader into the bundle's own chunk. Rolldown 1.5.1 puts it there anyway (a
// build without the group gives the same chunk hash), but if a later version moved it into the entry chunk, the data
// chunk would import back from a chunk that imports it: a chunk cycle across a top-level await.
export const RAW40KDC = /[\\/]40kdc[\\/]load-raw\.browser\.mjs$/;

/** The rolldown codeSplitting groups: one chunk per big data module (the 40kdc one with its JSON loader), one for three. */
export const chunkGroups = () => [
  { name: (id) => 'data-' + id.match(DATA)[1], debugName: 'data', test: DATA, priority: 30 },
  { name: 'data-40kdc-data', debugName: 'data', test: RAW40KDC, priority: 30 },
  { name: 'three', debugName: 'three', test: THREE, priority: 20 },
];

export function appConfig({ app, base, outSub, sw, devPort, inputs, appDir }) {
  // swLazy (apps.mjs) names chunks of the real app's sources: a build of another appDir (a test fixture) has none
  const lazy = appDir === undefined ? (appById(app)?.swLazy ?? []) : [];
  appDir ??= `${REPO}web/apps/${app}`;
  const root = `${appDir}/src`;
  // The default output directory. A build may override it (vite build --outDir, or build-all.mjs's dist.tmp/):
  // everything after this point reads the resolved value (A2), never this one.
  const outDir = `${REPO}web/dist${outSub ? '/' + outSub : ''}`;
  return {
    root, base, publicDir: `${appDir}/public`, appType: 'mpa',
    plugins: [versionPlugin(), ...(sw ? [swPlugin({ app, lazy, killswitch: process.env.PWA_KILLSWITCH === app })] : [])],
    worker: { format: 'es' },                     // the 12 new Worker(new URL('./worker.mjs', …)) sites → 1 ES worker chunk
    build: {
      outDir, emptyOutDir: !!outSub,              // builder (outSub '') must not wipe dist/calc, dist/terrain
      target: 'esnext', cssTarget: 'esnext', minify: false, cssMinify: false,
      modulePreload: { polyfill: false }, sourcemap: 'hidden', chunkSizeWarningLimit: 16384,
      rolldownOptions: {                          // Vite 8.4.5 / rolldown 1.5.1 option names (checked in the installed typings;
        input: inputs && Object.fromEntries(Object.entries(inputs).map(([k, v]) => [k, resolve(root, v)])),
        output: {                                 //   manualChunks/advancedChunks are deprecated aliases there)
          strictExecutionOrder: false,            // see the header: off for load time; order asserted by the calc e2e
          codeSplitting: { groups: chunkGroups() },
        },
      },
    },
    server: { port: devPort, strictPort: true, fs: { allow: [REPO] }, proxy: { '/api': 'http://127.0.0.1:9080' } },
  };
}
