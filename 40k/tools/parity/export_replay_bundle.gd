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
#       [--parity-max-actions=0] [--parity-max-seconds=1200] [--allow-dirty]
#
# Refuses to run when 40k/ has uncommitted changes (oracles must come from a
# clean commit, plan §10 decision 9); --allow-dirty overrides that for local
# experiments and marks the bundle `git_commit` "<sha>-dirty".
#
# --parity-stop-round=N stops when battle round N+1 begins (0 = full game).
# Exit code 0 = bundle written (status in the bundle: completed / stopped /
# timeout), 2 = could not write.
#
# Pure tooling: no game code is changed, nothing is written into res://.
#
# Format version 2 (parity-oracles.md §3, plan §10 decision 2c) adds:
#   * actions keep `_replay_diffs` (the diffs the phase applied);
#   * per action `unrecorded_diffs`: canonical diffs that turn
#     apply(previous recorded state, _replay_diffs) into the state after the
#     action (direct writes, deferred changes, manager state). Applying
#     _replay_diffs then unrecorded_diffs reproduces the state exactly;
#   * per phase event `state_diffs` (state changes made by the transition);
#   * `ai_window_decisions[]`: every synchronous AI stratagem-window decision
#     (BasePhase._ai_decide_window via PhaseManager.ai_window_decision);
#   * `extended_state_hash` (board + manager dumps) next to every state hash;
#   * provenance: exporter_version, command, clean-tree refusal, controllers.
#
# Exporter 2.1.0 (same format version 2; old bundles stay valid; flags at the
# top level say which of these a bundle has):
#   * records_phase_completions: an action whose process_action completes the
#     phase synchronously (END_MOVEMENT, END_CHARGE without a window, a heroic
#     intervention ending the charge phase, ...) used to be LOST: PhaseManager.
#     transition_to_phase disconnects the old instance's action_taken
#     (PhaseManager.gd "Sever signals BEFORE queue_free") before BasePhase
#     emits it, and _on_phase_action_taken also drops actions once game_ended
#     is set. The exporter now also listens on every phase instance's own
#     action_taken and records exactly the actions PhaseManager did not pass
#     on, in Godot's real order: AFTER the phase events their completion
#     caused (the transition ran inside process_action, before BasePhase
#     applied the action's diffs). Such an entry has phase_completing: true and
#     processed_in_phase (the phase the action was processed in; `phase` is the
#     phase current when it was recorded).
#   * unit_order: the insertion order of GameState.state.units (Godot iterates
#     that order; the JSON writer sorts keys) at the initial snapshot and at the end.
#   * secondary_rng_in_snapshots: SecondaryMissionManager._rng as
#     secondary_missions.rng = {seed, state} (decimal strings) in the initial,
#     sampled and final snapshots only; outside both hashes and the diffs.

