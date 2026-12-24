total sampled 6.85 s (excluding 0.75 s of module loading / TS stripping)

| # | self % | incl % | function | where | owner |
|---|---|---|---|---|---|
| 1 | 5.5 | 5.5 | (garbage collector) |  | V8 GC |
| 2 | 2.2 | 2.4 | structuredClone | node:internal/worker/js_transferable:112 | Node |
| 3 | 2.0 | 2.0 | segmentIntersectsSegmentPx | engine/src/geometry/godot2d.ts:14 | engine rules/geometry (shared; C1) |
| 4 | 1.9 | 1.9 | get | ai/src/gd.ts:12 | AI other (AI1-4) |
| 5 | 1.5 | 1.7 | copy | engine/src/core/structured-clone.ts:50 | engine core (C1) |
| 6 | 1.4 | 1.4 | cloneValue | engine/src/core/diff.ts:96 | engine core (C1) |
| 7 | 1.1 | 1.1 | reload | engine/src/phases/fight/runtime.ts:104 | Y6 fight |
| 8 | 1.0 | 1.0 | segmentTruthyHitsPolygonEdgePx | engine/src/geometry/godot2d.ts:45 | engine rules/geometry (shared; C1) |
| 9 | 1.0 | 1.1 | flush | engine/src/phases/fight/runtime.ts:93 | Y6 fight |
| 10 | 0.9 | 1.0 | erModelOf | engine/src/rules/engagement.ts:135 | engine rules/geometry (shared; C1) |
| 11 | 0.9 | 0.9 | get | engine/src/effects/variant.ts:9 | engine data/weapons/damage (shared; C1) |
| 12 | 0.9 | 0.9 | pointInPrepared | engine/src/geometry/godot2d.ts:197 | engine rules/geometry (shared; C1) |
| 13 | 0.8 | 2.4 | erSet | engine/src/rules/engagement.ts:113 | engine rules/geometry (shared; C1) |
| 14 | 0.8 | 1.3 | gdFormat | engine/src/compat/format.ts:302 | engine other |
| 15 | 0.7 | 0.8 | attachedUnitTargetId | engine/src/rules/attached.ts:43 | engine rules/geometry (shared; C1) |
| 16 | 0.7 | 54.6 | dispatchRun | engine/src/core/pipeline.ts:84 | engine core (C1) |
| 17 | 0.7 | 0.7 | get | engine/src/missions/util.ts:19 | Y1 missions/scoring |
| 18 | 0.7 | 0.7 | closestEdgePointPx | engine/src/geometry/bases.ts:150 | engine rules/geometry (shared; C1) |
| 19 | 0.6 | 0.6 | tree | engine/src/core/structured-clone.ts:110 | engine core (C1) |
| 20 | 0.6 | 0.6 | json | engine/src/missions/secondary/state.ts:149 | Y1 missions/scoring |
| 21 | 0.6 | 6.9 | getAllWindowOffers | engine/src/stratagems/offers.ts:115 | engine data/weapons/damage (shared; C1) |
| 22 | 0.5 | 0.9 | circlesDistancePx | engine/src/rules/state-geometry.ts:82 | engine rules/geometry (shared; C1) |
| 23 | 0.5 | 0.8 | boardWeaponFor | engine/src/weapons/catalog.ts:236 | engine data/weapons/damage (shared; C1) |
| 24 | 0.5 | 25.4 | decide | ai/src/decide.ts:185 | AI other (AI1-4) |
| 25 | 0.5 | 0.8 | modelInRangeOfHosts | engine/src/missions/objectiveRange.ts:57 | Y1 missions/scoring |

| owner | self % |
|---|---|
| engine rules/geometry (shared; C1) | 19.7 |
| AI other (AI1-4) | 14.9 |
| engine core (C1) | 10.5 |
| engine data/weapons/damage (shared; C1) | 9.7 |
| Y1 missions/scoring | 5.9 |
| V8 GC | 5.5 |
| Y6 fight | 4.2 |
| engine other | 3.6 |
| Y3 movement | 3.5 |
| Z4 custodes | 3.5 |
| codex common (Z*) | 3.1 |
| Y4 shooting | 3.0 |
| Z1 orks | 2.9 |
| Node | 2.3 |
| AI4 driver | 2.1 |
| Y5 charge | 1.4 |
| AI1 shooting | 0.8 |
| AI2 charge/fight | 0.7 |
| SIM | 0.6 |
| AI3 movement | 0.6 |
| setup (Y0/C1) | 0.5 |
| Y2 command | 0.5 |
| V8 builtin | 0.2 |
| V8 | 0.2 |
| Z5 space marines | 0.0 |
| Z3b space wolves | 0.0 |

Top inclusive (non-root, excluding the driver/sim loop frames above 60%):
| incl % | function | where | owner |
|---|---|---|---|
| 56.3 | submit | ai/src/driver/loop.ts:229 | AI4 driver |
| 55.2 | dispatch | sim/src/run.ts:261 | SIM |
| 55.0 | send | sim/src/run.ts:181 | SIM |
| 54.9 | dispatch | engine/src/core/pipeline.ts:75 | engine core (C1) |
| 54.6 | dispatchRun | engine/src/core/pipeline.ts:84 | engine core (C1) |
| 43.1 | process | engine/src/engine/windows/handler.ts:78 | engine core (C1) |
| 25.8 | #noWrites | ai/src/driver/loop.ts:159 | AI4 driver |
| 25.6 | (anonymous) | ai/src/driver/loop.ts:443 | AI4 driver |
| 25.4 | decide | ai/src/decide.ts:185 | AI other (AI1-4) |
| 16.0 | process | engine/src/phases/movement/index.ts:407 | Y3 movement |
| 14.8 | process | engine/src/phases/movement/index.ts:308 | Y3 movement |
| 14.2 | openStratagemWindows | engine/src/engine/windows/queue.ts:70 | engine core (C1) |
| 13.7 | decide | ai/src/phases/movement-plugin.ts:66 | AI3 movement |
| 13.7 | decideMovement | ai/src/phases/movement.ts:105 | AI3 movement |
| 13.2 | processWindowQueue | engine/src/engine/windows/queue.ts:140 | engine core (C1) |
