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
// strictExecutionOrder keeps module side effects (store.js → adapter.mjs) in source order across chunks.
// The big data modules and three each get a chunk of their own with a stable name (codeSplitting.groups), so a
// code-only release does not change their file names (D11; check-dist's stability check).
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { versionPlugin } from './version-plugin.mjs';
import { swPlugin } from './sw-plugin.mjs';

export const REPO = fileURLToPath(new URL('../../../', import.meta.url));
export const DATA = /(40kdc-data|codex-11e-datasheets|sm-codex-11e-data|orks-codex-11e-data|custodes-codex-11e-data|abilities-11e|stratagems-11e|terrain-11e|mfm-points-data|errata-data|primary-cards-data)\.mjs$/;
export const THREE = /three-calc[\\/]index\.mjs$|three-calc\.mjs$/;

/** The rolldown codeSplitting groups: one chunk per big data module, one for three. */
export const chunkGroups = () => [
  { name: (id) => 'data-' + id.match(DATA)[1], debugName: 'data', test: DATA, priority: 30 },
  { name: 'three', debugName: 'three', test: THREE, priority: 20 },
];

export function appConfig({ app, base, outSub, sw, devPort, inputs, appDir }) {
  appDir ??= `${REPO}web/apps/${app}`;
  const root = `${appDir}/src`;
  // The default output directory. A build may override it (vite build --outDir, or build-all.mjs's dist.tmp/):
  // everything after this point reads the resolved value (A2), never this one.
  const outDir = `${REPO}web/dist${outSub ? '/' + outSub : ''}`;
  return {
    root, base, publicDir: `${appDir}/public`, appType: 'mpa',
    plugins: [versionPlugin(), ...(sw ? [swPlugin({ app, killswitch: process.env.PWA_KILLSWITCH === app })] : [])],
    worker: { format: 'es' },                     // the 12 new Worker(new URL('./worker.mjs', …)) sites → 1 ES worker chunk
    build: {
      outDir, emptyOutDir: !!outSub,              // builder (outSub '') must not wipe dist/calc, dist/terrain
      target: 'esnext', cssTarget: 'esnext', minify: false, cssMinify: false,
      modulePreload: { polyfill: false }, sourcemap: 'hidden', chunkSizeWarningLimit: 16384,
      rolldownOptions: {                          // Vite 8.4.5 / rolldown 1.5.1 option names (checked in the installed typings;
        input: inputs && Object.fromEntries(Object.entries(inputs).map(([k, v]) => [k, resolve(root, v)])),
        output: {                                 //   manualChunks/advancedChunks are deprecated aliases there)
          strictExecutionOrder: true,             // store.js → adapter.mjs side effects run in source order across chunks
          codeSplitting: { groups: chunkGroups() },
        },
      },
    },
    server: { port: devPort, strictPort: true, fs: { allow: [REPO] }, proxy: { '/api': 'http://127.0.0.1:9080' } },
  };
}
