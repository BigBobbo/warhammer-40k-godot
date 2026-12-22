extends SceneTree

# Parity oracle for the charge + fight slice of web/packages/ai (session AI2):
# AIDecisionMaker._decide_charge / _decide_fight (via decide()) and the
# reactive charge / fight evaluators AIPlayer calls from phase signals
# (evaluate_command_reroll_charge, evaluate_counter_offensive,
# evaluate_epic_challenge, evaluate_fire_overwatch), on the exact states of the
# committed replay bundles (web/packages/engine/test/fixtures/replay/*.json.gz).
#
# Why a re-run is needed: decide() takes PhaseManager.get_available_actions(),
# which depends on phase-INSTANCE state (ChargePhase pending charges / rolls /
# reactive windows, FightPhase sequencer_11e and pile-in / consolidate steps)
# that the bundles do not record. So every stretch the game spent in CHARGE (9)
# or FIGHT (10) is re-run through the real phase instance, as the recorded
# AI-vs-AI game ran it (both seats AI, so stratagem windows are answered by the
# AI synchronously; AIPlayer's own loop and signal hooks are switched off):
#   * entry: "natural" when the live instance of the previous stretch made the
#     transition itself and hit the recorded phase-event hash point (state hash,
#     extended hash, RNG counter: Charge -> Fight); else "forced": the bundle
#     state just BEFORE the phase event is loaded (GameState.load_from_snapshot),
#     the test-seed RNG counter set, an instance of the outgoing phase created
#     (not entered) and PhaseManager._on_phase_completed() run (its exit_phase,
#     phase-end hooks, transition). A mismatch at the event's hash point is
#     entry_drift (the bundle's post-event state is then loaded).
#   * per recorded action (the exporter awaits a frame between actions so
#     call_deferred work runs as in the game): record the acting player
#     (AIPlayer._evaluate_and_act rules), the available actions, the AI statics
#     (memory_before), then AIPlayer's evaluation: decide(), phase validation and
#     AIPlayer's failure fallbacks / re-evaluations (attempts, routed) — or, for
#     a reactive response, the evaluator the AIPlayer signal handler ran while
#     the previous action executed (reactive). Then the recorded action is
#     executed through the phase; the hash point at phase_action_taken is
#     compared with the bundle (drift; on a mismatch the bundle's post-action
#     state is loaded).
#   * a stretch whose phase the bundle leaves while the live phase is still in
#     it: Godot's AI made decisions the bundle did not record (the phase
#     completed inside the action, so its action_taken never reached
#     PhaseManager — END_CHARGE, APPLY_HEROIC_INTERVENTION_MOVE, the last
#     CONSOLIDATE ...): they are run (AIPlayer loop) and exported with
#     unrecorded_after_action.
# AI memory outside CHARGE / FIGHT is emulated, not re-run (movement / shooting
# deciders are not called): the per-decide static resets of decide()'s preamble
# (AIDecisionMaker.gd:3289-3425) for every recorded AI action, the army
# archetype cache (first decide per player), the plan auto-match (first decide
# per player), the multi-phase plan + awareness fallback at the first
# movement-begin decision of each player-turn (_select_movement_action
# :6903-6940) and the command-phase awareness build (:6615-6637) when a
# command decision got that far (REPLACE_SECONDARY_MISSION).
#
# Output (gzip -9 -n into web/packages/ai/test/fixtures/godot-ai-charge-fight.json.gz):
#   {format, version, git_commit, notes, totals, bundles: [{file, seed, plans,
#    phase_plans: [{index, player, round, plan}], stretches: [{phase, entry,
#    entry_drift, ...}], window_log, stats, decisions: [{index | null
#    (+ unrecorded_after_action), phase, active_player, acting_player,
#    recorded: {type, actor_unit_id, player}, available, memory_before,
#    godot_decision | null, attempts?, first_valid?, routed, matches_recorded,
#    routed_matches_recorded, reactive?: {fn, args, result, decision},
#    probe_decision?, pre_state_paths?, drift, drift_why?, drift_paths?}]}]}
#   (see NOTES below for the field semantics).
# States are NOT dumped: the TS test rebuilds them from the same bundle
# (initial snapshot + _replay_diffs + unrecorded_diffs + phase-event state_diffs).
# Bundle floats are restored to the exact doubles the bundle printed
# (_FloatFix: Godot's JSON parser is not correctly rounded), so Godot decides on
# the same numbers a correct parser (JS) reads.
#
# Usage (repo root; refuses a dirty 40k/ tree unless --allow-dirty):
#   export PATH="$HOME/bin:$PATH"
#   godot --headless --path 40k -s tools/parity/export_ai_charge_fight_goldens.gd -- \
#       --bundles=$PWD/web/packages/engine/test/fixtures/replay --only=cf_ \
#       --out=/abs/godot-ai-charge-fight.json [--allow-dirty]
#   gzip -9 -n -c /abs/godot-ai-charge-fight.json > web/packages/ai/test/fixtures/godot-ai-charge-fight.json.gz
#
# Pure tooling: changes no game behaviour, writes nothing into res://.

const Lib := preload("res://tools/parity/data_goldens_lib.gd")
const FORMAT := "w40k-ai-charge-fight-goldens"
const FORMAT_VERSION := 1
const CHARGE := 9
const FIGHT := 10
const MOVEMENT := 7
const COMMAND := 6
const SHOOTING := 8
const MOVE_BEGIN_TYPES := ["BEGIN_NORMAL_MOVE", "BEGIN_ADVANCE", "BEGIN_FALL_BACK", "REMAIN_STATIONARY"]
# Action types AIPlayer submits from a phase-signal handler (no decide() call).
const REACTIVE_RESPONSES := {
	"command_reroll": ["USE_COMMAND_REROLL", "DECLINE_COMMAND_REROLL"],
	"ability_reroll": ["USE_ABILITY_REROLL", "DECLINE_ABILITY_REROLL"],
	"counter_offensive": ["USE_COUNTER_OFFENSIVE", "DECLINE_COUNTER_OFFENSIVE"],
	"epic_challenge": ["USE_EPIC_CHALLENGE", "DECLINE_EPIC_CHALLENGE"],
	"fire_overwatch": ["USE_FIRE_OVERWATCH", "DECLINE_FIRE_OVERWATCH"],
}
const REACTIVE_TYPES := ["USE_COMMAND_REROLL", "DECLINE_COMMAND_REROLL", "USE_ABILITY_REROLL", "DECLINE_ABILITY_REROLL",
	"USE_COUNTER_OFFENSIVE", "DECLINE_COUNTER_OFFENSIVE", "USE_EPIC_CHALLENGE", "DECLINE_EPIC_CHALLENGE",
	"USE_FIRE_OVERWATCH", "DECLINE_FIRE_OVERWATCH", "USE_RAPID_INGRESS", "DECLINE_RAPID_INGRESS",
	"USE_REACTIVE_STRATAGEM", "DECLINE_REACTIVE_STRATAGEM"]
# Keys ignored when comparing a decision with the recorded action.
const CMP_IGNORE := ["timestamp", "_log_text", "_replay_diffs"]
# decide() output keys dropped from the golden (telemetry, large).
const DECISION_STRIP := ["_ai_thinking_steps", "_ai_decision_records", "_ai_thinking_context"]
const EXT_HASH_KEYS := ["board", "mission_manager", "secondary_missions", "stratagem_manager", "faction_ability_manager", "unit_ability_manager"]

var _out := ""
var _bundles_dir := ""
var _allow_dirty := false
var _only := ""
var _max_stretches := 0
var _frames := 0
var _done := false

var AIDM
var RS  # RulesEngine.RNGService (static test-seed counter)
var gs
var pm
var nm
var ai

# per-bundle run state
var _R: Dictionary = {}          # recorded canonical state at the current step
var _taken: Dictionary = {}      # hash point captured at phase_action_taken
var _changed: Array = []         # phase_changed hash points since the last check
var _window_log: Array = []      # AI window decisions captured in the run
var _pending_reactive: Dictionary = {}
var _reactive_log: Array = []
var _active := false             # inside a CHARGE / FIGHT stretch
var _cur_index := -1
var _connected_instance = null

