extends SceneTree

# Parity oracle for the AI foundations (web migration Phase 4 prep):
# web/packages/ai/src/{params.defaults,params,memory,rng,records}.ts are checked
# against this file by web/packages/ai/test/params-goldens.test.ts.
#
# It calls Godot's REAL code (AIDecisionMaker statics, AIPlayer) and records:
#
#   consts       AIDecisionMaker.get_script_constant_map(): every numeric /
#                array / string const (the generated params.defaults.ts must
#                match it value for value) and the enums.
#   param_names  every name read through get_param / get_param_int /
#                _ri_part_on, scraped from the source like the generator.
#   resolver     scenarios: config overrides, profiles (insertion order),
#                _current_player, evaluate_rules(player, context), then
#                get_param / get_param_int queries. Records the results, the
#                active rule overrides, the thinking steps and the drained
#                _param_reads. The scenario INPUT is written too.
#   config_files load_config_overrides() over the shipped res://data/ai_config.json
#                (user://ai_config.json must not exist; recorded).
#   rng          set_ai_seed(seed) then ai_randf / ai_randi / ai_shuffle
#                sequences; the suggest board seed hash("%d|%d|%s").
#   statics      for every `static var` of AIDecisionMaker.gd: set a sentinel,
#                call reset_caches() / reset_army_archetype_cache() /
#                clear_all_profiles(), record which were reset (the TS memory
#                reset lists must match).
#   ai_player    the same for every AIPlayer `var` and reset_runtime_state().
#
# Usage (from the repo root):
#   export PATH="$HOME/bin:$PATH"
#   godot --headless --path 40k -s tools/parity/export_ai_params_goldens.gd -- \
#       --out=/abs/path/godot-ai-params.json [--allow-dirty]
#   gzip -9 -n -c /abs/path/godot-ai-params.json > web/packages/ai/test/fixtures/godot-ai-params.json.gz
#
# Refuses a tree with tracked changes under 40k/ unless --allow-dirty
# (decision 9). Writer: data_goldens_lib.gd (insertion order, lossless floats).
# Pure tooling: changes no game behaviour, writes nothing into res://.

const Lib := preload("res://tools/parity/data_goldens_lib.gd")
const FORMAT := "w40k-ai-params-goldens"
const FORMAT_VERSION := 1
const AIDM_PATH := "res://scripts/AIDecisionMaker.gd"
const AIPLAYER_PATH := "res://autoloads/AIPlayer.gd"
const SENTINEL_DEFAULT := -12345.5

var _out := ""
var _allow_dirty := false
var _frames := 0
var _done := false
var AIDM

func _initialize() -> void:
	for a in OS.get_cmdline_user_args():
		var s := str(a)
		if s.begins_with("--out="):
			_out = s.split("=", true, 1)[1]
		elif s == "--allow-dirty":
			_allow_dirty = true
	if _out == "":
		_out = ProjectSettings.globalize_path("user://parity/godot-ai-params.json")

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
	if Lib.is_dirty() and not _allow_dirty:
		push_error("[AiParams] 40k/ has tracked changes: commit first or pass --allow-dirty")
		return 3
	GameConstants.edition = 11
	AIDM = load(AIDM_PATH)
	var doc := Lib.header("ai_params", {"format_name": FORMAT, "format_version": FORMAT_VERSION})
	doc["consts"] = _consts()
	doc["param_names"] = _param_names()
	doc["resolver"] = _resolver()
	doc["config_files"] = _config_files()
	doc["rng"] = _rng()
	doc["statics"] = _statics()
	doc["ai_player"] = _ai_player()
	# leave the AI as a fresh process would have it
	AIDM.clear_all_profiles()
	AIDM.reset_caches()
	AIDM._config_overrides = {}
	if not Lib.write_text(_out, Lib.to_json(doc)):
		return 2
	print("[AiParams] wrote %s" % _out)
	return 0

# ------------------------------------------------------------------ consts --
func _consts() -> Dictionary:
	var values := {}
	var enums := {}
	var cmap: Dictionary = AIDM.get_script_constant_map()
	for k in cmap:
		var v = cmap[k]
		match typeof(v):
			TYPE_INT, TYPE_FLOAT, TYPE_ARRAY, TYPE_STRING, TYPE_BOOL:
				values[k] = v
			TYPE_DICTIONARY:
				enums[k] = v
			_:
				pass
	return {"values": values, "enums": enums}

func _source_lines(path: String) -> PackedStringArray:
	var f := FileAccess.open(path, FileAccess.READ)
	var t := f.get_as_text()
	f.close()
	return t.split("\n")

