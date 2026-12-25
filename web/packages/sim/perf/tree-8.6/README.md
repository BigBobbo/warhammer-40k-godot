# Tree 8.6 (SIM)

Tree 8.6 = **d6256a4f** (`perf-tree-8.6.sh`: builds 8 → 8.4 first, then the steps below). It is 8.4 plus, each as its own step:

| step | head | what |
|---|---|---|
| s1 | AI2 476625106 | the reconciled weapon line on Y4 d41a7f5fa (replaces 8.5's ed581f87e) |
| s2 | C1 623112bb0 | re-cut candidate patch, replacing 2e6be72a0. `diff.ts`, core index and SM `abilities-c` are C1's; codex `common.ts` and Ork `abilities-activated` stay Z1's |
| s3 | Y2 5a6895a9 | cherry-picked: the save-load-terrain test reads the same |
| s4a | C1 5386c711a | `isPipelineState`; the core `epoch` exports are the union |
| s4 | Y1 b5e08cb54 | missions geometry cache |
| s5 | AI1 f91605b5a | exact LoS prefilter, with 7f1296a1b and 522b5dbaa |
| s6 | AI3 592eee983 | rigorous rejects, with a03b7cc07; after AI1 |
| s7 | Y3 646c6bba | C1's L5 engaged prune as owner; cherry-picked, owner's hunks |
| s8 | R1 1443fbd99 | g79 / g80 recordings |

**Hand resolutions** (one patch in the recipe):
- **Y1 wiring.** Y1's ActionsManager wiring conflicts with Y4's (`ENGINE_ACTIONS_MANAGER`). Both make the same calls, so Y4's is kept.
- **Pins.**
  - The two `cus11e_superhuman_focus_*` "expected fail" pins are dropped: Y4's line ports the `phase_end` window, so both scenarios pass.
  - The `token-stamping-disembark` g71 / g72 full-replay pins move to 94 / 106. R1's test is pinned for a tree without Y3's disembark move, and the test's own comment gives these values.
- **Tests and types.**
  - The SW hook goldens on recorded states now read `replay-astartes/`. Z5 4dc18693f re-exported them over R1's 2.1.0 corpus, but the trees carried AI4's legacy-2.0 reader. This was failing 9 tests since 8.1, test-only.
  - `ai-seat.ts` gets casts for `Dict = unknown`.
  - Engine exports have no duplicates.

**Exactness:**
- After every step, games are identical to trees 6–8.5 (`bench --check` vs `tree-7/perf7-*.json`), in normal mode and, on the full tree, in `W40K_OWNED_FREEZE=1` mode.
- The 600-game outcome tables of 8.5 and 8.6 are identical on both roots: `exit-summary.json` differs only in timing fields.

**Gates (full suites):** engine 4041 / 0 (scenarios 440 / 0), sim 74 / 0, whatif 31 / 0, ai 377 / 0; `tsc -b` clean. The recipe was verified from a clean worktree (`perf tree 8.6 OK: d6256a4f…`).

## Same-session 3×200 at W = 4 (interleaved)

Today's machine runs about 15% slower than the 8.5 session (8.5 orks 120.6 s here vs 104.3 s then), so compare within the table.

| tree | orks full (2 runs) | ironhands full |
|---|---|---|
| 8.5 | 133.8 / 120.6 s | 276.9 s |
| **8.6** | 119.7 / 121.0 → **120.3 s** | **276.9 s** |

8.6 ≈ 8.5 (±0, inside the ±5–8% run-to-run spread). AI1's exact LoS cost (+1.1 / +1.3 pp of L1, below) is paid for by the other steps.

| root | after 1 round | after 2 rounds | full | needed for 60 s |
|---|---|---|---|---|
| orks | 33.1 s ✓ | 65.2 s | 120.3 s | ×2.00 |
| ironhands | 39.4 s ✓ | 139.9 s | 276.9 s | ×4.61 |

In the 8.5 session's machine terms (×0.87), that is orks ≈ 104 s and ironhands ≈ 210 s, the same as 8.5.

## Per-step lever shares (6 games / root, single core, `tools/levers.mjs`)

Δ is in pp against the previous step; s1 is against 8.4 (8.6 builds on 8.4). A single 6-game sample is noisy by about ±0.7 pp, and s1–s3 ran while the recipe was being verified (CPU contention), so their s/game is unreliable.

### orks-vs-custodes (lever share %, 6 games single core; Δ vs previous step in pp)

| step | s/game | L1 | L4a | L4b | L4c | L5 | L16 | L3 | L10 | L6 | L7 | L8 | L9 | L12 |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 8.4 | 0.84 | 9.1 | 15.2 | 13.6 | 6.3 | 4.5 | 18.3 | 4.7 | 5.5 | 3.7 | 4.8 | 2.6 | 1.5 | 3.2 |
| 8.5 | 0.84 | 8.4 | 14.7 | 13.4 | 5.9 | 5.1 | 18.3 | 4.7 | 6.2 | 3.8 | 5.2 | 2.6 | 1.5 | 2.9 |
| +AI2 476625106 | 0.95 | 8.9 (-0.2) | 15.3 (+0.1) | 13.1 (-0.5) | 6.1 (-0.2) | 4.9 (+0.5) | 18.2 (-0.1) | 4.0 (-0.7) | 6.0 (+0.5) | 3.9 (+0.1) | 4.8 (+0.0) | 2.8 (+0.1) | 1.9 (+0.4) | 3.1 (-0.1) |
| +C1 re-cut 623112bb0 | 0.89 | 8.2 (-0.6) | 14.9 (-0.4) | 13.8 (+0.7) | 6.5 (+0.5) | 4.8 (-0.1) | 18.8 (+0.5) | 4.3 (+0.3) | 6.0 (+0.0) | 3.4 (-0.5) | 5.1 (+0.3) | 2.6 (-0.2) | 1.6 (-0.3) | 3.1 (-0.0) |
| +Y2 5a6895a9 (test) | 0.93 | 8.2 (+0.0) | 14.8 (-0.1) | 13.6 (-0.2) | 6.2 (-0.4) | 4.9 (+0.1) | 19.0 (+0.2) | 4.1 (-0.2) | 5.9 (-0.1) | 4.0 (+0.6) | 5.2 (+0.1) | 2.4 (-0.2) | 1.4 (-0.2) | 3.4 (+0.3) |
| +C1 5386c711a | 0.87 | 8.4 (+0.2) | 15.8 (+1.0) | 13.5 (-0.1) | 6.2 (+0.0) | 4.5 (-0.4) | 18.3 (-0.7) | 4.3 (+0.2) | 6.4 (+0.5) | 3.9 (-0.1) | 5.2 (+0.0) | 2.3 (-0.0) | 1.9 (+0.5) | 2.8 (-0.7) |
| +Y1 b5e08cb54 | 0.81 | 8.2 (-0.2) | 15.4 (-0.4) | 13.9 (+0.4) | 6.4 (+0.2) | 4.6 (+0.1) | 18.1 (-0.1) | 4.2 (-0.1) | 6.5 (+0.0) | 3.8 (-0.1) | 4.3 (-0.9) | 2.9 (+0.6) | 1.8 (-0.1) | 3.2 (+0.5) |
| +AI1 f91605b5a | 0.84 | 9.3 (+1.1) | 15.2 (-0.2) | 14.0 (+0.0) | 6.6 (+0.2) | 4.8 (+0.3) | 17.8 (-0.3) | 4.2 (+0.0) | 6.0 (-0.5) | 3.7 (-0.1) | 4.5 (+0.2) | 2.2 (-0.6) | 1.6 (-0.2) | 3.1 (-0.1) |
| +AI3 592eee983 | 0.84 | 9.2 (-0.0) | 14.9 (-0.3) | 14.1 (+0.1) | 5.8 (-0.8) | 4.7 (-0.1) | 18.4 (+0.6) | 4.2 (+0.0) | 6.0 (+0.1) | 3.7 (+0.0) | 4.9 (+0.4) | 2.2 (-0.0) | 1.7 (+0.1) | 2.9 (-0.2) |
| +Y3 646c6bba | 0.80 | 9.4 (+0.2) | 15.4 (+0.5) | 14.2 (+0.1) | 6.2 (+0.3) | 4.6 (-0.1) | 19.1 (+0.7) | 4.0 (-0.2) | 5.6 (-0.5) | 3.5 (-0.2) | 4.4 (-0.5) | 2.5 (+0.3) | 1.4 (-0.3) | 3.2 (+0.3) |
| 8.6 (+R1, pins) | 0.82 | 9.2 (-0.2) | 15.5 (+0.1) | 14.1 (-0.2) | 5.6 (-0.5) | 5.2 (+0.6) | 18.4 (-0.8) | 4.6 (+0.6) | 6.0 (+0.4) | 3.8 (+0.3) | 4.4 (-0.0) | 2.7 (+0.2) | 1.8 (+0.4) | 2.5 (-0.6) |

### ironhands-vs-wolves (lever share %, 6 games single core; Δ vs previous step in pp)

| step | s/game | L1 | L4a | L4b | L4c | L5 | L16 | L3 | L10 | L6 | L7 | L8 | L9 | L12 |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 8.4 | 1.97 | 17.3 | 17.4 | 11.3 | 9.5 | 5.2 | 10.7 | 3.4 | 4.5 | 3.5 | 5.1 | 2.1 | 2.4 | 1.3 |
| 8.5 | 1.88 | 15.8 | 17.4 | 12.1 | 9.8 | 5.0 | 11.3 | 3.6 | 4.9 | 2.9 | 5.0 | 2.0 | 2.4 | 1.4 |
| +AI2 476625106 | 1.99 | 14.9 (-2.3) | 18.5 (+1.1) | 11.8 (+0.5) | 9.8 (+0.4) | 5.1 (-0.1) | 11.3 (+0.7) | 3.3 (-0.1) | 4.8 (+0.3) | 3.3 (-0.2) | 4.7 (-0.4) | 1.9 (-0.2) | 2.3 (-0.1) | 1.7 (+0.3) |
| +C1 re-cut 623112bb0 | 2.07 | 15.4 (+0.5) | 17.8 (-0.7) | 12.3 (+0.5) | 9.7 (-0.1) | 5.2 (+0.1) | 11.4 (+0.1) | 3.5 (+0.2) | 4.6 (-0.2) | 3.2 (-0.1) | 5.0 (+0.3) | 2.0 (+0.1) | 2.0 (-0.3) | 1.4 (-0.3) |
| +Y2 5a6895a9 (test) | 1.90 | 16.1 (+0.7) | 17.8 (+0.0) | 11.8 (-0.5) | 10.0 (+0.3) | 5.1 (-0.1) | 10.9 (-0.5) | 3.3 (-0.2) | 4.7 (+0.1) | 3.6 (+0.4) | 5.0 (+0.1) | 1.8 (-0.1) | 2.0 (+0.0) | 1.4 (+0.1) |
| +C1 5386c711a | 1.91 | 15.4 (-0.7) | 17.9 (+0.1) | 12.4 (+0.6) | 9.3 (-0.7) | 5.2 (+0.1) | 10.8 (-0.1) | 3.5 (+0.1) | 5.1 (+0.4) | 3.5 (-0.1) | 4.6 (-0.4) | 2.0 (+0.2) | 2.2 (+0.2) | 1.4 (+0.0) |
| +Y1 b5e08cb54 | 1.82 | 15.7 (+0.4) | 17.8 (-0.1) | 12.0 (-0.3) | 9.6 (+0.3) | 5.2 (-0.0) | 10.9 (+0.1) | 3.7 (+0.3) | 4.7 (-0.4) | 3.4 (-0.2) | 4.6 (-0.0) | 2.2 (+0.2) | 2.6 (+0.3) | 1.5 (+0.0) |
| +AI1 f91605b5a | 1.87 | 17.1 (+1.3) | 17.5 (-0.3) | 11.8 (-0.2) | 9.4 (-0.1) | 5.2 (+0.0) | 11.2 (+0.3) | 3.4 (-0.3) | 4.8 (+0.1) | 3.0 (-0.4) | 4.4 (-0.2) | 2.1 (-0.1) | 2.2 (-0.3) | 1.5 (-0.0) |
| +AI3 592eee983 | 1.94 | 17.0 (-0.1) | 17.7 (+0.2) | 11.7 (-0.2) | 9.3 (-0.1) | 5.3 (+0.0) | 11.3 (+0.1) | 3.4 (+0.0) | 4.4 (-0.4) | 3.2 (+0.2) | 4.7 (+0.3) | 1.8 (-0.2) | 2.2 (-0.0) | 1.3 (-0.1) |
| +Y3 646c6bba | 1.86 | 16.8 (-0.3) | 17.6 (-0.1) | 12.0 (+0.3) | 9.2 (-0.1) | 5.1 (-0.1) | 11.6 (+0.3) | 3.4 (-0.1) | 4.8 (+0.3) | 3.4 (+0.1) | 4.4 (-0.3) | 1.9 (+0.1) | 2.2 (+0.0) | 1.3 (+0.0) |
| 8.6 (+R1, pins) | 1.83 | 17.0 (+0.2) | 17.5 (-0.1) | 12.2 (+0.1) | 9.3 (+0.0) | 5.2 (+0.1) | 11.6 (+0.0) | 3.3 (-0.0) | 4.6 (-0.2) | 3.1 (-0.3) | 4.2 (-0.2) | 2.2 (+0.3) | 2.1 (-0.1) | 1.5 (+0.2) |

**Reading:**
- The only step above the noise is **AI1 f91605b5a: L1 +1.1 pp (orks) / +1.3 pp (ironhands)**. That is the expected cost of the exact LoS prefilter, a correctness fix that ships regardless.
- Every other step is within ±0.7 pp on every lever.
- AI3 592eee983 shows −0.8 pp on L4c for orks, which is borderline.

## Shares on 8.6 (8-game profiles) and the exact-lever gap

| lever | orks | ironhands |
|---|---|---|
| L16 engine tail | 18.3% | 10.7% |
| L4a AI movement | 15.1% | 17.4% |
| L4b AI other | 13.6% | 12.0% |
| L1 LOS | 9.5% | 16.5% |
| L4c driver staging | 5.8% | 9.4% |
| L10 codex | 5.9% | 5.2% |
| L5 availableActions | 4.2% | 5.2% |
| L3 window offers | 4.5% | 3.4% |
| L7 GC | 4.7% | 4.8% |
| L6 clones | 4.1% | 3.5% |

Same ceilings as tree 6 (realistic / stretch). L12 is closed and L14 is done, so neither counts. Computed the same way, 8.5 gives ×1.58 / ×2.39 (orks).

| root | realistic exact | stretch | needed |
|---|---|---|---|
| orks | ×1.59 (≈76 s) | ×2.39 (≈50 s) | ×2.00 |
| ironhands | ×1.70 (≈163 s) | ×2.73 (≈102 s) | ×4.61 |

The USER-DECISION levers are as in `tree-8.1/lever-map.md`: horizon, core count, fewer play-outs, cheaper policy, adaptive stopping. They are reported only, not applied.
