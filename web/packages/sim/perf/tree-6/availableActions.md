# Tree 6: where availableActions goes (ironhands-vs-wolves; orks for comparison)

Coordinator ask: "break availableActions on ironhands (1.15 ms each, 16% on tree 5) down by phase and by callee".
On tree 6 terrain polygons are read (Y6 ad045ff8b), so terrain LOS now costs: availableActions is
**~21% of ironhands wall, 1.9 ms per call** (tree 5: 16%, 1.15 ms).

Tools: `tools/avail-phase.ts.txt` (copy to whatif/scripts/ as .ts; wraps each phase handler's
availableActions, keyed by phase and by the paused-on flag; instrumented, 4 games after 1 warm-up)
and `tools/avail-callee.mjs <cpuprofile dir>` (every sample under a handler's availableActions frame,
by handler / direct callee / call path / self function; DEPTH=7 for the paths below).

## By phase (instrumented)

```
## ironhands-vs-wolves: availableActions by phase / situation (4 games, 2.87 s/game instrumented, 717 actions/game)

total: 317 calls/game, 601 ms/game = 20.9% of wall, 1.89 ms/call

| phase / situation | calls/game | ms/game | ms/call | max ms | avg #actions | % of availableActions |
|---|---|---|---|---|---|---|
| SHOOTING / main | 45.5 | 368 | 8.09 | 51.4 | 8.8 | 61.2% |
| CHARGE / main | 92.5 | 126 | 1.36 | 4.4 | 10.1 | 20.9% |
| MOVEMENT / main | 84.0 | 65 | 0.77 | 3.6 | 20.5 | 10.8% |
| FIGHT / main | 60.8 | 35 | 0.58 | 1.7 | 1.7 | 5.9% |
| COMMAND / main | 21.5 | 7 | 0.32 | 0.8 | 4.7 | 1.1% |
| SCORING / main | 8.3 | 0 | 0.03 | 0.1 | 4.3 | 0.0% |
| CHARGE / charge.awaiting_heroic_intervention | 4.5 | 0 | 0.01 | 0.0 | 2.0 | 0.0% |
| CHARGE / charge.awaiting_tank_shock | 0.3 | 0 | 0.01 | 0.0 | 2.0 | 0.0% |

## orks-vs-custodes: availableActions by phase / situation (4 games, 0.86 s/game instrumented, 494 actions/game)

total: 280 calls/game, 75 ms/game = 8.7% of wall, 0.27 ms/call

| phase / situation | calls/game | ms/game | ms/call | max ms | avg #actions | % of availableActions |
|---|---|---|---|---|---|---|
| SHOOTING / main | 27.3 | 31 | 1.15 | 4.9 | 3.7 | 42.0% |
| FIGHT / main | 96.8 | 16 | 0.16 | 2.6 | 1.8 | 21.2% |
| CHARGE / main | 64.0 | 16 | 0.25 | 1.3 | 4.5 | 21.0% |
| MOVEMENT / main | 53.8 | 8 | 0.16 | 0.9 | 7.8 | 11.2% |
| COMMAND / main | 19.3 | 3 | 0.15 | 0.6 | 3.0 | 3.8% |
| SCORING / main | 12.3 | 0 | 0.03 | 0.1 | 5.2 | 0.5% |
| FIGHT / fight.awaiting_counter_offensive | 1.8 | 0 | 0.13 | 0.2 | 2.1 | 0.3% |
| CHARGE / charge.awaiting_heroic_intervention | 4.3 | 0 | 0.00 | 0.0 | 2.0 | 0.0% |
| CHARGE / charge.awaiting_tank_shock | 0.5 | 0 | 0.01 | 0.0 | 2.0 | 0.0% |

```

## Who owns it

