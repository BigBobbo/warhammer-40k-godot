extends RefCounted

# Data-golden section "loadout" (export_data_goldens.gd): the weapon/loadout
# layer — UnitLoadoutResolver (scripts/UnitLoadoutResolver.gd) and the
# per-model loadout stamping in RulesEngine (_ensure_loadout_resolved and
# helpers, get_unit_weapons, _generate_weapon_id), plus the legacy weapon
# tables (RulesEngine.WEAPON_PROFILES / UNIT_WEAPONS).
#
# For EVERY army file in res://armies/ the army is loaded through the real
# ArmyListManager.load_army_list(name, 1); the processed units are recorded
# as INPUT (so the TS test does not depend on the army-loader port), then each
# unit (and two synthetic variants: wargear emptied, first model only) is run
# through the resolver on deep copies. Static resolver indexes are dumped after
# the armies, so the TS ingest port can be compared table by table.
#
# Mapping notes: dictionaries with int keys (_role_weapon_menus: model index)
# are written with str(key). Equipped weapons are written as indices into the
# unit's weapon menu (Godot returns the menu's own dictionaries; is_same()).

const RE_PATH := "RulesEngine"

static func export(root) -> Dictionary:
	var re = root.get_node(RE_PATH)
	var alm = root.get_node("ArmyListManager")
	var names: Array = []
	var d := DirAccess.open("res://armies/")
	for f in d.get_files():
		if f.ends_with(".json"):
			names.append(f.get_basename())
	names.sort()

	var armies: Array = []
	for army_name in names:
		var army: Dictionary = alm.load_army_list(army_name, 1)
		var units: Dictionary = army.get("units", {}).duplicate(true)
		var per_unit := {}
		for uid in units:
			var u: Dictionary = units[uid]
			var rec := {"base": _unit_record(re, u)}
			var v1: Dictionary = u.duplicate(true)
			if v1.get("meta", {}) is Dictionary:
				v1["meta"]["wargear"] = []
			rec["no_wargear"] = _unit_record(re, v1)
			var v2: Dictionary = u.duplicate(true)
			if v2.get("models", []) is Array and v2.models.size() > 1:
				v2["models"] = [v2.models[0]]
				rec["single_model"] = _unit_record(re, v2)
			per_unit[uid] = rec
		# get_unit_weapons over a board holding the whole army (it stamps loadouts in place)
		var board := {"units": units.duplicate(true)}
		var unit_weapons := {}
		for uid in board.units:
			unit_weapons[uid] = re.get_unit_weapons(str(uid), board)
		var stamped := {}
		for uid in board.units:
			stamped[uid] = _stamp_view(board.units[uid])
		# Synthetic links (fresh armies carry none): unit 0 leads unit 1 by the
		# forward list and unit 2 by its own back-pointer, plus Firing Deck loans
		# on unit 0, so the attached-character and loan branches are exercised.
		var linked := {"units": units.duplicate(true)}
		var ids: Array = linked.units.keys()
		if ids.size() >= 3:
			linked.units[ids[0]]["attachment_data"] = {"attached_characters": [ids[1], "missing_unit"]}
			linked.units[ids[2]]["attached_to"] = ids[0]
			var fl: Dictionary = linked.units[ids[0]].get("flags", {})
			fl["firing_deck_weapons"] = [{"weapon_id": "big_shoota_ranged"}, {"weapon_id": ""}, {"weapon_id": "kannon_ranged"}]
			linked.units[ids[0]]["flags"] = fl
		var linked_weapons := {}
		for uid in ids.slice(0, 3) + ["U_BOYZ_A", "no_such_unit"]:
			linked_weapons[uid] = re.get_unit_weapons(str(uid), linked)
		armies.append({
			"name": army_name,
			"linked_unit_weapons": linked_weapons,
			"units": units,
			"per_unit": per_unit,
			"unit_weapons": unit_weapons,
			"board_stamped": stamped,
		})

	UnitLoadoutResolver._ensure_compositions_loaded()
	UnitLoadoutResolver._ensure_options_loaded()
	var index := {
		"defaults_by_unit": UnitLoadoutResolver._defaults_by_unit,
		"defaults_by_unit_model": UnitLoadoutResolver._defaults_by_unit_model,
		"roles_by_unit": UnitLoadoutResolver._roles_by_unit,
		"options_by_unit": UnitLoadoutResolver._options_by_unit,
		"legacy_frozen_from": UnitLoadoutResolver._legacy_frozen_from,
		"codex_kit_units": UnitLoadoutResolver._codex_kit_units,
		"name_aliases": UnitLoadoutResolver._name_aliases,
	}

	var weapon_ids := []
	for pair in [["Bolt Rifle", "Ranged"], ["Kannon – Frag", "Ranged"], ["Grabbin' klaw", "Melee"], ["Big-Choppa", ""], ["", ""], ["Sluggá X", "MELEE"]]:
		weapon_ids.append([pair[0], pair[1], re._generate_weapon_id(pair[0], pair[1])])

	return {
		"resolver_version": re.LOADOUT_RESOLVER_VERSION,
		"legacy_tables": {"WEAPON_PROFILES": re.WEAPON_PROFILES, "UNIT_WEAPONS": re.UNIT_WEAPONS},
		"weapon_id_samples": weapon_ids,
		"armies": armies,
		"index": index,
	}

static func _stamp_view(u: Dictionary) -> Dictionary:
	var models: Array = []
	for m in u.get("models", []):
		var mv := {"keys": m.keys()}
		if m.has("ranged_loadout"):
			mv["ranged_loadout"] = m.ranged_loadout
		if m.has("melee_loadout"):
			mv["melee_loadout"] = m.melee_loadout
		models.append(mv)
	return {
		"keys": u.keys(),
		"_loadout_version": u.get("_loadout_version", null),
		"_loadout_checked": u.get("_loadout_checked", null),
		"models": models,
	}

static func _model_ids(re, u: Dictionary) -> Array:
	var out: Array = []
	for m in u.get("models", []):
		out.append([re._get_model_weapon_ids(u, m, "Ranged"), re._get_model_weapon_ids(u, m, "Melee")])
	return out

static func _unit_record(re, u_in: Dictionary) -> Dictionary:
	var u: Dictionary = u_in.duplicate(true)
	var meta = u.get("meta", {})
	var menu = meta.get("weapons", u.get("weapons", [])) if meta is Dictionary else u.get("weapons", [])
	var equipped := UnitLoadoutResolver.get_equipped_weapons(u)
	var eq_idx: Array = []
	for w in equipped:
		var found := -1
		if menu is Array:
			for i in menu.size():
				if is_same(menu[i], w):
					found = i
					break
		eq_idx.append(found)
	var key := UnitLoadoutResolver.datasheet_key(u)
	var n_models: int = u.get("models", []).size()
	var rec := {
		"datasheet_key": key,
		"equipped_idx": eq_idx,
		"equipped_names": UnitLoadoutResolver.get_equipped_weapon_names(u),
		"positional_roles": re._positional_roles(key, n_models),
		"kits_match": re._kits_match_weapons(u),
		"model_kits": re._datasheet_model_kits(u),
		"role_menus": re._role_weapon_menus(u),
		"ids_before": _model_ids(re, u),
	}
	var r: Dictionary = u.duplicate(true)
	re._ensure_loadout_resolved(r)
	rec["stamped"] = _stamp_view(r)
	rec["ids_after"] = _model_ids(re, r)
	var s: Dictionary = u.duplicate(true)
	rec["special_ids"] = re.get_special_weapon_model_ids(s)
	return rec
