extends SceneTree

# Parity oracle for the rules leaf kernels (web migration checklist 2.1, the
# dice / weapons / model-stats / attached / unit-abilities share):
# web/packages/engine/src/rules/{dice,model-stats,attached,unit-abilities,thresholds}.ts
# and web/packages/engine/src/weapons/*.ts are checked against this file by
# web/packages/engine/test/rules-kernels.test.ts.
#
# It calls Godot's REAL functions (RulesEngine statics, AbilityRegistry,
# UnitAbilities, CharacterAttachmentManager.attached_unit_keywords) and records
# inputs and outputs:
#
#   armies     EVERY army file in res://armies/ loaded through the real
#              ArmyListManager.load_army_list(name, 1) (the loadout path), as one
#              board each (+ synthetic targets and an attached leader/bodyguard
#              pair, + synthetic attachment links / Firing Deck loans on the
#              army's first units). `units` is the INPUT (deep copy before any
#              query). For every unit: get_unit_weapons / get_unit_melee_weapons
#              and the unit-level keyword helpers, model stats per model,
#              bearer resolution, toughness, unit abilities. For every weapon id
#              (typed id, legacy id and raw name of every datasheet weapon, the
#              ids get_unit_weapons returns, "__fd" aliases, a missing id):
#              get_weapon_profile and every per-weapon keyword predicate, and
#              the target-dependent ones against each synthetic target.
#   mega       all armies on ONE board (ids prefixed "a<i>_"): get_weapon_profile
#              for every id, so the "first unit wins" scan order is pinned
#              across datasheets that share weapon names.
#   generated  synthetic inputs: dice-notation / range / AP / damage parsing,
#              parse_weapon_stats, roll_variable_characteristic and
#              roll_sustained_hits with every RNG draw recorded
#              (attack_golden_rng.gd), both D3 conventions, AbilityRegistry
#              (parse_token, parse_special_rules, from_weapon,
#              to_display_string, validate on JSON-parsed input, has_ability,
#              get_param, scoping, blast/cleave dice), the string parsers
#              (sustained / anti / conversion), _calculate_save_needed,
#              _snap_critical_hit_threshold_11e, _stamp_shooting_type,
#              one-shot bookkeeping, is_damaged_profile_active, synthetic
#              weapons through get_weapon_profile (incl. the in-place
#              `keywords` append).
#
# Codex calls inside these functions: has_stealth_ability ORs two codex
# predicates (OrkEnhancements11e.grants_stealth, SMAbilitiesC.grants_stealth);
# both are recorded per unit so the TS test can feed them through the
# `grants_stealth` codex hook.
#
# GameState: CharacterAttachmentManager reads GameState.state.units, so the
# exporter points GameState.state.units at the board being queried (restored
# afterwards). Every other call is given a non-empty board (no GameState
# fallback). GameConstants.edition is pinned to 11.
#
# Usage (from the repo root; the godot shim provides xvfb):
#   export PATH="$HOME/bin:$PATH"
#   godot --headless --path 40k -s tools/parity/export_rules_kernels_goldens.gd -- \
#       --out=/abs/path/godot-rules-kernels.json [--allow-dirty]
#   gzip -9 -n -c /abs/path/godot-rules-kernels.json > web/packages/engine/test/fixtures/godot-rules-kernels.json.gz
#
# Refuses a tree with tracked changes under 40k/ unless --allow-dirty
# (decision 9, .llm/web-migration-plan.md §10). Writer: data_goldens_lib.gd
# (insertion-ordered keys, lossless floats).
#
# Pure tooling: changes no game behaviour, writes nothing into res://.

const Lib := preload("res://tools/parity/data_goldens_lib.gd")
const RNG_PATH := "res://tools/parity/attack_golden_rng.gd"
const FORMAT := "w40k-rules-kernels-goldens"
const FORMAT_VERSION := 1

const PROFILE_PREDICATES := [
	"is_pistol_weapon", "is_assault_weapon", "is_heavy_weapon", "is_one_shot_weapon",
	"is_lance_weapon", "has_extra_attacks", "get_melta_value", "is_melta_weapon",
	"get_rapid_fire_value", "is_rapid_fire_weapon", "has_precision", "get_anti_keyword_data",
	"has_anti_keyword", "get_conversion_threshold", "has_conversion", "is_blast_weapon",
	"get_cleave_value", "has_ignores_cover", "is_torrent_weapon", "is_hazardous_weapon",
	"hunter_profile_target_keywords", "get_sustained_hits_display",
	"has_lethal_hits", "get_sustained_hits_value", "has_sustained_hits",
	"has_devastating_wounds", "has_twin_linked",
]
# (weapon_id, board, target_unit)
const TARGET_PREDICATES := [
	"has_lethal_hits", "get_sustained_hits_value", "has_sustained_hits",
	"has_devastating_wounds", "has_twin_linked",
]
const SCOPE_TOKENS := ["lethal hits", "sustained hits", "devastating wounds", "twin-linked", "anti", "melta"]
const UNIT_WEAPON_HELPERS := [
	"unit_has_pistol_weapons", "get_unit_pistol_weapons", "unit_has_assault_weapons",
	"get_unit_assault_weapons", "unit_has_heavy_weapons", "get_unit_heavy_weapons",
	"unit_has_torrent_weapons", "get_unit_torrent_weapons", "unit_has_non_pistol_weapons",
]

