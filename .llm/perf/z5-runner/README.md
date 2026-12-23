# What-if runner overhead: browser vs Node, same workload (session Z5, task #12)

Reproduces the numbers reported to the coordinator on 2026-12-22 (SIM perf tree 5, f26edf4e,
built by `web/packages/sim/perf/perf-tree-5.sh` from claude/w40k-sim a11c923d).

| run (3 x 200, orks-vs-custodes calc root, 3 options, 4 workers) | base | guided shards (c02938c2f) |
|---|---|---|
| browser `whatif/scripts/e2e-ai.ts` | 149.8 s (4.00/s) | 135.8 s (4.42/s) |
| Node, the same captured branch (`node-rerun.ts`) | 156.5 s | 148.3 s |

browser/Node 0.96x (base), 0.92x (guided); all 600 play-out results identical per
(option, seed) between browser-guided, Node-base and Node-guided. Round-1 horizon, guided:
37.9 s (15.84/s), idle tail <= 231 ms. The 1.3-1.5x reported earlier compared different
workloads (the exit harness root / options vs the what-if page's).

## Files

- `probe.patch` (scratch instrumentation, not for merging), against tree 5:
  - `sim/src/pool.ts`: `globalThis.__poolStats` per run (wall, per-worker busy / first start /
    idle tail / main-thread gap / shard ms); also switches to `planGuidedShards` (now on the
    branch as c02938c2f).
  - `whatif/src/controller.ts`: `globalThis.__lastBranch` (the exact branch the Run button
    starts: state, choices, start phase, scenario, policy, n, seed base, horizon, baseline) and
    `__lastReport`.
  - `whatif/scripts/e2e-ai.ts`: prints `POOLSTATS ...` and writes `last-branch.json` /
    `last-results.json` to the out dir.
- `node-rerun.ts`: re-runs a captured `last-branch.json` with `createNodePool` (exit scenario,
  `{policy: 'ai'}`) and writes the per-play-out results for comparison.

## Procedure

```bash
# in a tree-5 worktree with node_modules (copy, not a symlink: @w40k/* must resolve inside it)
git apply .llm/perf/z5-runner/probe.patch
cp .llm/perf/z5-runner/node-rerun.ts web/packages/whatif/scripts/_node-rerun.ts
cd web/packages/whatif
node scripts/e2e-ai.ts --n 200 --workers 4 --out OUT          # browser; POOLSTATS line, OUT/last-*.json
node scripts/_node-rerun.ts OUT/last-branch.json 4 OUT/node-results.json
# compare OUT/last-results.json with OUT/node-results.json (JSON equality per option / index)
```
