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

## Fight phase panels (Y6, Z2 gap sweep rows 51–58)

The Fight panel's sections are Godot's right-panel sections (FightController), with these differences.

| What | Godot | Web | Why | Tested by |
|---|---|---|---|---|
| Fight phase banner (row 51) | `FightPhaseStateBanner` sits under the top bar, across 15–85 % of the screen width. | `#fight-banner` heads the board's Fight panel; the same three labels and colours and the 1.8 s "X COMPLETE → Y" overlay. | The web's top bar is ui-kit's HUD; the board panel is where the fight sections live. | `fight.ts` "Fight phase banner" (desktop + phone); board `fight-panels.test.ts` |
| Pile In / Consolidate step section on a **phone** (row 53) | The right panel lists the units ("PILE IN STEP — PLAYER N", rows tagged [Engaged] / [Charged] or the 12.08 mode); a row opens the PileInDialog. | Desktop: the same section (`#fight-step`) in the board panel. Phone: the section stays in the board panel, but the modal Pile in / Consolidate prompt covers it; the prompt's per-unit options carry the same tags ("Pile in: Boyz [Engaged]") and the other seat reads "Waiting for Player N to finish their pile-in moves...". | On a phone the prompt (Godot's PileInDialog) is modal and full-width, so the section behind it cannot be tapped (coordinator's call, 2026-12-24). | `fight.ts` "Pile In / Consolidate step section" (phone: the prompt's tags); ui-kit `fight-step-tags.test.ts` |
| Consolidation mode switch (row 58) | `set_consolidate_mode_11e` re-derives the context and reverts only the preview moves illegal under the new mode. | Picking another mode's option starts a new draft (every model back). | The prompt's options are separate board moves. | ui-kit `consolidate-mode.test.ts` |
| Fight Sequence row click (row 54) | Every row is clickable and sends SELECT_FIGHTER (the phase refuses a unit it cannot select). | Only the rows this seat can pick now are buttons. | No refused clicks. | `fight.ts` "FIGHT SEQUENCE list" |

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

## Calc Simulate offline after one online open (C1, one-board S6; refines Phase 0 D4)

Phase 0 D4 (`.llm/phase0-workspace-design.md` §4.1): an app's service worker precaches **every** built file, so the
app works offline in full after the first visit. The calc's 🔮 Simulate (S6) loads the engine, the AI, the sim worker
and their data, about 3 MiB gzip, which doubled the calc's install (3.03 → 6.00 MiB gzip) for every user, Simulate or
not, and every engine change would have re-downloaded it on each release.

| What | Web behaviour | Why | Tested by |
|---|---|---|---|
| Simulate's files (`tools/vite/apps.mjs` calc `swLazy`: whatiftab, livegame, enginedata, sim.worker, the engine / AI JSON) | Not downloaded when the calc installs (`const LAZY` in `sw.js`, out of SHELL). The first time Simulate is opened **with a connection**, the service worker caches what it loads; from then on Simulate works offline. A release carries an unchanged LAZY file over from the old cache. Opened offline before that, Simulate says it must be opened once with a connection. | The install stays at 3.03 MiB gzip; most calc users never open Simulate. | `apps/calc/e2e/e2e-calc-simulate-offline.mjs` (install without LAZY; online open caches all 15; offline reload + Simulate + 10 play-outs + Play this branch, with the HTTP cache off; never-opened-online message), `tools/test/sw-template.test.mjs` (LAZY install / carry-over / prune), `tools/test/build-pipeline.test.mjs` + `check-dist` (SHELL ∪ LAZY = the built files; nothing loaded up front needs a LAZY file) |

Everything else in the calc (and every file of the other apps: their `swLazy` is empty) is still precached whole.

## Pile-in / consolidate move: Shift-drag moves the whole unit (Y3)

Godot's PileInDialog / ConsolidateDialog (FightController `_start_model_drag_pile_in` → `_model_id_at_pos`) drags the
**one model pressed**; there is no way to move the whole unit at once except "Auto Pile In". The web does the same for a
plain drag (and a plain touch drag), and adds one **web-only extra**:

| Gesture | Godot | Web | Why | Tested by |
|---|---|---|---|---|
| Shift-drag (desktop) / long-press then drag (touch) in a pile-in or consolidate move | — (a drag is always one model) | Moves the **whole unit** by the same vector (locked base-contact models stay; the 3" cap and pivot costs still clamp it) | A quick way to move a large unit that keeps its formation; additive, the Godot gesture is unchanged | board e2e "row 60 / 61" (Shift-drag 10" held at 3"), `--only longpress` (phone: quick drag = one model, long-press = whole unit) |

Elsewhere (Movement, Charge, the board's direct pile-in drag without the dialog) a plain drag still moves the unit and
Shift-drag one model, as before. The modifier is swapped only inside the pile-in / consolidate move.

## Charge targets: a tap adds (touch)

| Behaviour | Godot | Web on a phone / tablet | Why | Tested by |
|---|---|---|---|---|
| Picking charge targets | A plain click (row or board) picks that target **alone**; Ctrl / Cmd / Shift + click adds or removes one (ChargeController `_try_click_select_target`, `select_target_by_id`). | Desktop: the same. **Touch: every tap adds or removes** (a board tap on an enemy, or a tap on its row), as before. The Step 2 line says "tap more to add them". | A touch has no modifier key, so a single-pick tap would make a multi-charge impossible on a phone. | board e2e "row 35" (desktop: single pick, Ctrl adds, a plain row click picks alone; phone: a tap adds, a second tap removes) |

## Squad colour / label (row 68)

| Behaviour | Godot | Web | Why | Tested by |
|---|---|---|---|---|
| Token look in the letter style | Ring colour mode (the default): a neutral base, the squad's colour as an inner band (FactionRing), a thin teal / magenta player-slot ring on the rim (SlotRing). | The squad-colour band is drawn (same geometry: mid 0.74 r, max(3.5, 0.18 r) wide); the base keeps the web board's player-colour fill and stroke instead of the neutral base + slot ring. | The player-colour fill already marks the side on the web board; changing every token's base is a separate look change for the whole board (the Calc's output is frozen). | board e2e "row 68" (ring = squad colour), unit-visuals.test.ts |
| Change Color / Change Label | Right-click menu (desktop). | Desktop: the same. **Touch: no right-click, so no menu** (the unit card still shows the stats). | A long-press is the single-model drag on touch. | board e2e "row 68" (desktop) |

## Board view rotation (C1, USER DECISION 2026-12-24; a web addition: Godot has no board rotation)

| What | Web behaviour | Why | Tested by |
|---|---|---|---|
| The shared board (`@w40k/board` BoardUI): `rotation` option, `setRotation(deg)`, `viewRotation` (0 / 90 / 180 / 270, clockwise) | The view turns a quarter at a time. View only: the state, actions, saves, replays and online sync never see it; each player / tab turns its own view. Pointers map to board coordinates through the turned group's CTM, so tap / drag / pinch / wheel / pan, rulers, base to base, sight, ghosts and staged moves behave as unturned. Texts stay upright; the HUD caption stays at the view's top-left. The camera starts fitted after a turn. | A landscape screen shows the long table sideways (the calc has had its 🔄 since 1.1xx); the user asked for it on the game board too. | `packages/board/test/rotation.test.ts` (matrices, board <-> view, markup), the whole board e2e suite run turned (`node scripts/e2e.ts --rot 90`, desktop + phone), `apps/calc/e2e/e2e-calc-board-gestures.mjs` with `CALC_ROT=90` (every calc gesture turned, both board paths, `fixtures/board-gestures-90.golden.json`) |
| The calc's ?board=ui path | The calc's 🔄 is BoardUI's view rotation (it was hidden there while P3 was open). | One board: the calc's turn and the game board's are the same feature. | the same gesture e2e (`CALC_BOARD=ui CALC_ROT=90`) |
