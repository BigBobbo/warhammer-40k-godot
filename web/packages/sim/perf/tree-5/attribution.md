# Tree 5 attribution (tree f26edf4e, policy ai)

How measured (all on tree 5; nothing here changes the tree):
1. **CPU profile, clone family by caller** (`clone-attr.mjs` over the tree-5 8-game cpuprofiles, module
   loading excluded): every sample inside `structuredClone` / `cloneValue` is charged to the
   outermost clone frame's non-clone caller (self + children of the clone). All callers >= 0.1%.
   Plus the inclusive % of named entry points (a function counted once per sample).
2. **Call counts** (temporary instrumentation, 4 games after 1 warm-up, removed afterwards):
   wrappers on every registered phase handler's availableActions / validate / process / enter /
   exit / shouldComplete / afterAction / endOfFrame, on ctx.decider / ctx.windowDecider.decide and
   AiDriver.evaluateAndAct / submit (count + inclusive wall); `globalThis.structuredClone` and a
   counter in core/diff.ts `cloneValue` (top-level calls only) with a 1-in-20 sampled caller and
   the clone's top-level size (keys or items). Instrumented games run ~5% slower.
   AI decisions = evaluateAndAct calls; AI's own thinking ≈ evaluateAndAct − submit.
3. **Allocation churn** (V8 sampling heap profiler with objects collected by minor AND major GC
   included, 32 KiB interval, 4 games after 1 warm-up; module loading excluded). Built-ins
   (Object.keys, iterators, ...) are charged to their JavaScript caller (`keys <- f`).
   Orks ≈ 675 MB allocated per game, ironhands ≈ 2.2 GB per game.

## 1. structuredClone + cloneValue by caller (CPU, % of total time)