const FORMAT := "w40k-replay-bundle"
const FORMAT_VERSION := 2
const EXPORTER_VERSION := "2.1.0"
# Snapshot keys covered by the second ("extended") hash: everything the
# gameplay snapshot carries outside compute_state_hash's view, except
# unit_visuals (view state) and the emptied history/phase_log.
const EXT_HASH_KEYS := ["board", "mission_manager", "secondary_missions", "stratagem_manager", "faction_ability_manager", "unit_ability_manager"]
# RulesEngine.gd is loaded at runtime, not preloaded: preloading compiles it
# before the autoload globals (Measurement, ...) exist and logs a spurious
# "Identifier not found" compile error.
var RulesEngineScript = null
# Heavy AI-telemetry keys ActionLogger also strips (MEM-8). v2 keeps
# `_replay_diffs` (a diff-only replayer needs them).
const ACTION_STRIP_KEYS := ["_ai_thinking_steps", "_ai_decision_records", "_ai_thinking_context"]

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
var _allow_dirty := false
var _initial_ext_hash := 0
# Canonical form (sanitized, string keys) of the state at the last recorded
# point (initial snapshot, last action, last phase event): the base of the
# next unrecorded_diffs / state_diffs.
var _prev_canon: Dictionary = {}
var _window_decisions: Array = []
var _diff_selfcheck_failures: Array = []
var _diff_ms := 0
var _hooked_instances: Dictionary = {}   # phase instance id -> true (own action_taken hooked)
var _phase_completing_actions := 0
var _initial_unit_order: Array = []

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
		elif s == "--allow-dirty":
			_allow_dirty = true
		if s.begins_with("--bench") or s == "--ai-benchmark":
			_bench_args.append(s)
	if _out_path == "":
		_out_path = ProjectSettings.globalize_path("user://parity/replay_bundle_%s_%d.json" % [_fixture, _seed])
	if not ("--ai-benchmark" in OS.get_cmdline_user_args()):
		printerr("[ParityExport] --ai-benchmark missing: AIBenchmarkRunner would not drive a game")
		quit(2)
		return
	if _git_commit().ends_with("-dirty"):
		if not _allow_dirty:
			printerr("[ParityExport] REFUSED: 40k/ has uncommitted changes (git status --porcelain). Oracles must come from a clean commit (plan §10 decision 9). Commit first, or pass --allow-dirty for a local experiment.")
			quit(3)
			return
		print("[ParityExport] WARNING: dirty tree allowed by --allow-dirty; the bundle is marked -dirty")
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
	_hook_instance(pm)
	if pm.has_signal("ai_window_decision"):
		pm.ai_window_decision.connect(_on_ai_window_decision)
	else:
		push_error("[ParityExport] PhaseManager has no ai_window_decision signal: AI window decisions will not be recorded")
	_hooked = true
	print("[ParityExport] hooked PhaseManager signals")

## 2.1.0: listen on the phase instance itself, so an action PhaseManager drops
## (instance swapped out by a completion inside process_action, or game ended)
## is still recorded. PhaseManager connects first, so in the normal case its
## phase_action_taken reaches _on_action before this handler, which then skips.
func _hook_instance(pm) -> void:
	var inst = pm.current_phase_instance
	if inst == null or _hooked_instances.has(inst.get_instance_id()) or not inst.has_signal("action_taken"):
		return
	_hooked_instances[inst.get_instance_id()] = true
	inst.action_taken.connect(_on_instance_action.bind(inst))

func _on_instance_action(action: Dictionary, inst) -> void:
	if _done:
		return
	var pm = root.get_node_or_null("PhaseManager")
	if pm == null:
		return
	var passed_on: bool = pm.current_phase_instance == inst and not pm.game_ended \
		and inst.action_taken.is_connected(pm._on_phase_action_taken)
	if passed_on:
		return
	_phase_completing_actions += 1
	print("[ParityExport] recording phase-completing action %s (processed in phase %d, PhaseManager did not pass it on)" % [
		str(action.get("type", "")), int(inst.phase_type)])
	_on_action(action, {"phase_completing": true, "processed_in_phase": int(inst.phase_type)})

func _secondary_rng() -> Dictionary:
	var smm = root.get_node_or_null("SecondaryMissionManager")
	if smm == null:
		return {}
	var r = smm.get("_rng")
	if r == null:
		return {}
	return {"seed": str(r.seed), "state": str(r.state)}

