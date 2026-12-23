# Engine-side profile at the BR1 what-if horizon (C1)

Recipe (SIM's "after 1 round" horizon): exit roots, policy ai, 3 options, seeds base 1, startPhase,
maxRejections 50; orks-vs-custodes `--until-round 1`, ironhands-vs-wolves `--until-round 2` (its root is in R2).
Tree: C1 b3ae2b04c+ (cp13 + C1, lever 5 + LRU). Single-core in-process `branch()` with `--cpu-prof`,
60 play-outs per root (orks 14.1 s, 215 ms/play-out; ironhands 15.5 s, 241 ms/play-out). Shares are of profile time.

Owner = the nearest engine/ai/sim frame on the stack (builtins are charged to it):

| root | engine | ai | GC | sim | other |
|---|---|---|---|---|---|
| orks | 67.6% | 18.9% | 5.1% | 1.2% | 6.9% |
| ironhands | 61.6% | 25.2% | 5.7% | 1.2% | 6.0% |

## Top 10 engine-owned inclusive (below the dispatch / withGameLogSink wrappers, 48.6% / 38.4%)

| # | orks | % | ironhands | % |
|---|---|---|---|---|
| 1 | windows/handler process | 38.4 | windows/handler process | 26.2 |
| 2 | movement process | 16.3 | movement process | 16.0 |
| 3 | openStratagemWindows | 13.2 | transitionToPhase | 10.5 |
| 4 | processWindowQueue | 12.4 | openStratagemWindows | 9.2 |
| 5 | shooting executeAction | 11.2 | withEpochCaches | 8.9 |
| 6 | completePhase | 10.6 | processWindowQueue | 8.8 |
| 7 | transitionToPhase | 10.6 | completePhase | 8.3 |
| 8 | windowOffersFor | 9.0 | getAllWindowOffers | 8.1 |
| 9 | completeMovementPhase | 8.2 | completeMovementPhase | 8.1 |
| 10 | getAllWindowOffers | 8.0 | windowOffersFor | 8.1 |

## Categories (inclusive)

| | orks | ironhands |
|---|---|---|
| stratagem window offers (getAllWindowOffers) | 8.0% | 8.1% |
| — FIRE OVERWATCH offer targets (snap targets → getEligibleTargets) | 4.3% (3.4%) | 5.1% (4.0%) |
| end-of-movement window (openStratagemWindowBothPlayers) | 6.4% | 6.1% |
| phase machine transitionToPhase (window enter 8%, phase enters) | 10.9% | 10.7% |
| — fight enter (initializeFightSequence) | 2.7% | 2.1% |
| applier applyChanges / storedValue / cloneValue | 2.1 / 0.6 / 1.0% | 1.5 / 0.4 / 1.2% |
| cloning cloneStructured / structuredClone | 2.2 / 1.3% | 1.6 / 1.3% |
| objectives checkAllObjectives | 2.1% | 2.1% |
| game-log formatting gdFormat | 1.0% | 0.9% |
| per-play-out setup (root clone + createContext + startPhase) | ~2.2% | ~3.4% |
| GC (self) | 5.1% | 5.7% |

Clone family by caller: top caller 0.46% (inPlaceDiffsOn); no single site above 0.5%.

Worker start-up / hand-off (exit-harness, W = 4, 3 x 200): compute 96.6% (orks, 38.8 s wall) /
97.3% (ironhands, 43.7 s) of worker time; scenario load 0.0 s; idle 3.4% / 2.7% (start-up, messaging,
clones, end-of-run imbalance over 45 shards); aggregation 0.03 s.

## Verdict: no exact engine lever at 2% or more

- FIRE OVERWATCH offers (the largest self-contained block): 0 repeated states across calls (no memo);
  0 of 1,860 near targets prunable by the cheap filters (sneaky / block reason / engaged) before
  getEligibleTargets; the rest is LoS work that lever 5 already caches.
- Setup per play-out, applier, cloning, objectives and log formatting are each under about 2%,
  and the cloning is spread over many callers.
