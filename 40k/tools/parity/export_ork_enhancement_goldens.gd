extends SceneTree

# Parity oracle for the Codex: Orks (11e) ENHANCEMENTS (scripts/codex/orks/
# OrkEnhancements11e.gd; session AI2, enhancement coverage campaign): none of the
# 38 fires in the recorded games, so every one is put on a real bearer here and
# every OrkEnhancements11e hook is asked on that board, recording what the TS port
# (web/packages/engine/src/codex/orks/enhancements.ts) must reproduce.
#
# Board: export_ork_passive_goldens.gd's (tests/saves/ork11e_orks_active, P2 Custodian
# Guard A–C kept, P1 the three codex rosters tests/fixtures/ork11e_ab_roster_{a,b,c}.json
# in a grid). Per enhancement (all 15 detachments):
#   * the bearer: the first P1 CHARACTER (in the ATTACH leaders first, attached to their
#     bodyguard) the enhancement's record accepts (bearer_problem == ""), the
#     enhancement written to meta.enhancements, P1's detachment set to the one listing it;
#   * list_build: apply_list_build(bearer) -> applied slugs + the bearer's stats /
#     keywords / weapon names / abilities after;
#   * the built state is exported once per enhancement; each variant's pokes are listed;
#   * per variant (own Shooting, own Fight with the group charged, opponent's
#     Shooting, own Movement, own Charge, opponent's Movement end; and an "embarked"
#     variant: the bearer's group embarked in the first ORKS TRANSPORT that is not a
#     WALKER): the variant's full state, then
#       attack: merge_attack_mods(empty, actor, target, weapon, melee, {}, []) for every
#         group unit x its weapons x targets (Custodian Guard A–C);
#       range_bonus / rapid_fire_grant per (actor, weapon);
#       defence: merge_defence_mods({invuln 0, sources []}, unit, melee / ranged) for
#         the group units, the transport and Custodian Guard A;
#       unit queries (UNIT_Q) for the group units, the transport and the targets;
#       leadership_penalty for every unit; redeploy_enhancement(1 / 2);
#       window_offers(1 / 2, w, ctx) for every WINDOW_ENHANCEMENTS window with ctx
#         {phase, unit_id: bearer head, hit_unit_ids: the targets}, and ai_score for
#         each offer target;
#       smoky_gubbinz_cover(target, attacker model 0) for every group unit x target.
#
# Usage (repo root; refuses a dirty 40k/ unless --allow-dirty):
#   export PATH="$HOME/bin:$PATH"
#   godot --headless --path 40k -s tools/parity/export_ork_enhancement_goldens.gd -- \
#       --out=$PWD/web/packages/engine/test/fixtures/godot-ork-enhancement-goldens.json
#   gzip -9 -n -f web/packages/engine/test/fixtures/godot-ork-enhancement-goldens.json
#
# Pure tooling: changes no game behaviour, writes nothing into res://.

const Lib = preload("res://tools/parity/data_goldens_lib.gd")
const SAVE := "res://tests/saves/ork11e_orks_active.w40ksave"
const ROSTERS := ["ork11e_ab_roster_a", "ork11e_ab_roster_b", "ork11e_ab_roster_c"]
const KEEP_P2 := ["U_CUSTODIAN_GUARD_A", "U_CUSTODIAN_GUARD_B", "U_CUSTODIAN_GUARD_C"]
const PX := 40.0
const ATTACH := {"U_ZODGROD_WORTSNAGGA_A": "U_GRETCHIN_E", "U_PAINBOSS_A": "U_SQUIGHOG_BOYZ_A",
	"U_BIG_MEK_IN_MEGA_ARMOUR_A": "U_MEGANOBZ_B", "U_WARBOSS_A": "U_BOYZ_C", "U_NAZDREG_A": "U_BOYZ_D",
	"U_DEFFKILLA_WARTRIKE_A": "U_WARBIKERS_A", "U_BEASTBOSS_A": "U_BEAST_SNAGGA_BOYZ_B"}
const DET_TITLE := {"war horde": "War Horde", "da big hunt": "Da Big Hunt", "kult of speed": "Kult of Speed",
	"dread mob": "Dread Mob", "green tide": "Green Tide", "bully boyz": "Bully Boyz",
	"taktikal brigade": "Taktikal Brigade", "blitz brigade": "Blitz Brigade", "wreckas": "Wreckas",
	"runt swarm": "Runt Swarm", "shoota boyz": "Shoota Boyz", "madcap meks": "Madcap Meks",
	"brute bosses": "Brute Bosses", "flyboyz": "Flyboyz", "wurrband": "Wurrband"}

