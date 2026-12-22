extends SceneTree

# Parity oracle for MissionManager.model_gap_to_objective_range_px and
# model_distance_to_objective_px (edition 11), the px values the AI objective
# evaluator reads (web/packages/engine/src/missions/objectiveRange.ts;
# test: web/packages/engine/test/objective-gap-goldens.test.ts).
#
# Why: the TS mission core returned these as inches * 40 (a /40 then *40 round
# trip), which is an ulp off Godot's px on ~11% of the bundle pairs (found by the
# AI objective evaluator, session V). Every value is written with
# data_goldens_lib.float_text (round-trips a double), so the TS test compares
# with ===.
#
# Cases (every committed replay bundle, units in sorted key order):
#   snap    every snapshot of every bundle; every model with a position x every
#           objective, kept when (unit index + model index + objective index +
#           snapshot index) % 5 == 0, except cf_g01 snapshot "25" (the first
#           mismatching snapshot) which keeps every pair
#   synth   per bundle, its initial board (objectives + terrain) with 60
#           synthetic models: one real model dict of each base shape found in
#           the bundle, at seeded random positions / rotations (inline)
#   Each pair: [unit_id, model_index, objective_id, gap_px, distance_px, in_range]
#
# Usage (from repo root; the godot shim provides xvfb):
#   export PATH="$HOME/bin:$PATH"
#   godot --headless --path 40k -s tools/parity/export_objective_gap_goldens.gd -- \
#       --bundles=$PWD/web/packages/engine/test/fixtures/replay --out=/abs/godot-objective-gap-goldens.json [--require-clean]
#
# Pure tooling: no game code is changed, nothing is written into res://.

const Lib = preload("res://tools/parity/data_goldens_lib.gd")
const FORMAT := "w40k-objective-gap-goldens"
const FULL_CASE := ["cf_g01_cvo_disruption_vs_disruption_1_4001.json.gz", "25"]
const SYNTH_N := 60

var _out := ""
var _bundles_dir := ""
var _require_clean := false
var _frames := 0
var _done := false
var gs
var tm
var mm

func _initialize() -> void:
	for a in OS.get_cmdline_user_args():
		var s := str(a)
		if s.begins_with("--out="):
			_out = s.split("=", true, 1)[1]
		elif s.begins_with("--bundles="):
			_bundles_dir = s.split("=", true, 1)[1]
		elif s == "--require-clean":
			_require_clean = true
	if _out == "":
		_out = ProjectSettings.globalize_path("user://parity/godot-objective-gap-goldens.json")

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
	if _require_clean and Lib.is_dirty():
		push_error("[ObjGap] 40k/ has tracked changes: commit first or drop --require-clean")
		return 3
	if _bundles_dir == "":
		push_error("[ObjGap] --bundles=<dir of replay bundles> is required")
		return 2
	GameConstants.edition = 11
	gs = root.get_node("GameState")
	tm = root.get_node("TerrainManager")
	mm = root.get_node("MissionManager")
	mm.control_cache_enabled = false
	var t0 := Time.get_ticks_msec()
	var files: Array = []
	var d := DirAccess.open(_bundles_dir)
	if d == null:
		push_error("[ObjGap] cannot open %s" % _bundles_dir)
		return 2
	for f in d.get_files():
		if str(f).ends_with(".json.gz"):
			files.append(str(f))
	files.sort()
	var cases: Array = []
	var n_pairs := 0
	for f in files:
		var b = _read_gz_json(_bundles_dir.path_join(f))
		if not (b is Dictionary):
			push_error("[ObjGap] cannot read %s" % f)
			return 2
		var srcs: Array = [["initial", b.get("initial_snapshot", {})]]
		var snaps: Dictionary = b.get("snapshots", {})
		var keys: Array = snaps.keys()
		keys.sort_custom(func(x, y): return int(x) < int(y))
		for k in keys:
			srcs.append([str(k), snaps[k]])
		srcs.append(["final", b.get("final_snapshot", {})])
		for si in range(srcs.size()):
			var key: String = srcs[si][0]
			var st := _setup(srcs[si][1])
			var full: bool = f == FULL_CASE[0] and key == FULL_CASE[1]
			var pairs := _pairs(st, si, full)
			n_pairs += pairs.size()
			cases.append({"kind": "snap", "bundle": f, "snapshot": key, "pairs": pairs})
		# synthetic models on the initial board
		var st0 := _setup(b.get("initial_snapshot", {}))
		var models := _synth_models(st0, f)
		var sunit := {"id": "SYNTH", "models": models}
		st0.units["SYNTH"] = sunit
		gs.state = st0
		var spairs: Array = []
		var objs: Array = st0.get("board", {}).get("objectives", [])
		for mi in range(models.size()):
			for obj in objs:
				spairs.append(_pair("SYNTH", mi, models[mi], obj))
		n_pairs += spairs.size()
		cases.append({"kind": "synth", "bundle": f, "snapshot": "initial", "models": models, "pairs": spairs})
	var doc := {
		"format": FORMAT,
		"format_version": 1,
		"godot_version": Engine.get_version_info().get("string", ""),
		"git_commit": Lib.git_commit(),
		"edition": 11,
		"bundles": files,
		"notes": "pairs: [unit_id, model_index, objective_id, model_gap_to_objective_range_px, model_distance_to_objective_px, model_in_objective_range]. States from the named bundle snapshot (units in sorted key order, board.terrain_features as TerrainManager.terrain_features); synth cases add unit SYNTH with the inline models to the initial snapshot.",
		"cases": cases,
	}
	var text := Lib.to_json(doc)
	if not Lib.write_text(_out, text):
		return 2
	print("[ObjGap] wrote %s (%d bytes): %d cases, %d pairs in %d ms" % [_out, text.length(), cases.size(), n_pairs, Time.get_ticks_msec() - t0])
	return 0

