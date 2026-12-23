extends SceneTree

# Parity oracle for the Codex: Adeptus Custodes (11e) ENHANCEMENTS (scripts/codex/custodes/
# CustodesEnhancements.gd; session AI2, enhancement coverage campaign): none of the 29 fires
# in the recorded games, and Z4's family golden asks the hooks with every rule on every unit,
# so here each enhancement is put alone on a real bearer and every CustodesEnhancements hook
# is asked, recording what the TS port (web/packages/engine/src/codex/custodes/enhancements.ts)
# must reproduce.
#
# Board: tests/saves/cus11e_c5_active.w40ksave (P1 Custodes, P2 Orks, round 2). Per enhancement:
#   * the bearer: EnhancementRules11e.bearer_problem(record, unit, is_upgrade) == "", the
#     keyword the rule reads first (GRAV-ASSAULT / TRUSTED SENTINEL / a vehicle for Combat
#     Deployment), then the leaders (Shield Captain -> Custodian Guard A, Blade Champion ->
#     Custodian Guard B, attached), then any P1 unit; meta.enhancements = [name]; P1's
#     detachment set to the one listing it;
#   * list_build: apply_list_build(bearer) on the unit as it was;
#   * variants (own Command / Movement / Shooting / Charge / Fight charged, opponent's
#     Shooting / Fight, own Movement in round 1): the built state + pokes, then unit queries
#     (group + targets), pair queries (group x targets x melee/ranged), the players'
#     ingress_exclusion_units, phase_start_window_entries, window_offers for every rule window
#     (+ ai_decide), stratagem_override for RAPID INGRESS / HEROIC INTERVENTION on the group;
#   * situations (pokes + calls replayed in order): the windows' offers set up (a wounded
#     group, a battle-shocked friend within 9", an advanced friend within 6", an enemy within
#     12" at the end of the opponent's Movement phase, the bearer's unit targeted, Orb hits)
#     and used (use_rule_offer, seeds varied), record_stratagem_override then the override
#     again, arae_shrike_violation near / far, on_unit_disembarked, the bearer destroyed and
#     resolve_superior_creation (seeds varied), on_command_phase_start clearing the flags.
#
# Usage (repo root; refuses a dirty 40k/ unless --allow-dirty):
#   export PATH="$HOME/bin:$PATH"
#   godot --headless --path 40k -s tools/parity/export_custodes_enhancement_goldens.gd -- \
#       --out=$PWD/web/packages/engine/test/fixtures/godot-custodes-enhancement-goldens.json
#   gzip -9 -n -f web/packages/engine/test/fixtures/godot-custodes-enhancement-goldens.json
#
# Pure tooling: changes no game behaviour, writes nothing into res://.

const Lib = preload("res://tools/parity/data_goldens_lib.gd")
const SAVE := "res://tests/saves/cus11e_c5_active.w40ksave"
const PX := 40.0
const ATTACH := {"U_SHIELD_CAPTAIN_A": "U_CUSTODIAN_GUARD_A", "U_BLADE_CHAMPION_A": "U_CUSTODIAN_GUARD_B"}
const TARGETS := ["U_BOYZ_B", "U_MEGANOBZ_A", "U_DEFF_DREAD_A", "U_WARBOSS_A"]
const PREFER := {"anti-gravitic mobility": "GRAV-ASSAULT", "celeritous sentries": "TRUSTED SENTINEL", "combat deployment": "VEHICLE"}
const RULE_WINDOWS := ["cus11e_phase_start", "movement_phase_end", "unit_has_shot", "enemy_targets_unit_fight", "enemy_targets_unit_shooting"]

var _out_path := ""
var _allow_dirty := false
var _frames := 0
var _done := false
var _gs
var _re
var E
var ER

