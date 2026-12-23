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

## 4. The full game, UI first: shooting, charge, fight, stratagems (desktop + phone)

`scripts/app-turn.ts` (default: `--turns 8 --viewport both`) plays **four battle rounds** of the same fixture, so every phase has work to do. `--skip-flows` gives back the round check above.

What the script does:
- **Movement:** `moveUnitTo` moves every unit toward the nearest enemy, stopping about 1.3" short of engagement range. It tries 0°, ±25° and ±50°, then 60% and 30% of the distance, because terrain and other models block straight lines.
- **Shooting:**
  1. Tap a unit on the board.
  2. Select shooter.
  3. Click a target button, then Confirm targets.
  4. Answer the prompts: Fast roll, then the defender's handoff and Roll saves, then Next weapon / Complete shooting.
- **Charge:**
  1. Tap a unit and click a charge target.
  2. Declare charge.
  3. Roll 2D6, then answer the re-roll prompt.
  4. Snap to Contact. If the snap is refused, try a real mouse drag of the unit.
- **Fight:**
  1. End the pile-in prompts.
  2. Tap a fighter, then Select fighter.
  3. Settle the windows the selection opens.
  4. Click a target, the weapon(s), then Confirm.
  5. Roll dice, wounds, saves, then the consolidation prompts.
- **Stratagems:** one is **used** per phase type, from a window prompt's option, a Command Re-roll prompt, or the panel's Use button. The rest are declined.

How the explorer works:
- It presses the most progressing visible control:
  1. handoff;
  2. a stratagem (once per phase type);
  3. a multi-select prompt (tick boxes, then Confirm);
  4. the board panel's in-progress actions;
  5. the prompt's progress buttons;
  6. the decline;
  7. a required choice (an objective, a mode).
- A control that leaves the game unchanged is pressed only once per state and recorded. The same control pressed 6 times in one settle counts as a loop.
- Where the game waits and no control moves it on, the script answers through `__game` and records a **GAP**: phase, player, what it waits on, the visible buttons, and a screenshot.
- It also records:
  - offers the engine refuses;
  - phone controls covered by another element;
  - page errors, with their stacks.

Last runs (fresh build, 8 player turns each). Both reached R5 P1 Command.

| Viewport | Shots | Charges declared | Charges made | Fights | Stratagems used (phase types) | Verify |
|---|---|---|---|---|---|---|
| desktop | 31 | 16 | 2 (both via the G4 workaround) | 12 | COMMAND, MOVEMENT, SHOOTING, CHARGE, FIGHT | FAIL: G7's page error ×4 |
| phone (Pixel 7) | 34 | 17 | 1 (via G4) | 6 | COMMAND, MOVEMENT, SHOOTING, CHARGE (re-roll) | FAIL: G7 ×4 |

No stratagem was offered in Scoring. On phone, Fight's Epic Challenge Use was covered.

### GAP list (player-facing; owners as routed)

