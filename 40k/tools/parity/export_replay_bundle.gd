extends SceneTree

# Parity oracle (web migration plan §3, Phase 0 spike c): export ONE seeded
# AI-vs-AI game as a "w40k-replay-bundle" JSON that the TypeScript engine can
# re-hash (and, later, replay) action by action.
#
# This script is a thin OBSERVER. The game itself is set up and driven by the
# existing AIBenchmarkRunner autoload (fixture load, deterministic seeding,
# both seats AI, live battle scene) — this file only:
#   * listens to PhaseManager.phase_action_taken / phase_changed,
#   * records every action (heavy AI/diff metadata stripped exactly as
#     ActionLogger does) with NetworkManager.compute_state_hash() after it,
#   * samples full gameplay snapshots (GameState.create_snapshot(false)),
#   * writes the bundle with a LOSSLESS float writer (see _json below) and quits.
#
# Usage (from repo root; the godot shim provides xvfb):
#   export PATH="$HOME/bin:$PATH"
#   godot --headless --path 40k -s tools/parity/export_replay_bundle.gd -- \
#       --ai-benchmark --bench-fixture=asym_2000_predeploy --bench-seed=1001 \
#       --bench-11e --bench-time-scale=3 --bench-max-seconds=100000 \
#       --parity-out=/abs/path/bundle.json \
#       [--parity-snapshot-every=25] [--parity-stop-round=0] \
#       [--parity-max-actions=0] [--parity-max-seconds=1200]
#
# --parity-stop-round=N stops when battle round N+1 begins (0 = full game).
# Exit code 0 = bundle written (status in the bundle: completed / stopped /
# timeout), 2 = could not write.
#
# Pure tooling: no game code is changed, nothing is written into res://.

const FORMAT := "w40k-replay-bundle"
const FORMAT_VERSION := 1
# RulesEngine.gd is loaded at runtime, not preloaded: preloading compiles it
# before the autoload globals (Measurement, ...) exist and logs a spurious
# "Identifier not found" compile error.
var RulesEngineScript = null
# Same heavy keys ActionLogger strips before retention (MEM-8).
const ACTION_STRIP_KEYS := ["_replay_diffs", "_ai_thinking_steps", "_ai_decision_records", "_ai_thinking_context"]

var _out_path := ""
var _snapshot_every := 25
var _stop_round := 0
var _max_actions := 0
var _max_seconds := 1200.0
var _fixture := ""
var _seed := -1
var _bench_args: Array = []

var _hooked := false
var _done := false
var _t0_ms := 0
var _game_t0_ms := 0

var _initial_snapshot: Dictionary = {}
var _initial_hash := 0
var _initial_rng_counter := 0
var _actions: Array = []
var _snapshots: Dictionary = {}       # index -> raw gameplay snapshot
var _last_snapshot: Dictionary = {}   # raw snapshot after the latest action
var _phase_events: Array = []
var _action_type_counts: Dictionary = {}
var _rng_counter_prev := 0

func _initialize() -> void:
	_t0_ms = Time.get_ticks_msec()
	RulesEngineScript = load("res://autoloads/RulesEngine.gd")
	for a in OS.get_cmdline_user_args():
		var s := str(a)
		if s.begins_with("--parity-out="):
			_out_path = s.split("=", true, 1)[1]
		elif s.begins_with("--parity-snapshot-every="):
			_snapshot_every = maxi(1, int(s.split("=", true, 1)[1]))
		elif s.begins_with("--parity-stop-round="):
			_stop_round = int(s.split("=", true, 1)[1])
		elif s.begins_with("--parity-max-actions="):
			_max_actions = int(s.split("=", true, 1)[1])
		elif s.begins_with("--parity-max-seconds="):
			_max_seconds = float(s.split("=", true, 1)[1])
		elif s.begins_with("--bench-fixture="):
			_fixture = s.split("=", true, 1)[1]
		elif s.begins_with("--bench-seed="):
			_seed = int(s.split("=", true, 1)[1])
		if s.begins_with("--bench") or s == "--ai-benchmark":
			_bench_args.append(s)
	if _out_path == "":
		_out_path = ProjectSettings.globalize_path("user://parity/replay_bundle_%s_%d.json" % [_fixture, _seed])
	if not ("--ai-benchmark" in OS.get_cmdline_user_args()):
		printerr("[ParityExport] --ai-benchmark missing: AIBenchmarkRunner would not drive a game")
		quit(2)
		return
	print("[ParityExport] out=%s every=%d stop_round=%d max_actions=%d" % [_out_path, _snapshot_every, _stop_round, _max_actions])

