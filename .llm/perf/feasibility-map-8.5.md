# Feasibility map, tree 8.5 (final numbers on 8.6): can full games reach < 60 s (3×200, W = 4) with Godot-exact play?

Author: AI3. Basis: SIM tree 8.5 (claude/w40k-sim b1f1c5ddf, tree 36ba00b9), built with `perf-tree-8.5.sh`.

## FINAL conclusion (all owner estimates in, tree 8.6, 2026-12-23)

**Full games at W = 4 under 60 s are not reachable with Godot-exact play, on either root.** Orks gets there only if every lever reaches SIM's stretch ceiling, and no owner's own estimate supports that.

| | orks-vs-custodes | ironhands-vs-wolves |
|---|---|---|
| tree 8.6, full game, 3×200 W = 4 (SIM session) | ≈ 120 s (needed ×2.00) | ≈ 277 s (needed ×4.61) |
| same, in 8.5-session machine terms | 104.3 s (needed ×1.74) | 209.9 s (needed ×3.50) |
| **owners' bottom-up**: L16, L4a, L4b, L1, L4c from the owners' own estimates | −7.5 to −12.5 pt → ×1.08–1.14 → **≈ 91–96 s** | −8.5 to −14.5 pt → ×1.09–1.17 → **≈ 179–192 s** |
| owners' bottom-up + the un-owned levers (L10, L5, L3, L6, L7) at SIM's realistic ceilings | −19 to −24 pt → ×1.24–1.32 → **≈ 79–84 s** | −19 to −25 pt → ×1.23–1.33 → **≈ 158–171 s** |
| SIM's ceilings, realistic, top-down (8.6) | ×1.59 → ≈ 66 s | ×1.70 → ≈ 123 s |
| SIM's ceilings, stretch, top-down (8.6) | ×2.39 → **≈ 44 s ✓** | ×2.73 → ≈ 77 s |
| **hard bound**: all five biggest levers deleted outright | ≈ 39 s | **≈ 70 s ✗** |

Seconds in rows 3–7 are 8.5-session machine terms (104.3 / 209.9 s divided by the speed-up). Divide the 8.6-session times (≈ 120 / 277 s) by the same factors for that machine.

- **Two methods, and the gap between them.** SIM's numbers are top-down ceilings (tree-6 ceilings per lever applied to the measured shares). The owners' numbers are bottom-up: what each owner can name as a concrete exact technique.
  - The owners' sum is 2–4× smaller than SIM's realistic ceiling: ×1.08–1.17 vs ×1.59–1.70.
  - Every owner calls their remaining share diffuse (L16: ~500 functions, top 0.38%; L4b: 0.5–1 pt; L1: 15–30% net after a +2 pt exactness cost).
- **Ironhands** cannot reach 60 s at W = 4 even in theory. Deleting L1 + L4a + L4b + L4c + L16 completely leaves ≈ 70 s, before any realism discount.
- **Orks** reaches 60 s only at SIM's stretch ceilings (×2.39), which assume 50–95% cuts per lever. That is 3–5× more than the owners can name.
- **Reachable instead** (SIM tree 8.6 horizons): after 1 round, orks 33.1 s ✓ and ironhands 39.4 s ✓; after 2 rounds, orks 65.2 s (near), ironhands 139.9 s. More workers (W = 8 / 16) scale the full-game times roughly linearly.
- **Correctness note from AI1:** the 8.5 / 8.6 LoS piece prefilter can drop a piece that a near-collinear line touches. The exact fix (claude/w40k-ai1-shooting 522b5dbaa / 0ef783732) costs about +1.1 / +1.3 pp; that is the 8.6 L1 step above noise.

### AI1's L1 update on tree 8.6 (received 05:10 UTC, verbatim)

> - Pair-scan reuse across epochs (840bb8480, exact, assertion mode) takes L1 from 14.56% → 13.51% on ironhands and 8.69% → 7.99% on orks (profile A/B, 6 games per root).
> - The hasEligibleTargets existence check (98b521f87) saves ~0.5 pt on ironhands.
> - What's left in L1 is mostly first-time LoS. Ironhands: 25.8k enhancedHasLos runs, 20.8k unique, ~5.4% of game time. Plus per-call overhead around the scans.
> - My earlier "15–30% of L1 net" now looks like the upper end. Realised so far: ~10% of L1 (ironhands). The proof-of-blocked-pair idea is still unprototyped.

