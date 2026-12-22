extends SceneTree

# Parity oracle for the 11e ACTIONS system (session Y1, checklist 2.10):
# ActionsManager.get_startable_actions / can_start_action / start_action /
# get_action (scripts/rules/ActionsManager.gd) with MissionManager's per-unit
# mission actions (_register_mission_actions_11e, can_start_mission_action_11e:
# Sabotage / Vanguard Operation / Extract Intelligence), on Godot test boards.
#
# Per save x primary-card variant (both players get the same card: none,
# sabotage, vanguard_operation, gather_intel), the registry is rebuilt as a
# game does (clear_registry, then MissionManager._register_mission_actions_11e
# from initialize_dispositions_11e; hold_position only when nothing registered,
# _ensure_defaults), and for every positioned unit (player = its owner, turn =
# the battle round) the exporter records:
#   startable   get_startable_actions(unit, snapshot, owner, round)
#   can         can_start_action(unit, snapshot)
#   starts      for every registered action id: start_action(...) -> {success,
#               errors, changes}, and get_startable_actions again right after
#               (the once-per-turn use count), the counts cleared before the next id
#   defs        the registry's ids in iteration order, and get_action(id).name
# TerrainManager.terrain_features is the loaded board's list (a save with a
# board.terrain_layout gets the layout's features in Godot, which the TS save
# loader does not reload), recorded per board as `terrain`: the TS side takes it
# as state.board.terrain_features. MissionManager.load_state(state.mission_manager).
#
# Usage (repo root; refuses a dirty 40k/ unless --allow-dirty):
#   export PATH="$HOME/bin:$PATH"
#   godot --headless --path 40k -s tools/parity/export_actions_goldens.gd -- \
#       --out=$PWD/web/packages/engine/test/fixtures/godot-actions-11e.json
#   gzip -9 -n -f web/packages/engine/test/fixtures/godot-actions-11e.json
#
# Pure tooling: changes no game behaviour, writes nothing into res://.

const Lib = preload("res://tools/parity/data_goldens_lib.gd")
const SAVES := [
	"res://tests/saves/cus11e_c7_shoot.w40ksave",
	"res://tests/saves/ork11e_ab_shoot.w40ksave",
	"res://tests/saves/cus11e_c5_active.w40ksave",
	"res://tests/saves/audit_383_battleshock_shoot.w40ksave",
	"res://tests/saves/attached_leader_only_engaged_11e.w40ksave",
	"res://tests/saves/los_terrain_area_11e_near.w40ksave",
]
const CARDS := ["", "sabotage", "vanguard_operation", "gather_intel"]
const MAX_UNITS := 14

var _out_path := ""
var _allow_dirty := false
var _frames := 0
var _done := false
var _gs
var _mm
var _tm

func _initialize() -> void:
	for a in OS.get_cmdline_user_args():
		var s := str(a)
		if s.begins_with("--out="):
			_out_path = s.split("=", true, 1)[1]
		elif s == "--allow-dirty":
			_allow_dirty = true
	if _out_path == "":
		_out_path = "user://parity/godot-actions-11e.json"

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
		push_error("[ActionsGoldens] 40k/ has local changes (%s); refusing (pass --allow-dirty to override)" % commit)
		return 3
	_gs = root.get_node("GameState")
	_mm = root.get_node("MissionManager")
	_tm = root.get_node("TerrainManager")
	GameConstants.edition = 11
	var boards: Array = []
	var n := 0
	for path in SAVES:
		var base: Dictionary = root.get_node("StateSerializer").deserialize_game_state(FileAccess.get_file_as_string(path))
		if base.is_empty():
			push_error("[ActionsGoldens] cannot read %s" % path)
			return 2
		for card in CARDS:
			var board := _board(path, base, card)
			n += board.units.size()
			boards.append(board)
		print("[ActionsGoldens] %s: %d unit cases per card" % [path.get_file(), boards[-1].units.size()])
	ActionsManager.clear_registry()
	var out := {"header": Lib.header("actions_11e", {"format": "w40k-actions-11e", "format_version": 1}), "boards": boards}
	if not Lib.write_text(_out_path, Lib.to_json(out)):
		return 2
	print("[ActionsGoldens] wrote %s (%d unit cases)" % [_out_path, n])
	return 0

func _positioned(u: Dictionary) -> bool:
	for m in u.get("models", []):
		if m.get("alive", true) and m.get("position", null) != null:
			return true
	return false

func _load(base: Dictionary, card: String) -> void:
	_gs.load_from_snapshot(base.duplicate(true))
	var mm_dump: Dictionary = _gs.state.get("mission_manager", {})
	_mm.load_state(mm_dump.duplicate(true))
	if card != "":
		var ppm := {}
		for pk in ["1", "2"]:
			ppm[pk] = {"id": card}
		_mm.player_primary_missions = ppm
	_tm.terrain_features = _gs.state.board.get("terrain_features", [])
	# a game: initialize_dispositions_11e registers the cards' mission actions on a fresh registry
	ActionsManager.clear_registry()
	_mm._register_mission_actions_11e()

