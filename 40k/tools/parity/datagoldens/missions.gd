extends RefCounted

# Mission card data as Godot holds it after loading (the tables are built in
# GDScript, so this dump IS the data the engine ships): PrimaryMissionData11e
# (cards incl. the missionCards.json prose), SecondaryMissionData (tactical
# deck), MissionData (base mission MissionManager.initialize_mission reads),
# plus their query results. (web/packages/engine/src/data/missions/)

static func export(_root) -> Dictionary:
	PrimaryMissionData11e._ensure_loaded()
	SecondaryMissionData._ensure_loaded()
	MissionData._ensure_loaded()

	var p_cards: Dictionary = PrimaryMissionData11e._cards
	var p_by_pair := {}
	var disp: Array = PrimaryMissionData11e.DISPOSITIONS.duplicate()
	disp.append("no_such")
	for a in disp:
		for b in disp:
			p_by_pair["%s|%s" % [a, b]] = PrimaryMissionData11e.get_card(a, b).get("id", null)
	var p_by_id := {}
	for c in PrimaryMissionData11e.get_all_cards():
		p_by_id[c["id"]] = PrimaryMissionData11e.get_card_by_id(c["id"]).get("deck", null)
	p_by_id["no_such"] = PrimaryMissionData11e.get_card_by_id("no_such").get("deck", null)
	var disp_names := {}
	for d in disp:
		disp_names[d] = [PrimaryMissionData11e.get_disposition_name(d), PrimaryMissionData11e.is_valid_disposition(d)]

	var s_missions: Dictionary = SecondaryMissionData._missions
	var s_resolved := {}
	var categories: Array = []
	for id in s_missions:
		var m: Dictionary = s_missions[id]
		s_resolved[id] = {"scoring": SecondaryMissionData.get_scoring(m), "when_drawn": SecondaryMissionData.get_when_drawn(m)}
		var cat = m.get("category", "")
		if not cat in categories:
			categories.append(cat)
	var by_cat := {}
	for cat in categories:
		var ids: Array = []
		for m in SecondaryMissionData.get_missions_by_category(cat):
			ids.append(m["id"])
		by_cat[cat] = ids

	var b_missions: Dictionary = MissionData._missions
	var b_queries := {}
	var b_ids: Array = MissionData.get_all_mission_ids()
	b_ids.append("no_such")
	for id in b_ids:
		b_queries[id] = {
			"get_mission_id": MissionData.get_mission(id).get("id", null),
			"display_name": MissionData.get_display_name(id),
			"description": MissionData.get_description(id),
			"max_vp": MissionData.get_max_vp(id),
		}
	return {
		"primary": {
			"MAX_PRIMARY_VP_11E": PrimaryMissionData11e.MAX_PRIMARY_VP_11E,
			"MAX_PRIMARY_VP_PER_TURN_11E": PrimaryMissionData11e.MAX_PRIMARY_VP_PER_TURN_11E,
			"DISPOSITIONS": PrimaryMissionData11e.DISPOSITIONS,
			"DISPOSITION_NAMES": PrimaryMissionData11e.DISPOSITION_NAMES,
			"cards": p_cards,
			"queries": {"get_card": p_by_pair, "get_card_by_id": p_by_id, "dispositions": disp_names},
		},
		"secondary": {
			"missions": s_missions,
			"deck_11e": SecondaryMissionData.get_mission_ids_for_deck_11e(),
			"fixed_eligible_11e": SecondaryMissionData.get_fixed_eligible_11e(),
			"resolved_11e": s_resolved,
			"by_category": by_cat,
		},
		"base": {
			"MAX_PRIMARY_VP": MissionData.MAX_PRIMARY_VP,
			"MAX_COMBINED_VP": MissionData.MAX_COMBINED_VP,
			"MISSION_TYPES": MissionData.MISSION_TYPES,
			"missions": b_missions,
			"simple": MissionData.get_simple_missions(),
			"implemented": MissionData.get_implemented_mission_ids(),
			"queries": b_queries,
		},
	}
