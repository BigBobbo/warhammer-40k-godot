extends SceneTree

# Parity oracle for the setup-phase slice of web/packages/ai (checked by
# web/packages/ai/test/setup-goldens.test.ts):
#   eval/objectives.ts   AIDecisionMaker._evaluate_all_objectives (8912-9420)
#   phases/formations.ts _decide_formations and its scorers (4223-5051)
#   phases/scout.ts      _decide_scout and its helpers (5853-6265)
# The deployment / reserves / first-turn roll-off deciders already have a
# whole-game oracle (the recorded replay bundles, test/setup-oracle.test.ts);
# the predeploy bundles never reach these three, so they are driven here on
# the bundles' own states.
#
# Calls Godot's REAL static functions. Inputs are the committed replay bundles
# (web/packages/engine/test/fixtures/replay/*.json.gz): the TS test reads the
# same states from the same files, so states are not repeated in the golden.
# Each case states its bundle and snapshot key; synthetic inputs (available
# action lists, scout abilities, awareness rules, a transport) are recorded.
#
#   objectives  per (bundle, snapshot, player, variant): the evaluations, the
#               VP-stakes line and the parameter reads. Variants: "base"
#               (shipped config), "fixes" (FIX_OBJ_AREA_REACH, FIX_SECURED_AWARE,
#               FIX_EOG_TIMING = 1), "vp" (synthetic primary / secondary
#               awareness rules so the VP price has every rule type to price).
#   formations  per (bundle initial snapshot, player): a FORMATIONS action list
#               built like FormationsPhase offers it (attachments, reserves,
#               warlord, confirm), then _decide_formations called until it
#               confirms, applying each declaration to the list; plus every
#               reserves / embarkation / pairing score and one synthetic
#               transport load.
#   plans       PlanValidator.validate_plan of every shipped plan (alone, and
#               with its army file's units, as the plan browser badge does), and
#               PlanManager.find_plan_match_for per (bundle, player) on the
#               initial state (the auto-match the AI runs; user:// must hold no
#               plans).
#   scout       per (bundle, mid-game snapshot, player, unit on the board):
#               _find_best_scout_objective, _compute_scout_movement at 6" and
#               9", and _decide_scout with the unit given a Scout ability.
#
# Usage (from the repo root; clean 40k/ tree, decision 9):
#   export PATH="$HOME/bin:$PATH"
#   godot --headless --path 40k -s tools/parity/export_ai_setup_goldens.gd -- \
#       --bundles=$PWD/web/packages/engine/test/fixtures/replay --out=/abs/godot-ai-setup.json [--allow-dirty] [--only=<bundle prefix>]
#   gzip -9 -n -c /abs/godot-ai-setup.json > web/packages/ai/test/fixtures/godot-ai-setup.json.gz
#
# Pure tooling: changes no game behaviour, writes nothing into res://.

const Lib := preload("res://tools/parity/data_goldens_lib.gd")
const FORMAT := "w40k-ai-setup-goldens"
const FORMAT_VERSION := 1
const FIXES := {"FIX_OBJ_AREA_REACH": 1.0, "FIX_SECURED_AWARE": 1.0, "FIX_EOG_TIMING": 1.0}
const SCOUT_SNAPSHOTS := ["50"]
const SCOUT_UNITS_PER_PLAYER := 6

