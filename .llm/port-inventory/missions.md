# Port inventory: missions, scoring, terrain layouts, deployment zones, Force Disposition

Survey date 2026-12-21. Read-only survey of `40k/`. Line counts are from `wc -l`. File:line references are to the current tree.
Plan references: `.llm/web-migration-plan.md` §2.3 (engine rules), §3 (oracles), §4 (phases).

## 1. Summary

| File | Lines | What it does |
|---|---|---|
| `40k/autoloads/MissionManager.gd` | 3613 | Objective setup and designations; level of control (OC per model, codex OC hooks, secured/sticky locks, control cache); 10e primary scoring (9 mission types); 11e Force Disposition primary cards (33 rule types, card actions, mission actions, condemn/relic prompts); kill tracking; VP award and caps; save/load of 27 state keys |
| `40k/autoloads/SecondaryMissionManager.gd` | 3203 | Secondary decks (tactical: seeded/unseeded shuffle, draw 2, when-drawn effects, New Orders, 1CP replace, discard for CP; fixed mode); 39 boolean and several count conditions; score-or-hold; while-active scoring; per-turn/total/per-card caps; Burden of Trust guards; Marked for Death / Tempting Target / Beacon target picks; board marker side effects; UI progress text |
| `40k/phases/ScoringPhase.gd` | 1412 | End-of-turn phase: objective recheck, secondary scoring for both players, 11e EOT primary scoring, card-action prompt gate, coherency removal gate (03.03), Acrobatic Escape and end-of-turn redeploy prompts, reserves destruction, flag-reset diffs, player switch, game end and winner |
| `40k/autoloads/TerrainManager.gd` | 1442 | 11e layout index (45 layouts), layout JSON → runtime pieces (px polygons, walls), save/load of terrain, plus terrain rules queries (categories, cover, LoS/visibility 11e, move-through, charge/move penalties). Only lines 1–414 and 726–782 are "layout data"; lines 415–725 and 783–1442 are geometry/LoS (overlap with the geometry inventory) |
| `40k/scripts/data/PrimaryMissionData11e.gd` | 641 | 25 primary cards keyed `own_disposition|opponent_disposition` (5×5), rule dicts consumed by MissionManager, VP caps (45 total / 15 per turn), card text from `data/40kdc/missionCards.json`, human-readable rule text |
| `40k/scripts/data/SecondaryMissionData.gd` | 918 | 25 secondary cards (18 in the 11e deck, 4 fixed-eligible), 10e and 11e scoring blocks, when-drawn effects, instruction/condition text |
| `40k/scripts/data/MissionData.gd` | 338 | 10e Chapter Approved primary mission registry (9 types). At 11e it is only read for `current_mission` (objectives, UI compatibility); 11e scoring ignores it |
| `40k/scripts/data/DeploymentZoneData.gd` | 517 | 6 deployment types; zone polygons and fallback objectives in inches from `40k/deployment_zones/*.json`, hardcoded fallbacks for 5 types (lines 187–517) |
| **Code total** | **12044** | |
| Data: `40k/terrain_layouts/*.json` | 87586 (48 files, ~1.2 MB) | 45 official 11e layouts (15 matchups × 3 variants) + `index_11e.json` + `legacy_fallback_mirror_1.json` + `test_open_field.json`. Each layout carries `pieces` (polygons in inches, traits, category, height, walls) and `objectives` (id, position, zone, `source_pieces`) |
| Data: `40k/deployment_zones/*.json` | 1167 (7 files) | Zone polygons + objectives per deployment type |
| Data: `40k/data/40kdc/missionCards.json` | 2856 | 25 primary + 18 secondary official cards; Godot reads only the primary `text` (PrimaryMissionData11e.gd:444–469) |
| Data not read at runtime | missions.json 352, missionMatchups.json 252, forceDispositions.json 47, deploymentPatterns.json 1130, terrainLayouts.json 25475, terrainTemplates.json 85838 | Generator inputs for `scripts/40kdc/generate-terrain-layouts.mjs` (285) and `generate-deployment-zones.mjs` (113) |

Out of scope but touching missions (owned by the phases/UI inventories): CommandPhase mission handlers (`phases/CommandPhase.gd` 94–184, 513–540, 1889–2391, 2571–2650), ShootingPhase mission actions (`phases/ShootingPhase.gd` 1102, 2168–2778), UI (`scripts/ScoringController.gd` 1476, `scripts/SecondaryMissionPanel.gd` 520, `scripts/ObjectiveVisual.gd` 497, `scripts/DeploymentZoneVisual.gd` 427, `dialogs/MissionDiscardDialog.gd` 395, `dialogs/FixedMissionSelectionDialog.gd` 248, `dialogs/SecondaryMissionReviewDialog.gd` 433).

**What can be dropped.** The game is 11e-only for players (`scripts/rules/GameConstants.gd:16–27`; 10e is regression-only). Not porting the 10e paths removes about 1.3k lines: MissionData.gd (338, except a 20-line default), MissionManager 10e scoring (1137–1346, 1429–1612 ≈ 394), 10e secondary cards and `scoring` blocks in SecondaryMissionData, ShootingPhase burn/ritual/terraform actions, and the only mission RNG besides the deck (`MissionManager.gd:1328`, Supply Drop). The AI deck filter (`SecondaryMissionManager.gd:196–209`) returns 0 and can be dropped too.

