extends RefCounted

# Data golden section "army" (web/packages/engine/test/data-army.test.ts):
# every res://armies/*.json, plus the edge-case armies of army_edge_cases.json
# (built by make_army_edge_cases.py), through the REAL
# ArmyListManager.load_army_list for player 1 and player 2, the load-time
# checks, and the army -> GameState step (apply_army_to_game_state) for a
# same-army P1/P2 pair.
#
# Per army:
#   p1 / p2              load_army_list(name, p) (the dict the game keeps)
#   p1_construction      validate_army_construction_points(p1 army)
#   names_from_army      ArmyDetachments11e.names_from_army(p1 army)
#   enhancement_check    EnhancementRules11e.validate_army(p1 army)
#   detachment_checks    ArmyDetachments11e construction_problems /
#                        allowed_dispositions / declared_disposition
#   apply_pair           GameState.state {units, factions} after
#                        apply_army_to_game_state(P1 army, 1) then (P2 army, 2),
#                        starting from empty units/factions
# Edge cases also carry their input `text`. They are written to
# user://armies/__parity_edge_<id>.json for the load (load_army_list reads
# res:// then user://) and deleted afterwards.
#
# GameState units/factions are restored afterwards. apply_army_to_game_state
# also (re)loads StratagemManager's faction stratagems for each player: that
# manager state is NOT restored (no other data section reads it).

const ArmyDets := preload("res://scripts/codex/ArmyDetachments11e.gd")
const EnhRules := preload("res://scripts/codex/EnhancementRules11e.gd")
const EDGE_CASES := "res://tools/parity/datagoldens/army_edge_cases.json"
const EDGE_PREFIX := "__parity_edge_"

static func export(root) -> Dictionary:
	var alm = root.get_node("ArmyListManager")
	var gs = root.get_node("GameState")
	var names: Array = []
	var d := DirAccess.open("res://armies/")
	for f in d.get_files():
		if f.ends_with(".json"):
			names.append(f.get_basename())
	names.sort()
	var saved_units = gs.state.get("units", {})
	var saved_factions = gs.state.get("factions", {})
	var armies := {}
	for name in names:
		armies[name] = _record(alm, gs, name)
	var edges := {}
	var spec = JSON.parse_string(FileAccess.get_file_as_string(EDGE_CASES))
	DirAccess.make_dir_recursive_absolute(ProjectSettings.globalize_path("user://armies"))
	for c in spec.get("cases", []):
		var id := str(c.get("id", ""))
		var path := "user://armies/%s%s.json" % [EDGE_PREFIX, id]
		var f := FileAccess.open(path, FileAccess.WRITE)
		f.store_string(str(c.get("text", "")))
		f.close()
		var entry := _record(alm, gs, EDGE_PREFIX + id)
		entry["text"] = str(c.get("text", ""))
		edges[id] = entry
		DirAccess.remove_absolute(ProjectSettings.globalize_path(path))
	gs.state["units"] = saved_units
	gs.state["factions"] = saved_factions
	return {
		"army_names": names,
		"allowlist": alm.army_allowlist,
		"armies": armies,
		"edge_case_prefix": EDGE_PREFIX,
		"edge_cases": edges,
	}

static func _record(alm, gs, name: String) -> Dictionary:
	var entry := {}
	var a1: Dictionary = alm.load_army_list(name, 1)
	var a2: Dictionary = alm.load_army_list(name, 2)
	entry["p1"] = a1.duplicate(true)
	entry["p2"] = a2.duplicate(true)
	if a1.is_empty():
		return entry
	entry["p1_construction"] = alm.validate_army_construction_points(a1)
	entry["names_from_army"] = ArmyDets.names_from_army(a1)
	entry["enhancement_check"] = EnhRules.validate_army(a1)
	entry["detachment_checks"] = {
		"construction_problems": ArmyDets.construction_problems(a1),
		"allowed_dispositions": ArmyDets.allowed_dispositions(a1),
		"declared_disposition": ArmyDets.declared_disposition(a1),
	}
	gs.state["units"] = {}
	gs.state["factions"] = {}
	alm.apply_army_to_game_state(a1, 1)
	alm.apply_army_to_game_state(a2, 2)
	entry["apply_pair"] = {
		"units": gs.state["units"].duplicate(true),
		"factions": gs.state["factions"].duplicate(true),
	}
	return entry
