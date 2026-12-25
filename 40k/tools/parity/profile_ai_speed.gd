extends SceneTree

# AI-speed baseline profiler (web migration plan, Phase 4 target: >= 1 full
# AI-vs-AI game per second per core in the web engine). See
# .llm/ai-speed-baseline.md for the method and the measured numbers.
#
# Like export_replay_bundle.gd this is a thin OBSERVER: the game is set up and
# driven by the AIBenchmarkRunner autoload (fixture load, deterministic seeds,
# both seats AI, live battle scene, Engine.time_scale). Nothing in the game is
# changed. Every frame this script reads the AI's own perf counters
# (AIPlayer._perf_usec, AB-PERF) and classifies the frame that just ended:
#
#   ai_step   — AIPlayer._evaluate_and_act ran (snapshot + available actions +
#               decide + engine route_action, as AIPlayer measures them);
#               the rest of that frame is counted as "frame overhead".
#   active    — no AI step, but an action was applied or the phase changed
#               (deferred phase transitions, reactive windows, scoring).
#   idle      — nothing happened: the frame only existed because the game is
#               waiting for a pacing timer (AIPlayer action delay, runner
#               watch loop, controller timers). A synchronous loop has none.
#
# EXPERIMENT (--prof-detach-ui, off by default): when the game starts and at
# every phase change, disconnect every signal connection from an autoload
# (or its children, e.g. the phase instance) to a node of the battle scene
# (Main, the phase controllers, panels, token visuals) and stop _process on
# the scene's nodes. Game code is unchanged; only the UI's subscriptions are
# cut. The action digest says whether play stayed identical; if it did, the
# CPU difference is the cost of the UI reacting to an AI-vs-AI game.
#
# It also folds every applied action into a digest (action dict minus wall
# clock and heavy AI metadata) so runs at different time scales can be
# checked for identical play, and can run a logging micro-benchmark.
#
# Usage (from repo root):
#   godot --headless --path 40k -s tools/parity/profile_ai_speed.gd -- \
#       --ai-benchmark --bench-fixture=asym_2000_predeploy --bench-seed=1001 \
#       --bench-11e --bench-time-scale=3 --bench-max-seconds=100000 \
#       --prof-out=/abs/path/profile.json [--prof-frames-out=/abs/frames.csv]
#   godot --headless --path 40k -s tools/parity/profile_ai_speed.gd -- \
#       --prof-logbench --prof-out=/abs/path/logbench.json
#
# Output: one JSON file, written the moment PhaseManager.game_ended turns true
# (or the bench stop round / a timeout ends the run), plus a
# "[AISpeedProf] SUMMARY {...}" line.
#
# Pure tooling: no game code is changed, nothing is written into res://.

const ACTION_STRIP_KEYS := ["_replay_diffs", "_ai_thinking_steps", "_ai_decision_records", "_ai_thinking_context", "timestamp"]

var _out_path := ""
var _frames_out_path := ""
var _logbench := false
var _max_seconds := 7200.0
var _detach_ui := false
var _dump_state_path := ""
var _detached_connections := 0
var _detached_process_nodes := 0
var _bench_args: Array = []

var _hooked := false
var _done := false
var _t0_us := 0
var _last_frame_us := 0
var _game_t0_us := 0          # first phase_changed (runner finished setup)
var _game_started := false

# per-frame classification (usec)
var _frames := {"ai_step": 0, "active": 0, "idle": 0}
var _frame_us := {"ai_step": 0, "active": 0, "idle": 0}
var _ai_step_us_total := 0
var _ai_frame_overhead_us := 0
var _idle_hist := {}          # ms bucket -> count
var _prev_step_total := 0
var _actions_in_frame := 0
var _phase_changes_in_frame := 0
var _frame_rows: PackedStringArray = PackedStringArray()

# per phase
var _cur_phase_key := ""
var _phase_stats := {}        # phase name -> {wall_us, ai_us, idle_us, active_us, frames, actions}

# actions
var _actions := 0
var _action_types := {}
var _digest := 5381
var _phase_events := 0
var _setup_us := 0

# GameStateData.Phase
const PHASE_NAMES := {0: "FORMATIONS", 1: "DEPLOYMENT", 2: "REDEPLOYMENT", 3: "ROLL_OFF", 4: "SCOUT",
	5: "SCOUT_MOVES", 6: "COMMAND", 7: "MOVEMENT", 8: "SHOOTING", 9: "CHARGE", 10: "FIGHT", 11: "SCORING",
	12: "MORALE", 13: "FIRST_TURN_ROLLOFF"}

