extends SceneTree

## gen_ork11e_aerial_manoover_fixture.gd — builds the AERIAL MANOOVER fixture
## (Codex: Orks 11e Deffkoptas: "At the end of your opponent's Fight phase, if
## this unit is unengaged, you can place this unit in strategic reserves";
## OrkAbilities11e window fight_phase_end, id ork11e_ab_aerial_manoover) for the
## board / web e2e (Z4's gen_cus11e_vbd_fixture.gd pattern):
##
##   tests/saves/ork11e_aerial_manoover_pretrigger.w40ksave — tests/saves/
##       ork11e_orks_active with the Deffkoptas given their codex datasheet
##       (tests/fixtures/ork11e_ab_roster_c.json, processed as a loaded army:
##       "Aerial Manoover"; the save's own Deffkoptas carry the 10e "Aerial
##       Manoeuvres", which is why no Ork save offered it), positions kept
##       (unengaged). Saved in P2's (Custodes') Charge phase: enter the Fight
##       phase (board demo: ?save=ork11e_aerial_manoover_pretrigger&phase=10);
##       nothing is engaged, so the Fight phase ends and the fight_phase_end
##       window offers P1 AERIAL MANOOVER on the Deffkoptas.
##   web/packages/engine/test/fixtures/godot-ork-aerial-manoover-offer.json —
##       Godot's OrkAbilities11e.window_offers(1, "fight_phase_end", {}) on that
##       state in P2's Fight phase (the engine test compares the port's offers).
##
## Usage (from the repo root):
##   godot --headless --path 40k -s tests/helpers/gen_ork11e_aerial_manoover_fixture.gd

const BASE := "ork11e_orks_active"
const OUT_NAME := "ork11e_aerial_manoover_pretrigger"
const UNIT := "U_DEFFKOPTAS_A"
const ROSTER := "ork11e_ab_roster_c"
const OFFER_OUT := "res://../web/packages/engine/test/fixtures/godot-ork-aerial-manoover-offer.json"

var GS = null


func _initialize() -> void:
	await create_timer(0.5).timeout
	quit(0 if _build() else 1)


func _fail(msg: String) -> bool:
	printerr("[ork11e-aerial-manoover-fixture] FAIL: %s" % msg)
	return false


func _build() -> bool:
	var slm = root.get_node_or_null("SaveLoadManager")
	var alm = root.get_node_or_null("ArmyListManager")
	GS = root.get_node_or_null("GameState")
	if slm == null or GS == null or alm == null:
		return _fail("SaveLoadManager / GameState / ArmyListManager missing")
	GameConstants.edition = 11
	DirAccess.make_dir_recursive_absolute(ProjectSettings.globalize_path(slm.save_directory))
	for ext in [".w40ksave", ".meta"]:
		var src = "res://tests/saves/" + BASE + ext
		if FileAccess.file_exists(src):
			DirAccess.copy_absolute(ProjectSettings.globalize_path(src), ProjectSettings.globalize_path(slm.save_directory + BASE + ext))
	if not slm.load_game(BASE):
		return _fail("could not load %s" % BASE)
	var roster: Dictionary = alm._process_army_data(JSON.parse_string(FileAccess.get_file_as_string("res://tests/fixtures/%s.json" % ROSTER)), 1)
	if not roster.get("units", {}).has(UNIT):
		return _fail("%s not in %s" % [UNIT, ROSTER])
	var st: Dictionary = GS.state
	if not st.units.has(UNIT):
		return _fail("%s not in %s" % [UNIT, BASE])
	st.units[UNIT]["meta"] = roster.units[UNIT].meta.duplicate(true)
	st.meta["phase"] = 9  # CHARGE, P2 (Custodes) active: next is P2's Fight phase
	st.meta["active_player"] = 2
	st["phase_log"] = []
	# Godot's own offer on this state in P2's Fight phase (the window's query).
	var OA = load("res://scripts/codex/orks/OrkAbilities11e.gd")
	var probe: Dictionary = st.duplicate(true)
	probe.meta["phase"] = 10
	GS.load_from_snapshot(probe)
	var offers: Array = OA.window_offers(1, "fight_phase_end", {})
	var found := false
	for o in offers:
		if str(o.get("stratagem_id", "")) == "ork11e_ab_aerial_manoover":
			found = true
	if not found:
		return _fail("fight_phase_end offers no AERIAL MANOOVER: %s" % str(offers))
	var f := FileAccess.open(ProjectSettings.globalize_path(OFFER_OUT), FileAccess.WRITE)
	if f == null:
		return _fail("cannot write %s" % OFFER_OUT)
	f.store_string(JSON.stringify({"save": OUT_NAME + ".w40ksave", "player": 1, "window_id": "fight_phase_end", "phase": 10, "active_player": 2, "offers": offers}, "\t") + "\n")
	f.close()
	# Back to the state to save (Charge phase).
	GS.load_from_snapshot(st.duplicate(true))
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
	print("[ork11e-aerial-manoover-fixture] %s written; fight_phase_end offers %d entries incl. AERIAL MANOOVER" % [OUT_NAME, offers.size()])
	return true
