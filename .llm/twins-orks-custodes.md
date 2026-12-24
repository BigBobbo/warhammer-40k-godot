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
| dice_grouped_log_render, dice_icons_simple_cards, dice_log_structured_steps, inline_dice_log_render, resolution_log_dice_icons, gamelog_dice_line_height | twin_dice_log | GAP | Y1 (apps/game mount.ts): the app's log is built without the dispatch dice, so the Dice tab stays "No rolls yet"; then Y5 (ui-kit log.ts): grouped ×N icons, step chips, dice in the entry |
| game_log_ability_filter | twin_game_log_ability_filter | GAP | C1 (engine game log): there is no port of UnitAbilityManager add_ability_entry, so the Abilities chip never has entries |
| game_log_long_entry_expandable | twin_game_log_long_entry | GAP | Y1: the Game Log note box is not wired (no UiEvents.onNote handler) |
| handoff_pass_the_device | twin_handoff_pass_the_device | PASS | |
| mission_discard_dialog_height | twin_mission_discard_dialog_height | PASS | |
| formations_dialog_full_height | twin_formations_dialog_full_height | GAP | Y5 / Z2: the Formations prompt runs past the screen bottom |
| controls_menu_mouse_wheel | twin_controls_menu_mouse_wheel | GAP | Y1: the app's Settings page has no Controls tab (ui-kit settings / hotkeys are not mounted) |
| objective_labels_survive_load | twin_objective_labels_survive_load | PASS | covers the save/load round trip as the web does it: the game is kept in the browser and resumed from the menu |
| taktikal_enhancements_load | twin_taktikal_enhancements_load | PASS | |

## Not twinned: no web counterpart, or a decision is needed

| Godot scenario | why |
|---|---|
| ork11e_enh_builder_cloud_army, cus11e_enh_builder_cloud_army | Blocked: the web game's New game picker only offers the bundled `40k/armies` lists; there is no cloud or builder army source (apps/game) |
| regression_single_after_partial_tight, regression_single_after_tight_same_unit, screenshot_model_type_picker_unit_card | The web deploys a whole unit's formation with one click: it has no SINGLE / SPREAD / TIGHT per-model mode and no model-type picker. Decision: n/a, or a missing feature? |
| cursor_focused_zoom, scroll_wheel_zoom, wheel_zoom_ui_scoped | Board zoom is Z2's work in progress (asked Z2 who writes the twins) |
| save_dialog_user_dir_roundtrip | The web has no Save dialog; its save / load is Resume, covered by twin_objective_labels_survive_load |
| save_load_dialog_above_log | No Save & Load dialog in the web (n/a) |
| dashboard_left_side_layout, phase_end_dialogs_centered | Godot-specific HUD layout (LeftRoster hidden by default; end-phase prompts centred); the web docks prompts by design. Decision: n/a? |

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