## A snapshot copy for the bundle with secondary_missions.rng added (outside the hashes).
func _with_secondary_rng(snap: Dictionary) -> Dictionary:
	var rng := _secondary_rng()
	if rng.is_empty() or not snap.get("secondary_missions", null) is Dictionary:
		return snap
	var out := snap.duplicate()
	var sm: Dictionary = snap.secondary_missions.duplicate()
	sm["rng"] = rng
	out["secondary_missions"] = sm
	return out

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
	var pm_now = root.get_node_or_null("PhaseManager")
	if pm_now != null:
		_hook_instance(pm_now)
	var gs = _gs()
	var round_now := int(gs.get_battle_round())
	if _initial_snapshot.is_empty():
		# The baseline: the AIBenchmarkRunner has finished its setup and
		# PhaseManager has entered the fixture's starting phase; no action
		# has been taken yet.
		_initial_snapshot = gs.create_snapshot(false)
		_initial_unit_order = gs.state.get("units", {}).keys()
		_initial_hash = _state_hash()
		_initial_rng_counter = _rng_counter()
		_rng_counter_prev = _initial_rng_counter
		_prev_canon = _canon(_initial_snapshot)
		_initial_ext_hash = _ext_hash(_prev_canon)
		_initial_snapshot = _with_secondary_rng(_initial_snapshot)
		_game_t0_ms = Time.get_ticks_msec()
		print("[ParityExport] initial snapshot at phase %d round %d hash %d" % [int(new_phase), round_now, _initial_hash])
		return
	var t_diff := Time.get_ticks_msec()
	var canon: Dictionary = _canon(gs.create_snapshot(false))
	var state_diffs: Array = []
	_diff(_prev_canon, canon, "", state_diffs)
	_selfcheck(_prev_canon, state_diffs, canon, "phase_event %d" % _phase_events.size())
	_prev_canon = canon
	_diff_ms += Time.get_ticks_msec() - t_diff
	_phase_events.append({
		"after_action_index": _actions.size() - 1,
		"phase": int(new_phase),
		"battle_round": round_now,
		"active_player": int(gs.get_active_player()),
		"state_hash": _state_hash(),
		"extended_state_hash": _ext_hash(canon),
		"rng_test_counter": _rng_counter(),
		"ai_window_decisions_before": _window_decisions.size(),
		"state_diffs": state_diffs,
	})
	if _stop_round > 0 and round_now > _stop_round:
		_finish("stopped", "stop round %d reached (round %d began)" % [_stop_round, round_now])

func _on_action(action: Dictionary, extra: Dictionary = {}) -> void:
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
	for k in extra:
		entry[k] = extra[k]
	_rng_counter_prev = counter
	_last_snapshot = gs.create_snapshot(false)
	# v2: diff-only replay support. unrecorded = what apply(prev, _replay_diffs)
	# still misses of the state after the action.
	var t_diff := Time.get_ticks_msec()
	var canon: Dictionary = _canon(_last_snapshot)
	var replayed: Dictionary = _prev_canon.duplicate(true)
	var rd = slim.get("_replay_diffs", [])
	_apply_diffs(replayed, _canon(rd) if rd is Array else [])
	var unrecorded: Array = []
	_diff(replayed, canon, "", unrecorded)
	_selfcheck(replayed, unrecorded, canon, "action %d" % idx)
	_prev_canon = canon
	_diff_ms += Time.get_ticks_msec() - t_diff
	_last_snapshot = _with_secondary_rng(_last_snapshot)
	entry["unrecorded_diffs"] = unrecorded
	entry["extended_state_hash_after"] = _ext_hash(canon)
	entry["ai_window_decisions_before"] = _window_decisions.size()
	_actions.append(entry)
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
	var final_canon: Dictionary = _canon(final_raw)
	var final_unit_order: Array = gs.state.get("units", {}).keys()
	var final_diffs: Array = []
	_diff(_prev_canon, final_canon, "", final_diffs)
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
		"exporter_version": EXPORTER_VERSION,
		"command": "godot --headless --path . -s tools/parity/export_replay_bundle.gd -- " + " ".join(OS.get_cmdline_user_args()),
		"dirty_allowed": _allow_dirty,
		"controllers": _controllers(),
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
			"ai_window_decisions": _window_decisions.size(),
			"ai_window_decisions_used": _window_decisions.filter(func(d): return bool(d.get("decision", {}).get("use", false))).size(),
			"actions_with_unrecorded_diffs": _actions.filter(func(e): return not e.unrecorded_diffs.is_empty()).size(),
			"unrecorded_diff_ops": _actions.reduce(func(acc, e): return acc + e.unrecorded_diffs.size(), 0),
			"phase_event_diff_ops": _phase_events.reduce(func(acc, e): return acc + e.state_diffs.size(), 0),
			"diff_selfcheck_failures": _diff_selfcheck_failures,
			"phase_completing_actions": _phase_completing_actions,
			"diff_seconds": _diff_ms / 1000.0,
			"snapshot_every": _snapshot_every,
			"snapshot_indices": _snapshots.keys(),
			"final_battle_round": int(gs.get_battle_round()),
			"final_phase": int(gs.get_current_phase()),
			"game_seconds": (Time.get_ticks_msec() - _game_t0_ms) / 1000.0,
			"process_seconds": (Time.get_ticks_msec() - _t0_ms) / 1000.0,
		},
		"hash_spec": _hash_spec(),
		"extended_hash_spec": _ext_hash_spec(),
		"diff_spec": _diff_spec(),
		"float_format_goldens": _float_goldens(),
		"state_type_report": type_report,
		"initial_state_hash": _initial_hash,
		"initial_extended_state_hash": _initial_ext_hash,
		"initial_snapshot": nm._sanitize_for_json(_initial_snapshot),
		"actions": nm._sanitize_for_json(_actions),
		"phase_events": _phase_events,
		"ai_window_decisions": _window_decisions,
		"snapshots": snaps_out,
		"final_state_hash": final_hash,
		"final_extended_state_hash": _ext_hash(final_canon),
		"final_state_diffs": final_diffs,
		"final_snapshot": nm._sanitize_for_json(_with_secondary_rng(final_raw)),
		"records_phase_completions": true,
		"secondary_rng_in_snapshots": not _secondary_rng().is_empty(),
		"unit_order": {"initial": _initial_unit_order, "final": final_unit_order},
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

