extends SceneTree
# Parity oracle for web/packages/ai/src/plans/record.ts (PlanRecorder.gd, PM-5).
#
# For each save fixture and each player, runs PlanRecorder.build_plan on the loaded state, in
# variants that reach every branch of the recorder:
#   base       : the state as loaded
#   painted    : meta.plan_earmarks painted on this seat's units (all five verbs, RESERVE_UNTIL on a
#                placed unit, a duplicate entry, an entry for the other seat's unit, a removed unit)
#   phase_log  : a phase_log naming the seat's units in reverse order (+ a reserves entry, another
#                action type, a duplicate) and the editor's info (name, author, arrival_round 3)
#   config     : meta.game_config (army files, mission, deployment, an unknown terrain layout id that
#                must be dropped), terrain_layout / deployment_type cleared, one unit embarked in
#                another, one model without a position (partial unit: skipped)
# The record holds the INPUT the recorder read (a trimmed copy of the state: units, meta, board
# objectives / terrain, factions, phase_log; Vector2 -> {x, y}), the terrain pieces passed (the
# state's board.terrain_features: id + position), the info, and Godot's plan. The TS test feeds the
# same input to buildPlan and compares the plan exactly.
#
# Usage (repo root, clean tree):
#   godot --headless --path 40k -s tools/parity/export_plan_recorder_goldens.gd -- --out=/abs/out.json
#   gzip -9 -n -c /abs/out.json > web/packages/ai/test/fixtures/godot-plan-recorder.json.gz

const Lib = preload("res://tools/parity/data_goldens_lib.gd")
const PlanRecorderScript = preload("res://scripts/PlanRecorder.gd")

const FORMAT := "plan_recorder_goldens"
const FORMAT_VERSION := 1
const SAVES := [
	"asym_2000_postdeploy",
	"asym_2000_reserves_postdeploy",
	"asym_orks_vs_custodes_postdeploy",
	"audit_baseline_postdeploy",
	"audit_baseline_postdeploy_p2first",
	"asym_2000_predeploy",
	"cus11e_c5_active",
	"ork11e_orks_active",
]

var _out_path := ""
var _allow_dirty := false
var _frames := 0
var _done := false

func _initialize() -> void:
	for a in OS.get_cmdline_user_args():
		var s := str(a)
		if s.begins_with("--out="):
			_out_path = s.split("=", true, 1)[1]
		elif s == "--allow-dirty":
			_allow_dirty = true

func _process(_delta: float) -> bool:
	_frames += 1
	if _frames < 2 or _done:
		return _done
	_done = true
	quit(_run())
	return true

func _run() -> int:
	if _out_path == "":
		push_error("[PlanRecGoldens] usage: --out=file.json")
		return 2
	var commit := Lib.git_commit()
	if commit.ends_with("-dirty") and not _allow_dirty:
		push_error("[PlanRecGoldens] 40k/ has local changes (%s); refusing (pass --allow-dirty to override)" % commit)
		return 3
	var cases: Array = []
	for save in SAVES:
		var path := "res://tests/saves/%s.w40ksave" % save
		if not FileAccess.file_exists(path):
			push_error("[PlanRecGoldens] missing %s" % path)
			return 4
		var ok: bool = root.get_node("SaveLoadManager")._load_game_from_path(path)
		if not ok:
			push_error("[PlanRecGoldens] could not load %s" % path)
			return 5
		var loaded: Dictionary = root.get_node("GameState").state.duplicate(true)
		for player in [1, 2]:
			for variant in ["base", "painted", "phase_log", "config"]:
				var st: Dictionary = loaded.duplicate(true)
				var info := {"player": player}
				if variant == "painted":
					_paint(st, player)
				elif variant == "config":
					_config(st, player)
				elif variant == "phase_log":
					_phase_log(st, player)
					info = {"player": player, "name": "  Recorded plan %d  " % player, "author": "parity", "description": "golden", "arrival_round": 3}
				var terrain: Array = _terrain(st)
				var plan: Dictionary = PlanRecorderScript.build_plan(st, info, terrain)
				cases.append({
					"save": save,
					"player": player,
					"variant": variant,
					"info": info,
					"input": _plain(_trim(st)),
					"terrain": _plain(terrain),
					"plan": _plain(plan),
				})
		print("[PlanRecGoldens] %s: %d cases so far" % [save, cases.size()])
	var out := {
		"header": Lib.header("plan_recorder", {"format": FORMAT, "format_version": FORMAT_VERSION}),
		"cases": cases,
	}
	var f := FileAccess.open(_out_path, FileAccess.WRITE)
	f.store_string(JSON.stringify(out, "", false, true))
	f.close()
	print("[PlanRecGoldens] wrote %d cases to %s" % [cases.size(), _out_path])
	return 0

## The seat's unit ids in state order.
func _own(st: Dictionary, player: int) -> Array:
	var ids: Array = []
	for uid in st.get("units", {}):
		if int(st.units[uid].get("owner", 0)) == player:
			ids.append(str(uid))
	return ids

