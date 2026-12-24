extends SceneTree

# Parity oracle for Orks / Adeptus Custodes SETUP-phase rules (session AI2): army application
# (ArmyListManager.apply_army_to_game_state: owner / status / re-key, faction block, detachment
# keyword grants), the GameState setup queries the Formations / Deployment / Redeployment / Scout
# phases ask (Deep Strike, Infiltrators, Scouts + distance, fortification, AIRCRAFT must start in
# reserves, redeploy, leaders + bodyguards, transports, army / reserves points and unit counts,
# OrkDetachments11e.reserves_points_value) and the Formations phase's DECLARE_RESERVES verdicts
# (strategic reserves and Deep Strike for every unit on a fresh phase, then every unit declared in
# turn: the 50% reserves points cap and its running totals).
#
# Board: tests/saves/cus11e_c5_active.w40ksave with its units / factions replaced, phase FORMATIONS
# (formations not declared / confirmed). The probe army files are written with JSON.stringify, which
# sorts keys: units load in key order (the TS side stringifies sorted too).
# Armies: the Army Builder's pool (gen_army_data_pool.mjs: every Orks / Custodes datasheet variant),
# one pairing per detachment (Orks detachment i with Custodes detachment i mod n; Custodes P1, Orks
# P2), each detachment's codex enhancements put on the first pool unit Godot's validator accepts as
# a bearer (a copy of it, id U_ENH_<k>), so the detachment rules and the enhancements' setup effects
# (Deep Strike / Infiltrators / Scouts grants, Skyborne Loons reserves value, keyword grants) apply.
#
# Usage (repo root; refuses a dirty 40k/ unless --allow-dirty):
#   node 40k/tools/parity/gen_army_data_pool.mjs /tmp/army-data-pool.json
#   export PATH="$HOME/bin:$PATH"
#   godot --headless --path 40k -s tools/parity/export_setup_rules_goldens.gd -- --pool=/tmp/army-data-pool.json \
#       --out=$PWD/web/packages/engine/test/fixtures/godot-setup-rules-goldens.json
#   gzip -9 -n -f web/packages/engine/test/fixtures/godot-setup-rules-goldens.json
#
# Pure tooling: changes no game behaviour; writes only user://armies/_setup_probe.json (removed).

const Lib = preload("res://tools/parity/data_goldens_lib.gd")
const ER := preload("res://scripts/codex/EnhancementRules11e.gd")
const OE := preload("res://scripts/codex/orks/OrkEnhancements11e.gd")
const OD := preload("res://scripts/codex/orks/OrkDetachments11e.gd")
const SAVE := "res://tests/saves/cus11e_c5_active.w40ksave"
const PROBE := "_setup_probe"
const FACTIONS := {"adeptus-custodes": 1, "orks": 2}

var _out_path := ""
var _pool_path := ""
var _allow_dirty := false
var _frames := 0
var _done := false
var _gs
var _al

func _initialize() -> void:
	for a in OS.get_cmdline_user_args():
		var s := str(a)
		if s.begins_with("--out="):
			_out_path = s.split("=", true, 1)[1]
		elif s.begins_with("--pool="):
			_pool_path = s.split("=", true, 1)[1]
		elif s == "--allow-dirty":
			_allow_dirty = true
	if _out_path == "":
		_out_path = "user://parity/godot-setup-rules-goldens.json"

func _process(_delta: float) -> bool:
	if _done:
		return false
	_frames += 1
	if _frames < 3:
		return false
	_done = true
	quit(_run())
	return false

func _read(path: String):
	return JSON.parse_string(FileAccess.get_file_as_string(path))

