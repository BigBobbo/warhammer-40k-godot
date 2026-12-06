extends AcceptDialog
class_name SavedDeploymentsDialog

# Saved Deployments — save the board you have laid out, or load one you saved.
#
# Opened from the in-game "Deployments" button (top bar) and from the
# DEPLOYMENT PRACTICE banner. Main owns the game-side work and hands it in as
# callables, so this dialog never reaches into GameState itself:
#   build_for(player)        -> {deployment, army, error}   what "Save" writes
#   load_block_reason(player) -> ""  when that seat may load now, else why not
#   context_for(player)      -> {army_file, army_name, zone, layout}
#
# Stable node names for windowed scenarios:
#   SavedDeploymentsRoot / SavedDeploymentSeatPicker / SavedDeploymentNameEdit /
#   SavedDeploymentSaveButton / SavedDeploymentTree / SavedDeploymentDetail /
#   SavedDeploymentUseButton / SavedDeploymentDeleteButton /
#   SavedDeploymentCloseButton / SavedDeploymentStatus / SavedDeploymentContext

signal deployment_chosen(player: int, path: String)
signal deployment_saved(player: int, path: String)

const ManagerScript = preload("res://scripts/SavedDeploymentManager.gd")

const COL_NAME := 0
const COL_ZONE := 1
const COL_LAYOUT := 2
const COL_UNITS := 3
const COL_MATCH := 4

const GOOD_COLOR := Color(0.49, 0.80, 0.42)
const WARN_COLOR := Color(0.85, 0.71, 0.29)
const BAD_COLOR := Color(0.88, 0.42, 0.42)

var _seats: Array = [1]
var _player: int = 1
var _build_for: Callable
var _load_block_reason: Callable
var _context_for: Callable

var context_label: RichTextLabel = null
var seat_picker: OptionButton = null
var name_edit: LineEdit = null
var save_button: Button = null
var tree_ctl: Tree = null
var detail_label: RichTextLabel = null
var use_button: Button = null
var delete_button: Button = null
var status_label: Label = null

var _entries: Array = []
var selected_path: String = ""
var _delete_armed_path: String = ""


func setup(seats: Array, build_for: Callable, load_block_reason: Callable, context_for: Callable) -> void:
	title = "Saved Deployments"
	get_ok_button().visible = false
	dialog_hide_on_ok = false
	_seats = seats if not seats.is_empty() else [1]
	_player = int(_seats[0])
	_build_for = build_for
	_load_block_reason = load_block_reason
	_context_for = context_for
	WhiteDwarfTheme.apply_to_dialog(self)
	_build_ui()
	_refresh()


func _section_label(text: String) -> Label:
	var l := Label.new()
	l.text = text
	l.add_theme_font_size_override("font_size", 18)
	l.add_theme_color_override("font_color", WhiteDwarfTheme.WH_GOLD)
	return l


