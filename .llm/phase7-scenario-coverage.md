# Phase 7: Godot scenarios as engine tests — status (R1, 2026-12-24)

Source: Y2's `run-all` (`node web/packages/game-test/scripts/run-all.ts`), re-run by R1 on claude/w40k-y2-command 417e65bf3 (cp16 + Y2's harness after Z1 batch 10b); identical totals to the report Y2 committed at b1ee5cbae (`.llm/scenario-runner-report.md` there, per-scenario rows). Every `40k/tests/scenarios/**/*.json` (goldens excluded) is converted by the engine scenario harness (Y3b, `@w40k/engine/testing/scenarios`) and played through `window.__game` on the web engine (AIPlayer seats by AI4's driver), then the browser verify_delivery gate.

Categories (per scenario):
- **engine-tested, whole**: pass; every Godot step played (no cut, no UI read dropped).
- **engine-tested, complete**: pass; every state-changing step played, only UI reads (panel text, node lookups) dropped.
- **engine-tested, prefix**: pass of the steps before the first state-changing UI step (`cut`); the rest of the scenario is still Godot-only (a windowed check of a panel / click flow).
- **Godot-only**: not run on the engine at all: `unsupported` (no fixture, UI-only before any engine assert, edition 10, no engine equivalent), `decision_cut` (gamepad / camera: dropped from the port by decision), and `fail` (the 11 that fail in Godot too: `_known_failures.txt`).

## Summary

| | scenarios | share |
|---|---|---|
| all Godot scenarios | 956 | |
| engine-tested (pass), any coverage | 684 | 72% |
| of which every state-changing step (whole + complete) | 400 | 42% |
| of which an engine prefix only | 284 | 30% |
| Godot-only (not run on the engine) | 272 | 28% |
| — of which decided out of the port (gamepad / camera) | 74 | |
| — of which failing in Godot too | 11 | |
| steps played on the engine / Godot steps | 15106 / 35045 | 43% |

Agreement with the engine-side pins (Y3b expected.json in the engine suite: phases 6/7/9, 442 scenarios, 432 pinned pass): **442/442 agree**. No scenario is blocked on an unported rule (blocked 0).

## By codex focus (all armies)

Focus = the codex the scenario is about (from its id); "core rules" = every other scenario (core mechanics, UI, AI behaviour).

| focus | scenarios | whole | complete | prefix | engine-tested | Godot-only: unsupported | decision cut | fail (Godot too) | steps played |
|---|---|---|---|---|---|---|---|---|---|
| Orks | 142 | 5 | 133 | 0 | **138** (97%) | 3 | 1 | 0 | 5873 / 7137 |
| Custodes | 91 | 1 | 86 | 1 | **88** (97%) | 3 | 0 | 0 | 2783 / 3595 |
| Space Marines | 101 | 0 | 74 | 27 | **101** (100%) | 0 | 0 | 0 | 2514 / 3746 |
| Space Wolves | 32 | 0 | 20 | 12 | **32** (100%) | 0 | 0 | 0 | 853 / 1237 |
| core rules | 590 | 34 | 47 | 244 | **325** (55%) | 181 | 73 | 11 | 3083 / 19330 |
| **all** | 956 | 40 | 360 | 284 | **684** (72%) | 187 | 74 | 11 | 15106 / 35045 |

Codex scenarios: Orks 138 / 142 complete or better (the rest: 3 UI-only / no fixture, 1 gamepad); Custodes 87 / 91 complete or better and 1 more an engine prefix (the rest: 3 UI-only / no fixture); Space Marines 74 / 101 and Space Wolves 20 / 32 complete, the others an engine prefix up to a UI step. The Godot-only remainder is almost all in core-rules scenarios that test Godot UI (panels, AI suggestion overlays, Main-menu / builder flows).

## Godot-only: why, and whose

| reason | owner (run-all) | scenarios |
|---|---|---|
| UI only before any engine assert | board / app (Z2, Y1) + Playwright locators | 89 |
| no fixture (Main default state / builder flow) | app shell (Y1) | 80 |
| decision-cut: gamepad | - | 71 |
| fails in Godot too (_known_failures.txt) | Godot (parity) | 11 |
| out of scope: edition 10 (11e only) | board / app (Z2, Y1) + Playwright locators | 9 |
| GDScript reaches something the engine has no equivalent of | harness (Y3b) / UI | 6 |
| not a scenario (no steps) | - | 2 |
| decision-cut: no camera (the scenario tests Godot's camera; the web board has none) | - | 2 |
| fixture not in the repo | - | 1 |
| decision-cut: no camera (W pans Godot's camera; the web board has none) | - | 1 |

## Engine prefix only: where the scenarios stop

The first state-changing step the harness does not play (the rest of each is a windowed UI check, still Godot-only):

| cut at | scenarios |
|---|---|
| execute_script | 203 |
| execute_script (run-time cut) | 33 |
| click_node | 28 |
| pile_in_step_unit (run-time cut) | 6 |
| click_unit_board (run-time cut) | 5 |
| simulate_key | 5 |
| drag_board_controller (run-time cut) | 1 |
| movement_list_select (run-time cut) | 1 |
| click_if_visible | 1 |
| expect_baseline_unchanged | 1 |

## Regenerate

`cd web/packages/game-test && node scripts/run-all.ts --md <out.md> --json <out.json>` (73 s here; needs `npm ci` in web/). Per-scenario rows: the `--md` report.

## Update: the 80 "no fixture" scenarios (R1 patch for Y2, 2026-12-24)

Patch `.llm/patches/r1-menu-start-on-y2-417e65bf3.patch` (on claude/w40k-y2-command 417e65bf3): run-all plays a scenario without a fixture from Godot's MainMenu — a MainMenu model (`web/packages/game-test/src/menu-start.ts`: army options, the disposition -> terrain -> deployment cascades, the dropdowns, ArmyListManager, GameState's default state) runs the steps up to Start through the harness's GDScript interpreter, and Start builds the game with `buildNewGame` (Main._initialize_game_with_config) and plays on from it like a fixture. The default menu's Start config equals the one Godot 4.4.1 prints (pinned in `test/menu-start.test.ts`).

Finding first: a start state alone moves almost none of them. With a stubbed start, Y3b's convertScenario classifies 74 of the 80 UI-only (the first state-changing step is a menu / tutorial / Plan Editor / builder UI action before any game assert), 4 builder end-to-end, 1 converted with no assert, 1 prefix. Only the menu-to-game scenarios (menu choices, Start, then asserts on the started game) become engine tests.

| | before | after |
|---|---|---|
| all scenarios: pass (engine-tested) | 684 | **690** |
| complete (every state-changing step) | 400 | **402** |
| fail | 11 | 13 (+2 that fail in Godot too: main_menu_defaults, terrain_11e_menu_matchup — R1 ran both in Godot: same step, same value) |
| unsupported | 187 | 170 |
| decision cut (gamepad / camera) | 74 | 83 (+9 pad tutorials, now reached and recognised as pad) |
| Custodes engine-tested / complete | 88 / 87 | **90** / 87 |
| Orks | 138 / 138 | 138 / 138 |
| core rules engine-tested / complete | 325 / 81 | 332 / 83 |
| engine-side pins (Y3b) agree | 442/442 | 442/442 |

New engine-tested rows: custodes_lions_vs_recon (30 / 38 steps: every game assert after Start), custodes_custodian_guard_deep_strike (unit_has_deep_strike), recon_stomps_base_army (whole), o1b_codex_kits (13 / 40), search_and_destroy_orientation_11e (21 / 39: deployment zones / objectives after a terrain-variant pick), army_dropdown_allowlist (4 / 19); and iss059b_support_attach_11e went from a prefix to whole (GameState.get_units_for_player / get_eligible_bodyguards_for_character bound).

The 80 now: unsupported 63, decision_cut 9, pass 6, fail 2. The rest are UI by subject and are relabelled to their web owners: tutorials -> AI2 (the web tutorial e2e), Plan Editor / Simulator -> AI3, builder flows -> the builder e2e, visuals -> Y1 (Playwright screenshots), other menu UI -> MainMenu model (R1) / app shell (Y1).
