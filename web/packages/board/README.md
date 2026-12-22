# @w40k/board

SVG board renderer (plan Phase 5.1; SVG, not Pixi — plan §10). Pure TS, no DOM dependency: `renderBoardSvg(state)` returns a string.

| Module | What |
|---|---|
| `src/view.ts` | `boardView(state)` → drawable primitives in board px (40/inch): deployment zones (inches → px), terrain polygons, objectives (marker + `CONTROL_RADIUS_PX` range, controller), model bases from the engine's own `makeShape` (circular / oval `rx = length/2` on local x / rectangular), `rotation` rad → deg (same clockwise sense). Reserves / embarked / undeployed / destroyed units go to `offBoard`. |
| `src/svg.ts` | `renderBoardSvg(stateOrView, opts)` — deterministic markup (≤ 2 decimals), layers: battlefield, 6" grid, zones, terrain, objective ranges, objectives, units, labels, HUD. Hooks: `data-unit`, `data-model`, `data-objective`, `data-terrain`. |
| `src/bundle.ts` | `stateAtAction(bundle, n)` — a recorded game's state after action n, rebuilt from the bundle's diffs (exporter order; matches Godot `state_hash_after`); `stateBeforeAction`, `firstActionInPhase`. |
| `src/session.ts` | `LiveSession` (Phase 5.2): the live engine via `@w40k/engine/engine-context` `createEngineContext` (browser-safe; tables from `engineDataFromJson`). `dispatch` (history + state hash), `validate` (phase handler), `trial` (a sequence on a scratch copy + fresh context at the current RNG counter / decision cursor), `undo(n)` = rebuild from the entry + history. `liveSessionFromBundle(bundle, tables, k)` continues a recording before action k with Godot's RNG counter, AI window cursor and secondary-deck RNG (re-dispatching the recorded actions is hash-exact). |
| `src/flows.ts` | Phase 5.3 engine-facing helpers: whole-unit drags as BEGIN_NORMAL_MOVE / BEGIN_ADVANCE / BEGIN_FALL_BACK + STAGE_MODEL_MOVE (bodyguard + attached characters via `model_source_unit_id`) + CONFIRM_UNIT_MOVE; shooting targets (`get_eligible_targets`) and the controller's quick-assign plan (`preview/shooting`) as ASSIGN_TARGET; charge targets + APPLY_CHARGE_MOVE / COMPLETE_UNIT_CHARGE; PILE_IN / CONSOLIDATE movements; melee weapon ids; the pending stratagem window + USE_ / DECLINE_WINDOW_STRATAGEM; result follow-ups (re-roll prompt, Epic Challenge, shooting sequence); dice rows. Optional model filter (Shift-drag). |
| `src/setup.ts` | Phase 5.4: MainMenu options from the engine tables (Force Dispositions, deployments, terrain layouts per matchup); `buildNewGame` / `newGameSession` (armies via `loadArmyList`, `newGameState`, `initializeMissionStopgap` — MissionManager.initialize_mission composed from engine exports, **not a port**: owner Y1); deployment formations + `deployAction`; `deploymentExtras` (PLACE_IN_RESERVES, which Godot's list omits); `SessionRecipe` + `saveGame` / `loadGame` (entry + recipe + action history; load replays it and checks the hash). |
| `src/storage.ts` | Browser save storage: IndexedDB (`idbSave` / `idbList` / `idbLoad`) and JSON files (`downloadSave` / `readSaveFile`). |
| `src/scenario.ts` | Demo / test scenario edits (attach a character: cf_g01 has none). Not rules. |
| `src/actions.ts` | `availableActionsFor(ctx, state)`: `handler.availableActions` when the phase handler carries it (MOVEMENT on Y3's branch), else the engine's exported lists (formations, deployment, roll-offs, COMMAND, CHARGE, SCORING), else `available: false` (SHOOTING / FIGHT until Y4 / Y6). |
| `src/move.ts` | `unitMoveActions(state, unit, dx, dy, begin)`: a whole-unit drag as BEGIN_NORMAL_MOVE + STAGE_MODEL_MOVE (leading model first) + CONFIRM_UNIT_MOVE. |
| `src/interact.ts` | `BoardUI` (DOM): the engine's available actions as buttons (+ result follow-ups; APPLY_SAVES / APPLY_MELEE_SAVES -> ALLOCATE_SAVES); click = select (a character selects its bodyguard), eligible targets highlighted (shooting / charge / fight); drag = ghost validated live by `trial` (move / advance / fall back, charge move, pile in, consolidate; Shift = one model), dispatched on drop; stratagem window prompt; dice / results panel; Undo per user step. Outcomes mirrored in `data-*` for tests. |

Orientation: no calc ↔ engine +90° correction here — that rule (`@w40k/whatif` calc-table `longAxisTurn`) applies when calc tokens become engine models, never when drawing engine state.

```
npm test -w @w40k/board              # SVG snapshots of cf_g01 at 3 actions + hash checks (UPDATE=1 rewrites test/snapshots)
npm run typecheck -w @w40k/board
npm run dev -w @w40k/board           # Vite demo: cf_g01 ?action=N (replay viewer) | ?live=movement or ?live=K (live engine) | ?setup (new game, save / load)
npm run test:e2e -w @w40k/board      # Vite build + Chromium: replay viewer + live drag (legal / illegal / undo); screenshots in web/test-results/board/
```

The replay viewer rebuilds states from recorded diffs; live mode runs the engine (human seats by default: windows prompt). `liveSessionFromBundle` re-enters the phase at a phase's first action (rebuilds the TS-only phase locals; RNG counter / decision cursor restored: every SHOOTING / CHARGE / FIGHT segment of cf_g01 then replays its recorded actions hash-exact, except #208 (Godot's shooting-panel loadout stamping, N17) and #302 (Godot records the Heroic Intervention move in the next action's diffs)). Needs Y3 / Y4 / Y6 (`@w40k/engine/preview/shooting`, the handlers' `availableActions`). A phase with no engine list (SCOUT: `get_available_actions` not ported) falls back to its handler's `END_*` actions the engine accepts.
