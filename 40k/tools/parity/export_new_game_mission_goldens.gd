extends SceneTree

# Parity oracle for the TS port of the new-game mission set-up (Y1;
# web/packages/engine/src/missions/init.ts, test test/new-game-mission.test.ts).
#
# Runs the non-UI steps of MainMenu._start_game (MainMenu.gd:1681-1766) in the
# REAL Godot autoloads (GameConstants.edition = 11) for many configs:
#   GameState.state.clear(); initialize_default_state(config.deployment);
#   meta.game_config = config; TerrainManager.load_terrain_layout(config.terrain)
#   (or no layout: terrain + layout objectives cleared); MissionManager.
#   initialize_mission(config.mission); units cleared (no armies);
#   SecondaryMissionManager.initialize_for_game() + setup_fixed_missions for a
#   player in "fixed" secondary mode (exactly two ids).
# and records per case: board.objectives, meta.mission_type, meta.dispositions_11e,
# MissionManager.get_state_for_save(), SecondaryMissionManager.get_save_data()
# and the fixed set-up results.
# Cases: every 11e terrain layout (its matchup's dispositions, its first
# recommended deployment; both seat orders), every DeploymentZoneData type with
# no terrain (deployment-data objectives), and edge cases (unknown mission /
# disposition, fixed secondaries valid / invalid).
#
# Usage (from a clean 40k/ tree):
#   godot --headless --path 40k -s tools/parity/export_new_game_mission_goldens.gd -- \
#       --out=/abs/godot-new-game-mission-goldens.json --require-clean
# then gzip -9 -n into web/packages/engine/test/fixtures/.

const FORMAT := "w40k-new-game-mission-goldens"
const FORMAT_VERSION := 1

var _out_path := ""
var _require_clean := false
var _frames := 0
var _done := false
var gs = null
var mm = null
var tm = null
var smm = null

func _initialize() -> void:
	for a in OS.get_cmdline_user_args():
		var s := str(a)
		if s.begins_with("--out="):
			_out_path = s.split("=", true, 1)[1]
		elif s == "--require-clean":
			_require_clean = true
	if _out_path == "":
		_out_path = "user://parity/godot-new-game-mission-goldens.json"

func _process(_delta: float) -> bool:
	if _done:
		return false
	_frames += 1
	if _frames < 3:
		return false
	_done = true
	quit(_run())
	return false

func _cases() -> Array:
	var out: Array = []
	var names: Array = []
	var dir := DirAccess.open("res://terrain_layouts")
	for f in dir.get_files():
		if f.ends_with(".json") and f != "index_11e.json":
			names.append(f.trim_suffix(".json"))
	names.sort()
	for name in names:
		var j = JSON.parse_string(FileAccess.get_file_as_string("res://terrain_layouts/%s.json" % name))
		if not (j is Dictionary):
			continue
		var matchup := str(j.get("mission_matchup_id", "")).replace("-", "_")
		var p1 := "take_and_hold"
		var p2 := "take_and_hold"
		if "_vs_" in matchup:
			var parts := matchup.split("_vs_")
			p1 = parts[0]
			p2 = parts[1]
		elif matchup.ends_with("_mirror"):
			p1 = matchup.trim_suffix("_mirror")
			p2 = p1
		var rec = j.get("recommended_deployments", [])
		var dep := str(rec[0]) if rec is Array and rec.size() > 0 else "hammer_anvil"
		out.append({"id": "%s|%s>%s" % [name, p1, p2], "config": _config(dep, name, "take_and_hold", p1, p2)})
		if p1 != p2:
			out.append({"id": "%s|%s>%s" % [name, p2, p1], "config": _config(dep, name, "take_and_hold", p2, p1)})
	for dep in DeploymentZoneData.DEPLOYMENT_TYPES:
		out.append({"id": "no-terrain|%s" % dep, "config": _config(dep, "", "take_and_hold", "purge_the_foe", "reconnaissance")})
	var c := _config("crucible_of_battle", "disruption_vs_disruption_1", "nope_not_a_mission", "bogus", "disruption")
	out.append({"id": "edge|unknown mission + disposition", "config": c})
	c = _config("crucible_of_battle", "disruption_vs_disruption_1", "take_and_hold", "disruption", "disruption")
	c["player1_secondary_mode"] = "fixed"
	c["player1_fixed_missions"] = ["assassination", "bring_it_down"]
	c["player2_secondary_mode"] = "fixed"
	c["player2_fixed_missions"] = ["engage_on_all_fronts", "a_grievous_blow"]
	out.append({"id": "edge|both fixed", "config": c})
	c = _config("crucible_of_battle", "disruption_vs_disruption_1", "take_and_hold", "disruption", "disruption")
	c["player1_secondary_mode"] = "fixed"
	c["player1_fixed_missions"] = ["assassination", "assassination"]
	c["player2_secondary_mode"] = "fixed"
	c["player2_fixed_missions"] = ["assassination", "behind_enemy_lines"]
	out.append({"id": "edge|fixed refused (duplicate, not eligible)", "config": c})
	c = _config("crucible_of_battle", "disruption_vs_disruption_1", "take_and_hold", "disruption", "disruption")
	c["player1_secondary_mode"] = "fixed"
	c["player1_fixed_missions"] = ["assassination"]
	out.append({"id": "edge|fixed with one id (skipped)", "config": c})
	return out

