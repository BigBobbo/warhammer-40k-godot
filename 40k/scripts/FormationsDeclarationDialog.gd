extends AcceptDialog

# FormationsDeclarationDialog - UI for declaring pre-battle formations
# Shows options for leader attachments, transport embarkations, and reserves
# Emits formations_confirmed signal with the player's choices

signal formations_confirmed(player: int, formations: Dictionary)
# Saved Deployments: the player pre-filled this form from a saved deployment.
signal saved_deployment_selected(player: int, path: String)

const SavedDeploymentManagerScript = preload("res://scripts/SavedDeploymentManager.gd")

var declaring_player: int = 0

# Tracked declarations
var leader_attachments: Dictionary = {}  # character_id -> bodyguard_id
var transport_embarkations: Dictionary = {}  # transport_id -> [unit_ids]
var reserves: Array = []  # [{unit_id, reserve_type}]
# Issue #367: warlord designation. Empty until the player picks one (or
# auto-defaulted to the lone CHARACTER when the roster has only one).
# Required by FormationsPhase._validate_warlord_designation before
# CONFIRM_FORMATIONS will succeed for multi-CHARACTER rosters.
var warlord_id: String = ""

# UI references
var scroll_container: ScrollContainer
var content_vbox: VBoxContainer
var summary_label: RichTextLabel
# The Skip / Confirm row below the scroll panel. Kept so the D-pad focus chain
# can be re-wired after the reserves section is rebuilt (see _wire_pad_focus).
var button_bar: HBoxContainer

func _init():
	title = "Declare Battle Formations"
	min_size = Vector2(600, 500)
	WhiteDwarfTheme.apply_to_dialog(self)

func setup(player: int) -> void:
	declaring_player = player
	leader_attachments.clear()
	transport_embarkations.clear()
	reserves.clear()

	# Issue #367 fix: Main.gd instantiates this dialog via `AcceptDialog.new()`
	# + `set_script()`, which means `_init()` above never fires (the object was
	# constructed before the script was attached). Re-apply the window-level
	# setup here so the dialog actually has a min_size, themed title, and
	# gold-on-parchment chrome. Without this the dialog renders as a tiny
	# grey rectangle with an unstyled (garbled-looking) title and the children
	# added by `_build_ui()` are clipped, producing the empty-body symptom in
	# critique steps 2/6/11.
	# min_size here is only the floor — this is a PRE-BATTLE dialog (the board
	# doesn't need to stay visible), so Main shows it via
	# DialogUtils.popup_full_height, which stretches it to nearly the full
	# screen height. Deliberately no max_size cap: the popup helper owns it.
	min_size = Vector2(600, 500)
	WhiteDwarfTheme.apply_to_dialog(self)

	title = "Player %d — Declare Battle Formations" % player

	# Hide AcceptDialog's built-in OK button — we add our own inside the layout
	get_ok_button().visible = false

	# Wire the X (close) button to skip, so closing doesn't leave the game stuck
	if not close_requested.is_connected(_on_canceled):
		close_requested.connect(_on_canceled)

	# Build the UI (includes custom confirm/skip buttons)
	_build_ui()

func _build_ui() -> void:
	# Create a main vertical layout. Stable node names so tests / the MCP
	# bridge can address the procedurally-built controls by path.
	var main_vbox = VBoxContainer.new()
	main_vbox.name = "MainVBox"
	main_vbox.add_theme_constant_override("separation", 8)
	add_child(main_vbox)

	# Instruction label
	var instructions = Label.new()
	instructions.text = "Declare your battle formations before deployment begins.\nThese choices are locked in before either player deploys."
	instructions.autowrap_mode = TextServer.AUTOWRAP_WORD_SMART
	instructions.add_theme_font_size_override("font_size", 17)
	instructions.add_theme_color_override("font_color", WhiteDwarfTheme.WH_PARCHMENT)
	if FactionPalettes.FONT_RAJDHANI_SEMIBOLD:
		instructions.add_theme_font_override("font", FactionPalettes.FONT_RAJDHANI_SEMIBOLD)
	main_vbox.add_child(instructions)

	var separator = ColorRect.new()
	separator.custom_minimum_size = Vector2(0, 2)
	separator.color = Color(WhiteDwarfTheme.WH_GOLD.r, WhiteDwarfTheme.WH_GOLD.g, WhiteDwarfTheme.WH_GOLD.b, 0.4)
	separator.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	main_vbox.add_child(separator)

	scroll_container = ScrollContainer.new()
	scroll_container.custom_minimum_size = Vector2(560, 280)
	scroll_container.size_flags_vertical = Control.SIZE_EXPAND_FILL
	scroll_container.horizontal_scroll_mode = ScrollContainer.SCROLL_MODE_DISABLED
	main_vbox.add_child(scroll_container)

	content_vbox = VBoxContainer.new()
	content_vbox.add_theme_constant_override("separation", 12)
	content_vbox.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	scroll_container.add_child(content_vbox)

	# Saved Deployments: pre-fill everything below from one the player saved.
	_build_saved_deployment_section(main_vbox)

	# Build each section
	_build_sw11e_split_section()  # WP-S4: Space Wolves Old Greymanes / Let Loose the Wolves
	_build_sm11e_grant_section()  # WP-M4c: Thunderhawk Insertion / Cerebrex Logic Engine
	_build_leader_section()
	_build_warlord_section()
	_build_transport_section()
	_build_reserves_section()

	# Summary section
	var summary_sep = ColorRect.new()
	summary_sep.custom_minimum_size = Vector2(0, 2)
	summary_sep.color = Color(WhiteDwarfTheme.WH_GOLD.r, WhiteDwarfTheme.WH_GOLD.g, WhiteDwarfTheme.WH_GOLD.b, 0.4)
	summary_sep.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	main_vbox.add_child(summary_sep)

	summary_label = RichTextLabel.new()
	summary_label.custom_minimum_size = Vector2(560, 40)
	summary_label.bbcode_enabled = true
	summary_label.fit_content = true
	main_vbox.add_child(summary_label)

	_update_summary()

	# Custom confirm/skip buttons inside the layout (AcceptDialog's built-in buttons
	# get clipped outside the visible area, so we manage our own)
	button_bar = HBoxContainer.new()
	button_bar.name = "ButtonBar"
	button_bar.add_theme_constant_override("separation", 12)
	button_bar.alignment = BoxContainer.ALIGNMENT_END
	main_vbox.add_child(button_bar)

	var skip_button = Button.new()
	skip_button.name = "SkipButton"
	skip_button.text = "Skip (No Declarations)"
	skip_button.pressed.connect(_on_canceled)
	WhiteDwarfTheme.apply_secondary_button(skip_button)
	button_bar.add_child(skip_button)

	var confirm_button = Button.new()
	confirm_button.name = "ConfirmButton"
	confirm_button.text = "Confirm Formations"
	confirm_button.pressed.connect(_on_confirmed)
	WhiteDwarfTheme.apply_primary_button(confirm_button)
	button_bar.add_child(confirm_button)

	# Steam Deck / controller: the form is much taller than the scroll panel, so
	# the D-pad has to be given an explicit route through it (see
	# ScrollFocusChain for why geometric navigation escapes the panel).
	_wire_pad_focus()

