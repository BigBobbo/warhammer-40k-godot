extends SceneTree

# Parity oracle for the Shooting phase's own window follow-up executors
# (session Y4, checklist 2.13): ShootingPhase._execute_window_followup ->
#   reactive_normal_move / surge_move  _ork11e_start_reactive_move (ReactiveMove11e)
#   shoot                              _ork11e_forced_shoot (GUN-CRAZY SHOW-OFFS)
# and, for a human decider, the ORK11E_REACTIVE_MOVE_* actions
# (_ork11e_validate_reactive_move_gate / _ork11e_process_reactive_move_action /
# _ork11e_finish_reactive_move), run on Godot test boards in the Shooting phase,
# for the reacting player's deployed units (Attached heads, first MAX_HEADS),
# with the follow-up shapes the codex rows return (Orks, Custodes, Space Wolves).
# The RNG runs in test mode (TEST_SEED, counter 0 at each executor call).
# Recorded per case: the executor's return, dice_log, _window_sync_diffs,
# _ork11e_followup, ork11e_reactive_move_info(), the RNG counter, every unit's
# model alive / position / current_wounds after, and (human) each step's
# validation, result changes, info and members.
#
# Usage (repo root; refuses a dirty 40k/ unless --allow-dirty):
#   export PATH="$HOME/bin:$PATH"
#   godot --headless --path 40k -s tools/parity/export_shooting_followup_goldens.gd -- \
#       --out=$PWD/web/packages/engine/test/fixtures/godot-shooting-followups.json
#   gzip -9 -n -f web/packages/engine/test/fixtures/godot-shooting-followups.json
#
# Pure tooling: changes no game behaviour, writes nothing into res://.

const Lib = preload("res://tools/parity/data_goldens_lib.gd")
var RulesEngineScript
const SAVES := ["res://tests/saves/ork11e_orks_reactive.w40ksave", "res://tests/saves/cus11e_c5_reactive.w40ksave",
	"res://tests/saves/ork11e_ab_shoot.w40ksave", "res://tests/saves/cus11e_c7_enemy_shoot.w40ksave"]
const TEST_SEED := 4242
const MAX_HEADS := 4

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
		_out_path = "user://parity/godot-shooting-followups.json"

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
		push_error("[ShootingFollowupGoldens] 40k/ has local changes (%s); refusing (pass --allow-dirty to override)" % commit)
		return 3
	RulesEngineScript = load("res://autoloads/RulesEngine.gd")
	_gs = root.get_node("GameState")
	_ai = root.get_node("AIPlayer")
	GameConstants.edition = 11
	var boards: Array = []
	var n := 0
	for path in SAVES:
		var base: Dictionary = root.get_node("StateSerializer").deserialize_game_state(FileAccess.get_file_as_string(path))
		if base.is_empty():
			push_error("[ShootingFollowupGoldens] cannot read %s" % path)
			return 2
		var board := _board(path, base)
		n += board.cases.size()
		boards.append(board)
		print("[ShootingFollowupGoldens] %s: %d cases" % [path.get_file(), board.cases.size()])
	RulesEngineScript.set_test_seed(-1)
	var out := {"header": Lib.header("shooting_followups", {"format": "w40k-shooting-followups", "format_version": 1, "test_seed": TEST_SEED}), "boards": boards}
	if not Lib.write_text(_out_path, Lib.to_json(out)):
		return 2
	print("[ShootingFollowupGoldens] wrote %s (%d cases)" % [_out_path, n])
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
		if str(u.get("attached_to", "")) not in ["", "<null>"]:
			continue
		if int(u.get("owner", 0)) == reactor:
			heads.append(str(uid))
		elif int(u.get("owner", 0)) == active:
			enemies.append(str(uid))
	heads.sort()
	enemies.sort()
	heads = heads.slice(0, MAX_HEADS)
	var cases: Array = []
	for uid in heads:
		var fus: Array = [
			{"type": "reactive_normal_move", "unit_id": uid, "max_inches": 3.0, "source": "Mobile Hunter"},
			{"type": "reactive_normal_move", "unit_id": uid, "max_inches": 6.0, "end_condition": "within_objective_range", "source": "GRAB IT!"},
			{"type": "surge_move", "unit_id": uid, "source": "IMPETUOSITY"},
			{"type": "surge_move", "unit_id": uid, "source": "Vengeful Surge", "roll_bonus": 2},
			{"type": "surge_move", "unit_id": uid, "source": "GOADED INTO ACTION", "reroll_allowed": true},
		]
		for fu in fus:
			cases.append(_case("ai", base, reactor, fu))
		cases.append(_case("human", base, reactor, fus[0]))
		cases.append(_case("human", base, reactor, fus[4]))
		for eid in enemies.slice(0, 2):
			cases.append(_case("ai", base, reactor, {"type": "shoot", "unit_id": uid, "forced_target_id": eid, "source": "GUN-CRAZY SHOW-OFFS"}))
	cases.append(_case("ai", base, reactor, {"type": "reactive_normal_move", "unit_id": "NO_SUCH_UNIT", "max_inches": 6.0}))
	cases.append(_case("ai", base, reactor, {"type": "shoot", "unit_id": "NO_SUCH_UNIT", "forced_target_id": "NO_SUCH_UNIT"}))
	return {"save": path.get_file(), "active_player": active, "reactor": reactor, "cases": cases}

