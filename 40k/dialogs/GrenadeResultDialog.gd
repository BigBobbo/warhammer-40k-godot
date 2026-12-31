extends AcceptDialog
class_name GrenadeResultDialog

# GrenadeResultDialog - Shows the results of a GRENADE stratagem roll
# Displays 6D6 results with successes (4+) highlighted and mortal wound count

signal result_acknowledged()

var _acknowledged: bool = false

func setup(result: Dictionary) -> void:
	WhiteDwarfTheme.apply_to_dialog(self)
	title = "GRENADE Result"
	min_size = DialogConstants.SMALL
	get_ok_button().text = "OK"
	get_ok_button().pressed.connect(_on_ok)
	# Escape / window-X / pad B = OK, so the unit list and the Grenade button
	# are refreshed however the result is dismissed.
	close_requested.connect(_on_ok)
	canceled.connect(_on_ok)

	var dice_rolls = result.get("dice_rolls", [])
	var mortal_wounds = result.get("mortal_wounds", 0)
	var casualties = result.get("casualties", 0)
	var message = result.get("message", "")
	var grenade_unit_id = result.get("grenade_unit_id", "")
	var target_unit_id = result.get("target_unit_id", "")

	var grenade_unit = GameState.get_unit(grenade_unit_id)
	var target_unit = GameState.get_unit(target_unit_id)
	var _grd_g_meta = grenade_unit.get("meta", {})
	var grenade_name = _grd_g_meta.get("display_name", _grd_g_meta.get("name", grenade_unit_id))
	var _grd_t_meta = target_unit.get("meta", {})
	var target_name = _grd_t_meta.get("display_name", _grd_t_meta.get("name", target_unit_id))

	var main = VBoxContainer.new()
	main.custom_minimum_size = Vector2(DialogConstants.SMALL.x - 20, 0)

	# Header
	var header = Label.new()
	header.text = "GRENADE"
	header.add_theme_font_size_override("font_size", 23)
	header.add_theme_color_override("font_color", Color.ORANGE)
	header.horizontal_alignment = HORIZONTAL_ALIGNMENT_CENTER
	main.add_child(header)

	# Unit info
	var info = Label.new()
	info.text = "%s threw a grenade at %s" % [grenade_name, target_name]
	info.add_theme_font_size_override("font_size", 17)
	info.horizontal_alignment = HORIZONTAL_ALIGNMENT_CENTER
	main.add_child(info)

	main.add_child(HSeparator.new())

	# Dice display
	var dice_label = Label.new()
	dice_label.text = "Roll 6D6 (4+ = mortal wound):"
	dice_label.add_theme_font_size_override("font_size", 17)
	main.add_child(dice_label)

	# Dice icons row
	var dice_row = HBoxContainer.new()
	dice_row.alignment = BoxContainer.ALIGNMENT_CENTER
	dice_row.add_theme_constant_override("separation", 10)

	for roll in dice_rolls:
		var v := int(roll)
		# Show each die as its d6 face icon (pips) rather than a "[n]" number,
		# matching the combat log and the rest of the game's dice visuals. 4+ is a
		# mortal wound, so passes render green and fails red (a 6 is no crit here).
		var die := TextureRect.new()
		var bg := DiceFaceIcons.color_for(v, 4, true, 7)
		die.texture = DiceFaceIcons.get_face(v, bg)
		die.stretch_mode = TextureRect.STRETCH_KEEP_ASPECT_CENTERED
		die.custom_minimum_size = Vector2(40, 40)
		die.tooltip_text = "Rolled %d" % v
		dice_row.add_child(die)

	main.add_child(dice_row)

	main.add_child(HSeparator.new())

	# Results
	var results_label = Label.new()
	if mortal_wounds > 0:
		results_label.text = "%d mortal wound%s dealt!" % [mortal_wounds, "s" if mortal_wounds != 1 else ""]
		results_label.add_theme_color_override("font_color", Color.GREEN)
	else:
		results_label.text = "No mortal wounds dealt."
		results_label.add_theme_color_override("font_color", Color.GRAY)
	results_label.add_theme_font_size_override("font_size", 20)
	results_label.horizontal_alignment = HORIZONTAL_ALIGNMENT_CENTER
	main.add_child(results_label)

	if casualties > 0:
		var cas_label = Label.new()
		cas_label.text = "%d model%s destroyed" % [casualties, "s" if casualties != 1 else ""]
		cas_label.add_theme_font_size_override("font_size", 18)
		cas_label.add_theme_color_override("font_color", Color.ORANGE_RED)
		cas_label.horizontal_alignment = HORIZONTAL_ALIGNMENT_CENTER
		main.add_child(cas_label)

	add_child(main)

func _on_ok() -> void:
	if _acknowledged:
		return
	_acknowledged = true
	emit_signal("result_acknowledged")
	hide()
	queue_free()