func _initialize() -> void:
	for a in OS.get_cmdline_user_args():
		var s := str(a)
		if s.begins_with("--out="):
			_out_path = s.split("=", true, 1)[1]
		elif s == "--allow-dirty":
			_allow_dirty = true
	if _out_path == "":
		_out_path = "user://parity/godot-custodes-enhancement-goldens.json"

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
		push_error("[CusEnhGoldens] 40k/ has local changes (%s); refusing (pass --allow-dirty to override)" % commit)
		return 3
	_gs = root.get_node("GameState")
	_re = root.get_node("RulesEngine")
	E = load("res://scripts/codex/custodes/CustodesEnhancements.gd")
	ER = load("res://scripts/codex/EnhancementRules11e.gd")
	GameConstants.edition = 11
	var base: Dictionary = root.get_node("StateSerializer").deserialize_game_state(FileAccess.get_file_as_string(SAVE))
	if base.is_empty():
		push_error("[CusEnhGoldens] cannot read %s" % SAVE)
		return 2
	var keys: Array = E.ENHANCEMENTS.keys()
	keys.sort()
	var enhs: Array = []
	for k in keys:
		enhs.append(_enhancement(base, str(k)))
	var out := {"header": Lib.header("custodes_enhancements", {"format": "w40k-custodes-enhancement-goldens", "format_version": 1}),
		"save": SAVE.get_file(), "enhancements": enhs}
	if not Lib.write_text(_out_path, Lib.to_json(out)):
		return 2
	var none: Array = []
	for e in enhs:
		if e.bearer == "":
			none.append(e.key)
	print("[CusEnhGoldens] wrote %s (%d enhancements; no bearer: %s)" % [_out_path, enhs.size(), str(none)])
	return 0

func _has_kw(u: Dictionary, k: String) -> bool:
	for x in u.get("meta", {}).get("keywords", []):
		if str(x).to_upper() == k:
			return true
	return false

func _p1_ids(s: Dictionary) -> Array:
	var ids: Array = []
	for uid in s.units:
		if int(s.units[uid].get("owner", 0)) == 1:
			ids.append(str(uid))
	ids.sort()
	return ids

func _title(det: String) -> String:
	var words: Array = []
	for w in det.split(" "):
		words.append(w if w in ["of", "the"] else w.capitalize())
	return " ".join(PackedStringArray(words))

func _pick_bearer(s: Dictionary, key: String, rec: Dictionary) -> String:
	var up: bool = ER.is_upgrade(rec)
	var order: Array = []
	if PREFER.has(key):
		for uid in _p1_ids(s):
			if _has_kw(s.units[uid], PREFER[key]):
				order.append(uid)
	for uid in ["U_SHIELD_CAPTAIN_A", "U_BLADE_CHAMPION_A"]:
		if not uid in order:
			order.append(uid)
	for uid in _p1_ids(s):
		if not uid in order:
			order.append(uid)
	for uid in order:
		if s.units.has(uid) and ER.bearer_problem(rec, s.units[uid], up) == "":
			return str(uid)
	return ""

