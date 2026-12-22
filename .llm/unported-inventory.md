# Unported-stub inventory: Phase 1-3 exit (Z1 completeness sweep, 2026-12-22)

**Tree:** scratch merge of the wave-6 heads: Y1 26e30120, Y4 7cf21d0, Y6 ff21353d, Y5c 3e1ea57, R1 a09425d, Y2 a3629db, Y3 8c9a03c, Z4 f513385, Z5 d588008, Z3b c1d6f8a5, Y5b 26b6772, AI4 c15da511 and Z1 5c1785cd (+ b2ee11cfc).

**Scope:** every `unported(` / `UnportedRuleError(` / `NotPortedError(` / `AiNotPortedError(` / `notPorted(` / `orkUnported(` call site under `web/packages/{engine,ai}/src`. That is 149 sites: 145 stubs and 4 generic throwers.

## How the hits were counted

- `unported()` (engine) and `NotPortedError` (ai) were patched in the scratch tree to append one JSONL record per throw. The record carries the stack; the first non-helper frame is the site.
- **Engine runs** covered all 30 recorded bundles (`replay/`, `replay-extra/`, `replay-astartes/`, `asym-1001`):
  - the full replay (`full`);
  - per-phase segments for every phase (`seg:<PHASE>`);
  - the same two passes with the recorded-missions stand-in responder (`rm-*`).
- **AI runs:** `ai-replay.ts` and `ai-replay.ts --missions`.
- **Not run:** AI1's exam harness (`test/exams.test.ts`). It lives only on `claude/w40k-ai1-shooting` and is not in any wave-6 head.
- A throw stops its replay, so a hit count means "the first stub each run reached". A stub behind a 214-hit stub may be under-counted.

## Summary

| Hits | Stub | Owner |
|---:|---|---|
| 214 | `AIPlayer._on_secondary_requires_interaction` (A Tempting Target 119 hits, Beacon 95), engine/src/phases/command/missions-port.ts:221 | AI4 |
| 36 | `get_available_actions` for SHOOTING, ai/src/driver/available.ts:66 | Y4 (needs `availableActions` on the shooting PhaseHandler) |
| 9 | `_execute_window_followup surge_move`, engine/src/phases/shooting/phase.ts:1965 | Y4 site; the Z1 helper exists, wiring patch below (+5 exact SHOOTING segments) |
| 4 | `Measurement.model_overlaps_any_wall`, engine/src/damage/transport-destruction.ts:268 | 2.2 terrain |
| 0 | every other stub site (141) | see the table |

Of the 145 stubs, 128 are 11e-relevant and 17 are 10e-only. That count excludes the 4 generic throwers: `phases/unported.ts:22`, `ai/context.ts:62`, `engine/windows/followups.ts:39` and `codex/orks/abilities.ts:485`.

## Ork stubs (Z1)

**Ported on `claude/w40k-z1-orks`** as codex helpers that a site imports:

| Ork stub | Port in `codex/orks/phases/shooting.ts` | Wiring needed |
|---|---|---|
| `_execute_window_followup reactive_normal_move / surge_move` | `startReactiveMove` | The `executeFollowup` change below goes into Y4's `phases/shooting/phase.ts`. On the scratch merge it took g25 from 7 to 9 exact SHOOTING segments, g26, g28 and g30 from 8 to 9 each, and stopped all 9 hits. |
| Big Booms concussive wave + mortal wounds | `rollBigBoomsConcussiveWave`, `bigBoomsOnAssignment`, `bigBoomsMortalWounds` (b2ee11cfc, tested in `ork-phase-code.test.ts`) | Y4 calls `bigBoomsOnAssignment` at `interactive.ts:168` and `bigBoomsMortalWounds` at `interactive.ts:1311`. |

**Ork sites that are still stubs** (0 hits in every recorded game):

- Movement (Z4 owns the executor):
  - READIED BRAWLERS assault disembark: `movement/index.ts:221,296`, `spec.ts:42`, `transports.ts:338`;
  - `ORK11E_REACTIVE_MOVE_*`: `index.ts:285,293`;
  - the reactive tail: `moves.ts:1037`;
  - Krump and Run / Scatter prompts: `reactive.ts:39,49,55`.
  Z4 uses the Z1 helpers in `codex/orks/phases/movement.ts` for these.
