extends SceneTree

# Parity oracle for the Shooting phase's reactive stratagem windows (session Y6,
# the same shape as export_charge_goldens.gd / export_fight_goldens.gd): Godot's
# real ShootingPhase, entered through PhaseManager on the Custodes C5 / Orks 11e
# test saves, driven by ShootingPhase.execute_action exactly as a player (or the
# network) drives it. The setups are the Godot tests' own
# (tests/test_custodes_codex_shooting.gd, tests/test_ork_codex_shooting_reactive.gd,
# tests/test_ork_codex_shooting.gd):
#   - enemy_targets_unit_shooting (folded into the defender's reactive dialog,
#     USE_ / DECLINE_REACTIVE_STRATAGEM): VIGIL UNENDING (Lions of the Emperor),
#     IN AURAMITE CLAD (Emperor's Chosen), GROT SHIELDS (Runt Swarm); declined
#     (and "don't offer again this phase")
#   - unit_selected_to_shoot: PRIME TARGET (Guardians of the Throne, opened by an
#     atomic SHOOT and resumed into it), PURGATION SWEEP (Null Maiden Vigil, an
#     explicit SELECT_SHOOTER, its +1 A variant), ARMED TO DA TEEF (Bully Boyz);
#     declined
#   - unit_has_shot: PSY-CHAFF VOLLEY (Null Maiden Vigil; its hit-enemy secondary
#     choice: a USE without it refused, then the first option), GRAB IT (Wreckas,
#     its reactive normal move: ORK11E_REACTIVE_MOVE_AUTO + CONFIRM); declined
#   - enemy_has_shot: GUN-CRAZY SHOW-OFFS (Wreckas, the auto-resolved shot back);
#     declined
#   - phase_end (the end of the Shooting phase: BasePhase.cus11e_open_phase_end_window,
#     PhaseManager._on_phase_completed mirrored): SUPERHUMAN FOCUS (Guardians of the
#     Throne / Emperor's Chosen) used and declined.
# (Godot has no "enemy_unit_has_shot" / "shooting_phase_end" window ids: the
# opponent's post-shot window is enemy_has_shot and the end of the Shooting phase
# is the generic phase_end window.)
#
# A case = a save fixture, data-only prep (detachments, unit moves in inches,
# flags, CP, the tests' _cus11e_unready), the phase entry (COMMAND -> SHOOTING,
# phase completion held like the Godot tests' _no_phase_advance, the Custodes
# phase_end window of PhaseManager._on_phase_completed mirrored), and a
# deterministic autoplay to the end of the phase: the case's shots (an optional
# explicit SELECT_SHOOTER, then the atomic SHOOT with every ranged weapon in range
# of the target and its rng_seed — the path Godot's AI and "Shoot All Remaining"
# take; saves auto-allocated, SettingsService.auto_allocate_wounds), stratagem
# window answers, reactive dialog answers, the GRAB IT move (Godot's own
# auto-placement), then END_SHOOTING. Recorded: every action
# ShootingPhase.execute_action ran (concrete, so the engine replays the same list),
# its success / error, the reactive dialog it opened (from its result), and after
# each a digest: every unit's models (alive, current_wounds, position) and flags,
# the players' CP, the pending stratagem window (id, player, ctx keys, offers), the
# ShootingPhase / BasePhase members the flow turns on, the dice_log entries added,
# the RNG test-seed counter and whether the phase completed.
#
# Usage (repo root; refuses a dirty 40k/ unless --allow-dirty):
#   export PATH="$HOME/bin:$PATH"
#   godot --headless --path 40k -s tools/parity/export_shooting_goldens.gd -- \
#       --out=$PWD/web/packages/engine/test/fixtures/godot-shooting-goldens.json
#   gzip -9 -n -f web/packages/engine/test/fixtures/godot-shooting-goldens.json
#
# Pure tooling: changes no game behaviour, writes nothing into res:// (the save
# fixtures are staged into user://saves/ the way the Godot tests stage them).

