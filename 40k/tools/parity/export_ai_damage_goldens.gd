extends SceneTree

# Parity oracle for web/packages/ai/src/eval/damage.ts — the AI's expected-
# damage math in scripts/AIDecisionMaker.gd: _estimate_weapon_damage,
# _estimate_melee_damage and the helpers they use. Checked by
# web/packages/ai/test/damage-goldens.test.ts and damage-property.test.ts.
#
# Calls Godot's REAL static functions and records inputs and outputs:
#
#   parse        _parse_average_damage / _get_weapon_range_inches / the keyword
#                parsers over every attacks / damage / range / special_rules
#                string in the shipped armies plus synthetic edge strings.
#   targets      a synthetic defender set (horde, marines, invuln elite, FNP,
#                oval walker, rectangular hull, statline monster, effect flags,
#                casualties), each a unit dict with model positions in board px.
#   armies[]     EVERY unit of EVERY army (ArmyListManager.load_army_list) as a
#                shooter (models placed in a row), against every target at
#                several edge gaps (target models shifted by `dy` px):
#                _estimate_weapon_damage and _calculate_efficiency_multiplier
#                per weapon, _estimate_melee_damage per unit, plus
#                _weapon_carrier_count, _classify_weapon_role,
#                _get_closest_model_distance_inches. Units are the INPUT.
#   classify     _classify_target_type, _get_target_invulnerable_save,
#                _get_target_wounds_per_model per target.
#   terrain      cases with snapshot.board.terrain_features (ruins, woods):
#                _target_has_benefit_of_cover and the estimate.
#   leader       a led shooter (offensive multiplier path).
#   overrides    a subset re-run with ai_config-style overrides (efficiency,
#                thresholds, MELEE_* gates) and the drained _param_reads.
#   property     the corpus and duels of tests/test_ai_combat_math_property.gd
#                (_collect_weapons order + signatures, _defender_grid, the duel
#                geometry) with the AI prediction exactly as that test computes it.
#
# Usage (from the repo root):
#   export PATH="$HOME/bin:$PATH"
#   godot --headless --path 40k -s tools/parity/export_ai_damage_goldens.gd -- \
#       --out=/abs/path/godot-ai-damage.json [--allow-dirty]
#   gzip -9 -n -c /abs/path/godot-ai-damage.json > web/packages/ai/test/fixtures/godot-ai-damage.json.gz
#
# Refuses a tree with tracked changes under 40k/ unless --allow-dirty (decision 9).
# Pure tooling: changes no game behaviour, writes nothing into res://.

const Lib := preload("res://tools/parity/data_goldens_lib.gd")
const FORMAT := "w40k-ai-damage-goldens"
const FORMAT_VERSION := 1
const GAPS_PX := [20.0, 200.0, 460.0, 1300.0]   # edge gaps between the rows (0.5", 5", 11.5", 32.5")
const ORIGIN := Vector2(1000.0, 1000.0)

var _out := ""
var _allow_dirty := false
var _frames := 0
var _done := false
var AIDM