func _enhancement(base: Dictionary, key: String) -> Dictionary:
	var det: String = str(E.ENHANCEMENTS[key].detachment)
	var name: String = str(E.display_name(key))
	var title := _title(det)
	var rec: Dictionary = ER.find_enhancement(title, name)
	var out := {"key": key, "name": name, "detachment": title, "record_found": not rec.is_empty(), "upgrade": ER.is_upgrade(rec), "bearer": "", "variants": [], "situations": []}
	var s: Dictionary = base.duplicate(true)
	s.factions["1"]["detachment"] = title
	var bearer := _pick_bearer(s, key, rec)
	if bearer == "":
		# No legal bearer on this board (Anathema Psykana / Allarus Shield-Captain / GRAV-ASSAULT
		# TRANSPORT models): the hooks read only meta.enhancements, so a stand-in carries it and
		# the record's bearer problem is exported alongside.
		bearer = "U_CALADIUS_A" if key == "combat deployment" else "U_SHIELD_CAPTAIN_A"
		out["forced_bearer_problem"] = ER.bearer_problem(rec, s.units[bearer], ER.is_upgrade(rec))
	out["bearer"] = bearer
	var bu: Dictionary = s.units[bearer]
	bu.meta["enhancements"] = [name]
	var group: Array = [bearer]
	if ATTACH.has(bearer):
		var bid: String = ATTACH[bearer]
		s.units[bid]["attachment_data"] = {"attached_characters": [bearer]}
		bu["attached_to"] = bid
		var p: Dictionary = s.units[bid].models[0].position
		bu.models[0]["position"] = {"x": float(p.x), "y": float(p.y) + 1.6 * PX}
		out["bodyguard"] = bid
		group = [bid, bearer]
	_gs.load_from_snapshot(s.duplicate(true))
	out["bearer_before"] = _gs.state.units[bearer].duplicate(true)
	var applied = E.apply_list_build(bearer, _gs.state.units[bearer])
	var bm: Dictionary = _gs.state.units[bearer].meta
	out["list_build"] = {"applied": applied, "stats": bm.get("stats", {}).duplicate(true), "keywords": bm.get("keywords", []).duplicate(true),
		"weapons": bm.get("weapons", []).map(func(w): return str(w.get("name", ""))), "abilities": bm.get("abilities", []).duplicate(true)}
	var built: Dictionary = _gs.state.duplicate(true)
	out["state"] = built
	out["group"] = group
	# Variant pokes (re-applied by the TS test to `state`): meta.phase / active_player /
	# battle_round; charged: every group unit flags.charged_this_turn = true.
	for sp in [["own_command", 6, 1, 2, false], ["own_movement", 7, 1, 2, false], ["own_shooting", 8, 1, 2, false],
			["own_charge", 9, 1, 2, false], ["own_fight_charged", 10, 1, 2, true], ["enemy_shooting", 8, 2, 2, false],
			["enemy_fight", 10, 2, 2, false], ["own_movement_round_1", 7, 1, 1, false]]:
		out.variants.append(_variant(str(sp[0]), built, group, int(sp[1]), int(sp[2]), int(sp[3]), bool(sp[4])))
	out.situations = _situations(key, built, bearer, group)
	return out

func _variant(vname: String, built: Dictionary, group: Array, phase: int, active: int, rnd: int, charged: bool) -> Dictionary:
	var s: Dictionary = built.duplicate(true)
	s.meta["phase"] = phase
	s.meta["active_player"] = active
	s.meta["battle_round"] = rnd
	if charged:
		for uid in group:
			s.units[uid].flags["charged_this_turn"] = true
	_gs.load_from_snapshot(s)
	var st: Dictionary = _gs.state
	var rec := {"name": vname, "phase": phase, "active": active, "round": rnd, "charged": charged}
	var units := {}
	var key_list: Array = E.ENHANCEMENTS.keys()
	for uid in group + TARGETS:
		var u: Dictionary = st.units[uid]
		var kig := {}
		for k in key_list:
			kig[str(k)] = E.key_in_group(u, str(k))
		units[uid] = {"enh": E.unit_enhancements(u), "ranged_attacks": int(E.ranged_attacks_bonus(u)), "fnp": int(E.fnp(u)),
			"invuln": int(E.invuln_save(u, false)), "advance": int(E.advance_roll_bonus(u)), "charge": int(E.charge_roll_bonus(u)),
			"charge_reroll": E.charge_reroll_source(u), "no_snap": E.blocks_snap_shooting(u), "fb_shoot": E.fall_back_allows_shoot(u),
			"adv_charge": E.advance_allows_charge(u), "fight_cap": float(E.fight_move_cap(uid, 3.0)), "any_consolidate": E.any_consolidation_mode(uid),
			"ingress_r1": E.can_ingress_first_round(u), "melee_bonus": E.melee_profile_bonus(u), "key_in_group": kig}
	rec["units"] = units
	var pairs: Array = []
	for a in group:
		for t in TARGETS:
			for melee in [false, true]:
				pairs.append({"a": a, "t": t, "melee": melee, "hit": E.hit_effects(st.units[a], st.units[t], melee),
					"wound": E.wound_effects(st.units[a], st.units[t], melee, 5, 4), "grants": E.melee_weapon_grants(st.units[a], st.units[t])})
	rec["pairs"] = pairs
	# The group attacked (Radiant Mantle: -1 to hit attacks that target the bearer's unit).
	var attacked: Array = []
	for t in TARGETS:
		for a in group:
			for melee in [false, true]:
				attacked.append({"a": t, "t": a, "melee": melee, "hit": E.hit_effects(st.units[t], st.units[a], melee),
					"wound": E.wound_effects(st.units[t], st.units[a], melee, 5, 4)})
	rec["attacked"] = attacked
	rec["ingress_exclusion"] = {"1": E.ingress_exclusion_units(1), "2": E.ingress_exclusion_units(2)}
	rec["phase_start_entries"] = E.phase_start_window_entries()
	var head := str(group[0])
	var windows: Array = []
	for p in [1, 2]:
		for w in RULE_WINDOWS:
			var ctx := {"phase": phase, "unit_id": head, "target_unit_ids": [head], "attacker_unit_id": "U_BOYZ_B"}
			var offers: Array = E.window_offers(p, str(w), ctx.duplicate(true))
			windows.append({"p": p, "w": w, "ctx": ctx, "offers": offers, "ai": E.ai_decide(p, str(w), offers.duplicate(true), ctx.duplicate(true)) if not offers.is_empty() else {}})
	rec["windows"] = windows
	var ov := []
	for sid in ["rapid_ingress", "heroic_intervention", "rapid_ingress_11e"]:
		ov.append({"sid": sid, "p": 1, "r": E.stratagem_override(1, sid, head)})
	rec["overrides"] = ov
	return rec