func _initialize() -> void:
	_t0_us = Time.get_ticks_usec()
	_last_frame_us = _t0_us
	for a in OS.get_cmdline_user_args():
		var s := str(a)
		if s.begins_with("--prof-out="):
			_out_path = s.split("=", true, 1)[1]
		elif s.begins_with("--prof-frames-out="):
			_frames_out_path = s.split("=", true, 1)[1]
		elif s == "--prof-logbench":
			_logbench = true
		elif s == "--prof-detach-ui":
			_detach_ui = true
		elif s.begins_with("--prof-dump-state="):
			_dump_state_path = s.split("=", true, 1)[1]
		elif s.begins_with("--prof-max-seconds="):
			_max_seconds = float(s.split("=", true, 1)[1])
		if s.begins_with("--bench") or s == "--ai-benchmark":
			_bench_args.append(s)
	if _out_path == "":
		_out_path = ProjectSettings.globalize_path("user://parity/ai_speed_profile.json")
	if not _logbench and not ("--ai-benchmark" in OS.get_cmdline_user_args()):
		printerr("[AISpeedProf] --ai-benchmark missing: AIBenchmarkRunner would not drive a game")
		quit(2)
		return
	print("[AISpeedProf] out=%s logbench=%s detach_ui=%s" % [_out_path, str(_logbench), str(_detach_ui)])
	if _frames_out_path != "":
		_frame_rows.append("t_ms,frame_us,kind,ai_step_us,actions,phase")

func _process(_delta: float) -> bool:
	if _done:
		return false
	if _logbench:
		_run_logbench()
		return false
	var now := Time.get_ticks_usec()
	var frame_us := now - _last_frame_us
	_last_frame_us = now
	if not _hooked:
		_try_hook()
		return false
	var ai = root.get_node_or_null("AIPlayer")
	var step_total := 0
	if ai != null:
		step_total = int(ai._perf_usec.get("action_step_total", 0))
	var ai_us := step_total - _prev_step_total
	_prev_step_total = step_total
	if _game_started:
		var kind := "idle"
		if ai_us > 0:
			kind = "ai_step"
			_ai_step_us_total += ai_us
			_ai_frame_overhead_us += maxi(0, frame_us - ai_us)
		elif _actions_in_frame > 0 or _phase_changes_in_frame > 0:
			kind = "active"
		else:
			var b := mini(int(frame_us / 1000), 50)
			_idle_hist[b] = int(_idle_hist.get(b, 0)) + 1
		_frames[kind] += 1
		_frame_us[kind] += frame_us
		var ps: Dictionary = _phase_stats.get(_cur_phase_key, {})
		if ps.is_empty():
			ps = {"wall_us": 0, "ai_us": 0, "idle_us": 0, "active_us": 0, "frame_overhead_us": 0, "frames": 0, "actions": 0}
			_phase_stats[_cur_phase_key] = ps
		ps["wall_us"] += frame_us
		ps["frames"] += 1
		if kind == "ai_step":
			ps["ai_us"] += ai_us
			ps["frame_overhead_us"] += maxi(0, frame_us - ai_us)
		elif kind == "active":
			ps["active_us"] += frame_us
		else:
			ps["idle_us"] += frame_us
		if _frames_out_path != "":
			_frame_rows.append("%d,%d,%s,%d,%d,%s" % [(now - _game_t0_us) / 1000, frame_us, kind, ai_us, _actions_in_frame, _cur_phase_key])
	_actions_in_frame = 0
	_phase_changes_in_frame = 0
	var pm = root.get_node_or_null("PhaseManager")
	if _game_started and pm != null and pm.game_ended:
		_finish("completed", "game ended (PhaseManager.game_ended)")
	elif (now - _t0_us) / 1000000.0 > _max_seconds:
		_finish("timeout", "profiler max seconds %.0f exceeded" % _max_seconds)
	return false

func _try_hook() -> void:
	var pm = root.get_node_or_null("PhaseManager")
	if pm == null:
		return
	pm.phase_action_taken.connect(_on_action)
	pm.phase_changed.connect(_on_phase_changed)
	var runner = root.get_node_or_null("AIBenchmarkRunner")
	if runner != null and runner.has_method("_on_round_started_stop") and pm.has_signal("battle_round_started"):
		# Mirror the runner's --bench-stop-round so a short-horizon run still
		# writes its profile (the runner quits on its own right after).
		pm.battle_round_started.connect(_on_round_started)
	_hooked = true
	print("[AISpeedProf] hooked PhaseManager signals")