func _paint(st: Dictionary, player: int) -> void:
	var own := _own(st, player)
	var other := _own(st, 3 - player)
	var obj_id := ""
	for o in st.get("board", {}).get("objectives", []):
		obj_id = str(o.get("id", ""))
		break
	var verbs := [
		{"verb": "HOLD_OBJECTIVE", "target": obj_id},
		{"verb": "RESERVE_UNTIL", "round": 3},
		{"verb": "PUSH_CENTER"},
		{"verb": "SCREEN"},
		{"verb": "HUNT_CHARACTERS"},
	]
	var marks: Array = []
	for i in range(min(own.size(), verbs.size())):
		var e: Dictionary = verbs[i].duplicate(true)
		e["unit"] = own[i]
		marks.append(e)
	if own.size() > 0:
		marks.append({"unit": own[0], "verb": "SCREEN"})  # duplicate: dropped
	if other.size() > 0:
		marks.append({"unit": other[0], "verb": "SCREEN"})  # other seat: dropped
	marks.append({"unit": "U_NOT_THERE", "verb": "SCREEN"})  # removed unit: dropped
	marks.append("not a dict")
	if not st.has("meta"):
		st["meta"] = {}
	st.meta["plan_earmarks"] = marks

func _phase_log(st: Dictionary, player: int) -> void:
	var own := _own(st, player)
	own.reverse()
	var log: Array = []
	for i in range(own.size()):
		var t := "DEPLOY_UNIT" if i % 3 != 1 else "COMPOSITE_DEPLOY"
		log.append({"type": t, "unit_id": own[i], "player": player})
	if own.size() > 1:
		log.insert(1, {"type": "PLACE_IN_RESERVES", "unit_id": own[1], "player": player})
		log.append({"type": "DEPLOY_UNIT", "unit_id": own[0], "player": player})  # duplicate
	log.append({"type": "END_DEPLOYMENT", "player": player})
	var other := _own(st, 3 - player)
	if other.size() > 0:
		log.insert(0, {"type": "DEPLOY_UNIT", "unit_id": other[0], "player": 3 - player})
	st["phase_log"] = log

func _config(st: Dictionary, player: int) -> void:
	var zone := str(st.get("meta", {}).get("deployment_type", ""))
	st.meta["game_config"] = {
		"player1_army": "army_one_p1",
		"player2_army": "army_two_p2",
		"mission": "take_and_hold",
		"deployment": zone,
		"terrain": "no_such_layout_42",
	}
	st.meta["deployment_type"] = ""
	if st.has("board"):
		st.board["terrain_layout"] = ""
	var own := _own(st, player)
	if own.size() >= 3:
		st.units[own[1]]["embarked_in"] = own[0]
		var models: Array = st.units[own[2]].get("models", [])
		if models.size() > 0:
			models[models.size() - 1]["position"] = null

func _terrain(st: Dictionary) -> Array:
	var out: Array = []
	for t in st.get("board", {}).get("terrain_features", []):
		if t is Dictionary:
			out.append({"id": t.get("id", ""), "position": t.get("position", null)})
	return out

## The fields PlanRecorder (and PlanManager.resolve_game_identity) read.
func _trim(st: Dictionary) -> Dictionary:
	var units := {}
	for uid in st.get("units", {}):
		var u: Dictionary = st.units[uid]
		var models: Array = []
		for m in u.get("models", []):
			models.append({"id": m.get("id", ""), "position": m.get("position", null)})
		units[uid] = {
			"owner": u.get("owner", 0),
			"status": u.get("status", 0),
			"attached_to": u.get("attached_to", null),
			"embarked_in": u.get("embarked_in", null),
			"meta": {"name": u.get("meta", {}).get("name", uid)},
			"models": models,
		}
	var meta: Dictionary = st.get("meta", {})
	var board: Dictionary = st.get("board", {})
	return {
		"units": units,
		"meta": {
			"game_config": meta.get("game_config", {}),
			"deployment_type": meta.get("deployment_type", ""),
			"plan_earmarks": meta.get("plan_earmarks", []),
		},
		"board": {
			"objectives": board.get("objectives", []),
			"terrain_layout": board.get("terrain_layout", ""),
		},
		"factions": st.get("factions", {}),
		"phase_log": st.get("phase_log", []),
	}

## JSON-safe copy: Vector2 -> {x, y}, PackedVector2Array -> [{x, y}].
func _plain(v):
	if v is Vector2:
		return {"x": v.x, "y": v.y}
	if v is PackedVector2Array:
		var a: Array = []
		for p in v:
			a.append({"x": p.x, "y": p.y})
		return a
	if v is Dictionary:
		var d := {}
		for k in v:
			d[k] = _plain(v[k])
		return d
	if v is Array:
		return v.map(func(x): return _plain(x))
	return v
