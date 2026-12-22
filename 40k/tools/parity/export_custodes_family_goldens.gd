extends SceneTree

# Parity oracle for the Custodes codex families other than the stratagems
# (session Z4): CustodesAbilities (A), CustodesDetachments (D),
# CustodesEnhancements (E) and CustodesKatah (K), called DIRECTLY over real
# game states, recording what the TS ports (web/packages/engine/src/codex/
# custodes/{abilities,detachments,enhancements,katah}.ts) must reproduce:
#
#   windows  every family's window_offers(p, window, ctx) for every generated
#            window ctx (non-empty only; the TS test checks the rest are
#            empty), then for each offer target / variant / secondary
#            (capped): the use (A.use / D.use_rule_offer / E.use_rule_offer /
#            K.use_katah) -> result, the RNG counter before / after and the
#            state delta (units' flags / models / meta, players' cp); and the
#            AI on the same offers (D.ai_decide, E.ai_decide, K.ai_pick,
#            A.ai_score per target)
#   units    the side-effect-free per-unit queries of the four families
#            (UNIT_Q) for every unit
#   pairs    the attacker x target queries (PAIR_Q) for every unit x its 3
#            nearest enemy units, ranged and melee
#   players  the per-player queries (PLAYER_Q)
#
# Samples: the given .w40ksave fixtures (--saves=) and phase events of the
# given replay bundles (every --stride-th event in Command..Fight), each in two
# variants: "base" (as recorded) and "rich" (pokes: every unit carries every
# Custodes datasheet ability, the enhancements round-robin, every player every
# Custodes detachment with a rotating primary), so every rule is reachable.
# The TS test rebuilds each state (diff replay, test/support/stratagem-goldens.ts
# walkBundle) and applies the same pokes.
#
# Usage (repo root; refuses a dirty 40k/ unless --allow-dirty); one run per
# source, merged with merge_custodes_stratagem_goldens.py --family:
#   godot --headless --path 40k -s tools/parity/export_custodes_family_goldens.gd -- \
#       --saves=$S/cus11e_c3_custodes_active.w40ksave,... --out=/tmp/f0.json
#   godot ... -- --bundles=$R/g11_cvc_take_and_hold_mirror_2_4011.json.gz --stride=7 --out=/tmp/f1.json
# --stride must be coprime with 6.
#
# Pure tooling: changes no game behaviour, writes nothing into res://.

const Lib = preload("res://tools/parity/data_goldens_lib.gd")
const FORMAT := "w40k-custodes-family-goldens"
const FORMAT_VERSION := 1
const TEST_SEED := 4343
const MAX_USES_PER_SAMPLE := 60
const MAX_TARGETS_PER_OFFER := 3

const SELF_WINDOWS := ["unit_selected_to_fight", "unit_selected_to_pile_in", "unit_selected_to_consolidate",
	"unit_selected_to_shoot", "unit_ended_advance_move", "unit_declares_charge", "unit_selected_to_ingress",
	"unit_destroyed", "unit_battle_shocked", "battle_shocked", "unit_ended_charge_move"]
const PLAIN_WINDOWS := ["command_phase_main", "movement_phase_start", "movement_phase_end", "fight_phase_start",
	"fight_phase_end", "enemy_has_fought", "charge_phase_start", "charge_phase_end", "phase_end", "cus11e_phase_start"]
const DETS := ["Guardians of the Throne", "Aquilan Shield", "Dread Host", "Emperor's Chosen", "Emissaries Imperatus",
	"Shadowkeepers", "Solar Watch", "Honoured Companions", "Auric Champions", "Lions of the Emperor",
	"Might of the Moritoi", "Grav-Assault Force", "Null Maiden Vigil"]
const KATAH_IDS := ["conservai", "calistus", "salvus", "dacatarai", "kaptaris", "rendax"]

