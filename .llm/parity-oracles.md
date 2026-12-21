# Parity oracles: what Godot can prove about the JS engine, and in what order to build the harness

Status: synthesis, 2026-12-21. Read-only work: nothing in the repo was changed except this file.
Inputs: three oracle censuses (scenarios; goldens/exams/rollouts/saves/replays/benchmarks; GDScript tests), run by script over every file on 2026-12-21, plus my own spot-checks against the repo (§8).
Companion to `.llm/web-migration-plan.md` (§2.3 engine rules, §3 parity oracles, §4 phases).

## 0. Decisions first

These need an answer before (or early in) Phase 1. Each has a recommendation.

| # | Question | Recommendation | Why |
|---|---|---|---|
| D1 | The attack goldens are 10e-only and the web app is 11e. Port a 10e attack path, or export an 11e corpus? | **Export a new 11e attack corpus** from Godot (same 21 configs × 3 seeds, plus the 25 checks of `test_iss041b_resolution_11e`). Keep the 63 10e cases as an optional extra, not a gate | No player will ever run 10e in the web app. 84 GD test files and 9 scenarios also pin 10e; the same rule applies: do not port 10e branches |
| D2 | The Phase 2 exit says "replay bundles of games **without** faction-specific rules". No such fixture exists: every bench fixture is Custodes, Orks or both | **Redefine the exit** as "the replayer reaches the first action that needs an unported codex hook, on every bundle, and the divergence report names that hook". Optionally add one stripped-army fixture (codex abilities removed) through a new Godot tool | Otherwise Phase 2 has no oracle for its exit |
| D3 | Phase 3 asks for "4 armies × 15 maps". `AIBenchmarkRunner` has no flag that picks the terrain layout (it varies only dispositions, 25 pairings via `--bench-11e`); each fixture carries one layout. There is no Space Wolves bench fixture | Add per-layout and SW fixtures through a **new** exporter-side tool that loads a fixture and swaps the layout before the first phase (no edit to existing `40k/` files) | Without it the "15 maps" corpus cannot be generated |
| D4 | Where do large corpora live? Save snapshots ≈ 120 MB raw (estimate); 60 bundles ≈ 37 MB gzipped | **Commit** small curated sets (gzip) under `web/packages/*/test/fixtures/`; keep the full corpora as **generated artefacts** with a committed manifest (`{file, sha256, godot_commit}`) and a regenerate script | Keeps git small; the manifest makes the corpus reproducible |
| D5 | When are oracles exported? | **All oracles are (re)exported from the freeze commit at the start of Phase 4, from a clean tree.** Exporters refuse a dirty tree. The AI exporters (exams, rollout signatures, benchmarks) must exist **before** the freeze, so build them during Phase 3 | After the freeze, Godot fixes no longer happen, so any oracle from an earlier commit can disagree with the frozen reference. The committed bundle `replay-bundle-asym-1001` was exported from a **dirty** tree (`6f5cdbf…-dirty`) |
| D6 | Godot defects that bit-parity would copy (`tools/ai_lab/rules_audit_11e.json`: 22 `engine_vs_rules` items) | Decide per item: "copy now, fix after Phase 4 with a re-baselined oracle" is the default | Fixing during parity breaks the oracle |

## 1. Summary table

"Exists" = already in the repo. Counts are from the censuses and the spot-checks (§8).

