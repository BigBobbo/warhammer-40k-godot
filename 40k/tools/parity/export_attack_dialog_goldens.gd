extends SceneTree

# Parity oracle for the web board's melee AttackAssignmentDialog port
# (web/packages/board/src/attack-dialog.ts, session Y4).
#
# For every Godot test save (tests/saves/*.w40ksave) and every unit there that
# FightPhase._get_eligible_melee_targets gives at least one target (the state as
# saved, phase 10 forced, a FightPhase instance NOT entered: its
# game_state_snapshot is GameState.create_snapshot()), the REAL dialog
# (res://dialogs/AttackAssignmentDialog.gd, set up exactly as
# FightController._on_attack_assignment_required does) is opened and recorded:
#   open        the plan it opens on (_apply_best_plan on the first target):
#               sections (owner, weapons, models, label, split, lines), the
#               assignments in resolution order, the per-component targets,
#               the labels (title, EligibleCountLabel, SittingOutNote,
#               GroupsHeader, SplitEngagementNote), the order rows' text and the
#               AssignmentsDisplay text
#   all/<i>     a fresh dialog, TargetList item i selected, AllToTargetButton
#   best/<i>    a fresh dialog, TargetList item i selected, BestKrumpButton
#   split/<g>   a fresh dialog, section g's Split… toggled (when it has one)
#   confirm     a fresh dialog, ConfirmButton: the attacks_confirmed payload
#               (Extra Attacks weapons auto-added per carrying component)
# The state each save was opened on is stored once per save (states[save]).
#
# Run (clean 40k/ tree; delete the .uid Godot creates afterwards unless it is
# committed):
#   export PATH="$HOME/bin:$PATH"
#   godot --headless --path 40k -s tools/parity/export_attack_dialog_goldens.gd -- --out=/tmp/aad.json
#   gzip -9 -n -c /tmp/aad.json > web/packages/board/test/fixtures/godot-attack-dialog-goldens.json.gz

const Lib = preload("res://tools/parity/data_goldens_lib.gd")
const SAVES_DIR := "res://tests/saves"
const MAX_UNITS_PER_SAVE := 6

var _out_path := ""
var _allow_dirty := false
var _only := ""
var _frames := 0
var _done := false
var _gs

func _initialize() -> void:
	for a in OS.get_cmdline_user_args():
		var s := str(a)
		if s.begins_with("--out="):
			_out_path = s.split("=", true, 1)[1]
		elif s == "--allow-dirty":
			_allow_dirty = true
		elif s.begins_with("--only="):
			_only = s.split("=", true, 1)[1]
	if _out_path == "":
		_out_path = "user://parity/godot-attack-dialog-goldens.json"

func _process(_delta: float) -> bool:
	if _done:
		return false
	_frames += 1
	if _frames < 3:
		return false
	_done = true
	quit(_run())
	return false

func _run() -> int:
	var commit := Lib.git_commit()
	if commit.ends_with("-dirty") and not _allow_dirty:
		push_error("[AadGoldens] 40k/ has local changes (%s); refusing (pass --allow-dirty to override)" % commit)
		return 3
	_gs = root.get_node("GameState")
	GameConstants.edition = 11
	var names: Array = []
	var dir := DirAccess.open(SAVES_DIR)
	if dir == null:
		push_error("[AadGoldens] cannot open %s" % SAVES_DIR)
		return 2
	for f in dir.get_files():
		if str(f).ends_with(".w40ksave") and (_only == "" or str(f).contains(_only)):
			names.append(str(f))
	names.sort()
	var states := {}
	var cases: Array = []
	for name in names:
		var st: Dictionary = root.get_node("StateSerializer").deserialize_game_state(FileAccess.get_file_as_string("%s/%s" % [SAVES_DIR, name]))
		if st.is_empty() or not st.has("units"):
			continue
		# A save whose model positions are not dictionaries (pre-migration strings) makes
		# FightPhase._units_in_engagement_range raise a script error: not a defined behaviour to copy.
		if _has_non_dict_position(st):
			print("[AadGoldens] skipped %s: a model position is not a dictionary" % name)
			continue
		st.meta["phase"] = 10
		_gs.state = st.duplicate(true)
		_gs.load_from_snapshot(_gs.state.duplicate(true))
		var phase = load("res://phases/FightPhase.gd").new()
		root.add_child(phase)
		phase.game_state_snapshot = _gs.create_snapshot()
		var units: Array = phase.game_state_snapshot.get("units", {}).keys()
		units.sort()
		var taken := 0
		for uid in units:
			if taken >= MAX_UNITS_PER_SAVE:
				break
			var u: Dictionary = phase.game_state_snapshot.units[uid]
			var back = u.get("attached_to", null)
			if back != null and str(back) != "" and str(back) != "<null>":
				continue
			var targets: Dictionary = phase._get_eligible_melee_targets(str(uid))
			if targets.is_empty():
				continue
			taken += 1
			cases.append(_case(name, phase, str(uid), targets))
		if taken > 0:
			states[name] = phase.game_state_snapshot.duplicate(true)
		phase.free()
	var out := {"header": Lib.header("attack_dialog", {"format": "w40k-attack-dialog-goldens", "format_version": 1}),
		"states": states, "cases": cases}
	if not Lib.write_text(_out_path, Lib.to_json(out)):
		return 2
	print("[AadGoldens] wrote %s (%d cases from %d saves)" % [_out_path, cases.size(), states.size()])
	return 0

