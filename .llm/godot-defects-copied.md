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

## From item 2.14 (charge phase, session Y5)
Codes are the ones in the TS source comments (`GODOT DEFECT Y5-<n>`) or the defect named.
- **R2 (session R) confirmed for the live validator.** `ChargePhase._validate_charge_movement_constraints` calls `Measurement.distance_polyline_inches` on the payload paths unconverted; run in Godot 4.4.1 (2026-12-22): `distance_polyline_inches([[0,0],[400,0]]) == 0.0`, `([Vector2(0,0), Vector2(400,0)]) == 10.0`. Every AI / network / replay `APPLY_CHARGE_MOVE` sends `[x, y]` arrays, so the live charge distance cap is never applied to them. Copied in `src/rules/charge.ts` `validateChargeMovementConstraints` (the terrain penalty IS applied: `_calculate_path_terrain_penalty` converts arrays).
- **Y5-1** `_validate_apply_charge_move` writes the 11e post-roll target selection (`charge_data.targets = sel_targets`) into `pending_charges` during VALIDATION (ChargePhase.gd:457): a validate-only call (AIPlayer's fallback validation, a UI pre-check) changes the pending charge. The TS validation is read-only; process re-applies the same selection before validating again (same result for every validate+process pair). Not copied.
- **Y5-2** `APPLY_CHARGE_MOVE` is accepted while a Command Re-roll / ability re-roll decision is pending (`_validate_apply_charge_move` checks only `distance`), so a move can be made with the dice the player is still deciding to re-roll; the decision then re-rolls a charge that already moved. Copied (`src/phases/charge/phase.ts`).
- **Y5-3** The deferred objective recompute after a charge move (`MissionManager.call_deferred("check_all_objectives", false)`, ChargePhase.gd:1498) lands after the move's recorded hash point (next frame); recorded games show its writes in the NEXT action (cf_g02 #361, cf_g06 #309/#749: `COMPLETE_UNIT_CHARGE` carries `objective_control_state`). Copied as a pending flag consumed at the start of the next Charge action (`_deferred_objective_check`).
- **Y5-4** (oracle gap, not a rule) An action that completes the phase inside `process_action` is never recorded: `PhaseManager.transition_to_phase` disconnects the outgoing instance's `action_taken` (PhaseManager.gd:126-130) before `BasePhase.execute_action` emits it. In the four codex-free games 40 CHARGE completions were unrecorded (17 END_CHARGE, 17 DECLINE_HEROIC_INTERVENTION, 6 ABORT_HEROIC_INTERVENTION_MOVE); the same holds for END_MOVEMENT etc. The replayer dispatches the action `PhaseHandler.unrecordedCompletion` infers (`src/replay/replayer.ts`). Fix in Godot: emit `action_taken` before the transition, or record from PhaseManager.
- **D-STRAT-2 (session S) reached from the phase:** `CRUSHING IMPACT` offered after a VEHICLE charge move is executed through `execute_tank_shock` (10e cost, recorded as `tank_shock`).

Hook-registry findings (for the codex-hooks owner, not Godot defects):
- `charge_roll_modifier` (CustodesCodex11e) is `sum` with neutral 0 ("ASSUMED"), but Godot's call returns the NEW bonus (`charge_bonus = charge_roll_modifier(unit, charge_bonus)`): the codex-free value is the bonus passed in. The phase calls it only when an implementation is registered.
- `charge_roll_bonus` merges implementations with different signatures: CustodesDetachments / SWDetachments11e / SMDetachmentsB take the unit dict and return an int; `OrkAbilities11e.charge_roll_bonus(unit_id)` takes the id and returns `{bonus, sources}` (ChargePhase.gd:826). The phase passes the unit dict once and sums.
- `roll_bonus` is `first`, but the Charge phase ADDS SMAbilitiesC's and SMAbilitiesA's bonus (ChargePhase.gd:838-846, two calls); `fervour_bonus` (`first`, neutral not derived) is called with `{bonus: 0}` as the codex-free value.
- `charge_reroll_source` covers every registered source; `FactionAbilityManager.unit_has_detachment_charge_reroll` asks only OrkDetachments11e, CustodesDetachments, SWDetachments11e, SMDetachmentsA, and `_get_charge_reroll_ability_name` adds CustodesAbilities, SMAbilitiesC (EffectPrimitives already covers those via `has_effect_reroll_charge`).

## From item 3.2 (Orks, non-stratagem; session Z1)
Codes as in the TS source comments (`GODOT DEFECT Z1-<letter><n>`: E enhancements, A abilities, D detachments, P phase code).
- **Z1-E1** `_wimp_kickaz_units` takes its unit list from the passed `board`, but `OrkAbilities11e._units_engaged` reads live GameState positions (`OrkEnhancements11e.gd:947`, `OrkAbilities11e.gd:906`): a hypothetical FallBackMove board is not what the engagement test sees. Copied (`codex/orks/enhancements.ts`).
- **Z1-E2** `OrkEnhancements11e._apply_use` calls `Ab._rng()` (RulesEngine.make_rng) for every slug (`:1301`), so the shared test-seed counter ticks even for the three activated enhancements that roll no dice. Copied (the counter scheme is the parity contract).
- **Z1-A1** `OrkAbilities11e._madcap_effect` resolves the unit's loadout in place on the live unit (lazy loadout stamping into hashed state, port-inventory §6 N17). Not copyable as a write: resolved on a copy, which reads the same weapon ids (`codex/orks/abilities-helpers.ts`).
- **Z1-D1** `OrkDetachments11e._rng(rng_seed)` ignores the action's seed and calls `RulesEngine.make_rng()` (shared test-seed counter). Copied (`codex/orks/detachments.ts`).
- **Z1-D2** Supa-glowy Fing's `OrkEnhancements11e.on_targets_confirmed` writes state in place and returns nothing (called from `OrkDetachments11e.ug_on_targets_confirmed`); the port returns that write at the head of `ug_on_targets_confirmed`'s diffs (same final state).
- **Z1-D3** `OrkDetachments11e.mortal_wounds_to_unit` hands the FNP RNG only to the first component of an Attached unit, so FNP is rolled only for it. Copied.
- Latent, not copied: `OrkDetachments11e.on_phase_end` applies `_finish_ug`'s diffs twice (idempotent sets); the port returns them once.
- Framework (not a Godot defect): `stratagems/offers.ts` concatenated every codex `window_offers` implementation in registration order at both sites. Godot's `get_window_offers` (StratagemManager.gd:1734-1743) PREPENDS each detachment module's list in turn (Ork, Custodes, SW, SM A, SM B: the last module's offers come first) and only `get_all_window_offers` (:1756-1768) appends the datasheet-ability modules' offers; the hook name is shared by both and by CustodesKatah. Both sites now consult their own scripts (`CodexHooks.concatOf`) in Godot's order.
- Framework (not a Godot defect): `stratagems/use.ts` returned codex `use` / `use_rule_offer` diffs without applying them, while Godot's codex modules apply them in place before returning; the port now applies them as a 'mid_action' batch (the window result still carries them).
- Hook-registry findings above (session X) resolved in `scripts/gen-codex-hooks.ts` OVERRIDES with Godot evidence: `anti_threshold` first/neutral 6; `apply_hit_bits` / `apply_wound_bits` SM/SW parameter order with Custodes' extra arguments trailing, and every attack site folds over its own Godot subset (`CodexHooks.foldOf`: ranged hit Custodes+SM, ranged wound SW+SM, melee all three — the single fold over every registered impl would have run Custodes' wound bits on the ranged path and SW's hit bits on the ranged path); `magna_pick_index` first/neutral -1. Also `apply_list_build` gains Ork's `detachment` argument; `validate_army` / `rapid_fire_grant` notes (per-script sites, `maxi` at the site).

## From item 2.11 (Command phase, session Y2)
Marked `GODOT DEFECT Y2-<n>` in `web/packages/engine/src/phases/command/`.

35. **Y2-1** A failed battle-shock test paused for a Command Re-roll decision (`_awaiting_reroll_decision`) does not block other actions: `validate_action` accepts END_COMMAND (and other tests) meanwhile. END_COMMAND's auto-resolve then rolls the paused unit's test AGAIN (it is not in `_units_tested` yet) — a free re-roll — and leaves the pause flags set on a dead phase. The AI always answers the pause first, so no recording reaches it. `src/phases/command/phase.ts` (`validateCommand`).
36. **Y2-2** `_apply_insane_bravery` appends to `_units_tested` / `_units_auto_passed` without the duplicate check the other paths use, and reports the raw `meta.stats.leadership` instead of the effective Leadership (`_get_effective_leadership`) in its phase-log entry and result. Display only. `src/phases/command/battle-shock.ts`.
37. **Y2-3** At 11e the Command phase still dispatches USE_NEW_ORDERS (and offers it in `get_available_actions`) through the 10e `new_orders` stratagem, which StratagemManager refuses at 11e ("NEW ORDERS was retired"): the action is dead at 11e; the 11e 1CP swap is REPLACE_SECONDARY_MISSION. Behaviour copied (refused the same way).

## From item 3.3 (Custodes non-stratagem codex, session Z3)
Codes as in the TS source comments (`GODOT DEFECT Z3-<n>` / notes in `web/packages/engine/src/codex/custodes/`).
- **Z3-1** `CustodesDetachments.creeping_dread_units` (:819-869) writes the Creeping Dread flags straight into GameState (`gs.apply_state_changes`, no action result, no undo) before returning the ids; `battle_shock_roll_modifier` reads them. Copied: the hook keeps the `concat` ids shape and writes the flags into the live `env.state` the same way (`codex/custodes/index.ts` `creepingDreadUnitsNow`).
- **Z3-2** `CustodesDetachments._magna_used` / `CustodesEnhancements._orb_hits` are static ledgers the attack resolvers write mid-resolution (Magna Imperator consume, Auriferous Orb hit tally), outside any result and both hashes; the TS attack sites call `magna_imperator_consume` / `note_ranged_hits` with `each` and drop the returned diffs. The Custodes hook applies the ledger write to `env.state` at once (and returns it), matching Godot's immediate static write. Better long-term: the attack pipeline applies the ledger diffs (owner: attack pipeline).
- **Z3-3** `CustodesEnhancements.enh_key` / `CustodesDetachments.det_key` start with `replace(" ", " ")` — a plain-space no-op, so NBSP in a detachment / enhancement name is not normalised. The engine uses the data layer's one copy (`data/army/godot.ts` `detKey` / `enhKey`), which behaves the same. Latent.
- Site findings (not Godot defects, fixed at the TS sites with the Godot evidence): `window_offers` is one hook name for three Godot sites — `StratagemManager.get_window_offers` (*Detachments modules, each module's offers PREPENDED in turn, StratagemManager.gd:1735-1743), `get_all_window_offers` (+ *Abilities modules, :1757-1763), `BasePhase._window_offers_for` / `_queue_katah_reopen` (CustodesKatah, BasePhase.gd:661-675); the sites now call `CodexHooks.concatOf` with their own modules. `EffectPrimitives.get_effect_invuln / worsen_ap / minus_damage` read `defence_mods_now` from OrkAbilities11e AND CustodesAbilities (best / max, EffectPrimitives.gd:615-627, 745-751, 795-801); `first` stopped at the Ork module — the site now asks each module (`firstOf`). The codex `use` / `use_rule_offer` / `use_katah` bodies apply their own diffs in Godot; the TS sites (`stratagems/use.ts`, `engine/windows/queue.ts`) now apply the returned diffs once.

## From item 3.8 (Space Wolves codex stratagems, session Y5b)

- No Godot defect copied: SWCodex11e / SWCodexCombat / SWCodexMovement / SWCodexCommand
  match the goldens (`test/sw11e-stratagem-goldens.test.ts`) and the recorded windows
  of the replay-astartes bundles with no deviation kept on purpose.
- TS-port note (not a Godot defect): `SWCodexMovement._mobile_helps` (FENRISIAN FEROCITY AI)
  must read `TerrainManager.terrain_features` with their 13.06 fields; the mission-geometry
  conversion (`missions/util.ts stateTerrainPieces`: id / class / polygon only) makes every
  dense piece look non-solid, so the score was always 0. Fixed for SW (`terrainFeatures`,
  as Movement / Charge read it). The same read is in `space_marines/codex-b-action.ts`
  `mobileHelps` (UPSTOPPABLE ADVANCE AI): reported to its owner, not changed here.
