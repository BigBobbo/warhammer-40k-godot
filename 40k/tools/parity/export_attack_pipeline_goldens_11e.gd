extends SceneTree

# Parity oracle for the web engine's attack pipeline (checklist 2.6,
# .llm/web-migration-plan.md §3 / §10.1): the 11e attack paths the
# export_attack_goldens_11e.gd corpus does not reach. Same boards (that
# exporter's _build, matrix configurations and ABILITY_CASES are reused by
# instantiating it), same direct seeds, same pinned context, edition 11.
#
# Sections (each record lists the RulesEngine calls it made, in order, with
# every argument and result, so the web test replays the same program):
#   until_wounds   resolve_shoot_until_wounds (the networked / interactive
#                  ranged path: the staged copy, save_data_list)
#   staged_reroll  resolve_shoot_hits -> reroll_hit_die (first die that can
#                  be re-rolled: a miss, else die 0) -> resolve_shoot_wounds ->
#                  reroll_wound_die (first failed wound die, else die 0)
#   melee_interactive  resolve_melee_attacks_interactive
#   melee_staged   resolve_melee_hits -> reroll_hit_die -> resolve_melee_wounds
#                  -> reroll_wound_die
#   melee_saves_auto resolve_melee_hits -> resolve_melee_wounds ->
#                  resolve_melee_saves_auto (the staged fight auto tail)
#   swing_back     resolve_melee_attacks against a defender with ORKS IS NEVER
#                  BEATEN / DEFIANT TO THE LAST / TOO ARROGANT TO DIE
#   snap           snap_shooting_targets_11e, build_snap_assignments_11e, then
#                  resolve_shoot with those assignments (15.09)
#   overwatch      resolve_overwatch_shooting (hit_on_six true and false)
#   preview        preview_attack (no dice), with and without model_count_override
#
# Every result is deep-copied when it is recorded (later calls mutate the
# contexts in place, as in the game). board_delta: the leaf writes the calls
# made to the board they were given.
#
# Usage (from repo root; the godot shim provides xvfb):
#   export PATH="$HOME/bin:$PATH"
#   godot --headless --path 40k -s tools/parity/export_attack_pipeline_goldens_11e.gd -- \
#       --out=/abs/path/godot-attack-pipeline-goldens-11e.json [--require-clean]
#
# Pure tooling: no game code is changed, nothing is written into res://.

const FORMAT := "w40k-attack-pipeline-goldens-11e"
const FORMAT_VERSION := 1
const SEEDS := [11, 22, 33]
const CTX := "ai_defender"

var _out_path := ""
var _require_clean := false
var _done := false
var _frames := 0
var _rules = null
var _LoggingRNG = null
var _base = null  # export_attack_goldens_11e.gd, for its boards and specs