var _out := ""
var _allow_dirty := false
var _frames := 0
var _done := false
var re  # RulesEngine autoload node
var AR  # AbilityRegistry script
var UA  # UnitAbilities script
var Rec  # recording RNGService script

func _initialize() -> void:
	for a in OS.get_cmdline_user_args():
		var s := str(a)
		if s.begins_with("--out="):
			_out = s.split("=", true, 1)[1]
		elif s == "--allow-dirty":
			_allow_dirty = true
	if _out == "":
		_out = ProjectSettings.globalize_path("user://parity/godot-rules-kernels.json")

func _process(_delta: float) -> bool:
	if _done:
		return false
	_frames += 1
	if _frames < 3:
		return false
	_done = true
	quit(_run())
	return false

func _run() -> int:
	if Lib.is_dirty() and not _allow_dirty:
		push_error("[RulesKernels] 40k/ has tracked changes: commit first or pass --allow-dirty")
		return 3
	re = root.get_node("RulesEngine")
	AR = load("res://scripts/rules/AbilityRegistry.gd")
	UA = load("res://scripts/rules/UnitAbilities.gd")
	Rec = load(RNG_PATH)
	GameConstants.edition = 11
	var t0 := Time.get_ticks_msec()
	var gs = root.get_node("GameState")
	var saved_units = gs.state.get("units", {})

	var doc := Lib.header("rules_kernels", {"format_name": FORMAT, "format_version": FORMAT_VERSION})
	doc["legacy_weapon_profile_ids"] = re.WEAPON_PROFILES.keys()
	doc["generated"] = _generated()
	print("[RulesKernels] generated done (%d ms)" % (Time.get_ticks_msec() - t0))

	var names: Array = []
	var d := DirAccess.open("res://armies/")
	for f in d.get_files():
		if f.ends_with(".json"):
			names.append(f.get_basename())
	names.sort()
	var alm = root.get_node("ArmyListManager")
	var armies: Array = []
	var mega_units := {}
	for i in names.size():
		var army: Dictionary = alm.load_army_list(names[i], 1)
		var units: Dictionary = army.get("units", {}).duplicate(true)
		for uid in units:
			var mu: Dictionary = units[uid].duplicate(true)
			mega_units["a%d_%s" % [i, uid]] = mu
		armies.append(_army_record(names[i], units, gs))
		print("[RulesKernels] army %s done (%d ms)" % [names[i], Time.get_ticks_msec() - t0])
	doc["armies"] = armies
	doc["mega"] = _mega_record(mega_units)
	print("[RulesKernels] mega done (%d ms)" % (Time.get_ticks_msec() - t0))
	gs.state["units"] = saved_units

	if not Lib.write_text(_out, Lib.to_json(doc)):
		return 1
	print("[RulesKernels] wrote %s (%d ms)" % [_out, Time.get_ticks_msec() - t0])
	return 0

# ---------------------------------------------------------------- armies

func _synthetic_targets() -> Dictionary:
	var mk = func(id: String, kws: Array, n: int, extra: Dictionary = {}) -> Dictionary:
		var models: Array = []
		for k in n:
			models.append({"id": "m%d" % k, "alive": k != 1 or n < 3, "wounds": 2, "current_wounds": 2})
		var u := {"id": id, "owner": 2, "flags": {}, "meta": {"name": id, "keywords": kws, "stats": {"toughness": 4, "save": 4, "wounds": 2}}, "models": models}
		for k in extra:
			u[k] = extra[k]
		return u
	return {
		"ZT_INF": mk.call("ZT_INF", ["INFANTRY", "IMPERIUM"], 5),
		"ZT_INF10": mk.call("ZT_INF10", ["Infantry"], 11),
		"ZT_VEH": mk.call("ZT_VEH", ["VEHICLE"], 1),
		"ZT_MON": mk.call("ZT_MON", ["MONSTER", "TITANIC"], 1),
		"ZT_FLY": mk.call("ZT_FLY", ["VEHICLE", "FLY", "AIRCRAFT"], 1),
		"ZT_NONE": mk.call("ZT_NONE", [], 6),
		"ZT_BG": mk.call("ZT_BG", ["INFANTRY", "BATTLELINE"], 6, {"attachment_data": {"attached_characters": ["ZT_LD"]}}),
		"ZT_LD": mk.call("ZT_LD", ["CHARACTER", "PSYKER", "INFANTRY"], 1, {"attached_to": "ZT_BG"}),
	}

