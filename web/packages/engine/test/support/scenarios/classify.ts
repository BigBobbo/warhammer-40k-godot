// Static classification of a Godot scenario's steps for the engine (Y3b,
// Phase 7 scenario migration). Each step is one of:
//   engine   — runs against the engine (dispatch_action, expect_state,
//              expect_cp, expect_action_result, expect_phase,
//              expect_phase_property, and execute_script / wait_for_script
//              snippets the GDScript subset can run: only GameState,
//              PhaseManager, GameConstants, RulesEngine, SettingsService,
//              StratagemManager and builtins)
//   neutral  — no game-state effect (wait_*, screenshot): dropped
//   ui_read  — reads the UI only (expect_node_*, expect_token_visible,
//              hover_*, a UI execute_script WITH an expectation whose calls
//              are getters): dropped, listed in the report
//   mapped   — a UI click with a known engine equivalent (see MAPPED_CLICKS)
//   cut      — a UI step that can change the game state (clicks, drags,
//              keys, pad input, UI execute_script without an expectation or
//              calling a mutator): the scenario is converted up to here
// A scenario's converted steps are its prefix up to the first `cut`.

import { assignsNonLocal, BUILTIN_NAMES, freeNames, parseScript, UnsupportedScript } from './gdscript.ts';
import type { Expr, ParsedScript, Stmt } from './gdscript.ts';
import { hasExpectation } from './harness.ts';
import { onlyRedrawTreeUses, portableHelperScript } from './helpers.ts';
import type { Scenario, ScenarioStep } from './harness.ts';

export const ENGINE_GLOBALS: ReadonlySet<string> = new Set(['NetworkIntegration', 'GameState', 'PhaseManager', 'GameConstants', 'RulesEngine', 'SettingsService', 'StratagemManager']);

/**
 * Manager autoloads the harness binds only partly (Y2 batch 3): a script reaching one counts as an
 * engine script only when every method it calls on it is bound (harness.ts globals); otherwise the
 * UI rules below apply, as before.
 */
export const PARTLY_BOUND: { readonly [name: string]: ReadonlySet<string> } = {
  FactionAbilityManager: new Set(['detect_player_detachment', 'get_player_detachment', 'get_player_detachments', 'is_waaagh_available', 'is_waaagh_active', 'is_boss_watchin_waaagh_available', 'waaagh_melee_bonus_applies']),
  CharacterAttachmentManager: new Set(['attach_character', 'detach_character', 'can_attach', 'attachment_role']),
  MissionManager: new Set(['initialize_mission', 'check_all_objectives', 'objective_control_state', '_check_objective_control', 'refresh_objective_control_display', 'model_oc', 'on_turn_start_11e', 'initialize_dispositions_11e', '_setup_objectives_for_deployment', 'score_primary_eot_11e', '_unit_oc_in_range', 'has_method']),
  // (Z5) EffectPrimitivesData (EffectPrimitives.gd's class_name): the effect queries (src/effects/query.ts).
  EffectPrimitivesData: new Set(['get_effect_minus_damage', 'get_effect_worsen_ap']),
  // (Z5) InputDeviceManager: the keyboard-and-mouse mode the harness plays (harness.ts inputDeviceManagerHost).
  InputDeviceManager: new Set(['input_mode', 'InputMode', 'is_pad_active']),
  // (AI3) a scenario's own secondary set-up: _player_state[p].merge(...), _create_active_mission, SecondaryMissionData.get_mission_by_id.
  SecondaryMissionManager: new Set(['initialize_for_game', 'setup_tactical_deck', '_player_state', '_create_active_mission', 'SecondaryMissionData', 'draw_missions_to_hand', 'voluntary_discard']),
  AIDecisionMaker: new Set(['_compute_charge_move']),
  Measurement: new Set(['inches_to_px', 'px_to_inches', 'base_radius_px', 'base_extent_px', 'model_to_model_distance_px', 'model_to_model_distance_inches', 'models_overlap']),
  // The debug-log reads (Z1): the run's own engine logger lines, written as DebugLogger writes them (harness.ts debugLog).
  DebugLogger: new Set(['_flush_buffer', 'get_real_log_file_path', 'get_log_file_path']),
  FileAccess: new Set(['open', 'READ', 'get_file_as_string']),
  // A test save read as Godot reads it (Z4: cus11e_det_grav_assault_force copies a unit from another fixture):
  // FileAccess.get_file_as_string(res://tests/saves/*.w40ksave) -> StateSerializer._decompress_json -> JSON.parse_string.
  StateSerializer: new Set(['_decompress_json']),
  JSON: new Set(['parse_string']),
  // AIPlayer seats (Z1): configure re-seats the game and starts the AI driver (a needs_ai run, see convertScenario).
  AIPlayer: new Set(['configure', 'enabled', 'is_ai_player', '_request_evaluation', 'set_ai_speed_preset', 'ai_players']),
  // Engine metadata (Z1): the scripts' scratch storage across steps; TransportManager.embark_unit (setup).
  Engine: new Set(['set_meta', 'get_meta', 'has_meta']),
  TransportManager: new Set(['embark_unit', 'is_position_within_disembark_range']),
  // (Z1) TerrainManager: a scenario's own terrain piece (terrain_features.append + terrain_loaded.emit) and the 13.06
  // traversal check (harness.ts terrainManagerHost).
  // (AI3) load_terrain_layout(name): a scenario's layout swap (harness.ts terrainManagerHost).
  TerrainManager: new Set(['terrain_features', 'terrain_loaded', 'can_move_through_11e', 'load_terrain_layout', 'unit_has_cover_11e']),
  // (AI3) HandoffManager: no handoff screen in a scenario run (harness.ts handoffManagerHost).
  HandoffManager: new Set(['_visible', '_on_ready_pressed', 'handoff_enabled']),
  // (Z5) ModifierStack (class_name, static): attack_ignores_cover (harness.ts modifierStackHost).
  ModifierStack: new Set(['attack_ignores_cover']),
};
const partlyBoundOk = (name: string, src: string): boolean => {
  if (!Object.prototype.hasOwnProperty.call(PARTLY_BOUND, name)) return false;
  // (Z5) `var tm = TerrainManager` then tm.<member>: the alias's uses stand for the global's (sm11e_det_shadow_masters).
  const alias = new RegExp(`^var (\\w+) = ${name}$`, 'm').exec(src)?.[1];
  const body = alias === undefined ? src : src.replace(new RegExp(`^var ${alias} = ${name}$`, 'm'), '').replace(new RegExp(`\\b${alias}\\b`, 'g'), name);
  return [...body.matchAll(new RegExp(`\\b${name}\\b(\\.(\\w+))?`, 'g'))].every((m) => m[2] !== undefined && PARTLY_BOUND[name].has(m[2]));
};
const NEUTRAL = new Set(['wait_seconds', 'wait_frames', 'wait_for_tweens', 'screenshot']);
const ENGINE_ACTS = new Set(['dispatch_action', 'expect_state', 'expect_cp', 'expect_action_result', 'expect_phase', 'expect_phase_property']);
const UI_READ_ACTS = new Set(['expect_node_visible', 'expect_node_property', 'expect_token_visible', 'hover_unit', 'hover_board_at', 'hover_node', 'pixel_diff']);
export const ASSERT_ACTS = new Set(['expect_state', 'expect_cp', 'expect_action_result', 'expect_phase', 'expect_phase_property']);

/**
 * click_if_visible targets with a known engine meaning (the dialog's button
 * handler, read in the Godot source):
 *   StratagemDialog Decline -> Main._on_window_stratagem_declined:
 *     DECLINE_WINDOW_STRATAGEM {player: decider, window_id} when a window waits
 *   SecondaryMissionReviewDialog Done -> CommandController._on_mission_review_completed:
 *     only clears the phase's newly-drawn list (UI bookkeeping): no-op
 *   FireOverwatchDialog Decline: the 10e per-move offer; never shown at 11e: no-op
 *   KatahStanceDialog <Stance>Button: the dialog was removed from Godot (tests/test_custodes_army_rules_11e.gd:987
 *     asserts res://dialogs/KatahStanceDialog.gd is gone; the ka'tah stances are the StratagemDialog window's offers),
 *     so click_if_visible never finds it: no-op (Z4)
 *   AllocationGroupOverlay ResultPanel Done -> _on_done_pressed -> allocation_complete -> APPLY_SAVES / APPLY_MELEE_SAVES:
 *     the engine's ALLOCATE_SAVES for the pending batch (harness.ts savesDone; auto mode only)
 */
export const MAPPED_CLICKS: { readonly [node: string]: 'decline_pending_window' | 'noop' | 'saves_done' } = {
  '/root/StratagemDialog/Content/DeclineButton': 'decline_pending_window',
  '/root/SecondaryMissionReviewDialog/OuterScroll/MainContainer/ButtonRow/DoneButton': 'noop',
  '/root/FireOverwatchDialog/Content/Buttons/DeclineButton': 'noop',
  '/root/KatahStanceDialog/Content/Buttons/DacataraiButton': 'noop',
  '/root/Main/AllocationGroupOverlay/Center/Panel/Row/DecisionCol/ResultPanel/DoneButton': 'saves_done',
};

/**
 * The generic stratagem window's buttons (Y2): their node names carry the offer they act on.
 *   StratagemDialog .../Card_<sid>/Buttons/Use_<sid>_<uid|none>[_<variant>] -> Main._on_window_stratagem_selected:
 *     USE_WINDOW_STRATAGEM for the pending window (a target with a secondary pick waits for it)
 *   StratagemTargetDialog/Content/Pick_<id>, StratagemChoiceDialog/Content/Choice_<id> -> that secondary pick
 */