| # | Family | Count | What it proves | Edition | Determinism / seed mode | Exporter / converter needed | Consumed in |
|---|---|---|---|---|---|---|---|
| O1 | RNG goldens (**exists**) | 200 bulk d6 seeds, 15 per-seed sets, 29 `hash()` cases | PCG32, `randi_range`, `randf`, `hash(Array)` bit-exact | n/a | direct seeds | none (`export_rng_goldens.gd` + `rng-parity.test.ts` done) | P0 spike b, P1.2 |
| O2 | State-hash goldens (**exists**, inside the replay bundle) | 38 snapshot hashes, 531 float-format goldens | canonical JSON + `compute_state_hash` | 11e | n/a | none (`replay-bundle.test.ts` done) | P0 spike c, P1.2 |
| O3 | Geometry goldens (**exists, being rewritten by another worker**) | 34 functions, 7,839 cases, 2 layouts, 6 deployment zones (at the time of writing) | distances, bases, coherency, engagement, LoS, terrain, zones, objectives | 11e | no RNG at check time (each group has a fixed generator seed) | `export_geometry_goldens.gd` exists; TS side `test/geometry-parity.test.ts` per `.llm/geometry-port-spec.md` | P1.4 |
| O4 | Save fixtures | 827 `.w40ksave` files, **719 unique contents**; format 1.0.0 (30), 1.1.0 (21), 1.2.0 (6), 1.3.0 (770); 730 base64-gzip | serializer, `_type` restore, migrations 1.0→1.3, `_validate_unit_data` repairs, load splices | runtime edition (default 11; the save does not store a rules edition) | deterministic (no RNG) | **new** `export_save_goldens.gd`: per md5, post-load snapshot (lossless writer), `compute_state_hash`, validator warnings. Full snapshots for the 158 non-rollout files, hashes for all 719. **No save has an expected post-load output today** | P1.3 |
| O5 | Replay bundles | 1 committed (asym_2000_predeploy, seed 1001: 876 actions, 36 snapshots, 64 phase events) | the whole pipeline, action by action | 11e (`--bench-11e`) | **global-counter mode**: 0 of 876 actions carry `payload.rng_seed`; counter before/after recorded per action and per phase event. 3 exports were identical | `export_replay_bundle.gd` exists. Needs a **v2** (§3) and a TS replayer | P1.6 (stepper), P2 exit, P3 exit |
| O6 | Attack goldens | 63 (14 ranged + 7 melee configs × seeds 11/22/33); 220 dice records, 118 diffs | dice-exact attack resolution, allocation, casualties | **10e only** (test forces `GameConstants.edition = 10`) | direct seed (`RNGService.new(seed)`), not counter mode | **new** `export_attack_goldens.gd`: `{board, action, seed, edition, output}` per case (inputs are built inline in GDScript today, not in the fixture), 11e matrix per D1 | P2.4 (shooting), P2.6 (fight) |
| O7 | Scenarios, buckets A + B (engine-portable) | **65** scenarios: A 18 dispatch-only (157 steps), B 47 after converting scripts (1,056 steps); 9 on `_known_failures.txt` | phase rules through real action sequences | 11 by default (274 scenarios have no field; 9 pin 10e) | counter mode via `rng_seed` (35 of B, 8 of A); AI acts during `wait_seconds` in 6 A + 2 B fixtures without `disable_ai` (non-deterministic) | **new** scenario converter (rules R1–R9 in §4) → JSON engine-test cases + a node:test runner | P2 (per phase), P3 (codex ones), P7 |
| O8 | Scenarios, bucket C via trace capture | 888 UI scenarios; **815 make engine-level assertions**; usable ≈ 815 − 97 gamepad − XFAIL | the rules each UI flow exercises, without hand conversion | mostly 11e | counter mode (763 scenarios carry `rng_seed`; 41 scripts re-seed mid-run) | **new** Godot trace exporter: run each passing scenario once and write a replay bundle (fixture + script-side state writes + actions + counter + hash after each action and each assert) | P2, P3; UI halves → Playwright in P5 |
| O9 | GDScript tests (port by translation) | 487 test files; **402 portable** (79 pure-logic, 306 engine-state, 18 mixed), ~14.8k static checks; **379 CI-green** | unit/subsystem behaviour | 172 explicitly 11e; 84 set edition 10 somewhere | 106 use seeded RNG (need PCG32; some use counter mode) | none: hand/agent translation. Phase 1 can start with the 26 pure-logic files without army JSON, saves or `await` (642 checks) | P1–P4 (per subsystem, table §5) |
| O10 | AI exams | 13 (10 gated, 2 aspirational, 1 slow), 18 assertions (`expect_min`/`expect_max`) | AI decisions in fixed positions | 11e core rules but **legacy Take and Hold** mission (fixtures carry it; `run_exams.sh` passes no `--bench-11e`) | `set_test_seed` (counter) + `SecondaryMissionManager.set_test_seed` + `AIDecisionMaker.set_ai_seed` | **new** exam exporter: post-setup snapshot (so TS never runs GDScript `setup`), phase action trajectory, measured value per assertion, decision records. 8 of 13 assert on AI internals → need Godot-compatible decision records in JS, or rewrite as action-level asserts | P4.1 |
| O11 | Rollout / LLM-critic positions | **669 cases + 75 `jobs.json`** (not 744); **565 unique positions**; signatures recorded by game 1.56.5–1.56.7 (current 1.227.0) → **stale** | per-decision AI choice (`signature`, `same_choice`) | 11e rules, armies and GDM 2026 cards | `check_case` sets no seed; movement/shoot/charge suggestions should be state-deterministic (traced by grep, not run); the 41 `PLACE_REINFORCEMENT` cases may hit the scatter RNG | **new** signature exporter: per unique save, `request_suggestion(focus)` at a fixed AI seed → `signature()` + top candidates with scores. The `verdict` field is a critic opinion, not a target | P4.1 |
| O12 | Statistical benchmarks | 0 usable stored numbers (25 dated `.md` reports, 22 `BENCH_RESULT` lines: stale or paired margins only) | AI strength as a whole (win/VP distributions) | 11e (`--bench-11e`) | seeded per game; distribution compared, not bits | rerun Godot-vs-Godot at the freeze commit on the bench fixtures; 3 A/A null profiles (`defaults_baseline`, a4, a5) give an "E = 0 exactly" determinism check | P4.1 exit |
| O13 | Smaller data oracles | `ai_combat_math_known_divergences.json` (16 items, 1,500 samples); 10 `wh40k_ai_plan` files; roster fixtures (cus11e 32 units, ork11e a/b/c 26/13/18); `rules_audit_11e.json` (22 items) | AI damage estimator vs rules; plan validator; codex test inputs; known Godot defects | 11e | seeded / static | none (consume as-is) | P3 (rosters), P4 (estimator, plans), D6 |

