# `web/tools/ai-lab`: the Node AI benchmark runner (Phase 7)

The AI lab (`tools/ai_lab/*.py`), `40k/tests/run_ai_benchmark.sh` and the AI loops
played every benchmark game by booting Godot (`godot --headless --path 40k --
--ai-benchmark ...`). This directory plays it on the web engine instead:
`@w40k/ai`'s `AiDriver` (the TS port of `AIPlayer`) on `@w40k/engine`. It takes the
same inputs and writes the same files, so the lab's tools read them unchanged.

| Godot | Node drop-in |
|---|---|
| `godot --headless --path 40k -- --ai-benchmark --bench-…` (`40k/autoloads/AIBenchmarkRunner.gd`) | `node web/tools/ai-lab/bench-game.ts --bench-…` |
| `bash 40k/tests/run_ai_benchmark.sh [GAMES] [FIXTURE] [P1] [P2]` | `bash web/tools/ai-lab/run-ai-benchmark.sh [GAMES] [FIXTURE] [P1] [P2]` (same env vars) |
| the report Python in `run_ai_benchmark.sh` | `node web/tools/ai-lab/report.ts <base> <result.json>…` |
| `tools/ai_lab/run_lanes.py` / `run_paired.py` / `vs_baseline.py` / `cem_driver.py` … | the same scripts: **Node is their default** (`AI_LAB_RUNNER=godot` / `--runner godot` = Godot) |
| `rollout.py` | **Node by default** (`--bench-override` is ported; critic case p7_lone_flip, 3 seeds: same summary as Godot, 13 s vs 99 s) |
| `ai_versions.py` | **Node by default**: `extract NAME=ref` also copies `web/packages/ai/src` at the ref to `web/tools/ai-lab/ai_versions/NAME/src` (gitignored), and `run` passes that directory as `--bench-pN-ai` |
| `ai_fix_loop.sh` / `ai_improve_loop.sh` (play a match, grep the log) | `node tools/ai_lab/loop_match.ts --bench-fixture=… --bench-seed=N` (default `AI_LOOP_RUNNER=node`) |

```bash
# one game from a recorded Godot kick-off (any replay bundle), seeded as recorded
node web/tools/ai-lab/bench-game.ts --bench-fixture=bundle:cf_g01_cvo_disruption_vs_disruption_1_4001.json.gz \
    --bench-out=test_results/bench/g1.json
# one 11e game from a pre-deployment save (AIBenchmarkRunner's own 11e kick-off)
node web/tools/ai-lab/bench-game.ts --bench-fixture=mirror_custodes_2000_predeploy --bench-seed=9001 \
    --bench-11e --bench-layout=take_and_hold_mirror_1 --bench-out=test_results/bench/g2.json
# a season through the lab (Node is the default runner)
python3 tools/ai_lab/run_lanes.py --fixture mirror_custodes_2000_predeploy --bench-11e \
    --layout take_and_hold_mirror_1 --seeds 1001-1020 --arm baseline --lanes 3 --season bench_data/season_node
python3 tools/ai_lab/build_index.py bench_data/season_node
```

`AI_LAB_USERDATA` overrides the user-data dir on both sides (default: Godot's,
`~/.local/share/godot/app_userdata/40k` or `~/Library/Application Support/Godot/app_userdata/40k`),
so relative `--bench-out` paths land where `run_lanes.py` looks for them.

## Inputs: the `--bench-*` flags (`AIBenchmarkRunner._ready`)