var _out_path := ""
var _allow_dirty := false
var _frames := 0
var _done := false
var _gs
var OA
var E

func _initialize() -> void:
	for a in OS.get_cmdline_user_args():
		var s := str(a)
		if s.begins_with("--out="):
			_out_path = s.split("=", true, 1)[1]
		elif s == "--allow-dirty":
			_allow_dirty = true
	if _out_path == "":
		_out_path = "user://parity/godot-ork-enhancement-goldens.json"

func _process(_delta: float) -> bool:
	if _done:
		return false
	_frames += 1
	if _frames < 3:
		return false
	_done = true
	quit(_run())
	return false

func _json(name: String) -> Dictionary:
	var d = JSON.parse_string(FileAccess.get_file_as_string("res://tests/fixtures/%s.json" % name))
	return d if typeof(d) == TYPE_DICTIONARY else {}

func _run() -> int:
	var commit := Lib.git_commit()
	if commit.ends_with("-dirty") and not _allow_dirty:
		push_error("[OrkEnhGoldens] 40k/ has local changes (%s); refusing (pass --allow-dirty to override)" % commit)
		return 3
	_gs = root.get_node("GameState")
	OA = load("res://scripts/codex/orks/OrkAbilities11e.gd")
	E = load("res://scripts/codex/orks/OrkEnhancements11e.gd")
	GameConstants.edition = 11
	var base: Dictionary = root.get_node("StateSerializer").deserialize_game_state(FileAccess.get_file_as_string(SAVE))
	if base.is_empty():
		push_error("[OrkEnhGoldens] cannot read %s" % SAVE)
		return 2
	var alm = root.get_node("ArmyListManager")
	var rosters := {}
	for r in ROSTERS:
		rosters[r] = alm._process_army_data(_json(r), 1)
	var board := _board(base, rosters)
	var enhs: Array = []
	var slugs: Array = E.NAMES.keys()
	slugs.sort()
	for slug in slugs:
		enhs.append(_enhancement(board, str(slug)))
	var out := {"header": Lib.header("ork_enhancements", {"format": "w40k-ork-enhancement-goldens", "format_version": 1}),
		"save": SAVE.get_file(), "rosters": ROSTERS, "enhancements": enhs}
	if not Lib.write_text(_out_path, Lib.to_json(out)):
		return 2
	var n_v := 0
	var none: Array = []
	for e in enhs:
		n_v += e.variants.size()
		if e.bearer == "":
			none.append(e.slug)
	print("[OrkEnhGoldens] wrote %s (%d enhancements, %d variants; no bearer: %s)" % [_out_path, enhs.size(), n_v, str(none)])
	return 0

## export_ork_passive_goldens.gd's board (same layout).
func _board(base: Dictionary, rosters: Dictionary) -> Dictionary:
	var s: Dictionary = base.duplicate(true)
	for uid in s.units.keys():
		var u: Dictionary = s.units[uid]
		if int(u.get("owner", 0)) == 1 or not uid in KEEP_P2:
			s.units.erase(uid)
	var fac: Dictionary = {}
	var col := 0
	var y := 2.0
	var row_h := 0.0
	for r in ROSTERS:
		var data: Dictionary = rosters[r]
		fac = data.get("faction", {})
		for k in data.get("units", {}):
			var u: Dictionary = data.units[k].duplicate(true)
			u["id"] = k
			u["owner"] = 1
			u["status"] = 2
			u["flags"] = {}
			u.erase("attached_to")
			u["attachment_data"] = {"attached_characters": []}
			var x0 := 2.0 + col * 14.0
			var i := 0
			var big := 1.0
			for m in u.get("models", []):
				m["alive"] = true
				m["current_wounds"] = int(m.get("wounds", 1))
				var r_in := float(m.get("base_mm", 32)) / 25.4
				big = maxf(big, r_in)
				m["position"] = {"x": (x0 + (i % 8) * maxf(1.5, r_in + 0.3)) * PX, "y": (y + int(i / 8) * maxf(1.5, r_in + 0.3)) * PX}
				i += 1
			row_h = maxf(row_h, (int((i - 1) / 8) + 1) * maxf(1.5, big + 0.3))
			s.units[k] = u
			col += 1
			if col == 3:
				col = 0
				y += row_h + 1.0
				row_h = 0.0
	s.factions["1"] = fac.duplicate(true)
	for i in range(KEEP_P2.size()):
		var g: Dictionary = s.units[KEEP_P2[i]]
		g["flags"] = {}
		g["status"] = 2
		var cx := 6.0 + i * 12.0
		for m in g.get("models", []):
			var r_in := float(m.get("base_mm", 32)) / 25.4
			m["position"] = {"x": (cx + r_in / 2.0) * PX, "y": 52.0 * PX}
			cx += r_in + 0.2
	s.meta["battle_round"] = 2
	return s

