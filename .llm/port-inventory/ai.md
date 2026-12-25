# Port inventory: AI (decision maker, driver, plans, profiles, simulator)

Read-only survey, 2026-12-21. Source repo: `/home/user/warhammer-40k-godot`, Godot 4.4.1.stable.
Paths below are relative to `40k/` unless they start with `tools/`, `web/` or `.llm/`.
Line counts come from `wc -l`. File:line references are to the current tree.
Plan references: `.llm/web-migration-plan.md` §2.3 (engine rules), §3 (oracles), §4 (phases).

## 1. Summary

**Core AI logic (in scope for `web/packages/ai` and `web/packages/sim`): 13 files, 38,376 lines.**

| File | Lines | Kind | What it does |
|---|---:|---|---|
| `scripts/AIDecisionMaker.gd` | 29,190 | `RefCounted`, all `static` (519 funcs) | The brain. `decide(phase, snapshot, available_actions, player) -> action dict` (:3288) for every phase, plus `evaluate_*` hooks for reactive windows, the K-card `suggest_action` (:3490), plan consumption, tunable parameters and profile rules, decision records. It claims "pure, no scene tree" (:4-6). That is **not quite true**: about 60 `static var` caches persist between calls, and it reaches 11 autoloads through late-bound `get_node_or_null` helpers. |
| `autoloads/AIPlayer.gd` | 4,426 | `Node` autoload | The driver. A `_process` frame loop with delay timers and a watchdog. It listens to 7 autoload signals and 12 phase-instance signals, builds the snapshot, calls `decide`, routes the action through `NetworkIntegration.route_action`, and handles failures (fallback, retry, skip lists). It also turns movement decisions into staged model moves, answers reactive windows, runs the K suggestion with Accept, writes the decision log, and has a stall breaker for human gates. |
| `autoloads/AIBenchmarkRunner.gd` | 861 | `Node` autoload | `--ai-benchmark`: plays one AI-vs-AI game headless from a fixture and seed, and writes the result JSON plus a `wh40k_ai_game_record`. Also has **exam mode** (B4), which compiles GDScript `setup` and `assert` snippets at runtime (:220-237), and rollout overrides (`--bench-override`). |
| `autoloads/PlanSimulator.gd` | 605 | `Node` autoload | PM-8b: runs N seeded AI-vs-AI games in one process to compare two plans. It owns the "full reset list" between games (:290-415) and the seeding of 4 RNG channels (:231-248). |
| `scripts/PlanManager.gd` | 535 | static | Plan storage and listing (`user://ai_plans/` plus the shipped `res://data/ai_plans/`), game identity, ranking and auto-match (`find_plan_match_for` :457). |
| `scripts/PlanValidator.gd` | 755 | static | Validates the `wh40k_ai_plan` v1 format: zones, layouts, coherency, attachments, reserve caps, coverage. |
| `scripts/PlanRecorder.gd` | 467 | static | PM-5: serialises the board as laid out in the editor into a plan. Reads the live GameState and phase log. |
| `scripts/AIAbilityAnalyzer.gd` | 675 | static | Pure analysis of a unit's abilities and leader bonuses: FNP, stealth, lone operative, offensive and defensive multipliers, Deadly Demise. |
| `scripts/AIGameRecord.gd` | 120 | static | M1: builds and validates the `wh40k_ai_game_record` schema (provenance, decision records joined to outcome). |
| `scripts/AISuggestionTestCases.gd` | 209 | static | Saves a K-card verdict as `<id>.w40ksave` + `<id>.json` (`wh40k_ai_test_case`). Holds `signature`, `same_choice` and `check_case`, which form the rollout and ai_case oracle. |
| `scripts/AIReasoningGlossary.gd` | 298 | static | Plain-English labels for the `score_breakdown` terms (UI text data). |
| `scripts/ProfileManager.gd` | 145 | static | `user://ai_profiles/*.json` CRUD and validation. |
| `scripts/GameWatcher.gd` | 90 | static | Watches one running game until it completes or stalls (progress signature on a wall clock). |

**AI-facing UI (Phase 5, rewritten rather than translated; listed for completeness): 12 files, 4,125 lines.**
`scripts/AISuggestionBreakdownPanel.gd` 1170, `AISuggestionBoardOverlay.gd` 452, `AITurnReplayPanel.gd` 375, `AITurnSummaryPanel.gd` 248, `AIMovementPathVisual.gd` 153, `AIThoughtLinkVisual.gd` 109, `AIUnitHighlight.gd` 50, `IntentPainter.gd` 449 (plan-editor earmark painter), `IntentOverlay.gd` 88, `dialogs/PlanBrowserDialog.gd` 304, `dialogs/PlanSaveDialog.gd` 149, `autoloads/PlanSimulatorUI.gd` 578 (polls PlanSimulator with a `Timer`, :157/:473).
`Main.gd` has 69 references to `AIPlayer`/`AIDecisionMaker` (the K key, Accept, AI configuration). `MainMenu.gd` has 9.

**Data:** `data/ai_config.json` (only `PLANS_ENABLED: 1`), `data/ai_profiles/baseline_2026_08.json` (234 params, 0 rules), `data/ai_plans/*.json` (3 Ork plans). Together these are 29.7 KB. Format docs: `docs/PLAN_FORMAT.md`, `docs/AI_PLANS_GUIDE.md`.

**Out-of-process tooling (Phase 7):** `tools/ai_lab/` (32 entries: rollout.py, determinism_check.py, run_paired.py, gate_candidate.py, check_exams.py, …), `40k/tools/llm_commander/`, `40k/tools/llm_critic/`, `ai_fix_loop.sh`, `ai_improve_loop.sh`, plus the `ai-visualizer/` and `ai-creator/` HTML pages, which read the decision-log and profile formats.

## 2. Per-file tables

Purity classes: **pure** (args → result only) · **reads-state** (reads the snapshot or static caches it owns) · **autoload-coupled** (calls live autoloads: RulesEngine, MissionManager, …) · **scene-tree/Node** · **signals** · **timers/frames** · **file/network IO**.
Port targets are proposed module paths. Phase numbers follow plan §4. Effort: S < 2k, M 2–10k, L > 10k lines of port work.