func _build_ui() -> void:
	var root := VBoxContainer.new()
	root.name = "SavedDeploymentsRoot"
	root.add_theme_constant_override("separation", 8)
	root.custom_minimum_size = Vector2(900, 0)
	add_child(root)

	var top := HBoxContainer.new()
	top.add_theme_constant_override("separation", 10)
	root.add_child(top)

	context_label = RichTextLabel.new()
	context_label.name = "SavedDeploymentContext"
	context_label.bbcode_enabled = true
	context_label.fit_content = true
	context_label.scroll_active = false
	context_label.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	top.add_child(context_label)

	seat_picker = OptionButton.new()
	seat_picker.name = "SavedDeploymentSeatPicker"
	for seat in _seats:
		seat_picker.add_item("Player %d" % int(seat))
		seat_picker.set_item_metadata(seat_picker.item_count - 1, int(seat))
	seat_picker.visible = _seats.size() > 1
	seat_picker.item_selected.connect(func(idx):
		_player = int(seat_picker.get_item_metadata(idx))
		_refresh())
	top.add_child(seat_picker)

	# --- Save ---------------------------------------------------------------
	root.add_child(_section_label("SAVE THIS DEPLOYMENT"))
	var save_row := HBoxContainer.new()
	save_row.name = "SavedDeploymentSaveRow"
	save_row.add_theme_constant_override("separation", 8)
	root.add_child(save_row)
	var name_label := Label.new()
	name_label.text = "Name:"
	save_row.add_child(name_label)
	name_edit = LineEdit.new()
	name_edit.name = "SavedDeploymentNameEdit"
	name_edit.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	name_edit.placeholder_text = "e.g. Castled left flank"
	save_row.add_child(name_edit)
	save_button = Button.new()
	save_button.name = "SavedDeploymentSaveButton"
	save_button.text = "Save Deployment"
	save_button.tooltip_text = "Record where your units are (plus reserves, transports and leaders) so you can load it again later — in practice or in a real game"
	save_button.pressed.connect(_on_save_pressed)
	WhiteDwarfTheme.apply_primary_button(save_button)
	save_row.add_child(save_button)

	# --- Load ---------------------------------------------------------------
	root.add_child(_section_label("YOUR SAVED DEPLOYMENTS FOR THIS ARMY"))
	tree_ctl = Tree.new()
	tree_ctl.name = "SavedDeploymentTree"
	# Fixed height (an expanding Tree grows the dialog to full screen height).
	tree_ctl.custom_minimum_size = Vector2(0, 240)
	tree_ctl.columns = 5
	tree_ctl.column_titles_visible = true
	tree_ctl.hide_root = true
	tree_ctl.select_mode = Tree.SELECT_ROW
	tree_ctl.set_column_title(COL_NAME, "Deployment")
	tree_ctl.set_column_title(COL_ZONE, "Zone")
	tree_ctl.set_column_title(COL_LAYOUT, "Terrain")
	tree_ctl.set_column_title(COL_UNITS, "Units")
	tree_ctl.set_column_title(COL_MATCH, "Fits this game?")
	tree_ctl.set_column_expand_ratio(COL_NAME, 4)
	tree_ctl.set_column_expand_ratio(COL_ZONE, 2)
	tree_ctl.set_column_expand_ratio(COL_LAYOUT, 3)
	tree_ctl.set_column_expand_ratio(COL_UNITS, 2)
	tree_ctl.set_column_expand_ratio(COL_MATCH, 3)
	tree_ctl.item_selected.connect(_on_row_selected)
	tree_ctl.item_activated.connect(_on_use_pressed)
	root.add_child(tree_ctl)

	detail_label = RichTextLabel.new()
	detail_label.name = "SavedDeploymentDetail"
	detail_label.bbcode_enabled = true
	detail_label.fit_content = true
	detail_label.scroll_active = false
	detail_label.custom_minimum_size = Vector2(0, 48)
	root.add_child(detail_label)

	var actions := HBoxContainer.new()
	actions.name = "SavedDeploymentActions"
	actions.add_theme_constant_override("separation", 8)
	actions.alignment = BoxContainer.ALIGNMENT_END
	root.add_child(actions)

	delete_button = Button.new()
	delete_button.name = "SavedDeploymentDeleteButton"
	delete_button.text = "Delete"
	delete_button.pressed.connect(_on_delete_pressed)
	WhiteDwarfTheme.apply_secondary_button(delete_button)
	actions.add_child(delete_button)

	var close_button := Button.new()
	close_button.name = "SavedDeploymentCloseButton"
	close_button.text = "Close"
	close_button.pressed.connect(hide)
	WhiteDwarfTheme.apply_secondary_button(close_button)
	actions.add_child(close_button)

	use_button = Button.new()
	use_button.name = "SavedDeploymentUseButton"
	use_button.text = "Use This Deployment"
	use_button.pressed.connect(_on_use_pressed)
	WhiteDwarfTheme.apply_primary_button(use_button)
	actions.add_child(use_button)

	status_label = Label.new()
	status_label.name = "SavedDeploymentStatus"
	status_label.autowrap_mode = TextServer.AUTOWRAP_WORD_SMART
	status_label.custom_minimum_size = Vector2(880, 0)
	root.add_child(status_label)


func _ctx() -> Dictionary:
	if _context_for.is_valid():
		var c = _context_for.call(_player)
		if c is Dictionary:
			return c
	return {}


func _pretty(id: String) -> String:
	return "any" if id.is_empty() else id.replace("_", " ").capitalize()


func _refresh() -> void:
	var ctx := _ctx()
	context_label.text = "[b]Player %d[/b] · %s · Zone: %s · Terrain: %s" % [
		_player, str(ctx.get("army_name", ctx.get("army_file", "?"))),
		_pretty(str(ctx.get("zone", ""))), _pretty(str(ctx.get("layout", "")))]
	if name_edit.text.strip_edges().is_empty():
		name_edit.text = str(ctx.get("default_name", ""))

	var reason := _block_reason()
	use_button.disabled = not reason.is_empty()
	use_button.tooltip_text = reason if not reason.is_empty() else "Place your units where this deployment has them"

	_entries = ManagerScript.list_deployments(str(ctx.get("army_file", "")))
	tree_ctl.clear()
	var root_item := tree_ctl.create_item()
	var keep := selected_path
	selected_path = ""
	for entry in _entries:
		var row := tree_ctl.create_item(root_item)
		var s: Dictionary = entry["summary"]
		row.set_text(COL_NAME, str(entry["name"]))
		row.set_text(COL_ZONE, _pretty(str(entry["zone"])))
		row.set_text(COL_LAYOUT, _pretty(str(entry["layout"])))
		var units_text := "%d placed" % int(s.get("placed", 0))
		if int(s.get("reserves", 0)) > 0:
			units_text += ", %d reserve" % int(s.get("reserves", 0))
		row.set_text(COL_UNITS, units_text)
		var kind := ManagerScript.match_kind(entry, str(ctx.get("zone", "")), str(ctx.get("layout", "")))
		row.set_text(COL_MATCH, ManagerScript.match_label(kind))
		row.set_custom_color(COL_MATCH, GOOD_COLOR if kind == ManagerScript.MATCH_EXACT
			else (WARN_COLOR if kind == ManagerScript.MATCH_OTHER_LAYOUT else BAD_COLOR))
		row.set_metadata(COL_NAME, str(entry["path"]))
		if str(entry["path"]) == keep:
			row.select(COL_NAME)
			selected_path = keep
	if _entries.is_empty():
		detail_label.text = "[i]No saved deployments for this army yet. Lay your units out, then press Save Deployment.[/i]"
	elif selected_path.is_empty():
		detail_label.text = "Pick a deployment to see what it holds."
	_update_buttons()


