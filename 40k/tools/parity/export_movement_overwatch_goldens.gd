extends SceneTree

# Parity oracle for the 11e FIRE OVERWATCH (15.08) at the end of the opponent's
# Movement phase (session Y6, the same shape as export_charge_goldens.gd /
# export_fight_goldens.gd): Godot's real MovementPhase, entered through
# PhaseManager on the Orks test save the Godot suite uses
# (tests/test_fire_overwatch_15_08_11e.gd: ork11e_orks_reactive, round 2, P1
# Custodes active, P2 Orks), driven by MovementPhase.execute_action exactly as a
# player (or the network) drives it. END_MOVEMENT (09.02: every unit remains
# stationary) runs _complete_movement_phase, which opens the movement_phase_end
# windows of both players (StratagemManager.CORE_WINDOW_STRATAGEMS: FIRE
# OVERWATCH fire_overwatch_11e for the NON-active player, with its secondary
# "unit" choice = the 15.09 snap-shooting target):
#   - USE without the secondary choice (refused: "FIRE OVERWATCH needs a unit
#     choice"), then USE with the first offered option: the snap shooting
#     resolves (only unmodified 6s hit), with the computer allocating the wounds
#     (auto_allocate_wounds) — everything resolves inside the window answer;
#   - the same with the defender allocating (auto_allocate_wounds off, 05.03):
#     the USE pauses for P1's APPLY_SAVES (one per wound batch, the summary
#     RulesEngine.resolve_allocation_batch_11e builds in the default legal order,
#     as AllocationGroupOverlay / the Godot test _apply_all_snap_saves do);
#   - DECLINE;
#   - not offered: the defender has 0 CP; or CP but no eligible unit (the only
#     units with a snap target battle-shocked) — no FIRE OVERWATCH in any window.
#
# A case = a save fixture, data-only prep (CP, unit placements in inches,
# stats, model fields, flags), the phase entry (COMMAND -> MOVEMENT, phase completion held like the
# Godot tests' _no_phase_advance, the Custodes phase_end window of
# PhaseManager._on_phase_completed mirrored), and a deterministic autoplay to
# the end of the phase: the case's window answers (every other window
# declined), the defender's APPLY_SAVES, END_MOVEMENT. Recorded: every action
# MovementPhase.execute_action ran (concrete, so the engine replays the same
# list), its success / error / the result fields the FIRE OVERWATCH flow sets,
# and after each a digest: every unit's models (alive, current_wounds,
# position) and flags, the players' CP, the stratagem usage, objective control,
# the pending stratagem window (id, player, offers with their rows and
# secondary options), the MovementPhase / BasePhase members the flow turns on,
# the dice_log entries added, the RNG test-seed counter and whether the phase
# completed.
#
# Usage (repo root; refuses a dirty 40k/ unless --allow-dirty):
#   export PATH="$HOME/bin:$PATH"
#   godot --headless --path 40k -s tools/parity/export_movement_overwatch_goldens.gd -- \
#       --out=$PWD/web/packages/engine/test/fixtures/godot-movement-overwatch-goldens.json
#   gzip -9 -n -f web/packages/engine/test/fixtures/godot-movement-overwatch-goldens.json
#
# Pure tooling: changes no game behaviour, writes nothing into res:// (the save
# fixtures are staged into user://saves/ the way the Godot tests stage them).

const Lib = preload("res://tools/parity/data_goldens_lib.gd")
const PHASE_COMMAND := 6
const PHASE_MOVEMENT := 7
const PX := 40.0
const TEST_SEED := 4242
const MAX_STEPS := 60
const FO := "fire_overwatch_11e"
const W_END := "movement_phase_end"

var _out_path := ""
var _allow_dirty := false
var _frames := 0
var _done := false
var GS
var PM
var SM
var RE
var MM
var SS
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
		_out_path = "user://parity/godot-movement-overwatch-goldens.json"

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

## test_fire_overwatch_15_08_11e.gd _soft_target, on the full board: Custodian Guard A
## (T1, no save) 7" north of Boyz B + their attached Warboss, in the board's empty
## north-east corner (unengaged: nothing else within 9").
func _soft_prep() -> Dictionary:
	return {"place": {"U_CUSTODIAN_GUARD_A": {"x": 30.0, "y": 3.0, "dx": 1.8},
			"U_BOYZ_B": {"x": 28.0, "y": 10.0, "dx": 1.4},
			"U_WARBOSS_A": {"x": 42.0, "y": 10.0}},
		"stats": {"U_CUSTODIAN_GUARD_A": {"toughness": 1, "save": 7, "invuln": 0}},
		"model_fields": {"U_CUSTODIAN_GUARD_A": {"invuln": 0}}}

