# Tree 9 (SIM)

Tree 9 = **dbdb1ed9** (`perf-tree-9.sh`) = epic-bell checkpoint 12 (0b6e0b750, merged into claude/w40k-sim d6bab8ccf) + two cherry-picks:

| step | commit | what |
|---|---|---|
| s1 | Y1 38e17e9e3 | within / distance / gap to objective over the cached host areas |
| s2 | AI3 627bbd3d7 | reserves: `evaluateAllObjectives` computed once per `decideReservesArrival`, later calls replay its side effects |

AI1 840bb8480 + 41c575794, AI3 1846296f1 and AI2 f8a0448ed are already in cp10–cp12. Not yet pushed by their owners:
- AI3: the `ai/src/context.ts` gap switch (pre-measured about −3% mid-game);
- AI2: the `attachedUnitTargetId` index.

**New baselines (`perf9c-*.json`, cp12).** cp12's fix commit 0b6e0b750 (the AI fight plug-in reads Godot's `FightPhase.get_available_actions` view) changes orks-vs-custodes seeds 11 and 12 against tree 7. cp12^ (236b3714a) still matches tree 7, and ironhands is unchanged.

**Exactness:**
- After each step, `bench --check` is identical to cp12 on both roots, in normal and `W40K_OWNED_FREEZE=1` mode.
- The 600-game outcome tables of cp12 and tree 9 are identical on both roots.
- Mid-game: tree 9 in Node replays cp12's browser run 600/600 identically (seed, stop, round, phase, VP, actions, winner).
- The recipe was verified from a clean worktree.

**Gates on cp12 (claude/w40k-sim d6bab8ccf):** engine 4166/0, sim 87/0, whatif 33/0, `tsc -b` clean.

## Same-session 3×200 at W = 4 (interleaved)

The host was about 1.3–1.5× slower during this session than in the 8.x sessions. A cp11 vs cp12 single-core A/B rules out cp12 as the cause: cp12 ran 1.12–1.23 s/game and cp11 1.29–1.33 s/game. Compare within the table.

| tree | orks full (2 runs) | ironhands full |
|---|---|---|
| cp12 | 165.8 / 158.2 s | 351.0 s |
| **tree 9** | 160.9 / 154.6 s (**−3%**) | **322.2 s (−8%)** |

| tree 9, horizon | after 1 round | after 2 rounds |
|---|---|---|
| orks | 43.2 s ✓ | 83.4 s |
| ironhands (`--until-round 2` / `3`, as earlier trees) | 50.4 s ✓ | 163.4 s |

## Mid-game (g20 Orks vs Custodes, R2 · P1 · MOVEMENT → end of R2, 3 × 200, W = 4, seed 4020)

`scripts/e2e-midgame.ts`, browser Web Workers, A/B interleaved ×2:

| tree | run 1 | run 2 |
|---|---|---|
| cp12 | 135.4 s | 135.4 s |
| **tree 9** | **108.5 s** | **113.6 s** (**−18%**) |

Every run's second pass with the same seed gives the identical table. The gain is AI3's reserves memo; Y1's pick is neutral in play-outs (see the Y1 note in the SIM log).

## Shares on tree 9 (8-game profiles)

| lever | orks | ironhands |
|---|---|---|
| L16 engine tail | 17.9% | 11.2% |
| L4a AI movement | 15.1% | 16.4% |
| L4b AI other | 12.7% | 11.3% |
| L1 LOS | 10.3% | 17.0% |
| L4c driver staging | 5.6% | 9.1% |
| L10 codex | 6.6% | 5.0% |
| L5 availableActions | 4.6% | 6.3% |
| L3 window offers | 4.4% | 3.7% |
| L7 GC | 5.0% | 4.8% |
| L6 clones | 4.0% | 3.5% |

L6 (clones) is back to its 8.x level on ironhands: 3.5%, against 6.1% on cp11. The SM `use` hooks' whole-state `structuredClone` copies are gone in cp12 (Z5 9dd9d7b7c).

## Tree 9.2 = tree 9 + AI3 dcae54be0 + AI2 64d98c182

Tree **b4264db4** (`perf-tree-9.2.sh`, verified from a clean worktree). It adds:
- AI3 dcae54be0: the AI context's `modelGapToObjectiveRangePx` is the engine missions' cached one.
- AI2 64d98c182: `attachedUnitTargetId` from a per-state reverse index.

**Exactness:**
- `bench --check` is identical vs cp12 on both roots, in normal and freeze mode, with `W40K_ATTACH_INDEX_CHECK=1` (index vs scan).
- Mid-game: 9.2 in Node (index check on) replays tree 9's browser run 600/600 identically.

