# Port inventory: stratagems, abilities, codex layer

Status: read-only survey, 2026-12-21. Plan: `.llm/web-migration-plan.md` (§2.3 engine rules, §3 oracles, §4 phases).
All paths are relative to `40k/` unless they start with `web/` or `.llm/`. Line counts from `wc -l`.
"Traced" means I followed the code by reading it. Counts marked "grep" come from regex scans and are approximate
(they can over-count matches in comments and strings). Nothing in this file was executed against the running game.

Purity classes used below: **P** pure | **R** reads-state | **A** autoload-coupled (globals or the late-bound
`Common.autoload("X")` lookup) | **N** scene-tree/Node | **S** signals | **T** timers/frames/wall clock | **IO** file/network IO.
"W" marks code that **writes** state (diffs via `PhaseManager.apply_state_changes`, or in-place dict mutation, flagged separately).
Port targets are under `web/packages/`; `engine/src/...` means `web/packages/engine/src/...`.

---

## 1. Summary

**52 files, 51,977 lines** (`wc -l`), plus ~1,300 hook call sites on the engine side (grep; §6 R1).

| Group | Files | Lines | What it does |
|---|---|---|---|
| Managers (autoloads) | `StratagemManager` 5135, `UnitAbilityManager` 4509, `FactionAbilityManager` 2608, `EffectPrimitives` 1010 | 13,262 | Stratagem registry, validation (`can_use_stratagem`), use (`use_stratagem` → diffs + usage record), window offers, core 10e/11e stratagems (overwatch, heroic intervention, tank shock, grenade, command re-roll, epic challenge, counter-offensive, rapid ingress, explosives, crushing impact), active-effect expiry. Datasheet/leader/aura/enhancement ability application from a 348-row data table. Faction rules (Waaagh!, doctrines, detachment rules, 10e Ork detachments). EffectPrimitives = the effect-type → unit-flag vocabulary RulesEngine reads |
| Loaders / list rules | `FactionStratagemLoader` 1226, `LeaderPairingsLoader` 122, `codex/EnhancementRules11e` 354, `codex/ArmyDetachments11e` 212 | 1,914 | Parse `data/Stratagems.csv` (pipe CSV, 1,286 lines) into stratagem dicts (timing, target, effects text → effect list); Wahapedia leader pairings CSV; 40kdc enhancement/detachment JSON validation; multi-detachment / Dispositions pool |
| Rules helpers | `rules/AbilityRegistry` 292, `rules/UnitAbilities` 61 | 353 | Weapon special-rule token parser (`anti-x 4+`, `rapid fire 1` …); unified "unit has ability" query (datasheet or effect-granted) |
| Ork stratagems | `stratagems/ork_codex/*` (7 files) | 4,693 | Dispatcher `OrkCodex11e` + 5 group scripts (Fight, Movement, Other, Shooting, ShootingReactive) for the 40 `custom:ork11e` rows |
| Codex: Orks | `codex/orks/*` (4) | 6,012 | Army rules (Waaagh! war cry, Da Boss, Unstable Energies), 15 detachments, 38 enhancements, datasheet abilities |
| Codex: Custodes | `codex/custodes/*` (10) | 8,102 | Ka'tah army rule, 41 `custom:custodes11e` stratagems (dispatcher + 4 groups), 13 detachments, 29 enhancements, datasheet abilities |
| Codex: Space Marines | `codex/space_marines/*` (12) | 12,215 | Abilities A/B/C, 48 `custom:sm11e` stratagems (dispatcher + group A/B scripts), detachments A/B |
| Codex: Space Wolves | `codex/space_wolves/*` (9) | 5,426 | **Also the shared Astartes base**: `SWCommon` (helpers, Librarius, `is_sm_army`) and `SWArmyRules11e` (Combat Doctrines, the army rule of every SM army). SW abilities, 12 `custom:sw11e` stratagems, detachments, enhancements |

Shape of the code (traced):
- **Everything in `codex/**` and `stratagems/ork_codex/**` is `extends RefCounted` with `static func` only.** State is read through
  `Common.state()` / `Common.unit(id)`, which resolve autoloads late via `Engine.get_main_loop().root.get_node_or_null(name)`
  (`custodes/CustodesCommon.gd:24-41`, `stratagems/ork_codex/OrkCodexCommon.gd:23-36`, `space_wolves/SWCommon.gd:24-65`).
  This makes the layer **close to pure in shape** (functions of (state, ids) → diffs/offers) but globally coupled in practice.
  Port strategy: inject `ctx = {state, rng, data, measure, hooks, log}` into the same static API.
- Writes are mostly **diff lists** (`{"op":"set","path":"units.<id>.flags.<f>","value":v}`), which matches §2.3.2.
  Exceptions (in-place mutation, no diff) are listed in §3.4.
- Uniform handler API per stratagem group (`OrkCodex11e.gd:36-190`, mirrored by `CustodesCodex11e`, `SMCodex11e`, `SWCodex11e`):
  `handles / is_implemented / eligible_targets / validate / apply / clear / cp_cost_for / variant_label /
  allows_battle_shocked_target / ai_kind / ai_score`. Dispatch key is the CSV `id` column; a row is a codex row when its
  `effects_json` is the single marker `{"type":"custom:<codex>"}`. All 141 rows of the four armies carry a marker
  (`data/Stratagems.csv` col 12: ork11e 40, custodes11e 41, sm11e 48, sw11e 12).
- Abilities that are activated (not stratagems) ride the **same window framework** as 0-CP offers
  (`WINDOW_ABILITIES` / `EFFECT_TEXT` tables, e.g. `OrkAbilities11e.gd:1391-1440`, `SMAbilitiesA.gd:1439-1520`).
- Passive combat modifiers are aggregated through one `attack_mods / merge_attack_mods / defence_mods` chain per codex that
  RulesEngine calls (`OrkAbilities11e.gd:625-923`, `SMAbilitiesA.gd:535-749`, `CustodesAbilities.gd:363-611`).
- About **3.7k lines are data tables** that can be exported mechanically to JSON instead of hand-ported:
  `UnitAbilityManager.ABILITY_EFFECTS` (`:57-2950`, 2,894 lines, 348 rows), core stratagem defs
  (`StratagemManager.gd:277-623` + `:5012-5135`, 471 lines, 22 ids), `EffectPrimitives` type/flag maps (`:57-346`),
  FAM `DETACHMENT_ABILITIES/FREEBOOTER_ENHANCEMENTS/FACTION_ABILITIES/TAKTIKS` (`:47-147`, `:1117`), the codex
  `IMPLEMENTED`, `WINDOW_ABILITIES`, `EFFECT_TEXT` tables.
- **10e vs 11e.** `GameConstants.edition` is a `static var` defaulting to 11 (`rules/GameConstants.gd:27`). Large parts of
  StratagemManager and FAM are 10e-era and gated off at 11e (grep: 40 `edition` checks in StratagemManager, 25 in FAM).
  Notably the name-keyed **Ork detachment sweep** in `StratagemManager.gd:2444-3198` is only reached when `codex_for()`
  returns null (`:1895-1901` then `:2206`); since every ORK row is a `custom:ork11e` row, it looks unreachable for 11e Ork
  armies (traced, not executed; confirm with a coverage run before cutting it). See §6 R2 for the 10e decision.

---

## 2. Per-file tables

### 2.1 `autoloads/StratagemManager.gd` (5135) — `extends Node`, autoload

