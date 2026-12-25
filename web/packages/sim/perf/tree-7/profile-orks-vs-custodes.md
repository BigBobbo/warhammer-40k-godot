total sampled 8.20 s (excluding 0.77 s of module loading / TS stripping)

| # | self % | incl % | function | where | owner |
|---|---|---|---|---|---|
| 1 | 5.3 | 5.3 | (garbage collector) |  | V8 GC |
| 2 | 4.4 | 4.7 | structuredClone | node:internal/worker/js_transferable:112 | Node |
| 3 | 2.8 | 2.8 | segmentIntersectsSegmentPx | engine/src/geometry/godot2d.ts:14 | engine rules/geometry (shared; C1) |
| 4 | 1.7 | 1.7 | get | ai/src/gd.ts:12 | AI other (AI1-4) |
| 5 | 1.6 | 1.6 | cloneValue | engine/src/core/diff.ts:96 | engine core (C1) |
| 6 | 1.4 | 1.6 | attachedUnitTargetId | engine/src/rules/attached.ts:43 | engine rules/geometry (shared; C1) |
| 7 | 1.3 | 1.4 | closestEdgePointPx | engine/src/geometry/bases.ts:150 | engine rules/geometry (shared; C1) |
| 8 | 1.1 | 1.1 | get | engine/src/missions/util.ts:19 | Y1 missions/scoring |
| 9 | 1.1 | 1.1 | segmentTruthyHitsPolygonEdgePx | engine/src/geometry/godot2d.ts:45 | engine rules/geometry (shared; C1) |
| 10 | 1.1 | 1.1 | get | engine/src/effects/variant.ts:9 | engine data/weapons/damage (shared; C1) |
| 11 | 1.0 | 1.0 | reload | engine/src/phases/fight/runtime.ts:100 | Y6 fight |
| 12 | 1.0 | 1.3 | flush | engine/src/phases/fight/runtime.ts:89 | Y6 fight |
| 13 | 0.9 | 0.9 | pointInPrepared | engine/src/geometry/godot2d.ts:197 | engine rules/geometry (shared; C1) |
| 14 | 0.9 | 1.0 | erModelOf | engine/src/rules/engagement.ts:110 | engine rules/geometry (shared; C1) |
| 15 | 0.7 | 2.1 | erSet | engine/src/rules/engagement.ts:88 | engine rules/geometry (shared; C1) |
| 16 | 0.6 | 0.6 | json | engine/src/missions/secondary/state.ts:149 | Y1 missions/scoring |
| 17 | 0.6 | 0.6 | objectiveHostAreas | engine/src/geometry/objectives.ts:31 | engine rules/geometry (shared; C1) |
| 18 | 0.5 | 0.6 | pt | engine/src/phases/setup/placement.ts:90 | setup (Y0/C1) |
| 19 | 0.5 | 0.6 | pxModelFromState | engine/src/rules/state-geometry.ts:16 | engine rules/geometry (shared; C1) |
| 20 | 0.5 | 0.6 | copy | engine/src/core/structured-clone.ts:50 | engine core (C1) |
| 21 | 0.5 | 0.5 | (anonymous) | engine/src/geometry/terrain.ts:72 | engine rules/geometry (shared; C1) |
| 22 | 0.5 | 0.8 | boardWeaponFor | engine/src/weapons/catalog.ts:218 | engine data/weapons/damage (shared; C1) |
| 23 | 0.5 | 0.6 | playerDetachmentKeys | engine/src/data/army/army-detachments.ts:88 | engine data/weapons/damage (shared; C1) |
| 24 | 0.4 | 0.4 | normName | engine/src/codex/common.ts:113 | codex common (Z*) |
| 25 | 0.4 | 0.4 | #list | engine/src/codex/hooks.ts:129 | codex common (Z*) |

| owner | self % |
|---|---|
| engine rules/geometry (shared; C1) | 20.8 |
| AI other (AI1-4) | 11.8 |
| engine data/weapons/damage (shared; C1) | 9.1 |
| engine core (C1) | 8.0 |
| Y1 missions/scoring | 6.6 |
| V8 GC | 5.3 |
| codex common (Z*) | 4.7 |
| Node | 4.6 |
| Z5 space marines | 4.5 |
| Y6 fight | 3.6 |
| engine other | 3.1 |
| Y3 movement | 2.8 |
| Y4 shooting | 2.7 |
| Z4 custodes | 2.4 |
| Z1 orks | 2.4 |
| AI4 driver | 1.4 |
| setup (Y0/C1) | 1.2 |
| Y5 charge | 0.9 |
| Z3b space wolves | 0.8 |
| AI3 movement | 0.6 |
| AI2 charge/fight | 0.6 |
| AI1 shooting | 0.5 |
| SIM | 0.5 |
| Y2 command | 0.5 |
| V8 builtin | 0.3 |
| V8 | 0.2 |

Top inclusive (non-root, excluding the driver/sim loop frames above 60%):
| incl % | function | where | owner |
|---|---|---|---|
| 59.7 | dispatchRun | engine/src/core/pipeline.ts:84 | engine core (C1) |
| 46.9 | process | engine/src/engine/windows/handler.ts:78 | engine core (C1) |
| 22.3 | #noWrites | ai/src/driver/loop.ts:159 | AI4 driver |
| 22.2 | (anonymous) | ai/src/driver/loop.ts:443 | AI4 driver |
| 22.1 | decide | ai/src/decide.ts:185 | AI other (AI1-4) |
| 19.5 | process | engine/src/phases/movement/index.ts:407 | Y3 movement |
| 16.8 | process | engine/src/phases/movement/index.ts:308 | Y3 movement |
| 13.8 | openStratagemWindows | engine/src/engine/windows/queue.ts:70 | engine core (C1) |
| 12.9 | processWindowQueue | engine/src/engine/windows/queue.ts:140 | engine core (C1) |
| 12.7 | completePhase | engine/src/core/phase-machine.ts:138 | engine core (C1) |
| 11.8 | decide | ai/src/phases/movement-plugin.ts:66 | AI3 movement |
| 11.8 | decideMovement | ai/src/phases/movement.ts:105 | AI3 movement |
| 10.6 | transitionToPhase | engine/src/core/phase-machine.ts:85 | engine core (C1) |
| 10.4 | selectMovementAction | ai/src/phases/movement.ts:155 | AI3 movement |
| 10.2 | advanceToNextPhase | engine/src/core/phase-machine.ts:125 | engine core (C1) |
