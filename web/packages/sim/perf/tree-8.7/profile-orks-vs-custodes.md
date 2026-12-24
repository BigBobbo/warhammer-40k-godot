total sampled 10.14 s (excluding 1.11 s of module loading / TS stripping)

| # | self % | incl % | function | where | owner |
|---|---|---|---|---|---|
| 1 | 4.2 | 4.2 | (garbage collector) |  | V8 GC |
| 2 | 2.5 | 2.8 | copy | engine/src/core/structured-clone.ts:50 | engine core (C1) |
| 3 | 2.4 | 2.4 | segmentTruthyHitsPolygonEdgePx | engine/src/geometry/godot2d.ts:45 | engine rules/geometry (shared; C1) |
| 4 | 2.1 | 2.1 | get | ai/src/gd.ts:12 | AI other (AI1-4) |
| 5 | 1.6 | 1.6 | reload | engine/src/phases/fight/runtime.ts:105 | Y6 fight |
| 6 | 1.3 | 1.4 | structuredClone | node:internal/worker/js_transferable:112 | Node |
| 7 | 1.3 | 1.3 | get | engine/src/effects/variant.ts:9 | engine data/weapons/damage (shared; C1) |
| 8 | 1.3 | 1.5 | flush | engine/src/phases/fight/runtime.ts:94 | Y6 fight |
| 9 | 1.0 | 1.0 | get | engine/src/missions/util.ts:21 | Y1 missions/scoring |
| 10 | 1.0 | 1.0 | pointInPrepared | engine/src/geometry/godot2d.ts:203 | engine rules/geometry (shared; C1) |
| 11 | 0.9 | 0.9 | registryKey | engine/src/stratagems/registry.ts:228 | engine data/weapons/damage (shared; C1) |
| 12 | 0.9 | 1.0 | erModelOf | engine/src/rules/engagement.ts:135 | engine rules/geometry (shared; C1) |
| 13 | 0.9 | 0.9 | attachedUnitTargetId | engine/src/rules/attached.ts:43 | engine rules/geometry (shared; C1) |
| 14 | 0.8 | 0.8 | cloneValue | engine/src/core/diff.ts:96 | engine core (C1) |
| 15 | 0.7 | 0.8 | segmentMissesPolygonPx | engine/src/geometry/godot2d.ts:310 | engine rules/geometry (shared; C1) |
| 16 | 0.7 | 2.3 | erSet | engine/src/rules/engagement.ts:113 | engine rules/geometry (shared; C1) |
| 17 | 0.7 | 1.0 | circlesDistancePx | engine/src/rules/state-geometry.ts:109 | engine rules/geometry (shared; C1) |
| 18 | 0.7 | 1.0 | isPointInPolygonPx | engine/src/geometry/godot2d.ts:81 | engine rules/geometry (shared; C1) |
| 19 | 0.6 | 0.6 | tree | engine/src/core/structured-clone.ts:110 | engine core (C1) |
| 20 | 0.6 | 1.1 | gdFormat | engine/src/compat/format.ts:302 | engine other |
| 21 | 0.6 | 3.1 | erSetOn | engine/src/rules/engagement.ts:97 | engine rules/geometry (shared; C1) |
| 22 | 0.6 | 0.8 | geomModel | engine/src/missions/util.ts:101 | Y1 missions/scoring |
| 23 | 0.6 | 13.8 | selectMovementAction | ai/src/phases/movement.ts:155 | AI3 movement |
| 24 | 0.6 | 2.8 | assignUnitsToObjectives | ai/src/eval/assignment.ts:628 | AI other (AI1-4) |
| 25 | 0.5 | 2.0 | pathBlockedByTerrain | ai/src/move/compute.ts:826 | AI other (AI1-4) |

| owner | self % |
|---|---|
| engine rules/geometry (shared; C1) | 22.4 |
| AI other (AI1-4) | 15.5 |
| engine core (C1) | 10.9 |
| engine data/weapons/damage (shared; C1) | 9.3 |
| Y1 missions/scoring | 5.0 |
| Y6 fight | 4.5 |
| V8 GC | 4.2 |
| codex common (Z*) | 3.7 |
| Y3 movement | 3.4 |
| engine other | 3.3 |
| Z1 orks | 3.1 |
| Y4 shooting | 3.1 |
| Z4 custodes | 2.9 |
| AI4 driver | 1.6 |
| Node | 1.4 |
| Y5 charge | 1.4 |
| AI3 movement | 0.9 |
| AI1 shooting | 0.7 |
| AI2 charge/fight | 0.6 |
| SIM | 0.5 |
| Z5 space marines | 0.4 |
| Y2 command | 0.4 |
| setup (Y0/C1) | 0.3 |
| V8 | 0.2 |
| Z3b space wolves | 0.2 |
| V8 builtin | 0.1 |
| SIM (whatif) | 0.0 |

Top inclusive (non-root, excluding the driver/sim loop frames above 60%):
| incl % | function | where | owner |
|---|---|---|---|
| 56.8 | submit | ai/src/driver/loop.ts:230 | AI4 driver |
| 56.2 | dispatch | sim/src/run.ts:261 | SIM |
| 56.1 | send | sim/src/run.ts:181 | SIM |
| 56.0 | dispatch | engine/src/core/pipeline.ts:75 | engine core (C1) |
| 55.7 | dispatchRun | engine/src/core/pipeline.ts:84 | engine core (C1) |
| 44.1 | process | engine/src/engine/windows/handler.ts:81 | engine core (C1) |
| 26.8 | #noWrites | ai/src/driver/loop.ts:160 | AI4 driver |
| 26.6 | (anonymous) | ai/src/driver/loop.ts:463 | AI4 driver |
| 26.5 | decide | ai/src/decide.ts:187 | AI other (AI1-4) |
| 17.0 | process | engine/src/phases/movement/index.ts:432 | Y3 movement |
| 15.9 | process | engine/src/phases/movement/index.ts:310 | Y3 movement |
| 15.4 | decideMovement | ai/src/phases/movement.ts:105 | AI3 movement |
| 15.4 | decide | ai/src/phases/movement-plugin.ts:66 | AI3 movement |
| 15.3 | openStratagemWindows | engine/src/engine/windows/queue.ts:70 | engine core (C1) |
| 14.6 | processWindowQueue | engine/src/engine/windows/queue.ts:140 | engine core (C1) |
