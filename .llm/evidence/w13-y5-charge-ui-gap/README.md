# W13 GX-charge-u-no-declare-charge-button-after-a-target (Y5)

**Root cause (board, not rules).** The engine accepts the charge (Y4's evidence). The board's panel
`mouseover` handler (weapon-tree hover → ⚔ FORECAST) called `render()` whenever the hovered weapon changed,
including when the pointer left the tree for any other panel element. That `render()` rebuilt the panel with
innerHTML, so the pointer's arrival on a button replaced that button with a new node *before* the press.

- In Y4's run, `#hoverWeapon` was left over from the Shooting phase. At T7 the pointer reached the Charge
  panel's "Ghazghkull Thraka (7.5")" row, the stale hover cleared, and the panel redrew.
- app-turn's element-bound press then hit a detached node: "Element is not attached", so no target was
  picked and "Declare charge (0)" stayed off.
- The same redraw also lost app-turn presses on "Select … for shooting" and "Complete shooting for unit".

**Fix** (`web/packages/board/src/interact.ts`). The forecast card now has its own slot (`#forecast-slot`).
A hover change swaps only that slot (`#swapForecast`) and never redraws the whole panel.

## Red / green

`apps/game/e2e/player-features.ts` step 11:
1. Load Y4's gap state (`charge-ui-scenarios/gx_charge_t7_state.json.gz`) at its Shooting phase.
2. Put the pointer on a weapon row, then move it to the board.
3. Play on to the Charge phase and select the Blade Champion.
4. Press the Ghazghkull row through the element.

Results:
- **Old board (train 3c36989cb).** Both viewports FAIL:
  `the row not redrawn: false; Error: elementHandle.click: Element is not attached to the DOM … "Declare charge (0)"`.
- **Fixed.** desktop and phone PASS: "Declare charge (1)" is on, and Declare charge records `pending_charges` [U_BLADE_CHAMPION_A].

`apps/game/e2e/shooting.ts` (shoot_targeting_readouts) checks two things on desktop and phone:
- the ⚔ FORECAST still follows the hovered weapon row, and returns to the picked weapon when the pointer leaves the tree;
- the quick-assign button under the pointer stays the same node.

## app-turn --strict --rules-profile fixed, desktop (train + this fix)

- PASS, 0 gaps.
- Panel-mouseover redraws during a press: 3 → 0.

Presses app-turn still reports as "covered" are a separate matter: either an element really overlays the
button, or a ui-kit hover-out highlight. No gap results from them.

Screenshots: `player-features-{desktop,phone}-11-charge-target-picked.png` and `…-11-charge-declared.png`.

## Follow-up (coordinator's flags 2 and 3)

- **ui-kit highlight hover-out.** Before: `onOut` → `setHighlights(null)` → a full panel redraw, which replaced the
  button under the pointer. Now an unchanged highlight set is a no-op, and a highlight redraw keeps the panel's nodes
  when the markup is unchanged.
  - player-features step 12 is red on the old board ("same node false") and green on desktop and phone.
  - Screenshots: `player-features-{desktop,phone}-12-highlight-hover-out.png`.
- **#fightDone.** The FightResolutionDock's complete summary is now cleared outside the Fight phase. In Godot the
  dock lives in FightController's panel and is freed with it.
  - Shooting scenario `fight_dock_phase_end` is red on the old board (#fight-stage 1, MELEE RESOLUTION on screen) and
    green on desktop and phone.
  - Screenshots: `fight-dock-after-phase-end-{desktop,phone}.png`.
  - The Fight phase is moved on with the test hook's transitionToPhase, because the other side's fighters are still to fight.
- **Gates at 74ae1d777:**
  - lint and tsc clean; board 505/0, apps/game 90/0, ui-kit 247/0;
  - board e2e 1819 PASS / 0 FAIL;
  - player-features 83/83;
  - shooting e2e: desktop 367/367; phone 329 PASS / 0 FAIL before a 2400 s cap, then its last two scenarios 38/38;
  - app-turn --strict --rules-profile fixed: desktop PASS, phone PASS, 0 gaps.
