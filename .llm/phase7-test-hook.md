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

### The standing gate (stable ids, `--strict`, per-checkpoint diff)

Every GAP gets a stable id (`src/gaps.ts gapId`, exported as `@w40k/game-test/gaps`; `test/gaps.test.ts` maps real gap texts):
- `G1`–`G12` as in the table above.
- `G2` comes from the refused offers.
- `G7` comes from the page errors or a refused `END_*`.
- `HELD-<phase>`: a phase held by another gap (a consequence, not a gap of its own).
- `GX-<slug>`: a new one.

Each run writes `<out>/gaps.json` (`{viewport: {id: count}}`).

```
node packages/game-test/scripts/app-turn.ts --strict --baseline ../.llm/phase7-gaps-baseline.json
```

- `--strict` exits 1 on any gap id.
- `--baseline` prints the ids that are new, fixed, or whose count changed.

Baseline: `.llm/phase7-gaps-baseline.json`, recorded on **cp14** (4c7235afb, fresh build). Both viewports played 4 rounds to R5 P1 Command.

| Viewport | Ids on cp14 |
|---|---|
| desktop | G1×1, G2×4, G3×3, G5×4, G6×3, G7×3, G12×2, HELD-charge×3 |
| phone | G1×2, G2×4, G3×3, G4×1, G5×10, G7×3, G12×2, HELD-charge×3 |

Not seen on cp14:
- G8 (melee saves prompt) and G9 (the attack prompt that stayed): after the merged Y5 / Y6 ports, the defender's saves and the AttackAssignmentDialog port's **Fight!** (Best Weapons, Fight!) go through.
- G11 (the forced pile-in drag) also did not occur.
- G10 (phone Roll dice) is gone with the new fight panel.
- Desktop made no charge (every Snap hit G5 first), so G4 shows only on phone.

cp14 also changed:
- The end-of-phase confirmation ("End Command Phase?" with the End button's own label, and Go Back).
- The fight UI (the AttackAssignmentDialog port in the side panel).

The explorer follows both.

### cp15: G13, the page hangs in the first Shooting phase (both viewports)

On cp15 (`e32255f49`), both runs stop at T1 P1 SHOOTING, after the Caladius's second weapon's saves. The page's main thread spins at about 120% CPU. The watchdog (no progress for `APP_TURN_HANG_MS`, default 90 s) pauses it through CDP, records the JS stack and samples the net Room.

The chain:
1. The engine throws on `CONTINUE_SEQUENCE` (the third weapon, `twin_lastrum_bolt_cannon_ranged` → U_BOYZ_E, staged Fast-roll mode) with "TypeError: Cannot read properties of undefined (reading 'id')". The stack: `uidOf` (engine `codex/custodes/abilities.ts:140`) ← `attackMods` (:288) ← `mergeAttackMods` ← the codex hook ← `ork11eAbMods` (`attack/faction.ts:535`) ← `resolveAssignmentWounds` (`attack/ranged.ts:847`) ← `stagedContinueToWounds` (`phases/shooting/interactive.ts:854`).
   - The staged path calls the hook with an undefined actor / target. The target is alive (13/20).
   - This is the likely root of **G12**: on cp14 "Next weapon" did nothing, because the same action was rejected.
2. The Room rejects it. Then the board's `shootingAutoAction` (`board/src/flows.ts:706`, Godot's `_auto_continue_next_weapon`) sends `CONTINUE_SEQUENCE` again on every refresh, since `validate()` passes and nothing changed: about 30 rejections per second, each copying the state.
   - Godot's auto-continue fires once (`call_deferred` after the saves).
   - **G13** = the board retrying a rejected automatic action forever.

Repro, no browser needed:
- The state is `.llm/repro/g12-g13-continue-sequence-cp15.json.gz` (gunzip).
- `dispatch(ctx, state, {type: 'CONTINUE_SEQUENCE', player: 1})` throws the TypeError above.
- Owners: the engine throw → Y4 (+ Z3 for the Custodes hook); the auto-action retry → Z2 / board.

