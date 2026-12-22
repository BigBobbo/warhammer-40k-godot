total sampled 22.30 s (excluding 0.62 s of module loading / TS stripping)

| # | self % | incl % | function | where | owner |
|---|---|---|---|---|---|
| 1 | 7.5 | 7.8 | structuredClone | node:internal/worker/js_transferable:112 | Node |
| 2 | 6.0 | 6.0 | (garbage collector) |  | V8 GC |
| 3 | 3.5 | 5.2 | cloneValue | engine/src/core/diff.ts:96 | engine core (C1) |
| 4 | 2.6 | 3.5 | attachedUnitTargetId | engine/src/rules/attached.ts:34 | engine rules/geometry (shared; C1) |
| 5 | 2.4 | 2.5 | closestEdgePointPx | engine/src/geometry/bases.ts:150 | engine rules/geometry (shared; C1) |
| 6 | 1.7 | 1.7 | get | ai/src/gd.ts:12 | AI other (AI1-4) |
| 7 | 1.6 | 1.6 | segmentIntersectsSegmentPx | engine/src/geometry/godot2d.ts:14 | engine rules/geometry (shared; C1) |
| 8 | 1.6 | 1.6 | setOwn | engine/src/core/paths.ts:44 | engine core (C1) |
| 9 | 1.5 | 1.6 | eqNorm | engine/src/core/json-text-equal.ts:24 | engine core (C1) |
| 10 | 1.4 | 1.4 | has | engine/src/data/loadout/gd.ts:9 | engine data/weapons/damage (shared; C1) |
| 11 | 1.4 | 1.4 | fold | engine/src/codex/space_marines/abilities-c.ts:199 | Z5 space marines |
| 12 | 1.3 | 2.8 | has | engine/src/codex/space_marines/abilities-c.ts:246 | Z5 space marines |
| 13 | 1.2 | 1.2 | get | engine/src/effects/variant.ts:9 | engine data/weapons/damage (shared; C1) |
| 14 | 1.1 | 1.3 | pxModelFromState | engine/src/rules/state-geometry.ts:16 | engine rules/geometry (shared; C1) |
| 15 | 1.0 | 1.1 | erModelOf | engine/src/rules/engagement.ts:110 | engine rules/geometry (shared; C1) |
| 16 | 1.0 | 2.9 | terrorTroopsSource | engine/src/codex/space_marines/abilities-c.ts:835 | Z5 space marines |
| 17 | 0.9 | 4.6 | modelDistancePxState | engine/src/rules/state-geometry.ts:23 | engine rules/geometry (shared; C1) |
| 18 | 0.8 | 0.8 | (anonymous) | engine/src/phases/movement/geometry.ts:302 | Y3 movement |
| 19 | 0.8 | 2.8 | erModels | engine/src/rules/engagement.ts:76 | engine rules/geometry (shared; C1) |
| 20 | 0.7 | 2.6 | profileFromWeapon | engine/src/weapons/catalog.ts:85 | engine data/weapons/damage (shared; C1) |
| 21 | 0.7 | 3.0 | isUnitEngaged | engine/src/rules/engagement.ts:242 | engine rules/geometry (shared; C1) |
| 22 | 0.7 | 1.8 | has | engine/src/codex/space_marines/abilities-b-core.ts:217 | Z5 space marines |
| 23 | 0.7 | 4.5 | validateDestination | engine/src/phases/movement/moves.ts:166 | Y3 movement |
| 24 | 0.6 | 0.6 | fold | engine/src/codex/space_marines/abilities-a-core.ts:250 | Z5 space marines |
| 25 | 0.6 | 0.6 | toInt | engine/src/compat/strings.ts:131 | engine other |

| owner | self % |
|---|---|
| engine rules/geometry (shared; C1) | 17.8 |
| engine data/weapons/damage (shared; C1) | 11.3 |
| Z5 space marines | 9.9 |
| engine core (C1) | 9.7 |
| AI other (AI1-4) | 9.1 |
| Node | 7.5 |
| V8 GC | 6.0 |
| Y3 movement | 4.7 |
| codex common (Z*) | 4.5 |
| Y1 missions/scoring | 3.2 |
| engine other | 3.1 |
| Z1 orks | 2.5 |
| Y4 shooting | 2.3 |
| Z4 custodes | 1.7 |
| setup (Y0/C1) | 1.5 |
| Y6 fight | 1.0 |
| AI4 driver | 0.9 |
| Y5 charge | 0.8 |
| Z3b space wolves | 0.6 |
| AI1 shooting | 0.6 |
| AI3 movement | 0.4 |
| V8 builtin | 0.3 |
| AI2 charge/fight | 0.3 |
| SIM | 0.2 |
| Y2 command | 0.1 |
| V8 | 0.1 |
| other | 0.0 |

Top inclusive (non-root, excluding the driver/sim loop frames above 60%):
| incl % | function | where | owner |
|---|---|---|---|
| 44.1 | process | engine/src/engine/windows/handler.ts:77 | engine core (C1) |
| 19.5 | process | engine/src/phases/movement/index.ts:400 | Y3 movement |
| 16.8 | executeAction | engine/src/phases/shooting/index.ts:56 | Y4 shooting |
| 16.6 | process | engine/src/phases/shooting/index.ts:39 | Y4 shooting |
| 16.1 | process | engine/src/phases/shooting/phase.ts:830 | Y4 shooting |
| 15.9 | processActionWithWindows | engine/src/phases/shooting/phase.ts:842 | Y4 shooting |
| 15.5 | #noWrites | ai/src/driver/loop.ts:156 | AI4 driver |
| 15.4 | (anonymous) | ai/src/driver/loop.ts:417 | AI4 driver |
| 15.3 | decide | ai/src/decide.ts:185 | AI other (AI1-4) |
| 15.0 | process | engine/src/phases/movement/index.ts:304 | Y3 movement |
| 13.0 | available | ai/src/driver/loop.ts:182 | AI4 driver |
| 13.0 | availableActions | ai/src/driver/available.ts:62 | AI4 driver |
| 12.9 | (anonymous) | ai/src/driver/available.ts:57 | AI4 driver |
| 12.5 | completePhase | engine/src/core/phase-machine.ts:138 | engine core (C1) |
| 12.3 | openStratagemWindows | engine/src/engine/windows/queue.ts:69 | engine core (C1) |
