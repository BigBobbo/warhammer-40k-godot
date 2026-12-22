extends SceneTree

# Parity oracle for checklist items 2.4 (allocation / damage chain) and 2.5
# (damage half: Deadly Demise, transport destruction), for what the 11e attack
# goldens (export_attack_goldens_11e.gd) do not cover. Edition 11.
#
# Sections (every RNG is the recording RNGService of attack_golden_rng.gd,
# seeded directly: RNGService.new(seed); `rng.calls` lists every draw):
#   armies        the units of every army in 40k/armies (player 2 copy),
#                 referenced by the sections below as {army, unit_id}
#   casualty_preference
#                 every multi-model unit of every army on two layouts (enemy
#                 near / far, one objective, one wounded model):
#                 CasualtyPreference.compute_preferred_targets and
#                 group_order_for(Allocation.build_groups(unit), preferred)
#   fnp           every unit: get_unit_fnp, get_unit_fnp_vs (4 kinds),
#                 get_model_fnp per model, get_unit_half_damage; plus
#                 synthetic flag / profile variants
#   dd_values     every unit: UnitAbilityManager.has_deadly_demise / get_deadly_demise_value
#   mortal_wounds apply_mortal_wounds (pool) and apply_mortal_wounds_to_unit
#                 (06.02) on synthetic units, ai / human defender
#   hazardous     resolve_hazardous_check on synthetic attackers
#   batch         resolve_allocation_batch_11e: attached units, orders,
#                 [PRECISION] picks, devastating wounds, melta, half damage,
#                 -1 D, effect invuln, per-model FNP, variable damage,
#                 forced rolls + preferred targets, ai / human
#   deadly_demise resolve_deadly_demise: radius, D3/D6/fixed values, FNP,
#                 several units in range, CAREEN!
#   transport_destruction
#                 resolve_transport_destruction: passengers, hazard rolls,
#                 18.05 placement (blockers, enemy engagement range, board edge)
# Every case records its input board, the result, the board after the call
# (Godot mutates the passed board in place) and the RNG record.
#
# Usage (from a clean 40k/ tree):
#   godot --headless --path 40k -s tools/parity/export_allocation_damage_goldens.gd -- \
#       --out=/abs/godot-allocation-damage-goldens.json --require-clean
# then gzip -9 -n into web/packages/engine/test/fixtures/.

const Lib = preload("res://tools/parity/data_goldens_lib.gd")
const FORMAT := "w40k-allocation-damage-goldens"
const SEEDS := [11, 22, 33]

var _out_path := ""
var _require_clean := false
var _frames := 0
var _done := false
var _rules = null
var _LoggingRNG = null
var _gs = null
var _uam = null

func _initialize() -> void:
	for a in OS.get_cmdline_user_args():
		var s := str(a)
		if s.begins_with("--out="):
			_out_path = s.split("=", true, 1)[1]
		elif s == "--require-clean":
			_require_clean = true
	if _out_path == "":
		_out_path = "user://parity/godot-allocation-damage-goldens.json"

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
	if _require_clean and Lib.is_dirty():
		push_error("[AllocDamageGoldens] 40k/ has local changes; refusing (--require-clean)")
		return 3
	_rules = root.get_node_or_null("RulesEngine")
	_gs = root.get_node_or_null("GameState")
	_uam = root.get_node_or_null("UnitAbilityManager")
	var alm = root.get_node_or_null("ArmyListManager")
	if _rules == null or _gs == null or alm == null or _uam == null:
		push_error("[AllocDamageGoldens] autoloads missing")
		return 2
	if _rules.RNGService.test_mode_seed != -1:
		push_error("[AllocDamageGoldens] RNGService.test_mode_seed is set")
		return 2
	_LoggingRNG = load("res://tools/parity/attack_golden_rng.gd")
	GameConstants.edition = 11
	var tm = root.get_node_or_null("TerrainManager")
	if tm != null:
		tm.terrain_features = []
	var ss = root.get_node_or_null("SettingsService")
	if ss != null:
		ss.auto_allocate_wounds = false
	_set_ai(false)
	var saved_state: Dictionary = _gs.state.duplicate(true)

	var names: Array = []
	var dir := DirAccess.open("res://armies")
	for f in dir.get_files():
		if f.ends_with(".json"):
			names.append(f.get_basename())
	names.sort()
	var armies := {}
	for name in names:
		var st: Dictionary = saved_state.duplicate(true)
		st["units"] = {}
		st["factions"] = {}
		_gs.state = st
		var a2 = alm.load_army_list(name, 2)
		alm.apply_army_to_game_state(a2, 2)
		armies[name] = _gs.state.get("units", {}).duplicate(true)
	_gs.state = saved_state

	var out := {
		"header": Lib.header("allocation_damage", {"format": FORMAT, "seeds": SEEDS}),
		"armies": armies,
		"casualty_preference": _casualty_preference(armies),
		"fnp": _fnp(armies),
		"dd_values": _dd_values(armies),
		"mortal_wounds": _mortal_wounds(),
		"hazardous": _hazardous(),
		"batch": _batch(),
		"deadly_demise": _deadly_demise(),
		"transport_destruction": _transport_destruction(),
	}
	_gs.state = saved_state
	_set_ai(false)
	var text := Lib.to_json(out)
	if not Lib.write_text(_out_path, text):
		return 1
	print("[AllocDamageGoldens] wrote %s (%d bytes)" % [_out_path, text.length()])
	return 0