# ---------------------------------------------------------------------------
# Situations
# ---------------------------------------------------------------------------

func _pos(st: Dictionary, uid: String, i: int) -> Dictionary:
	var p = st.units[uid].models[i].position
	return {"x": float(p.x), "y": float(p.y)}

func _move_unit_pokes(st: Dictionary, uid: String, at: Dictionary) -> Array:
	var out: Array = []
	for i in range(st.units[uid].models.size()):
		out.append({"op": "set", "path": "units.%s.models.%d.position" % [uid, i], "value": {"x": at.x + (i % 4) * 1.4 * PX, "y": at.y + int(i / 4) * 1.4 * PX}})
	return out

func _units_view(st: Dictionary) -> Dictionary:
	var out := {}
	for uid in st.units:
		var u: Dictionary = st.units[uid]
		out[str(uid)] = {"flags": u.get("flags", {}).duplicate(true), "models": u.get("models", []).map(func(m): return {"alive": m.get("alive", true), "w": m.get("current_wounds", null), "pos": m.get("position", null)})}
	return out

func _after() -> Dictionary:
	return {"units": _units_view(_gs.state), "players": _gs.state.get("players", {}).duplicate(true), "counter": int(_re.RNGService._test_seed_counter)}

func _situations(key: String, st: Dictionary, bearer: String, group: Array) -> Array:
	var out: Array = []
	var head := str(group[0])
	var bp := _pos(st, bearer, 0)
	match key:
		"pareldor's caducatrix":
			var pokes: Array = []
			for uid in group:
				for i in range(st.units[uid].models.size()):
					pokes.append({"op": "set", "path": "units.%s.models.%d.current_wounds" % [uid, i], "value": 1})
			for sd in [4242, 7, 99]:
				out.append(_run_sit("wounded_phase_start_seed_%d" % sd, st, 6, 1, 2, pokes, [{"fn": "use_first", "args": [1, "cus11e_phase_start", {"phase": 6, "window_id": "cus11e_phase_start"}]}], sd))
		"inspirational exemplar":
			var friend := "U_VIGILATORS_A"
			var pokes := _move_unit_pokes(st, friend, {"x": bp.x + 3.0 * PX, "y": bp.y})
			pokes.append({"op": "set", "path": "units.%s.flags.battle_shocked" % friend, "value": true})
			out.append(_run_sit("shocked_friend_within_9", st, 6, 1, 2, pokes, [{"fn": "use_first", "args": [1, "cus11e_phase_start", {"phase": 6, "window_id": "cus11e_phase_start"}]}]))
		"sally forth":
			var friend := "U_VIGILATORS_A"
			var pokes := _move_unit_pokes(st, friend, {"x": bp.x + 3.0 * PX, "y": bp.y})
			pokes.append({"op": "set", "path": "units.%s.flags.advanced" % friend, "value": true})
			out.append(_run_sit("advanced_friend_within_6", st, 9, 1, 2, pokes, [{"fn": "use_first", "args": [1, "cus11e_phase_start", {"phase": 9, "window_id": "cus11e_phase_start"}]},
				{"fn": "on_command_phase_start", "args": [1]}]))
		"huntress' eye":
			var pokes := _move_unit_pokes(st, "U_GRETCHIN_C", {"x": bp.x + 6.0 * PX, "y": bp.y})
			for sd in [4242, 7, 99]:
				out.append(_run_sit("enemy_within_12_seed_%d" % sd, st, 7, 1, 2, pokes, [{"fn": "use_first", "args": [1, "movement_phase_end", {"phase": 7, "window_id": "movement_phase_end"}]}], sd))
		"eagle's eye":
			for w in ["enemy_targets_unit_shooting", "enemy_targets_unit_fight"]:
				out.append(_run_sit("targeted_%s" % w, st, 8 if w.ends_with("shooting") else 10, 2, 2, [], [
					{"fn": "use_first", "args": [1, w, {"phase": 8, "window_id": w, "target_unit_ids": [head], "attacker_unit_id": "U_BOYZ_B"}]},
					{"fn": "invuln", "args": [bearer]}, {"fn": "on_phase_end", "args": [8]}, {"fn": "invuln", "args": [bearer]}]))
		"auriferous orb":
			var pokes := _move_unit_pokes(st, "U_BOYZ_B", {"x": bp.x + 8.0 * PX, "y": bp.y})
			out.append(_run_sit("orb_hit", st, 8, 1, 2, pokes, [
				{"fn": "note_orb_hits", "args": [bearer, "U_BOYZ_B", 2]}, {"fn": "orb_hit_unit_ids", "args": [head]},
				{"fn": "use_first", "args": [1, "unit_has_shot", {"phase": 8, "window_id": "unit_has_shot", "unit_id": head}]},
				{"fn": "on_command_phase_start", "args": [1]}]))
		"arae-shrike":
			var far := {"x": bp.x, "y": bp.y + 30.0 * PX}
			var near := {"x": bp.x + 5.0 * PX, "y": bp.y}
			out.append(_run_sit("ingress_near_far", st, 7, 2, 2, [], [
				{"fn": "arae_shrike_violation", "args": ["U_BOYZ_B", near, 20.0]}, {"fn": "arae_shrike_violation", "args": ["U_BOYZ_B", far, 20.0]},
				{"fn": "arae_shrike_violation", "args": ["U_VIGILATORS_A", near, 20.0]}]))
		"leonine ferocity", "celeritous sentries":
			var sid := "rapid_ingress" if key == "leonine ferocity" else "heroic_intervention"
			out.append(_run_sit("override_once_per_phase", st, 9, 2, 2, [], [{"fn": "override_record_again", "args": [1, sid, head]}]))
		"combat deployment":
			out.append(_run_sit("disembark", st, 7, 1, 2, [], [{"fn": "on_unit_disembarked", "args": ["U_CUSTODIAN_GUARD_A", bearer]},
				{"fn": "unit_q", "args": ["U_CUSTODIAN_GUARD_A"]}, {"fn": "on_command_phase_start", "args": [1]}, {"fn": "unit_q", "args": ["U_CUSTODIAN_GUARD_A"]}]))
		"superior creation":
			var pokes: Array = []
			for i in range(st.units[bearer].models.size()):
				pokes.append({"op": "set", "path": "units.%s.models.%d.alive" % [bearer, i], "value": false})
				pokes.append({"op": "set", "path": "units.%s.models.%d.current_wounds" % [bearer, i], "value": 0})
			for sd in [4242, 7, 99, 3]:
				out.append(_run_sit("destroyed_seed_%d" % sd, st, 10, 2, 2, pokes, [{"fn": "resolve_superior_creation", "args": []}, {"fn": "resolve_superior_creation", "args": []}], sd))
	return out

