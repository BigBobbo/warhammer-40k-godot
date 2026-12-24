# human-game --active gap dumps (for Z2)

From `node packages/net/e2e/human-game.ts --active` (cf_g01, human P2, desktop) on Y1's runner d67f0bb1e with Z3's
per-model reserves 44ab9b89d merged locally. The room had been restored from SQLite (seq 516), so each dump holds
the room's own state AT the gap (`before.state`, `before.seq`), its open decisions and waitingOn, not a rebuild
from seq 0.

- `gap-cf_g01-consolidate-seq846.json.gz` — R5 Fight, CONSOLIDATE U_DEFFKOPTAS_B: the AI's end points
  m4 (323.6, 2145.2), m5 (335.9, 2046.9), m6 (471.1, 2108.1) (AI movements keys 3 / 4 / 5); the board's fight
  draft took 3/3 drags and judged them invalid ("Model 3 would overlap with U_DEFFKOPTAS_B/4, … with walls").
- `gap-cf_g01-button-seq826.json.gz` — R5 Charge, SKIP_CHARGE U_DEFFKOPTAS_B (no board button on that tree; Z2's
  #skip-charge 3743eb96c was not in it).
- `gap-cf_g01-ai-illegal-move-seq814.json.gz` — another run (runner ec02d1c6a + Z3 44ab9b89d, desktop): R5 Fight, the
  AI's PILE_IN for U_DEFFKOPTAS_B refused by the engine on that state ("Model 3 would overlap with walls"); the
  room's own state at #814 (restored room), its open decisions and waitingOn. For AI2's oval pile-in fix.

## Rerun on AI2's AI2-OVAL-CONSOLIDATE fix (0e8efa6f2 + 0385e428b), `--profile fixed`

`node packages/net/e2e/human-game.ts --active --profile fixed [--viewport phone]` on Y1 cd6a2ba8f + Z3 44ab9b89d +
AI2's two commits (the room's game stamped with every fix of that build: rulesProfileChange()). Both runs PASS
(game end R5, equal hashes, 0 desyncs, 0 assisted). Desktop: 0 ai-illegal-move. Phone (the game diverges from
desktop at the board's own moves) — one ai-illegal-move left, a different rule than the oval/wall one:

- `fixed-phone-gap-cf_g01-ai-illegal-move-seq597.json.gz` — the AI's PILE_IN for U_STORMBOYZ_B, refused: "Model 4:
  each moved model must end closer to the closest pile-in target (12.03)" (AI2). The room's state at #597.
- `fixed-phone-gap-cf_g01-button-seq661.json.gz` — no SKIP_CHARGE button for U_STOMPA_A on the phone layout (board/app).
- `fixed-phone-gap-cf_g01-consolidate-seq841.json.gz`, `fixed-phone-gap-cf_g01-pile-in-seq295.json.gz` — the fight
  draft took 0 model moves toward the AI's end points (board, Z2).
- `fixed-gap-cf_g01-placement-seq197.json.gz` — the AI's Deffkoptas B reserves set-up is not one the board offers;
  the runner set up at the nearest legal spot, 16" away (desktop + phone; Z3). Driver-side: the player has legal spots.
- `fixed-gap-cf_g01-move-drag-seq88.json.gz` — the AI's Stompa move (a path around solid terrain, net 0.1") is not a
  single drag (desktop + phone; Y3). Driver-side: the player can move or stay stationary.
- Engine probe at the seq 661 dump: the engine offers APPLY_CHARGE_MOVE for U_STOMPA_A and END_CHARGE, not a
  SKIP_CHARGE for it — the board shows exactly that (Snap to Contact, End Charge Phase). Driver-side: the AI's
  SKIP_CHARGE after a rolled charge is not an engine-offered action.

## g70 select-unit on Z2 40a59d6ac (for Z2)

`z2board-gap-g70-select-unit-seq103.json.gz` — `human-game.ts --bundle replay-extra/g70_ovc_take_and_hold_vs_purge_the_foe_1_4070.json.gz
--root g70 --human 1 --active` (faithful profile) on Z2 40a59d6ac + Y1 runner 96395f83e. The room's state before #103 (R2
Charge, rebuilt from seq 0, hashes match; `phase_state.charge` empty: no pending / active charge), the AI's DECLARE_CHARGE
U_BATTLEWAGON_B -> U_ALLARUS_CUSTODIANS_A. The runner's tap: board (1260, 1930) = screen (414, 627) hit `circle in
g[data-unit=U_BATTLEWAGON_B]`; selected after: "U_DEFFKOPTAS_B" (the unit set up by clicks earlier, in Movement, before
#103). Phone: screen (275, 414), same hit and selection.

## g70 --human 2 counter_offensive stall (for AI4)

Z2 40a59d6ac + Y1 runner 831f1769f (active-human.ts) + the AI-page stall dump of human-game.ts (this commit), `--bundle
replay-extra/g70_ovc_take_and_hold_vs_purge_the_foe_1_4070.json.gz --root g70 --active --human 2` desktop, faithful;
reproduced twice (seq 371, then 375). The room waits on P1 (AI seat) for counter_offensive (d370.1, USE / DECLINE_COUNTER_OFFENSIVE).
- `z2board-ai-page-stall-g70-seq375.json.gz` — the AI page: replica seq 375 (in sync, 0 resyncs, nothing in flight),
  client.decisions = [counter_offensive for P1], driver.available() = [CONTINUE_TO_WOUNDS], deferred [], the ring (40),
  driver memory, the replica's state.
- (The room's own stall dump was not written in this run; the room's decisions and last results are in the run log
  lines quoted to AI4.)

## cf_g01 per-model arrival refused at the board's own formation (for Z2)

`z2board-arrival-clicks-gap-cf_g01-placement-seq188.json.gz` — Z2 84388d079 + Y6 ae27b2d95 + Y1 runner (this commit), `human-game.ts --active`
(cf_g01, human P2, desktop). U_DEFFKOPTAS_B (6 Deffkoptas, 75x42 mm ovals) arriving from reserves: the runner clicks the
AI's spots, then for each spot the whole-unit verdict calls legal clicks the board's own formation
(`setup.arrivalPositions`) model by model, then compact blocks. Best 5/6 placed; refusals: "Model m3/m5 cannot be set up
overlapping a wall", "... a model of U_DEFFKILLA_WARTRIKE_A/B", "Cannot overlap with existing models" (its own placed
models). `BoardUI.placeAt` at a verdict-legal spot accepts the same unit's formation whole. Question: does the per-model
draft orient the ovals differently from arrivalPositions / the whole-unit verdict (so a player clicking where the preview
shows the models gets overlaps)?

## cf_g01 seq 253: Rapid Ingress used with no legal set-up anywhere (deadlock)

`z2board-ri-deadlock-cf_g01-seq253.json.gz` — Z2 84388d079 + Y6 ae27b2d95 + Y1 runner (this commit), `human-game.ts
--active` (cf_g01, human P2, desktop and phone, faithful; deterministic). R3 Movement (P1 active): the human seat's policy
used Rapid Ingress for U_WARBIKERS_C (6 Warbikers, 75x42 mm ovals, strategic reserves). Its PLACE positions are refused
(bases reach 6.1" from the edge; models 11.6" apart: coherency). Offline probe on this state with the engine's
`reinforcementPlacementPreview`: the board's own formation (`setup.arrivalPositions`) at every 20 px of the board at
rotations 0 / -20° / ±90° — 41 412 tries, 0 legal (walls, off-board, other units); compact 3x2 / 2x3 / 6x1 blocks at every
20 px — 0 legal. After USE the room offers only PLACE (no DECLINE), so the game cannot go on: the room waits on P2's
rapid_ingress decision forever.