# -- helpers ---------------------------------------------------------------------

func _set_ai(on: bool) -> void:
	var ai = root.get_node_or_null("AIPlayer")
	if ai != null:
		ai.enabled = on
		ai.ai_players = {1: true, 2: true} if on else {}

func _rng_record(rng, seed: int) -> Dictionary:
	var fresh := RandomNumberGenerator.new()
	fresh.seed = seed
	for c in rng.calls:
		match str(c[0]):
			"roll_d6":
				for i in int(c[1]):
					fresh.randi_range(1, 6)
			"randi_range":
				fresh.randi_range(int(c[1]), int(c[2]))
			"randi":
				fresh.randi()
			"randf":
				fresh.randf()
			"randf_range":
				fresh.randf_range(float(c[1]), float(c[2]))
	return {"seed": seed, "calls": rng.calls, "final_state": str(rng.rng.state), "log_complete": fresh.state == rng.rng.state}

func _model(id: String, x: float, y: float, extra: Dictionary = {}) -> Dictionary:
	var m := {"id": id, "alive": true, "wounds": 1, "current_wounds": 1, "base_mm": 32, "base_type": "circular",
		"position": {"x": x, "y": y}}
	for k in extra:
		m[k] = extra[k]
	return m

func _unit(id: String, owner: int, stats: Dictionary, models: Array, extra: Dictionary = {}) -> Dictionary:
	var u := {"id": id, "owner": owner, "flags": {}, "status": 2,
		"meta": {"name": id, "keywords": ["INFANTRY"], "stats": stats}, "models": models}
	for k in extra:
		u[k] = extra[k]
	return u

func _line(prefix: String, n: int, x0: float, y0: float, w: int, extra: Dictionary = {}) -> Array:
	var ms := []
	for i in range(n):
		var e := extra.duplicate(true)
		e["wounds"] = w
		e["current_wounds"] = w
		ms.append(_model("%s%d" % [prefix, i], x0 + float(i % 5) * 45.0, y0 + float(i / 5) * 45.0, e))
	return ms

# -- casualty preference -----------------------------------------------------