func _p1_ids(s: Dictionary) -> Array:
	var ids: Array = []
	for uid in s.units:
		if int(s.units[uid].get("owner", 0)) == 1:
			ids.append(str(uid))
	ids.sort()
	return ids

func _has_kw(u: Dictionary, k: String) -> bool:
	for x in u.get("meta", {}).get("keywords", []):
		if str(x).to_upper() == k:
			return true
	return false

## The bearer: ATTACH leaders first, then every other P1 CHARACTER, then any P1 unit; the record accepting it.
func _pick_bearer(s: Dictionary, rec: Dictionary) -> String:
	var order: Array = ATTACH.keys()
	order.sort()
	for uid in _p1_ids(s):
		if not uid in order:
			order.append(uid)
	for uid in order:
		if not s.units.has(uid):
			continue
		var u: Dictionary = s.units[uid]
		if _has_kw(u, "CHARACTER") and E.bearer_problem(rec, u) == "":
			return str(uid)
	# A record naming non-CHARACTER bearers (BOYZ, GRETCHIN, WAGON, AIRCRAFT, KOMMANDOS ...).
	for uid in order:
		if s.units.has(uid) and E.bearer_problem(rec, s.units[uid]) == "":
			return str(uid)
	return ""

func _enhancement(board: Dictionary, slug: String) -> Dictionary:
	var det: String = str(E.DETACHMENT[slug])
	var title: String = str(DET_TITLE.get(det, det))
	var name: String = E.display(slug)
	var rec: Dictionary = E.record(title, name)
	var out := {"slug": slug, "detachment": title, "name": name, "record_found": not rec.is_empty(), "bearer": "", "variants": []}
	# Variant pokes (the TS test re-applies them to `state`): meta.phase / active_player; charged:
	# every group unit flags charged_this_turn + ork11e_riled_up; transport: every group unit
	# embarked_in it (model positions null), appended to its transport_data.embarked_units.
	var s: Dictionary = board.duplicate(true)
	s.factions["1"]["detachment"] = title
	var bearer := _pick_bearer(s, rec)
	out["bearer"] = bearer
	if bearer == "":
		return out
	var bu: Dictionary = s.units[bearer]
	bu.meta["enhancements"] = [name]
	if ATTACH.has(bearer) and s.units.has(ATTACH[bearer]):
		var bid: String = ATTACH[bearer]
		s.units[bid]["attachment_data"] = {"attached_characters": [bearer]}
		bu["attached_to"] = bid
		var p: Dictionary = s.units[bid].models[0].position
		bu.models[0]["position"] = {"x": float(p.x), "y": float(p.y) + 1.6 * PX}
		out["bodyguard"] = bid
	_gs.load_from_snapshot(s.duplicate(true))
	out["bearer_before"] = _gs.state.units[bearer].duplicate(true)
	var applied: Array = E.apply_list_build(bearer, _gs.state.units[bearer], title)
	var bm: Dictionary = _gs.state.units[bearer].meta
	out["list_build"] = {"applied": applied, "stats": bm.get("stats", {}).duplicate(true), "keywords": bm.get("keywords", []).duplicate(true),
		"weapons": bm.get("weapons", []).map(func(w): return str(w.get("name", ""))), "abilities": bm.get("abilities", []).duplicate(true),
		"flag": bm.get(E.F_LIST_BUILD, null)}
	var built: Dictionary = _gs.state.duplicate(true)
	out["state"] = built
	var group: Array = [bearer]
	if out.has("bodyguard"):
		group = [out.bodyguard, bearer]
	var specs := [["own_shooting", 8, 1, false], ["own_fight_charged", 10, 1, true], ["enemy_shooting", 8, 2, false],
		["own_movement", 7, 1, false], ["own_charge", 9, 1, false], ["enemy_movement", 7, 2, false]]
	for sp in specs:
		out.variants.append(_variant(str(sp[0]), built, group, bearer, int(sp[1]), int(sp[2]), bool(sp[3]), ""))
	var transport := ""
	for uid in _p1_ids(built):
		var t: Dictionary = built.units[uid]
		if _has_kw(t, "TRANSPORT") and not _has_kw(t, "WALKER") and not uid in group:
			transport = uid
			break
	if transport != "":
		out.variants.append(_variant("embarked", built, group, bearer, 8, 1, false, transport))
	out["situations"] = _situations(slug, built, bearer, group)
	return out