# Give the D-pad a route through the whole declaration form: every row of the
# scroll panel in order, then out to Skip / Confirm — and never out of the panel
# early. Re-run whenever the scrolled contents change (rows are freed and
# rebuilt, which invalidates the neighbour links stored on them).
func _wire_pad_focus() -> void:
	if scroll_container == null or button_bar == null:
		return
	var bar: Array = []
	for child in button_bar.get_children():
		if child is Button:
			bar.append(child)
	var rows := ScrollFocusChain.wire(scroll_container, bar)
	DebugLogger.debug("FormationsDialog: wired pad focus chain", {
		"rows": rows,
		"buttons": bar.size()
	})

## WP-S4: Codex: Space Marines (11e) Space Wolves — OLD GREYMANES (Grey
## Hunters) / LET LOOSE THE WOLVES (Wolf Guard Headtakers): "In the Declare
## Battle Formations step, you can split this unit". A Split button routes
## SW11E_SPLIT_UNIT at once (FormationsPhase / SWAbilities11e.split_diffs) and
## rebuilds this form, so the new half can be led, embarked or put in reserves.
# ========================================
# Saved Deployments — fill the form in from a saved deployment
# ========================================

var saved_deployment_picker: OptionButton = null
var saved_deployment_status: Label = null

func _build_saved_deployment_section(parent: VBoxContainer) -> void:
	"""One row above the scroll panel, shown only when this army has saved
	deployments: pick one, press Fill In, and the leaders / transports /
	reserves below are set exactly as that deployment had them. The player
	still reviews and confirms — nothing is declared until Confirm."""
	var gc = GameState.state.get("meta", {}).get("game_config", {})
	var army_file := str(gc.get("player%d_army" % declaring_player, "")) if gc is Dictionary else ""
	var entries: Array = SavedDeploymentManagerScript.list_deployments(army_file) if army_file != "" else []
	if entries.is_empty():
		return
	var row := HBoxContainer.new()
	row.name = "SavedDeploymentFillRow"
	row.add_theme_constant_override("separation", 8)
	parent.add_child(row)
	var label := Label.new()
	label.text = "Saved deployment:"
	label.add_theme_font_size_override("font_size", 16)
	label.add_theme_color_override("font_color", WhiteDwarfTheme.WH_GOLD)
	row.add_child(label)
	saved_deployment_picker = OptionButton.new()
	saved_deployment_picker.name = "SavedDeploymentFillPicker"
	saved_deployment_picker.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	var zone := str(GameState.state.get("meta", {}).get("deployment_type", gc.get("deployment", "")))
	for entry in entries:
		var label_text := str(entry["name"])
		if str(entry.get("zone", "")) != zone:
			label_text += "  (other zone)"
		saved_deployment_picker.add_item(label_text)
		saved_deployment_picker.set_item_metadata(saved_deployment_picker.item_count - 1, str(entry["path"]))
	row.add_child(saved_deployment_picker)
	var fill := Button.new()
	fill.name = "SavedDeploymentFillButton"
	fill.text = "Fill In"
	fill.tooltip_text = "Set leaders, transports and reserves as this saved deployment has them. Its unit positions are placed in the Deployment phase."
	fill.pressed.connect(_on_saved_deployment_fill_pressed)
	WhiteDwarfTheme.apply_primary_button(fill)
	row.add_child(fill)
	saved_deployment_status = Label.new()
	saved_deployment_status.name = "SavedDeploymentFillStatus"
	saved_deployment_status.autowrap_mode = TextServer.AUTOWRAP_WORD_SMART
	saved_deployment_status.add_theme_font_size_override("font_size", 15)
	saved_deployment_status.add_theme_color_override("font_color", WhiteDwarfTheme.WH_BONE)
	saved_deployment_status.text = "Pick a saved deployment to fill this form in — you can still change anything before confirming."
	parent.add_child(saved_deployment_status)
	# Top of the form (under the instructions), where it is seen first.
	parent.move_child(row, 1)
	parent.move_child(saved_deployment_status, 2)

func _on_saved_deployment_fill_pressed() -> void:
	if saved_deployment_picker == null or saved_deployment_picker.selected < 0:
		return
	var path := str(saved_deployment_picker.get_item_metadata(saved_deployment_picker.selected))
	var deployment: Dictionary = SavedDeploymentManagerScript.load_file(path)
	if deployment.is_empty():
		saved_deployment_status.text = "Could not read that saved deployment."
		return
	var choices: Dictionary = SavedDeploymentManagerScript.formations_choices(
		deployment, declaring_player, GameState.state.get("units", {}))
	var applied := apply_saved_choices(choices)
	saved_deployment_status.text = "Filled in from '%s': %d leader(s) attached, %d unit(s) embarked, %d in reserves. Its positions are placed in the Deployment phase (Place from saved)." % [
		str(deployment.get("name", "")), applied["attached"], applied["embarked"], applied["reserved"]]
	print("FormationsDialog: filled from saved deployment %s -> %s" % [path, str(applied)])
	emit_signal("saved_deployment_selected", declaring_player, path)

