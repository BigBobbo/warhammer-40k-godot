extends SceneTree

# Parity oracle fixes (web-migration plan §10 decision 2; port-inventory D3).
#
# Each check DRIVES the fixed code path and asserts on its output:
#   A) AIPlayer._show_ai_movement_paths names its visual without drawing from
#      the AI RNG (the next AI draw equals a fresh RNG with the same seed).
#   B) Big Booms (supa-kannon concussive wave) rolls are seeded: ShootingPhase
#      ASSIGN_TARGET records payload.rng_seed and the recorded action replays
#      the same rolls; an explicit seed / RNGService reproduces them; test-seed
#      mode consumes the shared counter.
#   C) Every synchronous AI stratagem-window decision is announced on
#      PhaseManager.ai_window_decision (what the replay exporter records).
#   D) Sorts are deterministic on ties: StableSort == stable sort; the
#      CasualtyPreference / ConsolidationMove / ShootingController sites
#      break ties by id.
#
# Usage: godot --headless --path . -s tests/test_parity_oracle_fixes.gd

const StableSort = preload("res://scripts/util/StableSort.gd")

var passed := 0
var failed := 0

func _check(label: String, cond: bool, detail: String = "") -> void:
	if cond:
		passed += 1
		print("  PASS: %s" % label)
	else:
		failed += 1
		print("  FAIL: %s%s" % [label, "  --  " + detail if detail != "" else ""])

func _init():
	create_timer(0.3).timeout.connect(_run_tests)

func _run_tests():
	if passed > 0 or failed > 0:
		return
	print("\n=== test_parity_oracle_fixes ===\n")
	_test_a_ai_visual_name()
	_test_b_big_booms_seeded()
	_test_c_window_decision_signal()
	_test_d_stable_sort()
	_test_d_tie_break_sites()
	print("\n=== Result: %d passed, %d failed ===" % [passed, failed])
	quit(0 if failed == 0 else 1)

# -- A ------------------------------------------------------------------------

func _test_a_ai_visual_name() -> void:
	print("\n-- A: AI movement-path visual does not consume the AI RNG --")
	# SceneRefs.board_root() resolves /root/Main/BoardRoot.
	var main := Node2D.new()
	main.name = "Main"
	var board_root := Node2D.new()
	board_root.name = "BoardRoot"
	main.add_child(board_root)
	root.add_child(main)
	var ai = root.get_node("AIPlayer")
	_check("SceneRefs sees the BoardRoot", root.get_node("SceneRefs").board_root() == board_root)

	var reference := RandomNumberGenerator.new()
	reference.seed = 4242
	AIDecisionMaker.set_ai_seed(4242)
	var origins := {"m1": Vector2(100, 100), "m2": Vector2(200, 100)}
	var dests := {"m1": [400.0, 100.0], "m2": [500.0, 100.0]}
	ai._show_ai_movement_paths(origins, dests, 1)
	ai._show_ai_movement_paths(origins, dests, 2)
	var visuals: Array = board_root.get_children().filter(func(n): return str(n.name).begins_with("AIMovementPathVisual_"))
	_check("two visuals were added", visuals.size() == 2, "children: %s" % str(board_root.get_children().map(func(n): return str(n.name))))
	_check("visual names come from a counter, not the RNG",
		visuals.size() == 2 and str(visuals[1].name) == "AIMovementPathVisual_%d" % (int(str(visuals[0].name).get_slice("_", 1)) + 1),
		str(visuals.map(func(n): return str(n.name))))
	var next_ai: int = AIDecisionMaker.ai_randi()
	var expect: int = reference.randi()
	_check("next AI draw equals a fresh seed-4242 RNG's first draw (no phantom draws)", next_ai == expect, "ai=%d expected=%d" % [next_ai, expect])
	AIDecisionMaker.set_ai_seed(-1)
	main.queue_free()

# -- B ------------------------------------------------------------------------

