# @w40k/game-test

Plan Phase 7: the browser counterpart of the Godot MCP bridge.

- `src/api.ts`: `installGameTestApi(host)` installs `window.__game`. It provides getState, getPath, phase, availableActions, dispatch, lastResult, selectUnit, transitionToPhase, waitForIdle, logs/errors/mark and screenshot regions. It is host-agnostic: any page wraps its own session in a `GameHost`.
- `src/engine-host.ts`: a `GameHost` over an `EngineContext` and its live state, using the engine pipeline.
- `src/scenario.ts`: the `40k/tests/scenarios` format. It covers ScenarioRunner.gd's set-up (`startScenarioGame`) and its comparison rules.
- `src/browser.ts`: `loadSaveInBrowser` (the engine's loadSave; gzip via DecompressionStream) and `fetchEngineData`.
- `src/playwright.ts`: `GameDriver`, which offers the MCP commands over `page.evaluate`, `verify()` (verify_delivery) and `runScenario()`.
- `host/`: the game-test host (an engine-only TEST HOST, not a player board). It loads a real `.w40ksave` fixture, renders the board as SVG plus a HUD, and installs `__game`. URLs:
  - `?scenario=<id>`: a scenario from `scenarios/`;
  - `?fixture=<save>&phase=<n>&seed=<n>`: a bare fixture.
- `scenarios/`: five Godot windowed scenarios ported to the browser (deployment, movement, shooting with saves, charge, fight).

Commands:
- `npm test -w @w40k/game-test` runs the API unit tests and every scenario through `GameDriver` with an in-process page.
- `npm run test:e2e -w @w40k/game-test` runs every scenario in Chromium on desktop and phone (Pixel 7). Output goes to `web/test-results/game-test/`.
- `node packages/game-test/scripts/host-server.ts` builds and serves the page for a manual look.

- `node packages/game-test/scripts/run-all.ts` runs every `40k/tests/scenarios` file through the same runner in-process and writes `.llm/scenario-runner-report.md` (pass / fail / blocked / unsupported, each with a reason class and an owner).

The command-by-command map from the Godot MCP bridge is in `.llm/mcp-to-playwright.md`.
