# PR #1043 gate slice on epic-bell c0a9e8251: human-game --active board-gap dumps

Command (from web/, on c0a9e8251, default rules profile, desktop viewport):
`node packages/net/e2e/human-game.ts --active --out <dir>`
This is the default bundle, `replay/cf_g01_cvo_disruption_vs_disruption_1_4001.json.gz`, root cf_g01, human seat P2 (Orks); P1 is the AI.
Result: game over on both pages, 249 clicks, 0 assisted. Excerpt: `hg-active-desktop-excerpt.txt`.

Each dump (`gap-cf_g01-<kind>-seq<N>.json.gz`) has these keys:
- `before.state`: the room state before the step (`rebuiltHashesMatch`: true);
- `aiAction`: the AI policy's action for the human seat, which the runner tried to perform with the board;
- `openDecisions`, `waitingOn`, the RNG (`rng0`, `before.rng`), the seeds, and `human` (the seat on screen, 2).

| Dump | Seq | What |
|---|---|---|
| `gap-cf_g01-move-drag-seq88.json.gz` | 88, R1 Movement | A 0.1" per-model move of the Stompa. The board drag can't express per-model destinations. |
| `gap-cf_g01-button-seq95.json.gz` | 95, R1 Shooting | No RESOLVE_SHOOTING button for U_DEFFKILLA_WARTRIKE_B. In this state `resolution_state.phase` = `awaiting_weapon_order`, `pending_assignments` = [], and `confirmed_assignments` = 3 weapons → U_CUSTODIAN_GUARD_B. |
| `gap-cf_g01-placement-seq234.json.gz` | 235 (logged as 234), R2 Movement | The AI's PLACE_REINFORCEMENT (deep strike) of U_DEFFKOPTAS_B with scattered per-model spots. The runner's `placeNear` set the whole unit up with `ui.placeAt` at the nearest verdict-legal spot to the AI's centroid (~437, 2193 px), 4.0" away. |

## On my branch (82d53a16e + the runner fix)

My branch carries runner work that epic-bell c0a9e8251 lacks (`active-human.ts` +317 lines: per-model arrivals by clicks for PLACE_REINFORCEMENT / Rapid Ingress). On 82d53a16e, desktop stalled at seq 319 (`y1head-before-fix-rapid-ingress-seq319.json.gz`):
1. The per-model arrival of U_DEFFKOPTAS_B found no set-up the board confirms. The AI's own Rapid Ingress row is out of coherency.
2. The assisted fallback sent the AI's incoherent positions, which the room refused.
3. In the faithful profile a used Rapid Ingress has no way back (GODOT DEFECT Y3-5), so the game stalled there.

The fix: after a failed per-model arrival, the runner re-enters the arrival and sets the whole unit up with `ui.placeAt` at the nearest legal spot anywhere on the board, as the deployment path already does. The per-model attempts get a 15 s budget (the step limit is 30 s).
Desktop and phone then reach game over with 0 assisted.

At seq 225 (`y1head-gap-cf_g01-placement-seq225.json.gz`, the line is in `y1head-placement-seq225.txt`), per-model clicks put down only 5/6 Deffkoptas. Neither the AI's spots (1 model out of coherency) nor the compact blocks worked. The whole-unit placement then went down 4.0" from the AI's centroid.
