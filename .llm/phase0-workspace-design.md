# Phase 0: workspace restructure, final implementation plan

Status: design, approved by nobody yet. Written 2026-12-21 at HEAD `6f5cdbf` by the judge of three designs (minimal, clean-target, safety-first) against five area maps (terrain, builder, calc, server, data).
Scope: `.llm/web-migration-plan.md` §4 Phase 0 items 1–5. The spikes (item 6) are run by other workers and are not covered here. Do not edit `web/packages/engine` or `web/spikes/pixi-board`.

---

## 0. Decisions and scores

### 0.1 Scores (1–10; for effort, 10 = cheapest)

| Design | Correctness (would it work, per the maps) | Safety (green at each step, offline and deploy unbroken) | Fit with the long-term plan | Effort | Sum |
|---|---|---|---|---|---|
| **Minimal** (in-repo SW generator, tests stay in `server/tests`, `node --test`, CI copies dist into `server/`) | **8**: the only design whose SW path was run. Its scratch terrain build passed the unchanged `e2e-terrain.mjs`, 117/117, offline and takeover included (verified: `/tmp/claude-0/s/284780879182/scratchpad/vt/e2e-terrain.log`). | 7: version bump on each move and the 404 rule are right. But the upgrade check is a one-off by hand, there is no post-deploy smoke or test-count guard, and the deploy gate is only a required check. | 5: no vite-plugin-pwa, no Vitest, tests left in `server/`, no `model`/`ui-kit`, ad-hoc `roster` package. | 7 (7–9 sessions) | 27 |
| **Clean target** (full §2.1 layout, Vitest now, `model` package, `engine.mjs` renamed, Workbox) | 6: several unproven pieces land at once: the Vitest transform cost on the 11.4 MB module, a three-server dev middleware, the rename, and packages pointing into apps in S4a. | 6: big steps, each changing many variables. Its ledger and shot-diff tools are good. | **9** | 4 (7.5 claimed, more in practice) | 25 |
| **Safety first** (CI and characterisation tests first, `STATIC_DIRS`, consumer-before-provider order, multi-stage Docker, count guard, upgrade test, kill switch) | 7: sound order and server design. Its vite-plugin-pwa path is unproven, and one claim is wrong: `parser.test.cjs` cannot `require()` a `.js` under `"type":"module"`, see §5.4. | **9** | 7 | 5 (8–10 sessions) | **28** |

**Winner: safety first.** Its skeleton is kept: order, characterisation tests, `STATIC_DIRS`, Docker, CI gating, test-count guard, legacy upgrade test, kill switch.

Grafted from minimal:
- the **in-repo service-worker generator**, which is proven and keeps today's SW semantics byte for byte;
- the version taken from a **JSON import of the changelog**, stubbed in bundles;
- the pitfalls found in its trial: the CACHE literal on one line, single-quoted SHELL entries, manifest and icons in `public/`;
- the two-phase release e2e;
- the "first deploy of a moved app bumps the version" rule.

Grafted from clean target:
- the `vite:preloadError` handler;
- the `check-dist` content assertions: debug-log strings, the 40kdc attribution, byte-identical static files;
- the worker-chunk count;
- the legacy-cache regex;
- the closure rule for where tests go.

### 0.2 Decisions

| # | Decision | Reason |
|---|---|---|
| D1 | **One Vite build per app** (builder `base:'/'`, calc `'/calc/'`, terrain `'/terrain/'`), all into one `web/dist/`, driven by `tools/build-all.mjs`. Not one multi-input build. | One SW per scope (`/calc/`, `/terrain/`, none at `/`). Each app's chunks stay inside its own scope. Builder and calc keep separate module instances of `store.js` (pinned by `calc-data.test`: 60 pts in the builder, 55 in the calc). Apps move one at a time. Cost: shared code is built per app, so the builder and calc each have their own copy of the 40kdc chunk at different URLs. |
| D2 | **Move order: terrain → calc → builder** (the plan says terrain → builder → calc). | Each consumer moves before its provider (terrain uses calc files, calc uses builder files). Once a consumer is bundled it no longer fetches the provider's raw URLs, so the provider can move safely. `server/public` is deleted with the last move. |
| D3 | **Facade packages during the move.** Final package specifiers from the first move. Until the provider moves, the package file is `export * from '<repo>/server/public/…'`, and `git mv` overwrites it later. | Importers never change twice. Checked: none of the facaded modules has a `default` export (`grep "export default"` over calc/*.mjs, js/lib/*.mjs, js/builder/*.js and three-calc.mjs finds nothing). |
| D4 | **Service worker: an in-repo Vite plugin fills a shared template** (`CACHE` literal plus a generated `SHELL`). **Not vite-plugin-pwa/Workbox in Phase 0.** | It keeps today's install, activate and fetch logic, cache prefix `w40k-<app>-<semver>`, `skipWaiting`/`clients.claim`, runtime caching and `ignoreSearch`. Installed PWAs take over cleanly; this is proven by the unchanged terrain e2e in minimal's trial. Workbox would rename caches, change runtime caching and add a Vite-8-compat risk, while the plan's reason for it ("replaces the hand-kept lists and the version pins") is fully met. It can be swapped later at the same URL. **Deviation: Q1.** |
| D5 | **Version: one source, `40k/data/version_history.json` `releases[0].version`**, read by `@w40k/version` through a JSON import. A Vite plugin stubs the 788 KB JSON to `{releases:[{version}]}` in bundles. `W40K_VERSION_OVERRIDE` exists only for the release e2e. | It works unchanged in Node tests and in Vite (both tested by minimal). Four hand pins go away; a release edits only the changelog. |
| D6 | **Tests move with their app into `web/apps/<app>/{tests,e2e}/`, still on `node --test` (globs, `--test-shard`).** Vitest conversion is an optional gated tail step (S11). | One variable per commit. `@w40k/engine` already uses `node --test`. Moving into `web/` lets tests resolve `@w40k/*` through workspace symlinks; from `server/tests` they could not. **Deviation: Q1.** |
| D7 | **E2E scripts stay hand-written Playwright scripts**, run by `web/tools/run-e2e.mjs` with fixed distinct ports. `@playwright/test` comes in Phase 7. | Zero rewrite risk for 25 scripts and 12k lines. |
| D8 | **Compatibility stubs keep old entry paths working**: `server/package.json` script names forward to `web/`, and the 4 builder e2e paths named by Godot scenarios become 2-line stubs. | No edit under `40k/` in Phase 0, so the Godot gate is not triggered. CLAUDE.md commands keep working. |
| D9 | **Relay serves an ordered `STATIC_DIRS` list.** Missing asset-like URLs return 404. HEAD is supported. Hashed `/assets/` files are immutable. | The SPA fallback (HTML with 200 for any miss) would turn a missing hashed chunk into a MIME error and let an SW cache HTML under `.js`. |
| D10 | **Docker builds from the repo root, multi-stage** (`node:22-alpine` web stage; runtime still `node:20-alpine`, then bumped to 22 in its own step). Root `.dockerignore` is an allow-list. Deploy is gated on CI, with a post-deploy smoke and an automatic image rollback. | This matches plan item 4 ("Dockerfile builds `web/` first"). Today's context (`server/`, 179 MB) cannot see `web/`. Node 20 has been EOL since 2026-04. |
| D11 | **Data: stable, separately hashed data chunks from the first move** (`output.codeSplitting.groups`, no source change), plus SW reuse of unchanged hashed chunks (S9). The 40kdc JSON split (5a, S10) is optional and parity-gated. **Per-faction on-demand loading (5b) moves to Phase 1/2.** | A release stops re-downloading about 18 MB raw (about 2.6 MB gzip). 5b changes APIs and apply-once caches (`ERRATA_DONE`, `PRINTED_DONE`, `MFM_DONE`, `PHASE_MAP`, `conv`, `ds`) and MFM fallback pricing. **Deviation: Q1.** |
| D12 | **Packages created in Phase 0: only what removes cross-app imports**: `data`, `geometry`, `builder-core`, `three-calc`, `version`, plus `engine` (existing). No `model`, `ui-kit`, `ai`, `sim` yet. calc `engine.mjs` keeps its name. Generators stay in `server/tools` with new output paths. | Smallest change that meets the exit criterion. `model` extraction belongs with Phase 1/2, when `engine` exists to reconcile with. |
| D13 | **Build transforms off for the first release of each app**: `target:'esnext'`, `minify:false`, `cssMinify:false`, `modulePreload.polyfill:false`, `worker.format:'es'`, `strictExecutionOrder:false` (was `true`; turned off in S7 by the §2.2 fallback, because it wrapped every module, the 11 MB 40kdc data one included, in a lazy init and made the calc's cold first load 1.15x legacy). | Code runs as written. `[calc]`/`[builder]` debug logs and names are kept (CLAUDE.md: never drop logs). Side-effect order of store → adapter is kept across chunks by Rolldown's normal ES order, asserted by the calc e2e's `[calc]` boot-log order check and the termagant-55 single-store check. Minify is turned on later in its own commit. |
| D14 | **TypeScript `allowJs`, `checkJs:false`, includes only `.ts` and configs.** ESLint flat config for `.ts`/`tools/**` only, excluding `packages/engine` unless its owners opt in. A regex boundary checker (`tools/check-boundaries.mjs`) enforces the import rules. | tsc never parses the 11 MB vendor file. Plan item 1 (TS + ESLint) is met without linting legacy JS. |

---

## 1. Target layout (end of Phase 0)

```
web/
  package.json            workspaces: packages/*, apps/*, spikes/*   (scripts §2.1)
  package-lock.json
  tsconfig.base.json  tsconfig.json  eslint.config.js
  .gitignore              dist/ dist-next/ test-results/ .build/
  tools/
    vite/app-preset.mjs   shared config factory (§2.2)
    vite/version-plugin.mjs  vite/sw-plugin.mjs  vite/sw-template.js  vite/killswitch-sw.js
    build-all.mjs         rm -rf dist; build builder → calc → terrain (only apps that exist); then check-dist
    check-dist.mjs        post-build assertions (§4.4); also writes .build/precache-<app>.json
    check-boundaries.mjs  import-boundary rules (§2.5)
    run-e2e.mjs           glob apps/*/e2e/*.mjs; fixed ports; concurrency = cores-1; summary
    test-count-guard.mjs  + test-baseline.json (counts may only go up)
    url-inventory.mjs     every URL a page requests: status + MIME, old vs new
    parity-shots.mjs      pixel diff of key screens, legacy ref vs new dist
    e2e/harness.mjs       REPO_ROOT, RELAY_JS, DIST, CHROMIUM, startRelay(), shotDir(), ensureBuilt()
    e2e/upgrade/{terrain,calc}-upgrade.mjs   legacy SW (from LEGACY_REF) → generated SW
    e2e/killswitch.mjs
    legacy-ref.txt        the commit SHA of the last unbundled release (set in S0)
  apps/
    terrain/ package.json vite.config.mjs tsconfig.json
             src/{index.html, app.mjs, layout.mjs, mapview.mjs, arguide.mjs, arscene.mjs, armap.mjs, version.mjs, terrain.css}
             public/{manifest.webmanifest, icon-192.png, icon-512.png}
             tests/*.test.mjs (6 + dist-contract)   e2e/e2e-terrain.mjs
    calc/    package.json vite.config.mjs
             src/{index.html, app.js, every calc *.mjs (flat, as today), worker.mjs, version.mjs, calc.css}
             src/data/{abilities-11e, stratagems-11e, mfm-points-data, errata-data, primary-cards-data, wahapedia-data}.mjs
             public/{manifest.webmanifest, icon-*.png, ar-test.html, events/everwinter-2026.json}
             tests/ (60 calc-*.test.mjs)   e2e/ (18 e2e-calc*.mjs incl. default-list + parallel runner)
             tools/{save-to-calc.mjs, arena/, audit-weapon-choice.mjs, helpers/choice-audit.mjs}
             fixtures/ (list .txt files, real-11e-score-stats.json)
    builder/ package.json vite.config.mjs
             src/{index.html (unchanged), js/builder/{main,dialogs,ui}.js, css/style.css}
             public/js/parser.js (classic, verbatim)   public/js/vendor/three-LICENSE.txt (URL kept)
             tests/ (6 builder .test.mjs + parser.test.mjs)   e2e/ (6 scripts)   fixtures/
  packages/
    engine/        (other workers; untouched)
    version/       @w40k/version: index.mjs (JSON import), index.d.ts
    data/          @w40k/data, subpath exports only (no barrel):
                   ./40kdc → src/40kdc/40kdc-data.mjs        ./canon → src/canon.mjs
                   ./codex/* → src/codex/*.mjs (datasheets, sm, orks, custodes)
                   ./terrain-11e → src/terrain-11e.mjs       ./rulesnote → src/rulesnote.mjs
    geometry/      @w40k/geometry: ./board, ./armath  (board still re-exports terrain data; split in Phase 1)
    builder-core/  @w40k/builder-core: ./store ./importers ./api ./gameformat ./dckit ./data-patches
                   ./detachment-rules ./enhancement-rules
    three-calc/    @w40k/three-calc: index.mjs (vendored r187 subset), LICENSE.txt, build.mjs (was server/tools/build-three-calc.mjs)
  spikes/          (other workers)
  dist/            build output (gitignored): index.html, assets/, js/parser.js, js/vendor/three-LICENSE.txt, calc/…, terrain/…
server/
  relay-server.js (STATIC_DIRS etc.)  calc-advise.js  package.json  Dockerfile  fly.toml  README.md
  tests/  static.test.mjs  calc-advise.test.mjs  calc-advisepayload.test.mjs  smoke.sh
          e2e-{orks-codex,custodes-codex,multi-detachment,codex-datasheets}.mjs   ← 2-line stubs for Godot scenarios
  tools/  generators (OUT paths now point into web/), tools/data, wahapedia_csv   (move to web/tools in Phase 7)
.dockerignore   (repo root, allow-list)
.github/workflows/web-ci.yml (new), deploy-server.yml (changed), scenarios.yml (changed in S8)
```

Notes:
- **Vite `root` is `apps/<app>/src/`** with `publicDir: '../public'`. The move is a pure `git mv` into `src/`. `index.html` and all intra-app relative imports stay byte-identical. The builder's absolute `import('/js/builder/main.js')` and `/css/style.css` still resolve, because those paths exist under its root.
- Calc data modules go to `apps/calc/src/data/` (calc-only today) rather than `@w40k/data/calc/*`. Only terrain-11e and rulesnote cross apps. The internal imports change from `./abilities-11e.mjs` to `./data/abilities-11e.mjs` (about 15 sites; grep at implementation time).
- Deleted by the end: both `sw.js` (replaced by generated ones), both `version.mjs` pins (replaced by re-exports), `server/public/` entirely, `js/parser.test.js` (no longer served), the dead `server/tools/build-datasheet-db.js`, and `calc-version.test.mjs`/`terrain-version.test.mjs` (replaced by check-dist plus the dist-contract tests).

---

## 2. Tooling and config

### 2.1 `web/package.json` (end state)

```json
{
  "name": "w40k-web", "private": true, "type": "module",
  "workspaces": ["packages/*", "apps/*", "spikes/*"],
  "engines": { "node": ">=22.18" },
  "scripts": {
    "build": "node tools/build-all.mjs",
    "build:release-fixture": "W40K_VERSION_OVERRIDE=9.9.9 vite build -c apps/calc/vite.config.mjs --outDir ../../../dist-next/calc",
    "dev:builder": "vite -c apps/builder/vite.config.mjs",
    "dev:calc": "vite -c apps/calc/vite.config.mjs",
    "dev:terrain": "vite -c apps/terrain/vite.config.mjs",
    "typecheck": "tsc -b",
    "lint": "eslint . && node tools/check-boundaries.mjs",
    "test": "npm test --workspaces --if-present",
    "test:builder": "node --test \"apps/builder/tests/**/*.test.mjs\"",
    "test:calc": "node --test \"apps/calc/tests/**/*.test.mjs\"",
    "test:terrain": "node --test \"apps/terrain/tests/**/*.test.mjs\"",
    "test:unit": "node --test \"apps/*/tests/**/*.test.mjs\"",
    "test:e2e": "node tools/e2e/ensure-built.mjs && node tools/run-e2e.mjs",
    "test:e2e:terrain": "node tools/e2e/ensure-built.mjs && node apps/terrain/e2e/e2e-terrain.mjs",
    "test:e2e:calc": "node tools/e2e/ensure-built.mjs && node apps/calc/e2e/e2e-calc.mjs",
    "test:e2e:calc:fast": "node tools/e2e/ensure-built.mjs && node apps/calc/e2e/e2e-calc-parallel.mjs"
  },
  "devDependencies": { "vite": "8.4.5", "typescript": "~5.9", "eslint": "^9", "typescript-eslint": "^8", "playwright": "1.61.1", "pngjs": "^7", "pixelmatch": "^6" }
}
```

- Each app also gets a `package.json` (`@w40k/app-<id>`, `private`, `type: module`) whose `test` script is that app's glob, so the root `npm test` reaches it.
- Keep **one Playwright version, 1.61.1, exact**. `server/` drops its `playwright` devDependency in S8.
- **Coordinate the lockfile** with the engine and pixi workers: rebase onto their `web/package.json`/lockfile edits before S5.
- Set `PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1` in Docker.

### 2.2 `web/tools/vite/app-preset.mjs`

```js
import { fileURLToPath } from 'node:url';
import { versionPlugin } from './version-plugin.mjs';
import { swPlugin } from './sw-plugin.mjs';
const REPO = fileURLToPath(new URL('../../../', import.meta.url));
const DATA = /(40kdc-data|codex-11e-datasheets|sm-codex-11e-data|orks-codex-11e-data|custodes-codex-11e-data|abilities-11e|stratagems-11e|terrain-11e|mfm-points-data|errata-data|primary-cards-data)\.mjs$/;

