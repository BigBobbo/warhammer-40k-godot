# Playwright twins: Orks / Custodes "unsupported: UI only" rows (Z5)

From AI1's Phase 7 audit: run-all lists 188 scenarios as "unsupported: UI only" that have no Playwright twin. Of
these, 107 involve Orks or Custodes: 2 are Orks/Custodes-focused and 105 run on the Orks-vs-Custodes fixtures.
The coordinator's plan (2026-12-24):
- twin the rows that have web UI today;
- list the rest for their owners;
- mark the 10e rows out of scope.

Each twin re-plays the Godot scenario as a **player** in `web/apps/game`, on desktop and on a phone (Pixel 7):
- It uses real clicks and taps, hot-seat "Pass the device" included.
- After each click it reads the Godot scenario's own assertions back through `window.__game`.
- It takes a screenshot of every visible effect.
- It checks that no engine error and no page error was logged.

The set-up half is in `twins/derive.ts`: the Godot `execute_script` set-up is ported to Node over the engine's own
functions and written as the twin's TEST SETUP. If the port does not reproduce the Godot step's own check, the run
stops.

Run with `npm run test:twins -w @w40k/game-test`. Output goes to `web/test-results/game-twins/`. Evidence is in
`.llm/evidence/twins/`.

**GAP** means the twin is written and runs, but the web is missing the UI the Godot scenario relies on. The twin
names the owner and turns into a PASS once that UI lands.

## Twinned (packages/game-test/twins)

| Godot scenario | twin | result | owner of the gap |
|---|---|---|---|
| secondary_score_or_hold_11e | twin_secondary_score_or_hold_11e | PASS | |
| secondary_discard_after_scoring | twin_secondary_discard_fixed / _tactical / _achieved_locked | PASS ×3 | |
| transport_deploy_shows_embarked_units | twin_transport_deploy_shows_embarked_units | GAP | Y5 (ui-kit unit card) + Z2 (roster): a transport's contents are not shown in deployment |
| dice_grouped_log_render, dice_icons_simple_cards, dice_log_structured_steps, inline_dice_log_render, resolution_log_dice_icons, gamelog_dice_line_height | twin_dice_log | PENDING on cp19; PASS desktop + phone on Y4 3c875c391 (524c778fd) | Y4's Game Log work (dice on the entries); `requires` NEEDS_Y4_LOG. Evidence .llm/evidence/twins/y4/ |
| game_log_ability_filter | twin_game_log_ability_filter | PENDING on cp19; PASS desktop + phone on Y4 3c875c391 (524c778fd) | Y4: passive-ability entries (room-host phase change inside withGameLogSink); `requires` NEEDS_Y4_LOG |
| game_log_long_entry_expandable | twin_game_log_long_entry | PENDING on cp19; PASS desktop + phone on Y4 3c875c391 (524c778fd) | Y4: the note box wired; `requires` NEEDS_Y4_LOG |
| handoff_pass_the_device | twin_handoff_pass_the_device | PASS | |
| mission_discard_dialog_height | twin_mission_discard_dialog_height | PASS | |
| formations_dialog_full_height | twin_formations_dialog_full_height | GAP | Y5 / Z2: the Formations prompt runs past the screen bottom |
| controls_menu_mouse_wheel | twin_controls_menu_mouse_wheel | GAP | Y1: the app's Settings page has no Controls tab (ui-kit settings / hotkeys are not mounted) |
| objective_labels_survive_load | twin_objective_labels_survive_load | PASS | covers the save/load round trip as the web does it: the game is kept in the browser and resumed from the menu |
| taktikal_enhancements_load | twin_taktikal_enhancements_load | PASS | |

## Round 2 (coordinator decisions, 2026-12-24 02:27): twins against the sessions' tips, PENDING here until cp17

Twins that need another session's work carry `requires`. On a tree without that work they report **PENDING**, not
FAIL; they were run on the owning branch.

