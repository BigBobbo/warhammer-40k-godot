# Human Orks-vs-Custodes play-test — scratch merge Y1 + Z2 + Y3 + Y6 (Z1, 2026-12-24)

Scratch merge (never pushed): Y1 `dfb7426ea` + Z2 `454ec7167` + Y3 `36a480a7a` + Y6 `f1fa32c0f`.
Conflicts were resolved in scratch only: `board/src/flows.ts` (Phase union), `engine/src/engine/defects.ts` (FIXED_DEFECT_IDS
union), `engine/test/godot-defects-lint.test.ts`, `net/src/room.ts` (import union), `apps/game/e2e/reroll-reload.ts`
(Y3's staged check + Y1's pressEndPhase), and the binary goldens file (ours). tsc was clean on the merge.

## How it was played

- **Runner:** Y1's `packages/net/e2e/human-game.ts --active` on `g70_ovc_take_and_hold_vs_purge_the_foe` (Orks P1 vs
  Custodes P2). The human seat asks the AI policy what to do and performs it with real pointer input on `@w40k/board`.
  Anything the board cannot express is reported as a board gap, with a state dump.
- **Runs:** four full games, human = Orks (h1) and human = Custodes (h2), each on a desktop and a phone viewport. All
  four reached game end at round 5:
  - h2-desktop: P1 wins, 603 results
  - h2-phone: 772 results
  - h1-desktop: P2 wins, 325 results
  - h1-phone: P2 wins, 332 results
- **Checks that passed:** final hashes on both pages equal the room's, 0 desyncs, the human page reloaded mid-game, and
  the room host restarted from SQLite.
- **Runner patch:** one local patch to the runner was needed to get past round 2 (`scratch-runner-rapid-ingress.patch`;
  see gap R1 below).
- **Clicks:** 121–250 human clicks per game, 3–4 assisted per game (all of them reserve / Rapid Ingress set-ups, gaps
  A1/A2).
- **Second driver:** the game-app hot-seat driver (`apps/builder/e2e/e2e-custodes-codex-game.ts` with
  `P1_ARMY=adeptus_custodes DEVICE=desktop|phone`) now deploys by real clicks (Deploy Formation: Tight + Confirm
  Deploy) and answers the unit_selected_to_move window before a drag. It played deployment and round 1 on the merge
  with real input. That driver's own move AI is too crude for a full game, so the full games above use Y1's runner.

Each gap's dump: `<run>/gap-g70-<kind>-seq<N>.json.gz` (the state before the step; its hashes match the room), and the
repro line is in `<run>/run.log`.

## Gaps (player-blocking first)