func _config(dep: String, terrain: String, mission: String, p1: String, p2: String) -> Dictionary:
	return {"deployment": dep, "terrain": terrain, "mission": mission, "player1_disposition": p1, "player2_disposition": p2,
		"player1_type": "AI", "player2_type": "AI", "player1_secondary_mode": "tactical", "player2_secondary_mode": "tactical"}

func _run_case(config: Dictionary) -> Dictionary:
	gs.state.clear()
	gs.initialize_default_state(str(config.deployment))
	gs.state.meta["game_config"] = config.duplicate(true)
	if str(config.terrain) != "":
		tm.current_layout = str(config.terrain)
		tm.load_terrain_layout(str(config.terrain))
	else:
		tm.terrain_features.clear()
		tm.layout_objectives.clear()
		tm.current_layout = ""
	mm.initialize_mission(str(config.mission))
	gs.state.units.clear()
	smm.initialize_for_game()
	var fixed := {}
	for p in [1, 2]:
		if config.get("player%d_secondary_mode" % p, "tactical") == "fixed":
			var ids = config.get("player%d_fixed_missions" % p, [])
			if ids.size() == 2:
				fixed[str(p)] = smm.setup_fixed_missions(p, ids)
	return {
		"objectives": gs.state.board.get("objectives", []).duplicate(true),
		"meta": {"mission_type": gs.state.meta.get("mission_type", null), "dispositions_11e": gs.state.meta.get("dispositions_11e", null)},
		"mission_manager": mm.get_state_for_save(),
		"secondary_missions": smm.get_save_data(),
		"fixed": fixed,
		"terrain_layout": tm.current_layout,
	}

func _run() -> int:
	var commit := _git_commit()
	if _require_clean and commit.ends_with("-dirty"):
		push_error("[NewGameMissionGoldens] 40k/ has local changes (%s); refusing (--require-clean)" % commit)
		return 3
	gs = root.get_node("GameState")
	mm = root.get_node("MissionManager")
	tm = root.get_node("TerrainManager")
	smm = root.get_node("SecondaryMissionManager")
	GameConstants.edition = 11
	var t0 := Time.get_ticks_msec()
	var cases: Array = []
	for c in _cases():
		var r := _run_case(c.config)
		cases.append({"id": c.id, "config": c.config, "result": r})
	var doc := {
		"format": FORMAT,
		"version": FORMAT_VERSION,
		"godot_version": Engine.get_version_info().get("string", ""),
		"git_commit": commit,
		"edition": 11,
		"notes": "MainMenu._start_game non-UI steps per case (no armies). objectives positions are px Vector2 -> {x,y}.",
		"cases": cases,
		"stats": {"cases": cases.size(), "elapsed_ms": Time.get_ticks_msec() - t0},
	}
	var out := PackedStringArray()
	_json(doc, out)
	var text := "".join(out) + "\n"
	var abs_out := ProjectSettings.globalize_path(_out_path) if _out_path.begins_with("user://") else _out_path
	DirAccess.make_dir_recursive_absolute(abs_out.get_base_dir())
	var f := FileAccess.open(abs_out, FileAccess.WRITE)
	if f == null:
		push_error("[NewGameMissionGoldens] cannot write %s" % abs_out)
		return 2
	f.store_string(text)
	f.close()
	print("[NewGameMissionGoldens] wrote %s (%d cases, %d bytes) in %d ms" % [abs_out, cases.size(), text.length(), Time.get_ticks_msec() - t0])
	return 0