| Area (line range) | Lines | Purity | Depends on | Port target | Phase | Effort | Notes |
|---|---|---|---|---|---|---|---|
| Codex dispatch `codex_for`, CP overrides/discounts `_cus11e_stratagem_override`, `_sw11e_cp_discount`, `preview_cp_cost` (1-121) | 121 | A, R | 4 codex dispatchers, CustodesDetachments/Enhancements, SWDetachments, SMDetachmentsB, SMAbilitiesA/C (runtime `load()`) | `engine/src/stratagems/dispatch.ts`, `cost.ts` | 2 (framework) + 3 (per-codex overrides) | S | Chain of 5 codex cost hooks; becomes `hooks.stratagemCostDelta[]` |
| `WINDOW_WHEN_TEXT`, `CORE_WINDOW_STRATAGEMS` (122-178) | 57 | P (data) | — | `data/src/stratagems/windows.ts` | 2 | S | Window ids must match `scripts/40kdc/generate-stratagems.mjs` `KNOWN_WINDOWS` |
| State fields (179-272) | 94 | — | — | `state.stratagems.*` | 1-2 | S | See §3.1 |
| `_load_core_stratagems` (277-623) + `_load_core_stratagems_11e` (5012-5135) | 471 | P (data) | — | `data/src/stratagems/core.json` (exported) | 2 | S | 22 ids; 10e entries retired at 11e via `edition_max` (`:975`, `:5134`) |
| Faction loading `load_faction_stratagems_for_player`, `_mark_custom_implemented_stratagems`, owner queries (624-863) | 240 | A, R | FactionStratagemLoader, codex `is_implemented`, `_CUSTOM_IMPLEMENTED_NAMES` (220-252) | `engine/src/stratagems/registry.ts` | 2 | M | Registry is derived from `state.factions` + data: rebuild, do not serialise |
| `get_lord_of_deceit_cp_increase` (868-922) | 55 | A, R | GameState, Measurement | `engine/src/stratagems/cost.ts` | 3 (non-codex faction) | S | Callidus aura; not one of the four armies |
| VALIDATION `can_use_stratagem` (950-1208, **259 lines**), `_attached_unit_member_ids`, `_check_usage_restriction` (1227-1288) | 339 | A, R | GameState, RulesEngine, UnitAbilityManager, codex `validate`, battle-shock, out-of-phase flag | `engine/src/stratagems/validate.ts` | 2 | L | 11e 15.01 blanket once-per-phase rule (`:1240-1250`); phase-instance identity = (round, active player, phase) |
| USE `_safe_apply_state_changes` (1289-1308), `use_stratagem` (1309-1550, **242 lines**) | 262 | A, R, **W**, S, **T** | PhaseManager, GameEventLog, codex `apply`, `_apply_stratagem_effects` | `engine/src/stratagems/use.ts` | 2 | L | Applies diffs immediately (`:1437` CP/usage, `:1494` effects) AND returns them; emits `stratagem_used` (`:1531`); writes `Time.get_unix_time_from_system()` into the usage record (`:1428`). Codex follow-up passed through member `_last_codex_followup` (`:179`, set `:1899`, read `:1489-1492`) |
| QUERIES (1551-1618) | 68 | R | GameState | `engine/src/stratagems/query.ts` | 2 | S | |
| WINDOWS `window_when_text`, `get_window_offers` (1645-1752), `get_all_window_offers` | 125 | A, R | codex `eligible_targets`, 4 codex ability `window_offers`, detachment `window_offers`, Katah | `engine/src/stratagems/windows.ts` | 2 (framework) + 3 | M | The single offer surface the UI dialog and the AI read |
| Turn/phase lifecycle `on_phase_start/end`, `on_turn_start`, `on_battle_round_start`, `can_player_gain_bonus_cp` (1773-1803) | 31 | R | GameState | `engine/src/stratagems/lifecycle.ts` | 2 | S | Called by PhaseManager; becomes a phase-transition reducer |
| Out-of-phase flag (1806-1829) | 24 | R | — | `state.phase_state.out_of_phase` | 2 | S | Not serialised today (§3.1) |
| ACTIVE EFFECTS add/get/has/expire (1834-1882) | 49 | R | — | `engine/src/stratagems/effects.ts` | 2 | S | Expiry keys come from EffectPrimitives duration constants |
| `_apply_stratagem_effects` (1887-2280, **394 lines**) | 394 | A, R | codex `apply` (first), EffectPrimitives, MissionManager, RulesEngine, UnitAbilityManager | `engine/src/stratagems/apply.ts` | 2 | L | Structured `effects[]` → EffectPrimitives diffs; name-keyed 10e handlers after the codex check |
| `_clear_stratagem_flags` (2281-2443) | 163 | A, R, **in-place W** | codex `clear`, EffectPrimitives | `engine/src/stratagems/apply.ts` | 2 | M | `flags.erase(...)` without diffs (`:2306-2323` …) — must become `remove` diffs |
| Ork detachment sweep `_apply_ork_sweep_effects` (2444-2861, 418), `_clear_ork_sweep_flags` (2862-2999), helpers `_find_nearest_embarkable_transport`, `_find_run_em_down_buddies`, `_resolve_yooz_in_trouble_now`, `_find_nearest_friendly_keyword_unit` (3000-3198) | 755 | A, R, **RNG** | FactionAbilityManager, TransportManager, Measurement, RulesEngine.make_rng | `engine/src/stratagems/legacy/ork-sweep.ts` **or drop** | 3 (only if 10e kept) | L | Name-keyed, reached only for non-codex rows (see §1). D3 via `randi_range(1,3)` (`:2485`, `:2577`), D6 (`:3133`) |
| Enemy targets, grenade / rolling loot heap / deck fraggers eligibility, `execute_grenade` (3199-3611) | 413 | A, R, **W**, S, **T** | RulesEngine, Measurement, TerrainManager, ArmyListManager | `engine/src/stratagems/core/grenade.ts` | 2 | M | `execute_grenade` emits signal (`:3580`) and timestamps (`:3509`); loot-heap/deck-fraggers are 10e Ork |
| Epic challenge, command re-roll (3612-3706) | 95 | R | GameState | `engine/src/stratagems/core/reroll.ts` | 2 | S | |
| Counter-offensive eligibility (3707-3874) | 168 | R | RulesEngine (engagement) | `engine/src/stratagems/core/counteroffensive.ts` | 2 | M | Takes a `game_state_snapshot` argument already — easy to make pure |
| Tank shock `get_tank_shock_eligible_targets`, `execute_tank_shock` (3875-4056) | 182 | A, R, **W**, S, **T** | RulesEngine, Measurement | `engine/src/stratagems/core/tank-shock.ts` | 2 | M | signal `:4023`, timestamp `:3960` |
| Fire overwatch eligibility 10e/11e (4057-4303) + execution (4816-4925) | 357 | A, R, W | RulesEngine, Measurement | `engine/src/stratagems/core/overwatch.ts` | 2 | M | 11e grants SNAP shooting (ShootingTypes) |
| Heroic intervention 10e/11e (4304-4563) | 260 | A, R | RulesEngine, Measurement | `engine/src/stratagems/core/heroic-intervention.ts` | 2 | M | |
| Reactive/proactive stratagem lists for shooting/fight/phase (4564-4815) | 252 | R | GameState, FactionStratagemLoader | `engine/src/stratagems/windows.ts` | 2 | M | Older 10e entry points beside `get_window_offers` |
| `reset_for_new_game`, `get_state_for_save`, `load_state` (4947-5011) | 65 | R, W | GameState | serializer section | 1 | S | `load_state` rebuilds definitions from `state.factions` (`:4994`) |

### 2.2 `autoloads/UnitAbilityManager.gd` (4509) — `extends Node`, autoload

| Area (line range) | Lines | Purity | Depends on | Port target | Phase | Effort | Notes |
|---|---|---|---|---|---|---|---|
| `ABILITY_EFFECTS` table (57-2950) | 2,894 | P (data) | — | `data/src/abilities/ability-effects.json` (exported by a Godot tool) | 2 | S | 348 rows: condition, effects[], target, attack_type, implemented, aura_range, target_weapon_names. Export, do not hand-port |
| `_inject_weapon_filter` (2955-3008) | 54 | P | — | `engine/src/abilities/unit.ts` | 2 | S | |
| State (2968-3008) + `_ready` | 40 | — | — | `state.abilities.*` | 2 | S | §3.1 |
| Phase lifecycle `on_phase_start/end`, `on_movement_phase_*` (3016-3047) | 32 | A | PhaseManager | `engine/src/abilities/lifecycle.ts` | 2 | S | |
| Apply leader / unit abilities (3048-3278) | 231 | A, R, W | GameState, PhaseManager, GameEventLog | `engine/src/abilities/unit.ts` | 2 | M | Writes diffs; per-phase "applied" ledger |
| Enhancement abilities (3279-3412) | 134 | A, R, W | RulesEngine, OrkEnhancements11e (runtime load) | `engine/src/abilities/enhancements.ts` | 2-3 | M | |
| Auras: collect sources, range test, apply, non-stacking (3413-3657) | 245 | A, R, W | Measurement (edge-to-edge) | `engine/src/abilities/auras.ts` | 2 | M | Same aura from several sources does not stack (`_active_aura_effects`) |
| Aura queries, battle-shock bonus (3658-3757) | 100 | R | GameState | `engine/src/abilities/auras.ts` | 2 | S | |
| `roll_big_booms_concussive_wave` (3758-3852) | 95 | R, **RNG (unseeded)** | GameEventLog | `engine/src/codex/orks/abilities.ts` | 3 | S | `RandomNumberGenerator.new(); rng.randomize()` when `rng_seed < 0` (`:3824-3828`); the only caller passes no seed (`phases/ShootingPhase.gd:1557`) → **not replayable even in test-seed mode** |
| `_apply_eligibility_effects` (3853-3987) | 135 | A, R, W | PhaseManager | `engine/src/abilities/unit.ts` | 2 | M | advance/fall-back-and-X grants |
| Clear effects (3988-4017) | 30 | R | EffectPrimitives | `engine/src/abilities/unit.ts` | 2 | S | |
| Query helpers: once-per-battle/round, Throat Slittas, Sticky Objectives, Omni-scramblers, Sneaky Surprise, Deadly Demise, Outflank, Scatter (4018-4334) | 317 | A, R | MissionManager, RulesEngine | `engine/src/abilities/query.ts` | 2 (generic) / 3 (Ork names) | M | Many are 10e Ork names |
| Static `unit_has_leader_ability`, `get_ability_attack_type` (4341-4381) | 41 | P | — | `engine/src/abilities/query.ts` | 2 | S | |
| Helpers, objective range, phase predicates (4382-4479) | 98 | A, R | MissionManager | `engine/src/abilities/query.ts` | 2 | S | |
| Save/load/reset (4480-4509) | 30 | R | — | serializer | 1 | S | `_once_per_battle_order`, `_gilded_champion_block` not saved (§3.1) |

### 2.3 `autoloads/FactionAbilityManager.gd` (2608) — `extends Node`, autoload