export function windowDialogClick(node: string): string | null {
  const FIGHT = '/root/Main/HUD_Right/VBoxContainer/FightScrollContainer/FightPanel/';
  // FightController._on_end_pile_in_button_pressed / the consolidation twin: END_PILE_IN / END_CONSOLIDATION for the step's player.
  if (node === `${FIGHT}PileInStepPanel/EndPileInButton`) return 'end_pile_in';
  if (node === `${FIGHT}ConsolidationStepPanel/EndConsolidationButton`) return 'end_consolidation';
  // CommandRerollDialog Keep Roll (command_reroll_declined): the decline the waiting phase expects.
  if (node === '/root/CommandRerollDialog/Content/ButtonRow/KeepRollButton') return 'keep_roll';
  // CommandRerollDialog Re-roll (command_reroll_used): USE_COMMAND_REROLL / USE_ABILITY_REROLL for the waiting phase.
  if (node === '/root/CommandRerollDialog/Content/ButtonRow/UseRerollButton') return 'use_reroll';
  // Main.phase_action_button (Main._on_phase_action_pressed) and the phase-end dialogs it raises.
  if (node === '/root/Main/PhaseActionButton') return 'phase_action';
  // (Z5) Main's HUD "Skip Overwatch" CheckButton (Main.tscn: button_pressed = true): toggles Main._on_stratagem_window_opened's
  // FIRE OVERWATCH drop (harness.ts skipOverwatchToggle / mainWindowPolicy).
  if (node === '/root/Main/HUD_Bottom/HBoxContainer/AutoDeclineOverwatch') return 'skip_overwatch_toggle';
  if (node === '/root/EndFightConfirmationDialog/Content/Actions/ConfirmEndFight') return 'confirm_end_fight';
  if (node === '/root/ShootingPhaseSummaryDialog/Content/Actions/ConfirmEndShooting') return 'confirm_end_shooting';
  // CommandPanel Battle-shock roll call (CommandController.start_battle_shock_sequence): the step's window first.
  if (node === '/root/Main/HUD_Right/VBoxContainer/CommandScrollContainer/CommandPanel/BattleShockSection/BattleShockRollCallButton') return 'battle_shock_roll_call';
  // (Z5) The reactive dialogs' Examine Board toggle (ReactiveDecisionUI.add_examine_toggle): hides the StratagemDialog.
  if (node === '/root/StratagemDialog/Content/ExamineBoard/ExamineBoardToggle') return 'examine_board_toggle';
  // (Z5) The CommandPanel's own End Command Phase button (CommandController._on_end_command_pressed: END_COMMAND) and
  // the Saga of the Great Wolf HOWLING ONSLAUGHT button (SWDetachments11e.build_command_ui).
  if (node === '/root/Main/HUD_Right/VBoxContainer/CommandScrollContainer/CommandPanel/EndCommandPhaseButton') return 'command_end_button';
  if (node === '/root/Main/HUD_Right/VBoxContainer/CommandScrollContainer/CommandPanel/FactionAbilitiesSection/SW11eHowlingOnslaughtButton') return 'sw_howling_button';
  // (Z5) The CommandPanel's Combat Doctrines block (SWArmyRules11e.build_command_ui): a doctrine button / "No doctrine this turn".
  if (/^\/root\/Main\/HUD_Right\/VBoxContainer\/CommandScrollContainer\/CommandPanel\/FactionAbilitiesSection\/SW11eDoctrinesBox\/SW11eDoctrine_(?:assault|devastator|tactical|skip)$/.test(node)) return 'sw_doctrine_button';
  // (Z5) CommandController's roll call card (BattleShockSequenceDialog): its ButtonBar (harness.ts rollCallButton).
  if (/^\/root\/BattleShockSequenceDialog\/Content\/ButtonBar\/(?:RollButton|InsaneBraveryButton|CommandRerollButton|KeepRollButton|NextButton|AutoResolveButton|CloseButton)$/.test(node)) return 'roll_call_button';
  // FightController's AttackAssignmentDialog (harness.ts attackDialogStep; the model is injected by run-all).
  {
    const AAD = '/root/AttackAssignmentDialog/Content/ButtonContainer/';
    const m: { [k: string]: string } = { [`${AAD}AllToTargetButton`]: 'aad_all', [`${AAD}ConfirmButton`]: 'aad_confirm', [`${AAD}BestKrumpButton`]: 'aad_best', [`${AAD}BackToSelectionButton`]: 'aad_back' };
    if (m[node]) return m[node];
  }
  // ShootingPanel "All → <target>" quick-assign (ShootingController._on_quick_assign_all_to_target) and the docks' primary buttons.
  if (/^\/root\/Main\/HUD_Right\/VBoxContainer\/ShootingScrollContainer\/ShootingPanel\/DeclarationBox\/QuickAssignContainer\/QuickAssign_[^/]+$/.test(node)) return 'quick_assign';
  if (node === '/root/Main/HUD_Right/VBoxContainer/FightScrollContainer/FightPanel/FightResolutionDock/DockPrimaryButton') return 'fight_dock_button';
  // FightResolutionDock DockFastButton (FightResolutionDock._on_fast_pressed): fast-finish the activation's staged pauses.
  if (node === '/root/Main/HUD_Right/VBoxContainer/FightScrollContainer/FightPanel/FightResolutionDock/DockFastButton') return 'fight_dock_fast';
  if (node === '/root/Main/HUD_Right/VBoxContainer/ShootingScrollContainer/ShootingPanel/ResolutionDock/DockPrimaryButton') return 'shooting_dock_button';
  if (node === '/root/Main/HUD_Right/VBoxContainer/ShootingScrollContainer/ShootingPanel/ResolutionDock/DockFastButton') return 'shooting_dock_fast';
  // ShootingPanel ActionOnlyButton (ShootingController._on_action_only_pressed: the 16.01 chooser for units that cannot shoot)
  // and the ActionChoiceDialog's Pick_<unit>_<action> (_dispatch_start_action: START_ACTION; harness.ts actionChoice).
  if (node === '/root/Main/HUD_Right/VBoxContainer/ShootingScrollContainer/ShootingPanel/DeclarationBox/ActionOnlyButton') return 'action_only_button';
  if (/^\/root\/ActionChoiceDialog\/Content\/Pick_[^/]+$/.test(node)) return 'action_choice_pick';
  // ShootingPanel Confirm Targets (ShootingController._on_confirm_pressed -> shoot_action_requested CONFIRM_TARGETS; disabled while
  // the controller holds no assignment: harness.ts confirmTargetsButton).
  if (node === '/root/Main/HUD_Right/VBoxContainer/ShootingScrollContainer/ShootingPanel/DeclarationBox/TargetButtonRow/ConfirmTargetsButton') return 'confirm_targets_button';
  // CommandPanel CALL DA WAAAGH! / DA BOSS IS WATCHIN' (CommandController._on_call_waaagh_pressed, Z1): CALL_WAAAGH for the active player.
  if (node === '/root/Main/HUD_Right/VBoxContainer/CommandScrollContainer/CommandPanel/FactionAbilitiesSection/CallWaaaghButton') return 'call_waaagh';
  if (node === '/root/Main/HUD_Right/VBoxContainer/CommandScrollContainer/CommandPanel/FactionAbilitiesSection/BossWatchinWaaaghButton') return 'call_waaagh';
  // Ork11eReactiveMovePanel (ShootingController / FightController reactive moves, Z1): its buttons send
  // ORK11E_REACTIVE_MOVE_AUTO / _REROLL / _RESET / _SKIP / _CONFIRM for the move's player.
  if (/^\/root\/Ork11eReactiveMovePanel\/Content\/Buttons\/(Auto|Reroll|Reset|Skip|Confirm)Button$/.test(node)) return 'reactive_move_panel';
  // TemptingTargetDialog Pick_<objective> (CommandController._on_tempting_target_resolved, Z1): RESOLVE_TEMPTING_TARGET.
  if (/^\/root\/TemptingTargetDialog\/MainContainer\/ObjectiveScroll\/ObjectiveListContainer\/Pick_[^/]+$/.test(node)) return 'tempting_target_pick';
  // TankShockDialog Decline (ChargeController._on_tank_shock_declined, Z1): DECLINE_TANK_SHOCK while the decision waits.
  if (node === '/root/TankShockDialog/Content/Buttons/DeclineButton') return 'decline_tank_shock';
  // StratagemDialog "Decline — don't offer again this phase" (Z1): the Decline with dont_offer_again (window mode:
  // Main._on_window_stratagem_declined(true); reactive mode: ShootingController._on_reactive_stratagem_declined(true)).
  if (node === '/root/StratagemDialog/Content/DontOfferAgainButton') return 'decline_dont_offer_again';
  // DisembarkDialog (MovementController._handle_embarked_unit_selected): Cancel ("Stay Embarked", Z1) and a click on the
  // dialog window itself (AI3: a click_if_visible guard). harness.ts disembarkDialogStep: the dialog is up only while the
  // READIED BRAWLERS follow-up asks a human seat for an assault disembark (selecting an embarked unit stays unsupported).
  if (node === '/root/DisembarkDialog/VBox/Buttons/CancelButton') return 'disembark_dialog_cancel';
  if (node === '/root/DisembarkDialog') return 'disembark_dialog_window';
  // CounterOffensiveDialog Decline (FightController._on_counter_offensive_declined): DECLINE_COUNTER_OFFENSIVE for the offer's player.
  if (node === '/root/CounterOffensiveDialog/Content/Buttons/DeclineButton') return 'decline_counter_offensive';
  // The 11e global steps' unit rows (FightController._on_pile_in_step_unit_chosen / the consolidation twin).
  if (node.startsWith(`${FIGHT}PileInStepPanel/UnitList/PileIn_`)) return 'pile_in_step_unit';
  if (node.startsWith(`${FIGHT}ConsolidationStepPanel/UnitList/Consolidate_`)) return 'consolidation_step_unit';
  // PileInDialog / ConsolidateDialog Confirm (FightController._on_pile_in_confirmed / _on_consolidate_confirmed): PILE_IN / CONSOLIDATE.
  if (node === '/root/PileInDialog/Content/Buttons/ConfirmButton') return 'pile_in_dialog_confirm';
  // PileInDialog's Auto Pile In (_on_auto_pile_in_pressed: the AI solver's destinations, reviewed before Confirm)
  if (node === '/root/PileInDialog/Content/Buttons/AutoButton') return 'pile_in_dialog_auto';
  if (node === '/root/ConsolidateDialog/Content/Buttons/AutoButton') return 'consolidate_dialog_auto';
  if (node === '/root/ConsolidateDialog/Content/Buttons/ConfirmButton') return 'consolidate_dialog_confirm';
  // (AI3) Main's AISuggestionButton ("Suggest (K)"): the same _on_ai_suggestion_pressed as the K key (harness.ts suggestStep).
  if (node === '/root/Main/HUD_Right/VBoxContainer/AIControlsRow/AISuggestionButton') return 'key_suggest';
  // RollOffDialog (Main._show_roll_off_dialog, AI3): Roll / Re-roll, Deploy first / second, Continue (harness.ts rollOffDialog).
  if (/^\/root\/Main\/RollOffDialog\/Content\/ButtonBar\/(RollButton|RerollButton|DeployFirstButton|DeploySecondButton|ContinueButton)$/.test(node)) return 'roll_off_dialog';
  // HeroicInterventionDialog Decline (ChargeController._on_heroic_intervention_declined): DECLINE_HEROIC_INTERVENTION.
  if (node === '/root/HeroicInterventionDialog/Content/Buttons/DeclineButton') return 'decline_heroic_intervention';
  // (AI3) GuardSelectionDialog (CommandController._show_guard_dialog): KeepAutoGuards -> DISMISS_GUARDS (its pickers /
  // ConfirmGuards / PickBoard_<obj> are run-time cuts).
  if (/^\/root\/GuardSelectionDialog\/Content\/(Actions\/(KeepAutoGuards|ConfirmGuards)|ObjectiveScroll\/ObjectiveRows\/Row_[^/]+\/PickBoard_[^/]+)$/.test(node)) return 'guard_selection_dialog';
  // (AI3) CardActionDialog (ScoringController._show_card_action_dialog): Pick_<target> / SkipCardAction.
  if (/^\/root\/CardActionDialog\/Content\/(Pick_[^/]+|Actions\/SkipCardAction)$/.test(node)) return 'card_action_dialog';
  // (AI3) CoherencyRemovalDialog (ScoringController._show_coherency_removal_dialog): Remove_<uid>_<model> -> REMOVE_MODEL_FOR_COHERENCY.
  if (/^\/root\/CoherencyRemovalDialog\/Content\/Row_[^/]+\/Remove_[^/]+$/.test(node)) return 'coherency_removal';
  // (AI3) RapidIngressDialog (MovementController._on_rapid_ingress_opportunity): Use_<uid> / Decline.
  if (/^\/root\/RapidIngressDialog\/Content\/(UnitScroll\/UnitList\/Row_[^/]+\/Use_[^/]+|Buttons\/DeclineButton)$/.test(node)) return 'rapid_ingress_dialog';
  // (AI3) its 11e per-unit Leap to Defend / Into the Fray buttons: USE_HEROIC_INTERVENTION {unit_id, player, mode}.
  if (/^\/root\/HeroicInterventionDialog\/Content\/UnitScroll\/UnitList\/Row_[^/]+\/(Leap|Fray)_[^/]+$/.test(node)) return 'use_heroic_intervention';
  // FightSelectionPanel Fight_<uid> (FightController._on_fight_selection_unit_chosen): SELECT_FIGHTER as the unit's owner.
  if (node.startsWith(`${FIGHT}FightSelectionPanel/UnitList/Fight_`)) return 'select_fighter';
  // AllocationGroupOverlay's manual (defender-driven) steps (harness.ts savesOverlayStep): ORDER Confirm (Roll Saves),
  // the Command Re-roll step's Keep Rolls / a failed die chip, the PICK step's Auto-pick and Confirm Removal (only
  // while the PICK step is hidden: its picks are board clicks on the bases, not emulated).
  {
    const AGO = '/root/Main/AllocationGroupOverlay/';
    if (node === `${AGO}Center/Panel/Row/DecisionCol/ConfirmButton`) return 'saves_confirm';
    if (node === `${AGO}Center/Panel/Row/DecisionCol/RerollPanel/KeepRollsButton`) return 'saves_keep_rolls';
    if (/^\/root\/Main\/AllocationGroupOverlay\/Center\/Panel\/Row\/DecisionCol\/RerollPanel\/DiceChips\/Die\d+$/.test(node)) return 'saves_reroll_die';
    if (node === `${AGO}PickPanel/PickVBox/PickButtons/AutoPickButton`) return 'saves_auto_pick';
    if (node === `${AGO}PickPanel/PickVBox/PickButtons/ConfirmRemovalButton`) return 'saves_confirm_removal';
  }
  if (/^\/root\/StratagemDialog\/Content\/StratScroll\/StratList\/Card_[^/]+\/Buttons\/Use_[^/]+$/.test(node)) return 'use_window_offer';
  // A card button a script renamed (harness.ts windowUseRename keeps the alias; an unknown name finds no node) (Z5).
  if (/^\/root\/StratagemDialog\/Content\/StratScroll\/StratList\/Card_[^/]+\/Buttons\/[^/]+$/.test(node)) return 'use_window_offer';
  // ShootingController "Shoot All Remaining" (harness.ts shootAll*): the panel button, and the confirmation's OK once a
  // script has named it (SHOOT_ALL_CONFIRM_NAME) (Z5).
  if (node === '/root/Main/HUD_Right/VBoxContainer/ShootingScrollContainer/ShootingPanel/DeclarationBox/ShootAllRemainingButton') return 'shoot_all_remaining';
  if (node === '/root/ShootAllConfirm/ShootAllButtons/ShootAllOk') return 'shoot_all_ok';
  if (/^\/root\/Stratagem(Target|Choice)Dialog\/Content\/(Pick|Choice)_[^/]+$/.test(node)) return 'pick_window_secondary';
  // The S (Stratagem) panel (Y5; harness.ts sPanel*): StratagemPanelButton (Main._toggle_stratagem_panel), a row's Use
  // (Main._on_stratagem_panel_use_requested: the prompt chain, then StratagemManager.use_stratagem) and the
  // DELICIOUS EATING SQUIGS revive set-up's Confirm / Cancel (Main._show_revive_setup_confirm). The pickers' Pick_ /
  // Choice_ buttons are the window ones above (the harness routes them to the open panel prompt).
  if (node === '/root/Main/HUD_Bottom/HBoxContainer/StratagemPanelButton') return 's_panel_toggle';
  if (/^\/root\/Main\/StratagemPanel\/Scroll\/List\/Strat_[^/]+\/Row\/Use_[^/]+$/.test(node)) return 's_panel_use';
  if (node === '/root/ReviveSetupDialog/Content/ConfirmButton') return 's_panel_revive_confirm';
  if (node === '/root/ReviveSetupDialog/Content/CancelButton') return 's_panel_revive_cancel';
  return null;
}

/**
 * UI scripts the windowed scenarios repeat verbatim, read in the Godot source, with their engine
 * meaning (Y2). Matched on the exact text only: any variation stays a UI step.
 */
const DECLINE_IF_DECIDER = /^var d = tree\.root\.get_node_or_null\("StratagemDialog"\)\nif d and d\.visible and int\(PhaseManager\.get_current_phase_instance\(\)\.get_pending_stratagem_window_decider\(\)\) == (\d):\n\td\.get_node\("Content\/DeclineButton"\)\.emit_signal\("pressed"\)\nreturn true$/;
const DECLINE_IF_DECIDER_LOOP = /^for c in tree\.root\.get_children\(\):\n\tif c is Window and c != tree\.root and c\.visible and str\(c\.name\) == "StratagemDialog" and int\(PhaseManager\.get_current_phase_instance\(\)\.get_pending_stratagem_window_decider\(\)\) == (\d):\n\t\tc\.get_node\("Content\/DeclineButton"\)\.emit_signal\("pressed"\)\nreturn true$/;
/** The same Decline with the phase in a local and the button pressed by its full path (no visibility test: a window waits for that decider, so Main shows the dialog). */
const DECLINE_IF_DECIDER_PH = /^var ph = PhaseManager\.get_current_phase_instance\(\)\nif ph\.get_pending_stratagem_window_decider\(\) == (\d):\n\ttree\.root\.get_node\("StratagemDialog\/Content\/DeclineButton"\)\.pressed\.emit\(\)\nreturn true$/;
/**
 * Main's camera framed on a board point before a screenshot (camera.position / zoom, view_zoom / view_offset,
 * update_view_transform): a view change, no game effect. Both forms the scenarios write (the local `focus` / `z`, or
 * focus in inches * 40 with a literal zoom).
 */
const CAMERA_FRAME = /^(?:var m = tree\.root\.get_node\("Main"\)\nvar focus := Vector2\([\d.]+, [\d.]+\)\nvar z := [\d.]+\nvar vp: Vector2 = m\.get_viewport\(\)\.get_visible_rect\(\)\.size\nm\.camera\.position = focus\nm\.camera\.zoom = Vector2\(z, z\)\nm\.view_zoom = z\nm\.view_offset = focus - vp \/ \(2\.0 \* z\)\n(?:m\.update_view_transform\(\)\n)?|var main = tree\.current_scene\nvar m = main\nvar focus = Vector2\([\d.]+, [\d.]+\) \* 40\.0\nvar vp = m\.get_viewport\(\)\.get_visible_rect\(\)\.size\nm\.camera\.position = focus\nm\.camera\.zoom = Vector2\(([\d.]+), \1\)\nm\.view_zoom = \1\nm\.view_offset = focus - vp \/ \(2\.0 \* \1\)\nm\.update_view_transform\(\)\n)return true$/;
const DECLINE_UNLESS_CARD = /^var d = tree\.root\.get_node_or_null\("StratagemDialog"\)\nif d and d\.visible and d\.get_node_or_null\("Content\/StratScroll\/StratList\/(Card_[^"/]+)"\) == null:\n\td\.get_node\("Content\/DeclineButton"\)\.emit_signal\("pressed"\)\nreturn true$/;
const ENSURE_VISIBLE = /^(main\.get_node|main\.get_tree\(\)\.root\.get_node)\("([^"]+)"\)\.ensure_control_visible\(\1\("\2\/[^"]+"\)\)$/;
const EV_COUNT = 'ScenarioRunner\\.event_log_count_containing\\("((?:[^"\\\\]|\\\\.)*)"\\)';
/**
 * The positive Game Log checks (Z1): `[return ]ScenarioRunner.event_log_count_containing("X")` with expect_min >= 1 (mode
 * count), or `return <count("X") >= N> [and <count("Y") >= M> ...]` expected true (mode all). Anything else (== 0,
 * not_equals, other code) stays a UI script: the harness's log can count low, never high.
 */
export function eventLogClauses(s: ScenarioStep): { mode: 'count' | 'all'; clauses: Array<{ needle: string; min: number }> } | null {
  if (s.act !== 'execute_script' && s.act !== 'wait_for_script') return null;
  const src = String(s.script ?? '').trim();
  const unq = (x: string): string => x.replace(/\\(.)/g, '$1');
  const single = new RegExp(`^(?:return )?${EV_COUNT}$`).exec(src);
  const keys = ['equals', 'not_equals', 'exists', 'expect_min', 'expect_max'].filter((k) => Object.prototype.hasOwnProperty.call(s, k));
  // A count read is bound as an "at least N" check too: the harness's log holds the engine's player entries, the
  // combat lines (add_combat_*) and AIPlayer's lines; what it still lacks (phase headers, VP / CP info lines, AI
  // thinking) can only make it count low, so a read Godot passes can fail here, never the reverse.
  if (single && keys.length === 1 && keys[0] === 'expect_min' && Number(s.expect_min) >= 1) return { mode: 'count', clauses: [{ needle: unq(single[1]), min: Number(s.expect_min) }] };
  const clause = `${EV_COUNT} >= (\\d+)`;
  if (!new RegExp(`^return ${clause}(?: and ${clause})*$`).test(src)) return null;
  if (!(keys.length === 1 && keys[0] === 'equals' && s.equals === true) && !(s.act === 'wait_for_script' && keys.length === 0)) return null;
  const clauses = [...src.matchAll(new RegExp(clause, 'g'))].map((m) => ({ needle: unq(m[1]), min: Number(m[2]) }));
  if (clauses.some((c) => c.min < 1)) return null;
  return { mode: 'all', clauses };
}

/**
 * Main's Game Log panel (HUD_Left/GameLogPanel, GameLogPanel.gd) switched to its Dice Log tab before a screenshot
 * (_tab_dice_button.pressed): a view toggle, no game effect. The panel is part of Main's HUD for the whole game, so the
 * script returns true (its "panel not found" branch never runs).
 */
