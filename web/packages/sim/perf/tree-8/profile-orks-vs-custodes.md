total sampled 7.71 s (excluding 0.65 s of module loading / TS stripping)

| # | self % | incl % | function | where | owner |
|---|---|---|---|---|---|
| 1 | 5.6 | 5.6 | (garbage collector) |  | V8 GC |
| 2 | 2.7 | 2.7 | segmentIntersectsSegmentPx | engine/src/geometry/godot2d.ts:14 | engine rules/geometry (shared; C1) |
| 3 | 2.4 | 2.5 | structuredClone | node:internal/worker/js_transferable:112 | Node |
| 4 | 1.7 | 1.7 | get | ai/src/gd.ts:12 | AI other (AI1-4) |
| 5 | 1.4 | 1.5 | copy | engine/src/core/structured-clone.ts:50 | engine core (C1) |
| 6 | 1.3 | 1.3 | cloneValue | engine/src/core/diff.ts:96 | engine core (C1) |
| 7 | 1.1 | 1.1 | segmentTruthyHitsPolygonEdgePx | engine/src/geometry/godot2d.ts:45 | engine rules/geometry (shared; C1) |
| 8 | 1.0 | 1.0 | reload | engine/src/phases/fight/runtime.ts:101 | Y6 fight |
| 9 | 0.9 | 0.9 | get | engine/src/effects/variant.ts:9 | engine data/weapons/damage (shared; C1) |
| 10 | 0.9 | 1.3 | flush | engine/src/phases/fight/runtime.ts:90 | Y6 fight |
| 11 | 0.9 | 0.9 | get | engine/src/missions/util.ts:19 | Y1 missions/scoring |
| 12 | 0.8 | 0.9 | erModelOf | engine/src/rules/engagement.ts:135 | engine rules/geometry (shared; C1) |
| 13 | 0.8 | 0.9 | attachedUnitTargetId | engine/src/rules/attached.ts:43 | engine rules/geometry (shared; C1) |
| 14 | 0.7 | 0.7 | pt | engine/src/phases/setup/placement.ts:90 | setup (Y0/C1) |
| 15 | 0.7 | 1.2 | gdFormat | engine/src/compat/format.ts:302 | engine other |
| 16 | 0.7 | 1.1 | circlesDistancePx | engine/src/rules/state-geometry.ts:82 | engine rules/geometry (shared; C1) |
| 17 | 0.7 | 0.7 | closestEdgePointPx | engine/src/geometry/bases.ts:150 | engine rules/geometry (shared; C1) |
| 18 | 0.6 | 0.6 | pointInPrepared | engine/src/geometry/godot2d.ts:197 | engine rules/geometry (shared; C1) |
| 19 | 0.6 | 0.6 | tree | engine/src/core/structured-clone.ts:110 | engine core (C1) |
| 20 | 0.6 | 2.0 | erSet | engine/src/rules/engagement.ts:113 | engine rules/geometry (shared; C1) |
| 21 | 0.6 | 0.6 | json | engine/src/missions/secondary/state.ts:149 | Y1 missions/scoring |
| 22 | 0.6 | 0.6 | objectiveHostAreas | engine/src/geometry/objectives.ts:31 | engine rules/geometry (shared; C1) |
| 23 | 0.5 | 0.8 | windowEventsDetect | engine/src/engine/windows/events.ts:79 | engine core (C1) |
| 24 | 0.5 | 0.5 | (anonymous) | engine/src/geometry/terrain.ts:72 | engine rules/geometry (shared; C1) |
| 25 | 0.5 | 0.5 | profileSig | engine/src/weapons/catalog.ts:96 | engine data/weapons/damage (shared; C1) |

| owner | self % |
|---|---|
| engine rules/geometry (shared; C1) | 19.6 |
| AI other (AI1-4) | 12.8 |
| engine core (C1) | 10.0 |
| engine data/weapons/damage (shared; C1) | 9.1 |
| V8 GC | 5.6 |
| Y1 missions/scoring | 5.4 |
| codex common (Z*) | 3.7 |
| Y6 fight | 3.7 |
| engine other | 3.6 |
| Y3 movement | 3.3 |
| Y4 shooting | 3.2 |
| Z1 orks | 3.0 |
| Z4 custodes | 3.0 |
| Z5 space marines | 3.0 |
| Node | 2.5 |
| AI4 driver | 2.0 |
| setup (Y0/C1) | 1.5 |
| Y5 charge | 1.3 |
| Z3b space wolves | 0.7 |
| AI1 shooting | 0.6 |
| SIM | 0.6 |
| AI2 charge/fight | 0.6 |
| AI3 movement | 0.5 |
| Y2 command | 0.3 |
| V8 builtin | 0.2 |
| V8 | 0.1 |

Top inclusive (non-root, excluding the driver/sim loop frames above 60%):
| incl % | function | where | owner |
|---|---|---|---|
| 58.2 | submit | ai/src/driver/loop.ts:229 | AI4 driver |
| 57.5 | dispatch | sim/src/run.ts:261 | SIM |
| 57.4 | send | sim/src/run.ts:181 | SIM |
| 57.3 | dispatch | engine/src/core/pipeline.ts:75 | engine core (C1) |
| 57.0 | dispatchRun | engine/src/core/pipeline.ts:84 | engine core (C1) |
| 44.5 | process | engine/src/engine/windows/handler.ts:78 | engine core (C1) |
| 24.0 | #noWrites | ai/src/driver/loop.ts:159 | AI4 driver |
| 23.9 | (anonymous) | ai/src/driver/loop.ts:443 | AI4 driver |
| 23.8 | decide | ai/src/decide.ts:185 | AI other (AI1-4) |
| 16.9 | process | engine/src/phases/movement/index.ts:407 | Y3 movement |
| 15.3 | process | engine/src/phases/movement/index.ts:308 | Y3 movement |
| 13.4 | openStratagemWindows | engine/src/engine/windows/queue.ts:70 | engine core (C1) |
| 12.7 | decideMovement | ai/src/phases/movement.ts:105 | AI3 movement |
| 12.7 | decide | ai/src/phases/movement-plugin.ts:66 | AI3 movement |
| 12.6 | processWindowQueue | engine/src/engine/windows/queue.ts:140 | engine core (C1) |
