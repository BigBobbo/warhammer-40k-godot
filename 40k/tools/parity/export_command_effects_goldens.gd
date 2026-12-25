extends SceneTree

# Parity oracle for the Orks / Custodes COMMAND-phase rule effects (session Z3, Orks / Custodes SHOOTING +
# COMMAND rule-effect parity; the Command-phase twin of export_shooting_effects_goldens.gd / Y6's
# export_shooting_goldens.gd): Godot's real CommandPhase, entered through PhaseManager on the Orks 11e /
# Custodes C5 test saves, driven by CommandPhase.execute_action as a player drives it.
#
# A case = a save fixture, data-only prep (detachments, models removed to put units below half strength,
# flags, CP; both players' secondary missions in fixed mode so the entry draws no card and asks no
# when-drawn question), the Command phase entry (PhaseManager.transition_to_phase: the start-of-Command
# steps — battle-round resets with Da Boss / Aquila Commander +1CP, CP gain, battle-shock clear, the
# units that must test, objectives, Waaagh! / Martial Ka'tah readied / Custodes detachment refreshes),
# phase completion held, then a deterministic autoplay to the end of the phase: the case's own actions
# (CALL_WAAAGH, ...), stratagem windows answered (used as the case says, else declined), the Command
# Re-roll on a failed test declined, every battle-shock test (CommandPhase.get_available_actions' own
# BATTLE_SHOCK_TEST entries, in order), then END_COMMAND. Recorded: every action executed (concrete), its
# success / error, and after each a digest: every unit's models (alive, current_wounds) and flags, the
# players (CP), the pending stratagem window (id, player, offers + targets), the CommandPhase members
# (_units_needing_test, _units_tested, _units_auto_passed, the re-roll prompt, _bss_window_opened), the
# Waaagh! state (faction_ability_manager), the RNG test-seed counter and whether the phase completed.
#
# Usage (repo root; refuses a dirty 40k/ unless --allow-dirty):
#   export PATH="$HOME/bin:$PATH"
#   godot --headless --path 40k -s tools/parity/export_command_effects_goldens.gd -- \
#       --out=$PWD/web/packages/engine/test/fixtures/godot-command-effects-goldens.json
#   gzip -9 -n -f web/packages/engine/test/fixtures/godot-command-effects-goldens.json
#
# Pure tooling: changes no game behaviour, writes nothing into res:// (the save fixtures are staged
# into user://saves/ the way the Godot tests stage them).

const Lib = preload("res://tools/parity/data_goldens_lib.gd")
const PHASE_COMMAND := 6
const TEST_SEED := 4242
const MAX_STEPS := 80

var _out_path := ""
var _allow_dirty := false
var _verbose := false
var _probe := false
var _only := ""
var _frames := 0
var _done := false
var GS
var PM
var SM
var RE
var _phase_done := false

func _initialize() -> void:
	for a in OS.get_cmdline_user_args():
		var s := str(a)
		if s.begins_with("--out="):
			_out_path = s.split("=", true, 1)[1]
		elif s == "--allow-dirty":
			_allow_dirty = true
		elif s == "--verbose":
			_verbose = true
		elif s == "--probe":
			_probe = true
		elif s.begins_with("--only="):
			_only = s.split("=", true, 1)[1]
	if _out_path == "":
		_out_path = "user://parity/godot-command-effects-goldens.json"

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

const ORK_DETACHMENTS := ["War Horde", "Madcap Meks", "Wurrband", "Runt Swarm", "Wreckas", "Brute Bosses", "Bully Boyz", "Da Big Hunt", "Dread Mob", "Shoota Boyz", "Flyboyz", "Kult of Speed", "Blitz Brigade", "Green Tide", "Taktikal Brigade"]
const CUSTODES_DETACHMENTS := ["Shield Host", "Lions of the Emperor", "Talons of the Emperor", "Auric Champions", "Null Maiden Vigil", "Solar Spearhead", "Guardians of the Throne", "Emperor’s Chosen", "Aquilan Shield", "Dread Host", "Honoured Companions", "Might of the Moritoi", "Shadowkeepers", "Solar Watch"]
# Units put below half strength (models removed from the end of the unit) so the Battle-shock step tests them.
const ORK_KILLS := {"U_BOYZ_B": 6, "U_KOMMANDOS_A": 6, "U_GRETCHIN_C": 6, "U_DEFFKOPTAS_A": 2}
const CUS_KILLS := {"U_CUSTODIAN_GUARD_A": 2, "U_PROSECUTORS_A": 3, "U_WITCHSEEKERS_A": 3}

