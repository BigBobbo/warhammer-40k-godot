extends SceneTree

# Parity oracle for the Space Marines / Space Wolves datasheet abilities no other golden reaches
# (session Z5, .llm/sm-sw-parity-audit.md): the test fixtures carry none of their datasheets, so
# each ability is POKED onto real fixture units (its datasheet name + the ability) and the Godot
# query functions that read it are recorded:
#   SMAbilitiesA.roll_bonus          angels_wrath
#   SMAbilitiesB.attack_mods         close_quarters_firestorm
#   SMAbilitiesC.attack_mods         full_throttle_assault, calgars_champion
#   SMAbilitiesC.grants_deep_strike  grav_chutes
#   SWAbilities11e.attack_mods       battle_lust
#   SWAbilities11e.fod_rule          murder_maker (Fight phase; the nearest friendly unit, made WULFEN)
# For each spec x fixture (sm11e_* for Space Marines, sw11e_* for Space Wolves) x up to 3 units
# of the army's player x {as placed, target moved next to the actor}: the pokes (state diffs,
# applied with GameState.apply_state_changes and recorded verbatim, so the TS test applies the
# very same values) and every listed function's answer, with and without the ability.
#
# Usage (refuses a dirty 40k/ unless --allow-dirty):
#   godot --headless --path 40k -s tools/parity/export_sm_sw_ability_pokes.gd -- \
#       --out=$PWD/web/packages/engine/test/fixtures/godot-sm-sw-ability-pokes.json
#   gzip -9 -n -f web/packages/engine/test/fixtures/godot-sm-sw-ability-pokes.json
#
# Pure tooling: changes no game behaviour; writes only the output file.

const Lib = preload("res://tools/parity/data_goldens_lib.gd")
const Common = preload("res://scripts/codex/space_wolves/SWCommon.gd")

## [slug, ability name (as the datasheet lists it), datasheet name, army ("sm" | "sw")]
const SPECS := [
	["angels_wrath", "Angel's Wrath", "", "sm"],
	["close_quarters_firestorm", "Close-quarters Firestorm", "", "sm"],
	["full_throttle_assault", "Full-throttle Assault", "Outrider Squad", "sm"],
	["calgars_champion", "Calgar's Champion", "Kaius Konorius", "sm"],
	["grav_chutes", "Grav-chutes", "Reiver Squad", "sm"],
	["battle_lust", "Battle Lust", "", "sw"],
	["murder_maker", "Murder-maker", "", "sw"],
]
const ACTORS_PER_FIXTURE := 3

var A
var B
var C
var W
var _out_path := ""
var _allow_dirty := false
var _frames := 0
var _done := false

func _initialize() -> void:
	for a in OS.get_cmdline_user_args():
		var s := str(a)
		if s.begins_with("--out="):
			_out_path = s.split("=", true, 1)[1]
		elif s == "--allow-dirty":
			_allow_dirty = true
	if _out_path == "":
		_out_path = "user://parity/godot-sm-sw-ability-pokes.json"

func _process(_delta: float) -> bool:
	if _done:
		return false
	_frames += 1
	if _frames < 3:
		return false
	_done = true
	quit(_run())
	return false

func _fixtures(prefix: String) -> Array:
	var out: Array = []
	for f in DirAccess.open("res://tests/saves").get_files():
		if f.ends_with(".w40ksave") and f.begins_with(prefix):
			out.append(f)
	out.sort()
	return out