func _units_view() -> Dictionary:
	var out := {}
	for uid in _gs.state.units:
		var u: Dictionary = _gs.state.units[uid]
		var models: Array = []
		for m in u.get("models", []):
			models.append({"alive": m.get("alive", true), "position": m.get("position", null), "current_wounds": m.get("current_wounds", null)})
		out[str(uid)] = {"models": models}
	return out

func _counter() -> int:
	return int(RulesEngineScript.RNGService._test_seed_counter)

func _new_phase(base: Dictionary, reactor: int, ai: bool):
	_gs.state = base.duplicate(true)
	_gs.state.meta["phase"] = 8
	_gs.load_from_snapshot(_gs.state.duplicate(true))
	_ai.ai_players = {1: false, 2: false}
	_ai.ai_players[reactor] = ai
	_ai.enabled = ai
	var phase = load("res://phases/ShootingPhase.gd").new()
	root.add_child(phase)
	# After the Node's own `var _rng = RulesEngine.make_rng()`: the executor's draws count from 0.
	RulesEngineScript.set_test_seed(TEST_SEED)
	return phase

func _members(phase) -> Dictionary:
	return {"_ork11e_followup": phase._ork11e_followup.duplicate(true), "_window_followup_pending": phase._window_followup_pending}

## The phase's pending-window decider (ShootingPhase.get_pending_stratagem_window_decider, :5492: a human's reactive
## move is its player's) and BasePhase.allows_cross_turn_action for each seat (it reads the override).
func _decider(phase) -> Dictionary:
	return {"decider": int(phase.get_pending_stratagem_window_decider()),
		"cross_turn": [bool(phase.allows_cross_turn_action({"type": "ORK11E_REACTIVE_MOVE_CONFIRM", "player": 1})),
			bool(phase.allows_cross_turn_action({"type": "ORK11E_REACTIVE_MOVE_CONFIRM", "player": 2}))]}

func _case(kind: String, base: Dictionary, reactor: int, followup: Dictionary) -> Dictionary:
	var phase = _new_phase(base, reactor, kind == "ai")
	var rec := {"kind": kind, "player": reactor, "followup": followup.duplicate(true)}
	var paused := bool(phase._execute_window_followup(reactor, "enemy_has_shot", followup.duplicate(true), {}))
	phase._window_followup_pending = paused
	rec["paused"] = paused
	rec["rng_counter"] = _counter()
	rec["dice_log"] = phase.dice_log.duplicate(true)
	rec["sync_diffs"] = phase._window_sync_diffs.duplicate(true)
	rec["members"] = _members(phase)
	rec["decider"] = _decider(phase)
	rec["info"] = phase.ork11e_reactive_move_info()
	rec["units"] = _units_view()
	if kind == "human" and paused:
		rec["human"] = _human_steps(phase, reactor)
	root.remove_child(phase)
	phase.free()
	_ai.ai_players = {1: false, 2: false}
	_ai.enabled = false
	return rec

## The human's move: the gate's answers, then STAGE (translation, clamped),
## STAGE (per model), RESET, REROLL (surge), AUTO, CONFIRM — each step's
## result applied as PhaseManager would.
func _human_steps(phase, reactor: int) -> Array:
	var fu: Dictionary = phase._ork11e_followup
	var uid := str(fu.unit_id)
	var key := ""
	for k in fu.origin:
		key = str(k)
		break
	var steps: Array = [
		{"type": "SELECT_SHOOTER", "actor_unit_id": uid},
		{"type": "DEBUG_NOOP"},
		{"type": "ORK11E_REACTIVE_MOVE_STAGE", "player": 3 - reactor, "payload": {"translation": {"x": 10.0, "y": 0.0}}},
		{"type": "ORK11E_REACTIVE_MOVE_BOGUS", "player": reactor},
		{"type": "ORK11E_REACTIVE_MOVE_STAGE", "player": reactor, "payload": {"translation": {"x": 1000.0, "y": 500.0}}},
		{"type": "ORK11E_REACTIVE_MOVE_STAGE", "player": reactor, "payload": {"model_positions": {key: {"x": 400.0, "y": 300.0}}}},
		{"type": "ORK11E_REACTIVE_MOVE_RESET", "player": reactor},
		{"type": "ORK11E_REACTIVE_MOVE_REROLL", "player": reactor},
		{"type": "ORK11E_REACTIVE_MOVE_AUTO", "player": reactor},
		{"type": "ORK11E_REACTIVE_MOVE_CONFIRM", "player": reactor},
		{"type": "ORK11E_REACTIVE_MOVE_SKIP", "player": reactor},
		{"type": "ORK11E_REACTIVE_MOVE_STAGE", "player": reactor},
	]
	var out: Array = []
	for a in steps:
		var rec := {"action": a.duplicate(true)}
		var v: Dictionary = phase._ork11e_validate_reactive_move_gate(a)
		rec["gate"] = v
		if v.get("valid", false) == true:
			var before := _counter()
			var res: Dictionary = phase._ork11e_process_reactive_move_action(a)
			rec["success"] = bool(res.get("success", false))
			rec["error"] = str(res.get("error", ""))
			rec["changes"] = res.get("changes", []).duplicate(true)
			rec["draws"] = _counter() - before
			if rec.success:
				_gs.apply_state_changes(res.get("changes", []))
			rec["ended"] = res.get("ork11e_reactive_move_ended", {})
			rec["info"] = res.get("ork11e_reactive_move", {})
			rec["members"] = _members(phase)
			rec["decider"] = _decider(phase)
		out.append(rec)
	rec_units(out)
	return out

func rec_units(out: Array) -> void:
	out.append({"units_after": _units_view()})