const Lib = preload("res://tools/parity/data_goldens_lib.gd")
const PHASE_COMMAND := 6
const PHASE_SHOOTING := 8
const PX := 40.0
const TEST_SEED := 4242
const MAX_STEPS := 80

const CSV_PSY := "psy-chaff-volley-null-maiden-vigil"
const CSV_PURG := "purgation-sweep-null-maiden-vigil"
const CSV_PT := "prime-target-guardians-of-the-throne"
const CSV_VIGIL := "vigil-unending-lions-of-the-emperor"
const CSV_AUR_E := "in-auramite-clad-emperors-chosen"
const CSV_SF_G := "superhuman-focus-guardians-of-the-throne"
const CSV_SF_E := "superhuman-focus-emperors-chosen"
const CSV_GRAB := "grab-it-wreckas"
const CSV_GUN_CRAZY := "gun-crazy-show-offs-wreckas"
const CSV_GROT := "grot-shields-runt-swarm"
const CSV_ATDT := "armed-to-da-teef-bully-boyz"

var _out_path := ""
var _allow_dirty := false
var _verbose := false
var _frames := 0
var _done := false
var GS
var PM
var SM
var RE
var _phase_done := false
var _dice_seen := 0
var _last_reactive: Dictionary = {}

func _initialize() -> void:
	for a in OS.get_cmdline_user_args():
		var s := str(a)
		if s.begins_with("--out="):
			_out_path = s.split("=", true, 1)[1]
		elif s == "--allow-dirty":
			_allow_dirty = true
		elif s == "--verbose":
			_verbose = true
	if _out_path == "":
		_out_path = "user://parity/godot-shooting-goldens.json"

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
	# ── cus11e_c5_active: P1 Custodes (active), P2 Orks ──
	# PSY-CHAFF VOLLEY (test_custodes_codex_shooting.gd _section_psy_chaff): the Prosecutors shoot
	# Gretchin C (seed 7); unit_has_shot offers the stratagem with the hit-enemy pick.
	out.append({"name": "psy_chaff_volley", "fixture": "cus11e_c5_active",
		"prep": {"detachments": {"1": "Null Maiden Vigil"}, "unready": true},
		"shots": [{"unit": "U_PROSECUTORS_A", "target": "U_GRETCHIN_C", "rng_seed": 7}],
		"use": {"unit_has_shot": {"csv": CSV_PSY, "target": "U_PROSECUTORS_A"}}})
	out.append({"name": "psy_chaff_volley_declined", "fixture": "cus11e_c5_active",
		"prep": {"detachments": {"1": "Null Maiden Vigil"}, "unready": true},
		"shots": [{"unit": "U_PROSECUTORS_A", "target": "U_GRETCHIN_C", "rng_seed": 7}]})
	# PRIME TARGET (_section_prime_target / _section_ai): the atomic SHOOT opens
	# unit_selected_to_shoot, the USE resumes into the shot; SUPERHUMAN FOCUS at the end of
	# the phase (Guardians of the Throne, phase_end) on the first offered unit.
	out.append({"name": "prime_target", "fixture": "cus11e_c5_active",
		"prep": {"detachments": {"1": "Guardians of the Throne"}, "unready": true},
		"shots": [{"unit": "U_PROSECUTORS_A", "target": "U_GRETCHIN_C", "rng_seed": 7}],
		"use": {"unit_selected_to_shoot": {"csv": CSV_PT, "target": "U_PROSECUTORS_A"},
			"phase_end": {"csv": CSV_SF_G, "target": ""}}})
	# The same shot, both windows declined.
	out.append({"name": "prime_target_declined", "fixture": "cus11e_c5_active",
		"prep": {"detachments": {"1": "Guardians of the Throne"}, "unready": true},
		"shots": [{"unit": "U_PROSECUTORS_A", "target": "U_GRETCHIN_C", "rng_seed": 7}]})
	# PURGATION SWEEP (_section_purgation): an explicit SELECT_SHOOTER of the Witchseekers opens
	# the window (its +1 A variant), then their SHOOT at Gretchin C.
	out.append({"name": "purgation_sweep", "fixture": "cus11e_c5_active",
		"prep": {"detachments": {"1": "Null Maiden Vigil"}, "unready": true},
		"shots": [{"unit": "U_WITCHSEEKERS_A", "target": "U_GRETCHIN_C", "rng_seed": 11, "select": true}],
		"use": {"unit_selected_to_shoot": {"csv": CSV_PURG, "target": "U_WITCHSEEKERS_A", "variant": "plus_one"}}})
	# ── cus11e_c5_reactive: P1 Orks (active), P2 Custodes ──
	# VIGIL UNENDING (_section_vigil, driven through the real SHOOT): the Deff Dread shoots the
	# Allarus (TERMINATOR); the defender's reactive dialog.
	out.append({"name": "vigil_unending", "fixture": "cus11e_c5_reactive",
		"prep": {"detachments": {"2": "Lions of the Emperor"}, "unready": true},
		"shots": [{"unit": "U_DEFF_DREAD_A", "target": "U_ALLARUS_CUSTODIANS_A", "rng_seed": 5}],
		"reactive": {"csv": CSV_VIGIL, "target": "U_ALLARUS_CUSTODIANS_A"}})
	# IN AURAMITE CLAD (Emperor's Chosen, _section_auramite): the Deff Dread shoots Custodian
	# Guard B; then SUPERHUMAN FOCUS (Emperor's Chosen) at the end of the opponent's Shooting phase.
	out.append({"name": "in_auramite_clad", "fixture": "cus11e_c5_reactive",
		"prep": {"detachments": {"2": "Emperor’s Chosen"}, "unready": true},
		"shots": [{"unit": "U_DEFF_DREAD_A", "target": "U_CUSTODIAN_GUARD_B", "rng_seed": 23}],
		"reactive": {"csv": CSV_AUR_E, "target": "U_CUSTODIAN_GUARD_B"},
		"use": {"phase_end": {"csv": CSV_SF_E, "target": ""}}})
	# The same, the reactive dialog declined ("don't offer again this phase"): the Gretchin's
	# shot at the Prosecutors next is not offered the dialog; phase_end declined.
	out.append({"name": "in_auramite_clad_declined", "fixture": "cus11e_c5_reactive",
		"prep": {"detachments": {"2": "Emperor’s Chosen"}, "unready": true},
		"shots": [{"unit": "U_DEFF_DREAD_A", "target": "U_CUSTODIAN_GUARD_B", "rng_seed": 23},
			{"unit": "U_GRETCHIN_C", "target": "U_PROSECUTORS_A", "rng_seed": 24}],
		"reactive": {"decline": true, "dont_offer_again": true}})
	# ── ork11e_orks_reactive: P1 Custodes (active), P2 Orks ──
	# GUN-CRAZY SHOW-OFFS (test_ork_codex_shooting_reactive.gd _section_gun_crazy): Custodian
	# Guard C shoot the Tankbustas; enemy_has_shot: the Tankbustas shoot back (auto-resolved).
	out.append({"name": "gun_crazy_show_offs", "fixture": "ork11e_orks_reactive",
		"prep": {"detachments": {"2": "Wreckas"}, "unready": true},
		"shots": [{"unit": "U_CUSTODIAN_GUARD_C", "target": "U_TANKBUSTAS_A", "rng_seed": 7}],
		"use": {"enemy_has_shot": {"csv": CSV_GUN_CRAZY, "target": "U_TANKBUSTAS_A"}}})
	out.append({"name": "gun_crazy_show_offs_declined", "fixture": "ork11e_orks_reactive",
		"prep": {"detachments": {"2": "Wreckas"}, "unready": true},
		"shots": [{"unit": "U_CUSTODIAN_GUARD_C", "target": "U_TANKBUSTAS_A", "rng_seed": 7}]})
	# GROT SHIELDS (_section_reactive_dialog, through the real SHOOT): Custodian Guard C shoot the
	# Flash Gitz; Gretchin C (within 3") shield them.
	out.append({"name": "grot_shields", "fixture": "ork11e_orks_reactive",
		"prep": {"detachments": {"2": "Runt Swarm"}, "unready": true},
		"shots": [{"unit": "U_CUSTODIAN_GUARD_C", "target": "U_FLASH_GITZ_A", "rng_seed": 555}],
		"reactive": {"csv": CSV_GROT, "target": "U_GRETCHIN_C"}})
	# ── ork11e_orks_active: P1 Orks (active), P2 Custodes ──
	# GRAB IT (_section_grab_it): the Tankbustas shoot Custodian Guard C; unit_has_shot; the 6"
	# reactive normal move placed by Godot's auto-move, then confirmed.
	out.append({"name": "grab_it", "fixture": "ork11e_orks_active",
		"prep": {"detachments": {"1": "Wreckas"}, "unready": true},
		"shots": [{"unit": "U_TANKBUSTAS_A", "target": "U_CUSTODIAN_GUARD_C", "rng_seed": 2026}],
		"use": {"unit_has_shot": {"csv": CSV_GRAB, "target": "U_TANKBUSTAS_A"}}})
	# ARMED TO DA TEEF (Bully Boyz, unit_selected_to_shoot, cus11e_c5_reactive: P1 Orks): the Nobz
	# shoot the Contemptor (their only target); failed hit rolls re-rolled.
	out.append({"name": "armed_to_da_teef", "fixture": "cus11e_c5_reactive",
		"prep": {"detachments": {"1": "Bully Boyz"}, "unready": true},
		"shots": [{"unit": "U_NOBZ_A", "target": "U_CONTEMPTOR_A", "rng_seed": 31}],
		"use": {"unit_selected_to_shoot": {"csv": CSV_ATDT, "target": "U_NOBZ_A"}}})
	return out

