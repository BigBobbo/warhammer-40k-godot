# AI speed baseline: Godot AI-vs-AI games (web migration Phase 4 input)

Measured 2026-12-21 on branch `claude/w40k-d-ai-speed` (from `claude/epic-bell-3vao45` @ 687f282).
Target from `.llm/web-migration-plan.md` §4 Phase 4: **>= 1 full AI-vs-AI game per second per core** in the web engine.

**Bottom line**
- Godot today: median **360 s of game time per full game** (6.3 min process wall, 379 s CPU), on 1 core, at the fastest faithful pacing. The plan's "~3–4 minutes" figure is too low for these fixtures.
- Pure waiting (pacing timers) is only **0.3 %** at the fastest faithful pacing. It is **14 % of game time** at the runner's default `--bench-time-scale=3` and **about 50 %** at the in-game spectator speed.
- The UI reacting to the AI game takes **16–30 %** of the game's CPU (measured by cutting the UI's signal connections). Process start, scene setup and teardown add another 18 s per game.
- AI decisions take about 25–40 % of what is left. The rest is engine queries and rules. The single hottest thing is **all-pairs engagement-range checks: about 3.85 M model-pair checks per game**, called from the AI (OC, engaged status), from `get_available_actions` and from UI refreshes.
- Measured GDScript → JS (Node 22) factor on that primitive: **31–33×**. On the barricade scan it is **133×**.
- **ESTIMATE:** a straight 1:1 port gives about **0.1 games/s/core** (range 0.04–0.2). Reaching **1 game/s/core needs algorithmic work on top of the port**: per-state caches for engagement and OC, no deep copies, and incremental available actions. See §6.

## 1. Machine and build

| item | value |
|---|---|
| CPU | Intel(R) Xeon(R) Processor @ 2.10GHz, `nproc` = 4 |
| Load | 0.15 at boot. During every timed game the load was 0.7–1.0, which is the game's own core. No other job ran: games ran one at a time under a `flock`, and nothing else was started while they ran |
| Godot | 4.4.1.stable.official. This is the **editor binary**, so `OS.is_debug_build() == true`. No release export template is installed in the container, so release-build GDScript was not measured. Release builds skip some debug checks, so the Godot numbers here are an upper bound for Godot itself |
| Node | v22.24.0 (for the JS side of the micro-bench) |
| Run mode | `--headless`. The real binary is called directly, not through the `xvfb-run` shim, so Xvfb is not part of the measurement |

## 2. How AIBenchmarkRunner paces a game, and the fastest faithful setting

Where the time goes between actions (source: `40k/autoloads/AIPlayer.gd`, `40k/autoloads/AIBenchmarkRunner.gd`):

| mechanism | where | effect in a benchmark |
|---|---|---|
| AI action delay | `AIPlayer._process` :186. `_request_evaluation` sets `_eval_timer = _get_effective_action_delay()`. With both seats AI, **spectator mode** applies: `SPECTATOR_ACTION_DELAY 0.5 s / spectator speed (1.0)`, with a floor of `MIN_ACTION_DELAY 0.05`. | At most **one `_evaluate_and_act` per frame**, and only after 0.5 s of *game* time. `delta` is scaled by `Engine.time_scale`, so the delay is 0.5 / time_scale real seconds |
| `Engine.time_scale` | Runner :461, `maxf(1.0, --bench-time-scale)`. The default is **3** | Scales every `delta`, `create_timer` and the watchdog. It does not scale `Time.get_ticks_msec` gates (stall breaker `GATE_*`, runner `max_seconds`/`STALL_SECONDS`) |
| Watchdog | `AIPlayer` `WATCHDOG_TIMEOUT 2.0` (game time) | Forces an evaluation if the AI should act and none is pending. It is a backstop, and only requests an evaluation |
| Runner watch loop | `_watch_loop` :546, `create_timer(0.5)` | Checks `game_ended`, `max_seconds` and stalls. It does not drive play |
| Deferred work | `call_deferred` for phase completion, advance moves, reactive stratagems, rapid ingress | Runs at the end of the same frame, so it adds no wait |
| Frame loop | `project.godot` sets no `max_fps`. Headless has no vsync | Frames are uncapped. A frame with no AI step still costs about 6–12 ms of CPU, because the battle scene's `_process` callbacks run, so **idle waiting burns CPU** (CPU ≈ wall) |
| `--bench-max-seconds` | Wall-clock cap. The runner's default is 600 | Use a large value (100000) or long games end as `timeout` |