var _out := ""
var _bundles_dir := ""
var _allow_dirty := false
var _only := ""
var _frames := 0
var _done := false
var AIDM
var gs
var tm
var mm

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
	if _out == "":
		_out = ProjectSettings.globalize_path("user://parity/godot-ai-setup.json")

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
		push_error("[AiSetup] 40k/ has tracked changes: commit first or pass --allow-dirty")
		return 3
	if _bundles_dir == "":
		push_error("[AiSetup] --bundles=<dir of replay bundles> is required")
		return 2
	GameConstants.edition = 11
	AIDM = load("res://scripts/AIDecisionMaker.gd")
	gs = root.get_node("GameState")
	tm = root.get_node("TerrainManager")
	mm = root.get_node("MissionManager")
	mm.control_cache_enabled = false
	var t0 := Time.get_ticks_msec()

	var files: Array = []
	var d := DirAccess.open(_bundles_dir)
	if d == null:
		push_error("[AiSetup] cannot open %s" % _bundles_dir)
		return 2
	for f in d.get_files():
		if str(f).ends_with(".json.gz") and (_only == "" or str(f).begins_with(_only)):
			files.append(str(f))
	files.sort()

	var objectives: Array = []
	var formations: Array = []
	var scout: Array = []
	var plans := {"validate": [], "match": []}
	var PM = load("res://scripts/PlanManager.gd")
	var PV = load("res://scripts/PlanValidator.gd")
	for entry in PM.list_plans():
		var plan: Dictionary = entry["plan"]
		var army_file := str(plan.get("keys", {}).get("army_file", ""))
		plans.validate.append({"path": entry["path"], "source": entry["source"], "name": entry["name"],
			"alone": PV.validate_plan(plan), "with_army": PV.validate_plan(plan, {"units": PM.army_units_for_file(army_file)}),
			"badge": entry["metadata"]})
	# Mutations of the first shipped plan, recorded inline: every validator error / warning path.
	var base_entry: Dictionary = PM.list_plans()[0]
	var base_army := {"units": PM.army_units_for_file(str(base_entry.plan.get("keys", {}).get("army_file", "")))}
	plans["mutations"] = []
	for mu in _plan_mutations(base_entry.plan):
		plans.mutations.append({"label": mu[0], "plan": mu[1], "alone": PV.validate_plan(mu[1]), "with_army": PV.validate_plan(mu[1], base_army)})
	for f in files:
		var b = _read_gz_json(_bundles_dir.path_join(f))
		if not (b is Dictionary):
			push_error("[AiSetup] cannot read %s" % f)
			return 2
		var codex_free := str(f).begins_with("cf_")
		var snaps: Dictionary = b.get("snapshots", {})
		var keys: Array = snaps.keys()
		keys.sort_custom(func(x, y): return int(x) < int(y))
		# Codex-free games: every 3rd snapshot (every 6th also with the fix / VP
		# variants); codex games: the initial state (all variants) and every 8th.
		var obj_keys: Array = ["initial"]
		for i in range(keys.size()):
			if (codex_free and i % 3 == 1) or (not codex_free and i % 8 == 4):
				obj_keys.append(str(keys[i]))
		for j in range(obj_keys.size()):
			var k: String = obj_keys[j]
			var st: Dictionary = b.get("initial_snapshot", {}) if k == "initial" else snaps[k]
			for p in [1, 2]:
				for variant in ["base", "fixes", "vp"]:
					if variant != "base" and k != "initial" and not (codex_free and j % 2 == 1):
						continue
					objectives.append(_objectives_case(f, k, st, p, variant))
		var init: Dictionary = b.get("initial_snapshot", {})
		for p in [1, 2]:
			formations.append(_formations_case(f, init, p))
			var snap_m := _setup(init)
			var m: Dictionary = PM.find_plan_match_for(p, snap_m)
			var row := {"bundle": f, "player": p, "identity": PM.resolve_game_identity(p, snap_m)}
			if not m.is_empty():
				row["match"] = {"name": m.name, "path": m.path, "source": m.source, "rank": m.rank, "reason": m.reason, "warnings": m.warnings}
			plans.match.append(row)
		for k in SCOUT_SNAPSHOTS:
			if not snaps.has(k):
				continue
			for p in [1, 2]:
				scout.append_array(_scout_cases(f, k, snaps[k], p))
		print("[AiSetup] %s: objectives=%d formations=%d scout=%d (%d ms)" % [f, objectives.size(), formations.size(), scout.size(), Time.get_ticks_msec() - t0])

	var doc := {
		"format": FORMAT,
		"version": FORMAT_VERSION,
		"generated_by": "40k/tools/parity/export_ai_setup_goldens.gd",
		"godot_version": Engine.get_version_info().get("string", ""),
		"git_commit": Lib.git_commit(),
		"edition": 11,
		"bundles": files,
		"fixes": FIXES,
		"notes": "States come from the named replay bundle (initial_snapshot or snapshots[key]) with units iterated in sorted key order and board.terrain_features as TerrainManager.terrain_features. AI statics are reset (reset_caches, clear_all_profiles, load_config_overrides) before every case.",
		"objectives": objectives,
		"formations": formations,
		"scout": scout,
		"plans": plans,
	}
	var text := Lib.to_json(doc)
	if not Lib.write_text(_out, text):
		return 2
	print("[AiSetup] wrote %s (%d bytes): objectives=%d formations=%d scout=%d in %d ms" % [_out, text.length(), objectives.size(), formations.size(), scout.size(), Time.get_ticks_msec() - t0])
	return 0