func _run() -> int:
	var commit := Lib.git_commit()
	if commit.ends_with("-dirty") and not _allow_dirty:
		push_error("[SmSwAbilityPokes] 40k/ has local changes (%s); refusing" % commit)
		return 3
	var gs = root.get_node("GameState")
	var ai = root.get_node_or_null("AIPlayer")
	if ai:
		ai.enabled = false
	GameConstants.edition = 11
	A = load("res://scripts/codex/space_marines/SMAbilitiesA.gd")
	B = load("res://scripts/codex/space_marines/SMAbilitiesB.gd")
	C = load("res://scripts/codex/space_marines/SMAbilitiesC.gd")
	W = load("res://scripts/codex/space_wolves/SWAbilities11e.gd")
	var out := {"header": Lib.header("sm_sw_ability_pokes", {"format": "w40k-sm-sw-ability-pokes", "format_version": 1}), "specs": SPECS, "cases": []}
	var nonzero := 0
	for spec in SPECS:
		var army: String = spec[3]
		for f in _fixtures("sm11e_" if army == "sm" else "sw11e_"):
			var st: Dictionary = root.get_node("StateSerializer").deserialize_game_state(FileAccess.get_file_as_string("res://tests/saves/" + f))
			if st.is_empty():
				push_error("[SmSwAbilityPokes] cannot deserialize %s" % f)
				return 2
			gs.state = st
			var player := 0
			for p in [1, 2]:
				if (army == "sm" and Common.is_sm_army(p)) or (army == "sw" and Common.is_sw_army(p)):
					player = p
					break
			if player == 0:
				continue
			var ids: Array = gs.state.units.keys()
			ids.sort()
			var actors: Array = []
			for uid in ids:
				var u: Dictionary = gs.state.units[uid]
				if int(u.get("owner", 0)) == player and Common.is_on_battlefield(u) and actors.size() < ACTORS_PER_FIXTURE:
					actors.append(str(uid))
			var pristine: Dictionary = gs.state.duplicate(true)
			for aid in actors:
				# Murder-maker protects a FRIENDLY WULFEN unit near the holder: its "target" is the nearest friendly unit.
				var tid := _nearest_friend(gs, aid, player) if str(spec[0]) == "murder_maker" else _nearest_enemy(gs, aid, player)
				if tid == "":
					continue
				for variant in ["placed", "adjacent"]:
					for with_ability in [true, false]:
						gs.state = pristine.duplicate(true)
						var pokes := _pokes(gs, spec, aid, tid, variant, with_ability)
						gs.apply_state_changes(pokes.duplicate(true))
						var res := _answers(gs, spec[0], aid, tid)
						if JSON.stringify(res).contains("\"bonus\":1") or JSON.stringify(res).contains("true"):
							nonzero += 1
						out.cases.append({"slug": spec[0], "fixture": f, "actor": aid, "target": tid, "variant": variant, "with_ability": with_ability, "pokes": pokes, "answers": res})
			gs.state = pristine
	out["nonzero_hint"] = nonzero
	print("[SmSwAbilityPokes] %d cases" % out.cases.size())
	if not Lib.write_text(_out_path, Lib.to_json(out)):
		return 2
	print("[SmSwAbilityPokes] wrote %s" % _out_path)
	return 0

func _nearest_enemy(gs, aid: String, player: int) -> String:
	var best := ""
	var bd := INF
	var ids: Array = gs.state.units.keys()
	ids.sort()
	for eid in ids:
		var e: Dictionary = gs.state.units[eid]
		var o := int(e.get("owner", 0))
		if o == player or o == 0 or not Common.is_on_battlefield(e) or Common.head_id(str(eid)) != str(eid):
			continue
		var d: float = Common.group_distance_inches(aid, str(eid))
		if d < bd:
			bd = d
			best = str(eid)
	return best

func _nearest_friend(gs, aid: String, player: int) -> String:
	var best := ""
	var bd := INF
	var ids: Array = gs.state.units.keys()
	ids.sort()
	for fid in ids:
		var f: Dictionary = gs.state.units[fid]
		if str(fid) == aid or int(f.get("owner", 0)) != player or not Common.is_on_battlefield(f) or Common.head_id(str(fid)) != str(fid):
			continue
		var d: float = Common.group_distance_inches(aid, str(fid))
		if d < bd:
			bd = d
			best = str(fid)
	return best

