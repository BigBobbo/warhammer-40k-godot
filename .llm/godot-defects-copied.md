# Godot rule defects copied as-is (plan §10 decision 3: copy now, fix after Phase 4)

Each entry is marked `GODOT DEFECT` in the TS source. Fix in both engines after the freeze, or in TS only after Phase 4.

## From item 2.1 (effects / modifiers, session I)
1. `apply_wound_modifiers` REROLL_FAILED judges "failed" on the raw roll, ignoring ±1 (the hit side was fixed in r5:F6/F9).
2. `calculate_blast_minimum` (min 3 attacks vs 6+ models) is the 9e Blast rule, live at RulesEngine.gd:2279/4485. Suspected; check against 11e core rules.
3. `is_blast_weapon` / `is_torrent_weapon` / `has_ignores_cover` use substring matches ("blasting", "torrential").
4. `_parse_dice_notation` / `_parse_damage`: "2D6+2"→2..12, attacks "D3+1"→31, damage "2D6"→26, "2D6+2"→262. Dead code in game.
5. `roll_variable_characteristic`: unknown notation falls back to `to_int` ("XD6"→6, "D4"→4), not rolled.
6. `get_critical_hit_threshold`: Conversion takes one threshold from the closest model for all attacks; the rule is per attack. Suspected.
7. `get_critical_wound_threshold`: attached-unit keyword union only when the CharacterAttachmentManager node exists, and it reads live GameState.

## From the 11e attack goldens (session B)
8. The 11e attack path never reads `effect_reroll_saves` or `effect_plus_damage`; the ranged path never reads `effect_crit_hit_on`.