# ------------------------------------------------------------------- plans

func _plan_mutations(plan: Dictionary) -> Array:
	var out: Array = []
	var m: Dictionary
	m = plan.duplicate(true); m["format"] = "nope"; m["version"] = 2; m["name"] = "  "; out.append(["envelope", m])
	m = plan.duplicate(true); m.erase("version"); m["keys"] = "x"; out.append(["keys_not_dict", m])
	m = plan.duplicate(true); m.keys["deployment_zone_id"] = "no_such_zone"; m.keys["terrain_layout_id"] = "no_such_layout"; out.append(["unknown_zone_layout", m])
	m = plan.duplicate(true); m.keys["army_file"] = ""; m.keys["deployment_zone_id"] = ""; out.append(["missing_keys", m])
	m = plan.duplicate(true); m.deployment.order.append(m.deployment.order[0]); m.deployment.order.append(""); m.deployment.order.append("U_NOT_PLACED"); out.append(["order_dupes", m])
	m = plan.duplicate(true)
	var pl: Dictionary = m.deployment.placements[0]
	pl.models_inches[0] = [-1.0, 70.0]
	pl.models_inches.append("bad")
	m.deployment.placements.append(pl.duplicate(true))
	m.deployment.placements.append({"unit": "U_UNPLACED_X", "models_inches": [[22.0, 30.0], [40.0, 58.0]]})
	m.deployment.placements.append({"unit": "", "models_inches": []})
	m.deployment.placements.append(5)
	out.append(["placements", m])
	m = plan.duplicate(true)
	var placed_uid := str(m.deployment.placements[0].unit)
	m.deployment["reserves"] = [{"unit": "U_RES_A", "arrival_round": 4}, {"unit": "U_RES_A", "arrival_round": 2}, {"unit": "U_RES_B"}, {"arrival_round": 2}, 3, {"unit": placed_uid, "arrival_round": 2}]
	out.append(["reserves", m])
	m = plan.duplicate(true)
	m.deployment["embarkations"] = [{"unit": "A", "transport": "A"}, {"unit": "A", "transport": "T"}, {"unit": "", "transport": "T"}, "x"]
	m.deployment["attachments"] = [{"character": "C", "bodyguard": "C"}, {"character": "C", "bodyguard": "B"}, {"character": "", "bodyguard": "B"}, 1]
	out.append(["embark_attach", m])
	m = plan.duplicate(true)
	m["earmarks"] = [{"unit": "U_E1", "verb": "TRADE"}, {"unit": "U_E2", "verb": "DANCE"}, {"unit": "U_E3", "verb": "HOLD_OBJECTIVE"}, {"unit": "U_E3", "verb": "SCREEN"},
		{"unit": "U_E4", "verb": "RESERVE_UNTIL"}, {"unit": "U_E5", "verb": "RESERVE_UNTIL", "round": 7}, {"unit": "U_E6"}, {"verb": "SCREEN"}, "x"]
	out.append(["earmarks", m])
	m = plan.duplicate(true)
	m.deployment["reserves"] = [{"unit": "U_STOMPA_A", "arrival_round": 2}]
	m["earmarks"] = [{"unit": "U_STOMPA_A", "verb": "RESERVE_UNTIL", "round": 3}]
	m["profile_fragment"] = {"parameters": [], "rules": {}}
	out.append(["reserve_until_mismatch", m])
	m = plan.duplicate(true)
	var all_res: Array = []
	for uid in ["U_STOMPA_A", "U_WARBIKERS_A", "U_WARBIKERS_B", "U_WARBIKERS_C", "U_WARBIKERS_D", "U_STORMBOYZ_A", "U_STORMBOYZ_B", "U_STORMBOYZ_C", "U_STORMBOYZ_D", "U_GRETCHIN_A"]:
		all_res.append({"unit": uid, "arrival_round": 2})
	m.deployment["reserves"] = all_res
	m.deployment["placements"] = []
	m.deployment["attachments"] = [{"character": "U_MEK_A", "bodyguard": "U_STOMPA_A"}, {"character": "U_GRETCHIN_B", "bodyguard": "U_WARBIKERS_A"}, {"character": "U_DEFFKILLA_WARTRIKE_A", "bodyguard": "U_WAZDAKKA_GUTSMEK_A"}]
	out.append(["reserves_caps_and_attachments", m])
	m = plan.duplicate(true)
	m.deployment.placements[0]["unit"] = "U_RENAMED"
	m.deployment.placements[0]["unit_name"] = "Stompa"
	m.deployment.placements[1]["unit"] = "U_RENAMED_2"
	m.deployment.placements[1]["unit_name"] = "Warbikers"
	m.deployment.placements[1]["role_fallback"] = "screen"
	if m.deployment.placements.size() > 2:
		m.deployment.placements[2]["unit"] = "U_RENAMED_3"
	var spread: Array = []
	for i in range(m.deployment.placements[0].models_inches.size()):
		spread.append([2.0 + 6.0 * i, 2.0])
	m.deployment.placements[0]["models_inches"] = spread
	out.append(["coverage_names", m])
	return out

