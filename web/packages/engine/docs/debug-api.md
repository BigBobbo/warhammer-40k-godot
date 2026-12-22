# `window.__game`: the engine debug API (driving a web game with Playwright MCP)

Phase 7 replaces the godot-mcp bridge (`40k/addons/godot_mcp`, TCP on 9080/9081) with
**Playwright MCP** driving the browser plus a small engine debug API that a page
exposes as `window.__game`. The module is `@w40k/engine/debug`
(`src/debug/index.ts`); it depends only on the engine.

## Installing it in a page

```ts
import { createGameDebug, installGameDebug } from '@w40k/engine/debug';

// once the page has its engine context and its live game state:
installGameDebug(createGameDebug({
  ctx,                                   // the page's EngineContext
  state: () => game.state,               // the live state (a getter if the page replaces it, e.g. on load)
  // optional: the page's own dispatch (network-routed, UI effects first), and a fuller
  // available-actions source (e.g. @w40k/ai's driver availableActions, which also lists Movement)
  dispatch: (action) => game.submit(action),
  availableActions: (ctx, state) => availableActions(ctx, state),
}));
```

Ship it only in dev / test builds, or behind a flag: it can dispatch any action for
any player.

## The API

Every method returns plain JSON (deep copies), so it crosses `page.evaluate` /
Playwright MCP's `browser_evaluate` unchanged and never hands out the live state.

| call | returns | Godot bridge equivalent |
|---|---|---|
| `__game.version` | `1` | |
| `__game.phase()` | `{phase, name, battle_round, active_player, game_over}` | `get_scene_state` / `GameState.get_current_phase()` |
| `__game.state()` | the whole state (GameState snapshot) | `get_board_state` |
| `__game.get('units.U_X.flags')` | one dotted path (array indexes allowed), `undefined` if absent | `execute_script` reading a field |
| `__game.availableActions()` | `PhaseManager.get_available_actions()`, or `{error}` when no source lists this phase | `get_legal_actions` |
| `__game.validate(action)` | `{valid, errors, failure?}`: the checks `dispatch` runs first, with **no state change** | (none; `dispatch_action` with a failure) |
| `__game.dispatch(action)` | `{success, failure?, error?, errors?, phase, phase_after, action?, result?, change_count, changes, events, hash}` | `dispatch_action` |
| `__game.start()` | the same shape: enter `meta.phase` (a new game or loaded state) | `transition_to_phase` |
| `__game.undo()` | `true`, or `false` when nothing is left to undo (dispatches and starts done through the API) | |
| `__game.hash()` | `NetworkManager.compute_state_hash` (the replay oracles' hash) | |
| `__game.extendedHash()` | the replay bundles' `extended_state_hash` | |
| `__game.history()` | `[{index, kind, action, success, error?, phase, phase_after, hash_after}]` for the calls made through the API | `read_debug_log` (actions part) |

`failure` is the engine's: `no_handler`, `unported_action`, `invalid` (validation) or
`failed` (the phase refused it while processing).

## Driving it with Playwright MCP

Playwright MCP (`@playwright/mcp`) gives an agent `browser_navigate`, `browser_snapshot`,
`browser_click`, `browser_evaluate`, `browser_take_screenshot`,
`browser_console_messages`, and so on. A typical check of a feature:

1. **Open the game:** `browser_navigate` to the dev server page (e.g. `http://localhost:5173/game/`).
2. **Wait for the API:** `browser_evaluate` with `() => typeof window.__game === 'object' && window.__game.phase()`.
3. **Read state:** `() => window.__game.phase()`, `() => window.__game.get('units.U_INTERCESSOR_SQUAD_A.flags')`.
4. **List what is legal:** `() => window.__game.availableActions()`.
5. **Act like the player:** prefer the real UI (`browser_click` on the button the player
   would use, located with `browser_snapshot`), then confirm the effect through the API:
   `() => window.__game.history().at(-1)`. Use
   `() => window.__game.dispatch({type: 'END_COMMAND', player: 1})` only to reach a
   state quickly (set-up), as `dispatch_action` was used before.
6. **Check before acting** (no side effects): `() => window.__game.validate({type: 'DECLARE_CHARGE', actor_unit_id: 'U_A', payload: {target_unit_ids: ['U_B']}})`.
7. **Prove it:** `browser_take_screenshot` of the feature's effect;
   `browser_console_messages` must show no errors (this replaces `verify_delivery`'s
   log check); compare `() => window.__game.hash()` with an expected hash when a test
   has one.

The same calls work from a Playwright test (`page.evaluate`):

```js
await page.waitForFunction(() => typeof window.__game === 'object');
const before = await page.evaluate(() => window.__game.hash());
await page.getByRole('button', { name: 'End Command Phase' }).click();
const last = await page.evaluate(() => window.__game.history().at(-1));
```

## Bridge command mapping (for the old scenario JSONs)

| `40k/tests/scenarios/*.json` step / bridge command | Playwright MCP / test |
|---|---|
| `dispatch_action {type, ...}` | `browser_evaluate(() => window.__game.dispatch({...}))` |
| `get_legal_actions` | `window.__game.availableActions()` |
| `get_board_state` / `expect_state` | `window.__game.state()` / `window.__game.get(path)` |
| `simulate_click` | `browser_click` (accessibility-snapshot refs) |
| `capture_screenshot` | `browser_take_screenshot` |
| `read_debug_log` / `verify_delivery` | `browser_console_messages` + `window.__game.history()` |
| `scene_snapshot` / `diff_snapshot` | `browser_snapshot` before / after |
| `execute_script` | `browser_evaluate` (any JS; read the game only through `__game`) |

## Tests

- `test/debug-api.test.ts` (Node): from a recorded Godot game's start, the API's own
  `availableActions` / `validate` / `dispatch` reproduce Godot's actions and **state
  hashes**; `validate` never writes; reads are copies; `undo` restores the hash.
- `test/browser/debug-api.browser.test.ts`: `test/browser/debug-page.ts` (the engine
  with its data tables, no Node APIs) is bundled with Vite, loaded into Chromium and
  driven only through `page.evaluate`, as Playwright MCP does. It checks phase,
  available actions, validate, ten dispatches with the same hashes as Node, `get`,
  `history` and `undo`, with no page errors. Chromium comes from `PW_CHROMIUM`, else
  `/opt/pw-browsers/chromium` (the e2e harness convention); the test is skipped when
  Playwright is missing.