```
######## orks-vs-custodes
total 7.34 s (module loading excluded); clone family 12.60% (structuredClone 9.61%, cloneValue 2.99%)

| % of total (self+children) | clone <- caller |
|---|---|
| 1.09 | structuredClone <- clone engine/src/missions/secondary/state.ts:144 |
| 0.90 | structuredClone <- unitsWorkBoard engine/src/phases/shooting/phase.ts:2276 |
| 0.83 | cloneValue <- Scratch engine/src/codex/custodes/common.ts:238 |
| 0.79 | cloneValue <- setValue engine/src/core/diff.ts:175 |
| 0.71 | structuredClone <- FightRt engine/src/phases/fight/runtime.ts:69 |
| 0.55 | structuredClone <- clone engine/src/engine/windows/queue.ts:30 |
| 0.54 | cloneValue <- inPlaceDiffsOn engine/src/codex/common.ts:339 |
| 0.51 | structuredClone <- snapshotSharingStatic engine/src/core/shared-snapshot.ts:14 |
| 0.49 | structuredClone <- stampSafeView engine/src/data/loadout/view.ts:29 |
| 0.40 | structuredClone <- submit ai/src/driver/loop.ts:226 |
| 0.39 | structuredClone <- enforceCoherency11e engine/src/rules/coherency.ts:206 |
| 0.37 | cloneValue <- withApplied engine/src/codex/orks/abilities-activated.ts:173 |
| 0.36 | structuredClone <- putMove engine/src/phases/movement/local.ts:70 |
| 0.35 | structuredClone <- setBase engine/src/engine/windows/state.ts:91 |
| 0.33 | structuredClone <- flush engine/src/phases/fight/runtime.ts:86 |
| 0.31 | structuredClone <- clone engine/src/missions/primary/state.ts:42 |
| 0.30 | structuredClone <- get L engine/src/phases/shooting/phase.ts:187 |
| 0.28 | structuredClone <- decide ai/src/decide.ts:185 |
| 0.25 | cloneValue <- addToArray engine/src/core/diff.ts:243 |
| 0.24 | structuredClone <- getActiveMissions engine/src/missions/secondary/queries.ts:10 |
| 0.24 | structuredClone <- snapshotBoard engine/src/phases/movement/end.ts:253 |
| 0.24 | structuredClone <- getMove engine/src/phases/movement/local.ts:64 |
| 0.21 | structuredClone <- flushLocals engine/src/phases/shooting/locals.ts:46 |
| 0.15 | structuredClone <- boardWithPositions engine/src/rules/reactive-move.ts:143 |
| 0.12 | structuredClone <- windowEventsDetect engine/src/engine/windows/events.ts:78 |
| 0.12 | structuredClone <- get_active_missions engine/src/phases/command/missions-port.ts:172 |
| 0.10 | cloneValue <- buildAttachedAllocationUnit11e engine/src/damage/allocation-11e.ts:341 |
| 0.10 | structuredClone <- setMl engine/src/phases/movement/local.ts:49 |
| 1.33 | (callers below 0.1% each) |

| inclusive % | function |
|---|---|
| 62.76 | dispatch@core/pipeline |
| 5.78 | validate@ |
| 50.88 | process@ |
| 7.78 | availableActions@driver/available |
| 0.00 | applyStateChanges@core/diff |
| 2.10 | apply@core/tx |
| 0.00 | stateHash@ |
| 87.87 | evaluateAndAct@driver/loop |
| 18.92 | decide@ai/src/decide |
| 2.91 | decide@reactive/window-decider |
| 0.03 | decide@reactive/decider |
| 0.00 | endOfFrame@ |
######## ironhands-vs-wolves
total 22.45 s (module loading excluded); clone family 11.61% (structuredClone 8.65%, cloneValue 2.95%)

| % of total (self+children) | clone <- caller |
|---|---|
| 1.54 | cloneValue <- inPlaceDiffs engine/src/codex/common.ts:312 |
| 1.26 | structuredClone <- unitsWorkBoard engine/src/phases/shooting/phase.ts:2276 |
| 1.03 | structuredClone <- snapshotSharingStatic engine/src/core/shared-snapshot.ts:14 |
| 0.53 | structuredClone <- use engine/src/codex/space_marines/abilities-a-cards.ts:700 |
| 0.51 | structuredClone <- use engine/src/codex/space_marines/abilities-c.ts:1534 |
| 0.47 | structuredClone <- stampSafeView engine/src/data/loadout/view.ts:29 |
| 0.47 | structuredClone <- get L engine/src/phases/shooting/phase.ts:187 |
| 0.43 | cloneValue <- use engine/src/codex/space_marines/abilities-b-cards.ts:446 |
| 0.41 | cloneValue <- setValue engine/src/core/diff.ts:175 |
| 0.37 | structuredClone <- decide ai/src/decide.ts:185 |
| 0.32 | structuredClone <- FightRt engine/src/phases/fight/runtime.ts:69 |
| 0.30 | structuredClone <- flushLocals engine/src/phases/shooting/locals.ts:46 |
| 0.28 | structuredClone <- clone engine/src/engine/windows/queue.ts:30 |
| 0.26 | structuredClone <- putMove engine/src/phases/movement/local.ts:70 |
| 0.23 | structuredClone <- clone engine/src/missions/secondary/state.ts:144 |
| 0.22 | structuredClone <- getMove engine/src/phases/movement/local.ts:64 |
| 0.22 | structuredClone <- enforceCoherency11e engine/src/rules/coherency.ts:206 |
| 0.20 | structuredClone <- submit ai/src/driver/loop.ts:226 |
| 0.20 | structuredClone <- snapshotBoard engine/src/phases/movement/end.ts:253 |
| 0.19 | cloneValue <- onMovementPhaseEnd engine/src/codex/space_marines/abilities-b.ts:386 |
| 0.17 | structuredClone <- setBase engine/src/engine/windows/state.ts:91 |
| 0.17 | structuredClone <- localsFor engine/src/phases/shooting/locals.ts:29 |
| 0.17 | structuredClone <- clone engine/src/missions/primary/state.ts:42 |
| 0.12 | structuredClone <- flush engine/src/phases/fight/runtime.ts:86 |
| 0.11 | cloneValue <- buildAttachedAllocationUnit11e engine/src/damage/allocation-11e.ts:341 |
| 1.42 | (callers below 0.1% each) |

| inclusive % | function |
|---|---|
| 56.00 | dispatch@core/pipeline |
| 4.82 | validate@ |
| 45.97 | process@ |
| 14.41 | availableActions@driver/available |
| 0.01 | applyStateChanges@core/diff |
| 1.31 | apply@core/tx |
| 0.00 | stateHash@ |
| 87.91 | evaluateAndAct@driver/loop |
| 16.79 | decide@ai/src/decide |
| 2.72 | decide@reactive/window-decider |
| 0.02 | decide@reactive/decider |
| 0.00 | endOfFrame@ |

```

