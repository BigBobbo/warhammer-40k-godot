# Godot MCP bridge → Playwright + `window.__game`

Plan Phase 7. In the Godot game, an agent validates a feature through the MCP bridge
(`40k/addons/godot_mcp`, a TCP bridge into the running game). The browser game uses
`window.__game` instead: a typed test API that the page installs (`@w40k/game-test`,
`web/packages/game-test/src/api.ts`). Playwright then drives that API with `page.evaluate`
(`GameDriver`, `src/playwright.ts`).

The same feature gate applies as in `CLAUDE.md`:
1. Drive the player path in the running page.
2. Assert on the state and offers.
3. Screenshot the effect.
4. Finish with `verify_delivery`, which must report PASS.

## Installing it in a game page

```ts
import { installGameTestApi } from '@w40k/game-test/api';
installGameTestApi({
  id: 'board',
  getState: () => session.state,           // live engine state (copied before it leaves the page)
  dispatch: (a) => session.submit(a),      // the UI's own submit path -> DispatchSummary
  availableActions: () => handler.availableActions(ctx, state), // PhaseHandler duck-type
  selectUnit: (id) => ui.select(id),       // same code path as a click on the token
  transitionToPhase: (n) => ...,           // optional: scenario set-up only
  regions: () => ({ board: rectOf('#board'), hud: rectOf('#hud') }),
  busy: () => animating || renderQueued,   // waitForIdle waits for false + 2 frames
});
```

- `@w40k/game-test/engine-host`: `createEngineHost(ctx, state, { onChange })` is a ready-made host over a plain `EngineContext`. The game-test host (`web/packages/game-test/host/`, an engine-only test host) uses it.
- `@w40k/game-test/scenario`: `startScenarioGame(state, scenario, data)` repeats `ScenarioRunner.gd`'s set-up:
  - `from_save` and `disable_ai`;
  - token loadout stamping;
  - the test seed;
  - the hermetic settings;
  - entering the saved phase;
  - `transition_to_phase`;
  - the Martial Ka'tah policy.

## Command map