# ------------------------------------------------- v2: decisions, diffs, hashes

func _on_ai_window_decision(rec: Dictionary) -> void:
	if _done:
		return
	var gs = _gs()
	_window_decisions.append({
		"seq": _window_decisions.size(),
		# The decision happened while the action that will be recorded at this
		# index was being processed (or, if a phase event comes first, during
		# that transition): see phase_events_before.
		"next_action_index": _actions.size(),
		"phase_events_before": _phase_events.size(),
		"battle_round": int(gs.get_battle_round()),
		"phase": int(gs.get_current_phase()),
		"active_player": int(gs.get_active_player()),
		"rng_test_counter": _rng_counter(),
		"player": int(rec.get("player", 0)),
		"window_id": str(rec.get("window_id", "")),
		"phase_type": int(rec.get("phase_type", -1)),
		"offers": _canon(rec.get("offers", [])),
		"ctx": _canon(rec.get("ctx", {})),
		"decision": _canon(rec.get("decision", {})),
	})
	print("[ParityExport] AI window decision #%d P%d %s -> %s" % [_window_decisions.size() - 1, int(rec.get("player", 0)),
		str(rec.get("window_id", "")), str(rec.get("decision", {}).get("stratagem_id", "decline")) if rec.get("decision", {}).get("use", false) else "decline"])

func _controllers() -> Dictionary:
	var out := {}
	var ai = root.get_node_or_null("AIPlayer")
	for p in [1, 2]:
		out[str(p)] = "ai" if ai != null and ai.has_method("is_ai_player") and ai.is_ai_player(p) else "human"
	return out

# Canonical JSON form used for diffs and the extended hash: Vector2 etc. as in
# NetworkManager._sanitize_for_json, StringName/NodePath as strings, packed
# arrays as arrays, and every dictionary key as a string (what a JSON reader
# sees).
func _canon(v):
	match typeof(v):
		TYPE_DICTIONARY:
			var out := {}
			for k in v:
				out[str(k)] = _canon(v[k])
			return out
		TYPE_ARRAY, TYPE_PACKED_INT32_ARRAY, TYPE_PACKED_INT64_ARRAY, TYPE_PACKED_FLOAT32_ARRAY, \
				TYPE_PACKED_FLOAT64_ARRAY, TYPE_PACKED_STRING_ARRAY:
			var out: Array = []
			for item in v:
				out.append(_canon(item))
			return out
		TYPE_VECTOR2:
			return {"x": v.x, "y": v.y}
		TYPE_VECTOR3:
			return {"x": v.x, "y": v.y, "z": v.z}
		TYPE_COLOR:
			return {"r": v.r, "g": v.g, "b": v.b, "a": v.a}
		TYPE_PACKED_VECTOR2_ARRAY:
			var out: Array = []
			for vec in v:
				out.append({"x": vec.x, "y": vec.y})
			return out
		TYPE_STRING_NAME, TYPE_NODE_PATH:
			return str(v)
		_:
			return v