# ── run ──────────────────────────────────────────────────────────────────

func _run() -> int:
	var commit := Lib.git_commit()
	if commit.ends_with("-dirty") and not _allow_dirty:
		push_error("[ShootingGoldens] 40k/ has local changes (%s); refusing (pass --allow-dirty to override)" % commit)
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
	RE.set_test_seed(-1)
	var out := {"header": Lib.header("shooting", {"format": "w40k-shooting-goldens", "format_version": 1,
		"test_seed": TEST_SEED, "auto_allocate_wounds": true}), "cases": cases}
	if not Lib.write_text(_out_path, Lib.to_json(out)):
		return 2
	print("[ShootingGoldens] wrote %s (%d cases)" % [_out_path, cases.size()])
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
	# The tests' _cus11e_unready: no unit readied, Master of Ka'tahs spent this round,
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
	# The unit's centroid (alive, placed models) to (x, y) inches; 64-bit floats (GDScript
	# float), not Vector2, so the engine reproduces every position exactly.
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
	PM.transition_to_phase(PHASE_SHOOTING)
	var phase = PM.get_current_phase_instance()
	_phase_done = false
	_last_reactive = {}
	if phase.phase_completed.is_connected(PM._on_phase_completed):
		phase.phase_completed.disconnect(PM._on_phase_completed)
	phase.phase_completed.connect(func(): _on_completed(phase))
	_dice_seen = phase.dice_log.size()
	var rec := {"name": str(c.name), "fixture": str(c.fixture), "prep": c.get("prep", {}).duplicate(true),
		"use": c.get("use", {}).duplicate(true), "shots": c.get("shots", []).duplicate(true), "reactive": c.get("reactive", {}).duplicate(true),
		"test_seed": TEST_SEED, "rng_counter_before_shooting": pre_counter, "entry": _digest(phase), "steps": []}
	var steps: Array = rec.steps
	var guard := 0
	if _verbose:
		print("[ShootingGoldens] case %s" % str(c.name))
	while guard < MAX_STEPS and not _phase_done:
		guard += 1
		var actions: Array = _next_actions(phase, c)
		if actions.is_empty():
			break
		for action in actions:
			var r: Dictionary = phase.execute_action(action.duplicate(true))
			var reactive := _reactive_of(r)
			if not reactive.is_empty():
				_last_reactive = r.duplicate(true)
			elif r.get("success", false) and not phase.awaiting_reactive_stratagem:
				_last_reactive = {}
			var step := {"action": action, "success": bool(r.get("success", false)),
				"error": str(r.get("error", "")), "errors": r.get("errors", []), "reactive": reactive, "digest": _digest(phase)}
			steps.append(step)
			if _verbose:
				var d: Dictionary = step.digest
				print("  %s %s ok=%s err=%s win=%s react=%s cp=%s dice=%s" % [str(action.get("type", "")), str(action.get("actor_unit_id", action.get("stratagem_id", action.get("window_id", "")))),
					str(step.success), str(step.error).substr(0, 120), str(d.window.get("window_id", "")) + "/" + str(d.window.get("player", "")) + str(d.window.get("offers", [])).substr(0, 200),
					str(reactive).substr(0, 200), str(d.cp), str(d.dice.map(func(e): return str(e.get("context", "")))) ])
			if _phase_done:
				break
	rec["phase_done"] = _phase_done
	if not _phase_done:
		push_error("[ShootingGoldens] case %s: the Shooting phase did not complete (%d steps)" % [str(c.name), steps.size()])
	return rec

