extends SceneTree

## gen_cus11e_vbd_fixture.gd — builds the VICTORY BEFORE DEATH fixture
## (Codex: Adeptus Custodes 11e, Grav-Assault Force) for the board / web e2e:
##
##   tests/saves/cus11e_vbd_pretrigger.w40ksave — tests/saves/cus11e_c5_reactive
##       with test_custodes_codex_other.gd _section_vbd's set-up applied (the
##       same pokes, in Godot): P2 = Adeptus Custodes, detachment Grav-Assault
##       Force; CP 6 each; no unit readied (and Master of Ka'tahs spent this
##       round, Trajann's Moment Shackle spent); the Caladius (1 wound left per
##       model, Sv 7+) centred on obj_home_2 (22", 56"), the Orks' Gretchin C at
##       (31", 49"), Shield-Captain (14", 52"), Trajann (10", 52"); objective
##       control computed by MissionManager.check_all_objectives (P2 holds
##       obj_home_2). Saved in P1's (Orks') Command phase: enter the Shooting
##       phase (board demo: ?save=cus11e_vbd_pretrigger&phase=8) and have the
##       Gretchin shoot the Caladius; when it is destroyed, unit_destroyed opens
##       for P2 with VICTORY BEFORE DEATH and obj_home_2 as the secondary choice.
##
## Usage (from the repo root):
##   godot --headless --path 40k -s tests/helpers/gen_cus11e_vbd_fixture.gd
##
## The engine port of the same section: web/packages/engine/test/
## custodes-codex-other-godot-ports.test.ts.

const BASE := "cus11e_c5_reactive"
const OUT_NAME := "cus11e_vbd_pretrigger"
const PX := 40.0

var GS = null


func _initialize() -> void:
	await create_timer(0.5).timeout
	quit(0 if _build() else 1)


func _fail(msg: String) -> bool:
	printerr("[cus11e-vbd-fixture] FAIL: %s" % msg)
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
	var mm = root.get_node_or_null("MissionManager")
	GS = root.get_node_or_null("GameState")
	if slm == null or GS == null or mm == null:
		return _fail("SaveLoadManager / MissionManager / GameState missing")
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
	st.players["2"]["cp"] = 6
	st.factions["2"]["detachment"] = "Grav-Assault Force"
	var sm = root.get_node_or_null("StratagemManager")
	if sm:
		sm._usage_history = {"1": [], "2": []}
		sm.active_effects = []
		sm.load_faction_stratagems_for_player(2)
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
	for uid in ["U_CALADIUS_A", "U_GRETCHIN_C", "U_SHIELD_CAPTAIN_A", "U_TRAJANN_A"]:
		if not st.units.has(uid):
			return _fail("%s not in %s" % [uid, BASE])
	_move_to("U_CALADIUS_A", Vector2(22.0, 56.0))   # on obj_home_2
	_move_to("U_GRETCHIN_C", Vector2(31.0, 49.0))
	_move_to("U_SHIELD_CAPTAIN_A", Vector2(14.0, 52.0))
	_move_to("U_TRAJANN_A", Vector2(10.0, 52.0))
	for m in st.units.U_CALADIUS_A.models:
		m["current_wounds"] = 1
	st.units.U_CALADIUS_A.meta.stats["save"] = 7
	mm.check_all_objectives()
	var common = load("res://scripts/codex/custodes/CustodesCommon.gd")
	var ctrl := int(common.objective_controller("obj_home_2"))
	if ctrl != 2:
		return _fail("obj_home_2 controller is %d, not 2" % ctrl)
	var other = load("res://scripts/codex/custodes/CustodesCodexOther.gd")
	if not other.vbd_objectives("U_CALADIUS_A", 2).has("obj_home_2"):
		return _fail("Caladius not within range of obj_home_2: %s" % str(other.vbd_objectives("U_CALADIUS_A", 2)))
	st.meta["phase"] = 6  # COMMAND (P1 = Orks active)
	st.meta["active_player"] = 1
	st["phase_log"] = []
	print("[cus11e-vbd-fixture] obj_home_2 controller=%d, Caladius at (%.2f, %.2f)in, P2 detachment %s, CP %d / %d" % [
		ctrl, _centroid("U_CALADIUS_A").x / PX, _centroid("U_CALADIUS_A").y / PX, st.factions["2"]["detachment"],
		int(st.players["1"]["cp"]), int(st.players["2"]["cp"])])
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
	print("[cus11e-vbd-fixture] %s written (res://tests/saves/%s.w40ksave)" % [OUT_NAME, OUT_NAME])
	return true