# Extended hash (second hash, parity-oracles §3.3): EXT_HASH_KEYS of the
# canonical snapshot, wall-clock `timestamp` keys under
# stratagem_manager.usage_history removed, then the same steps 3-5 as
# compute_state_hash (canonicalize numbers, JSON.stringify, String.hash).
func _ext_hash(canon: Dictionary) -> int:
	var view := {}
	for k in EXT_HASH_KEYS:
		if canon.has(k):
			view[k] = canon[k]
	if view.has("stratagem_manager") and view.stratagem_manager is Dictionary and view.stratagem_manager.has("usage_history"):
		var sm: Dictionary = view.stratagem_manager.duplicate()
		sm["usage_history"] = _strip_timestamps(sm.usage_history)
		view["stratagem_manager"] = sm
	return JSON.stringify(_nm()._canonicalize_numbers(view)).hash()

func _strip_timestamps(v):
	if v is Dictionary:
		var out := {}
		for k in v:
			if str(k) == "timestamp":
				continue
			out[k] = _strip_timestamps(v[k])
		return out
	if v is Array:
		var out: Array = []
		for item in v:
			out.append(_strip_timestamps(item))
		return out
	return v

func _ext_hash_spec() -> String:
	return "extended_state_hash covers what state_hash does not. 1) c = canonical snapshot: GameState.create_snapshot(false) with Vector2/Vector3/Color/PackedVector2Array " \
		+ "sanitized as in hash_spec step 2, StringName/NodePath as strings, packed arrays as arrays, EVERY dictionary key converted to its string form. " \
		+ "2) view = {k: c[k] for k in %s if k in c}. 3) remove every key named \"timestamp\" at any depth under view.stratagem_manager.usage_history (wall clock). " % [str(EXT_HASH_KEYS)] \
		+ "4) then hash_spec steps 3-5 unchanged: canonicalize numbers, JSON.stringify (sorted keys, Godot float text), String.hash() (djb2 over UTF-32, uint32). " \
		+ "A bundle's snapshots are already in canonical form except that keys are strings only after JSON parsing, so a reader computes it from any snapshot."

func _diff_spec() -> String:
	return "Diffs use GameState.apply_state_changes semantics on the canonical snapshot (string keys): {op:set,path,value} walks dot-separated path parts " \
		+ "(dictionary key first, even when the part looks like an int, creating {} for a missing key; an int part indexes an array), then sets the last part; " \
		+ "{op:add,path,value} appends to the array at path; {op:remove,path,index} removes array[index]; {op:remove,path} erases the last key " \
		+ "(add/remove walk an int-looking part as an ARRAY index only). Unapplicable diffs are dropped silently. " \
		+ "actions[i].action._replay_diffs are the phase's own diffs (raw paths); actions[i].unrecorded_diffs, phase_events[j].state_diffs and final_state_diffs are generated by the exporter " \
		+ "(set/remove only; never through a key containing '.', and a remove never walks an int-looking dictionary key — the parent is set whole instead). " \
		+ "Diff-only replay: s = initial_snapshot; for each event in order (phase events after action after_action_index, phase events with after_action_index -1 before action 0): " \
		+ "an action applies _replay_diffs then unrecorded_diffs, a phase event applies state_diffs; at the end apply final_state_diffs to get final_snapshot. " \
		+ "After every step s equals the exporter's canonical snapshot (checked by the exporter: stats.diff_selfcheck_failures)."

func _seg_ok(k: String) -> bool:
	return k != "" and not ("." in k)

func _join(path: String, k: String) -> String:
	return k if path == "" else path + "." + k

