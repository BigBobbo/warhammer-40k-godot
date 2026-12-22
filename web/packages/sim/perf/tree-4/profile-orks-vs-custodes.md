total sampled 9.34 s (excluding 0.94 s of module loading / TS stripping)

| # | self % | incl % | function | where | owner |
|---|---|---|---|---|---|
| 1 | 8.7 | 9.3 | structuredClone | node:internal/worker/js_transferable:112 | Node |
| 2 | 5.9 | 5.9 | (garbage collector) |  | V8 GC |
| 3 | 3.3 | 4.8 | cloneValue | engine/src/core/diff.ts:96 | engine core (C1) |
| 4 | 1.6 | 1.7 | pxModelFromState | engine/src/rules/state-geometry.ts:16 | engine rules/geometry (shared; C1) |
| 5 | 1.5 | 1.5 | setOwn | engine/src/core/paths.ts:44 | engine core (C1) |
| 6 | 1.5 | 2.2 | attachedUnitTargetId | engine/src/rules/attached.ts:34 | engine rules/geometry (shared; C1) |
| 7 | 1.4 | 1.4 | get | ai/src/gd.ts:12 | AI other (AI1-4) |
| 8 | 1.4 | 1.4 | segmentIntersectsSegmentPx | engine/src/geometry/godot2d.ts:14 | engine rules/geometry (shared; C1) |
| 9 | 1.2 | 1.2 | closestEdgePointPx | engine/src/geometry/bases.ts:150 | engine rules/geometry (shared; C1) |
| 10 | 1.1 | 1.1 | has | engine/src/data/loadout/gd.ts:9 | engine data/weapons/damage (shared; C1) |
| 11 | 0.9 | 0.9 | erModelOf | engine/src/rules/engagement.ts:110 | engine rules/geometry (shared; C1) |
| 12 | 0.9 | 0.9 | get | engine/src/effects/variant.ts:9 | engine data/weapons/damage (shared; C1) |
| 13 | 0.8 | 0.8 | get | engine/src/missions/util.ts:19 | Y1 missions/scoring |
| 14 | 0.6 | 1.1 | gdFormat | engine/src/compat/format.ts:302 | engine other |
| 15 | 0.5 | 1.1 | flush | engine/src/phases/fight/runtime.ts:86 | Y6 fight |
| 16 | 0.5 | 0.5 | structuredClone |  | V8 builtin |
| 17 | 0.5 | 0.6 | playerDetachmentKeys | engine/src/data/army/army-detachments.ts:88 | engine data/weapons/damage (shared; C1) |
| 18 | 0.5 | 0.6 | terrainPiecesFromPx | engine/src/missions/util.ts:129 | Y1 missions/scoring |
| 19 | 0.5 | 1.7 | profileFromWeapon | engine/src/weapons/catalog.ts:85 | engine data/weapons/damage (shared; C1) |
| 20 | 0.5 | 2.5 | headId | engine/src/codex/common.ts:186 | codex common (Z*) |
| 21 | 0.4 | 0.4 | registryKey | engine/src/stratagems/registry.ts:228 | engine data/weapons/damage (shared; C1) |
| 22 | 0.4 | 63.6 | dispatch | engine/src/core/pipeline.ts:75 | engine core (C1) |
| 23 | 0.4 | 3.2 | modelDistancePxState | engine/src/rules/state-geometry.ts:23 | engine rules/geometry (shared; C1) |
| 24 | 0.4 | 1.8 | erModels | engine/src/rules/engagement.ts:76 | engine rules/geometry (shared; C1) |
| 25 | 0.4 | 2.1 | isUnitEngaged | engine/src/rules/engagement.ts:242 | engine rules/geometry (shared; C1) |

| owner | self % |
|---|---|
| engine rules/geometry (shared; C1) | 15.1 |
| engine data/weapons/damage (shared; C1) | 11.1 |
| AI other (AI1-4) | 10.2 |
| engine core (C1) | 9.9 |
| Node | 8.8 |
| V8 GC | 5.9 |
| Y1 missions/scoring | 5.1 |
| codex common (Z*) | 4.6 |
| Z5 space marines | 4.0 |
| Y4 shooting | 3.6 |
| engine other | 3.6 |
| Z1 orks | 2.8 |
| Y3 movement | 2.7 |
| Z4 custodes | 2.6 |
| Y6 fight | 2.4 |
| AI4 driver | 1.7 |
| Y5 charge | 0.9 |
| Z3b space wolves | 0.8 |
| SIM | 0.7 |
| AI3 movement | 0.7 |
| setup (Y0/C1) | 0.7 |
| V8 builtin | 0.6 |
| AI1 shooting | 0.6 |
| AI2 charge/fight | 0.4 |
| Y2 command | 0.3 |
| V8 | 0.3 |
| SIM (whatif) | 0.0 |

Top inclusive (non-root, excluding the driver/sim loop frames above 60%):
| incl % | function | where | owner |
|---|---|---|---|
| 50.5 | process | engine/src/engine/windows/handler.ts:77 | engine core (C1) |
| 19.3 | process | engine/src/phases/movement/index.ts:400 | Y3 movement |
| 18.4 | #noWrites | ai/src/driver/loop.ts:156 | AI4 driver |
| 18.3 | (anonymous) | ai/src/driver/loop.ts:417 | AI4 driver |
| 18.1 | decide | ai/src/decide.ts:185 | AI other (AI1-4) |
| 17.2 | process | engine/src/phases/movement/index.ts:304 | Y3 movement |
| 15.0 | openStratagemWindows | engine/src/engine/windows/queue.ts:69 | engine core (C1) |
| 14.6 | completePhase | engine/src/core/phase-machine.ts:138 | engine core (C1) |
| 13.9 | processWindowQueue | engine/src/engine/windows/queue.ts:139 | engine core (C1) |
| 13.1 | executeAction | engine/src/phases/shooting/index.ts:56 | Y4 shooting |
| 13.0 | transitionToPhase | engine/src/core/phase-machine.ts:85 | engine core (C1) |
| 12.9 | process | engine/src/phases/shooting/index.ts:39 | Y4 shooting |
| 12.5 | advanceToNextPhase | engine/src/core/phase-machine.ts:125 | engine core (C1) |
| 12.4 | process | engine/src/phases/shooting/phase.ts:830 | Y4 shooting |
| 12.3 | processActionWithWindows | engine/src/phases/shooting/phase.ts:842 | Y4 shooting |
