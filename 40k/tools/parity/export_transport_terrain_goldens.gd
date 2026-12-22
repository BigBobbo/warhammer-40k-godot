extends SceneTree

# Parity oracle for RulesEngine.resolve_transport_destruction on a board WITH
# terrain (session Z1, the 18.05 emergency-disembark placement's
# Measurement.model_overlaps_any_wall: TerrainManager walls +
# solid_terrain_endpoint_blocker_11e). The default layout is loaded into
# TerrainManager and copied into board.terrain_features (as GameState's
# snapshot does); a destroyed Rhino carrying ten 32 mm passengers (and, for
# "two_units", a 60 mm MONSTER passenger) is put at a point next to each of
# the layout's first MAX_PIECES pieces (11e layouts author no walls: the
# solid dense features block), at several offsets.
# The dice are the logging RNG (attack_golden_rng.gd) with fixed seeds.
#
# Usage (repo root; refuses a dirty 40k/ unless --allow-dirty):
#   export PATH="$HOME/bin:$PATH"
#   godot --headless --path 40k -s tools/parity/export_transport_terrain_goldens.gd -- \
#       --out=$PWD/web/packages/engine/test/fixtures/godot-transport-terrain-goldens.json
#   gzip -9 -n -f web/packages/engine/test/fixtures/godot-transport-terrain-goldens.json
#
# Pure tooling: changes no game behaviour, writes nothing into res://.

const Lib = preload("res://tools/parity/data_goldens_lib.gd")
const MAX_PIECES := 6
const SEEDS := [11, 22]
const OFFSETS := [Vector2(0, 0), Vector2(120, 0), Vector2(0, 120), Vector2(-120, -60)]

var _out_path := ""
var _allow_dirty := false
var _frames := 0
var _done := false
var _LoggingRNG

func _initialize() -> void:
	for a in OS.get_cmdline_user_args():
		var s := str(a)
		if s.begins_with("--out="):
			_out_path = s.split("=", true, 1)[1]
		elif s == "--allow-dirty":
			_allow_dirty = true
	if _out_path == "":
		_out_path = "user://parity/godot-transport-terrain-goldens.json"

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
		push_error("[TransportTerrainGoldens] 40k/ has local changes (%s); refusing (pass --allow-dirty to override)" % commit)
		return 3
	var rules = root.get_node("RulesEngine")
	var tm = root.get_node("TerrainManager")
	_LoggingRNG = load("res://tools/parity/attack_golden_rng.gd")
	GameConstants.edition = 11
	_set_ai(false)
	tm.load_terrain_layout(tm.DEFAULT_LAYOUT)
	var features: Array = tm.terrain_features.duplicate(true)
	var cases: Array = []
	var pieces := 0
	for piece in features:
		pieces += 1
		if pieces > MAX_PIECES:
			break
		var centre := Vector2.ZERO
		var poly = piece.get("polygon", PackedVector2Array())
		for p in poly:
			centre += p
		centre /= max(1, poly.size())
		for off in OFFSETS:
			for variant in ["base", "two_units"]:
				for seed in SEEDS:
					var board := _board(variant, centre + off, features)
					var board_in: Dictionary = board.duplicate(true)
					var rng = _LoggingRNG.new(seed)
					var res = rules.resolve_transport_destruction("U_RHINO", board, rng)
					# The terrain is recorded once (header-level "terrain_features").
					board_in.board.erase("terrain_features")
					board.board.erase("terrain_features")
					cases.append({"piece": str(piece.get("id", pieces)), "offset": {"x": off.x, "y": off.y}, "variant": variant, "seed": seed,
						"input": board_in, "out": res, "board_after": board, "rng": _rng_record(rng, seed)})
	var out := {"header": Lib.header("transport_terrain", {"format": "w40k-transport-terrain-goldens", "format_version": 1, "layout": str(tm.current_layout)}), "terrain_features": features, "cases": cases}
	print("[TransportTerrainGoldens] %d cases" % cases.size())
	if not Lib.write_text(_out_path, Lib.to_json(out)):
		return 2
	print("[TransportTerrainGoldens] wrote %s" % _out_path)
	return 0

func _board(variant: String, at: Vector2, features: Array) -> Dictionary:
	var rhino := _unit("U_RHINO", 1, {"toughness": 9, "save": 3, "wounds": 10},
		[_model("r0", at.x, at.y, {"wounds": 10, "current_wounds": 0, "alive": false, "base_type": "oval", "base_mm": 0,
			"base_dimensions": {"length": 120, "width": 70}, "rotation": 0.0})],
		{"transport_data": {"capacity": 12, "embarked_units": ["U_PASS"]}})
	rhino.meta["keywords"] = ["VEHICLE", "TRANSPORT"]
	var pass_models := _line("p", 10, 0, 0, 1)
	for m in pass_models:
		m["position"] = null
	var passengers := _unit("U_PASS", 1, {"toughness": 4, "save": 3, "wounds": 1}, pass_models, {"embarked_in": "U_RHINO"})
	var units := {"U_RHINO": rhino, "U_PASS": passengers}
	if variant == "two_units":
		var p2 := _unit("U_PASS2", 1, {"toughness": 10, "save": 2, "wounds": 12}, [_model("q0", 0, 0, {"wounds": 12, "current_wounds": 12, "base_mm": 60, "position": null})],
			{"embarked_in": "U_RHINO"})
		p2.meta["keywords"] = ["MONSTER"]
		units["U_PASS2"] = p2
		rhino.transport_data.embarked_units = ["U_PASS", "U_PASS2"]
	return {"units": units, "board": {"objectives": [], "terrain_features": features.duplicate(true)}, "meta": {}}

func _set_ai(on: bool) -> void:
	var ai = root.get_node_or_null("AIPlayer")
	if ai != null:
		ai.enabled = on
		ai.ai_players = {1: true, 2: true} if on else {}

func _rng_record(rng, seed: int) -> Dictionary:
	return {"seed": seed, "calls": rng.calls, "final_state": str(rng.rng.state)}

func _model(id: String, x: float, y: float, extra: Dictionary = {}) -> Dictionary:
	var m := {"id": id, "alive": true, "wounds": 1, "current_wounds": 1, "base_mm": 32, "base_type": "circular",
		"position": {"x": x, "y": y}}
	for k in extra:
		m[k] = extra[k]
	return m

func _unit(id: String, owner: int, stats: Dictionary, models: Array, extra: Dictionary = {}) -> Dictionary:
	var u := {"id": id, "owner": owner, "flags": {}, "status": 2,
		"meta": {"name": id, "keywords": ["INFANTRY"], "stats": stats}, "models": models}
	for k in extra:
		u[k] = extra[k]
	return u

func _line(prefix: String, n: int, x0: float, y0: float, w: int, extra: Dictionary = {}) -> Array:
	var ms := []
	for i in range(n):
		var e := extra.duplicate(true)
		e["wounds"] = w
		e["current_wounds"] = w
		ms.append(_model("%s%d" % [prefix, i], x0 + float(i % 5) * 45.0, y0 + float(i / 5) * 45.0, e))
	return ms
