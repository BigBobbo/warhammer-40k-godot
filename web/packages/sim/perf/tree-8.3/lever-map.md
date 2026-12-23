# Tree 8.3 (SIM)

Tree 8.3 = **04ac3d8a** (`perf-tree-8.3.sh`, which builds 8 → 8.2 first). It adds:

| head | lever | what it does |
|---|---|---|
| AI2 f32ee315 | L4b | `getClosestModelPairInfo` pruning, b2773e8b; `buildSnapAssignments11e` profile memo |
| Y5 b7277469 | L5 charge | C1's per-enumeration memo, committed by Y5 |
| Y6 ec19fc63 | L5 fight | fight engagement scopes |
| AI3 724bf7ced | L1 / L8 | bbox reject in `isPointInPolygonPx`; 926ea1ab1, the AI's objective host-area memo |
| AI1 7f1296a1b | L1 | shared target-side hidden inputs + two-level LoS key |
| AI4 584b58fe9 | L4b driver | silent logger never formats (5dc8a582d), human-seat gates skipped with two AI seats, b65d3ec6a READIED BRAWLERS disembark AI |
| C1 movement L5 patch | L5 movement | 9bac806b7: `isUnitEngagedMp` enemy list once + exact far-pair skip |

**Games identical** to trees 6–8.2 after every step (`--check` vs `tree-7/perf7-*.json`, both roots).
- **AI4 b65d3ec6a**, which lets the AI reach the orks' assault-disembark path, **changes no outcome**: the 600-game outcome tables (valid / win / margin / VP per option) of 8.2 and 8.3 are identical on both roots.

**Gates:** `tsc -b` clean; sim 74; whatif 31; ai 358; engine 1148 (segments, charge, epoch, eligibility, engagement, objective, movement, wall memo, visibility, faction gate, scenarios 715, fight, godot2d, state geometry).

## 3×200 at W = 4 (same-session A/B vs 8.2)

| root | 8.2 | 8.3 | after 1 round | after 2 rounds | needed |
|---|---|---|---|---|---|
| orks | 111.2 s (105.6 / 116.9) | **108.1 s** (104.1 / 112.2; −2.8%) | 27.3 s ✓ | **57.8 s ✓** | **1.80×** |
| ironhands | 276.5 s | **244.8 s** (−11.5%) | 32.8 s ✓ | 116.8 s | **4.08×** |

8-game profiles, total self time: −22% orks, −18% ironhands. Single profile runs exaggerate; the 3×200 A/B is the number to use.

## Shares on 8.3, and the gap

| lever | orks | ironhands | owner |
|---|---|---|---|
| L16 engine tail | 18.2% | 11.9% | C1 scanning |
| L4a AI movement | 13.8% | 15.9% | AI3 (collision / formation) + Z5 (terrain passability slice) |
| L4b AI other | 13.9% | 11.5% | AI2 (charge / fight, closest pair, snap assignments); AI4 (driver); AI1 claims no share (shooting AI has no exact lever > 0.3% that keeps the logs) |
| L1 targeting + LOS | 8.6% | 16.2% | AI1 (7f1296a1b in); AI3 next: bbox reject in `segmentTouchesPolygonPx` (5.5% ironhands) |
| L4c driver stage + confirm | 5.7% | 9.6% | AI4 + Y3 |
| L10 codex helpers | 6.2% | 5.6% | Z1 / Z5 / Z4; SM card offers → Z5 |
| L5 availableActions (rest) | 4.5% | 5.0% | Y5 / Y3 / Y6 (in); C1 |
| L3 window offers | 5.1% | 3.8% | AI2 |
| L6 / L7 clones / GC | 4.4 / 5.5% | 3.6 / 5.5% | C1 + owners |
| L11 / L2 / L8 / L9 | 2.3 / 2.5 / 2.3 / 1.7% | 3.2 / 1.2 / 1.8 / 2.2% | open / Y1 done / AI1 / AI2 |
| **L12 fight runtime** | 2.8% | 1.5% | **closed (at floor, Y6)** |
| **L14 JSON equality** | 0.4% | 0.3% | **done** |

| root | realistic exact | stretch | needed |
|---|---|---|---|
| orks | ×1.63 (≈66 s) | ×2.56 (≈42 s) | ×1.80 |
| ironhands | ×1.70 (≈144 s) | ×2.81 (≈87 s) | ×4.08 |

**USER DECISION levers:**
- **After 2 rounds:** now passes for orks with no further work (57.8 s). Ironhands is ≈69 s with the realistic levers.
- **After 1 round:** both pass.
- **W = 8:** orks ≈54 s now ✓; ironhands ≈122 s.
- **W = 16 + realistic levers:** ironhands ≈36 s ✓.

## Not in 8.3

- **What-if loader layout parity:** waits for C1 314fe0dc1 (`loadSave` LoadOptions.layouts) to reach epic-bell. The perf roots come from calc live tables, which already load their layout, so these numbers are unaffected.
