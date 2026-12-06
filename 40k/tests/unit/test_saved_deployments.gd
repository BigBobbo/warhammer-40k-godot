extends SceneTree

# Saved Deployments — the parts the windowed scenario cannot reach cheaply.
#
# The windowed scenario (tests/scenarios/sp/saved_deployments_practice_and_reuse.json)
# proves the player path at seat 1. This file pins the seat-independence
# contract, which a real game hits whenever the player sits at seat 2 or both
# seats use the same list:
#   - a SEAT-2 recording is stored in the P1 frame: ids lose `_P2`, positions
#     go through [44-x, 60-y], and the result passes PlanValidator;
#   - loaded back at seat 2, next_action() puts every model within 0.5" of
#     where it was recorded; loaded at seat 1 it lands inside the P1 zone;
#   - formations_choices() re-keys attachments / embarkations / reserves;
#   - save() refuses an empty recording; save / list / delete round-trip.
#
# Run with: godot --headless --path . -s tests/unit/test_saved_deployments.gd

# Nothing preloaded: the manager load()s AIDecisionMaker lazily and that drags
# in autoloads, which only exist once the deferred _run() fires.
const MANAGER_PATH := "res://scripts/SavedDeploymentManager.gd"
const VALIDATOR_PATH := "res://scripts/PlanValidator.gd"

const PPI := 40.0
const TOLERANCE_IN := 0.5
const STATUS_UNDEPLOYED := 0
const STATUS_DEPLOYED := 2
const STATUS_IN_RESERVES := 7

var SDM
var PV
var _pass_count := 0
var _fail_count := 0


func _init():
	create_timer(0.2).timeout.connect(_run)


func _run():
	print("\n=== Saved Deployments Tests ===\n")
	SDM = load(MANAGER_PATH)
	PV = load(VALIDATOR_PATH)
	if SDM == null or PV == null:
		_assert(false, "scripts load at run time")
	else:
		test_seat2_recording_is_p1_frame()
		test_seat2_roundtrip()
		test_seat1_load_of_seat2_recording()
		test_formations_choices_rekey()
		test_save_list_delete()
	print("\n=== Results: %d passed, %d failed ===" % [_pass_count, _fail_count])
	quit(1 if _fail_count > 0 else 0)


# ------------------------------------------------------------ fixtures

func _model(x_in, y_in, id: String) -> Dictionary:
	return {"id": id, "alive": true, "base_mm": 32, "base_type": "circular",
		"position": null if x_in == null else Vector2(float(x_in) * PPI, float(y_in) * PPI)}


func _unit(owner_id: int, name: String, positions_in: Array, status: int = STATUS_DEPLOYED) -> Dictionary:
	var models: Array = []
	for i in range(positions_in.size()):
		var p = positions_in[i]
		models.append(_model(p[0], p[1], "m%d" % (i + 1)))
	return {"owner": owner_id, "status": status,
		"meta": {"name": name, "keywords": ["INFANTRY"], "points": 50}, "models": models}


## A MIRROR match (both seats recon_stomps), recorded at SEAT 2 on hammer_anvil
## (P2 zone is y 42..60). ArmyListManager re-keys the second copy with _P2.
func _mirror_state() -> Dictionary:
	var reserved := _unit(2, "Deffkoptas Alpha", [[null, null]], STATUS_IN_RESERVES)
	var passenger := _unit(2, "Gretchin Beta", [[null, null]], STATUS_UNDEPLOYED)
	passenger["embarked_in"] = "U_STOMPA_A_P2"
	var character := _unit(2, "Deffkilla Wartrike Alpha", [[null, null]], STATUS_UNDEPLOYED)
	character["attached_to"] = "U_STORMBOYZ_A_P2"
	return {
		"units": {
			# seat 1's own copy, untouched by a seat-2 recording
			"U_GRETCHIN_A": _unit(1, "Gretchin Alpha", [[8.0, 6.0], [9.5, 6.0]]),
			"U_GRETCHIN_A_P2": _unit(2, "Gretchin Alpha", [[10.0, 50.0], [11.5, 50.0], [13.0, 50.0]]),
			"U_STORMBOYZ_A_P2": _unit(2, "Stormboyz Alpha", [[25.0, 46.0], [26.5, 46.0]]),
			"U_STOMPA_A_P2": _unit(2, "Stompa", [[33.0, 52.0]]),
			"U_DEFFKOPTAS_A_P2": reserved,
			"U_GRETCHIN_B_P2": passenger,
			"U_DEFFKILLA_WARTRIKE_A_P2": character,
		},
		"factions": {"1": {"name": "Orks"}, "2": {"name": "Orks", "detachment": "Kult of Speed"}},
		"board": {"terrain_layout": "", "objectives": []},
		"meta": {
			"deployment_type": "hammer_anvil",
			"active_player": 2,
			"battle_round": 1,
			"game_config": {"player1_army": "recon_stomps", "player2_army": "recon_stomps",
				"deployment": "hammer_anvil", "terrain": "", "mission": "take_and_hold"},
		},
		"phase_log": [
			{"type": "DEPLOY_UNIT", "unit_id": "U_STOMPA_A_P2"},
			{"type": "DEPLOY_UNIT", "unit_id": "U_GRETCHIN_A_P2"},
			{"type": "DEPLOY_UNIT", "unit_id": "U_STORMBOYZ_A_P2"},
		],
	}