**Fastest faithful setting: `--bench-time-scale=1000`.** With it the delay is 0.5 ms, so the AI acts every frame. Any value of about 100 or more gives the same effect. Faithfulness was checked with the profiler's action digest and Godot's own `NetworkManager.compute_state_hash()`:

| run (Custodes vs Orks, seed 1001) | actions | action digest | final state hash |
|---|---|---|---|
| ts=3 (runner default), full game | 876 | 1539837723 | 233370637 |
| ts=1000, full game | 876 | 1539837723 | 233370637 |
| ts=1000 + `--prof-detach-ui`, full game | 876 | 1539837723 | 233370637 |
| ts=1000 + `-d --profiling`, full game | 876 | 1539837723 | 233370637 |
| ts=3 / 30 / 1000, stopped at round 2 | 181 | 2485095442 (all three) | 59909731 (all three) |

The Orks vs Custodes seed 1001 game was also identical with and without the UI: 988 actions, digest 3504306350, hash 2466972530. The 876-action game also matches the replay bundle in `40k/tools/parity/README.md` (876 actions, P1 89 VP).

## 3. Method

- Tools (pure tooling, no game code changed):
  - `40k/tools/parity/run_ai_speed.sh` (**new**): runs one game under `/usr/bin/time -v`, with a lock so only one game runs at a time, and records the load average before and after.
  - `profile_ai_speed.gd`: an observer that classifies each frame as AI step, active or idle, reads `AIPlayer._perf_usec`, computes the digest, and has the `--prof-detach-ui` experiment.
  - `ai_speed_report.py`: builds the tables and parses the profile.
  - `bench_geometry_primitive.gd` and `bench_geometry_primitive.node.ts`: the geometry micro-bench pair.
- Fixtures: `asym_2000_predeploy` (Custodes P1 vs Orks P2) and the seat-swapped `asym_orks_custodes_2000_predeploy` (Orks P1 vs Custodes P2). Seeds 1001, 1002 and 1003. All runs use `--bench-11e`. Every game is a full 5-round game, deployment included.
- Command per game:
  `40k/tools/parity/run_ai_speed.sh <out> timed_cvo_1001 asym_2000_predeploy 1001 --bench-time-scale=1000`
  then `python3 40k/tools/parity/ai_speed_report.py <out> --prefix=timed_`.
- Column meanings:
  - "game s" runs from the first phase change to `game_ended`.
  - "setup s" is the runner's fixture load and scene build.
  - "AI-step s" is `AIPlayer._evaluate_and_act`: snapshot, available actions, `decide`, routing the action, and everything that runs synchronously inside the route, including UI signal handlers.
  - "step-frame rest" is the rest of the frames that held an AI step: deferred phase transitions, scoring, objectives, and other nodes' `_process`.
  - "idle" covers frames in which nothing happened.

## 4. Raw results (6 timed full games, UI attached, ts=1000)

| run | seed | rnd | actions | AI steps | decision batches | VP P1 | VP P2 | wall s | user s | sys s | CPU s | max RSS MB | setup s | game s | idle s | AI-step s | step-frame rest s | other active s |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| timed_cvo_1001 | 1001 | 5 | 876 | 519 | 283 | 89 | 12 | 285.3 | 283.7 | 1.6 | 285.3 | 738 | 5.0 | 266.9 | 1.1 | 221.4 | 44.3 | 4.3 |
| timed_cvo_1002 | 1002 | 5 | 1033 | 606 | 312 | 85 | 44 | 326.3 | 325.7 | 1.6 | 327.4 | 737 | 4.5 | 310.0 | 2.1 | 237.4 | 70.4 | 3.8 |
| timed_cvo_1003 | 1003 | 5 | 1032 | 561 | 309 | 77 | 46 | 410.3 | 408.3 | 1.9 | 410.2 | 751 | 5.4 | 389.8 | 1.5 | 292.8 | 95.4 | 4.5 |
| timed_ovc_1001 | 1001 | 5 | 988 | 536 | 317 | 18 | 84 | 440.3 | 439.9 | 1.6 | 441.5 | 760 | 4.5 | 423.5 | 0.6 | 361.6 | 61.3 | 3.8 |
| timed_ovc_1002 | 1002 | 5 | 881 | 503 | 282 | 27 | 68 | 347.3 | 345.0 | 1.6 | 346.7 | 736 | 4.5 | 330.2 | 0.8 | 272.1 | 57.2 | 3.8 |
| timed_ovc_1003 | 1003 | 5 | 969 | 543 | 320 | 41 | 80 | 441.4 | 439.1 | 1.9 | 441.1 | 777 | 5.1 | 423.1 | 1.1 | 355.7 | 66.3 | 4.3 |
| **median** | | 5 | **978.5** | **539.5** | 310.5 | | | **378.8** | 376.7 | 1.6 | **378.5** | **744** | 4.8 | **360.0** | 1.1 | 282.5 | 63.8 | 4.1 |

