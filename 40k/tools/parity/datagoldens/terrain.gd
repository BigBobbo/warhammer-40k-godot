extends RefCounted

# TerrainManager's data half: the 11e layout registry and, for every layout
# file plus an unknown id (legacy fallback), what load_terrain_layout leaves in
# terrain_features / layout_objectives / current_layout.
# (web/packages/engine/src/data/terrain/)

static func export(root) -> Dictionary:
	var tm = root.get_node("TerrainManager")
	var ids: Array = []
	for f in DirAccess.get_files_at("res://terrain_layouts/"):
		if f.ends_with(".json") and f != "index_11e.json":
			ids.append(f.get_basename())
	ids.sort()
	ids.append("no_such_layout")
	var loads := {}
	for id in ids:
		tm.load_terrain_layout(id)
		loads[id] = {
			"current_layout": tm.current_layout,
			"terrain_features": tm.terrain_features.duplicate(true),
			"layout_objectives": tm.layout_objectives.duplicate(true),
		}
	tm.load_terrain_layout(tm.DEFAULT_LAYOUT)
	var disp := ["take_and_hold", "disruption", "priority_assets", "purge_the_foe", "reconnaissance", "no_such"]
	var matchups := {}
	for a in disp:
		for b in disp:
			var found: Array = []
			for m in tm.get_layouts_for_matchup(a, b):
				found.append(m.get("id", ""))
			matchups["%s|%s" % [a, b]] = found
	var recommended := {}
	for id in tm.get_all_layout_ids():
		recommended[id] = tm.get_recommended_deployments(id)
	return {
		"layout_metadata": tm.get("_layout_metadata"),
		"layout_ids_11e": tm.get_all_layout_ids(),
		"matchups": matchups,
		"recommended": recommended,
		"loads": loads,
	}