func _casualty_preference(armies: Dictionary) -> Array:
	var cases := []
	for army in armies:
		var units: Dictionary = armies[army]
		for uid in units:
			var u: Dictionary = units[uid].duplicate(true)
			var models: Array = u.get("models", [])
			if models.size() < 2:
				continue
			for layout in ["near", "far"]:
				var unit: Dictionary = u.duplicate(true)
				var ms: Array = unit.models
				for i in range(ms.size()):
					ms[i]["position"] = {"x": 600.0 + float(i % 5) * 45.0, "y": 600.0 + float(i / 5) * 45.0}
				var w := int(ms[0].get("wounds", unit.get("meta", {}).get("stats", {}).get("wounds", 1)))
				if w > 1 and layout == "near":
					ms[ms.size() - 1]["current_wounds"] = w - 1
				var ex := 1100.0 if layout == "near" else 1700.0
				var enemy := _unit("U_ENEMY", 1, {"toughness": 4, "save": 3, "wounds": 2, "objective_control": 2},
					[_model("e0", ex, 640.0), _model("e1", ex, 700.0)])
				var state := {"units": {uid: unit, "U_ENEMY": enemy}, "board": {"objectives": [
					{"id": "obj_a", "position": {"x": 640.0, "y": 560.0}, "radius_mm": 40.0}]}, "meta": {}}
				var pref: Array = CasualtyPreference.compute_preferred_targets(unit, state, {"defender_player": 2})
				var gorder: Array = CasualtyPreference.group_order_for(Allocation.build_groups(unit), pref)
				cases.append({"army": army, "unit_id": uid, "layout": layout, "state": state,
					"preferred": pref, "group_order": gorder, "groups": Allocation.build_groups(unit)})
	return cases

# -- FNP ---------------------------------------------------------------------

func _fnp_row(unit: Dictionary) -> Dictionary:
	var per_model := []
	for m in unit.get("models", []):
		per_model.append([_rules.get_model_fnp(unit, m), _rules.get_model_fnp_vs(unit, m, true, false), _rules.get_model_fnp_vs(unit, m, false, true)])
	return {
		"unit_fnp": _rules.get_unit_fnp(unit),
		"vs": [_rules.get_unit_fnp_vs(unit, false, false), _rules.get_unit_fnp_vs(unit, true, false),
			_rules.get_unit_fnp_vs(unit, false, true), _rules.get_unit_fnp_vs(unit, true, true)],
		"per_model": per_model,
		"half_damage": _rules.get_unit_half_damage(unit),
	}

func _fnp(armies: Dictionary) -> Dictionary:
	var rows := []
	for army in armies:
		for uid in armies[army]:
			var r := _fnp_row(armies[army][uid])
			r["army"] = army
			r["unit_id"] = uid
			rows.append(r)
	var synth := []
	var variants := [
		{"meta": {"stats": {"fnp": 5}}},
		{"meta": {"stats": {"fnp": 6}, "abilities": ["Feel No Pain 5+"]}},
		{"meta": {"stats": {}, "abilities": [{"name": "Feel No Pain 4+"}, "Feel no pain 6+"]}},
		{"meta": {"stats": {"fnp": 5}}, "flags": {"effect_fnp": 4}},
		{"meta": {"stats": {}}, "flags": {"effect_fnp_psychic_mortal": 3}},
		{"meta": {"stats": {"fnp": 4}}, "flags": {"effect_fnp_psychic_mortal": 5}},
		{"meta": {"stats": {"half_damage": true}, "model_profiles": {"champ": {"stats_override": {"fnp": 5}}, "imm": {"stats_override": {"fnp": 0}}}},
			"flags": {"effect_fnp": 6}},
	]
	for v in variants:
		var unit: Dictionary = v.duplicate(true)
		unit["models"] = [{"id": "a", "alive": true}, {"id": "b", "alive": true, "model_type": "champ"}, {"id": "c", "alive": true, "model_type": "imm"}]
		synth.append({"unit": unit, "out": _fnp_row(unit)})
	var rolls := []
	for seed in SEEDS:
		for fv in [2, 4, 6]:
			var rng = _LoggingRNG.new(seed)
			var fr = _rules.roll_feel_no_pain(7, fv, rng)
			rolls.append({"seed": seed, "wounds": 7, "fnp": fv, "out": fr, "rng": _rng_record(rng, seed)})
	return {"units": rows, "synthetic": synth, "rolls": rolls}

func _dd_values(armies: Dictionary) -> Array:
	var rows := []
	var saved: Dictionary = _gs.state
	for army in armies:
		_gs.state = {"units": armies[army]}
		for uid in armies[army]:
			rows.append({"army": army, "unit_id": uid, "has": _uam.has_deadly_demise(uid), "value": _uam.get_deadly_demise_value(uid)})
	_gs.state = saved
	return rows

# -- mortal wounds -----------------------------------------------------------

