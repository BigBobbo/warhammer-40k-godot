total sampled 18.45 s (excluding 0.65 s of module loading / TS stripping)

| # | self % | incl % | function | where | owner |
|---|---|---|---|---|---|
| 1 | 5.9 | 5.9 | (garbage collector) |  | V8 GC |
| 2 | 2.9 | 2.9 | segmentIntersectsSegmentPx | engine/src/geometry/godot2d.ts:14 | engine rules/geometry (shared; C1) |
| 3 | 2.2 | 2.2 | get | ai/src/gd.ts:12 | AI other (AI1-4) |
| 4 | 1.8 | 2.1 | structuredClone | node:internal/worker/js_transferable:112 | Node |
| 5 | 1.8 | 1.8 | segmentTruthyHitsPolygonEdgePx | engine/src/geometry/godot2d.ts:45 | engine rules/geometry (shared; C1) |
| 6 | 1.7 | 1.7 | get | engine/src/effects/variant.ts:9 | engine data/weapons/damage (shared; C1) |
| 7 | 1.4 | 1.6 | copy | engine/src/core/structured-clone.ts:50 | engine core (C1) |
| 8 | 1.2 | 1.4 | attachedUnitTargetId | engine/src/rules/attached.ts:43 | engine rules/geometry (shared; C1) |
| 9 | 1.2 | 1.2 | has | engine/src/data/loadout/gd.ts:9 | engine data/weapons/damage (shared; C1) |
| 10 | 1.2 | 1.4 | closestEdgePointPx | engine/src/geometry/bases.ts:150 | engine rules/geometry (shared; C1) |
| 11 | 1.1 | 3.3 | erSet | engine/src/rules/engagement.ts:113 | engine rules/geometry (shared; C1) |
| 12 | 1.1 | 1.2 | erModelOf | engine/src/rules/engagement.ts:135 | engine rules/geometry (shared; C1) |
| 13 | 1.0 | 2.0 | boardWeaponFor | engine/src/weapons/catalog.ts:236 | engine data/weapons/damage (shared; C1) |
| 14 | 0.9 | 1.7 | tryFormationMove | ai/src/move/collision.ts:365 | AI other (AI1-4) |
| 15 | 0.9 | 0.9 | pointInPrepared | engine/src/geometry/godot2d.ts:197 | engine rules/geometry (shared; C1) |
| 16 | 0.9 | 0.9 | cloneValue | engine/src/core/diff.ts:96 | engine core (C1) |
| 17 | 0.9 | 1.0 | memoKey | engine/src/rules/visibility.ts:371 | engine rules/geometry (shared; C1) |
| 18 | 0.8 | 1.1 | circlesDistancePx | engine/src/rules/state-geometry.ts:82 | engine rules/geometry (shared; C1) |
| 19 | 0.7 | 0.9 | profileSig | engine/src/weapons/catalog.ts:96 | engine data/weapons/damage (shared; C1) |
| 20 | 0.7 | 4.4 | getWeaponProfile | engine/src/weapons/catalog.ts:213 | engine data/weapons/damage (shared; C1) |
| 21 | 0.6 | 1.4 | pairScanFor | engine/src/rules/visibility.ts:536 | engine rules/geometry (shared; C1) |
| 22 | 0.5 | 0.5 | pt | engine/src/phases/setup/placement.ts:90 | setup (Y0/C1) |
| 23 | 0.5 | 4.0 | erSetOn | engine/src/rules/engagement.ts:97 | engine rules/geometry (shared; C1) |
| 24 | 0.5 | 5.6 | checkLineOfSight | engine/src/rules/visibility.ts:405 | engine rules/geometry (shared; C1) |
| 25 | 0.5 | 0.5 | registryKey | engine/src/stratagems/registry.ts:228 | engine data/weapons/damage (shared; C1) |

| owner | self % |
|---|---|
| engine rules/geometry (shared; C1) | 27.2 |
| AI other (AI1-4) | 14.7 |
| engine data/weapons/damage (shared; C1) | 12.1 |
| engine core (C1) | 7.3 |
| V8 GC | 5.9 |
| Z5 space marines | 3.6 |
| Y3 movement | 3.5 |
| codex common (Z*) | 3.3 |
| Y1 missions/scoring | 3.0 |
| engine other | 3.0 |
| Y4 shooting | 2.7 |
| Node | 1.9 |
| Y6 fight | 1.8 |
| Z1 orks | 1.7 |
| setup (Y0/C1) | 1.3 |
| Z4 custodes | 1.2 |
| AI4 driver | 1.2 |
| Y5 charge | 1.0 |
| Z3b space wolves | 0.8 |
| AI1 shooting | 0.7 |
| AI3 movement | 0.7 |
| AI2 charge/fight | 0.5 |
| SIM | 0.3 |
| V8 builtin | 0.3 |
| Y2 command | 0.2 |
| V8 | 0.2 |

Top inclusive (non-root, excluding the driver/sim loop frames above 60%):
| incl % | function | where | owner |
|---|---|---|---|
| 48.6 | submit | ai/src/driver/loop.ts:229 | AI4 driver |
| 47.9 | dispatch | sim/src/run.ts:261 | SIM |
| 47.9 | send | sim/src/run.ts:181 | SIM |
| 47.7 | dispatch | engine/src/core/pipeline.ts:75 | engine core (C1) |
| 47.6 | dispatchRun | engine/src/core/pipeline.ts:84 | engine core (C1) |
| 36.8 | process | engine/src/engine/windows/handler.ts:78 | engine core (C1) |
| 24.2 | #noWrites | ai/src/driver/loop.ts:159 | AI4 driver |
| 24.2 | (anonymous) | ai/src/driver/loop.ts:443 | AI4 driver |
| 24.1 | decide | ai/src/decide.ts:185 | AI other (AI1-4) |
| 16.7 | process | engine/src/phases/movement/index.ts:407 | Y3 movement |
| 15.4 | process | engine/src/phases/movement/index.ts:308 | Y3 movement |
| 14.5 | available | ai/src/driver/loop.ts:185 | AI4 driver |
| 14.5 | availableActions | ai/src/driver/available.ts:62 | AI4 driver |
| 14.5 | (anonymous) | ai/src/driver/available.ts:57 | AI4 driver |
| 13.6 | decideMovement | ai/src/phases/movement.ts:105 | AI3 movement |
