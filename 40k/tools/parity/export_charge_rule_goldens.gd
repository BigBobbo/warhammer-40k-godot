extends SceneTree

# Parity oracle for the Orks / Custodes 11e Charge-phase RULE effects (session AI3;
# the harness is session Y6's export_charge_goldens.gd, whose cases it does not
# repeat: FURY OF THE EMPEROR, GRAVIMETRIC GRENADE, SELFLESS SERVICE, HEROIC
# INTERVENTION). Godot's real ChargePhase, entered through PhaseManager on the
# codex test saves, driven by ChargePhase.execute_action exactly as a player (or
# the network) drives it; the setups are the windowed scenarios' own
# (tests/scenarios/sp/ork11e_* / cus11e_*). Each case is a used / declined /
# refused-without-choice variant of one rule:
#   - IMPENDING KRUNCH (Blitz Brigade, unit_ended_charge_move), used and declined
#   - UNSTOPPABLE MOMENTUM (Blitz Brigade, WAGON free charge re-roll), used and declined
#   - KRUSHIN' IMPETUS (Warboss in Mega Armour, unit_ended_charge_move), used and declined
#   - MOBBED (Beast Snagga Boyz, passive battle-shock on a charged MONSTER/VEHICLE)
#   - STOMPING JUGGERNAUT (Dread Mob, unit_declares_charge, MOBILE), used and declined
#   - SALLY FORTH (Solar Watch enhancement, charge_phase_start), used and declined
#     (declined: the advanced unit's DECLARE_CHARGE is refused)
#   - Instruments of the Emperor's Wrath (Dread Host free charge re-roll), used / declined
#   - Auric Eagle (Solar Watch enhancement, +1 charge roll), with / without (same seed)
#   - Competitive Streak (Kult of Speed enhancement, free charge re-roll), used
#   - Trophy Hunters (Breaka Boyz, +1 charge roll)
#   - UNSTOPPABLE MOMENTUM (Might of the Moritoi, unit_declares_charge), used / declined
#
# Recorded per action: the action ChargePhase.execute_action ran (concrete), its
# success / error and a digest (units' models / flags, CP, the pending window,
# the ChargePhase members, the dice_log entries added, the RNG counter, phase done).
#
# Usage (repo root; refuses a dirty 40k/ unless --allow-dirty):
#   export PATH="$HOME/bin:$PATH"
#   godot --headless --path 40k -s tools/parity/export_charge_rule_goldens.gd -- \
#       --out=$PWD/web/packages/engine/test/fixtures/godot-charge-rule-goldens.json
#   gzip -9 -n -f web/packages/engine/test/fixtures/godot-charge-rule-goldens.json
#
# Pure tooling: changes no game behaviour, writes nothing into res://.

const Lib = preload("res://tools/parity/data_goldens_lib.gd")
const PHASE_COMMAND := 6
const PHASE_CHARGE := 9
const PX := 40.0
const TEST_SEED := 4242
const MAX_STEPS := 80


var _out_path := ""
var _allow_dirty := false
var _frames := 0
var _done := false
var GS
var PM
var SM
var RE
var ADM
var _phase_done := false
var _only := ""
var _dice_seen := 0

func _initialize() -> void:
	for a in OS.get_cmdline_user_args():
		var s := str(a)
		if s.begins_with("--out="):
			_out_path = s.split("=", true, 1)[1]
		elif s.begins_with("--only="):
			_only = s.split("=", true, 1)[1]
		elif s == "--allow-dirty":
			_allow_dirty = true
	if _out_path == "":
		_out_path = "user://parity/godot-charge-rule-goldens.json"

func _process(_delta: float) -> bool:
	if _done:
		return false
	_frames += 1
	if _frames < 3:
		return false
	_done = true
	quit(_run())
	return false

# ── cases ────────────────────────────────────────────────────────────────

func _krunch_prep(cp1: int) -> Dictionary:
	# ork11e_impending_krunch: Blitz Brigade; Custodian Guard E alone in the open, the Battlewagon ~4" in front.
	return {"detachments": {"1": "Blitz Brigade"}, "cp": {"1": cp1, "2": 0},
		"move_to": {"U_CUSTODIAN_GUARD_E": [40.0, 52.0], "U_BATTLEWAGON_A": [40.0, 44.5]}}