### cp21: G12 root-caused and fixed (GODOT DEFECT Y4-18)

The Caladius's third weapon (`twin_lastrum_bolt_cannon_ranged` -> Boyz Alpha) has no model left in range / LoS when the staged Fast-roll sequence reaches it (the visible Boyz died to weapons 1-2). `resolve_shoot_hits` returns `hit_context {}` ("No eligible models in range/LoS") and the wound stage reads keys off the empty dict: a GDScript error in Godot, a TypeError in the port, so the room rejected `CONTINUE_SEQUENCE` (G12; G13 was the board retrying it, gone since the cp20 train). Copied as **Y4-18** and fixed behind the switch (`engine/src/attack/ranged.ts resolveShootWounds`: no wounds, next weapon), in FIXED_DEFECT_IDS. The strict gate (`--rules-profile fixed`, both viewports) reports 0 gaps on cp21. Tests: `engine/test/shooting-staged-resolve-defect.test.ts` (Y4-18).

### What Godot does at each gap (port this, do not invent)

Paths are under `40k/`. The behaviour was traced in code, not run. The key lines were spot-checked: HandoffManager.gd:20-22, ChargeController.gd:1389 and :3568-3574, PileInDialog.gd:94, AttackAssignmentDialog.gd:2837-2840, FightController.gd:4506, and Main.gd (no Heroic Intervention references).

- **G3 — the opponent's window during your turn (hot-seat).**
  - `MovementPhase._complete_movement_phase` → `open_stratagem_window_both_players("movement_phase_end")` (phases/MovementPhase.gd:5845).
  - Main → `_on_stratagem_window_opened` (scripts/Main.gd:16343) → `_show_stratagem_window_dialog` (:16397): a `StratagemDialog` on the **shared screen**, for whichever player decides. It has "Use on <unit>" (dialogs/StratagemDialog.gd:615), "Examine Board", "Decline" (:385) and "Decline — don't offer again this phase" (:392).
  - For a non-active decider there is also a waiting overlay (`show_reactive_stratagem_waiting`, Main.gd:1411), which is **not** a privacy screen. `HandoffManager` ("PASS THE DEVICE") deliberately skips reactive windows (autoloads/HandoffManager.gd:20-22).
  - The "Skip Overwatch" HUD toggle (on by default) drops FIRE OVERWATCH offers and auto-declines an empty window (Main.gd:16355-16366).
  - Web today: "Waiting for Player 1…" with no dialog for P1. Port: show the decider's dialog. Whether to add a handoff screen first is a product call, since Godot has none here.
- **G4 — 11e targets after the roll.**
  - Godot has **no post-roll picker**. Targets are picked before the roll and locked after DECLARE (scripts/ChargeController.gd:3734); rows the roll can't reach get "— beyond roll" (:3755).
  - On Confirm, `_infer_11e_targets_from_moves` (:3642) takes the engaged enemies (filtered to `selectable_targets`) as `payload.target_unit_ids` (:3568-3574).
  - Port: snap / drag should infer `target_unit_ids` from the final positions in the same way.
  - Giving up: **Godot has no way either.** "Skip Charge" is disabled once the roll succeeds (`can_skip … not awaiting_movement`, :1389). End Charge Phase opens "Finish/Confirm your charge move first" (Main.gd:6686). So that half of G4 is parity.
- **G5 — Snap to Contact.**
  - `_on_auto_path_charge` (ChargeController.gd:5606) places each model **independently**. Each spot must pass `_validate_charge_position` (:3385): within the distance, **no overlap**, on the board, closer to a target, no engagement with a non-target, clear path. Gaps tried: 0 / 0.25 / 0.5 / 0.9"; angles: `SNAP_ANGLE_SWEEP_DEG` (:60).
  - No spot: `_find_closest_charge_position`, else the model is left unplaced (partial placement, with info text at :5740-5752).
  - Coherency is not checked in the snap; the engine rejects it on Confirm, and `on_charge_move_rejected` (:3629) resets the models.
  - The web snap produced overlaps with target models, so port the per-model overlap check.