func _undeployed_copy(state: Dictionary, player: int) -> Dictionary:
	"""The same board before deployment: `player`'s placed units back to
	UNDEPLOYED with no positions, everything else removed."""
	var snap := state.duplicate(true)
	var keep := {}
	for uid in snap["units"]:
		var u: Dictionary = snap["units"][uid]
		if int(u["owner"]) != player or int(u["status"]) != STATUS_DEPLOYED:
			continue
		u["status"] = STATUS_UNDEPLOYED
		for m in u["models"]:
			m["position"] = null
		keep[uid] = u
	snap["units"] = keep
	snap["meta"]["active_player"] = player
	return snap


func _place_all(dep: Dictionary, player: int, snap: Dictionary) -> Dictionary:
	"""Drive next_action() to exhaustion, committing each action. Returns
	{live_id: [Vector2 px]}."""
	var placed := {}
	for _i in range(20):
		var avail: Array = []
		for uid in snap["units"]:
			if int(snap["units"][uid]["status"]) == STATUS_UNDEPLOYED:
				avail.append({"type": "DEPLOY_UNIT", "unit_id": uid})
		var nxt: Dictionary = SDM.next_action(dep, player, snap, avail, {})
		if nxt.is_empty() or nxt.has("skipped_unit"):
			if nxt.has("skipped_unit"):
				_assert(false, "unexpected skip of %s" % nxt["skipped_unit"])
			break
		var action: Dictionary = nxt["action"]
		_assert(int(action.get("player", 0)) == player and bool(action.get("from_saved_deployment", false))
			and not action.has("_ai_description"), "%s: human action for player %d, no _ai keys" % [nxt["unit_id"], player])
		var positions: Array = action["model_positions"]
		var models: Array = snap["units"][nxt["unit_id"]]["models"]
		for k in range(models.size()):
			models[k]["position"] = positions[k]
		snap["units"][nxt["unit_id"]]["status"] = STATUS_DEPLOYED
		placed[nxt["unit_id"]] = positions
	return placed


# ------------------------------------------------------------ tests

func test_seat2_recording_is_p1_frame() -> void:
	print("\n-- seat-2 recording is stored in the P1 frame --")
	var dep: Dictionary = SDM.build_from_state(_mirror_state(), 2, {"name": "Seat 2 test"})
	_assert(str(dep.get("purpose", "")) == "player_deployment", "purpose tag set")
	_assert(dep.get("earmarks", null) == [], "no earmarks")
	var ids := []
	for p in dep["deployment"]["placements"]:
		ids.append(str(p["unit"]))
	ids.sort()
	_assert(ids == ["U_GRETCHIN_A", "U_STOMPA_A", "U_STORMBOYZ_A"], "placements re-keyed without _P2: %s" % str(ids))
	_assert(dep["deployment"]["order"] == ["U_STOMPA_A", "U_GRETCHIN_A", "U_STORMBOYZ_A"],
		"order kept from the phase log, re-keyed: %s" % str(dep["deployment"]["order"]))
	for p in dep["deployment"]["placements"]:
		if str(p["unit"]) == "U_GRETCHIN_A":
			var first = p["models_inches"][0]
			_assert(abs(float(first[0]) - 34.0) < 0.01 and abs(float(first[1]) - 10.0) < 0.01,
				"(10, 50) mirrored to (34, 10): %s" % str(first))
			_assert(not p.has("anchors"), "seat-2 anchors dropped (wrong frame)")
	_assert(dep["deployment"]["reserves"].size() == 1 and str(dep["deployment"]["reserves"][0]["unit"]) == "U_DEFFKOPTAS_A",
		"reserve re-keyed")
	_assert(str(dep["deployment"]["embarkations"][0]["transport"]) == "U_STOMPA_A", "embarkation re-keyed")
	_assert(str(dep["deployment"]["attachments"][0]["bodyguard"]) == "U_STORMBOYZ_A", "attachment re-keyed")
	var v: Dictionary = PV.validate_plan(dep)
	_assert(v.get("valid", false), "validates: %s" % "; ".join(v.get("errors", [])))