func _cases() -> Array:
	var out: Array = []
	# (a) FIRE OVERWATCH used on the save's own board: P2's first offered row, its first
	# snap-target option; the computer allocates the wounds (the shot resolves in the answer).
	out.append({"name": "fire_overwatch_used", "fixture": "ork11e_orks_reactive", "prep": {},
		"use": {W_END: {"id": FO, "target": "", "secondary": ""}}})
	# (a2) Boyz B (+ the attached Warboss) snap-shoot the soft Custodian Guard A; the computer
	# allocates.
	out.append({"name": "fire_overwatch_soft_target", "fixture": "ork11e_orks_reactive", "prep": _soft_prep(),
		"use": {W_END: {"id": FO, "target": "U_BOYZ_B", "secondary": "U_CUSTODIAN_GUARD_A"}}})
	# (a3) the same with the DEFENDER allocating (05.03): the USE pauses for P1's APPLY_SAVES.
	out.append({"name": "fire_overwatch_defender_allocates", "fixture": "ork11e_orks_reactive", "prep": _soft_prep(),
		"auto_allocate_wounds": false,
		"use": {W_END: {"id": FO, "target": "U_BOYZ_B", "secondary": "U_CUSTODIAN_GUARD_A"}}})
	# (b) declined.
	out.append({"name": "fire_overwatch_declined", "fixture": "ork11e_orks_reactive", "prep": {}})
	# (c) not offered: the defender has 0 CP.
	out.append({"name": "fire_overwatch_no_cp", "fixture": "ork11e_orks_reactive", "prep": {"cp": {"2": 0}}})
	# (c2) not offered: CP, but no eligible unit — the only two Ork units with a snap target on
	# this board (Flash Gitz, Tankbustas: case (a)'s rows) are battle-shocked (15.08 TARGET).
	out.append({"name": "fire_overwatch_no_eligible_unit", "fixture": "ork11e_orks_reactive",
		"prep": {"flags": {"U_FLASH_GITZ_A": {"battle_shocked": true}, "U_TANKBUSTAS_A": {"battle_shocked": true}}}})
	return out

# ── run ──────────────────────────────────────────────────────────────────

func _run() -> int:
	var commit := Lib.git_commit()
	if commit.ends_with("-dirty") and not _allow_dirty:
		push_error("[MovementOverwatchGoldens] 40k/ has local changes (%s); refusing (pass --allow-dirty to override)" % commit)
		return 3
	GameConstants.edition = 11
	GS = root.get_node("GameState")
	PM = root.get_node("PhaseManager")
	SM = root.get_node("StratagemManager")
	RE = root.get_node("RulesEngine")
	MM = root.get_node("MissionManager")
	var ai = root.get_node_or_null("AIPlayer")
	if ai != null:
		ai.enabled = false
		ai.ai_players = {1: false, 2: false}
	SS = root.get_node_or_null("SettingsService")
	var cases: Array = []
	for c in _cases():
		cases.append(_run_case(c))
	RE.set_test_seed(-1)
	if SS != null:
		SS.auto_allocate_wounds = true
	var out := {"header": Lib.header("movement_overwatch", {"format": "w40k-movement-overwatch-goldens", "format_version": 1,
		"test_seed": TEST_SEED}), "cases": cases}
	if not Lib.write_text(_out_path, Lib.to_json(out)):
		return 2
	print("[MovementOverwatchGoldens] wrote %s (%d cases)" % [_out_path, cases.size()])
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
	var cp: Dictionary = prep.get("cp", {})
	for p in cp:
		GS.state.players[str(p)]["cp"] = int(cp[p])
	# test_fire_overwatch_15_08_11e.gd _place: the models in a row from (x, y) inches, dx apart.
	var place: Dictionary = prep.get("place", {})
	for uid in place:
		var spec: Dictionary = place[uid]
		var models: Array = GS.state.units[uid].get("models", [])
		for i in range(models.size()):
			models[i]["position"] = {"x": (float(spec.x) + i * float(spec.get("dx", 1.8))) * PX, "y": float(spec.y) * PX}
	var stats: Dictionary = prep.get("stats", {})
	for uid in stats:
		for k in stats[uid]:
			GS.state.units[uid].meta.stats[k] = stats[uid][k]
	var mf: Dictionary = prep.get("model_fields", {})
	for uid in mf:
		for m in GS.state.units[uid].get("models", []):
			for k in mf[uid]:
				m[k] = mf[uid][k]
	var flags: Dictionary = prep.get("flags", {})
	for uid in flags:
		var f: Dictionary = GS.state.units[uid].get("flags", {})
		for k in flags[uid]:
			f[k] = flags[uid][k]
		GS.state.units[uid]["flags"] = f

