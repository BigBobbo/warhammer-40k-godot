extends SceneTree

# Parity oracle for the Codex: Orks (11e) Kommandos "Taktikal Know-wotz" split
# (session Z1): Godot's own GameState.split_unit_at_deployment, the function
# DeploymentController._on_combat_squad_split_confirmed calls when the player
# answers "Split" (Godot has no action for it; the web engine's
# ORK11E_SPLIT_UNIT reproduces its writes). Board: the GUT test save
# tests/saves/ork11e_orks_active with P1 = the codex roster's Kommandos (10
# models, UNDEPLOYED) and Gretchin (10 models), P2 = Custodian Guard A-C, Deployment phase.
#   split          the 5 + 5 split (source keeps models 0-4, U_KOMMANDOS_A_SPLIT takes 5-9)
#   no_flags       the same with no `flags` key on the source (key creation order)
#   collision      U_KOMMANDOS_A_SPLIT already exists: the sibling is ..._SPLIT1
#   dead_model     one model dead (9 alive): refused
#   deployed       status DEPLOYED: refused
#   no_ability     the Gretchin (10 models, no Taktikal Know-wotz): refused
#   resplit        the split again on the source half (5 alive): refused
# Recorded per case: the state before, the return value, the units after.
#
# Usage (repo root; refuses a dirty 40k/ unless --allow-dirty):
#   export PATH="$HOME/bin:$PATH"
#   godot --headless --path 40k -s tools/parity/export_ork_split_goldens.gd -- \
#       --out=$PWD/web/packages/engine/test/fixtures/godot-ork-split-goldens.json
#   gzip -9 -n -f web/packages/engine/test/fixtures/godot-ork-split-goldens.json
#
# Pure tooling: changes no game behaviour, writes nothing into res://.

const Lib = preload("res://tools/parity/data_goldens_lib.gd")
const SAVE := "res://tests/saves/ork11e_orks_active.w40ksave"
const ROSTER := "ork11e_ab_roster_c"
const KEEP_P2 := ["U_CUSTODIAN_GUARD_A", "U_CUSTODIAN_GUARD_B", "U_CUSTODIAN_GUARD_C"]
const KOMMANDOS := "U_KOMMANDOS_A"
const GRETCHIN := "U_GRETCHIN_A"

var _out_path := ""
var _allow_dirty := false
var _frames := 0
var _done := false
var _gs

func _initialize() -> void:
	for a in OS.get_cmdline_user_args():
		var s := str(a)
		if s.begins_with("--out="):
			_out_path = s.split("=", true, 1)[1]
		elif s == "--allow-dirty":
			_allow_dirty = true
	if _out_path == "":
		_out_path = "user://parity/godot-ork-split-goldens.json"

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
		push_error("[OrkSplitGoldens] 40k/ has local changes (%s); refusing (pass --allow-dirty to override)" % commit)
		return 3
	_gs = root.get_node("GameState")
	GameConstants.edition = 11
	var base: Dictionary = root.get_node("StateSerializer").deserialize_game_state(FileAccess.get_file_as_string(SAVE))
	if base.is_empty():
		push_error("[OrkSplitGoldens] cannot read %s" % SAVE)
		return 2
	var roster: Dictionary = root.get_node("ArmyListManager")._process_army_data(JSON.parse_string(FileAccess.get_file_as_string("res://tests/fixtures/%s.json" % ROSTER)), 1)
	var board := _board(base, roster)
	if not board.units.has(KOMMANDOS):
		push_error("[OrkSplitGoldens] %s is not in %s" % [KOMMANDOS, ROSTER])
		return 2
	var cases: Array = []
	cases.append(_case("split", board, KOMMANDOS, func(_s): pass))
	cases.append(_case("no_flags", board, KOMMANDOS, func(s): s.units[KOMMANDOS].erase("flags")))
	cases.append(_case("collision", board, KOMMANDOS, func(s):
		var dummy: Dictionary = s.units[KOMMANDOS].duplicate(true)
		dummy["id"] = KOMMANDOS + "_SPLIT"
		s.units[KOMMANDOS + "_SPLIT"] = dummy))
	cases.append(_case("dead_model", board, KOMMANDOS, func(s): s.units[KOMMANDOS].models[3]["alive"] = false))
	cases.append(_case("deployed", board, KOMMANDOS, func(s): s.units[KOMMANDOS]["status"] = GameStateData.UnitStatus.DEPLOYED))
	cases.append(_case("no_ability", board, GRETCHIN, func(_s): pass))
	# The split again on the source half (5 alive after the first split).
	var resplit := _case("resplit", board, KOMMANDOS, func(_s): pass)
	_gs.load_from_snapshot(resplit.state.duplicate(true))
	_gs.split_unit_at_deployment(KOMMANDOS)
	resplit["state"] = _gs.state.duplicate(true)
	resplit["sibling_id"] = _gs.split_unit_at_deployment(KOMMANDOS)
	resplit["units_after"] = _gs.state.units.duplicate(true)
	cases.append(resplit)
	var out := {"header": Lib.header("ork_split", {"format": "w40k-ork-split-goldens", "format_version": 1}),
		"save": SAVE.get_file(), "roster": ROSTER, "cases": cases}
	if not Lib.write_text(_out_path, Lib.to_json(out)):
		return 2
	print("[OrkSplitGoldens] wrote %s (%d cases)" % [_out_path, cases.size()])
	return 0

## P2 Custodian Guard A-C, P1 the roster's Kommandos and Gretchin (UNDEPLOYED, no positions).
func _board(base: Dictionary, roster: Dictionary) -> Dictionary:
	var s: Dictionary = base.duplicate(true)
	for uid in s.units.keys():
		if int(s.units[uid].get("owner", 0)) == 1 or not uid in KEEP_P2:
			s.units.erase(uid)
	for k in roster.get("units", {}):
		if not (str(k) == KOMMANDOS or str(k) == GRETCHIN):
			continue
		var u: Dictionary = roster.units[k].duplicate(true)
		u["id"] = k
		u["owner"] = 1
		u["status"] = GameStateData.UnitStatus.UNDEPLOYED
		u["flags"] = {}
		for m in u.get("models", []):
			m["alive"] = true
			m["position"] = null
			m["current_wounds"] = int(m.get("wounds", 1))
		s.units[k] = u
	s.factions["1"] = roster.get("faction", {}).duplicate(true)
	s.meta["phase"] = GameStateData.Phase.DEPLOYMENT
	s.meta["active_player"] = 1
	return s

func _case(name: String, board: Dictionary, unit_id: String, prep: Callable) -> Dictionary:
	var s: Dictionary = board.duplicate(true)
	prep.call(s)
	_gs.load_from_snapshot(s.duplicate(true))
	var rec := {"name": name, "unit_id": unit_id, "state": _gs.state.duplicate(true)}
	rec["sibling_id"] = _gs.split_unit_at_deployment(unit_id)
	rec["units_after"] = _gs.state.units.duplicate(true)
	return rec