func _sally_prep() -> Dictionary:
	# cus11e_enh_sally_forth: Solar Watch, the Shield-Captain carries Sally Forth next to the advanced Witchseekers D.
	return {"detachments": {"1": "Solar Watch"}, "cp": {"1": 0, "2": 0},
		"enhancements": {"U_SHIELD_CAPTAIN_A": ["Sally Forth"]},
		"model_pos": {"U_SHIELD_CAPTAIN_A": [[1500.0, 1700.0]]},
		"flags": {"U_WITCHSEEKERS_D": {"advanced": true, "moved": true}}}

func _sj_prep() -> Dictionary:
	# ork11e_stomping_juggernaut_charge (without its test wall): Dread Mob, the Killa Kans ~4" behind Custodian Guard E.
	return {"detachments": {"1": "Dread Mob"}, "cp": {"1": 1, "2": 0},
		"model_pos": {"U_KILLA_KANS_A": [[1480.0, 1864.0], [1584.0, 1864.0], [1688.0, 1864.0]]}}

func _allarus_prep(det: String, enh: Array) -> Dictionary:
	# Y6's FURY geometry (test_custodes_codex_other.gd _fury_charge): the Allarus 8" from the Nobz, P2 no CP.
	var p := {"detachments": {"1": det}, "unready": true, "cp": {"2": 0},
		"move_to": {"U_ALLARUS_CUSTODIANS_A": [38.0, 25.0], "U_NOBZ_A": [38.0, 17.0]}}
	if not enh.is_empty():
		p["enhancements"] = {"U_ALLARUS_CUSTODIANS_A": enh}
	return p