func _initialize() -> void:
	for a in OS.get_cmdline_user_args():
		var s := str(a)
		if s.begins_with("--out="):
			_out = s.split("=", true, 1)[1]
		elif s.begins_with("--bundles="):
			_bundles_dir = s.split("=", true, 1)[1]
		elif s == "--allow-dirty":
			_allow_dirty = true
		elif s.begins_with("--only="):
			_only = s.split("=", true, 1)[1]
		elif s.begins_with("--max-stretches="):
			_max_stretches = int(s.split("=", true, 1)[1])
	if _out == "":
		_out = ProjectSettings.globalize_path("user://parity/godot-ai-charge-fight.json")

func _process(_delta: float) -> bool:
	if _done:
		return false
	_frames += 1
	if _frames < 3:
		return false
	_done = true
	_main()
	return false

## Runs as a coroutine: the exporter awaits a frame after every executed action
## so call_deferred work (kill tracking, ...) runs between actions exactly as in
## the recorded game, where the AI acts at most once per frame.
func _main() -> void:
	var code: int = await _run()
	quit(code)

func _run() -> int:
	if Lib.is_dirty() and not _allow_dirty:
		push_error("[AiChargeFight] 40k/ has tracked changes: commit first or pass --allow-dirty")
		return 3
	if _bundles_dir == "":
		push_error("[AiChargeFight] --bundles=<dir of replay bundles> is required")
		return 2
	GameConstants.edition = 11
	AIDM = load("res://scripts/AIDecisionMaker.gd")
	RS = load("res://autoloads/RulesEngine.gd").RNGService
	gs = root.get_node("GameState")
	pm = root.get_node("PhaseManager")
	nm = root.get_node("NetworkManager")
	ai = root.get_node("AIPlayer")
	pm.phase_action_taken.connect(_on_action_taken)
	pm.phase_changed.connect(_on_phase_changed)
	if pm.has_signal("ai_window_decision"):
		pm.ai_window_decision.connect(_on_ai_window_decision)
	var t0 := Time.get_ticks_msec()

	var files: Array = []
	var d := DirAccess.open(_bundles_dir)
	if d == null:
		push_error("[AiChargeFight] cannot open %s" % _bundles_dir)
		return 2
	for f in d.get_files():
		if str(f).ends_with(".json.gz") and (_only == "" or str(f).begins_with(_only)):
			files.append(str(f))
	files.sort()

	var out_bundles: Array = []
	var totals := {}
	for f in files:
		var b = _read_gz_json(_bundles_dir.path_join(f))
		if not (b is Dictionary):
			push_error("[AiChargeFight] cannot read %s" % f)
			return 2
		var tb := Time.get_ticks_msec()
		var res: Dictionary = await _run_bundle(f, b)
		out_bundles.append(res)  # (no wall-clock field: the golden is byte-deterministic)
		for k in res.stats:
			totals[k] = int(totals.get(k, 0)) + int(res.stats[k])
		print("[AiChargeFight] %s: %s (%d ms)" % [f, JSON.stringify(res.stats), Time.get_ticks_msec() - tb])

	var doc := {
		"format": FORMAT,
		"version": FORMAT_VERSION,
		"generated_by": "40k/tools/parity/export_ai_charge_fight_goldens.gd",
		"godot_version": Engine.get_version_info().get("string", ""),
		"git_commit": Lib.git_commit(),
		"edition": 11,
		"notes": NOTES,
		"totals": totals,
		"bundles": out_bundles,
	}
	var text := Lib.to_json(doc)
	if not Lib.write_text(_out, text):
		return 2
	print("[AiChargeFight] wrote %s (%d bytes) totals=%s in %d ms" % [_out, text.length(), JSON.stringify(totals), Time.get_ticks_msec() - t0])
	return 0

const NOTES := "Per CHARGE / FIGHT action of each bundle (decisions[].index = action index): the inputs Godot's AI had (available = PhaseManager.get_available_actions() of the live phase instance, acting_player as AIPlayer._evaluate_and_act computes it, memory_before = AIDecisionMaker statics before the call) and Godot's output on the bundle's state. godot_decision = AIDecisionMaker.decide() (null for a reactive response: then reactive = the evaluator AIPlayer ran from the phase signal while the previous action executed, and probe_decision = decide() with every AI static restored afterwards). attempts = AIPlayer's loop when a decision fails phase validation (its fallbacks: empty PILE_IN / CONSOLIDATE, SKIP_UNIT, SKIP_CHARGE, re-evaluation = another decide()); routed = what AIPlayer would route. matches_recorded compares godot_decision (routed_matches_recorded: routed) with the recorded action on every key but timestamp / _log_text / _replay_diffs / _ai_*. pre_state_paths: where the live state at decision time differs from the bundle state rebuilt to the previous hash point (writes Godot makes after a hash point, e.g. call_deferred kill tracking; the bundle carries them in this action's unrecorded_diffs). drift: the recorded action executed through Godot's phase did not reproduce the recorded hash / extended hash / RNG counter; the recorded post-action state was then loaded. Entries with unrecorded_after_action (index null) are decisions Godot made that the bundle did not record (e.g. an APPLY_HEROIC_INTERVENTION_MOVE that ended the Charge phase): their state is the bundle state after that action. States are not dumped (rebuild them from the bundle, units in its sorted key order; bundle floats were restored exactly after Godot's JSON parse, which is off by an ulp for some 17-digit decimals). Vector2 values are {x, y}; floats are written losslessly (a float always has a '.', an int never)."

# ------------------------------------------------------------------ bundle

func _configure_ai(b: Dictionary) -> void:
	# As AIBenchmarkRunner: both seats AI (stratagem windows are answered
	# synchronously by the AI), caches reset, seeded. AIPlayer itself must not
	# act: its PhaseManager / phase-signal hooks are severed and _process off.
	ai.configure({1: "AI", 2: "AI"})
	if pm.phase_changed.is_connected(ai._on_phase_changed):
		pm.phase_changed.disconnect(ai._on_phase_changed)
	if pm.phase_action_taken.is_connected(ai._on_phase_action_taken):
		pm.phase_action_taken.disconnect(ai._on_phase_action_taken)
	ai._disconnect_phase_stratagem_signals()
	ai._needs_evaluation = false
	ai.set_process(false)
	AIDM.reset_caches()
	AIDM.reset_army_archetype_cache()
	AIDM.clear_all_profiles()
	AIDM.load_config_overrides()
	var sd: Dictionary = b.get("seed", {})
	AIDM.set_ai_seed(int(sd.get("ai_seed", sd.get("bench_seed", 0))))
	RS.test_mode_seed = int(sd.get("rules_engine_test_mode_seed", -1))
	RS._test_seed_counter = int(sd.get("initial_rng_test_counter", 0))
	var smm = root.get_node_or_null("SecondaryMissionManager")
	if smm != null and smm.has_method("set_test_seed") and sd.has("secondary_deck_seed"):
		smm.set_test_seed(int(sd.secondary_deck_seed))
	pm.game_ended = false
	_pile_in_retry_units = []
	_sf_retry = 0
	_window_log = []
	_reactive_log = []
	_pending_reactive = {}