# ---------------------------------------------------------------------------
# Situations: the enhancements whose effect needs a specific board (a walker near
# the bearer, an engaged enemy, round 1, a phase transition, an embarked Big Mek /
# Warboss, a line of fire through the bearer). Each: {name, phase, active, round,
# seed, pokes: [{op:set, path, value}] applied to the built state (in order), calls:
# [{fn, args, result}] in order (a call may change the state: on_phase_transition,
# poke). The TS test replays the pokes with applyChanges and maps fn to the port.

func _pos(st: Dictionary, uid: String, i: int) -> Dictionary:
	var p = st.units[uid].models[i].position
	return {"x": float(p.x), "y": float(p.y)}

func _first(st: Dictionary, pred: Callable, exclude: Array) -> String:
	var ids: Array = _p1_ids(st)
	for uid in ids:
		if uid in exclude or st.units[uid].get("attached_to", null) != null:
			continue
		if pred.call(st.units[uid]):
			return str(uid)
	return ""

func _embark_pokes(st: Dictionary, uid: String, transport: String) -> Array:
	var out: Array = [{"op": "set", "path": "units.%s.embarked_in" % uid, "value": transport}]
	for i in range(st.units[uid].get("models", []).size()):
		out.append({"op": "set", "path": "units.%s.models.%d.position" % [uid, i], "value": null})
	var emb: Array = st.units[transport].get("transport_data", {}).get("embarked_units", []).duplicate()
	emb.append(uid)
	out.append({"op": "set", "path": "units.%s.transport_data" % transport, "value": {"embarked_units": emb}})
	return out

func _units_view(st: Dictionary) -> Dictionary:
	var out := {}
	for uid in st.units:
		var u: Dictionary = st.units[uid]
		out[str(uid)] = {"flags": u.get("flags", {}).duplicate(true), "models": u.get("models", []).map(func(m): return {"alive": m.get("alive", true), "w": m.get("current_wounds", null), "pos": m.get("position", null)})}
	return out

