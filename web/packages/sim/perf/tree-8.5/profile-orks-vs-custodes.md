total sampled 5.70 s (excluding 0.68 s of module loading / TS stripping)

| # | self % | incl % | function | where | owner |
|---|---|---|---|---|---|
| 1 | 5.0 | 5.0 | (garbage collector) |  | V8 GC |
| 2 | 2.4 | 2.6 | copy | engine/src/core/structured-clone.ts:50 | engine core (C1) |
| 3 | 1.8 | 1.8 | get | ai/src/gd.ts:12 | AI other (AI1-4) |
| 4 | 1.3 | 1.3 | segmentIntersectsSegmentPx | engine/src/geometry/godot2d.ts:14 | engine rules/geometry (shared; C1) |
| 5 | 1.2 | 1.2 | segmentTruthyHitsPolygonEdgePx | engine/src/geometry/godot2d.ts:45 | engine rules/geometry (shared; C1) |
| 6 | 1.2 | 1.4 | structuredClone | node:internal/worker/js_transferable:112 | Node |
| 7 | 1.2 | 1.2 | reload | engine/src/phases/fight/runtime.ts:105 | Y6 fight |
| 8 | 1.1 | 1.1 | get | engine/src/effects/variant.ts:9 | engine data/weapons/damage (shared; C1) |
| 9 | 1.0 | 1.0 | get | engine/src/missions/util.ts:19 | Y1 missions/scoring |
| 10 | 0.9 | 1.0 | attachedUnitTargetId | engine/src/rules/attached.ts:43 | engine rules/geometry (shared; C1) |
| 11 | 0.9 | 1.0 | flush | engine/src/phases/fight/runtime.ts:94 | Y6 fight |
| 12 | 0.8 | 0.8 | cloneValue | engine/src/core/diff.ts:96 | engine core (C1) |
| 13 | 0.7 | 6.5 | gated | engine/src/codex/common.ts:559 | codex common (Z*) |
| 14 | 0.7 | 1.2 | circlesDistancePx | engine/src/rules/state-geometry.ts:109 | engine rules/geometry (shared; C1) |
| 15 | 0.7 | 0.7 | pointInPrepared | engine/src/geometry/godot2d.ts:198 | engine rules/geometry (shared; C1) |
| 16 | 0.7 | 0.7 | registryKey | engine/src/stratagems/registry.ts:228 | engine data/weapons/damage (shared; C1) |
| 17 | 0.6 | 2.2 | pointInPiecePx | engine/src/geometry/terrain.ts:48 | engine rules/geometry (shared; C1) |
| 18 | 0.6 | 1.4 | gdFormat | engine/src/compat/format.ts:302 | engine other |
| 19 | 0.6 | 1.9 | erSet | engine/src/rules/engagement.ts:113 | engine rules/geometry (shared; C1) |
| 20 | 0.6 | 0.9 | modelInRangeOfHosts | engine/src/missions/objectiveRange.ts:57 | Y1 missions/scoring |
| 21 | 0.6 | 0.7 | erModelOf | engine/src/rules/engagement.ts:135 | engine rules/geometry (shared; C1) |
| 22 | 0.5 | 0.5 | tree | engine/src/core/structured-clone.ts:110 | engine core (C1) |
| 23 | 0.5 | 0.6 | terrainPiecesFromPx | engine/src/missions/util.ts:129 | Y1 missions/scoring |
| 24 | 0.5 | 12.3 | selectMovementAction | ai/src/phases/movement.ts:155 | AI3 movement |
| 25 | 0.5 | 0.5 | has | engine/src/data/loadout/gd.ts:9 | engine data/weapons/damage (shared; C1) |

| owner | self % |
|---|---|
| engine rules/geometry (shared; C1) | 18.4 |
| AI other (AI1-4) | 15.5 |
| engine core (C1) | 11.4 |
| engine data/weapons/damage (shared; C1) | 9.4 |
| Y1 missions/scoring | 5.5 |
| V8 GC | 5.0 |
| Y6 fight | 4.3 |
| engine other | 4.0 |
| codex common (Z*) | 3.9 |
| Z1 orks | 3.5 |
| Z4 custodes | 3.3 |
| Y3 movement | 3.1 |
| Y4 shooting | 2.7 |
| AI4 driver | 2.1 |
| Node | 1.3 |
| Y5 charge | 1.3 |
| SIM | 1.0 |
| AI3 movement | 0.8 |
| AI1 shooting | 0.7 |
| AI2 charge/fight | 0.7 |
| setup (Y0/C1) | 0.6 |
| Z5 space marines | 0.5 |
| Y2 command | 0.4 |
| V8 | 0.3 |
| V8 builtin | 0.2 |
| Z3b space wolves | 0.2 |
| SIM (whatif) | 0.0 |

Top inclusive (non-root, excluding the driver/sim loop frames above 60%):
| incl % | function | where | owner |
|---|---|---|---|
| 56.8 | submit | ai/src/driver/loop.ts:230 | AI4 driver |
| 56.3 | dispatch | sim/src/run.ts:261 | SIM |
| 56.0 | send | sim/src/run.ts:181 | SIM |
| 55.8 | dispatch | engine/src/core/pipeline.ts:75 | engine core (C1) |
| 55.5 | dispatchRun | engine/src/core/pipeline.ts:84 | engine core (C1) |
| 43.5 | process | engine/src/engine/windows/handler.ts:78 | engine core (C1) |
| 26.1 | #noWrites | ai/src/driver/loop.ts:160 | AI4 driver |
| 25.9 | (anonymous) | ai/src/driver/loop.ts:463 | AI4 driver |
| 25.7 | decide | ai/src/decide.ts:187 | AI other (AI1-4) |
| 15.6 | process | engine/src/phases/movement/index.ts:432 | Y3 movement |
| 14.2 | process | engine/src/phases/movement/index.ts:310 | Y3 movement |
| 14.1 | decide | ai/src/phases/movement-plugin.ts:66 | AI3 movement |
| 14.1 | decideMovement | ai/src/phases/movement.ts:105 | AI3 movement |
| 13.8 | openStratagemWindows | engine/src/engine/windows/queue.ts:70 | engine core (C1) |
| 12.8 | processWindowQueue | engine/src/engine/windows/queue.ts:140 | engine core (C1) |