func _bb_units() -> Dictionary:
	var OX := 1000.0
	var OY := 1000.0
	return {
		"U_KANNONWAGON": {
			"id": "U_KANNONWAGON", "owner": 1,
			"abilities": [{"name": "Big Booms"}],
			"meta": {"name": "Kannonwagon", "keywords": ["VEHICLE"], "weapons": [{"name": "Supa-kannon"}],
				"stats": {"toughness": 10, "save": 3, "wounds": 16}},
			"flags": {},
			"models": [{"id": "m1", "position": {"x": OX, "y": OY}, "base_mm": 100, "base_type": "circular",
				"alive": true, "wounds": 16, "current_wounds": 16}],
		},
		"U_TARGET": {
			"id": "U_TARGET", "owner": 2,
			"meta": {"name": "Target", "keywords": ["INFANTRY"], "stats": {"toughness": 4, "save": 3, "wounds": 2}},
			"flags": {},
			"models": [{"id": "m1", "position": {"x": OX + 800.0, "y": OY}, "base_mm": 32, "base_type": "circular",
				"alive": true, "wounds": 2, "current_wounds": 2}],
		},
		"U_NEIGHBOUR_A": {
			"id": "U_NEIGHBOUR_A", "owner": 2,
			"meta": {"name": "Neighbour A", "keywords": ["INFANTRY"], "stats": {"toughness": 4, "save": 3, "wounds": 2}},
			"flags": {},
			"models": [{"id": "m1", "position": {"x": OX + 800.0, "y": OY + 60.0}, "base_mm": 32, "base_type": "circular",
				"alive": true, "wounds": 2, "current_wounds": 2}],
		},
		"U_NEIGHBOUR_B": {
			"id": "U_NEIGHBOUR_B", "owner": 1,
			"meta": {"name": "Neighbour B", "keywords": ["INFANTRY"], "stats": {"toughness": 4, "save": 3, "wounds": 2}},
			"flags": {},
			"models": [{"id": "m1", "position": {"x": OX + 860.0, "y": OY}, "base_mm": 32, "base_type": "circular",
				"alive": true, "wounds": 2, "current_wounds": 2}],
		},
	}

# Plays ASSIGN_TARGET with the supa-kannon through a real ShootingPhase and
# returns [the action dict after processing, the rolls the phase queued].
func _bb_assign(payload_seed: int, weapon_id: String = "supa-kannon") -> Array:
	var gs = root.get_node("GameState")
	gs.state["units"] = _bb_units()
	var phase = load("res://phases/ShootingPhase.gd").new()
	phase.game_state_snapshot = {"units": gs.state.units, "meta": {"phase": 8, "active_player": 1, "battle_round": 1}}
	phase.active_shooter_id = "U_KANNONWAGON"
	root.add_child(phase)  # the phase reaches /root/UnitAbilityManager like in a game
	var payload := {"weapon_id": weapon_id, "target_unit_id": "U_TARGET", "model_ids": ["m1"]}
	if payload_seed >= 0:
		payload["rng_seed"] = payload_seed
	var action := {"type": "ASSIGN_TARGET", "payload": payload}
	phase.process_action(action)
	var rolls: Array = []
	for e in phase._big_booms_pending:
		rolls.append(e.get("rolls", []))
	# _big_booms_pending holds only struck waves; read the raw rolls from the
	# manager too so a no-hit wave is still compared.
	root.remove_child(phase)
	phase.free()
	return [action, rolls]

