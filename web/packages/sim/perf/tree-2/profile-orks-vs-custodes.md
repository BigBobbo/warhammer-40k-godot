total sampled 10.54 s (excluding 0.84 s of module loading / TS stripping)

| # | self % | incl % | function | where | owner |
|---|---|---|---|---|---|
| 1 | 6.9 | 7.4 | structuredClone | node:internal/worker/js_transferable:112 | Node |
| 2 | 5.6 | 5.6 | (garbage collector) |  | V8 GC |
| 3 | 4.3 | 6.4 | cloneValue | engine/src/core/diff.ts:96 | engine core (C1) |
| 4 | 2.1 | 2.1 | setOwn | engine/src/core/paths.ts:44 | engine core (C1) |
| 5 | 1.3 | 1.3 | jsonEqual | engine/src/codex/common.ts:297 | codex common (Z*) |
| 6 | 1.3 | 1.3 | get | ai/src/gd.ts:12 | AI other (AI1-4) |
| 7 | 1.2 | 1.7 | attachedUnitTargetId | engine/src/rules/attached.ts:34 | engine rules/geometry (shared; C1) |
| 8 | 1.2 | 1.3 | closestEdgePointPx | engine/src/geometry/bases.ts:150 | engine rules/geometry (shared; C1) |
| 9 | 1.2 | 1.2 | segmentIntersectsSegmentPx | engine/src/geometry/godot2d.ts:14 | engine rules/geometry (shared; C1) |
| 10 | 1.2 | 1.2 | get | engine/src/effects/variant.ts:9 | engine data/weapons/damage (shared; C1) |
| 11 | 1.0 | 1.0 | fold | engine/src/codex/space_marines/abilities-c.ts:199 | Z5 space marines |
| 12 | 0.8 | 0.9 | erModelOf | engine/src/rules/engagement.ts:96 | engine rules/geometry (shared; C1) |
| 13 | 0.8 | 2.5 | erModels | engine/src/rules/engagement.ts:76 | engine rules/geometry (shared; C1) |
| 14 | 0.7 | 3.3 | checkUnitsInEngagementRange | engine/src/rules/engagement.ts:127 | engine rules/geometry (shared; C1) |
| 15 | 0.7 | 2.2 | diffValues | engine/src/codex/common.ts:278 | codex common (Z*) |
| 16 | 0.7 | 0.7 | has | engine/src/data/loadout/gd.ts:9 | engine data/weapons/damage (shared; C1) |
| 17 | 0.7 | 0.7 | get | engine/src/missions/util.ts:19 | Y1 missions/scoring |
| 18 | 0.7 | 2.4 | profileFromWeapon | engine/src/weapons/catalog.ts:85 | engine data/weapons/damage (shared; C1) |
| 19 | 0.7 | 0.7 | fold | engine/src/codex/orks/abilities.ts:72 | Z1 orks |
| 20 | 0.6 | 1.6 | has | engine/src/codex/space_marines/abilities-c.ts:246 | Z5 space marines |
| 21 | 0.6 | 1.4 | has | engine/src/codex/orks/abilities.ts:97 | Z1 orks |
| 22 | 0.6 | 0.6 | pt | engine/src/phases/setup/placement.ts:90 | setup (Y0/C1) |
| 23 | 0.6 | 1.7 | terrorTroopsSource | engine/src/codex/space_marines/abilities-c.ts:835 | Z5 space marines |
| 24 | 0.6 | 2.3 | modelDistancePxState | engine/src/rules/state-geometry.ts:23 | engine rules/geometry (shared; C1) |
| 25 | 0.5 | 0.9 | mapChars | engine/src/data/godot-string.ts:18 | engine data/weapons/damage (shared; C1) |

| owner | self % |
|---|---|
| engine rules/geometry (shared; C1) | 13.3 |
| engine data/weapons/damage (shared; C1) | 11.3 |
| engine core (C1) | 10.4 |
| AI other (AI1-4) | 8.6 |
| Node | 7.0 |
| codex common (Z*) | 6.5 |
| Z5 space marines | 6.2 |
| V8 GC | 5.6 |
| Y1 missions/scoring | 4.9 |
| Z1 orks | 4.0 |
| Y3 movement | 3.3 |
| engine other | 3.3 |
| Y4 shooting | 3.2 |
| Z4 custodes | 3.1 |
| Y6 fight | 2.0 |
| AI4 driver | 1.5 |
| setup (Y0/C1) | 1.4 |
| Y5 charge | 0.9 |
| Z3b space wolves | 0.7 |
| SIM | 0.6 |
| AI1 shooting | 0.6 |
| AI3 movement | 0.6 |
| V8 builtin | 0.5 |
| AI2 charge/fight | 0.3 |
| Y2 command | 0.3 |
| V8 | 0.2 |

Top inclusive (non-root, excluding the driver/sim loop frames above 60%):
| incl % | function | where | owner |
|---|---|---|---|
| 52.4 | process | engine/src/engine/windows/handler.ts:77 | engine core (C1) |
| 20.0 | process | engine/src/phases/movement/index.ts:400 | Y3 movement |
| 17.6 | process | engine/src/phases/movement/index.ts:304 | Y3 movement |
| 16.6 | #noWrites | ai/src/driver/loop.ts:156 | AI4 driver |
| 16.5 | (anonymous) | ai/src/driver/loop.ts:411 | AI4 driver |
| 16.4 | decide | ai/src/decide.ts:185 | AI other (AI1-4) |
| 16.4 | completePhase | engine/src/core/phase-machine.ts:138 | engine core (C1) |
| 14.5 | openStratagemWindows | engine/src/engine/windows/queue.ts:69 | engine core (C1) |
| 14.4 | transitionToPhase | engine/src/core/phase-machine.ts:85 | engine core (C1) |
| 14.4 | executeAction | engine/src/phases/shooting/index.ts:56 | Y4 shooting |
| 14.3 | process | engine/src/phases/shooting/index.ts:39 | Y4 shooting |
| 13.9 | process | engine/src/phases/shooting/phase.ts:830 | Y4 shooting |
| 13.9 | advanceToNextPhase | engine/src/core/phase-machine.ts:125 | engine core (C1) |
| 13.8 | processActionWithWindows | engine/src/phases/shooting/phase.ts:842 | Y4 shooting |
| 13.6 | processWindowQueue | engine/src/engine/windows/queue.ts:139 | engine core (C1) |
