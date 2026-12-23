extends SceneTree

# Parity oracle for the Charge phase's reactive windows (session Y6, the same
# shape as export_fight_goldens.gd): Godot's real ChargePhase, entered through
# PhaseManager on the Custodes C5 test saves, driven by ChargePhase.execute_action
# exactly as a player (or the network) drives it. The setups are the Godot tests'
# own (tests/test_custodes_codex_other.gd _fury_charge / _section_gravimetric /
# _section_selfless, tests/test_core_stratagems_11e.gd's HEROIC INTERVENTION):
#   - FURY OF THE EMPEROR (Lions of the Emperor, unit_declares_charge, +2 to the
#     charge roll), used and declined (A/B: same charge-roll seed)
#   - GRAVIMETRIC GRENADE (Solar Watch, charge_phase_start, with its secondary
#     enemy choice), then the marked unit's charge roll -1
#   - SELFLESS SERVICE (Emissaries Imperatus, charge_phase_end, the charge move
#     through the Heroic Intervention machinery)
#   - HEROIC INTERVENTION (15.11, the end-of-phase window): INTO THE FRAY and
#     LEAP TO DEFEND used (with the move), and declined
#   - the 11e Charge phase has no FIRE OVERWATCH (15.08 is used at the end of the
#     opponent's Movement phase): a charge declared while the defender holds CP
#     and units that could shoot (ChargePhase._after_declares_charge_windows,
#     GameConstants.edition >= 11 branch) — awaiting_fire_overwatch is digested.
#
# A case = a save fixture, data-only prep (detachments, unit moves in inches,
# flags, CP, the tests' _unready), the phase entry (COMMAND -> CHARGE, phase
# completion held like the Godot tests' _no_phase_advance, the Custodes phase_end
# window of PhaseManager._on_phase_completed mirrored), and a deterministic
# autoplay to the end of the phase: the case's charge declarations (with their
# charge-roll rng_seed), stratagem window answers, Command Re-roll / ability
# re-roll declines, the Heroic Intervention decision, and every charge / HI move
# computed by Godot's own AIDecisionMaker._compute_charge_move (as the Godot test
# _section_selfless does). Recorded: every action ChargePhase.execute_action ran
# (concrete, so the engine replays the same list), its success / error, and
# after each a digest: every unit's models (alive, current_wounds, position) and
# flags, the players' CP, the pending stratagem window (id, player, offers), the
# ChargePhase members the flow turns on, the dice_log entries added, the RNG
# test-seed counter and whether the phase completed.
#
# Usage (repo root; refuses a dirty 40k/ unless --allow-dirty):
#   export PATH="$HOME/bin:$PATH"
#   godot --headless --path 40k -s tools/parity/export_charge_goldens.gd -- \
#       --out=$PWD/web/packages/engine/test/fixtures/godot-charge-goldens.json
#   gzip -9 -n -f web/packages/engine/test/fixtures/godot-charge-goldens.json
#
# Pure tooling: changes no game behaviour, writes nothing into res:// (the save
# fixtures are staged into user://saves/ the way the Godot tests stage them).

const Lib = preload("res://tools/parity/data_goldens_lib.gd")
const PHASE_COMMAND := 6
const PHASE_CHARGE := 9
const PX := 40.0
const TEST_SEED := 4242
const MAX_STEPS := 80

const CSV_FURY := "fury-of-the-emperor-lions-of-the-emperor"
const CSV_GRAV := "gravimetric-grenade-solar-watch"
const CSV_SELFLESS := "selfless-service-emissaries-imperatus"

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
var _dice_seen := 0

func _initialize() -> void:
	for a in OS.get_cmdline_user_args():
		var s := str(a)
		if s.begins_with("--out="):
			_out_path = s.split("=", true, 1)[1]
		elif s == "--allow-dirty":
			_allow_dirty = true
	if _out_path == "":
		_out_path = "user://parity/godot-charge-goldens.json"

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

func _fury_prep() -> Dictionary:
	# test_custodes_codex_other.gd _fury_charge: Lions of the Emperor, no CP for P2, the Allarus
	# (TERMINATOR) 8" from the Nobz, marked as having made an ingress move this turn.
	return {"detachments": {"1": "Lions of the Emperor"}, "unready": true, "cp": {"2": 0},
		"move_to": {"U_ALLARUS_CUSTODIANS_A": [38.0, 25.0], "U_NOBZ_A": [38.0, 17.0]},
		"flags": {"U_ALLARUS_CUSTODIANS_A": {"arrived_from_reserves": true}}}