export function appConfig({ app, base, outSub, sw, devPort, inputs }) {
  const appDir = `${REPO}web/apps/${app}`;
  const outDir = `${REPO}web/dist${outSub ? '/' + outSub : ''}`;
  return {
    root: `${appDir}/src`, base, publicDir: `${appDir}/public`, appType: 'mpa',
    plugins: [versionPlugin(), ...(sw ? [swPlugin({ app, outDir, killswitch: process.env.PWA_KILLSWITCH === app })] : [])],
    worker: { format: 'es' },                     // the 12 new Worker(new URL('./worker.mjs', …)) sites → 1 ES worker chunk
    build: {
      outDir, emptyOutDir: !!outSub,              // builder (outSub '') must not wipe dist/calc, dist/terrain
      target: 'esnext', cssTarget: 'esnext', minify: false, cssMinify: false,
      modulePreload: { polyfill: false }, sourcemap: 'hidden', chunkSizeWarningLimit: 16384,
      rolldownOptions: {                          // Vite 8.4.5 / rolldown 1.5.1 option names (checked in the installed typings;
        input: inputs,                            //   manualChunks/advancedChunks are deprecated aliases there)
        output: {
          strictExecutionOrder: true,             // store.js → adapter.mjs side effects run in source order across chunks
          codeSplitting: { groups: [
            { name: (id) => 'data-' + id.match(DATA)[1], test: DATA, priority: 30 },
            { name: 'three', test: /three-calc[\\/]index\.mjs$|three-calc\.mjs$/, priority: 20 },
          ] },
        },
      },
    },
    server: { port: devPort, fs: { allow: [REPO] }, proxy: { '/api': 'http://127.0.0.1:9080' } },
  };
}
```

- **(Amended, A2)** `swPlugin` and `check-dist` must take the output directory from the resolved config (`configResolved(c) → c.build.outDir`). They must not use the `outDir` captured in `appConfig`. `build:release-fixture` passes `--outDir …/dist-next/calc` on the CLI. With the captured value, the 9.9.9 build would write its `sw.js` into the real `web/dist/calc` and list the wrong files.
- Per-app configs:
  - `apps/terrain/vite.config.mjs`: `appConfig({ app:'terrain', base:'/terrain/', outSub:'terrain', sw:true, devPort:5175 })`.
  - `apps/calc/vite.config.mjs`: `appConfig({ app:'calc', base:'/calc/', outSub:'calc', sw:true, devPort:5174, inputs:{ index: 'index.html' } })`. `ar-test.html` stays a verbatim public file; it has no imports.
  - `apps/builder/vite.config.mjs`: `appConfig({ app:'builder', base:'/', outSub:'', sw:false, devPort:5173 })`.
- **Verify in S5, before relying on them:**
  - `strictExecutionOrder` placement (`output` vs `experimental`) and its effect: the `[calc]` boot-log order in the e2e console must equal the baseline.
  - `codeSplitting.groups` naming.
  - That `index.html`'s relative `./manifest.webmanifest`/icon links stay unhashed when the files live in `publicDir` (minimal's trial: yes for terrain).
  - If `strictExecutionOrder` misbehaves, drop it and rely on the log-order assertion. Groups hold only side-effect-isolated data modules.

### 2.3 `@w40k/version` and `version-plugin.mjs`

```js
// web/packages/version/index.mjs: works in Node (tests, generators) and in Vite
import history from '../../../40k/data/version_history.json' with { type: 'json' };
export const APP_VERSION = history.releases[0].version;

// web/tools/vite/version-plugin.mjs: the bundle carries only the version string
const VH = fileURLToPath(new URL('../../../40k/data/version_history.json', import.meta.url));
export const buildVersion = () => process.env.W40K_VERSION_OVERRIDE
  || JSON.parse(readFileSync(VH, 'utf8')).releases[0].version;
export const versionPlugin = () => ({ name: 'w40k-version', enforce: 'pre',
  load(id) { if (id.split('?')[0] === VH) return JSON.stringify({ releases: [{ version: buildVersion() }] }); } });