func _run_bundle(f: String, b: Dictionary) -> Dictionary:
	_configure_ai(b)
	_detach_phase()
	var actions: Array = b.get("actions", [])
	var events: Array = b.get("phase_events", [])
	var events_after := {}
	for j in events.size():
		var k := int(events[j].after_action_index)
		if not events_after.has(k):
			events_after[k] = []
		events_after[k].append(j)
	# AI window decisions taken WHILE action k ran (not during a phase
	# transition before it: phase_events_before = the events before action k).
	var events_before := {}
	var n_ev := 0
	for k in range(-1, actions.size()):
		events_before[k + 1] = n_ev + (events_after.get(k, []) as Array).size()
		n_ev = int(events_before[k + 1])
	var wins_by_action := {}
	for w in b.get("ai_window_decisions", []):
		var k := int(w.get("next_action_index", -1))
		if int(w.get("phase_events_before", -1)) != int(events_before.get(k, -2)):
			continue
		if not wins_by_action.has(k):
			wins_by_action[k] = []
		wins_by_action[k].append(w)

	_R = (b.initial_snapshot as Dictionary).duplicate(true)
	var prev := {"hash": int(b.get("initial_state_hash", 0)), "ext": int(b.get("initial_extended_state_hash", 0)),
		"counter": int(b.get("seed", {}).get("initial_rng_test_counter", 0))}

	var decisions: Array = []
	var phase_plans: Array = []
	var stretches: Array = []
	var stats := {"decisions": 0, "decide_calls": 0, "matches": 0, "routed_matches": 0, "drift": 0, "reactive": 0,
		"invalid_first_decisions": 0, "unrecorded_decisions": 0, "pre_state_differs": 0,
		"forced_entries": 0, "natural_entries": 0, "entry_drift": 0, "exec_failed": 0, "window_mismatch": 0,
		"acting_mismatch": 0, "recorded_state_hash_mismatch": 0, "rng_draws_in_decide": 0}
	var seen_player := {}
	var plan_built_turn := {}   # "round:player" -> true (emulated first movement-begin decision)
	var plans := {}
	var in_stretch := false
	var n_stretches := 0

	for j in events_after.get(-1, []):
		_R = _apply_canon(_R, events[j].get("state_diffs", []))
		prev = {"hash": int(events[j].state_hash), "ext": int(events[j].get("extended_state_hash", 0)), "counter": int(events[j].get("rng_test_counter", prev.counter))}

	for i in actions.size():
		var e: Dictionary = actions[i]
		var act: Dictionary = e.action
		var t := str(act.get("type", ""))
		var ph := int(e.phase)
		var player := int(act.get("player", e.get("active_player", 0)))
		var round_n := int(e.get("battle_round", 1))

		# ---- emulated AI memory for decisions outside CHARGE / FIGHT
		if not seen_player.has(player) and player > 0:
			seen_player[player] = true
			var snap0 := _load_R()
			AIDM._get_army_strategy_modifiers(snap0, player)
			var plan: Dictionary = AIDM._resolve_plan_for(player, snap0)
			plans[str(player)] = str(plan.get("name", "")) if not plan.is_empty() else null
			if AIDM._player_profiles.has(player):
				push_warning("[AiChargeFight] P%d has a profile (plan fragment): decide() preamble rules are NOT emulated outside charge/fight" % player)
		var stretch_action := in_stretch and (ph == CHARGE or ph == FIGHT)
		if not stretch_action:
			if not (t in REACTIVE_TYPES):
				_emulate_preamble(ph, round_n, player)
			if ph == MOVEMENT and t in MOVE_BEGIN_TYPES and not plan_built_turn.has("%d:%d" % [round_n, player]):
				plan_built_turn["%d:%d" % [round_n, player]] = true
				if not bool(AIDM._phase_plan_built.get(player, false)):
					var snap_m := _load_R()
					var p_plan: Dictionary = AIDM._build_phase_plan(snap_m, player)
					AIDM._phase_plan[player] = p_plan
					AIDM._phase_plan_built[player] = true
					AIDM._phase_plan_round = int(snap_m.get("meta", {}).get("battle_round", round_n))
					_emulate_movement_awareness(snap_m, player)
					phase_plans.append({"index": i, "player": player, "round": AIDM._phase_plan_round, "plan": _plain(p_plan)})
			if ph == COMMAND and t == "REPLACE_SECONDARY_MISSION":
				_emulate_command_awareness(_load_R(), player)
		var rec: Dictionary = {}
		if stretch_action:
			if pm.current_phase_instance == null or int(gs.get_current_phase()) != ph:
				push_error("[AiChargeFight] %s action %d (%s): no live phase instance for phase %d" % [f, i, t, ph])
			else:
				rec = await _decision_entry(f, i, e, prev, wins_by_action.get(i, []), stats)
				decisions.append(rec)
		# ---- recorded state after the action
		_R = _apply_canon(_R, act.get("_replay_diffs", []))
		_R = _apply_canon(_R, e.get("unrecorded_diffs", []))
		prev = {"hash": int(e.state_hash_after), "ext": int(e.get("extended_state_hash_after", 0)), "counter": int(e.rng_test_counter_after)}
		if stretch_action and _state_hash_of(_R) != int(prev.hash):
			stats.recorded_state_hash_mismatch += 1
		if not rec.is_empty():
			if bool(rec.drift):
				# The recorded post-action state, then let deferred calls run on it.
				_load_R()
				RS._test_seed_counter = int(prev.counter)
			await process_frame
		# ---- phase events after action i
		var evs: Array = events_after.get(i, [])
		for jj in evs.size():
			var j: int = evs[jj]
			var ev: Dictionary = events[j]
			var from_phase := int(_R.get("meta", {}).get("phase", -1))
			# Godot decisions the bundle did not record before a stretch phase ended.
			if in_stretch and jj == 0 and (from_phase == CHARGE or from_phase == FIGHT) and pm.current_phase_instance != null \
					and int(gs.get_current_phase()) == from_phase and int(nm.compute_state_hash()) == int(prev.hash):
				var extra: Array = await _unrecorded_tail(f, i, from_phase, stats)
				decisions.append_array(extra)
			var pre_R: Dictionary = _R.duplicate(true)
			var pre_counter := int(prev.counter)
			_R = _apply_canon(_R, ev.get("state_diffs", []))
			prev = {"hash": int(ev.state_hash), "ext": int(ev.get("extended_state_hash", 0)), "counter": int(ev.get("rng_test_counter", prev.counter))}
			var to := int(ev.phase)
			# Enter only stretches with actions (the next action is in `to`, no event after this one).
			var has_actions: bool = i + 1 < actions.size() and int(actions[i + 1].phase) == to and jj == evs.size() - 1
			in_stretch = false
			if (to == CHARGE or to == FIGHT) and has_actions:
				n_stretches += 1
				if _max_stretches > 0 and n_stretches > _max_stretches:
					continue
				var info: Dictionary = await _enter(f, i, j, ev, pre_R, pre_counter, stats)
				stretches.append(info)
				in_stretch = not info.has("entry_error")
		_active = false

	stats["stretches"] = stretches.size()
	stats["phase_plans"] = phase_plans.size()
	_detach_phase()
	return {"file": f, "seed": b.get("seed", {}), "plans": plans, "phase_plans": phase_plans, "stretches": stretches,
		"decisions": decisions, "window_log": _window_log.duplicate(true), "stats": stats}

## Enter phase `ev.phase` for a stretch (natural when Godot's own transition matched).
func _enter(f: String, i: int, j: int, ev: Dictionary, pre_R: Dictionary, pre_counter: int, stats: Dictionary) -> Dictionary:
	var to := int(ev.phase)
	var want := int(ev.state_hash)
	var info := {"phase": to, "after_action_index": i, "event": j, "battle_round": int(ev.get("battle_round", 0)),
		"active_player": int(ev.get("active_player", 0))}
	var natural := false
	if pm.current_phase_instance != null and int(gs.get_current_phase()) == to:
		for c in _changed:
			if int(c.phase) == to and int(c.hash) == want and int(c.ext) == int(ev.get("extended_state_hash", c.ext)) \
					and int(c.counter) == int(ev.get("rng_test_counter", -1)):
				natural = true
	_changed = []
	if natural:
		stats.natural_entries += 1
		info["entry"] = "natural"
		info["entry_drift"] = false
		_connect_phase_signals()
		return info
	stats.forced_entries += 1
	_detach_phase()
	_load_state(pre_R)
	RS._test_seed_counter = pre_counter
	_changed = []
	# The outgoing phase completes as in the game (PhaseManager._on_phase_completed:
	# its exit_phase, phase-end hooks, advance_to_next_phase). Its instance is
	# created WITHOUT enter_phase (that would re-run the phase's start rules on
	# its end state), so instance-local state an exit reads is at its defaults.
	var from := int(pre_R.get("meta", {}).get("phase", -1))
	if pm.phase_classes.has(from) and from != to:
		var out_inst = Node.new()
		out_inst.set_script(pm.phase_classes[from])
		# Its member initialisers may draw a test seed (ShootingPhase._rng =
		# RulesEngine.make_rng()): that draw happened when the game created it.
		RS._test_seed_counter = pre_counter
		pm.add_child(out_inst)
		pm.current_phase_instance = out_inst
		out_inst.phase_completed.connect(pm._on_phase_completed)
		out_inst.action_taken.connect(pm._on_phase_action_taken)
		pm._on_phase_completed()
		info["entry_via"] = "phase_completed from %d" % from
	else:
		pm.transition_to_phase(to)
		info["entry_via"] = "transition_to_phase"
	var got := int(nm.compute_state_hash())
	var got_ext := _ext_hash(_canon(gs.create_snapshot(false)))
	var drift := got != want or got_ext != int(ev.get("extended_state_hash", got_ext)) \
		or int(RS._test_seed_counter) != int(ev.get("rng_test_counter", RS._test_seed_counter))
	info["entry"] = "forced"
	info["entry_drift"] = drift
	if int(gs.get_current_phase()) != to or pm.current_phase_instance == null:
		push_error("[AiChargeFight] %s: forced entry into phase %d left the game in phase %d" % [f, to, int(gs.get_current_phase())])
		info["entry_error"] = "phase %d after transition" % int(gs.get_current_phase())
	if drift:
		stats.entry_drift += 1
		info["entry_diff_paths"] = _diff_paths(_canon(gs.create_snapshot(false)), _R)
		info["entry_rng"] = [int(RS._test_seed_counter), int(ev.get("rng_test_counter", -1))]
		print("[AiChargeFight] %s: entry drift into phase %d after action %d: rng %s %s" % [f, to, i, str(info.entry_rng), str(info.entry_diff_paths)])
		_load_R()
		RS._test_seed_counter = int(ev.get("rng_test_counter", RS._test_seed_counter))
	_connect_phase_signals()
	await process_frame
	return info