| flag | Node runner |
|---|---|
| `--bench-fixture=<name>` | a `.w40ksave`: `user://saves/`, `40k/tests/saves/`, `40k/saves/`, `40k/tools/parity/fixtures/`, or a path |
| `--bench-fixture=bundle:<file>` | Node only: a replay bundle's `initial_snapshot`, i.e. the state Godot's `_kick_off` produced in a recorded game (11e decks, dispositions, layout already applied), with its RNG counter. The seed defaults to the recorded one; another seed is allowed when the kick-off did not depend on it (explicit `--bench-dispositions`) |
| `--bench-seed` | engine test-mode seed (= `RulesEngine.set_test_seed` + `SecondaryMissionManager.set_test_seed`) and `setAiSeed` (= `AIDecisionMaker.set_ai_seed`). Required: Godot's unseeded play is not reproducible |
| `--bench-out`, `--bench-record-out` | same files, same defaults (`<out>.record.json`) |
| `--bench-p1/p2-profile` | `loadPlayerProfile`; same path resolution (`res://` = `40k/`, `user://`, repo-relative with or without `40k/`); not loadable = fatal |
| `--bench-p1/p2-plan` | `validatePlan` + `setPlayerPlan`; invalid = fatal |
| `--bench-arm`, `--bench-git-sha`, `--bench-time-scale` | recorded in the result / provenance (Node has no frame pacing) |
| `--bench-max-seconds` | wall clock → `timeout` (exit 3), as Godot |
| `--bench-rules-profile=fixed[,-ID...][,+ID...]` | Node only: play the build's fixed Godot defects (`FIXED_DEFECT_IDS`, what a new game in the app plays), optionally leaving some out (`-ID`) for an A/B, or adding an opt-in fix (`+ID`, `OPT_IN_DEFECT_IDS`, e.g. `+AI5-ORK-AGGRESSION`) that new games do not play. Default: the start state's own profile (Godot-faithful) |
| `--bench-stop-round` | `completed` with `note: horizon: stopped at the start of round N`, as Godot |
| `--bench-difficulty` | accepted and ignored (the AI has one strength; Godot ignores it too) |
| `--bench-11e`, `--bench-dispositions`, `--bench-layout`, `--bench-deployment` on a **save** fixture | `_kick_off`'s 11e set-up, in Godot's order: the save's faction stratagem lists rebuilt (as Godot does when it loads a save), `_apply_bench_layout` (predeploy fixtures only: terrain layout into `board.terrain` / `terrain_features` in snapshot form, deployment zones, objectives for the deployment), `SecondaryMissionManager.initialize_for_game` (`--bench-11e`), `initialize_dispositions_11e` (`--bench-dispositions`, or the seed-derived pair under `--bench-11e`). Equal to the recorded kick-off of every replay bundle (test 1b below) |
| a **legacy** save start (none of those flags) | plays, but **not comparable with Godot**: Godot then scores 10e `hold_objectives` primaries, which the engine does not port (no primary VP on Node). Use the 11e flags |
| `--bench-override=FILE` | `AIDecisionMaker` rollout overrides: the JSON array is armed on the AI (`[ROLLOUT] N override(s) armed` log line), each forced decision marks its entry `used`, and the result's `rollout_overrides` lists them. A file that is not a JSON array is a set-up error |
| `--bench-p1-ai=DIR` / `--bench-p2-ai=DIR` | AB-SEAT (`AIPlayer.set_seat_decision_maker`): the seat decides with a copy of `@w40k/ai` (DIR or DIR/src; `seat-dm.ts` loads it with `require`, so it has its own module caches, its own `AiMemory` seeded with the game seed and its own context). Only Godot's `_dm(player)` entry points go through it (`decide`, the reactive evaluators, `decideWindowStratagem`, `clearMovementIntent`: `@w40k/ai/driver/decision-maker`); the driver, rules and dice are the current build. A copy that cannot be loaded is a set-up error |
| `--exam`, `--exam-out` | **error** (not ported: B4 exams). Asked for and not honoured is fatal, as for profiles |
| `--bench-max-steps=N` | Node only: no-progress bound in AI steps (default 200000) |

Statuses and exit codes as Godot: `completed` 0, `stalled` 2 (the AI has nothing
to do twice in a row, or the step bound), `error` 2, `timeout` 3. An engine
`UnportedRuleError` / `NotPortedError` mid-game ends the game as `error` with the
rule in `note` (Godot never had unported rules).

## Outputs

