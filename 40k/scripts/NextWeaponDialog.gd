extends AcceptDialog

const _WhiteDwarfTheme = preload("res://scripts/WhiteDwarfTheme.gd")

# NextWeaponDialog - Enhanced to show last weapon's results before continuing
# Displays attack summary, dice details, and remaining weapons

signal continue_confirmed(weapon_order: Array, fast_roll: bool)
signal shooting_complete_confirmed  # NEW: Signals shooting is complete (no more weapons)

var remaining_weapons: Array = []
var current_index: int = 0
var last_weapon_result: Dictionary = {}

# UI Elements
var main_vbox: VBoxContainer
var weapon_name_label: Label
var attack_summary_panel: PanelContainer
var summary_grid: GridContainer
var dice_details_button: Button
var dice_details_panel: PanelContainer
var dice_details_vbox: VBoxContainer
var remaining_weapons_list: ItemList
var continue_button: Button

func _ready() -> void:
	WhiteDwarfTheme.apply_to_dialog(self)
	title = "Weapon Resolution Complete"
	dialog_hide_on_ok = false
	min_size = DialogConstants.LARGE

	# CRITICAL: Don't hide OK button - we'll repurpose it
	# AcceptDialog needs at least one button to work properly
	get_ok_button().text = "Continue to Next Weapon"
	get_ok_button().custom_minimum_size = Vector2(300, 50)

	# Connect the OK button to our handler
	if not get_ok_button().pressed.is_connected(_on_continue_pressed):
		get_ok_button().pressed.connect(_on_continue_pressed)
	# Continuing is the only answer, so Escape / window-X / pad B give it too.
	# Hiding alone would leave the shooting sequence paused with no way to resume.
	canceled.connect(_on_continue_pressed)
	close_requested.connect(_on_continue_pressed)

	_create_ui()

func _create_ui() -> void:
	main_vbox = VBoxContainer.new()
	main_vbox.custom_minimum_size = Vector2(DialogConstants.LARGE.x - 20, 0)
	add_child(main_vbox)

	# Last weapon header
	weapon_name_label = Label.new()
	weapon_name_label.add_theme_font_size_override("font_size", 20)
	weapon_name_label.add_theme_color_override("font_color", WhiteDwarfTheme.WH_GOLD)
	weapon_name_label.horizontal_alignment = HORIZONTAL_ALIGNMENT_CENTER
	main_vbox.add_child(weapon_name_label)

	main_vbox.add_child(HSeparator.new())

	# Attack Summary Section
	var summary_label = Label.new()
	summary_label.text = "ATTACK SUMMARY"
	summary_label.add_theme_font_size_override("font_size", 18)
	main_vbox.add_child(summary_label)

	attack_summary_panel = PanelContainer.new()
	attack_summary_panel.custom_minimum_size = Vector2(DialogConstants.LARGE.x - 40, 120)
	main_vbox.add_child(attack_summary_panel)

	summary_grid = GridContainer.new()
	summary_grid.columns = 2
	attack_summary_panel.add_child(summary_grid)

	# Dice Details Toggle
	dice_details_button = Button.new()
	dice_details_button.text = "▼ Show Detailed Dice Rolls"
	dice_details_button.flat = true
	dice_details_button.pressed.connect(_on_toggle_dice_details)
	_WhiteDwarfTheme.apply_to_button(dice_details_button)
	main_vbox.add_child(dice_details_button)

	# Dice Details Panel (collapsible)
	dice_details_panel = PanelContainer.new()
	dice_details_panel.visible = false
	dice_details_panel.custom_minimum_size = Vector2(DialogConstants.LARGE.x - 40, 100)
	main_vbox.add_child(dice_details_panel)

	dice_details_vbox = VBoxContainer.new()
	dice_details_vbox.add_theme_constant_override("separation", 6)
	dice_details_panel.add_child(dice_details_vbox)

	main_vbox.add_child(HSeparator.new())

	# Remaining Weapons Section
	var remaining_label = Label.new()
	remaining_label.text = "Remaining Weapons:"
	remaining_label.add_theme_font_size_override("font_size", 18)
	main_vbox.add_child(remaining_label)

	remaining_weapons_list = ItemList.new()
	remaining_weapons_list.custom_minimum_size = Vector2(DialogConstants.LARGE.x - 40, 100)
	main_vbox.add_child(remaining_weapons_list)

	# Note: Continue button is the built-in OK button, configured in _ready()

func setup(weapons: Array, index: int, last_result: Dictionary) -> void:
	remaining_weapons = weapons
	current_index = index
	last_weapon_result = last_result

	_populate_last_weapon_summary()
	_populate_remaining_weapons()

