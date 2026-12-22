# Unported-stub inventory: Phase 1-3 exit (Z1 completeness sweep)

## Sweep 2 (2026-12-22, after Z1 f41e35073 / 8686c0504)

**Tree:** the wave-6 scratch merge (Y1 26e30120, Y4 7cf21d0, Y6 ff21353d, Y5c 3e1ea57, R1 a09425d, Y2 a3629db, Y3 8c9a03c, Z4 f513385, Z5 d588008, Z3b c1d6f8a5, Y5b 26b6772, AI4 c15da511) plus:
- `claude/w40k-z1-orks`, which includes Y4 96842c7e;
- AI4 `claude/w40k-ai4-driver` 3f2f83ec, which includes c6ded9d;
- AI1's exam harness from `claude/w40k-ai1-shooting` 258fe4e2c: `test/exams.test.ts`, `test/support/exam-harness.ts`, `godot-exam-results.json` and the `exam_*` traces. Only these files were taken; the full branch conflicts with AI4's restructured `eval/stratagems.ts` and `phases/movement.ts`.

**Runs:**
- every bundle (30) as a full replay and as per-phase segments, each with and without the recorded-missions stand-in;
- `ai-replay.ts` with and without `--missions`;
- **AI1's exams: 16/26 pass.**

**Stub sites:** 134 (was 149); 132 after 116370537, of which 4 are generic throwers. Of the 130 stubs, 113 are 11e and 17 are 10e-only. 15 sites were removed: the Ork shooting one-offs, `model_overlaps_any_wall`, the AI Waaagh! queries and the SW command pick.

### Sorted by hits

| Hits | Site | Godot function | Owner | Where hit |
|---:|---|---|---|---|
| 214 | `engine/src/phases/command/missions-port.ts:221` | `AIPlayer._on_secondary_requires_interaction` | AI4 | **Engine-only replay only.** The CLI wires no AI, so the default responder stops when an AI seat must answer. With the stand-in or the AI driver: 0. |
| 36 | `ai/src/driver/available.ts:66` | `get_available_actions` for **FIGHT** (was SHOOTING) | Y6 | `ai-replay` 18 + `--missions` 18. Every AI game now passes SHOOTING (Y4 96842c7e) and stops at FIGHT. |
| 1 | `ai/src/context.ts:387` | `SecondaryMissionManager.is_initialized` (AI-context missions stub) | AI1 / AI4 (exam harness) | Exam sec02 (REPLACE_SECONDARY_MISSION decide). The exam harness injects no missions port. |
| 0 | the other 127 | see the table below | | |

**Stubs from sweep 1 that are no longer hit:**
- `_execute_window_followup surge_move` (9 hits): ported by Y4 38ff887 on Z1's `startReactiveMove`. The Z1 wiring patch was dropped as redundant. SHOOTING segments: 291/300 exact, up from 286.
- `Measurement.model_overlaps_any_wall` (4 hits, g27): ported by Z1 8686c0504. g27 now matches Godot through END_FIGHT, where the Repulsor's survivors are placed.
  - g27 next stops at the FIGHT→SCORING entry hash. Godot moves U_STORMBOYZ_D models 3 and 4 by about 3" at that transition, with no action, by in-place `position.x` / `position.y` writes.
  - Nothing in FightPhase `_on_phase_exit` or the Ork codex writes positions, so the owner is to be found (FIGHT exit / SCORING entry).
  - The Repulsor's END_FIGHT batch (the transport-destruction placement) matches Godot's hash.

**AI1 exam failures** (none of them a stub except sec02):
- sec02 hits the missions stub above in both checks.
- sc02:
  - "now matches: remove it from KNOWN_NOT_PORTED";
  - "graded like Godot" fails with `SeedSource: no seed available` (harness).
- Graded unlike Godot: dp01, mv04 (`ts 0 vs godot 19` scored candidates), sec01, sh01, sh02, ch01 (PASS where Godot FAILs).
- The harness is older than AI4's code; owner AI1.