func _decision_entry(f: String, i: int, e: Dictionary, prev: Dictionary, wins: Array, stats: Dictionary) -> Dictionary:
	var act: Dictionary = e.action
	var t := str(act.get("type", ""))
	var ph := int(e.phase)
	_active = true
	_cur_index = i
	var rec := {"index": i, "phase": ph, "battle_round": int(e.get("battle_round", 0)), "active_player": int(e.get("active_player", 0)),
		"recorded": {"type": t, "actor_unit_id": str(act.get("actor_unit_id", act.get("unit_id", ""))), "player": int(act.get("player", 0))}}
	# 1. the live state vs the bundle state at the previous hash point
	if int(nm.compute_state_hash()) != int(prev.hash) or _ext_hash(_canon(gs.create_snapshot(false))) != int(prev.ext):
		stats.pre_state_differs += 1
		rec["pre_state_paths"] = _diff_paths(_canon(gs.create_snapshot(false)), _R)
	if int(RS._test_seed_counter) != int(prev.counter):
		rec["pre_rng_counter"] = [int(RS._test_seed_counter), int(prev.counter)]
	# 2. inputs and Godot's decision
	var reactive := {}
	if not _pending_reactive.is_empty() and t in REACTIVE_RESPONSES.get(str(_pending_reactive.fn), []):
		reactive = _pending_reactive
	_pending_reactive = {}
	var acting := _acting_player()
	if not reactive.is_empty():
		acting = int(reactive.get("args", {}).get("player", acting))
	rec["acting_player"] = acting
	if acting != int(act.get("player", acting)):
		stats.acting_mismatch += 1
	var available: Array = pm.get_available_actions()
	rec["available"] = _plain(available.duplicate(true))
	rec["memory_before"] = _memory()
	var c0 := int(RS._test_seed_counter)
	var routed = null
	if reactive.is_empty():
		var turn := _ai_turn(ph, acting, available, stats)
		rec["godot_decision"] = _plain(turn.first)
		if turn.attempts.size() > 1:
			rec["attempts"] = _plain(turn.attempts)
		routed = turn.routed
		if not bool(turn.first_valid):
			stats.invalid_first_decisions += 1
			rec["first_valid"] = false
		rec["matches_recorded"] = _same_action(turn.first, act)
	else:
		stats.reactive += 1
		rec["godot_decision"] = null
		rec["reactive"] = _plain(reactive)
		routed = reactive.get("decision", {})
		rec["probe_decision"] = _plain(_probe_decide(ph, available, acting))
		rec["matches_recorded"] = _same_action(routed, act)
	rec["decide_rng_draws"] = int(RS._test_seed_counter) - c0
	if int(rec.decide_rng_draws) != 0:
		stats.rng_draws_in_decide += 1
	rec["routed"] = _plain(routed)
	rec["routed_matches_recorded"] = routed is Dictionary and _same_action(routed, act)
	if rec.matches_recorded:
		stats.matches += 1
	if rec.routed_matches_recorded:
		stats.routed_matches += 1
	stats.decisions += 1
	# 3. execute the recorded action: AIPlayer's own (typed) action when it is
	# the recorded one; else the recorded action with Vector2 restored as the
	# web relay does (NetworkManager._desanitize_from_json: bundles hold {x, y}).
	var run_act: Dictionary
	if rec.routed_matches_recorded:
		run_act = (routed as Dictionary).duplicate(true)
		if act.has("timestamp"):
			run_act["timestamp"] = act.timestamp
	else:
		run_act = nm._desanitize_from_json(act.duplicate(true))
	for k in ["_replay_diffs", "_log_text", "_log_metadata"]:
		run_act.erase(k)
	rec["executed"] = "routed" if rec.routed_matches_recorded else "recorded"
	_taken = {}
	var w_mark := _window_log.size()
	var res: Dictionary = pm.current_phase_instance.execute_action(run_act)
	if res.get("success", false):
		_sf_retry = 0
	var drift := false
	if not res.get("success", false):
		stats.exec_failed += 1
		rec["exec_error"] = str(res.get("error", res.get("errors", "?")))
		drift = true
	elif _taken.is_empty():
		rec["exec_error"] = "no phase_action_taken"
		drift = true
	else:
		var why: Array = []
		if int(_taken.hash) != int(e.state_hash_after):
			why.append("hash")
		if int(_taken.ext) != int(e.get("extended_state_hash_after", _taken.ext)):
			why.append("extended_hash")
		if int(_taken.counter) != int(e.rng_test_counter_after):
			why.append("rng %d != %d" % [int(_taken.counter), int(e.rng_test_counter_after)])
		if not why.is_empty():
			drift = true
			rec["drift_why"] = why
	# windows answered during the action vs the recorded ones
	var got_w: Array = _window_log.slice(w_mark)
	if got_w.size() != wins.size():
		stats.window_mismatch += 1
		rec["window_mismatch"] = {"got": got_w.size(), "recorded": wins.size()}
	else:
		for wi in wins.size():
			if not _same_window(got_w[wi], wins[wi]):
				stats.window_mismatch += 1
				rec["window_mismatch"] = {"seq": wins[wi].get("seq", wi)}
	rec["drift"] = drift
	if drift:
		stats.drift += 1
		if _taken.has("canon"):
			rec["drift_paths"] = _diff_paths(_taken.canon, _apply_canon(_apply_canon(_R.duplicate(true), act.get("_replay_diffs", [])), e.get("unrecorded_diffs", [])))
		print("[AiChargeFight] %s action %d %s drift: %s %s" % [f, i, t, str(rec.get("drift_why", rec.get("exec_error", ""))), str(rec.get("drift_paths", []))])
	_active = false
	return rec

## Decisions Godot's AI made after action i that the bundle did not record
## (the phase completed inside the action, so its action_taken never reached
## PhaseManager): run AIPlayer's loop on the live phase until it leaves `phase`.
func _unrecorded_tail(f: String, i: int, phase: int, stats: Dictionary) -> Array:
	var out: Array = []
	for n in 4:
		if pm.current_phase_instance == null or int(gs.get_current_phase()) != phase or _phase_done:
			break
		var available: Array = pm.get_available_actions()
		if available.is_empty():
			break
		_active = true
		_cur_index = i
		var acting := _acting_player()
		var rec := {"index": null, "unrecorded_after_action": i, "phase": phase, "acting_player": acting,
			"active_player": int(gs.get_active_player()), "available": _plain(available.duplicate(true)), "memory_before": _memory()}
		var turn := _ai_turn(phase, acting, available, stats)
		rec["godot_decision"] = _plain(turn.first)
		if turn.attempts.size() > 1:
			rec["attempts"] = _plain(turn.attempts)
		rec["routed"] = _plain(turn.routed)
		var routed = turn.routed
		stats.unrecorded_decisions += 1
		if not (routed is Dictionary) or (routed as Dictionary).is_empty():
			rec["executed"] = "none"
			out.append(rec)
			_active = false
			break
		_changed = []
		var res: Dictionary = pm.current_phase_instance.execute_action((routed as Dictionary).duplicate(true))
		rec["executed"] = "routed"
		rec["exec_success"] = bool(res.get("success", false))
		print("[AiChargeFight] %s: unrecorded decision after action %d: %s (%s)" % [f, i, str(routed.get("type", "")), "ok" if rec.exec_success else str(res.get("error", ""))])
		out.append(rec)
		_active = false
		await process_frame
		if not rec.exec_success:
			break
	return out

