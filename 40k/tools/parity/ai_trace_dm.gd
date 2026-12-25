extends RefCounted

# Recording seat decision maker for export_ai_decision_trace.gd (AI port
# oracle, plan §4 Phase 4). Installed with AIPlayer.set_seat_decision_maker on
# both seats; every entry point AIPlayer reaches through _dm(player) delegates
# to the stock AIDecisionMaker statics UNCHANGED (same call, same arguments,
# same order), so the game is the one the replay bundle recorded. Around the
# delegated call it appends one trace row: the inputs, the result and the AI
# memory (decision-affecting AIDecisionMaker statics) as they were BEFORE the
# call. Pure tooling: no game code changes.

static var trace: Array = []
static var action_count: int = 0      # PhaseManager.phase_action_taken seen so far (set by the exporter)
static var phase_event_count: int = 0 # phase_changed seen so far (set by the exporter)
static var state_hash_fn: Callable = Callable()
# Hash of the state at the last point the replay bundle records (an action or
# a phase change; set by the exporter). A row whose state differs from it
# (phase-enter writes, the board tokens' loadout stamping, a window opened
# mid-action) carries the snapshot itself, for the phases in snapshot_phases
# (decide rows) and for every window / reactive row.
static var last_point_hash: int = 0
static var snapshot_phases: Array = [8]

# The exporter cannot assign a script's static vars from outside (GDScript
# resource), so it calls these.
static func set_state_hash_fn(c: Callable) -> void:
	state_hash_fn = c

static func set_counts(actions: int, phase_events: int) -> void:
	action_count = actions
	phase_event_count = phase_events
	if state_hash_fn.is_valid():
		last_point_hash = int(state_hash_fn.call())

static var snapshot_always: bool = false

static func set_snapshot_phases(phases: Array, always: bool = false) -> void:
	snapshot_phases = phases
	snapshot_always = always

static func get_trace() -> Array:
	return trace

static func _canon(v):
	match typeof(v):
		TYPE_DICTIONARY:
			# Insertion order kept (the AI iterates these): written as
			# {"__keys__": [...]} only when a key is not a String, so a reader
			# can restore int keys; plain string-keyed dicts stay plain.
			var out := {}
			var non_str := false
			for k in v:
				if typeof(k) != TYPE_STRING:
					non_str = true
				out[str(k)] = _canon(v[k])
			if non_str:
				var kt: Array = []
				for k in v:
					kt.append(typeof(k))
				return {"__dict__": out, "__key_types__": kt}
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
		TYPE_PACKED_VECTOR2_ARRAY:
			var out: Array = []
			for vec in v:
				out.append({"x": vec.x, "y": vec.y})
			return out
		TYPE_STRING_NAME, TYPE_NODE_PATH:
			return str(v)
		TYPE_OBJECT:
			return "<object>"
		TYPE_CALLABLE:
			return "<callable>"
		_:
			return v