func _situations(slug: String, built: Dictionary, bearer: String, group: Array) -> Array:
	var out: Array = []
	var st := built
	var bp := _pos(st, bearer, 0)
	match slug:
		"dreadherder":
			var walker := _first(st, func(u): return _has_kw(u, "WALKER") and _has_kw(u, "ORKS") and not _has_kw(u, "BIG MEK"), group)
			if walker != "":
				var pokes: Array = []
				for i in range(st.units[walker].models.size()):
					pokes.append({"op": "set", "path": "units.%s.models.%d.position" % [walker, i], "value": {"x": bp.x + (2.6 + i * 3.0) * PX, "y": bp.y}})
				var calls: Array = [
					{"fn": "conditional_lone_operative", "args": [bearer]},
					{"fn": "window_offers", "args": [1, "unit_selected_to_shoot", {"phase": 8, "unit_id": walker}]},
					{"fn": "window_offers", "args": [1, "unit_selected_to_shoot", {"phase": 8, "unit_id": bearer}]},
					{"fn": "poke", "args": [{"op": "set", "path": "units.%s.flags.%s" % [walker, E.F_DREADHERDER], "value": {"player": 1, "turn_key": "2:1"}}]},
				]
				for w in st.units[walker].meta.get("weapons", []):
					calls.append({"fn": "merge_attack_mods", "args": [walker, "U_CUSTODIAN_GUARD_A", str(w.get("name", "")), str(w.get("type", "")).to_lower() == "melee"]})
				out.append(_run_situation("walker_within_3", st, 8, 1, 2, pokes, calls))
		"wimp_kickaz":
			var pokes := [{"op": "set", "path": "units.U_CUSTODIAN_GUARD_A.models.0.position", "value": {"x": bp.x + 1.6 * PX, "y": bp.y}}]
			var calls: Array = [{"fn": "forces_desperate_escape", "args": ["U_CUSTODIAN_GUARD_A"]},
				{"fn": "desperate_escape_hazard_modifier", "args": ["U_CUSTODIAN_GUARD_A"]}]
			for d in OA.rile_up_diffs(bearer, 1, "end_of_turn", "test"):
				calls.append({"fn": "poke", "args": [d]})
			calls.append({"fn": "desperate_escape_hazard_modifier", "args": ["U_CUSTODIAN_GUARD_A"]})
			calls.append({"fn": "forces_desperate_escape", "args": ["U_CUSTODIAN_GUARD_B"]})
			out.append(_run_situation("enemy_engaged", st, 7, 2, 2, pokes, calls))
		"impulsive_recon":
			var ids: Array = _p1_ids(st)
			out.append(_run_situation("round_1_own", st, 7, 1, 1, [], [{"fn": "allows_first_round_ingress", "args": [bearer]}, {"fn": "first_round_ingress_units", "args": [ids]}]))
			out.append(_run_situation("round_1_enemy", st, 7, 2, 1, [], [{"fn": "allows_first_round_ingress", "args": [bearer]}]))
		"flyboss":
			var other := _first(st, func(u): return _has_kw(u, "ORKS") and (_has_kw(u, "AIRCRAFT") or _has_kw(u, "DEFFKOPTAS")), group)
			if other != "":
				var pokes: Array = []
				for i in range(st.units[other].models.size()):
					pokes.append({"op": "set", "path": "units.%s.models.%d.position" % [other, i], "value": {"x": bp.x + (4.0 + i * 2.0) * PX, "y": bp.y}})
				out.append(_run_situation("aircraft_within_6", st, 7, 1, 2, pokes, [{"fn": "on_ingress_move_ended", "args": [bearer, []]}]))
		"boss_boomer":
			var pokes: Array = []
			for wb in _p1_ids(st):
				if _has_kw(st.units[wb], "WARBOSS") and st.units[wb].get("attached_to", null) == null:
					pokes.append_array(_embark_pokes(st, wb, bearer))
					break
			out.append(_run_situation("warboss_embarked", st, 8, 1, 2, pokes, [{"fn": "boss_boomer_grants", "args": [bearer, "intimidating_motivation"]}, {"fn": "boss_boomer_grants", "args": [bearer, "keep_huntin"]}, {"fn": "boss_boomer_grants", "args": [bearer, "targetin_gizmos"]}]))
		"targetin_gizmos":
			var mek := _first(st, func(u): return _has_kw(u, "BIG MEK"), group)
			if mek != "":
				var pokes := _embark_pokes(st, mek, bearer)
				var calls: Array = []
				for w in st.units[bearer].meta.get("weapons", []):
					calls.append({"fn": "merge_attack_mods", "args": [bearer, "U_CUSTODIAN_GUARD_A", str(w.get("name", "")), str(w.get("type", "")).to_lower() == "melee"]})
				for d in OA.rile_up_diffs(bearer, 1, "end_of_turn", "test"):
					calls.append({"fn": "poke", "args": [d]})
				for w in st.units[bearer].meta.get("weapons", []):
					calls.append({"fn": "merge_attack_mods", "args": [bearer, "U_CUSTODIAN_GUARD_A", str(w.get("name", "")), str(w.get("type", "")).to_lower() == "melee"]})
				out.append(_run_situation("big_mek_embarked", st, 8, 1, 2, pokes, calls))
		"smoky_gubbinz":
			var tgt := _first(st, func(u): return _has_kw(u, "INFANTRY") and not _has_kw(u, "CHARACTER"), group)
			if tgt != "":
				var pokes: Array = []
				for i in range(st.units[tgt].models.size()):
					pokes.append({"op": "set", "path": "units.%s.models.%d.position" % [tgt, i], "value": {"x": bp.x + (i % 3 - 1) * 1.3 * PX, "y": bp.y - (6.0 + int(i / 3) * 1.3) * PX}})
				pokes.append({"op": "set", "path": "units.U_CUSTODIAN_GUARD_A.models.0.position", "value": {"x": bp.x, "y": bp.y + 8.0 * PX}})
				pokes.append({"op": "set", "path": "units.U_CUSTODIAN_GUARD_B.models.0.position", "value": {"x": bp.x + 20.0 * PX, "y": bp.y + 8.0 * PX}})
				out.append(_run_situation("line_through_bearer", st, 8, 2, 2, pokes, [
					{"fn": "smoky_gubbinz_cover", "args": [tgt, "U_CUSTODIAN_GUARD_A", 0]},
					{"fn": "smoky_gubbinz_cover", "args": [tgt, "U_CUSTODIAN_GUARD_B", 0]},
					{"fn": "smoky_gubbinz_cover", "args": [bearer, "U_CUSTODIAN_GUARD_A", 0]}]))
		"mekwaaagh_mastermind":
			out.append(_run_situation("phase_start", st, 7, 1, 2, [], [{"fn": "on_phase_transition", "args": [7, 8]}]))
		"surly_as_a_squiggoth":
			var calls: Array = [{"fn": "on_phase_transition", "args": [7, 8]}]
			for i in range(st.units[bearer].models.size()):
				calls.append({"fn": "poke", "args": [{"op": "set", "path": "units.%s.models.%d.alive" % [bearer, i], "value": false}]})
				calls.append({"fn": "poke", "args": [{"op": "set", "path": "units.%s.models.%d.current_wounds" % [bearer, i], "value": 0}]})
			calls.append({"fn": "on_phase_transition", "args": [8, 9]})
			calls.append({"fn": "on_phase_transition", "args": [9, 10]})
			for sd in [4242, 7, 99]:
				out.append(_run_situation("destroyed_in_phase_seed_%d" % sd, st, 7, 1, 2, [], calls.duplicate(true), sd))
		"da_boss_is_watchin":
			out.append(_run_situation("use_movement_phase_start", st, 7, 1, 2, [], [
				{"fn": "use_first_offer", "args": [1, "movement_phase_start", {"phase": 7, "window_id": "movement_phase_start"}]},
				{"fn": "window_offers", "args": [1, "movement_phase_start", {"phase": 7}]}]))
		"temperamental_shokka":
			for sd in [4242, 7, 99, 3]:
				var calls: Array = [{"fn": "use_first_offer", "args": [1, "unit_selected_to_shoot", {"phase": 8, "unit_id": bearer, "window_id": "unit_selected_to_shoot"}]}]
				for w in st.units[bearer].meta.get("weapons", []):
					calls.append({"fn": "merge_attack_mods", "args": [bearer, "U_CUSTODIAN_GUARD_A", str(w.get("name", "")), str(w.get("type", "")).to_lower() == "melee"]})
					calls.append({"fn": "range_bonus", "args": [bearer, str(w.get("name", ""))]})
				calls.append({"fn": "after_unit_shot", "args": [bearer, ["U_CUSTODIAN_GUARD_A"]]})
				calls.append({"fn": "on_phase_transition", "args": [8, 9]})
				out.append(_run_situation("use_and_shot_seed_%d" % sd, st, 8, 1, 2, [], calls, sd))
		"enhanced_runt_maw":
			var pokes: Array = []
			for i in range(KEEP_P2.size()):
				pokes.append({"op": "set", "path": "units.%s.models.0.position" % KEEP_P2[i], "value": {"x": bp.x + (4.0 + i * 3.0) * PX, "y": bp.y + 6.0 * PX}})
			out.append(_run_situation("hit_three", st, 8, 1, 2, pokes, [
				{"fn": "use_first_offer", "args": [1, "unit_has_shot", {"phase": 8, "unit_id": bearer, "hit_unit_ids": KEEP_P2.duplicate(), "window_id": "unit_has_shot"}]}]))
			out.append(_run_situation("hit_one", st, 8, 1, 2, pokes, [{"fn": "after_unit_shot", "args": [bearer, ["U_CUSTODIAN_GUARD_A"]]}]))
		"supa_glowy_fing":
			var assigns: Array = []
			for w in st.units[bearer].meta.get("weapons", []):
				assigns.append({"weapon_id": str(w.get("name", "")).to_lower().replace(" ", "_"), "target_unit_id": "U_CUSTODIAN_GUARD_A", "model_ids": []})
			for sd in [4242, 7]:
				out.append(_run_situation("targets_confirmed_seed_%d" % sd, st, 8, 1, 2, [], [
					{"fn": "on_targets_confirmed", "args": [bearer, assigns]},
					{"fn": "after_unit_shot", "args": [bearer, ["U_CUSTODIAN_GUARD_A"]]},
					{"fn": "on_phase_transition", "args": [8, 9]}], sd))
		"morgogs_finkin_cap":
			for sd in [4242, 7, 99]:
				out.append(_run_situation("use_enemy_movement_end_seed_%d" % sd, st, 7, 2, 2, [], [
					{"fn": "use_first_offer", "args": [1, "movement_phase_end", {"phase": 7, "window_id": "movement_phase_end"}]},
					{"fn": "window_offers", "args": [1, "movement_phase_end", {"phase": 7}]},
					{"fn": "use_first_offer", "args": [1, "movement_phase_end", {"phase": 7, "window_id": "movement_phase_end"}]}], sd))
	if slug == "dreadherder" and not out.is_empty():
		var walker_sit: Dictionary = out[0]
		var pokes: Array = walker_sit.pokes.duplicate(true)
		out.append(_run_situation("use_from_big_mek", st, 8, 1, 2, pokes, [
			{"fn": "use_first_offer", "args": [1, "unit_selected_to_shoot", {"phase": 8, "unit_id": bearer, "window_id": "unit_selected_to_shoot"}]}]))
	return out