## From item 2.1 (weapons / dice / thresholds, session H; ids as in the TS source)
Marked by id (`D-…`) in the TS source; `web/packages/engine/src/weapons/README.md` has the table.
9. D-DICE-1 `roll_variable_characteristic` does not roll `NdN+M` / `ND3`: falls to `to_int()` → "2D6+2" = 262, "3D6+3" = 363, "2D3" = 23 fixed attacks (extends #5). **Shipped**: Ghazghkull "Mork's Roar – Point Blank" (orks.json, A 2D6+2), Stompa "Supa-gatler – Point Blank" (recon_stomps.json, A 3D6+3).
10. D-DICE-2 `roll_variable_characteristic("1.5")` → 1 (`to_int` stops at '.').
11. D-PARSE-1 = #4 (`_parse_dice_notation` "2D6+2" → 2..12).
12. D-CAT-1 Legacy `RulesEngine.WEAPON_PROFILES` ids (boltgun, slugga, …) shadow datasheet weapons of the same id in `get_weapon_profile`.
13. D-CAT-2 `get_weapon_profile` returns the first matching weapon of the first unit on the board: same-named weapons collide across datasheets.
14. D-CAT-3 A weapon with an empty `keywords` array gets keywords appended in place by a query (latent: no shipped army has the key).
15. D-CAT-4 Profile `attacks` / `damage` of "2D6+2" → 262, "2D6" → 26 (display ints via `_parse_damage`; rolls use `*_raw`).
16. D-CAT-5 AP "2" (no sign) is +2 in `get_weapon_profile`, −2 in `_parse_ap_value`.
17. D-CAT-6 `get_unit_melee_weapons` keys models `"m<index>"`, not by model id.
18. D-KW-1 Keyword predicates are substring tests on `special_rules` (`"lance"` matches `"balance"`); same family as #3.
19. D-ENV-1 = #7 (`get_critical_wound_threshold` attached-unit union only when the CharacterAttachmentManager node exists; the port always uses it, i.e. live-game behaviour).

Port note (item 2.1 unify, not a Godot defect): session I's copies of `roll_variable_characteristic` / `get_critical_wound_threshold` / `_parse_conversion_from_string` used JS `toUpperCase` / `toLowerCase` / JS `\s`; Godot's `String.to_upper` maps per character and its PCRE2 `\s` (no UCP) is ASCII-only. They differed only on non-ASCII input ("conversion\u00a04+" → I: 4, Godot: 0); the kept copies use Godot's semantics (`data/godot-string.ts`, `WS`).

## From item 2.4 (allocation / damage chain, session Q)
20. D-DMG-1 `apply_mortal_wounds` / `_apply_damage_to_unit_pool` (RulesEngine.gd:16450, :16870): mortal wounds go to any wounded model first, then the lowest index (or the AI's casualty order) — a CHARACTER model can be hit before the bodyguard, against 06.02. `apply_mortal_wounds_to_unit` uses the 06.02 order. Reached by Deadly Demise, emergency-disembark hazards and stratagem mortal wounds. `src/damage/mortal-wounds.ts`.
21. D-DMG-2 Melta budget: `resolve_allocation_batch_11e` (:4146) spreads the melta bonus over `wounds_to_save` only; the auto-resolve path (:5642) over every wound including devastating crits. `src/damage/allocation-11e.ts`.
22. D-DMG-3 CAREEN! (`resolve_deadly_demise`, RulesEngine.gd:16978): the destroyed unit's models are moved and the CAREEN! flags erased in the passed board in place (GameState.state on the phase path) with no diff — undo, replays and the network peer miss them. The TS port reports them as diffs (`careenWrites`; the kill scan includes them). `src/damage/deadly-demise.ts`.
23. D-DMG-4 Kill scan once-per-phase guard (ShootingPhase vs FightPhase, destruction-copies-diff.md D1): Shooting re-reports a unit that came back alive, Fight does not; the rules have no once-per-phase limit. Ported as `forgetRevived`. `src/damage/destruction.ts`.

## From item 2.7 (movement and fight rules, session R)
Codes are the ones in the TS source comments (`GODOT DEFECT R<n>`).
- **R1** `FightPhase._fight_pivot_cost_for_model` (FightPhase.gd:6366) charges the 10e 2" pivot cost (non-round base; >32 mm flying-stem VEHICLE) on pile-in / consolidation moves at 11e; the Movement phase rotates for free at 11e (`get_pivot_value_for_unit` returns 0). 11e has no pivot cost. Copied in `src/rules/movement.ts` `fightPivotCostForModel` / `fightEffectiveMoveCap`.
- **R2** `Measurement.distance_polyline_px` sums only `Vector2` points, so `RulesEngine.validate_charge_paths` measures 0" for a path given as `[x, y]` arrays (every network / AI / replay payload) and never rejects it on distance. Copied in `src/rules/charge.ts` (`{x, y}` stands for a Vector2, an array for an Array). Live game: the Charge phase's own copy (`ChargePhase._validate_charge_movement_constraints`, item 2.14) calls the same `distance_polyline_inches` on the payload paths without converting them, and the recorded AI `APPLY_CHARGE_MOVE` payloads carry `[x, y]` arrays — so the live distance check is probably skipped too (read in the code, NOT run). Item 2.14 should confirm with a Godot run before copying.
- **R3** (test only) `40k/tests/test_b2b_rules_standalone_check.gd` asserts "could close but didn't is flagged" / "error mentions within 1" FAIL in Godot at 11e (run 2026-12-22): they expect the 10e 1" band, while 11e engagement range is 2". The TS port asserts Godot's actual verdict. Fix: update the Godot test.
- **R4** `ConsolidationMove.after_moving_conditions` in objective mode with no objective selected (`objective == ""`) calls `MissionManager.model_in_objective_range(model, {})`, which raises a script error (`objective.position`, MissionManager.gd:486) and yields false ("unit must be within range…"). The TS port answers false without an error.
- **R5** (not copied, hook registry) `ChargeMove11e.eligible` checks only `CustodesAbilities.blocks_charge` (MOBILE HUNTER); `RulesEngine.eligible_to_charge` also checks `SMAbilitiesC.blocks_charge` (PURGATION RUN). The codex hook registry merges both into one `blocks_charge` hook, so the TS template blocks on PURGATION RUN too. Godot defect: PURGATION RUN does not stop an 11e charge declaration. Decide in Phase 3 (SM). **Resolved in the registry (session U):** `blocks_charge` stays `any`; `src/rules/movetypes/charge-move.ts` now calls `CodexHooks.anyOf('blocks_charge', ['CustodesAbilities'], …)` (Godot behaviour kept per site), `src/rules/charge.ts` keeps both.
- **R6** (not copied, hook registry) `FightSequencer.selectable_units` threads the candidates through `CustodesCodex11e.restrict_fight_candidates` then `SMCodex11e.restrict_fight_candidates` (a filter chain); the generated hook is `concat` with neutral `[]`. `src/rules/fight-sequencer.ts` consults it only when an implementation is registered; the hook kind should be `fold` (foldArg 1). For the codex-hooks owner. **Resolved (session U):** generator override makes it `fold` (foldArg 1); `fight-sequencer.ts` folds.

## From item 2.2 (targeting, session O)
Marked in `web/packages/engine/src/rules/targeting.ts` and `src/validate/shoot.ts`.

24. D-TGT-1 `explain_target_ineligibility` does not mirror `get_eligible_targets`: it skips the Hunter-profile filter (04.01.03) and the 11e [CLOSE-QUARTERS]-as-[PISTOL] relaxation in engagement, and measures from every actor model rather than weapon bearers. It can answer "" for a target the list refuses, or a reason for one it accepts (the overlay invariant the Godot test checks holds only on its boards).
25. D-TGT-2 `get_eligible_targets`, `explain_target_ineligibility`, `validate_shoot` and `big_guns_never_tire_penalty_applies` gate Pistols / Big Guns Never Tire on the *flag* `flags.in_engagement` (set by the phases), not on the engagement geometry the 11e shooting types (`is_unit_engaged`) use. Suspected: the two can disagree within a phase.
26. D-TGT-3 The 10e "cannot target enemies within engagement range of friendly units" gate (`_is_target_in_friendly_engagement`, non-MONSTER/VEHICLE targets) is still applied at 11e by `get_eligible_targets` / `explain` / `validate_shoot`, beside the 11e 17.03 rule in the shooting types' `target_allowed`. Suspected (redundant or stricter than 11e).
27. D-VS-1 `validate_shoot` still enforces the MA-25 per-model Pistol exclusivity (10e wording) at 11e, while ShootingPhase's ASSIGN_TARGET copy of the rule is gated to edition < 11. Suspected.

Not copied (cache behaviour, not a rule): Godot's LoS memo keys positions with `"%s" % Vector2` (limited precision), so two nearly equal positions can share a cached verdict; the TS memo keys exact numbers.

Hook-site finding (for Phase 3, not a Godot defect): `AssaultShooting._sw11e_assault` calls only `SWArmyRules11e.ranged_attacks_have_assault`, while `EffectPrimitives.has_effect_advance_and_shoot` ORs four implementations (OrkDetachments11e, SWArmyRules11e, SWAbilities11e, SMAbilitiesC). The TS hook `ranged_attacks_have_assault` is one `any` over all four, so at the Assault-type site TS is more permissive when only SWAbilities11e / SMAbilitiesC grant [ASSAULT]. No recorded oracle state hits this (Orks / Custodes only).

## From item 3.1 / 3.2-3.3 setup hooks (codex foundations, session U)
Codes as in the TS source comments (`GODOT DEFECT U<n>`).
- **U1** Codex dice helpers fall back to the unseeded global `randi_range` when `RulesEngine.make_rng()` is unavailable (`OrkAbilities11e.gd:354-356`, `CustodesCommon.gd:364`, `SWCommon.gd:368`; port-inventory §6 N3). **Not copyable**: the engine always injects an RNG and a missing one throws (`codex/common.ts` `needRng`).
- **U2** `OrkCodexCommon.is_on_battlefield` does not require a model with a position; `CustodesCommon` / `SWCommon.is_on_battlefield` do. A deployed unit always has positions, so latent. Copied per codex (`codex/common.ts` `isOnBattlefield` / `isOnBattlefieldPlaced`, `ORK_COMMON` / `CUSTODES_COMMON`).
- **U3** The two ability-name folds differ: `OrkAbilities11e.fold` also drops backticks and turns `…` into a space; `CustodesAbilities.fold` does not. Latent (no shipped ability name has either). Copied per codex (`codex/orks/abilities.ts` `fold`, `codex/custodes/index.ts` `fold`).
- Registry kinds fixed for session Q's findings (not Godot defects): `unit_fnp` / `fnp_vs` / `fnp_vs_mortal` are `min_positive` (`RulesEngine._better_fnp`, RulesEngine.gd:16766), `allocated_damage` is `pipe` (Custodes then SM on the returned damage, RulesEngine.gd:3740-3747). See `OVERRIDES` in `web/packages/engine/scripts/gen-codex-hooks.ts`.

## From item 2.8 (stratagems / windows, session S)
Codes are the ones in the TS source comments (`GODOT DEFECT D-STRAT-<n>`).
- **D-STRAT-1** `StratagemManager.can_use_stratagem`: the INSANE BRAVERY battle-shock exemptions (target and P3-93 source unit) compare the literal 10e id `insane_bravery` after `_resolve_core_id` turned it into `insane_bravery_11e`, so at 11e INSANE BRAVERY cannot target (or be used by) a battle-shocked unit. Confirmed in Godot 4.4.1 at edition 11 (`can_use_stratagem(1, "insane_bravery", <battle-shocked unit>)` -> "Battle-shocked units cannot be targeted by Stratagems") (`validate.ts`).
- **D-STRAT-2** `execute_tank_shock`: validates `tank_shock` as the 11e CRUSHING IMPACT, but pays the retired 10e TANK SHOCK cost and records the use under `tank_shock`, so 15.01's once-per-phase check (keyed on `crushing_impact`) never sees it; `execute_grenade` was fixed for the same bug (records the resolved id) (`core/charge-fight.ts`). Traced in the code, not run.
- **D-STRAT-3** `_apply_stratagem_effects`: an 11e CRUSHING IMPACT whose T dice deal no mortal wounds (empty diffs) falls through to the 10e Bully Boyz sweep case `CRUSHING IMPACT` and rolls again (`resolve_krunchin_descent`). Routed to an unported continuation (2.4) in `apply.ts`; the defect must be kept when 2.4 lands. Traced, not run.
- **D-STRAT-4** `execute_grenade`: validated and recorded as EXPLOSIVES, but paid with the 10e GRENADE entry's `cp_cost` and logged / tracked (active effect, signal) as `grenade` (`core/shooting-command.ts`; same cost today). Traced, not run.

## From item 2.6 (attack pipeline, session X)
Marked `GODOT DEFECT X<n>` in `web/packages/engine/src/attack/`. Each is reproduced by the 11e goldens (Godot's real output).

28. **X1** The auto ranged copy (`_resolve_assignment`, RulesEngine.gd:4403) never applies XENOS HUNTER (+1 to hit vs a target without IMPERIUM / CHAOS); the staged copy (`_resolve_assignment_hits`) and melee do. AI / fast-roll shooting and interactive shooting differ for a Xenos Hunter unit. `src/attack/ranged.ts` (`path` branch).
29. **X2** `resolve_overwatch_shooting` / `_resolve_overwatch_assignment` (FIRE OVERWATCH fallback, CALL DAT DAKKA?) computes `wound_modifier` (Hardy Bioniks, S>T, 'Ard as Nails, Hulking Brutes, Custodes ±1) and reports it in the dice block but never applies it to the wound rolls. `src/attack/overwatch.ts`.
30. **X3** The same path resolves damage the 10e way at 11e: no 05.03 allocation groups, no FNP, no [DEVASTATING WOUNDS] / [LETHAL HITS] / [SUSTAINED HITS] (hits are compared to a raw 6 / BS, no evaluate_hit_roll), one save roll per wound, 10e cover. The 11e snap shot (`build_snap_assignments_11e` + `resolve_shoot`) is the rules-correct path.
31. **X4** `_resolve_melee_assignment_hits` AVENGE THE FALLEN Below-Half-strength variant reads the LIVE `GameState.is_below_half_strength_combined`, not the board it resolves (snapshot/live mismatch, rules-engine §2.1 item 8). The port reads `env.state`.
32. **X5** `prepare_save_resolution` / `_resolve_overwatch_assignment` still compute the 10e `has_cover` (`_check_model_has_cover` → `check_benefit_of_cover`), which reads `board.terrain_features` — a key game states do not have (terrain is under `board.board`), so `model_save_profiles[].has_cover` is effect-cover only in a game. 11e saves ignore it (display flag). Suspected.
33. **X6** Swing-back (`_resolve_swing_back_before_remove`, :13444) revives the dying models, then sets `alive = false` and `flags.fought_this_phase = true` in the passed board without diffs (H8): the flag never reaches the game state through the action's changes. Copied (the port writes the board in place too).
34. **X7** The auto ranged log's "MELTA +X damage" condition (`ar_melta_wounds_remaining < wounds_caused`) is a 10e leftover: at 11e the melta budget is spent inside the allocation path, so the line shows only when some firing models were outside half range. Cosmetic.

Hook-registry findings (for the codex-hooks owner, not Godot defects):
- `anti_threshold` (OrkEnhancements11e) has generated neutral 0 ("ASSUMED"); Godot's codex-free value is 6 and the call sites take `mini(threshold, anti_threshold(...))`, so a neutral 0 would make every wound critical. The attack paths use 6 when no implementation is registered (`ork11eAntiThreshold`). The neutral should be 6.
- `apply_hit_bits` / `apply_wound_bits` merge `_cus11e_codex()`, `_sw11e_codex()` and `_sm11e_codex()` implementations whose Godot signatures differ (Custodes melee wound bits also take strength / toughness, hit bits take `board`); the hook signature carries `[bits, attacker, target, is_melee, ledger]` only.
- `allocated_damage` is `first`, but Godot applies Praesidium Shield (CustodesAbilities) and Refuse to Yield (SMAbilitiesB) one after the other (`_resolve_overwatch_assignment`, `_apply_saves_via_allocation_11e`): both can modify one attack.
- `magna_pick_index` is `sum` (neutral 0); it returns a die index, so a registered implementation must return the index (the call sites read it only when a single-die re-roll source is active, and throw `UnportedRuleError` when none is registered).

## From item 2.13 (Shooting phase, session Y4)
Marked `GODOT DEFECT (copied, Y4-<n>)` in `web/packages/engine/src/phases/shooting/` (or listed here where the behaviour is simply ported as is). Y4-1 is reproduced by every codex-free bundle; the others are traced, not run.

- **Y4-1** `OrkAbilities11e.after_unit_shot` (called from `_ork11e_run_post_shot_windows` for EVERY army) draws `RulesEngine.make_rng()` (the shared test-seed counter) before its Ork checks whenever the shooter is the active player's. Every SHOOT of every codex-free game advances the counter by one extra seed. The phase makes the draw itself while no `after_unit_shot` codex body is registered (`phase.ts` `ork11eRunPostShotWindows`); the Ork body (Z1) must keep the draw.
- **Y4-2** `_resolve_next_weapon` / `_finish_weapon_resolution` "remaining targets destroyed" branches set `has_shot` without the 13.09 HIDDEN `last_shot_idx` stamp the other completions add (`interactive.ts`).
- **Y4-3** The sequential path drops `hazardous_weapons` for a weapon that caused no wounds: its [HAZARDOUS] check never runs (only the saves path resolves `pending_hazardous_weapons`) (`interactive.ts` `finishWeaponResolution`).
- **Y4-4** `ShootingPhase.execute_action` runs the kill scan AFTER `BasePhase.execute_action` returned, i.e. after action_taken AND after the completion check: a SHOOT that ends the phase credits its kills (MissionManager / secondary report / Deadly Demise) after the transition into CHARGE. Reproduced (the bundles record the kill credit at the next hash point); ported through the new `PhaseHandler.afterAction` hook.
- **Y4-5** `_auto_roll_saves_11e` calls `CharacterAttachmentManager.check_bodyguard_destroyed` on the LIVE state while the batch's casualties are only on the working board, so a bodyguard wiped by the AI's auto-saves is not detached there (copied).
- **Y4-6** `_fd_numeric_rank` (Firing Deck weapon pick) ranks the already-averaged damage int, not the dice string its comment describes (D6 ranks 4, D3 ranks 2) (`firing-deck.ts`).
- **Y4-7** `FiringDeckDialog` capacity counts selections, not slot cost (MEGA ARMOUR costs 1 there, 2 in the auto plan); the dialog is unreachable (`_compute_firing_deck_plan` always answers `auto`) — `FIRING_DECK_SELECT` copies the dialog.
- **Y4-8** `validate_loaded_state` reads `assignment.target_unit_id` with attribute syntax (runtime error when the key is missing); the port reads "".
- **Y4-9** `get_available_actions` can list COMPLETE_SHOOTING_FOR_UNIT twice (sequential/fast done and `phase == awaiting_confirmation`) (`queries.ts`).
- **Y4-10** The 10e mission actions (Scorched Earth BURN_OBJECTIVE, The Ritual, Terraform) call six MissionManager functions that do not exist in Godot (`get_burnable_objectives_for_unit`, `register_burn_action`, `get_ritual_objectives_for_unit`, `register_ritual_action`, `get_terraformable_objectives_for_unit`, `register_terraform_action`): only `is_*_mission` exist. On those missions Godot hits "Nonexistent function"; the port raises UnportedRuleError (`actions-11e.ts`). Inferred from grep, not run.
- **Y4-11** `_clear_phase_flags` / `_clear_stratagem_phase_flags` / `_compute_engagement_flags` / `FactionAbilityManager.clear_try_dat_flags` write the live GameState without diffs (ISS-024 made `game_state_snapshot` live); the port emits the same writes as diffs at the same points.
- **Y4-12** `ShootingController._show_range_indicators` / `_highlight_enemies_by_range` (preview `rangeBands`): a range-only verdict — no LoS, no codex Range bonus, no Lone Operative / Psychic Veil, no attached-unit grouping; the minimum distance is taken only over the shooter models scanned before the first one in range (`src/preview/shooting.ts`).