func _initialize() -> void:
	for a in OS.get_cmdline_user_args():
		var s := str(a)
		if s.begins_with("--out="):
			_out = s.split("=", true, 1)[1]
		elif s == "--allow-dirty":
			_allow_dirty = true
	if _out == "":
		_out = ProjectSettings.globalize_path("user://parity/godot-ai-damage.json")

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
		push_error("[AiDamage] 40k/ has tracked changes: commit first or pass --allow-dirty")
		return 3
	GameConstants.edition = 11
	AIDM = load("res://scripts/AIDecisionMaker.gd")
	AIDM.clear_all_profiles()
	AIDM.reset_caches()
	AIDM._config_overrides = {}
	var doc := Lib.header("ai_damage", {"format_name": FORMAT, "format_version": FORMAT_VERSION})
	doc["gaps_px"] = GAPS_PX
	var targets := _targets()
	doc["targets"] = targets
	var classify := {}
	for tid in targets:
		var t: Dictionary = targets[tid]
		classify[tid] = {"type": AIDM._classify_target_type(t), "invuln": AIDM._get_target_invulnerable_save(t),
			"wpm": AIDM._get_target_wounds_per_model(t), "fnp": AIDM.AIAbilityAnalyzerData.get_unit_fnp(t)}
	doc["classify"] = classify

	var names: Array = []
	var d := DirAccess.open("res://armies/")
	for f in d.get_files():
		if f.ends_with(".json"):
			names.append(f.get_basename())
	names.sort()
	var alm = root.get_node("ArmyListManager")
	var armies: Array = []
	var strings := {}
	var n := 0
	for army_name in names:
		var army: Dictionary = alm.load_army_list(army_name, 1)
		var units: Dictionary = army.get("units", {}).duplicate(true)
		var rec := {"name": army_name, "units": {}, "shooters": []}
		for uid in units:
			var u: Dictionary = _place(units[uid].duplicate(true), ORIGIN)
			rec.units[uid] = u.duplicate(true)
			for w in u.get("meta", {}).get("weapons", []):
				for k in ["attacks", "damage", "range", "special_rules", "strength", "ap"]:
					strings[str(w.get(k, ""))] = true
			var s := _shooter_record(uid, u, targets, {})
			n += s.count
			rec.shooters.append(s.rec)
		armies.append(rec)
		print("[AiDamage] %s: %d units" % [army_name, units.size()])
	doc["armies"] = armies

	for extra in ["", "D3", "d6", "2D6", "D6+1", "D3+3", "2d3+2", "D", "3D", "dd6", "1.5", " 2 ", "D6 + 2", "x", "4D6+D3",
			"rapid fire 2, melta 4", "Rapid Fire1", "anti-infantry 4+, anti-vehicle 2+", "sustained hits d3",
			"sustained hits 2, lethal hits", "sustained hits d5", "24\"", "Melee", "12.5", "melee", "-2", "+1"]:
		strings[extra] = true
	var parse := []
	for s in strings:
		var sl: String = str(s).to_lower()
		parse.append({"s": s, "avg": AIDM._parse_average_damage(s), "range": AIDM._get_weapon_range_inches({"range": s}),
			"rapid": AIDM._parse_rapid_fire_value(sl), "melta": AIDM._parse_melta_value(sl),
			"anti": AIDM._parse_anti_keyword_data(sl), "sustained": AIDM._parse_sustained_hits_value(sl)})
	doc["parse"] = parse
	doc["terrain"] = _terrain_cases(targets)
	doc["leader"] = _leader_case(targets)
	doc["overrides"] = _override_cases(armies, targets)
	doc["property"] = _property()
	doc["estimate_count"] = n
	if not Lib.write_text(_out, Lib.to_json(doc)):
		return 2
	print("[AiDamage] wrote %s (%d estimates)" % [_out, n])
	return 0

# ----------------------------------------------------------------- units --
func _place(u: Dictionary, at: Vector2) -> Dictionary:
	var i := 0
	for m in u.get("models", []):
		m["position"] = {"x": at.x + float(i % 10) * 45.0, "y": at.y - float(i / 10) * 45.0}
		i += 1
	return u

func _mk(id: String, n: int, t: int, sv: int, w: int, kws: Array, extra_stats := {}, flags := {}, model_extra := {}) -> Dictionary:
	var models := []
	for i in n:
		var m := {"id": "m%d" % i, "alive": true, "wounds": w, "current_wounds": w, "base_mm": 32,
			"position": {"x": ORIGIN.x + float(i % 10) * 45.0, "y": ORIGIN.y + 60.0 + float(i / 10) * 45.0}}
		for k in model_extra:
			m[k] = model_extra[k]
		models.append(m)
	var stats := {"move": 6, "toughness": t, "save": sv, "wounds": w, "leadership": 6, "objective_control": 1}
	for k in extra_stats:
		stats[k] = extra_stats[k]
	return {"id": id, "owner": 2, "flags": flags, "models": models,
		"meta": {"name": id, "keywords": kws, "stats": stats, "abilities": [], "weapons": []}}

