extends SceneTree

# Parity oracle for the web engine's diff applier (web/packages/engine/src/core/diff.ts).
#
# Plays ONE seeded AI-vs-AI game (driven by the AIBenchmarkRunner autoload, as
# export_replay_bundle.gd does) and records, as a time-ordered list of steps,
# every state change Godot applied and the state hash at each boundary:
#
#   * a step ends at every PhaseManager.phase_action_taken (kind "action") and
#     every PhaseManager.phase_changed (kind "phase");
#   * `batches` = every GameState.apply_state_changes call and every direct
#     GameState setter (set_phase, set_active_player, advance_turn,
#     advance_battle_round) since the previous boundary, in call order, with
#     the diffs exactly as Godot received them (deep-copied before applying).
#     Recorded by swapping tools/parity/diff_recording_game_state.gd onto the
#     live GameState node (a subclass whose overrides record, then call the
#     original);
#   * `residual` = whatever else changed in the tracked sections (units,
#     players, factions, meta, board) that no recorded batch explains: in-place
#     dictionary writes that bypass GameState (core-state R3). Computed as a
#     structural diff between a shadow copy (start state + recorded batches,
#     applied with GameState's own applier) and the live state. Residual ops
#     use `segs` (an array of keys/indices), not dot-paths;
#   * `hash_after` = NetworkManager.compute_state_hash(); `board_hash_after` =
#     the save-goldens section hash of `board`;
#   * action steps also say which batch was the phase result's own `changes`
#     (`action._replay_diffs`), so a reader can tell result diffs from side writes.
#
# The TS test (web/packages/engine/test/diff-goldens.test.ts) starts from
# `initial_state`, applies every step's batches with the TS applier and the
# residual with a strict setter, and must reproduce every hash.
#
# Values keep their Godot types: Vector2 / Vector3 / PackedVector2Array are
# written as {"_type": ...} objects (the .w40ksave encoding), floats losslessly
# (17 significant digits, always with a '.').
#
# Usage (from repo root; the godot shim provides xvfb):
#   export PATH="$HOME/bin:$PATH"
#   cd 40k && godot --headless --path . -s tools/parity/export_diff_goldens.gd -- \
#       --ai-benchmark --bench-fixture=asym_2000_predeploy --bench-seed=1001 \
#       --bench-11e --bench-time-scale=3 --bench-max-seconds=100000 \
#       --parity-out=/abs/path/diff_goldens.json \
#       [--parity-stop-round=N] [--parity-max-actions=N] [--parity-max-seconds=1200]
#
# Pure tooling: no game code is changed, nothing is written into res://.

const FORMAT := "w40k-diff-goldens"
const FORMAT_VERSION := 1
const TRACKED := ["units", "players", "factions", "meta", "board"]
const ACTION_STRIP_KEYS := ["_replay_diffs", "_ai_thinking_steps", "_ai_decision_records", "_ai_thinking_context"]
const RECORDING_SCRIPT := "res://tools/parity/diff_recording_game_state.gd"

var _out_path := ""
var _stop_round := 0
var _max_actions := 0
var _max_seconds := 1200.0
var _fixture := ""
var _seed := -1
var _bench_args: Array = []

var _swapped := false
var _hooked := false
var _done := false
var _t0_ms := 0

var _recording := false
var _shadow: Dictionary = {}
var _pending: Array = []        # batches since the last boundary
var _steps: Array = []
var _initial_state: Dictionary = {}
var _initial_hash := 0
var _initial_board_hash := 0
var _prev_hash := 0
var _action_count := 0
var _residual_steps := 0
var _batch_count := 0
var _change_count := 0

func _initialize() -> void:
	_t0_ms = Time.get_ticks_msec()
	for a in OS.get_cmdline_user_args():
		var s := str(a)
		if s.begins_with("--parity-out="):
			_out_path = s.split("=", true, 1)[1]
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
		_out_path = ProjectSettings.globalize_path("user://parity/diff_goldens_%s_%d.json" % [_fixture, _seed])
	if not ("--ai-benchmark" in OS.get_cmdline_user_args()):
		printerr("[DiffGoldens] --ai-benchmark missing: AIBenchmarkRunner would not drive a game")
		quit(2)
		return
	_try_swap()
	print("[DiffGoldens] out=%s stop_round=%d max_actions=%d swapped=%s" % [_out_path, _stop_round, _max_actions, str(_swapped)])

func _process(_delta: float) -> bool:
	if _done:
		return false
	if not _swapped:
		_try_swap()
	if not _hooked:
		_try_hook()
	var pm = root.get_node_or_null("PhaseManager")
	if _hooked and pm != null and pm.game_ended and _recording:
		_finish("completed", "game ended (PhaseManager.game_ended)")
	elif (Time.get_ticks_msec() - _t0_ms) / 1000.0 > _max_seconds:
		_finish("timeout", "parity max seconds %.0f exceeded" % _max_seconds)
	return false

