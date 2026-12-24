total sampled 12.47 s (excluding 0.65 s of module loading / TS stripping)

| # | self % | incl % | function | where | owner |
|---|---|---|---|---|---|
| 1 | 4.8 | 4.8 | (garbage collector) |  | V8 GC |
| 2 | 2.3 | 2.3 | segmentTruthyHitsPolygonEdgePx | engine/src/geometry/godot2d.ts:45 | engine rules/geometry (shared; C1) |
| 3 | 2.1 | 2.1 | get | ai/src/gd.ts:12 | AI other (AI1-4) |
| 4 | 1.7 | 1.7 | pointInPrepared | engine/src/geometry/godot2d.ts:198 | engine rules/geometry (shared; C1) |
| 5 | 1.6 | 1.6 | get | engine/src/effects/variant.ts:9 | engine data/weapons/damage (shared; C1) |
| 6 | 1.6 | 1.8 | copy | engine/src/core/structured-clone.ts:50 | engine core (C1) |
| 7 | 1.4 | 1.4 | segmentIntersectsSegmentPx | engine/src/geometry/godot2d.ts:14 | engine rules/geometry (shared; C1) |
| 8 | 1.1 | 1.2 | erModelOf | engine/src/rules/engagement.ts:135 | engine rules/geometry (shared; C1) |
| 9 | 1.1 | 3.4 | erSet | engine/src/rules/engagement.ts:113 | engine rules/geometry (shared; C1) |
| 10 | 1.1 | 1.1 | cloneValue | engine/src/core/diff.ts:96 | engine core (C1) |
| 11 | 1.1 | 1.5 | circlesDistancePx | engine/src/rules/state-geometry.ts:109 | engine rules/geometry (shared; C1) |
| 12 | 0.9 | 1.1 | attachedUnitTargetId | engine/src/rules/attached.ts:43 | engine rules/geometry (shared; C1) |
| 13 | 0.9 | 1.9 | tryFormationMove | ai/src/move/collision.ts:365 | AI other (AI1-4) |
| 14 | 0.9 | 0.9 | structuredClone | node:internal/worker/js_transferable:112 | Node |
| 15 | 0.8 | 1.5 | boardWeaponFor | engine/src/weapons/catalog.ts:236 | engine data/weapons/damage (shared; C1) |
| 16 | 0.8 | 0.8 | registryKey | engine/src/stratagems/registry.ts:228 | engine data/weapons/damage (shared; C1) |
| 17 | 0.8 | 3.6 | pointInPiecePx | engine/src/geometry/terrain.ts:48 | engine rules/geometry (shared; C1) |
| 18 | 0.7 | 0.7 | has | engine/src/data/loadout/gd.ts:9 | engine data/weapons/damage (shared; C1) |
| 19 | 0.7 | 0.7 | reload | engine/src/phases/fight/runtime.ts:105 | Y6 fight |
| 20 | 0.6 | 1.7 | pairScanFor | engine/src/rules/visibility.ts:638 | engine rules/geometry (shared; C1) |
| 21 | 0.6 | 0.6 | tree | engine/src/core/structured-clone.ts:110 | engine core (C1) |
| 22 | 0.5 | 0.7 | flushLocals | engine/src/phases/shooting/locals.ts:48 | Y4 shooting |
| 23 | 0.5 | 0.6 | closestEdgePointPx | engine/src/geometry/bases.ts:150 | engine rules/geometry (shared; C1) |
| 24 | 0.5 | 1.1 | destReallyOverlaps | ai/src/move/collision.ts:690 | AI other (AI1-4) |
| 25 | 0.5 | 7.4 | gated | engine/src/codex/common.ts:559 | codex common (Z*) |

| owner | self % |
|---|---|
| engine rules/geometry (shared; C1) | 26.0 |
| AI other (AI1-4) | 17.7 |
| engine data/weapons/damage (shared; C1) | 11.2 |
| engine core (C1) | 8.5 |
| V8 GC | 4.8 |
| Z5 space marines | 4.7 |
| Y3 movement | 3.8 |
| codex common (Z*) | 3.6 |
| Y1 missions/scoring | 3.1 |
| engine other | 2.9 |
| Y4 shooting | 2.8 |
| Y6 fight | 2.2 |
| AI4 driver | 1.2 |
| Y5 charge | 1.1 |
| Node | 0.9 |
| Z3b space wolves | 0.8 |
| AI1 shooting | 0.8 |
| AI2 charge/fight | 0.7 |
| AI3 movement | 0.6 |
| Z4 custodes | 0.5 |
| Z1 orks | 0.5 |
| SIM | 0.5 |
| setup (Y0/C1) | 0.4 |
| V8 | 0.3 |
| Y2 command | 0.2 |
| V8 builtin | 0.1 |

Top inclusive (non-root, excluding the driver/sim loop frames above 60%):
| incl % | function | where | owner |
|---|---|---|---|
| 48.3 | submit | ai/src/driver/loop.ts:230 | AI4 driver |
| 48.0 | dispatch | sim/src/run.ts:261 | SIM |
| 47.9 | send | sim/src/run.ts:181 | SIM |
| 47.8 | dispatch | engine/src/core/pipeline.ts:75 | engine core (C1) |
| 47.6 | dispatchRun | engine/src/core/pipeline.ts:84 | engine core (C1) |
| 37.3 | process | engine/src/engine/windows/handler.ts:78 | engine core (C1) |
| 27.1 | #noWrites | ai/src/driver/loop.ts:160 | AI4 driver |
| 27.1 | (anonymous) | ai/src/driver/loop.ts:463 | AI4 driver |
| 27.0 | decide | ai/src/decide.ts:187 | AI other (AI1-4) |
| 16.3 | decide | ai/src/phases/movement-plugin.ts:66 | AI3 movement |
| 16.3 | decideMovement | ai/src/phases/movement.ts:105 | AI3 movement |
| 16.1 | process | engine/src/phases/movement/index.ts:432 | Y3 movement |
| 14.9 | selectMovementAction | ai/src/phases/movement.ts:155 | AI3 movement |
| 14.7 | process | engine/src/phases/movement/index.ts:310 | Y3 movement |
| 14.0 | computeMovementTowardTarget | ai/src/move/compute.ts:287 | AI other (AI1-4) |