Not oracles: 165 PNG visual goldens and 42 pixel baselines (Playwright, P5); `tests/coverage.json` (1,176 tiles, a coverage map for the gate); `llm_commander_runs` (telemetry).

## 2. Seed modes: the harness must support three

The oracles do not share one RNG mode. §2.3.3 already decided to copy the counter scheme until Phase 2; the harness has to expose all three behind one interface (`SeedSource` in `web/packages/engine/src/rng/seeds.ts` covers the counter mode):

| Mode | Godot mechanism | Oracles |
|---|---|---|
| direct | `RNGService.new(seed)` sets `rng.seed = seed` | O1, O6 |
| global counter | `RulesEngine.set_test_seed(s)`: every `RNGService` takes `hash([s, ++_test_seed_counter])` (RulesEngine.gd:566–568), including ~47 non-action draws per game during phase changes; secondary deck seeded separately | O5, O7, O8, O10 |
| none | no seed; relies on decisions being state-deterministic | O11 (and any per-action `payload.rng_seed` path: 24 scenario dispatches carry one) |

Consequence for the Phase 2 switch to per-action seeds: every counter-mode oracle (O5, O7, O8, O10) must be **re-exported** after Godot moves to per-action seeds, or the replayer keeps a counter-compat mode until Phase 4. Re-exporting is simpler; plan it as part of D5.

## 3. Replay bundles: what v2 needs

The v1 bundle is a good hash oracle but cannot check the pipeline before rules exist, and it misses part of the state.

1. **Keep `_replay_diffs`.** v1 strips them (`ACTION_STRIP_KEYS`, export_replay_bundle.gd:38). With the diffs, Phase 1 can replay a whole game through the **diff applier only** and check `state_hash_after` on all 876 actions before any rule is ported. That validates P1.1 (apply + reverse diffs) and P1.6 (stepper) early.
2. **Capture what happens between actions.** Phase transitions change state and draw RNG outside actions (47 seeds in the measured game). Record a diff or snapshot at each phase event, or a diff-only replay will drift at the first transition. (Inferred from the README; not yet run.)
3. **Hash coverage.** `compute_state_hash` covers `units`, `players`, `factions`, `meta`. It does **not** cover `board` or the manager dumps (`mission_manager`, `stratagem_manager`, `secondary_missions`, …). Missions and secondaries (P2.7) need a second hash over those, or field-wise comparison at snapshot points. Strip the wall-clock fields first (`action.timestamp`, `stratagem_manager.usage_history[].timestamp`).
4. **Provenance.** Refuse a dirty tree; record the exporter version and the full command.
5. **Corpus.** Each game takes ~6 min on 4 vCPU (two in parallel: 8 min each). 60 games (4 armies × 15 maps) ≈ 3–6 hours on one machine. Order per decision 5: Orks and Custodes first.

## 4. Scenario converter rules (from the census, condensed)

