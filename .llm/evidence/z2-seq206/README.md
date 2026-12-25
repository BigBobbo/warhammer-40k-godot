# seq-206 stall on epic-bell a7d4ea926 (pre-existing; for Y1 / Y6)

- Command (from `web/`): `node packages/net/e2e/human-game.ts --active --out <dir>`, with the defaults: cf_g01, human P2, desktop, faithful.
- The run stalls in the same place on pure epic-bell a7d4ea926 and on Z2's merge of it.
- At the stall: phase 10 (Fight), R2. P1's AI fighter U_CUSTODIAN_GUARD_B is at staged stage `hits_pending`, and the engine offers only CONTINUE_TO_WOUNDS.
  - The room waits on P2: net/validate.ts:70, an AI attacker vs a human defender.
  - The human P2 board shows no fight-stage button.
  - The AI page sits idle (`outcome: idle`).
- Lead, by reading the code (not run): the board shows the defender's "Show Wound Roll ▶" only when `ctx.seats.isAi(owner)` (flows.fightStagePause `spectating`). The human page's session context probably doesn't mark P1 as AI.
- Files: `stall-cf_g01-seq206.json.gz` (the runner's stall dump: state before #204, results #204..#206), `runner-log-excerpt.txt`.
