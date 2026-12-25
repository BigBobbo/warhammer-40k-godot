extends SceneTree

# Parity oracle for the Fight phase (session Y6, fight parity audit,
# .llm/fight-parity-audit.md): Godot's real FightPhase, entered through
# PhaseManager on the Orks / Custodes test saves, driven by FightPhase.execute_action
# exactly as a player (or the network) drives it. Covers what no Godot test or
# recording drives:
#   - SWEEPING_ADVANCE (Custodes, 12.09) and ACROBATIC_ESCAPE (D6 escape move)
#   - one Fight-phase stratagem per Orks / Custodes detachment without one in the
#     Godot tests: TOO ARROGANT TO DIE (Bully Boyz, Fight On Death),
#     FLYIN' HEADBUTT (Flyboyz), INFESTED WAR ZONE (Runt Swarm),
#     VICTORY BEFORE DEATH (Grav-Assault Force), SUPERHUMAN FOCUS (Emperor's Chosen)
#   - APPLY_MELEE_SAVES with the 11e overlay summary and its save Command Re-roll
#     (audit E-1)
#
# A case = a save fixture, data-only prep (detachments, unit placements in
# inches, flags, abilities added, CP), the phase entry (COMMAND -> FIGHT, phase
# completion held like the Godot tests' _no_phase_advance), a scripted prefix
# and a deterministic autoplay to the end of the phase. Recorded: every action
# FightPhase.execute_action ran (concrete, so the engine replays the same
# list), its success / error, and after each a digest: every unit's models
# (alive, current_wounds, position) and flags, the players' CP, the pending
# stratagem window (id, player, offers), the phase members the flow turns on,
# the dice_log contexts added, the RNG test-seed counter and whether the phase
# completed.
#
# Usage (repo root; refuses a dirty 40k/ unless --allow-dirty):
#   export PATH="$HOME/bin:$PATH"
#   godot --headless --path 40k -s tools/parity/export_fight_goldens.gd -- \
#       --out=$PWD/web/packages/engine/test/fixtures/godot-fight-goldens.json
#   gzip -9 -n -f web/packages/engine/test/fixtures/godot-fight-goldens.json
#
# Pure tooling: changes no game behaviour, writes nothing into res:// (the save
# fixtures are staged into user://saves/ the way the Godot tests stage them).

const Lib = preload("res://tools/parity/data_goldens_lib.gd")
const PHASE_COMMAND := 6
const PHASE_FIGHT := 10
const PX := 40.0
const TEST_SEED := 4242
const MAX_STEPS := 120

var _out_path := ""
var _allow_dirty := false
var _frames := 0
var _done := false
var GS
var PM
var SM
var RE
var _phase_done := false
var _dice_seen := 0

func _initialize() -> void:
	for a in OS.get_cmdline_user_args():
		var s := str(a)
		if s.begins_with("--out="):
			_out_path = s.split("=", true, 1)[1]
		elif s == "--allow-dirty":
			_allow_dirty = true
	if _out_path == "":
		_out_path = "user://parity/godot-fight-goldens.json"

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