func _all_descendants(node: Node) -> Array:
	var out: Array = []
	for child in node.get_children():
		out.append(child)
		out.append_array(_all_descendants(child))
	return out

func apply_saved_choices(choices: Dictionary) -> Dictionary:
	"""Drive this form's own controls to match `choices` (from
	SavedDeploymentManager.formations_choices), so every cap and capacity
	check the form already applies still runs. Returns what stuck."""
	var want_leaders: Dictionary = choices.get("leader_attachments", {})
	var want_embark: Dictionary = choices.get("transport_embarkations", {})
	var want_reserves: Array = choices.get("reserves", [])

	# 1. Clear reserves + embarkations first so their caps start from empty.
	for n in _all_descendants(content_vbox):
		if n is CheckBox and n.button_pressed:
			n.button_pressed = false

	# 2. Leaders (each change rebuilds the reserves section).
	for n in _all_descendants(content_vbox):
		if n is OptionButton and n.has_meta("character_id"):
			var target := str(want_leaders.get(str(n.get_meta("character_id")), ""))
			var idx := 0
			for i in range(n.item_count):
				if str(n.get_item_metadata(i)) == target:
					idx = i
					break
			if n.selected != idx:
				n.select(idx)
				_on_leader_option_changed(idx, n)

	# 3. Embarkations.
	for n in _all_descendants(content_vbox):
		if n is CheckBox and n.has_meta("transport_id"):
			var passengers: Array = want_embark.get(str(n.get_meta("transport_id")), [])
			if str(n.get_meta("unit_id")) in passengers:
				n.button_pressed = true

	# 4. Reserves (the section was rebuilt by step 2 — look it up afresh).
	for n in _all_descendants(content_vbox):
		if n is CheckBox and n.has_meta("reserves_section") and n.has_meta("unit_id"):
			if str(n.get_meta("unit_id")) in want_reserves:
				n.button_pressed = true

	var embarked := 0
	for t in transport_embarkations:
		embarked += transport_embarkations[t].size()
	_update_summary()
	return {"attached": leader_attachments.size(), "embarked": embarked, "reserved": reserves.size()}

func _build_sw11e_split_section() -> void:
	var sw = load("res://scripts/codex/space_wolves/SWAbilities11e.gd")
	var ids: Array = sw.splittable_units(declaring_player)
	if ids.is_empty():
		return
	var section_label = Label.new()
	section_label.name = "SW11ESplitHeader"
	section_label.text = "UNIT SPLITS (SPACE WOLVES)"
	section_label.add_theme_font_size_override("font_size", 18)
	section_label.add_theme_color_override("font_color", WhiteDwarfTheme.WH_GOLD)
	content_vbox.add_child(section_label)
	var desc_label = Label.new()
	desc_label.text = "Old Greymanes / Let Loose the Wolves: split a unit into two. Split first — the form is rebuilt with the new units."
	desc_label.autowrap_mode = TextServer.AUTOWRAP_WORD_SMART
	desc_label.add_theme_font_size_override("font_size", 16)
	desc_label.add_theme_color_override("font_color", WhiteDwarfTheme.WH_BONE)
	content_vbox.add_child(desc_label)
	for uid in ids:
		var row = HBoxContainer.new()
		row.name = "SW11ESplitRow_%s" % uid
		row.add_theme_constant_override("separation", 8)
		content_vbox.add_child(row)
		var lbl = Label.new()
		lbl.text = "%s (%d models) — %s" % [GameState.get_unit_display_name(uid), GameState.get_unit(uid).get("models", []).size(), sw.display(sw.split_kind(uid))]
		lbl.custom_minimum_size = Vector2(380, 0)
		lbl.add_theme_font_size_override("font_size", 17)
		row.add_child(lbl)
		var btn = Button.new()
		btn.name = "SW11ESplit_%s" % uid
		btn.text = "Split"
		WhiteDwarfTheme.apply_secondary_button(btn)
		btn.pressed.connect(_on_sw11e_split_pressed.bind(uid))
		row.add_child(btn)

func _on_sw11e_split_pressed(unit_id: String) -> void:
	var result = NetworkIntegration.route_action({"type": "SW11E_SPLIT_UNIT", "unit_id": unit_id, "player": declaring_player})
	if result is Dictionary and not result.get("success", false) and not result.get("pending", false):
		push_warning("FormationsDialog: SW11E_SPLIT_UNIT failed for %s: %s" % [unit_id, str(result)])
	DebugLogger.info("FormationsDialog: Space Wolves split %s -> %s" % [unit_id, str(result.get("success", false)) if result is Dictionary else "?"])
	var main_scene = get_tree().current_scene if get_tree() else null
	if main_scene and main_scene.has_method("refresh_unit_list"):
		main_scene.refresh_unit_list()  # the roster panel lists the new unit
	# Rebuild the form: the split unit and its new half are listed everywhere.
	var old = get_node_or_null("MainVBox")
	if old:
		remove_child(old)
		old.queue_free()
	setup(declaring_player)

