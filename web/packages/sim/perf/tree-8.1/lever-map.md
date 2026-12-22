# Lever map on tree 8.1 (SIM)

Tree 8.1 = **5aa9676a** (`perf-tree-8.1.sh`, which builds tree 8 first).
- Games are identical to trees 6–8: `bench --check` against `tree-7/perf7-*.json` after every merge / patch step. `tree-8.1/perf81-*.json` holds the same hashes.

**Budget:** 3×200 in under 60 s at W = 4.

| root | tree 8 | tree 8.1 | needed now |
|---|---|---|---|
| orks-vs-custodes | 130.7 s | **116.1 s** (−11%) | **1.93×** |
| ironhands-vs-wolves | 288.3 s | **266.5 s** (−7.6%) | **4.44×** |

- Back-to-back A/B. Orks is the mean of 2 runs each: tree 8 131.6 / 129.8 s, tree 8.1 116.5 / 115.7 s. Ironhands is 1 run each.
- Tree 8 measured slower in its own session (127.7 s / 311.0 s), which gives an idea of the session-to-session spread.

## 3×200 at W = 4, tree 8.1

| root | full game | after 1 round | after 2 rounds |
|---|---|---|---|
| orks | 116.1 s | **28.3 s ✓** | **60.5 s** (just over) |
| ironhands | 266.5 s | **34.2 s ✓** | 125.5 s |

## What went in

| head | lever | note |
|---|---|---|
| Y6 31adc8eec | L6 / L12 | fight / scoring C1 clone APIs and owned stores; fight log lines as thunks |
| Z1 12b12de2d | L10 | Orks / Custodes faction gate + cheaper hooks / common helpers |
| Z5 64a591bfa | L10 | `oc_bonus` per tracked-state epoch (SM / SW); supersedes d3619514c |
| AI1 745b850f5 | L1 | visibility hook cache (`detection_range_bonus` / `cannot_be_hidden`) |
| AI2 00ecba9a2 | L3 | codex `unitDistanceInches` prepared + far-pair pruning; the harness pipeline snippets |
| C1 f8dd51abe | L6 | clone swaps + core exports |
| AI4 L4c engine patch (c84bd2ead) | L4c | movement validate prepared per unit move, terrain memo on array identity; patch file, Y3 to land it |
| C1 objective-control epoch caches (1995eb8ab) | L2b | patch file; **kept** after the A/B below; C1 asked to commit it |

- **Not in:** AI4 a182dabe3 (driver clone swaps). It is not on any pushed branch (`git ls-remote` / commit search find nothing).
- **AI1 745b850f5 on top of Z5's SM cache** (ironhands, 8 games, `tools/incurl.mjs`): visibility `hookSum` 0.50 → 0.39%, `hookAny` 0.11 → 0.09%, total self time within noise.
  - The two stack with ~0.1 pt gain: they are not redundant, but neither is big.
  - AI1's covers every faction's hooks; Z5's only SM `detection_range_bonus`.
  - Keep both. If one has to go, drop Z5's (AI1's is the superset).

**C1 objective-control patch A/B** (tree 8.1 without / with, s/game, 6 seeds, warm-up 2, median of 3 alternating):

| | without | with | change |
|---|---|---|---|
| orks | 0.91 | 0.86 | −5.5% |
| ironhands | 2.06 | 1.91 | −7.3% |

- Runs are noisy (orks without: 0.91 / 0.83 / 1.11), but the median clears the ≥ 2% ironhands rule. Kept.

**Scenario suites fixed.** The tree-8 build failed engine `scenarios-engine*.test.ts` (13 + 22 tests). My tree-8 gates did not run them.
- **Cause:** in the Y3 merge I kept ours for `test/support/scenarios/harness.ts` and the expected pins, which dropped Y3's harness additions (`use_window_offer`, `tree` helpers).
- **8.1 fix:**
  - The harness is a real 3-way merge (cp3 base, ours, Y3) with both sides' additions.
  - Each scenario's pin is taken from whichever side (ours / Y3) matches this tree's actual run; 0 matched neither.
  - Engine scenarios 715/715.

**Gates on 8.1:** `tsc -b` clean; sim 74; whatif 31; engine 349 (segments, charge, epoch, eligibility, engagement, objective, terrain / wall memo, visibility, codex faction gate) + 173 objective tests + scenarios 715.

## Lever shares, tree 8 → tree 8.1 (8-game profiles; total self −11% orks, −19% ironhands)

| # | lever | orks | ironhands | realistic | owner working on it now |
|---|---|---|---|---|---|
| L1 | targeting + LOS | 8.1 → 8.2% | 16.8 → **16.1%** | 60% | **AI1** (last push 745b850f5, 22:07); the content-keyed (shooter, target) LOS cache is still the big open item |
| L4a | AI thinking: movement | 12.8 → **13.8%** | 13.7 → **14.9%** | 35% | **AI3** (last push 51ed3f80e, 21:41) |
| L4b | AI thinking: other | 13.5 → **14.6%** | 11.2 → **11.8%** | 25% | **no one announced**: AI2 moved to L3; AI1 (shooting) / AI4 (driver) have not claimed it |
| L4c | AI movement driver: stage + confirm | 8.6 → 6.3% | 11.2 → 9.5% | 30% | **AI4** + **Y3** (AI4's patch in; a182dabe3 pending) |
| L16 | engine tail | 17.8 → 19.2% | 10.5 → 11.4% | 15% | phase owners |
| L10 | codex helpers | 7.6 → 5.5% | 5.0 → 4.8% | 40% | Z1 / Z5 / Z4 (in) |
| L5 | availableActions (rest) | 5.1% | 6.9% | 50% | Y5 / Y3 (in), Y6 fight (open) |
| L3 | window offers | 5.0% | 4.3 → 3.5% | 50% | **AI2** |
| L6 / L7 | clones / GC | 4.0 / 5.5% | 3.5 / 5.4% | 90 / 40% | C1 + swaps |
| L11, L12, L8, L9, L2, L13, L14 | small | 11.0% together | 11.9% together | — | as in tree-8 registry |

**Cumulative from tree 8.1** (1/(1−Σ share×ceiling)):

| root | realistic | stretch | needed |
|---|---|---|---|
| orks | ×1.61 (≈72 s) | ×2.52 (≈46 s) | ×1.93 |
| ironhands | ×1.70 (≈156 s) | ×2.83 (≈94 s) | ×4.44 |

- **Orks:** the realistic exact levers leave ≈72 s, a gap of ×1.2. Stretch would meet the budget.
- **Ironhands:** ≈156 s realistic, a gap of ×2.6. Not reachable at W = 4 even at stretch.
- L4a and L4b (AI thinking, 26–28% together) are now the largest exact shares. L4b has no active owner.

## USER DECISION levers (not applied)

| lever | tree 8.1 | with the realistic exact levers |
|---|---|---|
| Horizon: after 1 round | orks 28.3 s ✓, ironhands 34.2 s ✓ | ✓ |
| Horizon: after 2 rounds | orks 60.5 s (≈ the budget), ironhands 125.5 s | orks ≈38 s ✓, ironhands ≈74 s ✗ |
| W = 8 | orks ≈58 s ✓, ironhands ≈133 s | orks ≈36 s ✓, ironhands ≈78 s ✗ |
| W = 16 | ironhands ≈67 s | ironhands ≈39 s ✓ |
| Fewer play-outs (n = 100), cheaper policy, adaptive stopping, per-root budget | see `tree-6/lever-map.md` | |