func _weapon_ids_for(units: Dictionary) -> Array:
	var ids: Array = []
	for uid in units:
		for w in units[uid].get("meta", {}).get("weapons", []):
			var nm := str(w.get("name", ""))
			for wid in [re._generate_weapon_id(nm, str(w.get("type", ""))), re._generate_weapon_id(nm), nm]:
				if not wid in ids:
					ids.append(wid)
	return ids

func _army_record(army_name: String, units_in: Dictionary, gs) -> Dictionary:
	var units: Dictionary = units_in.duplicate(true)
	var ids: Array = units.keys()
	# Synthetic links like datagoldens/loadout.gd: unit 0 leads unit 1 (forward
	# list) and unit 2 (its own back-pointer); Firing Deck loans on unit 0.
	if ids.size() >= 3:
		units[ids[0]]["attachment_data"] = {"attached_characters": [ids[1], "missing_unit"]}
		units[ids[2]]["attached_to"] = ids[0]
		var fl: Dictionary = units[ids[0]].get("flags", {})
		fl["firing_deck_weapons"] = [{"weapon_id": "big_shoota_ranged"}, {"weapon_id": ""}, {"weapon_id": "kannon_ranged"}]
		units[ids[0]]["flags"] = fl
	var targets := _synthetic_targets()
	for tid in targets:
		units[tid] = targets[tid]
	var input: Dictionary = units.duplicate(true)
	var board := {"units": units}
	gs.state["units"] = units

	var unit_recs := {}
	var collected_ids: Array = _weapon_ids_for(units)
	for uid in units.keys():
		var u: Dictionary = units[uid]
		var rec := {}
		var uw: Dictionary = re.get_unit_weapons(str(uid), board)
		rec["unit_weapons"] = uw
		rec["melee_weapons"] = re.get_unit_melee_weapons(str(uid), board)
		for mid in uw:
			for wid in uw[mid]:
				if not wid in collected_ids:
					collected_ids.append(wid)
		for h in UNIT_WEAPON_HELPERS:
			rec[h] = re.call(h, str(uid), board)
		rec["filter_fired_one_shot_weapons"] = re.filter_fired_one_shot_weapons(str(uid), uw, board)
		rec["is_monster_or_vehicle"] = re.is_monster_or_vehicle(u)
		rec["big_guns_never_tire_applies"] = re.big_guns_never_tire_applies(u)
		rec["big_guns_never_tire_active"] = re.big_guns_never_tire_active(u)
		var kw_probe := {}
		for kw in ["INFANTRY", "infantry", "VEHICLE", "CHARACTER", "ORKS", "ADEPTUS CUSTODES", "MONSTER", "FLY"]:
			kw_probe[kw] = re.unit_has_keyword(u, kw)
		rec["unit_has_keyword"] = kw_probe
		rec["count_alive_models"] = re.count_alive_models(u)
		rec["attached_unit_alive_model_count"] = re.attached_unit_alive_model_count(str(uid), board)
		rec["attached_unit_target_id"] = re.attached_unit_target_id(str(uid), board)
		rec["is_attached_character"] = re.is_attached_character(str(uid), board)
		rec["attached_unit_component_ids"] = re.attached_unit_component_ids(str(uid), board)
		rec["attached_character_ids"] = re.attached_character_ids(str(uid), board)
		var aum: Array = []
		for m in re.attached_unit_models(str(uid), board):
			aum.append(str(m.get("id", "")))
		rec["attached_unit_models"] = aum
		rec["cam_attached_unit_keywords"] = root.get_node("CharacterAttachmentManager").attached_unit_keywords(str(uid))
		rec["unit_highest_toughness"] = re._unit_highest_toughness(u)
		rec["attached_unit_toughness"] = re._get_attached_unit_toughness(u, board)
		rec["is_damaged_profile_active"] = re.is_damaged_profile_active(u)
		rec["has_stealth_ability"] = re.has_stealth_ability(u)
		rec["codex_grants_stealth"] = [re.ork11e_enh().grants_stealth(u), re.SMAbilitiesC11eScript.grants_stealth(u)]
		rec["is_super_heavy_walker"] = UA.is_super_heavy_walker(u)
		var ab_names: Array = ["stealth", "Stealth", "lone operative", "Deep Strike", "super-heavy walker", "nope"]
		for ab in u.get("meta", {}).get("abilities", []):
			var n := str(ab) if ab is String else str(ab.get("name", "")) if ab is Dictionary else ""
			if n != "" and not n in ab_names:
				ab_names.append(n)
		var has_map := {}
		for n in ab_names:
			has_map[n] = [UA.unit_has(u, n), UA.has_datasheet_ability(u, n)]
		rec["unit_abilities"] = has_map
		# Per-model stats.
		var models_rec: Array = []
		for m in u.get("models", []):
			models_rec.append({
				"label": re.get_model_display_label(m, u),
				"effective_stats": re.get_model_effective_stats(u, m),
				"bs": [re._get_model_effective_bs(m, u, {"bs": 3}), re._get_model_effective_bs(m, u, {})],
				"ws": [re._get_model_effective_ws(m, u, {"ws": 2}), re._get_model_effective_ws(m, u, {})],
				"save": [re._get_model_effective_save(m, u, 3), re._get_model_effective_save(m, u, 7)],
				"invuln": [re._get_model_effective_invuln(m, u, 0), re._get_model_effective_invuln(m, u, 5)],
			})
		rec["models"] = models_rec
		rec["model_stats_empty_model"] = [re.get_model_effective_stats(u, {}), re._get_model_effective_bs({}, u, {"bs": 2}), re._get_model_effective_invuln({}, u, 0)]
		# Bearer ids.
		var bearers := {}
		var bearer_ids: Array = uw.keys() + ["m0@fd7", "missing_unit:m0", ":m0", "nope"]
		for bid in bearer_ids:
			var bm: Dictionary = re.resolve_bearer_model(u, str(bid), board)
			var bu: Dictionary = re.resolve_bearer_unit(u, str(bid), board)
			bearers[bid] = [bm.get("id", null) if not bm.is_empty() else null, _unit_key(units, bu)]
		rec["bearers"] = bearers
		unit_recs[uid] = rec
	collected_ids.append_array(["boltgun", "slugga__fd0", "no_such_weapon_xyz", ""])

	var tgt_ids: Array = targets.keys()
	var weapons := {}
	for wid in collected_ids:
		var w := {"profile": re.get_weapon_profile(str(wid), board)}
		for p in PROFILE_PREDICATES:
			w[p] = re.call(p, str(wid), board)
		var scopes := {}
		for tok in SCOPE_TOKENS:
			scopes[tok] = re.get_weapon_ability_scope(str(wid), board, tok)
		w["scope"] = scopes
		var vs := {}
		for tid in tgt_ids:
			var t: Dictionary = units[tid]
			var r := {}
			for p in TARGET_PREDICATES:
				r[p] = re.call(p, str(wid), board, t)
			r["can_target"] = re.weapon_profile_can_target(str(wid), t, board)
			r["crit_wound"] = re.get_critical_wound_threshold(str(wid), t, board)
			r["blast_bonus"] = re.calculate_blast_bonus(str(wid), t, board)
			r["blast_minimum"] = [re.calculate_blast_minimum(str(wid), 1, t, board), re.calculate_blast_minimum(str(wid), 4, t, board)]
			vs[tid] = r
		w["vs"] = vs
		weapons[wid] = w
	return {"name": army_name, "units": input, "unit_order": ids, "unit_results": unit_recs, "weapon_ids": collected_ids, "weapons": weapons}