## WP-M4c: Codex: Space Marines (11e) THUNDERHAWK INSERTION (Marneus Calgar:
## a GRAVIS/PHOBOS/TACTICUS unit has Deep Strike) and CEREBREX LOGIC ENGINE
## (Caanok Var: an INFANTRY unit has Scouts 6"): "In the Declare Battle
## Formations step, you can select one friendly ADEPTUS ASTARTES ... unit".
## A picker + Apply routes SM11E_FORMATION_GRANT at once and rebuilds the form
## (the picked unit can then be declared in Deep Strike reserves).
func _build_sm11e_grant_section() -> void:
	var smc = load("res://scripts/codex/space_marines/SMAbilitiesC.gd")
	var choices: Dictionary = smc.formation_choices(declaring_player)
	if choices.is_empty():
		return
	var section_label = Label.new()
	section_label.name = "SM11EGrantHeader"
	section_label.text = "CODEX: SPACE MARINES — BATTLE FORMATIONS ABILITIES"
	section_label.add_theme_font_size_override("font_size", 18)
	section_label.add_theme_color_override("font_color", WhiteDwarfTheme.WH_GOLD)
	content_vbox.add_child(section_label)
	for hid in choices:
		for slug in choices[hid]:
			var row = HBoxContainer.new()
			row.name = "SM11EGrantRow_%s_%s" % [hid, slug]
			row.add_theme_constant_override("separation", 8)
			content_vbox.add_child(row)
			var lbl = Label.new()
			lbl.text = "%s (%s): %s" % [smc.display(str(slug)), GameState.get_unit_display_name(str(hid)),
				"select a GRAVIS/PHOBOS/TACTICUS unit — it has Deep Strike" if str(slug) == "thunderhawk_insertion" else "select an INFANTRY unit — it has Scouts 6\""]
			lbl.custom_minimum_size = Vector2(380, 0)
			lbl.autowrap_mode = TextServer.AUTOWRAP_WORD_SMART
			lbl.add_theme_font_size_override("font_size", 16)
			row.add_child(lbl)
			var opt = OptionButton.new()
			opt.name = "SM11EGrantPick_%s_%s" % [hid, slug]
			for cand in smc.formation_candidates(str(hid), str(slug)):
				opt.add_item(GameState.get_unit_display_name(str(cand)))
				opt.set_item_metadata(opt.item_count - 1, str(cand))
			row.add_child(opt)
			var btn = Button.new()
			btn.name = "SM11EGrantApply_%s_%s" % [hid, slug]
			btn.text = "Apply"
			WhiteDwarfTheme.apply_secondary_button(btn)
			btn.pressed.connect(_on_sm11e_grant_pressed.bind(str(hid), str(slug), opt))
			row.add_child(btn)

func _on_sm11e_grant_pressed(holder_id: String, slug: String, opt: OptionButton) -> void:
	if opt == null or opt.item_count == 0 or opt.selected < 0:
		return
	var unit_id := str(opt.get_item_metadata(opt.selected))
	var result = NetworkIntegration.route_action({"type": "SM11E_FORMATION_GRANT", "holder_id": holder_id, "slug": slug, "unit_id": unit_id, "player": declaring_player})
	if result is Dictionary and not result.get("success", false) and not result.get("pending", false):
		push_warning("FormationsDialog: SM11E_FORMATION_GRANT failed for %s: %s" % [unit_id, str(result)])
	DebugLogger.info("FormationsDialog: %s (%s) -> %s: %s" % [slug, holder_id, unit_id, str(result.get("success", false)) if result is Dictionary else "?"])
	var old = get_node_or_null("MainVBox")
	if old:
		remove_child(old)
		old.queue_free()
	setup(declaring_player)

func _build_leader_section() -> void:
	"""Build the leader attachment section."""
	var characters = GameState.get_characters_for_player(declaring_player)
	if characters.is_empty():
		return

	var section_label = Label.new()
	section_label.text = "LEADER ATTACHMENTS"
	section_label.add_theme_font_size_override("font_size", 18)
	section_label.add_theme_color_override("font_color", WhiteDwarfTheme.WH_GOLD)
	content_vbox.add_child(section_label)

	var desc_label = Label.new()
	desc_label.text = "Assign CHARACTER leaders to bodyguard units:"
	desc_label.add_theme_font_size_override("font_size", 16)
	desc_label.add_theme_color_override("font_color", WhiteDwarfTheme.WH_BONE)
	content_vbox.add_child(desc_label)

	for char_id in characters:
		# Use display_name so duplicate squads (e.g. "Blade Champion Alpha" vs
		# "Blade Champion Beta") are distinguishable in the attachment UI.
		var char_name = GameState.get_unit_display_name(char_id)
		var eligible = GameState.get_eligible_bodyguards_for_character(char_id)

		if eligible.is_empty():
			continue

		var row = HBoxContainer.new()
		row.add_theme_constant_override("separation", 8)
		content_vbox.add_child(row)

		var char_label = Label.new()
		char_label.text = "%s →" % char_name
		char_label.custom_minimum_size = Vector2(200, 0)
		char_label.add_theme_font_size_override("font_size", 17)
		row.add_child(char_label)

		var option_button = OptionButton.new()
		option_button.add_item("(Unattached)", 0)
		option_button.set_item_metadata(0, "")

		var idx = 1
		for bg_id in eligible:
			var bg_unit = GameState.get_unit(bg_id)
			# display_name carries the Greek-letter suffix for duplicate squads so
			# the player can tell identically-named bodyguard units apart.
			var bg_name = GameState.get_unit_display_name(bg_id)
			var model_count = bg_unit.get("models", []).size()
			option_button.add_item("%s (%d models)" % [bg_name, model_count], idx)
			option_button.set_item_metadata(idx, bg_id)
			idx += 1

		option_button.custom_minimum_size = Vector2(300, 0)
		option_button.set_meta("character_id", char_id)
		option_button.item_selected.connect(_on_leader_option_changed.bind(option_button))
		row.add_child(option_button)