func _cases() -> Array:
	var out: Array = []
	for d in ORK_DETACHMENTS:
		out.append({"name": "ork_command_" + str(d).to_lower().replace(" ", "_"), "fixture": "ork11e_orks_active",
			"prep": {"detachments": {"1": d}, "kill": ORK_KILLS}})
	for d in CUSTODES_DETACHMENTS:
		out.append({"name": "custodes_command_" + str(d).to_lower().replace(" ", "_").replace("’", ""), "fixture": "cus11e_c5_active",
			"prep": {"detachments": {"1": d}, "kill": CUS_KILLS}})
	# Used / declined / refused variants (the cases above decline every window and re-roll).
	var ok := {"1": "War Horde"}
	out.append({"name": "ork_call_waaagh", "fixture": "ork11e_orks_active", "prep": {"detachments": ok, "kill": ORK_KILLS},
		"actions": [{"type": "CALL_WAAAGH"}, {"type": "CALL_WAAAGH"}]})
	out.append({"name": "ork_bully_boyz_da_boss_is_watchin", "fixture": "ork11e_orks_active", "prep": {"detachments": {"1": "Bully Boyz"}, "kill": ORK_KILLS},
		"actions": [{"type": "CALL_WAAAGH"}, {"type": "CALL_WAAAGH"}, {"type": "CALL_WAAAGH"}]})
	out.append({"name": "ork_breakin_heads_used", "fixture": "ork11e_orks_active", "prep": {"detachments": ok, "kill": ORK_KILLS},
		"use": {"unit_battle_shocked": {"id": "faction_ork_war_horde_breakin_heads", "target": "U_BOYZ_B"}}})
	out.append({"name": "ork_breakin_heads_no_cp", "fixture": "ork11e_orks_active", "prep": {"detachments": ok, "kill": ORK_KILLS}, "cp_after_entry": {"1": 0},
		"use": {"unit_battle_shocked": {"id": "faction_ork_war_horde_breakin_heads", "target": "U_BOYZ_B"}}})
	out.append({"name": "ork_command_reroll_used", "fixture": "ork11e_orks_active", "prep": {"detachments": ok, "kill": ORK_KILLS}, "reroll": true})
	out.append({"name": "ork_insane_bravery", "fixture": "ork11e_orks_active", "prep": {"detachments": ok, "kill": ORK_KILLS},
		"actions": [{"type": "USE_STRATAGEM", "stratagem_id": "insane_bravery", "target_unit_id": "U_KOMMANDOS_A"}, {"type": "USE_STRATAGEM", "stratagem_id": "insane_bravery", "target_unit_id": "U_GRETCHIN_C"}]})
	out.append({"name": "ork_no_bss_step_begin", "fixture": "ork11e_orks_active", "prep": {"detachments": ok, "kill": ORK_KILLS}, "no_begin": true})
	out.append({"name": "ork_nothing_below_half", "fixture": "ork11e_orks_active", "prep": {"detachments": ok}})
	var sh := {"1": "Shield Host"}
	out.append({"name": "custodes_conservai_used", "fixture": "cus11e_c5_active", "prep": {"detachments": sh, "kill": CUS_KILLS},
		"use": {"command_phase_main": {"id": "cus11e_katah_conservai", "target": "U_CUSTODIAN_GUARD_A"}}})
	out.append({"name": "custodes_war_cry_used", "fixture": "cus11e_c5_active", "prep": {"detachments": sh, "kill": CUS_KILLS},
		"use": {"ork11e_war_cry": {"id": "ork11e_rule_war_cry"}}})
	out.append({"name": "custodes_auric_dreadful_foe_used", "fixture": "cus11e_c5_active", "prep": {"detachments": {"1": "Auric Champions"}, "kill": CUS_KILLS},
		"use": {"command_phase_main": {"id": "cus11e_rule_dreadful_foe", "target": "U_BOYZ_B"}}})
	out.append({"name": "custodes_command_reroll_used", "fixture": "cus11e_c5_active", "prep": {"detachments": sh, "kill": CUS_KILLS}, "reroll": true})
	out.append({"name": "custodes_insane_bravery", "fixture": "cus11e_c5_active", "prep": {"detachments": sh, "kill": CUS_KILLS},
		"actions": [{"type": "USE_STRATAGEM", "stratagem_id": "insane_bravery", "target_unit_id": "U_WITCHSEEKERS_A"}]})
	out.append({"name": "custodes_nothing_below_half", "fixture": "cus11e_c5_active", "prep": {"detachments": sh}})
	_batch_2(out)
	if _only != "":
		return out.filter(func(c): return Array(_only.split(",")).any(func(pre): return str(c.name).begins_with(pre)))
	return out

