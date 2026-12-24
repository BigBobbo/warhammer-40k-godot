total sampled 21.89 s (excluding 1.12 s of module loading / TS stripping)

| # | self % | incl % | function | where | owner |
|---|---|---|---|---|---|
| 1 | 4.8 | 4.8 | segmentTruthyHitsPolygonEdgePx | engine/src/geometry/godot2d.ts:45 | engine rules/geometry (shared; C1) |
| 2 | 4.1 | 4.1 | (garbage collector) |  | V8 GC |
| 3 | 2.5 | 2.5 | get | ai/src/gd.ts:12 | AI other (AI1-4) |
| 4 | 2.1 | 2.3 | copy | engine/src/core/structured-clone.ts:50 | engine core (C1) |
| 5 | 1.7 | 1.7 | get | engine/src/effects/variant.ts:9 | engine data/weapons/damage (shared; C1) |
| 6 | 1.3 | 1.5 | attachedUnitTargetId | engine/src/rules/attached.ts:43 | engine rules/geometry (shared; C1) |
| 7 | 1.1 | 2.2 | tryFormationMove | ai/src/move/collision.ts:365 | AI other (AI1-4) |
| 8 | 1.1 | 1.1 | pointInPrepared | engine/src/geometry/godot2d.ts:203 | engine rules/geometry (shared; C1) |
| 9 | 1.1 | 1.6 | circlesDistancePx | engine/src/rules/state-geometry.ts:109 | engine rules/geometry (shared; C1) |
| 10 | 1.0 | 1.1 | erModelOf | engine/src/rules/engagement.ts:135 | engine rules/geometry (shared; C1) |
| 11 | 1.0 | 1.0 | pieceLinesMayHit | engine/src/rules/visibility.ts:336 | engine rules/geometry (shared; C1) |
| 12 | 1.0 | 3.4 | erSet | engine/src/rules/engagement.ts:113 | engine rules/geometry (shared; C1) |
| 13 | 0.9 | 5.3 | lineClear11ePxShared | engine/src/geometry/los.ts:218 | engine rules/geometry (shared; C1) |
| 14 | 0.9 | 0.9 | structuredClone | node:internal/worker/js_transferable:112 | Node |
| 15 | 0.9 | 0.9 | segmentMissesPolygonPx | engine/src/geometry/godot2d.ts:310 | engine rules/geometry (shared; C1) |
| 16 | 0.8 | 0.8 | cloneValue | engine/src/core/diff.ts:96 | engine core (C1) |
| 17 | 0.8 | 0.8 | segmentIntersectsSegmentPx | engine/src/geometry/godot2d.ts:14 | engine rules/geometry (shared; C1) |
| 18 | 0.7 | 0.7 | has | engine/src/data/loadout/gd.ts:9 | engine data/weapons/damage (shared; C1) |
| 19 | 0.7 | 1.4 | boardWeaponFor | engine/src/weapons/catalog.ts:236 | engine data/weapons/damage (shared; C1) |
| 20 | 0.6 | 8.8 | enhancedHasLos | engine/src/rules/visibility.ts:248 | engine rules/geometry (shared; C1) |
| 21 | 0.6 | 1.7 | pairScanFor | engine/src/rules/visibility.ts:833 | engine rules/geometry (shared; C1) |
| 22 | 0.6 | 0.6 | reload | engine/src/phases/fight/runtime.ts:105 | Y6 fight |
| 23 | 0.6 | 0.6 | get | engine/src/missions/util.ts:21 | Y1 missions/scoring |
| 24 | 0.6 | 0.6 | positionCollidesWithDeployed | ai/src/util.ts:244 | AI other (AI1-4) |
| 25 | 0.6 | 2.4 | erModels | engine/src/rules/engagement.ts:77 | engine rules/geometry (shared; C1) |

| owner | self % |
|---|---|
| engine rules/geometry (shared; C1) | 30.8 |
| AI other (AI1-4) | 17.9 |
| engine data/weapons/damage (shared; C1) | 10.1 |
| engine core (C1) | 8.1 |
| V8 GC | 4.1 |
| Z5 space marines | 3.9 |
| Y3 movement | 3.8 |
| engine other | 3.1 |
| codex common (Z*) | 3.0 |
| Y1 missions/scoring | 3.0 |
| Y4 shooting | 2.5 |
| Y6 fight | 2.2 |
| Y5 charge | 1.1 |
| Node | 0.9 |
| AI1 shooting | 0.8 |
| AI4 driver | 0.8 |
| Z3b space wolves | 0.7 |
| AI3 movement | 0.7 |
| AI2 charge/fight | 0.6 |
| setup (Y0/C1) | 0.5 |
| Z1 orks | 0.4 |
| Z4 custodes | 0.4 |
| SIM | 0.3 |
| V8 | 0.2 |
| Y2 command | 0.2 |
| V8 builtin | 0.1 |
| other | 0.0 |
| SIM (whatif) | 0.0 |

Top inclusive (non-root, excluding the driver/sim loop frames above 60%):
| incl % | function | where | owner |
|---|---|---|---|
| 47.9 | submit | ai/src/driver/loop.ts:230 | AI4 driver |
| 47.6 | dispatch | sim/src/run.ts:261 | SIM |
| 47.6 | send | sim/src/run.ts:181 | SIM |
| 47.6 | dispatch | engine/src/core/pipeline.ts:75 | engine core (C1) |
| 47.4 | dispatchRun | engine/src/core/pipeline.ts:84 | engine core (C1) |
| 37.4 | process | engine/src/engine/windows/handler.ts:81 | engine core (C1) |
| 27.6 | #noWrites | ai/src/driver/loop.ts:160 | AI4 driver |
| 27.6 | (anonymous) | ai/src/driver/loop.ts:463 | AI4 driver |
| 27.5 | decide | ai/src/decide.ts:187 | AI other (AI1-4) |
| 17.5 | process | engine/src/phases/movement/index.ts:432 | Y3 movement |
| 16.7 | decideMovement | ai/src/phases/movement.ts:105 | AI3 movement |
| 16.7 | decide | ai/src/phases/movement-plugin.ts:66 | AI3 movement |
| 16.1 | process | engine/src/phases/movement/index.ts:310 | Y3 movement |
| 15.7 | selectMovementAction | ai/src/phases/movement.ts:155 | AI3 movement |
| 15.3 | computeMovementTowardTarget | ai/src/move/compute.ts:287 | AI other (AI1-4) |