func _mw_boards() -> Dictionary:
	var squad := _unit("U_T", 2, {"toughness": 4, "save": 3, "wounds": 2}, _line("t", 6, 600, 600, 2))
	squad.models[3]["current_wounds"] = 1
	var fnp_squad := _unit("U_T", 2, {"toughness": 4, "save": 3, "wounds": 1, "fnp": 5}, _line("t", 5, 600, 600, 1))
	var psy := _unit("U_T", 2, {"toughness": 4, "save": 3, "wounds": 3}, _line("t", 3, 600, 600, 3))
	psy["flags"] = {"effect_fnp_psychic_mortal": 4}
	var chars := _unit("U_T", 2, {"toughness": 4, "save": 3, "wounds": 2}, _line("t", 3, 600, 600, 2))
	chars.models[0]["is_character"] = true
	chars.models[0]["wounds"] = 5
	chars.models[0]["current_wounds"] = 5
	var enemy := _unit("U_E", 1, {"toughness": 4, "save": 3, "wounds": 1}, [_model("e0", 900, 600)])
	var out := {}
	for k in ["squad", "fnp_squad", "psy", "chars"]:
		var u: Dictionary = {"squad": squad, "fnp_squad": fnp_squad, "psy": psy, "chars": chars}[k]
		out[k] = {"units": {"U_T": u, "U_E": enemy}, "board": {"objectives": []}, "meta": {}}
	return out

func _mortal_wounds() -> Array:
	var cases := []
	var boards := _mw_boards()
	for bk in boards:
		for ctx in ["human", "ai"]:
			for mw in [1, 3, 7, 20]:
				for seed in SEEDS:
					for fn in ["apply_mortal_wounds", "apply_mortal_wounds_to_unit"]:
						_set_ai(ctx == "ai")
						var board: Dictionary = boards[bk].duplicate(true)
						var board_in: Dictionary = board.duplicate(true)
						var rng = _LoggingRNG.new(seed)
						var res: Dictionary
						if fn == "apply_mortal_wounds":
							res = _rules.apply_mortal_wounds("U_T", mw, board, rng)
						else:
							res = _rules.apply_mortal_wounds_to_unit("U_T", mw, board, rng)
						_set_ai(false)
						cases.append({"fn": fn, "board_id": bk, "context": ctx, "mw": mw, "seed": seed,
							"input": board_in, "out": res, "board_after": board, "rng": _rng_record(rng, seed)})
	return cases

# -- hazardous ---------------------------------------------------------------

func _haz_boards() -> Dictionary:
	var gun := {"name": "Haz Gun", "type": "Ranged", "range": "24", "attacks": "1", "ballistic_skill": "3",
		"strength": "8", "ap": "-2", "damage": "2", "special_rules": "hazardous"}
	var blade := {"name": "Haz Blade", "type": "Melee", "range": "Melee", "attacks": "2", "weapon_skill": "3",
		"strength": "6", "ap": "-1", "damage": "1", "special_rules": ""}
	var inf := _unit("U_A", 1, {"toughness": 4, "save": 3, "wounds": 2}, _line("a", 5, 200, 200, 2), {})
	inf.meta["weapons"] = [gun, blade]
	inf.models[2]["weapons"] = ["Haz Gun"]
	inf.models[4]["weapons"] = ["Haz Gun"]
	inf.models[4]["current_wounds"] = 1
	var veh := _unit("U_A", 1, {"toughness": 10, "save": 3, "wounds": 12}, [_model("v0", 200, 200, {"wounds": 12, "current_wounds": 12, "base_mm": 100})])
	veh.meta["keywords"] = ["VEHICLE"]
	veh.meta["weapons"] = [gun]
	var chr := _unit("U_A", 1, {"toughness": 4, "save": 3, "wounds": 4, "fnp": 5}, _line("a", 3, 200, 200, 2))
	chr.meta["weapons"] = [gun]
	chr.models[0]["keywords"] = ["CHARACTER"]
	chr.models[0]["weapons"] = ["Haz Gun"]
	var granted := _unit("U_A", 1, {"toughness": 4, "save": 3, "wounds": 1}, _line("a", 4, 200, 200, 1))
	granted.meta["weapons"] = [blade]
	granted["flags"] = {"effect_grant_hazardous_melee": true}
	var out := {}
	for k in ["inf", "veh", "chr", "granted"]:
		out[k] = {"units": {"U_A": {"inf": inf, "veh": veh, "chr": chr, "granted": granted}[k]}, "meta": {}}
	return out