### 2.1 `scripts/AIDecisionMaker.gd` (29,190 lines, 519 static funcs)

| Area | Lines | Purity | Dependencies | Port target | Ph | Eff | Notes |
|---|---|---|---|---|---|---|---|
| Name helpers, constants, late-bound autoload getters | 1–100 | autoload-coupled | RulesEngine, Measurement, GameState, TerrainManager, UnitAbilityManager, DebugLogger via `Engine.get_main_loop()` | `ai/src/context.ts` (injected `AiContext`) | 4 | S | 24 `get_node_or_null` sites in total (RulesEngine, Measurement, GameState, TerrainManager, UnitAbilityManager, FactionAbilityManager, MissionManager, SecondaryMissionManager, StratagemManager, PhaseManager, AIPlayer). All of them become fields of an injected context (§2.3 rule 5). Constants are in px (`PIXELS_PER_INCH 40`, board 1760×2400). Keep px inside the AI, or convert at the context boundary (rule 2.3.1 wants inches). |
| Move-terrain penalties, LoS and weapon targeting wrappers, shoot-assignment sanitiser | 98–383 | autoload-coupled | TerrainManager, RulesEngine (`get_eligible_targets`, `validate_shoot`, `validate_blast_targeting`, `get_unit_weapons`, `_check_target_visibility`) | `ai/src/eval/targeting.ts` | 4 | S | Thin wrappers over engine predicates. Port them as calls into `engine` query APIs; do not copy the rules. |
| ROLLOUT forced decisions | 385–412 | reads-state (static `_rollout_overrides`) | — | `ai/src/memory.ts` + `sim/src/branch.ts` | 4 | S | This is the existing what-if hook: a one-shot forced move, shoot or charge per {round, player, unit}. It maps directly onto `branch(state, choiceA|choiceB)` (§4 Phase 4.2). |
| Static caches + `reset_caches` / `load_config_overrides` / profiles | 342–666 | reads-state, **file IO** (`FileAccess` at :616-641 reads `res://data/ai_config.json` and `user://ai_config.json`) | data | `ai/src/memory.ts`, `ai/src/params.ts` | 4 | S | See §3 for the full cache list. Config files come from the injected data, not the filesystem. |
| AI plans: deployment, formations, reserves, earmarks | 667–1427 (31 funcs) | reads-state, autoload-coupled (PlanManager auto-match via `load()`) | PlanManager, PlanValidator, Measurement (overlap), zones | `ai/src/plans/consume.ts` | 4 | M | Mirrors coordinates for seat 2. `_plan_positions_legal` (:866) uses polygon tests (float32, see §4). |
| Profile rules + `get_param` / `get_param_int` resolver | 1428–1600 | reads-state | `_player_profiles`, `_config_overrides`, `_active_rule_overrides` | `ai/src/params.ts` | 4 | S | Priority: rule override > profile > config > default (:1553). **Bug to keep for parity:** `_get_base_param_value` (:1518-1528) loops over `_player_profiles` in insertion order and returns the first player's value, not the current player's. Use `Map` to keep that order. |
| Coefficient constants (fight, charge, reserves, objectives, scoring horizon) | 1600–2294 | pure | — | `ai/src/params.defaults.ts` | 4 | S | About 230 tunables (the baseline profile lists 234). Generate the defaults table from the GDScript `const`s with a script, not by hand. |
| **Seeded AI RNG (M2)** | 2295–2345 | reads-state (static RNG) | Godot `RandomNumberGenerator` (PCG32) | `ai/src/rng.ts` over `engine/src/rng` `GodotRng` | 4 | S | `set_ai_seed(-1)` calls `randomize()`, which reads the OS clock. `ai_shuffle` is a Fisher-Yates using `randi_range`. |
| Decision records, term ledger (`_t_add` / `_t_mul`), thinking context and narration | 2346–2615 | reads-state | — | `ai/src/records.ts` | 4 | S | Records drain `_param_reads`. The records are an output contract read by AIGameRecord, ai-visualizer, exams, the K card and determinism_check.py, so keep the schema byte-compatible. |
| Hidden and overwatch awareness notes, thinking-step utilities | 2616–2848 | reads-state | — | `ai/src/records.ts` | 4 | S | |
| Faction aggression helpers, melee chase gate | 2849–3214 | autoload-coupled (FactionAbilityManager Waaagh helpers) | FactionAbilityManager | `ai/src/eval/aggression.ts` | 4 | S | Calls into the Phase 3 codex. |
| **Main entry `decide()`** | 3216–3475 | reads-state + mutates caches | all phase deciders | `ai/src/decide.ts` | 4 | S | Clears per-decision buffers (:3350-3355) and invalidates round- or phase-keyed caches (:3366-3424) **based on the phase argument**, so the order of calls matters. |
| `suggest_action` (K card) and in-progress move suggestion | 3477–3782 | reads-state, **scene-tree** (reads `PhaseManager.current_phase_instance.active_moves` :3555-3556; calls `AIPlayer.recompute_destinations_for_cap` :3581) | PhaseManager, AIPlayer, `GameState.create_snapshot` (:3685) | `ai/src/suggest.ts` | 4 | M | Snapshots and restores the caches (:3696, :3743). Unseeded RNG seed = `hash("%d|%d|%s" % [phase, player, JSON.stringify(units)])` (:3508). Godot `String.hash` and `JSON.stringify` already have TS ports: `engine/src/rng/godot-hash.ts` and `state/canonical.ts`. |
| Multi-phase plan (T7-23), movement intent ledger (COORD-2) | 3783–4222 | reads-state + caches | — | `ai/src/plan/turnPlan.ts` | 4 | S | |
| Formations: transports, reserves declarations | 4223–5051 | reads-state, autoload-coupled | StratagemManager (CP), codex (Custodes/SM detachments via `load()`) | `ai/src/phases/formations.ts` | 4 | M | |
| Deployment, redeployment | 5052–5847 | reads-state, **AI RNG** (scatter via `_find_in_zone_formation` / `_find_wall_free_center`, :24945/:24996), TerrainManager | TerrainManager, Measurement | `ai/src/phases/deployment.ts` | 4 | M | `_deploy_terrain_choice` cache (:546, :5231, :5796). |
| Scout and helpers, roll-off, first-turn roll-off | 5848–6345 | reads-state | Measurement | `ai/src/phases/scout.ts`, `rolloff.ts` | 4 | S | |
| Command phase, detachment ability selections | 6346–6786 | reads-state, autoload-coupled | SecondaryMissionManager, StratagemManager, codex `load()`s | `ai/src/phases/command.ts` | 4 | S | |
| **Movement** `_decide_movement` | 6788–7745 | reads-state + caches | everything below | `ai/src/phases/movement.ts` | 4 | M | 954 lines in one function. Unit order is sorted with `sort_custom` (:7094, :7144), which is **unstable** (see §4). |
| Reserves arrival, transport disembark | 7746–8911 | reads-state, autoload-coupled | TerrainManager, MissionManager, `_failed_disembark_unit_ids` | `ai/src/phases/reserves.ts`, `disembark.ts` | 4 | M | |
| Objective evaluation (secured-aware) | 8912–9420 | autoload-coupled (MissionManager `is_objective_secured`, `model_in_objective_range`, `model_oc`, …) | MissionManager | `ai/src/eval/objectives.ts` | 4 | S | |
| **Unit-to-objective assignment** (COORD-5 need ledger, keeper release, race) | 9421–12016 | reads-state | eval/objectives, threat | `ai/src/eval/assignment.ts` | 4 | L | 2.6k lines and the most tuned code (FIX_* pins). It has 38 `score > best` comparisons where a tie keeps the first, so iteration order matters. |
| Engaged unit (fall back), fall-back positioning, survival | 12017–12690 | reads-state | Measurement | `ai/src/eval/engaged.ts` | 4 | S | |
| Advance decision, movement helpers, heavy/half-range, shooting-range-for-move | 12691–14057 | reads-state | RulesEngine weapon profiles | `ai/src/eval/advance.ts`, `ai/src/move/*.ts` | 4 | M | Includes `_prof_*` counters (:24761-24775). These are instrumentation only. |
| Lone Operative / Deadly Demise, terrain-aware pathing | 14058–14940 | reads-state, TerrainManager | TerrainManager | `ai/src/move/*.ts` | 4 | M | |
| Screening / defensive positioning | 14941–16437 | reads-state, Geometry2D | Measurement, TerrainManager | `ai/src/move/screening.ts` | 4 | M | `Geometry2D` and `PackedVector2Array` are float32 (§4). |
| **Shooting**, alternatives capture, focus-fire plan, trade/tempo, archetype | 16439–18244 | reads-state + caches | RulesEngine (`build_snap_assignments_11e`, eligibility), AIAbilityAnalyzer | `ai/src/phases/shooting.ts`, `ai/src/eval/focusFire.ts`, `archetype.ts`, `damage.ts` | 4 | M | `_estimate_weapon_damage` (:18046) is checked against RulesEngine by `tests/test_ai_combat_math_property.gd`. |
| **Charge**: evaluation, charge-move computation | 18246–20381 | reads-state + caches, RulesEngine `validate_base_to_base_possible_rules` | RulesEngine, TerrainManager (charge penalty) | `ai/src/phases/charge.ts`, `ai/src/move/chargeMove.ts` | 4 | M | `_estimate_melee_damage` :19638. |
| **Fight**: order optimisation, pile-in, consolidation | 20383–22553 | reads-state, **scene-tree** (`AIPlayer.is_ai_player` :20428; live `FightPhase.sequencer_11e` :27709-27715; `current_phase_instance` :21372) | PhaseManager phase instance, Custodes/SM codex window checks | `ai/src/phases/fight.ts`, `ai/src/move/pileIn.ts`, `consolidate.ts` | 4 | M | Live phase-instance reads must become reads of `state.phase_state` (§2.3 rule 1). |
| Scoring, primary (Force Disposition), VP-valued objectives, mission achievability, secondary awareness | 22555–24368 | autoload-coupled | MissionManager, SecondaryMissionManager (`mission_data`, `pending_interaction`) | `ai/src/eval/missions.ts`, `ai/src/phases/scoring.ts` | 4 | M | Reads secondary-deck state that must be serialisable in `state` (missions inventory). |
| Utility and scoring functions, cover, weapon keywords, weapon-target efficiency | 24370–25839 | mostly pure (positions, dice math), **AI RNG** in two scatter helpers | AIAbilityAnalyzer, EffectPrimitives | `ai/src/util.ts`, `ai/src/eval/damage.ts` | 4 | M | |
| Stratagem evaluation (grenades, proactive faction stratagems) | 25841–26087 | autoload-coupled | StratagemManager (`can_use_stratagem`, `get_implemented_faction_stratagems_for_player`, `get_player_cp`), Ork codex dispatcher (`load()` :28-29) | `ai/src/eval/stratagems.ts` | 4 | M | |
| Battle-shock denial, **reactive windows** (`decide_window_stratagem` :26921, overwatch :27311, tank shock :27408, counter-offensive :27546, heroic intervention :27832, command re-rolls :28090-28182, rapid ingress :28183, epic challenge :26753, reactive defensive :26814) | 26089–28405 | autoload-coupled, scene-tree (fight sequencer) | StratagemManager, codex, PhaseManager | `ai/src/reactive/*.ts` | 4 | M | Called by the driver outside `decide()`. They produce thinking steps that the driver flushes. |
| Screen gaps, deep-strike denial, hidden (13.09), overwatch exposure, enemy threat ranges, sweeping advance | 28407–29190 | reads-state, TerrainManager (`is_model_hidden`, `detection_range_base_inches`) | TerrainManager, Measurement | `ai/src/eval/threat.ts`, `ai/src/move/screening.ts` | 4 | S | |