## Batch 2: the rules no batch-1 save offered (gen_ork11e_z3_fixtures.gd, the WP-O6 / WP-C7 ability fixtures).
func _batch_2(out: Array) -> void:
	# Ork Command-phase datasheet abilities (Crude Surgery, Fix Dat Armour Up, Push Dat Bit Back In, Full
	# Throttle, Shokk Attack Engine, That'll Learn Ya): the WP-O6 command board, windows declined.
	out.append({"name": "z3_ab_command_declined", "fixture": "ork11e_ab_command", "prep": {}})
	# MOB MENTALITY (Green Tide): Boyz C (20 models), Boyz D below half strength.
	out.append({"name": "z3_mob_mentality_declined", "fixture": "ork11e_z3_mob_mentality", "prep": {}})
	# Sword of the Throne (battle round 1, Command phase start).
	out.append({"name": "z3_sword_of_the_throne_declined", "fixture": "cus11e_c7_round1", "prep": {}})
	# Neutronium Cascade Mine (Venatari within 3" of Gretchin C) at the Command phase start.
	out.append({"name": "z3_neutronium_declined", "fixture": "cus11e_c7_fight", "prep": {}})
	# Da Boss for the active Ork player (Warboss warlord), and the secondary missions in tactical mode (draws).
	out.append({"name": "z3_da_boss_active", "fixture": "cus11e_c5_reactive", "prep": {}})
	out.append({"name": "z3_tactical_orks", "fixture": "ork11e_orks_active", "prep": {"tactical": true, "kill": ORK_KILLS}})
	out.append({"name": "z3_tactical_custodes", "fixture": "cus11e_c5_active", "prep": {"tactical": true, "kill": CUS_KILLS}})
	# Used variants.
	for ab in ["crude_surgery", "fix_dat_armour_up", "push_dat_bit_back_in", "full_throttle"]:
		out.append({"name": "z3_ab_" + ab, "fixture": "ork11e_ab_command", "prep": {}, "use": {"battle_shock_step_start": {"id": "ork11e_ab_" + ab}}})
	for v in ["shokk", "pulse"]:
		out.append({"name": "z3_ab_full_throttle_" + v, "fixture": "ork11e_ab_command", "prep": {},
			"use": {"battle_shock_step_start": {"id": "ork11e_ab_full_throttle", "variant": v}}})
	out.append({"name": "z3_ab_thatll_learn_ya", "fixture": "ork11e_ab_command", "prep": {"rng_burn": 2},
		"use": {"unit_battle_shocked": {"id": "ork11e_ab_thatll_learn_ya"}}})
	out.append({"name": "z3_ab_shokk_attack_engine", "fixture": "ork11e_ab_command", "prep": {},
		"use": {"battle_shock_step_start": [{"id": "ork11e_ab_full_throttle", "variant": "shokk"}, {"id": "ork11e_ab_shokk_attack_engine"}]}})
	# rng_burn 2: Gretchin A fail their test (That'll Learn Ya offered).
	out.append({"name": "z3_ab_thatll_learn_ya_declined", "fixture": "ork11e_ab_command", "prep": {"rng_burn": 2}})
	out.append({"name": "z3_mob_mentality_used", "fixture": "ork11e_z3_mob_mentality", "prep": {},
		"use": {"battle_shock_step_start": {"id": "faction_ork_green_tide_mob_mentality", "target": "U_BOYZ_C"}}})
	out.append({"name": "z3_mob_mentality_no_cp", "fixture": "ork11e_z3_mob_mentality", "prep": {}, "cp_after_entry": {"1": 0},
		"use": {"battle_shock_step_start": {"id": "faction_ork_green_tide_mob_mentality", "target": "U_BOYZ_C"}}})
	out.append({"name": "z3_sword_of_the_throne_used", "fixture": "cus11e_c7_round1", "prep": {},
		"use": {"phase_start": {"id": "cus11e_ab_sword_of_the_throne"}}})
	out.append({"name": "z3_neutronium_used", "fixture": "cus11e_c7_fight", "prep": {},
		"use": {"phase_start": {"id": "cus11e_ab_neutronium_cascade_mine"}}})
	# GILDED CHAMPION (Auric Champions, panel, any phase): Trajann's Moment Shackle already spent this
	# battle; the stratagem gives it back (offered again from the next phase that offers it).
	var gc := {"detachments": {"1": "Auric Champions"}, "flags": {"U_TRAJANN_A": {"moment_shackle_used": true}}}
	out.append({"name": "z4_gilded_champion", "fixture": "cus11e_c5_active", "prep": gc,
		"actions": [{"type": "USE_STRATAGEM", "stratagem_id": "faction_ac_auric_champions_gilded_champion", "target_unit_id": "U_TRAJANN_A"}]})
	out.append({"name": "z4_gilded_champion_declined", "fixture": "cus11e_c5_active", "prep": gc})