### Ork stubs (Z1)

**Ported and wired at Y4's sites** (f41e35073), each matching Godot goldens from `tools/parity/export_ork_shooting_goldens.gd`, test `ork-shooting-goldens.test.ts`:

| Rule | Godot sites | Golden cases |
|---|---|---|
| Throat Slittas | `_get_throat_slittas_targets`; the SELECT_SHOOTER prompt; `_validate_` / `_process_use_` / `_process_decline_throat_slittas`; the AI atomic SHOOT auto-resolve | 12 (prompt, use, decline, AI resolve; 45 MW) |
| Big Booms | ASSIGN_TARGET wave (`rng_for_action`); COMPLETE_SHOOTING_FOR_UNIT D3 MW (GODOT DEFECT Z1-P1 kept) | 8 (4 waves, 9 units struck) |
| Hop Splat | CONFIRM_TARGETS opens `ork11e_hop_splat`; `_ork11e_resume_after_hop_splat` (declined / used) then the confirm tail | 20 (10 paused) |

**Also done:**
- GUN-CRAZY `shoot` follow-up: already ported by Y4 on Z1's `forcedShootAssignments`; nothing left.
- `Measurement.model_overlaps_any_wall` (not Ork, asked of Z1): `resolveTransportDestruction` defaults `terrainBlocks` to `phases/setup/placement.ts modelOverlapsAnyWall` on the live state's terrain.
  - Godot goldens: `tools/parity/export_transport_terrain_goldens.gd`, 96 cases on the 11e default layout. All match; the terrain decides 14 placements.
  - Test: `transport-terrain-goldens.test.ts`.

