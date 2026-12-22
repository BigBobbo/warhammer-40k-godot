# web/ — Godot-to-web migration workspace

Plan: [`.llm/web-migration-plan.md`](../.llm/web-migration-plan.md). Phase 0 (app move: [`.llm/phase0-workspace-design.md`](../.llm/phase0-workspace-design.md)) brings the Army Builder (`/`), Combat Calc (`/calc/`) and Terrain Setup (`/terrain/`) into `apps/`, built with Vite into `dist/`, which the relay serves. Until each app has moved (terrain → calc → builder), it is still served from `server/public`.

Requirements: Node ≥ 22.18 (runs `.ts` directly via type stripping — use erasable TypeScript only: no `enum`, no parameter properties, no `namespace`; import with explicit `.ts` extensions).

```bash
cd web && npm ci
npm test                  # every workspace's tests (packages, apps)
npm run lint              # ESLint (tools/**, *.ts) + the import-boundary check (tools/check-boundaries.mjs)
npm run typecheck         # tsc -b over the projects in tsconfig.json
npm run test:tools        # tests of the build tooling below
npm run build             # one Vite build per app into dist/, then check-dist
npm run test:e2e          # build if stale, then every apps/*/e2e script (tools/run-e2e.mjs)
```

## Apps, build and dev workflow (Phase 0)

- **Dev:** run the relay on :9080 (`cd server && npm start`) and `npm run dev:<app>` here (`dev:builder` :5173, `dev:calc` :5174, `dev:terrain` :5175). `/api` is proxied to the relay; no web app uses WebSocket. Dev serves no service worker: `register('./sw.js')` 404s, and the apps already `.catch()` it and warn.
- **Links between apps and the full PWA need the build:** `cd web && npm run build`, then open the relay on :9080 (from Phase 0 S3 it serves `web/dist` first and `server/public` for what has not moved yet).
- **Version:** one source, the newest release in `40k/data/version_history.json` (`@w40k/version`). A release edits only the changelog; the bundles and service workers pick it up at build time.

| Path | What |
|---|---|
| `tools/vite/app-preset.mjs` | Shared Vite config (`appConfig({ app, base, outSub, sw, devPort, inputs })`): root `apps/<app>/src`, `publicDir` `apps/<app>/public`, output `dist/<outSub>`; no minify, ES worker, `strictExecutionOrder`; data modules and three in stable chunks of their own |
| `tools/vite/version-plugin.mjs` | Stubs `version_history.json` to `{releases:[{version}]}` in bundles (`W40K_VERSION_OVERRIDE` for the release fixture only) |
| `tools/vite/sw-plugin.mjs`, `sw-template.js`, `killswitch-sw.js` | Writes `sw.js` per app after the build: today's SW logic, `CACHE = 'w40k-<app>-<version>'`, `SHELL` = every built file; `PWA_KILLSWITCH=<app>` writes the kill switch instead |
| `tools/build-all.mjs` | `npm run build`: builder → calc → terrain (the apps that exist) into `dist.tmp/`, check-dist, then swapped over `dist/` |
| `tools/check-dist.mjs` | Post-build checks: SW cache name and SHELL, a crawl from `index.html` (every referenced file exists, is in SHELL, stays in scope), byte-identical public files, manifest, one calc worker, version literal, debug-log strings, 40kdc attribution, 15 MiB limit, no legacy module URLs; size table |
| `tools/build-release-fixture.mjs` | `npm run build:release-fixture`: the calc as release 9.9.9 into `dist-next/calc` (e2e release test), plus the data-chunk name stability check |
| `tools/check-boundaries.mjs`, `tools/strangler-facades.json` | Import rules: no relative import out of an app/package, no `/js/` or `/calc/` module URLs, no package → app or app → app imports, no `server/public` outside the listed facades, builder-core only through `@w40k/builder-core/*` |
| `tools/e2e/ensure-built.mjs`, `build-stamp.mjs` | Rebuild `dist/` when a content hash of its inputs changed (lock file against concurrent builds) |
| `tools/run-e2e.mjs` | Runs `apps/*/e2e/*.mjs` with fixed ports (`E2E_PORT = 20000 + 10·i`), builder scripts serially, logs in `test-results/e2e/` |
| `packages/version/` | `@w40k/version`: `APP_VERSION` from the changelog |

## Engine and spikes