# ── run ──────────────────────────────────────────────────────────────────

func _run() -> int:
	var commit := Lib.git_commit()
	if commit.ends_with("-dirty") and not _allow_dirty:
		push_error("[CommandGoldens] 40k/ has local changes (%s); refusing (pass --allow-dirty to override)" % commit)
		return 3
	GameConstants.edition = 11
	GS = root.get_node("GameState")
	PM = root.get_node("PhaseManager")
	SM = root.get_node("StratagemManager")
	RE = load("res://autoloads/RulesEngine.gd")
	var ai = root.get_node_or_null("AIPlayer")
	if ai != null:
		ai.enabled = false
	# Mortal wounds (BREAKIN' HEADS) allocate lowest index first: the defender-control default.
	var ss = root.get_node_or_null("SettingsService")
	if ss != null:
		ss.auto_allocate_wounds = false
	var cases: Array = []
	for c in _cases():
		cases.append(_run_case(c))
	RE.set_test_seed(-1)
	var out := {"header": Lib.header("command_effects", {"format": "w40k-command-effects-goldens", "format_version": 1, "test_seed": TEST_SEED, "auto_allocate_wounds": false}), "cases": cases}
	if not Lib.write_text(_out_path, Lib.to_json(out)):
		return 2
	print("[CommandGoldens] wrote %s (%d cases)" % [_out_path, cases.size()])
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
	# Both players' secondary missions in fixed mode: the Command entry draws no card.
	var smm = root.get_node_or_null("SecondaryMissionManager")
	if smm != null and not prep.get("tactical", false):
		for p in ["1", "2"]:
			smm._player_state[p]["mode"] = "fixed"
	# Models removed from the end of each unit (alive false, 0 wounds).
	var kill: Dictionary = prep.get("kill", {})
	for uid in kill:
		var models: Array = GS.state.units[uid].get("models", [])
		var n := int(kill[uid])
		var i := models.size() - 1
		while n > 0 and i >= 0:
			if models[i].get("alive", true):
				models[i]["alive"] = false
				models[i]["current_wounds"] = 0
				n -= 1
			i -= 1
	var cp: Dictionary = prep.get("cp", {})
	for p in cp:
		GS.state.players[str(p)]["cp"] = int(cp[p])
	var flags: Dictionary = prep.get("flags", {})
	for uid in flags:
		var f: Dictionary = GS.state.units[uid].get("flags", {})
		for k in flags[uid]:
			f[k] = flags[uid][k]
		GS.state.units[uid]["flags"] = f
	# RNG draws burnt before the entry (shifts the phase's dice: a failed test where the rule needs one).
	for i in range(int(prep.get("rng_burn", 0))):
		RE.make_rng()