1. **Shooting, 61% (Y4 shooting + visibility/geometry)**: `ShootingQueries.availableActions` calls
   `hasEligibleTargets(unit)` for each of ~8.5 units. That runs `getEligibleTargets(unit, firstMatchOnly)`,
   which runs LOS (`checkTargetVisibilityCore` → `checkLineOfSight` → `lineClear11ePx` → `segmentTouchesPolygonPx`).
   - 79% of shooting's availableActions profile time is in `hasEligibleTargets`; LOS is 33% of all availableActions.
   - A unit with no visible target scans every target and model pair. That is why ironhands takes 8.1 ms per call and orks 1.15 ms.
   - **`memoHasEligibleTargets` never hits.** A counter on tree 6 over 4 ironhands games plus warm-up: 1959 calls, 0 hits, 1959 misses, 229 new epochs.
   - Each availableActions call comes after an applied action, so the (state, epoch) key is always new, and within one call each unit is asked once.
   - A cache that helps needs a key that survives unrelated writes. For example, per (shooter, target) LOS keyed on both units' model positions, alive sets and terrain. Pair LOS does not change when a third unit's wounds change.
2. **Charge, 21% (Y5 charge)**: `canUnitCharge` → `unitInEngagementRange` → `modelDistancePxState`, plus
   `eligibleTargetsForUnit` → `chargeRangeCheck` → `chargeMinDistanceToTarget`.
   - Both use all-pairs edge distance (`closestEdgePointPx`), and they are 92 calls/game.
   - `chargeRangeCheck` also `gdFormat`s a string per target (0.8%).
3. **Movement, 11% (Y3 movement)**: `movementAvailableActions` → `isUnitEngagedMp` → `isPositionInEngagementRange`
   (8% of availableActions), plus `availableMoveTypes` → `isUnitEngaged` → `erSet` (5%).
4. **Fight, 6% (Y6)**: `endFightStatus` → `peekSelection` → `selectableUnits` → `groupEligibleToFight`.

## By call path (profile, 8 games; % of profile, % of availableActions)