func _cases() -> Array:
	var out: Array = []
	# TOO ARROGANT TO DIE (Bully Boyz): Custodian Guard A (Fights First) attack the Boyz; the
	# Boyz' owner answers enemy_targets_unit_fight with the stratagem (Fight On Death), then the
	# phase plays out (kept models fight, removal at the end of the phase).
	out.append({"name": "tatd_fight_on_death", "fixture": "ork11e_orks_active",
		"prep": {"detachments": {"1": "Bully Boyz"},
			"flags": {"U_CUSTODIAN_GUARD_A": {"fights_first": true, "charged_this_turn": true}}},
		"use": {"enemy_targets_unit_fight": "too-arrogant-to-die-bully-boyz"}})
	# ORKS IS NEVER BEATEN (War Horde) on the same board: the Godot test's E section, played to the end.
	out.append({"name": "oinb_fight_on_death", "fixture": "ork11e_orks_active",
		"prep": {"detachments": {"1": "War Horde"},
			"flags": {"U_CUSTODIAN_GUARD_A": {"fights_first": true, "charged_this_turn": true}}},
		"use": {"enemy_targets_unit_fight": "orks-is-never-beaten-war-horde"}})
	# INFESTED WAR ZONE (Runt Swarm): the Allarus Custodians (charged, Fights First) destroy the
	# last two Gretchin (enemy_unit_has_attacked, destroyed_unit_ids), placed apart at y 55-57".
	out.append({"name": "infested_war_zone", "fixture": "ork11e_orks_active",
		"prep": {"detachments": {"1": "Runt Swarm"},
			"place": {"U_ALLARUS_CUSTODIANS_A": {"x": 30.0, "y": 55.0, "dx": 1.8}, "U_GRETCHIN_C": {"x": 30.0, "y": 56.8, "dx": 1.2, "n": 2}},
			"alive": {"U_GRETCHIN_C": 2},
			"flags": {"U_ALLARUS_CUSTODIANS_A": {"fights_first": true, "charged_this_turn": true}}},
		"targets": {"U_ALLARUS_CUSTODIANS_A": "U_GRETCHIN_C"},
		"use": {"enemy_unit_has_attacked": "infested-war-zone-runt-swarm"}})
	# FLYIN' HEADBUTT (Flyboyz): the Dakkajet (1 wound left) destroyed by the Allarus Custodians
	# (given FLY so they may fight an AIRCRAFT), placed apart at y 52-56".
	out.append({"name": "flyin_headbutt", "fixture": "ork11e_orks_active",
		"prep": {"detachments": {"1": "Flyboyz"},
			"place": {"U_ALLARUS_CUSTODIANS_A": {"x": 30.0, "y": 52.0, "dx": 1.8}, "U_DAKKAJET_A": {"x": 33.6, "y": 55.5}},
			"wounds": {"U_DAKKAJET_A": 1},
			"keywords": {"U_ALLARUS_CUSTODIANS_A": ["FLY"]},
			"flags": {"U_ALLARUS_CUSTODIANS_A": {"fights_first": true, "charged_this_turn": true}}},
		"targets": {"U_ALLARUS_CUSTODIANS_A": "U_DAKKAJET_A"},
		"use": {"unit_destroyed": "flyin-headbutt-flyboyz"}})
	# VICTORY BEFORE DEATH (Grav-Assault Force) and SUPERHUMAN FOCUS (Emperor's Chosen): the
	# Custodes army (P1) of the C5 save, its Custodian Guard A fighting the Boyz.
	out.append({"name": "victory_before_death", "fixture": "cus11e_c5_active",
		"prep": {"detachments": {"1": "Grav-Assault Force"},
			"alive": {"U_CUSTODIAN_GUARD_A": 1}, "wounds": {"U_CUSTODIAN_GUARD_A": 1},
			"keywords": {"U_CUSTODIAN_GUARD_A": ["GRAV-ASSAULT"]},
			"objective_control": {"obj_nml_1": 1},
			"place": {"U_CUSTODIAN_GUARD_A": {"x": 12.5, "y": 22.0, "n": 1}, "U_BOYZ_B": {"x": 14.45, "y": 21.0, "dx": 0.0, "dy": 1.3}},
			"flags": {"U_BOYZ_B": {"fights_first": true, "charged_this_turn": true}}},
		"targets": {"U_BOYZ_B": "U_CUSTODIAN_GUARD_A"},
		"use": {"unit_destroyed": "victory-before-death-grav-assault-force"}})
	out.append({"name": "superhuman_focus", "fixture": "cus11e_c5_active",
		"prep": {"detachments": {"1": "Emperor’s Chosen"},
			"flags": {"U_CUSTODIAN_GUARD_A": {"fights_first": true, "charged_this_turn": true, "cus11e_readied": false}}},
		"use": {"phase_end": "superhuman-focus-emperors-chosen"}})
	# SWEEPING ADVANCE (12.09): Custodian Guard A given the ability; it fights the Boyz and is
	# offered the move at the end of the phase (a 1" move per model, after one over-range try).
	out.append({"name": "sweeping_advance", "fixture": "cus11e_c5_active",
		"prep": {"abilities": {"U_CUSTODIAN_GUARD_A": ["Sweeping Advance"]},
			"flags": {"U_CUSTODIAN_GUARD_A": {"fights_first": true, "charged_this_turn": true}}},
		"sweep": true})
	out.append({"name": "sweeping_advance_declined", "fixture": "cus11e_c5_active",
		"prep": {"abilities": {"U_CUSTODIAN_GUARD_A": ["Sweeping Advance"]},
			"flags": {"U_CUSTODIAN_GUARD_A": {"fights_first": true, "charged_this_turn": true}}},
		"sweep": false})
	# ACROBATIC ESCAPE: the Ork Boyz (engaged with Custodian Guard A at the end of the phase) given
	# the ability: the D6 roll at the end of the phase, then a 1" move per model.
	out.append({"name": "acrobatic_escape", "fixture": "cus11e_c5_active",
		"prep": {"abilities": {"U_BOYZ_B": ["Acrobatic Escape"]}, "wounds": {"U_BOYZ_B": 50},
			"flags": {"U_CUSTODIAN_GUARD_A": {"fights_first": true, "charged_this_turn": true}}},
		"acrobatic": true})
	# Z4-10 (Z4's web play-test d77c6c33a): the staged activation (ASSIGN, CONFIRM, ROLL_DICE without
	# fast_roll, CONTINUE_TO_WOUNDS / CONTINUE_TO_SAVES) with a second ASSIGN_ATTACKS sent after
	# ROLL_DICE (hits paused) and, once the activation is over, a CONFIRM_AND_RESOLVE_ATTACKS try.
	# Records get_available_actions after every step.
	out.append({"name": "late_assign_after_roll_dice", "fixture": "cus11e_c5_active",
		"prep": {"flags": {"U_CUSTODIAN_GUARD_A": {"fights_first": true, "charged_this_turn": true}}},
		"late_assign": true, "record_available": true})
	out.append({"name": "acrobatic_escape_declined", "fixture": "cus11e_c5_active",
		"prep": {"abilities": {"U_BOYZ_B": ["Acrobatic Escape"]}, "wounds": {"U_BOYZ_B": 50},
			"flags": {"U_CUSTODIAN_GUARD_A": {"fights_first": true, "charged_this_turn": true}}},
		"acrobatic": false})
	return out