- Shooting (Y4 sites):
  - Throat Slittas: `phase.ts:503,828,917,1095`;
  - the human-path reactive move action: `phase.ts:712,764`;
  - Hop Splat resume: `phase.ts:1961`, `interactive.ts:219`;
  - the GUN-CRAZY `shoot` follow-up: `phase.ts:1965 (t==='shoot')`.
- Z1 guard stubs (`orkUnported` / `midAction`): these only fire when a dependency or context is not injected. The replay injects all of them.

## Wiring patch for Y4 (`phases/shooting/phase.ts` `executeFollowup`)

```diff
diff --git a/web/packages/engine/src/phases/shooting/phase.ts b/web/packages/engine/src/phases/shooting/phase.ts
index a7755415d..df170cee9 100644
--- a/web/packages/engine/src/phases/shooting/phase.ts
+++ b/web/packages/engine/src/phases/shooting/phase.ts
@@ -61,7 +61,10 @@ import { executeGrenade } from '../../stratagems/core/shooting-command.ts';
 import { applyObjectiveCheck } from '../../missions/hooks.ts';
 import { base as winBase, consumeWindowDiffs, getPendingStratagemWindow, hasPendingStratagemWindow, openStratagemWindows, setBase, windowCtx } from '../../engine/windows/index.ts';
 import type { WindowCtx, WindowEntry, WindowPhaseSpec } from '../../engine/windows/index.ts';
-import { postShotStep } from '../../codex/orks/phases/shooting.ts';
+import { postShotStep, startReactiveMove } from '../../codex/orks/phases/shooting.ts';
+import { engagementDeps } from '../../rules/targeting-deps.ts';
+import { createTargetingMemo } from '../../rules/visibility.ts';
+import { ENGAGEMENT_RANGE_INCHES } from '../../rules/movetypes/common.ts';
 import { windowHoldDeadlyDemise } from '../../engine/windows/events.ts';
 import { baseEnter, baseExit, currentPlayer, getUnit, isUnitDestroyedCheck, saveRng } from '../base.ts';
 import { unported } from '../unported.ts';
@@ -1962,7 +1965,23 @@ export const SHOOTING_WINDOW_SPEC: WindowPhaseSpec = {
   },
   executeFollowup(w, player, windowId, followup) {
     const t = gdStr(followup.type ?? '');
-    if (t === 'reactive_normal_move' || t === 'surge_move' || t === 'shoot') return unported(CODEX + ' Orks', `ShootingPhase._execute_window_followup ${t}`, `${windowId} P${player}`);
+    if (t === 'reactive_normal_move' || t === 'surge_move') {
+      // ShootingPhase._ork11e_start_reactive_move (GRAB IT / GOADED INTO ACTION / IMPETUOSITY / Vengeful Surge): codex/orks/phases/shooting.ts.
+      const sp = shootingFor(w.ctx, w.state, w.tx);
+      const env = { ctx: w.ctx, state: w.state };
+      const moveEnv = { ...env, eng: engagementDeps({ memo: createTargetingMemo(), env }) };
+      const r = startReactiveMove({ ...env, moveEnv } as never, player, t === 'surge_move' ? 'surge' : 'normal', followup, w.ctx.seats.isAi(player), () => w.ctx.seeds.make(), ENGAGEMENT_RANGE_INCHES);
+      for (const l of r.log) sp.log(l);
+      if (r.diffs.length > 0) {
+        w.tx.apply('mid_action', r.diffs);
+        w.run.syncDiffs.push(...r.diffs);
+      }
+      if (r.pending === null) return false;
+      sp.L._ork11e_followup = r.pending;
+      sp.flush();
+      return true;
+    }
+    if (t === 'shoot') return unported(CODEX + ' Orks', `ShootingPhase._execute_window_followup ${t}`, `${windowId} P${player}`);
     w.ctx.logger.error(`[StratagemWindow] unsupported followup '${t}' from window ${windowId} (P${player}) in phase ${PHASE} — no executor; effect skipped`);
     return false;
   },
```

## Every stub site, sorted by hit count