So L1's realised share sits at the low end of the bottom-up range above (≈ 1.5 pt ironhands, 0.7 pt orks); the conclusion stands.

### SIM's estimates (received 04:29 UTC, verbatim excerpt)

> L16 engine tail, 18.3 / 10.7%: It is a flat tail: ~500 engine functions, the top self is 0.38%, and no file is above 1.2%. [...] Best exact technique: per-site work. Epoch/content memos, fewer intermediate copies and lazy snapshots. There is no single kernel. Max exact saving: 15–25% of the share (≈3–4.5 pt orks, 1.5–2.5 pt ih). Confidence medium-low: every site is under 1.2%, so it takes many small patches.
>
> L4c driver staging, 5.8 / 9.4%: [...] Best exact technique: staging without the full clone (copy-on-write staged positions); overlap checks on a per-unit spatial grid or prepared bases; for ironhands, tryFormationMove's self loop. Max exact saving: 30–45% of the share (≈2–2.5 pt orks, 3–4 pt ih). Confidence medium.
>
> Ceilings: the ×1.56/×1.64 realistic and ×2.37/×2.64 stretch figures on 8.5 do NOT assume queued work. They are tree-6 ceilings applied to the measured 8.5 shares. Realistic: L1 65%, L4a 35, L4b 25, L4c 30, L16 15, L10 40, L5/L3 50, L6 90, L7 40. Stretch: 85 / 60 / 50 / 60 / 30 / 70 / 80 / 95 / 60. Queued work (AI1, AI2, you) is progress toward those ceilings, not extra on top. On 8.6: ×1.59 / ×1.70 realistic and ×2.39 / ×2.73 stretch. Needed: ×1.74 / ×3.50, in 8.5-session machine terms.

**Tree 8.6 shares** (SIM, 8-game profiles; orks / ironhands): L16 18.3 / 10.7, L4a 15.1 / 17.4, L4b 13.6 / 12.0, L1 9.5 / 16.5, L4c 5.8 / 9.4.
- 8.6 ≈ 8.5 at full games (noise ±5–8%).
- Per step, only AI1's L1 exactness cost (+1.1 / +1.3 pp) is above noise. AI3's 592eee983 shows −0.8 pp on orks L4c, which is borderline.

**Bottom-up inputs used:**

| lever | orks | ironhands | source |
|---|---|---|---|
| L16 | 3–4.5 pt | 1.5–2.5 pt | SIM; AI2's measured 1.5–2 / 1–1.5 pt lies inside it |
| L4a | 1–2 pt | 1.5–3 pt | AI3; landed 4d38d224a + 17c38ef6d measured ≈ 0.8–1.2 / 2.7 pt |
| L4b | 0.5–1 pt | 0.5–1 pt | AI2 (charge / fight); shooting AI (AI1) and the driver (AI4) name no lever > 0.3% |
| L1 | 1–2.5 pt | 2–4 pt | AI1, net of the +2 pt exactness fix |
| L4c | 2–2.5 pt | 3–4 pt | SIM |

## Bottom line as first written (tree 8.5, before the owner estimates)

| root | 8.5 measured (SIM, 3×200 W=4) | needed | realistic exact | stretch exact | < 60 s? |
|---|---|---|---|---|---|
| orks-vs-custodes | 104.3 s | ×1.74 (remove 42.5% of CPU) | ≈ 67–80 s | ≈ 44–55 s | **only at stretch**, not realistic |
| ironhands-vs-wolves | 209.9 s | ×3.50 (remove 71.4% of CPU) | ≈ 128–160 s | ≈ 80–107 s | **no** |

- **Ironhands at W = 4: not reachable with exact play.**
  - The five largest levers (L1 LoS, L4a AI movement, L4b AI other, L4c driver staging, L16 engine tail) are 66.7% of ironhands CPU.
  - Deleting all five completely, which no exact technique can do, would still leave 33.3%: 209.9 × 0.333 ≈ **70 s**. That is above 60 s.
  - Reaching 60 s also needs most of the remaining third (GC, clones, codex, availableActions, offers) cut by more than half.
  - This bound needs no per-lever estimate.
- **Orks at W = 4: only at the stretch end.**
  - It needs 42.5% of CPU removed.
  - Halving every listed lever gives ≈ 53 s; a quarter cut gives ≈ 79 s.
  - The profile is broad: functions with ≥ 0.5% self time add up to only ~29% (orks) and ~40% (ironhands). The rest sits in hundreds of functions under 0.5% each, so "halving everything" is not a realistic exact program.
