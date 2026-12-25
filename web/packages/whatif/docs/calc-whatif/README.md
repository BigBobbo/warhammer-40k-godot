# The what-if in the Combat Calc, and "Play this branch" → the game

`cd web && npm run test:e2e:calc:whatif` (apps/calc/e2e/e2e-calc-whatif.mjs). The test:
1. loads Orks and Custodes;
2. places both armies with "Place the rest" and starts the game (Play › Table);
3. presses "🔀 What if…" and checks the start (round 1, Orks to move) and the default horizon
   ("Round 1 (fastest)");
4. builds 3 options: the AI baseline, "Straight to movement" and a 4" board move;
5. runs 40 AI play-outs per option and checks that all are valid and each option has a verdict;
6. presses "Play this branch" on the board move. In the new tab the game shows the branch: round 1,
   Player 1, Movement. The test starts it hot-seat and checks that the game's state hash equals the
   branch's (with both seats HUMAN) and that no action has been taken.

| file | what |
|---|---|
| calc_whatif_1_open.png | the what-if opened over the calc on the live table |
| calc_whatif_2_compare.png | 3 options, the comparison table and verdict |
| calc_whatif_3_game_start.png | the game's "Play this branch" screen |
| calc_whatif_4_game_playing.png | the game at the branch (hash 2281560959, 0 actions) |
| calc_whatif_5_game_log.png | the game log's first line: "Started from what-if: <option> — End Command Phase → Battlewagon: normal move 4.0"" |
| calc_whatif_6_vs_ai.png | the same branch versus the AI (you P1, the AI P2): the AI seat acts |

Handoff format: a one-time localStorage record `w40k_whatif_handoff_<key>`, opened with
`/game/#whatif=<key>`.
- Writer: `packages/whatif/src/handoff.ts`.
- Reader: `apps/game/src/core/handoff.ts`.
- The game starts with `PlayScreen.startNew(state, host, { midGame: true })` (Y1 945bb2345): no
  START_GAME, so the phase's locals carry over.
