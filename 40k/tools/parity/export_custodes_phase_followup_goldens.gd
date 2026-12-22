extends SceneTree

# Parity oracle for the Custodes stratagem follow-ups the phases execute
# (session Z4): Godot's own MovementPhase / ChargePhase executors run on the
# Godot test board tests/saves/cus11e_c5_reactive.w40ksave (Orks P1 active,
# Custodes P2), for every P2 unit and several test seeds:
#   cus11e_reactive_charge  NO ESCAPE      MovementPhase._execute_window_followup
#   cus11e_shoot            RAPID REACTIONS MovementPhase._execute_window_followup
#   cus11e_selfless_service SELFLESS SERVICE ChargePhase._execute_window_followup
# Recorded per case: the executor's return, the phase's dice_log, its
# _window_sync_diffs, the RNG counter before / after, the units' flags and
# model positions / alive after (the follow-ups apply their diffs in place),
# and for SELFLESS SERVICE the pending Heroic Intervention charge.
#
# Usage (repo root; refuses a dirty 40k/ unless --allow-dirty):
#   export PATH="$HOME/bin:$PATH"
#   godot --headless --path 40k -s tools/parity/export_custodes_phase_followup_goldens.gd -- \
#       --out=$PWD/web/packages/engine/test/fixtures/godot-custodes-phase-followups.json
#   gzip -9 -n -f web/packages/engine/test/fixtures/godot-custodes-phase-followups.json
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
		_out_path = "user://parity/godot-custodes-phase-followups.json"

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
		push_error("[CusFollowups] 40k/ has local changes (%s); refusing (pass --allow-dirty to override)" % commit)
		return 3
	_gs = root.get_node("GameState")
	_re = root.get_node("RulesEngine")
	GameConstants.edition = 11
	var base: Dictionary = root.get_node("StateSerializer").deserialize_game_state(FileAccess.get_file_as_string(SAVE))
	if base.is_empty():
		push_error("[CusFollowups] cannot read %s" % SAVE)
		return 2
	var cases: Array = []
	var heads: Array = []
	for uid in base.units:
		if int(base.units[uid].get("owner", 0)) == 2 and str(base.units[uid].get("attached_to", "")) in ["", "<null>"]:
			heads.append(str(uid))
	heads.sort()
	var enemies: Array = []
	for uid in base.units:
		if int(base.units[uid].get("owner", 0)) == 1:
			enemies.append(str(uid))
	enemies.sort()
	for uid in heads:
		for sd in SEEDS:
			cases.append(_case("no_escape", base, uid, sd, {"type": "cus11e_reactive_charge", "unit_id": uid, "target_ids": enemies, "preferred_target_id": "U_BOYZ_B", "source": "NO ESCAPE"}))
			cases.append(_case("selfless", base, uid, sd, {"type": "cus11e_selfless_service", "unit_id": uid, "source": "SELFLESS SERVICE"}))
		for sd in SEEDS.slice(0, 2):
			cases.append(_case("rapid", base, uid, sd, {"type": "cus11e_shoot", "unit_id": uid, "forced_target_id": "U_BOYZ_B", "source": "RAPID REACTIONS"}))
		for eid in enemies:
			if eid != "U_BOYZ_B":
				cases.append(_case("rapid", base, uid, SEEDS[0], {"type": "cus11e_shoot", "unit_id": uid, "forced_target_id": eid, "source": "RAPID REACTIONS"}))
	var out := {"header": Lib.header("custodes_phase_followups", {"format": "w40k-custodes-phase-followups", "format_version": 1}),
		"save": SAVE.get_file(), "pokes": _pokes(base), "cases": cases}
	if not Lib.write_text(_out_path, Lib.to_json(out)):
		return 2
	print("[CusFollowups] wrote %s (%d cases)" % [_out_path, cases.size()])
	return 0

## Orks' Movement / Charge turn (P1 active), the Ork units fell back.
func _pokes(base: Dictionary) -> Array:
	var out: Array = []
	for uid in base.units:
		if int(base.units[uid].get("owner", 0)) == 1:
			out.append({"op": "set", "path": "units.%s.flags.fell_back" % uid, "value": true})
	out.append({"op": "set", "path": "meta.active_player", "value": 1})
	return out

func _units_view() -> Dictionary:
	var out := {}
	for uid in _gs.state.units:
		var u: Dictionary = _gs.state.units[uid]
		var models: Array = []
		for m in u.get("models", []):
			models.append({"alive": m.get("alive", true), "position": m.get("position", null)})
		out[str(uid)] = {"flags": u.get("flags", {}).duplicate(true), "models": models}
	return out

func _case(kind: String, base: Dictionary, uid: String, seed_val: int, followup: Dictionary) -> Dictionary:
	_gs.state = base.duplicate(true)
	_gs.apply_state_changes(_pokes(base))
	_gs.state.meta["phase"] = 9 if kind == "selfless" else 7
	_gs.load_from_snapshot(_gs.state.duplicate(true))
	_re.set_test_seed(seed_val)
	var phase = load("res://phases/ChargePhase.gd").new() if kind == "selfless" else load("res://phases/MovementPhase.gd").new()
	root.add_child(phase)
	var rec := {"kind": kind, "unit_id": uid, "seed": seed_val, "followup": followup.duplicate(true)}
	rec["counter_before"] = int(_re.RNGService._test_seed_counter)
	var window_id := "charge_phase_end" if kind == "selfless" else "enemy_ended_move"
	rec["paused"] = bool(phase._execute_window_followup(2, window_id, followup.duplicate(true), {}))
	rec["counter_after"] = int(_re.RNGService._test_seed_counter)
	rec["dice_log"] = phase.dice_log.duplicate(true)
	rec["sync_diffs"] = phase._window_sync_diffs.duplicate(true)
	rec["units"] = _units_view()
	if kind == "selfless":
		rec["hi"] = {"unit_id": phase.heroic_intervention_unit_id, "player": phase.heroic_intervention_player,
			"pending": phase.heroic_intervention_pending_charge.duplicate(true), "selfless_pending": phase._cus11e_selfless_pending}
		rec["hi"]["pending"].erase("declared_at")
	root.remove_child(phase)
	phase.free()
	return rec