func _process(_delta: float) -> bool:
	if _done:
		return false
	if not _hooked:
		_try_hook()
	var pm = root.get_node_or_null("PhaseManager")
	if _hooked and pm != null and pm.game_ended and not _initial_snapshot.is_empty():
		_finish("completed", "game ended (PhaseManager.game_ended)")
	elif (Time.get_ticks_msec() - _t0_ms) / 1000.0 > _max_seconds:
		_finish("timeout", "parity max seconds %.0f exceeded" % _max_seconds)
	return false

func _try_hook() -> void:
	var pm = root.get_node_or_null("PhaseManager")
	if pm == null:
		return
	pm.phase_action_taken.connect(_on_action)
	pm.phase_changed.connect(_on_phase_changed)
	_hooked = true
	print("[ParityExport] hooked PhaseManager signals")

func _rng_counter() -> int:
	return int(RulesEngineScript.RNGService._test_seed_counter)

func _gs():
	return root.get_node("GameState")

func _nm():
	return root.get_node("NetworkManager")

func _state_hash() -> int:
	# Godot's own transport-neutral canonical hash (ISS-015).
	return int(_nm().compute_state_hash())

func _on_phase_changed(new_phase) -> void:
	if _done:
		return
	var gs = _gs()
	var round_now := int(gs.get_battle_round())
	if _initial_snapshot.is_empty():
		# The baseline: the AIBenchmarkRunner has finished its setup and
		# PhaseManager has entered the fixture's starting phase; no action
		# has been taken yet.
		_initial_snapshot = gs.create_snapshot(false)
		_initial_hash = _state_hash()
		_initial_rng_counter = _rng_counter()
		_rng_counter_prev = _initial_rng_counter
		_game_t0_ms = Time.get_ticks_msec()
		print("[ParityExport] initial snapshot at phase %d round %d hash %d" % [int(new_phase), round_now, _initial_hash])
		return
	_phase_events.append({
		"after_action_index": _actions.size() - 1,
		"phase": int(new_phase),
		"battle_round": round_now,
		"active_player": int(gs.get_active_player()),
		"state_hash": _state_hash(),
		"rng_test_counter": _rng_counter(),
	})
	if _stop_round > 0 and round_now > _stop_round:
		_finish("stopped", "stop round %d reached (round %d began)" % [_stop_round, round_now])

func _on_action(action: Dictionary) -> void:
	if _done:
		return
	if _initial_snapshot.is_empty():
		# Should not happen (phase_changed fires before any action); keep the
		# bundle honest rather than silently baselining mid-game.
		push_error("[ParityExport] action before initial snapshot: %s" % str(action.get("type", "")))
		_initial_snapshot = _gs().create_snapshot(false)
		_initial_hash = _state_hash()
	var gs = _gs()
	var slim: Dictionary = action.duplicate()
	for k in ACTION_STRIP_KEYS:
		slim.erase(k)
	slim = slim.duplicate(true)
	var idx := _actions.size()
	var atype := str(slim.get("type", ""))
	_action_type_counts[atype] = int(_action_type_counts.get(atype, 0)) + 1
	var counter := _rng_counter()
	var payload = slim.get("payload", null)
	var entry := {
		"index": idx,
		"action": slim,
		"has_payload_rng_seed": payload is Dictionary and payload.has("rng_seed"),
		"battle_round": int(gs.get_battle_round()),
		"phase": int(gs.get_current_phase()),
		"active_player": int(gs.get_active_player()),
		# Test-seed RNG counter (RulesEngine.RNGService._test_seed_counter)
		# before/after: seeds consumed since the previous action are
		# hash([test_mode_seed, c]) for c in (rng_test_counter_before, rng_test_counter_after].
		"rng_test_counter_before": _rng_counter_prev,
		"rng_test_counter_after": counter,
		"state_hash_after": _state_hash(),
	}
	_rng_counter_prev = counter
	_actions.append(entry)
	_last_snapshot = gs.create_snapshot(false)
	if idx % _snapshot_every == 0:
		_snapshots[idx] = _last_snapshot
	if _max_actions > 0 and _actions.size() >= _max_actions:
		_finish("stopped", "max actions %d reached" % _max_actions)