func _cases() -> Array:
	var out: Array = []
	# IMPENDING KRUNCH (Blitz Brigade, 1 CP, unit_ended_charge_move): the Battlewagon charges Custodian Guard E (seed 11).
	out.append({"name": "impending_krunch_used", "fixture": "ork11e_orks_active", "prep": _krunch_prep(4),
		"declares": [{"unit": "U_BATTLEWAGON_A", "targets": ["U_CUSTODIAN_GUARD_E"], "rng_seed": 11}],
		"use": {"unit_ended_charge_move": {"offer": "faction_ork_blitz_brigade_impending_krunch", "target": "U_BATTLEWAGON_A"}}})
	out.append({"name": "impending_krunch_declined", "fixture": "ork11e_orks_active", "prep": _krunch_prep(4),
		"declares": [{"unit": "U_BATTLEWAGON_A", "targets": ["U_CUSTODIAN_GUARD_E"], "rng_seed": 11}]})
	# UNSTOPPABLE MOMENTUM (Blitz Brigade detachment rule): a WAGON's free charge re-roll, used / declined (same seed).
	out.append({"name": "blitz_unstoppable_momentum_reroll_used", "fixture": "ork11e_orks_active", "prep": _krunch_prep(0),
		"declares": [{"unit": "U_BATTLEWAGON_A", "targets": ["U_CUSTODIAN_GUARD_E"], "rng_seed": 4}], "ability_reroll": true})
	out.append({"name": "blitz_unstoppable_momentum_reroll_declined", "fixture": "ork11e_orks_active", "prep": _krunch_prep(0),
		"declares": [{"unit": "U_BATTLEWAGON_A", "targets": ["U_CUSTODIAN_GUARD_E"], "rng_seed": 4}]})
	# KRUSHIN' IMPETUS (Warboss in Mega Armour, unit_ended_charge_move, a target choice): Custodian Guard B 3.5" away.
	out.append({"name": "krushin_impetus_used", "fixture": "ork11e_ab_charge", "prep": {},
		"declares": [{"unit": "U_WARBOSS_IN_MEGA_ARMOUR_A", "targets": ["U_CUSTODIAN_GUARD_B"], "rng_seed": 11}],
		"use": {"unit_ended_charge_move": {"offer": "ork11e_ab_krushin_impetus", "target": "U_WARBOSS_IN_MEGA_ARMOUR_A", "secondary": "U_CUSTODIAN_GUARD_B"}}})
	out.append({"name": "krushin_impetus_declined", "fixture": "ork11e_ab_charge", "prep": {},
		"declares": [{"unit": "U_WARBOSS_IN_MEGA_ARMOUR_A", "targets": ["U_CUSTODIAN_GUARD_B"], "rng_seed": 11}]})
	# MOBBED (Beast Snagga Boyz, passive): the charged Contemptor-Achillus takes a battle-shock roll at -1.
	out.append({"name": "mobbed_passive", "fixture": "ork11e_ab_charge", "prep": {},
		"declares": [{"unit": "U_BEAST_SNAGGA_BOYZ_B", "targets": ["U_CONTEMPTOR-ACHILLUS_DREADNOUGHT_H"], "rng_seed": 11}]})
	# STOMPING JUGGERNAUT (Dread Mob, 1 CP, unit_declares_charge): the Killa Kans charge Custodian Guard E (seed 17).
	out.append({"name": "stomping_juggernaut_used", "fixture": "ork11e_orks_active", "prep": _sj_prep(),
		"declares": [{"unit": "U_KILLA_KANS_A", "targets": ["U_CUSTODIAN_GUARD_E"], "rng_seed": 17}],
		"use": {"unit_declares_charge": {"offer": "faction_ork_dread_mob_stomping_juggernaut", "target": "U_KILLA_KANS_A"}}})
	out.append({"name": "stomping_juggernaut_declined", "fixture": "ork11e_orks_active", "prep": _sj_prep(),
		"declares": [{"unit": "U_KILLA_KANS_A", "targets": ["U_CUSTODIAN_GUARD_E"], "rng_seed": 17}]})
	# SALLY FORTH (Solar Watch enhancement, charge_phase_start): the advanced Witchseekers D may declare a charge.
	out.append({"name": "sally_forth_used", "fixture": "cus11e_c3_custodes_active", "prep": _sally_prep(),
		"use": {"cus11e_phase_start": {"offer": "cus11e_rule_enh_sally_forth", "target": "U_WITCHSEEKERS_D"}},
		"declares": [{"unit": "U_WITCHSEEKERS_D", "targets": ["U_GRETCHIN_C"], "rng_seed": 9}]})
	out.append({"name": "sally_forth_declined", "fixture": "cus11e_c3_custodes_active", "prep": _sally_prep(),
		"declares": [{"unit": "U_WITCHSEEKERS_D", "targets": ["U_GRETCHIN_C"], "rng_seed": 9}]})
	# Instruments of the Emperor's Wrath (Dread Host): a CUSTODES unit's free charge re-roll, used / declined.
	out.append({"name": "dread_host_charge_reroll_used", "fixture": "cus11e_c5_active", "prep": _allarus_prep("Dread Host", []),
		"declares": [{"unit": "U_ALLARUS_CUSTODIANS_A", "targets": ["U_NOBZ_A"], "rng_seed": 61}], "ability_reroll": true})
	out.append({"name": "dread_host_charge_reroll_declined", "fixture": "cus11e_c5_active", "prep": _allarus_prep("Dread Host", []),
		"declares": [{"unit": "U_ALLARUS_CUSTODIANS_A", "targets": ["U_NOBZ_A"], "rng_seed": 61}]})
	# Auric Eagle (Solar Watch enhancement on a non-CHARACTER unit): +1 to the charge roll (A/B: same seed).
	out.append({"name": "auric_eagle_charge_bonus", "fixture": "cus11e_c5_active", "prep": _allarus_prep("Solar Watch", ["Auric Eagle"]),
		"declares": [{"unit": "U_ALLARUS_CUSTODIANS_A", "targets": ["U_NOBZ_A"], "rng_seed": 61}]})
	out.append({"name": "auric_eagle_absent", "fixture": "cus11e_c5_active", "prep": _allarus_prep("Solar Watch", []),
		"declares": [{"unit": "U_ALLARUS_CUSTODIANS_A", "targets": ["U_NOBZ_A"], "rng_seed": 61}]})
	# Competitive Streak (Kult of Speed enhancement): the bearer's unit re-rolls its charge roll (free).
	out.append({"name": "competitive_streak_reroll_used", "fixture": "ork11e_ab_charge",
		"prep": {"detachments": {"1": "Kult of Speed"}, "enhancements": {"U_WARBOSS_IN_MEGA_ARMOUR_A": ["Competitive Streak"]}},
		"declares": [{"unit": "U_WARBOSS_IN_MEGA_ARMOUR_A", "targets": ["U_CUSTODIAN_GUARD_B"], "rng_seed": 11}], "ability_reroll": true})
	# Trophy Hunters (Breaka Boyz, passive): +1 to the charge roll; the Prosecutors ~8" away.
	out.append({"name": "trophy_hunters_charge_bonus", "fixture": "ork11e_orks_active", "prep": {"cp": {"2": 0}},
		"declares": [{"unit": "U_BREAKA_BOYZ_A", "targets": ["U_PROSECUTORS_A"], "rng_seed": 11}]})
	# UNSTOPPABLE MOMENTUM (Might of the Moritoi, unit_declares_charge, a DREADNOUGHT gains MOBILE): the Telemon charges the Nobz.
	var um_prep := {"detachments": {"1": "Might of the Moritoi"}, "unready": true, "cp": {"2": 0},
		"move_to": {"U_TELEMON_A": [38.0, 24.0]}}
	out.append({"name": "moritoi_unstoppable_momentum_charge_used", "fixture": "cus11e_c5_active", "prep": um_prep,
		"declares": [{"unit": "U_TELEMON_A", "targets": ["U_NOBZ_A"], "rng_seed": 61}],
		"use": {"unit_declares_charge": {"offer": "faction_ac_might_of_the_moritoi_unstoppable_momentum", "target": "U_TELEMON_A"}}})
	out.append({"name": "moritoi_unstoppable_momentum_charge_declined", "fixture": "cus11e_c5_active", "prep": um_prep,
		"declares": [{"unit": "U_TELEMON_A", "targets": ["U_NOBZ_A"], "rng_seed": 61}]})
	if _only != "":
		var keep: Array = []
		for c in out:
			if str(c.name).contains(_only):
				keep.append(c)
		out = keep
	return out