| Path | What | Status |
|---|---|---|
| `packages/engine/src/rng/` | `GodotRng`: bit-exact port of Godot 4.4 `RandomNumberGenerator` (PCG32: `seed`, `randi`, `randi_range`, `randf`, `randf_range`) and `godotHash` (Godot `hash()` for int/float/bool/String/Array) | Spike (b): **pass** — 47/47 parity checks against Godot output |
| `packages/engine/src/rng/seeds.ts` | `SeedSource`: Godot's seed factories (`rng_for_action`, `make_rng`), incl. the test-mode shared counter that benchmark games use (plan §2.3 rule 3, transition decision) | Reproduces the recorded first-turn roll-off of a real Godot game |
| `packages/engine/src/state/` | Canonical state serialization + hash matching Godot | Spike (c): **pass** — 38/38 Godot state hashes recomputed |
| `packages/engine/src/state/schema.ts`, `serializer.ts`, `migrations.ts` | Game-state types (Godot shape: px, int enums, float32 Vector2) and `.w40ksave` load/save as Godot's load path (gzip+base64, migrations 1.0.0→1.3.0, SAVE-18 repairs, Godot's own number parsing) | Phase 1: 828/828 fixtures load with Godot's state hash; 37 edge cases match; Godot loads TS saves (`test/save-parity.test.ts`, oracle `40k/tools/parity/export_save_goldens.gd`) |
| `packages/engine/src/core/` | Action pipeline (Phase 1 item 1.3/1.8): Godot's `{op,path,value}` diff applier with its quirks + exact undo (`diff.ts`), validate → process → apply → action_taken → completion cascade (`pipeline.ts`), phase machine and turn order as functions over an injected `PhaseRegistry` (`phase-machine.ts`, `turn-order.ts`), events as result fields | `test/diff-goldens.test.ts`: 3155 Godot diffs of a full game reproduce all 940 step hashes, undo returns to the start, 38 edge cases match Godot's applier (oracles `40k/tools/parity/export_diff_goldens.gd`, `export_diff_semantics.gd`); `test/core-pipeline.test.ts` |
| `packages/engine/src/replay/` | Replayer: steps replay bundles (v1; provisional v2) and diff goldens through the registry, stops at the first unported/diverging step with `{index, action type, phase, reason}` (incl. `unported_rule`, `rng_counter_mismatch`). Engine mode seeds from the bundle's test seed, reproduces Godot's token loadout stamping (UI write into hashed state, `godot-ui-effects.ts`; `--no-ui-effects`), and `--assist-residuals=DIFF_GOLDENS` applies Godot's recorded hidden writes for diagnostics. CLI: `npm run replay -w @w40k/engine -- [--mode=engine\|recorded] FILE...` | asym-1001 and every batch bundle in engine mode: the state hash matches through every setup phase (Ork/Custodes setup hooks registered, `src/codex`); the extended hash stops entering REDEPLOYMENT on `mission_manager.objective_control_state` (MissionManager objective wiring, not ported here). With `--assist-recorded=mission_manager.objective_control_state` (diagnostic: take that path from Godot's recording) all 19 games reach COMMAND, the first unported phase. Recorded mode replays all 876 actions / 64 phase changes hash-exact (`test/replay.test.ts`) |
| `packages/engine/src/phases/base.ts`, `services.ts`, `setup/` | Checklist 2.9: BasePhase helpers (phase_state sections, persistent RNG state, codex enter/exit sites), the setup phases (Formations, Roll-off, Deployment, Redeployment, First-turn roll-off, Scout) as `PhaseHandler`s, GameState setup queries, placement geometry, TS new-game init (`newGameState`: `board.layout_source`, `board.card_data_version`). Ports for not-yet-ported managers (CharacterAttachmentManager / TransportManager / FactionAbilityManager, Godot names) throw `UnportedRuleError` | `test/setup-phases.test.ts` (asserts of the 8 Godot tests of the 2.9 row), `test/new-game.test.ts` (full setup flow; hash unchanged by the board fields), replay above |
| `packages/engine/src/geometry/` | Bit-exact port of Godot measurement, bases, coherency, engagement, polygon/LoS helpers (float32 Vector2 maths, GDScript NaN min/max/int) | 38/38 parity tests (7,839 cases) + 40/40 fuzz tests (9,457 cases) against `40k/tools/parity/export_geometry_{goldens,fuzz}.gd` |
| `packages/engine/src/compat/` | Godot core semantics: `sort_custom` (unstable introsort, exact tie order), `Array.sort`, rounding, int division/posmod, `snapped`, `str()`/`%`-formatting/`String.num`, Dictionary order, float32 Vector2 (`f32.ts`) | `test/compat-goldens.test.ts`: 1,469 sort cases / 17 game comparators, ~900 format strings, 5,329 string compares, all bit-exact (oracle `export_compat_goldens.gd`) |
| `packages/engine/src/engine/`, `src/codex/`, `src/phases/state.ts` | Injected engine context (data, seeds, settings, logger, memo; no globals), typed events, codex hook registry (679 Godot call sites, generated by `scripts/gen-codex-hooks.ts`, no-op by default), `phase_state` types + defaults for all 240 phase-local Godot vars (`scripts/gen-phase-state.ts`) | Generator `--check` tests; pipeline output unchanged with empty registry. Hook neutral values partly ASSUMED/NOT DERIVED (see `neutralFrom`) |
| `packages/engine/src/codex/` (3.1, 3.2/3.3 setup part) | `common.ts` (OrkCodexCommon + CustodesCommon + generic SWCommon, per-codex adaptors `ORK_COMMON` / `CUSTODES_COMMON`), `dispatcher.ts` (generic `CodexDispatcher`: the plug-in interface for faction stratagems; Ork/Custodes group registries, SW/SM registry-only from Godot's dump), `ledgers.ts` (`phase_state.codex`), `orks/`, `custodes/` (hooks from game start to the first Command phase entry), `register.ts` (`registerCodexModules`: Godot call order per hook; the replay context uses it) | `test/codex-framework.test.ts` (registry asserts of `test_ork_codex_framework` / `test_custodes_codex_framework`, registries = Godot's dump, Waaagh! Effigy = bundle g04 phase diff), replay row above |
| `packages/engine/src/data/` | Data layer: leader pairings, deployment zones, 47 terrain layouts, 11e mission cards, ability effects, stratagems (35 factions), loadout resolver, army-list loading (17 armies). CSV/JSON pre-built into `src/data/generated/` (`npm run build:data`) | Deep-equal to Godot's loaders in memory (`export_data_goldens.gd`); gaps in `src/data/README.md` |
| `packages/engine/src/missions/` | Mission core (item 2.3): objectives, objective range, model/unit OC, control/contested/sticky, kills, primary VP caps; writes as Godot-path diffs under `mission_manager` | `test/objective-goldens.test.ts` (147) vs `40k/tools/parity/export_objective_goldens.gd`: 91 cases incl. all 45 11e layouts, bisected range thresholds |
| `packages/engine/src/rules/transports.ts`, `attachments.ts`, `disembark-move.ts` | Transports + character attachments (item 2.5, non-damage half) | `test/transports-attachments.test.ts`: 123,987 queries + 5,058 writes exact vs `export_transport_attach_goldens.gd` |
| `packages/engine/src/{weapons,rules,effects,attack}/` | Rules leaf kernels (checklist 2.1): weapon catalog / keyword predicates / AbilityRegistry / stat parsing (`./weapons`); dice, model stats, Attached units, unit abilities, thresholds, modifier ledger + stack, hit/wound modifiers, 11e attack keywords, injected `WeaponDeps`/`UnitDeps`/`EngagementDeps` + `defaultRulesDeps` (`./rules`); effect primitives (`./effects`); per-die attack evaluation + gathering (`./attack`). One copy per Godot function; table in `src/weapons/README.md` | `test/rules-kernels.test.ts` + `weapons-gut-ports.test.ts` (oracle `export_rules_kernels_goldens.gd`, 380 GUT asserts) and `effects-modifiers-goldens.test.ts` / `attack-goldens-thresholds.test.ts` (Godot-recorded deps); both suites pass against the one thresholds / parsing copy. EngagementDeps not ported (2.2 / 2.7) |
| `spikes/pixi-board/` | PixiJS vs SVG board performance (`npm run bench`, results in `bench-results.md`) | Spike (a): **SVG chosen** (60 fps on all emulated profiles); PixiJS unmeasured on a real GPU |

## Regenerating the Godot reference values

```bash
export PATH="$HOME/bin:$PATH"
godot --headless --path 40k --script res://tools/parity/export_rng_goldens.gd -- "$PWD/web/packages/engine/test/fixtures/godot-rng-goldens.json"
```

Godot's `JSON.stringify(..., full_precision=true)` prints 15 significant digits. That identifies float32 values (what `randf` returns) exactly, but not every double.