```

- `apps/calc/src/version.mjs` becomes `export { APP_VERSION as CALC_VERSION } from '@w40k/version';`, and terrain does the same for `TERRAIN_VERSION`.
- Every consumer is unchanged: share links, backups, game records, header and footer, and the Node-side e2e oracles.

### 2.4 TypeScript and ESLint

- **`tsconfig.base.json`:**
  - `target: ES2022`, `lib: [ES2023, DOM, DOM.Iterable, WebWorker]`, `module: ESNext`, `moduleResolution: Bundler`
  - `allowJs: true`, `checkJs: false`, `strict: true` (affects `.ts` only), `noEmit`, `resolveJsonModule`, `allowImportingTsExtensions`, `verbatimModuleSyntax`, `skipLibCheck`
  - `types: ["vite/client"]`
- Per-app `tsconfig.json` has `include: ["src/**/*.ts", "*.config.*"]`. The root `tsconfig.json` uses project references. `packages/engine` is referenced only if it ships a tsconfig. Budget: `npm run typecheck` under 60 s.
- `eslint.config.js`: typescript-eslint recommended over `tools/**` and `apps/**/*.ts`. It ignores legacy `.js`/`.mjs` and `packages/engine/**` unless its owners opt in.

### 2.5 Boundary rules (`tools/check-boundaries.mjs`, regex over import specifiers)

It fails on any of these:
1. A relative import that leaves its app or package root.
2. An absolute `'/js/'` or `'/calc/'` module specifier.
3. A package importing from `apps/`.
4. An app importing another app.
5. The string `server/public` anywhere under `web/`, except in files listed in `tools/strangler-facades.json`. That list must be `[]` after S8, and the check enforces it. **(A14)** The facade files also break rule 1, because they use a relative import that leaves the package. The same allow-list must exempt them from rule 1, or `npm run lint` fails from S6.
6. Relative imports of `builder-core` files. A page must load `store.js` through exactly one specifier (D1 module identity).

### 2.6 Dev workflow (document in `web/README.md`)

- Run the relay on :9080 (`cd server && npm start`) and `npm run dev:<app>` in `web/`. `/api` is proxied. No web app uses WebSocket.
- Dev serves no SW: `register('./sw.js')` 404s, and both apps already `.catch()` and warn.
- Links from one app to another, and the full PWA, need the build: `cd web && npm run build`, then open the relay on :9080.

---

## 3. Serving: server, dev, e2e, production

### 3.1 `relay-server.js` (S3; each item is an assertion in `server/tests/static.test.mjs`)

- **Roots.**
  - `STATIC_DIRS` is a `path.delimiter`-separated, ordered list; the first root holding the file wins.
  - Default: `[<repo>/web/dist if it exists, <server>/public if it exists]`.
  - At boot, log each root and the mtime of its `index.html`. Warn loudly if `web/dist` is missing: "run `cd web && npm run build`".
  - **(Amended, A1)** The default list always contains both paths. Whether a root exists is checked **per request**, not once at boot. `run_scenarios.sh` starts the relay *before* the builder stub runs `ensure-built`. Local dev also does `npm start` and then `npm run build`. With a boot-time check, a `web/dist` created after boot would never be served.
  - The traversal guard runs per root, as `filePath.startsWith(root + path.sep)`.
  - `STATIC_OVERRIDE_DIR` keeps first priority, unchanged.
- **Misses.**
  - If the last path segment has an extension other than `.html`, return **404 `text/plain`**.
  - Otherwise, as today: the builder `index.html` from the first root that has one, with 200.
  - The `/calc` and `/terrain` 301s stay exactly as they are.
- **HEAD:** handled like GET, without a body. Today it returns 405.
- **MIME:** add `.map` (application/json), `.wasm`, `.txt` (text/plain), `.webp`, `.gif`, `.ttf`.
- **Cache-Control:**
  - `/(…/)?assets/<name>-<hash ≥8>.<ext>`: `public, max-age=31536000, immutable`.
  - `sw.js`, `*.html`, `*.webmanifest`: `no-cache`. The `.webmanifest` rule is a change; today it gets 1 day.
  - Everything else is as today: `.js`/`.mjs`/`.css` `no-cache`, others 86400 s. `events/*.json` stays unhashed with 1 day, as today.
- Unchanged: on-the-fly gzip, the API, WS.

### 3.2 E2E

- All e2e scripts spawn the same relay through `tools/e2e/harness.mjs` `startRelay()`. It sets a temp `DB_PATH`, `STATIC_DIRS` defaulting to `web/dist` plus whatever legacy root still exists, and `E2E_PORT` from `run-e2e.mjs` (`20000 + index`, so no random collisions).
- The harness's `CHROMIUM` is `PW_CHROMIUM`, else `/opt/pw-browsers/chromium` if present, else the Playwright default.
- `ensureBuilt()` rebuilds `web/dist` when `.build/stamp` (a hash of `web/apps`, `web/packages` and `version_history.json`) is stale. A build takes about 1–3 s for all apps (minimal measured 0.25–1.3 s per app).
  - **(Amended, A15) Stamp inputs:** also hash `web/tools/vite/**`, `web/package-lock.json`, `W40K_VERSION_OVERRIDE`, and, while facades exist (S6–S8), `server/public/**`. Otherwise an edit to a facade target or to the SW template leaves a stale dist that e2e treats as fresh. Exclude `**/node_modules`, `**/test-results` and `**/screenshots`.
  - **Races:**
    - Only entry points call `ensureBuilt()`: the npm e2e scripts, `run-e2e.mjs` (once), and the 4 Godot stubs. `startRelay()` never builds. In particular, the shard children of `e2e-calc-parallel.mjs` must not build.
    - `ensureBuilt()` takes a lock file (`.build/lock`).
    - `build-all.mjs` builds into `dist.tmp/` and renames it over `dist/`, so a relay that is already serving never sees a half-written tree.
- **(A16)** `run-e2e.mjs` excludes `*-parallel.mjs` from its glob. Otherwise `e2e-calc.mjs` runs twice: once directly and once through the parallel runner. Each script gets a block of 10 ports (`20000 + 10·i`), because `e2e-calc-parallel` derives its children's ports as `base + 3k`.
- **(A17) The harness must import only `node:` builtins**, at least until `scenarios.yml` installs `web/` deps (S8). From S2 the 4 Godot-run builder scripts import it. Godot CI has only `server/node_modules`, so a `playwright` import inside `web/tools/e2e/harness.mjs` would not resolve there; the scripts keep importing `playwright` themselves. `startRelay()` must also **honour `E2E_BASE`** by skipping the spawn and returning that base. `run_scenarios.sh` starts its own relay and passes `E2E_BASE`/`E2E_SHOT_DIR`.
- **`vite preview` is not used for e2e**: it has no `/api`, no 301s and no fallback.
- Node-side oracle imports in e2e scripts read **source** paths, not dist.

### 3.3 Production: `server/Dockerfile` (context = repo root)

```dockerfile
# syntax=docker/dockerfile:1
FROM node:22-alpine AS web
ENV PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1
WORKDIR /repo
COPY web/ web/
COPY 40k/data/version_history.json 40k/data/version_history.json
COPY server/public/ server/public/          # facade targets only; delete at S8
RUN cd web && npm ci && npm run build --if-present && mkdir -p dist && find dist -name '*.map' -delete
#   ↑ (Amended, A7) --if-present + mkdir: at S4a web/ has no "build" script yet (S5 adds it), and
#     COPY --from=web of a missing dist fails the image build. Maps stay out of the image (A5).

FROM node:20-alpine AS deps                 # → node:22-alpine in S4b (own commit)
RUN apk add --no-cache python3 make g++
WORKDIR /app
COPY server/package.json server/package-lock.json ./
RUN npm ci --omit=dev

FROM node:20-alpine                          # → node:22-alpine in S4b
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY server/relay-server.js server/calc-advise.js server/package.json ./
COPY server/public/ ./public/               # delete at S8
COPY --from=web /repo/web/dist ./dist
ENV STATIC_DIRS=/app/dist:/app/public       # → /app/dist at S8
RUN mkdir -p /data
EXPOSE 9080
CMD ["node", "relay-server.js"]
```

Root `.dockerignore` (allow-list; the repo is 736 MB without `.git`):

```
*
!server/relay-server.js
!server/calc-advise.js
!server/package.json
!server/package-lock.json
!server/public/**
!web/**
!40k/data/version_history.json
**/node_modules
web/dist
web/dist-next
web/.build
**/test-results
**/screenshots
```

Two more checks on the image:
- The web stage runs `npm ci` for every workspace, including `spikes/pixi-board` (pixi.js is a few MB, which is acceptable). If install time matters, use `npm ci --workspace apps/... --include-workspace-root`, measured in S4.
- **flyctl resolution is unverified.** Always pass the paths explicitly: `flyctl deploy . --config server/fly.toml --dockerfile server/Dockerfile --remote-only`. Prove it with `--build-only` in S4. `fly.toml` itself is unchanged; it has `[build] dockerfile = "Dockerfile"`, which the flag overrides.

### 3.4 `deploy-server.yml`

- `paths`: `server/**`, `web/**`, `40k/data/version_history.json`, `.dockerignore`, the workflow file. The version file matters because a release used to touch `server/public/*/version.mjs`; afterwards only the changelog changes.
- New job `ci: uses: ./.github/workflows/web-ci.yml`, and the deploy job gets `needs: ci`. Production stops deploying untested code.
- **Deploy:**
  1. Record the current image ref (`flyctl status --json` / `flyctl releases --image`; check the exact flags at implementation time).
  2. Run `flyctl deploy . --config server/fly.toml --dockerfile server/Dockerfile --remote-only` from the repo root.
  3. Run `server/tests/smoke.sh https://warhammer-40k-godot.fly.dev` with retries for cold start.
  4. On smoke failure, run `flyctl deploy --image <recorded> --config server/fly.toml` and fail the job.
- The existing volume-ensure step is unchanged.
- **The game app (`/game/`, `web/apps/game`) is not deployed.** Shipping it needs the user's go-ahead. Then: let its sources into the image (`.dockerignore` keeps only `web/apps/game/package.json` today, so build-all skips it), move its `@w40k/engine` / `@w40k/net` from devDependencies to dependencies, and add engine, net and ai (their sources and tsconfigs) to the image inputs and to `deploy-server.yml`'s paths (tools/test/deploy-paths.test.mjs #34/#36 will name them). `npm run build` locally builds and checks all four apps.

---

## 4. Service worker and version pins

### 4.1 Template (`web/tools/vite/sw-template.js`)

The template is today's `calc/sw.js` logic with three placeholders, parameterised by app. The plugin writes **exactly these two lines**, because the existing e2e greps the literal and parses single-quoted entries:

```js
const CACHE = 'w40k-calc-1.227.0';
const SHELL = [
  './',
  './assets/app-CsenrNLJ.js',
  …
];
```

- **install:** `addAll(SHELL.map(u => new Request(u, { cache: 'reload' })))`, then `skipWaiting()`. From S9, `./assets/*` entries are first looked up in any old `w40k-<app>-*` cache and `put` from there. Hashed URLs are content-addressed, so "one version per page" holds.
- **activate:** delete `k.startsWith('w40k-<app>-') && k !== CACHE`, then `clients.claim()`. This is identical to today, so old SWs and new ones tidy each other and never touch the other app.
  - **(Amended, A3)** Then prune `CACHE` itself: delete every entry whose path is under `./assets/` and is not in SHELL. Today a code change with no changelog bump never reaches SW users. After Phase 0 it does reach them: the hashed SHELL changes, so the SW bytes change. But the cache name stays `w40k-<app>-<same semver>`, so without pruning, old hashed chunks pile up in that cache forever. The cache name is kept exactly, because the e2e opens `caches.open('w40k-terrain-<ver>')` by exact name.
- **fetch:** identical to today. Same-origin GET, not `/api/`: cache-first with `ignoreSearch`, network fallback that is then cached.
- SHELL is `['./', …every file under dist/<app>/ except sw.js and *.map]`, sorted. That covers the manifest, icons, `ar-test.html`, `events/*.json`, the worker chunk and lazy chunks.

### 4.2 Upgrade of installed users (the main deploy risk)

- The URLs stay `/calc/sw.js` and `/terrain/sw.js`, scope unchanged, registered by the existing `register('./sw.js', { updateViaCache: 'none' })`.
- The browser fetches the byte-different file and installs it. Activate deletes `w40k-<app>-1.227.x` and claims. An untouched page reloads; a touched page shows the existing `#update-banner`.
- **Rule: every PR that moves an app ships a patch changelog entry,** so the cache name differs from the legacy one.
- **Rollback:** redeploy the previous image **plus a new changelog version**. The old hand-written SW then has a different cache name and deletes the generated cache through its own `startsWith` cleanup.
- **Stale page after a deploy:** a lazy import of a deleted hashed chunk now gets a 404. That fires `vite:preloadError`. Add to each app, next to the `controllerchange` code:
  - calc and terrain: `e.preventDefault()`, then the same path as `controllerchange` (reload if untouched, else banner; terrain also sets `S.stale`);
  - builder: reload once, guarded by sessionStorage.
- **Kill switch, tested, not deployed:** `PWA_KILLSWITCH=<app> npm run build` emits `killswitch-sw.js` at `/<app>/sw.js` instead. It deletes every `w40k-<app>-*` cache, unregisters itself and `client.navigate()`s open clients. `tools/e2e/killswitch.mjs` proves it.

### 4.3 Version pins after Phase 0

- A release edits only `40k/data/version_history.json` (the CLAUDE.md changelog rule is unchanged).
- The version literal is in each app's entry chunk. A Godot-only changelog entry still changes calc and terrain, so their SWs update and the banner shows. **This is the same as today's forced bumps; it is kept on purpose.**

### 4.4 `tools/check-dist.mjs` (runs at the end of `npm run build`; replaces the SHELL and version pin tests)

**Per SW app (calc, terrain):**
- `dist/<app>/sw.js` holds `const CACHE = 'w40k-<app>-<head>';` and the strings `k.startsWith('w40k-<app>-') && k !== CACHE`, `url.pathname.startsWith('/api/')` and `cache: 'reload'`. It never names the other app's prefix.
- SHELL equals `{'./'} ∪ files(dist/<app>) − {sw.js, *.map}`. No entry starts with `/`.
- A crawl from `index.html` over the emitted HTML, JS and CSS stays inside SHELL.
  - **(Amended, A4)** SHELL is generated from the same file listing, so "SHELL equals the files" proves nothing on its own. The crawl is the real check. It must cover static and dynamic imports, `new Worker`/`new URL(…, import.meta.url)`, `modulepreload` links, CSS `url()`, and the literal `fetch('events/…')` targets. It must assert that every same-origin URL it finds **exists on disk** under `dist/<app>`. It must also assert that no URL points outside the app's scope (for example the builder's `/assets/`).
