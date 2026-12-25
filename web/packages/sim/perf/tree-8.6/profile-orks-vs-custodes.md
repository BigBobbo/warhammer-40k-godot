total sampled 7.43 s (excluding 0.84 s of module loading / TS stripping)

| # | self % | incl % | function | where | owner |
|---|---|---|---|---|---|
| 1 | 4.7 | 4.7 | (garbage collector) |  | V8 GC |
| 2 | 2.7 | 3.0 | copy | engine/src/core/structured-clone.ts:50 | engine core (C1) |
| 3 | 2.0 | 2.0 | get | ai/src/gd.ts:12 | AI other (AI1-4) |
| 4 | 1.7 | 1.7 | segmentTruthyHitsPolygonEdgePx | engine/src/geometry/godot2d.ts:45 | engine rules/geometry (shared; C1) |
| 5 | 1.3 | 1.3 | segmentIntersectsSegmentPx | engine/src/geometry/godot2d.ts:14 | engine rules/geometry (shared; C1) |
| 6 | 1.2 | 1.3 | structuredClone | node:internal/worker/js_transferable:112 | Node |
| 7 | 1.2 | 1.2 | reload | engine/src/phases/fight/runtime.ts:105 | Y6 fight |
| 8 | 1.2 | 1.3 | flush | engine/src/phases/fight/runtime.ts:94 | Y6 fight |
| 9 | 1.1 | 1.1 | get | engine/src/effects/variant.ts:9 | engine data/weapons/damage (shared; C1) |
| 10 | 1.1 | 1.1 | get | engine/src/missions/util.ts:21 | Y1 missions/scoring |
| 11 | 0.9 | 0.9 | cloneValue | engine/src/core/diff.ts:96 | engine core (C1) |
| 12 | 0.9 | 0.9 | erModelOf | engine/src/rules/engagement.ts:135 | engine rules/geometry (shared; C1) |
| 13 | 0.9 | 2.4 | erSet | engine/src/rules/engagement.ts:113 | engine rules/geometry (shared; C1) |
| 14 | 0.8 | 1.2 | gdFormat | engine/src/compat/format.ts:302 | engine other |
| 15 | 0.7 | 1.9 | isPointInPolygonPx | engine/src/geometry/godot2d.ts:81 | engine rules/geometry (shared; C1) |
| 16 | 0.7 | 1.1 | circlesDistancePx | engine/src/rules/state-geometry.ts:109 | engine rules/geometry (shared; C1) |
| 17 | 0.7 | 0.9 | attachedUnitTargetId | engine/src/rules/attached.ts:43 | engine rules/geometry (shared; C1) |
| 18 | 0.6 | 13.4 | selectMovementAction | ai/src/phases/movement.ts:155 | AI3 movement |
| 19 | 0.6 | 0.6 | tree | engine/src/core/structured-clone.ts:110 | engine core (C1) |
| 20 | 0.5 | 0.5 | registryKey | engine/src/stratagems/registry.ts:228 | engine data/weapons/damage (shared; C1) |
| 21 | 0.5 | 0.5 | has | engine/src/data/loadout/gd.ts:9 | engine data/weapons/damage (shared; C1) |
| 22 | 0.5 | 5.5 | gated | engine/src/codex/common.ts:559 | codex common (Z*) |
| 23 | 0.5 | 0.5 | segmentMissesPolygonPx | engine/src/geometry/godot2d.ts:310 | engine rules/geometry (shared; C1) |
| 24 | 0.5 | 7.1 | getAllWindowOffers | engine/src/stratagems/offers.ts:115 | engine data/weapons/damage (shared; C1) |
| 25 | 0.5 | 0.5 | geomModel | engine/src/missions/util.ts:101 | Y1 missions/scoring |

| owner | self % |
|---|---|
| engine rules/geometry (shared; C1) | 20.6 |
| AI other (AI1-4) | 15.1 |
| engine core (C1) | 10.9 |
| engine data/weapons/damage (shared; C1) | 9.5 |
| Y1 missions/scoring | 5.1 |
| V8 GC | 4.7 |
| Y6 fight | 4.4 |
| engine other | 3.5 |
| codex common (Z*) | 3.5 |
| Y4 shooting | 3.5 |
| Y3 movement | 3.4 |
| Z1 orks | 3.0 |
| Z4 custodes | 2.9 |
| AI4 driver | 1.8 |
| Y5 charge | 1.5 |
| Node | 1.3 |
| AI3 movement | 1.0 |
| setup (Y0/C1) | 0.7 |
| AI2 charge/fight | 0.7 |
| AI1 shooting | 0.7 |
| SIM | 0.6 |
| Z5 space marines | 0.5 |
| Y2 command | 0.4 |
| V8 | 0.3 |
| V8 builtin | 0.2 |
| Z3b space wolves | 0.1 |
| SIM (whatif) | 0.0 |

Top inclusive (non-root, excluding the driver/sim loop frames above 60%):
| incl % | function | where | owner |
|---|---|---|---|
| 56.7 | submit | ai/src/driver/loop.ts:230 | AI4 driver |
| 56.3 | dispatch | sim/src/run.ts:261 | SIM |
| 56.1 | send | sim/src/run.ts:181 | SIM |
| 56.0 | dispatch | engine/src/core/pipeline.ts:75 | engine core (C1) |
| 55.8 | dispatchRun | engine/src/core/pipeline.ts:84 | engine core (C1) |
| 43.9 | process | engine/src/engine/windows/handler.ts:81 | engine core (C1) |
| 26.8 | #noWrites | ai/src/driver/loop.ts:160 | AI4 driver |
| 26.6 | (anonymous) | ai/src/driver/loop.ts:463 | AI4 driver |
| 26.4 | decide | ai/src/decide.ts:187 | AI other (AI1-4) |
| 16.3 | process | engine/src/phases/movement/index.ts:432 | Y3 movement |
| 15.0 | decide | ai/src/phases/movement-plugin.ts:66 | AI3 movement |
| 15.0 | decideMovement | ai/src/phases/movement.ts:105 | AI3 movement |
| 14.8 | process | engine/src/phases/movement/index.ts:310 | Y3 movement |
| 14.0 | openStratagemWindows | engine/src/engine/windows/queue.ts:70 | engine core (C1) |
| 13.4 | selectMovementAction | ai/src/phases/movement.ts:155 | AI3 movement |
