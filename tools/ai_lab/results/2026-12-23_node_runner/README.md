# 2026-12-23 — the AI lab on the Node runner: same games as Godot, ~43x faster

Phase 7 (migration plan: "point the AI lab at the Node benchmark runner"). One paired A/B
campaign played twice with `tools/ai_lab/run_lanes.py`, once by Godot (`--runner godot`) and
once by the Node runner (the default since this change), and read by the lab's own tools.

**Setup:** fixture `mirror_custodes_2000_predeploy`; 11e rules: `--bench-11e --layout take_and_hold_mirror_1`,
with dispositions derived from the seed. Seeds 9001-9004, 3 lanes on a 4-core container.
- Arm M1: P1 baseline (defaults), P2 candidate.
- Arm M2: the seats swapped.
- The candidate is `40k/data/ai_profiles/baseline_2026_08.json` with `CHARGE_MELEE_DAMAGE_WEIGHT` × 1.5.

| | Godot (`--runner godot`) | Node (default) |
|---|---|---|
| games | 8 completed | 8 completed |
| wall time, 8 games | **590 s** (M1 294 s + M2 296 s, plus process start) | **13.8 s** (M1 7.0 s + M2 6.8 s) |
| per game (3 contended lanes) | 123–150 s | 2.2–3.4 s |
| margins M1 / M2 (seeds 9001-9004) | −19/−19, 17/3, −20/−20, −16/−16 | **identical** |
| `determinism_check.py godot node` (outcome, full action log, every decision record) | | **PASS**, both arms: 2611 + 2614 action lines, 1048 + 1064 decision records identical |
| `bench_shard.py` → `bench_merge.py` | E = +1.75 VP (se 1.75, n=4) | **byte-identical** BENCH_RESULT and merge JSON |

Files: `campaign_*.json` (run_lanes summaries), `determinism_godot_vs_node_M*.txt`,
`bench_shard_*.txt` (the BENCH_RESULT lines), `bench_merge_*.json`.

What it took for the records, not only the games, to match Godot's:

- **11e kick-off on a save start.** The Node runner now runs `AIBenchmarkRunner._kick_off`'s 11e set-up:
  - it rebuilds the faction stratagem lists, as Godot does when it loads a save;
  - `_apply_bench_layout`;
  - `initialize_for_game`;
  - `initialize_dispositions_11e`.

  `web/tools/test/ai-lab.test.mjs` 1b checks it: from the save, every recorded game is the one its recorded kick-off produces.
- **AI action log** (`@w40k/ai` driver):
  - reactive decisions are logged, as Godot's `_execute_reactive_action_deferred` does (Command Re-roll, ability re-roll, Counter-offensive, Epic Challenge);
  - window stratagems the AI uses inside an action are logged as Godot's `record_window_stratagem_use`, through the engine's new `ai_window_stratagem_used` event. Ka'tahs are not logged, as in Godot.
- **`determinism_check.py`**: scores are rounded to 9 decimals before the 6-decimal print, so a score on a rounding boundary does not flip on a 1-ulp difference (11.8421875 vs 11.842187500000001).

Not comparable (flagged by run_lanes and the READMEs):
- A **legacy** save start (no 11e flags): Godot scores 10e `hold_objectives` primaries, which the engine does not port. The same seeds then diverge (`mirror_custodes_2000_postdeploy` 7001-7003).
- `rollout.py` (`--bench-override`) and `ai_versions.py` (AB-SEAT: per-seat AI code from a git ref) still need Godot.