**Mid-game (g20 R2 · P1 · MOVEMENT → end of R2, 3 × 200, W = 4, browser), A/B interleaved ×2.** The host was slower again than for the tree 9 table above.

| tree | run 1 | run 2 |
|---|---|---|
| tree 9 | 129.2 s | 131.3 s |
| tree 9.2 | 128.3 s | 116.6 s (≈ −5%, noisy) |

**Mid-game lever shares on 9.2** (12 play-outs, single core, 1223 ms per play-out):

| lever | share | top items |
|---|---|---|
| L4a AI movement | 28.6% | `decideReservesArrival` 19.4% inclusive; ai/util.ts obstacle grid / collides / resolveFormationCollisions ≈ 5.4% self; gd.get 2.3%; getOmniScramblerPositionsFromSnapshot 0.6% |
| L4b AI other | 11.7% | gd.get 0.9%; spread |
| L1 LOS | 11.5% | `segmentTruthyHitsPolygonEdgePx` 3.0% self; pieceLinesMayHit 0.5% |
| L16 engine tail | 10.8% | flat: top 0.26% (evSnapshot, phaseNoModelOverlaps, pipeline) |
| L5 availableActions | 7.0% | |
| L7 GC | 5.1% | |

## Tree 9.3 = tree 9.2 + AI3 8f9653ea2

Tree **bc86c207** (`perf-tree-9.3.sh`, verified from a clean worktree). AI3's change is the reserves candidate loop: the omni list per decision, the grid built once per placement type, integer keys and a cached radius.

**Exactness:** `bench --check` is identical vs cp12 on both roots, in normal and freeze mode. 9.3 in Node replays 9.2's browser run 600/600 identically.

**Mid-game (g20 R2 → end of R2):**

| measure | 9.2 | 9.3 |
|---|---|---|
| single core, 12 play-outs (`scripts/midgame-prof.ts`), A/B ×3 | 1255 / 1067 / 988 ms | 978 / 963 / 904 ms (pairs −22 / −10 / −8%, ≈ −12%); fingerprints identical |
| browser 3 × 200, W = 4, A/B ×2 | 112.8 / 136.1 s | 132.8 / 135.1 s (within this session's ±15% host noise) |
| Node 3 × 200, W = 4 | — | 130.7 s (856 ms compute per play-out) |

The host drifted strongly during the browser pairs: 9.2 alone ran 112.8 s and then 136.1 s. The single-core interleaved figure is the reliable one.

## § 9.4 on checkpoint 13 (`perf-tree-9.4.sh`, tree e43f17b3)

Tree 9.4 is claude/w40k-sim cb59789eb (cp13 ce41d8c19 + the what-if default horizon) plus seven commits.
The recipe checks the tree hash and was verified from a clean worktree.

| commit | what |
|---|---|
| Y1 38e17e9e3 | objective host areas |
| AI3 627bbd3d7 | reserves: objectives computed once |
| AI3 dcae54be0 | gap switch |
| AI2 64d98c182 | attachedUnitTargetId index |
| AI3 8f9653ea2 | reserves candidate loop |
| AI3 f8edc4704 | per-model objective memo |
| C1 f8173f7c2 | LoS pair tables keyed on the terrain content |

**Exactness:**
- `bench-game --check` against cb59789eb (seeds 11–13) is identical on both roots, in plain,
  `W40K_OWNED_FREEZE=1`, and `W40K_LOS_CHECK=1 W40K_ATTACH_INDEX_CHECK=1` modes.
- All four A/B pairs give identical exit-harness outcome tables (3600 play-outs per tree).

**3 × 200, W = 4, policy ai, Node, interleaved A/B/A/B** (exit-harness `--horizon full`, then
`--root g20-reserves` at the default horizon):

| root | cb59789eb (cp13) | tree 9.4 | change (means) |
|---|---|---|---|
| orks-vs-custodes, full game | 142.6 / 132.9 s | 118.4 / 142.1 s | −5% (noisy: run 2 inverted) |
| ironhands-vs-wolves, full game | 311.2 / 306.9 s | 258.0 / 295.5 s | −10% |
| g20-reserves (tracked), to the end of R2 | 145.3 / 161.9 s | 99.2 / 101.4 s | **−35%** (both runs) |

Most of the g20 gain comes from AI3's reserves commits (627bbd3d7, 8f9653ea2, f8edc4704) and Y1's
objective host areas: decideReservesArrival and evaluateAllObjectives were 30% and 23% of the g20 time
(`../g20-cost.md`).