func _targets() -> Dictionary:
	var t := {
		"T_HORDE": _mk("T_HORDE", 20, 4, 6, 1, ["INFANTRY"]),
		"T_MARINES": _mk("T_MARINES", 5, 4, 3, 2, ["INFANTRY", "IMPERIUM"]),
		"T_ELITE": _mk("T_ELITE", 3, 6, 2, 3, ["INFANTRY"], {"invuln": 4}),
		"T_FNP": _mk("T_FNP", 10, 5, 5, 1, ["Infantry"], {"fnp": 5}),
		"T_WALKER": _mk("T_WALKER", 1, 9, 3, 12, ["VEHICLE", "WALKER"], {}, {},
			{"base_type": "oval", "base_mm": 90, "base_dimensions": {"length": 90, "width": 52}, "rotation": 0.7}),
		"T_HULL": _mk("T_HULL", 1, 12, 2, 16, ["VEHICLE", "MONSTER"], {}, {},
			{"base_type": "rectangular", "base_mm": 100, "base_dimensions": {"length": 120.0, "width": 92.0}, "rotation": 1.3}),
		"T_BIG": _mk("T_BIG", 1, 8, 2, 9, ["CHARACTER"], {"invuln": "5"}),
		"T_FLAGS": _mk("T_FLAGS", 6, 4, 4, 1, ["INFANTRY"], {}, {"in_cover": true, "effect_invuln": 5, "effect_fnp": 6}),
		"T_DAMAGED": _mk("T_DAMAGED", 10, 4, 5, 1, ["INFANTRY", "ORKS"]),
		"T_STRINV": _mk("T_STRINV", 2, 5, 4, 4, ["MOUNTED"], {}, {}, {"invuln": "4"}),
	}
	for i in 7:
		t["T_DAMAGED"]["models"][i]["alive"] = false
	t["T_STRINV"]["models"][0]["alive"] = false
	t["T_STRINV"]["models"][1]["invuln"] = 0
	return t

func _shift(t: Dictionary, dy: float) -> Dictionary:
	var u: Dictionary = t.duplicate(true)
	for m in u.models:
		m.position = {"x": float(m.position.x), "y": float(m.position.y) + dy}
	return u

func _shooter_record(uid: String, u: Dictionary, targets: Dictionary, board_extra: Dictionary) -> Dictionary:
	var weapons: Array = u.get("meta", {}).get("weapons", [])
	var per_w := []
	for w in weapons:
		per_w.append({"carriers": AIDM._weapon_carrier_count(u, w), "role": AIDM._classify_weapon_role(w)})
	var results := {}
	var count := 0
	for tid in targets:
		var rows := []
		for gap in GAPS_PX:
			var t := _shift(targets[tid], gap)
			var snap := {"units": {uid: u, tid: t}, "meta": {"battle_round": 2}, "board": board_extra}
			var est := []
			var eff := []
			for w in weapons:
				est.append(AIDM._estimate_weapon_damage(w, t, snap, u))
				eff.append(AIDM._calculate_efficiency_multiplier(w, t))
				count += 1
			rows.append({"dist": AIDM._get_closest_model_distance_inches(u, t), "est": est, "eff": eff,
				"melee": AIDM._estimate_melee_damage(u, t, snap)})
		results[tid] = rows
	return {"rec": {"unit_id": uid, "weapons": per_w, "results": results}, "count": count}