func _on_round_started(round_now: int) -> void:
	var runner = root.get_node_or_null("AIBenchmarkRunner")
	var stop_round := int(runner._stop_round) if runner != null else 0
	if stop_round > 0 and round_now > stop_round and _game_started:
		_finish("stopped", "bench stop round %d reached (round %d began)" % [stop_round, round_now])

func _on_phase_changed(new_phase) -> void:
	if _done:
		return
	_phase_changes_in_frame += 1
	_phase_events += 1
	var gs = root.get_node("GameState")
	_cur_phase_key = str(PHASE_NAMES.get(int(new_phase), str(new_phase)))
	if _detach_ui:
		# Deferred: the phase instance and Main's handlers for this phase
		# change run in this same emission; cut them once they are wired.
		call_deferred("_detach_ui_now")
	if not _game_started:
		_game_started = true
		_game_t0_us = Time.get_ticks_usec()
		_setup_us = _game_t0_us - _t0_us
		var ai = root.get_node_or_null("AIPlayer")
		if ai != null:
			_prev_step_total = int(ai._perf_usec.get("action_step_total", 0))
		print("[AISpeedProf] game start at phase %s round %d (setup %.1fs)" % [
			_cur_phase_key, int(gs.get_battle_round()), _setup_us / 1000000.0])

func _detach_ui_now() -> void:
	var scene := current_scene
	if scene == null:
		return
	var sources: Array = []
	for child in root.get_children():
		if child != scene:
			sources.append(child)
	var i := 0
	while i < sources.size():
		var n: Node = sources[i]
		for c in n.get_children():
			sources.append(c)
		i += 1
	var cut := 0
	for src in sources:
		for sig in src.get_signal_list():
			for c in src.get_signal_connection_list(sig["name"]):
				var cb: Callable = c["callable"]
				var tgt = cb.get_object()
				if tgt is Node and is_instance_valid(tgt) and (tgt == scene or scene.is_ancestor_of(tgt)):
					src.disconnect(sig["name"], cb)
					cut += 1
	var stopped := 0
	var stack: Array = [scene]
	while not stack.is_empty():
		var n: Node = stack.pop_back()
		if n.is_processing() or n.is_physics_processing():
			stopped += 1
		n.set_process(false)
		n.set_physics_process(false)
		for c in n.get_children():
			stack.append(c)
	_detached_connections += cut
	_detached_process_nodes += stopped
	if cut > 0 or stopped > 0:
		print("[AISpeedProf] detach-ui: cut %d connections, stopped %d processing nodes" % [cut, stopped])

func _on_action(action: Dictionary) -> void:
	if _done:
		return
	_actions += 1
	_actions_in_frame += 1
	var t := str(action.get("type", ""))
	_action_types[t] = int(_action_types.get(t, 0)) + 1
	var ps: Dictionary = _phase_stats.get(_cur_phase_key, {})
	if not ps.is_empty():
		ps["actions"] += 1
	var slim: Dictionary = action.duplicate()
	for k in ACTION_STRIP_KEYS:
		slim.erase(k)
	var s := JSON.stringify(slim, "", true)
	_digest = (_digest * 33 + s.hash()) & 0xFFFFFFFF

