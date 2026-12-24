# Web deviations from Godot (for the UI-feel review)

Places where the web app deliberately looks or behaves differently from Godot. Each row says why and where it is
tested, so a reviewer can decide whether to keep it. Rules behaviour is not here: copied Godot rules defects and
their opt-in fixes are in `.llm/godot-defects-copied.md` and `.llm/defect-fix-plan.md`. Board visuals are covered
by `.llm/board-visual-parity.md`. The touch rows below are Z4 additions on Z2's touch row (Z2 25b2fb64d; Z4 2e7994a99).

## Touch (phone / tablet): the board panel's touch row

Godot's phone toolbar (`autoloads/TouchInputAdapter.gd` `_build_toolbar`) has buttons for only some of the hotkeys:
▾, + / −, Fit, Board, Tape, ⟲ ⟳, All, Multi, Undo, Info, R-tap, ?, Esc. Every other board tool is keyboard-only in
Godot, so on a phone it cannot be reached at all. The web adds those tools as buttons.

| Button | Godot key | Web behaviour on a phone | Why | Tested by |
|---|---|---|---|---|
| Threat | Tab **held** (ThreatOverlay) | A **toggle**: a tap shows every enemy unit's shooting reach (yellow) and 12" charge reach (red, dashed); a second tap hides it. | A phone has no key to hold. | `game-test/scripts/threat-overlay-app.ts` (phone), board e2e "threat view (phone)" |
| Probe | X **held** (LoS probe at the cursor) | A toggle. The probe starts at the middle of the view, and **a tap on the board moves it there**; while it is on, a tap does nothing else. | A phone has no cursor and no X key. | `threat-overlay-app.ts` (phone: Probe) |
| Clear | Y | Clears the measuring-tape lines. It is disabled while there are none. | | — |
| Vision | Shift+L (vision map panel) | Opens or closes the panel. | | — |
| Rings | A (aura rings) | A toggle. | | `threat-overlay-app.ts` (phone: Rings) |
| Grid | G (1" grid) | A toggle. | | `threat-overlay-app.ts` (phone: Grid) |
| Hint | K (AI suggestion) | Opens the suggestion card. Shown only when the AI data is loaded. | | — |

Two related deviations by Z2 (25b2fb64d):
- The touch row sits **in the board's panel**, not over the board. Placed over the board, it hid tokens near the edge
  in a board e2e.
- LoS on the row is a toggle for the L-held sight-line overview.

Not ported from Godot's toolbar:
- Board: the web view does not rotate.
- ⟲ / ⟳, All, Multi, Undo, R-tap: the web panel has its own Pick models / Select all / Undo buttons; turning a
  model by touch is Z2's touch-rotate row.

## HUD / unit card

Row recorded for Y5 (y5e c16f731f7):

| Web element | Godot | Deviation | Why | Tested by |
|---|---|---|---|---|
| Unit card effects chip ("▸ Re-roll hit 1s, +1 to Hit, Lethal Hits…") | `ShootingController._refresh_shooter_status` (:1509-1531) | The web chip shows "+1 to Hit", "+1 to Wound" and "Re-roll failed hits/wounds". Godot's readout never shows them. It tests the flags `effect_plus_one_to_hit` / `effect_plus_one_to_wound`, which nothing sets: `EffectPrimitives.gd:196/201` set `effect_plus_one_hit` / `effect_plus_one_wound`. It also ignores the 'failed' re-roll scope. | Showing the effects that are really active is what Godot's readout intends. Display only; the rules are untouched. Also listed as Y5-UI-1 in `.llm/godot-defects-copied.md`. | `ui-kit/test/unit-card-effects.test.ts` |

## Open questions for the review

- Should the held views stay **toggles** on a phone? Godot's desktop behaviour is "on only while held"; a toggle can
  be left on by mistake (the button shows pressed).
- While **Probe** is on, a tap on the board only moves the probe, so a unit cannot be selected. Is that acceptable,
  or should a tap on a token still select it?