| Area (line range) | Lines | Purity | Depends on | Port target | Phase | Effort | Notes |
|---|---|---|---|---|---|---|---|
| Constants: detachment/faction ability tables, Freebooter enhancements (1-147) | 147 | P (data) | — | `data/src/factions/*.json` | 2-3 | S | Mostly 10e |
| State (148-215) | 68 | — | — | `state.faction.*` | 2 | S | 16 fields, all saved (§3.1) |
| Detection `detect_faction_abilities`, `player_has_ability` (216-267) | 52 | A, R | GameState | `engine/src/abilities/faction.ts` | 2 | S | |
| Waaagh! activation/effects/queries, Da Boss Iz Watchin' (268-550) | 283 | A, R, **in-place W** | GameEventLog, RulesEngine | `engine/src/codex/orks/waaagh.ts` | 3 | M | `_apply_waaagh_effects` sets `unit["flags"][...]` directly (`:457-467`) |
| Plant the Waaagh! Banner (551-661) | 111 | A, R, in-place W | GameEventLog | `engine/src/codex/orks/waaagh.ts` | 3 | S | 10e (OA-46) |
| Detachment abilities: combat doctrines (10e), Get Stuck In, Mob Mentality, keyword grants (662-942) | 281 | A, R, in-place W | RulesEngine, ArmyDetachments11e | `engine/src/abilities/faction.ts` | 2-3 | M | Doctrines here are **edition 10 only**; 11e doctrines live in `SWArmyRules11e` |
| Passive Ork detachment rules incl. `process_try_dat_button` (943-1103) | 161 | A, R, **RNG**, in-place W | RulesEngine.make_rng | `engine/src/codex/orks/detachments.ts` | 3 | M | Rolls dice when a unit is **selected** to shoot/fight (`:1042-1092`; callers `ShootingPhase.gd:1274`, `FightPhase.gd:996`) and writes flags in place |
| Taktiks (Lissen 'Ere), loot objective, Here Be Loot, Bash and Grab (1106-1652) | 547 | A, R, RNG, in-place W, N | Measurement, MissionManager, CommandPhase (runtime load) | `engine/src/codex/orks/legacy-10e.ts` **or drop** | 3 (10e) | M | `can_issue_taktik` returns "10th-edition rule" at 11e (`:1165`) |
| Freebooter Krew enhancements: Da Kaptin, Bionik Workshop, Razgit (1653-2120) | 468 | A, R, RNG, W | MissionManager, PhaseManager, UnitAbilityManager | `engine/src/codex/orks/legacy-10e.ts` **or drop** | 3 (10e) | M | `get_redeploy_enhancement` delegates to codex at 11e (`:2016`) |
| Green Tide helpers, Da Big Hunt prey (2121-2372) | 252 | A, R | Measurement, TerrainManager, UnitAbilityManager | `engine/src/codex/orks/*` | 3 | M | Prey is 10e (`:2522`) |
| `force_battle_shock_test` (2377-2436) | 60 | A, R, RNG | RulesEngine, CommandPhase, SMDetachmentsB (runtime load) | `engine/src/rules/battle-shock.ts` | 2 | S | 2D6 with Tempered in Battle re-roll (`:2392-2401`) |
| Ka'tah query, `on_command_phase_start` (2445-2538) | 94 | A, R | GameState, codex | `engine/src/abilities/faction.ts` | 2-3 | S | |
| Save/load (2539-2608) | 70 | R, in-place W | GameState | serializer | 1 | S | `load_state` writes `state.board.loot_objective` and unit flags directly (`:2578-2600`) |

### 2.4 `autoloads/EffectPrimitives.gd` (1010) — `class_name EffectPrimitivesData`, used statically

| Area (line range) | Lines | Purity | Depends on | Port target | Phase | Effort | Notes |
|---|---|---|---|---|---|---|---|
| Duration / effect-type / flag-name constants, `_EFFECT_FLAG_MAP`, `_INSTANT_EFFECTS` (1-346) | 346 | P (data) | — | `engine/src/effects/vocabulary.ts` | 2 | S | Generate from a Godot dump to keep names exact |
| `apply_effects`, `_apply_single_effect`, keyword/precision grants (351-491) | 141 | P (returns diffs) | PhaseManager (only in a doc path) | `engine/src/effects/primitives.ts` | 2 | S | Already `f(effects, unit_id) → diffs` |
| `clear_effects`, `get_flag_names_for_effects` (496-610) | 115 | P | RulesEngine (flag list) | `engine/src/effects/primitives.ts` | 2 | S | |
| Query helpers `has_effect_* / get_effect_*` (611-925) | 315 | P over a unit dict, **+ lazy codex hooks** | 13 codex scripts via runtime `load()` caches (`:630-891`) | `engine/src/effects/query.ts` + `hooks` | 2 (+3 hooks) | M | 53 small functions; codex contributions (invuln, FNP, AP worsen, -1 D, fall-back-and-shoot, charge re-roll …) are folded in here → replace `load()` with `ctx.hooks` |
| Weapon-filter queries, `clear_all_effect_flags` (926-974) | 49 | P / in-place W | — | `engine/src/effects/query.ts` | 2 | S | `clear_all_effect_flags` erases in place |
| Classification (975-1010) | 36 | P | — | `engine/src/effects/vocabulary.ts` | 2 | S | |

RulesEngine calls into EffectPrimitives ~129 times (grep) — this is Phase 2 core, not optional.

### 2.5 Loaders and list-building rules

| File / area (line range) | Lines | Purity | Depends on | Port target | Phase | Effort | Notes |
|---|---|---|---|---|---|---|---|
| `FactionStratagemLoader.gd` CSV parse (21-77) | 57 | **IO** | FileAccess `res://data/*.csv` | `data/src/csv.ts` | 1 | S | Pipe-separated; quoted fields |
| … faction codes (78-176), stratagem load (177-287), row parse (288-390) | 302 | P after IO | StratagemManager (owner registration) | `data/src/stratagems/loader.ts` | 1 | M | |
| … timing / description / target / effects text parsing (391-1046) | 656 | P (RegEx ×8) | RulesEngine (one helper in `_map_effects`) | `data/src/stratagems/parse.ts` | 1 | L | Heuristic English-text → effects mapper (`_map_effects` 806-1034, 229 lines; `_parse_target` 567-707). Oracle: dump Godot's parsed `stratagems` dict (§5) |
| … restrictions, `unit_matches_target`, `get_faction_stratagems_for_trigger` (1047-1226) | 180 | P | — | `engine/src/stratagems/targeting.ts` | 2 | M | `unit_matches_target` is runtime targeting, not loading |
| `LeaderPairingsLoader.gd` (122) | 122 | IO, A | `data/Datasheets.csv`, `Datasheets_leader.csv`; CharacterAttachmentManager | `data/src/leader-pairings.ts` | 1 | S | |
| `codex/EnhancementRules11e.gd` (354) | 354 | IO (40kdc JSON) + P, static cache (`:33-35`) | `data/40kdc/enhancements.json`, `detachments.json` | `data/src/enhancements/rules.ts` | 1 | M | Army validation, bearer restriction phrase matching (RegEx) |
| `codex/ArmyDetachments11e.gd` (212) | 212 | R, A (`_state()` via main loop `:69`) | GameState, EnhancementRules11e | `engine/src/codex/army-detachments.ts` | 1-2 | S | Detachment-point pool, Force Disposition choices; also used by MainMenu/lobbies |

### 2.6 Rules helpers

| File / area | Lines | Purity | Depends on | Port target | Phase | Effort | Notes |
|---|---|---|---|---|---|---|---|
| `rules/AbilityRegistry.gd` (292): token parser, validate, display, per-target applicability, blast/cleave bonus | 292 | P (RegEx) | — | `engine/src/abilities/registry.ts` | 2 | S | Used by RulesEngine, ModifierStack, ShootingType, ArmyListManager, AI |
| `rules/UnitAbilities.gd` (61): `unit_has`, `is_super_heavy_walker`, `has_datasheet_ability` | 61 | P | EffectPrimitives flag names | `engine/src/abilities/registry.ts` | 2 | S | |

### 2.7 Ork stratagems `scripts/stratagems/ork_codex/` (4,693)

| File / area (line range) | Lines | Purity | Depends on | Port target | Phase | Effort | Notes |
|---|---|---|---|---|---|---|---|
| `OrkCodex11e.gd` dispatcher (1-191) | 191 | P | group scripts, StratagemManager (implemented ids) | `engine/src/codex/orks/stratagems/index.ts` | 3 | S | Same API as the other 3 dispatchers → one generic `CodexDispatcher` |
| `OrkCodexCommon.gd` late-bound autoloads (19-51), state access (52-150), distances (151-188), flag diffs (189-214) | 214 | A, N (main loop), R | GameState, RulesEngine, StratagemManager, Measurement, DebugLogger | `engine/src/codex/common.ts` | 3 (start) | S | Merge with CustodesCommon/SWCommon (§6 R7) |
| `OrkCodexFight.gd` handler API (1-274), checks (275-389), 7 stratagems (390-854), AI scoring (855-1026) | 1026 | R/A | PhaseManager (`current_phase_instance` `:319`), TransportManager, Measurement, MissionManager | `.../stratagems/fight.ts` + `ai/src/codex/orks/fight.ts` | 3 (+4 AI) | M | Reads live FightPhase method `_ork11e_group_selected_to_fight` |
| `OrkCodexMovement.gd` handler API (1-323), eligibility (324-486), geometry (487-597), objectives (598-715), reactive moves (716-737), READIED BRAWLERS, WHERE D'YA FINK, DREAD POWER, DELICIOUS EATING SQUIGS (738-1167) | 1175 | R/A, RNG (+unseeded fallback `:730`), in-place W | AIPlayer (`:276-282`), MissionManager, FactionAbilityManager, Measurement, RulesEngine | `.../stratagems/movement.ts` | 3 | L | `_revive_position` (1036-1146, 111 lines) placement search — geometry heavy; MovementPhase/FallBackMove consume public helpers |
| `OrkCodexOther.gd` handler API (1-178), helpers (179-313), MOB MENTALITY, BREAKIN' HEADS, IMPENDING KRUNCH, FLYIN' HEADBUTT, INFESTED WAR ZONE (314-796) | 796 | R/A | CommandPhase (runtime load), FactionAbilityManager, GameEventLog, UnitAbilityManager | `.../stratagems/other.ts` | 3 | M | Mortal wounds helper `:262-289` |
| `OrkCodexShooting.gd` (511) | 511 | R/A | Measurement, StratagemManager | `.../stratagems/shooting.ts` | 3 | M | Firing-deck attack counting `:443-475` |
| `OrkCodexShootingReactive.gd` handler API (1-260), HULKING BRUTES, GROT SHIELDS, GRAB IT, GUN-CRAZY SHOW-OFFS (289-578), AI scoring (579-780) | 780 | R/A | MissionManager, ReactiveMove11e | `.../stratagems/shooting-reactive.ts` + `ai/...` | 3 (+4) | M | 12 AI scoring functions (~200 lines) are AI, not rules |

### 2.8 Codex: Orks `scripts/codex/orks/` (6,012)

| File / area (line range) | Lines | Purity | Depends on | Port target | Phase | Effort | Notes |
|---|---|---|---|---|---|---|---|
| `OrkAbilities11e.gd` header/flag consts (1-203) | 203 | P (data) | — | `engine/src/codex/orks/abilities.ts` | 3 | S | |
| … names, usage limits (204-425) | 222 | R, RNG fallback (`_d6` `:353-356` → global `randi_range`) | GameEventLog | same | 3 | S | Usage limits stored as unit/player flags (good: already in state) |
| … geometry helpers (426-622) | 197 | R/A | Measurement, MissionManager, RulesEngine, TerrainManager | same | 3 | M | |
| … `attack_mods` (655-822, **168 lines**), `defence_mods` (854-879) | 299 | R | RulesEngine, Measurement | `.../abilities-combat.ts` | 3 | M | Feeds the RulesEngine WP-O6 aggregator |
| … movement/charge passives, battle-shock, riled up, healing, strategic reserves (924-1273) | 350 | R, returns diffs | FactionAbilityManager, StratagemManager, PhaseManager | same | 3 | M | |
| … expiry `on_phase_transition` (1274-1379) | 106 | R, returns diffs | StratagemManager | same | 3 | S | Called from `PhaseManager.transition_to_phase` |
| … activated abilities `_targets` (1503-1791, **289 lines**), `_apply` (2001-2220, 220 lines) (1382-2293) | 912 | R/A, W | Measurement, StratagemManager | `.../abilities-activated.ts` | 3 | L | Offers through the window framework |
| … AI (2294-2349), automatic triggers on charge/disembark/advance (2350-2488) | 195 | R, W | MissionManager | `ai/src/codex/orks/abilities.ts` + engine | 3 (+4) | S | |
| `OrkArmyRules11e.gd` (462): helpers, Waaagh! free re-roll + War Cry, Da Boss +1CP, Unstable Energies psyker budget | 462 | R/A, W | FactionAbilityManager, ToastManager (`:84`), TutorialManager (`:130`), GameEventLog | `engine/src/codex/orks/army-rules.ts` | 3 | M | Toast/tutorial calls → engine events. `_reported_blocks` static (`:447`) is log dedupe |
| `OrkDetachments11e.gd` basics (145-362), BATTLELINE grants, combat mods (363-580), eligibility (581-666), 'Ard as Nails, Try Dat Button! (667-807), Unpredictable Genius (808-999), Wurrband psychic (1000-1184), rule offers (1185-1295), lifecycle (1296-1339) | 1339 | R/A, RNG (`_rng(rng_seed)` `:868` — the one site that takes a seed), W | CommandPhase, MissionManager, FactionAbilityManager, StratagemManager, **AIPlayer** (`:902-904`), ToastManager (`:287`) | `engine/src/codex/orks/detachments.ts` | 3 | L | Rules branch on "is this player an AI" (`ug_on_targets_confirmed` `:896`) |
| `OrkEnhancements11e.gd` basics (160-311), data (312-359, **IO** `FileAccess` `:343-345`, cache `_data_cache` `:316`), list-build (362-485), army validation (488-613), passive combat (614-815), movement/grants (816-1041), psychic/leadership/redeploy (1042-1080), activated (1081-1380), shooting hooks (1381-1474), phase transitions incl. Surly (1475-1654), Smoky Gubbinz cover (1655-1723) | 1723 | R/A, IO, W | ArmyListManager, RulesEngine, Measurement, TerrainManager, UnitAbilityManager, data/40kdc | `engine/src/codex/orks/enhancements.ts` (+ `data/src/enhancements`) | 3 (list-build part 1) | L | `smoky_gubbinz_cover` does its own segment-circle LoS in px (`:1665-1723`) |

### 2.9 Codex: Custodes `scripts/codex/custodes/` (8,102)

| File / area (line range) | Lines | Purity | Depends on | Port target | Phase | Effort | Notes |
|---|---|---|---|---|---|---|---|
| `CustodesCommon.gd` (484): late-bound autoloads (20-61), state access (62-201), distances (202-246), stratagem helpers incl. `roll_dice` (247-442), flag diffs (443-484) | 484 | A, N (main loop), R, RNG | GameState, RulesEngine, PhaseManager, StratagemManager, MissionManager, Measurement, DebugLogger, GameEventLog | `engine/src/codex/common.ts` | 3 | S | `roll_dice` D3 = `ceil(d6/2)` (one D6 draw) and unseeded fallback `randi_range` (`:357-375`) |
| `CustodesKatah.gd` (744): identity, readied state, phase hooks (242-324), Ka'tah windows (325-495), effects/FNP (496-594), Anathema Psykana warlord rule (595-619), favoured Ka'tah API (620-678), AI (679-744) | 744 | R/A, W | ArmyDetachments11e, StratagemManager, RulesEngine | `engine/src/codex/custodes/katah.ts` (+ `ai/...`) | 3 | M | |
| `CustodesCodex11e.gd` (462): dispatcher (1-185), engine hooks `apply_hit_bits`/`apply_wound_bits`/`auto_single_reroll_wound` … (186-462) | 462 | R/A | 4 group scripts, RulesEngine | `engine/src/codex/custodes/stratagems/index.ts` | 3 | M | |
| `CustodesCodexFight.gd` (769) handler API (120-377), checks (378-606), effect consumers (607-769) | 769 | R/A | Measurement, **live FightPhase** (`_fight_phase()` `:566-590`: `sequencer_11e`, `_ork11e_group_selected_to_fight`) | `.../stratagems/fight.ts` | 3 | M | Needs FightSequencer state in `phase_state` |
| `CustodesCodexMovement.gd` (694) handler API, checks, IMPENETRABLE BASTION, NO ESCAPE reactive charge (513-585), RAPID REACTIONS forced shooting (586-636) | 694 | R/A, RNG | ReactiveMove11e, CustodesCodexOther | `.../stratagems/movement.ts` | 3 | M | Auto-resolves a charge (2D6) and a shooting attack inside a stratagem |
| `CustodesCodexOther.gd` (573): handler API, checks, VICTORY BEFORE DEATH, GILDED CHAMPION, UNLEASH THE LIONS (splits a unit into one-model units `:501-557`) | 573 | R/A, W | UnitAbilityManager (once-per-battle restore) | `.../stratagems/other.ts` | 3 | M | Unit split creates new unit ids — id scheme must match for hash parity |
| `CustodesCodexShooting.gd` (591) | 591 | R/A | RulesEngine, GameState | `.../stratagems/shooting.ts` | 3 | M | |
| `CustodesDetachments.gd` (1220): keys/flags consts (1-153), basics (154-338), favoured Ka'tah (339-473), combat mods (474-776), BATTLELINE grant, Creeping Dread (777-878), rule offers (879-1175), lifecycle (1176-1220) | 1220 | R/A, RNG (`_d6` returns **1** when no RNG `:282`), W | ToastManager (`:270`), **AIPlayer** (`:284-286`), MissionManager, FactionAbilityManager, RulesEngine, StratagemManager | `engine/src/codex/custodes/detachments.ts` | 3 | L | Static ledger `_magna_used` (`:152`) |
| `CustodesEnhancements.gd` (1234): keys (48-194), basics, list-build (343-416), combat, movement/charge/fight (506-621), stratagem overrides (622-664), Superior Creation (665-763), rule offers (764-1144), AI (1145-1200), lifecycle | 1234 | R/A, W | ArmyListManager, ToastManager (`:323`), Measurement, TransportManager, PhaseManager, CommandPhase | `engine/src/codex/custodes/enhancements.ts` | 3 | L | Static ledger `_orb_hits` (`:1092`) fed by RulesEngine hit tally |
| `CustodesAbilities.gd` (1331): names/usage (145-295), geometry (296-360), `attack_mods` (411-500), defensive (526-611), movement/charge/misc (612-751), expiry `on_phase_transition` (760-849), activated abilities `_targets` (937-1096), `use`, `_apply` (812-1309), AI (1310-1331) | 1331 | R/A, W | UnitAbilityManager, RulesEngine, PhaseManager, StratagemManager, **NetworkManager** (`:896`), ScenarioRunner policy `offers_suppressed` (`:864`) | `engine/src/codex/custodes/abilities.ts` | 3 | L | |

### 2.10 Codex: Space Marines `scripts/codex/space_marines/` (12,215)

All SM files preload `../space_wolves/SWCommon.gd`; several read Combat Doctrines from `SWArmyRules11e` (§6 R6).

| File / area (line range) | Lines | Purity | Depends on | Port target | Phase | Effort | Notes |
|---|---|---|---|---|---|---|---|
| `SMAbilitiesA.gd` (2306): consts (1-245), names/usage (246-445), Librarius budget (448-534), `attack_mods` (582-697, 116), defensive/misc (750-858), Machine Spirit (859-885, static ledger `:867`), stratagem overrides (886-971), TELEPORT HOMER (972-1102), transports/assault ramp/drop pod (1103-1232), army-load wargear (1233-1335), expiry + extra doctrines (1336-1434), activated `_targets` (1700-1961, **262 lines**), `use`, `_apply` (1435-2251), AI (2252-2306) | 2306 | R/A, W | UnitAbilityManager, RulesEngine, TerrainManager, StratagemManager, ArmyListManager, PhaseManager, Measurement, **NetworkManager** (`:1527-1529`: phase-start offers disabled when networked), ScenarioRunner `offers_suppressed` (`:1497`) | `engine/src/codex/space-marines/abilities-a.ts` | 3 | L | |
| `SMAbilitiesB.gd` (1829): names/usage, Librarius, `attack_mods` (605-718), defensive/misc (713-908), army-load (909-950), expiry/InSv (951-1056), TELEPORT HOMER, TACTICAL FLUIDITY auto fall-back (1164-1248, `_auto_fall_back_diffs` 119 lines), activated (1249-1805), AI | 1829 | R/A, W | MissionManager, TransportManager, ArmyListManager, Measurement, NetworkManager, StratagemManager | `.../abilities-b.ts` | 3 | L | Auto fall-back placement = geometry search |
| `SMAbilitiesC.gd` (1932): names/usage, `attack_mods` (466-568), defensive/misc incl. `stratagem_override` (621-930), automatic triggers (931-1057), expiry/permanent grants (1058-1134), activated `_targets` (1291-1501, 211 lines) (1135-1798), battle formations Thunderhawk/Cerebrex (1799-1880), Strategium redeploy (1881-1897), AI | 1932 | R/A, W | ArmyListManager, MissionManager, NetworkManager, PhaseManager, TransportManager, StratagemManager, FactionAbilityManager | `.../abilities-c.ts` | 3 | L | |
| `SMCodex11e.gd` (476): group-A dispatcher API (33-272), engine hooks `filter_hit_stack`/`modify_ap`/`apply_wound_bits` … (273-476); lazy `_group_b` cache (`:96-97`) | 476 | R/A | SMCodexA* scripts, SMCodexB, RulesEngine, TransportManager | `.../stratagems/index.ts` | 3 | M | |
| `SMCodexACombat.gd` (664) | 664 | R/A | TerrainManager, live phase (`current_phase_instance` `:540`) | `.../stratagems/a-combat.ts` | 3 | M | |
| `SMCodexACommand.gd` (609): handler API, Machine Spirit consumers, MORTIS SNARES trigger (322-448) | 609 | R/A, W | TerrainManager | `.../stratagems/a-command.ts` | 3 | M | **Static movement baseline** `_snare_settled/_snare_state/_snare_action_type` (`:77-79`) keyed by action type |
| `SMCodexAMovement.gd` (822): handler API, checks, WIND-SWIFT EVASION fight move (573-822) | 822 | R/A, **N/S** (writes `phase.sm11e_fight_move`, `phase._window_sync_diffs`, emits `ork11e_reactive_move_*` on the phase `:623,:732,:743`), RNG (desperate escape) | MovementPhase, ReactiveMove11e, TransportManager, Measurement | `.../stratagems/a-movement.ts` | 3 | L | Branches on `phase._is_ai_window_decider(player)` (`:620`); 25 phase-instance member accesses (grep) |
| `SMCodexB.gd` (257), `SMCodexBAction.gd` (814), `SMCodexBCombat.gd` (673) | 1744 | R/A | CommandPhase, FactionAbilityManager, Measurement, RulesEngine, TerrainManager, MissionManager, TransportManager, live FightPhase (`SMCodexBCombat.gd:585`) | `.../stratagems/b-*.ts` | 3 | L | `SMCodexBAction._check` is 114 lines (`:439`) |
| `SMDetachmentsA.gd` (1095): basics, enhancement ownership, list-build (342-398), attack mods (399-465), single-die re-roll ledger (466-501, static `_reroll_one_used` `:166`), movement hooks, lifecycle (558-655), rule cards (656-1095) | 1095 | R/A, W | ModifierStack, ReactiveMove11e, TerrainManager, TransportManager, ArmyListManager, NetworkManager (`:700`) | `.../detachments-a.ts` | 3 | L | |
| `SMDetachmentsB.gd` (738): mastery doctrine extras, Death Blow, attack/defence mods, OC, Tempered in Battle, Laurels of Vigilance CP discount, Tactical Insight, Narthecis Gauntlet heal (588-738) | 738 | R/A, W | RulesEngine, StratagemManager, FactionAbilityManager, NetworkManager (`:635`), ToastManager (`:675`) | `.../detachments-b.ts` | 3 | M | Called from SWArmyRules11e (doctrine limits) and FAM (battle-shock re-roll) |

### 2.11 Codex: Space Wolves / shared Astartes `scripts/codex/space_wolves/` (5,426)

| File / area (line range) | Lines | Purity | Depends on | Port target | Phase | Effort | Notes |
|---|---|---|---|---|---|---|---|
| `SWCommon.gd` (842): late-bound autoloads, state, distances, stratagem helpers incl. `roll_dice` (251-446), flag diffs, SW specifics (491-526), Combat Doctrines state (527-573), group helpers, **`is_sm_army`** (661-675), **Librarius** budget (676-822), Strategic Acumen ledger | 842 | A, N (main loop), R, RNG | GameState, RulesEngine, PhaseManager, StratagemManager, Measurement, MissionManager | `engine/src/codex/astartes/common.ts` (+ shared `codex/common.ts`) | 3 (with SM) | M | **Shared by every SM file** |
| `SWArmyRules11e.gd` (579): Combat Doctrines state/effects/selection (113-362), **command panel UI** `build_command_ui` (363-428: `Button.new()`, `pressed.connect`), Transhuman Strategist, Curse of the Wulfen, Sons of Russ validation | 579 | R/A, **N, S (UI)** | ArmyDetachments11e, SMDetachmentsB, GameEventLog, MissionManager, TransportManager | rules → `engine/src/codex/astartes/combat-doctrines.ts`; UI (363-428) → `apps/game` | 3 (rules, with SM) / 5 (UI) | M | Doctrines are the army rule of **every** SM army |
| `SWCodex11e.gd` (236) + `SWCodexCombat` (459) + `SWCodexCommand` (271) + `SWCodexMovement` (328) | 1294 | R/A | RulesEngine, StratagemManager, TerrainManager | `engine/src/codex/space-wolves/stratagems/*` | 3 | M | |
| `SWAbilities11e.gd` (1841): names/usage, Librarius, `attack_mods` (521-616), defensive/misc, Hunting Hounds OC, Fight on Death (901-932), army-load, **unit splits** Old Greymanes / Let Loose the Wolves (1009-1160, `split_diffs` 97 lines), expiry, activated `_targets` (1388-1568), AI | 1841 | R/A, W | UnitAbilityManager, RulesEngine, MissionManager, ArmyListManager, PhaseManager, NetworkManager, StratagemManager, ScenarioRunner policy (`:1285`) | `engine/src/codex/space-wolves/abilities.ts` | 3 | L | Unit split creates unit ids |
| `SWDetachments11e.gd` (437): CP discount (Champions of Fenris), Howling Onslaught + **UI** `build_command_ui` (277-301), attack mods, Howlmaw offers, Master of Wolves validation | 437 | R/A, **N, S (UI)** | GameState, StratagemManager, RulesEngine | engine + `apps/game` (UI part) | 3 / 5 | M | |
| `SWEnhancements11e.gd` (433): list-build, attack mods, attach restrictions, redeploy, Grimnar's Mark override, Howlmaw | 433 | R/A, W | ArmyListManager, CharacterAttachmentManager, FactionAbilityManager, ToastManager (`:401`) | `engine/src/codex/space-wolves/enhancements.ts` | 3 | M | |

### 2.12 Effort roll-up (rough)

| Port unit | Lines | Hand-port | Mechanical export | Phase |
|---|---|---|---|---|
| Loaders + list rules + rules helpers | 2,267 | ~2.2k | — | 1-2 |
| Generic stratagem framework + core stratagems + EffectPrimitives + UAM/FAM generic parts | ~9k | ~5.5k | ~3.7k data tables | 2 |
| Orks (codex + stratagems + FAM 11e Ork parts) | ~11.5k | ~10k | — | 3 (first) |
| Custodes | 8.1k | 8.1k | — | 3 (first) |
| Astartes base (SWCommon + SWArmyRules11e) + Space Marines | ~13.6k | ~13.6k | — | 3 |
| Space Wolves proper | ~4k | ~4k | — | 3 |
| AI scoring functions inside codex (~102 `ai_*`/`_*_score` functions, grep) | ~4-5k est. | move to `ai` | — | 4 |
| 10e-only code (Ork sweep 2444-3198, FAM 10e Ork detachments/Freebooter/Taktiks/Prey, 10e core defs) | ~3-4k est. | **drop or defer** (§6 R2) | — | — |

---

## 3. Hidden state that must become serialisable

`ActionLogger.replay_hash` (`autoloads/ActionLogger.gd:410-427`) hashes only `units`, `players`, `factions` and 6 `meta` fields.
**None of the state below is in the replay hash**, so a divergence in it shows up actions later, as a unit-flag difference.
Recommendation: put all of it under `state` so the JS hash covers it, and add a Godot-side "extended hash" to the bundle
exporter that includes the three manager dumps (`GameState.gd:1498-1520`).

### 3.1 Manager member fields

| Field | Where | Saved in `get_state_for_save`? | Proposed home |
|---|---|---|---|
| `stratagems` (definitions) | `StratagemManager.gd:186` | no (rebuilt in `load_state` `:4994`) | derived registry in `ctx`, not state |
| `_usage_history` | `:189` | yes (`:4966`) | `state.stratagems.usage[player][]`; drop `timestamp` (`:1428`) or move it out of the hashed view |
| `active_effects` | `:204` | yes | `state.stratagems.active_effects` |
| `_player_faction_stratagems` | `:208` | yes | derive from `state.factions` |
| `_last_codex_followup` | `:179` | no (per call) | return value of `apply()` |
| `_out_of_phase_action_active/_player/_unit_id` | `:253-255` | **no** | `state.phase_state.out_of_phase` |
| `_gilded_champion_units_used` | `:260` | **no**, and **not cleared** by `reset_for_new_game` (`:4947-4957`) | `state.stratagems.gilded_champion_used` |
| `_active_ability_effects`, `_applied_this_phase`, `_active_aura_effects`, `_once_per_battle_used`, `_once_per_round_used`, `_scatter_used_this_turn` | `UnitAbilityManager.gd:2976-3007` | yes (`:4480`) | `state.abilities.*` |
| `_once_per_battle_order`, `_gilded_champion_block` | `UnitAbilityManager.gd:2993`, `:2998` | **no** (and not reset `:4501-4509`) | `state.abilities.*` |
| 16 fields: waaagh used/active, doctrines, detachment, loot objective, Da Kaptin, Bionik Workshop, Razgit, banner, boss watchin' | `FactionAbilityManager.gd:154-210` | yes (`:2543`) | `state.faction[player].*` |

### 3.2 Static (process-global) variables in the codex layer

| Variable | Where | Kind | Proposed home |
|---|---|---|---|
| `_magna_used` | `custodes/CustodesDetachments.gd:152` | game ledger, cleared each phase end | `state.phase_state.ledgers.magna` |
| `_orb_hits` | `custodes/CustodesEnhancements.gd:1092` | game ledger (fed by RulesEngine hit tally) | `state.phase_state.ledgers.orb_hits` |
| `_machine_spirit_used` | `space_marines/SMAbilitiesA.gd:867` | game ledger, per phase | `state.phase_state.ledgers.machine_spirit` |
| `_reroll_one_used` | `space_marines/SMDetachmentsA.gd:166` | game ledger, per phase | `state.phase_state.ledgers.reroll_one` |
| `_snare_settled`, `_snare_state`, `_snare_action_type` | `space_marines/SMCodexACommand.gd:77-79` | movement baseline (Vector2 positions) across actions | `state.phase_state.mortis_snares` (positions in inches) |
| `offers_suppressed` | `CustodesAbilities.gd:864`, `SMAbilitiesA.gd:1497`, `SMAbilitiesB.gd:1300`, `SMAbilitiesC.gd:1187`, `SWAbilities11e.gd:1285` | test policy set by ScenarioRunner (`autoloads/ScenarioRunner.gd:1920-1943`) | `ctx.options` (not state) |
| `GameConstants.edition` | `rules/GameConstants.gd:27` | rules switch | `state.meta.edition` |
| `RNGService.test_mode_seed`, `_test_seed_counter` | `autoloads/RulesEngine.gd:558-559` | global RNG stream counter | per-action seed (`engine/rng`), §4 |
| caches: `_enh_script` (`OrkAbilities11e.gd:198`, `OrkDetachments11e.gd:154`), `_data_cache` (`OrkEnhancements11e.gd:316`), `_group_b` (`SMCodex11e.gd:96-97`), EffectPrimitives script caches (`:630-880`), `EnhancementRules11e` (`:33-35`), loader maps (`FactionStratagemLoader.gd:18-19`, `LeaderPairingsLoader.gd:13-19`), `_reported_blocks` (`OrkArmyRules11e.gd:447`, log dedupe) | | caches only | module-level memo / `ctx.data` |

### 3.3 Live phase-instance state read or written by the codex

Codex code reaches the live phase Node through `PhaseManager.get_current_phase_instance()` / `current_phase_instance`:
`custodes/CustodesCodexFight.gd:566-590` (`sequencer_11e`, `_ork11e_group_selected_to_fight`),
`stratagems/ork_codex/OrkCodexFight.gd:317-323`, `space_marines/SMCodexACombat.gd:540`, `space_marines/SMCodexBCombat.gd:585`,
and `space_marines/SMCodexAMovement.gd:573-822` (writes `phase.sm11e_fight_move`, appends `phase._window_sync_diffs`,
calls `phase.log_phase_message`, `phase._is_ai_window_decider`, emits 3 phase signals). Fields touched (grep):
`sm11e_fight_move`, `sequencer_11e`, `_window_sync_diffs`, `units_that_fought`, `confirmed_attacks`, `active_fighter_id`,
`_finish_window_followup`, `create_result`. These must be `state.phase_state` fields before Phase 3 code can be ported
(the phases inventory owns their definition).

### 3.4 In-place mutation that bypasses diffs

grep for `["flags"][k] = v`, `flags.erase(...)`, `GameState.state[...] = v` etc.: FactionAbilityManager ~72 sites
(e.g. `_apply_waaagh_effects` `:457-467`, `process_try_dat_button` `:1066-1073`, `load_state` `:2578-2600`),
StratagemManager ~71 (e.g. `_clear_stratagem_flags` `:2306-2323`), EffectPrimitives 9 (`clear_all_effect_flags` `:966`),
OrkAbilities11e 14, SMAbilities A/B/C 11/10/12, SWAbilities11e 10, OrkCodexMovement 11, others 1-5.
Because these are not diffs, they are not in the action's diff list, network sync, or undo. In the JS engine every
one of them must become a diff, and the replay oracle will only match if the JS reproduces them at the same lifecycle
point (phase enter/exit hooks).

---

## 4. Nondeterminism sources

| # | Source | Where | Effect / fix |
|---|---|---|---|
| N1 | **Global RNG stream.** Every die in this layer comes from `RulesEngine.make_rng()` (`autoloads/RulesEngine.gd:624-634`), which returns a fresh `RNGService` seeded `hash([test_mode_seed, ++counter])` in test mode, `NetworkManager.get_next_rng_seed()` when networked host (`NetworkManager.gd:3399-3410`, also a counter), else `randomize()`. No per-action seed reaches the codex: only `OrkDetachments11e.ug_on_targets_confirmed(…, rng_seed)` (`:842`, `:868`) and `UnitAbilityManager.roll_big_booms_concussive_wave(…, rng_seed)` (`:3758`) take one | ~180 dice call sites (grep `make_rng/roll_dice/_d6`): StratagemManager 14, FAM 5, OrkAbilities11e 15, OrkDetachments11e 11, SMAbilitiesC 8, … | For parity the JS engine must make the **same number of `make_rng()` calls in the same order** per action (the bundle records counter before/after per action: `tools/parity/export_replay_bundle.gd:176-182`). Port as `ctx.rng.next()` that mirrors the counter; move to per-action streams only after parity |
| N2 | Unseeded fallbacks when no RNG | `CustodesCommon.gd:364`, `SWCommon.gd:368`, `OrkAbilities11e.gd:356`, `OrkCodexMovement.gd:730` (global `randi_range`); `UnitAbilityManager.gd:3824-3828` (`randomize()`); `CustodesDetachments.gd:282` (`_d6` returns 1) | Remove in JS: RNG is always present. **Big Booms is unseeded in real play** (caller `phases/ShootingPhase.gd:1557` passes no seed) → bundles containing it cannot replay |
| N3 | Two D3 conventions | `ceil(d6*sides/6)` in `CustodesCommon.roll_dice` / `SWCommon.roll_dice` vs `rng.randi_range(1,3)` in `StratagemManager.gd:2485,2577`, `FactionAbilityManager.gd:1843,1935` | Both draw once but give different values; keep each call site's convention exactly |
| N4 | RNG drawn during a "selection" not a resolve | `FactionAbilityManager.process_try_dat_button` (`:1042-1092`) on SELECT_SHOOTER / SELECT_FIGHTER | Counter consumption on selection; JS must roll at the same action |
| N5 | Wall clock in state | `Time.get_unix_time_from_system()` in usage records `StratagemManager.gd:1428`, `:3509`, `:3960` (saved via `get_state_for_save`) | Drop, or keep outside hashed state |
| N6 | Network-mode branches in rules | `SMAbilitiesA.gd:1527-1529`, `SMDetachmentsA.gd:700`, `SMDetachmentsB.gd:635`, `CustodesAbilities.gd:896` | Different offers online vs offline; make it an explicit `ctx.options.networked` |
| N7 | AI-mode branches in rules | `CustodesDetachments.gd:284-286`, `OrkDetachments11e.gd:896-904` (`_is_ai` → auto-pick), `OrkCodexMovement.gd:276-282` (AIPlayer re-plan), `SMCodexAMovement.gd:620` (`_is_ai_window_decider`) | Engine result differs by who is AI. Model as a pending decision in `phase_state` that the AI or UI answers (§2.3.6) |
| N8 | Test-only policy | `offers_suppressed` statics (§3.2) | `ctx.options` |
| N9 | Dictionary order | GDScript dicts iterate in insertion order; JS objects put integer-like keys first (e.g. `"1"`, `"2"` player keys, model-index keys) | Use `Map` or ordered arrays where order affects targets, offers or RNG draw order |
| N10 | Unstable sort | 45 `sort`/`sort_custom` sites in scope (grep); Godot's sort is not stable, JS `Array.sort` is | Tie order of offers/targets/AI picks can differ; add explicit tie-breaks (and record Godot's order in goldens) |
| N11 | Float vs int in diffs | e.g. `float(roll)` caps (`OrkCodexMovement.gd:731`), `float(alf_roll + 3)` (`StratagemManager.gd:2578`) | JS cannot tell `6` from `6.0`; canonical JSON must normalise (plan §3, NetworkManager:3355) |
| N12 | Pixel geometry | ~230 `Vector2`/`inches_to_px` uses in scope (grep), `PX_PER_INCH = 40` (`Measurement.gd:7`) | Plan §2.3.1 stores inches; px↔inch conversions in codex placement code (`OrkCodexMovement._revive_position`, `SMAbilitiesB._auto_fall_back_diffs`, Yooz In Trouble surge `StratagemManager.gd:3134`) must round the same way |

