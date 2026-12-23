# Phase 7: the browser test hook (MCP bridge replacement), status and the turn e2e

AI4, 2026-12-23. The coordinator's Phase 7 task, in its three parts:
1. audit the hook that exists;
2. map the Godot MCP bridge commands to it;
3. build what is missing.

## 1. What exists

- `window.__game` is the typed `GameTestApi` from `@w40k/game-test` (built by Y2).
  - `web/apps/game` installs it in `src/ui/test-host.ts` over its LocalGame's net Room (`room-host.ts`).
  - The engine-only test host installs it in `packages/game-test/host/`.
- `GameDriver` (`@w40k/game-test/playwright`) drives it with `page.evaluate`.
- `startAppServer()` (`scripts/host-server.ts`) builds `apps/game` and previews it.
  - It mounts `/fixtures/<save>.w40ksave` and `/scenarios/<id>.json`.
  - The app reads `?scenario=<id>`.
- The command map is in `.llm/mcp-to-playwright.md`. Every MCP command there is present except:

| MCP command | Status |
|---|---|
| `move_unit_to` | **Added here**: `@w40k/game-test/moves`, `moveUnitTo`. |
| `chain_verify` | Not ported. It is a review prompt, not a check. |
| GDScript `execute_script`, editor commands | Not applicable; use `page.evaluate`. |

## 3. Added (`web/packages/game-test`)

