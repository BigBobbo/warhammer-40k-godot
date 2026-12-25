# Port inventory: core state + action pipeline

Status: read-only survey, 2026-12-21. Plan: `.llm/web-migration-plan.md` (§2.3 engine rules, §3 oracles, §4 phases).
All paths are relative to `40k/` unless they start with `web/`. Line counts from `wc -l`.
"Traced" means I followed the code path by reading it; nothing in this file was executed unless it says "ran".

## 1. Summary

| File | Lines | What it does |
|---|---|---|
| `autoloads/GameState.gd` | 2087 | Owns `state` (the one Dictionary). Default state, ~90 read helpers (units, deployment, formations, reserves, scouts, half-strength), CP cap, phase_log/history, snapshot/restore (splices 7 manager dumps in/out), terrain type restore, unit-visual colours, and the **live diff applier** (`apply_state_changes`) |
| `autoloads/GameManager.gd` | 1441 | Action router used by the **network path** (`apply_action` → `process_action` → mostly delegates to the current phase). Own handlers for DEPLOY_UNIT, END_* phase actions, END_SCORING turn hand-over, DEBUG_MOVE. Second diff applier (`apply_diff`), reverse diffs + undo, per-turn flag reset diffs |
| `autoloads/PhaseManager.gd` | 642 | Phase state machine: creates/destroys phase Node instances, `transition_to_phase` (codex hooks, Custodes revival, phase-scoped flag clear), next-phase table, game end, End-of-Turn hook registry (coherency removal, 11e actions) |
| `autoloads/TurnManager.gd` | 332 | Turn order: deployment alternation (+TITANIC skip), defender-first, roll-off seat, first-turn player; signal-driven |
| `scripts/rules/StateSchema.gd` | 76 | Required-shape validator + canonical diff-path builders |
| `scripts/rules/GameConstants.gd` | 95 | `static var edition` + edition-dependent distances |
| `autoloads/StateSerializer.gd` | 1079 | `.w40ksave` JSON: version chain 1.0.0→1.3.0 migrations, Vector2/PackedVector2Array `_type` encoding, int normalisation, structure + unit-integrity validation with auto-repair, gzip+base64 for saves ≥ 50 KB |
| `autoloads/SaveLoadManager.gd` | 1723 | File/slot/autosave/backup/export/import + cloud (web) save orchestration; metadata + preview cards; MP load sync |
| `autoloads/ActionLogger.gd` | 432 | Session action ring (1000/500 web), audit file, `export_replay_bundle`, `state_hash`, `replay_hash` |
| `autoloads/ReplayManager.gd` | 1142 | Replay recording (events with diffs + phase-boundary snapshots), files, timed playback, `build_recorded_state_at` |
| `scripts/rules/ReplayVerifier.gd` | 49 | Re-executes an ActionLogger bundle through live phases and compares `replay_hash` |
| `autoloads/BoardState.gd` | 62 | Now a visual facade: px deployment-zone polygons, default facing; `active_player` forwarder |
| `autoloads/GameEventLog.gd` | 816 | Action → human-readable log line formatter + entry ring (800/3000 web) |
| **Total** | **9976** | |

Adjacent, owned by other inventories but on this pipeline's critical path: `phases/BasePhase.gd:183-310` (`execute_action`: validate → process → `PhaseManager.apply_state_changes` → `action_taken` → completion check) and its window/event members (`BasePhase.gd:35-60`); `scripts/rules/ActionsManager.gd` (280, static action registry); `NetworkManager.gd:3353-3393` (`compute_state_hash`, the canonical hash — already ported in `web/packages/engine/src/state/hash.ts`); `RulesEngine.gd:595-640` (`rng_for_action` / `make_rng`). UI-only: `scripts/ReplayUI.gd` (442), `scripts/AITurnReplayPanel.gd` (375).

**How the pipeline really runs (traced).**
- Single-player / hotseat / AI: controller or AIPlayer → `phase.execute_action(action)` (BasePhase) → `process_action` returns `{success, changes}` → `PhaseManager.apply_state_changes` → `GameState.apply_state_changes` (`GameState.gd:1961`). Then `action_taken` → `PhaseManager._on_phase_action_taken` (`PhaseManager.gd:501`) appends to `phase_log` and re-emits `phase_action_taken`, which TurnManager (deployment alternation), ActionLogger, ReplayManager, GameEventLog and SaveLoadManager all hear synchronously. If `_should_complete_phase()` → `phase_completed` → `PhaseManager._on_phase_completed` (`:407`) → history commit → `advance_to_next_phase` → `transition_to_phase` → next phase `enter_phase` (its start-of-phase side effects, e.g. CP, secondary draws) — **all inside the one `execute_action` call**.
- Multiplayer: NetworkManager → `GameManager.apply_action` (`GameManager.gd:22`) → `process_action` (`:87`) → for most types `_delegate_to_current_phase` (`:968`) = the same `execute_action` above (diffs already applied), then `apply_result` (`:464`) applies the same diffs **again** through `GameManager.apply_diff` (`:533`).
- `GameManager.apply_action` is called only from `NetworkManager.gd:814,1199,1242,1294,1400` (traced by grep). GameManager is therefore not on the single-player path at all, except END_* fallbacks that phases call.

## 2. Per-file tables

Purity classes: pure | reads-state | autoload-coupled | scene-tree/Node | signals | timers/frames | file/network IO.
Port targets are proposed module paths. `engine/src/state/{canonical,hash}.ts` and `engine/src/rng/*` already exist (do not edit them; other workers own them).

### 2.1 `autoloads/GameState.gd` (2087)