func _build_warlord_section() -> void:
	"""Build the warlord designation section.
	Issue #367: FormationsPhase._validate_warlord_designation requires exactly one
	CHARACTER to be is_warlord before CONFIRM_FORMATIONS will succeed. Auto-default
	to the lone CHARACTER when only one exists."""
	var characters = GameState.get_characters_for_player(declaring_player)
	# Codex: Adeptus Custodes — Anathema Psykana: ANATHEMA PSYKANA models
	# cannot be the Warlord unless the detachment allows it (CustodesKatah.gd).
	var cus11e_katah = load("res://scripts/codex/custodes/CustodesKatah.gd")
	var cus11e_det: Array = cus11e_katah.player_detachments(declaring_player)
	characters = characters.filter(func(cid):
		var cu: Dictionary = GameState.get_unit(str(cid)).duplicate()
		cu["id"] = str(cid)
		return str(cus11e_katah.warlord_block_reason(cu, cus11e_det)) == "" \
			and str(load("res://scripts/codex/space_wolves/SWAbilities11e.gd").warlord_block_reason(cu)) == "")  # WP-S4: Force of Untamed Destruction
	if characters.is_empty():
		return

	var sep = ColorRect.new()
	sep.custom_minimum_size = Vector2(0, 2)
	sep.color = Color(WhiteDwarfTheme.WH_GOLD.r, WhiteDwarfTheme.WH_GOLD.g, WhiteDwarfTheme.WH_GOLD.b, 0.4)
	sep.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	content_vbox.add_child(sep)

	var section_label = Label.new()
	section_label.text = "WARLORD DESIGNATION"
	section_label.add_theme_font_size_override("font_size", 18)
	section_label.add_theme_color_override("font_color", WhiteDwarfTheme.WH_GOLD)
	content_vbox.add_child(section_label)

	var desc_label = Label.new()
	desc_label.text = "Choose your Warlord (one CHARACTER):"
	desc_label.add_theme_font_size_override("font_size", 16)
	desc_label.add_theme_color_override("font_color", WhiteDwarfTheme.WH_BONE)
	content_vbox.add_child(desc_label)

	var row = HBoxContainer.new()
	row.add_theme_constant_override("separation", 8)
	content_vbox.add_child(row)

	var warlord_label = Label.new()
	warlord_label.text = "Warlord:"
	warlord_label.custom_minimum_size = Vector2(200, 0)
	warlord_label.add_theme_font_size_override("font_size", 17)
	row.add_child(warlord_label)

	var option_button = OptionButton.new()
	option_button.add_item("(Auto-select)", 0)
	option_button.set_item_metadata(0, "")

	var idx = 1
	for char_id in characters:
		var char_name = GameState.get_unit_display_name(char_id)
		option_button.add_item(char_name, idx)
		option_button.set_item_metadata(idx, char_id)
		idx += 1

	# Auto-default to the lone CHARACTER if only one exists (mirrors
	# FormationsPhase._validate_warlord_designation behaviour).
	if characters.size() == 1:
		warlord_id = characters[0]
		option_button.select(1)

	option_button.custom_minimum_size = Vector2(300, 0)
	option_button.item_selected.connect(_on_warlord_option_changed.bind(option_button))
	row.add_child(option_button)

func _build_transport_section() -> void:
	"""Build the transport embarkation section."""
	var transports = GameState.get_transports_for_player(declaring_player)
	if transports.is_empty():
		return

	var sep = ColorRect.new()
	sep.custom_minimum_size = Vector2(0, 2)
	sep.color = Color(WhiteDwarfTheme.WH_GOLD.r, WhiteDwarfTheme.WH_GOLD.g, WhiteDwarfTheme.WH_GOLD.b, 0.4)
	sep.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	content_vbox.add_child(sep)

	var section_label = Label.new()
	section_label.text = "TRANSPORT EMBARKATION"
	section_label.add_theme_font_size_override("font_size", 18)
	section_label.add_theme_color_override("font_color", WhiteDwarfTheme.WH_GOLD)
	content_vbox.add_child(section_label)

	var desc_label = Label.new()
	desc_label.text = "Select units to start embarked in transports:"
	desc_label.add_theme_font_size_override("font_size", 16)
	desc_label.add_theme_color_override("font_color", WhiteDwarfTheme.WH_BONE)
	content_vbox.add_child(desc_label)

	for transport_id in transports:
		var transport = GameState.get_unit(transport_id)
		var transport_name = GameState.get_unit_display_name(transport_id)
		var capacity = transport.get("transport_data", {}).get("capacity", 0)
		var capacity_keywords = transport.get("transport_data", {}).get("capacity_keywords", [])

		var transport_label = Label.new()
		transport_label.text = "%s (Capacity: %d%s)" % [
			transport_name, capacity,
			" — %s only" % "/".join(capacity_keywords) if capacity_keywords.size() > 0 else ""
		]
		transport_label.add_theme_font_size_override("font_size", 17)
		transport_label.add_theme_color_override("font_color", WhiteDwarfTheme.WH_PARCHMENT)
		content_vbox.add_child(transport_label)

		# Show checkboxes for eligible units
		var eligible_units = _get_transport_eligible_units(transport_id)
		var transport_container = VBoxContainer.new()
		transport_container.set_meta("transport_id", transport_id)
		transport_container.set_meta("capacity", capacity)
		content_vbox.add_child(transport_container)

		for unit_id in eligible_units:
			var unit = GameState.get_unit(unit_id)
			var unit_name = GameState.get_unit_display_name(unit_id)
			# Capacity-weighted count (MEGA ARMOUR / JUMP PACK take 2 spaces)
			var model_count = _capacity_weighted_count(unit, transport)

			var checkbox = CheckBox.new()
			checkbox.text = "%s (%d models)" % [unit_name, model_count]
			checkbox.set_meta("unit_id", unit_id)
			checkbox.set_meta("model_count", model_count)
			checkbox.set_meta("transport_id", transport_id)
			checkbox.toggled.connect(_on_transport_checkbox_toggled.bind(checkbox))
			transport_container.add_child(checkbox)

