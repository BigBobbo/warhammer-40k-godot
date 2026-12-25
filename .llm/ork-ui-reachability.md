# Ork UI reachability (session Z1, 2026-12-24)

Every Codex: Orks (11e) stratagem, detachment rule, enhancement and datasheet ability that needs a player decision
(the rows of `.llm/orks-parity-audit.md` whose UI column is not "n/a / passive / list-build"): 88 items. Can a
player reach and use each one with real clicks / taps in the web game app, on desktop and on a phone?

## Result

| status | items |
|---|---|
| **reachable D+P**: real clicks / taps used the decision on desktop and on a phone | 56 |
| **reachable D only**: real clicks on desktop (the hot-seat sweep); not yet driven on a phone | 4 |
| **offered (engine scenario); clicks not proven**: Godot's scenario passes through the engine and the ui-kit window request (Y2 run-all). These are generic window cards, the same StratagemDialog path as the 56 above. No real-click run reached their window yet | 27 |
| **gap** | 0 — Gut Hatch's assault-disembark placement was the one gap; fixed by Z2 `f4534911a`, verified D+P on epic-bell `a7d4ea926` (z1-ork-reach 162/162) |

No item lacks a web offer. The engine and run-all reach every window. "Not proven" means no click has reached it
yet, not that the UI is missing.

### Gaps found (routed with dumps)

1. **Disembark placement: fixed formation only (Z2, board).** The board places a disembarking unit only as
   `formationPositions`' fixed 5-wide row (`board/src/setup.ts:187`). There is no per-model placement or drag
   (`placedKind` disables the `draft` drag, `interact.ts:1944`), even though the HUD says "Drag the models on the
   board.". Next to the Morkanaut (oval 109x170 mm, at the table edge) no click is legal: every spot either
   overlaps the hull or is not wholly within 3". Godot's DisembarkController places the models one at a time
   (`ork11e_readied_brawlers` clicks a column). The Gut Hatch decision itself is reachable (card, then
   DisembarkDialog, then "Place Nobz"). Pinned as a GAP in `z1-ork-reach.ts gut_hatch` (it passes while broken
   and fails as "GAP FIXED?" once a spot is legal). Screenshot: `playtest/z1-ork-reach/desktop-gut-hatch-placement-gap.png`.
   READIED BRAWLERS from a Battlewagon (a wide rectangle) places fine (`desktop-readied-brawlers-placed.png`).
   **Fixed by Z2 `f4534911a`** (per-model disembark, one model per tap, judged as DisembarkController): on a scratch
   merge of this branch + `f4534911a` the `gut_hatch` case places all 5 Nobz round the Morkanaut and confirms, D+P
   (12/12; `phone-gut-hatch-per-model-on-z2-f4534911a.png`). The case takes the per-model path whenever the board
   offers `#disembark-place` and keeps the pin as the fallback, so it flips by itself once epic-bell carries Z2's board.
   **Closed on epic-bell `a7d4ea926`**: the pin is gone; `gut_hatch` and `readied_brawlers` place model by model
   and confirm (z1-ork-reach 162/162, desktop + iPhone 13). The e2e also follows two epic-bell UI changes: End
   Movement is the phase bar's button (+ the PhaseEndConfirm "End Movement Phase?" prompt), and a reactive seat change (the other player's
   window and the reactive move) shows no hot-seat cover (Godot HandoffManager; asserted explicitly in each of the 5 cases).
2. *(not Ork-owned, seen while collecting evidence)* `apps/game/e2e/fight.ts` (Y4) has 92 FAILs on this branch
   head. Every case stops at "play on: no progress" because the attack assignment now shows in the board's side
   panel ("Assign Attacks: …", All to Target / Fight!), while the e2e expects it as a HUD prompt. The Ork offer, use
   and effect checks before that step still pass (`playtest/z1-ork-reach/fight-pass-fail.log`). Reported to Y4.

### Minor observation (not a gap)

- After READIED BRAWLERS' assault disembark, the board still lists "Move Flash Gitz" / "Advance with Flash Gitz"
  for the disembarked unit. A click is refused: the engine takes no action, which matches 18.06 "no further move".
  Whether Godot also lists them was not compared.

## Evidence

All of these are real clicks / taps / drags in the game app's production build, hot seat:

