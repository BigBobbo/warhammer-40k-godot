# Tree 8.7 (SIM)

Tree 8.7 = **ef79003d** (`perf-tree-8.7.sh`: builds 8 → 8.6 first). It is 8.6 plus cherry-picks of the owners' commits. Their heads also carry a cp7 merge, which the 8.x line does not take.

| step | commits | what |
|---|---|---|
| s1 | AI2 bd6b50f4d, 5fc32da61, 0e93ada4a, a7ce2e6f3 | weapon-filter hoist on Y4 3c218eab2 + facts; charge terrain-penalty rejects on AI3's rigorous helpers; cmFeasible order; terrain converted once |
| s2 | Y1 67530a3b0 | one exact host-area cache; AI3's per-objective memo folded in |
| s3 | AI1 0ef783732 | rigorous LoS piece prefilter on AI3's bounds (correctness) |
| s4 | AI3 4d38d224a | `pathBlockedByTerrain` PIP on the prepared polygon |
| s5 | AI3 17c38ef6d | `getUnitCentroid` in one pass |
| s6 | AI1 98b521f87 | `hasEligibleTargets` as an existence check |

**Not taken:**
- AI2 d14d2d8d6 (SMM stringify once): Y1's by-reference `DumpSnapshot` (9fdf29de5, already in the tree) replaces the strings it builds.
- AI3 c356fd90a: only a patch file ("not applied"). Its code commit, 4d38d224a, is s4.
- 9ca25d523 / 5d8ddb1ad / d9d0cc12d / 66b2403ac: copies of AI3's a03b7cc07 / 724bf7ced, already in.

**Resolution:** a7ce2e6f3's `stateTerrainPieces` conflicts with Y1's cache, which was already in the tree.
- Y1's is kept (`-X ours`), because Y1 owns missions.
- AI2's `test/terrain-pieces-memo.test.ts` tests AI2's variant (always frozen, re-checks replaced piece objects), so it is left out of the tree. I asked AI2 and Y1 to reconcile it.
- There is no hand patch: the picks reproduce the tree hash.

**Exactness:**
- After every step, games are identical to trees 6–8.6 (`bench --check` vs `tree-7/perf7-*.json`).
- On the full tree, `W40K_OWNED_FREEZE=1` also gives identical games.
- With `W40K_ASSERT_HET=1`, hasEligibleTarget equals getEligibleTargets on all 224 (orks) and 1188 (ironhands) calls.
- The 600-game outcome tables of 8.6 and 8.7 are identical on both roots.

**Gates (full suites):** engine 4042 / 0, sim 74 / 0, whatif 31 / 0, ai 378 / 0; `tsc -b` clean. The recipe was verified from a clean worktree.

## Same-session 3×200 at W = 4 (interleaved)

The host ran about 20% slower than during the 8.6 session (8.6 orks 146 s here vs 120 s then), so compare within the table.

| tree | orks full (2 runs) | ironhands full |
|---|---|---|
| 8.6 | 140.8 / 151.7 → 146.2 s | 324.4 s |
| **8.7** | 139.5 / 144.8 → **142.1 s** (−2.8%) | **324.4 s** (±0) |

| root | after 1 round | after 2 rounds | full |
|---|---|---|---|
| orks | 35.7 s ✓ | 76.1 s | 142.1 s |
| ironhands | 47.6 s ✓ | 191.8 s | 324.4 s |

In 8.5-session machine terms: orks ≈ 101 s (needs ×1.69) and ironhands ≈ 210 s (needs ×3.50).

## Per-step lever shares (6 games / root, single core)

Δ is in pp against the previous step. Noise is about ±0.7 pp, and s/game is unreliable on this host.

### orks-vs-custodes (lever share %, 6 games single core; Δ vs previous step in pp)

