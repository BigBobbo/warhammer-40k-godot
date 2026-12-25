total sampled 13.85 s (excluding 0.74 s of module loading / TS stripping)

| # | self % | incl % | function | where | owner |
|---|---|---|---|---|---|
| 1 | 5.5 | 5.5 | (garbage collector) |  | V8 GC |
| 2 | 2.2 | 2.4 | copy | engine/src/core/structured-clone.ts:50 | engine core (C1) |
| 3 | 2.1 | 2.1 | get | ai/src/gd.ts:12 | AI other (AI1-4) |
| 4 | 2.0 | 2.0 | segmentTruthyHitsPolygonEdgePx | engine/src/geometry/godot2d.ts:45 | engine rules/geometry (shared; C1) |
| 5 | 1.6 | 1.7 | pointInPrepared | engine/src/geometry/godot2d.ts:198 | engine rules/geometry (shared; C1) |
| 6 | 1.5 | 1.5 | segmentIntersectsSegmentPx | engine/src/geometry/godot2d.ts:14 | engine rules/geometry (shared; C1) |
| 7 | 1.3 | 1.3 | get | engine/src/effects/variant.ts:9 | engine data/weapons/damage (shared; C1) |
| 8 | 1.3 | 2.1 | tryFormationMove | ai/src/move/collision.ts:365 | AI other (AI1-4) |
| 9 | 1.0 | 1.5 | circlesDistancePx | engine/src/rules/state-geometry.ts:109 | engine rules/geometry (shared; C1) |
| 10 | 1.0 | 1.8 | boardWeaponFor | engine/src/weapons/catalog.ts:236 | engine data/weapons/damage (shared; C1) |
| 11 | 1.0 | 1.1 | erModelOf | engine/src/rules/engagement.ts:135 | engine rules/geometry (shared; C1) |
| 12 | 1.0 | 1.0 | cloneValue | engine/src/core/diff.ts:96 | engine core (C1) |
| 13 | 0.9 | 1.2 | profileSig | engine/src/weapons/catalog.ts:96 | engine data/weapons/damage (shared; C1) |
| 14 | 0.9 | 3.1 | erSet | engine/src/rules/engagement.ts:113 | engine rules/geometry (shared; C1) |
| 15 | 0.9 | 1.0 | structuredClone | node:internal/worker/js_transferable:112 | Node |
| 16 | 0.9 | 1.0 | attachedUnitTargetId | engine/src/rules/attached.ts:43 | engine rules/geometry (shared; C1) |
| 17 | 0.8 | 0.8 | has | engine/src/data/loadout/gd.ts:9 | engine data/weapons/damage (shared; C1) |
| 18 | 0.8 | 3.5 | pointInPiecePx | engine/src/geometry/terrain.ts:48 | engine rules/geometry (shared; C1) |
| 19 | 0.7 | 1.6 | pairScanFor | engine/src/rules/visibility.ts:638 | engine rules/geometry (shared; C1) |
| 20 | 0.7 | 4.4 | getWeaponProfile | engine/src/weapons/catalog.ts:213 | engine data/weapons/damage (shared; C1) |
| 21 | 0.7 | 1.3 | gdFormat | engine/src/compat/format.ts:302 | engine other |
| 22 | 0.6 | 0.6 | registryKey | engine/src/stratagems/registry.ts:228 | engine data/weapons/damage (shared; C1) |
| 23 | 0.6 | 0.6 | tree | engine/src/core/structured-clone.ts:110 | engine core (C1) |
| 24 | 0.6 | 1.0 | getUnitCentroid | ai/src/eval/damage.ts:76 | AI other (AI1-4) |
| 25 | 0.6 | 7.0 | gated | engine/src/codex/common.ts:511 | codex common (Z*) |

| owner | self % |
|---|---|
| engine rules/geometry (shared; C1) | 25.4 |
| AI other (AI1-4) | 17.2 |
| engine data/weapons/damage (shared; C1) | 12.2 |
| engine core (C1) | 8.7 |
| V8 GC | 5.5 |
| Z5 space marines | 4.4 |
| Y3 movement | 3.9 |
| codex common (Z*) | 3.2 |
| engine other | 3.1 |
| Y4 shooting | 2.9 |
| Y1 missions/scoring | 2.9 |
| Y6 fight | 2.0 |
| Y5 charge | 1.2 |
| AI4 driver | 1.2 |
| Node | 1.0 |
| AI1 shooting | 0.8 |
| Z3b space wolves | 0.8 |
| AI3 movement | 0.7 |
| AI2 charge/fight | 0.6 |
| setup (Y0/C1) | 0.6 |
| Z4 custodes | 0.6 |
| Z1 orks | 0.5 |
| SIM | 0.4 |
| Y2 command | 0.2 |
| V8 | 0.2 |
| V8 builtin | 0.1 |
| SIM (whatif) | 0.0 |

Top inclusive (non-root, excluding the driver/sim loop frames above 60%):
| incl % | function | where | owner |
|---|---|---|---|
| 48.0 | submit | ai/src/driver/loop.ts:230 | AI4 driver |
| 47.7 | dispatch | sim/src/run.ts:261 | SIM |
| 47.6 | send | sim/src/run.ts:181 | SIM |
| 47.5 | dispatch | engine/src/core/pipeline.ts:75 | engine core (C1) |
| 47.3 | dispatchRun | engine/src/core/pipeline.ts:84 | engine core (C1) |
| 36.9 | process | engine/src/engine/windows/handler.ts:78 | engine core (C1) |
| 26.6 | #noWrites | ai/src/driver/loop.ts:160 | AI4 driver |
| 26.5 | (anonymous) | ai/src/driver/loop.ts:463 | AI4 driver |
| 26.4 | decide | ai/src/decide.ts:187 | AI other (AI1-4) |
| 16.0 | process | engine/src/phases/movement/index.ts:432 | Y3 movement |
| 15.9 | decide | ai/src/phases/movement-plugin.ts:66 | AI3 movement |
| 15.9 | decideMovement | ai/src/phases/movement.ts:105 | AI3 movement |
| 14.9 | selectMovementAction | ai/src/phases/movement.ts:155 | AI3 movement |
| 14.9 | process | engine/src/phases/movement/index.ts:310 | Y3 movement |
| 14.1 | computeMovementTowardTarget | ai/src/move/compute.ts:287 | AI other (AI1-4) |