# Replace the GameState node's script with the recording subclass, keeping
# every member value (state included: the same Dictionary object).
func _try_swap() -> void:
	var gs = root.get_node_or_null("GameState")
	if gs == null:
		return
	var old_script: Script = gs.get_script()
	var saved := {}
	for p in old_script.get_script_property_list():
		var n := str(p.name)
		if n in gs:
			saved[n] = gs.get(n)
	var rec_script = load(RECORDING_SCRIPT)
	gs.set_script(rec_script)
	for n in saved:
		gs.set(n, saved[n])
	gs.set("_parity_recorder", self)
	_swapped = true
	print("[DiffGoldens] GameState script swapped to the recording subclass (%d members kept)" % saved.size())

func _try_hook() -> void:
	var pm = root.get_node_or_null("PhaseManager")
	if pm == null:
		return
	pm.phase_action_taken.connect(_on_action)
	pm.phase_changed.connect(_on_phase_changed)
	_hooked = true

func _gs():
	return root.get_node("GameState")

func _nm():
	return root.get_node("NetworkManager")

func _state_hash() -> int:
	return int(_nm().compute_state_hash())

func _board_hash() -> int:
	var nm = _nm()
	return int(JSON.stringify(nm._canonicalize_numbers(nm._sanitize_for_json(_gs().state.get("board", {})))).hash())

func _tracked_copy() -> Dictionary:
	var out := {}
	var st: Dictionary = _gs().state
	for k in TRACKED:
		if st.has(k):
			out[k] = st[k].duplicate(true) if st[k] is Dictionary or st[k] is Array else st[k]
	return out

# Called by diff_recording_game_state.gd before (or, when already_applied,
# right after) every GameState write.
func record_batch(src: String, changes: Array, _already_applied := false) -> void:
	if not _recording or _done:
		return
	_pending.append({"src": src, "changes": changes})
	_batch_count += 1
	_change_count += changes.size()
	# Mirror the batch on the shadow with GameState's own applier.
	var gs = _gs()
	var real = gs.state
	gs.state = _shadow
	for c in changes.duplicate(true):
		if c is Dictionary:
			gs._apply_single_change(c)
	gs.state = real

func _start_recording() -> void:
	_initial_state = _tracked_copy()
	_shadow = _tracked_copy()
	_initial_hash = _state_hash()
	_initial_board_hash = _board_hash()
	_prev_hash = _initial_hash
	_recording = true
	print("[DiffGoldens] recording from phase %d, hash %d" % [int(_gs().get_current_phase()), _initial_hash])

func _close_step(kind: String, extra: Dictionary) -> void:
	var residual: Array = []
	var real: Dictionary = _gs().state
	for k in TRACKED:
		if not real.has(k) and not _shadow.has(k):
			continue
		_diff(_shadow.get(k, null), real.get(k, null), [k], residual)
	if not residual.is_empty():
		_residual_steps += 1
		_shadow = _tracked_copy()
	var h := _state_hash()
	var step := {
		"step": _steps.size(),
		"kind": kind,
		"phase": int(_gs().get_current_phase()),
		"battle_round": int(_gs().get_battle_round()),
		"active_player": int(_gs().get_active_player()),
		"batches": _pending,
		"residual": residual,
		"hash_before": _prev_hash,
		"hash_after": h,
		"board_hash_after": _board_hash(),
	}
	step.merge(extra)
	_steps.append(step)
	_pending = []
	_prev_hash = h

# Structural diff a -> b as strict ops on key/index segments.
func _diff(a, b, segs: Array, out: Array) -> void:
	var ta := typeof(a)
	var tb := typeof(b)
	if ta == TYPE_DICTIONARY and tb == TYPE_DICTIONARY:
		for k in a:
			if not b.has(k):
				out.append({"op": "unset", "segs": segs + [str(k)]})
		for k in b:
			if not a.has(k):
				out.append({"op": "put", "segs": segs + [str(k)], "value": _copy(b[k])})
			else:
				_diff(a[k], b[k], segs + [str(k)], out)
		return
	if ta == TYPE_ARRAY and tb == TYPE_ARRAY and a.size() == b.size():
		for i in a.size():
			_diff(a[i], b[i], segs + [i], out)
		return
	if ta != tb or a != b:
		if tb == TYPE_NIL and segs.size() == 1:
			out.append({"op": "unset", "segs": segs})
		else:
			out.append({"op": "put", "segs": segs, "value": _copy(b)})

func _copy(v):
	return v.duplicate(true) if v is Dictionary or v is Array else v