func _initialize() -> void:
	for a in OS.get_cmdline_user_args():
		var s := str(a)
		if s.begins_with("--out="):
			_out_path = s.split("=", true, 1)[1]
		elif s == "--require-clean":
			_require_clean = true
	if _out_path == "":
		_out_path = "user://parity/godot-attack-pipeline-goldens-11e.json"
	print("[AttackPipeline11e] out=%s" % _out_path)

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
	_base = load("res://tools/parity/export_attack_goldens_11e.gd").new()
	var commit: String = _base._git_commit()
	if _require_clean and commit.ends_with("-dirty"):
		push_error("[AttackPipeline11e] 40k/ has local changes (%s); refusing (--require-clean)" % commit)
		return 3
	_rules = root.get_node_or_null("RulesEngine")
	if _rules == null:
		push_error("[AttackPipeline11e] RulesEngine autoload missing")
		return 2
	_LoggingRNG = load("res://tools/parity/attack_golden_rng.gd")
	var harness_edition: int = GameConstants.edition
	GameConstants.edition = 11
	var tm = root.get_node_or_null("TerrainManager")
	if tm != null:
		tm.terrain_features = []
	if _rules.RNGService.test_mode_seed != -1:
		push_error("[AttackPipeline11e] RNGService.test_mode_seed is set")
		return 2
	var ss = root.get_node_or_null("SettingsService")
	if ss != null:
		ss.auto_allocate_wounds = false

	var ranged_specs: Array = []
	var melee_specs: Array = []
	for cfg in _base.RANGED_CONFIGS:
		ranged_specs.append({"id": "ranged." + _base._cfg_id(cfg), "kind": "ranged", "rules": cfg})
	for cfg in _base.MELEE_CONFIGS:
		melee_specs.append({"id": "melee." + _base._cfg_id(cfg), "kind": "melee", "rules": cfg})
	for spec in _base.ABILITY_CASES:
		var full: Dictionary = _base._deep_merge(_base.ABILITY_DEFAULTS[spec.kind], spec)
		if str(full.kind) == "melee":
			melee_specs.append(full)
		else:
			ranged_specs.append(full)

	var cases: Array = []
	for spec in ranged_specs:
		for seed in SEEDS:
			cases.append(_case("until_wounds", spec, seed))
			cases.append(_case("staged_reroll", spec, seed))
	for spec in melee_specs:
		for seed in SEEDS:
			cases.append(_case("melee_interactive", spec, seed))
			cases.append(_case("melee_staged", spec, seed))
			cases.append(_case("melee_saves_auto", spec, seed))
	for spec in _swing_back_specs():
		for seed in SEEDS:
			cases.append(_case("swing_back", spec, seed))
	for spec in _snap_specs():
		for seed in SEEDS:
			cases.append(_case("snap", spec, seed))
	for cfg in _base.RANGED_CONFIGS:
		for seed in SEEDS:
			for six in [true, false]:
				var ow := {"id": "ranged." + _base._cfg_id(cfg), "kind": "ranged", "rules": cfg, "hit_on_six": six,
					"target_models_all": {"wounds": 1, "current_wounds": 1}, "weapon": {"attacks": "6"}}
				cases.append(_case("overwatch", ow, seed))
	for spec in ranged_specs:
		cases.append(_case("preview", spec, 0))

	var incomplete: Array = []
	var by_section := {}
	for c in cases:
		by_section[c.section] = int(by_section.get(c.section, 0)) + 1
		if c.has("rng") and not c.rng.log_complete:
			incomplete.append(c.key)
	var doc := {
		"format": FORMAT,
		"version": FORMAT_VERSION,
		"godot_version": Engine.get_version_info().get("string", ""),
		"git_commit": commit,
		"edition": 11,
		"generator": "40k/tools/parity/export_attack_pipeline_goldens_11e.gd",
		"seeds": SEEDS,
		"context": {
			"edition": 11, "harness_edition_before": harness_edition, "defender": CTX,
			"terrain": "TerrainManager.terrain_features cleared unless a case sets context_overrides.terrain_features",
			"los_memo": "RulesEngine.clear_los_memo() before every case",
		},
		"stats": {"cases": cases.size(), "by_section": by_section, "rng_logs_incomplete": incomplete},
		"cases": cases,
	}
	var out := PackedStringArray()
	_base._json(doc, out)
	var text := "".join(out) + "\n"
	var abs_out := ProjectSettings.globalize_path(_out_path) if _out_path.begins_with("user://") or _out_path.begins_with("res://") else _out_path
	DirAccess.make_dir_recursive_absolute(abs_out.get_base_dir())
	var f := FileAccess.open(abs_out, FileAccess.WRITE)
	if f == null:
		push_error("[AttackPipeline11e] cannot write %s" % abs_out)
		return 2
	f.store_string(text)
	f.close()
	print("[AttackPipeline11e] wrote %s (%d bytes): %s incomplete_logs=%d" % [abs_out, text.length(), str(by_section), incomplete.size()])
	_base.free()
	if not incomplete.is_empty():
		push_error("[AttackPipeline11e] RNG capture incomplete: %s" % str(incomplete))
		return 1
	return 0

# -- extra boards ----------------------------------------------------------------

## Swing-back: the melee board, the defender armed and flagged, enough attacks
## to kill models. Modes: always (ORKS IS NEVER BEATEN), defiant, too_arrogant
## (with and without an active Waaagh!).
func _swing_back_specs() -> Array:
	var armed := {"weapons": [{"name": "Defender Choppa", "type": "Melee", "range": "Melee", "attacks": "2",
		"weapon_skill": "3", "strength": "4", "ap": "0", "damage": "1", "special_rules": ""}]}
	var base := {"kind": "melee", "rules": "", "weapon": {"attacks": "6", "damage": "2"}, "target_meta": armed}
	var out: Array = []
	for m in [["never_beaten", {"effect_swing_back_before_remove": true}],
			["defiant", {"effect_defiant_to_the_last": true}],
			["too_arrogant", {"effect_too_arrogant_to_die": true}],
			["too_arrogant_waaagh", {"effect_too_arrogant_to_die": true, "waaagh_active": true}]]:
		var s: Dictionary = base.duplicate(true)
		s["id"] = "swing_back." + str(m[0])
		s["target_flags"] = m[1]
		out.append(s)
	return out