| Area (function) | Lines | Purity | Dependencies | Port target | Phase | Effort | Notes |
|---|---|---|---|---|---|---|---|
| `Phase` / `UnitStatus` enums, `MAX_BATTLE_ROUNDS` | 16-20 | pure | — | `engine/src/core/constants.ts` | 1 | S | Ints are what saves and hashes hold. Use `as const` objects (no TS `enum`), keep ints in state |
| `initialize_default_state`, default armies, placeholders | 39-211 | autoload-coupled, file IO | DeploymentZoneData, ArmyListManager, TerrainManager, `Time` | `engine/src/core/new-game.ts` (takes armies/zones/terrain as inputs) | 1 | M | `created_at` wall clock (`:52`); placeholder armies are test scaffolding |
| `generate_game_id` | 213-221 | nondeterministic | global `randi()` | `engine/src/core/new-game.ts` (id injected) | 1 | S | Consumes the **global** RNG that `rng_for_action` also falls back to |
| Basic accessors (phase, player, units, faction, edition) | 223-291 | reads-state | GameConstants | `engine/src/core/queries.ts` | 1 | S | `set_edition` writes a global static |
| Deployment queries, zone px conversion, ingress ban | 292-388 | reads-state | DeploymentZoneData | `engine/src/core/queries.ts`, `engine/src/geometry/zones.ts` | 1 | S | `get_deployment_zone_poly_px` ×40 is the single in→px point (`:365-376`) |
| Formations / leader / transport / bodyguard queries | 389-533 | reads-state, autoload-coupled | CharacterAttachmentManager (runtime lookup `:394`) | `engine/src/rules/formations.ts` | 2 | M | |
| Abilities, deep strike, infiltrators, fortification, aircraft, return-aircraft | 534-668 | reads-state, codex-coupled | OrkAbilities11e, SMAbilitiesC via `load()` (`:556-559`) | `engine/src/rules/reserves.ts` + codex hook registry | 2 (codex parts 3) | M | `return_aircraft_to_reserves` (`:637`) applies diffs itself; only caller is TurnManager MORALE branch (`TurnManager.gd:81`) which looks unreachable (see risks) |
| Scout distance (regex), scout/redeploy eligibility | 669-994 | reads-state, codex-coupled | SMDetachmentsA/B, SMAbilitiesC, OrkEnh, FactionAbilityManager (`:979`) | `engine/src/rules/scout.ts`, `redeploy.ts` | 2/3 | M | Regex `(?i)\bscouts?\s*(\d+)` — JS regex equivalent is straightforward |
| Zones/points/model positions/Omni-scrambler | 995-1121 | reads-state | — | `engine/src/core/queries.ts` | 2 | S | |
| `split_unit_at_deployment` (Combat Squads / Taktikal Know-wotz) | 1122-1214 | **direct state write** | — | `engine/src/phases/deployment/split.ts` returning diffs | 2 | S | Writes `state["units"][sibling_id]` and mutates `source` in place (`:1158-1205`) — bypasses the diff pipeline |
| `get_combined_models` | 1215-1230 | reads-state | — | `engine/src/core/queries.ts` | 1 | S | |
| Setters (`set_phase`, `set_active_player`, `advance_turn`, battle round) | 1232-1248 | **direct state write** | — | removed: become diffs | 1 | S | 10 callers of `set_active_player`, 11 of `set_phase` (grep) |
| First-turn player, display name, last turn of round, game complete | 1249-1276 | reads-state | — | `engine/src/core/turn-order.ts` | 1 | S | |
| Bonus-CP cap | 1279-1300 | **direct state write** | — | `engine/src/rules/cp.ts` (diffs) | 2 | S | `record_bonus_cp_gained` writes directly (`:1289-1294`); callers SecondaryMissionManager:634, FactionAbilityManager:2351 |
| Half-strength (single/combined) | 1308-1430 | reads-state | — | `engine/src/rules/strength.ts` | 2 | S | |
| `phase_log` / `history` (+strip keys, cap) | 1435-1469 | reads-state, platform-dependent | `OS.has_feature("web")` | `engine/src/core/history.ts` | 1 | S | Cap 40 on web, 200 desktop (`:1440`) |
| `create_snapshot` / `_create_gameplay_snapshot` | 1471-1597 | autoload-coupled | TerrainManager, SecondaryMissionManager, FactionAbilityManager, StratagemManager, MissionManager, UnitAbilityManager, AIPlayer, MeasuringTapeManager | `engine/src/core/snapshot.ts` (manager sections become real state) | 1 | M | Called 122 times (grep); AI uses the light version per decision |
| Deep copy helpers | 1598-1620 | pure | — | `structuredClone` | 1 | S | |
| `_restore_terrain_types` | 1621-1666 | pure | — | `engine/src/serializer/types.ts` | 1 | S | Dict→Vector2 for net JSON |
| `command_start_key` / marker | 1668-1672 | pure | — | `engine/src/phases/command/` | 2 | S | Already serialisable (meta key) |
| `load_from_snapshot` (strip, legacy backfills, manager restores, terrain reload) | 1674-1824 | autoload-coupled, file IO | same 8 managers + TerrainManager layout files | `engine/src/core/snapshot.ts` + `data/terrain` | 1 | M | Formations backfill duplicates serializer migration 1.0→1.1 (`:1704-1728` vs `StateSerializer.gd:204-221`) |
| `validate_state` | 1826-1848 | pure | — | `engine/src/core/schema.ts` | 1 | S | Weaker twin of StateSchema |
| Unit visuals (colour/label, auto-assign palette) | 1850-1958 | **direct state write**, UI data | FactionPalettes, `Color` | `ui-kit/src/board/unit-colors.ts`; `state.unit_visuals` stays as data | 5 | S | UI data living inside game state |
| **Diff applier** `apply_state_changes` (set/add/remove) | 1961-2087 | pure over `state` | — | `engine/src/core/diff.ts` | 1 | S | The semantics to copy (see risks R1). `set` auto-creates missing dict parents; `add`/`remove` silently no-op on missing paths; dict keys win over int-like segments |

### 2.2 `autoloads/GameManager.gd` (1441)

