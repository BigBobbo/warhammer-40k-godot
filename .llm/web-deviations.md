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

## Open questions for the review

- Should the held views stay **toggles** on a phone? Godot's desktop behaviour is "on only while held"; a toggle can
  be left on by mistake (the button shows pressed).
- While **Probe** is on, a tap on the board only moves the probe, so a unit cannot be selected. Is that acceptable,
  or should a tap on a token still select it?

## Calc Simulate offline after one online open (C1, one-board S6; refines Phase 0 D4)

Phase 0 D4 (`.llm/phase0-workspace-design.md` §4.1): an app's service worker precaches **every** built file, so the
app works offline in full after the first visit. The calc's 🔮 Simulate (S6) loads the engine, the AI, the sim worker
and their data, about 3 MiB gzip, which doubled the calc's install (3.03 → 6.00 MiB gzip) for every user, Simulate or
not, and every engine change would have re-downloaded it on each release.

| What | Web behaviour | Why | Tested by |
|---|---|---|---|
| Simulate's files (`tools/vite/apps.mjs` calc `swLazy`: whatiftab, livegame, enginedata, sim.worker, the engine / AI JSON) | Not downloaded when the calc installs (`const LAZY` in `sw.js`, out of SHELL). The first time Simulate is opened **with a connection**, the service worker caches what it loads; from then on Simulate works offline. A release carries an unchanged LAZY file over from the old cache. Opened offline before that, Simulate says it must be opened once with a connection. | The install stays at 3.03 MiB gzip; most calc users never open Simulate. | `apps/calc/e2e/e2e-calc-simulate-offline.mjs` (install without LAZY; online open caches all 15; offline reload + Simulate + 10 play-outs + Play this branch, with the HTTP cache off; never-opened-online message), `tools/test/sw-template.test.mjs` (LAZY install / carry-over / prune), `tools/test/build-pipeline.test.mjs` + `check-dist` (SHELL ∪ LAZY = the built files; nothing loaded up front needs a LAZY file) |

Everything else in the calc (and every file of the other apps: their `swLazy` is empty) is still precached whole.

## Board view rotation (C1, USER DECISION 2026-12-24): Godot's rotate_board_view, on the web board

Godot turns the board view: Main.rotate_board_view(PI / 2) (Main.gd:8085: +90° per press, snapped to a quarter turn,
about the board centre), from the rotate_board key (V, KeybindingManager.gd:40) and the touch toolbar's "Board" button
(TouchInputAdapter.gd:942); labels stay upright (DeploymentZoneVisual / GhostVisual). The web board does the same
(`@w40k/board` rotate.ts; BoardUIOptions.rotation, setRotation, viewRotation, rotateBoard, onRotate). Where it differs:

| What | Godot | Web | Why | Tested by |
|---|---|---|---|---|
| The V key | Bound to rotate_board AND toggle_vp_timeline; Main._input checks the VP timeline first, so V opens the VP timeline and never turns the board (TouchInputAdapter.gd:981 says so) | V (rotate_board, rebindable through BoardUIOptions.bindings) turns the board | the web has no VP-timeline key; the binding's own name says rotate | `apps/game/e2e/rotate.ts` (desktop: V -> 180°) |
| The Board button on a desktop | only the touch toolbar has it | also in the board panel's view controls ("Rotate board"); the touch toolbar has "Board" after Fit as in Godot | a desktop player has no other button for it | `apps/game/e2e/rotate.ts` (desktop + phone) |
| Kept between games | no (view_rotation resets) | the game app keeps this device's turn (localStorage `w40k-board-rot`) | a phone held sideways wants it every game | `apps/game/e2e/rotate.ts` (a reload comes back turned) |
| The calc | its own 🔄 since long before | on ?board=ui the calc's 🔄 is BoardUI's rotation | one board | `apps/calc/e2e/e2e-calc-board-gestures-90.mjs` (`CALC_BOARD=ui`) |

View only, as in Godot: the state, actions, saves, replays and online sync never see it; each player turns their own
view. Pointers map through the turned group's CTM; the camera works in view coordinates. Proof beyond the rows: the whole
board e2e suite runs turned (`node scripts/e2e.ts --rot 90`, desktop + phone), `packages/board/test/rotation.test.ts`.