# ------------------------------------------------------------------- state

func _read_gz_json(path: String):
	var bytes := FileAccess.get_file_as_bytes(path)
	if bytes.is_empty():
		return null
	var raw := bytes.decompress_dynamic(-1, FileAccess.COMPRESSION_GZIP)
	return JSON.parse_string(raw.get_string_from_utf8())

## Put `src` into GameState / TerrainManager / MissionManager (fresh deep copies)
## and return the snapshot the AI is handed (a deep copy of that state).
func _setup(src: Dictionary) -> Dictionary:
	var st: Dictionary = src.duplicate(true)
	var sorted_units := {}
	var ukeys: Array = st.get("units", {}).keys()
	ukeys.sort()
	for k in ukeys:
		sorted_units[k] = st.units[k]
	st["units"] = sorted_units
	var feats = gs._restore_terrain_types(st.get("board", {}).get("terrain_features", []))
	st.board["terrain_features"] = feats
	gs.state = st
	tm.terrain_features = feats.duplicate(true)
	var dump = st.get("mission_manager", {})
	mm.load_state((dump if dump is Dictionary else {}).duplicate(true))
	mm.objective_contested_state = {}
	mm.invalidate_control_cache()
	return st.duplicate(true)

func _reset_ai(overrides: Dictionary = {}) -> void:
	AIDM.reset_caches()
	AIDM.clear_all_profiles()
	AIDM.load_config_overrides()
	for k in overrides:
		AIDM._config_overrides[k] = overrides[k]

## Synthetic awareness for the "vp" variant: every rule type the VP price knows.
func _vp_awareness(player: int) -> Dictionary:
	var rules: Array = [
		{"type": "per_objective", "vp_per": 3, "when": "command", "exclude_home": true, "require_hold_home": player == 1},
		{"type": "hold_min", "vp": 5, "min": 2, "when": "command", "exclude_home": player == 2},
		{"type": "hold_more", "vp": 4, "when": "end_of_turn"},
		{"type": "hold_enemy_home", "vp": 6},
		{"type": "hold_central_plus_nml", "vp": 4},
		{"type": "hold_new", "vp": 2.5},
	]
	return {"card_name": "synthetic", "vp_rules": rules, "eog_withheld": [{"type": "hold_central", "vp": 8, "when": "end_of_battle"}]}

