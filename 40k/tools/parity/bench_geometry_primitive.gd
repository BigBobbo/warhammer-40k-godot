extends SceneTree

# AI-speed baseline (.llm/ai-speed-baseline.md): per-call cost of the hottest
# engine primitive in a benchmark game, Measurement.is_in_engagement_range_shape_aware
# (-> model_to_model_distance_px -> create_base_shape + iterative closest
# points), plus TerrainManager.get_engagement_range_for_positions (the
# barricade scan that runs once per model pair). Calls the REAL autoload
# code, no copies. The web port's equivalent is timed by a Node script with
# the same model pairs, which gives a measured GDScript-vs-JS factor for this
# kind of code.
#
# Usage:
#   godot --headless --path 40k -s tools/parity/bench_geometry_primitive.gd -- \
#       [--n=200000] [--out=/abs/path.json]
#
# Pure tooling: no game code is changed, nothing is written into res://.

var _n := 200000
var _out := ""
var _frames := 0

func _initialize() -> void:
	for a in OS.get_cmdline_user_args():
		var s := str(a)
		if s.begins_with("--n="):
			_n = int(s.split("=", true, 1)[1])
		elif s.begins_with("--out="):
			_out = s.split("=", true, 1)[1]

func _process(_d: float) -> bool:
	_frames += 1
	if _frames < 3:
		return false  # let the autoloads finish _ready
	var meas = root.get_node("Measurement")
	var tm = root.get_node("TerrainManager")
	# Same pairs as the Node side (positions in px; 1" = 40 px).
	var pairs := [
		# circular 32 mm vs circular 32 mm, 1.5" apart edge to edge-ish (in range)
		[{"position": Vector2(400, 400), "base_mm": 32, "base_type": "circular", "rotation": 0.0},
		 {"position": Vector2(510, 400), "base_mm": 32, "base_type": "circular", "rotation": 0.0}],
		# circular 40 mm vs circular 32 mm, far apart (out of range)
		[{"position": Vector2(400, 400), "base_mm": 40, "base_type": "circular", "rotation": 0.0},
		 {"position": Vector2(1400, 900), "base_mm": 32, "base_type": "circular", "rotation": 0.0}],
		# oval 90x52 (rotated) vs circular 32 mm, close
		[{"position": Vector2(800, 600), "base_mm": 90, "base_type": "oval",
		  "base_dimensions": {"length": 90, "width": 52}, "rotation": 0.6},
		 {"position": Vector2(900, 650), "base_mm": 32, "base_type": "circular", "rotation": 0.0}],
	]
	var results := {}
	var checksum := 0
	for pi in range(pairs.size()):
		var m1: Dictionary = pairs[pi][0]
		var m2: Dictionary = pairs[pi][1]
		var t := Time.get_ticks_usec()
		var hits := 0
		for i in range(_n):
			if meas.is_in_engagement_range_shape_aware(m1, m2):
				hits += 1
		var er_us := Time.get_ticks_usec() - t
		t = Time.get_ticks_usec()
		var acc := 0.0
		for i in range(_n):
			acc += tm.get_engagement_range_for_positions(m1["position"], m2["position"])
		var bar_us := Time.get_ticks_usec() - t
		checksum += hits
		results["pair%d" % pi] = {
			"in_er": hits > 0,
			"is_in_engagement_range_shape_aware_us": float(er_us) / _n,
			"get_engagement_range_for_positions_us": float(bar_us) / _n,
			"distance_px": meas.model_to_model_distance_px(m1, m2),
			"terrain_features": tm.terrain_features.size(),
		}
	var out := {"format": "w40k-geometry-primitive-bench", "n": _n, "debug_build": OS.is_debug_build(),
		"godot_version": Engine.get_version_info().get("string", ""), "results": results, "checksum": checksum}
	print("[GeomBench] %s" % JSON.stringify(out))
	if _out != "":
		var f := FileAccess.open(_out, FileAccess.WRITE)
		if f != null:
			f.store_string(JSON.stringify(out, "  "))
			f.close()
	quit(0)
	return true
