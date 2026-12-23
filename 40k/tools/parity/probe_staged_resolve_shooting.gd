extends SceneTree

# Probe (Y4, coordinator request): what Godot's ShootingPhase does when RESOLVE_SHOOTING is
# sent at the staged-shooting pause (non-networked RESOLVE_WEAPON_SEQUENCE fast_roll:false), as a
# web game did (Z1 room log seq 78-84: CONFIRM_TARGETS, RESOLVE_WEAPON_SEQUENCE, RESOLVE_SHOOTING x2,
# ALLOCATE_SAVES, SHOOT, ALLOCATE_SAVES). Drives a ShootingPhase instance on a test save and prints
# each step's validation / result and the shooter's units_that_shot / has_shot / resolution_state.
#   godot --headless --path 40k -s tools/parity/probe_staged_resolve_shooting.gd -- [--save=NAME] [--seed=N]

var _frames := 0
var _done := false
var _save := "cus11e_c7_shoot"
var _seed := 7

func _initialize() -> void:
	for a in OS.get_cmdline_user_args():
		var s := str(a)
		if s.begins_with("--save="):
			_save = s.split("=", true, 1)[1]
		elif s.begins_with("--seed="):
			_seed = int(s.split("=", true, 1)[1])

func _process(_delta: float) -> bool:
	if _done:
		return false
	_frames += 1
	if _frames < 3:
		return false
	_done = true
	quit(_run())
	return false

func _p(tag: String, v) -> void:
	print("[PROBE] %s %s" % [tag, JSON.stringify(v)])

func _status(phase, uid: String) -> Dictionary:
	var u: Dictionary = root.get_node("GameState").state.units.get(uid, {})
	var rs: Dictionary = phase.resolution_state
	return {"units_that_shot": phase.units_that_shot.duplicate(), "has_shot": u.get("flags", {}).get("has_shot", false),
		"rs_mode": rs.get("mode", ""), "rs_stage": rs.get("stage", ""), "rs_index": rs.get("current_index", -1),
		"confirmed": phase.confirmed_assignments.size(), "pending_saves": phase.pending_save_data.size(), "active": phase.active_shooter_id}

func _decline_windows(phase) -> void:
	for _i in range(6):
		if not phase.has_pending_stratagem_window():
			return
		var w: Dictionary = phase.get_pending_stratagem_window()
		var a := {"type": "DECLINE_WINDOW_STRATAGEM", "player": phase.get_pending_stratagem_window_decider(), "window_id": w.get("window_id", w.get("id", ""))}
		var r: Dictionary = phase.execute_action(a)
		_p("declined_window", {"window": a.window_id, "success": r.get("success", false)})

func _act(phase, action: Dictionary, uid: String) -> Dictionary:
	_decline_windows(phase)
	var v: Dictionary = phase.validate_action(action)
	var r: Dictionary = {}
	if v.get("valid", false):
		r = phase.execute_action(action)
	var out := {"type": action.type, "valid": v.get("valid", false), "errors": v.get("errors", []), "success": r.get("success", false),
		"error": str(r.get("error", r.get("errors", r.get("message", "")))), "staged_pause": r.get("staged_pause", ""), "sequential_pause": r.get("sequential_pause", false), "status": _status(phase, uid)}
	_p(action.type, out)
	return r

func _run() -> int:
	GameConstants.edition = 11
	var gs = root.get_node("GameState")
	var st: Dictionary = root.get_node("StateSerializer").deserialize_game_state(FileAccess.get_file_as_string("res://tests/saves/%s.w40ksave" % _save))
	st.meta["phase"] = 8
	gs.state = st.duplicate(true)
	gs.load_from_snapshot(gs.state.duplicate(true))
	root.get_node("RulesEngine").set_test_seed(_seed)
	var phase = load("res://phases/ShootingPhase.gd").new()
	root.add_child(phase)
	phase.enter_phase(gs.create_snapshot())
	var player := int(gs.state.meta.get("active_player", 1))
	var shooters: Array = []
	for a in phase.get_available_actions():
		if a.get("type", "") == "SELECT_SHOOTER":
			shooters.append(str(a.get("actor_unit_id", a.get("unit_id", ""))))
	_p("shooters", shooters)
	var re = root.get_node("RulesEngine")
	for uid in shooters:
		var board: Dictionary = gs.create_snapshot()
		var targets: Dictionary = re.get_eligible_targets(uid, board)
		if targets.is_empty():
			continue
		var tid: String = str(targets.keys()[0])
		var weapons: Array = targets[tid].get("weapons_in_range", [])
		if weapons.size() != 1:
			continue
		var wid: String = str(weapons[0])
		var unit: Dictionary = gs.state.units[uid]
		var model_ids: Array = []
		var uw: Dictionary = re.get_unit_weapons(uid, board)
		for mid in uw:
			if wid in uw[mid]:
				model_ids.append(str(mid))
		_p("case", {"shooter": uid, "target": tid, "weapon": wid, "models": model_ids, "seed": _seed, "save": _save})
		_act(phase, {"type": "SELECT_SHOOTER", "actor_unit_id": uid, "player": player}, uid)
		_act(phase, {"type": "ASSIGN_TARGET", "actor_unit_id": uid, "player": player, "payload": {"weapon_id": wid, "target_unit_id": tid, "model_ids": model_ids}}, uid)
		var cr := _act(phase, {"type": "CONFIRM_TARGETS", "actor_unit_id": uid, "player": player}, uid)
		if cr.get("reactive_stratagem_opportunity", false):
			_act(phase, {"type": "DECLINE_REACTIVE_STRATAGEM", "player": 3 - player}, uid)
		_act(phase, {"type": "RESOLVE_WEAPON_SEQUENCE", "actor_unit_id": uid, "player": player, "payload": {"weapon_order": phase.confirmed_assignments.duplicate(true), "fast_roll": false}}, uid)
		_p("available_at_pause", phase.get_available_actions().map(func(a): return a.get("type", "")))
		_act(phase, {"type": "RESOLVE_SHOOTING", "actor_unit_id": uid, "player": player}, uid)
		_act(phase, {"type": "RESOLVE_SHOOTING", "actor_unit_id": uid, "player": player}, uid)
		for _k in range(4):
			if phase.pending_save_data.size() == 0:
				break
			_act(phase, {"type": "APPLY_SAVES", "player": 3 - player, "payload": {"save_results_list": []}}, uid)
		_p("available_after", phase.get_available_actions().map(func(a): return "%s:%s" % [a.get("type", ""), a.get("actor_unit_id", "")]))
		var shoot := {"type": "SHOOT", "actor_unit_id": uid, "player": player, "payload": {"assignments": [{"weapon_id": wid, "target_unit_id": tid, "model_ids": model_ids}]}}
		var sv: Dictionary = phase.validate_action(shoot)
		_p("SHOOT_again_validate", sv)
		if sv.get("valid", false):
			_act(phase, shoot, uid)
			for _k in range(4):
				if phase.pending_save_data.size() == 0:
					break
				_act(phase, {"type": "APPLY_SAVES", "player": 3 - player, "payload": {"save_results_list": []}}, uid)
		_p("final", _status(phase, uid))
		return 0
	_p("no_one_weapon_shooter", shooters)
	return 1
