extends RefCounted

# LeaderPairingsLoader after _ready: its maps and the query results for every
# leader name (web/packages/engine/src/data/leaders/).

static func export(root) -> Dictionary:
	var lp = root.get_node("LeaderPairingsLoader")
	var id_to_name: Dictionary = lp.get("_id_to_name")
	var leader_to_attached: Dictionary = lp.get("_leader_to_attached")
	var queries: Array = []
	var names: Array = []
	for lid in leader_to_attached:
		names.append(id_to_name.get(lid, lid))
	names.append_array(["", "no such leader", "NOB WITH WAAAGH! BANNER", "warboss"])
	for n in names:
		var attached: Array = lp.get_canonical_attached_names(n)
		var q := {
			"leader": n,
			"attached": attached,
			"keywords": lp.get_canonical_can_lead_keywords(n),
			"can_lead_first_upper": lp.can_lead_canonical(n, String(attached[0]).to_upper()) if not attached.is_empty() else lp.can_lead_canonical(n, "Boyz"),
		}
		queries.append(q)
	return {
		"data": {
			"id_to_name": id_to_name,
			"name_to_id": lp.get("_name_to_id"),
			"leader_to_attached": leader_to_attached,
			"loaded": lp.get("_loaded"),
		},
		"total_pairings": lp._total_pairings(),
		"queries": queries,
	}