func _cases() -> Array:
	var out: Array = []
	# FURY OF THE EMPEROR A/B: the same charge-roll seed (61, as the Godot test), +2 when used.
	out.append({"name": "fury_of_the_emperor", "fixture": "cus11e_c5_active", "prep": _fury_prep(),
		"declares": [{"unit": "U_ALLARUS_CUSTODIANS_A", "targets": ["U_NOBZ_A"], "rng_seed": 61}],
		"use": {"unit_declares_charge": {"csv": CSV_FURY, "target": "U_ALLARUS_CUSTODIANS_A"}}})
	out.append({"name": "fury_of_the_emperor_declined", "fixture": "cus11e_c5_active", "prep": _fury_prep(),
		"declares": [{"unit": "U_ALLARUS_CUSTODIANS_A", "targets": ["U_NOBZ_A"], "rng_seed": 61}]})
	# GRAVIMETRIC GRENADE (_section_gravimetric): the Orks' Charge phase starts; P2 (Solar Watch)
	# marks Gretchin C from the Witchseekers (the secondary enemy choice), then the Gretchin
	# charge the Witchseekers (seed 52): their roll is the dice -1.
	out.append({"name": "gravimetric_grenade", "fixture": "cus11e_c5_reactive",
		"prep": {"detachments": {"2": "Solar Watch"}, "unready": true},
		"use": {"charge_phase_start": {"csv": CSV_GRAV, "target": "U_WITCHSEEKERS_A", "secondary": "U_GRETCHIN_C"}},
		"declares": [{"unit": "U_GRETCHIN_C", "targets": ["U_WITCHSEEKERS_A"], "rng_seed": 52}]})
	# SELFLESS SERVICE (_section_selfless): END_CHARGE opens charge_phase_end for P2 (Emissaries
	# Imperatus); the Witchseekers charge the Gretchin through the HI machinery (roll capped at 6),
	# their move is Godot's AI move; the end of the phase continues (HI window, then completion).
	out.append({"name": "selfless_service", "fixture": "cus11e_c5_reactive",
		"prep": {"detachments": {"2": "Emissaries Imperatus"}, "unready": true},
		"use": {"charge_phase_end": {"csv": CSV_SELFLESS, "target": "U_WITCHSEEKERS_A"}}})
	# HEROIC INTERVENTION (15.11), the end-of-phase window of the Orks' Charge phase (P2 Custodes):
	# INTO THE FRAY with the Witchseekers (3" from Gretchin C) and its move.
	out.append({"name": "heroic_intervention_into_the_fray", "fixture": "cus11e_c5_reactive",
		"prep": {"unready": true},
		"hi": {"unit": "U_WITCHSEEKERS_A", "mode": "into_the_fray"}})
	# LEAP TO DEFEND: Gretchin C charge the Witchseekers first (seed 52, P2 holding 6 CP: no Fire
	# Overwatch at 11e), then the Prosecutors (within 12" of the charger) counter-charge it (HI roll
	# seeded 52 so the counter-charge reaches).
	out.append({"name": "heroic_intervention_leap_to_defend", "fixture": "cus11e_c5_reactive",
		"prep": {"unready": true},
		"declares": [{"unit": "U_GRETCHIN_C", "targets": ["U_WITCHSEEKERS_A"], "rng_seed": 52}],
		"hi": {"unit": "U_PROSECUTORS_A", "mode": "leap_to_defend", "rng_seed": 52}})
	out.append({"name": "heroic_intervention_declined", "fixture": "cus11e_c5_reactive",
		"prep": {"unready": true}})
	return out

# ── run ──────────────────────────────────────────────────────────────────

func _run() -> int:
	var commit := Lib.git_commit()
	if commit.ends_with("-dirty") and not _allow_dirty:
		push_error("[ChargeGoldens] 40k/ has local changes (%s); refusing (pass --allow-dirty to override)" % commit)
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
	var out := {"header": Lib.header("charge", {"format": "w40k-charge-goldens", "format_version": 1,
		"test_seed": TEST_SEED, "auto_allocate_wounds": true}), "cases": cases}
	if not Lib.write_text(_out_path, Lib.to_json(out)):
		return 2
	print("[ChargeGoldens] wrote %s (%d cases)" % [_out_path, cases.size()])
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
		"use": c.get("use", {}).duplicate(true), "declares": c.get("declares", []).duplicate(true), "hi": c.get("hi", {}).duplicate(true),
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
		push_error("[ChargeGoldens] case %s: the Charge phase did not complete (%d steps)" % [str(c.name), steps.size()])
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
				var s = SM.get_stratagem(str(o.get("stratagem_id", "")))
				if str(s.get("csv_id", "")) != str(want.csv):
					continue
				for t in o.get("targets", []):
					if str(t.get("unit_id", "")) != str(want.target):
						continue
					c.use.erase(wid)  # once per case
					var use := {"type": "USE_WINDOW_STRATAGEM", "player": player, "window_id": wid, "stratagem_id": str(o.stratagem_id), "target_unit_id": str(want.target)}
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