## 2. Entry points per game (instrumented)

## orks-vs-custodes: 4 games, 0.88 s/game (instrumented), 446 actions/game

| entry point | calls/game | calls/action | inclusive ms/game | % of game wall |
|---|---|---|---|---|
| AiDriver.evaluateAndAct | 251 | 0.56 | 825 | 94.2% |
| AiDriver.submit | 460 | 1.03 | 609 | 69.6% |
| phase.process | 446 | 1.00 | 490 | 55.9% |
| phase.enter | 60 | 0.13 | 79 | 9.0% |
| phase.availableActions | 250 | 0.56 | 67 | 7.6% |
| phase.validate | 460 | 1.03 | 47 | 5.4% |
| windowDecider.decide | 89 | 0.20 | 30 | 3.4% |
| phase.afterAction | 112 | 0.25 | 17 | 2.0% |
| phase.exit | 59 | 0.13 | 12 | 1.4% |
| phase.shouldComplete | 401 | 0.90 | 2 | 0.3% |
| decider.decide | 3 | 0.01 | 0 | 0.0% |

availableActions per AI decision (evaluateAndAct): 1.00


## ironhands-vs-wolves: 4 games, 2.13 s/game (instrumented), 694 actions/game

| entry point | calls/game | calls/action | inclusive ms/game | % of game wall |
|---|---|---|---|---|
| AiDriver.evaluateAndAct | 297 | 0.43 | 2035 | 95.4% |
| AiDriver.submit | 768 | 1.11 | 1308 | 61.3% |
| phase.process | 694 | 1.00 | 1059 | 49.7% |
| phase.availableActions | 296 | 0.43 | 340 | 16.0% |
| phase.enter | 42 | 0.06 | 135 | 6.3% |
| phase.validate | 768 | 1.11 | 112 | 5.2% |
| windowDecider.decide | 48 | 0.07 | 61 | 2.9% |
| phase.afterAction | 105 | 0.15 | 44 | 2.0% |
| phase.exit | 41 | 0.06 | 22 | 1.0% |
| phase.shouldComplete | 659 | 0.95 | 8 | 0.4% |
| decider.decide | 2 | 0.00 | 0 | 0.0% |

availableActions per AI decision (evaluateAndAct): 1.00



### structuredClone / cloneValue call counts and sampled callers

#### orks-vs-custodes
### structuredClone: 10682 calls/game, 23.9 per action, avg top-level size 8.1 keys/items

| est. calls/game (1-in-20 sample) | caller |
|---|---|
| 1355 | setBase (engine/src/engine/windows/state.ts:92) |
| 1295 | clone (engine/src/engine/windows/queue.ts:30) |
| 885 | windowEventsDetect (engine/src/engine/windows/events.ts:91) |
| 630 | clone (engine/src/abilities/unit.ts:49) |
| 620 | new FightRt (engine/src/phases/fight/runtime.ts:75) |
| 545 | setMl (engine/src/phases/movement/local.ts:50) |
| 540 | buildFinalOccupancy (engine/src/phases/movement/moves.ts:803) |
| 455 | stageMovePositions (engine/src/phases/movement/moves.ts:1083) |
| 440 | AiDriver.submit (ai/src/driver/loop.ts:227) |
| 365 | windowCtx (engine/src/stratagems/offers.ts:37) |
| 295 | clone (engine/src/missions/secondary/state.ts:144) |
| 225 | putMove (engine/src/phases/movement/local.ts:71) |
| 190 | getMove (engine/src/phases/movement/local.ts:66) |
| 175 | decide (ai/src/decide.ts:277) |
| 165 | mlGet (engine/src/phases/movement/local.ts:45) |
| 165 | stampSafeView (engine/src/data/loadout/view.ts:36) |
| 140 | clone (engine/src/rules/fight-sequencer.ts:52) |
| 140 | clone (engine/src/missions/primary/state.ts:42) |
| 140 | FightRt.flush (engine/src/phases/fight/runtime.ts:91) |
| 130 | defaultLocals (engine/src/phases/shooting/locals.ts:25) |
| 120 | captureShootingAlternatives (ai/src/eval/shooting.ts:660) |
| 115 | Module.processStageModelMove (engine/src/phases/movement/moves.ts:637) |
| 110 | boardWithPositions (engine/src/rules/reactive-move.ts:145) |
| 85 | dup (engine/src/phases/shooting/phase.ts:96) |
| 70 | Object.get_active_missions (engine/src/phases/command/missions-port.ts:172) |
| 70 | setL (engine/src/phases/command/local.ts:22) |
| 65 | get L (engine/src/phases/shooting/phase.ts:191) |
| 65 | sanitizeShootAssignments (ai/src/eval/shooting.ts:220) |
| 60 | getWindowOffers (engine/src/stratagems/offers.ts:83) |
| 55 | FightRt.reload (engine/src/phases/fight/runtime.ts:100) |