# --------------------------------------------------------------- terrain --
func _terrain_cases(targets: Dictionary) -> Array:
	var shooter := _mk("S_T", 5, 4, 3, 2, ["INFANTRY"])
	shooter.owner = 1
	shooter.meta.weapons = [
		{"name": "Rifle", "type": "Ranged", "range": "30", "attacks": "2", "ballistic_skill": "3", "strength": "4", "ap": "-1", "damage": "1", "special_rules": "rapid fire 1"},
		{"name": "Ignorer", "type": "Ranged", "range": "36", "attacks": "D6", "ballistic_skill": "4", "strength": "5", "ap": "0", "damage": "2", "special_rules": "Ignores Cover"},
	]
	for m in shooter.models:
		m.position = {"x": float(m.position.x), "y": float(m.position.y) - 60.0}
	var features := [
		[{"type": "ruins", "polygon": [{"x": 900.0, "y": 1200.0}, {"x": 1500.0, "y": 1200.0}, {"x": 1500.0, "y": 1260.0}, {"x": 900.0, "y": 1260.0}]}],
		[{"type": "woods", "polygon": [{"x": 950.0, "y": 1400.0}, {"x": 1200.0, "y": 1400.0}, {"x": 1200.0, "y": 1600.0}, {"x": 950.0, "y": 1600.0}]}],
		[{"type": "crater", "polygon": [{"x": 0.0, "y": 0.0}, {"x": 10.0, "y": 0.0}]},
		 {"type": "obstacle", "polygon": PackedVector2Array([Vector2(990, 1100), Vector2(1400, 1100), Vector2(1400, 1130), Vector2(990, 1130)])}],
		[{"type": "barricade", "polygon": [{"x": 1000.0, "y": 990.0}, {"x": 1100.0, "y": 990.0}, {"x": 1100.0, "y": 1010.0}, {"x": 1000.0, "y": 1010.0}]}],
	]
	var out := []
	for fi in features.size():
		for tid in ["T_HORDE", "T_MARINES", "T_WALKER", "T_DAMAGED"]:
			for gap in [400.0, 520.0]:
				var t := _shift(targets[tid], gap)
				var snap := {"units": {"S_T": shooter, tid: t}, "board": {"terrain_features": features[fi]}}
				var est := []
				for w in shooter.meta.weapons:
					est.append(AIDM._estimate_weapon_damage(w, t, snap, shooter))
				out.append({"features": features[fi], "target": tid, "dy": gap,
					"cover": AIDM._target_has_benefit_of_cover(t, shooter, snap), "est": est})
	return [{"shooter": shooter, "cases": out}]

func _leader_case(targets: Dictionary) -> Dictionary:
	var body := _mk("S_BODY", 5, 5, 4, 2, ["INFANTRY"])
	body.owner = 1
	body.meta.weapons = [{"name": "Kustom shoota", "type": "Ranged", "range": "18", "attacks": "4", "ballistic_skill": "5", "strength": "4", "ap": "0", "damage": "1", "special_rules": ""}]
	body["attachment_data"] = {"attached_characters": ["S_LEADER"]}
	var leader := _mk("S_LEADER", 1, 5, 4, 5, ["CHARACTER", "INFANTRY"])
	leader.meta.abilities = [{"name": "Flashiest Gitz", "type": "Datasheet", "description": "Re-roll ranged Hit rolls"}]
	leader["attached_to"] = "S_BODY"
	for m in body.models + leader.models:
		m.position = {"x": float(m.position.x), "y": float(m.position.y) - 60.0}
	var rows := []
	for tid in targets:
		var t := _shift(targets[tid], 200.0)
		var snap := {"units": {"S_BODY": body, "S_LEADER": leader, tid: t}}
		rows.append({"target": tid, "est": AIDM._estimate_weapon_damage(body.meta.weapons[0], t, snap, body)})
	return {"body": body, "leader": leader, "rows": rows}

func _override_cases(armies: Array, targets: Dictionary) -> Dictionary:
	var cfg := {"EFFICIENCY_PERFECT_MATCH": 2.0, "EFFICIENCY_POOR_MATCH": 0.25, "ANTI_TANK_STRENGTH_THRESHOLD": 6.9,
		"ANTI_INFANTRY_STRENGTH_CAP": 3, "MELEE_KEYWORD_MODIFIERS": 0.0, "MELEE_WOUND_OVERFLOW_CAP": 0.0,
		"DAMAGE_WASTE_PENALTY_HEAVY": 0.9, "ANTI_KEYWORD_BONUS": 3.0}
	AIDM._config_overrides = cfg.duplicate(true)
	var rows := []
	for ai in [0, 1, 6]:
		if ai >= armies.size():
			continue
		var army: Dictionary = armies[ai]
		for uid in army.units:
			var u: Dictionary = army.units[uid]
			for tid in targets:
				var t := _shift(targets[tid], 20.0)
				var snap := {"units": {uid: u, tid: t}}
				AIDM.take_param_reads()
				var est := []
				for w in u.meta.get("weapons", []):
					est.append(AIDM._estimate_weapon_damage(w, t, snap, u))
				var melee: float = AIDM._estimate_melee_damage(u, t, snap)
				rows.append({"army": army.name, "unit_id": uid, "target": tid, "est": est, "melee": melee,
					"reads": AIDM.take_param_reads()})
	AIDM._config_overrides = {}
	return {"config": cfg, "rows": rows}