**SWIFT AS THE EAGLE / GO GET 'EM! post-shooting prompt (Custodes + Orks): ported by Z1 116370537.**
- Ported: `_check_swift_as_the_eagle` on the phase `_rng` (best of two D6 for GO GET 'EM! with `unit_counts_as_10`) and USE / DECLINE validation and processing.
- Godot goldens: the `swift` section, 24 cases, all matching.
- At 11e this prompt is unreachable in Godot:
  - the Custodes rows are window stratagems and not implemented;
  - their codex `validate` needs a target, but the check calls `can_use_stratagem` with no window and no target;
  - GO GET 'EM! has no 11e row.
- So the golden records "never offered" for the shipped data, and drives USE / DECLINE from a forced pending prompt.

**Still stubs (0 hits):**
- Movement (Z4 owns the executor; Z4 uses the Z1 helpers): READIED BRAWLERS, `ORK11E_REACTIVE_MOVE_*`, the reactive tail, Krump and Run / Scatter.

- GRAB AND BASH validation: `command/phase.ts:285` (Z2).
- The Z1 guard stubs fire only when a dependency or context is not injected.

### Every stub site, sorted by hit count (sweep 2)

| Hits | Site | Godot function | Ed. | Owner | Where hit |
|---:|---|---|---|---|---|
| 214 | `engine/src/phases/command/missions-port.ts:221` | AIPlayer._on_secondary_requires_interaction | 11e | 4 AI (session AI4) | engine-only replay (no AI wired): 23/30 full replays (22 games: cf_g01 cf_g06 cf_g08 g03 g04 g06 g08 g09 g11 g12 g13 g15 g16 g18 g19 g20 g24 g25 g26 g28 g30 g32); seg COMMAND 131, SCORING 24, SCOUT 17, MOVEMENT 11, FIRST_TURN 8. 0 with the recorded-missions stand-in / AI driver |
| 36 | `ai/src/driver/available.ts:66` | get_available_actions for ${PHASE_NAMES[phase] ?? phase}: ${OWNERS.get(phase) ?? '?'} (give the PhaseHandler a | 11e | phases (phase_state) | ai-replay 18 + --missions 18: now FIGHT (Y6 FightPhase.get_available_actions); SHOOTING passes since Y4 96842c7e |
| 1 | `ai/src/context.ts:387` | SecondaryMissionManager.is_initialized | 11e | 2.10 missions (AI ctx stub) | AI1 exam sec02 (REPLACE_SECONDARY_MISSION decide): the exam harness wires no missions port into AiContext |
| 0 | `engine/src/stratagems/deps.ts:82` | RulesEngine.get_unit_weapons/get_weapon_profile | 11e | 2.1 weapons (loadout resolver in ctx) |  |
| 0 | `engine/src/phases/shooting/actions-11e.ts:68` | ActionsManager.get_startable_actions | 11e | 2.10 ActionsManager (Y1) |  |
| 0 | `engine/src/phases/shooting/actions-11e.ts:69` | ActionsManager.can_start_action | 11e | 2.10 ActionsManager (Y1) |  |
| 0 | `engine/src/phases/shooting/actions-11e.ts:70` | ActionsManager.start_action | 11e | 2.10 ActionsManager (Y1) |  |
| 0 | `engine/src/phases/shooting/actions-11e.ts:71` | ActionsManager.get_action | 11e | 2.10 ActionsManager (Y1) |  |
| 0 | `engine/src/phases/shooting/actions-11e.ts:110` | MissionManager.on_mission_action_started_11e | 11e | 2.10 MissionManager 11e (Y1) |  |
| 0 | `ai/src/context.ts:385` | SecondaryMissionManager.get_active_missions | 11e | 2.10 missions (AI ctx stub) |  |
| 0 | `ai/src/context.ts:386` | SecondaryMissionManager.get_deck_size | 11e | 2.10 missions (AI ctx stub) |  |
| 0 | `engine/src/phases/command/missions-port.ts:127` | SecondaryMissionManager.${name} | 11e | 2.10 missions (Y1) |  |
| 0 | `engine/src/phases/command/missions-port.ts:128` | MissionManager.${name} | 11e | 2.10 missions (Y1) |  |
| 0 | `engine/src/phases/command/missions-port.ts:148` | SecondaryMissionData.get_mission_by_id | 11e | 2.10 missions (Y1) |  |
| 0 | `engine/src/stratagems/live-rules.ts:77` | MissionManager.find_nearest_controlled_objective | 11e | 2.10 missions (Y1) |  |
| 0 | `engine/src/stratagems/live-rules.ts:78` | MissionManager.lock_objective_via_stratagem | 11e | 2.10 missions (Y1) |  |
| 0 | `engine/src/codex/custodes/common.ts:262` | CommandPhase._get_effective_leadership / _has_battle_shock_immunity | 11e | 2.11 Command phase (session Y2) |  |
| 0 | `engine/src/phases/movement/spec.ts:25` | MovementPhase._process_disembark_unit_after_windows | 11e | 2.12 transports (disembark after windows) |  |
| 0 | `engine/src/phases/movement/end.ts:294` | MovementPhase._resolve_snap_shooting_followup human defender (resolve_shoot_until_wounds + APPLY_SAVES) | 11e | 2.13 shooting (Y4) / 2.4 ALLOCATE_SAVES |  |
| 0 | `engine/src/phases/movement/end.ts:438` | MovementPhase._process_snap_apply_saves (human defender FIRE OVERWATCH saves) | 11e | 2.13 shooting (Y4) / 2.4 ALLOCATE_SAVES |  |
| 0 | `engine/src/phases/fight/runtime.ts:178` | RulesEngine loadout resolver | 11e | 2.15 fight (context) |  |
| 0 | `engine/src/stratagems/deps.ts:78` | RulesEngine.is_unit_engaged | 11e | 2.2 targeting |  |
| 0 | `engine/src/stratagems/deps.ts:79` | RulesEngine.check_units_in_engagement_range | 11e | 2.2 targeting |  |
| 0 | `engine/src/stratagems/deps.ts:80` | RulesEngine.is_target_within_range_inches | 11e | 2.2 targeting |  |
| 0 | `engine/src/stratagems/deps.ts:81` | RulesEngine.snap_shooting_targets_11e | 11e | 2.2 targeting |  |
| 0 | `engine/src/stratagems/deps.ts:83` | TerrainManager.model_visible_11e | 11e | 2.2 targeting |  |
| 0 | `ai/src/context.ts:298` | RulesEngine.get_eligible_targets | 11e | 2.2 targeting (AI ctx stub) |  |
| 0 | `ai/src/context.ts:299` | RulesEngine._check_target_visibility | 11e | 2.2 targeting (AI ctx stub) |  |
| 0 | `ai/src/context.ts:300` | RulesEngine.get_unit_weapons | 11e | 2.2 targeting (AI ctx stub) |  |
| 0 | `ai/src/context.ts:301` | RulesEngine.get_weapon_profile | 11e | 2.2 targeting (AI ctx stub) |  |
| 0 | `ai/src/context.ts:302` | RulesEngine.validate_blast_targeting | 11e | 2.2 targeting (AI ctx stub) |  |
| 0 | `ai/src/context.ts:303` | RulesEngine.build_snap_assignments_11e | 11e | 2.2 targeting (AI ctx stub) |  |
| 0 | `ai/src/context.ts:304` | RulesEngine.weapon_profile_can_target | 11e | 2.2 targeting (AI ctx stub) |  |
| 0 | `ai/src/context.ts:305` | RulesEngine.is_one_shot_weapon | 11e | 2.2 targeting (AI ctx stub) |  |
| 0 | `ai/src/context.ts:306` | RulesEngine.has_fired_one_shot | 11e | 2.2 targeting (AI ctx stub) |  |
| 0 | `ai/src/context.ts:307` | RulesEngine.is_pistol_weapon | 11e | 2.2 targeting (AI ctx stub) |  |
| 0 | `ai/src/context.ts:308` | RulesEngine.is_torrent_weapon | 11e | 2.2 targeting (AI ctx stub) |  |
| 0 | `ai/src/context.ts:309` | RulesEngine.is_monster_or_vehicle | 11e | 2.2 targeting (AI ctx stub) |  |
| 0 | `ai/src/context.ts:310` | AbilityRegistry.has_ability(from_weapon(...)) | 11e | 2.2 targeting (AI ctx stub) |  |
| 0 | `ai/src/context.ts:311` | RulesEngine.get_grenade_eligible_targets | 11e | 2.2 targeting (AI ctx stub) |  |
| 0 | `engine/src/rules/default-deps.ts:34` | RulesEngine.check_units_in_engagement_range | 11e | 2.2 targeting (default EngagementDeps) |  |
| 0 | `engine/src/rules/default-deps.ts:35` | RulesEngine.is_unit_engaged | 11e | 2.2 targeting (default EngagementDeps) |  |
| 0 | `engine/src/rules/default-deps.ts:36` | RulesEngine.is_unit_unengaged | 11e | 2.2 targeting (default EngagementDeps) |  |
| 0 | `engine/src/rules/default-deps.ts:37` | RulesEngine.is_target_within_range_inches | 11e | 2.2 targeting (default EngagementDeps) |  |
| 0 | `engine/src/rules/default-deps.ts:38` | RulesEngine._has_los_to_target_unit | 11e | 2.2 targeting (default EngagementDeps) |  |
| 0 | `engine/src/stratagems/deps.ts:89` | MissionManager.find_nearest_controlled_objective | 11e | 2.3 missions |  |
| 0 | `engine/src/stratagems/deps.ts:90` | MissionManager.lock_objective_via_stratagem | 11e | 2.3 missions |  |
| 0 | `engine/src/stratagems/apply.ts:136` | StratagemManager._apply_ork_sweep_effects CRUSHING IMPACT (resolve_krunchin_descent second roll) | 11e | 2.4 allocation/damage |  |
| 0 | `engine/src/stratagems/deps.ts:85` | RulesEngine.apply_mortal_wounds | 11e | 2.4 allocation/damage |  |
| 0 | `engine/src/stratagems/deps.ts:86` | RulesEngine.resolve_explosives_11e | 11e | 2.4 allocation/damage |  |
| 0 | `engine/src/stratagems/deps.ts:87` | RulesEngine.resolve_crushing_impact_11e | 11e | 2.4 allocation/damage |  |
| 0 | `engine/src/phases/movement/end.ts:321` | MovementPhase._snap_finish post-save [HAZARDOUS] (interactive path only) | 11e | 2.4 damage |  |
| 0 | `engine/src/engine/windows/events.ts:233` | RulesEngine.resolve_deadly_demise | 11e | 2.5 deadly demise (damage) |  |
| 0 | `engine/src/stratagems/deps.ts:88` | RulesEngine.resolve_overwatch_shooting | 11e | 2.6 attack pipeline |  |
| 0 | `engine/src/attack/faction.ts:254` | FactionAbilityManager.check_here_be_loot_sustained_hits | 11e | 2.8 FactionAbilityManager |  |
| 0 | `engine/src/attack/faction.ts:260` | FactionAbilityManager.check_bash_and_grab_reroll_wounds | 11e | 2.8 FactionAbilityManager |  |
| 0 | `engine/src/phases/base.ts:148` | BasePhase.enter_phase phase_start_entries | 11e | 2.8 event windows |  |
| 0 | `engine/src/stratagems/deps.ts:84` | RulesEngine.make_rng (inject ctx.stratagemRules.make_rng from ctx.seeds) | 11e | 2.8 stratagem dice |  |
| 0 | `engine/src/phases/fight/flow.ts:1458` | CustodesAbilities.sweeping_advance_candidates | 11e | 3 Codex: Adeptus Custodes |  |
| 0 | `engine/src/phases/movement/index.ts:221` | MovementPhase._ork11e_followup_gate (READIED BRAWLERS assault disembark) | 11e | 3 Codex: Orks (Z1/Z4) |  |
| 0 | `engine/src/phases/movement/index.ts:285` | MovementPhase ${type} | 11e | 3 Codex: Orks (Z1/Z4) |  |
| 0 | `engine/src/phases/movement/index.ts:293` | MovementPhase ${type} | 11e | 3 Codex: Orks (Z1/Z4) |  |
| 0 | `engine/src/phases/movement/index.ts:296` | MovementPhase._validate_skip_assault_disembark | 11e | 3 Codex: Orks (Z1/Z4) |  |
| 0 | `engine/src/phases/movement/moves.ts:1037` | MovementPhase._process_confirm_unit_move reactive tail (${gdStr(md.reactive_source ?? '')}) | 11e | 3 Codex: Orks (Z1/Z4) |  |
| 0 | `engine/src/phases/movement/reactive.ts:39` | MovementPhase._check_krump_and_run_opportunity (${candidate}) | 11e | 3 Codex: Orks (Z1/Z4) |  |
| 0 | `engine/src/phases/movement/reactive.ts:49` | MovementPhase._check_scatter_opportunity (${candidate}) | 11e | 3 Codex: Orks (Z1/Z4) |  |
| 0 | `engine/src/phases/movement/reactive.ts:55` | MovementPhase._check_scatter_opportunity (Scatter!) | 11e | 3 Codex: Orks (Z1/Z4) |  |
| 0 | `engine/src/phases/movement/spec.ts:42` | MovementPhase._ork11e_begin_assault_disembark | 11e | 3 Codex: Orks (Z1/Z4) |  |
| 0 | `engine/src/phases/movement/transports.ts:338` | MovementPhase._ork11e_after_assault_disembark (READIED BRAWLERS) | 11e | 3 Codex: Orks (Z1/Z4) |  |
| 0 | `engine/src/phases/command/phase.ts:285` | CommandPhase._validate_use_stratagem GRAB AND BASH | 11e | 3 Codex: Orks (Z2) stratagems |  |
| 0 | `engine/src/phases/fight/codex-sites.ts:75` | SMCodexAMovement.fight_move_action | 11e | 3 Codex: Space Marines (Z5) |  |
| 0 | `engine/src/phases/fight/codex-sites.ts:96` | SMCodexAMovement.fight_move_start | 11e | 3 Codex: Space Marines (Z5) |  |
| 0 | `engine/src/attack/faction.ts:609` | CustodesDetachments.magna_pick_index | 11e | 3 codex |  |
| 0 | `engine/src/phases/command/phase.ts:629` | CommandPhase.validate_action ${type} | 11e | 3 codex (Command-phase codex actions) |  |
| 0 | `engine/src/phases/command/phase.ts:683` | CommandPhase.process_action ${type} | 11e | 3 codex (Command-phase codex actions) |  |
| 0 | `engine/src/codex/dispatcher.ts:136` | ${g.name}.${String(fn)} | 11e | 3 codex dispatcher (per codex) |  |
| 0 | `engine/src/codex/orks/abilities-helpers.ts:405` | OrkAbilities11e._madcap_effect | 11e | 3.2 Orks (Z1) |  |
| 0 | `engine/src/codex/orks/army-rules.ts:80` | OrkArmyRules11e (in-place FactionAbilityManager write) | 11e | 3.2 Orks (Z1) |  |
| 0 | `engine/src/codex/orks/detachments.ts:186` | OrkDetachments11e dependency not injected (setOrkDetachmentsDeps) | 11e | 3.2 Orks (Z1) |  |
| 0 | `engine/src/codex/orks/detachments.ts:466` | OrkDetachments11e.strength_bonus | 11e | 3.2 Orks (Z1) |  |
| 0 | `engine/src/codex/orks/enhancements.ts:1287` | OrkEnhancements11e._surly_end_of_phase | 11e | 3.2 Orks (Z1) |  |
| 0 | `engine/src/codex/orks/enhancements.ts:342` | OrkEnhancements11e.codex_records | 11e | 3.2 Orks (Z1) |  |
| 0 | `engine/src/codex/orks/enhancements.ts:976` | OrkEnhancements11e.use | 11e | 3.2 Orks (Z1) |  |
| 0 | `engine/src/codex/orks/stratagems/deps.ts:168` | RulesEngine.get_unit_weapons / get_unit_melee_weapons | 11e | 3.2 Orks (Z1) |  |
| 0 | `engine/src/codex/custodes/stratagems/deps.ts:71` | no loadout resolver in ctx.data.loadout (or a setCustodesStratagemDeps override) | 11e | 3.3 Custodes stratagems |  |
| 0 | `engine/src/codex/astartes/common.ts:67` | SWCommon weapon queries | 11e | 3.5 Astartes |  |
| 0 | `engine/src/engine/windows/queue.ts:128` | AIDecisionMaker.decide_window_stratagem (set ctx.windowDecider) | 11e | 4 AI |  |
| 0 | `ai/src/decide.ts:261` | AIDecisionMaker._decide_<phase> | 11e | 4 AI (per phase plugin) |  |
| 0 | `engine/src/phases/setup/formations.ts:389` | FormationsPhase._validate_sm11e_formation_grant (SMAbilitiesC.formation_block_reason) | 11e | Phase 3 codex (Space Marines) |  |
| 0 | `engine/src/phases/setup/formations.ts:381` | FormationsPhase._validate_sw11e_split_unit (SWAbilities11e.split_block_reason) | 11e | Phase 3 codex (Space Wolves) |  |
| 0 | `ai/src/context.ts:254` | Measurement.is_in_engagement_range_shape_aware (EngagementDeps, checklist 2.2 / 2.7) | 11e | R (movement / terrain movement / engagement) |  |
| 0 | `ai/src/context.ts:255` | Measurement.model_to_model_distance_inches | 11e | R (movement / terrain movement / engagement) |  |
| 0 | `ai/src/context.ts:340` | TerrainManager.can_move_through_11e | 11e | R terrain movement (AI ctx stub) |  |
| 0 | `ai/src/phases/command.ts:384` | StratagemManager.find_faction_stratagem_by_name | 11e | S (stratagems) |  |
| 0 | `ai/src/move/compute.ts:168` | SMAbilitiesC.ignores_vertical_distance (Grapnel Launchers) | 11e | U (codex / faction & unit abilities) |  |
| 0 | `ai/src/phases/reserves.ts:529` | CustodesEnhancements.key_in_group(ARAE_SHRIKE) (_get_omni_scrambler_positions_from_snapshot) | 11e | U (codex / faction & unit abilities) |  |
| 0 | `ai/src/reactive/codex/custodes.ts:311` | CustodesCodex11e group AI for ${csv} (AI4) | 11e | U (codex / faction & unit abilities) |  |
| 0 | `ai/src/context.ts:367` | FactionAbilityManager.unit_has_detachment_charge_reroll | 11e | U codex (AI ctx stub) |  |
| 0 | `ai/src/context.ts:368` | UnitAbilityManager.get_used_once_per_battle_abilities | 11e | U codex (AI ctx stub) |  |
| 0 | `ai/src/context.ts:369` | formations codex hook ${kind} | 11e | U codex (AI ctx stub) |  |
| 0 | `ai/src/context.ts:373` | decide_window_stratagem codex rule / ka'tah pick (${windowId}: ${String(o.stratagem_id ?? '')}) | 11e | U codex (AI ctx stub) |  |
| 0 | `ai/src/context.ts:377` | AIDecisionMaker._codex_for_strat(${String(strat.id ?? '')}) | 11e | U codex (AI ctx stub) |  |
| 0 | `ai/src/context.ts:378` | codex ability offer ai_score (${sid}) | 11e | U codex (AI ctx stub) |  |
| 0 | `ai/src/reactive/codex-ai.ts:107` | ${name}.ai_decide (${sidOf(o)} in ${windowId}; AI4 codex AI module) | 11e | U codex AI (AI4) |  |
| 0 | `ai/src/reactive/codex-ai.ts:157` | CustodesKatah.ai_pick (${sidOf(o)} in ${windowId}) | 11e | U codex AI (AI4) |  |
| 0 | `ai/src/reactive/codex-ai.ts:176` | ${name}.ai_kind / ai_score (${String(get(strat, 'id', '?'))}) | 11e | U codex AI (AI4) |  |
| 0 | `ai/src/reactive/codex-ai.ts:185` | datasheet ability ai_score (${sid} in ${windowId}) | 11e | U codex AI (AI4) |  |
| 0 | `ai/src/reactive/evaluators.ts:108` | SWAbilities11e.ai_score (${str(stratId)} in ${str(get(stratEntry, 'window_id', ''))}) | 11e | U codex AI (AI4) |  |
| 0 | `ai/src/reactive/evaluators.ts:111` | SMAbilitiesA.ai_score (${str(stratId)} in ${str(get(stratEntry, 'window_id', ''))}) | 11e | U codex AI (AI4) |  |
| 0 | `ai/src/reactive/charge-fight.ts:234` | AIDecisionMaker._co_next_pick_waste_reason (FIX_CO_NEXT_PICK: live FightPhase.sequencer_11e queries) | 11e | phases (phase_state) |  |
| 0 | `ai/src/reactive/decider.ts:43` | AI decider for in-action decision kind '${request.kind}' (AI4) | 11e | phases (phase_state) |  |
| 0 | `engine/src/phases/movement/index.ts:275` | MovementPhase._validate_${type.toLowerCase()} (10e P2-88 per-move overwatch) | 10e-only | 10e |  |
| 0 | `engine/src/phases/shooting/interactive.ts:1068` | ShootingPhase._process_apply_saves 10e save summary (apply_save_damage) | 10e-only | 10e (plan §10.1) |  |
| 0 | `engine/src/phases/shooting/interactive.ts:1258` | ShootingPhase._process_apply_saves_ai_atomic 10e save summary (apply_save_damage) | 10e-only | 10e (plan §10.1) |  |
| 0 | `engine/src/phases/charge/phase.ts:376` | ChargePhase._validate_use_fire_overwatch (10e Charge-phase FIRE OVERWATCH) | 10e-only | 10e only (plan §10.1) |  |
| 0 | `engine/src/phases/charge/phase.ts:452` | ChargePhase._process_use_fire_overwatch (10e Charge-phase FIRE OVERWATCH: RulesEngine.resolve_shoot with overw | 10e-only | 10e only (plan §10.1) |  |
| 0 | `engine/src/phases/shooting/actions-11e.ts:111` | MissionManager.get_burnable_objectives_for_unit | 10e-only | 2.10 10e mission actions (GODOT DEFECT, no impl) |  |
| 0 | `engine/src/phases/shooting/actions-11e.ts:112` | MissionManager.register_burn_action | 10e-only | 2.10 10e mission actions (GODOT DEFECT, no impl) |  |
| 0 | `engine/src/phases/shooting/actions-11e.ts:113` | MissionManager.get_ritual_objectives_for_unit | 10e-only | 2.10 10e mission actions (GODOT DEFECT, no impl) |  |
| 0 | `engine/src/phases/shooting/actions-11e.ts:114` | MissionManager.register_ritual_action | 10e-only | 2.10 10e mission actions (GODOT DEFECT, no impl) |  |
| 0 | `engine/src/phases/shooting/actions-11e.ts:115` | MissionManager.get_terraformable_objectives_for_unit | 10e-only | 2.10 10e mission actions (GODOT DEFECT, no impl) |  |
| 0 | `engine/src/phases/shooting/actions-11e.ts:116` | MissionManager.register_terraform_action | 10e-only | 2.10 10e mission actions (GODOT DEFECT, no impl) |  |
| 0 | `engine/src/abilities/faction.ts:186` | _clear_doctrine_effects (10e Combat Doctrines) | 10e-only | 2.8 10e FactionAbilityManager |  |
| 0 | `engine/src/abilities/faction.ts:188` | Freebooter Krew loot objective / Bionik Workshop (10e) | 10e-only | 2.8 10e FactionAbilityManager |  |
| 0 | `engine/src/abilities/faction.ts:190` | _clear_taktik_effects (10e Taktiks) | 10e-only | 2.8 10e FactionAbilityManager |  |
| 0 | `engine/src/stratagems/apply.ts:150` | StratagemManager._apply_ork_sweep_effects ${key} | 10e-only | 2.8 10e Ork detachment sweep (11e only) |  |
| 0 | `engine/src/stratagems/apply.ts:146` | StratagemManager._apply_stratagem_effects ${key} | 10e-only | 2.8 10e name-keyed stratagems (11e only) |  |
| 0 | `engine/src/stratagems/apply.ts:223` | StratagemManager._clear_stratagem_flags ${key} | 10e-only | 2.8 10e name-keyed stratagems (11e only) |  |

---

## Sweep 1 (2026-12-22, wave-6 heads + Z1 5c1785cd): superseded

Hits then:
- 214: `missions-port.ts:221`
- 36: `available.ts:66` (SHOOTING)
- 9: `shooting/phase.ts:1965` (`surge_move`)
- 4: `transport-destruction.ts:268` (g27)
- 0: all others (149 sites)

The exams were not run (not in any wave-6 head).
