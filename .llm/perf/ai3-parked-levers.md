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