# ── run ──────────────────────────────────────────────────────────────────

func _run() -> int:
	var commit := Lib.git_commit()
	if commit.ends_with("-dirty") and not _allow_dirty:
		push_error("[FightGoldens] 40k/ has local changes (%s); refusing (pass --allow-dirty to override)" % commit)
		return 3
	GameConstants.edition = 11
	GS = root.get_node("GameState")
	PM = root.get_node("PhaseManager")
	SM = root.get_node("StratagemManager")
	RE = load("res://autoloads/RulesEngine.gd")
	var ai = root.get_node_or_null("AIPlayer")
	if ai != null:
		ai.enabled = false
	var ss = root.get_node_or_null("SettingsService")
	if ss != null:
		ss.auto_allocate_wounds = true
	var cases: Array = []
	for c in _cases():
		cases.append(_run_case(c))
	cases.append(_apply_melee_saves_case())
	RE.set_test_seed(-1)
	var out := {"header": Lib.header("fight", {"format": "w40k-fight-goldens", "format_version": 1,
		"test_seed": TEST_SEED, "auto_allocate_wounds": true}), "cases": cases}
	if not Lib.write_text(_out_path, Lib.to_json(out)):
		return 2
	print("[FightGoldens] wrote %s (%d cases)" % [_out_path, cases.size()])
	return 0

func _stage_fixture(fixture: String) -> bool:
	var slm = root.get_node("SaveLoadManager")
	DirAccess.make_dir_recursive_absolute(ProjectSettings.globalize_path(slm.save_directory))
	for ext in [".w40ksave", ".meta"]:
		var src = "res://tests/saves/" + fixture + ext
		if FileAccess.file_exists(src):
			DirAccess.copy_absolute(ProjectSettings.globalize_path(src), ProjectSettings.globalize_path(slm.save_directory + fixture + ext))
	return slm.load_game(fixture)