func _run_case(c: Dictionary) -> Dictionary:
	_stage_fixture(str(c.fixture))
	GameConstants.edition = 11
	SM._usage_history = {"1": [], "2": []}
	SM.active_effects = []
	GS.state.players["1"]["cp"] = 6
	GS.state.players["2"]["cp"] = 6
	RE.set_test_seed(TEST_SEED)
	_apply_prep(c.get("prep", {}))
	var pre_counter := _counter()
	PM.transition_to_phase(PHASE_COMMAND)
	var phase = PM.get_current_phase_instance()
	# CP set after the entry's CP gain (the refused-for-CP variants).
	var cpa: Dictionary = c.get("cp_after_entry", {})
	for p in cpa:
		GS.state.players[str(p)]["cp"] = int(cpa[p])
	_phase_done = false
	if phase.phase_completed.is_connected(PM._on_phase_completed):
		phase.phase_completed.disconnect(PM._on_phase_completed)
	phase.phase_completed.connect(func(): _on_completed(phase))
	var rec := {"name": str(c.name), "fixture": str(c.fixture), "prep": c.get("prep", {}).duplicate(true),
		"use": c.get("use", {}).duplicate(true), "actions": c.get("actions", []).duplicate(true),
		"cp_after_entry": c.get("cp_after_entry", {}).duplicate(true), "reroll": bool(c.get("reroll", false)), "no_begin": bool(c.get("no_begin", false)),
		"test_seed": TEST_SEED, "rng_counter_before_command": pre_counter, "entry": _digest(phase), "steps": []}
	var steps: Array = rec.steps
	var guard := 0
	if _verbose:
		print("[CommandGoldens] case %s" % str(c.name))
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
			if _verbose:
				var d: Dictionary = step.digest
				print("  %s %s ok=%s err=%s win=%s cp=%s" % [str(action.get("type", "")), str(action.get("unit_id", action.get("stratagem_id", action.get("window_id", "")))),
					str(step.success), str(step.error).substr(0, 120), str(d.window.get("window_id", "")) + "/" + str(d.window.get("player", "")) + str(d.window.get("offers", [])).substr(0, 300), str(d.players)])
			if _phase_done:
				break
	rec["phase_done"] = _phase_done
	if not _phase_done:
		push_error("[CommandGoldens] case %s: the Command phase did not complete (%d steps)" % [str(c.name), steps.size()])
	return rec

## The next action(s) of the scripted autoplay (CommandPhase members, Godot's own queries).
func _next_actions(phase, c: Dictionary) -> Array:
	if phase.has_pending_stratagem_window():
		var pend: Dictionary = phase.get_pending_stratagem_window()
		var wid := str(pend.get("window_id", ""))
		var player := int(pend.get("player", 0))
		# A list = several uses in this window, in order (each once).
		var wv = c.get("use", {}).get(wid, {})
		var want: Dictionary = (wv[0] if not wv.is_empty() else {}) if wv is Array else wv
		if not want.is_empty():
			for o in pend.get("offers", []):
				var sid := str(o.get("stratagem_id", ""))
				var s = SM.get_stratagem(sid)
				if want.has("id") and sid != str(want.id):
					continue
				if want.has("csv") and str(s.get("csv_id", "")) != str(want.csv):
					continue
				for t in o.get("targets", []):
					var tgt := str(t.get("unit_id", ""))
					if str(want.get("target", "")) != "" and tgt != str(want.target):
						continue
					if wv is Array:
						wv.pop_front()
						if wv.is_empty():
							c.use.erase(wid)
					else:
						c.use.erase(wid)  # once per case
					var use := {"type": "USE_WINDOW_STRATAGEM", "player": player, "window_id": wid, "stratagem_id": sid, "target_unit_id": tgt}
					if want.has("variant"):
						use["context"] = {"variant_id": str(want.variant)}
					# An option to pick (variants + require_variant): a try without it (refused), then the case's
					# variant or the first one offered.
					var vs: Array = t.get("variants", [])
					if not want.has("variant") and bool(want.get("retry", true)) and bool(t.get("require_variant", false)) and not vs.is_empty():
						var with_variant := use.duplicate(true)
						with_variant["context"] = {"variant_id": str(vs[0].get("id", ""))}
						return [use, with_variant]
					var sec = t.get("secondary", null)
					if sec is Dictionary and not sec.get("options", []).is_empty():
						# A try without the secondary choice (refused), then the first option offered.
						var with_choice := use.duplicate(true)
						var cx: Dictionary = with_choice.get("context", {})
						cx["secondary_id"] = str(sec.options[0].get("id", ""))
						with_choice["context"] = cx
						return [use, with_choice]
					return [use]
		return [{"type": "DECLINE_WINDOW_STRATAGEM", "player": player, "window_id": wid}]
	var active := int(GS.get_active_player())
	if phase._awaiting_reroll_decision:
		if c.get("reroll", false) and not c.has("_rerolled"):
			c["_rerolled"] = true
			return [{"type": "USE_COMMAND_REROLL", "player": active, "unit_id": str(phase._reroll_pending_unit_id)}]
		return [{"type": "DECLINE_COMMAND_REROLL", "player": active, "unit_id": str(phase._reroll_pending_unit_id)}]
	# The case's own actions, in order, once each.
	if not c.has("_acted"):
		c["_acted"] = 0
	var scripted: Array = c.get("actions", [])
	if int(c._acted) < scripted.size():
		var a: Dictionary = scripted[int(c._acted)].duplicate(true)
		c["_acted"] = int(c._acted) + 1
		if not a.has("player"):
			a["player"] = active
		return [a]
	# The roll call starts the Battle-shock step (the UI's BEGIN_BATTLE_SHOCK_STEP), once.
	if not c.get("no_begin", false) and not c.has("_begun") and not phase._units_needing_test.is_empty():
		c["_begun"] = true
		return [{"type": "BEGIN_BATTLE_SHOCK_STEP", "player": active}]
	# Every battle-shock test Godot lists, in order.
	for a in phase.get_available_actions():
		if str(a.get("type", "")) == "BATTLE_SHOCK_TEST":
			var t := {"type": "BATTLE_SHOCK_TEST", "unit_id": str(a.get("unit_id", "")), "player": active}
			return [t]
	return [{"type": "END_COMMAND", "player": active}]

