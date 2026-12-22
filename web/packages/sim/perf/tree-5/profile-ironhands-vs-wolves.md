total sampled 22.45 s (excluding 0.77 s of module loading / TS stripping)

| # | self % | incl % | function | where | owner |
|---|---|---|---|---|---|
| 1 | 8.3 | 8.7 | structuredClone | node:internal/worker/js_transferable:112 | Node |
| 2 | 6.7 | 6.7 | (garbage collector) |  | V8 GC |
| 3 | 3.0 | 3.0 | cloneValue | engine/src/core/diff.ts:96 | engine core (C1) |
| 4 | 2.3 | 2.5 | closestEdgePointPx | engine/src/geometry/bases.ts:150 | engine rules/geometry (shared; C1) |
| 5 | 2.2 | 2.4 | pxModelFromState | engine/src/rules/state-geometry.ts:16 | engine rules/geometry (shared; C1) |
| 6 | 2.0 | 2.1 | attachedUnitTargetId | engine/src/rules/attached.ts:34 | engine rules/geometry (shared; C1) |
| 7 | 1.7 | 1.7 | get | ai/src/gd.ts:12 | AI other (AI1-4) |
| 8 | 1.5 | 1.5 | get | engine/src/effects/variant.ts:9 | engine data/weapons/damage (shared; C1) |
| 9 | 1.5 | 1.5 | segmentIntersectsSegmentPx | engine/src/geometry/godot2d.ts:14 | engine rules/geometry (shared; C1) |
| 10 | 1.2 | 1.4 | erModelOf | engine/src/rules/engagement.ts:110 | engine rules/geometry (shared; C1) |
| 11 | 1.1 | 5.7 | modelDistancePxState | engine/src/rules/state-geometry.ts:23 | engine rules/geometry (shared; C1) |
| 12 | 1.0 | 1.2 | eqNorm | engine/src/core/json-text-equal.ts:24 | engine core (C1) |
| 13 | 0.9 | 0.9 | has | engine/src/data/loadout/gd.ts:9 | engine data/weapons/damage (shared; C1) |
| 14 | 0.9 | 3.4 | erModels | engine/src/rules/engagement.ts:76 | engine rules/geometry (shared; C1) |
| 15 | 0.8 | 1.5 | boardWeaponFor | engine/src/weapons/catalog.ts:179 | engine data/weapons/damage (shared; C1) |
| 16 | 0.8 | 3.1 | profileFromWeapon | engine/src/weapons/catalog.ts:85 | engine data/weapons/damage (shared; C1) |
| 17 | 0.8 | 0.8 | get | engine/src/missions/util.ts:19 | Y1 missions/scoring |
| 18 | 0.7 | 2.1 | has | engine/src/codex/space_marines/abilities-b-core.ts:217 | Z5 space marines |
| 19 | 0.7 | 0.7 | toInt | engine/src/compat/strings.ts:131 | engine other |
| 20 | 0.7 | 1.0 | attachedUnitComponentIds | engine/src/data/loadout/stamping.ts:661 | engine data/weapons/damage (shared; C1) |
| 21 | 0.6 | 3.6 | isUnitEngaged | engine/src/rules/engagement.ts:242 | engine rules/geometry (shared; C1) |
| 22 | 0.6 | 1.1 | flushLocals | engine/src/phases/shooting/locals.ts:46 | Y4 shooting |
| 23 | 0.6 | 0.6 | playerDetachmentKeys | engine/src/data/army/army-detachments.ts:88 | engine data/weapons/damage (shared; C1) |
| 24 | 0.6 | 0.6 | foldSm | engine/src/data/army/godot.ts:111 | engine data/weapons/damage (shared; C1) |
| 25 | 0.5 | 3.5 | erSet | engine/src/rules/engagement.ts:88 | engine rules/geometry (shared; C1) |

| owner | self % |
|---|---|
| engine rules/geometry (shared; C1) | 19.7 |
| engine data/weapons/damage (shared; C1) | 12.6 |
| AI other (AI1-4) | 10.6 |
| Node | 8.4 |
| engine core (C1) | 7.6 |
| V8 GC | 6.7 |
| Z5 space marines | 6.4 |
| codex common (Z*) | 4.8 |
| Y1 missions/scoring | 3.8 |
| engine other | 3.4 |
| Y4 shooting | 3.2 |
| Y3 movement | 3.0 |
| Z4 custodes | 1.5 |
| Z1 orks | 1.4 |
| Y6 fight | 1.1 |
| Y5 charge | 1.0 |
| AI4 driver | 1.0 |
| Z3b space wolves | 0.8 |
| AI1 shooting | 0.8 |
| setup (Y0/C1) | 0.5 |
| AI3 movement | 0.5 |
| SIM | 0.4 |
| AI2 charge/fight | 0.4 |
| V8 builtin | 0.3 |
| Y2 command | 0.1 |
| V8 | 0.1 |
| other | 0.0 |
| SIM (whatif) | 0.0 |

Top inclusive (non-root, excluding the driver/sim loop frames above 60%):
| incl % | function | where | owner |
|---|---|---|---|
| 56.6 | submit | ai/src/driver/loop.ts:226 | AI4 driver |
| 56.3 | dispatch | sim/src/run.ts:260 | SIM |
| 56.2 | send | sim/src/run.ts:180 | SIM |
| 56.0 | dispatch | engine/src/core/pipeline.ts:75 | engine core (C1) |
| 42.9 | process | engine/src/engine/windows/handler.ts:77 | engine core (C1) |
| 19.3 | process | engine/src/phases/movement/index.ts:400 | Y3 movement |
| 16.9 | #noWrites | ai/src/driver/loop.ts:156 | AI4 driver |
| 16.9 | (anonymous) | ai/src/driver/loop.ts:436 | AI4 driver |
| 16.8 | decide | ai/src/decide.ts:185 | AI other (AI1-4) |
| 15.5 | process | engine/src/phases/movement/index.ts:304 | Y3 movement |
| 14.9 | executeAction | engine/src/phases/shooting/index.ts:56 | Y4 shooting |
| 14.6 | process | engine/src/phases/shooting/index.ts:39 | Y4 shooting |
| 14.4 | available | ai/src/driver/loop.ts:182 | AI4 driver |
| 14.4 | availableActions | ai/src/driver/available.ts:62 | AI4 driver |
| 14.3 | (anonymous) | ai/src/driver/available.ts:57 | AI4 driver |