---

## 5. Existing tests usable as oracles

All headless tests below are `extends SceneTree` scripts (`tests/test_*.gd`) or GUT (`tests/unit/*.gd`). They assert on
`GameState` after dispatching real actions against committed fixtures, so they convert to **(fixture, actions, asserted
state paths)** cases. Better: run each under ActionLogger and export a mini replay bundle per test (§6 R9).

| Module | Tests (lines) |
|---|---|
| EffectPrimitives | `tests/unit/test_effect_primitives.gd` (733) — pure, port first |
| AbilityRegistry / UnitAbilities | `tests/test_iss003_ability_schema.gd` (243), `tests/test_iss047_weapon_abilities_11e.gd` (392), `tests/test_iss072_duplicated_abilities.gd`, `tests/test_iss019_unit_abilities.gd` |
| Loaders | `tests/test_ork_codex_11e_data.gd` (433), `tests/test_sm11e_codex_data.gd` (151), `tests/test_sw11e_codex_data.gd` (295), `tests/test_multi_detachment_11e.gd` (255), `tests/test_leader_pairings_378.gd` (196), `tests/test_t015_leader_pairings_loader_pin.gd` (pin), `tests/test_t007_detachment_nbsp_pin.gd` (pin) |
| Stratagem framework / core | `tests/test_core_stratagems_11e.gd` (192), `tests/test_iss056_stratagem_per_unit.gd` (152), `tests/test_p0_stratagems_375.gd` (159), `tests/unit/test_faction_stratagems.gd` (705), `tests/unit/test_insane_bravery_stratagem.gd` (375), `tests/unit/test_command_reroll_stratagem.gd` (396), `tests/unit/test_grenade_stratagem.gd` (502), `tests/unit/test_go_to_ground_smokescreen.gd` (788), `tests/test_ork_detachments_sweep.gd` (1037) |
| UnitAbilityManager | `tests/unit/test_unit_ability_manager.gd` (545), `tests/unit/test_aura_abilities.gd` (354), `tests/unit/test_stealth_ability.gd`, `tests/unit/test_plummeting_descent_ability.gd`, `tests/unit/test_full_throttle_ability.gd`, `tests/unit/test_high_octane_fuel_ability.gd`, `tests/unit/test_melee_weapon_abilities.gd` (471) |
| FactionAbilityManager | `tests/test_waaagh_advance_charge.gd`, `tests/test_oa45_waaagh_banner.gd`, `tests/unit/test_plant_waaagh_banner.gd`, `tests/test_fullauto_faction_rules.gd` (491), `tests/test_enhancements_374.gd`, `tests/test_374_enhancement_resolution_398.gd` |
| Ork stratagems | `tests/test_ork_codex_framework.gd` (548), `_framework_fixes` (671), `_shooting` (851), `_shooting_fixes` (1507), `_shooting_reactive` (788), `_movement` (1373), `_fight` (1056), `_other` (1037), `_turn_flow_fixes` (913), `tests/test_orks_is_never_beaten_swing_back_391.gd` |
| Codex: Orks | `tests/test_ork_army_rules_11e.gd` (475), `tests/test_ork_detachments_11e.gd` (954), `tests/test_ork_enhancements_11e.gd` (1237), `tests/test_ork_abilities_11e.gd` (1362) |
| Codex: Custodes | `tests/test_custodes_army_rules_11e.gd` (993), `tests/test_custodes_codex_framework.gd` (255), `_codex_shooting` (605), `_codex_movement` (661), `_codex_other` (673), `_codex_fight` (861), `tests/test_custodes_detachments_11e.gd` (822), `tests/test_custodes_enhancements_11e.gd` (1036), `tests/test_custodes_abilities_11e.gd` (1284), `tests/test_t014_custodes_invuln.gd`, `tests/test_custodes_lions_silent_hunters.gd` (465) |
| Codex: Space Marines | `tests/test_sm11e_army_rules.gd` (501), `tests/test_sm11e_detachments_a.gd` (882), `_b` (951), `tests/test_sm11e_stratagems_a.gd` (1184), `_b` (1084), `tests/test_sm11e_abilities_a.gd` (1488), `_b` (1309), `_c` (1392) |
| Codex: Space Wolves | `tests/test_sw11e_army_rules.gd` (550), `tests/test_sw11e_detachments.gd` (397), `tests/test_sw11e_enhancements.gd` (448), `tests/test_sw11e_stratagems.gd` (884), `tests/test_sw11e_abilities.gd` (1194) |
| AI over this layer (Phase 4) | `tests/unit/test_ai_stratagem_evaluation.gd` (609), `tests/unit/test_ai_ability_awareness.gd` (806), `tests/unit/test_ai_fix_waaagh_advance_charge.gd`, `tests/unit/test_ai_fix_waaagh_adv_reroll.gd` |