func _apply_prep(prep: Dictionary) -> void:
	var dets: Dictionary = prep.get("detachments", {})
	for p in dets:
		GS.state.factions[str(p)]["detachment"] = str(dets[p])
		SM.load_faction_stratagems_for_player(int(p))
	var place: Dictionary = prep.get("place", {})
	for uid in place:
		var spec: Dictionary = place[uid]
		var models: Array = GS.state.units[uid].get("models", [])
		for i in range(models.size()):
			if i < int(spec.get("n", models.size())):
				models[i]["position"] = {"x": (float(spec.x) + i * float(spec.get("dx", 1.0))) * PX, "y": (float(spec.y) + i * float(spec.get("dy", 0.0))) * PX}
	var flags: Dictionary = prep.get("flags", {})
	for uid in flags:
		var f: Dictionary = GS.state.units[uid].get("flags", {})
		for k in flags[uid]:
			f[k] = flags[uid][k]
		GS.state.units[uid]["flags"] = f
	var alive: Dictionary = prep.get("alive", {})
	for uid in alive:
		var ms: Array = GS.state.units[uid].get("models", [])
		for i in range(ms.size()):
			if i >= int(alive[uid]):
				ms[i]["alive"] = false
				ms[i]["current_wounds"] = 0
	var wounds: Dictionary = prep.get("wounds", {})
	for uid in wounds:
		for m in GS.state.units[uid].get("models", []):
			if m.get("alive", true):
				m["current_wounds"] = int(wounds[uid])
	var kws: Dictionary = prep.get("keywords", {})
	for uid in kws:
		var kmeta: Dictionary = GS.state.units[uid].get("meta", {})
		var kl: Array = kmeta.get("keywords", [])
		for k in kws[uid]:
			if not str(k) in kl:
				kl.append(str(k))
		kmeta["keywords"] = kl
	# MissionManager.objective_control_state (the engine keeps it in state.mission_manager).
	var ctl: Dictionary = prep.get("objective_control", {})
	if not ctl.is_empty():
		var mm = root.get_node("MissionManager")
		for oid in ctl:
			mm.objective_control_state[str(oid)] = int(ctl[oid])
		if GS.state.has("mission_manager") and GS.state.mission_manager is Dictionary:
			var ocs: Dictionary = GS.state.mission_manager.get("objective_control_state", {})
			for oid in ctl:
				ocs[str(oid)] = int(ctl[oid])
			GS.state.mission_manager["objective_control_state"] = ocs
	var abilities: Dictionary = prep.get("abilities", {})
	for uid in abilities:
		var meta: Dictionary = GS.state.units[uid].get("meta", {})
		var abs: Array = meta.get("abilities", [])
		for name in abilities[uid]:
			abs.append({"name": str(name), "type": "Datasheet", "description": ""})
		meta["abilities"] = abs
		GS.state.units[uid]["meta"] = meta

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
	PM.transition_to_phase(PHASE_FIGHT)
	var phase = PM.get_current_phase_instance()
	_phase_done = false
	if phase.phase_completed.is_connected(PM._on_phase_completed):
		phase.phase_completed.disconnect(PM._on_phase_completed)
	phase.phase_completed.connect(func(): _on_completed(phase))
	_dice_seen = phase.dice_log.size()
	var rec := {"name": str(c.name), "fixture": str(c.fixture), "prep": c.get("prep", {}).duplicate(true), "use": c.get("use", {}).duplicate(true), "targets": c.get("targets", {}), "test_seed": TEST_SEED,
		"rng_counter_before_fight": pre_counter, "entry": _digest(phase), "steps": []}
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
			if bool(c.get("record_available", false)):
				var av: Array = []
				for a in phase.get_available_actions():
					av.append({"type": str(a.get("type", "")), "unit_id": str(a.get("unit_id", "")), "player": a.get("player", null)})
				step["available"] = av
			steps.append(step)
			if _phase_done:
				break
	rec["phase_done"] = _phase_done
	root.remove_child(phase) if phase.get_parent() == root else null
	return rec

