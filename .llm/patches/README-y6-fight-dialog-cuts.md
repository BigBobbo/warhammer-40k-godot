# Y6: fight-dialog scenario cuts (for Y2's harness, claude/w40k-y2-command c48072ce)

One-commit `git am` form for Y2 843086b7: `y6-fight-dialog-cuts-on-y2-843086b7.patch` (both parts below in one commit; `git am -3` verified; run-all on 843086b7 + it: ork 62 complete, cus 49).

Apply in this order (both apply cleanly on c48072ce):
1. `y6-fight-preview-caps-on-y2-c48072ce.patch` — engine (Y6's files; the same change is on claude/w40k-y6-fight e5378175):
   `fightConsolidationDistance` (FightPhase._get_consolidation_distance, FightPhase.gd:2853) and `fightEffectiveMoveCap`
   (_fight_effective_move_cap) as fight preview queries; `effectiveMoveCap` exported from validate.ts.
2. `y6-fight-dialog-scenario-cuts-on-y2-c48072ce.patch` — harness (Y2's files):
   - CounterOffensiveDialog Decline -> DECLINE_COUNTER_OFFENSIVE {player: fight.counter_offensive_player} while
     fight.awaiting_counter_offensive (FightController._on_counter_offensive_declined).
   - FightResolutionDock DockFastButton -> press the dock's primary through every staged pause (_on_fast_pressed).
   - PileInStepPanel PileIn_<uid> / ConsolidationStepPanel Consolidate_<uid> -> CUS11E_SELECT_PILE_IN_UNIT /
     CUS11E_SELECT_CONSOLIDATION_UNIT when the owner has a step-window stratagem (player_has_window_stratagem over
     CustodesCodex11e / SMCodex11e, FightController._cus11e_route_step_unit); otherwise unsupported (the dialog +
     interactive movement is not emulated).
   - PileInDialog / ConsolidateDialog Confirm with nothing dragged -> PILE_IN / CONSOLIDATE {movements: {}, rotations: {}}
     for the unit the engine's codex_reactive_move decision named (_on_pile_in_confirmed / _on_consolidate_confirmed).
   - click_node {button_text: "End Pile In (Player N)" / "End Consolidation (Player N)"} and the tree-walk script that
     presses those labels -> END_PILE_IN / END_CONSOLIDATION for the step's player.
   - phase bindings `_get_consolidation_distance`, `_fight_effective_move_cap`; CustodesCodex11e `pile_in_inches`.

run-all, Y2 c48072ce vs c48072ce + both patches (played steps compared per scenario; nothing got worse):

| scenario | before | after |
|---|---|---|
| ork11e_crazed_rampage | 36 steps, cut at CO Decline | complete (51) |
| ork11e_orks_is_never_beaten | 42, cut | complete (57) |
| ork11e_too_arrogant_to_die | 36, cut | complete (38) |
| cus11e_lightning_wrath | 8, cut | complete (22) |
| sm11e_tactical_focus | 21, cut | complete (31) |
| ork11e_enh_surly_as_a_squiggoth | 28, cut at CO Decline | 208, cut at MissionDiscardDialog (Y1/Y2) |
| ork11e_infested_war_zone_melee_defender_saves | 23 | 25, cut at the manual AllocationGroupOverlay Confirm (Y2) |
| --only ork complete | 59 | 62 |
| --only cus complete | 47 | 49 |

Totals: ork 139 scenarios (138 pass, 1 unsupported) and cus 100 (90 pass, 5 unsupported, 5 decision-cut) both before and after; pins agree 78/78 and 59/59.