func _build_reserves_section() -> void:
	"""Build the reserves declaration section.
	Characters attached to bodyguards are shown as part of the bodyguard entry.
	Unattached characters appear as independent entries."""
	var sep = ColorRect.new()
	sep.custom_minimum_size = Vector2(0, 2)
	sep.color = Color(WhiteDwarfTheme.WH_GOLD.r, WhiteDwarfTheme.WH_GOLD.g, WhiteDwarfTheme.WH_GOLD.b, 0.4)
	sep.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	sep.set_meta("reserves_section", true)
	content_vbox.add_child(sep)

	var section_label = Label.new()
	section_label.text = "STRATEGIC RESERVES / DEEP STRIKE"
	section_label.add_theme_font_size_override("font_size", 18)
	section_label.add_theme_color_override("font_color", WhiteDwarfTheme.WH_GOLD)
	section_label.set_meta("reserves_section", true)
	content_vbox.add_child(section_label)

	var total_points = GameState.get_total_army_points(declaring_player)
	var max_reserves = int(total_points * 0.50)
	var max_reserve_units = int(GameState.get_total_unit_count(declaring_player) * 0.50)

	var desc_label = Label.new()
	desc_label.text = "Place units in reserves (max 50%% of army points = %d pts, and %d unit(s)):" % [max_reserves, max_reserve_units]
	desc_label.add_theme_font_size_override("font_size", 16)
	desc_label.add_theme_color_override("font_color", WhiteDwarfTheme.WH_BONE)
	desc_label.set_meta("reserves_section", true)
	content_vbox.add_child(desc_label)

	# Build a set of character IDs that are currently attached to bodyguards
	var attached_character_ids = {}
	for char_id in leader_attachments:
		attached_character_ids[char_id] = leader_attachments[char_id]

	var units = GameState.get_units_for_player(declaring_player)
	for unit_id in units:
		var unit = units[unit_id]
		var unit_name = GameState.get_unit_display_name(unit_id)
		var unit_points = unit.get("meta", {}).get("points", 0)
		var has_deep_strike = GameState.unit_has_deep_strike(unit_id)

		# Skip characters that are attached to a bodyguard (they go with their bodyguard)
		var keywords = unit.get("meta", {}).get("keywords", [])
		if "CHARACTER" in keywords and attached_character_ids.has(unit_id):
			continue

		# Skip transports (they need to be on the board)
		if unit.has("transport_data"):
			continue

		# Determine reserve type — a bodyguard and every attached leader must all have Deep Strike (a whole-unit grant like Tellyporta covers the entire unit)
		var bodyguard_native_ds = GameState.unit_has_ability(unit_id, "Deep Strike")
		var whole_unit_grant = has_deep_strike and not bodyguard_native_ds
		var all_models_have_ds = has_deep_strike
		var combined_points = load("res://scripts/codex/orks/OrkDetachments11e.gd").reserves_points_value(unit)  # Codex: Orks (11e) Skyborne Loons (WP-O34)
		var attached_chars_text = ""

		# Check if this unit has any attached characters (bodyguard check)
		var attached_chars_on_this = []
		for char_id in leader_attachments:
			if leader_attachments[char_id] == unit_id:
				attached_chars_on_this.append(char_id)

		for char_id in attached_chars_on_this:
			var char_unit = GameState.get_unit(char_id)
			var char_name = GameState.get_unit_display_name(char_id)
			var char_points = char_unit.get("meta", {}).get("points", 0)
			combined_points += char_points
			var char_has_ds = GameState.unit_has_deep_strike(char_id)
			var char_native_ds = GameState.unit_has_ability(char_id, "Deep Strike")
			if char_has_ds and not char_native_ds:
				# A leader carrying a whole-unit Deep Strike grant (Tellyporta)
				# extends Deep Strike to every model in the combined unit.
				whole_unit_grant = true
			if not char_has_ds:
				# This leader has no Deep Strike at all, so not every model does.
				all_models_have_ds = false
			if attached_chars_text == "":
				attached_chars_text = " + %s (%d pts)" % [char_name, char_points]
			else:
				attached_chars_text += " + %s (%d pts)" % [char_name, char_points]

		# Eligible for Deep Strike if a whole-unit grant covers everyone, or
		# every model in the combined unit has the ability in its own right.
		var combined_has_ds = whole_unit_grant or all_models_have_ds
		var reserve_type_label = "Deep Strike" if combined_has_ds else "Strategic Reserves"

		var checkbox = CheckBox.new()
		if attached_chars_on_this.size() > 0:
			checkbox.text = "%s (%d pts)%s — %s" % [unit_name, unit_points, attached_chars_text, reserve_type_label]
		else:
			checkbox.text = "%s (%d pts) — %s" % [unit_name, unit_points, reserve_type_label]
		checkbox.set_meta("unit_id", unit_id)
		checkbox.set_meta("unit_points", combined_points)
		checkbox.set_meta("attached_character_ids", attached_chars_on_this)
		checkbox.set_meta("reserve_type", "deep_strike" if combined_has_ds else "strategic_reserves")
		checkbox.set_meta("reserves_section", true)
		checkbox.toggled.connect(_on_reserves_checkbox_toggled.bind(checkbox))
		content_vbox.add_child(checkbox)

func _get_transport_eligible_units(transport_id: String) -> Array:
	"""Get units that can embark in a transport."""
	var transport = GameState.get_unit(transport_id)
	var capacity_keywords = transport.get("transport_data", {}).get("capacity_keywords", [])
	var excluded_keywords = transport.get("transport_data", {}).get("excluded_keywords", [])
	var eligible = []

	var units = GameState.get_units_for_player(declaring_player)
	for unit_id in units:
		# Skip self
		if unit_id == transport_id:
			continue
		var unit = units[unit_id]
		# Skip other transports
		if unit.has("transport_data"):
			continue
		# Skip CHARACTERs that are already attached to a bodyguard (they deploy with their bodyguard)
		# Unattached characters can still embark in transports independently
		var keywords = unit.get("meta", {}).get("keywords", [])
		if "CHARACTER" in keywords and leader_attachments.has(unit_id):
			continue
		# Check keyword requirements — ALL capacity keywords must be present
		# ("22 ORKS INFANTRY models" = ORKS and INFANTRY). Mirrors
		# TransportManager._has_required_keywords / FormationsPhase validation.
		if capacity_keywords.size() > 0:
			var has_all_keywords = true
			for kw in capacity_keywords:
				if not kw in keywords:
					has_all_keywords = false
					break
			if not has_all_keywords:
				continue
		# Excluded keywords (e.g. JUMP PACK exclusions) bar embarkation entirely
		var excluded = false
		for excl_kw in excluded_keywords:
			if excl_kw in keywords:
				excluded = true
				break
		if excluded:
			continue
		eligible.append(unit_id)

	return eligible

# ========================================
# Signal Handlers
# ========================================