func test_seat2_roundtrip() -> void:
	print("\n-- loaded back at seat 2, every model lands where it was recorded --")
	var state := _mirror_state()
	var dep: Dictionary = SDM.build_from_state(state, 2, {"name": "Seat 2 test"})
	var placed := _place_all(dep, 2, _undeployed_copy(state, 2))
	_assert(placed.size() == 3, "all 3 placed units reproduced (%d)" % placed.size())
	for uid in placed:
		var worst := 0.0
		var original: Array = state["units"][uid]["models"]
		for k in range(original.size()):
			worst = maxf(worst, (Vector2(placed[uid][k]) / PPI).distance_to(Vector2(original[k]["position"]) / PPI))
		_assert(worst <= TOLERANCE_IN, "%s within %.1fin (worst %.3fin)" % [uid, TOLERANCE_IN, worst])


func test_seat1_load_of_seat2_recording() -> void:
	print("\n-- the same file loaded at seat 1 lands in the P1 zone --")
	var state := _mirror_state()
	var dep: Dictionary = SDM.build_from_state(state, 2, {"name": "Seat 2 test"})
	# Seat 1 board: the plain (un-suffixed) copies, undeployed.
	var snap := state.duplicate(true)
	var units := {}
	for uid in ["U_GRETCHIN_A_P2", "U_STORMBOYZ_A_P2", "U_STOMPA_A_P2"]:
		var u: Dictionary = snap["units"][uid].duplicate(true)
		u["owner"] = 1
		u["status"] = STATUS_UNDEPLOYED
		for m in u["models"]:
			m["position"] = null
		units[uid.trim_suffix("_P2")] = u
	snap["units"] = units
	var placed := _place_all(dep, 1, snap)
	_assert(placed.size() == 3, "all 3 placed at seat 1 (%d)" % placed.size())
	var ok := true
	for uid in placed:
		for pos in placed[uid]:
			if Vector2(pos).y / PPI > 18.0:
				ok = false
	_assert(ok, "every seat-1 model inside the P1 zone (y <= 18in)")


func test_formations_choices_rekey() -> void:
	print("\n-- formations_choices re-keys onto the live seat-2 ids --")
	var state := _mirror_state()
	var dep: Dictionary = SDM.build_from_state(state, 2, {"name": "Seat 2 test"})
	var c: Dictionary = SDM.formations_choices(dep, 2, state["units"])
	_assert(c["leader_attachments"] == {"U_DEFFKILLA_WARTRIKE_A_P2": "U_STORMBOYZ_A_P2"}, "attachment: %s" % str(c["leader_attachments"]))
	_assert(c["transport_embarkations"] == {"U_STOMPA_A_P2": ["U_GRETCHIN_B_P2"]}, "embarkation: %s" % str(c["transport_embarkations"]))
	_assert(c["reserves"] == ["U_DEFFKOPTAS_A_P2"], "reserves: %s" % str(c["reserves"]))


func test_save_list_delete() -> void:
	print("\n-- save / list / delete --")
	var empty: Dictionary = SDM.save({"name": "nothing", "deployment": {"placements": [], "reserves": []}})
	_assert(not empty.get("success", true), "an empty recording is refused")
	var dep: Dictionary = SDM.build_from_state(_mirror_state(), 2, {"name": "Unit Test Saved Deployment"})
	var r: Dictionary = SDM.save(dep)
	_assert(r.get("success", false), "saved: %s" % str(r.get("errors", [])))
	var found := false
	for e in SDM.list_deployments("recon_stomps"):
		if str(e["path"]) == str(r.get("path", "")):
			found = true
			_assert(int(e["summary"]["placed"]) == 3, "summary counts 3 placements")
			_assert(SDM.match_kind(e, "hammer_anvil", "") == SDM.MATCH_EXACT, "matches hammer_anvil")
			_assert(SDM.match_kind(e, "search_and_destroy", "") == SDM.MATCH_OTHER_ZONE, "flags another zone")
	_assert(found, "listed under its army")
	_assert(SDM.list_deployments("custodes_lions").filter(func(e): return str(e["path"]) == str(r.get("path", ""))).is_empty(),
		"not listed under another army")
	var again: Dictionary = SDM.save(dep)
	_assert(again.get("overwritten", false), "re-saving the same name overwrites")
	_assert(SDM.delete(str(r.get("path", ""))), "deleted")
	_assert(not FileAccess.file_exists(str(r.get("path", ""))), "file gone")


func _assert(condition: bool, label: String) -> void:
	if condition:
		_pass_count += 1
		print("  PASS: %s" % label)
	else:
		_fail_count += 1
		print("  FAIL: %s" % label)
