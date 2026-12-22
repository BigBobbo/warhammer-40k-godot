extends SceneTree

# Parity oracle for the generic BasePhase._resolve_deadly_demise_if_applicable
# (BasePhase.gd:1298) — the path every phase without its own override (Movement,
# Charge, Command, ...) takes when a unit with Deadly Demise is destroyed:
# UnitAbilityManager.has_deadly_demise / get_deadly_demise_value, then
# RulesEngine.resolve_deadly_demise on the live GameState with make_rng(), its
# diffs applied through PhaseManager, then _window_events_detect /
# _window_events_pull_deferred. Run on a MovementPhase node, on the Deadly Demise
# boards of export_allocation_damage_goldens.gd (base / careen; D6, D3, 1, 3),
# in RNG test mode: for each test seed in SEEDS the counter starts at 0 at the
# call. Recorded per case: every unit's models after, the RNG counter, and the
# phase's pending stratagem window (if one opened).
#
# Usage (repo root; refuses a dirty 40k/ unless --allow-dirty):
#   export PATH="$HOME/bin:$PATH"
#   godot --headless --path 40k -s tools/parity/export_phase_deadly_demise_goldens.gd -- \
#       --in=$PWD/web/packages/engine/test/fixtures/godot-allocation-damage-goldens.json.gz \
#       --out=$PWD/web/packages/engine/test/fixtures/godot-phase-deadly-demise.json
#   gzip -9 -n -f web/packages/engine/test/fixtures/godot-phase-deadly-demise.json
#
# Pure tooling: changes no game behaviour, writes nothing into res://.

const Lib = preload("res://tools/parity/data_goldens_lib.gd")
const SEEDS := [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20]

var RulesEngineScript
var _in_path := ""
var _out_path := ""
var _allow_dirty := false
var _frames := 0
var _done := false
var _gs
var _ai

func _initialize() -> void:
	for a in OS.get_cmdline_user_args():
		var s := str(a)
		if s.begins_with("--out="):
			_out_path = s.split("=", true, 1)[1]
		elif s.begins_with("--in="):
			_in_path = s.split("=", true, 1)[1]
		elif s == "--allow-dirty":
			_allow_dirty = true

func _process(_delta: float) -> bool:
	if _done:
		return false
	_frames += 1
	if _frames < 3:
		return false
	_done = true
	quit(_run())
	return false

func _read_gz_json(path: String):
	var f := FileAccess.open(path, FileAccess.READ)
	if f == null:
		return null
	var bytes := f.get_buffer(f.get_length())
	var text := bytes.decompress_dynamic(-1, FileAccess.COMPRESSION_GZIP).get_string_from_utf8() if path.ends_with(".gz") else bytes.get_string_from_utf8()
	return JSON.parse_string(text)

func _run() -> int:
	var commit := Lib.git_commit()
	if commit.ends_with("-dirty") and not _allow_dirty:
		push_error("[PhaseDDGoldens] 40k/ has local changes (%s); refusing (pass --allow-dirty to override)" % commit)
		return 3
	RulesEngineScript = load("res://autoloads/RulesEngine.gd")
	_gs = root.get_node("GameState")
	_ai = root.get_node("AIPlayer")
	GameConstants.edition = 11
	var src = _read_gz_json(_in_path)
	if src == null:
		push_error("[PhaseDDGoldens] cannot read %s" % _in_path)
		return 2
	# One board per (variant, dd value): the allocation goldens' Deadly Demise input boards.
	var boards := {}
	for c in src.get("deadly_demise", []):
		var key := "%s/%s" % [str(c.variant), str(c.dd)]
		if not boards.has(key):
			boards[key] = c.input
	var cases: Array = []
	for key in boards:
		for seed in SEEDS:
			cases.append(_case(key, boards[key], seed))
	RulesEngineScript.set_test_seed(-1)
	var out := {"header": Lib.header("phase_deadly_demise", {"format": "w40k-phase-deadly-demise", "format_version": 1}), "cases": cases}
	if not Lib.write_text(_out_path, Lib.to_json(out)):
		return 2
	print("[PhaseDDGoldens] wrote %s (%d cases)" % [_out_path, cases.size()])
	return 0

func _units_view() -> Dictionary:
	var out := {}
	for uid in _gs.state.units:
		var models: Array = []
		for m in _gs.state.units[uid].get("models", []):
			models.append({"alive": m.get("alive", true), "current_wounds": m.get("current_wounds", null), "position": m.get("position", null)})
		out[str(uid)] = {"models": models}
	return out

func _case(key: String, board: Dictionary, seed: int) -> Dictionary:
	var state: Dictionary = board.duplicate(true)
	state["meta"] = {"phase": 7, "active_player": 2, "battle_round": 1, "turn_number": 1}
	_gs.state = state
	_gs.load_from_snapshot(_gs.state.duplicate(true))
	_ai.ai_players = {1: false, 2: false}
	_ai.enabled = false
	var phase = load("res://phases/MovementPhase.gd").new()
	root.add_child(phase)
	RulesEngineScript.set_test_seed(seed)
	phase._resolve_deadly_demise_if_applicable("U_TANK")
	var rec := {"board": key, "seed": seed, "rng_counter": int(RulesEngineScript.RNGService._test_seed_counter),
		"units": _units_view(), "window_pending": phase.get_pending_stratagem_window().duplicate(true)}
	root.remove_child(phase)
	phase.free()
	return rec