func _run_case(c: Dictionary) -> Dictionary:
	_stage_fixture(str(c.fixture))
	GameConstants.edition = 11
	var auto_alloc := bool(c.get("auto_allocate_wounds", true))
	if SS != null:
		SS.auto_allocate_wounds = auto_alloc
	SM._usage_history = {"1": [], "2": []}
	SM.active_effects = []
	GS.state.players["1"]["cp"] = 6
	GS.state.players["2"]["cp"] = 6
	RE.set_test_seed(TEST_SEED)
	PM.transition_to_phase(PHASE_COMMAND)
	_apply_prep(c.get("prep", {}))
	var pre_counter := _counter()
	PM.transition_to_phase(PHASE_MOVEMENT)
	var phase = PM.get_current_phase_instance()
	_phase_done = false
	if phase.phase_completed.is_connected(PM._on_phase_completed):
		phase.phase_completed.disconnect(PM._on_phase_completed)
	phase.phase_completed.connect(func(): _on_completed(phase))
	_dice_seen = phase.dice_log.size()
	var rec := {"name": str(c.name), "fixture": str(c.fixture), "prep": c.get("prep", {}).duplicate(true),
		"use": c.get("use", {}).duplicate(true), "auto_allocate_wounds": auto_alloc,
		"test_seed": TEST_SEED, "rng_counter_before_movement": pre_counter, "entry": _digest(phase), "steps": []}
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
				"error": str(r.get("error", "")), "errors": r.get("errors", []), "result": _result_digest(r), "digest": _digest(phase)}
			steps.append(step)
			if _phase_done:
				break
	rec["phase_done"] = _phase_done
	if not _phase_done:
		push_error("[MovementOverwatchGoldens] case %s: the Movement phase did not complete (%d steps)" % [str(c.name), steps.size()])
	return rec

## The next action(s) of the scripted autoplay (MovementPhase members, Godot's own queries).
func _next_actions(phase, c: Dictionary) -> Array:
	if phase.has_pending_stratagem_window():
		var pend: Dictionary = phase.get_pending_stratagem_window()
		var wid := str(pend.get("window_id", ""))
		var player := int(pend.get("player", 0))
		var want: Dictionary = c.get("use", {}).get(wid, {})
		if not want.is_empty():
			for o in pend.get("offers", []):
				if str(o.get("stratagem_id", "")) != str(want.id):
					continue
				for t in o.get("targets", []):
					if str(want.target) != "" and str(t.get("unit_id", "")) != str(want.target):
						continue
					c.use.erase(wid)  # once per case
					var use := {"type": "USE_WINDOW_STRATAGEM", "player": player, "window_id": wid, "stratagem_id": str(o.stratagem_id), "target_unit_id": str(t.get("unit_id", ""))}
					var sec = t.get("secondary", null)
					if sec is Dictionary and not sec.get("options", []).is_empty():
						# A try without the secondary choice (refused), then the choice the dialog asks for.
						var with_choice := use.duplicate(true)
						var sid := str(want.get("secondary", ""))
						with_choice["context"] = {"secondary_id": sid if sid != "" else str(sec.options[0].get("id", ""))}
						return [use, with_choice]
					return [use]
		return [{"type": "DECLINE_WINDOW_STRATAGEM", "player": player, "window_id": wid}]
	# The snap shot waits for the defender's allocation (05.03): the overlay's APPLY_SAVES, the
	# default legal order (test_fire_overwatch_15_08_11e.gd _apply_all_snap_saves).
	if not phase._snap_saves.is_empty() and not phase.pending_save_data.is_empty():
		var k := int(c.get("_saves", 0)) + 1
		c["_saves"] = k
		var batch: Dictionary = phase.pending_save_data[0]
		var tgt := str(batch.get("target_unit_id", ""))
		var groups: Array = Allocation.build_groups(RE._build_attached_allocation_unit_11e(tgt, GS.state).unit)
		var summary: Dictionary = RE.resolve_allocation_batch_11e(batch, Allocation.default_order(groups), GS.state, RE.RNGService.new(100 + k), {})
		return [{"type": "APPLY_SAVES", "player": int(phase._snap_saves.get("defender", 0)), "payload": {"save_results_list": [summary]}}]
	if phase._awaiting_rapid_ingress:
		return [{"type": "DECLINE_RAPID_INGRESS", "player": int(phase._rapid_ingress_player)}]
	if not c.has("_ended"):
		c["_ended"] = true
		return [{"type": "END_MOVEMENT", "player": int(GS.get_active_player())}]
	push_error("[MovementOverwatchGoldens] case %s: nothing left to do and the phase is not complete" % str(c.name))
	return []