func _run_sit(name: String, built: Dictionary, phase: int, active: int, rnd: int, pokes: Array, calls: Array, seed_val: int = 4242) -> Dictionary:
	var s: Dictionary = built.duplicate(true)
	s.meta["phase"] = phase
	s.meta["active_player"] = active
	s.meta["battle_round"] = rnd
	_gs.load_from_snapshot(s)
	_gs.apply_state_changes(pokes.duplicate(true))
	_re.set_test_seed(seed_val)
	E._orb_hits.clear()
	var rec := {"name": name, "phase": phase, "active": active, "round": rnd, "seed": seed_val, "pokes": pokes, "calls": []}
	for c in calls:
		var a: Array = c.args
		var st: Dictionary = _gs.state
		match str(c.fn):
			"use_first":
				var offers: Array = E.window_offers(int(a[0]), str(a[1]), (a[2] as Dictionary).duplicate(true))
				rec.calls.append({"fn": "window_offers", "args": [a[0], a[1], a[2]], "result": offers})
				if offers.is_empty():
					continue
				var o: Dictionary = offers[0]
				var t: Dictionary = o.targets[0]
				var uctx: Dictionary = (a[2] as Dictionary).duplicate(true)
				if t.has("secondary"):
					uctx["secondary_id"] = str(t.secondary.options[0].id)
				var ua := [int(a[0]), str(o.stratagem_id), str(t.unit_id), uctx]
				var res: Dictionary = E.use_rule_offer(int(a[0]), str(o.stratagem_id), str(t.unit_id), uctx.duplicate(true))
				rec.calls.append({"fn": "use_rule_offer", "args": ua, "result": {"res": res, "after": _after()}})
			"invuln":
				rec.calls.append({"fn": "invuln", "args": a, "result": int(E.invuln_save(st.units[a[0]], false))})
			"on_phase_end":
				E.on_phase_end(int(a[0]))
				rec.calls.append({"fn": "on_phase_end", "args": a, "result": _after()})
			"on_command_phase_start":
				E.on_command_phase_start(int(a[0]))
				rec.calls.append({"fn": "on_command_phase_start", "args": a, "result": _after()})
			"note_orb_hits":
				E.note_orb_hits(str(a[0]), str(a[1]), int(a[2]))
				rec.calls.append({"fn": "note_orb_hits", "args": a, "result": null})
			"orb_hit_unit_ids":
				rec.calls.append({"fn": "orb_hit_unit_ids", "args": a, "result": E.orb_hit_unit_ids(str(a[0]))})
			"arae_shrike_violation":
				var pv := Vector2(float(a[1].x), float(a[1].y))
				rec.calls.append({"fn": "arae_shrike_violation", "args": a, "result": E.arae_shrike_violation(str(a[0]), pv, float(a[2]))})
			"override_record_again":
				var ov: Dictionary = E.stratagem_override(int(a[0]), str(a[1]), str(a[2]))
				rec.calls.append({"fn": "stratagem_override", "args": a, "result": ov})
				var d: Array = E.record_stratagem_override(ov)
				rec.calls.append({"fn": "record_stratagem_override", "args": [ov], "result": {"diffs": d, "after": _after()}})
				rec.calls.append({"fn": "stratagem_override", "args": a, "result": E.stratagem_override(int(a[0]), str(a[1]), str(a[2]))})
			"on_unit_disembarked":
				var d2: Array = E.on_unit_disembarked(str(a[0]), str(a[1]))
				rec.calls.append({"fn": "on_unit_disembarked", "args": a, "result": {"diffs": d2, "after": _after()}})
			"unit_q":
				var u: Dictionary = st.units[a[0]]
				rec.calls.append({"fn": "unit_q", "args": a, "result": {"charge_reroll": E.charge_reroll_source(u), "no_snap": E.blocks_snap_shooting(u)}})
			"resolve_superior_creation":
				var r: Dictionary = E.resolve_superior_creation()
				_gs.apply_state_changes(r.get("diffs", []))
				rec.calls.append({"fn": "resolve_superior_creation", "args": [], "result": {"res": r, "after": _after()}})
	return rec