func _run() -> int:
	var commit := Lib.git_commit()
	if commit.ends_with("-dirty") and not _allow_dirty:
		push_error("[SetupGoldens] 40k/ has local changes (%s); refusing (pass --allow-dirty to override)" % commit)
		return 3
	GameConstants.edition = 11
	_gs = root.get_node("GameState")
	_al = root.get_node("ArmyListManager")
	var pool = _read(_pool_path)
	if not pool is Dictionary:
		push_error("[SetupGoldens] cannot read --pool=%s" % _pool_path)
		return 2
	var base: Dictionary = root.get_node("StateSerializer").deserialize_game_state(FileAccess.get_file_as_string(SAVE))
	base.units = {}
	base.factions = {}
	base.meta["phase"] = 0
	base.meta["active_player"] = 1
	# an open Formations phase (the save's formations are declared and confirmed: entering would complete it)
	base.meta["formations_declared"] = false
	base.meta["formations_p1_confirmed"] = false
	base.meta["formations_p2_confirmed"] = false
	base.meta.erase("formations")
	# detachments (codex, not superseded) and their codex enhancements
	var enh_by_id := {}
	for e in _read("res://data/40kdc/enhancements.json"):
		enh_by_id[str(e.get("id", ""))] = e
	var dets := {"adeptus-custodes": [], "orks": []}
	for d in _read("res://data/40kdc/detachments.json"):
		var fid := str(d.get("faction_id", ""))
		if not dets.has(fid) or d.has("superseded_by_codex"):
			continue
		var enhs: Array = []
		for eid in d.get("enhancement_ids", []):
			var r = enh_by_id.get(str(eid), null)
			if r is Dictionary and str(r.get("rules_text", "")) != "" and not r.has("superseded_by_codex"):
				enhs.append(str(r.name))
		dets[fid].append({"name": str(d.name), "enhancements": enhs})
	var n_pair: int = maxi(dets["orks"].size(), dets["adeptus-custodes"].size())
	DirAccess.make_dir_recursive_absolute(ProjectSettings.globalize_path("user://armies"))
	var pairings: Array = []
	for i in range(n_pair):
		var pick := {}
		var states_in := {}
		_gs.load_from_snapshot(base.duplicate(true))
		for fid in FACTIONS:
			var player: int = FACTIONS[fid]
			var det: Dictionary = dets[fid][i % dets[fid].size()]
			var built := _army(pool[fid], fid, det)
			pick[fid] = {"detachment": det.name, "enhanced": built.enhanced}
			var fw := FileAccess.open("user://armies/%s.json" % PROBE, FileAccess.WRITE)
			fw.store_string(JSON.stringify(built.army))
			fw.close()
			var loaded: Dictionary = _al.load_army_list(PROBE, player)
			_al.apply_army_to_game_state(loaded, player)
		pairings.append(_record(pick))
		print("[SetupGoldens] pairing %d: %s / %s" % [i, pick["adeptus-custodes"].detachment, pick["orks"].detachment])
	DirAccess.remove_absolute(ProjectSettings.globalize_path("user://armies/%s.json" % PROBE))
	var out := {"header": Lib.header("setup_rules", {"format": "w40k-setup-rules-goldens", "format_version": 1}),
		"save": SAVE.get_file(), "base": base, "pool": pool, "pairings": pairings}
	if not Lib.write_text(_out_path, Lib.to_json(out)):
		return 2
	print("[SetupGoldens] wrote %s (%d pairings)" % [_out_path, pairings.size()])
	return 0

## The faction's pool army in detachment `det`, each of its enhancements on a copy of the first
## pool unit the load-time validator accepts as a bearer.
func _army(src: Dictionary, fid: String, det: Dictionary) -> Dictionary:
	var army: Dictionary = src.duplicate(true)
	army.faction["detachment"] = det.name
	army.faction.erase("detachments")
	var enhanced: Array = []
	var k := 0
	for name in det.enhancements:
		for uid in src.units:
			var u: Dictionary = src.units[uid]
			var problem := ""
			if fid == "orks":
				var rec: Dictionary = OE.record(det.name, name)
				var kws: Array = OE._unit_kw_set(u)
				if rec.is_empty() or "EPIC HERO" in kws:
					problem = "x"
				elif not bool(rec.get("upgrade_tag", false)) and not "CHARACTER" in kws:
					problem = "x"
				else:
					problem = OE.bearer_problem(rec, u)
			else:
				var r: Dictionary = ER.find_enhancement(det.name, name)
				problem = ER.bearer_problem(r, u, ER.is_upgrade(r) if not r.is_empty() else false)
			if problem != "":
				continue
			k += 1
			var c: Dictionary = u.duplicate(true)
			var nid := "U_ENH_%d" % k
			c["id"] = nid
			c.meta["enhancements"] = [name]
			army.units[nid] = c
			enhanced.append({"unit_id": nid, "from": str(uid), "enhancement": name})
			break
	return {"army": army, "enhanced": enhanced}