```
### by call path (3 deep)  (% of profile, % of availableActions)
  5.51%   32.8%  engine/src/phases/shooting/queries.ts: hasEligibleTargets › memoHasEligibleTargets › (anon) › eligibleTargets › getEligibleTargets › visibleWithMemo › checkTargetVisibilityCore
  0.96%    5.7%  engine/src/phases/shooting/queries.ts: hasEligibleTargets › memoHasEligibleTargets › (anon) › eligibleTargets › getEligibleTargets › visibleWithMemo › rangeOf
  0.64%    3.8%  engine/src/phases/charge/phase.ts: canUnitCharge › unitInEngagementRange › inEngagementRange › modelDistancePxState › modelDistancePxPrepared › closestEdgePointPx
  0.62%    3.7%  engine/src/phases/shooting/queries.ts: hasEligibleTargets › memoHasEligibleTargets › (anon) › eligibleTargets › getEligibleTargets › isTargetInFriendlyEngagement › erSet
  0.56%    3.3%  engine/src/phases/shooting/queries.ts: hasEligibleTargets › memoHasEligibleTargets › (anon) › eligibleTargets › getEligibleTargets › loneOperativeBlocks › hasLoneOperative
  0.50%    3.0%  engine/src/phases/shooting/queries.ts: hasEligibleTargets › memoHasEligibleTargets › (anon) › eligibleTargets › getEligibleTargets › weaponProfileCanTarget › hunterProfileTargetKeywords
  0.44%    2.6%  engine/src/phases/charge/phase.ts: eligibleTargetsForUnit › chargeRangeCheck › chargeMinDistanceToTarget › distIn › modelDistancePxState › modelDistancePxPrepared › closestEdgePointPx
  0.43%    2.6%  engine/src/phases/movement/index.ts: movementAvailableActions › isUnitEngagedMp › isPositionInEngagementRange › inErShapeAware › modelDistancePxState › modelDistancePxPrepared › closestEdgePointPx
  0.35%    2.1%  engine/src/phases/fight/index.ts: fightAvailableActions › endFightStatus › peekSelection › walk › selectableUnits › eligibleUnits › groupEligibleToFight
  0.32%    1.9%  engine/src/phases/movement/index.ts: movementAvailableActions › availableMoveTypes › eligible › unengagedOnBattlefield › isUnitEngaged › isUnitEngaged › erSet
  0.26%    1.5%  engine/src/phases/charge/phase.ts: canUnitCharge › unitInEngagementRange › inEngagementRange › modelDistancePxState
  0.22%    1.3%  engine/src/phases/shooting/queries.ts: hasEligibleTargets › memoHasEligibleTargets › (anon) › eligibleTargets › getEligibleTargets › getUnitWeapons › getUnitWeapons
  0.17%    1.0%  engine/src/phases/charge/phase.ts: eligibleTargetsForUnit › chargeRangeCheck › chargeMinDistanceToTarget › distIn › modelDistancePxState
  0.16%    1.0%  engine/src/phases/fight/index.ts: fightAvailableActions › endFightStatus › unfoughtEligibleUnits › eligibleToFight › isUnitEngaged › isUnitEngaged › erSet
  0.16%    1.0%  engine/src/phases/movement/index.ts: movementAvailableActions › isUnitEngagedMp › isPositionInEngagementRange › inErShapeAware › modelDistancePxState
  0.15%    0.9%  engine/src/phases/charge/phase.ts: eligibleTargetsForUnit › chargeRangeCheck
  0.15%    0.9%  engine/src/phases/shooting/queries.ts: hasEligibleTargets › memoHasEligibleTargets › (anon) › eligibleTargets › getEligibleTargets › isTargetInFriendlyEngagement
  0.14%    0.8%  engine/src/phases/charge/phase.ts: eligibleTargetsForUnit › chargeRangeCheck › gdFormat
  0.14%    0.8%  engine/src/phases/shooting/queries.ts: hasEligibleTargets › memoHasEligibleTargets › (anon) › eligibleTargets › getEligibleTargets
  0.13%    0.8%  engine/src/phases/movement/index.ts: movementAvailableActions
  0.13%    0.8%  engine/src/phases/charge/phase.ts: eligibleTargetsForUnit › chargeRangeCheck › gdFormat › num › fixedExact

### by self function  (% of profile, % of availableActions)
  1.62%    9.6%  closestEdgePointPx engine/src/geometry/bases.ts:150
  1.40%    8.4%  segmentIntersectsSegmentPx engine/src/geometry/godot2d.ts:14
  1.00%    6.0%  attachedUnitTargetId engine/src/rules/attached.ts:34
  0.78%    4.6%  get engine/src/effects/variant.ts:9
  0.70%    4.1%  modelDistancePxState engine/src/rules/state-geometry.ts:23
  0.47%    2.8%  erModelOf engine/src/rules/engagement.ts:110
  0.36%    2.1%  erModels engine/src/rules/engagement.ts:76
  0.35%    2.1%  memoKey engine/src/rules/visibility.ts:321
  0.34%    2.0%  headId engine/src/codex/common.ts:186
  0.30%    1.8%  modelDistancePxPrepared engine/src/geometry/measure.ts:110
  0.29%    1.7%  pairScanFor engine/src/rules/visibility.ts:482
  0.29%    1.7%  segmentTouchesPolygonPx engine/src/geometry/los.ts:105
  0.28%    1.7%  isUnitEngaged engine/src/rules/engagement.ts:242
  0.26%    1.6%  erSet engine/src/rules/engagement.ts:88
  0.20%    1.2%  isModelHidden engine/src/rules/visibility.ts:238
  0.20%    1.2%  pxModelFromState engine/src/rules/state-geometry.ts:16
  0.19%    1.1%  has engine/src/rules/movetypes/common.ts:69
  0.18%    1.1%  playerDetachmentKeys engine/src/data/army/army-detachments.ts:88
  0.16%    0.9%  (anon) engine/src/data/godot-string.ts:30
  0.16%    0.9%  attachedUnitComponentIds engine/src/data/loadout/stamping.ts:661
  0.15%    0.9%  makeShape engine/src/geometry/bases.ts:73
```

## Terrain geometry overall (new on tree 6)

`segmentIntersectsSegmentPx` is #1 self on both roots: 10.3% (ironhands) and 7.0% (orks).
- Nearly all of it is reached through `isPointInPolygonPx`, which runs a ray cast over every edge with no bounding-box rejection.
- A bbox pre-test is a cheap win if it is exact: a point outside the bbox by more than the `is_equal_approx` epsilon cannot be inside or on an edge. Owner: geometry (AI1 / C1).