func _populate_last_weapon_summary() -> void:
	if last_weapon_result.is_empty():
		weapon_name_label.text = "No weapon data available"
		return

	var weapon_name = last_weapon_result.get("weapon_name", "Unknown")
	var target_name = last_weapon_result.get("target_unit_name", "Unknown")
	weapon_name_label.text = "Last Weapon: %s → %s" % [weapon_name, target_name]

	# Check if weapon was skipped
	if last_weapon_result.get("skipped", false):
		var skip_reason = last_weapon_result.get("skip_reason", "Unknown reason")
		_show_skipped_message(skip_reason)
		return

	# Clear summary grid
	for child in summary_grid.get_children():
		summary_grid.remove_child(child)
		child.queue_free()

	var hits = last_weapon_result.get("hits", 0)
	var total_attacks = last_weapon_result.get("total_attacks", 0)
	var wounds = last_weapon_result.get("wounds", 0)
	var saves_failed = last_weapon_result.get("saves_failed", 0)
	var casualties = last_weapon_result.get("casualties", 0)

	# Hit Rolls Row
	_add_summary_row("🎲 Hit Rolls:", "%d %s / %d %s" % [hits, "hit" if hits == 1 else "hits", total_attacks, "shot" if total_attacks == 1 else "shots"],
		Color.GREEN if hits > 0 else Color.RED)

	# Wound Rolls Row (only if hits > 0)
	if hits > 0:
		_add_summary_row("🎯 Wound Rolls:", "%d %s / %d %s" % [wounds, "wound" if wounds == 1 else "wounds", hits, "hit" if hits == 1 else "hits"],
			Color.GREEN if wounds > 0 else Color.YELLOW)

	# Saves Row (only if wounds > 0)
	if wounds > 0:
		_add_summary_row("🛡️ Saves:", "%d failed / %d %s" % [saves_failed, wounds, "wound" if wounds == 1 else "wounds"],
			Color.ORANGE if saves_failed > 0 else Color.GREEN)

	# Casualties Row
	_add_summary_row("☠️  Casualties:", "%d destroyed" % casualties,
		Color.RED if casualties > 0 else Color.GRAY)

	# Populate dice details
	_populate_dice_details()

func _add_summary_row(label_text: String, value_text: String, color: Color) -> void:
	var label = Label.new()
	label.text = label_text
	label.add_theme_font_size_override("font_size", 18)
	summary_grid.add_child(label)

	var value = Label.new()
	value.text = value_text
	value.add_theme_font_size_override("font_size", 18)
	value.add_theme_color_override("font_color", color)
	summary_grid.add_child(value)

func _show_skipped_message(reason: String) -> void:
	# Clear summary grid
	for child in summary_grid.get_children():
		summary_grid.remove_child(child)
		child.queue_free()

	var message = Label.new()
	message.text = "⚠️ Weapon Skipped: %s" % reason
	message.add_theme_font_size_override("font_size", 18)
	message.add_theme_color_override("font_color", Color.YELLOW)
	summary_grid.add_child(message)

	# Hide dice details for skipped weapons
	dice_details_button.visible = false

