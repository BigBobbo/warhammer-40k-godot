extends SceneTree

# Parity oracle for the web engine's secondary deck (checklist item 2.10,
# web/packages/engine/src/missions/secondary; test: test/secondary-deck-goldens.test.ts).
#
# Runs Godot's REAL SecondaryMissionManager (GameConstants.edition = 11) through
# scripted op sequences and records, after EVERY op, both players' full
# player_state (deck order, hand incl. when-drawn data / Burden of Trust guards,
# discard, VP counters), units_destroyed_this_turn, the deck RNG state
# (`_rng.state`, PCG32 uint64 as a decimal string) and the unit flags the
# manager writes (beacon / marked_for_death).
#
# Board: a snapshot of each given replay bundle (units deployed, objectives,
# zones), loaded into GameState with MissionManager.objective_control_state
# from the snapshot's mission_manager dump. The TS test loads the same snapshot.
#
# Seeding modes per case:
#   test_seed  SecondaryMissionManager.set_test_seed(seed) (what AIBenchmarkRunner
#              does; no meta.game_seed): ONE stream shared by both players, P2's
#              set-up continuing P1's (port-inventory missions.md §4.2)
#   game_seed  meta.game_seed = seed: setup_tactical_deck reseeds per player
#              with hash([game_seed, player, "secondary_deck"])
#
# Ops: setup(p), turn_start(p) (battle_round / active_player set first), draw(p),
# replace(p, i), new_orders(p, i), discard(p, i), resolve_mfd / resolve_tt /
# resolve_beacon (first eligible target), over five battle rounds.
#
# Usage (from repo root; the godot shim provides xvfb):
#   export PATH="$HOME/bin:$PATH"
#   godot --headless --path 40k -s tools/parity/export_secondary_deck_goldens.gd -- \
#       --bundle=/abs/a.json.gz[,/abs/b.json.gz...] --out=/abs/godot-secondary-deck-goldens.json [--require-clean]
#
# Pure tooling: no game code is changed, nothing is written into res://.

const FORMAT := "w40k-secondary-deck-goldens"
const FORMAT_VERSION := 1
const SEEDS := [1, 7, 42, 1001, 4001, 4006, 4016, 123456789]

var _out_path := ""
var _bundles: Array = []
var _require_clean := false
var _frames := 0
var _done := false
var gs
var mm
var smm
var tm

func _initialize() -> void:
	for a in OS.get_cmdline_user_args():
		var s := str(a)
		if s.begins_with("--out="):
			_out_path = s.split("=", true, 1)[1]
		elif s.begins_with("--bundle="):
			_bundles = Array(s.split("=", true, 1)[1].split(","))
		elif s == "--require-clean":
			_require_clean = true
	if _out_path == "":
		_out_path = "user://parity/godot-secondary-deck-goldens.json"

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
	var commit := _git_commit()
	if _require_clean and commit.ends_with("-dirty"):
		push_error("[SecondaryDeckGoldens] 40k/ has local changes (%s); refusing (--require-clean)" % commit)
		return 3
	gs = root.get_node("GameState")
	mm = root.get_node("MissionManager")
	smm = root.get_node("SecondaryMissionManager")
	tm = root.get_node("TerrainManager")
	GameConstants.edition = 11
	var cases: Array = []
	for bpath in _bundles:
		var bundle = _read_gz_json(str(bpath))
		if not bundle is Dictionary:
			push_error("[SecondaryDeckGoldens] cannot read bundle %s" % bpath)
			return 2
		var snaps: Dictionary = bundle.get("snapshots", {})
		var keys: Array = snaps.keys()
		keys.sort_custom(func(a, b): return int(a) < int(b))
		var snap_key := ""
		for k in keys:
			if int(snaps[k].get("meta", {}).get("phase", -1)) >= 6:
				snap_key = str(k)
				break
		if snap_key == "":
			push_error("[SecondaryDeckGoldens] no in-game snapshot in %s" % bpath)
			return 2
		var label := str(bpath).get_file().replace(".json.gz", "")
		for seed_value in SEEDS:
			for mode in ["test_seed", "game_seed"]:
				cases.append(_run_case(label, snap_key, snaps[snap_key], int(seed_value), mode))
	var out := {
		"format": FORMAT,
		"version": FORMAT_VERSION,
		"godot_version": Engine.get_version_info().get("string", ""),
		"git_commit": commit,
		"seeds": SEEDS,
		"cases": cases,
	}
	var abs_path := _out_path if _out_path.is_absolute_path() else ProjectSettings.globalize_path(_out_path)
	DirAccess.make_dir_recursive_absolute(abs_path.get_base_dir())
	var f := FileAccess.open(abs_path, FileAccess.WRITE)
	if f == null:
		push_error("[SecondaryDeckGoldens] cannot write %s" % abs_path)
		return 2
	f.store_string(JSON.stringify(out, "", true))
	f.close()
	print("[SecondaryDeckGoldens] %d cases -> %s" % [cases.size(), abs_path])
	return 0