# [key, family, fn, arg ("u" unit dict / "id" unit id), extra args]
const UNIT_Q := [
	["A.unit_toughness", "A", "unit_toughness", "id", []],
	["A.captain_general_source", "A", "captain_general_source", "id", []],
	["A.made_ingress_this_turn", "A", "made_ingress_this_turn", "id", []],
	["A.defence_mods/r", "A", "defence_mods", "u", [false]],
	["A.defence_mods/m", "A", "defence_mods", "u", [true]],
	["A.defence_mods_now", "A", "defence_mods_now", "u", []],
	["A.incoming_wound_penalty/4v4", "A", "incoming_wound_penalty", "u", [4, 4]],
	["A.incoming_wound_penalty/8v4", "A", "incoming_wound_penalty", "u", [8, 4]],
	["A.incoming_wound_penalty_source/8v4", "A", "incoming_wound_penalty_source", "u", [8, 4]],
	["A.ignores_ld_modifiers", "A", "ignores_ld_modifiers", "id", []],
	["A.move_modifier", "A", "move_modifier", "u", []],
	["A.charge_reroll_source", "A", "charge_reroll_source", "u", []],
	["A.advance_reroll_source", "A", "advance_reroll_source", "u", []],
	["A.advance_allows_charge", "A", "advance_allows_charge", "u", []],
	["A.blocks_charge", "A", "blocks_charge", "u", []],
	["A.detection_range_bonus", "A", "detection_range_bonus", "u", []],
	["A.corner_the_quarry_source", "A", "corner_the_quarry_source", "id", []],
	["A.corner_the_quarry_hazard_modifier", "A", "corner_the_quarry_hazard_modifier", "id", []],
	["A.is_supreme_commander", "A", "is_supreme_commander", "u", []],
	["A.needs_mark", "A", "needs_mark", "id", []],
	["A.group", "A", "group", "id", []],
	["A.head_id", "A", "head_id", "id", []],
	["D.unit_detachment", "D", "unit_detachment", "u", []],
	["D.group_is_mv", "D", "group_is_mv", "u", []],
	["D.is_custodes", "D", "is_custodes", "u", []],
	["D.within_objective_range", "D", "within_objective_range", "u", []],
	["D.below_starting_strength", "D", "below_starting_strength", "u", []],
	["D.below_half_strength", "D", "below_half_strength", "u", []],
	["D.invuln_save/r", "D", "invuln_save", "u", [false]],
	["D.invuln_save/m", "D", "invuln_save", "u", [true]],
	["D.unit_fnp", "D", "unit_fnp", "u", []],
	["D.oc_bonus", "D", "oc_bonus", "u", []],
	["D.has_fights_first", "D", "has_fights_first", "u", []],
	["D.charge_reroll_source", "D", "charge_reroll_source", "u", []],
	["D.fall_back_allows_charge", "D", "fall_back_allows_charge", "u", []],
	["D.fall_back_allows_shoot", "D", "fall_back_allows_shoot", "u", []],
	["D.advance_allows_charge", "D", "advance_allows_charge", "u", []],
	["D.move_bonus_inches", "D", "move_bonus_inches", "u", []],
	["D.advance_roll_bonus", "D", "advance_roll_bonus", "u", []],
	["D.charge_roll_bonus", "D", "charge_roll_bonus", "u", []],
	["D.fight_move_cap/3", "D", "fight_move_cap", "id", [3.0]],
	["D.move_keeps_action_eligibility", "D", "move_keeps_action_eligibility", "u", []],
	["D.can_ingress_first_round", "D", "can_ingress_first_round", "u", []],
	["D.blocks_snap_shooting", "D", "blocks_snap_shooting", "u", []],
	["D.any_consolidation_mode", "D", "any_consolidation_mode", "id", []],
	["D.battle_shock_roll_modifier", "D", "battle_shock_roll_modifier", "id", []],
	["D.range_bonus_inches", "D", "range_bonus_inches", "u", []],
	["D.katah_active/conservai", "D", "katah_active", "u", ["conservai"]],
	["D.katah_active/salvus", "D", "katah_active", "u", ["salvus"]],
	["D.katah_active/rendax", "D", "katah_active", "u", ["rendax"]],
	["E.unit_enhancements", "E", "unit_enhancements", "u", []],
	["E.ranged_attacks_bonus", "E", "ranged_attacks_bonus", "u", []],
	["E.fnp", "E", "fnp", "u", []],
	["E.invuln_save", "E", "invuln_save", "u", [false]],
	["E.advance_roll_bonus", "E", "advance_roll_bonus", "u", []],
	["E.charge_roll_bonus", "E", "charge_roll_bonus", "u", []],
	["E.charge_reroll_source", "E", "charge_reroll_source", "u", []],
	["E.blocks_snap_shooting", "E", "blocks_snap_shooting", "u", []],
	["E.fall_back_allows_shoot", "E", "fall_back_allows_shoot", "u", []],
	["E.advance_allows_charge", "E", "advance_allows_charge", "u", []],
	["E.fight_move_cap/3", "E", "fight_move_cap", "id", [3.0]],
	["E.any_consolidation_mode", "E", "any_consolidation_mode", "id", []],
	["E.can_ingress_first_round", "E", "can_ingress_first_round", "u", []],
	["E.melee_profile_bonus", "E", "melee_profile_bonus", "u", []],
	["K.has_martial_katah", "K", "has_martial_katah", "u", []],
	["K.group_has_martial_katah", "K", "group_has_martial_katah", "id", []],
	["K.is_readied", "K", "is_readied", "id", []],
	["K.unit_dict_readied", "K", "unit_dict_readied", "u", []],
	["K.active_katahs", "K", "active_katahs", "u", []],
	["K.master_component", "K", "master_component", "id", []],
	["K.master_available", "K", "master_available", "id", []],
	["K.salvus_active", "K", "salvus_active", "u", []],
	["K.conservai_active", "K", "conservai_active", "u", []],
	["K.fnp_vs/-", "K", "fnp_vs", "u", [false, false]],
	["K.fnp_vs/psy", "K", "fnp_vs", "u", [true, false]],
	["K.fnp_vs/mw", "K", "fnp_vs", "u", [false, true]],
	["K.psychic_null_covers", "K", "psychic_null_covers", "u", []],
	["K.psychic_null_source", "K", "psychic_null_source", "u", []],
	["K.moves_through_all_models/NORMAL", "K", "moves_through_all_models", "u", ["NORMAL"]],
	["K.moves_through_all_models/FALL_BACK", "K", "moves_through_all_models", "u", ["FALL_BACK"]],
	["K.ready_diffs", "K", "ready_diffs", "id", []],
	["K.unready_diffs", "K", "unready_diffs", "id", []],
]

