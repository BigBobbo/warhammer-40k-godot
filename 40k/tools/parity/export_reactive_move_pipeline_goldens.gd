extends SceneTree

# Parity oracle for a HUMAN reactive normal move driven through the phase's
# action pipeline (session Z4): MovementPhase._execute_window_followup
# ("reactive_normal_move", human decider) pauses the phase with
# _window_followup_pending set (as BasePhase._apply_window_use does for a
# paused follow-up), then every step goes through BasePhase.execute_action
# (validate_action incl. _ork11e_followup_gate, process_action, the state
# applied):
#   gate probes   another unit's STAGE_MODEL_MOVE, the opponent's CONFIRM_UNIT_MOVE, END_MOVEMENT
#   too far       STAGE_MODEL_MOVE past the cap
#   stage         STAGE_MODEL_MOVE of every model to the AI decider's destination
#   reset         RESET_UNIT_MOVE (the reactive move stays available)
#   stage again, then CONFIRM_UNIT_MOVE -> the reactive tail -> _finish_window_followup
# on the Custodes / Orks / Space Marines reactive boards, for the first
# reacting units that have a legal move. Recorded per step: success, errors,
# changes; after the last step the phase members, active_moves[unit] and the
# units' flags / positions.
#
# Usage (repo root; refuses a dirty 40k/ unless --allow-dirty):
#   export PATH="$HOME/bin:$PATH"
#   godot --headless --path 40k -s tools/parity/export_reactive_move_pipeline_goldens.gd -- \
#       --out=$PWD/web/packages/engine/test/fixtures/godot-reactive-move-pipeline.json
#   gzip -9 -n -f web/packages/engine/test/fixtures/godot-reactive-move-pipeline.json
#
# Pure tooling: changes no game behaviour, writes nothing into res://.

const Lib = preload("res://tools/parity/data_goldens_lib.gd")
const SAVES := ["res://tests/saves/cus11e_c5_reactive.w40ksave", "res://tests/saves/ork11e_orks_reactive.w40ksave",
	"res://tests/saves/sm11e_m3a_reactive.w40ksave"]
const UNITS_PER_BOARD := 4
const CAP := 6.0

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
		elif s == "--allow-dirty":
			_allow_dirty = true
	if _out_path == "":
		_out_path = "user://parity/godot-reactive-move-pipeline.json"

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
		push_error("[ReactivePipeline] 40k/ has local changes (%s); refusing (pass --allow-dirty to override)" % commit)
		return 3
	_gs = root.get_node("GameState")
	_ai = root.get_node("AIPlayer")
	GameConstants.edition = 11
	var boards: Array = []
	var n := 0
	for path in SAVES:
		var base: Dictionary = root.get_node("StateSerializer").deserialize_game_state(FileAccess.get_file_as_string(path))
		if base.is_empty():
			push_error("[ReactivePipeline] cannot read %s" % path)
			return 2
		var board := _board(path, base)
		n += board.cases.size()
		boards.append(board)
	var out := {"header": Lib.header("reactive_move_pipeline", {"format": "w40k-reactive-move-pipeline", "format_version": 1}), "boards": boards}
	if not Lib.write_text(_out_path, Lib.to_json(out)):
		return 2
	print("[ReactivePipeline] wrote %s (%d cases)" % [_out_path, n])
	return 0

func _positioned(u: Dictionary) -> bool:
	for m in u.get("models", []):
		if m.get("alive", true) and m.get("position", null) != null:
			return true
	return false

func _board(path: String, base: Dictionary) -> Dictionary:
	var active := int(base.meta.get("active_player", 1))
	var reactor := 3 - active
	var heads: Array = []
	for uid in base.units:
		var u: Dictionary = base.units[uid]
		if not _positioned(u) or u.get("embarked_in", null) not in [null, ""]:
			continue
		if int(u.get("owner", 0)) == reactor and str(u.get("attached_to", "")) in ["", "<null>"]:
			heads.append(str(uid))
	heads.sort()
	var cases: Array = []
	for uid in heads:
		if cases.size() >= UNITS_PER_BOARD:
			break
		var staged := _ai_dests(base, reactor, uid)
		if staged.is_empty():
			continue
		var other := ""
		for h in heads:
			if h != uid:
				other = h
				break
		cases.append(_case(base, reactor, uid, other, staged))
	return {"save": path.get_file(), "reactor": reactor, "cases": cases}

func _new_phase(base: Dictionary, reactor: int, ai: bool):
	_gs.state = base.duplicate(true)
	_gs.state.meta["phase"] = 7
	_gs.load_from_snapshot(_gs.state.duplicate(true))
	_ai.ai_players = {1: false, 2: false}
	_ai.ai_players[reactor] = ai
	_ai.enabled = ai
	var phase = load("res://phases/MovementPhase.gd").new()
	root.add_child(phase)
	return phase

