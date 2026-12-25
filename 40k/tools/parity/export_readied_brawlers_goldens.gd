extends SceneTree

# Parity oracle for the READIED BRAWLERS assault_disembark follow-up of
# MovementPhase (Codex: Orks 11e, Blitz Brigade; session Z1): Godot's own
# _execute_window_followup -> _ork11e_begin_assault_disembark (human pause /
# AI auto-placement: AIDecisionMaker._compute_disembark_positions, then
# _ork11e_greedy_disembark_payload), _ork11e_followup_gate,
# CONFIRM_DISEMBARK -> _ork11e_after_assault_disembark,
# SKIP_ASSAULT_DISEMBARK, _ork11e_assault_disembark_next and
# _ork11e_readied_brawlers_off, on the Godot test board ork11e_orks_active
# (P1 Orks active; the Battlewagon is a WAGON).
#   human   Flash Gitz + Tankbustas embarked: the pause, the gate's answers,
#           CONFIRM_DISEMBARK of the Flash Gitz (the GUT test's column west of
#           the hull), SKIP_ASSAULT_DISEMBARK of the Tankbustas.
#   ai      one or two units embarked, with or without an enemy near the
#           WAGON: the auto-placement (AIDecisionMaker's set-up recorded as
#           adm_positions, so the TS side can serve it through
#           ctx.services.AIDecisionMaker), the window answer diffs.
#   empty   nobody embarked: the flag is spent at once.
# Recorded per case: the executor's return, _window_sync_diffs, the phase
# members, the units (status, embarked_in, flags, models) after each step.
#
# Usage (repo root; refuses a dirty 40k/ unless --allow-dirty):
#   export PATH="$HOME/bin:$PATH"
#   godot --headless --path 40k -s tools/parity/export_readied_brawlers_goldens.gd -- \
#       --out=$PWD/web/packages/engine/test/fixtures/godot-readied-brawlers.json
#   gzip -9 -n -f web/packages/engine/test/fixtures/godot-readied-brawlers.json
#
# Pure tooling: changes no game behaviour, writes nothing into res://.

const Lib = preload("res://tools/parity/data_goldens_lib.gd")
const SAVE := "res://tests/saves/ork11e_orks_active.w40ksave"
const WAGON := "U_BATTLEWAGON_A"
const PX := 40.0

var _out_path := ""
var _allow_dirty := false
var _frames := 0
var _done := false
var _gs
var _ai

func _initialize() -> void:
	for a in OS.get_cmdline_user_args():
		var s := str(a)
		if s.begins_with("--out="):
			_out_path = s.split("=", true, 1)[1]
		elif s == "--allow-dirty":
			_allow_dirty = true
	if _out_path == "":
		_out_path = "user://parity/godot-readied-brawlers.json"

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
		push_error("[ReadiedBrawlersGoldens] 40k/ has local changes (%s); refusing (pass --allow-dirty to override)" % commit)
		return 3
	_gs = root.get_node("GameState")
	_ai = root.get_node("AIPlayer")
	GameConstants.edition = 11
	var base: Dictionary = root.get_node("StateSerializer").deserialize_game_state(FileAccess.get_file_as_string(SAVE))
	if base.is_empty():
		push_error("[ReadiedBrawlersGoldens] cannot read %s" % SAVE)
		return 2
	var cases: Array = []
	cases.append(_case("human", base, ["U_FLASH_GITZ_A", "U_TANKBUSTAS_A"], {}))
	cases.append(_case("ai", base, ["U_FLASH_GITZ_A"], {}))
	cases.append(_case("ai", base, ["U_FLASH_GITZ_A"], {"U_CUSTODIAN_GUARD_F": [1.5, 19.5, 1.8]}))
	cases.append(_case("ai", base, ["U_FLASH_GITZ_A", "U_TANKBUSTAS_A"], {"U_CUSTODIAN_GUARD_F": [1.5, 19.5, 1.8]}))
	cases.append(_case("ai", base, ["U_TANKBUSTAS_A"], {}))
	cases.append(_case("empty", base, [], {}))
	var out := {"header": Lib.header("readied_brawlers", {"format": "w40k-readied-brawlers", "format_version": 1}),
		"save": SAVE.get_file(), "transport_id": WAGON, "cases": cases}
	if not Lib.write_text(_out_path, Lib.to_json(out)):
		return 2
	print("[ReadiedBrawlersGoldens] wrote %s (%d cases)" % [_out_path, cases.size()])
	return 0