- **Ranges:**
  - The low ends of the ranges are SIM's published 8.5 projections (realistic ×1.56 / ×1.64, stretch ×2.37 / ×2.64, `tree-8.5/README.md`).
  - The high ends are this map's uniform −25% (realistic) / −50% (stretch) cut of every listed lever.
  - SIM's are the more optimistic of the two; the conclusions hold under either.
- **Scaling:** profile shares are single-process CPU and are applied to SIM's 3×200 W = 4 wall times. This assumes W = 4 scales with CPU, which SIM's chain measurements on trees 8.2–8.5 have tracked.
- **What does reach 60 s** (from SIM's 8.3/8.5 data, unchanged here):
  - "after 2 rounds" horizon: orks already 49.3 s; ironhands 102.8 s.
  - "after 1 round" horizon: both pass.
  - More workers: SIM's 8.3 estimate puts ironhands at ≈ 36 s with W = 16 plus the realistic levers.

## Method

- **Profiles:** `node --cpu-prof scripts/bench-game.ts --root <root> --seeds 11,12,13,14,15,16 --warmup 0` on tree 8.5. Single process, 6 games per root, all to game end.
  - Orks: 0.88 s/game, 5.35 s sampled. Ironhands: 2.01 s/game, 12.12 s sampled.
- **Lever attribution:** SIM's `perf/tools/levers.mjs`. Each sample goes to the first matching lever, so the shares are disjoint.
- **Function tables:** self time, and inclusive time with each function counted once per sample. Module loading / TS stripping is excluded.
- **Lever shares:** my 6-game shares are close to SIM's 8-game shares for 8.5. L1 ironhands is 17.1% here vs 14.8% in SIM's; I use mine below.

## Lever shares on 8.5 (6-game profiles) and exact-saving estimates

The saving column is the max exact saving as a share of that lever: none / < 25% / 25–50% / > 50%.

| lever | orks | ironhands | owner | what is left / best exact technique | max exact saving | confidence |
|---|---|---|---|---|---|---|
| L16 engine tail | 18.8% | 10.9% | C1 (SIM integrates) | flat: the top item is 0.38% (evSnapshot, dispatchRun, paths.hasOwn, applyChangesNow, missions util get) | **AI2 (measured): ≈1.5–2 pt orks / 1–1.5 pt ironhands incl. landed a7ce2e6f3 / d14d2d8d6, i.e. ≈8–13% of L16**; SIM / C1 pending | medium (AI2) |
| L4a AI movement | 14.9% | 17.7% | AI3 + Z5 | see the L4a detail below; the ready but not-in-8.5 items are worth 0.5–1 pt | **< 25%** (10–20% realistic, 30% stretch) | medium |
| L4b AI other | 13.9% | 11.6% | AI2 (charge / fight), AI4 (driver), AI1 (shooting AI) | top: ai gd.get 0.75–0.81%, segmentIntersects 0.55%, clone copy 0.3–0.5%, cmFeasible 0.26–0.46%, buildFocusFirePlan 0.30% | **AI2: ≈0.5–1 pt of total per root (5–8% of L4b) in charge/fight**; AI1 said on 8.3 that shooting AI has no exact lever > 0.3% that keeps the logs | medium (AI2) |
| L1 targeting + LoS | 8.4% | 17.1% | AI1 (caller memo / spatial index), AI3 (in-kernel rejects) | top: segmentTruthyHitsPolygonEdgePx 1.67%, pointInPrepared 1.21%, effects get 0.77%, pairScanFor 0.61%, circlesDistancePx 0.58% (ironhands) | **AI1: 15–30% of L1 net** (ironhands 14.8 → ~10.5–12.5%, orks 8.0 → ~5.5–7%), after its exactness fixes add back ~2 pt. AI3's kernel part: a03b7cc07 (not in 8.5) takes pointInPrepared ≈ 1.39 → 0.62% ironhands on 8.2. A segment-polygon reject inside the edge loop was tried and is slower. | low–medium (AI1) |
| L4c driver staging | 6.4% | 9.3% | AI4 + Y3 (+ AI3 for tryFormationMove) | tryFormationMove self 1.04% (ironhands), positionOverlapsOtherModels 0.33%, clone copy/tree 0.5%, validateDestination 0.28% | **owner estimate pending (SIM / AI4)**. AI3's part (tryFormationMove): < 25% | low |
| L10 codex helpers | 5.4% | 5.1% | Z1 / Z3 / Z4 / Z5 | flat: gated 0.19–0.26%, hooks #list / any / first, per-faction `has` | < 25% (flat) | medium |
| L5 availableActions | 5.1% | 5.0% | Y5 / Y3 / Y6 / C1 | surelyFartherPx, isUnitEngagedMp, chargeMinDistancePrepared, fight reload | < 25% (Y3's L5 prune queued) | low |
| L7 GC | 4.7% | 4.1% | everyone (allocation) | indirect: only falls with allocation cuts | < 25% | medium |
| L3 window offers | 3.9% | 3.5% | AI2 | registryKey 0.27–0.31%, getAllWindowOffers 0.21–0.35% | < 25% | low |
| L6 clones | 3.6% | 2.6% | C1 | copy / structuredClone / cloneValue; C1's patch is already in 8.5 | < 25% | medium |
| L11 per-query lookups | 2.8% | 3.8% | C1 / owners | loadout has, attachedUnitTargetId, effects get, boardWeaponFor / profileSig | 25–50% (memo per epoch, as AI2's weapon facts did) | low |
| L8 / L9 / L2 / L12 | 2.9 / 1.7 / 2.4 / 2.9% | 2.1 / 2.4 / 1.6 / 1.4% | AI1 / AI2 / Y1 / Y6 (L12 closed at floor) | Y1 b5e08cb54 (missions caches) is in wave 8, not in 8.5 | < 25% each | medium |

**Ready, not in 8.5:**
- AI3 a03b7cc07 + 592eee983: a03b7cc07 is the rigorous PIP line reject, also for prepared polygons. On 8.2 it measured −0.6 to −0.8 pt net; 592eee983 adds +0.1 pt for the rigorous AI prefilters.
- AI3 926ea1ab1: AI objective host areas. 0.6 / 0.3 pt on 8.1; now overlaps partly with Y1 b5e08cb54.
- Y1 b5e08cb54: missions self time 5.22 → 4.04% (orks).

## Functions with ≥ 0.5% self time (either root)

Self % of the root's sampled CPU.

| orks | ironhands | function | owner | what it does | max exact saving of the item |
|---|---|---|---|---|---|
| 4.71 | 4.13 | (garbage collector) | all | V8 GC | < 25%: indirect, falls only with fewer allocations |
| 2.49 | 1.62 | copy core/structured-clone.ts:50 | C1 | cloneStructured / cloneForState walker | < 25%: C1's owned() / scratchState already in 8.5 |
| 2.09 | 2.25 | get ai/src/gd.ts:12 | AI1–4 (AI-wide) | GDScript `dict.get` on objects / Maps (instanceof Map + hasOwn) | 25–50% for the hot callers (typed field access where the shape is known, e.g. erModels / destReallyOverlaps / getModelPosition); exact but touches many files |
| 1.43 | 2.19 | segmentTruthyHitsPolygonEdgePx geometry/godot2d.ts | AI3 kernel / AI1 callers | LoS / terrain segment-vs-polygon edge loop | < 25% in-kernel (tried: a reject costs more than it saves); caller-level skips are AI1's |
| 0.89 | 1.92 | pointInPrepared geometry/godot2d.ts | AI3 | prepared point-in-polygon | 25–50% (a03b7cc07: 1.39 → 0.62% on 8.2) |
| 1.30 | 1.74 | segmentIntersectsSegmentPx geometry/godot2d.ts | AI3 kernel | mostly inside unprepared isPointInPolygonPx (charge penalty 0.55%, AI pathBlockedByTerrain ~0.5%) | 25–50% (a03b7cc07's line reject covers these PIP calls) |
| 0.82 | 1.74 | get effects/variant.ts:9 | C1 | effect-variant lookups | < 25% |
| 1.43 | <0.5 | reload phases/fight/runtime.ts | Y6 | fight runtime reload | none (L12 closed at floor) |
| 0.74 | 1.28 | attachedUnitTargetId rules/attached.ts | C1 | attached-unit target lookup | 25–50% (per-epoch memo) |
| 0.79 | 1.27 | circlesDistancePx rules/state-geometry.ts | AI1 / C1 | base-to-base distance | < 25% |
| <0.5 | 1.21 | tryFormationMove ai/move/collision.ts | AI3 | formation fallback search in the driver re-plans | < 25% |
| 1.15 | 0.79 | structuredClone (node) | C1 / owners | native clones still left | < 25% |
| 0.65 | 1.12 | erModelOf rules/engagement.ts | AI2 / C1 | engagement-range model scan | < 25% |
| 1.04 | <0.5 | flush phases/fight/runtime.ts | Y6 | fight runtime flush | none (closed) |
| 1.01 | 0.98 | erSet rules/engagement.ts | AI2 / C1 | engagement set build | < 25% |
| 0.95 | 0.64 | get missions/util.ts | Y1 | missions dict get | 25–50% with Y1 b5e08cb54 (wave 8) |
| <0.5 | 0.91 | boardWeaponFor weapons/catalog.ts | AI2 / C1 | weapon profile lookup | < 25% after AI2 ed581f87e (in 8.5) |
| 0.78 | 0.88 | cloneValue core/diff.ts | C1 | applier copies | < 25% |
| 0.82 | 0.77 | has data/loadout/gd.ts | C1 | loadout dict has | < 25% |
| 0.63 | 0.76 | pointInPiecePx geometry/terrain.ts | AI3 / AI1 | PIP on prepared pieces (wrapper) | < 25% (its callee pointInPrepared above is the lever) |
| <0.5 | 0.63 | registryKey stratagems/registry.ts | AI2 | stratagem registry key strings | 25–50% (key memo) |
| <0.5 | 0.61 | closestEdgePointPx geometry/bases.ts | AI1 / C1 | base edge distance | < 25% |
| <0.5 | 0.61 | pairScanFor rules/visibility.ts | AI1 | LoS pair scan | owner pending |
| 0.60 | <0.5 | tree core/structured-clone.ts | C1 | clone tree walk | < 25% |
| <0.5 | 0.60 | pathBlockedByTerrain ai/move/compute.ts | AI3 | AI path vs terrain | < 25% |
| 0.59 | 0.52 | gated codex/common.ts | Z* | faction-gated hook dispatch | < 25% |
| <0.5 | 0.59 | getUnitCentroid ai/eval/damage.ts | AI3 | centroids, mostly getEnemiesInWeaponRange inside assignUnitsToObjectives | 25–50% (memo per unit object within a decision) |
| 0.54 | 0.55 | circleEdge rules/state-geometry.ts | C1 | circle edge distance | < 25% |
| <0.5 | 0.55 | getWeaponProfile weapons/catalog.ts | AI2 / C1 | profile lookup | < 25% |
| <0.5 | 0.53 | getEligibleTargetsImpl rules/targeting.ts | AI1 | targeting loop | owner pending |
| <0.5 | 0.52 | modelKeyPart rules/visibility.ts | AI1 | LoS memo key building | owner pending |
| <0.5 | 0.52 | enhancedHasLos rules/visibility.ts | AI1 | LoS core | owner pending |
| 0.51 | <0.5 | modelInRangeOfHosts missions/objectiveRange.ts | Y1 | objective range | < 25% (Y1 / AI3 memos) |
| <0.5 | 0.51 | tryMoveWithCollisionCheck ai/move/collision.ts | AI3 | AI move + collision fallback | < 25% |
| <0.5 | 0.51 | losLookup rules/visibility.ts | AI1 | LoS memo lookup | owner pending |
| <0.5 | 0.50 | destReallyOverlaps ai/move/collision.ts | AI3 | exact overlap vs obstacles | 25–50% (typed obstacle fields instead of gd.get per obstacle) |

**Sum of these self times:** ≈ 29% (orks), ≈ 40% (ironhands). The remainder is in functions under 0.5% each.

## Subtrees with ≥ 3% inclusive time (ironhands; orks in brackets where it differs)

The driver / dispatch chain (runGame → step → evaluateAndAct → #executeNextAction → submit → dispatch → dispatchRun ≈ 46–55%) is omitted: it holds everything.

| incl % | subtree | lever / owner |
|---|---|---|
| 28.3 (27.0) | decide (ai/src/decide.ts) | L4a + L4b |
| 17.7 (14.9) | decideMovement → selectMovementAction 16.7 | L4a (AI3 / Z5) |
| 15.4 (7.2) | computeMovementTowardTarget | L4a + L4c |
| 13.2 (12.6) | openStratagemWindows / processWindowQueue | L3 (AI2) |
| 12.8 (6.5) | getEligibleTargets (withEpochCaches) | L1 (AI1) |
| 12.8 (7.7) | ai driver availableActions | L5 / L1 |
| 10.7 (6.1) | decideAssignedUnit | L4a |
| 10.6 (8.5) | completeMovementPhase / processEndMovement (rapid-ingress, overwatch offers) | L3 / L16 |
| 10.0 (6.8) | executeAiMovement | L4c (AI4 / AI3) |
| 9.0 | tryMoveWithCollisionCheck | L4a / L4c (AI3) |
| 8.7 | checkTargetVisibilityCore | L1 (AI1) |
| 8.8 (3.6) | shooting availableActions / eligibleTargets | L1 / L5 |
| 7.7 (6.0) | processShoot | L16 (attack pipeline) |
| 7.3 (5.2) | codex gated | L10 |
| 7.1 (6.1) | getAllWindowOffers | L3 |
| 6.5 | losLookup | L1 |
| 6.1 (3.1) | scanVisible | L1 |
| 5.5 (3.7) | decideShooting | L4b (AI1) |
| 5.0 | enhancedHasLos | L1 |
| 4.6 (4.2) | decideNormalMove | L4a |
| 4.1 | resolveMovementCollision | L4a (AI3) |
| 4.0 (3.6) | snapShootingTargets11e (overwatch offers) | L3 / L1 |
| 3.8 | pointInPiecePx | L1 / L8 |
| 3.7 (5.1) | decideCharge | L4b (AI2) |
| 3.4 | buildFocusFirePlan | L4b (AI1) |
| 3.4 | getWeaponProfile | L11 |
| 3.3 | erSet | L9 |
| (3.5) | computeChargeMove | L4b (AI2) |
| (8.9 / 8.4) | fight process / processFightAction | L16 / L12 |

## L4a detail (AI3's lever)

Top self within L4a on 8.5:

| function | orks | ironhands |
|---|---|---|
| gd.get | 1.24% | 1.41% |
| segmentIntersectsSegmentPx | 0.67% | 0.98% |
| getUnitCentroid | 0.46% | 0.57% |
| pathBlockedByTerrain | 0.28% | 0.47% |
| selectMovementAction | 0.39% | 0.46% |
| assignUnitsToObjectives | 0.39% | 0.33% |
| pipMayHit | 0.31% | — |
| tryMoveWithCollisionCheck | — | 0.32% |
| destReallyOverlaps | — | 0.32% |
| positionCollidesWithDeployed | — | 0.29% |
| obPos | — | 0.26% |

Exact levers, each with its expected gain:
1. **a03b7cc07** (ready, not in 8.5): the line reject in the PIP that pathBlockedByTerrain and charge penalty reach. Most of segmentIntersectsSegmentPx's L4a share is unprepared PIP. Expected −0.3 to −0.6 pt.
2. **getUnitCentroid memo** per unit object inside one decision (getEnemiesInWeaponRange calls it per enemy per assignee). Expected −0.3 to −0.4 pt.
3. **Typed field reads** in place of gd.get on hot paths (destReallyOverlaps / obPos / getModelPosition). Expected −0.3 to −0.6 pt.
4. **Z5's stable-subset handoff** (piecesForMoveThrough → engine prepared pieces). Expected ≈ −0.2 pt.

Total: ≈ −1 to −2 pt of ~15–18%, i.e. 10–15% of L4a realistic, ≈ 25–30% stretch. The driver repeat-memo is ruled out: 0 of 444 calls repeat their inputs (report of 2026-12-23).

## Owner estimates requested (to be filled in verbatim)

- **AI1 (L1 LoS), received 03:45 UTC, verbatim:**
  > (a) None of my LoS work is in 8.5 (checked: b1f1c5ddf still has the old 2 px box prefilter). Not in 8.5: 7f1296a1b (target-side hidden inputs shared across actors + per-model LoS key halves), 522b5dbaa + f91605b5a (exact prefilter + per-model point-in-piece tables), your d9d0cc12d/66b2403ac (cherry-picks of 724bf7ced/a03b7cc07), and 0ef783732 (prefilter rigorous on your bounds). Note: 522b/0ef7 are CORRECTNESS fixes, not savings — the 8.5 filter can drop a piece a near-collinear line touches. Measured on 8.2+7f12 ironhands, time inside enhancedHasLos: old filter ~330–420 ms/3 games, f91605b5a ~340–490, 0ef783732 ~410–560 (games 5.3 s/3 → enhancedHasLos ≈ 8–10% of game time).
  > (b) Best exact technique left: prove a pair is blocked without testing all n×m sample lines — one dense/feature piece whose edge every line of the pair crosses clearly outside the 1e-5 band (same float bounds as yours), with the end-point/area exceptions checked. Blocked pairs test every line, so they are most of the remaining cost on ironhands' dense boards. Second: hasEligibleTargets as a true existence check (coordinator item, not started).
  > (c) Max exact saving left: ~15–30% of the L1 share net, AFTER absorbing the +~2% of game time the exactness fixes add back (ironhands 14.8% → ~10.5–12.5%; orks 8.0% → ~5.5–7%). Most of it is (b); 7f1296a1b adds a few % of L1.
  > (d) Confidence: low–medium. (b) is not prototyped, and its saving depends on what fraction of LoS calls are blocked pairs, which I haven't measured on 8.5.
  - **Effect on this map:** L1 nets 15–30% of the lever, about 2–4 pt on ironhands and 1–2.5 pt on orks, after AI1's correctness fixes add back about 2 pt. That sits inside the −25% / −50% brackets used above. AI1 also flags that the 8.5 LoS piece filter is not exact for near-collinear lines (fixed on claude/w40k-ai1-shooting). Conclusion unchanged.
- **AI2 (L4b), received 03:03 UTC, verbatim:**
  > (a) Not in tree 8.5: weapon facts 20e22f72e + 476625106 (on Y4's base; ed581f87 is superseded); terrain-reject proof fix 5fc32da61 (≈0 perf); cmFeasible penalty reorder 0e93ada4a (orks decideCharge 3.3→2.5%, ironhands noise). All on claude/w40k-ai2-charge-fight.
  > (b) Best exact technique left in AI2's part: a per-decision memo of the charge terrain penalty across evaluateBestCharge / estimateChargeTerrainPenalty / getNearestEnemyForCharge, plus skipping decision-record string formatting (gdFormat) when nothing reads it. The rest of charge/fight (consolidate, pile-in, selectFighter, assign) is ≤0.3% each.
  > (c) My share of L4b (charge+fight) ≈4.5% orks / 3.4% ih of total run time after 0e93ada4a; max further exact saving ≈0.5–1% of total per root = ~5–8% of the L4b share. Shooting (AI1, ~2.3%), the driver (AI4, 1.3–2%) and the driver's advance recompute (AI3/AI4, 1.0–1.9%) are outside my estimate.
  > (d) Confidence: medium (measured on 3-game bench profiles, not 3×200).
  - **Effect on this map:** L4b's realistic exact saving is ≈ 5–8% of the lever, i.e. 0.5–1 pt per root. That is below the uniform −25% used for the realistic high end above, so the realistic numbers are, if anything, optimistic for L4b. The driver's advance recompute (1.0 / 1.9%) is a genuinely different computation (AI3's repeat-memo check: 0 of 444 calls repeat their inputs) and has no exact memo lever.
- **SIM (L16 engine tail, L4c driver staging):** received 04:29 UTC; quoted in the FINAL conclusion section above.
- **AI2 on L16 engine tail (unrequested, received 04:18 UTC), verbatim:**
  > Measured on tree 8.5 + my levers, 3-game bench:
  > (a) Landed: a7ce2e6f3, terrain converted once (≈−1.0% orks / −0.5% ih; Y5, Y6 and Y1 have taken their parts). d14d2d8d6, SMM snapshot strings (−0.2% orks).
  > (b) The structural options checked both fall short of 1%. Removing all SMM bookkeeping has a ceiling of ≈0.7 / 0.2. The window-event snapshot bookkeeping has a ceiling of ≈0.7 / 0.6, with a realistic saving of ~0.3.
  > (c) Remaining exact headroom in L16 is ≈0.5–1% per root, diffuse: ≤0.3% items across C1 / Y4 / Y5 / Y6 code.
  > (d) Confidence: medium.
  - **Effect on this map:** L16 (18.8% orks / 10.9% ironhands) nets about 1.5–2 pt for orks and 1–1.5 pt for ironhands (landed plus headroom). That is ≈ 8–13% of the lever, below the −25% realistic bracket used above, so orks' realistic end is, if anything, optimistic. Conclusion unchanged.

The bottom line above does not depend on these: the ironhands bound holds even at 100% saving of the five largest levers.
