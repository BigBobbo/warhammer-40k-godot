# AI3 — measured and parked perf levers (2026-12-23, cp12)

Profile: g20 R2 · P1 · MOVEMENT → end of R2, what-if play-outs, AI policy, single core
(cp12 + 627bbd3d7 + 8f9653ea2 + f8edc4704, optionally Y1 38e17e9e3 / AI2 64d98c182).
Landed: 627bbd3d7 (reserves objective-eval memo, −14%), 8f9653ea2 (reserves candidate
loop, −6%), f8edc4704 (per-model objective in-range / gap memo, −2% CPU).

## Parked: LoS broadphase (per-line terrain cull) — needs a float error proof

Per enhancedHasLos table MISS (10 163 misses / 12 play-outs): 44 pieces, the pair prefilter
(pieceMayBeTouched) keeps 31.6 (72 %), 29 sample lines tested on average; 9.3 M (line, piece)
tests, 46 M edge tests.

| per-line cull | (line, piece) tests / edges skipped | projected gain |
|---|---|---|
| A. the pair prefilter's own proven bound, per line (pieceLinesMayHit with one line) | 9 % / 9 % | < 0.5 % |
| B. plain piece box + 2 px per line | 75 % / 75 % | ≈ 2–3 % (narrowphase segmentTruthyHitsPolygonEdgePx ≈ 3 % self, enhancedHasLos 6.2 % incl.) |

A is exact but weak: the bound it uses ("a non-near-parallel segment reports a hit within 1.6
segment lengths", godot2d.ts) grows every edge box by 2 × length + 2 px; terrain edges are long.
B is NOT exact as is (a near-collinear line can report a hit past an edge's end:
los-prefilter-exact.test.ts). Making it exact: per line, an edge at angle ≥ θ to the line can only
report its crossing within slack / sin θ of the true one (box + that slack), near-parallel edges
kept; terrain edges have few distinct directions, so the angle test is per piece and cheap. Needs a
float32 proof + a dual-compute check (W40K_LOS_CHECK style) over the mid-game, bench seeds and the
LoS fuzz goldens. Shrinks with C1's worker-wide LoS table (it only speeds misses). Coordinator:
parked (2026-12-23).

## Measured, not a lever

- **End-of-Movement stratagem window (openStratagemWindowBothPlayers, 10.6 %).** One
  withEpochCaches region over offers + aiDecideWindow: 0 % (10.6 → 10.5 %). The three snap-target
  computations are different queries (unit-level keysOnly offer; every shooter model ×
  target in buildSnapAssignments11e; the follow-up after the use's writes); their cost is LoS
  table misses (enhancedHasLos 6.2 % of 6.7 % losLookup) → C1's worker-wide table.
- **Engine availableActions (≈ 8 %).** 0 of 1611 calls repeat on the same (state, epoch): a per-epoch
  memo never hits. Per-phase eligibility scans (shooting hasEligibleTarget 2.4 %, movement
  isUnitEngaged 1.8 %, charge 1.8 %, fight 1.5 %) are already scalar-optimised; a cross-epoch memo
  needs full dependency capture. Only exact idea left: a centre-distance prefilter on the ER checks
  (< 1 %).
- **Remaining AI-side** (after the landed memos): getOcAtPosition ≈ 2.5 %, minMoves ≈ 2.1 %, the
  rapid-ingress evaluator's formation loop (evaluators.ts:771, the same obstacle-grid hoist as
  8f9653ea2) ≈ 1 %.

## AI movement collision / move-staging (coordinator 2026-12-23 evening) — no exact lever ≥ 2 %

Tree: claude/w40k-ai3-movement 8ddd84879 (cp13). whatif `bench-game.ts`, 3 seeds, AI policy, single core,
`--cpu-prof`; shares are of the samples under `runPlayout` (startup / module compile excluded).

| inclusive % of play-out time | ironhands | orks |
|---|---|---|
| decideMovement | 19.1 | 16.7 |
| computeMovementTowardTargetImpl | 16.2 | 9.2 |
| tryMoveWithCollisionCheck | 9.7 | 3.6 |
| resolveMovementCollision | 4.5 | 1.3 |
| canMoveThrough11eAdapter (all callers) | 3.3 | 1.6 |
| ↳ piecesForMoveThrough (prefilter scan) | 0.9 | 0.5 |
| ↳ terrainFeatures() getter | 0.3 | 0.2 |
| ↳ sweptBaseHitsPiece (narrowphase) | 1.4 | 0.6 |
| pathBlockedByTerrain (legacy polygon rule) | 2.3 | 1.6 |
| ↳ unitCanPassMemo (2 WeakMap lookups / piece / call) | 0.35 | 0.31 |
| estimateChargeTerrainPenalty | 1.6 | 1.8 |
| normalMoveTerrainPenalty | 0.7 | 1.1 |
| modelOverlapsAnyWall | 1.3 | 0.5 |
| destReallyOverlaps | 1.2 | 0.9 |
| buildObstacleGrid | 0.5 | 0.0 |

Model-vs-model collision is small (positionCollidesWithDeployed 0.4 %, buildObstacleGrid 0.5 %);
the cost is the terrain queries every candidate makes.

Exact-key repeats over the whole run (temporary counters, reverted):

| query | ironhands calls / repeats | orks calls / repeats |
|---|---|---|
| can_move_through_11e (terrain, kw, from, to, model) | 37 865 / 9 233 (24 %) | 6 512 / 541 (8 %) |
| model_overlaps_any_wall (terrain, dest, base, kw) | 22 056 / 3 556 (16 %) | 3 501 / 50 (1 %) |
| charge terrain penalty (terrain, from, to, fly, kw) | 4 093 / 430 (11 %) | 1 070 / 41 (4 %) |
| computeMovementTowardTarget (all args, same snapshot) | 289 / 0 | 155 / 0 |

Ceilings (ironhands, the larger root): result memos ≈ 0.8 % (move-through) + 0.2 % (wall) + 0.2 %
(penalty), less the key-building cost; hoists — a per-(terrain array, keywords) non-passable
polygon list for pathBlockedByTerrain (≈ 0.4 %), a spatial index for piecesForMoveThrough
(≤ 0.6 %), the terrainFeatures() getter per decision (≤ 0.3 %), per-obstacle bound radius in
destReallyOverlaps (≈ 0.4 %). Each lever < 1 %, all together ≈ 1.5–2 % on ironhands and < 1 % on
orks: under the 2 % bar per lever, so none was built. On g20, decideMovement's 37.6 % is 30.2 %
reserves arrival (AI1's memo); the non-reserves movement share is ≈ 7 %.