func _has_non_dict_position(st: Dictionary) -> bool:
	for uid in st.units:
		for m in st.units[uid].get("models", []):
			var p = m.get("position", null)
			if p != null and not (p is Dictionary):
				return true
	return false

func _open(phase, uid: String, targets: Dictionary):
	var dialog = AcceptDialog.new()
	dialog.set_script(load("res://dialogs/AttackAssignmentDialog.gd"))
	dialog.name = "AttackAssignmentDialog"
	dialog.setup(uid, targets, phase)
	root.add_child(dialog)
	return dialog

func _close(dialog) -> void:
	if is_instance_valid(dialog):
		dialog.free()

func _label(dialog, path: String) -> String:
	var n = dialog.get_node_or_null(path)
	return str(n.text) if n != null else ""

func _snap(dialog) -> Dictionary:
	var groups: Array = []
	for g in dialog._groups:
		var lines: Array = []
		for l in g.lines:
			lines.append({"weapon": str(l.get("weapon", "")), "count": int(l.get("count", 0)), "target": str(l.get("target", ""))})
		groups.append({"owner": str(g.owner), "weapons": g.weapons.duplicate(), "models": g.models.duplicate(), "label": str(g.label), "split": bool(g.split), "lines": lines})
	var asg: Array = []
	for a in dialog.assignments:
		var models: Array = []
		for m in a.get("models", []):
			models.append(str(m))
		asg.append({"attacker": str(a.get("attacker", "")), "weapon": str(a.get("weapon", "")), "target": str(a.get("target", "")), "models": models})
	var rows: Array = []
	if dialog._order_box != null:
		for row in dialog._order_box.get_children():
			var lab = row.get_node_or_null("Label")
			if lab != null and not row.is_queued_for_deletion():
				rows.append(str(lab.text))
	var summaries: Array = []
	var target_buttons: Array = []
	for g in dialog._groups:
		summaries.append(str(g.summary.text) if g.get("summary", null) != null else "")
		target_buttons.append(str(g.target_button.text) if g.get("target_button", null) != null else "")
	return {"groups": groups, "assignments": asg, "order_rows": rows, "summaries": summaries, "target_buttons": target_buttons,
		"display": str(dialog.assignments_display.get_parsed_text()) if dialog.assignments_display != null else ""}

func _case(save_name: String, phase, uid: String, targets: Dictionary) -> Dictionary:
	var tnames := {}
	for tid in targets:
		tnames[str(tid)] = targets[tid].duplicate(true)
	var rec := {"save": save_name, "unit_id": uid, "targets": tnames, "target_order": targets.keys()}
	var d = _open(phase, uid, targets)
	var open := _snap(d)
	open["title"] = str(d.title)
	open["component_targets"] = d._component_targets.duplicate(true)
	open["eligible_label"] = _label(d, "Content/EligibleCountLabel")
	open["sitting_out"] = _label(d, "Content/SittingOutNote")
	open["groups_header"] = _label(d, "Content/GroupsHeader")
	open["split_note"] = _label(d, "Content/SplitEngagementNote")
	open["extra_attacks"] = d.extra_attacks_weapons.size()
	var split_groups: Array = []
	for gi in range(d._groups.size()):
		if d._groups[gi].get("split_button", null) != null:
			split_groups.append(gi)
	_close(d)
	rec["open"] = open
	var all_to: Array = []
	var best: Array = []
	for ti in range(targets.size()):
		var d1 = _open(phase, uid, targets)
		d1.target_list.select(ti)
		d1._on_all_to_target_pressed()
		all_to.append(_snap(d1))
		_close(d1)
		var d2 = _open(phase, uid, targets)
		d2.target_list.select(ti)
		d2._on_best_krump_pressed()
		best.append(_snap(d2))
		_close(d2)
	rec["all_to_target"] = all_to
	rec["best"] = best
	var splits := {}
	for gi in split_groups:
		var d3 = _open(phase, uid, targets)
		d3._on_split_toggled(gi)
		splits[str(gi)] = _snap(d3)
		_close(d3)
	rec["split"] = splits
	var d4 = _open(phase, uid, targets)
	var got := {"payload": null}
	d4.attacks_confirmed.connect(func(a): got.payload = a.duplicate(true))
	d4._on_confirmed()
	var confirm: Array = []
	if got.payload != null:
		for a in got.payload:
			var models: Array = []
			for m in a.get("models", []):
				models.append(str(m))
			confirm.append({"attacker": str(a.get("attacker", "")), "weapon": str(a.get("weapon", "")), "target": str(a.get("target", "")), "models": models, "has_models": a.has("models")})
	rec["confirm"] = confirm
	_close(d4)
	return rec
