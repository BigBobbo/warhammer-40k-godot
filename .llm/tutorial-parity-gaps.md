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
| 7 | T3 disembark_place | Disembark placement one model at a time inside the ring | the whole formation follows the pointer, one click places it | board: Z2 (BoardUI.beginMove kind 'disembark'; the ui-kit dialog only chooses) | confirmed missing (Y3, Y5); T3 adapts to one click places the squad |
| 8 | T1 camera (pan / zoom checklist) | Board camera: pan + zoom from real input | not in cp17; Z2's camera (25b2fb64d) is on Z2's tip, which has not merged cp17 yet | board: Z2 | camera + `w40k-camera` gesture event on Z2's tip (next push); the tutorial latches it (probes.ts); gap closes when Z2 reaches the checkpoint |
| 9 | T1 summary bullets | "Forgot a control? The pause menu (Escape …) lists every key" | no in-game pause menu (hotkey help / settings: row 4) | app: Y5 / Y1 | wording follows row 4 |
| 10 | T5 move_in / confirm | Staged charge: drag / Snap to Contact, then a separate Confirm Charge Moves | a drop or Snap sends APPLY_CHARGE_MOVE + COMPLETE_UNIT_CHARGE at once | board: Z2 (offers a staged option) | confirmed missing (Z2) |

Not gaps (handled without an override):
- T1 hint_bar: pad only; skipped on keyboard / touch as in Godot (the web has no pad).
- T1 move_grots select-all: exists (#group-select button[data-ui="group-all"], box select, Ctrl/Cmd-click; Y3).
- T3 wagon_mode: Advance exists as one BEGIN_ADVANCE button that also locks the mode (Godot's radio + Confirm Movement Mode in one click; Y3): only the prompt's wording is adapted.
- T7 stratagems: the desktop stratagem pane is always shown by design (Y5); the step completes on sight; on phone it is the Stratagems tab.

Y1 hook: PlayDeps.hooks landed in 99d4b3c9d (claude/w40k-y1-missions-scoring).

Pending answers: Z3 (cp17 per-model deployment: Undo / Reset / Confirm Deploy, Single / Spread / Tight, ⟲/⟳ exist per Z2; asked Z3 for the rotation / placed-count / reposition readouts).

## Overrides in use (apps/game/src/ui/tutorial/overrides.ts; each names its row)
- t1_basics/move_grots (row 5): allow CONFIRM_UNIT_MOVE; done on the Gretchin's move; the prompt says the drop locks it in.
- t1_basics/confirm_grots (row 5): skipped (no separate End This Unit's Move).
- Skipped by the player in the walk, no override yet: t1 camera (row 8), t1 controls_reference_open/close (row 4).

## Walk status (scratch worktree: cp17 + this branch + a temporary copy of Y1's hook)
- T1: plays through on desktop (click token, I / Esc datasheet, Select all + one drag); 2026-12-24.
