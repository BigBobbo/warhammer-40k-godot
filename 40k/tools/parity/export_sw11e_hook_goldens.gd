extends SceneTree

# Parity oracle for checklist 3.7 (Codex: Space Marines — Space Wolves,
# session Z3b): the SWDetachments11e / SWEnhancements11e / SWAbilities11e
# QUERY functions behind the ctx.codex hooks, called in the state a save or a
# recorded snapshot holds (no phase entered, nothing applied):
#   unit rows    a function of one unit (dict or id) on every unit
#   player rows  a function of one player, for players 1 and 2
#   pair rows    merge_attack_mods (each module on its own fresh dict), melee
#                and ranged, for every Space Wolves army unit vs every enemy
#                unit; the stratagem discounts / overrides on every own unit;
#                attach_block_reason for every own CHARACTER x own unit
#   model rows   SWAbilities11e.model_oc on every model (oc = the stat)
# on every res://tests/saves/sw11e_* fixture and, with --bundles=<abs dir>,
# every 5th snapshot (and the final one) of each recorded replay bundle there
# whose final state has a Space Wolves army (the SW games of session R1).
# The TS test (web/packages/engine/test/sw11e-hook-goldens.test.ts) loads the
# same states and calls the ported functions.
#
# Usage (refuses a dirty 40k/ unless --allow-dirty):
#   godot --headless --path 40k -s tools/parity/export_sw11e_hook_goldens.gd -- \
#       --bundles=$PWD/web/packages/engine/test/fixtures/replay-astartes \
#       --out=$PWD/web/packages/engine/test/fixtures/godot-sw11e-hook-goldens.json
#   gzip -9 -n -f web/packages/engine/test/fixtures/godot-sw11e-hook-goldens.json
#
# Pure tooling: changes no game behaviour; writes only the save copies the
# Godot tests also write (user://saves) and the output file.

const Lib = preload("res://tools/parity/data_goldens_lib.gd")
const SWC = preload("res://scripts/codex/space_wolves/SWCommon.gd")

const DET := "res://scripts/codex/space_wolves/SWDetachments11e.gd"
const ENH := "res://scripts/codex/space_wolves/SWEnhancements11e.gd"
const AB := "res://scripts/codex/space_wolves/SWAbilities11e.gd"

## [script, function, argument kind]: "unit" (dict), "unit_id", "unit_round"
## (dict, battle round), "unit_id_owner" (id, owner).
const UNIT_QUERIES := [
	[DET, "advance_roll_bonus", "unit"],
	[DET, "charge_roll_bonus", "unit"],
	[DET, "charge_reroll_source", "unit"],
	[DET, "move_bonus_inches", "unit"],
	[DET, "melee_lance_source", "unit"],
	[DET, "has_master_of_wolves", "unit"],
	[ENH, "leader_extras", "unit"],
	[AB, "advance_allows_charge", "unit"],
	[AB, "conditional_lone_operative", "unit"],
	[AB, "detection_range_bonus", "unit"],
	[AB, "ranged_attacks_have_assault", "unit"],
	[AB, "reroll_source", "unit"],
	[AB, "warlord_block_reason", "unit"],
	[AB, "ingress_battle_round", "unit_round"],
	[AB, "advance_roll_six", "unit_id"],
	[AB, "fervour_bonus", "unit_id"],
	[AB, "savage_frenzy_hazard_modifier", "unit_id"],
	[AB, "savage_frenzy_source", "unit_id"],
	[AB, "snap_shooting_block_reason", "unit_id"],
	[AB, "split_kind", "unit_id"],
	[AB, "split_block_reason", "unit_id_owner"],
]

const PLAYER_QUERIES := [
	[DET, "howling_onslaught_available"],
	[DET, "command_actions"],
	[DET, "live_army_problems"],
	[DET, "ai_command_action"],
	[DET, "logan_id"],
	[ENH, "redeploy_enhancement"],
	[AB, "high_king_first_round_units"],
	[AB, "splittable_units"],
]

var _out_path := ""
var _allow_dirty := false
var _bundles_dir := ""
var _frames := 0
var _done := false
var _scripts := {}

func _initialize() -> void:
	for a in OS.get_cmdline_user_args():
		var s := str(a)
		if s.begins_with("--out="):
			_out_path = s.split("=", true, 1)[1]
		elif s == "--allow-dirty":
			_allow_dirty = true
		elif s.begins_with("--bundles="):
			_bundles_dir = s.split("=", true, 1)[1]
	if _out_path == "":
		_out_path = "user://parity/godot-sw11e-hook-goldens.json"

