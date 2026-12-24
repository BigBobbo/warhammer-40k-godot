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

The tables are identical across every tree (exact). Where the time goes: [g20-cost.md](g20-cost.md).
