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

## Board view rotation (C1, USER DECISION 2026-12-24; a web addition: Godot has no board rotation)

| What | Web behaviour | Why | Tested by |
|---|---|---|---|
| The shared board (`@w40k/board` BoardUI): `rotation` option, `setRotation(deg)`, `viewRotation` (0 / 90 / 180 / 270, clockwise) | The view turns a quarter at a time. View only: the state, actions, saves, replays and online sync never see it; each player / tab turns its own view. Pointers map to board coordinates through the turned group's CTM, so tap / drag / pinch / wheel / pan, rulers, base to base, sight, ghosts and staged moves behave as unturned. Texts stay upright; the HUD caption stays at the view's top-left. The camera starts fitted after a turn. | A landscape screen shows the long table sideways (the calc has had its 🔄 since 1.1xx); the user asked for it on the game board too. | `packages/board/test/rotation.test.ts` (matrices, board <-> view, markup), the whole board e2e suite run turned (`node scripts/e2e.ts --rot 90`, desktop + phone), `apps/calc/e2e/e2e-calc-board-gestures.mjs` with `CALC_ROT=90` (every calc gesture turned, both board paths, `fixtures/board-gestures-90.golden.json`) |
| The calc's ?board=ui path | The calc's 🔄 is BoardUI's view rotation (it was hidden there while P3 was open). | One board: the calc's turn and the game board's are the same feature. | the same gesture e2e (`CALC_BOARD=ui CALC_ROT=90`) |