| # | Where | What a player hits | Harness workaround | Owner |
|---|---|---|---|---|
| G1 | End of turn | No 03.03 coherency-removal prompt. | `REMOVE_MODEL_FOR_COHERENCY` | Y3 + Y5 (routed) |
| G2 | Movement | AIRCRAFT offered a Normal move that is always refused. A copied GODOT DEFECT. | skipped | Y3 (AI4-AIRCRAFT-MOVE) |
| G3 | Opponent's Movement-phase end, hot-seat | The non-active player's window (Fire Overwatch, P1 during P2's turn) shows "Waiting for Player 1…" on P2's screen, with no "Pass the device" cover. Every P2 turn. | `DECLINE_WINDOW_STRATAGEM` | Y1 (app hot-seat) |
| G4 | Charge, after a successful roll | No 11e post-roll target selection. Snap to Contact and drag send no `target_unit_ids`, so the engine refuses: "No charge targets selected". No control gives the charge up, and End Charge Phase disappears. Every successful charge but one. | `APPLY_CHARGE_MOVE {per_model_paths, target_unit_ids}` + `COMPLETE_UNIT_CHARGE` (or `SKIP_CHARGE`) | Y5 + board (`flows.ts` snapToContact / chargeMoveActions) |
| G5 | Charge | Snap to Contact builds invalid placements for multi-model units: overlaps a target model, "must end within 1"" (11.04), coherency broken. Only a manual drag remains. | drag, then G4 | Y5 / board |
| G6 | End of Charge | The engine awaits the opponent's Heroic Intervention. The app shows an **empty prompt panel** with no handoff, and the room has no decision for it, so it stalls. | `DECLINE_HEROIC_INTERVENTION` | Y5 + net decisions |
| G7 | End Charge Phase → "End phase" | The press dispatches `USE_HEROIC_INTERVENTION`, which throws **"SeedSource: no seed available"** (`processUseHeroicIntervention` → `SeedSource.newRng`). A page error in every charge phase from R3. | — | Y5 (+ the app's seed injection) |
| G8 | Fight, defender's melee saves | Empty prompt panel: no "Roll saves", no handoff. Shooting saves have both. | `ALLOCATE_SAVES` | Y6 (+ ui-kit) |
| G9 | Fight, attack prompt | Confirm does not close the prompt. Each press re-sends `ASSIGN_ATTACKS` + `CONFIRM_AND_RESOLVE_ATTACKS`, accepted every time. The next step, Roll dice, is only in the side panel. | press the panel's Roll dice | Y6 / ui-kit |
| G10 | Fight, **phone** | The prompt covers the panel's Roll dice (and the pile-in / consolidation ends, weapon and target buttons), and the prompt itself has no roll. A phone player cannot roll the attacks. | `ROLL_DICE` | Y6 / ui-kit (phone layout) |
| G11 | Fight, Overrun pile-in | The prompt forces a drag ("Confirm move" disabled until a move, no "no pile-in"), although `ASSIGN_ATTACKS_UI` is offered. 4 empty prompt panels render beside it. | `PILE_IN` with no movements | Y6 |
| G12 | Shooting | After a weapon resolves, "Next weapon (N left)" and `CONTINUE_SEQUENCE` do nothing; only "Complete shooting" moves on. Seen on the first multi-weapon shooter (the remaining weapons may have no eligible target; not root-caused). | Complete shooting | Y4 |

Not gaps:
- On phone, controls covered by the prompt panel where the prompt offers the same step: Resolve shooting, re-roll declines.
- Token drags not driven (`moveUnitTo` is the harness command).
- The harness charge move (G4 workaround).

## 5. The Stratagem panel (S panel) in the app: `scripts/s-panel.ts`

`npm run test:e2e:s-panel -w @w40k/game-test` runs on desktop and phone (Pixel 7). On a phone the panel is reached through its Stratagems tab.

It needs Y5's ported Use routing (`ui-kit/src/stratagem-panel.ts`, claude/w40k-y5e-ui-kit-dialogs `ad1a92f0a`). Last run: **6/6** on a merge of this branch with Y5's head (screenshots per case: panel open, picker, second prompt, used).

| Case | Save / phase | Player path | Asserted |
|---|---|---|---|
| dread_power | ork11e_enh_dread_shoot (Orks, Dread Mob), Movement | Use DREAD POWER → "Select your unit": only the Deff Dread (no Big Mek) → Deff Dread | CP 7→6; `ork11e_riled_up`, `waaagh_active`, `effect_invuln` 5 (Godot sp/ork11e_dread_power's checks) |
| explosives_no_target | same save, Shooting | Use EXPLOSIVES → Deff Dread | The toast "EXPLOSIVES — no eligible enemy target for U_DEFF_DREAD_A"; no CP spent (Main._show_toast). Every Ork unit is over 8" from the nearest enemy. |
| explosives | audit_383_battleshock_shoot (Custodes), Shooting | Use EXPLOSIVES → each unit until one has a target (Shield-Captain) → "Kommandos" | CP 3→2; `USE_STRATAGEM {target_unit_id, context.enemy_unit_id: U_KOMMANDOS_H}` |

Not covered:
- **FIGHT PROPPA** (Taktikal Brigade) and the **push-it** stratagems (BIGGER SHELLS / DAKKA! DAKKA! DAKKA! / KLANKIN' KLAWS: 10e Dread Mob and More Dakka!). No save in `40k/tests/saves` has those detachments: this save's 11e Dread Mob lists Crazed Rampage, Dread Power and Stomping Juggernaut. Godot's scenarios reach them only by a setup-only detachment flip, which the app's scenario boot does not do.
- DELICIOUS EATING SQUIGS: not tried.

UI notes:
- The unit picker lists every friendly unit, including those with no eligible enemy; the refusal comes afterwards as a toast.
- The toast names the unit by id (`U_DEFF_DREAD_A`), not by its name.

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

- Movement uses `moveUnitTo` (no token drags), and charges fall back to the harness move (G4).
- Not covered: online (two-browser) play. Godot parity of each GAP was checked only for G2 (AIRCRAFT).
