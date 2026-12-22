# @w40k/ai

Port of the Godot AI (`40k/scripts/AIDecisionMaker.gd`, `AIAbilityAnalyzer.gd`, `autoloads/AIPlayer.gd` state).
Plan: `.llm/web-migration-plan.md` §4 Phase 4; inventory: `.llm/port-inventory/ai.md`. Pure TS, no DOM, no timers, no file IO in `src/`.

| Module | Godot source | Oracle (40k/tools/parity/…) |
|---|---|---|
| `params.defaults.ts` (GENERATED: `npm run gen:params`, `--check` in tests) | every numeric `const` + every `get_param` name/default of AIDecisionMaker.gd | `export_ai_params_goldens.gd` (const map by reflection) |
| `params.ts` | config layers, profiles, rule DSL, `get_param` / `get_param_int` (keeps the first-profile `_get_base_param_value` bug) | same, 12 resolver scenarios |
| `memory.ts`, `memory-map.ts` | every static of AIDecisionMaker + AIPlayer fields; reset sets; suggest snapshot contract | same (which fields each reset clears) |
| `rng.ts` | M2 AI noise stream (`set_ai_seed`, `ai_randf/randi/shuffle`, suggest preview seed) | same |
| `records.ts` | thinking steps, decision records, term ledger | — (via resolver scenarios) |
| `data.ts` (+ `scripts/build-data.ts`, `npm run gen:data`) | `40k/data/ai_config.json`, `ai_profiles/`, `ai_plans/` | generator `--check` |
| `eval/abilities.ts` | AIAbilityAnalyzer.gd | `export_ai_abilities_goldens.gd` (17 armies, 1,620 queries) |
| `eval/damage.ts` | `_estimate_weapon_damage`, `_estimate_melee_damage` + helpers | `export_ai_damage_goldens.gd` (50,200 estimates) |
| `f32math.ts` | glibc 2.39 `atan2f` (Vector2.angle) | `scripts/gen-libm-atan2f.py` (libm via ctypes) |
| `context.ts` | the 24 late-bound autoload getters → injected `AiContext` (Measurement, GameState, MissionManager over engine queries; RulesEngine / TerrainManager / StratagemManager / codex / secondary deck as throwing `NotPortedError` stubs naming the owner: O, R, S, U) | through the tests below |
| `util.ts`, `eval/strategy.ts` | board / formation / collision helpers (:24370-25839), round strategy, army archetype, tempo | through the tests below |
| `eval/objectives.ts` | `_evaluate_all_objectives` (8912-9420) + objective helpers (13093-13572) + VP price (22982-23140) | `export_ai_setup_goldens.gd` (objectives) |
| `plans/{validate,match,consume}.ts` | PlanValidator, PlanManager match, plan consumption (667-1427); shipped plans + `planEnv` (zones, layout ids, plan armies) are generated data | `export_ai_setup_goldens.gd` (plans) + the g09 replay (auto-matched plan) |
| `phases/{deployment,formations,scout,rolloff}.ts`, `decide.ts` | the setup-phase deciders (4223-6345) and `decide()` for FORMATIONS / DEPLOYMENT / REDEPLOYMENT / SCOUT / ROLL_OFF / FIRST_TURN_ROLLOFF (other phases throw `AiNotPortedError`) | replay bundles (`test/setup-oracle.test.ts`) + `export_ai_setup_goldens.gd` (formations, scout) |
| `driver/deploy-fallback.ts` | AIPlayer `_handle_failed_deployment` / `_fallback_to_reserves` (3859-4020) | replay bundles |
| `phases/shooting.ts`, `phases/shooting-actions.ts` | `_decide_shooting` (16443-16915) with `_emit_shooting_records`, `_build_shoot_order`; secondary / burn / ritual / terraform actions (23843-24069) | Godot AI decision traces (`test/shooting-oracle.test.ts`) |
| `eval/shooting.ts` | focus-fire plan (17086), target value (17705), marginal value (17956), greedy fallback + `_score_shooting_target` (18159, 25399), AIR-2 sanitiser + targeting wrappers (316-490), A1 alternatives, Hidden F002/F003 (28560-28700) | same |
| `eval/stratagems.ts` | `evaluate_grenade_usage` (25847), `evaluate_proactive_faction_stratagems` (26321; the named faction heuristics `_score_faction_stratagem_use` stop with NotPortedError U) | same |
| `reactive/window-stratagem.ts` | re-exports AI4's `decide_window_stratagem` / FIRE OVERWATCH 11e (`reactive/window.ts`) and `evaluate_fire_overwatch` (`reactive/evaluators.ts`) for the shooting slice — one copy each | same + AI4's window oracle |
| `ports/engine-ports.ts` | RulesEngine / StratagemManager / 13.09 Hidden queries over the engine (`createAiContext({loadout})`) | through the tests above |
| `phases/movement.ts`, `phases/movement-plugin.ts` | `_decide_movement` / `_select_movement_action` / move order (6788-7745); the MOVEMENT plug-in (driver follow-ups + failure handlers) | movement oracle (below) |
| `eval/assignment.ts` | `_assign_units_to_objectives` + keeper release, race, chase gate (9427-12020, 2969-3135) | movement oracle (`_ai_assignment` compared key by key) |
| `eval/turn-plan.ts` | phase plan (charge intents, lock targets), movement intents, `_finalize_movement_decision` (3795-4227) | movement oracle |
| `move/compute.ts`, `move/collision.ts`, `move/screening.ts` | movement planner (`_compute_movement_toward_target`, doglegs, terrain blocking, collision / formation moves, screens / denial / corridor positions) (14237-16442) | movement oracle (destinations bit-exact, dict order = staging order) |
| `eval/threat.ts`, `eval/awareness.ts`, `eval/shoot-range.ts`, `eval/advance.ts` | threat zones / safer position / hidden / overwatch exposure; primary + secondary awareness; heavy / half-range / firing position / hold-for-shooting; advance odds and long trips | movement oracle |
| `phases/engaged.ts`, `phases/reserves.ts`, `phases/disembark.ts`, `phases/movement-reactive.ts` | engaged units + fall back; reserves arrival / deep strike; transport disembark; Rapid Ingress + Advance re-roll evaluation | movement oracle (fall back, 80 reinforcements, 29 Rapid Ingress); disembark not reached by any bundle |
| `eval/stratagems.ts` | `evaluate_proactive_faction_stratagems` + `_score_faction_stratagem_use` + battle-shock flip value (26305-26753) | movement oracle (Custodes games) |
| `driver/movement.ts`, `driver/reinforcement-fallback.ts` | AIPlayer movement execution: STAGE / CONFIRM, RESET + re-begin at 75/50/25%, Desperate Escape, Advance re-plan for the real cap, phase-change skip-list resets; `_handle_failed_reinforcement` | movement oracle staging level |
| `phases/charge.ts`, `move/charge-move.ts` (AI2) | CHARGE decider: declare / skip, multi-target sets, coordination, post-roll target selection, charge move placement (`_compute_charge_move`) | `export_ai_charge_fight_goldens.gd` (`test/cf-decision-oracle.test.ts`) + every recorded APPLY_CHARGE_MOVE (`test/charge-move-oracle.test.ts`) |
| `phases/fight.ts`, `phases/fight-ports.ts`, `move/{pile-in,consolidate,fight-move-common}.ts` (AI2) | FIGHT decider: fighter selection / order plan, melee target + weapon assignment, pile-in, consolidation, sweeping advance, acrobatic escape | same + `test/fight-unit.test.ts` |
| `phases/fight-auto-assign.ts` (AI2) | FightPhase.gd:2476-2762 auto-assign fill-ins (pure functions the fight phase can call) | `test/fight-auto-assign.test.ts` |
| `reactive/charge-fight.ts` (AI2) | evaluate_heroic_intervention / tank_shock / counter_offensive / epic_challenge / fire_overwatch / command_reroll_charge | `export_ai_charge_fight_goldens.gd` (reactive calls) |
| `eval/melee.ts`, `eval/cf-geometry.ts` (AI2) | shared charge / fight helpers; Measurement / TerrainManager queries over engine geometry | through the tests above |

