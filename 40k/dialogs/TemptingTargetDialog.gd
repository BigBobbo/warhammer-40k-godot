extends AcceptDialog
class_name TemptingTargetDialog

# TemptingTargetDialog - Single-step objective selection for A Tempting Target secondary mission
#
# When Player 1 draws A Tempting Target, Player 2 must select one objective
# in No Man's Land as the "Tempting Target". Player 1 scores VP by controlling it.

signal tempting_target_resolved(objective_id: String)
signal board_pick_requested()  # player clicked "Pick on board" — CommandController arms the board pick

var nml_objectives: Array = []  # Array of { id, position, zone }
var opponent_player: int = 0

# UI references
var objective_list_container: VBoxContainer

func setup(opponent: int, objectives: Array) -> void:
	WhiteDwarfTheme.apply_to_dialog(self)
	opponent_player = opponent
	nml_objectives = objectives

	title = "A Tempting Target — Player %d Selects Objective" % opponent
	min_size = DialogConstants.MEDIUM
	get_ok_button().visible = false
	_keep_open_until_chosen()

	_build_ui()

func _build_ui() -> void:
	var main_container = VBoxContainer.new()
	main_container.name = "MainContainer"
	main_container.custom_minimum_size = Vector2(DialogConstants.MEDIUM.x - 20, 0)

	# Header
	var header = Label.new()
	header.text = "A TEMPTING TARGET"
	header.add_theme_font_size_override("font_size", 23)
	header.add_theme_color_override("font_color", Color.ORANGE)
	header.horizontal_alignment = HORIZONTAL_ALIGNMENT_CENTER
	main_container.add_child(header)

	# Flavour text
	var flavour = Label.new()
	flavour.text = "Your opponent has drawn A Tempting Target.\nSelect one objective in No Man's Land to designate as the Tempting Target."
	flavour.add_theme_font_size_override("font_size", 16)
	flavour.add_theme_color_override("font_color", Color.GRAY)
	flavour.autowrap_mode = TextServer.AUTOWRAP_WORD_SMART
	flavour.horizontal_alignment = HORIZONTAL_ALIGNMENT_CENTER
	main_container.add_child(flavour)

	main_container.add_child(HSeparator.new())

	# Instruction
	var instruction = Label.new()
	instruction.text = "Select an objective:"
	instruction.add_theme_font_size_override("font_size", 18)
	instruction.add_theme_color_override("font_color", Color.CYAN)
	main_container.add_child(instruction)

	# Scroll container for objective list
	var scroll = ScrollContainer.new()
	scroll.name = "ObjectiveScroll"
	scroll.custom_minimum_size = Vector2(DialogConstants.MEDIUM.x - 20, 150)
	scroll.size_flags_vertical = Control.SIZE_EXPAND_FILL

	objective_list_container = VBoxContainer.new()
	objective_list_container.name = "ObjectiveListContainer"
	scroll.add_child(objective_list_container)
	main_container.add_child(scroll)

	# Populate objectives
	_populate_objective_list()

	# "Pick on board" — click the objective marker on the battlefield instead of
	# picking it from the list. CommandController arms the board pick.
	var board_btn = Button.new()
	board_btn.name = "PickObjectiveOnBoard"
	board_btn.text = "Pick on board"
	board_btn.tooltip_text = "Click, then click an objective marker in No Man's Land on the battlefield"
	board_btn.custom_minimum_size = Vector2(410, 34)
	board_btn.pressed.connect(func(): board_pick_requested.emit())
	main_container.add_child(board_btn)

	add_child(main_container)

## Public entry so CommandController's board-pick can drive the same resolution
## path a list-button click uses.
func select_objective(objective_id: String) -> void:
	_on_objective_selected(objective_id)

func _populate_objective_list() -> void:
	for child in objective_list_container.get_children():
		objective_list_container.remove_child(child)
		child.queue_free()

	if nml_objectives.is_empty():
		var no_obj = Label.new()
		no_obj.text = "No objectives in No Man's Land."
		no_obj.add_theme_color_override("font_color", Color.RED)
		objective_list_container.add_child(no_obj)
		return

	for obj in nml_objectives:
		var obj_id = obj.get("id", "")
		# Positions are Dictionaries in fresh state but deserialize as Vector2
		# from saves — handle both.
		var obj_pos = obj.get("position", {})
		var pos_text = ""
		if obj_pos is Vector2:
			pos_text = " (%.0f\", %.0f\")" % [obj_pos.x, obj_pos.y]
		elif obj_pos is Dictionary and obj_pos.has("x") and obj_pos.has("y"):
			pos_text = " (%.0f\", %.0f\")" % [obj_pos.get("x", 0), obj_pos.get("y", 0)]

		var btn = Button.new()
		btn.name = "Pick_%s" % obj_id
		btn.text = "%s%s" % [obj_id.replace("obj_", "Objective ").to_upper(), pos_text]
		btn.custom_minimum_size = Vector2(410, 40)
		btn.pressed.connect(_on_objective_selected.bind(obj_id))
		objective_list_container.add_child(btn)

func _on_objective_selected(objective_id: String) -> void:
	print("TemptingTargetDialog: Objective selected: %s" % objective_id)
	emit_signal("tempting_target_resolved", objective_id)
	hide()
	queue_free()

# This choice is mandatory, so there is nothing for Escape / pad B / the window's
# X to mean. AcceptDialog would hide itself and leave the mission without a target
# and no way to give it one, so ignore Escape / B and put the window back after X.
func _keep_open_until_chosen() -> void:
	dialog_close_on_escape = false
	canceled.connect(func():
		print("TemptingTargetDialog: closed without a choice — reopening (the choice is mandatory)")
		show.call_deferred())
