# Critic 1: is the lookahead gain real? (before the planner contests)

Report of an independent review agent, unedited apart from folder paths. Its numbers are its own.

**Verdict: the puzzle was mostly small-sample noise. The search gain is real, about +14 to +15 VP per game against this opponent. No state bug explains it.** My scripts and data are in `critic`. My processes have finished.

## Why +13 was claimed but about 0 was played

All 24 search/control pairs have now finished. Played gain is **+9.6 VP (se 5.0)** and claimed gain is 16.4. At n=9 the played figure was -1.0 (se 6.4), so +13 was only about 2 se away.

I rebuilt all 24 search games (every final margin I checked matched). I then re-ran each option the search picked against default, with 12-16 new seeds per arm.

| Per game | VP | se |
|---|---|---|
| Claimed | 16.4 | – |
| Re-measured, new seeds | **15.2** | 2.3 (1.9 clustered by start position) |
| Same, unseen secondary decks reshuffled | **13.7** | 2.4 |
| Actually played | 9.6 | 5.0 |

- Played and re-measured differ by 5.6 (se 4.3), which is compatible.
- Custodes re-measure at +16.0 (se 2.7), Orks at +14.3 (se 3.9).

## Candidate causes

1. **Resuming mid-game: real defect, negligible effect.**
   - Resumed games were not always identical: 22 of 28 had the same final VP.
   - Cause: `armyArchetypeCache` is computed once per game, but recomputed from the survivors after a resume (`ai/src/eval/strategy.ts:121`). Clearing only that cache reproduced the resumed VP in 28/28.
   - Mean margin shift: +0.04 (se 0.9). Both arms resume, so it does not favour either. Fix: carry AI memory across, or always reset it.
2. **State leaking between play-outs: not found.** Default margins were identical before and after running all 16 candidates.
3. **Override used differently in the real turn: no.** Same code path, and the rebuilt games match.
4. **Selection bias: a method flaw, small here.**
   - `cmp.py` sums max(0, gain) from the same 8 play-outs that decide whether to deviate. With zero true gain that alone would report about +8 per game (computed at n=13 games).
   - Actual inflation was small: 6.0 claimed against 5.6 re-measured per picked turn. Still, never report this number.
5. **Hidden information: a real cheat, modest effect.**
   - The ordered secondary decks sit in the saved state, so every play-out draws the true future cards.
   - Reshuffling costs 1.5 VP per game (se 1.4). Reshuffle unseen cards inside the search.
6. **Wasted candidates.** In the first 13 games, 40% (393/975) scored exactly the same as default in stage 1, so many forced orders probably do nothing. Deduplicate them.
7. **Mirrored controls.** The control games for the two seats are the same game, so the 24 pairs come from 12 seeds and 8 start positions. Averaging seats per seed gives +9.6 (se 4.0).

**Main limit (inferred):** play-outs use the exact opponent policy that is then faced. This shows improvement against the shipped AI on one matchup and layout. It does not show strength against humans.

## "Meganobz in a Gunwagon, +9.6 (se 4.1, n=36)"

- This is `mega1`, one Meganobz unit loaded. At n=36 `mega2` also read +9.6 (se 5.1).
- With two options tried and no fixed stopping point, the evidence was weak: at n=41, p≈0.03 before correction and 0.06 after.
- I ran 108 new seeds:

| Option | New-seed gain | se |
|---|---|---|
| mega1 (one unit) | **+6.4** | 2.6 |
| mega2 (both units) | **+2.3** | 3.0 |

**Corrected claim:** loading one unit is worth about +6 VP (roughly +1 to +12) for this list, layout and AI. Loading both is unproven. Gretchin lose their ride in mega2, so it is not simply a larger dose of mega1.

## fit.py

The numbers reproduce (492 games), but the conclusion is badly framed.

- **The target is wrong for decisions.** Final margin already contains the current score. For the *remaining* margin at round 3, held-out R² is:
  - score alone: about 0
  - army value alone: 0.09-0.11
  - score + army + objectives: 0.16-0.18

  So current score says nothing about what is still to be won. Army value and objectives do. This supports the user's point that VP alone is too coarse for a short-horizon evaluation. It does not make VP the wrong final objective.
- **"Exposure adds nothing" holds only for this crude feature.** It is yes/no visibility within move + range, ignores damage, and marks 60-80% of army value as exposed in most cases.
  - 100 exposed points predict only 2-9 extra points lost.
  - 100 points *actually* lost go with 2.4-4.2 VP less.
  - The right test is expected points lost next turn.
- **These are associations.** Random weights and orders widen the spread, but within-game signals are still confounded and may not carry over to stronger play.

## Lowest-variance valid comparison

1. Play each algorithm's games from the same start positions and seeds, both seats, with 30+ distinct starts and layouts.
2. At each of its turns, save the state. Afterwards, with **new seeds never used by the search**, run M≈12 paired play-outs: chosen turn then base AI, against base AI throughout.
3. Sum the differences over the game. This is an unbiased estimate of the gain over the base AI; every algorithm shares that baseline.
4. Compare algorithms by paired per-game totals, clustered by start position.

Measured sd is 11.4 per game against 24.5 for single played games, so about 4-5 times fewer games. Detecting 5 VP over base at 80% power needs roughly 40 games instead of 190.

Also:
- Reshuffle hidden decks and match compute budgets.
- Fix n in advance and confirm winners on held-out seeds.
- Run a smaller direct-play check against several *different* opponents.