| # | gap | runs (seq) | likely owner | notes |
|---|---|---|---|---|
| A1 | **Reserves arrival set-up times out** (`PLACE_REINFORCEMENT`, Deep Strike / Strategic Reserves): the runner's `placeNear` (Place, then a click with a green `g.ghost.placement`) gets no verdict and the step falls back to an assisted placement | all 4 (h2-d 70, h2-p 87, h1-d 85, h1-p 108) | Y1 (runner) + Z2 (board) | The merged board sets arrivals up through the per-model draft (`g.deploy-draft[data-arrival]`, interact.ts `#draftOverlay`), not the one-click `g.ghost.placement` the runner waits on. **Unverified whether a player can finish the draft for an arrival**: Z2 please confirm the arrival draft can be completed (Single/Tight + Confirm); Y1 please move placeNear onto the draft. |
| A2 | **Rapid Ingress set-up times out** (`PLACE_RAPID_INGRESS_REINFORCEMENT`), same as A1 for the unit chosen in Rapid Ingress | all 4 (h2-d 132, h2-p 164, h1-d 67, h1-p 73) | Y1 + Z2 | same mechanism as A1 |
| R1 | **Runner: Rapid Ingress unit choice + set-up** — the runner looked for `button[data-action-type=USE_RAPID_INGRESS]` per unit, missed the board's room-decision buttons ("Rapid Ingress: <unit>"), passively picked the first unit, then kept asking the policy for USE_RAPID_INGRESS instead of setting the chosen unit up → **stall at R2 Movement in all 4 first runs** | first runs (h1-d 67 …) | Y1 | Fixed locally by `scratch-runner-rapid-ingress.patch`: match the room-decision button by unit name; once `#rapid-ingress` shows, set THAT unit up. The board's own flow (per-unit choice, then "Set up (Rapid Ingress)") is not the blocker. |
| F1 | **Fight draft takes no model moves** (pile-in / consolidate): `the fight draft took 0/N model move(s)` (draft `moved 0, count 0, armed false`) | h2-p 553/585, h1-p 92/104 (phone only) | Y6 / Z2 | phone only; desktop passes. The drag on the phone may need a long-press / "Pick models" first. |
| B1 | no `BEGIN_ADVANCE` button for U_CUSTODIAN_GUARD_B (R1 Movement) | h2-d 2 | Y3 | Y3's new MOVE / DISEMBARK list: is Advance reachable from the unit panel at that point? |
| B2 | no `SKIP_CHARGE` button for U_CUSTODIAN_GUARD_B (R2 Charge) | h2-p 91 | Y5 / Z2 | phone |
| B3 | no `BATTLE_SHOCK_TEST` button for U_BIG_MEK_B (R2 Command) | h1-d 84 | Y2 | |
| B4 | no `SELECT_FIGHTER` button for U_WARBIKERS_A (R2 Fight) | h1-p 102 | Y6 | phone |
| S1 | unit not selectable by tapping its token (DECLARE_CHARGE U_CUSTODIAN_GUARD_A R4; U_BATTLEWAGON_B R3) | h2-d 326, h2-p 360, h1-p 195 | Z2 (board hit-testing) | possibly a token under another unit's token / ring |
| Z1 | zero-move: no button to confirm U_ALLARUS_CUSTODIANS_A_L3's move without moving (R5 Movement; the `_L3` split unit) | h2-d 424 | Y3 | REMAIN_STATIONARY / End This Unit's Move not offered for the split half |

A1/A2/R1 decide whether the game is playable end-to-end by a person. R1 is the runner. A1/A2 are not yet proven to be
board gaps: they need Z2's confirmation that the arrival draft completes.

Note on `REAL_DEPLOY=1`: on claude/w40k-z1-orks's own board (cp18), the real-click deployment had Boyz Confirms refused
and found no spot for the Battlewagon. On this merge's board it placed every unit. So real-click deployment is opt-in
there, and the default run keeps the one-call BoardUI.placeAt (13/13 hot-seat).

## Owners' findings (2026-12-24, after the report)

| # | finding | by |
|---|---|---|
| R1 | Fixed in Y1's runner, 6da5c223a, adapted from the scratch patch. | Y1 |
| A1/A2 | Runner side: Z3 44ab9b89d adds a deployDraft branch to placeNear, so an arrival is set down whole at the nearest legal spot. A Lootas Rapid Ingress set-up with no legal whole-unit spot remains (Y1 / Z2). | Y1, Z3 |
| B1 / Z1 | Not board gaps: the press opened the unit's unit_selected_to_move window (CALISTUS), and only the window's answers are offered until it is answered, as in Godot. After a decline the panel offers BEGIN_ADVANCE, REMAIN_STATIONARY and #end-unit-move (zero move). The runner has to answer the window first. | Y3 |
| B2 | Godot-faithful: no unit has an enemy within 12", so Godot lists no charger and no Skip Charge. The player ends the phase. Runner: take END_CHARGE. | Y5 |
| F1 / B4 | Runner bugs on the phone: a panel-button click scrolls the page, so screenAt went off-screen; picks also persisted. Patch: Y6 b0f94fb61 (.llm/patches/y6-active-human-phone-scroll-on-y1-6da5c223a.patch). After it, phone runs: 0 fight gaps, 0 assisted, game end. | Y6 |
| B3 | Engine offers BATTLE_SHOCK_TEST U_BIG_MEK_B on Y2's tip; the dialog not rendering for the human seat is a UI question (ui-kit BattleShockSequenceDialog / the runner's page), possibly behind the seat-local drawn-missions review. Open with Y5 / Y1. | Y2 |
