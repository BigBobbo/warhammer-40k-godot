# Phase 5 feature matrix — every Godot player feature × web surface × e2e (desktop / phone)

Built 2026-12-22 by session Z3b for the Phase 5 exit gate ("e2e on phone + desktop
for every player feature"). Sources (read-only inventories, every row has a file:line
or a test name behind it):

- **Godot**: 957 windowed scenarios under `40k/tests/scenarios/` (sp 906, visual 49,
  agent_runs 1, goldens 1; **no multiplayer scenario**), the phase controllers
  (`40k/scripts/*Controller.gd`), `Main.gd`, `MainMenu.gd`, dialogs, codex scripts.
- **Web, ui-kit (Y5)**: `claude/w40k-y5d-ui-kit` @ fd5afaff — `web/packages/ui-kit`
  (panels mounted with `mountX(host, model, events)`, actions out through `UiEvents.onAction`).
  Unit tests `test/ui-kit.test.ts` (22) + `test/forms.test.ts` (12), happy-dom; e2e
  `scripts/e2e.ts` (Vite demo + Playwright chromium, **desktop 1440×900 and phone 390×844
  isMobile/hasTouch DPR 2**).
- **Web, board / host (Z2)**: `claude/w40k-z2-ork-stratagems` @ 1fb60be — `web/packages/board`
  (SVG board, live session, flows, setup, storage, net-session; demo host `demo/main.ts`,
  ui-kit host `demo/kit.ts`). Unit tests board/flows/hud-decisions/net-session/session/setup;
  e2e `scripts/e2e.ts` run twice: **desktop 1000×860 and phone 390×844 (iPhone UA, touch)**.
  Z2 already contains Y1's net and Y5's ui-kit.
- **Web, net / PWA (Y1)**: `claude/w40k-y1-missions-scoring` @ 1d51fa9d — `web/packages/net`
  (Room, WS host/client, decisions, timer, SQLite store). Browser e2e `e2e/board-net.ts`,
  `e2e/ai-game.ts`: **desktop only (1000×820)**; they need `@w40k/board` + `@w40k/ai`, so they
  only run on Z2-or-later trees.
- **Repo-wide facts**: no `web/apps/**` on any of the three trees (the workspace and
  `tools/run-e2e.mjs` expect it); no `playwright.config.*` / device presets — every e2e is a
  hand-written Playwright script; no game PWA (the service-worker tooling in `web/tools/vite`
  serves the builder / calc / terrain apps only).

Legend — **Web**: `kit:` ui-kit surface (src file), `board:` board/host surface (src file),
`net:` net package, `—` none. **e2e**: `D` desktop, `P` phone, `U` unit test only, `—` none.
**Owner** of the gap: **Y5** panels/dialogs, **Z2** board/host, **Y1** net/PWA/app shell,
**Z3b** Custodes / Space Wolves prompts (this session), **Z1/Z2-orks** Ork codex prompts,
**Z5** Space Marines codex prompts.

## 1. App shell, menus, setup

