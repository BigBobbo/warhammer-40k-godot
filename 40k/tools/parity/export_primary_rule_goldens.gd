extends SceneTree

# Parity oracle for the TS port of the 11e primary missions (checklist 2.10,
# primary half; web/packages/engine/src/missions/primary, test
# test/primary-rule-goldens.test.ts).
#
# Runs Godot's REAL MissionManager (GameConstants.edition = 11) over every
# snapshot (initial, every 25 actions, final) of the given recorded games, with
# EVERY one of the 25 primary cards given to both players in turn, and records:
#   rules      per card, per player: _evaluate_primary_rule_11e(p, rule, round)
#              for every rule of the card (the 33 rule types on real boards)
#   pending    per card, per player: get_pending_card_action_11e(p) (non-empty only)
#   condemn    per player: _condemn_eligible_units_11e(p)
#   booby      per player: get_booby_trap_candidates_11e(p)
#   checks     per player, per unit of that player: can_start_mission_action_11e
#              for sabotage / vanguard / gather_intel, as a "SVG" string of 1/0
#   eot        per card: score_primary_eot_11e(active player) from the case
#              state -> players' primary_vp / vp and the 11e dump keys after
#   start      per card in START_CARDS: on_turn_start_11e(active player) -> the
#              11e dump keys after
#   eog        per card: score_primary_eog_11e() -> players' primary_vp after
# Every mutating record starts from the same case state (re-applied before each).
#
# Usage (from a clean 40k/ tree; bundles from web/packages/engine/test/fixtures/replay/):
#   godot --headless --path 40k -s tools/parity/export_primary_rule_goldens.gd -- \
#       --out=/abs/godot-primary-rule-goldens.json --require-clean /abs/a.json.gz /abs/b.json.gz ...
# then gzip -9 -n into web/packages/engine/test/fixtures/.

const FORMAT := "w40k-primary-rule-goldens"
const FORMAT_VERSION := 1
const MM_KEYS := ["primary_state_11e", "relic_markers_11e", "relic_setup_prompt_pending", "primary_vp_this_turn", "control_at_turn_start", "eog_primary_scored"]
const START_CARDS := ["battlefield_dominance", "punishment"]

var _out_path := ""
var _require_clean := false
var _bundles: Array = []
var _frames := 0
var _done := false
var gs = null
var mm = null
var tm = null
var _cards: Array = []

func _initialize() -> void:
	for a in OS.get_cmdline_user_args():
		var s := str(a)
		if s.begins_with("--out="):
			_out_path = s.split("=", true, 1)[1]
		elif s == "--require-clean":
			_require_clean = true
		elif s.ends_with(".json.gz"):
			_bundles.append(s)
	if _out_path == "":
		_out_path = "user://parity/godot-primary-rule-goldens.json"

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
		push_error("[PrimaryRuleGoldens] 40k/ has local changes (%s); refusing (--require-clean)" % commit)
		return 3
	gs = root.get_node("GameState")
	mm = root.get_node("MissionManager")
	tm = root.get_node("TerrainManager")
	GameConstants.edition = 11
	mm.control_cache_enabled = false
	_cards = PrimaryMissionData11e.get_all_cards()
	var t0 := Time.get_ticks_msec()
	var games: Array = []
	for path in _bundles:
		var bundle = _read_gz_json(path)
		if not bundle is Dictionary:
			push_error("[PrimaryRuleGoldens] cannot read %s" % path)
			return 2
		var snaps: Dictionary = bundle.get("snapshots", {})
		var keys: Array = snaps.keys()
		keys.sort_custom(func(a, b): return int(a) < int(b))
		var srcs: Array = [["initial", bundle.get("initial_snapshot", {})]]
		for k in keys:
			srcs.append([str(k), snaps[k]])
		srcs.append(["final", bundle.get("final_snapshot", {})])
		var cases: Array = []
		for s in srcs:
			var st: Dictionary = s[1]
			if st.is_empty():
				continue
			var feats = gs._restore_terrain_types(st.get("board", {}).get("terrain_features", []))
			cases.append(_case(str(s[0]), st, feats))
		games.append({"bundle": path.get_file(), "cases": cases})
		print("[PrimaryRuleGoldens] %s: %d cases (%d ms)" % [path.get_file(), cases.size(), Time.get_ticks_msec() - t0])
	var doc := {
		"format": FORMAT,
		"version": FORMAT_VERSION,
		"godot_version": Engine.get_version_info().get("string", ""),
		"git_commit": commit,
		"edition": 11,
		"mm_keys": MM_KEYS,
		"start_cards": START_CARDS,
		"notes": "Case state = the snapshot with units in sorted-key order, objective_control_state in board.objectives order (as a continuous game holds it), TerrainManager.terrain_features = _restore_terrain_types(board.terrain_features), MissionManager.load_state(snapshot.mission_manager), then player_primary_missions = {1: card, 2: card} (and a blank _primary_state_11e for a player the dump lacks).",
		"games": games,
		"stats": {"games": games.size(), "elapsed_ms": Time.get_ticks_msec() - t0},
	}
	var out := PackedStringArray()
	_json(doc, out)
	var text := "".join(out) + "\n"
	var abs_out := ProjectSettings.globalize_path(_out_path) if _out_path.begins_with("user://") else _out_path
	DirAccess.make_dir_recursive_absolute(abs_out.get_base_dir())
	var f := FileAccess.open(abs_out, FileAccess.WRITE)
	if f == null:
		push_error("[PrimaryRuleGoldens] cannot write %s" % abs_out)
		return 2
	f.store_string(text)
	f.close()
	print("[PrimaryRuleGoldens] wrote %s (%d bytes) in %d ms" % [abs_out, text.length(), Time.get_ticks_msec() - t0])
	return 0

