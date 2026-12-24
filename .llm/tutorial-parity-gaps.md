# Tutorial parity gaps (AI2, Phase 5 row 9)

Godot's lessons (40k/data/tutorials/lessons) drive controls the web game does not have yet. Rule (coordinator,
2026-12-24): a web override of a lesson step is allowed only where the feature is truly missing; each row names
the feature and an owner and is an open parity gap. Rows are confirmed with the owner before they are listed.

| # | Lesson / step | Godot feature | Web today | Owner (proposed) | Status |
|---|---|---|---|---|---|
| 1 | T6 pile_in_move | Auto Pile In / Auto Consolidate (PileInDialog.gd:77, FightController.auto_pile_in_movements: the AI pile-in solver, then review + Confirm / Reset) | ui-kit PileInDialog has only the board move, Confirm move and Skip | UI: Y5 (prompt); solver entry: AI2 (ai/src/move/pile-in.ts computePileInAction) | confirmed missing (Y6, 8151e0e2f) |
| 2 | T6 pick_fighter / assign_attacks rewind | Fighter-selection list (FightController._build_fight_selection_panel :366) | SELECT_FIGHTER only as the selected unit's action on the board | board (Z2/Y4) or ui-kit (Y5) | confirmed missing (Y6) |
| 3 | T6 roll_it_out / enemy_swings | Fight resolution dock (FightResolutionDock.gd: staged pauses, re-roll chips, Fast Roll) | staged steps as #phase-actions buttons; no dock, no Fast Roll | Y4 (owns the shooting dock) | confirmed missing (Y6) |
| 4 | T1 controls_reference_open/close | In-game hotkey help / settings | ui-kit has mountHotkeyHelp / mountSettings; not mounted in-game | Y5 (mounts settings in-game per the coordinator; Y1 reviews) | asked Y5 to mount hotkey help with settings; coordinator 2026-12-24: in Y5's series (Shift+/, ?, phone ? button), lands with Y1 |
| 5 | T1 move_grots / confirm_grots, T3 boyz_move_after_disembark / wagon_move / wagon_confirm | Staged move + a separate End This Unit's Move (CONFIRM_UNIT_MOVE) | a drop sends BEGIN + STAGE_MODEL_MOVE + CONFIRM_UNIT_MOVE at once (flows.ts unitMoveActions) | board: Y3 | confirmed missing (Y3, 6d2b1a52); Y3 landing it (local 049af49e: a drop stages, #end-unit-move confirms); the row-5 overrides go when it reaches the checkpoint |
| 6 | T3 wagon_turn (and T2 rotate_wagon) | Rotate a vehicle 15° a tap (Q/E) while moving / placing it | moving: STAGE_MODEL_MOVE keeps the rotation, no rotate keys or buttons; deploying on cp17: Q / E only (no ⟲/⟳ for touch) | board: Y3 (move, next after staged move) / Z3 (deploy) | movement: confirmed missing (Y3). Deploy: ⟲ / ⟳ (#deploy-rotate-left/right) and the mouse wheel are on Z3's claude/w40k-z3b-space-wolves, not in cp17; the T2 touch text goes when they reach the checkpoint |
| 7 | T3 disembark_place | Disembark placement one model at a time inside the ring | the whole formation (a fixed 2×5 grid) follows the pointer, one click places it; no single-model drag for a disembark draft (interact.ts placedKind) | board: Z2 (BoardUI.beginMove kind 'disembark'; the ui-kit dialog only chooses) | BLOCKS T3 on cp17: in tutorial_postdeploy no click fits the 2×5 grid wholly within 3" of the Battlewagon (best 3.1"), so Confirm move never enables. Z2 5118763ed (z2 724a99604): one click beside the hull fits the squad, then any ghost can be dragged; re-walk T3 when it reaches the checkpoint; coordinator 2026-12-24: on Z2 5699963e8 |
| 8 | T1 camera (pan / zoom checklist) | Board camera: pan + zoom from real input | not in cp17; Z2's camera (25b2fb64d) is on Z2's tip, which has not merged cp17 yet | board: Z2 | camera + `w40k-camera` gesture event on Z2's tip (next push); the tutorial latches it (probes.ts); gap closes when Z2 reaches the checkpoint; coordinator 2026-12-24: on Z2 5699963e8 |
| 9 | T1 summary bullets | "Forgot a control? The pause menu (Escape …) lists every key" | no in-game pause menu (hotkey help / settings: row 4) | app: Y5 / Y1 | wording follows row 4 |
| 10 | T5 move_in / confirm | Staged charge: drag / Snap to Contact, then a separate Confirm Charge Moves | a drop or Snap sends APPLY_CHARGE_MOVE + COMPLETE_UNIT_CHARGE at once | board: Z2 (offers a staged option) | confirmed missing (Z2); the lesson plays as is (confirm completes with the Snap); Z2 in gates: drop / Snap leave ghosts, #confirm-charge sends the APPLY, #undo-charge-model; T5 e2e then clicks Confirm after Snap |
| 11 | T3 disembark_start / disembark_place | Cancel a disembark placement (DisembarkController.gd:444 Esc, cancel_placement() on switching unit) | after DISEMBARK_UNIT the placement prompt has no way out (no Cancel, Esc and other units do nothing); with row 7 the player is stuck | board: Z2 (done: 5118763ed, Esc / cancelMove -> BoardUIOptions.onMoveCancel) + the host closing the prompt: Y5 (asked by Z2) | board side done on Z2's tip; open until the app wires onMoveCancel; coordinator 2026-12-24: ui-kit Y5 5b07ee6c boardMoveCancelled(hud); Y1 wires it |
| 12 | T7 mission_choice / waaagh | The guards dialog opens straight after the drawn-missions review; WAAAGH! is a command-panel button | the Ork WAAAGH! prompt (ui-kit codex/orks.ts) comes before the mission prompts (prompt.ts pendingRequests: codexRequests before missionRequests), and it has no dismiss, so the guards wait behind it | ui-kit: Z1 (Ork prompts, d0d6699c4) / Y5 (prompt order) | found in the walk; T7 overrides: mission_choice allows CALL_WAAAGH and names both, waaagh also done on waaagh_active |
| 13 | T2 nudge_wagon | Pick a placed model back up and drop it elsewhere (DeploymentController is_repositioning / reposition_commits) | cp17: Undo / Reset only | board: Z3 (deploy draft) | Shift+click / tap lifts a placed model on Z3's claude/w40k-z3b-space-wolves (g.deploy-draft[data-lifted]), not in cp17; the probes read it already; the skip goes when it reaches the checkpoint |
| 14 | T6 pile_in_move on a phone | (web only) move one model of a pile-in / consolidate | a fight-move draft moves one model only with Shift-drag; no Box select or tap-to-pick during the draft, so touch moves the whole unit | board: Z2 (interact.ts draft drag) / Y6 (fight) | found in the phone walk; the phone text confirms the pile-in in place; Z2 eafce52fd: on touch, hold a model ~450 ms (data-held) then drag moves only it; the phone override + e2e switch to it after the merge |

