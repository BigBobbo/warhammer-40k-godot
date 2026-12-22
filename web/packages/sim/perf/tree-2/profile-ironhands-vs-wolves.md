total sampled 7.31 s (excluding 0.62 s of module loading / TS stripping)

| # | self % | incl % | function | where | owner |
|---|---|---|---|---|---|
| 1 | 6.7 | 6.7 | (garbage collector) |  | V8 GC |
| 2 | 4.8 | 5.0 | structuredClone | node:internal/worker/js_transferable:112 | Node |
| 3 | 2.3 | 2.3 | segmentIntersectsSegmentPx | engine/src/geometry/godot2d.ts:14 | engine rules/geometry (shared; C1) |
| 4 | 1.8 | 2.5 | attachedUnitTargetId | engine/src/rules/attached.ts:34 | engine rules/geometry (shared; C1) |
| 5 | 1.8 | 2.0 | erModelOf | engine/src/rules/engagement.ts:96 | engine rules/geometry (shared; C1) |
| 6 | 1.8 | 1.8 | get | ai/src/gd.ts:12 | AI other (AI1-4) |
| 7 | 1.7 | 1.7 | fold | engine/src/codex/space_marines/abilities-c.ts:199 | Z5 space marines |
| 8 | 1.6 | 2.4 | cloneValue | engine/src/core/diff.ts:96 | engine core (C1) |
| 9 | 1.6 | 1.8 | closestEdgePointPx | engine/src/geometry/bases.ts:150 | engine rules/geometry (shared; C1) |
| 10 | 1.4 | 4.2 | erModels | engine/src/rules/engagement.ts:76 | engine rules/geometry (shared; C1) |
| 11 | 1.3 | 1.3 | has | engine/src/data/loadout/gd.ts:9 | engine data/weapons/damage (shared; C1) |
| 12 | 1.2 | 3.1 | has | engine/src/codex/space_marines/abilities-c.ts:246 | Z5 space marines |
| 13 | 1.2 | 1.2 | get | engine/src/effects/variant.ts:9 | engine data/weapons/damage (shared; C1) |
| 14 | 1.2 | 2.9 | pathCrossesEnemyBases | engine/src/phases/movement/geometry.ts:269 | Y3 movement |
| 15 | 1.2 | 1.3 | tryFormationMove | ai/src/move/collision.ts:365 | AI other (AI1-4) |
| 16 | 1.1 | 3.5 | terrorTroopsSource | engine/src/codex/space_marines/abilities-c.ts:835 | Z5 space marines |
| 17 | 1.0 | 1.0 | jsonEqual | engine/src/codex/common.ts:297 | codex common (Z*) |
| 18 | 0.9 | 1.3 | pxModelFromState | engine/src/rules/state-geometry.ts:16 | engine rules/geometry (shared; C1) |
| 19 | 0.9 | 0.9 | (anonymous) | engine/src/phases/movement/geometry.ts:302 | Y3 movement |
| 20 | 0.9 | 2.7 | profileFromWeapon | engine/src/weapons/catalog.ts:85 | engine data/weapons/damage (shared; C1) |
| 21 | 0.9 | 1.5 | mapChars | engine/src/data/godot-string.ts:18 | engine data/weapons/damage (shared; C1) |
| 22 | 0.9 | 1.8 | has | engine/src/codex/space_marines/abilities-b-core.ts:217 | Z5 space marines |
| 23 | 0.8 | 3.9 | modelDistancePxState | engine/src/rules/state-geometry.ts:23 | engine rules/geometry (shared; C1) |
| 24 | 0.8 | 7.5 | validateDestination | engine/src/phases/movement/moves.ts:166 | Y3 movement |
| 25 | 0.8 | 5.0 | checkUnitsInEngagementRange | engine/src/rules/engagement.ts:127 | engine rules/geometry (shared; C1) |

| owner | self % |
|---|---|
| engine rules/geometry (shared; C1) | 18.1 |
| AI other (AI1-4) | 12.9 |
| engine data/weapons/damage (shared; C1) | 12.6 |
| Z5 space marines | 9.6 |
| Y3 movement | 6.8 |
| V8 GC | 6.7 |
| engine core (C1) | 5.8 |
| codex common (Z*) | 5.0 |
| Node | 4.9 |
| engine other | 3.0 |
| Y1 missions/scoring | 3.0 |
| Z1 orks | 2.7 |
| setup (Y0/C1) | 1.8 |
| Y4 shooting | 1.3 |
| Z4 custodes | 1.2 |
| AI4 driver | 1.1 |
| AI1 shooting | 0.8 |
| AI3 movement | 0.7 |
| Z3b space wolves | 0.6 |
| SIM | 0.5 |
| Y6 fight | 0.2 |
| Y5 charge | 0.2 |
| V8 builtin | 0.2 |
| Y2 command | 0.2 |
| V8 | 0.2 |
| AI2 charge/fight | 0.0 |
| SIM (whatif) | 0.0 |

Top inclusive (non-root, excluding the driver/sim loop frames above 60%):
| incl % | function | where | owner |
|---|---|---|---|
| 53.2 | submit | ai/src/driver/loop.ts:226 | AI4 driver |
| 53.0 | dispatch | sim/src/run.ts:260 | SIM |
| 52.9 | send | sim/src/run.ts:180 | SIM |
| 52.8 | dispatch | engine/src/core/pipeline.ts:75 | engine core (C1) |
| 35.2 | process | engine/src/engine/windows/handler.ts:77 | engine core (C1) |
| 25.8 | process | engine/src/phases/movement/index.ts:400 | Y3 movement |
| 21.0 | executeAiMovement | ai/src/driver/movement.ts:189 | AI4 driver |
| 19.6 | process | engine/src/phases/movement/index.ts:304 | Y3 movement |
| 17.5 | #noWrites | ai/src/driver/loop.ts:156 | AI4 driver |
| 17.4 | (anonymous) | ai/src/driver/loop.ts:411 | AI4 driver |
| 17.4 | decide | ai/src/decide.ts:185 | AI other (AI1-4) |
| 14.8 | tryStageAndConfirm | ai/src/driver/movement.ts:282 | AI4 driver |
| 13.7 | openStratagemWindows | engine/src/engine/windows/queue.ts:69 | engine core (C1) |
| 13.4 | continueEndMovementRapidIngress | engine/src/phases/movement/end.ts:125 | Y3 movement |
| 13.4 | processEndMovement | engine/src/phases/movement/end.ts:106 | Y3 movement |
