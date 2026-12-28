# Phone UX: findings and plan (web game app, `/game/`)

Measured 2026-12-26 on v1.234.0, production build, Playwright Chromium emulating iPhone 13 (390x664), iPhone SE
(375x667), Pixel 7 (412x839) and landscape. **The whole plan is built: rows 1-4 in v1.237.0, 5-9 in
v1.238.0** (what was built: `.llm/web-deviations.md` "Phone layout"). Still to do: one full turn on real phones. "Now" below is v1.234.0 and the "prototype" is
`.llm/evidence/phone-ux/prototype.js`, a script injected into the page to test the ideas.

**Limits of the evidence.** Emulated phones, not real ones: no real Safari toolbars, notch or thumbs. Tap tests assume a
finger lands with a 4 px standard deviation per axis (an assumption, not a measurement); compare the columns, don't read
them as real-world rates. Not tested: online play, deployment past the roll-off, resolving a charge or a fight, tablets.

## Rows 5-9 as built (v1.238.0)

| | v1.237.0 | v1.238.0 |
|---|---|---|
| Board, iPhone 13 / Pixel 7 on their side | 180x132 / 205x150 px (upright, 132x180 / 150x205) | 452x331 / 476x349 px (lying down) |
| Tap selects the right unit, Movement, on its side: iPhone 13 / Pixel 7 | not measured | 98% / 98% |
| A 32-40 mm model, iPhone 13: whole board / after "Unit" / in the magnifier | 12 px / pinch by hand / - | 12 / 50 / 55 px |
| First roll-off a tie | the button did not change, no message | "Player 1 rolled 1, Player 2 rolled 1: tied, roll again!" |
| Phone asleep, its connection dead (e2e `lost-click-offline.ts`) | looked connected; moves missed until a reload | back and caught up 4 s after it is shown |

**Two corrections to what this file and earlier reports said.** The first "Roll off" press was never ignored: the seeded
roll is a tie and nothing said so. And no Shooting tap picked a neighbour: the 8 of 64 were all taps on a Warboss leading
Boyz, which rightly select the joined unit, so Shooting is 64 of 64, zoomed or not.

Pictures: `.llm/evidence/phone-ux/steps5-9-*.jpg` ("before (v1.235.0)" in them is the build released as 1.237.0). Not tested: a real phone (Safari's pinch, the wake lock being granted,
Home Screen install). A host whose link died has a new code, so the guest needs the new invite; the "Connection lost"
window shows it.

## Step 1 as built (v1.237.0)

| | v1.234.0 | v1.237.0 |
|---|---|---|
| Board, Movement: iPhone 13 / SE / Pixel 7 | 116x158 / 116x158 / 164x223 px | 331x452 / 318x433 / 402x548 px |
| Board, iPhone 13 landscape | 116x158 px | 132x180 px (fixed in v1.238.0) |
| Tap selects the right unit, Movement: iPhone 13 / SE / Pixel 7 | 28% / 34% / 48% | 95% / 95% / 100% |
| Tap selects the right unit, Shooting: iPhone 13 | 53% | 88% (100% counted rightly, see above) |