| Area | Lines | Purity | Dependencies | Port target | Phase | Effort | Notes |
|---|---|---|---|---|---|---|---|
| `apply_action` (process, reverse diffs, active-player patch-up, history caps) | 22-85 | autoload-coupled | GameState, process_action | `engine/src/core/pipeline.ts` `applyAction()` | 1 | M | Adds a `meta.active_player` diff when TurnManager switched the player by side effect (`:47-64`) |
| `process_action` dispatch table | 87-254 | autoload-coupled | PhaseManager | `engine/src/core/pipeline.ts` (registry: action type → phase handler) | 1 | S | ~80 action types; default delegates to phase |
| `_get_pos_xy`, `_find_non_overlapping_adjacent_position` | 256-291 | pure | Vector2 | `engine/src/geometry/placement.ts` | 2 | S | Spiral search with `cos/sin` (float parity) |
| `process_deploy_unit` (+P1-66 attached-character auto-deploy) | 293-450 | reads-state | Measurement.base_radius_px | `engine/src/phases/deployment/deploy.ts` | 2 | M | Positions written in **px** (`:315-325`) |
| END_DEPLOYMENT / END_SCOUT_MOVES | 452-463 | signals | PhaseManager | `engine/src/core/phase-machine.ts` | 1 | S | |
| `apply_result` | 464-531 | signals | TurnManager, PhaseManager | `engine/src/core/pipeline.ts` | 1 | S | Emits `state_changed` only if GameState has that signal — it declares none (`GameState.gd` has 0 `signal` lines), so it never fires |
| `apply_diff`, `set_value_at_path`, `remove_value_at_path` | 533-636 | pure over state | GameState | **do not port** (fold into `core/diff.ts`) | 1 | S | Second applier, different semantics (R1) |
| Thin delegates (movement/shoot/charge/fight) | 638-787 | — | phase | pipeline registry | 1 | S | |
| `process_end_movement` (+remain-stationary diffs, MP broadcast) | 666-703 | signals, network | NetworkManager | `engine/src/phases/movement/end.ts` | 2 | S | Applies diffs itself before returning (`:686-694`) |
| END_SHOOTING / END_CHARGE / END_FIGHT / END_COMMAND | 724-822 | signals | PhaseManager | `core/phase-machine.ts` | 1 | S | |
| `process_end_scoring` (turn hand-over) | 827-909 | autoload-coupled | MissionManager, SecondaryMissionManager, PhaseManager hooks | `engine/src/core/turn-end.ts` | 2 | M | Runs turn-ending hooks + mission scoring **as side effects** (mutate state outside the returned diffs), then copies VP into diffs (`:862-870`) |
| END_MORALE, DEBUG_MOVE | 911-966 | reads-state | — | pipeline (DEBUG_MOVE → dev tools only) | 1 | S | |
| `_delegate_to_current_phase`, `_stale_end_phase_result`, `_end_phase_via_phase` | 968-1076 | signals, network | NetworkManager, PhaseManager | `core/pipeline.ts` | 1 | M | Holds-phase logic for stratagem windows / end-of-phase prompts (`:1036-1068`) |
| `_trigger_phase_completion` | 1078-1093 | signals | phase instance | result field `phase_completed: true` | 1 | S | |
| `_get_next_phase` | 1095-1134 | pure | — | **merge** with PhaseManager's | 1 | S | Disagrees with `PhaseManager._get_next_phase` on MORALE (→DEPLOYMENT here, →COMMAND there) |
| Test deploy helpers | 1136-1183 | — | — | test helpers only | 7 | S | |
| Undo (`undo_history`, `_create_reverse_diffs`, `_get_value_at_path`) | 1185-1292 | reads-state | GameState | `engine/src/core/diff.ts` (`reverse()`) + `core/undo.ts` | 1 | S | See R2 |
| `complete_deployment`, `_has_undeployed_units` | 1294-1320 | — | — | test helper / queries | 1 | S | |
| Flag reset diffs (start-of-turn, ended-turn, disembark markers) | 1322-1441 | reads-state | — | `engine/src/core/turn-end.ts` | 1 | S | Lists of flag names are rules data; also pinned by `tests/test_t005b_flag_reset_sync_pin.gd` |

### 2.3 `autoloads/PhaseManager.gd` (642)

| Area | Lines | Purity | Dependencies | Port target | Phase | Effort | Notes |
|---|---|---|---|---|---|---|---|
| Signals (phase/turn/round) | 16-27 | signals | — | result `events[]` (plan rule 2.3.6) | 1 | S | `turn_started`, `battle_round_started` etc. |
| Turn-ending hook registry (`register/unregister/run`) | 37-57 | signals (Callables) | — | `engine/src/core/hooks.ts` (static, ordered registry; non-mission before mission, then registration order) | 1 | S | Registry is process state, not game state |
| `_ready`, `reset`, `register_phase_classes` | 59-97 | scene-tree/Node | phase scripts | `core/phase-machine.ts` table | 1 | S | |
| `transition_to_phase` | 99-238 | scene-tree/Node, signals, network, codex-coupled | NetworkManager, CustodesEnhancements, OrkAbilities11e, CustodesAbilities, SWAbilities11e, SMDetachmentsA, SMAbilitiesA/B/C | `core/phase-machine.ts` `transition()` returning diffs + events | 1 (codex hooks 3) | M | Mutates state outside any action: revival (`:141-152`), phase-scoped flags (`:156`), 7 codex `on_phase_transition` hooks (`:160-170`), `GameState.set_phase` (`:173`); then `Node.new()` + `enter_phase` |
| `get_current_phase_instance` | 243-258 | — | — | — | 1 | S | Debug prints only |
| `advance_to_next_phase` (incl. MP broadcast diffs) | 260-332 | network, direct write | NetworkManager | `core/phase-machine.ts` | 1 (MP 6) | S | `else` branch (turn advance → DEPLOYMENT, `:312-332`) is reachable only if next==current |
| `_get_next_phase` | 334-402 | pure | — | `core/phase-machine.ts` | 1 | S | Canonical table |
| `is_plan_editor_session` | 404-405 | reads-state | — | `core/queries.ts` | 4 | S | |
| `_on_phase_completed` (MP client hold, plan-editor hold, game end, Custodes phase-end window, history commit) | 407-457 | signals, codex-coupled | NetworkManager, DebugLogger | `core/phase-machine.ts` | 1 (window 3) | M | |
| `_handle_game_end`, `_determine_vp_winner` | 459-499 | autoload-coupled | MissionManager | `engine/src/missions/game-end.ts` | 2 | S | `game_ended` member is the guard; `meta.game_ended` is the persisted copy |
| `_on_phase_action_taken` | 501-509 | signals | GameState | pipeline step | 1 | S | Logs action to `phase_log` |
| Snapshot/apply forwarders | 511-521 | — | GameState | — | 1 | S | 134 callers of `apply_state_changes` (grep) |
| Phase-scoped unit flags clear | 523-535 | reads-state | — | `core/phase-machine.ts` | 1 | S | |
| `validate_phase_action`, `get_available_actions` | 537-551 | — | phase | `core/pipeline.ts` | 1 | S | |
| `_complete_actions_11e` (End-of-Turn hook) | 554-573 | autoload-coupled | ActionsManager, MissionManager | `engine/src/rules/actions.ts` | 2 | S | |
| `_enforce_coherency_11e`, `_most_isolated_offender_11e` (End-of-Turn hook) | 576-642 | reads-state, float | AttackSequence, Measurement, StateSchema | `engine/src/rules/coherency.ts` | 2 | M | Iterates `units` dict in insertion order; float distance sums decide which model dies (ties: first wins) |

