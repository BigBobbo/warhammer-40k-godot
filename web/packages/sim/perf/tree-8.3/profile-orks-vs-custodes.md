total sampled 6.51 s (excluding 0.80 s of module loading / TS stripping)

| # | self % | incl % | function | where | owner |
|---|---|---|---|---|---|
| 1 | 5.5 | 5.5 | (garbage collector) |  | V8 GC |
| 2 | 2.4 | 2.6 | copy | engine/src/core/structured-clone.ts:50 | engine core (C1) |
| 3 | 2.0 | 2.0 | get | ai/src/gd.ts:12 | AI other (AI1-4) |
| 4 | 1.3 | 1.3 | cloneValue | engine/src/core/diff.ts:96 | engine core (C1) |
| 5 | 1.3 | 1.3 | segmentTruthyHitsPolygonEdgePx | engine/src/geometry/godot2d.ts:45 | engine rules/geometry (shared; C1) |
| 6 | 1.3 | 1.3 | reload | engine/src/phases/fight/runtime.ts:105 | Y6 fight |
| 7 | 1.1 | 1.1 | get | engine/src/effects/variant.ts:9 | engine data/weapons/damage (shared; C1) |
| 8 | 1.1 | 1.2 | flush | engine/src/phases/fight/runtime.ts:94 | Y6 fight |
| 9 | 1.0 | 1.1 | structuredClone | node:internal/worker/js_transferable:112 | Node |
| 10 | 0.9 | 1.0 | segmentIntersectsSegmentPx | engine/src/geometry/godot2d.ts:14 | engine rules/geometry (shared; C1) |
| 11 | 0.9 | 0.9 | pointInPrepared | engine/src/geometry/godot2d.ts:198 | engine rules/geometry (shared; C1) |
| 12 | 0.8 | 1.1 | circlesDistancePx | engine/src/rules/state-geometry.ts:109 | engine rules/geometry (shared; C1) |
| 13 | 0.8 | 0.9 | erModelOf | engine/src/rules/engagement.ts:135 | engine rules/geometry (shared; C1) |
| 14 | 0.7 | 1.2 | gdFormat | engine/src/compat/format.ts:302 | engine other |
| 15 | 0.7 | 0.7 | get | engine/src/missions/util.ts:19 | Y1 missions/scoring |
| 16 | 0.7 | 0.7 | registryKey | engine/src/stratagems/registry.ts:228 | engine data/weapons/damage (shared; C1) |
| 17 | 0.7 | 2.3 | erSet | engine/src/rules/engagement.ts:113 | engine rules/geometry (shared; C1) |
| 18 | 0.6 | 0.6 | tree | engine/src/core/structured-clone.ts:110 | engine core (C1) |
| 19 | 0.6 | 2.3 | pointInPiecePx | engine/src/geometry/terrain.ts:48 | engine rules/geometry (shared; C1) |
| 20 | 0.6 | 6.5 | gated | engine/src/codex/common.ts:511 | codex common (Z*) |
| 21 | 0.5 | 0.8 | modelInRangeOfHosts | engine/src/missions/objectiveRange.ts:57 | Y1 missions/scoring |
| 22 | 0.5 | 11.9 | selectMovementAction | ai/src/phases/movement.ts:155 | AI3 movement |
| 23 | 0.5 | 0.5 | has | engine/src/data/loadout/gd.ts:9 | engine data/weapons/damage (shared; C1) |
| 24 | 0.5 | 0.7 | attachedUnitTargetId | engine/src/rules/attached.ts:43 | engine rules/geometry (shared; C1) |
| 25 | 0.5 | 2.2 | any | engine/src/codex/hooks.ts:170 | codex common (Z*) |

| owner | self % |
|---|---|
| engine rules/geometry (shared; C1) | 17.9 |
| AI other (AI1-4) | 15.2 |
| engine core (C1) | 10.9 |
| engine data/weapons/damage (shared; C1) | 10.7 |
| V8 GC | 5.5 |
| Y1 missions/scoring | 5.2 |
| Y6 fight | 4.4 |
| codex common (Z*) | 4.0 |
| Z1 orks | 3.7 |
| engine other | 3.6 |
| Y3 movement | 3.3 |
| Z4 custodes | 3.2 |
| Y4 shooting | 3.0 |
| AI4 driver | 1.7 |
| Y5 charge | 1.2 |
| Node | 1.1 |
| AI3 movement | 1.0 |
| AI1 shooting | 0.8 |
| AI2 charge/fight | 0.8 |
| SIM | 0.7 |
| setup (Y0/C1) | 0.7 |
| Y2 command | 0.3 |
| V8 | 0.3 |
| Z5 space marines | 0.3 |
| V8 builtin | 0.2 |
| Z3b space wolves | 0.1 |

Top inclusive (non-root, excluding the driver/sim loop frames above 60%):
| incl % | function | where | owner |
|---|---|---|---|
| 56.8 | submit | ai/src/driver/loop.ts:230 | AI4 driver |
| 56.5 | dispatch | sim/src/run.ts:261 | SIM |
| 56.4 | send | sim/src/run.ts:181 | SIM |
| 56.2 | dispatch | engine/src/core/pipeline.ts:75 | engine core (C1) |
| 56.0 | dispatchRun | engine/src/core/pipeline.ts:84 | engine core (C1) |
| 43.2 | process | engine/src/engine/windows/handler.ts:78 | engine core (C1) |
| 25.7 | #noWrites | ai/src/driver/loop.ts:160 | AI4 driver |
| 25.6 | (anonymous) | ai/src/driver/loop.ts:463 | AI4 driver |
| 25.5 | decide | ai/src/decide.ts:187 | AI other (AI1-4) |
| 16.3 | process | engine/src/phases/movement/index.ts:432 | Y3 movement |
| 14.8 | process | engine/src/phases/movement/index.ts:310 | Y3 movement |
| 14.5 | openStratagemWindows | engine/src/engine/windows/queue.ts:70 | engine core (C1) |
| 13.8 | processWindowQueue | engine/src/engine/windows/queue.ts:140 | engine core (C1) |
| 13.7 | decideMovement | ai/src/phases/movement.ts:105 | AI3 movement |
| 13.7 | decide | ai/src/phases/movement-plugin.ts:66 | AI3 movement |
