# Z5 — SM / SW scenario cuts: PARKED (2026-12-23)

Parked by user decision (coordinator, 23:33): Orks / Custodes first. Resume from here.

## Where it stopped

- Harness: Y2's `claude/w40k-y2-command` scenario harness (`web/packages/engine/test/support/scenarios/`), patches in
  `.llm/patches/` (git am -3 on Y2's tip).
- Applied by Y2: blocks 2-4 (block 4 = SM / SW codex modules, helper codex()/common()/det()/mods/charge).
- Sent with this park: block 5 (SM / SW remainder; CommandPhase game-log lines) and block 6 (Y2's handed-off rows;
  ShootingPhase `_window_exempt_action`), on Y2 2cdef7ab5 — `.llm/patches/z5-block5-*.patch`, `z5-block6-*.patch`.
- After blocks 5-6 (run-all, Y2 2cdef7ab5): sm11e_ complete 74 / 101, sw11e_ 20 / 32 (were 36 / 6 before block 4).

## SM / SW rows still cut (run-all after block 6)

| id | outcome | played | cut at |
|---|---|---|---|
| sm11e_ab_a_sentinel_protocols | pass | 6/83 | 6 click_if_visible |
| sm11e_ab_a_wargear | pass | 12/21 | 17 click_unit_board (run time: click_unit U_CAPTAIN_A: a click in phase 6 (not emulated)) |
| sm11e_ab_c_formations | pass | 3/24 | 8 execute_script |
| sm11e_adaptive_strategy | pass | 13/36 | 18 execute_script |
| sm11e_aggressive_disembarkation | pass | 21/48 | 27 execute_script |
| sm11e_ar_combat_doctrines | pass | 41/68 | 55 execute_script |
| sm11e_armoured_impact | pass | 14/31 | 19 execute_script |
| sm11e_det_ancient_exhortation | pass | 32/46 | 41 execute_script |
| sm11e_det_assault_mastery | pass | 5/18 | 6 execute_script |
| sm11e_det_death_blow | pass | 6/28 | 7 execute_script |
| sm11e_det_shadow_masters | pass | 3/49 | 4 execute_script |
| sm11e_det_vanguard_ambushers | pass | 3/24 | 4 execute_script |
| sm11e_duty_is_never_done | pass | 22/40 | 26 execute_script |
| sm11e_enh_corporeum_reliquary | pass | 6/20 | 7 execute_script |
| sm11e_enh_honour_of_vigilance | pass | 12/22 | 14 execute_script |
| sm11e_enh_immovable_conquerors | pass | 4/11 | 5 execute_script |
| sm11e_enh_laurels_of_vigilance | pass | 7/31 | 8 click_node |
| sm11e_gunship_extraction | pass | 33/43 | 41 execute_script |
| sm11e_layered_ceramite | pass | 13/29 | 19 execute_script |
| sm11e_mortis_snares | pass | 20/47 | 28 execute_script |
| sm11e_point_blank_brutality | pass | 20/32 | 25 execute_script |
| sm11e_storm_of_devastation | pass | 20/36 | 25 execute_script |
| sm11e_strike_from_the_shadows_shadow_force | pass | 8/35 | 9 execute_script |
| sm11e_strike_from_the_shadows_shock_force | pass | 8/35 | 9 execute_script |
| sm11e_tactical_withdrawal | pass | 31/42 | 40 execute_script |
| sm11e_transhuman_swiftness | pass | 41/54 | 52 execute_script |
| sm11e_wind_swift_evasion | pass | 34/50 | 45 execute_script (run time: 'sm11e_fight_move' in <PhaseInstance>: which phase scripts declare it is not tabl |
| sw11e_ab_enemy_shooting | pass | 116/130 | 126 execute_script (run time: '_ork11e_followup' in <PhaseInstance>: which phase scripts declare it is not tab |
| sw11e_ab_unit_split | pass | 2/24 | 7 click_node |
| sw11e_ar_combat_doctrines | pass | 36/64 | 50 execute_script |
| sw11e_battle_instincts | pass | 18/37 | 24 execute_script |
| sw11e_coordinated_strike | pass | 36/47 | 45 execute_script |
| sw11e_det_great_wolf_watches | pass | 11/24 | 16 click_node |
| sw11e_enh_grimnars_mark | pass | 9/22 | 14 click_node |
| sw11e_enh_wolf_touched | pass | 14/19 | 15 execute_script |
| sw11e_fenrisian_ferocity | pass | 20/28 | 25 execute_script |
| sw11e_grimnars_command | pass | 13/40 | 19 execute_script |
| sw11e_impetuosity | pass | 18/36 | 24 execute_script |
| sw11e_wolf_totems | pass | 13/29 | 19 execute_script |

## Families seen (next steps when resumed)

- Stratagem-card button texts (`StratagemDialog/.../Use_<id>_<unit>_<opt>.text`): adaptive_strategy, duty_is_never_done,
  grimnars_command — the dialog's per-option labels.
- Terrain setups (`TerrainManager.terrain_features` append, `H.ruin_under`, `_passes_dense_11e`): shadow_masters,
  vanguard_ambushers, strike_from_the_shadows ×2, fenrisian_ferocity — need the harness's terrain host.
- Charge panel unit list reads (`charge_controller.unit_selector`): combat_doctrines ×2, death_blow (Z2's charge panel).
- Token visibility (`ScenarioRunner._find_unit_token`): gunship_extraction, tactical_withdrawal, coordinated_strike (board).
- Ork11eReactiveMovePanel header: battle_instincts, impetuosity.
- HeroicInterventionDialog Fray / Leap rows: great_wolf_watches, grimnars_mark.
- One-offs: DisembarkDialog OK (aggressive_disembarkation), FormationsDialog pick (ab_c_formations), CommandRerollDialog
  header (honour_of_vigilance), SWCommon.objective_by_id (immovable_conquerors), ModifierStack.attack_ignores_cover
  (storm_of_devastation), CloseQuartersShooting (point_blank_brutality), Main unit_list (corporeum_reliquary),
  phase members sm11e_fight_move / _ork11e_followup not declared (wind_swift_evasion, ab_enemy_shooting).
