# Phase 4 exit harness

200 play-outs per option, 3 options per root, seeds base 1, 4 cores.

## Node, 4 worker_threads, policy ai, horizon: default, after round 1 (orks-vs-custodes), 2 (ironhands-vs-wolves)

### orks-vs-custodes — 3 options × 200 play-outs

Turn start: R1 · P1 · COMMAND. Furthest point reached: **R2 COMMAND** (130 actions). 600 play-outs in 39.71 s with 4 worker(s): 15.11 play-outs/s, 3.78 per worker.

Player 1's side. Figures over valid play-outs: stop "game_end", or "horizon" (stopped after the horizon round: VP, points and the VP leader at that point). Play-outs that stopped on an error or got stuck are excluded and listed below.

| option | valid / run (game end or horizon) | win (95% CI; at a horizon: VP leader) | VP margin mean [95% CI] (p10–p90) | pts lost / killed, mean [95% CI] | vs baseline, VP margin (paired) |
|---|---|---|---|---|---|
| Policy plays | 200/200 | 19.5% [14.6%–25.5%] | -0.5 [-0.8…-0.2] (-3–3) | 53 [47…59] / 0 [0…0] | baseline |
| Replace Engage on All Fronts (back to deck, draw new — 1 CP) | 200/200 | 13.5% [9.4%–18.9%] | -0.7 [-1.0…-0.4] (-5–2) | 52 [47…58] / 0 [0…0] | -0.2 [-0.5…0.0] over 200 seeds both finished |
| Replace Overwhelming Force (back to deck, draw new — 1 CP) | 200/200 | 11.0% [7.4%–16.1%] | -0.8 [-1.1…-0.5] (-5–1) | 52 [47…58] / 0 [0…0] | -0.3 [-0.6…-0.0] over 200 seeds both finished |

| where play-outs stopped | stop | count | reason | seeds (first 5) |
|---|---|---|---|---|
| R2 COMMAND | horizon | 600 |  | 998035832, 642414226, 1211437775, 1119464774, 731736096 |

### ironhands-vs-wolves — 3 options × 200 play-outs

Turn start: R2 · P2 · COMMAND. Furthest point reached: **R3 COMMAND** (137 actions). 600 play-outs in 38.19 s with 4 worker(s): 15.71 play-outs/s, 3.93 per worker.

Player 2's side. Figures over valid play-outs: stop "game_end", or "horizon" (stopped after the horizon round: VP, points and the VP leader at that point). Play-outs that stopped on an error or got stuck are excluded and listed below.

| option | valid / run (game end or horizon) | win (95% CI; at a horizon: VP leader) | VP margin mean [95% CI] (p10–p90) | pts lost / killed, mean [95% CI] | vs baseline, VP margin (paired) |
|---|---|---|---|---|---|
| Policy plays | 200/200 | 18.0% [13.3%–23.9%] | 0.6 [0.4…0.8] (0–2) | 0 [0…0] / 0 [0…0] | baseline |
| DECLINE_WINDOW_STRATAGEM window_id=phase_start | 200/200 | 18.0% [13.3%–23.9%] | 0.6 [0.4…0.8] (0–2) | 0 [0…0] / 0 [0…0] | 0.0 [0.0…0.0] over 200 seeds both finished |
| USE_WINDOW_STRATAGEM context={"variant_id":"assault"} strata | 200/200 | 18.0% [13.3%–23.9%] | 0.6 [0.4…0.8] (0–2) | 0 [0…0] / 2 [-0…5] | -0.0 [-0.1…0.0] over 200 seeds both finished |

| where play-outs stopped | stop | count | reason | seeds (first 5) |
|---|---|---|---|---|
| R3 COMMAND | horizon | 600 |  | 998035832, 642414226, 1211437775, 1119464774, 731736096 |

### Where the wall time went

Worker time = workers x pool wall, split into play-out compute, scenario load (module import + engine data, first shard per worker) and idle (start-up, messaging, structured clone of root and results, end-of-run imbalance). Aggregation = branch() after the pool (summaries, paired comparisons).

| root | wall s | pool s | aggregation s | worker time s | compute | scenario load | idle | shards |
|---|---|---|---|---|---|---|---|---|
| orks-vs-custodes | 39.71 | 39.68 | 0.024 | 158.7 | 154.5 s (97.3%) | 0.00 s (0.0%) | 4.28 s (2.7%) | 45 |
| ironhands-vs-wolves | 38.19 | 38.17 | 0.017 | 152.7 | 152.4 s (99.8%) | 0.00 s (0.0%) | 0.32 s (0.2%) | 45 |