## Snap shooting: the ranged board plus a far enemy unit (beyond 24") and an
## enemy unit engaged with a friendly unit, so the target list filters.
func _snap_specs() -> Array:
	var out: Array = []
	for cfg in ["", "lethal hits", "torrent", "rapid fire 1", "pistol"]:
		out.append({"id": "snap." + _base._cfg_id(cfg), "kind": "ranged", "rules": cfg, "snap_extra": true})
	return out

func _add_snap_units(board: Dictionary) -> void:
	var far_models: Array = []
	for i in 3:
		far_models.append({"id": "mf%d" % i, "position": {"x": 1200.0, "y": float(i * 35)}, "base_mm": 32,
			"base_type": "circular", "alive": true, "wounds": 1, "current_wounds": 1})
	board.units["U_FAR"] = {"id": "U_FAR", "owner": 2, "flags": {},
		"meta": {"name": "Far Targets", "keywords": ["INFANTRY"], "stats": {"toughness": 3, "save": 5, "wounds": 1}},
		"models": far_models}
	var near_models: Array = []
	for i in 2:
		near_models.append({"id": "mn%d" % i, "position": {"x": 400.0, "y": float(400 + i * 35)}, "base_mm": 32,
			"base_type": "circular", "alive": true, "wounds": 1, "current_wounds": 1})
	board.units["U_NEAR2"] = {"id": "U_NEAR2", "owner": 2, "flags": {},
		"meta": {"name": "Second Targets", "keywords": ["INFANTRY"], "stats": {"toughness": 3, "save": 5, "wounds": 1}},
		"models": near_models}
	var friend_models: Array = []
	for i in 2:
		friend_models.append({"id": "mfr%d" % i, "position": {"x": 400.0, "y": float(440 + i * 35)}, "base_mm": 32,
			"base_type": "circular", "alive": true, "wounds": 1, "current_wounds": 1})
	board.units["U_FRIEND"] = {"id": "U_FRIEND", "owner": 1, "flags": {},
		"meta": {"name": "Friends", "keywords": ["INFANTRY"], "stats": {"toughness": 3, "save": 5, "wounds": 1}},
		"models": friend_models}

# -- one case ----------------------------------------------------------------------

