extends SceneTree

# Parity oracle for checklist item 2.8 (abilities): UnitAbilityManager's
# phase lifecycle — on_phase_start (Shooting / Charge / Fight: leader,
# always-on, enhancement and aura abilities), on_phase_end, and the Movement
# eligibility grants (on_movement_phase_start / _end) — over:
#   armies    every army in res://armies loaded for player 1 (ArmyListManager),
#             copied for player 2 ("<id>_P2"), every CHARACTER attached to the
#             first non-CHARACTER unit of its side, models on a fixed px grid
#             (so auras reach across the table and between the sides); the
#             input units are written inline;
#   bundle    every snapshot of the given replay bundle (initial, sampled,
#             final); the TS test reads the state from the bundle.
# For each case the same op script runs from an empty manager state:
#   start(8) end(8) start(9) end(9) start(10) end(10) move_start move_end
# and after each op every unit's flags and the manager dump are recorded, plus
# "log": the GameEventLog entries of type 'ability' the op added
# (add_ability_entry, "P<n>: " prefix included), in order.
#
# Usage (refuses a dirty 40k/ unless --allow-dirty):
#   godot --headless --path 40k -s tools/parity/export_ability_goldens.gd -- \
#       --bundle=$PWD/web/packages/engine/test/fixtures/replay-bundle-asym-1001.json.gz \
#       --out=$PWD/web/packages/engine/test/fixtures/godot-ability-goldens.json
#   gzip -9 -n -f web/packages/engine/test/fixtures/godot-ability-goldens.json
#
# Pure tooling: changes no game behaviour, writes nothing into res://.

const Lib = preload("res://tools/parity/data_goldens_lib.gd")
const OPS := [["start", 8], ["end", 8], ["start", 9], ["end", 9], ["start", 10], ["end", 10], ["move_start", 7], ["move_end", 7]]

var _out_path := ""
var _bundle_path := ""
var _allow_dirty := false
var _frames := 0
var _done := false
var _gs
var _uam
var _mm

func _initialize() -> void:
	for a in OS.get_cmdline_user_args():
		var s := str(a)
		if s.begins_with("--out="):
			_out_path = s.split("=", true, 1)[1]
		elif s.begins_with("--bundle="):
			_bundle_path = s.split("=", true, 1)[1]
		elif s == "--allow-dirty":
			_allow_dirty = true
	if _out_path == "":
		_out_path = "user://parity/godot-ability-goldens.json"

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
		push_error("[AbilityGoldens] 40k/ has local changes (%s); refusing" % commit)
		return 3
	_gs = root.get_node("GameState")
	_uam = root.get_node("UnitAbilityManager")
	_mm = root.get_node("MissionManager")
	var alm = root.get_node("ArmyListManager")
	GameConstants.edition = 11
	var saved: Dictionary = _gs.state.duplicate(true)
	var out := {"header": Lib.header("abilities", {"format": "w40k-ability-goldens", "format_version": 1}), "ops": OPS, "armies": [], "bundle": []}
	var dir := DirAccess.open("res://armies")
	var names: Array = []
	for f in dir.get_files():
		if f.ends_with(".json"):
			names.append(f.get_basename())
	names.sort()
	for name in names:
		var st: Dictionary = saved.duplicate(true)
		st["units"] = {}
		st["factions"] = {}
		st["board"] = {"objectives": []}
		_gs.state = st
		alm.apply_army_to_game_state(alm.load_army_list(name, 1), 1)
		var units := _arrange(_gs.state.get("units", {}))
		var case_state := {"meta": {"phase": 8, "active_player": 1, "battle_round": 2}, "players": {"1": {"cp": 0}, "2": {"cp": 0}},
			"factions": {}, "board": {"objectives": []}, "units": units}
		out.armies.append({"army": name, "units": units, "steps": _script(case_state)})
		print("[AbilityGoldens] %s: %d units" % [name, units.size()])
	# every implemented generic ABILITY_EFFECTS row on synthetic units
	var rows_units := _rows_units()
	var rows_state := {"meta": {"phase": 8, "active_player": 1, "battle_round": 2}, "players": {"1": {"cp": 0}, "2": {"cp": 0}},
		"factions": {}, "board": {"objectives": []}, "units": rows_units}
	out["rows"] = {"units": rows_units, "steps": _script(rows_state)}
	print("[AbilityGoldens] rows: %d units" % rows_units.size())
	if _bundle_path != "":
		var b = _read_gz_json(_bundle_path)
		var keys: Array = b.get("snapshots", {}).keys()
		keys.sort_custom(func(x, y): return int(x) < int(y))
		var srcs: Array = [["initial", b.initial_snapshot]]
		for k in keys:
			srcs.append([str(k), b.snapshots[k]])
		srcs.append(["final", b.final_snapshot])
		for s in srcs:
			out.bundle.append({"snapshot": s[0], "steps": _script(s[1])})
		print("[AbilityGoldens] bundle: %d snapshots" % srcs.size())
	_gs.state = saved
	if not Lib.write_text(_out_path, Lib.to_json(out)):
		return 2
	print("[AbilityGoldens] wrote %s" % _out_path)
	return 0