Totals: 454 `print(` and 28 `_debug_log_info` calls. Per CLAUDE.md, logs are not removed: route them through an injected logger.
Codex reach-ins through `load()` (37 sites): Custodes ×9, Orks ×6, Space Marines ×11, Space Wolves ×7, plus CommandPhase, MoveTypes, PlanManager and AIAbilityAnalyzer. All of these need the Phase 3 codex modules first.

### 2.2 `autoloads/AIPlayer.gd` (4,426 lines): the driver

| Area | Lines | Purity | Dependencies | Port target | Ph | Eff | Notes |
|---|---|---|---|---|---|---|---|
| Config state, 14 signals, speed and spectator presets | 1–125 | signals, timers/frames | `OS.has_feature("web")` sizes the log rings (:24-25, :4138) | `ai/src/driver/state.ts` (data only) | 4 | S | The UI signals become driver events or callbacks. |
| `_ready` (7 autoload signal subscriptions), `_process` delay timer + 2 s watchdog, `_request_evaluation` | 126–254 | **timers/frames**, signals, Node | SaveLoadManager, GameManager.result_applied, PhaseManager.phase_changed/phase_action_taken, MissionManager.victory_points_scored, SecondaryMissionManager.when_drawn_requires_interaction/interaction_resolved | **rewrite**: `ai/src/driver/loop.ts` (`while (!over) { a = available(); d = decide(); apply(d) }`) | 4 | M | §2.3 rule 4. The watchdog and `_eval_timer` disappear. |
| `configure`, profiles | 255–356 | reads-state, file IO (ProfileManager) | AIDecisionMaker.reset_caches / reset_army_archetype_cache / clear_all_profiles | `ai/src/driver/config.ts` | 4 | S | Profiles come from the data package. |
| Human-gate predicates (fight selecting player, reactive window owner, defender windows) | 357–630 | reads-state, scene-tree (phase instance fields) | PhaseManager.current_phase_instance, GameState | `ai/src/driver/turnOwner.ts` (pure over `state.phase_state`) | 4 | S | In AI-vs-AI sim most gates are false, but `_get_fight_phase_selecting_player` (:397) decides **who acts**. That is a rules query: move it into the engine. |
| Load/reset hooks | 631–780 | Node | SaveLoadManager | `ai/src/memory.ts` (`resetOnLoad`) | 4 | S | ISS-032: AI caches are reset by design on load (:127-131). |
| Seat decision makers (AB-SEAT), perf counters | 782–813 | file IO (`load(script_path)`) | `Time.get_ticks_usec` (:1834, :2192-2274, :2412) | `sim/src/seats.ts` (an AI version is a module import) | 4/7 | S | Perf timings are wall-clock instrumentation only and never feed decisions. |
| K suggestion: request, accept, run accepted | 814–1034 | reads-state, signals | NetworkIntegration, AIDecisionMaker.suggest_action | `ai/src/suggest.ts` + app glue | 4/5 | S | |
| Turn history, phase-change handlers, phase signal wiring (12 phase signals) | 1035–1240 | **signals** | PhaseManager phase instance | replaced by engine **pending-decision fields** in action results (§2.3 rule 6) | 4 | S | Signals wired: reactive_stratagem, fire_overwatch, ability_reroll, command_reroll, unit_move_begun, overwatch, tank_shock, heroic_intervention, rapid_ingress, counter_offensive, fight_selection_required, epic_challenge (:1145-1224). |
| Reactive handlers (overwatch, rapid ingress, tank shock, HI, CO, epic, re-rolls, pending advance moves) | 1241–1869 | signals, **`call_deferred`** (:1327, :1655, :1797) | AIDecisionMaker.evaluate_* | `ai/src/driver/reactive.ts` | 4 | M | Deferred calls run at end of frame, before the next evaluation. Port them as a queue drained before the next `decide`. |
| AI-01: answer AI-owned pending windows | 1870–2008 | reads-state | PhaseManager, StratagemManager | `ai/src/driver/reactive.ts` | 4 | S | |
| `_evaluate_and_act` (gates) | 2009–2201 | reads-state | GameState, PhaseManager | `ai/src/driver/loop.ts` | 4 | S | |
| `_execute_next_action` (snapshot, filtered actions, decide, route, SOAK-2 decline fallback, phase cap, failure handling) | 2202–2732 | reads-state, autoload-coupled | `GameState.create_snapshot`, `PhaseManager.get_available_actions`, NetworkIntegration.route_action | `ai/src/driver/step.ts` | 4 | M | `MAX_ACTIONS_PER_PHASE = 200` (:35) and the `_failed_*` skip lists change trajectories. Port them exactly. |
| Movement execution (stage and confirm, scale destinations, scout) | 2733–3084 | reads-state, autoload-coupled | Measurement, phase staging actions | `ai/src/driver/movement.ts` | 4 | M | Turns `_ai_model_destinations` into STAGE/CONFIRM actions. `recompute_destinations_for_cap` (:1696) calls back into the decision maker after the Advance roll. |
| Movement-path visual | 3085–3108 | **scene-tree** + **AI RNG draw** (:3106) | SceneRefs.board_root | UI only (Phase 5) | 5 | S | **Parity hazard:** this draws from the AI RNG for a node name, but only when a board exists (§4). |
| Speed/spectator/summaries, VP hook | 3114–3255 | timers/frames, signals | — | app/UI | 5 | S | |
| Gate stall breaker | 3256–3370 | **wall clock** (`Time.get_ticks_msec` :3259, :3276) | — | drop (no human gates in sim; the UI gets a prompt component) | 5 | S | |
| Secondary interactions (Tempting Target, Beacon, MFD) | 3371–3639 | signals, reads-state | SecondaryMissionManager | `ai/src/reactive/secondaries.ts` | 4 | S | |
| Performance tracking, logging, humanise | 3640–3854 | reads-state | GameEventLog | `ai/src/driver/telemetry.ts` | 4 | S | |
| Failed deployment / reinforcement fallback | 3855–4141 | reads-state, **AI RNG** (:3892-3893, :4057-4058) | GameState zones | `ai/src/driver/fallbacks.ts` | 4 | S | Random scatter inside the zone. |
| `export_decision_log` | 4142–4252 | **file IO**, wall clock (:4152, :4157) | `user://ai_decision_log*.json` | app download / `sim` output | 5/7 | S | |
| Zone polygon, `probe_t108_*` test hooks, save-load hook | 4253–4426 | reads-state | — | test helpers | 7 | S | |

