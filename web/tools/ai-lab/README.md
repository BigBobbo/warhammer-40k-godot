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
| `tools/ai_lab/run_lanes.py` / `rollout.py` | the same scripts with `AI_LAB_RUNNER=node` |

```bash
# one game from a recorded Godot kick-off (any replay bundle), seeded as recorded
node web/tools/ai-lab/bench-game.ts --bench-fixture=bundle:cf_g01_cvo_disruption_vs_disruption_1_4001.json.gz \
    --bench-out=test_results/bench/g1.json
# a season through the lab, Node instead of Godot
AI_LAB_RUNNER=node python3 tools/ai_lab/run_lanes.py --fixture mirror_custodes_2000_predeploy \
    --seeds 1001-1020 --arm baseline --lanes 3 --season bench_data/season_node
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
| `--bench-stop-round` | `completed` with `note: horizon: stopped at the start of round N`, as Godot |
| `--bench-difficulty` | accepted and ignored (the AI has one strength; Godot ignores it too) |
| `--bench-11e`, `--bench-dispositions`, `--bench-layout`, `--bench-deployment` on a **save** fixture | **error** naming them: the kick-off they run (`SecondaryMissionManager.initialize_for_game`, `MissionManager.initialize_dispositions_11e`, `_apply_bench_layout`) belongs to item 2.10 (missions, Y1) and is not wired into the runner yet. Use `bundle:` starts for 11e games |
| `--bench-override`, `--bench-p1/p2-ai`, `--exam`, `--exam-out` | **error** (not ported: `AIDecisionMaker` rollout overrides, AB-SEAT seat code from a git ref, B4 exams). Asked for and not honoured is fatal, as for profiles |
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
  `rollout_overrides` is `{}` (overrides are refused, see above); `wall_seconds` is Node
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
   its winner / VP / battle round must equal Godot's. Today every game stops early (11e
   primary missions at the first Command phase, item 2.10; the Scout phase's
   `get_available_actions`), so this is prefix equality. It becomes full-game equality
   on its own as the phases land.
2. **Schema.** Every `_collect_result` key; `AIGameRecord.validate`; AIPlayer's batch and
   action-log shapes.
3. **Consumers.** The report JSON and MD equal the output of `run_ai_benchmark.sh`'s own
   Python on the same result files (run from the script itself). `tools/ai_lab/build_index.py`
   indexes a Node-made season.

Statistical equivalence (win rate / margin within noise of a Godot season) needs complete
Node games. Re-run `run-ai-benchmark.sh` on the mirror fixtures against a Godot season once
SHOOTING / FIGHT (wave 6) and the 11e missions (Y1) are in.

## Loops

`ai_fix_loop.sh` / `ai_improve_loop.sh` prompt a Claude session to play Godot AI-vs-AI
matches (`--test-mode --ai-vs-ai`, macOS paths). The Node equivalent of their
"play a match and read the log" step is `bench-game.ts --verbose` (the AI's
`AIPlayer:` thinking lines on stderr, the result and record on disk). The prompts switch
to it once Node games complete; until then they stay on Godot (Godot is frozen at Phase 4).

## LLM commander / critic inputs

Both drive a **live Godot** over the godot-mcp bridge, not the benchmark CLI, so they
cannot be pointed at a launcher the way `run_lanes.py` / `rollout.py` are:

| tool | Godot input | Node source |
|---|---|---|
| `40k/tools/llm_commander/commander.py` | `PlanSimulator` results (`user://plan_sim_results/*.json`) and `AIPlayer._all_decision_records` read through `execute_script` (movement records with `earmark` terms) | the game record's `decisions` (same batches, same keys) from `bench-game.ts`; plans through `--bench-p1/p2-plan` |
| `40k/tools/llm_critic/critic.py` | `capture.gd` / `roster.gd` / `terrain.gd` / `mission.gd` snapshots taken through the bridge (`bundles.jsonl`) | the engine state and actions through `window.__game` (`@w40k/engine/debug`, see `web/packages/engine/docs/debug-api.md`) |

Switching them is a rewrite of their capture step against `window.__game` / the records,
not a config change. It is left for when the web game page exists (Phase 5); 40k/ is
frozen apart from pointing config.
