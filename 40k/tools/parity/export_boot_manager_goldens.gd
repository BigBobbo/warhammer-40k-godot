extends SceneTree
# Parity oracle (session AI3): the autoload managers' state after loading a save that
# lacks their section. GameState.load_from_snapshot (GameState.gd:1770-1820) restores
# FactionAbilityManager / StratagemManager / MissionManager / UnitAbilityManager only
# `if state.has(<key>)` (and AIPlayer's ai_turn_history, MeasuringTapeManager's
# measuring_tape), so such a load keeps what the process had. In a fresh process, that is
# the managers' boot state (their _ready, over GameState's boot state).
#
# One fresh process per fixture (a manager cannot be put back to its boot state in-process:
# StratagemManager.load_state rebuilds from the loaded factions):
#   godot --headless --path 40k -s tools/parity/export_boot_manager_goldens.gd -- --fixture=<name> --out=<dir>/<name>.json
# then one merge run over the per-fixture files:
#   godot --headless --path 40k -s tools/parity/export_boot_manager_goldens.gd -- --merge=<dir> \
#       --out=$PWD/web/packages/engine/test/fixtures/godot-boot-manager-goldens.json
# Per fixture and manager key absent from the save: Godot's dump after SaveLoadManager.load_game
# (deduplicated across fixtures), next to the boot dump the process started with.
const Lib = preload("res://tools/parity/data_goldens_lib.gd")
const MANAGERS := {
	"faction_ability_manager": "FactionAbilityManager",
	"stratagem_manager": "StratagemManager",
	"mission_manager": "MissionManager",
	"unit_ability_manager": "UnitAbilityManager",
}

var _out_path := ""
var _fixture := ""
var _merge := ""
var _frames := 0
var _done := false

func _initialize() -> void:
	for a in OS.get_cmdline_user_args():
		var s := str(a)
		if s.begins_with("--out="):
			_out_path = s.split("=", true, 1)[1]
		elif s.begins_with("--fixture="):
			_fixture = s.split("=", true, 1)[1]
		elif s.begins_with("--merge="):
			_merge = s.split("=", true, 1)[1]

func _process(_delta: float) -> bool:
	if _done:
		return false
	_frames += 1
	if _frames < 3:
		return false
	_done = true
	quit(_run_merge() if _merge != "" else _run_one())
	return false

func _dumps() -> Dictionary:
	var out := {}
	for key in MANAGERS:
		out[key] = root.get_node(MANAGERS[key]).get_state_for_save()
	out["ai_turn_history"] = root.get_node("AIPlayer")._turn_history.duplicate(true)
	out["measuring_tape"] = root.get_node("MeasuringTapeManager").get_save_data()
	return out

func _run_one() -> int:
	if _fixture == "" or _out_path == "":
		push_error("export_boot_manager_goldens: --fixture and --out are required")
		return 1
	var boot := _dumps()
	var slm = root.get_node("SaveLoadManager")
	DirAccess.make_dir_recursive_absolute(ProjectSettings.globalize_path(slm.save_directory))
	for ext in [".w40ksave", ".meta"]:
		var src = "res://tests/saves/" + _fixture + ext
		if FileAccess.file_exists(src):
			DirAccess.copy_absolute(ProjectSettings.globalize_path(src), ProjectSettings.globalize_path(slm.save_directory + _fixture + ext))
	var ok = slm.load_game(_fixture)
	var gs = root.get_node("GameState")
	var after := _dumps()
	var absent := {}
	for key in after:
		if not gs.state.has(key):
			absent[key] = after[key]
	var out := {"fixture": _fixture, "loaded": bool(ok), "boot": boot, "absent": absent}
	return 0 if Lib.write_text(_out_path, Lib.to_json(out)) else 1

func _run_merge() -> int:
	var dumps: Array = []      # unique dump texts, in first-seen order
	var parsed: Array = []
	var fixtures := {}
	var boot = null
	var names: Array = []
	for f in DirAccess.get_files_at(_merge):
		if str(f).ends_with(".json"):
			names.append(str(f))
	names.sort()
	for f in names:
		var d = Lib.read_json(_merge.path_join(f))
		if not (d is Dictionary):
			push_error("export_boot_manager_goldens: bad file " + f)
			return 1
		if boot == null:
			boot = d.boot
		elif Lib.to_json(d.boot) != Lib.to_json(boot):
			push_error("export_boot_manager_goldens: boot dumps differ between processes (" + f + ")")
			return 1
		var row := {"loaded": d.loaded}
		for key in d.absent:
			var text := Lib.to_json(d.absent[key])
			var idx := dumps.find(text)
			if idx < 0:
				dumps.append(text)
				parsed.append(d.absent[key])
				idx = dumps.size() - 1
			row[key] = idx
		fixtures[str(d.fixture)] = row
	var out := {"header": Lib.header("boot_managers"), "boot": boot, "dumps": parsed, "fixtures": fixtures}
	if not Lib.write_text(_out_path, Lib.to_json(out)):
		return 1
	print("export_boot_manager_goldens: %d fixtures, %d distinct after-load dumps -> %s" % [fixtures.size(), parsed.size(), _out_path])
	return 0