func _vp_secondary(player: int) -> Dictionary:
	return {"vp_objective_hints": [
		# Floats, like every producer in _build_secondary_awareness (:24168-24265).
		{"kind": "enemy_home", "vp": 5.0, "card": "Behind Enemy Lines"},
		{"kind": "nml", "vp": 2.0, "card": "Area Denial"},
		{"kind": "central" if player == 1 else "home", "vp": 3.0, "card": "Synthetic"},
	]}

# -------------------------------------------------------------- objectives

func _objectives_case(f: String, key: String, src: Dictionary, player: int, variant: String) -> Dictionary:
	var snap := _setup(src)
	_reset_ai(FIXES if variant == "fixes" else {})
	var round_n := int(snap.get("meta", {}).get("battle_round", 1))
	var vp_input := {}
	if variant == "vp" or variant == "fixes":
		vp_input = {"primary": _vp_awareness(player), "secondary": _vp_secondary(player)}
		if player == 1:
			AIDM._primary_awareness_p1 = vp_input.primary.duplicate(true)
			AIDM._secondary_awareness_p1 = vp_input.secondary.duplicate(true)
		else:
			AIDM._primary_awareness_p2 = vp_input.primary.duplicate(true)
			AIDM._secondary_awareness_p2 = vp_input.secondary.duplicate(true)
	AIDM._current_player = player
	var objs: Array = AIDM._get_objectives(snap)
	var enemies: Dictionary = AIDM._get_enemy_units(snap, player)
	var friendly: Dictionary = AIDM._get_units_for_player(snap, player)
	var evals: Array = AIDM._evaluate_all_objectives(snap, objs, player, enemies, friendly, round_n)
	var reads := {}
	for k in AIDM._param_reads:
		reads[k] = AIDM._param_reads[k]
	var helpers := {}
	# Per-unit helper values over the same state (the assignment slice reuses them).
	for uid in friendly:
		var u: Dictionary = friendly[uid]
		var row := {"alive_oc": AIDM._unit_alive_oc(u, 1), "presence": AIDM._unit_objective_presence(u, snap, objs), "gaps": []}
		for op in objs:
			row.gaps.append(AIDM._unit_gap_to_objective_px(u, op))
		helpers[uid] = row
	return {"bundle": f, "snapshot": key, "player": player, "variant": variant, "round": round_n,
		"vp_input": vp_input, "evaluations": evals, "vp_stakes_line": AIDM._last_vp_stakes_line,
		"param_reads": reads, "helpers": helpers}

# -------------------------------------------------------------- formations

func _kw_upper(u: Dictionary) -> Array:
	var out: Array = []
	for k in u.get("meta", {}).get("keywords", []):
		out.append(str(k).to_upper())
	return out

func _has_deep_strike(u: Dictionary) -> bool:
	for ab in u.get("meta", {}).get("abilities", []):
		var n := str(ab.get("name", "")) if ab is Dictionary else str(ab)
		if n == "Deep Strike":
			return true
	return false

## A FORMATIONS action list like FormationsPhase.get_available_actions offers it.
func _formations_actions(snap: Dictionary, player: int) -> Array:
	var units: Dictionary = snap.get("units", {})
	var out: Array = []
	for cid in units:
		var c: Dictionary = units[cid]
		if int(c.get("owner", 0)) != player or not ("CHARACTER" in _kw_upper(c)):
			continue
		var can_lead: Array = c.get("meta", {}).get("leader_data", {}).get("can_lead", [])
		if can_lead.is_empty():
			continue
		for bid in units:
			var bg: Dictionary = units[bid]
			if int(bg.get("owner", 0)) != player or bid == cid:
				continue
			var bkw := _kw_upper(bg)
			if "CHARACTER" in bkw:
				continue
			var leads := false
			for k in can_lead:
				if str(k).to_upper() in bkw:
					leads = true
			if leads:
				out.append({"type": "DECLARE_LEADER_ATTACHMENT", "character_id": cid, "bodyguard_id": bid, "player": player})
	for uid in units:
		var u: Dictionary = units[uid]
		if int(u.get("owner", 0)) != player:
			continue
		out.append({"type": "DECLARE_RESERVES", "unit_id": uid, "reserve_type": "strategic_reserves", "player": player, "attached_character_ids": []})
		if _has_deep_strike(u):
			out.append({"type": "DECLARE_RESERVES", "unit_id": uid, "reserve_type": "deep_strike", "player": player, "attached_character_ids": []})
	for uid in units:
		var u: Dictionary = units[uid]
		if int(u.get("owner", 0)) == player and "CHARACTER" in _kw_upper(u):
			out.append({"type": "DESIGNATE_WARLORD", "unit_id": uid, "player": player})
	out.append({"type": "CONFIRM_FORMATIONS", "player": player})
	return out