(In the cvo/ovc tags, the first army named is P1, so the Custodes won all six games: in the ovc rows the Custodes are P2.)

Breakdown of the AI step from `AIPlayer._perf_usec` (seconds per game):

| run | snapshot | available actions | decide (all) | decide: Movement | Shooting | Charge | route action | check_all_objectives |
|---|---|---|---|---|---|---|---|---|
| cvo_1001 | 4.5 | 27.4 | 67.3 | 57.3 | 6.3 | 2.9 | 81.4 | 14.9 |
| cvo_1002 | 4.6 | 37.0 | 52.7 | 34.4 | 9.4 | 8.0 | 97.3 | 12.7 |
| cvo_1003 | 4.8 | 47.2 | 50.0 | 30.9 | 12.4 | 5.9 | 120.9 | 17.3 |
| ovc_1001 | 4.3 | 36.1 | 154.6 | 138.2 | 9.4 | 6.3 | 115.2 | 14.6 |
| ovc_1002 | 4.2 | 29.7 | 110.5 | 94.8 | 9.3 | 5.8 | 95.5 | 14.0 |
| ovc_1003 | 4.9 | 38.8 | 137.0 | 117.3 | 11.7 | 7.4 | 124.5 | 16.1 |
| **median** | 4.6 | 36.5 | 88.9 | | | | 106.2 | 14.7 |

- Per AI step (median): decide is 165 ms, available actions 68 ms, route 197 ms (UI handlers included).
- Movement decisions are 60–90 % of all decide time.
- With the Orks as P1, the decide time is about double (110–155 s against 50–67 s), almost all of it in Movement. Only a Custodes-P1 game was profiled. In that game the biggest part of decide is `_decide_reserves_arrival` together with objective OC scoring; see §5.3.

Other runs, same machine:

| run | actions | wall s | CPU s | max RSS MB | game s | idle s | AI-step s | step-frame rest s | other active s |
|---|---|---|---|---|---|---|---|---|---|
| ref_ts3_cvo_1001 (runner default pacing) | 876 | 348.4 | 332.4 | 741 | 327.9 | **45.1** (3,664 idle frames) | 241.3 | 41.5 | 5.4 |
| detach_cvo_1001 (UI signal links cut) | 876 | 208.3 | 207.4 | 690 | **186.8** | 0.9 | 167.8 | 17.9 | 5.6 |
| detach_ovc_1001 (UI signal links cut) | 988 | 374.4 | 374.6 | 692 | **355.0** | 0.6 | 325.1 | 29.1 | 5.0 |
| prof_cvo_1001 (`-d --profiling`) | 876 | – | – | – | 380.2 (1.42× profiler overhead) | 1.6 | 312.9 | – | – |

## 5. Where the time goes

### 5.1 Time split for one game (Custodes vs Orks, seed 1001, all runs identical in play)

| component | seconds | share of the runner-default game (348 s wall) | how measured |
|---|---|---|---|
| Process start, scene setup, teardown | 20.5 | 6 % | wall − game time (ts=3 run) |
| **Pacing waits (idle frames)** | 45.1 | **13 %** | idle frames at ts=3. At ts=1000 this is 1.1 s |
| **UI reacting to the game** (MovementController/ChargeController refreshes, Main `_on_ai_action_taken`, game log panel, token `_draw`, per-frame `_process`) | 80.1 | **23 %** | game time ts=1000 attached (266.9) − detached (186.8). Ork-P1 game: 68.5 s (16 %) |
| AI `decide` | 73.3 | 21 % | `_perf_usec` decide_* (detached run) |
| `get_available_actions` (once per AI step) | 29.5 | 8 % | `_perf_usec` (detached) |
| Rules: routing and executing the action (no UI) | 51.2 | 15 % | `_perf_usec` route_action (detached) |
| Snapshot for the AI | 3.9 | 1 % | `_perf_usec` (detached) |
| Phase transitions, scoring, objectives, deferred work, rest of the step | ~33 | 9 % | detached step-frame rest 17.9 + other active 5.6 + unclassified step rest 10.1 |
| Logging and recording (stdout prints, DebugLogger, GameEventLog, ReplayManager incremental saves) | ~6 | ~2 % | spread over the rows above. 213k stdout lines × 2.3 µs + 65k DebugLogger lines × 21.4 µs (logbench) + ReplayManager/GameEventLog in the profile (÷1.42 overhead) |