func _after(re) -> Dictionary:
	return {"units": _units_view(_gs.state), "players": _gs.state.get("players", {}).duplicate(true), "counter": int(re.RNGService._test_seed_counter)}

func _run_situation(name: String, built: Dictionary, phase: int, active: int, battle_round: int, pokes: Array, calls: Array, seed_val: int = 4242) -> Dictionary:
	var s: Dictionary = built.duplicate(true)
	s.meta["phase"] = phase
	s.meta["active_player"] = active
	s.meta["battle_round"] = battle_round
	_gs.load_from_snapshot(s)
	_gs.apply_state_changes(pokes.duplicate(true))
	var re = root.get_node("RulesEngine")
	re.set_test_seed(seed_val)
	var rec := {"name": name, "phase": phase, "active": active, "round": battle_round, "seed": seed_val, "pokes": pokes, "calls": []}
	for c in calls:
		var a: Array = c.args
		var r = null
		var st: Dictionary = _gs.state
		match str(c.fn):
			"poke":
				_gs.apply_state_changes([a[0]])
			"conditional_lone_operative":
				r = E.conditional_lone_operative(st.units[a[0]])
			"window_offers":
				r = E.window_offers(int(a[0]), str(a[1]), (a[2] as Dictionary).duplicate(true))
			"merge_attack_mods":
				var au: Dictionary = st.units[a[0]]
				var wp := {}
				for w in au.meta.get("weapons", []):
					if str(w.get("name", "")) == str(a[2]):
						wp = w
						break
				r = E.merge_attack_mods(OA._empty_mods(), au, st.units[a[1]], wp, bool(a[3]), {}, [])
			"forces_desperate_escape":
				r = E.forces_desperate_escape(str(a[0]), {})
			"desperate_escape_hazard_modifier":
				r = int(E.desperate_escape_hazard_modifier(str(a[0]), {}))
			"allows_first_round_ingress":
				r = E.allows_first_round_ingress(st.units[a[0]])
			"first_round_ingress_units":
				r = E.first_round_ingress_units(a[0])
			"on_ingress_move_ended":
				r = E.on_ingress_move_ended(str(a[0]), a[1])
			"boss_boomer_grants":
				r = E.boss_boomer_grants(st.units[a[0]], str(a[1]))
			"smoky_gubbinz_cover":
				r = E.smoky_gubbinz_cover(st.units[a[0]], st.units[a[1]].models[int(a[2])])
			"on_phase_transition":
				E.on_phase_transition(int(a[0]), int(a[1]))
				r = _after(re)
			"range_bonus":
				var au2: Dictionary = st.units[a[0]]
				var wp2 := {}
				for w in au2.meta.get("weapons", []):
					if str(w.get("name", "")) == str(a[1]):
						wp2 = w
				r = float(E.range_bonus(au2, wp2))
			"use_first_offer":
				# Resolved now: the first offer's first target (first secondary option / first
				# variant), recorded as an explicit "use" call (the TS test replays that).
				var offers: Array = E.window_offers(int(a[0]), str(a[1]), (a[2] as Dictionary).duplicate(true))
				if offers.is_empty():
					rec.calls.append({"fn": "window_offers", "args": [a[0], a[1], a[2]], "result": offers})
					continue
				var o: Dictionary = offers[0]
				var t: Dictionary = o.targets[0]
				var uctx: Dictionary = (a[2] as Dictionary).duplicate(true)
				if t.has("secondary"):
					uctx["secondary_id"] = str(t.secondary.options[0].id)
				if t.has("variants"):
					uctx["variant_id"] = str(t.variants[0].id)
				var ua := [int(a[0]), str(o.stratagem_id), str(t.unit_id), uctx]
				var res: Dictionary = E.use(int(a[0]), str(o.stratagem_id), str(t.unit_id), uctx.duplicate(true))
				rec.calls.append({"fn": "use", "args": ua, "result": {"res": res, "after": _after(re)}})
				continue
			"after_unit_shot":
				var d: Array = E.after_unit_shot(str(a[0]), a[1])
				r = {"diffs": d, "after": _after(re)}
			"on_targets_confirmed":
				E.on_targets_confirmed(str(a[0]), a[1])
				r = _after(re)
		rec.calls.append({"fn": c.fn, "args": a, "result": r})
	return rec

