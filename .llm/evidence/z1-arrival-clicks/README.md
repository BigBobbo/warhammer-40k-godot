# Z1 play-test gaps A1 / A2: reserves arrival and Rapid Ingress set-up by real clicks (Z3, 2026-12-24)

Question (coordinator): in Z1's 4 play-tests (`.llm/playtest/z1-ovc-scratch-y1y3y6z2`, z1-orks 4fc030124) every
reserves arrival (A1) and Rapid Ingress set-up (A2) timed out and was assisted. Can a player finish them by real
clicks only, on desktop and phone? Is the cause the board or the runner?

**Answer: the runner.** On Z2's board, all four of Z1's timed-out set-ups complete by real clicks / taps on both
devices: 32/32 on Z2 `454ec7167` (the board Z1 played) and 32/32 on Z2's tip `40a59d6ac` (contains 3cd6e416a).
Logs: `run-z2-454ec7167.log`, `run-z2-40a59d6ac.log`. Screenshots (40a59d6ac): `<case>-<device>-1-placed.jpg`
(set up, before Confirm) and `-2-confirmed.jpg` (after).

Driver: `web/apps/game/e2e/z3-arrival-clicks.ts` (game app, hot-seat). Each case loads Z1's gap dump (the room state
right before the step that timed out) and sets the unit up with pointer input only. Nothing is dispatched or placed
by script. Spot choice uses the AI's spots from Z1's run.log where known; otherwise spots the board's own read-only
verdict calls legal, or the battlefield edges.

| case | Z1 dump | step | path a player takes | desktop | phone |
|---|---|---|---|---|---|
| ds-allarus | h2-desktop seq 70 | PLACE_REINFORCEMENT, Allarus Custodians, Deep Strike | reserves tray → Arrive from reserves → 3 clicks (one per model) → Confirm Deploy | pass, 3 clicks | pass, 3 taps |
| ds-lootas | h1-phone seq 108 | PLACE_REINFORCEMENT, Lootas, Strategic Reserves | reserves tray → Arrive from reserves → 10 clicks → Confirm Deploy | pass, 10 clicks | pass, 10 taps |
| ri-guard | h2-desktop seq 132 | PLACE_RAPID_INGRESS_REINFORCEMENT, Custodian Guard | (P1) End Movement Phase → (P2) Rapid Ingress card: "[DS] Custodian Guard Sodality + Blade Champion" → Arrive (1 CP) → Set up → 1 board click → card's Confirm move | pass | pass |
| ri-tankbustas | h1-phone seq 73 | PLACE_RAPID_INGRESS_REINFORCEMENT, Tankbustas | the same | pass | pass |

The Rapid Ingress cases include one labelled TEST SETUP. A save does not keep MovementPhase's Rapid Ingress pick: the
load re-enters the phase, as Godot's does. The dump also has the stratagem's use recorded, so it would not be offered
again. The driver takes that use back (the usage_history entry, the active effect, 1 CP) so the player makes the whole
Rapid Ingress by clicks: End Movement, decline Fire Overwatch, pick the unit, set it up, confirm.

**Update (Z2 f4534911a, per-model Rapid Ingress draft):** 32/32 again (`run-z2-f4534911a.log`). Rapid Ingress is now
model by model too: Custodian Guard 4/4 (with its attached Blade Champion), Tankbustas 7/7 (with the Big Mek), one tap
per model. `#rapid-ingress #deploy-models` counts them, `#deploy-host-verdict[data-valid="true"]` shows when the whole
draft is legal, then the card's "Confirm move". So step 3 of A2 below is now one click per model.

## What the runner should click (for Y1's human-game runner)

**A1, an arrival (PLACE_REINFORCEMENT): the per-model draft, not one click.**
1. `#board-host #reserves button[data-unit="<id>"]:not([disabled])` (phone: open `[data-uk-hud-tab="controls"]` first).
2. `#board-host #reinforce #place-reserve`. A Deep Strike unit in Strategic Reserves shows `#place-deep-strike` /
   `#place-strategic-reserves` instead.
3. One click / tap per model on the board. Progress is `g.deploy-draft[data-arrival="true"][data-placed]` and
   `#deploy-models[data-placed][data-total]`. A click on an illegal spot places nothing, so try the next spot. Keep the
   models in coherency: `#coherency-banner` warns, and Confirm with models out of coherency sends nothing.
4. `#board-host #deploy-confirm`.

The runner's `placeNear` waits for the one-click `g.ghost.placement` verdict. That never comes on this path, which is
why it timed out.

**A2, Rapid Ingress: the prompt card's own board move.**
1. The pick. The prompt card `.uk-hud-prompt .uk-prompt[data-uk-dialog="RapidIngressDialog"]` has one
   `fieldset.uk-opt-group` per unit, with legend `[DS] <name>` / `[SR] <name>`; click its `Arrive (1 CP)`. On desktop the board's
   `button[data-ui="room-decide"][data-action-type="USE_RAPID_INGRESS"]` "Rapid Ingress: <name>" does the same.
   Match by the decision's `unit_name`: several units can share a prefix.
2. The prompt card's `button[data-uk-board]` "Rapid Ingress: <unit>" (phone: `[data-uk-hud-tab="prompt"]`). On desktop
   the board panel's `#place-rapid-ingress` also works. On the phone it is under the prompt sheet (see B2).
3. One click / tap on the board puts the whole formation there. The card then reads "Move is legal." If it doesn't,
   click elsewhere.
4. The card's `Confirm move`.

## Board notes for Z2 (none of these block a player)

- **B1.** Rapid Ingress started from the board's `#place-rapid-ingress` draws a per-model arrival draft
  (`g.deploy-draft[data-arrival="true"]`) that never takes a click (`data-placed` stays 0). The `#rapid-ingress` panel
  shows "click to set up. Cancel" with no Models counter and no Confirm Deploy. The clicks go to the prompt card's
  whole-unit move, so two mechanisms are shown at once. Godot's Rapid Ingress set-up is the deployment controller in
  reinforcement mode (Main._begin_rapid_ingress_placement), i.e. model by model like an arrival. Not fixed here.
- **B2.** Phone: after the pick, the board panel's `#place-rapid-ingress` (Controls tab) is covered by the prompt
  sheet (`.uk-board-notes` / `.uk-board-status`), so a tap does not reach it. The card's own button does.
- **B3.** Confirm Deploy with models out of coherency sends nothing. Whether the player is told why after the click
  is not verified; the amber banner is shown before it.

Not covered: the online seat (the cases are hot-seat), and Y1 + Y3 + Y6 on top of Z2. The set-up flow is Z2's board
plus the ui-kit prompt card.