func _finish(status: String, note: String) -> void:
	if _done:
		return
	_done = true
	var gs = _gs()
	var t_write := Time.get_ticks_msec()
	if not _actions.is_empty():
		_snapshots[_actions.size() - 1] = _last_snapshot
	var final_raw: Dictionary = gs.create_snapshot(false)
	var final_hash := _state_hash()
	var nm = _nm()
	var snaps_out := {}
	for k in _snapshots.keys():
		snaps_out[str(k)] = nm._sanitize_for_json(_snapshots[k])
	var type_report := _type_report(final_raw)
	var bundle := {
		"format": FORMAT,
		"version": FORMAT_VERSION,
		"status": status,
		"note": note,
		"godot_version": Engine.get_version_info().get("string", ""),
		"git_commit": _git_commit(),
		"generated_by": "40k/tools/parity/export_replay_bundle.gd",
		"seed": {
			"bench_seed": _seed,
			"rng_mode": "test_mode_seed" if RulesEngineScript.RNGService.test_mode_seed >= 0 else "payload_rng_seed",
			"rules_engine_test_mode_seed": RulesEngineScript.RNGService.test_mode_seed,
			"ai_seed": _seed,
			"secondary_deck_seed": _seed,
			"initial_rng_test_counter": _initial_rng_counter,
			"note": "AIBenchmarkRunner seeds RulesEngine.set_test_seed(seed), SecondaryMissionManager.set_test_seed(seed) and AIDecisionMaker.set_ai_seed(seed). In test_mode_seed mode RulesEngine.rng_for_action does NOT write payload.rng_seed; every RNGService gets seed hash([test_mode_seed, ++counter]) — see rng_test_counter_before/after per action.",
		},
		"bench_args": _bench_args,
		"fixture": _fixture,
		"armies": _armies(final_raw),
		"mission": _mission(final_raw),
		"stats": {
			"actions": _actions.size(),
			"action_types": _action_type_counts,
			"actions_with_payload_rng_seed": _actions.filter(func(e): return e.has_payload_rng_seed).size(),
			"snapshot_every": _snapshot_every,
			"snapshot_indices": _snapshots.keys(),
			"final_battle_round": int(gs.get_battle_round()),
			"final_phase": int(gs.get_current_phase()),
			"game_seconds": (Time.get_ticks_msec() - _game_t0_ms) / 1000.0,
			"process_seconds": (Time.get_ticks_msec() - _t0_ms) / 1000.0,
		},
		"hash_spec": _hash_spec(),
		"float_format_goldens": _float_goldens(),
		"state_type_report": type_report,
		"initial_state_hash": _initial_hash,
		"initial_snapshot": nm._sanitize_for_json(_initial_snapshot),
		"actions": nm._sanitize_for_json(_actions),
		"phase_events": _phase_events,
		"snapshots": snaps_out,
		"final_state_hash": final_hash,
		"final_snapshot": nm._sanitize_for_json(final_raw),
	}
	var dir := _out_path.get_base_dir()
	if dir != "":
		DirAccess.make_dir_recursive_absolute(dir)
	var fh := FileAccess.open(_out_path, FileAccess.WRITE)
	if fh == null:
		printerr("[ParityExport] cannot write %s (err %d)" % [_out_path, FileAccess.get_open_error()])
		quit(2)
		return
	var parts: PackedStringArray = []
	_json(bundle, parts)
	fh.store_string("".join(parts))
	fh.close()
	print("[ParityExport] %s: %s — %d actions, %d snapshots, round %d, wrote %s in %.1fs (game %.1fs)" % [
		status, note, _actions.size(), _snapshots.size(), int(gs.get_battle_round()), _out_path,
		(Time.get_ticks_msec() - t_write) / 1000.0, (Time.get_ticks_msec() - _game_t0_ms) / 1000.0])
	print("[ParityExport] action types: %s" % JSON.stringify(_action_type_counts))
	print("[ParityExport] DONE")
	quit(0)

