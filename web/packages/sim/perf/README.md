# Perf integration trees (SIM)

Every perf session measures on the same tree. Each `perf-tree-<n>.sh` rebuilds one
integration tree from pushed SHAs: claude/w40k-sim at a fixed commit, the listed
perf heads merged in order (`-X ours`), then the hand resolutions (embedded patch).
It ends by checking the tree hash, so everyone's tree is byte-identical.

    git worktree add --detach ../perf-tree origin/claude/w40k-sim   # any clean checkout
    cp ../perf-tree/web/packages/sim/perf/perf-tree-1.sh /tmp/      # the script checks out the base: run a copy
    cd ../perf-tree && bash /tmp/perf-tree-1.sh                     # -> "perf tree 1 OK: e787ba26…"

Measure there with `web/packages/whatif/scripts/bench-game.ts` (s/game, `--check` hashes)
and `exit-harness.ts` (3 options x 200, `--root`, `--until-round`). These scripts are
not part of any package build or test.

| tree | tree hash | base | heads |
|---|---|---|---|
| 1 | e787ba26dae793dc011328374cd0af6a55624fb0 | claude/w40k-sim 4f424964 | C1 0d78bd38, Y3 d37f4937, Y4 de0e14f2, Y6 39fb2a5b, Z1 90fbcd2c, Z3b 83ab6395, Z5 f2418c92, AI1 df53188c, AI2 310e05b4, AI3 264fd8dc, AI4 b9bd8517, Z4 cb4544ae |
