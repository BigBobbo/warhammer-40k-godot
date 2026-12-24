| item | kind | Godot trigger | web offered? | usable by clicks D/P | evidence |
|---|---|---|---|---|---|
| War Cry / Call a WAAAGH! | army rule | command_phase (OrkWaaaghBox + rule card ork11e_rule_war_cry) | yes | reachable D+P | z3-cmc `ork_war_cry_reactive` (Z3, P2 calls War Cry in P1's turn) + `ork_command_abilities` (CALL DA WAAAGH!); builder `e2e-orks-codex-game.mjs` (Z1): WAAAGH! "Not now" after the mission dialogs; sweep: War Cry used; sweep: D brute_bosses R1 COMMAND ork11e_war_cry; D blitz_brigade R1 COMMAND ork11e_war_cry; run-all: `ork11e_waaagh_free_reroll_war_cry` |
| Waaagh! free advance re-roll | army rule | MovementPhase _awaiting_reroll_decision (CommandRerollDialog, free_ability) | yes | reachable D+P | ui-kit `scripts/e2e.ts:189` (Y5): "Waaagh! — Free Re-roll - Player N" prompt (free, no CP) rendered from state; run-all: `ork11e_waaagh_free_reroll_war_cry` |
| Unpredictable Genius — Hop Splat (Madcap Meks) | detachment | Hop Splat window | yes | offered (engine scenario); clicks not proven | run-all: `ork11e_det_madcap_meks` |
| Powers of da Waaagh! — Roar of Mork (Wurrband) | detachment | rule card + Roar pick | yes | offered (engine scenario); clicks not proven | run-all: `ork11e_det_wurrband` |
| Powers of da Waaagh! — Visions of Violence (Wurrband) | detachment | rule card | yes | offered (engine scenario); clicks not proven | run-all: `ork11e_det_wurrband` |
| Try Dat Button! (Dread Mob) | detachment | rule card (variants) | yes | reachable D+P | e2e: `shooting.ts shoot_orks_attack`; run-all: `ork11e_det_dread_mob` |
| Skyborne Loons (Flyboyz reserves points) | detachment | Formations reserves total | yes | offered (engine scenario); clicks not proven | run-all: `ork11e_det_flyboyz` |
| BREAKIN' HEADS (War Horde) | stratagem | unit_battle_shocked | yes | reachable D+P | e2e: `z3-cmc ork_breakin_heads`, `z3-cmc-ork ork_breakin_heads`, `z3-cmc-ork ork_command_abilities`; run-all: `ork11e_breakin_heads` |
| HIT 'EM HARDER (War Horde) | stratagem | unit_selected_to_fight | yes | reachable D+P | e2e: `fight`, `shooting.ts fight_declined_window`, `shooting.ts fight_dialog`; run-all: `ork11e_hit_em_harder_own_turn`, `ork11e_hit_em_harder_opponent_turn` |
| ORKS IS NEVER BEATEN (War Horde) | stratagem | enemy_targets_unit_fight | yes | reachable D+P | e2e: `shooting.ts fight_dialog`; run-all: `ork11e_orks_is_never_beaten` |
| MOW 'EM DOWN (War Horde) | stratagem | unit_selected_to_fight | yes | reachable D+P | e2e: `fight`; run-all: `ork11e_mow_em_down`, `ork11e_charge_flags_end_of_turn` |
| FUNGUS-FUEL INJECTION (War Horde) | stratagem | unit_selected_to_move | yes | reachable D+P | e2e: `z1-ork-reach fungus_fuel_injection`; run-all: `ork11e_fungus_fuel_injection` |
| CLOSE-RANGE DAKKA (War Horde) | stratagem | unit_selected_to_shoot | yes | reachable D+P | e2e: `shooting.ts shoot_custodes_defend`, `shooting.ts shoot_firing_deck`, `shooting.ts shoot_orks_abilities`, `shooting.ts shoot_orks_attack`; run-all: `ork11e_deferred_window_panel_refresh`, `ork11e_close_range_dakka` +1 |
| VINDICTIVE ARTILLERISTS (Madcap Meks) | stratagem | unit_selected_to_shoot | yes | reachable D+P | e2e: `shooting.ts shoot_orks_abilities`, `shooting.ts shoot_orks_attack`; run-all: `ork11e_vindictive_artillerists` |
| INFESTED WAR ZONE (Runt Swarm) | stratagem | enemy_unit_has_attacked | yes | reachable D+P | e2e: `shooting.ts shoot_custodes_attack`; run-all: `ork11e_infested_war_zone`, `ork11e_infested_war_zone_defender_saves` +1 |
| SCARPER! (Runt Swarm) | stratagem | enemy_ended_move | yes | reachable D+P | e2e: `z1-ork-reach scarper`; run-all: `ork11e_scarper_drag_hint_cleared`, `ork11e_ai_takeover_pending_followup` +3 |
| GROT SHIELDS (Runt Swarm) | stratagem | enemy_targets_unit_shooting | yes | reachable D+P | e2e: `reactive-stratagems`, `shooting.ts shoot_orks_defend`; run-all: `ork11e_reactive_core_then_codex`, `ork11e_grot_shields` |
| DRIVE-BY BUSTIN' (Wreckas) | stratagem | unit_selected_to_shoot | yes | reachable D+P | e2e: `z1-ork-reach drive_by_bustin`; run-all: `ork11e_drive_by_bustin` |
| GRAB IT (Wreckas) | stratagem | unit_has_shot | yes | reachable D+P | e2e: `shooting.ts shoot_orks_abilities`, `shooting.ts shoot_orks_attack`; run-all: `ork11e_auto_shoot_grab_it`, `ork11e_grab_it` +1 |
| GUN-CRAZY SHOW-OFFS (Wreckas) | stratagem | enemy_has_shot | yes | offered (engine scenario); clicks not proven | run-all: `ork11e_gun_crazy_show_offs` |
| TOO ARROGANT TO DIE (Bully Boyz) | stratagem | enemy_targets_unit_fight | yes | offered (engine scenario); clicks not proven | run-all: `ork11e_too_arrogant_to_die` |
| ARMED TO DA TEEF (Bully Boyz) | stratagem | unit_selected_to_shoot, unit_selected_to_fight | yes | reachable D+P | e2e: `fight`; run-all: `ork11e_armed_to_da_teef` |
| HULKING BRUTES (Bully Boyz) | stratagem | enemy_targets_unit_shooting | yes | reachable D+P | e2e: `reactive-stratagems`, `shooting.ts shoot_custodes_attack`; run-all: `ork11e_hulking_brutes` |
| WHERE D'YA FINK YOU'RE GOING? (Da Big Hunt) | stratagem | enemy_selected_to_fall_back | yes | offered (engine scenario); clicks not proven | run-all: `ork11e_where_dya_fink` |
| GOADED INTO ACTION (Da Big Hunt) | stratagem | enemy_has_shot | yes | reachable D+P | board `scripts/e2e.ts:2431-2468` (Z2): enemy_has_shot window card clicked, surge panel (D6, Re-roll) — window reached by engine set-up; shooting.ts covers the same `ORK11E_REACTIVE_MOVE_*` panel for GRAB IT; run-all: `ork11e_goaded_into_action` |
| INSTINCTIVE HUNTERS (Da Big Hunt) | stratagem | fight_phase_end | yes | offered (engine scenario); clicks not proven | run-all: `ork11e_instinctive_hunters` |
| CRAZED RAMPAGE (Dread Mob) | stratagem | enemy_targets_unit_fight | yes | offered (engine scenario); clicks not proven | run-all: `ork11e_crazed_rampage` |
| DREAD POWER (Dread Mob) | stratagem | movement_phase_start | yes | offered (engine scenario); clicks not proven | run-all: `ork11e_dread_power`, `ork11e_waaagh_riled_up_11e` |
| STOMPING JUGGERNAUT (Dread Mob) | stratagem | unit_selected_to_move, unit_declares_charge | yes | offered (engine scenario); clicks not proven | run-all: `ork11e_stomping_juggernaut`, `ork11e_stomping_juggernaut_charge` |
| KUSTOM DAKKA (Shoota Boyz) | stratagem | unit_selected_to_shoot | yes | reachable D+P | e2e: `shooting.ts shoot_custodes_defend`, `shooting.ts shoot_orks_abilities`, `shooting.ts shoot_orks_attack`; run-all: `ork11e_kustom_dakka` |
| GLOWIN' DAKKA (Shoota Boyz) | stratagem | unit_selected_to_shoot | yes | reachable D+P | e2e: `shooting.ts shoot_custodes_defend`, `shooting.ts shoot_orks_abilities`, `shooting.ts shoot_orks_attack`; run-all: `ork11e_glowin_dakka` |
| NEVER ENOUGH DAKKA (Shoota Boyz) | stratagem | unit_selected_to_shoot | yes | reachable D+P | e2e: `shooting.ts shoot_custodes_defend`, `shooting.ts shoot_orks_abilities`, `shooting.ts shoot_orks_attack`; run-all: `ork11e_never_enough_dakka` |
| FLYIN' HEADBUTT (Flyboyz) | stratagem | unit_destroyed | yes | offered (engine scenario); clicks not proven | run-all: `ork11e_flyin_headbutt_ai_attacker_defender_saves`, `ork11e_flyin_headbutt_defender_saves` +1 |
| LONG, UNCONTROLLED BURSTS (Flyboyz) | stratagem | unit_selected_to_shoot | yes | reachable D+P | e2e: `shooting.ts shoot_orks_abilities`, `shooting.ts shoot_orks_attack`; run-all: `ork11e_long_uncontrolled_bursts` |
| WHIRLIGIG EVASION (Flyboyz) | stratagem | enemy_ended_move | yes | reachable D+P | e2e: `z1-ork-reach whirligig_evasion`; run-all: `ork11e_whirligig_evasion` |
| DELICIOUS EATING SQUIGS (Kult of Speed) | stratagem | movement_phase_active | yes | offered (engine scenario); clicks not proven | run-all: `ork11e_delicious_eating_squigs`, `ork11e_delicious_eating_squigs_after_move` |
| DAKKASTORM (Kult of Speed) | stratagem | unit_selected_to_shoot | yes | reachable D+P | e2e: `shooting.ts shoot_orks_abilities`, `shooting.ts shoot_orks_attack`; run-all: `ork11e_autoselect_first_shooter`, `ork11e_dakkastorm` +1 |
| SPEEDIEST FREEKS (Kult of Speed) | stratagem | enemy_targets_unit_shooting | yes | reachable D+P | e2e: `reactive-stratagems`; run-all: `ork11e_speediest_freeks` |
| KEEP IT RUNNIN' (Blitz Brigade) | stratagem | fight_phase_end | yes | offered (engine scenario); clicks not proven | run-all: `ork11e_keep_it_runnin` |
| READIED BRAWLERS (Blitz Brigade) | stratagem | unit_ended_normal_move | yes | reachable D+P | e2e: `z1-ork-reach gut_hatch`, `z1-ork-reach readied_brawlers`; run-all: `ork11e_readied_brawlers` |
| IMPENDING KRUNCH (Blitz Brigade) | stratagem | unit_ended_charge_move | yes | reachable D+P | e2e: `z3-cmc ork_impending_krunch`; run-all: `ork11e_impending_krunch` |
| UNBRIDLED CARNAGE (Green Tide) | stratagem | unit_selected_to_fight | yes | reachable D+P | e2e: `fight`; run-all: `ork11e_unbridled_carnage` |
| MOB MENTALITY (Green Tide) | stratagem | battle_shock_step_start | yes | reachable D+P | e2e: `z3-cmc ork_mob_mentality`, `z3-cmc-ork ork_mob_mentality`; run-all: `ork11e_mob_mentality` |
| 'ERE WE GO (Green Tide) | stratagem | unit_selected_to_move | yes | offered (engine scenario); clicks not proven | run-all: `ork11e_ere_we_go` |
| DUBIOUS RESTRAINT (Taktikal Brigade) | stratagem | movement_phase_start, movement_phase_end | yes | offered (engine scenario); clicks not proven | run-all: `ork11e_dubious_restraint` |
| MIND MOSTLY ON THE MISSION (Taktikal Brigade) | stratagem | unit_selected_to_move | yes | offered (engine scenario); clicks not proven | run-all: `ork11e_mind_mostly_on_the_mission` |
| WHILE THEIR BACKS ARE TURNED (Taktikal Brigade) | stratagem | movement_phase_end | yes | reachable D+P | e2e: `z1-ork-reach while_their_backs_are_turned`; run-all: `ork11e_while_their_backs_are_turned` |
| Boss' Ammo Runt | ability | unit_selected_to_shoot | yes | reachable D+P | e2e: `shooting.ts shoot_orks_abilities`; sweep: D brute_bosses R1 SHOOTING unit_selected_to_shoot; run-all: `ork11e_ab_boss_ammo_runt` |
| Intimidating Motivation | ability | unit_selected_to_move, unit_ended_normal_move | yes | reachable D only | sweep: D brute_bosses R1 MOVEMENT unit_selected_to_move; D blitz_brigade R1 MOVEMENT unit_selected_to_move; run-all: `ork11e_ab_intimidating_motivation` |
| Krushin' Impetus | ability | unit_ended_charge_move | yes | offered (engine scenario); clicks not proven | run-all: `ork11e_ab_krushin_impetus` |
| Fix Dat Armour Up | ability | battle_shock_step_start | yes | reachable D+P | e2e: `z3-cmc-ork ork_command_abilities`; run-all: `ork11e_ab_fix_dat_armour_up` |
| Makari, Hoist Dat Banner! | ability | movement_phase_start | yes | reachable D+P | e2e: `z1-ork-reach makari`; run-all: `ork11e_ab_makari` |
| Kunnin' Infiltrator | ability | fight_phase_end | yes | reachable D+P | e2e: `fight`; run-all: `ork11e_ab_kunnin_infiltrator` |
| Clever Know-wotz | ability | unit_selected_to_move, unit_ended_normal_move | yes | reachable D+P | e2e: `z1-ork-reach clever_know_wotz`; run-all: `ork11e_ab_clever_know_wotz` |
| Crude Surgery | ability | battle_shock_step_start | yes | reachable D+P | e2e: `z3-cmc-ork ork_command_abilities`; run-all: `ork11e_ab_crude_surgery` |
| Ammo Runts | ability | unit_selected_to_shoot | yes | reachable D+P | e2e: `shooting.ts shoot_orks_abilities`; sweep: D brute_bosses R2 SHOOTING unit_selected_to_shoot; D blitz_brigade R2 SHOOTING unit_selected_to_shoot; run-all: `ork11e_ab_ammo_runts` |
| Rokkit Barrage | ability | unit_has_shot | yes | offered (engine scenario); clicks not proven | run-all: `ork11e_ab_rokkit_barrage` |
| Bomb Squigs | ability | unit_ended_normal_move | yes | reachable D only | sweep: D brute_bosses R3 MOVEMENT unit_ended_normal_move; D blitz_brigade R2 MOVEMENT unit_ended_normal_move; run-all: `ork11e_ab_bomb_squigs` |
| Pulsa Rokkit | ability | unit_selected_to_shoot | yes | reachable D+P | e2e: `shooting.ts shoot_orks_abilities`; run-all: `ork11e_ab_pulsa_rokkit` |
| Found 'Em! | ability | unit_selected_to_move, unit_ended_normal_move | yes | reachable D only | sweep: D brute_bosses R3 MOVEMENT unit_selected_to_move; D blitz_brigade R1 MOVEMENT unit_ended_normal_move; run-all: `ork11e_ab_found_em` |
| Taktikal Know-wotz | ability | **missing**: Godot DeploymentController split dialog; no web prompt | yes | reachable D+P | board `scripts/e2e.ts:3888-3933` (Z2): "Split Unit?" Split / Deploy as 10 on a new game; builder `e2e-orks-codex-game.mjs:222` (Z1): split offered and declined in a builder-made game |
| Bomb Squig | ability | unit_ended_normal_move | yes | reachable D only | sweep: D brute_bosses R3 MOVEMENT unit_ended_normal_move; run-all: `ork11e_ab_bomb_squig` |
| Rokkit Charge | ability | unit_selected_to_fight | yes | reachable D+P | e2e: `fight`; run-all: `ork11e_ab_rokkit_charge` |
| Aerial Manoover | ability | fight_phase_end | yes | reachable D+P | e2e: `fight`; sweep: D brute_bosses R1 FIGHT fight_phase_end; D blitz_brigade R1 FIGHT fight_phase_end; run-all: `ork11e_ab_aerial_manoover` |
| Burna Bomb | ability | fight_phase_end | yes | reachable D+P | e2e: `fight`; run-all: `ork11e_ab_burna_bomb` |
| Boom Bomb | ability | fight_phase_end | yes | reachable D+P | e2e: `fight`; run-all: `ork11e_ab_boom_bomb` |
| Drive-by Skorchin' | ability | unit_selected_to_move, unit_ended_normal_move | yes | reachable D+P | e2e: `z1-ork-reach drive_by_skorchin`; run-all: `ork11e_ab_drive_by_skorchin` |
| Madcap Artillery | ability | unit_has_shot | yes | offered (engine scenario); clicks not proven | run-all: `ork11e_ab_madcap_artillery` |
| Gut Hatch | ability | card + **assault-disembark placement: Y5 (DisembarkDialog prompt, in progress)** | yes | gap (placement) | decision reachable (card → DisembarkDialog → Place Nobz), **placement gap (Z2 board)**: the disembark formation is a fixed 5-wide row, no per-model placement / drag; next to the Morkanaut no click is legal (pinned in z1-ork-reach `gut_hatch`); e2e: `z1-ork-reach gut_hatch`; run-all: `ork11e_ab_gut_hatch` |
| Get Back in da Race! | ability | unit_selected_to_move, unit_ended_normal_move | yes | reachable D+P | e2e: `z1-ork-reach get_back_in_da_race`; run-all: `ork11e_ab_get_back_in_da_race` |
| Keep Huntin'! | ability | unit_selected_to_move, unit_ended_normal_move | yes | reachable D+P | e2e: `z1-ork-reach keep_huntin`; run-all: `ork11e_ab_keep_huntin` |
| Push Dat Bit Back In | ability | battle_shock_step_start | yes | reachable D+P | e2e: `z3-cmc-ork ork_command_abilities`; run-all: `ork11e_ab_push_dat_bit_back_in` |
| Shokk-boosta | ability | unit_selected_to_move | yes | offered (engine scenario); clicks not proven | run-all: `ork11e_ab_shokk_boosta` |
| Full Throttle | ability | battle_shock_step_start | yes | reachable D+P | e2e: `z3-cmc-ork ork_command_abilities`; run-all: `ork11e_ab_full_throttle` |
| Turbo Engine | ability | Full Throttle card variant | yes | offered (engine scenario); clicks not proven | run-all: `ork11e_ab_full_throttle` |
| Shokk Attack Engine | ability | battle_shock_step_start | yes | reachable D+P | e2e: `z3-cmc-ork ork_command_abilities`; run-all: `ork11e_ab_shokk_attack_engine` |
| Pulse Jet | ability | Full Throttle card variant | yes | offered (engine scenario); clicks not proven | run-all: `ork11e_ab_full_throttle` |
| That'll Learn Ya | ability | unit_battle_shocked | yes | reachable D+P | e2e: `z3-cmc-ork ork_command_abilities`; run-all: `ork11e_ab_thatll_learn_ya` |
| Bust 'Em | ability | unit_has_shot | yes | offered (engine scenario); clicks not proven | run-all: `ork11e_ab_bust_em` |
| Supreme Kunnin' | ability | card + Movement-phase reactive normal move (MovementController ork11e_source) — **board unverified** | yes | reachable D+P | e2e: `z1-ork-reach supreme_kunnin`; run-all: `ork11e_ab_supreme_kunnin` |
| Squig Barrage | ability | unit_has_shot | yes | offered (engine scenario); clicks not proven | run-all: `ork11e_ab_squig_barrage` |
| Da Jump | ability | movement_phase_start, movement_phase_end | yes | reachable D+P | e2e: `z1-ork-reach da_jump`; run-all: `ork11e_ab_da_jump` |
| Warpath | ability | unit_selected_to_fight | yes | reachable D+P | e2e: `fight`; run-all: `ork11e_ab_warpath` |
| Da Boss is Watchin' | enhancement | movement_phase_start, unit_selected_to_move | yes | reachable D+P | e2e: `z1-ork-reach da_boss_is_watchin`; run-all: `ork11e_enh_da_boss_is_watchin` |
| Dreadherder | enhancement | unit_selected_to_shoot | yes | reachable D+P | e2e: `z1-ork-reach dreadherder`; run-all: `ork11e_enh_ai_dreadherder`, `ork11e_enh_dreadherder` |
| Temperamental Shokka | enhancement | unit_selected_to_shoot | yes | offered (engine scenario); clicks not proven | run-all: `ork11e_enh_temperamental_shokka`, `ork11e_enh_ai_temperamental_shokka` |
| Enhanced Runt-maw | enhancement | unit_has_shot | yes | offered (engine scenario); clicks not proven | run-all: `ork11e_enh_enhanced_runt_maw` |
| Morgog's Finkin' Cap | enhancement | card + Movement-phase reactive normal move — **board unverified** | yes | reachable D+P | e2e: `z1-ork-reach morgogs_finkin_cap`; run-all: `ork11e_enh_ai_morgogs_finkin_cap`, `ork11e_enh_morgogs_finkin_cap` |