# ── run ──────────────────────────────────────────────────────────────────

func _run() -> int:
	var commit := Lib.git_commit()
	if commit.ends_with("-dirty") and not _allow_dirty:
		push_error("[ChargeRuleGoldens] 40k/ has local changes (%s); refusing (pass --allow-dirty to override)" % commit)
		return 3
	GameConstants.edition = 11
	GS = root.get_node("GameState")
	PM = root.get_node("PhaseManager")
	SM = root.get_node("StratagemManager")
	RE = load("res://autoloads/RulesEngine.gd")
	ADM = load("res://scripts/AIDecisionMaker.gd")
	var ai = root.get_node_or_null("AIPlayer")
	if ai != null:
		ai.enabled = false
	var ss = root.get_node_or_null("SettingsService")
	if ss != null:
		ss.auto_allocate_wounds = true
	var cases: Array = []
	for c in _cases():
		cases.append(_run_case(c))
	RE.set_test_seed(-1)
	var out := {"header": Lib.header("charge_rules", {"format": "w40k-charge-rule-goldens", "format_version": 1,
		"test_seed": TEST_SEED, "auto_allocate_wounds": true}), "cases": cases}
	if not Lib.write_text(_out_path, Lib.to_json(out)):
		return 2
	print("[ChargeRuleGoldens] wrote %s (%d cases)" % [_out_path, cases.size()])
	return 0

func _stage_fixture(fixture: String) -> bool:
	var slm = root.get_node("SaveLoadManager")
	DirAccess.make_dir_recursive_absolute(ProjectSettings.globalize_path(slm.save_directory))
	for ext in [".w40ksave", ".meta"]:
		var src = "res://tests/saves/" + fixture + ext
		if FileAccess.file_exists(src):
			DirAccess.copy_absolute(ProjectSettings.globalize_path(src), ProjectSettings.globalize_path(slm.save_directory + fixture + ext))
	return slm.load_game(fixture)

