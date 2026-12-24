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