### cloneValue (top-level calls): 5866 calls/game, 13.1 per action, avg top-level size 4.9 keys/items

| est. calls/game (1-in-20 sample) | caller |
|---|---|
| 4630 | setValue (engine/src/core/diff.ts:227) |
| 590 | inPlaceDiffsOn (engine/src/codex/common.ts:342) |
| 450 | addToArray (engine/src/core/diff.ts:266) |
| 45 | buildAttachedAllocationUnit11e (engine/src/damage/allocation-11e.ts:345) |
| 40 | diffValues (engine/src/codex/common.ts:283) |
| 35 | new Scratch (engine/src/codex/custodes/common.ts:239) |
| 30 | buildAttachedAllocationUnit11e (engine/src/damage/allocation-11e.ts:355) |
| 20 | normalizeAllocation11eDice (engine/src/damage/allocation-11e.ts:507) |
| 5 | withApplied (engine/src/codex/orks/abilities-activated.ts:175) |
| 5 | normalizeAllocation11eDice (engine/src/damage/allocation-11e.ts:521) |
| 5 | inPlaceDiffs (engine/src/codex/common.ts:314) |
| 5 | use (engine/src/codex/orks/abilities-activated.ts:551) |
| 5 | armyUseDiff (engine/src/codex/orks/abilities.ts:213) |


#### ironhands-vs-wolves
### structuredClone: 14242 calls/game, 20.5 per action, avg top-level size 7.1 keys/items

| est. calls/game (1-in-20 sample) | caller |
|---|---|
| 1625 | setBase (engine/src/engine/windows/state.ts:92) |
| 1610 | clone (engine/src/engine/windows/queue.ts:30) |
| 1225 | windowEventsDetect (engine/src/engine/windows/events.ts:91) |
| 930 | stageMovePositions (engine/src/phases/movement/moves.ts:1083) |
| 810 | AiDriver.submit (ai/src/driver/loop.ts:227) |
| 735 | setMl (engine/src/phases/movement/local.ts:50) |
| 580 | captureShootingAlternatives (ai/src/eval/shooting.ts:660) |
| 570 | buildFinalOccupancy (engine/src/phases/movement/moves.ts:803) |
| 540 | windowCtx (engine/src/stratagems/offers.ts:37) |
| 510 | clone (engine/src/abilities/unit.ts:49) |
| 465 | putMove (engine/src/phases/movement/local.ts:71) |
| 460 | stampSafeView (engine/src/data/loadout/view.ts:36) |
| 375 | mlGet (engine/src/phases/movement/local.ts:45) |
| 360 | new FightRt (engine/src/phases/fight/runtime.ts:75) |
| 325 | getMove (engine/src/phases/movement/local.ts:66) |
| 265 | clone (engine/src/missions/secondary/state.ts:144) |
| 235 | decide (ai/src/decide.ts:277) |
| 220 | Module.processStageModelMove (engine/src/phases/movement/moves.ts:637) |
| 210 | defaultLocals (engine/src/phases/shooting/locals.ts:25) |
| 185 | dup (engine/src/phases/shooting/phase.ts:96) |
| 180 | get L (engine/src/phases/shooting/phase.ts:191) |
| 135 | clone (engine/src/data/stratagems/loader.ts:45) |
| 110 | clone (engine/src/missions/primary/state.ts:42) |
| 100 | sanitizeShootAssignments (ai/src/eval/shooting.ts:220) |
| 90 | postMovePrompts (engine/src/phases/movement/moves.ts:1101) |
| 85 | clone (engine/src/rules/fight-sequencer.ts:52) |
| 75 | setL (engine/src/phases/command/local.ts:22) |
| 75 | FightRt.flush (engine/src/phases/fight/runtime.ts:91) |
| 75 | tryEnemyEndedMoveWindow (engine/src/phases/movement/moves.ts:1124) |
| 70 | decide (ai/src/decide.ts:279) |

