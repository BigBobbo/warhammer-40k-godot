# Web deviations from Godot (for the UI-feel review)

Places where the web app deliberately looks or behaves differently from Godot. Each row says why and where it is
tested, so a reviewer can decide whether to keep it. Rules behaviour is not here: copied Godot rules defects and
their opt-in fixes are in `.llm/godot-defects-copied.md` and `.llm/defect-fix-plan.md`. Board visuals are covered
by `.llm/board-visual-parity.md`. The touch rows below are Z4 additions on Z2's touch row (Z2 25b2fb64d; Z4 2e7994a99).

## Phone layout: board first (under 760 px wide, or a touch screen under 500 px high)

Godot has one layout for every screen. The web's phone layout (measurements and reasons: `.llm/phone-ux-plan.md`):

| What | Web behaviour on a phone | Where | Tested by |
|---|---|---|---|
| Panel | The tabs' panes are a sheet over the board, closed at first. A tab opens it; the same tab, ▾, a new question or a press whose next step is on the board closes it. localStorage `w40k-phone-sheet` = `pinned` (browser scripts only, `@w40k/ui-kit/testing` `pinned()`) keeps it open on a row of its own. | `ui-kit/src/hud.ts`, `sheet-pin.ts` | `apps/game/e2e/phone-layout.ts`, `ui-kit/test/ui-kit.test.ts` |
| Action bar | The panel's next buttons are repeated in a bar that is always on screen; a press on the bar presses the panel's own button, so rules and checks are the same. Choices the bar has no room for (split fire, melee assignment, manual saves) open the sheet. | `board/src/primary-actions.ts`, `apps/game/src/ui/action-bar.ts` | `phone-layout.ts`, `board/test/primary-actions.test.ts` |
| End button | The phase's End button sits in that bar (same button, same End-Phase question). | `ui-kit.css` | `phone-layout.ts` |
| Forgiving taps | A touch goes to the nearest model whose edge is within 22 px; a unit that is no use now must be 6 px nearer to win. Not while placing, measuring or probing. Tablets too. A mouse is exact. | `board/src/touch-target.ts` | `phone-layout.ts`, `board/test/touch-target.test.ts` |
| Top bar | One row; everything but the turn line and the AI's status is behind ☰. | `apps/game/src/ui/play.ts`, `style.css` | `phone-layout.ts` |
| Pile in / consolidate / disembark question | Takes a fixed row under the board instead of floating over the models. | `ui-kit.css` | `apps/game/e2e/tutorial.ts` (phone, T3, T6) |
| Reserves badge | "Res. R2+" without the counts; a tap opens the Reserves panel, which has them. | `ui-kit.css`, `hud.ts` | `apps/game/e2e/player-features.ts` |
| On its side | A touch screen under 500 px high: the board on the left, turned 90° when it is taller than wide, and the controls in a column on the right, always open. The turn is added to the player's own rotation and is not saved. | `ui-kit/src/layout.ts`, `hud.ts`, `ui-kit.css` (`.uk-land`), `apps/game/src/ui/mount.ts` `sideTurn` | `phone-layout.ts` (landscape, pixel-side), `ui-kit/test/layout.test.ts`, `tutorial.ts` with `SIDE=1` |
| Zoom buttons | "Unit" frames the selected unit (Shift+F), "Board" shows the whole board (F). Each is there only when it does something, in the board corner with the fewest models under it, and hidden during a drag. | `apps/game/src/ui/zoom-buttons.ts` | `phone-layout.ts` |
| Magnifier | While a finger moves or sets down a model, a 132 px lens beside it shows the place about 4 times larger, with the drag's own readout (inches, coherency, why it is refused). Tablets too. | `board/src/loupe.ts`, `interact.ts` (`touchLens`) | `phone-layout.ts`, `board/test/loupe.test.ts` |
| Taps above the board | The lowest 14 px of the score row belong to the board, so a finger aimed at its top edge finds the model there. | `ui-kit.css` | `phone-layout.ts` |
| Phase banner, notices | The banner is a line at the board's top edge without the rules text. "Game autosaved" is not shown on a phone; on any device it never replaces a notice that is up. | `ui-kit.css`, `apps/game/src/ui/save-load.ts` | `phone-layout.ts` |
| Page zoom | A pinch never zooms the page during a game (`touch-action`, and `gesturestart` for Safari). | `style.css`, `play.ts` | `tutorial.ts` with `SIDE=1` (T1: a pinch that starts on the card) |
| Screen and connection | The screen stays on during a game (Wake Lock API). Back after 5 s or more, or when the network returns: a guest asks the room over its link and rejoins when that is dead; a host whose link died opens a new code, and the "Connection lost" window shows its invite (all devices). The relay pings a seated guest when someone else asks for the seat and frees it after 3 s of silence. | `apps/game/src/ui/phone-habits.ts`, `play.ts` `backAgain`, `core/online.ts` `wake`, `server/relay-server.js` `replaceDeadGuest` | `phone-habits.test.ts`, `online.test.ts`, `server/tests/guest-seat.test.mjs` |
| Home Screen hint | On the menu, once: iPhone and iPad by Share, Chromium by its install prompt. | `phone-habits.ts`, `app.ts` | `phone-habits.test.ts`, `phone-layout.ts` |
| Roll-off result (all devices) | Godot's dialog shows both dice; the web rolls from a button, so a notice says the dice and the winner, or "tied, roll again!". | `apps/game/src/core/rolloff.ts` `rollOffNotice`, `mount.ts`, `play.ts` | `phone-layout.ts`, `core.test.ts` |
| Tutorial (all devices) | The card's words are the web's own, written per screen: desktop, tablet, phone upright, phone on its side (Godot's name a log on the left, a big red button, a bottom toolbar). A spotlight on something in the closed panel points at its copy in the bar, or its tab. T7's stratagems step waits for Continue. | `apps/game/src/ui/tutorial/web-text.ts`, `overrides.ts`, `probes.ts` | `apps/game/test/web-text.test.ts`, `tutorial.ts` (all four screens) |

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
| VP Timeline: the score chip's "N VP" and a "📈 VP Timeline" button in the Missions tab open it; on a phone its bottom line reads "Tap to close" and closes it on a tap | `Main._toggle_vp_timeline_panel` (V only; "Press V to close") | Godot opens the panel only with V (a phone reaches it only through the touch toolbar's "Board" key, which synthesizes V — GODOT DEFECT Y5-UI-V). | A phone has no V key. The panel, its rows and its totals are Godot's. | `apps/game/e2e/player-features.ts` step 1, `ui-kit/test/vp-timeline.test.ts` |
| Weapon Range Comparison: a "📏 Weapon ranges" button above the army strip (the Army tab on a phone) opens it; on a phone its bottom line reads "Tap to close" | `Main._toggle_weapon_range_comparison_panel` (only the `weapon_range_panel` key, unbound by default) | Godot opens the panel only with a key nobody has by default. | Without a button the panel is unreachable (and on a phone always). The panel and its rows are Godot's; a bound key still toggles it. | `apps/game/e2e/player-features.ts` step 5, `ui-kit/test/weapon-ranges.test.ts` |
| Army strip row: the swatch and the label are buttons; the label opens the board's Custom Label dialog (max 6, empty = auto) instead of an inline field; the colour picker / label dialog are kept inside the window | ArmyPanel._build_unit_row (swatch Button -> UnitColorPickerPopup beside it; label LineEdit, placeholder "auto", submit on Enter); UnitColorPickerPopup.position = popup_position (no clamp) | The strip re-renders on every game update (an inline field would lose its text); a phone's bottom sheet puts the opening point at the screen's bottom edge. | Same result in the game state (GameState.unit_visuals). | `apps/game/e2e/player-features.ts` step 9, `ui-kit/test/ui-kit.test.ts` (army strip swatch / label) |
| Unit Color (unit_color_display_mode): 'full' fills the base with the squad colour (the player colour stays its rim); 'ring' keeps the web's player-coloured base with the squad ring | TokenVisual._draw_letter_mode: ring mode = neutral base LETTER_RING_BASE_FILL + rings; full = base_fill token_color | The web base has always carried the player colour (its stand-in for the T08 slot ring), so 'ring' keeps today's look. | The setting now changes the board, as in Godot. | `board/test/unit-visuals.test.ts`, e2e step 9 |
| Online load: the host's Save & Load Load starts a NEW hosted room from the save with fresh seat tokens; the lobby panel shows its invite; the old room's guest gets Connection Lost ("host left — waiting for a new code") and joins with the new invite. The guest has no Load | WebLobby SAVE-15 "Resume Saved Game" (host only, after the guest joined): the loaded state is sent to the connected guest (`resume_game`) over the same connection | The relay room cannot swap its state mid-room (`@w40k/net` has no replace-state message), so the guest re-joins with a new invite instead of receiving the state on the open connection. | Lets an online pair continue a saved game at all (before: "not supported yet"). | `apps/game/e2e/player-features.ts` step 8 (host desktop + guest phone, and the reverse) |
| Redeployment set-up: after "Redeploy <unit>" the player drags the unit on the board and a prompt's Confirm sends SET_REDEPLOY_MODEL_POS for every model, then CONFIRM_REDEPLOY ("Keep in place" = SKIP_REDEPLOY); the board's bare "Confirm redeployment" button is gone | RedeploymentPhase (no player UI: only its AI stages positions; a human can only end the phase) | A web addition: Godot's human player cannot place a redeploy at all. The engine judges every position (its own rules; its deployment-zone check never refuses in the Godot-faithful profile: GODOT DEFECT Y5-REDEPLOY-ZONE, fixed in new games). | Without it an Ork player's Razgit's Magik Map redeploy is unusable. | `apps/game/e2e/player-features.ts` step 7, `ui-kit/test/redeploy-placement.test.ts`, scenario `game-test/scenarios/web-only/redeploy_placement.json` |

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