## The next action(s) of the scripted autoplay (FightPhase members, Godot's own queries).
func _next_actions(phase, c: Dictionary) -> Array:
	if phase.has_pending_stratagem_window():
		var pend: Dictionary = phase.get_pending_stratagem_window()
		var wid := str(pend.get("window_id", ""))
		var player := int(pend.get("player", 0))
		var want := str(c.get("use", {}).get(wid, ""))
		if want != "":
			for o in pend.get("offers", []):
				var s = SM.get_stratagem(str(o.get("stratagem_id", "")))
				if str(s.get("csv_id", "")) == want and not o.get("targets", []).is_empty():
					var t0: Dictionary = o.targets[0]
					var tgt := str(t0.get("unit_id", ""))
					c.use.erase(wid)  # once per case
					var use := {"type": "USE_WINDOW_STRATAGEM", "player": player, "window_id": wid, "stratagem_id": str(o.stratagem_id), "target_unit_id": tgt}
					var sec = t0.get("secondary", null)
					if sec is Dictionary and not sec.get("options", []).is_empty():
						# A try without the secondary choice (refused: BasePhase reads action.get("context", {})),
						# then the choice the dialog asks for: the first option.
						var with_choice := use.duplicate(true)
						with_choice["context"] = {"secondary_id": str(sec.options[0].get("id", ""))}
						return [use, with_choice]
					return [use]
		return [{"type": "DECLINE_WINDOW_STRATAGEM", "player": player, "window_id": wid}]
	if phase.awaiting_sweeping_advance and not phase.sweeping_advance_pending_units.is_empty():
		var su: Dictionary = phase.sweeping_advance_pending_units[0]
		if bool(c.get("sweep", false)):
			return [_move_action("SWEEPING_ADVANCE", su, 30.0), _move_action("SWEEPING_ADVANCE", su, 1.0)]
		return [{"type": "DECLINE_SWEEPING_ADVANCE", "unit_id": str(su.unit_id), "player": int(su.player)}]
	if phase.awaiting_acrobatic_escape and not phase.acrobatic_escape_pending_units.is_empty():
		var au: Dictionary = phase.acrobatic_escape_pending_units[0]
		if bool(c.get("acrobatic", false)):
			return [_move_action("ACROBATIC_ESCAPE", au, 30.0), _move_action("ACROBATIC_ESCAPE", au, 1.0)]
		return [{"type": "DECLINE_ACROBATIC_ESCAPE", "unit_id": str(au.unit_id), "player": int(au.player)}]
	if phase.awaiting_counter_offensive:
		return [{"type": "DECLINE_COUNTER_OFFENSIVE", "player": _opponent(GS.get_active_player())}]
	for a in phase.get_available_actions():
		if str(a.get("type", "")) == "DECLINE_EPIC_CHALLENGE":
			return [a.duplicate(true)]
	if int(phase.pile_in_step_11e) == int(phase.PileInStep11e.ACTIVE):
		return [{"type": "END_PILE_IN", "player": int(phase.piling_in_player_11e)}]
	if int(phase.consolidation_step_11e) == int(phase.ConsolidationStep11e.ACTIVE):
		return [{"type": "END_CONSOLIDATION", "player": int(phase.consolidating_player_11e)}]
	if bool(c.get("late_assign", false)):
		var la = _late_assign_actions(phase, c)
		if not la.is_empty():
			return la
	# An activation is open (SELECT_FIGHTER ran; its window, if any, is answered): attack with
	# the unit's first melee weapon (by name) at its first eligible target, or skip it.
	var open_uid := str(phase.active_fighter_id)
	if open_uid != "":
		var p0 := int(GS.state.units.get(open_uid, {}).get("owner", GS.get_active_player()))
		var targets: Array = phase._get_eligible_melee_targets(open_uid).keys()
		targets.sort()
		var prefer := str(c.get("targets", {}).get(open_uid, ""))
		if prefer != "" and prefer in targets:
			targets = [prefer]
		var weapons: Array = []
		var by_model: Dictionary = RE.get_unit_melee_weapons(open_uid, GS.state)
		for mid in by_model:
			for w in by_model[mid]:
				if not str(w) in weapons:
					weapons.append(str(w))
		weapons.sort()
		if targets.is_empty() or weapons.is_empty() or c.get("_tried", {}).has(open_uid):
			return [{"type": "SKIP_UNIT", "unit_id": open_uid, "player": p0}]
		if not c.has("_tried"):
			c["_tried"] = {}
		c._tried[open_uid] = true
		return [{"type": "BATCH_FIGHT_ACTIONS", "player": p0, "sub_actions": [
			{"type": "ASSIGN_ATTACKS", "unit_id": open_uid, "target_id": str(targets[0]), "weapon_id": str(weapons[0]), "attacking_models": [], "player": p0},
			{"type": "CONFIRM_AND_RESOLVE_ATTACKS", "player": p0},
			{"type": "ROLL_DICE", "player": p0, "payload": {"fast_roll": true}}]}]
	if phase.sequencer_11e != null:
		var sel = phase.sequencer_11e.peek_selection(GS.state)
		if not sel.get("done", true) and not sel.get("candidates", []).is_empty():
			var cands: Array = sel.candidates.duplicate()
			cands.sort()
			return [{"type": "SELECT_FIGHTER", "unit_id": str(cands[0]), "player": int(sel.player)}]
	return [{"type": "END_FIGHT", "player": int(GS.get_active_player())}]