# [key, family, fn, args after (attacker, target) — "m" = is_melee placeholder]
const PAIR_Q := [
	["A.attack_mods", "A", "attack_mods", [{}, "m"]],
	["D.hit_effects", "D", "hit_effects", ["m"]],
	["D.wound_effects/5v4", "D", "wound_effects", ["m", 5, 4]],
	["D.melee_weapon_grants", "D", "melee_weapon_grants", []],
	["E.hit_effects", "E", "hit_effects", ["m"]],
	["E.wound_effects/5v4", "E", "wound_effects", ["m", 5, 4]],
	["E.melee_weapon_grants", "E", "melee_weapon_grants", []],
	["K.melee_hit_effects", "K", "melee_hit_effects", []],
	["K.rendax_lethal_hits", "K", "rendax_lethal_hits", []],
]

# [key, family, fn, extra args after player]
const PLAYER_Q := [
	["A.moment_shackle_spent", "A", "moment_shackle_spent", []],
	["A.pending_forced_ingress", "A", "pending_forced_ingress", []],
	["D.detachment_of", "D", "detachment_of", []],
	["D.detachments_of", "D", "detachments_of", []],
	["D.shield_host_of", "D", "shield_host_of", []],
	["D.favoured_katah", "D", "favoured_katah", []],
	["D.creeping_dread_units", "D", "creeping_dread_units", []],
	["E.ingress_exclusion_units", "E", "ingress_exclusion_units", []],
	["K.warlord_id", "K", "warlord_id", []],
	["K.player_detachment", "K", "player_detachment", []],
	["K.player_detachments", "K", "player_detachments", []],
	["K.favoured_katah", "K", "favoured_katah", []],
]