Play › Table "🔀 What if…" (SIM's `apps/calc/src/whatif.mjs`, opened from the board's what-if action) is on demand too:
its `whatif` / `whatif-sim` chunks (the what-if with the bundled engine data) are in the calc `swLazy` since checkpoint
22 (the C1 + SIM merge left them precached, and check-dist failed: the eager crawl reached `ai-data` through them).
Simulate never loads them, so the offline e2e leaves them out of the files it expects after a Simulate open.

Everything else in the calc (and every file of the other apps: their `swLazy` is empty) is still precached whole.

## Board view rotation (C1, USER DECISION 2026-12-24): Godot's rotate_board_view, on the web board

Godot turns the board view: Main.rotate_board_view(PI / 2) (Main.gd:8085: +90° per press, snapped to a quarter turn,
about the board centre), from the rotate_board key (V, KeybindingManager.gd:40) and the touch toolbar's "Board" button
(TouchInputAdapter.gd:942); labels stay upright (DeploymentZoneVisual / GhostVisual). The web board does the same
(`@w40k/board` rotate.ts; BoardUIOptions.rotation, setRotation, viewRotation, rotateBoard, onRotate). Where it differs:

| What | Godot | Web | Why | Tested by |
|---|---|---|---|---|
| The V key | Bound to rotate_board AND toggle_vp_timeline; Main._input checks the VP timeline first, so V opens the VP timeline and never turns the board (TouchInputAdapter.gd:981 says so) | Since wave 12 (Y5, the VP Timeline on V) this is GODOT DEFECT Y5-UI-V: faithful = Godot's (V opens the VP Timeline, rotate_board unbound); fixed (new games) = Shift+V turns the board | agreed with C1 2026-12-24 | `apps/game/e2e/rotate.ts`, `apps/game/e2e/player-features.ts` step 1, ui-kit `test/game-bindings.test.ts` |
| The Board button on a desktop | only the touch toolbar has it | also in the board panel's view controls ("Rotate board"); the touch toolbar has "Board" after Fit as in Godot | a desktop player has no other button for it | `apps/game/e2e/rotate.ts` (desktop + phone) |
| Kept between games | no (view_rotation resets) | the game app keeps this device's turn (localStorage `w40k-board-rot`) | a phone held sideways wants it every game | `apps/game/e2e/rotate.ts` (a reload comes back turned) |
| The calc | its own 🔄 since long before | on ?board=ui the calc's 🔄 is BoardUI's rotation | one board | `apps/calc/e2e/e2e-calc-board-gestures-90.mjs` (`CALC_BOARD=ui`) |