### cloneValue (top-level calls): 7178 calls/game, 10.3 per action, avg top-level size 5.1 keys/items

| est. calls/game (1-in-20 sample) | caller |
|---|---|
| 5870 | setValue (engine/src/core/diff.ts:227) |
| 710 | addToArray (engine/src/core/diff.ts:266) |
| 185 | inPlaceDiffs (engine/src/codex/common.ts:314) |
| 150 | buildAttachedAllocationUnit11e (engine/src/damage/allocation-11e.ts:345) |
| 125 | inPlaceDiffsOn (engine/src/codex/common.ts:342) |
| 60 | normalizeAllocation11eDice (engine/src/damage/allocation-11e.ts:507) |
| 30 | diffValues (engine/src/codex/common.ts:283) |
| 20 | buildAttachedAllocationUnit11e (engine/src/damage/allocation-11e.ts:355) |
| 10 | mortalWounds (engine/src/codex/space_marines/abilities-b-cards.ts:504) |
| 10 | use (engine/src/codex/space_marines/abilities-b-cards.ts:477) |
| 5 | use (engine/src/codex/space_marines/abilities-b-cards.ts:469) |


## 3. Allocation churn (sampled, including collected objects)

### orks-vs-custodes
sampled allocations 2698.7 MB (module loading excluded)

| # | MB | % | allocating function |
|---|---|---|---|
| 1 | 155.0 | 5.7% | structuredClone node:internal/worker/js_transferable:112 |
| 2 | 126.9 | 4.7% | closestEdgePointPx engine/src/geometry/bases.ts:150 |
| 3 | 110.8 | 4.1% | modelDistancePxState engine/src/rules/state-geometry.ts:23 |
| 4 | 64.8 | 2.4% | intOr engine/src/weapons/catalog.ts:75 |
| 5 | 61.9 | 2.3% | keys <- modelOc engine/src/codex/space_marines/abilities-b.ts:320 |
| 6 | 60.2 | 2.2% | terrainPiecesFromPx engine/src/missions/util.ts:129 |
| 7 | 55.4 | 2.1% | pxModelFromState engine/src/rules/state-geometry.ts:16 |
| 8 | 54.4 | 2.0% | erModels engine/src/rules/engagement.ts:76 |
| 9 | 42.6 | 1.6% | keys <- attachedUnitTargetId engine/src/rules/attached.ts:34 |
| 10 | 41.3 | 1.5% | modelInRangeOfHosts engine/src/missions/objectiveRange.ts:57 |
| 11 | 40.9 | 1.5% | getUnitCentroid ai/src/eval/damage.ts:76 |
| 12 | 39.8 | 1.5% | attachedUnitComponentIds engine/src/data/loadout/stamping.ts:661 |
| 13 | 37.6 | 1.4% | gdFormat engine/src/compat/format.ts:302 |
| 14 | 32.8 | 1.2% | cloneValue engine/src/core/diff.ts:96 |
| 15 | 29.4 | 1.1% | keys <- terrorTroopsSource engine/src/codex/space_marines/abilities-c.ts:847 |
| 16 | 29.3 | 1.1% | toInt engine/src/compat/strings.ts:131 |
| 17 | 27.6 | 1.0% | erSet engine/src/rules/engagement.ts:88 |
| 18 | 27.4 | 1.0% | modelInObjectiveRange engine/src/missions/objectiveRange.ts:67 |
| 19 | 25.9 | 1.0% | pt engine/src/phases/setup/placement.ts:90 |
| 20 | 25.5 | 0.9% | pipMayHit ai/src/move/compute.ts:889 |
| 21 | 25.4 | 0.9% | erModelOf engine/src/rules/engagement.ts:110 |
| 22 | 25.1 | 0.9% | getModelPosition ai/src/eval/damage.ts:64 |
| 23 | 23.6 | 0.9% | keys <- cloneValue engine/src/core/diff.ts:96 |
| 24 | 23.1 | 0.9% | hasAbility engine/src/codex/common.ts:129 |
| 25 | 23.1 | 0.9% | isValidInt engine/src/compat/strings.ts:163 |
| 26 | 21.4 | 0.8% | attachedGroupIds engine/src/codex/common.ts:195 |
| 27 | 20.6 | 0.8% | (anon) engine/src/phases/setup/placement.ts:93 |
| 28 | 19.8 | 0.7% | attachedUnitTargetId engine/src/rules/attached.ts:34 |
| 29 | 19.5 | 0.7% | chargeTerrainPenalty engine/src/geometry/terrain.ts:727 |
| 30 | 19.0 | 0.7% | movementTerrainPenalty engine/src/geometry/terrain.ts:664 |


