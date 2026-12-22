# Lever map to the Phase 4 budget, on tree 6 (SIM)

Tree 6 = **57c9dd65** (`perf-tree-6.sh`; it uses Y3 6d61aac7 with Y6 8accde0d folded in). Its sim games are identical
to the measured tree b286ce97 (`bench-game --check` against `tree-6/perf6-*.json`: OK on both roots).

**Budget** (`.llm/whatif-ui-design.md`): 3 × 200 play-outs in under 60 s with W workers. With W = 4:

| root | tree 6, 3×200, 4 workers | needed speed-up | (tree 5: 141.0 s → 2.35×; tree 6 games are longer, terrain now real) |
|---|---|---|---|
| orks-vs-custodes | 166.0 s | **2.77×** | |
| ironhands-vs-wolves | 478.0 s | **7.97×** | |

**Bottom line**
- Exact-preserving levers at realistic ceilings give **~1.8× (orks, ~92 s) and ~2.0× (ironhands, ~243 s)**.
- At stretch ceilings on every lever: about 2.9× / 3.4× (58 s / 141 s).
- So orks can just meet the budget at W = 4 only if every lever hits its stretch ceiling. Ironhands cannot meet it at W = 4 without a USER DECISION (last section).

## Method

- **Data:** cpuprofiles of 8 full AI games per root after 1 warm-up (`tree-6/profile-*.md`), with module loading removed.
- **Disjoint shares:** each sample goes to the first lever in the priority order of `tools/levers.mjs`, matched on frame names along its stack. The shares are disjoint and sum to 100% of compute.
- **Compute is the whole lever space:** compute is 97–98% of worker time; the other 2.5–4% is pool idle.
- **Speed-up:** a lever removing fraction r of a share s gives ×1/(1−s·r). The cumulative figure is 1/(1−Σ s·r).
- **Ceilings are my estimates, not measurements.** "Realistic" means what the named mechanism should keep while staying bit-identical. "Stretch" means everything goes right.
- **Exactness gate for every lever:** `bench-game --check tree-6/perf6-<root>.json` on both roots, plus the owner's goldens.

## Levers (exact-preserving), largest first