View only, as in Godot: the state, actions, saves, replays and online sync never see it; each player turns their own
view. Pointers map through the turned group's CTM; the camera works in view coordinates. Proof beyond the rows: the whole
board e2e suite runs turned (`node scripts/e2e.ts --rot 90`, desktop + phone), `packages/board/test/rotation.test.ts`.

## Pile-in / consolidate move: Shift-drag moves the whole unit (Y3)

Godot's PileInDialog / ConsolidateDialog (FightController `_start_model_drag_pile_in` → `_model_id_at_pos`) drags the
**one model pressed**; there is no way to move the whole unit at once except "Auto Pile In". The web does the same for a
plain drag (and a plain touch drag), and adds one **web-only extra**:

| Gesture | Godot | Web | Why | Tested by |
|---|---|---|---|---|
| Shift-drag (desktop) / long-press then drag (touch) in a pile-in or consolidate move | — (a drag is always one model) | Moves the **whole unit** by the same vector (locked base-contact models stay; the 3" cap and pivot costs still clamp it) | A quick way to move a large unit that keeps its formation; additive, the Godot gesture is unchanged | board e2e "row 60 / 61" (Shift-drag 10" held at 3"), `--only longpress` (phone: quick drag = one model, long-press = whole unit) |

Movement is the same since wave 11 (next section). Elsewhere (Charge, the board's direct pile-in drag without the
dialog) a plain drag still moves the unit and Shift-drag one model.

## Movement move: Shift-drag moves the whole unit (Y3, coordinator decision for wave 11)

Godot's MovementController (`_handle_single_model_selection` → `_start_model_drag` → `_get_model_at_position`) carries
the **one model pressed**; to move several, the player picks them first (Ctrl+A `_select_all_unit_models`, a drag box,
Ctrl-click) and a press on a picked model drags the group (`_start_group_movement`, formation kept; a drop where only
some fit places those and keeps the rest picked). The web does all of that the same way, and adds one **web-only extra**:

| Gesture | Godot | Web | Why | Tested by |
|---|---|---|---|---|
| Shift-drag (desktop) / long-press then drag (touch) on a model of the unit moving | — (a drag is one model; Shift mid-drag drops a path corner) | Moves the **whole unit** as a group of every model: the group drop, so a drop the whole unit can't make places the models that fit and keeps the rest picked with "Placed N of M models — …". Shift pressed **during** a drag still drops a corner, as Godot. | A quick way to move a whole unit without Ctrl+A first; additive, the Godot gestures are unchanged | board e2e "Movement drag modes" (desktop + phone: plain drag = one model, Shift-drag = whole unit + partial drop, Ctrl+A / box + drag = the group), `--only longpress` (phone: quick finger drag = one model, long-press = whole unit) |

## Charge targets: a tap adds (touch)

| Behaviour | Godot | Web on a phone / tablet | Why | Tested by |
|---|---|---|---|---|
| Picking charge targets | A plain click (row or board) picks that target **alone**; Ctrl / Cmd / Shift + click adds or removes one (ChargeController `_try_click_select_target`, `select_target_by_id`). | Desktop: the same. **Touch: every tap adds or removes** (a board tap on an enemy, or a tap on its row), as before. The Step 2 line says "tap more to add them". | A touch has no modifier key, so a single-pick tap would make a multi-charge impossible on a phone. | board e2e "row 35" (desktop: single pick, Ctrl adds, a plain row click picks alone; phone: a tap adds, a second tap removes) |

## Squad colour / label (row 68)

| Behaviour | Godot | Web | Why | Tested by |
|---|---|---|---|---|
| Token look in the letter style | Ring colour mode (the default): a neutral base, the squad's colour as an inner band (FactionRing), a thin teal / magenta player-slot ring on the rim (SlotRing). | The squad-colour band is drawn (same geometry: mid 0.74 r, max(3.5, 0.18 r) wide); the base keeps the web board's player-colour fill and stroke instead of the neutral base + slot ring. | The player-colour fill already marks the side on the web board; changing every token's base is a separate look change for the whole board (the Calc's output is frozen). | board e2e "row 68" (ring = squad colour), unit-visuals.test.ts |
| Change Color / Change Label | Right-click menu (desktop). | Desktop: the same. **Touch: no right-click, so no menu** (the unit card still shows the stats). | A long-press is the single-model drag on touch. | board e2e "row 68" (desktop) |