func _test_b_big_booms_seeded() -> void:
	print("\n-- B: Big Booms concussive-wave rolls are seeded --")
	var RE = load("res://autoloads/RulesEngine.gd")
	var uam = root.get_node("UnitAbilityManager")
	var gs = root.get_node("GameState")
	var saved_units = gs.state.get("units", {})
	RE.set_test_seed(-1)

	# Direct: explicit RNGService and explicit int seed give the same rolls.
	gs.state["units"] = _bb_units()
	var r1: Array = uam.roll_big_booms_concussive_wave("U_KANNONWAGON", "U_TARGET", RE.RNGService.new(777))
	var r2: Array = uam.roll_big_booms_concussive_wave("U_KANNONWAGON", "U_TARGET", 777)
	_check("wave covers target + 2 units within 3\"", r1.size() == 3, str(r1))
	_check("RNGService(777) and int seed 777 roll the same", r1 == r2, "%s vs %s" % [str(r1), str(r2)])
	var ref := RandomNumberGenerator.new()
	ref.seed = 777
	var expect: Array = []
	for i in 3:
		expect.append(ref.randi_range(1, 6))
	_check("rolls are the seeded RNG's randi_range(1,6) sequence", r1.map(func(x): return int(x.roll)) == expect,
		"%s vs %s" % [str(r1.map(func(x): return x.roll)), str(expect)])

	# Through the phase, no seed in the payload, no test mode: the seed is
	# generated AND recorded (ISS-004 rng_for_action), and replaying the
	# recorded action reproduces the wave.
	# Seeds are random here: play until a wave strikes something so the replay
	# comparison below is not vacuous (P(no strike) = (2/3)^3 per try).
	var first: Array = []
	var rec_seed := -1
	var wave_direct: Array = []
	for attempt in 40:
		first = _bb_assign(-1)
		rec_seed = int(first[0].get("payload", {}).get("rng_seed", -1))
		gs.state["units"] = _bb_units()
		wave_direct = uam.roll_big_booms_concussive_wave("U_KANNONWAGON", "U_TARGET", rec_seed)
		if rec_seed < 0 or wave_direct.any(func(x): return x.struck):
			break
	_check("ASSIGN_TARGET recorded payload.rng_seed", rec_seed >= 0, str(first[0]))
	var replays: Array = []
	for i in 3:
		replays.append(_bb_assign(rec_seed)[1])
	_check("the recorded-seed wave strikes at least one unit (non-vacuous replay check)", wave_direct.any(func(x): return x.struck), str(wave_direct))
	_check("replaying the recorded seed gives identical queued waves (x3)", replays[0] == first[1] and replays[1] == first[1] and replays[2] == first[1],
		"first=%s replays=%s" % [str(first[1]), str(replays)])
	var struck_direct: Array = wave_direct.filter(func(x): return x.struck)
	_check("phase queued exactly the struck units of the recorded-seed wave",
		(first[1].is_empty() and struck_direct.is_empty()) or (first[1].size() == 1 and first[1][0] == wave_direct),
		"phase=%s direct=%s" % [str(first[1]), str(wave_direct)])

	# Test-seed mode: the wave draws exactly one seed from the shared counter.
	RE.set_test_seed(1001)
	var c0 := int(RE.RNGService._test_seed_counter)
	var t1: Array = _bb_assign(-1)
	var c1 := int(RE.RNGService._test_seed_counter)
	RE.set_test_seed(1001)
	var t2: Array = _bb_assign(-1)
	# Baseline: the same ASSIGN_TARGET with a non-supa-kannon weapon (the
	# ShootingPhase field initializer `_rng = make_rng()` ticks once on .new()).
	RE.set_test_seed(1001)
	var b0 := int(RE.RNGService._test_seed_counter)
	_bb_assign(-1, "slugga")
	var b1 := int(RE.RNGService._test_seed_counter)
	_check("test-seed mode: exactly one extra counter tick for the wave", (c1 - c0) - (b1 - b0) == 1,
		"wave run %d -> %d, baseline run %d -> %d" % [c0, c1, b0, b1])
	_check("test-seed mode: same seed, same wave", t1[1] == t2[1], "%s vs %s" % [str(t1[1]), str(t2[1])])
	_check("test-seed mode does not write payload.rng_seed", not t1[0].get("payload", {}).has("rng_seed"))
	RE.set_test_seed(-1)
	gs.state["units"] = saved_units

# -- C ------------------------------------------------------------------------

func _test_c_window_decision_signal() -> void:
	print("\n-- C: AI window decisions are announced for the replay exporter --")
	var pm = root.get_node("PhaseManager")
	_check("PhaseManager has ai_window_decision", pm.has_signal("ai_window_decision"))
	var got: Array = []
	var cb := func(rec): got.append(rec)
	pm.ai_window_decision.connect(cb)
	var phase = load("res://phases/CommandPhase.gd").new()
	root.add_child(phase)
	var offers := [{"id": "not_a_real_stratagem", "name": "Nothing", "cp_cost": 1, "target_unit_id": ""}]
	var ctx := {"phase": "command", "note": "test"}
	var decision: Dictionary = phase._ai_decide_window(1, "command_phase_main", offers, ctx)
	pm.ai_window_decision.disconnect(cb)
	_check("one decision record emitted", got.size() == 1, str(got))
	if got.size() == 1:
		var rec: Dictionary = got[0]
		_check("record carries player/window/offers/ctx", int(rec.player) == 1 and str(rec.window_id) == "command_phase_main"
			and rec.offers == offers and str(rec.ctx.get("note", "")) == "test", str(rec))
		_check("record's decision equals the returned decision", rec.decision == decision, "%s vs %s" % [str(rec.decision), str(decision)])
		_check("record is a copy (later mutation does not leak)", rec.offers is Array and not is_same(rec.offers, offers))
	root.remove_child(phase)
	phase.free()

# -- D ------------------------------------------------------------------------