func _param_names() -> Array:
	var re := RegEx.new()
	re.compile("(get_param_int|get_param|_ri_part_on)\\(\\s*\"([A-Za-z_][A-Za-z_0-9]*)\"")
	var seen := {}
	var out: Array = []
	for line in _source_lines(AIDM_PATH):
		var code: String = line.split("#")[0] if not line.strip_edges().begins_with("\"") else line
		for m in re.search_all(code):
			var n := m.get_string(2)
			if not seen.has(n):
				seen[n] = true
				out.append(n)
	return out

# ---------------------------------------------------------------- resolver --
func _scenarios() -> Array:
	var baseline := {}
	var bf := FileAccess.open("res://data/ai_profiles/baseline_2026_08.json", FileAccess.READ)
	if bf != null:
		baseline = JSON.parse_string(bf.get_as_text())
		bf.close()
	var q_basic := [
		["f", "EFFICIENCY_PERFECT_MATCH", 1.4], ["i", "ANTI_TANK_STRENGTH_THRESHOLD", 7],
		["f", "DAMAGE_WASTE_PENALTY_HEAVY", 0.4], ["i", "ANTI_INFANTRY_STRENGTH_CAP", 5],
		["f", "PLANS_ENABLED", 1.0], ["f", "NOT_A_PARAM", 2.5], ["i", "NOT_A_PARAM_I", 3],
	]
	var rules_profile := {
		"parameters": {"EFFICIENCY_PERFECT_MATCH": 2.0, "ANTI_KEYWORD_BONUS": 1.25},
		"rules": [
			{"name": "late push", "priority": 5, "conditions": [{"type": "round_gte", "value": 3}],
				"actions": [{"type": "multiply", "param": "EFFICIENCY_PERFECT_MATCH", "value": 1.5},
							{"type": "add", "param": "EFFICIENCY_PERFECT_MATCH", "value": 0.25}]},
			{"name": "first", "priority": 1, "conditions": [{"type": "phase", "value": "shooting"}],
				"actions": [{"type": "override", "param": "ANTI_TANK_STRENGTH_THRESHOLD", "value": 9.9}]},
			{"name": "disabled", "priority": 0, "enabled": false, "conditions": [],
				"actions": [{"type": "override", "param": "DAMAGE_WASTE_PENALTY_HEAVY", "value": 9.0}]},
			{"name": "silent zero", "conditions": [{"type": "on_objective"}],
				"actions": [{"type": "multiply", "param": "NEVER_DECLARED", "value": 3.0},
							{"type": "add", "param": "ALSO_UNDECLARED", "value": 2.0},
							{"type": "override", "param": "", "value": 1.0},
							{"type": "bogus_op", "param": "DAMAGE_WASTE_PENALTY_HEAVY", "value": 7.0}]},
			{"name": "tie a", "priority": 5, "conditions": [{"type": "vp_behind"}, {"type": "unknown_kind"}],
				"actions": [{"type": "add", "param": "ANTI_KEYWORD_BONUS", "value": 1.0}]},
			{"name": "tie b", "priority": 5, "conditions": [{"type": "enemy_within_inches", "value": 9}],
				"actions": [{"type": "multiply", "param": "ANTI_KEYWORD_BONUS", "value": 2.0}]},
			{"name": "no match", "priority": 2, "conditions": [{"type": "is_vehicle"}],
				"actions": [{"type": "override", "param": "ANTI_KEYWORD_BONUS", "value": 99.0}]},
		],
	}
	var other_first := {"parameters": {"EFFICIENCY_PERFECT_MATCH": 3.0, "ANTI_KEYWORD_BONUS": 0.5}, "rules": []}
	var conds := []
	for c in [["phase", "shooting"], ["phase", "movement"], ["phase", 3], ["round_gte", 2], ["round_gte", 4],
			["round_lte", 2], ["round_lte", 3.9], ["vp_ahead", null], ["vp_behind", null], ["vp_diff_gte", -4],
			["vp_diff_gte", 0], ["vp_diff_lte", 4], ["vp_diff_lte", 2], ["units_remaining_pct_lte", 50],
			["units_remaining_pct_lte", 40.5], ["enemy_within_inches", 9], ["enemy_within_inches", 6.4],
			["on_objective", null], ["is_melee_unit", null], ["is_vehicle", null], ["unit_points_gte", 100],
			["unit_points_gte", 200], ["mystery", 1]]:
		conds.append({"name": "cond %s %s" % [c[0], str(c[1])], "priority": conds.size(),
			"conditions": [{"type": c[0], "value": c[1]}],
			"actions": [{"type": "add", "param": "COND_HITS", "value": 1.0 + conds.size()}]})
	var all_names := []
	for n in _param_names():
		all_names.append(["f", n, SENTINEL_DEFAULT])
		all_names.append(["i", n, -7])
	var ctx := {"phase": "shooting", "round": 3, "vp_diff": -3, "units_remaining_pct": 45.0,
		"nearest_enemy_inches": 6.5, "on_objective": true, "is_melee_unit": false, "is_vehicle": false,
		"unit_points": 150}
	return [
		{"name": "defaults only", "config": {}, "profiles": [], "current_player": 1, "rules_player": 0, "context": {}, "queries": q_basic},
		{"name": "config only (int truncation, bool, string)", "config": {"EFFICIENCY_PERFECT_MATCH": 2.0, "ANTI_TANK_STRENGTH_THRESHOLD": 8.7,
			"DAMAGE_WASTE_PENALTY_HEAVY": true, "ANTI_INFANTRY_STRENGTH_CAP": "6.9", "PLANS_ENABLED": -3.5},
			"profiles": [], "current_player": 1, "rules_player": 0, "context": {}, "queries": q_basic},
		{"name": "current player's profile beats config", "config": {"EFFICIENCY_PERFECT_MATCH": 2.0},
			"profiles": [[1, {"parameters": {"EFFICIENCY_PERFECT_MATCH": 1.9, "ANTI_TANK_STRENGTH_THRESHOLD": -2.5}, "rules": []}]],
			"current_player": 1, "rules_player": 0, "context": {}, "queries": q_basic},
		{"name": "other player's profile is ignored by get_param", "config": {"EFFICIENCY_PERFECT_MATCH": 2.0},
			"profiles": [[2, {"parameters": {"EFFICIENCY_PERFECT_MATCH": 1.9}, "rules": []}]],
			"current_player": 1, "rules_player": 0, "context": {}, "queries": q_basic},
		{"name": "current_player 0 ignores profiles", "config": {},
			"profiles": [[1, {"parameters": {"EFFICIENCY_PERFECT_MATCH": 1.9}, "rules": []}]],
			"current_player": 0, "rules_player": 0, "context": {}, "queries": q_basic},
		{"name": "rules: base value from the FIRST profile (kept bug)", "config": {"ANTI_TANK_STRENGTH_THRESHOLD": 8.0},
			"profiles": [[2, other_first], [1, rules_profile]], "current_player": 1, "rules_player": 1, "context": ctx,
			"queries": q_basic + [["f", "ANTI_KEYWORD_BONUS", 1.5], ["f", "NEVER_DECLARED", 4.0], ["f", "ALSO_UNDECLARED", 4.0], ["i", "ALSO_UNDECLARED", 4]]},
		{"name": "rules: own profile first", "config": {},
			"profiles": [[1, rules_profile], [2, other_first]], "current_player": 1, "rules_player": 1,
			"context": ctx, "queries": q_basic + [["f", "ANTI_KEYWORD_BONUS", 1.5]]},
		{"name": "rules: player without profile", "config": {}, "profiles": [[2, rules_profile]],
			"current_player": 1, "rules_player": 1, "context": ctx, "queries": q_basic},
		{"name": "rules: empty context", "config": {}, "profiles": [[1, rules_profile]], "current_player": 1,
			"rules_player": 1, "context": {}, "queries": q_basic + [["f", "ANTI_KEYWORD_BONUS", 1.5]]},
		{"name": "every condition type", "config": {}, "profiles": [[1, {"parameters": {}, "rules": conds}]],
			"current_player": 1, "rules_player": 1, "context": ctx, "queries": [["f", "COND_HITS", 0.0]]},
		{"name": "every condition type, other context", "config": {}, "profiles": [[1, {"parameters": {}, "rules": conds}]],
			"current_player": 1, "rules_player": 1,
			"context": {"phase": "movement", "round": 2, "vp_diff": 5, "units_remaining_pct": 40.5,
				"nearest_enemy_inches": 9.0, "on_objective": false, "is_melee_unit": true, "is_vehicle": true, "unit_points": 200},
			"queries": [["f", "COND_HITS", 0.0]]},
		{"name": "baseline profile, every parameter", "config": {"PLANS_ENABLED": 1.0},
			"profiles": [[1, baseline]], "current_player": 1, "rules_player": 1, "context": ctx, "queries": all_names},
	]

