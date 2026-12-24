total sampled 18.54 s (excluding 0.94 s of module loading / TS stripping)

| # | self % | incl % | function | where | owner |
|---|---|---|---|---|---|
| 1 | 4.9 | 4.9 | segmentTruthyHitsPolygonEdgePx | engine/src/geometry/godot2d.ts:45 | engine rules/geometry (shared; C1) |
| 2 | 4.8 | 4.8 | (garbage collector) |  | V8 GC |
| 3 | 2.4 | 2.4 | get | ai/src/gd.ts:12 | AI other (AI1-4) |
| 4 | 2.4 | 2.6 | copy | engine/src/core/structured-clone.ts:50 | engine core (C1) |
| 5 | 1.6 | 2.2 | circlesDistancePx | engine/src/rules/state-geometry.ts:109 | engine rules/geometry (shared; C1) |
| 6 | 1.2 | 1.2 | get | engine/src/effects/variant.ts:9 | engine data/weapons/damage (shared; C1) |
| 7 | 1.1 | 3.3 | erSet | engine/src/rules/engagement.ts:113 | engine rules/geometry (shared; C1) |
| 8 | 1.1 | 1.2 | attachedUnitTargetId | engine/src/rules/attached.ts:43 | engine rules/geometry (shared; C1) |
| 9 | 1.1 | 1.1 | pointInPrepared | engine/src/geometry/godot2d.ts:203 | engine rules/geometry (shared; C1) |
| 10 | 1.0 | 1.0 | segmentMissesPolygonPx | engine/src/geometry/godot2d.ts:310 | engine rules/geometry (shared; C1) |
| 11 | 0.9 | 1.0 | erModelOf | engine/src/rules/engagement.ts:135 | engine rules/geometry (shared; C1) |
| 12 | 0.9 | 0.9 | cloneValue | engine/src/core/diff.ts:96 | engine core (C1) |
| 13 | 0.9 | 0.9 | pieceLinesMayHit | engine/src/rules/visibility.ts:336 | engine rules/geometry (shared; C1) |
| 14 | 0.8 | 1.5 | boardWeaponFor | engine/src/weapons/catalog.ts:236 | engine data/weapons/damage (shared; C1) |
| 15 | 0.8 | 0.8 | structuredClone | node:internal/worker/js_transferable:112 | Node |
| 16 | 0.8 | 0.8 | segmentIntersectsSegmentPx | engine/src/geometry/godot2d.ts:14 | engine rules/geometry (shared; C1) |
| 17 | 0.8 | 0.8 | registryKey | engine/src/stratagems/registry.ts:228 | engine data/weapons/damage (shared; C1) |
| 18 | 0.8 | 0.8 | has | engine/src/data/loadout/gd.ts:9 | engine data/weapons/damage (shared; C1) |
| 19 | 0.6 | 5.0 | lineClear11ePxShared | engine/src/geometry/los.ts:218 | engine rules/geometry (shared; C1) |
| 20 | 0.6 | 0.6 | circleEdge | engine/src/rules/state-geometry.ts:78 | engine rules/geometry (shared; C1) |
| 21 | 0.6 | 0.7 | modelKeyPart | engine/src/rules/visibility.ts:620 | engine rules/geometry (shared; C1) |
| 22 | 0.6 | 2.2 | erModels | engine/src/rules/engagement.ts:77 | engine rules/geometry (shared; C1) |
| 23 | 0.6 | 0.7 | closestEdgePointPx | engine/src/geometry/bases.ts:150 | engine rules/geometry (shared; C1) |
| 24 | 0.6 | 1.6 | tryFormationMove | ai/src/move/collision.ts:395 | AI other (AI1-4) |
| 25 | 0.6 | 0.6 | positionCollidesWithDeployed | ai/src/util.ts:244 | AI other (AI1-4) |

| owner | self % |
|---|---|
| engine rules/geometry (shared; C1) | 30.8 |
| AI other (AI1-4) | 16.7 |
| engine data/weapons/damage (shared; C1) | 10.1 |
| engine core (C1) | 8.6 |
| V8 GC | 4.8 |
| Z5 space marines | 4.3 |
| Y3 movement | 3.6 |
| Y1 missions/scoring | 2.9 |
| codex common (Z*) | 2.9 |
| engine other | 2.8 |
| Y4 shooting | 2.8 |
| Y6 fight | 2.1 |
| Y5 charge | 1.1 |
| AI1 shooting | 1.0 |
| AI4 driver | 1.0 |
| Z3b space wolves | 0.8 |
| Node | 0.8 |
| AI3 movement | 0.8 |
| AI2 charge/fight | 0.6 |
| Z4 custodes | 0.4 |
| setup (Y0/C1) | 0.3 |
| Z1 orks | 0.3 |
| SIM | 0.3 |
| V8 | 0.1 |
| Y2 command | 0.1 |
| V8 builtin | 0.1 |
| SIM (whatif) | 0.0 |

Top inclusive (non-root, excluding the driver/sim loop frames above 60%):
| incl % | function | where | owner |
|---|---|---|---|
| 48.4 | withGameLogSink | engine/src/core/game-log.ts:20 | engine core (C1) |
| 48.4 | submit | ai/src/driver/loop.ts:237 | AI4 driver |
| 48.0 | dispatch | sim/src/run.ts:261 | SIM |
| 47.9 | send | sim/src/run.ts:181 | SIM |
| 47.8 | dispatch | engine/src/core/pipeline.ts:76 | engine core (C1) |
| 47.8 | dispatchRun | engine/src/core/pipeline.ts:85 | engine core (C1) |
| 47.7 | (anonymous) | engine/src/core/pipeline.ts:88 | engine core (C1) |
| 37.6 | process | engine/src/engine/windows/handler.ts:81 | engine core (C1) |
| 27.1 | #noWrites | ai/src/driver/loop.ts:160 | AI4 driver |
| 27.0 | (anonymous) | ai/src/driver/loop.ts:481 | AI4 driver |
| 27.0 | decide | ai/src/decide.ts:187 | AI other (AI1-4) |
| 17.6 | process | engine/src/phases/movement/index.ts:432 | Y3 movement |
| 16.3 | decide | ai/src/phases/movement-plugin.ts:66 | AI3 movement |
| 16.3 | decideMovement | ai/src/phases/movement.ts:105 | AI3 movement |
| 16.1 | process | engine/src/phases/movement/index.ts:310 | Y3 movement |
