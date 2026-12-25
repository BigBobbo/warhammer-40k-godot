# g20-reserves by checkpoint (tracked target, not a gate)

The user decision of 2026-12-23 met Phase 4 on the two calc roots. g20 is tracked instead.

The setup: g20 Orks vs Custodes at R2 · P1 · Movement (6 Ork units in reserves), the what-if page in
Chromium (`web/packages/whatif/scripts/e2e-midgame.ts --n 200 --workers 4`), 3 options × 200 AI play-outs
to the end of R2, seed 4020, on the same 4-core VM. Each cell holds two runs (the e2e's run and its
reproducibility rerun). Node runs come from `exit-harness.ts --root g20-reserves` (different options).

| tree | browser, run / rerun | Node (exit-harness) | note |
|---|---|---|---|
| cp13 (claude/w40k-sim 167d2e42b) | 122.0 / 116.2 s | 156.2 s | |
| perf tree 9.4 on cp13 (e43f17b3) | 89.0 / 75.8 s | 99.2 / 101.4 s | 7 perf commits ([perf-tree-9.4.sh](perf-tree-9.4.sh)) |
| tree 9.4 + AI1 reserves memo (bcb4a5654) | 60.2 / 49.6, 79.2 / 67.9 s | — | −8% (noisy); memo parked (net 0.6% in Node, about 120 MB per worker) |
| cp15 (f7e3ec3f3, claude/w40k-sim b6fe095de) | 128.9 / 118.2 s | — | 1 of tree 9.4's 7 commits (Y1 38e17e9e3); the rest wait for the train |
| cp16 (7b3bbb8ad, claude/w40k-sim e1864f7e0) | 75.8 / 66.9 s | 88.1 s | all 7 of tree 9.4's commits are ancestors (AI2's attached index included); C1's lever 5 not yet; the defect switch is on its faithful default |

**2026-12-25, a slower host** (the container restarted; same 4-core Xeon label, about 1.5x slower): the cp16 row run
again in this session gives 120.1 / 101.6 s, so compare only within the block below. Same seed, n 200, W 4.

| tree | browser, run / rerun | note |
|---|---|---|
| cp16 (claude/w40k-sim e1864f7e0), rerun on this host | 120.1 / 101.6 s | the reference for this host |
| wave-10 end (epic-bell a7d4ea926, claude/w40k-sim 2272e93e2), 3 runs | 126.4 / 116.5, 127.3 / 95.1, 132.6 / 96.8 s (mean 128.8 / 102.8) | about +7% / +1% on cp16 (one cp16 sample) |
| + AI1 reserves memo (bcb4a5654), 3 runs interleaved with the above | 128.0 / 112.0, 130.5 / 95.6, 115.7 / 102.9 s (mean 124.7 / 103.5) | -1.5% over the 6 pairs: within the noise; the memo stays parked |

All 12 runs reproducible, tables identical base vs memo. The third option ("Push one unit 4\"") is a BoardUI drag since
the wave-10 board swap (Z4), so its row differs from the cp16 one (70% / +4.1 then, 75.5% / +5.2 now); the other two
rows are unchanged.

The tables are identical across every tree with the same options (exact). Where the time goes: [g20-cost.md](g20-cost.md).