64 taps a cell, 4 px deviation as below; questions answered and opened panels closed between taps. (A tap that
strayed off the board's top edge could open the VP Timeline or Reserves panel; fixed in v1.238.0.)
Pictures: `.llm/evidence/phone-ux/step1-*.png`.

## Results of the research (v1.234.0 against the prototype)

| | Now | Prototype |
|---|---|---|
| Board, iPhone 13, Movement | 116x158 px (7% of the screen) | 351x478 px (65%) |
| Scale | 2.6 px per inch | 8.0 px per inch |
| Median model size | 4 px | 12.5 px |
| Board, iPhone 13 landscape | 116x158 px | 409x300 px (board turned 90°) |
| Tap selects the right unit, Movement: iPhone 13 / SE / Pixel 7 | 33% / 32% / 42% | 89% / 90% / 98% |
| Tap selects the right unit, Shooting: iPhone 13 | 52% | 86% |
| Visible controls under 44 px (iPhone 13, Movement) | 30 of 30 | 5 of 15 |
| "End This Unit's Move" after a drag | off screen, below the fold of the panel | pinned under the board |

Separate effect of each fix on the iPhone 13 Movement taps: tap tolerance alone 33% -> 71% (but 13 of 96 picked the wrong
unit); bigger board alone 69%; both 89% (2 of 96 wrong). The tolerance needs the bigger board.

## What is wrong now

1. **The board gets the leftovers.** Top bar + phase bar take 270-290 px in portrait; vs AI adds a third and fourth row
   (top bar alone 173 px). Round, phase and "your turn" are shown twice. The sheet takes up to 46% (`ui-kit.css:223`).
2. **The needed button is often off screen.** The Controls panel is about 1,000-1,220 px of content in a 160-204 px
   window, and its first 175 px are a debug line ("state hash") and 15 tool buttons.
   In a new vs-AI game on an iPhone 13 the bar says "your move" while "Roll off to determine who deploys first" sits at
   y=743 on a 664 px screen; on a Pixel 7 it is cut off by the panel edge.
3. **No finger tolerance.** A press must hit the drawn base exactly. Most misses do nothing, with no feedback.
4. **Landscape is unplayable.** iPhone 13: the panel is 15-37 px high. Pixel 7: 863 px is past the 760 px phone
   breakpoint (`hud.ts` placeArmy), so it gets the 3-column desktop layout with a 133x182 px board.
5. **Zoom is manual.** `fitSelection()` exists (Shift+F) but has no touch button and nothing calls it on a selection.
6. **The page can be zoomed by accident.** A pinch on the header zooms the whole page (2.3x in the test).
7. **Covered by overlays.** The phase banner covers the board and hides controls at each phase change; "Game autosaved"
   lands on the End Phase button. The pile-in prompt puts Confirm below the fold.
8. **Desktop wording and controls.** "Click a unit", "Shift-drag", "Suggest (K)", a keyboard help button, a "Dice" and
   "Mathhammer" tab cut off at the right edge with no hint that the row scrolls.
9. **Surrender** is a permanent top-bar button (it does ask for confirmation).
10. **No phone lifecycle handling.** No wake lock, no `visibilitychange` handling in the app code.

Not a problem: speed. With 4x CPU slowdown, pinch and pan held about 60 fps (p95 17-33 ms); first load 2 MB to the menu.

## Plan, in order (all done: 1-4 in v1.237.0, 5-9 in v1.238.0)

| # | Change | Where | Size |
|---|---|---|---|
| 1 | One-row top bar (☰, turn, VP/CP); Save, Surrender, AI speed, AI turns move into ☰ | `apps/game/src/ui/play.ts`, `style.css` | M |
| 2 | Board fills the screen; tabs become a bottom bar that opens a sheet over the board | `ui-kit/src/hud.ts`, `ui-kit.css` | M |
| 3 | Pinned action bar: the 1-3 actions that matter now (Move / Advance / Stay still -> End Move / Undo / Reset -> End Phase; Roll off) | `board/src/interact.ts` exposes them, `hud.ts` draws them | L |
| 4 | Touch tolerance: nearest unit within 22 px, units that can act first; keep the finger's offset during a drag | `interact.ts` `#pointerDown` | M |
| 5 | Landscape layout (board left, 250 px panel right, board turned 90°); choose the phone layout by coarse pointer + short side, not width < 760 | `hud.ts`, `ui-kit.css` | M |
| 6 | Zoom to the selected unit; floating buttons for zoom-to-unit, whole board, tools drawer | `interact.ts` | S |
| 7 | Magnifier or offset while dragging, so the finger does not hide the model | `interact.ts` | M |
| 8 | Short non-blocking phase banner, toasts clear of buttons, touch wording, no state hash, no page pinch | css + strings | S |
| 9 | Wake lock during a game, reconnect on return, "Add to Home Screen" hint | `apps/game` | S |

1-4 together are what makes it playable; do them as one release. 5-6 next, then 7-9.

### Traps found while prototyping

- `#fitView` treats anything over the board as a cover and pans the board away from it. Floating buttons triggered this
  in landscape; it stopped when they were removed. They need excluding from the cover probe.
- Buttons over the board also hide units under them: they need a margin or must move away while a unit is dragged.
- Existing e2e scripts and the tutorial look for the Controls tab and `#touch-tools`; both will need updating.
- Prototype polish still missing: header text clips, tab labels clip in landscape, the tools button does nothing.

### Check for each step

A phone e2e on the four sizes that fails if: the board is under 50% of a portrait screen, the current phase's main action
is off screen, or any main control is under 44 px. Then one full turn on a real iPhone and a real Android phone.

## Outside references

- Target size: 44 pt (Apple), 48 dp (Material), 24 px minimum in WCAG 2.2 SC 2.5.8:
  https://support.google.com/accessibility/android/answer/7101858 , https://adrianroselli.com/2019/06/target-size-and-2-5-5.html
- Finger covering small targets: the "Shift" callout had much lower error rates than plain touch (Vogel & Baudisch, CHI 2007):
  https://projects.csail.mit.edu/hci-reading/papers/chi2007-vogel.pdf
- A mobile RTS team found units too small to tap and zooming alone no fix, and moved unit information to a bottom panel:
  https://medium.com/hypemasters/mobile-rts-interface-the-story-of-how-hypemasters-rediscovered-the-genre-dc7fbaa5b05c
- iPhone Safari still lacks element fullscreen (WebKit bug), so Home Screen install is the route to a full screen:
  https://bugs.webkit.org/show_bug.cgi?id=310661

Images in `.llm/evidence/phone-ux/`: `portrait-before-after.jpg`, `landscape-before-after.jpg`, `current-problems.jpg`.