var _pile_in_retry_units: Array = []
var _sf_retry := 0
var _phase_done := false

## AIPlayer._execute_next_action for one evaluation chain: decide(), phase
## validation, and AIPlayer's failure handling (lines ~2420-2600) — a fallback
## action, or another evaluation (= another decide()) — until an action passes
## validation (max 4 decide() calls). Returns {first, first_valid, attempts, routed}.
func _ai_turn(ph: int, acting: int, available: Array, stats: Dictionary) -> Dictionary:
	var attempts: Array = []
	var first = null
	var first_valid := false
	var routed = null
	var avail: Array = available
	for n in 4:
		if n > 0:
			avail = pm.get_available_actions()
		var dec: Dictionary = AIDM.decide(ph, gs.create_snapshot(false), avail, acting).duplicate(true)
		stats.decide_calls += 1
		for k in DECISION_STRIP:
			dec.erase(k)
		if dec.is_empty():
			# SOAK-2: an empty decision with a DECLINE_ / CANCEL_ on offer declines it.
			for fa in avail:
				var ft := str(fa.get("type", ""))
				if ft.begins_with("DECLINE_") or ft.begins_with("CANCEL_"):
					dec = {"type": ft, "_ai_description": "AI declines unhandled window (%s)" % ft}
					if fa.has("actor_unit_id"):
						dec["actor_unit_id"] = fa["actor_unit_id"]
					if fa.has("unit_id"):
						dec["unit_id"] = fa["unit_id"]
					break
		if n == 0:
			first = dec.duplicate(true)
		if dec.is_empty():
			attempts.append({"decision": {}, "valid": false})
			break
		dec["player"] = acting
		if dec.has("_ai_player_override"):
			dec["player"] = int(dec["_ai_player_override"])
		if n == 0:
			first = dec.duplicate(true)
		var v := _validate(dec)
		attempts.append({"decision": dec.duplicate(true), "valid": bool(v.valid), "errors": v.get("errors", [])})
		if n == 0:
			first_valid = bool(v.valid)
		if bool(v.valid):
			routed = dec
			break
		var fb = _fallback(dec, acting)
		if fb is Dictionary:
			var vf := _validate(fb)
			attempts.append({"fallback": fb.duplicate(true), "valid": bool(vf.valid), "errors": vf.get("errors", [])})
			if bool(vf.valid):
				routed = fb
				break
	return {"first": first if first != null else {}, "first_valid": first_valid, "attempts": attempts, "routed": routed}

## BasePhase.execute_action's checks before process_action.
func _validate(a: Dictionary) -> Dictionary:
	var phase = pm.current_phase_instance
	var at := str(a.get("type", ""))
	if at in phase.WINDOW_ACTION_TYPES:
		return phase._validate_window_action(a)
	if phase.has_pending_stratagem_window() and not phase._window_exempt_action(at):
		return {"valid": false, "errors": ["stratagem window pending"]}
	return phase.validate_action(a)

## AIPlayer's handling of a failed action (autoloads/AIPlayer.gd ~2422-2600):
## the fallback it routes, or null when it only re-evaluates.
func _fallback(dec: Dictionary, player: int):
	var t := str(dec.get("type", ""))
	match t:
		"SELECT_FIGHTER":
			_sf_retry += 1
			if not ai._fight_step_over() and not ai._fight_pass_available(player):
				return null
			if not ai._fight_step_over() and _sf_retry <= 3:
				return null
			_sf_retry = 0
			return {"type": "END_FIGHT", "player": player, "_ai_description": "End fight — %s could not be selected" % str(dec.get("unit_id", ""))}
		"APPLY_CHARGE_MOVE", "APPLY_HEROIC_INTERVENTION_MOVE":
			var uid := str(dec.get("actor_unit_id", ""))
			if uid == "":
				return null
			var is_hi := t == "APPLY_HEROIC_INTERVENTION_MOVE"
			return {"type": "ABORT_HEROIC_INTERVENTION_MOVE" if is_hi else "SKIP_CHARGE", "actor_unit_id": uid, "player": player,
				"payload": {"reason": "move validation failed"} if is_hi else {}}
		"PILE_IN":
			var uid := str(dec.get("unit_id", dec.get("actor_unit_id", "")))
			if uid == "":
				return null
			if uid in _pile_in_retry_units:
				_pile_in_retry_units.erase(uid)
				return {"type": "SKIP_UNIT", "unit_id": uid, "player": player}
			_pile_in_retry_units.append(uid)
			return {"type": "PILE_IN", "unit_id": uid, "actor_unit_id": uid, "movements": {}, "player": player}
		"CONSOLIDATE":
			var uid := str(dec.get("unit_id", dec.get("actor_unit_id", "")))
			if uid == "" or (dec.get("movements", {}) as Dictionary).is_empty():
				return null
			return {"type": "CONSOLIDATE", "unit_id": uid, "actor_unit_id": uid, "movements": {}, "player": player}
		"ASSIGN_ATTACKS":
			var uid := str(dec.get("unit_id", ""))
			if uid == "":
				return null
			return {"type": "SKIP_UNIT", "unit_id": uid, "player": player}
	return null

# --------------------------------------------------------------- acting player

## AIPlayer._evaluate_and_act: the fight-phase selecting player when it differs
## from the active player, then the owner of a pending charge-phase reactive
## window (both seats are AI).
func _acting_player() -> int:
	var acting := int(gs.get_active_player())
	var fight_player := int(ai._get_fight_phase_selecting_player())
	if fight_player > 0 and fight_player != acting:
		acting = fight_player
	var reactive_player := int(ai._get_pending_reactive_window_player())
	if reactive_player > 0 and reactive_player != acting:
		acting = reactive_player
	return acting

# ------------------------------------------------------------- AI memory

func _memory() -> Dictionary:
	return _plain({
		"_phase_plan": AIDM._phase_plan.duplicate(true),
		"_phase_plan_built": AIDM._phase_plan_built.duplicate(true),
		"_phase_plan_round": AIDM._phase_plan_round,
		"_charge_coordination": AIDM._charge_coordination.duplicate(true),
		"_charge_coordination_round": AIDM._charge_coordination_round,
		"_fight_order_plan": AIDM._fight_order_plan.duplicate(true),
		"_fight_order_plan_built": AIDM._fight_order_plan_built.duplicate(true),
		"_fight_coordination": AIDM._fight_coordination.duplicate(true),
		"_fight_coordination_round": AIDM._fight_coordination_round,
		"_fight_order_scores": AIDM._fight_order_scores.duplicate(true),
		"_fight_attack_retry_count": AIDM._fight_attack_retry_count.duplicate(true),
		"_fight_order_logged": AIDM._fight_order_logged,
		"_last_unit_order": AIDM._last_unit_order.duplicate(true),
		"_current_player": AIDM._current_player,
		"_army_archetype_cache": AIDM._army_archetype_cache.duplicate(true),
		"_secondary_awareness_round": [AIDM._secondary_awareness_round_p1, AIDM._secondary_awareness_round_p2],
		"_primary_awareness_round": [AIDM._primary_awareness_round_p1, AIDM._primary_awareness_round_p2],
		"_player_plans": AIDM._player_plans.keys(),
	})