func _git_commit() -> String:
	var out := []
	var code := OS.execute("git", ["-C", ProjectSettings.globalize_path("res://"), "rev-parse", "HEAD"], out)
	var sha := str(out[0]).strip_edges() if code == 0 and not out.is_empty() else "unknown"
	var st := []
	if OS.execute("git", ["-C", ProjectSettings.globalize_path("res://"), "status", "--porcelain", "--", "."], st) == 0 \
			and not st.is_empty() and str(st[0]).strip_edges() != "":
		sha += "-dirty"
	return sha

func _armies(s: Dictionary) -> Dictionary:
	var out := {}
	for p in s.get("players", {}):
		out[str(p)] = {"player": s.players[p], "faction": s.get("factions", {}).get(p, s.get("factions", {}).get(str(p), null))}
	var counts := {}
	for uid in s.get("units", {}):
		var u = s.units[uid]
		var owner := str(int(u.get("owner", 0)))
		if not counts.has(owner):
			counts[owner] = {"units": 0, "models": 0, "unit_names": []}
		counts[owner].units += 1
		counts[owner].models += u.get("models", []).size()
		counts[owner].unit_names.append(str(u.get("meta", {}).get("name", uid)))
	for o in counts:
		if not out.has(o):
			out[o] = {}
		out[o]["roster"] = counts[o]
	return out

func _mission(s: Dictionary) -> Dictionary:
	var meta: Dictionary = s.get("meta", {})
	var out := {
		"terrain_layout": s.get("board", {}).get("terrain_layout", ""),
		"deployment_type": s.get("board", {}).get("deployment_type", meta.get("deployment_type", "")),
		"edition": GameConstants.edition,
	}
	for k in meta:
		var ks := str(k)
		if "mission" in ks or "deployment" in ks or "primary" in ks:
			out["meta." + ks] = meta[k]
	var mm = root.get_node_or_null("MissionManager")
	if mm != null and "player_primary_missions" in mm:
		var pp := {}
		for p in mm.player_primary_missions:
			pp[str(p)] = str(mm.player_primary_missions[p].get("name", "?"))
		out["primary_missions_11e"] = pp
	return out

func _hash_spec() -> String:
	return "state_hash = NetworkManager.compute_state_hash() (Godot 4.4.1). " \
		+ "1) view = {units, players, factions, meta minus [created_at, game_id, version]} of GameState.state. " \
		+ "2) NetworkManager._sanitize_for_json: Vector2->{x,y}, Vector3->{x,y,z}, Color->{r,g,b,a}, PackedVector2Array->[{x,y}]. " \
		+ "3) NetworkManager._canonicalize_numbers: every float that is finite, integral and |v| < 9.007199254740992e15 becomes an int; other floats stay floats. " \
		+ "4) s = JSON.stringify(view) with Godot defaults (indent \"\", sort_keys=true, full_precision=false): no whitespace; dictionary keys sorted by StringLikeVariantOrder " \
		+ "(string-vs-string by Unicode code point; otherwise Variant '<', e.g. int keys before string keys); keys emitted as String(key); " \
		+ "int -> decimal itos; float -> \"0.0\" if ==0, else String::num(v, max(1, 14 - floor(log10(|v|)))) i.e. C printf \"%.Nlf\" then trailing zeros stripped keeping one digit after the point; " \
		+ "bool -> true/false; null -> null; strings and other Variants (StringName, NodePath, Vector2i...) -> '\"' + String(v).json_escape() + '\"' where json_escape replaces only \\\\ \\b \\f \\n \\r \\t \\v and \\\" (in that order). " \
		+ "5) hash = s.hash(): djb2 over UTF-32 code points, uint32 arithmetic (h = 5381; h = h*33 + c mod 2^32). " \
		+ "Bundle encoding: this file is NOT written with JSON.stringify — Godot 4.4 drops full_precision for nested values — but with a writer that emits floats with 17 significant digits " \
		+ "(String.num(v, max(1, 17 - floor(log10|v|)))), always with a '.' so int-vs-float survives in the text; dictionary keys sorted as strings; Vector2 etc. already sanitized as in step 2."