func _on_warlord_option_changed(index: int, option_button: OptionButton) -> void:
	# Issue #367: empty selection ("(Auto-select)") leaves warlord_id blank,
	# which lets FormationsPhase auto-default to the lone CHARACTER if there
	# is only one — and otherwise blocks confirm with a clear error.
	warlord_id = option_button.get_item_metadata(index)
	_update_summary()

func _on_leader_option_changed(index: int, option_button: OptionButton) -> void:
	var character_id = option_button.get_meta("character_id")
	var bodyguard_id = option_button.get_item_metadata(index)

	if bodyguard_id == "" or bodyguard_id == null:
		# Unattached
		leader_attachments.erase(character_id)
	else:
		# Check if this bodyguard is already assigned to another character
		for char_id in leader_attachments:
			if leader_attachments[char_id] == bodyguard_id and char_id != character_id:
				# Silently deselect the other character's assignment
				leader_attachments.erase(char_id)
				# Reset the other option button
				_reset_leader_option_for_character(char_id)
				break

		leader_attachments[character_id] = bodyguard_id

	# Remove any reserves declarations that are now invalid due to attachment changes
	# (e.g. character was in reserves independently but is now attached to a bodyguard)
	_sync_reserves_after_attachment_change()

	# Rebuild reserves section to reflect attachment changes
	_rebuild_reserves_section()

	_update_summary()

func _reset_leader_option_for_character(char_id: String) -> void:
	"""Reset an OptionButton for a character back to (Unattached)."""
	for child in content_vbox.get_children():
		if child is HBoxContainer:
			for sub_child in child.get_children():
				if sub_child is OptionButton and sub_child.has_meta("character_id"):
					if sub_child.get_meta("character_id") == char_id:
						sub_child.select(0)
						return

func _on_transport_checkbox_toggled(toggled_on: bool, checkbox: CheckBox) -> void:
	var transport_id = checkbox.get_meta("transport_id")
	var unit_id = checkbox.get_meta("unit_id")
	var model_count = checkbox.get_meta("model_count")

	if not transport_embarkations.has(transport_id):
		transport_embarkations[transport_id] = []

	if toggled_on:
		# Check capacity
		var transport = GameState.get_unit(transport_id)
		var capacity = transport.get("transport_data", {}).get("capacity", 0)
		var current_models = _get_embarked_model_count(transport_id)

		if current_models + model_count > capacity:
			checkbox.button_pressed = false
			print("FormationsDialog: Exceeds transport capacity (%d + %d > %d)" % [current_models, model_count, capacity])
			return

		# Check unit isn't already assigned elsewhere
		if _is_unit_in_use(unit_id):
			checkbox.button_pressed = false
			return

		transport_embarkations[transport_id].append(unit_id)
	else:
		transport_embarkations[transport_id].erase(unit_id)
		if transport_embarkations[transport_id].is_empty():
			transport_embarkations.erase(transport_id)

	_update_summary()

func _on_reserves_checkbox_toggled(toggled_on: bool, checkbox: CheckBox) -> void:
	var unit_id = checkbox.get_meta("unit_id")
	var reserve_type = checkbox.get_meta("reserve_type")
	var unit_points = checkbox.get_meta("unit_points")
	var attached_char_ids = checkbox.get_meta("attached_character_ids") if checkbox.has_meta("attached_character_ids") else []

	if toggled_on:
		# Check 50% point limit (Chapter Approved 2025-26)
		var total_points = GameState.get_total_army_points(declaring_player)
		var max_reserves = int(total_points * 0.50)
		var current_reserves = _get_declared_reserves_points()

		if current_reserves + unit_points > max_reserves:
			checkbox.button_pressed = false
			print("FormationsDialog: Exceeds 50%% reserves points limit (%d + %d > %d)" % [current_reserves, unit_points, max_reserves])
			return

		# Check 50% unit-count limit. An attached leader leaves the table with
		# its bodyguard, so it counts as a unit in reserves — the same maths
		# FormationsPhase._validate_declare_reserves applies, so a box that
		# ticks here is a declaration the phase will accept.
		var total_units = GameState.get_total_unit_count(declaring_player)
		var max_reserve_units = int(total_units * 0.50)
		var current_reserve_units = _get_declared_reserves_unit_count()
		var incoming_units = 1 + attached_char_ids.size()

		if current_reserve_units + incoming_units > max_reserve_units:
			checkbox.button_pressed = false
			print("FormationsDialog: Exceeds 50%% reserves unit limit (%d + %d > %d)" % [current_reserve_units, incoming_units, max_reserve_units])
			return

		# Check unit isn't already assigned elsewhere
		if _is_unit_in_use(unit_id):
			checkbox.button_pressed = false
			return

		reserves.append({
			"unit_id": unit_id,
			"reserve_type": reserve_type,
			"attached_character_ids": attached_char_ids
		})
	else:
		for i in range(reserves.size()):
			if reserves[i].get("unit_id", "") == unit_id:
				reserves.remove_at(i)
				break

	_update_summary()

func _on_confirmed() -> void:
	var formations = {
		"leader_attachments": leader_attachments,
		"transport_embarkations": transport_embarkations,
		"reserves": reserves,
		"warlord_id": warlord_id
	}
	emit_signal("formations_confirmed", declaring_player, formations)
	queue_free()

func _on_canceled() -> void:
	# Empty formations = skip
	emit_signal("formations_confirmed", declaring_player, {
		"leader_attachments": {},
		"transport_embarkations": {},
		"reserves": []
	})
	queue_free()

# ========================================
# Helper Methods
# ========================================

func _sync_reserves_after_attachment_change() -> void:
	"""Remove reserves entries for characters that are now attached to bodyguards.
	Attached characters will go with their bodyguard automatically."""
	var to_remove = []
	for i in range(reserves.size()):
		var entry_unit_id = reserves[i].get("unit_id", "")
		if leader_attachments.has(entry_unit_id):
			# This character is now attached — remove its independent reserves entry
			to_remove.append(i)
	# Remove in reverse order to maintain indices
	to_remove.reverse()
	for idx in to_remove:
		reserves.remove_at(idx)

