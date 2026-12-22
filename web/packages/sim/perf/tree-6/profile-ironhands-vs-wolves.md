total sampled 25.74 s (excluding 0.79 s of module loading / TS stripping)

| # | self % | incl % | function | where | owner |
|---|---|---|---|---|---|
| 1 | 10.3 | 10.3 | segmentIntersectsSegmentPx | engine/src/geometry/godot2d.ts:14 | engine rules/geometry (shared; C1) |
| 2 | 5.6 | 5.6 | (garbage collector) |  | V8 GC |
| 3 | 5.0 | 5.2 | structuredClone | node:internal/worker/js_transferable:112 | Node |
| 4 | 2.9 | 3.1 | attachedUnitTargetId | engine/src/rules/attached.ts:34 | engine rules/geometry (shared; C1) |
| 5 | 2.6 | 2.8 | closestEdgePointPx | engine/src/geometry/bases.ts:150 | engine rules/geometry (shared; C1) |
| 6 | 2.1 | 2.1 | cloneValue | engine/src/core/diff.ts:96 | engine core (C1) |
| 7 | 1.8 | 1.8 | get | engine/src/effects/variant.ts:9 | engine data/weapons/damage (shared; C1) |
| 8 | 1.5 | 1.5 | get | ai/src/gd.ts:12 | AI other (AI1-4) |
| 9 | 1.3 | 1.5 | erModelOf | engine/src/rules/engagement.ts:110 | engine rules/geometry (shared; C1) |
| 10 | 1.0 | 4.8 | modelDistancePxState | engine/src/rules/state-geometry.ts:23 | engine rules/geometry (shared; C1) |
| 11 | 1.0 | 6.1 | segmentTouchesPolygonPx | engine/src/geometry/los.ts:105 | engine rules/geometry (shared; C1) |
| 12 | 1.0 | 1.1 | eqNorm | engine/src/core/json-text-equal.ts:24 | engine core (C1) |
| 13 | 1.0 | 1.7 | boardWeaponFor | engine/src/weapons/catalog.ts:218 | engine data/weapons/damage (shared; C1) |
| 14 | 0.9 | 3.8 | headId | engine/src/codex/common.ts:186 | codex common (Z*) |
| 15 | 0.9 | 3.5 | erModels | engine/src/rules/engagement.ts:76 | engine rules/geometry (shared; C1) |
| 16 | 0.8 | 2.0 | has | engine/src/codex/space_marines/abilities-b-core.ts:217 | Z5 space marines |
| 17 | 0.8 | 8.5 | isPointInPolygonPx | engine/src/geometry/godot2d.ts:46 | engine rules/geometry (shared; C1) |
| 18 | 0.7 | 3.5 | isUnitEngaged | engine/src/rules/engagement.ts:242 | engine rules/geometry (shared; C1) |
| 19 | 0.7 | 0.7 | has | engine/src/data/loadout/gd.ts:9 | engine data/weapons/damage (shared; C1) |
| 20 | 0.7 | 0.8 | memoKey | engine/src/rules/visibility.ts:321 | engine rules/geometry (shared; C1) |
| 21 | 0.6 | 1.3 | tryFormationMove | ai/src/move/collision.ts:365 | AI other (AI1-4) |
| 22 | 0.6 | 3.7 | getWeaponProfile | engine/src/weapons/catalog.ts:156 | engine data/weapons/damage (shared; C1) |
| 23 | 0.6 | 0.7 | playerDetachmentKeys | engine/src/data/army/army-detachments.ts:88 | engine data/weapons/damage (shared; C1) |
| 24 | 0.5 | 0.5 | foldSm | engine/src/data/army/godot.ts:111 | engine data/weapons/damage (shared; C1) |
| 25 | 0.5 | 1.9 | sweptBaseHitsPiece | engine/src/geometry/terrain.ts:548 | engine rules/geometry (shared; C1) |

| owner | self % |
|---|---|
| engine rules/geometry (shared; C1) | 34.7 |
| engine data/weapons/damage (shared; C1) | 10.3 |
| AI other (AI1-4) | 9.9 |
| Z5 space marines | 5.9 |
| engine core (C1) | 5.9 |
| V8 GC | 5.6 |
| Node | 5.0 |
| codex common (Z*) | 4.7 |
| engine other | 2.8 |
| Y1 missions/scoring | 2.7 |
| Y3 movement | 2.4 |
| Y4 shooting | 1.8 |
| Z1 orks | 1.5 |
| Y6 fight | 1.1 |
| Z4 custodes | 0.9 |
| setup (Y0/C1) | 0.9 |
| Y5 charge | 0.8 |
| AI4 driver | 0.7 |
| Z3b space wolves | 0.5 |
| AI1 shooting | 0.5 |
| AI3 movement | 0.4 |
| AI2 charge/fight | 0.3 |
| V8 builtin | 0.3 |
| SIM | 0.2 |
| V8 | 0.1 |
| Y2 command | 0.1 |

Top inclusive (non-root, excluding the driver/sim loop frames above 60%):
| incl % | function | where | owner |
|---|---|---|---|
| 50.8 | submit | ai/src/driver/loop.ts:229 | AI4 driver |
| 50.5 | dispatch | sim/src/run.ts:260 | SIM |
| 50.4 | send | sim/src/run.ts:180 | SIM |
| 50.4 | dispatch | engine/src/core/pipeline.ts:75 | engine core (C1) |
| 50.2 | dispatchRun | engine/src/core/pipeline.ts:84 | engine core (C1) |
| 39.2 | process | engine/src/engine/windows/handler.ts:77 | engine core (C1) |
| 20.5 | #noWrites | ai/src/driver/loop.ts:159 | AI4 driver |
| 20.5 | (anonymous) | ai/src/driver/loop.ts:443 | AI4 driver |
| 20.4 | decide | ai/src/decide.ts:185 | AI other (AI1-4) |
| 19.1 | process | engine/src/phases/movement/index.ts:400 | Y3 movement |
| 18.5 | getEligibleTargets | engine/src/rules/targeting.ts:280 | engine rules/geometry (shared; C1) |
| 17.4 | available | ai/src/driver/loop.ts:185 | AI4 driver |
| 17.4 | availableActions | ai/src/driver/available.ts:62 | AI4 driver |
| 17.4 | (anonymous) | ai/src/driver/available.ts:57 | AI4 driver |
| 15.9 | process | engine/src/phases/movement/index.ts:304 | Y3 movement |
