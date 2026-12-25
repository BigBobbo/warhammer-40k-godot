extends RefCounted

# Data-layer oracle: core stratagem registry + implemented marking + target
# matching (web/packages/engine/src/data/stratagems/).
#   core               StratagemManager.stratagems after _load_core_stratagems()
#                      + _load_core_stratagems_11e() (what _ready builds), on a
#                      fresh, un-parented instance (no faction stratagems).
#                      This is code-built data: the dump IS the engine's table.
#   codex_registries   per codex dispatcher (Ork/Custodes/SW/SM 11e): marker
#                      effect type and csv_id -> is_implemented for every
#                      registered id (the data _mark_custom_implemented_stratagems
#                      consults; dumped, not ported, until Phase 3).
#   custom_implemented_names  StratagemManager._CUSTOM_IMPLEMENTED_NAMES
#   implemented_marked per faction: stratagem id -> "implemented" after
#                      _mark_custom_implemented_stratagems on all its stratagems
#   match_units / match_contexts / match_targets / match_results:
#                      FactionStratagemLoaderData.unit_matches_target over every
#                      distinct target dict (core + all faction stratagems)
#   trigger_probes     get_faction_stratagems_for_trigger ids over core + the
#                      marked ORK, AC and SM stratagems
# Called by tools/parity/export_data_goldens.gd. Pure tooling.

const Loader := preload("res://autoloads/FactionStratagemLoader.gd")
const SMScript := preload("res://autoloads/StratagemManager.gd")
const CODEX := {
	"ork": "res://scripts/stratagems/ork_codex/OrkCodex11e.gd",
	"custodes": "res://scripts/codex/custodes/CustodesCodex11e.gd",
	"space_wolves": "res://scripts/codex/space_wolves/SWCodex11e.gd",
	"space_marines": "res://scripts/codex/space_marines/SMCodex11e.gd",
}

static func export(_root) -> Dictionary:
	var sm = SMScript.new()
	sm._load_core_stratagems()
	sm._load_core_stratagems_11e()
	var core: Dictionary = sm.stratagems.duplicate(true)

	var registries := {}
	for key in CODEX:
		var c = load(CODEX[key])
		var ids := {}
		for id in c.all_registered_ids():
			ids[str(id)] = c.is_implemented({"csv_id": str(id), "effects": [{"type": c.MARKER_EFFECT}]})
		registries[key] = {"marker": c.MARKER_EFFECT, "ids": ids}

	var L = Loader.new()
	L.load_faction_codes()
	var names: Array = []
	for row in Loader.parse_csv_file("res://data/Factions.csv"):
		var nm := str(row.get("name", "")).strip_edges()
		if nm != "" and not names.has(nm):
			names.append(nm)

	var implemented_marked := {}
	var marked_by_code := {}
	for nm in names:
		var by_det: Dictionary = L.load_all_faction_stratagems(nm)
		var ids: Array = []
		for d in by_det:
			for s in by_det[d]:
				sm.stratagems[s.id] = s.duplicate(true)
				ids.append(s.id)
		sm._player_faction_stratagems["1"] = ids
		sm._mark_custom_implemented_stratagems(1)
		var m := {}
		var list: Array = []
		for id in ids:
			m[id] = sm.stratagems[id].get("implemented", false)
			list.append(sm.stratagems[id])
		implemented_marked[nm] = m
		marked_by_code[L.get_faction_code(nm)] = list
		for id in ids:
			sm.stratagems.erase(id)
		sm._player_faction_stratagems["1"] = []
	L.free()
	sm.free()

	# Distinct target dicts, first-seen order: core, then every faction.
	var targets: Array = []
	var seen := {}
	var pools: Array = [core.values()]
	for code in marked_by_code:
		pools.append(marked_by_code[code])
	for pool in pools:
		for s in pool:
			var t = s.get("target", {})
			var k := JSON.stringify(t)
			if not seen.has(k):
				seen[k] = true
				targets.append(t)

	var units := _units()
	var contexts := [{}, {"is_target_of_attack": true, "in_engagement_range": true, "on_objective": true}]
	var results: Array = []
	for u in units:
		for ctx in contexts:
			var bits := ""
			for t in targets:
				bits += "1" if Loader.unit_matches_target(u, t, ctx) else "0"
			results.append(bits)

	# Trigger probes over core + marked ORK / AC / SM stratagems.
	var all_strats := {}
	for id in core:
		all_strats[id] = core[id]
	for code in ["ORK", "AC", "SM"]:
		for s in marked_by_code.get(code, []):
			all_strats[s.id] = s
	var triggers: Array = []
	for id in all_strats:
		var tr = all_strats[id].timing.trigger
		if not triggers.has(tr):
			triggers.append(tr)
	triggers.append("no_such_trigger")
	var phases := ["command", "movement", "shooting", "charge", "fight", "any", "morale"]
	var trigger_probes := {}
	for tr in triggers:
		for ph in phases:
			for yt in [true, false]:
				var got: Array = Loader.get_faction_stratagems_for_trigger(all_strats, 1, tr, ph, yt, {})
				if got.is_empty():
					continue
				var ids: Array = []
				for s in got:
					ids.append(s.id)
				trigger_probes["%s|%s|%d" % [tr, ph, 1 if yt else 0]] = ids

	return {
		"core": core,
		"codex_registries": registries,
		"custom_implemented_names": SMScript._CUSTOM_IMPLEMENTED_NAMES,
		"implemented_marked": implemented_marked,
		"match_units": units,
		"match_contexts": contexts,
		"match_targets": targets,
		"match_results": results,
		"trigger_probe_codes": ["ORK", "AC", "SM"],
		"trigger_probes": trigger_probes,
	}

static func _models(n: int, dead: int) -> Array:
	var out: Array = []
	for i in n:
		out.append({"id": "m%d" % i, "alive": i >= dead})
	return out

static func _units() -> Array:
	return [
		{"meta": {"keywords": ["INFANTRY", "CHARACTER", "ORKS", "BOYZ", "NOBZ"]}, "flags": {}, "models": _models(10, 0)},
		{"meta": {"keywords": ["VEHICLE", "ORKS", "TRUKK", "TRANSPORT", "SPEED FREEKS"]}, "flags": {"has_shot": true, "charged_this_turn": true}, "models": _models(1, 0)},
		{"meta": {"keywords": ["MONSTER", "TITANIC", "BEAST SNAGGA", "ORKS"]}, "flags": {"in_engagement": true}, "models": _models(1, 0)},
		{"meta": {"keywords": ["Infantry", "Adeptus Custodes", "Character", "BATTLELINE"]}, "flags": {"fell_back": true, "has_fought": true}, "models": _models(5, 3)},
		{"meta": {"keywords": ["MOUNTED", "ADEPTUS ASTARTES", "TERMINATOR", "SMOKE", "GRENADES"]}, "flags": {}, "models": [{"id": "m0"}, {"id": "m1", "alive": false}]},
		{"meta": {"keywords": ["WALKER", "VEHICLE", "MEK", "GRETCHIN", "GROTS", "KILLA KANS"]}, "flags": {"in_engagement": false}, "models": _models(3, 0)},
		{"meta": {"keywords": ["KOMMANDOS", "STORMBOYZ", "MEGANOBZ", "INFANTRY", "ORKS", "ANATHEMA PSYKANA", "VIGILATORS", "PROSECUTORS", "WITCHSEEKERS", "KILL RIG"]}, "flags": {"fell_back": true}, "models": _models(4, 4)},
		{},
	]
