extends SceneTree

# Parity oracle for the HUMAN-defender path of the FIRE OVERWATCH snap shot
# (11e 15.08 / 15.09 / 05.03) in MovementPhase (session Y4, human save allocation):
#   _resolve_snap_shooting_followup with a human defender (auto-allocate off):
#     RulesEngine.resolve_shoot_until_wounds, pending_save_data / _snap_saves,
#     the pause (returns true)
#   then, per wound batch, _validate_snap_apply_saves / _process_snap_apply_saves
#   with an APPLY_SAVES whose 11e allocation-group summary is FIXED here (the
#   overlay's own dice are UI-rolled and unseeded in Godot): the summary's set-
#   diffs, a save Command Re-roll (first case of each board), the dice
#   normalisation, the next batch or _snap_finish (post-save [HAZARDOUS],
#   15.09 AFTER SHOOTING, summary) and _finish_window_followup.
# Boards: Godot test saves in the Movement phase; snap pairs = the non-active
# player's units that may FIRE OVERWATCH x the active player's units they can
# snap-shoot (RulesEngine.snap_shooting_targets_11e), first MAX_PAIRS per board.
# RNG in test mode (TEST_SEED, counter 0 at the follow-up).
#
# Usage (repo root; refuses a dirty 40k/ unless --allow-dirty):
#   export PATH="$HOME/bin:$PATH"
#   godot --headless --path 40k -s tools/parity/export_snap_human_saves_goldens.gd -- \
#       --out=$PWD/web/packages/engine/test/fixtures/godot-snap-human-saves.json
#   gzip -9 -n -f web/packages/engine/test/fixtures/godot-snap-human-saves.json
#
# Pure tooling: changes no game behaviour, writes nothing into res://.

const Lib = preload("res://tools/parity/data_goldens_lib.gd")
const SAVES := ["res://tests/saves/ork11e_orks_reactive.w40ksave", "res://tests/saves/cus11e_c5_reactive.w40ksave",
	"res://tests/saves/sm11e_m3a_reactive.w40ksave"]
const TEST_SEED := 515
const MAX_PAIRS := 6

var RulesEngineScript
var _out_path := ""
var _allow_dirty := false
var _frames := 0
var _done := false
var _gs
var _ai
var _ss

func _initialize() -> void:
	for a in OS.get_cmdline_user_args():
		var s := str(a)
		if s.begins_with("--out="):
			_out_path = s.split("=", true, 1)[1]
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

func _run() -> int:
	var commit := Lib.git_commit()
	if commit.ends_with("-dirty") and not _allow_dirty:
		push_error("[SnapHumanSaves] 40k/ has local changes (%s); refusing (pass --allow-dirty to override)" % commit)
		return 3
	RulesEngineScript = load("res://autoloads/RulesEngine.gd")
	_gs = root.get_node("GameState")
	_ai = root.get_node("AIPlayer")
	_ss = root.get_node("SettingsService")
	GameConstants.edition = 11
	var boards: Array = []
	var n := 0
	for path in SAVES:
		var base: Dictionary = root.get_node("StateSerializer").deserialize_game_state(FileAccess.get_file_as_string(path))
		if base.is_empty():
			push_error("[SnapHumanSaves] cannot read %s" % path)
			return 2
		var b := _board(path, base)
		n += b.cases.size()
		boards.append(b)
		print("[SnapHumanSaves] %s: %d cases" % [path.get_file(), b.cases.size()])
	RulesEngineScript.set_test_seed(-1)
	var out := {"header": Lib.header("snap_human_saves", {"format": "w40k-snap-human-saves", "format_version": 1, "test_seed": TEST_SEED}), "boards": boards}
	if not Lib.write_text(_out_path, Lib.to_json(out)):
		return 2
	print("[SnapHumanSaves] wrote %s (%d cases)" % [_out_path, n])
	return 0

func _positioned(u: Dictionary) -> bool:
	for m in u.get("models", []):
		if m.get("alive", true) and m.get("position", null) != null:
			return true
	return false

func _load(base: Dictionary) -> void:
	_gs.state = base.duplicate(true)
	_gs.state.meta["phase"] = 7
	_gs.load_from_snapshot(_gs.state.duplicate(true))
	_ai.ai_players = {1: false, 2: false}
	_ai.enabled = false
	_ss.auto_allocate_wounds = false

func _board(path: String, base: Dictionary) -> Dictionary:
	var active := int(base.meta.get("active_player", 1))
	var reactor := 3 - active
	_load(base)
	var sm = root.get_node("StratagemManager")
	var pairs: Array = []
	var ids: Array = base.units.keys()
	ids.sort()
	for uid in ids:
		var u: Dictionary = base.units[uid]
		if int(u.get("owner", 0)) != reactor or not _positioned(u) or str(u.get("attached_to", "")) not in ["", "<null>"]:
			continue
		var board: Dictionary = _gs.create_snapshot()
		if sm.fire_overwatch_shooter_reason_11e(reactor, str(uid), board) != "":
			continue
		for t in RulesEngineScript.snap_shooting_targets_11e(str(uid), board):
			pairs.append({"shooter_unit_id": str(uid), "target_unit_id": str(t.unit_id)})
			break
		if pairs.size() >= MAX_PAIRS:
			break
	var cases: Array = []
	for i in pairs.size():
		cases.append(_case(base, reactor, active, pairs[i], i == 0))
	return {"save": path.get_file(), "active_player": active, "reactor": reactor, "cases": cases}

