total sampled 16.97 s (excluding 0.86 s of module loading / TS stripping)

| # | self % | incl % | function | where | owner |
|---|---|---|---|---|---|
| 1 | 6.0 | 6.0 | (garbage collector) |  | V8 GC |
| 2 | 2.4 | 2.6 | copy | engine/src/core/structured-clone.ts:50 | engine core (C1) |
| 3 | 2.1 | 2.1 | segmentIntersectsSegmentPx | engine/src/geometry/godot2d.ts:14 | engine rules/geometry (shared; C1) |
| 4 | 2.1 | 2.1 | get | ai/src/gd.ts:12 | AI other (AI1-4) |
| 5 | 1.8 | 1.8 | segmentTruthyHitsPolygonEdgePx | engine/src/geometry/godot2d.ts:45 | engine rules/geometry (shared; C1) |
| 6 | 1.6 | 1.6 | get | engine/src/effects/variant.ts:9 | engine data/weapons/damage (shared; C1) |
| 7 | 1.4 | 1.5 | pointInPrepared | engine/src/geometry/godot2d.ts:197 | engine rules/geometry (shared; C1) |
| 8 | 1.3 | 1.5 | closestEdgePointPx | engine/src/geometry/bases.ts:150 | engine rules/geometry (shared; C1) |
| 9 | 1.2 | 1.3 | erModelOf | engine/src/rules/engagement.ts:135 | engine rules/geometry (shared; C1) |
| 10 | 1.1 | 1.2 | memoKey | engine/src/rules/visibility.ts:419 | engine rules/geometry (shared; C1) |
| 11 | 1.1 | 2.1 | boardWeaponFor | engine/src/weapons/catalog.ts:236 | engine data/weapons/damage (shared; C1) |
| 12 | 1.0 | 1.0 | has | engine/src/data/loadout/gd.ts:9 | engine data/weapons/damage (shared; C1) |
| 13 | 1.0 | 3.4 | erSet | engine/src/rules/engagement.ts:113 | engine rules/geometry (shared; C1) |
| 14 | 1.0 | 1.8 | tryFormationMove | ai/src/move/collision.ts:365 | AI other (AI1-4) |
| 15 | 1.0 | 1.0 | cloneValue | engine/src/core/diff.ts:96 | engine core (C1) |
| 16 | 0.9 | 1.0 | structuredClone | node:internal/worker/js_transferable:112 | Node |
| 17 | 0.8 | 0.9 | attachedUnitTargetId | engine/src/rules/attached.ts:43 | engine rules/geometry (shared; C1) |
| 18 | 0.8 | 1.1 | profileSig | engine/src/weapons/catalog.ts:96 | engine data/weapons/damage (shared; C1) |
| 19 | 0.7 | 4.5 | getWeaponProfile | engine/src/weapons/catalog.ts:213 | engine data/weapons/damage (shared; C1) |
| 20 | 0.6 | 0.9 | circlesDistancePx | engine/src/rules/state-geometry.ts:82 | engine rules/geometry (shared; C1) |
| 21 | 0.6 | 1.4 | pairScanFor | engine/src/rules/visibility.ts:584 | engine rules/geometry (shared; C1) |
| 22 | 0.6 | 0.6 | get | engine/src/missions/util.ts:19 | Y1 missions/scoring |
| 23 | 0.5 | 0.5 | registryKey | engine/src/stratagems/registry.ts:228 | engine data/weapons/damage (shared; C1) |
| 24 | 0.5 | 3.3 | pointInPiecePx | engine/src/geometry/terrain.ts:48 | engine rules/geometry (shared; C1) |
| 25 | 0.5 | 0.8 | getUnitCentroid | ai/src/eval/damage.ts:76 | AI other (AI1-4) |

| owner | self % |
|---|---|
| engine rules/geometry (shared; C1) | 27.3 |
| AI other (AI1-4) | 15.5 |
| engine data/weapons/damage (shared; C1) | 12.6 |
| engine core (C1) | 8.4 |
| V8 GC | 6.0 |
| Z5 space marines | 4.4 |
| Y3 movement | 3.4 |
| engine other | 3.1 |
| Y1 missions/scoring | 3.1 |
| codex common (Z*) | 2.9 |
| Y4 shooting | 2.8 |
| Y6 fight | 1.8 |
| AI4 driver | 1.6 |
| Y5 charge | 1.0 |
| Node | 1.0 |
| AI1 shooting | 0.9 |
| Z3b space wolves | 0.8 |
| AI3 movement | 0.7 |
| AI2 charge/fight | 0.6 |
| Z1 orks | 0.5 |
| setup (Y0/C1) | 0.5 |
| Z4 custodes | 0.4 |
| SIM | 0.4 |
| Y2 command | 0.2 |
| V8 | 0.2 |
| V8 builtin | 0.1 |

Top inclusive (non-root, excluding the driver/sim loop frames above 60%):
| incl % | function | where | owner |
|---|---|---|---|
| 46.8 | submit | ai/src/driver/loop.ts:230 | AI4 driver |
| 46.5 | dispatch | sim/src/run.ts:261 | SIM |
| 46.4 | send | sim/src/run.ts:181 | SIM |
| 46.3 | dispatch | engine/src/core/pipeline.ts:75 | engine core (C1) |
| 46.1 | dispatchRun | engine/src/core/pipeline.ts:84 | engine core (C1) |
| 36.1 | process | engine/src/engine/windows/handler.ts:78 | engine core (C1) |
| 25.5 | #noWrites | ai/src/driver/loop.ts:160 | AI4 driver |
| 25.4 | (anonymous) | ai/src/driver/loop.ts:460 | AI4 driver |
| 25.3 | decide | ai/src/decide.ts:187 | AI other (AI1-4) |
| 15.5 | process | engine/src/phases/movement/index.ts:432 | Y3 movement |
| 14.8 | decide | ai/src/phases/movement-plugin.ts:66 | AI3 movement |
| 14.8 | decideMovement | ai/src/phases/movement.ts:105 | AI3 movement |
| 14.4 | available | ai/src/driver/loop.ts:186 | AI4 driver |
| 14.4 | availableActions | ai/src/driver/available.ts:62 | AI4 driver |
| 14.3 | (anonymous) | ai/src/driver/available.ts:57 | AI4 driver |
