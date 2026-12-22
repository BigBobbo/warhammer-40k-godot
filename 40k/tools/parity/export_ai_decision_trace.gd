extends SceneTree

# AI decision trace (AI port oracle, plan §4 Phase 4): re-plays one recorded
# AI-vs-AI benchmark game (same --bench-* flags as the replay bundle's
# `command`) and writes, for EVERY call AIPlayer makes into the decision maker
# (decide, decide_window_stratagem, evaluate_* reactive windows), the inputs
# Godot passed (phase, player, available_actions / offers / ctx), the result,
# and the AI memory (decision-affecting AIDecisionMaker statics, the AI RNG
# seed/state) just before the call. The bundles already give the state at each
# action; this gives what the bundle lacks: available_actions (phase-local
# ShootingPhase / MovementPhase state the snapshot does not carry) and the AI
# memory built in phases not ported yet, so one phase's decider can be checked
# from Godot's own state at each decision (segment oracle).
#
# Observer + recording seat DM (tools/parity/ai_trace_dm.gd, which delegates
# every call to AIDecisionMaker unchanged). Determinism check: every row
# carries NetworkManager.compute_state_hash() at the call; a reader checks it
# against the bundle's state_hash_after of the previous action.
#
# Usage (repo root; godot shim on PATH; clean 40k/ tree):
#   godot --headless --path 40k -s tools/parity/export_ai_decision_trace.gd -- \
#       <the bundle's --ai-benchmark --bench-* flags> --trace-out=/abs/trace.json \
#       [--trace-snapshot-phases=8]   (decide rows that carry a snapshot when the
#                                      state is not the bundle's last recorded one)
#       [--trace-snapshot-always]     (every kept row carries its snapshot: runs with
#                                      no replay bundle, e.g. an exam:
#                                      --ai-benchmark --exam=res://tests/exams/<id>.json)
# Exit 0 = written; 2 = could not write; 3 = dirty tree (override --allow-dirty).

const FORMAT := "w40k-ai-decision-trace"
const FORMAT_VERSION := 1
const DM_PATH := "res://tools/parity/ai_trace_dm.gd"

var _out := ""
var _max_seconds := 5400.0
var _allow_dirty := false
var _bench_args: Array = []
var _dm = null
var _hooked := false
var _done := false
var _t0 := 0
var _actions := 0
var _phases := 0
var _snap_phases: Array = [8]
var _snap_always := false

func _initialize() -> void:
	_t0 = Time.get_ticks_msec()
	for a in OS.get_cmdline_user_args():
		var s := str(a)
		if s.begins_with("--trace-out="):
			_out = s.split("=", true, 1)[1]
		elif s.begins_with("--trace-max-seconds="):
			_max_seconds = float(s.split("=", true, 1)[1])
		elif s.begins_with("--trace-snapshot-phases="):
			_snap_phases = []
			for ph in s.split("=", true, 1)[1].split(","):
				if ph.strip_edges() != "":
					_snap_phases.append(int(ph))
		elif s == "--trace-snapshot-always":
			_snap_always = true
		elif s == "--allow-dirty":
			_allow_dirty = true
		if s.begins_with("--bench") or s == "--ai-benchmark":
			_bench_args.append(s)
	if _out == "" or not ("--ai-benchmark" in OS.get_cmdline_user_args()):
		printerr("[AITrace] need --trace-out=... and --ai-benchmark")
		quit(2)
		return
	if _git_commit().ends_with("-dirty") and not _allow_dirty:
		printerr("[AITrace] REFUSED: 40k/ has uncommitted changes (oracles come from a clean commit). --allow-dirty overrides.")
		quit(3)
		return
	_dm = load(DM_PATH)

func _process(_delta: float) -> bool:
	if _done:
		return false
	if not _hooked:
		_try_hook()
	var pm = root.get_node_or_null("PhaseManager")
	if _hooked and pm != null and pm.game_ended:
		_finish("completed")
	elif (Time.get_ticks_msec() - _t0) / 1000.0 > _max_seconds:
		_finish("timeout")
	return false

