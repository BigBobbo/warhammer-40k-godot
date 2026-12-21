# Port inventory: rules engine

Scope: `40k/autoloads/RulesEngine.gd` and `40k/scripts/rules/**`. Read-only survey made 2026-12-21 for `.llm/web-migration-plan.md` (§2.3 engine rules, §3 oracles, §4 phases).
Line counts come from `wc -l`. Function sizes come from a start-to-next-declaration scan, so a few counts include trailing comments.

## 1. Summary

| File set | Files | Lines | Functions |
|---|---|---|---|
| `40k/autoloads/RulesEngine.gd` | 1 | **18,497** | 383 static funcs, plus inner classes `RNGService` (:550) and `_PreviewDie` (:18349) |
| `40k/scripts/rules/*.gd` | 13 | 3,601 | AbilityRegistry 292, ActionsManager 280, Allocation 399, AttackSequence 485, CasualtyPreference 774, FightSequencer 400, GameConstants 95, ModifierStack 186, ReactiveMove11e 504, ReplayVerifier 49, StateSchema 76, UnitAbilities 61 |
| `40k/scripts/rules/movetypes/*.gd` | 13 | 1,493 | MoveType 103, MoveTypes 32, Normal 32, Advance 44, FallBack 136, RemainStationary 24, ChargeMove11e 201, PileIn 168, Consolidation 314, Surge 115, Disembark 133, EmergencyDisembark 45, Ingress 146 |
| `40k/scripts/rules/shootingtypes/*.gd` | 6 | 427 | ShootingType 125, ShootingTypes 34, Normal 21, Assault 54, CloseQuarters 72, Indirect 65, Snap 56 |
| **Total** | **33** | **24,018** | |

**What it does.** RulesEngine is a stateless autoload (`extends Node`) of static functions. It holds the whole attack pipeline for 10e and 11e:
- shooting: interactive/staged, auto-resolve, overwatch/snap, and Command Re-roll;
- melee: interactive/staged, auto, and swing-back;
- hit/wound modifiers and re-rolls, weapon keywords, wound and save thresholds;
- 11e allocation groups, damage application, FNP, mortal and devastating wounds;
- Hazardous, Deadly Demise and transport destruction (emergency disembark);
- target eligibility, LoS and cover (memoised), charge validation, fight eligibility;
- the weapon catalog and loadout resolver, dice-notation parsing;
- a deterministic `preview_attack` forecast;
- about 780 lines of Codex hooks for Orks, Custodes, Space Marines and Space Wolves (10168-10950), plus more hooks called inline from the attack bodies.

Outputs are `{success, diffs|changes:[{op,path,value}], dice:[…], log_text, save_data…}`, which is already the §2.3 diff shape.

`scripts/rules/` holds the extracted 11e modules:
- `AttackSequence`: per-roll hit/wound evaluation, coherency, battle-shock;
- `Allocation`: 05.03/05.04 groups, MW/DW allocation;
- `CasualtyPreference`: the defender's auto casualty order;
- `ModifierStack`: the ±1 cap and BS/WS characteristic modifiers;
- `FightSequencer`: the 12.04 state machine;
- the move-type and shooting-type templates (03.01, 10.02);
- `ReactiveMove11e`, `ActionsManager` (16.xx), `AbilityRegistry`, `UnitAbilities`, `GameConstants`, `StateSchema`, `ReplayVerifier`.

**Overall coupling.** Most code is already `f(args, board, rng) -> diffs`. Purity is broken by six things:
- (a) about 40 `Engine.get_main_loop().root.get_node(...)` lookups (Measurement, RulesEngine, TerrainManager, MissionManager, CharacterAttachmentManager, AIPlayer, NetworkManager, SettingsService, DebugLogger, UnitAbilityManager);
- (b) direct autoload calls: `Measurement.` ×71, `FactionAbilityManager.` ×17, `EnhancedLineOfSight.` ×3, `GameState.` ×12 (mostly a "board empty → use live state" fallback);
- (c) about 35 `load("res://scripts/codex/...")` codex lookups (Space Marine, Custodes and Space Wolf code reached by path);
- (d) module-level static caches/registries;
- (e) in-place mutation of the passed `board` alongside the emitted diffs;
- (f) behaviour that branches on whether an autoload exists ("headless fallback" versus live).

No signals, no `await`, no timers and no file IO (other than script `load`) exist in this scope.

Purity classes used below: **pure** · **reads-state** (reads the passed `board`/unit dicts only) · **autoload-coupled** · **scene-tree/Node** · **signals** · **timers/frames** · **file/network IO**.
Effort: **S** < ~300 lines or mechanical · **M** 300–1,000 lines or moderate coupling · **L** > 1,000 lines or high parity risk.
Port targets are proposals under `web/packages/<pkg>/src/`. `engine/src/rng` and `engine/src/state` already exist; they are owned by other workers and only consumed here.

## 2. Per-file tables

### 2.1 `40k/autoloads/RulesEngine.gd` (18,497 lines), by area

