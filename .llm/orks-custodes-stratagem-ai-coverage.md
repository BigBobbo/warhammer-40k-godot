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
  - R1's rule-coverage games (`replay-coverage/`, d938d2f58: every never-played detachment played), with a
    third variant "kw2" (also BOYZ, KOMMANDOS, STORMBOYZ, VEHICLE, RUKKATRUKK SQUIGBUGGIES, INFANTRY, MOUNTED,
    ORKS): recorded windows + proactive (50,822 calls, `godot-ai-stratagem-coverage-r1.json.gz`) and
    synthesized windows (44,431 calls, `godot-ai-stratagem-coverage-r1-synth.json.gz`);
  - `--mode=events` over all 38 bundles for the four detachments with event-window stratagems (Flyboyz,
    Runt Swarm, War Horde, Grav-Assault Force): at every 4th Fight entry, per own unit U, the state with U
    destroyed (every model alive = false) and another unit (an Attached unit's head where there is one)
    battle-shocked, then unit_destroyed / enemy_unit_has_attacked / unit_battle_shocked (3,772 calls,
    `godot-ai-stratagem-coverage-events.json.gz`);
  - `--mode=cases`: hand-built states on the fixture saves session Z3's rule-effect goldens use (Z3's placements /
    flags, data-only; the prepared state is recorded so TS asks the same state): MOB MENTALITY (Z3's
    `ork11e_z3_mob_mentality`), KEEP IT RUNNIN', MOW 'EM DOWN (`ork11e_orks_active`), WHILE THEIR BACKS ARE TURNED
    (`ork11e_orks_reactive`), NO ESCAPE (`cus11e_c5_reactive`): 23 calls, `godot-ai-stratagem-coverage-cases.json.gz`;
  - plus the Shooting phase fixture `godot-ai-shooting-windows.json.gz` (18,317 calls, earlier).
- `web/packages/ai/test/stratagem-coverage-goldens.test.ts`: the TS AI answers every one of those calls as
  Godot did, and the TS engine offers the same ids (`getAllWindowOffers`) on every full-offer call.
- Table: `node web/packages/ai/scripts/stratagem-coverage-report.ts` (191,936 TS calls re-run).

Caveat: synthesized ctx is plausible, not recorded. The event windows name a unit that is not actually
destroyed / battle-shocked in the state, so e.g. VICTORY BEFORE DEATH and SELFLESS SERVICE are "used" on
such states. The parity claim (TS == Godot on the same call) holds regardless.

## Result

No port gap: on every call (191,936) the web AI answers as Godot's AI does, and the engine offers the same ids.

- Godot AI never uses it (offered, always declined); TS matches: 11
- Godot AI uses it; TS matches: 67 (66 here + INDOMITABLE GUARDIANS in a live Fight phase, below)
- never offered on these states: 3 (+ INDOMITABLE GUARDIANS, offered only in a live Fight phase: see below)
- TS calls re-run: 191936

### INDOMITABLE GUARDIANS: live Fight phase only

It is offered only inside a running Fight phase ("eligible to fight" comes from the live FightPhase sequencer:
Godot `_eligible_to_fight`, the engine's injected `group_eligible_to_fight`), so the static goldens above never
offer it (both sides agree). Session Y6's live G-FIGHT-CUS oracle (claude/w40k-y6-fight 4bafb218,
`godot-fight-custodes-goldens.json.gz`, cases `indomitable_guardians` / `_declined`) records at P1's pending
`enemy_has_fought` window the phase's offers + ctx, Godot's AI answer and GS.state; Y6's engine test proves the
engine reaches the same window (offers + ctx). `web/packages/ai/test/indomitable-guardians-window.test.ts`: the TS
AI uses it on Custodian Guard A exactly as Godot's AI does (score 2.5 >= 2.0).

### Offered, never used by Godot's AI (11)

- Declined on every state seen (thousands of offers; codex `ai_score` 0 or below the threshold there): STOMPING
  JUGGERNAUT, GLOWIN' DAKKA, MIND MOSTLY ON THE MISSION (both score 0: "the AI movement planner does not path through
  dense terrain, and it never starts actions"), LIGHTNING WRATH, SWIFT AS THE EAGLE (Guardians, Honoured Companions),
  EMPEROR'S DOMAIN, UNSTOPPABLE MOMENTUM, INEXORABLE.
