# Port inventory: rules logic leaked into UI / controllers / Main / NetworkManager

Status: read-only survey, 2026-12-21. Scope: plan §2.3 and Phase 2's "extract the 15–20k lines of rules that leaked into the Godot controllers/Main/NetworkManager". All paths are relative to `40k/` unless they start with `web/`. Line counts come from `wc -l`. Function spans come from a script that measures each `func` to the next `func`.

## 1. Summary

### Files surveyed

| File | Lines (wc -l) | Rules-bearing function span | …of which code (no blank/comment/print) |
|---|---|---|---|
| scripts/ShootingController.gd | 7,701 | 1,939 | 988 |
| scripts/MovementController.gd | 6,986 | 896 | 292 |
| scripts/ChargeController.gd | 6,023 | 1,489 | 701 |
| scripts/FightController.gd | 4,874 | 869 | 313 |
| scripts/Main.gd | 17,817 | 1,379 | 802 |
| autoloads/NetworkManager.gd | 3,594 | 1,701 | 893 |
| dialogs/*.gd (35 files) | 11,619 | 726 (all in AttackAssignmentDialog.gd, 2,862 lines) | 461 |
| scripts/WoundAllocationOverlay.gd | 2,023 | 812 | 425 |
| scripts/AllocationGroupOverlay.gd | 1,412 | 333 | 223 |
| scripts/PhaseControllerBase.gd | 298 | 108 | 45 |
| scripts/DisembarkDialog.gd / FiringDeckDialog.gd / PersistentEngagementOverlay.gd | 223 / 266 / 164 | 42 / 41 / 62 | 31 / 28 / 46 |
| **Total** | **~63,000 surveyed** | **~10,400** | **~5,250** |

**This is less than the plan's 15–20k estimate.** In these files, rules logic is about 10.4k lines of function span. That span includes UI code mixed into the same functions, so the code that is really rules is nearer 3–4k lines. Most controller code already delegates to `RulesEngine`/the phase: ShootingController alone makes 80 `RulesEngine.` calls, against 3–11 in each of the other controllers. Two controllers that were not in scope also leak rules, and should get their own inventory (see §6): `scripts/DeploymentController.gd` (3,693 lines, 48 rules/measurement calls, 4 direct `apply_state_changes` writes at L353/943/1318/1394) and `scripts/DisembarkController.gd` (682 lines, 15 calls). They would add roughly 1.5–2.5k lines.

### What the leaked code does, by kind (most severe first)
1. **Authoritative rules that run in the UI and write state outside the action pipeline (these block parity):**
   - The save/allocation overlays roll the defender's save dice, variable damage, FNP, Deadly Demise and transport destruction on the defending peer. They then mutate `GameState` directly. The phases **trust the client-computed `diffs`** in the `APPLY_SAVES` / `APPLY_MELEE_SAVES` / snap-save summary (ShootingPhase.gd:3429–3431, 7112; FightPhase.gd:2269–2270; MovementPhase.gd:6284).
   - Main.gd flips unit status IN_RESERVES↔DEPLOYING with raw `apply_state_changes` at 6 sites. These are not actions.
2. **Duplicated rules (drift risk).** `MovementController.get_unit_movement` copies `MovementPhase.get_unit_movement`. `ChargeController._is_charge_successful` is a local success fallback. `_validate_charge_position` copies the charge-move validator. `Main._determine_vp_winner`, the pivot-cost rule (in Movement and Fight), the 10e pistol-exclusivity pre-check, and a second expected-damage model (`AttackAssignmentDialog.damage_breakdown`) are also copies.
3. **Payload construction that decides rules.** `ChargeController._infer_11e_targets_from_moves` decides the 11e charge targets. `Main._split_placement_positions` builds the attached-character placement payload. `ShootingController._auto_assign_target` / quick-assign / apply-to-all decide bearer slices.
4. **Preview queries.** These are read-only rules evaluations for the UI: hover forecast, split-fire options, blocked bearers, drag budgets and band colours, coherency-if-placed, charge requirement and threat polygons, fight-move caps. Phase 2 already plans for these to become engine "preview" queries.
5. **Placement / policy helpers.** Auto-shoot, auto-fight, snap-to-contact / auto-path charge, auto pile-in/consolidate (already calls AIDecisionMaker), best attack plan, and the CasualtyPreference auto allocation.
6. **Multiplayer protocol rules in NetworkManager.** The action authority/turn table (about 55 exempt action types), the canonical state hash, the seed derivation, timeout → auto actions, "who are we waiting on", and the mirroring of manager state that lives outside `GameState`. It also has an 833-line client-side reconstruction of phase signals from results (`_emit_client_visual_updates`).

The other 34 files in `dialogs/` are presentational: eligibility is passed in by the phase. `BattleShockSequenceDialog.gd:382–385` and `RollOffDialog.gd:318–321` use `randi_range` only for cosmetic tumbling dice. The real values come from the engine.

Port-target naming: `web/packages/engine/src/preview/*` is new: pure read-only queries over state, used by the UI and the AI. `engine/src/rules/*`, `engine/src/geometry/*`, `engine/src/core/*` and `engine/src/phases/*` follow plan §2.1. `engine/src/state/**` and `engine/src/rng/**` belong to other workers and are only referenced here.

## 2. Tables per file

Purity classes: **pure**; **reads-state** (reads GameState/phase snapshot); **autoload-coupled** (calls RulesEngine/Measurement/managers as globals); **scene-tree/Node**; **signals**; **timers/frames**; **file/network IO**. Most rows are several of these.

### 2.1 scripts/ShootingController.gd (7,701)

| Function / area | Lines | Purity | Dependencies | Port target | Phase | Effort | Notes |
|---|---|---|---|---|---|---|---|
| `compute_hover_forecast`, `_forecast_for` | 291–315, 316–382 | reads-state, autoload-coupled | RulesEngine.preview_attack, get_unit_weapons; GameState | engine/src/preview/shooting.ts `hoverForecast` | 2 (step 4) | S | Picks the "best" weapon by expected_effective_damage. Ties: first weapon in dict order wins (strict `>`) |
| `_frame_cover_cache` + `_forecast_cover_cache*` | 7574–7583; vars L54–56 | timers/frames | Engine frame counter | drop (memoise per state version) | 2 | S | Cache keyed by frame number: correct in Godot, meaningless in JS |
| `_refresh_weapon_tree` (rules part: keyword flags, RF bonus) | 1543–1752 (flags 1592–1601, ork RF 1630) | autoload-coupled, scene-tree | RulesEngine.is_*_weapon, get_rapid_fire_value, ork11e_rapid_fire_bonus, filter_fired_one_shot_weapons | preview/shooting.ts `weaponRows(shooter)` | 2 | M | 210-line function, mostly Tree UI. Only the row data moves |
| `_get_closest_range_inches`, `_get_closest_model_positions`, `_get_closest_model_position` | 1877–1901, 2191–2220, 2531–2557 | reads-state, autoload-coupled | Measurement.model_to_model_distance_px | engine/src/geometry/measure.ts `closestModelPair` / `unitDistance` | 1 | S | The same nearest-pair loop appears 3 times here, and again in Charge and Fight |
| `_show_range_indicators`, `_highlight_enemies_by_range` | 2221–2291, 2292–2350 | reads-state, scene-tree | Measurement, RulesEngine.get_rapid_fire_value/get_melta_value | preview/shooting.ts `rangeBands` | 2 | S | Range-only verdict: it ignores LoS and attached units, so it can disagree with `get_eligible_targets` |
| `_on_saves_required` (decider + edition switch) | 2994–3302 (decider 3130–3141, overlay pick 3195–3198) | signals, network IO, timers | NetworkManager, GameConstants.edition, overlays | engine event `saves_required {decider, batch}`; net ack/dedupe → Phase 6 transport | 2 / 6 | M | Decider = target owner. Ack/retry and dedupe by `save_broadcast_id` are transport concerns |
| `_on_weapon_order_required`, `_on_reactive_stratagem_opportunity` (decider routing) | 3303–3396, 3644–3712 | signals, network IO | NetworkManager.get_local_player | engine `pendingDecision()` result field | 2 | S | Decides which machine shows the dialog |
| `_build_auto_shoot_plan`, `_find_nearest_target` | 4551–4619, 4620–4648 | reads-state, autoload-coupled | RulesEngine.get_eligible_targets, get_unit_weapons; phase._can_unit_shoot, shooting_actor_for | web/packages/ai/src/helpers/autoShoot.ts | 4 | S | Policy (every weapon → nearest target). Nearest-target ties are broken by dict order |
| `_action_only_candidates`, `_update_burn_objective_button` | 4834–4852, 4989–5019 | reads-state | phase.get_startable_11e_actions, phase._get_burn_objective_options | preview/missions.ts | 2 (step 7) | S | Picks the best burn by VP (first max wins) |
| `_report_no_eligible_targets` | 5819–5861 | autoload-coupled | RulesEngine.get_target_ineligibility_reason | preview/shooting.ts `ineligibilityReasons` | 2 | S | Thin |
| `_compute_split_fire_options`, `_pick_closest_n` | 5963–6039, 6243–6254 | reads-state, autoload-coupled | get_unit_weapons, resolve_bearer_model, get_eligible_shooter_models; phase.pending_assignments | preview/shooting.ts `splitFireOptions` | 2 | S | `sort_custom` is not stable, so bearers at equal distance come out in arbitrary order |
| `_compute_blocked_bearer_summary` (+memo `_blocked_bearer_summary`) | 6463–6547 (memo 6445–6462) | reads-state, autoload-coupled | get_eligible_shooter_models, resolve_bearer_model | preview/shooting.ts `blockedBearers` | 2 | S | Prefers the "no_los" reason over "out_of_range" |
| `_phase_window_blocks_actions` | 6620–6630 | reads-state | phase.has_pending_stratagem_window / decider | engine/src/core/decision.ts `pendingDecision` | 2 (step 8) | S | |
| `_eligible_bearer_slice`, `_assign_payload_is_valid` | 6682–6697, 6698–6707 | reads-state, autoload-coupled | RulesEngine.filter_eligible_model_ids; phase.validate_action | engine/src/phases/shooting/assign.ts `eligibleBearers` + core `validate` | 2 | S | Must stay the SAME filter the resolver uses |
| `_auto_assign_target` | 6708–6765 | reads-state, signals | the above; emits ASSIGN_TARGET with `auto_assigned:true` | engine/src/phases/shooting/assign.ts `autoAssignSoleTarget` | 2 | S | `auto_assigned` changes rules: it suppresses the unit_selected_to_shoot window |
| `_count_unassigned_weapons` | 6766–6827 | reads-state, scene-tree | resolve_bearer_model, blocked summary | preview/shooting.ts `unassignedWeapons` | 2 | S | Iterates Tree rows; rewrite over the weapons list |
| `_on_apply_to_all_pressed`, `_on_quick_assign_all_to_target` | 6828–6923, 6985–7141 (pistol pre-check 7021–7045) | reads-state, scene-tree, signals | is_pistol_weapon, is_monster_or_vehicle, GameConstants.edition, validator | engine/src/phases/shooting/assign.ts `planBulkAssign(shooter,target)` | 2 | M | **Duplicate** of the 10e pistol exclusivity rule (unit-wide, gated `edition < 11`). The engine validator does it per model (MA-25) |
| `_assigned_bearer_count`, `_calc_weapon_expected_damage`, `_update_aggregate_damage_preview` | 7549–7560, 7561–7573, 7584–7685 | reads-state, autoload-coupled | RulesEngine.preview_attack, count_alive_models | preview/shooting.ts `aggregateForecast` | 2 | S | Sums per target |

### 2.2 scripts/MovementController.gd (6,986) + scripts/PhaseControllerBase.gd (298)

| Function / area | Lines | Purity | Dependencies | Port target | Phase | Effort | Notes |
|---|---|---|---|---|---|---|---|
| `get_unit_movement` | 167–195 | reads-state, autoload-coupled | GameConstants.edition, OrkAbilities11e.move_modifier, CustodesAbilities.move_modifier, flags.ork11e_plus_move | **delete**; use engine/src/rules/movement.ts `unitMove` (port of MovementPhase.get_unit_movement) | 2 (step 3) | S | **Duplicate**: "mirrors MovementPhase.get_unit_movement". Drift risk |
| `compute_drag_segments`, `drag_budget_for_unit`, `_split_path_by_budget`, `_leg_band_edge`, `_append_drag_run`, `_leg_cost_inches` | 196–205, 206–227, 228–249, 250–256, 257–268, 269–275 | reads-state, autoload-coupled | RulesEngine.movement_drag_budget, phase.get_active_move_data/get_unit_movement, terrain penalty | engine/src/preview/movement.ts `dragSegments` | 2 | S | Green/yellow/red bands = M / Advance / over |
| `PhaseControllerBase.clamp_drag_to_budget`, `drag_clamp_active` | PhaseControllerBase 197–261, 154–196 | pure (given a cost fn) / reads settings | Measurement | engine/src/geometry/clamp.ts `clampToBudget` | 1 | S | Ray search with a cost callback. Shared by Movement, Charge and Fight |
| `_move_cost_inches`, `_drag_leg_start`, `_drag_waypoint_cost_inches`, `_clamp_move_to_budget`, `_compute_move_rejection` | 2593–2599, 2600–2603, 2604–2618, 2619–2625, 2724–2745 | reads-state | the above + overlap/board/wall checks | preview/movement.ts `stageRejection(model,dest,waypoints)` | 2 | S | Client copy of the STAGE_MODEL_MOVE checks |
| `_get_terrain_penalty_for_move`, `_check_position_would_overlap`, `_is_position_outside_board`, `_get_active_unit_keywords` | 4293–4320, 4321–4345, 4346–4350, 4282–4292 | reads-state, autoload-coupled | phase._get_movement_terrain_penalty / _position_overlaps_other_models / _terrain_rule_keywords (private!), TerrainManager fallback, Measurement.model_overlaps_any_wall / model_outside_board | engine/src/geometry + phases/movement preview | 2 | S | Calls private phase methods. Fallback path when no phase is attached |
| `_update_coherency_preview` | 3881–4007 | reads-state, scene-tree | Measurement.is_within_coherency, AttackSequence.check_unit_coherency | preview/movement.ts `coherencyIfPlaced` | 2 | S | |
| `_get_accumulated_distance*`, `_get_model_accumulated_distance` | 3748–3751, 3752–3777, 3820–3841 | reads-state | phase staged_moves | engine phase_state (already there) | 2 | S | |
| Pivot: `_model_can_pivot`, `_check_and_apply_pivot_cost`, `_get_effective_move_cap` | 4077–4086, 4196–4238, 4259–4264 | reads-state, signals | move_data.pivot_value / pivot_cost_applied; emits APPLY_PIVOT_COST | engine/src/rules/movement.ts `pivotCost` | 2 | S | The controller keeps `pivot_cost_paid` and `pivot_cost_inches` (L56–57, default 2.0). **Duplicate** of the Fight pivot rule |
| Mode availability: `_update_fall_back_visibility`, `_unit_is_super_heavy_walker`, `_unit_can_fly`, `_unit_can_turbo_boost`, `_get_special_movement_actions` | 1739–1752, 1755–1766, 1788–1797, 1902–1912, 6037–6058 | reads-state, autoload-coupled | phase._is_unit_engaged (private), UnitAbilities, FactionAbilityManager.unit_can_turbo_boost, phase.get_available_actions | engine `availableMoveModes(unit)` / `availableActions` | 2 | S | FLY check is keyword + edition gate, done locally |
| Group drag: `_calculate_formation_offsets`, `_clamp_group_drag_vector`, `_group_move_rejection_for`, `_group_dest_overlaps_non_member`, `_circles_touch_within_tolerance`, `_end_group_drag` | 4998–5011, 5393–5408, 5409–5433, 5434–5498, 5499–5512, 5203–5351 | reads-state, settings | Measurement, SettingsService.unit_skips_collision | preview/movement.ts `groupMoveRejection` | 2 | M | Copies MovementPhase._position_overlaps_other_models, including its 0.5 px tolerance |
| `_validate_move_path`, `_validate_terrain_traversal` | 3237–3260, 3261–3307 | reads-state | TerrainManager | **do not port (dead)** | — | — | `_validate_move_path` has no callers |

### 2.3 scripts/ChargeController.gd (6,023)

| Function / area | Lines | Purity | Dependencies | Port target | Phase | Effort | Notes |
|---|---|---|---|---|---|---|---|
| `_can_unit_charge`, `_filter_units_with_charge_targets`, `_charge_target_ineligibility_reason`, `_get_charge_targets_from_phase`, `_phase_selectable_targets` | 1349–1354, 1366–1379, 1758–1787, 2202–2237, 3742–3754 | autoload-coupled | RulesEngine.eligible_to_charge / charge_targets_within_12 / charge_target_ineligibility_reason; phase.get_pending_charges | engine/src/preview/charge.ts | 2 (step 5) | S | Thin delegates |
| `_update_charge_requirement_hint` | 2016–2076 | reads-state | GameConstants.edition / engagement_range_inches | preview/charge.ts `chargeRequirement(targets)` | 2 | S | Needed roll: 11e = raw edge distance, 10e = dist − ER. The thresholds 8/11/12 are UI wording |
| `_is_charge_successful` | 2238–2293 (used at 4293–4295) | reads-state, autoload-coupled | Measurement, ChargeMove11e.WITHIN_TOLERANCE_INCHES, terrain penalty | **delete** (engine result carries `charge_failed`) | 2 | S | **Duplicate** local verdict when dice_data lacks `charge_failed`. Straight-line approximation |
| `_calculate_min_distance_to_targets` | 2294–2314 | reads-state | Measurement | geometry/measure.ts | 1 | S | |
| Budget: `_group_charge_cost_inches`, `_clamp_group_charge_to_budget`, `_validate_group_charge_move`, `_charge_move_cost_inches`, `_clamp_charge_to_budget`, `_get_model_charge_accumulated` | 729–747, 748–754, 847–878, 2817–2827, 2828–2842, 3321–3333 | reads-state | terrain penalty, clamp_drag_to_budget | preview/charge.ts `chargeDragBudget` | 2 | S | |
| `_validate_charge_position` | 3385–3476 | reads-state, autoload-coupled | Measurement (distance, outside board), overlap, terrain penalty | preview/charge.ts `chargeModelDrop` → must call the engine's APPLY_CHARGE_MOVE per-model validator | 2 | M | **Duplicate** of the charge-move validation: cap + terrain, overlap, board, must end closer to a target (T3-8) |
| `_check_position_would_overlap`, `_calculate_terrain_penalty_for_path` | 4472–4567, 4568–4586 | reads-state, settings | Measurement, TerrainManager | geometry/overlap.ts, engine/src/terrain | 1–2 | S | |
| `_infer_11e_targets_from_moves` | 3642–3695 | reads-state, autoload-coupled | Measurement.is_in_engagement_range_shape_aware, phase.get_pending_charges | **engine**: APPLY_CHARGE_MOVE derives its targets itself (11.02) | 2 | S | **Payload decides rules**: the client computes which enemies became charge targets |
| `_mark_beyond_roll_targets` | 3755–3771 | reads-state | edition | preview/charge.ts | 2 | S | |
| `_on_dice_rolled` (failure-reason text) | 4181–4311 (reason 4250–4276) | signals | GameConstants, ChargeMove11e | engine event `charge_failed_reason` | 2 | S | |
| Snap: `_calculate_snap_to_base_contact`, `_get_model_half_size`, `_refine_snap_position` | 3178–3268, 3269–3281, 3282–3320 | reads-state | Measurement | engine/src/geometry/placement.ts `snapToBaseContact` | 2 | M | |
| Auto-path: `_on_auto_path_charge`, `_stage_auto_path_placement`, `_collect_non_target_enemy_models`, `_position_within_enemy_er`, `_collect_charge_lane_blockers`, `_charge_hop_path_is_clear`, `_find_closest_charge_position`, `_edge_gap_to_target` | 5606–5760, 5761–5777, 5778–5793, 5794–5808, 5809–5835, 5836–5869, 5870–5941, 5942–5956 | reads-state, autoload-coupled | Measurement, RulesEngine.validate_base_to_base_possible_rules (via the validator) | web/packages/ai/src/helpers/chargePlacement.ts (shared with AI charge placement) | 4 (UI use: 5) | M | Heuristic search: fractions 0.85…0.25 and angles ±12/25/38°, capped at 6 targets |
| Threat geometry: `_charge_threat_polygon_for_model`, `_polygon_area_abs`, `_union_outline_polygons` | 5297–5340, 5341–5348, 5349–5377 | pure-ish (Geometry2D) | Godot Geometry2D.merge/offset polygons | engine/src/geometry/polygon.ts (needs a clipper port) | 5 | M | Also needed by ThreatOverlay |
| `_show_per_model_charge_ranges`, `_update_charge_trajectory_preview` | 5434–5501, 5520–5595 | reads-state, scene-tree | RulesEngine.charge_unit_models | preview/charge.ts | 5 | S | Mixed UI |
| `process_action` | 4363–4389 | reads-state, writes state | phase.validate/process_action, PhaseManager.apply_state_changes | **do not port** | — | — | Bypasses NetworkIntegration. No callers found under scripts/. Flag for deletion |

### 2.4 scripts/FightController.gd (4,874)

| Function / area | Lines | Purity | Dependencies | Port target | Phase | Effort | Notes |
|---|---|---|---|---|---|---|---|
| `_highlight_enemies_by_engagement` | 1071–1112 | reads-state, scene-tree | Measurement, GameConstants.engagement_range_inches | preview/fight.ts `engagedEnemies` | 2 (step 6) | S | |
| `_on_auto_fight_pressed` | 1680–1719 | reads-state, signals | RulesEngine.generate_weapon_id | ai/src/helpers/autoFight.ts | 4 | S | Takes `eligible_targets.keys()[0]`, so the result depends on dict order. Uses every melee weapon in meta, carried or not |
| `_detect_locked_base_contact_models` | 3159–3206 | reads-state | Measurement (B2B_TOLERANCE 0.1") | engine/src/phases/fight `lockedBaseContact` | 2 | S | A rule (models already in base contact do not pile in) held as controller state |
| `_fight_move_aim_point`, `_fight_move_drop_is_valid`, `_find_closest_enemy_pos` | 3546–3558, 3559–3577, 3578–3618 | reads-state | phase.check_consolidation_model_move_11e | preview/fight.ts `fightMoveVerdict` | 2 | S | Pile-in "closer" uses **centre-to-centre** distance; the engine uses edge distance |
| `consolidate_objective_options_11e`, `consolidate_available_modes_11e`, `set_consolidate_mode_11e`, `set_consolidate_objective_11e` | 3460–3467, 3468–3473, 3474–3503, 3504–3545 | reads-state | FightPhase | preview/fight.ts | 2 | S | Thin |
| `auto_pile_in_movements`, `auto_consolidate_movements` | 3643–3668, 3669–3698 | reads-state, autoload-coupled | AIDecisionMaker._compute_pile_in_movements / _compute_consolidate_action / _merge_attached_char_fight_movements | ai/src/fight/fightMoves.ts | 4 | S | Wrappers around the AI solver |
| `_maybe_snap_to_b2b` | 3761–3809 | reads-state | Measurement, PILEIN_SNAP_ZONE_INCHES | geometry/placement.ts | 2 | S | |
| Fight-move budget: `_model_can_pivot`, `_pivot_cost_inches`, `_is_model_pivoted`, `_pile_in_cost_inches`, `_clamp_pile_in_to_budget`, `_effective_pile_in_cap_inches`, `_fight_move_base_cap` (+cache L4171), `_enforce_effective_cap_after_pivot` | 4096–4115, 4116–4120, 4133–4139, 4140–4146, 4147–4157, 4158–4170, 4172–4184, 4278–4291 | reads-state | phase._fight_base_move_cap (private), sweeping advance M | engine/src/rules/movement.ts `pivotCost` + preview/fight.ts `fightMoveBudget` | 2 | S | **Duplicate** pivot rule (hard-coded 2", round >32 mm + flying stem + VEHICLE) |
| `_model_off_board`, `_check_model_overlaps` | 4348–4358, 4359–4424 | reads-state | Measurement | geometry | 2 | S | |
| `_end_model_drag_pile_in` | 3964–4095 | mixed | the above | preview/fight.ts | 2 | M | Mostly UI |
| `_on_melee_saves_required` | 4440–4586 | signals, network IO | overlays, NetworkManager | engine event (as shooting) | 2 | S | |

### 2.5 scripts/Main.gd (17,817)

| Function / area | Lines | Purity | Dependencies | Port target | Phase | Effort | Notes |
|---|---|---|---|---|---|---|---|
| Reserves/ingress placement sessions: `_begin_reinforcement_placement`, `_on_reinforcement_confirmed`, `_begin_scout_reserves_placement`, `_on_scout_reserves_confirmed`, `_begin_rapid_ingress_placement`, `_on_rapid_ingress_confirmed` | 3124–3243, 3290–3390, 3430–3503, 3504–3567, 3651–3766, 3767–3843 | **writes state outside actions**, scene-tree | PhaseManager.apply_state_changes at **L3173, 3314, 3456, 3527, 3688, 3791** (status DEPLOYING ↔ IN_RESERVES), DeploymentController | engine/src/phases/deployment: placement session in UI view state only, never in GameState | 2 (step 1) | M | Not actions, so not in replays, network diffs or undo. A save taken mid-placement holds DEPLOYING. `refresh_reserves_ui` (L15249) exists only because of this |
| `_split_placement_positions` | 3244–3289 | reads-state | DeploymentController.combined_models | engine action schema helper (attached-character payload) | 2 | S | |
| `_placement_arriving_owner`, `_is_strategic_reserves_placement` | 3568–3579, 3610–3627 | reads-state | GameState | phases/deployment | 2 | S | |
| Scout move: `_handle_scout_move_click`, `_scout_handle_mouse_release` | 4948–5039, 17214–17259 | reads-state, autoload-coupled | GameState.get_scout_range, NetworkIntegration.route_action(SET_SCOUT_MODEL_DEST) per model | preview/scout.ts | 2 (step 1) | S | Hard-codes **40 px/inch** (≈L4978–5023) instead of Measurement |
| `_determine_vp_winner` | 12565–12577 | reads-state | MissionManager.get_vp_summary | engine/src/missions/result.ts | 2 (step 7) | S | **Duplicate** winner logic (tie = 0) |
| `_phase_action_needs_confirm`, `_on_phase_action_pressed` | 6827–6872, 12867–13143 | reads-state, signals | phase status getters, SecondaryMissionManager | engine/src/core/endPhase.ts `endPhaseAction(state)` / `phaseEndBlockers` | 2 | M | Maps phase → END_* action. **Duplicates** NetworkManager._get_end_action_for_phase |
| `_eligible_friendly_stratagem_targets`, `_on_stratagem_panel_use_requested` | 16047–16059, 15968–16046 | reads-state, autoload-coupled | StratagemManager.can_use_stratagem | engine/src/stratagems `eligibleTargets(sid,player)` | 2 (step 8) | S | |
| `_refresh_aura_rings` | 15463–15530 | autoload-coupled | UnitAbilityManager.get_ability_effect_definition | engine/src/abilities `auraRanges(unit)` | 2 | S | Defaults to 6" when a name looks like an aura |
| `_get_unit_wound_summary`, `_find_objective_at_world_pos` | 15421–15439, 16855–16880 | reads-state | MissionManager._objective_host_areas_for_edition | preview/missions.ts | 5 | S | Hard-coded 3.78740157" objective hit radius |
| `_on_network_result_applied` | 11994–12087 | signals | NetworkManager | net layer (Phase 6) | 6 | S | |

### 2.6 autoloads/NetworkManager.gd (3,594)

| Function / area | Lines | Purity | Dependencies | Port target | Phase | Effort | Notes |
|---|---|---|---|---|---|---|---|
| `validate_action` (authority + turn + exempt list), `_validate_with_phase`, `_current_phase_for_validation` | 2766–2925 (exempt list 2785–2865), 2933–2978, 2926–2932 | reads-state, network IO | peer_to_player_map, GameState.active_player, phase.allows_cross_turn_action | engine/src/core/authority.ts `actingPlayer(action,state)` / `mayAct(player,action,state)` | 1 (core), used by 6 | M | About 55 action types are exempt from the turn check, kept as a hand list. The engine should derive the decider from phase_state |
| `compute_state_hash`, `_canonicalize_numbers`, `_sanitize_for_json`, `_desanitize_from_json` | 3355–3378, 3379–3398, 1017–1042, 995–1016 | pure over state | JSON.stringify (sort_keys default true), String.hash, `_HASH_META_EXCLUDE` | engine/src/state (owned by another worker; reference only) | 1 | S | Parity needs Godot's float printing and 32-bit `String.hash` |
| `get_next_rng_seed` | 3399–3415 | autoload-coupled | hash([game_session_id, rng_seed_counter, turn]) | replaced by a per-action `rng_seed` (engine/src/rng, owned elsewhere) | 1 | S | Host-only. A client caller gets -1 and push_error, then falls back to randomize() (see §4) |
| Manager mirror: `_attach_manager_sync`, `_apply_manager_sync` | 108–155, 287–336 | network IO | MissionManager, SecondaryMissionManager, StratagemManager, FactionAbilityManager, UnitAbilityManager `get_state_for_save`; writes `state.players` directly (L300) | engine state: these managers' state must live in `state` (§3) | 1–2 | M | Shows that rules state lives outside GameState |
| Follow-up mirror: `_followup_mirror_snapshot`, `_apply_followup_mirror`, `_optimistic_blocked_by_windows`, `_mirror_host_window_state` | 156–170, 171–243, 244–259, 260–271 | network IO, signals | phase._ork11e_reactive_move / _ork11e_assault_disembark / _ork11e_followup | `state.phase_state.followup` | 2–3 | S | Phase instance state copied by hand |
| `_emit_client_visual_updates` | 1519–2351 | signals, reads-state | phase signals (42 emits), RulesEngine.get_eligible_targets (L1612) | engine events in the result (rule 2.3.6) | 2 (events), 6 | L | 833 lines rebuilding phase signals on the client from results |
| Timeouts: `_auto_end_current_phase`, `_afk_player_for_current_phase`, `_auto_deploy_remaining_units_on_timeout`, `_submit_end_deployment_after_auto_deploy`, `_get_end_action_for_phase`, `_get_timeout_for_current_phase`, `_calculate_deployment_timeout` | 3079–3162, 3163–3196, 3197–3246, 3247–3256, 3257–3269, 3003–3011, 3012–3030 | timers/frames, reads-state | fight step status, pending window decider | engine/src/core `awaitingPlayer(state)` + `timeoutActions(state)` (pure); timers in server rooms | 6 | M | "Who are we waiting on" is a rules question, so the engine should own it |
| `submit_action`, `_rollback_all_optimistic_actions` | 1186–1269, 2458–2493 | network IO | relay | net client (Phase 6) | 6 | M | Protocol only |

### 2.7 Dialogs and overlays

| File: function / area | Lines | Purity | Dependencies | Port target | Phase | Effort | Notes |
|---|---|---|---|---|---|---|---|
| **AllocationGroupOverlay.gd** (1,412) 11e path: `_fresh_seed`, `_run_batch`, `_on_confirm_pressed` (rolls `_current_rolls` L753, `_batch_seed` L754, auto-mode CasualtyPreference) | 693–698, 699–715, 724–779 | autoload-coupled, **RNG** | RulesEngine.make_rng / RNGService / resolve_allocation_batch_11e; scripts/rules/CasualtyPreference.gd (774) | engine/src/rules/allocation11e.ts, driven by a new action `ALLOCATE_SAVES {order, precision_choice, preferred_targets?, reroll}` resolved in the engine with the action's rng_seed | 2 (step 4) | L | **The defender peer rolls the saves.** The phase then trusts `summary.diffs` (ShootingPhase.gd:3429–3431, 7112; FightPhase.gd:2269–2270; MovementPhase.gd:6284) |
| AllocationGroupOverlay: `_validate_order`, `_compute_auto_mode`, `_pending_window_decider`, `_save_reroll_available`, `_failed_roll_indices`, `_on_reroll_die_pressed`, `_on_keep_rolls_pressed`, `_compute_pick_requirements`, `_find_wounded_virtual_index`, `_enter_pick_or_finalize` | 682–692, 185–199, 716–723, 780–793, 794–810, 847–869, 870–878, 879–912, 913–927, 943–973 | reads-state, autoload-coupled | scripts/rules/Allocation.gd (399), StratagemManager.is_command_reroll_available, SettingsService | allocation11e.ts + preview `allocationGroups` | 2 | M | Command re-roll of the save is decided in the UI |
| AllocationGroupOverlay: `_finalize_batch`, `_apply_diffs_to_gamestate` | 1150–1169, 1170–1186 | **writes GameState directly** | phase._ork11e_fod_intercept (L1159–1160), CharacterAttachmentManager.check_bodyguard_destroyed, SecondaryMissionManager.check_and_report_unit_destroyed | engine (the post-allocation hooks run inside the action) | 2 / 3 (Ork FoD) | M | Ork "Fight on Death" is rolled from the UI flow |
| **WoundAllocationOverlay.gd** (2,023) 10e per-wound path: `setup` (rng L463), `_roll_save_for_model` (save d6 L882, variable D L902, FNP L912), `_apply_damage_to_model` (direct writes ≈L1094/1098), `_check_transport_destruction` (L1159/1162), `_check_deadly_demise_on_destruction` (L1201/1206), `_check_transport_destroyed` (L1239), `_build_summary` | 402–515, 871–973, 1047–1139, 1140–1177, 1178–1218, 1219–1253, 1507–1538 | **RNG**, writes GameState directly, autoload-coupled | RulesEngine.make_rng / roll_variable_characteristic / roll_feel_no_pain / resolve_transport_destruction / resolve_deadly_demise, UnitAbilityManager, TransportManager, SecondaryMissionManager | engine/src/rules/allocation10e.ts **only if** 10e stays supported (the attack goldens are 10e). Otherwise do not port | 2 | M | Same trust problem as above, plus unseeded dice |
| WoundAllocationOverlay: legality and auto-pick (`_is_valid_selection`, `_get_wounded_models`, `_is_character_model`, `_is_precision_wound_active`, `_get_wounded_character_models`, `_has_alive_bodyguard_models`, `_auto_pick_model_id`, `get_priority_model_id`, `_auto_allocate_current_wound`, `_highlight_valid_models`) | 1561–1587, 1763–1797, 1798–1832, 1623–1679, 1680–1696, 1597–1622, 651–801 | reads-state | GameState | allocation10e.ts | 2 | S | 10e allocation order: wounded first, characters protected unless Precision |
| **AttackAssignmentDialog.gd** (2,862): `_build_groups` | 619–703 | reads-state, autoload-coupled | RulesEngine.get_eligible_melee_model_indices / get_melee_weapon_swingers / weapon_data_has_extra_attacks | preview/fight.ts `meleeGroups` | 2 | S | |
| AttackAssignmentDialog: reach per component (`_nearest_enemy_distance_inches`, `_build_component_targets`, `_targets_for_group`, `_group_can_reach`, `_clamp_target_for_group`, `_clamp_target_for_component`, `_component_regular_target`, `_plan_has_redirected_sections`, `_components_disagree_on_targets`) | 1006–1159 | reads-state | FightPhase.melee_targets_for_component | preview/fight.ts | 2 | S | |
| AttackAssignmentDialog: `_apply_best_plan`, `_target_wounds_remaining`, `_carriers_across_group` | 1160–1309, 1310–…, 904–… | reads-state | damage_breakdown | ai/src/helpers/meleePlan.ts | 4 | M | Overkill-aware greedy allocator. Target order is selected first, then dict order |
| AttackAssignmentDialog: `damage_breakdown` (static), `_damage_breakdown`, `_estimate_expected_damage`, `_average_dice_notation`, `_wound_threshold`, `_wound_probability`, `_parse_stat_int` | 2515–2681, 2428–2514, 2421–2427, 2705–2733, 2734–2745, 2746–2748, 2682–2704 | **pure** | none (static) | replace with the engine melee preview (preview_attack). If kept, web/packages/model/src/forecast | 2 | M | **Second expected-damage model**, separate from RulesEngine.preview_attack (no modifiers, re-rolls or abilities). FightPhase.gd:2690 refers to a `_best_weapon_for_model` that no longer exists |
| DisembarkDialog.gd `_combat_disembark_could_apply` | 151–192 | reads-state | Measurement.MM_PER_INCH, model_to_model_distance_inches | preview/transport.ts | 2 | S | |
| PersistentEngagementOverlay.gd `_compute_engaged_unit_ids`, `_units_within`, `_bound_radius_px` | 85–118, 119–138, 139–146 | reads-state | Measurement.is_in_engagement_range_shape_aware | preview/fight.ts `engagedPairs` | 2 | S | |
| FiringDeckDialog.gd `_populate_available_weapons` | 85–125 | autoload-coupled | get_unit_weapons, is_one_shot_weapon | preview/transport.ts `firingDeckWeapons` | 2 | S | |
| Cosmetic only: BattleShockSequenceDialog `_on_roll_tick`; RollOffDialog tumble | 380–386; 318–321 | timers/frames | randi/randf | UI only | 5 | — | No rules effect |

## 3. Hidden state that must become serialisable (or be deleted)

Controller state that holds rules facts (it gets lost on save/load and differs between peers):
- **ShootingController**: `pending_targets`, `targets_committed` (L74–75), `weapon_assignments` (L76, a mirror of `phase.pending_assignments`), `assignment_history` (L77, undo stack), `_pending_auto_assigns` (L108, auto-assigns held while a stratagem window is open), `last_assigned_target_id` (L170), `_manual_assignment_made` (L97), save-window state `processing_saves_signal` (L117), `_awaiting_remote_saves` (L121), `_save_ack_received` (L123), `_shown_save_broadcast_ids` (L138).
- **MovementController**: `move_cap_inches` (L30), `drag_waypoints` (L47), `pivot_cost_paid` / `pivot_cost_inches` (L56–57; the phase also keeps `pivot_cost_applied` in move_data, so there are two sources of truth), `current_path` / `path_valid` (L163–164).
- **ChargeController**: `eligible_targets`, `selected_targets`, `charge_distance`, `awaiting_roll`, `awaiting_movement`, `last_processed_charge_roll` (L20–25), `models_to_move` (L41), `_model_origin_positions` (L45, used by the "end closer" rule), `_model_charge_paths` (L54, per-model paths that become the APPLY_CHARGE_MOVE payload).
- **FightController**: `consolidate_active` (L26), `consolidate_context_11e` (L33, the 12.08 mode/objective), `sweeping_advance_active` / `sweeping_advance_move_inches` (L42/46), `pile_in_unit_id` (L48), `original_model_positions` / `current_model_positions` (L50–51), `locked_base_contact_models` (L56), `current_model_rotations` (L65), `_fight_move_cap_cache` (L4171).
- **AllocationGroupOverlay**: `groups`, `order`, `batch_result`, `resolved`, `auto_mode` (L55–59), `_current_rolls`, `_batch_seed` (L64–65), `save_data.precision_group_choice` (set at L745–747).
- **WoundAllocationOverlay**: `rng_service` (L25), the per-wound allocation history in the summary.
- **Main**: `_current_scout_unit_id`, `_scout_model_destinations` (L119–120). **Transient `UnitStatus.DEPLOYING` written into GameState** during placement (the 6 sites in §2.5).
- **NetworkManager**: `rng_seed_counter`, `game_session_id` (L334–335, these drive every networked dice seed), `peer_to_player_map` (L29), `_pending_optimistic_actions` (L90). The manager blobs in `_attach_manager_sync` show that **MissionManager, SecondaryMissionManager, StratagemManager (usage history, active_effects), FactionAbilityManager and UnitAbilityManager hold rules state outside `GameState`**, and that `state.players` is written outside diffs (L300). Phase-instance follow-ups (`_ork11e_reactive_move`, `_ork11e_assault_disembark`, `_ork11e_followup`) are mirrored by hand.

Rule for the port: everything above that the rules read must go into `state.phase_state` (or `state.<manager>`), and must change only through actions. Pure view state (drag ghosts, hover, chips, tree rows) stays in the per-app UI store.

## 4. Sources of nondeterminism

1. **Unseeded defender dice in the UI.** `WoundAllocationOverlay.setup` uses `RulesEngine.make_rng()` (L463). AllocationGroupOverlay's `_fresh_seed` uses `make_rng().rng.randi()` (L693–696), feeding `_current_rolls` (L753) and `_batch_seed` (L754). `make_rng` (autoloads/RulesEngine.gd:624–634) calls `NetworkManager.get_next_rng_seed()`. That function returns -1 with a `push_error` on a **non-host** peer, so a remote defender's saves come from `randomize()`. In single player they are always `randomize()`, unless `RNGService.test_mode_seed` is set. Only the resulting diffs are replayable, not the dice.
2. **Seed sequence depends on UI call order.** `get_next_rng_seed` hashes a global counter (`rng_seed_counter`). Any `make_rng()` call on the host, including ones from the overlays, advances it, so seeds depend on UI flow, not on the action alone. This breaks rule 2.3.3.
3. **Dictionary-order tie-breaks.**
   - `_find_nearest_target` (ShootingController 4620–4648, strict `<`)
   - `_forecast_for` best weapon (strict `>`)
   - `_update_burn_objective_button` best burn
   - `_on_auto_fight_pressed` `eligible_targets.keys()[0]` (FightController L1688; also L1399)
   - `_apply_best_plan` target order (AttackAssignmentDialog 1166–1171)
   - `_infer_11e_targets_from_moves` (iterates `GameState.state.units`)
   
   JS objects keep insertion order with string keys, so parity needs the same insertion order.
4. **Unstable sorts.** `_pick_closest_n` (ShootingController 6243–6254) uses `sort_custom`, which is not stable in Godot. Bearers at equal distance can come out in any order.
5. **Floating-point and constants.**
   - Hard-coded 40 px/inch in Main scout (≈L4978–5023) and 3.78740157" in `_find_objective_at_world_pos`.
   - A 0.5 px touch tolerance in `_group_dest_overlaps_non_member` and `_circles_touch_within_tolerance`.
   - Pile-in "closer" by centre distance (FightController 3578–3618).
   - Positions are in px in Godot; plan rule 2.3.1 wants inches. Every px constant must be converted in one place.
   - `compute_state_hash` relies on Godot's `JSON.stringify` number printing (15 significant digits) and `String.hash`.
6. **Frames, timers and deferred calls.**
   - `_forecast_cover_cache_frame` (ShootingController L55)
   - `call_deferred("_flush_pending_auto_assigns")` / `_resync_after_held_assignments` (6633–6650)
   - The save-ack timers: `SAVE_ACK_TIMEOUT_SEC` 8.0 (L125), `_on_save_processing_timeout` (7288–7317), `_retry_save_data_broadcast` (7318–7372)
   - The NetworkManager turn timers (2994–3078) and load-sync timers (2632–2681)
   - `await get_tree().process_frame` before `overlay.setup` (ShootingController L3282)
   
   The order of dispatched ASSIGN_TARGET / APPLY_SAVES actions can depend on frame timing.
7. **Settings that change rules outcomes.**
   - `SettingsService.unit_skips_collision`: also read by MovementPhase.gd:7567, ChargePhase.gd:2992, RedeploymentPhase.gd:546 and DeploymentPhase.gd:1779.
   - The auto-allocate setting (WoundAllocationOverlay `_is_auto_allocate_enabled` 1588; AllocationGroupOverlay `_compute_auto_mode`), which picks CasualtyPreference rather than the defender's choice.
   
   Both must become action payload or explicit context, not ambient globals.
8. **Cosmetic only (safe to ignore).** `randi()` in visual node names (ShootingController 2878, MovementController 2273, Main 17380), and the dice tumbles in RollOffDialog and BattleShockSequenceDialog.

## 5. Existing tests usable as oracles

Headless GDScript (`40k/tests/`):
- Shooting preview: `tests/test_hover_forecast.gd` (compute_hover_forecast); `tests/test_defender_control.gd`; `tests/test_ai_shooting_stall.gd`.
- Movement drag budget: `tests/test_drag_ruler_budget.gd` (drag_budget_for_unit, movement_drag_budget, 40 px constant).
- Charge: `tests/test_charge_target_within_roll_11e.gd`.
- Fight: `tests/test_attack_damage_breakdown.gd` (AttackAssignmentDialog.damage_breakdown, pure); `tests/test_fight_auto_allocate_overkill_11e.gd` (_apply_best_plan); `tests/test_attached_fight_split_engagement_11e.gd`; `tests/test_fight_cancel_selection_11e.gd`; `tests/test_staged_fight_phase_flow.gd`; `tests/test_pile_in_overlap_model_id_keys.gd`; `tests/integration/test_fight_ai_attack_dialog_suppressed.gd`; `tests/unit/test_fight_owner_tracking.gd`.
- Allocation and saves (best oracles for the ALLOCATE_SAVES move): `tests/test_iss045_allocation_overlay.gd`, `tests/test_melee_defender_allocation_11e.gd`, `tests/test_fire_overwatch_15_08_11e.gd`, `tests/test_armor_saves_in_game_log.gd`, `tests/test_ai_attacker_defender_pause.gd`, `tests/test_ork_codex_fight.gd` (10 files call `resolve_allocation_batch_11e` in total); `tests/test_casualty_preference.gd`, `tests/test_oc_per_model_14_02.gd`, `tests/test_merge_916_917_interactions.gd` (CasualtyPreference); `tests/test_iss041b_resolution_11e.gd`; `tests/fixtures/attack_goldens.json` (10e, 63 cases).
- Multiplayer / authority / hash: `tests/test_iss015_mp_seed_sync.gd` and `tests/test_mp_v1_launch_fixes.gd` (compute_state_hash); `tests/test_mp_relay_json_roundtrip.gd` (sanitize/desanitize); `tests/test_dice_broadcast_sync.gd`; `tests/test_save_broadcast_reliability.gd`; `tests/integration/test_multiplayer_save_dialog_retry.gd`; `tests/test_ork_codex_shooting_reactive.gd`; `tests/mp_two_process_core_rules.py` (two-process; covers `auto_timeout`).
- Pin tests only, not behavioural: `tests/test_audit_already_done_pin.gd`, `tests/test_t005_defender_allocation_pin.gd`, `tests/test_reactive_overlay_freeze_pin.gd`, `tests/helpers/cus11e_c7_compile_check.gd`.

Windowed scenarios (`40k/tests/scenarios/`). These give UI-level evidence; their `expect_state` steps convert to engine tests.
- `sp/split_fire_per_model.json`, `sp/split_fire_move_picker.json`, `sp/split_fire_picker_populates_basket.json`, `sp/split_fire_spinbox_commit.json`, `sp/shoot_blocked_bearers_visible.json`, `sp/shoot_quick_assign_rejected_no_crash.json`, `sp/ork11e_auto_shoot_grab_it.json`.
- `sp/iss045_allocation_groups.json`, `sp/auto_allocate_wounds.json`, `sp/auto_allocate_wounds_off.json`, `sp/auto_allocate_wounds_keeps_coherency_11e.json`, `sp/fight_auto_allocate_spillover.json`.
- `sp/auto_pile_in_closest_opponents.json`, `sp/snap_to_contact_after_undo.json`, `sp/pad_charge_snap_cursor_active.json`, `sp/charge_end_phase_needs_confirm.json`, `visual/T03_drag_ruler.json`, `visual/T40_prospective_panel.json`.
- Counts of scenario JSONs that touch each surface: ShootingController 96, FightController 101, AttackAssignmentDialog 92, AllocationGroupOverlay 83, MovementController 31, ChargeController 27.

**Gaps (no test at all):** `_infer_11e_targets_from_moves`, `_is_charge_successful`, `_compute_blocked_bearer_summary` (scenario only), `_find_closest_charge_position` / auto-path, `_determine_vp_winner`, `NetworkManager._auto_deploy_remaining_units_on_timeout` / `_afk_player_for_current_phase` / `_get_end_action_for_phase`, `get_next_rng_seed`, and Main's DEPLOYING status flips. Write JS tests from the Godot code for these, or use replay bundles.

## 6. Risks

1. **The save/allocation move is the biggest parity blocker.** Until the engine rolls defender saves from the action's `rng_seed`, replay bundles must carry the client summary's `diffs` as opaque payload. Shooting, fight, Fire Overwatch and the Ork FoD intercept can then never be "hash-identical from seed". Recommendation: in Phase 2 step 4, introduce `ALLOCATE_SAVES {order, precision_choice, reroll_choices}`, resolved in the engine. Keep accepting the legacy summary-with-diffs only when replaying Godot bundles.
2. **Duplicates drift silently.** Delete the duplicates rather than port them: `get_unit_movement`, `_is_charge_successful`, `_validate_charge_position`, the pivot rule ×2, the pistol pre-check, `_determine_vp_winner`, and the phase → END action map ×2. Each UI preview must call the same engine validator the action uses.
3. **Out-of-band state writes.** Main's 6 DEPLOYING flips, DeploymentController's 4 writes, the overlays' direct GameState writes, and NetworkManager's `state.players` overwrite. If any is ported literally, it breaks plan rule 2.3.2 and undo/replay.
4. **Private phase methods used by controllers** (`_is_unit_engaged`, `_terrain_rule_keywords`, `_get_movement_terrain_penalty`, `_position_overlaps_other_models`, `_fight_base_move_cap`, `_get_burn_objective_options`, `_ork11e_fod_intercept`). These must become the public engine preview API, or Phase 5 UI work will reach into internals again.
5. **Edition forks.** About 20 `GameConstants.edition` branches sit in this UI code. The web is 11e-only, but the attack goldens are 10e. Decide whether the 10e WoundAllocationOverlay path is ported (it is only needed for golden parity) or retired.
6. **Scope estimate.** The plan's 15–20k counts more than these files hold (~10.4k span, ~5.2k code). Uninventoried leaks remain: DeploymentController (formation placement, zone/coherency checks), DisembarkController, ScoringController (3 calls), CommandController (1), VisionMapOverlay (6), IntentPainter (writes `meta` earmarks via `apply_state_changes` at L199). Those need their own inventory, or the Phase 2 estimate stays uncertain.
7. **Geometry dependencies.** Threat polygons and charge lanes use Godot `Geometry2D` polygon merge/offset. JS needs a clipper-class library and tolerance parity. Snap-to-contact and auto-path are heuristic searches: if the AI shares them, small float differences change which spot is chosen.
8. **NetworkManager's exempt list is a hand-kept rules table** (about 55 action types). If it is ported as a list, every new reactive action must be added by hand (this has already caused bugs: comments F3, AI-04, P0-58). Derive `actingPlayer` from phase_state decision fields instead.
9. **Stale comments.** FightPhase.gd:2690 refers to `AttackAssignmentDialog._best_weapon_for_model`, which no longer exists. Re-check the parity claims in comments against the code before relying on them.

## 7. Module dependency graph (port targets)

```
engine/geometry/measure        -> []
engine/geometry/clamp          -> [engine/geometry/measure]
engine/geometry/overlap        -> [engine/geometry/measure, engine/terrain]
engine/geometry/placement      -> [engine/geometry/measure, engine/geometry/overlap]
engine/geometry/polygon        -> []                                  (clipper port)
engine/terrain                 -> [engine/geometry/measure]
engine/core/decision           -> [engine/state, engine/phases/*]     (pendingDecision, awaitingPlayer)
engine/core/authority          -> [engine/core/decision, engine/state]
engine/core/endPhase           -> [engine/core/decision, engine/phases/*, engine/missions]
engine/rules/movement          -> [engine/abilities, engine/codex/orks, engine/codex/custodes]   (unitMove, pivotCost)
engine/rules/allocation11e     -> [engine/rng, engine/rules/attack, engine/rules/allocationGroups, engine/stratagems, engine/abilities, engine/rules/transport, engine/missions, engine/codex/orks]
engine/rules/allocation10e     -> [engine/rng, engine/rules/attack, engine/abilities, engine/rules/transport]   (optional)
engine/phases/shooting/assign  -> [engine/rules/attack, engine/core/decision]
engine/phases/deployment       -> [engine/geometry/overlap, engine/geometry/placement, engine/state]
engine/preview/shooting        -> [engine/rules/attack, engine/geometry/measure, engine/phases/shooting/assign]
engine/preview/movement        -> [engine/rules/movement, engine/geometry/clamp, engine/geometry/overlap, engine/terrain, engine/phases/movement]
engine/preview/charge          -> [engine/rules/charge, engine/geometry/clamp, engine/geometry/overlap, engine/geometry/placement, engine/terrain, engine/phases/charge]
engine/preview/fight           -> [engine/phases/fight, engine/rules/movement, engine/geometry/clamp, engine/geometry/placement]
engine/preview/missions        -> [engine/missions]
engine/preview/scout           -> [engine/rules/movement, engine/geometry/overlap]
engine/preview/transport       -> [engine/rules/attack, engine/geometry/measure]
engine/missions/result         -> [engine/missions]
engine/events                  -> [engine/phases/*]                   (replaces _emit_client_visual_updates)
ai/helpers/autoShoot           -> [engine/preview/shooting, engine/phases/shooting/assign]
ai/helpers/autoFight           -> [engine/preview/fight]
ai/helpers/meleePlan           -> [engine/preview/fight, engine/rules/attack]
ai/helpers/chargePlacement     -> [engine/preview/charge, engine/geometry/placement]
ai/fight/fightMoves            -> [ai/decision, engine/preview/fight]
ai/casualty                    -> [engine/geometry/measure, engine/missions]           (CasualtyPreference)
net/protocol (Phase 6)         -> [engine/core/authority, engine/core/decision, engine/state, engine/rng, engine/events]
```
