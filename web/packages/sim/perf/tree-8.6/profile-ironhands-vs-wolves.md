total sampled 16.17 s (excluding 0.85 s of module loading / TS stripping)

| # | self % | incl % | function | where | owner |
|---|---|---|---|---|---|
| 1 | 4.8 | 4.8 | (garbage collector) |  | V8 GC |
| 2 | 3.3 | 3.3 | segmentTruthyHitsPolygonEdgePx | engine/src/geometry/godot2d.ts:45 | engine rules/geometry (shared; C1) |
| 3 | 2.4 | 2.4 | get | ai/src/gd.ts:12 | AI other (AI1-4) |
| 4 | 2.3 | 2.5 | copy | engine/src/core/structured-clone.ts:50 | engine core (C1) |
| 5 | 1.6 | 1.6 | get | engine/src/effects/variant.ts:9 | engine data/weapons/damage (shared; C1) |
| 6 | 1.4 | 1.4 | segmentIntersectsSegmentPx | engine/src/geometry/godot2d.ts:14 | engine rules/geometry (shared; C1) |
| 7 | 1.4 | 1.5 | attachedUnitTargetId | engine/src/rules/attached.ts:43 | engine rules/geometry (shared; C1) |
| 8 | 1.3 | 1.9 | circlesDistancePx | engine/src/rules/state-geometry.ts:109 | engine rules/geometry (shared; C1) |
| 9 | 1.2 | 2.2 | tryFormationMove | ai/src/move/collision.ts:365 | AI other (AI1-4) |
| 10 | 1.1 | 1.2 | erModelOf | engine/src/rules/engagement.ts:135 | engine rules/geometry (shared; C1) |
| 11 | 1.0 | 1.0 | structuredClone | node:internal/worker/js_transferable:112 | Node |
| 12 | 1.0 | 2.2 | isPointInPolygonPx | engine/src/geometry/godot2d.ts:81 | engine rules/geometry (shared; C1) |
| 13 | 1.0 | 3.7 | lineClear11ePxShared | engine/src/geometry/los.ts:218 | engine rules/geometry (shared; C1) |
| 14 | 0.9 | 0.9 | cloneValue | engine/src/core/diff.ts:96 | engine core (C1) |
| 15 | 0.9 | 3.2 | erSet | engine/src/rules/engagement.ts:113 | engine rules/geometry (shared; C1) |
| 16 | 0.8 | 6.3 | enhancedHasLos | engine/src/rules/visibility.ts:315 | engine rules/geometry (shared; C1) |
| 17 | 0.8 | 1.6 | boardWeaponFor | engine/src/weapons/catalog.ts:236 | engine data/weapons/damage (shared; C1) |
| 18 | 0.7 | 1.2 | getUnitCentroid | ai/src/eval/damage.ts:76 | AI other (AI1-4) |
| 19 | 0.7 | 0.7 | pointInPrepared | engine/src/geometry/godot2d.ts:203 | engine rules/geometry (shared; C1) |
| 20 | 0.7 | 0.7 | has | engine/src/data/loadout/gd.ts:9 | engine data/weapons/damage (shared; C1) |
| 21 | 0.7 | 0.7 | registryKey | engine/src/stratagems/registry.ts:228 | engine data/weapons/damage (shared; C1) |
| 22 | 0.6 | 0.6 | circleEdge | engine/src/rules/state-geometry.ts:78 | engine rules/geometry (shared; C1) |
| 23 | 0.6 | 0.6 | get | engine/src/missions/util.ts:21 | Y1 missions/scoring |
| 24 | 0.6 | 1.2 | gdFormat | engine/src/compat/format.ts:302 | engine other |
| 25 | 0.6 | 1.8 | pairScanFor | engine/src/rules/visibility.ts:883 | engine rules/geometry (shared; C1) |

| owner | self % |
|---|---|
| engine rules/geometry (shared; C1) | 29.0 |
| AI other (AI1-4) | 18.3 |
| engine data/weapons/damage (shared; C1) | 10.0 |
| engine core (C1) | 8.2 |
| V8 GC | 4.8 |
| Z5 space marines | 4.1 |
| Y3 movement | 3.5 |
| Y1 missions/scoring | 3.1 |
| engine other | 3.1 |
| codex common (Z*) | 3.0 |
| Y4 shooting | 2.5 |
| Y6 fight | 1.9 |
| Y5 charge | 1.2 |
| AI4 driver | 1.1 |
| Node | 1.1 |
| Z3b space wolves | 0.9 |
| AI1 shooting | 0.8 |
| AI3 movement | 0.7 |
| AI2 charge/fight | 0.7 |
| setup (Y0/C1) | 0.6 |
| Z4 custodes | 0.5 |
| Z1 orks | 0.4 |
| SIM | 0.4 |
| V8 | 0.2 |
| Y2 command | 0.1 |
| V8 builtin | 0.1 |
| SIM (whatif) | 0.0 |

Top inclusive (non-root, excluding the driver/sim loop frames above 60%):
| incl % | function | where | owner |
|---|---|---|---|
| 46.4 | submit | ai/src/driver/loop.ts:230 | AI4 driver |
| 46.1 | dispatch | sim/src/run.ts:261 | SIM |
| 46.1 | send | sim/src/run.ts:181 | SIM |
| 46.0 | dispatch | engine/src/core/pipeline.ts:75 | engine core (C1) |
| 45.8 | dispatchRun | engine/src/core/pipeline.ts:84 | engine core (C1) |
| 36.1 | process | engine/src/engine/windows/handler.ts:81 | engine core (C1) |
| 28.2 | #noWrites | ai/src/driver/loop.ts:160 | AI4 driver |
| 28.2 | (anonymous) | ai/src/driver/loop.ts:463 | AI4 driver |
| 28.1 | decide | ai/src/decide.ts:187 | AI other (AI1-4) |
| 17.3 | decide | ai/src/phases/movement-plugin.ts:66 | AI3 movement |
| 17.3 | decideMovement | ai/src/phases/movement.ts:105 | AI3 movement |
| 16.3 | selectMovementAction | ai/src/phases/movement.ts:155 | AI3 movement |
| 16.2 | process | engine/src/phases/movement/index.ts:432 | Y3 movement |
| 15.2 | computeMovementTowardTarget | ai/src/move/compute.ts:287 | AI other (AI1-4) |
| 15.2 | computeMovementTowardTargetImpl | ai/src/move/compute.ts:370 | AI other (AI1-4) |