static func _mem() -> Dictionary:
	# The AIDecisionMaker statics a decision reads besides its arguments (port
	# inventory ai.md §3); thinking / record / profiling buffers are left out.
	# (GDScript cannot reflect static vars by name, hence the explicit list.)
	var m := {}
	m["_focus_fire_plan"] = _canon(AIDecisionMaker._focus_fire_plan)
	m["_focus_fire_plan_built"] = _canon(AIDecisionMaker._focus_fire_plan_built)
	m["_focus_fire_plan_logged"] = _canon(AIDecisionMaker._focus_fire_plan_logged)
	m["_grenade_evaluated"] = _canon(AIDecisionMaker._grenade_evaluated)
	m["_phase_plan"] = _canon(AIDecisionMaker._phase_plan)
	m["_phase_plan_built"] = _canon(AIDecisionMaker._phase_plan_built)
	m["_phase_plan_round"] = _canon(AIDecisionMaker._phase_plan_round)
	m["_movement_intents"] = _canon(AIDecisionMaker._movement_intents)
	m["_movement_recorded_units"] = _canon(AIDecisionMaker._movement_recorded_units)
	m["_turn_movement_plan"] = _canon(AIDecisionMaker._turn_movement_plan)
	m["_movement_plan_logged"] = _canon(AIDecisionMaker._movement_plan_logged)
	m["_fight_order_plan"] = _canon(AIDecisionMaker._fight_order_plan)
	m["_fight_order_plan_built"] = _canon(AIDecisionMaker._fight_order_plan_built)
	m["_fight_order_logged"] = _canon(AIDecisionMaker._fight_order_logged)
	m["_fight_attack_retry_count"] = _canon(AIDecisionMaker._fight_attack_retry_count)
	m["_secondary_awareness_p1"] = _canon(AIDecisionMaker._secondary_awareness_p1)
	m["_secondary_awareness_p2"] = _canon(AIDecisionMaker._secondary_awareness_p2)
	m["_secondary_awareness_round_p1"] = _canon(AIDecisionMaker._secondary_awareness_round_p1)
	m["_secondary_awareness_round_p2"] = _canon(AIDecisionMaker._secondary_awareness_round_p2)
	m["_primary_awareness_p1"] = _canon(AIDecisionMaker._primary_awareness_p1)
	m["_primary_awareness_p2"] = _canon(AIDecisionMaker._primary_awareness_p2)
	m["_primary_awareness_round_p1"] = _canon(AIDecisionMaker._primary_awareness_round_p1)
	m["_primary_awareness_round_p2"] = _canon(AIDecisionMaker._primary_awareness_round_p2)
	m["_failed_disembark_unit_ids"] = _canon(AIDecisionMaker._failed_disembark_unit_ids)
	m["_charge_coordination"] = _canon(AIDecisionMaker._charge_coordination)
	m["_charge_coordination_round"] = _canon(AIDecisionMaker._charge_coordination_round)
	m["_fight_coordination"] = _canon(AIDecisionMaker._fight_coordination)
	m["_fight_coordination_round"] = _canon(AIDecisionMaker._fight_coordination_round)
	m["_bodyguards_with_leaders"] = _canon(AIDecisionMaker._bodyguards_with_leaders)
	m["_army_archetype_cache"] = _canon(AIDecisionMaker._army_archetype_cache)
	m["_army_archetype_detected"] = _canon(AIDecisionMaker._army_archetype_detected)
	m["_current_player"] = _canon(AIDecisionMaker._current_player)
	m["_plan_released_earmarks"] = _canon(AIDecisionMaker._plan_released_earmarks)
	m["_last_unit_order"] = _canon(AIDecisionMaker._last_unit_order)
	m["_suggest_focus_unit_id"] = _canon(AIDecisionMaker._suggest_focus_unit_id)
	var r: RandomNumberGenerator = AIDecisionMaker._ai_rng
	# uint64 as decimal strings (JSON numbers lose bits past 2^53).
	m["_ai_rng"] = null if r == null else {"seed": str(r.seed), "state": str(r.state)}
	m["_ai_rng_seeded"] = AIDecisionMaker._ai_rng_seeded
	return m

static func _strip(d):
	if not (d is Dictionary):
		return _canon(d)
	var c: Dictionary = d.duplicate()
	for k in ["_ai_thinking_steps", "_ai_decision_records", "_ai_thinking_context"]:
		c.erase(k)
	return _canon(c)

static var _rng_svc = null

static func _rng_service():
	if _rng_svc == null:
		_rng_svc = load("res://autoloads/RulesEngine.gd").RNGService
	return _rng_svc

static func _row(kind: String, args: Dictionary) -> Dictionary:
	var gs = Engine.get_main_loop().root.get_node("GameState")
	var row := {
		"seq": trace.size(),
		"kind": kind,
		"action_index": action_count,
		"phase_events_before": phase_event_count,
		"game_phase": int(gs.get_current_phase()),
		"battle_round": int(gs.get_battle_round()),
		"active_player": int(gs.get_active_player()),
		"state_hash": int(state_hash_fn.call()) if state_hash_fn.is_valid() else 0,
		# RulesEngine test-seed RNG (RNGService._test_seed_counter / test_mode_seed): a
		# reader seeds the engine's dice from here to play on from this row.
		"rng_test_counter": int(_rng_service()._test_seed_counter),
		"rng_test_mode_seed": int(_rng_service().test_mode_seed),
		"args": args,
		"mem_before": _mem(),
	}
	var want := kind != "decide" or int(args.get("phase", -1)) in snapshot_phases
	if want and (snapshot_always or int(row["state_hash"]) != last_point_hash):
		row["snapshot"] = _canon(gs.create_snapshot(false))
	return row

static func _done(row: Dictionary, result) -> void:
	row["result"] = _strip(result)
	trace.append(row)

# ---------------------------------------------------------------- delegates