func _rebuild_reserves_section() -> void:
	"""Remove and rebuild the reserves section to reflect attachment changes."""
	# Remove all existing reserves section UI elements
	var to_remove = []
	for child in content_vbox.get_children():
		if child.has_meta("reserves_section"):
			to_remove.append(child)
	for child in to_remove:
		content_vbox.remove_child(child)
		child.queue_free()

	# Rebuild
	_build_reserves_section()

	# Re-check any checkboxes that are still in the reserves array
	for child in content_vbox.get_children():
		if child is CheckBox and child.has_meta("reserves_section") and child.has_meta("unit_id"):
			var uid = child.get_meta("unit_id")
			for entry in reserves:
				if entry.get("unit_id", "") == uid:
					child.set_pressed_no_signal(true)
					break

	# The rows the D-pad chain pointed at were just freed — re-wire it, or the
	# controller walk dead-ends where the old reserves section used to be.
	_wire_pad_focus()

func _get_embarked_model_count(transport_id: String) -> int:
	var transport = GameState.get_unit(transport_id)
	var total = 0
	for unit_id in transport_embarkations.get(transport_id, []):
		var unit = GameState.get_unit(unit_id)
		total += _capacity_weighted_count(unit, transport)
	return total

# Capacity-weighted model count (MEGA ARMOUR / JUMP PACK models take the space
# of 2) — keeps the dialog's meter in lockstep with FormationsPhase validation.
func _capacity_weighted_count(unit: Dictionary, transport: Dictionary) -> int:
	var multipliers = transport.get("transport_data", {}).get("capacity_multipliers", {})
	var unit_keywords = unit.get("meta", {}).get("keywords", [])
	var per_model = 1
	for kw in multipliers:
		if kw in unit_keywords:
			per_model = int(multipliers[kw])
			break
	var total = 0
	for model in unit.get("models", []):
		if model.get("alive", true):
			total += per_model
	return total

func _get_declared_reserves_points() -> int:
	var total = 0
	for entry in reserves:
		var unit = GameState.get_unit(entry.get("unit_id", ""))
		total += load("res://scripts/codex/orks/OrkDetachments11e.gd").reserves_points_value(unit)  # Codex: Orks (11e) Skyborne Loons — AIRCRAFT do not count (WP-O34)
		# Include attached character points
		for char_id in entry.get("attached_character_ids", []):
			var char_unit = GameState.get_unit(char_id)
			total += char_unit.get("meta", {}).get("points", 0)
	return total

func _get_declared_reserves_unit_count() -> int:
	"""Units that would actually be in reserves: each ticked unit plus the
	leaders attached to it, which go off the table with it."""
	var total = 0
	for entry in reserves:
		total += 1 + entry.get("attached_character_ids", []).size()
	return total

func _is_unit_in_use(unit_id: String) -> bool:
	"""Check if a unit is already declared in attachments, transport, or reserves."""
	if leader_attachments.has(unit_id):
		return true
	# Check if this unit is a bodyguard that has a character attached going to reserves with it
	for char_id in leader_attachments:
		if leader_attachments[char_id] == unit_id:
			# This unit has an attached character — but that doesn't make it "in use"
			pass
	for transport_id in transport_embarkations:
		if unit_id in transport_embarkations[transport_id]:
			return true
	for entry in reserves:
		if entry.get("unit_id", "") == unit_id:
			return true
		# Also check if this unit is an attached character going with a bodyguard
		var attached_chars = entry.get("attached_character_ids", [])
		if unit_id in attached_chars:
			return true
	return false

func _update_summary() -> void:
	if not summary_label:
		return

	var text = "[b]Summary:[/b]\n"

	# Leader attachments
	if leader_attachments.size() > 0:
		text += "[color=#%s]Leaders:[/color] " % WhiteDwarfTheme.gold_hex()
		var parts = []
		for char_id in leader_attachments:
			var char_name = GameState.get_unit_display_name(char_id)
			var bg_name = GameState.get_unit_display_name(leader_attachments[char_id])
			parts.append("%s → %s" % [char_name, bg_name])
		text += ", ".join(parts) + "\n"

	# Transport embarkations
	var total_embarked = 0
	for transport_id in transport_embarkations:
		total_embarked += transport_embarkations[transport_id].size()
	if total_embarked > 0:
		text += "[color=#%s]Transports:[/color] " % WhiteDwarfTheme.gold_hex()
		var parts = []
		for transport_id in transport_embarkations:
			var transport_name = GameState.get_unit_display_name(transport_id)
			parts.append("%d unit(s) in %s" % [transport_embarkations[transport_id].size(), transport_name])
		text += ", ".join(parts) + "\n"

	# Reserves
	if reserves.size() > 0:
		text += "[color=#%s]Reserves:[/color] " % WhiteDwarfTheme.gold_hex()
		var parts = []
		var total_pts = 0
		for entry in reserves:
			var unit_name = GameState.get_unit_display_name(entry["unit_id"])
			var type_label = "DS" if entry["reserve_type"] == "deep_strike" else "SR"
			var entry_text = "%s [%s]" % [unit_name, type_label]
			total_pts += GameState.get_unit(entry["unit_id"]).get("meta", {}).get("points", 0)
			# Show attached characters
			for char_id in entry.get("attached_character_ids", []):
				var char_unit = GameState.get_unit(char_id)
				var char_name = GameState.get_unit_display_name(char_id)
				var char_pts = char_unit.get("meta", {}).get("points", 0)
				entry_text += " + %s" % char_name
				total_pts += char_pts
			parts.append(entry_text)
		var total_army = GameState.get_total_army_points(declaring_player)
		var max_pts = int(total_army * 0.50)
		text += ", ".join(parts) + " (%d/%d pts)\n" % [total_pts, max_pts]

	if leader_attachments.is_empty() and total_embarked == 0 and reserves.is_empty():
		text += "[i]No formations declared. All units will deploy individually.[/i]"

	summary_label.text = text