func _test_d_stable_sort() -> void:
	print("\n-- D: StableSort is a stable sort --")
	var items: Array = []
	var rng := RandomNumberGenerator.new()
	rng.seed = 99
	for i in 200:
		items.append({"id": "u%03d" % i, "k": rng.randi_range(0, 2)})
	var a := items.duplicate()
	StableSort.sort(a, func(x, y): return x.k < y.k)
	# Reference stable sort: bucket by key, keep input order.
	var expect: Array = []
	for k in 3:
		for it in items:
			if it.k == k:
				expect.append(it)
	_check("200 items, 3 keys: equals the stable bucket order", a == expect)
	var b := items.duplicate()
	b.reverse()
	StableSort.sort(b, func(x, y): return x.k < y.k)
	var expect_b: Array = []
	var rev := items.duplicate()
	rev.reverse()
	for k in 3:
		for it in rev:
			if it.k == k:
				expect_b.append(it)
	_check("ties follow input order (reversed input -> reversed ties)", b == expect_b)
	var typed: Array[String] = ["c", "a", "b"]
	StableSort.sort(typed, func(x, y): return x < y)
	_check("typed Array[String] sorted in place", typed == ["a", "b", "c"], str(typed))

func _test_d_tie_break_sites() -> void:
	print("\n-- D: tie-broken sort sites --")
	# CasualtyPreference.group_order_for: groups absent from `preferred` share a rank.
	var CP = load("res://scripts/rules/CasualtyPreference.gd")
	var groups := [
		{"id": "g_c", "model_indices": [4], "character": false, "has_wounded": false},
		{"id": "g_a", "model_indices": [5], "character": false, "has_wounded": false},
		{"id": "g_b", "model_indices": [6], "character": false, "has_wounded": false},
		{"id": "g_d", "model_indices": [0], "character": false, "has_wounded": false},
	]
	var order: Array = CP.group_order_for(groups, [0])
	_check("CasualtyPreference: rank first, ties by group id", order == ["g_d", "g_a", "g_b", "g_c"], str(order))
	var groups_rev := groups.duplicate()
	groups_rev.reverse()
	_check("CasualtyPreference: input order does not matter", CP.group_order_for(groups_rev, [0]) == order)

	# ShootingController._pick_closest_n: equal distances -> model id order.
	var sc = load("res://scripts/ShootingController.gd").new()
	var picked: Array = sc._pick_closest_n(["m4", "m2", "m3", "m1"], {"m1": 5.0, "m2": 3.0, "m3": 5.0, "m4": 5.0}, 3)
	_check("ShootingController._pick_closest_n: ties by model id", picked == ["m2", "m1", "m3"], str(picked))
	sc.free()

	# ConsolidationMove.objective_candidates_scored: two objectives at the same
	# distance -> objective id order, whatever the board order.
	var CM = load("res://scripts/rules/movetypes/ConsolidationMove.gd").new()
	var board := {
		"units": {"U_X": {"id": "U_X", "owner": 1, "models": [{"id": "m1", "alive": true, "base_mm": 32, "base_type": "circular",
			"position": {"x": 1000.0, "y": 1000.0}}]}},
		"board": {"objectives": [
			{"id": "obj_z", "position": Vector2(1000.0, 1080.0), "radius_mm": 40},
			{"id": "obj_b", "position": Vector2(1000.0, 920.0), "radius_mm": 40},
			{"id": "obj_m", "position": Vector2(1080.0, 1000.0), "radius_mm": 40},
		]},
	}
	var scored: Array = CM.objective_candidates_scored("U_X", board)
	var ids: Array = scored.map(func(e): return e.id)
	_check("ConsolidationMove: three objectives in range", ids.size() == 3, str(scored))
	var ties := 0
	for i in range(1, scored.size()):
		if scored[i].distance_px == scored[i - 1].distance_px:
			ties += 1
	_check("ConsolidationMove: the board has a distance tie (non-vacuous)", ties >= 1, str(scored))
	var by_dist_then_id := scored.duplicate()
	by_dist_then_id.sort_custom(func(a, b): return a.distance_px < b.distance_px if a.distance_px != b.distance_px else str(a.id) < str(b.id))
	_check("ConsolidationMove: ordered by (distance, objective id)", scored == by_dist_then_id, str(scored))
	board.board.objectives.reverse()
	var ids_rev: Array = CM.objective_candidates_scored("U_X", board).map(func(e): return e.id)
	_check("ConsolidationMove: board order does not change the result", ids_rev == ids, "%s vs %s" % [str(ids_rev), str(ids)])