var _out_path := ""
var _bundles: PackedStringArray = []
var _saves: PackedStringArray = []
var _stride := 7
var _allow_dirty := false
var _frames := 0
var _done := false

var FAM := {}
var _gs
var _re
var _mm
var _uam
var _snap_mm: Dictionary = {}
var _snap_uam: Dictionary = {}
var _sample_ix := 0

func _initialize() -> void:
	for a in OS.get_cmdline_user_args():
		var s := str(a)
		if s.begins_with("--out="):
			_out_path = s.split("=", true, 1)[1]
		elif s.begins_with("--bundles="):
			_bundles = s.split("=", true, 1)[1].split(",", false)
		elif s.begins_with("--saves="):
			_saves = s.split("=", true, 1)[1].split(",", false)
		elif s.begins_with("--stride="):
			_stride = int(s.split("=", true, 1)[1])
		elif s == "--allow-dirty":
			_allow_dirty = true
	if _out_path == "":
		_out_path = "user://parity/godot-custodes-family-goldens.json"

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
	var commit := Lib.git_commit()
	if commit.ends_with("-dirty") and not _allow_dirty:
		push_error("[CusFamilyGoldens] 40k/ has local changes (%s); refusing (pass --allow-dirty to override)" % commit)
		return 3
	_gs = root.get_node("GameState")
	_re = root.get_node("RulesEngine")
	_mm = root.get_node("MissionManager")
	_uam = root.get_node("UnitAbilityManager")
	FAM = {"A": load("res://scripts/codex/custodes/CustodesAbilities.gd"), "D": load("res://scripts/codex/custodes/CustodesDetachments.gd"),
		"E": load("res://scripts/codex/custodes/CustodesEnhancements.gd"), "K": load("res://scripts/codex/custodes/CustodesKatah.gd")}
	GameConstants.edition = 11
	_re.RNGService.test_mode_seed = TEST_SEED
	_re.RNGService._test_seed_counter = 0
	var out := {
		"header": Lib.header("custodes_families", {"format": FORMAT, "format_version": FORMAT_VERSION}),
		"test_seed": TEST_SEED, "dets": DETS, "abilities": FAM.A.NAMES.values(), "enhancements": _enh_names(),
		"unit_q": UNIT_Q, "pair_q": PAIR_Q, "player_q": PLAYER_Q,
		"samples": [],
	}
	var t0 := Time.get_ticks_msec()
	for path in _bundles:
		var b = _read_gz_json(path)
		if not b is Dictionary:
			push_error("[CusFamilyGoldens] cannot read %s" % path)
			return 2
		var n := _bundle(b, path.get_file(), out.samples)
		print("[CusFamilyGoldens] %s: %d samples (%d ms)" % [path.get_file(), n, Time.get_ticks_msec() - t0])
	for path in _saves:
		var st: Dictionary = root.get_node("StateSerializer").deserialize_game_state(FileAccess.get_file_as_string(path))
		if st.is_empty():
			push_error("[CusFamilyGoldens] cannot deserialize %s" % path)
			return 2
		_gs.state = st
		var at := {"file": "save:" + path.get_file(), "actions": -1, "events": -1, "phase": int(st.meta.phase)}
		for variant in ["base", "rich"]:
			out.samples.append(_sample(at, variant))
		print("[CusFamilyGoldens] %s: 2 samples (%d ms)" % [path.get_file(), Time.get_ticks_msec() - t0])
	if not Lib.write_text(_out_path, Lib.to_json(out)):
		return 2
	print("[CusFamilyGoldens] wrote %s (%d samples)" % [_out_path, out.samples.size()])
	return 0

func _enh_names() -> Array:
	var out: Array = []
	for c in FAM.E.get_script_constant_map():
		var v = FAM.E.get_script_constant_map()[c]
		if v is String and c == c.to_upper() and not c.begins_with("RULE_") and not c.begins_with("F_") and not c.begins_with("WINDOW_") \
				and not c.ends_with("_PATH") and not c.ends_with("_IN") and v.find("/") < 0 and v.find("cus11e") < 0 and v != "":
			out.append(v)
	out.sort()
	return out

