total sampled 8.97 s (excluding 0.62 s of module loading / TS stripping)

| # | self % | incl % | function | where | owner |
|---|---|---|---|---|---|
| 1 | 7.5 | 7.9 | structuredClone | node:internal/worker/js_transferable:112 | Node |
| 2 | 5.1 | 5.1 | (garbage collector) |  | V8 GC |
| 3 | 3.9 | 6.1 | cloneValue | engine/src/core/diff.ts:96 | engine core (C1) |
| 4 | 2.1 | 2.1 | setOwn | engine/src/core/paths.ts:44 | engine core (C1) |
| 5 | 1.7 | 2.4 | attachedUnitTargetId | engine/src/rules/attached.ts:34 | engine rules/geometry (shared; C1) |
| 6 | 1.5 | 1.5 | segmentIntersectsSegmentPx | engine/src/geometry/godot2d.ts:14 | engine rules/geometry (shared; C1) |
| 7 | 1.3 | 1.3 | fold | engine/src/codex/space_marines/abilities-c.ts:199 | Z5 space marines |
| 8 | 1.3 | 1.3 | get | ai/src/gd.ts:12 | AI other (AI1-4) |
| 9 | 1.2 | 1.2 | closestEdgePointPx | engine/src/geometry/bases.ts:150 | engine rules/geometry (shared; C1) |
| 10 | 1.1 | 1.1 | fold | engine/src/codex/orks/abilities.ts:72 | Z1 orks |
| 11 | 1.1 | 1.1 | has | engine/src/data/loadout/gd.ts:9 | engine data/weapons/damage (shared; C1) |
| 12 | 0.9 | 1.9 | has | engine/src/codex/orks/abilities.ts:97 | Z1 orks |
| 13 | 0.8 | 2.7 | has | engine/src/codex/space_marines/abilities-c.ts:246 | Z5 space marines |
| 14 | 0.8 | 0.8 | erModelOf | engine/src/rules/engagement.ts:110 | engine rules/geometry (shared; C1) |
| 15 | 0.8 | 0.9 | eqNorm | engine/src/core/json-text-equal.ts:24 | engine core (C1) |
| 16 | 0.7 | 0.7 | get | engine/src/missions/util.ts:19 | Y1 missions/scoring |
| 17 | 0.7 | 0.7 | get | engine/src/effects/variant.ts:9 | engine data/weapons/damage (shared; C1) |
| 18 | 0.6 | 2.0 | sheetOf | engine/src/codex/space_marines/abilities-c.ts:220 | Z5 space marines |
| 19 | 0.5 | 0.8 | attachedUnitComponentIds | engine/src/data/loadout/stamping.ts:661 | engine data/weapons/damage (shared; C1) |
| 20 | 0.5 | 2.0 | modelDistancePxState | engine/src/rules/state-geometry.ts:23 | engine rules/geometry (shared; C1) |
| 21 | 0.5 | 1.8 | erModels | engine/src/rules/engagement.ts:76 | engine rules/geometry (shared; C1) |
| 22 | 0.5 | 0.5 | fold | engine/src/codex/custodes/abilities.ts:91 | Z4 custodes |
| 23 | 0.5 | 4.0 | concatOf | engine/src/codex/hooks.ts:304 | codex common (Z*) |
| 24 | 0.5 | 0.5 | pt | engine/src/phases/setup/placement.ts:90 | setup (Y0/C1) |
| 25 | 0.5 | 1.6 | diffValues | engine/src/codex/common.ts:279 | codex common (Z*) |

| owner | self % |
|---|---|
| engine rules/geometry (shared; C1) | 13.5 |
| engine core (C1) | 10.9 |
| engine data/weapons/damage (shared; C1) | 10.3 |
| AI other (AI1-4) | 8.8 |
| Node | 7.5 |
| Z5 space marines | 6.8 |
| V8 GC | 5.1 |
| Y1 missions/scoring | 5.0 |
| Z1 orks | 4.9 |
| codex common (Z*) | 4.6 |
| Y3 movement | 3.7 |
| Z4 custodes | 3.1 |
| Y4 shooting | 3.0 |
| engine other | 3.0 |
| Y6 fight | 2.4 |
| AI4 driver | 1.2 |
| setup (Y0/C1) | 1.2 |
| Y5 charge | 0.9 |
| AI3 movement | 0.7 |
| Z3b space wolves | 0.6 |
| AI1 shooting | 0.6 |
| SIM | 0.6 |
| V8 builtin | 0.5 |
| AI2 charge/fight | 0.4 |
| Y2 command | 0.3 |
| V8 | 0.1 |

Top inclusive (non-root, excluding the driver/sim loop frames above 60%):
| incl % | function | where | owner |
|---|---|---|---|
| 53.0 | process | engine/src/engine/windows/handler.ts:77 | engine core (C1) |
| 20.5 | process | engine/src/phases/movement/index.ts:400 | Y3 movement |
| 17.8 | process | engine/src/phases/movement/index.ts:304 | Y3 movement |
| 17.3 | #noWrites | ai/src/driver/loop.ts:156 | AI4 driver |
| 17.1 | (anonymous) | ai/src/driver/loop.ts:417 | AI4 driver |
| 17.1 | decide | ai/src/decide.ts:185 | AI other (AI1-4) |
| 15.3 | completePhase | engine/src/core/phase-machine.ts:138 | engine core (C1) |
| 15.0 | executeAction | engine/src/phases/shooting/index.ts:56 | Y4 shooting |
| 14.7 | openStratagemWindows | engine/src/engine/windows/queue.ts:69 | engine core (C1) |
| 14.7 | process | engine/src/phases/shooting/index.ts:39 | Y4 shooting |
| 14.3 | process | engine/src/phases/shooting/phase.ts:830 | Y4 shooting |
| 14.2 | processActionWithWindows | engine/src/phases/shooting/phase.ts:842 | Y4 shooting |
| 13.8 | processWindowQueue | engine/src/engine/windows/queue.ts:139 | engine core (C1) |
| 13.2 | transitionToPhase | engine/src/core/phase-machine.ts:85 | engine core (C1) |
| 12.8 | advanceToNextPhase | engine/src/core/phase-machine.ts:125 | engine core (C1) |
