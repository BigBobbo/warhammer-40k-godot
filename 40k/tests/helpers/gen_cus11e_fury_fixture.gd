extends SceneTree

## gen_cus11e_fury_fixture.gd — builds the FURY OF THE EMPEROR fixture
## (Codex: Adeptus Custodes 11e, Lions of the Emperor) for the board / web e2e:
##
##   tests/saves/cus11e_fury_pretrigger.w40ksave — tests/saves/cus11e_c5_active
##       with test_custodes_codex_other.gd _section_fury / _fury_charge's set-up
##       applied (the same pokes, in Godot): P1 = Adeptus Custodes (active),
##       detachment Lions of the Emperor; CP 6 / 0 (P2 cannot FIRE OVERWATCH);
##       no unit readied (and Master of Ka'tahs spent this round, Trajann's
##       Moment Shackle spent); the Allarus Custodians (TERMINATOR) centred at
##       (38", 25") with arrived_from_reserves (an ingress move this turn), the
##       Orks' Nobz at (38", 17"). Saved in P1's Command phase: enter the Charge
##       phase (board demo: ?save=cus11e_fury_pretrigger&phase=9), decline the
##       phase-start windows, and declare a charge with the Allarus Custodians
##       against the Nobz; unit_declares_charge opens for P1 with FURY OF THE
##       EMPEROR on the Allarus (+2 to the charge roll, 1 CP).
##
## After saving, the generator checks it in Godot: CHARGE entered, the
## phase-start windows declined, DECLARE_CHARGE opens unit_declares_charge with
## FURY offered on U_ALLARUS_CUSTODIANS_A (exit code 1 otherwise).
##
## Usage (from the repo root):
##   godot --headless --path 40k -s tests/helpers/gen_cus11e_fury_fixture.gd
##
## The engine port of the same section: web/packages/engine/test/
## custodes-codex-other-godot-ports.test.ts.

const BASE := "cus11e_c5_active"
const OUT_NAME := "cus11e_fury_pretrigger"
const PX := 40.0
const CSV_FURY := "fury-of-the-emperor-lions-of-the-emperor"

var GS = null


func _initialize() -> void:
	await create_timer(0.5).timeout
	quit(0 if _build() else 1)


func _fail(msg: String) -> bool:
	printerr("[cus11e-fury-fixture] FAIL: %s" % msg)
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


func _build() -> bool:
	var slm = root.get_node_or_null("SaveLoadManager")
	var pm = root.get_node_or_null("PhaseManager")
	var sm = root.get_node_or_null("StratagemManager")
	GS = root.get_node_or_null("GameState")
	if slm == null or GS == null or pm == null or sm == null:
		return _fail("SaveLoadManager / PhaseManager / StratagemManager / GameState missing")
	var ai = root.get_node_or_null("AIPlayer")
	if ai:
		ai.enabled = false
		ai.ai_players = {1: false, 2: false}
	GameConstants.edition = 11
	DirAccess.make_dir_recursive_absolute(ProjectSettings.globalize_path(slm.save_directory))
	for ext in [".w40ksave", ".meta"]:
		var src = "res://tests/saves/" + BASE + ext
		if FileAccess.file_exists(src):
			DirAccess.copy_absolute(ProjectSettings.globalize_path(src), ProjectSettings.globalize_path(slm.save_directory + BASE + ext))
	if not slm.load_game(BASE):
		return _fail("could not load %s" % BASE)
	var st: Dictionary = GS.state
	st.players["1"]["cp"] = 6
	st.players["2"]["cp"] = 0   # no FIRE OVERWATCH (_fury_charge)
	st.factions["1"]["detachment"] = "Lions of the Emperor"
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
	for uid in ["U_ALLARUS_CUSTODIANS_A", "U_NOBZ_A"]:
		if not st.units.has(uid):
			return _fail("%s not in %s" % [uid, BASE])
	_move_to("U_ALLARUS_CUSTODIANS_A", Vector2(38.0, 25.0))
	_move_to("U_NOBZ_A", Vector2(38.0, 17.0))
	st.units.U_ALLARUS_CUSTODIANS_A.flags["arrived_from_reserves"] = true
	st.meta["phase"] = 6  # COMMAND (P1 = Custodes active)
	st.meta["active_player"] = 1
	st["phase_log"] = []
	var sid := ""
	for s in sm.get_faction_stratagems_for_player(1):
		if str(s.get("csv_id", "")) == CSV_FURY:
			sid = str(s.id)
	if sid == "":
		return _fail("FURY OF THE EMPEROR not among P1's faction stratagems")
	print("[cus11e-fury-fixture] Allarus at (%.2f, %.2f)in, Nobz at (%.2f, %.2f)in, P1 detachment %s, CP %d / %d, FURY id %s" % [
		_centroid("U_ALLARUS_CUSTODIANS_A").x / PX, _centroid("U_ALLARUS_CUSTODIANS_A").y / PX,
		_centroid("U_NOBZ_A").x / PX, _centroid("U_NOBZ_A").y / PX, st.factions["1"]["detachment"],
		int(st.players["1"]["cp"]), int(st.players["2"]["cp"]), sid])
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
	print("[cus11e-fury-fixture] %s written (res://tests/saves/%s.w40ksave)" % [OUT_NAME, OUT_NAME])
	# Check the saved position in Godot: enter CHARGE, decline the phase-start
	# windows, declare the Allarus' charge; FURY must be offered.
	pm.transition_to_phase(9)  # CHARGE
	var phase = pm.get_current_phase_instance()
	var g := 0
	while phase != null and phase.has_pending_stratagem_window() and g < 8:
		var w: Dictionary = phase.get_pending_stratagem_window()
		print("[cus11e-fury-fixture] declining %s for P%d" % [str(w.window_id), int(w.player)])
		phase.execute_action({"type": "DECLINE_WINDOW_STRATAGEM", "player": int(w.player), "window_id": str(w.window_id)})
		g += 1
	var dec = phase.execute_action({"type": "DECLARE_CHARGE", "actor_unit_id": "U_ALLARUS_CUSTODIANS_A", "player": 1, "payload": {"target_unit_ids": ["U_NOBZ_A"]}})
	if not dec.get("success", false):
		return _fail("DECLARE_CHARGE failed: %s" % str(dec.get("error", dec)))
	if not phase.has_pending_stratagem_window():
		return _fail("DECLARE_CHARGE opened no window")
	var pw: Dictionary = phase.get_pending_stratagem_window()
	var targets: Array = []
	for o in pw.get("offers", []):
		if str(o.get("stratagem_id", "")) == sid:
			for t in o.get("targets", []):
				targets.append(str(t.get("unit_id", "")))
	print("[cus11e-fury-fixture] window %s for P%d, FURY targets %s" % [str(pw.get("window_id", "")), int(pw.get("player", 0)), str(targets)])
	if str(pw.get("window_id", "")) != "unit_declares_charge" or int(pw.get("player", 0)) != 1 or targets != ["U_ALLARUS_CUSTODIANS_A"]:
		return _fail("unit_declares_charge with FURY on U_ALLARUS_CUSTODIANS_A expected")
	print("[cus11e-fury-fixture] OK: FURY OF THE EMPEROR offered on U_ALLARUS_CUSTODIANS_A")
	return true