# ───────────────────────────────────────────────────── bundle replay ──

func _bundle(b: Dictionary, file: String, samples: Array) -> int:
	_gs.state = b.get("initial_snapshot", {}).duplicate(true)
	var actions: Array = b.get("actions", [])
	var events: Array = b.get("phase_events", [])
	var ai := 0
	var ei := 0
	var n := 0
	while true:
		if ei < events.size() and int(events[ei].get("after_action_index", -2)) == ai - 1:
			_gs.state = _apply(_gs.state, events[ei].get("state_diffs", []))
			ei += 1
			var ph := int(_gs.state.meta.phase)
			if ph >= 6 and ph <= 10 and (ei % _stride) == 0:
				var at := {"file": file, "actions": ai, "events": ei, "phase": ph}
				for variant in ["base", "rich"]:
					samples.append(_sample(at, variant))
					n += 1
			continue
		if ai >= actions.size():
			break
		var a: Dictionary = actions[ai]
		_gs.state = _apply(_gs.state, a.get("action", {}).get("_replay_diffs", []))
		_gs.state = _apply(_gs.state, a.get("unrecorded_diffs", []))
		ai += 1
	return n

func _apply(st: Dictionary, diffs) -> Dictionary:
	if not diffs is Array or diffs.is_empty():
		return st
	_gs.state = st
	_gs.apply_state_changes(diffs)
	return _gs.state

# ─────────────────────────────────────────────────────────── sample ──

func _load(st: Dictionary, pokes: Array) -> void:
	_gs.state = st.duplicate(true)
	if not pokes.is_empty():
		_gs.apply_state_changes(pokes.duplicate(true))
	_gs.load_from_snapshot(_gs.state.duplicate(true))
	_uam._once_per_battle_order = []
	_uam._gilded_champion_block = {}

func _pokes(variant: String, st: Dictionary) -> Array:
	var out: Array = []
	if variant != "rich":
		return out
	var enh: Array = _enh_names()
	var abil: Array = []
	for v in FAM.A.NAMES.values():
		abil.append(str(v))
	var ids: Array = st.get("units", {}).keys()
	ids.sort()
	var k := _sample_ix
	for uid in ids:
		var u: Dictionary = st.units[uid]
		var abs_now: Array = u.get("meta", {}).get("abilities", []).duplicate(true)
		for a in abil:
			abs_now.append(a)
		out.append({"op": "set", "path": "units.%s.meta.abilities" % uid, "value": abs_now})
		out.append({"op": "set", "path": "units.%s.meta.enhancements" % uid, "value": [enh[k % enh.size()]]})
		# Rule state the queries read from flags: ka'tahs readied / active, the
		# datasheet abilities' markers, move / shock flags.
		var fl: Dictionary = u.get("flags", {}).duplicate(true)
		if k % 2 == 0:
			fl["cus11e_readied"] = true
		fl[FAM.K.flag_for(KATAH_IDS[k % KATAH_IDS.size()])] = true
		match k % 5:
			0:
				fl[FAM.A.F_DROPSHIP] = true
			1:
				fl[FAM.A.F_NO_CHARGE] = true
			2:
				fl[FAM.A.F_DETECTED] = {"player": 3 - int(u.get("owner", 1))}
			3:
				fl[FAM.A.F_MOMENT_SHACKLE] = "invuln"
			4:
				fl[FAM.A.F_MOMENT_SHACKLE] = "attacks"
		if k % 3 == 0:
			fl["advanced"] = true
		elif k % 3 == 1:
			fl["fell_back"] = true
		if k % 4 == 2:
			fl["arrived_from_reserves"] = true
		if k % 7 == 3:
			fl["battle_shocked"] = true
		out.append({"op": "set", "path": "units.%s.flags" % uid, "value": fl})
		k += 1
	for p in [1, 2]:
		var prim: String = DETS[(_sample_ix + (p - 1) * 6) % DETS.size()]
		var all: Array = [prim]
		for d in DETS:
			if d != prim:
				all.append(d)
		out.append({"op": "set", "path": "factions.%d.detachment" % p, "value": prim})
		out.append({"op": "set", "path": "factions.%d.detachments" % p, "value": all})
	return out