func _units_view() -> Dictionary:
	var out := {}
	for uid in _gs.state.units:
		var u: Dictionary = _gs.state.units[uid]
		var models: Array = []
		for m in u.get("models", []):
			models.append({"alive": m.get("alive", true), "position": m.get("position", null), "rotation": m.get("rotation", 0.0)})
		out[str(uid)] = {"status": u.get("status", 0), "embarked_in": u.get("embarked_in", null), "flags": u.get("flags", {}).duplicate(true), "models": models}
	return out

func _members(phase) -> Dictionary:
	return {"_ork11e_assault_disembark": phase._ork11e_assault_disembark.duplicate(true), "_window_followup_pending": phase._window_followup_pending}

## A unit's models in a row from (x, y) inches, `gap` inches apart (the GUT test's _place_row).
## MovementPhase.get_pending_stratagem_window_decider (:5910) and allows_cross_turn_action (:5929) for
## each seat over a fixed probe set (the follow-up's own actions, an unrelated move, Rapid Ingress,
## END_MOVEMENT) on `uid`: the seat the room / AI wait on and who may act out of turn (Z4-3).
const DECIDER_PROBES := ["CONFIRM_UNIT_MOVE", "STAGE_MODEL_MOVE", "BEGIN_NORMAL_MOVE", "CONFIRM_DISEMBARK", "SKIP_ASSAULT_DISEMBARK",
	"APPLY_SAVES", "USE_RAPID_INGRESS", "END_MOVEMENT"]
func _decider(phase, uid: String) -> Dictionary:
	var cross := {}
	for t in DECIDER_PROBES:
		for p in [1, 2]:
			cross["%s:%d" % [t, p]] = bool(phase.allows_cross_turn_action({"type": t, "actor_unit_id": uid, "player": p}))
	return {"decider": int(phase.get_pending_stratagem_window_decider()), "cross_turn": cross}

func _place_row(uid: String, x: float, y: float, gap: float) -> void:
	var u: Dictionary = _gs.state.units[uid]
	var i := 0
	for m in u.get("models", []):
		if not m.get("alive", true):
			continue
		m["position"] = {"x": (x + gap * i) * PX, "y": y * PX}
		i += 1
	u["status"] = GameStateData.UnitStatus.DEPLOYED

func _setup(base: Dictionary, reactor_ai: bool, embark: Array, place: Dictionary):
	_gs.state = base.duplicate(true)
	_gs.state.meta["phase"] = 7
	_gs.state.factions["1"]["detachment"] = "Blitz Brigade"
	for uid in place:
		var row: Array = place[uid]
		_place_row(str(uid), float(row[0]), float(row[1]), float(row[2]))
	_gs.load_from_snapshot(_gs.state.duplicate(true))
	var tm = root.get_node("TransportManager")
	for uid in embark:
		tm.embark_unit(str(uid), WAGON)
	_gs.state.units[WAGON]["flags"]["ork11e_readied_brawlers"] = true
	_ai.ai_players = {1: reactor_ai, 2: false}
	_ai.enabled = reactor_ai
	var phase = load("res://phases/MovementPhase.gd").new()
	root.add_child(phase)
	phase._window_followup_pending = true
	return phase