```
segmentIntersectsSegmentPx inclusive 10.0%
  3.15% segmentTouchesPolygonPx engine/src/geometry/los.ts:105 › isPointInPolygonPx engine/src/geometry/godot2d.ts:46
  1.69% lineClear11ePx engine/src/geometry/los.ts:182 › segmentTouchesPolygonPx engine/src/geometry/los.ts:105
  1.28% chargeTerrainPenalty engine/src/geometry/terrain.ts:727 › isPointInPolygonPx engine/src/geometry/godot2d.ts:46
  0.85% pmOverlapsPolygonPx engine/src/geometry/polygon.ts:81 › isPointInPolygonPx engine/src/geometry/godot2d.ts:46
  0.53% circleOverlapsPolygonPx engine/src/geometry/terrain.ts:203 › isPointInPolygonPx engine/src/geometry/godot2d.ts:46
  0.39% modelTerrainPx engine/src/geometry/terrain.ts:254 › isPointInPolygonPx engine/src/geometry/godot2d.ts:46
  0.39% chargeTerrainPenalty engine/src/geometry/terrain.ts:727 › lineCrossesPolygonEdgesPx engine/src/geometry/terrain.ts:323
  0.28% pipFrom ai/src/move/compute.ts:857 › isPointInPolygonPx engine/src/geometry/godot2d.ts:46
  0.25% movementTerrainPenalty engine/src/geometry/terrain.ts:664 › isPointInPolygonPx engine/src/geometry/godot2d.ts:46
  0.23% terrainAt engine/src/phases/movement/geometry.ts:212 › isPointInPolygonPx engine/src/geometry/godot2d.ts:46
  0.20% (anon) engine/src/geometry/terrain.ts:335 › lineCrossesPolygonEdgesPx engine/src/geometry/terrain.ts:323
  0.13% pathBlockedByTerrain ai/src/move/compute.ts:814 › isPointInPolygonPx engine/src/geometry/godot2d.ts:46
  0.12% modelPieceFlags engine/src/geometry/terrain.ts:76 › isPointInPolygonPx engine/src/geometry/godot2d.ts:46
  0.10% checkPositionHasTerrainCover ai/src/eval/damage.ts:357 › isPointInPolygonPx engine/src/geometry/godot2d.ts:46
segmentIntersectsSegmentPx inclusive 6.5%
  1.45% chargeTerrainPenalty engine/src/geometry/terrain.ts:727 › isPointInPolygonPx engine/src/geometry/godot2d.ts:46
  0.63% circleOverlapsPolygonPx engine/src/geometry/terrain.ts:203 › isPointInPolygonPx engine/src/geometry/godot2d.ts:46
  0.57% chargeTerrainPenalty engine/src/geometry/terrain.ts:727 › lineCrossesPolygonEdgesPx engine/src/geometry/terrain.ts:323
  0.50% movementTerrainPenalty engine/src/geometry/terrain.ts:664 › isPointInPolygonPx engine/src/geometry/godot2d.ts:46
  0.49% (anon) engine/src/geometry/terrain.ts:335 › lineCrossesPolygonEdgesPx engine/src/geometry/terrain.ts:323
  0.45% segmentTouchesPolygonPx engine/src/geometry/los.ts:105 › isPointInPolygonPx engine/src/geometry/godot2d.ts:46
  0.36% modelTerrainPx engine/src/geometry/terrain.ts:254 › isPointInPolygonPx engine/src/geometry/godot2d.ts:46
  0.33% lineClear11ePx engine/src/geometry/los.ts:182 › segmentTouchesPolygonPx engine/src/geometry/los.ts:105
  0.24% modelPieceFlags engine/src/geometry/terrain.ts:76 › isPointInPolygonPx engine/src/geometry/godot2d.ts:46
  0.21% terrainAt engine/src/phases/movement/geometry.ts:212 › isPointInPolygonPx engine/src/geometry/godot2d.ts:46
  0.20% pmOverlapsPolygonPx engine/src/geometry/polygon.ts:81 › isPointInPolygonPx engine/src/geometry/godot2d.ts:46
  0.20% pipFrom ai/src/move/compute.ts:857 › isPointInPolygonPx engine/src/geometry/godot2d.ts:46
  0.19% movementTerrainPenalty engine/src/geometry/terrain.ts:664 › lineCrossesPolygonEdgesPx engine/src/geometry/terrain.ts:323
  0.14% pathBlockedByTerrain ai/src/move/compute.ts:814 › isPointInPolygonPx engine/src/geometry/godot2d.ts:46
isPointInPolygonPx inclusive 8.2%
  3.22% checkLineOfSight › enhancedHasLos › lineClear11ePx › segmentTouchesPolygonPx
  0.65% canMoveThrough11eAdapter › canMoveThrough11e › sweptBaseHitsPiece › pmOverlapsPolygonPx
  0.40% normalMoveTerrainPenalty › estimateChargeTerrainPenalty › calculateChargeTerrainPenalty › chargeTerrainPenalty
  0.38% doglegLegal › estimateChargeTerrainPenalty › calculateChargeTerrainPenalty › chargeTerrainPenalty
  0.37% pairContextOf › modelTerrain › modelTerrainPx › circleOverlapsPolygonPx
  0.33% computeMovementTowardTargetImpl › planDogleg › pathBlockedByTerrain › pipFrom
  0.32% cmBestCandidate › cmFeasible › calculateChargeTerrainPenalty › chargeTerrainPenalty
  0.29% enhancedHasLos › pairContextOf › modelTerrain › modelTerrainPx
  0.23% isModelHidden › modelTerrain › modelTerrainPx › circleOverlapsPolygonPx
  0.19% validate › validateStageModelMove › movementTerrainPenaltyMp › movementTerrainPenalty
  0.19% modelOverlapsAnyWallMemo › overlapsAnyWall › solidEndpointBlocker11e › pmOverlapsPolygonPx
  0.14% process › processStageModelMove › movementTerrainPenaltyMp › movementTerrainPenalty
  0.14% evaluateBestCharge › estimateChargeTerrainPenalty › calculateChargeTerrainPenalty › chargeTerrainPenalty
  0.13% validateStageModelMove › movementTerrainPenaltyMp › verticalClimbCost › terrainAt
isPointInPolygonPx inclusive 5.6%
  0.79% cmBestCandidate › cmFeasible › calculateChargeTerrainPenalty › chargeTerrainPenalty
  0.45% checkLineOfSight › enhancedHasLos › lineClear11ePx › segmentTouchesPolygonPx
  0.40% normalMoveTerrainPenalty › estimateChargeTerrainPenalty › calculateChargeTerrainPenalty › chargeTerrainPenalty
  0.36% validate › validateStageModelMove › movementTerrainPenaltyMp › movementTerrainPenalty
  0.34% computeMovementTowardTargetImpl › planDogleg › pathBlockedByTerrain › pipFrom
  0.30% pairContextOf › modelTerrain › modelTerrainPx › circleOverlapsPolygonPx
  0.23% process › processStageModelMove › movementTerrainPenaltyMp › movementTerrainPenalty
  0.21% enhancedHasLos › pairContextOf › modelTerrain › modelTerrainPx
  0.21% doglegLegal › estimateChargeTerrainPenalty › calculateChargeTerrainPenalty › chargeTerrainPenalty
  0.20% isModelHidden › modelTerrain › modelTerrainPx › circleOverlapsPolygonPx
  0.20% obscuredByDense11e › visibilityExclusionsPx › modelPieceFlags › circleOverlapsPolygonPx
  0.19% canMoveThrough11eAdapter › canMoveThrough11e › sweptBaseHitsPiece › pmOverlapsPolygonPx
  0.14% hiddenModelVisibleTo › isModelHidden › modelTerrain › modelTerrainPx
  0.13% unitHasCover11e › visibilityLines11ePx › visibilityExclusionsPx › modelPieceFlags
```