func _process(_delta: float) -> bool:
	if _done:
		return false
	_frames += 1
	if _frames < 3:
		return false
	_done = true
	quit(_run())
	return false

func _fixtures() -> Array:
	var out: Array = []
	var dir := DirAccess.open("res://tests/saves")
	for f in dir.get_files():
		if f.ends_with(".w40ksave") and f.begins_with("sw11e_"):
			out.append(f.get_basename())
	out.sort()
	return out

func _load(slm, fixture: String) -> bool:
	DirAccess.make_dir_recursive_absolute(ProjectSettings.globalize_path(slm.save_directory))
	for ext in [".w40ksave", ".meta"]:
		var src = "res://tests/saves/" + fixture + ext
		if FileAccess.file_exists(src):
			DirAccess.copy_absolute(ProjectSettings.globalize_path(src), ProjectSettings.globalize_path(slm.save_directory + fixture + ext))
	return slm.load_game(fixture)

func _run() -> int:
	var commit := Lib.git_commit()
	if commit.ends_with("-dirty") and not _allow_dirty:
		push_error("[SW11eHookGoldens] 40k/ has local changes (%s); refusing" % commit)
		return 3
	var gs = root.get_node("GameState")
	var slm = root.get_node("SaveLoadManager")
	var ai = root.get_node_or_null("AIPlayer")
	if ai:
		ai.enabled = false
	gs.set_edition(11)
	for p in [DET, ENH, AB]:
		_scripts[p] = load(p)
	var out := {"header": Lib.header("sw11e_hooks", {"format": "w40k-sw11e-hook-goldens", "format_version": 1}),
		"unit_queries": UNIT_QUERIES, "player_queries": PLAYER_QUERIES, "fixtures": [], "bundle_states": []}
	for fx in _fixtures():
		if not _load(slm, fx):
			push_error("[SW11eHookGoldens] %s does not load" % fx)
			return 4
		gs.set_edition(11)
		var entry := _rows(gs)
		entry["fixture"] = fx
		out.fixtures.append(entry)
		print("[SW11eHookGoldens] %s: %d unit rows, %d pair rows" % [fx, entry.units.size(), entry.pairs.size()])
	if _bundles_dir != "":
		out["bundle_states"] = _bundle_rows(gs)
	if not Lib.write_text(_out_path, Lib.to_json(out)):
		return 2
	print("[SW11eHookGoldens] wrote %s" % _out_path)
	return 0

func _sname(path: String) -> String:
	return path.get_file().get_basename()

## Every row of the live GameState.
func _rows(gs) -> Dictionary:
	var units: Dictionary = gs.state.get("units", {})
	var ids: Array = units.keys()
	ids.sort()
	var rnd := int(gs.state.get("meta", {}).get("battle_round", 1))
	var unit_rows: Array = []
	for q in UNIT_QUERIES:
		var sc = _scripts[q[0]]
		for uid in ids:
			var u: Dictionary = units[uid]
			var v
			match str(q[2]):
				"unit":
					v = sc.call(str(q[1]), u)
				"unit_id":
					v = sc.call(str(q[1]), str(uid))
				"unit_round":
					v = sc.call(str(q[1]), u, rnd)
				"unit_id_owner":
					v = sc.call(str(q[1]), str(uid), int(u.get("owner", 0)))
			unit_rows.append([_sname(q[0]), str(q[1]), str(uid), v])
	var player_rows: Array = []
	for q in PLAYER_QUERIES:
		for p in [1, 2]:
			player_rows.append([_sname(q[0]), str(q[1]), p, _scripts[q[0]].call(str(q[1]), p)])
	var pairs: Array = []
	for aid in ids:
		var a: Dictionary = units[aid]
		var owner := int(a.get("owner", 0))
		if owner <= 0 or not SWC.is_sw_army(owner):
			continue
		for tid in ids:
			var t: Dictionary = units[tid]
			if int(t.get("owner", 0)) == owner or int(t.get("owner", 0)) <= 0:
				continue
			for melee in [true, false]:
				for path in [DET, AB]:
					var m := {}
					_scripts[path].merge_attack_mods(m, a, t, {"name": "golden"}, melee, gs.state)
					pairs.append([_sname(path), "merge_attack_mods", str(aid), str(tid), melee, m])
	var strat_rows: Array = []
	for uid in ids:
		var owner := int(units[uid].get("owner", 0))
		if owner <= 0:
			continue
		for sid in ["heroic_intervention", "rapid_ingress", "fire_overwatch"]:
			strat_rows.append(["SWDetachments11e", "stratagem_cp_discount", owner, sid, str(uid), _scripts[DET].stratagem_cp_discount(owner, sid, str(uid))])
			strat_rows.append(["SWDetachments11e", "stratagem_override", owner, sid, str(uid), _scripts[DET].stratagem_override(owner, sid, str(uid))])
		strat_rows.append(["SWAbilities11e", "stratagem_cp_discount", owner, "", str(uid), _scripts[AB].stratagem_cp_discount(owner, str(uid))])
	var attach_rows: Array = []
	for cid in ids:
		var c: Dictionary = units[cid]
		if not SWC.has_keyword(c, "CHARACTER"):
			continue
		for bid in ids:
			if bid == cid or int(units[bid].get("owner", 0)) != int(c.get("owner", 0)):
				continue
			attach_rows.append(["SWEnhancements11e", "attach_block_reason", str(cid), str(bid), _scripts[ENH].attach_block_reason(c, units[bid])])
	var model_rows: Array = []
	for uid in ids:
		var u: Dictionary = units[uid]
		var oc := int(u.get("meta", {}).get("stats", {}).get("objective_control", 0))
		var models: Array = u.get("models", [])
		for i in range(models.size()):
			model_rows.append(["SWAbilities11e", "model_oc", str(uid), i, oc, _scripts[AB].model_oc(u, models[i], oc)])
	return {"units": unit_rows, "players": player_rows, "pairs": pairs, "strats": strat_rows, "attach": attach_rows, "models": model_rows}