Fixtures: 74 codex save fixtures + `.meta` in `tests/saves/` (`ork11e_*`, `cus11e_*` = 35; `sm11e_*`, `sw11e_*` = 39), plus
`mirror_orks_2000_*`, `mirror_custodes_2000_*`, `asym_orks_vs_custodes_postdeploy` — good starting states for replay
bundles (decision 5: Orks and Custodes first). Generators: `tests/helpers/gen_ork11e_*_fixtures.gd`, `gen_sm11e_*`, `gen_sw11e_*`.
Rosters: `tests/fixtures/{cus11e_ab_roster,ork11e_ab_roster_a,b,c}.json`.

Windowed scenarios: 391 `tests/scenarios/sp/*.json` match codex/stratagem names; **all 391 contain `execute_script` steps**
(grep), most clicking dialogs. Usable only after conversion to dispatch + state-path assertions (plan §3 row 5).

New oracles worth adding (cheap, Godot side, `tools/parity/`):
1. **Stratagem registry dump**: for each (faction, detachment) in `data/Stratagems.csv`, JSON of the parsed `StratagemManager.stratagems`
   entries → deep-equal check for `data/src/stratagems/*` (covers the 656-line text parser).
2. **Data-table dump**: `UnitAbilityManager.ABILITY_EFFECTS`, core stratagem defs, EffectPrimitives maps → generate the JSON the port loads.
3. **Offer goldens**: at each window opened during a bundle, record `get_all_window_offers(player, window_id, ctx)` (ids, targets, cp) → checks the window layer without UI.
4. **Extended state hash** in the bundle that includes `stratagem_manager`, `unit_ability_manager`, `faction_ability_manager` dumps and the §3.2 ledgers.