- Offered only on the one hand-built state, declined there; their scores are situational, so Godot's AI may use them
  elsewhere: MOW 'EM DOWN (melee offence score), KEEP IT RUNNIN' (repositioning utility score).

### Never offered on these states (3): why

| stratagem | why |
|---|---|
| GILDED CHAMPION (Auric Champions) | Proactive; no state can make Godot's AI use it: its codex `ai_score` is the constant 0 (AI1-7). Pinned at the named heuristic's best case (case `gilded_champion_max`: score 0 on every unit, Godot holds, TS == Godot). |
| HONOURED INTERRED (Might of the Moritoi) | Proactive; no state can make Godot's AI use it: the score is 1.5 or 0, the threshold 2.0 / 3.0 (AI1-8). Pinned at the maximum (case `honoured_interred_max`: 1.5 on eight units, Godot holds, TS == Godot on the decision and every unit's score). |
| UNLEASH THE LIONS (Lions) | Its own action (USE_UNLEASH_THE_LIONS), not a window / proactive stratagem; it fires in the recordings and the replay parity tests cover it. |

Caveat: synthesized ctx is plausible, not recorded (the ctx-only event windows name a unit that is still
alive; the events fixture has a really destroyed / shocked one; the cases are hand-built). The parity claim
holds regardless.

## Table