func _record(pick: Dictionary) -> Dictionary:
	var s: Dictionary = _gs.state
	var units := {}
	for uid in s.units:
		var u: Dictionary = s.units[uid]
		units[str(uid)] = {"owner": int(u.get("owner", 0)), "status": int(u.get("status", 0)), "id": u.get("id", null),
			"keywords": u.get("meta", {}).get("keywords", []), "enhancements": u.get("meta", {}).get("enhancements", []),
			"deep_strike": _gs.unit_has_deep_strike(uid), "infiltrators": _gs.unit_has_infiltrators(uid),
			"fortification": _gs.unit_is_fortification(uid), "aircraft": _gs.unit_is_aircraft(uid),
			"must_reserve": _gs.unit_must_start_in_reserves(uid), "scout": _gs.unit_has_scout(uid),
			"scout_distance": _gs.get_scout_distance(uid), "redeploy": _gs.unit_has_redeploy(uid),
			"placeholder": _gs.is_placeholder_unit(u), "reserves_value": OD.reserves_points_value(u)}
	var players := {}
	for p in [1, 2]:
		var chars: Array = _gs.get_characters_for_player(p)
		var bg := {}
		for c in chars:
			bg[str(c)] = _gs.get_eligible_bodyguards_for_character(c)
		players[str(p)] = {"characters": chars, "bodyguards": bg, "transports": _gs.get_transports_for_player(p),
			"army_points": _gs.get_total_army_points(p), "unit_count": _gs.get_total_unit_count(p),
			"scout_reserve_units": _gs.get_scout_reserve_units_for_player(p), "redeploy_units": _gs.get_redeploy_units_for_player(p)}
	var rec := {"pick": pick, "factions": s.factions.duplicate(true), "units": units, "players": players}
	# --- Formations: DECLARE_RESERVES verdicts on a fresh phase, then every unit in turn ---
	var phase = load("res://phases/FormationsPhase.gd").new()
	root.add_child(phase)
	phase.enter_phase(_gs.create_snapshot())
	var fresh := {}
	for uid in s.units:
		var p := int(s.units[uid].get("owner", 0))
		var row := {}
		for rt in ["strategic_reserves", "deep_strike"]:
			var v: Dictionary = phase.validate_action({"type": "DECLARE_RESERVES", "unit_id": uid, "reserve_type": rt, "player": p})
			row[rt] = {"valid": bool(v.get("valid", false)), "errors": v.get("errors", [])}
		fresh[str(uid)] = row
	rec["declare_fresh"] = fresh
	var seq: Array = []
	for uid in s.units:
		var p := int(s.units[uid].get("owner", 0))
		var a := {"type": "DECLARE_RESERVES", "unit_id": uid, "reserve_type": "strategic_reserves", "player": p}
		var r: Dictionary = phase.execute_action(a.duplicate(true))
		seq.append({"unit_id": str(uid), "success": bool(r.get("success", false)), "errors": r.get("errors", []),
			"reserves_points": _gs.get_reserves_points(p), "reserves_units": _gs.get_reserves_unit_count(p)})
	rec["declare_sequence"] = seq
	rec["reserves_after"] = {"1": phase.player_formations.get(1, {}).get("reserves", []).duplicate(true), "2": phase.player_formations.get(2, {}).get("reserves", []).duplicate(true)}
	root.remove_child(phase)
	phase.free()
	return rec