| MCP bridge command | Browser equivalent | Notes |
|---|---|---|
| `ping`, `list_tools` | `__game.version`, `__game.host` | `GameDriver.ready()` waits for `__game` and the page's `data-ready`, and throws the page's boot error if the page failed to start. |
| `get_board_state` | `__game.getState()` / `driver.state()` | A deep JSON copy of the live engine state: phase, players (CP/VP) and units. |
| `get_current_phase` | `__game.phase()` / `driver.phase()` | `{ phase, name, activePlayer, battleRound, turnNumber }`. |
| `list_units`, `get_unit_details` | `__game.getPath('units')`, `__game.getPath('units.<id>')` | Dotted paths, the same as `expect_state` paths. |
| `get_legal_actions` | `__game.availableActions()` / `driver.available()` | The phase handler's `get_available_actions` (the `PhaseHandler.availableActions` duck-type). |
| `dispatch_action` | `__game.dispatch(action)` / `driver.dispatch(action)` | Goes through the engine pipeline the UI uses. Returns a `DispatchSummary`: `{ success, error, errors, failure, result, phaseBefore, phaseAfter, changes, events, issues }`. A throw is reported as a failed summary and an error line. Diff issues are logged as error lines, like Godot's `push_error`. |
| `move_unit_to` | `moveUnitTo(driver, unitId, { dx, dy } \| { [modelId]: [x, y] }, { mode })` (`@w40k/game-test/moves`) | BEGIN_NORMAL_MOVE / BEGIN_ADVANCE / BEGIN_FALL_BACK, one STAGE_MODEL_MOVE per alive model, CONFIRM_UNIT_MOVE; answers the Advance re-roll pause; a refused stage/confirm is undone with RESET_UNIT_MOVE (`reset: true`). See `.llm/phase7-test-hook.md`. |
| `select_unit` | `__game.selectUnit(id)` / `driver.select(id)` | The host's click path: selection highlight and unit card. `selectedUnit()` reads it back. |
| `transition_to_phase` | `__game.transitionToPhase(n)` / `driver.transition(n)` | `PhaseManager.transition_to_phase` with the current phase exiting. Scenario set-up only. |
| `advance_phase` | `driver.dispatch({ type: 'END_<PHASE>' })` | Use the offered end action (`driver.available()`). |
| `wait_frames`, `wait_seconds`, `wait_for_tweens` | `__game.waitForIdle(ms)` / `driver.idle()` | Waits until the host is not busy and 2 animation frames have passed. The engine has no timers, so a scenario's `wait_seconds` is capped at 2 s. |
| `capture_screenshot` | `driver.screenshot(path, region?)` | A Playwright PNG of the full page, or one named region from `__game.regions()`. Animations are frozen via `prepareScreenshot()`. |
| `simulate_click` (on a token / button) | `page.click(selector)` | The game-test host exposes `[data-unit]` on tokens and `#actions button.offer[data-type]` on the action list. |
| `simulate_drag`, `simulate_key_press`, joypad | `page.mouse.*`, `page.keyboard.*` | Plain Playwright input. Godot's joypad steps have no browser counterpart. |
| `get_log_path`, `read_debug_log` | `__game.logs({ since, levels })`, `__game.errors(since)` / `driver.logs()` | Collects console error/warn/log, uncaught `error` events, `unhandledrejection` events, and the engine's `logger.warn`/`logger.error` (DebugLogger). Each line has a `seq`. |
| `read_debug_log` with `since_marker` | `__game.mark(label)` returns a seq; pass it as `since` | Markers are log lines too. |
| `scene_snapshot` / `diff_snapshot` | `driver.snapshot()` then `driver.diffSince(before)` | Added, removed and changed leaf paths of the state. `phase_log`/`history` are ignored by default. |
| `verify_delivery` | `driver.verify({ expectedPhase, assertions, sinceMarker, allowErrors, lastDispatchSucceeded })` | Checks: `game.present`, `log.no_errors`, `page.no_errors` (Playwright's own console/pageerror listener), `phase`, `last_dispatch`, and `assert <path>`. Verdict PASS or FAIL. Assertions are `{ path, equals \| not_equals \| exists \| contains \| gte \| lte }` over the state, not GDScript. |
| `chain_verify` | Not ported | It is a review prompt, not a check. Answer its questions yourself against `driver.verify()` and the screenshots. |
| `execute_script` | `page.evaluate(() => window.__game...)` | Arbitrary page JS. GDScript snippets have no equivalent. |
| `get_scene_state`, `get_node_info`, `get_node_property`, `set_node_property`, `call_node_method` | Playwright locators (`page.locator('#unit-card')`, `getAttribute`, `textContent`) | The DOM is the scene tree. The engine page puts `data-*` attributes on the phase bar, unit card, tokens and offers. |
| `get_project_info`, `read_script`, `write_script`, editor commands (`play_scene`, `reload_scripts`, ...) | Not applicable | Vite builds the page; `scripts/host-server.ts` serves it. |

## Scenarios (`40k/tests/scenarios/*.json`)

`GameDriver.runScenario(scenario, { shotDir })` plays the scenario format through `__game`.

**Supported steps:**
- From Godot: `wait_seconds`, `wait_frames`, `wait_for_tweens`, `expect_state`, `expect_phase`, `expect_cp`, `dispatch_action`, `expect_action_result`, `screenshot`.
- game-test additions: `select_unit`, `expect_offered` (`match`, optional `absent`), `dispatch_offered` (pick the offer matching `match`, optionally merged with `with`, as a click in the action list) and `verify_delivery`.

**Comparisons** follow `ScenarioRunner._compare` and `_values_equal`: int and float widen, `"true"` equals `true`, and dicts compare deeply. Extra comparison keys are allowed: `contains`, `gte`, `lte`, `length`.

**Unsupported steps:** any step that drives a Godot node or input device (`click_node`, `expect_node_visible`, `execute_script`, ...). Such a step ends the run as `unsupported`; it never counts as a silent pass. Port the step to `dispatch_offered`, `select_unit` or a Playwright locator instead.

The ported scenarios live in `web/packages/game-test/scenarios/`. Each starts with the Godot steps verbatim (`ported_from`), then adds browser checks:

| Scenario | From | What it drives |
|---|---|---|
| `deployment_no_offboard` | `87_no_offboard_deploy` | A DEPLOY_UNIT with a model off the board is refused; the unit is still offered and still undeployed. |
| `movement_lock_mode` | `51_confirm_movement_mode` | BEGIN_NORMAL_MOVE, LOCK_MOVEMENT_MODE NORMAL, then a second lock is refused; the locked mode is read back. |
| `shooting_with_saves` | `383_battleshock_can_shoot` | A battle-shocked unit shoots. The sequence runs target, confirm, resolve, then the defender control lock (only APPLY_SAVES is offered), then the saves roll (ALLOCATE_SAVES, seed 42: 1 failed save, 1 casualty), then completion. |
| `charge_declare_roll` | `372_ere_we_go_charge_modifier` | DECLARE_CHARGE, then the offered 2D6 CHARGE_ROLL, then the offered Command Re-roll declined. |
| `fight_select_fighter` | `386_deadly_demise_vehicle` | END_PILE_IN for both players, then SELECT_FIGHTER; the active fighter is read back. |

Run them:
- `npm run test:e2e -w @w40k/game-test` runs Chromium on desktop (1440×900) and phone (Pixel 7). Screenshots and `report.json` go to `web/test-results/game-test/<viewport>/<id>/`.
- `npm test -w @w40k/game-test` runs the same scenarios through the same `GameDriver` with an in-process page (no browser), plus the API unit tests.

`node web/packages/game-test/scripts/run-all.ts` runs every Godot scenario through the runner in-process (no browser). It writes `.llm/scenario-runner-report.md`: pass / fail / blocked / unsupported, each with a reason class and an owner.

## The game app (`web/apps/game`)

The app installs `__game` itself: `src/main.ts` calls `installAppTestHost(app)` (`src/ui/test-host.ts`), which puts `@w40k/game-test`'s API over the game the App shows now (`createRoomHost` in `src/room-host.ts`: the hot-seat / vs-AI `LocalGame.room`, or the online host's room).

