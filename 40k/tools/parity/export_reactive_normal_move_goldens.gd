extends SceneTree

# Parity oracle for the shared reactive_normal_move follow-up executor of
# MovementPhase (session Z4): Godot's own _execute_window_followup /
# _ork11e_begin_reactive_normal_move / _ork11e_auto_reactive_move /
# _ork11e_translation_legal / the CONFIRM_UNIT_MOVE reactive tail /
# RESET_UNIT_MOVE re-setup / _ork11e_followup_gate, run on the Godot test
# boards where each codex reacts in the opponent's Movement phase:
#   cus11e_c5_reactive   Custodes react (SWIFT AS THE EAGLE, Mobile Hunter, ...)
#   ork11e_orks_reactive Orks react     (SCARPER!, WHIRLIGIG EVASION, ...)
#   sm11e_m3a_reactive   Space Marines  (Evade and Survive, SHADOW MASTERS, ...)
# for every deployed reacting unit (Attached heads), with the follow-up shapes
# the codex rows return (cap, optional roll, goal "away" + away_from_unit_id).
#   ai     AI decider: the rigid translation search, CONFIRM_UNIT_MOVE applied
#   human  human decider: the pause, active_moves record, RESET_UNIT_MOVE,
#          the gate, then CONFIRM_UNIT_MOVE of the AI's staged moves (if any)
# Recorded per case: the executor's return, dice_log, _window_sync_diffs,
# the phase members the executor owns, active_moves[unit], the units' flags
# and model positions after, and (human) each step's changes / gate answers.
#
# Usage (repo root; refuses a dirty 40k/ unless --allow-dirty):
#   export PATH="$HOME/bin:$PATH"
#   godot --headless --path 40k -s tools/parity/export_reactive_normal_move_goldens.gd -- \
#       --out=$PWD/web/packages/engine/test/fixtures/godot-reactive-normal-move.json
#   gzip -9 -n -f web/packages/engine/test/fixtures/godot-reactive-normal-move.json
#
# Pure tooling: changes no game behaviour, writes nothing into res://.

const Lib = preload("res://tools/parity/data_goldens_lib.gd")
const SAVES := ["res://tests/saves/cus11e_c5_reactive.w40ksave", "res://tests/saves/ork11e_orks_reactive.w40ksave",
	"res://tests/saves/sm11e_m3a_reactive.w40ksave"]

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
		_out_path = "user://parity/godot-reactive-normal-move.json"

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
		push_error("[ReactiveMoveGoldens] 40k/ has local changes (%s); refusing (pass --allow-dirty to override)" % commit)
		return 3
	_gs = root.get_node("GameState")
	_ai = root.get_node("AIPlayer")
	GameConstants.edition = 11
	var boards: Array = []
	var n := 0
	for path in SAVES:
		var base: Dictionary = root.get_node("StateSerializer").deserialize_game_state(FileAccess.get_file_as_string(path))
		if base.is_empty():
			push_error("[ReactiveMoveGoldens] cannot read %s" % path)
			return 2
		var board := _board(path, base)
		n += board.cases.size()
		boards.append(board)
	var out := {"header": Lib.header("reactive_normal_move", {"format": "w40k-reactive-normal-move", "format_version": 1}), "boards": boards}
	if not Lib.write_text(_out_path, Lib.to_json(out)):
		return 2
	print("[ReactiveMoveGoldens] wrote %s (%d cases)" % [_out_path, n])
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
	var enemies: Array = []
	for uid in base.units:
		var u: Dictionary = base.units[uid]
		if not _positioned(u) or bool(u.get("embarked_in", null) not in [null, ""]):
			continue
		if int(u.get("owner", 0)) == reactor and str(u.get("attached_to", "")) in ["", "<null>"]:
			heads.append(str(uid))
		elif int(u.get("owner", 0)) == active:
			enemies.append(str(uid))
	heads.sort()
	enemies.sort()
	var cases: Array = []
	for uid in heads:
		var fus: Array = [
			{"type": "reactive_normal_move", "unit_id": uid, "max_inches": 3.0, "source": "SWIFT AS THE EAGLE"},
			{"type": "reactive_normal_move", "unit_id": uid, "max_inches": 6.0, "source": "Evade and Survive"},
			{"type": "reactive_normal_move", "unit_id": uid, "max_inches": 4.0, "roll": 4, "source": "SCARPER!"},
		]
		for eid in enemies.slice(0, 2):
			fus.append({"type": "reactive_normal_move", "unit_id": uid, "max_inches": 6.0, "goal": "away", "away_from_unit_id": eid, "source": "WHIRLIGIG EVASION"})
		for fu in fus:
			cases.append(_case("ai", base, reactor, fu))
		var hum: Dictionary = _case("human", base, reactor, fus[1])
		cases.append(hum)
	# Edge cases: a 0" cap, an unknown unit.
	if not heads.is_empty():
		cases.append(_case("ai", base, reactor, {"type": "reactive_normal_move", "unit_id": heads[0], "max_inches": 0.0, "source": "X"}))
	cases.append(_case("ai", base, reactor, {"type": "reactive_normal_move", "unit_id": "NO_SUCH_UNIT", "max_inches": 6.0}))
	return {"save": path.get_file(), "active_player": active, "reactor": reactor, "cases": cases}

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

