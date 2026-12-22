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

## From item 2.7 (movement and fight rules, session R)
Codes are the ones in the TS source comments (`GODOT DEFECT R<n>`).
- **R1** `FightPhase._fight_pivot_cost_for_model` (FightPhase.gd:6366) charges the 10e 2" pivot cost (non-round base; >32 mm flying-stem VEHICLE) on pile-in / consolidation moves at 11e; the Movement phase rotates for free at 11e (`get_pivot_value_for_unit` returns 0). 11e has no pivot cost. Copied in `src/rules/movement.ts` `fightPivotCostForModel` / `fightEffectiveMoveCap`.
- **R2** `Measurement.distance_polyline_px` sums only `Vector2` points, so `RulesEngine.validate_charge_paths` measures 0" for a path given as `[x, y]` arrays (every network / AI / replay payload) and never rejects it on distance. Copied in `src/rules/charge.ts` (`{x, y}` stands for a Vector2, an array for an Array). Live game: the Charge phase's own copy (`ChargePhase._validate_charge_movement_constraints`, item 2.14) calls the same `distance_polyline_inches` on the payload paths without converting them, and the recorded AI `APPLY_CHARGE_MOVE` payloads carry `[x, y]` arrays — so the live distance check is probably skipped too (read in the code, NOT run). Item 2.14 should confirm with a Godot run before copying.
- **R3** (test only) `40k/tests/test_b2b_rules_standalone_check.gd` asserts "could close but didn't is flagged" / "error mentions within 1" FAIL in Godot at 11e (run 2026-12-22): they expect the 10e 1" band, while 11e engagement range is 2". The TS port asserts Godot's actual verdict. Fix: update the Godot test.
- **R4** `ConsolidationMove.after_moving_conditions` in objective mode with no objective selected (`objective == ""`) calls `MissionManager.model_in_objective_range(model, {})`, which raises a script error (`objective.position`, MissionManager.gd:486) and yields false ("unit must be within range…"). The TS port answers false without an error.
- **R5** (not copied, hook registry) `ChargeMove11e.eligible` checks only `CustodesAbilities.blocks_charge` (MOBILE HUNTER); `RulesEngine.eligible_to_charge` also checks `SMAbilitiesC.blocks_charge` (PURGATION RUN). The codex hook registry merges both into one `blocks_charge` hook, so the TS template blocks on PURGATION RUN too. Godot defect: PURGATION RUN does not stop an 11e charge declaration. Decide in Phase 3 (SM).
- **R6** (not copied, hook registry) `FightSequencer.selectable_units` threads the candidates through `CustodesCodex11e.restrict_fight_candidates` then `SMCodex11e.restrict_fight_candidates` (a filter chain); the generated hook is `concat` with neutral `[]`. `src/rules/fight-sequencer.ts` consults it only when an implementation is registered; the hook kind should be `fold` (foldArg 1). For the codex-hooks owner.