func _git_commit() -> String:
	var o: Array = []
	var code := OS.execute("git", ["-C", ProjectSettings.globalize_path("res://"), "rev-parse", "HEAD"], o)
	if code != 0 or o.is_empty():
		return ""
	var sha := str(o[0]).strip_edges()
	var st := []
	if OS.execute("git", ["-C", ProjectSettings.globalize_path("res://"), "status", "--porcelain", "--untracked-files=no", "--", "."], st) == 0 \
			and not st.is_empty() and str(st[0]).strip_edges() != "":
		sha += "-dirty"
	return sha

# Lossless JSON (same writer as export_attack_goldens_11e.gd): floats with 17
# significant digits and a "."; dictionary keys sorted as strings; Vector2 ->
# {"x","y"}; PackedVector2Array -> [{"x","y"}].
func _json(v, out: PackedStringArray) -> void:
	match typeof(v):
		TYPE_NIL:
			out.append("null")
		TYPE_BOOL:
			out.append("true" if v else "false")
		TYPE_INT:
			out.append(str(v))
		TYPE_FLOAT:
			out.append(_float_text(v))
		TYPE_STRING, TYPE_STRING_NAME, TYPE_NODE_PATH:
			out.append(_quote(str(v)))
		TYPE_VECTOR2:
			_json({"x": v.x, "y": v.y}, out)
		TYPE_PACKED_VECTOR2_ARRAY:
			var arr: Array = []
			for p in v:
				arr.append({"x": p.x, "y": p.y})
			_json(arr, out)
		TYPE_DICTIONARY:
			var keys: Array = v.keys()
			var skeys: Array = []
			var by_s := {}
			for k in keys:
				var ks := str(k)
				skeys.append(ks)
				by_s[ks] = k
			skeys.sort()
			out.append("{")
			var first := true
			for ks in skeys:
				if not first:
					out.append(",")
				first = false
				out.append(_quote(ks))
				out.append(":")
				_json(v[by_s[ks]], out)
			out.append("}")
		TYPE_ARRAY, TYPE_PACKED_INT32_ARRAY, TYPE_PACKED_INT64_ARRAY, TYPE_PACKED_FLOAT32_ARRAY, \
				TYPE_PACKED_FLOAT64_ARRAY, TYPE_PACKED_STRING_ARRAY:
			out.append("[")
			var first := true
			for item in v:
				if not first:
					out.append(",")
				first = false
				_json(item, out)
			out.append("]")
		_:
			out.append(_quote(str(v)))

func _float_text(f: float) -> String:
	if is_nan(f) or is_inf(f):
		return "null"
	if f == 0.0:
		return "0.0"
	var p := maxi(1, 17 - int(floor(log(absf(f)) / log(10.0))))
	var s := String.num(f, mini(p, 32))
	if not ("." in s):
		s += ".0"
	return s

func _quote(s: String) -> String:
	var b := s.replace("\\", "\\\\").replace("\"", "\\\"")
	var parts: PackedStringArray = []
	for i in b.length():
		var c := b.unicode_at(i)
		if c < 0x20:
			parts.append("\\u%04x" % c)
		else:
			parts.append(b[i])
	return "\"" + "".join(parts) + "\""