## Z4-10 script: the first activation, staged, with a late ASSIGN_ATTACKS after ROLL_DICE; then a
## CONFIRM_AND_RESOLVE_ATTACKS try once the activation is over (only when Godot still lists it).
func _late_assign_actions(phase, c: Dictionary) -> Array:
	var st := int(c.get("_la", 0))
	var open_uid := str(phase.active_fighter_id)
	var types: Array = []
	for a in phase.get_available_actions():
		types.append(str(a.get("type", "")))
	if st == 0 and open_uid != "" and phase.pending_attacks.is_empty() and phase.confirmed_attacks.is_empty():
		var p0 := int(GS.state.units.get(open_uid, {}).get("owner", GS.get_active_player()))
		var targets: Array = phase._get_eligible_melee_targets(open_uid).keys()
		targets.sort()
		var weapons: Array = []
		var by_model: Dictionary = RE.get_unit_melee_weapons(open_uid, GS.state)
		for mid in by_model:
			for w in by_model[mid]:
				if not str(w) in weapons:
					weapons.append(str(w))
		weapons.sort()
		if targets.is_empty() or weapons.is_empty():
			return []
		c["_la"] = 1
		c["_la_assign"] = {"type": "ASSIGN_ATTACKS", "unit_id": open_uid, "target_id": str(targets[0]), "weapon_id": str(weapons[0]), "attacking_models": [], "player": p0}
		c["_la_player"] = p0
		return [c._la_assign.duplicate(true), {"type": "CONFIRM_AND_RESOLVE_ATTACKS", "player": p0}]
	if st == 1 and "ROLL_DICE" in types:
		c["_la"] = 2
		return [{"type": "ROLL_DICE", "player": int(c._la_player)}]
	if st == 2 and "CONTINUE_TO_WOUNDS" in types:
		c["_la"] = 3
		return [c._la_assign.duplicate(true), {"type": "CONTINUE_TO_WOUNDS", "player": int(c._la_player)}]
	if st >= 2 and st < 4 and "CONTINUE_TO_SAVES" in types:
		c["_la"] = 3
		return [{"type": "CONTINUE_TO_SAVES", "player": int(c._la_player)}]
	if st == 3 and open_uid == "":
		c["_la"] = 4
		if "CONFIRM_AND_RESOLVE_ATTACKS" in types:
			return [{"type": "CONFIRM_AND_RESOLVE_ATTACKS", "player": int(c._la_player)}]
	return []

func _opponent(p: int) -> int:
	return 2 if int(p) == 1 else 1

## Every alive model moved `inches` straight up the board (y - inches); 30" is over any cap.
func _move_action(kind: String, pending: Dictionary, inches: float) -> Dictionary:
	var uid := str(pending.unit_id)
	var movements := {}
	var models: Array = GS.state.units[uid].get("models", [])
	for i in range(models.size()):
		var m = models[i]
		if not m.get("alive", true) or m.get("position", null) == null:
			continue
		movements[str(i)] = {"x": float(m.position.x), "y": float(m.position.y) - inches * PX}
	return {"type": kind, "unit_id": uid, "player": int(pending.player), "movements": movements}