func _try_hook() -> void:
	var pm = root.get_node_or_null("PhaseManager")
	var ai = root.get_node_or_null("AIPlayer")
	var nm = root.get_node_or_null("NetworkManager")
	if pm == null or ai == null or nm == null:
		return
	pm.phase_action_taken.connect(_on_action)
	pm.phase_changed.connect(_on_phase)
	_dm.set_state_hash_fn(Callable(nm, "compute_state_hash"))
	_dm.set_snapshot_phases(_snap_phases, _snap_always)
	_dm.set_counts(0, 0)
	for seat in [1, 2]:
		if not ai.set_seat_decision_maker(seat, DM_PATH):
			printerr("[AITrace] could not install the recording decision maker")
			quit(2)
			return
	_hooked = true
	print("[AITrace] hooked: recording seat decision maker on P1 and P2")

# A run that quits on its own (an exam: AIBenchmarkRunner --exam=... quits after
# its phase) still writes the trace.
func _finalize() -> void:
	if not _done and _hooked:
		_finish("quit")

func _on_action(_action: Dictionary) -> void:
	_actions += 1
	_dm.set_counts(_actions, _phases)

func _on_phase(_p) -> void:
	_phases += 1
	_dm.set_counts(_actions, _phases)

func _finish(status: String) -> void:
	if _done:
		return
	_done = true
	var out := {
		"format": FORMAT,
		"version": FORMAT_VERSION,
		"status": status,
		"git_commit": _git_commit(),
		"godot_version": Engine.get_version_info().get("string", ""),
		"generated_by": "40k/tools/parity/export_ai_decision_trace.gd",
		"command": "godot --headless --path . -s tools/parity/export_ai_decision_trace.gd -- " + " ".join(OS.get_cmdline_user_args()),
		"bench_args": _bench_args,
		"actions": _actions,
		"note": "rows[i]: one call into the seat decision maker, in call order. action_index = recorded actions before the call (the bundle action the decision becomes, when accepted); phase_events_before = phase changes before it; state_hash = NetworkManager.compute_state_hash() at the call; snapshot (only when state_hash differs from the hash at the last action / phase change, for decide rows of --trace-snapshot-phases (default 8 = SHOOTING) and every window / reactive row) = GameState.create_snapshot(false) at the call; mem_before = AIDecisionMaker statics before the call (dicts with non-String keys as {__dict__, __key_types__}; RNG seed/state as decimal strings). Dicts keep Godot insertion order.",
		"rows": _dm.get_trace(),
	}
	var dir := _out.get_base_dir()
	if dir != "":
		DirAccess.make_dir_recursive_absolute(dir)
	var fh := FileAccess.open(_out, FileAccess.WRITE)
	if fh == null:
		printerr("[AITrace] cannot write %s" % _out)
		quit(2)
		return
	var parts: PackedStringArray = []
	_json(out, parts)
	fh.store_string("".join(parts))
	fh.close()
	print("[AITrace] %s: %d rows, %d actions, wrote %s in %.0fs" % [status, _dm.get_trace().size(), _actions, _out, (Time.get_ticks_msec() - _t0) / 1000.0])
	print("[AITrace] DONE")
	if status != "quit":
		quit(0)

func _git_commit() -> String:
	var out: Array = []
	if OS.execute("git", ["-C", ProjectSettings.globalize_path("res://"), "rev-parse", "HEAD"], out) != 0 or out.is_empty():
		return "unknown"
	var sha := str(out[0]).strip_edges()
	var st: Array = []
	OS.execute("git", ["-C", ProjectSettings.globalize_path("res://"), "status", "--porcelain", "--", "."], st)
	if not st.is_empty() and str(st[0]).strip_edges() != "":
		sha += "-dirty"
	return sha

# Lossless JSON, dictionary insertion order kept (the readers iterate it).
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
			out.append("{")
			var first := true
			for k in v:
				if not first:
					out.append(",")
				first = false
				out.append(_quote(str(k)))
				out.append(":")
				_json(v[k], out)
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
		TYPE_VECTOR2:
			out.append("{\"x\":%s,\"y\":%s}" % [_float_text(v.x), _float_text(v.y)])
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