- Actions go through `Room.submit` as a seat (default: `action.player`, else the seat the room waits on). Reads come from the room's own context and state.
- The App stays reachable. `__game.app` is the App object. `__game.lines` and `__game.play` are live getters (the app's own e2e reads them). The App is also the API's prototype, so its other members still read through.
- `?scenario=<id>` loads the fixture save as a new hot-seat game after `App.start()`. The saved phase is entered (START_GAME). Then `transition_to_phase` and ScenarioRunner's katah policy run as room **system results** (`transitionRoomToPhase`, `applyRoomSystemWrites`), so connected clients apply the same writes and the hashes stay equal. Ability-card offers are suppressed unless the scenario opts in, as in `scenarioContext`.
- `#app[data-ready="true"]` marks the page as ready. `#boot-error` shows a failed boot.
- Run: `npm run test:e2e -w @w40k/game-test -- --app`. It builds the app with its own Vite config and previews it at `/game/`, with the `/fixtures/` and `/scenarios/` mounts. Output goes to `web/test-results/game-test-app/`.
- Status: 10/10 (5 scenarios × desktop + Pixel 7). The app's own `e2e/run.ts` still passes 23/23.
- `test/room-host.test.ts` runs every scenario through a real `@w40k/net` Room in Node, with a connected client that must stay hash-equal with the room.

## The board

`@w40k/board`'s demo can do the same with one `installGameTestApi` call over its session. Then run `--url <page>`; the page must install `__game` and load `?scenario=<id>`. The engine-only host stays for engine-level runs.

## The Playwright MCP server for agents (`.mcp.json` → `w40k-game`)

The repo root's `.mcp.json` registers a project MCP server, `w40k-game`
(`node web/tools/mcp/playwright-game.ts`). An agent that opens this project gets the Playwright
MCP tools on the web game app with the test hook on, which replaces the Godot MCP bridge for the
browser game:

1. It builds `web/apps/game` with `VITE_W40K_TEST_HOOK=1` (window.__game is installed) into
   `web/.build/mcp-game`. `SKIP_BUILD=1` reuses the last build.
2. It previews the build at `http://127.0.0.1:5181/game/` (`W40K_MCP_GAME_PORT`) with the
   game-test mounts: `/scenarios/<id>.json`, `/fixtures/<save>.w40ksave` and `/engine-data/*`. So
   `?scenario=<id>` loads a ported scenario from `web/packages/game-test/scenarios`. The URL is
   written to `web/.build/mcp-game-url.txt`.
3. It runs `@playwright/mcp` (pinned, fetched by npx on first use) on stdio: headless Chromium (the
   container's `/opt/pw-browsers/chromium`, or `PLAYWRIGHT_CHROMIUM_EXECUTABLE`) with an in-memory
   profile.

Agent recipe (MCP tools):
- `browser_navigate` → `<url>?scenario=<id>` (or the bare URL for the menu).
- `browser_evaluate` → `async () => window.__game.dispatch({...})`, `window.__game.phase()`,
  `window.__game.getPath('units.U_X')`, `window.__game.availableActions()`,
  `window.__game.selectUnit(id)`, `window.__game.waitForIdle()`, `window.__game.errors(mark)`.
- `browser_take_screenshot` with an absolute `filename` under `web/.build/mcp-output/`.
  A relative name lands in the server's working directory (the repo root).
- `browser_click` / `browser_snapshot` for real clicks on the page.
- `browser_console_messages` for console errors.

`node web/tools/mcp/smoke.ts [scenario-id]` is an MCP client that drives a ported scenario
end to end through these tools only. It handles `dispatch_action`, `expect_action_result`,
`expect_state`, `select_unit`, `screenshot` and `verify_delivery`. It must print `ALL PASS`.
Verified 2026-12-24 in the Linux container on `movement_lock_mode`: 17/17 steps, `verify_delivery`
PASS, 4 screenshots.