static func decide(phase: int, snapshot: Dictionary, available_actions: Array, player: int) -> Dictionary:
	var row := _row("decide", {"phase": phase, "player": player, "available": _canon(available_actions)})
	var r = AIDecisionMaker.decide(phase, snapshot, available_actions, player)
	_done(row, r)
	return r

static func decide_window_stratagem(player: int, window_id: String, offers: Array, ctx: Dictionary) -> Dictionary:
	var row := _row("decide_window_stratagem", {"player": player, "window_id": window_id, "offers": _canon(offers), "ctx": _canon(ctx)})
	var r = AIDecisionMaker.decide_window_stratagem(player, window_id, offers, ctx)
	_done(row, r)
	return r

static func evaluate_reactive_stratagem(defending_player: int, available_stratagems: Array, target_unit_ids: Array, snapshot: Dictionary) -> Dictionary:
	var row := _row("evaluate_reactive_stratagem", {"player": defending_player, "available_stratagems": _canon(available_stratagems), "target_unit_ids": _canon(target_unit_ids)})
	var r = AIDecisionMaker.evaluate_reactive_stratagem(defending_player, available_stratagems, target_unit_ids, snapshot)
	_done(row, r)
	return r

static func evaluate_fire_overwatch(defending_player: int, eligible_units: Array, enemy_unit_id: String, snapshot: Dictionary) -> Dictionary:
	var row := _row("evaluate_fire_overwatch", {"player": defending_player, "eligible_units": _canon(eligible_units), "enemy_unit_id": enemy_unit_id})
	var r = AIDecisionMaker.evaluate_fire_overwatch(defending_player, eligible_units, enemy_unit_id, snapshot)
	_done(row, r)
	return r

static func evaluate_rapid_ingress(defending_player: int, eligible_units: Array, snapshot: Dictionary) -> Dictionary:
	var row := _row("evaluate_rapid_ingress", {"player": defending_player, "eligible_units": _canon(eligible_units)})
	var r = AIDecisionMaker.evaluate_rapid_ingress(defending_player, eligible_units, snapshot)
	_done(row, r)
	return r

static func evaluate_counter_offensive(player: int, eligible_units: Array, snapshot: Dictionary) -> Dictionary:
	var row := _row("evaluate_counter_offensive", {"player": player, "eligible_units": _canon(eligible_units)})
	var r = AIDecisionMaker.evaluate_counter_offensive(player, eligible_units, snapshot)
	_done(row, r)
	return r

static func evaluate_epic_challenge(player: int, unit_id: String, snapshot: Dictionary) -> Dictionary:
	var row := _row("evaluate_epic_challenge", {"player": player, "unit_id": unit_id})
	var r = AIDecisionMaker.evaluate_epic_challenge(player, unit_id, snapshot)
	_done(row, r)
	return r

static func evaluate_command_reroll_charge(player: int, rolled_distance: int, required_distance: int, snapshot: Dictionary) -> bool:
	var row := _row("evaluate_command_reroll_charge", {"player": player, "rolled_distance": rolled_distance, "required_distance": required_distance})
	var r = AIDecisionMaker.evaluate_command_reroll_charge(player, rolled_distance, required_distance, snapshot)
	_done(row, r)
	return r

static func evaluate_command_reroll_advance(player: int, advance_roll: int, snapshot: Dictionary) -> bool:
	var row := _row("evaluate_command_reroll_advance", {"player": player, "advance_roll": advance_roll})
	var r = AIDecisionMaker.evaluate_command_reroll_advance(player, advance_roll, snapshot)
	_done(row, r)
	return r

static func evaluate_command_reroll_battleshock(player: int, roll: int, leadership: int, snapshot: Dictionary) -> bool:
	var row := _row("evaluate_command_reroll_battleshock", {"player": player, "roll": roll, "leadership": leadership})
	var r = AIDecisionMaker.evaluate_command_reroll_battleshock(player, roll, leadership, snapshot)
	_done(row, r)
	return r

static func clear_movement_intent(player: int, unit_id: String) -> void:
	AIDecisionMaker.clear_movement_intent(player, unit_id)

# configure() and AIBenchmarkRunner call these on every seat decision maker;
# the stock statics were already reset / seeded by the same callers.
static func reset_caches() -> void:
	AIDecisionMaker.reset_caches()

static func reset_army_archetype_cache() -> void:
	AIDecisionMaker.reset_army_archetype_cache()

static func set_ai_seed(seed_value: int) -> void:
	AIDecisionMaker.set_ai_seed(seed_value)