func _sample(at: Dictionary, variant: String) -> Dictionary:
	_sample_ix += 1
	var saved: Dictionary = _gs.state.duplicate(true)
	var pokes := _pokes(variant, saved)
	_load(saved, pokes)
	_snap_mm = _mm.get_state_for_save() if _mm.has_method("get_state_for_save") else {}
	_snap_uam = _uam.get_state_for_save() if _uam.has_method("get_state_for_save") else {}
	var loaded: Dictionary = _gs.state.duplicate(true)
	var s := {"at": at, "variant": variant, "pokes": pokes, "units": {}, "pairs": [], "players": {}}
	for uid in _all_units():
		s.units[uid] = _unit_q(uid)
	for uid in _all_units():
		for eid in _nearest_enemies(uid, 3):
			for melee in [false, true]:
				s.pairs.append({"a": uid, "t": eid, "melee": melee, "r": _pair_q(uid, eid, melee)})
	for p in [1, 2]:
		var pr := {"q": _player_q(p), "windows": []}
		_windows(p, loaded, pr.windows)
		s.players[str(p)] = pr
		_restore(loaded)
	_gs.state = saved
	return s

func _all_units() -> Array:
	var ids: Array = []
	for uid in _gs.state.get("units", {}):
		ids.append(str(uid))
	ids.sort()
	return ids

func _nearest_enemies(uid: String, n: int) -> Array:
	var u: Dictionary = _gs.state.units[uid]
	var owner := int(u.get("owner", 0))
	var arr: Array = []
	for eid in _gs.state.units:
		var e: Dictionary = _gs.state.units[eid]
		if int(e.get("owner", 0)) == owner or int(e.get("owner", 0)) == 0:
			continue
		var d := _dist(u, e)
		if d < INF:
			arr.append([d, str(eid)])
	arr.sort_custom(func(a, b): return a[0] < b[0] or (a[0] == b[0] and a[1] < b[1]))
	var out: Array = []
	for i in range(min(n, arr.size())):
		out.append(arr[i][1])
	return out

func _dist(a: Dictionary, b: Dictionary) -> float:
	var best := INF
	for m in a.get("models", []):
		if not m.get("alive", true) or m.get("position", null) == null:
			continue
		for o in b.get("models", []):
			if not o.get("alive", true) or o.get("position", null) == null:
				continue
			var pa := Vector2(float(m.position.x), float(m.position.y))
			var pb := Vector2(float(o.position.x), float(o.position.y))
			best = min(best, pa.distance_to(pb))
	return best

func _call(fam: String, fn: String, args: Array):
	return FAM[fam].callv(fn, args)

func _unit_q(uid: String) -> Dictionary:
	var out := {}
	for q in UNIT_Q:
		var u: Dictionary = _gs.state.units.get(uid, {})
		var first = u if str(q[3]) == "u" else uid
		var args: Array = [first]
		args.append_array(q[4])
		out[str(q[0])] = _sanitize(_call(str(q[1]), str(q[2]), args))
	return out

func _pair_q(uid: String, eid: String, melee: bool) -> Dictionary:
	var out := {}
	for q in PAIR_Q:
		var args: Array = [_gs.state.units[uid], _gs.state.units[eid]]
		for x in q[3]:
			args.append(melee if (x is String and x == "m") else x)
		out[str(q[0])] = _sanitize(_call(str(q[1]), str(q[2]), args))
	return out

func _player_q(p: int) -> Dictionary:
	var out := {}
	for q in PLAYER_Q:
		var args: Array = [p]
		args.append_array(q[3])
		out[str(q[0])] = _sanitize(_call(str(q[1]), str(q[2]), args))
	for kid in KATAH_IDS:
		out["D.favoured_katah_text/" + kid] = _sanitize(FAM.D.favoured_katah_text(p, kid))
		out["K.favoured_katah_text/" + kid] = _sanitize(FAM.K.favoured_katah_text(p, kid))
	return out

