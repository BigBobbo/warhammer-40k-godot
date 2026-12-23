# Space Marines / Space Wolves parity audit (11e) — Godot vs the web engine

Session Z5, 2026-12-22. Same template as the Custodes audit (Z4). Branch `claude/w40k-z5-astartes-sm`
(engine at checkpoint 5 + this branch). Godot side: `40k/scripts/codex/space_marines/*.gd`,
`40k/scripts/codex/space_wolves/*.gd` (12 + 9 scripts, ~17,600 lines).

## Method

- **Inventory from Godot itself.** `40k/tools/parity/export_sm_sw_inventory.gd` dumps every codex
  script's rule tables via `get_script_constant_map` (ability slugs, datasheets, window abilities,
  psychic levels, stratagem `IDS` / `IMPLEMENTED` / `AI_KIND`, detachments, detachment rules,
  enhancements). Golden: `engine/test/fixtures/godot-sm-sw-inventory.json.gz`.
- **Registry parity test.** `engine/test/sm-sw-inventory.test.ts`: every table equals the TS
  port's, content AND key order (offers and rule lists iterate them); every stratagem group
  registers Godot's IDS / IMPLEMENTED / AI_KIND and has eligibleTargets / validate / apply /
  aiScore for each implemented row.
- **Behaviour evidence** per item: the Godot oracle goldens and tests that exercise it (table below).
- **Unported guards.** `grep unported(` over `codex/space_marines`, `codex/space_wolves`,
  `codex/astartes`: one, a context-injection guard (`astartes/common.ts:69`, LoadoutContext not
  injected), not a missing rule.

## Summary

| category | Godot items | engine | Godot oracle coverage |
|---|---|---|---|
| SM datasheet abilities (SMAbilitiesA / B / C) | 51 + 50 + 49 | all ported, tables identical | hook goldens (fixtures + 7 SM replay games), ability-card offers + AI scores (ai-score goldens), 5 abilities with no fixture datasheet via `sm-sw-ability-pokes` |
| SW datasheet abilities (SWAbilities11e) | 44 | all ported, tables identical | SW hook goldens, SW stratagem goldens, 2 via `sm-sw-ability-pokes` |
| SM codex stratagems (5 groups) | 48 rows, 48 implemented | all ported (ported lists complete), rules + AI | `sm11e-ai-score-goldens` (eligible + ai_kind / ai_score, 110 states), `sm11e-stratagems-a/b`, segment replays |
| SW codex stratagems (3 groups) | 12 rows, 12 implemented | all ported, rules + AI | `sw11e-stratagem-goldens` (Z3b/Y5b), `sw11e-stratagems` |
| SM detachments + rules (A / B) | 15 detachments, 15 rules | all ported | `sm11e-ai-decide-goldens` (rule-card AI), detachments tests, hook goldens |
| SW detachment rules | 3 | all ported | `sw11e-*` tests, ai-decide goldens |
| SM enhancements (A / B) | 15 + 16 | all ported | detachments tests, hook goldens |
| SW enhancements | 8 | all ported (data layer `sw-enhancements.ts`) | `sw11e-*` tests |
| Army rules (Combat Doctrines, Curse of the Wulfen, Sons of Russ, Librarius) | — | ported (`codex/astartes/*`) | astartes tests, SW hook goldens, segment replays |

**No missing rule and no `UnportedRuleError` on any SM / SW path.** Every one of the 311 items
below has at least one test; every one reached by a recorded game state or a poked state is
compared against Godot.

Known test-depth limits (not engine gaps):
- 5 SM codex stratagems are never offered in any recorded window state (LAYERED CERAMITE, DUTY IS
  NEVER DONE, AGGRESSIVE DISEMBARKATION, TRANSHUMAN SWIFTNESS, HAIL OF VENGEANCE). CLOSED by
  `export_sm11e_window_flow_goldens.gd` -> `sm11e-window-flow-goldens.test.ts`: each window opened
  through the real Godot phase on the M3a/M3b fixtures (real DISEMBARK_UNIT and
  `_finish_fight_activation_11e` hooks; `open_stratagem_window` otherwise), 11 states: offers,
  ai_kind, eligible_targets, window-path ai_score (LAYERED CERAMITE has no window: S-panel can_use +
  ai_score), 19 non-zero scores; plus the AGGRESSIVE DISEMBARKATION flow (use / decline, then
  CONFIRM_DISEMBARK) step by step. The flow found and fixed the one TS stop:
  `_resume_after_selected_to_move` "disembark" (MovementPhase.gd:5703) was unported.
