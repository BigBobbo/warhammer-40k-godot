extends SceneTree

# Parity oracle for the web Save & Load dialog (web/packages/ui-kit/src/save-load.ts,
# session Z3): load .w40ksave fixtures through SaveLoadManager._load_game_from_path,
# then record what Godot's own code produces from the live GameState:
#   * metadata: SaveLoadManager._create_save_metadata(custom) (created_at pinned
#     afterwards, so the goldens are stable)
#   * display / tooltip / round text: SaveLoadDialog._format_save_display_name,
#     _create_save_tooltip, _get_round_text, _get_game_type, _get_faction_text
#   * _get_phase_name for every phase, _sanitize_save_name on samples.
#
# Usage (repo root; the godot shim provides xvfb):
#   godot --headless --path 40k -s tools/parity/export_save_dialog_goldens.gd -- --out=/abs/out.json
# Pure tooling: no game code is changed, nothing is written into res://.

const SAVES := ["res://tests/saves/cus11e_c5_active.w40ksave", "res://tests/saves/mirror_orks_2000_predeploy.w40ksave", "res://tests/saves/asym_2000_predeploy.w40ksave"]
const PINNED_CREATED_AT := 1798000000.0
const NAMES := ["  my game  ", "a<b>c:d\"e|f?g*h/i\\j", "plain", ""]

var _out_path := "user://parity/save_dialog_goldens.json"
var _frames := 0

func _initialize() -> void:
	for a in OS.get_cmdline_user_args():
		var s := str(a)
		if s.begins_with("--out="):
			_out_path = s.split("=", true, 1)[1]

func _process(_delta: float) -> bool:
	_frames += 1
	if _frames < 3:
		return false
	var slm = root.get_node("SaveLoadManager")
	var dlg = load("res://scripts/SaveLoadDialog.gd").new()
	var out := {"format": "w40k-save-dialog-goldens", "saves": [], "phase_names": [], "sanitize": []}
	for path in SAVES:
		var ok = slm._load_game_from_path(ProjectSettings.globalize_path(path))
		var custom := {"description": "Oracle " + path.get_file().get_basename()}
		var md: Dictionary = slm._create_save_metadata(custom)
		md["created_at"] = PINNED_CREATED_AT
		var info := {"display_name": path.get_file().get_basename(), "metadata": md}
		var info_plain := {"display_name": path.get_file().get_basename(), "metadata": md.duplicate(true)}
		info_plain["metadata"]["save_info"]["description"] = ""
		out["saves"].append({
			"path": path, "load_ok": ok, "custom": custom, "metadata": md,
			"display_name": dlg._format_save_display_name(info),
			"display_name_plain": dlg._format_save_display_name(info_plain),
			"tooltip": dlg._create_save_tooltip(info),
			"round_text": dlg._get_round_text(md),
			"game_type": dlg._get_game_type(info),
			"faction_text": dlg._get_faction_text(md),
		})
		print("[SaveDialogGoldens] %s load=%s display=%s" % [path, ok, out["saves"][-1]["display_name"]])
	for i in range(-1, GameStateData.Phase.size() + 1):
		out["phase_names"].append([i, dlg._get_phase_name(i)])
	for nm in NAMES:
		out["sanitize"].append([nm, dlg._sanitize_save_name(nm)])
	dlg.free()
	var dir := _out_path.get_base_dir()
	DirAccess.make_dir_recursive_absolute(dir if dir.begins_with("/") else ProjectSettings.globalize_path(dir))
	var f := FileAccess.open(_out_path, FileAccess.WRITE)
	f.store_string(JSON.stringify(out, "\t", true))
	f.close()
	print("[SaveDialogGoldens] wrote %s" % _out_path)
	quit(0)
	return true
