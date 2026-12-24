extends SceneTree

# Parity oracle for Castellan's Mark's REDEPLOY effect (Codex: Adeptus Custodes 11e,
# Guardians of the Throne; session AI2): "When both players have deployed their armies,
# you can redeploy up to three friendly ADEPTUS CUSTODES units ... set those units up in
# strategic reserves". Godot path: FactionAbilityManager.REDEPLOY_ENHANCEMENTS /
# get_redeploy_enhancement / get_razgit_eligible_units / the 3-slot counter, through the
# live RedeploymentPhase (BEGIN_REDEPLOY / SET_REDEPLOY_MODEL_POS / CONFIRM_REDEPLOY /
# SEND_TO_STRATEGIC_RESERVES / SKIP_REDEPLOY / END_REDEPLOYMENT_PHASE). TS: phases/services.ts
# (FactionAbilityManagerPort) + phases/setup/redeployment.ts.
#
# Board: tests/saves/cus11e_c5_active.w40ksave set to the REDEPLOYMENT phase (P1 active, every
# unit deployed). Cases: the Shield Captain carries Castellan's Mark (P1 sends four units to
# reserves / redeploys one: the 4th is refused), the bearer destroyed, no enhancement, and an
# Ork bearer of Razgit's Magik Map for contrast (bearer's unit excluded). Per step: the action,
# its result (success, errors), then the available actions, the FAM answers, the phase members
# and every unit's status / reserve_type / model positions, and how many times the phase emitted
# phase_completed (entry: after the frame, so the auto-skip's call_deferred has run).
#
# Usage (repo root; refuses a dirty 40k/ unless --allow-dirty):
#   export PATH="$HOME/bin:$PATH"
#   godot --headless --path 40k -s tools/parity/export_castellans_mark_goldens.gd -- \
#       --out=$PWD/web/packages/engine/test/fixtures/godot-castellans-mark-goldens.json
#   gzip -9 -n -f web/packages/engine/test/fixtures/godot-castellans-mark-goldens.json
#
# Pure tooling: changes no game behaviour, writes nothing into res://.

const Lib = preload("res://tools/parity/data_goldens_lib.gd")
const SAVE := "res://tests/saves/cus11e_c5_active.w40ksave"
const PX := 40.0

var _out_path := ""
var _allow_dirty := false
var _frames := 0
var _done := false
var _gs
var _fam

func _initialize() -> void:
	for a in OS.get_cmdline_user_args():
		var s := str(a)
		if s.begins_with("--out="):
			_out_path = s.split("=", true, 1)[1]
		elif s == "--allow-dirty":
			_allow_dirty = true
	if _out_path == "":
		_out_path = "user://parity/godot-castellans-mark-goldens.json"

func _process(_delta: float) -> bool:
	if _done:
		return false
	_frames += 1
	if _frames < 3:
		return false
	_done = true
	_go()
	return false

func _go() -> void:
	var code: int = await _run()
	quit(code)

func _run() -> int:
	var commit := Lib.git_commit()
	if commit.ends_with("-dirty") and not _allow_dirty:
		push_error("[CastellanGoldens] 40k/ has local changes (%s); refusing (pass --allow-dirty to override)" % commit)
		return 3
	_gs = root.get_node("GameState")
	_fam = root.get_node("FactionAbilityManager")
	GameConstants.edition = 11
	var base: Dictionary = root.get_node("StateSerializer").deserialize_game_state(FileAccess.get_file_as_string(SAVE))
	if base.is_empty():
		push_error("[CastellanGoldens] cannot read %s" % SAVE)
		return 2
	var b: Dictionary = base.duplicate(true)
	b.meta["phase"] = 2
	b.meta["active_player"] = 1
	for uid in b.units:
		b.units[uid]["status"] = 2
	var cases: Array = []
	var cm := _with_enh(b, "U_SHIELD_CAPTAIN_A", "Castellan's Mark")
	cases.append(await _case("castellans_mark", cm, [
		{"type": "BEGIN_REDEPLOY", "unit_id": "U_CUSTODIAN_GUARD_A", "player": 1},
		"MOVE_ALL:U_CUSTODIAN_GUARD_A",
		{"type": "CONFIRM_REDEPLOY", "unit_id": "U_CUSTODIAN_GUARD_A", "player": 1},
		{"type": "SEND_TO_STRATEGIC_RESERVES", "unit_id": "U_VIGILATORS_A", "player": 1},
		{"type": "SEND_TO_STRATEGIC_RESERVES", "unit_id": "U_SHIELD_CAPTAIN_A", "player": 1},
		{"type": "SEND_TO_STRATEGIC_RESERVES", "unit_id": "U_PROSECUTORS_A", "player": 1},
		{"type": "BEGIN_REDEPLOY", "unit_id": "U_WITCHSEEKERS_A", "player": 1},
		{"type": "END_REDEPLOYMENT_PHASE", "player": 1},
	]))
	cases.append(await _case("castellans_mark_reserves_first", cm, [
		{"type": "SEND_TO_STRATEGIC_RESERVES", "unit_id": "U_CALADIUS_A", "player": 1},
		{"type": "SKIP_REDEPLOY", "unit_id": "U_TELEMON_A", "player": 1},
		{"type": "SEND_TO_STRATEGIC_RESERVES", "unit_id": "U_TELEMON_A", "player": 1},
		{"type": "SEND_TO_STRATEGIC_RESERVES", "unit_id": "U_BOYZ_B", "player": 1},
		{"type": "END_REDEPLOYMENT_PHASE", "player": 1},
	]))
	var dead := cm.duplicate(true)
	for m in dead.units["U_SHIELD_CAPTAIN_A"].models:
		m["alive"] = false
	# No redeploy unit: the phase completes by call_deferred right after entry (no step to take).
	cases.append(await _case("bearer_destroyed", dead, []))
	cases.append(await _case("no_enhancement", b, []))
	var rz := _with_enh(b, "U_WARBOSS_A", "Razgit's Magik Map")
	rz.meta["active_player"] = 2
	cases.append(await _case("razgit_contrast", rz, [
		{"type": "SEND_TO_STRATEGIC_RESERVES", "unit_id": "U_WARBOSS_A", "player": 2},
		{"type": "SEND_TO_STRATEGIC_RESERVES", "unit_id": "U_BOYZ_B", "player": 2},
		{"type": "END_REDEPLOYMENT_PHASE", "player": 2},
	]))
	var out := {"header": Lib.header("castellans_mark", {"format": "w40k-castellans-mark-goldens", "format_version": 1}),
		"save": SAVE.get_file(), "cases": cases}
	if not Lib.write_text(_out_path, Lib.to_json(out)):
		return 2
	print("[CastellanGoldens] wrote %s (%d cases)" % [_out_path, cases.size()])
	return 0

