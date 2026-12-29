# Web testing methodology

The web counterpart of `40k/tests/TESTING_METHODOLOGY.md`. Until Phase 8, Godot
is the oracle: the web port is "right" when it reproduces Godot's output exactly
(goldens and replays). After Phase 8, the committed goldens are the oracle.

All commands are run from `web/` unless a `cd` is shown. Node must be >= 22.18
(it runs `.ts` directly). Run `npm ci` once.

## Rules (carried over from the Godot methodology)

- **Never weaken a test to make it pass.** Do not lower a baseline, `skip`,
  `todo` or delete a test, and do not loosen an assertion. The per-suite counts
  in `tools/test-baseline.json` may only go up, and CI's `guard` job enforces
  this (`tools/test-count-guard.mjs`).
- **Do not hand-pick goldens.** Regenerate them from Godot with the exporter
  (below) and commit what it writes.
- **A harness limitation is a claim until you have reproduced and root-caused
  it.** If a call returns something unexpected, read the handler first.
- **A stubbed check is partial.** If you set state by hand instead of driving
  the real flow, say so, and then drive the real flow.
- **A screenshot is evidence only if it shows the effect** (see
  [Screenshots](#screenshots)). A screenshot alone is never the whole proof.

## 1. The gate for every change

| Check | Command |
|---|---|
| Types | `npm run typecheck` (= `tsc -b && tsc -b tsconfig.e2e.json`) |
| Lint and import boundaries | `npm run lint` |
| Package unit suites (what CI runs) | `npm test -w packages --if-present` |
| App unit suites | `npm run test:unit` (or `test:builder`, `test:calc`, `test:terrain`) |
| Tools | `npm run test:tools` |
| Build | `npm run build` (ends with `tools/check-dist.mjs`) |

One package: `npm test -w @w40k/engine` (or `@w40k/ai`, `@w40k/new-ai`, `@w40k/sim`, `@w40k/whatif`,
`@w40k/board`, `@w40k/ui-kit`, `@w40k/net`, `@w40k/game-test`, `@w40k/game`).
Each runs `node --test "test/**/*.test.ts"`. One file:
`cd packages/engine && node --test test/attached-index.test.ts`.

`@w40k/new-ai` plays six whole games (3 boards, both armies in both seats) under its own referee
(`test/support/referee.ts`), which re-checks every deployment, move, shot, charge and fight from the published
rules, apart from the engine. One game by hand: `cd packages/new-ai && node scripts/games.ts A custodes 1`.

### Debug and assertion env vars

| Var | Effect |
|---|---|
| `W40K_OWNED_FREEZE=1` | Deep-freezes owned values when stored, so an in-place write throws. Also turns on `W40K_ATTACH_INDEX_CHECK`. Rule: fix the writer, never the gate (`.llm/owned-freeze-gate.md`). |
| `W40K_ATTACH_INDEX_CHECK=1` | Checks every indexed attached-unit lookup against a full scan (`engine/src/rules/attached.ts`). |
| `W40K_ASSERT_HET=1`, `W40K_ASSERT_PAIRSCAN=1` | Targeting / visibility cache assertions; print a summary at exit. |
| `W40K_SIM_DEBUG=1` | Sim debug logging. |
| `UPDATE=1`, `UPDATE_SNAPSHOTS=1` | Rewrite the board SVG / ui-kit snapshots. Review the diff before committing. |

The owned-freeze gate:

```bash
cd packages/engine && W40K_OWNED_FREEZE=1 node --test "test/**/*.test.ts"
cd packages/whatif && W40K_OWNED_FREEZE=1 node scripts/bench-game.ts --root orks-vs-custodes --seeds 11,12,13
```

## 2. Exactness gates (perf and engine changes)

A performance change must not change any game. Prove it with both of these:

**Bench fingerprint.** Whole AI games from a root position; the hash per seed
must not move.

```bash
cd packages/whatif
node scripts/bench-game.ts --root ironhands-vs-wolves --save /tmp/base-iw.json   # before the change
node scripts/bench-game.ts --root ironhands-vs-wolves --check /tmp/base-iw.json  # after: exit 1 on any difference
# repeat for --root orks-vs-custodes, and both again with W40K_OWNED_FREEZE=1
```

Options: `--seeds 11,12,13`, `--policy ai|legal`, `--warmup 1`. No baseline is
committed: save one on the base commit first. Profile with
`node --cpu-prof --cpu-prof-dir=DIR scripts/bench-game.ts --seeds 11`.
(Not to be confused with `npm run bench:games -w @w40k/ai`.)

**Segment survey.** Replays every committed Godot game phase by phase and counts
the segments the port reproduces exactly.

```bash
cd packages/ai
node scripts/segment-survey.ts --check --jobs 4   # exit 1 on any REGRESSION
node scripts/segment-survey.ts --only g7          # games whose file name contains "g7"
```

`--check` compares against `scripts/segment-survey.expected.json`. Gains print
as `better …`. Only rewrite the expected file (`--write`) when the coordinator
asks for it.

**Replay with the AI installed.** Replays bundles and checks every hash point:

```bash
cd packages/ai
node scripts/replay-with-ai.ts [--json] [--max-actions=N] ../engine/test/fixtures/replay/<bundle>.json.gz
npm run ai-replay -w @w40k/ai          # the AI-driven oracle over every committed bundle
npm run replay -w @w40k/engine -- FILE # engine-only replay (no AI); --mode=engine|recorded
```

## 3. Godot goldens

The parity exporters live in `40k/tools/parity/*.gd` (see its `README.md`). Each
writes JSON that the matching `web/packages/engine/test/*-goldens.test.ts`
compares exactly. Fixtures are committed gzipped in
`web/packages/engine/test/fixtures/`.

```bash
export PATH="$HOME/bin:$PATH"
godot --headless --import                 # once per fresh clone
godot --headless --path 40k -s tools/parity/export_<x>_goldens.gd -- --out=/abs/godot-<x>-goldens.json
gzip -9 -n -c /abs/godot-<x>-goldens.json > web/packages/engine/test/fixtures/godot-<x>-goldens.json.gz
```

Most exporters record the git commit and refuse a dirty tree unless you pass
`--allow-dirty` (use that only while iterating; commit goldens from a clean tree).

### Save goldens

```bash
godot --headless --path 40k -s tools/parity/export_save_goldens.gd -- --out=/abs/godot-save-goldens.json
gzip -9 -n -c /abs/godot-save-goldens.json > web/packages/engine/test/fixtures/godot-save-goldens.json.gz
```

Regenerate them after every checkpoint merge and commit only if the content
changed. Never edit a golden by hand. The edge-case and round-trip goldens
(`save-edge-cases.ts`, `save-roundtrip.ts write|merge`) are described at the top
of `packages/engine/test/save-parity.test.ts`.

## 4. Scenario harness (`@w40k/game-test`)

The Godot windowed scenarios (`40k/tests/scenarios/**/*.json`) run in-process
on the web engine:

```bash
node packages/game-test/scripts/run-all.ts                    # all of them
node packages/game-test/scripts/run-all.ts --only ork11e_     # id substring
```

It writes `.llm/scenario-runner-report.md` and
`web/test-results/game-test/scenario-runner-report.json`.

- **Outcomes:** pass, fail, blocked, unsupported, decision_cut.
- **Cut:** the first state-changing UI step with no engine binding. Nothing
  after it is played, so a pass with a cut passes only the engine prefix.
  `decision_cut` (gamepad `pad_*` steps, camera pan) is neither pass nor fail.
- **Prefix metric (the "By codex focus" table):** `run-all` groups scenarios
  by id prefix: `ork11e_` (Orks), `cus11e_` (Custodes), `sm11e_` (Space
  Marines), `sw11e_` (Space Wolves), the rest as core rules. The Orks and
  Custodes rows (pass / of which complete / of which whole) are the progress
  metric for the fixture armies; `--only ork11e_` runs one prefix.
- **Pins:** `packages/engine/test/fixtures/scenarios/expected.json` (and
  `expected-y6.json`) pin every non-pass as `{outcome, at, cause}`. The tests
  `scenarios-engine.test.ts` / `scenarios-engine-y6.test.ts` fail if a pinned
  scenario starts passing or fails at another step. When a scenario starts
  passing, re-pin it:

  ```bash
  cd packages/engine
  node scripts/scenarios-convert.ts --run --phases=6,7,9 --write-expected
  node scripts/scenarios-convert.ts --run --phases=0,1,2,3,8,10,11,13 --suffix=y6 --write-expected
  ```

  `run-all` reports how many results agree with the pins.

In the browser: `npm run test:e2e -w @w40k/game-test` runs the five scenarios
ported into `packages/game-test/scenarios/` (Chromium desktop and Pixel 7).
`-- --only <id>` takes an exact id from that folder (e.g.
`charge_declare_roll`); `-- --app` runs them against the built game app instead
of the board host. Output: `web/test-results/game-test/` (`game-test-app/`
with `--app`).

## 5. Playwright e2e

Every e2e drives the real page in Chromium (`/opt/pw-browsers/chromium`, or
`PW_CHROMIUM`) and saves screenshots.

| App / package | Command | Output |
|---|---|---|
| All app scripts | `npm run test:e2e` (= `node tools/run-e2e.mjs`) | `test-results/e2e/<script>.log`, `test-results/screenshots/<script>/` |
| One app | `node tools/run-e2e.mjs --app calc` (`--list`, `-j N`, `--no-build`, substring filters) | as above |
| Builder | `npm run test:e2e:builder-main` (and `:custodes`, `:orks`, `:codex`, `:multidet`, `:gw-import`, `:loadout-swap`) | |
| Terrain | `npm run test:e2e:terrain` | |
| Calc | `npm run test:e2e:calc` (`:fast` runs in parallel; `:<name>`) | `test-results/screenshots/e2e-shard-*.log` for `:fast` |
| Game app | `npm run test:e2e -w @w40k/game` (`:custodes`, `:reroll`) | `test-results/game/` |
| Board, ui-kit, what-if | `npm run test:e2e -w @w40k/board` / `@w40k/ui-kit` / `@w40k/whatif` | `test-results/<pkg>/` |
| New AI in the game app | `npm run test:e2e:new-ai -w @w40k/game` (`-- --only watch\|mixed\|human --board a\|b\|c`) | `test-results/game-new-ai/` |
| AI seat | `npm run test:e2e:seat -w @w40k/ai` | `test-results/ai-seat/` |
| Net | `node packages/net/e2e/board-net.ts` (also `ai-game.ts`, `human-game.ts`) | `test-results/net-board/` |

The app scripts rebuild `web/dist` first when it is stale
(`tools/e2e/ensure-built.mjs`). `run-e2e.mjs` covers only `apps/*/e2e/*.mjs`;
the game app's `.ts` e2e scripts run through their own npm scripts. After a
full run (`npm run test:e2e`), `node tools/test-count-guard.mjs test-results/e2e --only e2e`
checks every script's count against the baseline. After a partial run it
reports the scripts that did not run as `GUARD FAIL … no log`; that is expected.

### Known flake: calc `:fast` part 1 (tap timeout)

`npm run test:e2e:calc:fast` failed once (2026-12-23) with a Playwright
`TimeoutError` in part 1 (`test-results/screenshots/e2e-shard-1.log`): the tap
on `#event-coverage button.cov[data-disp="reconnaissance"][data-v="2"]`
("Reconnaissance layout B") resolved, was visible, enabled and stable, then
never completed. Conditions: the four calc parts running in parallel (`:fast`), on a cloud container
right after other e2e suites had run one after another (none ran at the same time). Run again alone, all 962
checks passed. It is reported to the calc e2e
owner; until it is fixed, a failure there is likely this flake, but do not
retry it away: record it.

## 6. The `window.__game` test hook

`apps/game/src/main.ts` installs `window.__game` (`installAppTestHost`,
`apps/game/src/ui/test-host.ts`) only in dev servers and test builds:
`import.meta.env.DEV || import.meta.env.VITE_W40K_TEST_HOOK === '1'`. A
release build (`npm run build`) folds the condition to false and leaves the
test host and `@w40k/game-test` out of the bundle. The e2e scripts set
`VITE_W40K_TEST_HOOK=1` before they build (`apps/game/e2e/run.ts`,
`custodes.ts`, and game-test's `startAppServer` in
`packages/game-test/scripts/host-server.ts`, which `reroll-reload.ts` and
`game-test --app` use). A script that builds the game itself must set it too.
(Added by AI4 `be38c4e7b`, on `claude/w40k-ai4-driver` head `de5f94683`; it
reaches this branch through the merge train.)

- API: `GameTestApi` (`packages/game-test/src/api.ts`): `getState`, `getPath`,
  `phase`, `availableActions`, `dispatch`, `lastResult`, `selectUnit`,
  `transitionToPhase`, `waitForIdle`, logs, errors, marks, screenshot regions,
  `scenarioStep`. The `App` is `__game.app`.
- `?scenario=<id>` loads a scenario's fixture. Wait for
  `#app[data-ready="true"]` before driving.
- Driver: `GameDriver` in `packages/game-test/src/playwright.ts`.
- Engine-only variant: `@w40k/engine/debug` (`installGameDebug`), documented in
  `packages/engine/docs/debug-api.md`.

Use it like the Godot MCP bridge: drive the player path with clicks first, use
`__game` to read state as a secondary check, then screenshot.

## Screenshots

Anything a player can see needs a screenshot of the **effect** in the TLDR:
take it from the running page after driving the path (the e2e scripts write
them under `web/test-results/`), not a default page or a mock-up. For changes
to existing visuals, take before and after. If a screenshot does not apply
(pure engine math, tooling), say so; if you could not take one, say what you ran
and how it failed, and report the work as unverified.

## CI

`.github/workflows/web-ci.yml`: unit (4 shards), build (lint, typecheck,
test:tools, build), smoke, docker-smoke, e2e (builder, terrain, calc shards),
upgrade, parity, guard.