func _hazardous() -> Array:
	var cases := []
	var boards := _haz_boards()
	var seeds := []
	for s in range(1, 25):
		seeds.append(s)
	for bk in boards:
		var weapon := "Haz Blade" if bk == "granted" else "Haz Gun"
		for fired in [1, 3, 5]:
			for seed in seeds:
				var board: Dictionary = boards[bk].duplicate(true)
				var board_in: Dictionary = board.duplicate(true)
				var rng = _LoggingRNG.new(seed)
				var res = _rules.resolve_hazardous_check("U_A", weapon, fired, board, rng)
				cases.append({"board_id": bk, "weapon": weapon, "fired": fired, "seed": seed, "input": board_in,
					"out": res, "board_after": board, "rng": _rng_record(rng, seed)})
	return cases

# -- allocation batches -------------------------------------------------------

func _batch_board(kind: String) -> Dictionary:
	var shooter := _unit("U_SHOOTER", 1, {"toughness": 4, "save": 3, "wounds": 2}, _line("s", 3, 200, 600, 2))
	var units := {"U_SHOOTER": shooter}
	if kind == "attached":
		var guard := _unit("U_GUARD", 2, {"toughness": 4, "save": 3, "wounds": 2}, _line("g", 5, 700, 600, 2),
			{"attachment_data": {"attached_characters": ["U_LEADER"]}})
		var leader := _unit("U_LEADER", 2, {"toughness": 4, "save": 2, "wounds": 5, "invuln": 4},
			[_model("L", 700, 690, {"wounds": 5, "current_wounds": 5})], {"attached_to": "U_GUARD"})
		leader.meta["keywords"] = ["INFANTRY", "CHARACTER"]
		units["U_GUARD"] = guard
		units["U_LEADER"] = leader
	elif kind == "mixed":
		var ms := _line("m", 6, 700, 600, 1)
		ms[4]["model_type"] = "champ"
		ms[4]["wounds"] = 2
		ms[4]["current_wounds"] = 2
		ms[5]["save"] = 2
		ms[1]["current_wounds"] = 1
		var mixed := _unit("U_GUARD", 2, {"toughness": 4, "save": 4, "wounds": 1}, ms)
		mixed.meta["model_profiles"] = {"champ": {"label": "Champion", "stats_override": {"fnp": 5}}}
		units["U_GUARD"] = mixed
	else:
		var big := _unit("U_GUARD", 2, {"toughness": 8, "save": 3, "wounds": 8, "fnp": 6}, _line("b", 3, 700, 600, 8))
		big.models[0]["current_wounds"] = 5
		units["U_GUARD"] = big
	return {"units": units, "board": {"objectives": []}, "meta": {}}

func _sd(wounds: int, extra: Dictionary = {}) -> Dictionary:
	var sd := {"target_unit_id": "U_GUARD", "target_unit_name": "Guard", "shooter_unit_id": "U_SHOOTER",
		"weapon_name": "Gun", "wounds_to_save": wounds, "total_wounds": wounds, "ap": -1, "damage": 1,
		"damage_raw": "1", "base_save": 3, "is_psychic": false, "has_devastating_wounds": false,
		"devastating_wounds": 0, "melta_bonus": 0}
	for k in extra:
		sd[k] = extra[k]
	return sd