## The rows on sampled snapshots of each recorded bundle with a Space Wolves army.
func _bundle_rows(gs) -> Array:
	var out: Array = []
	var files: Array = []
	var dir := DirAccess.open(_bundles_dir)
	if dir == null:
		push_error("[SW11eHookGoldens] no bundle dir %s" % _bundles_dir)
		return out
	for f in dir.get_files():
		if f.ends_with(".json.gz"):
			files.append(f)
	files.sort()
	var saved: Dictionary = gs.state.duplicate(true)
	for f in files:
		var bytes := FileAccess.get_file_as_bytes(_bundles_dir.path_join(f))
		var b = JSON.parse_string(bytes.decompress_dynamic(-1, FileAccess.COMPRESSION_GZIP).get_string_from_utf8())
		if typeof(b) != TYPE_DICTIONARY:
			push_error("[SW11eHookGoldens] %s does not parse" % f)
			continue
		var has_sw := false
		for p in b.final_snapshot.get("factions", {}):
			if str(b.final_snapshot.factions[p].get("name", "")).to_lower() == "space wolves":
				has_sw = true
		if not has_sw:
			continue
		var keys: Array = b.get("snapshots", {}).keys()
		keys.sort_custom(func(x, y): return int(x) < int(y))
		var picks: Array = []
		for i in range(0, keys.size(), 5):
			picks.append([str(keys[i]), b.snapshots[keys[i]]])
		picks.append(["final", b.final_snapshot])
		for pk in picks:
			_setup(gs, pk[1])
			var entry := _rows(gs)
			entry["bundle"] = f
			entry["snapshot"] = pk[0]
			out.append(entry)
			print("[SW11eHookGoldens] %s @%s: %d unit rows, %d pair rows" % [f, pk[0], entry.units.size(), entry.pairs.size()])
	gs.state = saved
	return out

## Put a snapshot into GameState / TerrainManager / MissionManager (fresh deep
## copies), as export_ai_setup_goldens does: objective range reads the live
## TerrainManager areas (MissionManager._objective_host_areas) and control the
## MissionManager state, both of which the save loader would restore.
func _setup(gs, src: Dictionary) -> void:
	var st: Dictionary = src.duplicate(true)
	var feats = gs._restore_terrain_types(st.get("board", {}).get("terrain_features", []))
	st.board["terrain_features"] = feats
	gs.state = st
	var tm = root.get_node_or_null("TerrainManager")
	if tm:
		tm.terrain_features = feats.duplicate(true)
	var mm = root.get_node_or_null("MissionManager")
	if mm:
		var dump = st.get("mission_manager", {})
		mm.load_state((dump if dump is Dictionary else {}).duplicate(true))
		mm.objective_contested_state = {}
		mm.invalidate_control_cache()