func _block_reason() -> String:
	if _load_block_reason.is_valid():
		return str(_load_block_reason.call(_player))
	return ""


func _update_buttons() -> void:
	var has_sel := not selected_path.is_empty()
	use_button.disabled = not has_sel or not _block_reason().is_empty()
	delete_button.disabled = not has_sel
	if _delete_armed_path != selected_path:
		_delete_armed_path = ""
		delete_button.text = "Delete"


func _entry_for(path: String) -> Dictionary:
	for e in _entries:
		if str(e["path"]) == path:
			return e
	return {}


func _on_row_selected() -> void:
	var item := tree_ctl.get_selected()
	if item == null:
		return
	selected_path = str(item.get_metadata(COL_NAME))
	var e := _entry_for(selected_path)
	var s: Dictionary = e.get("summary", {})
	var lines: Array = []
	lines.append("[b]%s[/b]%s" % [str(e.get("name", "")),
		("  ·  saved %s" % str(e.get("saved_at", "")).replace("T", " ")) if str(e.get("saved_at", "")) != "" else ""])
	lines.append("%d unit(s) placed · %d in reserves · %d embarked · %d leader(s) attached" % [
		int(s.get("placed", 0)), int(s.get("reserves", 0)), int(s.get("embarked", 0)), int(s.get("attached", 0))])
	var reason := _block_reason()
	if not reason.is_empty():
		lines.append("[color=#d9b54a]%s[/color]" % reason)
	detail_label.text = "\n".join(lines)
	_update_buttons()


func _on_save_pressed() -> void:
	var deployment_name := name_edit.text.strip_edges()
	if deployment_name.is_empty():
		_status("Give the deployment a name first.", BAD_COLOR)
		return
	if not _build_for.is_valid():
		return
	var built: Dictionary = _build_for.call(_player)
	if str(built.get("error", "")) != "":
		_status(str(built["error"]), BAD_COLOR)
		return
	var deployment: Dictionary = built.get("deployment", {})
	deployment["name"] = deployment_name
	var result: Dictionary = ManagerScript.save(deployment, built.get("army", {}))
	if not result.get("success", false):
		var errs: Array = result.get("errors", [])
		_status("Not saved: %s" % ("; ".join(errs.slice(0, 3)) if not errs.is_empty() else "unknown error"), BAD_COLOR)
		return
	var s := ManagerScript.summarize(deployment)
	_status("%s '%s' — %d unit(s) placed, %d in reserves." % [
		"Updated" if result.get("overwritten", false) else "Saved", deployment_name,
		int(s.get("placed", 0)), int(s.get("reserves", 0))], GOOD_COLOR)
	selected_path = str(result.get("path", ""))
	_refresh()
	emit_signal("deployment_saved", _player, str(result.get("path", "")))


func _on_use_pressed() -> void:
	if selected_path.is_empty():
		return
	var reason := _block_reason()
	if not reason.is_empty():
		_status(reason, WARN_COLOR)
		return
	emit_signal("deployment_chosen", _player, selected_path)
	hide()


func _on_delete_pressed() -> void:
	if selected_path.is_empty():
		return
	if _delete_armed_path != selected_path:
		# Two-step delete: the first press arms it, the second deletes.
		_delete_armed_path = selected_path
		delete_button.text = "Really delete?"
		return
	var e := _entry_for(selected_path)
	if ManagerScript.delete(selected_path):
		_status("Deleted '%s'." % str(e.get("name", "")), WARN_COLOR)
	else:
		_status("Could not delete '%s'." % str(e.get("name", "")), BAD_COLOR)
	selected_path = ""
	_delete_armed_path = ""
	_refresh()


func _status(text: String, color: Color) -> void:
	status_label.text = text
	status_label.add_theme_color_override("font_color", color)
	print("SavedDeploymentsDialog: %s" % text)