## The defender's reactive dialog the action opened (its result), summarised.
func _reactive_of(r: Dictionary) -> Dictionary:
	if not bool(r.get("reactive_stratagem_opportunity", false)):
		return {}
	var offers: Array = []
	for e in r.get("available_stratagems", []):
		var eu: Array = []
		for u in e.get("eligible_units", []):
			eu.append(str(u))
		offers.append({"stratagem_id": str(e.get("stratagem", {}).get("id", "")), "eligible_units": eu})
	var tids: Array = []
	for t in r.get("target_unit_ids", []):
		tids.append(str(t))
	return {"defending_player": int(r.get("defending_player", 0)), "target_unit_ids": tids, "offers": offers}

## The next action(s) of the scripted autoplay (ShootingPhase members, Godot's own queries).
func _next_actions(phase, c: Dictionary) -> Array:
	if phase.has_pending_stratagem_window():
		var pend: Dictionary = phase.get_pending_stratagem_window()
		var wid := str(pend.get("window_id", ""))
		var player := int(pend.get("player", 0))
		var want: Dictionary = c.get("use", {}).get(wid, {})
		if not want.is_empty():
			for o in pend.get("offers", []):
				var s = SM.get_stratagem(str(o.get("stratagem_id", "")))
				if str(s.get("csv_id", "")) != str(want.csv):
					continue
				for t in o.get("targets", []):
					var tgt := str(t.get("unit_id", ""))
					if str(want.target) != "" and tgt != str(want.target):
						continue
					c.use.erase(wid)  # once per case
					var use := {"type": "USE_WINDOW_STRATAGEM", "player": player, "window_id": wid, "stratagem_id": str(o.stratagem_id), "target_unit_id": tgt}
					if want.has("variant"):
						use["context"] = {"variant_id": str(want.variant)}
					var sec = t.get("secondary", null)
					if sec is Dictionary and not sec.get("options", []).is_empty():
						# A try without the secondary choice (refused), then the first option the dialog offers.
						var with_choice := use.duplicate(true)
						var cx: Dictionary = with_choice.get("context", {})
						cx["secondary_id"] = str(sec.options[0].get("id", ""))
						with_choice["context"] = cx
						return [use, with_choice]
					return [use]
		return [{"type": "DECLINE_WINDOW_STRATAGEM", "player": player, "window_id": wid}]
	var active := int(GS.get_active_player())
	# GRAB IT's reactive normal move (a human decider): Godot's auto-placement, then confirm.
	if not phase._ork11e_followup.is_empty():
		var fp := int(phase._ork11e_followup.get("player", active))
		if not c.has("_auto_moved"):
			c["_auto_moved"] = true
			return [{"type": "ORK11E_REACTIVE_MOVE_AUTO", "player": fp}]
		c.erase("_auto_moved")
		return [{"type": "ORK11E_REACTIVE_MOVE_CONFIRM", "player": fp}]
	if phase.awaiting_reactive_stratagem:
		var dp := 2 if active == 1 else 1
		var rw: Dictionary = c.get("reactive", {})
		if not rw.is_empty() and not bool(rw.get("decline", false)) and not c.has("_reactive_used"):
			for e in _last_reactive.get("available_stratagems", []):
				var s: Dictionary = e.get("stratagem", {})
				if str(s.get("csv_id", "")) != str(rw.get("csv", "")) and str(s.get("id", "")) != str(rw.get("id", "")):
					continue
				if not str(rw.target) in e.get("eligible_units", []):
					continue
				c["_reactive_used"] = true
				return [{"type": "USE_REACTIVE_STRATAGEM", "player": dp, "stratagem_id": str(s.get("id", "")), "target_unit_id": str(rw.target)}]
		var decline := {"type": "DECLINE_REACTIVE_STRATAGEM", "player": dp}
		if bool(rw.get("dont_offer_again", false)):
			decline["dont_offer_again"] = true
		return [decline]
	if phase.awaiting_swift_as_eagle:
		return [{"type": "DECLINE_SWIFT_AS_THE_EAGLE", "player": active}]
	if str(phase.throat_slittas_pending_unit) != "":
		return [{"type": "DECLINE_THROAT_SLITTAS", "actor_unit_id": str(phase.throat_slittas_pending_unit), "player": active}]
	# The case's shots, in order: the optional explicit SELECT_SHOOTER, then the atomic SHOOT.
	if not c.has("_shot"):
		c["_shot"] = {}
	for sh in c.get("shots", []):
		var uid := str(sh.unit)
		if uid in phase.units_that_shot or c._shot.has(uid):
			continue
		if bool(sh.get("select", false)) and str(phase.active_shooter_id) != uid:
			return [{"type": "SELECT_SHOOTER", "actor_unit_id": uid, "player": active}]
		c._shot[uid] = true  # one SHOOT per listed shot (a refused one is recorded, not retried)
		return [{"type": "SHOOT", "actor_unit_id": uid, "player": active,
			"payload": {"assignments": _assignments(uid, str(sh.target)), "rng_seed": int(sh.rng_seed)}}]
	return [{"type": "END_SHOOTING", "player": active}]

