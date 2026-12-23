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