Setup-phase oracle (`test/setup-oracle.test.ts`): every deployment / reserves / first-turn roll-off action of the 18 committed replay bundles (web/packages/engine/test/fixtures/replay: 4 codex-free, 14 Orks/Custodes) is reproduced bit-exact by `decide()` + the driver's failed-deployment chain on the recorded state, with one AI RNG stream seeded from `seed.ai_seed`. Formations and scout are never reached by those predeploy games, so `export_ai_setup_goldens.gd` drives Godot's real functions on the bundles' states:

```bash
godot --headless --path 40k -s tools/parity/export_ai_setup_goldens.gd -- \
    --bundles=$PWD/web/packages/engine/test/fixtures/replay --out=/abs/godot-ai-setup.json
gzip -9 -n -c /abs/godot-ai-setup.json > web/packages/ai/test/fixtures/godot-ai-setup.json.gz
```

Charge / fight oracle (`test/cf-decision-oracle.test.ts`): `export_ai_charge_fight_goldens.gd` re-runs every CHARGE / FIGHT stretch of the bundles through Godot's phases and AI and records, per decision, the phase's available actions, the acting player, the AI statics before `decide()`, Godot's decision and AIPlayer's failure routing. Codex-free (4 bundles): 1111/1111 decisions bit-exact, with memory injected or carried (statics equal before every decision). Codex (14 bundles, `test/cf-decision-oracle-codex.test.ts`): 4678/4678 bit-exact in both memory modes (fight-phase faction stratagems through `eval/stratagems.ts`, ability re-rolls through `driver/reactive.ts`).