- **`web/apps/game/e2e/z1-ork-reach.ts`** (new, Z1; built on Z3's `z3-cmc-lib.ts`, imported, not changed): **162/162**,
  desktop + iPhone 13. Each case reuses the Godot scenario of the same name (fixture, set-up as a save prep or TEST
  SETUP writes), then plays the player's path:
  - Engine-started reactive moves: SCARPER!, WHIRLIGIG EVASION, WHILE THEIR BACKS ARE TURNED, SUPREME KUNNIN',
    MORGOG'S FINKIN' CAP. The window is handed off to the other seat, the card is clicked, the board offers the
    move (`#reactive-move` mine), the unit is dragged and the phase hands back.
  - Assault disembark: Gut Hatch (GAP above) and READIED BRAWLERS (Flash Gitz placed and confirmed, Tankbustas
    Stay Embarked).
  - Plain cards plus pick: Makari, Da Jump, Clever Know-wotz, Drive-by Skorchin', Get Back in da Race!, Keep
    Huntin'!, Da Boss is Watchin', FUNGUS-FUEL INJECTION, Dreadherder, DRIVE-BY BUSTIN' (Firing Deck set-up).
  - Log: `playtest/z1-ork-reach/z1-ork-reach.log`; per-step screenshots table: `z1-ork-reach-steps.md`.
- `apps/game/e2e/z3-cmc.ts` Ork cases (Z3): 86/86 D+P after `ad038c288` (BSS is a panel section). Covered:
  WAAAGH!, War Cry (reactive), Crude Surgery, Fix Dat Armour Up, Push Dat Bit Back In, Full Throttle, Shokk Attack
  Engine, That'll Learn Ya, BREAKIN' HEADS, MOB MENTALITY, IMPENDING KRUNCH, Da Boss.
- `apps/game/e2e/shooting.ts` (Y4): 170/170 D+P (`shooting-report.json`). Covered: every Orks shooting card the
  fixtures offer, plus GRAB IT's reactive-move panel (Auto, Confirm).
- `apps/game/e2e/reactive-stratagems.ts` (Z1): 48/48 D+P. Covered: HULKING BRUTES, SPEEDIEST FREEKS and GROT
  SHIELDS with a human defender.
- `apps/game/e2e/fight.ts` (Y4): offer, use and effect checks for the Ork fight cards (see gap 2).
- Hot-seat sweep, builder driver (`apps/builder/e2e/e2e-custodes-codex-game.ts`, `CLOUD_P1_FILE` + `CARD_RE`): the
  Ork list as Blitz Brigade and as Brute Bosses against Custodes, 3 rounds, desktop. Its journals are
  `sweep-*-journal.json`. Cards used: War Cry, Aerial Manoover, Intimidating Motivation, Found 'Em!, Bomb Squigs,
  Bomb Squig, Ammo Runts, Boss' Ammo Runt. A passive driver game triggers no detachment stratagem, so I stopped the
  sweep after 2 of 15 detachments (about 12 min each, low yield).
- Owners' own e2es, cited and not re-run by Z1:
  - board `scripts/e2e.ts:2431-2468`: GOADED INTO ACTION surge panel (Z2).
  - board `scripts/e2e.ts:3888-3933`: Taktikal Know-wotz "Split Unit?" (Z2).
  - ui-kit `scripts/e2e.ts:189`: the free Waaagh! advance re-roll prompt (Y5).
- Engine level: Y2 `run-all.ts --only ork11e_` (ork11e scenarios pass through the engine and the ui-kit window
  request).

## Not yet clicked (27): what reaching them needs

- Detachment windows with their own trigger: Hop Splat (Madcap Meks shooting roll), Roar of Mork / Visions of
  Violence (Wurrband), Skyborne Loons (Formations reserves total), GUN-CRAZY SHOW-OFFS, TOO ARROGANT TO DIE, WHERE
  D'YA FINK YOU'RE GOING?, INSTINCTIVE HUNTERS, CRAZED RAMPAGE, DREAD POWER (Stratagems panel), STOMPING
  JUGGERNAUT, FLYIN' HEADBUTT, DELICIOUS EATING SQUIGS (Stratagems panel), KEEP IT RUNNIN', 'ERE WE GO, DUBIOUS
  RESTRAINT, MIND MOSTLY ON THE MISSION.
- Ability / enhancement cards after a shot or charge: Krushin' Impetus, Rokkit Barrage, Madcap Artillery,
  Shokk-boosta (advance), Turbo Engine / Pulse Jet (Full Throttle variants), Bust 'Em, Squig Barrage, Temperamental
  Shokka, Enhanced Runt-maw.
- Desktop only so far: Intimidating Motivation, Found 'Em!, Bomb Squigs, Bomb Squig.

Next step: add each one to `z1-ork-reach.ts` with the `card()` helper (fixture and trigger from its Godot scenario,
listed in the table's run-all column). Expect about 5 to 15 min per item.

## cp18 vs play-test real deploy (Boyz Confirm refused)

The same `REAL_DEPLOY=1` run (deploy by real clicks, Tight formation) passed on the play-test scratch merge (Z2
`454ec7167` board) but failed on my cp18 merge: Boyz B's Confirm Deploy was refused and no spot was found for the
Battlewagon. The cp18 epic-bell tree does not have that Z2 board tip. The play-test merge did. I asked Z2 which
commit fixes per-model deploy coherency / Confirm and whether it is in the next checkpoint. The default deploy in
the driver stays the assisted one (`deployOneAssisted`) until that lands.

## Table

Columns: item | kind | Godot trigger (window) | web offered? | usable by clicks D/P | evidence (`e2e` = real-click
runs above; `sweep` = hot-seat journal; `run-all` = engine scenario).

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