- `manifest.webmanifest`, the icons, `ar-test.html` and `events/everwinter-2026.json` are **byte-identical** to the source and unhashed. The manifest keeps `start_url`/`scope` `./`, its name and short_name, and the calc `share_target`; the PNG sizes match.
- The calc dist has exactly one `worker-*.js`.
- The version literal in the entry chunk equals the changelog head.

**Global:**
- `dist/sw.js` does **not** exist (no `/` scope).
- `dist/js/parser.js` is byte-identical to the source.
- The `[calc] ` and `[builder] ` debug-log strings are present.
- The "Powered by 40kdc-data" attribution is in the builder `index.html` and the calc bundle.
- No file is over 15 MiB. **(Amended, A5)** This applies to non-`.map` files. With `sourcemap: 'hidden'`, the map of the 40kdc chunk carries the 11.4 MB source in `sourcesContent`, once for the builder and once for calc. That map can hit the limit, and it adds about 25 MB to the image. Keep the maps as a CI artifact and delete `dist/**/*.map` in the Docker web stage.
- No `/js/vendor/` or `/calc/*.mjs` URL appears in any bundle.

**Stability:**
- Build twice with different `W40K_VERSION_OVERRIDE`. Every `data-*` and `three-*` chunk filename must be identical. **(Amended, A6)** The second build is the `dist-next` release fixture. It never writes to `dist`. That way the Docker image can never ship 9.9.9, and the "version literal equals changelog head" check guards it anyway.
- Print a size table to `$GITHUB_STEP_SUMMARY`.

**Output:** write `.build/precache-<app>.json`, which the e2e offline sections read.

**Tests that change rather than move** (each listed in its PR):
- `calc-version.test.mjs` and `terrain-version.test.mjs` are deleted. The source-level parts survive as `apps/<app>/tests/dist-contract.test.mjs`: version re-export equals the head, manifest fields, PNG sizes, and the terrain AR modules import `@w40k/three-calc`.
- The `sw.js` greps in `calc-default-list.test.mjs:33` and `calc-unitnotes.test.mjs:72` are removed; check-dist completeness covers them.
- **e2e-calc release test (lines 545–590), two-phase:**
  - CI and `ensureBuilt` produce `dist-next/calc` (`npm run build:release-fixture`, 9.9.9).
  - Phase A: copy everything **except `sw.js`** into `STATIC_OVERRIDE_DIR/calc`. The page must still show the old version.
  - Phase B: add `sw.js`. Expect 9.9.9 after Reload, the old `w40k-calc-*` gone, and **no `data-*` chunk re-fetched** (from S9).
  - `cachedFiles >= 50` becomes `=== SHELL.length` (the bundle has about 15 files).
- **e2e-terrain:**
  - the offline section reads `.build/precache-terrain.json` or parses `dist/terrain/sw.js`; the single-quote regex still works;
  - `GET /terrain/sw.js` still contains `w40k-terrain-<v>`;
  - `register('./sw.js?takeover=1')` is unchanged;
  - the `sw.js` path read becomes `DIST/terrain/sw.js`.

---

## 5. Tests and CI

### 5.1 Baseline (S0, recorded in `web/tools/test-baseline.json`)

- `npm test`: 52 tests (48 pass, 2 fail, 2 skip).
- `test:calc`: 620.
- `test:terrain`: 79 (`terrain-version` is counted in both suites today).
- e2e `ok` counts per script, for example terrain 158 + 1 flaky.
- Calc first-load time on the Pixel 7 profile, cold and warm.

`test-count-guard.mjs` fails CI if any suite drops below its baseline. Lowering a number means editing the baseline in the same PR.

### 5.2 Known reds (S0; quarantined openly, each with an issue; **Q2**)

- **`codex-builder-parity` ×2** (stale committed overlay vs `40k/data/40kdc`): `{ todo: 'stale overlay, issue #N' }`. They are reported, not failing. Regenerating needs network and is a player-facing data change, so it is not Phase 0.
- **`e2e-builder.mjs:78`** (Enhancement select timeout): timebox 1 h to root-cause. Otherwise CI runs it with `continue-on-error: true`. It is not deleted.
- **`e2e-terrain.mjs:949`** (`churn.frames >= 10` in 800 ms) fails under load. Count frames over 2 s with the same threshold, or retry once. State the change in the commit.
- **`e2e-codex-datasheets`** is flaky when run in parallel: builder e2e runs serially.
- **The `&&` chain in `npm test`:** split it so `parser.test` always runs. Add a script for the orphan `e2e-calc-default-list.mjs`; run it once and keep it if green.

### 5.3 Globs (S1)

- `test:calc`: `node --test "tests/calc-*.test.mjs" tests/terrain-version.test.mjs`, equal to today's hand list.
- `test:terrain`: the same glob, quoted, so Node expands it rather than `sh`.
- `test` (builder): `node --test "tests/!(calc-|terrain-)*.test.mjs"` (then the parser test separately).
- Checked here: Node 22.23.5 `--test` expands extglob (`!(calc-|terrain-)*.test.mjs` matched exactly the non-calc, non-terrain files in a scratch tree) and supports `--test-shard`.

### 5.4 Where tests go when their app moves

Codemod per move (`tools/codemod/paths.mjs`, mapping-table driven):
- `new URL('../public/<app>/X', import.meta.url)` → `new URL('../src/X', import.meta.url)`.
- `../public/js/…` and `../public/calc/{board,armath,terrain-11e,rulesnote}.mjs` → `@w40k/*` specifiers (Node resolves them through the workspace symlinks).
- `../../40k/…`, `../../scripts/…` and `join(here,'..','..')` → `REPO_ROOT` from the harness.
- Source-text pins (calc-assume, default-list, forecast, paths, playtools, unitnotes) → `apps/calc/src/…`.
- **(Amended, A8) Mappings the table was missing**, all found by grep in `server/tests`:
  - `new URL('../tools/data/…')` in `terrain-pdf-layouts` and `terrain-v14-layouts` (3 sites) → `REPO_ROOT/server/tools/data/…`.
  - `calc-packs.test.mjs:10` builds `` `../public/calc/${k.url}` `` with `k.url = 'events/…'`. The event pack now lives in `apps/calc/public/events/`, not `src/`, so the generic `../public/calc/X` → `../src/X` rule is wrong here. The same applies to `e2e-calc.mjs:5896`.
  - The static `new URL('../../scripts/40kdc/gen_calc_mfm_points.mjs', import.meta.url)` in `calc-mfm-points` keeps a file-relative form. Rewrite it by depth (`../../../../scripts/…`), or use `REPO_ROOT`, consistently.
  - The screenshot defaults `CALC_SHOTS ?? join(here,'screenshots')` (17 calc e2e files) and `TERRAIN_SHOTS` → `shotDir()`. Otherwise screenshots land in `web/apps/*/e2e/screenshots/`, which no ignore rule covers.
  - `join(here,'..','relay-server.js')` (every e2e, plus `calc-backup.test`) → `RELAY_JS`.
  - `require('../calc-advise.js')` stays, because those 2 tests stay in `server/tests`.

Placement:
- **Closure rule:** a test whose imports all live in one package goes to that package's `test/`. Phase 0 keeps them in the app, because packages are thin.
- `calc-backup.test.mjs` moves whole to `apps/calc/tests` and spawns the relay through the harness. CI's unit job therefore also runs `cd server && npm ci` (better-sqlite3).
- `calc-advise*.test.mjs` stay in `server/tests` (server code).
- **`parser.test.js` → `apps/builder/tests/parser.test.mjs`.** It loads the classic script with `vm.runInThisContext(readFileSync(parser.js))` and uses `globalThis.ArmyParser`, which parser.js sets explicitly (line 792). Safety's `.cjs` + `require()` plan does **not** work: under `"type":"module"`, Node loads `parser.js` as ESM, `module` is undefined, and require returns no exports.
- **In-page imports:** add `window.__calc.mod = n => MODS[n]()` (an explicit lazy map: sight, nextturn, boardview, planeval, adapter, board, coach, photo, missionview, forecast, engine, choose, backup, terrain-11e) **in S2, before any move**. Codemod the 38 literal `import('/calc/…')` sites in `e2e-calc.mjs` and the 3 in `save-to-calc.mjs`, plus any template-built ones (grep `/calc/` + `.mjs`). Unbundled, that resolves to the same module instance; bundled, Vite reuses the static chunk. After the move a missed site 404s loudly.
- **Builder-store identity e2e (new, S7):** in the calc page, `__calc.mod('adapter')` shows termagants at 55. The Node `calc-data` test pins the builder at 60.

### 5.5 Compatibility entry points (D8)

- `server/package.json` keeps `test:calc`, `test:terrain`, `test:e2e:calc`, `test:e2e:calc:fast`, `test:e2e:terrain`, `test:e2e:custodes|orks|codex|multidet|gw-import` and adds `test:builder`, each as `npm --prefix ../web run <same>`. `npm test` in `server/` becomes the server-only tests (`node --test "tests/*.test.mjs"`).
  - **(Amended, A9)** That list drops scripts that exist today. The 15 `test:e2e:calc:{deploylib,practice,rotate,notes,unitnotes,assume,kitcopies,wahapedia,rings,advance,charge,score,3d,branches,review}` scripts, `test:e2e:calc:default-list` (added in S0) and `audit:calc-choice` also need forwarders, and matching scripts in `web/package.json`. §2.1 has none of these, and none of the builder ones either.
  - Today `server`'s `test:e2e` means `e2e-builder.mjs`, while web's `test:e2e` means every e2e. Forward it to a web `test:e2e:builder-main`, so the old command keeps its meaning.
  - `gen:*` stays in `server/package.json`, but `gen-calc-abilities`, `gen-calc-wahapedia` and `gen-event-pack` now import modules that use `@w40k/*` bare specifiers. **They need `cd web && npm ci` first.** Say so in `server/README.md`, and fail fast with a clear message if `web/node_modules/@w40k` is missing.