func _batch() -> Array:
	var cases := []
	var specs := [
		{"id": "attached_default", "board": "attached", "sd": _sd(9)},
		{"id": "attached_d2_ap3", "board": "attached", "sd": _sd(8, {"ap": -3, "damage": 2, "damage_raw": "2"})},
		{"id": "attached_precision_auto", "board": "attached", "sd": _sd(4, {"has_precision": true})},
		{"id": "attached_precision_choice", "board": "attached", "sd": _sd(4, {"has_precision": true, "precision_group_choice": "char_5"})},
		{"id": "attached_precision_bad_choice", "board": "attached", "sd": _sd(4, {"has_precision": true, "precision_group_choice": "grp_2_3_0"})},
		{"id": "attached_devastating", "board": "attached", "sd": _sd(3, {"has_devastating_wounds": true, "devastating_wounds": 4, "damage_raw": "D3"})},
		{"id": "attached_invalid_order", "board": "attached", "sd": _sd(6), "order": ["char_5", "grp_2_3_0"]},
		{"id": "attached_forced_pref", "board": "attached", "sd": _sd(6), "opts": {"forced_save_rolls": [1, 2, 3, 1, 6, 5], "preferred_targets": [4, 2, 0]}},
		{"id": "mixed_default", "board": "mixed", "sd": _sd(8, {"ap": -2})},
		{"id": "mixed_order", "board": "mixed", "sd": _sd(8, {"ap": 0, "damage_raw": "D6+1"}), "order": ["grp_1_4_0", "grp_1_2_0", "grp_2_4_0"]},
		{"id": "mixed_psychic", "board": "mixed", "sd": _sd(6, {"is_psychic": true, "damage_raw": "2"})},
		{"id": "big_melta", "board": "big", "sd": _sd(6, {"ap": -4, "damage_raw": "D6", "melta_bonus": 2, "melta_models_in_half_range": 1, "melta_total_models": 3})},
		{"id": "big_melee_plus_d", "board": "big", "sd": _sd(5, {"ap": -2, "damage_raw": "D3+1", "is_melee": true, "da_bigger_damage_bonus": 1})},
		{"id": "big_half_minus", "board": "big", "sd": _sd(6, {"ap": -3, "damage_raw": "D6"}), "flags": {"effect_minus_damage": 1}, "half": true},
		{"id": "big_effect_invuln", "board": "big", "sd": _sd(6, {"ap": -4, "damage_raw": "3"}), "flags": {"effect_invuln": 4, "save_modifier": 1}},
	]
	for spec in specs:
		for ctx in ["human", "ai"]:
			for seed in SEEDS:
				var board := _batch_board(str(spec.board))
				if spec.has("flags"):
					for fk in spec.flags:
						board.units.U_GUARD.flags[fk] = spec.flags[fk]
				if spec.get("half", false):
					board.units.U_GUARD.meta.stats["half_damage"] = true
				var board_in: Dictionary = board.duplicate(true)
				var opts: Dictionary = spec.get("opts", {}).duplicate(true)
				_set_ai(ctx == "ai")
				if ctx == "ai" and not opts.has("preferred_targets"):
					var virtual = _rules._build_attached_allocation_unit_11e("U_GUARD", board).unit
					opts["preferred_targets"] = CasualtyPreference.compute_preferred_targets(virtual, board, {"defender_player": 2})
				var rng = _LoggingRNG.new(seed)
				var res = _rules.resolve_allocation_batch_11e(spec.sd.duplicate(true), spec.get("order", []), board, rng, opts)
				_set_ai(false)
				cases.append({"id": spec.id, "context": ctx, "seed": seed, "input": board_in, "save_data": spec.sd,
					"order": spec.get("order", []), "opts": opts, "out": res, "board_after": board, "rng": _rng_record(rng, seed)})
	return cases

# -- Deadly Demise -------------------------------------------------------------

func _dd_board(variant: String) -> Dictionary:
	var tank := _unit("U_TANK", 1, {"toughness": 10, "save": 3, "wounds": 12},
		[_model("tank0", 800, 800, {"wounds": 12, "current_wounds": 0, "alive": false, "base_type": "rectangular",
			"base_mm": 0, "base_dimensions": {"length": 110, "width": 70}, "rotation": 0.5})])
	tank.meta["keywords"] = ["VEHICLE"]
	tank.meta["abilities"] = ["Deadly Demise D6"]
	var near := _unit("U_NEAR", 2, {"toughness": 4, "save": 3, "wounds": 1}, _line("n", 5, 800, 940, 1))
	var edge := _unit("U_EDGE", 2, {"toughness": 4, "save": 3, "wounds": 2, "fnp": 5}, _line("x", 3, 1060, 800, 2))
	var far := _unit("U_FAR", 2, {"toughness": 4, "save": 3, "wounds": 1}, _line("f", 3, 1500, 800, 1))
	var friend := _unit("U_FRIEND", 1, {"toughness": 5, "save": 2, "wounds": 3}, _line("fr", 2, 700, 650, 3))
	var units := {"U_TANK": tank, "U_NEAR": near, "U_EDGE": edge, "U_FAR": far, "U_FRIEND": friend}
	if variant == "careen":
		tank["flags"] = {EffectPrimitivesData.FLAG_CAREEN_PENDING_MOVE: true, "careen_destination": {"x": 1200.0, "y": 800.0}}
	return {"units": units, "board": {"objectives": []}, "meta": {}}