## decide()'s per-call static resets (AIDecisionMaker.gd:3290-3425) for a
## decision the exporter does not re-run. No profiles are loaded (checked).
func _emulate_preamble(phase: int, current_round: int, player: int) -> void:
	AIDM._current_player = player
	AIDM._thinking_steps.clear()
	AIDM._decision_records.clear()
	AIDM._param_reads.clear()
	if phase != SHOOTING:
		if AIDM._focus_fire_plan_built:
			AIDM._focus_fire_plan_built = false
			AIDM._focus_fire_plan.clear()
		AIDM._grenade_evaluated = false
		AIDM._focus_fire_plan_logged = false
	if phase != FIGHT:
		if not AIDM._fight_order_plan_built.is_empty():
			AIDM._fight_order_plan_built.clear()
			AIDM._fight_order_plan.clear()
		AIDM._fight_order_logged = false
		AIDM._fight_attack_retry_count.clear()
	if phase == CHARGE:
		if AIDM._charge_coordination_round != current_round:
			AIDM._charge_coordination.clear()
			AIDM._charge_coordination_round = current_round
	elif not AIDM._charge_coordination.is_empty():
		AIDM._charge_coordination.clear()
	if phase != MOVEMENT:
		AIDM._movement_plan_logged = false
		if not AIDM._turn_movement_plan.is_empty():
			AIDM._turn_movement_plan.clear()
	if AIDM._phase_plan_round != current_round:
		AIDM._phase_plan.clear()
		AIDM._phase_plan_built.clear()
		AIDM._phase_plan_round = current_round
		AIDM._movement_intents.clear()
		AIDM._movement_recorded_units.clear()
		AIDM._turn_movement_plan.clear()
	if player == 1:
		if AIDM._secondary_awareness_round_p1 != current_round:
			AIDM._secondary_awareness_p1.clear()
			AIDM._secondary_awareness_round_p1 = current_round
		if AIDM._primary_awareness_round_p1 != current_round:
			AIDM._primary_awareness_p1.clear()
	else:
		if AIDM._secondary_awareness_round_p2 != current_round:
			AIDM._secondary_awareness_p2.clear()
			AIDM._secondary_awareness_round_p2 = current_round
		if AIDM._primary_awareness_round_p2 != current_round:
			AIDM._primary_awareness_p2.clear()

## _select_movement_action:6918-6940 (awareness fallback builds).
func _emulate_movement_awareness(snapshot: Dictionary, player: int) -> void:
	var battle_round := int(snapshot.get("meta", {}).get("battle_round", 1))
	var sec: Dictionary = AIDM._secondary_awareness_p1 if player == 1 else AIDM._secondary_awareness_p2
	if sec.is_empty():
		var built = AIDM._build_secondary_awareness(snapshot, player)
		if player == 1:
			AIDM._secondary_awareness_p1 = built
			AIDM._secondary_awareness_round_p1 = battle_round
		else:
			AIDM._secondary_awareness_p2 = built
			AIDM._secondary_awareness_round_p2 = battle_round
	var pri: Dictionary = AIDM._primary_awareness_p1 if player == 1 else AIDM._primary_awareness_p2
	if pri.is_empty():
		var built_pr = AIDM._build_primary_awareness(snapshot, player)
		if player == 1:
			AIDM._primary_awareness_p1 = built_pr
			AIDM._primary_awareness_round_p1 = battle_round
		else:
			AIDM._primary_awareness_p2 = built_pr
			AIDM._primary_awareness_round_p2 = battle_round

## _decide_command:6615-6637 (reached by a REPLACE_SECONDARY_MISSION decision).
func _emulate_command_awareness(snapshot: Dictionary, player: int) -> void:
	var cmd_round := int(snapshot.get("meta", {}).get("battle_round", 1))
	var sec: Dictionary = AIDM._secondary_awareness_p1 if player == 1 else AIDM._secondary_awareness_p2
	if sec.is_empty():
		var built = AIDM._build_secondary_awareness(snapshot, player)
		if player == 1:
			AIDM._secondary_awareness_p1 = built
			AIDM._secondary_awareness_round_p1 = cmd_round
		else:
			AIDM._secondary_awareness_p2 = built
			AIDM._secondary_awareness_round_p2 = cmd_round
	var pri: Dictionary = AIDM._primary_awareness_p1 if player == 1 else AIDM._primary_awareness_p2
	var pri_round: int = AIDM._primary_awareness_round_p1 if player == 1 else AIDM._primary_awareness_round_p2
	if pri.is_empty() or pri_round != cmd_round:
		var built_primary = AIDM._build_primary_awareness(snapshot, player)
		if player == 1:
			AIDM._primary_awareness_p1 = built_primary
			AIDM._primary_awareness_round_p1 = cmd_round
		else:
			AIDM._primary_awareness_p2 = built_primary
			AIDM._primary_awareness_round_p2 = cmd_round

## decide() with every AI static, the AI RNG and the rules RNG counter restored afterwards.
func _probe_decide(ph: int, available: Array, acting: int) -> Dictionary:
	var saved: Dictionary = AIDM._snapshot_planning_state()
	var extra := {"thinking": AIDM._thinking_steps.duplicate(), "records": AIDM._decision_records.duplicate(true),
		"last_order": AIDM._last_unit_order.duplicate(true), "scores": AIDM._fight_order_scores.duplicate(true),
		"reads": AIDM._param_reads.duplicate(true)}
	var rng = AIDM._rng()
	var rng_state = rng.state
	var c0 := int(RS._test_seed_counter)
	var d: Dictionary = AIDM.decide(ph, gs.create_snapshot(false), available.duplicate(true), acting).duplicate(true)
	AIDM._restore_planning_state(saved)
	AIDM._thinking_steps = extra.thinking
	AIDM._decision_records = extra.records
	AIDM._last_unit_order = extra.last_order
	AIDM._fight_order_scores = extra.scores
	AIDM._param_reads = extra.reads
	rng.state = rng_state
	RS._test_seed_counter = c0
	for k in DECISION_STRIP:
		d.erase(k)
	return d

# ------------------------------------------------------ reactive (signals)

func _connect_phase_signals() -> void:
	var inst = pm.current_phase_instance
	if inst == null or inst == _connected_instance:
		return
	_connected_instance = inst
	var pairs := [
		["command_reroll_opportunity", _on_command_reroll],
		["ability_reroll_opportunity", _on_ability_reroll],
		["counter_offensive_opportunity", _on_counter_offensive],
		["epic_challenge_opportunity", _on_epic_challenge],
		["fire_overwatch_opportunity", _on_fire_overwatch],
		["heroic_intervention_opportunity", _on_heroic_intervention],
		["tank_shock_opportunity", _on_tank_shock],
	]
	for p in pairs:
		if inst.has_signal(p[0]) and not inst.is_connected(p[0], p[1]):
			inst.connect(p[0], p[1])
	# Only CHARGE -> FIGHT advances on its own (the next stretch may start
	# there); any other completion stops here instead of cascading into phases
	# the exporter does not run (their entries would mutate the live state).
	if inst.has_signal("phase_completed") and inst.phase_completed.is_connected(pm._on_phase_completed):
		inst.phase_completed.disconnect(pm._on_phase_completed)
		inst.phase_completed.connect(_on_phase_completed_guard)

func _on_phase_completed_guard() -> void:
	if int(gs.get_current_phase()) == CHARGE:
		pm._on_phase_completed()
	else:
		_phase_done = true
		print("[AiChargeFight] phase %d completed: not advancing (outside the exported stretch)" % int(gs.get_current_phase()))

func _set_reactive(fn: String, args: Dictionary, result, decision: Dictionary) -> void:
	if not _active:
		return
	var r := {"fn": fn, "args": args, "result": result, "decision": decision, "emitted_during_action": _cur_index}
	_pending_reactive = r
	_reactive_log.append(r)