- `server/tests/e2e-{orks-codex,custodes-codex,multi-detachment,codex-datasheets}.mjs` become:
  ```js
  await import('../../web/tools/e2e/ensure-built.mjs');
  await import('../../web/apps/builder/e2e/e2e-orks-codex.mjs');
  ```
  So `run_scenarios.sh` (`node "$script"`, relay via `cd ../server && node relay-server.js`, which serves `web/dist` by default) and the 4 scenario JSONs keep working with **no edit under `40k/`**.

### 5.6 CI: `.github/workflows/web-ci.yml`

**(Amended, A12) Concurrency.** Use `group: web-ci-${{ github.workflow }}-${{ github.ref }}` with `cancel-in-progress: ${{ github.event_name == 'pull_request' }}`. The original group `web-ci-${{ github.ref }}` is the same string for the push-triggered run on `main` and for the run `deploy-server.yml` calls through `workflow_call`. In a called workflow, `github.*` is the caller's context, so the two runs share the group and one cancels the other. If the cancelled one is the deploy's `ci` job, the deploy is skipped with no error. Also give `deploy-server.yml` `concurrency: { group: deploy-server, cancel-in-progress: false }`, so two quick pushes to main cannot race the record-image-then-rollback steps.

`on`: `pull_request` and `push`, with paths `web/**`, `server/**`, `scripts/40kdc/**`, `40k/data/version_history.json`, `40k/data/40kdc/**`, `40k/armies/**`, `40k/terrain_layouts/**`, `40k/deployment_zones/**`, `.dockerignore` and the workflow file; also `workflow_call` and `workflow_dispatch`. `concurrency: web-ci-${{ github.ref }}`, cancel-in-progress. All jobs use setup-node 22 with the npm cache keyed on both lockfiles.

| Job | Steps |
|---|---|
| `unit` (matrix shard 1..4) | `npm ci` in `server/` and `web/`. Before the moves: `cd server && node --test --test-shard=k/4 --test-reporter=spec --test-reporter=tap --test-reporter-destination=stdout --test-reporter-destination=tap-k.txt "tests/*.test.mjs"`, plus `node public/js/parser.test.js` (the `*.test.mjs` glob misses it). After: `cd web && node --test --test-shard=k/4 … "apps/*/tests/**/*.test.mjs"`, plus `cd server && npm test`. **(A10)** Also run `cd web && npm test -w packages` on shard 1, so the `@w40k/engine` tests (`node --test "test/**/*.test.ts"`) run in CI; the app-only glob misses them. Upload the TAP files. |
| `build` | `cd web && npm ci && npm run lint && npm run typecheck && npm run build && npm run build:release-fixture`. Upload `web/dist`, `web/dist-next` and `web/.build`. It is a stub that builds nothing until S5, which keeps the job name stable for branch protection. |
| `e2e` (matrix) | `needs: build`. Download the artifacts. **(A11)** Run `npm ci` in both `server/` (relay: `ws`, `better-sqlite3`) and `web/` (the `playwright` module, and the `@w40k/*` symlinks used by Node-side oracle imports such as `version.mjs` → `@w40k/version`). Then `npx playwright install --with-deps chromium` (cache `~/.cache/ms-playwright` keyed on 1.61.1). Entries: `builder` (6, serial), `terrain` (all sections except `arlive`), `calc-1..6` (`E2E_SHARD=k/6`, one per runner because of the timing checks), `calc-extras` (the 15 `e2e-calc-*.mjs` plus default-list, serial), and `known-flaky` (`e2e-builder`, terrain `arlive`; `continue-on-error`). Fixed `E2E_PORT`. Upload screenshots `if: always()`. |
| `upgrade` | `needs: build`, from S6. `git fetch --depth=1 origin $(cat web/tools/legacy-ref.txt)`, then `git archive <sha> server/public \| tar -x -C $RUNNER_TEMP/legacy`, then `node web/tools/e2e/upgrade/*.mjs` and `killswitch.mjs`. |
| `parity` | `needs: build`, from S6. `parity-shots.mjs` (about 12 screens per moved app, fixed viewports, threshold 0.1%) and `url-inventory.mjs --compare` (every request 200 with the right MIME, no console errors). Upload the diffs. |
| `docker-smoke` | `docker build -f server/Dockerfile -t w40k:ci .`, then `docker run -d -p 9080:9080 -e DB_PATH=/tmp/t.db w40k:ci`, then `bash server/tests/smoke.sh http://localhost:9080`. |
| `guard` | `needs: [unit, e2e]`. `node web/tools/test-count-guard.mjs` over the TAP and e2e logs. |