## MovementPhase.get_pending_stratagem_window_decider (:5910) and allows_cross_turn_action (:5929) for
## each seat over a fixed probe set (the follow-up's own actions, an unrelated move, Rapid Ingress,
## END_MOVEMENT) on `uid`: the seat the room / AI wait on and who may act out of turn (Z4-3).
const DECIDER_PROBES := ["CONFIRM_UNIT_MOVE", "STAGE_MODEL_MOVE", "BEGIN_NORMAL_MOVE", "CONFIRM_DISEMBARK", "SKIP_ASSAULT_DISEMBARK",
	"APPLY_SAVES", "USE_RAPID_INGRESS", "END_MOVEMENT"]
func _decider(phase, uid: String) -> Dictionary:
	var cross := {}
	for t in DECIDER_PROBES:
		for p in [1, 2]:
			cross["%s:%d" % [t, p]] = bool(phase.allows_cross_turn_action({"type": t, "actor_unit_id": uid, "player": p}))
	return {"decider": int(phase.get_pending_stratagem_window_decider()), "cross_turn": cross}

func _move_of(phase, uid: String):
	return phase.active_moves[uid].duplicate(true) if phase.active_moves.has(uid) else null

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

func _case(kind: String, base: Dictionary, reactor: int, followup: Dictionary) -> Dictionary:
	var uid := str(followup.get("unit_id", ""))
	var phase = _new_phase(base, reactor, kind == "ai")
	var mm = root.get_node_or_null("MissionManager")
	var rec := {"kind": kind, "player": reactor, "followup": followup.duplicate(true),
		"objective_control_state": mm.objective_control_state.duplicate(true) if mm != null else {}}
	rec["paused"] = bool(phase._execute_window_followup(reactor, "enemy_ended_move", followup.duplicate(true), {}))
	rec["dice_log"] = phase.dice_log.duplicate(true)
	rec["sync_diffs"] = phase._window_sync_diffs.duplicate(true)
	rec["members"] = _members(phase)
	rec["move"] = _move_of(phase, uid)
	rec["decider"] = _decider(phase, uid)
	rec["units"] = _units_view()
	if kind == "human" and rec.paused:
		rec["human"] = _human_steps(phase, base, reactor, uid, followup)
	root.remove_child(phase)
	phase.free()
	_ai.ai_players = {1: false, 2: false}
	_ai.enabled = false
	return rec

## After the human begin: the gate's answers, RESET_UNIT_MOVE (re-setup),
## then CONFIRM_UNIT_MOVE of the moves the AI decider would have staged.
func _human_steps(phase, base: Dictionary, reactor: int, uid: String, followup: Dictionary) -> Dictionary:
	var out := {}
	var other := ""
	for oid in _gs.state.units:
		if str(oid) != uid:
			other = str(oid)
			break
	var probes: Array = [
		{"type": "STAGE_MODEL_MOVE", "actor_unit_id": uid},
		{"type": "CONFIRM_UNIT_MOVE", "actor_unit_id": uid, "player": reactor},
		{"type": "CONFIRM_UNIT_MOVE", "actor_unit_id": uid, "player": 3 - reactor},
		{"type": "BEGIN_NORMAL_MOVE", "actor_unit_id": other},
		{"type": "END_MOVEMENT"},
		{"type": "DEBUG_MOVE", "actor_unit_id": other},
	]
	var gate: Array = []
	for p in probes:
		gate.append({"action": p, "answer": phase._ork11e_followup_gate(p)})
	out["gate"] = gate
	var reset: Dictionary = phase._process_reset_unit_move({"type": "RESET_UNIT_MOVE", "actor_unit_id": uid})
	out["reset_changes"] = reset.get("changes", []).duplicate(true)
	out["move_after_reset"] = _move_of(phase, uid)
	out["members_after_reset"] = _members(phase)
	out["decider_after_reset"] = _decider(phase, uid)
	# The AI decider's staged moves for the same follow-up (a second phase on the same board).
	var staged: Array = []
	var saved_state: Dictionary = _gs.state.duplicate(true)
	var probe = _new_phase(base, reactor, true)
	var probe_md: Dictionary = {}
	probe._ork11e_auto_reactive_move(reactor, uid, float(followup.max_inches), str(followup.source), followup)
	if probe.active_moves.has(uid):
		probe_md = probe.active_moves[uid]
		for mv in probe_md.get("model_moves", []):
			staged.append({"model_id": mv.model_id, "model_source_unit_id": mv.model_source_unit_id, "from": mv.from, "dest": mv.dest,
				"rotation": mv.rotation, "distance": 0.0, "total_distance": 0.0, "crosses_enemy": false})
	root.remove_child(probe)
	probe.free()
	_gs.state = saved_state
	_gs.load_from_snapshot(_gs.state.duplicate(true))
	_ai.ai_players = {1: false, 2: false}
	_ai.enabled = false
	out["staged"] = staged.duplicate(true)
	var md: Dictionary = phase.active_moves[uid]
	for s in staged:
		md.staged_moves.append(s.duplicate(true))
		md.model_distances["%s:%s" % [s.model_source_unit_id, s.model_id]] = root.get_node("Measurement").distance_inches(s.from, s.dest)
	var conf: Dictionary = phase._process_confirm_unit_move({"type": "CONFIRM_UNIT_MOVE", "actor_unit_id": uid, "payload": {}})
	out["confirm_success"] = bool(conf.get("success", false))
	out["confirm_changes"] = conf.get("changes", []).duplicate(true)
	out["move_after_confirm"] = _move_of(phase, uid)
	out["members_after_confirm"] = _members(phase)
	out["decider_after_confirm"] = _decider(phase, uid)
	return out