func _board(path: String, base: Dictionary, card: String) -> Dictionary:
	_load(base, card)
	var round := int(_gs.get_battle_round())
	var ids: Array = []
	for uid in base.units:
		var u: Dictionary = base.units[uid]
		if not _positioned(u) or bool(u.get("embarked_in", null) not in [null, ""]):
			continue
		ids.append(str(uid))
	ids.sort()
	ids = ids.slice(0, MAX_UNITS)
	var units: Array = []
	for uid in ids:
		units.append(_unit_case(uid, round))
	if card == "vanguard_operation":
		units.append_array(_vanguard_cases(ids, round))
	var defs: Array = []
	for k in ActionsManager._definitions:
		defs.append({"id": str(k), "name": ActionsManager.get_action(str(k)).get("name", "")})
	return {"save": path.get_file(), "card": card, "round": round, "active_player": int(_gs.state.meta.get("active_player", 1)), "units": units, "defs": defs, "terrain": _terrain_view()}

## TerrainManager.terrain_features as the gates read them (id, type, piece_class,
## position, polygon): a save with a board.terrain_layout gets the layout's
## features on load, which the TS save loader does not reload (its
## terrainLayoutReload note), so the TS side takes these as its board terrain.
func _terrain_view() -> Array:
	var out: Array = []
	for t in _tm.terrain_features:
		var poly: Array = []
		for q in t.get("polygon", PackedVector2Array()):
			poly.append({"x": q.x, "y": q.y})
		var pos = t.get("position", Vector2.ZERO)
		if pos is Dictionary:
			pos = Vector2(pos.get("x", 0), pos.get("y", 0))
		out.append({"id": str(t.get("id", "")), "type": str(t.get("type", "")), "piece_class": str(t.get("piece_class", "")), "position": {"x": pos.x, "y": pos.y}, "polygon": poly})
	return out

## Vanguard needs a unit in a terrain area in the enemy's territory, which no
## test board has: per player, up to 2 units are moved (every alive model to the
## polygon's vertex average) into the first terrain area where
## can_start_mission_action_11e("vanguard") holds. The case records the moved
## positions (`relocated`); the board is restored after it.
func _vanguard_cases(ids: Array, round: int) -> Array:
	var out: Array = []
	for p in [1, 2]:
		var picked := 0
		for uid in ids:
			if picked >= 2:
				break
			var u: Dictionary = _gs.state.units[uid]
			if int(u.get("owner", 0)) != p:
				continue
			var saved: Array = []
			for m in u.get("models", []):
				saved.append(m.get("position", null))
			for t in _tm.terrain_features:
				if str(t.get("type", "")) == "barricade":
					continue
				var poly = t.get("polygon", PackedVector2Array())
				if poly.size() == 0:
					continue
				var c := Vector2.ZERO
				for q in poly:
					c += Vector2(q.x, q.y)
				c /= float(poly.size())
				var moved: Array = []
				for m in u.get("models", []):
					if m.get("alive", true) and m.get("position", null) != null:
						m["position"] = Vector2(c.x, c.y)
					moved.append(m.get("position", null))
				if _mm.can_start_mission_action_11e("vanguard", uid, p):
					var rec := _unit_case(uid, round)
					var rel: Array = []
					for pos in moved:
						rel.append(null if pos == null else {"x": pos.x, "y": pos.y})
					rec["relocated"] = rel
					rec["terrain_id"] = str(t.get("id", ""))
					out.append(rec)
					picked += 1
					break
			var i := 0
			for m in u.get("models", []):
				m["position"] = saved[i]
				i += 1
	return out

func _unit_case(uid: String, round: int) -> Dictionary:
	var owner := int(_gs.state.units[uid].get("owner", 0))
	ActionsManager._use_counts.clear()
	var snap: Dictionary = _gs.create_snapshot()
	var rec := {"unit_id": uid, "player": owner}
	rec["startable"] = ActionsManager.get_startable_actions(uid, snap, owner, round)
	rec["can"] = ActionsManager.can_start_action(uid, snap)
	var starts: Array = []
	for k in ActionsManager._definitions.keys():
		ActionsManager._use_counts.clear()
		var res: Dictionary = ActionsManager.start_action(uid, str(k), _gs.create_snapshot(), owner, round)
		starts.append({"id": str(k), "result": res, "startable_after": ActionsManager.get_startable_actions(uid, _gs.create_snapshot(), owner, round)})
	ActionsManager._use_counts.clear()
	rec["starts"] = starts
	return rec
