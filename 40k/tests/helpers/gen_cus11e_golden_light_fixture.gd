extends SceneTree

## gen_cus11e_golden_light_fixture.gd — builds the GOLDEN LIGHT OF THE
## MOIRAIDES fixture (Codex: Adeptus Custodes 11e, Dread Host) for the board /
## web e2e:
##
##   tests/saves/cus11e_golden_light_pretrigger.w40ksave — tests/saves/
##       cus11e_c5_active with test_custodes_codex_movement.gd
##       _section_golden_light's set-up applied (the same pokes, in Godot):
##       P1 = Adeptus Custodes (active), detachment Dread Host; CP 6 each; no
##       unit readied (Master of Ka'tahs spent this round, Trajann's Moment
##       Shackle spent); the Allarus Custodians in reserves (deep_strike, no
##       positions). Saved in P1's Command phase: enter the Movement phase
##       (board demo: ?save=cus11e_golden_light_pretrigger&phase=7), decline the
##       phase-start windows, and place the Allarus as a reinforcement (e.g.
##       models at x = 6", 8", 10", y = 57"). The placement is held behind
##       unit_selected_to_ingress for P1 with GOLDEN LIGHT OF THE MOIRAIDES on
##       the Allarus (2 CP); after USE / decline the held placement is made.
##       (Main's path, CUS11E_SELECT_INGRESS_UNIT before placing, opens the
##       same window.)
##
## After saving, the generator checks both paths in Godot (exit code 1
## otherwise): CUS11E_SELECT_INGRESS_UNIT opens the window with GOLDEN LIGHT on
## the Allarus; and, from the saved position again, a direct
## PLACE_REINFORCEMENT is held behind the window, USE costs 2 CP and sets
## cus11e_golden_light, and the held placement then sets the unit up.
##
## Usage (from the repo root):
##   godot --headless --path 40k -s tests/helpers/gen_cus11e_golden_light_fixture.gd
##
## The engine port of the same section: web/packages/engine/test/
## custodes-codex-movement-godot-ports.test.ts.

const BASE := "cus11e_c5_active"
const OUT_NAME := "cus11e_golden_light_pretrigger"
const PX := 40.0
const CSV_GOLDEN := "golden-light-of-the-moiraides-dread-host"
const AL := "U_ALLARUS_CUSTODIANS_A"

var GS = null
var slm = null
var pm = null
var sm = null


func _initialize() -> void:
	await create_timer(0.5).timeout
	quit(0 if _build() else 1)


func _fail(msg: String) -> bool:
	printerr("[cus11e-golden-fixture] FAIL: %s" % msg)
	return false


func _pos(m: Dictionary) -> Vector2:
	var p = m.get("position")
	return Vector2(float(p.x), float(p.y)) if p is Dictionary else p


func _centroid(uid: String) -> Vector2:
	var c := Vector2.ZERO
	var n := 0
	for m in GS.state.units[uid].models:
		if m.get("position") != null and m.get("alive", true):
			c += _pos(m)
			n += 1
	return c / maxf(1.0, float(n))


func _move_to(uid: String, at_in: Vector2) -> void:
	var d: Vector2 = at_in * PX - _centroid(uid)
	for m in GS.state.units[uid].models:
		if m.get("position") != null:
			var p := _pos(m)
			m["position"] = {"x": p.x + d.x, "y": p.y + d.y}


func _copy_in(name: String) -> void:
	DirAccess.make_dir_recursive_absolute(ProjectSettings.globalize_path(slm.save_directory))
	for ext in [".w40ksave", ".meta"]:
		var src = "res://tests/saves/" + name + ext
		if FileAccess.file_exists(src):
			DirAccess.copy_absolute(ProjectSettings.globalize_path(src), ProjectSettings.globalize_path(slm.save_directory + name + ext))


func _golden_sid() -> String:
	for s in sm.get_faction_stratagems_for_player(1):
		if str(s.get("csv_id", "")) == CSV_GOLDEN:
			return str(s.id)
	return ""


## Enter MOVEMENT from the saved position and decline the phase-start windows.
func _enter_movement():
	pm.transition_to_phase(7)  # MOVEMENT
	var phase = pm.get_current_phase_instance()
	var g := 0
	while phase != null and phase.has_pending_stratagem_window() and g < 8:
		var w: Dictionary = phase.get_pending_stratagem_window()
		print("[cus11e-golden-fixture] declining %s for P%d" % [str(w.window_id), int(w.player)])
		phase.execute_action({"type": "DECLINE_WINDOW_STRATAGEM", "player": int(w.player), "window_id": str(w.window_id)})
		g += 1
	return phase


func _golden_targets(phase, sid: String) -> Array:
	var out: Array = []
	if not phase.has_pending_stratagem_window():
		return out
	for o in phase.get_pending_stratagem_window().get("offers", []):
		if str(o.get("stratagem_id", "")) == sid:
			for t in o.get("targets", []):
				out.append(str(t.get("unit_id", "")))
	return out


