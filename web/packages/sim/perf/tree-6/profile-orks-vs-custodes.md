total sampled 9.62 s (excluding 0.83 s of module loading / TS stripping)

| # | self % | incl % | function | where | owner |
|---|---|---|---|---|---|
| 1 | 7.0 | 7.0 | segmentIntersectsSegmentPx | engine/src/geometry/godot2d.ts:14 | engine rules/geometry (shared; C1) |
| 2 | 5.9 | 6.3 | structuredClone | node:internal/worker/js_transferable:112 | Node |
| 3 | 5.2 | 5.2 | (garbage collector) |  | V8 GC |
| 4 | 2.4 | 2.4 | cloneValue | engine/src/core/diff.ts:96 | engine core (C1) |
| 5 | 1.7 | 1.7 | get | ai/src/gd.ts:12 | AI other (AI1-4) |
| 6 | 1.6 | 1.7 | closestEdgePointPx | engine/src/geometry/bases.ts:150 | engine rules/geometry (shared; C1) |
| 7 | 1.2 | 1.4 | attachedUnitTargetId | engine/src/rules/attached.ts:34 | engine rules/geometry (shared; C1) |
| 8 | 1.0 | 6.1 | isPointInPolygonPx | engine/src/geometry/godot2d.ts:46 | engine rules/geometry (shared; C1) |
| 9 | 1.0 | 1.3 | flush | engine/src/phases/fight/runtime.ts:89 | Y6 fight |
| 10 | 0.9 | 0.9 | reload | engine/src/phases/fight/runtime.ts:100 | Y6 fight |
| 11 | 0.9 | 1.0 | erModelOf | engine/src/rules/engagement.ts:110 | engine rules/geometry (shared; C1) |
| 12 | 0.9 | 0.9 | get | engine/src/effects/variant.ts:9 | engine data/weapons/damage (shared; C1) |
| 13 | 0.7 | 0.7 | get | engine/src/missions/util.ts:19 | Y1 missions/scoring |
| 14 | 0.7 | 0.8 | pxModelFromState | engine/src/rules/state-geometry.ts:16 | engine rules/geometry (shared; C1) |
| 15 | 0.7 | 1.9 | erSet | engine/src/rules/engagement.ts:88 | engine rules/geometry (shared; C1) |
| 16 | 0.6 | 0.6 | pt | engine/src/phases/setup/placement.ts:90 | setup (Y0/C1) |
| 17 | 0.6 | 0.6 | playerDetachmentKeys | engine/src/data/army/army-detachments.ts:88 | engine data/weapons/damage (shared; C1) |
| 18 | 0.6 | 3.3 | chargeTerrainPenalty | engine/src/geometry/terrain.ts:727 | engine rules/geometry (shared; C1) |
| 19 | 0.5 | 1.0 | gdFormat | engine/src/compat/format.ts:302 | engine other |
| 20 | 0.5 | 1.7 | headId | engine/src/codex/common.ts:186 | codex common (Z*) |
| 21 | 0.5 | 0.5 | has | engine/src/data/loadout/gd.ts:9 | engine data/weapons/damage (shared; C1) |
| 22 | 0.5 | 1.4 | circleOverlapsPolygonPx | engine/src/geometry/terrain.ts:203 | engine rules/geometry (shared; C1) |
| 23 | 0.5 | 0.5 | objectiveHostAreas | engine/src/geometry/objectives.ts:31 | engine rules/geometry (shared; C1) |
| 24 | 0.5 | 0.6 | geomModel | engine/src/missions/util.ts:99 | Y1 missions/scoring |
| 25 | 0.4 | 2.8 | concatOf | engine/src/codex/hooks.ts:304 | codex common (Z*) |

| owner | self % |
|---|---|
| engine rules/geometry (shared; C1) | 23.7 |
| AI other (AI1-4) | 10.5 |
| engine data/weapons/damage (shared; C1) | 9.2 |
| engine core (C1) | 7.3 |
| Node | 6.0 |
| Y1 missions/scoring | 5.3 |
| V8 GC | 5.2 |
| codex common (Z*) | 4.8 |
| Z5 space marines | 4.2 |
| engine other | 3.1 |
| Y6 fight | 3.1 |
| Y3 movement | 2.8 |
| Z4 custodes | 2.4 |
| Z1 orks | 2.4 |
| Y4 shooting | 2.4 |
| AI4 driver | 1.6 |
| setup (Y0/C1) | 1.2 |
| Y5 charge | 1.0 |
| SIM | 0.7 |
| Z3b space wolves | 0.6 |
| AI3 movement | 0.6 |
| AI1 shooting | 0.5 |
| AI2 charge/fight | 0.4 |
| V8 builtin | 0.4 |
| Y2 command | 0.3 |
| V8 | 0.2 |

Top inclusive (non-root, excluding the driver/sim loop frames above 60%):
| incl % | function | where | owner |
|---|---|---|---|
| 59.8 | dispatch | sim/src/run.ts:260 | SIM |
| 59.7 | send | sim/src/run.ts:180 | SIM |
| 59.6 | dispatch | engine/src/core/pipeline.ts:75 | engine core (C1) |
| 59.3 | dispatchRun | engine/src/core/pipeline.ts:84 | engine core (C1) |
| 47.0 | process | engine/src/engine/windows/handler.ts:77 | engine core (C1) |
| 22.0 | #noWrites | ai/src/driver/loop.ts:159 | AI4 driver |
| 21.9 | (anonymous) | ai/src/driver/loop.ts:443 | AI4 driver |
| 21.8 | decide | ai/src/decide.ts:185 | AI other (AI1-4) |
| 19.8 | process | engine/src/phases/movement/index.ts:400 | Y3 movement |
| 17.6 | process | engine/src/phases/movement/index.ts:304 | Y3 movement |
| 15.1 | openStratagemWindows | engine/src/engine/windows/queue.ts:69 | engine core (C1) |
| 14.1 | processWindowQueue | engine/src/engine/windows/queue.ts:139 | engine core (C1) |
| 12.6 | completePhase | engine/src/core/phase-machine.ts:138 | engine core (C1) |
| 11.4 | decide | ai/src/phases/movement-plugin.ts:66 | AI3 movement |
| 11.4 | decideMovement | ai/src/phases/movement.ts:105 | AI3 movement |