`server/tests/smoke.sh BASE` checks:
- `/api/health`;
- `/`, `/calc/` and `/terrain/` return 200 HTML; `/` links `/calc/` and `/terrain/`;
- `/calc` and `/terrain` return 301;
- `/calc/sw.js` and `/terrain/sw.js` are served as JS, and each contains `w40k-<app>-`;
- `/calc/manifest.webmanifest` and `/js/parser.js` return 200;
- from S3: `curl -I` returns 200, and `/calc/assets/nope-12345678.js` returns 404.
- **(Amended, A13)** It takes an optional `EXPECT_VERSION`; CI passes the changelog head. It asserts that `/calc/sw.js` and `/terrain/sw.js` contain `w40k-<app>-$EXPECT_VERSION'`, which catches a stale image, a wrong root, or a 9.9.9 fixture leaking out. From S6 (terrain) and S7 (calc), it also asserts that the app's `sw.js` contains `'./assets/`. Only the generated SW does, so this proves production serves `web/dist` and not a leftover `public/`.

**`scenarios.yml` (S8):** add `web/**` to the triggers. In both windowed jobs, after "Install relay server deps", add `cd web && npm ci && npm run build`.

---

## 6. Data chunking

1. **From S6 and S7 (no source change):** the `codeSplitting` groups in §2.2 put each big data module and three in its own chunk, with a name that stays stable across releases. With `immutable` headers, check-dist's stability check, and (S9) SW reuse, a code-only release downloads about 0.5 MB gzip of code instead of about 2.6 MB gzip / 18 MB raw. Data changed in only 7 commits since November, while the app went through about 99 version bumps this month.
   - Known cost: with `minify:false`, Rolldown re-prints data literals, which adds about 15–45% raw and 10–15% gzip (terrain-11e grew from 465 to 683 KB raw). Revisit when minify is turned on (S11).
2. **S10 (optional within Phase 0, parity-gated): split the 40kdc RAW_DATA into per-collection JSON chunks.**
   - Exported names stay synchronous through top-level await.
   - `tools/data/split-40kdc.mjs` is offline and deterministic. It rewrites the committed bundle's `Ki=JSON.parse(wl)` into `Ki=await loadRaw()` and writes `chunks/{units,weapons,abilities,stratagems,enhancements,phaseMappings,unitCompositions,terrain,wargearOptions,detachments,misc}.json`, reassembled **in the original key order**.
   - Loading: browser via `fetch(new URL('./chunks/x.json', import.meta.url))`; Node via `fs`, through `exports` conditions `browser`/`default`.
   - `bundle-browser.mjs` calls the splitter, so a regeneration gives identical output.
   - Gates: `sha256(canonicalJSON(RAW_DATA))` and `DATASET_VERSION` equal before and after; all builder and calc parity tests; first-load time within +10% of baseline.
   - Attribution moves to `chunks/_meta.json` plus `LICENSE-40kdc.txt`; the UI link stays.
   - **Skip S10 if the S9 numbers already meet the user's goal** (see Q1). It adds no first-load win by itself.
3. **Deferred to Phase 1/2 (5b): per-faction `ensureFactions()`.** Before it ships it needs:
   - invalidation of the apply-once caches and of `PHASE_MAP`, `conv`, `ds` and `DC.dataset`;
   - global first-wins id ordering;
   - an "all factions vs subset → identical points and `MFM_RESULT`" parity test;
   - a fallback for headerless imports.

---

## 7. Ordered steps

Every step is one PR of small commits. Every commit keeps every suite green, apart from the quarantined list. The **full legacy check** is:
```bash
cd server && npm test; npm run test:calc; npm run test:terrain
for s in e2e:custodes e2e:orks e2e:codex e2e:multidet e2e:gw-import e2e:terrain e2e:calc:fast; do npm run test:$s || echo "FAIL $s"; done
```
After a move, run `cd web && npm run build && npm run test:unit && npm run test:e2e` for the moved apps, plus the legacy check for what is still in `server/public`.

**Parallelism:**
- S1, S2, S4 and S5 touch disjoint files and can run as parallel workers. S3 needs S2's tests.
  - **(Amended, A18)** Not fully disjoint. S1 creates `web-ci.yml`, which S2 (docker-smoke job) and S4a (root build context) both edit. S1 and S4a both edit `deploy-server.yml`, and S1 and S2 both edit `server/package.json`. Land S1 first; after that, S2, S4 and S5 can run in parallel.
- S6 → S7 → S8 are strictly serial.
- S10's splitter can be written in parallel after S7.
- S2's `__calc.mod` codemod and S5's tools are independent.

### S0. Baseline and quarantine (server only), 0.5 session

- **Scope:**
  - record the §5.1 baseline;
  - `web/tools/legacy-ref.txt` = the HEAD SHA (no tag needed);
  - the §5.2 quarantines and fixes;
  - split `npm test`;
  - add `test:e2e:calc:default-list`.
  - **(Amended, A19)**
    - **Generator idempotence baseline.** Run, at HEAD:
      - `gen:calc-terrain`, `gen:calc-stratagems` and `gen:calc-abilities` (no network needed);
      - `python3 -I scripts/40kdc/gen_{orks,custodes}_builder_patch.py`.

      Record which ones reproduce the committed file byte for byte, then `git checkout` the outputs. S7 and S8 use "generator rerun → `git diff --exit-code`" as move verification. That check is only valid for generators already idempotent at HEAD, and `codex-11e-datasheets.mjs` is already known to be stale.
    - **`legacy-ref.txt` holds a full 40-character SHA** of a commit that is **on `origin/main`**. The upgrade job fetches it by SHA, and the local HEAD `6f5cdbf` is not pushed. S6 and S7 each refresh it to the last `main` commit before their move. Calc releases continue between S0 and S6, so installed users will be on a later legacy version than S0's.
- **Files:** `server/package.json`, `server/tests/codex-builder-parity.test.mjs` (todo), `server/tests/e2e-terrain.mjs` (frame window), `web/tools/test-baseline.json`, `web/tools/legacy-ref.txt`.
- **Verify:** the full legacy check.
- **Expect:**
  - `npm test`: 48 pass, 2 todo, 2 skip, and the parser test runs and passes;
  - `test:calc` 620/620;
  - `test:terrain` 79/79;
  - e2e all green except `e2e-builder` (known);
  - terrain `arlive` passes 3 times in a row under `stress -c 4`, or the equivalent load.
- **Rollback:** revert. Tests only.

### S1. CI around `server/` as it is today, 0.5–1 session

- **Scope:** the §5.3 globs; `web-ci.yml` with `unit`, `e2e`, `guard` and a stub `build`; `deploy-server.yml` gets `needs: ci` plus the post-deploy smoke (§3.4, still `cd server && flyctl deploy`).
  - **(Amended, A20)**
    - `server/tests/smoke.sh` is created **here**, not in S2, because the post-deploy smoke needs it.
    - The §3.4 path filter (`web/**`, the changelog, `.dockerignore`) and the A12 concurrency settings also land here.
    - The builder glob is `"tests/!(calc-|terrain-|static)*.test.mjs"`. S2 adds `static.test.mjs`; without the exclusion, the "exactly 6 files" check fails from S2 on.
    - Consider narrowing the `web/**` deploy trigger to the paths that reach the image: `web/apps`, the 5 Phase 0 packages, `web/tools/vite` and `web/package*.json`. Otherwise every engine or spike commit to `main` redeploys production.
- **Files:** `server/package.json`, `.github/workflows/{web-ci,deploy-server}.yml`, `web/tools/test-count-guard.mjs`.
- **Verify:**
  - `cd server && node --test "tests/calc-*.test.mjs" tests/terrain-version.test.mjs 2>&1 | grep '^# tests'` gives 620;
  - `node --test "tests/!(calc-|terrain-)*.test.mjs"` lists exactly 6 files;
  - the PR is green;
  - on a throwaway branch, breaking one calc unit assertion and one e2e check turns CI red, then revert.
- **Rollback:** disable the workflow. Deploys go back to ungated, which is today's state.

### S2. Characterisation and test hooks (old world), 1 session

- **Scope:**
  - `server/tests/static.test.mjs` pins **today's** behaviour: missing `/x.js` returns 200 HTML; HEAD returns 405; 301s; MIME and cache table; gzip ≥ 4 KB; traversal 403; override wins.
  - `server/tests/smoke.sh`.
  - `web/tools/e2e/harness.mjs`, with all e2e scripts switched to it, and `E2E_PORT` support added to the builder scripts.
  - `url-inventory.mjs` and `parity-shots.mjs` baselines.
  - The upgrade-test skeleton (legacy → legacy with a bumped version, to prove the harness).
  - `window.__calc.mod` in `calc/app.js` and the in-page import codemod (§5.4).
  - The docker-smoke job against the **current** Dockerfile.
- **Verify:**
  - `node --test server/tests/static.test.mjs`;
  - the full legacy check (`calc-version` still passes: the new dynamic imports are already in SHELL);
  - `grep -c "import('/calc/" server/tests/e2e-calc.mjs server/tools/save-to-calc.mjs` gives 0;
  - the CI docker-smoke job is green.
- **Rollback:** revert. `__calc.mod` is additive.

### S3. Relay serving changes, 0.5 session

- **Scope:** §3.1. Flip the 2 characterisation asserts (miss `.js` → 404, HEAD → 200) in the same commit.
- **Files:** `server/relay-server.js`, `server/tests/static.test.mjs`, `server/tests/smoke.sh`.
- **Verify:**
  - `node --test server/tests/static.test.mjs`;
  - the full legacy check;
  - `STATIC_DIRS=/nonexistent:$PWD/server/public node server/relay-server.js` serves normally and logs the warning;
  - `curl -sI :9080/js/nope.mjs` gives 404;
  - `curl -s :9080/nope | grep -q "Army Builder"` gives 200;
  - `curl -sI :9080/calc` gives 301;
  - `curl -sI :9080/` gives 200.
- **Behaviour change:** 404 for asset-like misses; HEAD supported; `.webmanifest` no-cache.
- **Rollback:** revert. No state involved.

### S4a. Docker from the repo root, runtime still Node 20, 0.5 session

- **Scope:** §3.3 Dockerfile (the web stage builds an empty `dist`) and `.dockerignore`. Change the `deploy-server.yml` deploy command to run from the root. **(A21)** Also change the `web-ci.yml` `docker-smoke` command from S2's `docker build server/` to `docker build -f server/Dockerfile .`. The web stage needs A7's `--if-present` and `mkdir -p dist` unless S5 has already landed.
- **Verify:**
  - `docker build -f server/Dockerfile -t w40k:t .` (the context in the log is under 30 MB);
  - `docker run --rm -d -p 9080:9080 -e DB_PATH=/tmp/t.db w40k:t && bash server/tests/smoke.sh http://localhost:9080`;
  - `flyctl deploy . --config server/fly.toml --dockerfile server/Dockerfile --build-only`;
  - after merge: the prod smoke is green, and `/api/armies` still lists existing cloud armies (same volume).
- **Rollback:** `flyctl deploy --image <previous>`, then revert.

### S4b. Runtime Node 22, 0.25 session

- **Scope:** both `node:20-alpine` → `node:22-alpine`.
- **Verify:** as S4a. Watch the better-sqlite3 native build in `deps`.
- **Rollback:** as S4a.

### S5. `web/` tooling, 0.75–1 session (rebase on the engine and pixi workers' lockfile first)

- **Scope:**
  - workspaces `+= apps/*`;
  - §2.1 scripts and devDependencies;
  - `tools/vite/*` (preset, version plugin, SW plugin, template, kill switch);
  - `packages/version`;
  - `check-dist.mjs`, `build-all.mjs`, `run-e2e.mjs`, `check-boundaries.mjs`, `e2e/ensure-built.mjs`;
  - tsconfigs and ESLint;
  - `web/.gitignore`;
  - root `.gitignore` adds `web/dist`.
- **Prototype checks, recorded in the PR:**
  - the `strictExecutionOrder` and `codeSplitting` behaviour on a scratch copy of the calc build;
  - JSON import attributes under Vite 8;
  - tsc time.
- **Verify:**
  - `cd web && npm ci && npm run typecheck && npm run lint && npm run build` (no apps yet: dist empty, check-dist passes vacuously);
  - `npm test` (engine and spike tests still pass);
  - `node -e "import('@w40k/version').then(m=>console.log(m.APP_VERSION))"` from `web/` prints the changelog head.
- **Rollback:** revert. Nothing serves from it yet.

### S6. Move Terrain, 1–1.5 sessions

- **6a, facades:** `@w40k/data/{terrain-11e,rulesnote}`, `@w40k/geometry/{board,armath}` and `@w40k/three-calc`, each forwarding into `server/public/...`. List them in `strangler-facades.json`.
- **6b, move:**
  - `git mv server/public/terrain/{index.html,*.mjs,terrain.css} web/apps/terrain/src/`; manifest and icons → `public/`; delete `sw.js` (generated now).
  - Rewrite the 10 cross-app specifiers: 8 `../calc/*` plus the three import → `@w40k/three-calc`.
  - `version.mjs` → re-export.
  - Add the `vite:preloadError` handler.
  - `build-three-calc.mjs`: its file list names `web/apps/terrain/src/arguide.mjs`, and its regex also matches `'@w40k/three-calc'`.
  - Changelog patch entry ("Terrain Setup: faster updates; same app").
- **6c, tests:**
  - `git mv` the 6 terrain unit tests and `e2e-terrain.mjs` into the app and codemod them.
  - `terrain-version.test.mjs` → `dist-contract.test.mjs`. `test:calc` drops terrain-version.
  - Add `test:terrain`/`test:e2e:terrain` forwarders in `server/package.json`.
  - Move the guard baseline counts in the same PR.
- **6d, upgrade test** `tools/e2e/upgrade/terrain-upgrade.mjs`:
  - serve the legacy tree from `LEGACY_REF` and load `/terrain/`;
  - wait for `w40k-terrain-1.227.0` to be full; touch the page; seed a `w40k-calc-x` cache;
  - restart the relay on the same port with the new `STATIC_DIRS`; `reg.update()`. **(A28)** Run the flow a second time with a plain `page.reload()` in place of `reg.update()`. Real users get the update through the check a navigation triggers, not through an explicit `update()` call;
  - expect `controllerchange`, the banner "A new version of Terrain Setup is ready.", the legacy cache deleted, the calc cache intact, and the new `w40k-terrain-<head>` full;
  - go offline and reload: the app works and AR loads from the cache.
- **Verify:**
  - `cd web && npm run build` (check-dist passes);
  - `npm run test:terrain`: 79, minus terrain-version's tests, plus dist-contract's. The guard baseline is adjusted in the same PR, and every removed test name is mapped to a check-dist assertion in the PR text;
  - `node apps/terrain/e2e/e2e-terrain.mjs` (all sections; `arlive` informational);
  - `node tools/e2e/upgrade/terrain-upgrade.mjs && node tools/e2e/killswitch.mjs`;
  - `node tools/parity-shots.mjs terrain && node tools/url-inventory.mjs terrain --compare`;
  - `curl -s :9080/terrain/sw.js | grep "w40k-terrain-<new>"`;
  - `cd server && npm run test:calc && npm run test:e2e:calc:fast && npm test` (calc and builder untouched);
  - docker-smoke, deploy, prod smoke;
  - **the user's installed terrain PWA on a real device** shows the banner or reloads and still works offline (Q5).
- **Rollback:** image rollback plus a new changelog version (§4.2); `git revert`. If the SW itself misbehaves, deploy `PWA_KILLSWITCH=terrain`.

### S7. Move Calc, 2 sessions

- **7a, real shared packages (same PR as 7b):** `git mv` `board.mjs` and `armath.mjs` → `@w40k/geometry/src`; `terrain-11e.mjs` and `rulesnote.mjs` → `@w40k/data/src`; `three-calc.mjs` and its LICENSE → `@w40k/three-calc` (the licence is also copied to `apps/builder/public/js/vendor/` so its URL stays). `board.mjs` imports `@w40k/data/terrain-11e`. The builder-core facades point into `server/public/js/...`.
- **7b, move:**
  - `git mv server/public/calc/*` → `apps/calc/src/` (data modules into `src/data/`); `ar-test.html`, `events/`, manifest and icons → `public/`; delete `sw.js`.
  - Specifiers:
    - `adapter.mjs`: 5 builder imports → `@w40k/builder-core/*`;
    - `app.js`: `api.js` → `@w40k/builder-core/api`;
    - `arview` and `view3d`: → `@w40k/three-calc`;
    - about 18 internal imports of the 4 moved modules;
    - data-module paths.
  - `version.mjs` → re-export. Add `vite:preloadError`. Changelog patch entry.
  - **Generator OUT paths:**
    - `server/tools/gen-calc-{abilities,stratagems,wahapedia}.mjs` → `web/apps/calc/src/data/`;
    - `gen-calc-terrain.mjs` → `web/packages/data/src/terrain-11e.mjs`;
    - `gen-event-pack.mjs` → `web/apps/calc/public/events/`;
    - `scripts/40kdc/gen_calc_{errata,mfm_points,primary_cards}.mjs`;
    - the `audit-layouts-vs-pdf.py` `--data` default;
    - `build-three-calc.mjs` → `packages/three-calc/build.mjs`.
  - **(Amended, A22) Generator *imports* of calc modules also change in S7, not S8.** Otherwise they break between S7 and S8:
    - `gen-event-pack.mjs:21-22` imports `../public/calc/{adapter,board}.mjs`;
    - `gen-calc-wahapedia.mjs` imports `public/calc/wahapedia.mjs` through `PUB`.

    S8 then changes only their `store.js` imports. `tools/arena/policies.mjs:51` builds `$ARENA_OLD/public/calc/coach.mjs`; make it accept the old layout and `web/apps/calc/src/coach.mjs`.
  - **(A23) Keep `server/public/js/vendor/three-LICENSE.txt` in place until S8.** `apps/builder` is not built before S8, so a copy in `apps/builder/public/` would not be served. No page links the file (grep), so this only keeps the URL alive.
- **7c, tests and tools:**
  - `git mv` the 60 unit tests, 18 e2e scripts, `fixtures/`, `save-to-calc.mjs`, `arena/`, `audit-weapon-choice.mjs` and `helpers/choice-audit.mjs` into `apps/calc/` and codemod them.
  - `calc-version.test.mjs` → `dist-contract.test.mjs`. Remove the 2 SW greps.
  - Two-phase release test (§4.4). Termagant-55 e2e check. Forwarders in `server/package.json`.
  - The builder tests that read `fixtures/gw-custodes-nbhyphen.txt` and the Space Wolves list switch to `apps/calc/fixtures` until S8 copies them.
- **7d:** `calc-upgrade.mjs`, as for terrain. It also checks that `/calc/?share_text=x` works offline after the upgrade, that `w40k_calc_*` localStorage and the `w40k_calc_photos` IndexedDB survive, and that the old about-18 MB cache is gone.
- **Verify:**
  - `cd web && npm run build` (one worker chunk; data chunk names stable over two builds);
  - `npm run test:calc` (matches the guard). **(A24)** The original "619" is wrong. Today's 620 includes terrain-version's 7 tests, which leave in S6, and calc-version's 3. The expected count is 620 − 7 − 3 + the number of calc `dist-contract` tests. The 2 SW greps are assertions inside larger tests, so removing them does not change the count;
  - `npm run test:e2e:calc:fast && node tools/run-e2e.mjs --app calc`;
  - `node tools/e2e/upgrade/calc-upgrade.mjs`;
  - `node tools/parity-shots.mjs calc && node tools/url-inventory.mjs calc --compare`;
  - `npm run test:e2e:terrain` (terrain now uses the real packages);
  - `cd ../server && npm run gen:calc-terrain && npm run gen:calc-stratagems && npm run gen:calc-abilities && git diff --exit-code ../web` (generators idempotent at the new paths; no network needed);
  - `node ../web/apps/calc/tools/arena/run.mjs --games 2` (smoke);
  - the builder legacy suites (`npm run test:builder` still from `server/tests`; builder e2e) green against `server/public`;
  - calc first-load time within +10% of baseline;
  - docker-smoke, deploy, prod smoke, **the user's installed calc PWA check** (Q5).
- **Rollback:** as S6 (`PWA_KILLSWITCH=calc`).

### S8. Move the Builder; delete `server/public`, 1–1.5 sessions

- **Scope:**
  - `git mv`:
    - builder-core files → `@w40k/builder-core/src` (the facades become real);
    - `40kdc-data.mjs`, `canon`, codex overlays → `@w40k/data/src`;
    - `main.js`, `dialogs.js`, `ui.js`, `style.css`, `index.html` → `apps/builder/src/{js/builder,css}/` (same subpaths);
    - `parser.js` → `apps/builder/public/js/`.
  - `main.js` and `dialogs.js` imports → `@w40k/builder-core/*`. Add `vite:preloadError` (reload once).
  - Tests: 6 builder tests, `parser.test.mjs` (§5.4), 6 e2e scripts and the fixtures move. The 4 Godot-named paths become stubs (§5.5).
  - `scripts/40kdc` imports and OUT paths: `lib.mjs`, `generate-armies.mjs`, `gen_codex_builder_patch.mjs`, `gen_sm_codex_builder_patch.mjs`, `gen_calc_errata.mjs`, `gen_calc_primary_cards.mjs`, `bundle-browser.mjs`, `gen_{custodes,orks}_builder_patch.py`. Also `server/tools/gen-calc-{abilities,wahapedia}.mjs` and `gen-event-pack.mjs` imports.
  - Dockerfile: drop `server/public` (`STATIC_DIRS=/app/dist`). Relay default: `web/dist` only. `strangler-facades.json` → `[]`.
  - `.gitignore`: drop `server/tests/screenshots/`; add `web/test-results/`. Server drops its `playwright` devDependency.
  - `scenarios.yml` build step. `server/README.md`. CLAUDE.md only if Q3 is approved.
  - **(Amended, A25)**
    - **`scenarios.yml`, both windowed jobs:**
      - `npx playwright install --with-deps chromium` moves from `cd server` to `cd web`, because server drops its `playwright` devDependency in this step;
      - `cache-dependency-path` lists both lockfiles;
      - the step order is `cd server && npm ci`, then `cd web && npm ci && npm run build`.
    - **Root `.dockerignore`:** drop `!server/public/**`.
    - **`scripts/40kdc` imports use relative paths into `web/packages/…/src/…`, not `@w40k/*`.** `scripts/40kdc` is outside the workspace, so bare specifiers do not resolve from it.
  - Delete `parser.test.js`, `build-datasheet-db.js`.
- **Verify:**
  - `cd web && npm run build && npm run test:unit && npm run test:e2e`;
  - `cd ../server && npm test`;
  - `cd ../scripts/40kdc && node -e "import('./lib.mjs')"`. Then check that every relative specifier in `generate-armies.mjs`, `gen_*.mjs` and `bundle-browser.mjs` resolves to an existing file, for example with `node --input-type=module -e "await import('../../web/packages/builder-core/src/gameformat.mjs')"`. **(A26)** Do **not** run `node generate-armies.mjs --help`:
    - it has no `--help`, so it treats the argument as a file;
    - it imports `@alpaca-software/40kdc-data`, which is not installed (`scripts/40kdc/node_modules` is absent), so it fails whether or not the move worked;
    - run with no arguments, it **rewrites every `40k/armies/*.json`**.
  - `python3 -I scripts/40kdc/gen_orks_builder_patch.py && python3 -I scripts/40kdc/gen_custodes_builder_patch.py && git diff --exit-code web/packages/data`;
  - `grep -rn "server/public" --include=*.{mjs,js,py,json,yml,sh} . | grep -v node_modules` gives only docs, history and `.gd` comments;
  - Godot: `bash 40k/tests/run_scenarios.sh tests/scenarios/sp/ork11e_enh_builder_cloud_army.json` and `sp/army_builder_menu_link.json` (main menu opens `/`); CI `scenarios.yml` green;
  - url-inventory and parity-shots for the builder;
  - docker-smoke, deploy, prod smoke.
- **Rollback:** image rollback, then revert. The builder has no SW, so there is no client tail.

### S9. SW reuse of unchanged hashed chunks, 0.5 session

- **Scope:** the §4.1 install change in the template, plus the "no `data-*` refetch" assertion in the release e2e.
- **Verify:**
  - `npm run build` (chunk table);
  - `npm run test:e2e:calc:fast`;
  - `node apps/terrain/e2e/e2e-terrain.mjs offline`;
  - both upgrade tests;
  - a manual two-build check: on update, the Network panel shows only changed chunks fetched.
- **Rollback:** revert plus a version bump.

### S10 (optional, parity-gated). 40kdc JSON chunks, 1–1.5 sessions

- **Scope and gates:** §6 item 2. The generator regen needs network (`cd scripts/40kdc && npm ci`), so it runs locally and the output is committed; CI only verifies.
- **Rollback:** revert the generator and data commit.
- **Done (2026-12-22, release 1.227.6).** `web/tools/data/split-40kdc.mjs`; chunks in `web/packages/data/src/40kdc/chunks/`. The loader is selected by the package's `imports` entry `#40kdc-raw` (conditions `browser`/`default`) rather than an `exports` subpath, so it is not public API. Gates: RAW_DATA `sha256` (canonical `e8983a5c…c53e`, key-ordered `ef2ee0b6…9803`) and `DATASET_VERSION` 1.4.5 equal before and after, checked by the splitter itself and by importing the old and new bundles in Node. Builder (53), calc (599), terrain (78) and parser (99) unit suites pass, and so do the builder e2e (6 scripts), calc e2e fast (962), terrain offline and both upgrade tests. First load, A/B interleaved, Pixel 7, 8 runs each, on a shared machine with load 7–12: calc cold median 1101 vs 1240 ms (0.89x), builder 761 vs 933 ms (0.82x). Calc warm (SW) is about 0.7x with `calc-first-load.mjs`. Embedding the data in JS was slower than fetching JSON and parsing it with `Response.json()`. `check-dist` asserts that the chunks ship and are reached. `test:tools` runs `split-40kdc --check`.

### S11 (optional tail, each its own commit)

- **Vitest conversion.** Codemod `node:test` → `vitest`, keeping `node:assert/strict`. Config: `pool:'forks'`, `isolate`, `testTimeout: 600000` (calc-layoutcopy takes 94 s). Gate: identical counts and wall time ≤ 1.2× `node --test`; otherwise keep `node --test` and say so.
- **`minify: true`** (then whitespace-only if names matter), verified by parity shots, full e2e and the check-dist log-string check.
- **npm `three@0.187.0`** in place of the vendored subset, gated by the 3D and AR e2e.

**Estimate:** S0–S9 is about 8.5–10 sessions. With S10 it is about 10–11. The plan budgets 4–6 for all of Phase 0 including spikes (moves 2–3 plus CI 0.5). The extra goes to the safety net (S1–S4) and test moves. **Q4.**

---

## 8. Behaviour-change watchlist

1. **Server:** asset-like misses return 404, not builder HTML with 200 (S3). HEAD returns 200 (was 405). Hashed `/assets/` files are `immutable`. `.webmanifest` is `no-cache` (was 1 day). New MIME types. `STATIC_DIRS` precedence.
2. **URLs that disappear:**
   - `/terrain/*.mjs` (S6) and `/calc/*.mjs` (S7);
   - `/js/vendor/three-calc.mjs` (S7: step 7a `git mv`s it into `@w40k/three-calc`; nothing in `server/public` loads it, and `/js/vendor/three-LICENSE.txt` stays);
   - `/js/builder/*`, `/js/lib/*`, `/js/vendor/40kdc-data.mjs` and `/js/parser.test.js` (S8).

   Only tests used them; `__calc.mod` replaces those uses. **URLs kept:** `/`, `/calc/`, `/terrain/`, the 301s, `/js/parser.js`, `/js/vendor/three-LICENSE.txt`, `/css/style.css`, manifests, icons, `/calc/ar-test.html`, `/calc/events/*.json`, `/calc/sw.js`, `/terrain/sw.js`. `/css/style.css` becomes a hashed asset referenced from the HTML; the old URL is not requested any more.
3. **Service workers:**
   - logic and cache prefix are identical;
   - SHELL is now hashed chunks (about 10–15 files instead of 85 or 18);
   - terrain no longer caches `/calc/*`, and calc no longer caches `/js/*`;
   - each move ships a version bump;
   - from S9, unchanged chunks are copied, not re-downloaded;
   - a stale page that lazy-loads a deleted chunk now hits `vite:preloadError`, which shows the banner or reloads (new UI on a failure path).
   - **(A3)** A code change shipped with no changelog bump now reaches installed users, because the SHELL changes and so do the SW bytes. Today it never does. Those users see the update banner, but the version number does not change. Stale hashed entries are pruned on activate.
4. **Builder:** reloads once on `vite:preloadError` (the draft is in localStorage). With immutable hashed assets, the 40kdc data is HTTP-cached instead of re-downloaded on every visit (today it is `no-cache` with no validators).
5. **Module graph:**
   - bundled into a few chunks; Vite adds `modulepreload` links and `crossorigin`;
   - the inline boot script becomes an entry chunk; `#boot` removal and the import-failure message are unchanged, but the message cannot show if that entry chunk itself fails to load;
   - stack traces name chunks;
   - order is kept by normal ES module order (`strictExecutionOrder` is off from S7, see D13) and asserted through the `[calc]` log order and the termagant check.
6. **Worker:** 12 call sites → 1 hashed ES worker chunk.
7. **CSS:** one extracted hashed file, not minified. `@media print`/`@page` untouched; the print e2e checks the PDF.
8. **Size:** shared code is duplicated per app; the builder and calc each have a 40kdc chunk at a different URL, so a user of both downloads it twice, once. `minify:false` re-prints data literals (+10–15% gzip).
9. **Version:** comes from the changelog head at build time (same value). Godot-only releases still update the calc and terrain SWs, as today.
10. **New global:** `window.__calc.mod`. The `__calc`, `__terrain`, `__arg` and `__builderImporters` hooks are unchanged.
11. **Deploys:** gated on CI, with post-deploy smoke and auto-rollback. Also triggered by `web/**` and by changelog-only commits. Runtime Node 22 from S4b.
12. **Dev and tests:**
    - `node relay-server.js` alone serves no UI after S8 without `cd web && npm run build`; it warns at boot.
    - e2e npm scripts build first. Godot `builder_e2e` stubs build first.
    - Screenshot defaults move to `web/test-results/`.
    - `npm test` in `server/` now means server-only tests (`test:builder` is the old meaning).
13. **S10 only:** RAW_DATA arrives through JSON fetch plus top-level await. It is identical by hash; boot timing changes behind the same "Loading dataset…" overlay.
14. **Unchanged:** localStorage and IndexedDB keys, share links and share_target, the hash routes, the `/api` contract with Godot, WS, the 40kdc attribution link, gzip, SQLite on a single fly machine, the GDScript files. The `.gd` "twin" path comments go stale and are fixed in Phase 7 under the Godot gate.

---

## 9. Open questions for the user

> **Answered by the user 2026-12-21:** Q1 approve all deviations (a–e). Q2 **fix the known reds first — do not quarantine, skip, `todo` or `continue-on-error` any test**; every §5.2 item is root-caused and fixed (the stale-overlay regeneration gets a changelog entry). Q3 yes, update CLAUDE.md's web-app section, in S6. Q4 accept the full design (S0–S10; S11 stays optional and is not scheduled).

1. **Approve these deviations from the plan's Phase 0 text?** Recommended: yes to all.
   - (a) An in-repo SW generator instead of vite-plugin-pwa. It keeps today's proven SW logic and can be swapped later at the same URL.
   - (b) Existing tests stay on `node --test`. Vitest conversion is the optional S11 or Phase 7.
   - (c) "Lazy-load data" in Phase 0 means stable cached chunks, so updates download only code, plus the optional 40kdc JSON split. True per-faction on-demand loading, the smaller first load, moves to Phase 1/2.
   - (d) Move order terrain → calc → builder.
   - (e) No `model`/`ui-kit` packages yet; generators stay in `server/tools` until Phase 7.
2. **Quarantine the known reds** (2 stale-overlay parity tests as `todo`, `e2e-builder` non-gating) so CI can be green now, with issues filed? Or fix them first? Regenerating the overlay is a data change that needs network and a changelog entry. Recommended: quarantine.
3. **May CLAUDE.md's "Web-app-only changes" section be updated** in S8 to cover `web/**` and the new commands (`cd web && npm run test:calc`, etc.)? The old `cd server && npm run …` commands keep working through forwarders either way. **(Amended, A27)** Ask this now and apply it in **S6**, not S8. The section scopes the exemption to "files under `server/`", and line 175 names `server/public/terrain/`. From the S6 terrain move onwards, terrain changes live under `web/`. A careful agent would then read them as outside the exemption and wait for the Godot gate, or would look for the app at a path that no longer exists.
4. **Budget:** Phase 0 is about 8.5–10 sessions (10–11 with S10), against the plan's 4–6. Most of the extra is the safety net. OK, or drop parts (for example parity shots or S10)?
5. **Device check (action, not a decision):** after the S6 and S7 deploys, open the installed Terrain and Calc PWAs once on your phone or tablet, to confirm the update banner or reload and an offline launch on a real device. No staging fly app is proposed; the CI legacy-upgrade test and the kill switch cover the rest.

---

## 10. Amendments from the critic (2026-12-21, completeness review against the 5 maps and the repo at `6f5cdbf`)

Each item below is patched inline at the place it applies, marked **(Amended, A<n>)** or **(A<n>)**. Every claim was checked by grep or by reading the file. No code was run beyond reads.

| # | Gap | Where patched | Severity |
|---|---|---|---|
| A1 | The relay chose its roots once at boot, so a `web/dist` built after boot was never served. That happens in `run_scenarios.sh` (relay first, builder stub's `ensure-built` second) and in local dev. | §3.1 | high (Godot builder_e2e after S8) |
| A2 | `swPlugin`/`check-dist` used the `outDir` captured in `appConfig`. `build:release-fixture`'s CLI `--outDir` would write the 9.9.9 `sw.js` into the real `dist/calc`. | §2.2 | high |
| A3 | A code release with no changelog bump keeps the same cache name, so old hashed chunks pile up in it. Fixed by pruning `./assets/*` entries not in SHELL on activate. Also a watchlist item. | §4.1, §8.3 | medium |
| A4 | "SHELL equals files" is tautological. The crawl must prove that every referenced URL exists and stays in scope. | §4.4 | medium |
| A5 | Hidden sourcemaps of the 40kdc chunk (`sourcesContent`) can break the 15 MiB rule and add about 25 MB to the image. | §4.4, §3.3 | medium |
| A6 | The stability double-build must never write `dist`. | §4.4 | low |
| A7 | At S4a, `npm run build` does not exist yet, and `COPY --from=web …/dist` fails when `dist` is missing. | §3.3 | high (S4a image build fails) |
| A8 | Codemod table gaps: `../tools/data` (3 sites); `calc-packs` and `e2e-calc` event-pack paths (`public/`, not `src/`); the static `../../scripts/...` URL; 17+ screenshot defaults; `relay-server.js` spawn paths. | §5.4 | medium |
| A9 | The forwarders dropped 15 `test:e2e:calc:*` scripts, `default-list` and `audit:calc-choice`. `test:e2e` changes meaning. Generators now need `web/node_modules`. | §5.5 | medium |
| A10 | CI never ran the `@w40k/engine` tests (the app-only glob). `parser.test.js` was missing from the pre-move unit job. | §5.6 | medium |
| A11 | The e2e job did not install `server/` (relay) or `web/` (playwright, `@w40k` symlinks) deps. | §5.6 | high (e2e job fails) |
| A12 | Same concurrency group for the push run and the `workflow_call` run of web-ci, so the deploy's CI can be cancelled and the deploy skipped silently. `deploy-server` had no serialisation. | §5.6 | high |
| A13 | The smoke did not check the version or that the generated SW is served. | §5.6 smoke | medium |
| A14 | The facades break boundary rule 1, so lint fails from S6. | §2.5 | medium |
| A15 | `ensureBuilt` stamp: missing inputs (facade targets, vite tools, lockfile). Concurrent builds race. `rm -rf dist` under a running relay. | §3.2 | medium |
| A16 | `run-e2e` glob ran `e2e-calc` twice (through `-parallel`). Port blocks for the parallel children. | §3.2 | medium |
| A17 | From S2 the harness is imported by the Godot-run builder scripts, so it must be builtins-only and honour `E2E_BASE`. | §3.2 | high (Godot CI) |
| A18 | S1, S2 and S4 are not disjoint (`web-ci.yml`, `deploy-server.yml`, `server/package.json`). | §7 parallelism | low |
| A19 | Generator-idempotence baseline (S7 and S8 verification depends on it). `legacy-ref` must be a full SHA on `origin/main`, refreshed at S6 and S7. | S0 | medium |
| A20 | S1 used `smoke.sh`, which was created in S2. The builder glob would pick up `static.test.mjs`. Narrow the deploy path filter. | S1 | medium |
| A21 | The docker-smoke command must switch to root context in S4a. | S4a | medium |
| A22 | `gen-event-pack` and `gen-calc-wahapedia` import calc modules, and those imports were only updated in S8. They are broken between S7 and S8. The `ARENA_OLD` path. | S7 | medium |
| A23 | The `three-LICENSE.txt` copy into the not-yet-built `apps/builder` (S7) would not be served. | S7 | low |
| A24 | The S7 expected count "619" is wrong: the right figure is 620 − 7 − 3 + dist-contract. | S7 | low |
| A25 | `scenarios.yml` still ran `npx playwright install` from `server/` after server drops playwright. Cache key. `.dockerignore` cleanup. `scripts/40kdc` must use relative paths. | S8 | high (Godot CI) |
| A26 | The S8 verify `node generate-armies.mjs --help` cannot pass (the package is not installed, and `--help` is not an option). Run with no arguments, it rewrites all of `40k/armies/*.json`. | S8 | high (destructive verify) |
| A27 | The CLAUDE.md "Web-app-only changes" wording goes stale at S6, not S8. | Q3 | medium |
| A28 | The upgrade test should also update through navigation, not only through `reg.update()`. | S6d | low |

### Checked and found already covered (no change)

- **Godot couplings.** The only `40k/` references are:
  - the 4 scenario JSONs, `_schema.md`, `run_ork11e_builder_cloud.sh` and `coverage.json`, all handled by the D8 stubs;
  - 2 `.gd` comments;
  - a comment in `test_sw11e_codex_data.gd`;
  - a `team_name` string in `40k/armies/sw11e_gw_import_2000.json`.

  No GDScript fetches `/calc/`, `/terrain/`, `/js/` or `/css/` URLs. `MainMenu` opens `/` only.
- **`.claude/` hooks and scripts** reference no server paths or npm commands.
- **Favicon.** Calc and terrain link `./icon-192.png` and the builder uses a data URI. So the new 404 rule does not create `/favicon.ico` console errors, and `e2e-calc` already filters "Failed to load resource".
- **Workers.** All 12 worker sites are the literal `new Worker(new URL('./worker.mjs', import.meta.url), …)` pattern, which Vite detects.
- **In-page imports.** `e2e-calc` has 44 occurrences of `import('/calc/…')` on 38 lines, across exactly the 14 modules listed for `__calc.mod`. `save-to-calc` adds `adapter` and `boardview`.
- **Cross-app e2e.** No builder or calc e2e navigates to another app's URL, so partial moves do not strand them.
- **`fly.toml`** has no `[[statics]]` and no build args. `--config`/`--dockerfile` overrides suffice; this is still to be proven with `--build-only`, as the design says.

### Not resolved here (needs a decision or a run)

1. **Whether `.dockerignore`'s `*` plus nested `!` re-includes behave the same on Fly's remote builder as on local BuildKit.** The S4a verify (context under 30 MB, build passes) is the test. I did not run it.
2. **Whether the `codex-11e`, orks and custodes generators are idempotent at HEAD.** The parity test already says `codex-11e-datasheets` is stale. A19 makes S0 measure this. Until then, the S7 and S8 `git diff --exit-code` checks may be red for pre-existing reasons.
3. **Cost of adding `web/**` to the `scenarios.yml` triggers (S8).** Every engine or spike commit would start the Godot scenario workflow; its windowed-changed job picks scenarios by `covers` tag, so the extra cost is mostly setup. Consider narrowing to `web/apps/builder/**`, `web/packages/{builder-core,data}/**` and `web/tools/e2e/**`. This is a judgement call, left to the implementer.
4. **The relay's memory on the 256 MB Fly VM.** It now gzips two 11.4 MB 40kdc copies (builder and calc chunks) on the first requests after each cold start. I have not measured this. Build-time precompression would remove the cost; it is not in the Phase 0 scope.
5. **Old docs that name `server/public/...` paths** (`server/README.md`, `docs/TERRAIN_*`, `docs/40KDC_TERRAIN_MIGRATION_SPEC.md`, several `.llm/*.md`, `bundle-browser.mjs` and other generator header comments) go stale. Only `server/README.md` and the generator headers are in scope (S8); the rest is history.