## Data-only writes, applied in this order (the engine test mirrors it exactly).
func _apply_prep(prep: Dictionary) -> void:
	var dets: Dictionary = prep.get("detachments", {})
	for p in dets:
		GS.state.factions[str(p)]["detachment"] = str(dets[p])
		SM.load_faction_stratagems_for_player(int(p))
	# test_custodes_codex_other.gd _unready: no unit readied, Master of Ka'tahs spent this round,
	# Trajann's Moment Shackle spent.
	if bool(prep.get("unready", false)):
		var rnd := int(GS.state.meta.get("battle_round", 1))
		for uid in GS.state.units:
			var u: Dictionary = GS.state.units[uid]
			if not (u.get("flags", null) is Dictionary):
				u["flags"] = {}
			u.flags.erase("cus11e_readied")
			u.flags["cus11e_master_of_katahs_round"] = rnd
		if GS.state.units.has("U_TRAJANN_A"):
			GS.state.units.U_TRAJANN_A.flags["moment_shackle_used"] = true
	var cp: Dictionary = prep.get("cp", {})
	for p in cp:
		GS.state.players[str(p)]["cp"] = int(cp[p])
	# _move_to: the unit's centroid (alive, placed models) to (x, y) inches; 64-bit floats
	# (GDScript float), not Vector2, so the engine reproduces every position exactly.
	var mv: Dictionary = prep.get("move_to", {})
	for uid in mv:
		var at: Array = mv[uid]
		var models: Array = GS.state.units[uid].get("models", [])
		var cx := 0.0
		var cy := 0.0
		var n := 0
		for m in models:
			if m.get("position") != null and m.get("alive", true):
				cx += float(m.position.x)
				cy += float(m.position.y)
				n += 1
		cx /= maxf(1.0, float(n))
		cy /= maxf(1.0, float(n))
		var dx := float(at[0]) * PX - cx
		var dy := float(at[1]) * PX - cy
		for m in models:
			if m.get("position") != null:
				m["position"] = {"x": float(m.position.x) + dx, "y": float(m.position.y) + dy}
	# Explicit model positions (px, 64-bit floats), model by model in the unit's order.
	var mp: Dictionary = prep.get("model_pos", {})
	for uid in mp:
		var pts: Array = mp[uid]
		var models2: Array = GS.state.units[uid].get("models", [])
		for i in range(mini(pts.size(), models2.size())):
			models2[i]["position"] = {"x": float(pts[i][0]), "y": float(pts[i][1])}
	var enh: Dictionary = prep.get("enhancements", {})
	for uid in enh:
		GS.state.units[uid].meta["enhancements"] = enh[uid].duplicate()
	var flags: Dictionary = prep.get("flags", {})
	for uid in flags:
		var f: Dictionary = GS.state.units[uid].get("flags", {})
		for k in flags[uid]:
			f[k] = flags[uid][k]
		GS.state.units[uid]["flags"] = f