### 2.4 `autoloads/TurnManager.gd` (332)

| Area | Lines | Purity | Dependencies | Port target | Phase | Effort | Notes |
|---|---|---|---|---|---|---|---|
| `_titanic_skip_turns` member | 20 | **hidden state** | — | `state.phase_state.deployment.titanic_skips` | 1 | S | Not saved — lost on mid-deployment load |
| `_on_phase_completed` (deploy complete, first-turn apply, scoring, MORALE) | 30-87 | signals | PhaseManager | `core/turn-order.ts` called by phase-machine | 1 | S | MORALE branch calls `return_aircraft_to_reserves` + `advance_turn` |
| `_on_phase_changed` (seat for roll-offs, formations P1, deployment start) | 89-102 | signals | AIPlayer seat lookup | `core/turn-order.ts` | 1 | S | Roll-off seat depends on which seat is AI (`:208-226`) — config must be in state (`meta.game_config`) |
| `_on_phase_action_taken` → `check_deployment_alternation` | 104-177 | signals, **direct write** | GameState | `engine/src/phases/deployment/alternation.ts` (returns `meta.active_player` diff) | 1 | S | Today it writes `active_player` directly; GameManager patches a diff in afterwards for MP |
| TITANIC skip | 179-197 | hidden state | — | same | 2 | S | |
| `_set_active_player`, roll-off / first-turn / deployment start | 199-251 | **direct write**, network | NetworkManager, AIPlayer | `core/turn-order.ts` | 1 | S | |
| Compat + status/debug | 253-332 | — | PhaseManager | drop / dev tools | 1 | S | |

### 2.5 `scripts/rules/StateSchema.gd` (76) and `scripts/rules/GameConstants.gd` (95)

| Area | Lines | Purity | Dependencies | Port target | Phase | Effort | Notes |
|---|---|---|---|---|---|---|---|
| `StateSchema.TOP_LEVEL`, `META_FIELDS`, `validate` | SS 13-58 | pure | — | `engine/src/core/schema.ts` (TS types + runtime validator) | 1 | S | int-or-float accepted for meta ints |
| `path_*` builders | SS 61-76 | pure | — | `engine/src/core/paths.ts` | 1 | S | |
| `GameConstants.edition` | GC 25 | **global static var** | SettingsService sets it | `ctx.edition` (or `state.meta.edition`) | 1 | S | Read in ~every rules file; tests flip it to 10 |
| Distance accessors | GC 30-95 | pure (edition) | — | `engine/src/core/constants.ts` | 1 | S | 10e branches can be dropped (game is 11e-only) unless 10e goldens are kept |

### 2.6 `autoloads/StateSerializer.gd` (1079)

| Area | Lines | Purity | Dependencies | Port target | Phase | Effort | Notes |
|---|---|---|---|---|---|---|---|
| Version consts, migration registry + chain runner, semver compare | 11-163 | pure | — | `engine/src/serializer/migrations.ts` | 1 | S | CURRENT 1.3.0, MIN 1.0.0 |
| Migrations 1.0→1.1, 1.1→1.2, 1.2→1.3 | 165-272 | pure (1.2→1.3 reads `ArmyListManager.ABILITY_NAME_CANON`) | ArmyListManager | same + `data/ability-canon.ts` | 1 | S | |
| `serialize_game_state` / `deserialize_game_state` | 274-371 | pure + signals | GameState.create_snapshot default | `engine/src/serializer/index.ts` | 1 | M | Pretty print tab-indented; `JSON.stringify` sorts keys |
| Partial / unit / board serializers | 373-406 | pure | — | same | 1 | S | Probably unused by gameplay |
| File + quicksave + list | 408-462 | file IO | `FileAccess`, `user://` | `apps/game/src/save/` (IndexedDB / download) | 5 | S | Writes `.json` quicksaves, separate from SaveLoadManager's `.w40ksave` |
| `_prepare_for/_from_serialization` | 463-509 | pure, wall clock | `Time` | `serializer/index.ts` | 1 | S | `_serialization.timestamp` |
| `_normalize_int_fields` | 510-526 | pure | — | `serializer/index.ts` | 1 | S | Only `units.*.status/owner` + 10 meta fields |
| enum no-ops | 528-557 | pure | — | drop | 1 | S | |
| `_convert/_restore_complex_types` (Vector2, Vector3, PackedVector2Array `_type`) | 559-612 | pure | — | `engine/src/serializer/types.ts` | 1 | S | Plan §4 Phase 1.3 |
| `_validate_serialized_data` | 614-663 | pure | — | `serializer/validate.ts` | 1 | S | |
| `_validate_unit_data` (SAVE-18 checks + auto-repairs) | 665-~1000 | pure (mutates input) | GameStateData enum | `serializer/validate.ts` | 1 | M | Repairs change loaded state (ids, wounds, alive, base_mm, cross-refs, attached chars ride with bodyguard `:920-962`) — TS must repair identically for hash parity on loaded fixtures |
| gzip + base64 + detect | 1002-1021 | pure | `PackedByteArray.compress(GZIP)`, `Marshalls` | `serializer/compress.ts` (`CompressionStream` / `zlib`) | 1 | S | Base64 detection regex `^[A-Za-z0-9+/]+=*$` and len%4 |
| Settings / size / compare / print | 1023-1079 | pure | — | dev tools | 7 | S | |

### 2.7 `autoloads/SaveLoadManager.gd` (1723)

