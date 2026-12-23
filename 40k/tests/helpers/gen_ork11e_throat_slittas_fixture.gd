extends SceneTree

## gen_ork11e_throat_slittas_fixture.gd — builds the THROAT SLITTAS fixture
## (Orks; ShootingPhase P1-12: a unit with the "Throat Slittas" ability and an
## enemy within 9" is offered mortal wounds instead of shooting) for the board /
## web e2e (Z4's gen_cus11e_vbd_fixture.gd pattern):
##
##   tests/saves/ork11e_throat_slittas_pretrigger.w40ksave — tests/saves/
##       mirror_orks_postdeploy (the save whose Kommandos carry "Throat Slittas";
##       no 11e datasheet has it) with the Kommandos moved as the parity golden's
##       "close" case does (tools/parity/export_ork_shooting_goldens.gd _ts_cases /
##       _close_offset: the first model 5.5" from the nearest enemy unit's first
##       model, at the first offset where no base overlaps another unit's, the
##       unit shifted as a whole). Saved in the Kommandos' owner's Command phase:
##       enter the Shooting phase (board demo: ?save=ork11e_throat_slittas_pretrigger&phase=8)
##       and select the Kommandos to shoot: the "Use Throat Slittas" / "Shoot
##       Normally" prompt opens.
##
## Usage (from the repo root):
##   godot --headless --path 40k -s tests/helpers/gen_ork11e_throat_slittas_fixture.gd
##
## The engine side: web/packages/engine/test/ork-throat-slittas-fixture.test.ts
## (loads this save and drives SELECT_SHOOTER -> USE / DECLINE against the
## golden's recorded Godot results for the same board).

const BASE := "mirror_orks_postdeploy"
const OUT_NAME := "ork11e_throat_slittas_pretrigger"

var GS = null


func _initialize() -> void:
	await create_timer(0.5).timeout
	quit(0 if _build() else 1)


func _fail(msg: String) -> bool:
	printerr("[ork11e-throat-slittas-fixture] FAIL: %s" % msg)
	return false


func _xy(p) -> Dictionary:
	if p == null:
		return {}
	if typeof(p) == TYPE_VECTOR2:
		return {"x": float(p.x), "y": float(p.y)}
	return {"x": float(p.x), "y": float(p.y)}


func _alive_positioned(u: Dictionary) -> bool:
	if str(u.get("attached_to", "")) not in ["", "<null>"]:
		return false
	if u.get("embarked_in", null) not in [null, ""]:
		return false
	for m in u.get("models", []):
		if m.get("alive", true) and m.get("position", null) != null:
			return true
	return false


func _first_pos(u: Dictionary) -> Dictionary:
	for m in u.get("models", []):
		if m.get("alive", true) and m.get("position", null) != null:
			return _xy(m.position)
	return {}


## The "close" placement: the first of these offsets (first model relative to the
## nearest enemy unit's first model, centre to centre, px) at which no model of
## `uid` overlaps a model of another unit (Measurement.models_overlap), so the
## board shows every Kommandos base clear (a human can click them); 5.5" or 8".
const CLOSE_OFFSETS := [[220.0, 0.0], [0.0, 220.0], [0.0, -220.0], [-220.0, 0.0], [320.0, 0.0], [0.0, 320.0], [0.0, -320.0], [-320.0, 0.0]]

func _close_offset(st: Dictionary, uid: String, me: Dictionary, ep: Dictionary) -> Vector2:
	var meas = root.get_node("Measurement")
	for off in CLOSE_OFFSETS:
		var dx: float = ep.x + float(off[0]) - me.x
		var dy: float = ep.y + float(off[1]) - me.y
		var clear := true
		for m in st.units[uid].get("models", []):
			if not m.get("alive", true) or m.get("position", null) == null:
				continue
			var p := _xy(m.position)
			var moved: Dictionary = m.duplicate()
			moved["position"] = Vector2(p.x + dx, p.y + dy)
			for oid in st.units:
				if str(oid) == uid:
					continue
				for om in st.units[oid].get("models", []):
					if not om.get("alive", true) or om.get("position", null) == null:
						continue
					var o: Dictionary = om.duplicate()
					var op := _xy(om.position)
					o["position"] = Vector2(op.x, op.y)
					if meas.models_overlap(moved, o):
						clear = false
						break
				if not clear:
					break
			if not clear:
				break
		if clear:
			return Vector2(dx, dy)
	push_error("no clear close placement for %s" % uid)
	return Vector2(ep.x + 220.0 - me.x, ep.y - me.y)


func _build() -> bool:
	var slm = root.get_node_or_null("SaveLoadManager")
	GS = root.get_node_or_null("GameState")
	var ua = root.get_node_or_null("UnitAbilityManager")
	if slm == null or GS == null or ua == null:
		return _fail("SaveLoadManager / GameState / UnitAbilityManager missing")
	GameConstants.edition = 11
	DirAccess.make_dir_recursive_absolute(ProjectSettings.globalize_path(slm.save_directory))
	for ext in [".w40ksave", ".meta"]:
		var src = "res://tests/saves/" + BASE + ext
		if FileAccess.file_exists(src):
			DirAccess.copy_absolute(ProjectSettings.globalize_path(src), ProjectSettings.globalize_path(slm.save_directory + BASE + ext))
	if not slm.load_game(BASE):
		return _fail("could not load %s" % BASE)
	var st: Dictionary = GS.state
	# The first unit (sorted ids) with the ability, as the golden's _ts_cases.
	var slittas: Array = []
	for uid in st.units:
		if _alive_positioned(st.units[uid]) and ua.has_throat_slittas_ability(str(uid)):
			slittas.append(str(uid))
	slittas.sort()
	if slittas.is_empty():
		return _fail("no Throat Slittas unit in %s" % BASE)
	var uid: String = slittas[0]
	var owner := int(st.units[uid].get("owner", 0))
	var me := _first_pos(st.units[uid])
	var best := ""
	var best_d := INF
	var keys: Array = st.units.keys()
	keys.sort()
	for eid in keys:
		var e: Dictionary = st.units[eid]
		if int(e.get("owner", 0)) == owner or not _alive_positioned(e):
			continue
		var ep := _first_pos(e)
		var d := Vector2(ep.x - me.x, ep.y - me.y).length()
		if d < best_d:
			best_d = d
			best = str(eid)
	if best == "":
		return _fail("no enemy unit")
	var target := _first_pos(st.units[best])
	var off := _close_offset(st, uid, me, target)
	var dx: float = off.x
	var dy: float = off.y
	for m in st.units[uid].get("models", []):
		var p := _xy(m.get("position", null))
		if p.is_empty():
			continue
		m["position"] = {"x": p.x + dx, "y": p.y + dy}
	st.meta["phase"] = 6  # COMMAND, the Kommandos' owner active
	st.meta["active_player"] = owner
	st["phase_log"] = []
	print("[ork11e-throat-slittas-fixture] %s (P%d) moved next to %s (%s)" % [uid, owner, best, str(st.units[best].get("meta", {}).get("name", best))])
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
	print("[ork11e-throat-slittas-fixture] %s written (res://tests/saves/%s.w40ksave)" % [OUT_NAME, OUT_NAME])
	return true