func _run_case(c: Dictionary) -> Dictionary:
	_stage_fixture(str(c.fixture))
	GameConstants.edition = 11
	SM._usage_history = {"1": [], "2": []}
	SM.active_effects = []
	GS.state.players["1"]["cp"] = 6
	GS.state.players["2"]["cp"] = 6
	RE.set_test_seed(TEST_SEED)
	PM.transition_to_phase(PHASE_COMMAND)
	_apply_prep(c.get("prep", {}))
	var pre_counter := _counter()
	PM.transition_to_phase(PHASE_CHARGE)
	var phase = PM.get_current_phase_instance()
	_phase_done = false
	if phase.phase_completed.is_connected(PM._on_phase_completed):
		phase.phase_completed.disconnect(PM._on_phase_completed)
	phase.phase_completed.connect(func(): _on_completed(phase))
	_dice_seen = phase.dice_log.size()
	var rec := {"name": str(c.name), "fixture": str(c.fixture), "prep": c.get("prep", {}).duplicate(true),
		"use": c.get("use", {}).duplicate(true), "declares": c.get("declares", []).duplicate(true), "hi": c.get("hi", {}).duplicate(true), "ability_reroll": bool(c.get("ability_reroll", false)),
		"test_seed": TEST_SEED, "rng_counter_before_charge": pre_counter, "entry": _digest(phase), "steps": []}
	var steps: Array = rec.steps
	var guard := 0
	while guard < MAX_STEPS and not _phase_done:
		guard += 1
		var actions: Array = _next_actions(phase, c)
		if actions.is_empty():
			break
		for action in actions:
			var r: Dictionary = phase.execute_action(action.duplicate(true))
			var step := {"action": action, "success": bool(r.get("success", false)),
				"error": str(r.get("error", "")), "errors": r.get("errors", []), "digest": _digest(phase)}
			steps.append(step)
			if _phase_done:
				break
	rec["phase_done"] = _phase_done
	if not _phase_done:
		push_error("[ChargeRuleGoldens] case %s: the Charge phase did not complete (%d steps)" % [str(c.name), steps.size()])
	return rec

## The next action(s) of the scripted autoplay (ChargePhase members, Godot's own queries).
func _next_actions(phase, c: Dictionary) -> Array:
	if phase.has_pending_stratagem_window():
		var pend: Dictionary = phase.get_pending_stratagem_window()
		var wid := str(pend.get("window_id", ""))
		var player := int(pend.get("player", 0))
		var want: Dictionary = c.get("use", {}).get(wid, {})
		if not want.is_empty():
			for o in pend.get("offers", []):
				if str(o.get("stratagem_id", "")) != str(want.get("offer", "")):
					continue
				for t in o.get("targets", []):
					if str(t.get("unit_id", "")) != str(want.target):
						continue
					c.use.erase(wid)  # once per case
					var use := {"type": "USE_WINDOW_STRATAGEM", "player": player, "window_id": wid, "stratagem_id": str(o.stratagem_id), "target_unit_id": str(want.target)}
					var vars: Array = t.get("variants", [])
					if want.has("variant") or (bool(t.get("require_variant", false)) and not vars.is_empty()):
						var with_var := use.duplicate(true)
						with_var["context"] = {"variant_id": str(want.get("variant", vars[0].get("id", "") if not vars.is_empty() else ""))}
						if bool(t.get("require_variant", false)):
							return [use, with_var]
						return [with_var]
					var sec = t.get("secondary", null)
					if sec is Dictionary and not sec.get("options", []).is_empty():
						# A try without the secondary choice (refused), then the choice the dialog asks for.
						var with_choice := use.duplicate(true)
						with_choice["context"] = {"secondary_id": str(want.get("secondary", sec.options[0].get("id", "")))}
						return [use, with_choice]
					return [use]
		return [{"type": "DECLINE_WINDOW_STRATAGEM", "player": player, "window_id": wid}]
	var active := int(GS.get_active_player())
	if phase.awaiting_ability_reroll:
		if bool(c.get("ability_reroll", false)):
			return [{"type": "USE_ABILITY_REROLL", "actor_unit_id": str(phase.ability_reroll_unit_id), "player": active}]
		return [{"type": "DECLINE_ABILITY_REROLL", "actor_unit_id": str(phase.ability_reroll_unit_id), "player": active}]
	if phase.awaiting_reroll_decision:
		return [{"type": "DECLINE_COMMAND_REROLL", "actor_unit_id": str(phase.reroll_pending_unit_id), "player": active}]
	if phase.awaiting_fire_overwatch:
		return [{"type": "DECLINE_FIRE_OVERWATCH", "player": int(phase.fire_overwatch_player)}]
	if phase.awaiting_tank_shock:
		return [{"type": "DECLINE_TANK_SHOCK", "actor_unit_id": str(phase.tank_shock_vehicle_unit_id), "player": active}]
	if phase.awaiting_heroic_intervention:
		var hp := int(phase.heroic_intervention_player)
		var hi: Dictionary = c.get("hi", {})
		if not hi.is_empty() and not c.has("_hi_used"):
			c["_hi_used"] = true
			var mode := str(hi.get("mode", "leap_to_defend"))
			var uid := str(hi.get("unit", ""))
			if uid == "":
				uid = _pick_hi_unit(phase, hp, mode)
			if uid != "":
				var use_hi := {"type": "USE_HEROIC_INTERVENTION", "unit_id": uid, "player": hp, "mode": mode}
				if hi.has("rng_seed"):
					use_hi["payload"] = {"rng_seed": int(hi.rng_seed)}
				return [use_hi]
		return [{"type": "DECLINE_HEROIC_INTERVENTION", "player": hp}]
	# A Heroic Intervention (or SELFLESS SERVICE) charge waits for its move: Godot's AI move.
	if str(phase.heroic_intervention_unit_id) != "" and phase.heroic_intervention_pending_charge.has("distance"):
		var hu := str(phase.heroic_intervention_unit_id)
		var hpc: Dictionary = phase.heroic_intervention_pending_charge
		var hpl := int(phase.heroic_intervention_player)
		var hmv: Dictionary = ADM._compute_charge_move(GS.create_snapshot(), hu, int(hpc.distance), hpc.get("targets", []).duplicate(), hpl, "APPLY_HEROIC_INTERVENTION_MOVE")
		hmv["player"] = hpl
		return [hmv]
	# The case's charges, in order: DECLARE, CHARGE_ROLL (its seed), the move.
	for d in c.get("declares", []):
		var uid := str(d.unit)
		if uid in phase.completed_charges:
			continue
		if not phase.pending_charges.has(uid):
			if uid in phase.units_that_charged:
				continue
			# One declaration per scripted charge: a refused one (recorded) is not retried.
			if c.has("_declared_" + uid):
				continue
			c["_declared_" + uid] = true
			return [{"type": "DECLARE_CHARGE", "actor_unit_id": uid, "player": active, "payload": {"target_unit_ids": d.targets.duplicate()}}]
		var pc: Dictionary = phase.pending_charges[uid]
		if not pc.has("distance"):
			return [{"type": "CHARGE_ROLL", "actor_unit_id": uid, "player": active, "payload": {"rng_seed": int(d.rng_seed)}}]
		var mv: Dictionary = ADM._compute_charge_move(GS.create_snapshot(), uid, int(pc.distance), pc.get("targets", []).duplicate(), active, "APPLY_CHARGE_MOVE")
		mv["player"] = active
		return [mv]
	var cur = phase.current_charging_unit
	if cur != null and str(cur) != "" and cur in phase.units_that_charged and not cur in phase.completed_charges:
		return [{"type": "COMPLETE_UNIT_CHARGE", "actor_unit_id": str(cur), "player": active}]
	return [{"type": "END_CHARGE", "player": active}]