# Godot's own JSON float text for edge-case doubles, so the TS formatter is
# checked against the engine (not just against itself): [lossless text, the
# text JSON.stringify produces inside a container (full_precision=false)].
func _float_goldens() -> Array:
	var xs: Array = [0.5, 2.5, 1.5, -2.5, 0.125, 1.0 + 1.0 / 32768.0, -(1.0 + 1.0 / 32768.0),
		123.456, 0.1, 0.2, 0.30000000000000004, 1.0 / 3.0, 2.0 / 3.0, 1e-5, 1e-7, 1.5e-10,
		999.9999999999999, 9.999999999999998, 99999999999999.9, 1e14 + 0.5, 1e15 + 0.5,
		1e16, 1e17, 1e20, 1e300, 4.9e-324, 2.2250738585072014e-308, 12345678.9, 25.4, 3.14159265358979,
		-0.001, -123.456, 914.4, 1828.8, 0.0254]
	for e in range(-6, 17):
		xs.append(pow(10.0, e))
		xs.append(pow(10.0, e) * (1.0 - 1e-16))
	var rng := RandomNumberGenerator.new()
	rng.seed = 424242
	for i in 150:
		var f32 := PackedFloat32Array([rng.randf_range(-2000.0, 2000.0)])
		xs.append(f32[0])  # float32-widened, like Vector2 components
		xs.append(rng.randf_range(-2000.0, 2000.0) * rng.randf())
		xs.append(rng.randfn(0.0, 1.0) * pow(10.0, rng.randi_range(-8, 15)))
	var out: Array = []
	for x in xs:
		var arr: Array = [x]
		var t := JSON.stringify(arr)
		out.append([_float_text(x), t.substr(1, t.length() - 2)])
	return out

# ---------------------------------------------------------------- JSON writer

# Lossless JSON: Godot 4.4 JSON.stringify(x, "", true, true) only applies
# full_precision to a TOP-LEVEL float (the recursive _stringify calls drop the
# flag), so nested doubles get 14-15 significant digits and do not round-trip.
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
			# Same as Godot's JSON default case: String(v) quoted.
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

# ------------------------------------------------------------ type report

# What in the state is NOT plain JSON (inputs for the engine's state schema).
func _type_report(s: Dictionary) -> Dictionary:
	var acc := {}
	_walk(_initial_snapshot, "$", acc)
	_walk(s, "$", acc)
	for e in _actions:
		_walk(e.action, "$action", acc)
	var out := {}
	for k in acc:
		out[k] = acc[k]
	return out

func _gen_key(parent_path: String, k) -> String:
	var ks := str(k)
	if parent_path.ends_with(".units") or ks.begins_with("U_") or ks.is_valid_int():
		return "<key>"
	return ks

func _bump(acc: Dictionary, label: String, path: String) -> void:
	if not acc.has(label):
		acc[label] = {}
	acc[label][path] = int(acc[label].get(path, 0)) + 1

func _walk(v, path: String, acc: Dictionary) -> void:
	var t := typeof(v)
	if t == TYPE_DICTIONARY:
		for k in v:
			if typeof(k) != TYPE_STRING:
				_bump(acc, "non_string_key:" + type_string(typeof(k)), path)
			_walk(v[k], path + "." + _gen_key(path, k), acc)
	elif t == TYPE_ARRAY:
		for item in v:
			_walk(item, path + "[]", acc)
	elif t == TYPE_FLOAT:
		if is_finite(v) and v == floor(v):
			_bump(acc, "integral_float", path)
	elif t in [TYPE_NIL, TYPE_BOOL, TYPE_INT, TYPE_STRING]:
		pass
	else:
		_bump(acc, type_string(t), path)