func _sanitize(v):
	if v is Vector2:
		return {"x": v.x, "y": v.y}
	if v is Array:
		var a: Array = []
		for x in v:
			a.append(_sanitize(x))
		return a
	if v is Dictionary:
		var d := {}
		for k in v:
			if v[k] is Callable or v[k] is Object:
				continue
			d[str(k)] = _sanitize(v[k])
		return d
	return v

# ─────────────────────────────────────────────────────────── windows ──

func _own_units(p: int) -> Array:
	var ids: Array = []
	for uid in _gs.state.get("units", {}):
		if int(_gs.state.units[uid].get("owner", 0)) == p:
			ids.append(str(uid))
	ids.sort()
	return ids

func _enemy_units(p: int) -> Array:
	var ids: Array = []
	for uid in _gs.state.get("units", {}):
		var o := int(_gs.state.units[uid].get("owner", 0))
		if o != p and o != 0:
			ids.append(str(uid))
	ids.sort()
	return ids

func _ctxs(p: int) -> Array:
	var own := _own_units(p)
	var enemies := _enemy_units(p)
	var out: Array = []
	for w in SELF_WINDOWS:
		for u in own:
			out.append({"w": w, "ctx": {"unit_id": u}})
	for mt in ["normal", "advance", "fall_back"]:
		for u in own:
			out.append({"w": "unit_selected_to_move", "ctx": {"unit_id": u, "move_type": mt}})
	for u in own:
		out.append({"w": "unit_has_shot", "ctx": {"unit_id": u, "hit_unit_ids": enemies}})
	for e in enemies:
		out.append({"w": "enemy_has_shot", "ctx": {"unit_id": e, "attacker_unit_id": e, "target_unit_ids": own}})
	for w in ["enemy_targets_unit_shooting", "enemy_targets_unit_fight"]:
		for u in own:
			out.append({"w": w, "ctx": {"target_unit_ids": [u], "attacker_unit_id": enemies[0] if not enemies.is_empty() else ""}})
	for e in enemies:
		out.append({"w": "enemy_ended_move", "ctx": {"enemy_unit_id": e, "move_type": "normal"}})
	for w in PLAIN_WINDOWS:
		out.append({"w": w, "ctx": {"phase": str(int(_gs.state.meta.phase))}})
	return out

func _counter() -> int:
	return int(_re.RNGService._test_seed_counter)

func _restore(loaded: Dictionary) -> void:
	_gs.state = loaded.duplicate(true)
	if _mm.has_method("load_state"):
		_mm.load_state(_snap_mm.duplicate(true))
	if _uam.has_method("load_state"):
		_uam.load_state(_snap_uam.duplicate(true))
	_uam._once_per_battle_order = []
	_uam._gilded_champion_block = {}

func _units_view() -> Dictionary:
	var out := {}
	for uid in _gs.state.get("units", {}):
		var u: Dictionary = _gs.state.units[uid]
		var models: Array = []
		for m in u.get("models", []):
			models.append({"alive": m.get("alive", true), "w": m.get("current_wounds", null), "pos": _sanitize(m.get("position", null))})
		out[str(uid)] = {"flags": u.get("flags", {}).duplicate(true), "models": models}
	return out

func _delta(before: Dictionary) -> Dictionary:
	var now := _units_view()
	var out := {}
	for uid in now:
		if not before.has(uid) or JSON.stringify(before[uid]) != JSON.stringify(now[uid]):
			out[uid] = now[uid]
	return out

