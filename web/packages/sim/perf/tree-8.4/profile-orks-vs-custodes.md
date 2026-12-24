total sampled 6.13 s (excluding 0.62 s of module loading / TS stripping)

| # | self % | incl % | function | where | owner |
|---|---|---|---|---|---|
| 1 | 5.2 | 5.2 | (garbage collector) |  | V8 GC |
| 2 | 2.5 | 2.7 | copy | engine/src/core/structured-clone.ts:50 | engine core (C1) |
| 3 | 2.0 | 2.0 | get | ai/src/gd.ts:12 | AI other (AI1-4) |
| 4 | 1.3 | 1.3 | segmentTruthyHitsPolygonEdgePx | engine/src/geometry/godot2d.ts:45 | engine rules/geometry (shared; C1) |
| 5 | 1.2 | 1.2 | reload | engine/src/phases/fight/runtime.ts:105 | Y6 fight |
| 6 | 1.1 | 1.3 | flush | engine/src/phases/fight/runtime.ts:94 | Y6 fight |
| 7 | 1.1 | 1.1 | segmentIntersectsSegmentPx | engine/src/geometry/godot2d.ts:14 | engine rules/geometry (shared; C1) |
| 8 | 1.0 | 1.2 | structuredClone | node:internal/worker/js_transferable:112 | Node |
| 9 | 1.0 | 1.1 | attachedUnitTargetId | engine/src/rules/attached.ts:43 | engine rules/geometry (shared; C1) |
| 10 | 0.9 | 0.9 | get | engine/src/effects/variant.ts:9 | engine data/weapons/damage (shared; C1) |
| 11 | 0.8 | 2.2 | erSet | engine/src/rules/engagement.ts:113 | engine rules/geometry (shared; C1) |
| 12 | 0.8 | 0.9 | erModelOf | engine/src/rules/engagement.ts:135 | engine rules/geometry (shared; C1) |
| 13 | 0.8 | 0.8 | pointInPrepared | engine/src/geometry/godot2d.ts:198 | engine rules/geometry (shared; C1) |
| 14 | 0.7 | 0.7 | cloneValue | engine/src/core/diff.ts:96 | engine core (C1) |
| 15 | 0.7 | 2.4 | pointInPiecePx | engine/src/geometry/terrain.ts:48 | engine rules/geometry (shared; C1) |
| 16 | 0.7 | 0.7 | registryKey | engine/src/stratagems/registry.ts:228 | engine data/weapons/damage (shared; C1) |
| 17 | 0.7 | 0.7 | tree | engine/src/core/structured-clone.ts:110 | engine core (C1) |
| 18 | 0.6 | 6.6 | gated | engine/src/codex/common.ts:559 | codex common (Z*) |
| 19 | 0.6 | 1.0 | circlesDistancePx | engine/src/rules/state-geometry.ts:109 | engine rules/geometry (shared; C1) |
| 20 | 0.6 | 0.6 | get | engine/src/missions/util.ts:19 | Y1 missions/scoring |
| 21 | 0.6 | 0.7 | boardWeaponFor | engine/src/weapons/catalog.ts:236 | engine data/weapons/damage (shared; C1) |
| 22 | 0.5 | 0.5 | clone | engine/src/phases/base.ts:99 | engine other |
| 23 | 0.5 | 0.8 | modelInRangeOfHosts | engine/src/missions/objectiveRange.ts:57 | Y1 missions/scoring |
| 24 | 0.5 | 1.3 | gdFormat | engine/src/compat/format.ts:302 | engine other |
| 25 | 0.5 | 0.6 | geomModel | engine/src/missions/util.ts:99 | Y1 missions/scoring |

| owner | self % |
|---|---|
| engine rules/geometry (shared; C1) | 19.0 |
| AI other (AI1-4) | 14.6 |
| engine core (C1) | 11.3 |
| engine data/weapons/damage (shared; C1) | 9.4 |
| V8 GC | 5.2 |
| Y1 missions/scoring | 4.7 |
| Y6 fight | 4.4 |
| Y3 movement | 4.1 |
| engine other | 4.1 |
| codex common (Z*) | 3.8 |
| Z1 orks | 3.3 |
| Z4 custodes | 3.1 |
| Y4 shooting | 3.1 |
| AI4 driver | 1.8 |
| Y5 charge | 1.5 |
| Node | 1.1 |
| AI2 charge/fight | 0.9 |
| AI3 movement | 0.8 |
| AI1 shooting | 0.7 |
| setup (Y0/C1) | 0.7 |
| SIM | 0.6 |
| Z5 space marines | 0.5 |
| V8 | 0.4 |
| Y2 command | 0.4 |
| V8 builtin | 0.2 |
| Z3b space wolves | 0.1 |
| SIM (whatif) | 0.0 |

Top inclusive (non-root, excluding the driver/sim loop frames above 60%):
| incl % | function | where | owner |
|---|---|---|---|
| 56.6 | submit | ai/src/driver/loop.ts:230 | AI4 driver |
| 56.2 | dispatch | sim/src/run.ts:261 | SIM |
| 56.0 | send | sim/src/run.ts:181 | SIM |
| 55.9 | dispatch | engine/src/core/pipeline.ts:75 | engine core (C1) |
| 55.7 | dispatchRun | engine/src/core/pipeline.ts:84 | engine core (C1) |
| 43.6 | process | engine/src/engine/windows/handler.ts:78 | engine core (C1) |
| 25.6 | #noWrites | ai/src/driver/loop.ts:160 | AI4 driver |
| 25.4 | (anonymous) | ai/src/driver/loop.ts:463 | AI4 driver |
| 25.2 | decide | ai/src/decide.ts:187 | AI other (AI1-4) |
| 16.0 | process | engine/src/phases/movement/index.ts:432 | Y3 movement |
| 14.5 | process | engine/src/phases/movement/index.ts:310 | Y3 movement |
| 14.0 | decide | ai/src/phases/movement-plugin.ts:66 | AI3 movement |
| 14.0 | decideMovement | ai/src/phases/movement.ts:105 | AI3 movement |
| 13.5 | openStratagemWindows | engine/src/engine/windows/queue.ts:70 | engine core (C1) |
| 12.9 | processWindowQueue | engine/src/engine/windows/queue.ts:140 | engine core (C1) |