Scenario level:
- **R1 Fixture.** Load with the serializer (JSON or base64-gzip); `meta.from_save = true`; px ÷ 40 → inches. Search `tests/saves/` **and `data/tutorials/fixtures/`** (see §8, correction S2).
- **R2 Edition.** `edition` field, else 11.
- **R3 Enums.** Phase ints 0 FORMATIONS … 12 MORALE → strings (`transition_to_phase`, `expect_phase`, `meta.phase` asserts); `units.*.status` ints → UnitStatus strings.
- **R4 Paths.** Dot paths, numeric segment = array index, missing = null, `exists` = `!= null`. Loose equality as Godot `_values_equal` (int/float widen, `"true"`/`"false"` = booleans, deep compare). Position asserts and positional payloads (`dest`, `per_model_paths`, `positions`, `rotation`) get px→in and `[x,y]`→`{x,y}`.
- **R5** `expect_cp.delta_from_start`: snapshot CP after setup + transition + policies, before step 0 (279 steps).
- **R6** `expect_phase_property` (103) and phase-instance reads → `phase_state.<prop>`. Godot has no `phase_state`, so the **Godot side must dump these fields**, including private ones (`_awaiting_rapid_ingress`, `_awaiting_coherency_removal`, `_ork11e_reactive_move`).
- **R7 AI.** `disable_ai: true` → both seats human. Without it, Godot's AI acts during `wait_seconds` (frame-paced, non-deterministic). Set `disable_ai` and re-verify in Godot, or replace the waits with "run AI to quiescence".
- **R8 Policies as engine options.** Martial Ka'tah flag clearing; ability-offer suppression unless opted in (`custodes_abilities`, `sm_abilities_a/b/c`, `sw_abilities`); hermetic `SettingsService` defaults (`auto_allocate_wounds` changes game logic).
- **R9 RNG.** Counter mode (§2); 41 scripts re-seed mid-run.

Step level: keep `dispatch_action` (the Godot runner **always** marks it passed, ScenarioRunner `_do_dispatch_action`, so do not add a success assert Godot never had); drop the neutral steps (`wait_*`, `screenshot`); evaluate `wait_for_script` once.

Script level: T1 reads → paths; T2 writes → **fixture patches** applied as a setup privilege outside the action log, settings → options, `execute_action` / helper calls → dispatch steps; T3 → a named JS query API (292 distinct functions across all non-UI scripts, 60 in B), event-log counts (431 steps; need identical log text or a re-baseline), debug-log error scans → "logger recorded 0 errors", AI calls → P4.

## 5. Ported GDScript tests by phase (O9)

| Phase | Portable files | Portable checks | Start with |
|---|---|---|---|
| P1 (rng, state/pipeline, save/load, geometry, army data) | 55 | ~1.4k | pipeline `test_iss001`, `iss017`, `iss022`; replay `iss021`, `iss029`; saves `iss028`, `iss037`; constants `iss002`, `iss016`, `iss003`; RNG `iss004`, `rng_determinism_extended`; geometry `iss039`, `unit/test_cover_terrain_types`, `m6_base_touching_regression` |
| P2 (deployment … abilities) | 175 | ~4.8k | highest value per subsystem in the census §D, e.g. `test_fire_overwatch_15_08_11e` (166), `unit/test_effect_primitives` (195) |
| P3 Orks + Custodes (first per decision 5) | 51 | ~4.0k | `test_ork_codex_movement`, `test_ork_abilities_11e`, `test_custodes_abilities_11e`, `test_custodes_army_rules_11e` |
| P3 SM, SW, generic | 26 | ~2.7k | `test_sm11e_abilities_a/b/c`, `test_sw11e_*` |
| P4 AI, plans, mathhammer | 82 | ~1.75k | `unit/test_ai_charge_decisions`, `unit/test_plan_validator` |
| P5/P6 logic parts | 14 | ~340 | the ~10 "logic leaked into UI" files become engine preview-query tests (`test_hover_forecast`, `test_drag_ruler_budget`, `test_threat_overlay`, …) |

Do not port: 17 source-pin tests, 7 tooling/meta, 17 network/harness (keep `mp_relay_json_roundtrip` and `iss015_mp_seed_sync` as protocol specs for P6), 40 UI tests (P5 rewrites).

Translator hazards: 245 autoload lookups → injected context; 193 autoload-wait boilerplate → drop; 72 real `await` → rewrite; 35 signal-dependent → result fields; 169 `Vector2`; 42 px conversions; 84 set edition 10.

## 6. Recommended build order for the parity harness

Layout: shared code in `web/tools/parity/` (loaders, unit conversion, enum maps, loose compare, first-divergence differ, corpus manifest + fetch/regenerate scripts, the scenario converter). Test files live next to the package they check (`web/packages/<pkg>/test/*.test.ts`, node:test), reading fixtures through the shared loader. Godot exporters stay in `40k/tools/parity/` (new files only).