## PhaseManager._on_phase_completed (held): the Custodes phase_end window first
## (BasePhase.cus11e_open_phase_end_window, as export_shooting_goldens.gd); a window waiting for a
## decision keeps the phase open, and its resume completes the phase again.
func _on_completed(phase) -> void:
	if phase.cus11e_open_phase_end_window():
		return
	_phase_done = true

func _counter() -> int:
	return int(RE.RNGService._test_seed_counter)

func _digest(phase) -> Dictionary:
	var units := {}
	for uid in GS.state.units:
		var u: Dictionary = GS.state.units[uid]
		var models: Array = []
		for m in u.get("models", []):
			models.append({"alive": m.get("alive", true), "current_wounds": m.get("current_wounds", null)})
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
	var players := {}
	for p in ["1", "2"]:
		players[p] = {"cp": int(GS.state.players[p].get("cp", 0))}
	var members := {
		"_units_needing_test": phase._units_needing_test.duplicate(),
		"_units_tested": phase._units_tested.duplicate(),
		"_units_auto_passed": phase._units_auto_passed.duplicate(),
		"_awaiting_reroll_decision": bool(phase._awaiting_reroll_decision),
		"_reroll_pending_unit_id": str(phase._reroll_pending_unit_id),
		"_reroll_pending_roll": phase._reroll_pending_roll.duplicate(true),
		"_bss_window_opened": bool(phase._bss_window_opened),
	}
	var secondary := {}
	var smm = root.get_node_or_null("SecondaryMissionManager")
	if smm != null:
		for p in ["1", "2"]:
			var st: Dictionary = smm._player_state.get(p, {})
			var act: Array = []
			for m in st.get("active", []):
				act.append(str(m.get("id", "")) if m is Dictionary else str(m))
			secondary[p] = {"mode": str(st.get("mode", "")), "deck": Array(st.get("deck", [])).map(func(x): return str(x)),
				"active": act, "discard": Array(st.get("discard", [])).map(func(x): return str(x))}
	return {"units": units, "players": players, "window": window, "members": members, "secondary": secondary,
		"faction_ability_manager": GS.state.get("faction_ability_manager", {}).duplicate(true),
		"rng_counter": _counter(), "phase_done": _phase_done, "phase": int(GS.state.meta.phase)}
