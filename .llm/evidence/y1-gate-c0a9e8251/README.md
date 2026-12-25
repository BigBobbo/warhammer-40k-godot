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