## The first eligible HI unit (StratagemManager's 11e list, sorted) with a target for `mode`.
func _pick_hi_unit(phase, player: int, mode: String) -> String:
	var ids: Array = []
	for e in SM.get_heroic_intervention_eligible_units_11e(player):
		ids.append(str(e.get("unit_id", "")))
	ids.sort()
	var into := mode == "into_the_fray"
	for uid in ids:
		if phase._closest_hi_target_11e(uid, player, 6.0 if into else 12.0, not into) != "":
			return uid
	return ""

## PhaseManager._on_phase_completed (held): the Custodes phase_end window first
## (BasePhase.cus11e_open_phase_end_window); a window waiting for a decision keeps the phase
## open, and its resume completes the phase again.
func _on_completed(phase) -> void:
	if phase.cus11e_open_phase_end_window():
		return
	_phase_done = true

func _counter() -> int:
	return int(RE.RNGService._test_seed_counter)

const DICE_KEYS := ["context", "unit_id", "rolls", "total", "charge_bonus", "charge_failed", "targets", "min_distance", "source", "mode", "uncapped_total", "capped"]

func _digest(phase) -> Dictionary:
	var units := {}
	for uid in GS.state.units:
		var u: Dictionary = GS.state.units[uid]
		var models: Array = []
		for m in u.get("models", []):
			models.append({"alive": m.get("alive", true), "current_wounds": m.get("current_wounds", null), "position": m.get("position", null)})
		units[str(uid)] = {"models": models, "flags": u.get("flags", {}).duplicate(true)}
	var window := {}
	if phase.has_pending_stratagem_window():
		var pend: Dictionary = phase.get_pending_stratagem_window()
		var offers: Array = []
		for o in pend.get("offers", []):
			var tg: Array = []
			for t in o.get("targets", []):
				tg.append(str(t.get("unit_id", "")))
			offers.append({"stratagem_id": str(o.get("stratagem_id", "")), "targets": tg})
		window = {"window_id": str(pend.get("window_id", "")), "player": int(pend.get("player", 0)), "offers": offers}
	var dice: Array = []
	for i in range(_dice_seen, phase.dice_log.size()):
		var d = phase.dice_log[i]
		var e := {}
		for k in DICE_KEYS:
			e[k] = d.get(k, null) if d is Dictionary else null
		dice.append(e)
	_dice_seen = phase.dice_log.size()
	# pending_charges without Godot's wall-clock declared_at (the engine keeps a counter there).
	var pending := {}
	for uid in phase.pending_charges:
		var pc: Dictionary = phase.pending_charges[uid]
		pending[str(uid)] = {"targets": pc.get("targets", null), "declared_targets": pc.get("declared_targets", null),
			"distance": pc.get("distance", null), "dice_rolls": pc.get("dice_rolls", null), "selectable_targets": pc.get("selectable_targets", null)}
	var hpc: Dictionary = phase.heroic_intervention_pending_charge
	var hi_pending := {}
	if not hpc.is_empty():
		hi_pending = {"targets": hpc.get("targets", null), "mode": hpc.get("mode", null), "distance": hpc.get("distance", null), "dice_rolls": hpc.get("dice_rolls", null)}
	var failed: Array = []
	for f in phase.failed_charge_attempts:
		failed.append({"unit_id": str(f.get("unit_id", "")), "primary_category": str(f.get("primary_category", "")), "roll": f.get("roll", null), "target_ids": f.get("target_ids", null)})
	var cur = phase.current_charging_unit
	var members := {
		"current_charging_unit": "" if cur == null else str(cur),
		"units_that_charged": phase.units_that_charged.duplicate(),
		"completed_charges": phase.completed_charges.duplicate(),
		"pending_charges": pending,
		"failed_charge_attempts": failed,
		"awaiting_reroll_decision": bool(phase.awaiting_reroll_decision),
		"reroll_pending_unit_id": str(phase.reroll_pending_unit_id),
		"awaiting_ability_reroll": bool(phase.awaiting_ability_reroll),
		"awaiting_fire_overwatch": bool(phase.awaiting_fire_overwatch),
		"awaiting_overwatch_decision": bool(phase.awaiting_overwatch_decision),
		"awaiting_tank_shock": bool(phase.awaiting_tank_shock),
		"awaiting_heroic_intervention": bool(phase.awaiting_heroic_intervention),
		"heroic_intervention_player": int(phase.heroic_intervention_player),
		"heroic_intervention_unit_id": str(phase.heroic_intervention_unit_id),
		"heroic_intervention_charging_unit_id": str(phase.heroic_intervention_charging_unit_id),
		"heroic_intervention_pending_charge": hi_pending,
		"_hi_end_phase_offered": bool(phase._hi_end_phase_offered),
		"_hi_pending_phase_complete": bool(phase._hi_pending_phase_complete),
		"_cus11e_charge_end_done": bool(phase._cus11e_charge_end_done),
		"_cus11e_selfless_pending": bool(phase._cus11e_selfless_pending),
	}
	return {"units": units, "cp": {"1": int(GS.state.players["1"].cp), "2": int(GS.state.players["2"].cp)},
		"window": window, "members": members, "dice": dice, "rng_counter": _counter(), "phase_done": _phase_done,
		"phase": int(GS.state.meta.phase)}
