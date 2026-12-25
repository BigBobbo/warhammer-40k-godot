# SM prefix-only rows (R1 coverage 6ad6dece9): 27 bound, SM complete 74 -> 101 / 101

Z5, patch `.llm/patches/z5-sm-prefix-rows-on-y2-17f556c7c.patch` (Y2 tip 17f556c7c; `git am -3` clean, same tree).
run-all on that tip: SM complete 74 -> 101, SW 20 -> 23, all complete 403 -> 436, no row worse, pins 442/442.

| row @cut | stop | binding (harness unless noted) |
|---|---|---|
| ab_a_sentinel_protocols @6, enh_laurels_of_vigilance @8 | AutoDeclineOverwatch | `skip_overwatch_toggle` (Main.tscn default ON; Movement only at 11e) gates mainWindowPolicy; laurels also needed StratagemDialog Use_* names; sentinel `StratagemManager._usage_history` |
| ab_a_wargear @17 | click_unit in Command | no game effect: CommandController consumes board clicks only with an armed board pick |
| ab_c_formations @8 | FormationsDialog grant picker | `formations_grant` (rows from SMAbilitiesC.formation_choices/candidates, pick, Apply -> SM11E_FORMATION_GRANT); `scout_read` (str(float)); ENGINE: FormationsPhase grant adds the GameEventLog player entry (FormationsPhase.gd:607-609) |
| adaptive_strategy @18, duty_is_never_done @26 | StratagemDialog Use .text | `window_dialog_read` use_text (StratagemDialog._create_offer_card texts); SWCommon.doctrine_active_id; duty: token hidden |
| layered_ceramite @19 | StratagemTargetDialog Pick_ null | `window_dialog_read` pick_exists (window + S panel prompts); RulesEngine get_unit_fnp_vs / make_rng / apply_mortal_wounds |
| aggressive_disembarkation @27 | DisembarkDialog OK script | MovementPhase's own dialog (`disembark_dialog_requested`), `disembark_dialog_script`; TransportManager.is_position_within_disembark_range |
| ar_combat_doctrines @55, det_death_blow @7 | charge unit_selector | `charge_panel` unit_pick_id; framed list read; ChargeUnitSelector scroll; `return main.charge_controller.active_unit_id` |
| armoured_impact @19 | H.gs() | m3b `gs()` |
| det_ancient_exhortation @41 | fight dock click_through | bare `var main` header accepted |
| det_assault_mastery @6 | SW11eDoctrine_assault text | `sw_doctrine_read` (SWArmyRules11e._build_doctrine_box text / disabled) |
| det_shadow_masters @4, det_vanguard_ambushers @4 | `var tm = TerrainManager` | PARTLY_BOUND alias |
| enh_corporeum_reliquary @7 | Main.unit_list | `main_unit_list_read` (Main._refresh_unit_list_inner MOVEMENT rows, REINFORCEMENTS) |
| enh_honour_of_vigilance @14 | CommandRerollDialog HeaderLabel | `reroll_header` (Movement advance free_ability_name; Charge ability / command re-roll) |
| enh_immovable_conquerors @5 | MissionManager._unit_oc_in_range | bound (+ has_method); SWCommon.objective_by_id |
| gunship_extraction @41, tactical_withdrawal @40 | _find_unit_token | `token_hidden` (Main._recreate_unit_visuals token rule) |
| mortis_snares @28 | H._pos | m3a `_pos`; SWCommon.group_in_objective_range |
| point_blank_brutality @25 | CloseQuartersShooting.new() | CODEX_LOADS weapon_allowed |
| storm_of_devastation @25 | ModifierStack.attack_ignores_cover | host; TerrainManager.unit_has_cover_11e |
| strike_from_the_shadows x2 @9 | H.ruin_under | m3a `ruin_under` |
| transhuman_swiftness @52 | FightSelectionPanel Fight_ | `fight_selection_read` (last fight_selection_required data) |
| wind_swift_evasion @45 | `"sm11e_fight_move" in phase` | PHASE_MEMBER_DECLARED_IN (FightPhase.gd:59), default {} |

Side effects / flags:
- fire_overwatch_end_of_movement_11e now runs past the toggle (cut 8 -> run-time cut 59): the AllocationGroupOverlay over
  the Movement phase's snap-shot saves is a run-time cut here. Y4 binds that overlay (removes the cut): the row plays whole,
  53 steps, no cut — .llm/patches/y4-movement-snap-saves-on-y2-17f556c7c+z5-sm-prefix.patch on claude/w40k-y4-shooting (Y4's report, not re-run here).
- fire_overwatch_decline_11e, fullauto_load_stats_11e, sw11e_coordinated_strike / grimnars_command / wolf_totems also gain.
- Engine gap noted, not fixed (Z3 area): FormationsPhase SW11E_SPLIT_UNIT also lacks Godot's GameEventLog player entry (FormationsPhase.gd:584-586).