---

## 6. Risks

| # | Risk | Evidence | Mitigation |
|---|---|---|---|
| R1 | **Hook surface is huge and global.** Engine files call into this layer at ~1,300 sites (grep for codex/EffectPrimitives refs: RulesEngine 356, MovementPhase 291, ShootingPhase 151, FightPhase 125, AIDecisionMaker 75, ChargePhase 63, BasePhase 57, CommandPhase 46, FormationsPhase 44, ArmyListManager 38, movetypes/shootingtypes ~45) | Phase 2 ports RulesEngine and phases **with** these hook calls in them | In Phase 2, define a typed `FactionHooks` registry (`engine/src/codex/hooks.ts`) with no-op defaults; every Godot hook site becomes `ctx.hooks.X(...)`. Phase 3 only registers implementations. This also breaks the Godot preload cycles (EffectPrimitives ↔ codex, StratagemManager ↔ codex, OrkAbilities ↔ OrkEnhancements ↔ OrkDetachments) |
| R2 | **10e code volume.** Ork sweep (`StratagemManager.gd:2444-3198`), FAM 10e Ork detachments/Freebooter/Taktiks/Prey, 10e core defs; attack goldens are 10e-only (plan §3) | Replay bundles are generated at edition 11 → no oracle for 10e stratagem/ability code except headless tests | **Decision needed**: port 11e only for this layer (keep RulesEngine 10e math only as far as the attack goldens need). Confirm the sweep is dead at 11e with a coverage run before cutting |
| R3 | **Global RNG counter parity** (N1) | ~180 dice sites, D3 conventions (N3), rolls on selection (N4), unseeded Big Booms (N2) | Mirror the counter exactly in Phase 2/3; add a Godot fix to seed Big Booms (or exclude it from bundles); compare `rng_test_counter_after` per action as an early, cheap divergence signal |
| R4 | **Hidden state outside the hash** (§3) | `replay_hash` covers only units/players/factions/meta | Extended hash oracle (§5 item 4); move ledgers into `phase_state` |
| R5 | **Codex reaches into live phase objects** (§3.3) | `SMCodexAMovement` writes phase fields and emits phase signals | Blocked on the phases port defining `phase_state` (Fight sequencer, pending fight move, window sync diffs). Sequence: phases inventory first |
| R6 | **Plan's SM → SW order is inverted in code.** Every SM file preloads `space_wolves/SWCommon.gd`; SM abilities/detachments read Combat Doctrines from `SWArmyRules11e`; `SWArmyRules11e` calls `SMDetachmentsB` (doctrine extras) | `codex/space_marines/*.gd` preload lists (§7) | Port `SWCommon` + `SWArmyRules11e` (rules part) as `codex/astartes/*` **with** Space Marines; SW proper afterwards |
| R7 | Three near-duplicate Common helpers (Ork 214, Custodes 484, SW 842) with small behaviour differences (D3 rule, `_d6` fallback 1 vs random) | §4 N2/N3 | One `codex/common.ts`, but keep per-codex dice adaptors until parity holds |
| R8 | Rules layer contains UI and controller logic | `SWArmyRules11e.build_command_ui` (`:363-428`), `SWDetachments11e.build_command_ui` (`:277-301`), ToastManager / TutorialManager calls (§2), AI branches (N7), ~102 `ai_*` scoring functions | Engine returns events and pending decisions; UI bits go to Phase 5; `ai_score/ai_decide` go to `ai` in Phase 4 (they are synchronous and pure-ish, so they port cleanly) |
| R9 | Oracles are mostly headless tests with bespoke asserts; scenarios are `execute_script`-heavy | §5 | Add the 4 cheap Godot dumps (§5); record mini replay bundles from the headless codex tests (they already dispatch real actions against fixtures) |
| R10 | Text-heuristic stratagem parser (`FactionStratagemLoader._map_effects`, `_parse_target`, RegEx) | 656 lines of English parsing | Golden dump (§5 item 1); or move parsing into the existing JS generator `scripts/40kdc/generate-stratagems.mjs` and ship structured JSON to both engines |
| R11 | Unit splits create new unit ids (UNLEASH THE LIONS `CustodesCodexOther.gd:501-557`, Old Greymanes/Let Loose the Wolves `SWAbilities11e.gd:1071-1167`) | Ids are hashed | Port the id scheme byte-for-byte |
| R12 | Unstable sorts and dict order (N9, N10) affect offers and AI picks | 45 sort sites | Explicit tie-breaks; record order in offer goldens |