## PhaseManager._on_phase_completed (held): the Custodes phase_end window first
## (BasePhase.cus11e_open_phase_end_window); a window waiting for a decision keeps the phase
## open, and its resume completes the phase again.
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
		dice.append(str(d.get("context", "")) if d is Dictionary else "")
	_dice_seen = phase.dice_log.size()
	var members := {
		"active_fighter_id": str(phase.active_fighter_id),
		"units_that_fought": phase.units_that_fought.duplicate(),
		"current_selecting_player": int(phase.current_selecting_player),
		"awaiting_melee_saves": bool(phase.awaiting_melee_saves),
		"awaiting_sweeping_advance": bool(phase.awaiting_sweeping_advance),
		"awaiting_acrobatic_escape": bool(phase.awaiting_acrobatic_escape),
		"pile_in_step_11e": int(phase.pile_in_step_11e),
		"consolidation_step_11e": int(phase.consolidation_step_11e),
	}
	return {"units": units, "cp": {"1": int(GS.state.players["1"].cp), "2": int(GS.state.players["2"].cp)},
		"window": window, "members": members, "dice": dice, "rng_counter": _counter(), "phase_done": _phase_done,
		"phase": int(GS.state.meta.phase)}

# ── APPLY_MELEE_SAVES with the 11e overlay summary (E-1) ────────────────

func _apply_melee_saves_case() -> Dictionary:
	var units := {"U_KOMMANDOS": _alloc_unit("U_KOMMANDOS", 1, 5, 300.0), "U_BOYZ": _alloc_unit("U_BOYZ", 2, 10, 900.0)}
	GS.state["units"] = units
	GS.state["players"] = {"1": {"cp": 3, "vp": 0}, "2": {"cp": 3, "vp": 0}}
	GS.state["meta"]["phase"] = PHASE_FIGHT
	GS.state["meta"]["active_player"] = 1
	SM._usage_history = {"1": [], "2": []}
	SM.active_effects = []
	var initial: Dictionary = GS.state.duplicate(true)
	var phase = load("res://phases/FightPhase.gd").new()
	root.add_child(phase)
	phase.game_state_snapshot = GS.create_snapshot()
	var members := {"active_fighter_id": "U_KOMMANDOS", "confirmed_attacks": [{"target": "U_BOYZ", "weapon_id": "choppa", "model_ids": ["m1"]}],
		"awaiting_melee_saves": true, "pending_melee_save_data": [_save_data(2)], "pending_melee_hit_wound_result": {}}
	for k in members:
		phase.set(k, members[k].duplicate(true) if members[k] is Dictionary or members[k] is Array else members[k])
	var summary: Dictionary = RE.resolve_allocation_batch_11e(_save_data(2), [], GS.state, RE.RNGService.new(11),
		{"forced_save_rolls": [3, 4], "preferred_targets": [7, 8]})
	summary["command_reroll"] = {"used": true, "player": 2, "die_index": 0, "original": 2, "new": 3}
	_dice_seen = phase.dice_log.size()
	var action := {"type": "APPLY_MELEE_SAVES", "player": 2, "payload": {"save_results_list": [summary]}}
	var r: Dictionary = phase.execute_action(action.duplicate(true))
	var changes: Array = r.get("changes", [])
	var rec := {"name": "apply_melee_saves_summary_command_reroll", "kind": "members", "initial": initial, "members": members,
		"action": action, "success": bool(r.get("success", false)), "error": str(r.get("error", "")),
		"changes": changes, "digest": _digest(phase)}
	root.remove_child(phase)
	phase.free()
	return rec

func _alloc_unit(id: String, owner: int, count: int, x0: float) -> Dictionary:
	var models: Array = []
	for i in range(count):
		models.append({"id": "m%d" % (i + 1), "alive": true, "wounds": 1, "current_wounds": 1, "base_mm": 32, "base_type": "circular",
			"position": {"x": x0 + float(i) * 45.0, "y": 400.0}})
	return {"id": id, "owner": owner, "flags": {},
		"meta": {"name": id, "keywords": ["INFANTRY"], "stats": {"toughness": 4, "save": 5, "wounds": 1, "move": 6}},
		"models": models}

func _save_data(wounds: int) -> Dictionary:
	return {"target_unit_id": "U_BOYZ", "target_unit_name": "Boyz", "shooter_unit_id": "U_KOMMANDOS", "weapon_name": "Choppa",
		"wounds_to_save": wounds, "total_wounds": wounds, "ap": -10, "damage": 1, "damage_raw": "1", "base_save": 5,
		"is_psychic": false, "has_devastating_wounds": false, "devastating_wounds": 0, "melta_bonus": 0}