**Already in the web app (reuse, check against Godot):** `server/public/calc/missions-11e.mjs` (172, secondaries + caps for the forecast), `primary-cards-data.mjs` (generated from 40kdc 1.4.5), `primarycard.mjs` (154, award text), `terrain-11e.mjs` (generated by `server/tools/gen-calc-terrain.mjs`, **geometry rebuilt from the Event Companion PDF, not Godot's layouts**, see Risk R1), `sight.mjs` (705), `deploylib.mjs` (307).

## 2. Per-file tables

Purity classes: pure | reads-state | autoload-coupled | scene-tree/Node | signals | timers/frames | file/network IO. Plan phases: 1 foundation (data, geometry), 2 phases/core rules (2.7 = scoring, missions, secondaries), 3 factions, 4 AI, 5 UI, 6 multiplayer, 7 tooling.

### 2.1 `40k/autoloads/MissionManager.gd` (3613)

| Function / area | Lines | Purity | Depends on | Port target | Phase | Effort | Notes |
|---|---|---|---|---|---|---|---|
| Signals, state vars | 1–114 | signals | — | `engine/src/missions/state.ts` (types) | 1 | S | 7 signals (L7–15) become result events. 30+ fields (§3) move to `state.missions` |
| `_ready`, phase hooks, `secure_objective`, `initialize_mission` | 115–221 | autoload-coupled, signals | PhaseManager (`phase_completed`, `turn_ending` L121–126), GameState, MissionData, GameConstants | `engine/src/missions/init.ts` | 2 | S | `_ready` runs `initialize_default_mission()` at autoload time (L116). Phase-end control check is a signal subscription: becomes an explicit call in the phase pipeline. Writes `meta.mission_type` (L208) directly, not as a diff |
| Objective setup, designations | 222–310 | reads-state, autoload-coupled | TerrainManager.layout_objectives (L228), DeploymentZoneData (L242), Measurement, GameState | `engine/src/missions/objectives.ts` | 2 | S | Converts inches → px Vector2 (L234–236). Writes `board.objectives` directly (L249). Central = nearest to board centre, ties → first in order (L271–286) |
| Control cache, `check_all_objectives`, visual refresh | 311–474 | autoload-coupled, timers/frames (perf only), scene-tree/Node | `Time.get_ticks_usec` (L361, 369, 387), `Dictionary.hash()` signature (L337–355), `objectives_visual_refs` (L460–473), DebugLogger | `engine/src/missions/control.ts` | 2 | M | Drop the hash cache (OBJ-CACHE) and memo, or key a memo on the state version. Visual refresh goes to the UI. `_secured_lock_break_enabled` (L311) is a call parameter, not state |
| Objective range geometry (14.01 host areas) | 475–649 | reads-state | TerrainManager.terrain_features / `area_at` (L476–492), Measurement (`model_overlaps_polygon`, `model_edge_to_point_distance_px`, `model_within_px_of_polygon`, `base_radius_px`, `point_to_line_distance`) | `engine/src/missions/objectiveRange.ts` (on `engine/src/geometry`) | 1–2 | M | Public: `model_in_objective_range`, `model_within_inches_of_objective`, `model_gap_to_objective_range_px`, `model_distance_to_objective_px` (used by ConsolidationMove, CasualtyPreference, AI). Control radius 3.78740157" (L524), marker radius 0.78740157" (L564, 603) |
| OC per model + codex OC hooks + memo | 650–877 | autoload-coupled | RulesEngine.get_model_effective_stats (L666), EffectPrimitivesData.FLAG_PLUS_OC (L668), codex scripts loaded by path (L652–701: SMDetachmentsB, SMCodexB, SWArmyRules11e, SWAbilities11e, SMAbilitiesB, SMAbilitiesC, CustodesDetachments), AttackSequence.group_battle_shocked (L708) | `engine/src/missions/oc.ts` + codex hook registry | 2 (core), 3 (codex hooks) | M | Codex hooks become an injected `ocModifiers[]` registry (rule 2.3.5). Hooks are ordered and edition-gated; order matters (set → add → codex adds → codex model_oc overrides, L659–695) |
| `get_level_of_control`, `_check_objective_control` | 863–999 | reads-state | OC block, sticky locks, GameConstants | `engine/src/missions/control.ts` | 2 | M | Writes `objective_contested_state`. Very verbose per-unit logging (keep as logger calls) |
| Sticky objectives, stratagem lock, nearest controlled | 1000–1136 | autoload-coupled | UnitAbilityManager (L1006), GameState | `engine/src/missions/secured.ts` | 2 (+3 for faction sources) | S | Sticky sources: Get Da Good Bitz, Objective Secured, Vigilance Eternal |
| 10e primary scoring (dispatch + 8 types, Supply Drop removal) | 1137–1346, 1429–1612 | reads-state, autoload-coupled | MissionData, RulesEngine.make_rng (L1328), GameState | **do not port** (10e only) | — | — | Only `score_primary_objectives` L1137–1150 (11e branch) survives |
| Kill tracking | 1347–1428, 3428–3447 | reads-state | GameState | `engine/src/missions/kills.ts` | 2 | S | `kills_per_round` mixes round keys and `_<round>_counted` keys in one dict (L1408–1411); split into two maps in TS |
| 11e dispositions, primary state, relic markers | 1613–1725 | autoload-coupled | PrimaryMissionData11e, TerrainManager, ActionsManager (via L1633), GameState | `engine/src/missions/primary11e/setup.ts` | 2 | S | Writes `meta.dispositions_11e` (L1635). Relic auto-pick sorts by distance with no tie-break (L1716) |
| 11e turn start, condemn | 1726–1822 | reads-state | GameState, objective range | `engine/src/missions/primary11e/turn.ts` | 2 | S | Snapshots `_control_at_turn_start`, `_alive_at_turn_start_11e`, resets the 15 VP/turn window |
| 11e EOT scoring, auto card actions | 1823–1979 | reads-state | primary rule evaluator, objective range | `engine/src/missions/primary11e/eot.ts` | 2 | M | Deterministic auto-pick backstop for AI/headless; decoy scrub |
| 11e mission actions (Sabotage, Vanguard, …) | 1980–2168 | autoload-coupled | ActionsManager static registry (L1981–2027, 2055), TerrainManager, SecondaryMissionManager._get_deployment_zone_polygon (L2136–2139) | `engine/src/missions/primary11e/actions.ts` + `engine/src/core/actionsRegistry.ts` | 2 | M | Registry is a static global (`scripts/rules/ActionsManager.gd:30–31`); make it derived from `state.missions.primary` each time. Only caller of the register function is `initialize_dispositions_11e` (L1633); `load_state` does not re-register (possible pre-existing load bug, **not validated**) |
| Card-action prompts: badges, summary, pending/resolve/decline, condemn and relic prompts | 2169–2597 | reads-state, signals, scene-tree/Node | `card_action_state_changed` (L2193), DialogUtils.unit_label (L2472, a UI helper), TerrainManager, SecondaryMissionManager zone helper (L2554) | `engine/src/missions/primary11e/prompts.ts` (queries return data; labels move to UI) | 2 (+5 text) | M | These become engine "pending decision" queries + actions `RESOLVE_CARD_ACTION`, `SKIP_CARD_ACTION`, condemn/relic actions |
| 11e primary rule evaluator | 2598–3276 | reads-state, autoload-coupled | objective control, kills, TerrainManager (L2833, 3107, 3200, 3225, 3243), SecondaryMissionManager (`_check_table_quarter_presence` L2724, zone polygons L3077–3078, 3229, 3259, `_is_unit_wholly_in_zone` L3266) | `engine/src/missions/primary11e/rules.ts` | 2 | L | 33 `type` arms (L2649–2856); `exclusive_group` tiers; 21 rules flagged `approximate`. Table-driven: port it as a `Record<type, (ctx, rule) => vp>` |
| 11e VP award (caps 15/turn, 45 total) | 3277–3315 | reads-state, signals | GameState.players, PrimaryMissionData11e caps | `engine/src/missions/vp.ts` | 2 | S | **Writes `players.<p>.primary_vp` and `.vp` directly, no diff** (L3303–3304); `victory_points_scored` signal (L3305) is consumed by AIPlayer (`autoloads/AIPlayer.gd:160`) |
| Helpers, 10e VP award, getters (summaries, VP timeline) | 3316–3540 | reads-state | GameState | `engine/src/missions/queries.ts` | 2 | S | 10e `_award_primary_vp` (L3357–3386) also writes VP directly. `get_vp_summary` is the winner source (`ScoringPhase.gd:811–821`) |
| Save/load | 3541–3613 | pure (dict copy) | — | `engine/src/serializer` (mission section) | 1 | S | 27 keys under snapshot `mission_manager` (`autoloads/GameState.gd:1508–1514`, 1588–1590, 1788–1794; network sync `autoloads/NetworkManager.gd:114–115, 302–303`) |

### 2.2 `40k/autoloads/SecondaryMissionManager.gd` (3203)

| Function / area | Lines | Purity | Depends on | Port target | Phase | Effort | Notes |
|---|---|---|---|---|---|---|---|
| Signals, caps, state vars | 1–60 | signals | — | `engine/src/missions/secondary/state.ts` | 1 | S | 8 signals (L11–21), `_rng` (L59). Caps 11e: 45 total, 15/turn, 20 per fixed card (L24–36) |
| RNG init, test seed, default state, `initialize_for_game` | 61–100 | autoload-coupled | RandomNumberGenerator `randomize()` (L62) | `engine/src/missions/secondary/init.ts` | 2 | S | Unseeded by default (§4) |
| Deck setup (tactical, fixed, mode), AI filter | 101–209 | autoload-coupled | GameState.meta.game_seed (L112–115), SecondaryMissionData, AIPlayer.is_ai_player (L123–127), GameConstants | `engine/src/missions/secondary/deck.ts` | 2 | S | Seed = `hash([game_seed, player, "secondary_deck"])` (L114): needs the Godot `hash(Array)` port (`web/packages/engine/src/rng/godot-hash.ts`). AI filter is a no-op (L196–209) |
| Draw to hand, when-drawn effects | 210–455 | reads-state, signals | `_shuffle_array` (L257), SecondaryMissionData.get_when_drawn | `engine/src/missions/secondary/draw.ts` | 2 | M | Shuffle-back loop guard (L233–262). `when_drawn_requires_interaction` (L281) pauses AI/humans |
| New Orders, 1CP replace, voluntary discard | 456–652 | reads-state, signals | `_shuffle_array` (L540, 548), PhaseManager.apply_state_changes (L633, CP gain) | `engine/src/missions/secondary/discard.ts` | 2 | S | CP cost is charged by CommandPhase/StratagemManager before the call (L459) |
| Collect/award scoring, score-or-hold | 653–837 | reads-state, signals | condition evaluator | `engine/src/missions/secondary/score.ts` | 2 | M | Pending offers live on the active-card dicts (`pending_score_vp`, `score_held`, L778–779) |
| Condition evaluator (39 bool checks + count checks) and helpers | 838–1531 | reads-state, autoload-coupled | MissionManager control state and objective range, Measurement, GameState | `engine/src/missions/secondary/conditions.ts` | 2 | L | Table-driven; port as a dispatch map. Shares geometry with MissionManager |
| Secondary VP award, discard achieved | 1532–1631 | reads-state | PhaseManager.apply_state_changes (L1595) | `engine/src/missions/vp.ts` | 2 | S | This one **does** use diffs (`players.<p>.vp`, `.secondary_vp`), unlike primary. Combined cap 90 (L1577–1580) |
| More checks (high value, home, held since start, board edges, outside DZ/territory) | 1632–1886 | reads-state | MissionManager, Measurement | `engine/src/missions/secondary/conditions.ts` | 2 | M | |
| Turn start, unit destroyed, while-active, `check_and_report_unit_destroyed` | 1887–2107 | reads-state, autoload-coupled | MissionManager.objective_control_state (L1902), GameState | `engine/src/missions/secondary/events.ts` | 2 | M | Called from ShootingPhase L314, FightPhase L410, ScoringPhase L1007. Becomes a handler of the engine's `unit_destroyed` event (rule 2.3.6) |
| When-drawn target resolution (MfD, Tempting Target, Beacon) | 2108–2237 | reads-state, signals | DialogUtils.unit_label (L2186) | `engine/src/missions/secondary/interactions.ts` | 2 | S | **Writes unit `flags.beacon` / `flags.marked_for_death` directly, no diff** (L2191–2235, 2593–2637) |
| Burden of Trust guards | 2238–2499 | reads-state | MissionManager objective range (L2324, 2343), Measurement | `engine/src/missions/secondary/guards.ts` | 2 | M | Greedy pairing sorted by (embarked, distance), no id tie-break (L2305–2308, 2416) |
| Pending-interaction re-emit / list | 2500–2543 | signals | — | `engine/src/missions/secondary/interactions.ts` | 2 | S | Exists only because signals can be missed; the engine returns pending decisions as data instead |
| Board marker visuals | 2544–2637 | scene-tree/Node | MissionManager.objectives_visual_refs, ObjectiveVisual (L2546–2567) | `apps/game` / `ui-kit` | 5 | S | Not engine |
| Getters, progress, humanized condition text | 2638–2863 | reads-state | SecondaryMissionData | queries → `engine/src/missions/secondary/queries.ts`; text → `ui-kit/src/missions/text.ts` | 2, 5 | S | |
| Geometry/unit helpers (zone polygon, wholly in zone/rect, NML count, enemy composition) | 2864–3155 | reads-state | GameState.board.deployment_zones, Measurement | `engine/src/missions/zones.ts` (shared with MissionManager) | 1–2 | M | MissionManager calls the private `_get_deployment_zone_polygon` 6× (L2139, 2555, 3077, 3078, 3229, 3259): extract to break the MM↔SMM cycle |
| Save/load, restore visuals | 3156–3196 | pure + scene-tree | — | `engine/src/serializer` | 1 | S | 4 keys under snapshot `secondary_missions` |
| Fisher-Yates shuffle | 3197–3203 | autoload-coupled (owns RNG) | `_rng.randi_range` | `engine/src/missions/secondary/deck.ts` | 2 | S | Must match Godot `randi_range` bit-exactly to replay decks (§4) |

### 2.3 `40k/phases/ScoringPhase.gd` (1412)

| Function / area | Lines | Purity | Depends on | Port target | Phase | Effort | Notes |
|---|---|---|---|---|---|---|---|
| Header, phase-local state, signals | 1–71 | scene-tree/Node, signals | BasePhase | `engine/src/phases/scoring.ts` + `state.phase_state.scoring` | 2 | S | 4 signals; 13 instance fields (§3) |
| `_on_phase_enter` | 72–164 | autoload-coupled | MissionManager.check_all_objectives, AIPlayer.record_ai_objectives (L97–103), SecondaryMissionManager, GameEventLog | `engine/src/phases/scoring.ts` | 2 | S | Human-vs-AI branch for score-or-hold (L120–131). AI stats recording moves to `ai`/`sim` |
| `get_available_actions`, `validate_action` | 165–349 | reads-state | AIPlayer (L181, 201, 227) | same | 2 | S | |
| `process_action` dispatch, discard/hold secondary | 350–421 | autoload-coupled | SecondaryMissionManager, GameEventLog | same | 2 | S | `HOLD_SECONDARY` returns `changes: []` but mutates SMM state (L394–407) |
| `_handle_end_turn` | 422–607 | autoload-coupled, signals | PhaseManager.run_turn_ending_hooks (L516), MissionManager EOT primary (L531–537), `battle_round_ending` (L574) | same | 2 | M | Gate order: coherency → Acrobatic Escape → redeploy → card action → secondaries → EOT primary → game end → flag resets → player switch |
| Coherency removal gate | 608–709, 744–773 | reads-state | AIPlayer (L612) | same | 2 | S | Unstable sort by `nearest_inches` (L700) |
| Card action resolve/skip | 710–743 | autoload-coupled | MissionManager | same | 2 | S | |
| Game end, winner | 774–822 | autoload-coupled | MissionManager EOG scoring | same | 2 | S | Emits `meta.game_ended`, `meta.winner` diffs |
| Flag-reset diffs | 823–954 | pure (builds diffs) | GameState | `engine/src/phases/turnReset.ts` | 2 | S | |
| Destroy remaining reserves | 955–1040 | autoload-coupled | SecondaryMissionManager, MissionManager.record_unit_destroyed, ToastManager (L1028, UI) | same | 2 | S | |
| Acrobatic Escape vanish | 1049–1244 | autoload-coupled, signals | UnitAbilityManager, ToastManager | `engine/src/phases/scoring.ts` (+ codex hook) | 3 | S | Faction rule (Custodes) |
| End-of-turn redeploy | 1245–1412 | autoload-coupled, signals | ToastManager | same | 3 | S | Faction rules |

### 2.4 `40k/autoloads/TerrainManager.gd` (1442) — layout part only; queries listed for completeness

| Function / area | Lines | Purity | Depends on | Port target | Phase | Effort | Notes |
|---|---|---|---|---|---|---|---|
| State, constants | 1–65 | — | — | `engine/src/geometry/terrain.ts` | 1 | S | `current_layout`, `terrain_features`, `layout_objectives` |
| 11e layout index, metadata, matchup lookup | 66–157 | file IO | `res://terrain_layouts/index_11e.json` (L91) | `data/src/terrain/layouts.ts` | 1 | S | `get_layouts_for_matchup` normalises `_`→`-` and tries both orders (L140–152) |
| Load layout JSON → pieces, walls | 158–414 | file IO, signals | Measurement.PX_PER_INCH (40), GameState (mirrors into `board.terrain`, L180–186) | `data/src/terrain/layouts.ts` (parse) + `engine/src/geometry/terrain.ts` (build) | 1 | M | Converts inches → px; keep inches in TS (rule 2.3.1). Unknown id falls back to `legacy_fallback_mirror_1` (L166–175) |
| Terrain queries (point-in-poly, penalties, walls, 11e categories, cover, LoS, visibility, move-through) | 415–725, 783–1442 | reads-state, autoload-coupled | Measurement, RulesEngine, EnhancedLineOfSight, codex detection-range hooks loaded by path (L1069–1087, 1388) | `engine/src/geometry/terrain.ts`, `engine/src/geometry/los.ts` | 1 | L | Owned by the geometry inventory |
| Save/load terrain | 726–782 | reads-state, signals | — | `engine/src/serializer` | 1 | S | Save stores only the layout id + simplified pieces; load reparses the JSON (L742–751). `layout_objectives` is re-read from the layout, not from the save |

### 2.5 Data scripts

| File: area | Lines | Purity | Depends on | Port target | Phase | Effort | Notes |
|---|---|---|---|---|---|---|---|
| `PrimaryMissionData11e.gd`: header, constants | 1–86 | pure | — | `data/src/missions/primaryCards11e.ts` | 1 | S | Header says rules translated from 40kdc 1.0.19 (L5–6); ATTRIBUTION says the vendored JSON is 1.4.5 (R2) |
| `PrimaryMissionData11e.gd`: 25 card definitions | 87–443 | pure | — | same (generate to JSON or keep as TS literal) | 1 | M | Key `own|opponent`; 21 `approximate` flags |
| `PrimaryMissionData11e.gd`: text attach | 444–470 | file IO | `res://data/40kdc/missionCards.json` | same | 1 | S | |
| `PrimaryMissionData11e.gd`: API | 471–503 | pure | — | same | 1 | S | |
| `PrimaryMissionData11e.gd`: rule → text | 504–641 | pure | — | `ui-kit/src/missions/primaryText.ts` (or reuse calc `primarycard.mjs`) | 5 | S | |
| `SecondaryMissionData.gd`: 25 cards | 1–662 | pure (edition read) | GameConstants | `data/src/missions/secondaryCards.ts` | 1 | M | 13 cards carry `scoring_11e`, 7 are 11e-only; port the 18-card 11e deck only |
| `SecondaryMissionData.gd`: API | 663–722 | pure | GameConstants | same | 1 | S | 11e deck order is a fixed list (L670–678): shuffle input order must match |
| `SecondaryMissionData.gd`: text | 723–918 | pure | — | `ui-kit/src/missions/secondaryText.ts` | 5 | S | |
| `MissionData.gd` | 1–338 | pure | — | **drop** (keep a 20-line `take_and_hold` default for `current_mission`) | 1 | S | 10e |
| `DeploymentZoneData.gd`: API + JSON loader | 1–186 | file IO, pure | Measurement | `data/src/missions/deploymentZones.ts` | 1 | S | Static `_json_cache` (L146) |
| `DeploymentZoneData.gd`: hardcoded fallbacks | 187–517 | pure | — | **drop** (JSON exists for all 6 types) | — | — | Fallback `match` has no `tipping_point` (L36–49) |

## 3. Hidden state that must become serialisable

Everything below must live in `state.missions` / `state.phase_state.scoring` (rule 2.3.1). Today mission state is saved as side blobs (`mission_manager`, `secondary_missions`) **outside** the state the replay `state_hash` covers. That hash view is `{units, players, factions, meta}` (`40k/tools/parity/export_replay_bundle.gd:319–321`), so a mission-state divergence shows up only through VP or unit flags.

**MissionManager (saved by `get_state_for_save`, L3548–3577, 27 keys):** `current_mission` (L17), `objective_control_state` (L18), `_sticky_objectives` (L28), `_kills_this_round` (L31), `_burned_objectives` (L35), `_pending_burns` (L39), `_ritual_objectives` (L43), `_pending_rituals` (L47), `_terraformed_objectives` (L51), `_pending_terraforms` (L55), `_vp_timeline` (L59), `burn_in_progress` (L63), `burned_objectives` (L64), `removed_objectives` (L67), `supply_drop_resolved_round_4` (L68), `kills_per_round` (L72), `character_claimed_objectives` (L76), `player_dispositions` (L81), `player_primary_missions` (L83, full card dicts; store the card id and look it up), `_primary_vp_this_turn` (L85), `_control_at_turn_start` (L88), `_eog_primary_scored` (L90), `_primary_state_11e` (L103, per-player marker/token lists), `_relic_markers_11e` (L106), `_relic_setup_prompt_pending` (L110), `_alive_at_turn_start_11e` (L113), `_units_alive_at_round_start` (L1364). The 10e keys can be dropped.

**MissionManager, NOT saved:**
- `objective_contested_state` (L23): drives the CONTESTED label; restored only by the next recompute. Add it to the state.
- `_warned_unimplemented_actions` (L92): log-once guard; logger concern.
- Control cache `_control_cache_sig/_valid/_parts/_parts_now`, perf counters (L314–356), `_oc_memo` (L734–735), `_codex_scripts` (L650): caches; drop.
- `objectives_visual_refs` (L24): scene nodes, also read by FactionAbilityManager (`autoloads/FactionAbilityManager.gd:1421–1437`); UI only.

**SecondaryMissionManager (saved, L3156–3163):** `_player_state` (deck order, active cards with `mission_data` targets/guards, `pending_score_vp`, `score_held`, `vp_scored_this_turn`, `pending_interaction`, discard, `secondary_vp`, `secondary_vp_this_turn`, `vp_by_mission`, `mode`, `initialized`), `_units_destroyed_this_turn`, `_objective_control_at_turn_start`, `_active_actions`.

**SecondaryMissionManager, NOT saved:** `_while_active_vp_this_window` (L57); `_rng` state (L59). After a load, later reshuffles (shuffle-back, replace) do not continue the pre-save stream.

**ScoringPhase (phase-local, none saved):** `_secondary_results` (L25), `_turn_ended` (L27), `_awaiting_acrobatic_escape_vanish`, `_acrobatic_escape_vanish_pending`, `_acrobatic_escape_vanish_offered` (L30–32), `_awaiting_end_turn_redeploy`, `_end_turn_redeploy_pending`, `_end_turn_redeploy_offered` (L45–47), `_awaiting_coherency_removal`, `_coherency_removal_pending` (L56–57), `_awaiting_card_action`, `_card_action_pending`, `_card_action_offered` (L66–68). A mid-scoring save loses the open prompt.

**TerrainManager:** `current_layout`, `terrain_features`, `layout_objectives` (L10–29). Saved only as `board.terrain_layout` (`autoloads/GameState.gd:1481, 1570`) and re-derived. Keep `board.terrain_layout` + a data version in state; derive pieces from data.

**Global/static registries:** ActionsManager `_definitions`, `_use_counts` (`scripts/rules/ActionsManager.gd:30–31`) hold the per-game `mission_*` actions; derive them from `state.missions.primary`. `GameConstants.edition` (static, L27): make it a state/context field (11 only).

**Direct state writes that bypass the diff pipeline (must become diffs, rule 2.3.2):** `meta.mission_type` (MM L208), `board.objectives` (MM L249), `meta.dispositions_11e` (MM L1635), `players.<p>.primary_vp` / `.vp` (MM L3303–3304, 3379–3380), `board.terrain` (TM L184), unit `flags.beacon` / `flags.marked_for_death` (SMM L2191–2235, 2593–2637). Secondary VP already uses diffs (SMM L1580–1595).

## 4. Nondeterminism sources

1. **Secondary deck RNG is unseeded by default.** `_rng.randomize()` (SMM L62). It is seeded only when `meta.game_seed` exists (L112–115) or `set_test_seed` is called (L66–71; AIBenchmarkRunner does this). Fix: always derive a per-player stream from the game seed (rule 2.3.3). The plan already flags this (§1 Missions row).
2. **One RNG shared by both players, reseeded per `setup_tactical_deck`.** P1 is set up first, then P2 reseeds (`phases/CommandPhase.gd:118, 121`). So every later shuffle for either player (shuffle-back L257, replace L540/548) draws from P2's seeded stream in call order. To replay Godot bundles bit-exactly, the TS port must reproduce this ordering. After parity is reached, switch to per-player, per-event streams.
3. **RNG state is not saved** (§3), so post-load reshuffles diverge from an uninterrupted game.
4. **Supply Drop objective removal** uses `RulesEngine.make_rng()` (MM L1328). This is 10e only; drop it.
5. **Behaviour depends on who is human.** ScoringPhase score-or-hold vs immediate scoring (L120–131), card-action prompt vs auto-pick (L497–512), coherency gate (L608–650), and the SMM AI deck filter (L123–127, currently a no-op). AIPlayer.is_ai_player is live autoload state. It must be in `state.meta.players[p].controller` so replays are the same with or without the AI node.
6. **Unstable sorts with ties.** Godot `sort_custom` is not stable: relic markers by distance (MM L1716; mirrored layouts produce equal distances), guard pairing (SMM L2305, 2416), coherency detail order (ScoringPhase L700). JS `Array.prototype.sort` is stable, so tie results can differ. Add explicit id tie-breaks in both engines before the freeze, or record the Godot order in the oracle.
7. **Float precision.** Godot 4 `Vector2` is float32. Objective positions, terrain polygons and model positions are Vector2 in px (inches × 40, MM L234–236, TM L211). JS doubles will disagree at range boundaries (3.78740157" control radius, MM L524) unless the TS geometry rounds through `Math.fround` where Godot stores Vector2. This is shared with the geometry inventory.
8. **Dictionary order.** Godot dicts keep insertion order. JS objects move integer-like keys (`"1"`, `"2"`, round numbers in `kills_per_round`, `_vp_timeline`, `_units_alive_at_round_start`) to the front. Loops such as `for spk in _primary_state_11e` (MM L1856) and `for player_key in _player_state` are order-sensitive only when keys mix types; use `Map` or arrays for `kills_per_round` (which mixes `"3"` and `"_3_counted"`, L1408–1411).
9. **Timers.** Only `Time.get_ticks_usec` for perf counters (MM L361–387). It does not affect decisions. Drop it.
10. **Control cache on `Dictionary.hash()`** (MM L337–355). A hash collision would skip a recompute. Not reproducible in JS; drop the cache.

## 5. Existing tests usable as oracles

Run on 2026-12-21 (headless, `godot --headless --path 40k --script res://tests/<file>.gd`); results in brackets:

| Test | Lines | Covers | Run result |
|---|---|---|---|
| `40k/tests/test_primary_missions_11e.gd` | 604 | Disposition pairing, primary rule types, caps, condemn | 56 passed, 0 failed |
| `40k/tests/test_secondary_deck_11e.gd` | 493 | 18-card deck, draw, conditions, destroyed records | 102 passed, 0 failed |
| `40k/tests/test_t013_mission_manager_save_load_pin.gd` | 157 | MissionManager save/load round trip | 20 passed, 0 failed |
| `40k/tests/test_oc_per_model_14_02.gd` | 453 | Per-model OC sum, battle-shock, overrides | 63 passed, 0 failed |
| `40k/tests/test_iss055_objectives_11e.gd` | 169 | 14.01–14.03 terrain objectives, secured | 16 passed, 0 failed |
| `40k/tests/test_card_action_prompts_11e.gd` | 516 | Card action prompts, resolve/decline | 87 passed, 0 failed |
| `40k/tests/test_secondary_interactions_11e.gd` | 426 | MfD, Tempting Target, Beacon, guards | 53 passed, 0 failed |

Not run in this survey (candidates): `40k/tests/test_secondary_missions.gd` (454), `test_secondary_score_or_hold_11e.gd` (150), `test_secondary_draw_shuffle_back_terminates.gd` (84), `test_secondary_swap_draw_11e.gd` (91), `test_secondary_swap_visuals.gd` (UI), `test_mp_scoring_11e.gd` (103), `test_vigilance_eternal_sticky_392.gd` (157), `test_gdm_sourced_11e.gd` (154), `test_consolidate_objective_choice_11e.gd`, `test_consolidate_terrain_objective_11e.gd`, `test_rng_determinism_extended.gd` (222), `test_save_load_audit_roundtrip.gd` (267), `test_ai_11e_charge_ev_primary_cap.gd`; GUT: `40k/tests/unit/test_sticky_objectives.gd` (344), `unit/test_mission_selection.gd` (201), `unit/test_layout_home_objective_zones.gd` (74), `unit/test_deployment_zone_polygon_guard.gd` (163), `unit/test_fixture_boards_current.gd` (179), `unit/test_ai_fix_obj_area_*.gd`, `unit/test_ai_fix_secured_aware.gd`, `unit/test_ai_fix_eog_timing.gd`.

Windowed scenarios (mostly `execute_script` steps: convert to state-path assertions per plan §3): `40k/tests/scenarios/sp/iss063b_secondary_deck_11e.json`, `iss064b_primary_disposition_11e.json`, `iss064c_primary_mission_panel_11e.json`, `iss064g_card_action_skip_11e.json`, `iss064h_card_action_visibility_11e.json`, `iss064j_mission_action_sabotage_11e.json`, `secondary_score_or_hold_11e.json`, `secondary_discard_after_scoring.json`, `iss_secondary_replace_clears_marker_11e.json`, `objective_contested_vs_uncontrolled.json`, `objective_labels_survive_load.json`, `objective_oc_per_model_sum_11e.json`, `terrain_11e_layouts.json`, `consolidate_onto_terrain_objective_11e.json`. 176 of 906 `scenarios/sp/*.json` mention objectives/missions.

AI exams touching scoring: `40k/tests/exams/sec02_command_phase_scores_held_objectives.json`, `mv01_take_the_free_objective.json`, `mv03_prefer_the_reachable_objective.json`.

**Missing oracle (add in Phase 1–2):** a Godot exporter of `{state, objective → controller, contested, per-player level}` per layout and fixture, and a deck-order golden (`game_seed`, player → 18-card order and the first N draws, including shuffle-backs). Pair it with `40k/tools/parity/export_rng_goldens.gd`, which already covers `hash([seed, player, "secondary_deck"])` (L82). Also extend the replay-bundle hash view, or add a second hash, to cover `mission_manager` and `secondary_missions`.

## 6. Risks

- **R1 Two terrain geometries.** Godot reads `40k/terrain_layouts/*.json` (generated from 40kdc, `generated_by: scripts/40kdc/generate-terrain-layouts.mjs`). The calc and terrain apps use geometry rebuilt from the Event Companion PDF v1.2/v1.4 (`server/tools/gen-calc-terrain.mjs:7–12`; commits e5d56dc, 8f431c4). Replay parity needs Godot's geometry; the product wants the corrected one. **Decision needed:** port the PDF geometry into Godot before the Phase 4 freeze and regenerate the oracles, or ship both datasets with a `layout_source` field in state.
- **R2 Card data version drift.** Godot primary rules are hand-translated (header cites 40kdc 1.0.19, `PrimaryMissionData11e.gd:5–6`; 21 rules marked `approximate`). The calc's `primary-cards-data.mjs` is generated from 1.4.5. Diff the two before porting, and pick one source for `data/missions`.
- **R3 Scoring outside the diff pipeline.** Primary VP and unit marker flags are written directly (§3). Replays work today only because the whole process runs again. The TS port must emit these as diffs, so a Godot-diffs vs JS-diffs comparison will show "extra" diffs on the JS side. Compare by state hash, not by diff list.
- **R4 State hash blind spot.** Bundles do not hash mission/secondary state (§3), so a wrong deck order or control map can pass parity until it changes VP. Add mission state to the hash, or a per-action `missions_hash`.
- **R5 Circular coupling.** MissionManager ↔ SecondaryMissionManager (MM calls SMM private zone helpers 8×; SMM reads MM control state and range). Extract `missions/zones.ts` and `missions/objectiveRange.ts` first.
- **R6 Codex reach-in.** OC and detection range load codex scripts by path (MM L652–701, TM L1069–1087). Phase 2 needs a stub hook registry; Phase 3 fills it. Orks/Custodes first means Custodes `CustodesDetachments.oc_bonus` and the Ork detection hooks arrive with them.
- **R7 Human-vs-AI branches** change game flow (§4.5). The sim (Phase 4) runs AI vs AI, but what-if branches start from human games. Make the controller part of the state and test both paths.
- **R8 Unstable sort ties and float32** (§4.6–4.7) can make the auto-picks (relic markers, guards) and control borderline cases differ from Godot. Expect a small residue of hash mismatches; add tie-breaks in Godot before the freeze.
- **R9 Possible pre-existing bug (not validated):** `load_state` does not re-register the 11e mission actions (only `initialize_dispositions_11e` calls `_register_mission_actions_11e`, MM L1633). If a fresh process loads a save, Sabotage and the other mission actions may be missing. Check this with a save/load test before trusting save fixtures as oracles for mission actions.
- **R10 Size.** 11e-only code to port is about 7.5k lines (MM ≈2.6k after dropping 10e, SMM ≈2.9k, ScoringPhase 1.4k, data ≈1.3k) plus geometry shared with the terrain/LoS inventory. Effort is L overall: two to three sessions for MM, two for SMM, one for ScoringPhase, one for data.

## 7. Module dependency graph (port targets)

```
data/missions/primaryCards11e        -> []
data/missions/secondaryCards         -> []
data/missions/deploymentZones        -> []
data/terrain/layouts                 -> []
engine/geometry/terrain              -> [engine/geometry/measurement, data/terrain/layouts, codex hooks (detection range)]
engine/missions/zones                -> [engine/geometry/measurement, data/missions/deploymentZones, engine/core/state]
engine/missions/objectives           -> [data/terrain/layouts, data/missions/deploymentZones, engine/geometry/measurement, engine/core/state]
engine/missions/objectiveRange       -> [engine/missions/objectives, engine/geometry/terrain, engine/geometry/measurement]
engine/missions/oc                   -> [engine/rules/stats, engine/rules/attackSequence(group_battle_shocked), engine/abilities/effectPrimitives, codex OC hooks]
engine/missions/control              -> [engine/missions/objectiveRange, engine/missions/oc, engine/missions/secured, engine/core/state]
engine/missions/secured              -> [engine/missions/control, engine/abilities/unitAbilities]
engine/missions/kills                -> [engine/core/state]
engine/missions/vp                   -> [engine/core/diff, data/missions/primaryCards11e]
engine/missions/primary11e           -> [data/missions/primaryCards11e, engine/missions/control, engine/missions/kills, engine/missions/zones, engine/missions/vp, engine/geometry/terrain, engine/core/actionsRegistry]
engine/missions/secondary            -> [data/missions/secondaryCards, engine/rng, engine/missions/control, engine/missions/objectiveRange, engine/missions/zones, engine/missions/vp, engine/core/diff]
engine/phases/scoring                -> [engine/phases/base, engine/missions/control, engine/missions/primary11e, engine/missions/secondary, engine/missions/kills, engine/phases/turnReset, engine/rules/coherency, engine/core/turn]
engine/serializer (missions section) -> [engine/missions/*, data/terrain/layouts]
ui-kit/missions/text                 -> [data/missions/primaryCards11e, data/missions/secondaryCards]
```