func _pos(m: Dictionary) -> Vector2:
	var p = m.get("position", null)
	if p is Vector2:
		return p
	if p is Dictionary:
		return Vector2(float(p.get("x", 0.0)), float(p.get("y", 0.0)))
	return Vector2.INF

## The pokes as state diffs (plain numbers / strings, so the TS test applies the same values).
func _pokes(gs, spec: Array, aid: String, tid: String, variant: String, with_ability: bool) -> Array:
	var out: Array = []
	var u: Dictionary = gs.state.units[aid]
	if with_ability:
		var abilities: Array = u.get("meta", {}).get("abilities", []).duplicate(true)
		abilities.append(str(spec[1]))
		out.append({"op": "set", "path": "units.%s.meta.abilities" % aid, "value": abilities})
		if str(spec[2]) != "":
			out.append({"op": "set", "path": "units.%s.meta.name" % aid, "value": str(spec[2])})
		if str(spec[0]) == "grav_chutes":
			var wargear: Array = u.get("meta", {}).get("wargear", []).duplicate(true)
			wargear.append("1x Grav-chutes")
			out.append({"op": "set", "path": "units.%s.meta.wargear" % aid, "value": wargear})
	out.append({"op": "set", "path": "units.%s.flags.charged_this_turn" % aid, "value": true})
	if str(spec[0]) == "murder_maker":
		# fod_rule answers in the Fight phase only, for a WULFEN unit of the holder's army.
		out.append({"op": "set", "path": "meta.phase", "value": int(GameStateData.Phase.FIGHT)})
		var kws: Array = gs.state.units[tid].get("meta", {}).get("keywords", []).duplicate(true)
		if not "WULFEN" in kws:
			kws.append("WULFEN")
		out.append({"op": "set", "path": "units.%s.meta.keywords" % tid, "value": kws})
	if variant == "adjacent":
		var a0 := Vector2.INF
		for m in u.get("models", []):
			if bool(m.get("alive", true)) and _pos(m) != Vector2.INF:
				a0 = _pos(m)
				break
		var t: Dictionary = gs.state.units[tid]
		var t0 := Vector2.INF
		for m in t.get("models", []):
			if bool(m.get("alive", true)) and _pos(m) != Vector2.INF:
				t0 = _pos(m)
				break
		if a0 != Vector2.INF and t0 != Vector2.INF:
			var delta := a0 + Vector2(80.0, 0.0) - t0
			var models: Array = t.get("models", [])
			for i in models.size():
				var p := _pos(models[i])
				if p == Vector2.INF:
					continue
				out.append({"op": "set", "path": "units.%s.models.%d.position" % [tid, i], "value": {"x": snappedf(p.x + delta.x, 0.001), "y": snappedf(p.y + delta.y, 0.001)}})
	return out

func _answers(gs, slug: String, aid: String, tid: String) -> Dictionary:
	var a: Dictionary = gs.state.units[aid]
	var t: Dictionary = gs.state.units[tid]
	var res := {}
	match slug:
		"angels_wrath":
			res["A.roll_bonus"] = A.roll_bonus(aid)
		"close_quarters_firestorm":
			res["B.attack_mods.melee"] = B.attack_mods(a, t, {}, true)
			res["B.attack_mods.ranged"] = B.attack_mods(a, t, {}, false)
		"full_throttle_assault", "calgars_champion":
			res["C.attack_mods.melee"] = C.attack_mods(a, t, {}, true)
			res["C.attack_mods.ranged"] = C.attack_mods(a, t, {}, false)
		"grav_chutes":
			res["C.grants_deep_strike"] = C.grants_deep_strike(a)
		"battle_lust":
			res["W.attack_mods.melee"] = W.attack_mods(a, t, {}, true)
			res["W.attack_mods.ranged"] = W.attack_mods(a, t, {}, false)
		"murder_maker":
			res["W.fod_rule.actor"] = W.fod_rule(aid, 0)
			res["W.fod_rule.target"] = W.fod_rule(tid, 0)
	return res
