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

## From item 2.2 (targeting, session O)
Marked in `web/packages/engine/src/rules/targeting.ts` and `src/validate/shoot.ts`.

9. D-TGT-1 `explain_target_ineligibility` does not mirror `get_eligible_targets`: it skips the Hunter-profile filter (04.01.03) and the 11e [CLOSE-QUARTERS]-as-[PISTOL] relaxation in engagement, and measures from every actor model rather than weapon bearers. It can answer "" for a target the list refuses, or a reason for one it accepts (the overlay invariant the Godot test checks holds only on its boards).
10. D-TGT-2 `get_eligible_targets`, `explain_target_ineligibility`, `validate_shoot` and `big_guns_never_tire_penalty_applies` gate Pistols / Big Guns Never Tire on the *flag* `flags.in_engagement` (set by the phases), not on the engagement geometry the 11e shooting types (`is_unit_engaged`) use. Suspected: the two can disagree within a phase.
11. D-TGT-3 The 10e "cannot target enemies within engagement range of friendly units" gate (`_is_target_in_friendly_engagement`, non-MONSTER/VEHICLE targets) is still applied at 11e by `get_eligible_targets` / `explain` / `validate_shoot`, beside the 11e 17.03 rule in the shooting types' `target_allowed`. Suspected (redundant or stricter than 11e).
12. D-VS-1 `validate_shoot` still enforces the MA-25 per-model Pistol exclusivity (10e wording) at 11e, while ShootingPhase's ASSIGN_TARGET copy of the rule is gated to edition < 11. Suspected.

Not copied (cache behaviour, not a rule): Godot's LoS memo keys positions with `"%s" % Vector2` (limited precision), so two nearly equal positions can share a cached verdict; the TS memo keys exact numbers.

Hook-site finding (for Phase 3, not a Godot defect): `AssaultShooting._sw11e_assault` calls only `SWArmyRules11e.ranged_attacks_have_assault`, while `EffectPrimitives.has_effect_advance_and_shoot` ORs four implementations (OrkDetachments11e, SWArmyRules11e, SWAbilities11e, SMAbilitiesC). The TS hook `ranged_attacks_have_assault` is one `any` over all four, so at the Assault-type site TS is more permissive when only SWAbilities11e / SMAbilitiesC grant [ASSAULT]. No recorded oracle state hits this (Orks / Custodes only).