func _on_phase_changed(new_phase) -> void:
	if _done:
		return
	if not _recording:
		# Baseline: AIBenchmarkRunner has finished setup and the first phase
		# has been entered; no action has been taken yet.
		_start_recording()
		return
	_close_step("phase", {"to_phase": int(new_phase)})
	var round_now := int(_gs().get_battle_round())
	if _stop_round > 0 and round_now > _stop_round:
		_finish("stopped", "stop round %d reached (round %d began)" % [_stop_round, round_now])

func _on_action(action: Dictionary) -> void:
	if _done or not _recording:
		return
	var replay_diffs = action.get("_replay_diffs", null)
	var result_batch := -1
	if replay_diffs is Array:
		for i in range(_pending.size() - 1, -1, -1):
			if _pending[i].src == "apply_state_changes" and _pending[i].changes == replay_diffs:
				result_batch = i
				break
	var slim: Dictionary = action.duplicate()
	for k in ACTION_STRIP_KEYS:
		slim.erase(k)
	_close_step("action", {
		"action_index": _action_count,
		"action": slim.duplicate(true),
		"result_batch": result_batch,
		"result_changes_count": replay_diffs.size() if replay_diffs is Array else -1,
	})
	_action_count += 1
	if _max_actions > 0 and _action_count >= _max_actions:
		_finish("stopped", "max actions %d reached" % _max_actions)

func _finish(status: String, note: String) -> void:
	if _done:
		return
	if _recording and not _pending.is_empty():
		_close_step("tail", {})
	_done = true
	var gs = _gs()
	var op_counts := {}
	for st in _steps:
		for b in st.batches:
			for c in b.changes:
				var o := str(c.get("op", "")) if c is Dictionary else "?"
				op_counts[o] = int(op_counts.get(o, 0)) + 1
	var out := {
		"format": FORMAT,
		"version": FORMAT_VERSION,
		"status": status,
		"note": note,
		"godot_version": Engine.get_version_info().get("string", ""),
		"git_commit": _git_commit(),
		"generated_by": "40k/tools/parity/export_diff_goldens.gd",
		"fixture": _fixture,
		"seed": _seed,
		"bench_args": _bench_args,
		"tracked_sections": TRACKED,
		"stats": {
			"steps": _steps.size(),
			"actions": _action_count,
			"batches": _batch_count,
			"changes": _change_count,
			"op_counts": op_counts,
			"steps_with_residual": _residual_steps,
			"final_battle_round": int(gs.get_battle_round()),
			"final_phase": int(gs.get_current_phase()),
			"process_seconds": (Time.get_ticks_msec() - _t0_ms) / 1000.0,
		},
		"hash_spec": "hash_after = NetworkManager.compute_state_hash() (see export_replay_bundle.gd hash_spec); board_hash_after = String.hash(JSON.stringify(_canonicalize_numbers(_sanitize_for_json(state.board)))).",
		"initial_hash": _initial_hash,
		"initial_board_hash": _initial_board_hash,
		"initial_state": _initial_state,
		"steps": _steps,
	}
	var dir := _out_path.get_base_dir()
	if dir != "":
		DirAccess.make_dir_recursive_absolute(dir)
	var fh := FileAccess.open(_out_path, FileAccess.WRITE)
	if fh == null:
		printerr("[DiffGoldens] cannot write %s (err %d)" % [_out_path, FileAccess.get_open_error()])
		quit(2)
		return
	var parts: PackedStringArray = []
	_json(out, parts)
	fh.store_string("".join(parts))
	fh.close()
	print("[DiffGoldens] %s: %s — %d steps, %d actions, %d batches, %d changes, %d steps with residual; ops %s; wrote %s" % [
		status, note, _steps.size(), _action_count, _batch_count, _change_count, _residual_steps, JSON.stringify(op_counts), _out_path])
	print("[DiffGoldens] DONE")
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

# ---------------------------------------------------------------- JSON writer
# Lossless floats (as export_replay_bundle.gd), plus typed Godot values in the
# .w40ksave encoding so the TS side can restore Vector2 & co exactly.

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
			out.append("{\"_type\":\"Vector2\",\"x\":%s,\"y\":%s}" % [_float_text(v.x), _float_text(v.y)])
		TYPE_VECTOR3:
			out.append("{\"_type\":\"Vector3\",\"x\":%s,\"y\":%s,\"z\":%s}" % [_float_text(v.x), _float_text(v.y), _float_text(v.z)])
		TYPE_PACKED_VECTOR2_ARRAY:
			out.append("{\"_type\":\"PackedVector2Array\",\"data\":[")
			var first := true
			for p in v:
				if not first:
					out.append(",")
				first = false
				_json(p, out)
			out.append("]}")
		TYPE_DICTIONARY:
			var skeys: Array = []
			var by_s := {}
			for k in v.keys():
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