func _with_enh(b: Dictionary, uid: String, name: String) -> Dictionary:
	var s: Dictionary = b.duplicate(true)
	s.units[uid].meta["enhancements"] = [name]
	return s

func _view(phase) -> Dictionary:
	var units := {}
	for uid in _gs.state.units:
		var u: Dictionary = _gs.state.units[uid]
		units[str(uid)] = {"status": int(u.get("status", 0)), "reserve_type": u.get("reserve_type", null),
			"pos": u.get("models", []).map(func(m): return m.get("position", null))}
	var fam := {}
	for p in [1, 2]:
		fam[str(p)] = {"entry": _fam.get_redeploy_enhancement(p), "eligible": _fam.get_razgit_eligible_units(p),
			"remaining": int(_fam.get_razgit_redeploys_remaining(p)), "available": _fam.is_razgit_redeploy_available(p)}
	return {"units": units, "fam": fam, "active": int(_gs.state.meta.get("active_player", 0)),
		"available": phase.get_available_actions() if phase != null else [],
		"pending": {"1": phase.redeploy_units_pending.get(1, []).duplicate(), "2": phase.redeploy_units_pending.get(2, []).duplicate()} if phase != null else {},
		"completed": phase.redeploy_units_completed.duplicate() if phase != null else [],
		"current": int(phase.current_redeploy_player) if phase != null else 0}

func _case(name: String, s: Dictionary, actions: Array) -> Dictionary:
	_fam._razgit_redeploys_used = {}
	_gs.load_from_snapshot(s.duplicate(true))
	var rec := {"name": name, "state": _gs.state.duplicate(true), "steps": []}
	var phase = load("res://phases/RedeploymentPhase.gd").new()
	root.add_child(phase)
	var done := [0]
	phase.phase_completed.connect(func(): done[0] += 1)
	phase.enter_phase(_gs.create_snapshot())
	rec["entered"] = _view(phase)
	# the auto-skip's call_deferred("_complete_phase") runs at the end of this frame
	await process_frame
	rec["entered"]["phase_completed"] = done[0]
	for a in actions:
		var list: Array = []
		if a is String and str(a).begins_with("MOVE_ALL:"):
			var uid := str(a).substr(9)
			var u: Dictionary = _gs.state.units[uid]
			for i in range(u.models.size()):
				var p = u.models[i].position
				list.append({"type": "SET_REDEPLOY_MODEL_POS", "unit_id": uid, "model_id": str(u.models[i].get("id", "m%d" % (i + 1))), "destination": {"x": float(p.x) + PX, "y": float(p.y)}, "player": 1})
		else:
			list.append(a)
		for act in list:
			var before: int = done[0]
			var r: Dictionary = phase.execute_action(act.duplicate(true))
			var after := _view(phase)
			after["phase_completed"] = done[0] - before
			rec.steps.append({"action": act, "success": bool(r.get("success", false)), "errors": r.get("errors", []), "error": str(r.get("error", "")), "after": after})
	root.remove_child(phase)
	phase.free()
	return rec