func _unit_key(units: Dictionary, u: Dictionary):
	for k in units:
		if is_same(units[k], u):
			return k
	return null

func _mega_record(units: Dictionary) -> Dictionary:
	var input: Dictionary = units.duplicate(true)
	var board := {"units": units}
	var ids := _weapon_ids_for(units)
	var profiles := {}
	for wid in ids:
		profiles[wid] = re.get_weapon_profile(str(wid), board)
	return {"units": input, "weapon_ids": ids, "profiles": profiles}

# ---------------------------------------------------------------- generated

const NOTATIONS := ["D3", "D6", "D6+1", "D6+2", "D6+6", "D3+1", "D3+3", "D3+6", "2D6", "2D6+2", "3D6", "3D6+3",
	"4D6", "0D6", "2D3", "D6 + 1", "d6", "d3+1", "D6+", "D3+X", "D6+-1", "1", "3", "12", "0", "-1", "+2", " 3",
	"1.5", "", "Melee", "12\"", "-", "D", "6D", "D6D6", "x", "10D6", "D3+1+1", "-2", "-0", "2", "D6+0"]

func _rec_rng(seed: int):
	return Rec.new(seed)

func _rng_out(r) -> Dictionary:
	return {"calls": r.calls, "state": str(r.rng.state)}

