# Phase 8 prep: what web/ and server/ read from 40k/

Z1, 2026-12-24, on claude/w40k-z1-orks after cp16 (f627b6982 / f70054fc7). Inventory only: nothing is moved or
deleted here; decommissioning 40k/ is a human gate. The moves in section 3 and the sync check in section 4 are proposals.

## How this was found

- **The scan.** Every tracked file under web/ and server/ was scanned for a `40k` path. That covers both literals
  (`'40k/armies'`, `../../../../40k/…`, `REPO + '40k/…'`) and paths built in pieces (`join(ROOT, '40k', 'data', …)`).
  - Left out: comment lines, `@w40k/*` package names, `.gd` / `.tscn` source citations, *.md, generated outputs,
    fixtures and scenario JSON.
- **Spot checks.** Every runtime and build hit was read by hand, along with the Vite glob / alias / plugin sites
  (tools/vite, apps/*/vite config, `import.meta.glob`).
- **Outside web/ and server/.** The repo-root `scripts/40kdc/` generators are added in section 2, because they write
  into web/.
- **Result.** 140 reading files. Section 5 lists them all with their kind.

## Kinds

| kind | meaning |
|---|---|
| **runtime** | read by shipped code: bundled into web/dist by Vite, or read by the running relay server / Docker image |
| **build** | read by a generator whose output is committed under web/; the generator's "up to date" test re-reads 40k/ in CI |
| **test-only** | read only by unit tests / e2e / demos / dev tools to drive the web code (inputs, not expectations) |
| **Godot-oracle** | produced by or describing the Godot game, read to check the port against it: Godot saves and goldens, windowed scenarios, exams, rollout cases, Godot sources parsed by generators |

## 1. By 40k/ path

| 40k/ path | readers | kind | notes |
|---|---|---|---|
| `40k/armies/*.json` (17 files, 1.3 MB) | `web/apps/game/src/ui/data.ts` (`import.meta.glob('…/40k/armies/*.json', {query:'?url'})`) | **runtime** | built-in army lists of the web game's New Game picker, emitted as dist assets |
| 〃 | `server/relay-server.js` `ARMIES_DIR` (`/api/local-armies`, PUT), with `web/apps/builder/src/js/builder/dialogs.js` "Save to game folder (dev)" calling it | **runtime (dev-only)** | the relay *writes* builder lists into Godot's armies folder; Godot-only purpose |
| 〃 | `web/packages/ai/scripts/build-data.ts` (plan armies) | **build** | → `ai/src/data/generated/ai-data.json` (checked by `ai/test/generators.test.ts`) |
| 〃 | engine / ai / board / builder / calc tests (`data-army`, `sm11e-*`, `sw11e-*`, `transports-audit`, `weapons-gut-ports`, `damage-property`, `formations-supreme-commander`, `codex-builder-parity`, `gameformat`, `orks-not-in-11e`, `calc-gamelists`, `calc-missing-units`, `board/test/support/tables.ts`), builder e2e `e2e-orks-codex.mjs`, board demo / e2e, calc arena tool | test-only | |
| `40k/data/version_history.json` (814 KB) | `web/packages/version/index.mjs` (JSON import), `web/tools/vite/version-plugin.mjs` (`virtual:w40k-releases`; stubs the file out of the bundles), `web/tools/e2e/build-stamp.mjs`, `server/Dockerfile` (`COPY 40k/data/version_history.json`) | **runtime** + **build** | the one version / What's New source for both the Godot menu and every web app; CLAUDE.md says to edit only via fragments |
| 〃 | `version/test`, `apps/game/test/core.test.ts`, `apps/{calc,terrain}/tests/dist-contract.test.mjs`, `apps/game/e2e/run.ts`, `tools/test/{check-boundaries,deploy-paths}.test.mjs`, `tools/check-boundaries.mjs` (allow-list entry) | test-only | |
| `40k/data/tutorials/{lessons/*.json, fixtures/*.w40ksave}` (17 files) | `web/apps/game/src/ui/tutorial/lessons.ts` (two `import.meta.glob`s: the lessons as JSON, the fixtures as dist asset URLs), `web/packages/tutorial/test/tutorial.test.ts` | **runtime** (+ test) | AI2's tutorial (claude/w40k-ai2-charge-fight de70cfaeb), not on this branch yet: in the sync manifest as a *pending* reader |
| `40k/data/40kdc/*.json` (30 files, 15 MB; read: `detachments`, `enhancements`, `units`, `unitCompositions`, `wargearOptions`, `weapons`, `legacy/*_1.0.19`, `missions`, `missionMatchups`, `forceDispositions`) | `engine/src/data/army/build.ts`, `engine/src/data/loadout/build.ts` | **build** | → `engine/src/data/generated/{army-40kdc,loadout-index,loadout-legacy-weapons}.json` |
| 〃 | `server/tools/gen-calc-terrain.mjs` (missions, matchups, dispositions) | **build** | → `web/apps/calc/src/data/…` |
| 〃 | repo-root `scripts/40kdc/*` (bundle-browser, gen_*_builder_patch, extract, wahapedia-import, …) | **build** | they write 40k/data/40kdc (Godot's copy) **and** web/packages/data/src/40kdc (`40kdc-data.mjs` + `chunks/`) + `src/codex/*` |
| 〃 | tests: `ork-enhancements-11e`, `sw11e-codex-data`, `data-loadout`, `codex-builder-parity` | test-only | |
| `40k/data/army_allowlist.json` | `engine/src/data/army/build.ts` | **build** | → `generated/army-allowlist.json` |
| `40k/data/Datasheets.csv`, `Datasheets_leader.csv` | `engine/src/data/leaders/build.ts` | **build** | → `generated/leaders-pairings.json` |
| `40k/data/Stratagems.csv`, `Factions.csv` | `engine/src/data/stratagems/build.ts` | **build** | → `generated/stratagems-{core,faction}.json` (with Godot golden `engine/test/fixtures/godot-data-stratagems_core.json.gz`) |
| `40k/data/Stratagems.csv` | `server/tools/gen-calc-stratagems.mjs` | **build** | → `apps/calc/src/data/stratagems-11e.mjs` |
| `40k/data/Stratagems.csv`, `Detachments.csv` | `engine/test/sw11e-codex-data.test.ts`, `data-stratagems.test.ts` | test-only | |
| `40k/data/ai_config.json`, `ai_profiles/`, `ai_plans/` | `web/packages/ai/scripts/build-data.ts` | **build** | → `ai-data.json` |
| `40k/deployment_zones/*.json` (238 files, 8.8 MB) | `engine/src/data/zones/build.ts`, `ai/scripts/build-data.ts`, `server/tools/gen-calc-terrain.mjs` | **build** | → `generated/zones-deployment.json`, `ai-data.json`, calc data |
| `40k/terrain_layouts/*.json` (54 files, 1.9 MB) | `engine/src/data/terrain/build.ts`, `ai/scripts/build-data.ts` (names), `server/tools/gen-calc-terrain.mjs` | **build** | → `generated/terrain-layouts.json`, `ai-data.json`, calc data; `server/tools/data/terrain-11e-pdf-layouts.json` names it |
| `40k/tests/ai_combat_math_known_divergences.json` | `ai/test/damage-property.test.ts` | test-only | |
| `40k/tests/fixtures/*.json` (14) | `engine/test/ork-{abilities,enhancements}-11e.test.ts` | test-only | rosters |
| `40k/tests/saves/*.w40ksave` (269, 9.4 MB) | ~45 engine / ai / board / ui-kit / whatif tests; the scenario harness (`engine/test/support/scenarios/harness.ts`); `game-test/scripts/host-server.ts` + tests (serve fixtures to the app); `apps/game/e2e/{shooting,fight,reactive-stratagems}.ts`; `engine/scripts/gen-fixture-unit-order.ts` | **Godot-oracle** | Godot-written saves; the save goldens / parity tests pin TS loads to Godot |
| `40k/saves/` (gitignored copies) | scenario harness, game-test host, game e2e `shooting.ts` (fallback dirs) | Godot-oracle | run_scenarios.sh copies fixtures here |
| `40k/tests/scenarios/**` (1291 files, 52 MB) | `engine/scripts/scenarios-convert.ts` + `scenario-harness-*` / `scenarios-*` tests, `game-test/scripts/{run-all,cuts-doc}.ts` (+ package.json script), `ai/test/{suggestion-goldens,fight-available-godot-view}`, `ui-kit/test/stratagem-panel`, `game-test/test/scenario-charge-move`, `engine/test/{fight-no-targets-autoend,support/fight-offers}` | **Godot-oracle** | Godot windowed scenarios replayed headless |
| `40k/tools/parity/fixtures/*` (39) | `engine/test/{objective-goldens,missions-core}.test.ts`, `gen-fixture-unit-order.ts` | Godot-oracle | |
| `40k/tests/exams/*.json` (15) | `ai/test/support/exam-harness.ts` (+ charge / movement exams over tests/saves) | Godot-oracle | |
| `40k/tests/rollout_cases/**` (2063 files, 41 MB) | `whatif/scripts/e2e.ts` | Godot-oracle | |
| `40k/tests/run_*.sh` | `web/tools/ai-lab/{bench.ts,run-ai-benchmark.sh}`, `tools/test/ai-lab.test.mjs` | Godot-oracle | drive Godot itself |
| Godot sources: `40k/scripts/**/*.gd`, `40k/phases/*.gd`, `40k/dialogs/*.gd`, `40k/autoloads/*.gd` | `engine/scripts/gen-codex-hooks.ts` (+ `context-hooks.test.ts`), `gen-phase-state.ts` (+ `phase-state.test.ts`), `ai/scripts/gen-params-defaults.ts`, `board/scripts/gen-ai-glossary.py`, `ui-kit/test/{ui-kit,settings}.test.ts`, `ui-kit/demo` | **build (Godot-oracle source)** / test | generators that parse Godot code; their outputs are committed and their "up to date" tests read the .gd |
| Godot user data `~/Library/Application Support/Godot/app_userdata/40k/player_id.txt` | `server/relay-server.js` (`/api/game-player-id`) | **runtime (dev-only)** | not a repo path: lets the local builder share the desktop game's cloud player id |

## 2. What decommission breaks, by kind

- **Runtime:** 3 paths.
  1. `40k/armies/*.json`, bundled into the web game.
  2. `40k/data/tutorials/` (AI2's tutorial, on its branch): lessons and fixture saves, bundled into the web game.
  3. `40k/data/version_history.json`: the version source, also COPY'd by the Docker image.
  The relay's `/api/local-armies` write and its `player_id.txt` read only make sense alongside the Godot app.
- **Build:** 9 data sets (40kdc, army_allowlist, the leader / stratagem CSVs, Factions.csv, the ai_* files,
  deployment_zones, terrain_layouts, plus armies for the AI plans).
  - The committed generated outputs would keep working, but the generators and their "up to date" tests would break.
  - `scripts/40kdc` writes 40k/data/40kdc first and derives web/packages/data from it.
- **Test-only:** armies, tests/fixtures, a few CSV / 40kdc reads. They are plain inputs and can move with the build data.
- **Godot-oracle:** saves, scenarios, parity fixtures, exams, rollout cases, Godot sources.
  - Once Godot is gone these stop being an oracle and become frozen expectations.
  - Moving or archiving them is a separate decision. Proposal: keep them where they are until the last parity gate
    runs, then snapshot the subset the suites still need into `web/packages/godot-oracle/` (not proposed in detail
    here).

## 3. Proposed moves (runtime + build only; not applied)

One mirror root with the same relative layout as 40k/, so every reader changes by one constant and the sync check
is a plain tree compare:

    40k/<rel>  ->  web/packages/data/godot/<rel>

A package export `@w40k/data/godot-root` (a `GODOT_DATA_ROOT` path, Node-only) replaces each `join(repo, '40k', …)`
in the build scripts and tests. The Vite glob in `apps/game/src/ui/data.ts` points at
`../../../../packages/data/godot/armies/*.json` (an app → package path, which check-boundaries allows only as a
`@w40k/data/...` specifier, so expose `@w40k/data/godot/armies/*` and glob through the alias).

| 40k/ source | web copy | readers to switch |
|---|---|---|
| `40k/armies/*.json` | `web/packages/data/godot/armies/` | apps/game data.ts glob, ai build-data, the test readers |
| `40k/data/version_history.json` | `web/packages/version/version_history.json` (owned by @w40k/version, not the data mirror) | version/index.mjs, vite version-plugin, build-stamp, Dockerfile COPY, check-boundaries allow-list, the dist-contract / deploy-paths tests; the changelog-fragment tooling then writes here |
| `40k/data/tutorials/` | `web/packages/data/godot/data/tutorials/` | apps/game tutorial/lessons.ts globs, packages/tutorial test |
| `40k/data/40kdc/` (only the files listed in §1, or the whole dir: 15 MB) | `web/packages/data/godot/data/40kdc/` | engine army/loadout build, gen-calc-terrain, scripts/40kdc (it already writes web/packages/data/src/40kdc; it would read/write the mirror instead of 40k/) |
| `40k/data/{army_allowlist.json, Datasheets.csv, Datasheets_leader.csv, Stratagems.csv, Factions.csv, Detachments.csv}` | `web/packages/data/godot/data/` | engine leaders/stratagems/army builds, gen-calc-stratagems, the CSV tests |
| `40k/data/{ai_config.json, ai_profiles/, ai_plans/}` | `web/packages/data/godot/data/` | ai build-data |
| `40k/deployment_zones/` (8.8 MB) | `web/packages/data/godot/deployment_zones/` | engine zones build, ai build-data, gen-calc-terrain |
| `40k/terrain_layouts/` (1.9 MB) | `web/packages/data/godot/terrain_layouts/` | engine terrain build, ai build-data, gen-calc-terrain |

Not moved (runtime, dev-only): the relay's `/api/local-armies` write and `player_id.txt` read. At decommission they
are deleted rather than moved (the builder's "Save to game folder (dev)" button goes with them). That needs a human
decision.

Size of the mirror: about 28 MB (40kdc is most of it). Only the 40kdc files the builds read (about 9 MB) would
halve that, at the cost of scripts/40kdc writing two sets.

Order:
1. Add the mirror and the sync check (§4).
2. Switch the readers one package at a time (each PR: readers switched + sync check green).
3. At the decommission gate, 40k/ stops being the source: the check is turned off and the mirror becomes the only
   copy.

## 4. Proposed `check-godot-data-sync`

`web/tools/check-godot-data-sync.mjs`, run by `cd web && npm run check:godot-data` and added to `npm run lint` (as
check-boundaries is) once the mirror exists:

- **Manifest** `web/tools/godot-data-sync.json`: a list of `{ "from": "40k/<rel>", "to": "web/<rel>", "glob": "*.json" | null }`.
  - One entry per row of §3; a directory entry recurses.
  - `version_history.json` maps to `web/packages/version/version_history.json`.
- **Check**, for each entry: list the tracked files under `from` and `to`, then compare the two lists and the bytes
  (sha256) of each pair.
  - Report three kinds of problem: missing in web, extra in web, and differing (with both hashes and sizes).
  - Exit 1 on any problem, 0 when clean.
  - Byte-for-byte: no JSON normalisation and no CRLF folding, so a `git add --renormalize` slip shows up.
- **`--write`**: copy `40k/ → web/`, one way only, while 40k/ is the source of truth. Extra web files are left in place and
  reported; `--write --prune` deletes them.
- **`--reverse`**, for the decommission gate only: the mirror becomes the source, and the check reports what 40k/
  lacks.
- **Speed and CI**: under a second for about 350 files; Node built-ins only, no dependencies. In CI the web job
  already checks out the whole repo, so the check runs before the unit suites.
- **Its own test**: `web/tools/test/check-godot-data-sync.test.mjs`, with a temp tree covering same / differ / missing
  / extra and `--write`.

Also add the mirror to `tools/e2e/build-stamp.mjs` (it hashes version_history today), so an e2e rebuild follows a
data change.

## 4b. Status (coordinator decisions, 2026-12-24)

1. **Built now (manifest-only):** `web/tools/check-godot-data-sync.mjs` + `web/tools/godot-data-sync.json` (the 14
   runtime / build entries of §3, each with its readers) + `web/tools/test/check-godot-data-sync.test.mjs`
   (temp-tree cases: same / differ / missing / extra, `--write` / `--prune`, `--require-mirror`, `--reverse`, and the
   real manifest). In `npm run lint` and `npm run check:godot-data`.
   - Today no mirror is committed, so it checks that every `from` exists in 40k/ and that every reader exists and
     names the data (or `GODOT_DATA_ROOT`).
   - A reader on another branch is marked `pending` (the tutorial lessons.ts) and noted, not failed. When it merges,
     drop `pending` from its manifest entry.
   - The mirror (about 28 MB) and the reader switch are the Phase 8 change itself, after the user approves
     decommission: not done, since they would conflict with the active branches.
2. **`GODOT_DATA_ROOT`:** one export, `@w40k/data/godot-root`. It provides `GODOT_DATA_ROOT` and
   `godotDataPath(...parts)`, Node-only, and resolves to the repo's 40k/ today. Readers adopt it opportunistically
   (no mass edit). The sync check accepts a reader that names it instead of the path.
3. **AI2's tutorial reader** is added above: runtime, with `40k/data/tutorials` in the manifest.
4. **The two dev-only relay paths** (`/api/local-armies` writing 40k/armies, and the `player_id.txt` read from
   Godot's user data) are a **user decision for Phase 8**. The coordinator raises it then; they are not in the
   manifest.

## 5. Every reader (generated from the scan; kind per file)

| reader (file) | kind | 40k/ paths it names | lines |
|---|---|---|---|
| `server/Dockerfile` | runtime | `40k/data/version_history.json` | 18 |
| `server/relay-server.js` | runtime | `40k` | 848,893 |
| `server/tools/data/terrain-11e-pdf-layouts.json` | build (data file naming its 40k source; not a reader) | `40k/terrain_layouts` | 2 |
| `server/tools/gen-calc-stratagems.mjs` | build | `40k` | 23 |
| `server/tools/gen-calc-terrain.mjs` | build | `40k` | 24 |
| `web/apps/builder/e2e/e2e-orks-codex.mjs` | test-only | `40k/armies/orks.json` | 186 |
| `web/apps/builder/src/js/builder/dialogs.js` | runtime (dev-only: status text of the relay /api/local-armies write) | `40k/armies/${nameInput.value}.json` | 205 |
| `web/apps/builder/tests/codex-builder-parity.test.mjs` | test-only | `40k` | 26,449,458 |
| `web/apps/builder/tests/gameformat.test.mjs` | test-only | `40k` | 11 |
| `web/apps/builder/tests/orks-not-in-11e.test.mjs` | test-only | `40k/armies/orks.json` | 16 |
| `web/apps/calc/tests/calc-gamelists.test.mjs` | test-only | `40k/armies/${n}.json` | 8 |
| `web/apps/calc/tests/calc-missing-units.test.mjs` | test-only | `40k/armies/Orks_2000.json` | 127,128 |
| `web/apps/calc/tools/arena/run.mjs` | test-only | `40k/armies/${f}` | 15 |
| `web/apps/game/e2e/reactive-stratagems.ts` | Godot-oracle | `40k/tests/saves/ork11e_orks_reactive.w40ksave` | 38 |
| `web/apps/game/e2e/run.ts` | test-only | `40k` | 98 |
| `web/apps/game/e2e/shooting.ts` | Godot-oracle | `40k/saves, 40k/tests/saves` | 44 |
| `web/apps/game/src/ui/data.ts` | runtime | `40k/armies/*.json` | 14 |
| `web/apps/game/test/core.test.ts` | test-only | `40k/data/version_history.json` | 47,48 |
| `web/packages/ai/scripts/build-data.ts` | build | `40k, 40k/armies, 40k/data, 40k/deployment_zones, 40k/terrain_layouts` | 19,53 |
| `web/packages/ai/scripts/gen-params-defaults.ts` | build (Godot-oracle source) | `40k` | 30 |
| `web/packages/ai/test/codex-rule-ai-astartes.test.ts` | Godot-oracle | `40k/tests/saves/${name}.w40ksave` | 28 |
| `web/packages/ai/test/codex-strat-ai-astartes.test.ts` | Godot-oracle | `40k/tests/saves/${name}.w40ksave` | 26 |
| `web/packages/ai/test/custodes-fight-ai-godot-port.test.ts` | Godot-oracle | `40k/tests/saves/${name}.w40ksave` | 63 |
| `web/packages/ai/test/damage-property.test.ts` | test-only | `40k` | 63,148 |
| `web/packages/ai/test/fight-available-godot-view.test.ts` | Godot-oracle | `40k/tests/scenarios/sp/` | 19 |
| `web/packages/ai/test/formations-supreme-commander.test.ts` | test-only | `40k/armies/orks.json` | 68 |
| `web/packages/ai/test/generators.test.ts` | test-only | `40k/data` | 12 |
| `web/packages/ai/test/ork-fight-ai-godot-port.test.ts` | Godot-oracle | `40k/tests/saves/${FIXTURE}.w40ksave` | 61 |
| `web/packages/ai/test/suggestion-goldens.test.ts` | Godot-oracle | `40k/tests/scenarios/sp/` | 42 |
| `web/packages/ai/test/support/charge-exams.ts` | test-only | `40k` | 34 |
| `web/packages/ai/test/support/exam-harness.ts` | test-only | `40k` | 48 |
| `web/packages/ai/test/support/movement-exams.ts` | test-only | `40k` | 37 |
| `web/packages/board/demo/main.ts` | Godot-oracle | `40k/armies/*.json, 40k/tests/saves/*_pretrigger.w40ksave, 40k/tests/saves/shw_walker_11e.w40ksave, 40k/tests/saves/{cus11e` | 78,86,87,88 |
| `web/packages/board/scripts/e2e.ts` | test-only | `40k/armies` | 3557 |
| `web/packages/board/test/custodes-consolidate-route.test.ts` | Godot-oracle | `40k/tests/saves/${save}.w40ksave` | 19 |
| `web/packages/board/test/custodes-step-route.test.ts` | Godot-oracle | `40k/tests/saves/cus11e_c7_fight.w40ksave` | 22 |
| `web/packages/board/test/goaded-into-action.test.ts` | Godot-oracle | `40k/tests/saves/ork11e_orks_reactive.w40ksave` | 21 |
| `web/packages/board/test/hotkeys.test.ts` | Godot-oracle | `40k/tests/saves/ork11e_orks_active.w40ksave` | 47 |
| `web/packages/board/test/marked-for-death.test.ts` | Godot-oracle | `40k/tests/saves/cus11e_c5_active.w40ksave` | 17 |
| `web/packages/board/test/reactive-move.test.ts` | Godot-oracle | `40k/tests/saves/cus11e_c7_shoot.w40ksave` | 18 |
| `web/packages/board/test/shw-turbo.test.ts` | Godot-oracle | `40k/tests/saves/${name}.w40ksave` | 20 |
| `web/packages/board/test/suggest.test.ts` | Godot-oracle | `40k/tests/saves/ork11e_orks_active.w40ksave` | 19 |
| `web/packages/board/test/support/tables.ts` | test-only | `40k/armies/` | 7 |
| `web/packages/board/test/sweeping-advance.test.ts` | Godot-oracle | `40k/tests/saves/cus11e_c7_fight.w40ksave` | 16 |
| `web/packages/board/test/vision-map.test.ts` | Godot-oracle | `40k/tests/saves/ork11e_ab_fight_end.w40ksave` | 13 |
| `web/packages/engine/scripts/gen-codex-hooks.ts` | build (Godot-oracle source) | `40k/` | 27 |
| `web/packages/engine/scripts/gen-fixture-unit-order.ts` | build (Godot-oracle input) | `40k/tests/saves/, 40k/tools/parity/fixtures/` | 16 |
| `web/packages/engine/scripts/gen-phase-state.ts` | build (Godot-oracle source) | `40k/` | 18 |
| `web/packages/engine/scripts/scenarios-convert.ts` | Godot-oracle | `40k/tests/scenarios/sp/, 40k/tests/scenarios/sp/\` | 28,66 |
| `web/packages/engine/src/data/army/build.ts` | build | `40k/data/40kdc, 40k/data/army_allowlist.json` | 27,30 |
| `web/packages/engine/src/data/leaders/build.ts` | build | `40k/data` | 9 |
| `web/packages/engine/src/data/loadout/build.ts` | build | `40k/data/40kdc` | 23 |
| `web/packages/engine/src/data/stratagems/build.ts` | build | `40k/data` | 39 |
| `web/packages/engine/src/data/terrain/build.ts` | build | `40k/terrain_layouts` | 8 |
| `web/packages/engine/src/data/zones/build.ts` | build | `40k/deployment_zones` | 7 |
| `web/packages/engine/test/charge-godot-goldens.test.ts` | Godot-oracle | `40k/tests/saves/` | 43 |
| `web/packages/engine/test/charge-rule-godot-goldens.test.ts` | Godot-oracle | `40k/tests/saves/` | 33 |
| `web/packages/engine/test/context-hooks.test.ts` | test-only | `40k/` | 19 |
| `web/packages/engine/test/custodes-army-rules.test.ts` | Godot-oracle | `40k/tests/saves/cus11e_c3_custodes_active.w40ksave` | 45 |
| `web/packages/engine/test/data-army.test.ts` | test-only | `40k/armies` | 31 |
| `web/packages/engine/test/data-loadout.test.ts` | test-only | `40k/armies, 40k/data/40kdc` | 40,157 |
| `web/packages/engine/test/data-stratagems.test.ts` | test-only | `40k/data` | 33 |
| `web/packages/engine/test/fight-custodes-godot-goldens.test.ts` | Godot-oracle | `40k/tests/saves/` | 45 |
| `web/packages/engine/test/fight-godot-goldens.test.ts` | Godot-oracle | `40k/tests/saves/` | 42 |
| `web/packages/engine/test/fight-no-targets-autoend.test.ts` | Godot-oracle | `40k/tests/scenarios/sp/` | 14 |
| `web/packages/engine/test/fight-orks-godot-goldens.test.ts` | Godot-oracle | `40k/tests/saves/` | 43 |
| `web/packages/engine/test/fight-use-stratagem-context.test.ts` | Godot-oracle | `40k/tests/saves/cus11e_c5_active.w40ksave` | 23 |
| `web/packages/engine/test/missions-core.test.ts` | Godot-oracle | `40k/tools/parity/fixtures/codexfree_asym_2000_predeploy.w40ksave` | 349 |
| `web/packages/engine/test/movement-advance-game-log.test.ts` | Godot-oracle | `40k/tests/saves/ork11e_o34_active.w40ksave` | 18 |
| `web/packages/engine/test/movement-overwatch-godot-goldens.test.ts` | Godot-oracle | `40k/tests/saves/` | 48 |
| `web/packages/engine/test/movement-phase-gut-ports.test.ts` | Godot-oracle | `40k/tests/saves/ork11e_orks_reactive.w40ksave` | 347,758 |
| `web/packages/engine/test/movement-rapid-ingress-stuck.test.ts` | Godot-oracle | `40k/tests/saves/` | 31 |
| `web/packages/engine/test/movement-reroll-pause.test.ts` | Godot-oracle | `40k/tests/saves/` | 31 |
| `web/packages/engine/test/movement-rule-godot-goldens.test.ts` | Godot-oracle | `40k/tests/saves/` | 38 |
| `web/packages/engine/test/objective-goldens.test.ts` | Godot-oracle | `40k/tools/parity/fixtures/${c.source.fixture}.w40ksave` | 55 |
| `web/packages/engine/test/ork-abilities-11e.test.ts` | test-only | `40k/tests/fixtures/ork11e_ab_roster_${n}.json` | 86 |
| `web/packages/engine/test/ork-army-rules-11e.test.ts` | Godot-oracle | `40k/tests/saves/ork11e_o34_active.w40ksave` | 35 |
| `web/packages/engine/test/ork-detachments-11e.test.ts` | Godot-oracle | `40k/tests/saves/ork11e_o34_active.w40ksave` | 72 |
| `web/packages/engine/test/ork-enhancements-11e.test.ts` | test-only | `40k/data/40kdc/detachments.json, 40k/data/40kdc/enhancements.json, 40k/tests/fixtures/${name}.json` | 76,77,79 |
| `web/packages/engine/test/ork-fight-godot-ports.test.ts` | Godot-oracle | `40k/tests/saves/` | 86 |
| `web/packages/engine/test/ork-phase-code.test.ts` | Godot-oracle | `40k/tests/saves/ork11e_o34_active.w40ksave` | 88,202 |
| `web/packages/engine/test/ork-stratagem-gut-ports.test.ts` | Godot-oracle | `40k/tests/saves/` | 30 |
| `web/packages/engine/test/phase-state.test.ts` | Godot-oracle | `40k/, 40k/phases` | 21,24 |
| `web/packages/engine/test/save-load-terrain.test.ts` | Godot-oracle | `40k/tests/saves/asym_2000_postdeploy.w40ksave` | 17 |
| `web/packages/engine/test/save-parity.test.ts` | test-only | `40k/` | 141,158 |
| `web/packages/engine/test/scenario-harness-debug-log.test.ts` | Godot-oracle | `40k/tests/scenarios/sp/` | 14 |
| `web/packages/engine/test/scenario-harness-y2-classify.test.ts` | Godot-oracle | `40k/tests/scenarios/sp/` | 11 |
| `web/packages/engine/test/scenario-harness-y4-overlay-dock.test.ts` | Godot-oracle | `40k/tests/scenarios/sp/` | 20 |
| `web/packages/engine/test/scenario-harness-z1-bindings.test.ts` | Godot-oracle | `40k/tests/scenarios/sp/` | 15 |
| `web/packages/engine/test/scenario-harness-z1-ork-bindings.test.ts` | Godot-oracle | `40k/tests/scenarios/sp/` | 19 |
| `web/packages/engine/test/scenario-harness-z2-charge-move.test.ts` | Godot-oracle | `40k/tests/scenarios/sp/` | 13 |
| `web/packages/engine/test/scenario-harness-z2-charge-panel.test.ts` | Godot-oracle | `40k/tests/scenarios/sp/` | 14 |
| `web/packages/engine/test/scenario-harness-z2-drag-bindings.test.ts` | Godot-oracle | `40k/tests/scenarios/sp/` | 14 |
| `web/packages/engine/test/scenario-harness-z2-shooting-board-click.test.ts` | Godot-oracle | `40k/tests/scenarios/sp/` | 13 |
| `web/packages/engine/test/scenario-harness-z4-custodes-bindings.test.ts` | Godot-oracle | `40k/tests/scenarios/sp/` | 13 |
| `web/packages/engine/test/scenario-harness-z5-bindings.test.ts` | Godot-oracle | `40k/tests/scenarios/sp/` | 12 |
| `web/packages/engine/test/scenarios-engine.test.ts` | Godot-oracle | `40k/tests/scenarios/sp/` | 30 |
| `web/packages/engine/test/setup-available-actions.test.ts` | test-only | `40k/armies` | 353 |
| `web/packages/engine/test/shooting-godot-goldens.test.ts` | Godot-oracle | `40k/tests/saves/` | 52 |
| `web/packages/engine/test/sm11e-abilities-a.test.ts` | test-only | `40k/armies/ork11e_codex_test.json, 40k/armies/sm11e_codex_test.json` | 73,74 |
| `web/packages/engine/test/sm11e-abilities-b.test.ts` | test-only | `40k/armies` | 77 |
| `web/packages/engine/test/sm11e-abilities-c.test.ts` | test-only | `40k/armies` | 90 |
| `web/packages/engine/test/sm11e-detachments-a.test.ts` | test-only | `40k/armies/sm11e_codex_test.json` | 228 |
| `web/packages/engine/test/sm11e-formation-grant.test.ts` | test-only | `40k/armies` | 28 |
| `web/packages/engine/test/support/fight-offers.ts` | Godot-oracle | `40k/tests/scenarios/sp/` | 12 |
| `web/packages/engine/test/support/save-edge-cases.ts` | Godot-oracle | `40k/tests/saves/deployment_start.w40ksave` | 22 |
| `web/packages/engine/test/support/save-roundtrip.ts` | test-only | `40k/` | 25 |
| `web/packages/engine/test/support/scenarios/harness.ts` | Godot-oracle | `40k/saves/, 40k/tests/saves/` | 156 |
| `web/packages/engine/test/support/sm11e.ts` | Godot-oracle | `40k/tests/saves/${name}.w40ksave` | 59 |
| `web/packages/engine/test/sw11e-abilities.test.ts` | test-only | `40k/armies/ork11e_codex_test.json, 40k/armies/sw11e_codex_test.json` | 87,88 |
| `web/packages/engine/test/sw11e-codex-data.test.ts` | test-only | `40k/armies, 40k/data/40kdc/units.json, 40k/data/Detachments.csv, 40k/data/Stratagems.csv` | 24,29,61,65 |
| `web/packages/engine/test/token-stamping-panel-data.test.ts` | Godot-oracle | `40k/tests/saves/cus11e_c7_shoot.w40ksave` | 18 |
| `web/packages/engine/test/transports-audit.test.ts` | test-only | `40k/armies/battlewagons.json` | 41 |
| `web/packages/engine/test/weapons-gut-ports.test.ts` | test-only | `40k/armies/` | 40 |
| `web/packages/game-test/package.json` | Godot-oracle | `40k/tests/scenarios` | 5 |
| `web/packages/game-test/scripts/cuts-doc.ts` | Godot-oracle | `40k/tests/scenarios` | 6 |
| `web/packages/game-test/scripts/host-server.ts` | Godot-oracle | `40k/saves, 40k/tests/saves` | 19 |
| `web/packages/game-test/scripts/run-all.ts` | Godot-oracle | `40k/tests/scenarios, 40k/tests/scenarios/**/*.json` | 68,301 |
| `web/packages/game-test/test/game-test.test.ts` | Godot-oracle | `40k/saves, 40k/tests/saves` | 26 |
| `web/packages/game-test/test/room-host.test.ts` | Godot-oracle | `40k/saves, 40k/tests/saves` | 31 |
| `web/packages/game-test/test/scenario-charge-move.test.ts` | Godot-oracle | `40k/tests/scenarios/sp/` | 14 |
| `web/packages/ui-kit/demo/main.ts` | Godot-oracle | `40k/scripts` | 190 |
| `web/packages/ui-kit/test/codex-astartes-scenarios.ts` | Godot-oracle | `40k/tests/saves/${name}.w40ksave` | 47 |
| `web/packages/ui-kit/test/settings.test.ts` | Godot-oracle | `40k/${p}` | 14 |
| `web/packages/ui-kit/test/stratagem-panel.test.ts` | Godot-oracle | `40k/tests/scenarios/sp/${id}.json` | 23 |
| `web/packages/ui-kit/test/ui-kit.test.ts` | Godot-oracle | `40k/dialogs, 40k/dialogs/, 40k/scripts/` | 39,89,102 |
| `web/packages/version/index.mjs` | runtime | `40k/data/version_history.json` | 8 |
| `web/packages/version/package.json` | runtime | `40k/data/version_history.json` | 5 |
| `web/packages/version/test/version.test.mjs` | test-only | `40k/data/version_history.json` | 9,11 |
| `web/packages/whatif/demo/main.ts` | test-only | `40k` | 19 |
| `web/packages/whatif/scripts/e2e.ts` | Godot-oracle | `40k/tests/rollout_cases/r2c06/s7437_r1_p2_movement_2.w40ksave` | 151 |
| `web/packages/whatif/test/board-files.test.ts` | Godot-oracle | `40k/tests/saves/cus11e_c5_reactive.w40ksave` | 124 |
| `web/tools/ai-lab/bench.ts` | test-only | `40k` | 158,159,179,194 |
| `web/tools/ai-lab/run-ai-benchmark.sh` | test-only | `40k` | 47,49 |
| `web/tools/check-boundaries.mjs` | test-only | `40k` | 162 |
| `web/tools/e2e/build-stamp.mjs` | build | `40k` | 60 |
| `web/tools/test/ai-lab.test.mjs` | test-only | `40k` | 355 |
| `web/tools/test/check-boundaries.test.mjs` | test-only | `40k/data/version_history.json` | 23,29 |
| `web/tools/test/deploy-paths.test.mjs` | test-only | `40k/data/version_history.json` | 117 |
| `web/tools/vite/version-plugin.mjs` | build | `40k/data/version_history.json` | 10 |

Counts (as classified above, 140 files): runtime 6 (incl. 1 dev-only), build 16 (3 read Godot sources, 1 reads Godot saves, 1 is a data file), test-only 43, Godot-oracle 75.