func _resolver() -> Array:
	var out: Array = []
	for sc in _scenarios():
		var input: Dictionary = sc.duplicate(true)
		AIDM.clear_all_profiles()
		AIDM.reset_caches()
		AIDM._config_overrides = sc.config.duplicate(true)
		for pp in sc.profiles:
			AIDM.load_player_profile(int(pp[0]), pp[1])
		AIDM._current_player = int(sc.current_player)
		if int(sc.rules_player) > 0:
			AIDM.evaluate_rules(int(sc.rules_player), sc.context)
		var steps: Array = AIDM.take_thinking_steps()
		var overrides: Dictionary = AIDM._active_rule_overrides.duplicate(true)
		AIDM.take_param_reads()
		var results: Array = []
		for q in sc.queries:
			if q[0] == "i":
				results.append(AIDM.get_param_int(q[1], int(q[2])))
			else:
				results.append(AIDM.get_param(q[1], float(q[2])))
		var reads: Dictionary = AIDM.take_param_reads()
		var base := {}
		for q in sc.queries:
			base[q[1]] = AIDM._get_base_param_value(q[1])
		out.append({"input": input, "results": results, "rule_overrides": overrides,
			"thinking_steps": steps, "param_reads": reads, "base_values": base})
	return out

func _config_files() -> Dictionary:
	var user_exists := FileAccess.file_exists("user://ai_config.json")
	AIDM.load_config_overrides()
	var r := {"user_config_exists": user_exists, "overrides": AIDM._config_overrides.duplicate(true),
		"loaded": AIDM._config_loaded}
	AIDM._config_overrides = {}
	return r