func _load_board(snap: Dictionary, seed_value: int, mode: String) -> void:
	var st: Dictionary = snap.duplicate(true)
	st.erase("secondary_missions")
	if mode == "game_seed":
		st["meta"]["game_seed"] = seed_value
	else:
		st["meta"].erase("game_seed")
	# TerrainManager.terrain_features drives objective range (Burden of Trust
	# guards, near-objective checks): the snapshot's own pieces, as the TS side
	# reads them from board.terrain_features.
	var feats = gs._restore_terrain_types(st.get("board", {}).get("terrain_features", []))
	gs.state = st
	tm.terrain_features = feats
	mm.objective_control_state = st.get("mission_manager", {}).get("objective_control_state", {}).duplicate(true)
	smm.initialize_for_game()
	smm.set_test_seed(seed_value)

func _record(ops: Array, op: Array, result) -> void:
	var flags := {}
	for uid in gs.state.get("units", {}):
		var fl: Dictionary = gs.state.units[uid].get("flags", {})
		var rec := {}
		for k in ["beacon", "marked_for_death"]:
			if fl.has(k):
				rec[k] = fl[k]
		if not rec.is_empty():
			flags[uid] = rec
	ops.append({
		"op": op,
		"result": result,
		"player_state": smm._player_state.duplicate(true),
		"units_destroyed_this_turn": smm._units_destroyed_this_turn.duplicate(true),
		"rng_state": str(smm._rng.state),
		"flags": flags,
		"cp": [gs.state.players["1"].get("cp", 0), gs.state.players["2"].get("cp", 0)],
	})

func _run_case(label: String, snap_key: String, snap: Dictionary, seed_value: int, mode: String) -> Dictionary:
	_load_board(snap, seed_value, mode)
	var ops: Array = []
	var ftp := int(snap.get("meta", {}).get("first_turn_player", 1))
	smm.setup_tactical_deck(1)
	_record(ops, ["setup", 1], null)
	smm.setup_tactical_deck(2)
	_record(ops, ["setup", 2], null)
	var order := [ftp, 2 if ftp == 1 else 1]
	for br in range(1, 6):
		for p in order:
			gs.state["meta"]["battle_round"] = br
			gs.state["meta"]["active_player"] = p
			smm.on_turn_start(p)
			_record(ops, ["turn_start", p, br], null)
			var drawn: Array = smm.draw_missions_to_hand(p)
			_record(ops, ["draw", p, br], drawn.map(func(m): return m.get("id", "")))
			for m in smm._player_state[str(p)]["active"]:
				if not m.get("pending_interaction", false):
					continue
				match str(m.get("id", "")):
					"marked_for_death":
						var opp: Array = smm._get_opponent_units_on_battlefield(p)
						var alpha: Array = opp.slice(0, mini(3, opp.size())).map(func(u): return u.get("unit_id", "") if u is Dictionary else str(u))
						var gamma := ""
						if opp.size() > 3:
							gamma = opp[3].get("unit_id", "") if opp[3] is Dictionary else str(opp[3])
						smm.resolve_marked_for_death(p, alpha, gamma)
						_record(ops, ["resolve_mfd", p, alpha, gamma], null)
					"a_tempting_target":
						var nml: Array = smm._get_no_mans_land_objectives()
						if not nml.is_empty():
							var oid := str(nml[0].get("id", ""))
							smm.resolve_tempting_target(p, oid)
							_record(ops, ["resolve_tt", p, oid], null)
					"beacon":
						var el: Array = smm.get_beacon_eligible_units(p)
						if not el.is_empty():
							var uid := str(el[0].get("unit_id", ""))
							smm.resolve_beacon_unit(p, uid)
							_record(ops, ["resolve_beacon", p, uid], null)
			var n: int = smm._player_state[str(p)]["active"].size()
			if n > 0 and (br + p) % 2 == 0:
				var r = smm.replace_drawn_mission(p, n - 1)
				_record(ops, ["replace", p, n - 1], {"success": r.get("success", false), "drawn": r.get("drawn", "")})
			elif n > 0 and br == 3:
				var r2 = smm.use_new_orders(p, 0)
				_record(ops, ["new_orders", p, 0], {"success": r2.get("success", false), "drawn": r2.get("drawn", "")})
			n = smm._player_state[str(p)]["active"].size()
			if n > 2:
				var r3 = smm.voluntary_discard(p, 0)
				_record(ops, ["discard", p, 0], {"success": r3.get("success", false), "cp_gained": r3.get("cp_gained", 0)})
	return {"bundle": label, "snapshot": snap_key, "seed": seed_value, "mode": mode, "ops": ops}

func _read_gz_json(path: String):
	var bytes := FileAccess.get_file_as_bytes(path)
	if bytes.is_empty():
		return null
	var raw := bytes.decompress_dynamic(-1, FileAccess.COMPRESSION_GZIP)
	return JSON.parse_string(raw.get_string_from_utf8())

func _git_commit() -> String:
	var o: Array = []
	var code := OS.execute("git", ["-C", ProjectSettings.globalize_path("res://"), "rev-parse", "HEAD"], o)
	if code != 0 or o.is_empty():
		return ""
	var sha := str(o[0]).strip_edges()
	var st := []
	if OS.execute("git", ["-C", ProjectSettings.globalize_path("res://"), "status", "--porcelain", "--untracked-files=no", "--", "."], st) == 0 \
			and not st.is_empty() and str(st[0]).strip_edges() != "":
		sha += "-dirty"
	return sha
