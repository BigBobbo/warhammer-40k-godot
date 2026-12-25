# Perf integration trees (SIM)

Every perf session measures on the same tree. Each `perf-tree-<n>.sh` rebuilds one
integration tree from pushed SHAs: claude/w40k-sim at a fixed commit, the listed
perf heads merged in order (`-X ours`), then the hand resolutions (embedded patch).
It ends by checking the tree hash, so everyone's tree is byte-identical.

    git worktree add --detach ../perf-tree origin/claude/w40k-sim   # any clean checkout
    cp ../perf-tree/web/packages/sim/perf/perf-tree-9.sh /tmp/      # the script checks out the base: run a copy
    cd ../perf-tree && bash /tmp/perf-tree-9.sh                     # -> "perf tree 9 OK: dbdb1ed9…"  (then: cd web && npm install)

Measure there with `web/packages/whatif/scripts/bench-game.ts` (s/game, `--check` hashes)
and `exit-harness.ts` (3 options x 200, `--root`, `--until-round`). These scripts are
not part of any package build or test.

| tree | tree hash | base | heads |
|---|---|---|---|
| 1 | e787ba26dae793dc011328374cd0af6a55624fb0 | claude/w40k-sim 4f424964 | C1 0d78bd38, Y3 d37f4937, Y4 de0e14f2, Y6 39fb2a5b, Z1 90fbcd2c, Z3b 83ab6395, Z5 f2418c92, AI1 df53188c, AI2 310e05b4, AI3 264fd8dc, AI4 b9bd8517, Z4 cb4544ae |
| 2 | 522b448c55706a1191ab132edf8ee210743ee0ee | claude/w40k-sim 4f424964 | tree 1 + Y1 e151af7f (ScoringPhase availableActions: tree 1 stops every game at R1 SCORING) + Y2 24c01a3c |