### 2.3 `autoloads/AIBenchmarkRunner.gd` (861)

| Area | Lines | Purity | Deps | Port target | Ph | Eff | Notes |
|---|---|---|---|---|---|---|---|
| CLI args, profile and plan loading | 1–197, 530–594 | file IO, `OS.get_cmdline_args` (:129) | ProfileManager, PlanManager | `sim/src/benchmark/cli.ts` (Node) | 4/7 | S | |
| Exam mode (`_load_exam_spec`, `_run_gdscript`, `_exam_evaluate`, `_exam_watch_loop`) | 198–323 | **timers/frames** (`create_timer(0.25)` :301, `process_frame` :321), runtime `GDScript.new()` (:228) | AIPlayer | `sim/src/exams.ts` | 4 | M | Setup and assert snippets are GDScript and must be translated to TS (§5). |
| `_kick_off`, `_watch_loop` | 324–529 | **timers/frames** (`Engine.time_scale` :446; `create_timer(0.5)` :492; stall = 90 s wall clock :519) | Main scene, PhaseManager | `sim/src/playOut.ts` (synchronous) | 4 | S | "stalled" vs "completed" depends on machine speed. |
| Results, VP and secondary event hooks, material, provenance | 595–861 | signals, file IO | MissionManager, AIGameRecord | `sim/src/results.ts`, `sim/src/record.ts` | 4 | S | |

