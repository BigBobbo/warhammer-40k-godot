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

## From item 2.8 (stratagems / windows, session S)
9. `StratagemManager.can_use_stratagem`: the INSANE BRAVERY battle-shock exemptions (target and P3-93 source unit) compare the literal 10e id `insane_bravery` after `_resolve_core_id` turned it into `insane_bravery_11e`, so at 11e INSANE BRAVERY cannot target (or be used by) a battle-shocked unit. Confirmed in Godot 4.4.1 at edition 11 (`can_use_stratagem(1, "insane_bravery", <battle-shocked unit>)` -> "Battle-shocked units cannot be targeted by Stratagems") (`validate.ts`).
10. `execute_tank_shock`: validates `tank_shock` as the 11e CRUSHING IMPACT, but pays the retired 10e TANK SHOCK cost and records the use under `tank_shock`, so 15.01's once-per-phase check (keyed on `crushing_impact`) never sees it; `execute_grenade` was fixed for the same bug (records the resolved id) (`core/charge-fight.ts`). Traced in the code, not run.
11. `_apply_stratagem_effects`: an 11e CRUSHING IMPACT whose T dice deal no mortal wounds (empty diffs) falls through to the 10e Bully Boyz sweep case `CRUSHING IMPACT` and rolls again (`resolve_krunchin_descent`). Routed to an unported continuation (2.4) in `apply.ts`; the defect must be kept when 2.4 lands. Traced, not run.
12. `execute_grenade`: validated and recorded as EXPLOSIVES, but paid with the 10e GRENADE entry's `cp_cost` and logged / tracked (active effect, signal) as `grenade` (`core/shooting-command.ts`; same cost today). Traced, not run.