/**
 * (Z5) DiceRollVisual (ShootingController.dice_roll_visual) shows the phase's last dice_log block of a context, and the
 * script reads its header (_context_label) ends_with a suffix: harness.ts dice_tray_label.
 */
const DICE_TRAY_LABEL = /^var log = PhaseManager\.get_current_phase_instance\(\)\.dice_log\nfor i in range\(log\.size\(\) - 1, -1, -1\):\n\tif str\(log\[i\]\.get\("context", ""\)\) == "(\w+)":\n\t\tvar drv = tree\.current_scene\.shooting_controller\.dice_roll_visual\n\t\tdrv\.show_dice_roll\(log\[i\]\)\n\t\treturn drv\._context_label\.ends_with\("([^"\\]*)"\)\nreturn false$/;
/**
 * (Z5) Reads of CommandController's roll call card (BattleShockSequenceDialog, harness.ts rollCallRead): a Content node's
 * text, bare or with contains / begins_with / ends_with; the card through a `d` local; TotalLabel by find_child (with
 * its debug print); the dialog's absence.
 */
function rollCallRead(src: string): { [k: string]: unknown } | null {
  const t = /^(?:return )?tree\.root\.get_node\("BattleShockSequenceDialog\/Content\/((?:ButtonBar\/|DiceRow\/)?[A-Za-z]+)"\)\.text(?:\.(contains|begins_with|ends_with)\("([^"\\]*)"\))?$/.exec(src);
  if (t) return { read: 'text', path: t[1], ...(t[2] ? { fn: t[2], arg: t[3] } : {}) };
  const d = /^var d = tree\.root\.get_node\("BattleShockSequenceDialog"\)\nreturn d\.get_node\("Content\/((?:ButtonBar\/|DiceRow\/)?[A-Za-z]+)"\)\.text$/.exec(src);
  if (d) return { read: 'text', path: d[1] };
  const tl = /^var t: String = tree\.root\.get_node\("BattleShockSequenceDialog"\)\.find_child\("TotalLabel", true, false\)\.text\nprint\("[^"\\]*", t\)\nreturn t\.contains\("([^"\\]*)"\)$/.exec(src);
  if (tl) return { read: 'text', path: 'DiceRow/TotalLabel', fn: 'contains', arg: tl[1] };
  if (src === 'tree.root.get_node_or_null("BattleShockSequenceDialog") == null' || src === 'return tree.root.get_node_or_null("BattleShockSequenceDialog") == null') return { read: 'gone' };
  // an AcceptDialog hidden or freed: the harness's card is either open (visible) or gone
  if (src === 'var d = tree.root.get_node_or_null("BattleShockSequenceDialog")\nreturn d == null or not d.visible') return { read: 'gone' };
  return null;
}

const GAME_LOG_DICE_TAB = 'var panel = tree.root.get_node("Main").get_node_or_null("HUD_Left/GameLogPanel")\nif panel == null:\n\tfor n in tree.root.get_node("Main").find_children("*", "", true, false):\n\t\tif n.get("_tab_dice_button") != null:\n\t\t\tpanel = n\n\t\t\tbreak\nif panel == null:\n\treturn "panel not found"\npanel._tab_dice_button.emit_signal("pressed")\nreturn true';
const DEPLOY_CTL_SCRIPTS: { readonly [src: string]: string } = {
  'main.deployment_controller.is_reinforcement_mode': 'is_reinforcement_mode',
  'main.deployment_controller.is_placing()': 'is_placing',
  'main.deployment_controller.get_placed_count()': 'placed_count',
  'return main.deployment_controller.get_placed_count()': 'placed_count',
  'return main.deployment_controller == null or not main.deployment_controller.is_placing()': 'not_placing',
  'return main.deployment_controller.is_placing() and main.deployment_controller.is_reinforcement_mode': 'placing_reinf',
  'main.deployment_controller.confirm()\nreturn true': 'confirm',
};
const MOVEMENT_LIST_SELECT = /^var list = main\.movement_controller\.unit_list\nfor i in range\(list\.item_count\):\n\tif str\(list\.get_item_metadata\(i\)\) == "([A-Za-z0-9_]+)":\n\t\tlist\.select\(i\)\n\t\tlist\.item_selected\.emit\(i\)\n\t\treturn true\nreturn false$/;
const CLOSE_POPUPS = 'for c in tree.root.get_children():\n\tif c is Window and c != tree.root:\n\t\tc.hide()\n\t\tc.queue_free()\nreturn true';
const EPIC_DECLINES: { readonly [src: string]: 'count' | 'word' | 'true' } = {
  'var n = 0\nfor w in tree.root.find_children("*", "AcceptDialog", true, false):\n\tif w.visible and w.get_script() != null and str(w.get_script().resource_path).ends_with("EpicChallengeDialog.gd"):\n\t\tw._on_decline_pressed()\n\t\tn += 1\nreturn n': 'count',
  'var out = "absent"\nfor n in tree.root.get_children():\n\tvar s = n.get_script()\n\tif s == null or not str(s.resource_path).ends_with("EpicChallengeDialog.gd"):\n\t\tcontinue\n\tvar q = [n]\n\twhile not q.is_empty():\n\t\tvar c = q.pop_front()\n\t\tif c is Button and str(c.text) == "Decline":\n\t\t\tc.pressed.emit()\n\t\t\tout = "declined"\n\t\t\tbreak\n\t\tfor ch in c.get_children():\n\t\t\tq.append(ch)\nreturn out': 'word',
  'var out = "absent"\nfor n in tree.root.get_children():\n\tvar s = n.get_script()\n\tif s == null or not str(s.resource_path).ends_with("EpicChallengeDialog.gd"):\n\t\tcontinue\n\tvar q = [n]\n\twhile not q.is_empty():\n\t\tvar c = q.pop_front()\n\t\tif c is Button and str(c.text) == "Decline":\n\t\t\tc.pressed.emit()\n\t\t\tout = "declined"\n\t\t\tbreak\n\t\tfor ch in c.get_children():\n\t\t\tq.append(ch)\nreturn out != "error"': 'true',
  'var n := 0\nfor c in tree.root.get_children():\n\tif c.get_script() != null and str(c.get_script().resource_path).ends_with("EpicChallengeDialog.gd") and c.visible:\n\t\tc._on_decline_pressed()\n\t\tn += 1\nreturn true': 'true',
};

/**
 * UI scripts that only redraw or rebuild a panel (read in the Godot source: none writes the game state):
 *   AIPlayer.clear_action_log (the AI's _action_log), Main.refresh_ai_suggestion_button (button visibility),
 *   Main._sync_all_token_positions / update_unit_visuals (token tweens from the state), Main.fit_view_to_board (camera),
 *   Main.refresh_unit_list, MovementController._refresh_unit_list, ShootingController._refresh_unit_list(false)
 *   (no auto-select), ChargeController._refresh_ui (the unit selector), the toast cleanup.
 */
const REDRAW_ONLY = new Set([
  'AIPlayer.clear_action_log()',
  'main.refresh_ai_suggestion_button()',
  'main._sync_all_token_positions()',
  'main.fit_view_to_board()',
  "get_node('/root/Main').refresh_unit_list()",
  'main.movement_controller._refresh_unit_list()',
  'tree.current_scene.movement_controller._refresh_unit_list()\nreturn true',
  'main.get_node("ShootingController")._refresh_unit_list(false)',
  'main.charge_controller._refresh_ui()',
  'for t in ToastManager.active_toasts:\n\tif is_instance_valid(t):\n\t\tt.queue_free()\nToastManager.active_toasts.clear()\nreturn true',
]);

/**
 * Main's phase-end prompts (Y2): the "End X Phase?" confirm (Main._phase_end_confirm, PhaseEndConfirmDialog),
 * EndFightConfirmationDialog (the p.74 pass) and ShootingPhaseSummaryDialog, as the scenarios press and read them.
 * `ok`: press the confirm's OK (guarded: only while visible); `read`: the dialog's visibility.
 */
const HELPER_PREAMBLE = /^var main = tree\.current_scene\nvar H = load\("res:\/\/tests\/helpers\/[a-z0-9_]+_scen\.gd"\)\n/;
/**
 * ShootingController.resolution_dock (ShootingResolutionDock / ResolutionDockBase), as the scenarios press and read it
 * (Y2; harness.ts dockStep). `press`: _on_primary_pressed; `guarded`: only while is_active(); `unless_dialog`: a visible
 * StratagemDialog answers first (the script returns before pressing).
 */
const SC = 'var sc = tree.current_scene.get_node_or_null("ShootingController")\nif sc and sc.resolution_dock and sc.resolution_dock.is_active():\n\tsc.resolution_dock.primary_button.emit_signal("pressed")\nreturn true';
const DOCK_SCRIPTS: { readonly [src: string]: { [k: string]: unknown } } = {
  [SC]: { op: 'press', guarded: true, returns: true },
  ['var d = tree.root.get_node_or_null("StratagemDialog")\nif d and d.visible:\n\treturn true\n' + SC]: { op: 'press', guarded: true, unless_dialog: true, returns: true },
  'main.get_node("ShootingController").resolution_dock.primary_button.emit_signal("pressed")': { op: 'press' },
  'main.get_node("ShootingController").resolution_dock.primary_button.emit_signal("pressed")\nreturn true': { op: 'press', returns: true },
  'main.get_node("ShootingController").resolution_dock.is_active()': { op: 'read', read: 'active' },
  'return main.get_node("ShootingController").resolution_dock.is_active()': { op: 'read', read: 'active' },
  'main.get_node("ShootingController").resolution_dock.state': { op: 'read', read: 'state' },
  'main.get_node("ShootingController").resolution_dock.state in ["staged_hits", "staged_wounds"]': { op: 'read', read: 'staged' },
  'main.get_node("ShootingController").resolution_dock.primary_button.text': { op: 'read', read: 'primary_text' },
  'return main.get_node("ShootingController").resolution_dock.primary_button.text': { op: 'read', read: 'primary_text' },
  'main.get_node("ShootingController").resolution_dock.debug_click_through(14)\nreturn true': { op: 'click_through', max: 14, returns: true },
};

/** FightController.fight_resolution_dock (FightResolutionDock / ResolutionDockBase), as the scenarios drive and read it (harness.ts fightDockStep). */
const FD = 'main.get_node("FightController").fight_resolution_dock';
const FIGHT_DOCK_SCRIPTS: { readonly [src: string]: { [k: string]: unknown } } = {
  [`${FD}.state`]: { op: 'read', read: 'state' },
  [`${FD}.is_active()`]: { op: 'read', read: 'active' },
  [`${FD}.primary_button.emit_signal("pressed")`]: { op: 'press' },
};
function fightDockScript(src: string): { [k: string]: unknown } | null {
  const known = FIGHT_DOCK_SCRIPTS[src];
  if (known) return known;
  // (Z5) The dock's modifier rows joined with "|" (ResolutionDockBase._populate_modifiers), read with the header's
  // visibility and a contains("…"); the script's print is a debug line.
  const mr = /^var d = tree\.root\.get_node\("Main"\)\.get_node\("FightController"\)\.fight_resolution_dock\nvar txt = ""\nfor row in d\.modifier_box\.get_children\(\):\n\ttxt \+= row\.text \+ "\|"\nprint\("[^"\\]*", txt\)\nreturn d\.modifier_header\.visible and txt\.contains\("([^"\\]*)"\)$/.exec(src);
  if (mr) return { op: 'read', read: 'modifiers', contains: mr[1] };
  const ct = /^main\.get_node\("FightController"\)\.fight_resolution_dock\.debug_click_through\((\d+)\)(\nreturn true)?$/.exec(src);
  if (ct) return { op: 'click_through', max: Number(ct[1]), ...(ct[2] ? { returns: true } : {}) };
  return null;
}

/**
 * Reads of Main's AI suggestion card (AISuggestionBreakdownPanel, _ai_suggestion_panel) and AIPlayer.last_suggestion_meta,
 * as the K scenarios write them (harness.ts suggestStep). A GDScript string literal is decoded as JSON.
 */
function suggestionRead(src: string): { [k: string]: unknown } | null {
  const P = 'main._ai_suggestion_panel';
  const lit = (q: string): string => JSON.parse(`"${q}"`) as string;
  let m: RegExpExecArray | null;
  if (src === `${P} != null and ${P}.is_visible_in_tree()` || src === `${P} != null and ${P}.visible`) return { read: 'open' };
  if (src === `${P}.visible`) return { read: 'open_strict' };
  if ((m = /^main\._ai_suggestion_panel\.(breakdown_text|full_text)\.contains\("((?:[^"\\]|\\.)*)"\)$/.exec(src))) return { read: 'contains', field: m[1], needle: lit(m[2]) };
  if ((m = /^main\._ai_suggestion_panel\.(breakdown_text|full_text)$/.exec(src))) return { read: 'text', field: m[1] };
  if ((m = /^main\._ai_suggestion_panel\._subtitle\.text\.contains\("((?:[^"\\]|\\.)*)"\)$/.exec(src))) return { read: 'contains', field: 'subtitle', needle: lit(m[1]) };
  if ((m = /^main\._ai_suggestion_panel\._decision\.get\("([a-z_]+)", ""\)$/.exec(src))) return { read: 'decision', key: m[1] };
  if (src === `${P}._cycle_order.size()`) return { read: 'cycle_size' };
  if ((m = /^AIPlayer\.last_suggestion_meta\.get\("([a-z_]+)", 0\)$/.exec(src))) return { read: 'meta', key: m[1] };
  return null;
}

const PHASE_END_SCRIPTS: { readonly [src: string]: { map: string; args: { [k: string]: unknown } } } = {
  'var d = tree.current_scene._phase_end_confirm\nif d != null and d.visible:\n\td.get_ok_button().pressed.emit()\nreturn true': { map: 'phase_end_ok', args: { guarded: true, returns: true } },
  'var d = tree.current_scene.get_node_or_null("PhaseEndConfirmDialog")\nif d and d.visible:\n\td.get_ok_button().emit_signal("pressed")\nreturn true': { map: 'phase_end_ok', args: { guarded: true, returns: true } },
  'var mn = tree.root.get_node("Main")\nif mn._phase_end_confirm != null and mn._phase_end_confirm.visible:\n\tmn._phase_end_confirm.get_ok_button().pressed.emit()\nreturn true': { map: 'phase_end_ok', args: { guarded: true, returns: true } },
  'main._phase_end_confirm.get_ok_button().pressed.emit()': { map: 'phase_end_ok', args: { guarded: false } },
  'main._phase_end_confirm != null and main._phase_end_confirm.visible': { map: 'phase_end_read', args: { dialog: 'confirm', form: 'open' } },
  'main._phase_end_confirm.visible': { map: 'phase_end_read', args: { dialog: 'confirm', form: 'open_strict' } },
  'var dlg = tree.current_scene._phase_end_confirm\nreturn dlg == null or not dlg.visible': { map: 'phase_end_read', args: { dialog: 'confirm', form: 'closed' } },
  'var c = tree.current_scene._phase_end_confirm\nreturn c == null or not is_instance_valid(c) or not c.visible': { map: 'phase_end_read', args: { dialog: 'confirm', form: 'closed' } },
  'var d = tree.current_scene.get_node_or_null("PhaseEndConfirmDialog")\nreturn d != null and d.visible': { map: 'phase_end_read', args: { dialog: 'confirm', form: 'open' } },
  'var b = tree.root.get_node_or_null("/root/Main/PhaseActionButton")\nif b != null and b.is_visible_in_tree() and not b.disabled:\n\tb.pressed.emit()\nreturn true': { map: 'phase_action', args: { returns: true } },
  'var b = tree.root.get_node_or_null("/root/EndFightConfirmationDialog/Content/Actions/ConfirmEndFight")\nif b != null and b.is_visible_in_tree():\n\tb.pressed.emit()\nreturn true': { map: 'confirm_end_fight', args: { optional: true, returns: true } },
  'main.get_tree().root.has_node("EndFightConfirmationDialog")': { map: 'phase_end_read', args: { dialog: 'end_fight', form: 'open' } },
  'main.get_tree().root.get_node_or_null("EndFightConfirmationDialog") == null': { map: 'phase_end_read', args: { dialog: 'end_fight', form: 'closed' } },
  'tree.root.get_node("ShootingPhaseSummaryDialog/Content/Actions/ConfirmEndShooting").pressed.emit()': { map: 'confirm_end_shooting', args: {} },
  'var b = tree.root.get_node_or_null("/root/ShootingPhaseSummaryDialog/Content/Actions/ConfirmEndShooting")\nif b != null and b.is_visible_in_tree():\n\tb.pressed.emit()\n\treturn true\nreturn false': { map: 'confirm_end_shooting', args: { optional: true, returns: 'pressed' } },
  'tree.root.get_node_or_null("ShootingPhaseSummaryDialog") != null': { map: 'phase_end_read', args: { dialog: 'shooting_summary', form: 'open' } },
};

/**
 * StratagemDialog's Header label read (/root/StratagemDialog/Content/Header, StratagemDialog._window_header_text or the
 * reactive mode's): `.text`, `.text.contains("…")` or `.text.to_lower().contains("…")`, from tree.root or main.get_tree().root,
 * bare or after the helper preamble (`var main = …` / `var H = load(…)` unused) with `return`.
 */
const WINDOW_HEADER = /^(?:var main = tree\.current_scene\nvar H = load\("res:\/\/tests\/helpers\/[a-z0-9_]+_scen\.gd"\)\nreturn )?(?:main\.get_tree\(\)|tree)\.root\.get_node\("StratagemDialog\/Content\/Header"\)\.text(\.to_lower\(\))?(?:\.contains\("([^"\\]*)"\))?$/;

/** A tree walk that presses the first visible, enabled Button whose text is in `want` and returns that text, else "none". */
const PRESS_BUTTON_BY_TEXT = /^var want := \[((?:"[^"]+"(?:, )?)+)\]\nvar q = \[tree\.root\]\nwhile not q\.is_empty\(\):\n\tvar c = q\.pop_front\(\)\n\tif c is Button and c\.is_visible_in_tree\(\) and not c\.disabled and str\(c\.text\) in want:\n\t\tc\.pressed\.emit\(\)\n\t\treturn str\(c\.text\)\n\tfor ch in c\.get_children\(\):\n\t\tq\.append\(ch\)\nreturn "none"$/;

/** Main._get_phase_action_label's labels (the phase-end confirm's ok_button_text; the fight steps' own labels). */
const PHASE_ACTION_LABELS: ReadonlySet<string> = new Set(['End Deployment', 'End Redeployment', 'End Scout Moves', 'End Command Phase', 'End Movement Phase', 'End Shooting Phase', 'End Charge Phase', 'Finish Pile Ins', 'Finish Consolidations', 'Pass (Unable to Fight)', 'End Fight Phase', 'End Turn']);

/**
 * (Z5) Main._on_stratagem_panel_use_requested(sid) called directly (the S panel's Use path, without the click), then the
 * script reads whether a StratagemTargetDialog opened and the CP spent: harness.ts sPanelUseDirect.
 */
/** (Z5) Names the shown "Shoot All Remaining" ConfirmationDialog's OK button so a step can click it. */
const SHOOT_ALL_CONFIRM_NAME = 'for c in tree.root.get_children():\n\tif c is ConfirmationDialog and c.title == "Shoot All Remaining" and c.visible:\n\t\tc.name = "ShootAllConfirm"\n\t\tc.get_ok_button().get_parent().name = "ShootAllButtons"\n\t\tc.get_ok_button().name = "ShootAllOk"\n\t\treturn true\nreturn false';
/** (Z5) Renames the StratagemDialog Use button of the pending window's ctx.unit_id; returns that uid or "". */
const WINDOW_USE_RENAME = /^var w = PhaseManager\.get_current_phase_instance\(\)\.get_pending_stratagem_window\(\)\nvar uid = str\(w\.get\("ctx", \{\}\)\.get\("unit_id", ""\)\)\nvar d = tree\.root\.get_node\("StratagemDialog"\)\nvar b = d\.get_node_or_null\("Content\/StratScroll\/StratList\/Card_([\w-]+)\/Buttons\/Use_\1_" \+ uid\)\nif b == null:\n\treturn ""\nb\.name = "(\w+)"\nreturn uid$/;
/** (Z5) ShootingController's Shoot All Remaining reads (harness.ts autoShootRead). */
const AUTO_SHOOT_READS: { [src: string]: string } = {
  'var sc = tree.root.get_node("Main").shooting_controller\nsc._refresh_unit_list(false)\nreturn sc._build_auto_shoot_plan().size()': 'plan_size',
  'main.shooting_controller._auto_shoot_in_progress': 'in_progress',
  'main.shooting_controller._auto_shoot_queue.size()': 'queue_size',
};
const S_PANEL_USE_DIRECT = /^var cp = int\(GameState\.state\["players"\]\["([12])"\]\["cp"\]\)\nSceneRefs\.main\(\)\._on_stratagem_panel_use_requested\("([\w-]+)"\)\nreturn "%s\/%d" % \[str\(tree\.root\.get_node_or_null\("StratagemTargetDialog"\) == null\), int\(GameState\.state\["players"\]\["\1"\]\["cp"\]\) - cp\]$/;

/**
 * (Z5) Main._on_disconnect_continue_single_player(N) (Main.gd:12632): the departed seat goes to the AI, the other stays
 * human; then the script reads AIPlayer.enabled / is_ai_player back.
 */
const AI_TAKEOVER = /^SceneRefs\.main\(\)\._on_disconnect_continue_single_player\(([12])\)\nreturn AIPlayer\.enabled and AIPlayer\.is_ai_player\(([12])\) and not AIPlayer\.is_ai_player\(([12])\)$/;

/** (Z5) The FightPanel's End Consolidation button pressed only while player N consolidates (FightController). */
const END_CONSOLIDATION_IF = /^var ph = PhaseManager\.get_current_phase_instance\(\)\nif int\(ph\.consolidating_player_11e\) == ([12]):\n\ttree\.root\.get_node\("Main\/HUD_Right\/VBoxContainer\/FightScrollContainer\/FightPanel\/ConsolidationStepPanel\/EndConsolidationButton"\)\.pressed\.emit\(\)\nreturn true$/;

export function knownScript(src: string): { what: string; map: string; args?: { [k: string]: unknown } } | null {
  // TokenVisual.katah_readied_marker over the TokenLayer's tokens (Z2, cus11e_katah_readied_marker): the badged units
  // (and the badges on an owner's models) / one unit's tokens + badges against another unit's badges.
  {
    const KL = 'var layer = tree\\.root\\.get_node\\("Main"\\)\\.get_node\\("BoardRoot/TokenLayer"\\)\\n';
    const a = new RegExp(`^${KL}var marked := \\{\\}\\nvar ork_marked := 0\\nfor c in layer\\.get_children\\(\\):\\n\\tif not c\\.has_meta\\("unit_id"\\):\\n\\t\\tcontinue\\n\\tvar uid := str\\(c\\.get_meta\\("unit_id"\\)\\)\\n\\tvar u = GameState\\.get_unit\\(uid\\)\\n\\tif bool\\(c\\.get\\("katah_readied_marker"\\)\\):\\n\\t\\tif int\\(u\\.get\\("owner", 0\\)\\) == (\\d)\\:\\n\\t\\t\\tork_marked \\+= 1\\n\\t\\telse:\\n\\t\\t\\tmarked\\[uid\\] = true\\n(?:print\\([^\\n]*\\)\\n)?return marked\\.size\\(\\) == (\\d+) and ork_marked == (\\d+)$`).exec(src);
    if (a) return { what: 'TokenLayer katah_readied_marker: badged units / the other owner\'s badges', map: 'token_badges', args: { op: 'katah_units', owner: Number(a[1]), units: Number(a[2]), ownerBadges: Number(a[3]) } };
    const b = new RegExp(`^${KL}var cg_marked := 0\\nvar cg_tokens := 0\\nvar sc_marked := 0\\nfor c in layer\\.get_children\\(\\):\\n\\tif not c\\.has_meta\\("unit_id"\\):\\n\\t\\tcontinue\\n\\tvar uid := str\\(c\\.get_meta\\("unit_id"\\)\\)\\n\\tif uid == "([A-Z0-9_\\-]+)":\\n\\t\\tcg_tokens \\+= 1\\n\\t\\tif bool\\(c\\.get\\("katah_readied_marker"\\)\\):\\n\\t\\t\\tcg_marked \\+= 1\\n\\telif uid == "([A-Z0-9_\\-]+)" and bool\\(c\\.get\\("katah_readied_marker"\\)\\):\\n\\t\\tsc_marked \\+= 1\\n(?:print\\([^\\n]*\\)\\n)?return cg_tokens == (\\d+) and cg_marked == (\\d+) and sc_marked == (\\d+)$`).exec(src);
    if (b) return { what: 'TokenLayer katah_readied_marker: one unit\'s tokens / badges, another\'s badges', map: 'token_badges', args: { op: 'katah_unit', unit: b[1], other: b[2], tokens: Number(b[3]), badges: Number(b[4]), otherBadges: Number(b[5]) } };
  }
  // DeploymentController reads / confirm() during a Movement-phase reinforcement placement, and the Movement unit list's
  // REINFORCEMENTS row selected by its metadata (AI3, harness.ts deployCtl / movementListSelect).
  {
    const body = src.replace(/^var main = tree\.current_scene\n(?:var H = load\("res:\/\/tests\/helpers\/[a-z0-9_]+\.gd"\)\n)?/, '');
    const op = DEPLOY_CTL_SCRIPTS[body];
    if (op !== undefined) return { what: `deployment_controller ${op}`, map: 'deploy_ctl', args: { op } };
    // Deployment-phase DeploymentController session (Z4, blade_champion_in_zone_deploy): begin_deploy(unit), its unit_id,
    // try_place_at(Vector2) (the click's validation: off board / wholly in the zone / overlap / walls), temp_positions[i]
    const dc = '(?:Main|main)\\.deployment_controller\\.';
    const begin = new RegExp(`^${dc}begin_deploy\\(['"]([A-Za-z0-9_]+)['"]\\)$`).exec(body);
    if (begin) return { what: `deployment_controller begin_deploy ${begin[1]}`, map: 'deploy_ctl', args: { op: 'begin_deploy', unit_id: begin[1] } };
    if (new RegExp(`^(?:str\\()?${dc}unit_id\\)?$`).test(body)) return { what: 'deployment_controller unit_id', map: 'deploy_ctl', args: { op: 'unit_id' } };
    const place = new RegExp(`^${dc}try_place_at\\(Vector2\\((-?[0-9.]+), *(-?[0-9.]+)\\)\\)$`).exec(body);
    if (place) return { what: `deployment_controller try_place_at (${place[1]}, ${place[2]})`, map: 'deploy_ctl', args: { op: 'try_place_at', x: Number(place[1]), y: Number(place[2]) } };
    // (AI3) confirm() in the Deployment phase (harness.ts deployCtlDeployment: DEPLOY_UNIT).
    if (new RegExp(`^${dc}confirm\\(\\)$`).test(body)) return { what: 'deployment_controller confirm()', map: 'deploy_ctl', args: { op: 'confirm' } };
    const temp = new RegExp(`^str\\(${dc}temp_positions\\[(\\d+)\\]\\)$`).exec(body);
    if (temp) return { what: `deployment_controller temp_positions[${temp[1]}]`, map: 'deploy_ctl', args: { op: 'temp_position', index: Number(temp[1]) } };
    const sel = MOVEMENT_LIST_SELECT.exec(body);
    if (sel) return { what: `MovementUnitList select ${sel[1]}`, map: 'movement_list_select', args: { unit_id: sel[1] } };
  }
  // The FightPanel step's end button by its text ("End Pile In (Player N)" / "End Consolidation (Player N)", FightController).
  {
    const pb = PRESS_BUTTON_BY_TEXT.exec(src);
    const labels = pb ? [...pb[1].matchAll(/"([^"]+)"/g)].map((m) => m[1]) : [];
    // (Z5) ... or the phase-end confirm's OK, whose ok_button_text is the phase action's bare label (Main._show_phase_end_confirm).
    if (labels.length > 0 && labels.every((l) => /^End (Pile In|Consolidation) \(Player [12]\)$/.test(l) || PHASE_ACTION_LABELS.has(l))) return { what: `press ${labels.join(' / ')}`, map: 'press_step_end_text', args: { labels } };
  }
  const wh = WINDOW_HEADER.exec(src);
  if (wh) return { what: 'StratagemDialog Header text', map: 'window_header', args: { lower: wh[1] !== undefined, ...(wh[2] !== undefined ? { contains: wh[2] } : {}) } };
  const d = DECLINE_IF_DECIDER.exec(src) ?? DECLINE_IF_DECIDER_LOOP.exec(src) ?? DECLINE_IF_DECIDER_PH.exec(src);
  // StratagemDialog Decline while the phase's decider is N (Main._on_window_stratagem_declined / the reactive decline).
  if (d) return { what: `StratagemDialog Decline if the decider is ${d[1]}`, map: 'decline_pending_window', args: { decider: Number(d[1]), returns: true } };
  const u = DECLINE_UNLESS_CARD.exec(src);
  if (u) return { what: `StratagemDialog Decline unless ${u[1]} is offered`, map: 'decline_pending_window', args: { unless_card: u[1], returns: true } };
  // (Z4) FormationsDialog hidden so the DatasheetModal is on top (Godot: the modal formations dialog would cover it). The web
  // game has no modal over the board at this point: nothing to hide (harness.ts formations_hide).
  if (/^var (\w+) ?= ?tree\.root\.get_node_or_null\("Main\/FormationsDialog"\)\nif \1 != null:\n\t\1\.hide\(\)\nreturn true$/.test(src.trim())) return { what: 'FormationsDialog.hide()', map: 'formations_hide', args: { returns: true } };
  // (Z4) DatasheetModal (harness.ts datasheetStep, support/scenarios/datasheet.ts): opened by the T39 "I" press, read back.
  const dsPress = /^var (\w+) ?= ?tree\.root\.get_node_or_null\("Main\/DatasheetModal"\)\nreturn \1 != null and \1\.t39_synthesize_i_press\("([A-Za-z0-9_\-]+)"\)$/.exec(src.trim());
  if (dsPress) return { what: `DatasheetModal.t39_synthesize_i_press(${dsPress[2]})`, map: 'datasheet', args: { op: 'open', unit_id: dsPress[2] } };
  const dsRead = /^var (\w+) ?= ?tree\.root\.get_node(?:_or_null)?\("Main\/DatasheetModal"\)\nreturn \1\.(stats_text|weapons_text|current_unit_id)(?:\.contains\("([^"\\]*)"\))?$/.exec(src.trim());
  if (dsRead) return { what: `DatasheetModal.${dsRead[2]}${dsRead[3] !== undefined ? ` contains "${dsRead[3]}"` : ''}`, map: 'datasheet', args: { op: 'read', field: dsRead[2], ...(dsRead[3] !== undefined ? { contains: dsRead[3] } : {}) } };
  const DS_NODE = '(?:tree\\.root\\.get_node(?:_or_null)?\\("Main\\/DatasheetModal"\\)|tree\\.current_scene\\.get_node\\("DatasheetModal"\\)|main\\.get_node\\("DatasheetModal"\\)|get_node\\("\\/root\\/Main\\/DatasheetModal"\\))';
  const dsOne = new RegExp(`^${DS_NODE}\\.(visible|stats_text|weapons_text|current_unit_id)(?:\\.contains\\("([^"\\\\]*)"\\))?$`).exec(src.trim());
  if (dsOne) return { what: `DatasheetModal.${dsOne[1]}${dsOne[2] !== undefined ? ` contains "${dsOne[2]}"` : ''}`, map: 'datasheet', args: { op: 'read', field: dsOne[1], ...(dsOne[2] !== undefined ? { contains: dsOne[2] } : {}) } };
  const dsOpen = new RegExp(`^${DS_NODE}\\.open_for\\("([A-Za-z0-9_\\-]*)"\\)$`).exec(src.trim());
  if (dsOpen) return { what: `DatasheetModal.open_for(${dsOpen[1]})`, map: 'datasheet', args: { op: 'open', unit_id: dsOpen[1] } };
  if (new RegExp(`^${DS_NODE}\\.close\\(\\)$`).test(src.trim())) return { what: 'DatasheetModal.close()', map: 'datasheet', args: { op: 'close' } };
  // The S panel hidden by script (StratagemPanel.hide(), Y5): harness.ts sPanelOpen = false.
  if (src.trim() === 'var p = tree.root.get_node_or_null("Main/StratagemPanel")\nif p and p.visible:\n\tp.hide()\nreturn true') return { what: 'StratagemPanel.hide()', map: 's_panel_hide', args: { returns: true } };
  if (src.trim() === 'main.get_node("StratagemPanel").hide()') return { what: 'StratagemPanel.hide()', map: 's_panel_hide' };
  // Main._recreate_unit_visuals: the board's tokens are rebuilt and stamp their resolved loadout (TokenVisual).
  if (/^(main|tree\.current_scene)\._recreate_unit_visuals\(\)$/.test(src.trim())) return { what: 'Main._recreate_unit_visuals (loadout stamping)', map: 'recreate_unit_visuals' };
  // AIPlayer.configure with every seat HUMAN / AIPlayer.enabled = false: no seat is played by the AI from here on.
  if (/^AIPlayer\.configure\(\{1: "HUMAN", 2: "HUMAN"\}\)$/.test(src.trim()) || src.trim() === 'AIPlayer.enabled = false\nreturn true') {
    return { what: 'AIPlayer: every seat HUMAN', map: 'ai_all_human', args: { returns: src.includes('return true') ? true : null } };
  }
  // AIPlayer.set_ai_speed_preset(n): the AI's pacing (no effect while no seat is AI).
  const sp = /^AIPlayer\.set_ai_speed_preset\((\d+)\)$/.exec(src.trim());
  if (sp) return { what: 'AIPlayer speed preset', map: 'ai_speed_preset', args: { preset: Number(sp[1]) } };
  // Hides every popup Window (setup privilege before a screenshot): no game effect.
  if (src === CLOSE_POPUPS) return { what: 'close every popup window', map: 'noop' };
  // Main's camera framed on a point (Camera2D position / zoom and the view transform; AI3): no game effect, and
  // drag_board / click coordinates are board px, so later steps do not depend on it.
  if (CAMERA_FRAME.test(src)) return { what: 'camera framing (view transform only)', map: 'noop' };
  {
    // (Z5) ConsolidateDialog's Unstoppable Destroyer mode picker and FightController's consolidation reads (harness.ts consolidateDialogRead / consolidateModePick).
    const t = src.trim();
    const lbl = /^tree\.root\.get_node\("ConsolidateDialog\/Content\/ModePicker\/ModePickerLabel"\)\.text\.begins_with\("([^"\\]*)"\)$/.exec(t);
    if (lbl) return { what: 'ConsolidateDialog ModePickerLabel', map: 'consolidate_dialog_read', args: { read: 'mode_label_begins', text: lbl[1] } };
    if (/^var ob = tree\.root\.get_node\("ConsolidateDialog\/Content\/ModePicker\/ModeOption"\)\nvar out = \[\]\nfor i in range\(ob\.item_count\):\n\tout\.append\(ob\.get_item_text\(i\)\)\n(?:print\([^\n]*\)\n)?return " \| "\.join\(out\)$/.test(t)) return { what: 'ConsolidateDialog ModeOption items', map: 'consolidate_dialog_read', args: { read: 'mode_items' } };
    if (t === 'str(tree.current_scene.get_node("FightController").consolidate_context_11e.get("mode", ""))') return { what: 'FightController.consolidate_context_11e.mode', map: 'consolidate_dialog_read', args: { read: 'context_mode' } };
    // (AI3) FightController's pile-in drag mode while the PileInDialog is up (harness.ts pileInDialogRead)
    if (t === 'main.fight_controller.pile_in_active') return { what: 'FightController.pile_in_active', map: 'pile_in_dialog_read', args: { read: 'active' } };
    if (t === 'main.fight_controller.consolidate_active') return { what: 'FightController.consolidate_active', map: 'pile_in_dialog_read', args: { read: 'consolidate_active' } };
    if (t === 'main.fight_controller.pile_in_unit_id') return { what: 'FightController.pile_in_unit_id', map: 'pile_in_dialog_read', args: { read: 'unit_id' } };
    const pk = /^main\.fight_controller\.(current_model_positions|get_pile_in_movements\(\))\.has\("([A-Za-z0-9_\-:]+)"\)$/.exec(t);
    if (pk) return { what: `FightController.${pk[1]}.has`, map: 'pile_in_dialog_read', args: { read: pk[1] === 'current_model_positions' ? 'seeded_has' : 'moved_has', key: pk[2] } };
    const pn = /^main\.fight_controller\.get_pile_in_movements\(\)\.size\(\)( > 0)?$/.exec(t);
    if (pn) return { what: 'FightController.get_pile_in_movements().size()', map: 'pile_in_dialog_read', args: { read: pn[1] ? 'moved_any' : 'moved_size' } };
    if (t === 'tree.current_scene.get_node("FightController")._fight_move_base_cap()') return { what: 'FightController._fight_move_base_cap()', map: 'consolidate_dialog_read', args: { read: 'base_cap' } };
    const pick = /^var ob = tree\.root\.get_node\("ConsolidateDialog\/Content\/ModePicker\/ModeOption"\)\nob\.select\((\d+)\)\nob\.item_selected\.emit\(\1\)\nreturn ob\.get_item_text\(ob\.selected\)$/.exec(t);
    if (pick) return { what: `ConsolidateDialog ModeOption pick ${pick[1]}`, map: 'consolidate_mode_pick', args: { index: Number(pick[1]) } };
  }
  if (src === SHOOT_ALL_CONFIRM_NAME) return { what: 'name the Shoot All Remaining ConfirmationDialog OK button', map: 'shoot_all_confirm_name' };
  // (Z5) The open stratagem dialogs' reads (harness.ts windowDialogRead): a window Use button's text, the Use button names,
  // a secondary pick row's absence.
  {
    const body = src.replace(HELPER_PREAMBLE, '').replace(/^var H = load\("res:\/\/tests\/helpers\/[a-z0-9_]+_scen\.gd"\)\n/, '').trim();
    const ut = /^return main\.get_tree\(\)\.root\.get_node\("StratagemDialog\/Content\/StratScroll\/StratList\/(Card_[^/"]+)\/Buttons\/(Use_[^/"]+)"\)\.text(?:\.contains\("([^"\\]*)"\))?$/.exec(body);
    if (ut) return { what: `StratagemDialog ${ut[1]}/${ut[2]}.text`, map: 'window_dialog_read', args: { op: 'use_text', card: ut[1], button: ut[2], ...(ut[3] !== undefined ? { contains: ut[3] } : {}) } };
    const un = /^var dlg = tree\.root\.get_node\("StratagemDialog"\)\nvar ids = \[\]\nfor n in dlg\.find_children\("Use_\*", "", true, false\):\n\tids\.append\(str\(n\.name\)\)\n(?:print\([^\n]*\)\n)?return ids\.has\("(Use_[^"]+)"\) and ids\.size\(\) == (\d+)$/.exec(body);
    if (un) return { what: 'StratagemDialog Use_* button names', map: 'window_dialog_read', args: { op: 'use_names', has: un[1], size: Number(un[2]) } };
    const pk = /^return main\.get_tree\(\)\.root\.get_node_or_null\("(StratagemTargetDialog|StratagemChoiceDialog)\/Content\/((?:Pick|Choice)_[^/"]+)"\) (==|!=) null$/.exec(body);
    if (pk) return { what: `${pk[1]} ${pk[2]} ${pk[3] === '==' ? 'absent' : 'present'}`, map: 'window_dialog_read', args: { op: 'pick_exists', dialog: pk[1], child: pk[2], negate: pk[3] === '!=' } };
  }
  // (Z5) ScenarioRunner._find_unit_token(uid) hidden (null / not visible in tree), after an optional board redraw (harness.ts
  // tokenHidden: Main._recreate_unit_visuals's token rule).
  {
    const body = src.replace(HELPER_PREAMBLE, '').trim();
    const tk = /^(main\._recreate_unit_visuals\(\)\n)?var t = ScenarioRunner\._find_unit_token\("([A-Za-z0-9_\-]+)"\)\nreturn t == null or not t\.is_visible_in_tree\(\)$/.exec(body);
    if (tk) return { what: `ScenarioRunner._find_unit_token(${tk[2]}) hidden`, map: 'token_hidden', args: { unit_id: tk[2], redraw: tk[1] !== undefined } };
  }
  // (Z5) FightSelectionPanel Fight_<uid> unusable (harness.ts fightSelectionRead).
  {
    const fs = /^var n = main\.get_tree\(\)\.root\.get_node_or_null\("Main\/HUD_Right\/VBoxContainer\/FightScrollContainer\/FightPanel\/FightSelectionPanel\/UnitList\/Fight_([A-Za-z0-9_\-]+)"\)\nreturn n == null or not n\.is_visible_in_tree\(\) or n\.disabled$/.exec(src.replace(HELPER_PREAMBLE, '').trim());
    if (fs) return { what: `FightSelectionPanel Fight_${fs[1]} unusable`, map: 'fight_selection_read', args: { unit_id: fs[1] } };
  }
  // (Z5) CommandRerollDialog HeaderLabel text (harness.ts rerollHeaderRead), read whole or as t.contains(...) and ...
  {
    const rh = /^(?:var H = load\("res:\/\/tests\/helpers\/[a-z0-9_]+_scen\.gd"\)\n)?var t: String = tree\.root\.get_node\("CommandRerollDialog"\)\.find_child\("HeaderLabel", true, false\)\.text\n(?:print\([^\n]*\)\n)?return (t|t\.contains\("[^"\\]*"\)(?: and t\.contains\("[^"\\]*"\))*)$/.exec(src.trim());
    if (rh) return { what: 'CommandRerollDialog HeaderLabel', map: 'reroll_header', args: { contains: [...rh[1].matchAll(/t\.contains\("([^"\\]*)"\)/g)].map((m) => m[1]) } };
  }
  // (Z5) SW11eDoctrine_<d> text / disabled read, with the panel scroll and a print (harness.ts swDoctrineRead).
  {
    const sd = /^(?:var H = load\("res:\/\/tests\/helpers\/[a-z0-9_]+_scen\.gd"\)\n)?var b = tree\.root\.(get_node_or_null|get_node)\("Main\/HUD_Right\/VBoxContainer\/CommandScrollContainer\/CommandPanel\/FactionAbilitiesSection\/SW11eDoctrinesBox\/SW11eDoctrine_(assault|devastator|tactical)"\)\n(if b == null:\n\treturn "no button"\n)?(?:tree\.root\.get_node\("Main\/HUD_Right\/VBoxContainer\/CommandScrollContainer"\)\.ensure_control_visible\(b\)\n)?(?:print\([^\n]*\)\n)?return ((?:b\.text\.contains\("[^"\\]*"\)(?: and )?)+)( and (?:not )?b\.disabled)?$/.exec(src.trim());
    if (sd && (sd[1] === 'get_node') === (sd[3] === undefined)) return { what: `SW11eDoctrine_${sd[2]} text/disabled`, map: 'sw_doctrine_read', args: { doctrine: sd[2], guarded: sd[3] !== undefined, contains: [...sd[4].matchAll(/b\.text\.contains\("([^"\\]*)"\)/g)].map((m) => m[1]), ...(sd[5] !== undefined ? { want_disabled: !sd[5].includes('not') } : {}) } };
  }
  // (Z5) Main.refresh_unit_list() then unit_list's item texts joined, checked with contains (harness.ts mainUnitListRead).
  {
    const ul = /^(?:var H = load\("res:\/\/tests\/helpers\/[a-z0-9_]+_scen\.gd"\)\n)?var m = tree\.root\.get_node\("Main"\)\nif m\.has_method\("refresh_unit_list"\):\n\tm\.refresh_unit_list\(\)\nvar ul = m\.unit_list\nvar items = \[\]\nfor i in range\(ul\.get_item_count\(\)\):\n\titems\.append\(ul\.get_item_text\(i\)\)\n(?:print\([^\n]*\)\n)?var s = " \| "\.join\(items\)\nreturn ((?:(?:not )?s\.contains\("[^"\\]*"\)(?: and )?)+)$/.exec(src.trim());
    if (ul) return { what: 'Main.unit_list rows (refresh_unit_list)', map: 'main_unit_list_read', args: { has: [...ul[1].matchAll(/(?<!not )s\.contains\("([^"\\]*)"\)/g)].map((x) => x[1]), lacks: [...ul[1].matchAll(/not s\.contains\("([^"\\]*)"\)/g)].map((x) => x[1]) } };
  }
  // (Z5) DisembarkDialog OK pressed from a script (at /root, else H.dialog_by_script("DisembarkDialog.gd")): harness.ts
  // disembark_dialog_script.
  if (src.replace(HELPER_PREAMBLE, '').trim() === 'var d = tree.root.get_node_or_null("DisembarkDialog")\nif d == null:\n\td = H.dialog_by_script("DisembarkDialog.gd")\nif d == null:\n\treturn "NO DIALOG"\nd.get_ok_button().emit_signal("pressed")\nreturn "ok"' && HELPER_PREAMBLE.test(src)) return { what: 'DisembarkDialog OK (script)', map: 'disembark_dialog_script' };
  // (Z5) FormationsDialog SM grant section (harness.ts formationGrantStep): node presence, a picker's selection, its rows.
  {
    const t = src.trim();
    const FD = 'tree\\.root\\.get_node\\("Main\\/FormationsDialog"\\)\\.find_child\\("(SM11EGrant[A-Za-z0-9_]+)", true, false\\) (==|!=) null';
    if (new RegExp(`^${FD}(?: and ${FD})*$`).test(t)) {
      const clauses = [...t.matchAll(new RegExp(FD, 'g'))].map((m) => ({ name: m[1], present: m[2] === '!=' }));
      return { what: 'FormationsDialog SM grant nodes', map: 'formations_grant', args: { op: 'exists', clauses } };
    }
    const OPT = 'var opt = tree\\.root\\.get_node\\("Main\\/FormationsDialog"\\)\\.find_child\\("SM11EGrantPick_([A-Za-z0-9_]+)", true, false\\)\\n';
    const pick = new RegExp(`^${OPT}for i in range\\(opt\\.item_count\\):\\n\\tif str\\(opt\\.get_item_metadata\\(i\\)\\) == "([A-Za-z0-9_\\-]+)":\\n\\t\\topt\\.select\\(i\\)\\nreturn str\\(opt\\.get_item_metadata\\(opt\\.selected\\)\\)$`).exec(t);
    if (pick) return { what: `FormationsDialog SM11EGrantPick_${pick[1]} select ${pick[2]}`, map: 'formations_grant', args: { op: 'pick', key: pick[1], unit_id: pick[2] } };
    const names = new RegExp(`^${OPT}var names: Array = \\[\\]\\nfor i in range\\(opt\\.item_count\\):\\n\\tnames\\.append\\(str\\(opt\\.get_item_metadata\\(i\\)\\)\\)\\nreturn ((?:(?:not )?"[A-Za-z0-9_\\-]+" in names(?: and )?)+)$`).exec(t);
    if (names) return { what: `FormationsDialog SM11EGrantPick_${names[1]} rows`, map: 'formations_grant', args: { op: 'names', key: names[1], has: [...names[2].matchAll(/(?<!not )"([^"]+)" in names/g)].map((m) => m[1]), lacks: [...names[2].matchAll(/not "([^"]+)" in names/g)].map((m) => m[1]) } };
  }
  // (Z5) "%s,%s" % [str(GameState.unit_has_scout(u)), str(GameState.get_scout_distance(u))]: the float prints as Godot's
  // str(float) ("6.0"), which the interpreter's JS number form cannot (harness.ts scout_read).
  {
    const sr = /^"%s,%s" % \[str\(GameState\.unit_has_scout\("([A-Za-z0-9_\-]+)"\)\), str\(GameState\.get_scout_distance\("\1"\)\)\]$/.exec(src.trim());
    if (sr) return { what: `GameState.unit_has_scout / get_scout_distance(${sr[1]})`, map: 'scout_read', args: { unit_id: sr[1] } };
  }
  const wur = WINDOW_USE_RENAME.exec(src);
  if (wur) return { what: `rename StratagemDialog Use_${wur[1]}_<window unit> to ${wur[2]}`, map: 'window_use_rename', args: { sid: wur[1], alias: wur[2] } };
  const asr = AUTO_SHOOT_READS[src.trim()];
  if (asr !== undefined) return { what: `ShootingController Shoot All Remaining read (${asr})`, map: 'auto_shoot_read', args: { read: asr } };
  const spd = S_PANEL_USE_DIRECT.exec(src);
  if (spd) return { what: `Main._on_stratagem_panel_use_requested("${spd[2]}")`, map: 's_panel_use_direct', args: { cp_player: Number(spd[1]), sid: spd[2] } };
  const tk = AI_TAKEOVER.exec(src);
  if (tk && tk[2] === tk[1] && Number(tk[3]) === 3 - Number(tk[1])) return { what: `AI takes over player ${tk[1]} (disconnect, continue single-player)`, map: 'ai_takeover', args: { player: Number(tk[1]), returns: true } };
  const ec = END_CONSOLIDATION_IF.exec(src);
  if (ec) return { what: `End Consolidation if player ${ec[1]} consolidates`, map: 'end_consolidation_if', args: { player: Number(ec[1]), returns: true } };
  const rc = rollCallRead(src);
  if (rc) return { what: `BattleShockSequenceDialog read (${String(rc.path ?? rc.read)})`, map: 'roll_call_read', args: rc };
  const dt = DICE_TRAY_LABEL.exec(src);
  if (dt) return { what: `DiceRollVisual header of the last ${dt[1]} roll`, map: 'dice_tray_label', args: { context: dt[1], ends_with: dt[2] } };
  if (src === GAME_LOG_DICE_TAB) return { what: 'GameLogPanel: show the Dice Log tab', map: 'game_log_tab', args: { tab: 'dice', returns: true } };
  const sg = suggestionRead(src);
  if (sg) return { what: `AI suggestion card read (${String(sg.read)})`, map: 'suggest_read', args: sg };
  // (Z5) a bare `var main = tree.current_scene` header line (no helper load) as well
  const fd = fightDockScript(src.replace(HELPER_PREAMBLE, '').replace(/^var main = tree\.current_scene\n/, ''));
  if (fd) return { what: `FightResolutionDock ${String(fd.op)}`, map: 'fight_dock', args: fd };
  const dk = DOCK_SCRIPTS[src.replace(HELPER_PREAMBLE, '')];
  if (dk) return { what: `ShootingResolutionDock ${String(dk.op)}`, map: 'shooting_dock', args: dk };
  const pe = PHASE_END_SCRIPTS[src.replace(HELPER_PREAMBLE, '')];
  if (pe) return { what: `phase-end prompt (${pe.map})`, map: pe.map, args: pe.args };
  // CommandController._refresh_ui (a panel rebuild): Main creates the controller only for the Command phase.
  if (src === 'var cc = tree.current_scene.get_node_or_null("CommandController")\nif cc == null:\n\treturn "NO_CONTROLLER"\ncc._refresh_ui()\nreturn true') return { what: 'CommandController._refresh_ui', map: 'command_controller_refresh' };
  // ChargeController's panel reads (Z2, harness.ts chargePanel): its unit / target lists, the selected targets, the
  // active charger; a list scroll (the row click below it needs the row on screen) changes nothing here.
  {
    const t = src.replace(/\s+$/, '');
    const CC = 'var cc = tree\\.root\\.get_node\\("Main"\\)\\.charge_controller\\n';
    const list = new RegExp(`^(?:var H = load\\("res://tests/helpers/[a-z0-9_]+_scen\\.gd"\\)\\nH\\.frame\\([^\\n]*\\)\\n)?${CC}(?:if cc\\.has_method\\("_refresh_unit_list"\\):\\n\\tcc\\._refresh_unit_list\\(\\)\\n)?var out = \\[\\]\\nfor i in range\\(cc\\.(unit_selector|target_list)\\.get_item_count\\(\\)\\):\\n\\tout\\.append\\(str\\(cc\\.\\1\\.get_item_metadata\\(i\\)\\)\\)\\n(?:print\\([^\\n]*\\)\\n)?return (?:",".join\\(out\\)|out\\.find\\("([^"]+)"\\)( >= 0)?)$`).exec(t);
    // the rows joined, or out.find("<id>") (its row index, -1) / out.find("<id>") >= 0
    if (list) return { what: `ChargeController.${list[1]} rows`, map: 'charge_panel', args: { op: list[1] === 'unit_selector' ? 'read_units' : 'read_targets', ...(list[2] !== undefined ? { find: list[2], bool: list[3] !== undefined } : {}) } };
    if (new RegExp(`^${CC}var out = \\[\\]\\nfor i in cc\\.target_list\\.get_selected_items\\(\\):\\n\\tout\\.append\\(str\\(cc\\.target_list\\.get_item_metadata\\(i\\)\\)\\)\\n(?:print\\([^\\n]*\\)\\n)?return ",".join\\(out\\)$`).test(t)) return { what: 'ChargeController.target_list selected rows', map: 'charge_panel', args: { op: 'read_selected' } };
    if (new RegExp(`^${CC}(?:var r = cc\\.unit_selector\\.get_item_rect\\(\\d+\\)\\ncc\\.unit_selector\\.get_v_scroll_bar\\(\\)\\.value = maxf\\(0\\.0, r\\.position\\.y - 4\\.0\\)|var sb = cc\\.unit_selector\\.get_v_scroll_bar\\(\\)\\nsb\\.value = \\d+(?:\\.\\d+)?)\\nreturn true$`).test(t)) return { what: 'ChargeController.unit_selector scroll', map: 'charge_panel', args: { op: 'scroll', returns: true } };
    // (Z5) A unit_selector row picked by its unit id (select + item_selected.emit: ChargeController._on_unit_selected).
    const sel = new RegExp(`^${CC}var idx = -1\\nfor i in range\\(cc\\.unit_selector\\.get_item_count\\(\\)\\):\\n\\tif str\\(cc\\.unit_selector\\.get_item_metadata\\(i\\)\\) == "([A-Za-z0-9_\\-]+)":\\n\\t\\tidx = i\\ncc\\.unit_selector\\.select\\(idx\\)\\ncc\\.unit_selector\\.item_selected\\.emit\\(idx\\)\\nreturn idx$`).exec(t);
    if (sel) return { what: `ChargeController.unit_selector pick ${sel[1]}`, map: 'charge_panel', args: { op: 'unit_pick_id', unit_id: sel[1] } };
    // One unit_selector row's metadata (its unit id) by index (AI3).
    const meta = /^str\(main\.charge_controller\.unit_selector\.get_item_metadata\((\d+)\)\)$/.exec(t);
    if (meta) return { what: `ChargeController.unit_selector row ${meta[1]} metadata`, map: 'charge_panel', args: { op: 'read_unit_meta', index: Number(meta[1]) } };
    // (Z1) the rolled charge as the phase holds it (pending_charges[uid]: distance / targets) and the controller awaiting
    // movement (ork11e_stomping_juggernaut_charge); "FAILED_CHARGE:<pc>" when no distance was kept.
    const pend = /^var ph = PhaseManager\.get_current_phase_instance\(\)\nvar pc = ph\.pending_charges\.get\("([A-Z0-9_\-]+)", \{\}\)\nvar cc = tree\.root\.get_node\("Main"\)\.charge_controller\n(?:print\([^\n]*\)\n)?if not pc\.has\("distance"\):\n\treturn "FAILED_CHARGE:" \+ str\(pc\)\nreturn int\(pc\["distance"\]\) == (\d+) and pc\.get\("targets", \[\]\) == \[((?:"[A-Z0-9_\-]+"(?:, )?)+)\] and cc\.awaiting_movement$/.exec(t);
    if (pend) return { what: `ChargePhase.pending_charges[${pend[1]}] + ChargeController.awaiting_movement`, map: 'charge_panel', args: { op: 'pending_check', unit_id: pend[1], distance: Number(pend[2]), targets: [...pend[3].matchAll(/"([^"]+)"/g)].map((m) => m[1]) } };
    // (Z1) the Roll Charge button usable: always visible in the Charge phase, enabled = awaiting_roll (ChargeController._update_button_states :1386)
    if (t === 'main.charge_controller.roll_button.visible and not main.charge_controller.roll_button.disabled') return { what: 'ChargeController.roll_button usable', map: 'charge_panel', args: { op: 'read_can_roll' } };
    // (Z5) the ChargeUnitSelector scrolled to its end (the panel's scroll bar; nothing in the game).
    if (t === 'var ul = tree.root.get_node("Main/HUD_Right/VBoxContainer/ChargeScrollContainer/ChargePanel/ChargeUnitSelector")\nul.get_v_scroll_bar().value = ul.get_v_scroll_bar().max_value\nreturn true') return { what: 'ChargeUnitSelector scroll', map: 'charge_panel', args: { op: 'scroll', returns: true } };
    const ta = t.replace(/^var main = tree\.current_scene\nreturn /, '');
    if (ta === 'main.charge_controller.active_unit_id' || ta === 'str(main.charge_controller.active_unit_id)') return { what: 'ChargeController.active_unit_id', map: 'charge_panel', args: { op: 'read_active' } };
    // (AI3) the controller's script surface, by either node path: set() of its plain vars (active_unit_id,
    // selected_targets, charge_distance; dragging_model only matters mid-drag), _on_unit_selected(i) (out of range does
    // nothing), unit_selector.select(i) (ItemList.select emits nothing), target_list.select(i) + _on_target_selected(i)
    // (the list's selection, then the resync), the Declare / Roll handlers, and reads of its state and lists.
    const CCX = String.raw`(?:main\.charge_controller|main\.get_node\("ChargeController"\))`;
    const ID = String.raw`"([A-Za-z0-9_\-]+)"`;
    const IDS = String.raw`\[((?:"[A-Za-z0-9_\-]+"(?:, )?)*)\]`;
    const KEY = String.raw`"([A-Za-z0-9_\-:]+)"`; // a models_to_move key ("m1", "<char unit>:m1")
    const ids = (x: string) => [...x.matchAll(/"([^"]+)"/g)].map((m) => m[1]);
    const cc = (re: string) => new RegExp(`^${re.replaceAll('CCX', CCX)}$`).exec(t);
    const panel = (what: string, args: Record<string, unknown>) => ({ what: `ChargeController.${what}`, map: 'charge_panel', args });
    let m: RegExpExecArray | null;
    if ((m = cc(`CCX\\.set\\("active_unit_id", ${ID}\\)`))) return panel('active_unit_id =', { op: 'set_active', unit_id: m[1] });
    if ((m = cc(`CCX\\.set\\("selected_targets", ${IDS}\\)`))) return panel('selected_targets =', { op: 'set_selected', targets: ids(m[1]) });
    if ((m = cc(`CCX\\.set\\("charge_distance", (\\d+)\\)`))) return panel('charge_distance =', { op: 'set_distance', value: Number(m[1]) });
    if (cc(`CCX\\.set\\("dragging_model", null\\)`)) return panel('dragging_model = null', { op: 'scroll', returns: null });
    if (cc(`CCX\\.unit_selector\\.select\\(\\d+\\)`)) return panel('unit_selector.select (no signal)', { op: 'scroll', returns: null });
    if ((m = cc(`CCX\\._on_unit_selected\\((\\d+)\\)`))) return panel('_on_unit_selected', { op: 'unit_call', index: Number(m[1]) });
    if ((m = cc(`CCX\\._on_unit_selected\\(CCX\\.get_displayed_charge_unit_ids\\(\\)\\.find\\(${ID}\\)\\)`))) return panel('_on_unit_selected', { op: 'unit_call', find: m[1] });
    if ((m = cc(`CCX\\.target_list\\.select\\((\\d+)\\)`))) return panel('target_list.select', { op: 'target_list_select', index: Number(m[1]) });
    if ((m = cc(`CCX\\._on_target_selected\\((\\d+)\\)`))) return panel('_on_target_selected', { op: 'target_sync', index: Number(m[1]) });
    if (cc(`CCX\\._on_declare_charge_pressed\\(\\)`)) return panel('_on_declare_charge_pressed', { op: 'declare' });
    if (cc(`CCX\\._on_roll_charge_pressed\\(\\)`)) return panel('_on_roll_charge_pressed', { op: 'roll' });
    if ((m = cc(`CCX\\.(awaiting_movement|awaiting_roll|charge_distance)`))) return panel(m[1], { op: 'read', field: m[1] });
    if ((m = cc(`CCX\\.(eligible_targets|selected_targets|models_to_move|selected_models)\\.size\\(\\)`))) return panel(`${m[1]}.size()`, { op: 'read', field: `${m[1]}_size` });
    if (cc(`CCX\\.models_to_move\\.is_empty\\(\\)`)) return panel('models_to_move.is_empty()', { op: 'read', field: 'models_to_move_empty' });
    if ((m = cc(`CCX\\.models_to_move\\.has\\(${KEY}\\)`))) return panel('models_to_move.has', { op: 'read', field: 'models_to_move_has', key: m[1] });
    if ((m = cc(`CCX\\.selected_targets == ${IDS}`))) return panel('selected_targets ==', { op: 'read', field: 'selected_eq', targets: ids(m[1]) });
    if ((m = cc(`str\\(CCX\\.selected_targets\\[(\\d+)\\]\\)`))) return panel('selected_targets[i]', { op: 'read', field: 'selected_at', index: Number(m[1]) });
    if (cc(`CCX\\.target_list\\.get_item_count\\(\\)`)) return panel('target_list.get_item_count()', { op: 'read', field: 'target_count' });
    if (cc(`CCX\\.unit_selector\\.(?:get_item_count\\(\\)|item_count)`)) return panel('unit_selector.get_item_count()', { op: 'read', field: 'unit_count' });
    if ((m = cc(`CCX\\.target_list\\.get_item_metadata\\((\\d+)\\)`))) return panel('target_list.get_item_metadata', { op: 'read', field: 'target_meta', index: Number(m[1]) });
    if ((m = cc(`CCX\\.target_list\\.is_selected\\((\\d+)\\)`))) return panel('target_list.is_selected', { op: 'read', field: 'target_is_selected', index: Number(m[1]) });
    if ((m = cc(`CCX\\.unit_selector\\.get_item_metadata\\((\\d+)\\)`))) return panel('unit_selector.get_item_metadata', { op: 'read_unit_meta', index: Number(m[1]) });
    if ((m = cc(`CCX\\.get_displayed_charge_unit_ids\\(\\)\\.has\\(${ID}\\)`))) return panel('get_displayed_charge_unit_ids().has', { op: 'read_units', find: m[1], bool: true });
    if ((m = cc(`${ID} in CCX\\.selected_targets`))) return panel('selected_targets has', { op: 'read', field: 'selected_has', key: m[1] });
    if ((m = cc(`CCX\\.(confirm_button|auto_path_charge_button|undo_charge_model_button)\\.visible`))) return panel(`${m[1]}.visible`, { op: 'read', field: `${m[1]}_visible` });
    if (cc(`CCX\\.moved_models\\.size\\(\\)`)) return panel('moved_models.size()', { op: 'read', field: 'moved_size' });
    if ((m = cc(`CCX\\.moved_models\\.has\\(${KEY}\\)`))) return panel('moved_models.has', { op: 'read', field: 'moved_has', key: m[1] });
    if ((m = cc(`CCX\\.(has_unconfirmed_charge_move|is_charge_move_in_progress)\\(\\)`))) return panel(`${m[1]}()`, { op: 'read', field: m[1] });
    if (cc(`CCX\\._update_button_states\\(\\)`)) return panel('_update_button_states (the buttons follow the state)', { op: 'scroll', returns: null });
    if (t === 'is_instance_valid(main.charge_controller)') return panel('is_instance_valid', { op: 'read', field: 'valid' });
  }
  // (AI3) Main's Scout-phase controller (harness.ts scoutMain): the selection, its fields, the drag release, Confirm.
  {
    const M = "(?:Main|main|get_node\\('/root/Main'\\))";
    const t = src.trim();
    let m: RegExpExecArray | null;
    if ((m = new RegExp(`^${M}\\._on_unit_stats_panel_unit_selected\\(['"]([A-Za-z0-9_]+)['"], *false\\)$`).exec(t))) return { what: `Main scout select ${m[1]}`, map: 'scout_main', args: { op: 'select', unit_id: m[1] } };
    if (new RegExp(`^(?:str\\()?${M}\\._scout_active_unit_id\\)?$`).test(t)) return { what: 'Main._scout_active_unit_id', map: 'scout_main', args: { op: 'read_active' } };
    if ((m = new RegExp(`^${M}\\.set\\(['"](_scout_active_unit_id|_scout_dragging_model|_scout_drag_model_id|_scout_drag_start_pos|_scout_move_distance)['"], *(.+)\\)$`).exec(t))) {
      const raw = m[2].trim();
      let value: unknown;
      const vec2 = /^Vector2\((-?[0-9.]+), *(-?[0-9.]+)\)$/.exec(raw);
      if (vec2) value = { x: Number(vec2[1]), y: Number(vec2[2]) };
      else if (raw === 'true' || raw === 'false') value = raw === 'true';
      else if (/^-?[0-9.]+$/.test(raw)) value = Number(raw);
      else if (/^(['"])([^'"]*)\1$/.test(raw)) value = raw.slice(1, -1);
      if (value !== undefined) return { what: `Main.set(${m[1]})`, map: 'scout_main', args: { op: 'set', field: m[1], value } };
    }
    if ((m = new RegExp(`^${M}\\._scout_handle_mouse_(motion|release)\\(get_node\\('/root/Main/BoardRoot'\\)\\.transform \\* Vector2\\((-?[0-9.]+), *(-?[0-9.]+)\\)\\)$`).exec(t))) return { what: `Main._scout_handle_mouse_${m[1]}`, map: 'scout_main', args: { op: m[1], x: Number(m[2]), y: Number(m[3]) } };
    if (new RegExp(`^${M}\\._on_scout_confirm_pressed\\(\\)$`).test(t)) return { what: 'Main._on_scout_confirm_pressed', map: 'scout_main', args: { op: 'confirm' } };
    if (new RegExp(`^${M}\\._setup_scout_unit_card_buttons\\(['"][A-Za-z0-9_]+['"]\\)$`).test(t)) return { what: 'Main._setup_scout_unit_card_buttons (the card buttons)', map: 'noop' };
    if (new RegExp(`^${M}\\._on_phase_action_pressed\\(\\)$`).test(t)) return { what: 'Main._on_phase_action_pressed', map: 'phase_action' };
  }
  // The phase controllers' own selection, as the harness models it (harness.ts controllerRead).
  if (src === 'main.movement_controller.active_unit_id' || src === 'str(main.movement_controller.active_unit_id)') return { what: 'MovementController.active_unit_id', map: 'controller_read', args: { read: 'move_active' } };
  if (src === 'str(main.movement_controller.active_unit_id) != ""') return { what: 'MovementController.active_unit_id != ""', map: 'controller_read', args: { read: 'move_active_set' } };
  // MovementController.move_cap_inches / move_cap_label.text, as _on_unit_move_begun sets them (harness.ts moveTrack).
  if (src === 'main.movement_controller.move_cap_inches') return { what: 'MovementController.move_cap_inches', map: 'controller_read', args: { read: 'move_cap' } };
  const capLabel = /^main\.movement_controller\.move_cap_label\.text\.begins_with\("([^"\\]*)"\)$/.exec(src);
  if (capLabel) return { what: 'MovementController.move_cap_label.text.begins_with', map: 'controller_read', args: { read: 'move_cap_label_begins', prefix: capLabel[1] } };
  if (src === 'PhaseManager.get_current_phase_instance().active_shooter_id != "" and PhaseManager.get_current_phase_instance().active_shooter_id == main.shooting_controller.active_shooter_id') return { what: 'ShootingController.active_shooter_id agrees with the phase', map: 'controller_read', args: { read: 'shooter_agrees' } };
  // CommandRerollDialog Keep Roll found by name (the dialog must be open: [0] of nothing errors).
  if (src === 'get_tree().root.find_children("KeepRollButton", "", true, false)[0].emit_signal("pressed")') return { what: 'CommandRerollDialog Keep Roll', map: 'keep_roll' };
  if (REDRAW_ONLY.has(src) || /^main\.update_unit_visuals\("[A-Za-z0-9_]+"\)$/.test(src)) return { what: 'redraw only', map: 'noop' };
  // EpicChallengeDialog._on_decline_pressed -> FightController._on_epic_challenge_declined: DECLINE_EPIC_CHALLENGE.
  const e = EPIC_DECLINES[src];
  if (e) return { what: 'EpicChallengeDialog Decline', map: 'decline_epic_challenge', args: { returns: e } };
  return null;
}

/**
 * Method names that change something when a UI script calls them (a UI script with an expectation is only dropped when it
 * calls none). A verb matches as a whole word of the snake_case name (`select`, `select_unit`; not `selected`, `active_unit_id`,
 * `player`); the `set_` / `end_` / `on_` / `_handle` forms are prefixes.
 */
const MUTATOR = /^_?(?:(?:set_|end_|do_|on_|_on_|_handle)|(?:select|click|confirm|activate|press|emit|apply|start|begin|toggle|open|close|execute|dispatch|place|move|drag|show|hide|clear|reset|refresh|configure|load|queue|add|remove|use|decline|accept|cancel|commit|undo|handle|request|trigger|submit|finish|grab|warp|simulate|call|transition|enter|exit|advance|skip|roll|resolve|assign|perform|choose|pick|route|send|spend|deal|kill|destroy|heal|damage|play|act|take|make|give|grant|spawn|deploy|redeploy|embark|disembark|attach|detach|charge|fight|shoot|fire|merge|erase|append|push_back|push_front|pop_back|pop_front|insert|resize|fill|sort|shuffle|reverse)(?:_|$))/;

export type StepClass = 'engine' | 'neutral' | 'ui_read' | 'mapped' | 'cut';

export interface ClassifiedStep { index: number; cls: StepClass; why?: string; map?: string; args?: { [k: string]: unknown } }

export function classifyStep(s: ScenarioStep): ClassifiedStep & { index: -1 } {
  const r = (cls: StepClass, why?: string, map?: string, args?: { [k: string]: unknown }) => ({ index: -1 as const, cls, why, map, args });
  if (NEUTRAL.has(s.act)) return r('neutral');
  if (ENGINE_ACTS.has(s.act)) return r('engine');
  // expect_node_visible /root/DisembarkDialog (AI3): the emulated dialog's visibility (harness.ts disembarkDialogStep).
  if (s.act === 'expect_node_visible' && s.node === '/root/DisembarkDialog') return r('mapped', 'expect_node_visible /root/DisembarkDialog', 'disembark_dialog_visible');
  // (Z4) expect_node_visible /root/Main/DatasheetModal: the emulated modal is open (harness.ts datasheetStep).
  if (s.act === 'expect_node_visible' && s.node === '/root/Main/DatasheetModal') return r('mapped', 'expect_node_visible /root/Main/DatasheetModal', 'datasheet', { op: 'visible' });
  if (UI_READ_ACTS.has(s.act)) return r('ui_read', s.act);
  // The DisembarkDialog's own buttons by their text (ConfirmationDialog OK "Disembark" / Cancel "Stay Embarked"; AI3).
  if (s.act === 'click_node' && !s.node && s.button_text === 'Disembark') return r('mapped', 'click_node "Disembark" (DisembarkDialog OK)', 'disembark_dialog_ok');
  if (s.act === 'click_node' && !s.node && s.button_text === 'Stay Embarked') return r('mapped', 'click_node "Stay Embarked" (DisembarkDialog Cancel)', 'disembark_dialog_cancel');
  // A Movement-phase reinforcement placement (AI3): DeploymentController's board click and the UnitCard Confirm
  // (harness.ts boardClick / unitCardConfirm; unsupported at run time outside such a placement).
  if (s.act === 'click_board_at') return r('mapped', 'click_board_at (reinforcement placement)', 'board_click', { x: s.x, y: s.y, shift: !!s.shift });
  if (s.act === 'click_node' && s.node === '/root/Main/HUD_Right/VBoxContainer/UnitCard/ButtonContainer/ConfirmButton') return r('mapped', 'UnitCard ConfirmButton', 'unit_card_confirm');
  // MovementController's panel (Section3 mode radios + Confirm Movement Mode, Section4 End This Unit's Move), by text or path.
  {
    const MP = '/root/Main/HUD_Right/VBoxContainer/MovementScrollContainer/MovementPanel/';
    const byText: { [t: string]: string } = { 'Normal Move': 'normal', Advance: 'advance', 'Fall Back': 'fall_back', 'Remain Still': 'remain', 'Confirm Movement Mode': 'confirm_mode', "End This Unit's Move": 'end_move' };
    const byNode: { [n: string]: string } = {
      [`${MP}Section3_ModeSelection/ModeButtons/NormalRadio`]: 'normal', [`${MP}Section3_ModeSelection/ModeButtons/AdvanceRadio`]: 'advance',
      [`${MP}Section3_ModeSelection/ModeButtons/FallBackRadio`]: 'fall_back', [`${MP}Section3_ModeSelection/ModeButtons/StationaryRadio`]: 'remain',
      [`${MP}Section3_ModeSelection/ConfirmModeButton`]: 'confirm_mode', [`${MP}Section4_Actions/ActionButtons/ConfirmMoveButton`]: 'end_move',
    };
    const which = s.act === 'click_node' ? (s.node ? byNode[String(s.node)] : byText[String(s.button_text ?? '')]) : undefined;
    if (which) return r('mapped', `MovementController ${which}`, 'move_panel', { button: which });
  }
  // ChargeController's panel (Z2): the UNITS THAT CAN CHARGE / ELIGIBLE TARGETS rows, Declare Charge, Roll Charge,
  // Snap to Contact, Confirm Charge Moves (harness.ts chargePanel / chargeConfirm).
  {
    const CP = '/root/Main/HUD_Right/VBoxContainer/ChargeScrollContainer/ChargePanel/';
    if (s.act === 'click_item_list' && s.node === '/root/Main/HUD_Right/VBoxContainer/MovementScrollContainer/MovementPanel/Section1_UnitList/MovementUnitList' && !s.empty && !s.ctrl) return r('mapped', 'MovementUnitList row', 'movement_list_select', { index: s.index });
    if (s.act === 'click_item_list' && s.node === `${CP}ChargeUnitSelector` && !s.empty) return r('mapped', 'ChargeUnitSelector row', 'charge_panel', { op: 'unit_row', index: s.index });
    if (s.act === 'click_item_list' && s.node === `${CP}ChargeTargetList` && !s.empty) return r('mapped', 'ChargeTargetList row', 'charge_panel', { op: 'target_row', index: s.index, ctrl: !!s.ctrl || !!s.ctrl_via_key }); // ctrl_via_key: Input.is_key_pressed(KEY_CTRL) (_on_target_list_gui_input)
    if (s.act === 'click_node' && s.node === `${CP}ChargeActionButtons/MainButtons/DeclareChargeButton`) return r('mapped', 'DeclareChargeButton', 'charge_panel', { op: 'declare' });
    if (s.act === 'click_node' && s.node === `${CP}ChargeActionButtons/MainButtons/RollChargeButton`) return r('mapped', 'RollChargeButton', 'charge_panel', { op: 'roll' });
    if (s.act === 'click_node' && s.node === `${CP}ChargeActionButtons/ConfirmRow/SnapToContactButton`) return r('mapped', 'SnapToContactButton', 'charge_panel', { op: 'snap' });
    if (s.act === 'click_node' && s.node === `${CP}ChargeActionButtons/ConfirmRow/ConfirmChargeButton`) return r('mapped', 'ConfirmChargeButton', 'charge_panel', { op: 'confirm' });
  }
  // MissionDiscardDialog's skip button (Main._show_mission_discard_dialog, Scoring's End Turn with a discardable /
  // pending secondary): "End Turn Without Discarding". (Its "End Turn" label, with a card to score, is not mapped: the
  // phase button reads the same.)
  if (s.act === 'click_node' && !s.node && String(s.button_text ?? '') === 'End Turn Without Discarding') return r('mapped', 'MissionDiscardDialog skip', 'mission_discard_skip');
  // click_node {button_text: "End X Phase"} (ScenarioRunner._find_visible_button_by_text): the End-Phase confirm's OK
  // (its ok_button_text is the phase action's bare label) or ShootingPhaseSummaryDialog's "End Shooting Phase".
  if (s.act === 'click_node' && !s.node && /^End [A-Z][a-z]+ Phase$/.test(String(s.button_text ?? ''))) return r('mapped', `click_node "${String(s.button_text)}"`, 'phase_end_text', { text: s.button_text });
  // ... and the bare labels Main._get_phase_action_label gives the other phases (End Redeployment, End Deployment, End Scout
  // Moves, End Turn): the same confirm's OK.
  if (s.act === 'click_node' && !s.node && ['End Redeployment', 'End Deployment', 'End Scout Moves', 'End Turn'].includes(String(s.button_text ?? ''))) return r('mapped', `click_node "${String(s.button_text)}"`, 'phase_end_text', { text: s.button_text });
  // click_node {button_text: "[Enter] <label>"}: Main's PhaseActionButton by its text (the KBM shortcut prefix + the
  // phase action's label, Main._get_phase_button_text): harness.ts phase_action_text.
  if (s.act === 'click_node' && !s.node && /^\[Enter\] \S/.test(String(s.button_text ?? ''))) return r('mapped', `click_node "${String(s.button_text)}"`, 'phase_action_text', { text: s.button_text });
  // click_node {button_text: "End Pile In (Player N)" / "End Consolidation (Player N)"}: the FightPanel step's end button
  // (FightController sets that text: _on_end_pile_in_button_pressed / _on_end_consolidation_button_pressed).
  if (s.act === 'click_node' && !s.node && /^End Pile In \(Player [12]\)$/.test(String(s.button_text ?? ''))) return r('mapped', `click_node "${String(s.button_text)}"`, 'end_pile_in');
  if (s.act === 'click_node' && !s.node && /^End Consolidation \(Player [12]\)$/.test(String(s.button_text ?? ''))) return r('mapped', `click_node "${String(s.button_text)}"`, 'end_consolidation');
  // click_node {button_text: "Confirm Move" / "Confirm Fall Back"}: the SweepingAdvanceDialog's confirm (harness.ts
  // sweepingConfirmText; any other "Confirm Move" button stays unmodelled at run time)
  if (s.act === 'click_node' && !s.node && (s.button_text === 'Confirm Move' || s.button_text === 'Confirm Fall Back')) return r('mapped', `click_node "${String(s.button_text)}"`, 'sweeping_confirm_text', { text: s.button_text });
  // click_node {button_text: "Fast Roll ⏩" / "Fast Roll All ⏩"}: the resolution dock's DockFastButton by its text
  // (ShootingResolutionDock._on_fast_pressed; harness.ts dockFastText).
  if (s.act === 'click_node' && !s.node && (s.button_text === 'Fast Roll ⏩' || s.button_text === 'Fast Roll All ⏩')) return r('mapped', `click_node "${String(s.button_text)}"`, 'dock_fast_text', { text: s.button_text });
  // click_node {button_text: "Confirm (N weapons[, M unassigned])"}: the ShootingPanel's Confirm Targets by its label
  // (ShootingController._update_ui_state; harness.ts confirmTargetsText)
  if (s.act === 'click_node' && !s.node && /^Confirm \(\d+ weapons(, \d+ unassigned)?\)$/.test(String(s.button_text ?? ''))) return r('mapped', `click_node "${String(s.button_text)}"`, 'confirm_targets_text', { text: s.button_text });
  // click_node {button_text: the dock's primary label} (ShootingResolutionDock primary_button by its text; harness.ts dockPrimaryText)
  if (s.act === 'click_node' && !s.node && ['Roll to Hit ▶', 'Roll to Wound ▶', 'Continue to Saving Throws ▶', 'Next Weapon ▶', 'Complete Shooting'].includes(String(s.button_text ?? ''))) return r('mapped', `click_node "${String(s.button_text)}"`, 'dock_primary_text', { text: s.button_text });
  // (Z5) click_node {button_text: "Decline"}: the one visible dialog whose Decline button reads so (harness.ts declineText).
  if (s.act === 'click_node' && !s.node && s.button_text === 'Decline') return r('mapped', 'click_node "Decline"', 'decline_text');
  // (Z5) click_node {button_text: "Apply"}: FormationsDialog's first SM grant row Apply (harness.ts formationGrantStep; any
  // other "Apply" is unsupported at run time).
  if (s.act === 'click_node' && !s.node && s.button_text === 'Apply') return r('mapped', 'click_node "Apply"', 'formations_grant', { op: 'apply_first' });
  if (s.act === 'click_if_visible' || s.act === 'click_node') {
    const m = MAPPED_CLICKS[String(s.node ?? '')] ?? windowDialogClick(String(s.node ?? ''));
    if (m) return r('mapped', String(s.node), m);
    if (s.act === 'click_node') return r('cut', s.act);
    return r('cut', `click_if_visible ${s.node}`);
  }
  // Main's K hotkey (ai_suggestion -> _on_ai_suggestion_pressed) and Escape on the open suggestion card (harness.ts suggestStep).
  if (s.act === 'simulate_key' && !s.ctrl && !s.shift && !s.alt && (s.keycode === 'K' || s.keycode === 'Escape')) return r('mapped', `simulate_key ${String(s.keycode)}`, s.keycode === 'K' ? 'key_suggest' : 'key_escape');
  // (Z5) N: in the Shooting phase ShootingController's shoot_skip_unit (_keyboard_skip_unit: SKIP_UNIT for the active
  // shooter); elsewhere Main's toggle_unit_labels (a view toggle). harness.ts keyShootSkip.
  if (s.act === 'simulate_key' && !s.ctrl && !s.shift && !s.alt && s.keycode === 'N') return r('mapped', 'simulate_key N', 'key_shoot_skip');
  // MovementController select_all (KeybindingManager default Ctrl+A -> _select_all_unit_models) and ScenarioRunner
  // drag_board (a real press / motion / release in board px, read by the phase's controller): harness.ts selectAllModels /
  // dragBoard (Z2: the MovementController group drag; other branches stop the run as unsupported).
  if (s.act === 'simulate_key' && s.ctrl && !s.shift && !s.alt && String(s.keycode ?? '').toUpperCase() === 'A') return r('mapped', 'simulate_key Ctrl+A (select_all)', 'select_all_models');
  if (s.act === 'drag_board') return r('mapped', 'drag_board', 'drag_board_controller', { from_x: s.from_x, from_y: s.from_y, to_x: s.to_x, to_y: s.to_y, shift: !!s.shift, keys: s.keys ?? null });
  // ScenarioRunner._do_click_unit: a left click on the unit's token, read by the phase's controller (harness.ts clickUnit).
  if (s.act === 'click_unit') return r('mapped', `click_unit ${String(s.unit_id ?? '')}`, 'click_unit_board', { unit_id: s.unit_id, ctrl: !!s.ctrl, shift: !!s.shift });
  // ResourceLoader.load(path) is load(path) (Z1): a script reaching ResourceLoader only through .load( classifies as its load() form.
  if ((s.act === 'execute_script' || s.act === 'wait_for_script') && /\bResourceLoader\.load\(/.test(String(s.script ?? '')) && !/\bResourceLoader\b(?!\.load\()/.test(String(s.script ?? ''))) {
    return classifyStep({ ...s, script: String(s.script).replace(/\bResourceLoader\.load\(/g, 'load(') });
  }
  // ScenarioRunner.event_log_count_containing "at least N" checks (Z1): the harness's Game Log is a subset of Godot's.
  {
    const ev = eventLogClauses(s);
    if (ev) return r('mapped', `ScenarioRunner.event_log_count_containing (${ev.clauses.map((c) => c.needle).join(', ')})`, 'event_log_count', { ...ev, wait: s.act === 'wait_for_script', ...(s.timeout_s !== undefined ? { timeout_s: s.timeout_s } : {}), ...(s.poll_s !== undefined ? { poll_s: s.poll_s } : {}) });
  }
  // X.ensure_control_visible(X/<child>) with no expectation (Z1): a ScrollContainer scroll, no game effect.
  if (s.act === 'execute_script' && !hasExpectation(s) && ENSURE_VISIBLE.test(String(s.script ?? '').trim())) return r('mapped', 'ScrollContainer.ensure_control_visible (scroll only)', 'noop');
  if (s.act === 'execute_script' || s.act === 'wait_for_script') {
    const known = knownScript(String(s.script ?? ''));
    if (known) return r('mapped', `known UI script: ${known.what}`, known.map, known.args);
  }
  if (s.act === 'execute_script' || s.act === 'wait_for_script') {
    const multiline = s.act === 'wait_for_script' ? true : !!s.multiline;
    let parsed;
    try {
      parsed = parseScript(String(s.script ?? ''), multiline);
    } catch (e) {
      if (e instanceof UnsupportedScript) return scriptUi(s, `GDScript outside the subset: ${e.message}`, null);
      throw e;
    }
    const { names, members } = freeNames(parsed);
    const src = String(s.script ?? '');
    const foreign = [...names].filter((n) => !ENGINE_GLOBALS.has(n) && !BUILTIN_NAMES.has(n) && !partlyBoundOk(n, src));
    if (foreign.length === 0) return r('engine');
    // A ported scenario helper (helpers.ts): load("res://tests/helpers/<x>_scen.gd") with only its game methods.
    // A game-state script that redraws the board (tree.current_scene._recreate_unit_visuals()): only loadout stamping.
    // SceneRefs.main() is Main too (Z1).
    if (foreign.every((n) => n === 'tree' || n === 'SceneRefs') && onlyRedrawTreeUses(String(s.script ?? ''))) return r('engine');
    if (foreign.every((n) => n === 'load' || n === 'tree' || n === 'SceneRefs')) {
      const h = portableHelperScript(String(s.script ?? ''));
      if (h === 'engine') return r('engine');
      if (h === 'ui_read' && hasExpectation(s)) return { index: -1, cls: 'ui_read', why: 'UI script (helper reads the Game Log / a dialog)' };
    }
    return scriptUi(s, `reaches ${foreign.join(', ')}`, parsed, members);
  }
  return r('cut', s.act);
}

/** Array / Dictionary methods that change only the container they are called on. */
const CONTAINER_MUTATORS = new Set(['append', 'append_array', 'push_back', 'push_front', 'pop_back', 'pop_front', 'pop_at', 'insert', 'erase', 'remove_at', 'resize', 'fill', 'sort', 'sort_custom', 'shuffle', 'reverse', 'merge', 'clear']);

/**
 * The member names a snippet uses, less container mutators called on its OWN containers: a local whose value is
 * an array / dictionary literal the snippet built (`var q = [tree.root]`, `var out = []`) and that is only ever
 * re-assigned literals. `q.pop_front()` / `found.append(t)` there change nothing outside the snippet, so a pure UI
 * walk (a Label tree search, an ItemList read) is a read, not a "mutates" cut. The same method on anything else
 * (a node, a game dictionary, a local alias of one) still counts.
 */
export function gameMembers(parsed: ParsedScript): Set<string> {
  const out = new Set<string>();
  const literal = (e: Expr | null): boolean => e !== null && (e.k === 'arr' || e.k === 'dict');
  const fresh = new Set<string>();
  const stale = new Set<string>();
  const scan = (ss: Stmt[]): void => {
    for (const st of ss) {
      if (st.k === 'var') (literal(st.e) ? fresh : stale).add(st.n);
      else if (st.k === 'assign' && st.target.k === 'name' && !literal(st.e)) stale.add(st.target.n);
      else if (st.k === 'if') st.branches.forEach(([, b]) => scan(b));
      else if (st.k === 'for') { stale.add(st.n); scan(st.body); }
      else if (st.k === 'while') scan(st.body);
    }
  };
  scan(parsed.body);
  const own = (n: string): boolean => fresh.has(n) && !stale.has(n);
  const walkE = (e: Expr): void => {
    switch (e.k) {
      case 'arr': e.items.forEach(walkE); return;
      case 'dict': e.items.forEach(([a, b]) => { walkE(a); walkE(b); }); return;
      case 'attr': out.add(e.n); walkE(e.o); return;
      case 'idx': walkE(e.o); walkE(e.i); return;
      case 'call':
        if (e.f.k === 'attr' && e.f.o.k === 'name' && own(e.f.o.n) && CONTAINER_MUTATORS.has(e.f.n)) { /* its own container */ } else walkE(e.f);
        e.args.forEach(walkE);
        return;
      case 'un': walkE(e.a); return;
      case 'bin': walkE(e.a); walkE(e.b); return;
      case 'tern': walkE(e.c); walkE(e.a); walkE(e.b); return;
      case 'lambda': walkS(e.body); return;
      default: return;
    }
  };
  const walkS = (ss: Stmt[]): void => {
    for (const st of ss) {
      switch (st.k) {
        case 'var': if (st.e) walkE(st.e); break;
        case 'assign': walkE(st.target); walkE(st.e); break;
        case 'expr': walkE(st.e); break;
        case 'return': if (st.e) walkE(st.e); break;
        case 'if': st.branches.forEach(([c, b]) => { if (c) walkE(c); walkS(b); }); break;
        case 'for': walkE(st.e); walkS(st.body); break;
        case 'while': walkE(st.c); walkS(st.body); break;
        default: break;
      }
    }
  };
  walkS(parsed.body);
  return out;
}

function scriptUi(s: ScenarioStep, why: string, parsed: ParsedScript | null, members: Set<string> = new Set()): ClassifiedStep & { index: -1 } {
  // Unparseable snippets are never trusted to be read-only; nor is a scenario helper script
  // (res://tests/helpers/*.gd) the engine does not run: its setup() etc. write the game.
  const helper = /\bload\(\s*"res:\/\/tests\/helpers\//.test(String(s.script ?? ''));
  const mutates = parsed === null || helper || [...(parsed !== null ? gameMembers(parsed) : members)].some((m) => MUTATOR.test(m)) || assignsNonLocal(parsed);
  if (hasExpectation(s) && !mutates) return { index: -1, cls: 'ui_read', why: `UI script (${why})` };
  return { index: -1, cls: 'cut', why: `UI script (${why})${!hasExpectation(s) ? ', no expectation (side effect)' : parsed === null ? ', not parseable' : ', mutates'}` };
}

export type ScenarioStatus = 'converted' | 'prefix' | 'ui_only' | 'needs_ai' | 'out_of_scope';

export interface ConvertedScenario {
  id: string;
  file: string;
  phase: number | null;
  fixture: string | null;
  status: ScenarioStatus;
  reason?: string;
  /** Index (in the Godot steps) of the first UI step that can change the state. */
  cut?: { index: number; act: string; why: string };
  /** Godot step count / steps kept / engine assertions kept. */
  totalSteps: number;
  keptSteps: number;
  asserts: number;
  dropped: Array<{ index: number; act: string; why: string }>;
  /** The converted steps (each keeps its Godot index as `_i`); `act: decline_pending_window` for mapped clicks. */
  steps: ScenarioStep[];
  /** Scenario-level options the harness needs. */
  options: Pick<Scenario, 'fixture' | 'rng_seed' | 'transition_to_phase' | 'disable_ai' | 'martial_katah'> & { [k: string]: unknown };
}

const OPTION_KEYS = ['fixture', 'rng_seed', 'transition_to_phase', 'disable_ai', 'martial_katah', 'custodes_abilities', 'sw_abilities', 'sm_abilities_a', 'sm_abilities_b', 'sm_abilities_c', 'edition'];

/** What the converter reads from the fixture: its saved phase and the seats meta.game_config makes AI. */
export interface FixtureInfo { phase: number; aiSeats: number[] }

export function convertScenario(sc: Scenario, file: string, fixture: FixtureInfo | null): ConvertedScenario {
  const fixturePhase = fixture === null ? null : fixture.phase;
  const options: ConvertedScenario['options'] = {};
  for (const k of OPTION_KEYS) if (Object.prototype.hasOwnProperty.call(sc, k)) options[k] = sc[k];
  const base = { id: String(sc.id ?? file), file, fixture: sc.fixture ?? null, totalSteps: (sc.steps ?? []).length, options };
  const phase = typeof sc.transition_to_phase === 'number' ? sc.transition_to_phase : fixturePhase;
  const out = (status: ScenarioStatus, extra: Partial<ConvertedScenario>): ConvertedScenario => ({ ...base, phase, status, keptSteps: 0, asserts: 0, dropped: [], steps: [], ...extra });
  if (sc.multiplayer) return out('out_of_scope', { reason: 'multi-peer scenario' });
  if (sc.edition !== undefined && Number(sc.edition) !== 11) return out('out_of_scope', { reason: `edition ${sc.edition} (11e only)` });
  if (!sc.fixture) return out('out_of_scope', { reason: 'no fixture (Main.initialize_default_state game set-up)' });
  if (sc.builder_e2e) return out('out_of_scope', { reason: 'Army Builder browser end-to-end' });
  if (fixturePhase === null) return out('out_of_scope', { reason: `fixture ${sc.fixture} not found / not loadable` });

  const steps: ScenarioStep[] = [];
  const dropped: ConvertedScenario['dropped'] = [];
  let cut: ConvertedScenario['cut'];
  let asserts = 0;
  // Z1: after a kept AIPlayer.configure giving the AI a seat, a wait_for_script the harness cannot evaluate (a UI read)
  // is the time the AI plays until its condition holds: dropping it would cut the AI's turn short, so it is a cut.
  // An AI seat: configure({.. "AI" ..}) or (AI3) ai_players.merge({p: true}, ..).
  const AI_SEAT = /\bAIPlayer\.configure\(\s*\{[^}]*"AI"|\bAIPlayer\.ai_players\.merge\(\s*\{[^}]*:\s*true/;
  let aiConfigured = false;
  (sc.steps ?? []).some((s, index) => {
    const c = classifyStep(s);
    if (c.cls === 'ui_read' && s.act === 'wait_for_script' && aiConfigured) {
      cut = { index, act: s.act, why: `${c.why ?? s.act}: the AI's time (an AIPlayer seat plays until it holds)` };
      return true;
    }
    if (c.cls === 'engine' && (s.act === 'execute_script' || s.act === 'wait_for_script')) aiConfigured = AI_SEAT.test(String(s.script ?? '')) || aiConfigured;
    // (Z5) the disconnect takeover gives a seat to the AI too.
    if (c.cls === 'mapped' && c.map === 'ai_takeover') aiConfigured = true;
    switch (c.cls) {
      case 'neutral':
        // Waits are kept: they are the time AIPlayer seats act in (harness.ts); a no-op without them.
        if (s.act !== 'screenshot') steps.push({ ...s, _i: index });
        return false;
      case 'ui_read': dropped.push({ index, act: s.act, why: c.why ?? s.act }); return false;
      case 'mapped':
        if (c.map === 'noop') { dropped.push({ index, act: s.act, why: `${c.why}: no engine effect` }); return false; }
        {
          const expect = Object.fromEntries(['equals', 'not_equals', 'exists', 'expect_min', 'expect_max'].filter((k) => Object.prototype.hasOwnProperty.call(s, k)).map((k) => [k, s[k]]));
          steps.push({ act: c.map!, _i: index, node: s.node, ...(s.act === 'click_if_visible' ? { optional: true } : {}), ...(c.args ?? {}), ...expect });
        }
        return false;
      case 'engine':
        steps.push({ ...s, _i: index });
        if (ASSERT_ACTS.has(s.act) || ((s.act === 'execute_script' || s.act === 'wait_for_script') && (hasExpectation(s) || s.act === 'wait_for_script'))) asserts++;
        return false;
      case 'cut':
        cut = { index, act: s.act, why: c.why ?? s.act };
        return true;
    }
    return false;
  });
  let status: ScenarioStatus = cut === undefined ? 'converted' : asserts > 0 ? 'prefix' : 'ui_only';
  // A live AI seat (the fixture's game_config, not disabled by the scenario): Godot's AIPlayer acts
  // between the steps (scenarios wait for it to play). Run with the AI driver (ai.ts), not counted
  // with the AI-free conversions.
  // So does a kept script giving AIPlayer an AI seat (AIPlayer.configure({.., N: "AI"}), Z1).
  const live = (!sc.disable_ai && fixture!.aiSeats.length > 0) || aiConfigured;
  if (live && status !== 'ui_only') status = 'needs_ai';
  return out(status, { cut, keptSteps: steps.length, asserts, dropped, steps: status === 'ui_only' ? [] : steps, ...(live ? { reason: `AIPlayer plays seat(s) ${fixture!.aiSeats.join(', ')} during the steps` } : {}) });
}
