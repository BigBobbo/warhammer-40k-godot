# Perf integration trees (SIM)

Every perf session measures on the same tree. Each `perf-tree-<n>.sh` rebuilds one
integration tree from pushed SHAs: claude/w40k-sim at a fixed commit, the listed
perf heads merged in order (`-X ours`), then the hand resolutions (embedded patch).
It ends by checking the tree hash, so everyone's tree is byte-identical.

    git worktree add --detach ../perf-tree origin/claude/w40k-sim   # any clean checkout
    cp ../perf-tree/web/packages/sim/perf/perf-tree-2.sh /tmp/      # the script checks out the base: run a copy
    cd ../perf-tree && bash /tmp/perf-tree-2.sh                     # -> "perf tree 2 OK: 522b448c…"

Measure there with `web/packages/whatif/scripts/bench-game.ts` (s/game, `--check` hashes)
and `exit-harness.ts` (3 options x 200, `--root`, `--until-round`). These scripts are
not part of any package build or test.

| tree | tree hash | base | heads |
|---|---|---|---|
| 1 | e787ba26dae793dc011328374cd0af6a55624fb0 | claude/w40k-sim 4f424964 | C1 0d78bd38, Y3 d37f4937, Y4 de0e14f2, Y6 39fb2a5b, Z1 90fbcd2c, Z3b 83ab6395, Z5 f2418c92, AI1 df53188c, AI2 310e05b4, AI3 264fd8dc, AI4 b9bd8517, Z4 cb4544ae |
| 2 | 522b448c55706a1191ab132edf8ee210743ee0ee | claude/w40k-sim 4f424964 | tree 1 + Y1 e151af7f (ScoringPhase availableActions: tree 1 stops every game at R1 SCORING) + Y2 24c01a3c |

Tree 1 cannot play a full game (no Y1 scoring availableActions): use tree 2.

## Tree 2 measurements (4 cores, idle; policy ai)

`tree-2/perf2-<root>.json` are bench-game `--save` baselines (seeds 11,12,13): an
optimisation on tree 2 must reproduce those hashes (`bench-game.ts --check <file>`).
`tree-2/profile-<root>.md`: cpuprofile of 8 games after 1 warm-up, module loading
and TS stripping excluded, top-25 self time with owner, owner totals, top inclusive.

| root | single-core s/game (seeds 11-13) | 3x200 on 4 workers | note |
|---|---|---|---|
| orks-vs-custodes | 1.12 s (2.60 ms/action), 3/3 game end | 189.1 s (3.17 play-outs/s), 600/600 game end | identical results to the pre-perf scratch (bit-identical); was 247.6 s |
| ironhands-vs-wolves | 0.74 s to the stop | 129.7 s, 0/600 finish | every game stops at R3 SHOOTING: SMDetachmentsA.ai_decide (sm11e_rule_shadow_masters, AI4 codex AI) |