### ironhands-vs-wolves
sampled allocations 8794.2 MB (module loading excluded)

| # | MB | % | allocating function |
|---|---|---|---|
| 1 | 862.3 | 9.8% | modelDistancePxState engine/src/rules/state-geometry.ts:23 |
| 2 | 578.9 | 6.6% | closestEdgePointPx engine/src/geometry/bases.ts:150 |
| 3 | 361.0 | 4.1% | structuredClone node:internal/worker/js_transferable:112 |
| 4 | 306.9 | 3.5% | gdFormat engine/src/compat/format.ts:302 |
| 5 | 298.1 | 3.4% | intOr engine/src/weapons/catalog.ts:75 |
| 6 | 212.5 | 2.4% | erModels engine/src/rules/engagement.ts:76 |
| 7 | 178.5 | 2.0% | erModelOf engine/src/rules/engagement.ts:110 |
| 8 | 171.3 | 1.9% | attachedUnitComponentIds engine/src/data/loadout/stamping.ts:661 |
| 9 | 143.9 | 1.6% | erSet engine/src/rules/engagement.ts:88 |
| 10 | 141.7 | 1.6% | keys <- attachedUnitTargetId engine/src/rules/attached.ts:34 |
| 11 | 134.3 | 1.5% | pxModelFromState engine/src/rules/state-geometry.ts:16 |
| 12 | 127.3 | 1.4% | getUnitCentroid ai/src/eval/damage.ts:76 |
| 13 | 121.3 | 1.4% | toInt engine/src/compat/strings.ts:131 |
| 14 | 116.1 | 1.3% | cloneValue engine/src/core/diff.ts:96 |
| 15 | 113.0 | 1.3% | keys <- terrorTroopsSource engine/src/codex/space_marines/abilities-c.ts:847 |
| 16 | 104.1 | 1.2% | keys <- has engine/src/codex/space_marines/abilities-b-core.ts:217 |
| 17 | 100.5 | 1.1% | keys <- isM4bUnit engine/src/codex/space_marines/abilities-b-core.ts:207 |
| 18 | 97.1 | 1.1% | keys <- eqNorm engine/src/core/json-text-equal.ts:24 |
| 19 | 86.1 | 1.0% | keys <- cloneValue engine/src/core/diff.ts:96 |
| 20 | 82.0 | 0.9% | isValidInt engine/src/compat/strings.ts:163 |
| 21 | 81.2 | 0.9% | tryFormationMove ai/src/move/collision.ts:365 |
| 22 | 80.6 | 0.9% | getModelPosition ai/src/eval/damage.ts:64 |
| 23 | 72.9 | 0.8% | unitOcInRange engine/src/missions/oc.ts:129 |
| 24 | 69.9 | 0.8% | profileFromWeapon engine/src/weapons/catalog.ts:85 |
| 25 | 66.9 | 0.8% | obPos ai/src/move/collision.ts:88 |
| 26 | 63.6 | 0.7% | terrainPiecesFromPx engine/src/missions/util.ts:129 |
| 27 | 57.4 | 0.7% | destReallyOverlaps ai/src/move/collision.ts:690 |
| 28 | 54.0 | 0.6% | vec engine/src/compat/f32.ts:35 |
| 29 | 53.3 | 0.6% | isM4bUnit engine/src/codex/space_marines/abilities-b-core.ts:207 |
| 30 | 48.6 | 0.6% | pipMayHit ai/src/move/compute.ts:889 |

