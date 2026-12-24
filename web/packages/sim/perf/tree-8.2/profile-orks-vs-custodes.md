total sampled 8.37 s (excluding 0.72 s of module loading / TS stripping)

| # | self % | incl % | function | where | owner |
|---|---|---|---|---|---|
| 1 | 5.2 | 5.2 | (garbage collector) |  | V8 GC |
| 2 | 2.5 | 2.7 | copy | engine/src/core/structured-clone.ts:50 | engine core (C1) |
| 3 | 2.0 | 2.0 | get | ai/src/gd.ts:12 | AI other (AI1-4) |
| 4 | 1.9 | 1.9 | segmentIntersectsSegmentPx | engine/src/geometry/godot2d.ts:14 | engine rules/geometry (shared; C1) |
| 5 | 1.5 | 1.5 | cloneValue | engine/src/core/diff.ts:96 | engine core (C1) |
| 6 | 1.3 | 1.3 | reload | engine/src/phases/fight/runtime.ts:104 | Y6 fight |
| 7 | 1.2 | 1.3 | structuredClone | node:internal/worker/js_transferable:112 | Node |
| 8 | 1.2 | 1.2 | segmentTruthyHitsPolygonEdgePx | engine/src/geometry/godot2d.ts:45 | engine rules/geometry (shared; C1) |
| 9 | 1.0 | 1.0 | get | engine/src/effects/variant.ts:9 | engine data/weapons/damage (shared; C1) |
| 10 | 0.9 | 1.2 | flush | engine/src/phases/fight/runtime.ts:93 | Y6 fight |
| 11 | 0.8 | 0.9 | erModelOf | engine/src/rules/engagement.ts:135 | engine rules/geometry (shared; C1) |
| 12 | 0.7 | 1.0 | circlesDistancePx | engine/src/rules/state-geometry.ts:82 | engine rules/geometry (shared; C1) |
| 13 | 0.7 | 0.7 | get | engine/src/missions/util.ts:19 | Y1 missions/scoring |
| 14 | 0.7 | 2.1 | erSet | engine/src/rules/engagement.ts:113 | engine rules/geometry (shared; C1) |
| 15 | 0.7 | 0.7 | tree | engine/src/core/structured-clone.ts:110 | engine core (C1) |
| 16 | 0.7 | 0.7 | pointInPrepared | engine/src/geometry/godot2d.ts:197 | engine rules/geometry (shared; C1) |
| 17 | 0.6 | 6.1 | gated | engine/src/codex/common.ts:511 | codex common (Z*) |
| 18 | 0.6 | 0.7 | attachedUnitTargetId | engine/src/rules/attached.ts:43 | engine rules/geometry (shared; C1) |
| 19 | 0.6 | 0.6 | closestEdgePointPx | engine/src/geometry/bases.ts:150 | engine rules/geometry (shared; C1) |
| 20 | 0.6 | 0.6 | objectiveHostAreas | engine/src/geometry/objectives.ts:31 | engine rules/geometry (shared; C1) |
| 21 | 0.5 | 1.0 | gdFormat | engine/src/compat/format.ts:302 | engine other |
| 22 | 0.5 | 0.5 | (anonymous) | engine/src/geometry/terrain.ts:72 | engine rules/geometry (shared; C1) |
| 23 | 0.5 | 0.5 | profileSig | engine/src/weapons/catalog.ts:96 | engine data/weapons/damage (shared; C1) |
| 24 | 0.5 | 0.7 | getUnitCentroid | ai/src/eval/damage.ts:76 | AI other (AI1-4) |
| 25 | 0.5 | 0.5 | has | engine/src/data/loadout/gd.ts:9 | engine data/weapons/damage (shared; C1) |

| owner | self % |
|---|---|
| engine rules/geometry (shared; C1) | 19.5 |
| AI other (AI1-4) | 15.1 |
| engine core (C1) | 11.5 |
| engine data/weapons/damage (shared; C1) | 9.8 |
| V8 GC | 5.2 |
| Y1 missions/scoring | 5.2 |
| Y6 fight | 4.3 |
| codex common (Z*) | 3.8 |
| Y3 movement | 3.5 |
| Z4 custodes | 3.2 |
| Z1 orks | 3.2 |
| engine other | 3.1 |
| Y4 shooting | 3.1 |
| AI4 driver | 2.1 |
| Y5 charge | 1.4 |
| Node | 1.3 |
| AI3 movement | 0.9 |
| setup (Y0/C1) | 0.7 |
| AI1 shooting | 0.6 |
| AI2 charge/fight | 0.6 |
| SIM | 0.6 |
| Z5 space marines | 0.5 |
| Y2 command | 0.4 |
| V8 | 0.2 |
| V8 builtin | 0.1 |
| Z3b space wolves | 0.1 |
| SIM (whatif) | 0.0 |

Top inclusive (non-root, excluding the driver/sim loop frames above 60%):
| incl % | function | where | owner |
|---|---|---|---|
| 56.5 | submit | ai/src/driver/loop.ts:230 | AI4 driver |
| 56.1 | dispatch | sim/src/run.ts:261 | SIM |
| 56.1 | send | sim/src/run.ts:181 | SIM |
| 55.9 | dispatch | engine/src/core/pipeline.ts:75 | engine core (C1) |
| 55.6 | dispatchRun | engine/src/core/pipeline.ts:84 | engine core (C1) |
| 43.6 | process | engine/src/engine/windows/handler.ts:78 | engine core (C1) |
| 25.9 | #noWrites | ai/src/driver/loop.ts:160 | AI4 driver |
| 25.8 | (anonymous) | ai/src/driver/loop.ts:460 | AI4 driver |
| 25.6 | decide | ai/src/decide.ts:187 | AI other (AI1-4) |
| 16.0 | process | engine/src/phases/movement/index.ts:432 | Y3 movement |
| 14.6 | process | engine/src/phases/movement/index.ts:310 | Y3 movement |
| 14.2 | openStratagemWindows | engine/src/engine/windows/queue.ts:70 | engine core (C1) |
| 13.4 | decide | ai/src/phases/movement-plugin.ts:66 | AI3 movement |
| 13.3 | decideMovement | ai/src/phases/movement.ts:105 | AI3 movement |
| 13.3 | processWindowQueue | engine/src/engine/windows/queue.ts:140 | engine core (C1) |
