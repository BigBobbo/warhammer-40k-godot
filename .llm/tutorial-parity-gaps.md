# Tutorial parity gaps (AI2, Phase 5 row 9)

Godot's lessons (40k/data/tutorials/lessons) drive controls the web game does not have yet. Rule (coordinator,
2026-12-24): a web override of a lesson step is allowed only where the feature is truly missing; each row names
the feature and an owner and is an open parity gap. Rows are confirmed with the owner before they are listed.

| # | Lesson / step | Godot feature | Web today | Owner (proposed) | Status |
|---|---|---|---|---|---|
| 1 | T6 pile_in_move | Auto Pile In / Auto Consolidate (PileInDialog.gd:77, FightController.auto_pile_in_movements: the AI pile-in solver, then review + Confirm / Reset) | ui-kit PileInDialog has only the board move, Confirm move and Skip | UI: Y5 (prompt); solver entry: AI2 (ai/src/move/pile-in.ts computePileInAction) | confirmed missing (Y6, 8151e0e2f) |
| 2 | T6 pick_fighter / assign_attacks rewind | Fighter-selection list (FightController._build_fight_selection_panel :366) | SELECT_FIGHTER only as the selected unit's action on the board | board (Z2/Y4) or ui-kit (Y5) | confirmed missing (Y6) |
| 3 | T6 roll_it_out / enemy_swings | Fight resolution dock (FightResolutionDock.gd: staged pauses, re-roll chips, Fast Roll) | staged steps as #phase-actions buttons; no dock, no Fast Roll | Y4 (owns the shooting dock) | confirmed missing (Y6) |
| 4 | T1 controls_reference_open/close | In-game hotkey help / settings | ui-kit has mountHotkeyHelp / mountSettings; not mounted in-game | Y5 (mounts settings in-game per the coordinator; Y1 reviews) | asked Y5 to mount hotkey help with settings |
| 5 | T1 move_grots / confirm_grots, T3 boyz_move_after_disembark / wagon_move / wagon_confirm | Staged move + a separate End This Unit's Move (CONFIRM_UNIT_MOVE) | a drop sends BEGIN + STAGE_MODEL_MOVE + CONFIRM_UNIT_MOVE at once (flows.ts unitMoveActions) | board: Y3 | confirmed missing (Y3, 6d2b1a52) |
| 6 | T3 wagon_turn (and T2 rotate_wagon) | Rotate a vehicle 15° a tap (Q/E) while moving / placing it | STAGE_MODEL_MOVE keeps the rotation; no rotate keys or buttons | board: Y3 (move) / Z3 (deploy, cp17?) | confirmed missing in movement (Y3) |
| 7 | T3 disembark_place | Disembark placement one model at a time inside the ring | the whole formation follows the pointer, one click places it | ui-kit: Y5 (disembark flow) | confirmed by Y3; not yet asked of Y5 |

Not gaps (handled without an override):
- T1 hint_bar: pad only; skipped on keyboard / touch as in Godot (the web has no pad).
- T1 move_grots select-all: exists (#group-select button[data-ui="group-all"], box select, Ctrl/Cmd-click; Y3).
- T3 wagon_mode: Advance exists as one BEGIN_ADVANCE button that also locks the mode (Godot's radio + Confirm Movement Mode in one click; Y3): only the prompt's wording is adapted.
- T7 stratagems: the desktop stratagem pane is always shown by design (Y5); the step completes on sight; on phone it is the Stratagems tab.

Y1 hook: PlayDeps.hooks landed in 99d4b3c9d (claude/w40k-y1-missions-scoring).

Pending answers: Z2 (camera hook for
T1, staged charge + Confirm), Z3 / cp17 (per-model deployment Confirm / Tight / rotate).