| Area | Lines | Purity | Dependencies | Port target | Phase | Effort | Notes |
|---|---|---|---|---|---|---|---|
| `_ready`, dirs, legacy migration, cloud signal wiring | 88-163 | file IO, signals | CloudStorage, `DirAccess` | `apps/game/src/save/store.ts` | 5 | S | |
| Autosave timer + phase/round/AI-turn triggers, dedupe | 165-418 | timers/frames, signals | `Timer`, PhaseManager, AIPlayer | `apps/game/src/save/autosave.ts` (engine events drive it) | 5 | M | Defers while AI is thinking (`:190-203`) |
| Public save/load/slot/quick API | 419-538 | file IO | — | `apps/game/src/save/` | 5 | S | |
| `_save_game_to_path` / `_load_game_from_path` | 539-712 | file IO, signals, network | StateSerializer, GameState, StateSchema, NetworkManager | `apps/game/src/save/` over `engine/serializer` | 5 | M | Load = deserialize → `StateSchema.validate` (warn) → `GameState.load_from_snapshot`; phase re-entry happens later in `Main.gd:6492` (`load_completed`) — not here |
| Cloud save/load/list/merge/delete | 714-934 | network IO | CloudStorage, server API | `apps/game/src/save/cloud.ts` (existing server API) | 5 | M | |
| Autosave rotation, listing, delete, exists (sync + async) | 935-1181 | file IO | — | `apps/game/src/save/` | 5 | S | |
| Metadata + preview cards | 1182-1424 | reads-state | ArmyDetachments11e | `engine/src/serializer/metadata.ts` (pure) + UI | 5 | S | "turn" = battle round (`:1196-1205`) |
| Backups, filename sanitise, sort | 1425-1481 | file IO | — | `apps/game/src/save/` | 5 | S | |
| Export/import `.w40kexport` | 1508-1706 | file IO | — | `apps/game/src/save/export.ts` | 5 | S | |

### 2.8 `autoloads/ActionLogger.gd` (432)

| Area | Lines | Purity | Dependencies | Port target | Phase | Effort | Notes |
|---|---|---|---|---|---|---|---|
| Session init, id from datetime | 41-67 | wall clock, file IO | `Time`, `DirAccess` | `engine/src/log/action-log.ts` (id injected) | 1 | S | |
| `log_action` (+lazy `initial_snapshot`), batch | 69-110 | reads-state, signals | GameState | same | 1 | S | Ring of 1000 / 500 on web (`:15`) — bundle loses the head of long games |
| `_enrich_action` (`_log_metadata`, `game_context`) | 112-140 | wall clock | GameState | same | 1 | S | `logged_at` timestamp |
| Audit file append (10 MB cap; off on web) | 142-184 | file IO | `FileAccess` | `tools/` (Node) only | 7 | S | |
| Save/load session, queries, stats, replay data, integrity | 186-388 | file IO / pure | — | `engine/src/log/action-log.ts` + `tools/` | 1/7 | S | |
| Phase-change pseudo actions | 327-335 | signals | PhaseManager | engine event | 1 | S | `PHASE_CHANGE` entries are skipped by ReplayVerifier |
| `export_replay_bundle`, `state_hash`, `replay_hash`, `reset_session_baseline` | 389-432 | pure | — | `engine/src/log/bundle.ts`; hash via existing `state/hash.ts` | 0-1 | S | `replay_hash` is a narrower view than NetworkManager's `compute_state_hash` (units, players, factions, 6 meta keys) |

### 2.9 `autoloads/ReplayManager.gd` (1142) and `scripts/rules/ReplayVerifier.gd` (49)

| Area | Lines | Purity | Dependencies | Port target | Phase | Effort | Notes |
|---|---|---|---|---|---|---|---|
| Consts/caps, `_ready`, timer, dir, signal wiring | 31-155 | timers, signals, file IO | GameManager, PhaseManager | `engine/src/replay/recorder.ts` (pure) + app | 1/5 | S | Snapshot cap 8 web / 24 desktop (`:97`), files 5/10 (`:106`) |
| `start/stop_recording`, auto-record (AI vs AI) | 157-265 | signals, wall clock | GameState | `replay/recorder.ts` | 1 | S | Records SP via `_replay_diffs` on the action (`:287-306`), MP via `result_applied` (`:267-285`) |
| `_record_action_event`, notes, phase-change snapshot | 308-431 | reads-state | GameEventLog | `replay/recorder.ts` | 1 | S | |
| Incremental save, file path, descriptions, unit names | 433-563 | file IO / pure | — | app + `replay/describe.ts` | 5 | S | |
| Replay files: save, prune, list, metadata, delete, load, validate | 564-748 | file IO, `randi()` id | — | `apps/game/src/replays/` | 5 | S | `replay_id` from global `randi()` (`:621-626`) |
| Playback controls, seek, speed | 749-912 | timers/frames, signals | `Timer`, GameManager | `apps/game/src/replays/player.ts` | 5 | M | `_restore_to_position` uses `GameManager.apply_diff` (`:866`) — see R1 |
| Queries, history markers | 913-1055 | pure | — | `replay/recorder.ts` | 5 | S | |
| `build_recorded_state_at` | 1056-1112 | pure (swaps `GameState.state`) | GameState.apply_state_changes | `replay/recorder.ts` | 1 | S | Correct applier (`:1104`) |
| `ReplayVerifier.replay` | RV 14-49 | autoload-coupled, destructive | GameState, PhaseManager, ActionLogger | `tools/parity/replayer.ts` + `engine/src/replay/verify.ts` | 0-1 | S | Calls `phase.execute_action` directly, skips `PHASE_CHANGE`; compares only the final `replay_hash` |

### 2.10 `autoloads/BoardState.gd` (62) and `autoloads/GameEventLog.gd` (816)

| Area | Lines | Purity | Dependencies | Port target | Phase | Effort | Notes |
|---|---|---|---|---|---|---|---|
| BoardState zones px, default facing, centroid | BS 13-62 | pure (+forwarder) | DeploymentZoneData | `ui-kit/src/board/zones.ts` | 5 | S | `active_player` setter writes GameState directly (`:17-21`) |
| GameEventLog wiring, ring | GEL 9-95 | signals | PhaseManager | `engine/src/log/events.ts` (feed) + `ui-kit` | 5 | S | |
| `_format_action` + helpers | GEL 97-470 | reads-state | GameState, ReservesData | `engine/src/log/format.ts` (pure: action+state→text) | 5 | M | Wording is player-facing; keep for replays |
| AI/player/ability/combat entries, notes | GEL 472-757 | signals | — | `ui-kit/src/game-log/` | 5 | S | |
| `movement_plan_integrity` | GEL 758-814 | reads-state | — | test helper | 7 | S | |