# --------------------------------------------------------------------- rng --
func _rng() -> Dictionary:
	var seqs: Array = []
	for s in [0, 1, 7, 42, 1001, 1002, 123456789, 4294967296 + 7, 9007199254740993]:
		AIDM.set_ai_seed(s)
		var seq := {"seed": s, "seeded": AIDM.is_ai_seeded(), "randf": [], "randi": [], "shuffles": [], "randf_after": []}
		for i in 8:
			seq.randf.append(AIDM.ai_randf())
		for i in 4:
			seq.randi.append(AIDM.ai_randi())
		for n in [0, 1, 2, 5, 10, 17]:
			var arr := []
			for i in n:
				arr.append(i)
			AIDM.ai_shuffle(arr)
			seq.shuffles.append(arr)
		for i in 3:
			seq.randf_after.append(AIDM.ai_randf())
		seqs.append(seq)
	var board: Array = []
	for c in [[1, 1, "{}"], [3, 2, "{\"U_A\":{\"id\":\"U_A\"}}"], [5, 1, "naïve ✓ 漢字"], [0, 0, ""]]:
		board.append({"phase": c[0], "player": c[1], "units_json": c[2],
			"seed": hash("%d|%d|%s" % [c[0], c[1], c[2]])})
	AIDM.set_ai_seed(-1)
	var unseeded = AIDM.is_ai_seeded()
	return {"sequences": seqs, "board_seeds": board, "unseeded_after_minus_one": unseeded}

# ----------------------------------------------------------------- statics --
func _sentinel(v):
	match typeof(v):
		TYPE_DICTIONARY:
			return {"__sentinel": true}
		TYPE_ARRAY:
			return ["__sentinel"]
		TYPE_BOOL:
			return not v
		TYPE_INT:
			return 424242
		TYPE_FLOAT:
			return 4242.5
		TYPE_STRING:
			return "__sentinel"
		TYPE_VECTOR2:
			return Vector2(4242.0, 4243.0)
	return null

func _var_names(path: String, prefix: String) -> Array:
	var re := RegEx.new()
	re.compile("^" + prefix + "\\s+([A-Za-z_][A-Za-z_0-9]*)")
	var out: Array = []
	for line in _source_lines(path):
		var m := re.search(line)
		if m:
			out.append(m.get_string(1))
	return out

func _probe_reset(obj, names: Array, reset: Callable) -> Dictionary:
	var saved := {}
	var kinds := {}
	for n in names:
		var v = obj.get(n)
		kinds[n] = type_string(typeof(v))
		var s = _sentinel(v)
		if s == null:
			continue
		saved[n] = v
		obj.set(n, s)
	reset.call()
	var result := {}
	for n in names:
		if not saved.has(n):
			result[n] = "untested:" + kinds[n]
			continue
		var now = obj.get(n)
		result[n] = "kept" if typeof(now) == typeof(_sentinel(saved[n])) and now == _sentinel(saved[n]) else "reset"
		obj.set(n, saved[n])
	return {"types": kinds, "after": result}

func _statics() -> Dictionary:
	var names := _var_names(AIDM_PATH, "static var")
	AIDM.clear_all_profiles()
	AIDM.reset_caches()
	return {
		"names": names,
		"reset_caches": _probe_reset(AIDM, names, func(): AIDM.reset_caches()),
		"reset_army_archetype_cache": _probe_reset(AIDM, names, func(): AIDM.reset_army_archetype_cache()),
		"clear_all_profiles": _probe_reset(AIDM, names, func(): AIDM.clear_all_profiles()),
	}

func _ai_player() -> Dictionary:
	var ai = root.get_node_or_null("AIPlayer")
	if ai == null:
		return {"error": "no AIPlayer autoload"}
	var names := _var_names(AIPLAYER_PATH, "var")
	return {
		"names": names,
		"reset_runtime_state": _probe_reset(ai, names, func(): ai.reset_runtime_state()),
	}