func _finish(status: String, note: String) -> void:
	if _done:
		return
	_done = true
	var end_us := Time.get_ticks_usec()
	var ai = root.get_node_or_null("AIPlayer")
	var gs = root.get_node("GameState")
	var nm = root.get_node_or_null("NetworkManager")
	var mm = root.get_node_or_null("MissionManager")
	var dl = root.get_node_or_null("DebugLogger")
	var runner = root.get_node_or_null("AIBenchmarkRunner")
	var perf := {}
	if ai != null:
		for k in ai._perf_usec:
			perf[k] = int(ai._perf_usec[k])
	var debug_log := {}
	if dl != null:
		if dl.has_method("_flush_buffer"):
			dl._flush_buffer()
		var p := ProjectSettings.globalize_path(str(dl.log_file_path))
		debug_log = {"path": p, "bytes": int(FileAccess.get_file_as_bytes(p).size()) if FileAccess.file_exists(p) else -1}
	var game_us := end_us - _game_t0_us
	var out := {
		"format": "w40k-ai-speed-profile", "version": 1,
		"status": status, "note": note,
		"bench_args": _bench_args,
		"godot_version": Engine.get_version_info().get("string", ""),
		"debug_build": OS.is_debug_build(),
		"time_scale": Engine.time_scale,
		"processor_count": OS.get_processor_count(),
		"processor_name": OS.get_processor_name(),
		"setup_us": _setup_us,
		"game_us": game_us,
		"frames": _frames,
		"frame_us": _frame_us,
		"ai_step_us": _ai_step_us_total,
		"ai_step_frame_overhead_us": _ai_frame_overhead_us,
		"idle_frame_ms_hist": _idle_hist,
		"phases": _phase_stats,
		"actions": _actions,
		"action_types": _action_types,
		"ai_action_log": ai._action_log.size() if ai != null else -1,
		"ai_decision_batches": int(ai._decision_batches_total) if ai != null else -1,
		"phase_events": _phase_events,
		"battle_round": int(gs.get_battle_round()),
		"game_ended": bool(root.get_node("PhaseManager").game_ended),
		"vp": mm.get_vp_summary() if mm != null else {},
		"action_digest": _digest,
		"final_state_hash": int(nm.compute_state_hash()) if nm != null else -1,
		"perf_usec": perf,
		"check_all_objectives_usec": int(mm.perf_check_objectives_usec) if mm != null and "perf_check_objectives_usec" in mm else -1,
		"check_all_objectives_calls": int(mm.perf_check_objectives_calls) if mm != null and "perf_check_objectives_calls" in mm else -1,
		"debug_log": debug_log,
		"runner_start_ticks_ms": int(runner._start_ticks) if runner != null else -1,
		"detach_ui": _detach_ui,
		"detached_connections": _detached_connections,
		"detached_process_nodes": _detached_process_nodes,
	}
	_write_json(_out_path, out)
	if _dump_state_path != "" and nm != null:
		# The state as the hash sees it (sanitized gameplay snapshot), for
		# diffing two runs whose final_state_hash differs.
		_write_json(_dump_state_path, nm._sanitize_for_json(gs.create_snapshot(false)))
	# With `-d --profiling` the engine's LocalDebugger runs the GDScript
	# "scripts" profiler from startup; turning it off prints the ACCUMULATED
	# per-function table ("ACCUMULATED: total: ..." + top functions) to stdout.
	if EngineDebugger.is_active() and EngineDebugger.has_profiler("scripts"):
		print("[AISpeedProf] dumping accumulated script profile (LocalDebugger)")
		EngineDebugger.profiler_enable("scripts", false)
	if _frames_out_path != "":
		var f := FileAccess.open(_frames_out_path, FileAccess.WRITE)
		if f != null:
			f.store_string("\n".join(_frame_rows) + "\n")
			f.close()
	var summary := {"status": status, "game_s": game_us / 1000000.0, "actions": _actions,
		"ai_step_s": _ai_step_us_total / 1000000.0, "idle_s": _frame_us["idle"] / 1000000.0,
		"idle_frames": _frames["idle"], "round": out["battle_round"], "digest": _digest,
		"final_state_hash": out["final_state_hash"]}
	print("[AISpeedProf] SUMMARY %s" % JSON.stringify(summary))
	print("[AISpeedProf] written: %s" % _out_path)

func _write_json(path: String, data) -> void:
	DirAccess.make_dir_recursive_absolute(path.get_base_dir())
	var f := FileAccess.open(path, FileAccess.WRITE)
	if f == null:
		printerr("[AISpeedProf] cannot write %s" % path)
		return
	f.store_string(JSON.stringify(data, "  ", true))
	f.close()

# ------------------------------------------------------------ logging cost --

func _run_logbench() -> void:
	"""Cost of the game's two logging paths, per call, in this process:
	print() of a typical AIPlayer line, and DebugLogger.info with a small
	context dict (format + timestamp + JSON + console print + buffer)."""
	_done = true
	var dl = root.get_node_or_null("DebugLogger")
	var n := 20000
	var line := "AIPlayer: Player 1 deciding in phase 7 with 23 available actions (typical line, ~80 chars)"
	var t := Time.get_ticks_usec()
	for i in range(n):
		print(line)
	var print_us := Time.get_ticks_usec() - t
	var info_us := -1
	if dl != null:
		t = Time.get_ticks_usec()
		for i in range(n):
			dl.info("AIPlayer._evaluate_and_act - executing for player", {"player": 1, "phase": 7})
		info_us = Time.get_ticks_usec() - t
		dl._flush_buffer()
	var s := "x"
	t = Time.get_ticks_usec()
	for i in range(n):
		s = "%s %d %s" % [line, i, "y"]
	var fmt_us := Time.get_ticks_usec() - t
	var out := {"format": "w40k-ai-speed-logbench", "n": n,
		"print_us_per_call": float(print_us) / n,
		"debuglogger_info_us_per_call": float(info_us) / n if info_us >= 0 else -1.0,
		"string_format_us_per_call": float(fmt_us) / n,
		"line_chars": line.length()}
	_write_json(_out_path, out)
	print("[AISpeedProf] LOGBENCH %s" % JSON.stringify(out))
	quit(0)