- **G6 — Heroic Intervention.**
  - END_CHARGE → `_process_end_charge` (phases/ChargePhase.gd:1813) sets `awaiting_heroic_intervention` and emits `heroic_intervention_opportunity` (:1842-1852).
  - `ChargeController._on_heroic_intervention_opportunity` (:4904) opens `dialogs/HeroicInterventionDialog.gd` on the shared screen, plus the waiting overlay.
  - The dialog has per-unit rows "Leap to Defend (N CP)" and "Into the Fray (N CP)" (:162-171), "Examine Board" (:198) and "Decline" (:207). No timer.
- **G7 — the End button and the seed.**
  - Godot's End Charge Phase sends only `{type: END_CHARGE}` (Main.gd:13011; Main.gd never mentions heroic intervention).
  - USE_HEROIC_INTERVENTION comes only from the dialog (ChargeController.gd:4949/:4962).
  - Its roll uses `RNGService.new(payload.rng_seed or -1)`; -1 → `randomize()` (RulesEngine.gd:562-570; ChargePhase.gd:3892). Seeds are added only for networked games (NetworkManager.gd:1196-1210).
  - So the web's End-phase dispatch of USE_HEROIC_INTERVENTION is not Godot behaviour, and the local game must supply a seed (or fresh randomness) for it.
- **G8 — the defender's melee saves.**
  - `FightController._on_melee_saves_required` (scripts/FightController.gd:4440) always shows it in hot-seat (`should_show_dialog = true`, :4506). In 11e it creates an `AllocationGroupOverlay` (:4529-4532) → APPLY_MELEE_SAVES.
  - This is the **same overlay as shooting** (ShootingController.gd:3196-3198): "Roll Saves" / "Confirm Order & Roll Saves" (AllocationGroupOverlay.gd:172/439), Keep Rolls (:473), Confirm Removal / Auto-pick (:553/:562), Done (:496).
- **G9 — after Confirm.**
  - The "Fight!" button's `_on_confirmed` (dialogs/AttackAssignmentDialog.gd:2770) **hides and frees the dialog** (:2837-2840).
  - `FightController._on_attacks_confirmed` (:2524) sends one BATCH_FIGHT_ACTIONS: the ASSIGN_ATTACKS for each weapon, then CONFIRM_AND_RESOLVE_ATTACKS, then **ROLL_DICE**. There is no separate roll button; the resolution dock pauses only for Command Re-rolls (:2570).
- **G10 — phone.** N/a. Godot has no phone layout for this; touch is mapped to mouse (autoloads/TouchInputAdapter.gd).
- **G11 — Overrun pile-in.**
  - `pile_in_required` (phases/FightPhase.gd:5137-5147) → `FightController._on_pile_in_required` (:2268) → `dialogs/PileInDialog.gd`: "Auto Pile In" (:77), "Reset Positions" (:86), **"Skip (No Movement)"** (:94), "Confirm Move" (:104).
  - Skip sends PILE_IN with empty movements (FightController.gd:2365). The attack dialog follows the PILE_IN (FightPhase.gd:1177-1192).
- **G12 — Next weapon.**
  - "Next Weapon ▶" → CONTINUE_SEQUENCE (ShootingResolutionDock.gd:284/332). `_validate_continue_sequence` (phases/ShootingPhase.gd:6693) refuses only when not sequential or when no weapons are left.
  - `_resolve_next_weapon` (:3947) skips weapons whose target was destroyed (:3991-4016) and completes the unit when none are left (:4021-4043).
  - A weapon with no model in range / LoS resolves with **zero hits** (RulesEngine.gd:2210-2225), not a refusal.
  - So a "Next weapon" that does nothing is a web defect. Owner Y4: check whether the dock dispatches, and what the engine answers.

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