func _pairs(st: Dictionary, si: int, full: bool) -> Array:
	var out: Array = []
	var objs: Array = st.get("board", {}).get("objectives", [])
	var ukeys: Array = st.get("units", {}).keys()
	for ui in range(ukeys.size()):
		var u: Dictionary = st.units[ukeys[ui]]
		var models: Array = u.get("models", [])
		for mi in range(models.size()):
			var m = models[mi]
			if not (m is Dictionary) or m.get("position", null) == null:
				continue
			for oi in range(objs.size()):
				if not full and (ui + mi + oi + si) % 5 != 0:
					continue
				out.append(_pair(str(ukeys[ui]), mi, m, objs[oi]))
	return out

func _pair(uid: String, mi: int, m: Dictionary, obj: Dictionary) -> Array:
	return [uid, mi, str(obj.get("id", "")), float(mm.model_gap_to_objective_range_px(m, obj)),
		float(mm.model_distance_to_objective_px(m, obj)), bool(mm.model_in_objective_range(m, obj))]

## One real model dict per distinct base shape in the bundle, at seeded random
## positions (inside the board, px) and rotations.
func _synth_models(st: Dictionary, f: String) -> Array:
	var templates := {}
	var ukeys: Array = st.get("units", {}).keys()
	for k in ukeys:
		for m in st.units[k].get("models", []):
			if not (m is Dictionary):
				continue
			var sig := "%s|%s|%s" % [str(m.get("base_type", "circular")), str(m.get("base_mm", 32)), str(m.get("base_dimensions", {}))]
			if not templates.has(sig):
				templates[sig] = m
	var sigs: Array = templates.keys()
	sigs.sort()
	var rng := RandomNumberGenerator.new()
	rng.seed = hash(f)
	var out: Array = []
	for i in range(SYNTH_N):
		var t: Dictionary = templates[sigs[i % sigs.size()]].duplicate(true)
		t["id"] = "s%d" % i
		t["alive"] = true
		t["position"] = {"x": rng.randf_range(0.0, 44.0 * 40.0), "y": rng.randf_range(0.0, 60.0 * 40.0)}
		t["rotation"] = rng.randf_range(-PI, PI) if i % 3 != 0 else 0.0
		out.append(t)
	return out

func _read_gz_json(path: String):
	var bytes := FileAccess.get_file_as_bytes(path)
	if bytes.is_empty():
		return null
	var raw := bytes.decompress_dynamic(-1, FileAccess.COMPRESSION_GZIP)
	return JSON.parse_string(raw.get_string_from_utf8())

## Put `src` into GameState / TerrainManager / MissionManager (fresh deep copies), units sorted.
func _setup(src: Dictionary) -> Dictionary:
	var st: Dictionary = src.duplicate(true)
	var sorted_units := {}
	var ukeys: Array = st.get("units", {}).keys()
	ukeys.sort()
	for k in ukeys:
		sorted_units[k] = st.units[k]
	st["units"] = sorted_units
	var feats = gs._restore_terrain_types(st.get("board", {}).get("terrain_features", []))
	st.board["terrain_features"] = feats
	gs.state = st
	tm.terrain_features = feats.duplicate(true)
	var dump = st.get("mission_manager", {})
	mm.load_state((dump if dump is Dictionary else {}).duplicate(true))
	mm.objective_contested_state = {}
	mm.invalidate_control_cache()
	return st