## AIPlayer._on_command_reroll_opportunity (charge_roll branch).
func _on_command_reroll(unit_id: String, player: int, roll_context: Dictionary) -> void:
	if str(roll_context.get("free_ability_name", "")) != "":
		_set_reactive("command_reroll", {"player": player, "unit_id": unit_id, "roll_context": roll_context.duplicate(true)}, null, {})
		return
	var snapshot: Dictionary = gs.create_snapshot(false)
	var roll_type := str(roll_context.get("roll_type", ""))
	var should := false
	var args := {"player": player, "unit_id": unit_id, "roll_type": roll_type}
	var fn := "command_reroll"
	if roll_type == "charge_roll":
		var total = roll_context.get("total", 0)
		var min_distance = roll_context.get("min_distance", 99.0)
		var needed = max(0.0, min_distance - ChargeMove11e.WITHIN_TOLERANCE_INCHES)
		args["rolled"] = total
		args["required"] = int(ceil(needed))
		args["min_distance"] = min_distance
		should = AIDM.evaluate_command_reroll_charge(player, total, int(ceil(needed)), snapshot)
		args["evaluator"] = "evaluate_command_reroll_charge"
	elif roll_type == "advance_roll":
		args["rolled"] = roll_context.get("total", 0)
		should = AIDM.evaluate_command_reroll_advance(player, roll_context.get("total", 0), snapshot)
		args["evaluator"] = "evaluate_command_reroll_advance"
	elif roll_type == "battle_shock_test":
		args["rolled"] = roll_context.get("total", 0)
		args["leadership"] = roll_context.get("leadership", 6)
		should = AIDM.evaluate_command_reroll_battleshock(player, roll_context.get("total", 0), roll_context.get("leadership", 6), snapshot)
		args["evaluator"] = "evaluate_command_reroll_battleshock"
	var decision := {"type": "USE_COMMAND_REROLL" if should else "DECLINE_COMMAND_REROLL", "actor_unit_id": unit_id, "player": player}
	_set_reactive(fn, args, should, decision)

## AIPlayer._on_ability_reroll_opportunity (inline rule, no AIDecisionMaker call).
func _on_ability_reroll(unit_id: String, player: int, roll_context: Dictionary) -> void:
	var total = roll_context.get("total", 0)
	var min_distance = roll_context.get("min_distance", 99.0)
	var needed = max(0.0, min_distance - ChargeMove11e.WITHIN_TOLERANCE_INCHES)
	var should = total < int(ceil(needed))
	_set_reactive("ability_reroll", {"player": player, "unit_id": unit_id, "rolled": total, "required": int(ceil(needed))}, should,
		{"type": "USE_ABILITY_REROLL" if should else "DECLINE_ABILITY_REROLL", "actor_unit_id": unit_id, "player": player})

## AIPlayer._on_counter_offensive_opportunity.
func _on_counter_offensive(player: int, eligible_units: Array) -> void:
	var snapshot: Dictionary = gs.create_snapshot(false)
	var d: Dictionary = AIDM.evaluate_counter_offensive(player, eligible_units.duplicate(true), snapshot).duplicate(true)
	AIDM.take_thinking_steps()
	var result: Dictionary = d.duplicate(true)
	for k in DECISION_STRIP:
		result.erase(k)
	var decision := result.duplicate(true)
	decision["player"] = player
	_set_reactive("counter_offensive", {"player": player, "eligible_units": eligible_units.duplicate(true)}, result, decision)

## AIPlayer._on_epic_challenge_opportunity.
func _on_epic_challenge(unit_id: String, player: int) -> void:
	var snapshot: Dictionary = gs.create_snapshot(false)
	var d: Dictionary = AIDM.evaluate_epic_challenge(player, unit_id, snapshot).duplicate(true)
	AIDM.take_thinking_steps()
	var result: Dictionary = d.duplicate(true)
	for k in DECISION_STRIP:
		result.erase(k)
	var decision := result.duplicate(true)
	if decision.is_empty():
		decision = {"type": "DECLINE_EPIC_CHALLENGE", "unit_id": unit_id, "player": player}
	decision["player"] = player
	_set_reactive("epic_challenge", {"player": player, "unit_id": unit_id}, result, decision)

## AIPlayer._on_movement_fire_overwatch_opportunity (ChargePhase emits it too).
func _on_fire_overwatch(player: int, eligible_units: Array, enemy_unit_id: String) -> void:
	var snapshot: Dictionary = gs.create_snapshot(false)
	var d: Dictionary = AIDM.evaluate_fire_overwatch(player, eligible_units.duplicate(true), enemy_unit_id, snapshot).duplicate(true)
	AIDM.take_thinking_steps()
	var result: Dictionary = d.duplicate(true)
	for k in DECISION_STRIP:
		result.erase(k)
	var decision := result.duplicate(true)
	decision["player"] = player
	_set_reactive("fire_overwatch", {"player": player, "eligible_units": eligible_units.duplicate(true), "enemy_unit_id": enemy_unit_id}, result, decision)

## Heroic Intervention / Tank Shock: AIPlayer only re-evaluates (decide() answers
## them from get_available_actions). Logged as signal facts, nothing pending.
func _on_heroic_intervention(player: int, eligible_units: Array, charging_unit_id: String) -> void:
	if _active:
		_reactive_log.append({"fn": "heroic_intervention_signal", "args": {"player": player, "eligible_units": eligible_units.duplicate(true), "charging_unit_id": charging_unit_id}, "emitted_during_action": _cur_index})

func _on_tank_shock(player: int, vehicle_unit_id: String, eligible_targets: Array) -> void:
	if _active:
		_reactive_log.append({"fn": "tank_shock_signal", "args": {"player": player, "vehicle_unit_id": vehicle_unit_id, "eligible_targets": eligible_targets.duplicate(true)}, "emitted_during_action": _cur_index})

# ---------------------------------------------------------- hash points

func _on_action_taken(_action: Dictionary) -> void:
	var canon: Dictionary = _canon(gs.create_snapshot(false))
	_taken = {"hash": int(nm.compute_state_hash()), "ext": _ext_hash(canon), "counter": int(RS._test_seed_counter), "canon": canon}

func _on_phase_changed(new_phase) -> void:
	_phase_done = false
	_changed.append({"phase": int(new_phase), "hash": int(nm.compute_state_hash()), "ext": _ext_hash(_canon(gs.create_snapshot(false))),
		"counter": int(RS._test_seed_counter)})
	_connect_phase_signals()

func _on_ai_window_decision(rec: Dictionary) -> void:
	_window_log.append({"at_action": _cur_index if _active else -1, "player": int(rec.get("player", 0)), "window_id": str(rec.get("window_id", "")),
		"decision": _canon(rec.get("decision", {}))})

func _same_window(got: Dictionary, want: Dictionary) -> bool:
	if int(got.player) != int(want.get("player", 0)) or str(got.window_id) != str(want.get("window_id", "")):
		return false
	var a: Dictionary = got.decision
	var b: Dictionary = want.get("decision", {})
	return bool(a.get("use", false)) == bool(b.get("use", false)) and str(a.get("stratagem_id", "")) == str(b.get("stratagem_id", "")) \
		and str(a.get("target_unit_id", "")) == str(b.get("target_unit_id", ""))

# ---------------------------------------------------------- state helpers

func _detach_phase() -> void:
	var inst = pm.current_phase_instance
	if inst == null:
		return
	if inst.has_signal("phase_completed") and inst.phase_completed.is_connected(pm._on_phase_completed):
		inst.phase_completed.disconnect(pm._on_phase_completed)
	if inst.has_signal("phase_completed") and inst.phase_completed.is_connected(_on_phase_completed_guard):
		inst.phase_completed.disconnect(_on_phase_completed_guard)
	if inst.has_signal("action_taken") and inst.action_taken.is_connected(pm._on_phase_action_taken):
		inst.action_taken.disconnect(pm._on_phase_action_taken)
	pm.current_phase_instance = null
	if inst.get_parent() != null:
		inst.get_parent().remove_child(inst)
	inst.free()
	_connected_instance = null

## Load the recorded state _R into the live game (managers restored as on a
## save load) and return the snapshot the AI would be handed.
func _load_R() -> Dictionary:
	_load_state(_R)
	return gs.create_snapshot(false)

func _load_state(st: Dictionary) -> void:
	gs.load_from_snapshot(st.duplicate(true))