Lanes marked ∥ have no dependency on each other and can run in parallel.

| Step | Build | Depends on | Unlocks | Size |
|---|---|---|---|---|
| 0 | **Done:** O1 RNG goldens + test; O2 hash test on the bundle | — | — | — |
| 1 | `web/tools/parity/lib`: `parseGodotJson` gz loader, px→in with `Math.fround` where Godot stores via Vector2, phase/status enum maps, `_values_equal` loose compare, path differ that reports the first divergent path, corpus manifest (sha256 + godot commit) | 0 | every later step | S |
| 2 ∥ | Geometry parity test against O3 (in flight elsewhere) | 1 | P1.4 | S |
| 2 ∥ | **Save goldens**: `export_save_goldens.gd` (lossless writer, hash, validator warnings) + TS serializer test over 719 unique saves (full snapshot for 158, hash for all) | 1 | P1.3, every later loader | S–M |
| 2 ∥ | **Bundle v2** exporter (§3: keep diffs, phase-event capture, second hash, clean-tree check) + TS **diff-only replayer** | 1 | P1.1, P1.6 before rules exist | M |
| 2 ∥ | Phase 1 GD-test ports: the 26 pure-logic files without army JSON/saves/await, then the P1 starter list (§5) | 1 | P1 exit | M |
| 3 | **Engine-driven replayer**: same bundles, actions through the TS engine, counter-mode `SeedSource`, first-divergence report naming action index, type and path | 2 (bundle v2), engine P1 | P2 per-phase parity | S |
| 4 ∥ | **Scenario converter** for buckets A + B (65): R1–R9, T1 then T2 tiers first, T3 once the query API exists; emits JSON engine-test cases + one node:test runner. Re-verify `disable_ai` fixes in Godot | 1, save loader | P2 per phase | M |
| 4 ∥ | **11e attack corpus** exporter (D1) + test | 1 | P2.4, P2.6 | S |
| 4 ∥ | **Bundle corpus**: Orks + Custodes fixtures × layouts (D3 tool), generated from a clean tree | 2 (bundle v2) | P2 exit (D2), P3 Orks/Custodes exit | M (mostly machine time) |
| 5 | **Scenario trace exporter** (O8): run passing C scenarios once, export bundles with script-side state writes; pilot on 10 scenarios before the full run | bundle v2, 3 | P2/P3 regression breadth (~700 scenarios) | M |
| 6 | SM and SW bundle corpus (needs SW fixtures, D3) | 4 | P3 SM/SW exit | S + machine time |
| 7 ∥ | **AI exporters**, built during P3 so they are ready at the freeze: exam exporter (O10), rollout signature exporter over 565 positions (O11), Godot-vs-Godot benchmark runs incl. the 3 A/A null profiles (O12) | bundle v2 | P4.1 | M |
| 8 | **Freeze re-export** (D5): run every exporter at the freeze commit, clean tree, update manifests; re-export counter-mode oracles after the per-action-seed switch (§2) | all exporters | P4 onwards | machine time |

## 7. Corrections to existing docs

| Where | Says | Should say |
|---|---|---|
| plan §1 | "957 JSON scenarios" | 957 JSON files, **953 scenarios** (906 `sp/`, 47 `visual/`; 4 files are not scenarios, incl. `visual/_template.json`) |
| plan §1, `port-inventory/ai.md` (lines 138, 179) | "744 rollout cases" | **669 test cases + 75 `jobs.json`**, 565 unique positions |
| plan §1 / §3 | "827 save fixtures" | 827 files, **719 unique**; none has an expected post-load output |
| plan §3 | "18 pure plus 147 with `execute_script` steps converted" | **18 + 47**. In 91 of the 156 scenarios with no UI step types, the script itself drives or reads UI |
| plan §3 replay row | "actions with rng_seed" | counter mode, no per-action seed (already corrected in §2.3.3; the §3 row still says the old thing) |
| plan §3 AI exams | "fixture, phase, seed → asserted decision" | GDScript `setup` + `expect_min/max` assertions; 8 of 13 read AI internals; legacy Take and Hold mission |
| plan §3 attack goldens | "11e is covered by `test_iss041b`" | true (25 checks), but that test is not a dice-exact corpus; see D1 |
| plan §4 Phase 3 | "replay bundles for all four armies on all 15 maps" | needs D3 (no layout flag, no SW bench fixture) |
| plan §4 Phase 2 exit | "bundles without faction-specific rules" | no such bundle exists; see D2 |
| plan §4 Phase 7 | 701 dispatch / 1,185 expect_state / 535 expect_action_result | **708 / 1,199 / 543** today; only 142 / 117 / 131 are in the engine-portable A + B buckets |
| census (goldens) | `bench_baselines` 28 reports; `baseline_2026_08.json` 238 params (README) | 25 dated reports + README; **234** params (verified) |