## 3. Hidden state that must become serialisable

Godot keeps these outside `GameState.state`, or copies them in only at snapshot time. In the TS engine each one must live in `state` (or in `state.phase_state`, plan rule 2.3.1), or be declared process-only.

| Where | Field | Today | Needed |
|---|---|---|---|
| `TurnManager.gd:20` | `_titanic_skip_turns` | member, not saved | `state.phase_state.deployment.titanic_skips` |
| `PhaseManager.gd:29` | `current_phase_instance` and everything on it | Node; phase-local members (BasePhase window queue `_window_*` `BasePhase.gd:35-46`, event tracking `_ev_*` `:52-60`, `_t09_acted_units` `:328`, `_cus11e_phase_end_done` `:609`, plus each phase's own fields) | `state.phase_state` (phases inventory) |
| `PhaseManager.gd:31` | `game_ended` | member (blocks completion); `meta.game_ended` is a copy | read `meta.game_ended` only |
| `PhaseManager.gd:39` | `_last_round_started` | member; gates `battle_round_started` event | derive from state, or keep `meta.last_round_started` |
| `PhaseManager.gd:37-38` | `_turn_ending_hooks`, `_hook_seq` | Callables | static registry in engine context (not game state) |
| `GameManager.gd:7, 1185` | `action_history`, `undo_history` | members, capped 200, not saved | `core/undo.ts` stack outside state; document that undo does not survive load |
| `GameState.gd:1471-1597` | Manager dumps: `secondary_missions`, `faction_ability_manager`, `stratagem_manager`, `mission_manager`, `unit_ability_manager`, `ai_turn_history`, `measuring_tape`, `board.terrain_layout`, `board.terrain_features` | live on 8 autoloads during play; spliced into the snapshot | real sub-trees of `state` that actions diff (e.g. `state.missions`, `state.stratagems`) |
| `GameConstants.gd:25` | `edition` | global static | `ctx.edition` / `meta.edition` |
| `RulesEngine.gd:558-559` | `RNGService.test_mode_seed`, `_test_seed_counter` | global statics | removed: per-action seeds only |
| `scripts/rules/ActionsManager.gd:34-115` | action registry | static, mutable (`register_action`, `unregister_actions_by_prefix`) | static rules registry in ctx |
| `ActionLogger.gd:11-15, 41` | `session_actions`, `action_sequence`, `initial_snapshot`, `current_session_id` | members | `log/action-log.ts` object (not game state) |
| `ReplayManager.gd:38-64` | recording/playback buffers, position, timer | members | `replay/recorder.ts` (not game state) |
| `SaveLoadManager.gd:57-86` | autosave dedupe, deferred autosave, cloud index | members | app state |
| `GameState.gd:1440` | `_max_history_entries` | platform-dependent | fixed constant |
| `state.unit_visuals` (`GameState.gd:1850-1958`) | UI colours/labels | inside game state, set directly | keep as data (saves carry it), exclude from engine logic |

Already serialisable and fine: `meta.command_start_resolved` (`GameState.gd:1668`), `meta.formations*`, `meta.first_turn_player`, `meta.defender`, `players.*.bonus_cp_gained_this_round`, `phase_log`, `history`.

## 4. Nondeterminism sources

1. **Global RNG consumers.** `GameState.generate_game_id` uses `randi()` ×6 (`GameState.gd:213-221`); `ReplayManager._generate_replay_id` ×3 (`:621-626`). `RulesEngine.rng_for_action` falls back to the same global `randi()` when an action has no `rng_seed` (`RulesEngine.gd:603-617`), so the seed an unseeded action gets depends on how many ids were generated first. `make_rng` (non-action contexts: phase-entry CP, secondary draws, revival rolls) uses `randomize()` unless networked or in test mode (`RulesEngine.gd:624-636`; see the note at `PhaseManager.gd:132-139`).
2. **Wall clock.** `meta.created_at` (`GameState.gd:52`), `_serialization.timestamp` (`StateSerializer.gd:469`), ActionLogger session id and `logged_at` (`ActionLogger.gd:58-63,119`), replay timestamps (`ReplayManager.gd:326,366,390`). All excluded from hashes (`HASH_META_EXCLUDE`), but they are in saves and bundles.
3. **Platform-dependent caps** change retained data: history 40/200 (`GameState.gd:1440`), action ring 500/1000 (`ActionLogger.gd:15`), replay snapshots 8/24 (`ReplayManager.gd:97`). A web save and a desktop save of the same game differ in `history`.
4. **Signal-cascade ordering.** Listener order on `phase_action_taken`, `phase_completed`, `phase_changed` is connection order (TurnManager `TurnManager.gd:22-28`, ActionLogger `:33-38`, ReplayManager `:134-155`, GameEventLog `:68-72`, SaveLoadManager `:173-188`). TurnManager changes `active_player` inside that cascade, so later listeners see the switched player. I did not verify the exact runtime order; the TS pipeline must fix one explicit order.
5. **Frame-deferred work.** `call_deferred` in phases (MovementPhase 15, ShootingPhase 4, Formations/Redeployment/Scout 2 each, Charge 1; by grep) can complete a phase a frame later; `PhaseManager.gd:116-127` disconnects signals to stop a deferred `phase_completed` hitting the next phase. Autosave and replay playback use `Timer`s (`SaveLoadManager.gd:165-171`, `ReplayManager.gd:121-126`). `BasePhase.gd:188,235` times actions with `Time.get_ticks_usec` (log only).
6. **Dictionary iteration order.** GDScript dictionaries iterate in insertion order. JS objects put integer-like keys first, in numeric order. Order matters in `_enforce_coherency_11e` (sequential removals, `PhaseManager.gd:584-615`), in `_most_isolated_offender_11e` ties (`:617-642`), and in flag-reset diff order (`GameManager.gd:1322-1441`). Unit ids are not integer-like today; player keys `"1"`/`"2"` already sort the same. Use `Map`, or assert that no key is integer-like.
7. **Floats.** Godot `Vector2` holds 32-bit floats (standard 4.x builds; I did not check this binary's build flags). Values that passed through a `Vector2` (deploy positions `GameManager.gd:256-264`, character placement `:266-291`, restored terrain `GameState.gd:1621-1666`) are float32-rounded before they reach state as `{x,y}` doubles. TS needs `Math.fround` at the same points for bit-exact hashes. Spiral placement uses `cos`/`sin` (`GameManager.gd:276-279`); JS `Math.cos` is not guaranteed bit-identical to C `cos`.
8. **JSON int/float.** A loaded game holds floats where a fresh one holds ints; `_normalize_int_fields` fixes only 12 fields (`StateSerializer.gd:510-526`). GDScript `in`/`has` do not coerce int↔float (`StateSerializer.gd:502-509`), so Godot behaves differently after load in places JS cannot reproduce. `compute_state_hash` canonicalises numbers, so hashes still agree.
9. **Double application on the MP host.** The phase applies its diffs, then `GameManager.apply_result` applies them again (`GameManager.gd:28-44, 464-473`). `set` and `remove` are idempotent; `add` is ignored by the second applier. Benign today, but a non-idempotent op added later would diverge.

## 5. Existing tests usable as oracles

| Oracle | Path | Covers |
|---|---|---|
| Replay bundle exporter (parity spike c) | `tools/parity/export_replay_bundle.gd` (472) → `web/packages/engine/test/replay-bundle.test.ts` | Full pipeline; per-action `compute_state_hash` |
| Golden replay | `tests/test_iss029_golden_replay.gd` (201) | Multi-phase slice re-executed, `replay_hash` |
| Action replay | `tests/test_iss021_action_replay.gd` (144) | ActionLogger bundle + ReplayVerifier |
| Undo round-trip | `tests/test_iss022_undo_roundtrip.gd` (97) | Reverse diffs (primitives only, not `apply_action`; see R2) |
| Pipeline mutation lint | `tests/test_iss001_pipeline_mutations.gd` (184) | Static scan for direct `GameState.state[...]=` writes; port as an ESLint rule |
| Schema | `tests/test_iss017_state_schema.gd` (79) | StateSchema validate + diff-path errors |
| Save migrations | `tests/test_iss028_save_migrations.gd` (83), `tests/test_save_format_migration.gd` (423), fixtures `tests/fixtures/saves/v1_0_0…v1_3_0.w40ksave` | Migration chain |
| Save/load round-trips | `tests/test_save_load_audit_roundtrip.gd` (267), `tests/test_save_load_phase_restore.gd` (210), `tests/test_save_load_ai.gd` (214), `tests/unit/test_save19_export_import.gd` (170) | Serializer + snapshot |
| Manager state in saves | `tests/test_t013_mission_manager_save_load_pin.gd` (157), `tests/test_t014_uam_save_load_roundtrip.gd` (130) | Hidden manager state |
| Turn hooks | `tests/test_iss038_turn_hooks.gd` (86) | End-of-Turn hook order (07.03) |
| Coherency | `tests/test_iss042_coherency_11e.gd` (232) | 11e coherency + removal |
| Turn order | `tests/test_p2_first_turn_round_advance.gd` (174), `tests/test_roll_off_first_turn_applied.gd` (157) | First-turn player, round advance |
| Flag resets | `tests/test_t005b_flag_reset_sync_pin.gd` (136) | END_SCORING flag reset lists |
| Seeds / hash | `tests/test_iss004_rng_seeding.gd` (207), `tests/test_iss015_mp_seed_sync.gd` (77) | Per-action `rng_seed`; state hash in broadcasts |
| Constants | `tests/test_iss002_game_constants.gd` (147), `tests/test_iss037_schema2.gd` (87) | Edition values; schema-2 stats |
| Save fixtures (load-all oracle) | 827 `.w40ksave`: `tests/rollout_cases/**` 669, `tests/saves/` 148, `data/tutorials/fixtures/` 5, `tests/fixtures/saves/` 4, `tests/ai_cases/` 1 | Every file must deserialize; hash after load must match Godot |
| Windowed scenarios (convert to state assertions) | `tests/scenarios/sp/load_save_deploy_status_int_11e.json`, `command_phase_reload_no_extra_cp_11e.json`, `objective_labels_survive_load.json`, `game_log_step_replay.json` | Load edge cases; replay log |

## 6. Risks

- **R1: two diff appliers with different semantics.** `GameState.apply_state_changes` (`GameState.gd:1961-2087`) supports `set` (creates missing dict parents), `add` (append) and `remove` (key, or `index`). `GameManager.apply_diff` (`GameManager.gd:533-636`) errors on a missing parent and ignores `add`. ReplayManager playback from file uses the second one (`ReplayManager.gd:866`), so any `add` diff is dropped on playback; `build_recorded_state_at` uses the first (`:1104`). Port only the GameState semantics, including the quirks: dict keys win over int-like segments; out-of-range index on `set` errors and drops; `add`/`remove` on a missing path are silent no-ops.
- **R2: undo is likely a no-op for delegated actions (traced, not run).** `apply_action` computes reverse diffs after `process_action` (`GameManager.gd:30-41`). For the ~70 delegated types, `BasePhase.execute_action` has already applied the diffs (`BasePhase.gd:240`), so the "reverse" captures post-action values. Also: reverse of `set` over an existing `null` value becomes `remove` (`:1228-1236`), and `add` has no reverse. `test_iss022` exercises only the primitives. Design `core/undo.ts` from the intended behaviour, not by copying this, and confirm with a Godot run before treating it as an oracle.
- **R3: state changes outside action results.** These are not in any action's `changes`: codex phase-transition hooks and Custodes revival (`PhaseManager.gd:141-170`), phase-scoped flag clearing (`:525-535`), End-of-Turn hooks (coherency removal, 11e actions; `:554-615`), END_SCORING mission scoring (`GameManager.gd:842-851`), `TurnManager._set_active_player` (`TurnManager.gd:204`), direct `set_active_player` in Formations/Scout/Redeployment phases (`FormationsPhase.gd:83`, `ScoutPhase.gd:80,644`, `RedeploymentPhase.gd:59,506`), `record_bonus_cp_gained` (`GameState.gd:1289`), `split_unit_at_deployment` (`:1122`). A diff-only replay (ReplayManager) misses them; an action replay reproduces them only if TS runs the same hooks at the same points. The per-action `compute_state_hash` in the bundle is the oracle that catches this. The TS engine should return those diffs as part of the action result.
- **R4: hash coverage gaps.** `compute_state_hash` covers units, players, factions and meta (minus 3 keys). `replay_hash` covers even less. Neither covers `board`, mission, stratagem or ability manager state, or `phase_log`/`history`. Mission and secondary parity needs extra checks (e.g. hash `state.missions` once it is real state).
- **R5: units and enums vs plan rule 2.3.1.** Godot state holds positions in **px** (40 px/inch; `GameManager.gd:315-325`, `GameState.gd:365-376`) and enums as **ints** (`meta.phase`, `units.*.status`). Hash parity needs the exact Godot representation. Converting to inches (`x/40` is not exact) or to string enums breaks every hash oracle. Recommendation: keep px and int enums in canonical engine state until Godot is frozen (Phase 4); add inch and string views at the API/UI edge; switch with a save migration after Phase 4.
- **R6: two next-phase tables.** `GameManager._get_next_phase` (`:1095-1134`) and `PhaseManager._get_next_phase` (`:334-402`) disagree on MORALE (DEPLOYMENT vs COMMAND). Port the PhaseManager one.
- **R7: possibly dead code that looks live.** The MORALE branch of `TurnManager._on_phase_completed` (`:72-87`) is the only caller of `GameState.return_aircraft_to_reserves`, but `transition_to_phase` remaps MORALE to COMMAND (`PhaseManager.gd:103-105`). `StratagemManager.gd:2118` says it "mirrors" the aircraft return. `GameManager`'s `state_changed` emit never fires (`GameState.gd` declares no signals). Confirm with a run which aircraft path is live before porting.
- **R8: re-entrant synchronous cascade.** One `execute_action` can apply diffs, log, alternate the player, complete the phase, transition, and run the next phase's `enter_phase` side effects (dice, CP, auto-skip). The TS pipeline must make this an explicit, ordered loop (`apply → hooks → completion? → transition → enter`) and return all of it as one result with events. Otherwise per-action hashes will not line up with the bundle.
- **R9: load is split across three places.** Deserialize + repair (`StateSerializer`), restore + manager splices + legacy backfills (`GameState.load_from_snapshot`), then phase re-entry in `Main.gd:6492` (UI). The Command-phase "start steps run on load if unmarked" rule (`GameState.gd:1695-1702`) depends on the third step. The TS `loadGame()` must own all three, or mid-phase fixtures will diverge.
- **R10: auto-repair changes state.** `_validate_unit_data` silently rewrites ids, wounds, `alive`, `base_mm`, cross-refs and attached-character status/embark (`StateSerializer.gd:665-~1000`). The TS loader must match it repair for repair, or some of the 827 fixtures will hash differently after load.
- **R11: codex hooks inside core files.** GameState scout/deep-strike helpers `load()` codex scripts (`GameState.gd:556-727`), and `transition_to_phase` calls 7 codex modules (`PhaseManager.gd:160-170`). Phase 1 core needs a codex hook registry interface, or it cannot land before Phase 3.
- **R12: `edition` is global.** Tests flip `GameConstants.edition` to 10. If TS keeps a module-level global, parallel sim workers that share a module could cross-contaminate. Inject it.

## 7. Module dependency graph (proposed TS modules)

```json
{
  "engine/core/constants":      [],
  "engine/core/paths":          [],
  "engine/core/schema":         ["engine/core/constants"],
  "engine/core/diff":           [],
  "engine/core/history":        ["engine/core/constants"],
  "engine/core/hooks":          [],
  "engine/core/queries":        ["engine/core/constants", "engine/geometry/zones", "engine/rules/codex-registry"],
  "engine/core/snapshot":       ["engine/core/diff", "engine/core/schema", "engine/missions/state", "engine/stratagems/state", "engine/abilities/state", "engine/terrain"],
  "engine/core/turn-order":     ["engine/core/queries", "engine/core/constants", "engine/core/diff"],
  "engine/core/turn-end":       ["engine/core/queries", "engine/core/hooks", "engine/missions/scoring", "engine/core/diff"],
  "engine/core/phase-machine":  ["engine/core/diff", "engine/core/constants", "engine/core/hooks", "engine/core/history", "engine/core/turn-order", "engine/phases/*", "engine/rules/codex-registry", "engine/rules/coherency", "engine/rules/actions", "engine/missions/game-end"],
  "engine/core/pipeline":       ["engine/core/diff", "engine/core/phase-machine", "engine/core/turn-order", "engine/core/turn-end", "engine/core/history", "engine/phases/*", "engine/rng"],
  "engine/core/undo":           ["engine/core/diff"],
  "engine/rules/coherency":     ["engine/geometry/measurement", "engine/rules/attack-sequence", "engine/core/paths"],
  "engine/serializer":          ["engine/core/constants", "engine/core/schema", "engine/core/snapshot", "data/ability-canon"],
  "engine/log/action-log":      ["engine/state/hash", "engine/core/snapshot"],
  "engine/log/format":          ["engine/core/queries", "data/reserves"],
  "engine/replay/recorder":     ["engine/core/diff", "engine/core/snapshot"],
  "engine/replay/verify":       ["engine/core/pipeline", "engine/log/action-log", "engine/state/hash"],
  "engine/state/hash":          ["engine/rng/godot-hash"],
  "tools/parity/replayer":      ["engine/replay/verify", "engine/serializer"],
  "apps/game/save":             ["engine/serializer", "engine/core/snapshot", "server-api/cloud"],
  "apps/game/replays":          ["engine/replay/recorder", "engine/log/format"],
  "ui-kit/board/zones":         ["engine/geometry/zones"],
  "ui-kit/game-log":            ["engine/log/format"]
}
```

Suggested Phase 1 order (each step has an oracle): `constants`/`paths`/`schema` → `diff` (+ R1 semantics tests) → `serializer` (4 migration fixtures, then all 827 saves load and hash) → `snapshot` → `history` → `turn-order` → `phase-machine` + `pipeline` (replay bundles up to the first unported phase action) → `undo` → `log/action-log` + `replay/verify`.
