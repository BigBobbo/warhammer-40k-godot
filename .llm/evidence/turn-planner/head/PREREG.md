Contest 1 (written before the run). 40 positions from 16 new start set-ups (ids 101-140), user's lists, both seats, rounds 1-4.
Arms: obj_full, rand_short, smart_short, smart_evolve, smart_combine. 40 core-seconds each per turn (10 s on 4 cores).
Score: chosen turn minus the AI's own turn, full play-outs, 12 new dice seeds x 3 opponents (same, rush, cagey); undrawn cards reshuffled.
Primary: mean gain over the three opponents, averaged over positions. No looking to stop early.
Arm passes: mean - 2 se > 0 on primary AND mean > 0 against each opponent. Winner: highest mean; others within 1 se of the paired difference are ties.

Contest 2 (written before the run). Same 40 positions and scoring dice; rand_short and smart_evolve at 160 core-seconds (4x).
Question: is thinking time the limit? Yes if 4x minus 1x (paired, mean of both arms) >= +1.5 VP and > 2 se. No if < +0.5.
Then contest 3: rand_short at 40 s on other armies/layouts (not Custodes vs Orks user lists); passes if mean - 2 se > 0.
Contest 3: ids 0-31, 16 set-ups, 4 matchups, 12 layouts, both seats; arms rand_short (primary), obj_full. Scorer NOT refitted.

Contest 4: full games (game4.ts), user's lists, 24 set-up/seat/foe combinations (ids 0-23, foe style = id%3), planner rand_short plays all its turns, assumes a "same" foe internally.
Run A 40 core-s/turn, run B 160 core-s/turn, same ids.
Primary: game gain = sum over turns of paired play-out gains vs the real foe (12 dice per turn). Cross-check: actual final margin minus AI-v-AI average from the same start (24 play-outs).
Passes if mean - 2 se > 0 and win-chance gain > 0. Worth building on if B >= +10 VP a game.

Contest 5: full games on other armies (root_alt, ids 0-31, 4 matchups, foe style id%3), 40 core-s/turn, scorer not refitted. Pass: mean - 2 se > 0. Worth building on: >= +8 VP a game.
Contest 6: planning opponent (game5.ts), user's lists, ids 0-23, 40 core-s/turn. Gain = (both plan) - (only opponent plans). Pass: mean - 2 se > 0. Warning sign: gain under half of +15.

Contest 6 amendment, written before any contest 6 game was played: ids extended to 0-47 (critic: 24 games is underpowered). Judge only on all 48.