---

## 7. Module dependency graph (proposed TS modules)

`->` = depends on. Engine modules outside this inventory (`engine/rules`, `engine/phases`, `engine/geometry`, `engine/missions`,
`engine/transport`, `engine/terrain`, `engine/attachments`, `engine/core`) are named as the other inventories define them.

```
data/csv                         -> (none)
data/stratagems                  -> data/csv, data/factions                      [FactionStratagemLoader; core.json; windows]
data/abilities                   -> (none)                                        [ABILITY_EFFECTS export]
data/leader-pairings             -> data/csv
data/enhancements                -> data/40kdc                                    [EnhancementRules11e; Ork enhancement records]
engine/effects                   -> engine/state, engine/codex/hooks               [EffectPrimitives]
engine/abilities/registry        -> engine/effects                                [AbilityRegistry, UnitAbilities]
engine/codex/hooks               -> (interface only)
engine/codex/army-detachments    -> engine/state, data/enhancements
engine/stratagems/registry       -> data/stratagems, engine/codex/hooks
engine/stratagems/validate       -> engine/stratagems/registry, engine/rules, engine/geometry, engine/abilities/unit, engine/codex/hooks
engine/stratagems/apply          -> engine/effects, engine/rng, engine/missions, engine/abilities/unit, engine/codex/hooks
engine/stratagems/use            -> engine/stratagems/validate, engine/stratagems/apply, engine/core
engine/stratagems/windows        -> engine/stratagems/validate, engine/codex/hooks, engine/phases(phase_state)
engine/stratagems/core           -> engine/stratagems/use, engine/rules, engine/geometry, engine/terrain, engine/rng   [overwatch, HI, tank shock, grenade, reroll, counter-offensive, epic challenge]
engine/abilities/unit            -> data/abilities, engine/effects, engine/geometry, engine/missions, engine/rng, engine/codex/hooks
engine/abilities/faction         -> engine/effects, engine/geometry, engine/missions, engine/rng, engine/phases(command: leadership), engine/codex/army-detachments, engine/codex/hooks
engine/codex/common              -> engine/state, engine/geometry, engine/rng, engine/missions, engine/rules(attached unit ids)
engine/codex/orks/army-rules     -> engine/codex/common, engine/codex/orks/enhancements, engine/abilities/faction
engine/codex/orks/enhancements   -> engine/codex/common, data/enhancements, engine/codex/army-detachments, engine/terrain, engine/geometry
engine/codex/orks/abilities      -> engine/codex/common, engine/codex/orks/army-rules, engine/codex/orks/enhancements, engine/missions, engine/terrain
engine/codex/orks/detachments    -> engine/codex/common, engine/codex/army-detachments, engine/codex/orks/army-rules, engine/codex/orks/enhancements, engine/phases(command), engine/missions
engine/codex/orks/stratagems     -> engine/codex/common, engine/rules(attack-sequence, reactive-move), engine/missions, engine/transport, engine/abilities/faction, engine/abilities/unit, engine/phases(command, fight state)
engine/codex/custodes/*          -> engine/codex/common, engine/codex/army-detachments, engine/rules(reactive-move, fight-sequencer), engine/phases(command, fight state), engine/missions, engine/transport, engine/abilities/unit, engine/abilities/faction
engine/codex/astartes/common     -> engine/codex/common, engine/missions                                   [SWCommon]
engine/codex/astartes/doctrines  -> engine/codex/astartes/common, engine/codex/army-detachments, engine/codex/space-marines/detachments-b, engine/transport, engine/missions   [SWArmyRules11e rules part]
engine/codex/space-marines/*     -> engine/codex/astartes/common, engine/codex/astartes/doctrines, engine/codex/army-detachments, engine/rules(modifier-stack, reactive-move), engine/phases(movement, command, fight state), engine/transport, engine/terrain
engine/codex/space-wolves/*      -> engine/codex/astartes/common, engine/codex/astartes/doctrines, engine/codex/space-marines/detachments-b, engine/codex/army-detachments, engine/attachments
engine/rules (reverse edge)      -> engine/effects, engine/abilities/registry, engine/codex/hooks
engine/phases (reverse edge)     -> engine/stratagems/windows, engine/stratagems/use, engine/abilities/unit, engine/abilities/faction, engine/codex/hooks
ai/codex-scores                  -> engine/codex/*, engine/stratagems/windows                              [~102 ai_* functions, Phase 4]
apps/game (command panel, toasts, stratagem dialog) -> engine/stratagems/windows, engine/codex/astartes/doctrines   [Phase 5]
```

Cycle note: `engine/codex/astartes/doctrines` ↔ `engine/codex/space-marines/detachments-b` is a real two-way call in Godot
(`SWArmyRules11e.gd:407` → `SMDetachmentsB.doctrine_extra_source`; SM files read doctrine state). Resolve with a hook
(`hooks.doctrineExtraSource`) or by moving `doctrine_extra_*` into `astartes/doctrines`.
