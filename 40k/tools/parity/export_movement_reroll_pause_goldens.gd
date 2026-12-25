extends SceneTree

# Parity oracle: MovementPhase while an Advance roll waits for the Command
# Re-roll decision (_awaiting_reroll_decision, MovementPhase.gd:1436). Godot's
# validate_action has no gate on that pause for BEGIN_* (only USE / DECLINE
# _COMMAND_REROLL check it, :475-482), so the AI's repeated BEGIN_ADVANCE of
# the paused unit (AI4's Z4-4 loop) is accepted there too. Recorded, on the
# Godot test board cus11e_c5_active (P1 Custodes active, 6 CP), for each seed
# whose Advance roll pauses:
#   - validate_action of BEGIN_ADVANCE / BEGIN_NORMAL_MOVE / BEGIN_FALL_BACK /
#     REMAIN_STATIONARY of the paused unit and of another unit, CONFIRM_UNIT_MOVE,
#     END_MOVEMENT, USE / DECLINE_COMMAND_REROLL;
#   - then execute_action BEGIN_ADVANCE of the paused unit again: success, the
#     pause, the pending unit and roll, CP, the dice_log, active_moves;
#   - then DECLINE_COMMAND_REROLL: the same digest.
#
# Usage (repo root; refuses a dirty 40k/ unless --allow-dirty):
#   export PATH="$HOME/bin:$PATH"
#   godot --headless --path 40k -s tools/parity/export_movement_reroll_pause_goldens.gd -- \
#       --out=$PWD/web/packages/engine/test/fixtures/godot-movement-reroll-pause.json
#   gzip -9 -n -f web/packages/engine/test/fixtures/godot-movement-reroll-pause.json
#
# Pure tooling: changes no game behaviour, writes nothing into res://.

const Lib = preload("res://tools/parity/data_goldens_lib.gd")
const FIXTURE := "cus11e_c5_active"
const UNIT := "U_CUSTODIAN_WARDENS_A"
const OTHER := "U_TELEMON_A"
const SEEDS := [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]

var _out_path := ""
var _allow_dirty := false
var SM
var GS
var PM
var RE

func _initialize() -> void:
	for a in OS.get_cmdline_user_args():
		var s := str(a)
		if s.begins_with("--out="):
			_out_path = s.split("=", true, 1)[1]
		elif s == "--allow-dirty":
			_allow_dirty = true
	if _out_path == "":
		_out_path = "user://parity/godot-movement-reroll-pause.json"
	await create_timer(0.3).timeout
	quit(_run())

func _load() -> bool:
	var slm = root.get_node("SaveLoadManager")
	DirAccess.make_dir_recursive_absolute(ProjectSettings.globalize_path(slm.save_directory))
	for ext in [".w40ksave", ".meta"]:
		var src = "res://tests/saves/" + FIXTURE + ext
		if FileAccess.file_exists(src):
			DirAccess.copy_absolute(ProjectSettings.globalize_path(src), ProjectSettings.globalize_path(slm.save_directory + FIXTURE + ext))
	var ok: bool = slm.load_game(FIXTURE)
	GS.set_edition(11)
	SM._usage_history = {"1": [], "2": []}
	SM.active_effects = []
	GS.state.players["1"]["cp"] = 6
	GS.state.players["2"]["cp"] = 6
	return ok

func _pending_id(phase) -> String:
	return str(phase.get_pending_stratagem_window().get("window_id", "")) if phase.has_pending_stratagem_window() else ""

func _drain(phase) -> void:
	var g := 0
	while phase.has_pending_stratagem_window() and g < 8:
		var p: Dictionary = phase.get_pending_stratagem_window()
		phase.execute_action({"type": "DECLINE_WINDOW_STRATAGEM", "player": int(p.player), "window_id": str(p.window_id)})
		g += 1

func _digest(phase) -> Dictionary:
	return {
		"awaiting": bool(phase._awaiting_reroll_decision),
		"pending_unit": str(phase._reroll_pending_unit_id),
		"pending_roll": int(phase._reroll_pending_data.get("advance_roll", 0)) if phase._awaiting_reroll_decision else 0,
		"cp": int(GS.state.players["1"].cp),
		"dice_log": phase.dice_log.duplicate(true),
		"active_moves": phase.active_moves.keys(),
		"flags": GS.state.units[UNIT].get("flags", {}).duplicate(true),
	}

func _validations(phase) -> Array:
	var probes := [
		{"type": "BEGIN_ADVANCE", "actor_unit_id": UNIT},
		{"type": "BEGIN_NORMAL_MOVE", "actor_unit_id": UNIT},
		{"type": "BEGIN_FALL_BACK", "actor_unit_id": UNIT},
		{"type": "REMAIN_STATIONARY", "actor_unit_id": UNIT},
		{"type": "BEGIN_ADVANCE", "actor_unit_id": OTHER},
		{"type": "BEGIN_NORMAL_MOVE", "actor_unit_id": OTHER},
		{"type": "CONFIRM_UNIT_MOVE", "actor_unit_id": UNIT},
		{"type": "END_MOVEMENT"},
		{"type": "USE_COMMAND_REROLL"},
		{"type": "DECLINE_COMMAND_REROLL"},
	]
	var out := []
	for p in probes:
		var v: Dictionary = phase.validate_action(p)
		out.append({"action": p, "valid": bool(v.get("valid", false)), "errors": v.get("errors", [])})
	return out

func _run() -> int:
	var commit := Lib.git_commit()
	if commit.ends_with("-dirty") and not _allow_dirty:
		push_error("[RerollPauseGoldens] 40k/ has local changes (%s); refusing (pass --allow-dirty to override)" % commit)
		return 3
	SM = root.get_node("StratagemManager")
	GS = root.get_node("GameState")
	PM = root.get_node("PhaseManager")
	RE = root.get_node("RulesEngine")
	var ai = root.get_node("AIPlayer")
	ai.enabled = false
	ai.ai_players = {1: false, 2: false}
	var cases := []
	for seed in SEEDS:
		if not _load():
			push_error("[RerollPauseGoldens] fixture did not load")
			return 1
		PM.transition_to_phase(7)
		var phase = PM.get_current_phase_instance()
		_drain(phase)
		RE.set_test_seed(int(seed))
		var begin: Dictionary = phase.execute_action({"type": "BEGIN_ADVANCE", "actor_unit_id": UNIT})
		_drain(phase)
		var rec := {"seed": seed, "begin_success": bool(begin.get("success", false)), "after_begin": _digest(phase)}
		if phase._awaiting_reroll_decision:
			rec["validations"] = _validations(phase)
			var again: Dictionary = phase.execute_action({"type": "BEGIN_ADVANCE", "actor_unit_id": UNIT})
			rec["again_success"] = bool(again.get("success", false))
			rec["again_error"] = str(again.get("error", ""))
			rec["after_again"] = _digest(phase)
			var dec: Dictionary = phase.execute_action({"type": "DECLINE_COMMAND_REROLL"})
			rec["decline_success"] = bool(dec.get("success", false))
			rec["after_decline"] = _digest(phase)
		cases.append(rec)
	var doc := {"header": Lib.header("movement_reroll_pause", {"format": "w40k-movement-reroll-pause", "format_version": 1}),
		"fixture": FIXTURE, "unit": UNIT, "other": OTHER, "cases": cases}
	if not Lib.write_text(_out_path, Lib.to_json(doc)):
		return 1
	print("[RerollPauseGoldens] wrote %s (%d cases)" % [_out_path, cases.size()])
	return 0
