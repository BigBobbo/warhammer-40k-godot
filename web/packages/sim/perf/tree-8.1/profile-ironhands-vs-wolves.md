total sampled 14.92 s (excluding 0.67 s of module loading / TS stripping)

| # | self % | incl % | function | where | owner |
|---|---|---|---|---|---|
| 1 | 5.4 | 5.4 | (garbage collector) |  | V8 GC |
| 2 | 2.2 | 2.2 | segmentIntersectsSegmentPx | engine/src/geometry/godot2d.ts:14 | engine rules/geometry (shared; C1) |
| 3 | 2.1 | 2.1 | get | ai/src/gd.ts:12 | AI other (AI1-4) |
| 4 | 1.9 | 2.2 | copy | engine/src/core/structured-clone.ts:50 | engine core (C1) |
| 5 | 1.8 | 1.8 | segmentTruthyHitsPolygonEdgePx | engine/src/geometry/godot2d.ts:45 | engine rules/geometry (shared; C1) |
| 6 | 1.8 | 1.8 | get | engine/src/effects/variant.ts:9 | engine data/weapons/damage (shared; C1) |
| 7 | 1.6 | 1.7 | structuredClone | node:internal/worker/js_transferable:112 | Node |
| 8 | 1.5 | 1.7 | closestEdgePointPx | engine/src/geometry/bases.ts:150 | engine rules/geometry (shared; C1) |
| 9 | 1.5 | 1.5 | pointInPrepared | engine/src/geometry/godot2d.ts:197 | engine rules/geometry (shared; C1) |
| 10 | 1.2 | 1.4 | memoKey | engine/src/rules/visibility.ts:419 | engine rules/geometry (shared; C1) |
| 11 | 1.2 | 2.1 | tryFormationMove | ai/src/move/collision.ts:365 | AI other (AI1-4) |
| 12 | 1.1 | 1.2 | erModelOf | engine/src/rules/engagement.ts:135 | engine rules/geometry (shared; C1) |
| 13 | 1.1 | 1.1 | has | engine/src/data/loadout/gd.ts:9 | engine data/weapons/damage (shared; C1) |
| 14 | 1.1 | 2.0 | boardWeaponFor | engine/src/weapons/catalog.ts:236 | engine data/weapons/damage (shared; C1) |
| 15 | 1.0 | 3.5 | erSet | engine/src/rules/engagement.ts:113 | engine rules/geometry (shared; C1) |
| 16 | 1.0 | 4.9 | getWeaponProfile | engine/src/weapons/catalog.ts:213 | engine data/weapons/damage (shared; C1) |
| 17 | 0.9 | 0.9 | cloneValue | engine/src/core/diff.ts:96 | engine core (C1) |
| 18 | 0.8 | 1.2 | profileSig | engine/src/weapons/catalog.ts:96 | engine data/weapons/damage (shared; C1) |
| 19 | 0.8 | 0.9 | attachedUnitTargetId | engine/src/rules/attached.ts:43 | engine rules/geometry (shared; C1) |
| 20 | 0.6 | 0.6 | get | engine/src/missions/util.ts:19 | Y1 missions/scoring |
| 21 | 0.6 | 0.9 | circlesDistancePx | engine/src/rules/state-geometry.ts:82 | engine rules/geometry (shared; C1) |
| 22 | 0.6 | 5.9 | checkLineOfSight | engine/src/rules/visibility.ts:453 | engine rules/geometry (shared; C1) |
| 23 | 0.6 | 2.4 | erModels | engine/src/rules/engagement.ts:77 | engine rules/geometry (shared; C1) |
| 24 | 0.6 | 7.7 | gated | engine/src/codex/common.ts:511 | codex common (Z*) |
| 25 | 0.6 | 0.6 | registryKey | engine/src/stratagems/registry.ts:228 | engine data/weapons/damage (shared; C1) |

| owner | self % |
|---|---|
| engine rules/geometry (shared; C1) | 27.7 |
| AI other (AI1-4) | 15.7 |
| engine data/weapons/damage (shared; C1) | 12.8 |
| engine core (C1) | 7.9 |
| V8 GC | 5.4 |
| Z5 space marines | 3.9 |
| Y1 missions/scoring | 3.4 |
| Y3 movement | 3.4 |
| engine other | 3.0 |
| codex common (Z*) | 3.0 |
| Y4 shooting | 2.7 |
| Y6 fight | 1.9 |
| Node | 1.6 |
| AI4 driver | 1.2 |
| Y5 charge | 1.1 |
| Z3b space wolves | 0.8 |
| AI1 shooting | 0.8 |
| AI3 movement | 0.7 |
| AI2 charge/fight | 0.6 |
| Z4 custodes | 0.5 |
| setup (Y0/C1) | 0.4 |
| Z1 orks | 0.4 |
| SIM | 0.3 |
| V8 | 0.3 |
| Y2 command | 0.2 |
| V8 builtin | 0.2 |
| other | 0.0 |

Top inclusive (non-root, excluding the driver/sim loop frames above 60%):
| incl % | function | where | owner |
|---|---|---|---|
| 46.8 | submit | ai/src/driver/loop.ts:229 | AI4 driver |
| 46.3 | dispatch | sim/src/run.ts:261 | SIM |
| 46.2 | send | sim/src/run.ts:181 | SIM |
| 46.1 | dispatch | engine/src/core/pipeline.ts:75 | engine core (C1) |
| 45.9 | dispatchRun | engine/src/core/pipeline.ts:84 | engine core (C1) |
| 35.6 | process | engine/src/engine/windows/handler.ts:78 | engine core (C1) |
| 26.0 | #noWrites | ai/src/driver/loop.ts:159 | AI4 driver |
| 25.9 | (anonymous) | ai/src/driver/loop.ts:443 | AI4 driver |
| 25.7 | decide | ai/src/decide.ts:185 | AI other (AI1-4) |
| 15.5 | process | engine/src/phases/movement/index.ts:407 | Y3 movement |
| 14.8 | decide | ai/src/phases/movement-plugin.ts:66 | AI3 movement |
| 14.8 | decideMovement | ai/src/phases/movement.ts:105 | AI3 movement |
| 14.5 | available | ai/src/driver/loop.ts:185 | AI4 driver |
| 14.5 | availableActions | ai/src/driver/available.ts:62 | AI4 driver |
| 14.5 | (anonymous) | ai/src/driver/available.ts:57 | AI4 driver |
