# Audit of the planner experiments (written before contests 5 and 6 finished)

Report of an independent review agent, unedited apart from folder paths. Its numbers are its own.

**Overall:** the VP gain is real within this simulator. I found no bug, leak or unfair advantage that explains it. The size, the 160 s benefit and any wider claim are weaker. My scripts and output are in `audit`. `head/` and the repo are untouched.

**1. Hidden information: no material leak**
- **Verified by reading:**
  - Planner, scoring, baseline and real-game seeds sit in separate ranges.
  - Dice are keyed by seed and position (sim/src/seeds.ts).
  - Both decks are reshuffled in every simulation.
- **One leak, verified and probably harmless:** Command-phase battle-shock rolls come from a generator saved in the state (command/local.ts:30-50), and `reshuffle` doesn't reset it. Three different seeds gave identical rolls. Only 1 of the 8 states I tried had any tests. A real player also sees these results before moving, so only the stance plans (`w_*`) could gain. Re-seed `phase_state.command._rng` anyway.
- **Opponent knowledge:** the planner simulates the shipped AI as the opponent, which is exactly right in a third of games. Gains weren't clearly larger there (+14.1 / +19.0, against +16.6 / +18.9 for rush).

**2. Legality: passes**
- The patch only supplies a target point. The normal move code and engine validation still run (engine movement/moves.ts:129-200, 251-293).
- I replayed one turn from 32 positions x 3 seeds and compared states before and after. My checker did flag deliberately broken moves.

| Orders | Normal/advance moves | Ends in engagement range | Off board |
|---|---|---|---|
| AI's own | 324 | 0 | 0 |
| `pos` | 946 | 1 | 0 |
| `obj` | 994 | 2 | 1 |

- There were no overlaps, broken coherency, moves ending on walls, or moves by engaged or embarked units.
- All four violations were attached characters (Trajann, Ghazghkull) dragged along unchecked by `moveAttachedCharacters` (moves.ts:845). That is an engine bug, not the patch, and too rare to explain the gain.
- A few distance overruns (up to 0.5") also involved Ghazghkull, and they occur in the AI's own turns too.
- **Limits:** wall, range and coherency checks reuse engine functions, so a shared engine bug would be missed. For charges I checked only distance. One 12.8" charge under `nocharge` is unexplained.

**3. Estimator: valid**
- Pairing is correct, on dice the planner never saw. Draws count as half.

| | 40 s | 160 s |
|---|---|---|
| Gain, VP (se clustered on 16 starts) | +15.1 ± 3.0 | +17.2 ± 2.7 |
| Without the best 3 games | +10.9 | +13.9 |
| Actual final margin minus baseline | +15.7 ± 3.6 | +18.5 ± 3.6 |
| Win-chance gain (clustered se) | +0.24 ± 0.08 | +0.17 ± 0.06 |
| Realised win change | +0.12 ± 0.08 | +0.25 ± 0.06 |

- Restarting AI memory each turn shows no detectable bias (+0.6 ± 4.0 and +1.2 ± 4.2), though that test is loose.

**4. Trivially bad baseline: not among the fixes I tried**
Each change was applied for the whole game: 32 start/seat combinations x 2 paired seeds, against the unmodified AI.

| Change | VP margin |
|---|---|
| Objective weights x2 | +2.0 ± 2.4 |
| Threat penalties off | +1.0 ± 2.9 |
| Rush | -2.1 ± 2.7 |
| Cagey | -7.9 ± 2.8 |
| Never charge | -10.5 ± 3.4 |

- None comes near +15, but this doesn't rule out a different simple fix.
- Random `obj` and `pos` plans average -3.0 VP a turn in the headroom data. The gain therefore comes from selecting plans by simulation, not from the orders themselves.
- `obj` and `pos` picks supply nearly all of it: 9.3 + 5.9 VP a game at 40 s, 8.7 + 7.6 at 160 s.
- **Not answered:** where the VP comes from. I re-ran 8 turns and only 5 deviated from the AI. The primary/secondary/kills split was noise. The game files don't store the chosen orders or a VP breakdown; log both.

**5. Not supported by the data**
- **"160 s beats 40 s over a game":** +2.1 ± 4.4 VP, and win gain is -0.07 ± 0.10. Only the single-turn contest supports more time (+2.9 ± 0.9 a turn).
- **"Works for other armies":** full games cover one matchup. Single-turn gain elsewhere was +1.6 ± 0.7, against +3.1 on the user's lists. Contest 5 is still running.
- **"Fresh starts":** the games reuse the 16 set-ups on which `rand_short` was picked from five arms.
- **"Beats humans or different opponents":** every opponent is the same AI with different weights.
- **"Equal thinking time":** the planner gets 40-160 core-seconds a turn. A whole AI-v-AI game took me about 1-2 s.
- **Contest 6 looks underpowered (my estimate):** `game5.ts` compares single realised games, so I expect a standard error of about 6-7 VP. A "fail" there would prove little.
