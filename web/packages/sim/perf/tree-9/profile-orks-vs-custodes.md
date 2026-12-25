total sampled 8.40 s (excluding 1.01 s of module loading / TS stripping)

| # | self % | incl % | function | where | owner |
|---|---|---|---|---|---|
| 1 | 5.0 | 5.0 | (garbage collector) |  | V8 GC |
| 2 | 2.5 | 2.5 | segmentTruthyHitsPolygonEdgePx | engine/src/geometry/godot2d.ts:45 | engine rules/geometry (shared; C1) |
| 3 | 2.3 | 2.5 | copy | engine/src/core/structured-clone.ts:50 | engine core (C1) |
| 4 | 2.0 | 2.0 | get | ai/src/gd.ts:12 | AI other (AI1-4) |
| 5 | 1.5 | 1.5 | reload | engine/src/phases/fight/runtime.ts:105 | Y6 fight |
| 6 | 1.3 | 1.3 | cloneValue | engine/src/core/diff.ts:96 | engine core (C1) |
| 7 | 1.2 | 1.2 | get | engine/src/effects/variant.ts:9 | engine data/weapons/damage (shared; C1) |
| 8 | 1.2 | 1.3 | flush | engine/src/phases/fight/runtime.ts:94 | Y6 fight |
| 9 | 0.9 | 0.9 | pointInPrepared | engine/src/geometry/godot2d.ts:203 | engine rules/geometry (shared; C1) |
| 10 | 0.8 | 2.4 | erSet | engine/src/rules/engagement.ts:113 | engine rules/geometry (shared; C1) |
| 11 | 0.8 | 0.9 | structuredClone | node:internal/worker/js_transferable:112 | Node |
| 12 | 0.7 | 1.3 | gdFormat | engine/src/compat/format.ts:302 | engine other |
| 13 | 0.7 | 0.8 | erModelOf | engine/src/rules/engagement.ts:135 | engine rules/geometry (shared; C1) |
| 14 | 0.7 | 1.0 | circlesDistancePx | engine/src/rules/state-geometry.ts:109 | engine rules/geometry (shared; C1) |
| 15 | 0.7 | 0.7 | registryKey | engine/src/stratagems/registry.ts:228 | engine data/weapons/damage (shared; C1) |
| 16 | 0.6 | 0.8 | attachedUnitTargetId | engine/src/rules/attached.ts:43 | engine rules/geometry (shared; C1) |
| 17 | 0.6 | 0.6 | tree | engine/src/core/structured-clone.ts:110 | engine core (C1) |
| 18 | 0.6 | 0.6 | segmentMissesPolygonPx | engine/src/geometry/godot2d.ts:310 | engine rules/geometry (shared; C1) |
| 19 | 0.6 | 6.0 | gated | engine/src/codex/common.ts:515 | codex common (Z*) |
| 20 | 0.6 | 0.6 | get | engine/src/missions/util.ts:20 | Y1 missions/scoring |
| 21 | 0.6 | 0.6 | segmentIntersectsSegmentPx | engine/src/geometry/godot2d.ts:14 | engine rules/geometry (shared; C1) |
| 22 | 0.5 | 0.5 | pieceLinesMayHit | engine/src/rules/visibility.ts:336 | engine rules/geometry (shared; C1) |
| 23 | 0.5 | 0.6 | eqNorm | engine/src/core/json-text-equal.ts:24 | engine core (C1) |
| 24 | 0.5 | 0.5 | modelKeyPart | engine/src/rules/visibility.ts:620 | engine rules/geometry (shared; C1) |
| 25 | 0.5 | 13.2 | selectMovementAction | ai/src/phases/movement.ts:155 | AI3 movement |

| owner | self % |
|---|---|
| engine rules/geometry (shared; C1) | 21.1 |
| AI other (AI1-4) | 15.1 |
| engine core (C1) | 11.2 |
| engine data/weapons/damage (shared; C1) | 10.2 |
| V8 GC | 5.0 |
| Y6 fight | 4.6 |
| Y1 missions/scoring | 4.5 |
| codex common (Z*) | 4.1 |
| engine other | 3.5 |
| Y3 movement | 3.1 |
| Z1 orks | 3.0 |
| Z4 custodes | 2.8 |
| Y4 shooting | 2.7 |
| Y5 charge | 1.6 |
| AI4 driver | 1.4 |
| AI3 movement | 0.9 |
| Node | 0.9 |
| SIM | 0.8 |
| AI2 charge/fight | 0.8 |
| AI1 shooting | 0.6 |
| Z5 space marines | 0.6 |
| setup (Y0/C1) | 0.4 |
| Y2 command | 0.4 |
| V8 | 0.3 |
| V8 builtin | 0.2 |
| Z3b space wolves | 0.1 |

Top inclusive (non-root, excluding the driver/sim loop frames above 60%):
| incl % | function | where | owner |
|---|---|---|---|
| 56.5 | submit | ai/src/driver/loop.ts:237 | AI4 driver |
| 56.1 | withGameLogSink | engine/src/core/game-log.ts:20 | engine core (C1) |
| 56.1 | dispatch | sim/src/run.ts:261 | SIM |
| 55.9 | send | sim/src/run.ts:181 | SIM |
| 55.8 | dispatch | engine/src/core/pipeline.ts:76 | engine core (C1) |
| 55.6 | dispatchRun | engine/src/core/pipeline.ts:85 | engine core (C1) |
| 55.3 | (anonymous) | engine/src/core/pipeline.ts:88 | engine core (C1) |
| 44.5 | process | engine/src/engine/windows/handler.ts:81 | engine core (C1) |
| 26.1 | #noWrites | ai/src/driver/loop.ts:160 | AI4 driver |
| 26.0 | (anonymous) | ai/src/driver/loop.ts:481 | AI4 driver |
| 25.9 | decide | ai/src/decide.ts:187 | AI other (AI1-4) |
| 16.8 | process | engine/src/phases/movement/index.ts:432 | Y3 movement |
| 15.9 | process | engine/src/phases/movement/index.ts:310 | Y3 movement |
| 15.1 | decide | ai/src/phases/movement-plugin.ts:66 | AI3 movement |
| 15.1 | decideMovement | ai/src/phases/movement.ts:105 | AI3 movement |