| step | s/game | L1 | L4a | L4b | L4c | L5 | L16 | L3 | L10 | L6 | L7 | L8 | L9 | L2 |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 8.6 | 1.18 | 9.0 | 15.8 | 13.1 | 6.3 | 4.6 | 18.2 | 4.2 | 6.2 | 4.0 | 4.2 | 2.2 | 1.8 | 2.1 |
| +AI2 bd6b50f4d…a7ce2e6f3 | 1.03 | 9.7 (+0.7) | 16.3 (+0.5) | 12.5 (-0.5) | 5.7 (-0.6) | 4.9 (+0.4) | 18.3 (+0.1) | 3.8 (-0.4) | 5.6 (-0.7) | 3.9 (-0.1) | 4.8 (+0.7) | 2.5 (+0.2) | 1.9 (+0.2) | 2.1 (+0.1) |
| +Y1 67530a3b0 | 1.01 | 9.4 (-0.4) | 15.7 (-0.5) | 12.6 (+0.1) | 6.3 (+0.6) | 4.9 (-0.1) | 18.7 (+0.4) | 3.9 (+0.1) | 5.9 (+0.4) | 3.6 (-0.3) | 4.7 (-0.1) | 2.5 (+0.0) | 1.8 (-0.1) | 1.9 (-0.2) |
| +AI1 0ef783732 | 1.03 | 10.8 (+1.5) | 15.4 (-0.3) | 12.9 (+0.2) | 5.7 (-0.6) | 5.0 (+0.1) | 17.4 (-1.3) | 4.4 (+0.5) | 6.1 (+0.1) | 3.7 (+0.1) | 4.6 (-0.1) | 2.8 (+0.3) | 1.6 (-0.2) | 1.8 (-0.2) |
| +AI3 4d38d224a | 0.90 | 10.2 (-0.6) | 15.7 (+0.3) | 13.1 (+0.2) | 5.8 (+0.1) | 5.0 (+0.0) | 17.8 (+0.5) | 4.4 (+0.0) | 6.4 (+0.3) | 3.6 (-0.1) | 4.6 (-0.0) | 2.2 (-0.5) | 1.6 (-0.0) | 1.9 (+0.1) |
| +AI3 17c38ef6d | 1.17 | 10.7 (+0.4) | 15.1 (-0.6) | 13.0 (-0.1) | 6.3 (+0.5) | 4.6 (-0.4) | 18.1 (+0.3) | 4.3 (-0.1) | 6.2 (-0.2) | 3.7 (+0.1) | 4.1 (-0.5) | 2.4 (+0.2) | 1.6 (-0.1) | 2.0 (+0.1) |
| +AI1 98b521f87 (=8.7) | 0.91 | 11.1 (+0.4) | 15.3 (+0.1) | 12.3 (-0.7) | 5.9 (-0.3) | 4.8 (+0.3) | 18.0 (-0.1) | 4.3 (-0.0) | 5.8 (-0.4) | 3.7 (+0.1) | 4.7 (+0.7) | 2.5 (+0.1) | 2.0 (+0.4) | 1.9 (-0.1) |

8.6 → 8.7 total: L1 +2.1, L4a -0.5, L4b -0.7, L4c -0.3, L5 +0.2, L16 -0.3, L3 +0.1, L10 -0.5, L6 -0.2, L7 +0.6, L8 +0.3, L9 +0.2, L2 -0.1

### ironhands-vs-wolves (lever share %, 6 games single core; Δ vs previous step in pp)

