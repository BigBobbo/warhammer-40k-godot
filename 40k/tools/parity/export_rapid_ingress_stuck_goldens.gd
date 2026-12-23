extends SceneTree

# Parity oracle: MovementPhase after USE_RAPID_INGRESS when the human's
# set-up is refused (AI3's ledger AI3-RI1). USE clears _awaiting_rapid_ingress
# and selects _rapid_ingress_unit_id (MovementPhase.gd:2541-2544);
# DECLINE_RAPID_INGRESS then validates only while _awaiting_rapid_ingress
# (:2336), and only a successful PLACE_RAPID_INGRESS_REINFORCEMENT clears the
# unit (:2686) — so a refused placement leaves the player with no exit
# (Main.gd:3826 clears only its own UI copy). Recorded on ri_pretrigger
# (round 2, P2 active, P1 Caladius in reserves): END_MOVEMENT, USE on the
# Caladius, then a refused placement (off the board) and, after it, the
# validation of every action that could leave the state, the phase members and
# has_pending_end_of_phase_prompt().
#
# Usage (repo root; refuses a dirty 40k/ unless --allow-dirty):
#   export PATH="$HOME/bin:$PATH"
#   godot --headless --path 40k -s tools/parity/export_rapid_ingress_stuck_goldens.gd -- \
#       --out=$PWD/web/packages/engine/test/fixtures/godot-rapid-ingress-stuck.json
#   gzip -9 -n -f web/packages/engine/test/fixtures/godot-rapid-ingress-stuck.json
#
# Pure tooling: changes no game behaviour, writes nothing into res://.

const Lib = preload("res://tools/parity/data_goldens_lib.gd")
const FIXTURE := "ri_pretrigger"
const UNIT := "U_CALADIUS_GRAV-TANK_E"

var _out_path := ""
var _allow_dirty := false

func _initialize() -> void:
	for a in OS.get_cmdline_user_args():
		var s := str(a)
		if s.begins_with("--out="):
			_out_path = s.split("=", true, 1)[1]
		elif s == "--allow-dirty":
			_allow_dirty = true
	if _out_path == "":
		_out_path = "user://parity/godot-rapid-ingress-stuck.json"
	await create_timer(0.3).timeout
	quit(_run())

func _members(phase) -> Dictionary:
	return {"_awaiting_rapid_ingress": bool(phase._awaiting_rapid_ingress), "_rapid_ingress_player": int(phase._rapid_ingress_player),
		"_rapid_ingress_unit_id": str(phase._rapid_ingress_unit_id), "pending_end_prompt": bool(phase.has_pending_end_of_phase_prompt()),
		"unit_status": int(root.get_node("GameState").state.units[UNIT].status)}

func _v(phase, a: Dictionary) -> Dictionary:
	var r: Dictionary = phase.validate_action(a)
	return {"action": a, "valid": bool(r.get("valid", false))}

func _run() -> int:
	var commit := Lib.git_commit()
	if commit.ends_with("-dirty") and not _allow_dirty:
		push_error("[RapidIngressStuckGoldens] 40k/ has local changes (%s); refusing (pass --allow-dirty to override)" % commit)
		return 3
	var ai = root.get_node("AIPlayer")
	ai.enabled = false
	ai.ai_players = {1: false, 2: false}
	var slm = root.get_node("SaveLoadManager")
	var gs = root.get_node("GameState")
	var pm = root.get_node("PhaseManager")
	DirAccess.make_dir_recursive_absolute(ProjectSettings.globalize_path(slm.save_directory))
	for ext in [".w40ksave", ".meta"]:
		var src = "res://tests/saves/" + FIXTURE + ext
		if FileAccess.file_exists(src):
			DirAccess.copy_absolute(ProjectSettings.globalize_path(src), ProjectSettings.globalize_path(slm.save_directory + FIXTURE + ext))
	if not slm.load_game(FIXTURE):
		push_error("[RapidIngressStuckGoldens] fixture did not load")
		return 1
	gs.state["meta"]["from_save"] = true
	GameConstants.edition = 11
	pm.transition_to_phase(7)
	var phase = pm.get_current_phase_instance()
	for _i in range(4):
		if not phase.has_pending_stratagem_window():
			break
		var w: Dictionary = phase.get_pending_stratagem_window()
		phase.execute_action({"type": "DECLINE_WINDOW_STRATAGEM", "player": int(w.player), "window_id": str(w.window_id)})
	var rec := {}
	var end_r: Dictionary = phase.execute_action({"type": "END_MOVEMENT"})
	rec["end_trigger"] = bool(end_r.get("trigger_rapid_ingress", false))
	rec["after_end"] = _members(phase)
	var use_r: Dictionary = phase.execute_action({"type": "USE_RAPID_INGRESS", "unit_id": UNIT, "player": 1})
	rec["use_success"] = bool(use_r.get("success", false))
	rec["after_use"] = _members(phase)
	var n: int = gs.state.units[UNIT].models.size()
	var off := []
	for i in range(n):
		off.append({"x": -500.0 - 60.0 * i, "y": -500.0})
	var bad := {"type": "PLACE_RAPID_INGRESS_REINFORCEMENT", "unit_id": UNIT, "model_positions": off, "player": 1}
	rec["bad_place"] = bad
	rec["bad_place_valid"] = bool(phase.validate_action(bad).get("valid", false))
	var place_r: Dictionary = phase.execute_action(bad)
	rec["bad_place_success"] = bool(place_r.get("success", false))
	rec["after_bad_place"] = _members(phase)
	rec["exits"] = [
		_v(phase, {"type": "DECLINE_RAPID_INGRESS", "player": 1}),
		_v(phase, {"type": "USE_RAPID_INGRESS", "unit_id": UNIT, "player": 1}),
		_v(phase, {"type": "END_MOVEMENT", "player": 2}),
		_v(phase, {"type": "END_MOVEMENT", "player": 1}),
	]
	rec["phase_still_movement"] = int(gs.get_current_phase()) == 7
	# The active player's END_MOVEMENT (it validates): does it leave the stuck set-up?
	var completed := [false]
	phase.phase_completed.connect(func(): completed[0] = true)
	var end2: Dictionary = phase.execute_action({"type": "END_MOVEMENT", "player": 2})
	rec["end_again_success"] = bool(end2.get("success", false))
	rec["end_again_trigger"] = bool(end2.get("trigger_rapid_ingress", false))
	rec["end_again_completed"] = completed[0]
	rec["after_end_again"] = _members(phase)
	rec["cross_turn_end_p1"] = bool(phase.allows_cross_turn_action({"type": "END_MOVEMENT", "player": 1}))
	var doc := {"header": Lib.header("rapid_ingress_stuck", {"format": "w40k-rapid-ingress-stuck", "format_version": 1}),
		"fixture": FIXTURE, "unit": UNIT, "case": rec}
	if not Lib.write_text(_out_path, Lib.to_json(doc)):
		return 1
	print("[RapidIngressStuckGoldens] wrote %s" % _out_path)
	return 0