## P1 units + a P2 copy, characters attached, models on a px grid.
func _arrange(src: Dictionary) -> Dictionary:
	var out := {}
	var ids: Array = src.keys()
	ids.sort()
	for p in [1, 2]:
		var first_bg := ""
		var i := 0
		for uid in ids:
			var u: Dictionary = src[uid].duplicate(true)
			var id := str(uid) if p == 1 else "%s_P2" % uid
			u["id"] = id
			u["owner"] = p
			u["status"] = 2
			u["flags"] = {}
			u["attached_to"] = null
			u["attachment_data"] = {"attached_characters": []}
			u["embarked_in"] = null
			var x := 200.0 + float(i % 6) * 240.0
			var y := (200.0 if p == 1 else 500.0) + float(i / 6) * 600.0
			var j := 0
			for m in u.get("models", []):
				m["position"] = {"x": x + float(j % 5) * 30.0, "y": y + float(j / 5) * 30.0}
				m["alive"] = true
				j += 1
			out[id] = u
			i += 1
		for id in out:
			var u: Dictionary = out[id]
			if int(u.owner) != p:
				continue
			if not ("CHARACTER" in u.get("meta", {}).get("keywords", [])) and first_bg == "":
				first_bg = id
		for id in out:
			var u: Dictionary = out[id]
			if int(u.owner) != p or first_bg == "":
				continue
			if "CHARACTER" in u.get("meta", {}).get("keywords", []):
				u["attached_to"] = first_bg
				out[first_bg].attachment_data.attached_characters.append(id)
	return out

func _mk(id: String, owner: int, kws: Array, abilities: Array, i: int) -> Dictionary:
	var x := 200.0 + float(i % 8) * 200.0
	var y := (200.0 if owner == 1 else 420.0) + float(i / 8) * 500.0
	var models: Array = []
	for j in 3:
		models.append({"id": "m%d" % (j + 1), "alive": true, "wounds": 2, "current_wounds": 2, "base_mm": 32, "base_type": "circular",
			"position": {"x": x + float(j) * 30.0, "y": y}})
	return {"id": id, "owner": owner, "status": 2, "flags": {}, "attached_to": null, "attachment_data": {"attached_characters": []},
		"embarked_in": null, "meta": {"name": id, "keywords": kws, "stats": {"wounds": 2}, "abilities": abilities, "enhancements": []}, "models": models}

func _rows_units() -> Dictionary:
	var out := {}
	var i := 0
	for name in _uam.ABILITY_EFFECTS:
		var d: Dictionary = _uam.ABILITY_EFFECTS[name]
		var cond := str(d.get("condition", ""))
		if not bool(d.get("implemented", false)) or not cond in ["always", "while_leading", "aura", "enhancement", "arrived_from_reserves"]:
			continue
		for p in [1, 2]:
			var sfx := "%d_P%d" % [i, p]
			var ab := [{"name": name, "type": "Datasheet"}]
			match cond:
				"while_leading":
					var bg := _mk("B" + sfx, p, ["INFANTRY", "KOMMANDOS"], [], i)
					var ld := _mk("L" + sfx, p, ["INFANTRY", "CHARACTER"], ab, i)
					ld.attached_to = bg.id
					bg.attachment_data.attached_characters.append(ld.id)
					out[bg.id] = bg
					out[ld.id] = ld
				"enhancement":
					var bg2 := _mk("B" + sfx, p, ["INFANTRY", "KOMMANDOS"], [], i)
					var ch := _mk("E" + sfx, p, ["INFANTRY", "CHARACTER"], [], i)
					ch.meta.enhancements = [name]
					ch.attached_to = bg2.id
					bg2.attachment_data.attached_characters.append(ch.id)
					out[bg2.id] = bg2
					out[ch.id] = ch
				_:
					var u := _mk("U" + sfx, p, ["INFANTRY"], ab, i)
					if cond == "arrived_from_reserves":
						u["arrived_from_reserves_turn"] = 2
					out[u.id] = u
		i += 1
	return out

func _script(src: Dictionary) -> Array:
	var st: Dictionary = src.duplicate(true)
	_gs.state = st
	_uam.reset_for_new_game()
	_mm.load_state(st.get("mission_manager", {}).duplicate(true) if st.get("mission_manager", {}) is Dictionary else {})
	var gel = root.get_node("GameEventLog")
	var steps: Array = []
	for op in OPS:
		gel.clear()
		match str(op[0]):
			"start":
				_uam.on_phase_start(int(op[1]))
			"end":
				_uam.on_phase_end(int(op[1]))
			"move_start":
				_uam.on_movement_phase_start()
			"move_end":
				_uam.on_movement_phase_end()
		var flags := {}
		for uid in _gs.state.get("units", {}):
			var f: Dictionary = _gs.state.units[uid].get("flags", {})
			if not f.is_empty():
				flags[str(uid)] = f.duplicate(true)
		var log: Array = []
		for e in gel.entries:
			if str(e.get("type", "")) == "ability":
				log.append(str(e.get("text", "")))
		steps.append({"flags": flags, "dump": _uam.get_state_for_save(), "log": log})
	return steps

func _read_gz_json(path: String):
	var bytes := FileAccess.get_file_as_bytes(path)
	if bytes.is_empty():
		return null
	return JSON.parse_string(bytes.decompress_dynamic(-1, FileAccess.COMPRESSION_GZIP).get_string_from_utf8())