- The 7 abilities whose datasheets no fixture or recording carries (Angel's Wrath, Close-quarters
  Firestorm, Full-throttle Assault, Calgar's Champion, Grav-chutes, Battle Lust, Murder-maker) are
  covered by poked states (`export_sm_sw_ability_pokes.gd`, 1,584 cases), not by real games.

## Board / UI affordance

| path | status |
|---|---|
| Command-phase codex actions (SELECT_COMBAT_DOCTRINE, the SW army-rule / detachment actions) | listed by the board's generic action panel (`board/src/actions.ts`, engine `availableActions`); not checked item by item in a browser |
| Codex stratagem windows (offers x targets x variants) | generic stratagem prompt (`ui-kit/src/prompt.ts`) |
| Datasheet ability cards with a **secondary choice** (unit / terrain / objective picks: Soul Sight, Omni-scramblers, Priority Target Identified, Divinator-class Auspexes, Telepathic Assault, …), the variant labels and the grant instructions | **GAP**: not in `ui-kit` on cp5. Built and e2e-tested as `.llm/patches/z5-ui-kit-sm-prompts.patch` (`ui-kit/src/codex/astartes.ts`: `smCardOptions`, `grantOption`, `variantDisplayLabel`), handed to Y5 for wave 8 and not applied yet → sent to Z2 (UI owner) |

## AI use

Every Godot `AIDecisionMaker` reach-in into SM / SW code has its TS counterpart:

| Godot (AIDecisionMaker.gd) | TS |
|---|---|
| `_codex_for_strat(...).ai_kind / ai_score` (SMCodex11e, SWCodex11e) | `ai/src/reactive/codex-ai.ts` CODEX_STRAT_AI → SM_DISPATCHER / SW_DISPATCHER (a960d639f) |
| ability-card scores (SWAbilities11e, SMAbilitiesB / C / A `ai_score`, :27032-27048, :26845-26849) | ABILITY_SCORERS (swAbilityScore, smAbilityScoreB / C / A) |
| free rule cards (SWDetachments11e, SMDetachmentsA / B `ai_decide`, :26969-26981) | RULE_AI (`ai/src/reactive/codex/astartes.ts`) |
| SW Command-phase rule action (SWArmyRules11e / SWDetachments11e `ai_command_action`, :6591-6593) | `ai/src/phases/command.ts` → `swAiCommandAction` |
| Combat Doctrines selection (P2-27) | `ai/src/phases/command.ts` selectCombatDoctrine |
| Omni-scramblers denial retired (SMAbilitiesA, :8323) | `omni_scramblers_denial_retired` hook in `ai/src/phases/reserves.ts`, `reactive/evaluators.ts` |
| Pile-in / consolidate window check (SMCodex11e.player_has_window_stratagem, :21370) | `playerHasWindowStratagem` (ai/src) |
| Grapnel Launchers vertical distance (SMAbilitiesC.ignores_vertical_distance, :126) | `ignores_vertical_distance` hook (ai/src) |

No AI gap found.

## Per-item status

### SMAbilitiesA (51 ability)

| id | engine | Godot oracle / tests |
|---|---|---|
| `vivispectral_analysis_targeting` | ported | sm11e-abilities-a.test.ts |
| `assault_ramp` | ported | sm11e-abilities-a.test.ts, sm11e-abilities-b.test.ts |
| `power_of_the_machine_spirit` | ported | sm11e-abilities-a.test.ts |
| `fury_of_the_machine_spirit` | ported | sm11e-abilities-a.test.ts |
| `bladeguard` | ported | sm11e-abilities-a.test.ts, sm11e-abilities-b.test.ts |
| `strategic_acumen` | ported | sm11e-abilities-a.test.ts, sm11e-abilities-b.test.ts, sm11e-abilities-c.test.ts |
| `finest_hour` | ported | sm11e-abilities-a.test.ts |
| `relic_shield` | ported | data-army.test.ts, sm11e-abilities-a.test.ts |
| `priority_target_identified` | ported | sm11e-abilities-a.test.ts |
| `evade_and_survive` | ported | sm11e-abilities-a.test.ts |
| `librarian` | ported | astartes-army-rules.test.ts, sm11e-abilities-a.test.ts, sm11e-abilities-b.test.ts, sm11e-detachments-a.test.ts +1 |
| `psychic_hood` | ported | sm11e-abilities-a.test.ts, sm11e-abilities-b.test.ts |
| `might_of_heroes` | ported | astartes-army-rules.test.ts, sm11e-abilities-a.test.ts |
| `thunderous_force` | ported | astartes-army-rules.test.ts, sm11e-abilities-a.test.ts |
| `angels_wrath` | ported | sm-sw-ability-pokes.test.ts |
| `sentinel_protocols` | ported | sm11e-abilities-a.test.ts |
| `drop_pod_assault` | ported | sm11e-abilities-a.test.ts |
| `deployment_complete` | ported | sm11e-abilities-a.test.ts |
| `ballistus_strike` | ported | sm11e-abilities-a.test.ts |
| `litany_of_hate` | ported | sm11e-abilities-a.test.ts, sm11e-abilities-b.test.ts, sw11e-abilities.test.ts |
| `catechism_of_fire` | ported | sm11e-abilities-a.test.ts |
| `exhortation_of_rage` | ported | sm11e-abilities-a.test.ts |
| `hammerstrike` | ported | sm11e-abilities-a.test.ts |
| `zealous_fortitude` | ported | sm11e-abilities-a.test.ts |
| `teleport_homer` | ported | missions-scoring.test.ts, secondary-deck-11e.test.ts, shooting-actions-11e.test.ts, sm11e-abilities-a.test.ts +1 |
| `terminatus_assault` | ported | sm11e-abilities-a.test.ts |
| `storm_shield` | ported | sm11e-abilities-a.test.ts, sm11e-abilities-b.test.ts, sw11e-abilities.test.ts, sw11e-codex-data.test.ts |
| `shrouding` | ported | sm11e-abilities-a.test.ts, sm11e-detachments-a.test.ts |
| `soul_sight` | ported | sm11e-abilities-a.test.ts |
| `hailstrike` | ported | sm11e-abilities-a.test.ts |
| `meteoric_descent` | ported | sm11e-abilities-a.test.ts |
| `parabolic_jetleap` | ported | sm11e-abilities-a.test.ts |
| `driven_from_cover` | ported | sm11e-abilities-a.test.ts |
| `master_of_the_forge` | ported | sm11e-abilities-a.test.ts |
| `rites_of_tempering` | ported | sm11e-abilities-a.test.ts |
| `iron_father` | ported | sm11e-abilities-a.test.ts |
| `omni_scramblers` | ported | sm11e-abilities-a.test.ts |
| `helix_gauntlet` | ported | sm11e-abilities-a.test.ts |
| `unstoppable_valour` | ported | sm11e-abilities-a.test.ts |
| `brutalis_charge` | ported | sm11e-abilities-a.test.ts |
| `codex_adept` | ported | sm11e-abilities-a.test.ts, sm11e-abilities-c.test.ts |
| `primarch_of_the_xiii` | ported | sm11e-abilities-a.test.ts |
| `author_of_the_codex` | ported | sm11e-abilities-a.test.ts |
| `leader_of_astartes` | ported | sm11e-abilities-a.test.ts |
| `aerial_assault` | ported | sm11e-abilities-a.test.ts |
| `thunderhawk_cluster_bombs` | ported | sm11e-abilities-a.test.ts |
| `techmarine` | ported | sm11e-abilities-a.test.ts, sm11e-detachments-a.test.ts |
| `blessings_of_the_omnissiah` | ported | sm11e-abilities-a.test.ts |
| `vanguard_assault` | ported | sm11e-abilities-a.test.ts |
| `combat_shield` | ported | data-army.test.ts, sm11e-abilities-a.test.ts |
| `forward_assault_warsuit` | ported | sm11e-abilities-a.test.ts |

### SMAbilitiesB (50 ability)

| id | engine | Godot oracle / tests |
|---|---|---|
| `bolter_discipline` | ported | sm11e-abilities-b.test.ts, weapons-gut-ports.test.ts |
| `tactical_mainstay` | ported | sm11e-abilities-b.test.ts |
| `divinator_class_auspexes` | ported | sm11e-abilities-b.test.ts |
| `haywire_mine` | ported | sm11e-abilities-b.test.ts, sw11e-abilities.test.ts |
| `flexible_asset` | ported | sm11e-abilities-b.test.ts |
| `raise_the_banner` | ported | astartes-army-rules.test.ts, sm11e-abilities-b.test.ts, sm11e-abilities-c.test.ts |
| `deeds_of_legend` | ported | sm11e-abilities-b.test.ts |
| `strategic_acumen` | ported | sm11e-abilities-a.test.ts, sm11e-abilities-b.test.ts, sm11e-abilities-c.test.ts |
| `refuse_to_yield` | ported | codex-framework.test.ts, sm11e-abilities-b.test.ts |
| `litany_of_hate` | ported | sm11e-abilities-a.test.ts, sm11e-abilities-b.test.ts, sw11e-abilities.test.ts |
| `spiritual_leader` | ported | sm11e-abilities-b.test.ts |
| `unyielding_in_the_face_of_the_foe` | ported | sm11e-abilities-b.test.ts |
| `teleport_homer` | ported | missions-scoring.test.ts, secondary-deck-11e.test.ts, shooting-actions-11e.test.ts, sm11e-abilities-a.test.ts +1 |
| `fury_of_the_first` | ported | sm11e-abilities-b.test.ts |
| `demi_company_commander` | ported | sm11e-abilities-b.test.ts |
| `tactical_precision` | ported | sm11e-abilities-b.test.ts |
| `storm_shield` | ported | sm11e-abilities-a.test.ts, sm11e-abilities-b.test.ts, sw11e-abilities.test.ts, sw11e-codex-data.test.ts |
| `targeted_intercession` | ported | sm11e-abilities-b.test.ts |
| `thunderstrike` | ported | sm11e-abilities-b.test.ts |
| `shattered_defences` | ported | sm11e-abilities-b.test.ts |
| `chief_librarian` | ported | astartes-army-rules.test.ts, sm11e-abilities-b.test.ts |
| `hood_of_hellfire` | ported | sm11e-abilities-b.test.ts |
| `prescience` | ported | astartes-army-rules.test.ts, sm11e-abilities-b.test.ts |
| `telepathic_assault` | ported | astartes-army-rules.test.ts, sm11e-abilities-b.test.ts |
| `reaping_tally` | ported | sm11e-abilities-b.test.ts |
| `chameleoline_cloaks` | ported | sm11e-abilities-b.test.ts |
| `special_issue_optics` | ported | sm11e-abilities-b.test.ts |
| `priority_target_acquisition` | ported | sm11e-abilities-b.test.ts |
| `rites_of_thermal_appeasement` | ported | sm11e-abilities-b.test.ts |
| `close_quarters_firestorm` | ported | sm-sw-ability-pokes.test.ts |
| `lord_of_the_pyroclasts` | ported | sm11e-abilities-b.test.ts |
| `unto_the_anvil` | ported | sm11e-abilities-b.test.ts |
| `rampart` | ported | sm11e-abilities-b.test.ts |
| `icon_of_obstinacy` | ported | sm11e-abilities-b.test.ts |
| `assault_ramp` | ported | sm11e-abilities-a.test.ts, sm11e-abilities-b.test.ts |
| `wrath_of_the_machine_spirit` | ported | sm11e-abilities-b.test.ts |
| `veteran_marksmen` | ported | sm11e-abilities-b.test.ts |
| `librarian` | ported | astartes-army-rules.test.ts, sm11e-abilities-a.test.ts, sm11e-abilities-b.test.ts, sm11e-detachments-a.test.ts +1 |
| `psychic_hood` | ported | sm11e-abilities-a.test.ts, sm11e-abilities-b.test.ts |
| `veil_of_time` | ported | sm11e-abilities-b.test.ts |
| `force_dome` | ported | sm11e-abilities-b.test.ts |
| `targeter_optics` | ported | sm11e-abilities-b.test.ts |
| `siege_captain` | ported | sm11e-abilities-b.test.ts |
| `signum_array` | ported | sm11e-abilities-b.test.ts |
| `rapid_disembarkation` | ported | sm11e-abilities-b.test.ts |
| `orbital_comms_array` | ported | sm11e-abilities-b.test.ts |
| `shield_dome` | ported | sm11e-abilities-b.test.ts |
| `never_shall_the_standard_fall` | ported | sm11e-abilities-b.test.ts |
| `suppression_fire` | ported | sm11e-abilities-b.test.ts |
| `tactical_fluidity` | ported | sm11e-abilities-b.test.ts |

### SMAbilitiesC (49 ability)

| id | engine | Godot oracle / tests |
|---|---|---|
| `strategic_acumen` | ported | sm11e-abilities-a.test.ts, sm11e-abilities-b.test.ts, sm11e-abilities-c.test.ts |
| `into_the_fray` | ported | charge-phase.test.ts, sm11e-abilities-c.test.ts, stratagems-godot-ports.test.ts |
| `aquilon_optics` | ported | sm11e-abilities-c.test.ts |
| `tempormortis` | ported | sm11e-abilities-c.test.ts |
| `trifold_path_of_shadow` | ported | sm11e-abilities-c.test.ts |
| `echo_of_the_ravenspire` | ported | sm11e-abilities-c.test.ts |
| `trophy_taker` | ported | sm11e-abilities-c.test.ts |
| `for_the_khan` | ported | sm11e-abilities-c.test.ts |
| `purgation_run` | ported | sm11e-abilities-c.test.ts |
| `full_throttle_assault` | ported | sm-sw-ability-pokes.test.ts |
| `duty_eternal` | ported | sm11e-abilities-c.test.ts |
| `terror_troops` | ported | sm11e-abilities-c.test.ts |
| `fearsome_assault` | ported | sm11e-abilities-c.test.ts |
| `grapnel_launchers` | ported | sm11e-abilities-c.test.ts |
| `grav_chutes` | ported | sm-sw-ability-pokes.test.ts |
| `combat_embarkation` | ported | sm11e-abilities-c.test.ts |
| `executioner` | ported | sm11e-abilities-c.test.ts, sm11e-detachments-a.test.ts |
| `veiling_smoke` | ported | sm11e-abilities-c.test.ts |
| `seeker_of_the_unfound` | ported | sm11e-abilities-c.test.ts |
| `forgefather` | ported | sm11e-abilities-c.test.ts |
| `raise_the_banner` | ported | astartes-army-rules.test.ts, sm11e-abilities-b.test.ts, sm11e-abilities-c.test.ts |
| `command_squad` | ported | sm11e-abilities-c.test.ts |
| `narthecium` | ported | sm11e-abilities-c.test.ts |
| `honour_of_the_company` | ported | sm11e-abilities-c.test.ts |
| `hammer_of_wrath` | ported | sm11e-abilities-c.test.ts |
| `master_of_shadows` | ported | sm11e-abilities-c.test.ts |
| `blackwing_mantle` | ported | sm11e-abilities-c.test.ts |
| `cold_and_calculating` | ported | sm11e-abilities-c.test.ts |
| `cerebrex_logic_engine` | ported | setup-available-actions.test.ts, sm11e-abilities-c.test.ts, sm11e-formation-grant.test.ts |
| `spear_of_chogoris` | ported | sm11e-abilities-c.test.ts |
| `skilled_riders` | ported | sm11e-abilities-c.test.ts |
| `captain_of_the_honour_guard` | ported | sm11e-abilities-c.test.ts |
| `knight_champion_of_macragge` | ported | sm11e-abilities-c.test.ts |
| `honour_or_death` | ported | sm11e-abilities-c.test.ts |
| `glory_of_ultramar` | ported | sm11e-abilities-c.test.ts |
| `honour_guard_of_macragge` | ported | sm11e-abilities-c.test.ts |
| `banner_of_macragge` | ported | sm11e-abilities-c.test.ts |
| `press_the_attack` | ported | sm11e-abilities-c.test.ts |
| `righteous_fury` | ported | sm11e-abilities-c.test.ts |
| `honour_of_ultramar` | ported | sm11e-abilities-c.test.ts |
| `strategium_command` | ported | sm11e-abilities-c.test.ts |
| `overlapping_destruction` | ported | sm11e-abilities-c.test.ts |
| `codex_adept` | ported | sm11e-abilities-a.test.ts, sm11e-abilities-c.test.ts |
| `master_tactician` | ported | sm11e-abilities-c.test.ts |
| `thunderhawk_insertion` | ported | setup-available-actions.test.ts, sm11e-abilities-c.test.ts, sm11e-formation-grant.test.ts |
| `aggressive_reconnaissance` | ported | sm11e-abilities-c.test.ts |
| `veteran_bodyguard` | ported | sm11e-abilities-c.test.ts |
| `calgars_champion` | ported | sm-sw-ability-pokes.test.ts |
| `total_obliteration` | ported | sm11e-abilities-c.test.ts |

### SWAbilities11e (44 ability)

| id | engine | Godot oracle / tests |
|---|---|---|
| `high_king_of_fenris` | ported | sw11e-abilities.test.ts |
| `guile_of_the_wolf` | ported | astartes-army-rules.test.ts, sw11e-abilities.test.ts, sw11e-command-entry-oracle.test.ts |
| `battle_lust` | ported | sm-sw-ability-pokes.test.ts |
| `war_howl` | ported | sw11e-abilities.test.ts, sw11e-detachments-enhancements.test.ts |
| `wind_walker` | ported | sw11e-abilities.test.ts |
| `high_rune_priest` | ported | sw11e-abilities.test.ts |
| `murderous_hurricane` | ported | sw11e-abilities.test.ts |
| `storm_caller` | ported | reactive-evaluators.test.ts, sw11e-abilities.test.ts, sw11e-command-entry-oracle.test.ts |
| `tempests_wrath` | ported | sw11e-abilities.test.ts |
| `slayers_oath` | ported | sw11e-abilities.test.ts |
| `oathbound` | ported | sw11e-abilities.test.ts |
| `legendary_tenacity` | ported | sw11e-abilities.test.ts |
| `ancient_tactician` | ported | sw11e-abilities.test.ts |
| `berserk_charge` | ported | sw11e-abilities.test.ts |
| `old_greymanes` | ported | sw11e-abilities.test.ts |
| `cunning_hunters` | ported | sw11e-abilities.test.ts |
| `gift_of_the_iron_wolf` | ported | sw11e-abilities.test.ts |
| `iron_priest` | ported | sw11e-abilities.test.ts, sw11e-detachments-enhancements.test.ts |
| `judgement_of_the_omnissiah` | ported | sw11e-abilities.test.ts |
| `savage_frenzy` | ported | movement-fight-goldens.test.ts, sw11e-abilities.test.ts |
| `death_totem` | ported | sw11e-abilities.test.ts |
| `murder_maker` | ported | sm-sw-ability-pokes.test.ts |
| `bestial_fury` | ported | sw11e-abilities.test.ts |
| `force_of_untamed_destruction` | ported | sw11e-abilities.test.ts |
| `champion_of_the_kingsguard` | ported | sw11e-abilities.test.ts |
| `anvil_of_endurance` | ported | sw11e-abilities.test.ts |
| `rugged_resilience` | ported | sw11e-abilities.test.ts |
| `storm_shield` | ported | sm11e-abilities-a.test.ts, sm11e-abilities-b.test.ts, sw11e-abilities.test.ts, sw11e-codex-data.test.ts |
| `thunderous_charge` | ported | sw11e-abilities.test.ts |
| `predatory_instinct` | ported | sw11e-abilities.test.ts |
| `hunting_hounds` | ported | sw11e-abilities.test.ts |
| `fervour_of_the_ancients` | ported | sw11e-abilities.test.ts |
| `blizzard_shield` | ported | sw11e-abilities.test.ts, sw11e-codex-data.test.ts |
| `healing_balms` | ported | sw11e-abilities.test.ts |
| `litany_of_hate` | ported | sm11e-abilities-a.test.ts, sm11e-abilities-b.test.ts, sw11e-abilities.test.ts |
| `tempered_ferocity` | ported | sw11e-abilities.test.ts |
| `heroic_last_stand` | ported | sw11e-abilities.test.ts |
| `headhunters` | ported | sw11e-abilities.test.ts |
| `let_loose_the_wolves` | ported | sw11e-abilities.test.ts |
| `hammer_blow` | ported | sw11e-abilities.test.ts |
| `violent_fury` | ported | sw11e-abilities.test.ts |
| `bestial_rage` | ported | sw11e-abilities.test.ts |
| `deadly_stalkers` | ported | sw11e-abilities.test.ts |
| `haywire_mine` | ported | sm11e-abilities-b.test.ts, sw11e-abilities.test.ts |

### SMCodexACombat (11 stratagem)

| id | engine | Godot oracle / tests |
|---|---|---|
| `storm-of-devastation-gladius-task-force` | ported | sm11e-stratagems-a.test.ts |
| `a-worthy-death-gladius-task-force` | ported | sm11e-stratagems-a.test.ts |
| `armour-of-contempt-gladius-task-force` | ported | sm11e-stratagems-a.test.ts |
| `might-of-angels-gladius-task-force` | ported | sm11e-stratagems-a.test.ts |
| `headhunter-doctrine-ironstorm-spearhead` | ported | sm11e-stratagems-a.test.ts |
| `layered-ceramite-ironstorm-spearhead` | ported | sm11e-stratagems-a.test.ts, sm11e-window-flow-goldens.test.ts (window path) |
| `hurtling-targets-stormlance-task-force` | ported | sm11e-stratagems-a.test.ts |
| `strike-from-the-shadows-phobos-shadow-force` | ported | sm11e-stratagems-a.test.ts |
| `strike-from-the-shadows-phobos-shock-force` | ported | sm11e-stratagems-a.test.ts |
| `relentless-assault-tacticus-attack-force` | ported | sm11e-stratagems-a.test.ts |
| `umbral-evasion-phobos-shock-force` | ported | sm11e-stratagems-a.test.ts |

### SMCodexACommand (4 stratagem)

| id | engine | Godot oracle / tests |
|---|---|---|
| `adaptive-strategy-gladius-task-force` | ported | sm11e-stratagems-a.test.ts |
| `might-of-the-machine-spirit-ironstorm-spearhead` | ported | sm11e-stratagems-a.test.ts |
| `storm-and-secure-gauntlet-task-force` | ported | sm11e-stratagems-a.test.ts |
| `mortis-snares-phobos-shadow-force` | ported | sm11e-stratagems-a.test.ts |

### SMCodexAMovement (9 stratagem)

| id | engine | Godot oracle / tests |
|---|---|---|
| `responsive-tactics-gladius-task-force` | ported | sm11e-stratagems-a.test.ts |
| `transhuman-reactions-phobos-shock-force` | ported | sm11e-stratagems-a.test.ts |
| `wind-swift-evasion-stormlance-task-force` | ported | sm11e-stratagems-a.test.ts |
| `sudden-onslaught-stormlance-task-force` | ported | sm11e-stratagems-a.test.ts |
| `duty-is-never-done-gauntlet-task-force` | ported | sm11e-stratagems-a.test.ts, sm11e-window-flow-goldens.test.ts (window path) |
| `aggressive-disembarkation-gauntlet-task-force` | ported | sm11e-stratagems-a.test.ts, sm11e-window-flow-goldens.test.ts (window path) |
| `tactical-withdrawal-phobos-shadow-force` | ported | sm11e-stratagems-a.test.ts |
| `tactical-focus-tacticus-attack-force` | ported | sm11e-stratagems-a.test.ts |
| `transhuman-swiftness-tacticus-attack-force` | ported | sm11e-stratagems-a.test.ts, sm11e-window-flow-goldens.test.ts (window path) |

### SMCodexBAction (11 stratagem)

| id | engine | Godot oracle / tests |
|---|---|---|
| `gunship-extraction-terminator-storm-force` | ported | sm11e-stratagems-b.test.ts |
| `armoured-impact-gravis-linebreaker-force` | ported | sm11e-stratagems-b.test.ts |
| `purgation-push-gravis-linebreaker-force` | ported | sm11e-stratagems-b.test.ts |
| `hail-of-vengeance-devastator-brethren` | ported | sm11e-stratagems-b.test.ts, sm11e-window-flow-goldens.test.ts (window path) |
| `suppression-volleys-gravis-siege-force` | ported | sm11e-stratagems-b.test.ts |
| `stand-unyielding-gravis-siege-force` | ported | sm11e-stratagems-b.test.ts |
| `domination-fire-tactical-brethren` | ported | sm11e-stratagems-b.test.ts |
| `masterful-tactics-tactical-brethren` | ported | sm11e-stratagems-b.test.ts |
| `adamantine-terror-ironclad-champions` | ported | sm11e-stratagems-b.test.ts |
| `upstoppable-advance-ironclad-champions` | ported | sm11e-stratagems-b.test.ts |
| `for-the-emperor-tacticus-firestorm-force` | ported | sm11e-stratagems-b.test.ts |

### SMCodexBCombat (13 stratagem)

| id | engine | Godot oracle / tests |
|---|---|---|
| `tactical-dreadnought-fortitude-terminator-storm-force` | ported | sm11e-stratagems-b.test.ts |
| `merciless-veterans-terminator-storm-force` | ported | sm11e-stratagems-b.test.ts |
| `armour-of-contempt-assault-brethren` | ported | sm11e-stratagems-b.test.ts |
| `armour-of-contempt-devastator-brethren` | ported | sm11e-stratagems-b.test.ts |
| `armour-of-contempt-tactical-brethren` | ported | sm11e-stratagems-b.test.ts |
| `duty-in-death-assault-brethren` | ported | sm11e-stratagems-b.test.ts |
| `gene-wrought-might-assault-brethren` | ported | sm11e-stratagems-b.test.ts |
| `annihilating-force-gravis-linebreaker-force` | ported | sm11e-stratagems-b.test.ts |
| `annihilating-force-gravis-siege-force` | ported | sm11e-stratagems-b.test.ts |
| `storm-of-fire-devastator-brethren` | ported | sm11e-stratagems-b.test.ts |
| `mercy-is-weakness-ironclad-champions` | ported | sm11e-stratagems-b.test.ts |
| `point-blank-brutality-tacticus-firestorm-force` | ported | sm11e-stratagems-b.test.ts |
| `relentless-assault-tacticus-firestorm-force` | ported | sm11e-stratagems-b.test.ts |

### SWCodexCombat (6 stratagem)

| id | engine | Godot oracle / tests |
|---|---|---|
| `heroic-resolve-champions-of-fenris` | ported | sw11e-stratagems.test.ts |
| `champions-guidance-champions-of-fenris` | ported | sw11e-stratagems.test.ts |
| `unbridled-ferocity-saga-of-the-beastslayer` | ported | sw11e-stratagems.test.ts |
| `fangs-of-the-pack-saga-of-the-great-wolf` | ported | sw11e-stratagems.test.ts |
| `eye-of-the-pack-saga-of-the-great-wolf` | ported | sw11e-stratagems.test.ts |
| `wolf-totems-saga-of-the-great-wolf` | ported | sw11e-stratagems.test.ts |

### SWCodexCommand (2 stratagem)

| id | engine | Godot oracle / tests |
|---|---|---|
| `birth-of-a-saga-champions-of-fenris` | ported | sw11e-stratagems.test.ts |
| `grimnars-command-saga-of-the-great-wolf` | ported | sw11e-stratagems.test.ts |

### SWCodexMovement (4 stratagem)

| id | engine | Godot oracle / tests |
|---|---|---|
| `impetuosity-saga-of-the-beastslayer` | ported | sw11e-stratagem-window-oracle.test.ts, sw11e-stratagems.test.ts, sw11e-window-oracle.test.ts |
| `battle-instincts-saga-of-the-great-wolf` | ported | sw11e-stratagems.test.ts |
| `fenrisian-ferocity-saga-of-the-great-wolf` | ported | sw11e-stratagems.test.ts |
| `co-ordinated-strike-saga-of-the-beastslayer` | ported | sw11e-stratagem-window-oracle.test.ts, sw11e-stratagems.test.ts, sw11e-window-oracle.test.ts |

### SMDetachmentsA (22 enhancement, rule)

| id | engine | Godot oracle / tests |
|---|---|---|
| `gladius task force` | ported | astartes-army-rules.test.ts, sm11e-detachments-a.test.ts, sm11e-detachments-b.test.ts, sm11e-stratagems-a.test.ts |
| `ironstorm spearhead` | ported | astartes-army-rules.test.ts, sm11e-detachments-a.test.ts, sm11e-stratagems-a.test.ts |
| `stormlance task force` | ported | astartes-army-rules.test.ts, sm11e-detachments-a.test.ts, sm11e-stratagems-a.test.ts |
| `gauntlet task force` | ported | astartes-army-rules.test.ts, sm11e-detachments-a.test.ts, sm11e-stratagems-a.test.ts |
| `phobos shadow force` | ported | astartes-army-rules.test.ts, sm11e-detachments-a.test.ts, sm11e-stratagems-a.test.ts |
| `tacticus attack force` | ported | astartes-army-rules.test.ts, sm11e-detachments-a.test.ts, sm11e-stratagems-a.test.ts |
| `phobos shock force` | ported | astartes-army-rules.test.ts, sm11e-detachments-a.test.ts, sm11e-stratagems-a.test.ts |
| `standard of the emperor ascendant` | ported | sm11e-detachments-a.test.ts |
| `laurels of triumph` | ported | sm11e-detachments-a.test.ts |
| `adept of the codex` | ported | sm11e-detachments-a.test.ts |
| `artificer armour` | ported | sm11e-detachments-a.test.ts |
| `redoubtable machine spirit` | ported | sm11e-detachments-a.test.ts |
| `gunnery honours` | ported | sm11e-detachments-a.test.ts |
| `supercharged engines` | ported | sm11e-detachments-a.test.ts |
| `auspex triangulation shrines` | ported | sm11e-detachments-a.test.ts |
| `linebreaker onslaught` | ported | sm11e-detachments-a.test.ts |
| `damocles-class uplink` | ported | sm11e-detachments-a.test.ts |
| `venator omni-auspex` | ported | sm11e-detachments-a.test.ts |
| `execute and redeploy` | ported | sm11e-detachments-a.test.ts |
| `martial paragon` | ported | sm11e-detachments-a.test.ts, sm11e-stratagems-a.test.ts |
| `spearpoint war leader` | ported | sm11e-detachments-a.test.ts |
| `seal of shrouding` | ported | sm11e-detachments-a.test.ts |

### SMDetachmentsB (24 enhancement, rule)

| id | engine | Godot oracle / tests |
|---|---|---|
| `terminator storm force` | ported | sm11e-detachments-b.test.ts, sm11e-stratagems-b.test.ts |
| `assault brethren` | ported | astartes-army-rules.test.ts, sm11e-detachments-b.test.ts, sm11e-stratagems-b.test.ts, sw11e-ai-command-oracle.test.ts |
| `gravis linebreaker force` | ported | sm11e-detachments-b.test.ts, sm11e-stratagems-b.test.ts |
| `devastator brethren` | ported | sm11e-detachments-b.test.ts, sm11e-stratagems-b.test.ts |
| `gravis siege force` | ported | sm11e-detachments-b.test.ts, sm11e-stratagems-b.test.ts |
| `tactical brethren` | ported | sm11e-detachments-b.test.ts, sm11e-stratagems-b.test.ts |
| `ironclad champions` | ported | sm11e-detachments-b.test.ts, sm11e-stratagems-b.test.ts |
| `tacticus firestorm force` | ported | sm11e-detachments-b.test.ts, sm11e-stratagems-b.test.ts |
| `champion of the first company` | ported | sm11e-detachments-b.test.ts |
| `corporeum reliquary` | ported | sm11e-detachments-b.test.ts |
| `imperium's sword` | ported | sm11e-detachments-b.test.ts |
| `furious assault` | ported | sm11e-detachments-b.test.ts |
| `indefatigable fortitude` | ported | sm11e-detachments-b.test.ts |
| `relentless advance` | ported | sm11e-detachments-b.test.ts |
| `master-forged firearms` | ported | sm11e-detachments-b.test.ts |
| `honour of vigilance` | ported | sm11e-detachments-b.test.ts |
| `immovable conquerors` | ported | sm11e-detachments-b.test.ts |
| `narthecis gauntlet` | ported | sm11e-detachments-b.test.ts |
| `laurels of vigilance` | ported | sm11e-detachments-b.test.ts |
| `tactical insight` | ported | sm11e-detachments-b.test.ts |
| `artificer sarcophagus` | ported | sm11e-detachments-b.test.ts |
| `venerable champion` | ported | sm11e-detachments-b.test.ts |
| `cyber-familiar` | ported | sm11e-detachments-b.test.ts |
| `tempered in battle` | ported | sm11e-detachments-b.test.ts |

### SWDetachments11e (3 rule)

| id | engine | Godot oracle / tests |
|---|---|---|
| `champions of fenris` | ported | astartes-army-rules.test.ts, sw11e-codex-data.test.ts, sw11e-detachments-enhancements.test.ts, sw11e-stratagems.test.ts |
| `saga of the beastslayer` | ported | sw11e-codex-data.test.ts, sw11e-detachments-enhancements.test.ts, sw11e-stratagems.test.ts |
| `saga of the great wolf` | ported | astartes-army-rules.test.ts, sw11e-ai-command-oracle.test.ts, sw11e-codex-data.test.ts, sw11e-detachments-enhancements.test.ts +1 |

### SWEnhancements11e (8 enhancement)

| id | engine | Godot oracle / tests |
|---|---|---|
| `preyslayer` | ported | sw11e-detachments-enhancements.test.ts |
| `a giant amongst giants` | ported | sw11e-detachments-enhancements.test.ts |
| `hunter's guile` | ported | sw11e-detachments-enhancements.test.ts |
| `wolf-touched` | ported | sw11e-detachments-enhancements.test.ts |
| `howlmaw` | ported | sm11e-ai-decide-goldens.test.ts, sw11e-detachments-enhancements.test.ts |
| `grimnar's mark` | ported | sw11e-detachments-enhancements.test.ts, sw11e-hook-goldens.test.ts |
| `chariots of the storm` | ported | sw11e-detachments-enhancements.test.ts |
| `skjald's foretelling` | ported | sw11e-detachments-enhancements.test.ts |
