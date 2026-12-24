# Mid-game profile on tree 9.3 + lever 5 (C1, 2026-12-23)

## Setup

- **Tree:** perf-tree-9.3.sh (tree bc86c207…) plus C1 f8173f7c2, the worker-wide LoS tables.
- **Recipe:** g20 Orks vs Custodes, R2 · P1 · MOVEMENT → end of R2. Session from
  `e2e-midgame.ts --n 200 --horizon 2 --seed 4020`.
- **Profile:** `node --cpu-prof scripts/midgame-prof.ts --n 150 --option 0`, single core, 150 play-outs,
  508 ms per play-out under the profiler (461 ms without it), 76.9 s sampled.

## Top 10 self time

| % | function |
|---|---|
| 7.02 | (garbage collector) |
| 3.40 | `get` ai/src/gd.ts:12 (the AI's generic getter, spread over many callers) |
| 2.28 | `copy` engine/src/core/structured-clone.ts:50 (kill-scan snapshot 0.51, snapBoard 0.31, AI decide 0.25, …) |
| 1.90 | (anon) ai/src/util.ts:295 (resolveFormationCollisions) |
| 1.89 | `segmentIntersectsSegmentPx` geometry/godot2d.ts:14 |
| 1.77 | `closestEdgePointPx` geometry/bases.ts:150 |
| 1.59 | `get` effects/variant.ts:9 |
| 1.58 | `isPointInPolygonPx` geometry/godot2d.ts:81 |
| 1.37 | `circlesDistancePx` rules/state-geometry.ts:109 |
| 1.34 | `erModelOf` rules/engagement.ts:135 |

## Top 10 inclusive (work functions, not the driver and dispatch frames)

| % | function | owner |
|---|---|---|
| 25.4 | `decideMovement` ai/src/phases/movement.ts:105 | AI3 |
| 15.5 | `decideReservesArrivalIn` ai/src/phases/reserves.ts:128 (after lever 4) | AI3 |
| 11.8 | `evaluateAllObjectives` ai/src/eval/objectives.ts:516 | AI3 |
| 6.7 | `openStratagemWindowBothPlayers` (end of Movement windows) | core / Y3 |
| 4.14 | `modelInRangeOfHosts` missions/objectiveRange.ts:97 | Y1 |
| 4.14 | `resolveFormationCollisions` ai/src/util.ts:322 (reserves) | AI3 |
| 4.12 | `erSet` rules/engagement.ts:113 | rules |
| 4.01 | `checkObjectiveControl` missions/control.ts | Y1 |
| 3.98 | `isUnitEngaged` rules/engagement.ts:267 | rules |
| 3.80 | `unitOcAtPosition` ai/src/eval/objectives.ts:67 | AI3 |

LoS is now small: losLookup 1.18%, enhancedHasLos 0.61%. Lever 5 took most of it.

## Lever 6 (flat model index per tracked state and epoch): not as specified

The engagement pool is real: `erSet` 4.12% inclusive, `erModelOf` 1.48%,
`phaseNoModelOverlaps` + `validateNoOverlaps` 0.7%.

Its largest caller is the fight sequencer's `isUnitEngaged`, 2.34%. That runs INSIDE dispatch, where
`isTrackedState` is false, so the existing erSet memo is off there, and a lever-6 index gated by
isTrackedState would be off too. As specified, lever 6 reaches only the outside-pipeline part, about
1.5%. That is under the 2% bar.

## Next exact candidates (spike first; build only if ≥ 2%)

**A. Objective-range answers keyed on content.** Owners: Y1 (missions/objectiveRange, control) and AI3
(AI objectives).
- Pool: `modelInRangeOfHosts` 4.14% inclusive. `modelInObjectiveRange` 3.34% is called by AI
  `unitOcAtPosition` / `aiModelInObjectiveRange` many times per candidate position, and by
  `checkObjectiveControl`.
- A model-in-objective-range answer is a pure function of the model's geometry key (as in
  modelKeyPart: position, base, rotation) and the objective hosts' content. A content-keyed table,
  shared across actions and play-outs like lever 5, would survive the epoch changes that defeat
  per-epoch memos.
- Projected: ~2–3%, if the spike shows a repeat rate above about 60%. The AI re-tests the same
  positions per candidate.
- Spike: count hits and misses of that key over 50 play-outs, recomputing every hit.

**B. In-pipeline engagement keyed on content.** Owner: rules/engagement, with Y6 for the sequencer.
- Pool: `isUnitEngaged` 3.98% inclusive. Inside dispatch, every query rebuilds each other unit's ErSet
  (erModels + box); ErModels are already content-memoised per model dict.
- An ErSet memo validated by its models' ErModel identities and alive flags (the erModelOf pattern,
  no epoch) works inside the pipeline too. A pair result could follow on the same validation.
- Projected: ~1.5–2.5%.
- Spike: count rebuilds avoidable by identity validation within one dispatch, and across dispatches.

## Not engine-core, for their owners

- AI3's reserves (`decideReservesArrivalIn` 15.5% inclusive, `resolveFormationCollisions` 4.1%) is
  still the largest single block after lever 4.
- `gd.get` is 3.4% self, spread across many callers.
- GC is 7.0%.