## PhaseManager._on_phase_completed (held): the Custodes phase_end window first
## (BasePhase.cus11e_open_phase_end_window); a window waiting for a decision keeps the phase
## open, and its resume completes the phase again.
func _on_completed(phase) -> void:
	if phase.cus11e_open_phase_end_window():
		return
	_phase_done = true

func _counter() -> int:
	return int(RE.RNGService._test_seed_counter)

const RESULT_KEYS := ["fire_overwatch_used", "fire_overwatch_unit_id", "fire_overwatch_target_id", "fire_overwatch_summary",
	"fire_overwatch_log_lines", "fire_overwatch_awaiting_saves", "trigger_rapid_ingress"]

## The action result's FIRE OVERWATCH fields (absent -> null), the save batch it hands over.
func _result_digest(r: Dictionary) -> Dictionary:
	var out := {}
	for k in RESULT_KEYS:
		out[k] = r.get(k, null)
	var sdl: Array = []
	for b in r.get("save_data_list", []):
		sdl.append(b)
	out["save_data_list"] = sdl
	out["dice"] = r.get("dice", [])
	return out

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
				var row := {"unit_id": str(t.get("unit_id", ""))}
				var sec = t.get("secondary", null)
				if sec is Dictionary:
					var opts: Array = []
					for op in sec.get("options", []):
						opts.append({"id": str(op.get("id", "")), "label": str(op.get("label", ""))})
					row["secondary"] = {"kind": str(sec.get("kind", "")), "options": opts}
				tg.append(row)
			offers.append({"stratagem_id": str(o.get("stratagem_id", "")), "cp_cost": o.get("cp_cost", null), "targets": tg})
		window = {"window_id": str(pend.get("window_id", "")), "player": int(pend.get("player", 0)), "offers": offers}
	var dice: Array = []
	for i in range(_dice_seen, phase.dice_log.size()):
		dice.append(phase.dice_log[i])
	_dice_seen = phase.dice_log.size()
	var usage := {}
	for p in ["1", "2"]:
		var rows: Array = []
		for u in SM._usage_history.get(p, []):
			rows.append({"stratagem_id": str(u.get("stratagem_id", "")), "player": u.get("player", null), "target_unit_id": str(u.get("target_unit_id", "")),
				"turn": u.get("turn", null), "phase": u.get("phase", null), "active_player": u.get("active_player", null)})
		usage[p] = rows
	var snap := {}
	if not phase._snap_saves.is_empty():
		var ss: Dictionary = phase._snap_saves
		snap = {"player": ss.get("player", null), "defender": ss.get("defender", null), "shooter_id": ss.get("shooter_id", null),
			"head_id": ss.get("head_id", null), "target_id": ss.get("target_id", null), "source": ss.get("source", null),
			"components": ss.get("components", null), "index": ss.get("index", null), "batches": ss.get("batches", []).size()}
	var lr: Dictionary = phase._window_last_result
	var members := {
		"_snap_saves": snap,
		"pending_save_data": phase.pending_save_data.duplicate(true),
		"_snap_after_shooting_units": phase._snap_after_shooting_units.duplicate(),
		"_ork11e_phase_end_windows_done": bool(phase._ork11e_phase_end_windows_done),
		"_awaiting_rapid_ingress": bool(phase._awaiting_rapid_ingress),
		"_rapid_ingress_player": int(phase._rapid_ingress_player),
		"_awaiting_fire_overwatch": bool(phase._awaiting_fire_overwatch),
		"_awaiting_overwatch_decision": bool(phase._awaiting_overwatch_decision),
		"active_moves": phase.active_moves.keys(),
		"_engagement_at_phase_start": phase._engagement_at_phase_start.duplicate(true),
		"_window_followup_pending": bool(phase._window_followup_pending),
		"_window_resume_method": str(phase._window_resume_method),
		"_window_queue": phase._window_queue.map(func(e): return {"player": int(e.get("player", 0)), "window_id": str(e.get("window_id", ""))}),
		"_window_last_result": {} if lr.is_empty() else {"used": lr.get("used", null), "player": lr.get("player", null), "window_id": lr.get("window_id", null),
			"stratagem_id": lr.get("stratagem_id", null), "target_unit_id": lr.get("target_unit_id", null)},
		"_cus11e_phase_end_done": bool(phase._cus11e_phase_end_done),
	}
	return {"units": units, "cp": {"1": int(GS.state.players["1"].cp), "2": int(GS.state.players["2"].cp)},
		"usage": usage, "objective_control": MM.objective_control_state.duplicate(true),
		"window": window, "members": members, "dice": dice, "rng_counter": _counter(), "phase_done": _phase_done,
		"phase": int(GS.state.meta.phase)}