| Godot scenario | twin | on | result |
|---|---|---|---|
| scroll_wheel_zoom | twin_scroll_wheel_zoom | Z2 claude/w40k-z2-ork-stratagems (zoom 25b2fb64d) | PASS: 6 notches 1.00 → 1.97, cursor drift 0.76 px, back to 1.00 |
| wheel_zoom_ui_scoped | twin_wheel_zoom_ui_scoped | Z2 | PASS: no zoom over the End Phase button, Game Log or side panel; zoom over the board |
| cursor_focused_zoom | twin_cursor_focused_zoom | Z2 | PASS on cp19 (892077b5a): the keyboard zoom landed with Z2's zoom; gap marker removed |
| regression_single_after_tight_same_unit | twin_regression_single_after_tight_same_unit | Z3 claude/w40k-z3b-space-wolves (per-model deploy 44ab9b89d) | PASS ×2 |
| regression_single_after_partial_tight | twin_regression_single_after_partial_tight | Z3 | PASS ×2 |
| screenshot_model_type_picker_unit_card | twin_model_type_picker_unit_card | Z3 | PASS ×2: Lootas picker Deffgun 0/8 · Kustom Mega-blasta 0/2 · Spanner 0/1; a pick plus a click counts 1/8 |
| ork11e_enh_builder_cloud_army | Z1's web/apps/builder/e2e/e2e-orks-codex-game.mjs (builder → relay → web game, desktop + iPhone 13) | Z1 claude/w40k-z1-orks (cloud picker 549acff75) | Z1's twin, not duplicated. The `#place` timeout is fixed in Z1 ca08839e1 (the swallowed throw now fails; real breaks fixed: Kommandos Split Unit?, per-model deploy + Confirm Deploy, End-Phase gate, pre-move window, Formations on a phone); desktop + phone pass (Z1's report, not re-run here) |
| cus11e_enh_builder_cloud_army | Z1's web/apps/builder/e2e/e2e-custodes-codex-game.ts | Z1 | Z1's twin, not duplicated. Run on Z1's tip: PASS 12/12; +1 W assert in Z1 a9f1f1ff9 |
| multi_detachment_builder_cloud_army, w3_builder_codex_datasheets | Z1's new web/apps/builder/e2e/e2e-builder-game-twins.mjs (`npm run test:e2e:builder-twins`) | Z1 a9f1f1ff9 | Z1's twins (Z1's report, not re-run here) |

### cp19 (892077b5a) full twins run

PASS desktop + phone on cp19: every twin above except the GAPs (transport contents, formations height, Controls tab)
and the three Y4 PENDINGs. The zoom twins (Z2) and the per-model deploy / model-type picker twins (Z3) now pass on the
checkpoint itself; cursor_focused_zoom passes too (its gap marker is gone).

Godot's set-up order: the four twins whose Godot scenario transitions BEFORE its set-up (score_or_hold, discard
fixed / tactical / achieved_locked: transition_to_phase 6, the Command draws, then the hand set-up) now ask the app for
that order (`test_setup_after_transition: true`, AI4, in cp19) instead of staying in the fixture's phase. derive.ts
re-derives them on the post-transition state (Godot's checks still reproduced); all four PASS desktop + phone.

## Decided n/a or routed (coordinator / Y5)

| Godot scenario | decision |
|---|---|
| dashboard_left_side_layout, phase_end_dialogs_centered | n/a: the web docks its prompts by design; these are Godot layout-only pins |
| save_load_dialog_above_log | missing feature → Z3 (Save & Load moved to Z3) |
| save_dialog_user_dir_roundtrip | the web's save / load is Resume, covered by twin_objective_labels_survive_load |
| T40_prospective_panel | n/a (Y5): `set_prospective`'s only caller is its own scenario; the player-facing forecast is HoverForecast (Z2 28b42d8d5) |
| T20, T21, T23 / T27, T39 | covered (Y5): the EpicChallengeDialog prompt; the saves prompt; `.uk-phase-bar .uk-end` in every phase; the board's #datasheet-modal |
| T33, T45 | n/a (Y5): Godot node hooks / a meta audit |
| T36, tier1 (name plate, range circle, terrain labels) | the board's (Z2) |

Routing of the GAPs:
- Dice tab and notes → Y4 (apps/game mount.ts, with Y1).
- Settings Controls tab and the Formations prompt overflow → Y5.
- Ability log → C1.
- Transport contents → Y5 (1eb09971) + Z2.
- The setup-after-transition option for the test host → AI4 (landed in cp19; the four twins use it).

## Listed for their owners (mapping only)

- **AI4**, 21 AI suggestion (K) rows, as e2e targets: ai_suggestion_*.
- **AI4**, 17 AI diagnostics rows, as Godot features to port: ai_11e_verbose_thinking, ai_actions_in_game_log, …
- **Z2**, 31 visual-baseline rows (T07–T47, tier1/tier2 polish, grass, scatter), cross-referenced to `.llm/board-visual-parity.md`.
- **Out of scope** (10e only), 9 rows: ai_suggestion_new_orders, auto_allocate_wounds_off, bully_boyz_da_boss_is_watchin, charge_overdeclare_fails, dread_mob_try_dat_button, hi_offer_after_charge_into_engagement, iss067_scout_only_reserve_e10_gated, taktikal_lissen_ere_taktiks, wound_alloc_overkill_skips_when_wiped.

## Notes for whoever extends this

- The app's test host applies `test_setup` **before** `transition_to_phase`, whereas Godot runs a scenario's set-up
  after its transition. A twin whose set-up must follow a phase entry stays in the fixture's phase, then transitions
  itself.
- Godot's `secondary_discard_after_scoring` step 34 hard-codes `_player_state["1"]`, but the fixture's active player
  is 2: the web harness and the app agree on 2, and Godot's `transition_to_phase` does not change it. The twins read
  the active player.
- The web shows hot-seat "Pass the device" when the acting seat changes. Every turn start changes it in play, so
  the handoff twin ends the outgoing turn rather than forcing a Command phase entry for the same player.