## Apply a declaration to the synthetic list (and the snapshot) the way the phase would offer the next list.
func _formations_apply(snap: Dictionary, actions: Array, decision: Dictionary) -> Array:
	var t := str(decision.get("type", ""))
	var out: Array = []
	match t:
		"DECLARE_LEADER_ATTACHMENT":
			var cid := str(decision.get("character_id", ""))
			var bid := str(decision.get("bodyguard_id", ""))
			for a in actions:
				if a.type == "DECLARE_LEADER_ATTACHMENT" and str(a.character_id) == cid:
					continue
				if a.type == "DECLARE_RESERVES" and str(a.unit_id) == cid:
					continue
				var a2: Dictionary = a.duplicate(true)
				if a2.type == "DECLARE_RESERVES" and str(a2.unit_id) == bid:
					a2.attached_character_ids.append(cid)
				out.append(a2)
		"DECLARE_RESERVES":
			var uid := str(decision.get("unit_id", ""))
			for a in actions:
				if a.type == "DECLARE_RESERVES" and str(a.unit_id) == uid:
					continue
				if a.type == "DECLARE_LEADER_ATTACHMENT" and (str(a.character_id) == uid or str(a.bodyguard_id) == uid):
					continue
				out.append(a.duplicate(true))
			out.append({"type": "UNDECLARE_RESERVES", "unit_id": uid, "player": decision.get("player", 0),
				"attached_character_ids": decision.get("attached_character_ids", []).duplicate()})
		"DESIGNATE_WARLORD":
			snap.units[str(decision.unit_id)].meta["is_warlord"] = true
			for a in actions:
				if a.type != "DESIGNATE_WARLORD":
					out.append(a.duplicate(true))
		_:
			out = actions.duplicate(true)
	return out

func _formations_case(f: String, src: Dictionary, player: int) -> Dictionary:
	var snap := _setup(src)
	_reset_ai()
	AIDM._current_player = player
	var actions := _formations_actions(snap, player)
	var first_actions: Array = actions.duplicate(true)
	var steps: Array = []
	for i in range(12):
		var given: Array = actions.duplicate(true)
		var decision: Dictionary = AIDM._decide_formations(snap, given, player)
		steps.append({"decision": decision, "available_after": given})
		if decision.is_empty() or str(decision.get("type", "")) == "CONFIRM_FORMATIONS":
			break
		actions = _formations_apply(snap, actions, decision)
	# Scores over the initial state.
	var snap0 := _setup(src)
	_reset_ai()
	AIDM._current_player = player
	var units: Dictionary = snap0.get("units", {})
	var res_scores := {}
	var embark_scores := {}
	var transport := {}
	for uid in units:
		var u: Dictionary = units[uid]
		if int(u.get("owner", 0)) != player:
			continue
		var t1 := {}
		var t2 := {}
		res_scores[uid] = {
			"strategic_reserves": AIDM._score_unit_for_reserves(u, uid, "strategic_reserves", snap0, player, t1), "sr_terms": t1,
			"deep_strike": AIDM._score_unit_for_reserves(u, uid, "deep_strike", snap0, player, t2), "ds_terms": t2,
			"max_range": AIDM._get_max_weapon_range(u),
		}
		var n := 0
		for m in u.get("models", []):
			if m.get("alive", true):
				n += 1
		embark_scores[uid] = AIDM._score_unit_for_embarkation(u, uid, n, {}, units)
		if transport.is_empty() and ("VEHICLE" in _kw_upper(u)):
			transport = {"unit_id": uid}
	var pair_scores := {}
	for a in first_actions:
		if a.type == "DECLARE_LEADER_ATTACHMENT":
			pair_scores["%s|%s" % [a.character_id, a.bodyguard_id]] = AIDM._score_leader_bodyguard_pairing(str(a.character_id), str(a.bodyguard_id), units)
	# A synthetic transport load: the player's first VEHICLE (else its first unit) made a 12-model transport.
	var embark := {}
	var tid := str(transport.get("unit_id", ""))
	if tid == "":
		for uid in units:
			if int(units[uid].get("owner", 0)) == player:
				tid = uid
				break
	if tid != "":
		var snap_t := _setup(src)
		_reset_ai()
		AIDM._current_player = player
		var kw0: Array = snap_t.units[tid].get("meta", {}).get("keywords", [])
		var td := {"capacity": 12, "capacity_keywords": ["INFANTRY"], "embarked_units": []}
		snap_t.units[tid]["transport_data"] = td
		var t_actions := [{"type": "DECLARE_TRANSPORT_EMBARKATION", "transport_id": tid, "player": player, "declared_unit_ids": []}]
		var r_actions: Array = []
		for a in _formations_actions(snap_t, player):
			if a.type == "DECLARE_RESERVES":
				r_actions.append(a)
		var decision: Dictionary = AIDM._evaluate_transport_embarkation(snap_t, t_actions, player, {}, r_actions)
		embark = {"transport_id": tid, "transport_data": td, "keywords": kw0, "decision": decision}
	return {"bundle": f, "player": player, "available": first_actions, "steps": steps,
		"reserves_scores": res_scores, "embark_scores": embark_scores, "pair_scores": pair_scores, "embark": embark}