The rows come from three runs of the same game (ts=3, ts=1000 attached, ts=1000 detached), and they overlap only where noted. The detached rows add up to the detached game time within ±3 %, because frame classification is coarse.

**Share a synchronous JS loop removes outright** (no frames, no timers, no UI, one process for many games):
- At the runner's default pacing: 45 (waits) + 80 (UI) + 20 (process and setup) + ~6 (logging) ≈ **150 s of 348 s, about 43 %**.
- At ts=1000: 80 (UI) + 18 (process and setup) + ~6 (logging) + 1 (waits) ≈ 105 s of 285 s, **about 37 %**. Pure waiting is only 0.4 % of the 285 s.
- At the in-game spectator speed (ts=1): 519 AI steps × 0.5 s ≈ **260 s of pure waiting** per game, on top of the compute.

What remains is the UI-free compute: **187 s (CvO 1001)** and **354 s (OvC 1001)** of debug-build GDScript. For the six-game median, about **280 s** (360 s × ~0.77 to remove the UI).

### 5.2 Script profile (prof_cvo_1001, `-d --profiling`, 401.6 s summed self)

Read the profile with this caveat: Godot 4.4's script profiler gives the emitter the time of script callbacks run by `emit_signal`. `ChargePhase._process_skip_charge` self (22.8 s) equals `ChargeController._on_charge_unit_skipped` total (22.8 s), and `MovementPhase._process_stage_model_move` self (30.3 s) is about `MovementController._on_model_drop_committed` (30.1 s). The "engine 87 %" category therefore includes UI. `ai_speed_report.py` now prints this caveat. The UI share in §5.1 comes from the detach experiment.

Inclusive totals of entry points:

| function | total s | calls |
|---|---|---|
| `AIPlayer._evaluate_and_act` | 317.4 | 519 |
| `NetworkIntegration.route_action` → `BasePhase.execute_action` | 169.1 | 974 |
| `AIDecisionMaker.decide` | 93.5 | 519 |
| `PhaseManager.get_available_actions` | 43.2 | 519 |
| `PhaseManager._on_phase_completed` | 29.1 | 64 |
| `MissionManager.check_all_objectives` | 19.1 | 255 |
| UI entry points (signal handlers, `_process`, `_draw`; nested ones double-counted) | 118.6 | – |

**Engine hot spots** (inclusive; these are what the AI and the rules call):

| function | total s | self s | calls | note |
|---|---|---|---|---|
| `RulesEngine._check_units_in_engagement_range` | 105.6 | 2.5 | 459,186 | **all model pairs between two units, recomputed for each query** |
| `RulesEngine.is_unit_engaged` | 92.3 | 0.5 | 27,502 | |
| `Measurement.model_to_model_distance_px` | 72.9 | 7.0 | 4,342,816 | |
| `Measurement.is_in_engagement_range_shape_aware` | 72.8 | 1.2 | 3,844,652 | the micro-benched primitive |
| `MissionManager.model_oc` | 65.8 | 0.4 | 90,747 | calls `is_unit_engaged` |
| `TerrainManager.get_engagement_range_for_positions` → `is_barricade_between` | 52.3 / 48.8 | 21.6 | 3,848,911 | scans 44 terrain features per pair |
| `Measurement.create_base_shape` | 42.8 | 24.4 | 9,990,812 | a new shape object per distance call |
| `GameStateData._deep_copy_dict` | 39.6 | 10.1 | 1,792,709 | snapshots and state copies |
| `RulesEngine.get_eligible_targets` | 27.8 | 0.1 | 400 | |
| `GameStateData.create_snapshot` | 14.5 | 0.1 | 1,404 | |

### 5.3 Top 10 hottest AI functions

