total sampled 20.66 s (excluding 0.73 s of module loading / TS stripping)

| # | self % | incl % | function | where | owner |
|---|---|---|---|---|---|
| 1 | 5.2 | 5.2 | (garbage collector) |  | V8 GC |
| 2 | 4.5 | 4.6 | structuredClone | node:internal/worker/js_transferable:112 | Node |
| 3 | 3.1 | 3.1 | pointInPrepared | engine/src/geometry/godot2d.ts:197 | engine rules/geometry (shared; C1) |
| 4 | 2.8 | 2.8 | segmentIntersectsSegmentPx | engine/src/geometry/godot2d.ts:14 | engine rules/geometry (shared; C1) |
| 5 | 2.4 | 2.6 | attachedUnitTargetId | engine/src/rules/attached.ts:43 | engine rules/geometry (shared; C1) |
| 6 | 2.1 | 2.1 | cloneValue | engine/src/core/diff.ts:96 | engine core (C1) |
| 7 | 1.8 | 1.8 | get | ai/src/gd.ts:12 | AI other (AI1-4) |
| 8 | 1.7 | 1.8 | closestEdgePointPx | engine/src/geometry/bases.ts:150 | engine rules/geometry (shared; C1) |
| 9 | 1.7 | 1.7 | segmentTruthyHitsPolygonEdgePx | engine/src/geometry/godot2d.ts:45 | engine rules/geometry (shared; C1) |
| 10 | 1.7 | 1.7 | get | engine/src/effects/variant.ts:9 | engine data/weapons/damage (shared; C1) |
| 11 | 1.4 | 1.5 | erModelOf | engine/src/rules/engagement.ts:110 | engine rules/geometry (shared; C1) |
| 12 | 1.4 | 2.4 | boardWeaponFor | engine/src/weapons/catalog.ts:218 | engine data/weapons/damage (shared; C1) |
| 13 | 1.4 | 3.8 | erModels | engine/src/rules/engagement.ts:76 | engine rules/geometry (shared; C1) |
| 14 | 1.0 | 1.1 | eqNorm | engine/src/core/json-text-equal.ts:24 | engine core (C1) |
| 15 | 1.0 | 1.0 | has | engine/src/data/loadout/gd.ts:9 | engine data/weapons/damage (shared; C1) |
| 16 | 0.9 | 2.2 | has | engine/src/codex/space_marines/abilities-b-core.ts:217 | Z5 space marines |
| 17 | 0.8 | 5.5 | pointInPiecePx | engine/src/geometry/terrain.ts:48 | engine rules/geometry (shared; C1) |
| 18 | 0.8 | 0.9 | memoKey | engine/src/rules/visibility.ts:324 | engine rules/geometry (shared; C1) |
| 19 | 0.7 | 4.0 | erSet | engine/src/rules/engagement.ts:88 | engine rules/geometry (shared; C1) |
| 20 | 0.7 | 0.8 | playerDetachmentKeys | engine/src/data/army/army-detachments.ts:88 | engine data/weapons/damage (shared; C1) |
| 21 | 0.7 | 1.4 | tryFormationMove | ai/src/move/collision.ts:365 | AI other (AI1-4) |
| 22 | 0.7 | 4.6 | getWeaponProfile | engine/src/weapons/catalog.ts:156 | engine data/weapons/damage (shared; C1) |
| 23 | 0.6 | 3.7 | isUnitEngaged | engine/src/rules/engagement.ts:242 | engine rules/geometry (shared; C1) |
| 24 | 0.6 | 0.6 | get | engine/src/missions/util.ts:19 | Y1 missions/scoring |
| 25 | 0.6 | 0.6 | (anonymous) | engine/src/data/army/godot.ts:79 | engine data/weapons/damage (shared; C1) |

| owner | self % |
|---|---|
| engine rules/geometry (shared; C1) | 30.2 |
| engine data/weapons/damage (shared; C1) | 11.9 |
| AI other (AI1-4) | 11.3 |
| Z5 space marines | 6.5 |
| engine core (C1) | 6.5 |
| V8 GC | 5.2 |
| Node | 4.5 |
| codex common (Z*) | 4.3 |
| Y1 missions/scoring | 3.4 |
| Y3 movement | 2.5 |
| engine other | 2.4 |
| Y4 shooting | 2.0 |
| Z1 orks | 1.7 |
| Y6 fight | 1.3 |
| Z4 custodes | 1.0 |
| AI4 driver | 0.9 |
| setup (Y0/C1) | 0.8 |
| Y5 charge | 0.8 |
| Z3b space wolves | 0.6 |
| AI1 shooting | 0.6 |
| AI3 movement | 0.5 |
| AI2 charge/fight | 0.4 |
| SIM | 0.2 |
| V8 builtin | 0.2 |
| V8 | 0.1 |
| Y2 command | 0.1 |

Top inclusive (non-root, excluding the driver/sim loop frames above 60%):
| incl % | function | where | owner |
|---|---|---|---|
| 52.4 | submit | ai/src/driver/loop.ts:229 | AI4 driver |
| 52.1 | dispatch | sim/src/run.ts:261 | SIM |
| 52.1 | send | sim/src/run.ts:181 | SIM |
| 52.0 | dispatch | engine/src/core/pipeline.ts:75 | engine core (C1) |
| 51.9 | dispatchRun | engine/src/core/pipeline.ts:84 | engine core (C1) |
| 39.9 | process | engine/src/engine/windows/handler.ts:78 | engine core (C1) |
| 21.1 | #noWrites | ai/src/driver/loop.ts:159 | AI4 driver |
| 21.0 | (anonymous) | ai/src/driver/loop.ts:443 | AI4 driver |
| 21.0 | decide | ai/src/decide.ts:185 | AI other (AI1-4) |
| 19.5 | process | engine/src/phases/movement/index.ts:407 | Y3 movement |
| 17.6 | getEligibleTargets | engine/src/rules/targeting.ts:280 | engine rules/geometry (shared; C1) |
| 15.9 | process | engine/src/phases/movement/index.ts:308 | Y3 movement |
| 15.1 | availableActions | ai/src/driver/available.ts:62 | AI4 driver |
| 15.1 | available | ai/src/driver/loop.ts:185 | AI4 driver |
| 15.0 | (anonymous) | ai/src/driver/available.ts:57 | AI4 driver |