| File | What |
|---|---|
| `src/moves.ts` (export `./moves`) | Three helpers, below. |
| `scripts/app-turn.ts` (`npm run test:e2e:turn -w @w40k/game-test`) | One whole player turn in `web/apps/game` (see below). |
| `scripts/app-turn.scenario.json` | Fixture `asym_orks_vs_custodes_postdeploy`, AI off. It is served to the page by `page.route`. It is not in `scenarios/`: `game-test.test.ts` pins that folder to the Godot ports. |
| `test/moves.test.ts` | The same turn in Node, over a real `@w40k/net` Room (the app's host), with a connected client that stays hash-equal. |

The `src/moves.ts` helpers:
- `moveUnitTo(driver, unitId, {dx, dy} | {modelId: [x, y]}, {mode, rerollAdvance, noConfirm, resetOnRefusal})`. This is `move_unit_to`.
  1. It sends `BEGIN_<mode>`.
  2. It answers the Advance re-roll pause.
  3. It sends one `STAGE_MODEL_MOVE {model_id, dest, rotation}` per alive model.
  4. It sends `CONFIRM_UNIT_MOVE`.
  - A refusal after BEGIN is undone with `RESET_UNIT_MOVE`, so `END_MOVEMENT` is not held.
- `declinePendingWindows(driver)` is StratagemDialog → Decline (`DECLINE_WINDOW_STRATAGEM`) for every waiting window.
- `resolveCoherencyRemovals(driver)` is CoherencyRemovalDialog (03.03 at end of turn). It removes the first listed (most isolated) offender until the choice closes. Like ScoringController's button, it sends no `player`: the host stamps the seat.

`scripts/app-turn.ts` plays a whole **battle round** (`--turns 2`, the default): both players, all phases. It drives the app the way a hot-seat player does, UI first:
- It ends each phase with the phase bar's End button (`button.uk-end`) and its "End phase" confirmation.
- It answers "Pass the device" with `[data-act=handoff]`.
- It declines each prompt with its foot button (`.uk-prompt-foot`, "No stratagem").
- Where the app shows no control for what the game waits on, it answers through `__game` and records a **GAP**: phase, player, what the game waits on, the visible buttons, and a screenshot.
- Movement uses `moveUnitTo`, the `move_unit_to` harness command; token drags are not driven, by design. Every offered unit goes 3" toward the centre. If 3" is refused, the move is reset and tried at 1".
- Shooting, charge and fight are skipped through their End buttons.

Last run: **PASS**. It reached round 2, P1 Command, with verify PASS.
- 19 UI interactions:
  - 13 phase ends, including 3 End Turn (one was re-pressed after G1);
  - 3 handoffs;
  - 3 prompts declined: `ork11e_war_cry`, P2's `movement_phase_start` and P2's `movement_phase_end`.
- All movable units moved.
- Refused, then reset and moved 1" (real rules):
  - Telemon: path cap 11" > 8";
  - Witchseekers Beta: would end on another model;
  - Battlewagon: dense terrain 13.06;
  - Boyz and Lootas: would end on another model.
- Screenshots are named `NN_t<turn>p<player>_<phase>.png`, written to `web/test-results/game-test-app-turn/`, with a `report.json` (`gaps`, `ui`, `moves`, `refused_offers`).

### Stalls and workarounds found in the battle round

| # | Where | What | Workaround | Owner |
|---|---|---|---|---|
| G1 | T1 P1 Scoring, End Turn | **Stall.** 03.03 coherency removal is pending and the app shows no prompt (finding 1 below). | `REMOVE_MODEL_FOR_COHERENCY` through `__game` | Y3 + Y5 (routed) |
| G2 | T2 P2 Movement | The Wazbom Blastajet (AIRCRAFT) is offered `BEGIN_NORMAL_MOVE`, then refused: "AIRCRAFT can only make ingress moves". Godot does the same: MovementPhase `get_available_actions` has no AIRCRAFT filter; `_validate_begin_normal_move` refuses. A **GODOT DEFECT** copied as-is, so the player sees a move option that always fails. | skipped | Y3 (movement) |
| — | Movement, every unit | Token drags are not driven: `moveUnitTo` dispatches the engine actions. This is the harness command by design, not a gap. | — | — |

Checked against Godot and not gaps:
- END_COMMAND auto-resolves pending battle-shock tests: `CommandPhase._handle_end_command`, same in Godot.
- Every stratagem window showed its prompt with a decline button.

## Findings (for their owners)

1. **The app has no 03.03 coherency-removal prompt. A hot-seat or online game stalls at End of Turn.**
   - After END_SCORING the room holds the `coherency_removal` decision. The screenshot shows no prompt and no buttons.
   - Cause: `packages/board/src/flows.ts` `decisionAnswers` builds `{type: 'REMOVE_MODEL_FOR_COHERENCY', player}` with no `unit_id` or `model_id`. Validation refuses it, so the answer is filtered out.
   - The engine `phase_state.scoring._coherency_removal_pending` has the per-model choices that Godot's CoherencyRemovalDialog lists.
   - The e2e answers it through `__game`, the way that dialog's buttons do.
2. **The decision owner differs from Godot.**
   - The `coherency_removal` decision is owned by the active player (`decision_required.player`). Its entries are the incoherent units of either HUMAN owner.
   - Godot networked: each seat decides for its OWN units (`ScoringController._on_coherency_removal_required` filters by `entry.player`).
   - Room: P2 sending `REMOVE_MODEL_FOR_COHERENCY` for its own Boyz is refused, `decision … is P1's to answer`. The answer only works stamped as P1 (hot-seat Godot does the same, since there is one screen).
   - Online, P1 would choose P2's casualties.
   - Owners: net decisions, and Y1 scoring.
3. **The fixture's Ork blobs break the 9" envelope.**
   - `asym_orks_vs_custodes_postdeploy`: Boyz lines about 20 bases wide, a Battlewagon group.
   - So the first End of Turn removes 42 Ork models. The rules engine is right (Godot runs the same check); the save is just an unrealistic deployment.

## Production gating (done)

- `apps/game/src/main.ts` installs the test host only when `import.meta.env.DEV || import.meta.env.VITE_W40K_TEST_HOOK === '1'`, through a dynamic import.
- A release build (`npm run build` → `web/dist/game`) folds that condition to false, so neither the test host nor `@w40k/game-test` is in the bundle. Checked: no `__game` in `dist/game/assets/*.js`, and check-dist passes.
- The builds that drive `__game` set `VITE_W40K_TEST_HOOK=1` before `vite build`:
  - `game-test` `startAppServer` (`app-turn`, `e2e --app`, `apps/game` `reroll-reload`);
  - `apps/game/e2e/run.ts`;
  - `apps/game/e2e/custodes.ts`.
- Results with the flag:
  - app e2e 31/31, reroll 12/12, custodes 18/18;
  - game-test `e2e --app` 10/10;
  - the battle round PASS.

## Not done

- **Phone viewport** for the round e2e: desktop only (the five ported scenarios already run on both).
- The round declines every stratagem and skips shooting, charges and fights. Those flows' UI prompts are only covered where a window opened.