AIDecisionMaker's own self time is only **7.5 s (2 %)**. The AI's cost is almost all in the engine queries it calls.

| # | by inclusive time | total s | calls | | by self time | self s | calls |
|---|---|---|---|---|---|---|---|
| 1 | `_decide_movement` | 78.8 | 142 | | `_position_collides_with_deployed` | 2.17 | 51,517 |
| 2 | `_evaluate_all_objectives` | 62.9 | 113 | | `_model_movement_radius_px` | 1.23 | 3,868,187 |
| 3 | `_decide_reserves_arrival` | 61.5 | 23 | | `_path_blocked_by_terrain` | 0.31 | 5,326 |
| 4 | `_ai_model_oc` (→ `MissionManager.model_oc`) | 52.7 | 71,699 | | `_get_model_position` | 0.28 | 781,102 |
| 5 | `_unit_alive_oc` | 50.9 | 20,641 | | `_line_intersects_polygon` | 0.28 | 222,903 |
| 6 | `_score_reserves_deployment` | 35.8 | 64 | | `_objective_at_pos` | 0.22 | 89,299 |
| 7 | `_compute_reinforcement_positions` | 23.1 | 39 | | `_get_omni_scrambler_positions_from_snapshot` | 0.19 | 2,441 |
| 8 | `_held_dup_landing_objectives` | 22.9 | 39 | | `_evaluate_all_objectives` | 0.16 | 113 |
| 9 | `_select_movement_action` | 17.0 | 117 | | `_get_alive_models_with_positions` | 0.14 | 85,659 |
| 10 | `_reachable_contest_oc` | 16.2 | 565 | | `_mission_manager` | 0.12 | 161,131 |

`_evaluate_all_objectives` costs 0.56 s per call. Most of that is OC, and OC asks "is this unit engaged?" for every model of every unit near every objective, with no cache.

### 5.4 Logging cost (`--prof-logbench`, 20,000 calls each)

| path | µs per call |
|---|---|
| `print()` of an 80–90 char AIPlayer line | 2.28 |
| `DebugLogger.info` with a small context dict | 21.4 |
| `"%s %d %s" %` format | 0.60 |

Per game, there are about 213k stdout lines (21.5 MB) and about 65k DebugLogger lines (9.6 MB). That is about 0.5 s + 1.4 s, plus ReplayManager and GameEventLog work: about 2 % in total. Logging is not a bottleneck. Per CLAUDE.md the logs stay; the web engine routes them through an injected logger, which can be a no-op in simulation.

## 6. GDScript vs JS factor, and the games/sec estimate

### 6.1 Measured micro-bench (same model pairs, same machine)

| primitive | Godot 4.4.1 (debug) µs/call | Node 22 µs/call | factor |
|---|---|---|---|
| engagement-range check, 32 mm vs 32 mm in range | 8.93 | 0.271 | **33×** |
| same, far apart | 8.65 | 0.269 | **32×** |
| same, 90×52 oval (rotated) vs 32 mm | 14.57 | 0.465 | **31×** |
| barricade scan over 44 terrain features (`get_engagement_range_for_positions` vs JS loop) | 7.80 | 0.059 | **133×** |

Godot: `bench_geometry_primitive.gd --n=200000`, which calls the real autoload code. JS: `bench_geometry_primitive.node.ts 2000000`, which calls the web port's `inEngagementRange` from `web/packages/engine/src/geometry`. The barricade JS loop is a simplified common path, so 133× is the optimistic end.

### 6.2 ESTIMATE of achievable JS games/sec/core (an estimate, not a measurement)

Reasoning, step by step:
1. **Work a JS loop must still do.** This is the UI-free Godot compute: about **187–354 s per game, median about 280 s** (§5.1). Waits, UI, process setup and most logging disappear.
2. **Straight 1:1 port.** Apply a factor to that compute:
   - 33× is measured on the hottest kind of code: geometry over small dicts, which is about a third of the profile.
   - Dictionary-heavy AI scoring and state copying probably gain less. Part of Godot's cost there is already native C++ (`Dictionary.duplicate`, `Geometry2D`, JSON), where JS gains about 1–3×. So use **10× as the pessimistic bound**.
   - Use **60× as the optimistic bound**, for monomorphic numeric loops like the barricade scan.
   - Result: 280 s / (10…33…60) ≈ **28 s … 8.5 s … 4.7 s per game**, which is **about 0.04 … 0.12 … 0.21 games/s/core**.
