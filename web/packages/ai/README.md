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

Setup-phase oracle (`test/setup-oracle.test.ts`): every deployment / reserves / first-turn roll-off action of the 18 committed replay bundles (web/packages/engine/test/fixtures/replay: 4 codex-free, 14 Orks/Custodes) is reproduced bit-exact by `decide()` + the driver's failed-deployment chain on the recorded state, with one AI RNG stream seeded from `seed.ai_seed`. Formations and scout are never reached by those predeploy games, so `export_ai_setup_goldens.gd` drives Godot's real functions on the bundles' states:

```bash
godot --headless --path 40k -s tools/parity/export_ai_setup_goldens.gd -- \
    --bundles=$PWD/web/packages/engine/test/fixtures/replay --out=/abs/godot-ai-setup.json
gzip -9 -n -c /abs/godot-ai-setup.json > web/packages/ai/test/fixtures/godot-ai-setup.json.gz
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
| `reactive/evaluators.ts`, `eval/battleshock.ts` | `evaluate_*` reactive windows (overwatch, rapid ingress, counter-offensive, epic challenge, HI, tank shock, command re-rolls), battle-shock denial | `test/reactive-evaluators.test.ts` |
| `reactive/secondaries.ts`, `reactive/decider.ts` | `AIPlayer._on_secondary_requires_interaction` (+ pickers) as the engine `ctx.decider` | — |
| `ports/engine.ts` | RulesEngine / StratagemManager / TerrainManager / SecondaryMissionManager reads over engine APIs | through the above |
| `driver/loop.ts` (+ `available`, `gates`, `movement`, `reactive`, `reinforcement-fallback`) | `AIPlayer.gd` as a synchronous loop: `_evaluate_and_act`, `_execute_next_action` (all failure branches, SOAK-2, max-actions escape), movement / scout staging, reactive handlers (call_deferred queue), AI-01 | `test/ai-replay.test.ts` / `npm run ai-replay -w @w40k/ai`: full AI-vs-AI game from each bundle's initial state vs Godot's action list + hashes |
| `driver/replay-oracle.ts`, `scripts/ai-replay.ts`, `scripts/bench-games.ts` | — | `npm run bench:games -w @w40k/ai [-- --repeat=N]`: games/s/core (target >= 1) |
