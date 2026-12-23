# Orks / Custodes detachment stratagems vs the AI (session AI1, wave 8)

Question (coordinator, from R1's `.llm/orks-custodes-rule-coverage.md`: only 9 of 81 Orks + Custodes
detachment stratagems ever fire in the recorded AI games): for each never-fired stratagem, does
Godot's AI use it on a state where it is legal, and does the web AI answer the same?

## Method

- `40k/tools/parity/export_ai_stratagem_coverage_goldens.gd` over the 24 recorded Orks / Custodes bundles
  (`web/packages/engine/test/fixtures/replay*/`). At each point the deciding player's detachment is swapped
  to EVERY detachment of its codex (13 Orks, 13 Custodes), in two variants: as recorded, and 6 CP + every
  unit given the keywords the stratagems gate on. Godot's `AIDecisionMaker` is asked:
  - recorded mode: `decide_window_stratagem` at every 10th recorded AI window decision of each frequent
    window id and every rarer one (recorded ctx, offers recomputed by `get_all_window_offers` on the
    swapped state; the full list, then each offer alone) and `evaluate_proactive_faction_stratagems` at
    every Command / Movement / Fight phase entry for both players: 41,468 calls
    (`web/packages/ai/test/fixtures/godot-ai-stratagem-coverage.json.gz`);
  - synth mode: at every 4th Command / Movement / Charge / Fight phase entry, the windows the recorded games
    never opened with an offer, ctx built per unit as the phases build it (movement_phase_start,
    unit_selected_to_move fall_back, enemy_selected_to_fall_back, unit_ended_normal/advance_move,
    unit_selected_to_ingress, enemy_ended_move, charge_phase_start/end, unit_declares_charge,
    enemy_declares_charge, unit_ended_charge_move, unit_selected_to_fight, pile-in / consolidate,
    enemy_targets_unit_fight, enemy_has_fought, battle_shock_step_start, and the unit_destroyed /
    enemy_unit_has_attacked / unit_battle_shocked events with ctx only): 32,460 calls
    (`godot-ai-stratagem-coverage-synth.json.gz`);
  - phase-entry windows (`--windows=fight_phase_start,phase_start`, every 3rd record): Godot decides them while
    the phase is entered, before its phase event is recorded, so the rebuilt state is still in the previous
    phase; a `meta.phase` poke sets the window's phase (643 calls, `godot-ai-stratagem-coverage-phase-entry.json.gz`;
    without it SHIELD OF HONOUR was never offered);
  - plus the Shooting phase fixture `godot-ai-shooting-windows.json.gz` (18,317 calls, earlier).
- `web/packages/ai/test/stratagem-coverage-goldens.test.ts`: the TS AI answers every one of those calls as
  Godot did, and the TS engine offers the same ids (`getAllWindowOffers`) on every full-offer call.
- Table: `node web/packages/ai/scripts/stratagem-coverage-report.ts` (92,888 TS calls re-run).

Caveat: synthesized ctx is plausible, not recorded. The event windows name a unit that is not actually
destroyed / battle-shocked in the state, so e.g. VICTORY BEFORE DEATH and SELFLESS SERVICE are "used" on
such states. The parity claim (TS == Godot on the same call) holds regardless.

## Result

No port gap: on every call the web AI answers as Godot's AI does, and the engine offers the same ids.

- never offered on these states: 18
- Godot AI uses it; TS matches: 51
- Godot AI never uses it (offered, always declined); TS matches: 12
- TS calls re-run: 92888

### Still never offered (18): why, and what a state needs

