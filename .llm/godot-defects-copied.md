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

## From item 2.4 (allocation / damage chain, session Q)
9. D-DMG-1 `apply_mortal_wounds` / `_apply_damage_to_unit_pool` (RulesEngine.gd:16450, :16870): mortal wounds go to any wounded model first, then the lowest index (or the AI's casualty order) — a CHARACTER model can be hit before the bodyguard, against 06.02. `apply_mortal_wounds_to_unit` uses the 06.02 order. Reached by Deadly Demise, emergency-disembark hazards and stratagem mortal wounds. `src/damage/mortal-wounds.ts`.
10. D-DMG-2 Melta budget: `resolve_allocation_batch_11e` (:4146) spreads the melta bonus over `wounds_to_save` only; the auto-resolve path (:5642) over every wound including devastating crits. `src/damage/allocation-11e.ts`.
11. D-DMG-3 CAREEN! (`resolve_deadly_demise`, RulesEngine.gd:16978): the destroyed unit's models are moved and the CAREEN! flags erased in the passed board in place (GameState.state on the phase path) with no diff — undo, replays and the network peer miss them. The TS port reports them as diffs (`careenWrites`; the kill scan includes them). `src/damage/deadly-demise.ts`.
12. D-DMG-4 Kill scan once-per-phase guard (ShootingPhase vs FightPhase, destruction-copies-diff.md D1): Shooting re-reports a unit that came back alive, Fight does not; the rules have no once-per-phase limit. Ported as `forgetRevived`. `src/damage/destruction.ts`.