| Area (key functions) | Lines | Purity | Dependencies | Port target | Phase | Effort | Notes |
|---|---|---|---|---|---|---|---|
| Header + legacy data: `LOADOUT_RESOLVER_VERSION`, `WEAPON_PROFILES` (debug/legacy weapon table), `UNIT_WEAPONS` | 1-548 | pure (data) | — | `data/src/weapons/legacy-profiles.ts` | 1 | S | `WEAPON_PROFILES` is consulted **first** by `get_weapon_profile` (:8766). Untyped ids (`boltgun`, `slugga`, `choppa`) shadow real datasheet weapons. `plasma_pistol` range is 120 "for debugging" (:45). Keep it as test-fixture data only |
| RNG: `class RNGService` (:550-592), `rng_for_action` (:603), `make_rng` (:624), `set_test_seed`/`get_test_seed` (:642-653) | 549-653 | scene-tree/Node (`make_rng` → NetworkManager), otherwise pure | Godot `RandomNumberGenerator`, NetworkManager.get_next_rng_seed, global `randi()` | Consume `engine/src/rng` (GodotRng). New `engine/src/rules/dice.ts` (`DiceService{rollD6,randiRange}`) | 1 | S | Bit-exact PCG32 already spiked. `rng_for_action` **writes** `payload.rng_seed` back into the action (:612-616). Remove the test-mode counter (`hash([seed,counter])`, :568) and the NetworkManager seed: every caller must pass a seeded service |
| Hit/wound roll modifiers: `apply_hit_modifiers` (:666, 66 lines), `_non_crit_hit_reroll_bits` (:734), `apply_wound_modifiers` (:760, 46 lines), enums `HitModifier` (:654) / `WoundModifier` (:748) | 653-805 | pure (+rng) | RNGService, EffectPrimitivesData flags, `has_lethal_hits`/`has_sustained_hits` | `engine/src/rules/modifiers.ts` | 2 | S | Bitmask enums become string-union flags or a `const` object (no TS `enum`). Re-roll-before-modifier order and the ±1 cap must be bit-identical (dice consumption order) |
| Shooting entry points: `resolve_shoot` (:806, auto), `resolve_shoot_until_wounds` (:894), staged `resolve_shoot_hits` (:989) / `resolve_shoot_wounds` (:1033) | 806-1065 | reads-state + **mutates board** | `_resolve_assignment*`, AttackSequence.gather_identical_attacks, hazardous, one-shot, `_apply_diff_to_board` | `engine/src/rules/attack/ranged.ts` | 2.4 | M | Each falls back to `make_rng()` if no rng is passed (24 such sites file-wide). 11e gathers identical attacks (:836-857), which changes RNG order. One-shot/Grot Shields/overwatch diffs are applied to the passed `board` in place (:888, :949, :969, :1054, :1334, :5235) |
| Command Re-roll: `staged_die_already_rerolled` (:1066), `reroll_hit_die` (:1072), `reroll_wound_die` (:1157) | 1066-1258 | reads-state (+rng) | AttackSequence, codex (Dakkastorm) | `engine/src/rules/attack/reroll.ts` | 2.4 | S | Operates on `hit_context`/`wound_context`, a pause state that must be serialisable (§3) |
| Overwatch / 11e snap shooting: `resolve_overwatch_shooting` (:1259), `_build_overwatch_weapon_assignments` (:1350), `_snap_*` helpers (:1399-1625), `snap_shooting_targets_11e` (:1475), `build_snap_assignments_11e` (:1626), `_resolve_overwatch_assignment` (:1693, **397 lines**) | 1259-2089 | autoload-coupled + scene-tree | Measurement, UnitAbilityManager node (:1521), Custodes/SM codex via `load` (:1531, :1555-1557, :1924), EffectPrimitives | `engine/src/rules/attack/overwatch.ts` | 2.5 (overwatch is charge/movement-triggered) | M | `_resolve_overwatch_assignment` is a fourth copy of the hit→wound→save body. Port it as a parameterisation of the ranged pipeline, not a copy |
| `_apply_diff_to_board` (:2090), `_hit_threshold_display` (:2130) | 2090-2161 | pure (mutates arg) | — | `engine/src/core/diff.ts` (shared with apply) | 1 | S | Duplicates PhaseManager's diff apply. Use one implementation. The display string's "digit-free suffix" is parsed back by `String.to_int()` consumers (:2124) |
| **Staged ranged attack**: `_resolve_assignment_until_wounds` (:2162), `_resolve_assignment_hits` (:2180, **910 lines**), `_resolve_assignment_wounds` (:3090, **531 lines**) | 2162-3620 | autoload-coupled | ModifierStack (:2739), ModifierLedger (172 refs), EffectPrimitivesData, FactionAbilityManager (:2923-2938), TerrainManager node (:2772), Measurement, ~160 codex refs, AttackSequence | `engine/src/rules/attack/ranged-hits.ts`, `ranged-wounds.ts` | 2.4 (core) + 3 (hooks) | **L** | The interactive/networked path. Produces `hit_context`/`wound_context`/`save_data` blobs. Faction rules are interleaved line-by-line, so they need a hook interface (§6) |
| 11e allocation bridge + special damage: `lethal_hits_auto_wound_11e` (:3621), `_apply_saves_via_allocation_11e` (:3645, 219 lines), `resolve_explosives_11e` (:3864), `resolve_crushing_impact_11e` (:3888), `resolve_krunchin_descent` (:3928), precision groups (:3978-4056), `_materialize_allocation_11e` (:4057), `resolve_allocation_batch_11e` (:4109), `normalize_allocation_11e_dice` (:4205), attached-unit helpers `attached_unit_target_id`… `_build_attached_allocation_unit_11e` (:4263-4398) | 3621-4398 | reads-state + scene-tree (TerrainManager :4002) + **mutates board** (:4069 `current_wounds`) | Allocation, CasualtyPreference, EnhancedLineOfSight, CharacterAttachmentManager semantics, rng | `engine/src/rules/allocation-11e.ts`, `engine/src/rules/attached.ts` | 2.4 | M | `resolve_allocation_batch_11e` is called by ShootingPhase:3777 with `RulesEngine.make_rng()` (unseeded in an action path) |
| **Auto-resolve ranged monolith**: `_resolve_assignment` (:4399, **1,647 lines**) | 4399-6045 | autoload-coupled | Same as the staged path plus `_apply_saves_via_allocation_11e`, `CasualtyPreference.engine_auto_preference` (:5702, :5825) | `engine/src/rules/attack/ranged.ts` (`resolveAssignmentAuto`) | 2.4 | **L** | Largely duplicates `_resolve_assignment_hits` + `_resolve_assignment_wounds` (separately maintained copies, e.g. :2346 ≡ :4550, :2772 ≡ :4959, :1924 ≡ :5625 ≡ :15741). Port **one** pipeline with a "pause points" option, then prove it against both Godot paths |
| `validate_shoot` (:6046, 215 lines) | 6046-6260 | autoload-coupled | FactionAbilityManager (adrenaline junkies, detachment assault :6082-6124), SMCodexB via `load` (:6114), shooting types | `engine/src/rules/validate/shoot.ts` | 2.4 | M | |
| Thresholds and stats: `_calculate_wound_threshold` (:6261), `_get_attached_unit_toughness` (:6272), `_unit_highest_toughness`, `get_ded_glowy_ammo_toughness_penalty` (:6310), `unit_has_waaagh_banner_lethal_hits` (:6407), `_calculate_save_needed` (:6487), `_snap_critical_hit_threshold_11e`, `_indirect_*`, `_stamp_shooting_type` (:6576) | 6261-6606 | reads-state, some autoload (Measurement, FactionAbilityManager.is_waaagh_active_for_unit :6413) | AttackSequence, GameConstants | `engine/src/rules/thresholds.ts`; Ork bits → `engine/src/codex/orks/` | 2.4 / 3 | S | |
| LoS / sight / cover: `_has_los_to_target_unit` (:6607), `unit_sight_line` (:6641), ranges (:6693-6741), `_check_target_visibility` (:6742), **LoS memo** (:6818-6848), `_check_line_of_sight` (:6849), legacy LoS (:6866), `_segment_intersects_polygon` (:6910), `_point_in_polygon` (:6947), `check_benefit_of_cover` (:6975), `check_unit_has_cover` (:7005), `_segment_rect_intersection` (:7044), `_check_model_has_cover` (:7072), `_get_model_position` (:7117) | 6607-7136 | autoload-coupled + scene-tree (TerrainManager hidden models :6667, :6791) + static cache | EnhancedLineOfSight.check_enhanced_visibility / block_point_for_line, Measurement, TerrainManager.hidden_model_visible_to / detection_range_inches_for | `engine/src/geometry/los.ts`, `engine/src/geometry/cover.ts` (merge with calc `sight.mjs`) | 1 (geometry) + 2.4 | M | Memo keyed by `"%s" % Vector2` strings and by terrain-array **reference identity** (`is_same`, :6827). In TS: a per-context `Map` with an explicit `terrainEpoch` |
| Target eligibility: `get_eligible_targets` (:7137, 167 lines), `get_target_ineligibility_reason` (:7304), `explain_target_ineligibility` (:7314, 152 lines), `_is_target_within_engagement_range` (:7471) | 7137-7502 | autoload-coupled + scene-tree (TerrainManager :7393) | LoS, shooting types, SMCodexB `load` (:7263), EffectPrimitives | `engine/src/rules/targeting.ts` (engine "preview query") | 2.4 | M | ShootingController calls it about 80 times. It becomes the engine query the UI and the AI share |
| Model lookup / effective stats: `_get_model_by_id` (:7503), `resolve_bearer_model`/`_unit` (:7531/:7550, **GameState fallback** :7539/:7557), `get_model_display_label`, `get_model_effective_stats` (:7578), `_get_model_effective_bs/ws/save/invuln` (:7598-7676) | 7503-7676 | reads-state (+GameState fallback) | GameState | `engine/src/rules/model-stats.ts` | 2 | S | Bearer ids `"<unit>:<model>"` and `"<hull>@fd<i>"` (Firing Deck) are string-encoded. Keep the format: it appears in saves and dice records |
| **Loadout resolution**: `_get_model_weapon_ids` (:7677), `_ensure_loadout_resolved` (:7741), `_resolve_single_model_loadout` (:7779), role menus/kits (:7822-7915), `_resolve_type_loadout` (:7916, 200 lines), `_resolve_type_from_datasheet_defaults` (:8116), `_datasheet_model_kits` (:8214, 283 lines), positional roles (:8497-8585), `_summarise_loadout_picks`, `get_special_weapon_model_ids` (:8608), `_loadout_signature` (:8639) | 7677-8646 | reads-state + **lazily mutates units** (:7749-7750, stamps `ranged_loadout`/`melee_loadout`) | UnitLoadoutResolver (845 lines, `scripts/`), codex data | `data/src/armies/loadout.ts`, run once at army load | 1 (data) | M | Lazy writes outside the diff pipeline. They are triggered by *queries* (`get_unit_weapons` :8666, `get_unit_melee_weapons` :15552, melee swingers :13848/:13892). Make it an explicit normalisation step at load, or a migration, so the hash is the same before and after the first query |
| Weapon catalog + keyword predicates: `get_unit_weapons` (:8647), `_generate_weapon_id` (+ static cache :8734), `get_weapon_profile` (:8760, 135 lines), about 40 `is_*/has_*/get_*` keyword predicates (pistol, assault, heavy, one-shot (+ `mark_one_shot_fired_diffs` :9097), lance, extra attacks, melta, BGNT (:9263-9325), rapid fire, ability scope (:9376-9424), lethal, sustained (+ `roll_sustained_hits` :9504), devastating wounds (:9542), twin-linked, precision) | 8647-9623 | reads-state (+GameState fallback :8657, :8784, :8959, :9134) | AbilityRegistry, EffectPrimitivesData, RegEx | `engine/src/rules/weapons/catalog.ts`, `engine/src/rules/weapons/keywords.ts` | 1-2 | M | `get_weapon_profile` resolves an id by **scanning every unit and returning the first name match** (:8786-8800). The result depends on unit iteration order, and two datasheets with same-named weapons can collide. Port the order exactly (Map insertion order) and add a collision test |
| Attached-character damage: `_find_character_model_indices` (:9624), `_find_attached_character_info` (:9663), `_apply_damage_to_attached_characters` (:9693) | 9624-9767 | reads-state + mutates (:9743, :9752) | — | `engine/src/rules/damage.ts` | 2.4 | S | Mostly 10e |
| Misc abilities: anti-X parsing (:9768-9816), `unit_has_keyword`, lone operative (:9829, :9953), surge inches, heal (`apply_heal_11e` :9902), named FNP (:9933), Tank/Xenos hunter, Beastly Rage, `has_dats_our_loot`, `is_unit_near_any_objective` (:10049, **MissionManager node** :10059), enhancement meta, range checks, Speshul Shells | 9768-10167 | reads-state + scene-tree (MissionManager), UnitAbilities | MissionManager.model_in_objective_range, UnitAbilities | `engine/src/rules/abilities.ts`; Ork-specific → `engine/src/codex/orks/` | 2 / 3 | M | `is_unit_near_any_objective` behaves differently with and without MissionManager (terrain-hosted objective predicate versus marker radius 3.787") |
| **Faction hooks**: `ork11e_*` (:10168-10232, :10489-10875), `cus11e_*` (:10239-10475), `sm11e_reroll_one_*` (:10363-10422), `sw11e_ignore_wound_penalties` (:10550), `_sm11e_abilities_b`, Ork 10e army rules (wall of dakka, pyromaniaks, dakkastorm, Grot Shields intercept :10817, conniving runts :10738 (`rng.rng.randi_range(1,3)` :10744), bigger shells, prey, s>t penalty (:10773, FactionAbilityManager)), `improve_ap`/`worsen_ap` (:10678/:10683), `apply_mortal_wounds_to_unit` (:10714) | 10168-10950 | autoload-coupled (script `load`, cached in static vars :10168/:10178/:10239) | OrkDetachments11e, OrkEnhancements11e, OrkAbilities11e, CustodesDetachments/Abilities/Codex11e/Katah, SMDetachmentsA/B, SMCodexB, SMAbilitiesA/B/C, SWDetachments11e, SWAbilities11e, FactionAbilityManager | `engine/src/codex/{orks,custodes,space-marines,space-wolves}/attack-hooks.ts` behind a `RulesHooks` interface in the context | 3 (Orks+Custodes first) | **L** | Phase 2's "no faction rules" exit needs the hook interface stubbed (no-op) first. `improve_ap`/`worsen_ap` and the AP-sign handling (:10663-10690) are core and go to Phase 2 |
| Crit thresholds / damaged profile: `has_stealth_ability`, `is_damaged_profile_active` (:10963), `get_critical_wound_threshold` (:10996; **CharacterAttachmentManager node** :11007), conversion (:11044-11086), `get_critical_hit_threshold` (:11087) | 10951-11106 | reads-state + scene-tree | CharacterAttachmentManager.attached_unit_keywords, UnitAbilities | `engine/src/rules/thresholds.ts` | 2.4 | S | The Anti-X keyword union only applies when the CharacterAttachmentManager node exists, so headless and live results differ |
| Blast/Cleave/engagement/torrent/ignores-cover: `_get_min_distance_to_target` (:11107), blast (:11135-11335, `validate_blast_targeting` :11270), `count_alive_models`, cleave (:11183), `_check_units_in_engagement_range` (:11215), `_is_target_in_friendly_engagement` (:11241), `has_ignores_cover`, torrent (:11361-11410) | 11107-11410 | reads-state + Measurement | Measurement, AbilityRegistry | `engine/src/rules/weapons/keywords.ts`, `engine/src/geometry/engagement.ts` | 2.4 | S | |
| Hazardous: `is_hazardous_weapon` (:11411), grants (:11432-11450), `resolve_hazardous_check` (:11451, 177 lines), `hazard_game_log_line` (:11628), `_find_hazardous_allocation_target` (:11667) | 11411-11747 | reads-state (+rng) | AttackSequence.hazard_rolls, EffectPrimitives, codex | `engine/src/rules/hazardous.ts` | 2.4 | S | |
| Shooter eligibility: indirect fire, rapid fire lists, psychic, `count_models_in_half_range` (:11812, SMDetachmentsB `load` :11822), `get_eligible_shooter_models` (:11873, 111 lines), `_filter_eligible_model_ids`, `unit_has_weapons`, `debug_unit_weapons` | 11748-12044 | reads-state + Measurement + EnhancedLineOfSight | | `engine/src/rules/targeting.ts` | 2.4 | S | `Vector2.ZERO` doubles as "invalid position" (:11922) |
| **Charge rules**: `eligible_to_charge` (:12045), `charge_targets_within_12` (:12113), `charge_target_ineligibility_reason`, `validate_charge_paths` (:12202), engagement/charge-range helpers (:12261-12444), `_calculate_charge_terrain_penalty_rules` (:12416, **TerrainManager singleton/node**), `_get_effective_engagement_range_rules` (:12455), `_get_terrain_manager_node` (:12485), `_validate_engagement_range_constraints_rules` (:12494), `_validate_charge_direction_constraint_rules` (:12577), `_validate_unit_coherency_for_charge_rules` (:12633), `validate_base_to_base_possible_rules` (:12680, 224 lines) | 12045-12915 | autoload-coupled + scene-tree | Measurement (18 refs), TerrainManager (calculate_charge_terrain_penalty, get_engagement_range_for_positions), EffectPrimitives, codex | `engine/src/rules/charge.ts` | 2.5 | M | 182 `Vector2` uses. Path points use px. Falls back to TerrainManager when `board.terrain_features` is missing (:12420), so the JS engine must require terrain in state |
| Weapon stat parsing / variable dice: `parse_weapon_stats` (:12916), `_parse_dice_notation`, `_parse_range`, `_parse_ap_value`, `_parse_damage`, `roll_variable_characteristic` (:13001), `get_unit_parsed_weapons` (:13063, **GameState.get_unit**), `validate_weapon_special_rules` (:13082) | 12916-13119 | pure (+rng), one GameState read | RNGService | `engine/src/rules/dice.ts`, `engine/src/rules/weapons/parse.ts` | 1-2 | S | D3 = `(d6-1)/2+1` here (one `roll_d6`, :13012-13014). Conniving runts uses `randi_range(1,3)` (:10744). Keep both (different RNG draws) |
| Fight eligibility: `is_eligible_to_fight` (:13120), `fight_targets_in_engagement` (:13170), `can_unit_pile_in`/`consolidate`, `_are_units_in_engagement_range_rules`, `get_eligible_melee_model_indices` (:13265) | 13120-13341 | reads-state + Measurement | Measurement | `engine/src/rules/fight.ts` | 2.6 | S | |
| **Melee resolution**: `resolve_melee_attacks` (:13342), `_resolve_swing_back_before_remove` (:13432, rng `randi_range` :13463/:13483, **mutates board** :13528-13534), `resolve_melee_attacks_interactive` (:13544), `resolve_melee_hits/wounds/saves_auto` (:13651-13746), `_resolve_melee_assignment` (:13747), `_build_melee_stop_before_saves` (:13780), swingers (:13842-13912), `_resolve_melee_assignment_hits` (:13913, **769 lines**), `_resolve_melee_assignment_wounds` (:14682, **326**), `_resolve_melee_assignment_saves` (:15008, **467**), `get_fight_priority` (:15475), engagement wrappers | 13342-15534 | autoload-coupled | FactionAbilityManager (waaagh :13974-13977, bash-and-grab :14772, get-stuck-in :14350, here-be-loot :14367), `GameState.is_below_half_strength_combined` (:14049), ModifierLedger (93), EffectPrimitives (28), SWDetachments11e `load` (:14798), AbilityRegistry.cleave | `engine/src/rules/attack/melee.ts` (shares the hit/wound core with ranged) | 2.6 (core) + 3 (hooks) | **L** | A second near-duplicate of the ranged pipeline. Swing-back temporarily sets `alive` on the defender's models in the passed board. The `GameState` read at :14049 ignores the passed `board`, so it is a snapshot/live mismatch |
| `get_unit_melee_weapons` (:15535) | 15535-15609 | reads-state (+GameState fallback :15543, lazy loadout :15552) | | `engine/src/rules/weapons/catalog.ts` | 2.6 | S | |
| **Damage + saves**: `_apply_damage_to_unit` (:15610), `prepare_save_resolution` (:15672, 228 lines), `prepare_melee_save_resolution` (:15900, 180), `_get_save_allocation_requirements` (:16080), `apply_save_damage` (:16155, **283**), `_apply_damage_to_unit_pool` (:16438), `_apply_damage_per_wound_no_spillover` (:16488), `_distribute_fnp_across_wounds` (:16543), `_trim_wound_damages_to_total` (:16564), `_apply_damage_to_character_models` (:16584) | 15610-16651 | reads-state (+rng) | EffectPrimitives (minus damage, invuln), codex (~34), CasualtyPreference via callers | `engine/src/rules/damage.ts`, `engine/src/rules/saves.ts` | 2.4 | M | `save_data` (from prepare_*) is the pause payload the defender's UI and network sync answer. It must stay plain JSON (§3) |
| **FNP**: `model_can_be_allocated` (:16652), `_find_allocation_target_model` (:16658), `get_unit_fnp` (:16687), `_for_attack`/`_vs`/`get_model_fnp_vs`, `_conditional_fnp`, `_better_fnp`, codex FNP sources (`_cus11e_katah/_codex`, `_sw11e_codex`, `_sm11e_codex` :16763-16785), `mortal_wounds_after_fnp` (:16786), `get_model_fnp` (:16803), half damage (:16825-16837), `roll_feel_no_pain` (:16838) | 16652-16857 | reads-state (+rng) + codex `load` | EffectPrimitivesData.get_effect_fnp*, CustodesDetachments, SMAbilitiesC | `engine/src/rules/fnp.ts` | 2.4 | S | |
| Mortal wounds: `apply_mortal_wounds` (:16858) | 16858-16910 | reads-state (+rng) | Allocation.apply_mortal_wounds_11e | `engine/src/rules/mortal-wounds.ts` | 2.4 | S | |
| Deadly Demise / transport destruction: `queue_careen_move` (:16911, **writes flags directly** :16917-16919), `resolve_deadly_demise` (:16924), `unit_has_enhancement`, `resolve_transport_destruction` (:17062, 231 lines), `_emergency_disembark_placements` (:17295), `_emergency_disembark_candidates` (:17402, `sort_custom` with float ties :17442), `_find_units_within_range_of_unit`, `_roll_deadly_demise_damage` | 16911-17524 | reads-state (+rng) + mutation | Measurement (18), Vector2 (109), EmergencyDisembarkMove | `engine/src/rules/deadly-demise.ts`, `engine/src/rules/transport-destruction.ts` | 2.6 (deferred DD) / 2.3 (transports) | M | The placement grid (0.5", :17293) plus a sort with `is_equal_approx` tie-breaks writes **positions into state**. Float32 parity matters most here |
| Grenades / surge: `get_grenade_eligible_targets` (:17525), `_find_next_alive_model_index`, `validate_surge_move_eligibility` (:17616), `check_units_in_engagement_range`, `generate_weapon_id` | 17525-17704 | reads-state + Measurement | | `engine/src/rules/stratagem-queries.ts` | 2.8 | S | |
| Preview / averages: `average_dice_notation` (:17705), `preview_attack` (:17800, **537 lines**), `_preview_majority_key`, `class _PreviewDie` (:18349), `_preview_hit_probs`/`_wound_probs` (+ `_preview_prob_memo` :17798) | 17705-18400 | autoload-coupled (TerrainManager, ModifierStack, codex) + static cache | AttackSequence, ModifierStack, EffectPrimitives (15), codex (16) | `engine/src/rules/preview.ts` (also feeds `model/forecast`) | 2 (engine query) / 4 (AI, what-if) | M | Deterministic: it enumerates 36 die pairs through the *live* evaluators. Port it after the evaluators, then diff against Godot outputs |
| Drag budget + public wrappers: `movement_drag_budget` (:18415), `ensure_loadout_resolved`, `apply_damage_to_unit_pool`, `build_attached_allocation_unit_11e`, `get_model_by_id`, `filter_eligible_model_ids`, `check_legacy_line_of_sight`, `is_unit_engaged`/`unengaged`/`is_attached_unit_engaged` (:18465-18497) | 18401-18497 | reads-state | | `engine/src/rules/index.ts` (public API) | 2 | S | The ISS-020 public-API surface (`tests/test_iss020_public_api.gd`). Mirror it as the TS barrel |

### 2.2 `40k/scripts/rules/` (core modules)

| File (lines) | Function/area | Lines | Purity | Dependencies | Port target | Phase | Effort | Notes |
|---|---|---|---|---|---|---|---|---|
| AttackSequence.gd (485) | `_rules()`, `_measurement()` node lookups | 30-37 | scene-tree/Node | RulesEngine, Measurement | context injection | 2 | S | |
| | `evaluate_hit_roll`, `evaluate_wound_roll`, `wound_threshold`, `hit/wound/save_probability` | 38-142 | pure (+rng) | RulesEngine.apply_hit/wound_modifiers | `engine/src/rules/attack/sequence.ts` | 2.4 | S | Shared by every attack path and by preview. Port first; this is the dice-exact core |
| | `hazard_rolls`, `leadership_roll` (GameState ref in comment/doc only), `battleshock_test_required`, `battleshock_outcome` | 143-228 | pure (+rng) | GameConstants, Measurement | `engine/src/rules/battleshock.ts` | 2.2 | S | |
| | `check_unit_coherency`, `coherency_group_ids`, `group_battle_shocked` (**RulesEngine node optional** :305-309), `check_attached_unit_coherency`, `attached_coherency_offenders` | 229-429 | reads-state + scene-tree | GameConstants, RulesEngine attached helpers | `engine/src/geometry/coherency.ts` | 1-2 | S | `group_battle_shocked` gives different groups with and without the RulesEngine node |
| | `attack_identity_key`, `gather_identical_attacks` | 432-486 | pure | RulesEngine.get_weapon_profile | `engine/src/rules/attack/gather.ts` | 2.4 | S | Sorted keys (:443, :448), so the output is deterministic |
| Allocation.gd (399) | `build_groups`, `validate_order`, `default_order` | 21-160 | pure | — | `engine/src/rules/allocation.ts` | 2.4 | S | 05.03 groups |
| | `apply_save_rolls` (136 lines) | 161-296 | pure | `preferred_targets` input | same | 2.4 | S | Integer `sort()` of save rolls (:181) |
| | `select_mortal_wound_target`, `apply_mortal_wounds_11e`, `apply_devastating_wounds_11e` | 297-400 | pure | Measurement (`_measurement` :15) | same | 2.4 | S | Devastating Wounds after normal damage, max one model per crit (24.10) |
| CasualtyPreference.gd (774) | `compute_preferred_targets`, `group_order_for` | 85-167 | reads-state | Allocation | `engine/src/rules/casualty-preference.ts` | 2.4 | M | `group_order_for` uses `sort_custom(by_rank)` with **ties** (groups with no preferred index share rank = `preferred.size()`, :146-162). Godot's sort is unstable (introsort) and JS sort is stable |
| | `_log`, `engine_auto_preference` | 168-204 | **scene-tree**: AIPlayer.is_ai_player, NetworkManager.is_networked, SettingsService.get_auto_allocate_wounds, DebugLogger | | inputs passed explicitly (`ctx.controllers[player]`, `settings.autoAllocate`) | 2.4 | S | **Rule outcome depends on who is AI and on a UI setting.** It must become state/config (e.g. `state.meta.players[p].controller`) or replays diverge |
| | value/denial/objective factors (`_special_weapon_keep`, `_charge_denial_keep`, `_objective_keep`, OC helpers, distance matrix) | 205-493 | reads-state + MissionManager node (:74-84, :341-370) | Measurement, MissionManager.model_in_objective_range | same | 2.4 | M | Float scores, then `sort_custom` with a 0.001 epsilon plus index tie-break (:746-749), so the result is deterministic |
| | inner class (coherency model: `_init`, `_required`, `offenders`, `kill`), `_attached_layout`, `_build_coherency_model`, `_coherency_aware_order` | 494-775 | reads-state | AttackSequence coherency | same | 2.4 | S | |
| ModifierStack.gd (186) | `add`, `raw_sum`, `net`, `sources`, `describe` (instance `entries`) | 22-62 | pure | — | `engine/src/rules/modifier-stack.ts` | 2.4 | S | The only place the ±1 dice cap lives |
| | `_terrain`, `_rules` node lookups; `attack_ignores_cover`, `collect_hit_context_11e` (cover 13.08, plunging fire 22.05), `heavy_applies_11e` | 63-187 | scene-tree (TerrainManager, RulesEngine) | TerrainManager.unit_has_cover_11e, EffectPrimitives, AttackSequence | same + `engine/src/terrain` | 2.4 | S | |
| (scripts/ModifierLedger.gd, 210, outside scope but called 157× from RulesEngine) | `note`, `note_stack`, `mark_ignored`, display helpers | — | pure | — | `engine/src/rules/modifier-ledger.ts` | 2.4 | S | Its entries appear in the dice records and the attack goldens (`modifier_ledger`) |
| FightSequencer.gd (400) | instance state `active_player, picker, step, fought, engaged_at_step_start, passed` | 31-42 | **hidden instance state** | — | `state.phase_state.fight.sequencer` (plain JSON) | 2.6 | S | Held by `FightPhase.sequencer_11e` (FightPhase.gd:103, created :300). It is not in GameState, so saving mid-fight loses it (only `fight_done_turn` flags persist) |
| | `turn_key`, `begin`, `snapshot_step_start`, eligibility/group functions, `next_selection`, `peek_selection`, `select_to_fight`, `unselect`, `pass_selection`, `mark_fought`, `after_fight_resolved` | 52-401 | reads-state + scene-tree (`_rules`, `_measurement` :57-69) + codex `load` (:91-103, :185-197) | RulesEngine attached helpers, Measurement | `engine/src/rules/fight-sequencer.ts` as a pure reducer over `phase_state` | 2.6 | M | |
| ActionsManager.gd (280) | static `_definitions`, `_use_counts` registries | 30-31 | **hidden static state** | — | definitions in data/context; use counts in `state.players[p].action_uses` | 2.7 | S | `_use_counts` (:76, :218-220) is never saved or replayed and is cleared only by `clear_registry` (:113), so once-per-turn limits break after load or replay |
| | `register_*`, `get_startable_actions`, `_mission_gate_ok` (MissionManager node :88-102), `can_start_action` (codex `load`), `start_action`, `on_unit_moved`, `complete_actions` | 34-281 | reads-state + scene-tree | MissionManager, CustodesKatah, SMAbilitiesB, StateSchema | `engine/src/rules/actions.ts` | 2.7 | S | `effect: Callable` (doc :10) cannot be serialised. Use string effect ids only |
| AbilityRegistry.gd (292) | `parse_token` (RegEx), `parse_special_rules`, `from_weapon`, `validate`, `to_display_string`, `has_ability`, `get_param`, target filters, blast/cleave bonus dice | 81-293 | pure | RegEx | `engine/src/rules/weapons/ability-registry.ts` | 1 | S | Shared with calc (the calc has its own keyword parser, so dedupe) |
| UnitAbilities.gd (61) | `unit_has`, `is_super_heavy_walker`, `has_datasheet_ability` | 23-62 | reads-state | EffectPrimitives grants | `engine/src/rules/unit-abilities.ts` | 2 | S | |
| GameConstants.gd (95) | `static var edition` (:27) + distance/threshold getters | 27-96 | **global mutable static** | — | `engine/src/core/constants.ts` reading `ctx.edition` / `state.meta.edition` | 1 | S | Set from GameState.gd:278, SettingsService.gd:371-374, ScenarioRunner, AIBenchmarkRunner, TutorialManager, PlanValidator.gd:588-590 (temporarily flipped). 85 edition branches in RulesEngine |
| StateSchema.gd (76) | `validate`, `path_unit_meta/flag/field`, `path_model_field`, `path_meta` | 33-78 | pure | — | `engine/src/core/schema.ts` | 1 | S | |
| ReplayVerifier.gd (49) | `replay(bundle)` | 15-50 | autoload-coupled (GameState, PhaseManager, ActionLogger.replay_hash) | | `web/tools/parity/replay.ts` (pairs with `engine/test/replay-bundle.test.ts`) | 1 | S | Destructive to the live GameState |
| ReactiveMove11e.gd (504) | `_n()` node lookup, position helpers, `group_ids`, `board_with_positions`, `position_diffs`, `validate` (96), `group_within_objective_range` (GameState + MissionManager), `solve`, `_solve_normal_to_objective` (49), `_solve_surge` (90), `_coherent_with_placed`, `_placement_clear` | 32-505 | reads-state + scene-tree | Measurement, MissionManager, GameState, AttackSequence coherency | `engine/src/rules/reactive-move.ts` | 3 (codex-triggered: GRAB IT, GOADED INTO ACTION) | M | The solver writes positions. `sort_custom` by float gap without tie-breaks (:358, :403) is an unstable-sort parity hazard |

### 2.3 `40k/scripts/rules/movetypes/` (1,493 lines) → `engine/src/rules/movetypes/*.ts`

| File (lines) | Functions | Purity | Dependencies | Phase | Effort | Notes |
|---|---|---|---|---|---|---|
| MoveType.gd (103) | base template: `eligible`, `max_distance_inches`, `mode_ids`, `select_mode`, `before_moving`, `after_moving_conditions`, `after_moving_effects`, `take_to_skies_modifier` (:95) | scene-tree (`_rules` :27) | RulesEngine | 2.3 | S | Base class with instance `id`/`display_name`. Use TS classes or a record of functions |
| MoveTypes.gd (32) | static `_registry` (:8), `get_type`, `all_ids`, `available_for` | pure registry | all move types | 2.3 | S | Lazy static registry. Make it a module-level const |
| NormalMove (32), AdvanceMove (44), RemainStationaryMove (24) | eligibility, `before_moving` (Advance D6, rng :21-24), after-effects diffs | reads-state (+rng) | GameConstants | 2.3 | S | |
| FallBackMove.gd (136) | codex `load` getters (:7-33), `select_mode`, `before_moving` (desperate-escape/hazard rolls, rng) | reads-state + codex | OrkCodexMovement, Custodes, SW, OrkEnhancements11e | 2.3 / 3 | S | |
| ChargeMove11e.gd (201) | `eligible` (FactionAbilityManager adrenaline junkies :27-30), `before_moving` (2D6), `selectable_distance_ceiling`, `after_moving_conditions`, `_targets_within` | reads-state + scene-tree | Measurement, FactionAbilityManager, EffectPrimitives | 2.5 | S | |
| PileInMove.gd (168), ConsolidationMove.gd (314) | `eligible`, `before_moving`, `model_move_allowed`, `after_moving_conditions`; consolidation modes + objective candidates (`sort_custom` by distance :248) | reads-state + scene-tree (Measurement, MissionManager :253-315) | AttackSequence, MissionManager | 2.6 | M | Objective distances use px |
| SurgeMove.gd (115) | `eligible`, `before_moving` (closest enemy), `target_group_ids`, `after_moving_conditions` | reads-state + Measurement | | 2.3 | S | |
| DisembarkMove (133), EmergencyDisembarkMove (45), IngressMove (146) | modes, setup distances, hazard rolls (rng), `validate_setup` (Vector2 polygon tests), after-effects diffs | reads-state (+rng) + codex `load` + Measurement | OrkCodexMovement, SMAbilitiesB, TransportManager-like diffs | 2.3 | S–M | |

### 2.4 `40k/scripts/rules/shootingtypes/` (427 lines) → `engine/src/rules/shootingtypes/*.ts`

| File (lines) | Functions | Purity | Dependencies | Phase | Effort | Notes |
|---|---|---|---|---|---|---|
| ShootingType.gd (125) | base: `eligible`, `weapon_allowed`, `target_allowed`, `hit_consequences`, `after_shooting_effects`, `_cannot_shoot` (`load` :87), `_weapon_has` | scene-tree (`_rules` :26) | RulesEngine, AbilityRegistry | 2.4 | S | |
| ShootingTypes.gd (34) | static `_registry`, `available_for` | pure registry | | 2.4 | S | |
| Normal (21), Assault (54), CloseQuarters (72), Indirect (65), Snap (56) | per-type eligibility / WHILE constraints / hit consequences; Indirect `has_spotter`; Snap `_closest_distance_inches` | reads-state + codex `load` (Ork/Custodes/SW assault, SMCodexB CQ, Custodes snap block) | Measurement | 2.4 | S | The 1-5 / 1-3 indirect fail band feeds `apply_hit_modifiers(fail_band)` |

## 3. Hidden state that must become serialisable (or be removed)

| # | Where | What | Problem | Port action |
|---|---|---|---|---|
| H1 | `RulesEngine.gd:557-558`, `:568` | `RNGService.test_mode_seed`, `_test_seed_counter` (static) | Seeds depend on a global call counter (`hash([seed, counter])`), so results depend on call order across the whole process | Drop. Tests pass explicit seeds |
| H2 | `RulesEngine.gd:603-619` | `rng_for_action` writes `payload.rng_seed` into the caller's action | The seed is created inside the rules call | Seeds are assigned at action creation (client/host), and the engine only reads them (§2.3.3) |
| H3 | `RulesEngine.gd:624-640` | `make_rng` → `NetworkManager.get_next_rng_seed()` | Network-session counter, outside state | Remove. All 24 `make_rng()` fallbacks (:808 … :17077) become required parameters |
| H4 | `RulesEngine.gd:6818-6848` | `_los_memo`, `_los_memo_terrain` (static, epoch by reference identity) | Process-global cache. A stale hit if terrain is edited in place | Per-context `Map` keyed by an explicit terrain version/hash. Not serialised |
| H5 | `RulesEngine.gd:8734`, `:17798`, `:10168/10178/10239` | `_weapon_id_cache`, `_preview_prob_memo`, codex script caches | Pure memoisation | Module-level memo maps. Not serialised |
| H6 | `RulesEngine.gd:7741-7750` (+ `_resolve_*_loadout`) | `_loadout_version`, `_loadout_checked`, per-model `ranged_loadout`/`melee_loadout` stamped **lazily by queries** | State changes outside the diff pipeline, so hashes differ before and after the first query | One explicit normalisation at army load (data package) or a save migration. The hash test covers it |
| H7 | `RulesEngine.gd:16911-16921` | `queue_careen_move` writes `flags.careen_pending_move` / `careen_destination` directly | Bypasses diffs and undo | Becomes an action (`ARM_CAREEN`) that returns diffs |
| H8 | `RulesEngine.gd:2090` (6 call sites: :888, :949, :969, :1054, :1334, :5235), `:4069`, `:9743/:9752`, `:13528-13534` | In-place mutation of the passed `board` (one-shot/Grot Shields diffs, `current_wounds`, swing-back `alive` toggles, `fought_this_phase`) | Results depend on whether the caller passed a snapshot or live state. The diffs and the mutations must agree | The TS engine works on an action-local draft (immer-style or a structured clone) and emits diffs. Add a parity assertion that the draft equals the base plus the diffs |
| H9 | `hit_context`, `wound_context`, `save_data` (returned by :989/:1033/:15672/:15900) | Pause payloads between staged steps, stored on phase Node fields | Saving or reconnecting mid-attack loses them | Store under `state.phase_state.attack.pending`. They must stay plain JSON: no Callables, no RNG objects (today they hold only dicts, arrays and ModifierLedger arrays; verify per key) |
| H10 | `FightSequencer.gd:31-42` via `FightPhase.gd:103` | `active_player, picker, step, fought, engaged_at_step_start, passed` | Node instance state | `state.phase_state.fight.sequencer` |
| H11 | `ActionsManager.gd:30-31` | `_definitions` (may hold `Callable` effects), `_use_counts` | Use counts are not in state, so they are lost on save/replay. Callables cannot be serialised | Definitions become data in context. Use counts go into state with diffs |
| H12 | `GameConstants.gd:27` | `static var edition` | Global mutable switch flipped by 6+ callers (PlanValidator.gd:588-590 flips it temporarily) | `ctx.edition` from `state.meta.edition`. Never global |
| H13 | `MoveTypes.gd:8`, `ShootingTypes.gd:10` | Lazy static registries of stateless instances | Harmless | Module constants |
| H14 | TerrainManager autoload (`terrain_features`, hidden-model rules) read from rules (:2772, :4002, :6667, :6791, :7393, :12421-12490) | Terrain lives both in `board.terrain_features` and in the autoload | A hypothetical board (AI, what-if) gets live terrain | Terrain only from `state.board.terrain_features` (plus the layout id) |

## 4. Nondeterminism sources

1. **Unseeded RNG fallbacks.** These are `make_rng()` at 24 sites in RulesEngine, plus `RNGService.new()` → `randomize()` (:570) and global `randi()` (:612). ShootingPhase.gd:3777 passes `RulesEngine.make_rng()` into `resolve_allocation_batch_11e` on a live action path.
2. **RNG consumption order is part of the contract.** These change which die each roll consumes:
   - 11e identical-attack gathering (:836-857) merges assignments before rolling;
   - re-roll-before-modifier order (:690-712);
   - D3 via `roll_d6` (:13012-13014) versus `randi_range(1,3)` (:10744);
   - swing-back `randi_range` (:13463, :13483).

   Port the bodies statement-for-statement, then refactor behind goldens.
3. **Unstable sorts.** Godot `sort_custom` is introsort (unstable) and JS `Array.prototype.sort` is stable. Comparators with ties:
   - CasualtyPreference.gd:146-162 `by_rank` (rank ties);
   - RulesEngine.gd:1543 (equal `distance_inches`);
   - :6665 (pair distance);
   - :8016 (equal weapon counts → which model gets the special gun);
   - ReactiveMove11e.gd:358, :403 (equal gaps);
   - ConsolidationMove.gd:248.

   Either port Godot's `SortArray` (introsort + insertion sort, `core/templates/sort_array.h`) as `godotSortCustom`, or prove the ties never reach state. RulesEngine.gd:17442 and CasualtyPreference.gd:746 have full tie-breaks and are safe.
4. **Dictionary iteration order.** GDScript dicts iterate in insertion order. JS objects put integer-like keys first. Affected:
   - `get_weapon_profile` takes the first matching unit (:8786);
   - `for idx in remaining` (:4059, model indices as keys);
   - `_preview_majority_key` (:18339);
   - every `for unit_id in units` loop.

   Use `Map`, or keep the canonical key order from `engine/src/state/canonical.ts`, and never rely on object key order for numeric-string keys.
5. **Float32 versus float64.** Godot `Vector2` is single-precision (`real_t`).
   - Measurement distances use Vector2 maths with an iterative closest-point refinement (Measurement.gd:132-173: 4 iterations, 0.1 px convergence).
   - RulesEngine has about 285 `Vector2` uses in LoS/cover and about 180 in charge.
   - Boundary tests (engagement range 1"/2" ± `DISTANCE_TOLERANCE_INCHES` 0.05, `BASE_CONTACT_TOLERANCE_INCHES` 0.1 :13263, the half-range for rapid fire/melta, the 0.5" emergency-disembark grid with `is_equal_approx`) can flip.

   Emulate with `Math.fround` in the geometry kernel, or accept a statistical oracle for geometry-edge cases.
6. **Pixels versus inches.** State positions are px (`PX_PER_INCH = 40`). Rules convert both ways (`inches_to_px` ×11, `px_to_inches` ×6, the literal `3.78740157 * 40.0` at :10055). §2.3.1 wants inches. Converting changes float rounding and breaks hash parity, so keep px through Phase 3 parity and convert at the end (or in the hash view only).
7. **Environment-dependent branches.** These are the "autoload present → live predicate, else headless fallback" paths:
   - `is_unit_near_any_objective` (:10059);
   - `get_critical_wound_threshold` (:11007, Anti-X keyword union);
   - `group_battle_shocked` (AttackSequence.gd:305);
   - `CasualtyPreference.engine_auto_preference`, which depends on AIPlayer, NetworkManager and SettingsService.auto_allocate (:184-204);
   - `Measurement.model_overlaps_any_wall`, which depends on the SettingsService VEHICLE collision override (Measurement.gd:301-309);
   - charge terrain penalties falling back to TerrainManager (:12420).

   The Godot oracle exporter must run with autoloads loaded **and** record the controller/settings config into the bundle.
8. **Snapshot/live mismatch.** These read the live `GameState` even when given a board:
   - `GameState.is_below_half_strength_combined` (:14049);
   - `GameState.get_unit` (:13067);
   - FactionAbilityManager helpers that read `GameState.state` (e.g. FactionAbilityManager.gd:2297 `targetin_gizmos_sustained`);
   - empty-board fallbacks (:7539, :7557, :8657, :8784, :8959, :9134, :15543, :17802).

   AI and what-if simulations on hypothetical boards silently mix states.
9. **String formatting into keys.** The LoS memo key formats `Vector2` and floats with `%s` (:6834-6843). This is only a cache and harmless, but don't copy it as a correctness key. `log_text` and dice `threshold` strings are not state, but the goldens compare them.

## 5. Existing tests usable as oracles

**Dice-exact attack corpus**
- `40k/tests/test_iss012_attack_goldens.gd` + `40k/tests/fixtures/attack_goldens.json`: 63 cases at **edition 10** (ranged `resolve_shoot` and melee `resolve_melee_attacks` × abilities × seeds 11/22/33). Includes full dice records with `modifier_ledger`.
- `40k/tests/test_iss041b_resolution_11e.gd`: the 11e resolution path.
- Recommended new exporter: `40k/tools/parity/export_attack_goldens_11e.gd`, giving 11e goldens over the staged, auto, overwatch and melee paths, with doubles exported losslessly.

**Replay / RNG**
- `40k/tests/test_iss004_rng_seeding.gd` (factory lint and determinism)
- `test_iss015_mp_seed_sync.gd`, `test_iss021_action_replay.gd`, `test_iss029_golden_replay.gd` (replay bundles at both editions, plus a sensitivity check)
- `test_iss001_pipeline_mutations.gd`, `test_iss022_undo_roundtrip.gd`
- Existing exporters: `40k/tools/parity/export_rng_goldens.gd`, `export_replay_bundle.gd`

**Modifiers / sequence / allocation / casualties**
- `test_iss016_modifier_stack.gd`, `test_modifier_provenance.gd`
- `test_iss041_allocation_groups.gd`, `test_iss045_allocation_overlay.gd`, `test_iss046_mortal_wounds_11e.gd`, `test_iss044_hazard_rolls.gd`
- `test_casualty_preference.gd`, `test_defender_control.gd`, `test_t005_defender_allocation_pin.gd`, `test_melee_defender_allocation_11e.gd`
- `test_fight_auto_allocate_overkill_11e.gd`, `test_wound_allocation_priority_pulse.gd`

**Weapon abilities**
- `test_iss003_ability_schema.gd`, `test_iss047_weapon_abilities_11e.gd`, `test_iss070_keyword_scoped_abilities.gd`, `test_iss072_duplicated_abilities.gd`
- `test_twin_linked_pipeline.gd`, `test_melta_keyword_pipeline.gd`, `test_keyword_pipeline.gd`
- `unit/test_devastating_wounds.gd`, `unit/test_feel_no_pain.gd`, `unit/test_half_damage.gd`, `unit/test_lethal_hits.gd`, `unit/test_sustained_hits.gd`
- `unit/test_precision_keyword.gd`, `unit/test_blast_keyword.gd`, `unit/test_torrent_keyword.gd`, `unit/test_lance_keyword.gd`, `unit/test_melta_keyword.gd`
- `unit/test_hazardous_keyword.gd`, `unit/test_twin_linked_keyword.gd`, `unit/test_reroll_support.gd`
- `unit/test_hit_roll_auto_rules.gd`, `unit/test_wound_roll_auto_fail.gd`, `unit/test_save_roll_auto_fail.gd`
- `unit/test_one_shot_keyword.gd`, `unit/test_pistol_keyword.gd`, `unit/test_rapid_fire_keyword.gd`, `unit/test_heavy_keyword.gd`, `unit/test_indirect_fire_keyword.gd`, `unit/test_assault_keyword.gd`
- `test_psychic_fnp_388.gd`, `test_t016_t017_psychic_mortal_fnp.gd`, `test_s7_cover_save_bonus.gd`

**LoS / cover / measurement**
- `test_iss053_cover_plunging_11e.gd`, `test_iss052_hidden_11e.gd`, `test_iss051_terrain_model_11e.gd`, `test_terrain_area_visibility_11e.gd`
- `test_los_overlay_targeting_agreement.gd`, `test_t003_indirect_fire_visibility_pin.gd`, `test_indirect_fire_band_11e.gd`
- `unit/test_ruins_visibility.gd`, `unit/test_terrain_height_los.gd`, `unit/test_los_wall_blocking.gd`, `unit/test_cover_terrain_types.gd`
- `test_iss039_engagement_range_11e.gd`, `unit/test_barricade_engagement_range.gd`, `test_iss042_coherency_11e.gd`, `test_iss043_battleshock_11e.gd`, `test_iss065_at_half_battleshock.gd`

**Overwatch / snap**
- `test_fire_overwatch_15_08_11e.gd`, `unit/test_fire_overwatch.gd`, `test_ma9_overwatch_weapons.gd`

**Charge / fight / moves**
- `test_iss049_charge_11e.gd`, `test_charge_target_within_roll_11e.gd`, `test_charge_target_ineligibility_reason.gd`, `test_b2b_rules_standalone_check.gd`
- `unit/test_base_contact_enforcement.gd`, `unit/test_charge_direction_constraint.gd`, `unit/test_terrain_charge_interaction.gd`
- `test_iss050_fight_phase_11e.gd`, `test_iss066_fight_phase_wiring.gd`, `test_global_pile_in_11e.gd`, `test_global_consolidation_11e.gd`, `test_consolidate_objective_choice_11e.gd`
- `test_enemy_swing_staged_11e.gd`, `test_orks_is_never_beaten_swing_back_391.gd`
- `test_iss040_move_types.gd`, `test_iss058_disembark_11e.gd`, `test_iss060_ingress_11e.gd`, `test_iss061_surge_fly_11e.gd`, `test_iss064_fallback_no_double_hazard.gd`
- `unit/test_deadly_demise.gd`, `test_transport_audit_2026_07.gd`, `unit/test_surge_move_validation.gd`

**Shooting types / actions / public API**
- `test_iss048_shooting_types_11e.gd`, `test_iss057_actions_11e.gd`, `test_iss020_public_api.gd`, `test_iss002_game_constants.gd`, `test_iss017_state_schema.gd`, `test_iss019_unit_abilities.gd`

**Loadout**
- `test_loadout_resolution.gd`, `test_melee_datasheet_kits.gd`, `test_ma10_per_model_bs.gd`, `test_ma11_per_model_ws.gd`, `test_ma14_rapid_fire_per_weapon.gd`, `unit/test_per_model_weapons.gd`

**Preview / forecast**
- `test_hover_forecast.gd`, `test_drag_ruler_budget.gd`, `test_iss014_shared_ai_math.gd`, `unit/test_mathhammer_blast_bonus.gd`

**Faction hooks (Phase 3)**
- `test_ork_abilities_11e.gd`, `test_ork_codex_shooting*.gd`, `test_ork_codex_fight.gd`, `test_custodes_*_11e.gd`, `test_oa45_waaagh_banner.gd`, `test_multi_detachment_11e.gd`

Most of these are GUT (`extends "res://addons/gut/test.gd"`, under `tests/unit/`) or `extends SceneTree` scripts with hand-built boards. The cheapest way to make them JS oracles is an exporter that records `{board, args, rng_seed} → result` at each RulesEngine call these tests make, plus the 11e goldens exporter.

## 6. Risks

| Risk | Impact | Mitigation |
|---|---|---|
| **Three or four near-duplicate attack pipelines**: staged ranged (:2180 + :3090), auto ranged (:4399), overwatch (:1693), melee (:13913 + :14682 + :15008), about 5.8k lines that have drifted independently | Porting one silently changes the others' semantics. Porting all four quadruples the work | Port AttackSequence plus one parameterised pipeline. Run all four Godot paths through the same 11e golden corpus and accept per-path divergence only where Godot itself differs (list those as known bugs, don't replicate silently) |
| Faction rules interleaved in core bodies (about 180 codex refs in `_resolve_assignment`, 160 in the staged path, 139 in melee) and reached via `load(path)` | Phase 2's "no faction rules" exit is impossible without stubbing. There are cyclic deps: codex → RulesEngine → codex | Define `RulesHooks` (hit/wound/AP/damage/FNP/invuln/re-roll/sustained providers) in `engine/src/rules/hooks.ts`. Default no-op in Phase 2, faction implementations in Phase 3 |
| Bit-exact parity depends on RNG order, unstable sorts, float32 geometry and dict order (§4) | Replay bundles diverge at the first geometry-edge or tie case | Port `godotSortCustom`, `fround` geometry, Map-ordered state. The replayer reports the first divergent action. Allow a fallback statistical oracle for geometry-edge cases |
| Environment-dependent branches (AI/network/settings/autoload presence) change rule outcomes | Oracle bundles from headless runs differ from live games | Put controller and settings config into state or the bundle header. Generate bundles with autoloads loaded (`--script` mode does load them) |
| Pause payloads (`hit_context`/`wound_context`/`save_data`) and FightSequencer live on Node fields | Mid-attack saves and reconnects break | Move them into `state.phase_state` (Phase 2). Round-trip test mid-attack |
| 10e versus 11e: 85 edition branches. The only dice-exact goldens are 10e | Porting 10e doubles the surface. Dropping it orphans the 63 goldens | Decide early. Recommended: port 11e only and regenerate goldens at 11e with a new exporter. Keep 10e as a frozen Godot-only reference |
| `get_weapon_profile` global first-match by name across units, plus the legacy `WEAPON_PROFILES` shadow table | Wrong profile for same-named weapons in mixed armies. JS order differences show up as divergence | Keep the behaviour for parity, add a collision report, fix after Phase 4 (JS-first) |
| Lazy loadout normalisation inside queries (H6) | State hash changes when a query runs, so replay hashes depend on UI/AI call patterns | Normalise at load in both engines before export (or exclude the stamp keys from the hash view) |
| Pixel units in state versus the §2.3.1 inches rule | Converting early breaks hash parity | Keep px until parity sign-off. Do the conversion as one migration with a tolerance-based oracle |
| Size: 18.5k lines in one file, functions up to 1,647 lines | Hard to review and to split across sessions | Split by the areas in §2.1. Port leaf modules first (dice, modifiers, AttackSequence, Allocation, keywords, FNP), then pipelines |

## 7. Module dependency graph (port targets)

```
engine/rng                          -> []
engine/state (canonical, hash)      -> []
engine/core/constants               -> []
engine/core/schema                  -> []
engine/core/diff                    -> [engine/core/schema]
engine/rules/dice                   -> [engine/rng]
engine/rules/weapons/ability-registry -> []
engine/rules/modifier-ledger        -> []
engine/geometry/measurement         -> [engine/core/constants, engine/terrain(walls), ctx.settings]
engine/terrain                      -> [engine/geometry/measurement, engine/core/constants]
engine/geometry/los                 -> [engine/geometry/measurement, engine/terrain]
engine/geometry/cover               -> [engine/geometry/los, engine/terrain]
engine/geometry/coherency           -> [engine/geometry/measurement, engine/core/constants, engine/rules/attached]
engine/geometry/engagement          -> [engine/geometry/measurement, engine/terrain, engine/core/constants]
engine/abilities/effect-primitives  -> [engine/core/schema]                  (other inventory)
engine/rules/unit-abilities         -> [engine/abilities/effect-primitives]
engine/rules/attached               -> [engine/core/schema]
engine/rules/hooks (RulesHooks)     -> []                                    (interface; codex implements)
engine/rules/weapons/parse          -> [engine/rules/dice]
engine/rules/weapons/catalog        -> [engine/rules/weapons/ability-registry, engine/rules/weapons/parse, data/armies/loadout, data/weapons/legacy-profiles]
engine/rules/weapons/keywords       -> [engine/rules/weapons/catalog, engine/rules/weapons/ability-registry, engine/rules/unit-abilities, engine/abilities/effect-primitives, engine/rules/hooks]
engine/rules/modifiers              -> [engine/rules/dice, engine/rules/weapons/keywords, engine/abilities/effect-primitives]
engine/rules/modifier-stack         -> [engine/terrain, engine/geometry/cover, engine/rules/weapons/keywords, engine/abilities/effect-primitives, engine/core/constants]
engine/rules/attack/sequence        -> [engine/rules/modifiers, engine/rules/dice, engine/core/constants]
engine/rules/attack/gather          -> [engine/rules/weapons/catalog]
engine/rules/thresholds             -> [engine/rules/weapons/keywords, engine/rules/attached, engine/rules/hooks]
engine/rules/model-stats            -> [engine/rules/attached, engine/abilities/effect-primitives, engine/rules/hooks]
engine/rules/allocation             -> [engine/geometry/measurement]
engine/rules/casualty-preference    -> [engine/rules/allocation, engine/geometry/coherency, engine/geometry/measurement, engine/missions/objectives, ctx.controllers, ctx.settings]
engine/rules/fnp                    -> [engine/rules/dice, engine/abilities/effect-primitives, engine/rules/hooks]
engine/rules/damage                 -> [engine/rules/allocation, engine/rules/casualty-preference, engine/rules/fnp, engine/rules/dice, engine/rules/attached, engine/core/diff]
engine/rules/saves                  -> [engine/rules/damage, engine/rules/thresholds, engine/rules/model-stats, engine/rules/hooks]
engine/rules/mortal-wounds          -> [engine/rules/allocation, engine/rules/fnp, engine/rules/damage]
engine/rules/allocation-11e         -> [engine/rules/allocation, engine/rules/casualty-preference, engine/rules/saves, engine/rules/attached, engine/geometry/los]
engine/rules/hazardous              -> [engine/rules/attack/sequence, engine/rules/damage, engine/rules/weapons/keywords]
engine/rules/shootingtypes          -> [engine/rules/weapons/keywords, engine/geometry/measurement, engine/rules/hooks]
engine/rules/targeting              -> [engine/geometry/los, engine/geometry/engagement, engine/terrain, engine/rules/weapons/keywords, engine/rules/attached, engine/rules/shootingtypes, engine/rules/hooks]
engine/rules/attack/ranged          -> [engine/rules/attack/sequence, engine/rules/attack/gather, engine/rules/modifier-stack, engine/rules/modifier-ledger, engine/rules/targeting, engine/rules/thresholds, engine/rules/saves, engine/rules/allocation-11e, engine/rules/hazardous, engine/rules/mortal-wounds, engine/rules/hooks, engine/core/diff]
engine/rules/attack/reroll          -> [engine/rules/attack/sequence, engine/rules/hooks]
engine/rules/attack/overwatch       -> [engine/rules/attack/ranged, engine/rules/targeting, engine/geometry/measurement]
engine/rules/attack/melee           -> [engine/rules/attack/sequence, engine/rules/modifier-ledger, engine/rules/thresholds, engine/rules/saves, engine/rules/allocation-11e, engine/rules/fight, engine/rules/hooks]
engine/rules/validate/shoot         -> [engine/rules/targeting, engine/rules/shootingtypes, engine/rules/hooks]
engine/rules/charge                 -> [engine/geometry/engagement, engine/geometry/coherency, engine/terrain, engine/rules/attached, engine/abilities/effect-primitives, engine/rules/hooks]
engine/rules/fight                  -> [engine/geometry/engagement, engine/rules/attached, engine/rules/weapons/catalog]
engine/rules/fight-sequencer        -> [engine/rules/fight, engine/geometry/measurement, engine/rules/hooks]   (state in phase_state)
engine/rules/movetypes              -> [engine/geometry/measurement, engine/geometry/engagement, engine/geometry/coherency, engine/rules/dice, engine/rules/charge, engine/missions/objectives, engine/rules/hooks]
engine/rules/deadly-demise          -> [engine/rules/dice, engine/rules/damage, engine/geometry/measurement]
engine/rules/transport-destruction  -> [engine/rules/deadly-demise, engine/rules/movetypes, engine/geometry/measurement, engine/rules/damage]
engine/rules/reactive-move          -> [engine/rules/movetypes, engine/geometry/coherency, engine/missions/objectives]
engine/rules/actions                -> [engine/core/schema, engine/missions, engine/rules/hooks]
engine/rules/battleshock            -> [engine/rules/dice, engine/core/constants]
engine/rules/preview                -> [engine/rules/attack/sequence, engine/rules/modifier-stack, engine/rules/thresholds, engine/rules/weapons/keywords, engine/rules/targeting, engine/terrain, engine/rules/hooks]
engine/codex/{orks,custodes,space-marines,space-wolves} -> [engine/rules/hooks (implements), engine/rules/*, engine/abilities/*]   (Phase 3; registered via ctx, no import cycle)
web/tools/parity/replay             -> [engine/core, engine/state, engine/rng]
```