```bash
godot --headless --path 40k -s tools/parity/export_ai_charge_fight_goldens.gd -- \
    --bundles=$PWD/web/packages/engine/test/fixtures/replay --only=cf_ --out=/abs/cf.json --allow-dirty   # --only=g for the codex bundles
gzip -9 -n -c /abs/cf.json > web/packages/ai/test/fixtures/godot-ai-charge-fight.json.gz
```

Shooting-phase oracle (`test/shooting-oracle.test.ts`, session AI1): `40k/tools/parity/export_ai_decision_trace.gd` re-plays a bundle's game with a recording seat decision maker (`ai_trace_dm.gd`, which delegates every call to AIDecisionMaker unchanged; the re-played games end with the bundles' action counts) and writes every call into the decision maker: its inputs (phase, player, `available_actions` / window offers / ctx), Godot's answer, the AI memory before the call and — when the state is not the bundle's last recorded point (phase-enter writes, windows opened mid-transition) — the snapshot. `scripts/slim-ai-trace.ts` keeps the SHOOTING decide rows and the window / reactive rows (`test/fixtures/godot-ai-trace/`). The harness (`test/support/ai-trace-oracle.ts`) rebuilds the state by a diff-only replay of the bundle (hash-checked at every step), restores Godot's memory (per call, or per phase segment carrying the TS memory) and compares the TS decision with Godot's answer and with the bundle's recorded action. 2026-12-22: **1630 / 1630 calls bit-exact over all 18 recorded games**. Codex-free (4): 235 (SHOOT 129, SKIP_UNIT 18, END_SHOOTING 40, USE_GRENADE_STRATAGEM 7, PERFORM_SECONDARY_ACTION 7, FIRE OVERWATCH windows 16 used / 18 declined), both memory modes, AI RNG state carried unchanged (shooting draws nothing). Orks / Custodes (14, slimmed `--windows=phase`): 1395 (SHOOT 578, SKIP_UNIT 63, END_SHOOTING 133, GRENADE 17, SECONDARY_ACTION 29; windows: ka'tah SALVUS 51, DAKKASTORM 17, FIRE OVERWATCH 28, declines 479). Exams sh02 and aspirational sh01 (the two of the 13 AI exams that run the shooting phase): decide rows match, exam assertions hold on the TS records (Godot passes sh01 today). After the AI4 merge the window answers and the codex window AI (ka'tah, OrkCodexShooting, Custodes abilities) are AI4's single copies (`reactive/window.ts`, `reactive/codex/*`); this oracle runs on them.

```bash
export PATH="$HOME/bin:$PATH"; cd 40k   # clean tree; codex-free fixtures copied to user://saves (tools/parity/run_batch.sh does it)
godot --headless --path . -s tools/parity/export_ai_decision_trace.gd -- <the bundle's --ai-benchmark --bench-* flags> --trace-out=/abs/g.trace.json
godot --headless --path . -s tools/parity/export_ai_decision_trace.gd -- --ai-benchmark --exam=res://tests/exams/sh02_shooting_weighs_alternatives.json --exam-out=test_results/exams/sh02.json --trace-snapshot-always --trace-out=/abs/exam_sh02_shooting_weighs_alternatives.trace.json
cd ../web/packages/ai && node scripts/slim-ai-trace.ts [--windows=phase] /abs/g.trace.json test/fixtures/godot-ai-trace/<bundle id>.json.gz   # --windows=phase for codex games
```

Not validated yet: formations on Godot's own FormationsPhase action lists (the golden uses synthetic lists built like the phase's), codex parts of formations (Ork reserves-points hook goes through the engine's `reserves_points_value` codex query, a no-op until U), profile rules in `decide()` (no shipped profile or plan fragment exercises them; the rule context reads the charge-terrain penalty, stubbed R).

```bash
npm test -w @w40k/ai
npx tsc -p packages/ai/tsconfig.json
export PATH="$HOME/bin:$PATH"   # regenerate an oracle (clean 40k/ tree), e.g.
godot --headless --path 40k -s tools/parity/export_ai_damage_goldens.gd -- --out=/abs/godot-ai-damage.json
gzip -9 -n -c /abs/godot-ai-damage.json > web/packages/ai/test/fixtures/godot-ai-damage.json.gz
```

Known divergence: double `cos`/`sin` (oval/rectangular base radii) come from glibc in Godot, which picks an FMA variant on FMA CPUs; V8 differs in the last bit on ~3% of inputs. The damage goldens accept that (<= 4e-15") for closest-model distances only, list every case and cap them at 5 (1 today).

## Per-phase AI plug-ins and the driver (Phase 4.1, AI4)

Interface: `src/driver/interfaces.ts`. Each phase session ships a `PhasePlugin` and registers it in its slot in `src/phases/register.ts` (import slot + call slot, nothing else):

```ts
export const shootingPlugin: PhasePlugin = {
  phase: Phase.SHOOTING, owner: 'AI1',
  decide: decideShooting,                       // = AIDecisionMaker._decide_shooting(snapshot, available, player)
  followUps: { /* decision.type -> AIPlayer success branch (e.g. staging) */ },
  failures:  { SHOOT: skipUnitOnFailedShoot },  // = AIPlayer._execute_next_action failure branch for that type
  available: shootingAvailableActions,          // PhaseManager.get_available_actions, if the engine has no export the driver knows
};
```

- `decide(c, snapshot, available, player)` receives the snapshot and the filtered actions exactly as `_decide_<phase>` does. `decide()` (src/decide.ts) already runs Godot's shared prologue/epilogue (profile rules, buffer resets, phase-keyed cache invalidation, waypoints, thinking steps, decision records): plug-ins must not repeat it.
- No globals / timers / wall clock; AI noise only via `src/rng.ts` in Godot's draw order; engine rules via engine query APIs / `AiContext` ports; unported queries throw `NotPortedError` (src/context.ts) or `AiNotPortedError` (src/errors.ts).
- Registration is lazy (`registerAll()` on first `decide()`), so plug-ins may import `decide.ts` helpers.
- Unregistered phases throw `AiNotPortedError` naming the owner (`PHASE_OWNERS`).

### AI4 modules (Phase 4.1)

| Module | Godot source | Oracle |
|---|---|---|
| `phases/command.ts` | `_decide_command`, `_select_combat_doctrine`, `_evaluate_insane_bravery` | `test/command-decider.test.ts` (real state, CommandPhase-shaped offers); whole-game oracle once Y2 lands |
| `phases/scoring.ts`, `eval/missions.ts` | `_decide_scoring`, `_evaluate_end_turn_redeploy`, `_evaluate_mission_achievability` + assessors, `_build_secondary_awareness`, `_build_primary_awareness` | `test/missions-scoring.test.ts` |
| `eval/stratagems.ts` | `evaluate_proactive_faction_stratagems`, `_score_faction_stratagem_use` (+ 2D6 / CP helpers) | via command tests |
| `reactive/window.ts`, `reactive/window-decider.ts`, `reactive/codex-ai.ts`, `reactive/codex/*` | `decide_window_stratagem` + FIRE OVERWATCH 11e scorer, defensive scorers; codex AI hooks (ka'tah `ai_pick`, Ork / Custodes rule `ai_decide`) | `test/window-oracle.test.ts`: every `ai_window_decisions` entry of the committed bundles (1,606 / 1,606 exact; Ork shooting group, Custodes Other / Shooting groups and ability cards ported, other codex groups throw NotPortedError) |
| `reactive/evaluators.ts`, `eval/stratagems.ts` | `evaluate_*` reactive windows (overwatch, rapid ingress, counter-offensive, epic challenge, HI, tank shock, command re-rolls), battle-shock denial | `test/reactive-evaluators.test.ts` |
| `reactive/secondaries.ts`, `reactive/decider.ts` | `AIPlayer._on_secondary_requires_interaction` (+ pickers) as the engine `ctx.decider` | — |
| `ports/engine.ts` | RulesEngine / StratagemManager / TerrainManager / SecondaryMissionManager reads over engine APIs | through the above |
| `driver/loop.ts` (+ `available`, `gates`, `movement`, `reactive`, `reinforcement-fallback`) | `AIPlayer.gd` as a synchronous loop: `_evaluate_and_act`, `_execute_next_action` (all failure branches, SOAK-2, max-actions escape), movement / scout staging, reactive handlers (call_deferred queue), AI-01 | `test/ai-replay.test.ts` / `npm run ai-replay -w @w40k/ai`: full AI-vs-AI game from each bundle's initial state vs Godot's action list + hashes |
| `driver/replay-oracle.ts`, `scripts/ai-replay.ts`, `scripts/bench-games.ts` | — | `npm run bench:games -w @w40k/ai [-- --repeat=N]`: games/s/core (target >= 1) |
Movement oracle (`test/movement-oracle.test.ts`, report: `node packages/ai/scripts/movement-oracle.ts [--cf] [--verbose]`): before every recorded MOVEMENT decision of a bundle (recorded mode, AI memory carried through the game, command-phase awareness built at Godot's point), `decide()` must produce the recorded action — type + unit, per-model destinations (float32) + description, and every AI key incl. `_ai_assignment` — and the movement driver must reproduce the recorded STAGE / CONFIRM / RESET / re-begin follow-ups. Codex-free bundles: 415/415 decisions and 280/280 staging chains exact; Custodes mirror games and Ork codex games (ovo / ovc / cvo, with Z2's Ork stratagems): all exact; over all 18 bundles 1953/1953 decisions and 1227/1227 staging chains exact; the 7 Space Marine / Space Wolves games (`fixtures/replay-astartes`) 822/822 and 564/564, including the 4 moves Godot's phase rejected (unrecorded decision + AIPlayer's `movement failed` REMAIN_STATIONARY fallback, checked through `movementPlugin.failures` and the engine's refusal). Divergence hunting: `node packages/ai/scripts/movement-trace.ts dump BUNDLE ROUND PLAYER out.json` + `godot --headless --path 40k -s tools/parity/trace_ai_movement.gd -- --in=out.json` runs Godot's real `decide()` on the same inputs; diff the logs.

Movement exams (`test/movement-exams.test.ts`): the 40k/tests/exams movement exams on the TS AI, played through the engine's Movement phase handler (Y3), compared with Godot's own verdicts.