func _build() -> bool:
	slm = root.get_node_or_null("SaveLoadManager")
	pm = root.get_node_or_null("PhaseManager")
	sm = root.get_node_or_null("StratagemManager")
	GS = root.get_node_or_null("GameState")
	if slm == null or GS == null or pm == null or sm == null:
		return _fail("SaveLoadManager / PhaseManager / StratagemManager / GameState missing")
	var ai = root.get_node_or_null("AIPlayer")
	if ai:
		ai.enabled = false
		ai.ai_players = {1: false, 2: false}
	GameConstants.edition = 11
	_copy_in(BASE)
	if not slm.load_game(BASE):
		return _fail("could not load %s" % BASE)
	var st: Dictionary = GS.state
	st.players["1"]["cp"] = 6
	st.players["2"]["cp"] = 6
	st.factions["1"]["detachment"] = "Dread Host"
	sm._usage_history = {"1": [], "2": []}
	sm.active_effects = []
	sm.load_faction_stratagems_for_player(1)
	# _unready()
	var rnd: int = int(GS.get_battle_round())
	for uid in st.units:
		var u: Dictionary = st.units[uid]
		if not (u.get("flags", null) is Dictionary):
			u["flags"] = {}
		u.flags.erase("cus11e_readied")
		u.flags["cus11e_master_of_katahs_round"] = rnd
	if st.units.has("U_TRAJANN_A"):
		st.units.U_TRAJANN_A.flags["moment_shackle_used"] = true
	if not st.units.has(AL):
		return _fail("%s not in %s" % [AL, BASE])
	var al: Dictionary = st.units[AL]
	al["status"] = GS.UnitStatus.IN_RESERVES
	al["reserve_type"] = "deep_strike"
	for m in al.models:
		m["position"] = null
	st.meta["phase"] = 6  # COMMAND (P1 = Custodes active)
	st.meta["active_player"] = 1
	st["phase_log"] = []
	var sid := _golden_sid()
	if sid == "":
		return _fail("GOLDEN LIGHT OF THE MOIRAIDES not among P1's faction stratagems")
	print("[cus11e-golden-fixture] round %d, P1 detachment %s, CP %d / %d, %s in reserves (%s, %d models), GOLDEN LIGHT id %s" % [
		rnd, st.factions["1"]["detachment"], int(st.players["1"]["cp"]), int(st.players["2"]["cp"]), AL, str(al.reserve_type), al.models.size(), sid])
	if not slm.save_game(OUT_NAME):
		return _fail("save_game(%s) failed" % OUT_NAME)
	var dst_dir := ProjectSettings.globalize_path("res://tests/saves/")
	for ext in [".w40ksave", ".meta"]:
		var src: String = slm.save_directory + OUT_NAME + ext
		if not FileAccess.file_exists(src):
			if ext == ".w40ksave":
				return _fail("saved file %s not found" % src)
			continue
		var err := DirAccess.copy_absolute(ProjectSettings.globalize_path(src), dst_dir + OUT_NAME + ext)
		if err != OK:
			return _fail("copy %s -> %s failed (%d)" % [src, dst_dir, err])
	print("[cus11e-golden-fixture] %s written (res://tests/saves/%s.w40ksave)" % [OUT_NAME, OUT_NAME])

	# Check 1 (Main's path): CUS11E_SELECT_INGRESS_UNIT opens the window.
	var phase = _enter_movement()
	var r = phase.execute_action({"type": "CUS11E_SELECT_INGRESS_UNIT", "unit_id": AL, "player": 1})
	var t1 := _golden_targets(phase, sid)
	print("[cus11e-golden-fixture] select: %s, window %s, GOLDEN targets %s" % [str(r.get("success", false)), str(phase.get_pending_stratagem_window().get("window_id", "")) if phase.has_pending_stratagem_window() else "-", str(t1)])
	if not r.get("success", false) or t1 != [AL]:
		return _fail("CUS11E_SELECT_INGRESS_UNIT: unit_selected_to_ingress with GOLDEN LIGHT on %s expected" % AL)

	# Check 2 (direct placement, from the saved position again): held behind the window.
	_copy_in(OUT_NAME)
	if not slm.load_game(OUT_NAME):
		return _fail("could not reload %s" % OUT_NAME)
	sm._usage_history = {"1": [], "2": []}
	sm.active_effects = []
	phase = _enter_movement()
	var mps: Array = []
	for i in range(GS.state.units[AL].models.size()):
		mps.append(Vector2((6.0 + i * 2.0) * PX, 57.0 * PX))
	var pl = phase.execute_action({"type": "PLACE_REINFORCEMENT", "unit_id": AL, "player": 1, "model_positions": mps})
	var t2 := _golden_targets(phase, sid)
	print("[cus11e-golden-fixture] PLACE_REINFORCEMENT: %s %s, window %s, GOLDEN targets %s" % [str(pl.get("success", false)), str(pl.get("error", "")), str(phase.get_pending_stratagem_window().get("window_id", "")) if phase.has_pending_stratagem_window() else "-", str(t2)])
	if not pl.get("success", false) or t2 != [AL]:
		return _fail("PLACE_REINFORCEMENT: held behind unit_selected_to_ingress with GOLDEN LIGHT on %s expected" % AL)
	if GS.state.units[AL].models[0].get("position") != null:
		return _fail("the held placement was made before the window was answered")
	var cp0 := int(GS.state.players["1"]["cp"])
	var use = phase.execute_action({"type": "USE_WINDOW_STRATAGEM", "player": 1, "window_id": "unit_selected_to_ingress", "stratagem_id": sid, "target_unit_id": AL, "context": {}})
	var cp1 := int(GS.state.players["1"]["cp"])
	var flag := bool(GS.state.units[AL].get("flags", {}).get("cus11e_golden_light", false))
	var placed: bool = GS.state.units[AL].models[0].get("position") != null and int(GS.state.units[AL].get("status", -1)) != GS.UnitStatus.IN_RESERVES
	print("[cus11e-golden-fixture] USE: %s %s, CP %d -> %d, cus11e_golden_light %s, placed %s" % [str(use.get("success", false)), str(use.get("error", "")), cp0, cp1, str(flag), str(placed)])
	if not use.get("success", false) or cp1 != cp0 - 2 or not flag or not placed:
		return _fail("USE GOLDEN LIGHT: -2 CP, the flag, and the held placement made expected")
	print("[cus11e-golden-fixture] OK: GOLDEN LIGHT OF THE MOIRAIDES offered on %s (select and direct placement)" % AL)
	return true