### 2.4 `autoloads/PlanSimulator.gd` (605)

| Area | Lines | Purity | Deps | Port target | Ph | Eff | Notes |
|---|---|---|---|---|---|---|---|
| start/cancel/run loop, `_run_one`, `_enter_main_scene` | 53–154, 251–269 | **timers/frames** (`await process_frame` :255-258), `Engine.time_scale` (:94-106), scene change | GameWatcher, Main.tscn | `sim/src/planCompare.ts` over `playOut` | 4 | S | |
| `_bootstrap`, `_seed_everything` (4 channels: global `seed()`, RulesEngine, SecondaryMissionManager, AI), `_restore_randomness` (`randomize()` :410) | 155–250, 400–416 | autoload-coupled | RulesEngine, SecondaryMissionManager, AIDecisionMaker | `sim/src/seed.ts` | 4 | S | In JS, one master seed derives the per-stream seeds. |
| **Reset between games** (StratagemManager, UnitAbilityManager, PhaseManager `_last_round_started`, FactionAbilityManager's 16 fields, MissionManager signal sweep, ActionLogger, GameEventLog, ReplayManager) | 290–399 | autoload-coupled | many | **deleted**: a fresh engine state per game | 4 | S | This is the authoritative list of hidden autoload state that leaks between games (§3). |
| Results, adherence, summary, mean/sd, write | 417–605 | file IO (`user://plan_sim_results/`, timestamp :545) | — | `sim/src/stats.ts` | 4 | S | |

### 2.5 Plans, profiles, records, helpers

| File / area | Lines | Purity | Deps | Port target | Ph | Eff | Notes |
|---|---|---|---|---|---|---|---|
| `PlanManager` storage (list, load, save, rename, delete, slugify) | 37–251 | **file IO** (DirAccess, `user://ai_plans/`, `res://data/ai_plans/`) | — | `data/src/aiPlans.ts` (shipped) + app storage (IndexedDB) | 4/5 | S | `_list_dir_json` sorts paths (:100). The ranking tie-break is total (:510-520), so it is deterministic. |
| `PlanManager` identity and match (`resolve_unit_id`, `resolve_game_identity`, `rank_plan`, `find_plan_match_for`) | 252–535 | reads-state, file IO (army JSON :346-392) | PlanValidator | `ai/src/plans/match.ts` | 4 | S | Auto-match reads **user** plans, so a machine-local directory changes AI behaviour (§4). |
| `PlanValidator` | 1–755 | pure except `zone_json` / `load_plan_file` (file IO :72-127, :727) | data zones/layouts, coherency (GameConstants) | `ai/src/plans/validate.ts` | 4 | S | Port it with `tests/unit/test_plan_validator.gd`. |
| `PlanRecorder` | 1–467 | reads live GameState and the phase log | GameState, PhaseManager | `apps/game/plan-editor/record.ts` (engine-state reader) | 5 | S | Plan editor feature. |
| `ProfileManager` | 1–145 | file IO | — | `data/src/aiProfiles.ts` + app storage | 4/5 | S | |
| `AIAbilityAnalyzer` | 1–675 | **pure** over unit dicts (description regexes) | none (no autoloads) | `ai/src/eval/abilities.ts` | 4 | S | The cleanest port. `tests/unit/test_ai_ability_awareness.gd` is its oracle. |
| `AIGameRecord` | 1–120 | pure | — | `sim/src/record.ts` | 4 | S | Schema `wh40k_ai_game_record`. Keep it compatible with `tools/ai_lab/build_index.py`. |
| `AISuggestionTestCases` | 1–209 | `signature` / `same_choice` pure; `save_case` file IO + wall clock (:87, :102) | SaveLoadManager | `ai/src/testcases.ts` (signature) | 4 | S | `signature()` (:29) is the comparator for the 744 rollout cases. |
| `AIReasoningGlossary` | 1–298 | pure data | — | `ai/src/glossary.ts` (or ui-kit) | 5 | S | |
| `GameWatcher` | 1–90 | **timers/frames**, wall clock | PhaseManager | drop (a synchronous loop cannot stall without being detected) | 4 | S | |
| AI UI files (12 files, 4,125 lines) | — | scene-tree/Node, signals | AIPlayer signals | `apps/game/ai/*` on ui-kit | 5 | M | Rewrite. |

## 3. Hidden state that must become serialisable

Rule 2.3.1 / §6 "hidden phase-local state". Today **none** of the following is saved. The ISS-032 policy is "reset on load" (AIPlayer.gd:127-131, `reset_runtime_state` :631, `AIDecisionMaker.reset_caches` :568). As a result, **a game played straight through and the same game saved and reloaded at a mid-turn point make different AI decisions.** For the what-if simulator this has to be explicit. Proposed: an `AiMemory` JSON object, passed into and returned from `decide()`, stored next to `state` (not inside the rules hash), with a documented `resetOnLoad()` that clears exactly the set Godot clears.

**AIDecisionMaker statics (cleared by `reset_caches`)**: `_focus_fire_plan`/`_built`/`_logged` (:342-343, :559), `_grenade_evaluated` (:361), `_phase_plan`/`_built`/`_round` (:373-375), `_movement_intents` (:383), `_movement_recorded_units` (:427), `_last_movement_candidates` (:431), `_turn_movement_plan` (:442), `_fight_order_plan`/`_built` (:464-465), `_secondary_awareness_p1/p2` + rounds (:477-480), `_primary_awareness_p1/p2` + rounds (:485-488), `_failed_disembark_unit_ids` (:489), `_fight_attack_retry_count` (:490), `_charge_coordination` + round (:495-496), `_fight_coordination` + round (:501-502), `_bodyguards_with_leaders` (:506), `_thinking_steps` (:510), `_decision_records` (:534), `_param_reads` (:1543), `_movement_plan_logged`, `_fight_order_logged`, `_active_rule_overrides` (:565), `_current_player` (:3219).

**AIDecisionMaker statics NOT cleared on load** (they survive a load and therefore leak across games in one process): `_shooting_alternatives` (:354), `_last_unit_order` (:452), `_suggest_focus_unit_id` (:457), `_move_shape_notes` (:516), `_move_waypoint_offset/_cap_px/_log` (:527-529), `_fight_order_scores` (:538), `_target_value_terms` (:542), `_deploy_terrain_choice` (:546), `_last_vp_stakes_line` (:557), `_thinking_context` (:2447), `_rollout_overrides` (:392, including the `used` flags written at :409), `_plan_released_earmarks` (:1270; cleared only by `clear_all_plans` :731), `_player_plans` / `_plan_auto_match_attempted` / `_plan_logged_once` (:688-694), **`_army_archetype_cache` / `_army_archetype_detected` (:2508-2509)**, `_ai_rng` / `_ai_rng_seeded` (:2309-2310), `_config_overrides` (:550), `_player_profiles` (:564), `_prof_*` counters (:24761-24769), `_ork_codex_dispatcher` / `_ork_abilities_module` (module handles, not state).
Of these, `_army_archetype_cache` matters for decisions. It is detected from the **first** snapshot seen and reset only in `configure()` (AIPlayer.gd:300), not in `reconfigure_ai_after_load`. I have not run this, but by reading the code, a load after another game in the same process keeps the old game's archetype.

**AIPlayer instance state**: `_failed_deploy_unit_ids`, `_failed_reinforcement_unit_ids`, `_failed_transport_ids`, `_pile_in_retry_units`, `_select_fighter_retry_count`, `_pending_advance_moves`, `_current_phase_actions` (:34-41), `_ai01_answer`, `_ai01_followup_step` (:1859-1860), `_phase_action_counts`, `_game_performance` (:89-92), `_action_log`, `_turn_history` (partly saved: GameState writes `ai_turn_history` :1524, :1805), `_all_decision_records` (:4133, a ring of 500, or 100 on web), `_seat_dm`, `_last_thinking_phase/_round`. The first seven change trajectories and belong in `AiMemory`. The rest are telemetry.

**Live phase-instance reads that need `state.phase_state`**: `active_moves` (:3555-3556), `sequencer_11e` (:27709-27715), `cus11e_step_unit_asked` (:21372-21374), and the AIPlayer gate predicates (:397-630).

**Autoload state the AI reads** (it must already be in `state` for the engine port): MissionManager secured locks and sticky objectives, SecondaryMissionManager active cards / `mission_data` / `pending_interaction`, StratagemManager CP and usage history, FactionAbilityManager's 16 per-player fields (the list at PlanSimulator.gd:322-348), UnitAbilityManager.

## 4. Sources of nondeterminism

Three of these were checked by running Godot 4.4.1 headless here (probes in the scratchpad, not committed).

1. **AI RNG**, seeded by `set_ai_seed` (:2318). When unseeded, `randomize()` reads the clock (:2315, :2325). Consumers: deployment scatter (:24973-24974, :25009-25010), AIPlayer fallback scatter (:3892-3893, :4057-4058) and **`AIPlayer._show_ai_movement_paths` node naming (:3106)**. That last one is a UI side-effect that draws from the AI stream **only when a BoardRoot exists**, so a headless `--script` run and a Main-scene run with the same seed consume the stream differently. Fix it in Godot (use a counter) before exporting replay bundles, or emulate the phantom draw in JS. Score noise was removed: the comment at :2299-2303 describes the old bug, and nothing applies noise today (`grep ai_randf` finds only the scatter sites).
2. **Suggestion seed** when unseeded: `hash(phase|player|JSON.stringify(units))` (:3508). It depends on Godot's `String.hash` and its JSON float formatting. Both already have TS ports in `web/packages/engine/src/rng/godot-hash.ts` and `state/canonical.ts`.
3. **Global GDScript RNG** (`randi`/`randf`/`Array.shuffle`). PlanSimulator.gd:234-243 documents it as a 4th channel that leaks between in-process games. The AI files themselves do not call it (grep), but code they call might. Check this in the rules inventory.
4. **Unstable sort.** `Array.sort_custom` is Godot's introsort and is **not stable**. Probe: 20 items with 3 key values came back with ties reordered (`[17,2,14,5,11,8,19,16,…]`). The AI has 37 `sort_custom` calls in AIDecisionMaker (e.g. unit order :7094/:7144, candidates :4621/:4901/:5803/:10660, fighters :21078, charge :18467) and more in AIPlayer (1) and PlanManager (1). Many comparators sort on float scores where ties are common (equal scores). **JS `Array.prototype.sort` is stable, so tie order will differ.** Port Godot's `SortArray` (introsort + insertion sort, `core/templates/sort_array.h`) bit-for-bit into `engine/src/util/godotSort.ts`, and use it for every ported `sort_custom`.
5. **Vector2 is float32.** Probe: `Vector2(0.1,0).x == 0.1` → false; `distance_to((0,0),(1,1))` = 1.41421353816986084 against float64 1.41421356237309515. There are 696 `Vector2` references and 16 `Geometry2D` calls in AIDecisionMaker, all computed in single precision, then compared with float64 thresholds. For bit parity, JS Vector2 helpers must `Math.fround` on construction and after every op. This also applies to the engine's geometry (Measurement, LoS). The same "float32 knife-edge" already bit Godot itself (`AI_B2B_GAP_PX` comment :31-38).
6. **Dictionary iteration order.** GDScript keeps insertion order for every key type. Probe: `{2:…,1:…,"10":…,"9":…}.keys()` → `[2, 1, "10", "9"]`. A plain JS object would reorder the integer-like keys to `1, 2, 9, 10`. The AI has 991 `for … in` loops (153 over unit dicts) and 155 first-match `break`s, plus caches keyed by int player (`_phase_plan`, `_player_profiles`, `_fight_order_plan`). **Use `Map` for any dict with int or numeric-string keys.** Keep snapshot unit order equal to Godot's insertion order (the canonical-JSON *hash* sorts keys, but iteration must not).
7. **Number semantics.** `round()` rounds half away from zero (probe: `round(-2.5) = -3`; JS `Math.round(-2.5) = -2`). `int()` truncates toward zero. `int/int` is integer division (`-7/2 = -3`). `%` takes the dividend's sign. `snapped(2.25,0.5) = 2.5`. AIDecisionMaker has 29 `round`/`snapped` sites. GDScript `int` vs `float` typing has no JS equivalent, so integer division sites must be found by type, not by syntax.
8. **Frame pacing and wall clock in the driver.** The `_process` delay timer (AIPlayer.gd:186-208), the 2 s watchdog (:44-45, :192-198), the speed presets (:63-87), `call_deferred` (:1327, :1655, :1797), `Engine.time_scale` (AIBenchmarkRunner.gd:446, PlanSimulator.gd:95), the 90 s stall detection on a wall clock (AIBenchmarkRunner.gd:519; GameWatcher), and the gate timers (AIPlayer.gd:3259, :3276). These are why seeded benchmark games drifted (plan §2.3.4). All of them are replaced by a synchronous loop.
9. **Environment inputs.** `user://ai_config.json` (:616) and `user://ai_plans/` auto-match (PlanManager) change behaviour per machine. `OS.has_feature("web")` changes the ring sizes (:24-25, :4138), which drop decision-record batches, and exams and plan adherence read those batches. Pin all of these in sim and exam runs.
10. **Leaking process state between games** (PlanSimulator reset list :290-399), and the AI statics listed in §3 that are not cleared. Running one engine state per game removes the whole category.
11. **Instrumentation only (no effect on decisions):** `Time.get_ticks_usec` perf buckets (AIPlayer.gd:1834-2414), `_prof_*` counters, the timestamps in exports and test cases.

## 5. Existing tests usable as oracles

| Oracle | Path | Size | Use |
|---|---|---|---|
| Tactical exams | `40k/tests/exams/*.json` (10), `exams/aspirational/` (2), `exams/slow/` (1); runner `40k/tests/run_exams.sh`; pre-flight `tools/ai_lab/check_exams.py` | 13 | Plan §3's "13 AI exams". Their `setup` and `assert` are **GDScript snippets** run through `GDScript.new()` (AIBenchmarkRunner.gd:220-237), so they do not port as-is. Path: add a Godot exporter that runs `setup` and dumps the post-setup snapshot plus the expected result, then hand-translate the assertions (about 2–4 each) into TS. They drive one whole phase through AIPlayer, so they test the driver too. |
| **Rollout / LLM-critic cases** | `40k/tests/rollout_cases/` (75 dirs: 744 `wh40k_ai_test_case` JSONs, 669 `.w40ksave`) | 744 | Each case is a saved position plus the AI's `signature` (action type, actor, choice). This is the best **per-decision** oracle for `suggest_action`/`decide`: load the save, run JS, compare signatures with `AISuggestionTestCases.same_choice` (:71). The signatures were recorded by older builds (e.g. `game_version 1.56.5`), so **regenerate the expected signatures from the frozen Godot** with a new exporter before use. |
| Reviewed K-card cases | `40k/tests/ai_cases/` (1 case) + `40k/tests/run_ai_test_cases.sh` | 1 | Same format. |
| AI unit tests | `40k/tests/unit/test_ai_*.gd` (63) + `40k/tests/test_ai_*.gd` (10) | 73 files, 23,173 lines | Behaviour pins (FIX_* tests such as `test_ai_fix_keeper_release.gd`, `test_ai_fix_secured_aware.gd`, `test_ai_fix_co_next_pick.gd`). Port them alongside each module. 127 test files reference `AIDecisionMaker` in total. |
| AI vs engine damage math | `40k/tests/test_ai_combat_math_property.gd` + `40k/tests/ai_combat_math_known_divergences.json`; `40k/tests/test_iss014_shared_ai_math.gd` | — | Property oracle: `_estimate_weapon_damage` / `_estimate_melee_damage` against `RulesEngine.resolve_*` at fixed seeds. Run it in JS against the JS engine. |
| Abilities | `40k/tests/unit/test_ai_ability_awareness.gd` | — | AIAbilityAnalyzer (pure). |
| Plans | `tests/unit/test_plan_validator.gd`, `test_plan_manager.gd`, `test_plan_roundtrip.gd`, `test_plan_coherency_editions.gd`, `test_ai_plan_deployment.gd`, `test_ai_plan_formations.gd`, `test_ai_plan_earmarks.gd`, `test_ai_plan_diminishing_returns.gd`, `40k/tests/test_plan_simulator.gd`, `40k/tests/spikes/pm10_author_plans.gd`, `pm11_plans_off_is_inert.gd`; fixtures `40k/tests/fixtures/ai_plans/` (4) | 14 files | Validator and consumption parity. |
| Rollout override | `40k/tests/unit/test_ai_rollout_override.gd` | — | Contract for `branch()`. |
| Cache and load policy | `40k/tests/test_iss032_ai_cache_policy.gd`, `40k/tests/test_save_load_ai.gd` | — | Defines the `resetOnLoad` semantics of `AiMemory`. |
| Multi-phase / battle plan | `tests/unit/test_ai_multi_phase_planning.gd`, `40k/tests/test_ai_battle_plan.gd`, `test_ai_movement_coordination.gd` | — | |
| Determinism | `tools/ai_lab/determinism_check.py` (outcome / trajectory / decision identity across same-seed runs) | — | Template for a JS test: same seed gives an identical action trace and decision records. |
| Statistical baselines | `40k/tests/bench_baselines/*.md` (28), `40k/tests/bench_profiles/*.json` (16), `tools/ai_lab/run_paired.py`, `gate_candidate.py`, `vs_baseline.py` | — | Win/VP distributions for plan §3 statistical parity. Godot cost: 48 s (Custodes) to 487 s (Ork) per game (exams README). |
| Windowed UI scenarios touching the AI | `40k/tests/scenarios/sp/*.json` (90 of 906 reference AIPlayer / suggestion / AIDecisionMaker) | 90 | Phase 5 / Playwright only. |

## 6. Risks

1. **Bit-parity is harder than the plan assumes.** Besides PCG32, the AI depends on float32 Vector2 math, Godot's unstable introsort tie order, insertion-ordered dicts with int keys, and round-half-away. Replay-bundle hash parity of AI-vs-AI games needs all four reproduced exactly. Mitigation: a `godotCompat` module (fround Vector2, port of `SortArray`, a `Map`-only rule for numeric keys, `gdRound`/`gdIntDiv`) built in Phase 1 with its own Godot goldens (an extension of `export_rng_goldens.gd`). Fallback: per-decision signature parity (the rollout cases) plus statistical parity, as plan §3 already allows.
2. **"Pure over a snapshot" is overstated.** There are about 80 late-bound autoload helper calls: `_mission_manager()` ×15, `_terrain_manager()` ×12, `_measurement()` ×12, `_rules_engine()` ×11, `_stratagem_manager()` ×8, `_game_state()` ×8, `_secondary_mission_manager()` ×6, `_faction_ability_manager()` ×4, `_unit_ability_manager()` ×2, PhaseManager ×3. There are also 46 `GameConstants.` reads, 22 `EffectPrimitives` calls and 3 live phase-instance reads. The AI port is gated on the engine exposing these as **query APIs** over `state`, so AI work cannot start before Phases 2–3 provide them. Codex reach-ins (37 `load()`s) need Phase 3.
3. **Load-time behaviour differs from continuous play** (§3). Replay bundles exported from continuous Godot games need the JS AI to carry its memory across actions. Branches the simulator starts from a loaded mid-game state need `resetOnLoad`. Mixing these up looks like an AI regression. Some caches survive a Godot load (the archetype). I found this by reading the code and have not run it. Decide whether to fix it in Godot before the freeze or reproduce it.
4. **The AIPlayer UI-side RNG draw** (:3106) makes Godot's own seeded runs depend on whether a board scene exists. Fix it in Godot before exporting the oracle bundles. This is a one-line change in `40k/` and needs a separate task, since this inventory is read-only.
5. **The driver holds rules.** Who acts in the fight phase (:397-530), the SOAK-2 decline fallback (:2275-2300), the phase cap of 200, the skip lists and the pending-advance two-step all shape trajectories. They must port exactly for parity, even though plan §4 describes the driver as "rewrite as a synchronous loop".
6. **Size and coupling.** 29k lines in one file. `_decide_movement` is 954 lines and `_assign_units_to_objectives` about 2.6k. Port order: params/records/memory/rng → abilities + damage math (property oracle) → deployment/formations → command/scoring → shooting → charge → fight → movement and assignment (the largest and most tuned) → reactive windows → suggest.
7. **The exams are not data.** Their GDScript snippets need a translation step, so treat "13 exams" as 13 manual ports plus an exporter.
8. **The oracle cases are stale.** Rollout-case signatures come from older builds. Regenerate them at the freeze (start of Phase 4), or they test a historical AI.
9. **Performance target.** Benchmarks show that 48–487 s per game is mostly frame pacing and time_scale, not compute. Instrument the JS port with the same buckets (`_perf_usec` keys) so the "≥ 1 game/s/core" goal is measured like-for-like.
10. **Logging volume.** There are 454 `print`s. CLAUDE.md forbids removing debug logs, and they also slow the sim hot loop. Route them through an injected logger that has levels and a no-op sink for bulk sims.

## 7. Module dependency list

```
ai/context            -> engine/state, engine/geometry, engine/terrain, engine/rules(query), engine/missions, engine/stratagems, engine/abilities, data
ai/rng                -> engine/rng
ai/memory             -> (types only)
ai/params             -> data(ai_config, ai_profiles), ai/memory
ai/records            -> ai/params, ai/memory
ai/eval/abilities     -> engine/abilities(EffectPrimitives), data
ai/eval/damage        -> ai/eval/abilities, engine/rules(query), engine/godotCompat
ai/eval/objectives    -> engine/missions, engine/geometry, engine/godotCompat
ai/eval/threat        -> engine/geometry, engine/terrain, ai/eval/damage
ai/eval/assignment    -> ai/eval/objectives, ai/eval/threat, ai/params, ai/memory
ai/eval/stratagems    -> engine/stratagems, engine/codex/*, ai/eval/damage
ai/plans/validate     -> data(zones, layouts, armies), engine/geometry
ai/plans/match        -> ai/plans/validate, data
ai/plans/consume      -> ai/plans/match, engine/geometry, ai/memory
ai/move/*             -> engine/geometry, engine/terrain, engine/rules(query), ai/eval/threat
ai/phases/*           -> ai/eval/*, ai/move/*, ai/plans/consume, ai/params, ai/records, ai/memory, ai/rng, engine/codex/*, engine/phases(phase_state queries)
ai/reactive/*         -> ai/eval/*, engine/stratagems, engine/phases(phase_state)
ai/decide             -> ai/phases/*, ai/memory, ai/records
ai/suggest            -> ai/decide, ai/memory, ai/rng, engine/rng(godot-hash), engine/state(canonical)
ai/driver             -> ai/decide, ai/reactive/*, engine/core(available/validate/apply), engine/phases(pending windows), ai/memory
ai/testcases          -> ai/suggest, engine/serializer
ai/glossary           -> (none)
sim/playOut           -> ai/driver, engine/core, engine/rng
sim/branch            -> sim/playOut, ai/memory(rollout overrides)
sim/record            -> ai/records
sim/benchmark         -> sim/playOut, sim/record, engine/serializer, data(fixtures, profiles, plans)
sim/exams             -> sim/playOut, engine/serializer
sim/planCompare       -> sim/playOut, ai/plans/match, sim/stats
apps/game/ai-ui       -> ai/suggest, ai/glossary, ai/records, ui-kit
apps/game/plan-editor -> ai/plans/validate, engine/state
```
