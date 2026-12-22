total sampled 22.01 s (excluding 0.71 s of module loading / TS stripping)

| # | self % | incl % | function | where | owner |
|---|---|---|---|---|---|
| 1 | 8.3 | 8.6 | structuredClone | node:internal/worker/js_transferable:112 | Node |
| 2 | 6.1 | 6.1 | (garbage collector) |  | V8 GC |
| 3 | 2.8 | 3.6 | attachedUnitTargetId | engine/src/rules/attached.ts:34 | engine rules/geometry (shared; C1) |
| 4 | 2.4 | 2.6 | closestEdgePointPx | engine/src/geometry/bases.ts:150 | engine rules/geometry (shared; C1) |
| 5 | 2.4 | 3.8 | cloneValue | engine/src/core/diff.ts:96 | engine core (C1) |
| 6 | 1.9 | 1.9 | get | ai/src/gd.ts:12 | AI other (AI1-4) |
| 7 | 1.8 | 1.8 | segmentIntersectsSegmentPx | engine/src/geometry/godot2d.ts:14 | engine rules/geometry (shared; C1) |
| 8 | 1.5 | 1.5 | has | engine/src/data/loadout/gd.ts:9 | engine data/weapons/damage (shared; C1) |
| 9 | 1.4 | 1.4 | setOwn | engine/src/core/paths.ts:44 | engine core (C1) |
| 10 | 1.4 | 1.4 | get | engine/src/effects/variant.ts:9 | engine data/weapons/damage (shared; C1) |
| 11 | 1.3 | 1.4 | erModelOf | engine/src/rules/engagement.ts:110 | engine rules/geometry (shared; C1) |
| 12 | 1.2 | 3.5 | erModels | engine/src/rules/engagement.ts:76 | engine rules/geometry (shared; C1) |
| 13 | 1.1 | 5.0 | modelDistancePxState | engine/src/rules/state-geometry.ts:23 | engine rules/geometry (shared; C1) |
| 14 | 1.0 | 1.2 | eqNorm | engine/src/core/json-text-equal.ts:24 | engine core (C1) |
| 15 | 0.9 | 2.1 | has | engine/src/codex/space_marines/abilities-b-core.ts:217 | Z5 space marines |
| 16 | 0.9 | 1.1 | pxModelFromState | engine/src/rules/state-geometry.ts:16 | engine rules/geometry (shared; C1) |
| 17 | 0.9 | 1.4 | gdFormat | engine/src/compat/format.ts:302 | engine other |
| 18 | 0.8 | 4.1 | headId | engine/src/codex/common.ts:186 | codex common (Z*) |
| 19 | 0.7 | 0.7 | toInt | engine/src/compat/strings.ts:131 | engine other |
| 20 | 0.7 | 2.8 | profileFromWeapon | engine/src/weapons/catalog.ts:85 | engine data/weapons/damage (shared; C1) |
| 21 | 0.7 | 0.9 | attachedUnitComponentIds | engine/src/data/loadout/stamping.ts:661 | engine data/weapons/damage (shared; C1) |
| 22 | 0.7 | 1.5 | boardWeaponFor | engine/src/weapons/catalog.ts:179 | engine data/weapons/damage (shared; C1) |
| 23 | 0.7 | 0.7 | get | engine/src/missions/util.ts:19 | Y1 missions/scoring |
| 24 | 0.6 | 0.6 | normName | engine/src/codex/common.ts:113 | codex common (Z*) |
| 25 | 0.6 | 1.0 | flushLocals | engine/src/phases/shooting/locals.ts:46 | Y4 shooting |

| owner | self % |
|---|---|
| engine rules/geometry (shared; C1) | 19.6 |
| engine data/weapons/damage (shared; C1) | 12.7 |
| AI other (AI1-4) | 10.5 |
| Node | 8.4 |
| engine core (C1) | 8.2 |
| Z5 space marines | 6.6 |
| V8 GC | 6.1 |
| codex common (Z*) | 5.0 |
| engine other | 4.0 |
| Y1 missions/scoring | 3.6 |
| Y4 shooting | 2.8 |
| Y3 movement | 2.7 |
| Z1 orks | 1.4 |
| Z4 custodes | 1.3 |
| Y6 fight | 1.2 |
| Y5 charge | 1.1 |
| AI4 driver | 1.0 |
| AI1 shooting | 0.9 |
| Z3b space wolves | 0.7 |
| setup (Y0/C1) | 0.6 |
| AI3 movement | 0.5 |
| SIM | 0.3 |
| AI2 charge/fight | 0.3 |
| V8 builtin | 0.3 |
| V8 | 0.2 |
| Y2 command | 0.1 |
| other | 0.0 |
| SIM (whatif) | 0.0 |

Top inclusive (non-root, excluding the driver/sim loop frames above 60%):
| incl % | function | where | owner |
|---|---|---|---|
| 57.3 | submit | ai/src/driver/loop.ts:226 | AI4 driver |
| 56.9 | dispatch | sim/src/run.ts:260 | SIM |
| 56.8 | send | sim/src/run.ts:180 | SIM |
| 56.6 | dispatch | engine/src/core/pipeline.ts:75 | engine core (C1) |
| 43.1 | process | engine/src/engine/windows/handler.ts:77 | engine core (C1) |
| 18.9 | process | engine/src/phases/movement/index.ts:400 | Y3 movement |
| 17.4 | #noWrites | ai/src/driver/loop.ts:156 | AI4 driver |
| 17.3 | (anonymous) | ai/src/driver/loop.ts:417 | AI4 driver |
| 17.3 | decide | ai/src/decide.ts:185 | AI other (AI1-4) |
| 15.1 | process | engine/src/phases/movement/index.ts:304 | Y3 movement |
| 14.9 | executeAction | engine/src/phases/shooting/index.ts:56 | Y4 shooting |
| 14.7 | process | engine/src/phases/shooting/index.ts:39 | Y4 shooting |
| 14.1 | available | ai/src/driver/loop.ts:182 | AI4 driver |
| 14.1 | availableActions | ai/src/driver/available.ts:62 | AI4 driver |
| 14.1 | process | engine/src/phases/shooting/phase.ts:830 | Y4 shooting |