## GameState.apply_state_changes semantics on a canonical dictionary (string keys),
## as export_replay_bundle.gd _apply_diffs. Returns the same dictionary.
func _apply_canon(root_d: Dictionary, diffs) -> Dictionary:
	if not (diffs is Array):
		return root_d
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
					cur[last] = _dup(_canon(ch.get("value")))
				elif last.is_valid_int() and cur is Array and last.to_int() >= 0 and last.to_int() < cur.size():
					cur[last.to_int()] = _dup(_canon(ch.get("value")))
			"add":
				var cur = _walk_strict(root_d, parts, parts.size())
				if cur is Array:
					cur.append(_dup(_canon(ch.get("value"))))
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
	return root_d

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

func _dup(v):
	return v.duplicate(true) if (v is Dictionary or v is Array) else v

## NetworkManager.compute_state_hash over a canonical state dictionary.
func _state_hash_of(st: Dictionary) -> int:
	var meta := {}
	for k in st.get("meta", {}):
		if k in nm._HASH_META_EXCLUDE:
			continue
		meta[k] = st.meta[k]
	var view := {"units": st.get("units", {}), "players": st.get("players", {}), "factions": st.get("factions", {}), "meta": meta}
	return JSON.stringify(nm._canonicalize_numbers(nm._sanitize_for_json(view))).hash()

# Canonical JSON form (export_replay_bundle.gd _canon).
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

# Extended hash (export_replay_bundle.gd _ext_hash).
func _ext_hash(canon: Dictionary) -> int:
	var view := {}
	for k in EXT_HASH_KEYS:
		if canon.has(k):
			view[k] = canon[k]
	if view.has("stratagem_manager") and view.stratagem_manager is Dictionary and view.stratagem_manager.has("usage_history"):
		var sm: Dictionary = view.stratagem_manager.duplicate()
		sm["usage_history"] = _strip_timestamps(sm.usage_history)
		view["stratagem_manager"] = sm
	return JSON.stringify(nm._canonicalize_numbers(view)).hash()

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

## Paths where two canonical states differ (max 12; hashed parts only).
func _diff_paths(a: Dictionary, b: Dictionary) -> Array:
	var out: Array = []
	for top in ["units", "players", "factions", "meta"] + EXT_HASH_KEYS:
		if top == "board":
			continue
		_diff_walk(nm._canonicalize_numbers(a.get(top)), nm._canonicalize_numbers(b.get(top)), top, out)
		if out.size() >= 12:
			break
	return out

func _diff_walk(a, b, path: String, out: Array) -> void:
	if out.size() >= 12:
		return
	if a is Dictionary and b is Dictionary:
		for k in a:
			if str(k) == "timestamp" and path.begins_with("stratagem_manager.usage_history"):
				continue  # wall clock (outside the extended hash too)
			if not b.has(k):
				out.append(path + "." + str(k) + " (extra)")
			else:
				_diff_walk(a[k], b[k], path + "." + str(k), out)
		for k in b:
			if not a.has(k):
				out.append(path + "." + str(k) + " (missing)")
		return
	if a is Array and b is Array and a.size() == b.size():
		for i in a.size():
			_diff_walk(a[i], b[i], path + "." + str(i), out)
		return
	if typeof(a) != typeof(b) or JSON.stringify(a) != JSON.stringify(b):
		out.append("%s: %s != %s" % [path, JSON.stringify(a).left(80), JSON.stringify(b).left(80)])

## Decision vs recorded action: type, actor and payload (every key but CMP_IGNORE / _ai_*), canonical.
func _same_action(decision: Dictionary, recorded: Dictionary) -> bool:
	return JSON.stringify(_cmp_view(decision)) == JSON.stringify(_cmp_view(recorded))

func _cmp_view(a: Dictionary):
	var out := {}
	for k in a:
		var ks := str(k)
		if ks in CMP_IGNORE or ks.begins_with("_ai_"):
			continue
		out[ks] = a[k]
	return nm._canonicalize_numbers(_canon(out))

## Vector2 -> {x, y}, PackedVector2Array -> [{x, y}] (the JSON form bundles carry), recursively.
static func _plain(v):
	if v is Vector2:
		return {"x": v.x, "y": v.y}
	if v is PackedVector2Array:
		var out: Array = []
		for p in v:
			out.append({"x": p.x, "y": p.y})
		return out
	if v is Dictionary:
		var d := {}
		for k in v:
			d[k] = _plain(v[k])
		return d
	if v is Array:
		var a: Array = []
		for x in v:
			a.append(_plain(x))
		return a
	return v

func _read_gz_json(path: String):
	var bytes := FileAccess.get_file_as_bytes(path)
	if bytes.is_empty():
		return null
	var text := bytes.decompress_dynamic(-1, FileAccess.COMPRESSION_GZIP).get_string_from_utf8()
	var data = JSON.parse_string(text)
	if data == null:
		return null
	var t0 := Time.get_ticks_msec()
	var fx := _FloatFix.new(text)
	data = fx.fix(data)
	if fx.ok and fx.pos != fx.tokens.size():
		fx.ok = false
		fx.error = "%d of %d tokens paired" % [fx.pos, fx.tokens.size()]
	print("[AiChargeFight] %s: %d numbers, %d floats re-rounded exactly (Godot's JSON number parser is off by 1-2 ulp for some 17-digit decimals) in %d ms%s" % [
		path.get_file(), fx.n_numbers, fx.n_fixed, Time.get_ticks_msec() - t0, "" if fx.ok else " — TOKEN PAIRING FAILED: " + fx.error])
	if not fx.ok:
		push_error("[AiChargeFight] float restoration failed for %s: %s" % [path.get_file(), fx.error])
	return data

## Exact floats for a parsed bundle. Godot 4.4's JSON parser (like
## String.to_float) is not correctly rounded: e.g. "7.1820007324218750" parses
## one ulp above the double the bundle writer printed, which changes the state
## hash text and could tip an AI comparison. The bundle writer printed every
## float as String.num(v, max(1, 17 - floor(log10|v|))) (export_replay_bundle.gd
## _float_text: 18 significant digits, which tell every double apart), so the
## exact double is the neighbour of the parsed one that prints back to the
## token. Number tokens are paired with the parsed values in document order
## (Dictionary keeps the file's key order).
class _FloatFix:
	var tokens: PackedStringArray = []
	var pos := 0
	var n_numbers := 0
	var n_fixed := 0
	var ok := true
	var error := ""
	var _pb := PackedByteArray()

	func _init(text: String) -> void:
		_pb.resize(8)
		var re := RegEx.new()
		re.compile("\"(?:[^\"\\\\]|\\\\.)*\"|-?[0-9]+(?:\\.[0-9]+)?(?:[eE][-+]?[0-9]+)?|true|false|null")
		for m in re.search_all(text):
			var s := m.get_string()
			var c := s.unicode_at(0)
			if c == 34 or c == 116 or c == 102 or c == 110:  # '"', true, false, null
				tokens.append("")
			else:
				tokens.append(s)

	func fix(v):
		match typeof(v):
			TYPE_DICTIONARY:
				for k in v.keys():
					pos += 1  # the key string
					v[k] = fix(v[k])
				return v
			TYPE_ARRAY:
				for i in v.size():
					v[i] = fix(v[i])
				return v
			TYPE_FLOAT, TYPE_INT:
				var tok := _next()
				n_numbers += 1
				if ok and tok == "":
					ok = false
					error = "a number paired with a non-number token at token %d" % (pos - 1)
				if not ok or not ("." in tok or "e" in tok or "E" in tok):
					return v
				return _exact(float(v), tok)
			_:
				_next()
				return v

	func _next() -> String:
		if pos >= tokens.size():
			if ok:
				ok = false
				error = "ran out of tokens"
			return ""
		pos += 1
		return tokens[pos - 1]

	static func _text(f: float) -> String:
		if f == 0.0:
			return "0.0"
		var p := maxi(1, 17 - int(floor(log(absf(f)) / log(10.0))))
		var s := String.num(f, mini(p, 32))
		if not ("." in s):
			s += ".0"
		return s

	func _exact(f: float, tok: String) -> float:
		if _text(f) == tok:
			return f
		_pb.encode_double(0, f)
		var bits := _pb.decode_s64(0)
		for d in [1, -1, 2, -2, 3, -3]:
			_pb.encode_s64(0, bits + d)
			var g := _pb.decode_double(0)
			if _text(g) == tok:
				n_fixed += 1
				return g
		return f