## Put `src` into GameState / TerrainManager / MissionManager (fresh deep copies)
## and give both players `card`.
func _setup(src: Dictionary, feats: Array, card: Dictionary) -> void:
	var st: Dictionary = src.duplicate(true)
	var sorted_units := {}
	var ukeys: Array = st.get("units", {}).keys()
	ukeys.sort()
	for k in ukeys:
		sorted_units[k] = st.units[k]
	st["units"] = sorted_units
	st.board["terrain_features"] = feats.duplicate(true)
	gs.state = st
	tm.terrain_features = feats.duplicate(true)
	var dump = st.get("mission_manager", {})
	mm.load_state((dump if dump is Dictionary else {}).duplicate(true))
	# Hold objective_control_state as a continuous game does: filled in
	# board.objectives order (_setup_objectives_for_deployment), not in the
	# bundle's sorted-key order — first-match loops (_get_controlled_objectives)
	# depend on it.
	var ocs_live := {}
	for obj in st.get("board", {}).get("objectives", []):
		var oid = str(obj.get("id", ""))
		if mm.objective_control_state.has(oid):
			ocs_live[oid] = mm.objective_control_state[oid]
	for oid in mm.objective_control_state:
		if not ocs_live.has(oid):
			ocs_live[oid] = mm.objective_control_state[oid]
	mm.objective_control_state = ocs_live
	mm.player_primary_missions = {"1": card.duplicate(true), "2": card.duplicate(true)}
	for pk in ["1", "2"]:
		if not mm._primary_state_11e.has(pk):
			mm._primary_state_11e[pk] = mm._blank_primary_state_11e()

func _mm_keys() -> Dictionary:
	var d: Dictionary = mm.get_state_for_save()
	var out := {}
	for k in MM_KEYS:
		out[k] = d[k]
	return out

func _vp() -> Array:
	var out: Array = []
	for pk in ["1", "2"]:
		var p = gs.state.get("players", {}).get(pk, {})
		out.append([p.get("primary_vp", 0), p.get("vp", 0)])
	return out