**Result** (`--bench-out`, 2-space JSON) = `AIBenchmarkRunner._collect_result`, every
key in Godot's order: `status, note, rules, dispositions, fixture, seed, p1_profile,
p2_profile, p1_plan, p2_plan, p1_plan_name, p2_plan_name, winner, vp, vp_diff_p2_minus_p1,
battle_round, actions_taken, wall_seconds, time_scale, perf_seconds, vp_start,
material_start, material_end, start_round, rollout_overrides, secondary_events`.

- `vp` / `vp_start` = `MissionManager.get_vp_summary()` (`player1/2: {total, primary, secondary}`);
  `winner` from the VP totals; `material_*` = `_material_lost()`.
- `actions_taken` = the AI action log length (`AIPlayer._action_log`, ported into the
  driver with its 2000-entry ring).
- `secondary_events` from the engine's `secondary_mission` / secondary `victory_points_scored`
  events (`drawn`, `scored`, `discarded`), with `round, phase, active, player, kind, mission, vp, note`.
- Differences: `perf_seconds` is `{}` (Godot's per-call AI timers are not ported);
  `wall_seconds` is Node
  wall time (no `time_scale` pacing, so much shorter).
- A set-up failure writes Godot's minimal `{status: "error", note, fixture, seed}`.

**Game record** (`--bench-record-out`, compact JSON) = `wh40k_ai_game_record` v1
(`40k/scripts/AIGameRecord.gd`): `schema, schema_version, game_id, provenance,
outcome (= the result), vp_events, decisions, action_log, decision_batches_total,
decision_batches_dropped`, checked with a port of `AIGameRecord.validate` before writing.

- `provenance`: `git_sha, engine` (`node vX (@w40k/engine + @w40k/ai)` instead of the
  Godot version string), `fixture, fixture_path, fixture_sha256, p1_profile, p2_profile`
  (`{path, sha256, inline}` + plan fields), `seed, time_scale, arm, schema_note`.
- `decisions` = `AIPlayer._all_decision_records` batches `{round, phase_name, player, records,
  thinking_steps, actions}` (AIPlayer.gd:2349-2370, now ported into `@w40k/ai`'s driver),
  ring raised to 100000 batches as in benchmark mode.
- `vp_events` from the engine's primary `victory_points_scored` events
  (`round, phase, player, points, reason, wall_seconds`).

**Report** (`run-ai-benchmark.sh`): `<stamp>_report.json/.md` from `report.ts`, a 1:1
port of the script's Python (same keys, Python `round()` semantics, same MD table).

## Equivalence with Godot (`web/tools/test/ai-lab.test.mjs`, `npm run test:tools`)

1. **Exact prefix.** Every replay bundle (`engine/test/fixtures/replay*`) is a Godot
   `AIBenchmarkRunner` game. From its kick-off with its seed, the Node runner submits
   Godot's actions in order with Godot's state hash after each one, until the engine
   meets a rule that is not ported yet. When a game completes, its final state hash and
   its winner / VP / battle round must equal Godot's. The games now play to the end (the 11e
   missions and every phase are ported); where a game still leaves Godot's recording
   mid-game it is an engine / AI gap, reported by this test.
1b. **11e kick-off on a save.** From each `*_predeploy` save with the bundle's own
   `--bench-11e --bench-dispositions --bench-layout`, the game is the one played from the
   bundle's recorded kick-off: the same actions with the same state hash after each, the same
   result and decision records (one bundle per save fixture), and Godot's own recorded hashes
   as far as that game follows Godot's recording.
2. **Schema.** Every `_collect_result` key; `AIGameRecord.validate`; AIPlayer's batch and
   action-log shapes.
3. **Consumers.** The report JSON and MD equal the output of `run_ai_benchmark.sh`'s own
   Python on the same result files (run from the script itself). `tools/ai_lab/build_index.py`
   indexes a Node-made season.

Statistical equivalence (win rate / margin within noise of a Godot season) needs complete
Node games. Re-run `run-ai-benchmark.sh` on the mirror fixtures against a Godot season once
SHOOTING / FIGHT (wave 6) and the 11e missions (Y1) are in.

## Loops

`ai_fix_loop.sh` / `ai_improve_loop.sh` play their matches on Node by default
(`AI_LOOP_RUNNER=node`; `AI_LOOP_RUNNER=godot` = the old Godot launch): the prompt gets
`ai_loop_node_runner.md` in front, which points the session at
`node tools/ai_lab/loop_match.ts --bench-fixture=… --bench-seed=N --log=…` (one game through
`playBenchGame`, the debug log in a file, and the status file's `GAME:` line computed from the
final state) and at the TS AI (`web/packages/ai`) instead of `AIDecisionMaker.gd`.
`PROJECT_DIR` defaults to the scripts' own directory (was the macOS checkout).

## LLM commander / critic

- **Commander** (`40k/tools/llm_commander/commander.py`): `--runner node` (the default) plays
  each game with `plan-game.ts` instead of a live Godot game over the MCP bridge:
  - the game is stepped synchronously;
  - at the commanded seat's Command phase of each battle round it prints `SNAPSHOT <json>`, a port of `snapshot.gd` with the same keys;
  - it then waits for the harness's `PLAN <json>` (`setPlayerPlan`) or `KEEP` line;
  - it ends with the runner's result / record lines and `VERIFY <json>` (commander.py's `VERIFY_CODE` over the record's decision batches).

  The Node game is an 11e start from `mirror_custodes_2000_predeploy` with `SIM_CONFIG`'s layout, deployment and mission, not PlanSimulator's army lists. `--runner godot` keeps the bridge flow.
- **Critic** (`40k/tools/llm_critic/critic.py`): still Godot-only. Its capture renders the board
  (`capture.gd` / `shot_prep.gd` screenshots of the live scene, plus roster / terrain / mission
  dumps), so its Node replacement needs the web game page (`window.__game`,
  `@w40k/engine/debug`, Phase 5). It is not a runner switch.
