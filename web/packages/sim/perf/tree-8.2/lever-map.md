# Tree 8.2 (SIM): what changed, the C1 objective-control A/B, the gap

Tree 8.2 = **cbb4e61b** (`perf-tree-8.2.sh`, which builds 8 and 8.1 first) = tree 8.1 + C1 a3ebeb780, Z1 e70f0e9f8 (READIED BRAWLERS port), Y4 3e99ecfea (Plunder parity), Y3 f58beeef (canonical segments.ts, byte-identical), AI4 d184355bf (driver clone swaps, a182dabe3).
- Games identical to trees 6–8.1 after every step (`bench --check` vs `tree-7/perf7-*.json`, both roots).
- Gates: `tsc -b` clean; sim 74; whatif 31; engine 1071 (segments, charge, epoch, eligibility, engagement, objective, terrain / wall memo, visibility, faction gate, scenarios 715).

## C1's objective-control epoch caches (dd630a161): taken OUT

3×200 at W = 4 on tree 8.2, interleaved with 8.1:

| variant | orks full (2 runs) | ironhands full |
|---|---|---|
| 8.2 with dd630a161 | 118.1 / 115.3 → **116.7 s** | **282.5 s** |
| 8.2 without | 114.6 / 113.7 → **114.2 s** | **275.9 s** |
| 8.1 (has it) | 115.7 / 114.2 → 114.9 s | 286.5 s |

- With the patch, both roots are ~2.2–2.4% slower, i.e. no gain. This agrees with Z5's n = 11 interleaved run on tree 7 + L2 + Z5.
- My 8.1 single-core A/B (n = 3, −7.3%) was noise.
- **8.2 = without.** C1's commit stays on its branch; it is exact, so it is harmless if a checkpoint carries it.

## 3×200 at W = 4

| root | 8.1 (this session) | 8.2 | after 1 round | after 2 rounds | needed |
|---|---|---|---|---|---|
| orks | 114.9 s | **114.2 s** (−0.6%) | 33.2 s ✓ | 66.1 s | **1.90×** |
| ironhands | 286.5 s | **275.9 s** (−3.7%) | 38.2 s ✓ | 126.6 s | **4.60×** |

- The horizons were run on 8.2 *with* dd630a161, which is within noise.
- Session-to-session spread is ±5–8%: tree 8.1 measured 116.1 / 266.5 s in its own session. Compare within a session only.
- 8.2's heads are mostly parity / ports plus C1's and AI4's clone swaps: small perf effect.

## Lever shares on 8.2 (8-game profiles), realistic / stretch cumulative

| lever | orks | ironhands | owner now |
|---|---|---|---|
| L1 targeting + LOS | 8.4% | 16.1% | AI1 (content-keyed pair-LOS cache open) |
| L4a AI movement | 13.4% | 14.8% | AI3 (+ Z5 negotiating a disjoint slice) |
| L4b AI other decisions | 14.6% | 11.5% | **AI2** (charge / fight; assigned 22:53; first commit pending → tree 8.3); shooting → AI1; window deciders → AI4 |
| L4c driver stage + confirm | 6.2% | 8.9% | AI4 + Y3 (patch in) |
| L16 engine tail | 18.3% | 11.2% | C1 scanning (L5 / L16) |
| L10 codex helpers | 5.9% | 5.2% | Z1 / Z5 / Z4; SM card window offers → Z5 |
| L5 availableActions (rest) | 5.0% | 6.8% | C1 scanning; Y6 fight |
| L3 window offers | 4.8% | 3.5% | AI2 (engine side `canUseStratagem` / `getWindowOffers`) |
| L6 / L7 clones / GC | 4.8 / 5.2% | 3.6 / 6.0% | C1 + owners' swaps; `cloneSharingStatic` / `inPlaceDiffsOn` swaps NOT exact (Z5) |
| L11 lookups | 2.7% | 3.9% | open |
| L12 fight runtime | 2.5% | 1.4% | Y6 |
| L2 objective control | 1.9% | 1.5% | Y1 (done) |
| L14 JSON equality | 0.3% | 0.3% | **done** (Z5) |

| root | realistic exact | stretch | needed |
|---|---|---|---|
| orks | ×1.63 (≈70 s) | ×2.55 (≈45 s) | ×1.90 |
| ironhands | ×1.71 (≈161 s) | ×2.85 (≈97 s) | ×4.60 |

**USER DECISION levers are unchanged from tree 8.1:**
- after 1 round, both pass;
- after 2 rounds, orks passes with the realistic levers; ironhands doesn't;
- W = 8 gets orks there now;
- ironhands needs W ≈ 16, or a horizon.

**Tree 8.3 queue:** AI2's L4b commit(s); the next epic-bell checkpoint (Y6 31adc8eec + ad045ff8b, Y1 f7c9fbe1f, Y5, Z2).