func _case(section: String, spec: Dictionary, seed: int) -> Dictionary:
	var full_spec := spec.duplicate(true)
	if spec.has("merge"):
		full_spec = _base._deep_merge(full_spec, spec.merge)
		full_spec.erase("merge")
	var built: Dictionary = _base._build(full_spec)
	var board: Dictionary = built.board
	var action: Dictionary = built.action
	if full_spec.get("snap_extra", false):
		_add_snap_units(board)
	var overrides := {}
	var ai = root.get_node_or_null("AIPlayer")
	if ai != null:
		ai.enabled = true
		ai.ai_players = {1: true, 2: true}
	_rules.clear_los_memo()
	var tm = root.get_node_or_null("TerrainManager")
	if str(full_spec.get("terrain", "")) == "area_on_targets" and tm != null:
		tm._add_terrain_piece("golden_area", Vector2(200, 105), Vector2(120, 330), tm.HeightCategory.LOW, 0.0, "area", [])
		overrides["terrain_features"] = tm.terrain_features.duplicate(true)
	var board_in: Dictionary = board.duplicate(true)
	var action_in: Dictionary = action.duplicate(true)
	var rng = _LoggingRNG.new(seed)
	var steps: Array = []
	var actor_id := str(action.get("actor_unit_id", ""))
	match section:
		"until_wounds":
			steps.append(_step("resolve_shoot_until_wounds", [], _rules.resolve_shoot_until_wounds(action, board, rng)))
		"staged_reroll":
			var h: Dictionary = _rules.resolve_shoot_hits(action, board, rng)
			steps.append(_step("resolve_shoot_hits", [], h))
			var hc: Dictionary = h.get("hit_context", {})
			if not hc.is_empty():
				var hi := _pick_die(hc.get("hit_evals", []), "is_hit")
				if hi >= 0:
					steps.append(_step("reroll_hit_die", [hi], _rules.reroll_hit_die(hc, hi, rng)))
				var w: Dictionary = _rules.resolve_shoot_wounds(hc, board, rng)
				steps.append(_step("resolve_shoot_wounds", [], w))
				var wc: Dictionary = w.get("wound_context", {})
				if not wc.is_empty():
					var wi := _pick_die(wc.get("wound_evals", []), "is_wound")
					if wi >= 0:
						steps.append(_step("reroll_wound_die", [wi], _rules.reroll_wound_die(wc, wi, board, rng)))
		"melee_interactive":
			steps.append(_step("resolve_melee_attacks_interactive", [], _rules.resolve_melee_attacks_interactive(action, board, rng)))
		"melee_staged":
			var h: Dictionary = _rules.resolve_melee_hits(action, board, rng)
			steps.append(_step("resolve_melee_hits", [], h))
			var hc: Dictionary = h.get("hit_context", {})
			if not hc.is_empty() and not h.get("early_exit", false):
				var hi := _pick_die(hc.get("hit_evals", []), "is_hit")
				if hi >= 0:
					steps.append(_step("reroll_hit_die", [hi], _rules.reroll_hit_die(hc, hi, rng)))
				var w: Dictionary = _rules.resolve_melee_wounds(hc, board, rng)
				steps.append(_step("resolve_melee_wounds", [], w))
				var wc: Dictionary = w.get("wound_context", {})
				if not wc.is_empty():
					var wi := _pick_die(wc.get("wound_evals", []), "is_wound")
					if wi >= 0:
						steps.append(_step("reroll_wound_die", [wi], _rules.reroll_wound_die(wc, wi, board, rng)))
		"melee_saves_auto":
			var h: Dictionary = _rules.resolve_melee_hits(action, board, rng)
			steps.append(_step("resolve_melee_hits", [], h))
			var hc: Dictionary = h.get("hit_context", {})
			if not hc.is_empty() and not h.get("early_exit", false) and not h.get("no_hits", true):
				var w: Dictionary = _rules.resolve_melee_wounds(hc, board, rng)
				steps.append(_step("resolve_melee_wounds", [], w))
				if not w.get("no_wounds", false):
					steps.append(_step("resolve_melee_saves_auto", [], _rules.resolve_melee_saves_auto(hc, w.get("wound_result", {}), board, rng)))
		"swing_back":
			steps.append(_step("resolve_melee_attacks", [], _rules.resolve_melee_attacks(action, board, rng)))
		"snap":
			var targets: Array = _rules.snap_shooting_targets_11e(actor_id, board)
			steps.append(_step("snap_shooting_targets_11e", [actor_id], targets))
			if not targets.is_empty():
				var tid := str(targets[0].unit_id)
				var assigns: Array = _rules.build_snap_assignments_11e(actor_id, tid, board)
				steps.append(_step("build_snap_assignments_11e", [actor_id, tid], assigns))
				if not assigns.is_empty():
					var snap_action := {"type": "SHOOT", "actor_unit_id": actor_id,
						"payload": {"assignments": assigns, "shooting_type": "snap"}}
					steps.append(_step("resolve_shoot", [snap_action], _rules.resolve_shoot(snap_action, board, rng)))
		"overwatch":
			var six := bool(full_spec.get("hit_on_six", true))
			steps.append(_step("resolve_overwatch_shooting", [actor_id, "U_TARGET", six],
				_rules.resolve_overwatch_shooting(actor_id, "U_TARGET", board, rng, six)))
		"preview":
			var wid := str(action.payload.assignments[0].weapon_id)
			var tid := str(action.payload.assignments[0].target_unit_id)
			steps.append(_step("preview_attack", [actor_id, tid, wid, {}], _rules.preview_attack(actor_id, tid, wid, board, {})))
			steps.append(_step("preview_attack", [actor_id, tid, wid, {"model_count_override": 2}],
				_rules.preview_attack(actor_id, tid, wid, board, {"model_count_override": 2})))
	var key := "%s|%s|seed%d" % [section, str(spec.id), seed]
	if ai != null:
		ai.enabled = false
		ai.ai_players = {}
	if tm != null:
		tm.terrain_features = []
	_rules.clear_los_memo()
	var rec := {
		"key": key, "section": section, "id": str(spec.id), "seed": seed, "context": CTX,
		"input": {"board": board_in, "action": action_in},
		"steps": steps,
		"board_delta": _base._delta(board_in, board, ""),
	}
	if section != "preview":
		rec["rng"] = _base._rng_record(rng, seed)
	if not overrides.is_empty():
		rec["context_overrides"] = overrides
	return rec

## The die a Command Re-roll would pick: the first die not already re-rolled
## that failed (`flag` false), else the first not re-rolled; -1 when none.
func _pick_die(evals: Array, flag: String) -> int:
	for i in evals.size():
		if not evals[i].get("rerolled", false) and not evals[i].get(flag, false):
			return i
	for i in evals.size():
		if not evals[i].get("rerolled", false):
			return i
	return -1

func _step(call: String, args: Array, result) -> Dictionary:
	return {"call": call, "args": args.duplicate(true), "result": result.duplicate(true) if (result is Dictionary or result is Array) else result}