# Diff a -> b (both canonical). rm_ok: a `remove` at this level would be
# applied (no int-looking dictionary key above it).
func _diff(a, b, path: String, out: Array, rm_ok: bool = true) -> void:
	var ta := typeof(a)
	var tb := typeof(b)
	if ta == TYPE_DICTIONARY and tb == TYPE_DICTIONARY:
		var whole := false
		for k in b:
			if not _seg_ok(k):
				whole = true
		for k in a:
			if not _seg_ok(k) or (not b.has(k) and not rm_ok):
				whole = true
		if whole:
			if path == "":
				push_error("[ParityExport] cannot diff the root dictionary key set")
			elif not _same(a, b):
				out.append({"op": "set", "path": path, "value": b.duplicate(true)})
			return
		for k in a:
			if not b.has(k):
				out.append({"op": "remove", "path": _join(path, k)})
		for k in b:
			if not a.has(k):
				out.append({"op": "set", "path": _join(path, k), "value": _dup(b[k])})
			else:
				_diff(a[k], b[k], _join(path, k), out, rm_ok and not k.is_valid_int())
		return
	if ta == TYPE_ARRAY and tb == TYPE_ARRAY:
		if a.size() == b.size():
			for i in a.size():
				_diff(a[i], b[i], _join(path, str(i)), out, rm_ok)
			return
		out.append({"op": "set", "path": path, "value": b.duplicate(true)})
		return
	if not _same(a, b):
		out.append({"op": "set", "path": path, "value": _dup(b)})

func _dup(v):
	return v.duplicate(true) if (v is Dictionary or v is Array) else v

# Type-exact equality (int 1 and float 1.0 differ: the bundle text keeps them apart).
func _same(a, b) -> bool:
	if typeof(a) != typeof(b):
		return false
	if a is Dictionary or a is Array:
		return JSON.stringify(a) == JSON.stringify(b)
	return a == b

# GameState.apply_state_changes on a canonical dictionary (string keys).
func _apply_diffs(root_d: Dictionary, diffs: Array) -> void:
	for ch in diffs:
		if not (ch is Dictionary):
			continue
		var parts: PackedStringArray = str(ch.get("path", "")).split(".")
		match str(ch.get("op", "")):
			"set":
				var cur = root_d
				var ok := true
				for i in range(parts.size() - 1):
					var part: String = parts[i]
					if cur is Dictionary:
						if not cur.has(part):
							cur[part] = {}
						cur = cur[part]
					elif part.is_valid_int() and cur is Array and part.to_int() >= 0 and part.to_int() < cur.size():
						cur = cur[part.to_int()]
					else:
						ok = false
						break
				if not ok:
					continue
				var last: String = parts[-1]
				if cur is Dictionary:
					cur[last] = _dup(ch.get("value"))
				elif last.is_valid_int() and cur is Array and last.to_int() >= 0 and last.to_int() < cur.size():
					cur[last.to_int()] = _dup(ch.get("value"))
			"add":
				var cur = _walk_strict(root_d, parts, parts.size())
				if cur is Array:
					cur.append(_dup(ch.get("value")))
			"remove":
				if ch.has("index"):
					var cur = _walk_strict(root_d, parts, parts.size())
					var ix := int(ch.get("index"))
					if cur is Array and ix >= 0 and ix < cur.size():
						cur.remove_at(ix)
				else:
					var cur = _walk_strict(root_d, parts, parts.size() - 1)
					if cur is Dictionary and cur.has(parts[-1]):
						cur.erase(parts[-1])

# GameState's add/remove walk: an int-looking part is an array index only.
# Returns null when the walk fails.
func _walk_strict(cur, parts: PackedStringArray, n: int):
	for i in n:
		var part: String = parts[i]
		if part.is_valid_int():
			if cur is Array and part.to_int() >= 0 and part.to_int() < cur.size():
				cur = cur[part.to_int()]
			else:
				return null
		else:
			if cur is Dictionary and cur.has(part):
				cur = cur[part]
			else:
				return null
	return cur

func _selfcheck(base: Dictionary, ops: Array, target: Dictionary, label: String) -> void:
	if ops.is_empty():
		return
	var c: Dictionary = base.duplicate(true)
	_apply_diffs(c, ops)
	if JSON.stringify(c) != JSON.stringify(target):
		push_error("[ParityExport] diff self-check failed at %s" % label)
		if _diff_selfcheck_failures.size() < 20:
			_diff_selfcheck_failures.append(label)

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
