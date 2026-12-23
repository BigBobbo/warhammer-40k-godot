# AI1: L1 (targeting + LoS) exact levers, wave 8 (SIM trees 8.5 / 8.6)

All three are exact, with an assertion mode that recomputes and compares, and were checked with
`bench-game --check` on both roots (normal and `W40K_OWNED_FREEZE=1`).

| commit | lever | assertion mode | measured |
|---|---|---|---|
| 0ef783732 | LoS piece prefilter on AI3's rigorous bounds (`segmentMissesPolygonPx`): correctness fix of 522b5dbaa/f91605b5a | `los-prefilter-exact.test.ts` | +~30% inside `enhancedHasLos` vs f91605b5a (cost of exactness) |
| 98b521f87, 41c575794 | `hasEligibleTarget`: hasEligibleTargets as an existence check (same answers, same logs) | `W40K_ASSERT_HET=1` | ironhands hasEligibleTargets -20% in-process, 6.62% -> 6.05% of profile; orks flat |
| 840bb8480 | pair scans reused across epochs | `W40K_ASSERT_PAIRSCAN=1` | L1 share ironhands 14.56% -> 13.51%, orks 8.69% -> 7.99% (tree 8.6, 6 games per root, 2 runs each, single core) |

## Pair-scan reuse (840bb8480), design

`checkTargetVisibilityCore` (non-Indirect) answers through a PairScan: the alive, positioned
(actor model, target model) pairs sorted by distance, tested lazily (hidden gate && LoS) only as far
as a query's range reaches. It was kept per epoch, so every write rebuilt it.

- Content (`SharedScan`): pairs as model indices, progress (`next`, `found`), and every target-side
  hidden input the tests read (isModelHidden per target model, detection base, codex detection bonus).
- Kept per content-tracked board, keyed on the terrain (array + terrainVersion), then the actor's and
  the target's alive, positioned models' geometry (`modelKeyPart`, the shared LoS table's key halves).
- Reuse only when every recorded hidden input reads the same in the current epoch (with its state and
  codex context); otherwise rebuilt. Distances and LoS read only geometry + terrain.
- The codex context is NOT in the key: about 80 new contexts per game made reuse 6%; without it 71%.
  Only the re-read hidden inputs see the context.
- Measured before building (tree 8.6, ironhands, 6 games): 68% of scan builds repeated an earlier one
  exactly; those repeats cost ~285 ms of ~9 s. Most remaining L1 is first-time LoS (25.8k
  `enhancedHasLos` runs, 20.8k unique).

## What is left in L1

First-time LoS computation (~5.4% of ironhands game time on 8.6) and per-call overhead around the
scans. Unprototyped idea: prove a pair blocked by one dense piece whose edge every sample line
crosses well outside the 1e-5 band, without testing all n x m lines.