func _free(phase) -> void:
	root.remove_child(phase)
	phase.free()
	_ai.ai_players = {1: false, 2: false}
	_ai.enabled = false

## The AI decider's model destinations for the same follow-up ([] = no legal move).
func _ai_dests(base: Dictionary, reactor: int, uid: String) -> Array:
	var probe = _new_phase(base, reactor, true)
	probe._ork11e_auto_reactive_move(reactor, uid, CAP, "SWIFT AS THE EAGLE", {"type": "reactive_normal_move", "unit_id": uid, "max_inches": CAP})
	var out: Array = []
	if probe.active_moves.has(uid):
		for mv in probe.active_moves[uid].get("model_moves", []):
			out.append({"model_id": str(mv.model_id), "model_source_unit_id": str(mv.model_source_unit_id), "from": mv.from, "dest": mv.dest})
	_free(probe)
	return out

func _units_view() -> Dictionary:
	var out := {}
	for uid in _gs.state.units:
		var u: Dictionary = _gs.state.units[uid]
		var models: Array = []
		for m in u.get("models", []):
			models.append({"alive": m.get("alive", true), "position": m.get("position", null), "rotation": m.get("rotation", 0.0)})
		out[str(uid)] = {"flags": u.get("flags", {}).duplicate(true), "models": models}
	return out

func _members(phase) -> Dictionary:
	return {"_ork11e_reactive_move": phase._ork11e_reactive_move.duplicate(true), "_reactive_move_owner": phase._reactive_move_owner,
		"_ork11e_auto_moving": phase._ork11e_auto_moving, "_window_followup_pending": phase._window_followup_pending,
		"_normal_moves_this_phase": phase._normal_moves_this_phase.duplicate(true)}

func _stage_actions(uid: String, reactor: int, staged: Array) -> Array:
	var out: Array = []
	for s in staged:
		out.append({"type": "STAGE_MODEL_MOVE", "actor_unit_id": uid, "player": reactor,
			"payload": {"model_id": s.model_id, "model_source_unit_id": s.model_source_unit_id, "dest": [s.dest.x, s.dest.y]}})
	return out

func _case(base: Dictionary, reactor: int, uid: String, other: String, staged: Array) -> Dictionary:
	var phase = _new_phase(base, reactor, false)
	var followup := {"type": "reactive_normal_move", "unit_id": uid, "max_inches": CAP, "source": "SWIFT AS THE EAGLE"}
	var rec := {"unit_id": uid, "player": reactor, "followup": followup.duplicate(true), "staged": staged.duplicate(true)}
	rec["paused"] = bool(phase._execute_window_followup(reactor, "enemy_ended_move", followup.duplicate(true), {}))
	# BasePhase._apply_window_use: a paused follow-up holds the window flow.
	phase._window_followup_pending = rec.paused
	var s0: Dictionary = staged[0]
	var far: Vector2 = s0.from + (s0.dest - s0.from).normalized() * 40.0 * (CAP + 3.0)
	var steps: Array = []
	if other != "":
		steps.append({"type": "STAGE_MODEL_MOVE", "actor_unit_id": other, "player": reactor,
			"payload": {"model_id": "m1", "dest": [100.0, 100.0]}})
	steps.append({"type": "CONFIRM_UNIT_MOVE", "actor_unit_id": uid, "player": 3 - reactor, "payload": {}})
	steps.append({"type": "END_MOVEMENT", "player": 3 - reactor})
	steps.append({"type": "STAGE_MODEL_MOVE", "actor_unit_id": uid, "player": reactor,
		"payload": {"model_id": s0.model_id, "model_source_unit_id": s0.model_source_unit_id, "dest": [far.x, far.y]}})
	steps.append_array(_stage_actions(uid, reactor, staged))
	steps.append({"type": "RESET_UNIT_MOVE", "actor_unit_id": uid, "player": reactor})
	steps.append_array(_stage_actions(uid, reactor, staged))
	steps.append({"type": "CONFIRM_UNIT_MOVE", "actor_unit_id": uid, "player": reactor, "payload": {}})
	var results: Array = []
	for a in steps:
		var act: Dictionary = a.duplicate(true)
		var r: Dictionary = phase.execute_action(act)
		results.append({"action": a, "success": bool(r.get("success", false)), "error": str(r.get("error", "")),
			"changes": r.get("changes", []).duplicate(true) if r.get("success", false) else []})
	rec["steps"] = results
	rec["members"] = _members(phase)
	rec["move"] = phase.active_moves[uid].duplicate(true) if phase.active_moves.has(uid) else null
	rec["units"] = _units_view()
	_free(phase)
	return rec
