total sampled 13.98 s (excluding 0.73 s of module loading / TS stripping)

| # | self % | incl % | function | where | owner |
|---|---|---|---|---|---|
| 1 | 5.5 | 5.5 | (garbage collector) |  | V8 GC |
| 2 | 2.4 | 2.6 | copy | engine/src/core/structured-clone.ts:50 | engine core (C1) |
| 3 | 2.3 | 2.3 | get | ai/src/gd.ts:12 | AI other (AI1-4) |
| 4 | 1.8 | 1.8 | segmentTruthyHitsPolygonEdgePx | engine/src/geometry/godot2d.ts:45 | engine rules/geometry (shared; C1) |
| 5 | 1.7 | 1.7 | get | engine/src/effects/variant.ts:9 | engine data/weapons/damage (shared; C1) |
| 6 | 1.6 | 1.6 | segmentIntersectsSegmentPx | engine/src/geometry/godot2d.ts:14 | engine rules/geometry (shared; C1) |
| 7 | 1.5 | 1.5 | pointInPrepared | engine/src/geometry/godot2d.ts:198 | engine rules/geometry (shared; C1) |
| 8 | 1.1 | 1.8 | circlesDistancePx | engine/src/rules/state-geometry.ts:109 | engine rules/geometry (shared; C1) |
| 9 | 1.1 | 2.0 | tryFormationMove | ai/src/move/collision.ts:365 | AI other (AI1-4) |
| 10 | 1.0 | 3.3 | erSet | engine/src/rules/engagement.ts:113 | engine rules/geometry (shared; C1) |
| 11 | 1.0 | 1.1 | erModelOf | engine/src/rules/engagement.ts:135 | engine rules/geometry (shared; C1) |
| 12 | 1.0 | 1.1 | attachedUnitTargetId | engine/src/rules/attached.ts:43 | engine rules/geometry (shared; C1) |
| 13 | 1.0 | 1.6 | boardWeaponFor | engine/src/weapons/catalog.ts:236 | engine data/weapons/damage (shared; C1) |
| 14 | 1.0 | 4.6 | getWeaponProfile | engine/src/weapons/catalog.ts:213 | engine data/weapons/damage (shared; C1) |
| 15 | 0.9 | 1.2 | profileSig | engine/src/weapons/catalog.ts:96 | engine data/weapons/damage (shared; C1) |
| 16 | 0.9 | 0.9 | cloneValue | engine/src/core/diff.ts:96 | engine core (C1) |
| 17 | 0.8 | 0.8 | has | engine/src/data/loadout/gd.ts:9 | engine data/weapons/damage (shared; C1) |
| 18 | 0.8 | 0.8 | structuredClone | node:internal/worker/js_transferable:112 | Node |
| 19 | 0.7 | 3.2 | pointInPiecePx | engine/src/geometry/terrain.ts:48 | engine rules/geometry (shared; C1) |
| 20 | 0.7 | 1.5 | gdFormat | engine/src/compat/format.ts:302 | engine other |
| 21 | 0.7 | 0.7 | registryKey | engine/src/stratagems/registry.ts:228 | engine data/weapons/damage (shared; C1) |
| 22 | 0.6 | 1.8 | pairScanFor | engine/src/rules/visibility.ts:638 | engine rules/geometry (shared; C1) |
| 23 | 0.6 | 0.6 | circleEdge | engine/src/rules/state-geometry.ts:78 | engine rules/geometry (shared; C1) |
| 24 | 0.6 | 0.7 | closestEdgePointPx | engine/src/geometry/bases.ts:150 | engine rules/geometry (shared; C1) |
| 25 | 0.5 | 4.1 | enhancedHasLos | engine/src/rules/visibility.ts:198 | engine rules/geometry (shared; C1) |

| owner | self % |
|---|---|
| engine rules/geometry (shared; C1) | 25.5 |
| AI other (AI1-4) | 17.0 |
| engine data/weapons/damage (shared; C1) | 12.2 |
| engine core (C1) | 8.4 |
| V8 GC | 5.5 |
| Z5 space marines | 4.5 |
| Y3 movement | 3.8 |
| engine other | 3.5 |
| codex common (Z*) | 3.1 |
| Y4 shooting | 3.0 |
| Y1 missions/scoring | 2.8 |
| Y6 fight | 1.8 |
| AI4 driver | 1.4 |
| Y5 charge | 1.1 |
| Z3b space wolves | 0.9 |
| AI3 movement | 0.8 |
| AI1 shooting | 0.8 |
| Node | 0.8 |
| Z1 orks | 0.5 |
| AI2 charge/fight | 0.5 |
| setup (Y0/C1) | 0.5 |
| Z4 custodes | 0.5 |
| SIM | 0.4 |
| V8 | 0.2 |
| Y2 command | 0.1 |
| V8 builtin | 0.1 |
| other | 0.0 |
| SIM (whatif) | 0.0 |

Top inclusive (non-root, excluding the driver/sim loop frames above 60%):
| incl % | function | where | owner |
|---|---|---|---|
| 47.7 | submit | ai/src/driver/loop.ts:230 | AI4 driver |
| 47.3 | dispatch | sim/src/run.ts:261 | SIM |
| 47.2 | send | sim/src/run.ts:181 | SIM |
| 47.1 | dispatch | engine/src/core/pipeline.ts:75 | engine core (C1) |
| 47.0 | dispatchRun | engine/src/core/pipeline.ts:84 | engine core (C1) |
| 36.3 | process | engine/src/engine/windows/handler.ts:78 | engine core (C1) |
| 26.6 | #noWrites | ai/src/driver/loop.ts:160 | AI4 driver |
| 26.5 | (anonymous) | ai/src/driver/loop.ts:463 | AI4 driver |
| 26.4 | decide | ai/src/decide.ts:187 | AI other (AI1-4) |
| 16.0 | decideMovement | ai/src/phases/movement.ts:105 | AI3 movement |
| 16.0 | decide | ai/src/phases/movement-plugin.ts:66 | AI3 movement |
| 15.9 | process | engine/src/phases/movement/index.ts:432 | Y3 movement |
| 14.9 | selectMovementAction | ai/src/phases/movement.ts:155 | AI3 movement |
| 14.5 | process | engine/src/phases/movement/index.ts:310 | Y3 movement |
| 13.8 | computeMovementTowardTarget | ai/src/move/compute.ts:287 | AI other (AI1-4) |
