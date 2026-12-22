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