func _populate_dice_details() -> void:
	if not dice_details_vbox:
		return

	for child in dice_details_vbox.get_children():
		dice_details_vbox.remove_child(child)
		child.queue_free()

	var dice_rolls = last_weapon_result.get("dice_rolls", [])
	var blocks_added := 0

	for dice_block in dice_rolls:
		var context = dice_block.get("context", "Unknown")
		var rolls_raw = dice_block.get("rolls_raw", [])
		var rolls_modified = dice_block.get("rolls_modified", [])
		var successes = dice_block.get("successes", 0)
		var threshold = dice_block.get("threshold", "")
		var rerolls = dice_block.get("rerolls", [])
		if (rerolls as Array).is_empty() and context == "to_wound":
			# Wound re-rolls (Stand Vigil / twin-linked etc.) ride a separate key.
			rerolls = dice_block.get("wound_rerolls", [])

		# Skip bookkeeping blocks with no actual dice (e.g. "resolution_start"),
		# which used to render as an empty "(need ):" line.
		var display_rolls = rolls_modified if not rolls_modified.is_empty() else rolls_raw
		if display_rolls.is_empty():
			continue
		blocks_added += 1

		# Header: "To Hit — need 5+ → 3 successes"
		var display_context = context.capitalize().replace("_", " ")
		var threshold_text = str(threshold)
		var header = Label.new()
		if threshold_text != "":
			header.text = "%s — need %s → %d successes" % [display_context, threshold_text, successes]
		else:
			header.text = "%s → %d successes" % [display_context, successes]
		header.add_theme_font_size_override("font_size", 17)
		header.add_theme_color_override("font_color", WhiteDwarfTheme.WH_PARCHMENT if successes > 0 else Color(0.7, 0.65, 0.6))
		dice_details_vbox.add_child(header)

		# Re-rolls, when present
		if not rerolls.is_empty():
			var reroll_parts: Array = []
			for reroll in rerolls:
				reroll_parts.append("%d→%d" % [reroll.original, reroll.rerolled_to])
			var reroll_label = Label.new()
			reroll_label.text = "  Re-rolled: %s" % ", ".join(reroll_parts)
			reroll_label.add_theme_font_size_override("font_size", 16)
			reroll_label.add_theme_color_override("font_color", Color(0.95, 0.85, 0.4))
			dice_details_vbox.add_child(reroll_label)

		# The dice themselves as colored pips (gold 6s, red 1s, green success,
		# gray fail) instead of a raw "[1, 3, 3, ...]" text dump.
		var threshold_int = threshold_text.to_int()
		var row = DiceRowVisual.new()
		row.set_dice(display_rolls, threshold_int, threshold_int > 0)
		dice_details_vbox.add_child(row)

	if blocks_added == 0:
		var empty_label = Label.new()
		empty_label.text = "No dice roll data available"
		dice_details_vbox.add_child(empty_label)

func _populate_remaining_weapons() -> void:
	if not remaining_weapons_list:
		return

	remaining_weapons_list.clear()

	if remaining_weapons.is_empty():
		remaining_weapons_list.add_item("No remaining weapons")
		get_ok_button().text = "Complete Shooting"
		return

	for i in range(remaining_weapons.size()):
		var weapon_assignment = remaining_weapons[i]
		var weapon_id = weapon_assignment.get("weapon_id", "")

		if weapon_id == "":
			push_error("NextWeaponDialog: Weapon at index %d has EMPTY weapon_id!" % i)
			continue

		var weapon_profile = RulesEngine.get_weapon_profile(weapon_id)
		var weapon_name = weapon_profile.get("name", weapon_id)
		var target_unit_id = weapon_assignment.get("target_unit_id", "")
		var target_unit = GameState.get_unit(target_unit_id)
		var target_name = target_unit.get("meta", {}).get("name", target_unit_id)

		remaining_weapons_list.add_item("%d. %s → %s" % [i + 1, weapon_name, target_name])
		remaining_weapons_list.set_item_metadata(i, weapon_assignment)

func _on_toggle_dice_details() -> void:
	dice_details_panel.visible = not dice_details_panel.visible
	if dice_details_panel.visible:
		dice_details_button.text = "▲ Hide Detailed Dice Rolls"
	else:
		dice_details_button.text = "▼ Show Detailed Dice Rolls"

func _on_continue_pressed() -> void:
	if is_queued_for_deletion():
		return  # already answered: one dismissal can fire several signals
	print("╔═══════════════════════════════════════════════════════════════")
	print("║ NEXT WEAPON DIALOG: CONTINUE PRESSED")
	print("║ remaining_weapons.size(): ", remaining_weapons.size())
	print("║ current_index: ", current_index)

	if remaining_weapons.is_empty():
		# No weapons remaining - this is the completion case
		print("║ No remaining weapons - completing shooting")
		print("║ Emitting shooting_complete_confirmed signal")
		print("╚═══════════════════════════════════════════════════════════════")

		# Emit signal to complete shooting (ShootingController will handle)
		emit_signal("shooting_complete_confirmed")
		hide()
		queue_free()
	else:
		# More weapons remain - continue sequence
		print("║ %d weapons remaining - continuing sequence" % remaining_weapons.size())
		print("║ Emitting continue_confirmed signal with:")
		print("║   - remaining_weapons array (size %d)" % remaining_weapons.size())
		print("║   - fast_roll = false")
		for i in range(min(3, remaining_weapons.size())):
			var weapon = remaining_weapons[i]
			print("║   Weapon %d: %s" % [i, weapon.get("weapon_id", "UNKNOWN")])
		if remaining_weapons.size() > 3:
			print("║   ... and %d more weapons" % (remaining_weapons.size() - 3))
		print("╚═══════════════════════════════════════════════════════════════")

		# Emit with fast_roll = false to continue sequential mode
		emit_signal("continue_confirmed", remaining_weapons, false)
		hide()
		queue_free()
