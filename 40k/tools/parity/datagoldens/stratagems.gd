extends RefCounted

# Data-layer oracle: faction stratagems (web/packages/engine/src/data/stratagems/).
# Runs the real FactionStratagemLoader (autoloads/FactionStratagemLoader.gd) on
# res://data/*.csv and records what it holds:
#   csv              parse_csv_file of Factions / Detachments / Stratagems.csv
#   faction_codes    _faction_name_to_code / _faction_code_to_name after load_faction_codes()
#   code_probes      get_faction_code(name) for assorted spellings
#   all_by_faction   load_all_faction_stratagems(name) for every Factions.csv name
#   by_detachment    load_faction_stratagems(name, detachment) ids, every faction x
#                    every detachment its rows (and the SM rows, for chapters) name,
#                    plus "", an unknown name and NBSP / typographic variants
#   multi            load_faction_stratagems(name, [detachments...]) ids
# Called by tools/parity/export_data_goldens.gd. Pure tooling.

const Loader := preload("res://autoloads/FactionStratagemLoader.gd")

static func export(_root) -> Dictionary:
	var csv := {}
	for n in ["Factions", "Detachments", "Stratagems"]:
		csv[n] = Loader.parse_csv_file("res://data/%s.csv" % n)

	var L = Loader.new()
	L.load_faction_codes()

	var probes := ["Orks", "orks", "ORKS", "Adeptus Custodes", "adeptus custodes", "Space Marines",
		"Adeptus Astartes", "Space Wolves", "SPACE WOLVES", "Imperial Agents", "Agents of the Imperium",
		"T'au Empire", "Unknown", "", "Chaos Knights", "chaos knights", "Aeldari ", "Leagues of Votann"]
	var code_probes := {}
	for p in probes:
		code_probes[p] = L.get_faction_code(p)

	var names: Array = []
	for row in csv["Factions"]:
		var nm := str(row.get("name", "")).strip_edges()
		if nm != "" and not names.has(nm):
			names.append(nm)

	var all_by_faction := {}
	for nm in names:
		all_by_faction[nm] = L.load_all_faction_stratagems(nm)

	# Detachment names per faction code, in Stratagems.csv row order.
	var dets_by_code := {}
	for row in csv["Stratagems"]:
		var code := str(row.get("faction_id", "")).strip_edges()
		var d := str(row.get("detachment", "")).strip_edges()
		if not dets_by_code.has(code):
			dets_by_code[code] = []
		if d != "" and not dets_by_code[code].has(d):
			dets_by_code[code].append(d)

	var by_detachment := {}
	var multi := {}
	for nm in names:
		var code: String = L.get_faction_code(nm)
		var dets: Array = dets_by_code.get(code, []).duplicate()
		if code in Loader.SM_CHAPTER_CODES:
			for d in dets_by_code.get("SM", []):
				if not dets.has(d):
					dets.append(d)
		var extra := ["", "No Such Detachment"]
		if not dets.is_empty():
			var d0: String = dets[0]
			extra.append(" " + d0.to_upper() + " ")
			extra.append(d0.replace(" ", "\u00a0"))
			if "'" in d0:
				extra.append(d0.replace("'", "\u2019"))
		for d in dets + extra:
			by_detachment["%s|%s" % [nm, d]] = _ids(L.load_faction_stratagems(nm, d))
		if dets.size() >= 2:
			multi["%s|first_two" % nm] = _ids(L.load_faction_stratagems(nm, [dets[0], dets[1], dets[0]]))
		multi["%s|blank_array" % nm] = _ids(L.load_faction_stratagems(nm, ["", " "]))
	L.free()

	return {
		"csv": csv,
		"faction_codes": _codes(),
		"code_probes": code_probes,
		"all_by_faction": all_by_faction,
		"by_detachment": by_detachment,
		"multi": multi,
	}

static func _codes() -> Dictionary:
	var L = Loader.new()
	L.load_faction_codes()
	var out := {"name_to_code": L._faction_name_to_code.duplicate(), "code_to_name": L._faction_code_to_name.duplicate()}
	L.free()
	return out

static func _ids(strats: Array) -> Array:
	var out: Array = []
	for s in strats:
		out.append(s.get("id", ""))
	return out
