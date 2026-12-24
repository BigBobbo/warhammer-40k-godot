extends SceneTree
# Parity oracle (session AI3): MissionManager's state after loading a save that has
# no "mission_manager" section. MissionManager is an autoload: its _ready runs
# initialize_default_mission() (take_and_hold; 11e initialize_dispositions_11e
# take_and_hold vs take_and_hold) over GameState's boot state
# (initialize_default_state("hammer_anvil")). GameState.load_from_snapshot calls
# MissionManager.load_state only when the save has the section (GameState.gd:1790),
# so such a load keeps the boot mission. Records the boot dump
# (MissionManager.get_state_for_save()) and, per committed fixture with no section,
# whether the dump after SaveLoadManager.load_game equals it.
#   godot --headless --path 40k -s tools/parity/export_boot_mission_goldens.gd -- \
#       --out=$PWD/web/packages/engine/test/fixtures/godot-boot-mission-goldens.json
const Lib = preload("res://tools/parity/data_goldens_lib.gd")

var _out_path := ""
var _frames := 0
var _done := false

func _initialize() -> void:
	for a in OS.get_cmdline_user_args():
		var s := str(a)
		if s.begins_with("--out="):
			_out_path = s.split("=", true, 1)[1]
	if _out_path == "":
		_out_path = "user://parity/godot-boot-mission-goldens.json"

func _process(_delta: float) -> bool:
	if _done:
		return false
	_frames += 1
	if _frames < 3:
		return false
	_done = true
	quit(_run())
	return false

func _section_absent(path: String) -> bool:
	var f = FileAccess.open(path, FileAccess.READ)
	if f == null:
		return false
	var text := f.get_as_text()
	f.close()
	if not text.strip_edges().begins_with("{"):
		return false  # a compressed save: not inspected here
	var data = JSON.parse_string(text)
	if not (data is Dictionary):
		return false
	var st = data.get("state", data)
	return st is Dictionary and not st.has("mission_manager")

func _run() -> int:
	var mm = root.get_node("MissionManager")
	var slm = root.get_node("SaveLoadManager")
	var boot: Dictionary = mm.get_state_for_save()
	var boot_json := Lib.to_json(boot)
	var fixtures := {}
	var names: Array = []
	for f in DirAccess.get_files_at("res://tests/saves/"):
		if str(f).ends_with(".w40ksave") and _section_absent("res://tests/saves/" + str(f)):
			names.append(str(f).trim_suffix(".w40ksave"))
	names.sort()
	DirAccess.make_dir_recursive_absolute(ProjectSettings.globalize_path(slm.save_directory))
	for name in names:
		for ext in [".w40ksave", ".meta"]:
			var src = "res://tests/saves/" + name + ext
			if FileAccess.file_exists(src):
				DirAccess.copy_absolute(ProjectSettings.globalize_path(src), ProjectSettings.globalize_path(slm.save_directory + name + ext))
		var ok = slm.load_game(name)
		fixtures[name] = {"loaded": bool(ok), "dump_equals_boot": Lib.to_json(mm.get_state_for_save()) == boot_json}
	var out := {"header": Lib.header("boot_mission"), "boot_mission_manager": boot, "fixtures": fixtures}
	if not Lib.write_text(_out_path, Lib.to_json(out)):
		push_error("export_boot_mission_goldens: cannot write " + _out_path)
		return 1
	print("export_boot_mission_goldens: %d fixtures -> %s" % [names.size(), _out_path])
	return 0