func _variant(vname: String, built: Dictionary, group: Array, bearer: String, phase: int, active: int, charged: bool, transport: String) -> Dictionary:
	var s: Dictionary = built.duplicate(true)
	s.meta["phase"] = phase
	s.meta["active_player"] = active
	if charged:
		for uid in group:
			s.units[uid].flags["charged_this_turn"] = true
			s.units[uid].flags["ork11e_riled_up"] = true
	if transport != "":
		var t: Dictionary = s.units[transport]
		if not t.has("transport_data"):
			t["transport_data"] = {}
		var emb: Array = t.transport_data.get("embarked_units", [])
		for uid in group:
			s.units[uid]["embarked_in"] = transport
			for m in s.units[uid].get("models", []):
				m["position"] = null
			emb.append(uid)
		t.transport_data["embarked_units"] = emb
	_gs.load_from_snapshot(s.duplicate(true))
	var st: Dictionary = _gs.state
	var rec := {"name": vname, "phase": phase, "active": active, "charged": charged, "transport": transport, "group": group.duplicate()}
	var attacks: Array = []
	var ranges: Array = []
	for uid in group:
		var a: Dictionary = st.units[uid]
		for w in a.get("meta", {}).get("weapons", []):
			var melee := str(w.get("type", "")).to_lower() == "melee"
			ranges.append({"a": uid, "w": str(w.get("name", "")), "range_bonus": float(E.range_bonus(a, w)), "rapid": int(E.rapid_fire_grant(a, w))})
			for tid in KEEP_P2:
				attacks.append({"a": uid, "t": tid, "w": str(w.get("name", "")), "melee": melee,
					"mods": E.merge_attack_mods(OA._empty_mods(), a, st.units[tid], w, melee, {}, [])})
	rec["attacks"] = attacks
	rec["ranges"] = ranges
	var qids: Array = group.duplicate()
	if transport != "":
		qids.append(transport)
	qids.append_array(KEEP_P2)
	var defence: Array = []
	for uid in qids:
		for melee in [false, true]:
			defence.append({"u": uid, "melee": melee, "d": E.merge_defence_mods({"invuln": 0, "sources": []}, st.units[uid], melee)})
	rec["defence"] = defence
	var units := {}
	for uid in qids:
		var u: Dictionary = st.units[uid]
		units[uid] = {
			"move": float(E.move_modifier(u)), "fb_shoot": E.fall_back_allows_shoot(u), "fb_charge": E.fall_back_allows_charge(u),
			"charge_reroll": E.charge_reroll_source(u), "deep_strike": E.grants_deep_strike(u), "kill_kommanda": E.kill_kommanda_active(u),
			"infiltrators": E.grants_infiltrators(u), "stealth": E.grants_stealth(u), "leader_extras": E.leader_extras(u),
			"scouts": float(E.scouts_distance(u)), "detect": float(E.detection_range_bonus(u)), "lone_op": E.conditional_lone_operative(u),
			"desperate": E.forces_desperate_escape(uid, {}), "desperate_mod": int(E.desperate_escape_hazard_modifier(uid, {})),
			"first_round_ingress": E.allows_first_round_ingress(u), "psyker": int(E.psyker_level(u)),
			"boss_boomer": {"targetin_gizmos": E.boss_boomer_grants(u, "targetin_gizmos"), "kaptins_hat": E.boss_boomer_grants(u, "kaptins_hat")},
		}
	rec["units"] = units
	var ld := {}
	for uid in st.units:
		ld[str(uid)] = int(E.leadership_penalty(str(uid)))
	rec["leadership_penalty"] = ld
	rec["redeploy"] = {"1": E.redeploy_enhancement(1), "2": E.redeploy_enhancement(2)}
	rec["first_round_ingress_units"] = E.first_round_ingress_units(_p1_ids(st))
	var head: String = str(OA.head_id(bearer))
	var windows: Array = []
	var wids: Array = E.WINDOW_ENHANCEMENTS.keys()
	wids.sort()
	for p in [1, 2]:
		for w in wids:
			var ctx := {"phase": phase, "unit_id": head, "hit_unit_ids": KEEP_P2.duplicate()}
			var offers: Array = E.window_offers(p, str(w), ctx.duplicate(true))
			var scores: Array = []
			for o in offers:
				for t in o.get("targets", []):
					scores.append({"sid": str(o.stratagem_id), "t": str(t.get("unit_id", "")), "score": float(E.ai_score(p, str(o.stratagem_id), str(t.get("unit_id", "")), str(w), ctx))})
			windows.append({"p": p, "w": str(w), "ctx": ctx, "offers": offers, "scores": scores})
	rec["windows"] = windows
	var smoky: Array = []
	for uid in group:
		for tid in KEEP_P2:
			var m0: Dictionary = st.units[tid].models[0]
			smoky.append({"t": uid, "a": tid, "cover": E.smoky_gubbinz_cover(st.units[uid], m0)})
	rec["smoky"] = smoky
	return rec