| # | bucket (disjoint) | orks | ironhands | what is in it | exact-preserving mechanism | realistic / stretch | owner |
|---|---|---|---|---|---|---|---|
| L1 | targeting + LOS (`getEligibleTargets`, `hasEligibleTargets`, visibility) | 10.6% | **23.3%** | Shooting availableActions asks `hasEligibleTargets` for ~8.5 units, 45 calls/game. SELECT_SHOOTER recomputes the same list. Fire Overwatch snap targets are recomputed after every move. Self time: `segmentIntersectsSegmentPx` 6.1% (ironhands), `attachedUnitTargetId` 1.7%. | (a) A (shooter, target) visibility / range cache keyed on content (both units' model positions, alive sets, terrain and the relevant effect flags), not on the epoch. The epoch memo `memoHasEligibleTargets` gets 0 hits in 1959 calls (`availableActions.md`). (b) An exact bbox pre-reject in `isPointInPolygonPx` / `segmentTouchesPolygonPx` (outside the bbox by more than the is_equal_approx epsilon ⇒ outside), with per-game terrain edge and bbox tables. | 65% / 85% | Y4 (queries, targeting) + AI1 / C1 (visibility, geometry) |
| L2 | objective control (`checkAllObjectives`, `checkObjectiveControl`) | 6.9% | 7.1% | Called from movement `flushDeferred` after every confirmed move (2.7%), `onPhaseCompleted`, END_MOVEMENT, command entry, scoring. Self time: `missions/util get`, `modelOc` (SM), `attachedUnitTargetId`, `geomModel`. | Per-unit OC contribution cached on content (the unit's model positions, OC modifiers, battle-shock). Recompute only the units whose content changed; the sum per objective is exact. | 70% / 90% | Y1 (missions/control) + Y3 (flush call site) + Z5 (`modelOc`) |
| L4a | AI thinking: movement | 11.4% | 11.2% | `decideMovement` → `computeMovementTowardTarget` → `tryMoveWithCollisionCheck`, `planDogleg`, `pathBlockedBySolidTerrain`, `estimateChargeTerrainPenalty`. Self time: `segmentIntersectsSegmentPx` 1.8%, `gd.get` 0.7%. | Pure-function speed-ups only (the decisions must stay identical): the L1(b) geometry kernels, terrain pieces pre-filtered per unit / path bbox, per-decision memo of the terrain penalty per (unit, end point), `gd.get` replaced by typed reads. | 35% / 60% | AI3 |
| L4b | AI thinking: other decisions | 12.4% | 8.9% | Charge 4.5% (orks), shooting 3.2% / 5.0%, fight, command, driver loop and gates, `move/compute` outside movement. Self time: geometry 2%, `gd.get` 0.8%, clones 0.6%. | Same as L4a, plus one evaluation context per decision (no repeated `getUnitCentroid` / threat maps). | 25% / 50% | AI1 shooting, AI2 charge / fight, AI4 driver |
| L4c | AI movement driver: staging + confirming model moves, including the engine validation they trigger | 7.4% | 8.0% | `executeAiMovement` → `tryStageAndConfirm`: one staged action per model, each validated (`validateDestination`, `terrainAt`, `positionOverlapsOtherModels`, terrain penalty), with clones per stage. | Validate a model move against a per-move prepared context (others' bases and terrain prepared once per unit move, not per model); no full-state clone per staged model. Same actions, same order. | 30% / 60% | AI4 (driver) + Y3 (movement validate / process) |
| L6 | clone family (`structuredClone`, `cloneValue`) | 6.2% | 5.5% | About 10–14k structuredClone calls / game (tree-5 attribution). | Structural sharing / copy-on-write (AI3's design, `.llm/perf-structural-sharing.md`, ~1.10×, which also cuts part of L7). | 90% / 95% | C1 (core) + AI3 (design) |
| L7 | GC | 5.2% | 5.6% | Allocation churn: 0.7 / 2.2 GB per game (tree 5); top sites `modelDistancePxState`, `closestEdgePointPx`, `erModels*`, `Object.keys`. | Follows L6 + allocation-free geometry (prepared models, no per-call arrays). | 40% / 60% | everyone (C1, AI1, AI2) |
| L5 | availableActions: charge / movement / fight / command | 5.0% | 7.8% | Charge `canUnitCharge` / `chargeRangeCheck` (all-pairs `closestEdgePointPx`, 92 calls/game, a `gdFormat` string per target), movement `isUnitEngagedMp` / `availableMoveTypes`, fight `groupEligibleToFight`. | One unit-pair distance / engagement matrix per call, reused by every check in it. Strings formatted only when the log line is emitted (logging kept). | 50% / 80% | Y5 charge, Y3 movement, Y6 fight |
| L3 | stratagem window offers (other than targeting) | 4.9% | 3.1% | `processWindowQueue` → `getAllWindowOffers` for both players for every queued window. Self time: `concatOf` (codex hooks), clones, `registryKey`. | Offer-eligibility predicates evaluated once per (window, player, content key); the codex hooks list compiled once per game per faction. | 50% / 80% | C1 (windows) + Y4 (overwatch offers) + Z* (codex offers) |
| L10 | codex per-query helpers | 6.0% | 3.9% | `hooks any / first / sum / concatOf`, `headId`, `hasKeyword`, `diffsNothing`, `normName`, SM `isM4bUnit` / `has`, Orks `fold`. | Per-game index: unit → abilities / keywords / faction hooks, built once and invalidated only by the writes that change abilities (attach / detach, destroyed). | 40% / 70% | Z1 / Z3b / Z4 / Z5 (codex common: whoever owns `codex/common.ts` + `hooks.ts`) |
| L11 | per-query lookups (attached, detachments, effects, weapons, loadout) | 2.0% | 2.6% | `effects/variant get`, `boardWeaponFor`, `attachedUnitTargetId` (scans all units), `data/loadout has`, `getWeaponProfile`. | `attachedUnitTargetId`: an attached-to index per epoch. Weapons: AI3 90149c86 already caches by epoch; extend it to content keys. | 60% / 80% | C1 / AI2 |
| L12 | fight runtime flush / reload, shooting locals | 2.1% | 0.9% | FightRt JSON round trip per action. | Keep the runtime as objects; write back only the changed fields. | 80% / 90% | Y6 (fight) + Y4 (shooting locals) |
| L8 | geometry kernels, engine side (other) | 2.8% | 1.4% | Movement validation, terrain penalty, bases. | L1(b) kernels + prepared bases. | 50% / 70% | AI1 / C1 |
| L9 | engagement scans (other) | 1.4% | 1.5% | `erSet` / `erModels` / `isUnitEngaged`. | Engagement set per content key (positions). | 50% / 70% | C1 |
| L14 | JSON equality | 0.7% | 1.2% | `eqNorm` / `sameJson` in diffs. | Structural equality without normalisation where both sides are typed. | 50% / 80% | C1 / Y1 |
| L13 | formatting / string building | 0.5% | 0.2% | `gdFormat` in hot paths. | Lazy formatting; **every debug log line stays** (project rule). | 70% / 90% | Y5 (`chargeRangeCheck`) |
| L16 | engine other (rules code self time) | 13.3% | 7.2% | Long tail: `dispatchRun`, `missions/util get`, `windowEventsDetect`, `base.clone`, `terrainPiecesFromPx` (rebuilt per call; per-game constant), … | Per-owner micro-work; `terrainPiecesFromPx` once per game. | 15% / 30% | phase owners |
| — | worker / runner overhead | 2.5% of wall | 2.9% of wall | Worker start-up (engine data loaded in the first play-out), message passing, tail imbalance (`RunStats`). | Pre-warm workers (data loaded before the timer), smaller tail shards. | half / 3/4 | SIM / Z5 |
| — | sim runner, AI other self, runtime | 1.2% | 0.4% | — | — | 0 | — |

**Cumulative, realistic ceilings** (in the order of the table above; 3×200 at W = 4):

| after | orks × | orks s | ironhands × | ironhands s |
|---|---|---|---|---|
| L1 targeting + LOS | 1.07 | 154.6 | 1.18 | 405.6 |
| + L2 objective control | 1.13 | 146.5 | 1.25 | 381.9 |
| + L6 clones | 1.21 | 137.3 | 1.34 | 358.0 |
| + L7 GC | 1.24 | 133.9 | 1.38 | 347.3 |
| + L4a AI movement | 1.30 | 127.2 | 1.45 | 328.5 |
| + L4b AI other | 1.36 | 122.1 | 1.50 | 317.9 |
| + L4c movement driver | 1.40 | 118.4 | 1.56 | 306.5 |
| + L5 availableActions rest | 1.45 | 114.3 | 1.66 | 287.8 |
| + L3 window offers | 1.51 | 110.2 | 1.71 | 280.3 |
| + L10 codex helpers | 1.56 | 106.1 | 1.75 | 272.9 |
| + L11 lookups | 1.59 | 104.2 | 1.80 | 265.5 |
| + L12 fight runtime | 1.64 | 101.4 | 1.82 | 262.2 |
| + L8, L9, L14, L13 | 1.71 | 96.9 | 1.90 | 251.5 |
| + L16 tail | 1.77 | 93.6 | 1.94 | 246.3 |
| + worker idle halved | **1.80** | **92.4** | **1.97** | **242.7** |
| stretch ceilings, all levers | 2.87 | 57.8 | 3.39 | 140.9 |

Reading it:
- Even with L1 at 100%, ironhands' L1 alone is ×1.30. No single exact lever is worth more than ×1.2 on orks.
- The top three exact levers per root are L1, L2 and L4a / L6. The cross-cutting geometry kernel (L1(b): `segmentIntersectsSegmentPx` is 7–10% self on both roots) helps L1, L4a, L4b, L4c and L8 together, so it is the best single change.

## USER DECISION levers (change outcomes or the exit criterion; NOT applied)

| lever | effect (estimate) | why it is a user decision |
|---|---|---|
| **Core count W** (budget is "W workers") | Wall time scales ~1/W (compute is 97% of worker time). W = 8: orks 166 → ~85 s now, ~46 s after the realistic levers ✓. Ironhands needs W ≈ 16 (realistic) or ≈ 10 (stretch). | It changes the machine the exit criterion is stated for. Browser W is `navigator.hardwareConcurrency`. |
| **Horizon** (`--until-round N`, VP margin at round N) | Measured on tree 6 (3x200, W = 4): after 1 round orks 38.4 s ✓ / ironhands 61.0 s; after 2 rounds orks 85.1 s / ironhands 204.6 s. With the realistic exact levers: after 2 rounds orks ~47 s ✓, ironhands ~104 s; after 1 round both pass (ironhands ~31 s). | It answers a different question (VP margin at round N, not final result). |
| **Fewer play-outs** (3 × n with n < 200) | Linear in n: n = 100 halves time and widens the CIs ~1.4×. | It changes the statistical power of the what-if. |
| **Cheaper rollout policy** (legal / random, or a lighter AI for future turns) | AI thinking is 24–34% of compute (L4a + L4b + the AI part of L4c). Games played by another policy are different games. | It changes the game outcomes being estimated. |
| **Adaptive stopping** (stop a candidate once its CI separates) | Often 2–4× fewer play-outs for clear-cut decisions. | It changes the exit criterion's fixed 3×200 to a sequential test. |
| **Per-root budget** | e.g. 60 s for orks-sized armies and more for marine mirrors. | It changes the criterion. |

## Not measured / caveats

- **Ceilings are estimates.** None of these levers is implemented; a lever's owner should measure the real share removed with `bench-game` (A/B, same seeds) and `--check`.
- Horizons were measured on tree 6 (README); the 'with levers' horizon figures assume the same speed-up as full games.
- Shares come from one 8-game profile per root, sampled at ~1 ms. Small buckets (< 1%) carry ±0.3 pt sampling noise.
- **Stale scenario pins (owner of `sim/test/scenarios-ai.test.ts` should re-pin):** `scenarios-ai.test.ts` has 2 tests that fail on trees 5 and 6, `custodian_charge_congested_ovals` and `horde_movement`.
  - Both expect `blocked` because SCORING / SHOOTING had no availableActions when they were pinned. On the integration tree they play on (`pass`).
- Tools: `tools/levers.mjs` (disjoint lever shares; `TOP=n` lists the top self functions per lever), `tools/buckets.mjs` (entry × self-category partitions; `FOCUS=<bucket>` drills down), `tools/incfn.mjs` (inclusive % per function name).