func _case(id: String, src: Dictionary, feats: Array) -> Dictionary:
	var c := {"id": id}
	var round_ := int(src.get("meta", {}).get("battle_round", 1))
	var active := int(src.get("meta", {}).get("active_player", 1))
	var rules := {}
	var pending := {}
	_setup(src, feats, _cards[0])
	var condemn := {}
	var booby := {}
	var checks := {}
	for p in [1, 2]:
		condemn[str(p)] = mm._condemn_eligible_units_11e(p)
		booby[str(p)] = mm.get_booby_trap_candidates_11e(p)
		var per := {}
		for uid in gs.state.get("units", {}):
			if int(gs.state.units[uid].get("owner", 0)) != p:
				continue
			var bits := ""
			for chk in ["sabotage", "vanguard", "gather_intel"]:
				bits += "1" if mm.can_start_mission_action_11e(chk, str(uid), p) else "0"
			if bits != "000":
				per[str(uid)] = bits
		checks[str(p)] = per
	c["condemn"] = condemn
	c["booby"] = booby
	c["checks"] = checks
	for card in _cards:
		var cid := str(card.get("id", ""))
		_setup(src, feats, card)
		var per_p := []
		for p in [1, 2]:
			var vals := []
			for rule in card.get("rules", []):
				vals.append(int(mm._evaluate_primary_rule_11e(p, rule, round_)))
			per_p.append(vals)
			var pa: Dictionary = mm.get_pending_card_action_11e(p)
			if not pa.is_empty():
				pending["%s|%d" % [cid, p]] = pa
		rules[cid] = per_p
	c["rules"] = rules
	c["pending"] = pending
	var eot := {}
	var eog := {}
	var start := {}
	for card in _cards:
		var cid := str(card.get("id", ""))
		_setup(src, feats, card)
		mm.score_primary_eot_11e(active)
		eot[cid] = {"vp": _vp(), "mm": _mm_keys()}
		_setup(src, feats, card)
		mm._eog_primary_scored = false
		mm.score_primary_eog_11e()
		eog[cid] = _vp()
		if cid in START_CARDS:
			_setup(src, feats, card)
			mm.on_turn_start_11e(active)
			var sk := _mm_keys()
			sk["alive_at_turn_start_11e"] = mm._alive_at_turn_start_11e.duplicate(true)
			start[cid] = sk
	c["eot"] = eot
	c["eog"] = eog
	c["start"] = start
	return c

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

# Lossless JSON (same writer as export_attack_goldens_11e.gd): floats with 17
# significant digits and a "."; dictionary keys sorted as strings; Vector2 ->
# {"x","y"}; PackedVector2Array -> [{"x","y"}].
func _json(v, out: PackedStringArray) -> void:
	match typeof(v):
		TYPE_NIL:
			out.append("null")
		TYPE_BOOL:
			out.append("true" if v else "false")
		TYPE_INT:
			out.append(str(v))
		TYPE_FLOAT:
			out.append(_float_text(v))
		TYPE_STRING, TYPE_STRING_NAME, TYPE_NODE_PATH:
			out.append(_quote(str(v)))
		TYPE_VECTOR2:
			_json({"x": v.x, "y": v.y}, out)
		TYPE_PACKED_VECTOR2_ARRAY:
			var arr: Array = []
			for p in v:
				arr.append({"x": p.x, "y": p.y})
			_json(arr, out)
		TYPE_DICTIONARY:
			var keys: Array = v.keys()
			var skeys: Array = []
			var by_s := {}
			for k in keys:
				var ks := str(k)
				skeys.append(ks)
				by_s[ks] = k
			skeys.sort()
			out.append("{")
			var first := true
			for ks in skeys:
				if not first:
					out.append(",")
				first = false
				out.append(_quote(ks))
				out.append(":")
				_json(v[by_s[ks]], out)
			out.append("}")
		TYPE_ARRAY, TYPE_PACKED_INT32_ARRAY, TYPE_PACKED_INT64_ARRAY, TYPE_PACKED_FLOAT32_ARRAY, \
				TYPE_PACKED_FLOAT64_ARRAY, TYPE_PACKED_STRING_ARRAY:
			out.append("[")
			var first := true
			for item in v:
				if not first:
					out.append(",")
				first = false
				_json(item, out)
			out.append("]")
		_:
			out.append(_quote(str(v)))

func _float_text(f: float) -> String:
	if is_nan(f) or is_inf(f):
		return "null"
	if f == 0.0:
		return "0.0"
	var p := maxi(1, 17 - int(floor(log(absf(f)) / log(10.0))))
	var s := String.num(f, mini(p, 32))
	if not ("." in s):
		s += ".0"
	return s

func _quote(s: String) -> String:
	var b := s.replace("\\", "\\\\").replace("\"", "\\\"")
	var parts: PackedStringArray = []
	for i in b.length():
		var c := b.unicode_at(i)
		if c < 0x20:
			parts.append("\\u%04x" % c)
		else:
			parts.append(b[i])
	return "\"" + "".join(parts) + "\""
