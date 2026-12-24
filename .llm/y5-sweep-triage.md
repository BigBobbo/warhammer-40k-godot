# Y5's rows of Z2's Godot gap sweep (.llm/z2-godot-board-gap-sweep.md, z2 3c2d9d7c5)

Coordinator 2026-12-24: take Y5's 35 rows after Auto Pile In; verify each against Godot first; Orks / Custodes
player-blocking first; port with tests (D+P e2e for UI); note here which rows are taken / dropped, with the reason.

Status legend: DONE (sha) · TAKE (order) · ROUTE (another owner, why) · DROP (why).

| # | Feature | Verdict | Notes |
|---|---|---|---|
| 7 | Combat Disembark (18.04) | DONE ui-kit 77a81828d; app needs a board hook | Verified: DisembarkDialog.gd:126-185 (tick shown only for a transport that has not moved / advanced / fallen back and a foe within 3" + ER + largest base), MovementController.gd:3337-3354/3399 (`can_setup_tactical=false`), DisembarkController 6" ring. ui-kit: second answer "Use Combat Disembark (18.04)", 6" board move, CONFIRM_DISEMBARK carries the flag; engine applies combat (battle-shocked, no charge). Correction to the row: the game app never shows the DisembarkDialog (the board's action list sends DISEMBARK_UNIT directly), so Godot's confirm step is skipped; asked Z2 for a `beforeRun`-style host hook, then Y1 wires it. |
| 108 | Allocation group order (05.03) | ROUTE Z2 | The step lives in the board's manual-saves flow (board/src/flows.ts:543 startAllocation(..., {}) and interact.ts #manualSavesHtml); ui-kit has no allocation flow for it. Engine already validates an order (damage/allocation.ts validateOrder). |
| 6 | Auto-decline Overwatch toggle | DONE ui-kit (this commit); default left to the host | Verified: Main.tscn AutoDeclineOverwatch "Skip Overwatch" (button_pressed = true: ON by default), Main.gd:16354-16366 (11e: fire_overwatch_11e dropped from the window offers; a window left empty is DECLINE_WINDOW_STRATAGEM at once), :13225-13232 (shown in the Movement phase only at 11e). ui-kit: skipOverwatch() + the HUD toggle (opts.skipOverwatch / onSkipOverwatch); unit test on cf_g01's window + ui-kit e2e D+P. The package default is OFF so other owners' e2e that answer the overwatch prompt keep working; the game app (Y1) decides whether to start ON as Godot does. |
| 50 | TankShockResultDialog | DONE ui-kit (this commit); app passes the dispatch's events | Verified: ChargeController.gd:5115-5150 (skipped for an AI charger), TankShockResultDialog.gd (title, "X rammed into Y!", "Roll ND6 (Toughness T, 5+ = mortal wound):", dice green 5+ / grey, "N mortal wounds dealt!" / "No mortal wounds dealt.", "N models destroyed", OK). ui-kit: tankShockResultRequest + requestFromResult(…, events) on USE_TANK_SHOCK's tank_shock_result signal; prompt dice now coloured pass / fail (uk-hit / uk-miss) like the dice log. g39 unit test (red without) + ui-kit e2e D+P (demo scenario tank_shock). Game app: pass `s.lastEvents` as requestFromResult's 5th argument (Y1). |
| 92 | Battle-shock roll call ("one at a time", "Roll the rest for me") | PART DONE ui-kit (this commit) | Verified: BattleShockConfirmationDialog.gd:84-130 ("▶  Roll them now" / Back / "Auto-resolve & end"). Done: the gate's "▶  Roll them now" closes the question with nothing sent and the state's Battle-shock prompt follows; kept second and non-primary (new PromptOption tone 'neutral') so hosts and e2e drivers that take the first / primary answer still end the phase (Godot shows it as the primary; deviation in emphasis only). Not done: Godot's end_phase_after chaining (END_COMMAND once the last test is rolled: here the player presses End again) and the in-card "Roll the rest for me" (needs per-test reroll-pause handling); camera pan + amber rings are board (Z2 parity #102). Tests: endphase.test.ts + ui-kit e2e D+P. |
| 94, 110 | Mission card live progress | DONE ui-kit (this commit) | Verified: SecondaryMissionPanel.gd:255-380 (progress from evaluate_mission_progress: green border + "+NVP" badge when best_vp_available > 0, one "+"/"-" row per condition "<vp>VP  <text>"), SecondaryMissionManager._humanize_condition (:2744-2838, ported as mission-progress.ts humanizeCondition with the condition params). ui-kit: the Missions tab cards carry it for both players. Tests: every cf_g01 recorded state's progress matches the engine evaluator; a VP-now card renders badge + border + rows (red without the rows); ui-kit e2e D+P. ScoringController's own card (row 94) is the same data in Godot's scoring panel; the web has one Missions tab. |
| 95 | Objective control section + card-action markers | DONE ui-kit (this commit) | Verified: ScoringController.gd:258-345 ("<ID> [P1/P2/NML]: <faction / Contested / Uncontrolled>" per objective, "P1: n  P2: n  Contested: n"), :169-185 ("P<n> markers — a \| b" from get_card_action_summary_11e). ui-kit: "Objective control" section at the top of the Missions tab (engine missionState / isObjectiveContested / getCardActionSummary11e). Tests: every cf_g01 state with held objectives matches the engine's control state; rendered order; ui-kit e2e D+P. |
| 28 | UnitSwitchConfirmDialog (staged shooting assignments) | TAKE 7 (verify where staging lives) | |
| 11 | Shooter status readout | TAKE 8 | |
| 36, 39 | Charge step guidance / FAILED CHARGES section | TAKE 9 | charge owner (Y5). |
| 91 | Deployment progress | TAKE 10 | |
| 104 | Hotkey help (Shift+/ ?) | DONE | mountHotkeyHelp + the app mount in Y5's Y1 series (patch v2), lands with Y1. |
| 76 | U / S / M panel keys | TAKE 11 | |
| 82 | Unit list filter | TAKE 12 | |
| 79 | VP timeline panel (V) | TAKE 13 | |
| 85 | AI turn summary card | TAKE 14 | |
| 88, 90 | Phase banner, CP float | TAKE 15 (cosmetic) | |
| 105 | Deployment controls card | TAKE 16 (cosmetic) | |
| 33, 40, 101, 102, 103 | Dice animation / dice rows / pip faces | TAKE 17 (cosmetic, one pass) | |
| 100 | Collapsible combat log cards | TAKE 18 | |
| 109 | Ability active/inactive tags | TAKE 19 | |
| 69, 106 | Army panel colours / labels | TAKE 20 | token re-tint needs the board (Z2). |
| 81, 107 | Reserves badge / panel | TAKE 21 | off-board rails are board (Z2). |
| 80 | Weapon range comparison panel | TAKE 22 | |
| 84, 99 | Log-step history view | TAKE 23 | needs a read-only board state view (Z2). |
