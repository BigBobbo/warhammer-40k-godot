# Wave-12 RC gate slice (claude/epic-bell-3vao45 374d73d0a), Y1

A fresh worktree at 374d73d0a and `npm ci`. human-game.ts --active (human P2 on cf_g01, Orks P1 on g70 via `--human 1`).
Each run has a mid-game reload of the human page and a SQLite host restart. Per run: `runs.txt`.

| Run | Game end | Clicks | Refused | Assisted | Desyncs | AI-page resyncs | Gaps |
|---|---|---|---|---|---|---|---|
| cf_g01 desktop faithful | R5, P1, 835 results | 276 | 0 | 0 | 0 | 0 | placement Deffkoptas B; ai-illegal-move PILE_IN Gretchin A |
| cf_g01 phone faithful | R5, P1, 872 | 308 | 0 | 0 | 0 | 0 | placement Deffkoptas B; ai-illegal-move PILE_IN Stormboyz B |
| cf_g01 desktop fixed | R5, P1, 929 | 272 | 0 | 0 | 0 | 0 | none |
| cf_g01 phone fixed | R5, P1, 943 | 283 | 0 | 0 | 0 | 0 | none |
| g70 desktop faithful | R5, P2, 359 | 110 | 0 | 0 | 0 | 2 | placement Deffkoptas A; declare-charge Battlewagon B |
| g70 phone faithful | R5, P2, 398 | 141 | 0 | 0 | 0 | 1 | placement Deffkoptas A |
| g70 desktop fixed | R5, P2, 491 | 185 | 0 | 0 | 0 | 1 | none |
| g70 phone fixed | R5, P2, 487 | 191 | 0 | 0 | 0 | 1 | none |
| cf_g01 desktop faithful #2 | R5, P1, 836 | 272 | 0 | 0 | 0 | 0 | as #1 (same seqs) |
| cf_g01 desktop faithful #3 | R5, P1, 840 | 275 | 0 | 0 | 0 | 0 | as #1 (same seqs) |

Other checks:
- ai-game (browsers): game end R5, 796 results, 0 desyncs, equal hashes.
- ai-game node-run: game end, 0 desyncs.
- board-net 21/21.
- @w40k/net unit tests 98/98.

## The faithful gaps, sorted (`gap-defects.txt`, `node packages/net/e2e/gap-defects.ts <dump>`)

- **PILE_IN Gretchin A, seq 340 (overrun fight, "no pile-in targets within 5"").** GODOT DEFECT AI2-PILEIN-TARGETS. Fixing AI2-FIGHT-MOVE-COHERENCY alone also makes the step legal.
- **PILE_IN Stormboyz B, seq 329 ("Model 3 would overlap with U_STORMBOYZ_B/4").** GODOT DEFECT AI2-OVAL-CONSOLIDATE. Fixing AI2-FIGHT-MOVE-COHERENCY alone also makes the step legal.
- **Placement Deffkoptas A, g70 seq 84 ("Model m1 cannot be set up overlapping a wall").** GODOT DEFECT AI5-RESERVE-PLACE. The engine refuses the AI's own set-up; with that fix, the policy plans a legal arrival.
- **Placement Deffkoptas B, cf_g01 seq 219.** Not a defect: the engine accepts the AI's set-up. Known board gap (Z2): the oval per-model arrival draft cannot reproduce the AI's spots, as in `y1-human-game` (seq 188/225/234). The runner sets the unit up elsewhere by clicks.
- **declare-charge Battlewagon B, g70 seq 355.** NEW board bug, fixed here (below). The engine accepts the AI's charge.

The AI-page resyncs are all by design:
- At the SQLite host restart, actions sent before the drop are lost and resynced: g70 faithful lost 5 (BEGIN_NORMAL_MOVE, 3 STAGE_MODEL_MOVE, CONFIRM_UNIT_MOVE); g70 fixed lost 1 (REMAIN_STATIONARY). `replica.ts`, `.llm/net-design.md`.
- g70 desktop faithful's second resync has no mismatch: the replica took the room's state back (a local in-process refusal, or the snapshot). 0 desyncs.
- ai-game page 1: "result 607 (PLACE_RAPID_INGRESS_REINFORCEMENT by 2) arrived while 1 of ours were in flight". The AI speculated ahead of P2's Rapid Ingress set-up; the room took P1's action after it, so nothing was refused. One resync, 0 desyncs.

## The new bug: Charge target rows of an Attached unit

Battlewagon B charges Custodian Guard B and Blade Champion C, the character attached to it. Each has its own row in the Charge targets list.
- **Before:** a row click went through `clickUnit`, the board-tap path. That path resolves an attached CHARACTER to its bodyguard (ChargeController `_resolve_click_target`). So Ctrl+clicking the Blade Champion's row toggled Custodian Guard B off again: "Declare charge (0)", disabled (`gate-g70-declare-charge-gap.jpg`).
- **Godot:** the rows are an ItemList keyed by their own target id (`_on_target_list_gui_input`, `_sync_selected_targets_from_list`).
- **Fix:** `board/src/interact.ts clickChargeRow` with `flows.ts chargeRowPick`: a row toggles its own id.
- **Unit test:** `board/test/charge-row-pick.test.ts`.
- **Windowed check:** `apps/game/e2e/charge-attached-rows.ts`, in the real app on the gap's own room state, desktop (click + Ctrl+click) and phone (taps): 10/10. Both rows picked, "Declare charge (2)", and the room takes DECLARE_CHARGE on both (`charge-rows-*.jpg`). The old code fails it (`charge-attached-rows-OLD-code.txt`).