# -------------------------------------------- tests/test_ai_combat_math_property.gd --
const P_ATTACKER_POS := Vector2(1000.0, 1000.0)

func _p_defender_grid() -> Array:
	var w := 120
	return [
		{"label": "T4 Sv6+ W%d (soft)" % w,      "t": 4,  "sv": 6, "w": w, "inv": 0, "models": 1, "kw": ["INFANTRY"]},
		{"label": "T4 Sv3+ W%d (armoured)" % w,  "t": 4,  "sv": 3, "w": w, "inv": 0, "models": 1, "kw": ["INFANTRY"]},
		{"label": "T6 Sv2+ W%d 4++ (elite)" % w, "t": 6,  "sv": 2, "w": w, "inv": 4, "models": 1, "kw": ["INFANTRY"]},
		{"label": "T9 Sv3+ W%d (walker)" % w,    "t": 9,  "sv": 3, "w": w, "inv": 0, "models": 1, "kw": ["VEHICLE"]},
		{"label": "T12 Sv2+ W%d (hull)" % w,     "t": 12, "sv": 2, "w": w, "inv": 0, "models": 1, "kw": ["VEHICLE", "MONSTER"]},
	]

func _p_make_unit(uid: String, owner: int, d: Dictionary, weapons: Array, at: Vector2) -> Dictionary:
	var models := []
	for i in range(int(d.get("models", 1))):
		models.append({"id": "m%d" % i, "alive": true, "wounds": int(d.get("w", 1)), "current_wounds": int(d.get("w", 1)),
			"base_mm": 32, "position": {"x": at.x + float(i) * 40.0, "y": at.y}})
	var stats := {"move": 6, "toughness": int(d.get("t", 4)), "save": int(d.get("sv", 4)),
		"wounds": int(d.get("w", 1)), "leadership": 6, "objective_control": 1}
	if int(d.get("inv", 0)) > 0:
		stats["invuln"] = int(d.get("inv", 0))
	return {"id": uid, "squad_id": uid, "owner": owner, "status": "DEPLOYED",
		"meta": {"name": uid, "keywords": d.get("kw", ["INFANTRY"]), "stats": stats, "points": 100, "weapons": weapons, "abilities": []},
		"models": models, "flags": {}}

func _property() -> Dictionary:
	var P = load("res://tests/test_ai_combat_math_property.gd")
	var probe = P.new()
	var corpus: Array = probe._collect_weapons()
	var grid := _p_defender_grid()
	var rows := []
	for entry in corpus:
		var weapon: Dictionary = entry.weapon
		var melee: bool = str(weapon.get("type", "")).to_lower() == "melee"
		var preds := []
		for d in grid:
			var sep: float = 1.0 if melee else 4.0
			var target := _p_make_unit("U_DEF", 2, d, [], P_ATTACKER_POS + Vector2(sep * 40.0, 0.0))
			var shooter := _p_make_unit("U_ATT", 1, {"t": 4, "sv": 3, "w": 3, "models": 1}, [weapon], P_ATTACKER_POS)
			var snapshot := {"units": {"U_ATT": shooter, "U_DEF": target}, "meta": {"battle_round": 1}, "board": {"terrain_features": []}}
			var predicted: float
			if melee:
				predicted = AIDM._estimate_melee_damage(shooter, target, snapshot)
			else:
				predicted = AIDM._estimate_weapon_damage(weapon, target, snapshot, shooter)
				var eff: float = AIDM._calculate_efficiency_multiplier(weapon, target)
				if eff > 0.0:
					predicted /= eff
			preds.append(predicted)
		rows.append({"sig": entry.sig, "source": entry.source, "weapon": weapon, "predicted": preds})
	probe.free()
	return {"fast_tier": P.FAST_TIER, "tolerance": P.TOLERANCE, "defenders": grid, "rows": rows}