## 8. Spot-checks (3+ per census part)

Checked by running scripts against the repo on 2026-12-21.

**Scenarios census**
- ✔ 957 JSON files; excluding the 4 non-scenarios gives 953. Step totals with `_template.json` excluded: 35,031 steps; `dispatch_action` 708, `expect_state` 1,199, `expect_action_result` 543, `expect_phase_property` 103, `wait_for_script` 47, `expect_cp` 340. All match.
- ✔ `horde_movement` steps are `screenshot, wait_seconds, screenshot`: zero assertions.
- ✔ `_do_dispatch_action` returns `{"pass": true, …}` unconditionally after `phase.execute_action`.
- ✔ Counter seeding: RulesEngine.gd:566–568, `rng.seed = hash([test_mode_seed, _test_seed_counter])` after `+= 1`.
- **S1 (corrected):** the top-level field counts included `_template.json`. Over the 953 real scenarios: `fixture` **868** (not 869), `rng_seed` **763** (not 764), `disable_ai` **757** (not 758), `transition_to_phase` **666** (not 667). `edition` 679 and the 274 without the field are right.
- **S2 (corrected):** fixture `tutorial_t4_shoot` is **not missing**: it is in `40k/data/tutorials/fixtures/`. ScenarioRunner only looks in `user://saves/` and `res://tests/saves/`, so `shoot_quick_assign_rejected_no_crash` loads it only if `TutorialManager` staged it into `user://saves/` earlier. The converter (R1) must search the tutorials folder.

**Goldens / exams / rollouts / saves / replays census**
- ✔ `attack_goldens.json`: 63 keys, 42 ranged + 21 melee; the test sets `GameConstants.edition = 10` (line 98).
- ✔ Rollouts: 669 case JSONs, 75 `jobs.json`, 669 `.w40ksave`; game versions 1.56.5 ×326, 1.56.6 ×216, 1.56.7 ×127. `port-inventory/ai.md` says 744 (lines 138, 179).
- ✔ Exams: 13 JSONs; `run_exams.sh` contains no `--bench-11e` (0 matches).
- ✔ Saves: 827 files, 719 unique md5; split 669 / 148 / 5 / 4 / 1 as stated. `baseline_2026_08.json` has 234 parameters.
- ✔ Replay bundle: 876 actions, 0 with `has_payload_rng_seed`, 36 snapshots, 64 phase events, commit `6f5cdbf…-dirty`.
- **G1 (updated):** `godot-geometry-goldens.json` is **2.85 MB** with 34 functions and 7,839 cases now, not 3.47 MB. Another worker is rewriting it, so the figure will move.

**GDScript tests census**
- ✔ 545 `.gd` test-related files outside `addons/`; `tests/test_*.gd` 308, `tests/unit/` 165, `tests/integration/` 12.
- ✔ `tests/ci/gut_known_failures.txt` lists `tests/unit/test_battle_shock.gd::*` (parse error: MoralePhase type no longer exists), the only whole-file entry.
- ✔ `unit/test_effect_primitives.gd`: 195 `assert_*` calls (67 `func test_`).
- Note: `integration/test_e2e_workflow.gd` (ranked #1 for P1 state/pipeline) has one known-failing function (`test_battle_shock_in_command_phase`, fails at 10e and 11e). The file is still "green"; the port should carry that function as a known failure.

## 9. Not verified

- Whether a diff-only replay drifts at phase transitions (§3 item 2): inferred from the README's 47 non-action seeds, not run.
- Whether rollout suggestions are deterministic without a seed (grep trace only).
- Whether the 10 gated exams pass at HEAD; whether the 9 known-failing A/B scenarios still fail.
- The ~120 MB save-snapshot size (estimate from 170 KB per bundle snapshot).
- How Godot loads the 5 `deployment_*` saves with legacy `"(x, y)"` string vectors.
- The scenario tiers come from regexes over script text, not execution; the B count moved between 44 and 47 across classifier refinements.