| stratagem | window / timing | why not offered here |
|---|---|---|
| GILDED CHAMPION (Auric Champions) | proactive, any phase | Godot AI never uses it: its codex `ai_score` is 0 (`.llm/godot-defects-copied.md` AI1-7). Asked proactively here and in the shooting fixture; Godot holds, TS holds. |
| HONOURED INTERRED (Might of the Moritoi) | proactive, shooting/fight | Godot AI never uses it: max score 1.5 < the 2.0 threshold (AI1-8). Godot holds, TS holds. |
| UNLEASH THE LIONS (Lions) | its own action (USE_UNLEASH_THE_LIONS) | Not a window / proactive stratagem; fires 18 times in the recordings, covered by the replay parity tests. |
| PURGATION SWEEP (Null Maiden Vigil) | unit_selected_to_shoot | Needs a WITCHSEEKER SQUAD with a [TORRENT] weapon (none in these lists). Fires in R1's g79/g80; I checked them with the window oracle (78/78, 77/77) and parity-games (hash MATCH). |
| KEEP IT RUNNIN' (Blitz Brigade) | fight_phase_end | Needs an unengaged ORKS INFANTRY unit that was eligible to fight this phase. |
| FLYIN' HEADBUTT (Flyboyz) | unit_destroyed | Needs the ORKS unit actually destroyed. |
| INFESTED WAR ZONE (Runt Swarm) | enemy_unit_has_attacked | Needs a GRETCHIN unit actually destroyed. |
| BREAKIN' HEADS (War Horde) | unit_battle_shocked | Needs the unit actually battle-shocked. |
| UNBRIDLED CARNAGE, 'ERE WE GO (Green Tide) | unit_selected_to_fight / to_move | Need the BOYZ keyword (not in the keyword poke). |
| MOB MENTALITY (Green Tide) | battle_shock_step_start | Needs an ORKS INFANTRY unit of 13+ models. |
| WHILE THEIR BACKS ARE TURNED (Taktikal Brigade) | movement_phase_end | Needs a BOYZ/KOMMANDOS/STORMBOYZ unit engaged at the start of the phase. |
| MOW 'EM DOWN (War Horde) | unit_selected_to_fight | Needs an ORKS VEHICLE (VEHICLE is not in the keyword poke). |
| DELICIOUS EATING SQUIGS (Kult of Speed) | proactive movement | Needs RUKKATRUKK SQUIGBUGGIES with ORKS INFANTRY within 3". |
| RAPID REACTIONS (Aquilan Shield), NO ESCAPE (Shadowkeepers) | enemy_ended_move | Need engagement with / proximity to the moved enemy (the synthesized ctx has none). |
| IMPENETRABLE BASTION (Emperor's Chosen) | movement_phase_end | Asked at every 10th recorded movement_phase_end; offer conditions never met there. |
| INDOMITABLE GUARDIANS (Shadowkeepers) | enemy_has_fought | Needs a unit within range of an objective and engaged. |

These need hand-built states (a keyword / model-count poke, a destroyed or battle-shocked unit, a
positioned engagement); listed for a follow-up.

## Table

| faction | detachment | stratagem | id | IMPL | Godot offered (alone) | Godot used (alone / proactive) | TS == Godot | verdict |
|---|---|---|---|---|---|---|---|---|
| Orks | Blitz Brigade | KEEP IT RUNNIN' | `faction_ork_blitz_brigade_keep_it_runnin` | yes | 0 (0) | 0 (0 / 0) | - | never offered on these states |
| Orks | Blitz Brigade | READIED BRAWLERS | `faction_ork_blitz_brigade_readied_brawlers` | yes | 46 (46) | 4 (4 / 0) | yes | Godot AI uses it; TS matches |
| Orks | Blitz Brigade | IMPENDING KRUNCH | `faction_ork_blitz_brigade_impending_krunch` | yes | 7 (7) | 6 (6 / 0) | yes | Godot AI uses it; TS matches |
| Orks | Bully Boyz | TOO ARROGANT TO DIE | `faction_ork_bully_boyz_too_arrogant_to_die` | yes | 1308 (1308) | 273 (273 / 0) | yes | Godot AI uses it; TS matches |
| Orks | Bully Boyz | ARMED TO DA TEEF | `faction_ork_bully_boyz_armed_to_da_teef` | yes | 918 (916) | 118 (118 / 0) | yes | Godot AI uses it; TS matches |
| Orks | Bully Boyz | HULKING BRUTES | `faction_ork_bully_boyz_hulking_brutes` | yes | 819 (741) | 94 (94 / 0) | yes | Godot AI uses it; TS matches |
| Orks | Da Big Hunt | WHERE D'YA FINK YOU'RE GOING? | `faction_ork_da_big_hunt_where_dya_fink_youre_going?` | yes | 22 (22) | 10 (10 / 0) | yes | Godot AI uses it; TS matches |
| Orks | Da Big Hunt | GOADED INTO ACTION | `faction_ork_da_big_hunt_goaded_into_action` | yes | 196 (196) | 37 (37 / 0) | yes | Godot AI uses it; TS matches |
| Orks | Da Big Hunt | INSTINCTIVE HUNTERS | `faction_ork_da_big_hunt_instinctive_hunters` | yes | 4 (2) | 4 (2 / 0) | yes | Godot AI uses it; TS matches |
| Orks | Dread Mob | CRAZED RAMPAGE | `faction_ork_dread_mob_crazed_rampage` | yes | 1215 (1215) | 249 (249 / 0) | yes | Godot AI uses it; TS matches |
| Orks | Dread Mob | DREAD POWER | `faction_ork_dread_mob_dread_power` | yes | 0 (0) | 88 (0 / 88) | yes | Godot AI uses it; TS matches |
| Orks | Dread Mob | STOMPING JUGGERNAUT | `faction_ork_dread_mob_stomping_juggernaut` | yes | 647 (647) | 0 (0 / 0) | yes | Godot AI never uses it (offered, always declined); TS matches |
| Orks | Flyboyz | FLYIN' HEADBUTT | `faction_ork_flyboyz_flyin_headbutt` | yes | 0 (0) | 0 (0 / 0) | - | never offered on these states |
| Orks | Flyboyz | LONG, UNCONTROLLED BURSTS | `faction_ork_flyboyz_long_uncontrolled_bursts` | yes | 257 (257) | 18 (18 / 0) | yes | Godot AI uses it; TS matches |
| Orks | Flyboyz | WHIRLIGIG EVASION | `faction_ork_flyboyz_whirligig_evasion` | yes | 50 (50) | 1 (1 / 0) | yes | Godot AI uses it; TS matches |
| Orks | Green Tide | UNBRIDLED CARNAGE | `faction_ork_green_tide_unbridled_carnage` | yes | 0 (0) | 0 (0 / 0) | - | never offered on these states |
| Orks | Green Tide | MOB MENTALITY | `faction_ork_green_tide_mob_mentality` | yes | 0 (0) | 0 (0 / 0) | - | never offered on these states |
| Orks | Green Tide | 'ERE WE GO | `faction_ork_green_tide_ere_we_go` | yes | 0 (0) | 0 (0 / 0) | - | never offered on these states |
| Orks | Kult of Speed | DELICIOUS EATING SQUIGS | `faction_ork_kult_of_speed_delicious_eating_squigs` | yes | 0 (0) | 0 (0 / 0) | - | never offered on these states |
| Orks | Kult of Speed | DAKKASTORM | `faction_ork_kult_of_speed_dakkastorm` | yes | 375 (375) | 100 (100 / 0) | yes | Godot AI uses it; TS matches |
| Orks | Kult of Speed | SPEEDIEST FREEKS | `faction_ork_kult_of_speed_speediest_freeks` | yes | 1197 (1041) | 634 (634 / 0) | yes | Godot AI uses it; TS matches |
| Orks | Madcap Meks | VINDICTIVE ARTILLERISTS | `faction_ork_madcap_meks_vindictive_artillerists` | yes | 256 (256) | 86 (86 / 0) | yes | Godot AI uses it; TS matches |
| Orks | Runt Swarm | INFESTED WAR ZONE | `faction_ork_runt_swarm_infested_war_zone` | yes | 0 (0) | 0 (0 / 0) | - | never offered on these states |
| Orks | Runt Swarm | SCARPER! | `faction_ork_runt_swarm_scarper` | yes | 62 (62) | 2 (2 / 0) | yes | Godot AI uses it; TS matches |
| Orks | Runt Swarm | GROT SHIELDS | `faction_ork_runt_swarm_grot_shields` | yes | 156 (156) | 156 (156 / 0) | yes | Godot AI uses it; TS matches |
| Orks | Shoota Boyz | KUSTOM DAKKA | `faction_ork_shoota_boyz_kustom_dakka` | yes | 404 (202) | 0 (0 / 0) | yes | Godot AI never uses it (offered, always declined); TS matches |
| Orks | Shoota Boyz | GLOWIN' DAKKA | `faction_ork_shoota_boyz_glowin_dakka` | yes | 404 (202) | 0 (0 / 0) | yes | Godot AI never uses it (offered, always declined); TS matches |
| Orks | Shoota Boyz | NEVER ENOUGH DAKKA | `faction_ork_shoota_boyz_never_enough_dakka` | yes | 404 (202) | 8 (4 / 0) | yes | Godot AI uses it; TS matches |
| Orks | Taktikal Brigade | DUBIOUS RESTRAINT | `faction_ork_taktikal_brigade_dubious_restraint` | yes | 24 (24) | 0 (0 / 0) | yes | Godot AI never uses it (offered, always declined); TS matches |
| Orks | Taktikal Brigade | MIND MOSTLY ON THE MISSION | `faction_ork_taktikal_brigade_mind_mostly_on_the_mission` | yes | 134 (134) | 0 (0 / 0) | yes | Godot AI never uses it (offered, always declined); TS matches |
| Orks | Taktikal Brigade | WHILE THEIR BACKS ARE TURNED | `faction_ork_taktikal_brigade_while_their_backs_are_turned` | yes | 0 (0) | 0 (0 / 0) | - | never offered on these states |
| Orks | War Horde | BREAKIN' HEADS | `faction_ork_war_horde_breakin_heads` | yes | 0 (0) | 0 (0 / 0) | - | never offered on these states |
| Orks | War Horde | HIT 'EM HARDER | `faction_ork_war_horde_hit_em_harder` | yes | 1201 (1197) | 39 (39 / 0) | yes | Godot AI uses it; TS matches |
| Orks | War Horde | ORKS IS NEVER BEATEN | `faction_ork_war_horde_orks_is_never_beaten` | yes | 2207 (2207) | 480 (480 / 0) | yes | Godot AI uses it; TS matches |
| Orks | War Horde | MOW 'EM DOWN | `faction_ork_war_horde_mow_em_down` | yes | 0 (0) | 0 (0 / 0) | - | never offered on these states |
| Orks | War Horde | FUNGUS-FUEL INJECTION | `faction_ork_war_horde_fungus_fuel_injection` | yes | 463 (463) | 0 (0 / 0) | yes | Godot AI never uses it (offered, always declined); TS matches |
| Orks | War Horde | CLOSE-RANGE DAKKA | `faction_ork_war_horde_close_range_dakka` | yes | 498 (498) | 40 (40 / 0) | yes | Godot AI uses it; TS matches |
| Orks | Wreckas | DRIVE-BY BUSTIN' | `faction_ork_wreckas_drive_by_bustin` | yes | 13 (13) | 10 (10 / 0) | yes | Godot AI uses it; TS matches |
| Orks | Wreckas | GRAB IT | `faction_ork_wreckas_grab_it` | yes | 194 (194) | 28 (28 / 0) | yes | Godot AI uses it; TS matches |
| Orks | Wreckas | GUN-CRAZY SHOW-OFFS | `faction_ork_wreckas_gun_crazy_show_offs` | yes | 27 (27) | 27 (27 / 0) | yes | Godot AI uses it; TS matches |
| Adeptus Custodes | Aquilan Shield | RAPID REACTIONS | `faction_ac_aquilan_shield_rapid_reactions` | yes | 0 (0) | 0 (0 / 0) | - | never offered on these states |
| Adeptus Custodes | Aquilan Shield | MANOEUVRE AND FIRE | `faction_ac_aquilan_shield_manoeuvre_and_fire` | yes | 772 (772) | 772 (772 / 0) | yes | Godot AI uses it; TS matches |
| Adeptus Custodes | Aquilan Shield | TIP OF THE TALON | `faction_ac_aquilan_shield_tip_of_the_talon` | yes | 846 (823) | 172 (167 / 0) | yes | Godot AI uses it; TS matches |
| Adeptus Custodes | Auric Champions | DUTY UNTO DEATH | `faction_ac_auric_champions_duty_unto_death` | yes | 2762 (2762) | 1972 (1972 / 0) | yes | Godot AI uses it; TS matches |
| Adeptus Custodes | Auric Champions | GILDED CHAMPION | `faction_ac_auric_champions_gilded_champion` | yes | 0 (0) | 0 (0 / 0) | - | never offered on these states |
| Adeptus Custodes | Dread Host | GOLDEN LIGHT OF THE MOIRAIDES | `faction_ac_dread_host_golden_light_of_the_moiraides` | yes | 737 (737) | 340 (340 / 0) | yes | Godot AI uses it; TS matches |
| Adeptus Custodes | Dread Host | PRETERNATURAL RAPIDITY | `faction_ac_dread_host_preternatural_rapidity` | yes | 770 (770) | 262 (262 / 0) | yes | Godot AI uses it; TS matches |
| Adeptus Custodes | Dread Host | LIGHTNING WRATH | `faction_ac_dread_host_lightning_wrath` | yes | 1365 (1365) | 0 (0 / 0) | yes | Godot AI never uses it (offered, always declined); TS matches |
| Adeptus Custodes | Emissaries Imperatus | BEARERS OF HIS LIGHT | `faction_ac_emissaries_imperatus_bearers_of_his_light` | yes | 2898 (1449) | 3 (2 / 0) | yes | Godot AI uses it; TS matches |
| Adeptus Custodes | Emissaries Imperatus | SLAYERS OF NIGHTMARES | `faction_ac_emissaries_imperatus_slayers_of_nightmares` | yes | 2898 (1449) | 98 (49 / 0) | yes | Godot AI uses it; TS matches |
| Adeptus Custodes | Emissaries Imperatus | SELFLESS SERVICE | `faction_ac_emissaries_imperatus_selfless_service` | yes | 17 (17) | 17 (17 / 0) | yes | Godot AI uses it; TS matches |
| Adeptus Custodes | Emperor’s Chosen | IMPENETRABLE BASTION | `faction_ac_emperor’s_chosen_impenetrable_bastion` | yes | 0 (0) | 0 (0 / 0) | - | never offered on these states |
| Adeptus Custodes | Emperor’s Chosen | IN AURAMITE CLAD | `faction_ac_emperor’s_chosen_in_auramite_clad` | yes | 3312 (3312) | 2321 (2321 / 0) | yes | Godot AI uses it; TS matches |
| Adeptus Custodes | Emperor’s Chosen | SUPERHUMAN FOCUS | `faction_ac_emperor’s_chosen_superhuman_focus` | yes | 60 (60) | 8 (8 / 0) | yes | Godot AI uses it; TS matches |
| Adeptus Custodes | Grav-Assault Force | ADVANCED STABILISERS | `faction_ac_grav_assault_force_advanced_stabilisers` | yes | 888 (444) | 150 (75 / 0) | yes | Godot AI uses it; TS matches |
| Adeptus Custodes | Grav-Assault Force | VICTORY BEFORE DEATH | `faction_ac_grav_assault_force_victory_before_death` | yes | 461 (461) | 461 (461 / 0) | yes | Godot AI uses it; TS matches |
| Adeptus Custodes | Grav-Assault Force | INEVITABLE ANNIHILATION | `faction_ac_grav_assault_force_inevitable_annihilation` | yes | 888 (444) | 263 (141 / 0) | yes | Godot AI uses it; TS matches |
| Adeptus Custodes | Guardians of the Throne | SUPERHUMAN FOCUS | `faction_ac_guardians_of_the_throne_superhuman_focus` | yes | 60 (60) | 8 (8 / 0) | yes | Godot AI uses it; TS matches |
| Adeptus Custodes | Guardians of the Throne | SHIELD OF HONOUR | `faction_ac_guardians_of_the_throne_shield_of_honour` | yes | 201 (201) | 85 (85 / 0) | yes | Godot AI uses it; TS matches |
| Adeptus Custodes | Guardians of the Throne | UNLIMITED ENDURANCE | `faction_ac_guardians_of_the_throne_unlimited_endurance` | yes | 770 (770) | 262 (262 / 0) | yes | Godot AI uses it; TS matches |
| Adeptus Custodes | Guardians of the Throne | SWIFT AS THE EAGLE | `faction_ac_guardians_of_the_throne_swift_as_the_eagle` | yes | 30 (30) | 0 (0 / 0) | yes | Godot AI never uses it (offered, always declined); TS matches |
| Adeptus Custodes | Guardians of the Throne | IN AURAMITE CLAD | `faction_ac_guardians_of_the_throne_in_auramite_clad` | yes | 3312 (3312) | 2321 (2321 / 0) | yes | Godot AI uses it; TS matches |
| Adeptus Custodes | Guardians of the Throne | PRIME TARGET | `faction_ac_guardians_of_the_throne_prime_target` | yes | 844 (821) | 703 (681 / 0) | yes | Godot AI uses it; TS matches |
| Adeptus Custodes | Honoured Companions | AVENGE THE FALLEN | `faction_ac_honoured_companions_avenge_the_fallen` | yes | 135 (135) | 44 (44 / 0) | yes | Godot AI uses it; TS matches |
| Adeptus Custodes | Honoured Companions | EMPEROR'S DOMAIN | `faction_ac_honoured_companions_emperors_domain` | yes | 725 (725) | 0 (0 / 0) | yes | Godot AI never uses it (offered, always declined); TS matches |
| Adeptus Custodes | Honoured Companions | SWIFT AS THE EAGLE | `faction_ac_honoured_companions_swift_as_the_eagle` | yes | 30 (30) | 0 (0 / 0) | yes | Godot AI never uses it (offered, always declined); TS matches |
| Adeptus Custodes | Lions of the Emperor | FURY OF THE EMPEROR | `faction_ac_lions_of_the_emperor_fury_of_the_emperor` | yes | 109 (109) | 109 (109 / 0) | yes | Godot AI uses it; TS matches |
| Adeptus Custodes | Lions of the Emperor | UNLEASH THE LIONS | `faction_ac_lions_of_the_emperor_unleash_the_lions` | yes | 0 (0) | 0 (0 / 0) | - | never offered on these states |
| Adeptus Custodes | Lions of the Emperor | VIGIL UNENDING | `faction_ac_lions_of_the_emperor_vigil_unending` | yes | 2675 (2675) | 116 (116 / 0) | yes | Godot AI uses it; TS matches |
| Adeptus Custodes | Might of the Moritoi | UNSTOPPABLE MOMENTUM | `faction_ac_might_of_the_moritoi_unstoppable_momentum` | yes | 958 (958) | 0 (0 / 0) | yes | Godot AI never uses it (offered, always declined); TS matches |
| Adeptus Custodes | Might of the Moritoi | HONOURED INTERRED | `faction_ac_might_of_the_moritoi_honoured_interred` | yes | 0 (0) | 0 (0 / 0) | - | never offered on these states |
| Adeptus Custodes | Might of the Moritoi | UNCEASING ONSLAUGHT | `faction_ac_might_of_the_moritoi_unceasing_onslaught` | yes | 425 (425) | 149 (149 / 0) | yes | Godot AI uses it; TS matches |
| Adeptus Custodes | Null Maiden Vigil | PSY-CHAFF VOLLEY | `faction_ac_null_maiden_vigil_psy_chaff_volley` | yes | 378 (374) | 374 (374 / 0) | yes | Godot AI uses it; TS matches |
| Adeptus Custodes | Null Maiden Vigil | PURGATION SWEEP | `faction_ac_null_maiden_vigil_purgation_sweep` | yes | 0 (0) | 0 (0 / 0) | - | never offered on these states |
| Adeptus Custodes | Null Maiden Vigil | ANATHEMA BLADEMASTERY | `faction_ac_null_maiden_vigil_anathema_blademastery` | yes | 845 (845) | 140 (140 / 0) | yes | Godot AI uses it; TS matches |
| Adeptus Custodes | Shadowkeepers | INDOMITABLE GUARDIANS | `faction_ac_shadowkeepers_indomitable_guardians` | yes | 0 (0) | 0 (0 / 0) | - | never offered on these states |
| Adeptus Custodes | Shadowkeepers | NO ESCAPE | `faction_ac_shadowkeepers_no_escape` | yes | 0 (0) | 0 (0 / 0) | - | never offered on these states |
| Adeptus Custodes | Shadowkeepers | GRIM RESPONSIBILITY | `faction_ac_shadowkeepers_grim_responsibility` | yes | 1419 (1419) | 45 (45 / 0) | yes | Godot AI uses it; TS matches |
| Adeptus Custodes | Solar Watch | AT SPEAR'S LENGTH | `faction_ac_solar_watch_at_spears_length` | yes | 1544 (772) | 1544 (772 / 0) | yes | Godot AI uses it; TS matches |
| Adeptus Custodes | Solar Watch | GRAVIMETRIC GRENADE | `faction_ac_solar_watch_gravimetric_grenade` | yes | 52 (52) | 52 (52 / 0) | yes | Godot AI uses it; TS matches |
| Adeptus Custodes | Solar Watch | INEXORABLE | `faction_ac_solar_watch_inexorable` | yes | 1698 (926) | 0 (0 / 0) | yes | Godot AI never uses it (offered, always declined); TS matches |