| Hits | Site | Godot function | Ed. | Owner | Where hit |
|---:|---|---|---|---|---|
| 214 | `engine/src/phases/command/missions-port.ts:221` | AIPlayer._on_secondary_requires_interaction | 11e | 4 AI (session AI4) | 23/30 full replays stop here (22 games: cf_g01 cf_g06 cf_g08 g03 g04 g06 g08 g09 g11 g12 g13 g15 g16 g18 g19 g20 g24 g25 g26 g28 g30 g32); seg COMMAND 131, SCORING 24, SCOUT 17, MOVEMENT 11, FIRST_TURN 8; missions: a_tempting_target 119, beacon 95 |
| 36 | `ai/src/driver/available.ts:66` | get_available_actions for ${PHASE_NAMES[phase] ?? phase}: ${OWNERS.get(phase) ?? '?'} (give the PhaseHandler a | 11e | phases (phase_state) | ai-replay 18 + ai-replay --missions 18 (every game reaching SHOOTING under the AI driver) |
| 9 | `engine/src/phases/shooting/phase.ts:1965` | ShootingPhase._execute_window_followup ${t} | 11e | 3 codex Orks (Y4 site, Z1 helper) | SHOOTING seg g25,g26,g28,g30 (5) + stand-in seg (4); surge_move. Z1 wiring proven: +5 exact segments |
| 4 | `engine/src/damage/transport-destruction.ts:268` | Measurement.model_overlaps_any_wall | 11e | 2.2 terrain | g27 FIGHT END_FIGHT (full, seg, stand-in full+seg) |
| 0 | `engine/src/stratagems/deps.ts:82` | RulesEngine.get_unit_weapons/get_weapon_profile | 11e | 2.1 weapons (loadout resolver in ctx) |  |
| 0 | `engine/src/phases/shooting/actions-11e.ts:68` | ActionsManager.get_startable_actions | 11e | 2.10 ActionsManager (Y1) |  |
| 0 | `engine/src/phases/shooting/actions-11e.ts:69` | ActionsManager.can_start_action | 11e | 2.10 ActionsManager (Y1) |  |
| 0 | `engine/src/phases/shooting/actions-11e.ts:70` | ActionsManager.start_action | 11e | 2.10 ActionsManager (Y1) |  |
| 0 | `engine/src/phases/shooting/actions-11e.ts:71` | ActionsManager.get_action | 11e | 2.10 ActionsManager (Y1) |  |
| 0 | `engine/src/phases/shooting/actions-11e.ts:110` | MissionManager.on_mission_action_started_11e | 11e | 2.10 MissionManager 11e (Y1) |  |
| 0 | `ai/src/context.ts:371` | SecondaryMissionManager.get_active_missions | 11e | 2.10 missions (AI ctx stub) |  |
| 0 | `ai/src/context.ts:372` | SecondaryMissionManager.get_deck_size | 11e | 2.10 missions (AI ctx stub) |  |
| 0 | `ai/src/context.ts:373` | SecondaryMissionManager.is_initialized | 11e | 2.10 missions (AI ctx stub) |  |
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
| 0 | `ai/src/context.ts:285` | RulesEngine.get_eligible_targets | 11e | 2.2 targeting (AI ctx stub) |  |
| 0 | `ai/src/context.ts:286` | RulesEngine._check_target_visibility | 11e | 2.2 targeting (AI ctx stub) |  |
| 0 | `ai/src/context.ts:287` | RulesEngine.get_unit_weapons | 11e | 2.2 targeting (AI ctx stub) |  |
| 0 | `ai/src/context.ts:288` | RulesEngine.get_weapon_profile | 11e | 2.2 targeting (AI ctx stub) |  |
| 0 | `ai/src/context.ts:289` | RulesEngine.validate_blast_targeting | 11e | 2.2 targeting (AI ctx stub) |  |
| 0 | `ai/src/context.ts:290` | RulesEngine.build_snap_assignments_11e | 11e | 2.2 targeting (AI ctx stub) |  |
| 0 | `ai/src/context.ts:291` | RulesEngine.weapon_profile_can_target | 11e | 2.2 targeting (AI ctx stub) |  |
| 0 | `ai/src/context.ts:292` | RulesEngine.is_one_shot_weapon | 11e | 2.2 targeting (AI ctx stub) |  |
| 0 | `ai/src/context.ts:293` | RulesEngine.has_fired_one_shot | 11e | 2.2 targeting (AI ctx stub) |  |
| 0 | `ai/src/context.ts:294` | RulesEngine.is_pistol_weapon | 11e | 2.2 targeting (AI ctx stub) |  |
| 0 | `ai/src/context.ts:295` | RulesEngine.is_torrent_weapon | 11e | 2.2 targeting (AI ctx stub) |  |
| 0 | `ai/src/context.ts:296` | RulesEngine.is_monster_or_vehicle | 11e | 2.2 targeting (AI ctx stub) |  |
| 0 | `ai/src/context.ts:297` | AbilityRegistry.has_ability(from_weapon(...)) | 11e | 2.2 targeting (AI ctx stub) |  |
| 0 | `ai/src/context.ts:298` | RulesEngine.get_grenade_eligible_targets | 11e | 2.2 targeting (AI ctx stub) |  |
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
| 0 | `engine/src/phases/shooting/interactive.ts:1371` | ShootingPhase._check_swift_as_the_eagle ${stratName} (legacy post-shooting move prompt) | 11e | 3 codex Custodes / Orks |  |
| 0 | `engine/src/phases/shooting/phase.ts:836` |  Custodes / Orks | 11e | 3 codex Custodes/Orks (Y4 site) |  |
| 0 | `engine/src/phases/shooting/interactive.ts:1311` | ShootingPhase._process_complete_shooting_for_unit Big Booms mortal wounds | 11e | 3 codex Orks |  |
| 0 | `engine/src/phases/shooting/interactive.ts:168` | UnitAbilityManager.roll_big_booms_concussive_wave (Big Booms) | 11e | 3 codex Orks |  |
| 0 | `engine/src/phases/shooting/interactive.ts:219` | ShootingPhase._process_confirm_targets Hop Splat window (OrkDetachments11e.hop_splat_window_entry) | 11e | 3 codex Orks |  |
| 0 | `engine/src/phases/shooting/phase.ts:1095` | CODEX + ' Orks', 'ShootingPhase._process_shoot Throat Slittas auto-resolve', unitId); | 11e | 3 codex Orks (Y4 site, Z1 helper) |  |
| 0 | `engine/src/phases/shooting/phase.ts:1961` | CODEX + ' Orks', 'ShootingPhase._ork11e_resume_after_hop_splat (Hop Splat)'), | 11e | 3 codex Orks (Y4 site, Z1 helper) |  |
| 0 | `engine/src/phases/shooting/phase.ts:503` | CODEX + ' Orks', 'ShootingPhase._get_throat_slittas_targets (Throat Slittas)', unitId); | 11e | 3 codex Orks (Y4 site, Z1 helper) |  |
| 0 | `engine/src/phases/shooting/phase.ts:712` | CODEX + ' Orks', 'ShootingPhase._ork11e_validate_reactive_move_gate (GRAB IT / GOADED INTO ACTION reactive mov | 11e | 3 codex Orks (Y4 site, Z1 helper) |  |
| 0 | `engine/src/phases/shooting/phase.ts:764` | CODEX + ' Orks', 'ShootingPhase._ork11e_process_reactive_move_action'); | 11e | 3 codex Orks (Y4 site, Z1 helper) |  |
| 0 | `engine/src/phases/shooting/phase.ts:828` | ShootingPhase._process_${type.toLowerCase()} (Throat Slittas) | 11e | 3 codex Orks (Y4 site, Z1 helper) |  |
| 0 | `engine/src/phases/shooting/phase.ts:917` | CODEX + ' Orks', 'ShootingPhase._process_select_shooter Throat Slittas prompt', unitId); | 11e | 3 codex Orks (Y4 site, Z1 helper) |  |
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
| 0 | `ai/src/context.ts:253` | Measurement.is_in_engagement_range_shape_aware (EngagementDeps, checklist 2.2 / 2.7) | 11e | R (movement / terrain movement / engagement) |  |
| 0 | `ai/src/context.ts:254` | Measurement.model_to_model_distance_inches | 11e | R (movement / terrain movement / engagement) |  |
| 0 | `ai/src/context.ts:327` | TerrainManager.can_move_through_11e | 11e | R terrain movement (AI ctx stub) |  |
| 0 | `ai/src/phases/command.ts:379` | StratagemManager.find_faction_stratagem_by_name | 11e | S (stratagems) |  |
| 0 | `ai/src/move/compute.ts:168` | SMAbilitiesC.ignores_vertical_distance (Grapnel Launchers) | 11e | U (codex / faction & unit abilities) |  |
| 0 | `ai/src/phases/command.ts:263` | SWArmyRules11e / SWDetachments11e.ai_command_action (Space Wolves Command-phase picks) | 11e | U (codex / faction & unit abilities) |  |
| 0 | `ai/src/phases/reserves.ts:529` | CustodesEnhancements.key_in_group(ARAE_SHRIKE) (_get_omni_scrambler_positions_from_snapshot) | 11e | U (codex / faction & unit abilities) |  |
| 0 | `ai/src/reactive/codex/custodes.ts:311` | CustodesCodex11e group AI for ${csv} (AI4) | 11e | U (codex / faction & unit abilities) |  |
| 0 | `ai/src/context.ts:351` | FactionAbilityManager.waaagh_melee_bonus_applies | 11e | U codex (AI ctx stub) |  |
| 0 | `ai/src/context.ts:352` | FactionAbilityManager.waaagh_effects_summary | 11e | U codex (AI ctx stub) |  |
| 0 | `ai/src/context.ts:353` | FactionAbilityManager.unit_has_detachment_charge_reroll | 11e | U codex (AI ctx stub) |  |
| 0 | `ai/src/context.ts:354` | UnitAbilityManager.get_used_once_per_battle_abilities | 11e | U codex (AI ctx stub) |  |
| 0 | `ai/src/context.ts:355` | formations codex hook ${kind} | 11e | U codex (AI ctx stub) |  |
| 0 | `ai/src/context.ts:359` | decide_window_stratagem codex rule / ka'tah pick (${windowId}: ${String(o.stratagem_id ?? '')}) | 11e | U codex (AI ctx stub) |  |
| 0 | `ai/src/context.ts:363` | AIDecisionMaker._codex_for_strat(${String(strat.id ?? '')}) | 11e | U codex (AI ctx stub) |  |
| 0 | `ai/src/context.ts:364` | codex ability offer ai_score (${sid}) | 11e | U codex (AI ctx stub) |  |
| 0 | `ai/src/reactive/codex-ai.ts:107` | ${name}.ai_decide (${sidOf(o)} in ${windowId}; AI4 codex AI module) | 11e | U codex AI (AI4) |  |
| 0 | `ai/src/reactive/codex-ai.ts:157` | CustodesKatah.ai_pick (${sidOf(o)} in ${windowId}) | 11e | U codex AI (AI4) |  |
| 0 | `ai/src/reactive/codex-ai.ts:176` | ${name}.ai_kind / ai_score (${String(get(strat, 'id', '?'))}) | 11e | U codex AI (AI4) |  |
| 0 | `ai/src/reactive/codex-ai.ts:185` | datasheet ability ai_score (${sid} in ${windowId}) | 11e | U codex AI (AI4) |  |
| 0 | `ai/src/reactive/evaluators.ts:108` | SWAbilities11e.ai_score (${str(stratId)} in ${str(get(stratEntry, 'window_id', ''))}) | 11e | U codex AI (AI4) |  |
| 0 | `ai/src/reactive/evaluators.ts:111` | SMAbilitiesA.ai_score (${str(stratId)} in ${str(get(stratEntry, 'window_id', ''))}) | 11e | U codex AI (AI4) |  |
| 0 | `ai/src/reactive/charge-fight.ts:234` | AIDecisionMaker._co_next_pick_waste_reason (FIX_CO_NEXT_PICK: live FightPhase.sequencer_11e queries) | 11e | phases (phase_state) |  |
| 0 | `ai/src/reactive/decider.ts:43` | AI decider for in-action decision kind '${request.kind}' (AI4) | 11e | phases (phase_state) |  |
| 0 | `engine/src/phases/movement/index.ts:275` | MovementPhase._validate_${type.toLowerCase()} (10e P2-88 per-move overwatch) | 10e-only | 10e |  |
| 0 | `engine/src/phases/shooting/interactive.ts:1058` | ShootingPhase._process_apply_saves 10e save summary (apply_save_damage) | 10e-only | 10e (plan §10.1) |  |
| 0 | `engine/src/phases/shooting/interactive.ts:1248` | ShootingPhase._process_apply_saves_ai_atomic 10e save summary (apply_save_damage) | 10e-only | 10e (plan §10.1) |  |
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