Not gaps (handled without an override):
- T1 hint_bar: pad only; skipped on keyboard / touch as in Godot (the web has no pad).
- T1 move_grots select-all: exists (#group-select button[data-ui="group-all"], box select, Ctrl/Cmd-click; Y3).
- T3 wagon_mode: Advance exists as one BEGIN_ADVANCE button that also locks the mode (Godot's radio + Confirm Movement Mode in one click; Y3): only the prompt's wording is adapted.
- T7 stratagems: the desktop stratagem pane is always shown by design (Y5); the step completes on sight; on phone it is the Stratagems tab.
- T4 dice_log: after Complete shooting the board auto-selects the next shooter (SELECT_SHOOTER auto_selected); the step refuses it and logs "blocked action". Godot's ShootingController auto-selects the same way and its gate refuses it too: parity, not a gap.
- One web gesture sends several actions (a drop: BEGIN + STAGE + CONFIRM_UNIT_MOVE; Snap to Contact: APPLY_CHARGE_MOVE + COMPLETE_UNIT_CHARGE). When an early one finishes a step, the rest still pass the step they were made under for 750 ms (packages/tutorial runner GESTURE_GRACE_MS, its allow-list only). Godot sends each with its own click.
- Wording only (overrides with gap null): the web names or places the control differently, no feature is missing. T2 embark_boyz (dropdown), roll_off (Roll off / Deploy first buttons), confirm_wagon / deploy_grots (Off the board, Place on the board, Confirm Deploy); T3 disembark_start (Off the board + Disembark button), wagon_mode (Advance button).

Y1 hook: PlayDeps.hooks landed in 99d4b3c9d (claude/w40k-y1-missions-scoring).

Plan (coordinator): after wave 10, drop the overrides whose rows have landed and re-walk all 7 lessons on desktop + phone. Rows 1 / 2 / 3 / 12 / 13 / 14 routed by the coordinator.

Pending: Z2 row 14; Z2's camera and disembark (rows 7, 8, 11) and Z3's deploy rotate / lift (rows 6, 13) reaching the checkpoint; Y3's staged move (row 5). The T2 probes read the deploy draft's DOM (g.deploy-draft[data-placed], [data-lifted], the ghost's rotate()); Z3 offered DD.ghostRotation / defaultFacing, which the board package does not export.

## Overrides in use (apps/game/src/ui/tutorial/overrides.ts; each names its row, or null for wording)
- T1 move_grots (5): allow CONFIRM_UNIT_MOVE, done on the move, the drop locks it in. confirm_grots (5): skipped.
- T2 rotate_wagon (6): touch text says to skip (no turn buttons); wording. nudge_wagon (13): skipped. embark_boyz, roll_off, confirm_wagon, deploy_grots: wording.
- T3 boyz_move_after_disembark (5), wagon_move (5: done on CONFIRM_UNIT_MOVE, not STAGE): allow CONFIRM_UNIT_MOVE. wagon_turn (6), wagon_confirm (5): skipped. disembark_start, wagon_mode: wording.
- T6 pile_in_move (1; phone 14): no Auto Pile In, Shift-drag; phone confirms in place. pick_fighter (2): the Select button. roll_it_out, enemy_swings (3): the action buttons.
- T7 mission_choice, waaagh (12): see row 12.
- Skipped by the player, no override: T1 camera (8, until Z2's camera reaches the checkpoint), T1 controls_reference_open/close (4), T3 disembark_start / disembark_place / boyz_move_after_disembark (7, 11).

## Walk status (scratch worktree: cp17 33d1dd4fa + this branch + a temporary copy of Y1's hook; 2026-12-24)
Each lesson walked to its summary by a Playwright script driving the real controls (clicks, drags, keys), desktop 1600×1000 and phone 412×915 (touch), no page errors:
- T1: desktop + phone. Camera and controls reference skipped (rows 8, 4).
- T2: desktop + phone. Formations dropdowns, roll-off buttons, the app's roll-off dialog for the AI's step (#rolloff-ai), Place on the board, Q / E turn the wagon, Tight five a click, Confirm Deploy. Phone: no turn buttons (row 6).
- T3: desktop + phone with disembark skipped (rows 7, 11 block it); Advance, Keep Roll, one drag, End Movement + its confirm.
- T4: desktop + phone. Select shooter, weapon rows, Confirm, the dice dock to Complete shooting, Dice tab, End + summary dialog. Note: assigning the first weapon to a unit assigns all three, so aim_first_gun and aim_da_rest pass together.
- T5: desktop + phone. Declare (target + Declare charge), Roll, Keep Roll, Snap to Contact, End.
- T6: desktop (Shift-drag the back rank: all 11 in engagement range) + phone (pile in confirmed in place, row 14). Select, decline Epic Challenge, Fight!, the action buttons, Roll saves.
- T7: desktop + phone. Review Continue, CALL DA WAAAGH!, Keep Auto Picks, Stratagems tab (phone), End Command + its confirm.
Card placement on the web: the card docks top / bottom / middle, whichever covers the fewest of the anchor, an open prompt, the deployment zone while placing and the units that can act; a modal prompt lifts the strict dimming; on a phone the card folds to its bark line on the first touch outside it (steps without Continue) or when it would cover an open prompt, and opens again on the next step or with its hint.