## Web vs Godot: deliberate deviations and open UI questions (Z3: Save & Load, deployment strip / camera)

Places where the web game knowingly does something different from the Godot game, or where a Godot behaviour does
not carry over to a browser. Each row names the owner, the status, and what the user is asked to decide (if anything).

| # | Area | Godot | Web | Status | Owner |
|---|---|---|---|---|---|
| 1 | Save & Load hotkeys: save to a slot | KeybindingManager `save_slot_1..5` = Ctrl+1..5 (Main._unhandled_input) | **Alt+1..5** (ui-kit HOTKEY_BINDINGS, `saveLoadHotkey`), matched on the key code (Digit1..5) so Option+1..5 on a Mac works. Chrome / Edge keep Ctrl+1..8 for switching tabs and never hand them to the page. Rebindable in Settings › Controls (the game's save hotkeys follow the rebound table); a stored table still on the old Ctrl+N default takes Alt+N, a player's own key stays. Shift+1..5 (load) and `[` / `]` unchanged; the phone uses the dialog's Slot N Save. | Decided (user, via the coordinator, 2026-12-25): move to Alt+1..5 | Z3 |
| 2 | Save & Load: where saves live (cloud saves) | Desktop: local `.w40ksave` files, each named save / quick save / phase-start autosave also uploaded to the relay's `/api/saves` (SaveLoadManager dual-write; slots never), the list merged with the cloud's (local wins a name; `[Cloud] ` / `[Shared] ` rows); Godot's web build: the cloud only | **Godot's desktop behaviour**: the browser's IndexedDB (`w40k-game-saves`, the engine's own `.w40ksave` text) plus the relay's cloud saves (`apps/game/src/core/cloud-saves.ts`, CloudStorage's requests, queue and retry rule; the relay of Settings › relay URL, blank = this site; the player id `w40k_player_id` the cloud armies use). The same metadata and game_data as Godot (gzip + base64 at 50 KB+), so each game loads the other's cloud saves. Deliberate differences: (a) a failed upload says `Saved: X — on this device only (cloud save failed: <err>)` (quietly for an autosave) instead of Godot's `Save failed: Cloud save failed: <err>`, which reads as if the local save failed; (b) a cloud row always loads by its `owner_id` (Godot sends it for another player's row only, so its own-row load takes the newest save of that name from any player); the quick load stays local only, as Godot desktop's `quick_load` (no cloud fallback; Godot's web build downloads `quicksave` by name); (c) a 2xx answer that is not JSON (a static host with no relay) is an error, not an empty list; (d) a save over the relay's 2 MB body limit is refused before the upload (the relay cuts it off with no 413); (e) no startup `POST /api/players` (the relay registers the id on every request); (f) a manual save's metadata now carries `description: <name>` as Godot's Main._on_save_requested does; (g) a failed cloud delete says `Cloud delete failed: <err>` on both screens (Godot: `Save failed: Cloud delete failed: <err>` in game via Main._on_save_failed, nothing on the main menu, where no one listens to `save_failed`), for the reason of (a): the "Save failed:" prefix misleads; (h) Delete removes my cloud copy whenever I have one: a cloud row by its own ownership, a local row by my own cloud names only (Godot's `_cloud_save_index` is keyed by name over every player's rows, so another player's older save of the same name, e.g. `quicksave` or a phase autosave name, made Delete skip my copy silently), and also while its upload is still queued (Godot checks the last list only, so a delete before the upload landed left a `[Cloud]` copy; the DELETE runs after the PUT, and its 404 when that upload failed is not shown); (i) the overwrite prompt counts my saves only (Godot's `_save_exists_in_cache` counts `[Shared]` rows too, but the save goes under my id and overwrites nothing of theirs) | Decided (user, 2026-12-28: "Work on the cloud saves"): desktop dual-write | Z3 / cloud-saves |
| 3 | Save & Load: Export / Import | Disabled on Godot's web build (SAVE-19: desktop only) | Enabled: Export downloads the `.w40ksave`; Import reads a `.w40ksave` (compressed desktop saves too) | Deliberate: the only way to move a browser save to another device / the desktop game | Z3 |
| 4 | Save & Load in an online game | SAVE-8: a guest cannot load; the host can (the state is re-sent) | A guest cannot load (Godot's text); the host cannot either ("not supported yet") | Gap (host load not ported) | Z3 |
| 5 | Deployment progress strip labels (gap-sweep row 91) | Main._update_deployment_progress hard-codes "Player 1 (Defender)" / "Player 2 (Attacker)", so a save where P1 is the Attacker shows P1 as Attacker in the header but "Defender" in the strip | Each player's real role: meta.defender / attacker, else Godot's own header rule (Main.update_ui:8913-8919: the first-turn player is the Attacker; none yet: P1 Defender) | Deliberate (the strip agrees with Godot's header) | Z3 |
| 6 | Deployment progress strip / zone focus when a game is loaded mid-deployment (gap-sweep rows 91, 65) | Godot shows the progress strip and focuses the deploying zone only on a phase change into Deployment: loading a save already in Deployment shows no strip (Main._ready runs update_ui_for_phase before _setup_deployment_progress_indicator builds it) and no zone focus | The strip is shown whenever the phase is Deployment, a loaded game included; the zone focus follows Godot (phase entry and side change only, not on load) | Deliberate for the strip (a Godot load-order bug); faithful for the focus | Z3 |
| 7 | Deployment camera animation (gap-sweep row 65) | focus_on_deployment_zone tweens 0.6 s; focus_on_position_briefly tweens 0.5 s in, holds 1.5 s, tweens 0.5 s back | The camera jumps (no tween); the brief pan holds 1.5 s + 0.5 s, then jumps back | Deliberate (the web camera has no tween yet) | Z3 |
| 8 | Settings: Board Texture (SettingsService.board_style) | BoardVisual applies a shader per style: grass (texture), mud / desert / stone (value-noise blends of base / light / dark colours), felt (felt_texture.gdshader), tilepack (tileGrass1/2.png tiles), none (BoardBackground solid colour) | grass = the same texture; mud / desert / stone = the shader's base colour with a light / dark speckle tile; felt / none = the solid base colour; tilepack = the grass texture (its PNGs are not bundled) | Deliberate approximation (no WebGL shaders on the SVG board) | Z3 |
| 9 | Settings that change the rules mid-game (auto_allocate_wounds, disable_vehicle_collision) | Read by RulesEngine / ShootingPhase at the moment they apply, so a change in the in-game menu takes effect on the next roll | The room's engine context takes them when the game starts or resumes (the room and every AI replica must agree: lockstep); an in-game change applies from the next game / resume. An online guest plays with the host's values | Deliberate (lockstep determinism) | Z3 |
| 10 | First-run tutorial nudge (MainMenu TM4) in an automated browser | Shown on any fresh profile (a GUT / scenario run starts with a fresh TutorialManager progress file too) | Not offered when `navigator.webdriver` is set (Playwright / WebDriver), unless the URL has `?nudge`; every game-app e2e starts on a fresh browser profile and the modal would cover its first menu click. Players' browsers are unaffected | Deliberate (test harness only) | Z3 |
| 11 | Settings: Unit Style (unit_visual_style) — style_a and enhanced art | style_a draws procedural silhouettes (TokenDrawUtils) per VEHICLE / MONSTER / other; enhanced draws animated silhouettes or sprite sheets (SpriteResolver), and redraws every frame | The same layers otherwise (unit-styles.ts: Godot's slot colours and 3.5 px border, model numbers, the faction glyphs, the enhanced gradient / metallic rim / accent ring / CHARACTER chevron, the colourblind badge), but the unit-type art of style_a and enhanced is the T15 silhouette glyph (the letter style's), tinted the border colour, and does not animate | Deliberate (no procedural / sprite-sheet port yet) | Z3 |
| 12 | Settings: UI Scale (ui_scale) | SettingsService._apply_ui_scale sets the window's content_scale_factor: the whole canvas, board included, scales; phones start at 1.25 | The HUD around the board (top bar, side panels, prompt, dialogs) zooms by ui_scale and the side columns widen with it; the board keeps its own zoom (wheel / pinch). The web default stays 1.0 on phones too (the phone layout is its own) | Deliberate (the board already fits its box and zooms on its own) | Z3 |

The section below (AI4) also covers where the web port cannot do what Godot does (a browser has no file system, no
`user://`, no windowed tool): the mapping used instead, what Godot does, what the web does, and why.

## AI test cases ("Good call" / "Bad call" on the K card) — AI4

| | Godot (`AISuggestionTestCases.save_case`) | Web (`@w40k/board/ai-test-cases` + `storage.ts`) |
|---|---|---|
| Files | `<id>.w40ksave` (SaveLoadManager / StateSerializer), `<id>.meta` (`_create_save_metadata`), `<id>.json` (`wh40k_ai_test_case`) | The same three files, same names and formats: `serializeGameState` (gzip + base64 past 50 KB, via the browser's `CompressionStream`), the `.meta` sidecar (incl. the SAVE-11 preview), the case JSON (keys sorted, `"  "` indent) |
| Where | `user://ai_test_cases/` (a folder on disk) | IndexedDB database `w40k-ai-test-cases`, store `files`, one record `{name, text, savedAt}` per file, keyed `ai_test_cases/<file name>` |
| Path shown in ReviewStatus | the globalized disk path of the `.json` | `indexeddb://ai_test_cases/<id>.json` |
| Getting a case into the repo | copy the pair from `user://ai_test_cases/` into `40k/tests/ai_cases/` | the card's **⬇ Download case files** button (after a save) downloads the three files; copy them into `40k/tests/ai_cases/` |
| Re-checking | `bash 40k/tests/run_ai_test_cases.sh` | the same script on the downloaded files: Godot loads a web-written `.w40ksave` (checked 2026-12-24: a web good case PASS, the matching bad case FAIL, the AI repeating the call). `checkCase` (the TS port of `check_case`) judges a decision in Node |
| Toast | ToastManager "AI test case saved (good call)" | no toast system on the board: the card's ReviewStatus line (green / red) only; the `Main: AI test case save (...)` log line is kept |

Why: a browser page cannot write files; IndexedDB keeps the case across reloads
like `user://`, and the files stay byte-compatible so the Godot runner checks them.