func _case(kind: String, base: Dictionary, embark: Array, place: Dictionary) -> Dictionary:
	var phase = _setup(base, kind == "ai", embark, place)
	var rec := {"kind": kind, "player": 1, "embark": embark.duplicate(), "place": place.duplicate(true),
		"state": _gs.state.duplicate(true)}
	# AIDecisionMaker's own set-up for each embarked unit, as the AI decider asks for it.
	var ADM = load("res://scripts/AIDecisionMaker.gd")
	var adm := {}
	for uid in embark:
		adm[str(uid)] = ADM._compute_disembark_positions(_gs.get_unit(str(uid)), _gs.get_unit(WAGON), _gs.state.get("units", {}), 1, _gs.state)
	rec["adm_positions"] = adm
	# MovementPhase._ork11e_greedy_disembark_payload for each embarked unit on its own
	# (a read; the scenario harness's phase binding, ork11e_scarper_after_disembark).
	var greedy := {}
	for uid in embark:
		greedy[str(uid)] = phase._ork11e_greedy_disembark_payload(str(uid), [str(uid)], WAGON, 1)
	rec["greedy"] = greedy
	var followup := {"type": "assault_disembark", "transport_id": WAGON, "source": "READIED BRAWLERS"}
	rec["paused"] = bool(phase._execute_window_followup(1, "unit_ended_normal_move", followup, {}))
	rec["sync_diffs"] = phase._window_sync_diffs.duplicate(true)
	rec["log"] = phase.phase_log_messages.duplicate(true) if "phase_log_messages" in phase else []
	rec["members"] = _members(phase)
	rec["decider"] = _decider(phase, str(embark[0]) if not embark.is_empty() else "")
	rec["units"] = _units_view()
	if kind == "human" and rec.paused:
		rec["human"] = _human_steps(phase)
	root.remove_child(phase)
	phase.free()
	_ai.ai_players = {1: false, 2: false}
	_ai.enabled = false
	return rec

func _human_steps(phase) -> Dictionary:
	var out := {}
	var probes: Array = [
		{"type": "CONFIRM_DISEMBARK", "actor_unit_id": "U_FLASH_GITZ_A", "player": 1},
		{"type": "CONFIRM_DISEMBARK", "actor_unit_id": "U_FLASH_GITZ_A", "player": 2},
		{"type": "SKIP_ASSAULT_DISEMBARK", "actor_unit_id": "U_TANKBUSTAS_A", "payload": {"unit_id": "U_TANKBUSTAS_A"}},
		{"type": "DISEMBARK_UNIT", "actor_unit_id": "U_KOMMANDOS_A"},
		{"type": "BEGIN_NORMAL_MOVE", "actor_unit_id": "U_KOMMANDOS_A"},
		{"type": "END_MOVEMENT"},
		{"type": "DEBUG_MOVE", "actor_unit_id": "U_KOMMANDOS_A"},
	]
	var gate: Array = []
	for p in probes:
		gate.append({"action": p, "answer": phase._ork11e_followup_gate(p)})
	out["gate"] = gate
	out["skip_validate_other"] = phase._validate_skip_assault_disembark({"type": "SKIP_ASSAULT_DISEMBARK", "actor_unit_id": "U_KOMMANDOS_A"})
	# The GUT test's column just west of the hull, as the UI sends it (Vector2 clicks).
	var w = _gs.state.units[WAGON].models[0].position
	var wx := float(w.x)
	var wy := float(w.y)
	var positions := []
	for i in range(5):
		positions.append(Vector2(wx - 3.0 * PX, wy + (-3.0 + i * 1.7) * PX))
	var conf_action := {"type": "CONFIRM_DISEMBARK", "actor_unit_id": "U_FLASH_GITZ_A", "player": 1, "payload": {"positions": positions}}
	out["confirm_action"] = conf_action.duplicate(true)
	out["confirm_validate"] = phase._validate_confirm_disembark(conf_action)
	var conf: Dictionary = phase._process_confirm_disembark(conf_action)
	out["confirm_success"] = bool(conf.get("success", false))
	out["confirm_changes"] = conf.get("changes", []).duplicate(true)
	root.get_node("PhaseManager").apply_state_changes(conf.get("changes", []))
	out["members_after_confirm"] = _members(phase)
	out["decider_after_confirm"] = _decider(phase, "U_TANKBUSTAS_A")
	out["units_after_confirm"] = _units_view()
	var skip_action := {"type": "SKIP_ASSAULT_DISEMBARK", "actor_unit_id": "U_TANKBUSTAS_A", "payload": {"unit_id": "U_TANKBUSTAS_A"}}
	out["skip_validate"] = phase._validate_skip_assault_disembark(skip_action)
	var skip: Dictionary = phase._process_skip_assault_disembark(skip_action)
	out["skip_success"] = bool(skip.get("success", false))
	out["skip_changes"] = skip.get("changes", []).duplicate(true)
	root.get_node("PhaseManager").apply_state_changes(skip.get("changes", []))
	out["members_after_skip"] = _members(phase)
	out["decider_after_skip"] = _decider(phase, "U_TANKBUSTAS_A")
	out["units_after_skip"] = _units_view()
	return out