| Feature | Godot surface | Engine actions | Web | e2e | Gap → owner |
|---|---|---|---|---|---|
| Main menu: players Human/AI, army select (allowlist, cloud, builder link) | MainMenu.tscn:56-92, MainMenu.gd:580,1316-1448 | — (config) | board: setup.ts form (armies, dispositions, layout, seed) | D P (board e2e `board-54-*`) | no app shell / main menu; cloud armies, builder link, AI toggle → **Y1** |
| Terrain layout, mission, deployment map, Force Disposition | MainMenu.tscn:115-139 | — | board: setup.ts | D P | mission + deployment-map choice UI parity → **Z2** |
| Secondary mode Tactical/Fixed + Fixed mission picker | MainMenu.gd:810-860,1155-1199; FixedMissionSelectionDialog | SELECT_FIXED_MISSIONS | kit: dialogs.ts table row | U | picker UI + e2e → **Y5** |
| AI plan picker, AI speed, plan editor/browser/simulator | MainMenu.gd:643,770,1884-1958 | — | — | — | → **Y1** (app shell) |
| Settings (audio/visual/gameplay/controls/pad), colorblind, auto-allocate wounds, keybinding | SettingsMenu.gd:184-850 | — | — | — | settings panel DONE z3c c8c37800 (settings.ts: web-build SettingsMenu tabs, SettingsService defaults, key rebinding; tests re-read the .gd texts; e2e D/P) — controller tab deferred (gamepad); persistence → **Y1** |
| Version display / What's New | MainMenu.gd:358, VersionInfo.gd | — | — | — | → **Y1** |
| Tutorial (7 lessons, overlay, touch lessons) | scripts/tutorial/*, TutorialManager.gd | phase actions | — | — | → **Y5** (overlay) + **Y1** (shell) |
| Game over + VP timeline; Surrender | Main.gd:12533 GameOverDialog; Main.gd:2489-2527 | — / surrender via NetworkManager | kit: forms.ts gameOverRequest (`__UI_RETURN_TO_MENU__`) | U | dialog + VP timeline DONE z3c 7526cac4 (game-over.ts on cf_g01/g28 final states, e2e D/P); surrender → **Y1** |
| Save / load (local, slots, quick keys, autosave), cloud | Main.gd:5614,11296-12161; SaveLoadDialog.gd | — | kit: forms.ts mountSaveLoad; board: storage.ts (download, file, IndexedDB, hash check) | D P (board: download / IDB / file "same state hash"); U (kit) | slots / autosave / quick keys → **Z2**; cloud → **Y1** |
| Replays (menu list, playback) | MainMenu.gd:2116-2257, ReplayUI.gd | — | board: replay viewer (`?action=N`, ▶ step) | D P | replay list in app shell → **Y1** |

## 2. Formations, roll-offs, deployment, scout, redeployment

| Feature | Godot surface | Engine actions | Web | e2e | Gap → owner |
|---|---|---|---|---|---|
| Formations dialog: leaders, warlord, transports, reserves, confirm | FormationsDeclarationDialog.gd:280-464; Main.gd:10518,10720-10805 | DECLARE_LEADER_ATTACHMENT, DECLARE_TRANSPORT_EMBARKATION, DECLARE_RESERVES, DESIGNATE_WARLORD, CONFIRM_FORMATIONS | kit: forms.ts formationsRequest (phase offers); board: setup flow (DESIGNATE_WARLORD, CONFIRM_FORMATIONS) | D P (board setup flow); kit: — | kit formations dialog test + e2e D/P → **Y5** |
| **[SW]** Split unit (Old Greymanes / Let Loose the Wolves) | FormationsDeclarationDialog.gd:174,208 | SW11E_SPLIT_UNIT (rows in formationsAvailableActions, Z3b 12fa2cc2) | via phase offers only | — | DONE z3c 93d2c58a: UNIT SPLITS section first (codexFormationOptions) + e2e D/P |
| **[SM]** Formation grant (Thunderhawk Insertion / Cerebrex) | FormationsDeclarationDialog.gd:229,266 | SM11E_FORMATION_GRANT (Z3b dc98fce7) | via phase offers only | — | → **Z5** (+ Z3b site done) |
| Deploy-first roll-off + attacker/defender choice; first-turn roll-off | RollOffDialog; Main.gd:10563-10719,12970-12976 | ROLL_OFF_DEPLOYMENT, CHOOSE_DEPLOYMENT, ROLL_OFF_FIRST_TURN, CONFIRM_FIRST_TURN | kit: dialogs.ts; board: setup + dice panel | D P (board roll-off rows) | kit dialog e2e → **Y5** |
| Deploy: place by click/drag, rotate, undo, outside-zone refusal | DeploymentController.gd:257,1105,841 | DEPLOY_UNIT, COMPOSITE_DEPLOY | board: setup.ts + interact.ts `#deploy` | D P ("placement outside the zone: red", "units deployed by placement") | rotate (Q/E) + touch rotate, undo → **Z2** |
| Formation mode Single/Spread/Tight; model-type picker | Main.gd:5908; ModelTypePickerPanel.gd | — | — | — | → **Z2** |
| Character attach / transport embark during deployment | DeploymentController.gd:1053,1079 | ATTACH_CHARACTER_DEPLOYMENT, EMBARK_UNITS_DEPLOYMENT | kit: forms.ts characterAttachRequest / transportEmbarkRequest | U + gallery e2e | DeploymentTransportDialog not ported (forms.ts:10) → **Y5** |
| Reserves (Place in reserves), infiltrators | Main.gd:2535-2994; PlacementClamp.gd | PLACE_IN_RESERVES, DEPLOY_UNIT | board: `#deploy` reserves | D P | infiltrator exclusion visual → **Z2** |
| End deployment + summary | Main.gd:11186,13919 | END_DEPLOYMENT | kit: phase bar End (phase offers) | U | e2e → **Y5** |
| Scout moves (select, drag, confirm, skip, end) | Main.gd:17229-17402,12959 | BEGIN_SCOUT_MOVE, SET_SCOUT_MODEL_DEST, CONFIRM_SCOUT_MOVE, SKIP_SCOUT_MOVE, END_SCOUT_PHASE | board: only END_* (SCOUT get_available_actions not ported, actions.ts:4-5) | — | scout drag flow → **Z2** (engine offers: phase owner) |
| Scout units arriving from reserves | Main.gd ~3534 | SCOUT_RESERVES_DEPLOY | — | — | → **Z2** |
| Redeployment (Godot: End only for humans; AI per-unit) | Main.gd:12951 | END_REDEPLOYMENT_PHASE (+ AI-only BEGIN/SET/CONFIRM/SKIP_REDEPLOY) | board: decisions CONFIRM/SKIP_REDEPLOY | U | → **Z2** |

## 3. Command phase

| Feature | Godot surface | Engine actions | Web | e2e | Gap → owner |
|---|---|---|---|---|---|
| Command panel (CP, objectives, VP, End Command) | CommandController.gd:156-360,1566 | END_COMMAND | kit: phase bar (commandAvailableActions); board: actions | U (kit), D P (board available actions) | — |
| Battle-shock roll call + Insane Bravery + Command Re-roll | CommandController.gd:601-1078; Main.gd:13759 | BEGIN_BATTLE_SHOCK_STEP, BATTLE_SHOCK_TEST, USE_STRATAGEM, USE_/DECLINE_COMMAND_REROLL | kit: prompt.ts battle-shock | D P (kit e2e "command") | — |
| Secondary review, New Orders, replacement | CommandController.gd:516,1658,1725 | REPLACE_SECONDARY_MISSION, USE_NEW_ORDERS | kit: prompt.ts secondaries | D P (kit e2e "secondaries") | USE_NEW_ORDERS button e2e → **Y5** |
| Mission prompts: Condemn, Relic, Marked for Death, Tempting Target, Beacon, Guards (+ pick-on-board) | CommandController.gd:1826-2800 | RESOLVE_/DISMISS_CONDEMN, RESOLVE_/DISMISS_RELIC_SETUP, RESOLVE_MARKED_FOR_DEATH, RESOLVE_TEMPTING_TARGET, RESOLVE_BEACON_UNIT, RESOLVE_/DISMISS_GUARDS | kit: prompt.ts (Tempting Target, Marked for Death); net: decisions.ts routes them | U (Tempting Target from a real draw) | Condemn / Relic / Beacon / Guards dialogs + board pick + e2e D/P → **Y5** (dialogs), **Z2** (board pick) |
| **[SM/SW]** Combat Doctrines (select / skip) | CommandController.gd:741; SWArmyRules11e.gd:373-426 | SELECT_COMBAT_DOCTRINE, SKIP_COMBAT_DOCTRINE | only via phase offers buttons | — | DONE z3c 93d2c58a: SW11eDoctrinesBox prompt + e2e D/P |
| **[SW]** Howling Onslaught | SWDetachments11e.gd:277,299 | USE_HOWLING_ONSLAUGHT | only via phase offers buttons | — | DONE z3c 93d2c58a: prompt (no recorded state offers it) |
| **[Custodes]** Unleash the Lions | (no Godot UI emitter; S panel special case Main.gd ~16074) | USE_UNLEASH_THE_LIONS (Z4 port) | phase offers (commandAvailableActions) | — | prompt DONE z3c (UnleashTheLions choose); offered on 7 recorded states with Z4 (scratch); ui test + e2e land once Z4 is in epic-bell → **Z3b** |
| **[Orks]** Waaagh!, Da Boss, Plant Banner, Taktiks, Da Kaptin, Loot | CommandController.gd:748-842; CommandPhase.gd:790-794 | CALL_WAAAGH, PLANT_WAAAGH_BANNER, ISSUE_TAKTIK, USE_DA_KAPTIN, SELECT_LOOT_OBJECTIVE | kit: dialogs.ts SELECT_LOOT_OBJECTIVE row | U | → **Z1/Z2-orks** |

## 4. Movement

| Feature | Godot surface | Engine actions | Web | e2e | Gap → owner |
|---|---|---|---|---|---|
| Move modes: normal / advance / fall back / remain still / lock mode | MovementController.gd:612-684,1325-1680 | BEGIN_NORMAL_MOVE, BEGIN_ADVANCE, BEGIN_FALL_BACK, REMAIN_STATIONARY, LOCK_MOVEMENT_MODE | board: flows.ts / move.ts drag; REMAIN_STATIONARY / RESET_UNIT_MOVE buttons (Z2 92b1b900 / 99214254); Advance = 'Confirm Movement Mode' (BEGIN_ADVANCE then LOCK_MOVEMENT_MODE, deferred past a stratagem window) (Z2 c662eb50) | D P (legal/illegal ghost, advance, fall back); D P (REMAIN_STATIONARY / RESET_UNIT_MOVE, 99214254); LOCK_MOVEMENT_MODE D P (successful lock after USE_COMMAND_REROLL, "ADVANCE (locked)", undo takes both back, 99b6e159; refusal path c662eb50: the refusal while the advance Command Re-roll prompt is up; cf_g01 never reaches an advance without that prompt, so a successful lock is not exercised in the browser) | kit phase offers for MOVEMENT missing (PHASE_AVAILABLE_ACTIONS) → **Y5** |
| Drag models, pivot, undo model, reset unit, confirm move; Shift = one model; attached characters | MovementController.gd:788-805,2844,4224,1529-1591 | STAGE_MODEL_MOVE, APPLY_PIVOT_COST, UNDO_LAST_MODEL_MOVE, RESET_UNIT_MOVE, CONFIRM_UNIT_MOVE | board: interact.ts / move.ts | D P (drag, attached drag, undo) | — (pivot cost + RESET_UNIT_MOVE 99214254) |
| End Movement | MovementController.gd:1605; Main.gd:12998 | END_MOVEMENT | board: actions (END_*) | D P | — |
| Drag ruler: budget-coloured runs (green ≤ M, yellow ≤ M + advance, red beyond), T03 waypoints, what-if ruler for an idle unit | MovementController.gd:225-262 (compute_drag_segments, drag_budget_for_unit, _split_path_by_budget), :2920-2958 (_refresh_drag_ruler) | — (read-only) | board: move-preview.ts (Z2 85caae82); engine: `@w40k/engine/preview/movement` computeDragSegments / splitPathByBudget / dragBudgetForUnit (Y3, tested) | D P (85caae82) | — |
| Over-range drag clamp (the ghost stops where the model can still legally reach; terrain-aware) | MovementController.gd:5390-5420 (_clamp_move_to_budget); PhaseControllerBase.gd:197 (clamp_drag_to_budget) | — | board: move-preview.ts (Z2 85caae82); engine: preview/movement clampMoveToBudget / clampDragToBudget (Y3, tested) | D P (85caae82) | — |
| Ghost legality reason while dragging (over cap incl. waypoints, beyond board edge, wall the unit can't cross, overlapping a model) | MovementController.gd:4224 (_compute_move_rejection), :4339-4370 (_check_position_would_overlap, _is_position_outside_board) | (STAGE_MODEL_MOVE validate) | board: engine trial dispatch ghost (green/red + reason); engine: preview/movement moveRejection = Godot's strings (Y3, tested vs every recorded cf_g01 stage move) | D P (board ghost) | show moveRejection's text → **Z2** |
| Remaining-move label, per-model spent / left, move cap after pivot, range circle around the dragged model | MovementController.gd:3862 (_update_movement_remaining_label), :6685-6800 (range overlay), _get_effective_move_cap / _get_model_accumulated_distance | — | board: move-preview.ts (Z2 85caae82) + move readout unitMovePreview / pivotCostPreview (99214254); engine: preview/movement unitMovePreview / effectiveMoveCap / modelMoveSpent (Y3, tested) | D P (85caae82, 99214254) | — |
| Coherency preview while dragging (lines to every other model, green ≤ 2", verdict label, carried ring) | MovementController.gd:3881-4008 (_update_coherency_preview), :6907-6978 | — | board: move-preview.ts (Z2 85caae82); engine: preview/movement coherencyPreview (lines + 03.03 verdict, Y3, tested) | D P (85caae82) | — |
| Terrain penalty readout (13.06 terrain + T-103 vertical climb, same function as the drop) | MovementController.gd:4293 (_get_terrain_penalty_for_move) | — | board: move-preview.ts (Z2 85caae82); engine: preview/movement legCostInches (MovementPhase._get_movement_terrain_penalty, Y3) | D P (85caae82) | — |
| Engagement-range overlay (Fall Back), confirmed-path trails, board-edge warning | MovementController.gd:6804 (_show_er_overlay), :2221 (_show_confirmed_movement_paths), _update_board_edge_warning | — | board: board-edge warning ("[Near Edge!]" within 1.5", movePreview.nearEdge, T-094; Z2 4da86165); ER overlay (one ring per alive enemy model at base radius + 2", while dragging and from move start to confirm / reset; Z2 db8ea515), confirmed-path trails (model_moves then staged_moves, >5px, player colour, hold then fade; Z2 655d39f1); engine: engagement / moveRejection board-edge text | D P (ER rings during drag / after BEGIN_NORMAL_MOVE / gone after RESET, db8ea515; trails after a legal drag, 655d39f1); board-edge warning 4da86165 | — |
| Group drag / box select / Ctrl-click multi-select (formation offsets kept) | MovementController.gd:4490-5450 (_start_group_movement … _build_group_stage_action) | STAGE_MODEL_MOVE per model | board: Shift-drag box select (phone: Box select button), Ctrl/Cmd-click toggle, Ctrl+A / Select all, Escape / Clear; group drag keeps the formation, clamped to the tightest member (_clamp_group_drag_vector), Group Max Used / Min Left readout, partial drop with per-model ghosts (_end_group_drag) (Z2 fa288a66); board: whole-unit drag (flows.ts unitMoveActions), Shift = one model | D P (fa288a66: box / group drag / partial drop) | — |
| Take to the Skies, SHW Mobile, Turbo boost | MovementController.gd:693-730,1846 | SET_TAKE_TO_SKIES | board: Take to the Skies toggle + J hotkey for an unlocked 11e FLY unit (take_to_skies in the BEGIN_* payload before the move, SET_TAKE_TO_SKIES during it; Z2 f4307abd) | D P (Take to the Skies: R2 P2 Deffkoptas, cap 12" → 10" and back, f4307abd) | SHW Mobile, Turbo boost → **Z2** |
| Disembark + placement | MovementController.gd:3327-3514 | CONFIRM_DISEMBARK, SKIP_ASSAULT_DISEMBARK, DISEMBARK_UNIT | kit: forms.ts disembarkRequest / disembarkPlacementRequest; board: beginMove draft; engine: preview/movement disembarkPreview (Y3) | U (kit, g25), D P (board beginMove) | kit e2e → **Y5** |
| Reserves arrival / Deep Strike placement (9"→8" exclusion bubbles, Omni-scramblers 12", per-model ghost, wholly-within-6" edge for SR) | ReservesPanel; DeepStrikePlacementDialog Main.gd:3026,3323; DeploymentController.gd:2965 (_placement_exclusion_bubbles), :3280 (_validate_reinforcement_position) | PLACE_REINFORCEMENT, PLACE_RAPID_INGRESS_REINFORCEMENT | board: reserves tray + arrival placement via reinforcementPlacementPreview / reinforcementExclusionBubbles (Z2 92b1b900 / 99214254); engine: preview/movement reinforcementExclusionBubbles + reinforcementPlacementPreview (the phase's validator, Godot's per-model errors; Y3, tested) | D P (DS / SR tray + placement, 99214254; asserts the per-model refusal: cf_g01 R2 SR formations fail overlap / wall / edge before the 8" check, which the engine test covers); D P (Rapid Ingress: decision buttons + placement with exclusion discs, cf_g01 R4, c662eb50; PLACE_RAPID_INGRESS_REINFORCEMENT is not in get_available_actions in Godot either, the prompt reads _rapid_ingress_unit_id / _player) | — |
| Command Re-roll on advance | CommandRerollDialog MovementController.gd:5650 | USE_/DECLINE_COMMAND_REROLL | board: decision_required; kit: prompt.ts | U (board "advance roll asks for a Command Re-roll"), D P (board decision-reroll) | — |
| Fire Overwatch / Rapid Ingress windows (end of movement) | Main.gd:16355; MovementController.gd:5729,5813 | USE_/DECLINE_WINDOW_STRATAGEM, USE_/DECLINE_RAPID_INGRESS, PLACE_RAPID_INGRESS_REINFORCEMENT | kit: prompt.ts window; board: `#window` | D P (kit e2e "Fire Overwatch used through the window"; board "prompt is for P2") | Rapid Ingress placement on board → **Z2** |
| **[Custodes]** Ingress unit pick | Main.gd:3109 | CUS11E_SELECT_INGRESS_UNIT | — | — | DONE z3c 2657d5c9: not a choice — host routing custodesStepRoute(…,'ingress') (Main.gd:3097-3112), tested on g11 |
| **[Orks]** reactive move panel (Grab It / Goaded / Scarper), Krump and Run, Scatter | Ork11eReactiveMovePanel.gd:76; MovementController.gd:5937,5994 | ORK11E_REACTIVE_MOVE_*, USE_/DECLINE_KRUMP_AND_RUN, USE_/DECLINE_SCATTER | kit: dialogs.ts rows | U | → **Z1/Z2-orks** |

## 5. Shooting

| Feature | Godot surface | Engine actions | Web | e2e | Gap → owner |
|---|---|---|---|---|---|
| Shooter list, select shooter | ShootingController.gd:787,4125 | SELECT_SHOOTER | board: click-select | D P | — |
| Weapon/target assignment, Apply to All, Quick Assign, clear, confirm | ShootingController.gd:846,1012-1030,4411-6231 | ASSIGN_TARGET, CLEAR_ALL_ASSIGNMENTS, CLEAR_ASSIGNMENT, CONFIRM_TARGETS | board: flows.ts `#shoot-targets` (quick-assign) | D P (shoot-targets / shoot-208 / shoot-resolved) | weapon tree per weapon + clear → **Z2**; kit has no shooting panel → **Y5** |
| Split fire; Devastating/Lethal/Precision choices | SplitFirePicker; AbilityChoiceDialog :6350 | ASSIGN_TARGET | — | — | → **Y5** (dialog) |
| Resolution dock: staged hit→wound→save, re-roll, fast finish, weapon order, next weapon | ShootingResolutionDock.gd; WeaponOrderDialog :3374 | RESOLVE_WEAPON_SEQUENCE, CONTINUE_SEQUENCE, CONTINUE_TO_WOUNDS/SAVES, USE_SHOOTING_REROLL, FAST_FINISH_SHOOTING, CANCEL_WEAPON_ORDER, COMPLETE_SHOOTING_FOR_UNIT | kit: prompt.ts (CONTINUE_SEQUENCE, COMPLETE…), forms.ts weaponOrderRequest; board: flows.ts | U (kit WeaponOrderDialog), D P (board) | resolution dock with dice stages + re-roll → **Y5** |
| Wound allocation + saves | WoundAllocationOverlay :3198 | APPLY_SAVES / ALLOCATE_SAVES | board: flows.ts APPLY_SAVES → ALLOCATE_SAVES | D P | manual allocation overlay → **Z2** |
| Shoot All Remaining | ShootingController.gd:1041,4660 | SHOOT | — | — | → **Z2** |
| Grenade (target + result) | ShootingController.gd:971,7189-7257 | USE_GRENADE_STRATAGEM | kit: dialogs.ts (GrenadeResultDialog ack-only) | U | → **Y5** |
| Actions: Start / Perform / Burn Objective | ShootingController.gd:1052-1084,4894-5074 | START_ACTION, PERFORM_SECONDARY_ACTION, BURN_OBJECTIVE | — | — | → **Z2** (buttons) / **Y5** (ActionChoiceDialog) |
| Firing deck | FiringDeckDialog.gd; ShootingPhase.gd:6623 | FIRING_DECK_SELECT | kit: forms.ts firingDeckRequest | — (no test) | test + e2e → **Y5** |
| Hotkeys, end shooting + summary | ShootingController.gd:5301-5521; Main.gd:13974 | SKIP_UNIT, END_SHOOTING | kit: phase bar End (ShootingPhase offers test) | U | summary dialog → **Y5** |
| Defender reactive stratagem while being shot | ShootingController.gd:3682-3765 | USE_/DECLINE_REACTIVE_STRATAGEM | kit: dialogs.ts row; net: decisions | U | e2e D/P → **Y5** |
| **[SW]** ability cards in shooting windows (enemy_targets_unit_shooting / reactive) | StratagemDialog cards `sw11e_ab_*` | USE_WINDOW_STRATAGEM | kit: prompt.ts window (generic) | — for SW cards | → **Z3b** |
| **[Custodes]** ka'tah cards in unit_selected_to_shoot | StratagemDialog kind "katah" | USE_WINDOW_STRATAGEM | kit: prompt.ts window (generic) | — | DONE z3c 85d22b5d: SALVUS on g28 + e2e D/P |

## 6. Charge

| Feature | Godot surface | Engine actions | Web | e2e | Gap → owner |
|---|---|---|---|---|---|
| Declare, roll 2D6, skip | ChargeController.gd:1077-1092,3708-3789 | DECLARE_CHARGE, CHARGE_ROLL, SKIP_CHARGE | board: flows.ts charge targets + declare | D P (charge illegal / moved) | SKIP_CHARGE button e2e → **Z2** |
| Charge-move drag, confirm, undo last, snap to contact | ChargeController.gd:2505-2541,3552-4351 | APPLY_CHARGE_MOVE, COMPLETE_UNIT_CHARGE | board: flows.ts charge drag | D P | snap-to-contact → **Z2** |
| End charge + "not confirmed" prompt | ChargeController.gd:3805; Main.gd:6686 | END_CHARGE | kit: phase bar (chargeAvailableActions) | U | prompt → **Y5** |
| Ability re-roll / Command Re-roll | ChargeController.gd:4695-4737 | USE_/DECLINE_ABILITY_REROLL, USE_/DECLINE_COMMAND_REROLL | kit: prompt.ts; board: decisions | D P (kit "decline re-roll dispatched"; board decision-reroll) | — |
| Heroic Intervention (+ move) | ChargeController.gd:4928-5041 | USE_/DECLINE_HEROIC_INTERVENTION, APPLY_HEROIC_INTERVENTION_MOVE | kit: prompt.ts charge_hi | D P (kit "heroic intervention used") | HI move drag on board → **Z2** |
| Tank Shock (+ result) | ChargeController.gd:5075-5133 | USE_/DECLINE_TANK_SHOCK | kit: dialogs.ts (result ack-only); board: decisions | U | → **Y5** |
| **[SW]** Countercharge / Grimnar's Mark discounted HI | (CP shown in StratagemDialog) | USE_HEROIC_INTERVENTION (previewCpCost) | kit: stratagems.ts previewCpCost | — | DONE z3c e405e3f7: HeroicInterventionDialog 11e (per-unit Leap to Defend / Into the Fray, codex CP) on g28 + e2e D/P |

## 7. Fight

| Feature | Godot surface | Engine actions | Web | e2e | Gap → owner |
|---|---|---|---|---|---|
| Fighter selection, pass | FightController.gd:673,778,1197-2517 | SELECT_FIGHTER, END_FIGHT, CANCEL_FIGHTER_SELECTION | board: flows.ts | D P | — |
| Attack assignment (weapon, targets, auto-fight, confirm) | FightController.gd:2401-2561 | SELECT_MELEE_WEAPON, ASSIGN_ATTACKS, CONFIRM_ATTACKS, CONFIRM_AND_RESOLVE_ATTACKS, ROLL_DICE, BATCH_FIGHT_ACTIONS, SKIP_UNIT | kit: forms.ts attackAssignmentRequest; board: `#weapons` | U (kit every recorded ASSIGN_ATTACKS), D P (board fight-dice/resolved) | kit dialog e2e → **Y5** |
| Pile-in / consolidate (dialogs + drag; objective consolidation) | FightController.gd:2276-3011 | PILE_IN, END_PILE_IN, CONSOLIDATE, END_CONSOLIDATION, SKIP_* | kit: forms.ts pileIn/consolidateRequest → board BoardMove | U, D P (board pile-in, consolidate drag, kit "pile-in prompt → draft → Confirm") | — |
| Melee saves; End Fight confirmation | FightController.gd:4550; Main.gd:13690 | APPLY_MELEE_SAVES, END_FIGHT | board: flows.ts; kit: confirmRequest | D P (board) | — |
| Counter-Offensive, Epic Challenge | FightController.gd:2157-2262 | USE_/DECLINE_COUNTER_OFFENSIVE, USE_/DECLINE_EPIC_CHALLENGE | kit: prompt.ts (epic), dialogs.ts; board/net decisions | U | e2e D/P → **Y5** |
| **[Custodes]** Sweeping Advance | FightController.gd:4599-4661 | SWEEPING_ADVANCE, DECLINE_SWEEPING_ADVANCE | kit: dialogs.ts row | U | OPEN: no recorded SWEEPING_ADVANCE in any bundle → **Z3b** (needs a state) |
| **[Custodes]** pile-in / consolidation unit routing | FightController.gd:2798,2974,2984 | CUS11E_SELECT_PILE_IN_UNIT, CUS11E_SELECT_CONSOLIDATION_UNIT | — | — | DONE z3c 2657d5c9: custodesStepRoute (FightController.gd:2984-2992; Custodes or SM); no recorded detachment has the stratagem (stub-hook positive case) |
| **[Custodes]** ka'tah at fight start / unit selected to fight | StratagemDialog kind "katah" | USE_WINDOW_STRATAGEM | kit: prompt.ts window (generic) | — | unit_selected_to_fight DONE z3c 85d22b5d (RENDAX, engine-replayed g28 + e2e D/P); fight_phase_start same core path, no dedicated test |
| **[SW]** Hammer Blow (unit_has_fought window), Howlmaw (fight_phase_start) | StratagemDialog `sw11e_ab_*` / `sw11e_rule_*` cards | USE_WINDOW_STRATAGEM (secondary unit pick) | kit: prompt.ts window (generic; secondary pick?) | — | secondary-target pick in window prompt + e2e → **Z3b** (prompt) / **Y5** (generic secondary pick) |

## 8. Scoring, missions, end of turn

| Feature | Godot surface | Engine actions | Web | e2e | Gap → owner |
|---|---|---|---|---|---|
| Score / hold secondary, end turn, end-of-turn discard | ScoringController.gd:604-791; Main.gd:13832-13899 | DISCARD_SECONDARY, HOLD_SECONDARY, END_TURN, END_SCORING | kit: dialogs.ts DISCARD/HOLD rows; board: scoringAvailableActions | U | dialog e2e D/P → **Y5** |
| Primary card actions | CardActionDialog ScoringController.gd:1007-1175 | RESOLVE_CARD_ACTION, SKIP_CARD_ACTION | board: decisions | U | dialog → **Y5** |
| Coherency model removal | CoherencyRemovalDialog :873-939 | REMOVE_MODEL_FOR_COHERENCY | board: decisions; net: decisions | U | board pick of the model → **Z2** |
| End-of-turn redeploy, Acrobatic Escape (Callidus) | ScoringController.gd:1252-1429 | END_TURN_REDEPLOY/DECLINE_*, ACROBATIC_ESCAPE_VANISH/DECLINE_* | kit: dialogs.ts rows; board/net decisions | U | e2e → **Y5** |
| Secondary / primary mission panels | Main.gd:3890,3927 | — | kit: secondaries.ts | U | — (e2e phone tab "missions" exists) |

## 9. Stratagems & reactive windows (generic)

| Feature | Godot surface | Engine actions | Web | e2e | Gap → owner |
|---|---|---|---|---|---|
| Stratagem window: cards, use/decline, "don't offer again", second pick | StratagemDialog.gd:84-550; Main.gd:16343-16486 | USE_/DECLINE_WINDOW_STRATAGEM | kit: prompt.ts window; board: `#window`; net: decisions routing | D P (kit Fire Overwatch, board P2 prompt) | "don't offer again", multi-pick, target secondary pick → **Y5** |
| Datasheet abilities as window cards (`*_ab_*`) | StratagemDialog `is_ability` | USE_WINDOW_STRATAGEM | kit: prompt.ts (generic) | — | ability-card styling + e2e → **Y5** (generic), codex prompts below |
| Examine Board toggle on a reactive prompt | ReactiveDecisionUI.gd | — | — | — | → **Y5** |
| Stratagem panel (S) | StratagemPanel; Main.gd:15968-16282 (calls use_stratagem directly — not an action in Godot) | USE_STRATAGEM (web) | kit: stratagems.ts (viewer list, CP, USE_STRATAGEM) | U, P (kit phone Stratagems tab) | desktop e2e of a use → **Y5** |

### Mathhammer adapter gaps (owner **calc** unless noted; `MATHHAMMER_GAPS` in ui-kit/src/mathhammer.ts)

| Godot capability | Status in the adapter | Owner |
|---|---|---|
| "Waaagh! Active" rule (auto-detected for ORKS) | no calc modifier set for Waaagh! | **calc** |
| "Compare Weapons" | one combined run per selection | **calc** (side-by-side runs) |
| "Compare Targets" / "Select Multiple Defenders" | one defender per scenario | **calc** |
| "Custom Defender Stats" overrides | the adapter reads the live defender | **calc** (override groups) |
| Several attacking units in one run | one unit (+ attached characters); the calc itself accepts several | **calc** / host |
| Codex attack modifiers applied through codex hooks (ka'tah stances, detachment / datasheet rules) | DONE: engine `attackSummaryFor` (src/attack/summary.ts, z3b 9a79b1ce: the staged pipeline on a copy; oracle = 437 attack goldens + 975 recorded SHOOTs) feeds each calc weapon (z3c bd57fe4e); generic effect reading kept as fallback. Not carried: codex +A rules (the calc rolls A) | — |

## 10. Codex prompts (Custodes / Space Wolves — this session's)

| Feature | Godot surface | Engine actions | Web | e2e | Gap → owner |
|---|---|---|---|---|---|
| Martial Ka'tah stance cards (command_phase_main, unit_selected_to_move/shoot/fight, fight_phase_start; re-offer) | StratagemDialog kind "katah" (StratagemDialog.gd:229,550); CustodesKatah.gd:331 | USE_WINDOW_STRATAGEM | kit: generic window prompt | — | **Z3b** |
| Custodes rule / enhancement cards (Huntress' Eye, Blinding Light, Lions …) | StratagemDialog `cus11e_rule_*` | USE_WINDOW_STRATAGEM (+ secondary) | kit: generic | — | **Z3b** |
| Custodes ability cards (`cus11e_ab_*`) | StratagemDialog | USE_WINDOW_STRATAGEM | kit: generic | — | **Z3b** |
| Sweeping Advance; ingress / pile-in / consolidation unit pick | FightController.gd:4599; Main.gd:3109 | SWEEPING_ADVANCE, CUS11E_SELECT_* | kit: dialogs.ts row (sweeping) | U | **Z3b** |
| Combat Doctrines (SW + SM), Howling Onslaught | CommandController.gd:741; SWDetachments11e.gd:277 | SELECT_/SKIP_COMBAT_DOCTRINE, USE_HOWLING_ONSLAUGHT | phase offers only | — | **Z3b** |
| SW split unit (formations) | FormationsDeclarationDialog.gd:174 | SW11E_SPLIT_UNIT | phase offers only | — | **Z3b** |
| SW ability cards (`sw11e_ab_*`: High King, Slayer's Oath, Headhunters, Healing Balms, psychic, Haywire Mine, Hammer Blow, Murderous Hurricane …) + Howlmaw (`sw11e_rule_*`) | StratagemDialog | USE_WINDOW_STRATAGEM (+ secondary unit pick) | kit: generic | — | **Z3b** |
| Curse of the Wulfen OC on objective label | ObjectiveVisual.gd | — | board: objectives (OC not shown?) | — | **Z2** |

## 11. Board & measurement, HUD, input modes, network

| Feature | Godot surface | Web | e2e | Gap → owner |
|---|---|---|---|---|
| Tape measure (T/Y), ruler (R, private), LoS (X, L, Shift+L vision map) | Main.gd:5078; RulerTool.gd; LoSDebugVisual.gd; KeybindingManager.gd:53-81 | — | — | **Z2** |
| Threat overlay, range rings, engagement range, deploy zones, aura rings, labels | ThreatOverlay.gd, RangeCircle.gd | board: zones, objectives, labels (view.ts) | D P (render) | rings/threat/aura → **Z2** |
| Camera pan / zoom / rotate / fit | KeybindingManager.gd:34-48 | — (SVG) | — | pinch-zoom + pan on phone → **Z2** |
| Unit context menu (color, label, stats, embarked) | Main.gd:16631-16748 | — | — | **Z2** |
| Phase strip, End Phase + confirm, CP/VP, round, banners | Main.gd:4130,12867,6590 | kit: phase-bar.ts; board: hud.ts (interim) | U (kit), D P (board) | end-phase confirm → **Y5** |
| Unit card / datasheet / army strip / roster | KeybindingManager.gd:107-130 | kit: unit-card.ts, phase-bar.ts army strip | D P (kit "datasheet opens", phone tabs) | — |
| Game log (notes, filters, dice tab, step replay) | GameLogPanel.gd | kit: log.ts (log + dice) | U, P (dice tab) | notes / filters / step replay → **Y5** |
| Hotkey help overlay; Mathhammer | Main.gd:13,6189 | — | — | hotkeys DONE z3c 0f6fece9 (hotkeys.ts: 74 KeybindingManager bindings, matches_action, HotkeyHelpOverlay card; e2e D/P); Mathhammer DONE z3c e31a4838 as a Combat Calc adapter, engine attack summary per weapon z3c bd57fe4e (mathhammer.ts; gaps below) |
| AI suggestion (K), AI speed, step-continue, turn summary | Main.gd:1932-2689 | — | — | **Y5** (panel) + AI owner |
| Input: gamepad (70 scenarios), touch (4 + 2 tutorial) | Pad*.gd, VirtualCursor.gd, TouchInputAdapter.gd | phone = hasTouch contexts in kit/board e2e | P (taps only; no drag-gesture / long-press tests) | touch drag / long-press rotate e2e → **Z2**; gamepad: **deferred (gamepad)** — out of Phase 5 (user decision, 2026-12-22); the 70 `pad_*` Godot scenarios are deferred rows |
| LAN / online lobby (codes), resume, disconnect dialog, turn timer HUD, hotseat handoff | MultiplayerLobby.gd, WebLobby.gd, Main.gd:12592-12649,2386; HandoffManager.gd | net: protocol (timer, presence) ; board: net-session.ts; e2e pages are harnesses | D only (board-net, ai-game) | lobby UI, disconnect dialog (kit row `use: []`), timer HUD, phone net e2e, PWA manifest / install / offline → **Y1** |

## Gaps by owner (summary sent to the coordinator)

- **Y5 (panels / dialogs, ui-kit)**:
  - MOVEMENT/SHOOTING/FIGHT phase offers in PHASE_AVAILABLE_ACTIONS (shooting panel, resolution dock with staged dice + re-roll).
  - Formations dialog test + e2e.
  - DeploymentTransportDialog (forms.ts:10).
  - Fixed-mission picker.
  - Mission prompts: Condemn / Relic / Beacon / Guards.
  - Split-fire / Devastating / Precision choice; grenade; firing-deck test; ActionChoiceDialog.
  - Defender reactive stratagem e2e; Counter-Offensive / Epic Challenge e2e; Tank Shock; End Charge "not confirmed"; Sweeping/redeploy/Acrobatic dialog e2e.
  - Score/hold/discard e2e; card-action dialog.
  - Window prompt features: "don't offer again", multi-pick, secondary unit pick inside a card.
  - Examine Board; end-phase confirm; game-over e2e; settings panel; hotkey help; Mathhammer; log notes/filters/step replay; AI suggestion panel.
- **Z2 (board / host)**:
  - Scout drag flow + scout reserves.
  - Deployment rotate (Q/E + touch rotate), undo, formation modes, model-type picker, infiltrator zone.
  - SHW Mobile / Turbo boost UI (Take to the Skies f4307abd; box-select group drag fa288a66; board-edge warning 4da86165; successful LOCK_MOVEMENT_MODE e2e 99b6e159; ER overlay db8ea515, path trails 655d39f1; REMAIN_STATIONARY / RESET_UNIT_MOVE / pivot cost done 99214254; LOCK_MOVEMENT_MODE + RI placement c662eb50).
  - Reserves tray + Deep Strike / Rapid Ingress placement; HI move drag; snap-to-contact; SKIP_CHARGE.
  - Shooting weapon tree + clear; manual wound allocation; Shoot All; Actions buttons.
  - Coherency-removal pick; board pick for mission prompts.
  - Measuring tools / LoS / threat, rings, aura; camera pinch / pan / rotate / fit; context menu; Curse of the Wulfen OC label.
  - Touch drag / long-press e2e; save slots / autosave / quick keys; mission + deployment-map choice parity.
- **Y1 (net / PWA / app shell)**:
  - No `web/apps/**` game app: main menu, settings persistence, version / What's New, tutorial shell, replays list, AI plan tools, cloud armies / builder link.
  - Lobby (codes, resume), disconnect dialog, turn-timer HUD, surrender, hotseat handoff.
  - Phone viewport for net e2e (board-net / ai-game run desktop only).
  - Game PWA manifest / install / offline (service-worker tooling targets builder / calc / terrain only).
- **Z3b (Custodes / Space Wolves prompts — this session)**: rows in section 10 plus SW/Custodes rows in 2, 3, 5-7 (ka'tah cards, Custodes rule / ability cards, Sweeping Advance, CUS11E_SELECT_*, doctrines, Howling Onslaught, Unleash the Lions e2e, SW split unit, SW ability cards with secondary unit pick, Howlmaw, Countercharge / Grimnar's Mark CP in the HI prompt).
- **Z1/Z2-orks**: Waaagh! / Da Boss / Plant Banner / Taktiks / Da Kaptin / Loot command buttons; reactive move panel; Krump and Run / Scatter / Throat Slittas dialogs.
- **Z5**: SM formation grant dialog row; SM ability / detachment cards.
- **Decided (coordinator, 2026-12-22)**: gamepad input is OUT of Phase 5 — the 70 `pad_*` scenarios are "deferred (gamepad)". Codex prompts live in ui-kit as per-faction files `web/packages/ui-kit/src/codex/<faction>.ts` (+ tests / e2e), exported via one codex index; Y5 owns the core, each codex owner its file. The game app will be `web/apps/game` (Phase 0 app move lands on epic-bell after wave 7).

## Godot-side notes relevant to the port
- Not engine actions in Godot (won't appear in logs / replicate): stratagem panel S → `StratagemManager.use_stratagem` directly (Main.gd:15968+); combat-squad split → `GameState.split_unit_at_deployment` (DeploymentController.gd:563).
- Engine actions with no Godot human UI emitter: ISSUE_TAKTIK, USE_DA_KAPTIN, SELECT_LOOT_OBJECTIVE, USE_PSYCHIC_VEIL, USE_UNLEASH_THE_LIONS (CommandPhase.gd:790-804), END_FORMATIONS / UNDECLARE_*, per-unit redeployment actions; `HereBeLootDialog.gd` unreferenced.
- 0 Godot scenarios for: multiplayer / lobbies / disconnect, game over / surrender, replays, Mathhammer, fixed-mission picker, Plant Waaagh Banner, Krump and Run / Scatter / Acrobatic Escape dialogs, Burn Objective, end-turn redeploy, character attach / transport embark dialogs by name.