# -------------------------------------------------------------------- scout

func _scout_cases(f: String, key: String, src: Dictionary, player: int) -> Array:
	var out: Array = []
	var snap := _setup(src)
	var units: Dictionary = snap.get("units", {})
	var ids: Array = []
	for uid in units:
		var u: Dictionary = units[uid]
		if int(u.get("owner", 0)) != player:
			continue
		var st := int(u.get("status", 0))
		if st == GameStateData.UnitStatus.UNDEPLOYED or st == GameStateData.UnitStatus.IN_RESERVES:
			continue
		if AIDM._get_alive_models_with_positions(u).is_empty():
			continue
		ids.append(uid)
	var n := 0
	for uid in ids.slice(0, SCOUT_UNITS_PER_PLAYER):
		var s2: Dictionary = snap.duplicate(true)
		_reset_ai()
		AIDM._current_player = player
		var unit: Dictionary = s2.units[uid]
		var objs: Array = AIDM._get_objectives(s2)
		var enemies: Dictionary = AIDM._get_enemy_units(s2, player)
		var friendly: Dictionary = AIDM._get_units_for_player(s2, player)
		var target = AIDM._find_best_scout_objective(unit, objs, enemies, friendly, player, s2)
		var moves := {}
		for dist_in in [6.0, 9.0]:
			moves[str(int(dist_in))] = AIDM._compute_scout_movement(unit, uid, target, dist_in, s2, enemies) if target != Vector2.INF else {}
		# _decide_scout with a Scout ability on the unit (string and dict forms alternate).
		var ability = "Scout 6\"" if n % 2 == 0 else {"name": "Scout", "value": 9}
		unit.meta["abilities"] = unit.meta.get("abilities", []).duplicate(true) + [ability]
		var s3 := s2.duplicate(true)
		_reset_ai()
		AIDM._current_player = player
		var decision: Dictionary = AIDM._decide_scout(s3, [{"type": "BEGIN_SCOUT_MOVE", "unit_id": uid}, {"type": "SKIP_SCOUT_MOVE", "unit_id": uid}], player)
		out.append({"bundle": f, "snapshot": key, "player": player, "unit_id": uid, "target": target if target != Vector2.INF else null,
			"moves": moves, "ability": ability, "scout_distance": AIDM._get_scout_distance_from_unit(s3.units[uid], s3), "decision": decision})
		n += 1
	return out