func _windows(p: int, loaded: Dictionary, out: Array) -> void:
	var uses := 0
	for c in _ctxs(p):
		var w: String = c.w
		var ctx: Dictionary = c.ctx
		for fam in ["A", "D", "E", "K"]:
			_restore(loaded)
			var offers: Array = _sanitize(FAM[fam].window_offers(p, w, ctx.duplicate(true)))
			if offers.is_empty():
				continue
			var rec := {"f": fam, "w": w, "ctx": ctx, "offers": offers, "uses": [], "ai": {}}
			_restore(loaded)
			match fam:
				"D":
					rec.ai["decide"] = _sanitize(FAM.D.ai_decide(p, w, offers.duplicate(true), ctx.duplicate(true)))
				"E":
					rec.ai["decide"] = _sanitize(FAM.E.ai_decide(p, w, offers.duplicate(true), ctx.duplicate(true)))
				"K":
					rec.ai["pick"] = _sanitize(FAM.K.ai_pick(p, w, offers.duplicate(true), ctx.duplicate(true)))
				"A":
					var sc := {}
					for o in offers:
						for t in o.get("targets", []):
							var sid := str(o.get("stratagem_id", o.get("id", "")))
							sc["%s|%s" % [sid, str(t.get("unit_id", ""))]] = float(FAM.A.ai_score(p, sid, str(t.get("unit_id", "")), w, ctx.duplicate(true)))
					rec.ai["scores"] = sc
			for o in offers:
				var sid := str(o.get("stratagem_id", o.get("id", "")))
				var ti := 0
				for t in o.get("targets", []):
					if ti >= MAX_TARGETS_PER_OFFER or uses >= MAX_USES_PER_SAMPLE:
						break
					ti += 1
					for uctx in _use_ctxs(w, ctx, t):
						if uses >= MAX_USES_PER_SAMPLE:
							break
						uses += 1
						rec.uses.append(_use_one(fam, p, sid, str(t.get("unit_id", "")), uctx, loaded))
			out.append(rec)
	_restore(loaded)

func _use_ctxs(w: String, ctx: Dictionary, t: Dictionary) -> Array:
	var base: Dictionary = ctx.duplicate(true)
	base["window_id"] = w
	var sec: Array = t.get("secondary", {}).get("options", []) if t.get("secondary", {}) is Dictionary else []
	if not sec.is_empty():
		base["secondary_id"] = str(sec[0].get("id", ""))
	var out: Array = []
	if not bool(t.get("require_variant", false)):
		out.append(base.duplicate(true))
	var vi := 0
	for v in t.get("variants", []):
		if vi >= 2:
			break
		vi += 1
		var c: Dictionary = base.duplicate(true)
		c["variant_id"] = str(v.get("id", ""))
		out.append(c)
	return out

func _use_one(fam: String, p: int, sid: String, tid: String, uctx: Dictionary, loaded: Dictionary) -> Dictionary:
	_restore(loaded)
	var before := _units_view()
	var cp_before := [int(_gs.state.players.get("1", {}).get("cp", 0)), int(_gs.state.players.get("2", {}).get("cp", 0))]
	var rec := {"sid": sid, "t": tid, "ctx": uctx, "counter_before": _counter()}
	var r
	match fam:
		"A":
			r = FAM.A.use(p, sid, tid, uctx.duplicate(true))
		"D":
			r = FAM.D.use_rule_offer(p, sid, tid, uctx.duplicate(true))
		"E":
			r = FAM.E.use_rule_offer(p, sid, tid, uctx.duplicate(true))
		"K":
			r = FAM.K.use_katah(p, sid, tid, uctx.duplicate(true))
	rec["counter_after"] = _counter()
	rec["result"] = _sanitize(r)
	rec["delta"] = _delta(before)
	rec["cp"] = [int(_gs.state.players.get("1", {}).get("cp", 0)) - cp_before[0], int(_gs.state.players.get("2", {}).get("cp", 0)) - cp_before[1]]
	_restore(loaded)
	return rec

func _read_gz_json(path: String):
	var f := FileAccess.open(path, FileAccess.READ)
	if f == null:
		return null
	var bytes := f.get_buffer(f.get_length())
	f.close()
	var raw := bytes.decompress_dynamic(-1, FileAccess.COMPRESSION_GZIP)
	return JSON.parse_string(raw.get_string_from_utf8())