func _units_view() -> Dictionary:
	var out := {}
	for uid in _gs.state.units:
		var u: Dictionary = _gs.state.units[uid]
		var models: Array = []
		for m in u.get("models", []):
			models.append({"alive": m.get("alive", true), "current_wounds": m.get("current_wounds", null)})
		out[str(uid)] = {"models": models, "flags": u.get("flags", {}).duplicate(true)}
	return out

## The fixed APPLY_SAVES summary for one batch: the first alive model of the
## target dies (when the batch has wounds), save + Feel No Pain dice blocks,
## and optionally a save Command Re-roll by the defender.
func _summary(save_data: Dictionary, defender: int, with_reroll: bool) -> Dictionary:
	var tid := str(save_data.get("target_unit_id", ""))
	var diffs: Array = []
	var cas := 0
	var models: Array = _gs.get_unit(tid).get("models", [])
	for i in models.size():
		if models[i].get("alive", true):
			diffs.append({"op": "set", "path": "units.%s.models.%d.current_wounds" % [tid, i], "value": 0})
			diffs.append({"op": "set", "path": "units.%s.models.%d.alive" % [tid, i], "value": false})
			cas = 1
			break
	var s := {"is_allocation_11e": true, "target_unit_id": tid, "casualties": cas, "saves_passed": 1, "saves_failed": cas,
		"order_used": ["g0"], "diffs": diffs,
		"dice": [{"context": "save", "rolls_raw": [1, 5], "failed": 1, "sv": "3+"},
			{"context": "feel_no_pain", "rolls": [2], "fnp_value": 5}]}
	if with_reroll:
		s["command_reroll"] = {"used": true, "player": defender, "original": 1, "new": 4}
	return s

func _members(phase) -> Dictionary:
	return {"_snap_saves": phase._snap_saves.duplicate(true), "pending_save_data": phase.pending_save_data.duplicate(true),
		"_snap_after_shooting_units": phase._snap_after_shooting_units.duplicate(true),
		"_window_followup_pending": phase._window_followup_pending}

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

func _case(base: Dictionary, reactor: int, defender: int, pair: Dictionary, with_reroll: bool) -> Dictionary:
	_load(base)
	var phase = load("res://phases/MovementPhase.gd").new()
	root.add_child(phase)
	RulesEngineScript.set_test_seed(TEST_SEED)
	var fu := {"type": "snap_shooting", "shooter_unit_id": pair.shooter_unit_id, "target_unit_id": pair.target_unit_id, "source": "FIRE OVERWATCH"}
	var paused := bool(phase._resolve_snap_shooting_followup(reactor, fu))
	phase._window_followup_pending = paused
	var rec := {"player": reactor, "defender": defender, "followup": fu, "paused": paused,
		"rng_counter": int(RulesEngineScript.RNGService._test_seed_counter),
		"sync_diffs": phase._window_sync_diffs.duplicate(true), "members": _members(phase),
		"result_extra": phase._window_result_extra.duplicate(true), "units": _units_view(), "steps": [],
		"decider": _decider(phase, str(pair.target_unit_id))}
	var guard := 0
	while paused and not phase._snap_saves.is_empty() and guard < 12:
		guard += 1
		var idx := int(phase._snap_saves.get("index", 0))
		var sd: Dictionary = phase._snap_saves.batches[idx]
		var summary := _summary(sd, defender, with_reroll and idx == 0)
		var wrong := {"type": "APPLY_SAVES", "player": reactor, "payload": {"save_results_list": [summary]}}
		var action := {"type": "APPLY_SAVES", "player": defender, "payload": {"save_results_list": [summary]}}
		var step := {"summary": summary, "wrong_player": phase._validate_snap_apply_saves(wrong), "validation": phase._validate_snap_apply_saves(action)}
		var before := int(RulesEngineScript.RNGService._test_seed_counter)
		var res: Dictionary = phase._process_snap_apply_saves(action)
		step["success"] = bool(res.get("success", false))
		step["changes"] = res.get("changes", []).duplicate(true)
		step["save_data_list"] = res.get("save_data_list", [])
		step["dice"] = res.get("dice", [])
		step["draws"] = int(RulesEngineScript.RNGService._test_seed_counter) - before
		step["members"] = _members(phase)
		step["decider"] = _decider(phase, str(pair.target_unit_id))
		step["units"] = _units_view()
		step["players"] = {"1": _gs.state.players["1"].duplicate(true), "2": _gs.state.players["2"].duplicate(true)}
		rec.steps.append(step)
		if phase._snap_saves.is_empty():
			break
	rec["dice_log"] = phase.dice_log.duplicate(true)
	root.remove_child(phase)
	phase.free()
	return rec