func _generated() -> Dictionary:
	var g := {}
	var parse := {}
	for n in NOTATIONS:
		parse[n] = {
			"dice_notation": re._parse_dice_notation(n),
			"range": re._parse_range(n),
			"stat": re._parse_stat_value(n),
			"ap": re._parse_ap_value(n),
			"damage": re._parse_damage(n),
			"validate_special_rules": re.validate_weapon_special_rules(n),
		}
	g["parse"] = parse
	var stats_inputs := [
		{},
		{"attacks": "D6+1", "range": "24", "strength": "5", "ap": "-1", "damage": "D3", "special_rules": "blast"},
		{"attacks": 3, "range": "Melee", "weapon_skill": "3+", "type": "Melee"},
		{"attacks": "2D6", "ballistic_skill": "4+", "strength": "x", "ap": "2", "damage": "2D6+2"},
	]
	var stats_out: Array = []
	for s in stats_inputs:
		stats_out.append([s, re.parse_weapon_stats(s)])
	g["parse_weapon_stats"] = stats_out

	var rv := {}
	for n in NOTATIONS:
		var per: Array = []
		for seed in [1, 7, 42, 1001]:
			var r = _rec_rng(seed)
			per.append({"seed": seed, "result": re.roll_variable_characteristic(n, r), "rng": _rng_out(r)})
		rv[n] = per
	g["roll_variable_characteristic"] = rv

	var sh: Array = []
	for data in [{"value": 1, "is_dice": false}, {"value": 3, "is_dice": true}, {"value": 6, "is_dice": true},
			{"value": 2, "is_dice": true}, {"value": 0, "is_dice": false}, {"value": 2, "is_dice": false}]:
		for crits in [0, 1, 3, 5]:
			for seed in [3, 99]:
				var r = _rec_rng(seed)
				sh.append({"crits": crits, "data": data, "seed": seed, "result": re.roll_sustained_hits(crits, data, r), "rng": _rng_out(r)})
	g["roll_sustained_hits"] = sh

	# Both D3 conventions (one d6 halved vs randi_range(1, 3)) on the same seeds.
	var d3: Array = []
	for seed in range(40):
		var a = re.RNGService.new(seed)
		var b = re.RNGService.new(seed)
		var va: Array = []
		var vb: Array = []
		for k in 6:
			va.append(((a.roll_d6(1)[0] - 1) / 2) + 1)
			vb.append(b.rng.randi_range(1, 3))
		d3.append({"seed": seed, "from_d6": va, "randi_range": vb, "state_a": str(a.rng.state), "state_b": str(b.rng.state)})
	g["d3"] = d3

	# AbilityRegistry
	var tokens := ["", "  ", "Assault", "BLAST", "close quarters", "close-quarters", "Devastating Wounds", "twin linked",
		"twin-linked", "anti-infantry 4+", "Anti-Vehicle 2+", "anti-psyker 3", "anti-fly 4+ ", "anti-non-monster 2+",
		"rapid fire 1", "Rapid Fire 2", "rapid fire", "rapid fire d3", "sustained hits 1", "sustained hits d3",
		"Sustained Hits D6", "sustained hits", "melta 2", "melta", "cleave 1", "Cleave 2", "hunter", "lethal hits: vehicle",
		"one shot", "one-shot", "psychic", "precision", "torrent", "extra attacks", "ignores cover", "indirect fire",
		"pistol", "heavy", "lance", "hazardous", "conversion 4+", "feel no pain 5+", "  Lethal Hits  "]
	var pt := {}
	for t in tokens:
		pt[t] = AR.parse_token(t)
	g["parse_token"] = pt
	var rule_strings := ["", "Pistol, Rapid Fire 1", "sustained hits 1, sustained hits 2, lethal hits",
		"anti-infantry 4+, anti-vehicle 2+, devastating wounds", ",,blast,", "melta 2, melta 4", "rapid fire 2, rapid fire 1",
		"lethal hits: vehicle, twin-linked", "Assault, Heavy, Hazardous, Torrent, Ignores Cover",
		"anti-non-monster/vehicle 2+, precision", "cleave 1, extra attacks, one shot, psychic, lance, indirect fire, close quarters"]
	var psr := {}
	for s in rule_strings:
		psr[s] = AR.parse_special_rules(s)
	g["parse_special_rules"] = psr
	var weapons_fw := [
		{},
		{"special_rules": "Pistol, Rapid Fire 1"},
		{"special_rules": "sustained hits 1", "keywords": ["SUSTAINED HITS 2", "PISTOL", "Bogus"]},
		{"abilities": [{"id": "lethal_hits", "scope": ["VEHICLE"]}], "special_rules": "torrent"},
		{"abilities": [], "special_rules": "melta 2", "keywords": ["MELTA 4", "melta 1"]},
		{"keywords": ["RAPID FIRE 1", "BLAST", "anti-infantry 4+", "ANTI-VEHICLE 2+"]},
		{"special_rules": "anti-infantry 2+, anti-infantry 4+"},
	]
	var fw: Array = []
	for w in weapons_fw:
		var ab: Array = AR.from_weapon(w)
		fw.append({"weapon": w, "abilities": ab, "display": AR.to_display_string(ab),
			"has_lethal": AR.has_ability(ab, "lethal_hits"), "melta_x": AR.get_param(ab, "melta", "x", -1),
			"sustained_dice": AR.get_param(ab, "sustained_hits", "dice", "none")})
	g["from_weapon"] = fw
	var disp_inputs := [
		[{"id": "anti", "keyword": "INFANTRY", "threshold": 4}, {"id": "rapid_fire"}, {"id": "sustained_hits", "x": 2, "dice": true},
			{"id": "melta", "x": 3}, {"id": "cleave"}, {"id": "__unknown__", "raw": "Hunter"}, {"id": "twin_linked"},
			{"id": "close_quarters"}, {"id": "brand_new"}, "not a dict", {"id": "sustained_hits", "dice": false}],
		[],
	]
	var disp: Array = []
	for a in disp_inputs:
		disp.append([a, AR.to_display_string(a)])
	g["to_display_string"] = disp
	var validate_texts := [
		"[]",
		"[{\"id\":\"rapid_fire\",\"x\":1},{\"id\":\"anti\",\"keyword\":\"INFANTRY\",\"threshold\":4},{\"id\":\"devastating_wounds\"}]",
		"[{\"id\":\"rapid_fire\",\"x\":1.5}]",
		"[{\"id\":\"nope\"},\"str\",{\"id\":\"\"},{}]",
		"[{\"id\":\"melta\",\"y\":2},{\"id\":\"anti\",\"keyword\":4,\"threshold\":\"4\"}]",
		"[{\"id\":\"lethal_hits\",\"scope\":[\"VEHICLE\"]},{\"id\":\"lethal_hits\",\"scope\":\"VEHICLE\"}]",
		"[{\"id\":\"sustained_hits\",\"x\":1,\"dice\":true},{\"id\":\"sustained_hits\",\"x\":1,\"dice\":1}]",
		"[null, 3, [1]]",
	]
	var val: Array = []
	for t in validate_texts:
		val.append([t, AR.validate(JSON.parse_string(t))])
	g["validate"] = val
	var scoped := [{"id": "lethal_hits", "scope": ["VEHICLE"]}, {"id": "sustained_hits", "x": 1, "scope": ["infantry", "BEASTS"]},
		{"id": "twin_linked"}, {"id": "melta", "x": 2, "scope": []}, {"id": "anti", "scope": "VEHICLE"}]
	var kwsets := [[], ["VEHICLE"], ["vehicle", "TITANIC"], ["INFANTRY"], ["BEASTS"], ["Infantry"]]
	var vt: Array = []
	for ks in kwsets:
		var each: Array = []
		for e in scoped:
			each.append(AR.entry_applies_to_target(e, ks))
		vt.append({"keywords": ks, "entry_applies": each, "abilities_vs_target": AR.abilities_vs_target(scoped + ["junk"], ks)})
	g["scoping"] = {"entries": scoped, "cases": vt}
	var dice_bonus: Array = []
	for x in [0, 1, 2, 3]:
		for n in [0, 4, 5, 9, 10, 12, 16, 21]:
			dice_bonus.append([x, n, AR.blast_bonus_dice(x, n), AR.cleave_bonus_dice(x, n, true), AR.cleave_bonus_dice(x, n, false)])
	g["blast_cleave_dice"] = dice_bonus

	# String parsers.
	var texts := ["", "sustained hits 1", "sustained hits d3", "sustained hits 1, sustained hits d3, sustained hits 2",
		"sustainedhits2", "sustained hits d6", "anti-infantry 4+", "anti-vehicle 2+, anti-monster 3", "anti-non-monster/vehicle 2+",
		"anti-non-fly 4+, anti-fly 2+", "anti-psyker", "conversion 4+", "conversion4+", "conversion 5", "anti-character_x 5+"]
	var sp := {}
	for t in texts:
		sp[t] = {"sustained": re._parse_sustained_hits_from_string(t), "anti": re._parse_anti_keywords_from_string(t),
			"conversion": re._parse_conversion_from_string(t)}
	g["string_parsers"] = sp

	var weapon_names := ["Bolt Rifle", "Kannon – Frag", "Grabbin' klaw", "Big-Choppa", "", "Sluggá X", "Twin  Big-Shoota", "O'Brien–Mk II"]
	var gid: Array = []
	for nm in weapon_names:
		for ty in ["", "Ranged", "Melee", "MELEE"]:
			gid.append([nm, ty, re._generate_weapon_id(nm, ty)])
	g["generate_weapon_id"] = gid

	# _calculate_save_needed grid (11e: cover never improves the save).
	var saves: Array = []
	for base in [2, 3, 4, 5, 6, 7]:
		for ap in [0, -1, -2, -4, 1, 3]:
			for cover in [false, true]:
				for inv in [0, 3, 4, 5, 6]:
					saves.append([base, ap, cover, inv, re._calculate_save_needed(base, ap, cover, inv)])
	g["save_needed"] = saves
	var snap: Array = []
	for t in [2, 4, 5, 6, 7]:
		snap.append([t, re._snap_critical_hit_threshold_11e(t)])
	g["snap_crit"] = snap
	var stamp_cases := [
		[[{"weapon_id": "a"}, {"weapon_id": "b", "shooting_type": "snap"}, "junk"], {"payload": {"shooting_type": "indirect"}}],
		[[{"weapon_id": "a"}], {"payload": {}}],
		[[{"weapon_id": "a"}], {}],
	]
	var stamps: Array = []
	for c in stamp_cases:
		stamps.append([c[0], c[1], re._stamp_shooting_type(c[0], c[1])])
	g["stamp_shooting_type"] = stamps

	# One-shot bookkeeping.
	var os_units := [
		{"flags": {}},
		{"flags": {"one_shot_fired": {"m0": ["rokkit_ranged"]}}},
		{"flags": {"one_shot_fired": {"m0": ["rokkit_ranged"], "m2": ["x"]}}},
		{},
	]
	var os_out: Array = []
	for u in os_units:
		var r := {"unit": u}
		r["has_fired"] = [re.has_fired_one_shot(u, "m0", "rokkit_ranged"), re.has_fired_one_shot(u, "m1", "rokkit_ranged"), re.has_fired_one_shot(u, "m0", "other")]
		r["mark_m0_rokkit"] = re.mark_one_shot_fired_diffs("U_X", u, "m0", "rokkit_ranged")
		r["mark_m0_other"] = re.mark_one_shot_fired_diffs("U_X", u, "m0", "other")
		r["mark_m1_rokkit"] = re.mark_one_shot_fired_diffs("U_X", u, "m1", "rokkit_ranged")
		os_out.append(r)
	g["one_shot"] = os_out

	# Damaged profile + toughness variants.
	var dmg_units := [
		{"meta": {"abilities": ["Damaged: 1-5 Wounds Remaining"]}, "models": [{"alive": true, "current_wounds": 5}]},
		{"meta": {"abilities": [{"name": "Damaged: 1-4 Wounds Remaining"}]}, "models": [{"alive": true, "current_wounds": 5}]},
		{"meta": {"abilities": ["Damaged: 1-4 Wounds Remaining"]}, "models": [{"alive": false, "current_wounds": 2}, {"alive": true, "current_wounds": 0}]},
		{"meta": {"abilities": ["Damaged:1-3"]}, "models": [{"current_wounds": 3}]},
		{"meta": {"abilities": ["Damaged: none"]}, "models": [{"current_wounds": 1}]},
		{"meta": {"abilities": ["Damaged: 1-x"]}, "models": [{"current_wounds": 1}]},
		{"meta": {}, "models": []},
	]
	var dmg: Array = []
	for u in dmg_units:
		dmg.append([u, re.is_damaged_profile_active(u)])
	g["damaged_profile"] = dmg
	var t_units := [
		{"meta": {"stats": {"toughness": 5}}, "models": [{"alive": true}, {"alive": true, "meta": {"stats": {"toughness": 6}}}]},
		{"meta": {"stats": {}}, "models": [{"toughness": 3}, {"alive": false, "toughness": 9}]},
		{"meta": {"stats": {"toughness": 7}}, "models": [{"toughness": 0}]},
		{"models": []},
		{"meta": {"stats": {"toughness": 4}}, "models": [{"meta": {"stats": {"toughness": null}}, "toughness": 8}]},
	]
	var tough: Array = []
	for u in t_units:
		tough.append([u, re._unit_highest_toughness(u)])
	g["highest_toughness"] = tough

	# Unit abilities on synthetic units.
	var ua_units := [
		{"meta": {"abilities": ["Stealth", {"name": "Lone Operative"}, 5, {"x": 1}]}},
		{"flags": {"effect_stealth": true}, "meta": {}},
		{"flags": {"effect_stealth": false}},
		{"meta": {"keywords": ["super-heavy walker"]}},
		{"meta": {"abilities": [{"name": "Super-heavy Walker"}]}},
		{},
	]
	var ua: Array = []
	for u in ua_units:
		ua.append([u, UA.unit_has(u, "stealth"), UA.unit_has(u, "STEALTH"), UA.unit_has(u, "lone operative"),
			UA.has_datasheet_ability(u, "Stealth"), UA.is_super_heavy_walker(u)])
	g["unit_abilities"] = ua

	# Synthetic weapons through get_weapon_profile (and the in-place keywords append).
	var sw := {"units": {"U_SYN": {"id": "U_SYN", "owner": 1, "flags": {}, "meta": {"name": "Syn", "keywords": ["INFANTRY"], "stats": {"toughness": 4}, "weapons": [
		{"name": "Plain Gun", "type": "Ranged", "range": "24", "attacks": "2", "ballistic_skill": "3", "strength": "4", "ap": "-1", "damage": "1", "special_rules": ""},
		{"name": "KW Gun", "type": "Ranged", "range": "18", "attacks": "D6+2", "ballistic_skill": "4", "strength": "5", "ap": "0", "damage": "D3+3", "special_rules": "Pistol, Rapid Fire 1, lethal hits, Blast 2", "keywords": []},
		{"name": "Odd Gun", "type": "Ranged", "range": "12\"", "attacks": "2D6+2", "ballistic_skill": "4+", "strength": "x", "ap": "2", "damage": "2D6", "special_rules": "sustained hits d3, anti-infantry 4+, Heavy"},
		{"name": "Struct Gun", "type": "Ranged", "range": "36", "attacks": "3D6+3", "ballistic_skill": "3", "strength": "8", "ap": "-x", "damage": "D6", "special_rules": "ignored", "abilities": [{"id": "melta", "x": 2}, {"id": "lethal_hits", "scope": ["VEHICLE"]}, {"id": "sustained_hits", "x": 3, "dice": true}]},
		{"name": "Has-KW Gun", "type": "Ranged", "range": "Melee", "attacks": "1", "strength": "3", "ap": "-0", "damage": "0", "keywords": ["TORRENT", "One Shot"]},
		{"name": "Syn Blade", "type": "Melee", "range": "Melee", "attacks": "4", "weapon_skill": "2", "strength": "6", "ap": "-2", "damage": "2", "special_rules": "twin-linked, extra attacks, cleave 1, lance"},
		{"name": "Hunter Gun", "type": "Ranged", "range": "24", "attacks": "1", "ballistic_skill": "3", "strength": "9", "ap": "-3", "damage": "D6", "special_rules": "hunter, devastating wounds"},
		{"name": "Hunter Struct", "type": "Ranged", "range": "24", "attacks": "1", "ballistic_skill": "3", "strength": "9", "ap": "-3", "damage": "D6", "target_restrictions": {"required_keywords_any": ["fly", "MONSTER"]}, "abilities": [{"id": "hunter", "keywords": "aircraft"}]},
		{"name": "Scoped Gun", "type": "Ranged", "range": "24", "attacks": "1", "ballistic_skill": "3", "strength": "9", "ap": "-3", "damage": "1", "special_rules": "lethal hits: vehicle, twin-linked: monster, conversion 4+"},
		{"name": "Psy Gun", "type": "Ranged", "range": "24", "attacks": "D3", "ballistic_skill": "3", "strength": "5", "ap": "-1", "damage": "1", "special_rules": "anti-psyker 2+, anti-infantry 4+, blast"},
		{"name": "Orb Gun", "type": "Ranged", "range": "24", "attacks": "1", "ballistic_skill": "2", "strength": "6", "ap": "-2", "damage": "2", "special_rules": "anti-non-monster/vehicle 2+, anti-fly 3+"},
		{"name": "Scoped Struct", "type": "Ranged", "range": "24", "attacks": "2", "ballistic_skill": "3", "strength": "6", "ap": "-1", "damage": "1", "abilities": [{"id": "devastating_wounds", "scope": ["infantry"]}, {"id": "sustained_hits", "x": 2, "scope": ["MONSTER"]}, {"id": "twin_linked", "scope": []}]},
	]}, "models": [{"id": "m0", "alive": true}]}}}
	var sw_targets := _synthetic_targets()
	for tid in sw_targets:
		sw.units[tid] = sw_targets[tid]
	var sw_ids: Array = []
	for w in sw.units.U_SYN.meta.weapons:
		sw_ids.append(re._generate_weapon_id(w.name, w.type))
	sw_ids.append_array(["Plain Gun", "plain_gun", "kw_gun_ranged__fd3"])
	var sw_input: Dictionary = sw.duplicate(true)
	root.get_node("GameState").state["units"] = sw.units
	var sw_out := {}
	for wid in sw_ids:
		var w := {"profile": re.get_weapon_profile(str(wid), sw)}
		for p in PROFILE_PREDICATES:
			w[p] = re.call(p, str(wid), sw)
		var scopes := {}
		for tok in SCOPE_TOKENS:
			scopes[tok] = re.get_weapon_ability_scope(str(wid), sw, tok)
		w["scope"] = scopes
		var vs := {}
		for tid in sw_targets:
			var t: Dictionary = sw.units[tid]
			var r := {}
			for p in TARGET_PREDICATES:
				r[p] = re.call(p, str(wid), sw, t)
			r["can_target"] = re.weapon_profile_can_target(str(wid), t, sw)
			r["crit_wound"] = re.get_critical_wound_threshold(str(wid), t, sw)
			r["blast_bonus"] = re.calculate_blast_bonus(str(wid), t, sw)
			r["blast_minimum"] = [re.calculate_blast_minimum(str(wid), 1, t, sw), re.calculate_blast_minimum(str(wid), 4, t, sw)]
			vs[tid] = r
		w["vs"] = vs
		sw_out[wid] = w
	g["synthetic_weapons"] = {"board": sw_input, "ids": sw_ids, "results": sw_out, "board_after": sw}
	return g
