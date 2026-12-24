extends SceneTree

# Parity oracle for ARMY DATA at load (session AI2): every datasheet the Army Builder offers for Orks
# (62) and Adeptus Custodes (29), in each loadout variant / model count the builder produces
# (tools/parity/gen_army_data_pool.mjs), one army per faction, loaded through the game's own path
# ArmyListManager.load_army_list (owner / status / flags, model count fix-up, model-profile wounds,
# ability canonicalisation, wargear / enhancement stat bonuses, codex list build, transport_data,
# display names) + validate_army_construction_points. Recorded: the army as written (input) and the
# whole loaded army dict (every unit field: stats, weapons + profiles, keywords, abilities, points,
# models + base sizes, leader / attachment data, transport_data) and the construction result.
# TS: engine/test/army-data-goldens.test.ts loads the same text with loadArmyListDetailed.
#
# Usage (repo root; refuses a dirty 40k/ unless --allow-dirty):
#   node 40k/tools/parity/gen_army_data_pool.mjs /tmp/army-data-pool.json
#   export PATH="$HOME/bin:$PATH"
#   godot --headless --path 40k -s tools/parity/export_army_data_goldens.gd -- --pool=/tmp/army-data-pool.json \
#       --out=$PWD/web/packages/engine/test/fixtures/godot-army-data-goldens.json
#   gzip -9 -n -f web/packages/engine/test/fixtures/godot-army-data-goldens.json
#
# Pure tooling: changes no game behaviour; writes only user://armies/_army_data_probe.json (removed).

const Lib = preload("res://tools/parity/data_goldens_lib.gd")
const PROBE := "_army_data_probe"

var _out_path := ""
var _pool_path := ""
var _allow_dirty := false
var _frames := 0
var _done := false

func _initialize() -> void:
	for a in OS.get_cmdline_user_args():
		var s := str(a)
		if s.begins_with("--out="):
			_out_path = s.split("=", true, 1)[1]
		elif s.begins_with("--pool="):
			_pool_path = s.split("=", true, 1)[1]
		elif s == "--allow-dirty":
			_allow_dirty = true
	if _out_path == "":
		_out_path = "user://parity/godot-army-data-goldens.json"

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
		push_error("[ArmyDataGoldens] 40k/ has local changes (%s); refusing (pass --allow-dirty to override)" % commit)
		return 3
	GameConstants.edition = 11
	var AL = root.get_node("ArmyListManager")
	var pool = JSON.parse_string(FileAccess.get_file_as_string(_pool_path))
	if not pool is Dictionary:
		push_error("[ArmyDataGoldens] cannot read --pool=%s" % _pool_path)
		return 2
	DirAccess.make_dir_recursive_absolute(ProjectSettings.globalize_path("user://armies"))
	var probe_path := "user://armies/%s.json" % PROBE
	var armies := {}
	var n := 0
	for fid in pool:
		var text := JSON.stringify(pool[fid])
		var fw := FileAccess.open(probe_path, FileAccess.WRITE)
		fw.store_string(text)
		fw.close()
		var loaded: Dictionary = AL.load_army_list(PROBE, 1)
		if loaded.is_empty():
			push_error("[ArmyDataGoldens] %s failed to load" % fid)
			return 2
		var cons: Dictionary = AL.validate_army_construction_points(loaded)
		armies[fid] = {"text": text, "loaded": loaded,
			"construction": {"valid": bool(cons.get("valid", true)), "errors": cons.get("errors", []), "warnings": cons.get("warnings", [])}}
		n += loaded.units.size()
	DirAccess.remove_absolute(ProjectSettings.globalize_path(probe_path))
	var out := {"header": Lib.header("army_data", {"format": "w40k-army-data-goldens", "format_version": 1}), "armies": armies}
	if not Lib.write_text(_out_path, Lib.to_json(out)):
		return 2
	print("[ArmyDataGoldens] wrote %s (%d armies, %d units)" % [_out_path, armies.size(), n])
	return 0
