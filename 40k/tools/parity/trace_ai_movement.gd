extends SceneTree

# Diagnostic trace for the movement-phase AI port (web/packages/ai): runs
# Godot's REAL AIDecisionMaker.decide(MOVEMENT, ...) on the inputs the TS
# oracle dumped (web/packages/ai/scripts/movement-trace.ts dump ...), in the
# same order, with the statics carried over between calls exactly as in a game,
# and prints Godot's own log. Each call is preceded by "=== DECISION <index>",
# the marker the TS log carries too, so the two logs diff line by line and the
# first differing line is where the port diverges.
#
# Inputs (JSON): {bundle, round, player, command_state, army_archetype,
#                 decisions: [{index, player, state, available}]}
#   command_state  the state _decide_command built this turn's awareness from
#                  (the TS harness' stand-in point), or null;
#   army_archetype the AI's archetype cache at that point ({player: dict}),
#                  so the trace does not re-detect it from a later board.
#
# Usage (from the repo root):
#   export PATH="$HOME/bin:$PATH"
#   godot --headless --path 40k -s tools/parity/trace_ai_movement.gd -- --in=/abs/trace.json > /abs/trace.godot.log 2>&1
#
# Pure tooling: changes no game behaviour, writes nothing into res://.

var _in := ""
var _frames := 0
var _done := false
var AIDM
var gs
var tm
var mm

func _initialize() -> void:
	for a in OS.get_cmdline_user_args():
		var s := str(a)
		if s.begins_with("--in="):
			_in = s.split("=", true, 1)[1]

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
	if _in == "":
		push_error("[TraceMove] --in=<dump.json> is required")
		return 2
	var data = JSON.parse_string(FileAccess.get_file_as_string(_in))
	if not (data is Dictionary):
		push_error("[TraceMove] cannot read %s" % _in)
		return 2
	GameConstants.edition = 11
	AIDM = load("res://scripts/AIDecisionMaker.gd")
	gs = root.get_node("GameState")
	tm = root.get_node("TerrainManager")
	mm = root.get_node("MissionManager")
	mm.control_cache_enabled = false
	AIDM.reset_caches()
	AIDM.clear_all_profiles()
	AIDM.load_config_overrides()
	var player := int(data.get("player", 1))
	var arch = data.get("army_archetype", null)
	if arch is Dictionary and not arch.is_empty():
		AIDM._army_archetype_cache = {}
		for k in arch:
			AIDM._army_archetype_cache[int(k)] = arch[k]
		AIDM._army_archetype_detected = true
	var cs = data.get("command_state", null)
	if cs is Dictionary:
		var snap := _setup(cs)
		var rnd = snap.get("meta", {}).get("battle_round", 1)
		print("=== COMMAND AWARENESS round %d player %d" % [int(rnd), player])
		AIDM._current_player = player
		if player == 1:
			AIDM._secondary_awareness_p1 = AIDM._build_secondary_awareness(snap, player)
			AIDM._secondary_awareness_round_p1 = rnd
			AIDM._primary_awareness_p1 = AIDM._build_primary_awareness(snap, player)
			AIDM._primary_awareness_round_p1 = rnd
		else:
			AIDM._secondary_awareness_p2 = AIDM._build_secondary_awareness(snap, player)
			AIDM._secondary_awareness_round_p2 = rnd
			AIDM._primary_awareness_p2 = AIDM._build_primary_awareness(snap, player)
			AIDM._primary_awareness_round_p2 = rnd
	for d in data.get("decisions", []):
		var snap2 := _setup(d.get("state", {}))
		print("=== DECISION %d" % int(d.get("index", -1)))
		var res = AIDM.decide(7, snap2, d.get("available", []), int(d.get("player", player)))
		print("=== RESULT %s %s" % [str(res.get("type", "")), str(res.get("actor_unit_id", res.get("unit_id", "")))])
	return 0

## As export_ai_setup_goldens.gd _setup: put `src` into GameState /
## TerrainManager / MissionManager and return the snapshot the AI is handed.
func _setup(src: Dictionary) -> Dictionary:
	var st: Dictionary = src.duplicate(true)
	var feats = gs._restore_terrain_types(st.get("board", {}).get("terrain_features", []))
	st.board["terrain_features"] = feats
	gs.state = st
	tm.terrain_features = feats.duplicate(true)
	var dump = st.get("mission_manager", {})
	mm.load_state((dump if dump is Dictionary else {}).duplicate(true))
	mm.objective_contested_state = {}
	mm.invalidate_control_cache()
	var smm = root.get_node_or_null("SecondaryMissionManager")
	if smm != null and st.get("secondary_missions", null) is Dictionary:
		smm.load_save_data(st["secondary_missions"].duplicate(true))
	return st.duplicate(true)
