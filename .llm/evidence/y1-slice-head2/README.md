# Y1 slice on train head 2 (b8bfff999): gap dumps

Every run is from web/ on b8bfff999 (claude/epic-bell-3vao45), fresh worktree, `npm ci`:
`node packages/net/e2e/human-game.ts --active --profile <faithful|fixed> --viewport <desktop|phone> [ROOT] --out DIR`
- cf_g01 (the default root): human P2, bundle replay/cf_g01_cvo_disruption_vs_disruption_1_4001.json.gz, --root cf_g01.
- g70: `--bundle replay-extra/g70_ovc_take_and_hold_vs_purge_the_foe_1_4070.json.gz --root g70 --human 1`.
- Seeds are the bundle's own: room in-action seed 777, AI page aiSeed = bundle ai_seed + 1, active human = + 2.

Each dump holds `before.state` (the room's state at the gap, or before the next result), `openDecisions`, `waitingOn`, `aiAction`, and the repro fields (`bundle`, `root`, `human`, `rng0`, `inActionSeed`, `aiSeed`).

| file | run | gap |
|---|---|---|
| gap-g70-shooting-seq145.json.gz | g70 desktop faithful | Warbikers B: Busta Rokkit "can't fire on Allarus Custodians (range / line of sight)" on the board, but the engine accepts the AI's SHOOT (for Y4) |
| gap-g70-shooting-seq266.json.gz | g70 desktop fixed | same (target U_ALLARUS_CUSTODIANS_A_L3) (for Y4) |
| gap-cf_g01-consolidate-seq769.json.gz | cf_g01 phone fixed | CONSOLIDATE Warbikers C: fight draft 0/1, draft panel absent (for Y6) |
| gap-cf_g01-grenade-seq319.json.gz | cf_g01 desktop fixed | GRENADE: #grenade-button present, #grenade-dialog never opens (for Y2) |
| gap-g70-grenade-seq226.json.gz | g70 desktop fixed | same, g70 |

The *.log files are the full run logs; grep "board gap" for each full gap line.