## Every ranged weapon of `shooter` in range of `target` (RulesEngine.get_eligible_targets'
## weapons_in_range), each with every model that carries it (the Godot tests' _shoot).
func _assignments(shooter: String, target: String) -> Array:
	var board: Dictionary = GS.create_snapshot()
	var elig: Dictionary = RE.get_eligible_targets(shooter, board).get(target, {})
	var in_range: Array = elig.get("weapons_in_range", [])
	var uw: Dictionary = RE.get_unit_weapons(shooter, board)
	var per_weapon := {}
	var order: Array = []
	for mid in uw:
		for wid in uw[mid]:
			if not wid in in_range:
				continue
			if not per_weapon.has(wid):
				per_weapon[wid] = []
				order.append(wid)
			per_weapon[wid].append(str(mid))
	var out: Array = []
	for wid in order:
		out.append({"weapon_id": str(wid), "target_unit_id": target, "model_ids": per_weapon[wid]})
	if out.is_empty():
		push_error("[ShootingGoldens] %s has no weapon in range of %s (eligible: %s)" % [shooter, target, str(RE.get_eligible_targets(shooter, board).keys())])
	return out

## PhaseManager._on_phase_completed (held): the Custodes phase_end window first
## (BasePhase.cus11e_open_phase_end_window); a window waiting for a decision keeps the phase
## open, and its resume completes the phase again.
func _on_completed(phase) -> void:
	if phase.cus11e_open_phase_end_window():
		return
	_phase_done = true

