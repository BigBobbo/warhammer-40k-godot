# Phase 4 exit harness

200 play-outs per option, 3 options per root, seeds base 1, 4 cores.

## Node, 4 worker_threads, policy ai, horizon: default, after round 1 (orks-vs-custodes), 2 (ironhands-vs-wolves), 2 (g20-reserves)

### orks-vs-custodes — 3 options × 200 play-outs

Turn start: R1 · P1 · COMMAND. Furthest point reached: **R2 COMMAND** (130 actions). 600 play-outs in 38.58 s with 4 worker(s): 15.55 play-outs/s, 3.89 per worker.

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

Turn start: R2 · P2 · COMMAND. Furthest point reached: **R3 COMMAND** (137 actions). 600 play-outs in 38.02 s with 4 worker(s): 15.78 play-outs/s, 3.95 per worker.

Player 2's side. Figures over valid play-outs: stop "game_end", or "horizon" (stopped after the horizon round: VP, points and the VP leader at that point). Play-outs that stopped on an error or got stuck are excluded and listed below.

| option | valid / run (game end or horizon) | win (95% CI; at a horizon: VP leader) | VP margin mean [95% CI] (p10–p90) | pts lost / killed, mean [95% CI] | vs baseline, VP margin (paired) |
|---|---|---|---|---|---|
| Policy plays | 200/200 | 18.0% [13.3%–23.9%] | 0.6 [0.4…0.8] (0–2) | 0 [0…0] / 0 [0…0] | baseline |
| DECLINE_WINDOW_STRATAGEM window_id=phase_start | 200/200 | 18.0% [13.3%–23.9%] | 0.6 [0.4…0.8] (0–2) | 0 [0…0] / 0 [0…0] | 0.0 [0.0…0.0] over 200 seeds both finished |
| USE_WINDOW_STRATAGEM context={"variant_id":"assault"} strata | 200/200 | 18.0% [13.3%–23.9%] | 0.6 [0.4…0.8] (0–2) | 0 [0…0] / 2 [-0…5] | -0.0 [-0.1…0.0] over 200 seeds both finished |

| where play-outs stopped | stop | count | reason | seeds (first 5) |
|---|---|---|---|---|
| R3 COMMAND | horizon | 600 |  | 998035832, 642414226, 1211437775, 1119464774, 731736096 |

### g20-reserves — 3 options × 200 play-outs

Turn start: R2 · P1 · MOVEMENT (action 214), a recording (tracked: not a gate). Furthest point reached: **R3 COMMAND** (282 actions). 600 play-outs in 156.22 s with 4 worker(s): 3.84 play-outs/s, 0.96 per worker.

Player 1's side. Figures over valid play-outs: stop "game_end", or "horizon" (stopped after the horizon round: VP, points and the VP leader at that point). Play-outs that stopped on an error or got stuck are excluded and listed below.

| option | valid / run (game end or horizon) | win (95% CI; at a horizon: VP leader) | VP margin mean [95% CI] (p10–p90) | pts lost / killed, mean [95% CI] | vs baseline, VP margin (paired) |
|---|---|---|---|---|---|
| Policy plays | 200/200 | 74.5% [68.0%–80.0%] | 4.4 [3.9…4.8] (0–8) | 169 [159…178] / 91 [80…102] | baseline |
| End movement now | 200/200 | 83.5% [77.7%–88.0%] | 3.2 [2.8…3.6] (-2–6) | 26 [22…31] / 2 [-0…4] | -1.2 [-1.7…-0.6] over 200 seeds both finished |
| Deffkilla Wartrike remains stationary | 200/200 | 74.0% [67.5%–79.6%] | 4.3 [3.8…4.8] (0–8) | 165 [156…175] / 93 [83…104] | -0.1 [-0.4…0.3] over 200 seeds both finished |

| where play-outs stopped | stop | count | reason | seeds (first 5) |
|---|---|---|---|---|
| R3 COMMAND | horizon | 600 |  | 998035832, 642414226, 1211437775, 1119464774, 731736096 |

### Where the wall time went

Worker time = workers x pool wall, split into play-out compute, scenario load (module import + engine data, first shard per worker) and idle (start-up, messaging, structured clone of root and results, end-of-run imbalance). Aggregation = branch() after the pool (summaries, paired comparisons).

| root | wall s | pool s | aggregation s | worker time s | compute | scenario load | idle | shards |
|---|---|---|---|---|---|---|---|---|
| orks-vs-custodes | 38.58 | 38.56 | 0.020 | 154.2 | 150.0 s (97.3%) | 0.00 s (0.0%) | 4.19 s (2.7%) | 45 |
| ironhands-vs-wolves | 38.02 | 38.01 | 0.013 | 152.0 | 151.7 s (99.8%) | 0.00 s (0.0%) | 0.31 s (0.2%) | 45 |
| g20-reserves | 156.22 | 156.21 | 0.012 | 624.8 | 621.5 s (99.5%) | 0.00 s (0.0%) | 3.36 s (0.5%) | 45 |