| step | s/game | L1 | L4a | L4b | L4c | L5 | L16 | L3 | L10 | L6 | L7 | L8 | L9 | L2 |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 8.6 | 2.60 | 16.7 | 18.4 | 11.8 | 9.8 | 5.2 | 10.9 | 3.4 | 4.5 | 3.2 | 4.3 | 1.9 | 2.2 | 1.6 |
| +AI2 bd6b50f4d…a7ce2e6f3 | 2.27 | 17.3 (+0.6) | 16.9 (-1.5) | 11.2 (-0.5) | 9.5 (-0.3) | 5.4 (+0.2) | 11.0 (+0.1) | 3.5 (+0.1) | 5.1 (+0.6) | 3.4 (+0.2) | 4.3 (+0.0) | 2.0 (+0.1) | 2.4 (+0.1) | 1.5 (-0.1) |
| +Y1 67530a3b0 | 2.52 | 17.3 (-0.0) | 18.3 (+1.3) | 11.2 (-0.1) | 9.6 (+0.1) | 5.1 (-0.4) | 10.8 (-0.2) | 3.3 (-0.2) | 4.5 (-0.6) | 3.3 (-0.1) | 4.3 (+0.0) | 1.8 (-0.2) | 2.3 (-0.1) | 1.6 (+0.1) |
| +AI1 0ef783732 | 2.38 | 18.7 (+1.4) | 17.3 (-0.9) | 11.1 (-0.1) | 9.5 (-0.1) | 5.2 (+0.2) | 10.8 (+0.0) | 3.2 (-0.1) | 4.8 (+0.3) | 3.3 (+0.0) | 4.2 (-0.1) | 1.8 (-0.0) | 2.4 (+0.1) | 1.6 (-0.0) |
| +AI3 4d38d224a | 2.50 | 20.3 (+1.6) | 17.4 (+0.1) | 10.6 (-0.5) | 9.3 (-0.2) | 5.2 (-0.1) | 10.8 (-0.0) | 3.2 (+0.0) | 4.5 (-0.3) | 3.3 (-0.0) | 4.1 (-0.1) | 1.7 (-0.0) | 2.2 (-0.2) | 1.5 (-0.1) |
| +AI3 17c38ef6d | 2.51 | 19.4 (-0.9) | 17.5 (+0.1) | 11.2 (+0.5) | 9.4 (+0.1) | 5.0 (-0.2) | 10.2 (-0.6) | 3.3 (+0.1) | 4.9 (+0.4) | 3.2 (-0.1) | 4.0 (-0.1) | 1.7 (+0.0) | 2.5 (+0.3) | 1.8 (+0.3) |
| +AI1 98b521f87 (=8.7) | 2.18 | 18.7 (-0.7) | 16.6 (-0.9) | 11.2 (-0.0) | 9.2 (-0.2) | 5.6 (+0.6) | 10.7 (+0.5) | 3.4 (+0.1) | 4.6 (-0.3) | 3.4 (+0.2) | 4.4 (+0.4) | 1.9 (+0.2) | 2.3 (-0.2) | 1.5 (-0.3) |

8.6 → 8.7 total: L1 +2.0, L4a -1.8, L4b -0.6, L4c -0.6, L5 +0.4, L16 -0.3, L3 +0.1, L10 +0.1, L6 +0.2, L7 +0.1, L8 -0.0, L9 +0.1, L2 -0.1

**Reading:**
- **AI1 0ef783732: L1 +1.5 / +1.4 pp.** This is the cost of the rigorous prefilter, a correctness fix that ships regardless.
- **AI1 98b521f87: L1 −0.7 pp on ironhands** (orks flat), matching AI1's −9% by profile.
- **AI2's set: L4a −1.5 pp on ironhands.** Its L16 terrain part does not show separately, because Y1's cache was already in 8.6.
- Over the whole of 8.6 → 8.7, L1 is +2.0 pp and AI thinking (L4a + L4b) is −1.2 / −2.4 pp. Wall time is flat.

## Shares on 8.7 (8-game profiles) and the exact-lever gap

| lever | orks | ironhands |
|---|---|---|
| L16 engine tail | 16.4% | 10.8% |
| L4a AI movement | 15.5% | 16.7% |
| L4b AI other | 12.8% | 11.1% |
| L1 LOS | 11.0% | 18.6% |
| L4c driver staging | 6.0% | 9.9% |
| L10 codex | 5.9% | 4.7% |
| L5 availableActions | 4.7% | 5.3% |
| L3 window offers | 4.7% | 3.3% |

| root | realistic exact | stretch | needed (8.5-session terms) |
|---|---|---|---|
| orks | ×1.61 | ×2.44 | ×1.69 |
| ironhands | ×1.71 | ×2.76 | ×3.50 |

Ceilings are as in tree 6; L12 and L14 are not counted. USER-DECISION levers are reported only, not applied.