| faction | detachment | stratagem | id | IMPL | Godot offered (alone) | Godot used (alone / proactive) | TS == Godot | verdict |
|---|---|---|---|---|---|---|---|---|
| Orks | Blitz Brigade | KEEP IT RUNNIN' | `faction_ork_blitz_brigade_keep_it_runnin` | yes | 1 (1) | 0 (0 / 0) | yes | Godot AI never uses it (offered, always declined); TS matches |
| Orks | Blitz Brigade | READIED BRAWLERS | `faction_ork_blitz_brigade_readied_brawlers` | yes | 46 (46) | 4 (4 / 0) | yes | Godot AI uses it; TS matches |
| Orks | Blitz Brigade | IMPENDING KRUNCH | `faction_ork_blitz_brigade_impending_krunch` | yes | 19 (19) | 6 (6 / 0) | yes | Godot AI uses it; TS matches |
| Orks | Bully Boyz | TOO ARROGANT TO DIE | `faction_ork_bully_boyz_too_arrogant_to_die` | yes | 3940 (3940) | 1537 (1537 / 0) | yes | Godot AI uses it; TS matches |
| Orks | Bully Boyz | ARMED TO DA TEEF | `faction_ork_bully_boyz_armed_to_da_teef` | yes | 2284 (2261) | 186 (184 / 0) | yes | Godot AI uses it; TS matches |
| Orks | Bully Boyz | HULKING BRUTES | `faction_ork_bully_boyz_hulking_brutes` | yes | 819 (741) | 94 (94 / 0) | yes | Godot AI uses it; TS matches |
| Orks | Da Big Hunt | WHERE D'YA FINK YOU'RE GOING? | `faction_ork_da_big_hunt_where_dya_fink_youre_going?` | yes | 34 (34) | 17 (17 / 0) | yes | Godot AI uses it; TS matches |
| Orks | Da Big Hunt | GOADED INTO ACTION | `faction_ork_da_big_hunt_goaded_into_action` | yes | 200 (200) | 39 (39 / 0) | yes | Godot AI uses it; TS matches |
| Orks | Da Big Hunt | INSTINCTIVE HUNTERS | `faction_ork_da_big_hunt_instinctive_hunters` | yes | 64 (32) | 18 (9 / 0) | yes | Godot AI uses it; TS matches |
| Orks | Dread Mob | CRAZED RAMPAGE | `faction_ork_dread_mob_crazed_rampage` | yes | 3858 (3858) | 1607 (1607 / 0) | yes | Godot AI uses it; TS matches |
| Orks | Dread Mob | DREAD POWER | `faction_ork_dread_mob_dread_power` | yes | 0 (0) | 234 (0 / 234) | yes | Godot AI uses it; TS matches |
| Orks | Dread Mob | STOMPING JUGGERNAUT | `faction_ork_dread_mob_stomping_juggernaut` | yes | 2466 (2396) | 0 (0 / 0) | yes | Godot AI never uses it (offered, always declined); TS matches |
| Orks | Flyboyz | FLYIN' HEADBUTT | `faction_ork_flyboyz_flyin_headbutt` | yes | 1319 (1319) | 465 (465 / 0) | yes | Godot AI uses it; TS matches |
| Orks | Flyboyz | LONG, UNCONTROLLED BURSTS | `faction_ork_flyboyz_long_uncontrolled_bursts` | yes | 284 (278) | 26 (24 / 0) | yes | Godot AI uses it; TS matches |
| Orks | Flyboyz | WHIRLIGIG EVASION | `faction_ork_flyboyz_whirligig_evasion` | yes | 103 (103) | 3 (3 / 0) | yes | Godot AI uses it; TS matches |
| Orks | Green Tide | UNBRIDLED CARNAGE | `faction_ork_green_tide_unbridled_carnage` | yes | 34 (27) | 23 (23 / 0) | yes | Godot AI uses it; TS matches |
| Orks | Green Tide | MOB MENTALITY | `faction_ork_green_tide_mob_mentality` | yes | 1 (1) | 1 (1 / 0) | yes | Godot AI uses it; TS matches |
| Orks | Green Tide | 'ERE WE GO | `faction_ork_green_tide_ere_we_go` | yes | 7 (7) | 7 (7 / 0) | yes | Godot AI uses it; TS matches |
| Orks | Kult of Speed | DELICIOUS EATING SQUIGS | `faction_ork_kult_of_speed_delicious_eating_squigs` | yes | 0 (0) | 65 (0 / 65) | yes | Godot AI uses it; TS matches |
| Orks | Kult of Speed | DAKKASTORM | `faction_ork_kult_of_speed_dakkastorm` | yes | 402 (396) | 114 (112 / 0) | yes | Godot AI uses it; TS matches |
| Orks | Kult of Speed | SPEEDIEST FREEKS | `faction_ork_kult_of_speed_speediest_freeks` | yes | 1197 (1041) | 634 (634 / 0) | yes | Godot AI uses it; TS matches |
| Orks | Madcap Meks | VINDICTIVE ARTILLERISTS | `faction_ork_madcap_meks_vindictive_artillerists` | yes | 280 (274) | 106 (102 / 0) | yes | Godot AI uses it; TS matches |
| Orks | Runt Swarm | INFESTED WAR ZONE | `faction_ork_runt_swarm_infested_war_zone` | yes | 1594 (1594) | 1557 (1557 / 0) | yes | Godot AI uses it; TS matches |
| Orks | Runt Swarm | SCARPER! | `faction_ork_runt_swarm_scarper` | yes | 117 (117) | 2 (2 / 0) | yes | Godot AI uses it; TS matches |
| Orks | Runt Swarm | GROT SHIELDS | `faction_ork_runt_swarm_grot_shields` | yes | 156 (156) | 156 (156 / 0) | yes | Godot AI uses it; TS matches |
| Orks | Shoota Boyz | KUSTOM DAKKA | `faction_ork_shoota_boyz_kustom_dakka` | yes | 442 (221) | 2 (2 / 0) | yes | Godot AI uses it; TS matches |
| Orks | Shoota Boyz | GLOWIN' DAKKA | `faction_ork_shoota_boyz_glowin_dakka` | yes | 442 (221) | 0 (0 / 0) | yes | Godot AI never uses it (offered, always declined); TS matches |
| Orks | Shoota Boyz | NEVER ENOUGH DAKKA | `faction_ork_shoota_boyz_never_enough_dakka` | yes | 436 (218) | 27 (15 / 0) | yes | Godot AI uses it; TS matches |
| Orks | Taktikal Brigade | DUBIOUS RESTRAINT | `faction_ork_taktikal_brigade_dubious_restraint` | yes | 77 (77) | 3 (3 / 0) | yes | Godot AI uses it; TS matches |
| Orks | Taktikal Brigade | MIND MOSTLY ON THE MISSION | `faction_ork_taktikal_brigade_mind_mostly_on_the_mission` | yes | 684 (649) | 0 (0 / 0) | yes | Godot AI never uses it (offered, always declined); TS matches |
| Orks | Taktikal Brigade | WHILE THEIR BACKS ARE TURNED | `faction_ork_taktikal_brigade_while_their_backs_are_turned` | yes | 2 (1) | 1 (1 / 0) | yes | Godot AI uses it; TS matches |
| Orks | War Horde | BREAKIN' HEADS | `faction_ork_war_horde_breakin_heads` | yes | 105 (105) | 93 (93 / 0) | yes | Godot AI uses it; TS matches |
| Orks | War Horde | HIT 'EM HARDER | `faction_ork_war_horde_hit_em_harder` | yes | 3063 (3038) | 107 (107 / 0) | yes | Godot AI uses it; TS matches |
| Orks | War Horde | ORKS IS NEVER BEATEN | `faction_ork_war_horde_orks_is_never_beaten` | yes | 5859 (5859) | 2214 (2214 / 0) | yes | Godot AI uses it; TS matches |
| Orks | War Horde | MOW 'EM DOWN | `faction_ork_war_horde_mow_em_down` | yes | 2 (1) | 0 (0 / 0) | yes | Godot AI never uses it (offered, always declined); TS matches |
| Orks | War Horde | FUNGUS-FUEL INJECTION | `faction_ork_war_horde_fungus_fuel_injection` | yes | 1548 (1478) | 14 (14 / 0) | yes | Godot AI uses it; TS matches |
| Orks | War Horde | CLOSE-RANGE DAKKA | `faction_ork_war_horde_close_range_dakka` | yes | 534 (525) | 40 (40 / 0) | yes | Godot AI uses it; TS matches |
| Orks | Wreckas | DRIVE-BY BUSTIN' | `faction_ork_wreckas_drive_by_bustin` | yes | 13 (13) | 10 (10 / 0) | yes | Godot AI uses it; TS matches |
| Orks | Wreckas | GRAB IT | `faction_ork_wreckas_grab_it` | yes | 215 (214) | 31 (31 / 0) | yes | Godot AI uses it; TS matches |
| Orks | Wreckas | GUN-CRAZY SHOW-OFFS | `faction_ork_wreckas_gun_crazy_show_offs` | yes | 29 (29) | 29 (29 / 0) | yes | Godot AI uses it; TS matches |
| Adeptus Custodes | Aquilan Shield | RAPID REACTIONS | `faction_ac_aquilan_shield_rapid_reactions` | yes | 9 (9) | 9 (9 / 0) | yes | Godot AI uses it; TS matches |
| Adeptus Custodes | Aquilan Shield | MANOEUVRE AND FIRE | `faction_ac_aquilan_shield_manoeuvre_and_fire` | yes | 1361 (1361) | 1361 (1361 / 0) | yes | Godot AI uses it; TS matches |
| Adeptus Custodes | Aquilan Shield | TIP OF THE TALON | `faction_ac_aquilan_shield_tip_of_the_talon` | yes | 986 (954) | 211 (201 / 0) | yes | Godot AI uses it; TS matches |
| Adeptus Custodes | Auric Champions | DUTY UNTO DEATH | `faction_ac_auric_champions_duty_unto_death` | yes | 5915 (5915) | 4510 (4510 / 0) | yes | Godot AI uses it; TS matches |
| Adeptus Custodes | Auric Champions | GILDED CHAMPION | `faction_ac_auric_champions_gilded_champion` | yes | 0 (0) | 0 (0 / 0) | - | never offered on these states |
| Adeptus Custodes | Dread Host | GOLDEN LIGHT OF THE MOIRAIDES | `faction_ac_dread_host_golden_light_of_the_moiraides` | yes | 1310 (1310) | 600 (600 / 0) | yes | Godot AI uses it; TS matches |
| Adeptus Custodes | Dread Host | PRETERNATURAL RAPIDITY | `faction_ac_dread_host_preternatural_rapidity` | yes | 1368 (1368) | 419 (419 / 0) | yes | Godot AI uses it; TS matches |
| Adeptus Custodes | Dread Host | LIGHTNING WRATH | `faction_ac_dread_host_lightning_wrath` | yes | 2988 (2988) | 0 (0 / 0) | yes | Godot AI never uses it (offered, always declined); TS matches |
| Adeptus Custodes | Emissaries Imperatus | BEARERS OF HIS LIGHT | `faction_ac_emissaries_imperatus_bearers_of_his_light` | yes | 6434 (3217) | 3 (2 / 0) | yes | Godot AI uses it; TS matches |
| Adeptus Custodes | Emissaries Imperatus | SLAYERS OF NIGHTMARES | `faction_ac_emissaries_imperatus_slayers_of_nightmares` | yes | 6434 (3217) | 202 (101 / 0) | yes | Godot AI uses it; TS matches |
| Adeptus Custodes | Emissaries Imperatus | SELFLESS SERVICE | `faction_ac_emissaries_imperatus_selfless_service` | yes | 32 (32) | 32 (32 / 0) | yes | Godot AI uses it; TS matches |
| Adeptus Custodes | Emperor’s Chosen | IMPENETRABLE BASTION | `faction_ac_emperor’s_chosen_impenetrable_bastion` | yes | 2 (2) | 2 (2 / 0) | yes | Godot AI uses it; TS matches |
| Adeptus Custodes | Emperor’s Chosen | IN AURAMITE CLAD | `faction_ac_emperor’s_chosen_in_auramite_clad` | yes | 4201 (4201) | 2957 (2957 / 0) | yes | Godot AI uses it; TS matches |
| Adeptus Custodes | Emperor’s Chosen | SUPERHUMAN FOCUS | `faction_ac_emperor’s_chosen_superhuman_focus` | yes | 252 (252) | 53 (53 / 0) | yes | Godot AI uses it; TS matches |
| Adeptus Custodes | Grav-Assault Force | ADVANCED STABILISERS | `faction_ac_grav_assault_force_advanced_stabilisers` | yes | 1082 (541) | 182 (91 / 0) | yes | Godot AI uses it; TS matches |
| Adeptus Custodes | Grav-Assault Force | VICTORY BEFORE DEATH | `faction_ac_grav_assault_force_victory_before_death` | yes | 1793 (1793) | 1793 (1793 / 0) | yes | Godot AI uses it; TS matches |
| Adeptus Custodes | Grav-Assault Force | INEVITABLE ANNIHILATION | `faction_ac_grav_assault_force_inevitable_annihilation` | yes | 1082 (541) | 283 (151 / 0) | yes | Godot AI uses it; TS matches |
| Adeptus Custodes | Guardians of the Throne | SUPERHUMAN FOCUS | `faction_ac_guardians_of_the_throne_superhuman_focus` | yes | 252 (252) | 53 (53 / 0) | yes | Godot AI uses it; TS matches |
| Adeptus Custodes | Guardians of the Throne | SHIELD OF HONOUR | `faction_ac_guardians_of_the_throne_shield_of_honour` | yes | 261 (261) | 108 (108 / 0) | yes | Godot AI uses it; TS matches |
| Adeptus Custodes | Guardians of the Throne | UNLIMITED ENDURANCE | `faction_ac_guardians_of_the_throne_unlimited_endurance` | yes | 1368 (1368) | 419 (419 / 0) | yes | Godot AI uses it; TS matches |
| Adeptus Custodes | Guardians of the Throne | SWIFT AS THE EAGLE | `faction_ac_guardians_of_the_throne_swift_as_the_eagle` | yes | 142 (142) | 0 (0 / 0) | yes | Godot AI never uses it (offered, always declined); TS matches |
| Adeptus Custodes | Guardians of the Throne | IN AURAMITE CLAD | `faction_ac_guardians_of_the_throne_in_auramite_clad` | yes | 4201 (4201) | 2957 (2957 / 0) | yes | Godot AI uses it; TS matches |
| Adeptus Custodes | Guardians of the Throne | PRIME TARGET | `faction_ac_guardians_of_the_throne_prime_target` | yes | 978 (946) | 826 (796 / 0) | yes | Godot AI uses it; TS matches |
| Adeptus Custodes | Honoured Companions | AVENGE THE FALLEN | `faction_ac_honoured_companions_avenge_the_fallen` | yes | 303 (303) | 124 (124 / 0) | yes | Godot AI uses it; TS matches |
| Adeptus Custodes | Honoured Companions | EMPEROR'S DOMAIN | `faction_ac_honoured_companions_emperors_domain` | yes | 1660 (1660) | 0 (0 / 0) | yes | Godot AI never uses it (offered, always declined); TS matches |
| Adeptus Custodes | Honoured Companions | SWIFT AS THE EAGLE | `faction_ac_honoured_companions_swift_as_the_eagle` | yes | 142 (142) | 0 (0 / 0) | yes | Godot AI never uses it (offered, always declined); TS matches |
| Adeptus Custodes | Lions of the Emperor | FURY OF THE EMPEROR | `faction_ac_lions_of_the_emperor_fury_of_the_emperor` | yes | 112 (112) | 112 (112 / 0) | yes | Godot AI uses it; TS matches |
| Adeptus Custodes | Lions of the Emperor | UNLEASH THE LIONS | `faction_ac_lions_of_the_emperor_unleash_the_lions` | yes | 0 (0) | 0 (0 / 0) | - | never offered on these states |
| Adeptus Custodes | Lions of the Emperor | VIGIL UNENDING | `faction_ac_lions_of_the_emperor_vigil_unending` | yes | 4927 (4927) | 116 (116 / 0) | yes | Godot AI uses it; TS matches |
| Adeptus Custodes | Might of the Moritoi | UNSTOPPABLE MOMENTUM | `faction_ac_might_of_the_moritoi_unstoppable_momentum` | yes | 1929 (1929) | 0 (0 / 0) | yes | Godot AI never uses it (offered, always declined); TS matches |
| Adeptus Custodes | Might of the Moritoi | HONOURED INTERRED | `faction_ac_might_of_the_moritoi_honoured_interred` | yes | 0 (0) | 0 (0 / 0) | - | never offered on these states |
| Adeptus Custodes | Might of the Moritoi | UNCEASING ONSLAUGHT | `faction_ac_might_of_the_moritoi_unceasing_onslaught` | yes | 860 (860) | 258 (258 / 0) | yes | Godot AI uses it; TS matches |
| Adeptus Custodes | Null Maiden Vigil | PSY-CHAFF VOLLEY | `faction_ac_null_maiden_vigil_psy_chaff_volley` | yes | 437 (405) | 405 (405 / 0) | yes | Godot AI uses it; TS matches |
| Adeptus Custodes | Null Maiden Vigil | PURGATION SWEEP | `faction_ac_null_maiden_vigil_purgation_sweep` | yes | 32 (32) | 16 (16 / 0) | yes | Godot AI uses it; TS matches |
| Adeptus Custodes | Null Maiden Vigil | ANATHEMA BLADEMASTERY | `faction_ac_null_maiden_vigil_anathema_blademastery` | yes | 2132 (2132) | 320 (320 / 0) | yes | Godot AI uses it; TS matches |
| Adeptus Custodes | Shadowkeepers | INDOMITABLE GUARDIANS | `faction_ac_shadowkeepers_indomitable_guardians` | yes | 0 (0) | 0 (0 / 0) | - | never offered on these states |
| Adeptus Custodes | Shadowkeepers | NO ESCAPE | `faction_ac_shadowkeepers_no_escape` | yes | 1 (1) | 1 (1 / 0) | yes | Godot AI uses it; TS matches |
| Adeptus Custodes | Shadowkeepers | GRIM RESPONSIBILITY | `faction_ac_shadowkeepers_grim_responsibility` | yes | 2866 (2866) | 55 (55 / 0) | yes | Godot AI uses it; TS matches |
| Adeptus Custodes | Solar Watch | AT SPEAR'S LENGTH | `faction_ac_solar_watch_at_spears_length` | yes | 2722 (1361) | 2722 (1361 / 0) | yes | Godot AI uses it; TS matches |
| Adeptus Custodes | Solar Watch | GRAVIMETRIC GRENADE | `faction_ac_solar_watch_gravimetric_grenade` | yes | 117 (117) | 117 (117 / 0) | yes | Godot AI uses it; TS matches |
| Adeptus Custodes | Solar Watch | INEXORABLE | `faction_ac_solar_watch_inexorable` | yes | 3037 (1676) | 0 (0 / 0) | yes | Godot AI never uses it (offered, always declined); TS matches |