| 3 | 93d5bceae31043ea8094aae0c13034cca8751973 | claude/w40k-sim 4f424964 | tree 2 + AI4 00209271 + Y4 26523be1 + Z5 0aed9847 + AI4 33039910 + AI1 f83e0770 + AI2 d5eea32b + Z1 71e7a319 + Z3b 8fdcf2bd + Y6 409a2309 (both roots play full games) |
| 4 | ff00ca2925072fc634218e143e70b43786477828 | claude/w40k-sim 4f424964 | tree 3 + AI2 79b7495c (with Y3 dad60b4f) + Z1 034b4d42 + Z5 64c2ff5c + Z4 0fbf194f; bit-identical to tree 3 |
| 5 | f26edf4ebf4f495d1ecfafa2d4e090a439e514d5 | claude/w40k-sim 4f424964 | tree 4 + AI2 79b73e47 + AI3 128cbcad + Y4 d4a5f37d + Y3 594da59a; bit-identical to tree 4 |
| 6 | 57c9dd65722d4b78aadfe12cabd1f7c7c56df434 | claude/w40k-sim 4f424964 | tree 5 + AI1 d2a85c76 + AI3 90149c86 + AI2 2e83685a + Z5 80a63f37 + Y3 6d61aac7 (one leaving-phase rebuild, Y6 8accde0d folded) + Y6 87f2b955 + AI4 16eeaf29; sim games identical to the first tree-6 build b286ce97 (Y3 a2d26202); **not** bit-identical to tree 5 (Y6 ad045ff8b reads terrain polygons: new baselines) |
| 7 | 37487c97254795a25d555c81a5cf424f12effd27 | C1 3759df668 (cp3 9e6965f2) | + claude/w40k-sim 30dec74f + the tree-6 heads not in cp3 (-X ours) + Y3 6f6fdd78 + AI1 2c143e836 + Y5 21643b2b + AI2 d3b23ad7 + Z3 9e5a44e55 + Z5 c02938c2; games identical to tree 6 |
| 8 | 69ba6e1065795159051d1754a6cd700b27d1e445 | epic-bell cp4 7195771ae | + claude/w40k-sim 404951e1 + Y6 73d486d7 + Y3 6780cf64 + AI1 9242879e1 + Y5 21643b2b + AI2 7619c124 + Z3 9e5a44e5 + Z5 d3619514 + Y1 5d058a3d + Y4 351bab81 + Z4 179995fa + AI3 51ed3f80; games identical to trees 6 / 7 |
| 8.1 | 5aa9676a99f34f978d4de541a49d50e3e7a6177e | tree 8 | + Y6 31adc8ee + Z1 12b12de2 + Z5 64a591bf + AI1 745b850f + AI2 00ecba9a + C1 f8dd51ab + AI4 L4c patch (c84bd2ea) + C1 OC epoch-cache patch (1995eb8a); scenario harness / pins repaired; games identical to trees 6-8 |
| 8.2 | cbb4e61b3369b003651c095fec38831d6f64419b | tree 8.1 | + C1 a3ebeb78 + Z1 e70f0e9f + Y4 3e99ecfe + Y3 f58beeef + AI4 d184355b; C1 objective-control caches taken out (3x200 A/B: no gain); games identical to trees 6-8.1 |
| 8.3 | 04ac3d8a1af0e90ba9d43f212f13a37cd76cf188 | tree 8.2 | + AI2 f32ee315 + Y5 b7277469 + Y6 ec19fc63 + AI3 724bf7ce + AI1 7f1296a1 + AI4 584b58fe (b65d3ec6) + C1 movement L5 patch (9bac806b); games identical to trees 6-8.2 |
| 8.4 | 8369644a61ce67014e6e2fc84b126e3d15fae9dd | tree 8.3 | + AI2 88b409fb + Z1 fe8f3f31 + C1 90acc1af (314fe0dc1 loadSave layouts, e41deb92); games identical to trees 6-8.3 |
| 8.5 | 36ba00b9d3d6fd35d92915a566f0af6b3c6a3e8d | tree 8.4 | + AI2 ed581f87 + C1 tree83-c1-candidate.patch (2e6be72a) + Y2 5a6895a9; games identical to trees 6-8.4 (normal + freeze) |
| 8.6 | d6256a4f78af236b482d29b378f3a81046032dd2 | tree 8.4 | + AI2 47662510 (Y4 d41a7f5f) + C1 re-cut patch (623112bb) + Y2 5a6895a9 + C1 5386c711 + Y1 b5e08cb5 + AI1 f91605b5 + AI3 592eee98 + Y3 646c6bba + R1 1443fbd9; games identical to trees 6-8.5 (normal + freeze) |
| 8.7 | ef79003d4b39b72a241d3ba6cd342879200cebef | tree 8.6 | + AI2 bd6b50f4 / 5fc32da6 / 0e93ada4 / a7ce2e6f + Y1 67530a3b + AI1 0ef78373 + AI3 4d38d224 + AI3 17c38ef6 + AI1 98b521f8 (cherry-picks); games identical to trees 6-8.6 (normal + freeze) |
| 9 | dbdb1ed99f7bf5b5819d721e178c97a274067a74 | epic-bell cp12 (claude/w40k-sim d6bab8ccf) | + Y1 38e17e9e3 + AI3 627bbd3d7 (cherry-picks); games identical to cp12 (new baselines tree-9/perf9c: cp12's fight plug-in fix changes orks seeds 11/12 vs tree 7) |
Tree 1 cannot play a full game (no Y1 scoring availableActions); on tree 2 ironhands stops at R3 (SM Shadow Masters ai_decide). Use the newest tree (9).

## Tree 2 measurements (4 cores, idle; policy ai)

`tree-2/perf2-<root>.json` are bench-game `--save` baselines (seeds 11,12,13): an
optimisation on tree 2 must reproduce those hashes (`bench-game.ts --check <file>`).
`tree-2/profile-<root>.md`: cpuprofile of 8 games after 1 warm-up, module loading
and TS stripping excluded, top-25 self time with owner, owner totals, top inclusive.

| root | single-core s/game (seeds 11-13) | 3x200 on 4 workers | note |
|---|---|---|---|
| orks-vs-custodes | 1.12 s (2.60 ms/action), 3/3 game end | 189.1 s (3.17 play-outs/s), 600/600 game end | identical results to the pre-perf scratch (bit-identical); was 247.6 s |
| ironhands-vs-wolves | 0.74 s to the stop | 129.7 s, 0/600 finish | every game stops at R3 SHOOTING: SMDetachmentsA.ai_decide (sm11e_rule_shadow_masters, AI4 codex AI) |

## Tree 3 measurements (4 cores, idle; policy ai)

Baselines `tree-3/perf3-<root>.json` (seeds 11-13, `bench-game.ts --check`); profiles `tree-3/profile-<root>.md`
(8 games after 1 warm-up, module loading / TS stripping excluded).

| root | single-core s/game (seeds 11-13) | 3x200 full | 3x200 after 1 round | 3x200 after 2 rounds |
|---|---|---|---|---|
| orks-vs-custodes (root R1) | 1.15 s (2.67 ms/action), hashes 1329322069 / 2873932897 / 1442137514 | 163.4 s (3.67/s), 600/600 | 48.5 s (`--until-round 1`) | 111.2 s (`--until-round 2`) |
| ironhands-vs-wolves (root R2) | 3.00 s (4.36 ms/action), hashes 3777588043 / 1633203314 / 2485279787 | 413.8 s (1.45/s), 600/600 | 65.3 s (`--until-round 2`) | 215.0 s (`--until-round 3`) |

`--until-round N` is an absolute battle round: a root in round 2 needs N = 2 for "after one round".
orks full on the pre-perf scratch: 247.6 s (1.52x); its results are identical on trees 2 and 3.

## Tree 4 measurements (4 cores, idle; policy ai)

Bit-identical to tree 3 (`bench-game --check` against tree-3/perf3-*.json: OK on both roots);
baselines `tree-4/perf4-<root>.json` (same hashes), profiles `tree-4/profile-<root>.md`.

| root | single-core s/game (seeds 11-13) | 3x200 full | 3x200 after 1 round | 3x200 after 2 rounds |
|---|---|---|---|---|
| orks-vs-custodes | 0.82 s (tree 3: 1.15) | 145.6 s (tree 3: 163.4) | 38.0 s (48.5) | 78.9 s (111.2) |
| ironhands-vs-wolves | 2.16 s (tree 3: 3.00) | 375.0 s (tree 3: 413.8) | 51.9 s (65.3) | 185.0 s (215.0) |

## Tree 5 measurements (4 cores = all, idle; policy ai)

Bit-identical to tree 4 (`bench-game --check` OK both roots). The 3x200 runs used the timing
instrumentation of claude/w40k-sim ba3d501f (sim pool RunStats + exit-harness breakdown), overlaid
on the tree for the run only (the tree hash is the engine/AI code measured).

| root | single-core s/game | 3x200 full | after 1 round | after 2 rounds |
|---|---|---|---|---|
| orks-vs-custodes | 0.85 s (6 seeds, warm-up 2; tree 4: 0.82) | 141.0 s (tree 4: 145.6) | 37.2 s (38.0) | 82.6 s (78.9) |
| ironhands-vs-wolves | 2.11 s (2.16) | 369.9 s (375.0) | 53.6 s (51.9) | 174.4 s (185.0) |

Where the 3x200 wall time went (worker time = 4 x pool wall; scenario load ~0 ms: the engine data
loads inside the first play-out, i.e. in compute; aggregation after the pool 15-28 ms):

| run | wall s | compute | idle (start-up, messaging, tail) |
|---|---|---|---|
| orks full | 141.0 | 97.5% | 2.5% |
| orks after 1 round | 37.2 | 95.9% | 4.1% |
| orks after 2 rounds | 82.6 | 96.0% | 4.0% |
| ironhands full | 369.9 | 97.1% | 2.9% |
| ironhands after 1 round | 53.6 | 96.7% | 3.3% |
| ironhands after 2 rounds | 174.4 | 97.6% | 2.4% |

## Tree 6 measurements (4 cores = all, idle; policy ai)

Built as tree 5 (the script builds and checks it first), then seven heads merged `-X ours`, then one patch.
- The patch: Y3 a2d26202's segments.ts (the single leaving-phase rebuild, Y3 + Z4), the test/fixture side of Y6 / Z5 / AI4, the replayer `currentMismatch` re-declaration and sim game-setup `MAX = 120`.
- Y6's g16/g24 "Movement members are rebuilt" test is kept and passes on the unified rebuild. `tsc -b` is clean.
- Rebuilt with Y3 6d61aac7 instead of a2d26202, so Y6's counter fix is inside the single `rebuildLeavingPhaseState`.
  - `bench-game --check` against the tree-6 baselines: OK on both roots.
  - Engine `*segments*` tests 71/71. Sim tests: all pass except 2 stale scenario pins that also fail on tree 5 (lever-map.md).

Lever map to the 60 s budget: `tree-6/lever-map.md`. Exact levers give ~1.8× (orks) / ~2.0× (ironhands) at realistic ceilings, against 2.77× / 7.97× needed.

**Results differ from tree 5.** A bisect over the merge chain shows tree 5 + each head through Y3 is bit-identical; Y6 87f2b955 is where results change.
- Reverting single Y6 commits on tree 6 shows the cause is **ad045ff8b** "rules: terrainPieceInches reads Godot-typed terrain polygons". With it reverted, the tree-5 hashes come back.
- cb6bde67 and 2585b80f change nothing. Terrain was previously misread, so it now blocks LOS and movement: orks seed 11 goes from 368 to 445 actions.
- New baselines: `tree-6/perf6-<root>.json`.

AI1 d2a85c76 (epoch contract) was also measured alone, as tree 5 + AI1:
- bit-identical to tree 5;
- orks 3x200 145.2 s vs 141.0 s;
- single-core A/B within noise.

| root | single-core s/game | 3x200 full | actions/game (seeds 11-13) |
|---|---|---|---|
| orks-vs-custodes | 1.03 s (6 seeds, warm-up 2; tree 5: 0.85) | 166.0 s (tree 5: 141.0) | 489 (tree 5: 431) |
| ironhands-vs-wolves | 2.95 s (tree 5: 2.11) | 478.0 s (tree 5: 369.9) | 715 (tree 5: 687) |

- Orks is mostly longer games: ms/action 2.06, vs about 2.0 on tree 5.
- Ironhands is mostly costlier actions: 4.2 ms/action, up about 40%, from terrain LOS.
- Horizons, 3x200 on 4 workers (orks root starts R1, ironhands R2): orks after 1 round 38.4 s (tree 5: 37.2), after 2 rounds 85.1 s (82.6); ironhands after 1 round 61.0 s (53.6), after 2 rounds 204.6 s (174.4).

Profiles: `tree-6/profile-<root>.md`. The new #1 self entry on both roots is `segmentIntersectsSegmentPx` (ironhands 10.3%, orks 7.0%), via `isPointInPolygonPx`, which has no bbox rejection.

availableActions breakdown by phase and by callee (ironhands, orks for comparison): `tree-6/availableActions.md`.
- Shooting is 61% of it, almost all `hasEligibleTargets` → LOS.
- Its `memoHasEligibleTargets` never hits: 0 hits in 1959 calls, because each call comes after a write and so in a new epoch.

## Tree 7 measurements (4 cores = all, idle; policy ai)

**Build:** base C1 3759df668 (cp3 + C1's perf APIs) and claude/w40k-sim 30dec74f.
- The tree-6 heads cp3 lacks are merged `-X ours`; the six perf heads are merged and their conflicts resolved by hand (`perf-tree-7.sh` header).
- `tsc -b` is clean once AI4's new `e2e/**` include is dropped from `ai/tsconfig.json`: with it, `tsc -b` ran for more than 30 minutes on the ai project, against 8 s without it.

**Exactness:** games identical to tree 6 (`bench --check` vs `tree-6/perf6-*.json`, both roots), after every merge step. `tree-7/perf7-*.json` holds the same hashes.

| root | single-core s/game (A/B vs tree 6, mean of 2 runs) | 3x200 full | after 1 round | after 2 rounds |
|---|---|---|---|---|
| orks-vs-custodes | 1.20 (tree 6: 1.09) [*] | 149.2 s (A/B mean 152.8 / 145.7; tree 6 A/B 163.9 / 162.7; a third tree-7 run 165.9) | 37.8 s (38.4) | 87.6 s (85.1) |
| ironhands-vs-wolves | 2.88 (3.32) | 429.5 s (478.0) | **51.5 s** (61.0) | 182.5 s (204.6) |

[*] The first single-core A/B pair. The per-step table in `tree-7/lever-map.md` (2 passes) gives orks 1.04 vs 1.09, and the 8-game profiles 0.94 vs 1.08 s/game.
- Single-process orks timings vary by ±10% here; the back-to-back 3x200 A/B (−9%) is the most reliable orks figure.

Pool idle (Z5 guided shards): 0.4–0.7% on full games, 2–2.5% after 1 round.

Gates on tree 7: sim 74/74 (the two stale scenarios-ai pins pass with cp3's version), whatif 28/28, engine `*segments*` + `charge*` 120/120.

Profiles: `tree-7/profile-<root>.md`. Lever map, per-step attribution and what tree 7 bought: `tree-7/lever-map.md`.

## Tree 8 measurements (4 cores = all, idle; policy ai)

**Build:**
- Base epic-bell checkpoint 4 (7195771ae). cp4 alone plays the tree-5 games: it lacks Y6's terrain-polygon fix ad045ff8b. So Y6 73d486d7 is merged first, and every later step is checked against `tree-7/perf7-*.json`.
- Hand resolutions are listed in the `perf-tree-8.sh` header.

**Gates:** `tsc -b` clean (after `npm install`, for the new game-test workspace); sim 74/74; whatif 31/31; engine segments / charge / epoch / eligibility / engagement / objective 297/297.

| root | 3x200 full (A/B vs tree 7) | after 1 round | after 2 rounds |
|---|---|---|---|
| orks-vs-custodes | **127.7 s** (123.0 / 132.5; tree 7 145.1 / 152.0) | 34.8 s | 75.0 s |
| ironhands-vs-wolves | **311.0 s** (tree 7 417.0) | 42.0 s | 149.4 s |

Profiles: `tree-8/profile-<root>.md`. Lever map, registry and remaining gap: `tree-8/lever-map.md`.

## Tree 8.1 measurements (4 cores = all, idle; policy ai)

| root | 3x200 full (A/B vs tree 8) | after 1 round | after 2 rounds |
|---|---|---|---|
| orks-vs-custodes | **116.1 s** (116.5 / 115.7; tree 8 131.6 / 129.8) | 28.3 s | 60.5 s |
| ironhands-vs-wolves | **266.5 s** (tree 8 288.3) | 34.2 s | 125.5 s |

Notes:
- **Tree 8's scenario suites failed:** the tree-8 build fails the engine scenario suites (the Y3-merge harness / pins). The 8.1 build repairs them (scenarios 715/715). Use 8.1.
- **Details:** what went in, the C1 objective-control A/B (kept), AI1 vs Z5 cache stacking, lever shares with who is working on each, and the remaining gap are all in `tree-8.1/lever-map.md`.

## Tree 8.2 measurements (4 cores = all, idle; policy ai)

| root | 3x200 full (A/B vs 8.1, same session) | after 1 round | after 2 rounds |
|---|---|---|---|
| orks-vs-custodes | **114.2 s** (113.7 / 114.6; 8.1 114.2 / 115.7) | 33.2 s | 66.1 s |
| ironhands-vs-wolves | **275.9 s** (8.1 286.5) | 38.2 s | 126.6 s |

C1's objective-control epoch caches: 3x200 A/B on 8.2 shows no gain (+2.2% / +2.4%), so they are out of 8.2. Details, lever shares, owners and the gap: `tree-8.2/lever-map.md`.

## Tree 8.3 measurements (4 cores = all, idle; policy ai)

| root | 3x200 full (A/B vs 8.2, same session) | after 1 round | after 2 rounds |
|---|---|---|---|
| orks-vs-custodes | **108.1 s** (104.1 / 112.2; 8.2 105.6 / 116.9) | 27.3 s | **57.8 s** |
| ironhands-vs-wolves | **244.8 s** (8.2 276.5) | 32.8 s | 116.8 s |

The 600-game outcome tables of 8.2 and 8.3 are identical on both roots, including after AI4's disembark AI.
Details, owners and the gap: `tree-8.3/lever-map.md`.

## Tree 8.4 measurements

Same-session chain 8.3 -> 8.4: orks 106.9 -> 106.1 s, ironhands 246.9 -> 240.1 s (3x200, W=4).
After 1 / 2 rounds: orks 26.8 / 57.1 s, ironhands 33.1 / 110.8 s. Per-step table: `tree-8.4/README.md`.

## Tree 8.5 measurements

Same-session chain 8.4 -> 8.5: orks 110.2 -> 104.3 s, ironhands 242.3 -> 209.9 s (3x200, W=4).
After 1 / 2 rounds: orks 22.7 / 49.3 s, ironhands 29.1 / 102.8 s. Details: `tree-8.5/README.md`.

## Tree 8.6 measurements

Same-session chain 8.5 -> 8.6: orks 127.2 (133.8 / 120.6) -> 120.3 s, ironhands 276.9 -> 276.9 s (3x200, W=4; this session's machine is ~15% slower than 8.5's).
After 1 / 2 rounds: orks 33.1 / 65.2 s, ironhands 39.4 / 139.9 s. Per-step lever deltas: `tree-8.6/README.md`.

## Tree 8.7 measurements

Same-session chain 8.6 -> 8.7: orks 146.2 -> 142.1 s (-2.8%), ironhands 324.4 -> 324.4 s (3x200, W=4; host ~20% slower than the 8.6 session).
After 1 / 2 rounds: orks 35.7 / 76.1 s, ironhands 47.6 / 191.8 s. Per-step lever deltas: `tree-8.7/README.md`.

## Tree 9 measurements

Same-session chain cp12 -> tree 9: orks 162.0 -> 157.7 s (-3%), ironhands 351.0 -> 322.2 s (-8%) (3x200, W=4; host ~1.3-1.5x slower than the 8.x sessions).
After 1 / 2 rounds: orks 43.2 / 83.4 s, ironhands 50.4 / 163.4 s. Mid-game 3x200 (g20 R2, browser): 135.4 -> 108.5 / 113.6 s (-18%). Details: `tree-9/README.md`.