func _counter() -> int:
	return int(RE.RNGService._test_seed_counter)

const DICE_KEYS := ["context", "weapon_id", "target_unit_id", "threshold", "rolls_raw", "rolls_modified", "rerolls", "successes", "critical_hits", "failed", "ap", "total_attacks"]
const WINDOW_CTX_KEYS := ["unit_id", "attacker_unit_id", "hit_unit_ids", "wounded_unit_ids"]

static func _pos(p):
	if p is Vector2:
		return {"x": float(p.x), "y": float(p.y)}
	return p

func _digest(phase) -> Dictionary:
	var units := {}
	for uid in GS.state.units:
		var u: Dictionary = GS.state.units[uid]
		var models: Array = []
		for m in u.get("models", []):
			models.append({"alive": m.get("alive", true), "current_wounds": m.get("current_wounds", null), "position": _pos(m.get("position", null))})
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
		var wctx := {}
		var pctx: Dictionary = pend.get("ctx", {})
		for k in WINDOW_CTX_KEYS:
			wctx[k] = pctx.get(k, null)
		window = {"window_id": str(pend.get("window_id", "")), "player": int(pend.get("player", 0)), "ctx": wctx, "offers": offers}
	var dice: Array = []
	for i in range(_dice_seen, phase.dice_log.size()):
		var d = phase.dice_log[i]
		var e := {}
		for k in DICE_KEYS:
			e[k] = d.get(k, null) if d is Dictionary else null
		dice.append(e)
	_dice_seen = phase.dice_log.size()
	var rs: Dictionary = phase.resolution_state
	var rs_keys: Array = rs.keys()
	rs_keys.sort()
	var fu: Dictionary = phase._ork11e_followup
	var followup := {}
	if not fu.is_empty():
		followup = {"player": fu.get("player", null), "kind": fu.get("kind", null), "unit_id": fu.get("unit_id", null), "max_inches": fu.get("max_inches", null)}
	var members := {
		"active_shooter_id": str(phase.active_shooter_id),
		"active_shooting_type": str(phase.active_shooting_type),
		"units_that_shot": phase.units_that_shot.duplicate(),
		"pending_assignments": phase.pending_assignments.duplicate(true),
		"confirmed_assignments": phase.confirmed_assignments.duplicate(true),
		"resolution_state": {"keys": rs_keys, "phase": rs.get("phase", null), "mode": rs.get("mode", null), "ai_atomic": rs.get("ai_atomic", null)},
		"pending_save_data": phase.pending_save_data.size(),
		"awaiting_reactive_stratagem": bool(phase.awaiting_reactive_stratagem),
		"throat_slittas_pending_unit": str(phase.throat_slittas_pending_unit),
		"awaiting_swift_as_eagle": bool(phase.awaiting_swift_as_eagle),
		"_targets_hit_by_shooter": phase._targets_hit_by_shooter.duplicate(true),
		"_sts_window_handled_unit": str(phase._sts_window_handled_unit),
		"_sts_window_deferred_unit": str(phase._sts_window_deferred_unit),
		"_sts_window_used_unit": str(phase._sts_window_used_unit),
		"_ork11e_pre_shot_wounds": phase._ork11e_pre_shot_wounds.duplicate(true),
		"_ork11e_shot_hits": phase._ork11e_shot_hits.duplicate(true),
		"_ork11e_post_shot_queue": phase._ork11e_post_shot_queue.duplicate(),
		"_ork11e_followup": followup,
		"_window_suppressed": phase._window_suppressed.duplicate(),
		"_window_followup_pending": bool(phase._window_followup_pending),
		"_cus11e_phase_end_done": bool(phase._cus11e_phase_end_done),
	}
	return {"units": units, "cp": {"1": int(GS.state.players["1"].cp), "2": int(GS.state.players["2"].cp)},
		"window": window, "members": members, "dice": dice, "rng_counter": _counter(), "phase_done": _phase_done,
		"phase": int(GS.state.meta.phase)}
