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

The `scripts/app-turn.ts` turn, in each phase:
1. A screenshot.
2. Movement only: every unit offered a Normal move goes 3" toward the board centre. If 3" is refused, the move is reset and it goes 1".
3. The offered `END_*` action.
4. The Orks' reactive windows are declined. The end-of-turn 03.03 choice is answered.

The run passes when:
- the active player changed (P2's Command phase);
- every offered unit made a move;
- `verify()` is PASS: no error log lines, no console or page errors.

Last run (fresh build):
- PASS: 9/9 Custodes units moved.
  - Telemon 3" was refused: path cap 11" > 8". It was reset, then went 1".
  - Witchseekers Beta 3" was refused: it would end on a model. It was reset, then went 1".
- 1 Ork window was declined (`ork11e_war_cry`).
- 42 Ork models were removed at 03.03.
- The turn then reached P2 COMMAND, and verify was PASS.
- Screenshots go to `web/test-results/game-test-app-turn/` (git-ignored) and `report.json`.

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

## Not done

- **Production gating of `window.__game`.** `apps/game/src/main.ts` installs the test host unconditionally.
  - The proposal (sent to Y5, the app/ui owner) is `import.meta.env.DEV || import.meta.env.VITE_W40K_TEST_HOOK === '1'` with a dynamic import, plus `startAppServer` building with `VITE_W40K_TEST_HOOK=1`.
  - Not touched pending Y5's answer.
- **Phone viewport** for the turn e2e: desktop only (the five ported scenarios already run on both).
