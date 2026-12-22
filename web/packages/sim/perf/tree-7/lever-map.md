# Lever map on tree 7 (SIM)

Tree 7 = **37487c97** (`perf-tree-7.sh`). Its games are identical to tree 6 on both roots: `bench --check` against `tree-6/perf6-*.json` OK, and `tree-7/perf7-*.json` holds the same hashes. Method, lever definitions and the "realistic / stretch" ceilings are as in `tree-6/lever-map.md`; shares are re-measured on tree 7 (`tools/levers.mjs`; the clone family now includes C1's `core/structured-clone.ts`).

**Budget:** 3×200 in under 60 s at W = 4.

| root | tree 6 | tree 7 | needed now |
|---|---|---|---|
| orks-vs-custodes | 163.3 s (A/B mean) | **149.2 s** (A/B mean of 152.8 / 145.7; a third run 165.9) | **2.49×** |
| ironhands-vs-wolves | 478.0 s | **429.5 s** | **7.16×** |

## What tree 7 bought

Same 8 games per root, self time from the cpuprofile (`tools/selfdiff.mjs`):

| root | tree 6 | tree 7 | change |
|---|---|---|---|
| orks | 9.62 s | 8.20 s | −15% |
| ironhands | 25.74 s | 20.66 s | −20% |

Biggest drops in self time:

| function | ironhands | orks | from |
|---|---|---|---|
| `segmentIntersectsSegmentPx` | 2.66 → 0.58 s | 0.68 → 0.23 s | AI1 2c143e836 prepared kernels; new `pointInPrepared` / `segmentTruthyHitsPolygonEdgePx` 0.98 s on ironhands |
| `structuredClone` | −0.36 s | −0.21 s | — |
| `cloneValue` | −0.10 s | −0.10 s | — |
| GC | −0.37 s | −0.06 s | — |
| `closestEdgePointPx` | −0.32 s | — | Y5 pruning, AI2 prepared models |
| `attachedUnitTargetId` | −0.26 s | — | AI2 |
| `headId`, `foldSm` | −0.17 s, −0.14 s | — | — |

New self time in orks:
- `missions/secondary/state.ts json`: 53 ms per 8 games (cp3);
- C1's `structured-clone copy`: 42 ms (it replaces more native `structuredClone` time than it adds).

Per merge step, single-core s/game (6 seeds, warm-up 2, mean of 2 passes, about ±0.08 s noise):

| step | orks | ironhands |
|---|---|---|
| tree 6 | 1.09 | 2.89 |
| tree-6 heads on C1 + cp3 | 1.19 | 3.28 |
| + Y3 6f6fdd78 | 1.12 | 3.11 |
| + AI1 2c143e836 | 0.99 | 2.90 |
| + Y5 21643b2b | 1.01 | 2.82 |
| + AI2 d3b23ad7 | 1.10 | 2.80 |
| + Z3 9e5a44e55 (= tree 7; Z5 is pool-only) | 1.04 | 2.67 |

- **cp3 itself costs about +10% / +14% over tree 6** (the second row). The perf heads more than win it back.
- That cp3 regression is worth a look by whoever owns the cp3 additions. The top new self entry is `missions/secondary/state.ts json`.

Pool idle with Z5's guided shards: 0.4–0.7% of worker time on full games (tree 6: 2.5–2.9%).

## Levers on tree 7 (exact-preserving), realistic ceilings, cumulative

| # | lever | orks | ironhands | realistic | cum. orks × (s) | cum. ironhands × (s) | owner / status |
|---|---|---|---|---|---|---|---|
| L1 | targeting + LOS | 9.0% | 21.4% | 60% | 1.06 (141) | 1.15 (374) | AI1. Kernels done; the content-keyed (shooter, target) cache is still open; Y4 drops the never-hitting memo |
| L2 | objective control | 7.5% | 7.8% | 70% | 1.12 (133) | 1.22 (351) | Y1 + Y3 (`flushDeferred` call site) + Z5 (`modelOc`) |
| L6 | clone family | 4.7% | 5.4% | 90% | 1.17 (127) | 1.30 (330) | C1 APIs pushed (`cloneStructured`, `cloneForState`, `owned`): swaps by every owner |
| L7 | GC | 5.3% | 5.2% | 40% | 1.20 (124) | 1.34 (321) | follows L6 + allocation-free geometry |
| L4a | AI thinking: movement | 11.8% | 11.8% | 35% | 1.27 (118) | 1.42 (303) | AI3 |
| L4b | AI thinking: other | 12.7% | 9.4% | 25% | 1.32 (113) | 1.46 (293) | AI1 / AI2 / AI4 |
| L4c | AI movement driver: stage + confirm | 7.6% | 8.4% | 30% | 1.36 (110) | 1.52 (283) | AI4 + Y3 |
| L5 | availableActions (charge, movement, fight, command) | 4.5% | 5.8% | 50% | 1.41 (106) | 1.59 (270) | Y5 / Y3 done in part; Y6 fight |
| L3 | window offers | 4.5% | 3.4% | 50% | 1.45 (103) | 1.63 (263) | C1 + Y4 + Z* |
| L10 | codex helpers | 6.4% | 4.2% | 40% | 1.51 (99) | 1.68 (256) | Z* |
| L11 | per-query lookups | 2.3% | 2.8% | 60% | 1.54 (97) | 1.73 (249) | C1 / AI2 |
| L12 | fight runtime flush / reload | 2.3% | 0.9% | 80% | 1.58 (94) | 1.75 (245) | Y6 |
| L8, L9, L14, L13 | geometry rest, engagement, JSON equality, formatting | 4.2% | 4.9% | 50–70% | 1.64 (91) | 1.83 (234) | AI1 / C1 / Y5 |
| L16 | engine tail | 16.2% | 8.1% | 15% | **1.71 (87)** | **1.87 (229)** | phase owners |
| — | stretch ceilings, all levers | | | | 2.74 (54) | 3.29 (130) | |

- **Verdict:** at W = 4, exact work can reach the budget for orks only at stretch ceilings: 54 s against 87 s at realistic ceilings. Ironhands cannot reach it.

## USER DECISION levers (not applied)

| lever | tree 7 measured | with the realistic exact levers | note |
|---|---|---|---|
| Horizon: after 1 round | orks 37.8 s ✓, ironhands **51.5 s ✓** | — | **Both roots already meet 60 s at W = 4** (tree 6 ironhands: 61.0 s). |
| Horizon: after 2 rounds | orks 87.6 s, ironhands 182.5 s | orks ~51 s ✓, ironhands ~98 s ✗ | VP margin at round 2, not the final result. |
| Core count W = 8 | orks ~75 s, ironhands ~215 s (compute is 99% of worker time) | orks ~44 s ✓, ironhands ~115 s ✗ | Ironhands full game needs W ≈ 16 (realistic) or ≈ 9 (stretch). |
| Fewer play-outs (n) | linear in n | n = 100: orks ~44 s ✓ (realistic) | CIs widen ~1.4×. |
| Cheaper rollout policy / adaptive stopping / per-root budget | — | — | They change the estimate or the criterion (see `tree-6/lever-map.md`). |

The orks horizon runs (37.8 s, 87.6 s) are single runs. Full-game orks runs on the same tree vary by ±7% (145.7–165.9 s), so treat single-run deltas under ~10% as noise.

## Who owns which lever (registry; updated 2026-12-22 21:30, newest claims from the coordinator and owners)

| lever | tree-7 share (orks / ironhands) | owner(s) | status / commits |
|---|---|---|---|
| L1 targeting + LOS | 9.0% / 21.4% | **AI1** (kernels, content-keyed LOS cache), **Y4** (consumer; removes the never-hitting `memoHasEligibleTargets`) | kernels in tree 7 (AI1 2c143e836); the (shooter, target) content cache is open |
| L2 objective control | 7.5% / 7.8% | **Y1 (done)**: 5d058a3d1, model OC only for units with a model in range | tree 7 + 5d058a3d1: L2 7.5% → 1.5% (orks), 7.8% → 0.9% (ironhands); `--check` vs tree-7 baselines OK both roots; 8-game profile −7.3% / −2.7% |
| L2b objective-control epoch caches | — | **C1** patch 1995eb8ab (.llm/patches/objective-control-epoch-caches.patch), applied by AI1 | without Y1: ironhands checkAllObjectives 7.85% → 5.55% (C1). **On top of Y1 5d058a3d1: no measurable gain** (SIM, tree 7 + Y1 + patch, 8 games): checkAllObjectives 1.46% → 1.52% (orks), 0.95% → 1.13% (ironhands); total self +3.5% / +2.1% (noise level); `--check` OK; guard test 7/7 |
| L3 stratagem window offers (other than overwatch targeting) | 4.5% / 3.4% | **AI2** (21:32; patches to C1 windows / Z* codex offers) | open |
| L4a AI thinking: movement | 11.8% / 11.8% | **AI3** | open |
| L4b AI thinking: other | 12.7% / 9.4% | **AI2** (charge-move, decideCharge internals), AI1 (shooting), AI4 (driver) | AI2 17117d29 obstacle discs (tree 8) |
| L4c AI movement driver staging + confirm | 7.6% / 8.4% (tree 7 + Y1: 8.9% / 9.2%) | **AI4** (claimed 20:40, with cloneStructured) + **Y3** (STAGE_MODEL_MOVE / CONFIRM engine code); the cost is Y3's movement code: STAGE_MODEL_MOVE validate 3.8% / 3.4% (terrain penalty `movementTerrainPenaltyMp` 2.7% / 2.0%; `terrainFeaturesMemo` rebuilds the per-game-static terrain every epoch, 1.05% / 0.84%), process STAGE 2.1% / 1.4%, CONFIRM 2.0% / 1.7% | open |
| L5 availableActions: charge / movement / fight / command | 4.5% / 5.8% | **Y5** charge, **Y3** movement, **Y6** fight | Y5 21643b2b and Y3 6f6fdd78 in tree 7; fight open |
| L6 clone family | 4.7% / 5.4% | **C1** APIs (`cloneStructured` / `cloneForState` / `owned`, 3759df668 in tree 7); every owner swaps their sites | swaps open |
| L7 GC | 5.3% / 5.2% | follows L6 + allocation-free geometry | — |
| L8 geometry kernels (rest) / L9 engagement | 2.1% + 1.5% / 1.4% + 2.0% | **AI1** geometry; **AI2** ErSet cache | AI2 5c0b668e + cf7c30f1 (+ 8bd4ed81 harness) for tree 8 |
| L10 codex per-query helpers | 6.4% / 4.2% | **Z5** SM `detection_range_bonus` (d3619514c, tree 8); **Z3** Custodes Scratch (9e5a44e55, in tree 7); others open | partly |
| L11 per-query lookups | 2.3% / 2.8% | **AI2** (`attachedUnitTargetId` allocation-free, in tree 7) | rest open |
| L12 fight runtime flush / reload | 2.3% / 0.9% | **Y6** | open |
| L13 formatting | 0.4% / 0.3% | **Y5** (`chargeRangeCheck` gated on `SILENT_LOGGER`, in tree 7) | done for charge |
| L14 JSON equality | 0.2% / 1.2% | **unowned** (C1 / Y1) | open |
| L16 engine tail | 16.2% / 8.1% | phase owners; the cp3 regression `missions/secondary/state.ts json` is **Y1** | flagged |
| worker / runner idle | 0.4–0.7% of wall | **Z5** guided shards (c02938c2f, in tree 7) | done |
| canonical leaving-phase rebuild | — (correctness) | **Y3** 7b82f2a4 | tree 8 |

Tree-8 queue (heads named so far): Y3 7b82f2a4; AI2 head (cf7c30f1, 5c0b668e, 17117d29, 8bd4ed81); Z5 d3619514c; C1 1995eb8ab + AI1's applying commit (queued; redundant with Y1 for objective control, see L2b); Y1 5d058a3d1 (merging it into tree 7: one hunk in missions/oc.ts `unitOcInRange`, take Y1's; it brings Y1's apps/game move too).