3. **A floor that shows the need for algorithmic change.** The game makes about 3.85 M engagement-range model-pair checks. At 0.27–0.47 µs each in JS, that alone is **1.0–1.8 s per game**, which is already over the 1 s budget before any other work. The 1 s budget is **about 1.8 ms per AI step**, covering decide, engine and apply, at about 540 steps per game.
4. **Redundancy the profile shows can be removed by design.** This is consistent with §2.3 rules 1 and 2: plain state, and changes as diffs.
   - Engagement and engaged status: about 105 s inclusive in the profile. Cache it per unit pair, keyed on a positions version. Positions change only on a few hundred of the ~900–1,000 actions per game.
   - OC per unit per objective: `model_oc` is 66 s. Cache it per state version.
   - Deep copies and snapshots: about 40 s inclusive. Use immutable state or structural sharing, with no per-step snapshot.
   - `get_available_actions` from scratch every step: 43 s.
   - These overlap, but together they cover more than half of the profiled compute. Most of their cost is recomputing an answer that has not changed.
   - Assume they cut the ported work by 3–5×. The central straight-port 8.5 s then becomes **about 1.7–2.8 s per game, so 0.35–0.6 games/s/core**.
5. **The last factor of 2 to 3** has to come from the Movement decide. Its candidate search (reserves arrival, objective assignment) is 60–90 % of decide time, and it doubles when the Orks are P1. Options are early cut-offs, incremental scoring and fewer candidate positions per unit, with parity checked by the 13 AI exams and the statistical-parity benchmarks.

**Estimate:**

| port | seconds per game | games/s/core |
|---|---|---|
| straight 1:1 port | ~8.5 (range 4.7–28) | **~0.1** (0.04–0.2) |
| port + engine caches (engagement/OC per state version, no deep copies, incremental available actions) | ~2 (1.7–2.8) | **~0.5** (0.35–0.6) |
| + bounded Movement candidate search | ≤ 1 | **≥ 1** (target), plausible but not demonstrated |

Unknowns that move these numbers:
- No release-build Godot measurement. A release build would shrink the Godot side, not the JS side.
- JS factors for dictionary-heavy AI code are unmeasured. Next step: port one AI scorer, for example `_unit_alive_oc` plus `model_oc`, and bench it the same way.
- Whether parity with the Godot oracles survives the caching. It should, because caches keyed on state version return the same answers.

**Parallelism:** Godot's RSS is about 740 MB per game process, so 4 processes fit on this box. A JS worker should need a small fraction of that, so `worker_threads` per core is not memory-bound.

## 7. Reproduce

```bash
export PATH="$HOME/bin:$PATH"
godot --headless --path 40k --import            # once per fresh clone
apt-get install -y time                         # GNU time, if /usr/bin/time is missing
OUT=/tmp/speed
for s in 1001 1002 1003; do
  40k/tools/parity/run_ai_speed.sh $OUT timed_cvo_$s asym_2000_predeploy $s --bench-time-scale=1000
  40k/tools/parity/run_ai_speed.sh $OUT timed_ovc_$s asym_orks_custodes_2000_predeploy $s --bench-time-scale=1000
done
40k/tools/parity/run_ai_speed.sh $OUT detach_cvo_1001 asym_2000_predeploy 1001 --bench-time-scale=1000 --prof-detach-ui
GODOT_PRE="-d --profiling" 40k/tools/parity/run_ai_speed.sh $OUT prof_cvo_1001 asym_2000_predeploy 1001 --bench-time-scale=1000
python3 40k/tools/parity/ai_speed_report.py $OUT --prefix=timed_
python3 40k/tools/parity/ai_speed_report.py $OUT --profile=prof_cvo_1001 --top=12
G=/root/.cache/godot/Godot_v4.4.1-stable_linux.x86_64
$G --headless --path 40k -s tools/parity/profile_ai_speed.gd -- --prof-logbench --prof-out=$OUT/logbench.json
$G --headless --path 40k -s tools/parity/bench_geometry_primitive.gd -- --n=200000 --out=$OUT/geom_gd.json
node 40k/tools/parity/bench_geometry_primitive.node.ts 2000000
```

A full set (6 timed, 1 ts=3 reference, 2 detached, 1 profiled) takes about 70 minutes of wall time, one game at a time.
