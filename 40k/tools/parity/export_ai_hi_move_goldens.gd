extends SceneTree

# Parity oracle for AIDecisionMaker._compute_charge_move's Heroic Intervention form
# (action_type "APPLY_HEROIC_INTERVENTION_MOVE", session AI2), the move the
# SELFLESS SERVICE scenario (tests/scenarios/sp/cus11e_selfless_service.json)
# asks the AI for. The charge-move oracle in web/packages/ai covers only
# APPLY_CHARGE_MOVE (the recorded games); this covers the other action_type
# branches (no unit-coherency gate, no target_unit_ids, the HI description).
#
# Board: tests/saves/cus11e_c5_reactive.w40ksave with export_custodes_phase_
# followup_goldens.gd's setup (Orks P1 active, fell back; Custodes P2). For every
# P2 head unit and seed, ChargePhase._execute_window_followup runs SELFLESS
# SERVICE (the real 2D6 roll, capped at 6", and its closest-target pick); when it
# leaves a pending Heroic Intervention charge, _compute_charge_move runs on
# GameState.create_snapshot() with the pending distance and targets, as both
# APPLY_HEROIC_INTERVENTION_MOVE and APPLY_CHARGE_MOVE, and for every roll 1..6
# (the capped range) as well. The snapshot is exported once per distinct state.
#
# Usage (repo root; refuses a dirty 40k/ unless --allow-dirty):
#   export PATH="$HOME/bin:$PATH"
#   godot --headless --path 40k -s tools/parity/export_ai_hi_move_goldens.gd -- \
#       --out=$PWD/web/packages/ai/test/fixtures/godot-ai-hi-move.json
#   gzip -9 -n -f web/packages/ai/test/fixtures/godot-ai-hi-move.json
#
# Pure tooling: changes no game behaviour, writes nothing into res://.

const Lib = preload("res://tools/parity/data_goldens_lib.gd")
const SAVE := "res://tests/saves/cus11e_c5_reactive.w40ksave"
const SEEDS := [3, 9, 17, 31, 44]

var _out_path := ""
var _allow_dirty := false
var _frames := 0
var _done := false
var _gs
var _re

func _initialize() -> void:
	for a in OS.get_cmdline_user_args():
		var s := str(a)
		if s.begins_with("--out="):
			_out_path = s.split("=", true, 1)[1]
		elif s == "--allow-dirty":
			_allow_dirty = true
	if _out_path == "":
		_out_path = "user://parity/godot-ai-hi-move.json"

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
		push_error("[AiHiMove] 40k/ has local changes (%s); refusing (pass --allow-dirty to override)" % commit)
		return 3
	_gs = root.get_node("GameState")
	_re = root.get_node("RulesEngine")
	GameConstants.edition = 11
	var adm = load("res://scripts/AIDecisionMaker.gd")
	var base: Dictionary = root.get_node("StateSerializer").deserialize_game_state(FileAccess.get_file_as_string(SAVE))
	if base.is_empty():
		push_error("[AiHiMove] cannot read %s" % SAVE)
		return 2
	var heads: Array = []
	for uid in base.units:
		if int(base.units[uid].get("owner", 0)) == 2 and str(base.units[uid].get("attached_to", "")) in ["", "<null>"]:
			heads.append(str(uid))
	heads.sort()
	var states := {}
	var cases: Array = []
	for uid in heads:
		for sd in SEEDS:
			_gs.state = base.duplicate(true)
			_gs.apply_state_changes(_pokes(base))
			_gs.state.meta["phase"] = 9
			_gs.load_from_snapshot(_gs.state.duplicate(true))
			_re.set_test_seed(sd)
			var phase = load("res://phases/ChargePhase.gd").new()
			root.add_child(phase)
			phase._execute_window_followup(2, "charge_phase_end", {"type": "cus11e_selfless_service", "unit_id": uid, "source": "SELFLESS SERVICE"}, {})
			var pending: Dictionary = phase.heroic_intervention_pending_charge.duplicate(true)
			root.remove_child(phase)
			phase.free()
			if pending.is_empty() or (pending.get("targets", []) as Array).is_empty():
				continue
			var snap: Dictionary = _gs.create_snapshot()
			var key := Lib.to_json(snap).sha256_text()
			if not states.has(key):
				states[key] = snap
			var rolls: Array = [int(pending.get("distance", 0))]
			for r in range(1, 7):
				if not r in rolls:
					rolls.append(r)
			for rolled in rolls:
				for at in ["APPLY_HEROIC_INTERVENTION_MOVE", "APPLY_CHARGE_MOVE"]:
					var res: Dictionary = adm._compute_charge_move(snap.duplicate(true), uid, int(rolled), (pending.targets as Array).duplicate(), 2, at)
					cases.append({"state": key, "unit_id": uid, "seed": sd, "rolled": int(rolled), "pending_roll": int(rolled) == int(pending.get("distance", 0)),
						"targets": (pending.targets as Array).duplicate(), "player": 2, "action_type": at, "result": res})
	var out := {"header": Lib.header("ai_hi_move", {"format": "w40k-ai-hi-move", "format_version": 1}),
		"save": SAVE.get_file(), "states": states, "cases": cases}
	if not Lib.write_text(_out_path, Lib.to_json(out)):
		return 2
	print("[AiHiMove] wrote %s (%d cases, %d states)" % [_out_path, cases.size(), states.size()])
	return 0

## Orks' Charge turn (P1 active), the Ork units fell back (as export_custodes_phase_followup_goldens.gd).
func _pokes(base: Dictionary) -> Array:
	var out: Array = []
	for uid in base.units:
		if int(base.units[uid].get("owner", 0)) == 1:
			out.append({"op": "set", "path": "units.%s.flags.fell_back" % uid, "value": true})
	out.append({"op": "set", "path": "meta.active_player", "value": 1})
	return out