func _deadly_demise() -> Array:
	var cases := []
	var seeds := []
	for s in range(1, 41):
		seeds.append(s)
	for variant in ["base", "careen"]:
		for dd in ["D6", "D3", "1", "3"]:
			for ctx in ["human", "ai"]:
				for seed in seeds:
					var board := _dd_board(variant)
					var probe = _rules.RNGService.new(seed)
					var trig: int = probe.roll_d6(1)[0]
					if trig != 6 and seed > 3:
						continue  # every triggering seed, plus three that do not trigger
					var board_in: Dictionary = board.duplicate(true)
					_set_ai(ctx == "ai")
					var rng = _LoggingRNG.new(seed)
					var res = _rules.resolve_deadly_demise("U_TANK", dd, board, rng)
					_set_ai(false)
					cases.append({"variant": variant, "dd": dd, "context": ctx, "seed": seed, "input": board_in,
						"out": res, "board_after": board, "rng": _rng_record(rng, seed)})
	return cases

# -- transport destruction ----------------------------------------------------

func _transport_board(variant: String) -> Dictionary:
	var tx := 800.0 if variant != "edge" else 60.0
	var rhino := _unit("U_RHINO", 1, {"toughness": 9, "save": 3, "wounds": 10},
		[_model("r0", tx, 800, {"wounds": 10, "current_wounds": 0, "alive": false, "base_type": "oval", "base_mm": 0,
			"base_dimensions": {"length": 120, "width": 70}, "rotation": 0.0})],
		{"transport_data": {"capacity": 12, "embarked_units": ["U_PASS"]}})
	rhino.meta["keywords"] = ["VEHICLE", "TRANSPORT"]
	var pass_models := _line("p", 10, 0, 0, 1)
	for m in pass_models:
		m["position"] = null
	var passengers := _unit("U_PASS", 1, {"toughness": 4, "save": 3, "wounds": 1}, pass_models, {"embarked_in": "U_RHINO"})
	var units := {"U_RHINO": rhino, "U_PASS": passengers}
	if variant == "two_units" or variant == "crowded":
		var p2 := _unit("U_PASS2", 1, {"toughness": 10, "save": 2, "wounds": 12}, [_model("q0", 0, 0, {"wounds": 12, "current_wounds": 12, "base_mm": 60, "position": null})],
			{"embarked_in": "U_RHINO"})
		p2.meta["keywords"] = ["MONSTER"]
		units["U_PASS2"] = p2
		rhino.transport_data.embarked_units = ["U_PASS", "U_PASS2"]
	if variant == "crowded":
		units["U_ENEMY"] = _unit("U_ENEMY", 2, {"toughness": 4, "save": 3, "wounds": 1}, _line("e", 10, 900, 700, 1))
		units["U_WALL"] = _unit("U_WALL", 1, {"toughness": 4, "save": 3, "wounds": 1}, _line("w", 10, 620, 860, 1))
	if variant == "fnp":
		passengers.meta.stats["fnp"] = 4
		passengers.models[0]["current_wounds"] = 1
	return {"units": units, "board": {"objectives": []}, "meta": {}}

func _transport_destruction() -> Array:
	var cases := []
	for variant in ["base", "edge", "two_units", "crowded", "fnp"]:
		for ctx in ["human", "ai"]:
			for seed in [11, 22, 33, 44, 55]:
				var board := _transport_board(variant)
				var board_in: Dictionary = board.duplicate(true)
				_set_ai(ctx == "ai")
				var rng = _LoggingRNG.new(seed)
				var res = _rules.resolve_transport_destruction("U_RHINO", board, rng)
				_set_ai(false)
				cases.append({"variant": variant, "context": ctx, "seed": seed, "input": board_in, "out": res,
					"board_after": board, "rng": _rng_record(rng, seed)})
	return cases
