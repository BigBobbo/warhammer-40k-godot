extends CanvasLayer
# Use global class_name references instead of preloads to avoid web export reload issues
# GameStateData, BasePhase, ShootingPhase, NetworkIntegration are available via class_name
const _WhiteDwarfTheme = preload("res://scripts/WhiteDwarfTheme.gd")
# PM-5: the Plan Editor's deployment recorder (static; no autoload dependency).
const PlanRecorderData = preload("res://scripts/PlanRecorder.gd")
# PM-7a: installing the menu's per-seat plan choice on the AI.
const PlanManagerData = preload("res://scripts/PlanManager.gd")
const AIDecisionMakerData = preload("res://scripts/AIDecisionMaker.gd")
# Saved Deployments: a player's own deployments, saved and loaded in any game.
const SavedDeploymentManagerData = preload("res://scripts/SavedDeploymentManager.gd")
const GameLogPanelScript = preload("res://scripts/GameLogPanel.gd")
const GameLogEntryScript = preload("res://scripts/GameLogEntry.gd")
const UnitStatsCardPopupScript = preload("res://scripts/UnitStatsCardPopup.gd")
const HotkeyHelpOverlayScript = preload("res://scripts/HotkeyHelpOverlay.gd")
const AISuggestionBreakdownPanelScript = preload("res://scripts/AISuggestionBreakdownPanel.gd")
const AISuggestionTestCasesScript = preload("res://scripts/AISuggestionTestCases.gd")
const AISuggestionBoardOverlayScript = preload("res://scripts/AISuggestionBoardOverlay.gd")
# T04: the six named phase pills hosted inside the bottom PhaseStrip.
const PhaseBarScript = preload("res://scripts/PhaseBar.gd")
# T13: fit-board camera math (free board area, fit zoom, glide samples).
const _BoardFit = preload("res://scripts/BoardFit.gd")
# Controller glyphs for inline button labels (PRP §"inline button labels"): the
# phase-action button advertises the keyboard [Enter] OR the pad Menu (☰) button
# depending on the active device, so a Steam Deck player sees which controller
# button ends the phase instead of a key they don't have.
const GlyphDB = preload("res://scripts/input/GlyphDB.gd")
const _PHASE_ACTION_KBM_PREFIX := "[Enter] "
# The Stratagems button carries the keyboard "[S] " hint (Main.tscn). A pad has
# no single Stratagems key — it reaches the button via D-pad panel focus + A —
# so the "[S] " is dropped while a controller is active rather than showing a
# key the player can't press.
const _STRATAGEM_KBM_PREFIX := "[S] "

# UI z_index layering constants — ensure panels always render above all board elements
const UI_PANEL_Z: int = 500      # HUD panels (left, right, bottom, stats, logs)
const UI_OVERLAY_Z: int = 1000   # Tooltips, overlays, popups
const UI_MODAL_Z: int = 2000     # Modal dialogs (wound allocation, save/load, game over)

@onready var camera: Camera2D = $BoardRoot/Camera2D
@onready var board_view: Node2D = $BoardRoot/BoardView
@onready var deployment_zones: Node2D = $BoardRoot/DeploymentZones
@onready var p1_zone: Polygon2D = $BoardRoot/DeploymentZones/P1Zone
@onready var p2_zone: Polygon2D = $BoardRoot/DeploymentZones/P2Zone
@onready var token_layer: Node2D = $BoardRoot/TokenLayer
@onready var ghost_layer: Node2D = $BoardRoot/GhostLayer

@onready var phase_label: Label = $HUD_Bottom/HBoxContainer/PhaseLabel
@onready var active_player_badge: Label = $HUD_Bottom/HBoxContainer/ActivePlayerBadge
@onready var status_label: Label = $HUD_Bottom/HBoxContainer/StatusLabel
@onready var auto_decline_overwatch: CheckButton = $HUD_Bottom/HBoxContainer/AutoDeclineOverwatch
@onready var phase_action_button: Button = $HUD_Bottom/HBoxContainer/PhaseActionButton
@onready var stratagem_panel_button: Button = $HUD_Bottom/HBoxContainer/StratagemPanelButton

const StratagemPanelClass := preload("res://scripts/StratagemPanel.gd")
var _stratagem_panel: AcceptDialog = null

@onready var unit_list: ItemList = $HUD_Right/VBoxContainer/UnitListPanel
@onready var unit_card: VBoxContainer = $HUD_Right/VBoxContainer/UnitCard
@onready var unit_name_label: Label = $HUD_Right/VBoxContainer/UnitCard/UnitNameLabel
@onready var keywords_label: Label = $HUD_Right/VBoxContainer/UnitCard/KeywordsLabel
@onready var models_label: Label = $HUD_Right/VBoxContainer/UnitCard/ModelsLabel
@onready var transport_contents_label: Label = $HUD_Right/VBoxContainer/UnitCard/TransportContentsLabel
@onready var undo_button: Button = $HUD_Right/VBoxContainer/UnitCard/ButtonContainer/UndoButton
@onready var reset_button: Button = $HUD_Right/VBoxContainer/UnitCard/ButtonContainer/ResetButton
@onready var confirm_button: Button = $HUD_Right/VBoxContainer/UnitCard/ButtonContainer/ConfirmButton

var unit_stats_panel: Control
var secondary_mission_panel: Control
var is_left_panel_visible: bool = false
var mathhammer_ui: Control
var save_load_dialog: PanelContainer
var game_over_dialog: AcceptDialog = null
var disconnect_dialog: AcceptDialog = null  # P2-41: Graceful disconnect handling
var deployment_controller: Node
var coherency_banner: PanelContainer = null
var command_controller: Node
var movement_controller: Node
var shooting_controller: Node
var charge_controller: Node
var fight_controller: Node
var scoring_controller: Node
var current_phase: GameStateData.Phase

# ── Selection lookup (_selected_unit_id_or_empty) ────────────────────────────
# Which member each phase controller stores "the unit the player has selected"
# in. They do not agree on a name, so every consumer of the selection (the
# datasheet key I, fit-to-selection Shift+F, LoS overview, pad-Y) has to go
# through the table rather than probing a single field.
const SELECTION_FIELDS_BY_CONTROLLER := {
	"MovementController": ["active_unit_id"],
	"ShootingController": ["active_shooter_id"],
	"ChargeController": ["active_unit_id"],
	"FightController": ["current_fighter_id", "pile_in_unit_id"],
}
const SELECTION_CONTROLLER_ORDER := [
	"MovementController", "ShootingController", "ChargeController", "FightController",
]
# Controller that owns each phase — asked first so a leftover selection from the
# previous phase never shadows the live one.
const SELECTION_CONTROLLER_FOR_PHASE := {
	GameStateData.Phase.MOVEMENT: "MovementController",
	GameStateData.Phase.SHOOTING: "ShootingController",
	GameStateData.Phase.CHARGE: "ChargeController",
	GameStateData.Phase.FIGHT: "FightController",
}

# Scout phase state
var _scout_active_unit_id: String = ""
var _scout_dragging_model: bool = false
var _scout_drag_model_id: String = ""
var _scout_drag_start_pos: Vector2 = Vector2.ZERO
var _scout_move_distance: float = 0.0
# Scout phase visual state (mirrors MovementController visuals)
var _scout_ghost_visual: Node2D = null  # Container for ghost preview
var _scout_path_visual: Line2D = null  # Path line from start to cursor
var _scout_staged_path_visual: Node2D = null  # HumanMovementPathVisual for staged moves
var _scout_movement_remaining_label: Label = null  # Floating distance label near ghost
var _scout_selected_model_data: Dictionary = {}  # Full model data for ghost creation
# Scout Moves state (ScoutMovesPhase)
var _current_scout_unit_id: String = ""
var _scout_model_destinations: Array = []
var view_offset: Vector2 = Vector2.ZERO
var view_zoom: float = 1.0
var view_rotation: float = 0.0  # Board rotation in radians (multiples of PI/2)

# T13/T14: track which camera-fit action ran most recently so scenarios can
# assert the keybind produced the expected behavior. "" = none, "board" = F,
# "selection" = Shift+F, "decision" = auto-zoom on side panel open.
# Set when the fit starts, so with F's glide it reads "board" while the camera
# is still travelling (is_camera_glide_active() says when it has arrived).
var last_camera_fit_action: String = ""

# Which camera gestures the player has actually used, keyed by screen-space id:
# "pan_up" / "pan_down" / "pan_left" / "pan_right" / "zoom_in" / "zoom_out".
# The tutorial's "'ave a look around" step used to advance on the FIRST nudge of
# the view, so a player who only tapped one key never found out the other three
# directions (or the zoom) existed. It now waits on this latch set instead, so
# it needs to know WHICH inputs were used, not merely that the view moved.
#
# Latched from the INPUT, not from the resulting view change: zoom clamps at
# 0.1x/3.0x and a pan can be a no-op at the board edge, and a player sitting at
# a limit must still be able to tick the box off.
var camera_gestures_used: Dictionary = {}

# T32: LoS debug is now a held-key power-user mode rather than a persistent
# top-bar toggle. los_debug_active mirrors the debug state for scenarios.
var los_debug_active: bool = false

# Vision map: whole-board visibility shading for one selected unit
# (VisionMapOverlay in BoardRoot + VisionMapPanel selector, toggled by the
# bottom-bar 👁 button or Shift+L).
var _vision_map_panel: VisionMapPanel = null

# Replay mode
var is_replay_mode: bool = false
var replay_ui: Node = null

# Deployment progress indicator UI elements
var deployment_progress_container: PanelContainer
var p1_progress_bar: ProgressBar
var p2_progress_bar: ProgressBar
var p1_progress_label: Label
var p2_progress_label: Label

# "Waiting for Opponent" overlay — T5-MP6 (deployment) + T5-MP8 (all phases)
var waiting_overlay: PanelContainer = null
var waiting_overlay_label: Label = null
var waiting_overlay_timer_label: Label = null
var _waiting_overlay_pulse_tween: Tween = null
var _opponent_zone_pulse_tween: Tween = null

# MA-42: Reactive stratagem blocking overlay — blocks active player while opponent decides
var _reactive_stratagem_overlay: ColorRect = null
var _reactive_stratagem_overlay_panel: PanelContainer = null
var _reactive_stratagem_overlay_label: Label = null
var _reactive_stratagem_overlay_timer_label: Label = null
var _reactive_stratagem_overlay_pulse_tween: Tween = null
var _reactive_stratagem_pending: bool = false
# Safety net: the overlay blocks all input while a reactive stratagem window is
# open. It is normally hidden by the controller that owns the decision dialog
# (e.g. ChargeController on a Heroic Intervention decline/use). If that callback
# is ever orphaned — the phase advances and tears the controller down while the
# window is still open — the overlay would stay up forever and permanently block
# input (game-freeze-heroic-intervention). This timer guarantees the overlay
# self-dismisses shortly after every reactive window's own auto-decline elapses.
var _reactive_stratagem_safety_timer: Timer = null
# DEFENDER CONTROL: generous — the defender may genuinely be reading their
# stratagems. This timer only force-hides a STUCK overlay (it never declines
# the window); the real decision always comes from the defender's dialog.
const REACTIVE_STRATAGEM_SAFETY_SECONDS: float = 120.0
# The decision dialog the overlay is currently blocking FOR. While this is alive
# the overlay is not stuck — it is doing its job — so the safety timer re-arms
# instead of tearing the block down under a player who is still reading.
var _reactive_decision_dialog: Window = null

# "Examine Board" mode (see ReactiveDecisionUI): the reactive decision dialog is
# hidden and the blocking overlay goes fully transparent, so the player can look
# at the battlefield the decision is ABOUT. Clicks stay blocked; only camera
# gestures (wheel zoom, drag-pan — plus the usual WASD/+- keys) get through.
var _board_examine_active: bool = false
var _board_examine_bar: PanelContainer = null
var _board_examine_label: Label = null
var _board_examine_button: Button = null
var _board_examine_return: Callable = Callable()
var _board_examine_pulse_tween: Tween = null
# Mouse drag-pan state while examining (middle- or right-drag moves the view).
var _board_examine_dragging: bool = false

# T5-V3: Phase transition animation banner
var phase_transition_banner: PhaseTransitionBanner = null

# Retro CRT overlay
# CRT overlay removed — letter/enhanced style toggle via key 8

# T7-20: AI thinking indicator overlay
var ai_thinking_overlay: PanelContainer = null
var ai_thinking_label: Label = null
var _ai_thinking_pulse_tween: Tween = null
var _ai_thinking_dots_timer: float = 0.0
var _ai_thinking_dots_count: int = 0

# T7-52: AI unit highlighting during actions
const AIUnitHighlightScript = preload("res://scripts/AIUnitHighlight.gd")
var _ai_highlight_nodes: Array = []  # Active highlight Node2D instances
var _ai_highlighted_unit_id: String = ""  # Currently highlighted unit

# T7-56: AI turn replay panel
var _ai_turn_replay_panel: AITurnReplayPanel = null

# T7-19: AI turn summary panel (post-turn summary popup)
var _ai_turn_summary_panel: AITurnSummaryPanel = null

# T7-55: Spectator mode (AI vs AI) speed indicator HUD
var _spectator_speed_label: Label = null
var _spectator_speed_panel: PanelContainer = null
var _is_spectator_mode: bool = false

# T7-36: AI speed controls HUD (for human-vs-AI mode)
var _ai_speed_panel: PanelContainer = null
var _ai_speed_label: Label = null
# The "Continue" affordance for step-by-step mode. It lives INSIDE the AI
# thinking overlay (see _setup_ai_thinking_indicator) — that banner is what the
# player is already watching while the AI acts, so the control to step the AI
# forward has to be there. It used to live in the floating _ai_speed_panel,
# which was never revealed (see _refresh_ai_speed_hud), leaving step-by-step
# mode with no visible way to continue.
var _ai_step_continue_button: Button = null
# True while the thinking banner is showing the "AI paused — continue?" prompt
# instead of the animated "AI is thinking…" text.
var _ai_step_prompt_active: bool = false
# Clickable AI speed selector in the top menu bar (next to the AI Suggestion
# button) — same presets as the < > / hotkeys and the main-menu setup dropdown.
var _ai_speed_dropdown: OptionButton = null

# On-demand "AI Suggestion" button (human-vs-AI mode) — asks the AI what it would
# do and shows its reasoning without taking the action. Hidden until an AI game.
var _ai_suggestion_button: Button = null
# Full "why" card for the suggestion: ranked candidates + score terms + reasoning
var _ai_suggestion_panel: PanelContainer = null
# Window the card moves into while a modal dialog is open (see _host_ai_suggestion_panel_over)
var _ai_suggestion_host: Window = null
# Board half of the card: rings the suggested unit / its target, dashed paths and
# ghost bases for a suggested move (AISuggestionBoardOverlay)
var _ai_suggestion_overlay: Node2D = null

# P2-44: Player turn screen-edge color indicator
var _player_turn_border: PlayerTurnBorder = null
var _last_active_player: int = -1  # Track player changes for flash animation

# T5-MP8: Phase timer HUD elements (visible to active player in multiplayer)
var phase_timer_label: Label = null
var _phase_timer_last_warning: int = -1

# T5-MP7: Surrender button for multiplayer games
var surrender_button: Button = null

# Strategic Reserves / Deep Strike UI elements
var reserves_button: Button = null
var reinforcements_button: Button = null
var _selected_unit_for_reserves: String = ""
var _reinforcement_placement_type: String = ""  # P2-80: chosen placement type (deep_strike or strategic_reserves)
var _deep_strike_exclusion_visual: Node2D = null  # 9" exclusion bubble around enemy models
var _strategic_reserves_zone_visual: Node2D = null  # 6"-from-edge valid band for Strategic Reserves

# Deployment zone toggle (Z key) - allows viewing zones after deployment phase
var _deployment_zones_toggled_on: bool = false

# Deployment unit hover preview (T5-UX11)
var _hovered_deploy_unit_id: String = ""
var _deploy_hover_tooltip: PanelContainer = null
var _deploy_hover_tooltip_label: RichTextLabel = null

# Board token hover tooltip
var _token_hover_tooltip: PanelContainer = null
var _token_hover_label: RichTextLabel = null
var _token_hover_unit_id: String = ""
var _token_hover_model_id: String = ""
# Hover DWELL: the stats card only pops once the cursor has been PARKED on the
# same model for HOVER_DWELL_SEC. It used to appear the instant the pointer
# crossed a base, which made dragging models (Movement / Charge) miserable — the
# card covered the board the player was aiming at while they were sweeping the
# mouse across their own squad to pick a model up. Sweeping past a model now
# costs nothing; stopping on it still gets you the stats.
const HOVER_DWELL_SEC: float = 0.55
# Sub-pixel/jitter motion must not keep restarting the countdown, so only a real
# move (more than this many screen px since the dwell was armed) re-arms it.
const HOVER_DWELL_MOVE_TOLERANCE_PX: float = 4.0
var _token_hover_pending_unit_id: String = ""
var _token_hover_pending_model_id: String = ""
var _token_hover_dwell_left: float = 0.0
var _token_hover_dwell_anchor: Vector2 = Vector2.ZERO

var _aura_rings_layer: Node2D = null
var _aura_rings_visible: bool = false

# P3-54: Keyboard shortcut reference overlay during deployment
var _keyboard_shortcut_overlay: KeyboardShortcutOverlay = null


# P3-56: Web relay "Waiting for game state" loading screen
var _web_relay_loading_overlay: PanelContainer = null
var _web_relay_loading_label: Label = null
var _web_relay_loading_pulse_tween: Tween = null

# P2-12: "Game Loaded" fade transition overlay
var _game_loaded_overlay: ColorRect = null

# SAVE-20: Save/load progress indicator overlay
var _save_load_progress_overlay: PanelContainer = null
var _save_load_progress_label: Label = null
var _save_load_progress_detail: Label = null
var _save_load_progress_pulse_tween: Tween = null
var _save_load_progress_auto_dismiss_timer: Timer = null

# Player scores and CP display (top bar)
var _p1_score_label: Label = null
var _p2_score_label: Label = null
var _p1_cp_label: Label = null
var _p2_cp_label: Label = null
var _score_display_container: HBoxContainer = null

# P3-109: Turn/round progress indicator
var _round_indicator_label: Label = null
var _round_player_label: Label = null
var _round_indicator_panel: PanelContainer = null

# Phase progress strip (bottom edge) and the T04 PhaseBar of pills inside it
var _phase_strip_panel: PanelContainer = null
var _phase_bar: HBoxContainer = null

# P3-111: Settings menu instance
var _settings_menu: SettingsMenu = null

# Game Event Log UI elements
var game_log_panel = null  # GameLogPanel instance
var game_log_toggle_button: Button
var _current_combat_card = null  # GameLogEntry - Tracks active combat card for grouping

# --- History browser (click a game-log entry to revert the board to that step) ---
var _history_view_active: bool = false
var _history_live_state: Dictionary = {}      # the real, live GameState.state (held safe)
var _history_overlay: Control = null          # blocks input on the board while viewing
var _history_banner_label: RichTextLabel = null
var _history_saved_ai_enabled: bool = false   # AI enabled flag to restore on exit
var _history_saved_log_panel_index: int = -1  # log panel's child index to restore on exit
var _history_refresh_running: bool = false    # drops overlapping history board rebuilds

# P3-117: Dice Roll History panel UI elements
var _dice_history_panel: PanelContainer = null
var _dice_history_label: RichTextLabel = null
var _dice_history_scroll: ScrollContainer = null
var _is_dice_history_visible: bool = false
var _dice_history_line_count: int = 0  # MEM-10: lines appended to the dice-history label since last rebuild
var _dice_history_label_stale: bool = false  # MEM-10: rolls arrived while the panel was hidden
var _dice_history_toggle_button: Button = null

# P2-40: Deployment log panel — tracks all deployments in order for multiplayer visibility
var _deployment_log_panel: PanelContainer = null
var _deployment_log_label: RichTextLabel = null
var _deployment_log_entries: Array = []  # Array of {player: int, unit_name: String, position: Vector2}
var _deployment_camera_pan_tween: Tween = null
var _deployment_camera_return_tween: Tween = null
var _pre_pan_offset: Vector2 = Vector2.ZERO
var _pre_pan_zoom: float = 1.0

func _ready() -> void:
	# Start the in-game music bed (explicit call — see MainMenu._ready note).
	var _mm := get_node_or_null("/root/MusicManager")
	if _mm:
		_mm.play_battle_music()

	# Design-guidelines overlays / panels (T01-T45). Factored into a helper
	# so this _ready stays scannable.
	_install_design_guidelines_overlays()

	# Keep the phase-action button's shortcut hint in sync with the active input
	# device: pad → "[☰] End Phase" (the Menu button bound to pad_phase_action),
	# KBM → "[Enter] End Phase". Without this a Steam Deck player only ever saw
	# "[Enter]" on the button they'd naturally reach for and had no cue that the
	# controller could end the phase at all.
	if InputDeviceManager and not InputDeviceManager.device_changed.is_connected(_on_input_device_changed):
		InputDeviceManager.device_changed.connect(_on_input_device_changed)
	# ☰ is context-dependent, so the prefix has to follow the board state as well
	# as the device: while a move is staged ☰ confirms that move (T1 step 12's
	# "LOCK IT IN!") and this button must NOT also claim "[☰] End Movement Phase".
	# PadRouter fires this whenever the ☰ chip's meaning flips.
	if PadRouter and PadRouter.has_signal("start_action_changed") \
			and not PadRouter.start_action_changed.is_connected(_on_pad_start_action_changed):
		PadRouter.start_action_changed.connect(_on_pad_start_action_changed)
	# Initial pass in case a pad is already the active device at startup (the
	# phase button self-corrects via update_ui_for_phase; the stratagem button
	# has no other refresh path, so seed it here).
	_sync_stratagem_button_glyph()

	# Clear stale game event log entries from previous sessions
	# GameEventLog is an autoload that persists across scene reloads
	if GameEventLog:
		GameEventLog.clear()
	# P3-117: Clear stale dice history from previous sessions
	if DiceHistoryPanel:
		DiceHistoryPanel.clear()

	# DEBUG: Check current state before any initialization
	print("Main: _ready() called")
	print("Main: DebugLogger log file path: ", DebugLogger.get_real_log_file_path())
	DebugLogger.info("Main._ready() called", {})
	print("Main: Current units count BEFORE check: ", GameState.state.get("units", {}).size())
	if GameState.state.get("units", {}).size() > 0:
		print("Main: Unit IDs in GameState: ", GameState.state.units.keys())
	if GameState.state.has("meta"):
		print("Main: Meta flags: ", GameState.state.meta.keys())
		if GameState.state.meta.has("game_config"):
			print("Main: Game config: ", GameState.state.meta.game_config)

	# Check if we're coming from main menu, multiplayer lobby, loading a save, or replay
	var from_menu = GameState.state.meta.has("from_menu") if GameState.state.has("meta") else false
	var from_save = GameState.state.meta.has("from_save") if GameState.state.has("meta") else false
	var from_multiplayer = GameState.state.meta.has("from_multiplayer_lobby") if GameState.state.has("meta") else false
	var from_replay = GameState.state.meta.has("from_replay") if GameState.state.has("meta") else false

	print("Main: from_menu=", from_menu, " from_save=", from_save, " from_multiplayer=", from_multiplayer, " from_replay=", from_replay)

	# P2-12: Show fade overlay immediately when loading from save to hide visual setup
	if from_save:
		_show_game_loaded_overlay()

	# If entering replay mode, use a streamlined initialization path
	if from_replay:
		is_replay_mode = true
		print("Main: ✓ Entering REPLAY MODE")
		await _initialize_replay_mode()
		return

	if not from_menu and not from_save and not from_multiplayer:
		# Legacy path: direct load for testing
		print("Main: ❌ Direct load detected, initializing default state")
		GameState.initialize_default_state()
		print("Main: Units after initialize_default_state: ", GameState.state.units.size())
	else:
		if from_menu:
			print("Main: ✓ Loading from main menu with configuration")
		elif from_save:
			print("Main: ✓ Loading from saved game")
		elif from_multiplayer:
			print("Main: ✓ Loading from multiplayer lobby with armies already loaded")
			print("Main: Units count AFTER multiplayer check: ", GameState.state.units.size())

			# Initialize web relay mode for multiplayer
			var from_web_lobby = GameState.state.meta.get("from_web_lobby", false)
			if from_web_lobby:
				var is_host = GameState.state.meta.get("is_host", false)
				var game_code = GameState.state.meta.get("game_code", "")
				print("Main: Initializing web relay mode (is_host=%s, code=%s)" % [is_host, game_code])

				if NetworkManager:
					NetworkManager.enter_web_relay_mode(is_host, game_code)

					# P3-56: Show loading overlay on guest while waiting for host state
					if not is_host:
						_setup_web_relay_loading_overlay()

					# If host, send initial state to guest after a short delay
					if is_host:
						await get_tree().create_timer(0.5).timeout
						print("Main: Host sending initial state to guest")
						NetworkManager.send_initial_state_via_relay()
				else:
					push_error("Main: NetworkManager not available for web relay mode")
	
	# Initialize view to show whole board centered in the viewport
	view_zoom = 0.3
	var viewport_size = get_viewport().get_visible_rect().size
	var board_center = Vector2(
		SettingsService.get_board_width_px() / 2.0,
		SettingsService.get_board_height_px() / 2.0
	)
	view_offset = board_center - viewport_size / (2.0 * view_zoom)
	update_view_transform()

	# Initialize PhaseManager with the correct starting phase
	var phase_manager = get_node("/root/PhaseManager")
	if phase_manager:
		if from_save:
			# SAVE/LOAD FIX: When loading from a saved game, restore the saved phase
			# instead of unconditionally starting at FORMATIONS (which would overwrite the saved phase)
			var saved_phase = GameState.get_current_phase()
			print("Main: Loading from save — restoring saved phase: ", GameStateData.Phase.keys()[saved_phase])
			phase_manager.transition_to_phase(saved_phase)
		else:
			# New game: start at FORMATIONS phase per 10e rules
			print("Main: Initializing formations phase with ", GameState.state.units.size(), " units")
			phase_manager.transition_to_phase(GameStateData.Phase.FORMATIONS)

		# DEBUG: Verify phase was created correctly
		await get_tree().process_frame
		var phase_inst = phase_manager.get_current_phase_instance()
		if phase_inst:
			print("Main: Phase instance created - class: ", phase_inst.get_class())
			print("Main: Phase instance script: ", phase_inst.get_script())
			print("Main: Phase has validate_action: ", phase_inst.has_method("validate_action"))
		else:
			print("Main: ERROR - No phase instance after transition!")

	# Camera controls: WASD/arrows to pan, +/- to zoom, F to focus on Player 2 zone, V to rotate board

	board_view.queue_redraw()
	setup_deployment_zones()

	# Setup objectives on the board
	_setup_objectives()

	# Gothic border ornamentation around board
	_setup_board_border()

	# Move HUD_Bottom to top and create stats panel at bottom
	_restructure_ui_layout()

	# Setup player scores and CP display in top bar
	_setup_score_display()

	# Notes typed by the other player arrive as a NetworkManager signal and are
	# appended to the shared game log. Connected here (not with the log panel) so a
	# remote note is never dropped just because the panel was rebuilt or hidden.
	_ensure_log_note_signal_connected()

	# P3-109: Setup turn/round progress indicator
	_setup_round_indicator()

	# Phase progress strip
	_setup_phase_strip()

	# Fix HUD layout to prevent overlap
	_fix_hud_layout()

	# Accessibility: add tooltips to action buttons
	if confirm_button:
		confirm_button.tooltip_text = "Confirm the current action"
	if undo_button:
		undo_button.tooltip_text = "Undo the last action"
	if reset_button:
		reset_button.tooltip_text = "Reset current selections"

	# Setup Mathhammer UI
	_setup_mathhammer_ui()

	# Setup Save/Load Dialog
	_setup_save_load_dialog()

	# Setup Terrain
	_setup_terrain()

	# Setup Measuring Tape
	_setup_measuring_tape()

	# Setup Transport Panel
	_setup_transport_panel()

	# T-023: wire StratagemPanel button
	if stratagem_panel_button and not stratagem_panel_button.pressed.is_connected(_toggle_stratagem_panel):
		stratagem_panel_button.pressed.connect(_toggle_stratagem_panel)

	# Hide left panel (Mathhammer) by default — toggle with hotkey
	_hide_left_panel()

	# Game Event Log panel — MUST be built before setup_phase_controllers().
	# It owns the shared "Dice Log" tab that the shooting/charge/fight
	# controllers resolve at UI-build time (PhaseControllerBase
	# .resolve_shared_dice_log). This used to run ~60 lines further down, so a
	# controller built for the STARTING phase resolved its dice log before the
	# panel existed and fell back to a throwaway label in the right-hand panel:
	# every roll went there and the left panel's Dice Log tab stayed empty for
	# the whole phase. Normal play begins in deployment and never noticed —
	# but booting a tutorial fixture straight into shooting/charge/fight, or
	# loading a save taken there, hit it every time. Building the panel first
	# also means those paths lay the right-hand panel out exactly the way
	# normal play does, with no dice-log label in it to remove later.
	_setup_game_log_panel()

	# Setup phase-specific controllers based on current phase
	current_phase = GameState.get_current_phase()
	await setup_phase_controllers()

	# Connect signals BEFORE initializing AI so that phase_changed events
	# update the UI as the AI plays through phases
	connect_signals()
	refresh_unit_list()
	update_ui()

	# Initialize AI Player AFTER signals are connected so UI updates during AI play
	_initialize_ai_player()

	# SAVE/LOAD FIX: When loading from a save, recreate unit visuals for deployed units
	# and update deployment zone visibility. In a new game, units are undeployed so this is a no-op.
	if from_save:
		print("Main: Recreating unit visuals for loaded save...")
		_recreate_unit_visuals()
		update_deployment_zone_visibility()
		print("Main: Unit visuals recreated for loaded save")
		# P2-12: Dismiss the fade overlay now that visuals are restored
		_dismiss_game_loaded_overlay()

	# CRITICAL FIX: Must call update_ui_for_phase() to properly configure the phase action button
	# This sets the correct button text and connects the signal handler
	print("Main: ⚠️ Calling update_ui_for_phase() for initial phase setup")
	update_ui_for_phase()
	print("Main: ⚠️ Initial phase UI setup complete")

	# Setup deployment progress indicator
	_setup_deployment_progress_indicator()

	# Setup "Waiting for Opponent" overlay for multiplayer (T5-MP6 + T5-MP8)
	_setup_waiting_for_opponent_overlay()

	# MA-42: Setup reactive stratagem blocking overlay
	_setup_reactive_stratagem_overlay()

	# T5-MP8: Setup phase timer HUD for multiplayer
	_setup_phase_timer_hud()

	# T5-MP7: Setup surrender button for multiplayer
	_setup_surrender_button()

	# Setup Strategic Reserves button
	_setup_reserves_button()

	# Reserves visibility UI — badge + off-board tray + detail panel. Must run
	# after _restructure_ui_layout() (line ~494) so the top bar's RosterToggle
	# exists to anchor the badge next to.
	_setup_reserves_ui()


	# Setup deployment hover tooltip (T5-UX11)
	_setup_deploy_hover_tooltip()

	# Board token hover tooltip
	_setup_token_hover_tooltip()

	# Aura range rings layer
	_setup_aura_rings_layer()

	# (Game Event Log panel is built earlier — above setup_phase_controllers()
	# — because the phase controllers resolve its shared Dice Log tab.)

	# P3-117: Setup Dice Roll History panel
	_setup_dice_history_panel()

	# T5-V3: Setup phase transition animation banner
	_setup_phase_transition_banner()

	# P2-44: Setup player turn screen-edge color indicator
	_setup_player_turn_border()

	# T7-20: Setup AI thinking indicator
	_setup_ai_thinking_indicator()

	# T7-56: Setup AI turn replay panel
	_setup_ai_turn_replay_panel()

	# T7-19: Setup AI turn summary panel
	_setup_ai_turn_summary_panel()

	# T7-55: Setup spectator mode speed indicator
	_setup_spectator_speed_hud()

	# T7-36: Setup AI speed controls HUD
	_setup_ai_speed_hud()

	# On-demand AI suggestion button (revealed later for human-vs-AI games)
	_setup_ai_suggestion_button()

	# T7-36: _initialize_ai_player() ran above, before any of these HUD nodes
	# existed, so its own reveal/sync no-opped. Do it now that they are built.
	_refresh_ai_speed_hud()

	# Apply White Dwarf gothic UI theme
	_apply_white_dwarf_theme()

	# Enable autosave (saves every 5 minutes)
	SaveLoadManager.enable_autosave()
	print("Quick Save/Load enabled: [ key to save, ] key (or F9) to load")

	# Start replay recording if configured (auto for AI vs AI)
	_start_replay_recording_if_needed()

	# PM-4: sandbox marker + clean exit (no-op outside the plan editor)
	_setup_plan_editor_banner()

	# Final pass: ensure all UI panels render above board elements
	_ensure_ui_panels_on_top()

func _initialize_ai_player() -> void:
	# Configure AIPlayer autoload based on game_config from MainMenu
	var ai_player = get_node_or_null("/root/AIPlayer")
	if not ai_player:
		print("Main: AIPlayer autoload not found, skipping AI initialization")
		return

	var game_config = GameState.state.get("meta", {}).get("game_config", {})
	var p1_type = game_config.get("player1_type", "HUMAN")
	var p2_type = game_config.get("player2_type", "HUMAN")

	print("Main: Configuring AI Player - P1=%s, P2=%s" % [p1_type, p2_type])
	ai_player.configure({1: p1_type, 2: p2_type})

	# Load per-player AI profiles if configured
	var p1_profile = game_config.get("player1_ai_profile", "")
	var p2_profile = game_config.get("player2_ai_profile", "")
	if p1_profile != "" and p1_type == "AI":
		ai_player.load_player_profile(1, p1_profile)
		print("Main: Loaded AI profile '%s' for player 1" % p1_profile)
	if p2_profile != "" and p2_type == "AI":
		ai_player.load_player_profile(2, p2_profile)
		print("Main: Loaded AI profile '%s' for player 2" % p2_profile)

	# PM-7a: per-seat AI plan chosen in the menu. AFTER configure() for the same
	# reason the profiles are — configure() clears per-player plans and profiles,
	# so anything installed before it is thrown away.
	_apply_configured_plans(game_config, {1: p1_type, 2: p2_type})

	# Connect to AI deployment signal so we can create visual tokens
	if not ai_player.ai_unit_deployed.is_connected(_on_ai_unit_deployed):
		ai_player.ai_unit_deployed.connect(_on_ai_unit_deployed)
		print("Main: Connected to AIPlayer.ai_unit_deployed signal")

	# Connect to AI action signal so we can sync token positions after AI moves
	if not ai_player.ai_action_taken.is_connected(_on_ai_action_taken):
		ai_player.ai_action_taken.connect(_on_ai_action_taken)
		print("Main: Connected to AIPlayer.ai_action_taken signal")

	# T7-20: Connect to AI thinking signals for the thinking indicator
	if not ai_player.ai_turn_started.is_connected(_show_ai_thinking_indicator):
		ai_player.ai_turn_started.connect(_show_ai_thinking_indicator)
		print("Main: Connected to AIPlayer.ai_turn_started signal (T7-20)")
	if not ai_player.ai_turn_ended.is_connected(_on_ai_turn_ended):
		ai_player.ai_turn_ended.connect(_on_ai_turn_ended)
		print("Main: Connected to AIPlayer.ai_turn_ended signal (T7-20)")

	# T7-56: Connect turn history signal to replay panel
	if _ai_turn_replay_panel and ai_player.has_signal("turn_history_updated"):
		if not ai_player.turn_history_updated.is_connected(_ai_turn_replay_panel.refresh):
			ai_player.turn_history_updated.connect(_ai_turn_replay_panel.refresh)
			print("Main: Connected AIPlayer.turn_history_updated to replay panel (T7-56)")

	# T7-19: Connect ai_turn_ended to the turn summary panel
	if _ai_turn_summary_panel:
		if not ai_player.ai_turn_ended.is_connected(_ai_turn_summary_panel.show_summary):
			ai_player.ai_turn_ended.connect(_ai_turn_summary_panel.show_summary)
			print("Main: Connected AIPlayer.ai_turn_ended to turn summary panel (T7-19)")

	# AI actions, thinking, and phase headers are surfaced directly in the Game Log
	# panel (via GameEventLog) — there is no separate pop-up overlay anymore.

	# T7-36: Apply AI speed setting from game config
	var ai_speed = int(game_config.get("ai_speed", 1))  # Default: Normal (index 1)
	ai_player.set_ai_speed_preset(ai_speed)
	print("Main: T7-36 AI speed preset set to %s" % ai_player.get_ai_speed_name())

	# T7-36: Connect AI speed signals
	if not ai_player.ai_speed_changed.is_connected(_on_ai_speed_changed):
		ai_player.ai_speed_changed.connect(_on_ai_speed_changed)
	if not ai_player.step_by_step_waiting.is_connected(_on_step_by_step_waiting):
		ai_player.step_by_step_waiting.connect(_on_step_by_step_waiting)

	# T7-36: Sync the AI speed HUD. NOTE: in the _ready() path this runs before
	# _setup_ai_speed_hud()/_setup_ai_thinking_indicator() have built the nodes,
	# so it no-ops there — _ready() calls _refresh_ai_speed_hud() again after
	# they exist. It still matters on the mid-game reconfigure paths.
	_refresh_ai_speed_hud()

	# Reveal the on-demand AI suggestion button for human-vs-AI games
	refresh_ai_suggestion_button()

	# T7-55: Setup spectator mode if both players are AI
	if _is_spectator_mode:
		print("Main: T7-55 Spectator mode detected (AI vs AI)")
		# Connect spectator-specific signals
		if not ai_player.spectator_speed_changed.is_connected(_on_spectator_speed_changed):
			ai_player.spectator_speed_changed.connect(_on_spectator_speed_changed)
		if not ai_player.spectator_phase_summary.is_connected(_on_spectator_phase_summary):
			ai_player.spectator_phase_summary.connect(_on_spectator_phase_summary)

func _reinitialize_ai_after_load() -> void:
	"""SAVE-1: Re-initialize AI player after loading a save file.
	Uses reconfigure_ai_after_load() which cancels thinking, resets state, and
	reconfigures from loaded game_config WITHOUT triggering immediate evaluation.
	Also reconnects all AI signals to Main.gd UI elements."""
	var ai_player = get_node_or_null("/root/AIPlayer")
	if not ai_player:
		print("Main: AIPlayer autoload not found, skipping AI re-initialization after load")
		return

	var game_config = GameState.state.get("meta", {}).get("game_config", {})
	print("Main: SAVE-1 Re-initializing AI after load — config: P1=%s, P2=%s" % [
		game_config.get("player1_type", "HUMAN"),
		game_config.get("player2_type", "HUMAN")])

	# Use the dedicated load reconfiguration path
	if ai_player.has_method("reconfigure_ai_after_load"):
		ai_player.reconfigure_ai_after_load(game_config)
	else:
		# Fallback: use configure() if reconfigure_ai_after_load not available
		print("Main: WARNING — reconfigure_ai_after_load() not found, falling back to configure()")
		var p1_type = game_config.get("player1_type", "HUMAN")
		var p2_type = game_config.get("player2_type", "HUMAN")
		ai_player.configure({1: p1_type, 2: p2_type})

	# SAVE-7: Restore AI turn history from snapshot (after reconfigure clears it)
	var saved_ai_history = GameState.state.get("ai_turn_history", [])
	if not saved_ai_history.is_empty() and ai_player.has_method("restore_turn_history"):
		ai_player.restore_turn_history(saved_ai_history)
		print("Main: SAVE-7 Restored %d AI turn history entries after load" % saved_ai_history.size())

	# Reconnect AI signals (using is_connected checks to avoid duplicates)
	if not ai_player.ai_unit_deployed.is_connected(_on_ai_unit_deployed):
		ai_player.ai_unit_deployed.connect(_on_ai_unit_deployed)
	if not ai_player.ai_action_taken.is_connected(_on_ai_action_taken):
		ai_player.ai_action_taken.connect(_on_ai_action_taken)
	if not ai_player.ai_turn_started.is_connected(_show_ai_thinking_indicator):
		ai_player.ai_turn_started.connect(_show_ai_thinking_indicator)
	if not ai_player.ai_turn_ended.is_connected(_on_ai_turn_ended):
		ai_player.ai_turn_ended.connect(_on_ai_turn_ended)

	# T7-56: Reconnect turn history signal to replay panel
	if _ai_turn_replay_panel and ai_player.has_signal("turn_history_updated"):
		if not ai_player.turn_history_updated.is_connected(_ai_turn_replay_panel.refresh):
			ai_player.turn_history_updated.connect(_ai_turn_replay_panel.refresh)

	# T7-19: Reconnect to turn summary panel
	if _ai_turn_summary_panel:
		if not ai_player.ai_turn_ended.is_connected(_ai_turn_summary_panel.show_summary):
			ai_player.ai_turn_ended.connect(_ai_turn_summary_panel.show_summary)

	# AI actions/thinking are surfaced directly in the Game Log panel (no overlay).

	# T7-36: Reconnect speed signals
	if not ai_player.ai_speed_changed.is_connected(_on_ai_speed_changed):
		ai_player.ai_speed_changed.connect(_on_ai_speed_changed)
	if not ai_player.step_by_step_waiting.is_connected(_on_step_by_step_waiting):
		ai_player.step_by_step_waiting.connect(_on_step_by_step_waiting)

	# Update spectator/speed UI
	_refresh_ai_speed_hud()
	if _is_spectator_mode:
		if not ai_player.spectator_speed_changed.is_connected(_on_spectator_speed_changed):
			ai_player.spectator_speed_changed.connect(_on_spectator_speed_changed)
		if not ai_player.spectator_phase_summary.is_connected(_on_spectator_phase_summary):
			ai_player.spectator_phase_summary.connect(_on_spectator_phase_summary)

	# Re-sync the top-menu AI controls (suggestion button + speed dropdown) with
	# the loaded game's AI configuration.
	refresh_ai_suggestion_button()

	print("Main: SAVE-1 AI re-initialization after load complete")

func _on_ai_unit_deployed(player: int, unit_id: String) -> void:
	# Create visual tokens for an AI-deployed unit
	var unit = GameState.get_unit(unit_id)
	if unit.is_empty():
		push_error("Main: _on_ai_unit_deployed - unit not found: %s" % unit_id)
		return

	var unit_name = unit.get("meta", {}).get("name", unit_id)
	var models = unit.get("models", [])
	var tokens_created = 0

	print("Main: Creating visuals for AI-deployed unit %s (%s) with %d models" % [unit_name, unit_id, models.size()])

	for i in range(models.size()):
		var model = models[i]
		var pos = model.get("position")
		if pos != null and model.get("alive", true):
			var token = _create_token_visual(unit_id, model)
			if token:
				token_layer.add_child(token)
				var final_pos: Vector2
				if pos is Dictionary:
					final_pos = Vector2(pos.x, pos.y)
				else:
					final_pos = pos
				token.position = final_pos
				tokens_created += 1

	print("Main: Created %d token visuals for AI unit %s" % [tokens_created, unit_name])

	# Refresh the unit list and deployment progress so UI stays up to date
	refresh_unit_list()
	_update_deployment_progress()

func _on_ai_action_taken(_player: int, action: Dictionary, _description: String) -> void:
	# After AI actions that change unit positions, sync token visuals from GameState
	var action_type = action.get("type", "")
	var unit_id = action.get("unit_id", action.get("actor_unit_id", ""))

	# T7-58: Show charge arrow visuals when AI declares a charge
	if action_type == "DECLARE_CHARGE" and charge_controller and is_instance_valid(charge_controller):
		var charger_id = action.get("actor_unit_id", "")
		var target_ids = action.get("payload", {}).get("target_unit_ids", [])
		if charger_id != "" and target_ids.size() > 0:
			charge_controller.show_ai_charge_arrows(charger_id, target_ids)
			print("[Main] T7-58: Triggered AI charge arrows for %s -> %s" % [charger_id, str(target_ids)])

	# Movement-related actions that change model positions
	if action_type in ["CONFIRM_UNIT_MOVE", "REMAIN_STATIONARY", "CHARGE"]:
		if unit_id != "":
			# T-091: Capture pre-move token positions and spawn AI path visual
			# (token positions still hold the OLD positions; GameState already has the NEW)
			if action_type == "CONFIRM_UNIT_MOVE":
				_show_ai_movement_paths(unit_id, _player)
			# AIPlayer._execute_next_action emits ai_action_taken BEFORE the action is
			# routed, so GameState still holds the PRE-move positions right now. A
			# synchronous update_unit_visuals() would sync tokens to the old state — a
			# no-op. Defer the token sync to the end of the frame so it reads the
			# post-move state the phase writes in route_action.
			call_deferred("update_unit_visuals", unit_id)

	# Fight-phase PILE_IN / CONSOLIDATE move the chosen unit AND its attached
	# characters' models in ONE action (19.03 group move), but the action dict
	# carries only the BODYGUARD's unit_id. update_unit_visuals(unit_id) walked
	# that one unit's tokens, so an attached leader's token stayed stranded at
	# its pre-move position while GameState (and the combat) used the new one —
	# e.g. a Blade Champion attached to Custodian Guard never visibly piled in
	# when the AI's half of the Pile In step (12.02) ran first. Sync ALL tokens
	# in one pass instead (same approach as the AI charge-move fix): it tweens
	# every token to its state position, covering the leader with the
	# bodyguard. Deferred for the same pre-move-state reason as above.
	if action_type in ["PILE_IN", "CONSOLIDATE"]:
		call_deferred("_sync_all_token_positions")

	# Charge moves change model positions too, but the AI applies them directly
	# via NetworkIntegration.route_action — NOT through the ChargeController — so
	# the human charge path's refresh (_on_charge_action_requested ->
	# update_after_charge_action -> _recreate_unit_visuals) never runs for AI
	# charges. The result was the reported bug: a successful AI charge updated
	# GameState but the tokens only appeared to move at END_CHARGE (via the
	# _sync_all_token_positions call below), i.e. AFTER the AI had finished ALL of
	# its charges. Sync now so the charging unit (and any attached CHARACTER
	# riding along, plus target models killed by a charge-move mortal wound such
	# as Spiked Ram / Piston-driven Brutality) visibly moves into engagement
	# range BEFORE the AI declares its next charge. Deferred for the same reason
	# as the movement block above: ai_action_taken fires BEFORE route_action
	# applies the move, so GameState still holds the pre-move positions right now
	# — a synchronous sync would be a no-op. _sync_all_token_positions() (rather
	# than update_unit_visuals) tweens EVERY token to its state position, so the
	# rider character and any freshly-dead target models are handled in one pass.
	if action_type in ["APPLY_CHARGE_MOVE", "APPLY_HEROIC_INTERVENTION_MOVE"]:
		call_deferred("_sync_all_token_positions")

	# Phase-ending actions: sync ALL token positions to catch any missed updates
	if action_type in ["END_MOVEMENT", "END_CHARGE", "END_FIGHT", "END_SHOOTING"]:
		_sync_all_token_positions()
		_clear_ai_unit_highlights()

	# T7-52: Highlight the AI's active unit based on action type
	if unit_id != "" and action_type not in ["END_MOVEMENT", "END_SHOOTING", "END_CHARGE", "END_FIGHT", "END_SCORING"]:
		var highlight_color = _get_ai_action_highlight_color(action_type)
		if highlight_color != Color.TRANSPARENT:
			_show_ai_unit_highlight(unit_id, highlight_color)

	# Refresh UI after any AI action to keep unit list and phase UI current
	refresh_unit_list()
	update_ui()

func _on_ai_turn_ended(player: int, _action_summary: Array) -> void:
	# T7-20: Hide the AI thinking indicator when AI finishes its turn
	_hide_ai_thinking_indicator(player)
	# T7-52: Clear AI unit highlights when AI turn ends
	_clear_ai_unit_highlights()
	# T7-36: Hide step-by-step continue button when AI turn ends
	_hide_step_continue_button()

func _sync_all_token_positions() -> void:
	# T-049: tween tokens to their state-driven positions instead of snapping
	# (so opponent / AI moves are visible as smooth animations).
	for child in token_layer.get_children():
		# Resolve the node carrying unit/model metadata. Flat tokens (created by
		# _recreate_unit_visuals) carry the meta on the child itself; NESTED
		# deployment tokens (wrapper Node2D -> TokenVisual, created by
		# DeploymentController._create_token_visual) carry it on the first
		# grandchild. Scout-phase tokens are the nested deployment tokens
		# because nothing recreates them as flat between deployment and scout,
		# so we must handle both forms here — otherwise an uncommitted/invalid
		# scout drag leaves the nested token stranded at the moved position
		# while GameState keeps the original, and the movement phase then
		# targets the stale coordinate. We always reposition the direct child
		# (the wrapper for nested tokens), matching how the drag/reset code
		# repositions tokens.
		var meta_node = child
		if not (child.has_meta("unit_id") and child.has_meta("model_id")) and child.get_child_count() > 0:
			var inner = child.get_child(0)
			if inner.has_meta("unit_id") and inner.has_meta("model_id"):
				meta_node = inner
		if meta_node.has_meta("unit_id") and meta_node.has_meta("model_id"):
			var unit_id = meta_node.get_meta("unit_id")
			var model_id = meta_node.get_meta("model_id")
			var unit = GameState.get_unit(unit_id)
			if unit.is_empty():
				continue
			for model in unit.get("models", []):
				if model.get("id", "") == model_id:
					var pos = model.get("position")
					if pos != null:
						var target_pos: Vector2
						if pos is Dictionary:
							target_pos = Vector2(pos.x, pos.y)
						else:
							target_pos = pos
						_tween_token_to(child, target_pos)
					if not model.get("alive", true):
						child.visible = false
					break

func _setup_deployment_progress_indicator() -> void:
	# Create a panel that sits just below HUD_Bottom (which has been moved to the top)
	deployment_progress_container = PanelContainer.new()
	deployment_progress_container.name = "DeploymentProgressContainer"
	# Position below HUD_Bottom (top bar is 0-100px, so we start at 100)
	# Inset from sides to avoid overlapping left/right HUD panels (400px each)
	deployment_progress_container.anchor_left = 0.0
	deployment_progress_container.anchor_right = 1.0
	deployment_progress_container.anchor_top = 0.0
	deployment_progress_container.anchor_bottom = 0.0
	deployment_progress_container.offset_left = 400.0
	deployment_progress_container.offset_right = -400.0
	deployment_progress_container.offset_top = 100.0
	deployment_progress_container.offset_bottom = 160.0
	deployment_progress_container.visible = false
	var dp_style = StyleBoxFlat.new()
	dp_style.bg_color = Color(0.06, 0.05, 0.04, 0.95)
	dp_style.border_color = Color(WhiteDwarfTheme.WH_GOLD.r, WhiteDwarfTheme.WH_GOLD.g, WhiteDwarfTheme.WH_GOLD.b, 0.4)
	dp_style.set_border_width_all(1)
	dp_style.set_corner_radius_all(3)
	dp_style.set_content_margin_all(4)
	deployment_progress_container.add_theme_stylebox_override("panel", dp_style)
	add_child(deployment_progress_container)

	var margin = MarginContainer.new()
	margin.add_theme_constant_override("margin_left", 12)
	margin.add_theme_constant_override("margin_right", 12)
	margin.add_theme_constant_override("margin_top", 4)
	margin.add_theme_constant_override("margin_bottom", 4)
	deployment_progress_container.add_child(margin)

	var hbox = HBoxContainer.new()
	hbox.add_theme_constant_override("separation", 24)
	margin.add_child(hbox)

	# Player 1 progress section
	var p1_vbox = VBoxContainer.new()
	p1_vbox.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	p1_vbox.add_theme_constant_override("separation", 2)
	hbox.add_child(p1_vbox)

	p1_progress_label = Label.new()
	p1_progress_label.text = "Player 1 (Defender): 0/0 units deployed"
	p1_progress_label.add_theme_color_override("font_color", FactionPalettes.get_player_color(1))
	p1_progress_label.add_theme_font_size_override("font_size", 17)
	if FactionPalettes.FONT_RAJDHANI_SEMIBOLD:
		p1_progress_label.add_theme_font_override("font", FactionPalettes.FONT_RAJDHANI_SEMIBOLD)
	p1_vbox.add_child(p1_progress_label)

	p1_progress_bar = ProgressBar.new()
	p1_progress_bar.min_value = 0
	p1_progress_bar.max_value = 1
	p1_progress_bar.value = 0
	p1_progress_bar.custom_minimum_size = Vector2(0, 16)
	p1_progress_bar.show_percentage = false
	p1_vbox.add_child(p1_progress_bar)

	# Player 2 progress section
	var p2_vbox = VBoxContainer.new()
	p2_vbox.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	p2_vbox.add_theme_constant_override("separation", 2)
	hbox.add_child(p2_vbox)

	p2_progress_label = Label.new()
	p2_progress_label.text = "Player 2 (Attacker): 0/0 units deployed"
	p2_progress_label.add_theme_color_override("font_color", FactionPalettes.get_player_color(2))
	p2_progress_label.add_theme_font_size_override("font_size", 17)
	if FactionPalettes.FONT_RAJDHANI_SEMIBOLD:
		p2_progress_label.add_theme_font_override("font", FactionPalettes.FONT_RAJDHANI_SEMIBOLD)
	p2_vbox.add_child(p2_progress_label)

	p2_progress_bar = ProgressBar.new()
	p2_progress_bar.min_value = 0
	p2_progress_bar.max_value = 1
	p2_progress_bar.value = 0
	p2_progress_bar.custom_minimum_size = Vector2(0, 16)
	p2_progress_bar.show_percentage = false
	p2_vbox.add_child(p2_progress_bar)

	# Apply themed styling to the progress bars
	_style_deployment_progress_bar(p1_progress_bar, WhiteDwarfTheme.P1_FILL, WhiteDwarfTheme.P1_BORDER)
	_style_deployment_progress_bar(p2_progress_bar, WhiteDwarfTheme.P2_FILL, WhiteDwarfTheme.P2_BORDER)

	print("Main: Deployment progress indicator created")

func _style_deployment_progress_bar(bar: ProgressBar, fill_color: Color, border_color: Color) -> void:
	# Background style
	var bg_style = StyleBoxFlat.new()
	bg_style.bg_color = Color(0.08, 0.07, 0.05, 0.9)
	bg_style.border_color = border_color.darkened(0.3)
	bg_style.set_border_width_all(1)
	bg_style.set_corner_radius_all(3)
	bar.add_theme_stylebox_override("background", bg_style)

	# Fill style
	var fill_style = StyleBoxFlat.new()
	fill_style.bg_color = fill_color.lightened(0.2)
	fill_style.border_color = border_color
	fill_style.set_border_width_all(1)
	fill_style.set_corner_radius_all(3)
	bar.add_theme_stylebox_override("fill", fill_style)

func _update_deployment_progress() -> void:
	# PM-6: the intent painter appears once the editor's board is fully laid
	# out. Hooked here because this already runs after every placement; a no-op
	# outside a plan-editor session.
	_refresh_intent_painter()
	# Saved Deployments: keep the live record + the "Place from saved" button
	# in step with every placement (this runs after each one).
	_capture_live_deployment_snapshots()
	_refresh_saved_deployment_place_button()

	if not deployment_progress_container:
		return

	var p1_progress = GameState.get_deployment_progress(1)
	var p2_progress = GameState.get_deployment_progress(2)

	# Update Player 1
	var p1_reserves_text = " (%d in reserves)" % p1_progress.in_reserves if p1_progress.in_reserves > 0 else ""
	p1_progress_label.text = "Player 1 (Defender): %d/%d units deployed%s" % [p1_progress.deployed, p1_progress.total, p1_reserves_text]
	if p1_progress.total > 0:
		p1_progress_bar.max_value = p1_progress.total
		p1_progress_bar.value = p1_progress.deployed
	else:
		p1_progress_bar.max_value = 1
		p1_progress_bar.value = 0

	# Update Player 2
	var p2_reserves_text = " (%d in reserves)" % p2_progress.in_reserves if p2_progress.in_reserves > 0 else ""
	p2_progress_label.text = "Player 2 (Attacker): %d/%d units deployed%s" % [p2_progress.deployed, p2_progress.total, p2_reserves_text]
	if p2_progress.total > 0:
		p2_progress_bar.max_value = p2_progress.total
		p2_progress_bar.value = p2_progress.deployed
	else:
		p2_progress_bar.max_value = 1
		p2_progress_bar.value = 0

	print("Main: Deployment progress updated - P1: %d/%d, P2: %d/%d" % [p1_progress.deployed, p1_progress.total, p2_progress.deployed, p2_progress.total])

func _setup_waiting_for_opponent_overlay() -> void:
	# T5-MP6: Create a prominent "Waiting for Opponent" overlay for multiplayer deployment
	# This overlay is shown when it's the opponent's turn to deploy, providing clear visual
	# feedback instead of just a passive text item in the right panel.
	waiting_overlay = PanelContainer.new()
	waiting_overlay.name = "WaitingForOpponentOverlay"
	# Center the overlay horizontally, position it in the upper-middle area of the screen
	waiting_overlay.anchor_left = 0.25
	waiting_overlay.anchor_right = 0.75
	waiting_overlay.anchor_top = 0.0
	waiting_overlay.anchor_bottom = 0.0
	waiting_overlay.offset_top = 170.0  # Below deployment progress bar (100-160)
	waiting_overlay.offset_bottom = 250.0
	waiting_overlay.visible = false
	waiting_overlay.mouse_filter = Control.MOUSE_FILTER_IGNORE

	# Apply a distinct banner style — dark background with gold border
	var banner_style = StyleBoxFlat.new()
	banner_style.bg_color = Color(0.12, 0.08, 0.05, 0.95)
	banner_style.border_color = _WhiteDwarfTheme.WH_GOLD
	banner_style.set_border_width_all(2)
	banner_style.border_width_top = 3
	banner_style.border_width_bottom = 3
	banner_style.set_corner_radius_all(6)
	banner_style.set_content_margin_all(8)
	waiting_overlay.add_theme_stylebox_override("panel", banner_style)

	var vbox = VBoxContainer.new()
	vbox.alignment = BoxContainer.ALIGNMENT_CENTER
	vbox.add_theme_constant_override("separation", 4)
	waiting_overlay.add_child(vbox)

	# Main waiting text
	waiting_overlay_label = Label.new()
	waiting_overlay_label.text = "Waiting for opponent to deploy..."
	waiting_overlay_label.horizontal_alignment = HORIZONTAL_ALIGNMENT_CENTER
	waiting_overlay_label.add_theme_color_override("font_color", _WhiteDwarfTheme.WH_PARCHMENT)
	waiting_overlay_label.add_theme_font_size_override("font_size", 23)
	vbox.add_child(waiting_overlay_label)

	# Timer countdown label
	waiting_overlay_timer_label = Label.new()
	waiting_overlay_timer_label.text = ""
	waiting_overlay_timer_label.horizontal_alignment = HORIZONTAL_ALIGNMENT_CENTER
	waiting_overlay_timer_label.add_theme_color_override("font_color", _WhiteDwarfTheme.WH_GOLD)
	waiting_overlay_timer_label.add_theme_font_size_override("font_size", 18)
	vbox.add_child(waiting_overlay_timer_label)

	add_child(waiting_overlay)
	print("Main: Waiting-for-opponent overlay created (T5-MP6)")

func _update_waiting_for_opponent_overlay() -> void:
	# T5-MP6 + T5-MP8: Show/hide the waiting overlay for ALL phases in multiplayer
	if not waiting_overlay:
		return

	var network_manager = get_node_or_null("/root/NetworkManager")
	var is_multiplayer = network_manager and network_manager.is_networked()

	if not is_multiplayer:
		_hide_waiting_overlay()
		return

	var is_my_turn = network_manager.is_local_player_turn()
	if is_my_turn:
		_hide_waiting_overlay()
		return
	# The local (non-active) player is making a RAPID INGRESS set-up (15.07) —
	# it is their decision now, not the opponent's.
	if _rapid_ingress_unit_id != "":
		_hide_waiting_overlay()
		return

	# It's opponent's turn — show the overlay with phase-appropriate text
	var active_player = GameState.get_active_player()
	var local_player = network_manager.get_local_player()
	var phase_name = _get_phase_label_text(current_phase)

	if current_phase == GameStateData.Phase.DEPLOYMENT:
		var opponent_role = "Defender" if active_player == 1 else "Attacker"
		waiting_overlay_label.text = "Waiting for Player %d (%s) to deploy..." % [active_player, opponent_role]
	else:
		waiting_overlay_label.text = "Waiting for Player %d — %s" % [active_player, phase_name]

	# Update turn timer countdown if available
	var time_left = network_manager.get_turn_time_remaining()
	if time_left >= 0:
		var seconds = int(time_left)
		waiting_overlay_timer_label.text = "Turn timer: %d:%02d remaining" % [seconds / 60, seconds % 60]
		waiting_overlay_timer_label.visible = true
		# Color-code the timer text
		if seconds <= 15:
			waiting_overlay_timer_label.add_theme_color_override("font_color", Color(1.0, 0.3, 0.3))
		elif seconds <= 30:
			waiting_overlay_timer_label.add_theme_color_override("font_color", Color(1.0, 0.85, 0.2))
		else:
			waiting_overlay_timer_label.add_theme_color_override("font_color", _WhiteDwarfTheme.WH_GOLD)
	else:
		waiting_overlay_timer_label.visible = false

	if not waiting_overlay.visible:
		waiting_overlay.visible = true
		_start_waiting_overlay_pulse()
		print("Main: Showing waiting-for-opponent overlay (Player %d in %s, you are Player %d)" % [active_player, phase_name, local_player])

func _hide_waiting_overlay() -> void:
	if waiting_overlay and waiting_overlay.visible:
		waiting_overlay.visible = false
		_stop_waiting_overlay_pulse()
		_stop_opponent_zone_pulse()

func _start_waiting_overlay_pulse() -> void:
	# Subtle pulse animation on the overlay border to indicate activity
	if _waiting_overlay_pulse_tween:
		_waiting_overlay_pulse_tween.kill()
	_waiting_overlay_pulse_tween = create_tween().set_loops()
	_waiting_overlay_pulse_tween.tween_property(waiting_overlay, "modulate", Color(1, 1, 1, 0.7), 1.2).set_trans(Tween.TRANS_SINE)
	_waiting_overlay_pulse_tween.tween_property(waiting_overlay, "modulate", Color(1, 1, 1, 1.0), 1.2).set_trans(Tween.TRANS_SINE)

	# Also pulse the opponent's deployment zone (only during deployment)
	if current_phase == GameStateData.Phase.DEPLOYMENT:
		_start_opponent_zone_pulse()

func _stop_waiting_overlay_pulse() -> void:
	if _waiting_overlay_pulse_tween:
		_waiting_overlay_pulse_tween.kill()
		_waiting_overlay_pulse_tween = null
	if waiting_overlay:
		waiting_overlay.modulate = Color(1, 1, 1, 1)

func _start_opponent_zone_pulse() -> void:
	# Subtle pulse animation on the opponent's deployment zone to show activity
	var active_player = GameState.get_active_player()
	var zone = p1_zone if active_player == 1 else p2_zone
	if not zone:
		return

	if _opponent_zone_pulse_tween:
		_opponent_zone_pulse_tween.kill()

	# Store the base modulate so we pulse around it
	var base_alpha = zone.modulate.a
	var bright_color = zone.modulate
	bright_color.a = min(base_alpha + 0.25, 1.0)
	var dim_color = zone.modulate
	dim_color.a = max(base_alpha - 0.1, 0.15)

	_opponent_zone_pulse_tween = create_tween().set_loops()
	_opponent_zone_pulse_tween.tween_property(zone, "modulate:a", bright_color.a, 1.0).set_trans(Tween.TRANS_SINE)
	_opponent_zone_pulse_tween.tween_property(zone, "modulate:a", dim_color.a, 1.0).set_trans(Tween.TRANS_SINE)

func _stop_opponent_zone_pulse() -> void:
	if _opponent_zone_pulse_tween:
		_opponent_zone_pulse_tween.kill()
		_opponent_zone_pulse_tween = null
	# Restore zone modulates via the normal visibility function
	if current_phase == GameStateData.Phase.DEPLOYMENT:
		update_deployment_zone_visibility()

# =============================================================================
# MA-42: Reactive Stratagem Blocking Overlay
# =============================================================================

func _setup_reactive_stratagem_overlay() -> void:
	# MA-42: Full-screen semi-transparent overlay that blocks active player input
	# while the non-active player is deciding on a reactive stratagem.
	_reactive_stratagem_overlay = ColorRect.new()
	_reactive_stratagem_overlay.name = "ReactiveStratagemOverlay"
	_reactive_stratagem_overlay.anchor_left = 0.0
	_reactive_stratagem_overlay.anchor_right = 1.0
	_reactive_stratagem_overlay.anchor_top = 0.0
	_reactive_stratagem_overlay.anchor_bottom = 1.0
	_reactive_stratagem_overlay.color = REACTIVE_OVERLAY_DIM
	_reactive_stratagem_overlay.mouse_filter = Control.MOUSE_FILTER_STOP  # Block all input
	_reactive_stratagem_overlay.visible = false
	# Board CLICKS stay blocked, but looking is not acting: the overlay forwards
	# camera-only gestures (wheel zoom, middle/right drag-pan) to the view so a
	# player facing a reactive decision can actually SEE the board it is about.
	# Without this the wheel died on the overlay and the player's zoom attempt
	# did nothing at all (2026-08-04 report).
	_reactive_stratagem_overlay.gui_input.connect(_on_reactive_overlay_gui_input)
	add_child(_reactive_stratagem_overlay)

	# Banner panel, docked just under the top HUD strip (LIVE-9): it used to sit
	# across the middle of the board (anchor 0.35) and hid exactly the units the
	# stratagem decision is about. Same slot as the Examine Board bar, which
	# replaces it while the decider looks around.
	_reactive_stratagem_overlay_panel = PanelContainer.new()
	_reactive_stratagem_overlay_panel.name = "ReactiveStratagemBanner"
	_reactive_stratagem_overlay_panel.anchor_left = 0.25
	_reactive_stratagem_overlay_panel.anchor_right = 0.75
	_reactive_stratagem_overlay_panel.anchor_top = 0.0
	_reactive_stratagem_overlay_panel.anchor_bottom = 0.0
	_reactive_stratagem_overlay_panel.offset_top = DialogConstants.TOP_HUD_CLEARANCE + 12
	_reactive_stratagem_overlay_panel.offset_bottom = DialogConstants.TOP_HUD_CLEARANCE + 12 + 96
	_reactive_stratagem_overlay_panel.mouse_filter = Control.MOUSE_FILTER_IGNORE

	var banner_style = StyleBoxFlat.new()
	banner_style.bg_color = Color(0.12, 0.08, 0.05, 0.97)
	banner_style.border_color = _WhiteDwarfTheme.WH_GOLD
	banner_style.set_border_width_all(3)
	banner_style.set_corner_radius_all(8)
	banner_style.set_content_margin_all(16)
	_reactive_stratagem_overlay_panel.add_theme_stylebox_override("panel", banner_style)

	var vbox = VBoxContainer.new()
	vbox.alignment = BoxContainer.ALIGNMENT_CENTER
	vbox.add_theme_constant_override("separation", 8)
	_reactive_stratagem_overlay_panel.add_child(vbox)

	# Main text
	_reactive_stratagem_overlay_label = Label.new()
	_reactive_stratagem_overlay_label.text = "Waiting for opponent's stratagem decision..."
	_reactive_stratagem_overlay_label.horizontal_alignment = HORIZONTAL_ALIGNMENT_CENTER
	_reactive_stratagem_overlay_label.add_theme_color_override("font_color", _WhiteDwarfTheme.WH_PARCHMENT)
	_reactive_stratagem_overlay_label.add_theme_font_size_override("font_size", 24)
	vbox.add_child(_reactive_stratagem_overlay_label)

	# Timer label
	_reactive_stratagem_overlay_timer_label = Label.new()
	_reactive_stratagem_overlay_timer_label.text = ""
	_reactive_stratagem_overlay_timer_label.horizontal_alignment = HORIZONTAL_ALIGNMENT_CENTER
	_reactive_stratagem_overlay_timer_label.add_theme_color_override("font_color", _WhiteDwarfTheme.WH_GOLD)
	_reactive_stratagem_overlay_timer_label.add_theme_font_size_override("font_size", 20)
	vbox.add_child(_reactive_stratagem_overlay_timer_label)

	_reactive_stratagem_overlay.add_child(_reactive_stratagem_overlay_panel)

	# "Examine Board" bar — the way BACK from a board look. Parented to the
	# overlay so it draws (and picks input) above it even while the overlay is
	# transparent; hidden until begin_board_examine().
	_build_board_examine_bar()

	# Safety-net timer — see _reactive_stratagem_safety_timer declaration. One-shot;
	# (re)started every time the overlay is shown, cancelled when it is hidden.
	_reactive_stratagem_safety_timer = Timer.new()
	_reactive_stratagem_safety_timer.name = "ReactiveStratagemSafetyTimer"
	_reactive_stratagem_safety_timer.one_shot = true
	_reactive_stratagem_safety_timer.wait_time = REACTIVE_STRATAGEM_SAFETY_SECONDS
	_reactive_stratagem_safety_timer.timeout.connect(_on_reactive_stratagem_safety_timeout)
	add_child(_reactive_stratagem_safety_timer)

	print("Main: MA-42 Reactive stratagem blocking overlay created")

func show_reactive_stratagem_waiting(stratagem_name: String = "stratagem", decider_player: int = 0) -> void:
	# MA-42: Show blocking overlay to the active player while opponent decides
	if not _reactive_stratagem_overlay:
		return
	_reactive_stratagem_pending = true
	# Every reactive window (saves, Overwatch, Heroic Intervention,
	# Counter-Offensive, Rapid Ingress) belongs to the NON-active player. In
	# play-and-pass both players share the screen, so "opponent" is wrong —
	# name the person whose decision it is. Generic stratagem windows pass the
	# decider explicitly (it can be the active player's opponent OR, for an
	# either-turn window, a non-active fighter's owner).
	var handoff_mgr = get_node_or_null("/root/HandoffManager")
	if handoff_mgr and handoff_mgr.is_local_hotseat():
		var decider: int = decider_player if decider_player > 0 else 3 - GameState.get_active_player()
		var decider_name: String = GameState.get_player_display_name(decider)
		_reactive_stratagem_overlay_label.text = "%s (%s) — %s decision" % [
			decider_name, GameState.get_faction_name(decider), stratagem_name]
		_reactive_stratagem_overlay_timer_label.text = "%s decides in the dialog — the game continues when they respond." % decider_name
	else:
		_reactive_stratagem_overlay_label.text = "Waiting for opponent's %s decision..." % stratagem_name
		_reactive_stratagem_overlay_timer_label.text = "Your opponent is deciding — the game continues when they respond."
	_reactive_stratagem_overlay.visible = true

	# (Re)arm the safety-net auto-dismiss so a lost hide-callback can never leave
	# the input-blocking overlay up forever.
	if _reactive_stratagem_safety_timer and is_instance_valid(_reactive_stratagem_safety_timer):
		_reactive_stratagem_safety_timer.start(REACTIVE_STRATAGEM_SAFETY_SECONDS)

	# Start pulse animation
	if _reactive_stratagem_overlay_pulse_tween:
		_reactive_stratagem_overlay_pulse_tween.kill()
	_reactive_stratagem_overlay_pulse_tween = create_tween().set_loops()
	_reactive_stratagem_overlay_pulse_tween.tween_property(
		_reactive_stratagem_overlay_panel, "modulate", Color(1, 1, 1, 0.7), 1.2
	).set_trans(Tween.TRANS_SINE)
	_reactive_stratagem_overlay_pulse_tween.tween_property(
		_reactive_stratagem_overlay_panel, "modulate", Color(1, 1, 1, 1.0), 1.2
	).set_trans(Tween.TRANS_SINE)

	print("Main: MA-42 Showing reactive stratagem blocking overlay (%s)" % stratagem_name)

func hide_reactive_stratagem_waiting() -> void:
	# MA-42: Hide the blocking overlay when the decision is made or timer expires
	if not _reactive_stratagem_overlay:
		return
	# Always tear down examine mode, even on the early-outs below: the "Back to
	# the decision" bar must never outlive the decision it points at.
	end_board_examine()
	_reactive_decision_dialog = null
	if not _reactive_stratagem_pending:
		return
	_reactive_stratagem_pending = false
	_reactive_stratagem_overlay.visible = false
	if _reactive_stratagem_safety_timer and is_instance_valid(_reactive_stratagem_safety_timer):
		_reactive_stratagem_safety_timer.stop()
	if _reactive_stratagem_overlay_pulse_tween:
		_reactive_stratagem_overlay_pulse_tween.kill()
		_reactive_stratagem_overlay_pulse_tween = null
	if _reactive_stratagem_overlay_panel:
		_reactive_stratagem_overlay_panel.modulate = Color(1, 1, 1, 1)
	print("Main: MA-42 Hiding reactive stratagem blocking overlay")

func _on_reactive_stratagem_safety_timeout() -> void:
	# Safety net: the owning controller never called hide_reactive_stratagem_waiting()
	# (e.g. its decision dialog was orphaned by a phase transition). Force the
	# input-blocking overlay down so the player is never permanently locked out.
	# This only clears the UI — the reactive window's own resolution path already
	# resolved (or will resolve) the game state via the decision dialog / AI path.
	if not _reactive_stratagem_pending:
		return
	# DEFENDER CONTROL: the reactive dialogs no longer auto-decline, so a window
	# still open after 2 minutes is a player thinking (or examining the board),
	# not a stuck overlay. Tearing the block down under them would let the
	# ACTIVE player click the battlefield mid-decision. Re-arm instead; the
	# force-hide is reserved for a genuinely orphaned overlay (no live dialog).
	if is_instance_valid(_reactive_decision_dialog):
		if _reactive_stratagem_safety_timer and is_instance_valid(_reactive_stratagem_safety_timer):
			_reactive_stratagem_safety_timer.start(REACTIVE_STRATAGEM_SAFETY_SECONDS)
		print("Main: Reactive stratagem overlay safety-timeout — decision dialog still open, re-arming")
		return
	push_warning("Main: Reactive stratagem overlay safety-timeout fired — force-hiding stuck blocking overlay")
	print("Main: Reactive stratagem overlay safety-timeout fired — force-hiding stuck blocking overlay")
	hide_reactive_stratagem_waiting()

# =============================================================================
# "Examine Board" mode for reactive decision windows (2026-08-04)
# =============================================================================
# A reactive window ("do you want to Leap to Defend?") asks a question about the
# BOARD, but the dialog plus the MA-42 dim covered it, and the wheel died on the
# overlay so the player could not even zoom out to look. The dialog now carries
# an "Examine Board" toggle (ReactiveDecisionUI) which hides itself and calls in
# here: the dim drops to fully transparent, a "Back to the decision" bar takes
# the banner's place, and camera gestures are forwarded through the overlay.
# Board clicks stay blocked throughout — the player can look, not act.

const REACTIVE_OVERLAY_DIM := Color(0.0, 0.0, 0.0, 0.45)
const REACTIVE_OVERLAY_CLEAR := Color(0.0, 0.0, 0.0, 0.0)

func _build_board_examine_bar() -> void:
	_board_examine_bar = PanelContainer.new()
	_board_examine_bar.name = "BoardExamineBar"
	# Top-center strip: out of the way of the board, impossible to miss.
	_board_examine_bar.anchor_left = 0.5
	_board_examine_bar.anchor_right = 0.5
	_board_examine_bar.anchor_top = 0.0
	_board_examine_bar.anchor_bottom = 0.0
	_board_examine_bar.offset_left = -320
	_board_examine_bar.offset_right = 320
	# Clear the top HUD strip so the bar never sits on the phase/CP readout the
	# player is also checking while they look around.
	_board_examine_bar.offset_top = DialogConstants.TOP_HUD_CLEARANCE + 12
	_board_examine_bar.offset_bottom = DialogConstants.TOP_HUD_CLEARANCE + 92
	_board_examine_bar.mouse_filter = Control.MOUSE_FILTER_STOP
	_board_examine_bar.visible = false

	var style = StyleBoxFlat.new()
	style.bg_color = Color(0.12, 0.08, 0.05, 0.97)
	style.border_color = _WhiteDwarfTheme.WH_GOLD
	style.set_border_width_all(3)
	style.set_corner_radius_all(8)
	style.set_content_margin_all(10)
	_board_examine_bar.add_theme_stylebox_override("panel", style)

	var vbox = VBoxContainer.new()
	vbox.name = "Content"
	vbox.alignment = BoxContainer.ALIGNMENT_CENTER
	vbox.add_theme_constant_override("separation", 6)
	_board_examine_bar.add_child(vbox)

	_board_examine_label = Label.new()
	_board_examine_label.name = "BoardExamineLabel"
	_board_examine_label.text = "Examining the board — your decision is on hold"
	_board_examine_label.horizontal_alignment = HORIZONTAL_ALIGNMENT_CENTER
	_board_examine_label.add_theme_color_override("font_color", _WhiteDwarfTheme.WH_PARCHMENT)
	_board_examine_label.add_theme_font_size_override("font_size", 19)
	vbox.add_child(_board_examine_label)

	_board_examine_button = Button.new()
	_board_examine_button.name = "BoardExamineReturnButton"
	_board_examine_button.text = "◀  Back to the decision"
	_board_examine_button.custom_minimum_size = Vector2(300, 34)
	_board_examine_button.size_flags_horizontal = Control.SIZE_SHRINK_CENTER
	_board_examine_button.tooltip_text = "Return to the stratagem window (Escape also works). Nothing has been decided."
	_board_examine_button.pressed.connect(_on_board_examine_return_pressed)
	vbox.add_child(_board_examine_button)

	_reactive_stratagem_overlay.add_child(_board_examine_bar)


## Called by ReactiveDecisionUI when the player toggles "Examine Board" on.
## `on_return` is invoked when they come back (bar button or Escape).
func begin_board_examine(decision_label: String, on_return: Callable) -> void:
	if not _reactive_stratagem_overlay:
		return
	_board_examine_return = on_return
	_board_examine_active = true
	_board_examine_dragging = false
	# Un-dim: the whole point is to SEE the board. The overlay stays visible (and
	# MOUSE_FILTER_STOP) so board clicks are still swallowed.
	_reactive_stratagem_overlay.color = REACTIVE_OVERLAY_CLEAR
	_reactive_stratagem_overlay.visible = true
	if _reactive_stratagem_overlay_panel:
		_reactive_stratagem_overlay_panel.visible = false
	if _reactive_stratagem_overlay_pulse_tween:
		_reactive_stratagem_overlay_pulse_tween.kill()
		_reactive_stratagem_overlay_pulse_tween = null
	if _board_examine_label:
		_board_examine_label.text = "Examining the board — your %s decision is on hold" % decision_label
	if _board_examine_button:
		_board_examine_button.text = "◀  Back to the %s decision" % decision_label
	if _board_examine_bar:
		_board_examine_bar.visible = true
		# Pulse the way back so it reads as the live affordance, not chrome.
		if _board_examine_pulse_tween:
			_board_examine_pulse_tween.kill()
		_board_examine_pulse_tween = create_tween().set_loops()
		_board_examine_pulse_tween.tween_property(_board_examine_bar, "modulate", Color(1, 1, 1, 0.75), 1.0).set_trans(Tween.TRANS_SINE)
		_board_examine_pulse_tween.tween_property(_board_examine_bar, "modulate", Color(1, 1, 1, 1.0), 1.0).set_trans(Tween.TRANS_SINE)
	print("Main: board-examine mode ON (%s decision held)" % decision_label)


## Restore the dim + banner and drop the examine bar. Idempotent.
func end_board_examine() -> void:
	if not _board_examine_active:
		return
	_board_examine_active = false
	_board_examine_dragging = false
	_board_examine_return = Callable()
	if _board_examine_pulse_tween:
		_board_examine_pulse_tween.kill()
		_board_examine_pulse_tween = null
	if _board_examine_bar:
		_board_examine_bar.visible = false
		_board_examine_bar.modulate = Color(1, 1, 1, 1)
	if _reactive_stratagem_overlay:
		_reactive_stratagem_overlay.color = REACTIVE_OVERLAY_DIM
		# begin_board_examine() forces the overlay visible even when no MA-42
		# "waiting" block was up (e.g. the human's OWN window vs the AI). Only
		# keep it up if a waiting block is genuinely pending — otherwise the
		# input-blocking overlay (with its stale "Waiting for opponent's
		# stratagem decision..." banner) outlived the decision and soft-locked
		# the game (2026-10-22 report).
		_reactive_stratagem_overlay.visible = _reactive_stratagem_pending
	if _reactive_stratagem_overlay_panel:
		_reactive_stratagem_overlay_panel.visible = true
	print("Main: board-examine mode OFF (blocking overlay %s)" % ("kept" if _reactive_stratagem_pending else "hidden"))


func is_board_examining() -> bool:
	return _board_examine_active


func _on_board_examine_return_pressed() -> void:
	var cb := _board_examine_return
	# end_board_examine() clears the callable, so grab it first; the dialog's own
	# set_examining(false) re-shows the window and calls back in here.
	if cb.is_valid():
		cb.call()
	else:
		end_board_examine()


## Register the dialog the blocking overlay is currently held open for, so the
## safety timer can tell "player is still deciding" from "overlay is orphaned".
func set_reactive_decision_dialog(dialog: Window) -> void:
	_reactive_decision_dialog = dialog


## One mouse-wheel notch of camera zoom, anchored on `screen_anchor` (root
## viewport coordinates). Public because an embedded dialog Window swallows
## EVERY mouse event while it is focused — including notches over the board
## behind it — so those windows hand the wheel back to the board through here
## (ReactiveDecisionUI.forward_camera_wheel). Returns true if the view moved.
func zoom_camera_notch(zoom_in: bool, screen_anchor: Vector2) -> bool:
	var factor: float = WHEEL_ZOOM_FACTOR if zoom_in else 1.0 / WHEEL_ZOOM_FACTOR
	note_camera_gesture("zoom_in" if zoom_in else "zoom_out")
	if _zoom_about(view_zoom * factor, screen_anchor):
		update_view_transform()
		return true
	return false


## Camera-only passthrough on the blocking overlay. The overlay exists to stop
## the board being CLICKED during someone else's decision window; it was also
## silently eating the mouse wheel, so a player who tried to zoom out to see the
## board got nothing (and, before this change, lost the stratagem to the
## 5-second auto-decline while they fiddled). Looking is not acting.
##
## This fires while the decision dialog is HIDDEN — i.e. board-examine mode, and
## the attacker-side wait. While the dialog Window itself is up the engine routes
## every mouse event into that sub-window instead, so the wheel is forwarded from
## there (ReactiveDecisionUI.forward_camera_wheel) rather than here.
func _on_reactive_overlay_gui_input(event: InputEvent) -> void:
	if event is InputEventMouseButton:
		var mb := event as InputEventMouseButton
		if mb.pressed and (mb.button_index == MOUSE_BUTTON_WHEEL_UP or mb.button_index == MOUSE_BUTTON_WHEEL_DOWN):
			print("Main: reactive overlay forwarding wheel %d to camera (examining=%s)" % [mb.button_index, str(_board_examine_active)])
			zoom_camera_notch(mb.button_index == MOUSE_BUTTON_WHEEL_UP, get_viewport().get_mouse_position())
			_reactive_stratagem_overlay.accept_event()
			return
		# Drag-pan only while examining: during the dimmed wait a stray drag on
		# the block should stay inert.
		if _board_examine_active and (mb.button_index == MOUSE_BUTTON_MIDDLE or mb.button_index == MOUSE_BUTTON_RIGHT):
			_board_examine_dragging = mb.pressed
			_reactive_stratagem_overlay.accept_event()
			return
	elif event is InputEventMouseMotion and _board_examine_dragging:
		var mm := event as InputEventMouseMotion
		view_offset -= mm.relative.rotated(-view_rotation) / view_zoom
		note_camera_pan_gesture(-mm.relative)
		update_view_transform()
		_reactive_stratagem_overlay.accept_event()

# =============================================================================
# P3-56: Web Relay "Waiting for game state" Loading Screen
# =============================================================================

func _setup_web_relay_loading_overlay() -> void:
	# P3-56: Full-screen loading overlay shown on guest side in web relay mode.
	# Prevents flash of default army configuration while waiting for host state.
	_web_relay_loading_overlay = PanelContainer.new()
	_web_relay_loading_overlay.name = "WebRelayLoadingOverlay"
	# Cover entire screen
	_web_relay_loading_overlay.anchor_left = 0.0
	_web_relay_loading_overlay.anchor_right = 1.0
	_web_relay_loading_overlay.anchor_top = 0.0
	_web_relay_loading_overlay.anchor_bottom = 1.0
	_web_relay_loading_overlay.mouse_filter = Control.MOUSE_FILTER_STOP  # Block all input

	# Dark background style
	var bg_style = StyleBoxFlat.new()
	bg_style.bg_color = Color(0.08, 0.06, 0.04, 0.97)
	bg_style.border_color = _WhiteDwarfTheme.WH_GOLD
	bg_style.set_border_width_all(0)
	_web_relay_loading_overlay.add_theme_stylebox_override("panel", bg_style)

	# Center content
	var center_container = CenterContainer.new()
	center_container.set_anchors_preset(Control.PRESET_FULL_RECT)
	_web_relay_loading_overlay.add_child(center_container)

	var vbox = VBoxContainer.new()
	vbox.alignment = BoxContainer.ALIGNMENT_CENTER
	vbox.add_theme_constant_override("separation", 16)
	center_container.add_child(vbox)

	# Loading text
	_web_relay_loading_label = Label.new()
	_web_relay_loading_label.text = "Waiting for game state..."
	_web_relay_loading_label.horizontal_alignment = HORIZONTAL_ALIGNMENT_CENTER
	_web_relay_loading_label.add_theme_color_override("font_color", _WhiteDwarfTheme.WH_PARCHMENT)
	_web_relay_loading_label.add_theme_font_size_override("font_size", 28)
	vbox.add_child(_web_relay_loading_label)

	# Subtitle
	var subtitle_label = Label.new()
	subtitle_label.text = "Host is syncing game data..."
	subtitle_label.horizontal_alignment = HORIZONTAL_ALIGNMENT_CENTER
	subtitle_label.add_theme_color_override("font_color", _WhiteDwarfTheme.WH_GOLD)
	subtitle_label.add_theme_font_size_override("font_size", 20)
	vbox.add_child(subtitle_label)

	add_child(_web_relay_loading_overlay)

	# Ensure overlay is on top of everything
	_web_relay_loading_overlay.z_index = UI_MODAL_Z

	# Start pulse animation
	_web_relay_loading_pulse_tween = create_tween().set_loops()
	_web_relay_loading_pulse_tween.tween_property(_web_relay_loading_label, "modulate", Color(1, 1, 1, 0.5), 1.0).set_trans(Tween.TRANS_SINE)
	_web_relay_loading_pulse_tween.tween_property(_web_relay_loading_label, "modulate", Color(1, 1, 1, 1.0), 1.0).set_trans(Tween.TRANS_SINE)

	print("Main: P3-56 Web relay loading overlay shown (guest waiting for host state)")

func _dismiss_web_relay_loading_overlay() -> void:
	# P3-56: Dismiss the loading overlay once host state is received
	if not _web_relay_loading_overlay:
		return

	print("Main: P3-56 Dismissing web relay loading overlay (host state received)")

	# Stop pulse animation
	if _web_relay_loading_pulse_tween:
		_web_relay_loading_pulse_tween.kill()
		_web_relay_loading_pulse_tween = null

	# Fade out and remove
	var fade_tween = create_tween()
	fade_tween.tween_property(_web_relay_loading_overlay, "modulate", Color(1, 1, 1, 0), 0.3).set_trans(Tween.TRANS_SINE)
	fade_tween.tween_callback(_web_relay_loading_overlay.queue_free)
	_web_relay_loading_overlay = null
	_web_relay_loading_label = null

# =============================================================================
# P2-12: "Game Loaded" Fade Transition Overlay
# =============================================================================

func _show_game_loaded_overlay() -> void:
	# P2-12: Full-screen dark overlay shown during save load to hide visual setup.
	# Dismissed with a fade-out after the game state is fully restored.
	if _game_loaded_overlay:
		return  # Already showing

	_game_loaded_overlay = ColorRect.new()
	_game_loaded_overlay.name = "GameLoadedOverlay"
	_game_loaded_overlay.color = Color(0.08, 0.06, 0.04, 1.0)

	# Cover entire screen
	_game_loaded_overlay.set_anchors_preset(Control.PRESET_FULL_RECT)
	_game_loaded_overlay.mouse_filter = Control.MOUSE_FILTER_STOP  # Block input during transition

	# Add centered "Loading..." label
	var center = CenterContainer.new()
	center.set_anchors_preset(Control.PRESET_FULL_RECT)
	_game_loaded_overlay.add_child(center)

	var label = Label.new()
	label.text = "Loading saved game..."
	label.horizontal_alignment = HORIZONTAL_ALIGNMENT_CENTER
	label.add_theme_color_override("font_color", _WhiteDwarfTheme.WH_PARCHMENT)
	label.add_theme_font_size_override("font_size", 28)
	center.add_child(label)

	# Pulse animation on the label. Bind to the label (node-bound) so dismissing
	# the overlay (which frees the label) auto-kills the looping tween instead of
	# leaving a Main-bound tween whose target was freed.
	var pulse_tween = label.create_tween().set_loops()
	pulse_tween.tween_property(label, "modulate", Color(1, 1, 1, 0.5), 1.0).set_trans(Tween.TRANS_SINE)
	pulse_tween.tween_property(label, "modulate", Color(1, 1, 1, 1.0), 1.0).set_trans(Tween.TRANS_SINE)

	add_child(_game_loaded_overlay)
	_game_loaded_overlay.z_index = 100

	print("Main: P2-12 Game loaded overlay shown")

func _dismiss_game_loaded_overlay() -> void:
	# P2-12: Fade out and remove the game-loaded overlay
	if not _game_loaded_overlay or not is_instance_valid(_game_loaded_overlay):
		_game_loaded_overlay = null
		return

	print("Main: P2-12 Dismissing game loaded overlay (fade out)")

	# CRITICAL: Immediately stop blocking input so the game is interactive
	# even during the visual fade-out animation.
	_game_loaded_overlay.mouse_filter = Control.MOUSE_FILTER_IGNORE

	# Stop any tweens running on children (pulse animation)
	for child in _game_loaded_overlay.get_children():
		for grandchild in child.get_children():
			if grandchild is Label:
				# Just reset modulate so the label is fully visible during fade-out
				grandchild.modulate = Color(1, 1, 1, 1)

	# Fade out the entire overlay
	var fade_tween = create_tween()
	fade_tween.tween_property(_game_loaded_overlay, "modulate", Color(1, 1, 1, 0), 0.5).set_trans(Tween.TRANS_SINE)
	fade_tween.tween_callback(_game_loaded_overlay.queue_free)
	_game_loaded_overlay = null

# =============================================================================
# SAVE-20: Save/Load Progress Indicator
# =============================================================================
# A compact overlay shown during save/load operations, especially useful for
# cloud saves where operations are async. Shows operation type and current stage.

func _show_save_load_progress(operation: String) -> void:
	# operation is "Saving" or "Loading"
	if _save_load_progress_overlay and is_instance_valid(_save_load_progress_overlay):
		# Already showing — just update the text
		if _save_load_progress_label:
			_save_load_progress_label.text = operation + "..."
		return

	_save_load_progress_overlay = PanelContainer.new()
	_save_load_progress_overlay.name = "SaveLoadProgressOverlay"

	# Position at top-center of screen (non-blocking banner)
	_save_load_progress_overlay.anchor_left = 0.3
	_save_load_progress_overlay.anchor_right = 0.7
	_save_load_progress_overlay.anchor_top = 0.0
	_save_load_progress_overlay.anchor_bottom = 0.0
	_save_load_progress_overlay.offset_top = 8
	_save_load_progress_overlay.offset_bottom = 60
	_save_load_progress_overlay.mouse_filter = Control.MOUSE_FILTER_IGNORE  # Don't block input

	# Style: dark panel with gold border (WhiteDwarf theme)
	var bg_style = StyleBoxFlat.new()
	bg_style.bg_color = Color(0.08, 0.06, 0.04, 0.92)
	bg_style.border_color = _WhiteDwarfTheme.WH_GOLD
	bg_style.set_border_width_all(2)
	bg_style.set_corner_radius_all(6)
	bg_style.set_content_margin_all(8)
	_save_load_progress_overlay.add_theme_stylebox_override("panel", bg_style)

	var vbox = VBoxContainer.new()
	vbox.alignment = BoxContainer.ALIGNMENT_CENTER
	vbox.add_theme_constant_override("separation", 2)
	_save_load_progress_overlay.add_child(vbox)

	# Main label: "Saving..." or "Loading..."
	_save_load_progress_label = Label.new()
	_save_load_progress_label.text = operation + "..."
	_save_load_progress_label.horizontal_alignment = HORIZONTAL_ALIGNMENT_CENTER
	_save_load_progress_label.add_theme_color_override("font_color", _WhiteDwarfTheme.WH_PARCHMENT)
	_save_load_progress_label.add_theme_font_size_override("font_size", 21)
	vbox.add_child(_save_load_progress_label)

	# Detail label: shows current stage (e.g. "Serializing game data...")
	_save_load_progress_detail = Label.new()
	_save_load_progress_detail.text = ""
	_save_load_progress_detail.horizontal_alignment = HORIZONTAL_ALIGNMENT_CENTER
	_save_load_progress_detail.add_theme_color_override("font_color", _WhiteDwarfTheme.WH_GOLD)
	_save_load_progress_detail.add_theme_font_size_override("font_size", 17)
	vbox.add_child(_save_load_progress_detail)

	add_child(_save_load_progress_overlay)
	_save_load_progress_overlay.z_index = 101  # Above game loaded overlay

	# Pulse animation on the main label
	_save_load_progress_pulse_tween = create_tween().set_loops()
	_save_load_progress_pulse_tween.tween_property(_save_load_progress_label, "modulate", Color(1, 1, 1, 0.5), 0.8).set_trans(Tween.TRANS_SINE)
	_save_load_progress_pulse_tween.tween_property(_save_load_progress_label, "modulate", Color(1, 1, 1, 1.0), 0.8).set_trans(Tween.TRANS_SINE)

	print("Main: SAVE-20 Save/load progress indicator shown: %s" % operation)

func _update_save_load_progress(detail: String) -> void:
	if _save_load_progress_detail and is_instance_valid(_save_load_progress_detail):
		_save_load_progress_detail.text = detail

func _dismiss_save_load_progress() -> void:
	if not _save_load_progress_overlay or not is_instance_valid(_save_load_progress_overlay):
		_save_load_progress_overlay = null
		_save_load_progress_label = null
		_save_load_progress_detail = null
		return

	print("Main: SAVE-20 Dismissing save/load progress indicator")

	# Stop pulse tween
	if _save_load_progress_pulse_tween:
		_save_load_progress_pulse_tween.kill()
		_save_load_progress_pulse_tween = null

	# Stop auto-dismiss timer if running
	if _save_load_progress_auto_dismiss_timer and is_instance_valid(_save_load_progress_auto_dismiss_timer):
		_save_load_progress_auto_dismiss_timer.queue_free()
		_save_load_progress_auto_dismiss_timer = null

	# Fade out
	var fade_tween = create_tween()
	fade_tween.tween_property(_save_load_progress_overlay, "modulate", Color(1, 1, 1, 0), 0.3).set_trans(Tween.TRANS_SINE)
	fade_tween.tween_callback(_save_load_progress_overlay.queue_free)
	_save_load_progress_overlay = null
	_save_load_progress_label = null
	_save_load_progress_detail = null

# =============================================================================
# T7-20: AI Thinking Indicator
# =============================================================================

func _setup_ai_thinking_indicator() -> void:
	# Create a centered "AI is thinking..." overlay, styled like the WaitingForOpponent overlay
	ai_thinking_overlay = PanelContainer.new()
	ai_thinking_overlay.name = "AIThinkingOverlay"
	# Center horizontally, position in upper area below HUD
	ai_thinking_overlay.anchor_left = 0.3
	ai_thinking_overlay.anchor_right = 0.7
	ai_thinking_overlay.anchor_top = 0.0
	ai_thinking_overlay.anchor_bottom = 0.0
	ai_thinking_overlay.offset_top = 110.0  # Below HUD_Bottom
	ai_thinking_overlay.offset_bottom = 160.0
	ai_thinking_overlay.visible = false
	ai_thinking_overlay.mouse_filter = Control.MOUSE_FILTER_IGNORE

	# Dark background with gold border — WhiteDwarf gothic style
	var banner_style = StyleBoxFlat.new()
	banner_style.bg_color = Color(0.08, 0.06, 0.12, 0.92)
	banner_style.border_color = _WhiteDwarfTheme.WH_GOLD
	banner_style.set_border_width_all(2)
	banner_style.border_width_top = 3
	banner_style.border_width_bottom = 3
	banner_style.set_corner_radius_all(6)
	banner_style.set_content_margin_all(8)
	ai_thinking_overlay.add_theme_stylebox_override("panel", banner_style)

	# Column: the thinking text, plus the step-by-step Continue button below it.
	# MOUSE_FILTER_IGNORE on the banner/column keeps the board clickable through
	# them; the button itself sets STOP so it is still pickable (child controls
	# are hit-tested independently of their parents' filter).
	var vbox = VBoxContainer.new()
	vbox.name = "ThinkingVBox"
	vbox.mouse_filter = Control.MOUSE_FILTER_IGNORE
	vbox.add_theme_constant_override("separation", 6)
	ai_thinking_overlay.add_child(vbox)

	# Label with the thinking text
	ai_thinking_label = Label.new()
	ai_thinking_label.text = "AI is thinking..."
	ai_thinking_label.horizontal_alignment = HORIZONTAL_ALIGNMENT_CENTER
	ai_thinking_label.add_theme_color_override("font_color", _WhiteDwarfTheme.WH_PARCHMENT)
	ai_thinking_label.add_theme_font_size_override("font_size", 21)
	vbox.add_child(ai_thinking_label)

	# T7-36: step-by-step Continue button. Hidden unless the AI is paused waiting
	# for the player to step it forward — then it is the on-screen twin of the
	# ai_step_continue hotkey, right under the "AI paused" text.
	_ai_step_continue_button = Button.new()
	_ai_step_continue_button.name = "AIStepContinueButton"
	_ai_step_continue_button.text = "Continue ▶ (%s)" % _ai_step_continue_key_name()
	_ai_step_continue_button.tooltip_text = "Let the AI take its next action. Step-by-step mode pauses before every AI action."
	_ai_step_continue_button.custom_minimum_size = Vector2(0, 30)
	_ai_step_continue_button.mouse_filter = Control.MOUSE_FILTER_STOP
	_ai_step_continue_button.visible = false
	_ai_step_continue_button.pressed.connect(_on_step_continue_pressed)
	_WhiteDwarfTheme.apply_to_button(_ai_step_continue_button)
	vbox.add_child(_ai_step_continue_button)

	add_child(ai_thinking_overlay)
	print("Main: AI thinking indicator created (T7-20)")

func _ai_step_continue_key_name() -> String:
	"""Display name of the rebindable ai_step_continue hotkey (default Space)."""
	if KeybindingManager:
		return KeybindingManager.get_key_display_name("ai_step_continue")
	return "Space"

func _show_ai_thinking_indicator(player: int) -> void:
	if not ai_thinking_overlay:
		return
	var phase_name = _get_phase_label_text(current_phase)
	_ai_step_prompt_active = false
	ai_thinking_label.text = "AI is thinking..."
	if _ai_step_continue_button:
		_ai_step_continue_button.visible = false
	_ai_thinking_dots_count = 3
	ai_thinking_overlay.visible = true
	_start_ai_thinking_pulse()
	print("Main: Showing AI thinking indicator (Player %d, %s)" % [player, phase_name])

func _hide_ai_thinking_indicator(_player: int = 0) -> void:
	if ai_thinking_overlay and ai_thinking_overlay.visible:
		ai_thinking_overlay.visible = false
		_stop_ai_thinking_pulse()
		print("Main: Hiding AI thinking indicator")

func _start_ai_thinking_pulse() -> void:
	if _ai_thinking_pulse_tween:
		_ai_thinking_pulse_tween.kill()
	_ai_thinking_pulse_tween = create_tween().set_loops()
	_ai_thinking_pulse_tween.tween_property(ai_thinking_overlay, "modulate", Color(1, 1, 1, 0.6), 0.8).set_trans(Tween.TRANS_SINE)
	_ai_thinking_pulse_tween.tween_property(ai_thinking_overlay, "modulate", Color(1, 1, 1, 1.0), 0.8).set_trans(Tween.TRANS_SINE)

func _stop_ai_thinking_pulse() -> void:
	if _ai_thinking_pulse_tween:
		_ai_thinking_pulse_tween.kill()
		_ai_thinking_pulse_tween = null
	if ai_thinking_overlay:
		ai_thinking_overlay.modulate = Color(1, 1, 1, 1)

func _update_ai_thinking_dots(delta: float) -> void:
	# Animate the ellipsis dots: "AI is thinking.", "AI is thinking..", "AI is thinking..."
	if not ai_thinking_overlay or not ai_thinking_overlay.visible:
		return
	# T7-36: while step-by-step is waiting on the player, the banner shows the
	# "AI paused — press Continue" prompt; don't animate over it.
	if _ai_step_prompt_active:
		return
	_ai_thinking_dots_timer += delta
	if _ai_thinking_dots_timer >= 0.4:
		_ai_thinking_dots_timer = 0.0
		_ai_thinking_dots_count = (_ai_thinking_dots_count % 3) + 1
		var dots = ".".repeat(_ai_thinking_dots_count)
		ai_thinking_label.text = "AI is thinking" + dots

# =============================================================================
# T7-56: AI Turn Replay Panel
# =============================================================================

func _setup_ai_turn_replay_panel() -> void:
	_ai_turn_replay_panel = AITurnReplayPanel.new()
	add_child(_ai_turn_replay_panel)
	print("Main: AI turn replay panel created (T7-56)")

func _toggle_ai_turn_replay_panel() -> void:
	"""T7-56: Toggle the AI turn replay panel visibility."""
	if _ai_turn_replay_panel:
		_ai_turn_replay_panel.toggle_panel()

# =============================================================================
# T7-19: AI Turn Summary Panel
# =============================================================================

func _setup_ai_turn_summary_panel() -> void:
	_ai_turn_summary_panel = AITurnSummaryPanel.new()
	add_child(_ai_turn_summary_panel)
	print("Main: AI turn summary panel created (T7-19)")

# =============================================================================
# T7-55: Spectator Mode Speed Indicator HUD
# =============================================================================

func _setup_spectator_speed_hud() -> void:
	"""Create a small speed indicator panel for AI vs AI spectator mode."""
	_spectator_speed_panel = PanelContainer.new()
	_spectator_speed_panel.name = "SpectatorSpeedPanel"
	# Position at top-center, below the phase HUD
	_spectator_speed_panel.anchor_left = 0.5
	_spectator_speed_panel.anchor_right = 0.5
	_spectator_speed_panel.anchor_top = 0.0
	_spectator_speed_panel.anchor_bottom = 0.0
	_spectator_speed_panel.offset_left = -100.0
	_spectator_speed_panel.offset_right = 100.0
	_spectator_speed_panel.offset_top = 72.0
	_spectator_speed_panel.offset_bottom = 100.0
	_spectator_speed_panel.visible = false  # Hidden until spectator mode confirmed
	_spectator_speed_panel.mouse_filter = Control.MOUSE_FILTER_IGNORE

	# Dark background with gold border — WhiteDwarf style
	var style = StyleBoxFlat.new()
	style.bg_color = Color(0.06, 0.05, 0.09, 0.85)
	style.border_color = Color(_WhiteDwarfTheme.WH_GOLD, 0.6)
	style.set_border_width_all(1)
	style.border_width_top = 2
	style.set_corner_radius_all(4)
	style.set_content_margin_all(4)
	_spectator_speed_panel.add_theme_stylebox_override("panel", style)

	_spectator_speed_label = Label.new()
	_spectator_speed_label.text = "Spectator: 1.0x  [<] [>]"
	_spectator_speed_label.horizontal_alignment = HORIZONTAL_ALIGNMENT_CENTER
	_spectator_speed_label.add_theme_color_override("font_color", _WhiteDwarfTheme.WH_PARCHMENT)
	_spectator_speed_label.add_theme_font_size_override("font_size", 16)
	_spectator_speed_label.mouse_filter = Control.MOUSE_FILTER_IGNORE
	_spectator_speed_panel.add_child(_spectator_speed_label)

	add_child(_spectator_speed_panel)
	print("Main: Spectator speed HUD created (T7-55)")

func _on_spectator_speed_changed(speed: float) -> void:
	"""T7-55: Update the spectator speed label when speed changes."""
	_update_spectator_speed_label(speed)

func _update_spectator_speed_label(speed: float) -> void:
	"""T7-55: Update the speed indicator label text."""
	if _spectator_speed_label:
		var speed_text = "%.1fx" % speed if speed != int(speed) else "%dx" % int(speed)
		_spectator_speed_label.text = "Spectator: %s  [< >]" % speed_text

func _on_spectator_phase_summary(player: int, phase: int, summary: Dictionary) -> void:
	"""T7-55: Record an AI-vs-AI phase summary in the Game Log panel.

	Previously this fed the standalone AI action log overlay; that pop-up has been
	removed in favour of surfacing everything in the Game Log, so the per-phase
	action tally is now written to GameEventLog as an info entry."""
	var phase_name = _get_phase_label_text(phase).replace(" Phase", "")
	var stat_lines := _format_phase_summary_stats(summary)
	if stat_lines.is_empty():
		return
	var game_event_log = get_node_or_null("/root/GameEventLog")
	if game_event_log and game_event_log.has_method("add_info_entry"):
		game_event_log.add_info_entry("P%d %s summary — %s" % [player, phase_name, ", ".join(stat_lines)])

func _format_phase_summary_stats(summary: Dictionary) -> Array:
	"""Format an AI phase-summary dictionary into readable 'Label: N' stat strings
	(only positive counts), in a sensible display order. Mirrors the formatting the
	old AIActionLogOverlay used so the Game Log keeps the same information."""
	if summary.is_empty():
		return []
	var stat_labels := {
		"units_deployed": "Units deployed",
		"units_moved": "Units moved",
		"units_advanced": "Units advanced",
		"units_fell_back": "Units fell back",
		"units_stationary": "Units stationary",
		"units_shot": "Units fired",
		"charges_declared": "Charges declared",
		"units_fought": "Units fought",
		"stratagems_used": "Stratagems used",
		"units_skipped": "Units skipped",
		"reinforcements": "Reinforcements arrived"
	}
	var display_order := [
		"units_deployed", "units_moved", "units_advanced", "units_fell_back",
		"units_stationary", "reinforcements", "units_shot", "charges_declared",
		"units_fought", "stratagems_used", "units_skipped"
	]
	var lines := []
	for key in display_order:
		if summary.has(key) and summary[key] > 0:
			lines.append("%s: %d" % [stat_labels.get(key, key), summary[key]])
	for key in summary:
		if key not in display_order and summary[key] > 0:
			lines.append("%s: %d" % [key, summary[key]])
	return lines

# =============================================================================
# T7-36: AI Speed Controls HUD
# =============================================================================

func _setup_ai_speed_hud() -> void:
	"""T7-36: Create the AI speed read-out panel.

	Kept hidden (see _refresh_ai_speed_hud): it sits under the top HUD bar and the
	right-panel "AI: <speed>" dropdown is the player-facing control. _ai_speed_label
	survives as the programmatic read-out that hotkeys/saves/scenarios assert on."""
	_ai_speed_panel = PanelContainer.new()
	_ai_speed_panel.name = "AISpeedPanel"
	# Position at top-center, below the phase HUD
	_ai_speed_panel.anchor_left = 0.5
	_ai_speed_panel.anchor_right = 0.5
	_ai_speed_panel.anchor_top = 0.0
	_ai_speed_panel.anchor_bottom = 0.0
	_ai_speed_panel.offset_left = -120.0
	_ai_speed_panel.offset_right = 120.0
	_ai_speed_panel.offset_top = 72.0
	_ai_speed_panel.offset_bottom = 110.0
	_ai_speed_panel.visible = false  # Hidden until AI game confirmed
	_ai_speed_panel.mouse_filter = Control.MOUSE_FILTER_STOP

	# Dark background with gold border — WhiteDwarf style
	var style = StyleBoxFlat.new()
	style.bg_color = Color(0.06, 0.05, 0.09, 0.85)
	style.border_color = Color(_WhiteDwarfTheme.WH_GOLD, 0.6)
	style.set_border_width_all(1)
	style.border_width_top = 2
	style.set_corner_radius_all(4)
	style.set_content_margin_all(4)
	_ai_speed_panel.add_theme_stylebox_override("panel", style)

	var vbox = VBoxContainer.new()
	vbox.add_theme_constant_override("separation", 2)
	_ai_speed_panel.add_child(vbox)

	_ai_speed_label = Label.new()
	_ai_speed_label.text = "AI Speed: Normal  [< >]"
	_ai_speed_label.horizontal_alignment = HORIZONTAL_ALIGNMENT_CENTER
	_ai_speed_label.add_theme_color_override("font_color", _WhiteDwarfTheme.WH_PARCHMENT)
	_ai_speed_label.add_theme_font_size_override("font_size", 16)
	vbox.add_child(_ai_speed_label)

	add_child(_ai_speed_panel)
	print("Main: T7-36 AI speed HUD created")

func _refresh_ai_speed_hud() -> void:
	"""T7-36: Sync the AI speed HUD with the live AIPlayer configuration.

	Called from _ready() AFTER the HUD nodes exist, and again from the game-config
	/ post-load paths. It has to be callable from all three: _initialize_ai_player()
	runs BEFORE _setup_ai_speed_hud() in _ready(), so the reveal those paths do is a
	no-op on the still-null nodes — which is exactly how step-by-step mode ended up
	with no visible Continue control."""
	var ai_player = get_node_or_null("/root/AIPlayer")
	if not ai_player:
		return
	_is_spectator_mode = ai_player.is_spectator_mode()
	_update_ai_speed_label(ai_player.get_ai_speed_name())
	# The floating top-centre speed panel is deliberately NOT shown: it overlaps
	# the top HUD bar (which occupies y 0-100 while the panel sits at y 72), and
	# the right-panel "AI: <speed>" dropdown already states the current speed.
	# The label is kept in sync because it remains the programmatic read-out.
	if _ai_speed_panel:
		_ai_speed_panel.visible = false
	if _spectator_speed_panel:
		_spectator_speed_panel.visible = _is_spectator_mode and ai_player.enabled
	if _is_spectator_mode:
		_update_spectator_speed_label(ai_player.get_spectator_speed())

func _on_ai_speed_changed(preset: int, preset_name: String) -> void:
	"""T7-36: Update the AI speed label when speed changes."""
	_update_ai_speed_label(preset_name)
	# Keep the top-menu dropdown in sync with changes from hotkeys/config/saves.
	# OptionButton.select() does not emit item_selected, so no feedback loop.
	if _ai_speed_dropdown and preset >= 0 and preset < _ai_speed_dropdown.item_count:
		_ai_speed_dropdown.select(preset)
	# Leaving step-by-step clears AIPlayer's pause, so the prompt would otherwise
	# be stranded on screen while the AI runs on. (This is the escape hatch
	# players found when the Continue button was invisible.)
	var ai_player = get_node_or_null("/root/AIPlayer")
	if ai_player and preset != ai_player.AISpeedPreset.STEP_BY_STEP:
		_hide_step_continue_button()

func _update_ai_speed_label(speed_name: String) -> void:
	"""T7-36: Update the AI speed indicator label text."""
	if _ai_speed_label:
		_ai_speed_label.text = "AI Speed: %s  [< >]" % speed_name

func _on_step_by_step_waiting() -> void:
	"""T7-36: The AI paused for the player. Turn the "AI is thinking…" banner into
	an explicit "AI paused — Continue" prompt with a clickable button, so
	step-by-step mode has a visible way forward and not just the hotkey."""
	_ai_step_prompt_active = true
	if ai_thinking_overlay:
		# The pause always happens mid-thinking-sequence (AIPlayer only pauses once
		# _ai_thinking is set), but force the banner up rather than assume it.
		ai_thinking_overlay.visible = true
		# Solid, not pulsing: this is a control to click, not a progress spinner.
		_stop_ai_thinking_pulse()
	if ai_thinking_label:
		ai_thinking_label.text = "AI paused — step-by-step"
	if _ai_step_continue_button:
		_ai_step_continue_button.text = "Continue ▶ (%s)" % _ai_step_continue_key_name()
		_ai_step_continue_button.visible = true
	print("Main: T7-36 step-by-step paused — Continue prompt shown")

func _on_step_continue_pressed() -> void:
	"""T7-36: User pressed the continue button in step-by-step mode."""
	var ai_player = get_node_or_null("/root/AIPlayer")
	if ai_player:
		ai_player.step_by_step_continue()
	_hide_step_continue_button()

func _hide_step_continue_button() -> void:
	"""T7-36: Drop the step prompt and put the banner back to "AI is thinking…"."""
	_ai_step_prompt_active = false
	if _ai_step_continue_button:
		_ai_step_continue_button.visible = false
	if ai_thinking_overlay and ai_thinking_overlay.visible:
		if ai_thinking_label:
			ai_thinking_label.text = "AI is thinking..."
		_ai_thinking_dots_count = 3
		_start_ai_thinking_pulse()

# =============================================================================
# T7-52: AI Unit Highlighting During Actions
# =============================================================================

func _get_ai_action_highlight_color(action_type: String) -> Color:
	"""Map AI action types to highlight colors: blue=move, red=shoot, orange=charge/fight."""
	# Movement actions → blue
	if action_type in ["STAGE_MODEL_MOVE", "CONFIRM_UNIT_MOVE", "REMAIN_STATIONARY",
			"BEGIN_NORMAL_MOVE", "BEGIN_ADVANCE", "BEGIN_FALL_BACK",
			"SET_SCOUT_MODEL_DEST", "CONFIRM_SCOUT_MOVE", "SKIP_SCOUT_MOVE",
			"BEGIN_REDEPLOY", "SET_REDEPLOY_MODEL_POS", "CONFIRM_REDEPLOY", "SKIP_REDEPLOY"]:
		return AIUnitHighlightScript.COLOR_MOVE
	# Shooting actions → red
	if action_type in ["SHOOT", "ASSIGN_WEAPON", "CONFIRM_TARGETS", "RESOLVE_SHOOTING",
			"COMPLETE_SHOOTING_FOR_UNIT", "CONTINUE_SEQUENCE", "APPLY_SAVES",
			"ROLL_DICE", "CONFIRM_AND_RESOLVE_ATTACKS", "USE_GRENADE_STRATAGEM",
			"SKIP_UNIT"]:
		# Only use red for shooting skip — check phase context
		if action_type == "SKIP_UNIT":
			var phase = GameState.get_current_phase()
			if phase == GameStateData.Phase.SHOOTING:
				return AIUnitHighlightScript.COLOR_SHOOT
			return Color.TRANSPARENT
		return AIUnitHighlightScript.COLOR_SHOOT
	# Charge actions → orange
	if action_type in ["CHARGE", "CHARGE_ROLL", "APPLY_CHARGE_MOVE", "COMPLETE_UNIT_CHARGE",
			"SKIP_CHARGE", "DECLARE_CHARGE"]:
		return AIUnitHighlightScript.COLOR_CHARGE
	# Fight actions → orange (same as charge per spec)
	if action_type in ["SELECT_FIGHTER", "ASSIGN_ATTACKS", "PILE_IN", "CONSOLIDATE",
			"FIGHT_WITH_UNIT"]:
		return AIUnitHighlightScript.COLOR_CHARGE
	return Color.TRANSPARENT

func _show_ai_unit_highlight(unit_id: String, color: Color) -> void:
	"""Add pulsing highlight rings around all models of the given AI unit."""
	# Skip if already highlighting this unit with same color
	if unit_id == _ai_highlighted_unit_id and _ai_highlight_nodes.size() > 0:
		# Check if color changed (e.g. unit went from move to charge).
		# The ring node may have been freed with the board (token rebuilds) —
		# reading highlight_color off a freed instance was a live SCRIPT ERROR.
		if is_instance_valid(_ai_highlight_nodes[0]) and _ai_highlight_nodes[0].highlight_color == color:
			return
		# Color changed (or rings freed) — clear and re-apply
		_clear_ai_unit_highlights()

	# Clear previous highlights if switching to a different unit
	if unit_id != _ai_highlighted_unit_id:
		_clear_ai_unit_highlights()

	_ai_highlighted_unit_id = unit_id

	# Find all token visuals for this unit on the board
	for child in token_layer.get_children():
		if child.has_meta("unit_id") and child.get_meta("unit_id") == unit_id and child.visible:
			# Determine ring radius from the token's base shape
			var radius = 28.0  # Default
			if "base_shape" in child and child.base_shape:
				var bounds = child.base_shape.get_bounds()
				radius = max(bounds.size.x, bounds.size.y) / 2.0 + 6.0  # Slightly outside the base

			var highlight = Node2D.new()
			highlight.set_script(AIUnitHighlightScript)
			highlight.setup(radius, color)
			highlight.position = child.position
			highlight.z_index = 9  # Just below token z_index of 10
			# Store reference to the token so we can track position
			highlight.set_meta("tracked_token", child)
			token_layer.add_child(highlight)
			_ai_highlight_nodes.append(highlight)

	if _ai_highlight_nodes.size() > 0:
		print("Main: T7-52 AI highlight: %d rings for unit %s (color=%s)" % [_ai_highlight_nodes.size(), unit_id, color])

func _clear_ai_unit_highlights() -> void:
	"""Remove all AI unit highlight rings from the board."""
	for node in _ai_highlight_nodes:
		if is_instance_valid(node):
			node.queue_free()
	_ai_highlight_nodes.clear()
	_ai_highlighted_unit_id = ""

func _update_ai_unit_highlight_positions() -> void:
	"""Keep highlight rings synced with token positions (tokens may move during AI actions)."""
	for highlight in _ai_highlight_nodes:
		if not is_instance_valid(highlight):
			continue
		var token = highlight.get_meta("tracked_token") if highlight.has_meta("tracked_token") else null
		if is_instance_valid(token):
			highlight.position = token.position
			highlight.visible = token.visible

func _setup_phase_timer_hud() -> void:
	# T5-MP8: Create a phase timer label in the top HUD bar for multiplayer games
	var network_manager = get_node_or_null("/root/NetworkManager")
	var is_multiplayer = network_manager and network_manager.is_networked()
	if not is_multiplayer:
		return

	var hud_container = get_node_or_null("HUD_Bottom/HBoxContainer")
	if not hud_container:
		print("Main: HUD_Bottom/HBoxContainer not found for phase timer")
		return

	phase_timer_label = Label.new()
	phase_timer_label.name = "PhaseTimerLabel"
	phase_timer_label.text = ""
	phase_timer_label.horizontal_alignment = HORIZONTAL_ALIGNMENT_RIGHT
	phase_timer_label.add_theme_color_override("font_color", _WhiteDwarfTheme.WH_GOLD)
	phase_timer_label.add_theme_font_size_override("font_size", 18)
	phase_timer_label.custom_minimum_size = Vector2(100, 0)
	phase_timer_label.size_flags_horizontal = Control.SIZE_SHRINK_END
	phase_timer_label.visible = true

	# Insert before the phase action button (last element)
	var button_idx = phase_action_button.get_index()
	hud_container.add_child(phase_timer_label)
	hud_container.move_child(phase_timer_label, button_idx)
	print("Main: Phase timer HUD label created (T5-MP8)")

func _update_phase_timer_hud() -> void:
	# T5-MP8: Update the phase timer display in the HUD bar
	if not phase_timer_label:
		return

	var network_manager = get_node_or_null("/root/NetworkManager")
	if not network_manager or not network_manager.is_networked():
		phase_timer_label.visible = false
		return

	var time_left = network_manager.get_turn_time_remaining()
	if time_left < 0:
		phase_timer_label.visible = false
		return

	var seconds = int(time_left)
	phase_timer_label.text = "%d:%02d" % [seconds / 60, seconds % 60]
	phase_timer_label.visible = true

	# Color-code: green > 30s, yellow 15-30s, red < 15s
	if seconds <= 15:
		phase_timer_label.add_theme_color_override("font_color", Color(1.0, 0.3, 0.3))
	elif seconds <= 30:
		phase_timer_label.add_theme_color_override("font_color", Color(1.0, 0.85, 0.2))
	else:
		phase_timer_label.add_theme_color_override("font_color", _WhiteDwarfTheme.WH_GOLD)

func _on_turn_timer_warning(seconds_remaining: int) -> void:
	# T5-MP8: Show toast warning when turn timer is running low
	var network_manager = get_node_or_null("/root/NetworkManager")
	if not network_manager:
		return

	var is_my_turn = network_manager.is_local_player_turn()

	if is_my_turn:
		# P2-42: During deployment, show auto-deploy warning at 60s and 30s
		var game_state = get_node_or_null("/root/GameState")
		var is_deployment = game_state and game_state.get_current_phase() == GameStateData.Phase.DEPLOYMENT
		if seconds_remaining <= 10:
			_show_toast("WARNING: %ds remaining!" % seconds_remaining, 2.0)
		elif seconds_remaining <= 30:
			if is_deployment:
				_show_toast("WARNING: %ds remaining — undeployed units will go to Reserves!" % seconds_remaining, 3.0)
			else:
				_show_toast("Turn timer: %ds remaining" % seconds_remaining, 2.0)
		elif seconds_remaining <= 60 and is_deployment:
			_show_toast("Deployment timer: %ds remaining" % seconds_remaining, 2.0)
	print("Main: Turn timer warning - %ds remaining (my_turn=%s)" % [seconds_remaining, is_my_turn])

func _on_phase_auto_ended(phase_name: String) -> void:
	# T5-MP8: Notify both players when a phase is auto-ended due to AFK timeout
	var network_manager = get_node_or_null("/root/NetworkManager")
	if not network_manager:
		return

	var active_player = GameState.get_active_player()
	var is_my_turn = network_manager.is_local_player_turn()

	# P2-42: Deployment timeout gets a specific message about auto-reserves
	if phase_name == "DEPLOYMENT":
		if is_my_turn:
			_show_toast("Deployment timed out — remaining units sent to Strategic Reserves", 4.0)
		else:
			_show_toast("Player %d's deployment timed out — remaining units sent to Reserves" % active_player, 4.0)
	elif is_my_turn:
		_show_toast("Phase auto-ended due to timeout!", 3.0)
	else:
		_show_toast("Player %d's %s phase timed out" % [active_player, phase_name.to_lower()], 3.0)
	print("Main: Phase auto-ended - %s (active_player=%d, my_turn=%s)" % [phase_name, active_player, is_my_turn])

# ============================================================================
# T5-MP7: Surrender Button (multiplayer only)
# ============================================================================

func _setup_surrender_button() -> void:
	"""T5-MP7: Create a surrender button in the HUD for multiplayer games."""
	var network_manager = get_node_or_null("/root/NetworkManager")
	var is_multiplayer = network_manager and network_manager.is_networked()
	if not is_multiplayer:
		return

	var hud_container = get_node_or_null("HUD_Bottom/HBoxContainer")
	if not hud_container:
		print("Main: HUD_Bottom/HBoxContainer not found for surrender button")
		return

	surrender_button = Button.new()
	surrender_button.name = "SurrenderButton"
	surrender_button.text = "Surrender"
	surrender_button.custom_minimum_size = Vector2(90, 0)
	surrender_button.size_flags_horizontal = Control.SIZE_SHRINK_END
	_WhiteDwarfTheme.apply_to_button(surrender_button)
	# Use a red-tinted style to visually distinguish from other buttons
	surrender_button.add_theme_color_override("font_color", Color(1.0, 0.5, 0.5))
	surrender_button.add_theme_color_override("font_hover_color", Color(1.0, 0.3, 0.3))
	surrender_button.pressed.connect(_on_surrender_button_pressed)
	hud_container.add_child(surrender_button)
	print("Main: Surrender button created (T5-MP7)")

func _on_surrender_button_pressed() -> void:
	"""T5-MP7: Show confirmation dialog before surrendering."""
	print("Main: Surrender button pressed - showing confirmation")
	var confirm_dialog = ConfirmationDialog.new()
	confirm_dialog.title = "Surrender"
	confirm_dialog.dialog_text = "Are you sure you want to surrender?\nYour opponent will be declared the winner."
	confirm_dialog.ok_button_text = "Surrender"
	confirm_dialog.cancel_button_text = "Cancel"
	confirm_dialog.confirmed.connect(_on_surrender_confirmed.bind(confirm_dialog))
	confirm_dialog.canceled.connect(func(): confirm_dialog.queue_free())
	add_child(confirm_dialog)
	DialogUtils.popup_at_bottom(confirm_dialog)

func _on_surrender_confirmed(dialog: ConfirmationDialog) -> void:
	"""T5-MP7: Player confirmed surrender - notify NetworkManager."""
	print("Main: Surrender confirmed by player")
	dialog.queue_free()
	var network_manager = get_node_or_null("/root/NetworkManager")
	if network_manager:
		network_manager.request_surrender()

func _setup_reserves_button() -> void:
	# Create "Place in Reserves" button in the HUD_Right panel, below the unit list
	var hud_right = get_node_or_null("HUD_Right/VBoxContainer")
	if not hud_right:
		print("Main: HUD_Right/VBoxContainer not found for reserves button")
		return

	reserves_button = Button.new()
	reserves_button.name = "ReservesButton"
	reserves_button.text = "Place in Reserves"
	reserves_button.visible = false
	reserves_button.disabled = true
	reserves_button.custom_minimum_size = Vector2(0, 36)
	_WhiteDwarfTheme.apply_secondary_button(reserves_button)
	reserves_button.add_theme_color_override("font_color", Color(0.85, 0.7, 1.0))

	reserves_button.pressed.connect(_on_reserves_button_pressed)

	# Insert after the unit list but before the unit card
	var unit_list_idx = unit_list.get_index()
	hud_right.add_child(reserves_button)
	hud_right.move_child(reserves_button, unit_list_idx + 1)

	print("Main: Reserves button created and added to HUD_Right")

func _get_or_create_ai_controls_row() -> HBoxContainer:
	# Row at the very top of HUD_Right holding the AI Suggestion button and the
	# AI speed dropdown (AI games only — both start hidden). Created on demand.
	var right_vbox = get_node_or_null("HUD_Right/VBoxContainer")
	if right_vbox == null:
		return null
	var row: HBoxContainer = right_vbox.get_node_or_null("AIControlsRow")
	if row == null:
		row = HBoxContainer.new()
		row.name = "AIControlsRow"
		row.add_theme_constant_override("separation", 6)
		right_vbox.add_child(row)
		right_vbox.move_child(row, 0)
	return row

func _setup_ai_suggestion_button() -> void:
	"""Create the on-demand 'AI Suggestion' button in the bottom HUD. Hidden until
	an AI game is confirmed (revealed by refresh_ai_suggestion_button). Lets a human
	ask the AI what it would do on the current turn — surfacing its reasoning in the
	game log for hints and for debugging the AI — without taking the action."""
	# Steam Deck legibility: the AI controls used to live in the top bar, which
	# has no spare width at the Deck's logical resolution (the AI speed dropdown
	# ended up underneath the floating phase-action button). They now sit in a
	# row at the top of the right-hand panel instead.
	var hud_container = _get_or_create_ai_controls_row()
	if not hud_container:
		print("Main: HUD_Right AI controls row not found for AI suggestion button")
		return

	_ai_suggestion_button = Button.new()
	_ai_suggestion_button.name = "AISuggestionButton"
	var _hint_key = KeybindingManager.get_key_display_name("ai_suggestion") if KeybindingManager else "K"
	# Steam Deck legibility: short label — the tooltip carries the full wording,
	# and the top bar has no spare width at the Deck's logical resolution.
	_ai_suggestion_button.text = "Suggest (%s)" % _hint_key
	_ai_suggestion_button.tooltip_text = "Ask the AI what it would do on this turn. Shows its reasoning in the log — it does NOT take the action. Hotkey: %s" % _hint_key
	_ai_suggestion_button.visible = false
	_ai_suggestion_button.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	_WhiteDwarfTheme.apply_to_button(_ai_suggestion_button)
	# Cyan-tinted font to distinguish the advisory action from phase controls.
	_ai_suggestion_button.add_theme_color_override("font_color", Color(0.6, 0.9, 1.0))
	_ai_suggestion_button.add_theme_color_override("font_hover_color", Color(0.8, 0.97, 1.0))
	_ai_suggestion_button.pressed.connect(_on_ai_suggestion_pressed)
	hud_container.add_child(_ai_suggestion_button)
	# K must also work while a modal dialog holds the keyboard
	get_tree().node_added.connect(_hook_window_for_ai_suggestion)
	for w in get_tree().root.find_children("*", "Window", true, false):
		_hook_window_for_ai_suggestion(w)
	print("Main: AI suggestion button created")
	# T7-36: clickable AI speed selector sits immediately after the suggestion
	# button in the same top-menu row (added here so they stay adjacent).
	_setup_ai_speed_dropdown(hud_container)
	# _ready() calls _initialize_ai_player() (which reveals this button) BEFORE this
	# setup runs, so that earlier refresh no-ops on the still-null button. Refresh now
	# that the button exists so it becomes visible immediately for human-vs-AI games.
	refresh_ai_suggestion_button()

func _setup_ai_speed_dropdown(hud_container: Node) -> void:
	"""T7-36: Create the AI speed dropdown in the top menu bar, next to the AI
	Suggestion button. Lets the player change the AI action speed mid-game with
	the mouse; stays in sync with the < > / hotkeys, the main-menu setup value
	and saves via AIPlayer.ai_speed_changed. Hidden until an AI game is
	confirmed (revealed by refresh_ai_suggestion_button)."""
	var ai_player = get_node_or_null("/root/AIPlayer")

	_ai_speed_dropdown = OptionButton.new()
	_ai_speed_dropdown.name = "AISpeedDropdown"
	# Item indices deliberately equal AIPlayer.AISpeedPreset values.
	var preset_names: Dictionary = {0: "Fast", 1: "Normal", 2: "Slow", 3: "Step-by-step"}
	if ai_player:
		preset_names = ai_player.AI_SPEED_NAMES
	for preset in range(preset_names.size()):
		# "AI:" not "AI Speed:" — the top bar is width-starved on Steam Deck.
		_ai_speed_dropdown.add_item("AI: %s" % preset_names.get(preset, str(preset)), preset)
	if ai_player:
		var current: int = clampi(ai_player.get_ai_speed_preset(), 0, _ai_speed_dropdown.item_count - 1)
		_ai_speed_dropdown.select(current)

	var keys_hint := ""
	if KeybindingManager:
		keys_hint = " Hotkeys: %s / %s adjust, %s cycles." % [
			KeybindingManager.get_key_display_name("ai_speed_decrease"),
			KeybindingManager.get_key_display_name("ai_speed_increase"),
			KeybindingManager.get_key_display_name("ai_speed_cycle")]
	_ai_speed_dropdown.tooltip_text = "How fast the AI takes its actions. Step-by-step pauses before every AI action until you press Continue (Space).%s" % keys_hint
	_ai_speed_dropdown.visible = false
	_ai_speed_dropdown.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	_WhiteDwarfTheme.apply_to_button(_ai_speed_dropdown)
	_ai_speed_dropdown.item_selected.connect(_on_ai_speed_dropdown_selected)
	hud_container.add_child(_ai_speed_dropdown)
	_keep_phase_action_reserve_last()
	print("Main: T7-36 AI speed dropdown created in top menu")

func _on_ai_speed_dropdown_selected(index: int) -> void:
	"""T7-36: Player picked an AI speed from the top-menu dropdown."""
	var ai_player = get_node_or_null("/root/AIPlayer")
	if ai_player:
		ai_player.set_ai_speed_preset(index)

func refresh_ai_suggestion_button() -> void:
	"""Show the AI-suggestion button only for single-viewer AI games (an AI player
	present, not AI-vs-AI spectator). Safe to call repeatedly; also invoked by
	windowed test scenarios after configuring the AI."""
	if not _ai_suggestion_button:
		return
	var ai_player = get_node_or_null("/root/AIPlayer")
	var should_show := false
	if ai_player and ai_player.enabled and not ai_player.is_spectator_mode():
		if ai_player.is_ai_player(1) or ai_player.is_ai_player(2):
			should_show = true
	# The suggestion is also an AI-reasoning inspector: in a LOCAL hot-seat
	# human-vs-human game the player can press K at any point to see what the AI
	# would do there and why. Online human-vs-human stays hidden (it would be a
	# hint against a remote opponent).
	var suggest_show := should_show
	if ai_player and not suggest_show and not ai_player.is_spectator_mode():
		if not ai_player.is_ai_player(1) and not ai_player.is_ai_player(2):
			suggest_show = not (NetworkManager and NetworkManager.is_networked())
	_ai_suggestion_button.visible = suggest_show
	# T7-36: the AI speed dropdown sits next to the suggestion button and follows
	# the same visibility rule; re-sync its selection here too (covers the initial
	# config apply, which happens before ai_speed_changed is connected).
	if _ai_speed_dropdown:
		_ai_speed_dropdown.visible = should_show
		if should_show and ai_player:
			var preset: int = ai_player.get_ai_speed_preset()
			if preset >= 0 and preset < _ai_speed_dropdown.item_count:
				_ai_speed_dropdown.select(preset)

func _on_ai_suggestion_pressed() -> void:
	"""Ask the AI for a suggestion on the current turn and show its reasoning in the
	game log. Pure preview — nothing is dispatched."""
	var ai_player = get_node_or_null("/root/AIPlayer")
	if not ai_player:
		return
	var decision: Dictionary = ai_player.request_suggestion()
	_show_ai_suggestion_breakdown(decision, ai_player.last_suggestion_meta)

func _on_ai_suggestion_unit_focus(unit_id: String) -> void:
	"""Card ◀ / ▶ or a unit clicked in its move order: show what the AI's plan
	has THAT unit do (movement phase). Still a pure preview."""
	var ai_player = get_node_or_null("/root/AIPlayer")
	if not ai_player:
		return
	var decision: Dictionary = ai_player.request_suggestion(unit_id)
	_show_ai_suggestion_breakdown(decision, ai_player.last_suggestion_meta)

# UNIT-ORDER auto-refresh. The open K card follows the board: after any game
# action it re-asks the AI once the set of units the AI could pick from has
# changed (a unit finished moving / shooting / charging / fighting / deploying,
# or the phase moved on) — but never while a unit is mid-action, so the card
# does not flip to "confirm move" / "apply saves" under the player.
const AI_CARD_PICK_TYPES := ["BEGIN_NORMAL_MOVE", "BEGIN_ADVANCE", "BEGIN_FALL_BACK", "REMAIN_STATIONARY",
	"PLACE_REINFORCEMENT", "SELECT_SHOOTER", "DECLARE_CHARGE", "SKIP_CHARGE", "SELECT_FIGHTER",
	"DEPLOY_UNIT", "BEGIN_SCOUT_MOVE"]
const AI_CARD_BUSY_TYPES := ["CONFIRM_UNIT_MOVE", "CONFIRM_SCOUT_MOVE", "APPLY_SAVES", "CONTINUE_SEQUENCE",
	"CONFIRM_TARGETS", "RESOLVE_SHOOTING", "CHARGE_ROLL", "APPLY_CHARGE_MOVE", "COMPLETE_UNIT_CHARGE",
	"USE_COMMAND_REROLL", "ROLL_DICE", "CONFIRM_AND_RESOLVE_ATTACKS", "ASSIGN_ATTACKS", "APPLY_MELEE_SAVES",
	"PILE_IN", "SELECT_MELEE_WEAPON"]
var _ai_card_pick_signature: String = ""
var _ai_card_refresh_queued: bool = false

func _ai_card_board_signature() -> Dictionary:
	"""{sig, busy}: which units the AI could pick from right now (per phase and
	deciding player), and whether a unit is mid-action."""
	var pm = get_node_or_null("/root/PhaseManager")
	if pm == null or pm.current_phase_instance == null:
		return {"sig": "", "busy": true}
	var ids: Array = []
	var busy := false
	for a in pm.get_available_actions():
		var t := str(a.get("type", ""))
		if t in AI_CARD_BUSY_TYPES:
			busy = true
		elif t in AI_CARD_PICK_TYPES:
			var uid := str(a.get("actor_unit_id", a.get("unit_id", "")))
			if uid != "" and not (uid in ids):
				ids.append(uid)
	var inst = pm.current_phase_instance
	if inst.has_method("has_pending_stratagem_window") and inst.has_pending_stratagem_window():
		busy = true
	ids.sort()
	return {"sig": "%d|%d|%s" % [int(GameState.get_current_phase()), int(GameState.get_active_player()), ",".join(PackedStringArray(ids))],
		"busy": busy, "ids": ids}

func _on_action_for_ai_suggestion_card(action) -> void:
	"""PhaseManager.phase_action_taken / phase_changed while the K card is open:
	queue one deferred check (several actions can land in one frame)."""
	if _ai_suggestion_panel == null or not is_instance_valid(_ai_suggestion_panel) or not _ai_suggestion_panel.visible:
		return
	if _ai_card_refresh_queued:
		return
	_ai_card_refresh_queued = true
	var who := ""
	if action is Dictionary:
		who = str(action.get("actor_unit_id", action.get("unit_id", "")))
	call_deferred("_refresh_ai_suggestion_after_action", who)

func _refresh_ai_suggestion_after_action(unit_id: String) -> void:
	_ai_card_refresh_queued = false
	if _ai_suggestion_panel == null or not is_instance_valid(_ai_suggestion_panel) or not _ai_suggestion_panel.visible:
		return
	var ai_player = get_node_or_null("/root/AIPlayer")
	if not ai_player or ai_player._processing_turn:
		return  # the AI is acting — K is unavailable while it does
	var decider := int(GameState.get_active_player())
	if GameState.get_current_phase() == GameStateData.Phase.FIGHT:
		var sel := int(ai_player._get_fight_phase_selecting_player())
		if sel > 0:
			decider = sel
	if ai_player.is_ai_player(decider):
		return  # the AI's own pick — it is about to act on it
	var bs := _ai_card_board_signature()
	if bool(bs.busy) or str(bs.sig) == _ai_card_pick_signature:
		return
	var focus := str(_ai_suggestion_panel._meta.get("focus_unit_id", ""))
	if not (focus in bs.ids):
		focus = ""  # the viewed unit has acted (or left the phase) — show the AI's next pick
	var decision: Dictionary = ai_player.request_suggestion(focus)
	var meta: Dictionary = ai_player.last_suggestion_meta.duplicate()
	var u = GameState.get_unit(unit_id) if unit_id != "" else {}
	var uname := str(u.get("meta", {}).get("name", unit_id)) if u is Dictionary else unit_id
	if uname != "":
		meta["refreshed_after"] = uname
	print("Main: AI suggestion card refreshed (board changed: %s), after unit '%s', focus='%s'" % [str(bs.sig).left(80), unit_id, focus])
	_show_ai_suggestion_breakdown(decision, meta)

func _show_ai_suggestion_breakdown(decision: Dictionary, meta: Dictionary) -> void:
	"""Open (or refresh) the breakdown card showing how the suggestion was reached."""
	if _ai_suggestion_panel == null or not is_instance_valid(_ai_suggestion_panel):
		_ai_suggestion_panel = AISuggestionBreakdownPanelScript.new()
		_ai_suggestion_panel.name = "AISuggestionBreakdownPanel"
		add_child(_ai_suggestion_panel)
		_ai_suggestion_panel.z_index = UI_MODAL_Z
		_ai_suggestion_panel.refresh_requested.connect(_on_ai_suggestion_pressed)
		_ai_suggestion_panel.save_case_requested.connect(_on_ai_suggestion_save_case)
		_ai_suggestion_panel.unit_focus_requested.connect(_on_ai_suggestion_unit_focus)
		_ai_suggestion_panel.accept_requested.connect(_on_ai_suggestion_accept)
		if PhaseManager and not PhaseManager.phase_action_taken.is_connected(_on_action_for_ai_suggestion_card):
			PhaseManager.phase_action_taken.connect(_on_action_for_ai_suggestion_card)
		if PhaseManager and not PhaseManager.phase_changed.is_connected(_on_action_for_ai_suggestion_card):
			PhaseManager.phase_changed.connect(_on_action_for_ai_suggestion_card)
		_ai_suggestion_panel.closed.connect(_clear_ai_suggestion_overlay)
		_ai_suggestion_panel.option_hovered.connect(func(rec, i, chosen):
			if _ai_suggestion_overlay and is_instance_valid(_ai_suggestion_overlay):
				_ai_suggestion_overlay.preview_candidate(rec, i, chosen))
		_ai_suggestion_panel.option_unhovered.connect(func():
			if _ai_suggestion_overlay and is_instance_valid(_ai_suggestion_overlay):
				_ai_suggestion_overlay.clear_preview())
	# A modal dialog (Attack Assignment, Epic Challenge, stratagem windows…)
	# draws above every Control and swallows input, so the card would be
	# hidden under it and unclickable — exactly when the decision it explains
	# is being made. Host the card in its own exclusive window above the dialog.
	var modal := _top_modal_window()
	if modal != null:
		_host_ai_suggestion_panel_over(modal)
	elif _ai_suggestion_panel.get_parent() != self:
		_ai_suggestion_panel.reparent(self)
		if _ai_suggestion_host and is_instance_valid(_ai_suggestion_host):
			_ai_suggestion_host.hide()
	_ai_suggestion_panel.show_decision(decision, meta)
	var ai_for_gate = get_node_or_null("/root/AIPlayer")
	if ai_for_gate and ai_for_gate.has_method("can_accept_suggestion"):
		var gate: Dictionary = ai_for_gate.can_accept_suggestion(decision)
		_ai_suggestion_panel.set_accept_available(bool(gate.get("ok", false)), str(gate.get("reason", "")))
	_ai_card_pick_signature = str(_ai_card_board_signature().sig)
	_show_ai_suggestion_overlay(decision)
	print("Main: AI suggestion breakdown shown (%d records)%s" % [_ai_suggestion_panel.record_count,
		(" above modal '%s'" % modal.name) if modal != null else ""])

func _show_ai_suggestion_overlay(decision: Dictionary) -> void:
	"""Mark the suggestion on the board: which unit, its target, where it moves."""
	if _ai_suggestion_overlay == null or not is_instance_valid(_ai_suggestion_overlay):
		_ai_suggestion_overlay = AISuggestionBoardOverlayScript.new()
		_ai_suggestion_overlay.name = "AISuggestionBoardOverlay"
		$BoardRoot.add_child(_ai_suggestion_overlay)
		if PhaseManager:
			PhaseManager.phase_changed.connect(func(_p): _clear_ai_suggestion_overlay())
			# An action moved/killed models: re-resolve so rings follow the units.
			PhaseManager.phase_action_taken.connect(func(_a): _refresh_ai_suggestion_overlay.call_deferred())
	_ai_suggestion_overlay.show_suggestion(decision)
	print("Main: AI suggestion board overlay -> %s" % str(_ai_suggestion_overlay.summary()))

func _refresh_ai_suggestion_overlay() -> void:
	if _ai_suggestion_overlay == null or not is_instance_valid(_ai_suggestion_overlay):
		return
	if _ai_suggestion_panel == null or not is_instance_valid(_ai_suggestion_panel) or not _ai_suggestion_panel.visible:
		return
	if _ai_suggestion_panel.accepted:
		_ai_suggestion_overlay.clear()  # already carried out — nothing left to mark
		return
	_ai_suggestion_overlay.show_suggestion(_ai_suggestion_panel._decision)

func _clear_ai_suggestion_overlay() -> void:
	if _ai_suggestion_overlay and is_instance_valid(_ai_suggestion_overlay):
		_ai_suggestion_overlay.clear()

func _on_ai_suggestion_accept() -> void:
	"""'Accept' on the breakdown card: carry the suggested action out for the
	player (AIPlayer.accept_suggestion — the AI's own execution path)."""
	var ai_player = get_node_or_null("/root/AIPlayer")
	if not ai_player or _ai_suggestion_panel == null or not is_instance_valid(_ai_suggestion_panel):
		return
	var decision: Dictionary = _ai_suggestion_panel._decision
	print("Main: AI suggestion accepted by player -> %s" % str(decision.get("_ai_description", decision.get("type", ""))))
	# The board overlay marks what is ABOUT to happen — clear it first so it
	# does not linger over the result.
	_clear_ai_suggestion_overlay()
	var open_before := _open_decision_dialogs()
	var result: Dictionary = ai_player.accept_suggestion(decision)
	if result.get("success", false):
		_close_dialogs_answered_by_accept(open_before)
	if not is_instance_valid(_ai_suggestion_panel):
		return
	_ai_suggestion_panel.show_accept_result(result)
	var toast_mgr = get_node_or_null("/root/ToastManager")
	if toast_mgr:
		if result.get("success", false):
			toast_mgr.show_toast("Suggestion carried out", Color(0.6, 0.9, 0.6), 2.0)
		else:
			toast_mgr.show_toast("Could not accept: %s" % str(result.get("error", "")), Color(0.95, 0.5, 0.45), 3.0)
	print("Main: AI suggestion accept -> %s" % str(result))

func _open_decision_dialogs() -> Array:
	"""Visible decision dialogs (scripts under res://dialogs/) — the windows a
	player answers a pending decision in (re-roll, Overwatch, stratagem…)."""
	var out: Array = []
	for w in get_tree().root.find_children("*", "Window", true, false):
		if w == _ai_suggestion_host or not (w as Window).visible:
			continue
		var scr = w.get_script()
		if scr != null and str(scr.resource_path).begins_with("res://dialogs/"):
			out.append(w)
	return out

func _close_dialogs_answered_by_accept(open_before: Array) -> void:
	"""ACCEPT-SUGGESTION: the accepted action answered the decision a dialog that
	was already open was asking (e.g. Keep Roll on the Command Re-roll dialog).
	The dialog is now stale — clicking it would send a second answer — so close
	it WITHOUT running its own button/dismiss handlers. Dialogs the accepted
	action itself opened (a new decision) are left alone."""
	for w in open_before:
		if not is_instance_valid(w) or not (w as Window).visible or w.is_queued_for_deletion():
			continue
		# The card may be hosted above this dialog — take it out first.
		if _ai_suggestion_host and is_instance_valid(_ai_suggestion_host) and w.is_ancestor_of(_ai_suggestion_host):
			if _ai_suggestion_panel and is_instance_valid(_ai_suggestion_panel):
				_ai_suggestion_panel.reparent(self)
			_ai_suggestion_host.hide()
			_ai_suggestion_host.get_parent().remove_child(_ai_suggestion_host)
		if "_choice_made" in w:
			w._choice_made = true
		print("Main: ACCEPT-SUGGESTION closing answered dialog '%s' (%s)" % [w.name, str(w.get_script().resource_path)])
		(w as Window).hide()
		w.queue_free()

func _on_ai_suggestion_save_case(verdict: String, note: String) -> void:
	"""'Good call' / 'Bad call' on the breakdown card: save the position and the
	suggestion as a regression case (AISuggestionTestCases)."""
	var result: Dictionary = AISuggestionTestCasesScript.save_case(_ai_suggestion_panel._decision, _ai_suggestion_panel._meta, verdict, note)
	_ai_suggestion_panel.show_case_saved(result)
	var toast_mgr = get_node_or_null("/root/ToastManager")
	if toast_mgr:
		if result.get("ok", false):
			toast_mgr.show_toast("AI test case saved (%s call)" % verdict, Color(0.6, 0.9, 0.6), 2.0)
		else:
			toast_mgr.show_toast("Could not save AI test case", Color(0.95, 0.5, 0.45), 2.5)
	print("Main: AI test case save (%s) -> %s" % [verdict, str(result)])

func _top_modal_window() -> Window:
	"""The most recently added visible exclusive (modal) window, if any."""
	var found: Window = null
	for w in get_tree().root.find_children("*", "Window", true, false):
		if w == _ai_suggestion_host or not w.visible or w.is_queued_for_deletion():
			continue
		if (w as Window).exclusive:
			found = w
	return found

func _host_ai_suggestion_panel_over(modal: Window) -> void:
	if _ai_suggestion_host == null or not is_instance_valid(_ai_suggestion_host):
		_ai_suggestion_host = Window.new()
		_ai_suggestion_host.name = "AISuggestionHost"
		_ai_suggestion_host.borderless = true
		_ai_suggestion_host.unresizable = true
		_ai_suggestion_host.transient = true
		_ai_suggestion_host.exclusive = true
		_ai_suggestion_host.set_meta(AISuggestionBreakdownPanelScript.HOST_META, true)
		_ai_suggestion_host.close_requested.connect(func(): _ai_suggestion_panel.close())
	if _ai_suggestion_host.get_parent() != modal:
		if _ai_suggestion_host.get_parent() != null:
			_ai_suggestion_host.get_parent().remove_child(_ai_suggestion_host)
		modal.add_child(_ai_suggestion_host)
	if _ai_suggestion_panel.get_parent() != _ai_suggestion_host:
		_ai_suggestion_panel.reparent(_ai_suggestion_host, false)
	_ai_suggestion_host.show()

func _hook_window_for_ai_suggestion(node: Node) -> void:
	"""K inside a modal dialog: the dialog's window has keyboard focus, so
	Main._input never sees the key. Listen on every window's own input."""
	if not (node is Window) or node == _ai_suggestion_host or node.has_meta("_ai_k_hooked"):
		return
	node.set_meta("_ai_k_hooked", true)
	(node as Window).window_input.connect(_on_dialog_window_input.bind(node))

func _on_dialog_window_input(event: InputEvent, win: Window) -> void:
	if not (event is InputEventKey and event.pressed and not event.echo):
		return
	if not KeybindingManager.matches_action(event, "ai_suggestion"):
		return
	if not (_ai_suggestion_button and _ai_suggestion_button.visible):
		return
	var focus = win.gui_get_focus_owner()
	if focus is LineEdit or focus is TextEdit:
		return  # typing a 'k' into a text field
	win.set_input_as_handled()
	print("Main: AI suggestion requested from inside dialog '%s'" % win.name)
	_on_ai_suggestion_pressed.call_deferred()

func _on_reserves_button_pressed() -> void:
	if _selected_unit_for_reserves == "":
		return

	var unit_id = _selected_unit_for_reserves
	var unit_data = GameState.get_unit(unit_id)
	if unit_data.is_empty():
		return

	# Determine reserve type
	var reserve_type = "deep_strike" if GameState.unit_has_deep_strike(unit_id) else "strategic_reserves"

	print("Main: Placing unit %s in reserves (type: %s)" % [unit_id, reserve_type])

	var action = {
		"type": "PLACE_IN_RESERVES",
		"unit_id": unit_id,
		"reserve_type": reserve_type,
		"phase": GameStateData.Phase.DEPLOYMENT,
		"timestamp": Time.get_unix_time_from_system()
	}

	var result = NetworkIntegration.route_action(action)

	if result.success:
		var unit_name = unit_data.get("meta", {}).get("name", unit_id)
		var type_label = "Deep Strike" if reserve_type == "deep_strike" else "Strategic Reserves"
		var toast_mgr = get_node_or_null("/root/ToastManager")
		if toast_mgr:
			toast_mgr.show_success("%s placed in %s" % [unit_name, type_label])
		print("Main: Successfully placed %s in %s" % [unit_name, type_label])

		# Trigger deployment alternation (reserves count as a deployment action)
		if has_node("/root/TurnManager"):
			get_node("/root/TurnManager").check_deployment_alternation(unit_id)
	else:
		var errors = result.get("errors", [])
		var error_msg = errors[0] if errors.size() > 0 else "Failed to place in reserves"
		var toast_mgr = get_node_or_null("/root/ToastManager")
		if toast_mgr:
			toast_mgr.show_error(error_msg)
		print("Main: Failed to place in reserves: %s" % str(errors))

	_selected_unit_for_reserves = ""
	refresh_unit_list()
	update_ui()

func _show_deep_strike_placement_dialog(unit_id: String) -> void:
	"""P2-80: Show dialog for choosing between Deep Strike and Strategic Reserves placement rules."""
	var unit = GameState.get_unit(unit_id)
	if unit.is_empty():
		return
	var unit_name = unit.get("meta", {}).get("name", unit_id)
	print("Main: P2-80 — Showing DeepStrikePlacementDialog for %s" % unit_name)

	var dialog = load("res://dialogs/DeepStrikePlacementDialog.gd").new()
	add_child(dialog)
	dialog.always_on_top = true
	dialog.setup(unit_id, unit_name)
	dialog.placement_chosen.connect(_on_deep_strike_placement_chosen)
	DialogUtils.popup_at_bottom(dialog)

func _on_deep_strike_placement_chosen(unit_id: String, placement_type: String) -> void:
	"""P2-80: Handle player's choice of placement type."""
	print("Main: P2-80 — Player chose %s placement for %s" % [placement_type, unit_id])
	_reinforcement_placement_type = placement_type
	_begin_reinforcement_placement(unit_id)

# Movement-phase mirror of _deploy_try_switch_unit: while a reinforcement
# placement session is live, selecting a DIFFERENT unit (reserve or deployed)
# is blocked once models are on the table (undo them first), and a session
# with nothing placed yet is cancelled cleanly — reset_unit() restores the
# old unit to IN_RESERVES — so exactly one session drives the board at a
# time. Without this, switching mid-placement stranded the old unit in
# DEPLOYING (it vanished from the reinforcements list) or left the placement
# ghost live underneath a newly started normal move. Returns true when the
# caller may proceed with new_unit_id; false = keep the current session
# (also for re-selecting the unit already being placed — proceeding would
# restart placement and silently wipe its placed models).
func _reinforcement_try_switch_unit(new_unit_id: String) -> bool:
	if not (deployment_controller and is_instance_valid(deployment_controller) \
			and deployment_controller.is_reinforcement_mode and deployment_controller.is_placing()):
		return true
	if str(deployment_controller.get_current_unit()) == new_unit_id:
		return false  # already placing this unit — nothing to do
	if deployment_controller.get_placed_count() > 0:
		var toast_mgr = get_node_or_null("/root/ToastManager")
		if toast_mgr:
			toast_mgr.show_warning("Undo the placed models before switching units")
		return false
	print("Main: Cancelling 0-placed reinforcement placement of %s to switch to %s" % [deployment_controller.get_current_unit(), new_unit_id])
	deployment_controller.reset_unit()
	_hide_deep_strike_exclusion()
	_selected_unit_for_reserves = ""
	_reinforcement_placement_type = ""
	return true

# A placement session (reinforcement arrival OR Rapid Ingress) makes the
# arriving unit the acting unit. Auto-confirm the previously selected unit's
# pending move (same QoL as switching units in the list), then DROP the stale
# movement selection — leaving it set meant the pad's move-mode menu (Move /
# Advance / Stay Still) and Start's confirm-move fallback could still act on
# that unit underneath the placement session, which is how deep-striking with
# the controller showed movement options instead of a deploy confirm. Shared
# by both placement entry points so Rapid Ingress gets the same protection as
# a normal reserves arrival.
func _clear_stale_movement_selection_for_placement() -> void:
	if movement_controller and is_instance_valid(movement_controller) \
			and str(movement_controller.active_unit_id) != "":
		movement_controller._auto_confirm_pending_move(str(movement_controller.active_unit_id))
		movement_controller._clear_selection()
		movement_controller.active_unit_id = ""
		movement_controller._update_selected_unit_display()

## Codex: Adeptus Custodes (WP-C5): when the reserve unit's owner has a
## unit_selected_to_ingress stratagem and the Movement phase has not asked for
## this unit yet, send CUS11E_SELECT_INGRESS_UNIT and return true — the
## placement resumes from _on_cus11e_ingress_unit_ready.
func _cus11e_route_ingress_selection(unit_id: String, unit: Dictionary) -> bool:
	var pm = get_node_or_null("/root/PhaseManager")
	var phase = pm.current_phase_instance if pm != null else null
	if phase == null or not phase.has_signal("cus11e_ingress_unit_ready") or phase._cus11e_ingress_asked.has(unit_id):
		return false
	var owner := int(unit.get("owner", 0))
	if not load("res://scripts/codex/custodes/CustodesCodex11e.gd").player_has_window_stratagem(owner, "unit_selected_to_ingress"):
		return false
	if not phase.cus11e_ingress_unit_ready.is_connected(_on_cus11e_ingress_unit_ready):
		phase.cus11e_ingress_unit_ready.connect(_on_cus11e_ingress_unit_ready)
	_cus11e_ingress_placement_type = _reinforcement_placement_type
	print("Main: %s selected to make an ingress move — unit_selected_to_ingress may open first" % unit_id)
	var res = NetworkIntegration.route_action({"type": "CUS11E_SELECT_INGRESS_UNIT", "unit_id": unit_id, "player": owner})
	if not res.get("success", false):
		push_warning("Main: CUS11E_SELECT_INGRESS_UNIT failed for %s: %s — placing without the window" % [unit_id, str(res.get("error", res.get("errors", "?")))])
		return false
	return true

var _cus11e_ingress_placement_type: String = ""

func _on_cus11e_ingress_unit_ready(unit_id: String) -> void:
	print("Main: %s ready for its ingress placement" % unit_id)
	if _reinforcement_placement_type == "" and _cus11e_ingress_placement_type != "":
		_reinforcement_placement_type = _cus11e_ingress_placement_type
	_cus11e_ingress_placement_type = ""
	call_deferred("_begin_reinforcement_placement", unit_id)

func _begin_reinforcement_placement(unit_id: String) -> void:
	"""Start placing a reserve unit on the battlefield as reinforcement"""
	var unit = GameState.get_unit(unit_id)
	if unit.is_empty():
		return

	# Session-switch semantics for direct callers (placement-choice dialog,
	# tests): same rules as the selection handlers.
	if not _reinforcement_try_switch_unit(unit_id):
		return

	_clear_stale_movement_selection_for_placement()

	# Codex: Adeptus Custodes GOLDEN LIGHT OF THE MOIRAIDES (CustodesCodex11e.gd):
	# a unit selected to make an ingress move opens unit_selected_to_ingress
	# first; the placement starts on the phase's cus11e_ingress_unit_ready.
	if _cus11e_route_ingress_selection(unit_id, unit):
		return

	var unit_name = unit.get("meta", {}).get("name", unit_id)
	# NULL-safe: loaded saves can carry "reserve_type": null, and the value
	# flows into DeploymentController.reinforcement_placement_type (a typed
	# String) — assigning Nil there is a runtime error.
	var reserve_type = unit.get("reserve_type", "strategic_reserves")
	if reserve_type == null:
		reserve_type = "strategic_reserves"

	# P2-80: Use the chosen placement type if available, otherwise default to reserve_type
	var placement_type = _reinforcement_placement_type if _reinforcement_placement_type != "" else reserve_type
	var type_label = "Deep Strike" if placement_type == "deep_strike" else "Strategic Reserves"

	print("Main: Beginning reinforcement placement for %s (%s)" % [unit_name, type_label])

	# Ensure deployment controller exists (it's freed during phase transitions)
	if not deployment_controller:
		print("Main: Creating deployment controller for reinforcement placement")
		setup_deployment_controller()

	# Use the deployment controller to handle model placement
	if deployment_controller:
		# Set reinforcement mode flag on deployment controller
		deployment_controller.is_reinforcement_mode = true
		# P2-80: Store placement type override on the controller for real-time validation
		deployment_controller.reinforcement_placement_type = placement_type

		# Temporarily set unit status to DEPLOYING so the controller can work with it
		if has_node("/root/PhaseManager"):
			var phase_manager = get_node("/root/PhaseManager")
			if phase_manager.current_phase_instance:
				phase_manager.apply_state_changes([{
					"op": "set",
					"path": "units.%s.status" % unit_id,
					"value": GameStateData.UnitStatus.DEPLOYING
				}])

		deployment_controller.unit_id = unit_id
		deployment_controller.model_idx = 0
		deployment_controller.placement_order.clear()
		# 24.10/20.04: an Attached unit arrives from reserves as ONE unit, so the
		# player must place the leader's model too — not just the bodyguard squad.
		# setup_placement_models folds every attached CHARACTER still in reserves
		# into this same placement session (combined mode), exactly as deployment
		# does. Without it the session was sized off the bodyguard alone and the
		# phase handler silently teleported the leader 1" to the right of the
		# squad's first model (usually straight on top of another base).
		deployment_controller.setup_placement_models(unit_id, true)
		deployment_controller.formation_rotation = 0.0
		deployment_controller.formation_mode = "SINGLE"
		deployment_controller.setup_model_type_picker()
		deployment_controller.preselect_first_model_type()

		# Create ghost for placement
		deployment_controller._create_ghost()

		# Store that we're in reinforcement mode
		_selected_unit_for_reserves = unit_id

		# Connect to confirm signal for reinforcement completion
		if not deployment_controller.unit_confirmed.is_connected(_on_reinforcement_confirmed):
			deployment_controller.unit_confirmed.connect(_on_reinforcement_confirmed)

		# Show attached characters in the status text
		var attached_char_names = []
		var attachment_data = unit.get("attachment_data", {})
		for char_id in attachment_data.get("attached_characters", []):
			var char_unit = GameState.get_unit(char_id)
			if char_unit.get("status", 0) == GameStateData.UnitStatus.IN_RESERVES:
				attached_char_names.append(char_unit.get("meta", {}).get("name", char_id))
		var char_suffix = ""
		if attached_char_names.size() > 0:
			char_suffix = " + " + ", ".join(attached_char_names)
		status_label.text = "Placing reinforcement: %s%s (%s) — >%.0f\" from enemies" % [unit_name, char_suffix, type_label, GameConstants.reinforcement_min_enemy_distance_inches()]
		# P2-80: Show board edge constraint only for strategic reserves placement
		if placement_type == "strategic_reserves":
			status_label.text += " — within 6\" of board edge"
		# Check for enemy Omni-scramblers creating 12" denial zones
		var active_player = GameState.get_active_player()
		var omni_positions = GameState.get_omni_scrambler_positions(active_player)
		if omni_positions.size() > 0:
			status_label.text += " — >12\" from Omni-scramblers"

		# Show 9" exclusion bubbles around all enemy models
		_show_deep_strike_exclusion()

		unit_list.visible = false
		show_unit_card(unit_id)
		# The unit is now DEPLOYING, not IN_RESERVES — lift its chip off the
		# off-board tray so the rail shows what is still waiting. Cancelling
		# puts it back (see _cancel_reinforcement_to_list).
		refresh_reserves_ui()

# Read the deployment controller's placement buffers back out, per unit.
# A combined set-up (bodyguard + attached CHARACTERs, see
# DeploymentController.setup_placement_models) indexes temp_positions by the
# COMBINED model list, so it has to be split before it can be dispatched: the
# action carries the bodyguard's models in `model_positions` and each leader's
# in `character_model_positions[char_id]`, both indexed by that unit's own
# models array. Plain (un-combined) sessions pass straight through.
# Returns {model_positions, model_rotations, character_model_positions,
# character_model_rotations}.
func _split_placement_positions(bodyguard_id: String) -> Dictionary:
	var out := {
		"model_positions": [],
		"model_rotations": [],
		"character_model_positions": {},
		"character_model_rotations": {},
	}
	if not deployment_controller:
		return out

	if not deployment_controller.is_combined_deployment:
		for pos in deployment_controller.temp_positions:
			out["model_positions"].append(pos)
		out["model_rotations"] = deployment_controller.temp_rotations.duplicate()
		return out

	var bg_model_count = GameState.get_unit(bodyguard_id).get("models", []).size()
	out["model_positions"].resize(bg_model_count)  # nulls = model not placed
	out["model_rotations"].resize(bg_model_count)
	out["model_rotations"].fill(0.0)

	for i in range(deployment_controller.combined_models.size()):
		var cm = deployment_controller.combined_models[i]
		var owner_id = str(cm["unit_id"])
		var midx = int(cm["model_idx"])
		var pos = deployment_controller.temp_positions[i] if i < deployment_controller.temp_positions.size() else null
		var rot = deployment_controller.temp_rotations[i] if i < deployment_controller.temp_rotations.size() else 0.0
		if owner_id == bodyguard_id:
			if midx < out["model_positions"].size():
				out["model_positions"][midx] = pos
				out["model_rotations"][midx] = rot
			continue
		if not out["character_model_positions"].has(owner_id):
			var char_count = GameState.get_unit(owner_id).get("models", []).size()
			var cp := []
			cp.resize(char_count)
			var cr := []
			cr.resize(char_count)
			cr.fill(0.0)
			out["character_model_positions"][owner_id] = cp
			out["character_model_rotations"][owner_id] = cr
		if midx < out["character_model_positions"][owner_id].size():
			out["character_model_positions"][owner_id][midx] = pos
			out["character_model_rotations"][owner_id][midx] = rot
	return out

func _on_reinforcement_confirmed() -> void:
	"""Handle reinforcement placement completion"""
	if _selected_unit_for_reserves == "":
		return

	var unit_id = _selected_unit_for_reserves
	var unit_data = GameState.get_unit(unit_id)

	if unit_data.is_empty() or not deployment_controller:
		return

	# Collect model positions from the deployment controller
	var split = _split_placement_positions(unit_id)
	var model_positions = split["model_positions"]
	var model_rotations = split["model_rotations"]

	print("Main: Reinforcement placement confirmed for %s with %d model positions (+%d attached character(s))" % [
		unit_id, model_positions.size(), split["character_model_positions"].size()])

	# Reset the unit status back to IN_RESERVES before sending the action
	# (the action processor will set it to DEPLOYED)
	if has_node("/root/PhaseManager"):
		var phase_manager = get_node("/root/PhaseManager")
		if phase_manager.current_phase_instance:
			phase_manager.apply_state_changes([{
				"op": "set",
				"path": "units.%s.status" % unit_id,
				"value": GameStateData.UnitStatus.IN_RESERVES
			}])

	# Create the reinforcement action
	# P2-80: Include placement_type if it differs from the unit's reserve_type
	var action = {
		"type": "PLACE_REINFORCEMENT",
		"unit_id": unit_id,
		"model_positions": model_positions,
		"model_rotations": model_rotations,
		"phase": GameStateData.Phase.MOVEMENT,
		"timestamp": Time.get_unix_time_from_system()
	}
	if _reinforcement_placement_type != "":
		action["placement_type"] = _reinforcement_placement_type
	# Attached CHARACTERs placed in this same session travel with the action so
	# the phase uses the player's chosen spots (and validates them) instead of
	# falling back to its auto-offset.
	if not split["character_model_positions"].is_empty():
		action["character_model_positions"] = split["character_model_positions"]
		action["character_model_rotations"] = split["character_model_rotations"]

	var result = NetworkIntegration.route_action(action)

	if result.success:
		var unit_name = unit_data.get("meta", {}).get("name", unit_id)
		# Check for attached characters that also arrived
		var attachment_data = unit_data.get("attachment_data", {})
		var arrived_chars = []
		for char_id in attachment_data.get("attached_characters", []):
			var char_unit = GameState.get_unit(char_id)
			if char_unit.get("status", 0) == GameStateData.UnitStatus.DEPLOYED:
				arrived_chars.append(char_unit.get("meta", {}).get("name", char_id))
		var toast_text = "Reinforcement arrived: %s" % unit_name
		if arrived_chars.size() > 0:
			toast_text += " + " + ", ".join(arrived_chars)
		var toast_mgr = get_node_or_null("/root/ToastManager")
		if toast_mgr:
			toast_mgr.show_success(toast_text)
		print("Main: Reinforcement placed successfully for %s" % toast_text)
	else:
		var errors = result.get("errors", [])
		var error_msg = errors[0] if errors.size() > 0 else "Failed to place reinforcement"
		var toast_mgr = get_node_or_null("/root/ToastManager")
		if toast_mgr:
			toast_mgr.show_error(error_msg)
		print("Main: Reinforcement placement failed: %s" % str(errors))

	_selected_unit_for_reserves = ""
	_reinforcement_placement_type = ""  # P2-80: Clear placement type choice

	# Hide deep strike exclusion bubbles
	_hide_deep_strike_exclusion()

	# Reset reinforcement mode
	if deployment_controller:
		deployment_controller.is_reinforcement_mode = false
		deployment_controller.reinforcement_placement_type = ""  # P2-80: Clear

	# Disconnect reinforcement signal
	if deployment_controller.unit_confirmed.is_connected(_on_reinforcement_confirmed):
		deployment_controller.unit_confirmed.disconnect(_on_reinforcement_confirmed)

	refresh_unit_list()
	refresh_reserves_ui()
	update_ui()

# Controller "Undo Unit" (PadRouter B during placement): clear the ENTIRE unit's
# staged placement. For a movement-phase reinforcement this BACKS OUT to the unit
# list — the reserve unit returns to Reserves and re-appears under REINFORCEMENTS,
# so a player who decided not to bring it in right now can pick a different unit
# or end the phase (rather than being re-dropped into placement of the same unit).
# Mandatory deployment and scout-reserves keep the mouse "Reset" behaviour
# (clear + re-begin), since those flows are about placing the unit, not skipping it.
func pad_undo_unit() -> void:
	if not (deployment_controller and is_instance_valid(deployment_controller) and deployment_controller.is_placing()):
		return
	if current_phase == GameStateData.Phase.MOVEMENT and deployment_controller.is_reinforcement_mode:
		_cancel_reinforcement_to_list()
	else:
		_on_reset_pressed()

# Cancel an in-progress movement-phase reinforcement placement and return to the
# unit list. reset_unit() clears the staged models + previews and restores the
# unit to IN_RESERVES (it is reinforcement mode), and clears is_placing /
# is_reinforcement_mode. We then tear down the reinforcement UI the same way
# _on_reinforcement_confirmed does (exclusion bubbles, confirm signal, selection
# state) and re-show the movement unit list so the reserve unit is selectable again.
func _cancel_reinforcement_to_list() -> void:
	deployment_controller.reset_unit()
	_hide_deep_strike_exclusion()
	if deployment_controller.unit_confirmed.is_connected(_on_reinforcement_confirmed):
		deployment_controller.unit_confirmed.disconnect(_on_reinforcement_confirmed)
	_selected_unit_for_reserves = ""
	_reinforcement_placement_type = ""
	# Coherency warning may have been shown for the partial placement — clear it.
	if coherency_banner and is_instance_valid(coherency_banner):
		coherency_banner.visible = false
	# Return to the movement unit list (the reserve unit re-appears under the
	# REINFORCEMENTS header, still available to bring in later).
	unit_card.visible = false
	unit_list.visible = true
	if movement_controller and is_instance_valid(movement_controller) and movement_controller.has_method("_refresh_unit_list"):
		movement_controller._refresh_unit_list()
	# reset_unit() put the unit back to IN_RESERVES without emitting an action,
	# so the tray/badge need an explicit nudge to re-list it.
	refresh_reserves_ui()
	update_ui()

# ISS-067 (11e 24.31) — Scout unit in Strategic Reserves may be set up wholly
# within its own deployment zone during the Scout phase. Reuses the deployment
# controller's ghost placement machinery in scout-reserves mode (normal
# "wholly within DZ" validation), then dispatches SCOUT_RESERVES_DEPLOY.
func _begin_scout_reserves_placement(unit_id: String) -> void:
	var unit = GameState.get_unit(unit_id)
	if unit.is_empty():
		return

	var unit_name = unit.get("meta", {}).get("name", unit_id)
	print("Main: Beginning Scout reserves placement for %s (24.31)" % unit_name)

	# Ensure deployment controller exists (it's freed during phase transitions)
	if not deployment_controller:
		print("Main: Creating deployment controller for Scout reserves placement")
		setup_deployment_controller()

	if not deployment_controller:
		return

	# Scout-reserves mode uses normal "wholly within deployment zone" validation
	# but emits unit_confirmed on confirm so we can dispatch SCOUT_RESERVES_DEPLOY.
	deployment_controller.is_scout_reserves_mode = true
	deployment_controller.is_reinforcement_mode = false
	deployment_controller.is_infiltrators_mode = false

	# Temporarily set unit status to DEPLOYING so the controller can work with it
	if has_node("/root/PhaseManager"):
		var phase_manager = get_node("/root/PhaseManager")
		if phase_manager.current_phase_instance:
			phase_manager.apply_state_changes([{
				"op": "set",
				"path": "units.%s.status" % unit_id,
				"value": GameStateData.UnitStatus.DEPLOYING
			}])

	deployment_controller.unit_id = unit_id
	deployment_controller.model_idx = 0
	deployment_controller.temp_positions.clear()
	deployment_controller.temp_rotations.clear()
	var unit_data = GameState.get_unit(unit_id)
	deployment_controller.temp_positions.resize(unit_data["models"].size())
	deployment_controller.temp_rotations.resize(unit_data["models"].size())
	deployment_controller.temp_rotations.fill(0.0)
	deployment_controller.formation_rotation = 0.0

	# Create ghost for placement
	deployment_controller._create_ghost()

	_selected_unit_for_reserves = unit_id

	# Connect to confirm signal for scout-reserves completion
	if not deployment_controller.unit_confirmed.is_connected(_on_scout_reserves_confirmed):
		deployment_controller.unit_confirmed.connect(_on_scout_reserves_confirmed)

	status_label.text = "Scout reserves: set up %s wholly within your deployment zone (24.31)" % unit_name

	# Make sure the active player's deployment zone is shown/highlighted while
	# placing — reserve Scouts must be set up wholly within it (24.31). This also
	# corrects the highlight after a scout-phase hand-off to the other player.
	update_deployment_zone_visibility()

	# Wire the unit-card buttons for scout-reserves placement. Disconnect any
	# scout-move handlers so Confirm/Reset/Undo route to the deployment controller
	# (via the SCOUT cases of _on_confirm_pressed / _on_reset_pressed / _on_undo_pressed).
	if confirm_button.pressed.is_connected(_on_scout_confirm_pressed):
		confirm_button.pressed.disconnect(_on_scout_confirm_pressed)
	if reset_button.pressed.is_connected(_on_scout_skip_pressed):
		reset_button.pressed.disconnect(_on_scout_skip_pressed)
	confirm_button.text = "Confirm Deploy"
	reset_button.text = "Reset"
	undo_button.text = "Undo"

	unit_list.visible = false
	show_unit_card(unit_id)
	update_unit_card_buttons()
	update_ui()

func _on_scout_reserves_confirmed() -> void:
	"""Handle Scout reserves placement completion — dispatch SCOUT_RESERVES_DEPLOY."""
	if _selected_unit_for_reserves == "":
		return

	var unit_id = _selected_unit_for_reserves
	var unit_data = GameState.get_unit(unit_id)

	if unit_data.is_empty() or not deployment_controller:
		return

	# Collect model positions from the deployment controller
	var model_positions = []
	for pos in deployment_controller.temp_positions:
		model_positions.append(pos)

	print("Main: Scout reserves placement confirmed for %s with %d model positions" % [unit_id, model_positions.size()])

	# Reset the unit status back to IN_RESERVES before sending the action
	# (the action processor will set it to DEPLOYED).
	if has_node("/root/PhaseManager"):
		var phase_manager = get_node("/root/PhaseManager")
		if phase_manager.current_phase_instance:
			phase_manager.apply_state_changes([{
				"op": "set",
				"path": "units.%s.status" % unit_id,
				"value": GameStateData.UnitStatus.IN_RESERVES
			}])

	var action = {
		"type": "SCOUT_RESERVES_DEPLOY",
		"unit_id": unit_id,
		"model_positions": model_positions,
		"player": GameState.get_active_player()
	}
	var result = NetworkIntegration.route_action(action)

	var toast_mgr = get_node_or_null("/root/ToastManager")
	if result.get("success", false):
		var unit_name = unit_data.get("meta", {}).get("name", unit_id)
		if toast_mgr:
			toast_mgr.show_success("Scout reserves deployed: %s" % unit_name)
		print("Main: Scout reserves deployed successfully for %s" % unit_name)
	else:
		var errors = result.get("errors", [])
		var error_msg = errors[0] if errors.size() > 0 else "Failed to deploy Scout reserves"
		if toast_mgr:
			toast_mgr.show_error(error_msg)
		print("Main: Scout reserves deployment failed: %s" % str(errors))

	_selected_unit_for_reserves = ""

	# Reset scout-reserves mode
	if deployment_controller:
		deployment_controller.is_scout_reserves_mode = false

	# Disconnect scout-reserves signal
	if deployment_controller.unit_confirmed.is_connected(_on_scout_reserves_confirmed):
		deployment_controller.unit_confirmed.disconnect(_on_scout_reserves_confirmed)

	_scout_active_unit_id = ""
	refresh_unit_list()
	update_ui()

func _placement_arriving_owner() -> int:
	"""The player whose unit the DeploymentController is currently placing.
	NOT the active player during a Rapid Ingress — that runs reinforcement
	placement for the non-active player — so every "enemy" and "your opponent"
	the placement helpers draw has to be resolved from this, not from
	GameState.get_active_player()."""
	if deployment_controller and deployment_controller.unit_id != "":
		var u := GameState.get_unit(deployment_controller.unit_id)
		if u.has("owner"):
			return int(u.get("owner"))
	return GameState.get_active_player()

func _show_deep_strike_exclusion() -> void:
	"""Show placement helpers for reinforcement placement: the 9\" exclusion
	bubbles around all enemy models, plus — when the unit is arriving from
	Strategic Reserves — the valid 6\"-from-board-edge band it must be set up in."""
	_hide_deep_strike_exclusion()  # Clean up any existing visual
	# The bubbles belong to the ARRIVING player's enemies. Under Rapid Ingress
	# the arriving player is the non-active one, so reading the active player
	# here drew bubbles around the arriving player's own army.
	var active_player = _placement_arriving_owner()
	var enemy_positions = GameState.get_enemy_model_positions(active_player)
	if not enemy_positions.is_empty():
		_deep_strike_exclusion_visual = load("res://scripts/DeepStrikeExclusionVisual.gd").new()
		if ghost_layer:
			ghost_layer.add_child(_deep_strike_exclusion_visual)
		else:
			add_child(_deep_strike_exclusion_visual)
		_deep_strike_exclusion_visual.show_exclusion(enemy_positions)
	# Strategic Reserves also constrains placement to within 6" of a board edge.
	# Show that valid band regardless of whether any enemies are on the board.
	if _is_strategic_reserves_placement():
		_show_strategic_reserves_zone()

func _hide_deep_strike_exclusion() -> void:
	"""Hide and free the reinforcement placement helper visuals."""
	if _deep_strike_exclusion_visual and is_instance_valid(_deep_strike_exclusion_visual):
		_deep_strike_exclusion_visual.hide_exclusion()
		_deep_strike_exclusion_visual.queue_free()
		_deep_strike_exclusion_visual = null
	_hide_strategic_reserves_zone()

func _is_strategic_reserves_placement() -> bool:
	"""True when the unit currently being placed is arriving via Strategic Reserves
	(so the 6\"-from-edge constraint applies). Mirrors the effective placement type
	used by DeploymentController._validate_reinforcement_position: the placement-type
	override wins, otherwise the unit's own reserve_type (default strategic_reserves)."""
	if not deployment_controller:
		return false
	var uid = deployment_controller.unit_id
	if uid == "":
		return false
	var override_type = deployment_controller.reinforcement_placement_type
	if override_type != "":
		return override_type == "strategic_reserves"
	var unit = GameState.get_unit(uid)
	if unit.is_empty():
		return false
	return unit.get("reserve_type", "strategic_reserves") == "strategic_reserves"

func _show_strategic_reserves_zone() -> void:
	"""Show the within-6\"-of-edge valid placement band for Strategic Reserves."""
	_hide_strategic_reserves_zone()
	_strategic_reserves_zone_visual = load("res://scripts/StrategicReservesZoneVisual.gd").new()
	if ghost_layer:
		ghost_layer.add_child(_strategic_reserves_zone_visual)
	else:
		add_child(_strategic_reserves_zone_visual)
	# Pass the arriving unit's owner so the opponent-DZ carve-out is drawn for
	# the right player during a Rapid Ingress (the arriving player is the
	# NON-active one there).
	_strategic_reserves_zone_visual.show_zone(_placement_arriving_owner(), deployment_controller)

func _hide_strategic_reserves_zone() -> void:
	"""Hide and free the Strategic Reserves valid-zone visual."""
	if _strategic_reserves_zone_visual and is_instance_valid(_strategic_reserves_zone_visual):
		_strategic_reserves_zone_visual.hide_zone()
		_strategic_reserves_zone_visual.queue_free()
		_strategic_reserves_zone_visual = null

# T4-7: Rapid Ingress placement — same as reinforcement but uses PLACE_RAPID_INGRESS_REINFORCEMENT
var _rapid_ingress_unit_id: String = ""

func _begin_rapid_ingress_placement(unit_id: String) -> void:
	"""Start placing a reserve unit on the battlefield via Rapid Ingress stratagem."""
	var unit = GameState.get_unit(unit_id)
	if unit.is_empty():
		return

	# Same as a normal reserves arrival: the Rapid-Ingressing unit is the acting
	# unit now, so drop any stale movement selection. Without this the controller
	# could still pop the previously selected unit's move menu (the PadRouter
	# placement guard blocks that) OR — the narrower residual — Start's
	# confirm-move fallback could confirm that unit's staged move mid-placement.
	_clear_stale_movement_selection_for_placement()

	var unit_name = unit.get("meta", {}).get("name", unit_id)
	var reserve_type = unit.get("reserve_type", "strategic_reserves")
	var type_label = "Deep Strike" if reserve_type == "deep_strike" else "Strategic Reserves"

	print("Main: Beginning Rapid Ingress placement for %s (%s)" % [unit_name, type_label])

	# Ensure the deployment controller exists — it is freed and nulled on every
	# phase transition (setup_phase_controllers), and Rapid Ingress can be the
	# first placement of the Movement phase. The normal reinforcement / scout /
	# Kunnin' paths all recreate it on demand; Rapid Ingress previously did not,
	# so the whole `if deployment_controller:` block below silently no-op'd and
	# the stratagem spent CP with no placement UI ever appearing.
	if not deployment_controller:
		print("Main: Creating deployment controller for Rapid Ingress placement")
		setup_deployment_controller()

	# Use the deployment controller to handle model placement
	if deployment_controller:
		deployment_controller.is_reinforcement_mode = true

		# Temporarily set unit status to DEPLOYING so the controller can work with it
		if has_node("/root/PhaseManager"):
			var phase_manager = get_node("/root/PhaseManager")
			if phase_manager.current_phase_instance:
				phase_manager.apply_state_changes([{
					"op": "set",
					"path": "units.%s.status" % unit_id,
					"value": GameStateData.UnitStatus.DEPLOYING
				}])

		deployment_controller.unit_id = unit_id
		deployment_controller.model_idx = 0
		deployment_controller.placement_order.clear()
		# Same as a normal reserves arrival: an Attached unit ingresses as ONE
		# unit, so the leader's model is placed by the player in this session too.
		deployment_controller.setup_placement_models(unit_id, true)
		deployment_controller.formation_rotation = 0.0
		deployment_controller.formation_mode = "SINGLE"
		deployment_controller.setup_model_type_picker()
		deployment_controller.preselect_first_model_type()

		# Create ghost for placement
		deployment_controller._create_ghost()

		# Store that we're in rapid ingress placement mode
		_rapid_ingress_unit_id = unit_id

		# Online the ingress set-up is made by the NON-active player (15.07,
		# end of the opponent's Movement phase): exempt this placement from the
		# deployment controller's "not your turn" input gate, and drop the
		# "Waiting for Player N" banner while the local player sets up.
		deployment_controller.cross_turn_placement_player = 0
		var ri_nm = get_node_or_null("/root/NetworkManager")
		if ri_nm and ri_nm.is_networked() and not ri_nm.is_local_player_turn() \
				and int(unit.get("owner", 0)) == int(ri_nm.get_local_player()):
			deployment_controller.cross_turn_placement_player = int(ri_nm.get_local_player())
			_hide_waiting_overlay()
			print("Main: Rapid Ingress set-up by the non-active local Player %d — cross-turn placement enabled" % deployment_controller.cross_turn_placement_player)

		# Connect to confirm signal for rapid ingress completion
		if not deployment_controller.unit_confirmed.is_connected(_on_rapid_ingress_confirmed):
			deployment_controller.unit_confirmed.connect(_on_rapid_ingress_confirmed)

		status_label.text = "Rapid Ingress: placing %s (%s) — >%.0f\" from enemies" % [unit_name, type_label, GameConstants.reinforcement_min_enemy_distance_inches()]
		if reserve_type == "strategic_reserves":
			status_label.text += " — within 6\" of board edge"

		# Show 9" exclusion bubbles around all enemy models
		_show_deep_strike_exclusion()

		unit_list.visible = false
		show_unit_card(unit_id)

## 15.07 RAPID INGRESS online: USE_RAPID_INGRESS runs on the host and its
## result reaches BOTH peers here (GameManager.result_applied). The deciding
## player's own route_action only answered "pending", so the set-up branch of
## _on_movement_action_requested never ran there and the CP was spent with no
## placement UI while the host held the Movement phase for it. Start the 20.04
## ingress set-up on the deciding player's machine (host or client); the other
## peer is told who is setting up. Single-player never comes through here —
## route_action returns the phase result directly (no result_applied).
func _maybe_begin_networked_rapid_ingress(result: Dictionary) -> void:
	if str(result.get("action_type", "")) != "USE_RAPID_INGRESS" or not result.get("rapid_ingress_used", false):
		return
	var nm = get_node_or_null("/root/NetworkManager")
	if nm == null or not nm.has_method("is_networked") or not nm.is_networked():
		return
	var ri_unit_id := str(result.get("rapid_ingress_unit_id", ""))
	var ri_player := int(result.get("rapid_ingress_player", 0))
	if ri_player <= 0:
		ri_player = int(result.get("action_data", {}).get("player", 0))
	if ri_unit_id == "":
		return
	var unit_name := str(GameState.get_unit(ri_unit_id).get("meta", {}).get("name", ri_unit_id))
	if ri_player != int(nm.get_local_player()):
		print("Main: Rapid Ingress used online by Player %d (%s) — the set-up is made on their machine" % [ri_player, ri_unit_id])
		var toast_mgr = get_node_or_null("/root/ToastManager")
		if toast_mgr:
			toast_mgr.show_toast("Player %d used RAPID INGRESS — setting up %s..." % [ri_player, unit_name], Color.DODGER_BLUE, 5.0)
		return
	print("Main: Rapid Ingress used online by local Player %d — starting the ingress set-up for %s" % [ri_player, ri_unit_id])
	call_deferred("_begin_rapid_ingress_placement", ri_unit_id)

func _on_rapid_ingress_confirmed() -> void:
	"""Handle Rapid Ingress placement completion."""
	if _rapid_ingress_unit_id == "":
		return

	var unit_id = _rapid_ingress_unit_id
	var unit_data = GameState.get_unit(unit_id)

	if unit_data.is_empty() or not deployment_controller:
		return

	# Collect model positions from the deployment controller
	var split = _split_placement_positions(unit_id)
	var model_positions = split["model_positions"]
	var model_rotations = split["model_rotations"]

	print("Main: Rapid Ingress placement confirmed for %s with %d model positions (+%d attached character(s))" % [
		unit_id, model_positions.size(), split["character_model_positions"].size()])

	# Reset the unit status back to IN_RESERVES before sending the action
	# (the action processor will set it to DEPLOYED)
	if has_node("/root/PhaseManager"):
		var phase_manager = get_node("/root/PhaseManager")
		if phase_manager.current_phase_instance:
			phase_manager.apply_state_changes([{
				"op": "set",
				"path": "units.%s.status" % unit_id,
				"value": GameStateData.UnitStatus.IN_RESERVES
			}])

	# Create the rapid ingress reinforcement action
	var action = {
		"type": "PLACE_RAPID_INGRESS_REINFORCEMENT",
		"unit_id": unit_id,
		"model_positions": model_positions,
		"model_rotations": model_rotations,
		"phase": GameStateData.Phase.MOVEMENT,
		"timestamp": Time.get_unix_time_from_system()
	}
	if not split["character_model_positions"].is_empty():
		action["character_model_positions"] = split["character_model_positions"]
		action["character_model_rotations"] = split["character_model_rotations"]

	var result = NetworkIntegration.route_action(action)

	if result.success:
		var unit_name = unit_data.get("meta", {}).get("name", unit_id)
		var toast_mgr = get_node_or_null("/root/ToastManager")
		if toast_mgr:
			toast_mgr.show_success("Rapid Ingress: %s arrived!" % unit_name)
		print("Main: Rapid Ingress reinforcement placed successfully for %s" % unit_name)
	else:
		var errors = result.get("errors", [])
		var error_msg = errors[0] if errors.size() > 0 else "Failed to place reinforcement via Rapid Ingress"
		var toast_mgr = get_node_or_null("/root/ToastManager")
		if toast_mgr:
			toast_mgr.show_error(error_msg)
		print("Main: Rapid Ingress placement failed: %s" % str(errors))

	_rapid_ingress_unit_id = ""

	# Hide deep strike exclusion bubbles
	_hide_deep_strike_exclusion()

	# Reset reinforcement mode
	if deployment_controller:
		deployment_controller.is_reinforcement_mode = false
		deployment_controller.cross_turn_placement_player = 0
	_update_waiting_for_opponent_overlay()

	# Disconnect rapid ingress signal
	if deployment_controller.unit_confirmed.is_connected(_on_rapid_ingress_confirmed):
		deployment_controller.unit_confirmed.disconnect(_on_rapid_ingress_confirmed)

	refresh_unit_list()
	update_ui()

func _on_objective_removed(objective_id: String) -> void:
	var visual = MissionManager.objectives_visual_refs.get(objective_id)
	if visual:
		visual.set_removed()
		print("Main: Objective %s removed from board" % objective_id)

func _on_objective_burn_started(objective_id: String, _player: int) -> void:
	var visual = MissionManager.objectives_visual_refs.get(objective_id)
	if visual:
		visual.set_burning(true)
		print("Main: Objective %s is now burning" % objective_id)

func _restructure_ui_layout() -> void:
	# Move HUD_Bottom to top of screen
	var hud_bottom = get_node("HUD_Bottom")
	if hud_bottom:
		hud_bottom.anchor_top = 0.0
		hud_bottom.anchor_bottom = 0.0
		hud_bottom.offset_top = 0.0
		hud_bottom.offset_bottom = 100.0
		print("Moved HUD_Bottom to top of screen")

	# Reparent the phase action button out of the crowded HBoxContainer
	# and position it as a standalone element in the top-right corner
	if phase_action_button:
		var old_parent = phase_action_button.get_parent()
		if old_parent:
			old_parent.remove_child(phase_action_button)
		add_child(phase_action_button)
		phase_action_button.anchor_left = 1.0
		phase_action_button.anchor_right = 1.0
		phase_action_button.anchor_top = 0.0
		phase_action_button.anchor_bottom = 0.0
		phase_action_button.offset_left = -260
		phase_action_button.offset_right = -8
		phase_action_button.offset_top = 8
		phase_action_button.offset_bottom = 52
		phase_action_button.custom_minimum_size = Vector2(200, 40)
		phase_action_button.z_index = 200
		_WhiteDwarfTheme.apply_primary_button(phase_action_button)
		print("Reparented PhaseActionButton to top-right corner")

	# Create unit stats panel at bottom
	_setup_unit_stats_panel()

	# Grab reference to the secondary mission overlay panel (defined in Main.tscn)
	secondary_mission_panel = get_node_or_null("SecondaryMissionPanel")
	if secondary_mission_panel:
		print("Main: SecondaryMissionPanel found in scene")
		_setup_dashboard_toggle_buttons()
	else:
		print("Main: WARNING — SecondaryMissionPanel not found in scene")


func _setup_dashboard_toggle_buttons() -> void:
	# Adds two small toolbar buttons to HUD_Bottom that toggle the side
	# panels which used to sit on top of the dashboard:
	#   • Missions — opens / closes SecondaryMissionPanel (now hidden by
	#     default, anchored top-center under the HUD bar).
	#   • Roster — toggles the LeftRoster card strip (hidden by default,
	#     also bound to KEY_B by the panel itself; KEY_L belongs to the
	#     LoS overlay).
	var hud_container = get_node_or_null("HUD_Bottom/HBoxContainer")
	if hud_container == null:
		return

	if not hud_container.has_node("MissionsToggle"):
		var missions_btn := Button.new()
		missions_btn.name = "MissionsToggle"
		missions_btn.text = "Missions"
		missions_btn.tooltip_text = "Show / hide the Secondary Missions panel (M)"
		missions_btn.pressed.connect(_on_missions_toggle_pressed)
		hud_container.add_child(missions_btn)

	if not hud_container.has_node("RosterToggle"):
		var roster_btn := Button.new()
		roster_btn.name = "RosterToggle"
		roster_btn.text = "Roster"
		roster_btn.tooltip_text = "Show / hide the left-side unit roster strip (B)"
		roster_btn.pressed.connect(_on_roster_toggle_pressed)
		hud_container.add_child(roster_btn)

	# Saved Deployments: save the board you laid out / load one you saved.
	if not hud_container.has_node("DeploymentsToggle"):
		var dep_btn := Button.new()
		dep_btn.name = "DeploymentsToggle"
		dep_btn.text = "Deployments"
		dep_btn.tooltip_text = "Save your deployment, or load one you saved earlier (practice or a past game)"
		dep_btn.pressed.connect(_open_saved_deployments_dialog)
		hud_container.add_child(dep_btn)


func _on_missions_toggle_pressed() -> void:
	var p = get_node_or_null("SecondaryMissionPanel")
	if p != null and p.has_method("toggle_visible"):
		p.toggle_visible()


func _on_roster_toggle_pressed() -> void:
	var r = get_node_or_null("LeftRoster")
	if r != null and r.has_method("toggle_visible"):
		r.toggle_visible()

func _setup_score_display() -> void:
	var hud_container = get_node_or_null("HUD_Bottom/HBoxContainer")
	if not hud_container:
		print("Main: HUD_Bottom/HBoxContainer not found for score display")
		return

	_score_display_container = HBoxContainer.new()
	_score_display_container.name = "ScoreDisplay"
	_score_display_container.size_flags_horizontal = Control.SIZE_SHRINK_CENTER
	_score_display_container.add_theme_constant_override("separation", 4)

	var scoreboard_panel = PanelContainer.new()
	scoreboard_panel.name = "ScoreboardPanel"
	var sb_style = StyleBoxFlat.new()
	sb_style.bg_color = Color(0.06, 0.05, 0.04, 0.9)
	sb_style.border_color = Color(WhiteDwarfTheme.WH_GOLD, 0.4)
	sb_style.set_border_width_all(1)
	sb_style.set_corner_radius_all(3)
	sb_style.set_content_margin_all(4)
	sb_style.content_margin_left = 8
	sb_style.content_margin_right = 8
	scoreboard_panel.add_theme_stylebox_override("panel", sb_style)
	var sb_hbox = HBoxContainer.new()
	sb_hbox.add_theme_constant_override("separation", 6)
	scoreboard_panel.add_child(sb_hbox)

	_p1_cp_label = Label.new()
	_p1_cp_label.name = "P1CPLabel"
	_p1_cp_label.add_theme_font_size_override("font_size", 16)
	sb_hbox.add_child(_p1_cp_label)

	_p1_score_label = Label.new()
	_p1_score_label.name = "P1ScoreLabel"
	_p1_score_label.add_theme_font_size_override("font_size", 23)
	_p1_score_label.tooltip_text = "Victory Points (Primary + Secondary)"
	if FactionPalettes:
		_p1_score_label.add_theme_font_override("font", FactionPalettes.FONT_RAJDHANI_BOLD)
	sb_hbox.add_child(_p1_score_label)

	var vs_label = Label.new()
	vs_label.text = "vs"
	vs_label.add_theme_font_size_override("font_size", 16)
	vs_label.add_theme_color_override("font_color", Color(WhiteDwarfTheme.WH_PARCHMENT, 0.5))
	sb_hbox.add_child(vs_label)

	_p2_score_label = Label.new()
	_p2_score_label.name = "P2ScoreLabel"
	_p2_score_label.add_theme_font_size_override("font_size", 23)
	_p2_score_label.tooltip_text = "Victory Points (Primary + Secondary)"
	if FactionPalettes:
		_p2_score_label.add_theme_font_override("font", FactionPalettes.FONT_RAJDHANI_BOLD)
	sb_hbox.add_child(_p2_score_label)

	_p2_cp_label = Label.new()
	_p2_cp_label.name = "P2CPLabel"
	_p2_cp_label.add_theme_font_size_override("font_size", 16)
	sb_hbox.add_child(_p2_cp_label)

	_score_display_container.add_child(scoreboard_panel)

	var badge_idx = active_player_badge.get_index()
	hud_container.add_child(_score_display_container)
	hud_container.move_child(_score_display_container, badge_idx + 1)

	_update_score_display()
	print("Main: P3-120: Score display created in top bar (VP scoreboard style)")

var _last_p1_cp: int = -9999  # T-096: track previous CP for change-float
var _last_p2_cp: int = -9999

func _update_score_display() -> void:
	if not _p1_score_label or not _p2_score_label:
		return

	var p1_data = GameState.state.get("players", {}).get("1", {})
	var p2_data = GameState.state.get("players", {}).get("2", {})

	var p1_cp = p1_data.get("cp", 0)
	var p1_vp = p1_data.get("vp", 0)
	var p1_primary = p1_data.get("primary_vp", 0)
	var p1_secondary = p1_data.get("secondary_vp", 0)
	var p2_cp = p2_data.get("cp", 0)
	var p2_vp = p2_data.get("vp", 0)
	var p2_primary = p2_data.get("primary_vp", 0)
	var p2_secondary = p2_data.get("secondary_vp", 0)

	# T-096: detect CP delta and spawn float
	if _last_p1_cp != -9999 and p1_cp != _last_p1_cp and _p1_cp_label:
		_spawn_cp_float(_p1_cp_label, p1_cp - _last_p1_cp, FactionPalettes.get_player_border_color(1))
	if _last_p2_cp != -9999 and p2_cp != _last_p2_cp and _p2_cp_label:
		_spawn_cp_float(_p2_cp_label, p2_cp - _last_p2_cp, FactionPalettes.get_player_border_color(2))
	_last_p1_cp = p1_cp
	_last_p2_cp = p2_cp

	var p1_faction = GameState.get_faction_name(1)
	var p2_faction = GameState.get_faction_name(2)
	var p1_color = FactionPalettes.get_player_border_color(1)
	var p2_color = FactionPalettes.get_player_border_color(2)

	# Steam Deck legibility: faction names dropped from the CP chips — the
	# player colors already identify the sides and the tooltips carry the names.
	# Keeps the scoreboard narrow enough for the Deck's logical width.
	_p1_cp_label.text = "CP:%d" % p1_cp
	_p1_cp_label.tooltip_text = "%s Command Points" % p1_faction
	_p1_cp_label.mouse_filter = Control.MOUSE_FILTER_PASS
	_p1_cp_label.add_theme_color_override("font_color", Color(p1_color, 0.75))
	_p1_score_label.text = "%d" % p1_vp
	_p1_score_label.add_theme_color_override("font_color", p1_color)
	_p1_score_label.tooltip_text = "%s Victory Points: %d total\nPrimary: %d | Secondary: %d | CP: %d" % [p1_faction, p1_vp, p1_primary, p1_secondary, p1_cp]
	_p2_cp_label.text = "CP:%d" % p2_cp
	_p2_cp_label.tooltip_text = "%s Command Points" % p2_faction
	_p2_cp_label.mouse_filter = Control.MOUSE_FILTER_PASS
	_p2_cp_label.add_theme_color_override("font_color", Color(p2_color, 0.75))
	_p2_score_label.text = "%d" % p2_vp
	_p2_score_label.add_theme_color_override("font_color", p2_color)
	_p2_score_label.tooltip_text = "%s Victory Points: %d total\nPrimary: %d | Secondary: %d | CP: %d" % [p2_faction, p2_vp, p2_primary, p2_secondary, p2_cp]


# T-096: spawn a transient floating "+N CP" label above the given anchor.
func _spawn_cp_float(anchor: Label, delta: int, color: Color) -> void:
	if anchor == null or not is_instance_valid(anchor):
		return
	var float_label = Label.new()
	var sign_str = "+" if delta > 0 else ""
	float_label.text = "%s%d CP" % [sign_str, delta]
	float_label.add_theme_color_override("font_color", color)
	float_label.add_theme_font_size_override("font_size", 20)
	float_label.z_index = UI_OVERLAY_Z
	float_label.position = anchor.global_position + Vector2(0, -22)
	add_child(float_label)
	var tw = float_label.create_tween()
	tw.set_parallel(true)
	tw.tween_property(float_label, "position:y", float_label.position.y - 36.0, 1.0).set_ease(Tween.EASE_OUT)
	tw.tween_property(float_label, "modulate:a", 0.0, 1.0).set_ease(Tween.EASE_IN)
	tw.chain().tween_callback(float_label.queue_free)

# P3-109: Setup turn/round progress indicator in top bar
func _setup_round_indicator() -> void:
	var hud_container = get_node_or_null("HUD_Bottom/HBoxContainer")
	if not hud_container:
		print("Main: HUD_Bottom/HBoxContainer not found for round indicator")
		return

	# Styled panel container for round indicator
	_round_indicator_panel = PanelContainer.new()
	_round_indicator_panel.name = "RoundIndicatorPanel"
	var ri_style = StyleBoxFlat.new()
	ri_style.bg_color = Color(0.06, 0.05, 0.04, 0.95)
	ri_style.border_color = Color(_WhiteDwarfTheme.WH_GOLD, 0.5)
	ri_style.set_border_width_all(1)
	ri_style.set_corner_radius_all(3)
	ri_style.set_content_margin_all(2)
	ri_style.content_margin_left = 8
	ri_style.content_margin_right = 8
	_round_indicator_panel.add_theme_stylebox_override("panel", ri_style)

	var ri_hbox = HBoxContainer.new()
	ri_hbox.add_theme_constant_override("separation", 6)
	_round_indicator_panel.add_child(ri_hbox)

	# Round number label
	_round_indicator_label = Label.new()
	_round_indicator_label.name = "RoundIndicator"
	_round_indicator_label.add_theme_font_size_override("font_size", 18)
	_round_indicator_label.add_theme_color_override("font_color", _WhiteDwarfTheme.WH_GOLD)
	_round_indicator_label.size_flags_horizontal = Control.SIZE_SHRINK_CENTER
	if FactionPalettes:
		_round_indicator_label.add_theme_font_override("font", FactionPalettes.FONT_RAJDHANI_BOLD)
	ri_hbox.add_child(_round_indicator_label)

	# Active player/faction label
	_round_player_label = Label.new()
	_round_player_label.name = "RoundPlayerLabel"
	_round_player_label.add_theme_font_size_override("font_size", 17)
	if FactionPalettes:
		_round_player_label.add_theme_font_override("font", FactionPalettes.FONT_RAJDHANI_SEMIBOLD)
	ri_hbox.add_child(_round_player_label)

	# Add separator before round indicator
	var sep = VSeparator.new()
	sep.name = "RoundIndicatorSep"
	sep.custom_minimum_size = Vector2(2, 0)

	# Insert at the beginning of the HBox (before PhaseLabel) so it's always visible
	hud_container.add_child(sep)
	hud_container.move_child(sep, 0)
	hud_container.add_child(_round_indicator_panel)
	hud_container.move_child(_round_indicator_panel, 0)

	_update_round_indicator()
	print("Main: P3-109: Round indicator created in top bar (enhanced)")

func _setup_phase_strip() -> void:
	# Place the phase progress strip flush with the bottom of the screen,
	# sandwiched horizontally between the GameLogPanel (340 px on the left)
	# and the HUD_Right phase-actions panel (400 px on the right).
	_phase_strip_panel = PanelContainer.new()
	_phase_strip_panel.name = "PhaseStrip"
	_phase_strip_panel.anchor_left = 0.0
	_phase_strip_panel.anchor_right = 1.0
	_phase_strip_panel.anchor_top = 1.0
	_phase_strip_panel.anchor_bottom = 1.0
	_phase_strip_panel.offset_left = GameLogPanelScript.PANEL_WIDTH
	_phase_strip_panel.offset_right = -400.0
	_phase_strip_panel.offset_top = -30.0
	_phase_strip_panel.offset_bottom = 0.0
	_phase_strip_panel.mouse_filter = Control.MOUSE_FILTER_IGNORE
	var strip_style = StyleBoxFlat.new()
	strip_style.bg_color = Color(0.06, 0.05, 0.04, 0.92)
	strip_style.border_color = Color(WhiteDwarfTheme.WH_GOLD, 0.3)
	strip_style.border_width_top = 1
	strip_style.set_content_margin_all(0)
	strip_style.content_margin_left = 4
	strip_style.content_margin_right = 4
	# T04: keep the pill row inside the band a player can actually see. The
	# steady PlayerTurnBorder paints over the strip's bottom 6 px, so the row
	# sits 1 px above it and 2 px under the gold top rule:
	# 30 px strip = 2 + 21 px pill row + 7.
	strip_style.content_margin_top = 2
	strip_style.content_margin_bottom = PlayerTurnBorder.BORDER_THICKNESS + 1
	_phase_strip_panel.add_theme_stylebox_override("panel", strip_style)
	add_child(_phase_strip_panel)

	# T04: six named pills (PhasePill_COMMAND ... PhasePill_SCORING) showing the
	# active phase in the active player's slot colour, completed phases grey and
	# future phases faded. The bar listens on PhaseManager.phase_changed itself.
	_phase_bar = PhaseBarScript.new()
	_phase_strip_panel.add_child(_phase_bar)

	# Show the strip for the phase the game is ALREADY in. Loading a save
	# restores its phase before this runs (Main._ready), so leaving the strip
	# hidden until the next phase_changed hid it for a whole phase after a load.
	_update_phase_strip()
	print("Main: Phase progress strip created (T04 PhaseBar, visible=%s)" % str(_phase_strip_panel.visible))

func _update_phase_strip() -> void:
	if not _phase_strip_panel:
		return

	# Main only decides whether the strip shows. The PhaseBar inside it lights
	# its own pills from PhaseManager.phase_changed (T04).
	var current_game_phase = GameState.get_current_phase()
	var is_battle_phase = current_game_phase in [
		GameStateData.Phase.COMMAND, GameStateData.Phase.MOVEMENT,
		GameStateData.Phase.SHOOTING, GameStateData.Phase.CHARGE,
		GameStateData.Phase.FIGHT, GameStateData.Phase.SCORING,
	]
	_phase_strip_panel.visible = is_battle_phase

# P3-109: Update the round indicator text and player faction display
func _update_round_indicator() -> void:
	if not _round_indicator_label:
		return

	var battle_round = GameState.get_battle_round()
	var active_player = GameState.get_active_player()
	var current_game_phase = GameState.get_current_phase()

	# During pre-game phases (before actual battle rounds), show setup indicator
	if current_game_phase in [GameStateData.Phase.FORMATIONS, GameStateData.Phase.DEPLOYMENT,
							  GameStateData.Phase.REDEPLOYMENT, GameStateData.Phase.SCOUT,
							  GameStateData.Phase.ROLL_OFF, GameStateData.Phase.FIRST_TURN_ROLLOFF]:
		_round_indicator_label.text = "SETUP"
		if _round_player_label:
			_round_player_label.text = ""
			_round_player_label.visible = false
		if _round_indicator_panel:
			var style = _round_indicator_panel.get_theme_stylebox("panel") as StyleBoxFlat
			if style:
				style.border_color = Color(_WhiteDwarfTheme.WH_GOLD, 0.5)
	else:
		_round_indicator_label.text = "ROUND %d/5" % battle_round
		if _round_player_label:
			# Steam Deck legibility: the faction name is redundant here — the
			# ActivePlayerBadge right next to it already carries it, and the
			# width-starved top bar needs the room. Keep the colored "P1"/"P2"
			# chip as the at-a-glance active-player cue.
			_round_player_label.text = "P%d" % active_player
			_round_player_label.tooltip_text = GameState.get_faction_name(active_player)
			_round_player_label.visible = true
			var player_color = FactionPalettes.get_player_border_color(active_player) if FactionPalettes else _WhiteDwarfTheme.WH_PARCHMENT
			_round_player_label.add_theme_color_override("font_color", player_color)
		if _round_indicator_panel:
			var player_color = FactionPalettes.get_player_border_color(active_player) if FactionPalettes else _WhiteDwarfTheme.WH_GOLD
			var style = _round_indicator_panel.get_theme_stylebox("panel") as StyleBoxFlat
			if style:
				style.border_color = Color(player_color.r, player_color.g, player_color.b, 0.5)

func _fix_hud_layout() -> void:
	# Fix z-ordering: BoardRoot children (tokens z=10, effects up to z=102) would render
	# above HUD panels (default z=0) within the same CanvasLayer. Push BoardRoot to a
	# negative z_index so all board elements render below the HUD panels.
	var board_root = get_node_or_null("BoardRoot")
	if board_root:
		board_root.z_index = -200
		print("Fixed HUD layout: BoardRoot z_index set to -200 (board elements render below HUD)")

	# Adjust both left and right HUD panels for proper layout
	var hud_left = get_node("HUD_Left")
	var hud_right = get_node("HUD_Right")

	# Unit stats panel starts hidden, so no bottom reservation needed initially
	var bottom_height = 0.0  # Panel is hidden by default
	var top_height = 100.0    # Space for top panel

	if hud_left:
		# Adjust HUD_Left to not overlap with panels
		hud_left.anchor_bottom = 1.0
		hud_left.offset_bottom = -bottom_height
		hud_left.anchor_top = 0.0
		hud_left.offset_top = top_height  # Leave space for top panel
		hud_left.z_index = UI_PANEL_Z
		print("Fixed HUD layout: HUD_Left adjusted for new layout")

	if hud_right:
		# HUD_Right extends full height when unit stats panel is hidden
		hud_right.anchor_bottom = 1.0
		hud_right.offset_bottom = -bottom_height
		hud_right.anchor_top = 0.0
		hud_right.offset_top = top_height  # Leave space for top panel
		hud_right.z_index = UI_PANEL_Z
		var right_style = StyleBoxFlat.new()
		# Fully opaque: any translucency here lets bright board content (tokens,
		# zone fills) ghost through the panel and fight the unit list for legibility.
		right_style.bg_color = Color(0.06, 0.05, 0.04, 1.0)
		right_style.border_color = Color(_WhiteDwarfTheme.WH_GOLD.r, _WhiteDwarfTheme.WH_GOLD.g, _WhiteDwarfTheme.WH_GOLD.b, 0.5)
		right_style.border_width_left = 2
		right_style.set_content_margin_all(4)
		hud_right.add_theme_stylebox_override("panel", right_style)
		print("Fixed HUD layout: HUD_Right adjusted for new layout (full height, panel hidden)")

	# Set z_index on HUD_Bottom
	var hud_bottom = get_node_or_null("HUD_Bottom")
	if hud_bottom:
		hud_bottom.z_index = UI_PANEL_Z
		var bottom_style = StyleBoxFlat.new()
		bottom_style.bg_color = Color(0.06, 0.05, 0.04, 1.0)
		bottom_style.border_color = Color(_WhiteDwarfTheme.WH_GOLD.r, _WhiteDwarfTheme.WH_GOLD.g, _WhiteDwarfTheme.WH_GOLD.b, 0.5)
		bottom_style.border_width_top = 2
		bottom_style.set_content_margin_all(4)
		hud_bottom.add_theme_stylebox_override("panel", bottom_style)

	# Set z_index on unit stats and secondary mission panels
	if unit_stats_panel:
		unit_stats_panel.z_index = UI_PANEL_Z
	if secondary_mission_panel:
		secondary_mission_panel.z_index = UI_PANEL_Z

	# Ensure unit list expands to fill available space so all units are visible and scrollable
	var unit_list_panel = get_node_or_null("HUD_Right/VBoxContainer/UnitListPanel")
	if unit_list_panel:
		unit_list_panel.size_flags_vertical = Control.SIZE_EXPAND_FILL
		unit_list_panel.custom_minimum_size = Vector2(0, 120)
		print("Adjusted unit list: expand/fill with 120px minimum")

	# T-104: install a filter LineEdit just above the unit list so players can
	# narrow down by name / keyword / model count.
	_install_unit_list_filter()

	# Steam Deck legibility: at the Deck's logical width (~1600px with the pad
	# text boost) the top bar's fixed-width children used to flow underneath the
	# floating PhaseActionButton in the top-right corner. Two-part fix:
	#   1. StatusLabel becomes the bar's single elastic member — it expands to
	#      absorb spare width and trims with an ellipsis when the bar is tight,
	#      so fixed controls (toggles, scoreboard, AI controls) never overflow.
	#   2. A trailing spacer reserves the floating button's footprint so no
	#      control can slide underneath it. _keep_phase_action_reserve_last()
	#      re-pins the spacer after late additions (AI buttons, phase timer).
	if status_label:
		status_label.size_flags_horizontal = Control.SIZE_EXPAND_FILL
		status_label.text_overrun_behavior = TextServer.OVERRUN_TRIM_ELLIPSIS
		status_label.custom_minimum_size = Vector2(90, 0)
	var hud_container_for_reserve = get_node_or_null("HUD_Bottom/HBoxContainer")
	if hud_container_for_reserve and not hud_container_for_reserve.has_node("PhaseActionReserve"):
		var reserve := Control.new()
		reserve.name = "PhaseActionReserve"
		reserve.custom_minimum_size = Vector2(265, 0)
		reserve.mouse_filter = Control.MOUSE_FILTER_IGNORE
		hud_container_for_reserve.add_child(reserve)

	# Reserve the pad hint strip at the bottom of the side panels (pad mode only).
	_connect_pad_bottom_inset()

func _keep_phase_action_reserve_last() -> void:
	# The PhaseActionReserve spacer must stay the top bar's LAST child so the
	# reserved gap sits under the floating PhaseActionButton (top-right corner).
	var hud_container = get_node_or_null("HUD_Bottom/HBoxContainer")
	if hud_container == null:
		return
	var reserve = hud_container.get_node_or_null("PhaseActionReserve")
	if reserve != null:
		hud_container.move_child(reserve, hud_container.get_child_count() - 1)

# Steam Deck legibility: while the pad is the active device, PadHintBar draws a
# ~33px-tall glyph strip across the bottom of the screen. Reserve that strip so
# the side panels' bottom rows (unit-card buttons, the newest game-log entry)
# are never hidden underneath it. KBM mode reclaims the space.
const PAD_BOTTOM_INSET := 48.0

# True while the expanded UnitStatsPanel reserves 300px at the bottom — the
# hint-strip inset must stack on that, not replace it (see
# _on_unit_stats_panel_visibility_changed).
var _stats_panel_reserving_bottom: bool = false

func _apply_pad_bottom_inset(_mode: int = -1) -> void:
	var inset := 0.0
	var idm = get_node_or_null("/root/InputDeviceManager")
	if idm != null and idm.is_pad_active():
		inset = PAD_BOTTOM_INSET
	var stats_reserve := 300.0 if _stats_panel_reserving_bottom else 0.0
	for panel_name in ["HUD_Left", "HUD_Right"]:
		var p = get_node_or_null(panel_name)
		if p != null and p is Control:
			p.offset_bottom = -(inset + stats_reserve)
	var log_panel = get_node_or_null("GameLogPanel")
	if log_panel != null and log_panel is Control:
		log_panel.offset_bottom = -inset
	# The phase-progress strip hugs the bottom edge between the side panels —
	# lift it above the pad hint strip too.
	if _phase_strip_panel != null and is_instance_valid(_phase_strip_panel):
		_phase_strip_panel.offset_bottom = -inset
		_phase_strip_panel.offset_top = -30.0 - inset
	# The unit-stats bottom sheet derives its own offset_top from the pad state
	# (see UnitStatsPanel._pad_bottom_inset) — nudge it to re-derive on flips.
	var stats_sheet = get_node_or_null("UnitStatsPanel")
	if stats_sheet != null and stats_sheet is Control:
		stats_sheet.offset_bottom = -inset
		if stats_sheet.visible and stats_sheet.has_method("set_collapsed"):
			stats_sheet.set_collapsed(stats_sheet.is_collapsed)

func _connect_pad_bottom_inset() -> void:
	var idm = get_node_or_null("/root/InputDeviceManager")
	if idm != null and not idm.device_changed.is_connected(_apply_pad_bottom_inset):
		idm.device_changed.connect(_apply_pad_bottom_inset)
	_apply_pad_bottom_inset()

func _ensure_ui_panels_on_top() -> void:
	# Ensure all UI Control nodes that are direct children of Main render above board
	# elements. Board visuals are under BoardRoot (z_index = -200). As a robust safety
	# measure, we also set high z_index on all UI panels so they always appear on top.
	for child in get_children():
		if child is Control and child.z_index < UI_PANEL_Z:
			child.z_index = UI_PANEL_Z
	print("UI layering: All Control children set to z_index >= %d" % UI_PANEL_Z)

func _apply_white_dwarf_theme() -> void:
	# Apply gothic red/black/gold UI chrome to HUD panels
	print("Main: Applying White Dwarf gothic theme")

	# Theme the HUD panels
	var hud_bottom = get_node_or_null("HUD_Bottom")
	if hud_bottom and hud_bottom is PanelContainer:
		_WhiteDwarfTheme.apply_to_panel(hud_bottom)

	var hud_left = get_node_or_null("HUD_Left")
	if hud_left and hud_left is PanelContainer:
		_WhiteDwarfTheme.apply_to_panel(hud_left)

	var hud_right = get_node_or_null("HUD_Right")
	if hud_right and hud_right is PanelContainer:
		_WhiteDwarfTheme.apply_to_panel(hud_right)

	# Theme labels in HUD_Bottom — phase label is the most prominent element
	if phase_label:
		_WhiteDwarfTheme.apply_to_label(phase_label, true)
		phase_label.add_theme_font_size_override("font_size", 21)
		phase_label.tooltip_text = "Current phase. Press ? for keyboard shortcuts."
		phase_label.mouse_filter = Control.MOUSE_FILTER_PASS
	if active_player_badge:
		_WhiteDwarfTheme.apply_to_label(active_player_badge)
		# T-110: tooltip for active player
		active_player_badge.tooltip_text = "Active player taking actions this turn."
		active_player_badge.mouse_filter = Control.MOUSE_FILTER_PASS
	if status_label:
		_WhiteDwarfTheme.apply_to_label(status_label)

	# Theme score/CP display labels with faction colors
	if _p1_score_label:
		_WhiteDwarfTheme.apply_to_label(_p1_score_label)
		_p1_score_label.add_theme_color_override("font_color", FactionPalettes.get_player_color(1))
	if _p1_cp_label:
		_WhiteDwarfTheme.apply_to_label(_p1_cp_label)
		_p1_cp_label.add_theme_color_override("font_color", FactionPalettes.get_player_color(1))
	if _p2_score_label:
		_WhiteDwarfTheme.apply_to_label(_p2_score_label)
		_p2_score_label.add_theme_color_override("font_color", FactionPalettes.get_player_color(2))
	if _p2_cp_label:
		_WhiteDwarfTheme.apply_to_label(_p2_cp_label)
		_p2_cp_label.add_theme_color_override("font_color", FactionPalettes.get_player_color(2))

	# Phase action button is a primary action — use prominent styling
	if phase_action_button:
		_WhiteDwarfTheme.apply_primary_button(phase_action_button)

	# Theme unit list and card labels
	if unit_list:
		_WhiteDwarfTheme.apply_to_item_list(unit_list)
	if unit_name_label:
		_WhiteDwarfTheme.apply_to_label(unit_name_label, true)
	if keywords_label:
		_WhiteDwarfTheme.apply_to_label(keywords_label)
	if models_label:
		_WhiteDwarfTheme.apply_to_label(models_label)
	if transport_contents_label:
		_WhiteDwarfTheme.apply_to_label(transport_contents_label)

	# Theme buttons in unit card — confirm is primary, others secondary
	if undo_button:
		_WhiteDwarfTheme.apply_secondary_button(undo_button)
	if reset_button:
		_WhiteDwarfTheme.apply_secondary_button(reset_button)
	if confirm_button:
		_WhiteDwarfTheme.apply_primary_button(confirm_button)

	# Theme the UnitStatsPanel if it exists
	if unit_stats_panel and unit_stats_panel is PanelContainer:
		_WhiteDwarfTheme.apply_to_panel(unit_stats_panel)

	# Theme the deployment progress indicator
	if deployment_progress_container:
		_WhiteDwarfTheme.apply_to_panel(deployment_progress_container)
	if p1_progress_label:
		_WhiteDwarfTheme.apply_to_label(p1_progress_label)
	if p2_progress_label:
		_WhiteDwarfTheme.apply_to_label(p2_progress_label)

	# Theme top bar toggle buttons as tabs
	if game_log_toggle_button:
		_WhiteDwarfTheme.apply_tab_button(game_log_toggle_button, game_log_panel != null and game_log_panel.visible)
	if stratagem_panel_button:
		_WhiteDwarfTheme.apply_tab_button(stratagem_panel_button, false)
	if auto_decline_overwatch:
		auto_decline_overwatch.add_theme_font_size_override("font_size", 16)
		auto_decline_overwatch.add_theme_color_override("font_color", Color(_WhiteDwarfTheme.WH_PARCHMENT, 0.7))
	if status_label:
		status_label.add_theme_font_size_override("font_size", 17)
		status_label.add_theme_color_override("font_color", _WhiteDwarfTheme.WH_PARCHMENT)
		if FactionPalettes.FONT_RAJDHANI_SEMIBOLD:
			status_label.add_theme_font_override("font", FactionPalettes.FONT_RAJDHANI_SEMIBOLD)
	if active_player_badge:
		active_player_badge.add_theme_font_size_override("font_size", 18)
		if FactionPalettes.FONT_RAJDHANI_BOLD:
			active_player_badge.add_theme_font_override("font", FactionPalettes.FONT_RAJDHANI_BOLD)
	if phase_label:
		phase_label.add_theme_font_size_override("font_size", 17)
		phase_label.add_theme_color_override("font_color", _WhiteDwarfTheme.WH_PARCHMENT)
		if FactionPalettes.FONT_RAJDHANI_SEMIBOLD:
			phase_label.add_theme_font_override("font", FactionPalettes.FONT_RAJDHANI_SEMIBOLD)
	var _terrain_lbl = get_node_or_null("HUD_Bottom/HBoxContainer/TerrainInfoLabel")
	if _terrain_lbl:
		_terrain_lbl.add_theme_font_size_override("font_size", 16)
		_terrain_lbl.add_theme_color_override("font_color", Color(0.55, 0.52, 0.45))
		if FactionPalettes.FONT_RAJDHANI_SEMIBOLD:
			_terrain_lbl.add_theme_font_override("font", FactionPalettes.FONT_RAJDHANI_SEMIBOLD)

	print("Main: White Dwarf theme applied")

func _setup_unit_stats_panel() -> void:
	# UnitStatsPanel is now directly in the Main.tscn scene file
	print("Looking for UnitStatsPanel in scene...")
	unit_stats_panel = get_node_or_null("UnitStatsPanel")

	if unit_stats_panel:
		print("Found UnitStatsPanel in scene structure")

		# Connect to the unit_selected signal from the panel
		if unit_stats_panel.has_signal("unit_selected"):
			unit_stats_panel.unit_selected.connect(_on_unit_stats_panel_unit_selected)
			print("Connected to unit_selected signal from UnitStatsPanel")
		else:
			print("Warning: UnitStatsPanel does not have unit_selected signal")

		# Connect to panel_visibility_changed to adjust HUD_Right layout
		if unit_stats_panel.has_signal("panel_visibility_changed"):
			unit_stats_panel.panel_visibility_changed.connect(_on_unit_stats_panel_visibility_changed)
			print("Connected to panel_visibility_changed signal from UnitStatsPanel")

		# Initialize the panel with current phase
		if unit_stats_panel.has_method("populate_unit_lists"):
			var phase_name = GameStateData.Phase.keys()[current_phase]
			unit_stats_panel.populate_unit_lists(phase_name)
			print("Initialized UnitStatsPanel unit lists for phase: ", phase_name)
	else:
		print("ERROR: UnitStatsPanel not found in scene! Check Main.tscn")

func _create_stats_panel_programmatically() -> PanelContainer:
	print("Creating unit stats panel with full UI structure...")
	
	var panel = PanelContainer.new()
	panel.name = "UnitStatsPanel"
	
	# Main VBox container
	var vbox = VBoxContainer.new()
	vbox.name = "VBox"
	panel.add_child(vbox)
	
	# Header with toggle button
	var header = HBoxContainer.new()
	header.name = "Header"
	header.custom_minimum_size = Vector2(0, 40)
	vbox.add_child(header)
	
	var toggle_button = Button.new()
	toggle_button.name = "ToggleButton"
	toggle_button.text = "▲ Unit Stats"
	toggle_button.custom_minimum_size = Vector2(120, 30)
	toggle_button.add_theme_font_size_override("font_size", 18)
	_WhiteDwarfTheme.apply_secondary_button(toggle_button)
	header.add_child(toggle_button)
	
	# Spacer
	var spacer = Control.new()
	spacer.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	header.add_child(spacer)
	
	# Scroll container for content
	var scroll = ScrollContainer.new()
	scroll.name = "ScrollContainer"
	scroll.custom_minimum_size = Vector2(0, 200)
	scroll.size_flags_vertical = Control.SIZE_EXPAND_FILL
	vbox.add_child(scroll)
	
	# Content VBox
	var content = VBoxContainer.new()
	content.name = "Content"
	content.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	scroll.add_child(content)
	
	# Keywords section
	var keywords_container = VBoxContainer.new()
	content.add_child(keywords_container)

	var keywords_title = Label.new()
	keywords_title.text = "Keywords: "
	keywords_title.add_theme_font_size_override("font_size", 16)
	keywords_title.add_theme_color_override("font_color", _WhiteDwarfTheme.WH_GOLD)
	if FactionPalettes.FONT_RAJDHANI_BOLD:
		keywords_title.add_theme_font_override("font", FactionPalettes.FONT_RAJDHANI_BOLD)
	keywords_container.add_child(keywords_title)

	var keywords_label = Label.new()
	keywords_label.name = "KeywordsLabel"
	keywords_label.text = "TEST KEYWORDS - Panel Working!"
	keywords_label.add_theme_font_size_override("font_size", 16)
	keywords_label.add_theme_color_override("font_color", _WhiteDwarfTheme.WH_PARCHMENT)
	if FactionPalettes.FONT_RAJDHANI_SEMIBOLD:
		keywords_label.add_theme_font_override("font", FactionPalettes.FONT_RAJDHANI_SEMIBOLD)
	keywords_label.autowrap_mode = TextServer.AUTOWRAP_WORD_SMART
	keywords_container.add_child(keywords_label)
	
	# Separator
	var _gsep1 = ColorRect.new()
	_gsep1.custom_minimum_size = Vector2(0, 2)
	_gsep1.color = Color(WhiteDwarfTheme.WH_GOLD.r, WhiteDwarfTheme.WH_GOLD.g, WhiteDwarfTheme.WH_GOLD.b, 0.4)
	_gsep1.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	content.add_child(_gsep1)
	
	# Stats section
	var stats_container = VBoxContainer.new()
	content.add_child(stats_container)
	
	var stats_title = Label.new()
	stats_title.text = "UNIT STATS"
	WhiteDwarfTheme.apply_section_header(stats_title)
	stats_container.add_child(stats_title)
	
	var stats_label = Label.new()
	stats_label.name = "StatsLabel"
	stats_label.text = "M6\" | T4 | Sv3+ | W2 | Ld6+ | OC2 (PROGRAMMATIC TEST)"
	stats_label.add_theme_font_size_override("font_size", 20)
	stats_label.add_theme_color_override("font_color", _WhiteDwarfTheme.WH_PARCHMENT)
	if FactionPalettes.FONT_RAJDHANI_SEMIBOLD:
		stats_label.add_theme_font_override("font", FactionPalettes.FONT_RAJDHANI_SEMIBOLD)
	stats_container.add_child(stats_label)
	
	# Separator
	var _gsep2 = ColorRect.new()
	_gsep2.custom_minimum_size = Vector2(0, 2)
	_gsep2.color = Color(WhiteDwarfTheme.WH_GOLD.r, WhiteDwarfTheme.WH_GOLD.g, WhiteDwarfTheme.WH_GOLD.b, 0.4)
	_gsep2.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	content.add_child(_gsep2)
	
	# Weapons section
	var weapons_container = VBoxContainer.new()
	weapons_container.name = "WeaponsContainer"
	content.add_child(weapons_container)
	
	var weapons_title = Label.new()
	weapons_title.text = "WEAPONS"
	WhiteDwarfTheme.apply_section_header(weapons_title)
	weapons_container.add_child(weapons_title)
	
	var weapons_test = Label.new()
	weapons_test.text = "✓ Toggle button should be visible above\n✓ This content should be visible\n✓ Panel should be at screen bottom"
	weapons_test.add_theme_font_size_override("font_size", 16)
	weapons_test.add_theme_color_override("font_color", _WhiteDwarfTheme.WH_PARCHMENT)
	if FactionPalettes.FONT_RAJDHANI_SEMIBOLD:
		weapons_test.add_theme_font_override("font", FactionPalettes.FONT_RAJDHANI_SEMIBOLD)
	weapons_container.add_child(weapons_test)
	
	# Store collapsed state as a property of the panel
	panel.set_meta("is_collapsed", false)
	
	# Connect toggle button with proper state tracking
	toggle_button.pressed.connect(func():
		var is_collapsed = panel.get_meta("is_collapsed", false)
		is_collapsed = !is_collapsed
		panel.set_meta("is_collapsed", is_collapsed)
		print("Toggle clicked - collapsed: ", is_collapsed)
		
		# Update button text
		toggle_button.text = "▼ Unit Stats" if is_collapsed else "▲ Unit Stats"
		
		# Update content visibility
		scroll.visible = !is_collapsed
		print("Setting scroll visible to: ", !is_collapsed)
		
		# Set panel size immediately
		if is_collapsed:
			panel.custom_minimum_size.y = 40
			panel.offset_top = -40
			panel.size.y = 40
		else:
			panel.custom_minimum_size.y = 300
			panel.offset_top = -300
			panel.size.y = 300
		
		print("Set panel height to: ", panel.custom_minimum_size.y)
		print("Set panel offset to: ", panel.offset_top)
		print("Set panel size to: ", panel.size.y)
		
		# Force the panel to update its layout
		panel.set_deferred("size:y", panel.custom_minimum_size.y)
		
		# Debug output after a frame
		panel.get_tree().create_timer(0.1).timeout.connect(func():
			print("After update - Panel size: ", panel.size)
			print("After update - Panel offset_top: ", panel.offset_top)
			print("After update - Scroll visible: ", scroll.visible)
		)
	)

	# Store references to UI elements for the display_unit callback
	panel.set_meta("_keywords_label", keywords_label)
	panel.set_meta("_stats_label", stats_label)
	panel.set_meta("_weapons_container", weapons_container)
	panel.set_meta("_weapons_title", weapons_title)

	# Add display_unit method to the panel for showing unit data
	panel.set_meta("display_unit", _create_display_unit_callback(panel))
	
	print("Programmatic panel created with toggle functionality and display_unit method")
	return panel

func _create_display_unit_callback(panel: PanelContainer) -> Callable:
	"""Create a callable for displaying unit data in the transport panel"""
	return func(unit_data: Dictionary):
		print("Displaying unit data for: ", unit_data.get("id", "unknown"))

		var keywords_label = panel.get_meta("_keywords_label")
		var stats_label = panel.get_meta("_stats_label")
		var weapons_container = panel.get_meta("_weapons_container")
		var weapons_title = panel.get_meta("_weapons_title")

		# Update keywords
		if keywords_label and unit_data.has("meta"):
			var meta = unit_data["meta"]
			if meta.has("keywords"):
				keywords_label.text = ", ".join(meta["keywords"])

		# Update stats
		if stats_label and unit_data.has("meta"):
			var meta = unit_data["meta"]
			if meta.has("stats"):
				var stats = meta["stats"]
				stats_label.text = "M%d\" | T%d | Sv%d+ | W%d | Ld%d+ | OC%d" % [
					stats.get("move", 0),
					stats.get("toughness", 0),
					stats.get("save", 0),
					stats.get("wounds", 0),
					stats.get("leadership", 0),
					stats.get("objective_control", 0)
				]

		# Clear and update weapons
		if weapons_container:
			for child in weapons_container.get_children():
				if child != weapons_title:
					child.queue_free()

			if unit_data.has("meta") and unit_data["meta"].has("weapons"):
				var weapons = unit_data["meta"]["weapons"]
				# Group weapons by type
				var ranged_weapons = []
				var melee_weapons = []
				for weapon in weapons:
					if weapon.get("type", "Unknown") == "Ranged":
						ranged_weapons.append(weapon)
					else:
						melee_weapons.append(weapon)

				# Ranged weapons section
				if not ranged_weapons.is_empty():
					var ranged_header = Label.new()
					ranged_header.text = "RANGED WEAPONS"
					ranged_header.add_theme_font_size_override("font_size", 16)
					ranged_header.add_theme_color_override("font_color", Color(0.6, 0.75, 1.0))
					if FactionPalettes.FONT_RAJDHANI_BOLD:
						ranged_header.add_theme_font_override("font", FactionPalettes.FONT_RAJDHANI_BOLD)
					weapons_container.add_child(ranged_header)
					# Column header row
					var col_header = Label.new()
					col_header.text = "  %-20s %5s %3s %4s %3s %3s %3s" % ["Name", "Range", "A", "BS", "S", "AP", "D"]
					col_header.add_theme_font_size_override("font_size", 16)
					col_header.add_theme_color_override("font_color", Color(0.55, 0.52, 0.45))
					if FactionPalettes.FONT_RAJDHANI_SEMIBOLD:
						col_header.add_theme_font_override("font", FactionPalettes.FONT_RAJDHANI_SEMIBOLD)
					weapons_container.add_child(col_header)
					for weapon in ranged_weapons:
						var wl = Label.new()
						var wname = weapon.get("name", "?")
						if wname.length() > 20:
							wname = wname.left(18) + ".."
						wl.text = "  %-20s %4s\" %3s %3s+ %3s %3s %3s" % [
							wname,
							weapon.get("range", "-"),
							weapon.get("attacks", "-"),
							weapon.get("ballistic_skill", "-"),
							weapon.get("strength", "-"),
							weapon.get("ap", "-"),
							weapon.get("damage", "-")
						]
						wl.add_theme_font_size_override("font_size", 16)
						wl.add_theme_color_override("font_color", _WhiteDwarfTheme.WH_PARCHMENT)
						if FactionPalettes.FONT_RAJDHANI_SEMIBOLD:
							wl.add_theme_font_override("font", FactionPalettes.FONT_RAJDHANI_SEMIBOLD)
						var keywords = weapon.get("keywords", [])
						if not keywords.is_empty():
							wl.tooltip_text = ", ".join(keywords)
						weapons_container.add_child(wl)

				# Melee weapons section
				if not melee_weapons.is_empty():
					var melee_header = Label.new()
					melee_header.text = "MELEE WEAPONS"
					melee_header.add_theme_font_size_override("font_size", 16)
					melee_header.add_theme_color_override("font_color", Color(1.0, 0.6, 0.5))
					if FactionPalettes.FONT_RAJDHANI_BOLD:
						melee_header.add_theme_font_override("font", FactionPalettes.FONT_RAJDHANI_BOLD)
					weapons_container.add_child(melee_header)
					var col_header_m = Label.new()
					col_header_m.text = "  %-20s %5s %3s %4s %3s %3s %3s" % ["Name", "Range", "A", "WS", "S", "AP", "D"]
					col_header_m.add_theme_font_size_override("font_size", 16)
					col_header_m.add_theme_color_override("font_color", Color(0.55, 0.52, 0.45))
					if FactionPalettes.FONT_RAJDHANI_SEMIBOLD:
						col_header_m.add_theme_font_override("font", FactionPalettes.FONT_RAJDHANI_SEMIBOLD)
					weapons_container.add_child(col_header_m)
					for weapon in melee_weapons:
						var wl = Label.new()
						var wname = weapon.get("name", "?")
						if wname.length() > 20:
							wname = wname.left(18) + ".."
						wl.text = "  %-20s %5s %3s %3s+ %3s %3s %3s" % [
							wname,
							"Melee",
							weapon.get("attacks", "-"),
							weapon.get("weapon_skill", "-"),
							weapon.get("strength", "-"),
							weapon.get("ap", "-"),
							weapon.get("damage", "-")
						]
						wl.add_theme_font_size_override("font_size", 16)
						wl.add_theme_color_override("font_color", _WhiteDwarfTheme.WH_PARCHMENT)
						if FactionPalettes.FONT_RAJDHANI_SEMIBOLD:
							wl.add_theme_font_override("font", FactionPalettes.FONT_RAJDHANI_SEMIBOLD)
						var keywords = weapon.get("keywords", [])
						if not keywords.is_empty():
							wl.tooltip_text = ", ".join(keywords)
						weapons_container.add_child(wl)

		print("Unit data display updated")

func _setup_scout_moves_ui() -> void:
	print("Main: Setting up Scout Moves UI")
	# Scout Moves uses the unit list to show scout-eligible units
	# Units are selected from the list, then the player clicks on the board to set destinations
	# The ScoutMovesPhase handles all validation
	refresh_unit_list()

	# Connect unit list selection for scout moves if not already
	if not unit_list.item_selected.is_connected(_on_scout_unit_selected):
		unit_list.item_selected.connect(_on_scout_unit_selected)

	# Show status info
	var active_player = GameState.get_active_player()
	var scout_units = GameState.get_scout_units_for_player(active_player)
	status_label.text = "Scout Moves — Select a unit to move (max >9\" from enemies)"
	print("Main: Scout Moves setup complete. %d scout units for Player %d" % [scout_units.size(), active_player])

func _on_scout_unit_selected(index: int) -> void:
	"""Handle selection of a scout unit from the unit list"""
	if current_phase != GameStateData.Phase.SCOUT_MOVES:
		return

	var unit_id = unit_list.get_item_metadata(index)
	if unit_id == null or unit_id == "":
		return

	var unit = GameState.get_unit(unit_id)
	if unit.is_empty():
		return

	# Check if unit has already scouted
	if unit.get("flags", {}).get("scouted", false):
		print("Main: Unit %s already scouted" % unit_id)
		return

	# Begin scout move through network routing
	var action = {
		"type": "BEGIN_SCOUT_MOVE",
		"unit_id": unit_id,
		"player": GameState.get_active_player()
	}
	print("Main: Beginning scout move for %s" % unit_id)
	var result = NetworkIntegration.route_action(action)
	if result.get("success", false):
		_enter_scout_move_mode(unit_id)

func _enter_scout_move_mode(unit_id: String) -> void:
	"""Enter interactive scout move mode for a unit - allows clicking to place models"""
	var unit = GameState.get_unit(unit_id)
	var unit_name = unit.get("meta", {}).get("name", "Unknown")
	var scout_range = GameState.get_scout_range(unit_id)
	status_label.text = "Scout Move: %s — Click to set destination (max %d\", >9\" from enemies)" % [unit_name, int(scout_range)]

	# Store the unit being scouted for input handling
	_current_scout_unit_id = unit_id
	_scout_model_destinations = []
	for model in unit.get("models", []):
		_scout_model_destinations.append(null)

	# Update unit card
	unit_name_label.text = unit_name
	var model_count = unit.get("models", []).size()
	models_label.text = "Models: %d | Scout %d\"" % [model_count, int(scout_range)]
	keywords_label.text = ", ".join(unit.get("meta", {}).get("keywords", []))
	unit_card.visible = true

	# Show confirm/skip buttons
	confirm_button.visible = true
	confirm_button.text = "Confirm Scout"
	confirm_button.disabled = true  # Disabled until all models placed
	if not confirm_button.pressed.is_connected(_on_confirm_scout_pressed):
		confirm_button.pressed.connect(_on_confirm_scout_pressed)

	# Repurpose reset button as Skip
	reset_button.visible = true
	reset_button.text = "Skip Unit"
	if not reset_button.pressed.is_connected(_on_skip_scout_pressed):
		reset_button.pressed.connect(_on_skip_scout_pressed)

func _on_confirm_scout_pressed() -> void:
	"""Confirm the scout move for the current unit"""
	if _current_scout_unit_id == "":
		return

	var action = {
		"type": "CONFIRM_SCOUT_MOVE",
		"unit_id": _current_scout_unit_id,
		"model_positions": _scout_model_destinations,
		"player": GameState.get_active_player()
	}
	var result = NetworkIntegration.route_action(action)
	if result.get("success", false):
		print("Main: Scout move confirmed for %s" % _current_scout_unit_id)

	_exit_scout_move_mode()
	refresh_unit_list()

func _on_skip_scout_pressed() -> void:
	"""Skip the scout move for the current unit"""
	if _current_scout_unit_id == "":
		return

	var action = {
		"type": "SKIP_SCOUT_UNIT",
		"unit_id": _current_scout_unit_id,
		"player": GameState.get_active_player()
	}
	var result = NetworkIntegration.route_action(action)
	if result.get("success", false):
		print("Main: Scout move skipped for %s" % _current_scout_unit_id)

	_exit_scout_move_mode()
	refresh_unit_list()

func _exit_scout_move_mode() -> void:
	"""Clean up scout move mode"""
	_current_scout_unit_id = ""
	_scout_model_destinations = []
	status_label.text = "Scout Moves — Select a unit to move"
	confirm_button.visible = false
	reset_button.visible = false

	# Disconnect scout-specific button handlers
	if confirm_button.pressed.is_connected(_on_confirm_scout_pressed):
		confirm_button.pressed.disconnect(_on_confirm_scout_pressed)
	if reset_button.pressed.is_connected(_on_skip_scout_pressed):
		reset_button.pressed.disconnect(_on_skip_scout_pressed)

func _handle_scout_move_click(world_pos: Vector2) -> void:
	"""Handle a board click during scout move mode - move the entire unit as a group"""
	if _current_scout_unit_id == "":
		return

	var unit = GameState.get_unit(_current_scout_unit_id)
	if unit.is_empty():
		return

	var models = unit.get("models", [])
	if models.is_empty():
		return

	# Calculate the unit's centroid (average position of all models)
	var centroid = Vector2.ZERO
	var valid_model_count = 0
	for model in models:
		var pos = model.get("position", null)
		if pos != null:
			centroid += Vector2(float(pos.get("x", 0)), float(pos.get("y", 0)))
			valid_model_count += 1

	if valid_model_count == 0:
		print("Main: No models have positions, cannot scout move")
		return

	centroid /= valid_model_count

	# Calculate the offset to move the unit centroid to the click position
	var offset = world_pos - centroid

	# Check that the move distance doesn't exceed scout range
	var scout_range = GameState.get_scout_range(_current_scout_unit_id)
	var move_distance_inches = offset.length() / 40.0  # PX_PER_INCH = 40
	if move_distance_inches > scout_range + 0.01:
		# Clamp the offset to max scout range
		offset = offset.normalized() * scout_range * 40.0
		print("Main: Scout move clamped to max range of %d\"" % int(scout_range))

	# Calculate new positions for all models (maintaining formation)
	var new_positions = []
	var all_valid = true
	var validation_error = ""

	for i in range(models.size()):
		var model = models[i]
		var pos = model.get("position", null)
		if pos == null:
			new_positions.append(null)
			continue

		var old_pos = Vector2(float(pos.get("x", 0)), float(pos.get("y", 0)))
		var new_pos = old_pos + offset
		var new_pos_dict = {"x": new_pos.x, "y": new_pos.y}

		# Validate via phase validation
		var validate_action = {
			"type": "SET_SCOUT_MODEL_DEST",
			"unit_id": _current_scout_unit_id,
			"model_index": i,
			"destination": new_pos_dict
		}
		var validation = NetworkIntegration.route_action(validate_action)
		if not validation.get("success", false):
			var errors = validation.get("errors", [])
			if errors.size() > 0:
				validation_error = errors[0]
				all_valid = false
				break

		new_positions.append(new_pos_dict)

	if not all_valid:
		# Show toast with error
		print("Main: Scout move invalid: %s" % validation_error)
		if has_node("/root/ToastManager"):
			get_node("/root/ToastManager").show_toast(validation_error, "error")
		return

	# Store destinations and enable confirm
	_scout_model_destinations = new_positions
	confirm_button.disabled = false

	# Visual feedback: update status with distance
	var actual_distance = offset.length() / 40.0
	status_label.text = "Scout Move: %s — %.1f\" (Click Confirm or choose new position)" % [
		unit.get("meta", {}).get("name", "Unknown"), actual_distance
	]

	# Move token visuals to preview position
	_update_scout_preview_tokens(_current_scout_unit_id, new_positions)

func _update_scout_preview_tokens(unit_id: String, positions: Array) -> void:
	"""Update the visual tokens to show scout move preview"""
	# Find and move existing tokens on the board
	for child in token_layer.get_children():
		if child.has_method("get_unit_id") and child.get_unit_id() == unit_id:
			# This is a token for our unit - update model positions
			if child.has_method("update_model_positions"):
				child.update_model_positions(positions)
			return

	# If no token method available, just update positions directly in visuals
	# The actual game state update happens on CONFIRM_SCOUT_MOVE
	print("Main: Preview positions set for %s (visual update via confirm)" % unit_id)

func _setup_mathhammer_ui() -> void:
	# Create MathhammerUI and add it to the left HUD
	print("Setting up Mathhammer UI...")
	
	# Create the MathhammerUI instance using preload
	var MathhammerUIClass = preload("res://scripts/MathhammerUI.gd")
	mathhammer_ui = MathhammerUIClass.new()
	mathhammer_ui.name = "MathhammerUI"
	
	if mathhammer_ui:
		# Add to the left HUD VBox container 
		var hud_left_vbox = get_node("HUD_Left/VBoxContainer")
		if hud_left_vbox:
			# Add the Mathhammer UI to the left HUD
			hud_left_vbox.add_child(mathhammer_ui)
			print("Mathhammer UI added to left HUD")
		else:
			print("ERROR: Could not find HUD_Left/VBoxContainer!")
			return
		
		print("Mathhammer UI successfully integrated into left side of main UI")
	else:
		print("ERROR: Failed to create MathhammerUI instance!")

func _setup_measuring_tape() -> void:
	print("Setting up measuring tape visual...")
	
	# Create measuring tape visual layer
	var measuring_tape_visual = preload("res://scripts/MeasuringTapeVisual.gd").new()
	measuring_tape_visual.name = "MeasuringTapeVisual"
	$BoardRoot.add_child(measuring_tape_visual)
	print("Added MeasuringTapeVisual to BoardRoot")
	print("Measuring Tape: press '%s' to arm, click a start then an end point to measure, ESC/right-click to cancel, '%s' to clear all" % [KeybindingManager.get_primary_key_display("measuring_tape") if KeybindingManager else "T", KeybindingManager.get_primary_key_display("clear_measurements") if KeybindingManager else "Y"])
	
	# Measuring tape save toggle — hidden in dev tools container (toolbar cleanup)
	var hud_container = $HUD_Bottom/HBoxContainer
	if hud_container:
		var tape_save_button = CheckBox.new()
		tape_save_button.name = "MeasuringTapeSaveToggle"
		tape_save_button.text = "Save Measurements"
		tape_save_button.button_pressed = SettingsService.get_save_measurements()
		tape_save_button.toggled.connect(_on_measuring_tape_save_toggle)
		tape_save_button.tooltip_text = "Enable to persist measurement lines in save files"
		tape_save_button.add_theme_font_size_override("font_size", 16)
		tape_save_button.visible = false
		hud_container.add_child(tape_save_button)
		print("Added measuring tape save toggle (hidden, toggle with Shift+D)")

func _setup_terrain() -> void:
	print("Setting up terrain system...")
	
	# Create terrain visual layer
	var terrain_visual = preload("res://scripts/TerrainVisual.gd").new()
	terrain_visual.name = "TerrainVisual"
	$BoardRoot.add_child(terrain_visual)
	print("Added TerrainVisual to BoardRoot")

	# 11e GDM card-action badges on terrain (Booby Traps, relic markers)
	var card_action_overlay = preload("res://scripts/CardActionOverlay.gd").new()
	$BoardRoot.add_child(card_action_overlay)
	print("Added CardActionOverlay to BoardRoot")

	# Create Line of Sight visual layer
	var los_visual = preload("res://scripts/LineOfSightVisual.gd").new()
	los_visual.name = "LineOfSightVisual"
	$BoardRoot.add_child(los_visual)
	print("Added LineOfSightVisual to BoardRoot")
	print("Line of Sight: Hold 'X' to check what models can see the cursor position")

	# Persistent L-overlay layer (2026-07-12): previously only
	# ShootingController created LoSDebugVisual (and freed it on phase exit),
	# so holding L silently did nothing in every other phase. Creating it here
	# makes the L sight-line overlay work all game long; ShootingController
	# now reuses this node instead of owning its own.
	if not $BoardRoot.has_node("LoSDebugVisual"):
		var los_dbg = preload("res://scripts/LoSDebugVisual.gd").new()
		los_dbg.name = "LoSDebugVisual"
		$BoardRoot.add_child(los_dbg)
		print("Added persistent LoSDebugVisual to BoardRoot")

	# Vision map — whole-board "what can this unit see" shading, selected
	# unit-by-unit from the Vision panel (bottom-bar button / Shift+L). Lives
	# all game long like LoSDebugVisual; earns its keep during deployment.
	if not $BoardRoot.has_node("VisionMapOverlay"):
		var vision_overlay = preload("res://scripts/VisionMapOverlay.gd").new()
		$BoardRoot.add_child(vision_overlay)
		print("Added persistent VisionMapOverlay to BoardRoot")

	# Vision map toggle — a PLAYER tool (not dev-gated): deployment is where it
	# matters most and Shift+D dev tools are invisible to a normal player.
	var hud_container_vision = $HUD_Bottom/HBoxContainer
	if hud_container_vision and not hud_container_vision.has_node("VisionMapButton"):
		var vision_btn := Button.new()
		vision_btn.name = "VisionMapButton"
		vision_btn.text = "👁 Vision"
		vision_btn.toggle_mode = true
		vision_btn.tooltip_text = "Vision Map (%s): shade everything one chosen unit can see — check deploy spots for cover" \
			% (KeybindingManager.get_primary_key_display("los_vision_map") if KeybindingManager else "Shift+L")
		vision_btn.toggled.connect(_on_vision_map_button_toggled)
		hud_container_vision.add_child(vision_btn)
		print("Added VisionMapButton to HUD")

	# Dev tools — hidden by default, toggled with Shift+D
	var hud_container2 = $HUD_Bottom/HBoxContainer
	if hud_container2:
		var dev_separator = VSeparator.new()
		dev_separator.name = "DevToolsSeparator"
		dev_separator.visible = false
		hud_container2.add_child(dev_separator)

		var terrain_label = Label.new()
		terrain_label.name = "TerrainInfoLabel"
		terrain_label.text = "Terrain: Layout 2"
		terrain_label.add_theme_font_size_override("font_size", 16)
		terrain_label.visible = false
		hud_container2.add_child(terrain_label)

		# T32: removed persistent LoSDebugButton — L is now a held-key
		# power-user mode handled in Main._input. The dev-tools submenu
		# (Shift+D) can re-add the button if needed; the default HUD has
		# no LoSDebugButton.
		print("Added terrain UI controls to HUD (T32: LoSDebugButton removed)")

func _on_measuring_tape_save_toggle(pressed: bool) -> void:
	SettingsService.set_save_measurements(pressed)
	print("Measuring tape save persistence: ", pressed)

# Show/hide the on-screen banner that tells the player the measuring tape is
# armed and how to drive it. Created lazily; freed when the tool exits.
func _update_measure_mode_hint() -> void:
	var active: bool = MeasuringTapeManager and MeasuringTapeManager.measure_mode_active
	var hint := get_node_or_null("MeasureModeHint") as Label
	if not active:
		if hint:
			hint.queue_free()
		return
	if hint == null:
		hint = Label.new()
		hint.name = "MeasureModeHint"
		hint.add_theme_font_size_override("font_size", 20)
		hint.add_theme_color_override("font_color", Color(1.0, 0.95, 0.8, 1.0))
		hint.add_theme_color_override("font_outline_color", Color(0.1, 0.08, 0.05, 0.9))
		hint.add_theme_constant_override("outline_size", 6)
		hint.horizontal_alignment = HORIZONTAL_ALIGNMENT_CENTER
		hint.anchor_left = 0.0
		hint.anchor_right = 1.0
		hint.anchor_top = 0.0
		hint.offset_top = 96
		hint.mouse_filter = Control.MOUSE_FILTER_IGNORE
		hint.z_index = 600  # above HUD panels (UI_PANEL_Z = 500)
		add_child(hint)
	var tape_key := KeybindingManager.get_primary_key_display("measuring_tape") if KeybindingManager else "T"
	var clear_key := KeybindingManager.get_primary_key_display("clear_measurements") if KeybindingManager else "Y"
	hint.text = "📏  MEASURING — click a start point, then an end point   •   right-click / ESC cancel   •   %s clear   •   %s exit" % [clear_key, tape_key]

# True when a screen-space point sits over one of the persistent HUD panels
# (right column / bottom bar), so tape clicks there don't get eaten from the UI.
func _is_point_over_hud(screen_pos: Vector2) -> bool:
	var ui_rect := get_viewport().get_visible_rect()
	var right_hud_rect := Rect2(ui_rect.size.x - 400, 0, 400, ui_rect.size.y)
	var bottom_hud_rect := Rect2(0, ui_rect.size.y - 100, ui_rect.size.x, 100)
	return right_hud_rect.has_point(screen_pos) or bottom_hud_rect.has_point(screen_pos)

func _setup_transport_panel() -> void:
	print("Setting up transport panel...")

	# Add transport info panel to HUD_Right
	var hud_right = get_node_or_null("HUD_Right/VBoxContainer")
	if not hud_right:
		print("ERROR: HUD_Right/VBoxContainer not found for transport panel")
		return

	# Create transport panel container
	var transport_panel = PanelContainer.new()
	transport_panel.name = "TransportPanel"
	transport_panel.visible = false  # Hidden by default
	transport_panel.custom_minimum_size = Vector2(250, 120)

	# Create VBox for transport info
	var vbox = VBoxContainer.new()
	transport_panel.add_child(vbox)

	# Title label
	var title_label = Label.new()
	title_label.name = "TransportTitle"
	title_label.text = "Transport Status"
	title_label.add_theme_font_size_override("font_size", 18)
	title_label.add_theme_color_override("font_color", _WhiteDwarfTheme.WH_GOLD)
	if FactionPalettes.FONT_RAJDHANI_BOLD:
		title_label.add_theme_font_override("font", FactionPalettes.FONT_RAJDHANI_BOLD)
	vbox.add_child(title_label)

	# Separator
	var _gsep3 = ColorRect.new()
	_gsep3.custom_minimum_size = Vector2(0, 2)
	_gsep3.color = Color(WhiteDwarfTheme.WH_GOLD.r, WhiteDwarfTheme.WH_GOLD.g, WhiteDwarfTheme.WH_GOLD.b, 0.4)
	_gsep3.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	vbox.add_child(_gsep3)

	# Transport info label
	var info_label = RichTextLabel.new()
	info_label.name = "TransportInfo"
	info_label.custom_minimum_size = Vector2(0, 60)
	info_label.bbcode_enabled = true
	info_label.fit_content = true
	vbox.add_child(info_label)

	# Action buttons container
	var button_container = HBoxContainer.new()
	button_container.name = "TransportActions"
	vbox.add_child(button_container)

	# Embark button (for units near transports)
	var embark_button = Button.new()
	embark_button.name = "EmbarkButton"
	embark_button.text = "Embark"
	embark_button.visible = false
	embark_button.pressed.connect(_on_embark_button_pressed)
	_WhiteDwarfTheme.apply_secondary_button(embark_button)
	button_container.add_child(embark_button)

	# Disembark button (for embarked units)
	var disembark_button = Button.new()
	disembark_button.name = "DisembarkButton"
	disembark_button.text = "Disembark"
	disembark_button.visible = false
	disembark_button.pressed.connect(_on_disembark_button_pressed)
	_WhiteDwarfTheme.apply_secondary_button(disembark_button)
	button_container.add_child(disembark_button)

	# Add panel to HUD_Right
	hud_right.add_child(transport_panel)
	hud_right.move_child(transport_panel, 0)  # Place at top

	print("Transport panel added to HUD_Right")

func _on_embark_button_pressed() -> void:
	print("Embark button pressed")
	# Movement controller handles embark logic

func _on_disembark_button_pressed() -> void:
	print("Disembark button pressed")

	# Get the currently selected unit from the main unit list
	var selected_indices = unit_list.get_selected_items()
	if selected_indices.size() == 0:
		print("WARNING: No unit selected for disembark")
		return

	var selected_unit_id = unit_list.get_item_metadata(selected_indices[0])
	var selected_unit = GameState.get_unit(selected_unit_id)
	if not selected_unit or selected_unit.get("embarked_in", null) == null:
		print("WARNING: Selected unit is not embarked: ", selected_unit_id)
		return

	# Route to disembark flow via MovementController
	if movement_controller and current_phase == GameStateData.Phase.MOVEMENT:
		print("Main: Disembark button routing to MovementController for unit: ", selected_unit_id)
		movement_controller.active_unit_id = selected_unit_id
		movement_controller._handle_embarked_unit_selected(selected_unit_id)

func update_transport_panel(unit_id: String = "") -> void:
	"""Update transport panel based on selected unit"""
	var transport_panel = get_node_or_null("HUD_Right/VBoxContainer/TransportPanel")
	if not transport_panel:
		return

	var info_label = transport_panel.get_node_or_null("VBoxContainer/TransportInfo")
	var embark_button = transport_panel.get_node_or_null("VBoxContainer/TransportActions/EmbarkButton")
	var disembark_button = transport_panel.get_node_or_null("VBoxContainer/TransportActions/DisembarkButton")

	# If any child nodes are missing, the panel structure is invalid
	if not info_label or not embark_button or not disembark_button:
		print("WARNING: TransportPanel structure is incomplete, hiding panel")
		transport_panel.visible = false
		return

	if unit_id == "":
		transport_panel.visible = false
		return

	var unit = GameState.get_unit(unit_id)
	if not unit:
		transport_panel.visible = false
		return

	# Check if unit is a transport
	if unit.has("transport_data"):
		transport_panel.visible = true
		var transport_data = unit.transport_data
		var capacity = transport_data.get("capacity", 0)
		var embarked_count = 0
		for e_unit in TransportManager.get_embarked_units(unit_id):
			embarked_count += e_unit.models.filter(func(m): return m.get("alive", true)).size()
		var embarked_units = TransportManager.get_embarked_units(unit_id)

		var info_text = "[b]Transport: %s[/b]\n" % unit.meta.get("name", unit_id)
		info_text += "Capacity: %d/%d models\n" % [embarked_count, capacity]

		if embarked_units.size() > 0:
			info_text += "[color=green]Embarked units:[/color]\n"
			for embarked_unit in embarked_units:
				info_text += "• %s\n" % embarked_unit.meta.get("name", embarked_unit.id)
		else:
			info_text += "[color=gray]No embarked units[/color]\n"

		if transport_data.get("firing_deck", 0) > 0:
			info_text += "[color=yellow]Firing Deck: %d models[/color]" % transport_data.firing_deck

		info_label.text = info_text
		embark_button.visible = false
		disembark_button.visible = false

	# Check if unit is embarked
	elif unit.get("embarked_in", null) != null:
		transport_panel.visible = true
		var transport = GameState.get_unit(unit.embarked_in)
		var transport_name = transport.meta.get("name", unit.embarked_in) if transport else "Unknown"

		var info_text = "[b]%s[/b]\n" % unit.meta.get("name", unit_id)
		info_text += "[color=blue]Embarked in: %s[/color]\n" % transport_name

		# Check if can disembark (only in movement phase)
		if current_phase == GameStateData.Phase.MOVEMENT:
			var can_disembark = TransportManager.can_disembark(unit_id)
			if can_disembark.valid:
				info_text += "[color=green]Can disembark[/color]"
				disembark_button.visible = true
			else:
				info_text += "[color=red]Cannot disembark: %s[/color]" % can_disembark.reason
				disembark_button.visible = false
		else:
			disembark_button.visible = false

		info_label.text = info_text
		embark_button.visible = false

	# Check if unit can embark (only in movement/deployment phases)
	elif current_phase in [GameStateData.Phase.DEPLOYMENT, GameStateData.Phase.MOVEMENT]:
		# Check for nearby transports
		var player = unit.get("owner", 0)
		var can_embark_in_any = false

		for t_id in GameState.state.units:
			var transport = GameState.state.units[t_id]
			if transport.owner == player and transport.has("transport_data"):
				var validation = TransportManager.can_embark(unit_id, t_id)
				if validation.valid:
					can_embark_in_any = true
					break

		if can_embark_in_any:
			transport_panel.visible = true
			var info_text = "[b]%s[/b]\n" % unit.meta.get("name", unit_id)
			info_text += "[color=green]Transport available nearby[/color]"
			info_label.text = info_text
			embark_button.visible = true
			disembark_button.visible = false
		else:
			transport_panel.visible = false
	else:
		transport_panel.visible = false

func _setup_objectives() -> void:
	print("Setting up objectives on board...")

	# Create objectives container
	var objectives_container = Node2D.new()
	objectives_container.name = "Objectives"
	objectives_container.z_index = -8  # Between board and deployment zones
	$BoardRoot.add_child(objectives_container)

	if MissionManager:
		var objectives = GameState.state.board.get("objectives", [])

		# If objectives are empty, reinitialize from MissionManager before creating visuals
		if objectives.size() == 0:
			print("Main: No objectives in GameState, reinitializing from MissionManager...")
			MissionManager._setup_objectives_for_deployment(GameState.get_deployment_type())
			objectives = GameState.state.board.get("objectives", [])

		print("Main: Creating visuals for %d objectives" % objectives.size())
		
		for obj in objectives:
			var obj_visual = preload("res://scripts/ObjectiveVisual.gd").new()
			obj_visual.setup(obj)
			objectives_container.add_child(obj_visual)
			
			# Store reference in MissionManager for easy access
			MissionManager.objectives_visual_refs[obj.id] = obj_visual
			
			# Connect to control changes (T7-39: also flash on change).
			# The signal also fires on contested<->uncontrolled flips with an
			# unchanged controller of 0 — update the label, but only flash
			# when the controller actually changed.
			MissionManager.objective_control_changed.connect(
				func(obj_id, controller, old_ctrl):
					if obj_id == obj.id:
						obj_visual.update_control(controller, MissionManager.is_objective_contested(obj_id))
						if controller != old_ctrl:
							obj_visual.flash_control_change(controller, old_ctrl)
			)

			# Seed the label from the CURRENT control state. The signal above
			# only fires on a change, so on a loaded save (which restores
			# MissionManager.objective_control_state) a freshly built visual
			# would otherwise sit on its "Uncontrolled" default forever even
			# with models on the marker. No flash — this isn't a capture.
			obj_visual.update_control(
				MissionManager.objective_control_state.get(obj.id, 0),
				MissionManager.is_objective_contested(obj.id)
			)

		# Connect objective removal signal (for Scorched Earth burns and Supply Drop)
		if not MissionManager.objective_removed.is_connected(_on_objective_removed):
			MissionManager.objective_removed.connect(_on_objective_removed)
		if MissionManager.has_signal("objective_burn_started") and not MissionManager.objective_burn_started.is_connected(_on_objective_burn_started):
			MissionManager.objective_burn_started.connect(_on_objective_burn_started)

		# Do initial control check
		MissionManager.check_all_objectives()

		# 11e: show any card-action markers already in play (loaded saves)
		if MissionManager.has_method("refresh_card_action_visuals_11e"):
			MissionManager.refresh_card_action_visuals_11e()

		print("Main: Objectives setup complete")
	else:
		print("Main: MissionManager not available, skipping objectives")

func _toggle_los_debug() -> void:
	# Try to get LoS debug visual from ShootingController first (if in shooting phase)
	var shooting_controller = get_node_or_null("ShootingController")
	var los_debug = null

	if shooting_controller and "los_debug_visual" in shooting_controller and shooting_controller.los_debug_visual:
		los_debug = shooting_controller.los_debug_visual
		print("LoS debug: Using ShootingController's instance")
	else:
		# Fallback to finding it in BoardRoot
		los_debug = get_node_or_null("BoardRoot/LoSDebugVisual")
		print("LoS debug: Using BoardRoot instance (fallback)")

	# 2026-07-12: L must work in EVERY phase — if no instance exists yet
	# (e.g. a save loaded straight into a non-shooting phase before
	# _setup_terrain ran, or an old save flow), create the persistent one.
	if not los_debug and has_node("BoardRoot"):
		los_debug = preload("res://scripts/LoSDebugVisual.gd").new()
		los_debug.name = "LoSDebugVisual"
		$BoardRoot.add_child(los_debug)
		print("LoS debug: Created persistent BoardRoot instance on demand")

	if los_debug:
		var was_enabled = los_debug.debug_enabled
		print("LoS debug: Was enabled: ", was_enabled)
		los_debug.toggle_debug()
		var is_now_enabled = los_debug.debug_enabled
		print("LoS debug visualization: ", is_now_enabled)
		_show_toast("LoS Debug: " + ("ON" if is_now_enabled else "OFF"))

		# Sync the HUD button state without re-triggering this function
		var los_button = get_node_or_null("HUD_Bottom/HBoxContainer/LoSDebugButton")
		if los_button:
			los_button.set_pressed_no_signal(is_now_enabled)

		# If we just turned debug ON, show sight lines in every phase:
		# active shooter selected -> the shooting controller's per-model
		# enhanced debug; otherwise -> the unit->unit sight-line overview
		# (from the selected unit, or every active-player unit).
		if not was_enabled and is_now_enabled:
			var shooter_mode := false
			if shooting_controller and "active_shooter_id" in shooting_controller \
					and shooting_controller.active_shooter_id != "":
				print("LoS debug: Calling refresh on ShootingController")
				if shooting_controller.has_method("refresh_los_debug_visuals"):
					shooting_controller.refresh_los_debug_visuals()
					shooter_mode = true
					print("LoS debug: Refreshed visuals for active shooter")
			if not shooter_mode and los_debug.has_method("show_overview"):
				los_debug.show_overview(_selected_unit_id_or_empty())
	else:
		print("LoS debug visual not found")

# ═══ Vision map (unit visibility shading) ═══

func get_vision_map_overlay() -> VisionMapOverlay:
	return get_node_or_null("BoardRoot/VisionMapOverlay") as VisionMapOverlay

func _toggle_vision_map_panel() -> void:
	if _vision_map_panel and is_instance_valid(_vision_map_panel) and _vision_map_panel.visible:
		_close_vision_map_panel()
		return
	var overlay := get_vision_map_overlay()
	if overlay == null:
		# Save loaded straight into a phase before _setup_terrain? Create on
		# demand, same guarantee _toggle_los_debug makes for its layer.
		if not has_node("BoardRoot"):
			print("Vision map: no BoardRoot, cannot open")
			return
		overlay = preload("res://scripts/VisionMapOverlay.gd").new()
		$BoardRoot.add_child(overlay)
		print("Vision map: created BoardRoot overlay on demand")
	if _vision_map_panel == null or not is_instance_valid(_vision_map_panel):
		_vision_map_panel = preload("res://scripts/VisionMapPanel.gd").new()
		_vision_map_panel.overlay = overlay
		# Left side: the right edge belongs to the phase unit list / unit card,
		# which deployment needs visible WHILE this panel is open.
		_vision_map_panel.anchor_left = 0.0
		_vision_map_panel.anchor_right = 0.0
		_vision_map_panel.anchor_top = 0.16
		_vision_map_panel.anchor_bottom = 0.16
		_vision_map_panel.offset_left = 16
		_vision_map_panel.offset_right = 312
		_vision_map_panel.grow_vertical = Control.GROW_DIRECTION_END
		_vision_map_panel.close_requested.connect(_close_vision_map_panel)
		add_child(_vision_map_panel)
		_vision_map_panel.z_index = UI_OVERLAY_Z
	else:
		_vision_map_panel.visible = true
		_vision_map_panel.rebuild_unit_list()
	_sync_vision_map_button(true)
	print("Vision map panel opened")

func _close_vision_map_panel() -> void:
	# Closing the picker also drops the shading — an unlabelled full-board wash
	# with no visible control to switch it off would read as a rendering bug.
	var overlay := get_vision_map_overlay()
	if overlay:
		overlay.clear_map()
	if _vision_map_panel and is_instance_valid(_vision_map_panel):
		_vision_map_panel.visible = false
	_sync_vision_map_button(false)
	print("Vision map panel closed")

func _on_vision_map_button_toggled(pressed: bool) -> void:
	var open := _vision_map_panel != null and is_instance_valid(_vision_map_panel) and _vision_map_panel.visible
	if pressed != open:
		_toggle_vision_map_panel()

func _sync_vision_map_button(pressed: bool) -> void:
	var btn := get_node_or_null("HUD_Bottom/HBoxContainer/VisionMapButton") as Button
	if btn:
		btn.set_pressed_no_signal(pressed)

func _show_toast(message: String, duration: float = 2.0) -> void:
	# Route through global ToastManager for consistent on-screen display
	var toast_mgr = get_node_or_null("/root/ToastManager")
	if toast_mgr:
		toast_mgr.show_toast(message, Color.YELLOW, duration)
	else:
		print("[Toast fallback] %s" % message)

func show_error_toast(message: String) -> void:
	# Public wrapper for showing error toasts (called by NetworkManager)
	var toast_mgr = get_node_or_null("/root/ToastManager")
	if toast_mgr:
		toast_mgr.show_error(message)
	else:
		print("[Toast ERROR fallback] %s" % message)

func _setup_save_load_dialog() -> void:
	# Load and instantiate the SaveLoadDialog scene
	print("Setting up Save/Load Dialog...")
	
	var dialog_scene = preload("res://scenes/SaveLoadDialog.tscn")
	save_load_dialog = dialog_scene.instantiate()
	save_load_dialog.name = "SaveLoadDialog"
	
	# Add to scene tree
	add_child(save_load_dialog)

	# Z-ORDER: This is a modal menu — it must render above every HUD panel
	# (GameLogPanel, LeftRosterStrip, etc.). Those panels are bumped to UI_PANEL_Z
	# by _ensure_ui_panels_on_top(); without an explicit z_index this dialog is
	# bumped to the SAME level and, being set up EARLIER, loses the tree-order
	# tie-break and gets drawn underneath. UI_MODAL_Z (2000) is the documented
	# layer for save/load (see the constant above), matching SettingsMenu et al.
	save_load_dialog.z_index = UI_MODAL_Z

	# Connect dialog signals
	save_load_dialog.save_requested.connect(_on_save_requested)
	save_load_dialog.load_requested.connect(_on_load_requested)
	save_load_dialog.delete_requested.connect(_on_delete_requested)
	save_load_dialog.main_menu_requested.connect(_on_main_menu_requested)
	
	# Hide initially
	save_load_dialog.hide()
	
	print("Save/Load Dialog setup completed")

func setup_deployment_zones() -> void:
	# Ensure BoardState zones match the deployment type stored in GameState
	var deployment_type = GameState.get_deployment_type()
	BoardState.initialize_deployment_zones(deployment_type)
	print("Main: Setting up deployment zones for: ", deployment_type)

	var zone1 = BoardState.get_deployment_zone_for_player(1)
	var zone2 = BoardState.get_deployment_zone_for_player(2)

	p1_zone.polygon = zone1
	p2_zone.polygon = zone2

	# T5-V14: Set player numbers for deployment zone edge highlighting
	if p1_zone.has_method("set_active"):
		p1_zone.player_number = 1
	if p2_zone.has_method("set_active"):
		p2_zone.player_number = 2

	update_deployment_zone_visibility()

var _setting_up_controllers: bool = false  # Semaphore to prevent concurrent setup

func setup_phase_controllers() -> void:
	# Same outgoing-Main guard as _close_stale_review_dialogs: this awaits
	# process_frame, so on a Main that has left the tree it errors on a null
	# get_tree() and leaves _setting_up_controllers latched.
	if not is_inside_tree() or get_tree() == null:
		print("Main: setup_phase_controllers() skipped — node is outside the tree")
		return

	# CRITICAL: Prevent concurrent calls that create duplicate controllers
	if _setting_up_controllers:
		print("Main: setup_phase_controllers() already running - waiting for completion...")
		while _setting_up_controllers:
			await get_tree().process_frame
		print("Main: Previous setup_phase_controllers() completed - skipping duplicate call")
		return

	_setting_up_controllers = true
	print("Main: setup_phase_controllers() STARTING (semaphore locked)")

	# ENHANCEMENT: Clear right panel before cleanup
	_clear_right_panel_phase_ui()

	# Clean up existing controllers
	# ISS-007: guard every access with is_instance_valid — async signals can
	# fire during teardown and a freed-but-non-null reference must not crash.
	if deployment_controller and is_instance_valid(deployment_controller):
		deployment_controller.queue_free()
	deployment_controller = null
	if coherency_banner and is_instance_valid(coherency_banner):
		coherency_banner.queue_free()
		coherency_banner = null
	if command_controller and is_instance_valid(command_controller):
		command_controller.queue_free()
	command_controller = null
	# Clean up scout phase visuals
	_scout_destroy_visuals()
	_scout_clear_highlights()
	if movement_controller and is_instance_valid(movement_controller):
		movement_controller.queue_free()
	movement_controller = null
	if shooting_controller and is_instance_valid(shooting_controller):
		# ISS-013: signal teardown is symmetric with attach_phase — the
		# controller disconnects everything its phase_signal_map declared.
		print("Main: Cleaning up shooting_controller instance ID: ", shooting_controller.get_instance_id())
		shooting_controller.detach_phase()

		# ENHANCEMENT: Clear visuals before freeing controller
		if shooting_controller.has_method("_clear_visuals"):
			shooting_controller._clear_visuals()
		shooting_controller.queue_free()
		shooting_controller = null
		print("Main: Shooting controller queued for deletion")
	if charge_controller and is_instance_valid(charge_controller):
		charge_controller.queue_free()
	charge_controller = null
	if fight_controller and is_instance_valid(fight_controller):
		fight_controller.queue_free()
	fight_controller = null
	if scoring_controller and is_instance_valid(scoring_controller):
		scoring_controller.queue_free()
	scoring_controller = null
	
	# Wait TWO frames for complete cleanup
	await get_tree().process_frame
	await get_tree().process_frame
	
	# ENHANCEMENT: Clear again after controller cleanup
	_clear_right_panel_phase_ui()
	
	# Setup controller based on current phase
	match current_phase:
		GameStateData.Phase.FORMATIONS:
			_setup_formations_phase()
		GameStateData.Phase.ROLL_OFF:
			_setup_roll_off_phase()
		GameStateData.Phase.FIRST_TURN_ROLLOFF:
			_setup_roll_off_phase()
		GameStateData.Phase.DEPLOYMENT:
			setup_deployment_controller()
		GameStateData.Phase.SCOUT_MOVES:
			_setup_scout_moves_ui()
		GameStateData.Phase.COMMAND:
			setup_command_controller()
		GameStateData.Phase.MOVEMENT:
			setup_movement_controller()
		GameStateData.Phase.SHOOTING:
			setup_shooting_controller()
		GameStateData.Phase.CHARGE:
			setup_charge_controller()
		GameStateData.Phase.FIGHT:
			setup_fight_controller()
		GameStateData.Phase.SCORING:
			setup_scoring_controller()
		_:
			print("No controller for phase: ", current_phase)

	# CRITICAL: Unlock semaphore when done
	_setting_up_controllers = false
	print("Main: setup_phase_controllers() COMPLETE (semaphore unlocked)")

	# Stratagem windows (design §3.1): follow the CURRENT phase instance — a
	# new instance is created on every phase change.
	_connect_stratagem_window_signal()
	# AI-02: the shooting reactive window (enemy_targets_unit_shooting fold-in)
	# may have opened BEFORE the ShootingController above was attached — this
	# function awaits, and the AI's first atomic SHOOT of the phase can run in
	# between. Its one-shot reactive_stratagem_opportunity then reached nobody
	# and the human defender never saw the dialog. Re-emit it now.
	if current_phase == GameStateData.Phase.SHOOTING:
		_reshow_pending_shooting_reactive_window()

func _reshow_pending_shooting_reactive_window() -> void:
	var phase = PhaseManager.get_current_phase_instance() if PhaseManager else null
	if phase == null or not ("awaiting_reactive_stratagem" in phase) or not phase.awaiting_reactive_stratagem:
		return
	if not phase.has_method("_check_reactive_stratagems") or not phase.has_signal("reactive_stratagem_opportunity"):
		return
	if NetworkManager.is_networked() and not NetworkManager.is_host():
		return  # clients get it from the host's result (NetworkManager re-emits)
	var shown = get_tree().root.get_node_or_null("StratagemDialog")
	if shown and is_instance_valid(shown) and shown.visible:
		return
	var opp: Dictionary = phase._check_reactive_stratagems()
	if not opp.get("has_opportunities", false):
		return
	print("Main: AI-02 re-showing the pending shooting reactive window for P%d (opened before the ShootingController attached)" % int(opp.get("defending_player", 0)))
	phase.emit_signal("reactive_stratagem_opportunity", int(opp.get("defending_player", 0)),
		opp.get("available_stratagems", []), opp.get("target_unit_ids", []))

func setup_deployment_controller() -> void:
	print("[Main] setup_deployment_controller() called")
	print("[Main] token_layer is null: ", token_layer == null)
	print("[Main] ghost_layer is null: ", ghost_layer == null)

	# P2-40: Reset deployment log for new deployment phase
	_deployment_log_entries.clear()
	if _deployment_log_label:
		_deployment_log_label.text = ""
	print("P2-40: Deployment log cleared for new deployment phase")

	var DeploymentControllerScript = load("res://scripts/DeploymentController.gd")
	print("[Main] DeploymentController script loaded: ", DeploymentControllerScript != null)

	deployment_controller = DeploymentControllerScript.new()
	deployment_controller.name = "DeploymentController"
	add_child(deployment_controller)
	deployment_controller.set_layers(token_layer, ghost_layer)
	print("[Main] DeploymentController set_layers called with valid layers")

	# Connect controller signals
	deployment_controller.unit_confirmed.connect(_on_unit_confirmed)
	deployment_controller.models_placed_changed.connect(_on_models_placed_changed)
	deployment_controller.coherency_warning_changed.connect(_on_coherency_warning_changed)
	# T-026: Combat Squads / Patrol Squad split — refresh undeployed list
	if deployment_controller.has_signal("unit_split_completed"):
		deployment_controller.unit_split_completed.connect(_on_unit_split_completed)

	# Setup coherency warning banner
	_setup_coherency_banner()

	# Add formation UI controls to unit card
	_setup_formation_ui()

	# P3-54: Setup keyboard shortcut reference overlay
	_setup_keyboard_shortcut_overlay()

func _setup_coherency_banner() -> void:
	# Remove any existing banner
	if coherency_banner and is_instance_valid(coherency_banner):
		coherency_banner.queue_free()

	# Create a non-blocking yellow warning banner
	coherency_banner = PanelContainer.new()
	coherency_banner.name = "CoherencyBanner"

	# Style the panel with yellow/amber warning colors
	var style_box = StyleBoxFlat.new()
	style_box.bg_color = Color(0.85, 0.65, 0.0, 0.9)  # Amber/yellow
	style_box.border_color = Color(0.7, 0.5, 0.0, 1.0)
	style_box.set_border_width_all(2)
	style_box.set_corner_radius_all(4)
	style_box.content_margin_left = 12
	style_box.content_margin_right = 12
	style_box.content_margin_top = 6
	style_box.content_margin_bottom = 6
	coherency_banner.add_theme_stylebox_override("panel", style_box)

	var hbox = HBoxContainer.new()
	hbox.alignment = BoxContainer.ALIGNMENT_CENTER

	var icon_label = Label.new()
	icon_label.text = "WARNING"
	icon_label.add_theme_font_size_override("font_size", 18)
	icon_label.add_theme_color_override("font_color", Color(0.3, 0.2, 0.0))
	var bold_font = SystemFont.new()
	bold_font.font_weight = 700
	icon_label.add_theme_font_override("font", bold_font)
	hbox.add_child(icon_label)

	var spacer = Control.new()
	spacer.custom_minimum_size = Vector2(8, 0)
	hbox.add_child(spacer)

	var msg_label = Label.new()
	msg_label.name = "MessageLabel"
	msg_label.text = ""
	msg_label.add_theme_font_size_override("font_size", 18)
	msg_label.add_theme_color_override("font_color", Color(0.2, 0.1, 0.0))
	hbox.add_child(msg_label)

	coherency_banner.add_child(hbox)

	# Position at top-center, below the HUD top bar
	coherency_banner.anchor_left = 0.5
	coherency_banner.anchor_right = 0.5
	coherency_banner.anchor_top = 0.0
	coherency_banner.anchor_bottom = 0.0
	coherency_banner.offset_left = -200
	coherency_banner.offset_right = 200
	coherency_banner.offset_top = 110
	coherency_banner.offset_bottom = 140

	# Start hidden
	coherency_banner.visible = false
	coherency_banner.mouse_filter = Control.MOUSE_FILTER_IGNORE

	add_child(coherency_banner)

func _on_coherency_warning_changed(is_incoherent: bool, message: String) -> void:
	if not coherency_banner or not is_instance_valid(coherency_banner):
		return

	if is_incoherent:
		var msg_label = coherency_banner.get_node("HBoxContainer/MessageLabel")
		if msg_label:
			msg_label.text = message
		coherency_banner.visible = true
		print("[Main] Coherency banner shown: %s" % message)
	else:
		coherency_banner.visible = false
		print("[Main] Coherency banner hidden")

func _setup_formation_ui() -> void:
	# Check if formation controls already exist
	var existing_controls = unit_card.get_node_or_null("FormationControls")
	if existing_controls:
		existing_controls.queue_free()

	var formation_container = HBoxContainer.new()
	formation_container.name = "FormationControls"

	var formation_label = Label.new()
	formation_label.name = "FormationLabel"
	formation_label.text = "Deploy Formation:"
	formation_container.add_child(formation_label)

	# Create button group for exclusive selection
	var button_group = ButtonGroup.new()

	# Single mode button
	var single_btn = Button.new()
	single_btn.text = "Single"
	single_btn.toggle_mode = true
	single_btn.button_pressed = true  # Default to single mode
	single_btn.button_group = button_group
	single_btn.pressed.connect(_on_formation_mode_changed.bind("SINGLE"))
	formation_container.add_child(single_btn)

	# Spread formation button
	var spread_btn = Button.new()
	spread_btn.text = "Spread (2\")"
	spread_btn.toggle_mode = true
	spread_btn.button_group = button_group
	spread_btn.pressed.connect(_on_formation_mode_changed.bind("SPREAD"))
	formation_container.add_child(spread_btn)

	# Tight formation button
	var tight_btn = Button.new()
	tight_btn.text = "Tight"
	tight_btn.toggle_mode = true
	tight_btn.button_group = button_group
	tight_btn.pressed.connect(_on_formation_mode_changed.bind("TIGHT"))
	formation_container.add_child(tight_btn)

	# Add below unit name (position 2 in the VBoxContainer)
	unit_card.add_child(formation_container)
	if unit_card.get_child_count() > 2:
		unit_card.move_child(formation_container, 2)

func _on_formation_mode_changed(mode: String) -> void:
	if deployment_controller:
		deployment_controller.set_formation_mode(mode)

# DEPLOY-CYCLE: deployment formation modes in D-pad / cycle order.
const FORMATION_MODE_ORDER := ["SINGLE", "SPREAD", "TIGHT"]

# DEPLOY-CYCLE: shared mouse/pad guard for changing which unit is being
# deployed while another is mid-placement. Returns true when the caller may
# proceed to deploy new_unit_id (the in-progress unit has been reset back to
# UNDEPLOYED), false when the selection must stay where it is (same unit, or
# models already placed).
func _deploy_try_switch_unit(new_unit_id: String) -> bool:
	if not (deployment_controller and is_instance_valid(deployment_controller) and deployment_controller.is_placing()):
		return true
	var current_id = deployment_controller.get_current_unit()
	if new_unit_id == current_id:
		return false  # already deploying this unit — nothing to do
	if deployment_controller.get_placed_count() > 0:
		# Models already on the table: switching now would strand a half-placed
		# unit. All placed models must be undone first (Undo button / Ctrl+Z /
		# pad X) before another unit can be picked.
		var toast_mgr = get_node_or_null("/root/ToastManager")
		if toast_mgr:
			toast_mgr.show_warning("Undo the placed models before switching units")
		_select_unit_list_row_by_id(current_id)
		# The bottom-panel path shows the clicked unit's card before this guard
		# runs — snap the card back to the unit actually being placed.
		show_unit_card(current_id)
		return false
	print("Main: DEPLOY-CYCLE switching deployment from %s to %s (no models placed)" % [current_id, new_unit_id])
	deployment_controller.reset_unit()
	return true

# DEPLOY-CYCLE: re-highlight the list row whose metadata is uid WITHOUT
# emitting item_selected (ItemList.select does not fire the signal).
func _select_unit_list_row_by_id(uid: String) -> void:
	if uid == "" or not unit_list or not is_instance_valid(unit_list):
		return
	for i in range(unit_list.get_item_count()):
		var md = unit_list.get_item_metadata(i)
		if md is String and str(md) == uid:
			unit_list.select(i)
			unit_list.ensure_current_is_visible()
			return

# DEPLOY-CYCLE: after any rebuild/filter of the unit list, restore the
# highlight on the unit currently being placed so the top-right list always
# shows who is being deployed.
func _reselect_deploying_unit_row() -> void:
	if current_phase != GameStateData.Phase.DEPLOYMENT:
		return
	if deployment_controller and is_instance_valid(deployment_controller) and deployment_controller.is_placing():
		_select_unit_list_row_by_id(deployment_controller.get_current_unit())

# DEPLOY-CYCLE (pad): D-pad ◀ ▶ steps Single -> Spread -> Tight while placing.
# Called by PadRouter; returns false when no deployment placement is live so
# the press can fall through to panel-focus entry.
func pad_cycle_formation_mode(dir: int) -> bool:
	if not _pad_placement_active():
		return false
	var cur = FORMATION_MODE_ORDER.find(deployment_controller.formation_mode)
	if cur == -1:
		cur = 0
	var next_mode = FORMATION_MODE_ORDER[wrapi(cur + dir, 0, FORMATION_MODE_ORDER.size())]
	_apply_formation_mode(next_mode)
	var toast_mgr = get_node_or_null("/root/ToastManager")
	if toast_mgr:
		toast_mgr.show_toast("Formation: %s" % next_mode.capitalize())
	return true

# DEPLOY-CYCLE: apply a formation mode AND keep the FormationControls toggle
# row in sync when the change comes from the pad. The buttons share a
# ButtonGroup, so pressing one releases the rest; setting button_pressed
# programmatically does not emit pressed, so the handler is called explicitly.
func _apply_formation_mode(mode: String) -> void:
	var controls = unit_card.get_node_or_null("FormationControls")
	if controls:
		var target_idx = FORMATION_MODE_ORDER.find(mode)
		var btn_idx = 0
		for child in controls.get_children():
			if child is Button:
				if btn_idx == target_idx:
					child.button_pressed = true
				btn_idx += 1
	_on_formation_mode_changed(mode)

# ============================================================================
# DEPLOY-CYCLE (pad): D-pad ▲ ▼ row navigation inside the deployment card.
# While placing, the card can hold up to two "selector rows" — Deploy
# Formation and (for units with multiple model profiles) the Select Model
# Type picker. ▲ ▼ moves a ▶ highlight between them; ◀ ▶ cycles the value of
# whichever row is highlighted.
# ============================================================================

# Which selector row the D-pad focus is on: "formation" or "model_type".
# Reset whenever the placing unit changes; clamped to the rows that exist.
var _deploy_pad_row: String = ""
var _deploy_pad_row_unit: String = ""

# Any live model-placement session driven by the DeploymentController: normal
# deployment, movement-phase reinforcement arrivals, and scout-reserves
# set-up. The pad placement affordances (selector rows, X undo, Start
# confirm, A cursor-warp) apply to all three identically.
func _pad_placement_active() -> bool:
	if not (deployment_controller and is_instance_valid(deployment_controller) and deployment_controller.is_placing()):
		return false
	match current_phase:
		GameStateData.Phase.DEPLOYMENT:
			return true
		GameStateData.Phase.MOVEMENT:
			return deployment_controller.is_reinforcement_mode
		GameStateData.Phase.SCOUT:
			return deployment_controller.is_scout_reserves_mode
	return false

# Selector rows in on-screen order (FormationControls sits above the picker).
func _deploy_pad_rows() -> Array:
	var rows = ["formation"]
	if _picker_enabled_type_count() > 1:
		rows.append("model_type")
	return rows

func _picker_panel_or_null():
	if not (deployment_controller and is_instance_valid(deployment_controller)):
		return null
	var p = deployment_controller.model_type_picker_panel
	if p != null and is_instance_valid(p):
		return p
	return null

func _picker_enabled_type_count() -> int:
	var p = _picker_panel_or_null()
	if p == null:
		return 0
	var n = 0
	for key in p.type_buttons:
		var btn = p.type_buttons[key]
		if is_instance_valid(btn) and not btn.disabled:
			n += 1
	return n

# The active selector row, defaulting to the model-type picker when it exists
# (that is the choice the player has to make before a ghost can appear).
func _deploy_active_pad_row() -> String:
	var placing_unit = ""
	if deployment_controller and is_instance_valid(deployment_controller):
		placing_unit = str(deployment_controller.get_current_unit())
	if _deploy_pad_row_unit != placing_unit:
		_deploy_pad_row_unit = placing_unit
		_deploy_pad_row = ""
	var rows = _deploy_pad_rows()
	if _deploy_pad_row == "" or not rows.has(_deploy_pad_row):
		_deploy_pad_row = "model_type" if rows.has("model_type") else "formation"
	return _deploy_pad_row

# D-pad ▲ ▼ while placing: move the highlight between the selector rows.
# Returns false when there is only one row so the press can fall through to
# the generic panel-focus entry (same behavior as before for such units).
func pad_cycle_deploy_row(dir: int) -> bool:
	if not _pad_placement_active():
		return false
	var rows = _deploy_pad_rows()
	if rows.size() <= 1:
		return false
	var cur = rows.find(_deploy_active_pad_row())
	_deploy_pad_row = rows[wrapi(cur + dir, 0, rows.size())]
	_update_deploy_row_highlight()
	return true

# D-pad ◀ ▶ while placing: cycle the value of the highlighted selector row.
func pad_cycle_deploy_option(dir: int) -> bool:
	if not _pad_placement_active():
		return false
	if _deploy_active_pad_row() == "model_type" and _pad_cycle_model_type(dir):
		return true
	return pad_cycle_formation_mode(dir)

# Step selected_model_type through the picker's enabled buttons, driving the
# same handler a mouse click on a type button uses (sets the type, highlights
# the button, points model_idx at the first unplaced model, rebuilds ghosts).
func _pad_cycle_model_type(dir: int) -> bool:
	var p = _picker_panel_or_null()
	if p == null:
		return false
	var order = []
	for key in p.type_buttons:
		var btn = p.type_buttons[key]
		if is_instance_valid(btn) and not btn.disabled:
			order.append(key)
	if order.is_empty():
		return false
	var cur = order.find(str(deployment_controller.selected_model_type))
	var next_type
	if cur == -1:
		# Nothing selected yet (picker waiting for a pick): ▶ takes the first
		# type, ◀ the last.
		next_type = order[0] if dir > 0 else order[order.size() - 1]
	else:
		next_type = order[wrapi(cur + dir, 0, order.size())]
	deployment_controller._on_model_type_selected(str(next_type))
	_update_deploy_row_highlight()
	return true

# Paint the ▶ + gold marker on the active selector row (and clear it when no
# placement is live), and keep the formation toggle buttons matching the
# controller's mode — a unit switch resets the mode to SINGLE without any
# pressed signal, so the sync has to happen here.
func _update_deploy_row_highlight() -> void:
	var placing = _pad_placement_active()
	var multi_row = placing and _deploy_pad_rows().size() > 1
	var active_row = _deploy_active_pad_row() if placing else ""
	var controls = unit_card.get_node_or_null("FormationControls")
	if controls:
		var flabel = controls.get_node_or_null("FormationLabel")
		if flabel:
			if multi_row and active_row == "formation":
				flabel.text = "▶ Deploy Formation:"
				flabel.add_theme_color_override("font_color", WhiteDwarfTheme.WH_GOLD)
			else:
				flabel.text = "Deploy Formation:"
				flabel.remove_theme_color_override("font_color")
		if placing:
			var target_idx = FORMATION_MODE_ORDER.find(str(deployment_controller.formation_mode))
			var btn_idx = 0
			for child in controls.get_children():
				if child is Button:
					if btn_idx == target_idx and not child.button_pressed:
						child.button_pressed = true
					btn_idx += 1
	var p = _picker_panel_or_null()
	if p != null and p.has_method("set_pad_focus"):
		p.set_pad_focus(multi_row and active_row == "model_type")

func _setup_keyboard_shortcut_overlay() -> void:
	# P3-54: Create keyboard shortcut reference overlay (toggled with ? key)
	if _keyboard_shortcut_overlay and is_instance_valid(_keyboard_shortcut_overlay):
		_keyboard_shortcut_overlay.queue_free()

	_keyboard_shortcut_overlay = KeyboardShortcutOverlay.new()
	_keyboard_shortcut_overlay.name = "KeyboardShortcutOverlay"

	# Position bottom-left, above the HUD bottom bar
	_keyboard_shortcut_overlay.anchor_left = 0.0
	_keyboard_shortcut_overlay.anchor_right = 0.0
	_keyboard_shortcut_overlay.anchor_top = 1.0
	_keyboard_shortcut_overlay.anchor_bottom = 1.0
	_keyboard_shortcut_overlay.offset_left = 10
	_keyboard_shortcut_overlay.offset_right = 290
	_keyboard_shortcut_overlay.offset_top = -420
	_keyboard_shortcut_overlay.offset_bottom = -55

	add_child(_keyboard_shortcut_overlay)
	print("[Main] P3-54: Keyboard shortcut overlay created")


func setup_command_controller() -> void:
	print("Setting up CommandController...")
	command_controller = preload("res://scripts/CommandController.gd").new()
	command_controller.name = "CommandController"
	add_child(command_controller)
	
	# Get the current phase instance from PhaseManager
	var phase_instance = PhaseManager.get_current_phase_instance()
	if phase_instance:
		print("Phase instance found: ", phase_instance.get_class())
		
		# Check if it's a CommandPhase
		var is_command_phase = false
		if phase_instance.get("phase_type") == GameStateData.Phase.COMMAND:
			is_command_phase = true
		
		if is_command_phase:
			command_controller.set_phase(phase_instance)
			print("Connected CommandController to CommandPhase")
		else:
			print("WARNING: Phase instance is not a CommandPhase, skipping signal connections")
	else:
		print("WARNING: No phase instance found!")
	
	# Connect command controller signals
	if not command_controller.command_action_requested.is_connected(_on_command_action_requested):
		command_controller.command_action_requested.connect(_on_command_action_requested)
		print("Connected command_action_requested signal")
	if not command_controller.ui_update_requested.is_connected(_on_command_ui_update_requested):
		command_controller.ui_update_requested.connect(_on_command_ui_update_requested)
		print("Connected ui_update_requested signal")
	if not command_controller.battle_shock_sequence_finished.is_connected(_on_battle_shock_sequence_finished):
		command_controller.battle_shock_sequence_finished.connect(_on_battle_shock_sequence_finished)
		print("Connected battle_shock_sequence_finished signal")

func setup_movement_controller() -> void:
	print("Setting up MovementController...")
	var movement_controller_script = load("res://scripts/MovementController.gd")
	movement_controller = movement_controller_script.new()
	movement_controller.name = "MovementController"
	add_child(movement_controller)
	
	# Get the current phase instance from PhaseManager
	var phase_instance = PhaseManager.get_current_phase_instance()
	if phase_instance:
		print("Phase instance found: ", phase_instance.get_class())
		
		# Check if it's a MovementPhase by checking for movement-specific signals or methods
		var is_movement_phase = false
		if phase_instance.has_signal("unit_move_begun"):
			is_movement_phase = true
		elif phase_instance.get("phase_type") == GameStateData.Phase.MOVEMENT:
			is_movement_phase = true
		elif phase_instance.has_method("_process_begin_normal_move"):
			# If it has movement-specific methods, treat it as MovementPhase
			is_movement_phase = true
		elif phase_instance.has_method("_validate_stage_model_move"):
			# Or if it has our new staged move methods
			is_movement_phase = true
			
		if is_movement_phase:
			movement_controller.set_phase(phase_instance)
			
			# Connect phase signals to movement controller
			if not phase_instance.unit_move_begun.is_connected(movement_controller._on_unit_move_begun):
				phase_instance.unit_move_begun.connect(movement_controller._on_unit_move_begun)
				print("Connected unit_move_begun signal")
			if phase_instance.has_signal("model_drop_committed"):
				if not phase_instance.model_drop_committed.is_connected(movement_controller._on_model_drop_committed):
					phase_instance.model_drop_committed.connect(movement_controller._on_model_drop_committed)
					print("Connected model_drop_committed signal")
				# Also connect to Main for visual updates
				if not phase_instance.model_drop_committed.is_connected(_on_model_drop_committed):
					phase_instance.model_drop_committed.connect(_on_model_drop_committed)
					print("Connected model_drop_committed to Main for visual updates")
			if phase_instance.has_signal("unit_move_confirmed"):
				if not phase_instance.unit_move_confirmed.is_connected(movement_controller._on_unit_move_confirmed):
					phase_instance.unit_move_confirmed.connect(movement_controller._on_unit_move_confirmed)
					print("Connected unit_move_confirmed signal")
			if phase_instance.has_signal("unit_move_reset"):
				if not phase_instance.unit_move_reset.is_connected(movement_controller._on_unit_move_reset):
					phase_instance.unit_move_reset.connect(movement_controller._on_unit_move_reset)
					print("Connected unit_move_reset signal")
		else:
			print("WARNING: Phase instance is not a MovementPhase, skipping signal connections")
	else:
		print("WARNING: No phase instance found!")
	
	# Connect movement controller signals
	if not movement_controller.move_action_requested.is_connected(_on_movement_action_requested):
		movement_controller.move_action_requested.connect(_on_movement_action_requested)
		print("Connected move_action_requested signal")
	if not movement_controller.ui_update_requested.is_connected(_on_movement_ui_update_requested):
		movement_controller.ui_update_requested.connect(_on_movement_ui_update_requested)
		print("Connected ui_update_requested signal")

func setup_shooting_controller() -> void:
	print("Setting up ShootingController...")
	shooting_controller = preload("res://scripts/ShootingController.gd").new()
	shooting_controller.name = "ShootingController"
	add_child(shooting_controller)

	# Connect the controller's action signals BEFORE set_phase(): set_phase()
	# auto-selects the first eligible shooter, which emits SELECT_SHOOTER. With
	# the connection made afterwards that first selection never reached the
	# phase (r5:F3 / r4:WS-5) — the panel showed "[ACTIVE]" while the phase had
	# no active shooter, so Quick-Assign / Confirm did nothing and the
	# unit_selected_to_shoot stratagem window never opened for that unit. A
	# window the selection opens is shown by _connect_stratagem_window_signal()
	# at the end of setup_phase_controllers() (it re-shows a pending window).
	if not shooting_controller.shoot_action_requested.is_connected(_on_shooting_action_requested):
		shooting_controller.shoot_action_requested.connect(_on_shooting_action_requested)
		print("Connected shoot_action_requested signal")
	if not shooting_controller.ui_update_requested.is_connected(_on_shooting_ui_update_requested):
		shooting_controller.ui_update_requested.connect(_on_shooting_ui_update_requested)
		print("Connected ui_update_requested signal")

	# Get the current phase instance from PhaseManager
	var phase_instance = PhaseManager.get_current_phase_instance()
	if phase_instance:
		print("Phase instance found: ", phase_instance.get_class())
		
		# Check if it's a ShootingPhase
		var is_shooting_phase = false
		if phase_instance.has_signal("unit_selected_for_shooting"):
			is_shooting_phase = true
		elif phase_instance.get("phase_type") == GameStateData.Phase.SHOOTING:
			is_shooting_phase = true
		
		if is_shooting_phase:
			# CRITICAL FIX: set_phase() already connects ALL phase signals internally
			# Connecting them here creates duplicate connections!
			# DO NOT duplicate signal connections - set_phase() handles everything
			shooting_controller.set_phase(phase_instance)
		else:
			print("WARNING: Phase instance is not a ShootingPhase, skipping signal connections")
	else:
		print("WARNING: No phase instance found!")

func setup_charge_controller() -> void:
	print("Setting up ChargeController...")
	charge_controller = preload("res://scripts/ChargeController.gd").new()
	charge_controller.name = "ChargeController"
	add_child(charge_controller)
	
	# Get the current phase instance from PhaseManager
	var phase_instance = PhaseManager.get_current_phase_instance()
	if phase_instance:
		print("Phase instance found: ", phase_instance.get_class())
		
		# Check if it's a ChargePhase
		var is_charge_phase = false
		if phase_instance.has_signal("unit_selected_for_charge"):
			is_charge_phase = true
		elif phase_instance.get("phase_type") == GameStateData.Phase.CHARGE:
			is_charge_phase = true
		
		if is_charge_phase:
			charge_controller.set_phase(phase_instance)
			print("Connected ChargeController to ChargePhase")
		else:
			print("WARNING: Phase instance is not a ChargePhase, skipping signal connections")
	else:
		print("WARNING: No phase instance found!")
	
	# Connect charge controller signals
	if not charge_controller.charge_action_requested.is_connected(_on_charge_action_requested):
		charge_controller.charge_action_requested.connect(_on_charge_action_requested)
		print("Connected charge_action_requested signal")
	if not charge_controller.ui_update_requested.is_connected(_on_charge_ui_update_requested):
		charge_controller.ui_update_requested.connect(_on_charge_ui_update_requested)
		print("Connected ui_update_requested signal")

func setup_fight_controller() -> void:
	print("Setting up FightController...")
	fight_controller = preload("res://scripts/FightController.gd").new()
	fight_controller.name = "FightController"
	add_child(fight_controller)
	
	# Get the current phase instance from PhaseManager
	var phase_instance = PhaseManager.get_current_phase_instance()
	if phase_instance:
		print("Phase instance found: ", phase_instance.get_class())
		
		# Check if it's a FightPhase
		var is_fight_phase = false
		if phase_instance.has_signal("fighter_selected"):
			is_fight_phase = true
		elif phase_instance.get("phase_type") == GameStateData.Phase.FIGHT:
			is_fight_phase = true
		
		if is_fight_phase:
			fight_controller.set_phase(phase_instance)
			print("Connected FightController to FightPhase")
			# Re-label the phase-action button when the Fight phase's internal
			# step changes (Pile In → Fight → Consolidate). These transitions
			# happen WITHIN the phase — no phase_changed fires — so update the
			# button text/tooltip here instead of only in update_ui_for_phase.
			if phase_instance.has_signal("subphase_transition") \
					and not phase_instance.subphase_transition.is_connected(_on_fight_subphase_transition):
				phase_instance.subphase_transition.connect(_on_fight_subphase_transition)
		else:
			print("WARNING: Phase instance is not a FightPhase, skipping signal connections")
	else:
		print("WARNING: No phase instance found!")
	
	# Connect fight controller signals
	if not fight_controller.fight_action_requested.is_connected(_on_fight_action_requested):
		fight_controller.fight_action_requested.connect(_on_fight_action_requested)
		print("Connected fight_action_requested signal")
	if not fight_controller.ui_update_requested.is_connected(_on_fight_ui_update_requested):
		fight_controller.ui_update_requested.connect(_on_fight_ui_update_requested)
		print("Connected ui_update_requested signal")

func setup_scoring_controller() -> void:
	print("Setting up ScoringController...")
	scoring_controller = preload("res://scripts/ScoringController.gd").new()
	scoring_controller.name = "ScoringController"
	add_child(scoring_controller)
	
	# Get the current phase instance from PhaseManager
	var phase_instance = PhaseManager.get_current_phase_instance()
	if phase_instance:
		print("Phase instance found: ", phase_instance.get_class())
		
		# Check if it's a ScoringPhase
		var is_scoring_phase = false
		if phase_instance.get("phase_type") == GameStateData.Phase.SCORING:
			is_scoring_phase = true
		
		if is_scoring_phase:
			scoring_controller.set_phase(phase_instance)
			print("Connected ScoringController to ScoringPhase")
		else:
			print("WARNING: Phase instance is not a ScoringPhase, skipping signal connections")
	else:
		print("WARNING: No phase instance found!")
	
	# Connect scoring controller signals
	if not scoring_controller.scoring_action_requested.is_connected(_on_scoring_action_requested):
		scoring_controller.scoring_action_requested.connect(_on_scoring_action_requested)
		print("Connected scoring_action_requested signal")
	if not scoring_controller.ui_update_requested.is_connected(_on_scoring_ui_update_requested):
		scoring_controller.ui_update_requested.connect(_on_scoring_ui_update_requested)
		print("Connected ui_update_requested signal")

func connect_signals() -> void:
	unit_list.item_selected.connect(_on_unit_selected)
	unit_list.gui_input.connect(_on_unit_list_gui_input)
	unit_list.mouse_exited.connect(_on_unit_list_mouse_exited)
	undo_button.pressed.connect(_on_undo_pressed)
	reset_button.pressed.connect(_on_reset_pressed)
	confirm_button.pressed.connect(_on_confirm_pressed)
	# Phase action button connection will be handled in update_ui_for_phase()
	
	# Phase management signals
	PhaseManager.phase_changed.connect(_on_phase_changed)
	PhaseManager.phase_completed.connect(_on_phase_completed)

	# P2-40: Listen for deployment actions via GameManager.result_applied
	# (DEPLOY_UNIT goes through GameManager directly, not through the phase system)
	var game_manager = get_node_or_null("/root/GameManager")
	if game_manager:
		game_manager.result_applied.connect(_on_phase_action_for_deployment_log)
		print("P2-40: Connected to GameManager.result_applied for deployment log")

	TurnManager.deployment_side_changed.connect(_on_deployment_side_changed)
	TurnManager.deployment_phase_complete.connect(_on_deployment_complete)
	
	# Controller signals (if they exist) — guard against double-connection
	# (setup_deployment_controller already connects these)
	if deployment_controller:
		if not deployment_controller.unit_confirmed.is_connected(_on_unit_confirmed):
			deployment_controller.unit_confirmed.connect(_on_unit_confirmed)
		if not deployment_controller.models_placed_changed.is_connected(_on_models_placed_changed):
			deployment_controller.models_placed_changed.connect(_on_models_placed_changed)
		if deployment_controller.has_signal("coherency_warning_changed") and not deployment_controller.coherency_warning_changed.is_connected(_on_coherency_warning_changed):
			deployment_controller.coherency_warning_changed.connect(_on_coherency_warning_changed)
	
	# Connect save/load signals
	SaveLoadManager.save_completed.connect(_on_save_completed)
	SaveLoadManager.load_completed.connect(_on_load_completed)
	SaveLoadManager.autosave_completed.connect(_on_autosave_completed)
	SaveLoadManager.save_failed.connect(_on_save_failed)
	SaveLoadManager.load_failed.connect(_on_load_failed)
	# SAVE-20: Connect progress indicator signals
	SaveLoadManager.save_started.connect(_on_save_started)
	SaveLoadManager.load_started.connect(_on_load_started)
	SaveLoadManager.operation_progress.connect(_on_save_load_progress)
	# All platforms: desktop cloud deletes also complete asynchronously
	SaveLoadManager.delete_completed.connect(_on_delete_completed_main)

	# Connect VP/score signals to update top bar display
	if MissionManager and MissionManager.has_signal("victory_points_scored"):
		if not MissionManager.victory_points_scored.is_connected(_on_score_changed):
			MissionManager.victory_points_scored.connect(_on_score_changed)
			print("Main: Connected to MissionManager.victory_points_scored for score display")
	var sec_mgr = get_node_or_null("/root/SecondaryMissionManager")
	if sec_mgr and sec_mgr.has_signal("secondary_vp_scored"):
		if not sec_mgr.secondary_vp_scored.is_connected(_on_secondary_score_changed):
			sec_mgr.secondary_vp_scored.connect(_on_secondary_score_changed)
			print("Main: Connected to SecondaryMissionManager.secondary_vp_scored for score display")
	# P3-120: Connect to stratagem_used signal so CP display updates immediately when stratagems are used
	var strat_mgr = get_node_or_null("/root/StratagemManager")
	if strat_mgr and strat_mgr.has_signal("stratagem_used"):
		if not strat_mgr.stratagem_used.is_connected(_on_stratagem_used_update_display):
			strat_mgr.stratagem_used.connect(_on_stratagem_used_update_display)
			print("Main: P3-120: Connected to StratagemManager.stratagem_used for CP display updates")

	# Connect multiplayer sync signals
	if game_manager:
		game_manager.result_applied.connect(_on_network_result_applied)
		print("Main: Connected to GameManager.result_applied signal")

	# Connect NetworkManager signals for web relay mode
	if NetworkManager:
		if not NetworkManager.game_started.is_connected(_on_network_game_started):
			NetworkManager.game_started.connect(_on_network_game_started)
			print("Main: Connected to NetworkManager.game_started signal")
		if not NetworkManager.game_over.is_connected(_on_network_game_over):
			NetworkManager.game_over.connect(_on_network_game_over)
			print("Main: Connected to NetworkManager.game_over signal")
		# T5-MP8: Connect phase timeout signals
		if NetworkManager.has_signal("turn_timer_warning") and not NetworkManager.turn_timer_warning.is_connected(_on_turn_timer_warning):
			NetworkManager.turn_timer_warning.connect(_on_turn_timer_warning)
			print("Main: Connected to NetworkManager.turn_timer_warning signal")
		if NetworkManager.has_signal("phase_auto_ended") and not NetworkManager.phase_auto_ended.is_connected(_on_phase_auto_ended):
			NetworkManager.phase_auto_ended.connect(_on_phase_auto_ended)
			print("Main: Connected to NetworkManager.phase_auto_ended signal")
		# P2-41: Connect graceful disconnect signal
		if NetworkManager.has_signal("peer_disconnect_grace_period") and not NetworkManager.peer_disconnect_grace_period.is_connected(_on_peer_disconnect_grace_period):
			NetworkManager.peer_disconnect_grace_period.connect(_on_peer_disconnect_grace_period)
			print("Main: Connected to NetworkManager.peer_disconnect_grace_period signal")
	

## MA-41: Check if a text input control (LineEdit/TextEdit) currently has focus.
## When true, keyboard input should not trigger game actions (camera pan, hotkeys, etc.).
func _is_text_input_focused() -> bool:
	var focused = get_viewport().gui_get_focus_owner()
	return focused is LineEdit or focused is TextEdit


## True while a full-screen modal that owns the pad is visible — any member of
## the "pad_native_nav_modal" group (SaveLoadDialog, AllocationGroupOverlay,
## SettingsMenu). Guards the pad Start (End-Phase) handler so it can't fire
## underneath an open modal. The View button (pause cascade) stays live.
func _pad_native_nav_modal_open() -> bool:
	for n in get_tree().get_nodes_in_group("pad_native_nav_modal"):
		if is_instance_valid(n) and n is CanvasItem and n.is_visible_in_tree():
			return true
	return false


# The "End X Phase?" prompt, shared by BOTH input devices: the pad's Menu/Start
# press routes through it (M1 controller support), and so does a mouse click or
# Enter on the phase-action button — see the confirm gate in
# _on_phase_action_pressed. Either way it reuses whatever the button currently
# does/says, so it never has to know which phase it is ending.
var _phase_end_confirm: ConfirmationDialog = null

# Set by _on_phase_end_confirmed for exactly one re-entry into
# _on_phase_action_pressed, so the press it replays sails past the confirm gate
# instead of re-opening the dialog it just answered.
var _phase_end_confirm_answered: bool = false

# Start-button presses are consumed here, which stops the event before
# PadRouter._input ever sees it — so the hint bar (and, through it, this button's
# "[☰] " prefix) would keep describing the state Start just left behind. Deferred
# so the confirm/end it triggered has landed in state before the recompute reads it.
func _refresh_pad_start_meaning() -> void:
	if PadRouter and PadRouter.has_method("refresh_hints"):
		PadRouter.call_deferred("refresh_hints")

## The headline ("End Shooting Phase?") and the plain-English consequence line
## under it. Built once with the dialog; their TEXT is refreshed on every popup
## because the action the button performs changes with the phase.
var _phase_end_confirm_headline: Label = null
var _phase_end_confirm_hint: Label = null

func _show_phase_end_confirm() -> void:
	if _phase_end_confirm == null or not is_instance_valid(_phase_end_confirm):
		_phase_end_confirm = ConfirmationDialog.new()
		_phase_end_confirm.name = "PhaseEndConfirmDialog"
		_phase_end_confirm.title = "Confirm"
		_phase_end_confirm.confirmed.connect(_on_phase_end_confirmed)
		add_child(_phase_end_confirm)
		_build_phase_end_confirm_content()
	var bare: String = _phase_action_bare_label().strip_edges()
	# dialog_text stays the single-line question even though the built-in Label
	# is hidden: it is the queryable "what is this dialog asking" string (scenario
	# assertions, accessibility) and the headline below mirrors it verbatim.
	_phase_end_confirm.dialog_text = bare + "?"
	if _phase_end_confirm_headline:
		_phase_end_confirm_headline.text = bare + "?"
	if _phase_end_confirm_hint:
		_phase_end_confirm_hint.text = _phase_end_hint_text()
		_phase_end_confirm_hint.visible = _phase_end_confirm_hint.text != ""
	# The action button repeats the headline so the player commits to a labelled
	# action, not a bare "OK" — same reason the summary dialogs say
	# "End Shooting Phase" instead of "Confirm".
	_phase_end_confirm.ok_button_text = bare
	_phase_end_confirm.cancel_button_text = "Go Back"
	# Centered, not docked at the bottom: ending a phase is a point of no return
	# and the bottom-edge version was being missed entirely (see
	# DialogUtils.popup_phase_end_prompt).
	DialogUtils.popup_phase_end_prompt(_phase_end_confirm, DialogConstants.SMALL)

## Build the confirm's visible content once. The dialog stays a
## ConfirmationDialog so the pad keeps its A = OK / B = Cancel focus handling
## (InputDeviceManager's watcher focuses get_ok_button()).
##
## AcceptDialog lays EVERY content child into the same rect, so the built-in
## dialog_text Label is hidden rather than removed — otherwise it would render
## on top of this VBox. dialog_text itself is still set (see above).
func _build_phase_end_confirm_content() -> void:
	_WhiteDwarfTheme.apply_to_dialog(_phase_end_confirm)
	# apply_to_dialog only restyles the window chrome (border + title); the
	# content background still comes from AcceptDialog's own "panel" stylebox,
	# which in the stock theme is the flat grey slab a player reported as "a
	# grey box". Override it here so the prompt reads as deliberate White Dwarf
	# chrome — opaque warm black with a gold edge — instead of engine default.
	var panel_style := _WhiteDwarfTheme.create_panel_style()
	panel_style.set_content_margin_all(18)
	_phase_end_confirm.add_theme_stylebox_override("panel", panel_style)
	# Hidden, but AcceptDialog still folds it into the window's minimum size —
	# left on autowrap it reports a one-character-per-line height and stretches
	# the window down the whole screen (see DialogUtils.popup_centered_capped).
	var builtin_label := _phase_end_confirm.get_label()
	if builtin_label:
		builtin_label.visible = false
		builtin_label.autowrap_mode = TextServer.AUTOWRAP_OFF
		builtin_label.custom_minimum_size = Vector2.ZERO

	var content := VBoxContainer.new()
	content.name = "Content"
	content.alignment = BoxContainer.ALIGNMENT_CENTER
	content.add_theme_constant_override("separation", 10)

	_phase_end_confirm_headline = Label.new()
	_phase_end_confirm_headline.name = "Headline"
	_phase_end_confirm_headline.add_theme_font_size_override("font_size", 26)
	_phase_end_confirm_headline.add_theme_color_override("font_color", _WhiteDwarfTheme.WH_GOLD)
	_phase_end_confirm_headline.horizontal_alignment = HORIZONTAL_ALIGNMENT_CENTER
	# One short line ("End Shooting Phase?") — no wrapping, so it can't inflate
	# the window's minimum height the way an autowrap Label does.
	_phase_end_confirm_headline.autowrap_mode = TextServer.AUTOWRAP_OFF
	content.add_child(_phase_end_confirm_headline)

	_WhiteDwarfTheme.add_gold_separator(content)

	_phase_end_confirm_hint = Label.new()
	_phase_end_confirm_hint.name = "Hint"
	_phase_end_confirm_hint.add_theme_font_size_override("font_size", 18)
	_phase_end_confirm_hint.add_theme_color_override("font_color", _WhiteDwarfTheme.WH_PARCHMENT)
	_phase_end_confirm_hint.horizontal_alignment = HORIZONTAL_ALIGNMENT_CENTER
	_phase_end_confirm_hint.autowrap_mode = TextServer.AUTOWRAP_WORD_SMART
	# Without a width to wrap against, an autowrap Label reports a towering
	# minimum height and balloons the window (see DialogUtils.popup_centered_capped).
	_phase_end_confirm_hint.custom_minimum_size = Vector2(DialogConstants.SMALL.x - 60, 0)
	content.add_child(_phase_end_confirm_hint)

	_phase_end_confirm.add_child(content)

# ── "Confirm your charge move first" prompt ─────────────────────────
# Raised instead of the End-Phase confirm whenever the player presses the
# phase-action button (mouse or Enter) while a charge move is still open.
#
# The whole point is to answer "what am I meant to do next?" in place, so the
# primary button IS the missing step — pressing it confirms the charge move
# rather than sending the player back to hunt for a button in the right-hand
# panel they had already scrolled past.
var _charge_confirm_first_prompt: ConfirmationDialog = null
var _charge_confirm_first_headline: Label = null
var _charge_confirm_first_hint: Label = null

func _show_charge_confirm_first_prompt() -> void:
	if _charge_confirm_first_prompt == null or not is_instance_valid(_charge_confirm_first_prompt):
		_charge_confirm_first_prompt = ConfirmationDialog.new()
		_charge_confirm_first_prompt.name = "ChargeConfirmFirstDialog"
		_charge_confirm_first_prompt.title = "Charge move not confirmed"
		_charge_confirm_first_prompt.confirmed.connect(_on_charge_confirm_first_accepted)
		add_child(_charge_confirm_first_prompt)
		_build_charge_confirm_first_content()
	elif _charge_confirm_first_prompt.visible:
		return  # already asking — a second press must not stack a second prompt

	var unit_name := ""
	if charge_controller and charge_controller.has_method("get_charge_move_unit_name"):
		unit_name = str(charge_controller.get_charge_move_unit_name())
	var headline := "Confirm your charge move first"
	var can_confirm := _charge_move_is_confirmable()
	var hint := ""
	if can_confirm:
		hint = "%s has a charge move staged but not committed — on the board it already looks done, but nothing is locked in until you confirm it. Ending the Charge phase now would throw the charge away." % (unit_name if unit_name != "" else "This unit")
	else:
		# Nothing staged yet: the roll succeeded but no model has been placed,
		# so there is nothing to confirm — tell them how to place models instead
		# of offering a button that would fail.
		headline = "Finish the charge move first"
		hint = "%s passed its charge roll but no model has been moved yet. Drag its models into engagement range, or click 'Snap to Contact', then confirm. Ending the Charge phase now would throw the charge away." % (unit_name if unit_name != "" else "This unit")

	_charge_confirm_first_prompt.dialog_text = headline
	if _charge_confirm_first_headline:
		_charge_confirm_first_headline.text = headline
	if _charge_confirm_first_hint:
		_charge_confirm_first_hint.text = hint
	# The OK button names the action it performs — same reason the End-Phase
	# confirm says "End Charge Phase" instead of a bare "OK".
	_charge_confirm_first_prompt.ok_button_text = "Confirm Charge Moves"
	_charge_confirm_first_prompt.get_ok_button().disabled = not can_confirm
	_charge_confirm_first_prompt.cancel_button_text = "Go Back"
	DialogUtils.popup_phase_end_prompt(_charge_confirm_first_prompt, DialogConstants.SMALL)

func _build_charge_confirm_first_content() -> void:
	_WhiteDwarfTheme.apply_to_dialog(_charge_confirm_first_prompt)
	var panel_style := _WhiteDwarfTheme.create_panel_style()
	panel_style.set_content_margin_all(18)
	_charge_confirm_first_prompt.add_theme_stylebox_override("panel", panel_style)
	# Hidden but still sizing the window, exactly as in _build_phase_end_confirm_content.
	var builtin_label := _charge_confirm_first_prompt.get_label()
	if builtin_label:
		builtin_label.visible = false
		builtin_label.autowrap_mode = TextServer.AUTOWRAP_OFF
		builtin_label.custom_minimum_size = Vector2.ZERO

	var content := VBoxContainer.new()
	content.name = "Content"
	content.alignment = BoxContainer.ALIGNMENT_CENTER
	content.add_theme_constant_override("separation", 10)

	_charge_confirm_first_headline = Label.new()
	_charge_confirm_first_headline.name = "Headline"
	_charge_confirm_first_headline.add_theme_font_size_override("font_size", 26)
	_charge_confirm_first_headline.add_theme_color_override("font_color", _WhiteDwarfTheme.WH_GOLD)
	_charge_confirm_first_headline.horizontal_alignment = HORIZONTAL_ALIGNMENT_CENTER
	_charge_confirm_first_headline.autowrap_mode = TextServer.AUTOWRAP_OFF
	content.add_child(_charge_confirm_first_headline)

	_WhiteDwarfTheme.add_gold_separator(content)

	_charge_confirm_first_hint = Label.new()
	_charge_confirm_first_hint.name = "Hint"
	_charge_confirm_first_hint.add_theme_font_size_override("font_size", 18)
	_charge_confirm_first_hint.add_theme_color_override("font_color", _WhiteDwarfTheme.WH_PARCHMENT)
	_charge_confirm_first_hint.horizontal_alignment = HORIZONTAL_ALIGNMENT_CENTER
	_charge_confirm_first_hint.autowrap_mode = TextServer.AUTOWRAP_WORD_SMART
	_charge_confirm_first_hint.custom_minimum_size = Vector2(DialogConstants.SMALL.x - 60, 0)
	content.add_child(_charge_confirm_first_hint)

	_charge_confirm_first_prompt.add_child(content)

## True when at least one model is staged, i.e. the confirm button would do
## something. Mirrors ChargeController's own confirm-button enable rule.
func _charge_move_is_confirmable() -> bool:
	return charge_controller and is_instance_valid(charge_controller) \
			and charge_controller.has_method("has_unconfirmed_charge_move") \
			and charge_controller.has_unconfirmed_charge_move()

func _on_charge_confirm_first_accepted() -> void:
	if not _charge_move_is_confirmable():
		return
	print("Main: charge-confirm-first prompt accepted — confirming staged charge move")
	DebugLogger.info("Charge confirm-first prompt accepted", {
		"unit": charge_controller.get_charge_move_unit_name()
	})
	charge_controller._on_confirm_charge_moves()
	# One press, one action: the charge resolves and the player decides what to
	# do with the result (another unit may still be able to charge). Say so, so
	# the second press of End Charge Phase is an informed one rather than a
	# "why didn't that end the phase?" repeat of the same confusion.
	var toast_mgr = get_node_or_null("/root/ToastManager")
	if toast_mgr:
		toast_mgr.show_success(
			"Charge move confirmed — press End Charge Phase again when you're done charging", 4.0)

## Plain-English "what am I giving up, and what comes next" line for the
## End-Phase confirm — the bit a player who doesn't know 40k needs. Returns ""
## for actions that are not a plain "end this phase" (roll-offs, "Continue",
## the Fight phase's Pile In / Consolidate steps), where a next-phase promise
## would be wrong.
func _phase_end_hint_text() -> String:
	match current_phase:
		GameStateData.Phase.COMMAND:
			return "You won't be able to spend Command points on this phase's abilities again. Next: the Movement phase."
		GameStateData.Phase.MOVEMENT:
			return "Any unit you haven't selected remains stationary (09.02). Next: the Shooting phase."
		GameStateData.Phase.SHOOTING:
			return "Any unit you haven't shot with won't get to shoot this turn. Next: the Charge phase."
		GameStateData.Phase.CHARGE:
			return "Any unit you haven't charged with won't get to charge this turn. Next: the Fight phase."
		GameStateData.Phase.FIGHT:
			# Only the Fight step ends the phase — during the global Pile In /
			# Consolidate steps this button just finishes that step.
			var fp = PhaseManager.get_current_phase_instance()
			if fp and fp.has_method("get_fight_step_11e") and fp.get_fight_step_11e() != "FIGHT":
				return ""
			return "Every eligible unit must fight before the Fight step can end (12.04). Next: scoring your objectives."
		GameStateData.Phase.SCORING:
			return "This ends your whole turn and hands over to your opponent."
		GameStateData.Phase.DEPLOYMENT:
			return "Once deployment is over you can't reposition your army."
		_:
			return ""

## Should pressing the phase-action button ask "End X Phase?" first?
##
## Only where the press would otherwise end the phase IMMEDIATELY, with nothing
## else to catch a misclick. The phases that open an end-of-phase dialog of
## their own — the Deployment and Shooting summaries, the "units haven't fought"
## and "untested Battle-shock" warnings, the end-of-turn mission discard — each
## already offer a Go Back button, so stacking this prompt in front of them
## would just be two clicks to do one thing. Roll-offs and the Formations
## declaration aren't phase-end commitments at all.
##
## Mirrors the early-returning branches of _on_phase_action_pressed; the two
## must be kept in step.
func _phase_action_needs_confirm() -> bool:
	match current_phase:
		GameStateData.Phase.FORMATIONS, GameStateData.Phase.ROLL_OFF, \
		GameStateData.Phase.FIRST_TURN_ROLLOFF:
			return false
		GameStateData.Phase.DEPLOYMENT:
			# _on_end_deployment_pressed always raises the deployment summary.
			return false
		GameStateData.Phase.SHOOTING:
			# The shooting summary stands in as the confirmation. It is skipped
			# for an AI player, but an AI never reaches the gate at all (it does
			# not press this button, and the gate guards on _is_active_player_ai).
			return false
		GameStateData.Phase.COMMAND:
			var cp = PhaseManager.get_current_phase_instance()
			if cp and cp.has_method("get_untested_battle_shock_units"):
				return cp.get_untested_battle_shock_units().is_empty()
			return true
		GameStateData.Phase.FIGHT:
			# Only the Fight step (12.04) ends the phase. During the global Pile
			# In (12.02) and Consolidate (12.07) steps the button reads "Finish
			# Pile Ins" / "Finish Consolidations" and merely closes that step —
			# nothing is forfeited, so there is nothing to confirm. (Same reason
			# _phase_end_hint_text has no consequence line for those steps.)
			var fp = PhaseManager.get_current_phase_instance()
			if fp and fp.has_method("get_fight_step_11e") and fp.get_fight_step_11e() != "FIGHT":
				return false
			# In the Fight step proper, ending is only possible once nobody is
			# left to select (12.04); the p.74 pass has its own dialog. A
			# multiplayer client defers to the host (plain confirm, host judges).
			if NetworkManager.is_networked() and not NetworkManager.is_host():
				return true
			if fp and fp.has_method("get_end_fight_status"):
				return fp.get_end_fight_status().step_over
			return true
		GameStateData.Phase.SCORING:
			if GameState.is_game_complete():
				return false
			var sm = get_node_or_null("/root/SecondaryMissionManager")
			var ap := GameState.get_active_player()
			if sm and sm.is_initialized(ap):
				return sm.get_active_missions(ap).is_empty()
			return true
		_:
			return true

func _is_active_player_ai() -> bool:
	var ai_player_node = get_node_or_null("/root/AIPlayer")
	return ai_player_node != null and ai_player_node.is_ai_player(GameState.get_active_player())

## True while a tutorial lesson is walking the player through a turn.
##
## The confirm exists to catch an UNINTENDED phase end. Inside a lesson the
## player has just been told, in as many words, to press this button — the press
## is the instruction, not a slip — and the lesson's own text ("Hit da big red
## button…") does not account for an extra prompt in front of it. The tutorials
## that DO have a dialog in the way say so in their script; this one would be
## an unannounced step that stalls the lesson.
func _tutorial_is_running() -> bool:
	var tm = get_node_or_null("/root/TutorialManager")
	return tm != null and bool(tm.active)

func _on_phase_end_confirmed() -> void:
	if phase_action_button and phase_action_button.visible and not phase_action_button.disabled:
		# Let the replayed press through the confirm gate — it IS the answer.
		_phase_end_confirm_answered = true
		phase_action_button.emit_signal("pressed")
		# Belt and braces: if the press bailed out early (multiplayer turn check,
		# a phase that changed underneath the open dialog) the flag never got
		# consumed, and a stale true would let the NEXT press skip its confirm.
		_phase_end_confirm_answered = false

func _input(event: InputEvent) -> void:
	# Pad Menu/Start button (M1): the phase action ("End X Phase") behind a
	# confirm dialog, so a stray press can't skip half a turn. The dialog gets
	# pad focus from InputDeviceManager's watcher: A confirms, B cancels.
	# M2: in the shooting phase with an armed shooter + assignments, Start
	# means "Confirm Targets" instead (PRP §4.3 — context-dependent Menu).
	if event.is_action_pressed("pad_phase_action"):
		# A full-screen modal in the "pad_native_nav_modal" group (Save/Load
		# dialog, the 11e Allocate Attacks / roll-saves overlay, the settings
		# menu) owns the pad until dismissed — Start must NOT confirm targets /
		# end the phase / pop the phase-confirm underneath it. Those modals
		# drive themselves with native ui_* focus navigation and their own
		# buttons; Start has no meaning while one is up. (The View button —
		# pad_menu_action — is deliberately NOT guarded so the pause cascade
		# stays reachable as the escape hatch.)
		if _pad_native_nav_modal_open():
			get_viewport().set_input_as_handled()
			return
		if (current_phase == GameStateData.Phase.MOVEMENT or current_phase == GameStateData.Phase.CHARGE) \
				and PadRouter \
				and PadRouter.has_method("confirm_from_carry") and PadRouter.confirm_from_carry():
			# A model is in hand (mid-carry): place it and confirm the unit's
			# move / charge via PadRouter, instead of confirming underneath the
			# live carry and stranding the still-held cursor. State-checked here
			# (not just consumed in PadRouter._input) so it works regardless of
			# _input order.
			_refresh_pad_start_meaning()
			get_viewport().set_input_as_handled()
			return
		if current_phase == GameStateData.Phase.FIGHT and fight_controller \
				and is_instance_valid(fight_controller) \
				and fight_controller.has_method("pad_end_step") \
				and fight_controller.pad_end_step():
			# 11e Fight phase: while a global step is running — Pile In (12.02) at
			# the top of the phase, Consolidate (12.07) at the end — ☰ presses THAT
			# step section's own "End Pile In" / "End Consolidation" button on the
			# right panel, the same button the mouse clicks. Reported trap: the hint
			# bar's ☰ chip read the generic "End Phase" during the Pile In step, so
			# ☰ looked like it would end the whole Fight phase (it never did —
			# END_FIGHT there only ends that half — but the promise on screen said
			# otherwise, and the pad advertised no "End Pile In" at all).
			# pad_end_step() returns false whenever no step section is interactive
			# (mid-move, AI half, MP waiting note), so ☰ then falls through to the
			# normal phase-action confirm below.
			_refresh_pad_start_meaning()
			get_viewport().set_input_as_handled()
			return
		if current_phase == GameStateData.Phase.SHOOTING and shooting_controller \
				and is_instance_valid(shooting_controller) \
				and str(shooting_controller.active_shooter_id) != "" \
				and not shooting_controller.weapon_assignments.is_empty():
			shooting_controller._on_confirm_pressed()
		elif _pad_placement_active() \
				and deployment_controller.get_placed_count() >= deployment_controller.get_total_model_count():
			# DEPLOY-CYCLE: with every model of the unit placed, Start means
			# "Confirm this unit" (same context-dependent Menu the shooting
			# phase uses) — no button focus or cursor trip needed. Applies to
			# deployment, reinforcement arrivals and scout-reserves set-up.
			_on_confirm_pressed()
		elif current_phase == GameStateData.Phase.CHARGE and charge_controller \
				and is_instance_valid(charge_controller) \
				and charge_controller.has_method("pad_primary_action") \
				and charge_controller.pad_primary_action():
			# Charge: Start walks the flow forward — Declare Charge with
			# targets selected, Roll 2D6 once declared. Falls through to the
			# End-Phase confirm when neither applies.
			pass
		elif current_phase == GameStateData.Phase.MOVEMENT and movement_controller \
				and is_instance_valid(movement_controller) \
				and movement_controller.has_method("pad_confirm_move") \
				and movement_controller.pad_confirm_move():
			# Movement: Start confirms the active unit's in-progress move (staged
			# models) — the same context-dependent Menu shooting/deployment use.
			# Falls through to the End-Phase confirm when no move is pending.
			pass
		elif phase_action_button and phase_action_button.visible and not phase_action_button.disabled:
			_show_phase_end_confirm()
		_refresh_pad_start_meaning()
		get_viewport().set_input_as_handled()
		return

	# Pad View/Select button (pad_menu_action): the controller's "Escape". Start
	# is already End-Phase, so without this the pad had NO way to reach the
	# pause/settings menu — where Save/Load and Return to Main Menu (the exit-the-
	# game path) live. Opens that menu, or closes the top open overlay, mirroring
	# the ESC cascade below (minus the shooting defer, which is Shooting/keyboard-
	# specific). B/ui_cancel still closes the menu once open; this button toggles it.
	if event.is_action_pressed("pad_menu_action"):
		_run_pause_menu_cascade(false)
		get_viewport().set_input_as_handled()
		return

	# ESC key handling — highest priority: opens settings menu (or closes overlays first)
	# Use direct keycode check for reliability (is_action_pressed can miss with physical_keycode-only mappings)
	if event is InputEventKey and event.pressed and not event.echo and event.keycode == KEY_ESCAPE:
		print("Main: Escape key pressed")
		# Board-examine mode owns Escape first: the player is mid-decision with
		# the stratagem window parked, so Escape means "I'm done looking", not
		# "open the pause menu".
		if _board_examine_active:
			_on_board_examine_return_pressed()
			get_viewport().set_input_as_handled()
			return
		# Shared with the pad View/Select button — see _run_pause_menu_cascade.
		# Returns false only for the shooting defer (leave the event for
		# ShootingController); every other branch handles and consumes it.
		if _run_pause_menu_cascade(true):
			get_viewport().set_input_as_handled()
		return

	# History browser: while viewing a past step, none of Main's own game-input
	# handlers (board clicks, hotkeys, right-click menu) should run. We deliberately
	# do NOT mark the event handled, so GUI input still flows to the game-log panel
	# (to pick another step) and the overlay's Exit button. Camera pan/zoom lives in
	# _process and keeps working so the player can look around the historical board.
	if _history_view_active:
		return

	# MA-41: Skip all non-Escape keyboard input when a text input field has focus
	# (e.g., typing a save name in SaveLoadDialog should not trigger game hotkeys)
	if event is InputEventKey and _is_text_input_focused():
		return

	# Release Control focus on arrow / WASD presses so HUD buttons don't
	# swallow camera-pan keys for focus navigation. Text inputs are exempt
	# (handled by the early return above).
	if event is InputEventKey and event.pressed and not event.echo:
		match event.keycode:
			KEY_UP, KEY_DOWN, KEY_LEFT, KEY_RIGHT, KEY_W, KEY_A, KEY_S, KEY_D:
				var focused = get_viewport().gui_get_focus_owner()
				if focused != null:
					focused.release_focus()

	# Measuring tape (click-to-measure): while the tool is armed, board clicks
	# place the line's endpoints instead of interacting with units. Handled here,
	# before any phase/selection click logic, so nothing else consumes the click.
	if MeasuringTapeManager and MeasuringTapeManager.measure_mode_active \
			and event is InputEventMouseButton and event.pressed:
		if event.button_index == MOUSE_BUTTON_LEFT:
			# Ignore clicks over the HUD panels so buttons stay usable.
			if not _is_point_over_hud(event.position):
				var mt_world_pos = screen_to_world_position(event.position)
				MeasuringTapeManager.handle_measure_click(mt_world_pos)
				get_viewport().set_input_as_handled()
				return
		elif event.button_index == MOUSE_BUTTON_RIGHT:
			# Right-click cancels the current line, or exits the tool.
			MeasuringTapeManager.cancel_or_exit()
			_update_measure_mode_hint()
			get_viewport().set_input_as_handled()
			return

	# Handle mouse clicks for scout move placement (ScoutMovesPhase)
	if event is InputEventMouseButton and event.pressed and event.button_index == MOUSE_BUTTON_LEFT:
		if current_phase == GameStateData.Phase.SCOUT_MOVES and _current_scout_unit_id != "":
			var ui_rect = get_viewport().get_visible_rect()
			var right_hud_rect = Rect2(ui_rect.size.x - 400, 0, 400, ui_rect.size.y)
			var bottom_hud_rect = Rect2(0, ui_rect.size.y - 100, ui_rect.size.x, 100)

			if not right_hud_rect.has_point(event.position) and not bottom_hud_rect.has_point(event.position):
				var world_pos = screen_to_world_position(event.position)
				_handle_scout_move_click(world_pos)
				get_viewport().set_input_as_handled()
				return

	# Right-click context menu for unit color/label editing (letter mode)
	if event is InputEventMouseButton and event.pressed and event.button_index == MOUSE_BUTTON_RIGHT:
		_handle_right_click(event)

	# Army panel toggle (rebindable: toggle_army_panel, default U)
	if event is InputEventKey and event.pressed and KeybindingManager.matches_action(event, "toggle_army_panel"):
		_toggle_army_panel()
		get_viewport().set_input_as_handled()
		return

	# Reserves detail panel (rebindable: toggle_reserves_panel, default P)
	if event is InputEventKey and event.pressed and KeybindingManager.matches_action(event, "toggle_reserves_panel"):
		toggle_reserves_panel()
		get_viewport().set_input_as_handled()
		return

	# Off-board reserves tray (rebindable: toggle_reserves_tray, unbound by default)
	if event is InputEventKey and event.pressed and KeybindingManager.matches_action(event, "toggle_reserves_tray"):
		toggle_reserves_tray()
		get_viewport().set_input_as_handled()
		return

	# AI suggestion hint (default KEY_K, rebindable) — only when the button is
	# available, i.e. a human-vs-AI game. Registered in KeybindingManager so it
	# never collides with H (Toggle Mathhammer) and shows in the shortcut overlay.
	if event is InputEventKey and event.pressed and not event.echo and KeybindingManager.matches_action(event, "ai_suggestion"):
		if _ai_suggestion_button and _ai_suggestion_button.visible:
			_on_ai_suggestion_pressed()
			get_viewport().set_input_as_handled()
			return

	# T-095/T-110: Hotkey help overlay (rebindable: hotkey_help, default Shift+/).
	# KEY_QUESTION kept as a fallback for layouts that emit '?' as its own keycode.
	if event is InputEventKey and event.pressed and not event.echo and (KeybindingManager.matches_action(event, "hotkey_help") or event.keycode == KEY_QUESTION):
		_toggle_hotkey_help_overlay()
		get_viewport().set_input_as_handled()
		return

	# Aura rings toggle (rebindable: toggle_aura_rings, default A)
	if event is InputEventKey and event.pressed and not event.echo and KeybindingManager.matches_action(event, "toggle_aura_rings"):
		_toggle_aura_rings()
		get_viewport().set_input_as_handled()
		return

	# T-109: Grid overlay toggle (rebindable: toggle_grid_overlay, default G)
	if event is InputEventKey and event.pressed and not event.echo and KeybindingManager.matches_action(event, "toggle_grid_overlay"):
		_toggle_grid_overlay()
		get_viewport().set_input_as_handled()
		return

	# T-099: VP timeline panel toggle (rebindable: toggle_vp_timeline, default V)
	if event is InputEventKey and event.pressed and not event.echo and KeybindingManager.matches_action(event, "toggle_vp_timeline"):
		_toggle_vp_timeline_panel()
		get_viewport().set_input_as_handled()
		return

	# T13: fit-to-board camera keybind (rebindable: fit_view_board, default F).
	# Glides (animate = true) rather than cutting, so the player keeps track of
	# where they were looking. F used to be shared with focus_p2_zone, which is
	# polled every frame in _process and snapped the view onto Player 2's zone
	# for as long as F was down — so a real F press never showed the board.
	# focus_p2_zone is unbound by default now (KeybindingManager).
	if event is InputEventKey and event.pressed and not event.echo and KeybindingManager.matches_action(event, "fit_view_board"):
		fit_view_to_board(true)
		get_viewport().set_input_as_handled()
		return

	# T14: fit-to-selection camera keybind (rebindable: fit_view_selection,
	# default Shift+F). Frames the selected unit (the current phase's controller
	# selection, see _selected_unit_id_or_empty) in the board view rect and
	# glides there like F does, so the player sees where the camera went.
	# With nothing selected the camera stays put.
	if event is InputEventKey and event.pressed and not event.echo and KeybindingManager.matches_action(event, "fit_view_selection"):
		var sel_id := _selected_unit_id_or_empty()
		if sel_id != "":
			fit_view_to_selection(sel_id, true)
		else:
			DebugLogger.info("T14 Shift+F: no unit selected, camera unchanged", {"phase": current_phase})
		get_viewport().set_input_as_handled()
		return

	# Measuring tape: toggle click-to-measure mode (rebindable: measuring_tape,
	# default T).
	if event is InputEventKey and event.pressed and not event.echo and KeybindingManager.matches_action(event, "measuring_tape"):
		MeasuringTapeManager.toggle_measure_mode()
		_update_measure_mode_hint()
		get_viewport().set_input_as_handled()
		return

	# T31: ruler tool (rebindable: ruler_tool, default R). Shift = private line; ESC exits.
	# Match the bound key while ignoring Shift so Shift can select the private variant.
	if event is InputEventKey and event.pressed and not event.echo and not event.ctrl_pressed and not event.meta_pressed:
		var _ruler_key: int = KeybindingManager.get_binding("ruler_tool").get("key", 0)
		if _ruler_key != 0 and event.keycode == _ruler_key:
			var ruler = get_node_or_null("BoardRoot/RulerTool")
			if ruler != null:
				ruler.set_active(true)
				ruler.is_private = event.shift_pressed
				get_viewport().set_input_as_handled()
				return

	# T10: threat overlay held key (rebindable: threat_overlay, default Tab).
	# Press -> on, release -> off. ThreatOverlay.handle_key_event() owns the
	# rules: key repeat is consumed (held Tab must not also walk GUI focus),
	# the release counts whatever modifiers are down by then, and a
	# Shooting-phase tap that ShootingController handed over (Tab is "cycle
	# shooter" there too) resolves on this key-up.
	if event is InputEventKey:
		var to = get_node_or_null("BoardRoot/ThreatOverlay")
		if to != null and to.handle_key_event(event):
			get_viewport().set_input_as_handled()
			return

	# T39: datasheet modal (rebindable: datasheet_modal, default I) opens for the
	# selected unit — in EVERY phase, not just Movement/Charge (see
	# _selected_unit_id_or_empty). Pressing it again while the card is up closes
	# it, so the key is a toggle rather than a one-way door.
	# Falls back to whatever token the cursor is over when nothing is selected,
	# which is the only way to read an ENEMY datasheet (enemies are never
	# "selected") and matches what players instinctively try: hover, press I.
	if event is InputEventKey and event.pressed and not event.echo and KeybindingManager.matches_action(event, "datasheet_modal"):
		var ds = get_node_or_null("DatasheetModal")
		if ds != null:
			if ds.visible:
				ds.close()
				get_viewport().set_input_as_handled()
				return
			var sel_id := _selected_unit_id_or_empty()
			if sel_id == "":
				sel_id = _hovered_unit_id_or_empty()
			if sel_id != "":
				ds.open_for(sel_id)
				get_viewport().set_input_as_handled()
				return
			print("Main: datasheet key pressed with no unit selected or hovered — nothing to show")

	# Shared ESC: dismiss ruler tool first, then close datasheet modal.
	if event is InputEventKey and event.pressed and not event.echo and event.keycode == KEY_ESCAPE:
		var ruler2 = get_node_or_null("BoardRoot/RulerTool")
		if ruler2 != null and ruler2.active:
			ruler2.set_active(false)
			get_viewport().set_input_as_handled()
			return
		var ds2 = get_node_or_null("DatasheetModal")
		if ds2 != null and ds2.visible:
			ds2.close()
			get_viewport().set_input_as_handled()
			return

	# Game-log note box (rebindable: focus_log_note, default C) — puts the caret in
	# the note field at the bottom of the game log. Escape leaves the field again
	# (see the top of _run_pause_menu_cascade). Falls through when the log panel is
	# hidden or showing the Dice Log tab, so the key isn't silently eaten.
	if event is InputEventKey and event.pressed and not event.echo and KeybindingManager.matches_action(event, "focus_log_note"):
		if game_log_panel and is_instance_valid(game_log_panel) \
				and game_log_panel.has_method("focus_note_input") \
				and game_log_panel.focus_note_input():
			get_viewport().set_input_as_handled()
			return

	# T-103: Weapon range comparison panel (rebindable: weapon_range_panel, default W)
	if event is InputEventKey and event.pressed and not event.echo and KeybindingManager.matches_action(event, "weapon_range_panel"):
		_toggle_weapon_range_comparison_panel()
		get_viewport().set_input_as_handled()
		return

	# T-023: stratagem panel toggle (rebindable: toggle_stratagem_panel, default S; skip when text input focused)
	if event is InputEventKey and event.pressed and not event.echo and KeybindingManager.matches_action(event, "toggle_stratagem_panel"):
		_toggle_stratagem_panel()
		get_viewport().set_input_as_handled()
		return

	# Visual style toggle (rebindable: toggle_visual_style, default 8; letter <-> enhanced)
	if event is InputEventKey and event.pressed and KeybindingManager.matches_action(event, "toggle_visual_style"):
		_toggle_visual_style()
		get_viewport().set_input_as_handled()
		return

	# Debug mode toggle (rebindable: toggle_debug_mode, default 9).
	# Dev builds only: it grants unrestricted model movement for any army in
	# any phase — a cheat in a shipped player build.
	if event is InputEventKey and event.pressed and KeybindingManager.matches_action(event, "toggle_debug_mode"):
		if not OS.is_debug_build():
			return
		print("Debug mode key (9) pressed!")
		DebugManager.toggle_debug_mode()
		get_viewport().set_input_as_handled()
		return

	# Vision map panel (rebindable: los_vision_map, default Shift+L — the
	# toggle sibling of held-L). Checked BEFORE the los_debug block: that
	# block's release branch deliberately ignores modifiers, so it would
	# swallow the Shift+L release; the press is what toggles here.
	if event is InputEventKey and event.pressed and not event.echo \
			and KeybindingManager.matches_action(event, "los_vision_map"):
		_toggle_vision_map_panel()
		get_viewport().set_input_as_handled()
		return

	# T32: LoS debug — held-key power-user mode (rebindable: los_debug, default L).
	# 2026-07-12: shows the sight-line overview in every phase (see
	# LoSDebugVisual.show_overview). On PRESS we require an exact modifier match
	# (so Ctrl+L = load, etc. are not ours); on RELEASE we ignore modifiers so the
	# held overlay can't get stuck ON when a modifier happens to be down at release.
	if event is InputEventKey and not event.echo:
		var _los_key: int = KeybindingManager.get_binding("los_debug").get("key", 0)
		if _los_key != 0 and event.keycode == _los_key \
				and (not event.pressed or KeybindingManager.matches_action(event, "los_debug")):
			var want_on: bool = event.pressed
			if want_on != los_debug_active:
				_toggle_los_debug()
				los_debug_active = want_on
			get_viewport().set_input_as_handled()
			return

	# Cursor-LoS probe (rebindable: los_check, default X — "X marks the spot"):
	# every model that can see the mouse position gets a gold sight line +
	# highlight ring (LineOfSightManager + LineOfSightVisual). The tool used to
	# listen for V, then G, in _unhandled_input and both keys were captured
	# first by other toggles (VP timeline / tactical grid) — Main drives it
	# directly so a panel binding can't shadow it again. Same held-key modifier
	# rules as los_debug above.
	if event is InputEventKey and not event.echo:
		var _probe_key: int = KeybindingManager.get_binding("los_check").get("key", 0)
		if _probe_key != 0 and event.keycode == _probe_key \
				and (not event.pressed or KeybindingManager.matches_action(event, "los_check")):
			var cursor_los_mgr = get_node_or_null("/root/LineOfSightManager")
			if cursor_los_mgr != null:
				if event.pressed:
					cursor_los_mgr.start_los_calculation()
				else:
					cursor_los_mgr.end_los_calculation()
				get_viewport().set_input_as_handled()
				return

	# Objective control check debug (rebindable: objective_check, default O).
	# Console-only diagnostic output — dev builds only.
	if event is InputEventKey and event.pressed and KeybindingManager.matches_action(event, "objective_check") and OS.is_debug_build():
		print("\n=== MANUAL OBJECTIVE CONTROL CHECK (O key pressed) ===")
		if MissionManager:
			MissionManager.check_all_objectives()
			var control_summary = MissionManager.get_objective_control_summary()
			print("Control Summary:")
			print("  Player 1 controlled: %d" % control_summary.player1_controlled)
			print("  Player 2 controlled: %d" % control_summary.player2_controlled)
			print("  Contested: %d" % control_summary.contested)
			print("\nObjective Status:")
			for obj_id in control_summary.objectives:
				var controller = control_summary.objectives[obj_id]
				var control_text = "Contested"
				if controller == 1:
					control_text = "Player 1"
				elif controller == 2:
					control_text = "Player 2"
				print("  %s: %s" % [obj_id, control_text])
		else:
			print("MissionManager not available!")
		print("=== END OBJECTIVE CONTROL CHECK ===\n")
		get_viewport().set_input_as_handled()
		return
	
	# P3-54: Keyboard shortcut reference overlay toggle — '?' (Shift+/) during deployment
	if event is InputEventKey and event.pressed and KeybindingManager.matches_action(event, "shortcut_overlay"):
		if current_phase == GameStateData.Phase.DEPLOYMENT and _keyboard_shortcut_overlay:
			_keyboard_shortcut_overlay.toggle()
			get_viewport().set_input_as_handled()
			return

	# T7-36: AI speed control — comma/period to adjust, slash to cycle, Space to continue step-by-step
	if event is InputEventKey and event.pressed:
		var ai_player = get_node_or_null("/root/AIPlayer")
		if ai_player and ai_player.enabled:
			# T7-36: Space key continues step-by-step mode
			if KeybindingManager.matches_action(event, "ai_step_continue") and ai_player.is_step_by_step_paused():
				ai_player.step_by_step_continue()
				_hide_step_continue_button()
				get_viewport().set_input_as_handled()
				return

			# T7-55: Spectator speed control (AI vs AI mode)
			if _is_spectator_mode:
				if KeybindingManager.matches_action(event, "ai_speed_decrease"):
					var idx = ai_player._spectator_speed_index
					if idx > 0:
						ai_player.set_spectator_speed_index(idx - 1)
					get_viewport().set_input_as_handled()
					return
				elif KeybindingManager.matches_action(event, "ai_speed_increase"):
					var idx = ai_player._spectator_speed_index
					if idx < ai_player.SPECTATOR_SPEED_PRESETS.size() - 1:
						ai_player.set_spectator_speed_index(idx + 1)
					get_viewport().set_input_as_handled()
					return
				elif KeybindingManager.matches_action(event, "ai_speed_cycle"):
					ai_player.cycle_spectator_speed()
					get_viewport().set_input_as_handled()
					return
			else:
				# T7-36: Non-spectator AI speed control — comma/period/slash
				if KeybindingManager.matches_action(event, "ai_speed_decrease"):
					var preset = ai_player.get_ai_speed_preset()
					if preset > 0:
						ai_player.set_ai_speed_preset(preset - 1)
					get_viewport().set_input_as_handled()
					return
				elif KeybindingManager.matches_action(event, "ai_speed_increase"):
					var preset = ai_player.get_ai_speed_preset()
					if preset < ai_player.AISpeedPreset.STEP_BY_STEP:
						ai_player.set_ai_speed_preset(preset + 1)
					get_viewport().set_input_as_handled()
					return
				elif KeybindingManager.matches_action(event, "ai_speed_cycle"):
					ai_player.cycle_ai_speed()
					get_viewport().set_input_as_handled()
					return

	# T7-56: AI Turn Replay panel toggle — 'r' key
	if event is InputEventKey and event.pressed and KeybindingManager.matches_action(event, "toggle_replay_panel"):
		_toggle_ai_turn_replay_panel()
		get_viewport().set_input_as_handled()
		return

	# Secondary Missions panel toggle — 'm' key
	if event is InputEventKey and event.pressed and KeybindingManager.matches_action(event, "toggle_missions_panel"):
		_toggle_secondary_mission_panel()
		get_viewport().set_input_as_handled()
		return

	# Dev tools toggle (rebindable: toggle_dev_tools, default Shift+D)
	if event is InputEventKey and event.pressed and KeybindingManager.matches_action(event, "toggle_dev_tools"):
		_toggle_dev_tools()
		get_viewport().set_input_as_handled()
		return

	# Board rotation - 'v' to rotate 90° clockwise
	if event is InputEventKey and event.pressed and KeybindingManager.matches_action(event, "rotate_board"):
		rotate_board_view(PI / 2.0)
		get_viewport().set_input_as_handled()
		return

	# Deployment zone toggle - 'z' to show/hide deployment zones
	if event is InputEventKey and event.pressed and KeybindingManager.matches_action(event, "toggle_deploy_zones"):
		_toggle_deployment_zones()
		get_viewport().set_input_as_handled()
		return

	# Terrain toggle - 'g' to show/hide terrain
	if event is InputEventKey and event.pressed and KeybindingManager.matches_action(event, "toggle_terrain"):
		TerrainManager.toggle_terrain_visibility()
		print("Terrain visibility toggled: ", TerrainManager.terrain_visible)
		get_viewport().set_input_as_handled()
		return

	# Mathhammer panel toggle - 'h' to show/hide mathhammer
	if event is InputEventKey and event.pressed and KeybindingManager.matches_action(event, "toggle_mathhammer"):
		_on_left_panel_toggle_pressed()
		get_viewport().set_input_as_handled()
		return

	# Unit labels toggle - 'n' to show/hide unit name labels underneath models
	if event is InputEventKey and event.pressed and KeybindingManager.matches_action(event, "toggle_unit_labels"):
		SettingsService.toggle_unit_labels()
		_force_redraw_all_tokens()
		print("Unit labels toggled: ", SettingsService.show_unit_labels)
		get_viewport().set_input_as_handled()
		return

	# Measuring Tape: clear all measurements with the clear key (default Y).
	# The toggle key and the click-to-place endpoints are handled earlier in
	# _input (see "Measuring tape" blocks above).
	if event is InputEventKey and event.pressed and KeybindingManager.matches_action(event, "clear_measurements"):
		MeasuringTapeManager.clear_all_measurements()
		print("All measurements cleared")
		get_viewport().set_input_as_handled()
		return

	# While the tool is armed and the start point is placed, track the cursor so
	# the preview line stretches to it live.
	if event is InputEventMouseMotion and MeasuringTapeManager.is_measuring:
		var world_pos = screen_to_world_position(event.position)
		MeasuringTapeManager.update_measurement(world_pos)

	# Board token hover tooltip
	if event is InputEventMouseMotion:
		_check_token_hover(event.position)

	# Don't process other input while dialog is open
	if save_load_dialog and save_load_dialog.visible:
		return
	
	# Quick save/load via KeybindingManager
	if event is InputEventKey and event.pressed and KeybindingManager.matches_action(event, "quick_save"):
		print("[KeybindingManager] Quick save key detected")
		_perform_quick_save()
		get_viewport().set_input_as_handled()
		return

	if event is InputEventKey and event.pressed and KeybindingManager.matches_action(event, "quick_load"):
		print("[KeybindingManager] Quick load key detected")
		_perform_quick_load()
		get_viewport().set_input_as_handled()
		return

	# SAVE-16: Save slot shortcuts (Ctrl+1..5 to save, Shift+1..5 to load)
	if event is InputEventKey and event.pressed:
		for slot in range(1, SaveLoadManager.MAX_SAVE_SLOTS + 1):
			if KeybindingManager.matches_action(event, "save_slot_%d" % slot):
				print("[KeybindingManager] Save to slot %d detected" % slot)
				_perform_slot_save(slot)
				get_viewport().set_input_as_handled()
				return
			if KeybindingManager.matches_action(event, "load_slot_%d" % slot):
				print("[KeybindingManager] Load from slot %d detected" % slot)
				_perform_slot_load(slot)
				get_viewport().set_input_as_handled()
				return

	# Handle quick save/load
	if event.is_action_pressed("quick_save"):
		print("quick_save action detected!")
		_perform_quick_save()
		get_viewport().set_input_as_handled()
		return
		
	if event.is_action_pressed("quick_load"):
		_perform_quick_load()
		get_viewport().set_input_as_handled()
		return
	
	# Scout phase model dragging
	if current_phase == GameStateData.Phase.SCOUT and _scout_active_unit_id != "":
		if event is InputEventMouseButton and event.button_index == MOUSE_BUTTON_LEFT:
			if event.pressed:
				_scout_handle_mouse_press(event.position)
			else:
				_scout_handle_mouse_release(event.position)
		elif event is InputEventMouseMotion and _scout_dragging_model:
			_scout_handle_mouse_motion(event.position)

	# Handle mouse clicks for placement - but only consume if we actually place something
	if event is InputEventMouseButton and event.pressed and event.button_index == MOUSE_BUTTON_LEFT:
		if deployment_controller and deployment_controller.is_placing():
			# Check if click is on the board area (not on UI)
			var ui_rect = get_viewport().get_visible_rect()
			var right_hud_rect = Rect2(ui_rect.size.x - 400, 0, 400, ui_rect.size.y)  # Right HUD area
			var bottom_hud_rect = Rect2(0, ui_rect.size.y - 100, ui_rect.size.x, 100)  # Bottom HUD area

			if not right_hud_rect.has_point(event.position) and not bottom_hud_rect.has_point(event.position):
				# DeploymentController now handles formation vs single placement internally
				# via its _unhandled_input, so we don't need to call anything here
				pass  # Let DeploymentController handle it

func screen_to_world_position(screen_pos: Vector2) -> Vector2:
	# Convert screen position to world position using our transform
	var board_transform = $BoardRoot.transform
	return board_transform.affine_inverse() * screen_pos

func world_to_screen_position(world_pos: Vector2) -> Vector2:
	# Inverse of screen_to_world_position: project a board/world point to the
	# screen using the live BoardRoot transform (camera pan/zoom). Used by the
	# scenario runner's click_board_at to warp the cursor to a board position.
	return $BoardRoot.transform * world_pos

# P0 Steam Deck magnetism: the nearest on-screen model token to `from_screen`
# within `radius` px (screen space), or Vector2.INF when none — the snap-assist
# target for the pad virtual cursor (VirtualCursor._snap_assist). Gated off while
# a placement session is live: pulling a placement cursor toward existing tokens
# would fight the player positioning a new model beside them.
func nearest_pad_snap_screen_pos(from_screen: Vector2, radius: float) -> Vector2:
	if deployment_controller != null and is_instance_valid(deployment_controller) \
			and deployment_controller.has_method("is_placing") and deployment_controller.is_placing():
		return Vector2.INF
	if token_layer == null or not is_instance_valid(token_layer):
		return Vector2.INF
	var best := Vector2.INF
	var best_d := radius
	for child in token_layer.get_children():
		if not (child is Node2D) or not child.visible:
			continue
		var s: Vector2 = world_to_screen_position(child.position)
		var d := from_screen.distance_to(s)
		if d < best_d:
			best_d = d
			best = s
	return best

# Multiplicative zoom applied per mouse-wheel notch. Scroll up zooms in by this
# factor, scroll down by its reciprocal (so up-then-down returns to the same
# zoom).
const WHEEL_ZOOM_FACTOR := 1.15

## Touch (TouchInputAdapter): two-finger drag pans the board. `screen_delta`
## is the finger centroid's movement in viewport coordinates — the board
## follows the fingers, same math as the board-examine drag-pan.
func touch_pan(screen_delta: Vector2) -> void:
	view_offset -= screen_delta.rotated(-view_rotation) / view_zoom
	note_camera_pan_gesture(-screen_delta)
	update_view_transform()


## Touch (TouchInputAdapter): pinch zoom. `factor` is the finger-distance
## ratio since the last update (>1 spreads = zoom in), anchored on the pinch
## centre so the point between the fingers stays put.
func touch_zoom(factor: float, screen_anchor: Vector2) -> bool:
	note_camera_gesture("zoom_in" if factor > 1.0 else "zoom_out")
	if _zoom_about(view_zoom * factor, screen_anchor):
		update_view_transform()
		return true
	return false

func _unhandled_input(event: InputEvent) -> void:
	# Mouse-wheel zoom, anchored on the cursor (same math as the +/- keys via
	# _zoom_about). Handled in _unhandled_input so scrollable Controls get the
	# wheel first — but that alone is NOT enough to keep the wheel off the
	# menus: Godot only marks a wheel event handled when a Control actually
	# acts on it (a ScrollContainer at the end of its range, a button, a panel
	# background all let the notch fall through to _unhandled_input), which
	# made scrolling a menu also zoom the board underneath it.
	if not (event is InputEventMouseButton and event.pressed):
		return
	var mb := event as InputEventMouseButton
	if mb.button_index != MOUSE_BUTTON_WHEEL_UP and mb.button_index != MOUSE_BUTTON_WHEEL_DOWN:
		return
	# Zoom only when the cursor is over the bare board. gui_get_hovered_control
	# is null over the board (BoardRoot is a Node2D, not a Control); any visible
	# Control under the cursor — side panels, HUD bar, game log, dialogs —
	# means the wheel belongs to that UI, so leave the camera alone.
	if get_viewport().gui_get_hovered_control() != null:
		return
	# During deployment placement the wheel rotates the model being placed
	# (DeploymentController._unhandled_input); don't also zoom the board. That
	# controller only touches the wheel while is_placing(), so outside placement
	# this guard is inert and the wheel zooms normally.
	if deployment_controller and deployment_controller.has_method("is_placing") and deployment_controller.is_placing():
		return
	var factor: float = WHEEL_ZOOM_FACTOR if mb.button_index == MOUSE_BUTTON_WHEEL_UP else 1.0 / WHEEL_ZOOM_FACTOR
	note_camera_gesture("zoom_in" if mb.button_index == MOUSE_BUTTON_WHEEL_UP else "zoom_out")
	if _zoom_about(view_zoom * factor, get_viewport().get_mouse_position()):
		update_view_transform()
	# We acted on the scroll — stop it here so nothing else treats the same
	# notch as a second gesture.
	get_viewport().set_input_as_handled()

func _notification(what: int) -> void:
	# Focus-change hygiene for the camera. The stuck-KEY half lives in
	# KeybindingManager.flush_held_keys() (an autoload, so every held-key poll in
	# the game is covered); the drag-pan latch below is Main's own state, so it
	# has to be cleared here. A middle/right drag-pan that was in progress when
	# focus was taken never sees its button-up either, which left the view glued
	# to the mouse the moment the player came back and moved it.
	if what == NOTIFICATION_APPLICATION_FOCUS_OUT or what == NOTIFICATION_WM_WINDOW_FOCUS_OUT:
		if _board_examine_dragging:
			print("Main: focus lost mid drag-pan — clearing drag latch")
			_board_examine_dragging = false

func _process(delta: float) -> void:
	# Board model stats card: count down the hover dwell (see _tick_token_hover_dwell).
	_tick_token_hover_dwell(delta)

	# MA-41: Skip camera/view keyboard controls when a text input has focus
	var _text_focused = _is_text_input_focused()

	# View controls using BoardRoot transform
	var pan_speed = 800.0 * delta / view_zoom
	var view_changed = false

	# Build pan vector in screen space, then rotate to match board orientation
	var pan_dir = Vector2.ZERO
	if not _text_focused and KeybindingManager.is_action_pressed("camera_pan_up"):
		pan_dir.y -= 1.0
	if not _text_focused and KeybindingManager.is_action_pressed("camera_pan_down"):
		pan_dir.y += 1.0
	if not _text_focused and KeybindingManager.is_action_pressed("camera_pan_left"):
		pan_dir.x -= 1.0
	if not _text_focused and KeybindingManager.is_action_pressed("camera_pan_right"):
		pan_dir.x += 1.0
	if pan_dir != Vector2.ZERO:
		note_camera_pan_gesture(pan_dir)
		# Counter-rotate the pan direction so WASD always maps to screen directions
		view_offset += pan_dir.rotated(-view_rotation) * pan_speed
		view_changed = true

	# Zoom controls — anchored on the mouse cursor so the world point under the
	# cursor stays put while zooming (instead of the view drifting toward the
	# viewport's top-left corner).
	if not _text_focused and KeybindingManager.is_action_pressed("zoom_in"):
		note_camera_gesture("zoom_in")
		if _zoom_about(view_zoom * 1.03, get_viewport().get_mouse_position()):
			view_changed = true
	if not _text_focused and KeybindingManager.is_action_pressed("zoom_out"):
		note_camera_gesture("zoom_out")
		if _zoom_about(view_zoom * 0.97, get_viewport().get_mouse_position()):
			view_changed = true

	# Pad camera (M0 controller foundations): right stick pans, triggers zoom.
	# The pad_* actions are registered at runtime by InputDeviceManager.
	# NOT gated on _text_focused: sticks and triggers cannot insert text, and the
	# gate silently killed all pad camera control whenever focus landed on a text
	# field (e.g. the unit-list filter after a D-pad press) — the "loaded a save
	# and now nothing zooms" trap. The keyboard block above keeps its gate: WASD
	# there IS typing.
	if InputMap.has_action("pad_camera_left"):
		var pad_pan = Input.get_vector("pad_camera_left", "pad_camera_right", "pad_camera_up", "pad_camera_down")
		# Panel focus owns the right stick: while pad focus sits inside a HUD
		# scroll panel (e.g. the shooting panel once every gun is assigned and
		# it overflows), the stick scrolls THAT panel instead of panning the
		# camera behind it — the pad had no way to reach the panel's clipped
		# rows (Steam Deck T4 report). Checked before the Y-invert: camera
		# inversion is a camera preference, panel scroll follows the stick.
		if pad_pan != Vector2.ZERO and PadRouter.try_scroll_focused_panel(pad_pan.y * 900.0 * delta):
			pad_pan = Vector2.ZERO
		# P1 controller options: optional Y invert + camera sensitivity (Settings › Controls).
		if SettingsService.pad_invert_camera_y:
			pad_pan.y = -pad_pan.y
		if pad_pan != Vector2.ZERO:
			# Latched AFTER the invert-Y fix-up so the tick list matches the
			# direction the player sees the view travel, not the raw stick axis.
			note_camera_pan_gesture(pad_pan)
			view_offset += pad_pan.rotated(-view_rotation) * pan_speed * SettingsService.pad_camera_sensitivity
			view_changed = true
		# Latched per trigger rather than from the combined delta: squeezing both
		# triggers together cancels out to zero, but the player has still used both.
		if Input.get_action_strength("pad_zoom_in") > 0.0:
			note_camera_gesture("zoom_in")
		if Input.get_action_strength("pad_zoom_out") > 0.0:
			note_camera_gesture("zoom_out")
		var pad_zoom = Input.get_action_strength("pad_zoom_in") - Input.get_action_strength("pad_zoom_out")
		if pad_zoom != 0.0:
			# Same per-frame multiplicative step as the keyboard zoom above,
			# scaled by trigger pressure. A controller has no cursor, so anchor
			# the zoom on the viewport centre.
			var _vp_center = get_viewport().get_visible_rect().size / 2.0
			if _zoom_about(view_zoom * (1.0 + 0.03 * pad_zoom), _vp_center):
				view_changed = true

	# Focus commands
	if not _text_focused and KeybindingManager.is_action_pressed("focus_p2_zone"):
		focus_on_player2_zone()
		view_changed = true
	
	
	if view_changed:
		# A manual pan/zoom means the player grabbed the camera themselves —
		# abandon any in-flight LB/RB unit-switch glide so the two don't fight.
		_cam_glide_active = false
		update_view_transform()

	# Drive the LB/RB unit-switch camera glide (clamped-delta, hitch-proof — see
	# _update_cycle_camera_glide). No-op unless a glide is active.
	_update_cycle_camera_glide(delta)

	# T5-MP8: Update phase timer HUD and waiting overlay timer (runs every frame, labels only change on integer second)
	_update_phase_timer_hud()
	if waiting_overlay and waiting_overlay.visible and waiting_overlay_timer_label:
		var network_manager = get_node_or_null("/root/NetworkManager")
		if network_manager:
			var time_left = network_manager.get_turn_time_remaining()
			if time_left >= 0:
				var seconds = int(time_left)
				waiting_overlay_timer_label.text = "Turn timer: %d:%02d remaining" % [seconds / 60, seconds % 60]
				waiting_overlay_timer_label.visible = true
				# Color-code the timer text
				if seconds <= 15:
					waiting_overlay_timer_label.add_theme_color_override("font_color", Color(1.0, 0.3, 0.3))
				elif seconds <= 30:
					waiting_overlay_timer_label.add_theme_color_override("font_color", Color(1.0, 0.85, 0.2))
				else:
					waiting_overlay_timer_label.add_theme_color_override("font_color", _WhiteDwarfTheme.WH_GOLD)
			else:
				waiting_overlay_timer_label.visible = false

	# T7-20: Animate the AI thinking indicator dots
	_update_ai_thinking_dots(delta)

	# T7-52: Keep AI unit highlights synced with token positions
	if _ai_highlight_nodes.size() > 0:
		_update_ai_unit_highlight_positions()

func reset_camera() -> void:
	camera.position = Vector2(
		SettingsService.get_board_width_px() / 2,
		SettingsService.get_board_height_px() / 2
	)
	camera.zoom = Vector2(0.3, 0.3)
	view_rotation = 0.0
	print("Camera reset to position: ", camera.position, " zoom: ", camera.zoom)


# T32 test seam: synthesize KEY_L press/release. Returns los_debug_active
# after the event is processed.
func t32_synthesize_l(pressed: bool) -> bool:
	var ev := InputEventKey.new()
	ev.keycode = KEY_L
	ev.pressed = pressed
	_input(ev)
	return los_debug_active


# Cursor-LoS test seam: synthesize KEY_X press/release through _input (same
# pattern as t32_synthesize_l). Returns LineOfSightManager.is_calculating
# after processing so scenarios can assert the probe engaged/disengaged.
func synthesize_x_cursor_los(pressed: bool) -> bool:
	var ev := InputEventKey.new()
	ev.keycode = KEY_X
	ev.pressed = pressed
	_input(ev)
	var mgr = get_node_or_null("/root/LineOfSightManager")
	return mgr != null and mgr.is_calculating


# T13 test seam: synthesize the F key press and route it through _input,
# bypassing the host input pipeline. It also bypasses Input's held-key state,
# which is exactly how it hid the focus_p2_zone hijack (that poll reads
# Input.is_key_pressed in _process), so the T13 scenario now presses the real
# key with simulate_key instead. Kept as the documented example in
# tests/scenarios/visual/_schema.md.
func t13_synthesize_f_press() -> String:
	var ev := InputEventKey.new()
	ev.keycode = KEY_F
	ev.pressed = true
	_input(ev)
	return last_camera_fit_action


# T14 test seam: synthesize Shift+F through _input. Same pattern and the same
# caveat as t13_synthesize_f_press: it bypasses the OS input pipeline, so the
# T14 scenario presses the real Shift and F keys with simulate_key instead.
func t14_synthesize_shift_f_press() -> String:
	var ev := InputEventKey.new()
	ev.keycode = KEY_F
	ev.shift_pressed = true
	ev.pressed = true
	_input(ev)
	return last_camera_fit_action


# T22: fit the camera to the union of bounding boxes for the given unit
# ids. Sets last_camera_fit_action = "decision". Called by side panel
# openers (T06/T20/T21) so the board stays centered on the relevant
# tokens while the decision dialog is up.
func fit_view_to_decision(unit_ids: Array) -> bool:
	if unit_ids.is_empty():
		return false
	var gs = get_node_or_null("/root/GameState")
	if gs == null:
		return false
	var min_pt := Vector2(INF, INF)
	var max_pt := Vector2(-INF, -INF)
	var any: bool = false
	for uid in unit_ids:
		var u = gs.get_unit(str(uid))
		if typeof(u) != TYPE_DICTIONARY:
			continue
		for m in u.get("models", []):
			if typeof(m) != TYPE_DICTIONARY:
				continue
			var pos = m.get("position", null)
			var p: Vector2 = Vector2.ZERO
			if typeof(pos) == TYPE_VECTOR2:
				p = pos
			elif typeof(pos) == TYPE_DICTIONARY and pos.has("x") and pos.has("y"):
				p = Vector2(float(pos.x), float(pos.y))
			else:
				continue
			min_pt = Vector2(min(min_pt.x, p.x), min(min_pt.y, p.y))
			max_pt = Vector2(max(max_pt.x, p.x), max(max_pt.y, p.y))
			any = true
	if not any:
		return false
	const PAD_PX := 250.0
	const MAX_ZOOM := 1.0
	var box_w: float = max(max_pt.x - min_pt.x, 1.0)
	var box_h: float = max(max_pt.y - min_pt.y, 1.0)
	var vp_size: Vector2 = get_viewport().get_visible_rect().size
	var zx: float = vp_size.x / (box_w + PAD_PX * 2.0)
	var zy: float = vp_size.y / (box_h + PAD_PX * 2.0)
	var z: float = min(min(zx, zy), MAX_ZOOM)
	var center := (min_pt + max_pt) * 0.5
	camera.position = center
	camera.zoom = Vector2(z, z)
	view_zoom = z
	view_offset = center - vp_size / (2.0 * z)
	last_camera_fit_action = "decision"
	update_view_transform()
	return true


# CAMERA-PAN-TRANSPORT: an embarked unit has no independent presence on the
# board — its models are tucked inside the transport with stale/absent
# positions — so framing the passenger's own models would center on nothing
# useful. Resolve an embarked unit to the transport it rides in so selecting a
# passenger frames the transport that physically holds it. Returns the original
# unit dict when it is not embarked (or the transport can't be resolved).
func _resolve_board_presence_unit(unit: Dictionary) -> Dictionary:
	var embarked_in = unit.get("embarked_in", null)
	if embarked_in == null or str(embarked_in) == "":
		return unit
	var transport = GameState.get_unit(str(embarked_in))
	if typeof(transport) == TYPE_DICTIONARY and transport.has("models"):
		return transport
	return unit

# T14: zoom + centre the camera on a unit — the bounding box of all its alive
# models, bases included — inside the part of the window the board can be seen
# in (get_board_view_rect: the viewport minus the HUD, the same area the F fit
# uses). The box's centre lands on the middle of that area, with 5" of the
# surrounding table kept in view on the tighter axis and the zoom capped at
# 1.2x (BoardFit.fit_box), so nearby units stay in frame and the selection
# itself is never cropped by the HUD. Returns true on success, false if the
# unit can't be resolved or has no models on the table. Sets
# last_camera_fit_action = "selection" on success.
#
# animate = false (the default, for scripted callers that frame and then click
# or project the same frame, e.g. the roster strip) cuts straight there.
# animate = true (Shift+F, the pad's LB/RB cycle from the overview, the embark
# pan) glides there on the clamped-delta camera glide, the unit sliding
# straight for the middle while the zoom changes at an even rate
# (BoardFit.point_glide_sample). The Camera2D mirror follows every frame and
# ends on the box centre.
# CAMERA-PAN-TRANSPORT: when the selected unit is embarked, the framing target
# is redirected to its transport (see _resolve_board_presence_unit) so the
# camera pans to where the unit actually sits on the table.
func fit_view_to_selection(unit_id: String, animate: bool = false) -> bool:
	var fit: Dictionary = compute_selection_fit(unit_id)
	if fit.is_empty():
		DebugLogger.info("T14 fit_view_to_selection: nothing to frame", {"unit_id": unit_id})
		return false
	var z: float = float(fit["zoom"])
	var anchor: Vector2 = fit["anchor"]
	last_camera_fit_action = "selection"
	DebugLogger.info("T14 fit_view_to_selection", {
		"unit_id": unit_id,
		"framed_unit_id": str(fit["unit_id"]),
		"animate": animate,
		"box": str(fit["box"]),
		"center": str(fit["center"]),
		"zoom": z,
		"view_rect": str(fit["view_rect"]),
		"from_zoom": view_zoom,
		"from_offset": str(view_offset),
	})
	if animate:
		if _start_point_camera_glide(fit["focus"], z, anchor):
			return true
		# Already framed — nothing to glide; just keep the mirror in step.
		_sync_camera_node_to_view(anchor)
		return true
	_cam_glide_active = false
	view_zoom = z
	view_offset = fit["view_offset"]
	update_view_transform()
	_sync_camera_node_to_view(anchor)
	return true


# T14: the framing fit_view_to_selection(unit_id) would produce right now (see
# BoardFit.fit_box for the keys: zoom, center, focus, anchor, view_rect,
# view_offset, box), plus "unit_id": the unit actually framed (the transport
# for an embarked passenger). Empty when there is nothing on the table to frame.
func compute_selection_fit(unit_id: String) -> Dictionary:
	if unit_id == "":
		return {}
	var unit = GameState.get_unit(unit_id)
	if typeof(unit) != TYPE_DICTIONARY or not unit.has("models"):
		return {}
	# Embarked passenger -> frame its transport instead of its hidden models.
	unit = _resolve_board_presence_unit(unit)
	var placed: Array = _selection_models(unit)
	if (placed[0] as Array).is_empty():
		return {}
	# World-space bounding box of those models with their bases.
	var box: Rect2 = _BoardFit.footprint(placed[0], placed[1])
	var board_size := Vector2(float(SettingsService.get_board_width_px()), float(SettingsService.get_board_height_px()))
	var fit: Dictionary = _BoardFit.fit_box(get_board_view_rect(), box, board_size, view_rotation)
	fit["unit_id"] = str(unit.get("id", unit_id))
	return fit


# T14: [centres, radii] of a unit's alive, placed models: each model counts as
# a circle of Measurement.base_extent_px (the circumscribed radius, so an oval
# or rectangular base is inside it however it is turned). Dead models and
# models without a position (in reserves, embarked) do not count; both arrays
# are empty when nothing is on the table.
func _selection_models(unit: Dictionary) -> Array:
	var centres: Array = []
	var radii: Array = []
	for m in unit.get("models", []):
		if typeof(m) != TYPE_DICTIONARY or not m.get("alive", true):
			continue
		var pos = m.get("position", null)
		var p: Vector2
		if typeof(pos) == TYPE_VECTOR2:
			p = pos
		elif typeof(pos) == TYPE_DICTIONARY and pos.get("x") != null and pos.get("y") != null:
			p = Vector2(float(pos.x), float(pos.y))
		else:
			continue
		centres.append(p)
		radii.append(Measurement.base_extent_px(m))
	return [centres, radii]


func _selected_unit_id_or_empty() -> String:
	# Best-effort lookup of the currently-selected unit across the various
	# controller autoloads / scene nodes that track selection. Returns "" if
	# nothing is selected.
	#
	# The controllers do NOT agree on one field name for "the unit the player has
	# selected" — Movement/Charge use active_unit_id, Shooting uses
	# active_shooter_id, Fight uses current_fighter_id. The old blanket
	# `"active_unit_id" in c` scan therefore found nothing at all in the shooting
	# and fight phases, which silently no-oped every caller: the datasheet key
	# (I), fit-to-selection (Shift+F), the LoS overview and pad-Y. Per-controller
	# field names below (SELECTION_FIELDS_BY_CONTROLLER).
	#
	# The controller owning the CURRENT phase is asked first — the others keep
	# their last selection after a phase change, so a stale MovementController id
	# would otherwise beat the live shooter.
	for path in _selection_controller_order():
		var c = get_node_or_null(path)
		if c == null:
			continue
		for field in SELECTION_FIELDS_BY_CONTROLLER.get(path, ["active_unit_id"]):
			if field in c and str(c.get(field)) != "":
				return str(c.get(field))
	# DEPLOY-CYCLE: during deployment the unit being placed counts as selected
	# (lets the pad Y datasheet toggle work while deploying).
	if deployment_controller and is_instance_valid(deployment_controller) and deployment_controller.is_placing():
		return str(deployment_controller.get_current_unit())
	return ""


# Ask the current phase's controller first, then everyone else in the usual
# order (a phase with no controller of its own just falls through to the scan).
func _selection_controller_order() -> Array:
	var order: Array = []
	var owner_path: String = SELECTION_CONTROLLER_FOR_PHASE.get(current_phase, "")
	if owner_path != "":
		order.append(owner_path)
	for path in SELECTION_CONTROLLER_ORDER:
		if not order.has(path):
			order.append(path)
	return order


# The unit the cursor is currently over, if any — "" when the pointer is not on
# a model. _token_hover_unit_id is only set once the hover card has actually
# popped; _token_hover_pending_unit_id is set the moment the cursor lands on a
# token, so pressing a key mid-dwell still resolves to the right unit.
func _hovered_unit_id_or_empty() -> String:
	if _token_hover_unit_id != "":
		return _token_hover_unit_id
	return _token_hover_pending_unit_id


# T13: fit the whole board into the part of the window it can be seen in — the
# viewport minus the HUD drawn over it (get_board_view_rect) — 32 screen pixels
# in from that area's edges on the tighter axis and centred on the other.
#
# What is drawn is view_offset / view_zoom: update_view_transform() writes them
# into BoardRoot's transform. The Camera2D under BoardRoot does not render
# anything (Main is a CanvasLayer, which a Camera2D does not move); it is kept
# as a mirror of the framing for code and scenarios that read camera.position /
# camera.zoom, and for a fit its position is the board centre — the world point
# the camera frames, which sits in the middle of the board view rect.
#
# animate = false (the default, for scripted callers that need the framing
# this frame) cuts straight there. animate = true (the F key) glides there with
# the same clamped-delta, eased camera glide the LB/RB unit switch uses, holding
# the board view rect's centre still while the board centre travels onto it and
# the zoom changes at an even rate; the Camera2D mirror follows every frame.
func fit_view_to_board(animate: bool = false) -> void:
	var fit: Dictionary = compute_board_fit()
	var z: float = float(fit["zoom"])
	var center: Vector2 = fit["center"]
	var anchor: Vector2 = fit["anchor"]
	last_camera_fit_action = "board"
	DebugLogger.info("T13 fit_view_to_board", {
		"animate": animate,
		"zoom": z,
		"view_rect": str(fit["view_rect"]),
		"from_zoom": view_zoom,
		"from_offset": str(view_offset),
	})
	if animate:
		if _start_anchored_camera_glide(center, z, anchor):
			return
		# Already framed — nothing to glide; just keep the mirror in step.
		_sync_camera_node_to_view(anchor)
		return
	_cam_glide_active = false
	view_zoom = z
	view_offset = fit["view_offset"]
	update_view_transform()
	_sync_camera_node_to_view(anchor)


# T13: the board fit F would produce right now (see BoardFit.fit for the keys:
# zoom, center, anchor, view_rect, view_offset).
func compute_board_fit() -> Dictionary:
	var board_size := Vector2(float(SettingsService.get_board_width_px()), float(SettingsService.get_board_height_px()))
	return _BoardFit.fit(get_board_view_rect(), board_size, view_rotation, _BoardFit.MARGIN_PX)


# T13: the screen area the board can be seen in: the viewport minus the HUD
# panels laid over it — the top bar (HUD_Bottom, anchored to the top), the
# phase strip along the bottom, the game log on the left, the right-hand panel,
# and the left roster strip while it is open. Hidden panels do not count, so
# hiding the log gives the board that space. The reserve rails are not on the
# list: ReservesTray lays them out in the gutters beside wherever the board is,
# and folds them away rather than cover it.
const BOARD_VIEW_HUD_PANELS := ["HUD_Bottom", "PhaseStrip", "GameLogPanel", "HUD_Right", "LeftRoster"]

func get_board_view_rect() -> Rect2:
	var panel_rects: Array = []
	for panel_name in BOARD_VIEW_HUD_PANELS:
		var panel = get_node_or_null(panel_name)
		if panel is Control and (panel as Control).is_visible_in_tree():
			panel_rects.append((panel as Control).get_global_rect())
	return _BoardFit.free_rect(get_viewport().get_visible_rect(), panel_rects)

func rotate_board_view(angle: float) -> void:
	view_rotation = fmod(view_rotation + angle, TAU)
	# Snap to nearest 90 degrees to avoid floating point drift
	var steps = round(view_rotation / (PI / 2.0))
	view_rotation = steps * (PI / 2.0)
	update_view_transform()
	var degrees = int(rad_to_deg(view_rotation)) % 360
	print("Board rotated to %d degrees" % degrees)

func update_view_transform() -> void:
	# Apply transform to BoardRoot to simulate camera movement
	# Rotation is applied around the board center so the board spins in place
	var board_center = Vector2(
		SettingsService.get_board_width_px() / 2.0,
		SettingsService.get_board_height_px() / 2.0
	)
	var t = Transform2D()
	# Translate so board center is at origin, rotate, then translate back
	t = t.translated(-board_center)
	t = t.rotated(view_rotation)
	t = t.translated(board_center)
	# Apply zoom and pan
	t = t.scaled(Vector2(view_zoom, view_zoom))
	t.origin += -view_offset * view_zoom
	$BoardRoot.transform = t

# Change view_zoom to `new_zoom` while keeping the world point currently under
# `screen_anchor` (a viewport-space position, e.g. the mouse cursor) pinned in
# place. Returns true if the zoom actually changed.
#
# update_view_transform() maps world->screen as
#     screen = view_zoom * rot_about_center(world) - view_offset * view_zoom
# so view_offset is the world point that lands at screen (0,0) — which is why a
# naive `view_zoom *= k` appears to zoom toward the viewport's top-left corner.
# Solving for the view_offset that keeps a fixed screen_anchor point stationary,
# the board-centre and rotation terms cancel out and reduce to:
#     view_offset += screen_anchor * (1/z_old - 1/z_new)
func _zoom_about(new_zoom: float, screen_anchor: Vector2) -> bool:
	new_zoom = clamp(new_zoom, 0.1, 3.0)
	if is_equal_approx(new_zoom, view_zoom):
		return false
	view_offset += screen_anchor * (1.0 / view_zoom - 1.0 / new_zoom)
	view_zoom = new_zoom
	return true

# ---------------------------------------------------------- camera gestures --
# Used by the tutorial (TutorialManager step checklists) to tell a player who
# has genuinely tried every camera control from one who nudged the view once.
# Programmatic camera moves (focus_on_*, camera fit, the LB/RB unit glide) do
# NOT latch anything — only real player input runs through the callers below.

func note_camera_gesture(id: String) -> void:
	if not camera_gestures_used.has(id):
		camera_gestures_used[id] = true


# Screen-space pan vector -> the direction ids it covers. A diagonal (mouse-free
# stick push, or W+D held together) legitimately ticks two boxes at once.
func note_camera_pan_gesture(dir: Vector2) -> void:
	if dir.y < 0.0:
		note_camera_gesture("pan_up")
	if dir.y > 0.0:
		note_camera_gesture("pan_down")
	if dir.x < 0.0:
		note_camera_gesture("pan_left")
	if dir.x > 0.0:
		note_camera_gesture("pan_right")


func camera_gesture_used(id: String) -> bool:
	return bool(camera_gestures_used.get(id, false))


func reset_camera_gestures() -> void:
	camera_gestures_used.clear()


func focus_on_player2_zone() -> void:
	var zone2 = BoardState.get_deployment_zone_for_player(2)
	if zone2.size() > 0:
		# Calculate center of the zone
		var center = Vector2.ZERO
		for point in zone2:
			center += point
		center /= zone2.size()

		view_offset = center - get_viewport().get_visible_rect().size / 2
		view_zoom = 0.8
		print("Focused view on Player 2 zone at: ", center)

# T5-UX10: Auto-zoom to deployment zone — smoothly pan and zoom camera to active player's zone
var _auto_zoom_tween: Tween = null

func focus_on_deployment_zone(player: int, animate: bool = true) -> void:
	var zone = BoardState.get_deployment_zone_for_player(player)
	if zone.size() == 0:
		print("T5-UX10: No deployment zone found for player %d" % player)
		return

	# Calculate bounding box of the zone polygon
	var min_pt = Vector2(INF, INF)
	var max_pt = Vector2(-INF, -INF)
	for point in zone:
		min_pt.x = min(min_pt.x, point.x)
		min_pt.y = min(min_pt.y, point.y)
		max_pt.x = max(max_pt.x, point.x)
		max_pt.y = max(max_pt.y, point.y)

	var zone_center = (min_pt + max_pt) / 2.0
	var zone_size = max_pt - min_pt

	# Calculate zoom to fit the zone with some padding (20% margin)
	var viewport_size = get_viewport().get_visible_rect().size
	var padding = 1.2
	var zoom_x = viewport_size.x / (zone_size.x * padding) if zone_size.x > 0 else 1.0
	var zoom_y = viewport_size.y / (zone_size.y * padding) if zone_size.y > 0 else 1.0
	var target_zoom = min(zoom_x, zoom_y)
	target_zoom = clamp(target_zoom, 0.3, 1.5)

	# Calculate offset so the zone center appears at viewport center
	var target_offset = zone_center - viewport_size / (2.0 * target_zoom)

	print("T5-UX10: Focusing on Player %d deployment zone — center: %s, zoom: %.2f" % [player, zone_center, target_zoom])

	if animate:
		# Kill any existing auto-zoom tween
		if _auto_zoom_tween and _auto_zoom_tween.is_valid():
			_auto_zoom_tween.kill()

		_auto_zoom_tween = create_tween()
		_auto_zoom_tween.set_parallel(true)
		_auto_zoom_tween.set_ease(Tween.EASE_OUT)
		_auto_zoom_tween.set_trans(Tween.TRANS_CUBIC)
		_auto_zoom_tween.tween_property(self, "view_zoom", target_zoom, 0.6)
		_auto_zoom_tween.tween_property(self, "view_offset", target_offset, 0.6)
		# Call update_view_transform each frame during the tween via a method tween
		_auto_zoom_tween.tween_method(_tween_update_view, 0.0, 1.0, 0.6)
	else:
		view_zoom = target_zoom
		view_offset = target_offset
		update_view_transform()

func focus_on_world_point(world_pos: Vector2, animate: bool = true,
		screen_anchor: Vector2 = Vector2(0.5, 0.5)) -> void:
	"""Pan the camera so world_pos sits at `screen_anchor` AND STAY THERE.

	The sibling focus_on_position_briefly() bounces back to the previous view
	after a hold; this one is for callouts the player has to act on (11e 03.03
	out-of-coherency markers), which must remain framed until they resolve.
	Keeps the current zoom unless it is so far out the marker would be a speck.

	`screen_anchor` is where on screen the point should land, as a 0..1 fraction
	of the viewport — the default centres it. Callers that open a docked panel
	over the board (the Battle-shock roll call's bottom card) pass a higher
	anchor so the thing being pointed at does not end up BEHIND the panel."""
	var viewport_size = get_viewport().get_visible_rect().size
	var target_zoom = clamp(view_zoom, 0.75, 1.5)
	var anchor_px = Vector2(viewport_size.x * screen_anchor.x, viewport_size.y * screen_anchor.y)
	var target_offset = world_pos - anchor_px / target_zoom

	if animate:
		if _auto_zoom_tween and _auto_zoom_tween.is_valid():
			_auto_zoom_tween.kill()
		_auto_zoom_tween = create_tween()
		_auto_zoom_tween.set_parallel(true)
		_auto_zoom_tween.set_ease(Tween.EASE_OUT)
		_auto_zoom_tween.set_trans(Tween.TRANS_CUBIC)
		_auto_zoom_tween.tween_property(self, "view_zoom", target_zoom, 0.5)
		_auto_zoom_tween.tween_property(self, "view_offset", target_offset, 0.5)
		_auto_zoom_tween.tween_method(_tween_update_view, 0.0, 1.0, 0.5)
	else:
		view_zoom = target_zoom
		view_offset = target_offset
		update_view_transform()

func restore_view_snapshot(offset: Vector2, zoom: float, animate: bool = true) -> void:
	"""Glide the camera back to a previously captured (view_offset, view_zoom).

	Companion to focus_on_world_point() for flows that take the camera on a tour
	and owe the player their original framing back — the Battle-shock roll call
	pans to each unit in turn, so it snapshots the view first and restores it
	when the queue is done.
	"""
	if animate:
		if _auto_zoom_tween and _auto_zoom_tween.is_valid():
			_auto_zoom_tween.kill()
		_auto_zoom_tween = create_tween()
		_auto_zoom_tween.set_parallel(true)
		_auto_zoom_tween.set_ease(Tween.EASE_IN_OUT)
		_auto_zoom_tween.set_trans(Tween.TRANS_CUBIC)
		_auto_zoom_tween.tween_property(self, "view_zoom", zoom, 0.5)
		_auto_zoom_tween.tween_property(self, "view_offset", offset, 0.5)
		_auto_zoom_tween.tween_method(_tween_update_view, 0.0, 1.0, 0.5)
	else:
		view_zoom = zoom
		view_offset = offset
		update_view_transform()

func _tween_update_view(_progress: float) -> void:
	update_view_transform()

# ── LB/RB unit-switch camera glide ──────────────────────────────────────────
# Controller unit-cycling (PadRouter LB/RB, and the shooting/charge target
# walk) frames each unit with a short eased glide instead of a hard cut — the
# "it jumps the camera between the units" report.
#
# Driven MANUALLY from _process with a CLAMPED per-frame delta, NOT a Tween.
# Why: the unit-selection handler that fires on the same button press is heavy
# (BEGIN_NORMAL_MOVE rebuilds the move ghosts / range overlays), so the press
# frame runs long. A Tween created inside that frame swallows the whole slow
# frame's delta on its very first tick — with EASE_OUT it lurched ~60% of the
# way in one step (measured), which read as "pause, then jump" rather than a
# glide. Clamping the per-frame advance means any slow frame (the press frame,
# or a later GC hitch) can move the glide by at most one small increment, so the
# motion stays smooth slow→fast→slow no matter how the frames land. Each press
# retargets from the current position, so rapid cycling chases smoothly.
var _cam_glide_active: bool = false
var _cam_glide_from_offset: Vector2 = Vector2.ZERO
var _cam_glide_to_offset: Vector2 = Vector2.ZERO
var _cam_glide_from_zoom: float = 1.0
var _cam_glide_to_zoom: float = 1.0
var _cam_glide_elapsed: float = 0.0
# T13: an ANCHORED glide (the F fit-board glide) holds one screen point still —
# the centre of the board view rect — and moves the world point under it in a
# straight line while the zoom changes at an even rate (BoardFit.glide_sample).
# The plain glide above lerps view_offset, which is fine at a near-constant zoom
# (LB/RB unit switching) but swings the frame sideways on a big zoom change.
var _cam_glide_anchored: bool = false
var _cam_glide_anchor: Vector2 = Vector2.ZERO
var _cam_glide_from_focus: Vector2 = Vector2.ZERO
var _cam_glide_to_focus: Vector2 = Vector2.ZERO
# T14: a POINT glide (the Shift+F fit-selection glide) is an anchored glide
# (the mirror follows the anchor each frame) that moves differently: the
# framed unit's centre slides across the SCREEN in a straight line from
# _cam_glide_from_screen to the anchor (BoardFit.point_glide_sample), so on a
# zoom-in the unit heads straight for the middle instead of swinging out.
var _cam_glide_point: bool = false
var _cam_glide_from_screen: Vector2 = Vector2.ZERO

# Glide duration. Long enough to read as a deliberate slow-fast-slow move,
# short enough to stay responsive when cycling quickly.
const CYCLE_CAMERA_PAN_TIME := 0.42

# Hitch guard: never advance the glide by more than this much wall-time in one
# frame (~2 frames at 60fps). Caps the long press/selection frame (or any GC
# hitch) to a single small step instead of teleporting the camera.
const CYCLE_CAMERA_MAX_STEP := 1.0 / 30.0

# Test/coverage seam: true while a unit-switch glide is animating.
func is_cycle_glide_active() -> bool:
	return _cam_glide_active

# True while any camera glide (LB/RB unit switch or the F fit-board glide) is
# still travelling; false once it has settled or the player took the camera.
func is_camera_glide_active() -> bool:
	return _cam_glide_active

# Smoothly pan (keeping the current zoom) so world_pos sits at viewport centre.
# The pad's LB/RB unit-cycle camera-follow at normal zoom.
func smooth_center_on_world(world_pos: Vector2) -> void:
	var vp_size: Vector2 = get_viewport().get_visible_rect().size
	var target_offset: Vector2 = world_pos - vp_size / (2.0 * view_zoom)
	_start_cycle_camera_glide(target_offset, view_zoom)

# Instant camera framing that also cancels any in-flight unit-switch glide.
# Carry pickup / model-hop paths call this and then project world→screen the
# SAME frame, so a still-running glide must not overwrite view_offset
# underneath them.
func snap_center_on_world(world_pos: Vector2) -> void:
	_cam_glide_active = false
	var vp_size: Vector2 = get_viewport().get_visible_rect().size
	view_offset = world_pos - vp_size / (2.0 * view_zoom)
	update_view_transform()

# Begin (or retarget) the unit-switch glide from wherever the camera is right
# now. view_zoom is unchanged for a plain pan, retargeted by the fit path.
func _start_cycle_camera_glide(target_offset: Vector2, target_zoom: float) -> void:
	if view_offset.is_equal_approx(target_offset) and is_equal_approx(view_zoom, target_zoom):
		_cam_glide_active = false
		return  # already framed — no glide needed
	_cam_glide_from_offset = view_offset
	_cam_glide_to_offset = target_offset
	_cam_glide_from_zoom = view_zoom
	_cam_glide_to_zoom = target_zoom
	_cam_glide_anchored = false
	_cam_glide_point = false
	_cam_glide_elapsed = 0.0
	_cam_glide_active = true

# T13: begin (or retarget) an anchored glide that ends with world point
# `target_focus` on screen point `anchor` at `target_zoom`. Starts from wherever
# the camera is right now, so a second F press mid-glide carries on smoothly.
# Returns false (and starts nothing) when the camera is already there.
func _start_anchored_camera_glide(target_focus: Vector2, target_zoom: float, anchor: Vector2) -> bool:
	var target_offset: Vector2 = target_focus - anchor / target_zoom
	if view_offset.is_equal_approx(target_offset) and is_equal_approx(view_zoom, target_zoom):
		_cam_glide_active = false
		return false
	_cam_glide_from_offset = view_offset
	_cam_glide_to_offset = target_offset
	_cam_glide_from_zoom = view_zoom
	_cam_glide_to_zoom = target_zoom
	_cam_glide_anchor = anchor
	_cam_glide_from_focus = view_offset + anchor / view_zoom
	_cam_glide_to_focus = target_focus
	_cam_glide_anchored = true
	_cam_glide_point = false
	_cam_glide_elapsed = 0.0
	_cam_glide_active = true
	return true

# T14: begin (or retarget) a point glide that ends with world point
# `target_focus` (rotated space) on screen point `anchor` at `target_zoom`,
# starting from wherever the camera is right now: the target's current screen
# position slides in a straight line to the anchor while the zoom changes at an
# even rate. A second Shift+F mid-glide carries on from the current frame.
# Returns false (and starts nothing) when the camera is already there.
func _start_point_camera_glide(target_focus: Vector2, target_zoom: float, anchor: Vector2) -> bool:
	var target_offset: Vector2 = target_focus - anchor / target_zoom
	if view_offset.is_equal_approx(target_offset) and is_equal_approx(view_zoom, target_zoom):
		_cam_glide_active = false
		return false
	_cam_glide_from_offset = view_offset
	_cam_glide_to_offset = target_offset
	_cam_glide_from_zoom = view_zoom
	_cam_glide_to_zoom = target_zoom
	_cam_glide_anchor = anchor
	_cam_glide_from_focus = view_offset + anchor / view_zoom
	_cam_glide_to_focus = target_focus
	# screen = zoom * (rotated-space point - view_offset)
	_cam_glide_from_screen = (target_focus - view_offset) * view_zoom
	_cam_glide_anchored = true
	_cam_glide_point = true
	_cam_glide_elapsed = 0.0
	_cam_glide_active = true
	return true

# Advance the unit-switch glide one frame. Called every frame from _process
# with the frame delta, CLAMPED so a heavy frame can't fast-forward the motion.
func _update_cycle_camera_glide(delta: float) -> void:
	if not _cam_glide_active:
		return
	_cam_glide_elapsed += min(delta, CYCLE_CAMERA_MAX_STEP)
	var t: float = clampf(_cam_glide_elapsed / CYCLE_CAMERA_PAN_TIME, 0.0, 1.0)
	var e: float = _ease_in_out_cubic(t)
	if _cam_glide_anchored:
		var s: Dictionary
		if _cam_glide_point:
			s = _BoardFit.point_glide_sample(_cam_glide_to_focus, _cam_glide_from_screen,
					_cam_glide_anchor, _cam_glide_from_zoom, _cam_glide_to_zoom, e)
		else:
			s = _BoardFit.glide_sample(_cam_glide_from_focus, _cam_glide_to_focus,
					_cam_glide_from_zoom, _cam_glide_to_zoom, _cam_glide_anchor, e)
		view_zoom = float(s["zoom"])
		view_offset = s["view_offset"]
		if t >= 1.0:
			# Land exactly on the fit, not on the last float sample of it.
			view_zoom = _cam_glide_to_zoom
			view_offset = _cam_glide_to_offset
	else:
		view_offset = _cam_glide_from_offset.lerp(_cam_glide_to_offset, e)
		view_zoom = lerpf(_cam_glide_from_zoom, _cam_glide_to_zoom, e)
	update_view_transform()
	if _cam_glide_anchored:
		# The fit animates the Camera2D mirror too, frame by frame.
		_sync_camera_node_to_view(_cam_glide_anchor)
	if t >= 1.0:
		_cam_glide_active = false
		if _cam_glide_anchored:
			DebugLogger.info("T14 selection glide settled" if _cam_glide_point else "T13 fit glide settled",
					{"zoom": view_zoom, "camera": str(camera.position)})
		else:
			_sync_camera_node_to_view()

# Cubic ease-in-out (slow → fast → slow): the standard camera-glide feel.
func _ease_in_out_cubic(t: float) -> float:
	if t < 0.5:
		return 4.0 * t * t * t
	var f: float = -2.0 * t + 2.0
	return 1.0 - (f * f * f) / 2.0

# Keep the Camera2D node's position/zoom in step with the view_offset/view_zoom
# rendering source of truth after a glide settles (the fit path and the direct
# pans set camera.* themselves; a tweened pan only touches view_*).
# camera.position is the world point the camera frames: by default the one at
# the viewport centre; pass `anchor` (a screen point) when the framing is
# centred somewhere else — the board fit centres on the board view rect, which
# the HUD makes lopsided, so there it is the board centre (the selection fit:
# the selection's centre). view_offset + screen / zoom is that point in the
# view's rotated space; turning it back by view_rotation (about the board
# centre, as update_view_transform turns the board) gives the world point, so
# the mirror stays right on a quarter-turned board too. Unrotated, the two are
# the same.
func _sync_camera_node_to_view(anchor = null) -> void:
	var vp_size: Vector2 = get_viewport().get_visible_rect().size
	var screen_point: Vector2 = vp_size / 2.0 if anchor == null else anchor
	var rotated_point: Vector2 = view_offset + screen_point / view_zoom
	if is_zero_approx(view_rotation):
		camera.position = rotated_point
	else:
		var board_size := Vector2(float(SettingsService.get_board_width_px()), float(SettingsService.get_board_height_px()))
		camera.position = _BoardFit.unrotate_about_board(rotated_point, board_size, view_rotation)
	camera.zoom = Vector2(view_zoom, view_zoom)

# P2-40: Briefly pan camera to a world position, then return after a delay
func focus_on_position_briefly(world_pos: Vector2, hold_duration: float = 1.5, pan_duration: float = 0.5) -> void:
	print("P2-40: Panning camera to position %s (hold=%.1fs)" % [world_pos, hold_duration])

	# Save current camera state for return trip
	_pre_pan_offset = view_offset
	_pre_pan_zoom = view_zoom

	# Kill any existing pan tweens
	if _deployment_camera_pan_tween and _deployment_camera_pan_tween.is_valid():
		_deployment_camera_pan_tween.kill()
	if _deployment_camera_return_tween and _deployment_camera_return_tween.is_valid():
		_deployment_camera_return_tween.kill()

	# Calculate target offset to center the position in viewport
	var viewport_size = get_viewport().get_visible_rect().size
	var target_zoom = clamp(view_zoom, 0.4, 1.0)  # Zoom in slightly if too far out
	var target_offset = world_pos - viewport_size / (2.0 * target_zoom)

	# Animate pan to the target position
	_deployment_camera_pan_tween = create_tween()
	_deployment_camera_pan_tween.set_parallel(true)
	_deployment_camera_pan_tween.set_ease(Tween.EASE_OUT)
	_deployment_camera_pan_tween.set_trans(Tween.TRANS_CUBIC)
	_deployment_camera_pan_tween.tween_property(self, "view_zoom", target_zoom, pan_duration)
	_deployment_camera_pan_tween.tween_property(self, "view_offset", target_offset, pan_duration)
	_deployment_camera_pan_tween.tween_method(_tween_update_view, 0.0, 1.0, pan_duration)

	# After hold duration, pan back to the original view
	await get_tree().create_timer(pan_duration + hold_duration).timeout

	# Only return if we haven't been interrupted by another focus
	if _deployment_camera_return_tween and _deployment_camera_return_tween.is_valid():
		_deployment_camera_return_tween.kill()

	_deployment_camera_return_tween = create_tween()
	_deployment_camera_return_tween.set_parallel(true)
	_deployment_camera_return_tween.set_ease(Tween.EASE_IN_OUT)
	_deployment_camera_return_tween.set_trans(Tween.TRANS_CUBIC)
	_deployment_camera_return_tween.tween_property(self, "view_zoom", _pre_pan_zoom, pan_duration)
	_deployment_camera_return_tween.tween_property(self, "view_offset", _pre_pan_offset, pan_duration)
	_deployment_camera_return_tween.tween_method(_tween_update_view, 0.0, 1.0, pan_duration)
	print("P2-40: Camera returning to original position")

func refresh_unit_list() -> void:
	_refresh_unit_list_inner()
	# T-104: re-apply the unit-list filter so user-typed text persists across refreshes.
	_apply_unit_list_filter()
	# DEPLOY-CYCLE: keep the being-placed unit highlighted across rebuilds.
	_reselect_deploying_unit_row()

func _get_transport_contents_lines(unit_data: Dictionary) -> Array:
	# Returns one human-readable line per unit embarked in this transport, e.g.
	# ["Ork Boyz (20 models)", "Warboss (1 model)"]. Empty array if the unit is
	# not a transport or is carrying nothing. Shared by the deployment selection
	# list and the placement card so both surfaces show identical contents.
	var lines: Array = []
	if not unit_data.has("transport_data"):
		return lines
	var embarked_ids = unit_data.get("transport_data", {}).get("embarked_units", [])
	for emb_id in embarked_ids:
		var emb_unit = GameState.get_unit(emb_id)
		if emb_unit and not emb_unit.is_empty():
			var emb_name = emb_unit.get("meta", {}).get("name", emb_id)
			var emb_models = emb_unit.get("models", []).size()
			var noun = "model" if emb_models == 1 else "models"
			lines.append("%s (%d %s)" % [emb_name, emb_models, noun])
	return lines

func _append_transport_content_rows(unit_data: Dictionary, transport_id: String) -> void:
	# Adds indented, non-selectable ItemList rows under a transport row listing
	# each embarked unit. Sub-rows are tagged with metadata so the filter can
	# keep them grouped with their transport. Called only during deployment.
	var carrying_lines = _get_transport_contents_lines(unit_data)
	var header_idx = unit_list.get_item_count()
	if carrying_lines.size() > 0:
		unit_list.add_item("      ⤷ Carrying:")
	else:
		unit_list.add_item("      ⤷ Carrying: (empty)")
	unit_list.set_item_disabled(header_idx, true)
	unit_list.set_item_selectable(header_idx, false)
	unit_list.set_item_metadata(header_idx, {"_subrow": true, "parent_transport": transport_id})
	for line in carrying_lines:
		unit_list.add_item("          • " + line)
		var sub_idx = unit_list.get_item_count() - 1
		unit_list.set_item_disabled(sub_idx, true)
		unit_list.set_item_selectable(sub_idx, false)
		unit_list.set_item_metadata(sub_idx, {"_subrow": true, "parent_transport": transport_id})

func _refresh_unit_list_inner() -> void:
	# Update the new bottom panel unit lists (always visible for comparison)
	if unit_stats_panel and unit_stats_panel.has_method("populate_unit_lists"):
		var phase_name = GameStateData.Phase.keys()[current_phase]
		unit_stats_panel.populate_unit_lists(phase_name)
		print("Refreshed bottom panel unit lists for phase: ", phase_name)
	
	# Right panel unit list - phase-specific functionality
	unit_list.clear()
	var active_player = GameState.get_active_player()
	
	# Check if we're in multiplayer and if it's our turn
	var network_manager = get_node_or_null("/root/NetworkManager")
	var is_multiplayer = network_manager and network_manager.is_networked()
	var is_my_turn = not is_multiplayer or network_manager.is_local_player_turn()
	var local_player = network_manager.get_local_player() if network_manager else active_player

	match current_phase:
		GameStateData.Phase.DEPLOYMENT:
			# Show only undeployed units during deployment in right panel
			unit_list.visible = true

			# Check if active player is AI — block human interaction
			var ai_player_node = get_node_or_null("/root/AIPlayer")
			if ai_player_node and ai_player_node.is_ai_player(active_player):
				unit_list.add_item("AI Player %d deploying..." % active_player)
				unit_list.set_item_disabled(0, true)
				if reserves_button:
					reserves_button.visible = false
				print("Refreshing right panel - AI player %d is deploying" % active_player)
				return

			# In multiplayer, only show units when it's your turn
			if is_multiplayer and not is_my_turn:
				unit_list.add_item("Waiting for Player %d to deploy..." % active_player)
				unit_list.set_item_disabled(0, true)
				print("Refreshing right panel - waiting for opponent (Player %d)" % active_player)
			else:
				var units = GameState.get_undeployed_units_for_player(active_player)
				# DEPLOY-CYCLE: the unit currently being placed has status
				# DEPLOYING, so it drops out of get_undeployed_units_for_player —
				# merge it back in at its natural roster position so its row
				# stays in the always-visible list (re-highlighted after the
				# filter pass by _reselect_deploying_unit_row).
				var placing_id = ""
				if deployment_controller and is_instance_valid(deployment_controller) and deployment_controller.is_placing():
					placing_id = deployment_controller.get_current_unit()
				if placing_id != "" and not units.has(placing_id):
					var merged = []
					for uid in GameState.state.get("units", {}).keys():
						if uid == placing_id or units.has(uid):
							merged.append(uid)
					units = merged
				print("Refreshing right panel unit list for deployment - found ", units.size(), " undeployed units (your turn)")

				for unit_id in units:
					var unit_data = GameState.get_unit(unit_id)
					var unit_name = unit_data["meta"].get("display_name", unit_data["meta"]["name"])
					var model_count = unit_data["models"].size()
					var ability_tag = ""
					var unit_keywords = unit_data.get("meta", {}).get("keywords", [])
					if GameState.unit_is_fortification(unit_id):
						ability_tag = " [FORT]"
					elif "TITANIC" in unit_keywords:
						ability_tag = " [TITAN]"
					elif GameState.unit_has_deep_strike(unit_id):
						ability_tag = " [DS]"
					elif GameState.unit_has_infiltrators(unit_id):
						ability_tag = " [INF]"
					# Show attached character names for bodyguard units with pre-declared attachments
					var attach_info = ""
					var attached_char_ids = unit_data.get("attachment_data", {}).get("attached_characters", [])
					if attached_char_ids.size() > 0:
						var char_names = []
						for char_id in attached_char_ids:
							var char_unit = GameState.get_unit(char_id)
							if not char_unit.is_empty():
								char_names.append(char_unit.get("meta", {}).get("name", char_id))
								model_count += char_unit["models"].size()
						if char_names.size() > 0:
							attach_info = " + " + ", ".join(char_names)
					# Main selectable row: unit name, model count, attachments, tag.
					var display_text = "%s (%d models)%s%s" % [unit_name, model_count, attach_info, ability_tag]
					unit_list.add_item(display_text)
					var idx = unit_list.get_item_count() - 1
					unit_list.set_item_metadata(idx, unit_id)
					# DEPLOY-CYCLE: gold dot marks the unit being placed right
					# now; green marks the rest of the selectable pool.
					var dot_color = Color(1.0, 0.78, 0.2) if unit_id == placing_id else Color(0.3, 0.85, 0.3)
					unit_list.set_item_icon(idx, _get_status_dot(dot_color))
					unit_list.set_item_icon_modulate(idx, Color.WHITE)

					# For transports, add one indented, non-selectable sub-row per
					# embarked unit. ItemList can't render multi-line items (it
					# strips newlines and truncates), so each embarked unit gets its
					# own short row — nothing overlaps and the player sees exactly
					# what is riding inside, even before placing it.
					if unit_data.has("transport_data"):
						_append_transport_content_rows(unit_data, unit_id)

				# Reserves are declared during Formations phase, not Deployment.
				# Hide the reserves button during deployment.
				if reserves_button:
					reserves_button.visible = false
					reserves_button.disabled = true
					_selected_unit_for_reserves = ""

		GameStateData.Phase.SCOUT:
			# Show only scout-capable units that haven't completed their scout move
			unit_list.visible = true
			var phase_instance = PhaseManager.get_current_phase_instance()
			var pending_scouts = []
			var reserve_scouts = []
			if phase_instance and phase_instance.has_method("get_available_actions"):
				# Get pending scout unit IDs from the phase
				var scout_pending = phase_instance.get("scout_units_pending")
				if scout_pending:
					pending_scouts = scout_pending.get(active_player, [])
				# ISS-067 (11e 24.31): Scout units in Strategic Reserves may be
				# set up wholly within their deployment zone.
				var reserve_pending = phase_instance.get("scout_reserve_units_pending")
				if reserve_pending:
					reserve_scouts = reserve_pending.get(active_player, [])

			if pending_scouts.size() == 0 and reserve_scouts.size() == 0:
				unit_list.add_item("No scout units remaining")
				unit_list.set_item_disabled(0, true)
			else:
				for scout_unit_id in pending_scouts:
					var scout_unit = GameState.get_unit(scout_unit_id)
					if scout_unit.is_empty():
						continue
					var scout_name = scout_unit.get("meta", {}).get("name", scout_unit_id)
					var model_count = scout_unit.get("models", []).size()
					var scout_dist = GameState.get_scout_distance(scout_unit_id)
					var display_text = "%s (%d models) [Scout %d\"]" % [scout_name, model_count, int(scout_dist)]
					unit_list.add_item(display_text)
					var idx = unit_list.get_item_count() - 1
					unit_list.set_item_metadata(idx, scout_unit_id)
					unit_list.set_item_icon(idx, _get_status_dot(Color(0.3, 0.85, 0.3)))
					unit_list.set_item_icon_modulate(idx, Color.WHITE)
				# 11e 24.31: reserve Scouts deploy into their DZ (not a scout move).
				for scout_unit_id in reserve_scouts:
					var r_unit = GameState.get_unit(scout_unit_id)
					if r_unit.is_empty():
						continue
					if r_unit.get("status", 0) != GameStateData.UnitStatus.IN_RESERVES:
						continue
					var r_name = r_unit.get("meta", {}).get("name", scout_unit_id)
					var r_models = r_unit.get("models", []).size()
					var r_text = "%s (%d models) [Reserves -> DZ]" % [r_name, r_models]
					unit_list.add_item(r_text)
					var r_idx = unit_list.get_item_count() - 1
					unit_list.set_item_metadata(r_idx, scout_unit_id)
					unit_list.set_item_icon(r_idx, _get_status_dot(Color(0.65, 0.5, 1.0)))
					unit_list.set_item_icon_modulate(r_idx, Color.WHITE)

			print("Refreshing right panel unit list for scout - found ", pending_scouts.size(), " on-table + ", reserve_scouts.size(), " reserve scout units")

		GameStateData.Phase.SCOUT_MOVES:
			# Show scout-eligible units during Scout Moves phase
			unit_list.visible = true
			var scout_moves_units = GameState.get_scout_units_for_player(active_player)
			print("Refreshing right panel unit list for Scout Moves - found ", scout_moves_units.size(), " scout units")

			if scout_moves_units.is_empty():
				unit_list.add_item("No units with Scout ability")
				unit_list.set_item_disabled(0, true)
			else:
				# In multiplayer, only show units when it's your turn
				if is_multiplayer and not is_my_turn:
					unit_list.add_item("Waiting for Player %d to scout..." % active_player)
					unit_list.set_item_disabled(0, true)
				else:
					unit_list.add_item("--- SCOUT MOVES (>9\" from enemies) ---")
					unit_list.set_item_disabled(unit_list.get_item_count() - 1, true)
					for unit_id in scout_moves_units:
						var unit_data = GameState.get_unit(unit_id)
						var unit_name = unit_data.get("meta", {}).get("display_name", unit_data.get("meta", {}).get("name", unit_id))
						var model_count = unit_data.get("models", []).size()
						var scout_range = GameState.get_scout_range(unit_id)
						var scouted = unit_data.get("flags", {}).get("scouted", false)
						var status = " [SCOUTED]" if scouted else ""
						var display_text = "%s (%d models) [Scout %d\"]%s" % [unit_name, model_count, int(scout_range), status]
						unit_list.add_item(display_text)
						var idx = unit_list.get_item_count() - 1
						unit_list.set_item_metadata(idx, unit_id)
						var dot_color = Color(0.5, 0.5, 0.5) if scouted else Color(0.3, 0.85, 0.3)
						unit_list.set_item_icon(idx, _get_status_dot(dot_color))
						unit_list.set_item_icon_modulate(idx, Color.WHITE)
						if scouted:
							unit_list.set_item_disabled(idx, true)

		GameStateData.Phase.MOVEMENT:
			# MovementController manages its own right panel UI, hide the shared unit list
			unit_list.visible = false
			# ...and rebuild THAT list too, because it is the one the player can
			# see. Everything below this point populates the hidden `unit_list`,
			# so a refresh triggered by an arriving reinforcement left the visible
			# panel stale: the unit that had just landed kept its "Arrive from
			# Deep Strike: ..." row, and clicking it went down the normal-move
			# path instead (reported as "Error: Unit has already moved this
			# phase", since an ingress move blocks further moves).
			if movement_controller and is_instance_valid(movement_controller) \
					and movement_controller.has_method("_refresh_unit_list"):
				movement_controller._refresh_unit_list()
			var all_units = GameState.get_units_for_player(active_player)
			var deployed_count = 0
			var battle_round = GameState.get_battle_round()

			# Show reinforcements header if there are reserve units and it's Turn 2+
			var reserves = GameState.get_reserves_for_player(active_player)
			# Filter out characters that are attached to a bodyguard in reserves
			# (they arrive automatically with their bodyguard, not independently)
			var independent_reserves = []
			var attached_chars_in_reserves = {}  # bodyguard_id -> [char names]
			for reserve_id in reserves:
				var reserve_unit = GameState.get_unit(reserve_id)
				var attached_to = reserve_unit.get("attached_to", "")
				if attached_to != null and attached_to != "":
					# This is an attached character — don't show separately
					if not attached_chars_in_reserves.has(attached_to):
						attached_chars_in_reserves[attached_to] = []
					var char_name = reserve_unit.get("meta", {}).get("name", reserve_id)
					attached_chars_in_reserves[attached_to].append(char_name)
				else:
					independent_reserves.append(reserve_id)

			# Battle round 1: only units that may make an ingress move in their first
			# Movement phase — WP-O5 Impulsive Recon (ORKS AIRCRAFT) and WP-C46
			# Lightning Descent (Custodes).
			if battle_round < 2:
				var o5_round1: Array = load("res://scripts/codex/orks/OrkEnhancements11e.gd").first_round_ingress_units(independent_reserves)
				var cus11e_det_script = load("res://scripts/codex/custodes/CustodesDetachments.gd")
				var sm11e_det_b = load("res://scripts/codex/space_marines/SMDetachmentsB.gd")  # WP-M2b Corporeum Reliquary (Codex: Space Marines 11e)
				independent_reserves = independent_reserves.filter(func(rid): return rid in o5_round1 or cus11e_det_script.can_ingress_first_round(GameState.get_unit(str(rid))) or sm11e_det_b.can_ingress_first_round(GameState.get_unit(str(rid))))
			if independent_reserves.size() > 0:  # (round 1: only the filtered first-round units)
				unit_list.add_item("--- REINFORCEMENTS (Reserves) ---")
				unit_list.set_item_disabled(unit_list.get_item_count() - 1, true)
				for reserve_id in independent_reserves:
					var reserve_unit = GameState.get_unit(reserve_id)
					var reserve_name = reserve_unit.get("meta", {}).get("name", reserve_id)
					var reserve_type = reserve_unit.get("reserve_type", "strategic_reserves")
					var type_tag = "[DS]" if reserve_type == "deep_strike" else "[SR]"
					var model_count = reserve_unit.get("models", []).size()
					# Show attached characters in the display text
					var char_suffix = ""
					if attached_chars_in_reserves.has(reserve_id):
						char_suffix = " + " + ", ".join(attached_chars_in_reserves[reserve_id])
					var display_text = "%s %s%s (%d models) - DEPLOY" % [type_tag, reserve_name, char_suffix, model_count]
					unit_list.add_item(display_text)
					var idx = unit_list.get_item_count() - 1
					unit_list.set_item_metadata(idx, reserve_id)
					unit_list.set_item_icon(idx, _get_status_dot(Color(0.4, 0.6, 1.0)))
					unit_list.set_item_icon_modulate(idx, Color.WHITE)
				unit_list.add_item("--- DEPLOYED UNITS ---")
				unit_list.set_item_disabled(unit_list.get_item_count() - 1, true)
			elif reserves.size() > 0 and battle_round < 2:
				unit_list.add_item("(%d units in reserves - arrive Turn 2+)" % reserves.size())
				unit_list.set_item_disabled(unit_list.get_item_count() - 1, true)

			for unit_id in all_units:
				var unit = all_units[unit_id]
				var unit_status = unit.get("status", 0)
				# Skip reserve units (shown above) and undeployed
				if unit_status == GameStateData.UnitStatus.IN_RESERVES:
					continue
				# Skip attached characters — they move with their bodyguard unit
				if unit.get("attached_to", null) != null:
					continue
				if unit_status >= GameStateData.UnitStatus.DEPLOYED and unit_status != GameStateData.UnitStatus.IN_RESERVES:
					var unit_name = unit.get("meta", {}).get("name", unit_id)
					var model_count = unit.get("models", []).size()
					var moved = unit.get("flags", {}).get("moved", false)
					var status = " [MOVED]" if moved else ""
					# Show attached character names for bodyguard units
					var attach_info = ""
					var attached_char_ids = unit.get("attachment_data", {}).get("attached_characters", [])
					if attached_char_ids.size() > 0:
						var char_names = []
						for char_id in attached_char_ids:
							var char_unit = GameState.get_unit(char_id)
							if not char_unit.is_empty():
								char_names.append(char_unit.get("meta", {}).get("name", char_id))
								model_count += char_unit.get("models", []).size()
						if char_names.size() > 0:
							attach_info = " + " + ", ".join(char_names)
					var wound_text = _get_unit_wound_summary(unit)
					var display_text = "%s%s (%d models)%s%s" % [unit_name, attach_info, model_count, wound_text, status]
					unit_list.add_item(display_text)
					var idx = unit_list.get_item_count() - 1
					unit_list.set_item_metadata(idx, unit_id)
					var health_color = _get_unit_health_color(unit)
					unit_list.set_item_icon(idx, _get_status_dot(health_color))
					unit_list.set_item_icon_modulate(idx, Color.WHITE)
					deployed_count += 1

			print("Refreshing right panel unit list for movement - found ", deployed_count, " deployed units, ", reserves.size(), " in reserves")
		
		GameStateData.Phase.SHOOTING:
			# Hide unit list during shooting phase - shooting controller handles its own UI
			unit_list.visible = false
			unit_list.clear()
			print("Refreshing right panel unit list for shooting - unit list hidden")
		
		GameStateData.Phase.CHARGE:
			# Hide unit list during charge phase - charge controller handles its own UI
			unit_list.visible = false
			unit_list.clear()
			print("Refreshing right panel unit list for charge - unit list hidden")
		
		GameStateData.Phase.FIGHT:
			# Hide unit list during fight phase - fight controller handles its own UI
			unit_list.visible = false
			unit_list.clear()
			print("Refreshing right panel unit list for fight - unit list hidden")
		
		_:
			# Default: show all units for active player in right panel
			unit_list.visible = true
			var all_units = GameState.get_units_for_player(active_player)
			for unit_id in all_units:
				var unit = all_units[unit_id]
				var unit_name = unit.get("meta", {}).get("display_name", unit.get("meta", {}).get("name", unit_id))
				var model_count = unit.get("models", []).size()
				var wound_text = _get_unit_wound_summary(unit)
				var display_text = "%s (%d models)%s" % [unit_name, model_count, wound_text]
				unit_list.add_item(display_text)
				var idx = unit_list.get_item_count() - 1
				unit_list.set_item_metadata(idx, unit_id)
				var health_color = _get_unit_health_color(unit)
				unit_list.set_item_icon(idx, _get_status_dot(health_color))
				unit_list.set_item_icon_modulate(idx, Color.WHITE)

func update_ui() -> void:
	var active_player = GameState.get_active_player()
	var first_turn_player = GameState.state.get("meta", {}).get("first_turn_player", 0)
	var role_label = ""
	if first_turn_player > 0:
		role_label = "Attacker" if active_player == first_turn_player else "Defender"
	else:
		role_label = "Defender" if active_player == 1 else "Attacker"
	var faction_name = GameState.get_faction_name(active_player)
	var player_text = "P%d %s (%s)" % [active_player, faction_name, role_label]
	active_player_badge.text = player_text
	var player_color = FactionPalettes.get_player_border_color(active_player)
	active_player_badge.add_theme_color_override("font_color", player_color)

	# Steam Deck legibility: the status label ellipsizes when the top bar is
	# tight, so mirror its full text into the tooltip on every UI refresh.
	if status_label:
		status_label.tooltip_text = status_label.text
		status_label.mouse_filter = Control.MOUSE_FILTER_PASS

	# Update player scores and CP in top bar
	_update_score_display()

	# P3-109: Update round indicator
	_update_round_indicator()

	# Phase-specific UI updates
	match current_phase:
		GameStateData.Phase.FORMATIONS:
			status_label.text = "Declare Battle Formations — Player %d" % active_player
			phase_action_button.disabled = false

		GameStateData.Phase.DEPLOYMENT:
			var all_deployed = GameState.all_units_deployed()
			print("Main: ⚠️ update_ui() - DEPLOYMENT phase - all_deployed: ", all_deployed)
			print("Main: ⚠️ Button state BEFORE change - disabled: ", phase_action_button.disabled, " text: '", phase_action_button.text, "'")
			DebugLogger.info("update_ui deployment check", {
				"all_deployed": all_deployed,
				"current_button_disabled": phase_action_button.disabled,
				"button_text": phase_action_button.text
			})

			# Update deployment progress indicator
			_update_deployment_progress()

			# Update waiting-for-opponent overlay (T5-MP6)
			_update_waiting_for_opponent_overlay()

			# Reserves are declared in Formations phase — hide button during deployment
			if reserves_button:
				reserves_button.visible = false


			if all_deployed:
				phase_action_button.disabled = false
				# Check if any units are in reserves
				var p1_reserves = GameState.get_reserves_for_player(1).size()
				var p2_reserves = GameState.get_reserves_for_player(2).size()
				var reserves_text = ""
				if p1_reserves + p2_reserves > 0:
					reserves_text = " (%d units in reserves)" % (p1_reserves + p2_reserves)
				status_label.text = "All units deployed%s! Click 'End Deployment' to continue." % reserves_text
				print("Main: ⚠️ update_ui() - Setting button ENABLED (all deployed)")
				print("Main: ⚠️ Button state AFTER enable - disabled: ", phase_action_button.disabled)
			else:
				phase_action_button.disabled = true
				print("Main: ⚠️ update_ui() - Setting button DISABLED (not all deployed)")
				print("Main: ⚠️ Button state AFTER disable - disabled: ", phase_action_button.disabled)
				if deployment_controller and deployment_controller.is_placing():
					var unit_id = deployment_controller.get_current_unit()
					var unit_data = GameState.get_unit(unit_id)
					var unit_name = unit_data["meta"].get("display_name", unit_data["meta"]["name"])
					var placed = deployment_controller.get_placed_count()
					var total = deployment_controller.get_total_model_count()
					var mode_info = ""
					if deployment_controller.is_infiltrators_mode:
						mode_info = " [INFILTRATORS — >%.0f\" from enemies & enemy zone]" % GameConstants.infiltrators_min_enemy_distance_inches()
					status_label.text = "Placing: %s — %d/%d models%s" % [unit_name, placed, total, mode_info]
				else:
					# Check if AI player is deploying
					var ai_player_node = get_node_or_null("/root/AIPlayer")
					if ai_player_node and ai_player_node.is_ai_player(active_player):
						var ai_role = "Defender" if active_player == 1 else "Attacker"
						status_label.text = "AI Player %d (%s) is deploying..." % [active_player, ai_role]
					# Check if it's our turn in multiplayer
					elif get_node_or_null("/root/NetworkManager") and get_node("/root/NetworkManager").is_networked() and not get_node("/root/NetworkManager").is_local_player_turn():
						var local_player = get_node("/root/NetworkManager").get_local_player()
						status_label.text = "Waiting for Player %d to deploy... (You are Player %d)" % [active_player, local_player]
					else:
						status_label.text = "Select a unit to deploy (or place in reserves)"

		GameStateData.Phase.ROLL_OFF:
			status_label.text = "Roll off to determine who deploys first"
			phase_action_button.disabled = false

		GameStateData.Phase.FIRST_TURN_ROLLOFF:
			status_label.text = "Roll off to determine who takes the first turn"
			phase_action_button.disabled = false

		GameStateData.Phase.MOVEMENT:
			var ai_move = get_node_or_null("/root/AIPlayer")
			var reactive_status := _reactive_move_status_text()
			if reactive_status != "":
				# LIVE-8: a reactive normal move (SCARPER!, ...) belongs to the
				# unit's owner, not the active player — say whose move it is.
				status_label.text = reactive_status
			elif ai_move and ai_move.is_ai_player(active_player):
				status_label.text = "AI Player %d is moving..." % active_player
			elif movement_controller and movement_controller.active_unit_id != "":
				if movement_controller.active_mode != "":
					status_label.text = "Drag models to move them"
				else:
					status_label.text = "Choose movement type (Normal/Advance/etc.)"
			else:
				status_label.text = "Select a unit to move"
			phase_action_button.disabled = false

		GameStateData.Phase.SCOUT:
			# ISS-067: explicit guidance for the pre-battle Scout step; call out
			# reserve Scouts (listed as "[Reserves -> DZ]") so the set-up option is
			# discoverable to the player.
			var ai_scout = get_node_or_null("/root/AIPlayer")
			if ai_scout and ai_scout.is_ai_player(active_player):
				status_label.text = "AI Player %d is resolving Scout moves..." % active_player
			else:
				var n_reserve_scouts := 0
				var pi_scout = PhaseManager.get_current_phase_instance()
				if pi_scout and pi_scout.get("scout_reserve_units_pending") != null:
					n_reserve_scouts = pi_scout.scout_reserve_units_pending.get(active_player, []).size()
				if n_reserve_scouts > 0:
					status_label.text = "Scout step: select a \"[Reserves -> DZ]\" unit (right panel) to set it up wholly within your deployment zone, or drag on-table scouts, then End Scout Moves."
				else:
					status_label.text = "Scout step: select a scout unit to move, or End Scout Moves."
			phase_action_button.disabled = false

		GameStateData.Phase.CHARGE:
			# Name the current step of the charge flow, the way Movement and
			# Scout already do. The charge panel has always carried this text,
			# but it sits low in the right-hand panel — a player watching the
			# board and the top-right button never sees it, which is how a
			# staged-but-unconfirmed charge move reads as "the game is stuck".
			var ai_charge = get_node_or_null("/root/AIPlayer")
			if ai_charge and ai_charge.is_ai_player(active_player):
				status_label.text = "AI Player %d is charging..." % active_player
			elif charge_controller and is_instance_valid(charge_controller) \
					and charge_controller.has_method("get_next_step_hint"):
				status_label.text = str(charge_controller.get_next_step_hint())
			else:
				status_label.text = "Select a unit to charge, or end the Charge phase"
			phase_action_button.disabled = false

		_:
			var ai_general = get_node_or_null("/root/AIPlayer")
			if ai_general and ai_general.is_ai_player(active_player):
				status_label.text = "AI Player %d — %s" % [active_player, GameStateData.Phase.keys()[current_phase]]
			else:
				status_label.text = "Phase: " + GameStateData.Phase.keys()[current_phase]
			phase_action_button.disabled = false

	# The tooltip must carry the text just set (the mirror above runs before
	# the phase branch, so it lagged one refresh behind — LV-5).
	if status_label:
		status_label.tooltip_text = status_label.text

# ═══════════════════════════════════════════════════════
# T5-UX11: DEPLOYMENT UNIT HOVER PREVIEW
# ═══════════════════════════════════════════════════════

func _setup_deploy_hover_tooltip() -> void:
	"""Create the tooltip panel for showing unit base info on hover in the deployment list."""
	_deploy_hover_tooltip = PanelContainer.new()
	_deploy_hover_tooltip.name = "DeployHoverTooltip"
	_deploy_hover_tooltip.visible = false
	_deploy_hover_tooltip.mouse_filter = Control.MOUSE_FILTER_IGNORE
	_deploy_hover_tooltip.z_index = UI_OVERLAY_Z

	var style = StyleBoxFlat.new()
	style.bg_color = Color(0.08, 0.07, 0.05, 0.95)
	style.border_color = WhiteDwarfTheme.WH_GOLD
	style.set_border_width_all(2)
	style.set_corner_radius_all(4)
	style.set_content_margin_all(8)
	_deploy_hover_tooltip.add_theme_stylebox_override("panel", style)

	_deploy_hover_tooltip_label = RichTextLabel.new()
	_deploy_hover_tooltip_label.name = "TooltipLabel"
	_deploy_hover_tooltip_label.bbcode_enabled = true
	_deploy_hover_tooltip_label.fit_content = true
	_deploy_hover_tooltip_label.scroll_active = false
	_deploy_hover_tooltip_label.custom_minimum_size = Vector2(220, 0)
	_deploy_hover_tooltip_label.mouse_filter = Control.MOUSE_FILTER_IGNORE
	_deploy_hover_tooltip_label.add_theme_color_override("default_color", WhiteDwarfTheme.WH_PARCHMENT)
	_deploy_hover_tooltip_label.add_theme_font_size_override("normal_font_size", 16)
	_deploy_hover_tooltip.add_child(_deploy_hover_tooltip_label)

	# Add to HUD_Right so it layers on top of the unit list
	var hud_right = get_node_or_null("HUD_Right")
	if hud_right:
		hud_right.add_child(_deploy_hover_tooltip)
	else:
		add_child(_deploy_hover_tooltip)

	print("[T5-UX11] Deploy hover tooltip created")

func _on_unit_list_gui_input(event: InputEvent) -> void:
	"""Detect mouse hover over deployment unit list items for base preview."""
	if not event is InputEventMouseMotion:
		return
	if current_phase != GameStateData.Phase.DEPLOYMENT:
		return
	if deployment_controller and deployment_controller.is_placing():
		_hide_deploy_hover_tooltip()
		return

	# ItemList.get_item_at_position() returns the index at given local position
	var index = unit_list.get_item_at_position(event.position, true)
	if index >= 0 and not unit_list.is_item_disabled(index):
		var unit_id = unit_list.get_item_metadata(index)
		if unit_id and unit_id is String and unit_id != "":
			if unit_id != _hovered_deploy_unit_id:
				_hovered_deploy_unit_id = unit_id
				_show_deploy_hover_tooltip(unit_id, index)
			return

	# No valid item under cursor
	if _hovered_deploy_unit_id != "":
		_hovered_deploy_unit_id = ""
		_hide_deploy_hover_tooltip()

func _on_unit_list_mouse_exited() -> void:
	"""Clear hover state when mouse leaves the unit list."""
	if _hovered_deploy_unit_id != "":
		_hovered_deploy_unit_id = ""
		_hide_deploy_hover_tooltip()

func _show_deploy_hover_tooltip(unit_id: String, item_index: int) -> void:
	"""Build and display the base preview tooltip for the hovered unit."""
	if not _deploy_hover_tooltip or not _deploy_hover_tooltip_label:
		return

	var unit_data = GameState.get_unit(unit_id)
	if unit_data.is_empty():
		_hide_deploy_hover_tooltip()
		return

	var unit_name = unit_data.get("meta", {}).get("name", unit_id)
	var models = unit_data.get("models", [])
	var model_count = models.size()
	var keywords = unit_data.get("meta", {}).get("keywords", [])

	# Get base size info from the first model (representative)
	var base_info = ""
	if models.size() > 0:
		var first_model = models[0]
		var base_mm = first_model.get("base_mm", 0)
		var base_type = first_model.get("base_type", "circular")

		if base_type == "circular":
			base_info = "%dmm round" % base_mm
		elif base_type == "oval":
			var dims = first_model.get("base_dimensions", {})
			var length = dims.get("length", base_mm)
			var width = dims.get("width", base_mm)
			base_info = "%dx%dmm oval" % [length, width]
		elif base_type == "rectangular":
			var dims = first_model.get("base_dimensions", {})
			var length = dims.get("length", base_mm)
			var width = dims.get("width", base_mm)
			base_info = "%dx%dmm rectangular" % [length, width]
		else:
			base_info = "%dmm" % base_mm

	# Build tooltip BBCode text
	var bbcode = "[b][color=#D49761]%s[/color][/b]\n" % unit_name
	bbcode += "[color=#EBE1C7]Models:[/color] %d\n" % model_count
	if base_info != "":
		bbcode += "[color=#EBE1C7]Base:[/color] %s\n" % base_info

	# Special deployment rules
	var special_rules = []
	if GameState.unit_is_fortification(unit_id):
		special_rules.append("[color=#9A1115]FORTIFICATION[/color] — must deploy")
	if GameState.unit_has_deep_strike(unit_id):
		special_rules.append("[color=#6A9BD2]Deep Strike[/color] available")
	if GameState.unit_has_infiltrators(unit_id):
		special_rules.append("[color=#6AD26A]Infiltrators[/color] — deploy anywhere >9\"")
	if "CHARACTER" in keywords:
		special_rules.append("[color=#D49761]CHARACTER[/color] — can lead units")
	if unit_data.has("transport_data"):
		var capacity = unit_data.get("transport_data", {}).get("capacity", 0)
		if capacity > 0:
			special_rules.append("[color=#D49761]TRANSPORT[/color] — %d capacity" % capacity)

	if special_rules.size() > 0:
		bbcode += "\n"
		for rule in special_rules:
			bbcode += rule + "\n"

	_deploy_hover_tooltip_label.text = bbcode

	# Position tooltip to the left of the unit list
	_deploy_hover_tooltip.visible = true
	# Wait a frame for the label to resize, then position
	await get_tree().process_frame
	if _hovered_deploy_unit_id == unit_id:
		_position_deploy_hover_tooltip(item_index)

func _position_deploy_hover_tooltip(item_index: int) -> void:
	"""Position the tooltip to the left of the unit list panel."""
	if not _deploy_hover_tooltip or not _deploy_hover_tooltip.visible:
		return

	# Get the unit list's global rect
	var list_rect = unit_list.get_global_rect()
	var tooltip_size = _deploy_hover_tooltip.size

	# Position to the left of the unit list, vertically aligned with the item
	var item_rect = unit_list.get_item_rect(item_index)
	var y_pos = list_rect.position.y + item_rect.position.y
	var x_pos = list_rect.position.x - tooltip_size.x - 8

	# Clamp to screen bounds
	var viewport_size = get_viewport().get_visible_rect().size
	y_pos = clamp(y_pos, 4, viewport_size.y - tooltip_size.y - 4)
	if x_pos < 4:
		# Not enough room to the left, position below the list item instead
		x_pos = list_rect.position.x
		y_pos = list_rect.position.y + item_rect.position.y + item_rect.size.y + 4

	_deploy_hover_tooltip.global_position = Vector2(x_pos, y_pos)

func _hide_deploy_hover_tooltip() -> void:
	"""Hide the deployment hover tooltip."""
	if _deploy_hover_tooltip:
		_deploy_hover_tooltip.visible = false

# ═══════════════════════════════════════════════════════
# END T5-UX11
# ═══════════════════════════════════════════════════════

# ═══════════════════════════════════════════════════════
# Board token hover tooltip
# ═══════════════════════════════════════════════════════

func _setup_token_hover_tooltip() -> void:
	_token_hover_tooltip = PanelContainer.new()
	_token_hover_tooltip.name = "TokenHoverTooltip"
	_token_hover_tooltip.visible = false
	_token_hover_tooltip.z_index = UI_OVERLAY_Z
	_token_hover_tooltip.mouse_filter = Control.MOUSE_FILTER_IGNORE
	var style = StyleBoxFlat.new()
	style.bg_color = Color(0.06, 0.05, 0.04, 0.95)
	style.border_color = Color(WhiteDwarfTheme.WH_GOLD, 0.6)
	style.set_border_width_all(1)
	style.set_corner_radius_all(4)
	style.set_content_margin_all(8)
	_token_hover_tooltip.add_theme_stylebox_override("panel", style)
	_token_hover_label = RichTextLabel.new()
	_token_hover_label.name = "TokenHoverLabel"
	_token_hover_label.bbcode_enabled = true
	_token_hover_label.fit_content = true
	_token_hover_label.scroll_active = false
	_token_hover_label.custom_minimum_size = Vector2(180, 0)
	_token_hover_label.add_theme_font_size_override("normal_font_size", 16)
	_token_hover_label.add_theme_font_size_override("bold_font_size", 16)
	_token_hover_label.mouse_filter = Control.MOUSE_FILTER_IGNORE
	_token_hover_tooltip.add_child(_token_hover_label)
	add_child(_token_hover_tooltip)
	# R4 / L4 peek (controller): show/hide the card the moment the paddle moves.
	var pr = get_node_or_null("/root/PadRouter")
	if pr != null and pr.has_signal("stats_peek_changed") \
			and not pr.stats_peek_changed.is_connected(_on_pad_stats_peek_changed):
		pr.stats_peek_changed.connect(_on_pad_stats_peek_changed)

func _resolve_token_meta_node(token: Node) -> Node2D:
	# Board tokens come in two shapes: FLAT (TokenVisual directly in
	# token_layer, meta on itself — created by Main / _on_ai_unit_deployed /
	# _recreate_unit_visuals) and NESTED (wrapper Node2D with the
	# meta-carrying TokenVisual as first child — created by
	# DeploymentController during placement; confirmed units are promoted to
	# flat by _finalize_tokens, but previews and any legacy leftovers remain
	# nested). Returns the node carrying unit_id meta, or null.
	if not token is Node2D:
		return null
	if token.has_meta("unit_id"):
		return token
	for child in token.get_children():
		if child is Node2D and child.has_meta("unit_id"):
			return child
	return null

## Hit-test the board under `mouse_pos` and drive the model stats card.
## `force`: skip the dwell countdown and show the card at once. Only the
## explicit R4 / L4 peek and the dwell timer firing use it — a plain mouse move
## always has to wait out HOVER_DWELL_SEC of stillness.
func _check_token_hover(mouse_pos: Vector2, force: bool = false) -> void:
	if not token_layer or not is_instance_valid(token_layer):
		return
	# Controller: the card is suppressed by default (it covers the very spot the
	# virtual cursor is placing a model on) — hold R4 / L4 to peek. See
	# _token_hover_allowed / PadRouter.stats_peek_active.
	if not _token_hover_allowed():
		_reset_token_hover()
		return
	# A held mouse button means the player is DRAGGING (a model, a selection box,
	# or the camera) — never the moment to drop a stats card over the board.
	if not force and Input.get_mouse_button_mask() != 0:
		_reset_token_hover()
		return
	# The datasheet card is a read-the-rules overlay covering the middle of the
	# screen; a board tooltip peeking out from behind it is pure noise.
	var _ds = get_node_or_null("DatasheetModal")
	if _ds != null and _ds.visible:
		_reset_token_hover()
		return
	# Suppress the tooltip while the mouse is over a HUD panel — the board
	# position under the HUD is not what the player is pointing at.
	for hud_name in ["HUD_Right", "HUD_Bottom", "HUD_Left"]:
		var hud = get_node_or_null(hud_name)
		if hud is Control and hud.visible and hud.get_global_rect().has_point(mouse_pos):
			_reset_token_hover()
			return
	# Tokens are children of BoardRoot/TokenLayer, so token.position is in
	# board space. Convert the mouse the same way every other board handler
	# does (BoardRoot carries the pan/zoom; comparing token.global_position
	# against a board-space point only matched near the transform's fixed
	# point, which is why hover used to work for only some models).
	var board_pos = screen_to_world_position(mouse_pos)
	var best_token: Node2D = null
	var best_dist: float = INF
	for child in token_layer.get_children():
		if not child.visible:
			continue
		# Meta may sit on the token itself (flat tokens from Main) or on the
		# first child (nested deployment wrappers, TokenVisual inside a Node2D
		# — see DeploymentController._create_token_visual). Resolve both so
		# hover keeps working whichever shape is on the board.
		var meta_node: Node2D = _resolve_token_meta_node(child)
		if meta_node == null:
			continue
		if "is_preview" in meta_node and meta_node.is_preview:
			continue
		var dist = child.position.distance_to(board_pos)
		# Hit radius follows the model's actual base so vehicles/monsters are
		# hoverable across their whole base; 25px floor covers small infantry.
		var hit_radius: float = 25.0
		if "base_shape" in meta_node and meta_node.base_shape != null:
			var bounds: Rect2 = meta_node.base_shape.get_bounds()
			hit_radius = max(hit_radius, max(bounds.size.x, bounds.size.y) / 2.0 + 4.0)
		if dist <= hit_radius and dist < best_dist:
			best_dist = dist
			best_token = meta_node
	if best_token:
		var uid = str(best_token.get_meta("unit_id"))
		var mid = str(best_token.get_meta("model_id")) if best_token.has_meta("model_id") else ""
		# Already showing this exact model: keep the card glued to the cursor.
		if uid == _token_hover_unit_id and mid == _token_hover_model_id:
			_position_token_hover(mouse_pos)
			return
		# A different model (or nothing) is showing. Drop the stale card first —
		# per-model profile info (Boss Nob vs Boy, etc.) must never lag behind
		# the cursor — then either show at once or start the dwell countdown.
		_hide_token_hover()
		if force:
			_token_hover_unit_id = uid
			_token_hover_model_id = mid
			_show_token_hover(uid, mouse_pos, mid)
			return
		# Re-arm the countdown when the cursor lands on a NEW model, or when it
		# is still travelling across the one it is already waiting on. Parking
		# the cursor lets the timer in _process run out and pop the card.
		if uid != _token_hover_pending_unit_id or mid != _token_hover_pending_model_id \
				or _token_hover_dwell_anchor.distance_to(mouse_pos) > HOVER_DWELL_MOVE_TOLERANCE_PX:
			_token_hover_pending_unit_id = uid
			_token_hover_pending_model_id = mid
			_token_hover_dwell_anchor = mouse_pos
			_token_hover_dwell_left = HOVER_DWELL_SEC
	else:
		_reset_token_hover()

## Whether the board hover stats card may show right now.
## Mouse & keyboard: always (the pointer is beside the model, never on top of the
## drop spot). Controller / Steam Deck: only when the player has turned the card
## on in Settings › Controller › Controller Options, or is holding the R4 / L4
## peek paddle — on the pad the virtual cursor IS the model being dragged, so a
## card anchored to it hides the position the player is charging into.
func _token_hover_allowed() -> bool:
	var idm = get_node_or_null("/root/InputDeviceManager")
	if idm == null or not idm.is_pad_active():
		return true
	var ss = get_node_or_null("/root/SettingsService")
	if ss != null and bool(ss.pad_hover_stats_card):
		return true
	var pr = get_node_or_null("/root/PadRouter")
	return pr != null and bool(pr.stats_peek_active)


## R4 / L4 peek pressed or released — re-run the hit test (or drop the card) at
## once, instead of waiting for the next cursor motion.
func _on_pad_stats_peek_changed(active: bool) -> void:
	_reset_token_hover()
	if not active:
		return
	var vp := get_viewport()
	if vp != null:
		# force: holding the paddle IS the request for the card — making the pad
		# player also hold the stick still for half a second would be absurd.
		_check_token_hover(vp.get_mouse_position(), true)


func _show_token_hover(unit_id: String, screen_pos: Vector2, model_id: String = "") -> void:
	if not _token_hover_tooltip:
		_setup_token_hover_tooltip()
	var units = GameState.state.get("units", {})
	var unit = units.get(unit_id, {})
	if unit.is_empty():
		_hide_token_hover()
		return
	# Unit name/stats/keywords live under meta, and stats use the long key
	# names from the army JSON schema (move/toughness/save/...), not M/T/Sv.
	var meta = unit.get("meta", {})
	var unit_name = meta.get("name", unit_id)
	var stats = meta.get("stats", {})
	var stat_defs = [
		["move", "M", "\""],
		["toughness", "T", ""],
		["save", "Sv", "+"],
		["wounds", "W", ""],
		["objective_control", "OC", ""],
	]
	var stat_parts: Array = []
	for def in stat_defs:
		var val = stats.get(def[0], null)
		var val_text = "?" if val == null else "%d%s" % [int(val), def[2]]
		stat_parts.append("[color=#D49761]%s[/color]:%s" % [def[1], val_text])
	var invuln = int(stats.get("invuln", stats.get("invulnerable_save", 0)))
	# LV-3: show the EFFECTIVE invulnerable save — RulesEngine uses the better
	# of the datasheet value and an effect-granted one (DREAD POWER, Waaagh!,
	# Da Boss Iz Watchin' …), so the card must not keep showing the datasheet's.
	var eff_invuln := int(unit.get("flags", {}).get("effect_invuln", 0))
	if eff_invuln > 0 and (invuln == 0 or eff_invuln < invuln):
		var inv_src := str(unit.get("flags", {}).get("effect_invuln_source", ""))
		stat_parts.append("[color=#D49761]Inv[/color]:%d++ [color=#888888](%s)[/color]" % [eff_invuln, inv_src if inv_src != "" else "effect"])
	elif invuln > 0:
		stat_parts.append("[color=#D49761]Inv[/color]:%d++" % invuln)
	var models = unit.get("models", [])
	var alive = 0
	var total_w_current = 0
	var total_w_max = 0
	for mdl in models:
		var w_max = int(mdl.get("wounds", 0))
		if mdl.get("alive", true):
			alive += 1
			total_w_current += int(mdl.get("current_wounds", w_max))
			total_w_max += w_max
	var total_models = models.size()
	var unit_owner = unit.get("owner", 0)
	var player_color = "#6699CC" if unit_owner == 1 else "#CC6666"
	var keywords = meta.get("keywords", [])
	var kw_short = ", ".join(keywords.slice(0, 3))
	if keywords.size() > 3:
		kw_short += "..."
	var text = "[b][color=%s]%s[/color][/b]\n" % [player_color, unit_name]
	text += "  ".join(stat_parts) + "\n"
	text += "[color=#AAAAAA]Models: %d/%d  Wounds: %d/%d[/color]" % [alive, total_models, total_w_current, total_w_max]
	# Status-marker explanations (battle-shock ring, fought check, engaged badge,
	# action tick, mission rings) so hovering a marked model answers WHY it is marked.
	text += _build_status_marker_hover_text(unit, unit_id)
	if kw_short != "":
		text += "\n[color=#888888][i]%s[/i][/color]" % kw_short
	# Per-model profile block: when a squad has heterogeneous models (Boss Nob,
	# Runtherd, Spanner, ...) show the SPECIFIC hovered model's role + its own
	# weapons, so the loadout difference is visible on hover as well as in the art.
	text += _build_model_profile_hover_text(unit, model_id)
	_token_hover_label.text = ""
	_token_hover_label.append_text(text)
	_token_hover_tooltip.visible = true
	_position_token_hover(screen_pos)

func _build_model_profile_hover_text(unit: Dictionary, model_id: String) -> String:
	# Returns a BBCode block describing the hovered model's profile + the weapons
	# it ACTUALLY carries, or "" when there is nothing model-specific to add.
	if model_id == "":
		return ""
	var meta = unit.get("meta", {})
	var profiles = meta.get("model_profiles", {})
	var model = {}
	for m in unit.get("models", []):
		if m.get("id", "") == model_id:
			model = m
			break
	if model.is_empty():
		return ""
	# MA-LOADOUT Phase 2 (Task A): make sure the per-model ranged loadout is
	# resolved so hover shows the model's REAL gun rather than the whole datasheet
	# menu. Idempotent — a no-op once the unit has been resolved.
	RulesEngine.ensure_loadout_resolved(unit)
	var resolved_ranged = model.get("ranged_loadout", null)  # Array of names, or null
	var has_resolved_ranged: bool = resolved_ranged is Array and not (resolved_ranged as Array).is_empty()
	var model_type = model.get("model_type", "")
	var has_profile: bool = not profiles.is_empty() and model_type != "" and profiles.has(model_type)
	# Legacy squad with neither a profile nor a resolved loadout: nothing to add.
	if not has_profile and not has_resolved_ranged:
		return ""
	var profile = profiles.get(model_type, {}) if has_profile else {}
	var label = str(profile.get("label", ""))
	if label == "":
		label = model_type if model_type != "" else str(meta.get("name", "Model"))
	# Weapon name -> full profile lookup from the unit weapon list.
	var weapon_index := {}
	for w in meta.get("weapons", []):
		weapon_index[w.get("name", "")] = w
	# RANGED: the resolved loadout (real gun) when we have it; otherwise the
	# profile's ranged menu (unresolved fallback — never hide a model's guns).
	var ranged_names: Array = []
	if has_resolved_ranged:
		ranged_names = resolved_ranged
	elif has_profile:
		for wname in profile.get("weapons", []):
			var w = weapon_index.get(wname, {})
			if w.get("type", "") == "Ranged":
				ranged_names.append(wname)
	# MELEE: the profile's menu (melee resolution is a later task); a legacy
	# non-profiled model has none to enumerate here.
	var melee_names: Array = []
	if has_profile:
		for wname in profile.get("weapons", []):
			var w = weapon_index.get(wname, {})
			if w.is_empty() or w.get("type", "") != "Ranged":
				melee_names.append(wname)
	var ranged_lines: Array = []
	for wname in ranged_names:
		var w = weapon_index.get(wname, {})
		if w.is_empty():
			ranged_lines.append("• %s" % wname)
		else:
			ranged_lines.append("• %s [color=#888888]%s\"  A%s BS%s S%s AP%s D%s[/color]" % [
				w.get("name", wname), w.get("range", "-"), w.get("attacks", "-"),
				w.get("ballistic_skill", "-"), w.get("strength", "-"), w.get("ap", "0"), w.get("damage", "-")])
	var melee_lines: Array = []
	for wname in melee_names:
		var w = weapon_index.get(wname, {})
		if w.is_empty():
			melee_lines.append("• %s" % wname)
		else:
			melee_lines.append("• %s [color=#888888]A%s WS%s S%s AP%s D%s[/color]" % [
				w.get("name", wname), w.get("attacks", "-"), w.get("weapon_skill", "-"),
				w.get("strength", "-"), w.get("ap", "0"), w.get("damage", "-")])
	# Header separates the per-model block from the unit summary above.
	var mid_str = model.get("id", model_id)
	var block = "\n[color=#D49761]──────────[/color]\n"
	block += "[b][color=#E8C86A]%s[/color][/b] [color=#888888](%s)[/color]" % [label, mid_str]
	# The hovered model's OWN wounds, when they differ from the squad stat line
	# above (e.g. a 2W Runtherd in a W:1 Gretchin mob) — otherwise the header's
	# unit-level "W:1" misrepresents this model.
	var m_w_max = int(model.get("wounds", 0))
	var m_w_cur = int(model.get("current_wounds", m_w_max))
	var unit_w = int(unit.get("meta", {}).get("stats", {}).get("wounds", 0))
	if m_w_max > 0 and (m_w_max != unit_w or m_w_cur != m_w_max):
		block += "  [color=#9BD49B]W:%d/%d[/color]" % [m_w_cur, m_w_max]
	# Model-specific stat overrides (BS/WS/Sv/W/OC differing from the squad).
	var overrides = profile.get("stats_override", {})
	if not overrides.is_empty():
		var ov_parts: Array = []
		for k in overrides:
			ov_parts.append("%s %s" % [str(k).capitalize(), str(overrides[k])])
		block += "\n[color=#9BD49B]%s[/color]" % ", ".join(ov_parts)
	for l in ranged_lines:
		block += "\n" + l
	for l in melee_lines:
		block += "\n" + l
	return block

func _build_status_marker_hover_text(unit: Dictionary, unit_id: String = "") -> String:
	# Returns a BBCode block explaining every status marker currently drawn on
	# this unit's tokens (see TokenVisual/TokenDrawUtils), or "" when unmarked.
	# Each entry names the on-board visual so the player can map marker -> meaning.
	var flags = unit.get("flags", {})
	var lines: Array = []
	# T-096 red ring + "!" badge — battle-shock (the one players ask about most).
	if flags.get("battle_shocked", false):
		lines.append("[color=#FF4A3A][b]! Battle-shocked[/b][/color] [color=#888888](red ring)[/color]")
		lines.append("[color=#CC9A93]Failed a Battle-shock test (Below Half-strength) or was shocked by an effect (e.g. emergency disembark).[/color]")
		lines.append("[color=#CC9A93]OC 0 — cannot hold objectives; cannot use Stratagems; cannot start Actions; Desperate Escape tests fail on 1-3.[/color]")
		lines.append("[color=#CC9A93]Tests again at the start of its next Command phase.[/color]")
	# Codex: Adeptus Custodes MARTIAL KA'TAH (CustodesKatah.gd): the readied
	# token and the ka'tah effects active on the unit.
	var cus11e_katah = load("res://scripts/codex/custodes/CustodesKatah.gd")
	if cus11e_katah.unit_dict_readied(unit):
		lines.append("[color=#DBAE38][b]◆ Readied[/b][/color] [color=#888888](gold K badge)[/color] [color=#AAAAAA]— Martial Ka'tah: can use one ka'tah ability[/color]")
	for cus11e_kid in cus11e_katah.active_katahs(unit):
		lines.append("[color=#DBAE38][b]%s[/b][/color] [color=#AAAAAA]— %s[/color]" % [cus11e_katah.katah_display_name(cus11e_kid), cus11e_katah.katah_short(cus11e_kid)])
	# LV-3: a riled-up Ork unit (11e Waaagh! / DREAD POWER) — otherwise only the
	# Game Log said so, and the player could not tell the stratagem took effect.
	if flags.get("ork11e_riled_up", false) or flags.get("waaagh_active", false):
		var fam_rl = get_node_or_null("/root/FactionAbilityManager")
		var rl_summary: String = str(fam_rl.waaagh_effects_summary()) if fam_rl != null else ""
		# LV2-E1: the 11e summary starts with "riled up:" — under the "Riled up"
		# title that read "Riled up — riled up: 5+ invuln, …". Keep the effects.
		for rl_prefix in ["riled up:", "waaagh!:"]:
			if rl_summary.to_lower().begins_with(rl_prefix):
				rl_summary = rl_summary.substr(rl_prefix.length()).strip_edges()
		var rl_title := "Riled up" if GameConstants.edition >= 11 else "Waaagh!"
		if rl_summary == "":
			lines.append("[color=#7FD13B][b]%s[/b][/color]" % rl_title)
		else:
			lines.append("[color=#7FD13B][b]%s[/b][/color] [color=#AAAAAA]— %s[/color]" % [rl_title, rl_summary])
	# Fought overlay (dim + green check) supersedes the engaged badge on the token.
	if flags.get("has_fought", false):
		lines.append("[color=#6FBF6F][b]Fought[/b][/color] [color=#888888](green check)[/color] [color=#AAAAAA]— has fought this turn[/color]")
	elif flags.get("is_engaged", false):
		var prio = int(flags.get("fight_priority", 1))
		var prio_text = ""
		if prio == 0:
			prio_text = " [color=#E8C86A](Fights First)[/color]"
		elif prio == 2:
			prio_text = " [color=#999999](Fights Last)[/color]"
		lines.append("[color=#DDDDDD][b]Engaged[/b][/color] [color=#888888](swords badge)[/color] [color=#AAAAAA]— within Engagement Range of an enemy[/color]%s" % prio_text)
	# Colored tick bar under the base — mirrors TokenDrawUtils.draw_status_tick colors.
	var actions: Array = []
	if flags.get("has_charged", false) or flags.get("charged_this_turn", false):
		actions.append("[color=#E68019]Charged[/color]")
	if str(flags.get("performed_action", "")) != "":
		actions.append("[color=#B24DE6]Action: %s[/color]" % str(flags.get("performed_action", "")).capitalize())
	if flags.get("has_shot", false):
		actions.append("[color=#3399E6]Shot[/color]")
	if flags.get("advanced", false):
		actions.append("[color=#4DCC4D]Advanced[/color]")
	elif flags.get("fell_back", false):
		actions.append("[color=#4DCC4D]Fell Back[/color]")
	elif flags.get("moved", false):
		actions.append("[color=#4DCC4D]Moved[/color]")
	if actions.size() > 0:
		lines.append("[color=#AAAAAA]This turn:[/color] " + ", ".join(actions) + " [color=#888888](bar under base)[/color]")
	# Secondary-mission target rings (Marked for Death crosshair, Beacon ring).
	var mfd = str(flags.get("marked_for_death", ""))
	if mfd != "":
		var mfd_color = "#FF6655" if mfd == "alpha" else "#E6B333"
		lines.append("[color=%s][b]Marked for Death (%s)[/b][/color] [color=#AAAAAA]— the marking player scores VP if this unit is destroyed[/color]" % [mfd_color, mfd.capitalize()])
	if flags.get("beacon", false):
		lines.append("[color=#39D6FF][b]Beacon[/b][/color] [color=#AAAAAA]— designated unit for the Beacon secondary mission[/color]")
	if lines.is_empty():
		return ""
	return "\n" + "\n".join(lines)

func _position_token_hover(screen_pos: Vector2) -> void:
	if not _token_hover_tooltip:
		return
	_token_hover_tooltip.reset_size()
	var pos = Vector2(screen_pos.x + 16, screen_pos.y - 10)
	# Keep the tooltip on screen: flip to the left of the cursor at the right
	# edge, clamp vertically. Size can lag a frame for fresh text; the next
	# mouse-motion re-clamp corrects any residual overflow.
	var vp_size = get_viewport().get_visible_rect().size
	var tip_size = _token_hover_tooltip.size
	if pos.x + tip_size.x > vp_size.x - 4.0:
		pos.x = screen_pos.x - tip_size.x - 16
	pos.x = max(pos.x, 4.0)
	pos.y = clamp(pos.y, 4.0, max(4.0, vp_size.y - tip_size.y - 4.0))
	_token_hover_tooltip.position = pos

func _hide_token_hover() -> void:
	_token_hover_unit_id = ""
	_token_hover_model_id = ""
	if _token_hover_tooltip:
		_token_hover_tooltip.visible = false


## Drop the card AND forget what it was counting down to. Every "the cursor is
## not on a hoverable model any more" path uses this; the hand-off between two
## models uses the bare _hide_token_hover so the dwell state survives.
func _reset_token_hover() -> void:
	_hide_token_hover()
	_cancel_token_hover_dwell()


func _cancel_token_hover_dwell() -> void:
	_token_hover_pending_unit_id = ""
	_token_hover_pending_model_id = ""
	_token_hover_dwell_left = 0.0


## Per-frame half of the dwell: mouse motion arms the countdown, stillness runs
## it out. Ticked from _process because the card has to appear while NO input is
## arriving — that is the whole point of "hover and keep still".
func _tick_token_hover_dwell(delta: float) -> void:
	# The button state has to be POLLED, not just read off motion events: a drag
	# can start with a press and no motion at all, and once a model is in hand
	# the phase controllers (Movement / Charge / Fight) mark the motion events
	# handled, so _check_token_hover never hears another word about the cursor.
	# Without this the card raised before the grab just sat there for the whole
	# drag — the exact obstruction this dwell exists to remove.
	if Input.get_mouse_button_mask() != 0:
		if _token_hover_unit_id != "" or _token_hover_pending_unit_id != "":
			_reset_token_hover()
		return
	if _token_hover_pending_unit_id == "":
		return
	_token_hover_dwell_left -= delta
	if _token_hover_dwell_left > 0.0:
		return
	var at := _token_hover_dwell_anchor
	_cancel_token_hover_dwell()
	# Re-run the hit test rather than trusting the armed target: the board can
	# pan/zoom or a model can die during the countdown. Test at the ANCHOR — the
	# position the last motion event reported — not Viewport.get_mouse_position():
	# the OS cursor is clamped to the window, so a token the view has scrolled
	# off-screen reads back at the clamped edge and the hit test finds nothing.
	# Nothing has moved since the anchor was set; that is what the dwell means.
	_check_token_hover(at, true)

func _on_unit_selected(index: int) -> void:
	# Hide hover tooltip when a unit is selected for deployment
	_hide_deploy_hover_tooltip()
	_hovered_deploy_unit_id = ""

	if deployment_controller and deployment_controller.is_placing() and current_phase == GameStateData.Phase.DEPLOYMENT:
		# DEPLOY-CYCLE: the unit list stays visible while placing, so the player
		# can click another row (or LB/RB-cycle onto it) to change their mind —
		# allowed only until the first model of the current unit is placed.
		var clicked_id = unit_list.get_item_metadata(index)
		if not (clicked_id is String) or clicked_id == "":
			return
		if not _deploy_try_switch_unit(clicked_id):
			return
		# Current unit was reset — fall through and deploy the clicked unit.

	# Block selection during AI player's turn
	var ai_player_node = get_node_or_null("/root/AIPlayer")
	if ai_player_node and ai_player_node.is_ai_player(GameState.get_active_player()):
		print("Main: Blocking unit selection - AI player's turn")
		return

	# In multiplayer deployment, block selection if it's not your turn
	if current_phase == GameStateData.Phase.DEPLOYMENT:
		var network_manager = get_node_or_null("/root/NetworkManager")
		if network_manager and network_manager.is_networked() and not network_manager.is_local_player_turn():
			print("Main: Blocking unit selection - not your turn")
			return

	var unit_id = unit_list.get_item_metadata(index)

	# Defensive: transport "Carrying" sub-rows are disabled/non-selectable and
	# carry a dict metadata, so they should never reach here — but if one does,
	# ignore it rather than treating the dict as a unit id.
	if not (unit_id is String) or unit_id == "":
		return

	# Show detailed stats in bottom panel
	var unit_data = GameState.get_unit(unit_id)
	print("Main: Unit selected - ", unit_id)
	print("Main: Unit data available - ", unit_data != null)
	print("Main: Unit stats panel available - ", unit_stats_panel != null)

	# Update transport panel for selected unit
	update_transport_panel(unit_id)

	if unit_data and unit_stats_panel:
		# Try the programmatic display_unit function stored as metadata
		var display_func = unit_stats_panel.get_meta("display_unit", null)
		if display_func:
			print("Main: Calling programmatic display_unit function")
			display_func.call(unit_data)
		elif unit_stats_panel.has_method("display_unit"):
			print("Main: Calling display_unit method")
			unit_stats_panel.display_unit(unit_data)
		else:
			print("Main: No display_unit method available!")
	
	# Handle unit selection based on current phase
	if current_phase == GameStateData.Phase.DEPLOYMENT and deployment_controller:
		# Reserves are declared in Formations phase — no reserves button during deployment

		# Auto-assign unit color if not yet set (letter mode)
		var existing_color = GameState.get_unit_color(unit_id)
		if existing_color == Color.TRANSPARENT:
			GameState.auto_assign_unit_color(unit_id)

		# Check if this is a transport unit
		var unit_keywords = unit_data.get("meta", {}).get("keywords", [])
		if "TRANSPORT" in unit_keywords:
			# For transports, show dialog to select units to embark
			_show_transport_deployment_dialog(unit_id)
		else:
			# For non-transport units, deploy normally
			deployment_controller.begin_deploy(unit_id)
			show_unit_card(unit_id)
			# DEPLOY-CYCLE: keep the unit list visible while placing so the
			# player can still see (and switch) who to deploy. Deferred so the
			# ItemList is not rebuilt from inside its own item_selected signal.
			unit_list.visible = true
			refresh_unit_list.call_deferred()
	elif current_phase == GameStateData.Phase.SCOUT:
		# ISS-067 (11e 24.31): a reserve Scout unit is set up wholly within its
		# deployment zone instead of making a scout move.
		if GameState.get_unit(unit_id).get("status", 0) == GameStateData.UnitStatus.IN_RESERVES:
			_begin_scout_reserves_placement(unit_id)
			return
		# Clean up any previous active scout move before starting a new one
		if _scout_active_unit_id != "" and _scout_active_unit_id != unit_id:
			_scout_reset_previous_unit(_scout_active_unit_id)

		# Begin scout move for the selected unit
		_scout_active_unit_id = unit_id
		show_unit_card(unit_id)
		var scout_dist = GameState.get_scout_distance(unit_id)
		_scout_move_distance = scout_dist
		print("Main: Scout unit selected: ", unit_id, " (Scout %d\")" % int(scout_dist))

		# Send BEGIN_SCOUT_MOVE action
		var scout_action = {
			"type": "BEGIN_SCOUT_MOVE",
			"unit_id": unit_id,
			"player": GameState.get_active_player()
		}
		var scout_result = NetworkIntegration.route_action(scout_action)
		var phase_inst = PhaseManager.get_current_phase_instance()
		var already_active = phase_inst and phase_inst.get("active_scout_moves") and phase_inst.active_scout_moves.has(unit_id)
		if scout_result.get("success", false) or already_active:
			status_label.text = "Scout move: Drag models up to %d\" (must end >9\" from enemies)" % int(scout_dist)
			# Show confirm/skip buttons
			_setup_scout_unit_card_buttons(unit_id)
			# Highlight the selected unit's models on the board
			_scout_highlight_active_unit(unit_id, scout_dist)
		else:
			print("Main: BEGIN_SCOUT_MOVE failed: ", scout_result.get("errors", ["Scout move failed"]))
			status_label.text = "Error: " + str(scout_result.get("errors", ["Scout move failed"]))
			# Only clear cached unit id if the phase truly has no active scout
			# for it. Otherwise we'd silently break Confirm/Skip for a unit
			# the phase still considers "in progress".
			_scout_active_unit_id = ""

	elif current_phase == GameStateData.Phase.MOVEMENT and movement_controller:
		# Reinforcement placement lock: same switch rules as deployment while
		# a reserve unit is being placed (see _reinforcement_try_switch_unit).
		if not _reinforcement_try_switch_unit(unit_id):
			update_ui()
			return
		# Check if this is a reserve unit arriving as reinforcement
		var selected_unit = GameState.get_unit(unit_id)
		if selected_unit.get("status", 0) == GameStateData.UnitStatus.IN_RESERVES:
			# Skip attached characters — they arrive with their bodyguard automatically.
			# NULL-safe: saves serialize "attached_to": null for unattached units,
			# and get(..., "") returns that null (the key exists), which used to
			# pass the != "" check and block selecting ANY reserve unit from a
			# loaded save (mouse and pad alike).
			var attached_to = selected_unit.get("attached_to", null)
			if attached_to != null and str(attached_to) != "":
				var bg_name = GameState.get_unit(attached_to).get("meta", {}).get("name", attached_to)
				print("Main: Attached character selected — will arrive with bodyguard %s" % bg_name)
				var toast_mgr = get_node_or_null("/root/ToastManager")
				if toast_mgr:
					toast_mgr.show_info("This character will arrive with %s" % bg_name)
				return

			print("Main: Reserve unit selected for reinforcement: ", unit_id)
			# P2-80: If unit has Deep Strike but is in Strategic Reserves, offer choice.
			# NULL-safe: loaded saves can carry "reserve_type": null.
			var reserve_type = selected_unit.get("reserve_type", "strategic_reserves")
			if reserve_type == null:
				reserve_type = "strategic_reserves"
			if reserve_type == "strategic_reserves" and GameState.unit_has_deep_strike(unit_id):
				print("Main: P2-80 — Unit has Deep Strike from Strategic Reserves, showing placement choice dialog")
				_show_deep_strike_placement_dialog(unit_id)
			else:
				_begin_reinforcement_placement(unit_id)
			return

		# Check if unit is embarked - route to disembark flow instead of normal move
		if selected_unit.get("embarked_in", null) != null:
			print("Main: Embarked unit selected, routing to disembark flow: ", unit_id)
			movement_controller.active_unit_id = unit_id
			movement_controller._handle_embarked_unit_selected(unit_id)
			update_ui()
			return

		# Pass unit selection to MovementController
		movement_controller.active_unit_id = unit_id
		print("Selected unit for movement: ", unit_id)

		# AUTO-START NORMAL MOVE FOR EASIER TESTING
		# In production, user would click a movement type button
		print("Auto-starting Normal Move for easier testing...")
		var action = {
			"type": "BEGIN_NORMAL_MOVE",
			"actor_unit_id": unit_id,
			"payload": {}
		}
		_on_movement_action_requested(action)
		status_label.text = "Drag models to move them (Normal Move mode)"

	update_ui()

func _on_unit_stats_panel_unit_selected(unit_id: String, is_enemy: bool) -> void:
	var unit_data = GameState.get_unit(unit_id)
	if not unit_data:
		print("Main: Unit not found - ", unit_id)
		return
	
	print("Main: Unit selected from bottom panel - ", unit_id, " (enemy: ", is_enemy, ")")
	
	# Show the unit card with unit info (but not during movement phase)
	if current_phase != GameStateData.Phase.MOVEMENT:
		show_unit_card(unit_id)
	
	# Handle selection based on phase and unit ownership
	if not is_enemy:  # Player unit selected
		# Handle unit selection based on current phase
		if current_phase == GameStateData.Phase.DEPLOYMENT and deployment_controller:
			# DEPLOY-CYCLE: same switch rules as the right-panel list — blocked
			# once models of the in-progress unit have been placed.
			if not _deploy_try_switch_unit(unit_id):
				update_ui()
				return
			# Check if this is a transport unit
			var unit_keywords = unit_data.get("meta", {}).get("keywords", [])
			if "TRANSPORT" in unit_keywords:
				# For transports, show dialog to select units to embark
				_show_transport_deployment_dialog(unit_id)
			else:
				# For non-transport units, deploy normally
				deployment_controller.begin_deploy(unit_id)
				# DEPLOY-CYCLE: the unit list stays visible while placing. The
				# card was shown before begin_deploy on this path, so refresh it
				# now that the picker/formation rows exist.
				update_unit_card_buttons()
				unit_list.visible = true
				refresh_unit_list.call_deferred()
		elif current_phase == GameStateData.Phase.SCOUT:
			# Scout unit selected from bottom panel - trigger same logic as right panel
			# ISS-067 (11e 24.31): reserve Scout units deploy into their DZ.
			if GameState.get_unit(unit_id).get("status", 0) == GameStateData.UnitStatus.IN_RESERVES:
				_begin_scout_reserves_placement(unit_id)
				return
			# Clean up any previous active scout move before starting a new one
			if _scout_active_unit_id != "" and _scout_active_unit_id != unit_id:
				_scout_reset_previous_unit(_scout_active_unit_id)
			_scout_active_unit_id = unit_id
			var scout_dist_bp = GameState.get_scout_distance(unit_id)
			_scout_move_distance = scout_dist_bp
			var scout_action_bp = {
				"type": "BEGIN_SCOUT_MOVE",
				"unit_id": unit_id,
				"player": GameState.get_active_player()
			}
			var scout_result_bp = NetworkIntegration.route_action(scout_action_bp)
			var phase_inst_bp = PhaseManager.get_current_phase_instance()
			var already_active_bp = phase_inst_bp and phase_inst_bp.get("active_scout_moves") and phase_inst_bp.active_scout_moves.has(unit_id)
			if scout_result_bp.get("success", false) or already_active_bp:
				status_label.text = "Scout move: Drag models up to %d\" (must end >9\" from enemies)" % int(scout_dist_bp)
				_setup_scout_unit_card_buttons(unit_id)
				_scout_highlight_active_unit(unit_id, scout_dist_bp)
			else:
				_scout_active_unit_id = ""
		elif current_phase == GameStateData.Phase.MOVEMENT and movement_controller:
			# Reinforcement placement lock: same switch rules as deployment
			# while a reserve unit is being placed.
			if not _reinforcement_try_switch_unit(unit_id):
				update_ui()
				return
			# Check if unit is embarked - route to disembark flow instead of normal move
			if unit_data.get("embarked_in", null) != null:
				print("Main: Embarked unit selected from stats panel, routing to disembark flow: ", unit_id)
				movement_controller.active_unit_id = unit_id
				movement_controller._handle_embarked_unit_selected(unit_id)
				return

			# Pass unit selection to MovementController
			movement_controller.active_unit_id = unit_id
			print("Selected unit for movement: ", unit_id)
			# REMOVED: update_movement_card_buttons() - MovementController handles its own UI

			# AUTO-START NORMAL MOVE FOR EASIER TESTING
			print("Auto-starting Normal Move for easier testing...")
			var action = {
				"type": "BEGIN_NORMAL_MOVE",
				"actor_unit_id": unit_id,
				"payload": {}
			}
			_on_movement_action_requested(action)
			status_label.text = "Drag models to move them (Normal Move mode)"
	else:  # Enemy unit selected
		# For enemy units, just show the card for viewing
		print("Enemy unit selected for viewing: ", unit_id)
		# Could add additional enemy-specific functionality here

	update_ui()

func _on_unit_stats_panel_visibility_changed(panel_is_visible: bool) -> void:
	# Adjust HUD_Right and HUD_Left bottom offset based on unit stats panel visibility.
	# The pad-mode hint-strip inset stacks on top of the stats-panel reservation
	# (see _apply_pad_bottom_inset).
	_stats_panel_reserving_bottom = panel_is_visible
	_apply_pad_bottom_inset()
	print("Main: HUD side panels bottom offset re-applied (stats panel visible: ", panel_is_visible, ")")

func show_unit_card(unit_id: String) -> void:
	var unit_data = GameState.get_unit(unit_id)
	unit_name_label.text = unit_data["meta"]["name"]
	keywords_label.text = "Keywords: " + ", ".join(unit_data["meta"]["keywords"])

	# Show what a transport is carrying while it is being placed, matching the
	# selection list. The label autowraps, so each embarked unit stays readable
	# and the card simply grows taller as needed.
	if transport_contents_label:
		if unit_data.has("transport_data"):
			var carrying_lines = _get_transport_contents_lines(unit_data)
			if carrying_lines.size() > 0:
				transport_contents_label.text = "Carrying:\n  • " + "\n  • ".join(carrying_lines)
			else:
				transport_contents_label.text = "Carrying: (empty)"
			transport_contents_label.visible = true
		else:
			transport_contents_label.visible = false

	unit_card.visible = true
	update_unit_card_buttons()

func update_unit_card_buttons() -> void:
	# DEPLOY-CYCLE: keep the D-pad ▶ row marker and the formation toggle row in
	# sync with the live placement (also clears the marker outside deployment).
	_update_deploy_row_highlight()
	match current_phase:
		GameStateData.Phase.DEPLOYMENT:
			if deployment_controller:
				var current_unit_id = deployment_controller.get_current_unit()
				if current_unit_id and current_unit_id != "":
					var unit_data = GameState.get_unit(current_unit_id)
					if unit_data and unit_data.has("models"):
						var placed = deployment_controller.get_placed_count()
						var total = deployment_controller.get_total_model_count()

						models_label.text = "Models: %d/%d" % [placed, total]
						
						# Show buttons based on deployment progress
						undo_button.visible = placed > 0  # Per-model undo
						reset_button.visible = placed > 0  # Full-unit reset
						confirm_button.visible = placed == total
					else:
						# No active deployment, hide buttons
						undo_button.visible = false
						reset_button.visible = false
						confirm_button.visible = false
				else:
					# No unit being deployed, hide deployment buttons
					undo_button.visible = false
					reset_button.visible = false
					confirm_button.visible = false
		
		GameStateData.Phase.SCOUT:
			# ISS-067 (11e 24.31): scout-reserves placement uses deployment-style buttons.
			if deployment_controller and deployment_controller.is_scout_reserves_mode and deployment_controller.is_placing():
				var placed = deployment_controller.get_placed_count()
				var total = deployment_controller.get_total_model_count()
				models_label.text = "Models: %d/%d — set up wholly in your DZ" % [placed, total]
				undo_button.visible = placed > 0
				reset_button.visible = placed > 0
				confirm_button.visible = placed == total
				unit_card.visible = true
				return
			# Scout phase buttons are managed by _setup_scout_unit_card_buttons
			# Just hide default buttons here; they'll be set up when a unit is selected
			if _scout_active_unit_id == "":
				undo_button.visible = false
				reset_button.visible = false
				confirm_button.visible = false
				models_label.text = "Select a unit to begin scout move"

		GameStateData.Phase.MOVEMENT:
			# During reinforcement placement, show deployment-style buttons
			if deployment_controller and deployment_controller.is_reinforcement_mode and deployment_controller.is_placing():
				var current_unit_id = deployment_controller.get_current_unit()
				if current_unit_id and current_unit_id != "":
					var unit_data = GameState.get_unit(current_unit_id)
					if unit_data and unit_data.has("models"):
						var placed = deployment_controller.get_placed_count()
						var total = deployment_controller.get_total_model_count()
						models_label.text = "Models: %d/%d" % [placed, total]
						undo_button.visible = placed > 0
						reset_button.visible = placed > 0
						confirm_button.visible = placed == total
						unit_card.visible = true
						return
			# Default: MovementController manages its own UI
			unit_card.visible = false

func update_movement_card_buttons() -> void:
	if not movement_controller:
		return
	
	# EARLY EXIT: Don't show UnitCard during movement phase
	if current_phase == GameStateData.Phase.MOVEMENT:
		unit_card.visible = false
		return
	
	# Show movement buttons if there's an active move
	if movement_controller.active_unit_id != "":
		var unit_data = GameState.get_unit(movement_controller.active_unit_id)
		unit_name_label.text = unit_data.get("meta", {}).get("name", movement_controller.active_unit_id)
		
		# Show movement mode and cap
		var mode = movement_controller.active_mode
		var cap = movement_controller.move_cap_inches
		
		if mode != "":
			keywords_label.text = "Mode: %s" % mode
			models_label.text = "Move Cap: %.1f\" - Drag models to move" % cap
		else:
			keywords_label.text = "Select movement type:"
			models_label.text = "Normal Move / Advance / Fall Back"
		
		# Show/hide buttons based on move state
		# Try to get active_moves from the phase if it's a MovementPhase
		var has_model_moves = false
		if movement_controller.current_phase:
			# MovementPhase should have active_moves as a property
			if movement_controller.current_phase.get("active_moves") != null:
				var active_moves = movement_controller.current_phase.active_moves
				var move_data = active_moves.get(movement_controller.active_unit_id, {})
				has_model_moves = not move_data.get("model_moves", []).is_empty()
		
		undo_button.visible = has_model_moves
		reset_button.visible = has_model_moves
		confirm_button.visible = has_model_moves  # Can confirm if any moves made
		
		unit_card.visible = true
	else:
		# Hide unit card when no active move
		unit_card.visible = false
	
	# Update main status label
	update_ui()

func _on_undo_pressed() -> void:
	match current_phase:
		GameStateData.Phase.SCOUT:
			# ISS-067 (11e 24.31): per-model undo during scout-reserves placement.
			if deployment_controller and deployment_controller.is_scout_reserves_mode and deployment_controller.is_placing():
				if deployment_controller.undo_last_model():
					update_unit_card_buttons()
					update_ui()
		GameStateData.Phase.DEPLOYMENT:
			if deployment_controller:
				# Per-model undo: remove only the last placed model
				var undone = deployment_controller.undo_last_model()
				if undone:
					update_ui()
				else:
					# Nothing left to undo — no-op (unit stays selected)
					pass
		GameStateData.Phase.MOVEMENT:
			# Route to deployment controller during reinforcement placement
			if deployment_controller and deployment_controller.is_reinforcement_mode and deployment_controller.is_placing():
				var undone = deployment_controller.undo_last_model()
				if undone:
					update_unit_card_buttons()
					update_ui()
			elif movement_controller and movement_controller.active_unit_id != "":
				print("Undo button pressed for unit: ", movement_controller.active_unit_id)
				var action = {
					"type": "UNDO_LAST_MODEL_MOVE",
					"actor_unit_id": movement_controller.active_unit_id,
					"payload": {}
				}
				_on_movement_action_requested(action)

func _on_reset_pressed() -> void:
	match current_phase:
		GameStateData.Phase.SCOUT:
			# ISS-067 (11e 24.31): reset scout-reserves placement (re-place from scratch).
			if deployment_controller and deployment_controller.is_scout_reserves_mode and deployment_controller.is_placing():
				var reset_unit_id = deployment_controller.unit_id
				deployment_controller.reset_unit()
				if reset_unit_id != "":
					_begin_scout_reserves_placement(reset_unit_id)
				update_unit_card_buttons()
				update_ui()
		GameStateData.Phase.DEPLOYMENT:
			if deployment_controller:
				# Save unit_id before reset clears it
				var reset_unit_id = deployment_controller.unit_id
				# Full-unit reset: clears all placed models and resets placement state
				deployment_controller.reset_unit()
				# Re-select the same unit so user can immediately place again
				if reset_unit_id != "":
					deployment_controller.begin_deploy(reset_unit_id)
				update_unit_card_buttons()
				update_ui()
		GameStateData.Phase.MOVEMENT:
			# Route to deployment controller during reinforcement placement
			if deployment_controller and deployment_controller.is_reinforcement_mode and deployment_controller.is_placing():
				var reset_unit_id = deployment_controller.unit_id
				deployment_controller.reset_unit()
				if reset_unit_id != "" and reset_unit_id == _rapid_ingress_unit_id:
					# 15.07: a Rapid Ingress set-up restarts AS a Rapid Ingress
					# set-up — restarting it as an ordinary reinforcement also
					# connected _on_reinforcement_confirmed, so Confirm then sent
					# PLACE_REINFORCEMENT alongside the Rapid Ingress placement.
					print("Main: Reset during the Rapid Ingress set-up of %s — restarting it" % reset_unit_id)
					_begin_rapid_ingress_placement(reset_unit_id)
				elif reset_unit_id != "":
					_begin_reinforcement_placement(reset_unit_id)
				update_unit_card_buttons()
				update_ui()
			elif movement_controller and movement_controller.active_unit_id != "":
				print("Reset button pressed for unit: ", movement_controller.active_unit_id)
				var action = {
					"type": "RESET_UNIT_MOVE",
					"actor_unit_id": movement_controller.active_unit_id,
					"payload": {}
				}
				_on_movement_action_requested(action)

func _on_confirm_pressed() -> void:
	match current_phase:
		GameStateData.Phase.DEPLOYMENT:
			if deployment_controller:
				deployment_controller.confirm()
		GameStateData.Phase.SCOUT:
			# ISS-067 (11e 24.31): confirm scout-reserves placement.
			if deployment_controller and deployment_controller.is_scout_reserves_mode and deployment_controller.is_placing():
				print("Confirm button pressed for scout-reserves placement")
				deployment_controller.confirm()
		GameStateData.Phase.MOVEMENT:
			# Route to deployment controller during reinforcement placement
			if deployment_controller and deployment_controller.is_reinforcement_mode and deployment_controller.is_placing():
				print("Confirm button pressed for reinforcement placement")
				deployment_controller.confirm()
			elif movement_controller and movement_controller.active_unit_id != "":
				print("Confirm button pressed for unit: ", movement_controller.active_unit_id)
				var action = {
					"type": "CONFIRM_UNIT_MOVE",
					"actor_unit_id": movement_controller.active_unit_id,
					"payload": {}
				}
				_on_movement_action_requested(action)

func _on_unit_confirmed() -> void:
	# Hide coherency warning when unit is confirmed
	if coherency_banner and is_instance_valid(coherency_banner):
		coherency_banner.visible = false
	unit_card.visible = false
	unit_list.visible = true
	refresh_unit_list()
	update_ui()
	# The placement session just ended, so the ☰ chip must stop promising
	# "Confirm Unit" (see PadRouter.HINTS_DEPLOY_STAGED).
	_refresh_pad_start_meaning()

func _on_models_placed_changed() -> void:
	print("Main: ⚠️ _on_models_placed_changed() called")
	DebugLogger.info("Models placed changed signal received", {})

	update_unit_card_buttons()

	print("Main: Calling update_ui() after models_placed_changed")
	update_ui()

	# Placing the LAST model is what flips ☰ from "no chip" to "Confirm Unit".
	# Driven off the signal rather than PadRouter's own input tail so a mouse
	# placement updates the pad hint bar too (the reported confusion came from
	# the chip and the button disagreeing about what ☰ does).
	_refresh_pad_start_meaning()

	# Check if all units are deployed now
	var all_units_deployed = GameState.all_units_deployed()
	print("Main: ⚠️ After update_ui - all_units_deployed: ", all_units_deployed, " button_disabled: ", phase_action_button.disabled)
	DebugLogger.info("After models_placed update_ui", {
		"all_units_deployed": all_units_deployed,
		"button_disabled": phase_action_button.disabled,
		"button_text": phase_action_button.text,
		"button_visible": phase_action_button.visible
	})

func _on_deployment_side_changed(player: int) -> void:
	refresh_unit_list()
	_refresh_saved_deployment_place_button()
	update_ui()
	update_deployment_zone_visibility()

	# P2-44: Flash border on deployment side change
	if _player_turn_border:
		_player_turn_border.flash_turn_swap(player)
		_last_active_player = player

	# T5-UX10: Auto-zoom to the new active player's deployment zone on turn switch
	print("T5-UX10: Deployment side changed to Player %d — auto-zooming" % player)
	focus_on_deployment_zone(player)

	# T5-MP6: Show toast notification when deployment turn switches in multiplayer
	var network_manager = get_node_or_null("/root/NetworkManager")
	if network_manager and network_manager.is_networked():
		var is_my_turn = network_manager.is_local_player_turn()
		if is_my_turn:
			ToastManager.show_toast("Your turn to deploy!", Color(0.2, 0.8, 0.2), 3.0)
			print("Main: Toast — your turn to deploy (Player %d)" % player)
		else:
			var opponent_role = "Defender" if player == 1 else "Attacker"
			ToastManager.show_toast("Waiting for Player %d (%s) to deploy..." % [player, opponent_role], _WhiteDwarfTheme.WH_GOLD, 3.0)
			print("Main: Toast — waiting for opponent (Player %d) to deploy" % player)

func _on_deployment_complete() -> void:
	status_label.text = "Deployment complete!"
	phase_action_button.disabled = false
	# P2-40: Hide deployment log panel when deployment is done
	_hide_deployment_log_panel()

# ========================================
# P2-40: Opponent Deployment Notifications
# ========================================

func _on_phase_action_for_deployment_log(result: Dictionary) -> void:
	"""P2-40: Handle deployment actions via GameManager.result_applied — show camera pan, toast, and log entry"""
	var action_type = result.get("action_type", "")

	# Only care about deployment-related actions
	if action_type != "DEPLOY_UNIT":
		return

	# Only during deployment phase
	if current_phase != GameStateData.Phase.DEPLOYMENT:
		return

	var action_data = result.get("action_data", {})
	var unit_id = action_data.get("unit_id", "")
	var player = action_data.get("player", 0)
	if unit_id == "" or player == 0:
		return

	var unit = GameState.get_unit(unit_id)
	if unit.is_empty():
		return

	var unit_name = unit.get("meta", {}).get("name", unit_id)

	# Get the unit's deployed position (first alive model)
	var deploy_pos: Vector2 = Vector2.ZERO
	var has_pos = false
	for model in unit.get("models", []):
		if model.get("alive", true):
			var pos = model.get("position", null)
			if pos != null:
				if pos is Dictionary:
					deploy_pos = Vector2(pos.get("x", 0), pos.get("y", 0))
				elif pos is Vector2:
					deploy_pos = pos
				has_pos = true
				break

	# Always add to deployment log (both local and remote deployments)
	_add_deployment_log_entry(player, unit_name, deploy_pos)

	# Check if this is the opponent's deployment (not local player's)
	var network_manager = get_node_or_null("/root/NetworkManager")
	var is_opponent_deploy = false
	if network_manager and network_manager.is_networked():
		var local_player = network_manager.get_local_player()
		is_opponent_deploy = (player != local_player)
	else:
		# Single player vs AI: check if AI deployed
		var ai_player = get_node_or_null("/root/AIPlayer")
		if ai_player and ai_player.is_ai_player(player):
			is_opponent_deploy = true

	if is_opponent_deploy:
		# Show toast notification
		ToastManager.show_toast("%s deployed" % unit_name, Color(0.9, 0.7, 0.2), 3.0)
		print("P2-40: Opponent deployed %s (Player %d)" % [unit_name, player])

		# Pan camera briefly to show where the unit was placed
		if has_pos:
			focus_on_position_briefly(deploy_pos, 1.5, 0.5)

func _add_deployment_log_entry(player: int, unit_name: String, position: Vector2) -> void:
	"""P2-40: Add an entry to the deployment log panel"""
	_deployment_log_entries.append({
		"player": player,
		"unit_name": unit_name,
		"position": position
	})
	print("P2-40: Deployment log entry added — P%d: %s at %s (total: %d)" % [player, unit_name, position, _deployment_log_entries.size()])

	# Ensure the deployment log panel exists and is visible
	if not _deployment_log_panel:
		_create_deployment_log_panel()
	_deployment_log_panel.visible = true
	_update_deployment_log_display()

func _create_deployment_log_panel() -> void:
	"""P2-40: Create the deployment log panel UI"""
	_deployment_log_panel = PanelContainer.new()
	_deployment_log_panel.name = "DeploymentLogPanel"

	# Style: dark semi-transparent panel
	var style = StyleBoxFlat.new()
	style.bg_color = Color(0.06, 0.06, 0.1, 0.85)
	style.border_color = Color(0.3, 0.3, 0.4, 0.6)
	style.border_width_bottom = 1
	style.border_width_top = 1
	style.border_width_left = 1
	style.border_width_right = 1
	style.corner_radius_top_left = 4
	style.corner_radius_top_right = 4
	style.corner_radius_bottom_left = 4
	style.corner_radius_bottom_right = 4
	style.content_margin_left = 8
	style.content_margin_right = 8
	style.content_margin_top = 6
	style.content_margin_bottom = 6
	_deployment_log_panel.add_theme_stylebox_override("panel", style)

	# Position: bottom-left corner, above the bottom HUD
	_deployment_log_panel.anchor_left = 0.0
	_deployment_log_panel.anchor_right = 0.0
	_deployment_log_panel.anchor_top = 1.0
	_deployment_log_panel.anchor_bottom = 1.0
	_deployment_log_panel.offset_left = 10
	_deployment_log_panel.offset_right = 300
	_deployment_log_panel.offset_top = -280
	_deployment_log_panel.offset_bottom = -50

	# VBox for header + scroll content
	var vbox = VBoxContainer.new()
	vbox.add_theme_constant_override("separation", 4)

	# Header label
	var header = Label.new()
	header.text = "Deployment Log"
	header.add_theme_font_size_override("font_size", 18)
	header.add_theme_color_override("font_color", _WhiteDwarfTheme.WH_GOLD)
	header.horizontal_alignment = HORIZONTAL_ALIGNMENT_CENTER
	vbox.add_child(header)

	# Separator
	var _gsep4 = ColorRect.new()
	_gsep4.custom_minimum_size = Vector2(0, 2)
	_gsep4.color = Color(WhiteDwarfTheme.WH_GOLD.r, WhiteDwarfTheme.WH_GOLD.g, WhiteDwarfTheme.WH_GOLD.b, 0.4)
	_gsep4.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	vbox.add_child(_gsep4)

	# Scrollable log content
	var scroll = ScrollContainer.new()
	scroll.size_flags_vertical = Control.SIZE_EXPAND_FILL
	scroll.horizontal_scroll_mode = ScrollContainer.SCROLL_MODE_DISABLED

	_deployment_log_label = RichTextLabel.new()
	_deployment_log_label.bbcode_enabled = true
	_deployment_log_label.fit_content = true
	_deployment_log_label.scroll_active = false
	_deployment_log_label.add_theme_font_size_override("normal_font_size", 16)
	_deployment_log_label.add_theme_color_override("default_color", Color(0.85, 0.85, 0.85))
	_deployment_log_label.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	scroll.add_child(_deployment_log_label)

	vbox.add_child(scroll)
	_deployment_log_panel.add_child(vbox)

	# Don't intercept mouse events on the panel (allow clicking through)
	_deployment_log_panel.mouse_filter = Control.MOUSE_FILTER_IGNORE
	header.mouse_filter = Control.MOUSE_FILTER_IGNORE
	_deployment_log_label.mouse_filter = Control.MOUSE_FILTER_IGNORE

	add_child(_deployment_log_panel)
	print("P2-40: Deployment log panel created")

func _update_deployment_log_display() -> void:
	"""P2-40: Refresh the deployment log panel content"""
	if not _deployment_log_label:
		return

	var bbcode = ""
	for i in range(_deployment_log_entries.size()):
		var entry = _deployment_log_entries[i]
		var player = entry.player
		var unit_name = entry.unit_name
		var color_hex = "4488ff" if player == 1 else "ff6644"
		var player_label = "P%d" % player
		bbcode += "[color=#888888]%d.[/color] [color=#%s]%s[/color]: %s\n" % [i + 1, color_hex, player_label, unit_name]

	_deployment_log_label.text = bbcode

func _hide_deployment_log_panel() -> void:
	"""P2-40: Hide the deployment log panel (called when deployment ends)"""
	if _deployment_log_panel:
		_deployment_log_panel.visible = false
		print("P2-40: Deployment log panel hidden")

# ========================================
# Formations Phase UI
# ========================================

var formations_dialog: Node = null

func _setup_formations_phase() -> void:
	"""Set up the Formations phase — show the declaration dialog for the local player."""
	print("Main: Setting up Formations phase")
	var is_multiplayer = NetworkIntegration.is_multiplayer_active()
	if is_multiplayer:
		# In multiplayer, each client shows their own player's dialog
		var local_player = NetworkManager.get_local_player()
		print("Main: Multiplayer mode — showing formations dialog for local player %d" % local_player)
		_show_formations_dialog(local_player)
	else:
		# Single player / hotseat — show for active player (starts with player 1)
		var active_player = GameState.get_active_player()
		_show_formations_dialog(active_player)

func _show_formations_dialog(player: int) -> void:
	"""Show the formations declaration dialog for a player."""
	# Clean up any existing dialog. Detach it NOW (queue_free only frees at end
	# of frame) so its stable "FormationsDialog" name is free for the next
	# instance — hotseat opens player 2's dialog while player 1's is still
	# queued for deletion.
	if formations_dialog and is_instance_valid(formations_dialog):
		if formations_dialog.get_parent():
			formations_dialog.get_parent().remove_child(formations_dialog)
		formations_dialog.queue_free()
		formations_dialog = null

	var dialog_script = preload("res://scripts/FormationsDeclarationDialog.gd")
	formations_dialog = AcceptDialog.new()
	formations_dialog.set_script(dialog_script)
	formations_dialog.name = "FormationsDialog"
	formations_dialog.exclusive = true
	add_child(formations_dialog)
	formations_dialog.setup(player)
	formations_dialog.formations_confirmed.connect(_on_formations_dialog_confirmed)
	# Saved Deployments: "Fill in from saved deployment" pre-fills the form and
	# arms the Place-from-saved button for the Deployment phase that follows.
	if formations_dialog.has_signal("saved_deployment_selected"):
		formations_dialog.saved_deployment_selected.connect(func(p, path): activate_saved_deployment(p, path))
	# Pre-battle step: the board does not need to stay visible yet, so give the
	# declaration form nearly the full screen height (below the top HUD bar)
	# instead of cramping it into the bottom-docked gameplay-popup slot.
	DialogUtils.popup_full_height(formations_dialog)
	print("Main: Showed formations dialog for Player %d" % player)

func _close_formations_dialog() -> void:
	"""Tear down the formations declaration dialog if one is open.

	Detaches before queue_free (which only frees at end of frame) so the stable
	"FormationsDialog" name is immediately free for the next instance — same
	reason _show_formations_dialog does it."""
	if formations_dialog and is_instance_valid(formations_dialog):
		if formations_dialog.get_parent():
			formations_dialog.get_parent().remove_child(formations_dialog)
		formations_dialog.queue_free()
		formations_dialog = null
		print("Main: Closed formations declaration dialog")

# ========================================
# Pre-deployment Roll-off UI (issue #85)
# ========================================

var roll_off_dialog: Node = null

func _setup_roll_off_phase() -> void:
	"""Set up a pre-battle roll-off — show the dramatic dialog to the human.

	Used for BOTH roll-offs: the pre-deployment "who deploys first" roll-off
	(ROLL_OFF) and the post-deployment "who takes the first turn" roll-off
	(FIRST_TURN_ROLLOFF). The roll-off is a MUTUAL step: both players roll. The
	human must always see it, even in a Player-vs-AI game where the nominal
	active player is the AI. Only a fully AI-vs-AI game skips the dialog (the AI
	then auto-dispatches the roll-off actions itself)."""
	print("Main: Setting up %s roll-off phase" % _roll_off_context())
	# PM-4: the plan-editor sandbox has no opponent to roll against — resolve the
	# deploy roll-off automatically so the author lands straight in Deployment.
	if is_plan_editor() and current_phase == GameStateData.Phase.ROLL_OFF:
		print("Main: Plan Editor — auto-resolving the deployment roll-off (no dialog)")
		call_deferred("_plan_editor_auto_roll_off")
		return
	var ai_player = get_node_or_null("/root/AIPlayer")
	var local_player: int = _roll_off_local_human(ai_player)
	if local_player == 0:
		# AI-vs-AI (or spectator) — no human to show the dialog to.
		print("Main: Roll-off — no human player, AI auto-resolves (no dialog)")
		return
	_show_roll_off_dialog(local_player)

func _roll_off_local_human(ai_player) -> int:
	"""Return the player number of the local human who should drive the roll-off,
	or 0 if there is no human (AI-vs-AI)."""
	if NetworkIntegration.is_multiplayer_active():
		return int(NetworkManager.get_local_player())
	# Single-player: the human is whichever player the AI is NOT playing.
	# (Hotseat = both human → returns Player 1, who drives both rolls.)
	for p in [1, 2]:
		if ai_player == null or not ai_player.is_ai_player(p):
			return p
	return 0

func _show_roll_off_dialog(local_player: int) -> void:
	if roll_off_dialog and is_instance_valid(roll_off_dialog):
		roll_off_dialog.queue_free()
		roll_off_dialog = null

	var dialog_script = preload("res://dialogs/RollOffDialog.gd")
	roll_off_dialog = AcceptDialog.new()
	roll_off_dialog.set_script(dialog_script)
	roll_off_dialog.name = "RollOffDialog"
	roll_off_dialog.exclusive = true
	add_child(roll_off_dialog)
	roll_off_dialog.setup(local_player, _roll_off_context())
	roll_off_dialog.roll_initiated.connect(_on_roll_off_roll_pressed)
	roll_off_dialog.choice_made.connect(_on_roll_off_choice_made)
	roll_off_dialog.reroll_requested.connect(_on_roll_off_roll_pressed)
	roll_off_dialog.acknowledged.connect(_on_roll_off_acknowledged)
	DialogUtils.popup_at_bottom(roll_off_dialog)
	print("Main: Showed %s roll-off dialog for Player %d" % [_roll_off_context(), local_player])

	# The roll RESULT arrives via the phase's roll_off_result signal — emitted
	# synchronously in single-player, and re-emitted by NetworkManager on the
	# peer that didn't process the action in multiplayer. The route_action
	# return value carries no roll data in MP ({success, pending}), so this
	# signal is the only correct display driver on BOTH peers.
	var roll_phase_inst = PhaseManager.get_current_phase_instance()
	if roll_phase_inst and roll_phase_inst.has_signal("roll_off_result"):
		if not roll_phase_inst.roll_off_result.is_connected(_on_roll_off_result):
			roll_phase_inst.roll_off_result.connect(_on_roll_off_result)
			print("Main: Connected to %s.roll_off_result" % roll_phase_inst.get_class())

func _roll_off_context() -> String:
	# "first_turn" for the post-deployment "who goes first" roll-off,
	# "deploy" for the pre-deployment "who deploys first" roll-off.
	if GameState.get_current_phase() == GameStateData.Phase.FIRST_TURN_ROLLOFF:
		return "first_turn"
	return "deploy"

func _on_roll_off_roll_pressed() -> void:
	print("Main: Roll-off dialog — Roll pressed")
	# In multiplayer only the active player may submit the roll. Give the other
	# player feedback instead of sending an action that will be rejected (it
	# would go out stamped with the ACTIVE player's id — a spoof).
	if NetworkManager.is_networked() and not NetworkManager.is_local_player_turn():
		_show_toast("Waiting for Player %d to roll..." % GameState.get_active_player(), 2.0)
		return
	var is_first_turn := _roll_off_context() == "first_turn"
	var action := {
		"type": "ROLL_OFF_FIRST_TURN" if is_first_turn else "ROLL_OFF_DEPLOYMENT",
		"player": GameState.get_active_player()
	}
	var result = NetworkIntegration.route_action(action)
	if not result.get("success", false):
		print("Main: Roll-off failed: ", result.get("error", "unknown"))
	# Display is driven by the phase's roll_off_result signal (see
	# _on_roll_off_result) — NOT by this return value, which in multiplayer is
	# just {success:true, pending:true} with no roll data.

func _on_roll_off_result(p1: int, p2: int, winner: int, tied: bool) -> void:
	# Single handler for roll-off results on every peer (SP: synchronous emit
	# during route_action; MP host: emit while processing; MP client: re-emit
	# from the broadcast result via NetworkManager).
	print("Main: roll_off_result received — p1=%d p2=%d winner=%d tied=%s" % [p1, p2, winner, str(tied)])
	if not (roll_off_dialog and is_instance_valid(roll_off_dialog)):
		print("Main: roll_off_result with no dialog — ignoring")
		return
	if tied:
		roll_off_dialog.show_tie(p1, p2)
		return
	var is_first_turn := _roll_off_context() == "first_turn"
	# Decide what the local human does at the result screen:
	#   "choose"      — (deploy roll-off only) they won and pick deploy order
	#   "acknowledge" — they must click Continue to proceed: the first-turn
	#                   roll-off (no choice for anyone), or the deploy roll-off
	#                   where the AI won (it picks for itself)
	#   "wait"        — a remote human (MP) is choosing the deploy order
	var ai_player = get_node_or_null("/root/AIPlayer")
	var winner_is_ai: bool = ai_player != null and ai_player.is_ai_player(winner)
	var local_action: String
	if is_first_turn:
		# The winner takes the first turn — nobody chooses, everyone acknowledges.
		local_action = "acknowledge"
	elif NetworkIntegration.is_multiplayer_active():
		local_action = "choose" if winner == int(NetworkManager.get_local_player()) else "wait"
	elif winner_is_ai:
		local_action = "acknowledge"
	else:
		local_action = "choose"
	roll_off_dialog.show_result(p1, p2, winner, local_action)
	# Keep the top-bar button consistent on both peers (it may still read
	# "[Enter] Roll the dice" on the peer that didn't submit).
	if phase_action_button:
		phase_action_button.text = _phase_action_prefix() + "Continue"

func _on_roll_off_acknowledged() -> void:
	# The human dismissed a result that needed no choice from them.
	if _roll_off_context() == "first_turn":
		# Confirm the first turn and start the battle. Stamp the LOCAL player in
		# multiplayer — CONFIRM_FIRST_TURN is turn-exempt but still authority-
		# checked (claimed player must match the sending peer).
		print("Main: First-turn roll-off — human acknowledged; confirming first turn")
		var confirming_player = NetworkManager.get_local_player() if NetworkManager.is_networked() else GameState.get_active_player()
		_dispatch_roll_off_completion({"type": "CONFIRM_FIRST_TURN",
			"player": confirming_player})
	else:
		# Deploy roll-off, AI won: apply the AI's choice (it deploys second / Attacker).
		# The choice is made BY the winner — stamp the winner, not the active player.
		print("Main: Deploy roll-off — human acknowledged AI result; AI deploys second")
		var ai_winner = int(GameState.state.get("meta", {}).get("roll_off_winner", GameState.get_active_player()))
		_dispatch_roll_off_completion({"type": "CHOOSE_DEPLOYMENT", "choice": "second",
			"player": ai_winner})

func _on_roll_off_choice_made(choice: String) -> void:
	# Deploy roll-off only: the winning human picked their deploy role.
	#   choice "first"  = deploy first  (Defender)
	#   choice "second" = deploy second (Attacker)
	# The action is stamped with the WINNER: the phase rejects a choice from
	# anyone else, and in multiplayer the winner is frequently not the active
	# player (the active player merely triggered the roll).
	print("Main: Deploy roll-off — choice=%s" % choice)
	var choosing_player = int(GameState.state.get("meta", {}).get("roll_off_winner", GameState.get_active_player()))
	_dispatch_roll_off_completion({"type": "CHOOSE_DEPLOYMENT", "choice": choice,
		"player": choosing_player})

func _dispatch_roll_off_completion(action: Dictionary) -> void:
	var result = NetworkIntegration.route_action(action)
	if not result.get("success", false):
		print("Main: Roll-off completion failed: ", result.get("error", "unknown"))
		return
	# Close the dialog — phase will auto-advance.
	if roll_off_dialog and is_instance_valid(roll_off_dialog):
		roll_off_dialog.queue_free()
		roll_off_dialog = null

func _on_formations_dialog_confirmed(player: int, formations: Dictionary) -> void:
	"""Handle formations dialog confirmation — apply declarations through the network-aware action system."""
	print("Main: Player %d confirmed formations: %s" % [player, str(formations)])

	# Guard: bail out if we're no longer in the formations phase (e.g., AI already completed it)
	if current_phase != GameStateData.Phase.FORMATIONS:
		print("Main: Phase is no longer FORMATIONS (now %s) — ignoring stale dialog confirmation" % GameStateData.Phase.keys()[current_phase])
		return

	# Submit leader attachments
	var leader_attachments = formations.get("leader_attachments", {})
	print("Main: Submitting %d leader attachment(s) for Player %d: %s" % [leader_attachments.size(), player, str(leader_attachments)])
	for char_id in leader_attachments:
		var bg_id = leader_attachments[char_id]
		var result = NetworkIntegration.route_action({
			"type": "DECLARE_LEADER_ATTACHMENT",
			"character_id": char_id,
			"bodyguard_id": bg_id,
			"player": player
		})
		if result is Dictionary and not result.get("success", false) and not result.get("pending", false):
			push_error("Main: DECLARE_LEADER_ATTACHMENT failed for %s -> %s: %s" % [char_id, bg_id, str(result)])
		else:
			print("Main: DECLARE_LEADER_ATTACHMENT succeeded for %s -> %s" % [char_id, bg_id])

	# Submit transport embarkations
	for transport_id in formations.get("transport_embarkations", {}):
		var unit_ids = formations["transport_embarkations"][transport_id]
		if unit_ids.size() > 0:
			NetworkIntegration.route_action({
				"type": "DECLARE_TRANSPORT_EMBARKATION",
				"transport_id": transport_id,
				"unit_ids": unit_ids,
				"player": player
			})

	# Submit reserves declarations
	for entry in formations.get("reserves", []):
		var reserve_action = {
			"type": "DECLARE_RESERVES",
			"unit_id": entry["unit_id"],
			"reserve_type": entry["reserve_type"],
			"player": player
		}
		var attached_chars = entry.get("attached_character_ids", [])
		if attached_chars.size() > 0:
			reserve_action["attached_character_ids"] = attached_chars
		NetworkIntegration.route_action(reserve_action)

	# Issue #367: Designate warlord if the player picked one. Empty string falls
	# through to FormationsPhase._validate_warlord_designation auto-default,
	# which only succeeds when the roster has exactly one CHARACTER.
	var warlord_id = formations.get("warlord_id", "")
	if warlord_id != "":
		var warlord_result = NetworkIntegration.route_action({
			"type": "DESIGNATE_WARLORD",
			"unit_id": warlord_id,
			"player": player
		})
		if warlord_result is Dictionary and not warlord_result.get("success", false) and not warlord_result.get("pending", false):
			push_error("Main: DESIGNATE_WARLORD failed for %s: %s" % [warlord_id, str(warlord_result)])
		else:
			print("Main: DESIGNATE_WARLORD succeeded for %s" % warlord_id)

	# Confirm this player's formations
	var confirm_result = NetworkIntegration.route_action({
		"type": "CONFIRM_FORMATIONS",
		"player": player
	})

	# If the confirm action failed (e.g., phase already changed), stop here
	if not confirm_result.get("success", false) and not confirm_result.get("pending", false):
		print("Main: CONFIRM_FORMATIONS failed for player %d — not showing next dialog" % player)
		return

	var is_multiplayer = NetworkIntegration.is_multiplayer_active()
	if is_multiplayer:
		# In multiplayer, each player confirms on their own client.
		# The phase will auto-complete when both players have confirmed.
		print("Main: Player %d confirmed formations (multiplayer) — waiting for other player" % player)
	else:
		# Single player / hotseat — show dialog for the other player
		var other_player = 3 - player

		# PM-4: in the plan-editor sandbox the other seat has no army — confirm
		# for it rather than opening an empty declaration dialog.
		if _plan_editor_confirm_absent_opponent(other_player):
			return

		# If the other player is AI, let the AI handle its own formations
		var ai_player_node = get_node_or_null("/root/AIPlayer")
		if ai_player_node and ai_player_node.is_ai_player(other_player):
			print("Main: Player %d is AI — AI will handle its own formations" % other_player)
			return

		# Check phase is still FORMATIONS after action processing (phase may have auto-completed)
		if current_phase != GameStateData.Phase.FORMATIONS:
			print("Main: Phase changed to %s after confirmation — not showing next dialog" % GameStateData.Phase.keys()[current_phase])
			return

		var phase_instance = PhaseManager.get_current_phase_instance()
		if phase_instance and phase_instance.has_method("_is_player_confirmed") and not phase_instance._is_player_confirmed(other_player):
			print("Main: Showing formations dialog for Player %d" % other_player)
			# Formations declarations are secret — hide P1's picks behind the
			# play-and-pass handoff screen before P2's dialog opens (no-op
			# outside local Human-vs-Human games).
			HandoffManager.request_handoff(other_player, "Declare Battle Formations",
				_show_formations_dialog.bind(other_player))
		else:
			print("Main: Both players confirmed formations — phase completing")

func _on_formations_confirm_pressed() -> void:
	"""Handle the phase action button press during formations phase."""
	print("Main: Formations confirm button pressed")

	# Guard: bail out if we're no longer in the formations phase
	if current_phase != GameStateData.Phase.FORMATIONS:
		print("Main: Phase is no longer FORMATIONS — ignoring confirm press")
		return

	# Determine which player to confirm for
	var is_multiplayer = NetworkIntegration.is_multiplayer_active()
	var confirming_player: int
	if is_multiplayer:
		confirming_player = NetworkManager.get_local_player()
	else:
		confirming_player = GameState.get_active_player()

	# Submit confirm through the network-aware action system
	var confirm_result = NetworkIntegration.route_action({
		"type": "CONFIRM_FORMATIONS",
		"player": confirming_player
	})

	# If the confirm action failed, stop here
	if not confirm_result.get("success", false) and not confirm_result.get("pending", false):
		print("Main: CONFIRM_FORMATIONS failed for player %d — not showing next dialog" % confirming_player)
		return

	# Belt-and-braces: this player's declarations are in, so the dialog has done
	# its job. It is an exclusive popup — anything it survives over swallows every
	# click and keypress underneath it, including the step-by-step Continue button
	# once the turn passes to an AI. No-ops on the normal path (the dialog's own
	# Confirm button frees itself before this handler is reachable).
	_close_formations_dialog()

	if not is_multiplayer:
		# Single player / hotseat — show dialog for the other player if needed
		var other_player = 3 - confirming_player

		# PM-4: plan-editor sandbox — the other seat has no army to declare for.
		if _plan_editor_confirm_absent_opponent(other_player):
			return

		# If the other player is AI, let the AI handle its own formations
		var ai_player_node = get_node_or_null("/root/AIPlayer")
		if ai_player_node and ai_player_node.is_ai_player(other_player):
			print("Main: Player %d is AI — AI will handle its own formations" % other_player)
			return

		# Check phase is still FORMATIONS after action processing
		if current_phase != GameStateData.Phase.FORMATIONS:
			print("Main: Phase changed after confirmation — not showing next dialog")
			return

		var phase_instance = PhaseManager.get_current_phase_instance()
		if phase_instance and phase_instance.has_method("_is_player_confirmed") and not phase_instance._is_player_confirmed(other_player):
			# Secret declarations: handoff screen first in local hotseat.
			HandoffManager.request_handoff(other_player, "Declare Battle Formations",
				_show_formations_dialog.bind(other_player))

# ========================================
# PM-4: Plan Editor sandbox session
# ========================================

var plan_editor_banner: PanelContainer = null

func is_plan_editor() -> bool:
	"""Canonical read of the sandbox flag (set by MainMenu, stored in
	meta.game_config so it survives save/load). PhaseManager owns the helper;
	fall back to the raw read if the autoload is missing (headless harnesses)."""
	var pm = get_node_or_null("/root/PhaseManager")
	if pm and pm.has_method("is_plan_editor_session"):
		return pm.is_plan_editor_session()
	return bool(GameState.state.get("meta", {}).get("game_config", {}).get("plan_editor", false))

func _setup_plan_editor_banner() -> void:
	"""Persistent 'PLAN EDITOR' banner + a clean exit back to the main menu.

	The sandbox looks exactly like a real game (same board, same deployment UI),
	so it needs an unambiguous marker that no opponent exists and the session
	will never advance past Deployment."""
	if not is_plan_editor():
		return

	plan_editor_banner = PanelContainer.new()
	plan_editor_banner.name = "PlanEditorBanner"
	plan_editor_banner.anchor_left = 0.5
	plan_editor_banner.anchor_right = 0.5
	plan_editor_banner.anchor_top = 0.0
	plan_editor_banner.anchor_bottom = 0.0
	# Sits below the deployment progress strip (y 100-160, see
	# _setup_deployment_progress_indicator) so the two never overlap.
	plan_editor_banner.offset_left = -250.0
	plan_editor_banner.offset_right = 250.0
	plan_editor_banner.offset_top = 166.0
	plan_editor_banner.offset_bottom = 210.0
	plan_editor_banner.mouse_filter = Control.MOUSE_FILTER_PASS

	var style := StyleBoxFlat.new()
	style.bg_color = Color(0.16, 0.10, 0.04, 0.94)
	style.border_color = _WhiteDwarfTheme.WH_GOLD
	style.set_border_width_all(2)
	style.set_corner_radius_all(4)
	style.set_content_margin_all(6)
	plan_editor_banner.add_theme_stylebox_override("panel", style)

	var row := HBoxContainer.new()
	row.name = "PlanEditorBannerRow"
	row.add_theme_constant_override("separation", 12)
	plan_editor_banner.add_child(row)

	var title := Label.new()
	title.name = "PlanEditorBannerLabel"
	title.text = "DEPLOYMENT PRACTICE" if is_deployment_practice() else "PLAN EDITOR"
	title.add_theme_font_size_override("font_size", 18)
	title.add_theme_color_override("font_color", Color(1.0, 0.84, 0.35))
	row.add_child(title)

	var subtitle := Label.new()
	subtitle.name = "PlanEditorBannerSubtitle"
	subtitle.text = "No opponent · save it, load it in a real game" if is_deployment_practice() else "No opponent · deployment stays open"
	subtitle.add_theme_font_size_override("font_size", 12)
	subtitle.add_theme_color_override("font_color", Color(0.85, 0.82, 0.72))
	subtitle.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	subtitle.vertical_alignment = VERTICAL_ALIGNMENT_CENTER
	row.add_child(subtitle)

	if is_deployment_practice():
		# Saved Deployments: save this layout / load a saved one onto the board.
		plan_editor_banner.offset_left = -300.0
		plan_editor_banner.offset_right = 300.0
		var dep_button := Button.new()
		dep_button.name = "PracticeDeploymentsButton"
		dep_button.text = "Save / Load Deployment"
		dep_button.tooltip_text = "Save this deployment, or load one you saved earlier"
		dep_button.pressed.connect(_open_saved_deployments_dialog)
		row.add_child(dep_button)
		var restart_button := Button.new()
		restart_button.name = "PracticeRestartButton"
		restart_button.text = "Restart"
		restart_button.tooltip_text = "Pick every unit back up and start this practice again"
		restart_button.pressed.connect(_on_practice_restart_pressed)
		row.add_child(restart_button)
	else:
		# PM-5: record the board as a plan.
		var save_button := Button.new()
		save_button.name = "PlanEditorSaveButton"
		save_button.text = "Save as Plan"
		save_button.tooltip_text = "Write this deployment out as an AI plan"
		save_button.pressed.connect(_on_plan_editor_save_pressed)
		row.add_child(save_button)

	var exit_button := Button.new()
	exit_button.name = "PlanEditorExitButton"
	exit_button.text = "Exit to Menu"
	exit_button.tooltip_text = "Leave the plan editor and return to the main menu"
	exit_button.pressed.connect(_on_plan_editor_exit_pressed)
	row.add_child(exit_button)

	add_child(plan_editor_banner)
	plan_editor_banner.move_to_front()
	print("Main: Plan Editor banner created")

var plan_save_dialog: AcceptDialog = null
var intent_painter: PanelContainer = null

## PM-7a: one line per AI seat in the game log at start, so it is obvious from
## inside the game which plan (if any) the opponent is playing to. Also the
## line the AI turn summary panel echoes.
var _plan_choice_lines: Array = []

func _log_plan_choice(text: String) -> void:
	_plan_choice_lines.append(text)
	DebugLogger.info("[PM-7a] %s" % text)
	var event_log = get_node_or_null("/root/GameEventLog")
	if event_log != null and event_log.has_method("add_info_entry"):
		event_log.add_info_entry(text)

func get_plan_choice_lines() -> Array:
	"""The per-seat plan lines, for the AI turn summary panel and scenarios."""
	return _plan_choice_lines.duplicate()

func _apply_configured_plans(game_config: Dictionary, seat_types: Dictionary) -> void:
	"""PM-7a: install the menu's per-seat plan choice on the AI.

	Three values per seat, from MainMenu._selected_plan_value:
	  ""      Auto — leave the seat unset so AIDecisionMaker's own matching
	          (PlanManager.find_plan_for) picks the best plan at decision time;
	  "none"  force the formula — no plan, and no auto-match either;
	  <path>  install that specific plan file.

	Runs after AIPlayer.configure(), which calls
	AIDecisionMaker.clear_all_profiles() and with it clear_all_plans()."""
	for player in [1, 2]:
		if str(seat_types.get(player, "HUMAN")) != "AI":
			continue
		var choice := str(game_config.get("player%d_plan" % player, ""))
		if choice == "":
			print("Main: PM-7a — Player %d plan: Auto (the AI matches one at decision time)" % player)
			_log_plan_choice("Player %d AI plan: Auto (best match)" % player)
			continue
		if choice == "none":
			# suppress_player_plan, NOT set_player_plan(player, {}): the latter
			# clears the attempted-match flag, so the seat would auto-match a
			# plan on its first decision and "None" would quietly mean "Auto".
			AIDecisionMakerData.suppress_player_plan(player)
			print("Main: PM-7a — Player %d plan: None (formula only)" % player)
			_log_plan_choice("Player %d AI plan: None — playing off its own judgement" % player)
			continue
		var plan: Dictionary = PlanManagerData.load_plan_file(choice)
		if plan.is_empty():
			push_warning("Main: PM-7a — could not read plan '%s' for player %d; falling back to Auto" % [choice, player])
			print("Main: PM-7a — Player %d plan '%s' unreadable, falling back to Auto" % [player, choice])
			continue
		AIDecisionMakerData.set_player_plan(player, plan)
		print("Main: PM-7a — Player %d plan: '%s' (%s)" % [player, str(plan.get("name", "?")), choice])
		_log_plan_choice("Player %d AI plan: %s" % [player, str(plan.get("name", "?"))])

func _setup_intent_painter() -> void:
	"""PM-6: the intent painter, shown once the editor's deployment is done.

	It only makes sense against a finished board — an intent is about a unit
	that is already standing somewhere — so it appears when nothing is left to
	place, which in an editor session is also the moment the phase stops
	advancing (PhaseManager's hold-open guard)."""
	if not is_plan_editor() or is_deployment_practice():
		return  # practice is for the player's own deployment, not AI intents
	if intent_painter != null and is_instance_valid(intent_painter):
		return
	var painter_script = preload("res://scripts/IntentPainter.gd")
	intent_painter = painter_script.new()
	add_child(intent_painter)
	intent_painter.setup()
	intent_painter.move_to_front()
	print("Main: Plan Editor — intent painter created")

func _refresh_intent_painter() -> void:
	"""Create/refresh the painter when the editor's board is fully laid out, and
	keep its list in step with the board. Cheap and idempotent — called from the
	deployment progress update, which already runs on every placement."""
	if not is_plan_editor():
		return
	var undeployed := 0
	for unit_id in GameState.state.get("units", {}):
		var unit = GameState.state.units[unit_id]
		if int(unit.get("owner", 0)) != 1:
			continue
		var status := int(unit.get("status", 0))
		if status != GameStateData.UnitStatus.DEPLOYED and status != GameStateData.UnitStatus.IN_RESERVES:
			undeployed += 1
	if undeployed > 0:
		return
	_setup_intent_painter()
	if intent_painter != null and is_instance_valid(intent_painter):
		intent_painter.refresh()

func _on_plan_editor_save_pressed() -> void:
	"""PM-5: open the Save as Plan dialog over the finished deployment."""
	print("Main: Plan Editor — opening Save as Plan dialog")
	if plan_save_dialog and is_instance_valid(plan_save_dialog):
		# Detach before queue_free (which only frees at end of frame) so the
		# stable node name is immediately available to the next instance.
		if plan_save_dialog.get_parent():
			plan_save_dialog.get_parent().remove_child(plan_save_dialog)
		plan_save_dialog.queue_free()
		plan_save_dialog = null

	var dialog_script = preload("res://dialogs/PlanSaveDialog.gd")
	plan_save_dialog = AcceptDialog.new()
	plan_save_dialog.set_script(dialog_script)
	plan_save_dialog.name = "PlanSaveDialog"
	plan_save_dialog.exclusive = false
	add_child(plan_save_dialog)

	var default_name: String = PlanRecorderData.default_plan_name(GameState.state, 1)
	var default_author: String = str(GameState.state.get("meta", {}).get("game_config", {}).get("player1_name", ""))
	plan_save_dialog.setup(default_name, default_author)
	plan_save_dialog.plan_saved.connect(_on_plan_saved)
	plan_save_dialog.popup_centered()

func _on_plan_saved(path: String) -> void:
	print("Main: Plan Editor — plan saved to %s" % path)
	var toast_mgr = get_node_or_null("/root/ToastManager")
	if toast_mgr:
		toast_mgr.show_success("Plan saved: %s" % path.get_file())

func _on_practice_restart_pressed() -> void:
	"""Deployment Practice: start the same session again from the menu (same
	army, zone, terrain and mission). Committed units cannot be un-deployed."""
	var config: Dictionary = GameState.state.get("meta", {}).get("game_config", {}).duplicate(true)
	print("Main: Deployment Practice — restarting with %s" % str(config))
	DebugLogger.info("[SavedDeployments] practice restart", {"army": config.get("player1_army", "")})
	load("res://scripts/MainMenu.gd").pending_sandbox_restart = config
	_on_main_menu_requested()

func _on_plan_editor_exit_pressed() -> void:
	print("Main: Plan Editor — exiting to main menu")
	# Same teardown as any other route back to the menu (AI off, recording
	# finalized, PhaseManager reset) so the next game starts clean.
	_on_main_menu_requested()

# ========================================
# Saved Deployments (practice + reuse in any game)
# ========================================
#
# Storage, recording and the "where does this unit go" maths live in
# SavedDeploymentManager (static). Main owns the game-side glue: which seat is
# the player's, the live / frozen record of each seat's deployment, the
# Deployments dialog, the Formations pre-fill and the "Place from saved" button.

var saved_deployments_dialog: AcceptDialog = null
var saved_deployment_place_button: Button = null
# player -> {deployment: Dictionary, name: String, path: String, skipped: {unit_id: true}}
var _active_saved_deployments: Dictionary = {}
# player -> {deployment: Dictionary, army: Dictionary}. Refreshed after every
# placement while in DEPLOYMENT (the phase log still holds the placement order
# then), frozen when DEPLOYMENT completes, so a deployment can be saved later
# in the battle after models have moved.
var _deployment_snapshots: Dictionary = {}

func is_deployment_practice() -> bool:
	return is_plan_editor() and bool(GameState.state.get("meta", {}).get("game_config", {}).get("deployment_practice", false))

func _saved_deployment_seats() -> Array:
	"""Seats this screen may save/load for: the practising player, the local
	player online, the human seat(s) against the AI, both in hot-seat (active
	player first). An AI-vs-AI game may still SAVE either seat."""
	if is_plan_editor():
		return [1]
	if NetworkIntegration.is_multiplayer_active():
		return [NetworkManager.get_local_player()]
	var ai = get_node_or_null("/root/AIPlayer")
	var seats: Array = []
	for p in [1, 2]:
		if ai == null or not ai.is_ai_player(p):
			seats.append(p)
	if seats.is_empty():
		seats = [1, 2]
	if seats.size() == 2 and GameState.get_active_player() == 2:
		seats = [2, 1]
	return seats

func _saved_deployment_context(player: int) -> Dictionary:
	var gc = GameState.state.get("meta", {}).get("game_config", {})
	if not (gc is Dictionary):
		gc = {}
	var identity: Dictionary = PlanManagerData.resolve_game_identity(player, GameState.state)
	var army_file := str(identity.get("army_key", ""))
	if army_file.is_empty():
		army_file = str(gc.get("player%d_army" % player, ""))
	var zone := str(identity.get("zone_id", ""))
	if zone.is_empty():
		zone = str(gc.get("deployment", ""))
	var layout := str(identity.get("layout_id", ""))
	if layout.is_empty():
		layout = str(gc.get("terrain", ""))
	if not layout.is_empty() and not load("res://scripts/PlanValidator.gd").layout_exists(layout):
		layout = ""  # same rule PlanRecorder applies to keys.terrain_layout_id
	var army_name := army_file.replace("_", " ").capitalize()
	var faction := str(identity.get("faction_name", ""))
	if not faction.is_empty():
		army_name = "%s (%s)" % [army_name, faction]
	return {
		"army_file": army_file,
		"army_name": army_name,
		"zone": zone,
		"layout": layout,
		"default_name": SavedDeploymentManagerData.default_name(GameState.state, player),
	}

func _capture_live_deployment_snapshots(final: bool = false) -> void:
	"""Record each seat's deployment as it stands. Only during DEPLOYMENT (or
	at its completion, `final`) — later the board no longer IS a deployment."""
	if current_phase != GameStateData.Phase.DEPLOYMENT and not final:
		return
	for player in [1, 2]:
		var has_units := false
		for uid in GameState.state.get("units", {}):
			if int(GameState.state.units[uid].get("owner", 0)) == player:
				has_units = true
				break
		if not has_units:
			continue
		var dep: Dictionary = SavedDeploymentManagerData.build_from_state(GameState.state, player)
		# At completion the phase log has just been committed to history, so the
		# placement order is gone from a fresh recording — keep the order the
		# last live recording saw and append anything it missed.
		if final and _deployment_snapshots.has(player):
			var prev_order: Array = _deployment_snapshots[player]["deployment"].get("deployment", {}).get("order", [])
			if not prev_order.is_empty():
				var merged: Array = prev_order.duplicate()
				for uid in dep["deployment"].get("order", []):
					if not (uid in merged):
						merged.append(uid)
				dep["deployment"]["order"] = merged
		_deployment_snapshots[player] = {
			"deployment": dep,
			"army": PlanRecorderData.own_army(GameState.state, player).duplicate(true),
		}
	if final:
		print("Main: Saved Deployments — froze end-of-deployment record for seats %s" % str(_deployment_snapshots.keys()))
		DebugLogger.info("[SavedDeployments] end-of-deployment record frozen", {"seats": _deployment_snapshots.keys()})

func _saved_deployment_build(player: int) -> Dictionary:
	"""What 'Save Deployment' writes for `player`: {deployment, army} or {error}."""
	if current_phase == GameStateData.Phase.DEPLOYMENT:
		var author := str(GameState.state.get("meta", {}).get("game_config", {}).get("player%d_name" % player, ""))
		return {
			"deployment": SavedDeploymentManagerData.build_from_state(GameState.state, player, {"author": author}),
			"army": PlanRecorderData.own_army(GameState.state, player),
		}
	if _deployment_snapshots.has(player):
		return _deployment_snapshots[player].duplicate(true)
	if current_phase == GameStateData.Phase.FORMATIONS or current_phase == GameStateData.Phase.ROLL_OFF:
		return {"error": "Nothing deployed yet — save once your units are on the board in the Deployment phase."}
	return {"error": "This game's deployment was not recorded (it was loaded after deployment). Save during the Deployment phase, or in Deployment Practice."}

func _saved_deployment_load_block_reason(player: int) -> String:
	"""'' when `player` may load a saved deployment right now, else why not."""
	var ai = get_node_or_null("/root/AIPlayer")
	if ai != null and ai.is_ai_player(player):
		return "Player %d is played by the AI — give an AI seat a plan from the main menu instead." % player
	if current_phase == GameStateData.Phase.FORMATIONS:
		return "Use 'Fill in from saved deployment' at the top of the Declare Battle Formations window."
	if current_phase != GameStateData.Phase.DEPLOYMENT:
		return "Saved deployments are loaded during the Deployment phase."
	var phase = PhaseManager.get_current_phase_instance()
	if phase and phase.has_method("get_undeployed_unit_names") and phase.get_undeployed_unit_names(player).is_empty():
		return "Player %d has nothing left to deploy." % player
	return ""

func _open_saved_deployments_dialog() -> void:
	print("Main: Saved Deployments — opening dialog")
	if saved_deployments_dialog and is_instance_valid(saved_deployments_dialog):
		if saved_deployments_dialog.get_parent():
			saved_deployments_dialog.get_parent().remove_child(saved_deployments_dialog)
		saved_deployments_dialog.queue_free()
		saved_deployments_dialog = null
	var dialog_script = preload("res://dialogs/SavedDeploymentsDialog.gd")
	saved_deployments_dialog = AcceptDialog.new()
	saved_deployments_dialog.set_script(dialog_script)
	saved_deployments_dialog.name = "SavedDeploymentsDialog"
	saved_deployments_dialog.exclusive = false
	add_child(saved_deployments_dialog)
	saved_deployments_dialog.setup(_saved_deployment_seats(),
		_saved_deployment_build, _saved_deployment_load_block_reason, _saved_deployment_context)
	saved_deployments_dialog.deployment_chosen.connect(_on_saved_deployment_chosen)
	saved_deployments_dialog.deployment_saved.connect(func(_p, path):
		var toast_mgr = get_node_or_null("/root/ToastManager")
		if toast_mgr:
			var saved_name := str(SavedDeploymentManagerData.load_file(path).get("name", path.get_file().get_basename()))
			toast_mgr.show_success("Deployment saved: %s" % saved_name))
	saved_deployments_dialog.popup_centered(Vector2i(960, 640))

func activate_saved_deployment(player: int, path: String) -> bool:
	"""Make `path` the deployment the 'Place from saved' button follows for `player`."""
	var dep: Dictionary = SavedDeploymentManagerData.load_file(path)
	if dep.is_empty():
		push_warning("Main: Saved Deployments — could not read %s" % path)
		return false
	_active_saved_deployments[player] = {
		"deployment": dep,
		"name": str(dep.get("name", path.get_file().get_basename())),
		"path": path,
		"skipped": {},
	}
	print("Main: Saved Deployments — Player %d now following '%s'" % [player, _active_saved_deployments[player]["name"]])
	DebugLogger.info("[SavedDeployments] active", {"player": player, "path": path})
	_refresh_saved_deployment_place_button()
	return true

func _on_saved_deployment_chosen(player: int, path: String) -> void:
	if not activate_saved_deployment(player, path):
		ToastManager.show_toast("Could not read that deployment.", Color(0.9, 0.4, 0.4), 3.0)
		return
	if GameState.get_active_player() == player:
		place_from_saved_deployment(player)
	else:
		ToastManager.show_toast("Loaded '%s' — press Place from saved on your deployment turn." % _active_saved_deployments[player]["name"], _WhiteDwarfTheme.WH_GOLD, 3.5)

func place_from_saved_deployment(player: int) -> Dictionary:
	"""Place `player`'s units at their saved spots while it is still their turn.

	Deployment alternates, so against an opponent with units left this places
	ONE unit and hands over; in Deployment Practice (or once the opponent has
	finished) it places everything. A unit whose saved spot will not validate
	here is skipped and left for the player to place by hand.
	Returns {placed, skipped: [names]}."""
	var out := {"placed": 0, "skipped": []}
	var entry: Dictionary = _active_saved_deployments.get(player, {})
	if entry.is_empty() or current_phase != GameStateData.Phase.DEPLOYMENT:
		return out
	if deployment_controller and is_instance_valid(deployment_controller) and deployment_controller.is_placing():
		ToastManager.show_toast("Finish or reset the unit you are placing first.", _WhiteDwarfTheme.WH_GOLD, 3.0)
		return out
	var networked: bool = NetworkIntegration.is_multiplayer_active()
	var guard := 0
	while guard < 200:
		guard += 1
		if current_phase != GameStateData.Phase.DEPLOYMENT or GameState.get_active_player() != player:
			break
		var snapshot = GameState.create_snapshot(false)
		var available: Array = PhaseManager.get_available_actions()
		var nxt: Dictionary = SavedDeploymentManagerData.next_action(entry["deployment"], player, snapshot, available, entry["skipped"])
		if nxt.has("skipped_unit"):
			var sid := str(nxt["skipped_unit"])
			entry["skipped"][sid] = true
			out["skipped"].append(GameState.get_unit_display_name(sid))
			continue
		if nxt.is_empty():
			break
		var action: Dictionary = nxt["action"]
		var result = NetworkIntegration.route_action(action)
		var uid := str(nxt.get("unit_id", ""))
		if result is Dictionary and (result.get("success", false) or result.get("pending", false)):
			out["placed"] += 1
			print("Main: Saved Deployments — %s %s for Player %d" % [
				"reserved" if str(action.get("type", "")) == "PLACE_IN_RESERVES" else "placed", uid, player])
			if networked:
				break  # the host answers asynchronously — one per click online
		else:
			entry["skipped"][uid] = true
			out["skipped"].append(GameState.get_unit_display_name(uid))
			print("Main: Saved Deployments — %s refused: %s" % [uid, str(result)])
	if out["placed"] > 0:
		_recreate_unit_visuals()
		refresh_unit_list()
		_update_deployment_progress()
	_refresh_saved_deployment_place_button()
	var msg := ""
	if out["placed"] > 0:
		msg = "Placed %d unit(s) from '%s'." % [out["placed"], entry["name"]]
	if not out["skipped"].is_empty():
		msg += (" " if msg != "" else "") + "Place by hand (saved spot doesn't fit here): %s" % ", ".join(out["skipped"])
	if msg != "":
		ToastManager.show_toast(msg, Color(0.55, 0.85, 0.5) if out["skipped"].is_empty() else _WhiteDwarfTheme.WH_GOLD, 4.0)
	DebugLogger.info("[SavedDeployments] place", {"player": player, "placed": out["placed"], "skipped": out["skipped"]})
	return out

func _setup_saved_deployment_place_button() -> void:
	if saved_deployment_place_button and is_instance_valid(saved_deployment_place_button):
		return
	var vbox = get_node_or_null("HUD_Right/VBoxContainer")
	if vbox == null:
		return
	saved_deployment_place_button = Button.new()
	saved_deployment_place_button.name = "SavedDeploymentPlaceButton"
	saved_deployment_place_button.visible = false
	saved_deployment_place_button.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	saved_deployment_place_button.tooltip_text = "Put your next unit(s) where your saved deployment has them"
	_WhiteDwarfTheme.apply_primary_button(saved_deployment_place_button)
	saved_deployment_place_button.pressed.connect(func():
		place_from_saved_deployment(GameState.get_active_player()))
	vbox.add_child(saved_deployment_place_button)
	var list = vbox.get_node_or_null("UnitListPanel")
	if list:
		vbox.move_child(saved_deployment_place_button, list.get_index())

func _refresh_saved_deployment_place_button() -> void:
	if _active_saved_deployments.is_empty():
		if saved_deployment_place_button and is_instance_valid(saved_deployment_place_button):
			saved_deployment_place_button.visible = false
		return
	_setup_saved_deployment_place_button()
	if saved_deployment_place_button == null or not is_instance_valid(saved_deployment_place_button):
		return
	var player := GameState.get_active_player()
	var entry: Dictionary = _active_saved_deployments.get(player, {})
	var show := false
	if current_phase == GameStateData.Phase.DEPLOYMENT and not entry.is_empty() \
			and player in _saved_deployment_seats() and _saved_deployment_load_block_reason(player) == "":
		var left: int = SavedDeploymentManagerData.pending_units(entry["deployment"], player,
			GameState.state, entry["skipped"]).size()
		if left > 0:
			show = true
			saved_deployment_place_button.text = "Place from saved: %s (%d left)" % [entry["name"], left]
	saved_deployment_place_button.visible = show

func _plan_editor_confirm_absent_opponent(other_player: int) -> bool:
	"""Auto-confirm Formations for the seat that has no army.

	Returns true when it handled the hand-off (caller must not show a dialog).
	The Formations phase only completes once BOTH players confirm, and the
	editor's Player 2 has no units at all — so there is nothing for a human to
	declare and no AI to declare it. Confirmation is legal: warlord validation
	is a no-op for a player with no CHARACTERs."""
	if not is_plan_editor():
		return false
	if current_phase != GameStateData.Phase.FORMATIONS:
		return false

	var phase_instance = PhaseManager.get_current_phase_instance()
	if phase_instance and phase_instance.has_method("_is_player_confirmed") and phase_instance._is_player_confirmed(other_player):
		return true

	print("Main: Plan Editor — auto-confirming Formations for the absent Player %d" % other_player)
	var result = NetworkIntegration.route_action({
		"type": "CONFIRM_FORMATIONS",
		"player": other_player
	})
	if not result.get("success", false):
		print("Main: Plan Editor — auto-confirm for Player %d FAILED: %s" % [other_player, result.get("error", "unknown")])
		DebugLogger.warn("[PlanEditor] auto-confirm formations failed", {
			"player": other_player, "error": result.get("error", "unknown")
		})
	return true

func _plan_editor_auto_roll_off() -> void:
	"""Resolve the pre-deployment roll-off without a dialog, seating the target
	army (Player 1) as Defender so it deploys first.

	choice 'first' makes the WINNER the Defender, so a Player 2 win has to pick
	'second' to hand the first deployment to Player 1. Ties force a re-roll per
	the core rules, hence the loop."""
	if current_phase != GameStateData.Phase.ROLL_OFF:
		return

	var winner := 0
	for attempt in range(20):
		var roll_result = NetworkIntegration.route_action({
			"type": "ROLL_OFF_DEPLOYMENT",
			"player": GameState.get_active_player()
		})
		if not roll_result.get("success", false):
			print("Main: Plan Editor roll-off failed: %s" % roll_result.get("error", "unknown"))
			return
		if not roll_result.get("tied", false):
			winner = int(roll_result.get("winner", GameState.state.get("meta", {}).get("roll_off_winner", 0)))
			break
		print("Main: Plan Editor roll-off tied (attempt %d) — re-rolling" % (attempt + 1))

	if winner <= 0:
		print("Main: Plan Editor roll-off never produced a winner — leaving the phase alone")
		return

	var choice: String = "first" if winner == 1 else "second"
	var choice_result = NetworkIntegration.route_action({
		"type": "CHOOSE_DEPLOYMENT",
		"choice": choice,
		"player": winner
	})
	if not choice_result.get("success", false):
		print("Main: Plan Editor deploy-order choice failed: %s" % choice_result.get("error", "unknown"))
		return
	print("Main: Plan Editor — Player %d won the roll-off, chose '%s' → Player 1 (target army) deploys first" % [winner, choice])

func _on_end_deployment_pressed() -> void:
	print("Main: ========== _on_end_deployment_pressed CALLED ==========")
	DebugLogger.info("_on_end_deployment_pressed called", {
		"current_phase": GameStateData.Phase.keys()[current_phase]
	})

	# Route end-phase actions through the action system for multiplayer sync
	var action = {}
	var active_player = GameState.get_active_player()

	match current_phase:
		GameStateData.Phase.DEPLOYMENT:
			# Deployment has a HARD precondition (every unit deployed, embarked,
			# attached or in Strategic Reserves) — unlike the other phases, whose
			# END_* is always legal and whose dialogs are pure courtesy prompts.
			# Gate it HERE, at the single entry point every input funnels through
			# (mouse click, pad ☰ via _show_phase_end_confirm, keyboard), instead
			# of relying on phase_action_button.disabled alone: the reported bug
			# was a player reaching the summary dialog with the Gretchin still
			# undeployed, confirming it, and the failed END_DEPLOYMENT then being
			# "recovered" by a blind local phase advance (see
			# _on_deployment_confirmed). Refusing here means the dialog never
			# opens for a state that cannot legally end.
			var deploy_phase_instance = PhaseManager.get_current_phase_instance()
			if deploy_phase_instance and deploy_phase_instance.has_method("validate_action"):
				var gate = deploy_phase_instance.validate_action({"type": "END_DEPLOYMENT", "player": active_player})
				if not gate.get("valid", true):
					var blockers = []
					var opponent_blockers = []
					if deploy_phase_instance.has_method("get_undeployed_unit_names"):
						blockers = deploy_phase_instance.get_undeployed_unit_names(active_player)
						opponent_blockers = deploy_phase_instance.get_undeployed_unit_names(3 - active_player)
					var gate_errors = gate.get("errors", [])
					var msg = "Cannot end deployment yet"
					if not blockers.is_empty():
						# Name the units so the player knows what to go and place,
						# rather than a bare "Not all units have been deployed".
						# Capped: mashing this at the START of deployment would
						# otherwise list a whole army and overflow the toast.
						var shown = blockers.slice(0, min(3, blockers.size()))
						var listed = ", ".join(shown)
						if blockers.size() > shown.size():
							listed += " and %d more" % (blockers.size() - shown.size())
						msg = "Cannot end deployment — still to deploy: %s" % listed
					elif not opponent_blockers.is_empty():
						# Your side is done; deployment alternates, so the phase is
						# waiting on the other army rather than on anything you can do.
						msg = "Cannot end deployment — Player %d still has units to deploy" % (3 - active_player)
					elif not gate_errors.is_empty():
						msg = str(gate_errors[0])
					print("Main: END_DEPLOYMENT refused — ", msg)
					DebugLogger.info("END_DEPLOYMENT refused at UI gate", {
						"errors": gate_errors,
						"undeployed": blockers,
						"undeployed_opponent": opponent_blockers
					})
					show_error_toast(msg)
					update_ui()  # re-assert the disabled button if it had drifted
					return

			# T5-UX8: Show deployment summary dialog before ending phase
			if deploy_phase_instance and deploy_phase_instance.has_method("get_deployment_summary"):
				var summary = deploy_phase_instance.get_deployment_summary()
				print("Main: T5-UX8: Showing deployment summary dialog")
				_show_deployment_summary_dialog(summary, active_player)
				return
			print("Main: Ending deployment phase via action system...")
			DebugLogger.info("Ending deployment phase", {})
			action = {"type": "END_DEPLOYMENT", "player": active_player}

		GameStateData.Phase.MOVEMENT:
			print("Ending movement phase via action system...")
			action = {"type": "END_MOVEMENT", "player": active_player}

		GameStateData.Phase.SHOOTING:
			print("Ending shooting phase via action system...")
			action = {"type": "END_SHOOTING", "player": active_player}

		GameStateData.Phase.MORALE:
			print("Ending morale phase via action system...")
			action = {"type": "END_MORALE", "player": active_player}

		_:
			print("Ending phase: ", current_phase, " via action system...")
			# Generic end-phase action
			action = {"type": "END_PHASE", "player": active_player}

	# Route through NetworkIntegration for multiplayer support
	if action.has("type"):
		print("Main: ⚠️ Calling NetworkIntegration.route_action with action: ", action)
		DebugLogger.info("Routing END_DEPLOYMENT action", {"action_type": action.type})

		var result = NetworkIntegration.route_action(action)

		print("Main: ⚠️ NetworkIntegration.route_action returned: ", result)
		DebugLogger.info("END_DEPLOYMENT action result", {
			"result": result,
			"pending": result.get("pending", false),
			"success": result.get("success", false),
			"error": result.get("error", "none")
		})

		if result.get("pending", false):
			print("Main: End-phase action submitted to network")
		elif result.get("success", false):
			print("Main: End-phase action succeeded")
		else:
			print("Main: ⚠️ End-phase action FAILED: ", result.get("error", "Unknown"))
			DebugLogger.info("END_DEPLOYMENT FAILED", {"error": result.get("error", "Unknown")})

func _perform_quick_save() -> void:
	print("========================================")
	print("QUICK SAVE TRIGGERED WITH [ KEY")
	print("========================================")
	print("Current game state meta: ", GameState.state.get("meta", {}))
	
	# Show immediate UI feedback
	_show_save_notification("Save debug started...", Color.YELLOW)
	
	# Debug: Run save system test
	_debug_save_system()
	
	var success = SaveLoadManager.quick_save()
	print("========================================")
	print("QUICK SAVE RESULT: ", success)
	print("========================================")
	if success:
		_show_save_notification("Game saved!", Color.GREEN)
	else:
		_show_save_notification("Save failed!", Color.RED)

func _debug_save_system():
	print("\n=== Quick Save Debug ===")
	
	# Check if save directory exists
	var dir = DirAccess.open("res://")
	if dir and dir.dir_exists("saves"):
		print("✅ saves directory exists")
	else:
		print("❌ saves directory missing")
	
	# Test GameState
	var snapshot = GameState.create_snapshot()
	print("GameState snapshot keys: ", snapshot.keys())
	print("GameState snapshot size: ", snapshot.size())
	
	# Test StateSerializer
	if StateSerializer:
		var serialized = StateSerializer.serialize_game_state(snapshot)
		print("Serialized data length: ", serialized.length())
		if serialized.length() > 0:
			print("✅ Serialization successful")
		else:
			print("❌ Serialization failed")
	else:
		print("❌ StateSerializer not available")
	
	print("=== Debug Complete ===\n")

# SAVE-16: Save to a numbered slot
func _perform_slot_save(slot: int) -> void:
	print("========================================")
	print("SAVE TO SLOT %d TRIGGERED" % slot)
	print("========================================")
	_show_save_notification("Saving to slot %d..." % slot, Color.YELLOW)
	var metadata = {"type": "slot", "slot_number": slot}
	var success = SaveLoadManager.save_game_to_slot(slot, metadata)
	if success:
		_show_save_notification("Saved to slot %d!" % slot, Color.GREEN)
	else:
		_show_save_notification("Save to slot %d failed!" % slot, Color.RED)

# SAVE-16: Load from a numbered slot
func _perform_slot_load(slot: int) -> void:
	print("========================================")
	print("LOAD FROM SLOT %d TRIGGERED" % slot)
	print("========================================")

	# Check if we're in multiplayer as a client
	if NetworkManager and NetworkManager.is_networked() and not NetworkManager.is_host():
		_show_save_notification("Only host can load games in multiplayer", Color.RED)
		push_warning("Main: Client attempted to load slot during multiplayer - blocked")
		return

	if not SaveLoadManager.slot_has_save(slot):
		_show_save_notification("Slot %d is empty!" % slot, Color.RED)
		return

	_show_save_notification("Loading slot %d..." % slot, Color.YELLOW)

	var success = SaveLoadManager.load_game_from_slot(slot)
	if success:
		_show_save_notification("Loaded slot %d!" % slot, Color.BLUE)

		# Same post-load logic as quick load
		_clear_right_panel_phase_ui()
		current_phase = GameState.get_current_phase()
		print("Loaded phase from slot %d: %s" % [slot, GameStateData.Phase.keys()[current_phase]])
		_sync_board_state_with_game_state()
		_initialize_ai_player()
		if PhaseManager.has_method("transition_to_phase"):
			PhaseManager.transition_to_phase(current_phase)
		await get_tree().process_frame
		await setup_phase_controllers()
		await get_tree().process_frame
		refresh_unit_list()
		update_ui()
		update_ui_for_phase()
		update_deployment_zone_visibility()
		_recreate_unit_visuals()
		print("Main: Slot %d load complete" % slot)
	else:
		_show_save_notification("Load from slot %d failed!" % slot, Color.RED)

func _perform_quick_load() -> void:
	print("========================================")
	print("QUICK LOAD TRIGGERED WITH ] KEY")
	print("========================================")
	print("Pre-load game state meta: ", GameState.state.get("meta", {}))

	# Check if we're in multiplayer as a client
	if NetworkManager and NetworkManager.is_networked() and not NetworkManager.is_host():
		_show_save_notification("Only host can load games in multiplayer", Color.RED)
		push_warning("Main: Client attempted to load during multiplayer - blocked")
		return

	# Show immediate UI feedback
	_show_save_notification("Loading...", Color.YELLOW)
	
	# Debug: Check if save file exists
	_debug_load_system()
	
	var success = SaveLoadManager.quick_load()
	print("========================================")
	print("QUICK LOAD RESULT: ", success)
	print("Post-load game state meta: ", GameState.state.get("meta", {}))
	print("========================================")
	
	if success:
		_show_save_notification("Game loaded!", Color.BLUE)

		# ENHANCEMENT: Clear UI before phase setup
		_clear_right_panel_phase_ui()

		# Update current phase
		current_phase = GameState.get_current_phase()
		print("Loaded phase: ", GameStateData.Phase.keys()[current_phase])

		# Sync BoardState with loaded GameState (for visual components)
		_sync_board_state_with_game_state()

		# Re-initialize AI player from loaded game_config
		_initialize_ai_player()

		# SAVE/LOAD FIX: Transition PhaseManager FIRST so phase instance is correct,
		# then set up controllers that reference the correct instance
		if PhaseManager.has_method("transition_to_phase"):
			PhaseManager.transition_to_phase(current_phase)

		# Wait one frame for phase transition to complete
		await get_tree().process_frame

		# Recreate phase controllers for the loaded phase (now references correct phase instance)
		await setup_phase_controllers()

		# Wait one frame for controllers to initialize
		await get_tree().process_frame

		# Refresh all UI elements
		refresh_unit_list()
		update_ui()
		update_ui_for_phase()
		update_deployment_zone_visibility()

		# Recreate visual tokens for deployed units
		_recreate_unit_visuals()
	else:
		_show_save_notification("Load failed - No save found!", Color.RED)

func _sync_board_state_with_game_state() -> void:
	# ISS-031: BoardState no longer shadows unit state (GameState is the
	# single source of truth); the legacy sync was write-only with zero
	# readers. Kept as a no-op so the two load-path call sites stay stable.
	pass

# Re-entrancy guard for _recreate_unit_visuals(). See the function below.
var _recreate_unit_visuals_running: bool = false

func _recreate_unit_visuals() -> void:
	# Guard against overlapping runs. This is an async coroutine: queue_free is
	# deferred, so we await a frame before recreating. Two calls landing in the
	# same frame — common when a fight/charge action refresh (update_after_*_action)
	# and a phase-change / sync refresh fire together — would EACH rebuild the
	# full token set, leaving two overlapping tokens per model. That duplicate is
	# invisible at rest, but an interactive pile-in / consolidate drag then moves
	# only the first matching token and strands its twin at the original spot as a
	# "ghost" (the reported bug). Dropping the re-entrant call is safe: this run's
	# recreate loop reads GameState fresh AFTER the await, so it already reflects
	# whatever state change triggered the dropped call.
	if _recreate_unit_visuals_running:
		print("Main: _recreate_unit_visuals() already running — skipping re-entrant call to avoid duplicate tokens")
		return
	_recreate_unit_visuals_running = true

	# Clear existing tokens
	print("Clearing existing token visuals...")
	for child in token_layer.get_children():
		child.queue_free()

	# Wait a frame for queue_free to process
	await get_tree().process_frame

	# Recreate tokens for deployed units
	var units = GameState.state.get("units", {})
	var tokens_created = 0
	
	print("Recreating token visuals from ", units.size(), " units in GameState...")
	
	for unit_id in units:
		var unit = units[unit_id]
		print("  Processing unit ", unit_id, " - status: ", unit.get("status", 0))

		# Skip embarked units - they shouldn't be visible
		if unit.get("embarked_in", null) != null:
			print("    Unit is embarked - skipping visual creation")
			continue

		# Render units that are deployed or have moved/acted (but NOT in reserves)
		var status = unit.get("status", 0)
		if status >= GameStateData.UnitStatus.DEPLOYED and status != GameStateData.UnitStatus.IN_RESERVES:
			var models = unit.get("models", [])
			print("    Unit has ", models.size(), " models")
			
			for i in range(models.size()):
				var model = models[i]
				var pos = model.get("position")
				var model_id = model.get("id", "m%d" % (i+1))
				
				print("      Model ", model_id, " position: ", pos)
				
				if pos != null and model.get("alive", true):
					# Create visual token
					var token = _create_token_visual(unit_id, model)
					if token:
						token_layer.add_child(token)
						
						# Set position based on format
						var final_pos: Vector2
						if pos is Dictionary:
							final_pos = Vector2(pos.x, pos.y)
						else:
							final_pos = pos
							
						token.position = final_pos
						tokens_created += 1
						
						print("        Created token at ", final_pos)
				else:
					print("        Skipped model (no position or dead)")
	
	print("Recreated ", tokens_created, " unit tokens")

	_recreate_unit_visuals_running = false

func _create_token_visual(unit_id: String, model: Dictionary) -> Node2D:
	# Use the existing TokenVisual class
	var token = preload("res://scripts/TokenVisual.gd").new()

	# Set properties
	var unit = GameState.get_unit(unit_id)
	token.owner_player = unit.get("owner", 1)
	token.is_preview = false

	# Pass complete model data for base shape handling
	token.set_model_data(model)

	# Extract model number from ID (e.g., "m1" -> 1)
	var model_id = model.get("id", "m1")
	if model_id.begins_with("m"):
		token.model_number = model_id.substr(1).to_int()
	else:
		token.model_number = 1

	# Set metadata for charge movement and other controllers
	token.set_meta("unit_id", unit_id)
	token.set_meta("model_id", model_id)

	# Redraw now that unit_id meta is set (needed for overlay glyphs)
	token.queue_redraw()

	return token

func update_unit_visuals(unit_id: String) -> void:
	"""Update visual tokens for a specific unit"""
	print("╔══════════════════════════════════════════════════════════════════")
	print("║ Main.update_unit_visuals() CALLED")
	print("║ unit_id: ", unit_id)
	print("╚══════════════════════════════════════════════════════════════════")

	var unit = GameState.get_unit(unit_id)
	print("Main: Unit lookup result:")
	print("  - unit.is_empty(): ", unit.is_empty())

	if unit.is_empty():
		push_error("Main: ❌ Unit not found in GameState: ", unit_id)
		return

	print("Main: Unit found: ", unit.get("meta", {}).get("name", unit_id))

	# Iterate through model tokens in TokenLayer (NOT BoardView!)
	var token_layer = $BoardRoot/TokenLayer
	print("Main: TokenLayer lookup:")
	print("  - token_layer is null: ", token_layer == null)

	if not token_layer:
		push_error("Main: ❌ TokenLayer not found!")
		return

	print("Main: TokenLayer found at: ", token_layer.get_path())

	var models = unit.get("models", [])
	print("Main: Unit has %d models" % models.size())

	var tokens_updated = 0
	var tokens_hidden = 0
	var tokens_not_found = 0

	for i in range(models.size()):
		var model = models[i]
		var model_id = model.get("id", "m%d" % i)
		var model_alive = model.get("alive", true)

		print("Main: Processing model %d/%d: %s (alive=%s)" % [i+1, models.size(), model_id, model_alive])

		# Find token visual for this model BY METADATA (tokens don't have names!)
		print("  - Searching token_layer children for unit_id=%s, model_id=%s" % [unit_id, model_id])

		var token = null
		for child in token_layer.get_children():
			if child.has_meta("unit_id") and child.has_meta("model_id"):
				if child.get_meta("unit_id") == unit_id and child.get_meta("model_id") == model_id:
					token = child
					break

		print("  - token found: ", token != null)

		if token:
			print("  - Token found at: ", token.get_path())
			print("  - Token visible before: ", token.visible)

			# P1-67: Also sync token position from GameState (not just visibility)
			var model_pos = model.get("position")
			if model_pos != null:
				var target_pos: Vector2
				if model_pos is Dictionary:
					target_pos = Vector2(model_pos.get("x", 0), model_pos.get("y", 0))
				else:
					target_pos = model_pos
				if token.position.distance_to(target_pos) > 1.0:
					print("  - P1-67: Syncing token position from (%.1f, %.1f) to (%.1f, %.1f)" % [token.position.x, token.position.y, target_pos.x, target_pos.y])
					_tween_token_to(token, target_pos)

			# Also sync rotation from GameState
			var model_rotation = model.get("rotation", 0.0)
			if "model_data" in token and token.model_data is Dictionary:
				var current_rotation = token.model_data.get("rotation", 0.0)
				if abs(current_rotation - model_rotation) > 0.001:
					print("  - Syncing token rotation from %.3f to %.3f" % [current_rotation, model_rotation])
					token.model_data["rotation"] = model_rotation
					token.queue_redraw()

			if model_alive:
				# Model is alive → ensure visible
				token.visible = true
				print("  - ✅ Model alive → token.visible = true")
			else:
				# T5-V4: Fade-out death animation instead of instant hide
				if token.visible:
					_animate_token_death(token, unit_id, model_id)
				else:
					token.visible = false
				tokens_hidden += 1
				print("╔══════════════════════════════════════════════════════════════════")
				print("║ ✅ 💀 MODEL TOKEN HIDDEN")
				print("║ Unit: ", unit_id)
				print("║ Model: ", model_id)
				print("║ Token path: ", token.get_path())
				print("║ Token visible: false (with fade animation)")
				print("╚══════════════════════════════════════════════════════════════════")

			tokens_updated += 1
		else:
			tokens_not_found += 1
			push_error("Main: ⚠ Token not found for unit_id=%s, model_id=%s" % [unit_id, model_id])

	print("╔══════════════════════════════════════════════════════════════════")
	print("║ Main.update_unit_visuals() COMPLETE")
	print("║ Unit: ", unit_id)
	print("║ Models processed: ", models.size())
	print("║ Tokens updated: ", tokens_updated)
	print("║ Tokens hidden: ", tokens_hidden)
	print("║ Tokens not found: ", tokens_not_found)
	print("╚══════════════════════════════════════════════════════════════════")

func refresh_all_model_visuals() -> void:
	"""Refresh visual state of all model tokens based on GameState"""
	var units = GameState.state.get("units", {})

	for unit_id in units:
		update_unit_visuals(unit_id)

	print("Main: Refreshed all model visuals")

func _animate_token_death(token: Node2D, unit_id: String, model_id: String) -> void:
	"""T5-V4: Animate token death — flash white then fade to invisible."""
	print("Main: T5-V4 death fade animation for %s:%s" % [unit_id, model_id])
	# Trigger death animation on TokenVisual if available
	_trigger_token_animation(token, "death")
	var death_tween = token.create_tween()
	# Flash white briefly
	death_tween.tween_property(token, "modulate", Color(2.0, 1.5, 1.5, 1.0), 0.1)
	# Fade out to transparent
	death_tween.tween_property(token, "modulate", Color(0.5, 0.1, 0.1, 0.0), 0.4).set_ease(Tween.EASE_IN)
	# Hide and reset modulate after fade completes
	death_tween.tween_callback(func():
		token.visible = false
		token.modulate = Color.WHITE
	)


func _trigger_token_animation(token: Node2D, anim_name: String) -> void:
	"""Trigger an animation on a token node. Handles both direct TokenVisual
	   nodes and container nodes with TokenVisual children."""
	if token.has_method("play_animation"):
		token.play_animation(anim_name)
	else:
		for child in token.get_children():
			if child.has_method("play_animation"):
				child.play_animation(anim_name)


func trigger_unit_animation(unit_id: String, anim_name: String) -> void:
	"""Trigger an animation on all token visuals belonging to a unit.
	   Can be called from game controllers to animate models."""
	var tl = get_node_or_null("BoardRoot/TokenLayer")
	if not tl:
		return
	for child in tl.get_children():
		if child.has_meta("unit_id") and child.get_meta("unit_id") == unit_id:
			_trigger_token_animation(child, anim_name)
		else:
			for grandchild in child.get_children():
				if grandchild.has_meta("unit_id") and grandchild.get_meta("unit_id") == unit_id:
					_trigger_token_animation(grandchild, anim_name)


func _debug_load_system():
	print("\n=== Quick Load Debug ===")
	
	# Check if save file exists (in SaveLoadManager's save directory — user://saves/ on desktop)
	var file_path = SaveLoadManager.save_directory + "quicksave" + SaveLoadManager.SAVE_EXTENSION
	if FileAccess.file_exists(file_path):
		print("✅ Quicksave file exists at: ", file_path)
		
		# Try to read the file
		var file = FileAccess.open(file_path, FileAccess.READ)
		if file:
			var content = file.get_as_text()
			file.close()
			print("File size: ", content.length(), " bytes")
			
			# Try to parse it
			var json = JSON.new()
			var parse_result = json.parse(content)
			if parse_result == OK:
				var data = json.data
				print("✅ JSON parse successful")
				print("Save contains keys: ", data.keys())
				if data.has("state"):
					print("State meta: ", data["state"].get("meta", {}))
			else:
				print("❌ JSON parse failed: ", parse_result)
		else:
			print("❌ Could not open file for reading")
	else:
		print("❌ Quicksave file does not exist")
	
	# Check SaveLoadManager state
	if SaveLoadManager:
		print("✅ SaveLoadManager exists")
	else:
		print("❌ SaveLoadManager not available")
	
	print("=== Debug Complete ===\n")

func _show_save_notification(message: String, color: Color) -> void:
	# Simple notification using the status label temporarily
	var original_text = status_label.text
	var original_color = status_label.modulate
	
	status_label.text = message
	status_label.modulate = color
	
	# Create a timer to restore original text after 2 seconds
	var timer = Timer.new()
	timer.wait_time = 2.0
	timer.one_shot = true
	timer.timeout.connect(func():
		status_label.text = original_text
		status_label.modulate = original_color
		timer.queue_free()
	)
	add_child(timer)
	timer.start()

func _on_autosave_completed(file_path: String) -> void:
	print("SAVE-10: Autosave completed: %s" % file_path)
	var toast_mgr = get_node_or_null("/root/ToastManager")
	if toast_mgr:
		toast_mgr.show_toast("Game autosaved", Color(0.5, 0.8, 1.0), 1.5)
	else:
		_show_save_notification("Autosaved", Color(0.5, 0.8, 1.0))

func _on_save_completed(file_path: String, metadata: Dictionary) -> void:
	print("Save completed: %s" % file_path)
	# SAVE-20: Dismiss progress indicator on save completion
	_dismiss_save_load_progress()
	# Auto-generated saves (e.g. the phase-start autosave) report via the subtle
	# "Game autosaved" toast (the autosave_completed signal); don't ALSO flash the
	# prominent "Game saved!" status banner, which on the itch.io web build would
	# otherwise fire at the start of every phase.
	var is_autosave = metadata.get("save_info", {}).get("save_type", "") == "autosave" or metadata.get("auto_generated", false)
	if is_autosave:
		return
	# An AI test case snapshot (Good/Bad call on the suggestion card) confirms
	# itself on the card + its own toast — not the game's "Game saved!" banner.
	if metadata.get("save_info", {}).get("save_type", "") == "ai_test_case":
		return
	# Confirm manual saves on every platform (desktop used to save silently)
	_show_save_notification("Game saved!", Color.GREEN)

func _on_load_completed(file_path: String, metadata: Dictionary) -> void:
	print("Load completed: %s" % file_path)

	# SAVE-20: Dismiss progress indicator on load completion
	_dismiss_save_load_progress()

	# P2-12: Show fade overlay during mid-game load to hide visual reconstruction
	_show_game_loaded_overlay()

	# Clear debug visualizations after load
	_clear_debug_visualizations()

	if OS.has_feature("web"):
		_show_save_notification("Game loaded!", Color.BLUE)

	# Unified load path: use _apply_loaded_state for both web and desktop.
	# On desktop, the load_completed signal fires synchronously inside load_game(),
	# so _on_load_requested would also call _apply_loaded_state — causing double
	# execution and a freeze. Now only this signal handler triggers state restoration.
	call_deferred("_apply_loaded_state")

# Helper method to clear debug visualizations safely
func _clear_debug_visualizations() -> void:
	var board_root = get_node_or_null("BoardRoot")
	if not board_root:
		return

	var los_debug = board_root.get_node_or_null("LoSDebugVisual")
	if los_debug and is_instance_valid(los_debug) and los_debug.has_method("clear_all_debug_visuals"):
		los_debug.clear_all_debug_visuals()

	# Vision map: the loaded game has different units, so the shading (and the
	# selector panel, if open) is stale — drop both.
	var vision_overlay = board_root.get_node_or_null("VisionMapOverlay")
	if vision_overlay and is_instance_valid(vision_overlay) and vision_overlay.has_method("clear_map"):
		vision_overlay.clear_map()
	if _vision_map_panel and is_instance_valid(_vision_map_panel) and _vision_map_panel.visible:
		_close_vision_map_panel()

func _on_save_failed(error: String) -> void:
	print("Save failed: %s" % error)
	# SAVE-20: Dismiss progress indicator on failure
	_dismiss_save_load_progress()
	# Surface the failure on every platform — the old web-only gate meant the
	# broken desktop save path (read-only res://saves/ in exported builds)
	# failed without the player ever seeing an error.
	_show_save_notification("Save failed: " + error, Color.RED)

func _on_load_failed(error: String) -> void:
	print("Load failed: %s" % error)
	# SAVE-20: Dismiss progress indicator on failure
	_dismiss_save_load_progress()
	# Dismiss game loaded overlay if it was shown (prevents permanent input freeze)
	_dismiss_game_loaded_overlay()
	_show_save_notification("Load failed: " + error, Color.RED)

# SAVE-20: Signal handlers for save/load progress indicator
func _on_save_started(file_path: String) -> void:
	print("Main: SAVE-20 Save started: %s" % file_path)
	_show_save_load_progress("Saving")

func _on_load_started(file_path: String) -> void:
	print("Main: SAVE-20 Load started: %s" % file_path)
	_show_save_load_progress("Loading")

func _on_save_load_progress(stage: String, detail: String) -> void:
	_update_save_load_progress(detail)

func _on_delete_completed_main(save_name: String) -> void:
	print("Main: Cloud delete completed: ", save_name)
	_show_save_notification("Save deleted!", Color.ORANGE)

func _apply_loaded_state() -> void:
	# SAVE-4: Web platform load path — delegates to _refresh_after_load() for full restore.
	# Both desktop and web paths now use the same comprehensive restore logic.
	print("Main: _apply_loaded_state() called (delegating to _refresh_after_load)")
	await _refresh_after_load()

# Multiplayer sync handler - called when guest receives initial state or game starts
func _on_network_game_started() -> void:
	print("Main: Network game started signal received")

	# P3-56: Dismiss the web relay loading overlay now that host state is received
	_dismiss_web_relay_loading_overlay()

	# Refresh all visuals and UI after receiving initial state
	if NetworkManager and NetworkManager.is_networked():
		print("Main: Refreshing UI after network game started")

		# Recreate unit visuals
		_recreate_unit_visuals()

		# Refresh unit lists
		refresh_unit_list()

		# Update UI
		update_ui()
		update_ui_for_phase()
		update_deployment_zone_visibility()

		print("Main: UI refresh complete after network game started")

func _on_score_changed(player: int, points: int, reason: String) -> void:
	_update_score_display()
	# T-099: append entry to VP timeline history
	_record_vp_timeline_entry(player, points, reason)

func _on_secondary_score_changed(_player: int, _vp: int, _mission_id: String) -> void:
	_update_score_display()

# P3-120: Update CP display immediately when a stratagem is used
## HUD status line for an in-progress reactive normal move (SCARPER!,
## WHIRLIGIG EVASION, WHILE THEIR BACKS ARE TURNED, ...): "Player 2: SCARPER!
## move — drag Gretchin Alpha up to 3", then End This Unit's Move". "" when no
## reactive move is in progress (LIVE-8).
func _reactive_move_status_text() -> String:
	var phase = PhaseManager.get_current_phase_instance() if PhaseManager else null
	if phase == null or not ("active_moves" in phase):
		return ""
	for uid in phase.active_moves:
		var md: Dictionary = phase.active_moves[uid]
		if not md.get("is_reactive_move", false) or md.get("completed", false):
			continue
		var owner := int(GameState.get_unit(str(uid)).get("owner", 0))
		var src: String = MovementController.reactive_move_source(md)
		var uname := GameState.get_unit_display_name(str(uid))
		var cap := MovementController._fmt_inches(float(md.get("move_cap_inches", 0.0)))
		# LV-5: the long form ("Player 2: SCARPER! move — drag … then End This
		# Unit's Move") lost its instruction to the ellipsis at 1920 px. Use the
		# most detailed form that FITS the top bar; the unit and the rule are also
		# on the right panel, so they are dropped first.
		return _first_fitting_status_text([
			"P%d %s: drag %s ≤%s\", then End This Unit's Move" % [owner, src, uname, cap],
			"P%d %s: drag ≤%s\", then End This Unit's Move" % [owner, src, cap],
			"P%d: drag %s ≤%s\", then End This Unit's Move" % [owner, uname, cap],
			"P%d: drag ≤%s\", then End This Unit's Move" % [owner, cap],
		])
	return ""


## The first of `candidates` that fits the top-bar status label without the
## ellipsis (the last one when none does, or when the label is not laid out).
func _first_fitting_status_text(candidates: Array) -> String:
	if candidates.is_empty():
		return ""
	if status_label == null or not is_instance_valid(status_label) or status_label.size.x <= 0.0:
		return str(candidates[0])
	var font: Font = status_label.get_theme_font("font")
	var fsize: int = status_label.get_theme_font_size("font_size")
	if font == null:
		return str(candidates[0])
	for c in candidates:
		if font.get_string_size(str(c), HORIZONTAL_ALIGNMENT_LEFT, -1, fsize).x <= status_label.size.x:
			return str(c)
	return str(candidates[candidates.size() - 1])


func _on_stratagem_used_update_display(_player: int, _stratagem_id: String, _target_unit_id: String) -> void:
	_update_score_display()
	# DELICIOUS EATING SQUIGS revives destroyed models at a new set-up spot
	# (01.02.03): rebuild the tokens so the revived models appear (human S-panel
	# use and AI use alike).
	var sm = get_node_or_null("/root/StratagemManager")
	if sm and str(sm.get_stratagem(_stratagem_id).get("csv_id", "")) == "delicious-eating-squigs-kult-of-speed":
		call_deferred("_recreate_unit_visuals")

# Multiplayer sync handler
func _on_network_result_applied(result: Dictionary) -> void:
	print("Main: Network result applied, recreating visuals")
	_show_fire_overwatch_summary(result)
	_maybe_begin_networked_rapid_ingress(result)

	# Check if phase changed
	var diffs = result.get("diffs", [])
	var phase_changed = false
	var new_phase = null

	for diff in diffs:
		if diff.get("op") == "set" and diff.get("path") == "meta.phase":
			phase_changed = true
			new_phase = diff.get("value")
			break

	# If phase changed, update phase managers and controllers
	if phase_changed and new_phase != null:
		print("Main: Phase changed via network to: ", new_phase)
		current_phase = new_phase

		# Transition PhaseManager to new phase — but only if it isn't already
		# there. PhaseManager transitions itself on the host (phase_completed →
		# advance_to_next_phase) and on clients (host phase-change RPC); doing
		# it again here created a SECOND phase instance whose deferred
		# auto-complete then skipped the following phase in multiplayer.
		if PhaseManager and PhaseManager.has_method("transition_to_phase"):
			var inst = PhaseManager.current_phase_instance
			if inst != null and "phase_type" in inst and inst.phase_type == new_phase:
				print("Main: PhaseManager already in phase %s — skipping duplicate transition" % str(new_phase))
			else:
				print("Main: Transitioning PhaseManager to phase: ", new_phase)
				PhaseManager.transition_to_phase(new_phase)

		# Wait for phase transition
		await get_tree().process_frame

		# Recreate phase controllers for new phase
		print("Main: Recreating phase controllers for new phase")
		await setup_phase_controllers()

		# Update phase-specific UI
		update_ui_for_phase()

	# Check if active_player changed — refresh waiting overlay so it reflects the new state
	for diff in diffs:
		if diff.get("op") == "set" and diff.get("path") == "meta.active_player":
			print("Main: Active player changed via network to: ", diff.get("value"))
			_update_waiting_for_opponent_overlay()
			break

	# Check if this is a staging action (doesn't modify GameState, only phase-local state)
	# These actions already update visuals via signals, so skip recreation
	var action_type = result.get("action_type", "")
	var is_staging_action = action_type in [
		"STAGE_MODEL_MOVE",           # Movement staging
		"PREVIEW_MODEL_MOVE",         # Movement preview
		"BEGIN_NORMAL_MOVE",          # Movement initialization
		"BEGIN_ADVANCE",              # Movement initialization
		"BEGIN_FALL_BACK",            # Movement initialization
		"LOCK_MOVEMENT_MODE",         # Movement mode lock
		"SET_ADVANCE_BONUS",          # Movement dice roll
		"UNDO_LAST_MODEL_MOVE",       # Movement undo (handles own visuals)
		"RESET_UNIT_MOVE",            # Movement reset (handles own visuals)
		"SELECT_TARGET",              # Shooting target selection
		"DECLARE_CHARGE",             # Charge declaration
	]

	# P3-101: In multiplayer, pile-in/consolidation movements are animated by
	# _animate_fight_movement_tokens in NetworkManager. Recreating visuals immediately
	# would teleport tokens to final positions, overriding the smooth tween animation.
	# Only skip for remote player actions (the local player's tokens are already correct).
	var is_animated_action = false
	if action_type in ["PILE_IN", "CONSOLIDATE"]:
		var nm = get_node_or_null("/root/NetworkManager")
		if nm and nm.is_networked():
			var action_player = result.get("action_data", {}).get("player", -1)
			var local_player = nm.get_local_player()
			if action_player != local_player:
				is_animated_action = true
				print("Main: P3-101: Skipping visual recreation for remote %s — animation handles it" % action_type)

	# Only recreate visuals if state actually changed in GameState
	if not is_staging_action and not is_animated_action and diffs.size() > 0:
		# Recreate unit visuals to reflect the new state
		_recreate_unit_visuals()
	elif not is_staging_action:
		print("Main: Skipping visual recreation - no state changes")

	# Update UI to show current state
	update_ui()
	refresh_unit_list()

# Save/Load Dialog handlers
func _toggle_save_load_menu() -> void:
	if save_load_dialog.visible:
		save_load_dialog.hide()
		print("Save/Load dialog hidden")
	else:
		# Show the dialog and ensure it gets focus
		save_load_dialog.show_dialog()
		print("Save/Load dialog shown")

func _on_main_menu_requested() -> void:
	print("Main: Returning to Main Menu")
	# Clean up network state so next game doesn't think it's still networked
	if NetworkManager.is_networked():
		print("Main: Disconnecting network before returning to menu")
		NetworkManager.disconnect_network()
	# MEM-11: stop the AI and the replay recording before leaving the game.
	# Both live in autoloads, so without this an abandoned AI-vs-AI game kept
	# simulating (and recording snapshots) invisibly behind the main menu,
	# growing memory until the browser killed the tab.
	_stop_background_game_activity()
	# Reset PhaseManager state so it doesn't carry stale phase instances into the next game
	var phase_manager = get_node_or_null("/root/PhaseManager")
	if phase_manager:
		phase_manager.reset()
	get_tree().change_scene_to_file("res://scenes/MainMenu.tscn")

# MEM-11: disable AI evaluation and finalize any in-progress replay recording.
# Called on every route back to the main menu.
func _stop_background_game_activity() -> void:
	if AIPlayer and AIPlayer.enabled:
		print("Main: Disabling AI before leaving the game scene")
		AIPlayer.enabled = false
		AIPlayer.ai_players = {1: false, 2: false}
	if ReplayManager and ReplayManager.is_recording:
		print("Main: Stopping replay recording before leaving the game scene")
		ReplayManager.stop_recording()

func _on_save_requested(save_name: String) -> void:
	print("Main: Save requested with name: ", save_name)

	# Create metadata with user description
	var user_description = save_name
	var metadata = {
		"type": "manual",
		"description": user_description
	}

	# Show saving notification
	_show_save_notification("Saving...", Color.YELLOW)

	# Perform save (on web this is async - result comes via signals)
	var success = SaveLoadManager.save_game(save_name, metadata)
	if not success:
		_show_save_notification("Save failed!", Color.RED)

func _on_load_requested(save_file: String, owner_id: String = "") -> void:
	print("Main: Load requested for file: ", save_file, " (owner_id: ", owner_id, ")")

	# SAVE-1: Cancel any active AI thinking before load to prevent stale actions
	var ai_player = get_node_or_null("/root/AIPlayer")
	if ai_player and ai_player.has_method("cancel_ai_before_load"):
		ai_player.cancel_ai_before_load()

	# Show loading notification
	_show_save_notification("Loading...", Color.YELLOW)

	# Perform load — result comes via load_completed/load_failed signals for both
	# web (async) and desktop (synchronous, signal fires inside load_game).
	# State restoration is handled entirely by _on_load_completed → _apply_loaded_state.
	var success = SaveLoadManager.load_game(save_file, owner_id)
	if not OS.has_feature("web") and not success:
		_show_save_notification("Load failed!", Color.RED)

func _on_delete_requested(save_file: String) -> void:
	print("Main: Delete requested for file: ", save_file)

	# Perform deletion (on web this is async - result comes via delete_completed signal)
	var success = SaveLoadManager.delete_save_file(save_file)
	if OS.has_feature("web"):
		_show_save_notification("Deleting...", Color.YELLOW)
	elif success:
		_show_save_notification("Save deleted!", Color.ORANGE)
		print("Save file deleted successfully: ", save_file)
	else:
		_show_save_notification("Delete failed!", Color.RED)
		print("Failed to delete save file: ", save_file)

func _refresh_after_load() -> void:
	# SAVE-4: Completely refresh all game state, visuals, and systems after loading a save.
	# This must fully restore the game to the loaded state without any stale data.
	print("Main: _refresh_after_load() called")

	# --- Step 1: Clear transient state from previous session ---
	print("Main: SAVE-4 Step 1 — Clearing transient state")
	_selected_unit_for_reserves = ""
	_reinforcement_placement_type = ""

	# --- Step 2: Clear stale visual elements ---
	print("Main: SAVE-4 Step 2 — Clearing stale visuals")

	# Clear ghost layer (movement preview ghosts from previous state)
	if ghost_layer:
		for child in ghost_layer.get_children():
			child.queue_free()
		print("Main: Cleared ghost layer")

	# Clear AI unit highlight rings
	_clear_ai_unit_highlights()

	# Hide AI thinking indicator (AI state is reset by _reinitialize_ai_after_load)
	_hide_ai_thinking_indicator()

	# Hide waiting overlay (stale multiplayer/AI waiting state)
	_hide_waiting_overlay()

	# Clear any active deployment placement
	if deployment_controller and deployment_controller.is_placing():
		deployment_controller.undo()

	# --- Step 3: Clear stale system caches and logs ---
	print("Main: SAVE-4 Step 3 — Clearing dependent system caches")

	# Clear stale game event log (entries from pre-load game are irrelevant)
	if GameEventLog:
		GameEventLog.clear()
		print("Main: Cleared GameEventLog")

	# Clear dice history (rolls from pre-load game are irrelevant)
	if DiceHistoryPanel:
		DiceHistoryPanel.clear()
		print("Main: Cleared DiceHistoryPanel")

	# Clear LoS cache (cached line-of-sight calculations are invalid after load)
	if EnhancedLineOfSight and EnhancedLineOfSight.has_method("clear_cache"):
		EnhancedLineOfSight.clear_cache()
		print("Main: Cleared EnhancedLineOfSight cache")

	# Clear measuring tape visuals (measurements from pre-load are stale)
	if MeasuringTapeManager and MeasuringTapeManager.has_method("clear_all_measurements"):
		MeasuringTapeManager.clear_all_measurements()
		print("Main: Cleared MeasuringTapeManager measurements")

	# Clear right panel phase UI before rebuilding
	_clear_right_panel_phase_ui()

	# --- Step 4: Sync core state ---
	print("Main: SAVE-4 Step 4 — Syncing core state")

	# Get the current phase from loaded GameState
	current_phase = GameState.get_current_phase()
	print("Main: Loaded phase is: ", current_phase)

	# Sync BoardState with loaded GameState (critical for legacy visual components)
	_sync_board_state_with_game_state()

	# --- Step 5: Re-initialize AI player ---
	print("Main: SAVE-4 Step 5 — Re-initializing AI")

	# SAVE-1: Re-initialize AI player from loaded game_config using dedicated load path
	# This cancels thinking, resets runtime state, and reconfigures without triggering
	# immediate evaluation (evaluation is deferred until phase controllers are ready)
	_reinitialize_ai_after_load()

	# --- Step 6: Transition phase and recreate controllers ---
	print("Main: SAVE-4 Step 6 — Transitioning phase and recreating controllers")

	# CRITICAL: Transition PhaseManager to loaded phase FIRST
	# This creates the phase instance that controllers will reference
	print("Main: Transitioning PhaseManager to loaded phase: ", current_phase)
	if PhaseManager and PhaseManager.has_method("transition_to_phase"):
		PhaseManager.transition_to_phase(current_phase)
		print("Main: Phase transition complete")
	else:
		print("Main: WARNING - Could not transition to phase (PhaseManager not available)")

	# Wait one frame for phase transition to complete
	await get_tree().process_frame

	# CRITICAL: Recreate phase controllers for the loaded phase
	# This ensures phase-specific UI (like "End Command Phase" button) works
	# Controllers will now reference the correct phase instance from PhaseManager
	print("Main: Recreating phase controllers after load...")
	await setup_phase_controllers()

	# Wait one frame for controllers to initialize
	await get_tree().process_frame

	# --- Step 7: Refresh all UI elements ---
	print("Main: SAVE-4 Step 7 — Refreshing UI elements")

	refresh_unit_list()
	update_ui()
	update_deployment_zone_visibility()

	# Update score display and round indicator for loaded state
	_update_score_display()
	_update_round_indicator()

	# --- Step 8: Recreate unit visuals ---
	print("Main: SAVE-4 Step 8 — Recreating unit visuals")

	# _recreate_unit_visuals() clears existing tokens before recreating them
	_recreate_unit_visuals()
	print("Main: Unit visuals recreated")

	# Update phase-specific UI (after visuals are ready)
	update_ui_for_phase()

	# --- Step 9: Trigger AI evaluation ---
	print("Main: SAVE-4 Step 9 — Triggering AI evaluation")

	# SAVE-1: Now that phase controllers and visuals are ready, trigger AI evaluation
	var ai_player = get_node_or_null("/root/AIPlayer")
	if ai_player and ai_player.has_method("request_evaluation_after_load"):
		ai_player.request_evaluation_after_load()

	# P2-12: Dismiss the fade overlay now that everything is restored
	_dismiss_game_loaded_overlay()

	# History browser: the pre-load recording describes a different game, so reset
	# it and start fresh from the loaded state (which becomes the new step 0).
	if ReplayManager and ReplayManager.has_method("cleanup"):
		var nm = get_node_or_null("/root/NetworkManager")
		var is_client: bool = nm != null and nm.is_networked() and not nm.is_host()
		ReplayManager.cleanup()
		if not is_client:
			ReplayManager.start_recording(ReplayManager.should_auto_record())
			print("Main: Replay recording restarted after load")

	print("Main: _refresh_after_load() complete — all state fully restored")

func update_deployment_zone_visibility() -> void:
	# P3-52: Show the active player's zone brightly and dim/desaturate the opponent's zone
	var active_player = GameState.get_active_player()
	print("Main: update_deployment_zone_visibility — active_player=%d" % active_player)

	# Active zone colors: saturated and bright
	# Inactive zone colors: desaturated (shifted toward gray) and dimmed
	# Active alpha kept low — at 0.65 the zone fill flooded the board and hid
	# the battlefield beneath it; the animated borders carry the emphasis.
	var p1_active_color = Color(0, 0.1, 1, 0.3)        # Saturated blue, translucent
	var p1_dimmed_color = Color(0.25, 0.25, 0.45, 0.12) # Desaturated grayish-blue, low alpha
	var p2_active_color = Color(1, 0.1, 0, 0.3)         # Saturated red, translucent
	var p2_dimmed_color = Color(0.45, 0.25, 0.25, 0.12) # Desaturated grayish-red, low alpha

	var p1_active_border = Color(0, 0.3, 1, 1)         # Bright blue border
	var p1_dimmed_border = Color(0.35, 0.35, 0.5, 0.4) # Desaturated dim blue border
	var p2_active_border = Color(1, 0.3, 0, 1)         # Bright red border
	var p2_dimmed_border = Color(0.5, 0.35, 0.35, 0.4) # Desaturated dim red border

	if active_player == 1:
		p1_zone.modulate = p1_active_color
		p2_zone.modulate = p2_dimmed_color
	else:
		p1_zone.modulate = p1_dimmed_color
		p2_zone.modulate = p2_active_color

	p1_zone.visible = true
	p2_zone.visible = true

	# Set active/dimmed state on zone visuals for border and detail rendering
	if p1_zone.has_method("set_active"):
		p1_zone.set_active(true)  # Both zones stay active for border rendering
		p1_zone.border_color = p1_active_border if active_player == 1 else p1_dimmed_border
		p1_zone.is_dimmed = (active_player != 1)
	if p2_zone.has_method("set_active"):
		p2_zone.set_active(true)  # Both zones stay active for border rendering
		p2_zone.border_color = p2_active_border if active_player == 2 else p2_dimmed_border
		p2_zone.is_dimmed = (active_player != 2)

func _toggle_deployment_zones() -> void:
	# During deployment phase, zones are always visible - no toggling needed
	if current_phase == GameStateData.Phase.DEPLOYMENT:
		print("Main: Deployment zones are always visible during deployment phase")
		return

	_deployment_zones_toggled_on = not _deployment_zones_toggled_on
	print("Main: Deployment zones toggled %s" % ("ON" if _deployment_zones_toggled_on else "OFF"))

	if _deployment_zones_toggled_on:
		# Show both zones with semi-transparent coloring (no dimming outside deployment)
		p1_zone.modulate = Color(0, 0, 1, 0.3)
		p2_zone.modulate = Color(1, 0, 0, 0.3)
		p1_zone.visible = true
		p2_zone.visible = true
		if p1_zone.has_method("set_active"):
			p1_zone.set_active(true)
			p1_zone.border_color = Color(0, 0.3, 1, 1)
			p1_zone.is_dimmed = false
		if p2_zone.has_method("set_active"):
			p2_zone.set_active(true)
			p2_zone.border_color = Color(1, 0.3, 0, 1)
			p2_zone.is_dimmed = false
		ToastManager.show_toast("Deployment zones shown (Z to hide)", Color(0.6, 0.6, 0.8), 2.0)
	else:
		p1_zone.visible = false
		p2_zone.visible = false
		if p1_zone.has_method("set_active"):
			p1_zone.set_active(false)
		if p2_zone.has_method("set_active"):
			p2_zone.set_active(false)
		ToastManager.show_toast("Deployment zones hidden (Z to show)", Color(0.6, 0.6, 0.8), 2.0)

func _close_stale_review_dialogs() -> void:
	# A phase-change signal can reach an outgoing Main that has already left the
	# tree (tutorial Full Course swaps Main.tscn for the next lesson), where
	# get_tree() is null. Seen as "Invalid access to property 'root' on a null
	# instance" on every lesson-to-lesson transition.
	if not is_inside_tree() or get_tree() == null:
		return
	for child in get_tree().root.get_children():
		if child is AcceptDialog and is_instance_valid(child) and child.visible:
			print("Main: Closing stale dialog on phase change: %s" % child.name)
			child.hide()
			child.queue_free()
	for child in get_children():
		if child is AcceptDialog and is_instance_valid(child) and child.visible:
			if child.name != "SaveLoadDialog":
				print("Main: Closing stale child dialog on phase change: %s" % child.name)
				child.hide()
				child.queue_free()

# Phase management handlers
func _on_phase_changed(new_phase: GameStateData.Phase) -> void:
	# Stop processing phase changes if the game has ended
	if PhaseManager.game_ended:
		return

	current_phase = new_phase
	print("Phase changed to: ", GameStateData.Phase.keys()[new_phase])
	print("Active player: ", GameState.get_active_player())
	# Saved Deployments: the "Place from saved" button only lives in DEPLOYMENT.
	_refresh_saved_deployment_place_button()

	# T-110: Update phase label tooltip with phase-specific guidance
	if phase_label:
		phase_label.tooltip_text = _get_phase_tooltip_text(new_phase)

	# P1-67: Sync all token positions from GameState on phase transitions
	# This ensures token visuals match GameState when entering shooting/fight phases
	_sync_all_token_positions()

	# Hide deployment hover tooltip on phase change (T5-UX11)
	_hide_deploy_hover_tooltip()
	_hovered_deploy_unit_id = ""

	# P3-54: Hide keyboard shortcut overlay when leaving deployment
	if _keyboard_shortcut_overlay and is_instance_valid(_keyboard_shortcut_overlay):
		_keyboard_shortcut_overlay.visible = false

	# Hide deep strike exclusion bubbles on phase change
	_hide_deep_strike_exclusion()
	# Abandon any in-progress reinforcement placement: clear the P2-80 placement-type
	# choice so a stale Deep Strike / Strategic Reserves selection cannot leak into the
	# next placement started in a later phase.
	_reinforcement_placement_type = ""

	# Clear transport panel when phase changes
	update_transport_panel("")

	# Close any lingering SecondaryMissionReviewDialog from command phase
	_close_stale_review_dialogs()

	# A reactive-stratagem window (Heroic Intervention, Fire Overwatch, …) never
	# legitimately spans a phase change — it resolves inside the phase that opened
	# it. If we reach here with the input-blocking overlay still up, its owning
	# controller lost the hide-callback (game-freeze-heroic-intervention); clear it
	# now so the incoming phase is interactable.
	if _reactive_stratagem_pending:
		print("Main: Phase changed with reactive stratagem overlay still up — force-hiding it")
		hide_reactive_stratagem_waiting()

	# Clean up scout UI state when leaving the scout phase
	if _scout_active_unit_id != "":
		_scout_cleanup_after_move()

	await setup_phase_controllers()

	# Re-check after await — game may have ended while we were waiting
	if PhaseManager.game_ended:
		return

	update_ui_for_phase()

	# Update phase progress strip
	_update_phase_strip()

	# T5-V3: Show phase transition animation banner
	if phase_transition_banner:
		# The meta key is battle_round — reading the nonexistent "round" key made
		# the banner show "Round 1" for the whole game.
		var banner_round = GameState.get_battle_round()
		var banner_player = GameState.get_active_player()
		phase_transition_banner.show_phase_banner(new_phase, banner_round, banner_player)

	# P2-44: Update player turn border color, flash on turn swap
	if _player_turn_border:
		var border_player = GameState.get_active_player()
		if _last_active_player != border_player:
			_player_turn_border.flash_turn_swap(border_player)
			_last_active_player = border_player
		else:
			_player_turn_border.set_active_player(border_player)

	# Phase headers for AI turns are already written to the Game Log panel by
	# GameEventLog._on_phase_changed (for every player), so no separate overlay
	# header is emitted here anymore.

	# T5-UX10: Auto-zoom to active player's deployment zone when entering deployment phase
	if current_phase == GameStateData.Phase.DEPLOYMENT:
		var active_player = GameState.get_active_player()
		print("T5-UX10: Deployment phase entered — auto-zooming to Player %d zone" % active_player)
		focus_on_deployment_zone(active_player)

	# Debug: Check what units are available
	if current_phase == GameStateData.Phase.MOVEMENT:
		# Need to wait a frame for the phase to set the active player
		await get_tree().process_frame
		var active_player = GameState.get_active_player()
		var units = GameState.get_units_for_player(active_player)
		print("Units available for player ", active_player, ":")
		for unit_id in units:
			var unit = units[unit_id]
			print("  - ", unit_id, " (status: ", unit.get("status", 0), ")")
		
		# Re-refresh the UI after player change
		refresh_unit_list()
		update_ui()

func _on_phase_completed(phase: GameStateData.Phase) -> void:
	print("Phase completed: ", GameStateData.Phase.keys()[phase])

	# Saved Deployments: freeze the finished deployment so it can still be saved
	# once the battle is under way.
	if phase == GameStateData.Phase.DEPLOYMENT:
		_capture_live_deployment_snapshots(true)

	# Stop replay recording when game ends
	if PhaseManager.game_ended and ReplayManager and ReplayManager.is_recording:
		print("Main: Game ended, stopping replay recording")
		ReplayManager.stop_recording()

	# Show game over UI when game ends after 5 rounds
	if PhaseManager.game_ended and phase == GameStateData.Phase.SCORING:
		# Determine winner by VP
		var winner = _determine_vp_winner()
		_show_game_over_dialog(winner, "rounds_complete")

func _on_network_game_over(winner: int, reason: String) -> void:
	print("Main: Network game over - Winner: Player %d, Reason: %s" % [winner, reason])
	_show_game_over_dialog(winner, reason)

func _show_game_over_dialog(winner: int, reason: String) -> void:
	# PM-9: during a simulator run the player asked for N games, not N game-over
	# ceremonies. The dialog is exclusive and always_on_top, so it also covers
	# the simulator's own results table. The result is still collected from
	# MissionManager by PlanSimulator either way.
	var simulator = get_node_or_null("/root/PlanSimulator")
	if simulator != null and simulator.has_method("is_running") and simulator.is_running():
		print("Main: Game over during a simulator run — suppressing the dialog")
		return

	# Clean up any existing dialog
	if game_over_dialog and is_instance_valid(game_over_dialog):
		game_over_dialog.queue_free()
		game_over_dialog = null

	var dialog_script = preload("res://scripts/GameOverDialog.gd")
	game_over_dialog = AcceptDialog.new()
	game_over_dialog.set_script(dialog_script)
	game_over_dialog.exclusive = true
	game_over_dialog.always_on_top = true
	add_child(game_over_dialog)

	# Determine local player number for networked games
	var local_player_num = 0
	if NetworkManager and NetworkManager.is_networked():
		local_player_num = NetworkManager.get_local_player()

	game_over_dialog.setup(winner, reason, local_player_num)
	game_over_dialog.return_to_menu_requested.connect(_on_game_over_return_to_menu)
	game_over_dialog.popup_centered()
	print("Main: Showed game over dialog - Winner: Player %d, Reason: %s" % [winner, reason])

func _determine_vp_winner() -> int:
	if not MissionManager:
		return 0
	var vp_summary = MissionManager.get_vp_summary()
	var p1_total = vp_summary["player1"]["total"]
	var p2_total = vp_summary["player2"]["total"]
	if p1_total > p2_total:
		return 1
	elif p2_total > p1_total:
		return 2
	else:
		return 0  # Draw

func _on_game_over_return_to_menu() -> void:
	print("Main: Returning to main menu from game over")
	# Clean up network state so next game doesn't think it's still networked
	if NetworkManager.is_networked():
		print("Main: Disconnecting network before returning to menu from game over")
		NetworkManager.disconnect_network()
	# MEM-11: make sure AI + recording are fully stopped before the menu loads
	_stop_background_game_activity()
	get_tree().change_scene_to_file("res://scenes/MainMenu.tscn")

# ============================================================================
# P2-41: GRACEFUL DISCONNECT HANDLING
# ============================================================================

func _on_peer_disconnect_grace_period(disconnected_player: int) -> void:
	print("Main: Peer disconnect grace period started for Player %d" % disconnected_player)

	# Clean up any existing disconnect dialog
	if disconnect_dialog and is_instance_valid(disconnect_dialog):
		disconnect_dialog.queue_free()
		disconnect_dialog = null

	var dialog_script = preload("res://dialogs/DisconnectDialog.gd")
	disconnect_dialog = AcceptDialog.new()
	disconnect_dialog.set_script(dialog_script)
	add_child(disconnect_dialog)
	disconnect_dialog.always_on_top = true

	disconnect_dialog.save_game_requested.connect(_on_disconnect_save_game)
	disconnect_dialog.continue_single_player_requested.connect(_on_disconnect_continue_single_player.bind(disconnected_player))
	disconnect_dialog.claim_victory_requested.connect(_on_disconnect_claim_victory)

	disconnect_dialog.setup(disconnected_player)
	disconnect_dialog.popup_centered()
	print("Main: Showed disconnect dialog for Player %d" % disconnected_player)

func _on_disconnect_save_game() -> void:
	print("Main: Disconnect — saving game state")
	if SaveLoadManager:
		var metadata = {
			"reason": "disconnect_save",
			"disconnected_player": NetworkManager._disconnected_player_num,
		}
		var timestamp = Time.get_datetime_string_from_system().replace(":", "-").replace("T", "_")
		var save_name = "disconnect_save_%s" % timestamp
		SaveLoadManager.save_game(save_name, metadata)
		print("Main: Game state saved as '%s'" % save_name)
		if ToastManager:
			ToastManager.show_success("Game saved: %s" % save_name)
	else:
		print("Main: WARNING — SaveLoadManager not available, cannot save")
		if ToastManager:
			ToastManager.show_error("Save failed — SaveLoadManager not available")

func _on_disconnect_continue_single_player(disconnected_player: int) -> void:
	print("Main: Disconnect — continuing in single-player mode")
	NetworkManager.finalize_disconnect_as_single_player()
	# Enable AI for the disconnected player so the game can continue
	if AIPlayer:
		var other_player = 3 - disconnected_player
		AIPlayer.ai_players[disconnected_player] = true
		AIPlayer.ai_players[other_player] = false
		AIPlayer.enabled = true
		print("Main: AI enabled for Player %d" % disconnected_player)
		# AI-01: the departed player may owe a pending stratagem window /
		# reactive decision / follow-up move — let the AI answer it now (the
		# watchdog alone only runs while an AI is the active player).
		AIPlayer._request_evaluation()
	if ToastManager:
		ToastManager.show_info("Continuing in single-player — Player %d is now AI" % disconnected_player)

func _on_disconnect_claim_victory() -> void:
	print("Main: Disconnect — claiming victory")
	NetworkManager.finalize_disconnect_as_victory()

func _get_phase_label_text(phase: GameStateData.Phase) -> String:
	match phase:
		GameStateData.Phase.FORMATIONS: return "Declare Battle Formations"
		GameStateData.Phase.DEPLOYMENT: return "Deployment Phase"
		GameStateData.Phase.REDEPLOYMENT: return "Redeployment"
		GameStateData.Phase.SCOUT: return "Scout Moves"
		GameStateData.Phase.SCOUT_MOVES: return "Scout Moves"
		GameStateData.Phase.ROLL_OFF: return "Determine Deployment"
		GameStateData.Phase.FIRST_TURN_ROLLOFF: return "Determine First Turn"
		GameStateData.Phase.COMMAND: return "Command Phase"
		GameStateData.Phase.MOVEMENT: return "Movement Phase"
		GameStateData.Phase.SHOOTING: return "Shooting Phase"
		GameStateData.Phase.CHARGE: return "Charge Phase"
		GameStateData.Phase.FIGHT: return "Fight Phase"
		GameStateData.Phase.SCORING: return "Scoring Phase"
		GameStateData.Phase.MORALE: return "Morale Phase"
		_: return "Unknown Phase"

# T-110: Phase-specific tooltip text shown when hovering the phase label.
func _get_phase_tooltip_text(phase: GameStateData.Phase) -> String:
	match phase:
		GameStateData.Phase.FORMATIONS:
			return "Declare leader attachments and reserves before deployment."
		GameStateData.Phase.DEPLOYMENT:
			return "Place your units within your deployment zone. Press G for grid."
		GameStateData.Phase.REDEPLOYMENT:
			return "Optional redeployment moves before turn 1."
		GameStateData.Phase.SCOUT, GameStateData.Phase.SCOUT_MOVES:
			return "Move SCOUT-keyword units up to 9\" before the first turn."
		GameStateData.Phase.ROLL_OFF:
			return "Roll off to determine who deploys first (Attacker/Defender)."
		GameStateData.Phase.FIRST_TURN_ROLLOFF:
			return "Roll off to determine who takes the first turn."
		GameStateData.Phase.COMMAND:
			return "Generate CP, score Command Points, choose Battle Mastery, take command stratagems. Press S for stratagems."
		GameStateData.Phase.MOVEMENT:
			return "Move each unit up to its Movement value. Use Advance for D6 extra inches but no shooting/charging."
		GameStateData.Phase.SHOOTING:
			return "Pick a unit, declare targets, resolve attacks. Battle-shocked units cannot shoot."
		GameStateData.Phase.CHARGE:
			return "Declare charges (12\" max), roll 2D6, end within engagement range to fight."
		GameStateData.Phase.FIGHT:
			return "Fights First units fight, then alternate. Pile in 3\", make attacks, consolidate 3\"."
		GameStateData.Phase.SCORING:
			return "Score primary (objectives held) and secondary mission VP."
		GameStateData.Phase.MORALE:
			return "Battle-shock tests for units below Half-strength."
		_:
			return "Current phase. Press ? for keyboard shortcuts."

# The pad glyph prefix for the phase-action button, e.g. "[☰] ". Mirrors the
# keyboard "[Enter] " prefix so the Steam Deck's Menu (☰) button — the one bound
# to pad_phase_action / End Phase — is named on the button itself. Uses GlyphDB
# so the glyph stays a single source of truth with the hint bar.
func _phase_action_pad_prefix() -> String:
	return "[%s] " % GlyphDB.glyph_text("menu")

# True while the pad's ☰ (Start) button still presses THIS button. ☰ is
# context-dependent (see _input's pad_phase_action branch): mid-move it confirms
# the unit's move, with targets assigned it confirms targets, mid-carry it places
# the held model and confirms, and only when none of those apply does it fall
# through to the End-Phase confirm. PadRouter computes that meaning once, for the
# hint bar's ☰ chip; this reads the same value so the button and the chip agree.
func _pad_start_ends_phase() -> bool:
	if PadRouter == null or not PadRouter.has_method("start_owns_phase_action"):
		return true
	return PadRouter.start_owns_phase_action()

# The shortcut prefix for the current input device: pad → "[☰] ", KBM → "[Enter] ".
# On a pad the "[☰] " is dropped while a context action owns Start — otherwise the
# button claims "[☰] End Movement Phase" at the very moment ☰ means "confirm this
# unit's move" (the contradiction T1 step 12, "LOCK IT IN!", walked players into).
func _phase_action_prefix() -> String:
	if InputDeviceManager and InputDeviceManager.is_pad_active():
		if not _pad_start_ends_phase():
			return ""
		return _phase_action_pad_prefix()
	return _PHASE_ACTION_KBM_PREFIX

# The phase-action button label with any known shortcut prefix stripped, so the
# pad confirm dialog reads the true action ("End Movement Phase?") regardless of
# which glyph currently leads the button (or a special state like "Continue").
func _phase_action_bare_label() -> String:
	if not phase_action_button or not is_instance_valid(phase_action_button):
		return ""
	var t: String = phase_action_button.text
	for p in [_PHASE_ACTION_KBM_PREFIX, _phase_action_pad_prefix()]:
		if t.begins_with(p):
			return t.substr(p.length())
	return t

# Re-stamp the button's shortcut prefix for the active device without touching
# the label — so switching KBM ⇄ pad live swaps "[Enter] " ⇄ "[☰] " and leaves
# any custom label (Continue, the Fight-phase step labels) intact. Also runs when
# ☰ changes meaning mid-phase, which is why it must cope with the button already
# being bare: with a context action owning Start the prefix is "", and a
# begins_with-only version could never put the "[☰] " back once ☰ came free.
func _sync_phase_action_glyph() -> void:
	if not phase_action_button or not is_instance_valid(phase_action_button):
		return
	var bare: String = _phase_action_bare_label()
	if bare == "":
		return
	var want: String = _phase_action_prefix() + bare
	if phase_action_button.text != want:
		phase_action_button.text = want

func _on_input_device_changed(_mode: int) -> void:
	_sync_phase_action_glyph()
	_sync_stratagem_button_glyph()

# PadRouter re-derived what ☰ does in the current board state (mid-move →
# "Confirm Move", targets assigned → "Confirm Targets", …). Re-stamp the
# phase-action button so it only advertises "[☰]" while ☰ would actually press it.
func _on_pad_start_action_changed(_label: String) -> void:
	_sync_phase_action_glyph()

# Drop / restore the Stratagems button's "[S] " keyboard hint for the active
# device: pad → "Stratagems" (reached via D-pad panel focus + A, no key), KBM →
# "[S] Stratagems". Idempotent — strips any existing prefix before re-applying —
# so it survives repeated device switches and any future dynamic relabel.
func _sync_stratagem_button_glyph() -> void:
	if not stratagem_panel_button or not is_instance_valid(stratagem_panel_button):
		return
	var bare: String = stratagem_panel_button.text
	if bare.begins_with(_STRATAGEM_KBM_PREFIX):
		bare = bare.substr(_STRATAGEM_KBM_PREFIX.length())
	if InputDeviceManager and InputDeviceManager.is_pad_active():
		stratagem_panel_button.text = bare
	else:
		stratagem_panel_button.text = _STRATAGEM_KBM_PREFIX + bare

func _get_phase_button_text(phase: GameStateData.Phase) -> String:
	return _phase_action_prefix() + _get_phase_action_label(phase)

# The bare action label (no shortcut prefix) for the phase-action button.
func _get_phase_action_label(phase: GameStateData.Phase) -> String:
	match phase:
		GameStateData.Phase.FORMATIONS: return "Confirm Formations"
		GameStateData.Phase.DEPLOYMENT: return "End Deployment"
		GameStateData.Phase.REDEPLOYMENT: return "End Redeployment"
		GameStateData.Phase.SCOUT: return "End Scout Moves"
		GameStateData.Phase.SCOUT_MOVES: return "End Scout Moves"
		GameStateData.Phase.ROLL_OFF: return "Roll the dice"
		GameStateData.Phase.FIRST_TURN_ROLLOFF: return "Roll the dice"
		GameStateData.Phase.COMMAND: return "End Command Phase"
		GameStateData.Phase.MOVEMENT: return "End Movement Phase"
		GameStateData.Phase.SHOOTING: return "End Shooting Phase"
		GameStateData.Phase.CHARGE: return "End Charge Phase"
		GameStateData.Phase.FIGHT: return _get_fight_phase_action_label()
		GameStateData.Phase.SCORING: return "End Turn"
		GameStateData.Phase.MORALE: return "End Morale Phase"
		_: return "End Phase"

func _get_fight_phase_action_label() -> String:
	# The Fight phase runs three internal steps (11e): the global Pile In step
	# (12.02) the phase opens with, the alternating Fight step (12.04), and the
	# global Consolidate step (12.07). The action button ends whichever step is
	# ACTIVE — but only ending the Fight step ends the phase. Labelling it
	# "End Fight Phase" during the Pile In / Consolidate steps was misleading
	# (pressing it there just finishes that step), so label it per step.
	var fp = PhaseManager.get_current_phase_instance()
	if fp and fp.has_method("get_fight_step_11e"):
		match fp.get_fight_step_11e():
			"PILE_IN": return "Finish Pile Ins"
			"CONSOLIDATE": return "Finish Consolidations"
	# p.74: while units are still owed a fight the button can only PASS (and
	# only when every eligible unit is >5" from all enemies) — and only the
	# selecting player's own button says so. A multiplayer client's local
	# sequencer is not authoritative, so it keeps the plain label (its Pass
	# button in the fighter-selection panel is driven by the host's data).
	var label_client := NetworkManager.is_networked() and not NetworkManager.is_host()
	if fp and fp.has_method("get_end_fight_status") and not label_client:
		var status = fp.get_end_fight_status()
		var mine := not NetworkManager.is_networked() or int(status.selecting_player) == NetworkManager.get_local_player()
		if not status.step_over and status.can_pass and mine:
			return "Pass (Unable to Fight)"
	return "End Fight Phase"

func _get_phase_button_tooltip(phase: GameStateData.Phase) -> String:
	match phase:
		GameStateData.Phase.FORMATIONS: return "Lock in your leader attachments and transport embarkations"
		GameStateData.Phase.DEPLOYMENT: return "Finish placing all units in your deployment zone"
		GameStateData.Phase.COMMAND: return "End Command phase and begin Movement (Shortcut: Enter)"
		GameStateData.Phase.MOVEMENT: return "End Movement phase and begin Shooting (Shortcut: Enter)"
		GameStateData.Phase.SHOOTING: return "End Shooting phase and begin Charge (Shortcut: Enter)"
		GameStateData.Phase.CHARGE: return "End Charge phase and begin Fight (Shortcut: Enter)"
		GameStateData.Phase.FIGHT: return _get_fight_phase_button_tooltip()
		GameStateData.Phase.SCORING: return "End your turn and pass to your opponent"
		_: return "Advance to the next phase"

func _get_fight_phase_button_tooltip() -> String:
	# Mirrors _get_fight_phase_action_label: describe the CURRENT Fight-phase
	# step, since only the Fight step actually ends the phase.
	var fp = PhaseManager.get_current_phase_instance()
	if fp and fp.has_method("get_fight_step_11e"):
		match fp.get_fight_step_11e():
			"PILE_IN": return "Finish your Pile In moves and begin fighting (Shortcut: Enter)"
			"CONSOLIDATE": return "Finish your Consolidation moves and end the Fight phase (Shortcut: Enter)"
	return "End Fight phase and proceed to scoring"

func _clear_phase_ui_artifacts() -> void:
	# Remove any dynamically added phase-specific buttons from HUD_Bottom
	var hbox = get_node_or_null("HUD_Bottom/HBoxContainer")
	if not hbox:
		return

	for child in hbox.get_children():
		if child.name in ["ScoringControls", "MovementButtons", "EndChargePhaseButton",
						  "CommandControls", "ChargeControls"]:
			print("Main: Removing phase UI artifact: ", child.name)
			hbox.remove_child(child)
			child.queue_free()

func _on_phase_action_pressed() -> void:
	# Handle phase action button press based on current phase
	print("Main: ========== PHASE ACTION BUTTON PRESSED ==========")
	print("Main: ⚠️⚠️⚠️ BUTTON WAS ACTUALLY CLICKED ⚠️⚠️⚠️")
	print("Main: Current phase: ", GameStateData.Phase.keys()[current_phase])
	print("Main: Button text: ", phase_action_button.text)
	print("Main: Button disabled: ", phase_action_button.disabled)
	DebugLogger.info("⚠️ Phase action button CLICKED", {
		"phase": GameStateData.Phase.keys()[current_phase],
		"button_text": phase_action_button.text,
		"button_disabled": phase_action_button.disabled,
		"timestamp": Time.get_ticks_msec()
	})

	# Multiplayer: the phase-driving button belongs to the ACTIVE player. The
	# waiting overlay covers the board but never blocked this button, so the
	# non-active player could fire phase actions stamped with the opponent's
	# player id (host rejected them, but only AFTER local UI already reacted).
	# FORMATIONS is exempt — both players confirm their own formations dialog.
	if NetworkManager.is_networked() and current_phase != GameStateData.Phase.FORMATIONS:
		if not NetworkManager.is_local_player_turn():
			_show_toast("It's Player %d's turn" % GameState.get_active_player(), 2.0)
			print("Main: Phase action button blocked — not local player's turn")
			return

	# Charge phase: a staged-but-unconfirmed charge move outranks the end-phase
	# prompt. The models are already sitting at their destinations on the board
	# (ChargeController writes them optimistically), so the charge LOOKS finished
	# — the reported symptom was a player snapping to contact, reading that as
	# done, and pressing this button. Ending here would bin a successful charge
	# roll without a word. Say what the missing step is and offer to do it.
	# Placed before the generic confirm so the player gets the specific
	# instruction rather than "End Charge Phase? — any unit you haven't charged
	# with won't get to charge", which describes a different situation entirely.
	if current_phase == GameStateData.Phase.CHARGE \
			and charge_controller and is_instance_valid(charge_controller) \
			and charge_controller.has_method("is_charge_move_in_progress") \
			and charge_controller.is_charge_move_in_progress() \
			and not _is_active_player_ai():
		# Returning here skips the confirm gate below, which is where the
		# one-shot "the player already answered" flag is consumed. Clear it so a
		# stale true can never survive to wave a LATER press past the End-Phase
		# confirm. (The generic confirm is modal, so it cannot in practice still
		# be open while a charge move starts — this just keeps the flag's
		# single-use contract true on every path out of this function.)
		_phase_end_confirm_answered = false
		_show_charge_confirm_first_prompt()
		return

	# Confirm gate. A mouse click or Enter on this button used to end the phase
	# outright — no way back from a misclick, and nothing telling a new player
	# what they were giving up. Both devices now go through the same centred
	# "End X Phase?" prompt: the pad reaches it from Menu/Start (which sets
	# _phase_end_confirm_answered and replays the press), keyboard and mouse
	# reach it right here.
	#
	# Placed AFTER the multiplayer turn check so the non-active player is told
	# whose turn it is instead of being asked to confirm something the host
	# would reject anyway, and BEFORE the match below because several of its
	# arms commit real state first (the Movement arm auto-confirms staged moves,
	# the Scout arm runs its cleanup) — asking afterwards would mean "Go Back"
	# could not actually take the player back.
	if _phase_end_confirm_answered:
		_phase_end_confirm_answered = false
	elif _phase_action_needs_confirm() and not _is_active_player_ai() \
			and not _tutorial_is_running():
		if _phase_end_confirm != null and is_instance_valid(_phase_end_confirm) \
				and _phase_end_confirm.visible:
			return  # already asking — a second press must not stack a second prompt
		_show_phase_end_confirm()
		return

	# For multiplayer sync, we need to route phase end actions through the network system
	var action = {}
	var active_player = GameState.get_active_player()

	match current_phase:
		GameStateData.Phase.FORMATIONS:
			_on_formations_confirm_pressed()
			return
		GameStateData.Phase.DEPLOYMENT:
			_on_end_deployment_pressed()  # Already handles network routing
			return
		GameStateData.Phase.REDEPLOYMENT:
			action = {"type": "END_REDEPLOYMENT_PHASE", "player": active_player}
		GameStateData.Phase.SCOUT:
			# END_SCOUT_PHASE now commits any in-progress staged scout moves and
			# implicitly skips units the player never touched (handled in
			# ScoutPhase._process_end_scout_phase). The player no longer has to
			# click "Confirm Move" for every dragged unit before ending the phase
			# — what they see on screen is what gets persisted.
			_scout_cleanup_after_move()
			action = {"type": "END_SCOUT_PHASE", "player": active_player}
		GameStateData.Phase.SCOUT_MOVES:
			action = {"type": "END_SCOUT_MOVES", "player": active_player}
		GameStateData.Phase.ROLL_OFF:
			# Post-roll this button reads "Continue" — reopen the dialog (the
			# choice/acknowledgement lives there); re-submitting the roll would
			# just be rejected as already completed.
			if int(GameState.state.get("meta", {}).get("roll_off_winner", 0)) > 0:
				if roll_off_dialog and is_instance_valid(roll_off_dialog):
					DialogUtils.popup_at_bottom(roll_off_dialog)
				return
			action = {"type": "ROLL_OFF_DEPLOYMENT", "player": active_player}
		GameStateData.Phase.FIRST_TURN_ROLLOFF:
			if int(GameState.state.get("meta", {}).get("first_turn_player", 0)) > 0:
				if roll_off_dialog and is_instance_valid(roll_off_dialog):
					DialogUtils.popup_at_bottom(roll_off_dialog)
				return
			action = {"type": "ROLL_OFF_FIRST_TURN", "player": active_player}
		GameStateData.Phase.COMMAND:
			# P3-94: Check for untested battle-shock units and show confirmation dialog
			var command_phase_instance = PhaseManager.get_current_phase_instance()
			if command_phase_instance and command_phase_instance.has_method("get_untested_battle_shock_units"):
				var untested = command_phase_instance.get_untested_battle_shock_units()
				if untested.size() > 0:
					print("Main: P3-94: %d untested battle-shock units remain, showing confirmation dialog" % untested.size())
					_show_battle_shock_confirmation_dialog(untested, active_player)
					return
			action = {"type": "END_COMMAND", "player": active_player}
		GameStateData.Phase.MOVEMENT:
			# QoL: auto-confirm any unit the player moved but never clicked
			# "Confirm Move" for, so ending the phase doesn't get blocked by
			# "active moves that need to be confirmed or reset" (and, in
			# single-player, so the staged move is committed instead of being
			# discarded by the local-advance fallback below). Mirrors the Scout
			# phase's end-of-phase commit. In single-player the confirm routes
			# synchronously, so the move is committed before END_MOVEMENT validates.
			if movement_controller and is_instance_valid(movement_controller) \
					and movement_controller.has_method("_auto_confirm_all_pending_moves"):
				movement_controller._auto_confirm_all_pending_moves()
			action = {"type": "END_MOVEMENT", "player": active_player}
		GameStateData.Phase.SHOOTING:
			# T5-UX9: Show end-of-phase shooting summary dialog (skipped for AI)
			var ai_player_node = get_node_or_null("/root/AIPlayer")
			var is_ai_active = ai_player_node and ai_player_node.is_ai_player(active_player)
			if not is_ai_active:
				print("Main: T5-UX9: Showing shooting phase summary dialog before END_SHOOTING")
				_show_shooting_phase_summary_dialog(
					{"type": "END_SHOOTING", "player": active_player},
					active_player)
				return
			action = {"type": "END_SHOOTING", "player": active_player}
		GameStateData.Phase.CHARGE:
			action = {"type": "END_CHARGE", "player": active_player}
		GameStateData.Phase.FIGHT:
			# T5-UX7: Check for unfought units and show confirmation dialog.
			# The Fight phase runs three internal steps (11e). END_FIGHT ends
			# whichever step is active, but the "units haven't fought" warning
			# only makes sense when ending the actual Fight step (12.04). During
			# the global Pile In (12.02) and Consolidate (12.07) steps the button
			# just finishes that step and NO fights are forfeited — showing the
			# warning there (which listed every not-yet-fought unit) was the
			# misleading pop-up players hit right after piling in. Only warn in
			# the Fight step.
			var fight_phase_instance = PhaseManager.get_current_phase_instance()
			var fight_step := "FIGHT"
			if fight_phase_instance and fight_phase_instance.has_method("get_fight_step_11e"):
				fight_step = fight_phase_instance.get_fight_step_11e()
			# Multiplayer client: the host's FightPhase is the rules authority —
			# this peer's FightSequencer is not synced (passes, picker), so
			# don't pre-judge from it. Send END_FIGHT for the local player and
			# let the host accept or refuse it (a refusal comes back as a toast).
			var fight_client_defers := NetworkManager.is_networked() and not NetworkManager.is_host()
			# 12.02 / 12.07: online, this button only ends YOUR half of the
			# Pile In / Consolidate step (the host refuses anything else).
			if NetworkManager.is_networked() and fight_phase_instance and (fight_step == "PILE_IN" or fight_step == "CONSOLIDATE"):
				var half_owner: int = int(fight_phase_instance.piling_in_player_11e) if fight_step == "PILE_IN" else int(fight_phase_instance.consolidating_player_11e)
				if half_owner > 0 and half_owner != NetworkManager.get_local_player():
					ToastManager.show_info("Waiting for Player %d to finish their %s (%s)" % [
						half_owner, "pile-ins" if fight_step == "PILE_IN" else "consolidations", "12.02" if fight_step == "PILE_IN" else "12.07"])
					return
			if fight_step == "FIGHT" and not fight_client_defers and fight_phase_instance and fight_phase_instance.has_method("get_end_fight_status"):
				# 12.04: fighting is mandatory — the Fight step only ends once
				# every eligible unit has been selected to fight. The one
				# exception is the p.74 pass ("Eligible to fight, but unable to
				# fight"): the SELECTING player may pass when all of their
				# eligible units are more than 5" from every enemy unit.
				var status = fight_phase_instance.get_end_fight_status()
				if status.get("pre_pile_in", false):
					ToastManager.show_info("Resolve the start-of-phase choices (e.g. Moment Shackle) before the Pile In step")
					return
				if not status.step_over and NetworkManager.is_networked() \
						and int(status.selecting_player) != NetworkManager.get_local_player():
					# Never offer (or send) the OPPONENT's pass / owed fights.
					ToastManager.show_info("Waiting for Player %d to select a unit to fight (12.04)" % int(status.selecting_player))
					return
				if not status.step_over:
					if status.can_pass:
						print("Main: p.74: Player %d may pass (%d unit(s) unable to fight), showing confirmation dialog" % [status.selecting_player, status.owed_units.size()])
						_show_end_fight_confirmation_dialog(status.owed_units, int(status.selecting_player))
						return
					var owed_names: Array = []
					for entry in status.owed_units:
						owed_names.append(entry.unit_name)
					print("Main: 12.04: END_FIGHT blocked — Player %d still owes fights: %s" % [status.selecting_player, str(owed_names)])
					ToastManager.show_error("Every eligible unit must fight (12.04). Player %d still to fight: %s" % [status.selecting_player, ", ".join(owed_names)])
					return
			# Networked: the action is this peer's (authority check is
			# claimed player == sender), even when it is not the active turn.
			var end_fight_player: int = NetworkManager.get_local_player() if NetworkManager.is_networked() else active_player
			action = {"type": "END_FIGHT", "player": end_fight_player}
		GameStateData.Phase.SCORING:
			if GameState.is_game_complete():
				print("Main: Game is complete, cannot advance phase")
				return
			# Check for active secondary missions and offer discard opportunity.
			# Each card carries its own eligibility (Fixed cards are never
			# discardable; a card you scored VP from this turn is already
			# achieved) — if none of them can be discarded there is nothing to
			# prompt for and the turn just ends.
			var secondary_mgr = get_node_or_null("/root/SecondaryMissionManager")
			if secondary_mgr and secondary_mgr.is_initialized(active_player):
				var active_missions = secondary_mgr.get_active_missions(active_player)
				var any_discardable := false
				for i in range(active_missions.size()):
					var gate = secondary_mgr.can_voluntarily_discard(active_player, i)
					active_missions[i]["_index"] = i
					active_missions[i]["_can_discard"] = gate["allowed"]
					active_missions[i]["_discard_reason"] = gate["reason"]
					if gate["allowed"]:
						any_discardable = true
				# 11e score-or-hold: a met Tactical card always needs the prompt
				# so the player sees (and can change) whether it scores.
				if not secondary_mgr.get_pending_secondary_scores(active_player).is_empty():
					any_discardable = true
				if active_missions.size() > 0 and any_discardable:
					print("Main: Player %d has %d active secondary missions, showing discard dialog" % [active_player, active_missions.size()])
					_show_mission_discard_dialog(active_missions, active_player)
					return
				elif active_missions.size() > 0:
					print("Main: Player %d has %d active secondary missions but none may be discarded — ending turn" % [active_player, active_missions.size()])
			action = {"type": "END_SCORING", "player": active_player}
		GameStateData.Phase.MORALE:
			action = {"type": "END_MORALE", "player": active_player}
		_:
			print("WARNING: Unknown phase for action button: ", current_phase)
			return

	# Route through NetworkIntegration for multiplayer sync
	print("Main: Routing phase end action through network: ", action.type)
	var result = NetworkIntegration.route_action(action)
	# 11e FIRE OVERWATCH (15.08): an AI defender answers the movement_phase_end
	# window inside this END_MOVEMENT (BasePhase decides AI windows
	# synchronously), so a snap shot that needs no human allocation is already
	# resolved and its summary rides this result. (Online the result is only
	# "pending"; _on_network_result_applied shows it.)
	_show_fire_overwatch_summary(result)

	if not result.get("success", false):
		print("Main: Failed to end phase: ", result.get("error", "Unknown error"))
		# Don't auto-advance on a scout-end validation failure: the player has a
		# staged scout move that's invalid (coherency/overlap/range). Surface the
		# error so they can fix it instead of silently losing the move.
		if action.get("type") == "END_SCOUT_PHASE":
			var scout_errors = result.get("errors", [result.get("error", "Cannot end scout phase")])
			if has_node("/root/ToastManager") and not scout_errors.is_empty():
				get_node("/root/ToastManager").show_toast(str(scout_errors[0]), "error")
			return
		# A RULES refusal must not be overridden by a forced advance: END_FIGHT
		# is refused while a unit is still mid-fight, a 12.08 forced fight is
		# pending or units are owed a fight (12.04); any END_* is refused while
		# a stratagem window / follow-up holds the phase. Advancing anyway
		# skipped the remaining fights, the Consolidate step and the
		# fight_phase_end window (merge review AIUI-1) — say why instead.
		if _end_phase_refusal_stands(action, result):
			return
		# If network routing fails, try local advance as fallback for single player
		if not NetworkManager.is_networked():
			print("Main: Falling back to local phase advance")
			PhaseManager.advance_to_next_phase()
	# NOTE: the roll-off "Continue" button text is set by _on_roll_off_result
	# (signal-driven, fires on both peers). It must NOT be set here: in
	# multiplayer route_action returns {success:true, pending:true} BEFORE
	# validation, so flipping the text here showed "Continue" on a peer whose
	# roll was subsequently rejected.

func update_ui_for_phase() -> void:
	# Clear any phase-specific UI artifacts first
	_clear_phase_ui_artifacts()

	# Tear down a stale roll-off dialog when leaving the roll-off phases. The
	# submitting peer closes it in _dispatch_roll_off_completion, but the OTHER
	# peer (multiplayer) only learns about the completion via the phase change.
	if current_phase != GameStateData.Phase.ROLL_OFF and current_phase != GameStateData.Phase.FIRST_TURN_ROLLOFF:
		if roll_off_dialog and is_instance_valid(roll_off_dialog):
			print("Main: Closing stale roll-off dialog on phase change")
			roll_off_dialog.queue_free()
			roll_off_dialog = null

	print("Main: ========== UPDATE UI FOR PHASE ==========")
	print("Main: Current phase: ", GameStateData.Phase.keys()[current_phase])
	DebugLogger.info("update_ui_for_phase START", {
		"phase": GameStateData.Phase.keys()[current_phase],
		"button_exists": phase_action_button != null,
		"button_path": phase_action_button.get_path() if phase_action_button else "null"
	})
	DebugLogger.info("Updating UI for phase", {
		"phase": GameStateData.Phase.keys()[current_phase]
	})

	# Update phase label
	phase_label.text = _get_phase_label_text(current_phase)

	# Configure the single action button for current phase
	phase_action_button.visible = true
	phase_action_button.text = _get_phase_button_text(current_phase)
	phase_action_button.tooltip_text = _get_phase_button_tooltip(current_phase)
	_WhiteDwarfTheme.apply_primary_button(phase_action_button)

	# Set initial disabled state based on phase
	# Deployment phase starts disabled (enabled when all units deployed)
	# Other phases start enabled
	if current_phase == GameStateData.Phase.DEPLOYMENT:
		# Check if all units are deployed to determine button state
		var all_deployed = GameState.all_units_deployed()
		phase_action_button.disabled = not all_deployed
		print("Main: Deployment phase - all_units_deployed: ", all_deployed, " button_disabled: ", phase_action_button.disabled)
		DebugLogger.info("Deployment button state", {
			"all_deployed": all_deployed,
			"button_disabled": phase_action_button.disabled
		})
	else:
		phase_action_button.disabled = false

	print("Main: Phase button configured - text: '", phase_action_button.text, "' visible: ", phase_action_button.visible, " disabled: ", phase_action_button.disabled)
	DebugLogger.info("Phase button configured", {
		"text": phase_action_button.text,
		"visible": phase_action_button.visible,
		"disabled": phase_action_button.disabled
	})

	# Disconnect all previous connections
	var was_connected = phase_action_button.pressed.is_connected(_on_phase_action_pressed)
	if was_connected:
		phase_action_button.pressed.disconnect(_on_phase_action_pressed)
		print("Main: Disconnected previous phase action button connection")

	# Connect to the standardized handler
	phase_action_button.pressed.connect(_on_phase_action_pressed)
	print("Main: Connected phase action button to _on_phase_action_pressed")

	# Verify the connection worked
	var is_now_connected = phase_action_button.pressed.is_connected(_on_phase_action_pressed)
	print("Main: ⚠️ VERIFICATION - Button connected: ", is_now_connected)
	DebugLogger.info("Phase button signal connected", {
		"was_previously_connected": was_connected,
		"is_now_connected": is_now_connected,
		"connection_verified": is_now_connected
	})

	# Show/hide deployment progress indicator based on phase
	if deployment_progress_container:
		deployment_progress_container.visible = (current_phase == GameStateData.Phase.DEPLOYMENT)
		if current_phase == GameStateData.Phase.DEPLOYMENT:
			_update_deployment_progress()

	# Only show auto-decline overwatch during phases where overwatch is relevant
	if auto_decline_overwatch:
		var overwatch_phases = [GameStateData.Phase.MOVEMENT, GameStateData.Phase.SHOOTING, GameStateData.Phase.CHARGE]
		# 11e 15.08: FIRE OVERWATCH has one timing — the end of the opponent's
		# Movement phase (no Charge-phase overwatch), so the toggle only
		# matters in the Movement phase.
		if GameConstants.edition >= 11:
			overwatch_phases = [GameStateData.Phase.MOVEMENT]
		auto_decline_overwatch.visible = current_phase in overwatch_phases

	# Show/hide waiting-for-opponent overlay based on phase (T5-MP6 + T5-MP8)
	_update_waiting_for_opponent_overlay()

	# Phase-specific UI configurations (zones, panels, etc.)
	match current_phase:
		GameStateData.Phase.FORMATIONS:
			# Hide deployment zones during formations declaration
			p1_zone.visible = false
			p2_zone.visible = false
			# Hide movement action buttons
			_show_movement_action_buttons(false)
			# Hide unit list and unit card during formations
			unit_list.visible = false
			unit_card.visible = false
			# Button starts enabled — formations dialog handles the interaction
			phase_action_button.disabled = false

		GameStateData.Phase.DEPLOYMENT:
			# Show deployment zones
			p1_zone.visible = true
			p2_zone.visible = true
			# Hide movement action buttons during deployment
			_show_movement_action_buttons(false)
			# Show unit list and unit card during deployment phase
			unit_list.visible = true
			unit_card.visible = true
			# Update button state based on deployment status
			if GameState.all_units_deployed():
				phase_action_button.disabled = false

		GameStateData.Phase.SCOUT:
			# Show deployment zones so the player can see where reserve Scouts
			# (24.31) may be set up — wholly within their own deployment zone.
			# Highlights the active player's zone and dims the opponent's; also
			# useful reference for on-table scout moves.
			update_deployment_zone_visibility()
			# Hide movement action buttons
			_show_movement_action_buttons(false)
			# Show unit list for scout unit selection, show unit card for details
			unit_list.visible = true
			unit_card.visible = true
			# End Scout Moves button always enabled (can skip remaining scouts)
			phase_action_button.disabled = false
			# Create scout visual elements (ghost, path, staged moves)
			_scout_create_visuals()

		GameStateData.Phase.SCOUT_MOVES:
			# Show deployment zones for reference during scout moves
			p1_zone.visible = true
			p2_zone.visible = true
			# Hide movement action buttons
			_show_movement_action_buttons(false)
			# Show unit list for scout-eligible units
			unit_list.visible = true
			unit_card.visible = true
			# Button is always enabled (player can skip all scouts)
			phase_action_button.disabled = false

		GameStateData.Phase.ROLL_OFF, GameStateData.Phase.FIRST_TURN_ROLLOFF:
			# Hide deployment zones during the roll-offs
			p1_zone.visible = false
			p2_zone.visible = false
			# Hide movement action buttons
			_show_movement_action_buttons(false)
			# Hide unit list and unit card during the roll-off
			unit_list.visible = false
			unit_card.visible = false
			# Button enabled — triggers the roll
			phase_action_button.disabled = false

		GameStateData.Phase.COMMAND:
			# Hide deployment zones during command phase
			p1_zone.visible = false
			p2_zone.visible = false
			# Hide movement action buttons during command
			_show_movement_action_buttons(false)
			# Hide unit list and unit card during command phase
			unit_list.visible = false
			unit_card.visible = false

		GameStateData.Phase.MOVEMENT:
			# Hide deployment zones during movement
			p1_zone.visible = false
			p2_zone.visible = false
			# Show movement action buttons
			_show_movement_action_buttons(true)
			# Hide scout/deployment unit list and unit card - MovementController manages its own right panel UI
			unit_list.visible = false
			unit_card.visible = false

		GameStateData.Phase.SHOOTING:
			# Hide deployment zones
			p1_zone.visible = false
			p2_zone.visible = false
			# Hide movement action buttons
			_show_movement_action_buttons(false)
			# Hide unit list and unit card during shooting phase
			unit_list.visible = false
			unit_card.visible = false

		GameStateData.Phase.CHARGE:
			# Hide deployment zones
			p1_zone.visible = false
			p2_zone.visible = false
			# Hide movement action buttons
			_show_movement_action_buttons(false)
			# Hide unit list and unit card during charge phase
			unit_list.visible = false
			unit_card.visible = false

		GameStateData.Phase.FIGHT:
			# Hide deployment zones
			p1_zone.visible = false
			p2_zone.visible = false
			# Hide movement action buttons
			_show_movement_action_buttons(false)
			# Hide unit list and unit card - FightController provides its own right panel
			unit_list.visible = false
			unit_card.visible = false

		GameStateData.Phase.SCORING:
			# Hide deployment zones
			p1_zone.visible = false
			p2_zone.visible = false
			# Hide movement action buttons
			_show_movement_action_buttons(false)
			# Hide unit list and unit card during scoring phase
			unit_list.visible = false
			unit_card.visible = false

		GameStateData.Phase.MORALE:
			# Hide deployment zones
			p1_zone.visible = false
			p2_zone.visible = false
			# Hide movement action buttons
			_show_movement_action_buttons(false)
			# Show unit list and unit card
			unit_list.visible = true
			unit_card.visible = true

	# Override zone visibility if toggle is active (outside deployment phase)
	if _deployment_zones_toggled_on and current_phase != GameStateData.Phase.DEPLOYMENT:
		p1_zone.visible = true
		p2_zone.visible = true
		p1_zone.modulate = Color(0, 0, 1, 0.3)
		p2_zone.modulate = Color(1, 0, 0, 0.3)
		if p1_zone.has_method("set_active"):
			p1_zone.set_active(true)
			p1_zone.border_color = Color(0, 0.3, 1, 1)
		if p2_zone.has_method("set_active"):
			p2_zone.set_active(true)
			p2_zone.border_color = Color(1, 0.3, 0, 1)

	refresh_unit_list()
	update_ui()

	# Refresh the persistent secondary missions overlay if it's open
	if secondary_mission_panel and secondary_mission_panel.has_method("refresh"):
		if not secondary_mission_panel.is_collapsed:
			secondary_mission_panel.refresh()

func _on_movement_action_requested(action: Dictionary) -> void:
	print("Main: Received movement action request: ", action.type)

	# Route through NetworkIntegration (handles multiplayer and single-player)
	var result = NetworkIntegration.route_action(action)
	print("Main: Action result: ", result)
	# 11e FIRE OVERWATCH: the defender's last APPLY_SAVES finishes the snap shot.
	_show_fire_overwatch_summary(result)

	if result.get("success", false):
		if result.get("pending", false):
			print("Main: Movement action submitted to network")
		else:
			print("Main: Movement action succeeded")

			# Handle different action types
			match action.type:
				"BEGIN_NORMAL_MOVE", "BEGIN_ADVANCE", "BEGIN_FALL_BACK":
					# Movement has begun, mode should be set in controller
					print("Movement mode initiated: ", action.type)
				"USE_COMMAND_REROLL":
					# Advance reroll resolved — unit_move_begun signal handles UI update
					print("Main: Command Re-roll used for advance, UI updated via signal")
				"DECLINE_COMMAND_REROLL":
					# Advance resolved with original roll — unit_move_begun signal handles UI update
					print("Main: Command Re-roll declined for advance, UI updated via signal")
				"SET_MODEL_DEST":
					print("Main: Processing SET_MODEL_DEST - updating visuals for ", action.actor_unit_id, "/", action.payload.model_id)
					_update_model_visual(action.actor_unit_id, action.payload.model_id, action.payload.dest)
				"UNDO_LAST_MODEL_MOVE":
					print("Model move undone")
					# Visual update for the undone model is handled by model_drop_committed signal
					# from MovementPhase. Don't call _recreate_unit_visuals() here as it would
					# reset other staged models back to their GameState positions.
					if movement_controller:
						movement_controller._update_staged_moves_visual()
						# Sync pivot cost and update rotation visual after undo
						var mc_phase = movement_controller.current_phase
						if mc_phase and mc_phase.has_method("get_active_move_data"):
							var mc_move_data = mc_phase.get_active_move_data(movement_controller.active_unit_id)
							if not mc_move_data.is_empty() and not mc_move_data.get("pivot_cost_applied", false):
								movement_controller._reset_pivot_cost()
								movement_controller._update_movement_display()
					# Update token visuals for rotation changes applied by undo
					_update_token_rotations_from_state(action.get("actor_unit_id", ""))
				"RESET_UNIT_MOVE":
					print("Unit movement reset")
					_recreate_unit_visuals()
				"CONFIRM_UNIT_MOVE":
					print("Unit movement confirmed")
					# Clear the active unit in controller
					if movement_controller:
						movement_controller.active_unit_id = ""
						movement_controller.active_mode = ""
						# LV-1: a finished move (notably a reactive SCARPER! /
						# WHIRLIGIG / WTBT move by the NON-active player) must
						# not leave its unit, mode and End button on the right
						# panel for the next player.
						movement_controller._update_selected_unit_display()
						if movement_controller.has_method("_apply_reactive_move_panel_state"):
							movement_controller._apply_reactive_move_panel_state()
					# LV-1: update_movement_card_buttons() returns early in the
					# Movement phase, so nothing refreshed the top-bar status —
					# the reactive move's "Player 2: SCARPER! …" stayed up.
					update_ui()
				"CONFIRM_DISEMBARK":
					print("Main: Disembark confirmed for unit: ", action.actor_unit_id)
					# Refresh board visuals to show the disembarked models
					_recreate_unit_visuals()
					# Refresh unit list
					refresh_unit_list()
					# Check if the disembarked unit can move
					var disembarked_unit = GameState.get_unit(action.actor_unit_id)
					if disembarked_unit and not disembarked_unit.get("flags", {}).get("cannot_move", false):
						print("Main: Disembarked unit can move, selecting for movement")
						if movement_controller:
							movement_controller.active_unit_id = action.actor_unit_id
							movement_controller.active_mode = "NORMAL"
							var move_cap = movement_controller.get_unit_movement(disembarked_unit)
							movement_controller.move_cap_inches = move_cap
							print("Main: Unit %s has movement cap of %d inches" % [action.actor_unit_id, move_cap])
							movement_controller._update_selected_unit_display()
							movement_controller._update_fall_back_visibility()
							movement_controller.emit_signal("ui_update_requested")
							# Select the unit in the list
							for i in range(movement_controller.unit_list.get_item_count()):
								if movement_controller.unit_list.get_item_metadata(i) == action.actor_unit_id:
									movement_controller.unit_list.select(i)
									break
					else:
						print("Main: Disembarked unit cannot move (transport already moved)")
						if movement_controller:
							movement_controller.active_unit_id = ""
							movement_controller._update_selected_unit_display()

			# T4-7: Handle Rapid Ingress — start reinforcement placement for the selected unit
			if action.type == "USE_RAPID_INGRESS" and result.get("rapid_ingress_used", false):
				var ri_unit_id = result.get("rapid_ingress_unit_id", action.get("actor_unit_id", ""))
				if ri_unit_id != "":
					print("Main: Rapid Ingress used — starting reinforcement placement for %s" % ri_unit_id)
					_begin_rapid_ingress_placement(ri_unit_id)

			# Update UI after successful action
			update_movement_card_buttons()
	else:
		print("Movement action failed: ", result.get("error", "Unknown error"))
		if result.has("errors"):
			for error in result.errors:
				print("  - ", error)
		# Surface a toast so the player isn't left guessing why a drop snapped
		# back (e.g. validation errors from STAGE_MODEL_MOVE that the controller
		# preview didn't catch — like the destination exceeding the unit's move
		# cap, engagement-range violations, or terrain checks the server adds).
		var toast_msg: String = ""
		if result.has("errors") and result.errors is Array and result.errors.size() > 0:
			toast_msg = str(result.errors[0])
		else:
			toast_msg = str(result.get("error", "Action failed"))
		var toast_mgr = get_node_or_null("/root/ToastManager")
		if toast_mgr and toast_mgr.has_method("show_error"):
			toast_mgr.show_error(toast_msg)
		# Show error in status label
		status_label.text = "Error: " + result.get("error", "Action failed")

func _show_movement_action_buttons(show: bool) -> void:
	# Show or hide movement action buttons
	var movement_actions = get_node_or_null("HUD_Right/VBoxContainer/MovementActions")
	if movement_actions:
		movement_actions.visible = show
		print("Movement action buttons visibility set to: ", show)
	else:
		print("WARNING: MovementActions container not found!")
		# If it doesn't exist and we want to show it, make sure MovementController creates it
		if show and movement_controller:
			movement_controller._setup_right_panel()

func _on_movement_ui_update_requested() -> void:
	# Update UI when MovementController requests it
	if current_phase == GameStateData.Phase.MOVEMENT:
		update_movement_card_buttons()

func _on_shooting_action_requested(action: Dictionary) -> void:
	print("========================================")
	print("Main: _on_shooting_action_requested CALLED")
	print("Main: Received shooting action request: ", action.get("type", ""))
	print("Main: Full action = ", action)

	# T5-UX9: Intercept END_SHOOTING to show end-of-phase summary panel.
	# Skip the dialog when the AI is the active player (AI auto-confirms).
	# Skip the dialog if it has already been confirmed (re-entry from confirm handler).
	if action.get("type", "") == "END_SHOOTING" and not action.get("_summary_confirmed", false):
		var active_player = GameState.get_active_player()
		var ai_player_node = get_node_or_null("/root/AIPlayer")
		var is_ai_active = ai_player_node and ai_player_node.is_ai_player(active_player)
		if not is_ai_active:
			print("Main: T5-UX9: Showing shooting phase summary dialog before END_SHOOTING")
			_show_shooting_phase_summary_dialog(action, active_player)
			return

	# Route through NetworkIntegration (handles multiplayer and single-player)
	print("Main: Routing action through NetworkIntegration...")
	var result = NetworkIntegration.route_action(action)
	print("Main: NetworkIntegration returned result = ", result)

	if result.has("success"):
		if result.success:
			if result.get("pending", false):
				print("Main: Shooting action submitted to network")
			else:
				print("Main: Shooting action succeeded")
				update_after_shooting_action()
		else:
			# A rejected shooting action previously failed SILENTLY here: no toast
			# and no re-sync, so the ShootingController kept showing a phantom
			# panel (active shooter + weapon assignments) that the phase had no
			# record of. That is the grenade-then-shoot desync: after using the
			# GRENADE stratagem the phase clears its active shooter and marks the
			# unit has_shot, so a follow-up ASSIGN_TARGET / CONFIRM_TARGETS is
			# rejected — but the player only saw "Rolling dice..." (printed
			# optimistically by the controller) with nothing happening.
			# BasePhase validation failures carry `errors` (array); processing
			# failures carry `error` (string) — surface whichever exists.
			var shoot_errs: Array = result.get("errors", [])
			var shoot_error_msg: String = str(result.get("error", ""))
			if shoot_error_msg == "" and not shoot_errs.is_empty():
				shoot_error_msg = str(shoot_errs[0])
			if shoot_error_msg == "":
				shoot_error_msg = "Unknown error"
			print("Main: Shooting action failed: ", shoot_error_msg)
			print("Main: Full shooting action result: ", result)
			# SELECT_SHOOTER feedback is owned by ShootingController._on_unit_selected,
			# which distinguishes an already-shot unit (no phantom panel + "already
			# shot" notice) from a unit that is merely out of range / has no line of
			# sight (it deliberately populates so _report_no_eligible_targets can
			# explain why — the Stompa no-targets feature). Surfacing a generic toast
			# here too would double up or fire spuriously on auto-select at phase
			# entry, so let the controller own it. Every OTHER action (ASSIGN_TARGET,
			# CONFIRM_TARGETS, USE_GRENADE_STRATAGEM, ...) failing silently WAS the
			# bug — surface it and resync.
			if action.get("type", "") != "SELECT_SHOOTER":
				ToastManager.show_error("Shooting action rejected: %s" % shoot_error_msg)
				# Re-sync the controller UI to the phase so any phantom panel clears
				# and the dice log's optimistic "Rolling dice..." is corrected.
				if shooting_controller and shooting_controller.has_method("resync_from_phase"):
					shooting_controller.resync_from_phase()
	else:
		print("Main: Unexpected result from shooting action")

	print("========================================")

func _on_shooting_ui_update_requested() -> void:
	# Update UI when ShootingController requests it
	if current_phase == GameStateData.Phase.SHOOTING:
		update_ui()

func _on_charge_action_requested(action: Dictionary) -> void:
	print("Main: Received charge action request: ", action.get("type", ""))

	# Route through NetworkIntegration (handles multiplayer and single-player)
	var result = NetworkIntegration.route_action(action)

	if result.has("success"):
		if result.success:
			if result.get("pending", false):
				print("Main: Charge action submitted to network")
			else:
				print("Main: Charge action succeeded")
				# Update UI after successful action (state changes applied by BasePhase)
				update_after_charge_action()
		else:
			# BasePhase validation failures carry `errors` (array); processing
			# failures carry `error` (string) — surface whichever exists.
			var charge_errs: Array = result.get("errors", [])
			var charge_error_msg: String = str(result.get("error", ""))
			if charge_error_msg == "" and not charge_errs.is_empty():
				charge_error_msg = str(charge_errs[0])
			if charge_error_msg == "":
				charge_error_msg = "Unknown error"
			print("Main: Charge action failed: ", charge_error_msg)
			print("Main: Full charge action result: ", result)
			var charge_action_type = action.get("type", "")
			if charge_action_type == "APPLY_CHARGE_MOVE" or charge_action_type == "APPLY_HEROIC_INTERVENTION_MOVE":
				# A rejected charge move previously vanished silently: no toast,
				# and the dragged token visuals stayed at the drop spots while
				# GameState kept the origins. Tell the player why and re-sync.
				ToastManager.show_error("Charge move rejected: %s" % charge_error_msg)
				update_after_charge_action()
				if charge_controller and charge_controller.has_method("on_charge_move_rejected"):
					charge_controller.on_charge_move_rejected(action, result)
			else:
				ToastManager.show_error("Charge action failed: %s" % charge_error_msg)
	else:
		print("Main: Unexpected result from charge action")

func _on_charge_ui_update_requested() -> void:
	# Update UI when ChargeController requests it
	if current_phase == GameStateData.Phase.CHARGE:
		update_ui()

func _on_fight_action_requested(action: Dictionary) -> void:
	print("Main: Received fight action request: ", action.get("type", ""))

	# Route through NetworkIntegration (handles multiplayer and single-player)
	var result = NetworkIntegration.route_action(action)

	if result.has("success"):
		if result.success:
			if result.get("pending", false):
				print("Main: Fight action submitted to network")
			else:
				print("Main: Fight action succeeded")
				# Note: State changes are already applied by BasePhase.execute_action()
				# No need to apply them again here
				# Update UI after successful action
				update_after_fight_action()
		else:
			var error_msg = result.get("error", "Unknown error")
			print("Main: Fight action failed: ", error_msg)
			# T5-MP2: Show toast feedback to the player when server validation rejects
			var action_type = action.get("type", "")
			if action_type == "PILE_IN":
				ToastManager.show_error("Pile-in rejected: %s" % error_msg)
				# Re-request pile-in so player can try again
				_re_request_fight_movement(action, "pile_in")
			elif action_type == "CONSOLIDATE":
				ToastManager.show_error("Consolidate rejected: %s" % error_msg)
				# Re-request consolidate so player can try again
				_re_request_fight_movement(action, "consolidate")
			elif action_type == "SWEEPING_ADVANCE":
				ToastManager.show_error("Sweeping Advance rejected: %s" % error_msg)
			else:
				ToastManager.show_error("Fight action failed: %s" % error_msg)
	else:
		print("Main: Unexpected result from fight action")

func _show_end_fight_confirmation_dialog(unfought_units: Array, active_player: int) -> void:
	"""p.74: confirm the selecting player's PASS ("Eligible to fight, but unable
	to fight") — every listed unit is more than 5" from all enemy units. The
	units are not forfeited: the sequence returns to the opponent and the
	passing player selects again once the opponent has selected a unit.
	`active_player` is the PASSING (selecting) player."""
	# Skip dialog for AI players — AI always confirms ending fight
	var ai_player_node = get_node_or_null("/root/AIPlayer")
	if ai_player_node and ai_player_node.is_ai_player(active_player):
		print("Main: Skipping end fight confirmation dialog for AI player %d" % active_player)
		var action = {"type": "END_FIGHT", "player": active_player}
		NetworkIntegration.route_action(action)
		return

	var dialog_script = load("res://dialogs/EndFightConfirmationDialog.gd")
	if not dialog_script:
		push_error("Main: T5-UX7: Failed to load EndFightConfirmationDialog.gd")
		# Fall through and end phase anyway
		var action = {"type": "END_FIGHT", "player": active_player}
		NetworkIntegration.route_action(action)
		return

	var dialog = AcceptDialog.new()
	dialog.set_script(dialog_script)
	dialog.name = "EndFightConfirmationDialog"
	dialog.setup(unfought_units)
	dialog.end_fight_confirmed.connect(_on_end_fight_confirmed.bind(active_player))
	dialog.end_fight_cancelled.connect(_on_end_fight_cancelled)
	get_tree().root.add_child(dialog)
	# Centered: a phase-end commitment the player must not walk past.
	DialogUtils.popup_phase_end_prompt(dialog)
	print("Main: T5-UX7: End fight confirmation dialog shown")

## True when a refused END_* action is a rules refusal the phase-advance
## fallback must not override: every END_FIGHT refusal (12.04 owed fights /
## p.74, 12.08 forced fights, a unit still fighting), and any END_* refused
## while the phase is held by a stratagem window or follow-up. Shows the
## reason as a toast.
func _end_phase_refusal_stands(action: Dictionary, result: Dictionary) -> bool:
	if result.get("pending", false):
		return false
	var phase = PhaseManager.get_current_phase_instance()
	var held: bool = phase != null and phase.has_method("get_pending_stratagem_window_decider") \
		and int(phase.get_pending_stratagem_window_decider()) > 0
	if str(action.get("type", "")) != "END_FIGHT" and not held:
		return false
	var errs = result.get("errors", [])
	var reason := str(errs[0]) if errs is Array and not errs.is_empty() else str(result.get("error", "the phase cannot end yet"))
	print("Main: %s refused (%s) — not advancing the phase" % [str(action.get("type", "")), reason])
	ToastManager.show_error(reason)
	return true

func _on_end_fight_confirmed(active_player: int) -> void:
	"""T5-UX7: Player confirmed ending fight phase despite unfought units"""
	print("Main: T5-UX7: Player confirmed end fight phase")
	var action = {"type": "END_FIGHT", "player": active_player}
	var result = NetworkIntegration.route_action(action)
	if not result.get("success", false):
		print("Main: T5-UX7: Failed to end fight phase: ", result.get("error", "Unknown error"))
		if _end_phase_refusal_stands(action, result):
			return
		if not NetworkManager.is_networked():
			print("Main: T5-UX7: Falling back to local phase advance")
			PhaseManager.advance_to_next_phase()

func _on_end_fight_cancelled() -> void:
	"""T5-UX7: Player cancelled ending fight phase"""
	print("Main: T5-UX7: Player cancelled end fight phase, returning to fight")

func _show_battle_shock_confirmation_dialog(untested_units: Array, active_player: int) -> void:
	"""P3-94: Show confirmation dialog before ending command phase with untested battle-shock units"""
	# Skip dialog for AI players — AI always confirms ending command
	var ai_player_node = get_node_or_null("/root/AIPlayer")
	if ai_player_node and ai_player_node.is_ai_player(active_player):
		print("Main: Skipping battle-shock confirmation dialog for AI player %d" % active_player)
		var action = {"type": "END_COMMAND", "player": active_player}
		NetworkIntegration.route_action(action)
		return

	var dialog_script = load("res://dialogs/BattleShockConfirmationDialog.gd")
	if not dialog_script:
		push_error("Main: P3-94: Failed to load BattleShockConfirmationDialog.gd")
		# Fall through and end phase anyway
		var action = {"type": "END_COMMAND", "player": active_player}
		NetworkIntegration.route_action(action)
		return

	var dialog = AcceptDialog.new()
	dialog.set_script(dialog_script)
	# Named like its siblings (EndFightConfirmationDialog, ShootingPhaseSummaryDialog)
	# so scenarios can address it by path instead of an auto-generated @AcceptDialog@N.
	dialog.name = "BattleShockConfirmationDialog"
	dialog.setup(untested_units)
	dialog.end_command_confirmed.connect(_on_end_command_confirmed.bind(active_player))
	dialog.end_command_cancelled.connect(_on_end_command_cancelled)
	dialog.roll_tests_requested.connect(_on_battle_shock_roll_tests_requested.bind(active_player))
	get_tree().root.add_child(dialog)
	# Centered: a phase-end commitment the player must not walk past.
	DialogUtils.popup_phase_end_prompt(dialog)
	print("Main: P3-94: Battle-shock confirmation dialog shown")

func _on_battle_shock_roll_tests_requested(active_player: int) -> void:
	"""Player chose to roll the outstanding battle-shock tests on screen.

	Hands off to the CommandController roll call; it emits
	battle_shock_sequence_finished(end_phase_after=true) when the queue is done,
	which is where END_COMMAND is finally dispatched.
	"""
	if command_controller and is_instance_valid(command_controller) \
			and command_controller.has_method("start_battle_shock_sequence"):
		if command_controller.start_battle_shock_sequence("", true):
			print("Main: Battle-shock roll call started from the end-of-phase prompt")
			return
	# Roll call unavailable (no phase, AI seat, remote seat) — do not strand the
	# player mid-phase; fall back to the historical auto-resolve.
	print("Main: Battle-shock roll call could not start — falling back to auto-resolve")
	_on_end_command_confirmed(active_player)

func _on_battle_shock_sequence_finished(end_phase_after: bool) -> void:
	"""The roll call closed. Continue to END_COMMAND only if it was started from
	the end-of-phase prompt; a roll call opened from the panel just returns the
	player to the Command phase."""
	print("Main: Battle-shock roll call finished (end_phase_after=%s)" % str(end_phase_after))
	update_after_command_action()
	if end_phase_after:
		_on_end_command_confirmed(GameState.get_active_player())

func _on_end_command_confirmed(active_player: int) -> void:
	"""P3-94: Player confirmed ending command phase despite untested battle-shock units"""
	print("Main: P3-94: Player confirmed end command phase with untested battle-shock units")
	var action = {"type": "END_COMMAND", "player": active_player}
	var result = NetworkIntegration.route_action(action)
	if not result.get("success", false):
		print("Main: P3-94: Failed to end command phase: ", result.get("error", "Unknown error"))
		if not NetworkManager.is_networked():
			print("Main: P3-94: Falling back to local phase advance")
			PhaseManager.advance_to_next_phase()

func _on_end_command_cancelled() -> void:
	"""P3-94: Player cancelled ending command phase"""
	print("Main: P3-94: Player cancelled end command phase, returning to command phase")

func _show_mission_discard_dialog(active_missions: Array, active_player: int) -> void:
	"""Show dialog offering to discard a secondary mission for CP before ending turn"""
	# Skip dialog for AI players — AI never discards via this prompt
	var ai_player_node = get_node_or_null("/root/AIPlayer")
	if ai_player_node and ai_player_node.is_ai_player(active_player):
		print("Main: Skipping mission discard dialog for AI player %d" % active_player)
		var action = {"type": "END_SCORING", "player": active_player}
		NetworkIntegration.route_action(action)
		return

	# Skip it during a tutorial lesson. This is an exclusive modal Window, so it
	# renders above the instructor card and swallows its buttons: T6 now plays
	# the Fight phase out to its end, which drops into Scoring while the lesson's
	# "complete" card is up — the player got a "DISCARD FOR CP?" prompt for a
	# mechanic no lesson teaches, on top of the Next Lesson / Back to Menu
	# buttons they were trying to press. Unlike the AI branch this does NOT end
	# the turn: handing the round to the opponent under the summary card would
	# start a whole AI turn (and its own defender prompts) behind it. The Scoring
	# phase simply waits on its End Turn button, as it would with the dialog
	# dismissed.
	var tutorial_node = get_node_or_null("/root/TutorialManager")
	if tutorial_node != null and tutorial_node.active:
		print("Main: Skipping mission discard dialog — tutorial lesson in progress")
		return

	var dialog_script = load("res://dialogs/MissionDiscardDialog.gd")
	if not dialog_script:
		push_error("Main: Failed to load MissionDiscardDialog.gd")
		var action = {"type": "END_SCORING", "player": active_player}
		NetworkIntegration.route_action(action)
		return

	var can_gain_cp = GameState.can_gain_bonus_cp(active_player)
	var dialog = dialog_script.create(active_missions, can_gain_cp)
	dialog.mission_discard_requested.connect(_on_mission_discard_from_dialog.bind(active_player))
	dialog.end_turn_without_discard.connect(_on_end_scoring_without_discard.bind(active_player))
	dialog.mission_hold_toggled.connect(_on_mission_hold_toggled_from_dialog.bind(active_player))
	get_tree().root.add_child(dialog)
	# Centered: this is the last stop before the turn passes to the opponent.
	DialogUtils.popup_phase_end_prompt(dialog, DialogConstants.MEDIUM)
	print("Main: Mission discard dialog shown for player %d" % active_player)

func _on_mission_discard_from_dialog(mission_index: int, active_player: int) -> void:
	"""Player chose to discard a secondary mission from the end-turn dialog"""
	print("Main: Player %d discarding mission index %d from dialog" % [active_player, mission_index])
	var discard_action = {
		"type": "DISCARD_SECONDARY",
		"mission_index": mission_index,
		"player": active_player,
	}
	var result = NetworkIntegration.route_action(discard_action)
	if result.get("success", false):
		print("Main: Mission discarded successfully, now ending scoring phase")
	else:
		print("Main: Mission discard failed: ", result.get("error", "Unknown error"))
	# End the scoring phase after the discard
	var end_action = {"type": "END_SCORING", "player": active_player}
	var end_result = NetworkIntegration.route_action(end_action)
	if not end_result.get("success", false):
		print("Main: Failed to end scoring phase: ", end_result.get("error", "Unknown error"))
		if not NetworkManager.is_networked():
			print("Main: Falling back to local phase advance")
			PhaseManager.advance_to_next_phase()

func _on_mission_hold_toggled_from_dialog(mission_id: String, hold: bool, active_player: int) -> void:
	"""11e score-or-hold toggle from the end-turn dialog"""
	var result = NetworkIntegration.route_action({
		"type": "HOLD_SECONDARY",
		"mission_id": mission_id,
		"hold": hold,
		"player": active_player,
	})
	print("Main: HOLD_SECONDARY %s hold=%s -> %s" % [mission_id, str(hold), str(result.get("success", false))])
	if scoring_controller:
		scoring_controller._refresh_ui()

func _on_end_scoring_without_discard(active_player: int) -> void:
	"""Player chose to end turn without discarding any mission"""
	print("Main: Player %d ending scoring phase without discarding" % active_player)
	var action = {"type": "END_SCORING", "player": active_player}
	var result = NetworkIntegration.route_action(action)
	if not result.get("success", false):
		print("Main: Failed to end scoring phase: ", result.get("error", "Unknown error"))
		if not NetworkManager.is_networked():
			print("Main: Falling back to local phase advance")
			PhaseManager.advance_to_next_phase()

func _show_deployment_summary_dialog(deployment_data: Dictionary, active_player: int) -> void:
	"""T5-UX8: Show deployment summary dialog before ending deployment phase"""
	# Skip dialog for AI players — AI always confirms ending deployment
	var ai_player_node = get_node_or_null("/root/AIPlayer")
	if ai_player_node and ai_player_node.is_ai_player(active_player):
		print("Main: Skipping deployment summary dialog for AI player %d" % active_player)
		var action = {"type": "END_DEPLOYMENT", "player": active_player}
		NetworkIntegration.route_action(action)
		return

	var dialog_script = load("res://dialogs/DeploymentSummaryDialog.gd")
	if not dialog_script:
		push_error("Main: T5-UX8: Failed to load DeploymentSummaryDialog.gd")
		# Fall through and end phase anyway
		var action = {"type": "END_DEPLOYMENT", "player": active_player}
		NetworkIntegration.route_action(action)
		return

	var dialog = AcceptDialog.new()
	dialog.set_script(dialog_script)
	# Named like its siblings (EndFightConfirmationDialog, ShootingPhaseSummaryDialog)
	# so scenarios can address it by path instead of an auto-generated @AcceptDialog@N.
	dialog.name = "DeploymentSummaryDialog"
	dialog.setup(deployment_data)
	dialog.deployment_confirmed.connect(_on_deployment_confirmed.bind(active_player))
	dialog.deployment_cancelled.connect(_on_deployment_cancelled)
	get_tree().root.add_child(dialog)
	# Centered: a phase-end commitment the player must not walk past.
	DialogUtils.popup_phase_end_prompt(dialog, DialogConstants.MEDIUM)
	print("Main: T5-UX8: Deployment summary dialog shown")

func _on_deployment_confirmed(active_player: int) -> void:
	"""T5-UX8: Player confirmed ending deployment phase"""
	print("Main: T5-UX8: Player confirmed end deployment phase")
	var action = {"type": "END_DEPLOYMENT", "player": active_player}
	var result = NetworkIntegration.route_action(action)
	if result.get("pending", false) or result.get("success", false):
		return
	# A rejected END_DEPLOYMENT used to fall back to PhaseManager.advance_to_next_phase(),
	# which walked straight past the very check that had just refused. That is how
	# a game left Deployment with units still undeployed (reported from tutorial
	# T2 "Musterin' da Boyz": the Battlewagon confirmed, the Gretchin still in the
	# list, and the first-turn roll-off popup already on screen with no way back).
	# The refusal is the answer — surface it and stay in Deployment.
	var errors = result.get("errors", [result.get("error", "Cannot end deployment yet")])
	var err_text = str(errors[0]) if not errors.is_empty() else "Cannot end deployment yet"
	print("Main: T5-UX8: Failed to end deployment phase: ", err_text)
	DebugLogger.info("END_DEPLOYMENT rejected — staying in Deployment", {"errors": errors})
	show_error_toast(err_text)
	update_ui()

func _on_deployment_cancelled() -> void:
	"""T5-UX8: Player cancelled ending deployment phase"""
	print("Main: T5-UX8: Player cancelled end deployment phase, returning to deployment")

func _show_shooting_phase_summary_dialog(end_action: Dictionary, active_player: int) -> void:
	"""T5-UX9: Show shooting summary dialog before ending the shooting phase.
	Pulls aggregated per-target totals from ShootingPhase.get_phase_shooting_summary()."""
	var phase_instance = PhaseManager.get_current_phase_instance()
	var summary_data: Dictionary = {
		"by_target": {},
		"totals": {"hits": 0, "total_attacks": 0, "wounds": 0, "saves_failed": 0, "casualties": 0},
		"shooters_count": 0,
		"targets_count": 0,
		"weapon_entries": 0,
		"raw_entries": []
	}
	if phase_instance and phase_instance.has_method("get_phase_shooting_summary"):
		summary_data = phase_instance.get_phase_shooting_summary()
		print("Main: T5-UX9: Pulled summary — %d targets, %d weapon entries" % [
			int(summary_data.get("targets_count", 0)),
			int(summary_data.get("weapon_entries", 0))])
	else:
		print("Main: T5-UX9: ShootingPhase has no get_phase_shooting_summary; showing empty summary")

	var dialog_script = load("res://dialogs/ShootingPhaseSummaryDialog.gd")
	if not dialog_script:
		push_error("Main: T5-UX9: Failed to load ShootingPhaseSummaryDialog.gd; ending phase without dialog")
		var bypass_action = end_action.duplicate(true)
		bypass_action["_summary_confirmed"] = true
		NetworkIntegration.route_action(bypass_action)
		return

	var dialog = AcceptDialog.new()
	dialog.set_script(dialog_script)
	dialog.name = "ShootingPhaseSummaryDialog"
	dialog.setup(summary_data)
	dialog.shooting_confirmed.connect(_on_shooting_summary_confirmed.bind(end_action))
	dialog.shooting_cancelled.connect(_on_shooting_summary_cancelled)
	get_tree().root.add_child(dialog)
	# Centered: a phase-end commitment the player must not walk past. LARGE
	# because the summary is a six-column per-target table now — MEDIUM clipped
	# the stat columns and forced a horizontal squeeze.
	DialogUtils.popup_phase_end_prompt(dialog, DialogConstants.LARGE)
	print("Main: T5-UX9: Shooting phase summary dialog shown for player %d" % active_player)

func _on_shooting_summary_confirmed(end_action: Dictionary) -> void:
	"""T5-UX9: Player confirmed ending shooting phase from the summary dialog."""
	print("Main: T5-UX9: Player confirmed end shooting phase from summary")
	var routed_action = end_action.duplicate(true)
	routed_action["_summary_confirmed"] = true  # bypass interception on re-entry
	var result = NetworkIntegration.route_action(routed_action)
	if not result.get("success", false):
		print("Main: T5-UX9: Failed to end shooting phase: ", result.get("error", "Unknown error"))
		if not NetworkManager.is_networked():
			print("Main: T5-UX9: Falling back to local phase advance")
			PhaseManager.advance_to_next_phase()

func _on_shooting_summary_cancelled() -> void:
	"""T5-UX9: Player cancelled ending shooting phase from the summary dialog."""
	print("Main: T5-UX9: Player cancelled end shooting phase, returning to shooting")

func _re_request_fight_movement(action: Dictionary, movement_type: String) -> void:
	"""T5-MP2: Re-emit pile_in_required or consolidate_required so the dialog reopens after server rejection"""
	var phase_instance = PhaseManager.get_current_phase_instance()
	if not phase_instance:
		print("Main: T5-MP2: Cannot re-request %s — no phase instance" % movement_type)
		return

	var unit_id = action.get("unit_id", "")
	if unit_id.is_empty():
		print("Main: T5-MP2: Cannot re-request %s — no unit_id in action" % movement_type)
		return

	# Small delay to let previous dialog fully close before showing a new one
	await get_tree().create_timer(0.3).timeout

	if movement_type == "pile_in" and phase_instance.has_signal("pile_in_required"):
		print("Main: T5-MP2: Re-requesting pile-in for %s" % unit_id)
		phase_instance.emit_signal("pile_in_required", unit_id, 3.0)
	elif movement_type == "consolidate" and phase_instance.has_signal("consolidate_required"):
		print("Main: T5-MP2: Re-requesting consolidate for %s" % unit_id)
		phase_instance.emit_signal("consolidate_required", unit_id, 3.0)

func _on_fight_ui_update_requested() -> void:
	# Update UI when FightController requests it
	if current_phase == GameStateData.Phase.FIGHT:
		update_ui()

func _on_fight_subphase_transition(_from_subphase: String, _to_subphase: String) -> void:
	# The Fight-phase action button is labelled per internal step (Pile In /
	# Fight / Consolidate). Those steps change within the phase, so re-derive the
	# button text + tooltip from the live step whenever a transition fires.
	if current_phase != GameStateData.Phase.FIGHT:
		return
	if not phase_action_button or not is_instance_valid(phase_action_button):
		return
	phase_action_button.text = _get_phase_button_text(current_phase)
	phase_action_button.tooltip_text = _get_phase_button_tooltip(current_phase)
	print("Main: Fight subphase %s → %s — button relabelled to '%s'" % [_from_subphase, _to_subphase, phase_action_button.text])

func _on_scoring_action_requested(action: Dictionary) -> void:
	print("Main: Received scoring action request: ", action.get("type", ""))

	# Route through NetworkIntegration (handles multiplayer and single-player)
	var result = NetworkIntegration.route_action(action)

	if result.has("success"):
		if result.success:
			if result.get("pending", false):
				print("Main: Scoring action submitted to network")
			else:
				print("Main: Scoring action succeeded")
				# Note: State changes are already applied by BasePhase.execute_action()
				# No need to apply them again here
				# Update UI after successful action
				update_after_scoring_action()
		else:
			print("Main: Scoring action failed: ", result.get("error", "Unknown error"))
	else:
		print("Main: Unexpected result from scoring action")

func _on_command_action_requested(action: Dictionary) -> void:
	print("Main: Received command action request: ", action.get("type", ""))

	# Route through NetworkIntegration (handles multiplayer and single-player)
	var result = NetworkIntegration.route_action(action)

	if result.has("success"):
		if result.success:
			if result.get("pending", false):
				print("Main: Command action submitted to network")
			else:
				print("Main: Command action succeeded")
				# Note: State changes are already applied by BasePhase.execute_action()
				# No need to apply them again here
				# Update UI after successful action
				update_after_command_action()
		else:
			print("Main: Command action failed: ", result.get("error", "Unknown error"))
	else:
		print("Main: Unexpected result from command action")

func _on_command_ui_update_requested() -> void:
	# Update UI when CommandController requests it
	if current_phase == GameStateData.Phase.COMMAND:
		update_ui()

func update_after_command_action() -> void:
	# Refresh UI after a command action
	refresh_unit_list()
	update_ui()
	
	# Update command controller state
	if command_controller:
		command_controller._refresh_ui()

func _on_scoring_ui_update_requested() -> void:
	# Update UI when ScoringController requests it
	if current_phase == GameStateData.Phase.SCORING:
		update_ui()

func update_after_scoring_action() -> void:
	# Refresh visuals and UI after a scoring action (units may move to reserves)
	_recreate_unit_visuals()
	refresh_unit_list()
	update_ui()

	# Update scoring controller state
	if scoring_controller:
		scoring_controller._refresh_ui()

func update_after_charge_action() -> void:
	
	# Refresh visuals and UI after a charge action
	_recreate_unit_visuals()
	refresh_unit_list()
	update_ui()
	
	# Update charge controller state
	if charge_controller:
		charge_controller._refresh_ui()
	

func update_after_fight_action() -> void:
	# Refresh visuals and UI after a fight action
	_recreate_unit_visuals()  # This should handle dead model removal
	refresh_unit_list()
	update_ui()
	# The Fight-phase button label depends on live state — the p.74 pass
	# becoming legal / no longer legal, the Consolidate step ending — not only
	# on subphase transitions; re-derive it after every fight action.
	if phase_action_button and is_instance_valid(phase_action_button) and current_phase == GameStateData.Phase.FIGHT:
		phase_action_button.text = _get_phase_button_text(current_phase)
		phase_action_button.tooltip_text = _get_phase_button_tooltip(current_phase)

	# Update fight controller state (_refresh_fight_sequence was removed from
	# FightController — guard so every fight action doesn't SCRIPT ERROR)
	if fight_controller and fight_controller.has_method("_refresh_fight_sequence"):
		fight_controller._refresh_fight_sequence()

func update_after_shooting_action() -> void:
	# Refresh visuals and UI after a shooting action
	_recreate_unit_visuals()  # This should handle dead model removal
	refresh_unit_list()
	update_ui()
	
	# Update shooting controller state
	if shooting_controller:
		shooting_controller._refresh_unit_list()

func _update_model_visual(unit_id: String, model_id: String, dest: Array) -> void:
	# Update the visual position of the model
	print("Updating visual for ", unit_id, "/", model_id, " to ", dest)
	
	# Wait a frame for the GameState to fully update
	await get_tree().process_frame
	
	# Recreate all unit visuals with updated positions
	_recreate_unit_visuals()

func _on_model_drop_committed(unit_id: String, model_id: String, dest_px: Vector2, rotation: float = 0.0) -> void:
	# Handle visual updates for model drops (including staged moves)
	print("Main: Model drop committed for ", unit_id, "/", model_id, " at ", dest_px, " rotation: ", rotation)

	# For staged moves, we want to move the visual token directly without updating GameState
	# Move ALL matching tokens (there may be duplicates from concurrent _recreate_unit_visuals calls)
	var found_any = false
	if token_layer:
		for child in token_layer.get_children():
			# Check direct child (tokens created by _recreate_unit_visuals)
			if child.has_meta("unit_id") and child.get_meta("unit_id") == unit_id and child.has_meta("model_id") and child.get_meta("model_id") == model_id:
				child.position = dest_px
				# Apply rotation to the token's model_data so it draws correctly
				if "model_data" in child and child.model_data is Dictionary:
					child.model_data["rotation"] = rotation
				child.queue_redraw()
				if not found_any:
					print("Moving token visual to ", dest_px, " with rotation ", rotation)
				found_any = true
				continue
			# Check nested children (deployment tokens have meta on inner base_circle)
			for grandchild in child.get_children():
				if grandchild.has_meta("unit_id") and grandchild.get_meta("unit_id") == unit_id and grandchild.has_meta("model_id") and grandchild.get_meta("model_id") == model_id:
					child.position = dest_px
					# Apply rotation to nested token's model_data
					if "model_data" in grandchild and grandchild.model_data is Dictionary:
						grandchild.model_data["rotation"] = rotation
					grandchild.queue_redraw()
					if not found_any:
						print("Moving token visual (nested) to ", dest_px, " with rotation ", rotation)
					found_any = true
					break

	if not found_any:
		print("Could not find token to move, falling back to full recreation")
		_update_model_visual(unit_id, model_id, [dest_px.x, dest_px.y])

func _update_token_rotations_from_state(unit_id: String) -> void:
	"""Update token visual rotations to match current GameState values."""
	if not token_layer or unit_id == "":
		return
	var unit = GameState.get_unit(unit_id)
	if not unit:
		return
	var models = unit.get("models", [])
	for model in models:
		var model_id = model.get("id", "")
		var rotation = model.get("rotation", 0.0)
		for child in token_layer.get_children():
			if child.has_meta("unit_id") and child.get_meta("unit_id") == unit_id and \
			   child.has_meta("model_id") and child.get_meta("model_id") == model_id:
				if child.has_method("set_base_rotation"):
					child.set_base_rotation(rotation)
				elif child.has_method("set_model_data"):
					child.set_model_data(model)
					child.queue_redraw()
				break

func _clear_right_panel_phase_ui() -> void:
	"""Completely clear all phase-specific UI from right panel"""
	var container = get_node_or_null("HUD_Right/VBoxContainer")
	if not container:
		print("WARNING: Right panel VBoxContainer not found")
		return

	# List of known phase-specific UI elements to remove
	var phase_ui_patterns = [
		# Standardized scroll containers (new naming convention)
		"DeploymentScrollContainer", "CommandScrollContainer",
		"MovementScrollContainer", "ShootingScrollContainer",
		"ChargeScrollContainer", "FightScrollContainer",
		"ScoringScrollContainer", "MoraleScrollContainer",

		# Standardized panels (new naming convention)
		"DeploymentPanel", "CommandPanel",
		"MovementPanel", "ShootingPanel",
		"ChargePanel", "FightPanel",
		"ScoringPanel", "MoralePanel",

		# Legacy Movement phase sections (to be removed after refactor)
		"Section1_UnitList", "Section2_UnitDetails",
		"Section3_ModeSelection", "Section4_Actions",
		"MovementActions",

		# Legacy Shooting phase elements
		"ShootingControls", "WeaponTree", "TargetBasket",

		# Legacy Charge phase elements
		"ChargeActions", "ChargeStatus",

		# Legacy Fight phase elements
		"FightSequence", "FightActions",

		# Generic phase elements
		"PhasePanel", "PhaseControls", "PhaseActions"
	]

	# Remove all matching elements
	for pattern in phase_ui_patterns:
		var node = container.get_node_or_null(pattern)
		if node and is_instance_valid(node):
			print("Main: Removing phase UI element: ", pattern)
			container.remove_child(node)
			node.queue_free()

	# Also remove any unknown dynamic children (defensive)
	var children_to_check = container.get_children()
	for child in children_to_check:
		# Keep only persistent UI elements
		if child.name in ["UnitListPanel", "UnitCard", "TransportPanel"]:
			continue
		# Remove if it looks like phase-specific UI
		if "Section" in child.name or "Panel" in child.name or "Actions" in child.name or "ScrollContainer" in child.name:
			print("Main: Removing unrecognized phase UI: ", child.name)
			container.remove_child(child)
			child.queue_free()

	# Reset visibility of persistent UI elements to defaults
	var unit_list = container.get_node_or_null("UnitListPanel")
	if unit_list:
		unit_list.visible = true  # Default visible

	var unit_card = container.get_node_or_null("UnitCard")
	if unit_card:
		unit_card.visible = false  # Default hidden

func _show_transport_deployment_dialog(transport_id: String) -> void:
	"""Show info about deploying a transport and offer to embark units"""
	print("Main: Transport selected for deployment: ", transport_id)

	var transport = GameState.get_unit(transport_id)
	var transport_name = transport.get("meta", {}).get("name", transport_id)

	# Show what's inside this transport
	var contents_text = ""
	if transport.has("transport_data"):
		var embarked_ids = transport.transport_data.get("embarked_units", [])
		if embarked_ids.size() > 0:
			var emb_names = []
			for emb_id in embarked_ids:
				var emb_unit = GameState.get_unit(emb_id)
				if emb_unit and not emb_unit.is_empty():
					emb_names.append(emb_unit.get("meta", {}).get("name", emb_id))
			if emb_names.size() > 0:
				contents_text = " (Contains: %s)" % ", ".join(emb_names)

	print("Main: Deploying transport ", transport_name, contents_text, " - deploy INFANTRY units afterwards to embark them")

	# Update status to inform user
	if status_label:
		status_label.text = "Deploying %s%s" % [transport_name, contents_text]

	# Deploy the transport
	deployment_controller.begin_deploy(transport_id)
	show_unit_card(transport_id)
	# DEPLOY-CYCLE: the unit list stays visible while placing
	unit_list.visible = true
	refresh_unit_list.call_deferred()

func _debug_check_right_panel() -> void:
	"""Debug method to validate right panel state"""
	var container = get_node_or_null("HUD_Right/VBoxContainer")
	if not container:
		return
	
	for child in container.get_children():
		print("  - ", child.name, " (", child.get_class(), ")")
	
	# Check for wrong phase UI
	var current_phase_name = GameStateData.Phase.keys()[current_phase]
	
	# Flag any mismatched UI
	if current_phase != GameStateData.Phase.MOVEMENT:
		for section in ["Section1_UnitList", "Section2_UnitDetails", 
					   "Section3_ModeSelection", "Section4_Actions"]:
			if container.get_node_or_null(section):
				print("ERROR: Movement UI found in wrong phase!")
	
	if current_phase != GameStateData.Phase.SHOOTING:
		if container.get_node_or_null("ShootingPanel"):
			print("ERROR: Shooting UI found in wrong phase!")

func _hide_left_panel() -> void:
	"""Hide the left panel by default"""
	var hud_left = get_node_or_null("HUD_Left")
	if hud_left:
		hud_left.visible = false
		is_left_panel_visible = false
		print("Left panel hidden by default")

func _on_left_panel_toggle_pressed() -> void:
	"""Toggle visibility of left panel (Mathhammer)"""
	var hud_left = get_node_or_null("HUD_Left")
	if not hud_left:
		print("ERROR: Could not find HUD_Left to toggle")
		return

	is_left_panel_visible = !is_left_panel_visible
	hud_left.visible = is_left_panel_visible

	print("Left panel visibility toggled: ", is_left_panel_visible)

func _toggle_dev_tools() -> void:
	var hud = get_node_or_null("HUD_Bottom/HBoxContainer")
	if not hud:
		return
	var dev_names = ["DevToolsSeparator", "TerrainInfoLabel", "LoSDebugButton", "MeasuringTapeSaveToggle"]
	var any_visible = false
	for dev_name in dev_names:
		var node = hud.get_node_or_null(dev_name)
		if node:
			any_visible = any_visible or node.visible
	for dev_name in dev_names:
		var node = hud.get_node_or_null(dev_name)
		if node:
			node.visible = not any_visible
	if ToastManager:
		var state = "shown" if not any_visible else "hidden"
		ToastManager.show_toast("Dev tools %s (Shift+D)" % state, Color(0.6, 0.6, 0.8), 1.5)

func _toggle_secondary_mission_panel() -> void:
	"""Toggle the persistent secondary missions overlay (M key)."""
	if secondary_mission_panel and secondary_mission_panel.has_method("toggle"):
		secondary_mission_panel.toggle()
		print("Main: Secondary missions panel toggled")
	else:
		print("Main: SecondaryMissionPanel not available")


func _setup_phase_transition_banner() -> void:
	# T5-V3: Create the phase transition animation banner
	phase_transition_banner = PhaseTransitionBanner.new()
	phase_transition_banner.name = "PhaseTransitionBanner"
	add_child(phase_transition_banner)
	print("Main: T5-V3: Phase transition banner initialized")

func _setup_player_turn_border() -> void:
	# P2-44: Create the player turn screen-edge color indicator
	_player_turn_border = PlayerTurnBorder.new()
	add_child(_player_turn_border)
	var active_player = GameState.get_active_player()
	_player_turn_border.set_active_player(active_player)
	_last_active_player = active_player
	print("Main: P2-44: Player turn border initialized for Player %d" % active_player)

func _setup_game_log_panel() -> void:
	print("Main: Setting up Game Event Log panel (card-based)")
	game_log_panel = GameLogPanelScript.new()
	var hud_bottom = get_node_or_null("HUD_Bottom/HBoxContainer")
	game_log_panel.setup(self, hud_bottom, 105.0, 0.0)
	game_log_toggle_button = game_log_panel.get_toggle_button()
	# History browser: clicking a log card reverts the board to that step.
	if game_log_panel.has_signal("history_step_requested"):
		game_log_panel.history_step_requested.connect(_on_history_step_requested)
	# Free-text note box at the bottom of the log.
	if game_log_panel.has_signal("note_submitted"):
		game_log_panel.note_submitted.connect(_on_log_note_submitted)
	# The log panel is created after _fix_hud_layout, so re-apply the pad-mode
	# bottom inset here or its newest entry hides behind the pad hint strip.
	_connect_pad_bottom_inset()
	print("Main: Game Event Log panel created (card-based)")
	_rebind_controller_dice_logs()

func _rebind_controller_dice_logs() -> void:
	# Safety net for the ordering above: any controller that built its UI before
	# this panel existed resolved its dice log to a throwaway DiceLogFallback
	# label instead of the shared "Dice Log" tab, and every roll it writes goes
	# there where no one can read it (PhaseControllerBase.resolve_shared_dice_log
	# / rebind_shared_dice_log). _ready() now builds the panel before
	# setup_phase_controllers() so the battle-start path no longer needs this,
	# but the replay-mode init also creates the panel late, and re-pointing is a
	# cheap no-op for controllers that already share the label.
	#
	# Prefer keeping the panel FIRST over relying on this: rebinding frees the
	# fallback label out of a right-hand panel that has already been laid out,
	# and that reflow was measured to leave ChargePanel/DistanceTracking
	# overlapping the "Confirm Charge Moves" button — visible and enabled, but
	# swallowing real mouse clicks (caught by tests/scenarios/sp/tut_t5_ere_we_go
	# .json).
	for c in [shooting_controller, charge_controller, fight_controller, movement_controller]:
		if c != null and is_instance_valid(c) and c.has_method("rebind_shared_dice_log"):
			c.rebind_shared_dice_log()

func _prune_old_log_entries() -> void:
	"""Pruning is handled internally by GameLogPanel._trim_old_cards()."""
	pass

# ============================================================================
# P3-117: Dice Roll History Panel
# ============================================================================

func _setup_dice_history_panel() -> void:
	print("Main: Setting up Dice Roll History panel")

	# Create panel anchored to the left side, offset from game log
	_dice_history_panel = PanelContainer.new()
	_dice_history_panel.name = "DiceHistoryPanel"
	add_child(_dice_history_panel)

	# Position to the right of the game log panel (280px) with a small gap
	_dice_history_panel.anchor_left = 0.0
	_dice_history_panel.anchor_right = 0.0
	_dice_history_panel.anchor_top = 0.0
	_dice_history_panel.anchor_bottom = 1.0
	_dice_history_panel.offset_left = 345.0
	_dice_history_panel.offset_right = 625.0
	_dice_history_panel.offset_top = 105.0
	_dice_history_panel.offset_bottom = -45.0

	# Dark semi-transparent background matching game log style
	var style = StyleBoxFlat.new()
	style.bg_color = Color(0.08, 0.08, 0.12, 0.85)
	style.border_width_left = 0
	style.border_width_right = 2
	style.border_width_top = 0
	style.border_width_bottom = 0
	style.border_color = Color(0.7, 0.5, 0.9, 0.6)  # Purple accent to distinguish from game log
	style.corner_radius_top_right = 4
	style.corner_radius_bottom_right = 4
	_dice_history_panel.add_theme_stylebox_override("panel", style)

	# Main VBox
	var vbox = VBoxContainer.new()
	vbox.name = "VBox"
	_dice_history_panel.add_child(vbox)

	# Header with title and close button
	var header = HBoxContainer.new()
	header.custom_minimum_size = Vector2(0, 30)
	vbox.add_child(header)

	var title = Label.new()
	title.text = "DICE HISTORY"
	title.add_theme_font_size_override("font_size", 18)
	title.add_theme_color_override("font_color", Color(0.7, 0.5, 0.9))
	if FactionPalettes.FONT_RAJDHANI_BOLD:
		title.add_theme_font_override("font", FactionPalettes.FONT_RAJDHANI_BOLD)
	title.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	header.add_child(title)

	var clear_btn = Button.new()
	clear_btn.text = "Clear"
	clear_btn.custom_minimum_size = Vector2(45, 25)
	clear_btn.add_theme_font_size_override("font_size", 16)
	clear_btn.pressed.connect(_on_dice_history_clear_pressed)
	_WhiteDwarfTheme.apply_secondary_button(clear_btn)
	header.add_child(clear_btn)

	var collapse_btn = Button.new()
	collapse_btn.text = "X"
	collapse_btn.custom_minimum_size = Vector2(30, 25)
	collapse_btn.add_theme_font_size_override("font_size", 16)
	collapse_btn.pressed.connect(_on_dice_history_collapse_pressed)
	_WhiteDwarfTheme.apply_secondary_button(collapse_btn)
	header.add_child(collapse_btn)

	# Separator
	var _gsep5 = ColorRect.new()
	_gsep5.custom_minimum_size = Vector2(0, 2)
	_gsep5.color = Color(WhiteDwarfTheme.WH_GOLD.r, WhiteDwarfTheme.WH_GOLD.g, WhiteDwarfTheme.WH_GOLD.b, 0.4)
	_gsep5.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	vbox.add_child(_gsep5)

	# Scroll container for dice history entries
	_dice_history_scroll = ScrollContainer.new()
	_dice_history_scroll.name = "DiceHistoryScroll"
	_dice_history_scroll.size_flags_vertical = Control.SIZE_EXPAND_FILL
	_dice_history_scroll.horizontal_scroll_mode = ScrollContainer.SCROLL_MODE_DISABLED
	vbox.add_child(_dice_history_scroll)

	# RichTextLabel for color-coded dice entries
	_dice_history_label = RichTextLabel.new()
	_dice_history_label.name = "DiceHistoryLabel"
	_dice_history_label.bbcode_enabled = true
	_dice_history_label.fit_content = true
	_dice_history_label.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	_dice_history_label.scroll_active = false  # We use our own scroll container
	_dice_history_label.add_theme_font_size_override("normal_font_size", 16)
	_dice_history_label.add_theme_font_size_override("bold_font_size", 16)
	_dice_history_scroll.add_child(_dice_history_label)

	# Connect to DiceHistoryPanel autoload signal
	if DiceHistoryPanel:
		DiceHistoryPanel.roll_recorded.connect(_on_dice_history_roll_recorded)
		print("Main: Connected to DiceHistoryPanel.roll_recorded")

		# Populate any entries that were added before we connected
		_rebuild_dice_history_label()

	# Add toggle button to HUD_Bottom
	var hud_bottom = get_node_or_null("HUD_Bottom/HBoxContainer")
	if hud_bottom:
		_dice_history_toggle_button = Button.new()
		_dice_history_toggle_button.name = "DiceHistoryToggle"
		_dice_history_toggle_button.text = "Dice"
		_dice_history_toggle_button.pressed.connect(_on_dice_history_toggle_pressed)
		_WhiteDwarfTheme.apply_tab_button(_dice_history_toggle_button, false)
		hud_bottom.add_child(_dice_history_toggle_button)
		# Position after the game log toggle button
		var log_toggle_idx = game_log_toggle_button.get_index() if game_log_toggle_button else 1
		hud_bottom.move_child(_dice_history_toggle_button, log_toggle_idx + 1)

	# Start hidden — user opens via toggle button
	_dice_history_panel.visible = false

	print("Main: Dice Roll History panel created")

func _on_dice_history_roll_recorded(entry: Dictionary) -> void:
	# MEM-10: while the panel is hidden, don't append to (or re-layout) the
	# RichTextLabel — AI-vs-AI games record thousands of rolls with the panel
	# closed. The label is rebuilt from the DiceHistoryPanel autoload (which
	# caps itself at 500 entries) when the panel is next shown.
	if not _is_dice_history_visible:
		_dice_history_label_stale = true
		return
	_append_dice_history_entry(entry)

	# Auto-scroll to bottom
	if _dice_history_scroll:
		await get_tree().process_frame
		_dice_history_scroll.scroll_vertical = int(_dice_history_scroll.get_v_scroll_bar().max_value)

func _append_dice_history_entry(entry: Dictionary) -> void:
	if not _dice_history_label:
		return
	var bbcode = DiceHistoryPanel.format_entry_bbcode(entry)
	_dice_history_label.append_text(bbcode + "\n")
	# MEM-10: the label previously grew without bound (append per roll, cleared
	# only by the manual Clear button). Rebuild from the autoload's capped
	# history once we exceed its cap by a margin.
	_dice_history_line_count += 1
	if _dice_history_line_count > 600:
		_rebuild_dice_history_label()

func _rebuild_dice_history_label() -> void:
	if not _dice_history_label:
		return
	_dice_history_label.clear()
	_dice_history_line_count = 0
	for entry_item in DiceHistoryPanel.get_history():
		_dice_history_label.append_text(DiceHistoryPanel.format_entry_bbcode(entry_item) + "\n")
		_dice_history_line_count += 1
	_dice_history_label_stale = false

func _on_dice_history_collapse_pressed() -> void:
	_is_dice_history_visible = false
	if _dice_history_panel:
		_dice_history_panel.visible = false
	if _dice_history_toggle_button:
		_dice_history_toggle_button.text = "Dice"

func _on_dice_history_toggle_pressed() -> void:
	_is_dice_history_visible = !_is_dice_history_visible
	if _dice_history_panel:
		_dice_history_panel.visible = _is_dice_history_visible
	if _dice_history_toggle_button:
		_dice_history_toggle_button.text = "Hide Dice" if _is_dice_history_visible else "Dice"
	# MEM-10: rolls recorded while hidden weren't appended — rebuild on show.
	if _is_dice_history_visible and _dice_history_label_stale:
		_rebuild_dice_history_label()
		if _dice_history_scroll:
			await get_tree().process_frame
			_dice_history_scroll.scroll_vertical = int(_dice_history_scroll.get_v_scroll_bar().max_value)

func _on_dice_history_clear_pressed() -> void:
	if DiceHistoryPanel:
		DiceHistoryPanel.clear()
	if _dice_history_label:
		_dice_history_label.clear()
	_dice_history_line_count = 0
	_dice_history_label_stale = false

# ============================================================================
# History Browser — click a game-log entry to revert the board to that step
# ============================================================================
#
# This is a READ-ONLY view of a past board state, not a rewind: the live game is
# untouched. We hold the real GameState.state safe, swap in a reconstructed
# historical copy (built by ReplayManager from recorded diffs/snapshots), refresh
# the board tokens, and block all game input behind an overlay until the player
# returns to the live game (Exit button or ESC).

func _on_history_step_requested(history_index: int, description: String) -> void:
	# Not available while loading a replay file (that has its own controls) or as
	# a networked client (local state swaps would fight the network sync).
	if is_replay_mode:
		return
	var nm = get_node_or_null("/root/NetworkManager")
	if nm and nm.is_networked():
		if ToastManager:
			ToastManager.show_toast("History view isn't available in multiplayer", Color(1, 0.7, 0.3))
		return
	if not ReplayManager or not ReplayManager.has_method("build_recorded_state_at"):
		return
	if not ReplayManager.has_history():
		if ToastManager:
			ToastManager.show_toast("Nothing recorded yet for this game", Color(1, 0.7, 0.3))
		return
	_show_history_state(history_index, description)

func _show_history_state(history_index: int, description: String) -> void:
	# On first entry, stash the real live state so we can restore it verbatim.
	if not _history_view_active:
		_history_live_state = GameState.state
		_enter_history_view_mode()

	# Reconstruct the historical state WITHOUT touching the live state, then make
	# it the state the board renders from. (build_recorded_state_at preserves
	# whatever GameState.state currently is, so passing through repeated clicks is
	# safe — the live state stays held in _history_live_state.)
	# Ensure reconstruction bases its save/restore on the real live state.
	GameState.state = _history_live_state
	var historical: Dictionary = ReplayManager.build_recorded_state_at(history_index)
	if historical.is_empty():
		# Could not rebuild — bail out of history view cleanly.
		_exit_history_view()
		return
	GameState.state = historical
	_history_refresh_visuals()
	_update_history_banner(description)

func _enter_history_view_mode() -> void:
	_history_view_active = true
	print("Main: Entering history view")
	DebugLogger.info("Main: Entering history view", {})

	# Pause the AI so it can't act on the historical state.
	var ai_player = get_node_or_null("/root/AIPlayer")
	if ai_player:
		_history_saved_ai_enabled = ai_player.enabled
		ai_player.enabled = false

	# Pause autosave so we never persist a historical snapshot as the live game.
	if SaveLoadManager and SaveLoadManager.has_method("disable_autosave"):
		SaveLoadManager.disable_autosave()

	# Silence the phase controllers. The full-screen overlay blocks _gui_input /
	# _unhandled_input, but a few controllers (Shooting/Fight/Charge) read board
	# clicks in _input(), which fires BEFORE the overlay can consume the event —
	# so a stray click could otherwise dispatch an action onto the historical
	# state. Disabling their input processing closes that gap.
	_set_controllers_input_enabled(false)

	_build_history_overlay()

	# Godot routes mouse input by TREE order, not z_index (z_index affects drawing
	# only) — so raising the log panel's z_index alone still left the overlay (a
	# later sibling) eating every click aimed at the panel, forcing the player to
	# press Esc before picking another step. Move the panel after the overlay in
	# the tree so log cards stay genuinely clickable and the player can switch
	# straight to a different step while viewing. Original index restored on exit.
	if game_log_panel and is_instance_valid(game_log_panel) and game_log_panel.get_parent() == self:
		_history_saved_log_panel_index = game_log_panel.get_index()
		move_child(game_log_panel, get_child_count() - 1)

func _set_controllers_input_enabled(enabled: bool) -> void:
	"""Enable/disable input processing on every phase controller — used to make the
	board fully inert while the player browses a past step."""
	for c in [deployment_controller, command_controller, movement_controller,
			shooting_controller, charge_controller, fight_controller, scoring_controller]:
		if c != null and is_instance_valid(c):
			c.set_process_input(enabled)
			c.set_process_unhandled_input(enabled)

func _build_history_overlay() -> void:
	if _history_overlay and is_instance_valid(_history_overlay):
		_history_overlay.visible = true
		return

	# Full-screen input blocker. The game log panel is kept usable on top of it by
	# _enter_history_view_mode moving the panel AFTER this overlay in the tree
	# (input picking follows tree order; the raised z_index below only handles
	# draw order) so the player can keep clicking other log entries.
	var overlay := Control.new()
	overlay.name = "HistoryViewOverlay"
	overlay.set_anchors_and_offsets_preset(Control.PRESET_FULL_RECT)
	overlay.mouse_filter = Control.MOUSE_FILTER_STOP
	overlay.z_index = UI_PANEL_Z + 50
	add_child(overlay)
	_history_overlay = overlay

	# Keep the game-log panel clickable on top of the overlay.
	if game_log_panel and is_instance_valid(game_log_panel):
		game_log_panel.z_index = UI_PANEL_Z + 100

	# A subtle dim so it's obvious the board isn't live.
	var tint := ColorRect.new()
	tint.set_anchors_and_offsets_preset(Control.PRESET_FULL_RECT)
	tint.color = Color(0.05, 0.06, 0.10, 0.28)
	tint.mouse_filter = Control.MOUSE_FILTER_IGNORE
	overlay.add_child(tint)

	# Banner across the top.
	var banner := PanelContainer.new()
	banner.name = "HistoryBanner"
	banner.anchor_left = 0.0
	banner.anchor_right = 1.0
	banner.anchor_top = 0.0
	banner.anchor_bottom = 0.0
	banner.offset_left = 348.0   # clear the game-log panel on the left
	banner.offset_right = -12.0
	banner.offset_top = 12.0
	banner.offset_bottom = 60.0
	banner.mouse_filter = Control.MOUSE_FILTER_STOP
	var banner_style := StyleBoxFlat.new()
	banner_style.bg_color = Color(0.12, 0.10, 0.06, 0.96)
	banner_style.border_color = Color(0.833, 0.588, 0.376)
	banner_style.set_border_width_all(2)
	banner_style.set_corner_radius_all(6)
	banner_style.content_margin_left = 12
	banner_style.content_margin_right = 12
	banner_style.content_margin_top = 6
	banner_style.content_margin_bottom = 6
	banner.add_theme_stylebox_override("panel", banner_style)
	overlay.add_child(banner)

	var hbox := HBoxContainer.new()
	hbox.add_theme_constant_override("separation", 12)
	banner.add_child(hbox)

	_history_banner_label = RichTextLabel.new()
	_history_banner_label.bbcode_enabled = true
	_history_banner_label.fit_content = true
	_history_banner_label.scroll_active = false
	_history_banner_label.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	_history_banner_label.size_flags_vertical = Control.SIZE_SHRINK_CENTER
	_history_banner_label.add_theme_font_size_override("normal_font_size", 18)
	_history_banner_label.add_theme_font_size_override("bold_font_size", 19)
	hbox.add_child(_history_banner_label)

	var exit_btn := Button.new()
	exit_btn.name = "HistoryExitButton"
	exit_btn.text = "Return to Live Game  (Esc)"
	exit_btn.size_flags_vertical = Control.SIZE_SHRINK_CENTER
	exit_btn.pressed.connect(_exit_history_view)
	hbox.add_child(exit_btn)

func _update_history_banner(description: String) -> void:
	if _history_banner_label == null or not is_instance_valid(_history_banner_label):
		return
	var desc := description.strip_edges()
	_history_banner_label.clear()
	if desc == "":
		_history_banner_label.append_text("[b][color=#E8C477]🕑 Viewing a past step[/color][/b]  [color=#B0B8C0]— the board below is read-only.[/color]")
	else:
		_history_banner_label.append_text("[b][color=#E8C477]🕑 Viewing:[/color][/b] [color=#DCE3EC]%s[/color]  [color=#8892A0]— read-only[/color]" % desc)

func _history_refresh_visuals() -> void:
	"""Rebuild the board tokens from the (historical) GameState.state. Deliberately
	minimal: it recreates unit tokens and updates score/round labels only. It does
	NOT rebuild phase controllers or run any phase logic — this is a passive view."""
	# Guard against overlapping runs (same duplicate-token hazard as
	# _recreate_unit_visuals): two log-card clicks landing within one frame would
	# each rebuild the full token set after the await below. Dropping the second
	# call is safe — this run reads GameState fresh AFTER the await, so it already
	# renders the step of the latest click.
	if _history_refresh_running:
		return
	_history_refresh_running = true
	# Clear existing tokens
	for child in token_layer.get_children():
		child.queue_free()
	await get_tree().process_frame
	if not _history_view_active:
		_history_refresh_running = false
		return  # exited while we were awaiting

	var units = GameState.state.get("units", {})
	for unit_id in units:
		var unit = units[unit_id]
		if unit.get("embarked_in", null) != null:
			continue
		var status = unit.get("status", 0)
		if status >= GameStateData.UnitStatus.DEPLOYED and status != GameStateData.UnitStatus.IN_RESERVES:
			var models = unit.get("models", [])
			for i in range(models.size()):
				var model = models[i]
				var pos = model.get("position")
				if pos != null and model.get("alive", true):
					var token = _create_token_visual(unit_id, model)
					if token:
						token_layer.add_child(token)
						var final_pos: Vector2
						if pos is Dictionary:
							final_pos = Vector2(pos.x, pos.y)
						else:
							final_pos = pos
						token.position = final_pos

	# Refresh score / CP / round read-outs so the HUD matches the historical state.
	if has_method("_update_score_display"):
		_update_score_display()
	if has_method("_update_round_indicator"):
		_update_round_indicator()
	if active_player_badge:
		active_player_badge.text = "P%d" % GameState.get_active_player()
	_history_refresh_running = false

func _exit_history_view() -> void:
	if not _history_view_active:
		return
	print("Main: Exiting history view — restoring live game")
	DebugLogger.info("Main: Exiting history view", {})

	# Restore the live state reference (never mutated while viewing history).
	if not _history_live_state.is_empty():
		GameState.state = _history_live_state
	_history_live_state = {}
	_history_view_active = false

	# Drop the log selection highlight.
	if game_log_panel and is_instance_valid(game_log_panel) and game_log_panel.has_method("clear_active_history"):
		game_log_panel.clear_active_history()

	# Remove the overlay and restore the log panel's normal z + tree position
	# (it was moved after the overlay so it could receive clicks — see
	# _enter_history_view_mode; leaving it last would draw it above dialogs).
	if _history_overlay and is_instance_valid(_history_overlay):
		_history_overlay.queue_free()
	_history_overlay = null
	_history_banner_label = null
	if game_log_panel and is_instance_valid(game_log_panel):
		game_log_panel.z_index = UI_PANEL_Z
		if _history_saved_log_panel_index >= 0 and game_log_panel.get_parent() == self:
			move_child(game_log_panel, mini(_history_saved_log_panel_index, get_child_count() - 1))
	_history_saved_log_panel_index = -1

	# Rebuild the live board and re-run normal UI refresh.
	_recreate_unit_visuals()
	refresh_unit_list()
	update_ui()

	# Resume AI + autosave + controller input.
	var ai_player = get_node_or_null("/root/AIPlayer")
	if ai_player:
		ai_player.enabled = _history_saved_ai_enabled
	if SaveLoadManager and SaveLoadManager.has_method("enable_autosave"):
		SaveLoadManager.enable_autosave()
	_set_controllers_input_enabled(true)

func is_history_view_active() -> bool:
	return _history_view_active

# ============================================================================
# Replay Mode
# ============================================================================

func _start_replay_recording_if_needed() -> void:
	"""Start replay recording. Every game records in memory so the player can click
	a game-log entry to see the board as it was at that step. AI-vs-AI games also
	persist the recording to disk (so they show up in the menu's replay browser)."""
	if not ReplayManager:
		return

	# A multiplayer CLIENT must not record — the host is the source of truth and
	# already records. Recording locally would fight the network state sync.
	var nm = get_node_or_null("/root/NetworkManager")
	if nm and nm.is_networked() and not nm.is_host():
		print("Main: Replay recording skipped (multiplayer client)")
		return

	# Small delay to ensure all initialization is complete
	await get_tree().create_timer(0.2).timeout
	var persist := ReplayManager.should_auto_record()  # AI vs AI → also write files
	ReplayManager.start_recording(persist)
	print("Main: Replay recording started (persist_to_disk=%s)" % persist)

func _initialize_replay_mode() -> void:
	"""Initialize the Main scene in replay mode - streamlined, no game logic."""
	print("Main: Initializing replay mode...")

	# Initialize view
	view_zoom = 0.3
	view_offset = Vector2.ZERO
	update_view_transform()

	# Setup board visuals (terrain, deployment zones, objectives)
	board_view.queue_redraw()
	setup_deployment_zones()
	_setup_objectives()
	_restructure_ui_layout()
	_fix_hud_layout()
	_setup_terrain()

	# Hide normal game UI elements that aren't needed in replay
	if phase_action_button:
		phase_action_button.visible = false
	if undo_button:
		undo_button.visible = false
	if reset_button:
		reset_button.visible = false
	if confirm_button:
		confirm_button.visible = false

	# Create unit visuals from initial state
	_recreate_unit_visuals()

	# Wait for visuals to render
	await get_tree().process_frame

	# Create and setup the ReplayUI controller
	var ReplayUIScript = preload("res://scripts/ReplayUI.gd")
	replay_ui = Node.new()
	replay_ui.set_script(ReplayUIScript)
	replay_ui.name = "ReplayUI"
	add_child(replay_ui)
	replay_ui.setup(self)

	# Connect to ReplayManager signals for visual refresh during auto-play
	if ReplayManager:
		ReplayManager.replay_event_applied.connect(_on_replay_event_applied)

	# Update the top HUD to show replay info
	var meta = ReplayManager.get_replay_metadata() if ReplayManager else {}
	var p1_faction = meta.get("player1_faction", "Player 1")
	var p2_faction = meta.get("player2_faction", "Player 2")
	if phase_label:
		phase_label.text = "REPLAY: %s vs %s" % [p1_faction, p2_faction]
	if status_label:
		status_label.text = "Use Space to play/pause, Arrow keys to step"

	# Setup Game Event Log panel (useful for replay too)
	_setup_game_log_panel()
	# P3-117: Setup Dice Roll History panel
	_setup_dice_history_panel()
	_apply_white_dwarf_theme()

	# Ensure all UI panels render above board elements in replay mode too
	_ensure_ui_panels_on_top()

	print("Main: Replay mode initialization complete")

func _on_replay_event_applied(event: Dictionary) -> void:
	"""Called when a replay event is applied - refresh visuals to match state."""
	_replay_refresh_visuals()

	# Also add the event description to the game log
	var description = event.get("description", "")
	var event_type = event.get("type", "")
	if description != "":
		var entry_type = "info"
		if event_type == "phase_change":
			entry_type = "phase_header"
		elif event_type == "player_note":
			# A note the player typed during the recorded game — re-shown as the
			# same note card it was live. add_entry (not add_player_note) so
			# playback does not re-record it into the current recording.
			entry_type = "player_note"
		elif event.get("active_player", 0) == 1:
			entry_type = "p1_action"
		elif event.get("active_player", 0) == 2:
			entry_type = "p2_action"
		if GameEventLog:
			GameEventLog.add_entry(description, entry_type)

var _replay_refresh_pending: bool = false

func _replay_refresh_visuals() -> void:
	"""Recreate all unit token visuals from current GameState.
	Called by ReplayUI after each step/jump.
	Uses a guard to prevent re-entrant refreshes during rapid auto-play."""
	if _replay_refresh_pending:
		return
	_replay_refresh_pending = true

	# Clear existing tokens
	for child in token_layer.get_children():
		child.queue_free()

	# Wait a frame for queue_free to process
	await get_tree().process_frame

	# Recreate tokens for all deployed/active units
	var units = GameState.state.get("units", {})
	for unit_id in units:
		var unit = units[unit_id]

		# Skip embarked units
		if unit.get("embarked_in", null) != null:
			continue

		var status = unit.get("status", 0)
		if status >= GameStateData.UnitStatus.DEPLOYED:
			var models = unit.get("models", [])
			for i in range(models.size()):
				var model = models[i]
				var pos = model.get("position")
				if pos != null and model.get("alive", true):
					var token = _create_token_visual(unit_id, model)
					if token:
						token_layer.add_child(token)
						var final_pos: Vector2
						if pos is Dictionary:
							final_pos = Vector2(pos.x, pos.y)
						else:
							final_pos = pos
						token.position = final_pos

	# Update HUD elements
	refresh_unit_list()
	update_ui()

	# Update phase label from GameState
	var phase = GameState.get_current_phase()
	if active_player_badge:
		active_player_badge.text = "P%d" % GameState.get_active_player()

	_replay_refresh_pending = false


# T-049: animate opponent / state-synced model moves so the token doesn't
# teleport. Active-player drags use staged path visuals already; this is the
# fallback when GameState says the model has moved (multiplayer / AI / save
# load) and the token is being snapped to the new spot.
const T049_TWEEN_DURATION_S: float = 0.25
const T049_TWEEN_MAX_DURATION_S: float = 0.6


func _tween_token_to(token: Node2D, target_pos: Vector2) -> void:
	if token == null or not is_instance_valid(token):
		return
	var distance = token.position.distance_to(target_pos)
	if distance < 1.0:
		token.position = target_pos
		return
	# Scale duration with distance, capped, so a 30" charge doesn't take seconds.
	var dur = clampf(T049_TWEEN_DURATION_S + distance * 0.0005, T049_TWEEN_DURATION_S, T049_TWEEN_MAX_DURATION_S)
	var tween = token.create_tween()
	tween.set_trans(Tween.TRANS_QUAD)
	tween.set_ease(Tween.EASE_IN_OUT)
	tween.tween_property(token, "position", target_pos, dur)

# T-091: Spawn an AIMovementPathVisual showing each model's pre→post path.
# Called BEFORE update_unit_visuals so token.position still reflects the old pos.
func _show_ai_movement_paths(unit_id: String, owner_player: int) -> void:
	var unit = GameState.get_unit(unit_id)
	if unit.is_empty():
		return
	var paths: Array = []
	var token_layer_node: Node2D = $BoardRoot/TokenLayer
	if token_layer_node == null:
		return
	for model in unit.get("models", []):
		var model_id = model.get("id", "")
		var new_pos_data = model.get("position")
		if new_pos_data == null:
			continue
		var new_pos: Vector2
		if new_pos_data is Dictionary:
			new_pos = Vector2(new_pos_data.get("x", 0), new_pos_data.get("y", 0))
		else:
			new_pos = new_pos_data
		var token_for_model: Node2D = null
		for child in token_layer_node.get_children():
			if child.has_meta("unit_id") and child.has_meta("model_id"):
				if child.get_meta("unit_id") == unit_id and child.get_meta("model_id") == model_id:
					token_for_model = child
					break
		if token_for_model == null:
			continue
		var from_pos = token_for_model.position
		if from_pos.distance_to(new_pos) < 1.0:
			continue
		paths.append({"from": from_pos, "to": new_pos})
	if paths.is_empty():
		return
	var AIMovementPathVisualScript = preload("res://scripts/AIMovementPathVisual.gd")
	var visual = AIMovementPathVisualScript.new()
	visual.name = "AIMovementPathVisual_%s_%d" % [unit_id, Time.get_ticks_msec()]
	$BoardRoot.add_child(visual)
	visual.show_paths(paths, owner_player)


# --- Visual Style Toggle (Key 8) ---

func _toggle_visual_style() -> void:
	if not SettingsService:
		return
	var current = SettingsService.unit_visual_style
	if current == "letter":
		SettingsService.set_unit_visual_style_setting("enhanced")
	else:
		SettingsService.set_unit_visual_style_setting("letter")

	# Force redraw of all tokens
	_force_redraw_all_tokens()

	# Show a toast notification
	var new_style = SettingsService.unit_visual_style
	if ToastManager and ToastManager.has_method("show_toast"):
		var msg = "STYLE: %s [8]" % new_style.to_upper()
		ToastManager.show_toast(msg)
	print("Main: Visual style toggled to %s" % new_style)


# ============================================================================
# Reserves UI (three tiers — see scripts/ReservesData.gd for the shared model)
#   1. ReservesBadge — always-on counts in the top bar.
#   2. ReservesTray  — off-board "second table" rails flanking the board.
#   3. ReservesPanel — full detail overlay, and the arrival launcher.
# Before this, a unit in Reserves was visible only in the active player's
# Movement-phase unit list; the opponent's reserves were not shown anywhere.
# ============================================================================
# Loaded by path, not by global class name. A freshly-added class_name is not
# in the running process's global class list until the project is re-imported,
# and Main.gd is re-parsed on every change_scene into Main.tscn — resolving
# these by name made the whole scene fail to load from a clean checkout.
# _install_design_guidelines_overlays() preloads its overlays for the same reason.
const _ReservesTrayScript = preload("res://scripts/ReservesTray.gd")
const _ReservesBadgeScript = preload("res://scripts/ReservesBadge.gd")
const _ReservesPanelScript = preload("res://scripts/ReservesPanel.gd")

var _reserves_panel = null

func _setup_reserves_ui() -> void:
	var tray = _ReservesTrayScript.new()
	add_child(tray)
	tray.z_index = UI_PANEL_Z

	var hud_container = get_node_or_null("HUD_Bottom/HBoxContainer")
	if hud_container != null and not hud_container.has_node("ReservesBadge"):
		var badge = _ReservesBadgeScript.new()
		hud_container.add_child(badge)
		# Sit next to the other top-bar toggles rather than at the far end.
		var roster_btn = hud_container.get_node_or_null("RosterToggle")
		if roster_btn != null:
			hud_container.move_child(badge, roster_btn.get_index() + 1)
		badge.badge_pressed.connect(toggle_reserves_panel)
		badge.tray_toggle_requested.connect(toggle_reserves_tray)

	print("Main: Reserves UI installed (badge + tray + panel)")


func toggle_reserves_tray() -> void:
	var tray = get_node_or_null("ReservesTray")
	if tray != null and tray.has_method("toggle_visible"):
		tray.toggle_visible()
		ToastManager.show_toast("Off-board reserves tray %s" % ("shown" if tray.enabled else "hidden"))


func toggle_reserves_panel() -> void:
	if _reserves_panel and is_instance_valid(_reserves_panel):
		_reserves_panel.queue_free()
		_reserves_panel = null
		return

	_reserves_panel = _ReservesPanelScript.new()
	add_child(_reserves_panel)
	_reserves_panel.z_index = UI_OVERLAY_Z
	_reserves_panel.panel_closed.connect(_on_reserves_panel_closed)
	print("Main: Reserves panel opened")


func _on_reserves_panel_closed() -> void:
	_reserves_panel = null


# Force the reserves tiers to re-read GameState. They already refresh off
# PhaseManager's phase/action/round signals, but placement flips a unit's
# status directly via apply_state_changes (IN_RESERVES → DEPLOYING and back
# on cancel), which is not an action and so emits nothing.
func refresh_reserves_ui() -> void:
	var tray = get_node_or_null("ReservesTray")
	if tray != null and tray.has_method("refresh"):
		tray.refresh()
	var badge = get_node_or_null("HUD_Bottom/HBoxContainer/ReservesBadge")
	if badge != null and badge.has_method("refresh"):
		badge.refresh()
	if _reserves_panel and is_instance_valid(_reserves_panel):
		_reserves_panel.refresh()


var _army_panel: ArmyPanel = null

func _toggle_army_panel() -> void:
	if _army_panel and is_instance_valid(_army_panel):
		_army_panel.queue_free()
		_army_panel = null
		return

	_army_panel = ArmyPanel.new()
	add_child(_army_panel)
	_army_panel.z_index = UI_OVERLAY_Z
	_army_panel.panel_closed.connect(_on_army_panel_closed)
	_army_panel.unit_visual_changed.connect(_on_army_panel_visual_changed)
	print("Main: Army panel opened")


func _setup_board_border() -> void:
	var board_root = get_node_or_null("BoardRoot")
	if not board_root:
		return
	var board_w = SettingsService.get_board_width_px()
	var board_h = SettingsService.get_board_height_px()
	var gold = Color(WhiteDwarfTheme.WH_GOLD, 0.35)
	var gold_dim = Color(WhiteDwarfTheme.WH_GOLD, 0.15)
	var corner_size: float = 40.0
	var border_width: float = 2.0

	var border_node = Node2D.new()
	border_node.name = "BoardBorder"
	border_node.z_index = 0

	# Outer border lines
	var top_line = Line2D.new()
	top_line.width = border_width
	top_line.default_color = gold
	top_line.add_point(Vector2(0, 0))
	top_line.add_point(Vector2(board_w, 0))
	border_node.add_child(top_line)

	var bottom_line = Line2D.new()
	bottom_line.width = border_width
	bottom_line.default_color = gold
	bottom_line.add_point(Vector2(0, board_h))
	bottom_line.add_point(Vector2(board_w, board_h))
	border_node.add_child(bottom_line)

	var left_line = Line2D.new()
	left_line.width = border_width
	left_line.default_color = gold
	left_line.add_point(Vector2(0, 0))
	left_line.add_point(Vector2(0, board_h))
	border_node.add_child(left_line)

	var right_line = Line2D.new()
	right_line.width = border_width
	right_line.default_color = gold
	right_line.add_point(Vector2(board_w, 0))
	right_line.add_point(Vector2(board_w, board_h))
	border_node.add_child(right_line)

	# Corner ornaments — L-shaped brackets
	var corners = [
		[Vector2(0, 0), Vector2(1, 1)],
		[Vector2(board_w, 0), Vector2(-1, 1)],
		[Vector2(0, board_h), Vector2(1, -1)],
		[Vector2(board_w, board_h), Vector2(-1, -1)],
	]
	for corner in corners:
		var origin: Vector2 = corner[0]
		var dir: Vector2 = corner[1]
		var bracket_h = Line2D.new()
		bracket_h.width = 3.0
		bracket_h.default_color = Color(WhiteDwarfTheme.WH_GOLD, 0.6)
		bracket_h.add_point(origin)
		bracket_h.add_point(origin + Vector2(corner_size * dir.x, 0))
		border_node.add_child(bracket_h)
		var bracket_v = Line2D.new()
		bracket_v.width = 3.0
		bracket_v.default_color = Color(WhiteDwarfTheme.WH_GOLD, 0.6)
		bracket_v.add_point(origin)
		bracket_v.add_point(origin + Vector2(0, corner_size * dir.y))
		border_node.add_child(bracket_v)
		# Inner decorative line
		var inner_h = Line2D.new()
		inner_h.width = 1.0
		inner_h.default_color = gold_dim
		inner_h.add_point(origin + Vector2(6 * dir.x, 6 * dir.y))
		inner_h.add_point(origin + Vector2((corner_size - 6) * dir.x, 6 * dir.y))
		border_node.add_child(inner_h)
		var inner_v = Line2D.new()
		inner_v.width = 1.0
		inner_v.default_color = gold_dim
		inner_v.add_point(origin + Vector2(6 * dir.x, 6 * dir.y))
		inner_v.add_point(origin + Vector2(6 * dir.x, (corner_size - 6) * dir.y))
		border_node.add_child(inner_v)

	# Midpoint tick marks on each edge
	var mid_mark_size: float = 12.0
	var mid_marks = [
		[Vector2(board_w / 2.0, 0), Vector2(0, 1)],
		[Vector2(board_w / 2.0, board_h), Vector2(0, -1)],
		[Vector2(0, board_h / 2.0), Vector2(1, 0)],
		[Vector2(board_w, board_h / 2.0), Vector2(-1, 0)],
	]
	for mark in mid_marks:
		var origin: Vector2 = mark[0]
		var dir: Vector2 = mark[1]
		var tick = Line2D.new()
		tick.width = 2.0
		tick.default_color = Color(WhiteDwarfTheme.WH_GOLD, 0.45)
		tick.add_point(origin)
		tick.add_point(origin + dir * mid_mark_size)
		border_node.add_child(tick)

	board_root.add_child(border_node)
	print("Main: Gothic board border ornaments added")

var _status_dot_cache: Dictionary = {}

func _get_status_dot(color: Color, size: int = 12) -> ImageTexture:
	var key = "%s_%d" % [color.to_html(), size]
	if _status_dot_cache.has(key):
		return _status_dot_cache[key]
	var img = Image.create(size, size, false, Image.FORMAT_RGBA8)
	var center = Vector2(size / 2.0, size / 2.0)
	var radius = size / 2.0 - 1.0
	for x in range(size):
		for y in range(size):
			var dist = Vector2(x, y).distance_to(center)
			if dist <= radius:
				var alpha = clampf(1.0 - (dist - radius + 1.0), 0.0, 1.0) if dist > radius - 1.0 else 1.0
				img.set_pixel(x, y, Color(color.r, color.g, color.b, color.a * alpha))
			else:
				img.set_pixel(x, y, Color(0, 0, 0, 0))
	var tex = ImageTexture.create_from_image(img)
	_status_dot_cache[key] = tex
	return tex

func _get_unit_health_color(unit_data: Dictionary) -> Color:
	var models = unit_data.get("models", [])
	if models.is_empty():
		return Color(0.5, 0.5, 0.5)
	var total_max = 0
	var total_current = 0
	for model in models:
		var max_w = model.get("max_wounds", model.get("wounds", 1))
		var cur_w = model.get("wounds", max_w)
		total_max += max_w
		total_current += cur_w
	if total_max == 0:
		return Color(0.5, 0.5, 0.5)
	var ratio = float(total_current) / float(total_max)
	if ratio >= 0.99:
		return Color(0.3, 0.85, 0.3)  # green - full health
	elif ratio >= 0.5:
		return Color(0.95, 0.75, 0.1)  # yellow - damaged
	else:
		return Color(0.9, 0.2, 0.15)  # red - critical

func _get_unit_wound_summary(unit_data: Dictionary) -> String:
	var models = unit_data.get("models", [])
	if models.is_empty():
		return ""
	var total_max = 0
	var total_current = 0
	var alive_count = 0
	for model in models:
		var max_w = model.get("max_wounds", model.get("wounds", 1))
		var cur_w = model.get("wounds", max_w)
		total_max += max_w
		total_current += cur_w
		if cur_w > 0:
			alive_count += 1
	if total_current >= total_max:
		return ""
	return " [%d/%dW]" % [total_current, total_max]

# Aura range rings for characters with aura abilities
func _setup_aura_rings_layer() -> void:
	var board_root_node = get_node_or_null("BoardRoot")
	if board_root_node == null:
		return
	_aura_rings_layer = Node2D.new()
	_aura_rings_layer.name = "AuraRingsLayer"
	_aura_rings_layer.z_index = 1
	_aura_rings_layer.visible = false
	board_root_node.add_child(_aura_rings_layer)
	print("Main: Aura rings layer created")

func _toggle_aura_rings() -> void:
	_aura_rings_visible = not _aura_rings_visible
	if _aura_rings_visible:
		_refresh_aura_rings()
		if _aura_rings_layer:
			_aura_rings_layer.visible = true
		print("Main: Aura rings shown (A)")
	else:
		if _aura_rings_layer:
			_aura_rings_layer.visible = false
		print("Main: Aura rings hidden (A)")

func _refresh_aura_rings() -> void:
	if not _aura_rings_layer:
		return
	for child in _aura_rings_layer.get_children():
		child.queue_free()

	# Scan both players' units for aura abilities
	for player in [1, 2]:
		var units = GameState.get_units_for_player(player)
		for unit_id in units:
			var unit = units[unit_id]
			var meta = unit.get("meta", {})
			var abilities = meta.get("abilities", [])

			# Collect aura abilities: check each ability's name against ABILITY_EFFECTS
			# and also detect "(Aura)" in the name as a fallback
			var aura_abilities: Array = []  # [{name, range}]
			for ability in abilities:
				var aname = ""
				if ability is Dictionary:
					aname = ability.get("name", "")
				elif ability is String:
					aname = ability
				if aname == "" or aname == "Core":
					continue

				var effect = UnitAbilityManager.get_ability_effect_definition(aname)
				if not effect.is_empty():
					var aura_range = effect.get("aura_range", 0.0)
					if aura_range > 0.0:
						aura_abilities.append({"name": aname, "range": aura_range})
						continue

				# Fallback: detect "(Aura)" in name
				if "(Aura)" in aname:
					aura_abilities.append({"name": aname, "range": 6.0})

			for aura in aura_abilities:
				var ability_name = aura.name
				var aura_range = aura.range

				var anchor_pos = Vector2.ZERO
				for model in unit.get("models", []):
					if model.get("alive", true) or model.get("wounds", 1) > 0:
						var pos = model.get("position")
						if pos is Dictionary:
							anchor_pos = Vector2(pos.get("x", 0), pos.get("y", 0))
						elif pos is Vector2:
							anchor_pos = pos
						if anchor_pos != Vector2.ZERO:
							break

				if anchor_pos == Vector2.ZERO:
					continue

				var range_px = Measurement.inches_to_px(aura_range)
				var faction_color = FactionPalettes.get_player_color(player)
				var circle = preload("res://scripts/RangeCircle.gd").new()
				circle.position = anchor_pos
				circle.setup(range_px, ability_name, Color(faction_color.r, faction_color.g, faction_color.b, 0.5), true)
				circle.pulse_enabled = true
				_aura_rings_layer.add_child(circle)

	print("Main: Refreshed aura rings — %d children" % _aura_rings_layer.get_child_count())

# T-109: Grid overlay (1" tactical grid lines on the board)
var _grid_overlay: Node2D = null

func _toggle_grid_overlay() -> void:
	if _grid_overlay and is_instance_valid(_grid_overlay):
		_grid_overlay.queue_free()
		_grid_overlay = null
		print("Main: Grid overlay hidden")
		return
	var board_root_node: Node2D = $BoardRoot
	if board_root_node == null:
		return
	_grid_overlay = Node2D.new()
	_grid_overlay.name = "GridOverlay"
	_grid_overlay.set_script(GDScript.new())
	_grid_overlay.z_index = 1
	# Build grid lines as Line2D children covering a 60"x44" board
	var INCH_PX: float = Measurement.inches_to_px(1.0) if Measurement else 40.0
	var board_w_inches: int = 60
	var board_h_inches: int = 44
	var line_color := Color(1.0, 1.0, 1.0, 0.18)
	var major_color := Color(1.0, 1.0, 1.0, 0.32)
	for x in range(0, board_w_inches + 1):
		var line := Line2D.new()
		line.width = 4.0 if (x % 6 == 0) else 1.5
		line.default_color = major_color if (x % 6 == 0) else line_color
		line.add_point(Vector2(float(x) * INCH_PX, 0))
		line.add_point(Vector2(float(x) * INCH_PX, float(board_h_inches) * INCH_PX))
		_grid_overlay.add_child(line)
	for y in range(0, board_h_inches + 1):
		var line := Line2D.new()
		line.width = 4.0 if (y % 6 == 0) else 1.5
		line.default_color = major_color if (y % 6 == 0) else line_color
		line.add_point(Vector2(0, float(y) * INCH_PX))
		line.add_point(Vector2(float(board_w_inches) * INCH_PX, float(y) * INCH_PX))
		_grid_overlay.add_child(line)
	# Edge ruler markings every 6 inches
	var ruler_font = FactionPalettes.FONT_RAJDHANI_SEMIBOLD if FactionPalettes else ThemeDB.fallback_font
	var ruler_color = Color(1.0, 0.9, 0.5, 0.45)
	for x in range(0, board_w_inches + 1, 6):
		var tick_lbl = Label.new()
		tick_lbl.text = "%d\"" % x
		tick_lbl.add_theme_font_override("font", ruler_font)
		tick_lbl.add_theme_font_size_override("font_size", 16)
		tick_lbl.add_theme_color_override("font_color", ruler_color)
		tick_lbl.position = Vector2(float(x) * INCH_PX + 2, 2)
		_grid_overlay.add_child(tick_lbl)
	for y in range(6, board_h_inches + 1, 6):
		var tick_lbl = Label.new()
		tick_lbl.text = "%d\"" % y
		tick_lbl.add_theme_font_override("font", ruler_font)
		tick_lbl.add_theme_font_size_override("font_size", 16)
		tick_lbl.add_theme_color_override("font_color", ruler_color)
		tick_lbl.position = Vector2(2, float(y) * INCH_PX + 2)
		_grid_overlay.add_child(tick_lbl)
	board_root_node.add_child(_grid_overlay)
	print("Main: Grid overlay shown (1\" lines, 6\" majors, edge rulers)")


# T-095/T-110: Hotkey help overlay — listed shortcuts for the current build
var _hotkey_help_overlay: PanelContainer = null

# T-099: VP timeline — chronological log of every VP scoring event
# Each entry: { round: int, player: int, points: int, reason: String }
var _vp_timeline_history: Array = []
var _vp_timeline_panel: PanelContainer = null
var _vp_timeline_list: VBoxContainer = null

# Free-text notes the player adds to the game log.
#
# This replaces the old T-102 chat / feed pop-up, which floated over the
# bottom-left of the board (on top of the game log), grabbed keyboard focus the
# moment it opened, and dropped everything typed into it the moment it closed.
# Worse, it soft-locked the game: with its LineEdit focused, the phase
# controllers skip their keyboard handling (they bail when a text input has
# focus), so Escape — which Main defers to ShootingController while a shooter is
# active — reached nobody, and the panel's own toggle key just typed a letter
# into the box.
#
# Notes now go into the game log itself via the box at the bottom of the log
# panel: they persist, they are filterable, they are recorded into the replay,
# and in a networked game both players see the same line.
var _log_note_signal_connected: bool = false

func _ensure_log_note_signal_connected() -> void:
	if _log_note_signal_connected:
		return
	if NetworkManager and NetworkManager.has_signal("log_note_received"):
		if not NetworkManager.log_note_received.is_connected(_on_log_note_received):
			NetworkManager.log_note_received.connect(_on_log_note_received)
		_log_note_signal_connected = true

func _on_log_note_submitted(text: String) -> void:
	"""The local player pressed Enter in the game log's note box."""
	if text.strip_edges() == "":
		return
	if NetworkManager and NetworkManager.has_method("send_log_note"):
		# Echoes locally and broadcasts; _on_log_note_received does the logging for
		# both ends, so the note is written exactly once here.
		_ensure_log_note_signal_connected()
		NetworkManager.send_log_note(text)
	else:
		_on_log_note_received(1, text)

func _on_log_note_received(sender_player: int, text: String) -> void:
	"""A note from either player (local echo or remote peer) → the game log."""
	if GameEventLog:
		GameEventLog.add_player_note(sender_player, text)
	print("Main: Game log note from P%d: %s" % [sender_player, text])


# T-103: Weapon range comparison panel.
# Lists every distinct ranged weapon across both players' alive units, sorted by
# range (longest first). Helps players plan engagement bands at a glance.
var _weapon_range_panel: PanelContainer = null

func _toggle_weapon_range_comparison_panel() -> void:
	if _weapon_range_panel and is_instance_valid(_weapon_range_panel):
		_weapon_range_panel.queue_free()
		_weapon_range_panel = null
		print("Main: Weapon range comparison panel closed")
		return
	_weapon_range_panel = PanelContainer.new()
	_weapon_range_panel.name = "WeaponRangePanel"
	_weapon_range_panel.anchor_left = 1.0
	_weapon_range_panel.anchor_top = 0.15
	_weapon_range_panel.anchor_right = 1.0
	_weapon_range_panel.anchor_bottom = 0.85
	_weapon_range_panel.offset_left = -380
	_weapon_range_panel.offset_right = -20
	var vbox := VBoxContainer.new()
	_weapon_range_panel.add_child(vbox)
	var title := Label.new()
	title.text = "Weapon Range Comparison"
	title.add_theme_font_size_override("font_size", 20)
	title.horizontal_alignment = HORIZONTAL_ALIGNMENT_CENTER
	vbox.add_child(title)
	var _gsep7 = ColorRect.new()
	_gsep7.custom_minimum_size = Vector2(0, 2)
	_gsep7.color = Color(WhiteDwarfTheme.WH_GOLD.r, WhiteDwarfTheme.WH_GOLD.g, WhiteDwarfTheme.WH_GOLD.b, 0.4)
	_gsep7.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	vbox.add_child(_gsep7)
	var hdr := HBoxContainer.new()
	for col in [["Range", 60], ["Weapon", 180], ["Owner", 50]]:
		var l := Label.new()
		l.text = str(col[0])
		l.custom_minimum_size = Vector2(int(col[1]), 0)
		l.add_theme_font_size_override("font_size", 16)
		l.add_theme_color_override("font_color", Color(1.0, 0.85, 0.3))
		hdr.add_child(l)
	vbox.add_child(hdr)
	var scroll := ScrollContainer.new()
	scroll.size_flags_vertical = Control.SIZE_EXPAND_FILL
	scroll.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	vbox.add_child(scroll)
	var list := VBoxContainer.new()
	list.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	scroll.add_child(list)
	# Aggregate weapons across all alive units, both players
	# Each row: { range_in: int, name: String, owner: int, count: int }
	var rows: Array = []
	var seen: Dictionary = {}  # key "owner|name|range" -> row idx
	if GameState:
		var units = GameState.state.get("units", {})
		for uid in units.keys():
			var u = units[uid]
			# Skip units with no alive models
			var alive_count = 0
			for m in u.get("models", []):
				if m.get("alive", true):
					alive_count += 1
			if alive_count == 0:
				continue
			var owner = int(u.get("owner", 1))
			# Pull weapon profiles from meta or directly from unit
			var unit_meta = u.get("meta", {})
			var weapons = unit_meta.get("weapons", [])
			if weapons.is_empty():
				weapons = u.get("weapons", [])
			for w in weapons:
				var range_str := str(w.get("range", "-"))
				if range_str == "-" or range_str.to_lower() == "melee":
					continue
				var range_in := int(range_str.replace("\"", "").strip_edges())
				if range_in <= 0:
					continue
				var w_name := str(w.get("name", "?"))
				var key = "%d|%s|%d" % [owner, w_name, range_in]
				if seen.has(key):
					rows[seen[key]]["count"] += alive_count
				else:
					seen[key] = rows.size()
					rows.append({
						"range_in": range_in,
						"name": w_name,
						"owner": owner,
						"count": alive_count,
					})
	# Sort by range descending
	rows.sort_custom(func(a, b): return int(a.get("range_in", 0)) > int(b.get("range_in", 0)))
	if rows.is_empty():
		var empty := Label.new()
		empty.text = "(no ranged weapons in play)"
		empty.modulate = Color(1, 1, 1, 0.55)
		list.add_child(empty)
	else:
		for row in rows:
			var hb := HBoxContainer.new()
			var rng_l := Label.new()
			rng_l.text = "%d\"" % int(row.range_in)
			rng_l.custom_minimum_size = Vector2(60, 0)
			rng_l.add_theme_font_size_override("font_size", 16)
			hb.add_child(rng_l)
			var name_l := Label.new()
			name_l.text = "%s ×%d" % [row.name, int(row.count)]
			name_l.custom_minimum_size = Vector2(180, 0)
			name_l.add_theme_font_size_override("font_size", 16)
			name_l.autowrap_mode = TextServer.AUTOWRAP_WORD_SMART
			hb.add_child(name_l)
			var own_l := Label.new()
			own_l.text = "P%d" % int(row.owner)
			own_l.add_theme_font_size_override("font_size", 16)
			if int(row.owner) == 1:
				own_l.add_theme_color_override("font_color", Color(0.4, 0.6, 1.0))
			else:
				own_l.add_theme_color_override("font_color", Color(1.0, 0.4, 0.4))
			hb.add_child(own_l)
			list.add_child(hb)
	var hint := Label.new()
	# The panel is toggled by whatever key is bound to weapon_range_panel (unbound
	# by default — assign one in Settings). Reflect the live binding instead of a
	# hardcoded "W", which no longer opens/closes this panel.
	var _wrp_key := KeybindingManager.get_primary_key_display("weapon_range_panel") if KeybindingManager else "W"
	if _wrp_key == "None" or _wrp_key == "":
		hint.text = "Bind a key in Settings › Keybindings to toggle this panel"
	else:
		hint.text = "Press %s to close" % _wrp_key
	hint.add_theme_font_size_override("font_size", 16)
	hint.horizontal_alignment = HORIZONTAL_ALIGNMENT_CENTER
	hint.modulate = Color(1, 1, 1, 0.6)
	vbox.add_child(hint)
	add_child(_weapon_range_panel)
	_weapon_range_panel.z_index = UI_OVERLAY_Z
	print("Main: Weapon range comparison panel opened (%d weapons)" % rows.size())

func _record_vp_timeline_entry(player: int, points: int, reason: String) -> void:
	var battle_round = GameState.get_battle_round() if GameState else 0
	_vp_timeline_history.append({
		"round": battle_round,
		"player": player,
		"points": points,
		"reason": reason,
	})
	# Cap history at 200 entries to bound memory
	if _vp_timeline_history.size() > 200:
		_vp_timeline_history = _vp_timeline_history.slice(-200)
	# Refresh panel if visible
	if _vp_timeline_panel and is_instance_valid(_vp_timeline_panel) and _vp_timeline_panel.visible:
		_refresh_vp_timeline_panel()

func _toggle_vp_timeline_panel() -> void:
	if _vp_timeline_panel and is_instance_valid(_vp_timeline_panel):
		_vp_timeline_panel.queue_free()
		_vp_timeline_panel = null
		_vp_timeline_list = null
		print("Main: VP timeline panel closed")
		return
	_vp_timeline_panel = PanelContainer.new()
	_vp_timeline_panel.name = "VPTimelinePanel"
	_vp_timeline_panel.anchor_left = 1.0
	_vp_timeline_panel.anchor_top = 0.15
	_vp_timeline_panel.anchor_right = 1.0
	_vp_timeline_panel.anchor_bottom = 0.85
	_vp_timeline_panel.offset_left = -340
	_vp_timeline_panel.offset_right = -20
	var vbox := VBoxContainer.new()
	_vp_timeline_panel.add_child(vbox)
	var title := Label.new()
	title.text = "VP Timeline"
	title.add_theme_font_size_override("font_size", 21)
	title.horizontal_alignment = HORIZONTAL_ALIGNMENT_CENTER
	vbox.add_child(title)
	var _gsep8 = ColorRect.new()
	_gsep8.custom_minimum_size = Vector2(0, 2)
	_gsep8.color = Color(WhiteDwarfTheme.WH_GOLD.r, WhiteDwarfTheme.WH_GOLD.g, WhiteDwarfTheme.WH_GOLD.b, 0.4)
	_gsep8.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	vbox.add_child(_gsep8)
	var scroll := ScrollContainer.new()
	scroll.size_flags_vertical = Control.SIZE_EXPAND_FILL
	scroll.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	vbox.add_child(scroll)
	_vp_timeline_list = VBoxContainer.new()
	_vp_timeline_list.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	scroll.add_child(_vp_timeline_list)
	var hint := Label.new()
	hint.text = "Press V to close"
	hint.add_theme_font_size_override("font_size", 16)
	hint.horizontal_alignment = HORIZONTAL_ALIGNMENT_CENTER
	hint.modulate = Color(1, 1, 1, 0.6)
	vbox.add_child(hint)
	add_child(_vp_timeline_panel)
	_vp_timeline_panel.z_index = UI_OVERLAY_Z
	_refresh_vp_timeline_panel()
	print("Main: VP timeline panel opened, %d entries" % _vp_timeline_history.size())

func _refresh_vp_timeline_panel() -> void:
	if not _vp_timeline_list or not is_instance_valid(_vp_timeline_list):
		return
	for c in _vp_timeline_list.get_children():
		c.queue_free()
	if _vp_timeline_history.is_empty():
		var empty := Label.new()
		empty.text = "(no VP scored yet)"
		empty.modulate = Color(1, 1, 1, 0.55)
		empty.add_theme_font_size_override("font_size", 16)
		_vp_timeline_list.add_child(empty)
		return
	# Show running totals + per-event rows
	var p1_total = 0
	var p2_total = 0
	for entry in _vp_timeline_history:
		var row := HBoxContainer.new()
		var round_label := Label.new()
		round_label.text = "R%d" % entry.get("round", 0)
		round_label.custom_minimum_size = Vector2(30, 0)
		round_label.add_theme_font_size_override("font_size", 16)
		row.add_child(round_label)
		var p_label := Label.new()
		p_label.text = "P%d" % entry.get("player", 0)
		p_label.custom_minimum_size = Vector2(28, 0)
		p_label.add_theme_font_size_override("font_size", 16)
		if entry.get("player", 0) == 1:
			p_label.add_theme_color_override("font_color", Color(0.4, 0.6, 1.0))
			p1_total += int(entry.get("points", 0))
		else:
			p_label.add_theme_color_override("font_color", Color(1.0, 0.4, 0.4))
			p2_total += int(entry.get("points", 0))
		row.add_child(p_label)
		var pts_label := Label.new()
		pts_label.text = "+%d" % int(entry.get("points", 0))
		pts_label.custom_minimum_size = Vector2(40, 0)
		pts_label.add_theme_font_size_override("font_size", 16)
		row.add_child(pts_label)
		var reason_label := Label.new()
		reason_label.text = str(entry.get("reason", ""))
		reason_label.add_theme_font_size_override("font_size", 16)
		reason_label.size_flags_horizontal = Control.SIZE_EXPAND_FILL
		reason_label.autowrap_mode = TextServer.AUTOWRAP_WORD_SMART
		row.add_child(reason_label)
		_vp_timeline_list.add_child(row)
	var _gsep9 = ColorRect.new()
	_gsep9.custom_minimum_size = Vector2(0, 2)
	_gsep9.color = Color(WhiteDwarfTheme.WH_GOLD.r, WhiteDwarfTheme.WH_GOLD.g, WhiteDwarfTheme.WH_GOLD.b, 0.4)
	_gsep9.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	_vp_timeline_list.add_child(_gsep9)
	var totals := Label.new()
	totals.text = "Totals — P1: %d   P2: %d" % [p1_total, p2_total]
	totals.add_theme_font_size_override("font_size", 17)
	totals.horizontal_alignment = HORIZONTAL_ALIGNMENT_CENTER
	_vp_timeline_list.add_child(totals)

func _pause_button_glyph() -> String:
	# "⧉ View" by default; follows a Settings › Controller remap of the Pause
	# Menu role. Autoload fetched by path so the bare headless harness (which
	# runs without PadBindings) still gets a sensible label.
	var pb := get_node_or_null("/root/PadBindings")
	if pb != null and pb.has_method("button_full_name") and pb.has_method("get_button"):
		var g: String = str(pb.button_full_name(pb.get_button("pad_pause")))
		if g != "":
			return g
	return "⧉ View (Select)"


func _toggle_hotkey_help_overlay() -> void:
	# T-095/T-110: the "Keyboard Shortcuts" card (Shift+/ or ?).
	# 2026-08-02: the card itself lives in scripts/HotkeyHelpOverlay.gd — it used
	# to be built inline here with the stock Godot theme (no card chrome, no
	# grouping) and listed 15 of the 71 registered bindings. The class renders it
	# like the datasheet card and sources every row from KeybindingManager.
	if _hotkey_help_overlay and is_instance_valid(_hotkey_help_overlay):
		_hotkey_help_overlay.queue_free()
		_hotkey_help_overlay = null
		print("Main: Hotkey help overlay closed")
		return
	_hotkey_help_overlay = HotkeyHelpOverlayScript.new()
	_hotkey_help_overlay.name = "HotkeyHelpOverlay"
	add_child(_hotkey_help_overlay)
	# UI_MODAL_Z, not UI_OVERLAY_Z: the card is a full modal reference the player
	# just asked for, so it must draw above the board hover tooltip the same way
	# DatasheetModal does. At UI_OVERLAY_Z it tied with the tooltip layer and the
	# winner came down to tree order.
	_hotkey_help_overlay.z_index = UI_MODAL_Z
	print("Main: Hotkey help overlay opened")


func _on_unit_split_completed(source_unit_id: String, sibling_unit_id: String) -> void:
	# T-026: refresh the right-pane unit list and re-show the deployment chooser.
	print("Main: unit %s split into %s + %s — refreshing unit list" % [source_unit_id, source_unit_id, sibling_unit_id])
	refresh_unit_list()
	# Re-render the army panel if open so the new sibling shows up.
	if _army_panel and is_instance_valid(_army_panel) and _army_panel.has_method("refresh_units"):
		_army_panel.refresh_units()


# T-023: open/close stratagem panel listing all eligible stratagems
func _toggle_stratagem_panel() -> void:
	if _stratagem_panel and is_instance_valid(_stratagem_panel) and _stratagem_panel.visible:
		_stratagem_panel.hide()
		if stratagem_panel_button:
			_WhiteDwarfTheme.apply_tab_button(stratagem_panel_button, false)
		return
	if _stratagem_panel == null or not is_instance_valid(_stratagem_panel):
		_stratagem_panel = StratagemPanelClass.new()
		_stratagem_panel.name = "StratagemPanel"
		add_child(_stratagem_panel)
		# NOTE: no z_index here — StratagemPanel is an AcceptDialog (Window),
		# not a CanvasItem; assigning z_index raised a SCRIPT ERROR that
		# aborted this function before popup(), leaving the panel button dead.
		_stratagem_panel.stratagem_use_requested.connect(_on_stratagem_panel_use_requested)
	var active_player = _stratagem_panel_player()
	_stratagem_panel.populate(active_player, current_phase)
	DialogUtils.popup_at_bottom(_stratagem_panel)
	if stratagem_panel_button:
		_WhiteDwarfTheme.apply_tab_button(stratagem_panel_button, true)


## The seat the S panel acts for: the active player — or, in a single-player
## game against the AI, the human seat while the AI takes its turn, so the
## human's "Either player's turn" panel stratagems (Codex: Adeptus Custodes
## HONOURED INTERRED in the Fight phase, GILDED CHAMPION) can be used then.
## StratagemManager.can_use_stratagem still gates every use by its timing.
func _stratagem_panel_player() -> int:
	var active: int = GameState.get_active_player() if GameState.has_method("get_active_player") else 1
	var ai = get_node_or_null("/root/AIPlayer")
	if ai != null and ai.has_method("is_ai_player") and ai.is_ai_player(active) and not NetworkManager.is_networked():
		var other := 2 if active == 1 else 1
		if not ai.is_ai_player(other):
			return other
	return active

func _on_stratagem_panel_use_requested(stratagem_id: String) -> void:
	# A stratagem window is waiting for a decision: the S panel must not let a
	# stratagem slip past the window's action gate (BasePhase refuses every other
	# action while a window is pending; the panel calls StratagemManager
	# directly, so it has to check here).
	# F14: a used stratagem's follow-up (GRAB IT / GOADED move, READIED
	# BRAWLERS disembark, SCARPER! move) owns the phase the same way — the
	# decider covers both (get_pending_stratagem_window_decider > 0).
	var _pm_node = get_node_or_null("/root/PhaseManager")
	var _phase_inst = _pm_node.get_current_phase_instance() if _pm_node else null
	if _phase_inst and _phase_inst.has_method("get_pending_stratagem_window_decider") and _phase_inst.get_pending_stratagem_window_decider() > 0:
		var _decider: int = _phase_inst.get_pending_stratagem_window_decider()
		var _what := "a stratagem window" if _phase_inst.has_pending_stratagem_window() else "a stratagem follow-up move"
		print("Main: S panel use of %s refused — %s is pending for Player %d" % [stratagem_id, _what, _decider])
		_show_toast("Finish the open stratagem decision first (Player %d)" % _decider)
		return
	var strat_manager = get_node_or_null("/root/StratagemManager")
	if strat_manager == null:
		return
	var active_player = _stratagem_panel_player()
	# Audit #11 (15.05/15.06): EXPLOSIVES and CRUSHING IMPACT need the
	# attacker to pick a friendly unit AND an enemy target — prompt for
	# both instead of firing target-less (which no-oped the effect).
	var sid_resolved := str(strat_manager._resolve_core_id(stratagem_id)) if strat_manager.has_method("_resolve_core_id") else stratagem_id
	var strat: Dictionary = strat_manager.get_stratagem(sid_resolved)
	var strat_name := str(strat.get("name", "")).replace("’", "'").to_upper()
	# Faction stratagems that also need friendly + enemy picks: KRUNCHIN'
	# DESCENT (Taktikal Brigade), CALL DAT DAKKA? (More Dakka!), CRUSHING
	# IMPACT + CUT' EM DOWN (Bully Boyz), UNSTOPPABLE MOMENTUM (Da Big Hunt),
	# SQUIG FLINGIN' (Kult of Speed).
	if sid_resolved in ["explosives", "crushing_impact"] \
			or strat_name in ["KRUNCHIN' DESCENT", "CALL DAT DAKKA?", "CRUSHING IMPACT", "CUT' EM DOWN", "UNSTOPPABLE MOMENTUM", "SQUIG FLINGIN'"]:
		_prompt_stratagem_targets(sid_resolved, active_player)
		return
	# FIGHT PROPPA (Taktikal Brigade): pick the friendly unit, then choose
	# SUSTAINED HITS 1 or LETHAL HITS for its melee weapons.
	if strat_name == "FIGHT PROPPA":
		_prompt_fight_proppa(sid_resolved, active_player)
		return
	# Dread Mob push-it stratagems: pick the friendly unit, then choose
	# whether to push it (bigger effect + HAZARDOUS weapons).
	if strat_name in ["BIGGER SHELLS FOR BIGGER GITZ", "DAKKA! DAKKA! DAKKA!", "KLANKIN' KLAWS"]:
		_prompt_push_it_stratagem(sid_resolved, active_player)
		return
	# DELICIOUS EATING SQUIGS (Codex: Orks 11e, Kult of Speed): pick the
	# buggies, then confirm where the revived models are set up (01.02.03).
	if str(strat.get("csv_id", "")) == "delicious-eating-squigs-kult-of-speed":
		_prompt_delicious_squigs(sid_resolved, active_player)
		return
	# Codex: Adeptus Custodes S-panel stratagems (CustodesCodex11e.gd: UNLEASH
	# THE LIONS, HONOURED INTERRED, GILDED CHAMPION — no window): pick the
	# friendly target the codex handler accepts, then use it.
	if load("res://scripts/codex/custodes/CustodesCodex11e.gd").handles(strat) and strat.get("timing", {}).get("windows", []).is_empty():
		_prompt_friendly_target_then_use(sid_resolved, active_player)
		return
	# Codex: Space Marines (11e) Space Wolves S-panel stratagem (SWCodex11e.gd: WOLF TOTEMS — no window).
	if load("res://scripts/codex/space_wolves/SWCodex11e.gd").handles(strat) and strat.get("timing", {}).get("windows", []).is_empty():
		_prompt_friendly_target_then_use(sid_resolved, active_player)
		return
	# Codex: Space Marines (11e) generic S-panel stratagem (SMCodex11e.gd: LAYERED CERAMITE — no window).
	if load("res://scripts/codex/space_marines/SMCodex11e.gd").handles(strat) and strat.get("timing", {}).get("windows", []).is_empty():
		_prompt_friendly_target_then_use(sid_resolved, active_player)
		return
	# Unit-targeted faction stratagems (SPESHUL AMMO, DUST TRAILS, DAT'S OURS,
	# TAKTIKAL RETREAT, DED SNEAKY, ...): prompt for the friendly target
	# instead of firing target-less, which would no-op the unit-flag effect.
	if strat_manager.has_method("is_faction_stratagem") and strat_manager.is_faction_stratagem(sid_resolved) \
			and str(strat.get("target", {}).get("type", "")) == "unit" \
			and str(strat.get("target", {}).get("owner", "")) == "friendly":
		_prompt_friendly_target_then_use(sid_resolved, active_player)
		return
	var result = strat_manager.use_stratagem(active_player, stratagem_id)
	print("Main: stratagem panel requested use of %s -> %s" % [stratagem_id, str(result)])
	# Refresh panel after use to update CP / once-per markers
	if _stratagem_panel and is_instance_valid(_stratagem_panel) and _stratagem_panel.visible:
		_stratagem_panel.populate(active_player, current_phase)


## List friendly units that pass per-target validation for a stratagem.
func _eligible_friendly_stratagem_targets(sid: String, player: int) -> Array:
	var strat_manager = get_node("/root/StratagemManager")
	var friendly: Array = []
	for uid in GameState.state.get("units", {}):
		var u = GameState.state.units[uid]
		if int(u.get("owner", 0)) != player:
			continue
		if strat_manager.can_use_stratagem(player, sid, uid).get("can_use", false):
			friendly.append(uid)
	return friendly


## Unit-targeted faction stratagem: pick the friendly unit, then fire.
func _prompt_friendly_target_then_use(sid: String, player: int) -> void:
	var strat_manager = get_node("/root/StratagemManager")
	var display_name := str(strat_manager.get_stratagem(sid).get("name", sid))
	var friendly := _eligible_friendly_stratagem_targets(sid, player)
	if friendly.is_empty():
		print("Main: %s — no eligible friendly unit" % display_name)
		return
	_show_stratagem_pick_dialog("%s — select your unit" % display_name.to_upper(), friendly,
		func(fid: String):
			var result = strat_manager.use_stratagem(player, sid, fid)
			print("Main: %s on %s -> %s" % [display_name, fid, str(result)])
			# Codex: Adeptus Custodes UNLEASH THE LIONS adds one-model units:
			# rebuild the tokens / unit list so the new units appear.
			if result.get("success", false) and str(strat_manager.get_stratagem(sid).get("csv_id", "")) == "unleash-the-lions-lions-of-the-emperor":
				_recreate_unit_visuals()
				refresh_unit_list()
			if _stratagem_panel and is_instance_valid(_stratagem_panel) and _stratagem_panel.visible:
				_stratagem_panel.populate(player, current_phase))


## DELICIOUS EATING SQUIGS (Codex: Orks 11e): pick the Rukkatrukk
## Squigbuggies, then — when the heal revives destroyed models — show where each
## revived model will be set up (auto-placed in coherency with its unit, 01.02.03;
## rings on the board) and use the stratagem only when the player confirms.
## A revive with no legal set-up spot is listed as lost.
func _prompt_delicious_squigs(sid: String, player: int) -> void:
	var strat_manager = get_node("/root/StratagemManager")
	var friendly := _eligible_friendly_stratagem_targets(sid, player)
	if friendly.is_empty():
		print("Main: DELICIOUS EATING SQUIGS — no eligible friendly unit")
		return
	# r5:F12 / R3 / RV-3: the stratagem heals EVERY ORKS INFANTRY unit within
	# 3" of the picked unit automatically — say which ones on each button and
	# what happens in the prompt (lost in the merge when DES moved here).
	var mv_names = load("res://scripts/stratagems/ork_codex/OrkCodexMovement.gd")
	var details := {}
	for f in friendly:
		var healed: Array = mv_names.delicious_squigs_targets(str(f), player)
		var names: Array = healed.map(func(h): return GameState.get_unit_display_name(str(h)))
		details[str(f)] = "heals %s" % (", ".join(PackedStringArray(names)) if not names.is_empty() else "no unit")
	_show_stratagem_pick_dialog("DELICIOUS EATING SQUIGS — select your unit: every ORKS INFANTRY unit within 3\" of it heals 3 wounds", friendly,
		func(fid: String):
			var use_now := func():
				var result = strat_manager.use_stratagem(player, sid, fid)
				print("Main: DELICIOUS EATING SQUIGS on %s -> %s" % [fid, str(result)])
				if _stratagem_panel and is_instance_valid(_stratagem_panel) and _stratagem_panel.visible:
					_stratagem_panel.populate(player, current_phase)
			var mv_script = load("res://scripts/stratagems/ork_codex/OrkCodexMovement.gd")
			var preview: Array = mv_script.delicious_squigs_preview(fid, player)
			var revived := 0
			var lost := 0
			for e in preview:
				revived += int(e.get("revived", 0))
				lost += int(e.get("no_room", 0))
			if revived == 0 and lost == 0:
				use_now.call()
				return
			_show_revive_setup_confirm(preview, use_now), details)


## Confirmation for an auto-placed revive set-up: rings on the board at each
## spot plus a dialog listing the units; Confirm uses the stratagem, Cancel
## spends nothing. Node paths are stable for windowed scenarios:
## /root/ReviveSetupDialog/Content/{Header,Unit_<uid>,ConfirmButton,CancelButton}.
func _show_revive_setup_confirm(preview: Array, on_confirm: Callable) -> void:
	var meas = get_node_or_null("/root/Measurement")
	var markers: Array = []
	for e in preview:
		for pl in e.get("placements", []):
			var model: Dictionary = {}
			for m in GameState.get_unit(str(pl.unit_id)).get("models", []):
				if str(m.get("id", "")) == str(pl.model_id):
					model = m
			var r := 20.0
			if meas and not model.is_empty():
				r = float(meas.base_extent_px(model))
			markers.append({"position": pl.position, "radius": r})
	var overlay = load("res://scripts/ReviveSetupPreview.gd").new()
	overlay.name = "ReviveSetupPreview"
	if ghost_layer:
		ghost_layer.add_child(overlay)
	overlay.set_markers(markers)
	# Let the player see the marked spots: close the Stratagem panel (it covers
	# the board) and frame the first spot above the bottom-docked dialog.
	if _stratagem_panel and is_instance_valid(_stratagem_panel) and _stratagem_panel.visible:
		_toggle_stratagem_panel()
	if not markers.is_empty():
		focus_on_world_point(markers[0].position, false, Vector2(0.5, 0.32))
	var dialog = AcceptDialog.new()
	dialog.name = "ReviveSetupDialog"
	dialog.title = "DELICIOUS EATING SQUIGS — set up revived models"
	dialog.get_ok_button().hide()
	var content = VBoxContainer.new()
	content.name = "Content"
	content.add_theme_constant_override("separation", 6)
	var header = Label.new()
	header.name = "Header"
	header.text = "Revived models are set up in coherency with their unit (marked on the board):"
	header.autowrap_mode = TextServer.AUTOWRAP_WORD_SMART
	header.custom_minimum_size = Vector2(420, 0)
	content.add_child(header)
	for e in preview:
		var uid := str(e.get("unit_id", ""))
		var line = Label.new()
		line.name = "Unit_%s" % uid
		var parts: Array = []
		if int(e.get("healed", 0)) > 0:
			parts.append("%d wound(s) healed" % int(e.healed))
		if int(e.get("revived", 0)) > 0:
			parts.append("%d model(s) revived" % int(e.revived))
		if int(e.get("no_room", 0)) > 0:
			parts.append("%d revive(s) lost — no legal set-up spot" % int(e.no_room))
		line.text = "%s: %s" % [GameState.get_unit_display_name(uid), ", ".join(PackedStringArray(parts)) if not parts.is_empty() else "no change"]
		content.add_child(line)
	var close := func():
		if is_instance_valid(overlay):
			overlay.queue_free()
		dialog.name = "ReviveSetupDialogClosing"
		dialog.queue_free()
	var confirm_btn = Button.new()
	confirm_btn.name = "ConfirmButton"
	confirm_btn.text = "Confirm — use DELICIOUS EATING SQUIGS"
	confirm_btn.pressed.connect(func():
		close.call()
		on_confirm.call())
	content.add_child(confirm_btn)
	var cancel_btn = Button.new()
	cancel_btn.name = "CancelButton"
	cancel_btn.text = "Cancel"
	cancel_btn.pressed.connect(func():
		print("Main: DELICIOUS EATING SQUIGS revive set-up cancelled — stratagem not used")
		close.call())
	content.add_child(cancel_btn)
	dialog.close_requested.connect(func(): close.call())
	dialog.add_child(content)
	get_tree().root.add_child(dialog)
	DialogUtils.popup_at_bottom(dialog)


## FIGHT PROPPA (Taktikal Brigade): pick the friendly unit, then pick which
## melee ability it gains until end of phase.
func _prompt_fight_proppa(sid: String, player: int) -> void:
	var strat_manager = get_node("/root/StratagemManager")
	var friendly := _eligible_friendly_stratagem_targets(sid, player)
	if friendly.is_empty():
		print("Main: FIGHT PROPPA — no eligible friendly unit")
		return
	_show_stratagem_pick_dialog("FIGHT PROPPA — select your unit", friendly,
		func(fid: String):
			_show_stratagem_choice_dialog("FIGHT PROPPA — choose the melee ability",
				[["SUSTAINED HITS 1", "sustained"], ["LETHAL HITS", "lethal"]],
				func(choice: String):
					var result = strat_manager.use_stratagem(player, sid, fid, {"chosen_ability": choice})
					print("Main: FIGHT PROPPA %s (%s) -> %s" % [fid, choice, str(result)])
					if _stratagem_panel and is_instance_valid(_stratagem_panel) and _stratagem_panel.visible:
						_stratagem_panel.populate(player, current_phase)))


## Dread Mob push-it stratagems (BIGGER SHELLS / DAKKA!x3 / KLANKIN' KLAWS):
## pick the friendly unit, then choose whether to push it.
func _prompt_push_it_stratagem(sid: String, player: int) -> void:
	var strat_manager = get_node("/root/StratagemManager")
	var display_name := str(strat_manager.get_stratagem(sid).get("name", sid))
	var friendly := _eligible_friendly_stratagem_targets(sid, player)
	if friendly.is_empty():
		print("Main: %s — no eligible friendly unit" % display_name)
		return
	_show_stratagem_pick_dialog("%s — select your unit" % display_name.to_upper(), friendly,
		func(fid: String):
			_show_stratagem_choice_dialog("%s — push it?" % display_name.to_upper(),
				[["Push it! (bigger effect, HAZARDOUS)", "push"], ["Don't push it", "safe"]],
				func(choice: String):
					var result = strat_manager.use_stratagem(player, sid, fid, {"push_it": choice == "push"})
					print("Main: %s %s (push_it=%s) -> %s" % [display_name, fid, str(choice == "push"), str(result)])
					if _stratagem_panel and is_instance_valid(_stratagem_panel) and _stratagem_panel.visible:
						_stratagem_panel.populate(player, current_phase)))


## Generic option dialog for stratagem choices (options: Array of [label, value]).
func _show_stratagem_choice_dialog(title_text: String, options: Array, on_pick: Callable) -> void:
	var dialog = AcceptDialog.new()
	dialog.name = "StratagemChoiceDialog"
	dialog.get_ok_button().text = "Cancel"
	var content = VBoxContainer.new()
	content.name = "Content"
	content.add_theme_constant_override("separation", 6)
	_add_picker_prompt(dialog, content, title_text)
	for opt in options:
		var value := str(opt[1])
		var btn = Button.new()
		btn.name = "Choice_%s" % value
		btn.text = str(opt[0])
		btn.pressed.connect(func():
			dialog.name = "StratagemChoiceDialogClosing"
			dialog.queue_free()
			on_pick.call(value))
		content.add_child(btn)
	dialog.add_child(content)
	get_tree().root.add_child(dialog)
	DialogUtils.popup_at_bottom(dialog)

## Audit #11: two-step target picker for attacker-driven stratagems.
func _prompt_stratagem_targets(sid: String, player: int) -> void:
	var strat_manager = get_node("/root/StratagemManager")
	var display_name := str(strat_manager.get_stratagem(sid).get("name", sid))
	var friendly := _eligible_friendly_stratagem_targets(sid, player)
	if friendly.is_empty():
		print("Main: %s — no eligible friendly unit" % display_name)
		return
	_show_stratagem_pick_dialog("%s — select your unit" % display_name.to_upper(), friendly,
		func(fid: String):
			var enemies: Array = strat_manager.get_stratagem_enemy_targets(sid, fid)
			if enemies.is_empty():
				print("Main: %s — no eligible enemy target for %s" % [display_name, fid])
				return
			_show_stratagem_pick_dialog("%s — select the enemy target" % display_name.to_upper(), enemies,
				func(eid: String):
					var result = strat_manager.use_stratagem(player, sid, fid, {"enemy_unit_id": eid})
					print("Main: %s %s vs %s -> %s" % [display_name, fid, eid, str(result)])
					if _stratagem_panel and is_instance_valid(_stratagem_panel) and _stratagem_panel.visible:
						_stratagem_panel.populate(player, current_phase)))

func _show_stratagem_pick_dialog(title_text: String, unit_ids: Array, on_pick: Callable, details: Dictionary = {}) -> void:
	var dialog = AcceptDialog.new()
	dialog.name = "StratagemTargetDialog"
	dialog.get_ok_button().text = "Cancel"
	var content = VBoxContainer.new()
	content.name = "Content"
	content.add_theme_constant_override("separation", 6)
	_add_picker_prompt(dialog, content, title_text)
	for uid_raw in unit_ids:
		var uid := str(uid_raw)
		var unit = GameState.get_unit(uid)
		var btn = Button.new()
		btn.name = "Pick_%s" % uid
		btn.text = GameState.get_unit_display_name(uid)
		if details.has(uid):
			btn.text += " — %s" % str(details[uid])
		btn.pressed.connect(func():
			# queue_free is deferred — release the node NAME immediately so a
			# follow-up picker can claim the stable path this frame.
			dialog.name = "StratagemTargetDialogClosing"
			dialog.queue_free()
			on_pick.call(uid))
		content.add_child(btn)
	dialog.add_child(content)
	get_tree().root.add_child(dialog)
	DialogUtils.popup_at_bottom(dialog)


# =============================================================================
# STRATAGEM WINDOWS (design .llm/ork_codex_11e_design.md §3.1)
# =============================================================================
# BasePhase.open_stratagem_window emits stratagem_window_opened when a HUMAN
# must decide. Main shows the single StratagemDialog (window mode) on the
# decider's seat only, routes the answer as USE_/DECLINE_WINDOW_STRATAGEM
# through NetworkIntegration, and shows the waiting overlay on the other seat
# (networked) or over the board (hot-seat, decider != active player). An AI
# decider never sees a dialog — the phase answered for it synchronously.

var _stratagem_window_phase: Object = null

func _connect_stratagem_window_signal() -> void:
	var phase = PhaseManager.get_current_phase_instance() if PhaseManager else null
	if phase == null or not phase.has_signal("stratagem_window_opened"):
		return
	if _stratagem_window_phase == phase:
		return
	_stratagem_window_phase = phase
	var cb := Callable(self, "_on_stratagem_window_opened")
	if not phase.stratagem_window_opened.is_connected(cb):
		phase.stratagem_window_opened.connect(cb)
	var close_cb := Callable(self, "_on_stratagem_window_closed")
	if phase.has_signal("stratagem_window_closed") and not phase.stratagem_window_closed.is_connected(close_cb):
		phase.stratagem_window_closed.connect(close_cb)
	print("Main: stratagem_window_opened connected on %s" % phase.get_script().resource_path.get_file())
	# A window the phase opened before we connected (e.g. at phase start, or a
	# mirrored window on reconnect) is shown now.
	if phase.has_method("has_pending_stratagem_window") and phase.has_pending_stratagem_window():
		var w: Dictionary = phase.get_pending_stratagem_window()
		call_deferred("_on_stratagem_window_opened", int(w.get("player", 0)), str(w.get("window_id", "")),
			w.get("offers", []), w.get("ctx", {}))

func _on_stratagem_window_opened(player: int, window_id: String, offers: Array, ctx: Dictionary) -> void:
	print("Main: stratagem window %s opened for Player %d (%d offer(s))" % [window_id, player, offers.size()])
	var ai_node = get_node_or_null("/root/AIPlayer")
	if ai_node and ai_node.is_ai_player(player):
		print("Main: window %s belongs to AI Player %d — no dialog" % [window_id, player])
		return
	if NetworkManager.is_networked() and NetworkManager.get_local_player() != player:
		# The other seat decides: block this board until their answer arrives
		# (NetworkManager hides the overlay on USE/DECLINE_WINDOW_STRATAGEM).
		show_reactive_stratagem_waiting("stratagem", player)
		return
	# "Skip Overwatch" (HUD toggle, ON by default): at 11e FIRE OVERWATCH is a
	# movement_phase_end window offer (15.08) — drop it while the toggle is ON.
	# When nothing else is offered the window is declined for the player, so
	# no prompt appears at all (the old per-move dialog was auto-declined the
	# same way, MovementController._on_overwatch_opportunity).
	if auto_decline_overwatch and auto_decline_overwatch.button_pressed:
		var kept: Array = offers.filter(func(o): return str(o.get("stratagem_id", "")) != "fire_overwatch_11e")
		if kept.size() != offers.size():
			print("Main: Skip Overwatch is ON — FIRE OVERWATCH dropped from window %s for Player %d (%d other offer(s))" % [window_id, player, kept.size()])
			if kept.is_empty():
				call_deferred("_dispatch_window_action", {"type": "DECLINE_WINDOW_STRATAGEM", "player": player,
					"window_id": window_id}, player, window_id, [], {})
				return
			offers = kept
	_show_stratagem_window_dialog(player, window_id, offers, ctx)
	# Play-and-pass only: block the board for the active player while the other
	# seat decides. Against the AI the human IS the decider, so the "waiting for
	# your opponent" overlay would be wrong (foundation review defect 2).
	var active_is_ai: bool = ai_node != null and ai_node.is_ai_player(GameState.get_active_player())
	if not NetworkManager.is_networked() and player != GameState.get_active_player() and not active_is_ai:
		show_reactive_stratagem_waiting("stratagem", player)

## A window closed WITHOUT this machine's dialog answering it — e.g. the AI
## took the decider's seat over and answered it (AI-01), or the network
## mirror was cleared: drop a still-open window-mode dialog for that window
## (clicking it would only produce "No stratagem window is waiting") and the
## waiting overlay. A dialog that answered has already renamed itself
## "StratagemDialogClosing", so this never touches the next window's dialog
## (the next window opens after this signal).
func _on_stratagem_window_closed(player: int, window_id: String, _used: bool) -> void:
	var open_dialog = get_tree().root.get_node_or_null("StratagemDialog")
	if open_dialog and "window_mode" in open_dialog and open_dialog.window_mode \
			and str(open_dialog.window_id) == window_id and int(open_dialog.defending_player) == player:
		print("Main: window %s (P%d) closed elsewhere — removing its open dialog" % [window_id, player])
		if open_dialog.has_method("close_without_answer"):
			open_dialog.close_without_answer()
		else:
			open_dialog.name = "StratagemDialog_stale"
			open_dialog.hide()
			open_dialog.queue_free()
	if _reactive_stratagem_pending:
		hide_reactive_stratagem_waiting()

func _show_stratagem_window_dialog(player: int, window_id: String, offers: Array, ctx: Dictionary) -> void:
	var stale = get_tree().root.get_node_or_null("StratagemDialog")
	if stale:
		stale.name = "StratagemDialog_stale"
		if "window_mode" in stale and stale.window_mode:
			stale.queue_free()
	var dialog = preload("res://dialogs/StratagemDialog.gd").new()
	dialog.name = "StratagemDialog"
	dialog.window_stratagem_selected.connect(_on_window_stratagem_selected.bind(player, window_id, offers, ctx))
	dialog.window_declined.connect(_on_window_stratagem_declined.bind(player, window_id))
	get_tree().root.add_child(dialog)
	dialog.setup_window(player, window_id, offers, ctx)
	DialogUtils.popup_at_bottom(dialog)

func _window_offer_target(offers: Array, sid: String, uid: String) -> Dictionary:
	for offer in offers:
		if str(offer.get("stratagem_id", "")) != sid:
			continue
		for t in offer.get("targets", []):
			if str(t.get("unit_id", "")) == uid:
				return t
	return {}

func _on_window_stratagem_selected(sid: String, uid: String, variant_id: String, player: int, window_id: String, offers: Array, ctx: Dictionary) -> void:
	var action_ctx := {}
	if variant_id != "":
		action_ctx["variant_id"] = variant_id
	var target: Dictionary = _window_offer_target(offers, sid, uid)
	var secondary = target.get("secondary", {})
	if typeof(secondary) == TYPE_DICTIONARY and not secondary.get("options", []).is_empty():
		# Secondary pick (second unit / objective) — StratagemTargetDialog
		# Pick_<id> for units, StratagemChoiceDialog Choice_<id> otherwise.
		# Cancel re-opens the window so the decider is never stranded.
		_show_window_secondary_dialog(secondary,
			func(secondary_id: String):
				var ctx2 := action_ctx.duplicate()
				ctx2["secondary_id"] = secondary_id
				_dispatch_window_action({"type": "USE_WINDOW_STRATAGEM", "player": player, "window_id": window_id,
					"stratagem_id": sid, "target_unit_id": uid, "context": ctx2}, player, window_id, offers, ctx),
			func():
				_show_stratagem_window_dialog(player, window_id, offers, ctx))
		return
	_dispatch_window_action({"type": "USE_WINDOW_STRATAGEM", "player": player, "window_id": window_id,
		"stratagem_id": sid, "target_unit_id": uid, "context": action_ctx}, player, window_id, offers, ctx)

func _on_window_stratagem_declined(dont_offer_again: bool, player: int, window_id: String) -> void:
	_dispatch_window_action({"type": "DECLINE_WINDOW_STRATAGEM", "player": player, "window_id": window_id,
		"dont_offer_again": dont_offer_again}, player, window_id, [], {})

## LIVE-5 / r3:F5 / r5:F12 / r6:DR-2: the stratagem pickers carried their
## instruction only in the window title, which the narrow popup truncated
## ("GROT S…", "MOB MENTALITY: select one visibl…", "DUBIOUS RESTRAINT — selec…").
## The title now keeps just the stratagem name (text before the first ":" or
## " — "), the full instruction is a wrapped Label at the top of the body, and
## the window gets a readable minimum width.
const _PICKER_MIN_W := 520

func _add_picker_prompt(dialog: AcceptDialog, content: VBoxContainer, prompt: String) -> void:
	# Split at the earliest ":" or " — ": "<NAME>: <instruction>".
	var cut := -1
	var cut_len := 0
	for sep in [":", " — "]:
		var at := prompt.find(sep)
		if at > 0 and (cut < 0 or at < cut):
			cut = at
			cut_len = sep.length()
	var title_text := prompt.substr(0, cut).strip_edges() if cut > 0 else ""
	var body := prompt.substr(cut + cut_len).strip_edges() if cut > 0 else prompt
	if body != "":
		body = body.substr(0, 1).to_upper() + body.substr(1)
	dialog.title = title_text if title_text != "" else "Choose"
	var lbl := Label.new()
	lbl.name = "Prompt"
	lbl.text = body if body != "" else prompt
	lbl.autowrap_mode = TextServer.AUTOWRAP_WORD_SMART
	lbl.custom_minimum_size = Vector2(_PICKER_MIN_W - 40, 0)
	lbl.add_theme_font_size_override("font_size", 17)
	lbl.add_theme_color_override("font_color", _WhiteDwarfTheme.WH_PARCHMENT)
	content.add_child(lbl)
	content.move_child(lbl, 0)
	content.custom_minimum_size.x = _PICKER_MIN_W - 40
	dialog.min_size = Vector2i(_PICKER_MIN_W, 0)
	# r5:F12: a picker opened from the S panel used to log the engine ERROR
	# "Attempting to make child window exclusive, but the parent window already
	# has another exclusive child" — the panel still holds the root's exclusive
	# slot. Only one window may; the picker opens on top of the panel anyway.
	if _stratagem_panel and is_instance_valid(_stratagem_panel) and _stratagem_panel.visible and _stratagem_panel.exclusive:
		dialog.exclusive = false

func _show_window_secondary_dialog(secondary: Dictionary, on_pick: Callable, on_cancel: Callable) -> void:
	var is_unit := str(secondary.get("kind", "unit")) == "unit"
	var dialog = AcceptDialog.new()
	dialog.name = "StratagemTargetDialog" if is_unit else "StratagemChoiceDialog"
	dialog.get_ok_button().text = "Cancel"
	var content = VBoxContainer.new()
	content.name = "Content"
	content.add_theme_constant_override("separation", 6)
	_add_picker_prompt(dialog, content, str(secondary.get("prompt", "Choose")))
	var picked := [false]
	for opt in secondary.get("options", []):
		var oid := str(opt.get("id", ""))
		var btn = Button.new()
		btn.name = ("Pick_%s" if is_unit else "Choice_%s") % oid.validate_node_name()
		btn.text = str(opt.get("label", GameState.get_unit_display_name(oid) if is_unit else oid))
		btn.pressed.connect(func():
			picked[0] = true
			dialog.name = "StratagemSecondaryDialogClosing"
			dialog.hide()  # release the exclusive slot before the follow-up dialog opens
			dialog.queue_free()
			on_pick.call(oid))
		content.add_child(btn)
	dialog.add_child(content)
	var cancel_cb := func():
		if not picked[0]:
			picked[0] = true
			dialog.name = "StratagemSecondaryDialogClosing"
			dialog.hide()
			dialog.queue_free()
			on_cancel.call()
	dialog.confirmed.connect(cancel_cb)
	dialog.canceled.connect(cancel_cb)
	get_tree().root.add_child(dialog)
	DialogUtils.popup_at_bottom(dialog)

func _dispatch_window_action(action: Dictionary, player: int, window_id: String, offers: Array, ctx: Dictionary) -> void:
	print("Main: stratagem window action %s (P%d, %s) %s" % [action.get("type", ""), player, window_id, str(action.get("stratagem_id", ""))])
	hide_reactive_stratagem_waiting()
	var result = NetworkIntegration.route_action(action)
	if not result.get("success", false):
		var err := str(result.get("error", "Unknown error"))
		print("Main: stratagem window action failed: %s" % err)
		ToastManager.show_error("Stratagem: %s" % err)
		# Still pending (e.g. the stratagem failed validation) — re-open it.
		var phase = PhaseManager.get_current_phase_instance()
		if phase and phase.has_method("has_pending_stratagem_window") and phase.has_pending_stratagem_window() \
				and not offers.is_empty():
			_show_stratagem_window_dialog(player, window_id, offers, ctx)
		return
	if result.get("pending", false):
		return
	var used = result.get("stratagem_used", {})
	if not used.is_empty():
		ToastManager.show_toast("Player %d used %s" % [player, str(used.get("stratagem_name", "a stratagem"))], Color.ORANGE, 3.0)
	_show_fire_overwatch_summary(result)
	_refresh_after_window_action()

## 11e FIRE OVERWATCH (15.08): the snap shot resolves inside the window answer
## — tell both players what it did (hits / wounds / models destroyed); the
## per-roll detail is in the Game Log's overwatch lines.
func _show_fire_overwatch_summary(result: Dictionary) -> void:
	var fo_summary := str(result.get("fire_overwatch_summary", ""))
	if fo_summary == "":
		return
	print("Main: %s" % fo_summary)
	ToastManager.show_toast(fo_summary, Color.ORANGE_RED, 5.0)

func _refresh_after_window_action() -> void:
	match current_phase:
		GameStateData.Phase.FIGHT:
			update_after_fight_action()
		GameStateData.Phase.SHOOTING:
			update_after_shooting_action()
		GameStateData.Phase.CHARGE:
			update_after_charge_action()
		GameStateData.Phase.COMMAND:
			update_after_command_action()
		_:
			# The answer may have completed the phase (e.g. a fight_phase_end
			# follow-up embarked a unit / sent it to strategic reserves, then the
			# phase ended): redraw the tokens so the board matches the state.
			_recreate_unit_visuals()
			refresh_unit_list()
			update_ui()

func _on_army_panel_closed() -> void:
	_army_panel = null
	print("Main: Army panel closed")


func _on_army_panel_visual_changed(uid: String) -> void:
	_refresh_tokens_for_unit(uid)


func _force_redraw_all_tokens() -> void:
	if token_layer:
		for child in token_layer.get_children():
			if child is Node2D:
				# Redraw direct TokenVisual children (created by Main._create_token_visual)
				child.queue_redraw()
				# Also redraw sub-children for wrapped tokens (created by DeploymentController)
				for sub in child.get_children():
					if sub.has_method("queue_redraw"):
						sub.queue_redraw()


# --- Right-click context menu (color/label editing) ---

var _unit_context_menu: PopupMenu = null
var _context_unit_id: String = ""
# Unit ids backing the "Embarked Units" rows of the current context menu, in the
# same order they were added. A clicked embarked row maps back to its unit via
# (item_id - EMBARKED_MENU_ID_BASE).
var _context_embarked_ids: Array = []
const EMBARKED_MENU_ID_BASE := 1000

func _handle_right_click(event: InputEventMouseButton) -> void:
	# Convert screen position to world position (use event.position, same as other handlers)
	var world_pos = screen_to_world_position(event.position)

	var uid = _find_unit_at_world_pos(world_pos)
	if uid == "":
		return

	# Build/show the context menu. It only consumes the right-click when it
	# actually shows something, so a right-click that offers nothing (e.g. a
	# non-transport outside letter mode) still flows to the other handlers
	# (MovementController rotation, DeploymentController cancel).
	var menu_pos := Vector2i(int(event.global_position.x), int(event.global_position.y))
	if _show_unit_context_menu(uid, menu_pos):
		# Consume the event so other handlers (DeploymentController cancel,
		# MovementController rotation) don't also process this right-click
		get_viewport().set_input_as_handled()


# Builds and pops up the right-click context menu for `uid` at `screen_pos`.
# Returns true when a menu was actually shown. Split out of _handle_right_click
# so windowed scenarios can drive the menu with a known unit id.
#
# Menu contents:
#   * Change Color / Change Label / Unit Stats — letter visual style only
#     (these edit the letter token's appearance).
#   * "Embarked Units" section — whenever the unit is a transport carrying
#     units, regardless of visual style. Lists each passenger (name + alive/
#     total model count); clicking a row opens that unit's stats card.
func _show_unit_context_menu(uid: String, screen_pos: Vector2i) -> bool:
	var style = SettingsService.unit_visual_style if SettingsService else "classic"
	var is_letter: bool = style == "letter"

	# Passengers embarked in this transport (empty for non-transports / empty holds).
	var embarked_entries := _get_embarked_menu_entries(uid)

	# Nothing to offer: the color/label/stats items are letter-mode only, and
	# there are no embarked units to list. Leave the right-click for other handlers.
	if not is_letter and embarked_entries.is_empty():
		return false

	_context_unit_id = uid
	_context_embarked_ids.clear()

	# Remove existing context menu
	if _unit_context_menu and is_instance_valid(_unit_context_menu):
		_unit_context_menu.queue_free()

	_unit_context_menu = PopupMenu.new()
	_unit_context_menu.name = "UnitContextMenu"

	if is_letter:
		_unit_context_menu.add_item("Change Color", 0)
		_unit_context_menu.add_item("Change Label", 1)
		_unit_context_menu.add_item("Unit Stats", 2)

	# "Embarked Units" section: a labeled separator header followed by one row
	# per embarked unit. Clicking a row opens that passenger's stats card so the
	# player can both SEE who is aboard and inspect them.
	if not embarked_entries.is_empty():
		_unit_context_menu.add_separator("Embarked Units")
		for i in range(embarked_entries.size()):
			var entry: Dictionary = embarked_entries[i]
			var row_text := "  %s  (%d/%d)" % [entry["name"], entry["alive"], entry["total"]]
			_unit_context_menu.add_item(row_text, EMBARKED_MENU_ID_BASE + i)
			_context_embarked_ids.append(entry["id"])

	_unit_context_menu.id_pressed.connect(_on_unit_context_menu_pressed)
	add_child(_unit_context_menu)
	_unit_context_menu.position = screen_pos
	_unit_context_menu.popup()
	return true


# Returns display rows for the units embarked in `transport_id`, in embark order:
#   [{ "id": String, "name": String, "alive": int, "total": int }, ... ]
# Empty for non-transport units or transports with an empty hold.
func _get_embarked_menu_entries(transport_id: String) -> Array:
	var entries := []
	if not TransportManager:
		return entries
	for eid in TransportManager.get_embarked_unit_ids(transport_id):
		var eunit = GameState.get_unit(eid)
		if eunit == null or eunit.is_empty():
			continue
		var total := 0
		var alive := 0
		for m in eunit.get("models", []):
			total += 1
			if m.get("alive", true):
				alive += 1
		entries.append({
			"id": eid,
			"name": GameState.get_unit_display_name(eid),
			"alive": alive,
			"total": total,
		})
	return entries


func _on_unit_context_menu_pressed(id: int) -> void:
	# Embarked-unit rows: open the clicked passenger's stats card.
	if id >= EMBARKED_MENU_ID_BASE:
		var idx := id - EMBARKED_MENU_ID_BASE
		if idx >= 0 and idx < _context_embarked_ids.size():
			_show_unit_stats_card_popup(_context_embarked_ids[idx])
		return
	match id:
		0:  # Change Color
			_show_unit_color_picker_popup(_context_unit_id)
		1:  # Change Label
			_show_unit_label_dialog(_context_unit_id)
		2:  # Unit Stats
			_show_unit_stats_card_popup(_context_unit_id)


func _show_unit_color_picker_popup(uid: String) -> void:
	# Remove any existing picker
	var existing = get_node_or_null("UnitColorPickerPopup")
	if existing:
		existing.queue_free()

	var picker = UnitColorPickerPopup.new()
	add_child(picker)
	picker.z_index = UI_OVERLAY_Z
	var popup_pos = get_viewport().get_mouse_position()
	picker.setup(uid, popup_pos)
	picker.color_changed.connect(_on_unit_color_changed_from_popup)


func _on_unit_color_changed_from_popup(uid: String, _color: Color) -> void:
	_refresh_tokens_for_unit(uid)


func _show_unit_stats_card_popup(uid: String) -> void:
	# Remove any existing stats card
	var existing = get_node_or_null("UnitStatsCardPopup")
	if existing:
		existing.queue_free()

	var card = UnitStatsCardPopupScript.new()
	add_child(card)
	var popup_pos = get_viewport().get_mouse_position()
	card.setup(uid, popup_pos)


func _show_unit_label_dialog(uid: String) -> void:
	# Remove any existing label dialog
	var existing = get_node_or_null("UnitLabelDialog")
	if existing:
		existing.queue_free()

	var dialog = PanelContainer.new()
	dialog.name = "UnitLabelDialog"
	dialog.z_index = UI_MODAL_Z

	var style_box = StyleBoxFlat.new()
	style_box.bg_color = Color(0.08, 0.08, 0.1, 0.95)
	style_box.border_color = Color(0.8, 0.65, 0.3)
	style_box.border_width_left = 2
	style_box.border_width_right = 2
	style_box.border_width_top = 2
	style_box.border_width_bottom = 2
	style_box.corner_radius_top_left = 6
	style_box.corner_radius_top_right = 6
	style_box.corner_radius_bottom_left = 6
	style_box.corner_radius_bottom_right = 6
	style_box.content_margin_left = 12
	style_box.content_margin_right = 12
	style_box.content_margin_top = 12
	style_box.content_margin_bottom = 12
	dialog.add_theme_stylebox_override("panel", style_box)

	var vbox = VBoxContainer.new()
	vbox.add_theme_constant_override("separation", 8)
	dialog.add_child(vbox)

	var title_lbl = Label.new()
	title_lbl.text = "Custom Label"
	title_lbl.horizontal_alignment = HORIZONTAL_ALIGNMENT_CENTER
	title_lbl.add_theme_font_size_override("font_size", 18)
	title_lbl.add_theme_color_override("font_color", Color(0.8, 0.65, 0.3))
	vbox.add_child(title_lbl)

	var line_edit = LineEdit.new()
	line_edit.text = GameState.get_unit_label(uid)
	line_edit.placeholder_text = "Enter label (leave empty for auto)"
	line_edit.custom_minimum_size = Vector2(200, 30)
	line_edit.max_length = 6
	vbox.add_child(line_edit)

	var btn_row = HBoxContainer.new()
	btn_row.alignment = BoxContainer.ALIGNMENT_CENTER
	btn_row.add_theme_constant_override("separation", 8)
	vbox.add_child(btn_row)

	var ok_btn = Button.new()
	ok_btn.text = "OK"
	ok_btn.custom_minimum_size = Vector2(60, 28)
	ok_btn.pressed.connect(func():
		GameState.set_unit_label(uid, line_edit.text)
		_refresh_tokens_for_unit(uid)
		dialog.queue_free()
	)
	btn_row.add_child(ok_btn)

	var cancel_btn = Button.new()
	cancel_btn.text = "Cancel"
	cancel_btn.custom_minimum_size = Vector2(60, 28)
	cancel_btn.pressed.connect(func():
		dialog.queue_free()
	)
	btn_row.add_child(cancel_btn)

	add_child(dialog)
	var mouse_pos = get_viewport().get_mouse_position()
	dialog.position = mouse_pos
	line_edit.grab_focus()


func _find_unit_at_world_pos(world_pos: Vector2) -> String:
	if not token_layer:
		return ""

	var closest_uid: String = ""
	var closest_dist: float = INF

	for token_node in token_layer.get_children():
		# Meta may sit on the token itself (flat) or its first child (nested
		# deployment wrapper) — resolve both, same as the hover tooltip.
		var meta_node = _resolve_token_meta_node(token_node)
		if meta_node == null:
			continue
		# Skip placement previews so a right-click over a not-yet-confirmed
		# model still reaches the deployment controller (cancel/rotate).
		if "is_preview" in meta_node and meta_node.is_preview:
			continue
		var token_pos = token_node.position
		var dist = token_pos.distance_to(world_pos)
		var hit = false
		# Use base_shape.contains_point for accurate hit detection
		if meta_node.get("base_shape") and meta_node.base_shape.has_method("contains_point"):
			hit = meta_node.base_shape.contains_point(world_pos, token_pos, meta_node.rotation)
		else:
			# Fallback: distance check with generous radius (50px covers most base sizes)
			hit = dist <= 50.0
		if hit and dist < closest_dist:
			closest_dist = dist
			closest_uid = meta_node.get_meta("unit_id")

	return closest_uid


func _find_objective_at_world_pos(world_pos: Vector2) -> String:
	# Resolve a board world position to the nearest objective marker whose
	# control-radius footprint (the drawn 3"+20mm circle, ObjectiveVisual's
	# OBJECTIVE_RADIUS_INCHES) contains the point. Used by "pick on board" flows
	# that let a player click an objective marker instead of a list entry.
	var hit_radius := Measurement.inches_to_px(3.78740157)
	var best_id := ""
	var best_dist := INF
	for obj in GameState.state.get("board", {}).get("objectives", []):
		var pos = obj.get("position", null)
		if pos == null:
			continue
		if pos is Dictionary:
			pos = Vector2(pos.get("x", 0), pos.get("y", 0))
		var d: float = pos.distance_to(world_pos)
		# OBJ-GAP-2: an 11e terrain objective is drawn as its hosting AREA —
		# a click anywhere on that area picks it.
		for host_area in MissionManager._objective_host_areas_for_edition(obj):
			if Geometry2D.is_point_in_polygon(world_pos, host_area.get("polygon", PackedVector2Array())):
				d = minf(d, 0.0)
		if (d <= hit_radius or d == 0.0) and d < best_dist:
			best_dist = d
			best_id = str(obj.get("id", ""))
	return best_id


func _screen_to_world(screen_pos: Vector2):
	# Convert screen position to world coordinates through the BoardRoot transform
	if not has_node("BoardRoot"):
		return null
	var board_transform = $BoardRoot.transform
	return board_transform.affine_inverse() * screen_pos


func _refresh_tokens_for_unit(uid: String) -> void:
	if not token_layer:
		return
	for token_node in token_layer.get_children():
		if token_node.has_meta("unit_id") and token_node.get_meta("unit_id") == uid:
			if token_node.has_method("queue_redraw"):
				token_node.queue_redraw()


# ============================================================================
# Scout Phase - Model Dragging and UI (reuses MovementController visual patterns)
# ============================================================================

func _scout_find_model_at_position(world_pos: Vector2) -> Dictionary:
	"""Find a model belonging to the active scout unit at the given world position.
	Returns full model data from GameState for proper ghost visual creation.
	Checks both direct children and grandchildren of TokenLayer because
	DeploymentController creates wrapper Node2D -> TokenVisual (metadata on child)."""
	if not token_layer or _scout_active_unit_id == "":
		return {}

	var closest_model = {}
	var closest_distance = INF

	for child in token_layer.get_children():
		# The metadata node may be the direct child OR a grandchild
		# (DeploymentController nests TokenVisual inside a wrapper Node2D)
		var meta_node = child
		var visual_pos = child.position
		if not child.has_meta("unit_id") or not child.has_meta("model_id"):
			# Check first child for nested deployment tokens
			if child.get_child_count() > 0:
				var inner = child.get_child(0)
				if inner.has_meta("unit_id") and inner.has_meta("model_id"):
					meta_node = inner
				else:
					continue
			else:
				continue
		if meta_node.get_meta("unit_id") != _scout_active_unit_id:
			continue

		var model_id = meta_node.get_meta("model_id")
		var distance = world_pos.distance_to(visual_pos)

		var base_radius = 16.0
		if meta_node.has_meta("base_mm"):
			base_radius = Measurement.base_radius_px(meta_node.get_meta("base_mm"))

		if distance <= base_radius and distance < closest_distance:
			closest_distance = distance
			var unit = GameState.get_unit(_scout_active_unit_id)
			if not unit.is_empty():
				var models = unit.get("models", [])
				for model_data in models:
					if model_data.get("id", "") == model_id:
						closest_model = model_data.duplicate()
						closest_model["unit_id"] = _scout_active_unit_id
						closest_model["model_id"] = model_id
						closest_model["position"] = visual_pos
						break
			if closest_model.is_empty():
				closest_model = {
					"unit_id": _scout_active_unit_id,
					"model_id": model_id,
					"position": visual_pos,
					"base_mm": meta_node.get_meta("base_mm") if meta_node.has_meta("base_mm") else 32
				}

	return closest_model

func _scout_create_visuals() -> void:
	"""Create scout phase visual elements (ghost, path, labels) in BoardRoot space.
	Mirrors MovementController._create_path_visuals()."""
	var board_root = get_node_or_null("BoardRoot")
	if not board_root:
		return

	# Ghost visual container (same as MovementController)
	if not _scout_ghost_visual or not is_instance_valid(_scout_ghost_visual):
		_scout_ghost_visual = Node2D.new()
		_scout_ghost_visual.name = "ScoutGhostVisual"
		board_root.add_child(_scout_ghost_visual)

	# Path visual (green line from drag start to cursor, same as MovementController)
	if not _scout_path_visual or not is_instance_valid(_scout_path_visual):
		_scout_path_visual = Line2D.new()
		_scout_path_visual.name = "ScoutPathVisual"
		_scout_path_visual.width = 2.0
		_scout_path_visual.default_color = Color.GREEN
		board_root.add_child(_scout_path_visual)

	# Staged moves visualization (HumanMovementPathVisual for already-placed models)
	if not _scout_staged_path_visual or not is_instance_valid(_scout_staged_path_visual):
		var HumanMovementPathVisualScript = preload("res://scripts/HumanMovementPathVisual.gd")
		_scout_staged_path_visual = Node2D.new()
		_scout_staged_path_visual.set_script(HumanMovementPathVisualScript)
		_scout_staged_path_visual.name = "ScoutStagedPathVisual"
		board_root.add_child(_scout_staged_path_visual)

func _scout_destroy_visuals() -> void:
	"""Clean up all scout phase visual elements."""
	if _scout_ghost_visual and is_instance_valid(_scout_ghost_visual):
		_scout_ghost_visual.queue_free()
		_scout_ghost_visual = null
	if _scout_path_visual and is_instance_valid(_scout_path_visual):
		_scout_path_visual.queue_free()
		_scout_path_visual = null
	if _scout_staged_path_visual and is_instance_valid(_scout_staged_path_visual):
		_scout_staged_path_visual.queue_free()
		_scout_staged_path_visual = null
	_scout_movement_remaining_label = null

func _scout_show_ghost_visual(model: Dictionary) -> void:
	"""Create a ghost preview for the model being dragged (same as MovementController._show_ghost_visual)."""
	_scout_clear_ghost_visual()
	if not _scout_ghost_visual or not is_instance_valid(_scout_ghost_visual):
		_scout_create_visuals()

	# Create ghost token using GhostVisual (same as MovementController)
	var ghost_token = preload("res://scripts/GhostVisual.gd").new()
	ghost_token.owner_player = GameState.get_active_player()
	ghost_token.is_valid_position = true
	ghost_token.set_model_data(model)

	if model.has("rotation"):
		ghost_token.set_base_rotation(model.get("rotation", 0.0))

	ghost_token.position = Vector2.ZERO
	_scout_ghost_visual.add_child(ghost_token)
	_scout_ghost_visual.modulate = Color(1, 1, 1, 0.8)

	# Create floating movement remaining label (same as MovementController)
	_scout_movement_remaining_label = Label.new()
	_scout_movement_remaining_label.name = "ScoutMovementRemainingLabel"
	_scout_movement_remaining_label.text = ""
	_scout_movement_remaining_label.add_theme_font_size_override("font_size", 20)
	_scout_movement_remaining_label.add_theme_color_override("font_color", Color(0.2, 1.0, 0.3, 0.9))
	_scout_movement_remaining_label.horizontal_alignment = HORIZONTAL_ALIGNMENT_CENTER
	_scout_movement_remaining_label.z_index = 58
	_scout_movement_remaining_label.mouse_filter = Control.MOUSE_FILTER_IGNORE
	var base_mm = model.get("base_mm", 32)
	var base_radius_px = Measurement.base_radius_px(base_mm)
	_scout_movement_remaining_label.position = Vector2(-30, -(base_radius_px + 22))
	_scout_ghost_visual.add_child(_scout_movement_remaining_label)

func _scout_clear_ghost_visual() -> void:
	"""Remove all children from the ghost visual container."""
	if _scout_ghost_visual and is_instance_valid(_scout_ghost_visual):
		for child in _scout_ghost_visual.get_children():
			child.queue_free()
	_scout_movement_remaining_label = null

func _scout_update_ghost_position(world_pos: Vector2) -> void:
	"""Move the ghost visual to the given world position."""
	if _scout_ghost_visual and is_instance_valid(_scout_ghost_visual):
		_scout_ghost_visual.position = world_pos

func _scout_update_ghost_validity(is_valid: bool) -> void:
	"""Update the ghost visual's validity state (green vs red)."""
	if not _scout_ghost_visual or not is_instance_valid(_scout_ghost_visual):
		return
	for child in _scout_ghost_visual.get_children():
		if child.has_method("set_validity"):
			child.set_validity(is_valid)

func _scout_update_movement_remaining_label(inches_left: float, is_valid: bool) -> void:
	"""Update the floating movement remaining label (same as MovementController._update_movement_remaining_label)."""
	if not _scout_movement_remaining_label or not is_instance_valid(_scout_movement_remaining_label):
		return
	if inches_left >= 0:
		_scout_movement_remaining_label.text = "%.1f\" left" % inches_left
	else:
		_scout_movement_remaining_label.text = "%.1f\" over!" % abs(inches_left)
	# Green when valid, orange for position invalid, red when over cap
	if is_valid and inches_left >= 0:
		_scout_movement_remaining_label.add_theme_color_override("font_color", Color(0.2, 1.0, 0.3, 0.9))
	elif inches_left >= 0:
		_scout_movement_remaining_label.add_theme_color_override("font_color", Color(1.0, 0.7, 0.1, 0.9))
	else:
		_scout_movement_remaining_label.add_theme_color_override("font_color", Color(1.0, 0.2, 0.1, 0.9))

func _scout_update_path_visual(from_pos: Vector2, to_pos: Vector2, is_valid: bool) -> void:
	"""Update the path line during drag (same as MovementController._update_path_visual)."""
	if not _scout_path_visual or not is_instance_valid(_scout_path_visual):
		return
	_scout_path_visual.clear_points()
	_scout_path_visual.add_point(from_pos)
	_scout_path_visual.add_point(to_pos)
	_scout_path_visual.default_color = Color.GREEN if is_valid else Color.RED

func _scout_clear_path_visual() -> void:
	"""Clear the path line."""
	if _scout_path_visual and is_instance_valid(_scout_path_visual):
		_scout_path_visual.clear_points()

func _scout_update_staged_moves_visual() -> void:
	"""Show dashed path lines for models that have already been staged in this scout move.
	Uses HumanMovementPathVisual same as MovementController._update_movement_path_preview."""
	if not _scout_staged_path_visual or not is_instance_valid(_scout_staged_path_visual):
		return

	var phase_instance = PhaseManager.get_current_phase_instance()
	if not phase_instance or not phase_instance.get("active_scout_moves"):
		if _scout_staged_path_visual.has_method("clear_now"):
			_scout_staged_path_visual.clear_now()
		return

	var active_moves = phase_instance.active_scout_moves
	if not active_moves.has(_scout_active_unit_id):
		if _scout_staged_path_visual.has_method("clear_now"):
			_scout_staged_path_visual.clear_now()
		return

	var move_data = active_moves[_scout_active_unit_id]
	var staged_positions = move_data.get("staged_positions", {})
	var original_positions = move_data.get("original_positions", {})
	var preview_paths: Array = []

	for model_id in staged_positions:
		var orig = original_positions.get(model_id, null)
		if orig == null:
			continue
		var orig_pos = Vector2(orig.x, orig.y) if orig is Dictionary else orig
		var staged = staged_positions[model_id]
		var staged_pos = Vector2(staged.x, staged.y) if staged is Dictionary else staged

		if orig_pos.distance_to(staged_pos) > 5.0:
			var distance_inches = orig_pos.distance_to(staged_pos) / 40.0
			preview_paths.append({
				"from": orig_pos,
				"to": staged_pos,
				"distance": distance_inches
			})

	if preview_paths.is_empty():
		if _scout_staged_path_visual.has_method("clear_now"):
			_scout_staged_path_visual.clear_now()
		return

	var player = GameState.get_active_player()
	if _scout_staged_path_visual.has_method("update_planning_paths"):
		_scout_staged_path_visual.update_planning_paths(preview_paths, player, _scout_move_distance)

func _scout_handle_mouse_press(screen_pos: Vector2) -> void:
	"""Handle mouse press during scout phase - start dragging a model.
	Creates ghost visual and path line like MovementController."""
	# Check if click is on UI area
	var ui_rect = get_viewport().get_visible_rect()
	var right_hud_rect = Rect2(ui_rect.size.x - 400, 0, 400, ui_rect.size.y)
	var bottom_hud_rect = Rect2(0, ui_rect.size.y - 100, ui_rect.size.x, 100)
	if right_hud_rect.has_point(screen_pos) or bottom_hud_rect.has_point(screen_pos):
		return

	var world_pos = screen_to_world_position(screen_pos)
	var model = _scout_find_model_at_position(world_pos)
	if model.is_empty():
		return

	_scout_dragging_model = true
	_scout_drag_model_id = model.model_id
	_scout_drag_start_pos = model.position
	_scout_selected_model_data = model

	# Create visuals if needed
	_scout_create_visuals()

	# Show ghost visual at the model's current position (same as MovementController)
	_scout_show_ghost_visual(model)
	_scout_update_ghost_position(world_pos)

	print("Main: Scout drag started for model ", model.model_id, " at ", model.position)
	get_viewport().set_input_as_handled()

func _scout_handle_mouse_motion(screen_pos: Vector2) -> void:
	"""Handle mouse motion during scout phase - update ghost, path, and distance display.
	Mirrors MovementController._update_model_drag behavior."""
	if not _scout_dragging_model:
		return

	var world_pos = screen_to_world_position(screen_pos)

	# Move the visual token — handle both flat and nested (deployment) token structures
	if token_layer:
		for child in token_layer.get_children():
			var meta_node = child
			if not child.has_meta("unit_id") and child.get_child_count() > 0:
				meta_node = child.get_child(0)
			if meta_node.has_meta("unit_id") and meta_node.get_meta("unit_id") == _scout_active_unit_id \
			   and meta_node.has_meta("model_id") and meta_node.get_meta("model_id") == _scout_drag_model_id:
				child.position = world_pos
				break

	# Calculate distance
	var distance_px = _scout_drag_start_pos.distance_to(world_pos)
	var distance_inches = distance_px / 40.0
	var inches_left = _scout_move_distance - distance_inches
	var is_within_range = distance_inches <= _scout_move_distance + 0.02

	# Check board bounds
	var board_width_px = GameState.state.board.size.width * 40.0
	var board_height_px = GameState.state.board.size.height * 40.0
	var out_of_bounds = world_pos.x < 0 or world_pos.x > board_width_px or world_pos.y < 0 or world_pos.y > board_height_px

	var is_valid = is_within_range and not out_of_bounds

	# Update ghost visual (same as MovementController)
	_scout_update_ghost_position(world_pos)
	_scout_update_ghost_validity(is_valid)

	# Update path line from start to cursor (same as MovementController)
	_scout_update_path_visual(_scout_drag_start_pos, world_pos, is_valid)

	# Update floating movement remaining label (same as MovementController)
	_scout_update_movement_remaining_label(inches_left, is_valid)

	# Update status bar with distance info (matches movement phase format)
	if is_valid:
		status_label.text = "Scout: %.1f\" / %d\" (%.1f\" remaining)" % [distance_inches, int(_scout_move_distance), inches_left]
	else:
		if not is_within_range:
			status_label.text = "Scout: %.1f\" exceeds %d\" range!" % [distance_inches, int(_scout_move_distance)]
		elif out_of_bounds:
			status_label.text = "Scout: Cannot move beyond the board edge"

func _scout_handle_mouse_release(screen_pos: Vector2) -> void:
	"""Handle mouse release during scout phase - commit model position.
	Validates and shows staged move visualization like MovementController."""
	if not _scout_dragging_model:
		return

	var world_pos = screen_to_world_position(screen_pos)
	_scout_dragging_model = false

	# Clear drag visuals
	_scout_clear_ghost_visual()
	_scout_clear_path_visual()

	# Send SET_SCOUT_MODEL_DEST action
	var action = {
		"type": "SET_SCOUT_MODEL_DEST",
		"unit_id": _scout_active_unit_id,
		"model_id": _scout_drag_model_id,
		"destination": {"x": world_pos.x, "y": world_pos.y},
		"player": GameState.get_active_player()
	}

	var result = NetworkIntegration.route_action(action)
	if result.get("success", false):
		print("Main: Scout model %s moved to %s" % [_scout_drag_model_id, str(world_pos)])
		status_label.text = "Scout move: Model placed. Drag more models or Confirm/Skip."
		# Update staged moves visualization (shows dashed paths for placed models)
		_scout_update_staged_moves_visual()
	else:
		# Move visual token back to original position on failure
		print("Main: Scout model move failed: ", result.get("errors", []))
		status_label.text = "Invalid: " + str(result.get("errors", ["Move rejected"]))
		if token_layer:
			for child in token_layer.get_children():
				var meta_node = child
				if not child.has_meta("unit_id") and child.get_child_count() > 0:
					meta_node = child.get_child(0)
				if meta_node.has_meta("unit_id") and meta_node.get_meta("unit_id") == _scout_active_unit_id \
				   and meta_node.has_meta("model_id") and meta_node.get_meta("model_id") == _scout_drag_model_id:
					child.position = _scout_drag_start_pos
					break

	_scout_drag_model_id = ""
	_scout_selected_model_data = {}
	get_viewport().set_input_as_handled()

func _setup_scout_unit_card_buttons(unit_id: String) -> void:
	"""Configure the unit card buttons for scout move confirm/skip.
	Uses same button layout as movement phase (Confirm Move / Reset Unit)."""
	var unit_data = GameState.get_unit(unit_id)
	if unit_data.is_empty():
		return

	var unit_name = unit_data.get("meta", {}).get("name", unit_id)
	var scout_dist = GameState.get_scout_distance(unit_id)
	unit_name_label.text = "%s [Scout %d\"]" % [unit_name, int(scout_dist)]
	models_label.text = "Drag models to move (up to %d\", must end >9\" from enemies)" % int(scout_dist)

	# Configure buttons (same layout as movement phase)
	confirm_button.visible = true
	confirm_button.text = "Confirm Move"
	confirm_button.disabled = false

	reset_button.visible = true
	reset_button.text = "Skip Scout"
	reset_button.disabled = false

	undo_button.visible = false

	# Disconnect any existing connections
	if confirm_button.pressed.is_connected(_on_scout_confirm_pressed):
		confirm_button.pressed.disconnect(_on_scout_confirm_pressed)
	if reset_button.pressed.is_connected(_on_scout_skip_pressed):
		reset_button.pressed.disconnect(_on_scout_skip_pressed)

	# Connect to scout-specific handlers
	confirm_button.pressed.connect(_on_scout_confirm_pressed)
	reset_button.pressed.connect(_on_scout_skip_pressed)

	unit_card.visible = true

func _on_scout_confirm_pressed() -> void:
	"""Confirm the scout move for the active unit.
	Shows confirmed path visual before cleanup (same as MovementController)."""
	# If our cached active-unit was cleared (e.g. by a re-select that hit a
	# BEGIN_SCOUT_MOVE rejection), recover it from the phase before bailing.
	# Without this, the click is a silent no-op while the player's tokens
	# remain visually moved — producing the "visual ≠ state" bug.
	var unit_id := _scout_active_unit_id
	if unit_id == "":
		var phase_instance = PhaseManager.get_current_phase_instance()
		if phase_instance and phase_instance.get("active_scout_moves"):
			var moves: Dictionary = phase_instance.active_scout_moves
			if not moves.is_empty():
				unit_id = str(moves.keys()[0])
				_scout_active_unit_id = unit_id
				print("Main: Recovered _scout_active_unit_id from phase: ", unit_id)
	if unit_id == "":
		print("Main: Scout confirm pressed with no active unit; snapping visuals back to state to avoid visual/state drift.")
		_sync_all_token_positions()
		return

	# Show confirmed movement paths before cleanup (same as MovementController._show_confirmed_movement_paths)
	_scout_show_confirmed_paths()

	var action = {
		"type": "CONFIRM_SCOUT_MOVE",
		"unit_id": unit_id,
		"player": GameState.get_active_player()
	}

	var result = NetworkIntegration.route_action(action)
	if result.get("success", false):
		print("Main: Scout move confirmed for ", unit_id)
		_scout_cleanup_after_move()
		_recreate_unit_visuals()
		refresh_unit_list()
		status_label.text = "Scout move confirmed. Select next unit."
	else:
		var errors = result.get("errors", ["Confirm failed"])
		print("Main: Scout confirm failed: ", errors)
		status_label.text = "Error: " + str(errors)
		if has_node("/root/ToastManager"):
			get_node("/root/ToastManager").show_toast(str(errors[0]) if errors.size() > 0 else "Confirm failed", "error")
		# Critical: roll visual tokens back to authoritative state so the
		# player cannot drift into the "model appears at new spot but game
		# still targets old spot" state described in the scout bug report.
		_sync_all_token_positions()

func _scout_show_confirmed_paths() -> void:
	"""Show confirmed movement paths (hold + fade) for the scout move that was just confirmed.
	Same as MovementController._show_confirmed_movement_paths."""
	var phase_instance = PhaseManager.get_current_phase_instance()
	if not phase_instance or not phase_instance.get("active_scout_moves"):
		return

	var active_moves = phase_instance.active_scout_moves
	if not active_moves.has(_scout_active_unit_id):
		return

	var move_data = active_moves[_scout_active_unit_id]
	var staged_positions = move_data.get("staged_positions", {})
	var original_positions = move_data.get("original_positions", {})
	var confirmed_paths: Array = []

	for model_id in staged_positions:
		var orig = original_positions.get(model_id, null)
		if orig == null:
			continue
		var from_pos = Vector2(orig.x, orig.y) if orig is Dictionary else orig
		var staged = staged_positions[model_id]
		var to_pos = Vector2(staged.x, staged.y) if staged is Dictionary else staged

		if from_pos.distance_to(to_pos) > 5.0:
			confirmed_paths.append({"from": from_pos, "to": to_pos})

	if confirmed_paths.is_empty():
		return

	var board_root = get_node_or_null("BoardRoot")
	if not board_root:
		return

	var HumanMovementPathVisualScript = preload("res://scripts/HumanMovementPathVisual.gd")
	var confirmed_visual = Node2D.new()
	confirmed_visual.set_script(HumanMovementPathVisualScript)
	confirmed_visual.name = "ScoutMovementConfirmed_%d" % (randi() % 10000)
	board_root.add_child(confirmed_visual)
	confirmed_visual.show_confirmed_paths(confirmed_paths, GameState.get_active_player())

func _on_scout_skip_pressed() -> void:
	"""Skip the scout move for the active unit."""
	# Mirror _on_scout_confirm_pressed: recover the active unit from the phase
	# if our cached id was cleared, and always re-sync visuals to state on
	# the way out so a skipped unit can't be left visually offset.
	var unit_id := _scout_active_unit_id
	if unit_id == "":
		var phase_instance = PhaseManager.get_current_phase_instance()
		if phase_instance and phase_instance.get("active_scout_moves"):
			var moves: Dictionary = phase_instance.active_scout_moves
			if not moves.is_empty():
				unit_id = str(moves.keys()[0])
				_scout_active_unit_id = unit_id
	if unit_id == "":
		_sync_all_token_positions()
		return

	var action = {
		"type": "SKIP_SCOUT_MOVE",
		"unit_id": unit_id,
		"player": GameState.get_active_player()
	}

	var result = NetworkIntegration.route_action(action)
	if result.get("success", false):
		print("Main: Scout move skipped for ", unit_id)
		_scout_cleanup_after_move()
		_recreate_unit_visuals()
		refresh_unit_list()
		status_label.text = "Scout move skipped. Select next unit."
	else:
		print("Main: Scout skip failed: ", result.get("errors", []))
		status_label.text = "Error: " + str(result.get("errors", ["Skip failed"]))
		_sync_all_token_positions()

func _scout_cleanup_after_move() -> void:
	"""Clean up scout state after a move is confirmed or skipped."""
	# Disconnect button signals
	if confirm_button.pressed.is_connected(_on_scout_confirm_pressed):
		confirm_button.pressed.disconnect(_on_scout_confirm_pressed)
	if reset_button.pressed.is_connected(_on_scout_skip_pressed):
		reset_button.pressed.disconnect(_on_scout_skip_pressed)

	# Clear all visual elements
	_scout_clear_highlights()
	_scout_clear_ghost_visual()
	_scout_clear_path_visual()
	# Clear staged paths visual
	if _scout_staged_path_visual and is_instance_valid(_scout_staged_path_visual) and _scout_staged_path_visual.has_method("clear_now"):
		_scout_staged_path_visual.clear_now()

	_scout_active_unit_id = ""
	_scout_dragging_model = false
	_scout_drag_model_id = ""
	_scout_move_distance = 0.0
	_scout_selected_model_data = {}

func _scout_reset_previous_unit(previous_unit_id: String) -> void:
	"""Reset the previous scout unit's active move when selecting a different unit.
	Restores any dragged models to their original positions and cleans up phase state."""
	print("Main: Resetting previous scout unit: ", previous_unit_id)

	# Restore any visually dragged models to their original positions
	var phase_instance = PhaseManager.get_current_phase_instance()
	if phase_instance and phase_instance.get("active_scout_moves"):
		var active_moves = phase_instance.active_scout_moves
		if active_moves.has(previous_unit_id):
			var move_data = active_moves[previous_unit_id]
			var original_positions = move_data.get("original_positions", {})
			# Restore visual token positions
			if token_layer:
				for child in token_layer.get_children():
					var meta_node = child
					if not child.has_meta("unit_id") and child.get_child_count() > 0:
						meta_node = child.get_child(0)
					if meta_node.has_meta("unit_id") and meta_node.get_meta("unit_id") == previous_unit_id:
						var model_id = meta_node.get_meta("model_id") if meta_node.has_meta("model_id") else ""
						if original_positions.has(model_id):
							var orig = original_positions[model_id]
							child.position = Vector2(orig.x, orig.y)
			# Remove the active move entry so BEGIN_SCOUT_MOVE can succeed again
			active_moves.erase(previous_unit_id)

	# Clean up all visual state
	_scout_clear_highlights()
	_scout_clear_ghost_visual()
	_scout_clear_path_visual()
	if _scout_staged_path_visual and is_instance_valid(_scout_staged_path_visual) and _scout_staged_path_visual.has_method("clear_now"):
		_scout_staged_path_visual.clear_now()
	_scout_dragging_model = false
	_scout_drag_model_id = ""
	_scout_selected_model_data = {}

func _scout_highlight_active_unit(unit_id: String, scout_distance: float) -> void:
	"""Highlight the active scout unit's models and show movement range circles.
	Uses set_selected() for the pulsing gold ring (same as MovementController._highlight_unit_models)
	and creates range circles matching the movement phase style."""
	if not token_layer:
		return

	# Clear any existing scout highlights first
	_scout_clear_highlights()

	# Create visuals if needed
	_scout_create_visuals()

	var range_px = scout_distance * 40.0  # PX_PER_INCH = 40.0

	for child in token_layer.get_children():
		var meta_node = child
		if not child.has_meta("unit_id") and child.get_child_count() > 0:
			meta_node = child.get_child(0)
		if not meta_node.has_meta("unit_id") or meta_node.get_meta("unit_id") != unit_id:
			continue

		# Use set_selected for the pulsing gold ring (same as MovementController)
		if meta_node.has_method("set_selected"):
			meta_node.set_selected(true)
			meta_node.set_meta("scout_was_selected", true)

		# Add a movement range circle around each model (improved style)
		var range_circle = _scout_create_range_circle(range_px)
		range_circle.set_meta("scout_highlight", true)
		child.add_child(range_circle)

func _scout_create_range_circle(radius_px: float) -> Node2D:
	"""Create a visual circle showing scout movement range.
	Uses a dashed circle with fill matching movement phase style."""
	var container = Node2D.new()
	container.set_meta("scout_highlight", true)
	container.z_index = -1  # Draw behind models

	# Determine player color (same scheme as movement phase)
	var player = GameState.get_active_player()
	var circle_color: Color
	var fill_color: Color
	if player == 1:
		circle_color = Color(0.3, 0.6, 1.0, 0.6)  # Blue for P1
		fill_color = Color(0.3, 0.6, 1.0, 0.08)
	else:
		circle_color = Color(1.0, 0.3, 0.3, 0.6)  # Red for P2
		fill_color = Color(1.0, 0.3, 0.3, 0.08)

	# Create semi-transparent fill circle
	var fill_polygon = Polygon2D.new()
	fill_polygon.set_meta("scout_highlight", true)
	var fill_points = PackedVector2Array()
	var point_count = 64
	for i in range(point_count):
		var angle = (float(i) / point_count) * TAU
		fill_points.append(Vector2(cos(angle) * radius_px, sin(angle) * radius_px))
	fill_polygon.polygon = fill_points
	fill_polygon.color = fill_color
	container.add_child(fill_polygon)

	# Create dashed circle outline using Line2D segments
	var dash_length_deg = 5.0  # degrees per dash
	var gap_length_deg = 3.0   # degrees per gap
	var segment_deg = dash_length_deg + gap_length_deg
	var angle_deg = 0.0
	while angle_deg < 360.0:
		var dash_line = Line2D.new()
		dash_line.width = 2.0
		dash_line.default_color = circle_color
		dash_line.set_meta("scout_highlight", true)
		var start_rad = deg_to_rad(angle_deg)
		var end_rad = deg_to_rad(min(angle_deg + dash_length_deg, 360.0))
		var steps = max(2, int((end_rad - start_rad) / (TAU / 64.0)) + 1)
		for i in range(steps + 1):
			var t = float(i) / float(steps)
			var a = lerp(start_rad, end_rad, t)
			dash_line.add_point(Vector2(cos(a) * radius_px, sin(a) * radius_px))
		container.add_child(dash_line)
		angle_deg += segment_deg

	return container

func _scout_clear_highlights() -> void:
	"""Remove all scout movement range highlights and model selection."""
	if not token_layer:
		return

	for child in token_layer.get_children():
		# Check both the direct child and its inner node for nested tokens
		var meta_node = child
		if not child.has_meta("scout_was_selected") and child.get_child_count() > 0:
			var inner = child.get_child(0)
			if inner.has_meta("scout_was_selected"):
				meta_node = inner

		# Deselect models (remove pulsing gold ring)
		if meta_node.has_meta("scout_was_selected"):
			if meta_node.has_method("set_selected"):
				meta_node.set_selected(false)
			meta_node.remove_meta("scout_was_selected")

		# Remove range circle children
		var to_remove = []
		for subchild in child.get_children():
			if subchild.has_meta("scout_highlight"):
				to_remove.append(subchild)
		for node in to_remove:
			node.queue_free()

# ============================================================================
# P3-111: In-game Settings Menu (Escape key)
# ============================================================================

# NOTE (ISS-008): global hotkeys (ESC etc.) are handled in Main._input on
# purpose — they must pre-empt GUI focus and modal dialogs. Controllers
# handle their phase input in _unhandled_input unless they need to bypass a
# modal dialog (see ShootingController/FightController/ChargeController).

func _run_pause_menu_cascade(is_keyboard_escape: bool) -> bool:
	# The single "pause / open settings" cascade, shared by the Escape key AND
	# the pad View/Select button (pad_menu_action). Closes the highest-priority
	# open overlay; if nothing is open, toggles the in-game settings menu — the
	# screen with Save/Load and Return to Main Menu (the exit-the-game path).
	#
	# Returns true when the caller should mark the event handled. Returns false
	# only for the keyboard-Escape shooting defer: ShootingController owns ESC
	# while a shooter is active, so we leave the event for it. The pad's View
	# button has no such downstream handler, so it passes is_keyboard_escape =
	# false and falls straight through to the settings toggle instead.

	# Typing in a text field (the game log's note box, the unit-list filter, a save
	# name…): Escape leaves the field first, before any overlay/pause handling.
	# Without this a focused LineEdit is a keyboard trap — the phase controllers
	# skip their own ESC handling while a text input has focus (MA-41), and Main
	# defers ESC to ShootingController whenever a shooter is active, so the key
	# reached nobody. That is exactly how the removed chat pop-up soft-locked the
	# game, and any focused field could do it again.
	var focused_control = get_viewport().gui_get_focus_owner()
	if focused_control is LineEdit or focused_control is TextEdit:
		focused_control.release_focus()
		print("Main: Escape released focus from text input")
		return true

	# History browser: return to the live game before anything else.
	if _history_view_active:
		_exit_history_view()
		return true
	# T7-56: Close replay panel if open.
	if _ai_turn_replay_panel and _ai_turn_replay_panel.visible:
		_ai_turn_replay_panel.hide_panel()
		return true
	# Measuring tape: cancel the in-progress line, or exit the tool.
	if MeasuringTapeManager and MeasuringTapeManager.measure_mode_active:
		MeasuringTapeManager.cancel_or_exit()
		_update_measure_mode_hint()
		return true
	# Datasheet modal: a top overlay — Escape must close it, not stack the
	# settings menu on top. The old "Shared ESC" branch later in Main._input
	# is unreachable for ESC (this cascade consumes the event first), which
	# left keyboard players with NO way to close the datasheet at all — the
	# pad's Y toggle was the only path. Found while validating tutorial T1.
	var datasheet_modal = get_node_or_null("DatasheetModal")
	if datasheet_modal != null and datasheet_modal.visible:
		datasheet_modal.close()
		return true
	# Keyboard shortcuts card: same deal as the datasheet — it is the top
	# overlay, so ESC must dismiss it instead of stacking the settings menu
	# behind it. Its own key (Shift+/) still toggles it too; the card's footer
	# advertises both.
	if _hotkey_help_overlay and is_instance_valid(_hotkey_help_overlay):
		_toggle_hotkey_help_overlay()
		return true
	if is_keyboard_escape and shooting_controller and shooting_controller.active_shooter_id != "":
		# Let ShootingController handle ESC for deselect/cancel.
		return false
	# Close save/load dialog if open.
	if save_load_dialog and save_load_dialog.visible:
		save_load_dialog.hide()
		return true
	# Close settings menu if open, otherwise open it.
	if _settings_menu and is_instance_valid(_settings_menu):
		_settings_menu.queue_free()
		_settings_menu = null
		print("Main: Settings menu closed")
		return true
	# Open settings menu.
	_open_settings_menu()
	return true

func _open_settings_menu() -> void:
	# Shared entry point for opening the in-game settings menu (used by the
	# Escape key handler and by windowed scenarios). Idempotent: no-op if a
	# menu is already open.
	if _settings_menu and is_instance_valid(_settings_menu):
		return
	_settings_menu = SettingsMenu.new()
	_settings_menu.show_return_to_menu = true
	_settings_menu.settings_closed.connect(_on_settings_menu_closed)
	_settings_menu.save_load_requested.connect(_on_settings_save_load_requested)
	add_child(_settings_menu)
	_settings_menu.z_index = UI_MODAL_Z
	print("Main: Settings menu opened")

func _on_settings_menu_closed() -> void:
	_settings_menu = null
	print("Main: Settings menu closed")

func _on_settings_save_load_requested() -> void:
	_settings_menu = null
	if save_load_dialog:
		save_load_dialog.show_dialog()
		print("Main: Save/Load dialog opened from settings menu")


# T-104: Unit-list filter — LineEdit above the right-pane ItemList.
# Items whose display text doesn't contain the (case-insensitive) filter substring
# are removed from view. Section separators ("--- … ---") are preserved.
var _unit_list_filter_edit: LineEdit = null
var _unit_list_filter_text: String = ""

func _install_unit_list_filter() -> void:
	if _unit_list_filter_edit and is_instance_valid(_unit_list_filter_edit):
		return
	if not unit_list or not is_instance_valid(unit_list):
		return
	var parent = unit_list.get_parent()
	if parent == null:
		return
	_unit_list_filter_edit = LineEdit.new()
	_unit_list_filter_edit.name = "UnitListFilter"
	_unit_list_filter_edit.placeholder_text = "Filter units…"
	_unit_list_filter_edit.clear_button_enabled = true
	_unit_list_filter_edit.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	_unit_list_filter_edit.text_changed.connect(_on_unit_list_filter_changed)
	# WhiteDwarf theme styling
	var filter_style = StyleBoxFlat.new()
	filter_style.bg_color = Color(0.08, 0.08, 0.10, 0.95)
	filter_style.border_color = Color(WhiteDwarfTheme.WH_GOLD.r, WhiteDwarfTheme.WH_GOLD.g, WhiteDwarfTheme.WH_GOLD.b, 0.5)
	filter_style.set_border_width_all(1)
	filter_style.set_corner_radius_all(3)
	filter_style.set_content_margin_all(4)
	_unit_list_filter_edit.add_theme_stylebox_override("normal", filter_style)
	var filter_focus_style = filter_style.duplicate()
	filter_focus_style.border_color = WhiteDwarfTheme.WH_GOLD
	_unit_list_filter_edit.add_theme_stylebox_override("focus", filter_focus_style)
	_unit_list_filter_edit.add_theme_color_override("font_color", WhiteDwarfTheme.WH_PARCHMENT)
	_unit_list_filter_edit.add_theme_color_override("font_placeholder_color", Color(0.55, 0.52, 0.45))
	_unit_list_filter_edit.add_theme_color_override("caret_color", WhiteDwarfTheme.WH_GOLD)
	_unit_list_filter_edit.add_theme_font_size_override("font_size", 16)
	if FactionPalettes.FONT_RAJDHANI_SEMIBOLD:
		_unit_list_filter_edit.add_theme_font_override("font", FactionPalettes.FONT_RAJDHANI_SEMIBOLD)
	parent.add_child(_unit_list_filter_edit)
	parent.move_child(_unit_list_filter_edit, unit_list.get_index())
	print("Main: T-104 unit-list filter installed")

func _on_unit_list_filter_changed(new_text: String) -> void:
	_unit_list_filter_text = new_text.strip_edges().to_lower()
	# Re-run the inner refresh so we restore items, then apply filter
	_refresh_unit_list_inner()
	_apply_unit_list_filter()
	# DEPLOY-CYCLE: keep the being-placed unit highlighted across rebuilds.
	_reselect_deploying_unit_row()

func _apply_unit_list_filter() -> void:
	if not unit_list or not is_instance_valid(unit_list):
		return
	if _unit_list_filter_text == "":
		return
	# Group-aware filtering: a transport row and its indented "Carrying" sub-rows
	# form one group (sub-rows are tagged with metadata {_subrow:true}). A group
	# is kept if ANY row in it matches, so filtering by an embarked unit's name
	# keeps its transport, and filtering by the transport keeps its contents.
	# Rows in other phases have no sub-rows, so each is its own group — identical
	# to the previous per-row behavior.
	var count = unit_list.get_item_count()
	var to_remove: Array = []
	var i = 0
	while i < count:
		# A group spans this primary row plus any following sub-rows.
		var group_end = i + 1
		while group_end < count and _is_subrow_item(group_end):
			group_end += 1
		var group_matches = false
		for k in range(i, group_end):
			var t: String = str(unit_list.get_item_text(k)).to_lower()
			# Preserve disabled section headers ("---") so structure stays readable.
			if t.begins_with("---") or t.find(_unit_list_filter_text) != -1:
				group_matches = true
				break
		if not group_matches:
			for k in range(i, group_end):
				to_remove.append(k)
		i = group_end
	# Remove from the back so earlier indices stay valid.
	for idx in range(to_remove.size() - 1, -1, -1):
		unit_list.remove_item(to_remove[idx])

func _is_subrow_item(index: int) -> bool:
	var md = unit_list.get_item_metadata(index)
	return md is Dictionary and md.get("_subrow", false)


# ============================================================================
# Design-guidelines overlay installer (T01-T45).
# Installs every HUD overlay / panel / canonical button introduced by the
# design-guidelines task list. Factored out of _ready() so the bootstrap
# block stays scannable. Each entry is one preload + one add_child, plus
# any one-line configuration the overlay needs (visibility default, name).
# ============================================================================
func _install_design_guidelines_overlays() -> void:
	var board_root = get_node_or_null("BoardRoot")

	# Direct children of Main (CanvasLayer-anchored HUD elements).
	add_child(preload("res://scripts/ActivePlayerEdgeTint.gd").new())      # T25
	add_child(preload("res://scripts/LeftRosterStrip.gd").new())           # T37
	add_child(preload("res://scripts/UnitExhaustionTracker.gd").new())     # T09
	add_child(preload("res://scripts/DatasheetModal.gd").new())            # T39
	# T06's weapon-order panel is not installed here: it is the shooting
	# phase's resolution dock in the right HUD column (ShootingResolutionDock,
	# its ordering step), so no second, board-covering copy exists.
	add_child(preload("res://scripts/EpicChallengePanel.gd").new())        # T20
	add_child(preload("res://scripts/WoundAllocationPanel.gd").new())      # T21

	var drv := preload("res://scripts/DiceRollVisual.gd").new()
	drv.name = "DiceRollVisual"
	drv.visible = false
	add_child(drv)                                                          # T33

	# Children of BoardRoot (world-space, transforms with the board).
	if board_root != null:
		board_root.add_child(preload("res://scripts/TerrainCoverOverlay.gd").new())          # T07
		board_root.add_child(preload("res://scripts/PersistentEngagementOverlay.gd").new())  # T29
		board_root.add_child(preload("res://scripts/ThreatOverlay.gd").new())                # T10
		board_root.add_child(preload("res://scripts/LOSLineVisual.gd").new())                # T11
		board_root.add_child(preload("res://scripts/MovementRangeVisual.gd").new())          # T28
		board_root.add_child(preload("res://scripts/RulerTool.gd").new())                    # T31
		var dfb := preload("res://scripts/DamageFeedbackVisual.gd").new()
		dfb.name = "DamageFeedbackVisual"
		board_root.add_child(dfb)                                                            # T34
