total sampled 7.34 s (excluding 0.67 s of module loading / TS stripping)

| # | self % | incl % | function | where | owner |
|---|---|---|---|---|---|
| 1 | 9.1 | 9.6 | structuredClone | node:internal/worker/js_transferable:112 | Node |
| 2 | 5.4 | 5.4 | (garbage collector) |  | V8 GC |
| 3 | 3.0 | 3.0 | cloneValue | engine/src/core/diff.ts:96 | engine core (C1) |
| 4 | 1.9 | 1.9 | segmentIntersectsSegmentPx | engine/src/geometry/godot2d.ts:14 | engine rules/geometry (shared; C1) |
| 5 | 1.8 | 1.8 | get | ai/src/gd.ts:12 | AI other (AI1-4) |
| 6 | 1.3 | 1.4 | closestEdgePointPx | engine/src/geometry/bases.ts:150 | engine rules/geometry (shared; C1) |
| 7 | 1.3 | 1.6 | attachedUnitTargetId | engine/src/rules/attached.ts:34 | engine rules/geometry (shared; C1) |
| 8 | 1.2 | 1.2 | has | engine/src/data/loadout/gd.ts:9 | engine data/weapons/damage (shared; C1) |
| 9 | 1.0 | 1.0 | get | engine/src/effects/variant.ts:9 | engine data/weapons/damage (shared; C1) |
| 10 | 1.0 | 1.0 | get | engine/src/missions/util.ts:19 | Y1 missions/scoring |
| 11 | 0.7 | 1.4 | gdFormat | engine/src/compat/format.ts:302 | engine other |
| 12 | 0.6 | 3.2 | concatOf | engine/src/codex/hooks.ts:304 | codex common (Z*) |
| 13 | 0.6 | 0.7 | erModelOf | engine/src/rules/engagement.ts:110 | engine rules/geometry (shared; C1) |
| 14 | 0.6 | 2.8 | modelDistancePxState | engine/src/rules/state-geometry.ts:23 | engine rules/geometry (shared; C1) |
| 15 | 0.6 | 1.2 | flush | engine/src/phases/fight/runtime.ts:86 | Y6 fight |
| 16 | 0.6 | 2.0 | profileFromWeapon | engine/src/weapons/catalog.ts:85 | engine data/weapons/damage (shared; C1) |
| 17 | 0.5 | 0.7 | terrainPiecesFromPx | engine/src/missions/util.ts:129 | Y1 missions/scoring |
| 18 | 0.5 | 0.5 | structuredClone |  | V8 builtin |
| 19 | 0.5 | 1.9 | erModels | engine/src/rules/engagement.ts:76 | engine rules/geometry (shared; C1) |
| 20 | 0.5 | 0.7 | pxModelFromState | engine/src/rules/state-geometry.ts:16 | engine rules/geometry (shared; C1) |
| 21 | 0.5 | 1.0 | modelOc | engine/src/codex/space_marines/abilities-b.ts:320 | Z5 space marines |
| 22 | 0.5 | 0.8 | attachedUnitComponentIds | engine/src/data/loadout/stamping.ts:661 | engine data/weapons/damage (shared; C1) |
| 23 | 0.5 | 0.5 | toInt | engine/src/compat/strings.ts:131 | engine other |
| 24 | 0.5 | 0.5 | objectiveHostAreas | engine/src/geometry/objectives.ts:31 | engine rules/geometry (shared; C1) |
| 25 | 0.5 | 0.5 | playerDetachmentKeys | engine/src/data/army/army-detachments.ts:88 | engine data/weapons/damage (shared; C1) |

| owner | self % |
|---|---|
| engine rules/geometry (shared; C1) | 14.6 |
| engine data/weapons/damage (shared; C1) | 11.3 |
| AI other (AI1-4) | 10.5 |
| Node | 9.2 |
| engine core (C1) | 7.3 |
| Y1 missions/scoring | 6.0 |
| V8 GC | 5.4 |
| codex common (Z*) | 5.4 |
| Z5 space marines | 4.3 |
| engine other | 3.9 |
| Y4 shooting | 3.7 |
| Y3 movement | 3.1 |
| Y6 fight | 2.6 |
| Z4 custodes | 2.6 |
| Z1 orks | 2.5 |
| AI4 driver | 1.6 |
| Y5 charge | 1.0 |
| Z3b space wolves | 0.7 |
| AI1 shooting | 0.7 |
| setup (Y0/C1) | 0.7 |
| SIM | 0.6 |
| AI2 charge/fight | 0.6 |
| AI3 movement | 0.5 |
| V8 builtin | 0.5 |
| Y2 command | 0.3 |
| V8 | 0.2 |

Top inclusive (non-root, excluding the driver/sim loop frames above 60%):
| incl % | function | where | owner |
|---|---|---|---|
| 49.0 | process | engine/src/engine/windows/handler.ts:77 | engine core (C1) |
| 19.1 | #noWrites | ai/src/driver/loop.ts:156 | AI4 driver |
| 19.0 | (anonymous) | ai/src/driver/loop.ts:436 | AI4 driver |
| 18.9 | decide | ai/src/decide.ts:185 | AI other (AI1-4) |
| 18.9 | process | engine/src/phases/movement/index.ts:400 | Y3 movement |
| 16.5 | process | engine/src/phases/movement/index.ts:304 | Y3 movement |
| 15.5 | openStratagemWindows | engine/src/engine/windows/queue.ts:69 | engine core (C1) |
| 14.3 | processWindowQueue | engine/src/engine/windows/queue.ts:139 | engine core (C1) |
| 13.8 | completePhase | engine/src/core/phase-machine.ts:138 | engine core (C1) |
| 12.6 | executeAction | engine/src/phases/shooting/index.ts:56 | Y4 shooting |
| 12.4 | process | engine/src/phases/shooting/index.ts:39 | Y4 shooting |
| 11.8 | transitionToPhase | engine/src/core/phase-machine.ts:85 | engine core (C1) |
| 11.8 | process | engine/src/phases/shooting/phase.ts:834 | Y4 shooting |
| 11.6 | processActionWithWindows | engine/src/phases/shooting/phase.ts:846 | Y4 shooting |
| 11.3 | advanceToNextPhase | engine/src/core/phase-machine.ts:125 | engine core (C1) |
